/**
 * USDA FoodData Central API v1 client (data is public domain / CC0 1.0).
 *
 * Docs: https://fdc.nal.usda.gov/api-guide — endpoints used: POST /foods/search, GET /food/{fdcId}.
 * All requests go through the `strict_public` egress profile. The API key is sent as a query parameter (as FDC
 * requires) and is redacted from every error message.
 */
import { safeFetch } from './egress';
import { normalizeSearchText, sanitizeFoodText, sanitizeOptionalFoodText } from './sanitize';
import {
  computeCompleteness,
  emptyCore,
  enforcePlausibility,
  FoodSourceError,
  toNutrientNumber,
  type CoreNutrients,
  type EnergyDerivation,
  type HttpFetcher,
  type Micronutrient,
  type NormalizedFood,
  type NormalizedPortion,
  type PrepState,
  type SourceType,
} from './types';

export const USDA_BASE_URL = 'https://api.nal.usda.gov/fdc/v1';
export const USDA_ATTRIBUTION = 'U.S. Department of Agriculture, Agricultural Research Service. FoodData Central. Public domain (CC0 1.0).';

export type FdcDataType = 'Foundation' | 'SR Legacy' | 'Survey (FNDDS)' | 'Branded';

const DATA_TYPE_SOURCE: Record<FdcDataType, SourceType> = {
  Foundation: 'usda_foundation',
  'SR Legacy': 'usda_sr_legacy',
  'Survey (FNDDS)': 'usda_fndds',
  Branded: 'usda_branded',
};

/** FDC nutrient numbers (legacy `nutrient.number`) → core columns. Energy falls back 208 → 958 → 957. */
const CORE_BY_NUMBER: Record<string, keyof CoreNutrients> = {
  '203': 'protein_g',
  '204': 'fat_g',
  '606': 'saturated_fat_g',
  '605': 'trans_fat_g',
  '205': 'carbohydrate_g',
  '291': 'fiber_g',
  '269': 'sugars_g',
  '539': 'added_sugars_g',
  '307': 'sodium_mg',
  '601': 'cholesterol_mg',
  '306': 'potassium_mg',
  '221': 'alcohol_g',
};
const ENERGY_NUMBERS: [string, EnergyDerivation][] = [['208', 'reported'], ['958', 'atwater_specific'], ['957', 'atwater_general']];

const MICROS_BY_NUMBER: Record<string, { key: string; unit: Micronutrient['unit'] }> = {
  '301': { key: 'calcium', unit: 'mg' },
  '303': { key: 'iron', unit: 'mg' },
  '304': { key: 'magnesium', unit: 'mg' },
  '305': { key: 'phosphorus', unit: 'mg' },
  '309': { key: 'zinc', unit: 'mg' },
  '401': { key: 'vitamin_c', unit: 'mg' },
  '328': { key: 'vitamin_d', unit: 'ug' },
  '320': { key: 'vitamin_a_rae', unit: 'ug' },
  '323': { key: 'vitamin_e', unit: 'mg' },
  '430': { key: 'vitamin_k', unit: 'ug' },
  '415': { key: 'vitamin_b6', unit: 'mg' },
  '418': { key: 'vitamin_b12', unit: 'ug' },
  '435': { key: 'folate_dfe', unit: 'ug' },
  '421': { key: 'choline', unit: 'mg' },
};

interface FdcNutrientEntry {
  nutrient?: { number?: string; name?: string; unitName?: string };
  nutrientNumber?: string;
  unitName?: string;
  amount?: number;
  value?: number;
}

interface FdcFood {
  fdcId: number;
  description?: string;
  dataType?: FdcDataType | string;
  publicationDate?: string;
  brandOwner?: string;
  brandName?: string;
  gtinUpc?: string;
  servingSize?: number;
  servingSizeUnit?: string;
  householdServingFullText?: string;
  foodNutrients?: FdcNutrientEntry[];
  foodPortions?: { amount?: number; gramWeight?: number; modifier?: string; portionDescription?: string; measureUnit?: { name?: string; abbreviation?: string } }[];
}

