'use client';

import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from 'react';
import { addMonths, monthGrid, monthLabel, monthOf, shiftMonth, startOfWeek, weekdayHeaders, type DateMarker, type MarkersByDate } from '../../lib/client/calendar';
import { addDays, fmtDate, localDate } from '../../lib/client/format';
import { useMounted } from '../../lib/client/hooks';
import { IconBarbell, IconFuelFlame, IconScaleWave } from '../ui/CadenceIcons';
import { cx } from '../ui/kit';

export type { DateMarker, MarkersByDate };

export interface DateStepperProps {
  date: string;
  onChange: (date: string) => void;
  /** The server-authoritative "today" when the caller has it; the device's date otherwise. */
  today?: string;
  /** Activity per day, drawn as micro-bars under the day number. */
  markersByDate?: MarkersByDate;
  /** Fired with `YYYY-MM` whenever the popover shows a different month, so the caller can load its markers. */
  onMonthChange?: (month: string) => void;
  /** Last selectable day. Omitted: `today`. `null`: no limit. */
  maxDate?: string | null;
  /** 1 = Monday (default) … 6 = Saturday, 7 = Sunday. */
  weekStartsOn?: number;
  className?: string;
  /** @deprecated Use `maxDate={null}`. */
  allowFuture?: boolean;
}

/** Previous / calendar popover / next, plus a "Today" shortcut when browsing another day. */
export function DateStepper({ date, onChange, today: todayProp, markersByDate, onMonthChange, maxDate, weekStartsOn = 1, className, allowFuture = false }: DateStepperProps) {
  const mounted = useMounted();
  const today = todayProp ?? (mounted ? localDate() : date);
  const max = maxDate === undefined ? (allowFuture ? null : today) : maxDate;
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverId = useId();
  const atToday = date === today;
  const atMax = max !== null && date >= max;

  const close = useCallback((refocus: boolean) => {
    setOpen(false);
    if (refocus) triggerRef.current?.focus({ preventScroll: true });
  }, []);

  // Outside press and Escape close the popover; Escape hands focus back to the trigger.
  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => {
      if (event.target instanceof Node && !wrapRef.current?.contains(event.target)) close(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      close(true);
    };
    document.addEventListener('pointerdown', onPointer, true);
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('pointerdown', onPointer, true);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [open, close]);

  const step = 'grid h-11 w-11 place-items-center text-ink-2 transition-colors duration-150 hover:text-ink disabled:opacity-35 md:h-10 md:w-10 rounded-full';

  return (
    <div className={cx('flex flex-wrap items-center gap-1.5', className)}>
      <div ref={wrapRef} className="relative">
        <div className="flex h-11 items-center border border-line bg-elevated md:h-10 rounded-full">
          <button type="button" className={step} aria-label="Previous day" onClick={() => onChange(addDays(date, -1))}>
            <ChevronLeft size={17} aria-hidden />
          </button>
          <button
            ref={triggerRef}
            type="button"
            aria-haspopup="dialog"
            aria-expanded={open}
            aria-controls={open ? popoverId : undefined}
            aria-label={`${fmtDate(date, { year: true })}. Choose a date`}
            onClick={() => setOpen((v) => !v)}
            className="num flex min-h-11 md:min-h-10 items-center whitespace-nowrap rounded-full px-1.5 text-[13px] font-semibold text-ink transition-colors duration-150 hover:text-accent-ink"
          >
            {fmtDate(date)}
          </button>
          <button type="button" className={step} aria-label="Next day" disabled={atMax} onClick={() => onChange(addDays(date, 1))}>
            <ChevronRight size={17} aria-hidden />
          </button>
        </div>
        {open ? (
          <CalendarPopover
            id={popoverId}
            anchor={wrapRef}
            date={date}
            today={today}
            max={max}
            weekStartsOn={weekStartsOn}
            markersByDate={markersByDate}
            onMonthChange={onMonthChange}
            onPick={(next) => {
              onChange(next);
              close(true);
            }}
          />
        ) : null}
      </div>
      {!atToday ? (
        <button type="button" className="btn btn-sm" onClick={() => onChange(today)}>
          Today
        </button>
      ) : null}
    </div>
  );
}

const POPOVER_WIDTH = 336;

/**
 * The month grid under the stepper. One tab stop (roving `tabIndex`): arrows move by day and week, Home / End
 * jump to the ends of the week, PageUp / PageDown change month (with Shift, year). The selected day is filled,
 * the server's "today" is ringed, and days past `max` are inert.
 */
