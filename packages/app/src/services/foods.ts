/**
 * Food catalogue: full-text/trigram search over visible foods (global USDA/CC0 + user custom + recipes),
 * alias resolution, barcode lookup with an Open Food Facts fallback (ODbL runtime cache, graceful offline),
 * food detail (FoodDetailDto) and custom-food creation.
 */
import { z } from 'zod/v4';
import { CustomFoodInput, CustomFoodPatchInput, FoodAliasInput, MealSlot as MealSlotSchema } from '@cadence/contracts';
import type { FoodDetailDto, FoodPortionDto, FoodSearchResult as FoodSearchResultS, MealSlot, PrepState, Warning } from '@cadence/contracts';
import { energyCrossCheck, NUTRIENT_REGISTRY, type NutrientCode } from '@cadence/domain';
import type { SystemTx, UserTx } from '@cadence/db';
import { offCacheExpiry, FoodSourceError, USDA_ATTRIBUTION, type NormalizedFood } from '@cadence/food-sources';
import type { ActorContext, AppDeps } from '../core';
import { audit, uuidv7 } from '../core';
import { Errors } from '../errors';
import { round, toNum } from '../util/num';
import {
  CORE_CODES,
  CORE_UNITS,
  FOOD_SELECT,
  loadFood,
  loadFoods,
  loadPortions,
  mapFoodRow,
  normalizeFoodText,
  sourceRefFromFood,
  type CoreCode,
  type FoodRecord,
  type MicroValue,
  type Per100,
} from './food-core';

type FoodSearchResultT = z.infer<typeof FoodSearchResultS>;

/**
 * How well a catalogue food matches what the user named (best → worst):
 * - `exact`: alias / barcode / the same product name (incl. brand) as the query;
 * - `strong`: every core food word and every brand/marketing qualifier of the query is present;
 * - `generic_fallback`: the same base food (head noun) but missing the brand, product line or flavour the user named —
 *   a labelled substitute that is never auto-logged;
 * - `ambiguous`: only a partial / fuzzy overlap with the food words (needs a user/agent decision);
 * - `unresolved`: nothing in the catalogue matches.
 */
export type MatchQuality = 'exact' | 'strong' | 'generic_fallback' | 'ambiguous' | 'unresolved';

export interface MatchInfo {
  match_quality: Exclude<MatchQuality, 'unresolved'>;
  /** True when the query names a brand / product line / flavour / diet variant that this food does not carry. */
  missing_brand_or_product: boolean;
  substitute_reason?: string;
}

export interface FoodSearchHistoryMeta {
  use_count: number;
  last_logged_at: string;
  last_grams: number | null;
  typical_grams: number | null;
}

export type FoodSearchHit = FoodSearchResultT & {
  recipe_id: string | null;
  is_owned_by_user: boolean;
  default_portion_grams: number | null;
  history?: FoodSearchHistoryMeta | null;
  match_quality?: MatchInfo['match_quality'];
  missing_brand_or_product?: boolean;
  substitute_reason?: string;
};

const STATE_WORDS: Readonly<Record<string, PrepState>> = {
  cooked: 'cooked', boiled: 'cooked', baked: 'cooked', roasted: 'cooked', grilled: 'cooked', steamed: 'cooked', fried: 'cooked',
  raw: 'raw', uncooked: 'raw', dry: 'dry', dried: 'dry',
};

export function detectPrepState(text: string): PrepState | null {
  for (const w of normalizeFoodText(text).split(' ')) {
    const s = STATE_WORDS[w];
    if (s) return s;
  }
  return null;
}

export function stripPrepWords(text: string): string {
  return normalizeFoodText(text)
    .split(' ')
    .filter((w) => !STATE_WORDS[w])
    .join(' ')
    .trim();
}

interface ScoredRow {
  id: string;
  score: number;
  ts: boolean;
  uses: number;
  uses_7d: number;
  uses_30d: number;
  slot_uses: number;
  last_logged_at: Date | null;
  last_grams: string | number | null;
  median_grams: string | number | null;
  preparation_state: string;
  kind: string;
}

// ─────────────────────────────────────────── query analysis, spelling, typos & history scoring

const FALLBACK_STOP_WORDS = new Set([
  'a', 'an', 'and', 'are', 'for', 'from', 'my', 'of', 'pct', 'plus', 'some', 'the', 'usual', 'with', 'w', 'in', 'on', 'or', 'n',
]);

/** Measurement unit words stripped only when preceded by a bare quantity number (`2 cups`, `150 grams`), never standalone. */
const QUERY_UNIT_WORDS = new Set([
  'g', 'gram', 'grams', 'kg', 'kilogram', 'kilograms', 'oz', 'ounce', 'ounces', 'lb', 'lbs', 'pound', 'pounds',
  'ml', 'milliliter', 'milliliters', 'l', 'liter', 'liters', 'cup', 'cups', 'tbsp', 'tablespoon', 'tablespoons',
  'tsp', 'teaspoon', 'teaspoons', 'slice', 'slices', 'piece', 'pieces', 'serving', 'servings', 'scoop', 'scoops',
  'can', 'cans', 'bottle', 'bottles', 'bar', 'bars', 'packet', 'packets', 'bag', 'bags', 'bowl', 'bowls', 'plate',
]);

const INLINE_QTY_UNIT_RE = /^\d+(?:\.\d+)?(?:g|grams?|kg|oz|lbs?|ml|l|cups?|tbsps?|tsps?|slices?|pieces?|servings?|scoops?)$/;

const FOOD_AMOUNT_ANNOTATION = /\b\d+(?:,\d{3})*(?:\.\d+)?\s*(?:(?:g|mg|grams?|milligrams?)\b(?:\s+(?:of\s+)?(?:protein|carbs?|carbohydrates?|fat|fib(?:er|re)|sugars?|sodium|potassium|magnesium)\b)?|(?:kcal|cal(?:ories?)?|oz|ml|lbs?|kg)\b)/gi;

// Strip quantities before normalization so decimal amounts and the product's punctuation survive correctly.
function stripFoodAnnotations(text: string): string {
  const stripped = text.replace(FOOD_AMOUNT_ANNOTATION, ' ');
  if (stripped === text) return text;
  return stripped
    .replace(/\([\s,;/·]*\)|\[[\s,;/·]*\]/g, ' ')
    .replace(/^[\s,;/·]+|[\s,;/·]+$/g, '')
    .replace(/\s+/g, ' ');
}

const SHORTHAND_SYNONYMS: Readonly<Record<string, readonly string[]>> = {
  pb: ['peanut', 'butter'],
  evoo: ['olive', 'oil'],
  oj: ['orange', 'juice'],
  avo: ['avocado'],
  chx: ['chicken'],
  chob: ['chobani'],
};

const CANONICAL_EQUIV: Readonly<Record<string, string>> = {
  yoghurt: 'yogurt',
  doughnut: 'donut',
  omelette: 'omelet',
  chilli: 'chili',
  cacao: 'cocoa',
  courgette: 'zucchini',
  aubergine: 'eggplant',
  coriander: 'cilantro',
  prawn: 'shrimp',
  garbanzo: 'chickpea',
  oatmeal: 'oat',
  loaves: 'loaf',
  halves: 'half',
  leaves: 'leaf',
  knives: 'knife',
  calves: 'calf',
};

/** Flavour / inclusion words: they describe a food but cannot by themselves stand in for a different food. */
const FLAVOR_WORDS = new Set([
  'chocolate', 'choc', 'cocoa', 'vanilla', 'strawberry', 'strawberries', 'blueberry', 'blueberries', 'raspberry', 'raspberries',
  'cherry', 'cherries', 'banana', 'bananas', 'peach', 'peaches', 'mango', 'lemon', 'lime', 'orange', 'apple', 'apples', 'caramel',
  'cinnamon', 'mocha', 'maple', 'mint', 'honey', 'hazelnut', 'pumpkin', 'spice', 'cookies', 'cream', 'berry', 'berries', 'mixed',
  'coconut', 'almond', 'peanut', 'pistachio', 'matcha', 'espresso', 'salted', 'toffee', 'fudge', 'swirl', 'chip', 'chips',
]);

/** Brand / retailer / marketing / diet / size qualifiers: required for an exact/strong branded match, never a food by themselves. */
const QUALIFIER_WORDS = new Set([
  // marketing / diet / style
  'light', 'lite', 'fit', 'zero', 'free', 'lowfat', 'nonfat', 'fatfree', 'skinny', 'diet', 'keto', 'organic', 'natural', 'original',
  'classic', 'style', 'flavored', 'flavoured', 'flavor', 'flavour', 'premium', 'select', 'simply', 'reduced', 'low', 'less', 'no',
  'protein', 'high', 'extra', 'ultra', 'double', 'triple', 'artisan', 'homestyle', 'gourmet', 'brand',
  // size / pack
  'mini', 'minis', 'jumbo', 'large', 'small', 'medium', 'big', 'king', 'fun', 'size', 'pack', 'family', 'single', 'serve', 'bite', 'snack',
  // retailers / brands (common US grocery)
  'stop', 'shop', 'dannon', 'oikos', 'chobani', 'fage', 'yoplait', 'siggi', 'siggis', 'kroger', 'walmart', 'kirkland', 'costco', 'trader',
  'joe', 'joes', 'target', 'wegmans', 'publix', 'safeway', 'aldi', 'lidl', 'starbucks', 'nestle', 'kraft', 'kellogg', 'kelloggs',
  'pepperidge', 'quaker', 'tyson', 'perdue', 'hormel', 'fairlife', 'horizon', 'silk', 'activia', 'danone', 'oscar', 'mayer',
  'hannaford', 'giant', 'heb', 'meijer', 'sprouts', 'wholefoods', 'signature', 'kirkland', 'good', 'gather', 'equate', 'archer',
]);

/** `sugar free`, `low fat`, `zero calorie`, `reduced sodium` … → the nutrient word is a diet qualifier there. */
const DIET_NUTRIENT = new Set(['sugar', 'fat', 'calorie', 'calories', 'cal', 'carb', 'carbs', 'sodium', 'salt', 'lactose', 'gluten', 'caffeine']);
const DIET_MODIFIER = new Set(['free', 'zero', 'no', 'low', 'reduced', 'less', 'lite', 'light']);

export function stem(token: string): string {
  const mapped = CANONICAL_EQUIV[token];
  if (mapped) return mapped;
  let base = token;
  if (base.length > 4 && base.endsWith('ies')) base = `${base.slice(0, -3)}y`;
  else if (base.length > 4 && /(?:ches|shes|sses|xes|oes)$/.test(base)) base = base.slice(0, -2);
  else if (base.length > 3 && base.endsWith('s') && !base.endsWith('ss')) base = base.slice(0, -1);
  return CANONICAL_EQUIV[base] ?? base;
}

/** Optimal string alignment (Damerau–Levenshtein) distance between two short tokens. */
export function damerauLevenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (a === b) return 0;
  if (m === 0) return n;
  if (n === 0) return m;
  const dp: number[][] = Array.from({ length: m + 1 }, () => Array<number>(n + 1).fill(0));
  for (let i = 0; i <= m; i++) dp[i]![0] = i;
  for (let j = 0; j <= n; j++) dp[0]![j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let val = Math.min(dp[i - 1]![j]! + 1, dp[i]![j - 1]! + 1, dp[i - 1]![j - 1]! + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        val = Math.min(val, dp[i - 2]![j - 2]! + cost);
      }
      dp[i]![j] = val;
    }
  }
  return dp[m]![n]!;
}

