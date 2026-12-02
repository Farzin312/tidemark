/**
 * Quick-Log planner: one plain sentence → a list of typed, reviewable actions.
 *
 * `77.8kg, 500ml water` → a weigh-in and a water entry. `Bench 4x8 @ 85kg, Pull-ups 3x8 BW` → one set block.
 * Everything here is deterministic and runs on the device, so the plan can be shown (and edited) before anything is
 * written. With a model connected the raw sentence goes to `POST /api/v1/command` instead; this plan is then only
 * the preview. A phrase the planner cannot place is kept as a meal phrase — it is never dropped and never guessed.
 */
import type { CardioActivityType, GoalKind, MealSlot } from '@cadence/contracts';
import { api, isQueued, type CardioInput, type CommandResponse, type GoalValues, type ServerCoachMode, type UndoAction } from './api';
import { ACTIVITY_LABEL } from './cardio-math';
import { addDays, fmt, fmtClock, fmtDate, fmtPace, fmtTrim, localDate, SLOT_LABEL, uuid } from './format';
import { copyDay } from './repeat';
import { parseRoutine, type RoutineLine } from './training-math';

interface Base {
  id: string;
  /** The words this action was read from. */
  source: string;
  /** Set when the action cannot be logged as written (e.g. cardio with no duration). */
  problem?: string;
}

export type QuickAction =
  | (Base & { kind: 'weight'; value: number; unit: 'kg' | 'lb' })
  | (Base & { kind: 'measure'; metric: string; label: string; value: number; unit: string })
  | (Base & { kind: 'water'; ml: number })
  | (Base & { kind: 'cardio'; input: CardioInput })
  | (Base & { kind: 'sets'; text: string; lines: RoutineLine[] })
  | (Base & { kind: 'goal'; goalKind: GoalKind; values: GoalValues })
  | (Base & { kind: 'copy'; slot: MealSlot | null })
  | (Base & { kind: 'meal'; text: string })
  | (Base & { kind: 'ask'; text: string })
  | (Base & { kind: 'unsupported'; label: string; reason: string });

export type QuickKind = QuickAction['kind'];

const num = (s: string | undefined): number => Number((s ?? '').replace(',', '.'));

// ─────────────────────────────────────────────────────────────── cardio

const CARDIO_VERBS: [RegExp, CardioActivityType][] = [
  [/^(?:ran|run|running|jog|jogged|jogging)\b/i, 'run'],
  [/^(?:walk|walked|walking)\b/i, 'walk'],
  [/^(?:hike|hiked|hiking)\b/i, 'hike'],
  [/^(?:indoor (?:cycle|bike|ride)|spin|spinning|peloton)\b/i, 'indoor_cycle'],
  [/^(?:cycle|cycled|cycling|rode|ride|bike|biked|biking)\b/i, 'cycle'],
  [/^(?:row|rowed|rowing|erg)\b/i, 'row'],
  [/^(?:swam|swim|swimming)\b/i, 'swim'],
  [/^(?:elliptical)\b/i, 'elliptical'],
  [/^(?:stairs?|stair ?climb(?:ed|er|ing)?|stairmaster)\b/i, 'stair'],
];

function cardioType(segment: string): CardioActivityType | null {
  for (const [rule, type] of CARDIO_VERBS) if (rule.test(segment)) return type;
  return null;
}

function readHeartRate(text: string, into: CardioInput): boolean {
  let hit = false;
  const max = /\bmax(?:imum)?\s*(?:hr|heart ?rate)\s*(?:of\s*)?(\d{2,3})\b/i.exec(text);
  if (max) {
    into.max_heart_rate = Number(max[1]);
    hit = true;
  }
  const rest = max ? text.replace(max[0], ' ') : text;
  const avg = /\b(?:avg|average)?\s*(?:hr|heart ?rate)\s*(?:of\s*)?(\d{2,3})\b/i.exec(rest) ?? /\b(\d{2,3})\s*bpm\b/i.exec(rest);
  if (avg) {
    into.avg_heart_rate = Number(avg[1]);
    hit = true;
  }
  const rpe = /\brpe\s*(\d+(?:\.\d+)?)\b/i.exec(text);
  if (rpe) {
    into.rpe = Number(rpe[1]);
    hit = true;
  }
  return hit;
}

