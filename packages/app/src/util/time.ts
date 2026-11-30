/** Timezone-aware calendar helpers (IANA zones via Intl; no external tz database). */
import { calendarDate, dayNumber } from '@cadence/domain';

const dateFormatters = new Map<string, Intl.DateTimeFormat>();
const partFormatters = new Map<string, Intl.DateTimeFormat>();

function dateFmt(tz: string): Intl.DateTimeFormat {
  let f = dateFormatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' });
    dateFormatters.set(tz, f);
  }
  return f;
}

function partFmt(tz: string): Intl.DateTimeFormat {
  let f = partFormatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    partFormatters.set(tz, f);
  }
  return f;
}

export function isValidTimezone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** Calendar date of `at` in `tz` (no day-boundary shift). */
export function calendarDateIn(tz: string, at: Date = new Date()): string {
  return dateFmt(tz).format(at);
}

/** User-local diary date: the calendar date in `tz` after shifting back by `day_boundary_minutes`. */
export function localDate(tz: string, at: Date = new Date(), boundaryMinutes = 0): string {
  return calendarDateIn(tz, new Date(at.getTime() - boundaryMinutes * 60_000));
}

export function localHour(tz: string, at: Date = new Date()): number {
  const parts = partFmt(tz).formatToParts(at);
  return Number(parts.find((p) => p.type === 'hour')?.value ?? '0');
}

/** Local wall-clock time (`HH:MM`) on `date` in `tz` → UTC instant (DST-safe: re-checks the offset). */
export function zonedInstant(date: string, time: string, tz: string): Date {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const [hh, mm] = time.split(':').map(Number) as [number, number];
  const wall = Date.UTC(y, m - 1, d, hh, mm);
  const offsetAt = (instant: number): number => {
    const parts = partFmt(tz).formatToParts(new Date(instant));
    const get = (t: string): number => Number(parts.find((p) => p.type === t)?.value);
    return Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second')) - instant;
  };
  const first = wall - offsetAt(wall);
  const second = wall - offsetAt(first);
  return new Date(second);
}

/** Local `HH:MM` of an instant in `tz`. */
export function localTimeOfDay(tz: string, at: Date): string {
  const parts = partFmt(tz).formatToParts(at);
  const get = (t: string): string => parts.find((p) => p.type === t)?.value ?? '00';
  return `${get('hour')}:${get('minute')}`;
}

export function addDays(date: string, days: number): string {
  return calendarDate(dayNumber(date) + days);
}

export function daysBetween(from: string, to: string): number {
  return dayNumber(to) - dayNumber(from);
}

/** First day of the week containing `date`; `weekStart` is ISO (1 = Monday … 7 = Sunday). */
export function weekStartOf(date: string, weekStart = 1): string {
  const dow = new Date(`${date}T00:00:00Z`).getUTCDay();
  const iso = dow === 0 ? 7 : dow;
  return addDays(date, -((iso - weekStart + 7) % 7));
}

export function isoDate(value: Date | string): string {
  return typeof value === 'string' ? value.slice(0, 10) : value.toISOString().slice(0, 10);
}

export function iso(value: Date | string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  return (typeof value === 'string' ? new Date(value) : value).toISOString();
}

/** Default wall-clock time for a meal slot when a past/future date is logged without a time. */
export const SLOT_DEFAULT_TIME: Readonly<Record<string, string>> = {
  breakfast: '08:00',
  lunch: '12:30',
  dinner: '19:00',
  snack: '15:30',
  pre_workout: '17:00',
  post_workout: '19:30',
  other: '12:00',
};
