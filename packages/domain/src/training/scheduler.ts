import { dayNumber, calendarDate } from '../body/trends';

export function nextCyclePosition(lastCompleted: number | null, count: number) {
  if (
    !Number.isSafeInteger(count) ||
    count < 1 ||
    (lastCompleted !== null &&
      (!Number.isSafeInteger(lastCompleted) || lastCompleted < 1 || lastCompleted > count))
  )
    throw new RangeError('Invalid cycle position');
  return ((lastCompleted ?? 0) % count) + 1;
}
export type DriftPolicy = 'sequence_preserving' | 'calendar_locked' | 'catch_up_window';
export interface ScheduleInput {
  policy: DriftPolicy;
  dayIds: readonly string[];
  lastCompleted: number | null;
  /** The first occurrence eligible after a completion or a manual skip. */
  cursor?: { cycleNumber: number; position: number };
  calendar?: {
    today: string;
    anchorDate: string;
    spanDays: number;
    dayOffsets: readonly (number | null)[];
    catchUpWindowDays?: number;
    resolvedDates?: readonly string[];
  };
}
export function nextScheduledSession({ policy, dayIds, lastCompleted, cursor, calendar }: ScheduleInput) {
  const sequence = nextCyclePosition(lastCompleted, dayIds.length);
  if (new Set(dayIds).size !== dayIds.length) throw new RangeError('Duplicate template day');
  const position = cursor?.position ?? sequence;
  const cycleNumber = cursor?.cycleNumber ?? 1;
  if (!Number.isSafeInteger(cycleNumber) || cycleNumber < 1 ||
      !Number.isSafeInteger(position) || position < 1 || position > dayIds.length)
    throw new RangeError('Invalid schedule cursor');
  if (!calendar) {
    if (policy !== 'sequence_preserving') throw new RangeError('Calendar anchor and offsets required');
    return { position, cycleNumber, dayId: dayIds[position - 1]!, scheduledDate: null };
  }
  const { dayOffsets, spanDays } = calendar;
  const offsets = dayOffsets.filter((offset): offset is number => offset !== null);
  if (
    !Number.isSafeInteger(spanDays) ||
    spanDays < 1 ||
    dayOffsets.length !== dayIds.length ||
    (policy !== 'sequence_preserving' && offsets.length !== dayIds.length) ||
    offsets.some(
      (d, i) => !Number.isInteger(d) || d < 0 || d >= spanDays || (i > 0 && d <= offsets[i - 1]!),
    )
  )
    throw new RangeError('Invalid cycle offsets');
  const anchor = dayNumber(calendar.anchorDate),
    today = dayNumber(calendar.today);
  if (policy === 'sequence_preserving') {
    const offset = dayOffsets[position - 1];
    const scheduledDate = offset == null ? null : calendarDate(anchor + (cycleNumber - 1) * spanDays + offset);
    return { position, cycleNumber, dayId: dayIds[position - 1]!, scheduledDate };
  }
  const grace = policy === 'catch_up_window' ? (calendar.catchUpWindowDays ?? 2) : 0;
  if (policy === 'catch_up_window' && (!Number.isInteger(grace) || grace < 1 || grace > 7))
    throw new RangeError('Invalid catch-up window');
  const resolved = new Set(calendar.resolvedDates);
  const first = Math.max(anchor, today - grace);
  const cycle = Math.max(cycleNumber - 1, Math.floor((first - anchor) / spanDays));
  for (let i = cycle; ; i++) {
    for (const [index, offset] of offsets.entries()) {
      if (i === cycleNumber - 1 && index + 1 < position) continue;
      const day = anchor + i * spanDays + offset;
      if (day < first) continue;
      const scheduledDate = calendarDate(day);
      if (!resolved.has(scheduledDate)) return { position: index + 1, cycleNumber: i + 1, dayId: dayIds[index]!, scheduledDate };
    }
  }
}

export interface CycleCompletion {
  sessionId: string;
  ownerId: string;
  cycleId: string | null;
  cycleVersion: number | null;
  status: 'started' | 'completed' | 'skipped' | 'abandoned';
  position: number | null;
}
export interface CycleCursor {
  ownerId: string;
  cycleId: string;
  cycleVersion: number;
  count: number;
  lastCompleted: number | null;
  processedSessionIds: readonly string[];
}
export function recordCycleCompletion(cursor: CycleCursor, event: CycleCompletion): CycleCursor {
  const expected = nextCyclePosition(cursor.lastCompleted, cursor.count);
  if (
    event.status !== 'completed' ||
    event.ownerId !== cursor.ownerId ||
    event.cycleId !== cursor.cycleId ||
    event.cycleVersion !== cursor.cycleVersion ||
    event.position !== expected ||
    cursor.processedSessionIds.includes(event.sessionId)
  )
    return cursor;
  return {
    ...cursor,
    lastCompleted: expected,
    processedSessionIds: [...cursor.processedSessionIds, event.sessionId],
  };
}