function bigramDice(a: string, b: string): number {
  const grams = (t: string) => {
    const out: string[] = [];
    for (let i = 0; i < t.length - 1; i++) out.push(t.slice(i, i + 2));
    return out;
  };
  const ga = grams(a);
  const gb = grams(b);
  if (!ga.length || !gb.length) return 0;
  const pool = [...gb];
  let hits = 0;
  for (const g of ga) {
    const i = pool.indexOf(g);
    if (i >= 0) {
      hits++;
      pool.splice(i, 1);
    }
  }
  return (2 * hits) / (ga.length + gb.length);
}

/**
 * Lexical token match strength in `[0, 1]`:
 * - `1.0`: exact stem or culinary/spelling equivalent (`yoghurt` = `yogurt`, `oatmeal` = `oats`)
 * - `0.78–0.92`: live-typing / morphological prefix (`chi` -> `chicken`, `croissant` ~ `croissants`)
 * - `0.68–0.76`: guarded typo tolerance (`yogrt` -> `yogurt`, `egsg` -> `eggs`, zero false swaps on 4-char pairs)
 * - `0`: no safe lexical match.
 */
export function tokenMatchStrength(q: string, c: string): number {
  const a = stem(q);
  const b = stem(c);
  if (!a || !b) return 0;
  if (a === b) return 1.0;
  const minLen = Math.min(a.length, b.length);
  if (a.length >= 3 && b.startsWith(a)) return round(Math.min(0.92, 0.72 + (a.length / b.length) * 0.2), 3);
  if (minLen >= 4 && a.startsWith(b)) return round(Math.min(0.88, 0.7 + (b.length / a.length) * 0.18), 3);
  if (a.length === 4 && b.length === 4) {
    if ([...a].sort().join('') === [...b].sort().join('') && damerauLevenshtein(a, b) === 1) return 0.72;
    return 0;
  }
  if (Math.max(a.length, b.length) >= 5 && minLen >= 4 && Math.abs(a.length - b.length) <= 1) {
    if (damerauLevenshtein(a, b) === 1) return 0.74;
  }
  if (minLen >= 7 && Math.abs(a.length - b.length) <= 2 && a[0] === b[0] && damerauLevenshtein(a, b) <= 2) {
    return 0.68;
  }
  if (minLen >= 5 && bigramDice(a, b) >= 0.7) return 0.7;
  return 0;
}

/** Token-level equivalence helper used by match classification. */
function tokenMatches(q: string, c: string): boolean {
  return tokenMatchStrength(q, c) > 0;
}

export interface QueryAnalysis {
  normalized: string;
  /** Stripped of quantities, prep words, stop words and expanded shorthands — ideal for DB recall & clean phrase matching. */
  cleanQuery: string;
  /** Food words that identify what was eaten (no flavour, brand, diet, size, prep-state or stop words). */
  head: string[];
  /** Flavour / inclusion words. */
  flavor: string[];
  /** Brand / retailer / marketing / diet / size words. */
  qualifiers: string[];
  /** The head noun — the last food word of the phrase (`chocolate mini croissants` → `croissants`). */
  headNoun: string | null;
}

export function analyzeFoodQuery(text: string): QueryAnalysis {
  const normalized = normalizeFoodText(stripFoodAnnotations(text));
  const rawTokens = normalized.split(' ').filter(Boolean);
  const tokens: string[] = [];
  for (let i = 0; i < rawTokens.length; i++) {
    const t = rawTokens[i]!;
    if (INLINE_QTY_UNIT_RE.test(t)) continue;
    const prev = rawTokens[i - 1];
    if (/^\d+(?:\.\d+)?$/.test(prev ?? '') && QUERY_UNIT_WORDS.has(t)) continue;
    // Bare quantities are dropped, but a fat/percentage spec (`2%` → `2 pct`, `0%`) identifies the product and stays.
    if (/^\d+(?:\.\d+)?$/.test(t) && rawTokens[i + 1] !== 'pct') continue;
    const expanded = SHORTHAND_SYNONYMS[t];
    if (expanded) tokens.push(...expanded);
    else tokens.push(t);
  }
  const head: string[] = [];
  const flavor: string[] = [];
  const qualifiers: string[] = [];
  const cleanTokens: string[] = [];
  tokens.forEach((t, i) => {
    if (/^\d+(?:\.\d+)?$/.test(t)) {
      // Percentage spec: kept in the clean phrase for recall/exact matching, not treated as a food word.
      if (tokens[i + 1] === 'pct') cleanTokens.push(t, 'pct');
      return;
    }
    if (FALLBACK_STOP_WORDS.has(t) || STATE_WORDS[t]) return;
    cleanTokens.push(t);
    const prev = tokens[i - 1];
    const next = tokens[i + 1];
    if (DIET_NUTRIENT.has(t) && ((prev && DIET_MODIFIER.has(prev)) || (next && DIET_MODIFIER.has(next)))) {
      qualifiers.push(t);
      return;
    }
    if (QUALIFIER_WORDS.has(t)) qualifiers.push(t);
    else if (FLAVOR_WORDS.has(t)) flavor.push(t);
    else head.push(t);
  });
  // A bare flavour phrase ("chocolate", "strawberries") names the food itself.
  const core = head.length ? head : flavor;
  return {
    normalized,
    cleanQuery: cleanTokens.join(' '),
    head: [...new Set(core)],
    flavor: head.length ? [...new Set(flavor)] : [],
    qualifiers: [...new Set(qualifiers)],
    headNoun: core.at(-1) ?? null,
  };
}

function candidateTokens(food: Pick<FoodRecord, 'name' | 'brand'>): string[] {
  return normalizeFoodText(`${food.name} ${food.brand ?? ''}`).split(' ').filter(Boolean);
}

const tokenSet = (tokens: readonly string[]) => [...new Set(tokens.filter((t) => !FALLBACK_STOP_WORDS.has(t)))].sort().join(' ');

/**
 * Classifies one candidate against the query. `null` = reject: the only shared words are flavour/brand/marketing
 * qualifiers (`chocolate` ≠ `croissant`, `light` ≠ `tuna`), so the food is unrelated and must never be suggested.
 */
export function classifyFoodMatch(query: QueryAnalysis, food: Pick<FoodRecord, 'name' | 'brand'>): MatchInfo | null {
  const cand = candidateTokens(food);
  const has = (t: string) => cand.some((c) => tokenMatches(t, c));
  const queryTokens = query.normalized.split(' ').filter(Boolean);
  const nameTokens = normalizeFoodText(food.name).split(' ').filter(Boolean);
  const cleanTokens = query.cleanQuery ? query.cleanQuery.split(' ').filter(Boolean) : [];
  if (
    tokenSet(queryTokens) === tokenSet(cand) ||
    tokenSet(queryTokens) === tokenSet(nameTokens) ||
    (cleanTokens.length > 0 && (tokenSet(cleanTokens) === tokenSet(cand) || tokenSet(cleanTokens) === tokenSet(nameTokens)))
  ) {
    return { match_quality: 'exact', missing_brand_or_product: false };
  }
  const missingQualifiers = query.qualifiers.filter((t) => !has(t));
  const missingFlavor = query.flavor.filter((t) => !has(t));
  if (!query.head.length) {
    // Only brand / marketing words ("Light + Fit"): the product line itself must match.
    if (query.qualifiers.length && !missingQualifiers.length) return { match_quality: 'strong', missing_brand_or_product: false };
    return null;
  }
  const core = query.head;
  const matchedCore = core.filter(has);
  if (!matchedCore.length) {
    const sharesQualifier = [...query.flavor, ...query.qualifiers].some(has);
    if (sharesQualifier) return null;
    return {
      match_quality: 'ambiguous',
      missing_brand_or_product: query.qualifiers.length > 0,
      substitute_reason: `Only a fuzzy text match for "${core.join(' ')}"`,
    };
  }
  if (query.headNoun && !has(query.headNoun)) {
    return {
      match_quality: 'ambiguous',
      missing_brand_or_product: missingQualifiers.length > 0 || missingFlavor.length > 0,
      substitute_reason: `Shares "${matchedCore.join(' ')}" but is not a "${query.headNoun}"`,
    };
  }
  const missingCore = core.filter((t) => !has(t));
  if (!missingCore.length && !missingQualifiers.length && !missingFlavor.length) {
    return { match_quality: 'strong', missing_brand_or_product: false };
  }
  const missing = [...missingQualifiers, ...missingFlavor, ...missingCore];
  return {
    match_quality: 'generic_fallback',
    missing_brand_or_product: true,
    substitute_reason: `Generic ${query.headNoun ?? 'food'} — the catalogue entry lacks "${missing.join(' ')}"; confirm or pick the exact product`,
  };
}

const QUALITY_RANK: Record<MatchInfo['match_quality'], number> = { exact: 0, strong: 1, generic_fallback: 2, ambiguous: 3 };
/** Score ceilings keep non-strong matches below the automatic-resolution threshold (0.5). */
const QUALITY_CEILING: Record<MatchInfo['match_quality'], number> = { exact: 1, strong: 1, generic_fallback: 0.44, ambiguous: 0.4 };

export interface PersonalHistoryStats {
  activeUses: number;
  uses7d: number;
  uses30d: number;
  slotUses: number;
  lastLoggedAt: Date | null;
  lastGrams: number | null;
  typicalGrams: number | null;
}

/**
 * Computes a bounded personal-history ranking boost in `[0, 0.26]` from active (non-deleted) meal history:
 * exponential recency decay (14-day half-life), logarithmic log count, 7d/30d habit weight, and meal-slot affinity.
 * Future timestamps are clamped to 0 days ago. History never overrides `MatchQuality` safety ceilings.
 */
export function computePersonalHistoryBoost(
  history: PersonalHistoryStats | null | undefined,
  opts: { now?: Date; mealSlot?: MealSlot | null } = {},
): number {
  if (!history || history.activeUses <= 0) return 0;
  const nowMs = (opts.now ?? new Date()).getTime();
  const lastMs = history.lastLoggedAt ? history.lastLoggedAt.getTime() : nowMs;
  const daysSince = Math.max(0, (nowMs - lastMs) / 86_400_000);
  const recency = Math.exp(-Math.LN2 * (daysSince / 14));
  const freq = Math.min(1, Math.log1p(history.activeUses) / Math.log1p(25));
  const habit = Math.min(1, Math.log1p(Math.max(0, history.uses7d) * 2 + Math.max(0, history.uses30d) * 0.5) / Math.log1p(15));
  const slotAffinity =
    opts.mealSlot && history.slotUses > 0
      ? Math.min(1, (history.slotUses / history.activeUses) * Math.min(1, history.slotUses / 2))
      : 0;
  return round(Math.min(0.26, 0.1 * recency + 0.08 * freq + 0.04 * habit + 0.04 * slotAffinity), 4);
}

