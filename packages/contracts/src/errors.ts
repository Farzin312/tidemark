/** Error-code catalogue (04 §5.2) and the shared `ErrorEnvelope`. */
import { z } from 'zod/v4';

export const ERROR_CODES = [
  'UNAUTHENTICATED',
  'INSUFFICIENT_SCOPE',
  'NOT_FOUND',
  'VALIDATION_FAILED',
  'AMBIGUOUS_INPUT',
  'UNIT_CONVERSION_UNAVAILABLE',
  'STATE_MISMATCH',
  'PREVIEW_EXPIRED',
  'PREVIEW_MISMATCH',
  'CONFIRMATION_REQUIRED',
  'IDEMPOTENCY_KEY_REUSED',
  'IDEMPOTENCY_IN_PROGRESS',
  'REVISION_CONFLICT',
  'CONFLICT_ACTIVE_WORKOUT',
  'SESSION_NOT_OPEN',
  'POLICY_DENIED',
  'RATE_LIMITED',
  'SOURCE_UNAVAILABLE',
  'UNDO_NOT_AVAILABLE',
  'INTERNAL',
] as const;

export const ErrorCode = z.enum(ERROR_CODES);
export type ErrorCode = z.infer<typeof ErrorCode>;

export interface ErrorCodeMeta {
  readonly retryable: boolean | 'n/a';
  /** HTTP status used by REST routes / MCP transport mapping. */
  readonly httpStatus: number;
  readonly description: string;
}

export const ERROR_CODE_META: Readonly<Record<ErrorCode, ErrorCodeMeta>> = {
  UNAUTHENTICATED: { retryable: false, httpStatus: 401, description: 'Missing, expired or invalid token' },
  INSUFFICIENT_SCOPE: { retryable: false, httpStatus: 403, description: 'Token lacks a required scope' },
  NOT_FOUND: { retryable: false, httpStatus: 404, description: 'Entity missing or not owned (no existence oracle)' },
  VALIDATION_FAILED: { retryable: false, httpStatus: 422, description: 'Schema-valid but semantically invalid' },
  AMBIGUOUS_INPUT: { retryable: false, httpStatus: 422, description: 'Cannot resolve without a user choice' },
  UNIT_CONVERSION_UNAVAILABLE: { retryable: false, httpStatus: 422, description: 'No portion or density for that unit' },
  STATE_MISMATCH: { retryable: false, httpStatus: 422, description: 'Raw/dry vs cooked conflict with no known yield factor' },
  PREVIEW_EXPIRED: { retryable: false, httpStatus: 410, description: 'Preview/confirm token is stale' },
  PREVIEW_MISMATCH: { retryable: false, httpStatus: 409, description: 'Input or entity changed since preview' },
  CONFIRMATION_REQUIRED: { retryable: 'n/a', httpStatus: 200, description: 'Tier-2 call made without confirm_token (successful result)' },
  IDEMPOTENCY_KEY_REUSED: { retryable: false, httpStatus: 422, description: 'Same key, different payload' },
  IDEMPOTENCY_IN_PROGRESS: { retryable: true, httpStatus: 409, description: 'Same key still executing' },
  REVISION_CONFLICT: { retryable: false, httpStatus: 409, description: 'expected_revision does not match current' },
  CONFLICT_ACTIVE_WORKOUT: { retryable: false, httpStatus: 409, description: 'A session is already in progress' },
  SESSION_NOT_OPEN: { retryable: false, httpStatus: 409, description: 'Session finished or abandoned' },
  POLICY_DENIED: { retryable: false, httpStatus: 403, description: 'Action not allowed on this channel' },
  RATE_LIMITED: { retryable: true, httpStatus: 429, description: 'Too many requests' },
  SOURCE_UNAVAILABLE: { retryable: true, httpStatus: 503, description: 'USDA or OFF unreachable or throttled' },
  UNDO_NOT_AVAILABLE: { retryable: false, httpStatus: 409, description: 'Target revision is not the latest, or the window passed' },
  INTERNAL: { retryable: true, httpStatus: 500, description: 'Unexpected failure (logged with requestId)' },
};

export const ErrorEnvelope = z.strictObject({
  error: z.strictObject({
    code: ErrorCode,
    message: z.string(),
    retryable: z.boolean(),
    retry_after_s: z.number().int().min(0).optional(),
    details: z.record(z.string(), z.unknown()).optional(),
  }),
});
export type ErrorEnvelope = z.infer<typeof ErrorEnvelope>;

/** Typed error thrown by application services and mapped to an `ErrorEnvelope` at the boundary. */
export class CadenceError extends Error {
  readonly code: ErrorCode;
  readonly details: Record<string, unknown> | undefined;
  readonly retryAfterS: number | undefined;

  constructor(code: ErrorCode, message: string, opts: { details?: Record<string, unknown>; retryAfterS?: number } = {}) {
    super(message);
    this.name = 'CadenceError';
    this.code = code;
    this.details = opts.details;
    this.retryAfterS = opts.retryAfterS;
  }

  toEnvelope(): ErrorEnvelope {
    const meta = ERROR_CODE_META[this.code];
    return {
      error: {
        code: this.code,
        message: this.message,
        retryable: meta.retryable === true,
        ...(this.retryAfterS !== undefined ? { retry_after_s: this.retryAfterS } : {}),
        ...(this.details !== undefined ? { details: this.details } : {}),
      },
    };
  }
}

export function isCadenceError(value: unknown): value is CadenceError {
  return value instanceof CadenceError;
}
