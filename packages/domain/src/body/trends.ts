const DAY_MS = 86400000;
export function dayNumber(date: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new RangeError('Expected YYYY-MM-DD');
  const time = Date.parse(date + 'T00:00:00Z');
  if (!Number.isFinite(time) || new Date(time).toISOString().slice(0, 10) !== date)
    throw new RangeError('Invalid calendar day');
  return time / DAY_MS;
}
export function calendarDate(day: number) {
  return new Date(day * DAY_MS).toISOString().slice(0, 10);
}

export interface WeighIn {
  id: string;
  local_date: string;
  timestamp: string;
  weightKg: number;
}
export function representativeWeighIns(measurements: readonly WeighIn[], asOfTimestamp: string) {
  const cutoff = instant(asOfTimestamp);
  if (!Number.isFinite(cutoff)) throw new RangeError('asOfTimestamp requires a time zone');
  const byDate = new Map<string, { at: number; point: WeighIn }>();
  for (const point of measurements) {
    const at = instant(point.timestamp);
    if (!Number.isFinite(at) || at > cutoff || !Number.isFinite(point.weightKg) || point.weightKg <= 0)
      continue;
    try {
      dayNumber(point.local_date);
    } catch {
      continue;
    }
    const old = byDate.get(point.local_date);
    if (!old || at < old.at || (at === old.at && point.id < old.point.id))
      byDate.set(point.local_date, { at, point });
  }
  return [...byDate.keys()].sort().map((date) => byDate.get(date)!.point);
}
function instant(value: string) {
  return /T.*(?:Z|[+-]\d\d:\d\d)$/i.test(value) ? Date.parse(value) : NaN;
}
export interface DailyTrend {
  date: string;
  observationKg: number | null;
  ewmaKg: number;
  ewmaAgeDays: number;
  filteredKg: number;
  velocityKgPerDay: number;
  weeklyRateKg: number;
  bandHalfWidthKg: number;
  bandKg: [number, number];
}
export function calculateBodyTrends(
  measurements: readonly WeighIn[],
  asOfTimestamp: string,
  endDate: string,
): DailyTrend[] {
  const points = representativeWeighIns(measurements, asOfTimestamp);
  const end = dayNumber(endDate);
  if (!points.length) return [];
  const first = points[0]!;
  const start = dayNumber(first.local_date);
  const weights = new Map(points.map((point) => [point.local_date, point.weightKg]));
  let w = first.weightKg,
    v = 0,
    ewma = w,
    lastObserved = start;
  let p00 = 0.49,
    p01 = 0,
    p11 = 0.01;
  const r = 0.49,
    q = 0.0004;
  const trends: DailyTrend[] = [];
  for (let day = start; day <= end; day++) {
    const date = calendarDate(day),
      z = weights.get(date) ?? null;
    if (day > start) {
      w += v;
      const a = p00 + 2 * p01 + p11 + q / 3,
        b = p01 + p11 + q / 2,
        c = p11 + q;
      if (z === null) {
        [p00, p01, p11] = [a, b, c];
      } else {
        ewma += -Math.expm1(-(day - lastObserved) / 7) * (z - ewma);
        lastObserved = day;
        const k0 = a / (a + r),
          k1 = b / (a + r),
          innovation = z - w;
        w += k0 * innovation;
        v += k1 * innovation;
        // Symmetric components of Joseph's (I-KH) P (I-KH)' + K R K'.
        p00 = (1 - k0) ** 2 * a + k0 * k0 * r;
        p01 = (1 - k0) * (b - k1 * a) + k0 * k1 * r;
        p11 = c - 2 * k1 * b + k1 * k1 * a + k1 * k1 * r;
      }
    }
    const half = 1.96 * Math.sqrt(p00);
    trends.push({
      date,
      observationKg: z,
      ewmaKg: ewma,
      ewmaAgeDays: day - lastObserved,
      filteredKg: w,
      velocityKgPerDay: v,
      weeklyRateKg: 7 * v,
      bandHalfWidthKg: half,
      bandKg: [w - half, w + half],
    });
  }
  return trends;
}