/**
 * Scores one candidate food in `[0, QUALITY_CEILING[match_quality]]` combining lexical match precision, phrase prefix
 * alignment, conciseness, PG FTS/trigram similarity, prep-state match, personal history boost, ownership & data completeness.
 */
export function scoreFoodCandidate(params: {
  analysis: QueryAnalysis;
  food: Pick<FoodRecord, 'name' | 'brand' | 'kind' | 'preparationState' | 'verification' | 'completenessPct'>;
  match: MatchInfo;
  method?: RankedFoodMethod;
  pgScore?: number;
  pgTs?: boolean;
  wantedPrepState?: PrepState | null;
  history?: PersonalHistoryStats | null;
  mealSlot?: MealSlot | null;
  now?: Date;
}): number {
  const { analysis, food, match } = params;
  const cand = candidateTokens(food);
  const nameNorm = normalizeFoodText(food.name);
  const queryTerms = [...analysis.head, ...analysis.flavor, ...analysis.qualifiers];
  const lexical = queryTerms.length
    ? queryTerms.reduce((sum, qt) => sum + Math.max(0, ...cand.map((ct) => tokenMatchStrength(qt, ct))), 0) / queryTerms.length
    : 0.5;
  const matchedCandCount = cand.filter((ct) => queryTerms.some((qt) => tokenMatches(qt, ct))).length;
  const conciseness = matchedCandCount / Math.max(cand.length, 1);
  const prefixBonus = analysis.cleanQuery && nameNorm.startsWith(analysis.cleanQuery) ? 0.08 : 0;
  const pgSignal = Math.max(0, Math.min(1, (params.pgScore ?? 0) * 0.65 + (params.pgTs ? 0.35 : 0)));

  let s = 0.42 * lexical + 0.16 * pgSignal + 0.12 * conciseness + prefixBonus;
  const wanted = params.wantedPrepState ?? null;
  if (wanted) {
    const st = food.preparationState;
    const prepOk = st === wanted || (wanted === 'raw' && st === 'dry') || (wanted === 'dry' && st === 'raw');
    s += prepOk ? 0.14 : -0.2;
  }
  if (food.kind === 'recipe' || food.kind === 'user_custom') s += 0.03;
  if (food.verification === 'authoritative' || food.verification === 'label_verified' || food.verification === 'user') s += 0.015;
  if (food.completenessPct >= 80) s += 0.015;
  s += computePersonalHistoryBoost(params.history, { now: params.now, mealSlot: params.mealSlot });

  const ceiling = params.method === 'token_overlap' ? Math.min(0.44, QUALITY_CEILING[match.match_quality]) : QUALITY_CEILING[match.match_quality];
  const floor = match.match_quality === 'exact' ? 0.9 : 0;
  return round(Math.max(floor, Math.min(ceiling, s)), 3);
}

type RankedFoodMethod = 'fulltext' | 'trigram' | 'token_overlap';

export interface RankedFood {
  food: FoodRecord;
  score: number;
  method: RankedFoodMethod;
  match: MatchInfo;
  history: PersonalHistoryStats | null;
}

/** Candidate foods for free text, best first. `score` ∈ [0,1]. Unrelated qualifier-only overlaps are dropped. */
export async function rankFoods(
  tx: UserTx,
  text: string,
  opts: { limit?: number; prepState?: PrepState | null; sources?: readonly ('user' | 'usda' | 'open_food_facts')[]; mealSlot?: MealSlot | null; now?: Date } = {},
): Promise<RankedFood[]> {
  const analysis = analyzeFoodQuery(text);
  const q = analysis.normalized;
  if (!q) return [];
  const qRecall = analysis.cleanQuery || q;
  const limit = opts.limit ?? 10;
  const sources = opts.sources ?? null;
  const now = opts.now ?? new Date();
  const headTokens = analysis.head.filter((t) => t.length >= 2);
  const tokenPrefixPatterns = headTokens.map((t) => `%${t.length >= 5 ? t.slice(0, 4) : t}%`);
  const visibleFoods = `FROM foods f
       JOIN food_nutrients fn ON fn.food_id = f.id AND fn.is_current
       JOIN food_sources fs ON fs.id = fn.food_source_id
       LEFT JOIN user_history uh ON uh.food_id = f.id
      WHERE (f.user_id IS NULL OR f.user_id = $1) AND f.archived_at IS NULL AND f.merged_into_food_id IS NULL
        AND ($4::text[] IS NULL OR (CASE WHEN fs.source_type LIKE 'usda%' THEN 'usda' WHEN fs.source_type = 'open_food_facts' THEN 'open_food_facts' ELSE 'user' END) = ANY($4::text[]))`;
  const { rows } = await tx.query<ScoredRow>(
    `WITH user_history AS (
       SELECT i.food_id,
              count(*)::int AS active_uses,
              count(*) FILTER (WHERE e.logged_at >= $6::timestamptz - interval '7 days')::int AS uses_7d,
              count(*) FILTER (WHERE e.logged_at >= $6::timestamptz - interval '30 days')::int AS uses_30d,
              count(*) FILTER (WHERE $7::text IS NOT NULL AND e.meal_slot = $7::text)::int AS slot_uses,
              max(e.logged_at) AS last_logged_at,
              (array_agg(i.grams ORDER BY e.logged_at DESC, i.created_at DESC))[1] AS last_grams,
              percentile_cont(0.5) WITHIN GROUP (ORDER BY i.grams)::float8 AS median_grams
         FROM meal_entry_items i
         JOIN meal_entries e ON e.id = i.meal_entry_id AND e.user_id = i.user_id
        WHERE i.user_id = $1 AND i.status = 'active' AND e.status = 'active' AND i.food_id IS NOT NULL
        GROUP BY i.food_id
     )
     SELECT f.id, f.preparation_state, f.kind,
            GREATEST(
              similarity(f.search_text, $2),
              word_similarity($2, f.search_text),
              similarity(f.search_text, $3),
              word_similarity($3, f.search_text)
            )::float8 AS score,
            (
              f.search_tsv @@ plainto_tsquery('simple', $2)
              OR f.search_tsv @@ plainto_tsquery('simple', $3)
              OR to_tsvector('simple', f.search_text) @@ plainto_tsquery('simple', $3)
            ) AS ts,
            coalesce(uh.active_uses, 0)::int AS uses,
            coalesce(uh.uses_7d, 0)::int AS uses_7d,
            coalesce(uh.uses_30d, 0)::int AS uses_30d,
            coalesce(uh.slot_uses, 0)::int AS slot_uses,
            uh.last_logged_at,
            uh.last_grams,
            uh.median_grams
       ${visibleFoods}
        AND (
          f.search_tsv @@ plainto_tsquery('simple', $2)
          OR f.search_tsv @@ plainto_tsquery('simple', $3)
          OR to_tsvector('simple', f.search_text) @@ plainto_tsquery('simple', $3)
          OR f.search_text ILIKE '%' || $2 || '%'
          OR f.search_text ILIKE '%' || $3 || '%'
          OR word_similarity($2, f.search_text) > 0.32
          OR word_similarity($3, f.search_text) > 0.32
          OR similarity(f.search_text, $3) > 0.25
          OR (cardinality($8::text[]) > 0 AND f.search_text ILIKE ANY($8::text[]))
        )
      ORDER BY ts DESC, (coalesce(uh.active_uses, 0) > 0) DESC, score DESC, length(f.name) ASC, f.id
      LIMIT $5`,
    [tx.userId, q, qRecall, sources, Math.max(limit * 6, 50), now.toISOString(), opts.mealSlot ?? null, tokenPrefixPatterns],
  );
  const rawById = new Map<string, { score: number; method: RankedFoodMethod; history: PersonalHistoryStats | null }>();
  const top: { id: string; score: number; method: RankedFoodMethod }[] = [];
  for (const r of rows) {
    const uses = Number(r.uses) || 0;
    const history: PersonalHistoryStats | null = uses > 0 ? {
      activeUses: uses,
      uses7d: Number(r.uses_7d) || 0,
      uses30d: Number(r.uses_30d) || 0,
      slotUses: Number(r.slot_uses) || 0,
      lastLoggedAt: r.last_logged_at ? new Date(r.last_logged_at) : null,
      lastGrams: toNum(r.last_grams as string | number | null),
      typicalGrams: toNum(r.median_grams as string | number | null),
    } : null;
    const method: RankedFoodMethod = r.ts ? 'fulltext' : 'trigram';
    rawById.set(r.id, { score: Number(r.score) || 0, method, history });
    top.push({ id: r.id, score: Number(r.score) || 0, method });
  }
  // Fallback suggestions share a *food* word only — never a flavour/brand/marketing qualifier ("light" ≠ tuna).
  const tokens = analysis.head.filter((token) => token.length >= 3);
  if (rows.length < 3 && top.length < Math.max(limit * 2, 16) && tokens.length >= 1 && qRecall.split(' ').length >= 2) {
    const fallback = await tx.query<{ id: string; similarity: number; token_matches: number }>(
      `SELECT f.id, GREATEST(similarity(f.search_text, $2), similarity(f.search_text, $3))::float8 AS similarity,
              (SELECT count(*)::int FROM unnest($5::text[]) AS t(token)
                WHERE t.token = ANY(tsvector_to_array(f.search_tsv))) AS token_matches
         ${visibleFoods.replace('LEFT JOIN user_history uh ON uh.food_id = f.id', '')}
          AND f.search_tsv @@ to_tsquery('simple', $6) AND NOT (f.id = ANY($7::uuid[]))
        ORDER BY token_matches DESC, similarity DESC, length(f.name) ASC, f.id
        LIMIT $8`,
      [tx.userId, q, qRecall, sources, tokens, tokens.map(tsLexeme).join(' | '), top.map((hit) => hit.id), Math.max(limit * 2, 16) - top.length],
    );
    for (const row of fallback.rows) {
      const score = (row.token_matches + row.similarity) / (tokens.length + 1);
      rawById.set(row.id, { score, method: 'token_overlap', history: null });
      top.push({ id: row.id, score, method: 'token_overlap' });
    }
  }
  const foods = await loadFoods(tx, top.map((t) => t.id));
  const out = top.flatMap((t): RankedFood[] => {
    const food = foods.get(t.id);
    if (!food) return [];
    const match = classifyFoodMatch(analysis, food);
    if (!match) return [];
    const meta = rawById.get(t.id);
    const score = scoreFoodCandidate({
      analysis,
      food,
      match,
      method: t.method,
      pgScore: meta?.score ?? t.score,
      pgTs: t.method === 'fulltext',
      wantedPrepState: opts.prepState ?? null,
      history: meta?.history ?? null,
      mealSlot: opts.mealSlot ?? null,
      now,
    });
    return [{ food, score, method: t.method, match, history: meta?.history ?? null }];
  });
  out.sort(
    (a, b) =>
      QUALITY_RANK[a.match.match_quality] - QUALITY_RANK[b.match.match_quality] ||
      b.score - a.score ||
      (b.history?.activeUses ?? 0) - (a.history?.activeUses ?? 0) ||
      a.food.name.length - b.food.name.length ||
      a.food.id.localeCompare(b.food.id),
  );
  return out.slice(0, limit);
}

