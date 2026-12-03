import { parseOfflineCommand } from '@cadence/domain';
import type { InstrumentKind } from './CoachProvider';

interface AutoInstrument {
  tool: InstrumentKind;
  seed: string;
  localOnlyCalculator: boolean;
}

const WARMUP = /\b(?:warm(?:[ -]?up)(?:s| ramp)?|ramp(?:ing)?(?:[ -]up)? sets?)\b/i;
const WARMUP_REQUEST = /^(?:(?:show|plan|build|give|calculate) (?:me )?(?:an? |my )?)?(?:warm[ -]?up(?: ramp| sets?)?|ramp(?:[ -]up)? sets?)\b/i;
const LOAD = /\b(\d+(?:\.\d+)?)\s*(kg|kilograms?|lbs?|pounds?)\b/i;
const MINUTES = /\b(\d{1,3})\s*[- ]?\s*(?:minutes?|mins?|m)\b/i;
const LOG_REQUEST = /(?:^|[,;\n]|\b(?:and|then)\s+)\s*(?:(?:please|(?:can|could|would) you|(?:i|we)(?: just)?)\s+)*(?:log(?:ged)?|record(?:ed)?|track(?:ed)?|add(?:ed)?|ate|had|drank|weighed|ran|walked|cycled|swam|rowed|did|(?:start(?:ed)?|finish(?:ed)?|end(?:ed)?|complet(?:e|ed))\s+(?:(?:my|the|a)\s+)?(?:workout|session))\b/i;
const WORKOUT_PLAN = /\b(?:build|design|create|revise|edit|schedule)\s+(?:(?:me|us|my|our|an?|the|new|next)\s+)*(?:workout|training)\s*(?:program|plan|routine)?\s*(?:with|that)\b/i;
const FOCUS = /\b(?:full[ -]body|upper[ -]body|lower[ -]body|core|abs|legs?|arms?|chest|back|shoulders?|biceps|triceps|quads|hamstrings|glutes|calves)\b/i;

// The shared grammar accepts an arbitrary food name before a weight, including "warm-up ramp to".
function isWrite(text: string): boolean {
  const parsed = parseOfflineCommand(text);
  if (parsed) {
    const item = parsed.kind === 'meal_log' && parsed.parsed.items.length === 1 ? parsed.parsed.items[0] : undefined;
    if (!item || !['kg', 'lb'].includes(item.unit) || !/\b(?:to|for|at|target)$/.test(item.name) || !WARMUP_REQUEST.test(text)) return true;
  }
  return LOG_REQUEST.test(text);
}

const READ_TOOLS: readonly [InstrumentKind, RegExp][] = [
  ['overload', /\b(?:progressive overload|overload|increase (?:my |the )?(?:load|weight)|(?:add|move up in) weight|next (?:working )?(?:weight|load))\b/i],
  ['cycle_insight', /\b(?:cycle insights?|training cycle|weekly sets|sets (?:this|last) week|sets (?:by|per) muscle|muscle balance|training volume)\b/i],
  ['micro_audit', /\b(?:micro audit|micronutrients?|vitamins?|minerals?|nutrient deficiencies)\b/i],
  ['macro_gap', /\b(?:macro gaps?|protein gaps?|macros? (?:left|remaining)|protein (?:left|remaining)|(?:hit|fill|meet|reach) (?:my |the )?(?:protein|macro) (?:gap|target|goal))\b|\b\d+(?:\.\d+)?\s*g\s*(?:of\s+)?protein\b.*(?:under|below|max|[<≤])/i],
  ['tdee_math', /\b(?:tdee|maintenance calories|energy expenditure|calorie burn estimate)\b/i],
];

export function detectAutoInstrument(text: string): AutoInstrument | null {
  const prompt = text.trim().replace(/[‐‑–]/g, '-');
  if (!prompt || isWrite(prompt) || WORKOUT_PLAN.test(prompt) || prompt.split(/[;\n]/).some((clause) => isWrite(clause.trim()))) return null;

  if (WARMUP.test(prompt)) {
    const target = /\b(?:to|for|target(?:ing)?)\s+(?=\d)/i.exec(prompt);
    const load = LOAD.exec(target ? prompt.slice(target.index + target[0].length) : prompt);
    const seed = load ? `${load[1]} ${/^k/i.test(load[2]!) ? 'kg' : 'lb'}` : '';
    return { tool: 'warmup_ramp', seed, localOnlyCalculator: true };
  }
  if (/\b(?:finishers?|emom|amrap)\b/i.test(prompt)) {
    const seed = MINUTES.exec(prompt)?.[1] ?? FOCUS.exec(prompt)?.[0]?.toLowerCase() ?? '20';
    return { tool: 'finisher', seed, localOnlyCalculator: true };
  }
  if (/\b(?:spike filter|weight spikes?|scale spikes?|water weight|(?:weight|scale|weigh-in)\b.*\b(?:spike[ds]?|jump(?:ed)?|outlier)|(?:filter|smooth)\b.*\b(?:weigh-ins?|scale|weight))\b/i.test(prompt)) {
    return { tool: 'spike_filter', seed: '', localOnlyCalculator: true };
  }
  if (/\b(?:yield check|(?:recipe|batch|cooked|cooking) yield|(?:recipe|batch)\b.*\byield|(?:raw|dry)\b.*\b(?:to|vs\.?|versus|compared to)\b.*\bcooked|cooked\b.*\b(?:to|vs\.?|versus|from|compared to)\b.*\b(?:raw|dry))\b/i.test(prompt)) {
    return { tool: 'yield_check', seed: '', localOnlyCalculator: true };
  }
  if (/\b(?:prep split|meal prep split|(?:split|divide|portion)\b.*\b(?:batch|recipe|meals?|servings?|portions?|lunches|dinners)|(?:split|divide|portion)\b.*\binto\s+\d+)\b/i.test(prompt)) {
    return { tool: 'prep_split', seed: '', localOnlyCalculator: true };
  }
  if (/\b(?:week(?:ly)? recap|recap (?:my |the |this |last )?week|summari[sz]e (?:my |the |this |last )?week|how did (?:i|we) do (?:this|last) week)\b/i.test(prompt)) {
    return { tool: 'week_recap', seed: 'hype', localOnlyCalculator: true };
  }

  const match = READ_TOOLS.find(([, pattern]) => pattern.test(prompt));
  return match ? { tool: match[0], seed: match[0] === 'macro_gap' ? text.trim() : '', localOnlyCalculator: false } : null;
}
