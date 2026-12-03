/**
 * Offline deterministic coach (no API key). One message may hold several clauses across domains
 * ("77.8kg this morning; bench 4x8 @ 85kg; lunch 200g cooked chicken and 150g rice; 500ml water"). The text is split
 * into clauses, each classified (meal, revision, copy, hydration, sets, workout start/finish, cardio, body metric,
 * daily biometric, goal) and executed in order inside one user transaction, each clause isolated by a SAVEPOINT so one
 * failure never discards the others. Every clause returns a receipt with its own undo refs. With `bulk_stage_only`
 * nothing is written: meals are resolved into staging rows and other clauses come back as staged actions.
 * Answers (macro gap, TDEE, next workout, training programs, Tide progress) quote numbers computed from the database.
 */
import type { CommandResultDto, MealSlot, PrepState, ToolName, UndoRef, Warning } from '@cadence/contracts';
import type { UserTx } from '@cadence/db';
import { DAILY_COMBO_MIN_QUESTS, MASCOT_UNLOCKS, XP_AWARDS } from '@cadence/domain';
import type { ActorContext, ProfileInfo } from '../core';
import { getPreferenceValue, getProfileInfo, insertInvocation, newConfirmToken, setInvocationStatus, todayFor, tokenHash } from '../core';
import { AppError, Errors, toAppError } from '../errors';
import { round } from '../util/num';
import { addDays } from '../util/time';
import { logCardio, type CardioInput } from './cardio';
import type { CoachCard, CoachMode, CoachUndoRef, CommandDeps, CommandInput, CommandResponse, CoachReceipt, StagedAction, StagedItem } from './command';
import { applyPreferenceChange, proposalCard, stagePreferenceConfirmation, type ProposalCard } from './tools';
import { logDailyMetric, type AppUndoRef } from './daily-log';
import { loadMealEntries, normalizeFoodText } from './food-core';
import { detectPrepState, stripPrepWords } from './foods';
import { getGamificationSummary, getMascotCustomization } from './gamification';
import { logHydration } from './hydration';
import { activeGoals, assertEnergyFloor, createGoal, getGoalOverview, type GoalCreateInput } from './goals';
import {
  bulkMeals,
  createMealFromPrepared,
  dryRun,
  getNutritionDay,
  inferMealSlot,
  prepareSpecs,
  preparedTotals,
  remainingMacros,
  resolveWhen,
  reviseMeal,
  type MealChange,
  type MealItemSpec,
} from './nutrition';
import { bodySnapshot, computeTdee, loadWeighIns, logMeasurement, weightTrends, type MeasurementInput } from './progress';
import { listProgramPresets } from './programs';
import {
  finishWorkout, getActiveProgram, getTrainingOverview, listTemplates, logSets, nextPlanned, resolveExercise, searchExercises, startWorkout, updateTemplate, withTemplateUndo,
  type SetInput,
} from './training';

export function baseResult(mode: CommandResultDto['mode'], coachMode: CoachMode, providerMode: 'byom' | 'offline'): CommandResponse {
  return {
    run_id: null,
    status: 'completed',
    message: '',
    mode,
    tool_calls: [],
    pending_confirmation: null,
    clarification: null,
    proposals: [],
    undo: null,
    parsed_intent: null,
    cost: null,
    contains_untrusted_content: false,
    warnings: [],
    provider_mode: providerMode,
    coach_mode: coachMode,
  };
}

export function fmtKcal(v: number | null | undefined): string {
  return v === null || v === undefined ? 'unknown kcal' : `${Math.round(v)} kcal`;
}

const n1 = (v: number) => String(round(v, 1));

// ─────────────────────────────────────────── primitive parsers

const NUM_WORDS: Record<string, number> = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, half: 0.5 };
const UNIT_RE = '(g|grams?|kg|ml|l|oz|lbs?|cups?|tbsp|tsp|slices?|pieces?|scoops?|servings?|large|medium|small)';
const SLOT_RE = '(breakfast|lunch|dinner|supper|snack|pre[- ]?workout|post[- ]?workout)';

function slotOf(word: string): MealSlot | null {
  const w = word.toLowerCase().replace(/^a /, '').replace(/\s+/g, ' ');
  if (w === 'breakfast' || w === 'lunch' || w === 'dinner' || w === 'snack') return w;
  if (w === 'supper') return 'dinner';
  if (/^pre[- ]?workout$/.test(w)) return 'pre_workout';
  if (/^post[- ]?workout$/.test(w)) return 'post_workout';
  return null;
}

function parseNum(s: string | undefined): number | null {
  if (s === undefined) return null;
  const w = NUM_WORDS[s.toLowerCase()];
  if (w !== undefined) return w;
  const n = Number(s.replace(/,/g, ''));
  return Number.isFinite(n) ? n : null;
}

export interface ParsedFoodPart {
  text: string;
  quantity: number;
  unit: string;
  prep: PrepState | null;
  assumed: boolean;
}

/** "lunch 200g cooked chicken and 150g rice" / "2 eggs, toast for breakfast" → slot + parts. */
export function parseMealDump(text: string): { slot: MealSlot | null; parts: ParsedFoodPart[] } {
  let body = text.trim();
  let slot: MealSlot | null = null;
  const prefix = body.match(new RegExp(`^(?:for\\s+)?${SLOT_RE}\\b\\s*[:\\-–—]?\\s*`, 'i'));
  if (prefix && prefix[0].length < body.length) {
    slot = slotOf(prefix[1]!);
    body = body.slice(prefix[0].length);
  }
  const suffix = body.match(/\s+(?:for|at|as)\s+(breakfast|lunch|dinner|supper|a snack|snack|pre[- ]?workout|post[- ]?workout)\s*\.?$/i);
  if (suffix) {
    slot = slotOf(suffix[1]!) ?? slot;
    body = body.slice(0, suffix.index);
  }
  body = body.replace(/^(i\s+(?:had|ate)|had|ate|log(?:ged)?|just\s+(?:had|ate))\s+/i, '');
  // A percentage describes the food, and a bare plus can belong to the product name.
  const portion = String.raw`(?:(?!\d+(?:\.\d+)?\s*%)\d|a\b|an\b|one\b|two\b|three\b|four\b|five\b|six\b|half\b)`;
  const plus = String.raw`\s+\+\s+(?!(?<=\bhalf\s+\+\s+)half\b)(?=${portion})`;
  const withPortion = String.raw`\s+with\s+(?=${portion}|some\b)`;
  const segments = body
    .split(new RegExp(String.raw`[,;\n]|\band\b|${plus}|${withPortion}`, 'i'))
    .map((s) => s.trim().replace(/\.$/, ''))
    .filter(Boolean);
  const parts: ParsedFoodPart[] = [];
  const re = new RegExp(`^(\\d+(?:\\.\\d+)?|a|an|one|two|three|four|five|six|half(?!\\s*\\+\\s*half\\b))?\\s*${UNIT_RE}?\\b\\.?\\s*(?:of\\s+)?(.+)$`, 'i');
  for (const seg of segments) {
    const compact = seg.replace(/^(\d+(?:\.\d+)?)(g|kg|ml|oz|lbs?)\b/i, '$1 $2');
    const m = compact.match(re);
    const qty = parseNum(m?.[1]);
    let unit = m?.[2]?.toLowerCase() ?? null;
    let name = (m?.[3] ?? seg).replace(/^some\s+/i, '').trim();
    if (unit && ['large', 'medium', 'small'].includes(unit)) {
      name = `${unit} ${name}`;
      unit = 'piece';
    }
    if (!name) continue;
    parts.push({ text: name, quantity: qty ?? 1, unit: unit ?? (qty !== null ? 'piece' : 'serving'), prep: detectPrepState(name), assumed: qty === null });
  }
  return { slot, parts };
}

export interface ParsedSetLine {
  exercise: string;
  sets: number;
  reps: number;
  loadMode: 'external' | 'bodyweight_only' | 'weighted_bodyweight' | 'assisted_bodyweight' | null;
  load: number | null;
  unit: 'kg' | 'lb';
  rir: number | null;
}

/**
 * One set-notation line: "bench 4x8 @ 85kg", "pull-ups 3x8 BW+10kg", "dips 3x10 assisted 20kg", "push-ups 3x15 bw",
 * "squat 5 sets of 5 at 100kg rir 2".
 */
export function parseSetLine(line: string, defaultUnit: 'kg' | 'lb'): ParsedSetLine | null {
  const s = line.trim().replace(/\s+/g, ' ');
  const m = s.match(/^(.+?)\s+(\d{1,2})\s*(?:[x×]|sets? of)\s*(\d{1,3})(?:\s*reps?)?(.*)$/i);
  if (!m) return null;
  const exercise = m[1]!.replace(/^(?:did|log|then)\s+/i, '').trim();
  if (!exercise || /^\d/.test(exercise)) return null;
  const rest = m[4]!.toLowerCase();
  const unitOf = (u: string | undefined): 'kg' | 'lb' => (u ? (u.startsWith('lb') ? 'lb' : 'kg') : defaultUnit);
  let loadMode: ParsedSetLine['loadMode'] = null;
  let load: number | null = null;
  let unit: 'kg' | 'lb' = defaultUnit;
  const weighted = rest.match(/\b(?:bw|bodyweight)\s*\+\s*(\d+(?:\.\d+)?)\s*(kg|kgs|lb|lbs)?/);
  const assisted = rest.match(/\b(?:assisted|assist(?:ance)?)\s*(?:by\s*)?(?:@\s*)?(\d+(?:\.\d+)?)\s*(kg|kgs|lb|lbs)?/) ?? rest.match(/\b(?:bw|bodyweight)\s*-\s*(\d+(?:\.\d+)?)\s*(kg|kgs|lb|lbs)?/);
  const external = rest.match(/(?:@|\bat\b)?\s*(\d+(?:\.\d+)?)\s*(kg|kgs|lb|lbs)\b/) ?? rest.match(/(?:@|\bat\b)\s*(\d+(?:\.\d+)?)(?!\s*rir)/);
  if (weighted) {
    loadMode = 'weighted_bodyweight';
    load = Number(weighted[1]);
    unit = unitOf(weighted[2]);
  } else if (assisted) {
    loadMode = 'assisted_bodyweight';
    load = Number(assisted[1]);
    unit = unitOf(assisted[2]);
  } else if (/\b(?:bw|bodyweight)\b/.test(rest)) {
    loadMode = 'bodyweight_only';
  } else if (external) {
    load = Number(external[1]);
    unit = unitOf(external[2]);
  }
  const rir = rest.match(/\brir\s*(\d(?:\.5)?)/) ?? rest.match(/@\s*rir\s*(\d(?:\.5)?)/);
  return { exercise, sets: Number(m[2]), reps: Number(m[3]), loadMode, load, unit, rir: rir ? Number(rir[1]) : null };
}

/** "Bench 4x8 @ 85kg, Incline DB 3x10 @ 30kg" → every comma/newline segment must be a set line. */
export function parseWorkoutLines(text: string, defaultUnit: 'kg' | 'lb'): ParsedSetLine[] | null {
  const segs = text.split(/\s*(?:,|;|\n|\band\b)\s*/i).filter(Boolean);
  const out: ParsedSetLine[] = [];
  for (const s of segs) {
    const p = parseSetLine(s, defaultUnit);
    if (!p) return null;
    out.push(p);
  }
  return out.length ? out : null;
}

export type CardioType = CardioInput['activity_type'];

export interface ParsedCardio {
  type: CardioType;
  distance: { value: number; unit: 'km' | 'mi' | 'm' } | null;
  durationS: number | null;
  avgHr: number | null;
  maxHr: number | null;
  zone: number | null;
}

const CARDIO_VERB =
  /\b(ran|run|running|jog(?:ged|ging)?|walk(?:ed|ing)?|hik(?:ed|e|ing)|cycl(?:ed|ing|e)|bik(?:ed|e|ing)|rode|ride|spin(?:ning)?|peloton|indoor (?:bike|cycle|cycling)|row(?:ed|ing)?|erg|swam|swim(?:ming)?|elliptical|stair(?:master|s| climber)?)\b/;

