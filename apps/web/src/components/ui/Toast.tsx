'use client';

import { AlertTriangle, Check, CircleAlert, Sparkles, Undo2, X } from 'lucide-react';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { api, notifyDataChanged, type UndoAction } from '../../lib/client/api';
import { humanizeError } from '../../lib/client/humanize';

export interface ToastInput {
  title: string;
  detail?: string;
  tone?: 'ok' | 'info' | 'attn' | 'err';
  /** One-tap undo. Either a server UndoRef or a custom compensating action. */
  undo?: UndoAction;
  action?: { label: string; onClick: () => void };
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

const toastTones = {
  ok: { Icon: Check, border: 'border-l-accent', icon: 'text-accent' },
  info: { Icon: Sparkles, border: 'border-l-cobalt', icon: 'text-cobalt' },
  attn: { Icon: AlertTriangle, border: 'border-l-gold', icon: 'text-gold' },
  err: { Icon: CircleAlert, border: 'border-l-coral', icon: 'text-coral' },
};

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
        window.setTimeout(() => dismiss(id), toast.ttlMs ?? (toast.undo || toast.action ? 7000 : 4200)),
      );
    },
    [dismiss],
  );

  const fail = useCallback((title: string, error: unknown) => push({ title, detail: humanizeError(error), tone: 'err', ttlMs: 6500 }), [push]);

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
        push({ title: "Couldn't undo", detail: humanizeError(error), tone: 'err' });
      }
    },
    [dismiss, push],
  );

  const value = useMemo(() => ({ push, fail }), [push, fail]);

  return (
    <ToastContext.Provider value={value}>
      {children}
      <div className="pointer-events-none fixed inset-x-0 top-[calc(env(safe-area-inset-top)+68px)] z-[90] flex flex-col items-center gap-2 px-4 md:bottom-7 md:top-auto">
        {items.map((item) => {
          const { Icon, border, icon } = toastTones[item.tone ?? 'ok'];
          const isError = item.tone === 'err';
          const action = item.action;
          return (
            <div
              key={item.id}
              className={`animate-enter pointer-events-auto flex w-full max-w-[440px] items-start gap-2 rounded-2xl border border-line-strong border-l-4 bg-elevated py-2 pl-3.5 pr-2 text-ink shadow-[0_6px_24px_-8px_rgb(0_0_0/0.24)] ${border}`}
            >
              <Icon size={17} className={`mt-1 shrink-0 ${icon}`} aria-hidden />
              <div className="min-w-0 flex-1 py-0.5">
                <div role={isError ? 'alert' : 'status'} aria-live={isError ? 'assertive' : 'polite'}>
                  <p className="break-words text-[13.5px] font-semibold">{item.title}</p>
                  {item.detail ? <p className="line-clamp-2 break-words text-[12px] leading-snug text-ink-2">{item.detail}</p> : null}
                </div>
                {action || item.undo ? (
                  <div className="mt-2 flex flex-wrap gap-2">
                    {action ? (
                      <button
                        type="button"
                        disabled={item.busy}
                        className="btn btn-sm"
                        onClick={() => {
                          action.onClick();
                          dismiss(item.id);
                        }}
                      >
                        {action.label}
                      </button>
                    ) : null}
                    {item.undo ? (
                      <button type="button" disabled={item.busy} onClick={() => void runUndo(item)} className="btn btn-sm">
                        <Undo2 size={13} aria-hidden />
                        {item.busy ? 'Undoing…' : 'Undo'}
                      </button>
                    ) : null}
                  </div>
                ) : null}
              </div>
              <button type="button" onClick={() => dismiss(item.id)} aria-label="Dismiss" className="btn btn-quiet btn-icon btn-sm shrink-0">
                <X size={16} aria-hidden />
              </button>
            </div>
          );
        })}
      </div>
    </ToastContext.Provider>
  );
}
