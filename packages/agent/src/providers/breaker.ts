import { ProviderError } from './types';

export type BreakerState = 'closed' | 'open' | 'half_open';

export interface CircuitBreakerOptions {
  /** Open after this many consecutive failures (02 §5.3 default 5). */
  consecutiveFailureThreshold?: number;
  /** Rolling window size (default 20 calls). */
  windowSize?: number;
  /** Open when failures / window ≥ this ratio once the window is full (default 0.5). */
  failureRateThreshold?: number;
  /** Cool-down before a half-open trial (default 30 s). */
  cooldownMs?: number;
  now?: () => number;
}

/**
 * In-process circuit breaker, one per `model_connection_id` (02 §5.3).
 * closed → open (5 consecutive failures or ≥50% of last 20) → half_open after cooldown →
 * closed on one successful trial, back to open on a failed trial.
 */
export class CircuitBreaker {
  private state: BreakerState = 'closed';
  private consecutiveFailures = 0;
  private window: boolean[] = [];
  private openedAt = 0;
  private trialInFlight = false;
  private readonly consecutiveThreshold: number;
  private readonly windowSize: number;
  private readonly rateThreshold: number;
  private readonly cooldownMs: number;
  private readonly now: () => number;

  constructor(opts: CircuitBreakerOptions = {}) {
    this.consecutiveThreshold = opts.consecutiveFailureThreshold ?? 5;
    this.windowSize = opts.windowSize ?? 20;
    this.rateThreshold = opts.failureRateThreshold ?? 0.5;
    this.cooldownMs = opts.cooldownMs ?? 30_000;
    this.now = opts.now ?? Date.now;
  }

  getState(): BreakerState {
    if (this.state === 'open' && this.now() - this.openedAt >= this.cooldownMs) {
      this.state = 'half_open';
      this.trialInFlight = false;
    }
    return this.state;
  }

  /** Milliseconds until a half-open trial is allowed (0 when not open). */
  retryAfterMs(): number {
    return this.getState() === 'open' ? Math.max(0, this.cooldownMs - (this.now() - this.openedAt)) : 0;
  }

  /** Returns true when a call may proceed now. In half-open only one trial call is admitted. */
  tryAcquire(): boolean {
    const s = this.getState();
    if (s === 'closed') return true;
    if (s === 'half_open' && !this.trialInFlight) {
      this.trialInFlight = true;
      return true;
    }
    return false;
  }

  recordSuccess(): void {
    if (this.state === 'half_open') {
      this.reset();
      return;
    }
    this.consecutiveFailures = 0;
    this.pushOutcome(true);
  }

  recordFailure(): void {
    if (this.state === 'half_open') {
      this.trip();
      return;
    }
    this.consecutiveFailures++;
    this.pushOutcome(false);
    const failures = this.window.filter((ok) => !ok).length;
    const windowFull = this.window.length >= this.windowSize;
    if (
      this.consecutiveFailures >= this.consecutiveThreshold ||
      (windowFull && failures / this.window.length >= this.rateThreshold)
    ) {
      this.trip();
    }
  }

  /** Runs `fn` under the breaker; throws `CIRCUIT_OPEN` without calling when open. */
  async execute<T>(fn: () => Promise<T>, isFailure: (e: unknown) => boolean = defaultIsFailure): Promise<T> {
    if (!this.tryAcquire()) {
      throw new ProviderError('CIRCUIT_OPEN', 'Model connection circuit is open; use manual entry or retry later', {
        retryable: true,
        retryAfterMs: this.retryAfterMs(),
      });
    }
    try {
      const out = await fn();
      this.recordSuccess();
      return out;
    } catch (e) {
      if (isFailure(e)) this.recordFailure();
      else if (this.state === 'half_open') this.reset();
      throw e;
    }
  }

  private pushOutcome(ok: boolean): void {
    this.window.push(ok);
    if (this.window.length > this.windowSize) this.window.shift();
  }

  private trip(): void {
    this.state = 'open';
    this.openedAt = this.now();
    this.trialInFlight = false;
  }

  private reset(): void {
    this.state = 'closed';
    this.consecutiveFailures = 0;
    this.window = [];
    this.trialInFlight = false;
  }
}

/** Caller-side errors (bad request, auth, aborted) do not count against provider health. */
function defaultIsFailure(e: unknown): boolean {
  if (e instanceof ProviderError) {
    return e.code !== 'BAD_REQUEST' && e.code !== 'ABORTED' && e.code !== 'CIRCUIT_OPEN';
  }
  return true;
}

/** Breakers keyed by `model_connection_id`. */
export class CircuitBreakerRegistry {
  private readonly breakers = new Map<string, CircuitBreaker>();
  constructor(private readonly opts: CircuitBreakerOptions = {}) {}

  get(connectionId: string): CircuitBreaker {
    let b = this.breakers.get(connectionId);
    if (!b) {
      b = new CircuitBreaker(this.opts);
      this.breakers.set(connectionId, b);
    }
    return b;
  }

  delete(connectionId: string): void {
    this.breakers.delete(connectionId);
  }
}
