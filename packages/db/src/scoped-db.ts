/**
 * ScopedDb — the only path to the tables (INV-1, 02 §3.1 / §7.7).
 *
 * - `withUserTransaction(userId, fn)` opens one transaction, sets `cadence.user_id` transaction-locally
 *   (`set_config(..., true)`), optionally switches to the RLS-enforced `cadence_app` role, and hands the
 *   callback a `UserTx` whose `userId` every repository function uses. Callers never pass `user_id` around.
 * - `withSystemTransaction(fn)` is reserved for actor = 'system' work (login lookup by email, OAuth token
 *   lookup by hash, global catalogue ingestion, account purge with `cadence.allow_purge`).
 */
import type { Pool, PoolClient, QueryResultRow } from './client';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export interface Queryable {
  query<R extends QueryResultRow = QueryResultRow>(text: string, params?: readonly unknown[]): Promise<{ rows: R[]; rowCount: number | null }>;
}

export interface UserTx extends Queryable {
  readonly kind: 'user';
  readonly userId: string;
}

export interface SystemTx extends Queryable {
  readonly kind: 'system';
}

export type IsolationLevel = 'read committed' | 'repeatable read' | 'serializable';

export interface ScopedDbOptions {
  /**
   * Enforce PostgreSQL RLS by running user transactions as `cadence_app` (default on in multi_user mode).
   * Requires migration 0008 and a login role that is a member of cadence_app (or a superuser).
   */
  readonly enforceRls?: boolean;
}

export class NotFoundError extends Error {
  constructor(entity: string) {
    super(`${entity} not found`);
    this.name = 'NotFoundError';
  }
}

function wrap<K extends 'user' | 'system'>(client: PoolClient, kind: K, userId?: string): K extends 'user' ? UserTx : SystemTx {
  const tx = {
    kind,
    ...(userId ? { userId } : {}),
    async query<R extends QueryResultRow = QueryResultRow>(text: string, params?: readonly unknown[]) {
      const res = await client.query<R>(text, params as unknown[] | undefined);
      return { rows: res.rows, rowCount: res.rowCount };
    },
  };
  return Object.freeze(tx) as unknown as K extends 'user' ? UserTx : SystemTx;
}

export class ScopedDb {
  readonly #pool: Pool;
  readonly #enforceRls: boolean;

  constructor(pool: Pool, opts: ScopedDbOptions = {}) {
    this.#pool = pool;
    this.#enforceRls = opts.enforceRls ?? false;
  }

  get enforcesRls(): boolean {
    return this.#enforceRls;
  }

  async withUserTransaction<T>(
    userId: string,
    fn: (tx: UserTx) => Promise<T>,
    opts: { isolation?: IsolationLevel; readOnly?: boolean } = {},
  ): Promise<T> {
    if (!UUID_RE.test(userId)) throw new TypeError('withUserTransaction: userId must be a UUID');
    const client = await this.#pool.connect();
    try {
      await client.query(
        `BEGIN ISOLATION LEVEL ${(opts.isolation ?? 'read committed').toUpperCase()}${opts.readOnly ? ' READ ONLY' : ''}`,
      );
      await client.query(`SELECT set_config('cadence.user_id', $1, true)`, [userId]);
      if (this.#enforceRls) await client.query('SET LOCAL ROLE cadence_app');
      const result = await fn(wrap(client, 'user', userId));
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  async withSystemTransaction<T>(fn: (tx: SystemTx) => Promise<T>, opts: { allowPurge?: boolean; isolation?: IsolationLevel } = {}): Promise<T> {
    const client = await this.#pool.connect();
    try {
      await client.query(`BEGIN ISOLATION LEVEL ${(opts.isolation ?? 'read committed').toUpperCase()}`);
      if (opts.allowPurge) await client.query(`SELECT set_config('cadence.allow_purge', 'on', true)`);
      const result = await fn(wrap(client, 'system'));
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  /** Account purge (only path allowed to DELETE append-only rows). Cascades every user-owned row. */
  async purgeUser(userId: string): Promise<boolean> {
    if (!UUID_RE.test(userId)) throw new TypeError('purgeUser: userId must be a UUID');
    return this.withSystemTransaction(
      async (tx) => {
        const res = await tx.query('DELETE FROM users WHERE id = $1', [userId]);
        return (res.rowCount ?? 0) > 0;
      },
      { allowPurge: true },
    );
  }
}
