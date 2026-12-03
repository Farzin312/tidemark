'use client';

import { AlertTriangle, CircleAlert, CloudOff, Info, LoaderCircle, RefreshCw, ServerOff, X } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useLayoutEffect, useId, useRef, useState, type HTMLAttributes, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type TouchEvent } from 'react';
import { createPortal } from 'react-dom';
import { useMounted } from '../../lib/client/hooks';
import { ApiError } from '../../lib/client/api';
import { humanizeError } from '../../lib/client/humanize';

export function cx(...parts: (string | false | null | undefined)[]): string {
  return parts.filter(Boolean).join(' ');
}

// ─────────────────────────────────────────────────────────────── editorial structure

/**
 * Section head: a quiet eyebrow title with an optional aside. `index` is still accepted so older call sites
 * compile, but it is never rendered — sections are not numbered.
 */
export function SectionHead({
  title,
  aside,
  sub,
  className,
}: {
  /** @deprecated Accepted for backward compatibility; not rendered. */
  index?: string;
  title: ReactNode;
  aside?: ReactNode;
  sub?: ReactNode;
  className?: string;
}) {
  return (
    <header className={cx('flex items-end justify-between gap-3 pb-3', className)}>
      <div className="min-w-0">
        <h2 className="eyebrow flex items-center gap-2 !text-ink-2">
          <span className="h-[3px] w-4 shrink-0 rounded-[2px] bg-accent" aria-hidden />
          <span className="min-w-0">{title}</span>
        </h2>
        {sub ? <p className="mt-1.5 max-w-[62ch] text-[12.5px] leading-snug text-ink-3">{sub}</p> : null}
      </div>
      {aside ? <div className="flex min-w-0 shrink-0 items-center gap-2">{aside}</div> : null}
    </header>
  );
}

export function PageHeader({
  eyebrow,
  title,
  lede,
  actions,
  art,
}: {
  eyebrow?: ReactNode;
  title: ReactNode;
  lede?: ReactNode;
  actions?: ReactNode;
  /** Optional artwork beside the title (a `TideAvatar`, a medal). Decorative: keep it under 64px. */
  art?: ReactNode;
}) {
  return (
    <header className="flex flex-col gap-4 pb-6 pt-1 md:flex-row md:items-end md:justify-between md:gap-6">
      <div className={cx('min-w-0', art ? 'flex items-center gap-4' : null)}>
        {art ? <div className="shrink-0">{art}</div> : null}
        <div className="min-w-0">
          {eyebrow && <p className="eyebrow mb-2 !text-accent-ink">{eyebrow}</p>}
          <h1 className="text-[27px] font-semibold leading-[1.08] tracking-[-0.035em] text-ink sm:text-[31px] md:text-[35px]">{title}</h1>
          {lede ? <p className="mt-2 max-w-[62ch] text-[14px] leading-snug text-ink-2">{lede}</p> : null}
        </div>
      </div>
      {actions ? <div className="no-scrollbar flex min-w-0 flex-wrap items-center gap-2 md:justify-end">{actions}</div> : null}
    </header>
  );
}

// ─────────────────────────────────────────────────────────────── cards

/** Brand tints for a tactile card. `ok` is Electric Cobalt (the palette carries no second success hue). */
export type CardTone = 'accent' | 'coral' | 'gold' | 'cobalt' | 'violet' | 'ok' | 'attn' | 'err' | 'sunken';

/**
 * The tactile card: a flat elevated tile with a hairline and a solid 2px lip. Reserved, like `.panel`, for a
 * surface that must read as one object (a stat, the Tide companion, an award). Page sections stay `.band`s,
 * and a card never sits inside another card. `press` adds the lift-and-press response for a clickable card.
 */
export function Card({
  tone,
  press = false,
  padded = true,
  className,
  children,
  ...rest
}: {
  tone?: CardTone;
  press?: boolean;
  padded?: boolean;
} & HTMLAttributes<HTMLDivElement>) {
  return (
    <div data-tone={tone} className={cx('card', press && 'card-press', padded && 'p-4', className)} {...rest}>
      {children}
    </div>
  );
}

/**
 * One figure on a tactile card: a label, a value (pass a `<Num>` or `<Skeleton>`; never a made-up number), an
 * optional unit, icon and supporting line. With `href` the whole card is one link.
 */