export interface UsdaSearchHit {
  fdcId: number;
  description: string;
  dataType: string;
  brandOwner: string | null;
  gtinUpc: string | null;
  /** Per-100 g macros reported inline by `/foods/search` (null = not reported; never coerced to 0). */
  per100g?: Pick<CoreNutrients, 'energy_kcal' | 'protein_g' | 'carbohydrate_g' | 'fat_g'>;
}

const SEARCH_MACROS: [string, 'protein_g' | 'carbohydrate_g' | 'fat_g'][] = [['203', 'protein_g'], ['205', 'carbohydrate_g'], ['204', 'fat_g']];

function searchHitMacros(f: FdcFood): NonNullable<UsdaSearchHit['per100g']> {
  const byNumber = new Map<string, number | null>();
  for (const e of f.foodNutrients ?? []) {
    const n = nutrientNumber(e);
    if (n && !byNumber.has(n)) byNumber.set(n, toNutrientNumber(e.amount ?? e.value));
  }
  const out: NonNullable<UsdaSearchHit['per100g']> = { energy_kcal: null, protein_g: null, carbohydrate_g: null, fat_g: null };
  for (const [num] of ENERGY_NUMBERS) {
    const v = byNumber.get(num);
    if (v !== undefined && v !== null) {
      out.energy_kcal = v;
      break;
    }
  }
  for (const [num, key] of SEARCH_MACROS) out[key] = byNumber.get(num) ?? null;
  const checked = enforcePlausibility({ ...emptyCore(), ...out }, 'analytical').core;
  return { energy_kcal: checked.energy_kcal, protein_g: checked.protein_g, carbohydrate_g: checked.carbohydrate_g, fat_g: checked.fat_g };
}

export interface UsdaClientOptions {
  apiKey: string;
  baseUrl?: string;
  timeoutMs?: number;
  /** Injected for tests; defaults to `safeFetch` with the strict_public profile. */
  fetcher?: HttpFetcher;
}

export class UsdaFdcClient {
  readonly #apiKey: string;
  readonly #baseUrl: string;
  readonly #fetch: HttpFetcher;

  constructor(opts: UsdaClientOptions) {
    if (!opts.apiKey || opts.apiKey.length < 8) throw new FoodSourceError('INVALID_INPUT', 'USDA FDC API key is required');
    this.#apiKey = opts.apiKey;
    this.#baseUrl = (opts.baseUrl ?? USDA_BASE_URL).replace(/\/+$/, '');
    const timeoutMs = opts.timeoutMs ?? 10_000;
    this.#fetch =
      opts.fetcher ??
      ((url, init) =>
        safeFetch(url, {
          profile: 'strict_public',
          method: init.method,
          headers: init.headers,
          ...(init.body === undefined ? {} : { body: init.body }),
          timeoutMs,
          maxBytes: 4 * 1024 * 1024,
        }));
  }

  async searchFoods(query: string, opts: { dataTypes?: FdcDataType[]; pageSize?: number } = {}): Promise<UsdaSearchHit[]> {
    const q = sanitizeFoodText(query, { maxLength: 120 });
    if (!q) throw new FoodSourceError('INVALID_INPUT', 'empty query');
    const body = JSON.stringify({
      query: q,
      dataType: opts.dataTypes ?? ['Foundation', 'SR Legacy'],
      pageSize: Math.min(Math.max(opts.pageSize ?? 10, 1), 50),
    });
    const data = await this.#request<{ foods?: FdcFood[] }>('POST', '/foods/search', body);
    return (data.foods ?? []).map((f) => ({
      fdcId: f.fdcId,
      description: sanitizeFoodText(f.description, { field: 'name' }),
      dataType: String(f.dataType ?? ''),
      brandOwner: sanitizeOptionalFoodText(f.brandOwner ?? f.brandName, { field: 'brand' }),
      gtinUpc: normalizeGtin(f.gtinUpc),
      per100g: searchHitMacros(f),
    }));
  }