function CalendarPopover({
  id,
  anchor,
  date,
  today,
  max,
  weekStartsOn,
  markersByDate,
  onMonthChange,
  onPick,
}: {
  id: string;
  anchor: RefObject<HTMLDivElement | null>;
  date: string;
  today: string;
  max: string | null;
  weekStartsOn: number;
  markersByDate?: MarkersByDate;
  onMonthChange?: (month: string) => void;
  onPick: (date: string) => void;
}) {
  const [cursor, setCursor] = useState(date);
  const [month, setMonth] = useState(() => monthOf(date));
  const [align, setAlign] = useState<'left' | 'right'>('left');
  const gridRef = useRef<HTMLDivElement>(null);
  const focusCursor = useRef(true);
  const onMonthChangeRef = useRef(onMonthChange);
  useEffect(() => {
    onMonthChangeRef.current = onMonthChange;
  });

  // Hang from whichever edge of the stepper keeps the popover on screen.
  useLayoutEffect(() => {
    const rect = anchor.current?.getBoundingClientRect();
    if (!rect) return;
    const width = Math.min(POPOVER_WIDTH, window.innerWidth - 24);
    setAlign(rect.left + width > window.innerWidth - 12 && rect.right - width >= 12 ? 'right' : 'left');
  }, [anchor]);

  useEffect(() => {
    onMonthChangeRef.current?.(month);
  }, [month]);

  // Keyboard moves carry focus with them; month buttons leave focus where it is.
  useEffect(() => {
    if (!focusCursor.current) return;
    focusCursor.current = false;
    gridRef.current?.querySelector<HTMLElement>(`[data-date="${cursor}"]`)?.focus({ preventScroll: true });
  }, [cursor, month]);

  const clamp = (next: string) => (max !== null && next > max ? max : next);

  const moveTo = (next: string) => {
    const target = clamp(next);
    focusCursor.current = true;
    setCursor(target);
    setMonth(monthOf(target));
  };

  const pageMonth = (delta: number) => {
    const next = addMonths(month, delta);
    if (max !== null && `${next}-01` > max) return;
    setMonth(next);
    // Keep the roving tab stop inside the visible month.
    setCursor((c) => clamp(shiftMonth(c, delta)));
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const key = event.key;
    const next =
      key === 'ArrowLeft'
        ? addDays(cursor, -1)
        : key === 'ArrowRight'
          ? addDays(cursor, 1)
          : key === 'ArrowUp'
            ? addDays(cursor, -7)
            : key === 'ArrowDown'
              ? addDays(cursor, 7)
              : key === 'Home'
                ? startOfWeek(cursor, weekStartsOn)
                : key === 'End'
                  ? addDays(startOfWeek(cursor, weekStartsOn), 6)
                  : key === 'PageUp'
                    ? shiftMonth(cursor, event.shiftKey ? -12 : -1)
                    : key === 'PageDown'
                      ? shiftMonth(cursor, event.shiftKey ? 12 : 1)
                      : null;
    if (next === null) return;
    event.preventDefault();
    moveTo(next);
  };

  const days = monthGrid(month, weekStartsOn);
  const headers = weekdayHeaders(weekStartsOn);
  const nextBlocked = max !== null && `${addMonths(month, 1)}-01` > max;
  // The roving stop must be a rendered, enabled day; fall back to the month's first selectable day.
  const tabStop = days.includes(cursor) ? cursor : `${month}-01`;
  const nav = 'grid h-11 w-11 place-items-center md:h-9 md:w-9 rounded-full text-ink-2 transition-colors duration-150 hover:bg-surface hover:text-ink disabled:opacity-35 disabled:hover:bg-transparent';

  return (
    <div
      id={id}
      role="dialog"
      aria-label="Choose a date"
      className={cx('pop absolute top-[calc(100%+8px)] z-40 rounded-2xl border border-line bg-elevated p-3', align === 'right' ? 'right-0' : 'left-0')}
      style={{ width: `min(${POPOVER_WIDTH}px, calc(100vw - 24px))`, boxShadow: 'var(--shadow-sheet)' }}
    >
      <div className="flex items-center justify-between gap-2 pb-2">
        <button type="button" className={nav} aria-label="Previous month" onClick={() => pageMonth(-1)}>
          <ChevronLeft size={16} aria-hidden />
        </button>
        <p className="text-[14px] font-semibold tracking-[-0.01em] text-ink" aria-live="polite">
          {monthLabel(month)}
        </p>
        <button type="button" className={nav} aria-label="Next month" disabled={nextBlocked} onClick={() => pageMonth(1)}>
          <ChevronRight size={16} aria-hidden />
        </button>
      </div>

      <div ref={gridRef} role="grid" aria-label={monthLabel(month)} onKeyDown={onKeyDown}>
        <div role="row" className="grid grid-cols-7">
          {headers.map((h) => (
            <span key={h.long} role="columnheader" aria-label={h.long} className="pb-1 text-center text-[10px] font-semibold uppercase tracking-[0.08em] text-ink-3">
              {h.short}
            </span>
          ))}
        </div>
        {Array.from({ length: 6 }, (_, week) => (
          <div key={week} role="row" className="grid grid-cols-7">
            {days.slice(week * 7, week * 7 + 7).map((day) => {
              const inMonth = monthOf(day) === month;
              const selected = day === date;
              const isToday = day === today;
              const disabled = max !== null && day > max;
              const marker = markersByDate?.[day];
              return (
                <div key={day} role="gridcell" aria-selected={selected} className="grid place-items-center py-px">
                  <button
                    type="button"
                    data-date={day}
                    tabIndex={day === tabStop ? 0 : -1}
                    disabled={disabled}
                    aria-label={dayLabel(day, isToday, marker)}
                    aria-current={isToday ? 'date' : undefined}
                    aria-pressed={selected}
                    onClick={() => onPick(day)}
                    className={cx(
                      'relative grid h-11 w-full max-w-11 md:h-10 md:w-10 place-items-center rounded-full text-[13px] transition-colors duration-150 disabled:cursor-default disabled:opacity-50',
                      selected ? 'bg-ink font-semibold text-bg' : cx('hover:bg-surface', inMonth ? 'text-ink' : 'text-ink-3'),
                      isToday && !selected && 'font-semibold text-accent-ink ring-1 ring-inset ring-accent',
                    )}
                  >
                    <span className="num leading-none">{Number(day.slice(8))}</span>
                    <MarkerBars marker={marker} inverted={selected} />
                  </button>
                </div>
              );
            })}
          </div>
        ))}
      </div>

      <div className="mt-2 flex items-center justify-between gap-2 border-t border-line pt-2">
        <ul className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[10.5px] text-ink-3" aria-label="Legend">
          <li className="flex items-center gap-1">
            <IconFuelFlame size={12} tone="coral" strokeWidth={2} className="shrink-0 text-coral-ink" /> Fuel
          </li>
          <li className="flex items-center gap-1">
            <IconBarbell size={12} tone="gold" strokeWidth={2} className="shrink-0 text-gold-ink" /> Training
          </li>
          <li className="flex items-center gap-1">
            <IconScaleWave size={12} tone="cobalt" strokeWidth={2} className="shrink-0 text-cobalt-ink" /> Weigh-in
          </li>
        </ul>
        {date !== today ? (
          <button type="button" className="btn btn-quiet btn-sm shrink-0" onClick={() => onPick(today)}>
            Jump to today
          </button>
        ) : month !== monthOf(today) ? (
          <button type="button" className="btn btn-quiet btn-sm shrink-0" onClick={() => moveTo(today)}>
            This month
          </button>
        ) : null}
      </div>
    </div>
  );
}

