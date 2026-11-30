'use client';

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { DATA_EVENT } from './api';
import { outbox, type OutboxState } from './outbox';

export interface ApiState<T> {
  data: T | null;
  error: unknown;
  loading: boolean;
  /** True only before the first successful or failed response for this key. */
  initial: boolean;
  reload: () => void;
  setData: (next: T | null | ((prev: T | null) => T | null)) => void;
}

/**
 * Keyed reader with stale-while-revalidate: the previous value stays on screen while a new key loads.
 * Re-fetches whenever any surface announces a write (`notifyDataChanged`) or the outbox drains.
 * Pass `key = null` to skip fetching.
 */
export function useApi<T>(key: string | null, fetcher: (signal: AbortSignal) => Promise<T>): ApiState<T> {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState<boolean>(key !== null);
  const [settledKey, setSettledKey] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const fetcherRef = useRef(fetcher);

  useEffect(() => {
    fetcherRef.current = fetcher;
  });

  useEffect(() => {
    if (key === null) {
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    fetcherRef
      .current(controller.signal)
      .then((value) => {
        if (controller.signal.aborted) return;
        setData(value);
        setError(null);
        setSettledKey(key);
        setLoading(false);
      })
      .catch((cause: unknown) => {
        if (controller.signal.aborted) return;
        setError(cause);
        setSettledKey(key);
        setLoading(false);
      });
    return () => controller.abort();
  }, [key, tick]);

  useEffect(() => {
    const onChange = () => setTick((t) => t + 1);
    window.addEventListener(DATA_EVENT, onChange);
    return () => window.removeEventListener(DATA_EVENT, onChange);
  }, []);

  const reload = useCallback(() => setTick((t) => t + 1), []);
  return { data, error, loading, initial: settledKey === null && key !== null, reload, setData };
}

export function useOutbox(): OutboxState {
  return useSyncExternalStore(outbox.subscribe, outbox.getSnapshot, outbox.getServerSnapshot);
}

function subscribeOnline(listener: () => void): () => void {
  window.addEventListener('online', listener);
  window.addEventListener('offline', listener);
  return () => {
    window.removeEventListener('online', listener);
    window.removeEventListener('offline', listener);
  };
}

export function useOnline(): boolean {
  return useSyncExternalStore(
    subscribeOnline,
    () => navigator.onLine,
    () => true,
  );
}

/** A wall-clock tick. Timers derive from absolute timestamps, so backgrounding never drifts them (06 §2.5). */
export function useNow(intervalMs: number, active = true): number {
  const [now, setNow] = useState<number>(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const id = window.setInterval(() => setNow(Date.now()), intervalMs);
    const onVisible = () => {
      if (document.visibilityState === 'visible') setNow(Date.now());
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [intervalMs, active]);
  return now;
}

/** False during SSR and the first client render; true afterwards. Guards browser-only values. */
export function useMounted(): boolean {
  return useSyncExternalStore(
    subscribeNever,
    () => true,
    () => false,
  );
}
function subscribeNever(): () => void {
  return () => undefined;
}

export function useDebounced<T>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const id = window.setTimeout(() => setDebounced(value), delayMs);
    return () => window.clearTimeout(id);
  }, [value, delayMs]);
  return debounced;
}

/** Small persisted client preference (device-local, never a secret). */
export function useLocalState<T>(storageKey: string, fallback: T): [T, (next: T) => void] {
  const [value, setValue] = useState<T>(fallback);
  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(storageKey);
      if (raw !== null) setValue(JSON.parse(raw) as T);
    } catch {
      /* unreadable storage: keep the fallback */
    }
  }, [storageKey]);
  const update = useCallback(
    (next: T) => {
      setValue(next);
      try {
        window.localStorage.setItem(storageKey, JSON.stringify(next));
      } catch {
        /* storage full or blocked: the in-memory value still applies */
      }
    },
    [storageKey],
  );
  return [value, update];
}
