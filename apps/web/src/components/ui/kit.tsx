'use client';

import { CloudOff, RefreshCw, ServerOff, X } from 'lucide-react';
import { useEffect, useId, useRef, type ReactNode } from 'react';
import { ApiError, errorMessage } from '../../lib/client/api';

export function cx(...parts: (string | false | null | undefined)[]): string {
  return parts.filter(Boolean).join(' ');
}

// ─────────────────────────────────────────────────────────────── editorial structure

/** Numbered editorial section head: `01 — Where am I`. */
export function SectionHead({
  index,
  title,
  aside,
  sub,
  className,
}: {
  index?: string;
  title: ReactNode;
  aside?: ReactNode;
  sub?: ReactNode;
  className?: string;
}) {
  return (
    <header className={cx('flex items-end justify-between gap-3 pb-3', className)}>
      <div className="min-w-0">
        <div className="flex items-baseline gap-2.5">
          {index ? <span className="idx">{index}</span> : null}
          <h2 className="eyebrow !text-ink-2">{title}</h2>
        </div>
        {sub ? <p className="mt-1 text-[13px] text-ink-3">{sub}</p> : null}
      </div>
      {aside ? <div className="flex shrink-0 items-center gap-2">{aside}</div> : null}
    </header>
  );
}

export function PageHeader({
  eyebrow,
  title,
  lede,
  actions,
}: {
  eyebrow: ReactNode;
  title: ReactNode;
  lede?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <header className="flex flex-col gap-4 pb-7 pt-1 md:flex-row md:items-end md:justify-between">
      <div className="min-w-0">
        <p className="eyebrow">{eyebrow}</p>
        <h1 className="display mt-2 text-[40px] text-ink md:text-[56px]">{title}</h1>
        {lede ? <p className="mt-3 max-w-[60ch] text-[15px] leading-relaxed text-ink-2 md:text-[16.5px]">{lede}</p> : null}
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </header>
  );
}

// ─────────────────────────────────────────────────────────────── controls

export interface SegOption<T extends string> {
  value: T;
  label: ReactNode;
  tip?: string;
}

export function Segmented<T extends string>({
  value,
  options,
  onChange,
  label,
  tone,
  size = 'md',
  className,
}: {
  value: T | null;
  options: readonly SegOption<T>[];
  onChange: (value: T) => void;
  label: string;
  tone?: 'accent';
  size?: 'sm' | 'md';
  className?: string;
}) {
  return (
    <div role="radiogroup" aria-label={label} className={cx('flex flex-wrap gap-1.5', className)}>
      {options.map((opt) => (
        <button
          key={opt.value}
          type="button"
          role="radio"
          aria-checked={value === opt.value}
          data-on={value === opt.value}
          data-tone={tone}
          title={opt.tip}
          onClick={() => onChange(opt.value)}
          className={cx('pill', size === 'sm' && '!min-h-[26px] !px-2.5 !text-[11.5px]')}
        >
          {opt.label}
        </button>
      ))}
    </div>
  );
}

export function Field({ label, hint, children, className }: { label: string; hint?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <label className={cx('block', className)}>
      <span className="label">{label}</span>
      {children}
      {hint ? <span className="mt-1 block text-[11.5px] text-ink-3">{hint}</span> : null}
    </label>
  );
}

/** A thin progress meter. `null` value draws the hatched "unknown" track instead of an empty one. */
export function Meter({
  value,
  max,
  tone = 'accent',
  height = 3,
  label,
}: {
  value: number | null;
  max: number | null;
  tone?: 'accent' | 'ink' | 'ok' | 'gold' | 'cobalt';
  height?: number;
  label?: string;
}) {
  const known = value !== null && max !== null && max > 0;
  const pct = known ? Math.min(100, Math.max(0, (value / max) * 100)) : 0;
  const color = { accent: 'var(--accent)', ink: 'var(--ink)', ok: 'var(--ok)', gold: 'var(--gold)', cobalt: 'var(--cobalt)' }[tone];
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={known ? Math.round(pct) : undefined}
      aria-valuetext={known ? undefined : 'unknown'}
      className={cx('relative w-full overflow-hidden rounded-full bg-line', !known && 'hatch !bg-transparent')}
      style={{ height }}
    >
      {known ? (
        <div className="h-full rounded-full transition-[width] duration-700 ease-spring" style={{ width: `${pct}%`, background: color }} />
      ) : null}
      {known && value === 0 ? <div className="absolute left-0 top-0 h-full w-[2px] bg-ink-3" /> : null}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────── states

export function Skeleton({ className }: { className?: string }) {
  return <div className={cx('skel', className)} aria-hidden />;
}

export function SkeletonRows({ rows = 3, className }: { rows?: number; className?: string }) {
  return (
    <div className={cx('space-y-3', className)} role="status" aria-label="Loading">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="hair pt-3">
          <Skeleton className="h-4 w-2/5" />
          <Skeleton className="mt-2 h-3 w-4/5" />
        </div>
      ))}
    </div>
  );
}

