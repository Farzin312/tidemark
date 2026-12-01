'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { api, type CalendarDayDto } from './api';
import { addDays, localDate, pad2, parseLocalDate } from './format';
import { useApi, useMounted, useNow } from './hooks';

/** What happened on one day, as the calendar popover dots show it. Absent fields read as "nothing". */
export interface DateMarker {
  meals?: number;
  workouts?: number;
  cardio?: number;
  weighed_in?: boolean;
  kcal?: number;
}

export type MarkersByDate = Readonly<Record<string, DateMarker>>;

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'] as const;

/** A real calendar date in `YYYY-MM-DD` form (rejects `2026-02-31`). */
export function isLocalDate(value: string | null | undefined): value is string {
  return typeof value === 'string' && DATE_RE.test(value) && localDate(parseLocalDate(value)) === value;
}

/** `2026-11-30` → `2026-11`. */
export function monthOf(date: string): string {
  return date.slice(0, 7);
}

export function addMonths(month: string, delta: number): string {
  const [y, m] = month.split('-').map(Number);
  const d = new Date(y ?? 1970, (m ?? 1) - 1 + delta, 1, 12);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}`;
}

export function monthLabel(month: string): string {
  const [y, m] = month.split('-').map(Number);
  return `${MONTH_NAMES[(m ?? 1) - 1] ?? ''} ${y ?? ''}`;
}

export function lastDayOf(month: string): string {
  return addDays(`${addMonths(month, 1)}-01`, -1);
}

/** Moves a date by whole months, clamping the day (31 Jan + 1 month → 28/29 Feb). */
export function shiftMonth(date: string, delta: number): string {
  const target = addMonths(monthOf(date), delta);
  const last = lastDayOf(target);
  const day = `${target}-${date.slice(8)}`;
  return day > last ? last : day;
}

/** `weekStart` follows the profile convention: 1 = Monday … 6 = Saturday, 7 = Sunday. */
function jsWeekStart(weekStart: number): number {
  return ((Math.round(weekStart) % 7) + 7) % 7;
}

/** The first day of the week row that contains `date`. */
export function startOfWeek(date: string, weekStart = 1): string {
  const offset = (parseLocalDate(date).getDay() - jsWeekStart(weekStart) + 7) % 7;
  return addDays(date, -offset);
}

/** Six full weeks (42 dates) covering `month`, so the grid never changes height between months. */
export function monthGrid(month: string, weekStart = 1): string[] {
  const start = startOfWeek(`${month}-01`, weekStart);
  return Array.from({ length: 42 }, (_, i) => addDays(start, i));
}

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const;

/** Column headers in display order: `{ short: 'Mo', long: 'Monday' }`. */
export function weekdayHeaders(weekStart = 1): { short: string; long: string }[] {
  const first = jsWeekStart(weekStart);
  return Array.from({ length: 7 }, (_, i) => {
    const long = WEEKDAYS[(first + i) % 7] ?? '';
    return { short: long.slice(0, 2), long };
  });
}

function toMarker(day: CalendarDayDto): DateMarker {
  return { meals: day.meals, workouts: day.workouts, cardio: day.cardio, weighed_in: day.weighed_in, kcal: day.kcal };
}

function readDateParam(): string | null {
  const value = new URLSearchParams(window.location.search).get('date');
  return isLocalDate(value) ? value : null;
}

function writeDateParam(date: string | null): void {
  const url = new URL(window.location.href);
  if (date) url.searchParams.set('date', date);
  else url.searchParams.delete('date');
  const next = `${url.pathname}${url.search}${url.hash}`;
  if (next !== `${window.location.pathname}${window.location.search}${window.location.hash}`) window.history.replaceState(window.history.state, '', next);
}

export interface DayRoute {
  /** The day on screen; null only before the first client render. */
  date: string | null;
  /** The server's "today" for this user once known (timezone + day boundary), the device's date until then. */
  today: string | null;
  setDate: (date: string) => void;
  markersByDate: MarkersByDate;
  onMonthChange: (month: string) => void;
}

/**
 * The selected day of a date-driven route (Today, Nutrition), kept in `?date=YYYY-MM-DD`.
 *
 * "Today" comes from `GET /calendar`, so a log made at 01:30 with a 03:00 day boundary still lands on — and the
 * page still opens on — the day the server files it under. The device clock is only the fallback while that
 * request is in flight or unavailable. The same response feeds the calendar popover's activity dots.
 */
export function useDayRoute(): DayRoute {
  const mounted = useMounted();
  const now = useNow(30_000);
  const deviceToday = mounted ? localDate(new Date(now)) : null;
  const [picked, setPicked] = useState<string | null>(null);
  const [viewMonth, setViewMonth] = useState<string | null>(null);
  const [serverToday, setServerToday] = useState<string | null>(null);
  const [markers, setMarkers] = useState<Record<string, DateMarker>>({});

  // Read after mount (and on back/forward) so the route stays statically renderable.
  useEffect(() => {
    const read = () => setPicked(readDateParam());
    read();
    window.addEventListener('popstate', read);
    return () => window.removeEventListener('popstate', read);
  }, []);

  const today = serverToday ?? deviceToday;
  const date = picked ?? today;
  const month = viewMonth ?? (date ? monthOf(date) : null);
  // Re-asked every quarter hour so an open tab rolls over with the server's day, not the device's midnight.
  const bucket = Math.floor(now / 900_000);
  const cal = useApi(month ? `calendar:${month}:${bucket}` : null, (signal) => api.calendar.month(month ?? undefined, signal));

  const data = cal.data;
  useEffect(() => {
    if (!data) return;
    if (isLocalDate(data.today)) setServerToday(data.today);
    if (!Array.isArray(data.days)) return;
    setMarkers((prev) => {
      const next = { ...prev };
      // A month's response is authoritative for that month: clear it first so deletions disappear.
      for (const key of Object.keys(next)) if (key.startsWith(`${data.month}-`)) delete next[key];
      for (const day of data.days) if (isLocalDate(day.date)) next[day.date] = toMarker(day);
      return next;
    });
  }, [data]);

  const setDate = useCallback(
    (next: string) => {
      if (!isLocalDate(next)) return;
      const value = next === today ? null : next;
      setPicked(value);
      setViewMonth(null);
      writeDateParam(value);
    },
    [today],
  );

  const onMonthChange = useCallback((next: string) => setViewMonth(next), []);

  return useMemo(() => ({ date, today, setDate, markersByDate: markers, onMonthChange }), [date, today, setDate, markers, onMonthChange]);
}
