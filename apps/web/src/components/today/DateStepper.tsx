'use client';

import { ChevronLeft, ChevronRight } from 'lucide-react';
import { addDays, fmtDate } from '../../lib/client/format';

/** Previous / native date picker / next, plus a "Today" shortcut when browsing another day. */
export function DateStepper({ date, today, onChange, allowFuture = false }: { date: string; today: string; onChange: (date: string) => void; allowFuture?: boolean }) {
  const atToday = date === today;
  return (
    <div className="flex items-center gap-1.5">
      <div className="flex h-10 items-center rounded-full border border-line-strong bg-elevated">
        <button type="button" className="grid h-10 w-10 place-items-center rounded-full text-ink-2 hover:text-ink" aria-label="Previous day" onClick={() => onChange(addDays(date, -1))}>
          <ChevronLeft size={17} />
        </button>
        <label className="relative flex h-10 cursor-pointer items-center px-1.5">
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
          className="grid h-10 w-10 place-items-center rounded-full text-ink-2 hover:text-ink disabled:opacity-35"
          aria-label="Next day"
          disabled={!allowFuture && atToday}
          onClick={() => onChange(addDays(date, 1))}
        >
          <ChevronRight size={17} />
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
