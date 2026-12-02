/**
 * Cardio previews on the client, all through `@cadence/domain` (pace, distance, HR zones).
 * Zones here are computed from each activity's *average* heart rate — a coarse estimate, always labelled `~`.
 */
import { cardioPace, distanceMeters, heartRateSummary, type DistanceUnit } from '@cadence/domain';
import type { CardioActivityDto } from '@cadence/contracts';

/**
 * Label colour for text drawn on a zone fill (`Z2` inside a bar): white on the light theme's fills, obsidian on
 * the dark theme's. Always pair a zone fill with this, never with a fixed `text-white`.
 */
export const ZONE_INK = 'var(--zone-ink)';

/**
 * Heart-rate zones. `color` is a theme-aware CSS variable (`--zone-1`..`--zone-5` in `globals.css`), so it works
 * in `style={{ background }}` and in SVG `fill` / `stroke`, and every fill carries a `ZONE_INK` label at 5:1 or
 * better in both themes.
 */
export const ZONES = [
  { zone: 1, name: 'Recovery', range: '< 60%', color: 'var(--zone-1)', ink: ZONE_INK },
  { zone: 2, name: 'Aerobic base', range: '60–70%', color: 'var(--zone-2)', ink: ZONE_INK },
  { zone: 3, name: 'Tempo', range: '70–80%', color: 'var(--zone-3)', ink: ZONE_INK },
  { zone: 4, name: 'Threshold', range: '80–90%', color: 'var(--zone-4)', ink: ZONE_INK },
  { zone: 5, name: 'VO₂max', range: '≥ 90%', color: 'var(--zone-5)', ink: ZONE_INK },
] as const;

export interface ZoneSummary {
  zones: { zone: number; seconds: number; percentage: number | null }[];
  coveredSeconds: number;
  /** Time with no heart-rate value: unknown, not zone 1. */
  uncoveredSeconds: number;
  averageBpm: number | null;
}

export function zoneSummary(activities: readonly Pick<CardioActivityDto, 'avg_heart_rate' | 'duration_s'>[], maxHr: number): ZoneSummary {
  const empty: ZoneSummary = { zones: ZONES.map((z) => ({ zone: z.zone, seconds: 0, percentage: null })), coveredSeconds: 0, uncoveredSeconds: 0, averageBpm: null };
  if (!(maxHr > 0)) return empty;
  try {
    const s = heartRateSummary(
      activities.map((a) => ({ bpm: a.avg_heart_rate, seconds: Math.max(0, a.duration_s) })),
      maxHr,
    );
    return { zones: s.zones.map((z) => ({ zone: z.zone, seconds: z.seconds, percentage: z.percentage })), coveredSeconds: s.coveredSeconds, uncoveredSeconds: s.uncoveredSeconds, averageBpm: s.averageBpm };
  } catch {
    return empty;
  }
}

export interface SegmentDraft {
  id: string;
  label: string;
  minutes: number | null;
  distance: number | null;
  unit: DistanceUnit;
  targetZone: number | null;
}

export interface PacePreview {
  distanceM: number;
  movingSeconds: number;
  secondsPerKm: number | null;
  secondsPerMile: number | null;
  kmh: number | null;
  mph: number | null;
  missingSegments: number;
}

/** Live pace/speed for a set of segments. A segment without distance is "missing", never zero distance. */
export function pacePreview(segments: readonly Pick<SegmentDraft, 'minutes' | 'distance' | 'unit'>[]): PacePreview {
  let totalSeconds = 0;
  const parts = segments.map((s) => {
    const seconds = s.minutes !== null && s.minutes > 0 ? s.minutes * 60 : null;
    if (seconds !== null) totalSeconds += seconds;
    let meters: number | null = null;
    if (s.distance !== null && s.distance > 0) {
      try {
        meters = distanceMeters(s.distance, s.unit);
      } catch {
        meters = null;
      }
    }
    return { distanceM: meters, movingSeconds: seconds };
  });
  try {
    const p = cardioPace(parts);
    const hours = p.movingSeconds / 3600;
    return {
      distanceM: p.distanceM,
      movingSeconds: totalSeconds,
      secondsPerKm: p.secondsPerKm,
      secondsPerMile: p.secondsPerMile,
      kmh: p.distanceM > 0 && hours > 0 ? p.distanceM / 1000 / hours : null,
      mph: p.distanceM > 0 && hours > 0 ? p.distanceM / 1609.344 / hours : null,
      missingSegments: p.missingSegments,
    };
  } catch {
    return { distanceM: 0, movingSeconds: totalSeconds, secondsPerKm: null, secondsPerMile: null, kmh: null, mph: null, missingSegments: segments.length };
  }
}

export const ACTIVITY_LABEL: Record<string, string> = {
  run: 'Run',
  walk: 'Walk',
  hike: 'Hike',
  cycle: 'Ride',
  indoor_cycle: 'Indoor ride',
  row: 'Row',
  swim: 'Swim',
  elliptical: 'Elliptical',
  stair: 'Stairs',
  other: 'Other',
};
