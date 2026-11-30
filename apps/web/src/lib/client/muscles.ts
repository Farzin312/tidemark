/** The ten groups shown on the muscle map, and how free-form keys / exercise names map onto them. */
export const MUSCLES = ['chest', 'back', 'shoulders', 'biceps', 'triceps', 'quads', 'hamstrings', 'glutes', 'calves', 'core'] as const;
export type Muscle = (typeof MUSCLES)[number];

export const MUSCLE_LABEL: Record<Muscle, string> = {
  chest: 'Chest',
  back: 'Back',
  shoulders: 'Shoulders',
  biceps: 'Biceps',
  triceps: 'Triceps',
  quads: 'Quads',
  hamstrings: 'Hamstrings',
  glutes: 'Glutes',
  calves: 'Calves',
  core: 'Core',
};

const KEY_ALIASES: Record<Muscle, string[]> = {
  chest: ['chest', 'pec'],
  back: ['back', 'lat', 'trap', 'rhomboid', 'erector'],
  shoulders: ['shoulder', 'delt'],
  biceps: ['bicep', 'brachi'],
  triceps: ['tricep'],
  quads: ['quad'],
  hamstrings: ['hamstring'],
  glutes: ['glute'],
  calves: ['calf', 'calves', 'soleus', 'gastroc'],
  core: ['core', 'abs', 'abdom', 'oblique'],
};

/** Maps a server muscle key (naming varies by exercise library) to a map group. */
export function groupForKey(key: string): Muscle | null {
  const k = key.toLowerCase();
  for (const m of MUSCLES) if (KEY_ALIASES[m].some((a) => k.includes(a))) return m;
  return null;
}

export interface MuscleLoad {
  sets: Record<Muscle, number>;
  /** kg moved, attributed by the server to each exercise's primary movers. null = the server did not report it. */
  volume: Record<Muscle, number | null>;
  other: [string, number][];
}

/**
 * Server-counted working sets (and volume, when reported) per map group. Finer server keys (`front_delts`,
 * `upper_chest`, `lats`) fold into their group; keys that match no group are returned separately, not dropped.
 */
export function muscleLoad(
  weekly: Readonly<Record<string, number>> | null | undefined,
  detailed: readonly { muscle: string; sets: number; volume_kg: number }[] | null | undefined,
): MuscleLoad {
  const sets = Object.fromEntries(MUSCLES.map((m) => [m, 0])) as Record<Muscle, number>;
  const volume = Object.fromEntries(MUSCLES.map((m) => [m, null])) as Record<Muscle, number | null>;
  const other: [string, number][] = [];
  if (detailed && detailed.length > 0) {
    for (const row of detailed) {
      const group = groupForKey(row.muscle);
      if (!group) {
        other.push([row.muscle, row.sets]);
        continue;
      }
      sets[group] += row.sets;
      volume[group] = (volume[group] ?? 0) + row.volume_kg;
    }
    return { sets, volume, other };
  }
  for (const [key, count] of Object.entries(weekly ?? {})) {
    const group = groupForKey(key);
    if (group) sets[group] += count;
    else other.push([key, count]);
  }
  return { sets, volume, other };
}

const NAME_RULES: [RegExp, Muscle[]][] = [
  [/bench|push[- ]?up|fl(y|ies)|pec|dip/i, ['chest', 'triceps']],
  [/overhead|ohp|shoulder press|military|lateral raise|push press|face pull|upright/i, ['shoulders']],
  [/row|pull[- ]?up|chin[- ]?up|pulldown|lat |deadlift|shrug|pullover/i, ['back']],
  [/curl(?!.*leg)|chin[- ]?up/i, ['biceps']],
  [/tricep|skull|pushdown|close[- ]grip|extension(?!.*leg|.*back)/i, ['triceps']],
  [/squat|leg press|lunge|leg extension|step[- ]?up|split squat/i, ['quads', 'glutes']],
  [/deadlift|rdl|romanian|leg curl|good morning|hamstring|nordic/i, ['hamstrings']],
  [/hip thrust|glute|bridge|kickback|swing/i, ['glutes']],
  [/calf|calves/i, ['calves']],
  [/plank|crunch|sit[- ]?up|ab |abs|leg raise|knee raise|hollow|rollout|pallof|carry/i, ['core']],
];

/**
 * Coarse attribution from an exercise name. Used only for the estimated tonnage / freshness read-outs,
 * which are always labelled as estimates; the server's set counts never depend on it.
 */
export function groupsForExercise(name: string): Muscle[] {
  const hit = new Set<Muscle>();
  for (const [rule, groups] of NAME_RULES) if (rule.test(name)) groups.forEach((g) => hit.add(g));
  return [...hit];
}