export function StatCard({
  label,
  value,
  unit,
  sub,
  icon,
  tone,
  href,
  className,
}: {
  label: ReactNode;
  value: ReactNode;
  unit?: ReactNode;
  sub?: ReactNode;
  icon?: ReactNode;
  tone?: CardTone;
  href?: string;
  className?: string;
}) {
  const body = (
    <>
      <div className="flex items-center justify-between gap-2">
        <p className="eyebrow min-w-0 truncate !text-ink-2">{label}</p>
        {icon ? <span className="shrink-0 text-ink-2">{icon}</span> : null}
      </div>
      <p className="mt-2.5 flex items-baseline gap-1.5">
        <span className="num num-display text-[28px] font-semibold leading-none text-ink">{value}</span>
        {unit ? <span className="text-[12.5px] font-medium text-ink-3">{unit}</span> : null}
      </p>
      {sub ? <p className="mt-2 text-[12px] leading-snug text-ink-3">{sub}</p> : null}
    </>
  );
  if (href) {
    return (
      <Link href={href} data-tone={tone} className={cx('card card-press block p-4', className)}>
        {body}
      </Link>
    );
  }
  return (
    <div data-tone={tone} className={cx('card p-4', className)}>
      {body}
    </div>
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
    <div role="radiogroup" aria-label={label} data-size={size} className={cx('seg', className)}>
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
          className="seg-opt"
        >
          {opt.label}
        </button>
      ))}
    </div>
  );
}

/**
 * The on/off switch: a 44 × 26 Electric Cobalt track inside a 44 × 44 touch target on phones. Name it with
 * `label` (visible elsewhere? pass `labelledBy` instead). The thumb is a flat disc on a solid lip, no blur.
 */
export function Switch({
  on,
  onChange,
  disabled,
  label,
  labelledBy,
  describedBy,
  className,
}: {
  on: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  label?: string;
  labelledBy?: string;
  describedBy?: string;
  className?: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={labelledBy ? undefined : label}
      aria-labelledby={labelledBy}
      aria-describedby={describedBy}
      disabled={disabled}
      onClick={() => onChange(!on)}
      className={cx('inline-flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-full disabled:cursor-not-allowed sm:min-h-[32px]', className)}
    >
      <span
        aria-hidden
        className={cx(
          'relative inline-flex h-[26px] w-[44px] items-center rounded-full border transition-colors duration-200 ease-out',
          disabled ? 'border-line bg-surface' : on ? 'border-accent bg-accent' : 'border-line-strong bg-sunken',
        )}
      >
        <span
          className="pointer-events-none block h-[20px] w-[20px] rounded-full bg-elevated transition-transform duration-200 ease-out"
          style={{ transform: on ? 'translateX(20px)' : 'translateX(2px)', boxShadow: '0 1.5px 0 var(--line-strong)' }}
        />
      </span>
    </button>
  );
}

export interface ViewTab<T extends string> {
  value: T;
  label: ReactNode;
  /** A count or short status shown beside the label. */
  badge?: ReactNode;
  /** `attn` fills the badge with the accent: something is waiting on the user. */
  badgeTone?: 'attn';
}

/**
 * The editorial underline tab bar: one view at a time under a page's horizon. Arrow keys, Home and End move
 * between tabs; the bar scrolls sideways on phones instead of wrapping. Pair each view with
 * `<div role="tabpanel" aria-label=…>`.
 */
