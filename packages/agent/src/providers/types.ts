/**
 * BYOM provider adapter contracts (02 §5.2).
 *
 * Adapters never open sockets themselves: every outbound request goes through a
 * caller-injected `FetchFn`, so the Model-Provider egress profile (02 §7.3, SSRF
 * pinning, private-range policy) is applied by `@cadence/app` / `@cadence/food-sources`.
 */

export type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

export type ProviderKind = 'openai_compatible' | 'anthropic_messages';

export type JsonSchemaObject = {
  type: 'object';
  properties?: Record<string, unknown>;
  required?: readonly string[];
  additionalProperties?: boolean | Record<string, unknown>;
  [k: string]: unknown;
};

/** Per-token price table, USD per 1M tokens (02 §5.5). */
export interface PricingTable {
  currency: 'USD';
  /** ISO date the price table was taken from (curated or user-entered). */
  asOf: string;
  inputPerMTokUsd: number;
  outputPerMTokUsd: number;
  cachedInputPerMTokUsd?: number;
  cacheWritePerMTokUsd?: number;
  /** STT pricing, USD per audio minute. */
  audioPerMinuteUsd?: number;
}

/** A decrypted, ready-to-use connection. Secrets are resolved by `@cadence/app`, never here. */
export interface ResolvedConnection {
  id: string;
  kind: ProviderKind;
  /** e.g. `https://api.openai.com/v1`, `http://127.0.0.1:11434/v1`, `https://api.anthropic.com`. */
  baseUrl: string;
  model: string;
  apiKey?: string | null;
  /** `data_egress = 'local_network'`: no metered cost (`cost_basis = local_zero`). */
  isLocal: boolean;
  /** Total request timeout (02 §5.3: 60 s hosted / 180 s local by default). */
  timeoutMs?: number;
  /** Non-secret extra headers from `request_options_json` (e.g. OpenRouter `HTTP-Referer`, `X-Title`). */
  extraHeaders?: Record<string, string>;
  pricing?: PricingTable | null;
  /** Capability overrides / last probe result. */
  capabilities?: Partial<Capabilities>;
  maxOutputTokens?: number;
}

export interface Capabilities {
  tools: boolean;
  strictToolSchemas: boolean;
  forcedToolChoice: boolean;
  parallelToolCalls: boolean;
  jsonMode: boolean;
  streaming: boolean;
  vision: boolean;
  maxContextTokens?: number;
  maxOutputTokens?: number;
  source: 'probe' | 'models_endpoint' | 'manual_override';
}

export interface ToolSpec {
  name: string;
  description: string;
  inputSchema: JsonSchemaObject;
}

export interface ToolCall {
  id: string;
  name: string;
  /** Parsed JSON arguments, or `undefined` when the provider returned unparseable JSON. */
  arguments: unknown;
  /** Raw argument string when the provider returned a string (OpenAI-compatible). */
  argumentsRaw?: string;
  parseError?: string;
}

/** Inline image attached to a user turn (vision). Bytes are base64 (no `data:` prefix) and never persisted. */
export interface ChatImage {
  mimeType: 'image/jpeg' | 'image/png' | 'image/webp';
  base64: string;
}

export type ChatMessage =
  | { role: 'system'; content: string }
  | { role: 'user'; content: string; images?: ChatImage[] }
  | { role: 'assistant'; content: string | null; toolCalls?: ToolCall[] }
  | { role: 'tool'; toolCallId: string; name: string; content: string; isError?: boolean };

export interface ChatRequest {
  messages: ChatMessage[];
  tools?: ToolSpec[];
  /** Cadence never forces a specific tool (02 §5.2); `none` disables tool use for a turn. */
  toolChoice?: 'auto' | 'none';
  /** Send provider-side strict schemas (only when the probe confirmed support). */
  strictTools?: boolean;
  maxOutputTokens?: number;
  /**
   * Ask for a direct answer without reasoning tokens (short probes, where thinking would use up the output budget).
   * Only sent to endpoints with a verified switch (Vercel AI Gateway); other providers ignore it.
   */
  disableReasoning?: boolean;
}

export interface TokenUsage {
  /** Uncached input tokens. */
  inputTokens: number;
  outputTokens: number;
  /** Input tokens served from a provider cache, when reported. */
  cachedInputTokens?: number;
  /** Input tokens written to a provider cache, when reported. */
  cacheWriteInputTokens?: number;
}

export type FinishReason = 'stop' | 'tool_calls' | 'length' | 'refusal' | 'content_filter' | 'other';

export interface ChatResult {
  message: { content: string | null; toolCalls: ToolCall[] };
  finishReason: FinishReason;
  /** `null` when the provider did not report usage (cost then stays `unknown`). */
  usage: TokenUsage | null;
  model?: string;
}

export interface ModelInfo {
  id: string;
  displayName?: string;
  maxInputTokens?: number;
  maxOutputTokens?: number;
}

export interface ChatProvider {
  readonly kind: ProviderKind;
  readonly connection: ResolvedConnection;
  complete(req: ChatRequest, signal?: AbortSignal): Promise<ChatResult>;
  /** `GET /v1/models` (or provider equivalent). */
  listModels(signal?: AbortSignal): Promise<ModelInfo[]>;
}

export type ProviderErrorCode =
  | 'NETWORK'
  | 'TIMEOUT'
  | 'ABORTED'
  | 'RATE_LIMITED'
  | 'AUTH'
  | 'BAD_REQUEST'
  | 'NOT_FOUND'
  | 'SERVER'
  | 'BAD_RESPONSE'
  | 'CIRCUIT_OPEN'
  | 'TTS_DISABLED'
  | 'AUDIO_TOO_LARGE';

export class ProviderError extends Error {
  readonly code: ProviderErrorCode;
  readonly status: number | undefined;
  readonly retryable: boolean;
  readonly retryAfterMs: number | undefined;

  constructor(
    code: ProviderErrorCode,
    message: string,
    opts: { status?: number; retryable?: boolean; retryAfterMs?: number; cause?: unknown } = {},
  ) {
    super(message, opts.cause === undefined ? undefined : { cause: opts.cause });
    this.name = 'ProviderError';
    this.code = code;
    this.status = opts.status;
    this.retryable = opts.retryable ?? false;
    this.retryAfterMs = opts.retryAfterMs;
  }
}

export interface AdapterOptions {
  connection: ResolvedConnection;
  fetchFn: FetchFn;
  /** Number of retries on network errors / 408 / 429 / 5xx (02 §5.3 default 2). */
  retries?: number;
  /** Backoff base (full jitter), default 250 ms. */
  retryBaseDelayMs?: number;
  /** Test seams. */
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
}
