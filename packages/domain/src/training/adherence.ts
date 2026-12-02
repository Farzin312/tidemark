import { kilograms, type LoadMode } from './load';

type Mass = { value: number; unit: 'kg' | 'lb' };
export type DeloadScale = { set_fraction?: number; load_fraction?: number };

export interface PrescribedMovement {
  exercise_id?: string;
  exercise_slug?: string;
  exercise_name?: string;
  variant_id?: string | null;
  variant_name?: string | null;
  sets?: number;
  reps?: number | null;
  reps_min?: number | null;
  reps_max?: number | null;
  duration_s?: number | null;
  target_rir?: number | null;
  load_mode?: LoadMode;
  target_load?: Mass;
  optional?: boolean;
  alternatives?: readonly string[];
  is_unilateral?: boolean;
  is_deload?: boolean;
  deload?: DeloadScale;
  progression_rule?: { type: string; rpe_cap?: number };
  resolution_status?: string;
}

export interface PerformedTrainingSet {
  exercise_id: string;
  exercise_slug?: string;
  exercise_name?: string;
  exercise_aliases?: readonly string[];
  variant_id?: string | null;
  variant_name?: string | null;
  block_index?: number;
  side?: 'left' | 'right' | 'both';
  set_type?: string;
  is_completed?: boolean;
  load_mode: LoadMode;
  load?: Mass | null;
  bodyweight_ref_kg?: number | null;
  bodyweight_fraction?: number | null;
  reps?: number | null;
  duration_s?: number | null;
  rir?: number | null;
}

export interface PrescribedTrainingDay {
  planned_exercises: readonly PrescribedMovement[];
  is_deload?: boolean;
  deload?: DeloadScale;
}

