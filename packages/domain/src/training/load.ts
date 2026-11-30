import { dayNumber } from '../body/trends';
import { amount, decimal, type DecimalInput } from '../decimal';

export type LoadMode = 'external' | 'bodyweight_only' | 'weighted_bodyweight' | 'assisted_bodyweight';
export interface LiftSet {
  load_mode: LoadMode;
  inputLoad: DecimalInput;
  inputUnit: 'kg' | 'lb';
  reps: number;
  bodyweightKg?: DecimalInput | null;
  bodyweight_fraction?: DecimalInput;
  rir?: number | null;
  working?: boolean;
  completed?: boolean;
}
export function kilograms(magnitude: DecimalInput, unit: 'lb' | 'kg') {
  return canonicalLoad(magnitude, unit).number();
}
function canonicalLoad(magnitude: DecimalInput, unit: 'lb' | 'kg') {
  if (unit !== 'kg' && unit !== 'lb') throw new RangeError('Unknown mass unit');
  return amount(magnitude).times(decimal(unit === 'lb' ? '0.45359237' : 1));
}
function validateReps(reps: number) {
  if (!Number.isSafeInteger(reps) || reps < 1) throw new RangeError('Reps must be a positive integer');
}
export function estimatedOneRepMax(loadKg: DecimalInput | null, reps: number) {
  validateReps(reps);
  if (reps > 12 || loadKg === null)
    return {
      epleyKg: null,
      brzyckiKg: null,
      confidence: reps > 12 ? 'low_confidence' : 'unavailable',
    } as const;
  const w = amount(loadKg);
  return {
    epleyKg:
      reps === 1
        ? w.number()
        : w
            .times(decimal(30 + reps))
            .over(decimal(30))
            .number(),
    brzyckiKg: w
      .times(decimal(36))
      .over(decimal(37 - reps))
      .number(),
    confidence: 'estimated',
  } as const;
}
export function calculateSet(set: LiftSet) {
  validateReps(set.reps);
  if (set.rir != null && (!Number.isFinite(set.rir) || set.rir < 0)) throw new RangeError('Invalid RIR');
  const load = canonicalLoad(set.inputLoad, set.inputUnit);
  const fraction = amount(set.bodyweight_fraction ?? 1);
  if (5n * fraction.numerator > 6n * fraction.denominator)
    throw new RangeError('Bodyweight fraction exceeds 1.2');
  if (set.load_mode === 'bodyweight_only' && load.numerator !== 0n)
    throw new RangeError('Bodyweight-only set has external load');
  const supported = set.bodyweightKg == null ? null : amount(set.bodyweightKg, true).times(fraction);
  let effective = supported;
  switch (set.load_mode) {
    case 'external':
      effective = load;
      break;
    case 'bodyweight_only':
      break;
    case 'weighted_bodyweight':
      effective = supported?.plus(load) ?? null;
      break;
    case 'assisted_bodyweight':
      effective = supported?.plus(load.times(decimal(-1))) ?? null;
      if (effective && effective.numerator < 0n) effective = decimal(0);
      break;
    default:
      throw new RangeError('Unknown load mode');
  }
  const effectiveKg = effective?.number() ?? null;
  return {
    canonicalInputKg: load.number(),
    effectiveKg,
    volumeKgRep: effective?.times(decimal(set.reps)).number() ?? null,
    ...estimatedOneRepMax(effectiveKg, set.reps),
    display: String(set.inputLoad) + ' ' + set.inputUnit,
  };
}
export function sessionVolume(sets: readonly LiftSet[], includeWarmups = false) {
  let volume = decimal(0),
    known = 0,
    missing = 0,
    hardSets = 0,
    unknownRirSets = 0,
    workingSets = 0;
  for (const set of sets) {
    if (set.completed === false || (!includeWarmups && set.working === false)) continue;
    const metrics = calculateSet(set);
    if (metrics.volumeKgRep === null) missing++;
    else {
      known++;
      volume = volume.plus(decimal(metrics.volumeKgRep));
    }
    if (set.working !== false) {
      workingSets++;
      if (set.rir == null) unknownRirSets++;
      else if (set.rir <= 3) hardSets++;
    }
  }
  return {
    volumeKgRep: known ? volume.number() : null,
    hardSets,
    unknownRirSets,
    workingSets,
    missingLoadSets: missing,
    status: known === 0 ? 'unavailable' : missing ? 'partial' : 'complete',
  } as const;
}
export interface ComparableSet extends LiftSet {
  userId: string;
  variantId: string;
  equipmentConfig: string;
  implementConvention: string;
}
export function detectPersonalRecords(
  set: ComparableSet,
  history: readonly ComparableSet[],
  method: 'epleyKg' | 'brzyckiKg' = 'epleyKg',
) {
  const eligible = (s: ComparableSet) => s.completed !== false && s.working !== false;
  const compatible = history.filter(
    (s) =>
      eligible(s) &&
      s.userId === set.userId &&
      s.variantId === set.variantId &&
      s.load_mode === set.load_mode &&
      s.equipmentConfig === set.equipmentConfig &&
      s.implementConvention === set.implementConvention &&
      Number(s.bodyweight_fraction ?? 1) === Number(set.bodyweight_fraction ?? 1),
  );
  const result = calculateSet(set);
  function compare(value: number | null, previous: (number | null)[]) {
    if (value === null || !eligible(set)) return 'ineligible';
    const values = previous.filter((n): n is number => n !== null);
    if (!values.length) return 'baseline';
    const best = values.reduce((a, b) => Math.max(a, b));
    return value > best ? 'pr' : value === best ? 'tie' : 'below';
  }
  return {
    sameRepLoad: compare(
      result.effectiveKg,
      compatible.filter((s) => s.reps === set.reps).map((s) => calculateSet(s).effectiveKg),
    ),
    e1rm: compare(
      result[method],
      compatible.map((s) => calculateSet(s)[method]),
    ),
    volume: compare(
      result.volumeKgRep,
      compatible.map((s) => calculateSet(s).volumeKgRep),
    ),
  };
}
export function weeklyMuscleGroupSets(
  sets: readonly (LiftSet & { localDate: string; muscleGroups: readonly string[] })[],
  weekStart: string,
) {
  const start = dayNumber(weekStart);
  const counts = new Map<string, number>();
  for (const set of sets) {
    const offset = dayNumber(set.localDate) - start;
    if (offset < 0 || offset > 6 || set.working === false || set.completed === false) continue;
    validateReps(set.reps);
    for (const group of new Set(set.muscleGroups)) counts.set(group, (counts.get(group) ?? 0) + 1);
  }
  return Object.fromEntries(counts);
}