function dayLabel(day: string, isToday: boolean, marker: DateMarker | undefined): string {
  const parts = [fmtDate(day, { year: true })];
  if (isToday) parts.push('today');
  if (marker) {
    if ((marker.meals ?? 0) > 0) parts.push(`${marker.meals} meal${marker.meals === 1 ? '' : 's'}`);
    const sessions = (marker.workouts ?? 0) + (marker.cardio ?? 0);
    if (sessions > 0) parts.push(`${sessions} session${sessions === 1 ? '' : 's'}`);
    if (marker.weighed_in) parts.push('weigh-in');
  }
  return parts.join(', ');
}

/** Up to three micro-bars under the day number: fuel, training, weigh-in. No bar means nothing was logged. */
function MarkerBars({ marker, inverted }: { marker: DateMarker | undefined; inverted: boolean }) {
  if (!marker) return null;
  const fuel = (marker.meals ?? 0) > 0;
  const train = (marker.workouts ?? 0) + (marker.cardio ?? 0) > 0;
  const body = marker.weighed_in === true;
  if (!fuel && !train && !body) return null;
  const bar = 'h-[3px] w-2 rounded-[1px]';
  return (
    <span className="pointer-events-none absolute inset-x-0 bottom-[5px] flex justify-center gap-[2px]" aria-hidden>
      {fuel ? <span className={cx(bar, inverted ? 'bg-bg' : 'bg-coral')} /> : null}
      {train ? <span className={cx(bar, inverted ? 'bg-bg' : 'bg-gold')} /> : null}
      {body ? <span className={cx(bar, inverted ? 'bg-bg' : 'bg-cobalt')} /> : null}
    </span>
  );
}