/** A plain-word lexeme safe inside `to_tsquery('simple', …)` (letters/digits only, quoted). */
function tsLexeme(token: string): string {
  return `'${token.replace(/[^\p{L}\p{N}]/gu, '')}'`;
}

export interface ResolvedText {
  food: FoodRecord;
  method: 'user_alias' | 'agent_search' | 'recent';
  confidence: number;
  aliasDefaultGrams: number | null;
  candidates: { food: FoodRecord; score: number; match?: MatchInfo }[];
  ambiguous: boolean;
  /** How well `food` matches the text; anything other than exact/strong is always `ambiguous`. */
  matchQuality: MatchInfo['match_quality'];
  missingBrandOrProduct: boolean;
  substituteReason?: string;
}

function aliasPhraseCandidates(normalized: string): string[] {
  const candidates = new Set([normalized]);
  for (const phrase of candidates) {
    const leading = phrase.replace(/^(?:my|the|a|an|usual|regular|normal|daily|everyday)\b\s*/, '');
    const trailing = phrase.replace(/\s+(?:my|usual)$/, '');
    if (leading) candidates.add(leading);
    if (trailing) candidates.add(trailing);
  }
  return [...candidates].sort((a, b) => b.length - a.length);
}

/** Alias → search resolution for a free-text food phrase (quantity already removed). */
export async function resolveFoodText(tx: UserTx, text: string, prepState?: PrepState | null): Promise<ResolvedText | null> {
  const normalized = normalizeFoodText(text);
  if (!normalized) return null;
  const alias = await tx.query<{ food_id: string; default_grams: string | null; default_preparation_state: PrepState | null; id: string }>(
    `SELECT a.id, a.food_id, a.default_grams, a.default_preparation_state
       FROM user_food_aliases a JOIN foods f ON f.id = a.food_id AND f.archived_at IS NULL
      WHERE a.user_id = $1 AND a.alias_normalized = ANY($2::text[]) AND (f.user_id IS NULL OR f.user_id = $1)
      ORDER BY length(a.alias_normalized) DESC, array_position($2::text[], a.alias_normalized)
      LIMIT 1`,
    [tx.userId, aliasPhraseCandidates(normalized)],
  );
  const a = alias.rows[0];
  if (a) {
    const target = (await loadFoods(tx, [a.food_id], false)).get(a.food_id);
    if (target) {
      const state = prepState ?? a.default_preparation_state;
      const food = state && state !== target.preparationState && target.kind !== 'recipe'
        ? (await findStateSibling(tx, target, state)) ?? target
        : target;
      await tx.query(`UPDATE user_food_aliases SET use_count = use_count + 1, last_used_at = now() WHERE id = $1 AND user_id = $2`, [a.id, tx.userId]);
      const match: MatchInfo = { match_quality: 'exact', missing_brand_or_product: false };
      return {
        food, method: 'user_alias', confidence: 0.98, aliasDefaultGrams: a.default_grams === null ? null : Number(a.default_grams),
        candidates: [{ food, score: 1, match }], ambiguous: false, matchQuality: 'exact', missingBrandOrProduct: false,
      };
    }
  }
  const state = prepState ?? detectPrepState(text);
  let ranked = await rankFoods(tx, text, { limit: 5, prepState: state });
  const isStrong = (r: RankedFood | undefined) => r !== undefined && r.method !== 'token_overlap' && (r.match.match_quality === 'exact' || r.match.match_quality === 'strong');
  if (!isStrong(ranked[0])) {
    const stripped = stripPrepWords(text);
    if (stripped && stripped !== normalized) {
      const strippedRanked = await rankFoods(tx, stripped, { limit: 5, prepState: state });
      if (strippedRanked.length && (!ranked.length || isStrong(strippedRanked[0]))) ranked = strippedRanked;
    }
  }
  const best = ranked[0];
  if (!best) return null;
  const second = ranked[1];
  // Never auto-pick a substitute: generic fallbacks / partial matches always need a user or agent decision.
  const ambiguous =
    !isStrong(best) ||
    best.score < 0.5 ||
    (!state && second !== undefined && isStrong(second) && second.score > best.score - 0.04 && second.food.preparationState !== best.food.preparationState);
  return {
    food: best.food,
    method: 'agent_search',
    confidence: round(Math.min(0.99, best.score), 3),
    aliasDefaultGrams: null,
    candidates: ranked.map((r) => ({ food: r.food, score: r.score, match: r.match })),
    ambiguous,
    matchQuality: best.match.match_quality,
    missingBrandOrProduct: best.match.missing_brand_or_product,
    ...(best.match.substitute_reason ? { substituteReason: best.match.substitute_reason } : {}),
  };
}

/** Foods differing only by preparation state (rice cooked ↔ rice raw/dry, chicken roasted ↔ raw). */
export async function findStateSibling(tx: UserTx, food: FoodRecord, target: PrepState): Promise<FoodRecord | null> {
  if (food.preparationState === target) return food;
  const base = stripPrepWords(food.name.replace(/\b(roasted|boiled|baked|grilled|steamed|pan browned|pan-browned|dry heat|fried|regular)\b/gi, ' '));
  const states = target === 'raw' ? ['raw', 'dry'] : target === 'dry' ? ['dry', 'raw'] : [target];
  const { rows } = await tx.query<{ id: string; score: number }>(
    `SELECT f.id, similarity(f.search_text, $2)::float8 AS score
       FROM foods f JOIN food_nutrients fn ON fn.food_id = f.id AND fn.is_current
      WHERE (f.user_id IS NULL OR f.user_id = $1) AND f.archived_at IS NULL AND f.id <> $4
        AND f.preparation_state = ANY($3::text[]) AND similarity(f.search_text, $2) > 0.3
      ORDER BY score DESC LIMIT 1`,
    [tx.userId, base, states, food.id],
  );
  const hit = rows[0];
  return hit ? loadFood(tx, hit.id) : null;
}

function toSearchHit(
  food: FoodRecord,
  score: number,
  method: FoodSearchResultT['match']['method'],
  userId: string,
  defaultPortion: { label: string; grams: number } | null,
  match?: MatchInfo,
  history?: PersonalHistoryStats | null,
): FoodSearchHit {
  return {
    food_id: food.id,
    name: food.name,
    brand: food.brand,
    kind: food.kind,
    preparation_state: food.preparationState as PrepState,
    verification: food.verification as FoodSearchResultT['verification'],
    ...(food.kind === 'user_custom' ? { is_estimated: food.derivation === 'imputed' } : {}),
    source: sourceRefFromFood(food),
    per_100g: {
      energy_kcal: food.per100.energy_kcal,
      protein_g: food.per100.protein_g,
      carbohydrate_g: food.per100.carbohydrate_g,
      fat_g: food.per100.fat_g,
    },
    completeness_core_pct: food.completenessPct,
    default_portion: defaultPortion ? { label: defaultPortion.label, gram_weight: defaultPortion.grams } : null,
    match: { method, score: Math.max(0, Math.min(1, score)) },
    ...(food.source.isUntrustedText ? { untrusted_text: true } : {}),
    recipe_id: food.recipeId,
    is_owned_by_user: food.userId === userId,
    default_portion_grams: defaultPortion?.grams ?? null,
    ...(history && history.activeUses > 0
      ? {
          history: {
            use_count: history.activeUses,
            last_logged_at: (history.lastLoggedAt ?? new Date()).toISOString(),
            last_grams: history.lastGrams === null ? null : round(history.lastGrams, 1),
            typical_grams: history.typicalGrams === null ? null : round(history.typicalGrams, 1),
          },
        }
      : {}),
    ...(match
      ? {
          match_quality: match.match_quality,
          missing_brand_or_product: match.missing_brand_or_product,
          ...(match.substitute_reason ? { substitute_reason: match.substitute_reason } : {}),
        }
      : {}),
  };
}

export const FoodSearchQuery = z.object({
  q: z.string().trim().min(1).max(200).optional(),
  barcode: z.string().regex(/^[0-9]{8,14}$/).optional(),
  preparation_state: z.enum(['raw', 'cooked', 'dry', 'as_packaged', 'prepared', 'unspecified']).optional(),
  limit: z.coerce.number().int().min(1).max(25).default(10),
  sources: z.array(z.enum(['user', 'usda', 'open_food_facts'])).optional(),
  meal_slot: MealSlotSchema.optional(),
  include_external: z.boolean().optional(),
});
export type FoodSearchQuery = z.infer<typeof FoodSearchQuery>;

export interface FoodSearchResponse {
  results: FoodSearchHit[];
  warnings: Warning[];
  offline: boolean;
  /**
   * Match metadata for `results`, in the same order (kept beside the hits so each hit still validates against the
   * strict `FoodSearchResult` tool contract). Absent for recent/custom listings.
   */
  matches?: ({ food_id: string } & MatchInfo)[];
  /** Overall match: best of `matches`, or `unresolved` when nothing in the catalogue matches. */
  match_quality?: MatchQuality;
  /**
   * Read-only candidates from connected external catalogues (USDA FDC / Open Food Facts), offered only when the
   * local catalogue has no exact/strong match (or `include_external: true`). Never auto-logged; they carry no local `food_id`.
   */
  external_candidates?: ExternalFoodCandidate[];
}

export interface ExternalFoodCandidate {
  source: 'usda' | 'open_food_facts';
  external_id: string;
  name: string;
  brand: string | null;
  barcode: string | null;
  data_type: string | null;
  license: 'cc0' | 'odbl';
  attribution: string;
  per_100g: { energy_kcal: number | null; protein_g: number | null; carbohydrate_g: number | null; fat_g: number | null };
  match_quality: MatchInfo['match_quality'];
  missing_brand_or_product: boolean;
  substitute_reason?: string;
  read_only: true;
  untrusted_text: boolean;
}

async function loadFoodHistoryMap(tx: UserTx, foodIds: readonly string[], mealSlot?: MealSlot | null): Promise<Map<string, PersonalHistoryStats>> {
  const out = new Map<string, PersonalHistoryStats>();
  const unique = [...new Set(foodIds)];
  if (!unique.length) return out;
  const { rows } = await tx.query<{
    food_id: string;
    active_uses: number;
    uses_7d: number;
    uses_30d: number;
    slot_uses: number;
    last_logged_at: Date;
    last_grams: string | number | null;
    median_grams: string | number | null;
  }>(
    `SELECT i.food_id,
            count(*)::int AS active_uses,
            count(*) FILTER (WHERE e.logged_at >= now() - interval '7 days')::int AS uses_7d,
            count(*) FILTER (WHERE e.logged_at >= now() - interval '30 days')::int AS uses_30d,
            count(*) FILTER (WHERE $3::text IS NOT NULL AND e.meal_slot = $3::text)::int AS slot_uses,
            max(e.logged_at) AS last_logged_at,
            (array_agg(i.grams ORDER BY e.logged_at DESC, i.created_at DESC))[1] AS last_grams,
            percentile_cont(0.5) WITHIN GROUP (ORDER BY i.grams)::float8 AS median_grams
       FROM meal_entry_items i
       JOIN meal_entries e ON e.id = i.meal_entry_id AND e.user_id = i.user_id
      WHERE i.user_id = $1 AND i.status = 'active' AND e.status = 'active' AND i.food_id = ANY($2::uuid[])
      GROUP BY i.food_id`,
    [tx.userId, unique, mealSlot ?? null],
  );
  for (const r of rows) {
    out.set(r.food_id, {
      activeUses: Number(r.active_uses) || 0,
      uses7d: Number(r.uses_7d) || 0,
      uses30d: Number(r.uses_30d) || 0,
      slotUses: Number(r.slot_uses) || 0,
      lastLoggedAt: r.last_logged_at ? new Date(r.last_logged_at) : null,
      lastGrams: toNum(r.last_grams),
      typicalGrams: toNum(r.median_grams),
    });
  }
  return out;
}

