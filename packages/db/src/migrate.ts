/**
 * Forward-only SQL migration runner. Applies `packages/db/migrations/*.sql` in lexical order, each in its own
 * transaction, and records (name, sha256) in `ops._cadence_migrations` (outside the 33 public domain tables).
 *
 *   npx tsx packages/db/src/migrate.ts            # apply pending migrations
 *   npx tsx packages/db/src/migrate.ts --status   # list applied/pending
 */
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createPool, resolveMigrationDatabaseUrl, type Pool } from './client';

export const MIGRATIONS_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '../migrations');
const LOCK_KEY = 72_361_001; // pg_advisory_lock key for the runner

export interface MigrationFile {
  readonly name: string;
  readonly sql: string;
  readonly checksum: string;
}

export interface MigrationResult {
  readonly applied: string[];
  readonly skipped: string[];
}

export function listMigrationFiles(dir: string = MIGRATIONS_DIR): MigrationFile[] {
  return readdirSync(dir)
    .filter((f) => /^\d{4}_[a-z0-9_]+\.sql$/.test(f))
    .sort()
    .map((name) => {
      const sql = readFileSync(`${dir}/${name}`, 'utf8');
      return { name, sql, checksum: createHash('sha256').update(sql).digest('hex') };
    });
}

export async function runMigrations(
  pool: Pool,
  opts: { dir?: string; log?: (msg: string) => void } = {},
): Promise<MigrationResult> {
  const log = opts.log ?? (() => {});
  const files = listMigrationFiles(opts.dir);
  const client = await pool.connect();
  try {
    await client.query('SELECT pg_advisory_lock($1)', [LOCK_KEY]);
    await client.query('CREATE SCHEMA IF NOT EXISTS ops');
    await client.query(`CREATE TABLE IF NOT EXISTS ops._cadence_migrations (
      name       text PRIMARY KEY,
      checksum   text NOT NULL,
      applied_at timestamptz NOT NULL DEFAULT now()
    )`);
    const { rows } = await client.query<{ name: string; checksum: string }>('SELECT name, checksum FROM ops._cadence_migrations');
    const done = new Map(rows.map((r) => [r.name, r.checksum]));
    const applied: string[] = [];
    const skipped: string[] = [];
    for (const f of files) {
      const prior = done.get(f.name);
      if (prior !== undefined) {
        if (prior !== f.checksum) {
          throw new Error(`migration ${f.name} was modified after being applied (checksum mismatch); add a new migration instead`);
        }
        skipped.push(f.name);
        continue;
      }
      log(`applying ${f.name}`);
      await client.query('BEGIN');
      try {
        await client.query(f.sql);
        await client.query('INSERT INTO ops._cadence_migrations (name, checksum) VALUES ($1, $2)', [f.name, f.checksum]);
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK');
        throw new Error(`migration ${f.name} failed: ${(err as Error).message}`, { cause: err });
      }
      applied.push(f.name);
    }
    return { applied, skipped };
  } finally {
    await client.query('SELECT pg_advisory_unlock($1)', [LOCK_KEY]).catch(() => {});
    client.release();
  }
}

export async function migrationStatus(pool: Pool, dir?: string): Promise<{ name: string; applied: boolean }[]> {
  const files = listMigrationFiles(dir);
  const exists = await pool.query<{ ok: boolean }>(`SELECT to_regclass('ops._cadence_migrations') IS NOT NULL AS ok`);
  const applied = new Set<string>();
  if (exists.rows[0]?.ok) {
    const { rows } = await pool.query<{ name: string }>('SELECT name FROM ops._cadence_migrations');
    rows.forEach((r) => applied.add(r.name));
  }
  return files.map((f) => ({ name: f.name, applied: applied.has(f.name) }));
}

async function main(): Promise<void> {
  const pool = createPool({ connectionString: resolveMigrationDatabaseUrl(), max: 2, applicationName: 'cadence-migrate' });
  try {
    if (process.argv.includes('--status')) {
      for (const s of await migrationStatus(pool)) console.log(`${s.applied ? '✔' : '·'} ${s.name}`);
      return;
    }
    const res = await runMigrations(pool, { log: (m) => console.log(m) });
    const { rows } = await pool.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`,
    );
    console.log(`migrations: ${res.applied.length} applied, ${res.skipped.length} already up to date; public tables: ${rows[0]?.n}`);
  } finally {
    await pool.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
}
