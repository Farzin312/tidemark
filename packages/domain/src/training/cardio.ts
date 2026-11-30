import { amount, decimal, type DecimalInput } from '../decimal';

const DISTANCE_M = { m: '1', km: '1000', mi: '1609.344', yd: '0.9144' } as const;
export type DistanceUnit = keyof typeof DISTANCE_M;
export function distanceMeters(distance: DecimalInput, unit: DistanceUnit) {
  return amount(distance).times(decimal(DISTANCE_M[unit])).number();
}
export interface CardioSegment {
  distanceM: number | null;
  movingSeconds: number | null;
}
export function cardioPace(segments: readonly CardioSegment[]) {
  let distanceM = 0,
    movingSeconds = 0,
    missingSegments = 0;
  for (const s of segments) {
    if (s.distanceM === null || s.movingSeconds === null || s.distanceM === 0) {
      missingSegments++;
      continue;
    }
    distanceM += amount(s.distanceM, true).number();
    movingSeconds += amount(s.movingSeconds, true).number();
  }
  return {
    distanceM,
    movingSeconds,
    missingSegments,
    secondsPerKm: distanceM ? (1000 * movingSeconds) / distanceM : null,
    secondsPerMile: distanceM ? (1609.344 * movingSeconds) / distanceM : null,
  };
}
export interface HrSample {
  bpm: number | null;
  seconds: number;
}
// Estimated zones by % of reference maximum HR. Zone 1 also captures recorded time below 50%.
export function heartRateSummary(samples: readonly HrSample[], referenceMaxBpm: number) {
  amount(referenceMaxBpm, true);
  let weightedBpm = 0,
    coveredSeconds = 0,
    maxBpm: number | null = null,
    uncoveredSeconds = 0;
  const seconds = [0, 0, 0, 0, 0];
  for (const sample of samples) {
    amount(sample.seconds);
    if (sample.bpm == null || !Number.isFinite(sample.bpm) || sample.bpm <= 0 || !sample.seconds) {
      uncoveredSeconds += sample.seconds;
      continue;
    }
    coveredSeconds += sample.seconds;
    weightedBpm += sample.bpm * sample.seconds;
    maxBpm = Math.max(maxBpm ?? 0, sample.bpm);
    const fraction = sample.bpm / referenceMaxBpm;
    const index = [0.6, 0.7, 0.8, 0.9].findIndex((bound) => fraction < bound);
    const zone = index === -1 ? 4 : index;
    seconds[zone] = seconds[zone]! + sample.seconds;
  }
  return {
    averageBpm: coveredSeconds ? weightedBpm / coveredSeconds : null,
    maxBpm,
    coveredSeconds,
    uncoveredSeconds,
    zones: seconds.map((duration, index) => ({
      zone: index + 1,
      seconds: duration,
      percentage: coveredSeconds ? (100 * duration) / coveredSeconds : null,
      isEstimate: true as const,
    })),
  };
}