async function searchLocal(tx: UserTx, q: FoodSearchQuery, now: Date): Promise<FoodSearchHit[]> {
  if (q.barcode) {
    const { rows } = await tx.query<{ id: string }>(
      `SELECT f.id FROM foods f WHERE f.barcode_gtin = $2 AND (f.user_id IS NULL OR f.user_id = $1) AND f.archived_at IS NULL ORDER BY f.user_id NULLS LAST LIMIT 5`,
      [tx.userId, q.barcode],
    );
    const ids = rows.map((r) => r.id);
    const [foods, portions, histMap] = await Promise.all([loadFoods(tx, ids), loadPortions(tx, ids), loadFoodHistoryMap(tx, ids, q.meal_slot)]);
    return [...foods.values()].map((f) => {
      const def = (portions.get(f.id) ?? []).find((p) => p.isDefault) ?? null;
      return toSearchHit(f, 1, 'barcode', tx.userId, def ? { label: def.label, grams: def.gramWeight } : null, { match_quality: 'exact', missing_brand_or_product: false }, histMap.get(f.id) ?? null);
    });
  }
  const text = stripFoodAnnotations(q.q ?? '');
  const hits: FoodSearchHit[] = [];
  const seen = new Set<string>();
  const alias = await tx.query<{ food_id: string; alias_text: string; alias_normalized: string; similarity: number }>(
    `SELECT food_id, alias_text, alias_normalized, similarity(alias_normalized, $2)::float8 AS similarity
       FROM user_food_aliases WHERE user_id = $1 AND (alias_normalized = $2 OR alias_normalized % $2) ORDER BY similarity(alias_normalized, $2) DESC LIMIT 3`,
    [tx.userId, normalizeFoodText(text)],
  );
  const aliasIds = alias.rows.map((r) => r.food_id);
  const [aliasFoods, aliasHist] = await Promise.all([loadFoods(tx, aliasIds, false), loadFoodHistoryMap(tx, aliasIds, q.meal_slot)]);
  const ranked = await rankFoods(tx, text, {
    limit: q.limit,
    prepState: q.preparation_state ?? detectPrepState(text),
    ...(q.sources ? { sources: q.sources } : {}),
    mealSlot: q.meal_slot ?? null,
    now,
  });
  const portions = await loadPortions(tx, [...aliasFoods.keys(), ...ranked.map((r) => r.food.id)]);
  const defaultOf = (id: string) => {
    const p = (portions.get(id) ?? []).find((x) => x.isDefault) ?? null;
    return p ? { label: p.label, grams: p.gramWeight } : null;
  };
  const rankOf = new Map<FoodSearchHit, number>();
  for (const a of alias.rows) {
    const f = aliasFoods.get(a.food_id);
    if (!f || seen.has(f.id)) continue;
    const m = classifyAliasMatch(text, a, f);
    if (!m) continue;
    seen.add(f.id);
    const hit = toSearchHit(f, m.score, 'alias', tx.userId, defaultOf(f.id), m.match, aliasHist.get(f.id) ?? null);
    rankOf.set(hit, QUALITY_RANK[m.match.match_quality]);
    hits.push(hit);
  }
  for (const r of ranked) {
    if (seen.has(r.food.id)) continue;
    seen.add(r.food.id);
    const hit = toSearchHit(r.food, r.score, r.method === 'token_overlap' ? 'fulltext' : r.method, tx.userId, defaultOf(r.food.id), r.match, r.history);
    rankOf.set(hit, QUALITY_RANK[r.match.match_quality]);
    hits.push(hit);
  }
  // Stable: exact aliases first, fuzzy alias hits sit with the other ambiguous candidates instead of ahead of strong matches.
  hits.sort((a, b) => (rankOf.get(a) ?? 3) - (rankOf.get(b) ?? 3) || b.match.score - a.match.score);
  return hits.slice(0, q.limit);
}

/**
 * A saved alias hit. Only a true normalised equality is `exact` (score 1); a fuzzy pg_trgm (`%`) neighbour is capped at
 * `ambiguous` below the auto-resolution threshold so it never masquerades as the named food or suppresses external
 * suggestions. Fuzzy neighbours unrelated to both the alias text and the food (qualifier-only overlaps) are dropped.
 */
export function classifyAliasMatch(
  queryText: string,
  alias: { alias_text: string; alias_normalized?: string | null; similarity?: number | null },
  food: Pick<FoodRecord, 'name' | 'brand'>,
): { score: number; match: MatchInfo } | null {
  const normalizedQuery = normalizeFoodText(queryText);
  const normalizedAlias = alias.alias_normalized ?? normalizeFoodText(alias.alias_text);
  if (normalizedQuery && normalizedAlias === normalizedQuery) return { score: 1, match: { match_quality: 'exact', missing_brand_or_product: false } };
  const analysis = analyzeFoodQuery(queryText);
  const related = classifyFoodMatch(analysis, { name: alias.alias_text, brand: null }) ?? classifyFoodMatch(analysis, food);
  if (!related) return null;
  const similarity = typeof alias.similarity === 'number' && Number.isFinite(alias.similarity) ? alias.similarity : QUALITY_CEILING.ambiguous;
  return {
    score: round(Math.max(0, Math.min(QUALITY_CEILING.ambiguous, similarity)), 3),
    match: {
      match_quality: 'ambiguous',
      missing_brand_or_product: related.missing_brand_or_product,
      substitute_reason: `Close to your alias "${alias.alias_text}", not an exact match; confirm or pick the food`,
    },
  };
}

/** Persist a normalised OFF product into the ODbL runtime cache (global, attribution-encumbered). */
async function persistOffFood(tx: SystemTx, food: NormalizedFood, now: Date): Promise<string> {
  const existing = await tx.query<{ food_id: string }>(
    `SELECT food_id FROM food_sources WHERE source_type = 'open_food_facts' AND external_id = $1 ORDER BY fetched_at DESC LIMIT 1`,
    [food.externalId],
  );
  if (existing.rows[0]) return existing.rows[0].food_id;
  const foodId = uuidv7();
  const sourceId = uuidv7();
  await tx.query(
    `INSERT INTO foods (id, user_id, kind, name, brand_name, search_text, preparation_state, barcode_gtin, verification, primary_source_id)
     VALUES ($1, NULL, 'branded', $2, $3, $4, $5, $6, 'community', $7)`,
    [foodId, food.name.slice(0, 300), food.brandName?.slice(0, 200) ?? null, normalizeFoodText(`${food.name} ${food.brandName ?? ''}`), food.preparationState, food.barcodeGtin, sourceId],
  );
  await tx.query(
    `INSERT INTO food_sources (id, food_id, user_id, source_type, license, external_id, source_version, source_published_at, fetched_at, cache_expires_at,
                               source_url, attribution_text, raw_payload, is_untrusted_text)
     VALUES ($1, $2, NULL, 'open_food_facts', 'odbl', $3, $4, $5, $6, $7, $8, $9, $10::jsonb, true)`,
    [sourceId, foodId, food.externalId, food.sourceVersion, food.sourcePublishedAt, now, offCacheExpiry(now), food.sourceUrl, food.attributionText, JSON.stringify(food.rawPayload)],
  );
  const cols = CORE_CODES.map((c) => c);
  await tx.query(
    `INSERT INTO food_nutrients (food_id, food_source_id, basis, ${cols.join(', ')}, energy_derivation, micronutrients, completeness_json, completeness_core_pct, derivation)
     VALUES ($1, $2, 'per_100g', ${cols.map((_, i) => `$${i + 3}`).join(', ')}, $${cols.length + 3}, $${cols.length + 4}::jsonb, $${cols.length + 5}::jsonb, $${cols.length + 6}, $${cols.length + 7})`,
    [
      foodId,
      sourceId,
      ...cols.map((c) => food.per100g[c]),
      food.energyDerivation,
      JSON.stringify(food.micronutrients),
      JSON.stringify(food.completeness),
      food.completeness.core_pct,
      food.derivation,
    ],
  );
  for (const [i, p] of food.portions.entries()) {
    const unitKey = p.unitKey.toLowerCase().replace(/[^a-z_]/g, '_').slice(0, 32) || 'serving';
    await tx.query(
      `INSERT INTO food_portions (food_id, food_source_id, label, unit_key, unit_quantity, gram_weight, preparation_state, is_default, source, sort_order)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'open_food_facts', $9)`,
      [foodId, sourceId, p.label.slice(0, 120), unitKey, p.unitQuantity || 1, p.gramWeight, food.preparationState, i === 0, i],
    );
  }
  return foodId;
}