function parseCardio(segment: string, type: CardioActivityType): { input: CardioInput; problem?: string } {
  const input: CardioInput = { activity_type: type, duration_s: 0 };
  let rest = segment;

  const clock = /\b(\d{1,3}):(\d{2})(?::(\d{2}))?\b/.exec(rest);
  if (clock) {
    input.duration_s = clock[3] !== undefined ? Number(clock[1]) * 3600 + Number(clock[2]) * 60 + Number(clock[3]) : Number(clock[1]) * 60 + Number(clock[2]);
    rest = rest.replace(clock[0], ' ');
  } else {
    let seconds = 0;
    const hours = /(\d+(?:[.,]\d+)?)\s*(?:h|hr|hrs|hours?)\b/i.exec(rest);
    if (hours) {
      seconds += num(hours[1]) * 3600;
      rest = rest.replace(hours[0], ' ');
    }
    const mins = /(\d+(?:[.,]\d+)?)\s*(?:min|mins|minutes?)\b/i.exec(rest);
    if (mins) {
      seconds += num(mins[1]) * 60;
      rest = rest.replace(mins[0], ' ');
    }
    input.duration_s = Math.round(seconds);
  }

  const dist = /(\d+(?:[.,]\d+)?)\s*(km|k|mi|miles?|meters?|metres?|yd|yards?|m)\b/i.exec(rest);
  if (dist) {
    const value = num(dist[1]);
    const unitRaw = (dist[2] ?? '').toLowerCase();
    if (unitRaw === 'm' && value < 200 && input.duration_s === 0) {
      // "45m" with no other duration is minutes, not a 45-metre effort.
      input.duration_s = Math.round(value * 60);
    } else {
      const unit = unitRaw.startsWith('k') ? 'km' : unitRaw.startsWith('mi') ? 'mi' : unitRaw.startsWith('y') ? 'yd' : 'm';
      input.distance = { value, unit };
    }
  }
  readHeartRate(segment, input);
  if (input.duration_s <= 0) return { input, problem: 'Add a duration (e.g. "in 24:30" or "45 min")' };
  return { input };
}

// ─────────────────────────────────────────────────────────────── goals

function parseGoals(text: string, id: () => string): QuickAction[] {
  const out: QuickAction[] = [];
  const nutrition: GoalValues = {};
  const kcal = /(\d{3,5})\s*(?:kcal|cal|cals|calories)\b/i.exec(text);
  if (kcal) nutrition.energy_kcal = Number(kcal[1]);
  const macro = (names: string): number | null => {
    const after = new RegExp(`(\\d{1,4})\\s*g?\\s*(?:of\\s+)?(?:${names})\\b`, 'i').exec(text);
    if (after) return Number(after[1]);
    const before = new RegExp(`\\b(?:${names})\\s*(?:to|of|at|:|=)?\\s*(\\d{1,4})\\s*g?\\b`, 'i').exec(text);
    return before ? Number(before[1]) : null;
  };
  const protein = macro('protein');
  const carbs = macro('carbs?|carbohydrates?');
  const fat = macro('fats?');
  const fiber = macro('fib(?:er|re)');
  if (protein !== null) nutrition.protein_g = protein;
  if (carbs !== null) nutrition.carbohydrate_g = carbs;
  if (fat !== null) nutrition.fat_g = fat;
  if (fiber !== null) nutrition.fiber_g = fiber;
  if (Object.keys(nutrition).length > 0) out.push({ id: id(), kind: 'goal', goalKind: 'nutrition_targets', values: nutrition, source: text });

  const body: GoalValues = {};
  const rate = /([+-−]?\d+(?:[.,]\d+)?)\s*kg\s*(?:\/|per|a)\s*(?:wk|week)\b/i.exec(text);
  const withoutRate = rate ? text.replace(rate[0], ' ') : text;
  const weight = /\b(?:weight|weigh|reach|hit|to)\s*(?:of|to)?\s*(\d{2,3}(?:[.,]\d+)?)\s*kg\b/i.exec(withoutRate);
  if (weight) body.target_weight_kg = num(weight[1]);
  if (rate) body.target_rate_kg_per_week = num((rate[1] ?? '').replace('−', '-'));
  if (Object.keys(body).length > 0) out.push({ id: id(), kind: 'goal', goalKind: 'body_weight', values: body, source: text });

  const sessions = /(\d{1,2})\s*(?:x|times|sessions?|workouts?|days?)\s*(?:\/|per|a|each)?\s*(?:wk|week)\b/i.exec(text);
  if (sessions) out.push({ id: id(), kind: 'goal', goalKind: 'training_frequency', values: { sessions_per_week: Number(sessions[1]) }, source: text });
  return out;
}

