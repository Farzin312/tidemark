/**
 * Application error model. Every service throws `AppError` (or a contracts `CadenceError`, mapped here);
 * HTTP routes render `{ ok: false, error: { code, message, field?, details? } }` with `status`.
 */
import { ERROR_CODE_META, isCadenceError } from '@cadence/contracts';
import { NotFoundError, pgErrorInfo } from '@cadence/db';

export interface AppErrorOptions {
  readonly field?: string;
  readonly details?: Record<string, unknown>;
  readonly retryAfterS?: number;
  /** Extra HTTP response headers (e.g. `X-RateLimit-*` on 429). */
  readonly headers?: Record<string, string>;
}

export class AppError extends Error {
  readonly code: string;
  readonly status: number;
  readonly field: string | undefined;
  readonly details: Record<string, unknown> | undefined;
  readonly retryAfterS: number | undefined;
  readonly headers: Record<string, string> | undefined;

  constructor(code: string, message: string, status: number, opts: AppErrorOptions = {}) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.status = status;
    this.field = opts.field;
    this.details = opts.details;
    this.retryAfterS = opts.retryAfterS;
    this.headers = opts.headers;
  }

  /** HTTP headers for this error (`Retry-After` on 429 plus any carried headers such as `X-RateLimit-*`). */
  responseHeaders(): Record<string, string> {
    return {
      ...(this.headers ?? {}),
      ...(this.status === 429 && this.retryAfterS !== undefined ? { 'retry-after': String(this.retryAfterS) } : {}),
    };
  }

  toBody(): { code: string; message: string; field?: string; details?: Record<string, unknown> } {
    return {
      code: this.code,
      message: this.message,
      ...(this.field !== undefined ? { field: this.field } : {}),
      ...(this.details !== undefined ? { details: this.details } : {}),
    };
  }
}

export const Errors = {
  unauthenticated: (message = 'Sign in required') => new AppError('UNAUTHENTICATED', message, 401),
  forbidden: (message = 'Not allowed') => new AppError('POLICY_DENIED', message, 403),
  notFound: (entity: string) => new AppError('NOT_FOUND', `${entity} not found`, 404),
  badRequest: (message: string, field?: string, details?: Record<string, unknown>) =>
    new AppError('VALIDATION_FAILED', message, 400, { ...(field ? { field } : {}), ...(details ? { details } : {}) }),
  validation: (message: string, field?: string, details?: Record<string, unknown>) =>
    new AppError('VALIDATION_FAILED', message, 422, { ...(field ? { field } : {}), ...(details ? { details } : {}) }),
  ambiguous: (message: string, details?: Record<string, unknown>) => new AppError('AMBIGUOUS_INPUT', message, 422, details ? { details } : {}),
  unit: (message: string, field?: string) => new AppError('UNIT_CONVERSION_UNAVAILABLE', message, 422, field ? { field } : {}),
  conflict: (code: string, message: string, details?: Record<string, unknown>) => new AppError(code, message, 409, details ? { details } : {}),
  goalFloor: (kcal: number) =>
    new AppError('GOAL_FLOOR_VIOLATION', `Energy targets must be above 800 kcal/day (got ${kcal}). This floor cannot be bypassed.`, 422, {
      field: 'energy_kcal',
      details: { floor_kcal: 800, requested_kcal: kcal },
    }),
  rateLimited: (retryAfterS: number) => new AppError('RATE_LIMITED', 'Too many requests', 429, { retryAfterS }),
  sourceUnavailable: (message: string) => new AppError('SOURCE_UNAVAILABLE', message, 503),
  internal: (message = 'Unexpected failure') => new AppError('INTERNAL', message, 500),
};

/** Normalises anything thrown by services, repositories or Postgres into an `AppError`. */
export function toAppError(err: unknown): AppError {
  if (err instanceof AppError) return err;
  if (isCadenceError(err)) {
    const meta = ERROR_CODE_META[err.code];
    return new AppError(err.code, err.message, meta.httpStatus, {
      ...(err.details ? { details: err.details } : {}),
      ...(err.retryAfterS !== undefined ? { retryAfterS: err.retryAfterS } : {}),
    });
  }
  if (err instanceof NotFoundError) return new AppError('NOT_FOUND', err.message, 404);
  if (err instanceof RangeError) return new AppError('VALIDATION_FAILED', err.message, 422);
  const pg = pgErrorInfo(err);
  if (pg.code) {
    switch (pg.code) {
      case '23505':
        return new AppError('CONFLICT', 'A record with these values already exists', 409, pg.constraint ? { details: { constraint: pg.constraint } } : {});
      case '23P01':
        return new AppError('CONFLICT', 'Overlaps an existing active record', 409, pg.constraint ? { details: { constraint: pg.constraint } } : {});
      case '23514':
      case '23502':
      case '22P02':
      case '22003':
      case '22023':
      case '22007':
      case '22008':
        return new AppError('VALIDATION_FAILED', 'The values violate a data constraint', 422, pg.constraint ? { details: { constraint: pg.constraint } } : {});
      case '23503':
        return new AppError('NOT_FOUND', 'A referenced record does not exist', 404);
      case '42501':
        return new AppError('NOT_FOUND', 'Entity missing or not owned', 404);
      case 'P0001':
        return new AppError('STATE_MISMATCH', 'That change is not allowed on this record', 409);
      case '40001':
      case '40P01':
        return new AppError('CONFLICT', 'Concurrent update; please retry', 409);
      default:
        break;
    }
  }
  return new AppError('INTERNAL', 'Unexpected failure', 500);
}