/** Persist a normalised USDA FDC food into the CC0 global catalogue (idempotent by FDC ID). */
async function persistUsdaFood(tx: SystemTx, food: NormalizedFood, now: Date): Promise<string> {
  const existing = await tx.query<{ food_id: string }>(
    `SELECT food_id FROM food_sources WHERE source_type LIKE 'usda_%' AND external_id = $1 ORDER BY fetched_at DESC LIMIT 1`,
    [food.externalId],
  );
  if (existing.rows[0]) return existing.rows[0].food_id;
  const foodId = uuidv7();
  const sourceId = uuidv7();
  const verification = food.sourceType === 'usda_branded' ? 'label_verified' : 'authoritative';
  await tx.query(
    `INSERT INTO foods (id, user_id, kind, name, brand_name, search_text, preparation_state, barcode_gtin, verification, primary_source_id)
     VALUES ($1, NULL, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [foodId, food.kind, food.name.slice(0, 300), food.brandName?.slice(0, 200) ?? null, normalizeFoodText(`${food.name} ${food.brandName ?? ''}`), food.preparationState, food.barcodeGtin, verification, sourceId],
  );
  await tx.query(
    `INSERT INTO food_sources (id, food_id, user_id, source_type, license, external_id, source_version, source_published_at, fetched_at, cache_expires_at,
                               source_url, attribution_text, raw_payload, is_untrusted_text)
     VALUES ($1, $2, NULL, $3, 'cc0', $4, $5, $6, $7, NULL, $8, $9, $10::jsonb, $11)`,
    [sourceId, foodId, food.sourceType, food.externalId, food.sourceVersion, food.sourcePublishedAt, now, food.sourceUrl, food.attributionText, JSON.stringify(food.rawPayload), food.isUntrustedText],
  );
  const cols = CORE_CODES.map((c) => c);
  await tx.query(
    `INSERT INTO food_nutrients (food_id, food_source_id, basis, ${cols.join(', ')}, energy_derivation, micronutrients, completeness_json, completeness_core_pct, derivation)
     VALUES ($1, $2, 'per_100g', ${cols.map((_, i) => `$${i + 3}`).join(', ')}, $${cols.length + 3}, $${cols.length + 4}::jsonb, $${cols.length + 5}::jsonb, $${cols.length + 6}, $${cols.length + 7})`,
    [
      foodId,
      sourceId,
      ...cols.map((c) => food.per100g[c]),
      food.energyDerivation,
      JSON.stringify(food.micronutrients),
      JSON.stringify(food.completeness),
      food.completeness.core_pct,
      food.derivation,
    ],
  );
  for (const [i, p] of food.portions.entries()) {
    const unitKey = p.unitKey.toLowerCase().replace(/[^a-z_]/g, '_').slice(0, 32) || 'serving';
    await tx.query(
      `INSERT INTO food_portions (food_id, food_source_id, label, unit_key, unit_quantity, gram_weight, preparation_state, is_default, source, sort_order)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'usda', $9)`,
      [foodId, sourceId, p.label.slice(0, 120), unitKey, p.unitQuantity || 1, p.gramWeight, food.preparationState, i === 0, i],
    );
  }
  return foodId;
}

export const ImportExternalFoodInput = z.object({
  source: z.enum(['usda', 'open_food_facts']),
  external_id: z.string().trim().min(1).max(64),
});
export type ImportExternalFoodInput = z.infer<typeof ImportExternalFoodInput>;

/** Explicitly saves an external USDA FDC or Open Food Facts item into the shared global catalogue when the user chooses it. */
export async function importExternalFood(deps: AppDeps, ctx: ActorContext, input: ImportExternalFoodInput): Promise<FoodDetailDto> {
  if (ctx.actor !== 'user') throw Errors.forbidden('Only the signed-in user may import external catalogue foods');
  const now = deps.now();
  const cachedId = await deps.db.withSystemTransaction(async (stx) => {
    const { rows } = await stx.query<{ food_id: string }>(
      input.source === 'usda'
        ? `SELECT food_id FROM food_sources WHERE source_type LIKE 'usda_%' AND external_id = $1 ORDER BY fetched_at DESC LIMIT 1`
        : `SELECT food_id FROM food_sources WHERE source_type = 'open_food_facts' AND external_id = $1 ORDER BY fetched_at DESC LIMIT 1`,
      [input.external_id],
    );
    return rows[0]?.food_id ?? null;
  });
  let foodId = cachedId;
  if (!foodId) {
    let normalized: NormalizedFood | null = null;
    if (input.source === 'usda') {
      if (!deps.usda) throw Errors.validation('USDA FoodData Central is not configured on this instance', 'source');
      const fdcId = Number(input.external_id);
      if (!Number.isInteger(fdcId) || fdcId <= 0) throw Errors.validation('Invalid USDA FDC food id', 'external_id');
      normalized = await deps.usda.getFood(fdcId);
      foodId = await deps.db.withSystemTransaction((stx) => persistUsdaFood(stx, normalized!, now));
    } else {
      if (!deps.off) throw Errors.validation('Open Food Facts lookups are disabled on this instance', 'source');
      normalized = await deps.off.getProductByBarcode(input.external_id, now);
      if (!normalized) throw Errors.notFound('Open Food Facts product');
      foodId = await deps.db.withSystemTransaction((stx) => persistOffFood(stx, normalized!, now));
    }
  }
  return deps.db.withUserTransaction(ctx.userId, async (tx) => {
    await audit(tx, ctx, { action: 'food.imported', entityType: 'food', entityId: foodId!, metadata: { source: input.source, external_id: input.external_id } });
    return foodDetail(tx, foodId!);
  });
}

// ─────────────────────────────────────────── external catalogue candidates (read-only, fail-soft, cached)

const EXTERNAL_TTL_MS = 15 * 60_000;
const EXTERNAL_FAIL_TTL_MS = 60_000;
const EXTERNAL_CACHE_MAX = 200;
const EXTERNAL_DEADLINE_MS = 5_000;
type ExternalSource = ExternalFoodCandidate['source'];
type ExternalRaw = Omit<ExternalFoodCandidate, 'match_quality' | 'missing_brand_or_product' | 'substitute_reason'>;
const externalCache = new Map<string, { at: number; ok: boolean; rows: ExternalRaw[]; reason?: string }>();

/** Test seam: forget cached external results. */
export function clearExternalFoodCache(): void {
  externalCache.clear();
}

function withDeadline<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new FoodSourceError('UPSTREAM_ERROR', `timed out after ${ms} ms`)), ms);
  });
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
}

async function fetchExternal(deps: AppDeps, source: ExternalSource, query: string, limit: number): Promise<ExternalRaw[]> {
  const now = deps.now();
  if (source === 'usda') {
    const hits = await deps.usda!.searchFoods(query, { dataTypes: ['Foundation', 'SR Legacy', 'Branded'], pageSize: limit });
    return hits.map((h) => ({
      source, external_id: String(h.fdcId), name: h.description, brand: h.brandOwner, barcode: h.gtinUpc, data_type: h.dataType || null,
      license: 'cc0', attribution: USDA_ATTRIBUTION,
      per_100g: h.per100g ?? { energy_kcal: null, protein_g: null, carbohydrate_g: null, fat_g: null },
      read_only: true, untrusted_text: h.dataType === 'Branded',
    }));
  }
  const products = await deps.off!.searchFoods(query, limit, now);
  return products.map((p) => ({
    source, external_id: p.externalId, name: p.name, brand: p.brandName, barcode: p.barcodeGtin, data_type: null,
    license: 'odbl', attribution: p.attributionText,
    per_100g: { energy_kcal: p.per100g.energy_kcal, protein_g: p.per100g.protein_g, carbohydrate_g: p.per100g.carbohydrate_g, fat_g: p.per100g.fat_g },
    read_only: true, untrusted_text: true,
  }));
}

/**
 * Queries the connected external catalogues for read-only candidates. Every failure (offline, rate limit, timeout,
 * bad payload) degrades to a warning; results and failures are cached briefly per (source, query).
 */
async function externalCandidates(
  deps: AppDeps,
  q: FoodSearchQuery,
  warnings: Warning[],
): Promise<{ candidates: ExternalFoodCandidate[]; offline: boolean }> {
  const text = stripFoodAnnotations(q.q!);
  if (!text) return { candidates: [], offline: false };
  const analysis = analyzeFoodQuery(text);
  const wanted = (s: ExternalSource) => q.sources === undefined || q.sources.includes(s);
  const sources = ([['usda', deps.usda], ['open_food_facts', deps.off]] as const).filter(([s, client]) => client && wanted(s)).map(([s]) => s);
  if (!sources.length) return { candidates: [], offline: false };
  const limit = Math.min(q.limit, 5);
  let offline = false;
  const settled = await Promise.all(sources.map(async (source) => {
    const key = `${source}:${limit}:${analysis.normalized}`;
    const t = deps.now().getTime();
    const hit = externalCache.get(key);
    if (hit && t - hit.at < (hit.ok ? EXTERNAL_TTL_MS : EXTERNAL_FAIL_TTL_MS)) return { source, ...hit };
    try {
      const rows = await withDeadline(fetchExternal(deps, source, text, limit), EXTERNAL_DEADLINE_MS);
      const entry = { at: t, ok: true, rows };
      externalCache.set(key, entry);
      return { source, ...entry };
    } catch (err) {
      const entry = { at: t, ok: false, rows: [] as ExternalRaw[], reason: err instanceof FoodSourceError ? err.code : 'network' };
      externalCache.set(key, entry);
      return { source, ...entry };
    } finally {
      while (externalCache.size > EXTERNAL_CACHE_MAX) externalCache.delete(externalCache.keys().next().value!);
    }
  }));
  const candidates: ExternalFoodCandidate[] = [];
  for (const r of settled) {
    const label = r.source === 'usda' ? 'USDA FoodData Central' : 'Open Food Facts';
    if (!r.ok) {
      offline = true;
      warnings.push({ code: 'SOURCE_UNAVAILABLE', message: `${label} search is unavailable right now (${r.reason ?? 'network'}); showing local results only.` });
      continue;
    }
    for (const row of r.rows) {
      const match = classifyFoodMatch(analysis, { name: row.name, brand: row.brand });
      if (!match) continue;
      candidates.push({ ...row, ...match });
    }
  }
  candidates.sort((a, b) => QUALITY_RANK[a.match_quality] - QUALITY_RANK[b.match_quality]);
  if (candidates.some((c) => c.untrusted_text)) {
    warnings.push({ code: 'UNTRUSTED_TEXT_PRESENT', message: 'External candidate names/brands are third-party text (untrusted); they are read-only suggestions.' });
  }
  return { candidates, offline };
}

function withMatchMeta(results: FoodSearchHit[]): Pick<FoodSearchResponse, 'results' | 'matches' | 'match_quality'> {
  const matches: NonNullable<FoodSearchResponse['matches']> = [];
  const plain = results.map(({ match_quality, missing_brand_or_product, substitute_reason, ...hit }) => {
    matches.push({
      food_id: hit.food_id,
      match_quality: match_quality ?? 'ambiguous',
      missing_brand_or_product: missing_brand_or_product ?? false,
      ...(substitute_reason ? { substitute_reason } : {}),
    });
    return hit;
  });
  const best = matches.reduce<MatchInfo['match_quality'] | null>(
    (acc, m) => (acc === null || QUALITY_RANK[m.match_quality] < QUALITY_RANK[acc] ? m.match_quality : acc), null,
  );
  return { results: plain, matches, match_quality: best ?? 'unresolved' };
}

export async function searchFoods(deps: AppDeps, ctx: ActorContext, q: FoodSearchQuery): Promise<FoodSearchResponse> {
  if (!q.q && !q.barcode) throw Errors.badRequest('Provide q or barcode', 'q');
  const trimmedQ = q.q?.trim();
  const autoBarcode = !q.barcode && trimmedQ && /^[0-9]{8,14}$/.test(trimmedQ) ? trimmedQ : undefined;
  let res = await searchFoodsInner(deps, ctx, autoBarcode ? { ...q, q: undefined, barcode: autoBarcode } : q);
  if (autoBarcode && res.results.length === 0 && trimmedQ) {
    res = await searchFoodsInner(deps, ctx, { ...q, barcode: undefined, q: trimmedQ });
  }
  const meta = withMatchMeta(res.results);
  const out: FoodSearchResponse = { ...res, ...meta };
  const activeQuery = q.q && !autoBarcode;
  if (activeQuery && (q.include_external || !(meta.match_quality === 'exact' || meta.match_quality === 'strong'))) {
    const ext = await externalCandidates(deps, q, out.warnings);
    if (ext.candidates.length) out.external_candidates = ext.candidates.slice(0, q.limit);
    if (ext.offline) out.offline = true;
  }
  return out;
}

async function searchFoodsInner(deps: AppDeps, ctx: ActorContext, q: FoodSearchQuery): Promise<FoodSearchResponse> {
  const now = deps.now();
  const local = await deps.db.withUserTransaction(ctx.userId, (tx) => searchLocal(tx, q, now), { readOnly: true });
  const warnings: Warning[] = [];
  let offline = false;
  if (q.barcode && local.length === 0 && (q.sources === undefined || q.sources.includes('open_food_facts'))) {
    if (!deps.off) {
      warnings.push({ code: 'SOURCE_UNAVAILABLE', message: 'Barcode not in the local catalogue and Open Food Facts lookups are disabled on this instance.' });
    } else {
      try {
        const product = await deps.off.getProductByBarcode(q.barcode, now);
        if (product) {
          await deps.db.withSystemTransaction((stx) => persistOffFood(stx, product, now));
          const again = await deps.db.withUserTransaction(ctx.userId, (tx) => searchLocal(tx, q, now), { readOnly: true });
          if (again.some((h) => h.untrusted_text)) {
            warnings.push({ code: 'UNTRUSTED_TEXT_PRESENT', message: 'Product text comes from Open Food Facts contributors (ODbL) and is untrusted.' });
          }
          return { results: again, warnings, offline };
        }
      } catch (err) {
        offline = true;
        const reason = err instanceof FoodSourceError ? err.code : 'network';
        warnings.push({ code: 'SOURCE_UNAVAILABLE', message: `Open Food Facts is unreachable right now (${reason}); showing local results only.` });
      }
    }
  }
  return { results: local, warnings, offline };
}

// ─────────────────────────────────────────── recent foods

export const RecentFoodsQuery = z.object({ limit: z.coerce.number().int().min(1).max(50).default(20), meal_slot: MealSlotSchema.optional() });

/**
 * The caller's most recently logged foods (active meals, active items), deduplicated by food — sorted chronologically
 * when no `meal_slot` is requested, or weighted by meal-slot affinity + frequency + recency when `meal_slot` is given.
 * Archived foods are skipped, and personal history metadata (`use_count`, `typical_grams`, `last_grams`) is attached.
 */
export async function recentFoods(tx: UserTx, limit = 20, mealSlot?: MealSlot | null, now: Date = new Date()): Promise<FoodSearchResponse> {
  const { rows } = await tx.query<{
    food_id: string;
    active_uses: number;
    uses_7d: number;
    uses_30d: number;
    slot_uses: number;
    last_logged_at: Date;
    last_grams: string | number | null;
    median_grams: string | number | null;
  }>(
    `SELECT i.food_id,
            count(*)::int AS active_uses,
            count(*) FILTER (WHERE e.logged_at >= $4::timestamptz - interval '7 days')::int AS uses_7d,
            count(*) FILTER (WHERE e.logged_at >= $4::timestamptz - interval '30 days')::int AS uses_30d,
            count(*) FILTER (WHERE $3::text IS NOT NULL AND e.meal_slot = $3::text)::int AS slot_uses,
            max(e.logged_at) AS last_logged_at,
            (array_agg(i.grams ORDER BY e.logged_at DESC, i.created_at DESC))[1] AS last_grams,
            percentile_cont(0.5) WITHIN GROUP (ORDER BY i.grams)::float8 AS median_grams
       FROM meal_entry_items i
       JOIN meal_entries e ON e.id = i.meal_entry_id AND e.user_id = i.user_id
       JOIN foods f ON f.id = i.food_id AND f.archived_at IS NULL
      WHERE i.user_id = $1 AND i.status = 'active' AND e.status = 'active' AND i.food_id IS NOT NULL
      GROUP BY i.food_id
      ORDER BY ${
        mealSlot
          ? `count(*) FILTER (WHERE $3::text IS NOT NULL AND e.meal_slot = $3::text) DESC, count(*) DESC, max(e.logged_at) DESC`
          : `max(e.logged_at) DESC`
      }
      LIMIT $2`,
    [tx.userId, limit, mealSlot ?? null, now.toISOString()],
  );
  const statsById = new Map<string, PersonalHistoryStats>();
  const ids = rows.map((r) => {
    statsById.set(r.food_id, {
      activeUses: Number(r.active_uses) || 0,
      uses7d: Number(r.uses_7d) || 0,
      uses30d: Number(r.uses_30d) || 0,
      slotUses: Number(r.slot_uses) || 0,
      lastLoggedAt: r.last_logged_at ? new Date(r.last_logged_at) : null,
      lastGrams: toNum(r.last_grams),
      typicalGrams: toNum(r.median_grams),
    });
    return r.food_id;
  });
  const [foods, portions] = await Promise.all([loadFoods(tx, ids), loadPortions(tx, ids)]);
  const results: FoodSearchHit[] = [];
  ids.forEach((id, i) => {
    const f = foods.get(id);
    if (!f) return;
    const def = (portions.get(id) ?? []).find((p) => p.isDefault) ?? null;
    results.push(toSearchHit(f, 1 - i / Math.max(ids.length, 1), 'recent', tx.userId, def ? { label: def.label, grams: def.gramWeight } : null, undefined, statsById.get(id) ?? null));
  });
  return { results, warnings: [], offline: false };
}

// ─────────────────────────────────────────── detail

const DISPLAY_CORE: readonly CoreCode[] = CORE_CODES;

export async function foodDetail(tx: UserTx, foodId: string): Promise<FoodDetailDto> {
  const food = await loadFood(tx, foodId);
  const portions = (await loadPortions(tx, [foodId])).get(foodId) ?? [];
  const lineage = await tx.query<{ source_type: FoodRecord['source']['sourceType']; external_id: string | null; license: 'cc0' | 'odbl' | 'user'; source_version: string; fetched_at: Date; attribution_text: string }>(
    `SELECT source_type, external_id, license, source_version, fetched_at, attribution_text FROM food_sources WHERE food_id = $1 AND (user_id IS NULL OR user_id = $2) ORDER BY fetched_at DESC, id DESC`,
    [foodId, tx.userId],
  );
  const aliases = await tx.query<{ id: string; alias_text: string; default_grams: string | null }>(
    `SELECT id, alias_text, default_grams FROM user_food_aliases WHERE user_id = $1 AND food_id = $2 ORDER BY alias_text`,
    [tx.userId, foodId],
  );
  const core = DISPLAY_CORE.map((code) => {
    const v = food.per100[code];
    return { code, amount: v, unit: CORE_UNITS[code], state: v === null ? ('unknown' as const) : food.estimatedCodes.includes(code) ? ('estimated' as const) : ('known' as const) };
  });
  const micronutrients = Object.entries(food.micros).map(([code, m]) => ({
    code,
    amount: m.amount ?? null,
    unit: m.unit,
    state: m.amount === null || m.amount === undefined ? ('unknown' as const) : m.state === 'estimated' ? ('estimated' as const) : ('known' as const),
  }));
  const check = energyCrossCheck({
    energyKcal: food.per100.energy_kcal,
    proteinG: food.per100.protein_g,
    carbohydrateG: food.per100.carbohydrate_g,
    fatG: food.per100.fat_g,
    alcoholG: food.per100.alcohol_g ?? 0,
  });
  const recipe = food.recipeId;
  const portionDtos: FoodPortionDto[] = portions.map((p) => ({
    id: p.id,
    label: p.label,
    unit_key: p.unitKey,
    unit_quantity: p.unitQuantity,
    gram_weight: p.gramWeight,
    preparation_state: p.preparationState as PrepState,
    is_default: p.isDefault,
    source: p.source,
  }));
  const coreKnown = core.filter((c) => c.state !== 'unknown').length;
  return {
    id: food.id,
    name: food.name,
    brand: food.brand,
    kind: food.kind,
    preparation_state: food.preparationState as PrepState,
    cooking_method: food.cookingMethod,
    barcode_gtin: food.barcode,
    verification: food.verification as FoodDetailDto['verification'],
    ...(food.kind === 'user_custom' ? { is_estimated: food.derivation === 'imputed' } : {}),
    is_owned_by_user: food.userId === tx.userId,
    recipe_id: recipe,
    basis: food.basis,
    density_g_per_ml: food.density,
    core,
    micronutrients,
    completeness: {
      core_known: food.completeness.core_known ?? coreKnown,
      core_total: food.completeness.core_total ?? core.length,
      core_pct: food.completenessPct,
      missing: food.completeness.missing ?? core.filter((c) => c.state === 'unknown').map((c) => c.code),
      extended_missing: food.completeness.extended_missing ?? [],
    },
    energy_check: {
      reported_kcal: check.energyKcal,
      atwater_kcal: check.atwaterKcal === null ? null : round(check.atwaterKcal, 1),
      deviation_pct: check.energy_discrepancy_pct === null ? null : round(check.energy_discrepancy_pct, 1),
      flagged: check.infoBadge,
    },
    portions: portionDtos,
    current_source: sourceRefFromFood(food),
    lineage: lineage.rows.map((l) => ({
      source_type: l.source_type,
      external_id: l.external_id,
      license: l.license,
      source_version: l.source_version,
      fetched_at: l.fetched_at.toISOString(),
      attribution: l.attribution_text,
    })),
    aliases: aliases.rows.map((a) => ({ id: a.id, alias_text: a.alias_text, default_grams: a.default_grams === null ? null : Number(a.default_grams) })),
    untrusted_fields: food.source.isUntrustedText ? ['name', 'brand'] : [],
  };
}

// ─────────────────────────────────────────── custom foods

export { CustomFoodInput, CustomFoodPatchInput, FoodAliasInput };
export type CustomFoodInput = z.infer<typeof CustomFoodInput>;
type CustomFoodPatch = z.infer<typeof CustomFoodPatchInput>;
type FoodAliasInput = z.infer<typeof FoodAliasInput>;

const USER_ATTRIBUTION = 'Entered by the user';
const ESTIMATED_ATTRIBUTION = 'Estimated entry (unverified)';
const ESTIMATED_NOTE_PREFIX = 'Estimated entry — ';
const USER_NOTE_PREFIX = 'Entered by the user — ';

function customFoodNote(food: FoodRecord): string | null {
  const prefix = food.derivation === 'imputed' ? ESTIMATED_NOTE_PREFIX : USER_NOTE_PREFIX;
  return food.source.attribution.startsWith(prefix) ? food.source.attribution.slice(prefix.length) : null;
}

async function writeCustomFoodProfile(tx: UserTx, foodId: string, input: CustomFoodPatch, current?: FoodRecord) {
  if (input.basis === 'per_serving' && !input.serving) {
    throw Errors.validation('serving.grams is required when basis = per_serving', 'serving');
  }
  const factor = input.basis === 'per_serving' ? 100 / input.serving!.grams : 1;
  const per100 = {} as Per100;
  for (const code of CORE_CODES) {
    const value = input.nutrients?.[code];
    per100[code] = value === undefined ? current?.per100[code] ?? null : value === null ? null : round(value * factor, 4);
  }
  const estimated = input.is_estimated ?? (current?.derivation === 'imputed');
  const sourceNote = input.source_note === undefined && current ? customFoodNote(current) : input.source_note;
  const attribution = estimated
    ? sourceNote ? ESTIMATED_NOTE_PREFIX + sourceNote : ESTIMATED_ATTRIBUTION
    : sourceNote ? USER_NOTE_PREFIX + sourceNote : USER_ATTRIBUTION;
  const micros: Record<string, MicroValue> = {};
  for (const [code, micro] of Object.entries(input.micronutrients ?? {})) {
    micros[code] = { amount: micro.amount === null ? null : round(micro.amount * factor, 4), unit: micro.unit === 'µg' ? 'ug' : micro.unit };
  }
  const micronutrients = Object.fromEntries(Object.entries({ ...current?.micros, ...micros }).map(([code, micro]) => [
    code, { ...micro, state: micro.amount === null ? 'unknown' : estimated ? 'estimated' : 'known' },
  ]));
  const missing = CORE_CODES.filter((code) => per100[code] === null);
  const coreKnown = CORE_CODES.length - missing.length;
  const pct = round((coreKnown / CORE_CODES.length) * 100, 2);
  const sourceId = uuidv7();
  await tx.query(
    `INSERT INTO food_sources (id, food_id, user_id, source_type, license, source_version, fetched_at, attribution_text)
     VALUES ($1, $2, $3, 'user_entry', 'user', 'user@v1', now(), $4)`,
    [sourceId, foodId, tx.userId, attribution],
  );
  if (current) {
    await tx.query('UPDATE food_nutrients SET is_current = false WHERE food_id = $1 AND is_current', [foodId]);
    await tx.query("UPDATE food_sources SET status = 'superseded' WHERE id = $1 AND user_id = $2", [current.source.sourceId, tx.userId]);
  }
  await tx.query(
    `INSERT INTO food_nutrients
       (food_id, food_source_id, basis, energy_derivation, micronutrients, completeness_json,
        completeness_core_pct, derivation, estimated_core_codes, ${CORE_CODES.join(', ')})
     VALUES ($1, $2, 'per_100g', $3, $4::jsonb, $5::jsonb, $6, $7, $8, ${CORE_CODES.map((_, i) => `$${i + 9}`).join(', ')})`,
    [
      foodId, sourceId, per100.energy_kcal === null ? null : estimated ? 'calculated' : 'label',
      JSON.stringify(micronutrients),
      JSON.stringify({ core_known: coreKnown, core_total: CORE_CODES.length, core_pct: pct, missing }),
      pct, estimated ? 'imputed' : 'user', estimated ? CORE_CODES.filter((code) => per100[code] !== null) : [],
      ...CORE_CODES.map((code) => per100[code]),
    ],
  );
  return { sourceId, verification: estimated ? 'unverified' : 'user' };
}

export async function writeUserFoodServing(tx: UserTx, foodId: string, sourceId: string, serving: NonNullable<CustomFoodInput['serving']>, state: PrepState) {
  await tx.query(
    `INSERT INTO food_portions
       (food_id, food_source_id, user_id, label, unit_key, unit_quantity, gram_weight, preparation_state, is_default, source, sort_order)
     VALUES ($1, $2, $3, $4, $5, 1, $6, $7, true, 'user', 0)`,
    [foodId, sourceId, tx.userId, serving.label, serving.unit_key, serving.grams, state],
  );
}

export async function createCustomFood(tx: UserTx, ctx: ActorContext, input: CustomFoodInput): Promise<FoodDetailDto> {
  const foodId = uuidv7();
  await tx.query(
    `INSERT INTO foods (id, user_id, kind, name, brand_name, search_text, preparation_state, barcode_gtin)
     VALUES ($1, $2, 'user_custom', $3, $4, $5, $6, $7)`,
    [foodId, tx.userId, input.name, input.brand ?? null, normalizeFoodText(`${input.name} ${input.brand ?? ''}`), input.preparation_state, input.barcode ?? null],
  );
  const { sourceId, verification } = await writeCustomFoodProfile(tx, foodId, input);
  await tx.query('UPDATE foods SET verification = $3, primary_source_id = $4 WHERE id = $1 AND user_id = $2', [foodId, tx.userId, verification, sourceId]);
  if (input.serving) await writeUserFoodServing(tx, foodId, sourceId, input.serving, input.preparation_state);
  if (input.alias) {
    await upsertFoodAlias(tx, ctx, { alias: input.alias, food_id: foodId, default_grams: input.serving?.grams, default_preparation_state: input.preparation_state });
  }
  await audit(tx, ctx, { action: 'food.created', entityType: 'food', entityId: foodId, metadata: { name: input.name } });
  return foodDetail(tx, foodId);
}

export const CustomFoodsQuery = RecentFoodsQuery.extend({ limit: RecentFoodsQuery.shape.limit.default(50) });

export async function listCustomFoods(tx: UserTx, limit = 50): Promise<FoodSearchResponse> {
  const { rows } = await tx.query<{ id: string }>(
    `SELECT id FROM foods WHERE user_id = $1 AND kind = 'user_custom' AND archived_at IS NULL AND merged_into_food_id IS NULL ORDER BY updated_at DESC, id DESC LIMIT $2`,
    [tx.userId, limit],
  );
  const ids = rows.map((row) => row.id);
  const foods = await loadFoods(tx, ids, false);
  const portions = await loadPortions(tx, ids);
  const results = ids.flatMap((id) => {
    const food = foods.get(id);
    if (!food) return [];
    const serving = portions.get(id)?.find((portion) => portion.isDefault);
    return [toSearchHit(food, 1, 'recent', tx.userId, serving ? { label: serving.label, grams: serving.gramWeight } : null)];
  });
  return { results, warnings: [], offline: false };
}

export async function updateCustomFood(tx: UserTx, ctx: ActorContext, foodId: string, patch: CustomFoodPatch): Promise<FoodDetailDto> {
  const owned = await tx.query(
    `SELECT id FROM foods WHERE id = $1 AND user_id = $2 AND kind = 'user_custom' AND archived_at IS NULL FOR UPDATE`,
    [foodId, tx.userId],
  );
  if (!owned.rowCount) throw Errors.notFound('Custom food');
  const current = await loadFood(tx, foodId);
  const portions = (await loadPortions(tx, [foodId])).get(foodId) ?? [];
  const existingServing = portions.find((portion) => portion.isDefault) ?? portions[0];
  const serving = patch.serving ?? (existingServing && {
    label: existingServing.label, unit_key: existingServing.unitKey, grams: existingServing.gramWeight,
  });
  const name = patch.name ?? current.name;
  const brand = patch.brand === undefined ? current.brand : patch.brand;
  const state = patch.preparation_state ?? (current.preparationState as PrepState);
  const { sourceId, verification } = await writeCustomFoodProfile(tx, foodId, { ...patch, serving }, current);
  await tx.query(
    `UPDATE foods SET name = $3, brand_name = $4, search_text = $5, preparation_state = $6,
        barcode_gtin = $7, verification = $8, primary_source_id = $9 WHERE id = $1 AND user_id = $2`,
    [foodId, tx.userId, name, brand, normalizeFoodText(`${name} ${brand ?? ''}`), state,
      patch.barcode === undefined ? current.barcode : patch.barcode, verification, sourceId],
  );
  if (serving) await writeUserFoodServing(tx, foodId, sourceId, serving, state);
  if (patch.alias) {
    await upsertFoodAlias(tx, ctx, { alias: patch.alias, food_id: foodId, default_grams: serving?.grams, default_preparation_state: state });
  }
  await audit(tx, ctx, { action: 'food.updated', entityType: 'food', entityId: foodId });
  return foodDetail(tx, foodId);
}

export async function archiveCustomFood(tx: UserTx, ctx: ActorContext, foodId: string) {
  const updated = await tx.query(
    `UPDATE foods SET archived_at = now() WHERE id = $1 AND user_id = $2 AND kind = 'user_custom' AND archived_at IS NULL`, [foodId, tx.userId],
  );
  if (!updated.rowCount) throw Errors.notFound('Custom food');
  await audit(tx, ctx, { action: 'food.archived', entityType: 'food', entityId: foodId });
  return { id: foodId, archived: true as const };
}

interface FoodAliasRow {
  id: string;
  alias_text: string;
  food_id: string;
  food_name: string;
  food_kind: FoodRecord['kind'];
  recipe_id: string | null;
  default_grams: string | null;
  default_preparation_state: PrepState | null;
  use_count: number;
  last_used_at: Date | null;
}

async function foodAliases(tx: UserTx, id?: string) {
  const { rows } = await tx.query<FoodAliasRow>(
    `SELECT a.id, a.alias_text, a.food_id, f.name AS food_name, f.kind AS food_kind, f.recipe_id,
            a.default_grams, a.default_preparation_state, a.use_count, a.last_used_at
       FROM user_food_aliases a JOIN foods f ON f.id = a.food_id AND (f.user_id IS NULL OR f.user_id = a.user_id)
      WHERE a.user_id = $1 AND ($2::uuid IS NULL OR a.id = $2)
      ORDER BY a.use_count DESC, a.alias_text, a.id`, [tx.userId, id ?? null],
  );
  return rows.map((row) => ({ ...row, default_grams: row.default_grams === null ? null : Number(row.default_grams), last_used_at: row.last_used_at?.toISOString() ?? null }));
}

export function listFoodAliases(tx: UserTx) {
  return foodAliases(tx);
}

export async function upsertFoodAlias(tx: UserTx, ctx: ActorContext, input: FoodAliasInput) {
  const normalized = normalizeFoodText(input.alias);
  if (!normalized || normalized.length > 120) throw Errors.validation('Alias must normalize to 1–120 characters', 'alias');
  const origin = ctx.channel === 'mcp' ? 'mcp_confirmed' : ctx.channel === 'agent' ? 'agent_confirmed' : 'manual';
  const { rows } = await tx.query<{ id: string }>(
    `INSERT INTO user_food_aliases
       (user_id, alias_text, alias_normalized, food_id, default_grams, default_preparation_state, origin, confirmed_at)
     SELECT $1, $2, $3, f.id, $5, $6, $7, now()
       FROM foods f WHERE f.id = $4 AND (f.user_id IS NULL OR f.user_id = $1) AND f.archived_at IS NULL
     ON CONFLICT (user_id, alias_normalized) DO UPDATE SET
       alias_text = EXCLUDED.alias_text, food_id = EXCLUDED.food_id, default_grams = EXCLUDED.default_grams,
       default_preparation_state = EXCLUDED.default_preparation_state, default_portion_id = NULL,
       origin = EXCLUDED.origin, confirmed_at = now()
     RETURNING id`,
    [tx.userId, input.alias, normalized, input.food_id, input.default_grams ?? null, input.default_preparation_state ?? null, origin],
  );
  const row = rows[0];
  if (!row) throw Errors.notFound('Food');
  await audit(tx, ctx, { action: 'food_alias.confirm', entityType: 'food', entityId: input.food_id, metadata: { alias: input.alias } });
  return (await foodAliases(tx, row.id))[0]!;
}

export async function deleteFoodAlias(tx: UserTx, ctx: ActorContext, aliasId: string) {
  const deleted = await tx.query('DELETE FROM user_food_aliases WHERE id = $1 AND user_id = $2', [aliasId, tx.userId]);
  if (!deleted.rowCount) throw Errors.notFound('Food alias');
  await audit(tx, ctx, { action: 'food_alias.delete', entityType: 'food_alias', entityId: aliasId });
  return { id: aliasId, deleted: true as const };
}

export function micronutrientUnit(code: string, fallback: string): string {
  const def = (NUTRIENT_REGISTRY as Record<string, { unit: string } | undefined>)[code as NutrientCode];
  return def?.unit ?? fallback;
}

export { mapFoodRow, FOOD_SELECT };