// ─────────────────────────────────────────────────────────────── segments

const MEASURES: [RegExp, string, string][] = [
  [/^waist\b/i, 'waist', 'Waist'],
  [/^hips?\b/i, 'hips', 'Hips'],
  [/^chest\b/i, 'chest', 'Chest'],
  [/^neck\b/i, 'neck', 'Neck'],
  [/^thigh\b/i, 'thigh', 'Thigh'],
  [/^cal(?:f|ves)\b/i, 'calf', 'Calf'],
  [/^(?:upper ?arm|arm|bicep)\b/i, 'upper_arm', 'Upper arm'],
  [/^forearm\b/i, 'forearm', 'Forearm'],
];

function classify(segment: string, id: () => string): QuickAction | { kind: 'hr'; source: string } {
  const source = segment;
  const s = segment.replace(/^(?:log|logged|add|added|record|track|i|my|today|and)\s+/i, '').trim();

  const type = cardioType(s);
  if (type && /\d/.test(s)) {
    const { input, problem } = parseCardio(s, type);
    return { id: id(), kind: 'cardio', input, source, ...(problem ? { problem } : {}) };
  }
  if (/^(?:avg|average|max(?:imum)?)\s*(?:hr|heart ?rate)\s*\d{2,3}\b/i.test(s) || /^rpe\s*\d/i.test(s)) return { kind: 'hr', source: s };

  if (/\d\s*[x×]\s*\d/i.test(s)) return { id: id(), kind: 'sets', text: s, lines: parseRoutine(s), source };

  const water =
    /(\d+(?:[.,]\d+)?)\s*(ml|l|lit(?:er|re)s?|oz|cups?|glass(?:es)?)\s*(?:of\s+)?water\b/i.exec(s) ?? /^water\s*[:=]?\s*(\d+(?:[.,]\d+)?)\s*(ml|l|lit(?:er|re)s?|oz|cups?|glass(?:es)?)?$/i.exec(s);
  if (water) {
    const unit = (water[2] ?? 'ml').toLowerCase();
    const factor = unit === 'ml' ? 1 : unit.startsWith('l') ? 1000 : unit === 'oz' ? 29.5735 : unit.startsWith('cup') ? 240 : 250;
    return { id: id(), kind: 'water', ml: Math.round(num(water[1]) * factor), source };
  }

  const rhr = /^(?:resting\s*(?:hr|heart ?rate)|rhr)\s*(?:is|was|:|=)?\s*(\d{2,3})\s*(?:bpm)?$/i.exec(s);
  if (rhr) return { id: id(), kind: 'measure', metric: 'resting_heart_rate', label: 'Resting HR', value: Number(rhr[1]), unit: 'bpm', source };
  const fatPct = /^(?:body ?fat|bf)\s*(?:is|was|:|=)?\s*(\d{1,2}(?:[.,]\d+)?)\s*%?$/i.exec(s);
  if (fatPct) return { id: id(), kind: 'measure', metric: 'body_fat_pct', label: 'Body fat', value: num(fatPct[1]), unit: 'pct', source };
  for (const [rule, metric, label] of MEASURES) {
    if (!rule.test(s)) continue;
    const m = /(\d+(?:[.,]\d+)?)\s*(cm|in|inch(?:es)?|")?/i.exec(s.replace(rule, ''));
    if (m) return { id: id(), kind: 'measure', metric, label, value: num(m[1]), unit: m[2] && !/^cm$/i.test(m[2]) ? 'in' : 'cm', source };
  }

  if (/^(?:sleep|slept)\b/i.test(s) || /\bhours? (?:of )?sleep\b/i.test(s)) {
    return { id: id(), kind: 'unsupported', label: 'Sleep', reason: 'This server does not track sleep yet, so it was left out rather than stored somewhere misleading.', source };
  }
  if (/^steps?\b/i.test(s) || /\d\s*steps\b/i.test(s)) {
    return { id: id(), kind: 'unsupported', label: 'Steps', reason: 'This server does not track steps yet, so it was left out rather than stored somewhere misleading.', source };
  }

  const prefixed = /^(?:(?:body\s*)?weight|weighed(?:\s+in)?|weigh[- ]?in|bw|scale)\s*(?:is|was|at|:|=)?\s*(\d{2,3}(?:[.,]\d+)?)\s*(kg|kgs|lb|lbs|pounds?)?$/i.exec(s);
  const bare = /^(\d{2,3}(?:[.,]\d+)?)\s*(kg|kgs|lb|lbs|pounds?)$/i.exec(s);
  const w = prefixed ?? bare;
  if (w) return { id: id(), kind: 'weight', value: num(w[1]), unit: (w[2] ?? 'kg').toLowerCase().startsWith('k') ? 'kg' : 'lb', source };

  return { id: id(), kind: 'meal', text: s.replace(/^(?:ate|had|eat|eating)\s+/i, ''), source };
}

const QUESTION = /^(?:what|why|how|should|can|could|when|which|is|am|are|do|does|did|show|explain|tell|compare|hype|roast)\b/i;
const GOAL = /^(?:set\s+)?(?:my\s+)?(?:new\s+)?(?:targets?|goals?|aim(?:ing)?(?:\s+for)?)\b|^(?:train|lift|work ?out)\s+\d+\s*(?:x|times|sessions?|days?)/i;
const COPY = /\b(?:copy|repeat|same|again)\b[^.]*\byesterday|\byesterday'?s?\b[^.]*\bagain\b/i;

export function planQuickLog(raw: string): QuickAction[] {
  const text = raw.trim();
  if (!text) return [];
  let n = 0;
  const id = () => `qa${n++}`;

  if (text.endsWith('?') || QUESTION.test(text)) return [{ id: id(), kind: 'ask', text, source: text }];
  if (GOAL.test(text)) {
    const goals = parseGoals(text, id);
    if (goals.length > 0) return goals;
  }
  if (COPY.test(text)) {
    const slot = /\b(breakfast|lunch|dinner|snack)s?\b/i.exec(text)?.[1]?.toLowerCase() as MealSlot | undefined;
    return [{ id: id(), kind: 'copy', slot: slot ?? null, source: text }];
  }

  const actions: QuickAction[] = [];
  for (const line of text.split(/\r?\n|;/)) {
    let mealOpen: (QuickAction & { kind: 'meal' }) | null = null;
    let setsOpen: (QuickAction & { kind: 'sets' }) | null = null;
    for (const part of line.split(/\s*,\s*|\s+&\s+|\s+\+\s+|\s+and\s+(?=\d|(?:ran|walked|rowed|cycled|swam|water|waist|weight|sleep)\b)/i)) {
      const segment = part.trim().replace(/[.]$/, '');
      if (!segment) continue;
      const got = classify(segment, id);
      if (got.kind === 'hr') {
        const last = [...actions].reverse().find((a): a is QuickAction & { kind: 'cardio' } => a.kind === 'cardio');
        if (last) readHeartRate(got.source, last.input);
        continue;
      }
      if (got.kind === 'meal') {
        if (mealOpen) {
          mealOpen.text += `, ${got.text}`;
          mealOpen.source += `, ${got.source}`;
        } else {
          mealOpen = got;
          actions.push(got);
        }
        setsOpen = null;
        continue;
      }
      if (got.kind === 'sets') {
        if (setsOpen) {
          setsOpen.text += `\n${got.text}`;
          setsOpen.source += `, ${got.source}`;
          setsOpen.lines = parseRoutine(setsOpen.text);
        } else {
          setsOpen = got;
          actions.push(got);
        }
        mealOpen = null;
        continue;
      }
      mealOpen = null;
      setsOpen = null;
      actions.push(got);
    }
  }
  return actions;
}

// ─────────────────────────────────────────────────────────────── description

export interface QuickLabel {
  title: string;
  detail: string;
}

const GOAL_FIELDS: [keyof GoalValues, string, string][] = [
  ['energy_kcal', '', ' kcal'],
  ['protein_g', 'protein ', ' g'],
  ['carbohydrate_g', 'carbs ', ' g'],
  ['fat_g', 'fat ', ' g'],
  ['fiber_g', 'fiber ', ' g'],
  ['target_weight_kg', 'reach ', ' kg'],
  ['target_rate_kg_per_week', 'at ', ' kg/week'],
  ['sessions_per_week', '', ' sessions/week'],
];

export function describeCardio(input: CardioInput): string {
  const bits: string[] = [];
  if (input.distance) bits.push(`${fmtTrim(input.distance.value, 2)} ${input.distance.unit}`);
  if (input.duration_s > 0) bits.push(fmtClock(input.duration_s));
  if (input.distance && input.duration_s > 0 && (input.distance.unit === 'km' || input.distance.unit === 'mi')) {
    const pace = fmtPace(input.duration_s / input.distance.value);
    if (pace) bits.push(`${pace} /${input.distance.unit}`);
  }
  if (input.avg_heart_rate) bits.push(`avg ${input.avg_heart_rate} bpm`);
  if (input.max_heart_rate) bits.push(`max ${input.max_heart_rate} bpm`);
  if (input.rpe) bits.push(`RPE ${fmtTrim(input.rpe, 1)}`);
  return bits.join(' · ');
}

export function describeAction(a: QuickAction): QuickLabel {
  switch (a.kind) {
    case 'weight':
      return { title: 'Weigh-in', detail: `${fmtTrim(a.value, 2)} ${a.unit}` };
    case 'measure':
      return { title: a.label, detail: `${fmtTrim(a.value, 1)} ${a.unit === 'pct' ? '%' : a.unit}` };
    case 'water':
      return { title: 'Water', detail: `${fmt(a.ml)} ml` };
    case 'cardio':
      return { title: ACTIVITY_LABEL[a.input.activity_type] ?? 'Cardio', detail: describeCardio(a.input) || 'no details read' };
    case 'sets': {
      const sets = a.lines.reduce((sum, l) => sum + l.sets, 0);
      return { title: `${sets} set${sets === 1 ? '' : 's'}`, detail: a.lines.map((l) => l.raw).join(' · ') };
    }
    case 'goal': {
      const parts = GOAL_FIELDS.flatMap(([key, pre, post]) => {
        const v = a.values[key];
        return typeof v === 'number' ? [`${pre}${fmtTrim(v, 2)}${post}`] : [];
      });
      const title = a.goalKind === 'nutrition_targets' ? 'Nutrition targets' : a.goalKind === 'body_weight' ? 'Weight goal' : 'Training frequency';
      return { title, detail: parts.join(' · ') };
    }
    case 'copy':
      return { title: `Copy yesterday's ${a.slot ? (SLOT_LABEL[a.slot] ?? a.slot).toLowerCase() : 'meals'}`, detail: 'Fresh nutrient snapshot, one atomic write' };
    case 'meal':
      return { title: 'Meal', detail: a.text };
    case 'ask':
      return { title: 'Question for the Coach', detail: a.text };
    case 'unsupported':
      return { title: `${a.label} (not logged)`, detail: a.reason };
  }
}

// ─────────────────────────────────────────────────────────────── execution

export interface QuickOutcome {
  id: string;
  kind: QuickKind;
  state: 'ok' | 'queued' | 'skipped' | 'failed' | 'needs_you';
  title: string;
  detail: string | null;
  undo: UndoAction;
  /** Present when the action went through the Coach command endpoint. */
  result?: CommandResponse;
  /** The original text, so a clarification can continue the same run. */
  text?: string;
}

export interface QuickContext {
  /** The day the screen is showing; structured actions land on it. */
  date: string;
  coachMode: ServerCoachMode;
  hasModel: boolean;
}

export function outcomeFromCommand(id: string, kind: QuickKind, text: string, result: CommandResponse): QuickOutcome {
  const wrote = result.tool_calls.filter((c) => c.status === 'executed' || c.status === 'committed');
  const needs = result.status === 'awaiting_confirmation' || result.status === 'awaiting_clarification';
  const failed = result.status === 'failed' || result.status === 'timed_out' || result.status === 'cancelled';
  const message = (result.reply ?? result.message).trim();
  return {
    id,
    kind,
    state: needs ? 'needs_you' : failed ? 'failed' : 'ok',
    title: wrote.length > 0 ? wrote.map((c) => c.summary).join(' · ') : needs ? 'One thing to confirm' : failed ? 'Not completed' : kind === 'ask' ? 'Coach' : 'Done',
    detail: message || null,
    undo: result.undo ?? null,
    result,
    text,
  };
}

export async function sendCommand(text: string, ctx: QuickContext, extra: { parentRunId?: string; choice?: string; voice?: boolean; confidence?: number } = {}): Promise<CommandResponse> {
  return api.command.send({
    text,
    channel: extra.voice ? 'voice' : 'quick_command',
    input_kind: extra.voice ? 'voice_transcript' : 'text',
    ...(extra.confidence !== undefined ? { transcript_confidence: extra.confidence } : {}),
    ...(extra.parentRunId ? { parent_run_id: extra.parentRunId } : {}),
    ...(extra.choice ? { clarification_choice: extra.choice } : {}),
    client_request_id: `ql_${uuid().replace(/-/g, '')}`,
    coach_mode: ctx.coachMode,
    offline_only: !ctx.hasModel,
  });
}

/** Runs one planned action. Never throws: a failure is an outcome, so the other actions still run. */
export async function runQuickAction(action: QuickAction, ctx: QuickContext): Promise<QuickOutcome> {
  const label = describeAction(action);
  const base = { id: action.id, kind: action.kind, undo: null as UndoAction };
  if (action.problem) return { ...base, state: 'skipped', title: `${label.title} (not logged)`, detail: action.problem };
  const backdated = ctx.date !== localDate();
  try {
    switch (action.kind) {
      case 'unsupported':
        return { ...base, state: 'skipped', title: label.title, detail: action.reason };
      case 'weight':
      case 'measure': {
        const res = await api.body.log({
          metric: action.kind === 'weight' ? 'body_weight' : action.metric,
          value: action.value,
          unit: action.unit,
          ...(backdated ? { local_date: ctx.date } : {}),
        });
        if (isQueued(res)) return { ...base, state: 'queued', title: `${label.title} ${label.detail}`, detail: 'Saved on this device (syncs when you reconnect)' };
        return {
          ...base,
          state: 'ok',
          title: `${label.title} ${label.detail}`,
          detail: res.plausibility === 'unusual_jump' ? 'Logged (flagged as an unusual jump against your trend)' : backdated ? `Logged for ${fmtDate(ctx.date)}` : 'Logged',
          undo: res.undo ?? null,
        };
      }
      case 'water': {
        const res = await api.hydration.add(ctx.date, action.ml);
        return { ...base, state: isQueued(res) ? 'queued' : 'ok', title: `Water +${fmt(action.ml)} ml`, detail: isQueued(res) ? 'Saved on this device (syncs when you reconnect)' : 'Added to the vessel' };
      }
      case 'cardio': {
        const res = await api.cardio.log(action.input);
        return { ...base, state: 'ok', title: `${label.title} logged`, detail: label.detail, undo: res.undo ?? null };
      }
      case 'goal': {
        const res = await api.goals.activate({ kind: action.goalKind, ...action.values, rationale: 'Set from the Quick-Log bar' });
        return { ...base, state: 'ok', title: `${label.title} ${res.status === 'active' ? 'active' : 'proposed'}`, detail: [label.detail, ...res.safety_notes].join(' · ') };
      }
      case 'copy': {
        const res = await copyDay(addDays(ctx.date, -1), ctx.date, action.slot ?? undefined);
        if (res.meals === 0) return { ...base, state: 'skipped', title: 'Nothing to copy', detail: `${fmtDate(addDays(ctx.date, -1))} has no ${action.slot ? (SLOT_LABEL[action.slot] ?? action.slot).toLowerCase() : 'logged meals'}.` };
        return { ...base, state: 'ok', title: `Copied ${res.meals} meal${res.meals === 1 ? '' : 's'} · ${res.items} items`, detail: 'Fresh nutrient snapshot taken now', undo: res.undo };
      }
      case 'meal':
      case 'sets':
      case 'ask': {
        const text = action.text;
        return outcomeFromCommand(action.id, action.kind, text, await sendCommand(text, ctx));
      }
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Something went wrong.';
    return { ...base, state: 'failed', title: `${label.title} (not logged)`, detail: `${message} Nothing was changed.` };
  }
}

/** One undo for a whole run. */
export function combineOutcomeUndo(outcomes: readonly QuickOutcome[]): UndoAction {
  const undos = outcomes.map((o) => o.undo).filter((u): u is NonNullable<UndoAction> => u !== null);
  if (undos.length === 0) return null;
  if (undos.length === 1) return undos[0] ?? null;
  return async () => {
    for (const undo of [...undos].reverse()) {
      if (typeof undo === 'function') await undo();
      else await api.undo(undo);
    }
  };
}
