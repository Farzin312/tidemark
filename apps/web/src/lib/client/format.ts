/** Pure formatting + small date/id helpers shared by every client surface. No I/O. */

export const UNKNOWN_TIP = 'Not reported (not zero)';
export const ESTIMATE_TIP = 'Model estimate';

/** Tooltip for a `≥` lower bound: how many contributing items actually report the value. */
export function partialTip(known: number, total: number): string {
  return total > 0 ? `${known}/${total} items reported (lower bound)` : 'Lower bound: some items unreported';
}

export function fmt(value: number, decimals = 0): string {
  return value.toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
}

/** Trims trailing zeros: 82.50 → "82.5", 80 → "80". */
export function fmtTrim(value: number, maxDecimals = 2): string {
  return value.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: maxDecimals });
}

export function signed(value: number, decimals = 0): string {
  const body = fmt(Math.abs(value), decimals);
  return value > 0 ? `+${body}` : value < 0 ? `−${body}` : body;
}

export function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/** Local calendar date as YYYY-MM-DD (never UTC-shifted). */
export function localDate(d: Date = new Date()): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

export function parseLocalDate(date: string): Date {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(y ?? 1970, (m ?? 1) - 1, d ?? 1, 12, 0, 0);
}

export function addDays(date: string, delta: number): string {
  const d = parseLocalDate(date);
  d.setDate(d.getDate() + delta);
  return localDate(d);
}

export function daysBetween(a: string, b: string): number {
  return Math.round((parseLocalDate(b).getTime() - parseLocalDate(a).getTime()) / 86400000);
}

const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;
const MO = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

export function weekdayShort(date: string): string {
  return WD[parseLocalDate(date).getDay()] ?? '';
}

export function fmtDate(date: string, opts: { weekday?: boolean; year?: boolean } = {}): string {
  const d = parseLocalDate(date);
  const base = `${d.getDate()} ${MO[d.getMonth()] ?? ''}`;
  return `${opts.weekday === false ? '' : `${WD[d.getDay()] ?? ''} `}${base}${opts.year ? ` ${d.getFullYear()}` : ''}`;
}

export function fmtTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

export function fmtRelative(iso: string, now: number = Date.now()): string {
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return '';
  const s = Math.round((now - t) / 1000);
  if (s < 45) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  if (s < 86400 * 7) return `${Math.round(s / 86400)} d ago`;
  return fmtDate(localDate(new Date(t)), { weekday: false });
}

/** 95 → "1:35", 3725 → "1:02:05". */
export function fmtClock(totalSeconds: number): string {
  const s = Math.max(0, Math.round(totalSeconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return h > 0 ? `${h}:${pad2(m)}:${pad2(sec)}` : `${m}:${pad2(sec)}`;
}

/** 2700 → "45 min", 5400 → "1 h 30". */
export function fmtDuration(totalSeconds: number): string {
  const m = Math.round(totalSeconds / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  const rest = m % 60;
  return rest ? `${h} h ${pad2(rest)}` : `${h} h`;
}

/** seconds per km|mi → "5:12". null stays null so the caller can render the unknown glyph. */
export function fmtPace(secondsPerUnit: number | null): string | null {
  if (secondsPerUnit === null || !Number.isFinite(secondsPerUnit) || secondsPerUnit <= 0) return null;
  const s = Math.round(secondsPerUnit);
  return `${Math.floor(s / 60)}:${pad2(s % 60)}`;
}

export function titleCase(text: string): string {
  return text
    .replace(/_/g, ' ')
    .replace(/\b[a-z]/g, (c) => c.toUpperCase());
}

export function uuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  // RFC 4122 v4 fallback for non-secure contexts (LAN self-host over plain http).
  const b = new Uint8Array(16);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') crypto.getRandomValues(b);
  else for (let i = 0; i < 16; i++) b[i] = Math.floor(Math.random() * 256);
  b[6] = ((b[6] ?? 0) & 0x0f) | 0x40;
  b[8] = ((b[8] ?? 0) & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** Client-generated idempotency key: ≥16 chars, [A-Za-z0-9_-]. */
export function idemKey(prefix = 'web'): string {
  return `${prefix}_${uuid().replace(/-/g, '')}`;
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function toNumber(text: string): number | null {
  const cleaned = text.trim().replace(',', '.');
  if (!cleaned) return null;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
}

export const SLOT_LABEL: Record<string, string> = {
  breakfast: 'Breakfast',
  lunch: 'Lunch',
  dinner: 'Dinner',
  snack: 'Snack',
  pre_workout: 'Pre-workout',
  post_workout: 'Post-workout',
  other: 'Other',
};

/** Deterministic slot inference from local time (matches the "time of day" rule in 06 §3.4). */
export function slotForHour(hour: number): 'breakfast' | 'lunch' | 'dinner' | 'snack' {
  if (hour < 10.5) return 'breakfast';
  if (hour < 15) return 'lunch';
  if (hour < 17) return 'snack';
  if (hour < 22) return 'dinner';
  return 'snack';
}

export function greeting(hour: number): string {
  if (hour < 5) return 'Still up';
  if (hour < 12) return 'Good morning';
  if (hour < 18) return 'Good afternoon';
  return 'Good evening';
}

export interface ParsedWorkoutTitle {
  schedule: string | null;
  title: string;
  full: string;
}

const WORKOUT_SCHEDULE_PREFIX_RE =
  /^(?:(?:week|wk\.?)\s*\d+|w\d+|day\s*\d+|session\s*\d+|mon(?:day)?|tue(?:s(?:day)?)?|wed(?:nesday)?|thu(?:r(?:s(?:day)?)?)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?)(?:\b|$)/i;

const WORKOUT_SPLIT_SEPARATORS: readonly RegExp[] = [
  /^(.+?)\s+—\s+(.+)$/,
  /^(.+?)\s+–\s+(.+)$/,
  /^(.+?)\s+-\s+(.+)$/,
  /^(.+?):\s+(.+)$/,
  /^(.+?)\s+·\s+(.+)$/,
];

function cleanWorkoutTitleSegment(text: string): string {
  return text.replace(/\s+—\s+/g, ' · ').replace(/\s+/g, ' ').trim();
}

/**
 * Splits a workout title into an optional schedule prefix (`Week 1 Wednesday`, `Day 2`, `Mon`, `Session 3`)
 * and the core workout title (`Upper A`), replacing any ` — ` em-dash separators with crisp middle dots (` · `).
 */
export function splitWorkoutTitle(raw: string): ParsedWorkoutTitle {
  const trimmed = raw.trim();
  if (!trimmed) return { schedule: null, title: '', full: '' };

  for (const sep of WORKOUT_SPLIT_SEPARATORS) {
    const match = trimmed.match(sep);
    if (!match) continue;
    const left = (match[1] ?? '').trim();
    const right = (match[2] ?? '').trim();
    if (!left || !right) continue;
    if (WORKOUT_SCHEDULE_PREFIX_RE.test(left)) {
      const schedule = cleanWorkoutTitleSegment(left);
      const title = cleanWorkoutTitleSegment(right);
      return { schedule, title, full: `${schedule} · ${title}` };
    }
  }

  const cleaned = cleanWorkoutTitleSegment(trimmed);
  return { schedule: null, title: cleaned, full: cleaned };
}