/** "ran 5km in 24:30 avg hr 156", "30m zone 2 walk", "cycled 40 min", "rowed 2000m in 8:05". */
export function parseCardio(text: string): ParsedCardio | null {
  const t = text.toLowerCase();
  const verb = t.match(CARDIO_VERB);
  if (!verb) return null;
  const v = verb[1]!;
  const type: CardioType = /^(ran|run|jog)/.test(v)
    ? 'run'
    : v.startsWith('walk')
      ? 'walk'
      : v.startsWith('hik')
        ? 'hike'
        : /^(spin|peloton|indoor)/.test(v)
          ? 'indoor_cycle'
          : /^(cycl|bik|rode|ride)/.test(v)
            ? 'cycle'
            : /^(row|erg)/.test(v)
              ? 'row'
              : /^(swam|swim)/.test(v)
                ? 'swim'
                : v.startsWith('elliptical')
                  ? 'elliptical'
                  : 'stair';
  const scrubbed = t.replace(/\b(?:avg|average|max)\s*(?:hr|heart\s*rate|bpm)?\s*(?:of\s*)?\d{2,3}\b/g, ' ').replace(/\bzone\s*\d\b/g, ' ');
  let durationS: number | null = null;
  const hms = scrubbed.match(/\b(\d{1,2}):(\d{2})(?::(\d{2}))?\b/);
  if (hms) durationS = hms[3] ? Number(hms[1]) * 3600 + Number(hms[2]) * 60 + Number(hms[3]) : Number(hms[1]) * 60 + Number(hms[2]);
  const hours = scrubbed.match(/(\d+(?:\.\d+)?)\s*(?:h|hr|hrs|hours?)\b(?:\s*(\d+)\s*(?:m|min|mins|minutes)\b)?/);
  if (durationS === null && hours) durationS = Math.round(Number(hours[1]) * 3600 + Number(hours[2] ?? 0) * 60);
  const mins = scrubbed.match(/(\d+(?:\.\d+)?)\s*(?:min|mins|minutes)\b/);
  if (durationS === null && mins) durationS = Math.round(Number(mins[1]) * 60);
  let distance: ParsedCardio['distance'] = null;
  for (const dm of scrubbed.matchAll(/(\d+(?:\.\d+)?)\s*(km|k|kilometers?|kilometres?|mi|miles?|m|meters?|metres?)\b/g)) {
    const value = Number(dm[1]);
    const u = dm[2]!;
    const unit: 'km' | 'mi' | 'm' = /^(km|k|kilo)/.test(u) ? 'km' : /^mi/.test(u) ? 'mi' : 'm';
    // "30m zone 2 walk": a bare small "m" with no other duration reads as minutes.
    if (unit === 'm' && u === 'm' && durationS === null && value <= 180 && type !== 'swim' && type !== 'row') {
      durationS = Math.round(value * 60);
      continue;
    }
    distance ??= { value, unit };
  }
  const avg = t.match(/(?:avg|average)\s*(?:hr|heart\s*rate|bpm)?\s*(?:of\s*)?(\d{2,3})/) ?? t.match(/(?<!max\s)(?:hr|heart rate)\s*(\d{2,3})/) ?? t.match(/(\d{2,3})\s*bpm/);
  const max = t.match(/max\s*(?:hr|heart\s*rate|bpm)?\s*(?:of\s*)?(\d{2,3})/);
  const zone = t.match(/\bzone\s*(\d)\b/);
  if (durationS === null && distance === null) return null;
  return { type, distance, durationS, avgHr: avg ? Number(avg[1]) : null, maxHr: max ? Number(max[1]) : null, zone: zone ? Number(zone[1]) : null };
}

export type ParsedBody =
  | { kind: 'measurement'; input: MeasurementInput; label: string }
  | { kind: 'daily'; metric: 'sleep_h' | 'steps'; value: number; label: string };

const LIMB: Record<string, MeasurementInput['metric']> = {
  waist: 'waist',
  hip: 'hips',
  hips: 'hips',
  chest: 'chest',
  neck: 'neck',
  arm: 'upper_arm',
  arms: 'upper_arm',
  'upper arm': 'upper_arm',
  bicep: 'upper_arm',
  biceps: 'upper_arm',
  forearm: 'forearm',
  forearms: 'forearm',
  thigh: 'thigh',
  thighs: 'thigh',
  calf: 'calf',
  calves: 'calf',
};

