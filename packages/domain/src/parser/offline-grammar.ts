import type { LoadMode } from '../training/load';
import type { DistanceUnit } from '../training/cardio';

export interface FoodCommandItem {
  name: string;
  quantity: number;
  unit: string;
  preparationState: string | null;
}
interface SetCommand {
  exercise: string;
  sets: number;
  reps: number;
  loadMode: LoadMode;
  load: number;
  unit: 'kg' | 'lb';
  rir: number | null;
}
interface CardioCommand {
  activity: string;
  distance: number;
  distanceUnit: DistanceUnit;
  movingSeconds: number;
  averageHr: number | null;
}
type CommandPayload = {
  compound_meal_with_revision: { items: FoodCommandItem[]; revision: FoodCommandItem };
  meal_log: { items: FoodCommandItem[] };
  quantity_revision: FoodCommandItem;
  weight_log: { weight: number; unit: 'kg' | 'lb' };
  set_log: SetCommand;
  cardio_log: CardioCommand;
  meal_repeat: { name: string };
  day_completeness: { day: 'today'; status: 'partial' | 'complete' | 'skipped' };
};
export type OfflineCommand = {
  [K in keyof CommandPayload]: { kind: K; parsed: CommandPayload[K]; confidence: 1 };
}[keyof CommandPayload];
const number = '(\\d+(?:\\.\\d+)?)';
const unit = '(kg|g|oz|lb|ml|cups?|tbsp|tsp|scoops?|slices?)';
const name = "([a-z][a-z' -]{0,79})";
const before = new RegExp('^' + number + '\\s*' + unit + '\\s+' + name + '$');
const after = new RegExp('^' + name + '\\s+' + number + '\\s*' + unit + '$');
const revise = new RegExp('^(?:change|edit) ' + name + ' to ' + number + '\\s*' + unit + '$');
function item(name: string, q: string, unit: string): FoodCommandItem | null {
  const quantity = Number(q);
  if (
    !Number.isFinite(quantity) ||
    quantity <= 0 ||
    /\b(?:change|then|log|and|repeat|delete|mark|weight|run|cycle|bench|assisted|rir|weighted)\b/.test(name)
  )
    return null;
  return {
    name: name.trim(),
    quantity,
    unit: unit.replace(/s$/, ''),
    preparationState: /\b(cooked|raw|dry)\b/.exec(name)?.[1] ?? null,
  };
}
function parseFoods(text: string) {
  const foods: FoodCommandItem[] = [];
  for (const part of text.replace(/^log /, '').split(/\s+and\s+|\s*,\s*/)) {
    const a = before.exec(part),
      b = after.exec(part);
    const food = a ? item(a[3]!, a[1]!, a[2]!) : b ? item(b[1]!, b[2]!, b[3]!) : null;
    if (!food) return null;
    foods.push(food);
  }
  return foods;
}
function parseRevision(text: string) {
  const m = revise.exec(text);
  return m ? item(m[1]!, m[2]!, m[3]!) : null;
}
function parseSet(text: string): SetCommand | null {
  const tail = /^(.*?)(?: rir (\d+(?:\.\d+)?))?$/.exec(text)!;
  const rir = tail[2] === undefined ? null : Number(tail[2]);
  const prefix = /^(\d+)\s*x\s*(\d+) (.+)$/.exec(tail[1]!);
  const postfix = /^(.+)\s+x\s*(\d+)$/.exec(tail[1]!);
  if (!prefix && !postfix) return null;
  const reps = Number(prefix?.[2] ?? postfix![2]),
    sets = Number(prefix?.[1] ?? 1);
  if (!Number.isSafeInteger(reps) || reps <= 0 || !Number.isSafeInteger(sets) || sets <= 0) return null;
  const payload = prefix?.[3] ?? postfix![1]!;
  const m =
    /^(?:(weighted|assisted|bodyweight) )?([a-z][a-z -]*?)(?:\s+([+-]?)(\d+(?:\.\d+)?)\s*(kg|lbs?))?$/.exec(
      payload,
    );
  if (!m) return null;
  const [, mode, exercise, sign, magnitude, unit] = m;
  if (mode === 'bodyweight' ? magnitude !== undefined : magnitude === undefined) return null;
  if ((sign === '-' && mode !== 'assisted') || (sign === '+' && mode === 'assisted')) return null;
  // Bodyweight variants with an unsigned load need an explicit added/assisted interpretation.
  if (!mode && /pull[- ]?ups?|chin[- ]?ups?|dips?/.test(exercise!)) return null;
  const load = Number(magnitude ?? 0);
  if (!Number.isFinite(load) || (rir !== null && !Number.isFinite(rir))) return null;
  return {
    exercise: exercise!.trim(),
    sets,
    reps,
    loadMode:
      mode === 'assisted'
        ? 'assisted_bodyweight'
        : mode === 'weighted'
          ? 'weighted_bodyweight'
          : mode === 'bodyweight'
            ? 'bodyweight_only'
            : 'external',
    load,
    unit: unit?.startsWith('lb') ? 'lb' : 'kg',
    rir,
  };
}
function parseCardio(text: string): CardioCommand | null {
  const timed =
    /^(run|cycle|walk|row|swim) (\d+(?:\.\d+)?)\s*(km|mi|m|yd) (\d+):([0-5]\d)(?: hr (\d+))?$/.exec(text);
  const minutes =
    /^(run|cycle|walk|row|swim) (\d+(?:\.\d+)?)\s*min (\d+(?:\.\d+)?)\s*(km|mi|m|yd)(?: hr (\d+))?$/.exec(
      text,
    );
  if (!timed && !minutes) return null;
  const distance = Number(timed?.[2] ?? minutes![3]);
  const movingSeconds = timed ? Number(timed[4]) * 60 + Number(timed[5]) : Number(minutes![2]) * 60;
  const hr = timed?.[6] ?? minutes?.[5],
    averageHr = hr ? Number(hr) : null;
  if (![distance, movingSeconds, averageHr ?? 1].every((n) => n > 0 && Number.isFinite(n))) return null;
  return {
    activity: (timed ?? minutes)![1]!,
    distance,
    distanceUnit: (timed?.[3] ?? minutes![4]) as DistanceUnit,
    movingSeconds,
    averageHr,
  };
}

