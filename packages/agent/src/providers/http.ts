import { ProviderError, type FetchFn } from './types';

export interface RetryPolicy {
  retries: number;
  baseDelayMs: number;
  timeoutMs: number;
  sleep: (ms: number) => Promise<void>;
  random: () => number;
}

export const DEFAULT_HOSTED_TIMEOUT_MS = 60_000;
export const DEFAULT_LOCAL_TIMEOUT_MS = 180_000;
const MAX_RETRY_AFTER_MS = 30_000;

export const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

export function joinUrl(base: string, path: string): string {
  return `${base.replace(/\/+$/, '')}/${path.replace(/^\/+/, '')}`;
}

/** Parses `Retry-After` as delta-seconds or an HTTP date. */
export function parseRetryAfterMs(header: string | null, nowMs: number = Date.now()): number | undefined {
  if (!header) return undefined;
  const trimmed = header.trim();
  if (/^\d+(\.\d+)?$/.test(trimmed)) return Math.min(Number(trimmed) * 1000, MAX_RETRY_AFTER_MS);
  const date = Date.parse(trimmed);
  if (Number.isNaN(date)) return undefined;
  return Math.min(Math.max(0, date - nowMs), MAX_RETRY_AFTER_MS);
}

function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 429 || status >= 500;
}

export function errorForStatus(status: number, body: string, retryAfterMs?: number): ProviderError {
  const snippet = body.slice(0, 500);
  if (status === 401 || status === 403) return new ProviderError('AUTH', `Provider rejected credentials (${status})`, { status });
  if (status === 404) return new ProviderError('NOT_FOUND', `Provider endpoint or model not found (404): ${snippet}`, { status });
  if (status === 429) {
    return new ProviderError('RATE_LIMITED', 'Provider rate limited the request (429)', {
      status,
      retryable: true,
      ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
    });
  }
  if (status === 408) return new ProviderError('TIMEOUT', 'Provider request timeout (408)', { status, retryable: true });
  if (status >= 500) return new ProviderError('SERVER', `Provider server error (${status})`, { status, retryable: true });
  return new ProviderError('BAD_REQUEST', `Provider rejected the request (${status}): ${snippet}`, { status });
}

/**
 * One HTTP exchange with a per-attempt total timeout, retries with full-jitter exponential
 * backoff (02 §5.3), and `Retry-After` honouring. LLM calls have no side effects, so retrying
 * is safe; tool executions are idempotent by key and never pass through here.
 */
export async function requestWithRetry(
  fetchFn: FetchFn,
  url: string,
  init: RequestInit,
  policy: RetryPolicy,
  signal?: AbortSignal,
): Promise<Response> {
  let lastError: ProviderError | undefined;
  for (let attempt = 0; attempt <= policy.retries; attempt++) {
    if (signal?.aborted) throw new ProviderError('ABORTED', 'Request aborted by caller');
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, policy.timeoutMs);
    const onAbort = () => controller.abort();
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      const res = await fetchFn(url, { ...init, signal: controller.signal, redirect: 'manual' });
      if (res.ok) return res;
      const body = await res.text().catch(() => '');
      if (res.status >= 300 && res.status < 400) {
        // Model-Provider profile: never follow redirects (02 §7.3).
        throw new ProviderError('BAD_RESPONSE', `Provider attempted a redirect (${res.status}); redirects are not followed`, {
          status: res.status,
        });
      }
      const retryAfterMs = parseRetryAfterMs(res.headers.get('retry-after'));
      const err = errorForStatus(res.status, body, retryAfterMs);
      if (!isRetryableStatus(res.status) || attempt === policy.retries) throw err;
      lastError = err;
      const backoff = policy.random() * policy.baseDelayMs * 2 ** attempt;
      await policy.sleep(Math.max(backoff, retryAfterMs ?? 0));
    } catch (e) {
      if (e instanceof ProviderError) {
        if (!e.retryable || attempt === policy.retries) throw e;
        lastError = e;
        continue;
      }
      if (signal?.aborted) throw new ProviderError('ABORTED', 'Request aborted by caller', { cause: e });
      const err = timedOut
        ? new ProviderError('TIMEOUT', `Provider did not respond within ${policy.timeoutMs} ms`, { retryable: true, cause: e })
        : new ProviderError('NETWORK', `Network error contacting provider: ${(e as Error)?.message ?? String(e)}`, {
            retryable: true,
            cause: e,
          });
      if (attempt === policy.retries) throw err;
      lastError = err;
      await policy.sleep(policy.random() * policy.baseDelayMs * 2 ** attempt);
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }
  }
  throw lastError ?? new ProviderError('NETWORK', 'Request failed');
}

export async function readJson(res: Response): Promise<unknown> {
  const text = await res.text();
  try {
    return JSON.parse(text) as unknown;
  } catch (e) {
    throw new ProviderError('BAD_RESPONSE', 'Provider returned a non-JSON response', { cause: e });
  }
}

export function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function num(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}