/** Weight, circumferences, body fat, resting HR, sleep, steps. */
export function parseBody(text: string, weightUnit: 'kg' | 'lb'): ParsedBody | null {
  const t = text.toLowerCase().trim().replace(/\.$/, '');
  const w =
    t.match(/^(?:my\s+)?(?:body\s*)?(?:weight|weighed(?:\s+in)?(?:\s+at)?|weigh[- ]?in|bw|scale)\s*(?:is|was|today|this morning|:|=|at)?\s*(\d{2,3}(?:\.\d+)?)\s*(kg|kgs|lb|lbs|pounds?)?\b/) ??
    t.match(/^(\d{2,3}(?:\.\d+)?)\s*(kg|kgs|lb|lbs)(?:\s+(?:this morning|today|morning|fasted|weigh[- ]?in|body ?weight|on the scale))*$/);
  if (w) {
    const unit = w[2] ? (w[2].startsWith('k') ? 'kg' : 'lb') : weightUnit;
    const fasted = /fasted|this morning|morning/.test(t);
    return {
      kind: 'measurement',
      input: { metric: 'body_weight', value: Number(w[1]), unit, side: 'none', ...(fasted ? { context: { fasted: true } } : {}) },
      label: `weight ${w[1]} ${unit}`,
    };
  }
  const limb = t.match(/^(?:my\s+)?(?:(left|right|l|r)\s+)?(waist|hips?|chest|neck|upper arm|arms?|biceps?|forearms?|thighs?|calf|calves)\s*(?:is|was|:|=|at)?\s*(\d+(?:\.\d+)?)\s*(cm|in|inch(?:es)?|")?/);
  if (limb) {
    const metric = LIMB[limb[2]!] ?? 'waist';
    const unit = limb[4] && limb[4] !== 'cm' ? 'in' : 'cm';
    const side = limb[1] ? (limb[1].startsWith('l') ? 'left' : 'right') : 'none';
    return { kind: 'measurement', input: { metric, value: Number(limb[3]), unit, side }, label: `${metric.replace('_', ' ')} ${limb[3]} ${unit}` };
  }
  const bf = t.match(/^(?:my\s+)?(?:body\s*fat|bodyfat|bf)\s*(?:%|pct|percent(?:age)?)?\s*(?:is|was|:|=|at)?\s*(\d+(?:\.\d+)?)\s*(?:%|pct|percent)?/);
  if (bf) return { kind: 'measurement', input: { metric: 'body_fat_pct', value: Number(bf[1]), unit: 'pct', side: 'none' }, label: `body fat ${bf[1]}%` };
  const rhr = t.match(/^(?:my\s+)?(?:resting\s*(?:hr|heart\s*rate|pulse)|rhr)\s*(?:is|was|:|=|of|at)?\s*(\d{2,3})\s*(?:bpm)?/);
  if (rhr) return { kind: 'measurement', input: { metric: 'resting_heart_rate', value: Number(rhr[1]), unit: 'bpm', side: 'none' }, label: `resting HR ${rhr[1]} bpm` };
  const sleep =
    t.match(/^(?:i\s+)?(?:sleep|slept)\s*(?:for|was|:|=)?\s*(\d+(?:\.\d+)?)\s*(?:h|hrs?|hours?)?(?:\s*(?:and\s*)?(\d+)\s*(?:m|min|mins|minutes))?/) ??
    t.match(/^(\d+(?:\.\d+)?)\s*(?:h|hrs?|hours?)(?:\s*(\d+)\s*(?:m|min|mins|minutes))?\s*(?:of\s*)?sleep/);
  if (sleep) {
    const h = Number(sleep[1]) + Number(sleep[2] ?? 0) / 60;
    return { kind: 'daily', metric: 'sleep_h', value: round(h, 2), label: `sleep ${n1(h)} h` };
  }
  const steps = t.match(/^(\d[\d,]*(?:\.\d+)?)\s*(k)?\s*steps\b/) ?? t.match(/^steps\s*(?:today|:|=|was|were)?\s*(\d[\d,]*(?:\.\d+)?)\s*(k)?/);
  if (steps) {
    const v = Number(steps[1]!.replace(/,/g, '')) * (steps[2] ? 1000 : 1);
    return { kind: 'daily', metric: 'steps', value: Math.round(v), label: `${Math.round(v)} steps` };
  }
  return null;
}

/** "500ml water", "750ml + electrolytes", "2 glasses of water", "water 1l". */
export function parseHydration(text: string): { water_ml: number; electrolyte: boolean } | null {
  const t = text.toLowerCase();
  if (!/\b(water|electrolytes?|hydration|lmnt|h2o|sparkling)\b/.test(t)) return null;
  const v = t.match(/(\d+(?:\.\d+)?)\s*(ml|millilit(?:er|re)s?|l|lit(?:er|re)s?|fl ?oz|oz|cups?|glass(?:es)?|bottles?)\b/) ?? t.match(/\b(a|one|two|three|four)\s+(cups?|glass(?:es)?|bottles?)\b/);
  if (!v) return null;
  const qty = parseNum(v[1]) ?? 1;
  const u = v[2]!;
  const ml = /^(ml|milli)/.test(u)
    ? qty
    : /^(l|lit)/.test(u)
      ? qty * 1000
      : /oz/.test(u)
        ? qty * 29.5735
        : /^cup/.test(u)
          ? qty * 240
          : /^glass/.test(u)
            ? qty * 250
            : qty * 500;
  if (ml <= 0 || ml > 10000) return null;
  return { water_ml: round(ml, 0), electrolyte: /electrolyte|lmnt|salt/.test(t) };
}

type NutritionField = 'energy_kcal' | 'protein_g' | 'carbohydrate_g' | 'fat_g' | 'fiber_g';

export interface ParsedGoal {
  /** Absolute targets ("set 2350 kcal", "bump protein to 190g", "change my calorie goal to 2200"). */
  nutrition: Partial<Record<NutritionField, number>> | null;
  /** Relative changes against the active nutrition goal ("drop calories by 200" → energy_kcal: -200). */
  nutritionDelta: Partial<Record<NutritionField, number>> | null;
  targetWeight: { value: number; unit: 'kg' | 'lb' } | null;
  sessionsPerWeek: number | null;
  /** Daily water target in ml ("set water target to 3000 ml", "change water goal to 100 oz"). */
  waterTargetMl: number | null;
  /** Default rest timer in seconds ("set rest timer to 90s"). */
  restTimerS: number | null;
  /** Prefaced with propose / suggest / recommend: review before anything changes. */
  propose: boolean;
}

export interface ParseGoalOptions {
  /** Unit for a bare target-weight number (the athlete's body-weight unit). */
  weightUnit?: 'kg' | 'lb';
  /** Unit for a bare water-target number (the athlete's fluid unit). */
  fluidUnit?: 'ml' | 'fl oz';
}

const NUTRIENT_WORD: ReadonlyArray<[NutritionField, string]> = [
  ['energy_kcal', String.raw`(?:calorie|calories|kcal|cals?|energy)`],
  ['protein_g', String.raw`protein`],
  ['carbohydrate_g', String.raw`(?:carbs?|carbohydrates?)`],
  ['fat_g', String.raw`fats?`],
  ['fiber_g', String.raw`fib(?:er|re)`],
];
const UP_VERBS = String.raw`(?:raise|increase|bump(?:\s+up)?|boost)`;
const DOWN_VERBS = String.raw`(?:drop|lower|reduce|cut|decrease)`;
const PROPOSE_RE = /^\s*(?:(?:can|could)\s+you\s+|please\s+)?(?:propose|suggest|recommend)\b/;
const GOAL_TRIGGER = new RegExp(
  [
    String.raw`\b(?:set|target|targets|goal|goals|aim|change my|update my|propose|suggest|recommend)\b`,
    String.raw`\b(?:change|update|adjust|raise|increase|bump|boost|drop|lower|reduce|cut|decrease)\s+(?:my\s+)?(?:daily\s+)?(?:calorie|calories|kcal|cals?|protein|carbs?|carbohydrates?|fats?|fib(?:er|re)|macros?|water|hydration|rest)\b`,
    String.raw`\b(?:cut|drop|reduce|lower)\s+\d{2,5}\s*(?:kcal|calories|cals?)\b`,
    String.raw`\btrain(?:ing)?\s+\d`,
  ].join('|'),
);

function fluidToMl(value: number, unit: string | undefined, fallback: 'ml' | 'fl oz'): number {
  const u = (unit ?? '').replace(/\s+/g, '');
  if (/^(ml|millilit)/.test(u)) return value;
  if (/^(l|lit)/.test(u)) return value * 1000;
  if (/oz|ounce/.test(u)) return value * 29.5735;
  if (/^cup/.test(u)) return value * 240;
  // Bare number: the athlete's fluid unit, unless it is plainly litres ("3") or millilitres ("3000").
  if (value <= 10) return value * 1000;
  return fallback === 'fl oz' && value < 400 ? value * 29.5735 : value;
}

/**
 * Goal and target phrases: "set 2350 kcal and 180g protein", "change my calorie goal to 2200", "drop calories by 200",
 * "bump protein to 190g", "set target weight to 165 lb", "train 4x a week", "set water target to 3000 ml",
 * "change water goal to 100 oz", "set rest timer to 90s". Unit-aware via explicit units or the athlete's units.
 */
export function parseGoal(text: string, opts: ParseGoalOptions = {}): ParsedGoal | null {
  const t = text.toLowerCase().replace(/[‘’]/g, "'").replace(/\s+/g, ' ').trim();
  if (!GOAL_TRIGGER.test(t)) return null;
  const num = (re: RegExp) => {
    const m = t.match(re);
    const v = m ? m.slice(1).find((x) => x !== undefined) : undefined;
    return v !== undefined ? Number(v) : undefined;
  };

  // Water target and rest timer (preferences) — read first so their numbers never leak into nutrition fields.
  const water = t.match(
    /\b(?:water|hydration|fluid)s?\s*(?:intake\s*)?(?:goal|target)\s*(?:to|=|:|of|at|is)?\s*(\d+(?:\.\d+)?)\s*(ml|millilit(?:er|re)s?|l|lit(?:er|re)s?|fl ?oz|oz|ounces?|cups?)?\b|\b(?:goal|target)\s*(?:for\s*)?(?:water|hydration)\s*(?:to|=|:|of|at|is)?\s*(\d+(?:\.\d+)?)\s*(ml|millilit(?:er|re)s?|l|lit(?:er|re)s?|fl ?oz|oz|ounces?|cups?)?\b|\b(?:drink|aim for)\s+(\d+(?:\.\d+)?)\s*(ml|millilit(?:er|re)s?|l|lit(?:er|re)s?|fl ?oz|oz|ounces?|cups?)\s*(?:of\s*)?water\s*(?:a|per|each)\s*day\b/,
  );
  const waterValue = water ? Number(water[1] ?? water[3] ?? water[5]) : null;
  const waterTargetMl = water && waterValue !== null && Number.isFinite(waterValue)
    ? Math.round(fluidToMl(waterValue, water[2] ?? water[4] ?? water[6], opts.fluidUnit ?? 'ml'))
    : null;
  const rest = /\brest\s*timer\b|\b(?:set|change|update|make|adjust)\s+(?:my\s+)?(?:default\s+)?rest\b|\bdefault\s+rest\b/.test(t)
    ? t.match(/\brest(?:\s*timer)?(?:\s*default)?\s*(?:to|=|:|at|of|is)?\s*(\d{1,3}(?:\.\d+)?)\s*(s|secs?|seconds?|m|mins?|minutes?)?\b/)
    : null;
  const restTimerS = rest ? Math.round(Number(rest[1]) * (rest[2] && /^m/.test(rest[2]) ? 60 : 1)) : null;
  const rem = t
    .replace(water?.[0] ?? '\u0000', ' ')
    .replace(rest?.[0] ?? '\u0000', ' ');

  const nutrition: NonNullable<ParsedGoal['nutrition']> = {};
  const nutritionDelta: NonNullable<ParsedGoal['nutritionDelta']> = {};
  for (const [field, word] of NUTRIENT_WORD) {
    const up = rem.match(new RegExp(String.raw`\b${UP_VERBS}\s+(?:my\s+)?(?:daily\s+)?${word}\s*(?:goal|target|intake)?\s*by\s*(\d{1,5})`));
    const down = rem.match(new RegExp(String.raw`\b${DOWN_VERBS}\s+(?:my\s+)?(?:daily\s+)?${word}\s*(?:goal|target|intake)?\s*by\s*(\d{1,5})`))
      ?? (field === 'energy_kcal' ? rem.match(/\b(?:cut|drop|reduce|lower)\s+(\d{2,5})\s*(?:kcal|calories|cals?)\b/) : null);
    if (up) nutritionDelta[field] = Number(up[1]);
    else if (down) nutritionDelta[field] = -Number(down[1]);
    else {
      // "<verb> calories to 2200", "calorie goal to 2200", "calories: 2200"
      const to = rem.match(new RegExp(String.raw`\b${word}\s*(?:goal|target|intake)?\s*(?:to|=|:|at)\s*(\d{1,5})\s*(?:g|kcal|cal|calories)?\b`));
      if (to) nutrition[field] = Number(to[1]);
    }
  }
  const kcal = num(/(\d{2,5})\s*(?:kcal|calories|cals?)\b/);
  const protein = num(/(\d{1,4})\s*g?\s*(?:of\s*)?protein\b|protein\s*(?:to|:|=|of)?\s*(\d{1,4})\s*g?\b/);
  const carbs = num(/(\d{1,4})\s*g?\s*(?:of\s*)?carb(?:s|ohydrates?)?\b|carb(?:s|ohydrates?)?\s*(?:to|:|=|of)?\s*(\d{1,4})\s*g?\b/);
  const fat = num(/(\d{1,4})\s*g?\s*(?:of\s*)?fats?\b|fats?\s*(?:to|:|=|of)?\s*(\d{1,4})\s*g?\b/);
  const fiber = num(/(\d{1,3})\s*g?\s*(?:of\s*)?fib(?:er|re)\b|fib(?:er|re)\s*(?:to|:|=|of)?\s*(\d{1,3})\s*g?\b/);
  const absolute: Array<[NutritionField, number | undefined]> = [
    ['energy_kcal', kcal], ['protein_g', protein], ['carbohydrate_g', carbs], ['fat_g', fat], ['fiber_g', fiber],
  ];
  for (const [field, v] of absolute) {
    if (v !== undefined && nutrition[field] === undefined && nutritionDelta[field] === undefined) nutrition[field] = v;
  }

  const tw = rem.match(/(?:goal|target)\s*(?:body\s*)?weight\s*(?:goal|target)?\s*(?:of|to|:|=|is|at)?\s*(\d{2,3}(?:\.\d+)?)\s*(kg|kgs|kilos?|lb|lbs|pounds?)?/)
    ?? rem.match(/\bweight\s*(?:goal|target)\s*(?:of|to|:|=|is|at)?\s*(\d{2,3}(?:\.\d+)?)\s*(kg|kgs|kilos?|lb|lbs|pounds?)?/);
  const twUnit: 'kg' | 'lb' = tw?.[2] ? (/^(lb|pound)/.test(tw[2]) ? 'lb' : 'kg') : (opts.weightUnit ?? 'kg');
  const freq = rem.match(/(\d{1,2})\s*(?:x|times|sessions|workouts|days)\s*(?:a|per|\/|each|every)\s*week/);
  const out: ParsedGoal = {
    nutrition: Object.keys(nutrition).length ? nutrition : null,
    nutritionDelta: Object.keys(nutritionDelta).length ? nutritionDelta : null,
    targetWeight: tw ? { value: Number(tw[1]), unit: twUnit } : null,
    sessionsPerWeek: freq ? Number(freq[1]) : null,
    waterTargetMl,
    restTimerS,
    propose: PROPOSE_RE.test(t),
  };
  return out.nutrition || out.nutritionDelta || out.targetWeight || out.sessionsPerWeek !== null || out.waterTargetMl !== null || out.restTimerS !== null ? out : null;
}

export type WorkoutControl =
  | { action: 'start'; next: boolean; name: string | null }
  | { action: 'finish' | 'abandon' }
  /** Program schedule controls (same service path as the web Skip / Defer actions and MCP `training_program_manage`). */
  | { action: 'skip' }
  | { action: 'defer'; days: number };

const DEFER_WORDS: Readonly<Record<string, number>> = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7 };

export function parseWorkoutControl(text: string): WorkoutControl | null {
  const t = text.toLowerCase().trim().replace(/[.!]$/, '');
  const target = String.raw`(?:my\s+|the\s+|today'?s\s+|next\s+|planned\s+)*(?:workout|session|training|lift(?:ing)?\s+day|gym\s+day)`;
  if (new RegExp(`^skip\\s+${target}(?:\\s+today)?$`).test(t)) return { action: 'skip' };
  const defer = new RegExp(`^(?:defer|postpone|delay|push(?:\\s+back)?|move)\\s+${target}(?:\\s+(?:back|out))?\\s+(?:by\\s+)?(\\d{1,2}|a|an|one|two|three|four|five|six|seven)\\s+days?$`).exec(t)
    ?? new RegExp(`^(?:defer|postpone|delay|push(?:\\s+back)?|move)\\s+${target}(?:\\s+(?:back|out))?\\s+(?:to|until|till)\\s+tomorrow$`).exec(t);
  if (defer) {
    const raw = defer[1];
    const days = raw === undefined ? 1 : /^\d+$/.test(raw) ? Number(raw) : DEFER_WORDS[raw] ?? 0;
    return days >= 1 && days <= 30 ? { action: 'defer', days } : null;
  }
  if (/^(?:abandon|cancel|discard|scrap)\b.*\b(?:workout|session|training)\b/.test(t)) return { action: 'abandon' };
  if (
    /^(?:finish(?:ed)?|end(?:ed)?|complete(?:d)?|done|wrap(?:ped)? up|stop)\b(?:\s+(?:with\s+)?(?:the\s+|my\s+)?(?:workout|session|training|lifting|lift|gym))?$/.test(t) ||
    /^(?:workout|session|training)\s+(?:done|finished|complete|over)$/.test(t)
  ) {
    return /^(?:done|stop)$/.test(t) ? null : { action: 'finish' };
  }
  const s = t.match(/^(?:start|begin|starting|beginning|let'?s start)\s+(?:a\s+|an\s+|my\s+|the\s+|today'?s\s+)?(.*)$/);
  if (!s) return null;
  const rest = s[1]!.trim();
  if (!/\b(workout|session|training|lift(?:ing)?|day|next|push|pull|legs?|upper|lower|full body|chest|back|arms?|shoulders?)\b/.test(rest) && rest !== '') return null;
  const name = rest
    .replace(/\b(?:the|my|a|an|next|planned|today'?s|workout|session|training|lifting|lift)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return { action: 'start', next: /\b(next|planned)\b/.test(rest) || name === '', name: name || null };
}

export function parseCopy(text: string): { slots: MealSlot[] | null } | null {
  const t = text.toLowerCase();
  if (!/^(?:copy|repeat|duplicate|same|log same|re-?log)\b/.test(t) || !/\byesterday(?:'s)?\b/.test(t)) return null;
  const slots = [...t.matchAll(/\b(breakfast|lunch|dinner|supper|snacks?|pre[- ]?workout|post[- ]?workout)\b/g)]
    .map((m) => slotOf(m[1]!.replace(/s$/, '')))
    .filter((s): s is MealSlot => s !== null);
  return { slots: slots.length ? [...new Set(slots)] : null };
}

const REVISION_RE = /^(?:actually|correction|change|make|swap|update|fix|remove|delete the|oops)\b/;
const GOAL_EDIT_RE = /^(?:change|update|make|adjust)\b.*(?:\b(?:goal|goals|target|targets|timer)\b|\b(?:calories|calorie|kcal|protein|carbs?|fats?|fib(?:er|re))\s+(?:goal\s+|target\s+)?(?:by|to)\b)/;

// ─────────────────────────────────────────── clause splitting

export type ClauseDomain = 'revision' | 'copy' | 'workout_control' | 'goal' | 'body' | 'hydration' | 'cardio' | 'sets' | 'meal';

export interface Clause {
  domain: ClauseDomain;
  text: string;
}

function classify(piece: string, prev: ClauseDomain | null, unit: 'kg' | 'lb'): ClauseDomain {
  const t = piece.toLowerCase().trim();
  // "change my calorie goal to 2200" / "update protein to 190" are goal edits, not meal revisions.
  if (REVISION_RE.test(t) && !(GOAL_EDIT_RE.test(t) && parseGoal(t))) return 'revision';
  if (parseCopy(t)) return 'copy';
  if (parseWorkoutControl(t)) return 'workout_control';
  if (prev === 'goal' && /^(?:\d{1,5}\s*(?:g|kcal|cal|calories)?\s*(?:of\s*)?(?:protein|carbs?|carbohydrates?|fats?|fib(?:er|re)|kcal|cal|calories)\b|(?:protein|carbs?|fats?|fib(?:er|re))\s*\d)/.test(t)) return 'goal';
  if (parseGoal(t)) return 'goal';
  if (parseBody(t, unit)) return 'body';
  if (parseHydration(t)) return 'hydration';
  if (prev === 'hydration' && /^(?:\+\s*)?(?:with\s+)?(?:electrolytes?|lmnt|salt)\b/.test(t)) return 'hydration';
  if (prev === 'cardio' && /\b(avg|average|max|hr|heart|bpm|zone|rpe|pace|elev)/.test(t) && !parseCardio(t)) return 'cardio';
  if (parseCardio(t)) return 'cardio';
  if (parseSetLine(t, unit)) return 'sets';
  return 'meal';
}

/** Splits on `;` / newlines, then on `,` / `and` / `then` when neighbouring pieces belong to different domains. */
export function splitClauses(text: string, unit: 'kg' | 'lb'): Clause[] {
  const out: Clause[] = [];
  for (const segment of text.split(/\s*(?:;|\n)+\s*/).map((s) => s.trim()).filter(Boolean)) {
    const pieces = segment.split(/\s*,\s*|\s+(?:and|then|also|plus)\s+/i).map((s) => s.trim()).filter(Boolean);
    const groups: Clause[] = [];
    for (const piece of pieces) {
      const prev = groups[groups.length - 1] ?? null;
      const domain = classify(piece, prev?.domain ?? null, unit);
      const mergeable = domain === 'meal' || domain === 'sets' || domain === 'goal' || domain === 'cardio' || domain === 'hydration';
      if (prev && prev.domain === domain && mergeable) prev.text = `${prev.text}, ${piece}`;
      else groups.push({ domain, text: piece });
    }
    // A meal segment is re-joined with its original separators so "lunch 200g chicken and 150g rice" stays one meal.
    if (groups.length === 1 && groups[0]!.domain === 'meal') groups[0]!.text = segment;
    out.push(...groups);
  }
  return out;
}

// ─────────────────────────────────────────── execution

interface ClauseOutcome {
  receipt: CoachReceipt;
  card?: CoachCard;
  pending?: CommandResponse['pending_confirmation'];
  pendings?: NonNullable<CommandResponse['pending_confirmation']>[];
  clarification?: CommandResponse['clarification'];
  staged?: StagedItem[];
  stagedAction?: StagedAction;
  toolCall?: CommandResultDto['tool_calls'][number];
  toolCalls?: CommandResultDto['tool_calls'][number][];
  proposals?: ProposalCard[];
  warnings?: Warning[];
}

/** How a clause should treat changes that normally need review (goals, water target, rest timer). */
interface ClauseFlags {
  /** Coach Studio / Drawer chat, or a message prefaced with propose / suggest / recommend: review before applying. */
  review: boolean;
  fluidUnit: 'ml' | 'fl oz';
}

function call(tool: ToolName, status: CommandResultDto['tool_calls'][number]['status'], tier: 0 | 1 | 2 | 3, summary: string, id: string | null = null): CommandResultDto['tool_calls'][number] {
  return { tool_invocation_id: id, tool_name: tool, status, risk_tier: tier, summary, error_code: null };
}

function receipt(index: number, c: Clause, status: CoachReceipt['status'], summary: string, undo: CoachUndoRef[] = [], extra: Partial<CoachReceipt> = {}): CoachReceipt {
  return { index, domain: c.domain, clause: c.text, status, summary, undo, ...extra };
}

const QUESTION_TDEE = /\b(tdee|maintenance|burn(?:ing)? per day|expenditure)\b/;
const QUESTION_GAP = /\b(macros?(?:\s+(?:left|remaining))?|remaining (?:macros|calories|kcal|protein|carbs|fat)|left today|what should i eat|how much (?:protein|carbs?|fat|calories|kcal)\b.*\b(?:left|remaining|to go))\b/;
const QUESTION_NEXT = /\b(next workout|next session|what(?:'s| is) next|train(?:ing)? today|what should i (?:train|lift|do today))\b/;

const QUESTION_PROGRAMS = /^(?:(?:show(?: me)?|list|what are|what(?:'s| is))\s+)?(?:(?:the |my |available |starter |workout |training )*(?:programs?|routines?)|my split)[?.!]*$/;
const QUESTION_TIDE_PROGRESS = /\b(quests?|levels?|xp|streaks?|(?:tide )?rings?)\b/;
const QUESTION_TIDE_WARDROBE = /\b(customi[sz]e tide|costumes?|wardrobe|unlocks?|medals?|troph(?:y|ies)|outfits?)\b/;
const QUESTION_WEEKLY_VOLUME = /\b(weekly sets|sets this week|muscle volume|muscles hit|body ?part volume)\b/i;

export function isNonConsumptionStatement(text: string): boolean {
  return /\b(?:i might (?:have|eat|drink)|maybe i(?:'ll| will) (?:have|eat|drink)|i(?:(?:'m| am) planning| plan) to (?:have|eat|drink)|thinking about (?:having|eating|drinking)|(?<!what )should i (?:have|eat|drink)|what if i (?:have|eat|drink)|later i(?:'ll| will)|i(?:'ll| will) (?:have|eat|drink))\b/i
    .test(text.replace(/[‘’]/g, "'").replace(/\s+/g, ' '));
}

export async function runOffline(deps: CommandDeps, ctx: ActorContext, input: CommandInput, coachMode: CoachMode, opts: { onlyDomains?: readonly ClauseDomain[] } = {}): Promise<CommandResponse> {
  const res = baseResult('offline_grammar', coachMode, 'offline');
  const text = (input.clarification_choice ? `${input.text} ${input.clarification_choice}` : input.text).trim();
  const lower = text.toLowerCase();
  const now = deps.now();
  const userCtx: ActorContext = { ...ctx, actor: 'user', channel: 'manual' };
  const say = (message: string, card?: CoachCard) => {
    res.message = message;
    res.reply = message;
    if (card) res.coach_cards = [...(res.coach_cards ?? []), card];
    return res;
  };

  if (isNonConsumptionStatement(text)) return say('That sounds planned or hypothetical. Nothing was logged.');

  return deps.db.withUserTransaction(ctx.userId, async (tx) => {
    const profile = await getProfileInfo(tx);
    const bwUnit: 'kg' | 'lb' = profile.bodyWeightUnit === 'lb' ? 'lb' : 'kg';

    if (!opts.onlyDomains && QUESTION_WEEKLY_VOLUME.test(text)) return say(...(await weeklyVolume(tx, now)));

    // Grounded answers (no numbers in the question → not a log).
    if (!opts.onlyDomains && !/\d/.test(lower)) {
      if (QUESTION_TIDE_WARDROBE.test(lower)) return say(...(await tideWardrobe(tx, profile, now)));
      if (QUESTION_TIDE_PROGRESS.test(lower)) return say(...(await tideProgress(tx, profile, now)));
      if (QUESTION_TDEE.test(lower)) return say(...(await explainTdee(tx, profile, now)));
      if (QUESTION_GAP.test(lower)) return say(...(await macroGap(tx, profile, now)));
      if (QUESTION_NEXT.test(lower)) return say(...(await nextWorkout(tx, profile, now)));
      if (QUESTION_PROGRAMS.test(lower)) return say(await programRoutines(tx, lower));
    }

    const fluidPref = await getPreferenceValue<string>(tx, 'units', 'fluid_unit');
    const flags: ClauseFlags = {
      review: input.channel === 'chat' || /^\s*(?:(?:can|could)\s+you\s+|please\s+)?(?:propose|suggest|recommend)\b/i.test(text),
      fluidUnit: fluidPref === 'fl oz' || fluidPref === 'ml' ? fluidPref : profile.unitSystem === 'imperial' ? 'fl oz' : 'ml',
    };
    let clauses = splitClauses(text, bwUnit);
    if (opts.onlyDomains) clauses = clauses.filter((c) => opts.onlyDomains!.includes(c.domain));
    if (!clauses.length) return say('Nothing to log.');

    const receipts: CoachReceipt[] = [];
    const staged: StagedItem[] = [];
    const stagedActions: StagedAction[] = [];
    const allPendings: NonNullable<CommandResponse['pending_confirmation']>[] = [];
    for (const [i, clause] of clauses.entries()) {
      await tx.query('SAVEPOINT coach_clause');
      let out: ClauseOutcome;
      try {
        out = await runClause(deps, tx, userCtx, profile, now, clause, i, input.bulk_stage_only, staged.length, flags);
        await tx.query('RELEASE SAVEPOINT coach_clause');
      } catch (err) {
        await tx.query('ROLLBACK TO SAVEPOINT coach_clause');
        const e = toAppError(err);
        out = { receipt: receipt(i, clause, 'failed', `${clause.text}: ${e.message}`, [], { error_code: e.code }) };
      }
      receipts.push(out.receipt);
      if (out.card) res.coach_cards = [...(res.coach_cards ?? []), out.card];
      if (out.staged) staged.push(...out.staged);
      if (out.stagedAction) stagedActions.push(out.stagedAction);
      if (out.toolCall) res.tool_calls.push(out.toolCall);
      if (out.toolCalls) res.tool_calls.push(...out.toolCalls);
      if (out.proposals) res.proposals.push(...out.proposals);
      if (out.warnings) res.warnings.push(...out.warnings);
      const clausePendings = out.pendings ?? (out.pending ? [out.pending] : []);
      if (clausePendings.length) allPendings.push(...clausePendings);
      if (out.clarification && !res.clarification) res.clarification = out.clarification;
    }
    if (allPendings.length) {
      res.pending_confirmation = allPendings[0]!;
      res.pending_confirmations = allPendings;
    }

    // A lone unrecognised clause → help instead of a "food not found" question.
    const only = receipts[0];
    if (receipts.length === 1 && only && only.domain === 'meal' && only.status === 'needs_clarification' && only.data?.no_quantities === true && !input.bulk_stage_only) {
      res.clarification = null;
      res.coach_cards = [];
      return say(HELP_TEXT, HELP_CARD);
    }

    res.receipts = receipts;
    if (staged.length) res.staged_items = staged;
    if (stagedActions.length) res.staged_actions = stagedActions;
    const undos = receipts.flatMap((r) => r.undo);
    const contractUndos = undos.filter((u): u is UndoRef => u.tool !== 'hydration_remove' && u.tool !== 'daily_metric_restore' && u.tool !== 'preference_restore');
    if (undos.length === 1 && contractUndos.length === 1) res.undo = contractUndos[0]!;
    res.undo_all = undos;
    if (res.pending_confirmation) res.status = 'awaiting_confirmation';
    else if (res.clarification) res.status = 'awaiting_clarification';
    else if (receipts.every((r) => r.status === 'failed')) res.status = 'failed';
    const done = receipts.filter((r) => r.status === 'committed').map((r) => r.summary);
    const stagedS = receipts.filter((r) => r.status === 'staged').map((r) => r.summary);
    const failed = receipts.filter((r) => r.status === 'failed').map((r) => r.summary);
    const proposed = res.proposals.map((p) => p.summary ?? p.title ?? p.kind);
    const parts = [
      done.length ? `Logged ${done.join(' · ')}.` : '',
      stagedS.length ? `Staged (not saved): ${stagedS.join(' · ')}.` : '',
      proposed.length ? `Proposed ${proposed.join(' · ')}. Approve or decline below; nothing changes until you do.` : '',
      allPendings.length === 1
        ? 'One change needs your confirmation.'
        : allPendings.length > 1
          ? `${allPendings.length} changes need your confirmation.`
          : '',
      res.clarification ? res.clarification.question : '',
      failed.length ? `Couldn't log: ${failed.join(' · ')}.` : '',
    ].filter(Boolean);
    return say(parts.join(' ') || 'Done.');
  });
}

const HELP_TEXT =
  'I can log meals ("150g cooked rice, 2 eggs"), water ("500ml water"), lifts ("bench 4x8 @ 85kg"), cardio ("ran 5km in 24:30"), body metrics ("weight 77.8kg", "waist 81.5cm", "sleep 7.5h", "9200 steps"), goals ("set 2350 kcal and 180g protein"), or answer "macros left", "explain my TDEE", "next workout". Separate several with ";".';
const HELP_CARD: CoachCard = {
  kind: 'help',
  title: 'Try one of these',
  lines: [
    '77.8kg this morning; bench 4x8 @ 85kg; lunch 200g cooked chicken and 150g rice; 500ml water',
    'pull-ups 3x8 BW+10kg, dips 3x10 assisted 20kg',
    'ran 5km in 24:30 avg hr 156',
    'copy yesterday lunch',
    'actually make the rice 180g cooked',
  ],
};

async function runClause(
  deps: CommandDeps,
  tx: UserTx,
  ctx: ActorContext,
  profile: ProfileInfo,
  now: Date,
  c: Clause,
  index: number,
  stageOnly: boolean,
  stagedOffset: number,
  flags: ClauseFlags = { review: false, fluidUnit: 'ml' },
): Promise<ClauseOutcome> {
  const bwUnit: 'kg' | 'lb' = profile.bodyWeightUnit === 'lb' ? 'lb' : 'kg';
  const stage = (summary: string, payload: Record<string, unknown>): ClauseOutcome => ({
    receipt: receipt(index, c, 'staged', summary),
    stagedAction: { index, domain: c.domain, clause: c.text, summary, payload },
  });

  switch (c.domain) {
    case 'body': {
      const b = parseBody(c.text, bwUnit)!;
      if (stageOnly) return stage(b.label, b.kind === 'measurement' ? { measurement: b.input } : { metric: b.metric, value: b.value });
      if (b.kind === 'daily') {
        const r = await logDailyMetric(tx, ctx, now, { metric: b.metric, value: b.value });
        return {
          receipt: receipt(index, c, 'committed', b.label, [r.undo], { data: { date: r.day.date, [b.metric]: b.value, previous: r.previous } }),
          card: { kind: 'weight', title: b.metric === 'sleep_h' ? 'Sleep logged' : 'Steps logged', lines: [`${b.label} on ${r.day.date}`, r.previous !== null ? `Replaced ${r.previous}` : 'First entry today'] },
        };
      }
      const r = await logMeasurement(tx, ctx, now, b.input);
      const lines = [`${b.label} on ${r.local_date}`];
      if (r.plausibility === 'unusual_jump') lines.push('More than 2.5% from your trend: logged and flagged for review.');
      return {
        receipt: receipt(index, c, 'committed', b.label, [r.undo], { data: { measurement_id: r.measurement_id, plausibility: r.plausibility } }),
        card: { kind: 'weight', title: b.input.metric === 'body_weight' ? 'Weigh-in logged' : 'Measurement logged', lines, data: { measurement_id: r.measurement_id } },
        toolCall: call('body_metrics_log', 'committed', 1, b.label),
      };
    }
    case 'hydration': {
      const h = parseHydration(c.text);
      if (!h) {
        return {
          receipt: receipt(index, c, 'needs_clarification', 'How much did you drink?'),
          clarification: { question: 'How much did you drink?', options: ['250 ml', '500 ml', '750 ml', '1 l'], item_index: null },
        };
      }
      const label = `${h.water_ml} ml ${h.electrolyte ? 'water + electrolytes' : 'water'}`;
      if (stageOnly) return stage(label, { logged_date: todayFor(profile, now), amount_ml: h.water_ml, kind: h.electrolyte ? 'electrolyte' : 'water' });
      const day = await logHydration(tx, ctx, now, { water_ml: h.water_ml, ...(h.electrolyte ? { note: 'electrolyte' } : {}) });
      const entry = day.entries[day.entries.length - 1];
      const undo: AppUndoRef[] = entry ? [{ tool: 'hydration_remove', args: { date: day.date, at: entry.at, id: entry.id }, expires_at: new Date(now.getTime() + 24 * 3600_000).toISOString() }] : [];
      return {
        receipt: receipt(index, c, 'committed', label, undo, { data: { date: day.date, total_ml: day.water_ml, target_ml: day.target_ml } }),
        card: { kind: 'meal', title: 'Hydration logged', lines: [label, `Today: ${Math.round(day.water_ml)} / ${Math.round(day.target_ml)} ml`] },
      };
    }
    case 'cardio': {
      const p = parseCardio(c.text);
      if (!p || p.durationS === null) {
        return {
          receipt: receipt(index, c, 'needs_clarification', 'How long did it take?'),
          clarification: { question: 'How long did it take? (e.g. "in 24:30" or "30 min")', options: ['20 min', '30 min', '45 min', '60 min'], item_index: null },
        };
      }
      const input: CardioInput = {
        activity_type: p.type,
        duration_s: p.durationS,
        distance: p.distance,
        avg_heart_rate: p.avgHr,
        max_heart_rate: p.maxHr !== null && (p.avgHr === null || p.maxHr >= p.avgHr) ? p.maxHr : null,
        ...(p.zone !== null ? { notes: `zone ${p.zone}` } : {}),
      };
      const label = `${p.type.replace('_', ' ')}${p.distance ? ` ${p.distance.value} ${p.distance.unit}` : ''} ${Math.round(p.durationS / 60)} min`;
      if (stageOnly) return stage(label, { cardio: input });
      const r = await logCardio(tx, ctx, now, input);
      const a = r.activity;
      const pace = a.avg_pace_s_per_km ? `${Math.floor(a.avg_pace_s_per_km / 60)}:${String(Math.round(a.avg_pace_s_per_km % 60)).padStart(2, '0')} /km` : null;
      return {
        receipt: receipt(index, c, 'committed', `${label}${pace ? ` (${pace})` : ''}`, [r.undo], { data: { cardio_activity_id: a.id, avg_pace_s_per_km: a.avg_pace_s_per_km } }),
        card: {
          kind: 'cardio',
          title: 'Cardio logged',
          lines: [
            pace ? `Pace ${pace}` : 'No distance: pace not computed',
            a.avg_heart_rate ? `Avg HR ${a.avg_heart_rate} bpm` : 'No heart-rate data',
            p.zone !== null ? `Zone ${p.zone} (as reported)` : '',
            a.energy_kcal_estimate !== null ? `≈${Math.round(a.energy_kcal_estimate)} kcal (estimate)` : 'Energy unknown',
          ].filter(Boolean),
          data: { cardio_activity_id: a.id, avg_pace_s_per_km: a.avg_pace_s_per_km },
        },
        toolCall: call('cardio_log', 'committed', 1, label),
      };
    }
    case 'sets': {
      const lines = parseWorkoutLines(c.text, profile.loadUnit);
      if (!lines) throw new AppError('VALIDATION_FAILED', 'Could not read the set notation (try "bench 4x8 @ 85kg")', 422);
      const label = lines.map(setLabel).join(', ');
      if (stageOnly) return stage(label, { sets: lines });
      return offlineSets(tx, ctx, now, c, index, lines);
    }
    case 'workout_control': {
      const w = parseWorkoutControl(c.text)!;
      if (stageOnly) {
        return stage(w.action === 'start' ? `start ${w.name ?? 'next workout'}` : w.action === 'defer' ? `defer workout ${w.days} day(s)` : `${w.action} workout`, { ...w });
      }
      if (w.action === 'start') return offlineStart(tx, ctx, profile, now, c, index, w);
      if (w.action === 'skip' || w.action === 'defer') return offlineScheduleControl(tx, ctx, now, c, index, w);
      const open = await tx.query<{ id: string; title: string | null }>(`SELECT id, title FROM workout_sessions WHERE user_id = $1 AND status = 'in_progress' ORDER BY started_at DESC LIMIT 1`, [tx.userId]);
      const s = open.rows[0];
      if (!s) throw new AppError('SESSION_NOT_OPEN', 'No workout in progress', 409);
      const r = await finishWorkout(tx, ctx, now, s.id, { action: w.action });
      const sum = r.session.summary;
      const label = `${w.action === 'finish' ? 'finished' : 'abandoned'} ${s.title ?? 'workout'}`;
      return {
        receipt: receipt(index, c, 'committed', label, r.undo ? [r.undo] : [], { data: { session_id: s.id, advanced: r.advanced, next_planned: r.next_planned } }),
        card: {
          kind: 'workout',
          title: w.action === 'finish' ? 'Workout finished' : 'Workout abandoned',
          lines: [`${sum.set_count} sets · ${round(sum.volume_kg, 0)} kg volume · ${sum.pr_count} PR(s)`, r.next_planned ? `Next: ${r.next_planned.day_name}` : ''].filter(Boolean),
        },
        toolCall: call('workout_finish', 'committed', 1, label),
      };
    }
    case 'goal':
      return offlineGoal(deps, tx, ctx, profile, now, c, index, stageOnly, flags);
    case 'copy': {
      const cp = parseCopy(c.text)!;
      const today = todayFor(profile, now);
      const input = { mode: 'copy_day' as const, from_date: addDays(today, -1), to_date: today, dry_run: stageOnly, ...(cp.slots ? { meal_slots: cp.slots } : {}) };
      const r = await bulkMeals(tx, ctx, now, input);
      const what = cp.slots ? `yesterday's ${cp.slots.join(' + ')}` : "yesterday's meals";
      if (!r.entries.length) return { receipt: receipt(index, c, 'failed', `${what}: nothing logged yesterday`, [], { error_code: 'NOT_FOUND' }) };
      const label = `${what} → today (${r.entries.length} meal${r.entries.length === 1 ? '' : 's'}, ${fmtKcal(r.totals.energy_kcal)})`;
      if (stageOnly) return stage(label, { bulk: input });
      return {
        receipt: receipt(index, c, 'committed', label, r.undo, { data: { meal_entry_ids: r.entries.map((e) => e.id) } }),
        card: { kind: 'meal', title: 'Copied meals', lines: r.entries.map((e) => `${e.meal_slot}: ${fmtKcal(e.totals.energy_kcal)}`) },
        toolCall: call('meals_commit_log', 'committed', 1, label),
        warnings: r.warnings,
      };
    }
    case 'revision': {
      if (stageOnly) return stage(`revision: ${c.text}`, { text: c.text });
      const r = await offlineRevision(tx, ctx, now, c.text.toLowerCase());
      if (!r) throw new AppError('NOT_FOUND', 'No recent meal item matches that correction', 404);
      return {
        receipt: receipt(index, c, r.status === 'awaiting_confirmation' ? 'needs_confirmation' : 'needs_clarification', r.message, [], {
          ...(r.pending ? { data: { tool_invocation_id: r.pending.tool_invocation_id } } : {}),
        }),
        ...(r.card ? { card: r.card } : {}),
        pending: r.pending,
        ...(r.call ? { toolCall: r.call } : {}),
        ...(r.status === 'awaiting_clarification' ? { clarification: { question: r.message, options: [], item_index: null } } : {}),
      };
    }
    case 'meal':
      return offlineMeal(tx, ctx, profile, now, c, index, stageOnly, stagedOffset);
  }
}

function setLabel(l: ParsedSetLine): string {
  const load =
    l.loadMode === 'weighted_bodyweight'
      ? ` BW+${l.load}${l.unit}`
      : l.loadMode === 'assisted_bodyweight'
        ? ` assisted ${l.load}${l.unit}`
        : l.loadMode === 'bodyweight_only'
          ? ' BW'
          : l.load !== null
            ? ` @ ${l.load}${l.unit}`
            : '';
  return `${l.exercise} ${l.sets}×${l.reps}${load}`;
}

const NUTRITION_FIELDS: ReadonlyArray<[NutritionField, string, string]> = [
  ['energy_kcal', 'kcal', ''],
  ['protein_g', 'g', ' protein'],
  ['carbohydrate_g', 'g', ' carbs'],
  ['fat_g', 'g', ' fat'],
  ['fiber_g', 'g', ' fiber'],
];

function goalLabel(g: ParsedGoal, resolved?: Partial<Record<NutritionField, number>> | null): string {
  const parts: string[] = [];
  for (const [field, unit, word] of NUTRITION_FIELDS) {
    const abs = resolved?.[field] ?? g.nutrition?.[field];
    const delta = g.nutritionDelta?.[field];
    if (delta !== undefined) parts.push(`${word.trim() || 'calories'} ${delta > 0 ? '+' : '−'}${Math.abs(delta)} ${unit}${abs !== undefined ? ` (→ ${abs} ${unit})` : ''}`);
    else if (g.nutrition?.[field] !== undefined) parts.push(`${g.nutrition[field]} ${unit}${word}`);
  }
  if (g.targetWeight) parts.push(`target weight ${g.targetWeight.value} ${g.targetWeight.unit}`);
  if (g.sessionsPerWeek !== null) parts.push(`${g.sessionsPerWeek} sessions/week`);
  if (g.waterTargetMl !== null) parts.push(`water target ${g.waterTargetMl} ml`);
  if (g.restTimerS !== null) parts.push(`rest timer ${g.restTimerS} s`);
  return parts.join(', ');
}

/**
 * Goal / target clause. Nutrition changes keep the active goal's other fields; relative changes ("drop calories by
 * 200") resolve against the active goal and must stay above the 800 kcal floor. In chat (or "propose …") goals become
 * real proposals with inline Approve / Decline cards and the water target / rest timer become Tier-2 confirmations.
 * The quick-command bar (the owner typing a direct command) applies them immediately with an undo ref.
 */
async function offlineGoal(
  deps: CommandDeps,
  tx: UserTx,
  ctx: ActorContext,
  profile: ProfileInfo,
  now: Date,
  c: Clause,
  index: number,
  stageOnly: boolean,
  flags: ClauseFlags,
): Promise<ClauseOutcome> {
  const bwUnit: 'kg' | 'lb' = profile.bodyWeightUnit === 'lb' ? 'lb' : 'kg';
  const g = parseGoal(c.text, { weightUnit: bwUnit, fluidUnit: flags.fluidUnit });
  if (!g) throw new AppError('VALIDATION_FAILED', 'Could not read the goal (try "set 2350 kcal and 180g protein")', 422);
  const review = flags.review || g.propose;
  // Same "current" as the proposal comparison: the active goal row, including one approved to start tomorrow.
  const active = (await getGoalOverview(tx, deps.config, now)).active;
  const currentNutrition = active.find((x) => x.kind === 'nutrition_targets') ?? null;

  let nutrition: Partial<Record<NutritionField, number>> | null = null;
  if (g.nutrition || g.nutritionDelta) {
    nutrition = { ...(g.nutrition ?? {}) };
    for (const [field, delta] of Object.entries(g.nutritionDelta ?? {}) as [NutritionField, number][]) {
      const current = currentNutrition?.[field];
      if (typeof current !== 'number') {
        throw new AppError('VALIDATION_FAILED', `No active ${field === 'energy_kcal' ? 'calorie' : field.replace(/_g$/, '').replace('carbohydrate', 'carb')} target to adjust; set one first (e.g. "set 2200 kcal")`, 422);
      }
      const next = round(current + delta, 0);
      if (next < 0) throw Errors.validation(`That would take ${field.replace(/_/g, ' ')} below zero`, field);
      nutrition[field] = next;
    }
    // Hard floor everywhere, including relative reductions: checked before anything is written or proposed.
    assertEnergyFloor(nutrition.energy_kcal);
  }

  const inputs: GoalCreateInput[] = [];
  if (nutrition) {
    // Keep the fields the athlete did not mention ("bump protein to 190g" keeps calories, carbs and fat).
    const carry: Partial<Record<NutritionField, number>> = {};
    for (const [field] of NUTRITION_FIELDS) {
      const v = currentNutrition?.[field];
      if (nutrition[field] === undefined && typeof v === 'number') carry[field] = v;
    }
    inputs.push({ kind: 'nutrition_targets', mode: 'activate', ...carry, ...nutrition });
  }
  if (g.targetWeight) inputs.push({ kind: 'body_weight', mode: 'activate', target_weight_kg: g.targetWeight.unit === 'lb' ? round(g.targetWeight.value * 0.45359237, 2) : g.targetWeight.value });
  if (g.sessionsPerWeek !== null) inputs.push({ kind: 'training_frequency', mode: 'activate', sessions_per_week: g.sessionsPerWeek });
  const prefs: Array<[string, number]> = [];
  if (g.waterTargetMl !== null) prefs.push(['hydration.target_ml', g.waterTargetMl]);
  if (g.restTimerS !== null) prefs.push(['training.rest_timer_default_s', g.restTimerS]);

  const label = goalLabel(g, nutrition);
  if (stageOnly) {
    const payload = { goals: inputs, ...(prefs.length ? { preferences: Object.fromEntries(prefs) } : {}), ...(review ? { review: true } : {}) };
    return { receipt: receipt(index, c, 'staged', label), stagedAction: { index, domain: c.domain, clause: c.text, summary: label, payload } };
  }

  const notes: string[] = [];
  const goalIds: string[] = [];
  const proposals: ProposalCard[] = [];
  const toolCalls: CommandResultDto['tool_calls'][number][] = [];
  const undo: CoachUndoRef[] = [];
  const pendings: NonNullable<ClauseOutcome['pending']>[] = [];
  const rationale = `Requested in the coach: "${c.text.slice(0, 200)}"`;

  for (const gi of inputs) {
    if (!review) {
      const r = await createGoal(tx, ctx, deps.config, now, gi);
      goalIds.push(r.goal.id);
      notes.push(...r.safety_notes);
      continue;
    }
    const { kind, mode: _mode, ...changes } = gi;
    const invocationId = await insertInvocation(tx, ctx, {
      toolName: 'goals_propose_update', riskTier: 3, status: 'proposal_created',
      input: { kind, changes, rationale }, scopesUsed: ['goals:write'],
    });
    const r = await createGoal(tx, ctx, deps.config, now, { ...gi, mode: 'propose', rationale }, { toolInvocationId: invocationId });
    const data = { status: 'proposal_created', proposal_id: r.goal.id, approve_url: r.approve_url ?? '', comparison: r.comparison ?? undefined, safety_notes: r.safety_notes };
    await setInvocationStatus(tx, invocationId, 'proposal_created', { output: data, affected: [{ type: 'goal', id: r.goal.id }] });
    goalIds.push(r.goal.id);
    notes.push(...r.safety_notes);
    const card = proposalCard('goals_propose_update', { kind, changes }, data, invocationId);
    if (card) proposals.push(card);
    toolCalls.push(call('goals_propose_update', 'proposal_created', 3, card?.summary ?? `proposed ${kind.replace(/_/g, ' ')} goal`, invocationId));
  }

  const committedPrefs: Record<string, unknown> = {};
  for (const [key, value] of prefs) {
    if (review) {
      const p = await stagePreferenceConfirmation(tx, ctx, now, key, value);
      pendings.push({ tool_invocation_id: p.tool_invocation_id, tool_name: 'preferences_manage', risk_tier: 2, expires_at: p.expires_at, preview: p.preview });
      toolCalls.push(call('preferences_manage', 'awaiting_confirmation', 2, `${String(p.preview.label ?? key)} → ${value} ${String(p.preview.unit ?? '')}`.trim(), p.tool_invocation_id));
    } else {
      const r = await applyPreferenceChange(tx, ctx, now, key, value);
      committedPrefs[key] = { before: r.before, after: r.after };
      if (r.undo) undo.push(r.undo as CoachUndoRef);
      toolCalls.push(call('preferences_manage', 'committed', 2, `${String(r.label ?? key)} → ${value} ${String(r.unit ?? '')}`.trim()));
    }
  }

  if (!review) {
    if (goalIds.length) toolCalls.unshift(call('goals_propose_update', 'committed', 3, `goal ${label}`));
    return {
      receipt: receipt(index, c, 'committed', `goal ${label}`, undo, { data: { goal_ids: goalIds, safety_notes: notes, ...(prefs.length ? { preferences: committedPrefs } : {}) } }),
      card: { kind: 'macro_gap', title: 'Targets updated', lines: [label, ...notes] },
      toolCalls,
    };
  }
  const summary = [...proposals.map((p) => p.summary ?? p.title ?? ''), ...pendings.map((p) => `${String(p.preview.label)}: ${String(p.preview.before ?? '—')} → ${String(p.preview.after)} ${String(p.preview.unit ?? '')}`.trim())]
    .filter(Boolean).join(' · ') || label;
  return {
    receipt: receipt(index, c, 'needs_confirmation', summary, [], {
      data: {
        goal_ids: goalIds, safety_notes: notes,
        ...(proposals.length ? { proposal_ids: proposals.map((p) => p.id) } : {}),
        ...(pendings.length ? { tool_invocation_ids: pendings.map((p) => p.tool_invocation_id) } : {}),
      },
    }),
    card: { kind: 'macro_gap', title: 'Review proposed changes', lines: [summary, ...notes] },
    ...(pendings.length ? { pending: pendings[0], pendings } : {}),
    proposals,
    toolCalls,
  };
}

async function offlineStart(tx: UserTx, ctx: ActorContext, profile: ProfileInfo, now: Date, c: Clause, index: number, w: Extract<WorkoutControl, { action: 'start' }>): Promise<ClauseOutcome> {
  let input: Parameters<typeof startWorkout>[3] = { title: 'Workout', overload_kg: 0 };
  if (w.name) {
    const day = await tx.query<{ id: string; name: string }>(
      `SELECT d.id, d.name FROM workout_template_days d JOIN workout_templates t ON t.id = d.template_id
        WHERE t.user_id = $1 AND t.is_active AND lower(d.name) LIKE '%' || $2 || '%' ORDER BY d.cycle_position LIMIT 1`,
      [tx.userId, w.name.toLowerCase()],
    );
    const d = day.rows[0];
    input = d ? { template_day_id: d.id, overload_kg: 0 } : { title: w.name.replace(/\b\w/g, (ch) => ch.toUpperCase()), overload_kg: 0 };
  } else if (await nextPlanned(tx, profile, now)) {
    input = { next_planned: true, overload_kg: 0 };
  }
  const r = await startWorkout(tx, ctx, now, input);
  const label = `started ${r.session.title ?? 'workout'}`;
  return {
    receipt: receipt(index, c, 'committed', label, [r.undo], { data: { session_id: r.session.id } }),
    card: { kind: 'workout', title: 'Workout started', lines: [r.session.title ?? 'Workout', `${r.session.blocks.length} planned exercise(s)`], data: { session_id: r.session.id } },
    toolCall: call('workout_start', 'committed', 1, label),
  };
}

/** Skip (advance) or defer the active program's next workout — parity with MCP `training_program_manage` advance/defer. */
async function offlineScheduleControl(
  tx: UserTx, ctx: ActorContext, now: Date, c: Clause, index: number, w: { action: 'skip' } | { action: 'defer'; days: number },
): Promise<ClauseOutcome> {
  const program = await getActiveProgram(tx);
  if (!program) throw new AppError('VALIDATION_FAILED', 'No active program to skip or defer; activate one under Training first', 422);
  const patch = w.action === 'skip' ? { advance: 'next' as const } : { defer: { defer_days: w.days } };
  const { result, undo } = await withTemplateUndo(tx, ctx, now, program.id, () => updateTemplate(tx, ctx, program.id, patch, now));
  const next = result.days.find((d) => d.cycle_position === result.next_cycle_position);
  const label = w.action === 'skip' ? `skipped to ${next?.name ?? 'the next day'}` : `deferred next workout by ${w.days} day(s)`;
  const tool = 'training_program_manage' as const;
  return {
    receipt: receipt(index, c, 'committed', label, undo ? [undo] : [], { data: { template_id: program.id, action: w.action === 'skip' ? 'advance' : 'defer', next_cycle_position: result.next_cycle_position, anchor_date: result.anchor_date } }),
    card: { kind: 'next_workout', title: w.action === 'skip' ? 'Workout skipped' : 'Workout deferred', lines: [program.name, next ? `Next: ${next.name}` : ''].filter(Boolean), data: { template_id: program.id } },
    toolCall: call(tool, 'committed', 1, label),
  };
}

/** Close catalogue matches for an unknown exercise name (never auto-picked). */
async function exerciseCandidates(tx: UserTx, text: string) {
  const hits = await searchExercises(tx, { q: text, limit: 5 });
  return hits.map((h) => ({ exercise_id: h.exercise_id, exercise_name: h.name, match_type: h.match_type }));
}

async function offlineSets(tx: UserTx, ctx: ActorContext, now: Date, c: Clause, index: number, lines: ParsedSetLine[]): Promise<ClauseOutcome> {
  const open = await tx.query<{ id: string }>(`SELECT id FROM workout_sessions WHERE user_id = $1 AND status = 'in_progress' ORDER BY started_at DESC LIMIT 1`, [tx.userId]);
  let sessionId = open.rows[0]?.id ?? null;
  const undo: UndoRef[] = [];
  if (!sessionId) {
    const s = await startWorkout(tx, ctx, now, { title: 'Quick log', overload_kg: 0 });
    sessionId = s.session.id;
  }
  const specs: SetInput[] = [];
  for (const l of lines) {
    const ex = await resolveExercise(tx, l.exercise);
    if (!ex) {
      const candidates = await exerciseCandidates(tx, l.exercise);
      throw new AppError('AMBIGUOUS_INPUT', `Unknown exercise "${l.exercise}"${candidates.length ? `; did you mean ${candidates.slice(0, 3).map((x) => x.exercise_name).join(', ')}?` : ''}`, 422, {
        details: { exercise: l.exercise, reason: 'unknown_exercise', candidates },
      });
    }
    for (let i = 0; i < l.sets; i++) {
      specs.push({
        exercise_id: ex.id,
        set_type: 'working',
        ...(l.loadMode ? { load_mode: l.loadMode } : {}),
        ...(l.load !== null && l.loadMode !== 'bodyweight_only' ? { load: { value: l.load, unit: l.unit } } : {}),
        reps: l.reps,
        ...(l.rir !== null ? { rir: l.rir } : {}),
        completed: true,
      });
    }
  }
  const r = await logSets(tx, ctx, now, sessionId, { sets: specs });
  undo.push(r.undo);
  const label = lines.map(setLabel).join(', ');
  const prLines = r.prs.map((p) => `PR ${p.exercise_name}: ${p.flags.join(', ')}${p.e1rm_kg ? ` (e1RM ${p.e1rm_kg} kg)` : ''}`);
  return {
    receipt: receipt(index, c, 'committed', `${r.sets.length} sets (${label})`, undo, { data: { session_id: sessionId, set_ids: r.sets.map((s) => s.set_id), pr_count: r.prs.length } }),
    card: { kind: 'workout', title: 'Sets logged', lines: [...lines.map(setLabel), ...prLines], data: { session_id: sessionId } },
    toolCall: call('workout_log_sets', 'committed', 1, `${r.sets.length} sets`),
  };
}

async function offlineMeal(tx: UserTx, ctx: ActorContext, profile: ProfileInfo, now: Date, c: Clause, index: number, stageOnly: boolean, stagedOffset: number): Promise<ClauseOutcome> {
  const dump = parseMealDump(c.text);
  if (!dump.parts.length) throw new AppError('VALIDATION_FAILED', 'No food items found', 422);
  const specs: MealItemSpec[] = dump.parts.map((p) => ({ text: p.text, quantity: p.quantity, unit: p.unit, ...(p.prep ? { preparation_state: p.prep } : {}) }));
  const prepared = await prepareSpecs(tx, specs);
  const slot = dump.slot ?? (await inferMealSlot(tx, profile, now));
  const unresolvedByIdx = new Map(prepared.unresolved.map((u) => [u.item_index, u]));
  let k = 0;
  const staged: StagedItem[] = dump.parts.map((p, idx) => {
    const u = unresolvedByIdx.get(idx);
    if (u) {
      return {
        index: stagedOffset + idx,
        clause_index: index,
        name: p.text,
        quantity: p.quantity,
        unit: p.unit,
        prep: p.prep,
        slot,
        resolution: u.reason,
        food_id: null,
        food_name: null,
        grams: null,
        energy_kcal: null,
        protein_g: null,
        match_quality: u.match_quality,
        missing_brand_or_product: u.missing_brand_or_product,
        ...(u.substitute_reason ? { substitute_reason: u.substitute_reason } : {}),
        candidates: u.candidates.slice(0, 5).map((x) => ({
          food_id: x.food_id, name: x.name, preparation_state: x.preparation_state,
          ...(x.match_quality ? { match_quality: x.match_quality } : {}),
          ...(x.substitute_reason ? { substitute_reason: x.substitute_reason } : {}),
        })),
      };
    }
    const it = prepared.items[k++]!;
    return {
      index: stagedOffset + idx,
      clause_index: index,
      name: p.text,
      quantity: p.quantity,
      unit: p.unit,
      prep: it.preparationState,
      slot,
      resolution: 'resolved',
      food_id: it.foodId,
      food_name: it.foodName,
      grams: it.grams,
      energy_kcal: it.macros.energy_kcal ?? null,
      protein_g: it.macros.protein_g ?? null,
      ...(it.matchQuality ? { match_quality: it.matchQuality, missing_brand_or_product: it.missingBrandOrProduct ?? false } : {}),
      candidates: [],
    };
  });
  const warnings: Warning[] = [];
  const assumed = dump.parts.filter((p) => p.assumed).map((p) => `${p.text}: assumed 1 serving`);
  if (assumed.length) warnings.push({ code: 'ASSUMPTION_APPLIED', message: assumed.join('; ') });
  // Unresolved items are unknown contributions: staged/partial totals are never reported as complete.
  const totals = preparedTotals(prepared.items, prepared.unresolved.length);
  const lines = staged.map(stagedLine);
  if (stageOnly) {
    return {
      receipt: receipt(index, c, 'staged', `${slot}: ${staged.length} item(s)`, [], { data: { totals } }),
      staged,
      card: { kind: 'meal', title: `${slot} (staged, not saved)`, lines, data: { totals } },
      warnings,
    };
  }
  if (prepared.unresolved.length) {
    const first = prepared.unresolved[0]!;
    const question = first.reason === 'unresolved'
      ? `I couldn't find "${first.text}". Pick a food, search manually, or create it as a custom food (nothing was created).`
      : first.match_quality === 'generic_fallback' && first.substitute_reason
        ? `Which "${first.text}" did you mean? Only a generic match exists (${first.substitute_reason}).`
        : `Which "${first.text}" did you mean?`;
    return {
      receipt: receipt(index, c, 'needs_clarification', question, [], { data: { parsed: { meal_slot: slot, items: specs }, no_quantities: dump.parts.every((p) => p.assumed) && prepared.items.length === 0 } }),
      staged,
      clarification: { question, options: first.candidates.slice(0, 5).map((x) => x.name), item_index: stagedOffset + first.item_index },
      card: { kind: 'meal', title: 'Needs a choice', lines },
      warnings,
    };
  }
  const when = await resolveWhen(tx, profile, now, { meal_slot: slot });
  const r = await createMealFromPrepared(tx, ctx, profile, now, when, prepared.items, {});
  const { energy_kcal, protein_g } = r.entry.totals;
  const label = `${slot} (${fmtKcal(energy_kcal)}${protein_g == null ? '' : `, ${n1(protein_g)} g protein`})`;
  const data = { meal_entry_id: r.entry.id, revision_number: r.revision_number, totals: r.entry.totals };
  return {
    receipt: receipt(index, c, 'committed', label, [r.undo], { data }),
    card: { kind: 'meal', title: `${slot} logged`, lines, data: { ...data, day_totals: r.day_totals } },
    toolCall: call('meals_commit_log', 'committed', 1, label),
    warnings: [...warnings, ...r.warnings],
  };
}

function stagedLine(s: StagedItem): string {
  if (s.resolution !== 'resolved') {
    const quality = s.match_quality && s.match_quality !== s.resolution ? `, ${s.match_quality.replace('_', ' ')}` : '';
    return `${s.quantity} ${s.unit} ${s.name}: ${s.resolution}${quality} (${s.candidates.length} candidates)`;
  }
  return `${s.food_name} · ${s.grams} g · ${s.energy_kcal === null ? 'kcal unknown' : `${Math.round(s.energy_kcal)} kcal`}`;
}

/** Revisions run through a confirm step (Tier 2): preview the diff now, commit on `/command/confirm`. */
export async function offlineRevision(
  tx: UserTx,
  ctx: ActorContext,
  now: Date,
  lower: string,
): Promise<{ status: CommandResponse['status']; pending: CommandResponse['pending_confirmation']; message: string; card?: CoachCard; call?: CommandResultDto['tool_calls'][number] } | null> {
  const profile = await getProfileInfo(tx);
  const today = todayFor(profile, now);
  const entries = (await loadMealEntries(tx, { from: addDays(today, -1), to: today })).filter((e) => e.status === 'active');
  if (!entries.length) return null;
  entries.sort((a, b) => b.logged_at.localeCompare(a.logged_at));
  const words = normalizeFoodText(
    stripPrepWords(lower.replace(/^(actually|correction|change|make|swap|update|fix|remove|delete|oops)\s+/, '').replace(/\b(the|my|to|it|is|was|should be|instead|please|make|swap|change)\b/g, ' ')),
  )
    .split(' ')
    .filter((w) => w.length > 2 && !/^\d/.test(w) && !['raw', 'cooked', 'dry', 'grams', 'gram'].includes(w));
  let target: { entryId: string; revision: number; itemId: string; name: string; prep: PrepState } | null = null;
  for (const e of entries) {
    for (const it of e.items) {
      const name = normalizeFoodText(it.food_name);
      if (words.some((w) => name.includes(w))) {
        target = { entryId: e.id, revision: e.revision_number, itemId: it.id, name: it.food_name, prep: it.preparation_state };
        break;
      }
    }
    if (target) break;
  }
  if (!target) return null;
  const changes: MealChange[] = [];
  const qty = lower.match(/(\d+(?:\.\d+)?)\s*(g|grams?|kg|oz|ml|cups?|pieces?|slices?)\b/);
  const state = (lower.match(/\b(raw|cooked|dry)\b/)?.[1] ?? null) as PrepState | null;
  if (/^(remove|delete the)\b/.test(lower) || /\bremove\b/.test(lower)) {
    changes.push({ op: 'remove_item', item_id: target.itemId });
  } else if (qty && state && state !== target.prep) {
    // Quantity + state on one item: replace it with the state sibling at the new quantity.
    const sib = await tx.query<{ id: string }>(
      `SELECT f.id FROM foods f JOIN meal_entry_items i ON i.id = $2 JOIN foods cur ON cur.id = i.food_id
        WHERE (f.user_id IS NULL OR f.user_id = $1) AND f.archived_at IS NULL AND f.preparation_state = ANY($3::text[]) AND f.id <> cur.id
        ORDER BY similarity(f.search_text, cur.search_text) DESC LIMIT 1`,
      [tx.userId, target.itemId, state === 'raw' ? ['raw', 'dry'] : state === 'dry' ? ['dry', 'raw'] : [state]],
    );
    const sibling = sib.rows[0];
    if (!sibling) return { status: 'awaiting_clarification', pending: null, message: `No ${state} version of ${target.name} in the catalogue.` };
    const unit = qty[2]!.replace(/^grams?$/, 'g');
    changes.push({ op: 'remove_item', item_id: target.itemId }, { op: 'add_item', food_id: sibling.id, quantity: Number(qty[1]), unit });
  } else if (qty) {
    changes.push({ op: 'set_quantity', item_id: target.itemId, quantity: Number(qty[1]), unit: qty[2]!.replace(/^grams?$/, 'g') });
  } else if (state && state !== target.prep) {
    changes.push({ op: 'swap_state', item_id: target.itemId, preparation_state: state });
  } else {
    return null;
  }
  const payload = { meal_entry_id: target.entryId, expected_revision: target.revision, reason: lower.slice(0, 200), changes };
  const preview = await dryRun(tx, () => reviseMeal(tx, ctx, now, target.entryId, payload));
  const token = newConfirmToken();
  const expires = new Date(now.getTime() + 15 * 60_000);
  const id = await insertInvocation(tx, ctx, {
    toolName: 'meals_revise',
    riskTier: 2,
    status: 'awaiting_confirmation',
    input: payload,
    output: { diff: preview.diff, before_totals: preview.before_totals, after_totals: preview.after_totals },
    previewTokenHash: tokenHash(token),
    previewExpiresAt: expires,
  });
  const message = `Revise ${target.name}: ${fmtKcal(preview.before_totals.energy_kcal)} → ${fmtKcal(preview.after_totals.energy_kcal)}. Confirm to save revision #${target.revision + 1}.`;
  return {
    status: 'awaiting_confirmation',
    pending: {
      tool_invocation_id: id,
      tool_name: 'meals_revise',
      risk_tier: 2,
      expires_at: expires.toISOString(),
      preview: { confirm_token: token, meal_entry_id: target.entryId, expected_revision: target.revision, diff: preview.diff, before_totals: preview.before_totals, after_totals: preview.after_totals },
    },
    message,
    card: { kind: 'revision', title: 'Confirm revision', lines: preview.diff.map((d) => `${d.label ?? d.path}: ${JSON.stringify(d.before)} → ${JSON.stringify(d.after)}`), data: { confirm_token: token, tool_invocation_id: id } },
    call: call('meals_revise', 'awaiting_confirmation', 2, message, id),
  };
}

// ─────────────────────────────────────────── grounded answers

async function weeklyVolume(tx: UserTx, now: Date): Promise<[string, CoachCard]> {
  const { weekly_total_sets, weekly_total_volume_kg, muscle_volume_7d, sessions_last_7d, cardio_last_7d } = await getTrainingOverview(tx, now);
  const message = `Over the last 7 days you completed ${weekly_total_sets} working sets across ${sessions_last_7d} workouts, for ${n1(weekly_total_volume_kg)} kg of total volume.`;
  const lines = muscle_volume_7d.filter(({ sets, secondary_sets }) => sets || secondary_sets)
    .map(({ muscle, sets, secondary_sets }) => `${muscle.replaceAll('_', ' ')} · ${sets} primary sets · ${secondary_sets ?? 0} secondary sets`);
  if (cardio_last_7d.sessions) {
    const distance = cardio_last_7d.distance_m === null ? '' : ` · ${n1(cardio_last_7d.distance_m / 1000)} km recorded`;
    lines.push(`Cardio · ${cardio_last_7d.sessions} sessions · ${n1(cardio_last_7d.moving_s / 60)} min${distance}`);
  }
  return [message, { kind: 'help', title: 'Training in the last 7 days', lines: lines.length ? lines : ['No working sets or cardio recorded in this period.'] }];
}

async function tideProgress(tx: UserTx, profile: ProfileInfo, now: Date): Promise<[string, CoachCard]> {
  const { level, daily_quests, daily_combo_completed, rings, streak, streak_multiplier } =
    await getGamificationSummary(tx, now, profile, { ratePerWeekKg: null });
  const completed = daily_quests.filter((quest) => quest.completed).length;
  const days = streak.current_days;
  const message = `Tide is Level ${level.level} (${level.rank_title}) with ${level.xp} XP. Today: ${completed}/${daily_quests.length} quests, ${rings.rings_closed}/4 rings closed, and a ${days}-day streak.`;
  const baseComboXp = XP_AWARDS.daily_quests;
  const combo = daily_combo_completed
    ? `Daily Combo Bonus earned (+${baseComboXp} base XP).`
    : `Daily Combo Bonus: ${completed}/${DAILY_COMBO_MIN_QUESTS} quests (+${baseComboXp} base XP).`;
  const lines = [
    ...daily_quests.map(({ title, completed, progress, target, unit }) => {
      const status = completed ? 'Complete' : target > 0 ? `${n1(progress)}/${n1(target)} ${unit}` : 'Set a target to start';
      return `${title}: ${status}`;
    }),
    ...(['fuel', 'protein', 'move', 'hydrate'] as const).map((key) => {
      const { closed, progress } = rings[key];
      const status = closed ? 'Closed' : progress === null ? 'Set a target to start' : `${Math.round(progress * 100)}%`;
      return `${key.charAt(0).toUpperCase()}${key.slice(1)} ring · ${status}`;
    }),
    combo,
    `${streak_multiplier}× quest XP at your current streak.`,
  ];
  return [message, { kind: 'help', title: 'Tide & Daily Quests', lines }];
}

async function tideWardrobe(tx: UserTx, profile: ProfileInfo, now: Date): Promise<[string, CoachCard]> {
  const { unlocks, medals } = await getGamificationSummary(tx, now, profile, { ratePerWeekKg: null });
  const customization = await getMascotCustomization(tx);
  const costume = MASCOT_UNLOCKS.find((item) => item.kind === 'costume' && item.value === customization.costume)?.label ?? customization.costume;
  const next = unlocks.next_unlock;
  const nextLine = next ? `Next unlock: ${next.label} (${next.unlock_hint}).` : 'You’ve unlocked every wardrobe item.';
  const guidance = 'Open Progress → Awards to see medals and customize Tide.';
  const availableCostumes = MASCOT_UNLOCKS
    .filter((item) => item.kind === 'costume' && unlocks.unlocked_ids.includes(item.id))
    .map((item) => item.label);
  const message = `Tide is wearing ${costume}. You’ve unlocked ${unlocks.unlocked_count}/${unlocks.total_count} wardrobe items. ${nextLine} ${guidance}`;
  const lines = [
    `Costume: ${costume}`,
    `Unlocked costumes · ${availableCostumes.join(', ')}`,
    `Earned titles · ${unlocks.earned_titles.join(', ')}`,
    `Style: ${customization.gender}`,
    `Kit: ${customization.kit} · Accessory: ${customization.accessory} · Aura: ${customization.aura.replaceAll('_', ' ')}`,
    ...(customization.title ? [`Title: ${customization.title}`] : []),
    `${medals.filter(({ tier }) => tier !== 'locked').length}/${medals.length} medals earned.`,
    nextLine,
    guidance,
  ];
  return [message, { kind: 'help', title: 'Tide Wardrobe', lines }];
}

async function programRoutines(tx: UserTx, question: string): Promise<string> {
  const templates = await listTemplates(tx);
  const active = templates.find((template) => template.is_active);
  const current = active
    ? `Your active program is ${active.name}. Split: ${active.days.map((day) => day.name).join(' → ')}.`
    : 'You have no active workout program.';
  if (/\bmy split\b/.test(question)) return current;
  const saved = templates.filter((template) => !template.is_active).map((template) => template.name);
  const presets = listProgramPresets().map((preset) => `${preset.name} (${preset.days_per_week} days/week)`);
  return [current, ...(saved.length ? [`Saved routines: ${saved.join('; ')}.`] : []), `Starter programs: ${presets.join('; ')}.`].join(' ');
}

async function macroGap(tx: UserTx, profile: ProfileInfo, now: Date): Promise<[string, CoachCard]> {
  const today = todayFor(profile, now);
  const day = await getNutritionDay(tx, today);
  const rem = remainingMacros(day.totals, day.targets);
  if (!day.targets) {
    return ['No nutrition target is active, so there is no gap to compute. Set one in Goals.', { kind: 'macro_gap', title: 'No targets', lines: [`Eaten so far: ${fmtKcal(day.totals.energy_kcal)}`] }];
  }
  const lines = [
    `Energy: ${fmtKcal(day.totals.energy_kcal)} of ${fmtKcal(day.targets.energy_kcal)} → ${rem.energy_kcal === null ? 'unknown' : `${Math.round(rem.energy_kcal)} kcal left`}`,
    `Protein: ${day.totals.protein_g ?? '?'} / ${day.targets.protein_g ?? '?'} g → ${rem.protein_g ?? '?'} g left`,
    `Carbs: ${day.totals.carbohydrate_g ?? '?'} / ${day.targets.carbohydrate_g ?? '?'} g → ${rem.carbohydrate_g ?? '?'} g left`,
    `Fat: ${day.totals.fat_g ?? '?'} / ${day.targets.fat_g ?? '?'} g → ${rem.fat_g ?? '?'} g left`,
  ];
  if (day.totals.unknown?.length) lines.push(`Lower bound: unknown values for ${day.totals.unknown.join(', ')}.`);
  let tip = '';
  if (rem.protein_g !== null && rem.protein_g > 25) {
    const r = await tx.query<{ name: string; p: string; e: string }>(
      `SELECT f.name, fn.protein_g::text AS p, fn.energy_kcal::text AS e FROM foods f JOIN food_nutrients fn ON fn.food_id = f.id AND fn.is_current
        WHERE f.user_id IS NULL AND fn.protein_g IS NOT NULL AND fn.energy_kcal > 0 AND f.preparation_state IN ('cooked','as_packaged','prepared')
        ORDER BY fn.protein_g / fn.energy_kcal DESC LIMIT 3`,
    );
    const picks = r.rows.map((x) => `${x.name} (${round(Number(x.p), 1)} g protein / ${Math.round(Number(x.e))} kcal per 100 g)`);
    if (picks.length) {
      lines.push(`Protein-dense options: ${picks.join('; ')}`);
      tip = ` Protein is the biggest gap (${rem.protein_g} g).`;
    }
  }
  return [`${rem.energy_kcal === null ? 'Remaining energy unknown' : `${Math.round(rem.energy_kcal)} kcal left today`}.${tip}`, { kind: 'macro_gap', title: 'Macros left today', lines, data: { remaining: rem, totals: day.totals, targets: day.targets } }];
}

async function explainTdee(tx: UserTx, profile: ProfileInfo, now: Date): Promise<[string, CoachCard]> {
  const weighIns = await loadWeighIns(tx);
  const trends = weightTrends(weighIns, now, todayFor(profile, now));
  const t = await computeTdee(tx, profile, now, trends, weighIns);
  if (!t) return ['TDEE needs at least one weigh-in. Log "weight 78.2kg" to start.', { kind: 'tdee', title: 'TDEE unavailable', lines: [] }];
  const lines = [...(t.math ?? [])].slice(0, 12);
  const ci = t.ci95_low !== undefined && t.ci95_high !== undefined ? ` (95% CI ${Math.round(t.ci95_low)}–${Math.round(t.ci95_high)})` : '';
  return [
    `Estimated TDEE ≈ ${Math.round(t.estimate_kcal)} kcal/day${ci}, method ${t.method.replace(/_/g, ' ')} (estimate).`,
    { kind: 'tdee', title: 'How your TDEE is estimated', lines, data: { estimate_kcal: t.estimate_kcal, method: t.method, prior_kcal: t.prior_kcal, updates_applied: t.updates_applied } },
  ];
}

async function nextWorkout(tx: UserTx, profile: ProfileInfo, now: Date): Promise<[string, CoachCard]> {
  const next = await nextPlanned(tx, profile, now);
  const open = await tx.query<{ id: string; title: string | null }>(`SELECT id, title FROM workout_sessions WHERE user_id = $1 AND status = 'in_progress' LIMIT 1`, [tx.userId]);
  if (open.rows[0]) return [`You have a session in progress${open.rows[0].title ? ` (${open.rows[0].title})` : ''}. Finish it first.`, { kind: 'next_workout', title: 'Session in progress', lines: [], data: { session_id: open.rows[0].id } }];
  if (!next) return ['No active training template. Start an ad-hoc session or create a template.', { kind: 'next_workout', title: 'No plan', lines: [] }];
  const goals = await activeGoals(tx, todayFor(profile, now));
  const freq = goals.find((g) => g.kind === 'training_frequency')?.sessions_per_week ?? null;
  const bw = await bodySnapshot(tx, now);
  const lines = [
    `${next.day_name}${next.focus ? ` · ${next.focus}` : ''} (cycle ${next.cycle_number}, day ${next.cycle_position}/${next.cycle_length})`,
    next.suggested_date ? `Suggested date: ${next.suggested_date}` : 'Any day (sequence-preserving)',
    `${next.planned_exercise_count} planned exercise(s)${next.estimated_duration_min ? `, ~${next.estimated_duration_min} min` : ''}`,
  ];
  if (freq !== null) lines.push(`Weekly target: ${freq} session(s)`);
  if (bw.trendKg !== null) lines.push(`Bodyweight reference for BW exercises: ${bw.trendKg} kg (trend)`);
  return [`Next up: ${next.day_name}.`, { kind: 'next_workout', title: 'Next workout', lines, data: { next_planned: next } }];
}