export function EmptyState({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="rounded-2xl border border-dashed border-line-strong px-5 py-7 text-center">
      <p className="display text-[22px] text-ink">{title}</p>
      {children ? <p className="mx-auto mt-2 max-w-[46ch] text-[13.5px] leading-relaxed text-ink-3">{children}</p> : null}
      {action ? <div className="mt-4 flex justify-center gap-2">{action}</div> : null}
    </div>
  );
}

/** "Couldn't refresh · Retry" — the affected section only; nothing else on the page is blocked. */
export function LoadError({ error, onRetry, what, compact = false }: { error: unknown; onRetry?: () => void; what: string; compact?: boolean }) {
  const api = error instanceof ApiError ? error : null;
  const Icon = api?.offline ? CloudOff : api?.unavailable ? ServerOff : RefreshCw;
  const headline = api?.offline
    ? `Offline — ${what} will load when you reconnect`
    : api?.unavailable
      ? `${what} isn't being served by this instance yet`
      : `Couldn't load ${what}`;
  return (
    <div
      role="alert"
      className={cx('flex items-start gap-3 rounded-2xl border border-dashed border-line-strong text-ink-2', compact ? 'px-3.5 py-3' : 'px-5 py-5')}
    >
      <Icon size={17} className="mt-0.5 shrink-0 text-ink-3" aria-hidden />
      <div className="min-w-0 flex-1">
        <p className="text-[13.5px] font-semibold text-ink">{headline}</p>
        <p className="mt-0.5 text-[12.5px] text-ink-3">
          {errorMessage(error)}
          {api && !api.offline ? <span className="num ml-1.5 opacity-80">[{api.code}]</span> : null}
        </p>
      </div>
      {onRetry ? (
        <button type="button" className="btn btn-sm" onClick={onRetry}>
          Retry
        </button>
      ) : null}
    </div>
  );
}

export function InlineError({ error }: { error: unknown }) {
  if (!error) return null;
  return (
    <p role="alert" className="rounded-xl border border-dashed border-err/60 px-3 py-2 text-[12.5px] text-err">
      {errorMessage(error)}
      {error instanceof ApiError && error.field ? <span className="num ml-1.5">({error.field})</span> : null}
    </p>
  );
}

// ─────────────────────────────────────────────────────────────── sheets & modals

/**
 * Drawer / modal. `side="right"` slides in as a rail on desktop and rises as a bottom sheet on phones;
 * `side="center"` is a dialog. Esc closes, focus moves in on open and returns to the trigger on close.
 */
export function Sheet({
  open,
  onClose,
  title,
  eyebrow,
  children,
  footer,
  side = 'right',
  width = 520,
  kinetic = false,
}: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  eyebrow?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  side?: 'right' | 'center';
  width?: number;
  kinetic?: boolean;
}) {
  const panelRef = useRef<HTMLDivElement>(null);
  const titleId = useId();

  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        onClose();
      }
    };
    document.addEventListener('keydown', onKey);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    panelRef.current?.focus();
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = overflow;
      previous?.focus?.();
    };
  }, [open, onClose]);

  if (!open) return null;
  const center = side === 'center';
  return (
    <div className={cx('fixed inset-0 z-[70] flex', center ? 'items-end justify-center sm:items-center sm:p-6' : 'items-end justify-end sm:items-stretch')}>
      <button type="button" aria-label="Close" tabIndex={-1} className="fade-in absolute inset-0 cursor-default" style={{ background: 'var(--scrim)' }} onClick={onClose} />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        style={{ maxWidth: width, boxShadow: 'var(--shadow-sheet)' }}
        className={cx(
          'relative flex max-h-[92dvh] w-full flex-col bg-elevated text-ink outline-none',
          kinetic && 'kinetic',
          center
            ? 'sheet-in-up rounded-t-[26px] sm:max-h-[88dvh] sm:rounded-[26px]'
            : 'sheet-side rounded-t-[26px] sm:max-h-none sm:rounded-none sm:border-l sm:border-line',
        )}
      >
        <header className="flex items-start justify-between gap-4 border-b border-line px-5 pb-4 pt-5 sm:px-7">
          <div className="min-w-0">
            {eyebrow ? <p className="eyebrow mb-1.5">{eyebrow}</p> : null}
            <h2 id={titleId} className="display text-[26px] text-ink">
              {title}
            </h2>
          </div>
          <button type="button" className="btn btn-quiet btn-icon btn-sm shrink-0" onClick={onClose} aria-label="Close">
            <X size={17} />
          </button>
        </header>
        <div className="scroll-quiet min-h-0 flex-1 overflow-y-auto px-5 py-5 sm:px-7">{children}</div>
        {footer ? <footer className="safe-b border-t border-line bg-elevated px-5 py-3.5 sm:px-7">{footer}</footer> : null}
      </div>
    </div>
  );
}

/** Dashed chip that marks a write still sitting in the offline outbox. */
export function QueuedChip() {
  return (
    <span className="chip chip-dashed" data-tip="Saved on this device, not yet synced">
      queued
    </span>
  );
}

export function Kbd({ children }: { children: ReactNode }) {
  return (
    <kbd className="num inline-flex h-[22px] min-w-[22px] items-center justify-center rounded-md border border-line-strong bg-surface px-1.5 text-[11px] text-ink-2">
      {children}
    </kbd>
  );
}
