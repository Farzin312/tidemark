/**
 * Open Food Facts API client — barcode lookup (API v2) and read-only free-text search
 * (Search-a-licious, `search.openfoodfacts.org`; the old `/cgi/search.pl` now needs an account and answers 503).
 *
 * Licence: database ODbL 1.0, product content DbCL. OFF rows are a per-instance runtime cache (license 'odbl',
 * `cache_expires_at` set) and every text field is untrusted (`is_untrusted_text = true`): it is sanitised here and
 * must be treated as data, never instructions.
 *
 * Etiquette (https://openfoodfacts.github.io/openfoodfacts-server/api/): identify the app with a custom
 * User-Agent "AppName/Version (contact)", and stay under 100 product reads per minute — enforced by a token bucket.
 * Requests go through the `strict_public` egress profile.
 */
import { safeFetch } from './egress';
import { normalizeSearchText, sanitizeFoodText, sanitizeOptionalFoodText } from './sanitize';
import {
  computeCompleteness,
  emptyCore,
  enforcePlausibility,
  FoodSourceError,
  toNutrientNumber,
  toRawNumber,
  type CoreNutrients,
  type EnergyDerivation,
  type HttpFetcher,
  type Micronutrient,
  type NormalizedFood,
  type NormalizedPortion,
} from './types';

export const OFF_BASE_URL = 'https://world.openfoodfacts.org';
export const OFF_SEARCH_BASE_URL = 'https://search.openfoodfacts.org';
export const OFF_ATTRIBUTION = 'Open Food Facts contributors — data under the Open Database License (ODbL 1.0), https://world.openfoodfacts.org';
export const OFF_CACHE_TTL_DAYS = 30;
export const OFF_PRODUCT_FIELDS = [
  'code', 'product_name', 'product_name_en', 'brands', 'quantity', 'serving_size', 'serving_quantity', 'nutriments', 'nutrition_data_per',
  'categories_tags', 'last_modified_t',
] as const;

/** GTIN-8/12/13/14 check-digit validation. */
export function isValidGtin(code: string): boolean {
  if (!/^(\d{8}|\d{12}|\d{13}|\d{14})$/.test(code)) return false;
  const digits = code.split('').map(Number);
  const check = digits.pop()!;
  const sum = digits.reverse().reduce((s, d, i) => s + d * (i % 2 === 0 ? 3 : 1), 0);
  return (10 - (sum % 10)) % 10 === check;
}

// ─────────────────────────────────────────── rate limiting

export interface Clock {
  now(): number;
  sleep(ms: number): Promise<void>;
}
export const systemClock: Clock = { now: () => Date.now(), sleep: (ms) => new Promise((r) => setTimeout(r, ms)) };

/** Token bucket: `capacity` requests, refilled continuously over `intervalMs`. */
export class RateLimiter {
  #tokens: number;
  #last: number;
  constructor(
    readonly capacity: number,
    readonly intervalMs: number,
    private readonly clock: Clock = systemClock,
    private readonly maxWaitMs = 5_000,
  ) {
    this.#tokens = capacity;
    this.#last = clock.now();
  }