export function parseOfflineCommand(input: string): OfflineCommand | null {
  if (input.length > 1000) return null;
  const text = input
    .trim()
    .toLowerCase()
    .replace(/[×]/g, 'x')
    .replace(/−/g, '-')
    .replace(/\.$/, '')
    .replace(/\s+/g, ' ');
  const compound = /^(.+?),? then (.+)$/.exec(text);
  if (compound) {
    const items = parseFoods(compound[1]!),
      revision = parseRevision(compound[2]!);
    if (
      !items ||
      !revision ||
      items.filter((i) => (' ' + i.name + ' ').includes(' ' + revision.name + ' ')).length !== 1
    )
      return null;
    return { kind: 'compound_meal_with_revision', parsed: { items, revision }, confidence: 1 };
  }
  const revision = parseRevision(text);
  if (revision) return { kind: 'quantity_revision', parsed: revision, confidence: 1 };
  const weight = /^(?:w|weight) (\d+(?:\.\d+)?)\s*(kg|lb)$/.exec(text);
  if (weight)
    return Number.isFinite(+weight[1]!) && +weight[1]! > 0
      ? { kind: 'weight_log', parsed: { weight: +weight[1]!, unit: weight[2] as 'kg' | 'lb' }, confidence: 1 }
      : null;
  const set = parseSet(text);
  if (set) return { kind: 'set_log', parsed: set, confidence: 1 };
  const cardio = parseCardio(text);
  if (cardio) return { kind: 'cardio_log', parsed: cardio, confidence: 1 };
  const repeat = /^repeat ([a-z][a-z' -]{0,79})$/.exec(text);
  if (repeat) return { kind: 'meal_repeat', parsed: { name: repeat[1]! }, confidence: 1 };
  const day = /^mark today (partial|complete|skipped)$/.exec(text);
  if (day)
    return {
      kind: 'day_completeness',
      parsed: { day: 'today', status: day[1] as 'partial' | 'complete' | 'skipped' },
      confidence: 1,
    };
  const items = parseFoods(text);
  return items ? { kind: 'meal_log', parsed: { items }, confidence: 1 } : null;
}