  async getFood(fdcId: number): Promise<NormalizedFood> {
    if (!Number.isInteger(fdcId) || fdcId <= 0) throw new FoodSourceError('INVALID_INPUT', 'fdcId must be a positive integer');
    const raw = await this.#request<FdcFood>('GET', `/food/${fdcId}`);
    return normalizeFdcFood(raw, new Date());
  }

  async #request<T>(method: 'GET' | 'POST', path: string, body?: string): Promise<T> {
    const url = `${this.#baseUrl}${path}?api_key=${encodeURIComponent(this.#apiKey)}`;
    let res;
    try {
      res = await this.#fetch(url, {
        method,
        headers: { accept: 'application/json', ...(body ? { 'content-type': 'application/json' } : {}) },
        ...(body === undefined ? {} : { body }),
      });
    } catch (err) {
      throw new FoodSourceError('UPSTREAM_ERROR', this.#redact(`USDA request failed: ${(err as Error).message}`), { cause: err });
    }
    if (res.status === 404) throw new FoodSourceError('NOT_FOUND', 'USDA food not found', { status: 404 });
    if (res.status === 429) throw new FoodSourceError('RATE_LIMITED', 'USDA rate limit reached', { status: 429 });
    if (res.status < 200 || res.status >= 300) throw new FoodSourceError('UPSTREAM_ERROR', `USDA responded ${res.status}`, { status: res.status });
    try {
      return res.json<T>();
    } catch (err) {
      throw new FoodSourceError('INVALID_RESPONSE', 'USDA returned invalid JSON', { cause: err });
    }
  }

  #redact(s: string): string {
    return s.split(this.#apiKey).join('***');
  }
}

export function normalizeGtin(v: unknown): string | null {
  if (typeof v !== 'string' && typeof v !== 'number') return null;
  const digits = String(v).replace(/\D/g, '');
  return /^[0-9]{8,14}$/.test(digits) ? digits : null;
}

function nutrientNumber(e: FdcNutrientEntry): string | undefined {
  return e.nutrient?.number ?? e.nutrientNumber;
}

function guessPrepState(description: string, dataType: string): PrepState {
  const d = description.toLowerCase();
  if (dataType === 'Branded') return 'as_packaged';
  if (/\b(cooked|roasted|boiled|baked|grilled|broiled|fried|braised|steamed|microwaved|pan-browned|stewed)\b/.test(d)) return 'cooked';
  if (/\braw\b/.test(d)) return 'raw';
  if (/\b(dry|dried|uncooked)\b/.test(d)) return 'dry';
  return 'unspecified';
}

