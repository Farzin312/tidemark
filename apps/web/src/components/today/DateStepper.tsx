'use client';

import { ChevronLeft, ChevronRight } from 'lucide-react';
import { addDays, fmtDate } from '../../lib/client/format';

/** Previous / native date picker / next, plus a "Today" shortcut when browsing another day. */
export function DateStepper({ date, today, onChange, allowFuture = false }: { date: string; today: string; onChange: (date: string) => void; allowFuture?: boolean }) {
  const atToday = date === today;
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <div className="flex h-11 items-center rounded-full border border-line bg-elevated md:h-10">
        <button
          type="button"
          className="grid h-11 w-11 place-items-center rounded-full text-ink-2 transition-colors duration-150 hover:text-ink md:h-10 md:w-10"
          aria-label="Previous day"
          onClick={() => onChange(addDays(date, -1))}
        >
          <ChevronLeft size={17} aria-hidden />
        </button>
        <label className="relative flex h-full cursor-pointer items-center px-1">
          <span className="sr-only">Pick a date</span>
          <span className="num whitespace-nowrap text-[13px] font-semibold text-ink">{fmtDate(date)}</span>
          <input
            type="date"
            value={date}
            max={allowFuture ? undefined : today}
            onChange={(e) => (e.target.value ? onChange(e.target.value) : undefined)}
            className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
          />
        </label>
        <button
          type="button"
          className="grid h-11 w-11 place-items-center rounded-full text-ink-2 transition-colors duration-150 hover:text-ink disabled:opacity-35 md:h-10 md:w-10"
          aria-label="Next day"
          disabled={!allowFuture && atToday}
          onClick={() => onChange(addDays(date, 1))}
        >
          <ChevronRight size={17} aria-hidden />
        </button>
      </div>
      {!atToday ? (
        <button type="button" className="btn btn-sm" onClick={() => onChange(today)}>
          Today
        </button>
      ) : null}
    </div>
  );
}