function normalized(text: string | null | undefined) {
  return (text ?? '').normalize('NFKD').replace(/\p{Mark}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ')
    .replace(/\b(pull|chin|push)\s*ups?\b/g, '$1 up').replace(/\b(pull\s*down|dip|curl|row|squat)s\b/g, '$1').trim();
}

function isPrimary(plan: PrescribedMovement, set: PerformedTrainingSet) {
  const exerciseMatches = plan.exercise_id
    ? plan.exercise_id === set.exercise_id
    : plan.exercise_slug
      ? plan.exercise_slug === set.exercise_slug
      : Boolean(plan.exercise_name) && [set.exercise_name, ...(set.exercise_aliases ?? [])]
        .some((name) => normalized(plan.exercise_name) === normalized(name));
  if (!exerciseMatches) return false;
  if (plan.variant_id) return plan.variant_id === set.variant_id;
  if (plan.variant_name) return normalized(plan.variant_name) === normalized(set.variant_name);
  // An omitted variant leaves the choice open. An explicit null prescribes the base movement.
  return plan.variant_id === undefined || set.variant_id == null;
}

function isAlternative(plan: PrescribedMovement, set: PerformedTrainingSet) {
  return plan.alternatives?.some((alternative) => {
    const name = normalized(alternative);
    return name !== '' && [set.exercise_id, set.exercise_slug, set.exercise_name, set.variant_id, set.variant_name, ...(set.exercise_aliases ?? [])]
      .some((value) => normalized(value) === name);
  }) ?? false;
}

type SetDeviation = 'reps' | 'duration' | 'rir' | 'load_mode' | 'load' | 'missing_load';

function setDeviations(plan: PrescribedMovement, set: PerformedTrainingSet, loadFraction: number, substituted: boolean): SetDeviation[] {
  const deviations: SetDeviation[] = [];
  const min = plan.reps_min ?? plan.reps;
  const max = plan.reps_max ?? plan.reps;
  if ((min != null && (set.reps == null || set.reps < min)) || (max != null && (set.reps == null || set.reps > max))) deviations.push('reps');
  if (plan.duration_s != null && (set.duration_s ?? 0) < plan.duration_s) deviations.push('duration');
  const cap = plan.progression_rule?.type === 'rpe_cap' ? plan.progression_rule.rpe_cap : undefined;
  const minRir = Math.max(plan.target_rir ?? -1, cap === undefined ? -1 : 10 - cap);
  if (minRir >= 0 && set.rir != null && set.rir < minRir) deviations.push('rir');
  // A substitute inherits the work and effort targets. Absolute load targets are specific to the original exercise.
  if (substituted) return deviations;
  if (plan.load_mode && plan.load_mode !== set.load_mode) {
    deviations.push('load_mode');
    return deviations;
  }
  if (!plan.target_load) return deviations;
  const reference = kilograms(plan.target_load.value, plan.target_load.unit);
  let target = reference * loadFraction;
  if (set.load_mode === 'assisted_bodyweight' && loadFraction < 1) {
    if (set.bodyweight_ref_kg == null) return [...deviations, 'missing_load'];
    const supported = set.bodyweight_ref_kg * (set.bodyweight_fraction ?? 1);
    target = reference + Math.max(0, supported - reference) * (1 - loadFraction);
  }
  const actual = set.load ? kilograms(set.load.value, set.load.unit) : set.load_mode === 'bodyweight_only' ? 0 : null;
  if (actual === null) deviations.push('missing_load');
  else if (Math.abs(actual - target) > 0.5) deviations.push('load');
  return deviations;
}

/** Compare working sets with a frozen prescription. A unilateral set without a side represents both sides. */
export function compareTrainingAdherence(day: PrescribedTrainingDay, actual: readonly PerformedTrainingSet[]) {
  const available = new Set(actual.flatMap((set, index) => set.is_completed !== false && set.set_type !== 'warmup' ? [index] : []));
  const assigned = day.planned_exercises.map((plan, index) => {
    const isDeload = plan.is_deload ?? (plan.deload ? true : day.is_deload ?? Boolean(day.deload));
    const setFraction = isDeload ? plan.deload?.set_fraction ?? day.deload?.set_fraction ?? 1 : 1;
    const loadFraction = isDeload ? plan.deload?.load_fraction ?? day.deload?.load_fraction ?? 1 : 1;
    const prescribed = Math.max(1, Math.ceil((plan.sets ?? 3) * setFraction));
    return {
      plan, index, isDeload, loadFraction, prescribed,
      left: 0, right: 0, total: 0, compliantLeft: 0, compliantRight: 0, compliant: 0,
      sets: [] as { index: number; substituted: boolean; deviations: SetDeviation[] }[],
    };
  });
  function assign(entry: (typeof assigned)[number], substituted: boolean, ownBlock: boolean) {
    const { plan, prescribed } = entry;
    if (plan.resolution_status === 'unresolved') return;
    const eligible = [...available].flatMap((index) => {
      const set = actual[index]!;
      const matches = substituted ? isAlternative(plan, set) : isPrimary(plan, set);
      if (!matches || (ownBlock && set.block_index !== entry.index)) return [];
      return [{ index, set, deviations: setDeviations(plan, set, entry.loadFraction, substituted) }];
    }).sort((a, b) => a.deviations.length - b.deviations.length);
    for (const { index, set, deviations } of eligible) {
      const left = plan.is_unilateral && set.side !== 'right' && entry.left < prescribed;
      const right = plan.is_unilateral && set.side !== 'left' && entry.right < prescribed;
      if (plan.is_unilateral ? !left && !right : entry.total >= prescribed) continue;
      entry.total++;
      if (left) entry.left++;
      if (right) entry.right++;
      if (!deviations.length) {
        entry.compliant++;
        if (left) entry.compliantLeft++;
        if (right) entry.compliantRight++;
      }
      entry.sets.push({ index, substituted, deviations });
      available.delete(index);
    }
  }
  const required = assigned.filter(({ plan }) => !plan.optional);
  const optional = assigned.filter(({ plan }) => plan.optional);
  for (const entry of required) assign(entry, false, true);
  for (const entry of required) assign(entry, false, false);
  for (const entry of required) assign(entry, true, false);
  for (const entry of optional) assign(entry, false, true);
  for (const entry of optional) assign(entry, false, false);
  for (const entry of optional) assign(entry, true, false);

  const movements = assigned.map((entry) => {
    const { plan, prescribed } = entry;
    const completed = plan.is_unilateral ? Math.min(entry.left, entry.right) : entry.total;
    const compliant = plan.is_unilateral ? Math.min(entry.compliantLeft, entry.compliantRight) : entry.compliant;
    return {
      index: entry.index, optional: plan.optional ?? false, is_deload: entry.isDeload,
      prescribed_sets: prescribed, completed_sets: completed, compliant_sets: compliant,
      ...(plan.is_unilateral ? { per_side: {
        left: { completed: entry.left, compliant: entry.compliantLeft },
        right: { completed: entry.right, compliant: entry.compliantRight },
      } } : {}),
      status: plan.resolution_status === 'unresolved' ? 'unresolved' as const :
        completed < prescribed ? 'incomplete' as const :
        compliant < prescribed ? 'off_target' as const : 'met' as const,
      sets: entry.sets,
    };
  });
  const requiredMovements = movements.filter((movement) => !movement.optional && movement.status !== 'unresolved');
  const prescribed = requiredMovements.reduce((sum, movement) => sum + movement.prescribed_sets, 0);
  const compliant = requiredMovements.reduce((sum, movement) => sum + movement.compliant_sets, 0);
  return {
    movements,
    required_prescribed_sets: prescribed,
    required_compliant_sets: compliant,
    adherence_fraction: prescribed ? compliant / prescribed : null,
    extra_working_set_indexes: [...available],
  };
}