export function ViewTabs<T extends string>({
  value,
  options,
  onChange,
  label,
  className,
}: {
  value: T;
  options: readonly ViewTab<T>[];
  onChange: (value: T) => void;
  label: string;
  className?: string;
}) {
  const listRef = useRef<HTMLDivElement>(null);

  // Keep the active tab inside the sideways-scrolling bar (e.g. landing on `?tab=awards` on a phone). Only the bar
  // scrolls — never the page — so a deep link doesn't jump the viewport.
  useEffect(() => {
    const list = listRef.current;
    const el = list?.querySelector<HTMLElement>(`[data-tab="${CSS.escape(value)}"]`);
    if (!list || !el || list.scrollWidth <= list.clientWidth) return;
    const box = list.getBoundingClientRect();
    const tab = el.getBoundingClientRect();
    if (tab.left < box.left) list.scrollLeft += tab.left - box.left;
    else if (tab.right > box.right) list.scrollLeft += tab.right - box.right;
  }, [value]);

  const select = (next: T, focus: boolean) => {
    onChange(next);
    const el = listRef.current?.querySelector<HTMLElement>(`[data-tab="${CSS.escape(next)}"]`);
    if (!el) return;
    if (focus) el.focus({ preventScroll: true });
    el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const at = options.findIndex((o) => o.value === value);
    const last = options.length - 1;
    const to = event.key === 'ArrowRight' ? (at >= last ? 0 : at + 1) : event.key === 'ArrowLeft' ? (at <= 0 ? last : at - 1) : event.key === 'Home' ? 0 : event.key === 'End' ? last : -1;
    const next = options[to];
    if (!next) return;
    event.preventDefault();
    select(next.value, true);
  };

  return (
    <div ref={listRef} role="tablist" aria-label={label} className={cx('tabs no-scrollbar', className)} onKeyDown={onKeyDown}>
      {options.map((opt) => {
        const on = opt.value === value;
        return (
          <button key={opt.value} type="button" role="tab" aria-selected={on} tabIndex={on ? 0 : -1} data-on={on} data-tab={opt.value} onClick={() => select(opt.value, false)} className="tab">
            {opt.label}
            {opt.badge !== undefined && opt.badge !== null && opt.badge !== false ? (
              <span className="tab-badge" data-tone={opt.badgeTone}>
                {opt.badge}
              </span>
            ) : null}
          </button>
        );
      })}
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

/**
 * A flat progress meter: one solid fill on a solid track. A known `0` is the clean empty track; a `null` value
 * draws the hatched "unknown" track instead. `tone="muted"` is the quiet fill for locked or inactive progress.
 */
export function Meter({
  value,
  max,
  tone = 'accent',
  height = 3,
  label,
}: {
  value: number | null;
  max: number | null;
  tone?: 'accent' | 'ink' | 'muted' | 'ok' | 'gold' | 'cobalt' | 'coral' | 'violet' | 'attn' | 'err';
  height?: number;
  label?: string;
}) {
  const known = value !== null && max !== null && max > 0;
  const pct = known ? Math.min(100, Math.max(0, (value / max) * 100)) : 0;
  const color = {
    accent: 'var(--accent)',
    ink: 'var(--ink)',
    muted: 'var(--line-strong)',
    ok: 'var(--ok)',
    gold: 'var(--gold-bright)',
    cobalt: 'var(--cobalt)',
    coral: 'var(--coral)',
    violet: 'var(--violet)',
    attn: 'var(--gold)',
    err: 'var(--err)',
  }[tone];
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={known ? Math.round(pct) : undefined}
      aria-valuetext={known ? undefined : 'unknown'}
      className={cx('relative w-full overflow-hidden rounded-full bg-sunken', !known && 'hatch !bg-transparent')}
      style={{ height }}
    >
      {known ? (
        <div className="h-full w-full origin-left rounded-full transition-transform duration-700 ease-out" style={{ transform: `scaleX(${pct / 100})`, background: color }} />
      ) : null}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────── states

/**
 * A loading placeholder. It is a block-level `<span>`, so it is valid anywhere a number or a line of copy
 * goes, including inside a `<p>` (pass `inline-block` to sit on the text line).
 */
export function Skeleton({ className }: { className?: string }) {
  return <span className={cx('skel', className)} aria-hidden />;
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

/**
 * Open, frameless empty state: typography on the canvas, so it never draws a box inside a section. `art` puts
 * a piece of artwork above the title: a Tide pose (`<TideMascot size={96} … />`), a locked medal.
 */
export function EmptyState({ title, children, action, art, className }: { title: string; children?: ReactNode; action?: ReactNode; art?: ReactNode; className?: string }) {
  return (
    <div className={cx('flex flex-col items-center px-4 py-10 text-center', className)}>
      {art ? <div className="mb-4 flex justify-center">{art}</div> : null}
      <p className="text-[16.5px] font-semibold leading-tight tracking-[-0.015em] text-ink">{title}</p>
      {children ? <p className="mx-auto mt-1.5 max-w-[44ch] text-[13.5px] leading-snug text-ink-3">{children}</p> : null}
      {action ? <div className="mt-4 flex flex-wrap justify-center gap-2">{action}</div> : null}
    </div>
  );
}

/** "Couldn't refresh · Retry" — the affected section only; nothing else on the page is blocked. */
export function LoadError({ error, onRetry, what, compact = false }: { error: unknown; onRetry?: () => void; what: string; compact?: boolean }) {
  const api = error instanceof ApiError ? error : null;
  const Icon = api?.offline ? CloudOff : api?.unavailable ? ServerOff : RefreshCw;
  const headline = api?.offline
    ? `Offline: ${what} loads when you reconnect`
    : api?.unavailable
      ? `${what} unavailable`
      : `Couldn't load ${what}`;
  return (
    <div
      role="alert"
      className={cx('card flex items-start gap-3 text-ink-2', compact ? 'px-3.5 py-3' : 'px-4 py-4')}
    >
      <Icon size={17} className="mt-0.5 shrink-0 text-ink-3" aria-hidden />
      <div className="min-w-0 flex-1">
        <p className="text-[13.5px] font-semibold text-ink first-letter:uppercase">{headline}</p>
        <p className="mt-0.5 break-words text-[12.5px] text-ink-3">
          {humanizeError(error)}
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
    <p role="alert" className="rounded-xl border border-err/45 bg-err/5 px-3 py-2 text-[12.5px] font-medium text-err">
      {humanizeError(error)}
    </p>
  );
}

export interface NoticeBannerProps {
  tone?: 'info' | 'attn' | 'err';
  title?: string;
  children: ReactNode;
  dismissible?: boolean;
  onDismiss?: () => void;
  action?: ReactNode;
  className?: string;
}

const noticeTones = {
  info: { Icon: Info, border: 'border-l-cobalt', icon: 'text-cobalt-ink' },
  attn: { Icon: AlertTriangle, border: 'border-l-gold', icon: 'text-gold-ink' },
  err: { Icon: CircleAlert, border: 'border-l-coral', icon: 'text-coral-ink' },
};

export function NoticeBanner({ tone = 'info', title, children, dismissible, onDismiss, action, className }: NoticeBannerProps) {
  const [dismissed, setDismissed] = useState(false);
  if (dismissed) return null;
  const { Icon, border, icon } = noticeTones[tone];
  return (
    <div className={cx('flex items-start gap-2.5 rounded-xl border border-line border-l-4 bg-elevated px-3.5 py-2.5 text-[13px]', border, className)}>
      <Icon size={16} className={cx('mt-0.5 shrink-0', icon)} aria-hidden />
      <div className="min-w-0 flex-1">
        <div role={tone === 'err' ? 'alert' : 'status'} className="break-words text-ink-2">
          {title ? <p className="font-semibold text-ink">{title}</p> : null}
          <div>{children}</div>
        </div>
        {action ? <div className="mt-2">{action}</div> : null}
      </div>
      {dismissible ? (
        <button
          type="button"
          className="btn btn-quiet btn-icon btn-sm shrink-0"
          aria-label="Dismiss notice"
          onClick={() => {
            setDismissed(true);
            onDismiss?.();
          }}
        >
          <X size={16} aria-hidden />
        </button>
      ) : null}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────── sheets & modals

// Nested sheets share the background lock, even if the parent unmounts first.
let openSheets = 0;
let unlockBackground: (() => void) | undefined;
function lockSheetBackground() {
  if (openSheets++ === 0) {
    const root = document.querySelector<HTMLElement>('[data-app-shell]');
    const wasInert = root?.inert ?? false;
    const overflow = document.body.style.overflow;
    if (root) root.inert = true;
    document.body.style.overflow = 'hidden';
    unlockBackground = () => {
      if (root) root.inert = wasInert;
      document.body.style.overflow = overflow;
    };
  }
  return () => {
    if (--openSheets === 0) {
      unlockBackground?.();
      unlockBackground = undefined;
    }
  };
}

export interface ConfirmDialogProps {
  open: boolean;
  title: string;
  description: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: 'danger' | 'primary';
  busy?: boolean;
  onConfirm: () => void | Promise<void>;
  onCancel: () => void;
}

export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  tone = 'primary',
  busy = false,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const backdropPress = useRef(false);
  const mounted = useMounted();
  const titleId = useId();
  const descriptionId = useId();

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!open || !dialog) return;
    const trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    backdropPress.current = false;
    dialog.showModal();
    cancelRef.current?.focus({ preventScroll: true });
    const unlock = lockSheetBackground();
    return () => {
      unlock();
      dialog.close();
      if (trigger?.isConnected && document.activeElement === document.body) trigger.focus({ preventScroll: true });
    };
  }, [open, mounted]);

  if (!open || !mounted) return null;
  return createPortal(
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      aria-busy={busy}
      className="fixed inset-0 m-0 h-dvh max-h-none w-screen max-w-none items-center justify-center border-0 bg-transparent p-4 text-ink open:flex backdrop:bg-[var(--scrim)]"
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onCancel();
      }}
      onPointerDown={(event) => {
        backdropPress.current = event.target === event.currentTarget;
      }}
      onClick={(event) => {
        const clickedBackdrop = backdropPress.current && event.target === event.currentTarget;
        backdropPress.current = false;
        if (clickedBackdrop && !busy) onCancel();
      }}
    >
      <div className="max-h-full w-full max-w-md overflow-y-auto overscroll-contain rounded-2xl border border-line-strong bg-elevated p-5 shadow-[var(--shadow-sheet)] sm:p-6">
        <h2 id={titleId} className="display text-xl">{title}</h2>
        <div id={descriptionId} className="mt-2 break-words text-[13.5px] leading-relaxed text-ink-2">{description}</div>
        <div className="mt-5 flex flex-wrap justify-end gap-2">
          <button ref={cancelRef} type="button" className="btn" disabled={busy} onClick={onCancel}>{cancelLabel}</button>
          <button
            type="button"
            disabled={busy}
            className={cx('btn', tone === 'danger'
              ? 'border-coral bg-coral-soft text-coral-ink hover:!border-coral-ink hover:!bg-coral-soft disabled:border-line disabled:bg-surface disabled:text-ink-3 disabled:opacity-100'
              : 'btn-primary')}
            onClick={() => void onConfirm()}
          >
            {busy ? <LoaderCircle size={16} className="motion-safe:animate-spin" aria-hidden /> : null}
            {confirmLabel}
          </button>
        </div>
      </div>
    </dialog>,
    document.body,
  );
}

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
  const dialogRef = useRef<HTMLDialogElement>(null);
  const mounted = useMounted();
  const closeRef = useRef(onClose);
  useLayoutEffect(() => { closeRef.current = onClose; }, [onClose]);
  const titleId = useId();
  const drag = useRef<{ y0: number; dy: number } | null>(null);

  // Phones: the header is a drag handle — pull the sheet down to dismiss it.
  const onDragStart = (event: TouchEvent) => {
    if (window.matchMedia('(min-width: 640px)').matches) return;
    drag.current = { y0: event.touches[0]?.clientY ?? 0, dy: 0 };
  };
  const onDragMove = (event: TouchEvent) => {
    const d = drag.current;
    const panel = panelRef.current;
    if (!d || !panel) return;
    d.dy = Math.max(0, (event.touches[0]?.clientY ?? d.y0) - d.y0);
    panel.style.transition = 'none';
    panel.style.transform = `translateY(${d.dy}px)`;
  };
  const onDragEnd = () => {
    const d = drag.current;
    const panel = panelRef.current;
    drag.current = null;
    if (!d || !panel) return;
    panel.style.transition = 'transform 220ms var(--ease-out)';
    panel.style.transform = '';
    if (d.dy > 96) onClose();
  };

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!open || !dialog) return;
    const trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    dialog.showModal();
    panelRef.current?.focus({ preventScroll: true });
    const unlock = lockSheetBackground();
    return () => {
      unlock();
      dialog.close();
      if (trigger?.isConnected && document.activeElement === document.body) trigger.focus({ preventScroll: true });
    };
  }, [open, mounted]);

  const onDialogKeyDown = (event: ReactKeyboardEvent<HTMLDialogElement>) => {
    const panel = panelRef.current;
    if (event.defaultPrevented || !panel || (event.target as Element).closest('dialog') !== event.currentTarget) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeRef.current();
      return;
    }
    if (event.key !== 'Tab') return;
    const stops = Array.from(panel.querySelectorAll<HTMLElement>('a[href],button,input,textarea,select,summary,[tabindex],[contenteditable="true"]'))
      .filter((el) => el.tabIndex >= 0 && !el.matches(':disabled') && !el.closest('[inert]') && el.getClientRects().length > 0);
    const first = stops[0];
    const last = stops.at(-1);
    const active = document.activeElement;
    if (!first || (event.shiftKey ? active === first || !stops.includes(active as HTMLElement) : active === last)) {
      event.preventDefault();
      (event.shiftKey ? last ?? panel : first ?? panel).focus();
    }
  };

  if (!open || !mounted) return null;
  const center = side === 'center';
  return createPortal(
    <dialog ref={dialogRef} aria-labelledby={titleId} onKeyDown={onDialogKeyDown}
      onCancel={(event) => { event.preventDefault(); closeRef.current(); }}
      className={cx('fixed inset-0 m-0 h-dvh max-h-none w-screen max-w-none border-0 bg-transparent p-0 text-ink open:flex backdrop:bg-transparent', center ? 'items-end justify-center sm:items-center sm:p-6' : 'items-end justify-end sm:items-stretch')}>
      <div aria-hidden="true" className="fade-in absolute inset-0 cursor-default" style={{ background: 'var(--scrim)' }} onClick={onClose} />
      <div
        ref={panelRef}
        tabIndex={-1}
        style={{ maxWidth: width, boxShadow: 'var(--shadow-sheet)' }}
        className={cx(
          'relative flex max-h-[92dvh] w-full flex-col bg-elevated text-ink outline-none',
          kinetic && 'kinetic',
          center
            ? 'sheet-in-up rounded-t-[24px] sm:max-h-[88dvh] sm:rounded-[24px]'
            : 'sheet-side rounded-t-[24px] sm:max-h-none sm:rounded-none',
        )}
      >
        <header
          className="relative flex touch-none items-center justify-between gap-3 border-b border-line pb-3 pl-5 pr-2.5 pt-5 sm:touch-auto sm:pl-7 sm:pr-4 sm:pt-4"
          onTouchStart={onDragStart}
          onTouchMove={onDragMove}
          onTouchEnd={onDragEnd}
          onTouchCancel={onDragEnd}
        >
          <span className="absolute left-1/2 top-2 h-[5px] w-10 -translate-x-1/2 rounded-full bg-line-strong sm:hidden" aria-hidden />
          <div className="min-w-0">
            {eyebrow ? <p className="eyebrow mb-1">{eyebrow}</p> : null}
            <h2 id={titleId} className="display truncate text-[20px] text-ink sm:text-[22px]">
              {title}
            </h2>
          </div>
          <button type="button" className="btn btn-quiet btn-icon !h-11 !w-11 shrink-0 sm:!h-10 sm:!w-10" onClick={onClose} aria-label="Close">
            <X size={18} />
          </button>
        </header>
        <div className="scroll-quiet min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 py-5 sm:px-7">{children}</div>
        {footer ? <footer className="safe-b border-t border-line bg-elevated px-5 py-3.5 sm:px-7">{footer}</footer> : null}
      </div>
    </dialog>,
    document.body,
  );
}

/** Dashed chip that marks a write still sitting in the offline outbox. */
export function QueuedChip() {
  return (
    <span className="chip chip-dashed" data-tip="Saved here. Syncs when online.">
      queued
    </span>
  );
}

/** `DEV` / `STAGING` badge. Renders nothing in production (or while the environment is unknown). */
export function EnvPill({ env, className }: { env: string | null | undefined; className?: string }) {
  if (env !== 'development' && env !== 'staging') return null;
  return (
    <span className={cx('env-pill', className)} title={env === 'development' ? 'Development environment' : 'Staging environment'}>
      {env === 'development' ? 'Dev' : 'Staging'}
    </span>
  );
}

export function Kbd({ children }: { children: ReactNode }) {
  return (
    <kbd className="font-mono inline-flex h-[22px] min-w-[22px] items-center justify-center rounded-md border border-line-strong bg-elevated px-1.5 text-[11px] text-ink-2 shadow-[0_1.5px_0_var(--line-strong)]">
      {children}
    </kbd>
  );
}