/** Map an FDC food detail payload to the provider-neutral record. Pure; exported for tests. */
export function normalizeFdcFood(raw: FdcFood, fetchedAt: Date = new Date()): NormalizedFood {
  if (!raw || typeof raw.fdcId !== 'number') throw new FoodSourceError('INVALID_RESPONSE', 'missing fdcId');
  const dataType = String(raw.dataType ?? '');
  const sourceType = DATA_TYPE_SOURCE[dataType as FdcDataType];
  if (!sourceType) throw new FoodSourceError('INVALID_RESPONSE', `unsupported FDC data type: ${dataType || 'unknown'}`);
  const branded = sourceType === 'usda_branded';

  const byNumber = new Map<string, number | null>();
  for (const e of raw.foodNutrients ?? []) {
    const n = nutrientNumber(e);
    if (n) byNumber.set(n, toNutrientNumber(e.amount ?? e.value));
  }
  let core: CoreNutrients = emptyCore();
  for (const [num, key] of Object.entries(CORE_BY_NUMBER)) {
    const v = byNumber.get(num);
    if (v !== undefined) core[key] = v;
  }
  let energyDerivation: EnergyDerivation | null = null;
  for (const [num, deriv] of ENERGY_NUMBERS) {
    const v = byNumber.get(num);
    if (v !== undefined && v !== null) {
      core.energy_kcal = v;
      energyDerivation = branded ? 'label' : deriv;
      break;
    }
  }
  const derivation = branded ? 'label' : 'analytical';
  const checked = enforcePlausibility(core, derivation);
  core = checked.core;

  const micronutrients: Record<string, Micronutrient> = {};
  for (const [num, m] of Object.entries(MICROS_BY_NUMBER)) {
    const v = byNumber.get(num);
    if (v !== undefined) micronutrients[m.key] = { amount: v, unit: m.unit, usda_nutrient_nbr: num };
  }

  const name = sanitizeFoodText(raw.description, { field: 'name' }) || `FDC ${raw.fdcId}`;
  const portions: NormalizedPortion[] = [];
  for (const p of raw.foodPortions ?? []) {
    const grams = toNutrientNumber(p.gramWeight);
    if (!grams || grams <= 0 || grams > 10000) continue;
    const qty = toNutrientNumber(p.amount) || 1;
    const unitName = sanitizeFoodText(p.measureUnit?.name && p.measureUnit.name !== 'undetermined' ? p.measureUnit.name : p.modifier ?? 'serving', { maxLength: 40 });
    const label = sanitizeFoodText(p.portionDescription || `${qty} ${unitName}${p.modifier && p.measureUnit?.name !== 'undetermined' ? `, ${p.modifier}` : ''}`, { maxLength: 120 }) || 'serving';
    portions.push({ label, unitKey: unitKey(unitName), unitQuantity: qty, gramWeight: grams });
  }
  if (branded && raw.servingSize && raw.servingSizeUnit && /^(g|grm)$/i.test(raw.servingSizeUnit)) {
    const grams = toNutrientNumber(raw.servingSize);
    if (grams && grams > 0 && grams <= 10000) {
      portions.unshift({
        label: sanitizeFoodText(raw.householdServingFullText, { field: 'serving' }) || `${grams} g serving`,
        unitKey: 'serving',
        unitQuantity: 1,
        gramWeight: grams,
      });
    }
  }

  return {
    sourceType,
    license: 'cc0',
    externalId: String(raw.fdcId),
    sourceVersion: `FDC ${dataType}${raw.publicationDate ? ` ${raw.publicationDate}` : ''}`,
    sourcePublishedAt: parseUsDate(raw.publicationDate),
    sourceUrl: `https://fdc.nal.usda.gov/food-details/${raw.fdcId}/nutrients`,
    attributionText: USDA_ATTRIBUTION,
    isUntrustedText: branded, // manufacturer-supplied descriptions
    kind: branded ? 'branded' : 'generic',
    name,
    brandName: branded ? sanitizeOptionalFoodText(raw.brandName ?? raw.brandOwner, { field: 'brand' }) : null,
    barcodeGtin: branded ? normalizeGtin(raw.gtinUpc) : null,
    preparationState: guessPrepState(name, dataType),
    basis: 'per_100g',
    per100g: core,
    energyDerivation: core.energy_kcal === null ? null : energyDerivation,
    derivation,
    micronutrients,
    completeness: computeCompleteness(core),
    portions,
    warnings: checked.warnings,
    rawPayload: { fdcId: raw.fdcId, dataType, description: name, publicationDate: raw.publicationDate ?? null, fetchedAt: fetchedAt.toISOString(), searchText: normalizeSearchText(name) },
  };
}

function unitKey(name: string): string {
  const k = name.toLowerCase().replace(/[^a-z]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 32);
  return k || 'serving';
}

function parseUsDate(s: string | undefined): string | null {
  if (!s) return null;
  const iso = /^\d{4}-\d{2}-\d{2}$/.exec(s);
  if (iso) return s;
  const us = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s);
  return us ? `${us[3]}-${us[1]!.padStart(2, '0')}-${us[2]!.padStart(2, '0')}` : null;
}
