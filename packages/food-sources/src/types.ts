/** Normalised, provider-neutral food record ready for the catalogue tables (foods / food_sources / food_nutrients / food_portions). */

export type SourceType = 'usda_foundation' | 'usda_sr_legacy' | 'usda_fndds' | 'usda_branded' | 'open_food_facts';
export type SourceLicense = 'cc0' | 'odbl';
export type PrepState = 'raw' | 'cooked' | 'dry' | 'as_packaged' | 'prepared' | 'unspecified';
export type EnergyDerivation = 'reported' | 'atwater_specific' | 'atwater_general' | 'label' | 'calculated';
export type NutrientDerivation = 'analytical' | 'calculated' | 'label';

/** Per-100 g core nutrients. `null` = not reported (unknown) — never coerced to 0. */
export interface CoreNutrients {
  energy_kcal: number | null;
  protein_g: number | null;
  fat_g: number | null;
  saturated_fat_g: number | null;
  trans_fat_g: number | null;
  carbohydrate_g: number | null;
  fiber_g: number | null;
  sugars_g: number | null;
  added_sugars_g: number | null;
  sodium_mg: number | null;
  cholesterol_mg: number | null;
  potassium_mg: number | null;
  alcohol_g: number | null;
}

export const CORE_NUTRIENT_CODES = [
  'energy_kcal', 'protein_g', 'fat_g', 'saturated_fat_g', 'trans_fat_g', 'carbohydrate_g', 'fiber_g', 'sugars_g',
  'added_sugars_g', 'sodium_mg', 'cholesterol_mg', 'potassium_mg', 'alcohol_g',
] as const satisfies readonly (keyof CoreNutrients)[];

export interface Micronutrient {
  amount: number | null;
  unit: 'g' | 'mg' | 'ug';
  usda_nutrient_nbr?: string;
}

export interface NormalizedPortion {
  label: string;
  unitKey: string;
  unitQuantity: number;
  gramWeight: number;
}

export interface NormalizedFood {
  sourceType: SourceType;
  license: SourceLicense;
  externalId: string;
  sourceVersion: string;
  sourcePublishedAt: string | null;
  sourceUrl: string;
  attributionText: string;
  isUntrustedText: boolean;
  kind: 'generic' | 'branded';
  name: string;
  brandName: string | null;
  barcodeGtin: string | null;
  preparationState: PrepState;
  basis: 'per_100g';
  per100g: CoreNutrients;
  energyDerivation: EnergyDerivation | null;
  derivation: NutrientDerivation;
  micronutrients: Record<string, Micronutrient>;
  completeness: { core_known: number; core_total: number; core_pct: number; missing: string[] };
  portions: NormalizedPortion[];
  /** Plausibility problems found while normalising (values were nulled rather than stored). */
  warnings: string[];
  /** Sanitised subset of the provider payload for `food_sources.raw_payload` (never the full response). */
  rawPayload: Record<string, unknown>;
}

export function emptyCore(): CoreNutrients {
  return {
    energy_kcal: null, protein_g: null, fat_g: null, saturated_fat_g: null, trans_fat_g: null, carbohydrate_g: null, fiber_g: null,
    sugars_g: null, added_sugars_g: null, sodium_mg: null, cholesterol_mg: null, potassium_mg: null, alcohol_g: null,
  };
}

export function computeCompleteness(core: CoreNutrients): NormalizedFood['completeness'] {
  const missing = CORE_NUTRIENT_CODES.filter((k) => core[k] === null);
  const known = CORE_NUTRIENT_CODES.length - missing.length;
  return { core_known: known, core_total: CORE_NUTRIENT_CODES.length, core_pct: Math.round((known / CORE_NUTRIENT_CODES.length) * 10000) / 100, missing };
}

/** Finite, non-negative number or null (accepts numeric strings); unrounded — convert units before rounding. */
export function toRawNumber(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v.replace(',', '.')) : NaN;
  return Number.isFinite(n) && n >= 0 ? n : null;
}

/** Like `toRawNumber` after multiplying by `factor` (unit conversion), rounded to the 4-decimal column scale. */
export function toNutrientNumber(v: unknown, factor = 1): number | null {
  const n = toRawNumber(v);
  return n === null ? null : Math.round(n * factor * 10000) / 10000;
}

/**
 * Applies the same plausibility rules as the food_nutrients CHECK constraints so ingest never fails at insert:
 * energy ≤ 902 (analytical) / 960 (label/calculated); P+F+C+alcohol ≤ 100.5 / 115 g; sub-components ≤ parent + 0.5.
 * Offending values are nulled and reported in `warnings`.
 */
export function enforcePlausibility(core: CoreNutrients, derivation: NutrientDerivation): { core: CoreNutrients; warnings: string[] } {
  const c = { ...core };
  const warnings: string[] = [];
  const energyCap = derivation === 'analytical' ? 902 : 960;
  if (c.energy_kcal !== null && c.energy_kcal > energyCap) {
    warnings.push(`energy_kcal ${c.energy_kcal} exceeds ${energyCap}; dropped`);
    c.energy_kcal = null;
  }
  const massCap = derivation === 'analytical' ? 100.5 : 115;
  const mass = (c.protein_g ?? 0) + (c.fat_g ?? 0) + (c.carbohydrate_g ?? 0) + (c.alcohol_g ?? 0);
  if (mass > massCap) {
    warnings.push(`macronutrient mass ${mass.toFixed(1)} g/100 g exceeds ${massCap}; macros dropped`);
    c.protein_g = c.fat_g = c.carbohydrate_g = c.alcohol_g = null;
    c.saturated_fat_g = c.trans_fat_g = c.sugars_g = c.added_sugars_g = null;
  }
  if (c.saturated_fat_g !== null && c.fat_g !== null && c.saturated_fat_g > c.fat_g + 0.5) {
    warnings.push('saturated_fat_g exceeds fat_g; dropped');
    c.saturated_fat_g = null;
  }
  if (c.sugars_g !== null && c.carbohydrate_g !== null && c.sugars_g > c.carbohydrate_g + 0.5) {
    warnings.push('sugars_g exceeds carbohydrate_g; dropped');
    c.sugars_g = null;
  }
  if (c.added_sugars_g !== null && c.sugars_g !== null && c.added_sugars_g > c.sugars_g + 0.5) {
    warnings.push('added_sugars_g exceeds sugars_g; dropped');
    c.added_sugars_g = null;
  }
  return { core: c, warnings };
}

/** Minimal fetch abstraction so clients can run through `safeFetch` in production and a stub in tests. */
export interface HttpResponseLike {
  status: number;
  json<T = unknown>(): T;
}
export type HttpFetcher = (url: string, init: { method: 'GET' | 'POST'; headers: Record<string, string>; body?: string }) => Promise<HttpResponseLike>;

export class FoodSourceError extends Error {
  readonly code: 'NOT_FOUND' | 'UPSTREAM_ERROR' | 'RATE_LIMITED' | 'INVALID_INPUT' | 'INVALID_RESPONSE';
  readonly status: number | undefined;
  constructor(code: FoodSourceError['code'], message: string, opts: { status?: number; cause?: unknown } = {}) {
    super(message, opts.cause === undefined ? undefined : { cause: opts.cause });
    this.name = 'FoodSourceError';
    this.code = code;
    this.status = opts.status;
  }
}