  #refill(): void {
    const now = this.clock.now();
    this.#tokens = Math.min(this.capacity, this.#tokens + ((now - this.#last) * this.capacity) / this.intervalMs);
    this.#last = now;
  }

  /** Waits for a token (up to maxWaitMs) or throws RATE_LIMITED. */
  async acquire(): Promise<void> {
    this.#refill();
    if (this.#tokens >= 1) {
      this.#tokens -= 1;
      return;
    }
    const waitMs = Math.ceil(((1 - this.#tokens) * this.intervalMs) / this.capacity);
    if (waitMs > this.maxWaitMs) throw new FoodSourceError('RATE_LIMITED', `Open Food Facts client rate limit (retry in ${waitMs} ms)`);
    await this.clock.sleep(waitMs);
    this.#refill();
    this.#tokens = Math.max(0, this.#tokens - 1);
  }
}

// ─────────────────────────────────────────── client

export interface OpenFoodFactsOptions {
  /** Required by OFF: "AppName/Version (contact URL or e-mail)". Must not contain user personal data. */
  userAgent: string;
  baseUrl?: string;
  /** Free-text search host. Defaults to `baseUrl` when that is set, otherwise `OFF_SEARCH_BASE_URL`. */
  searchBaseUrl?: string;
  timeoutMs?: number;
  /** Max product reads per minute (default 90, under OFF's 100/min guidance). */
  requestsPerMinute?: number;
  /** Max text searches per minute (default 8, under OFF's 10/min search guidance). Excess fails fast (RATE_LIMITED). */
  searchesPerMinute?: number;
  /** Timeout for text searches (default 4 s): search is an optional, fail-soft enrichment. */
  searchTimeoutMs?: number;
  fetcher?: HttpFetcher;
  clock?: Clock;
}

interface OffProduct {
  code?: string;
  product_name?: string;
  product_name_en?: string;
  /** Comma-separated string (product API) or taxonomy tags such as `["xx:chobani"]` (Search-a-licious). */
  brands?: string | string[];
  quantity?: string;
  serving_size?: string;
  serving_quantity?: number | string;
  nutrition_data_per?: string;
  nutriments?: Record<string, unknown>;
  categories_tags?: string[];
  last_modified_t?: number;
}

/**
 * Search-a-licious parses `q` as Lucene, so ordinary food text can break it (`Reese's: cups` and `milk (2%` answer 400)
 * or change its meaning (`a - b` excludes b). Drop operators, keep in-word hyphens (`coca-cola`) and lower-case booleans.
 */
function toPlainSearchTerms(q: string): string {
  return q
    .replace(/["()[\]{}^~*?:!\\/+]|&&|\|\||(?<![\p{L}\p{N}])-|-(?![\p{L}\p{N}])/gu, ' ')
    .replace(/\b(?:AND|OR|NOT)\b/g, (op) => op.toLowerCase())
    .replace(/\s+/g, ' ')
    .trim();
}

export class OpenFoodFactsClient {
  readonly #ua: string;
  readonly #base: string;
  readonly #searchBase: string;
  readonly #fetch: HttpFetcher;
  readonly #searchFetch: HttpFetcher;
  readonly #limiter: RateLimiter;
  readonly #searchLimiter: RateLimiter;

  constructor(opts: OpenFoodFactsOptions) {
    const ua = (opts.userAgent ?? '').trim();
    if (!/^[A-Za-z0-9._-]+\/[0-9A-Za-z.+-]+ \(.{3,}\)$/.test(ua)) {
      throw new FoodSourceError('INVALID_INPUT', 'Open Food Facts requires a User-Agent like "Cadence/1.0 (https://example.org/contact)"');
    }
    this.#ua = ua;
    this.#base = (opts.baseUrl ?? OFF_BASE_URL).replace(/\/+$/, '');
    this.#searchBase = (opts.searchBaseUrl ?? opts.baseUrl ?? OFF_SEARCH_BASE_URL).replace(/\/+$/, '');
    this.#limiter = new RateLimiter(opts.requestsPerMinute ?? 90, 60_000, opts.clock ?? systemClock);
    this.#searchLimiter = new RateLimiter(opts.searchesPerMinute ?? 8, 60_000, opts.clock ?? systemClock, 0);
    const timeoutMs = opts.timeoutMs ?? 8_000;
    const searchTimeoutMs = opts.searchTimeoutMs ?? 4_000;
    this.#fetch =
      opts.fetcher ??
      ((url, init) => safeFetch(url, { profile: 'strict_public', method: init.method, headers: init.headers, timeoutMs, maxBytes: 2 * 1024 * 1024 }));
    this.#searchFetch =
      opts.fetcher ??
      ((url, init) => safeFetch(url, { profile: 'strict_public', method: init.method, headers: init.headers, timeoutMs: searchTimeoutMs, maxBytes: 2 * 1024 * 1024 }));
  }

  /**
   * Free-text product search (read-only candidates; nothing is persisted here). Same SSRF-guarded egress profile,
   * a short timeout and a fail-fast client-side rate limit. Products without a valid code are skipped.
   */
  async searchFoods(query: string, limit = 5, now: Date = new Date()): Promise<NormalizedFood[]> {
    const q = toPlainSearchTerms(sanitizeFoodText(query, { maxLength: 120 }));
    if (!q) throw new FoodSourceError('INVALID_INPUT', 'empty query');
    const pageSize = Math.min(Math.max(Math.trunc(limit) || 5, 1), 20);
    await this.#searchLimiter.acquire();
    const url = `${this.#searchBase}/search?q=${encodeURIComponent(q)}&page_size=${pageSize}&fields=${OFF_PRODUCT_FIELDS.join(',')}`;
    let res;
    try {
      res = await this.#searchFetch(url, { method: 'GET', headers: { 'user-agent': this.#ua, accept: 'application/json' } });
    } catch (err) {
      throw new FoodSourceError('UPSTREAM_ERROR', `Open Food Facts search failed: ${(err as Error).message}`, { cause: err });
    }
    if (res.status === 429) throw new FoodSourceError('RATE_LIMITED', 'Open Food Facts rate limit reached', { status: 429 });
    if (res.status < 200 || res.status >= 300) throw new FoodSourceError('UPSTREAM_ERROR', `Open Food Facts responded ${res.status}`, { status: res.status });
    let data: { hits?: OffProduct[]; products?: OffProduct[] };
    try {
      data = res.json();
    } catch (err) {
      throw new FoodSourceError('INVALID_RESPONSE', 'Open Food Facts returned invalid JSON', { cause: err });
    }
    const products = Array.isArray(data?.hits) ? data.hits : Array.isArray(data?.products) ? data.products : [];
    const out: NormalizedFood[] = [];
    for (const product of products.slice(0, pageSize)) {
      try {
        out.push(normalizeOffProduct(product, now));
      } catch {
        /* skip products without a valid code */
      }
    }
    return out;
  }

  get userAgent(): string {
    return this.#ua;
  }

  /** Returns null when OFF has no product for the barcode. */
  async getProductByBarcode(barcode: string, now: Date = new Date()): Promise<NormalizedFood | null> {
    const code = barcode.replace(/\D/g, '');
    if (!isValidGtin(code)) throw new FoodSourceError('INVALID_INPUT', 'barcode must be a valid GTIN-8/12/13/14');
    await this.#limiter.acquire();
    const url = `${this.#base}/api/v2/product/${code}?fields=${OFF_PRODUCT_FIELDS.join(',')}`;
    let res;
    try {
      res = await this.#fetch(url, { method: 'GET', headers: { 'user-agent': this.#ua, accept: 'application/json' } });
    } catch (err) {
      throw new FoodSourceError('UPSTREAM_ERROR', `Open Food Facts request failed: ${(err as Error).message}`, { cause: err });
    }
    if (res.status === 404) return null;
    if (res.status === 429) throw new FoodSourceError('RATE_LIMITED', 'Open Food Facts rate limit reached', { status: 429 });
    if (res.status < 200 || res.status >= 300) throw new FoodSourceError('UPSTREAM_ERROR', `Open Food Facts responded ${res.status}`, { status: res.status });
    let data: { status?: number; product?: OffProduct };
    try {
      data = res.json();
    } catch (err) {
      throw new FoodSourceError('INVALID_RESPONSE', 'Open Food Facts returned invalid JSON', { cause: err });
    }
    if (data.status !== 1 || !data.product) return null;
    return normalizeOffProduct({ ...data.product, code: data.product.code ?? code }, now);
  }
}

/** Expiry for the ODbL runtime cache row (food_sources.cache_expires_at). */
export function offCacheExpiry(fetchedAt: Date): Date {
  return new Date(fetchedAt.getTime() + OFF_CACHE_TTL_DAYS * 86_400_000);
}

const G_FIELDS: [string, keyof CoreNutrients][] = [
  ['proteins_100g', 'protein_g'],
  ['fat_100g', 'fat_g'],
  ['saturated-fat_100g', 'saturated_fat_g'],
  ['trans-fat_100g', 'trans_fat_g'],
  ['carbohydrates_100g', 'carbohydrate_g'],
  ['fiber_100g', 'fiber_g'],
  ['sugars_100g', 'sugars_g'],
  ['added-sugars_100g', 'added_sugars_g'],
];
/** OFF stores these in grams per 100 g; Cadence stores milligrams. */
const G_TO_MG_FIELDS: [string, keyof CoreNutrients][] = [
  ['sodium_100g', 'sodium_mg'],
  ['cholesterol_100g', 'cholesterol_mg'],
  ['potassium_100g', 'potassium_mg'],
];
const MICRO_FIELDS: [string, string, Micronutrient['unit'], number][] = [
  ['calcium_100g', 'calcium', 'mg', 1000],
  ['iron_100g', 'iron', 'mg', 1000],
  ['magnesium_100g', 'magnesium', 'mg', 1000],
  ['zinc_100g', 'zinc', 'mg', 1000],
  ['vitamin-c_100g', 'vitamin_c', 'mg', 1000],
  ['vitamin-d_100g', 'vitamin_d', 'ug', 1_000_000],
];

/** First brand: `"Brand A, Brand B"` → `Brand A`; `["xx:chobani"]` → `chobani` (taxonomy language prefix removed). */
function firstBrand(brands: OffProduct['brands']): string {
  if (!Array.isArray(brands)) return String(brands ?? '').split(',')[0] ?? '';
  return brands.map((b) => String(b ?? '').trim().replace(/^[a-z]{2}:/i, '').trim()).find(Boolean) ?? '';
}

/** Pure mapper (exported for tests). Values per 100 g only; per-serving-only products get no nutrients. */
export function normalizeOffProduct(p: OffProduct, fetchedAt: Date = new Date()): NormalizedFood {
  const code = String(p.code ?? '').replace(/\D/g, '');
  if (!/^[0-9]{8,14}$/.test(code)) throw new FoodSourceError('INVALID_RESPONSE', 'product has no valid code');
  const n = p.nutriments ?? {};
  let core = emptyCore();
  for (const [field, key] of G_FIELDS) core[key] = toNutrientNumber(n[field]);
  for (const [field, key] of G_TO_MG_FIELDS) core[key] = toNutrientNumber(n[field], 1000);
  // OFF `alcohol_100g` is % vol, not grams — leave unknown rather than mis-store it.
  core.alcohol_g = null;

  let energyDerivation: EnergyDerivation | null = null;
  const kcal = toNutrientNumber(n['energy-kcal_100g']);
  const kj = toRawNumber(n['energy-kj_100g'] ?? n['energy_100g']);
  if (kcal !== null) {
    core.energy_kcal = kcal;
    energyDerivation = 'label';
  } else if (kj !== null) {
    core.energy_kcal = toNutrientNumber(kj, 1 / 4.184);
    energyDerivation = 'calculated';
  }

  const warnings: string[] = [];
  if (p.nutrition_data_per && p.nutrition_data_per !== '100g') {
    warnings.push(`nutrition_data_per=${sanitizeFoodText(p.nutrition_data_per, { maxLength: 20 })}; per-100 g values may be derived by OFF`);
  }
  const checked = enforcePlausibility(core, 'label');
  core = checked.core;
  warnings.push(...checked.warnings);

  const micronutrients: Record<string, Micronutrient> = {};
  for (const [field, key, unit, factor] of MICRO_FIELDS) {
    const v = toNutrientNumber(n[field], factor);
    if (v !== null) micronutrients[key] = { amount: v, unit };
  }

  const name = sanitizeFoodText(p.product_name || p.product_name_en, { field: 'name' }) || `Product ${code}`;
  const brand = sanitizeOptionalFoodText(firstBrand(p.brands), { field: 'brand' });
  const portions: NormalizedPortion[] = [];
  const servingGrams = toNutrientNumber(p.serving_quantity);
  if (servingGrams && servingGrams > 0 && servingGrams <= 10000) {
    portions.push({ label: sanitizeFoodText(p.serving_size, { field: 'serving' }) || `${servingGrams} g serving`, unitKey: 'serving', unitQuantity: 1, gramWeight: servingGrams });
  }

  return {
    sourceType: 'open_food_facts',
    license: 'odbl',
    externalId: code,
    sourceVersion: `OFF API v2 @${fetchedAt.toISOString().slice(0, 16)}Z`,
    sourcePublishedAt: typeof p.last_modified_t === 'number' ? new Date(p.last_modified_t * 1000).toISOString().slice(0, 10) : null,
    sourceUrl: `${OFF_BASE_URL}/product/${code}`,
    attributionText: OFF_ATTRIBUTION,
    isUntrustedText: true,
    kind: 'branded',
    name,
    brandName: brand,
    barcodeGtin: code,
    preparationState: 'as_packaged',
    basis: 'per_100g',
    per100g: core,
    energyDerivation: core.energy_kcal === null ? null : energyDerivation,
    derivation: 'label',
    micronutrients,
    completeness: computeCompleteness(core),
    portions,
    warnings,
    rawPayload: {
      code,
      product_name: name,
      brands: brand,
      quantity: sanitizeOptionalFoodText(p.quantity, { field: 'serving' }),
      serving_size: sanitizeOptionalFoodText(p.serving_size, { field: 'serving' }),
      categories_tags: (p.categories_tags ?? []).slice(0, 20).map((t) => sanitizeFoodText(t, { field: 'category' })).filter(Boolean),
      fetchedAt: fetchedAt.toISOString(),
      searchText: normalizeSearchText(`${name} ${brand ?? ''}`),
    },
  };
}
