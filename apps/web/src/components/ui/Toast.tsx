'use client';

import { Check, CircleAlert, Undo2, X } from 'lucide-react';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { UndoRef } from '@cadence/contracts';
import { api, errorMessage, notifyDataChanged } from '../../lib/client/api';

export interface ToastInput {
  title: string;
  detail?: string;
  tone?: 'ok' | 'attn' | 'err';
  /** One-tap undo. Either a server UndoRef or a custom compensating action. */
  undo?: UndoRef | (() => Promise<void>) | null;
  ttlMs?: number;
}

interface ToastItem extends ToastInput {
  id: number;
  busy: boolean;
}

interface ToastApi {
  push: (toast: ToastInput) => void;
  /** Convenience for failed writes: "Nothing was changed" style messages. */
  fail: (title: string, error: unknown) => void;
}

const ToastContext = createContext<ToastApi | null>(null);

export function useToast(): ToastApi {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error('useToast must be used inside <ToastProvider>');
  return ctx;
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const nextId = useRef(1);
  const timers = useRef(new Map<number, number>());

  const dismiss = useCallback((id: number) => {
    const timer = timers.current.get(id);
    if (timer !== undefined) window.clearTimeout(timer);
    timers.current.delete(id);
    setItems((list) => list.filter((t) => t.id !== id));
  }, []);

  const push = useCallback(
    (toast: ToastInput) => {
      const id = nextId.current++;
      setItems((list) => [...list.slice(-2), { ...toast, id, busy: false }]);
      timers.current.set(
        id,
        window.setTimeout(() => dismiss(id), toast.ttlMs ?? (toast.undo ? 7000 : 4200)),
      );
    },
    [dismiss],
  );

  const fail = useCallback((title: string, error: unknown) => push({ title, detail: errorMessage(error), tone: 'err', ttlMs: 6500 }), [push]);

  useEffect(() => {
    const map = timers.current;
    return () => {
      for (const timer of map.values()) window.clearTimeout(timer);
    };
  }, []);

  const runUndo = useCallback(
    async (item: ToastItem) => {
      if (!item.undo) return;
      setItems((list) => list.map((t) => (t.id === item.id ? { ...t, busy: true } : t)));
      try {
        if (typeof item.undo === 'function') await item.undo();
        else await api.undo(item.undo);
        notifyDataChanged();
        dismiss(item.id);
        push({ title: 'Reverted.', tone: 'ok' });
      } catch (error) {
        dismiss(item.id);
        push({ title: "Couldn't undo", detail: errorMessage(error), tone: 'err' });
      }
    },
    [dismiss, push],
  );

  const value = useMemo(() => ({ push, fail }), [push, fail]);

  return (
    <ToastContext.Provider value={value}>
      {children}
      <div
        aria-live="polite"
        className="pointer-events-none fixed inset-x-0 top-[calc(env(safe-area-inset-top)+68px)] z-[90] flex flex-col items-center gap-2 px-4 md:bottom-7 md:top-auto"
      >
        {items.map((item) => (
          <div
            key={item.id}
            role={item.tone === 'err' ? 'alert' : 'status'}
            className="animate-enter pointer-events-auto flex w-full max-w-[440px] items-center gap-3 rounded-full bg-ink py-1.5 pl-4 pr-1.5 text-bg"
            style={{ boxShadow: 'var(--shadow-sheet)' }}
          >
            {item.tone === 'err' ? (
              <CircleAlert size={16} className="shrink-0 text-err" aria-hidden />
            ) : (
              <Check size={16} className="shrink-0 opacity-80" aria-hidden />
            )}
            <div className="min-w-0 flex-1">
              <p className="truncate text-[13.5px] font-semibold">{item.title}</p>
              {item.detail ? <p className="truncate text-[12px] opacity-70">{item.detail}</p> : null}
            </div>
            {item.undo ? (
              <button
                type="button"
                disabled={item.busy}
                onClick={() => void runUndo(item)}
                className="inline-flex h-9 min-w-[36px] shrink-0 items-center gap-1.5 rounded-full bg-bg px-3.5 text-[12.5px] font-semibold text-ink transition-transform active:scale-[0.97] disabled:opacity-60"
              >
                <Undo2 size={13} aria-hidden />
                {item.busy ? 'Undoing…' : 'Undo'}
              </button>
            ) : null}
            <button type="button" onClick={() => dismiss(item.id)} aria-label="Dismiss" className="grid h-9 min-w-[36px] shrink-0 place-items-center rounded-full opacity-70 transition-opacity hover:opacity-100">
              <X size={14} />
            </button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}
