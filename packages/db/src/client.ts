import { existsSync, readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

export type Pool = pg.Pool;
export type PoolClient = pg.PoolClient;
export type QueryResultRow = pg.QueryResultRow;

const OID_INT8 = 20;
const OID_DATE = 1082;

/**
 * Type parsers: `date` stays a 'YYYY-MM-DD' string (no timezone shifting), `bigint` becomes a JS number
 * (counts, micro-USD), and `numeric` stays an exact decimal string (callers convert with `num()`).
 */
const types = {
  getTypeParser(oid: number, format?: 'text' | 'binary') {
    if (oid === OID_DATE) return (v: string) => v;
    if (oid === OID_INT8) return (v: string) => Number(v);
    return pg.types.getTypeParser(oid, format as 'text');
  },
};

/** Locate the nearest ancestor directory containing `.env` / `.env.local` (monorepo root), from cwd then this module. */
function findEnvDir(): string | null {
  const starts: string[] = [process.cwd()];
  try {
    starts.push(dirname(fileURLToPath(import.meta.url)));
  } catch {
    /* ignore in unusual module loaders */
  }
  for (const start of starts) {
    let dir = resolve(start);
    for (let depth = 0; depth < 8; depth++) {
      if (existsSync(resolve(dir, '.env')) || existsSync(resolve(dir, '.env.local'))) return dir;
      const parent = dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }
  return null;
}

/** Parse a dotenv file (via Node's own parser) and copy keys that are not already present in `process.env`. */
function loadEnvFileNoOverride(file: string): void {
  if (!existsSync(file)) return;
  let parsed: Record<string, string>;
  try {
    parsed = parseEnv(readFileSync(file, 'utf8')) as Record<string, string>;
  } catch {
    return; // malformed file: ignore rather than crash startup
  }
  for (const [k, v] of Object.entries(parsed)) {
    if (process.env[k] === undefined) process.env[k] = v;
  }
}

let rootEnvLoaded = false;

/**
 * Load the monorepo root env files for local development, CLI commands and tests. Keys already present in
 * `process.env` ALWAYS win (per key — a preset `DATABASE_URL` no longer suppresses a missing `CADENCE_SESSION_SECRET`).
 *
 * Precedence: process env → `.env.local` → `.env`.
 * - `.env.local` is skipped on hosted/production processes (`NODE_ENV=production` or `VERCEL=1`) and under tests
 *   (`NODE_ENV=test` / `VITEST`), matching Next.js semantics, so personal overrides never leak into either.
 * - `.env.staging.local` / `.env.production.local` are NEVER auto-loaded; hosted environments receive injected
 *   config (Vercel env, container secrets) and operators source those files explicitly for one-off CLI runs.
 */
export function loadRootEnv(): void {
  if (rootEnvLoaded) return;
  rootEnvLoaded = true;
  const appEnv = (process.env.CADENCE_ENV ?? '').trim().toLowerCase();
  const hosted =
    process.env.NODE_ENV === 'production' ||
    process.env.VERCEL === '1' ||
    Boolean(process.env.RAILWAY_ENVIRONMENT || process.env.FLY_APP_NAME) ||
    appEnv === 'production' ||
    appEnv === 'prod';
  if (hosted) return;
  const dir = findEnvDir();
  if (!dir) return;
  const testing = process.env.NODE_ENV === 'test' || process.env.VITEST !== undefined;
  if (!testing) loadEnvFileNoOverride(resolve(dir, '.env.local'));
  loadEnvFileNoOverride(resolve(dir, '.env'));
}

export function resolveDatabaseUrl(explicit?: string): string {
  if (explicit) return explicit;
  loadRootEnv();
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is not set');
  return url;
}

/** Prefer `DIRECT_URL` / `DATABASE_MIGRATION_URL` (e.g. Supabase direct port 5432) for DDL + advisory locks. */
export function resolveMigrationDatabaseUrl(explicit?: string): string {
  if (explicit) return explicit;
  loadRootEnv();
  const url = process.env.DIRECT_URL ?? process.env.DATABASE_MIGRATION_URL ?? process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL or DIRECT_URL is not set');
  return url;
}

/** Auto-enable TLS for Supabase / Neon / `sslmode=require` unless `CADENCE_DB_SSL=disable`. */
export function resolveSslConfig(connectionString: string): pg.ConnectionConfig['ssl'] {
  const mode = process.env.CADENCE_DB_SSL?.trim().toLowerCase();
  if (mode === 'disable' || mode === 'false') return undefined;
  const isManagedTls =
    mode === 'require' ||
    /sslmode=require/i.test(connectionString) ||
    /\.supabase\.(co|com)\b/i.test(connectionString) ||
    /\.neon\.tech\b/i.test(connectionString);
  if (!isManagedTls) return undefined;
  const rawCa = process.env.CADENCE_DB_SSL_CA?.trim();
  const ca = rawCa
    ? rawCa.includes('BEGIN CERTIFICATE')
      ? rawCa
      : Buffer.from(rawCa, 'base64').toString('utf8')
    : undefined;
  return {
    rejectUnauthorized: process.env.CADENCE_DB_SSL_REJECT_UNAUTHORIZED !== 'false',
    ...(ca ? { ca } : {}),
  };
}

export interface CreatePoolOptions {
  readonly connectionString?: string;
  readonly max?: number;
  readonly applicationName?: string;
  /** Fail fast when the database is unreachable (default 8 s, or `CADENCE_DB_CONNECT_TIMEOUT_MS`). */
  readonly connectionTimeoutMillis?: number;
}

function defaultConnectTimeoutMs(): number {
  const fromEnv = Number(process.env.CADENCE_DB_CONNECT_TIMEOUT_MS);
  if (Number.isInteger(fromEnv) && fromEnv > 0) return fromEnv;
  return process.env.VERCEL === '1' ? 15_000 : 8_000;
}

export function createPool(opts: CreatePoolOptions = {}): Pool {
  const connectionString = resolveDatabaseUrl(opts.connectionString);
  const ssl = resolveSslConfig(connectionString);
  const defaultMax = Number(process.env.CADENCE_DB_POOL_MAX) || (process.env.VERCEL === '1' ? 3 : 10);
  return new pg.Pool({
    connectionString,
    max: opts.max ?? defaultMax,
    application_name: opts.applicationName ?? 'cadence',
    connectionTimeoutMillis: opts.connectionTimeoutMillis ?? defaultConnectTimeoutMs(),
    idleTimeoutMillis: process.env.VERCEL === '1' ? 5_000 : 10_000,
    types,
    ...(ssl !== undefined ? { ssl } : {}),
  });
}

/** numeric/text → number | null (NULL stays NULL = unknown). */
export function num(value: string | number | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : null;
}

/** Postgres error helper: SQLSTATE + constraint name for mapping to CadenceError codes. */
export function pgErrorInfo(err: unknown): { code?: string; constraint?: string; message: string } {
  const e = err as { code?: string; constraint?: string; message?: string };
  return {
    ...(e?.code ? { code: e.code } : {}),
    ...(e?.constraint ? { constraint: e.constraint } : {}),
    message: e?.message ?? String(err),
  };
}
