/**
 * IndexedDB write-ahead outbox (`cadence-offline-v1`).
 *
 * Local queue first, network second (06 §2.6). Each buffered mutation carries the idempotency key it was
 * first attempted with, so replays and duplicate taps can never create a second record.
 * The queue is a write-ahead log, not the source of truth: the server stays authoritative.
 */

export const OUTBOX_DB = 'cadence-offline-v1';
const STORE = 'mutations';

export type OutboxKind = 'meal' | 'sets' | 'measurement' | 'hydration' | 'other';

export interface OutboxEntry {
  id: string;
  created_at: number;
  method: 'POST' | 'PATCH' | 'DELETE';
  path: string;
  body: unknown;
  idempotency_key: string;
  kind: OutboxKind;
  label: string;
  attempts: number;
  status: 'queued' | 'failed';
  last_error: string | null;
}

export interface OutboxState {
  supported: boolean;
  ready: boolean;
  entries: readonly OutboxEntry[];
  syncing: boolean;
  last_synced_at: number | null;
}

export type ReplayOutcome = { kind: 'ok' } | { kind: 'offline' } | { kind: 'rejected'; message: string };
export type OutboxSender = (entry: OutboxEntry) => Promise<ReplayOutcome>;

const SERVER_STATE: OutboxState = { supported: false, ready: false, entries: [], syncing: false, last_synced_at: null };
let state: OutboxState = SERVER_STATE;
const listeners = new Set<() => void>();
let dbPromise: Promise<IDBDatabase> | null = null;
let sender: OutboxSender | null = null;
let installed = false;

function setState(patch: Partial<OutboxState>): void {
  state = { ...state, ...patch };
  for (const listener of listeners) listener();
}

function hasIdb(): boolean {
  return typeof indexedDB !== 'undefined';
}

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(OUTBOX_DB, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) {
        const store = db.createObjectStore(STORE, { keyPath: 'id' });
        store.createIndex('created_at', 'created_at');
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB could not be opened'));
    req.onblocked = () => reject(new Error('IndexedDB is blocked by another tab'));
  });
  dbPromise.catch(() => {
    dbPromise = null;
  });
  return dbPromise;
}

function run<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return openDb().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const tx = db.transaction(STORE, mode);
        const req = work(tx.objectStore(STORE));
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed'));
      }),
  );
}

async function refresh(): Promise<void> {
  if (!hasIdb()) {
    setState({ supported: false, ready: true, entries: [] });
    return;
  }
  try {
    const all = await run<OutboxEntry[]>('readonly', (s) => s.getAll() as IDBRequest<OutboxEntry[]>);
    all.sort((a, b) => a.created_at - b.created_at);
    setState({ supported: true, ready: true, entries: all });
  } catch {
    setState({ supported: false, ready: true, entries: [] });
  }
}

export const outbox = {
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  getSnapshot(): OutboxState {
    return state;
  },
  getServerSnapshot(): OutboxState {
    return SERVER_STATE;
  },

  /** Wire the network sender and start listening for connectivity. Idempotent. */
  install(send: OutboxSender): () => void {
    sender = send;
    if (installed || typeof window === 'undefined') return () => undefined;
    installed = true;
    const onOnline = () => void outbox.replay();
    window.addEventListener('online', onOnline);
    void refresh().then(() => {
      if (navigator.onLine && state.entries.some((e) => e.status === 'queued')) void outbox.replay();
    });
    return () => {
      installed = false;
      window.removeEventListener('online', onOnline);
    };
  },

  async enqueue(input: Omit<OutboxEntry, 'id' | 'created_at' | 'attempts' | 'status' | 'last_error'>): Promise<OutboxEntry> {
    if (!hasIdb()) throw new Error('This browser has no IndexedDB, so offline queueing is unavailable.');
    const entry: OutboxEntry = {
      ...input,
      id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`,
      created_at: Date.now(),
      attempts: 0,
      status: 'queued',
      last_error: null,
    };
    await run('readwrite', (s) => s.put(entry));
    await refresh();
    return entry;
  },

  async remove(id: string): Promise<void> {
    await run('readwrite', (s) => s.delete(id));
    await refresh();
  },

  async clear(): Promise<void> {
    await run('readwrite', (s) => s.clear());
    await refresh();
  },

  /** Replays in insertion order. Stops at the first network failure; parks server-rejected entries as `failed`. */
  async replay(): Promise<{ sent: number; failed: number; remaining: number }> {
    if (!sender || state.syncing || !hasIdb()) return { sent: 0, failed: 0, remaining: state.entries.length };
    setState({ syncing: true });
    let sent = 0;
    let failed = 0;
    try {
      await refresh();
      for (const entry of state.entries) {
        const outcome = await sender(entry);
        if (outcome.kind === 'ok') {
          await run('readwrite', (s) => s.delete(entry.id));
          sent++;
        } else if (outcome.kind === 'offline') {
          break;
        } else {
          const parked: OutboxEntry = {
            ...entry,
            attempts: entry.attempts + 1,
            status: 'failed',
            last_error: outcome.message,
          };
          await run('readwrite', (s) => s.put(parked));
          failed++;
        }
      }
    } finally {
      await refresh();
      setState({ syncing: false, last_synced_at: sent > 0 ? Date.now() : state.last_synced_at });
    }
    if (sent > 0 && typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('cadence:data-changed'));
    return { sent, failed, remaining: state.entries.length };
  },

  /** Unsynced mutations as a downloadable JSON blob ("Export unsynced", 06 §2.6). */
  exportBlob(): Blob {
    return new Blob([JSON.stringify({ db: OUTBOX_DB, exported_at: new Date().toISOString(), entries: state.entries }, null, 2)], {
      type: 'application/json',
    });
  },
};
