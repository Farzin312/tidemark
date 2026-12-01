/**
 * Food catalogue: full-text/trigram search over visible foods (global USDA/CC0 + user custom + recipes),
 * alias resolution, barcode lookup with an Open Food Facts fallback (ODbL runtime cache, graceful offline),
 * food detail (FoodDetailDto) and custom-food creation.
 */
import { z } from 'zod/v4';
import type { FoodDetailDto, FoodPortionDto, FoodSearchResult as FoodSearchResultS, PrepState, Warning } from '@cadence/contracts';
import { energyCrossCheck, NUTRIENT_REGISTRY, type NutrientCode } from '@cadence/domain';
import type { SystemTx, UserTx } from '@cadence/db';
import { offCacheExpiry, FoodSourceError, type NormalizedFood } from '@cadence/food-sources';
import type { ActorContext, AppDeps } from '../core';
import { audit, uuidv7 } from '../core';
import { Errors } from '../errors';
import { round } from '../util/num';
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
} from './food-core';

type FoodSearchResultT = z.infer<typeof FoodSearchResultS>;
export type FoodSearchHit = FoodSearchResultT & {
  recipe_id: string | null;
  is_owned_by_user: boolean;
  default_portion_grams: number | null;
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
  preparation_state: string;
  kind: string;
}

/** Candidate foods for free text, best first. `score` ∈ [0,1]. */
export async function rankFoods(
  tx: UserTx,
  text: string,
  opts: { limit?: number; prepState?: PrepState | null; sources?: readonly ('user' | 'usda' | 'open_food_facts')[] } = {},
): Promise<{ food: FoodRecord; score: number; method: 'fulltext' | 'trigram' }[]> {
  const q = normalizeFoodText(text);
  if (!q) return [];
  const limit = opts.limit ?? 10;
  const { rows } = await tx.query<ScoredRow>(
    `SELECT f.id, f.preparation_state, f.kind,
            GREATEST(similarity(f.search_text, $2), word_similarity($2, f.search_text))::float8 AS score,
            (f.search_tsv @@ plainto_tsquery('simple', $2)) AS ts,
            (SELECT count(*)::int FROM meal_entry_items mi WHERE mi.user_id = $1 AND mi.food_id = f.id) AS uses
       FROM foods f
       JOIN food_nutrients fn ON fn.food_id = f.id AND fn.is_current
       JOIN food_sources fs ON fs.id = fn.food_source_id
      WHERE (f.user_id IS NULL OR f.user_id = $1) AND f.archived_at IS NULL AND f.merged_into_food_id IS NULL
        AND (f.search_tsv @@ plainto_tsquery('simple', $2) OR f.search_text ILIKE '%' || $2 || '%' OR word_similarity($2, f.search_text) > 0.45)
        AND ($4::text[] IS NULL OR (CASE WHEN fs.source_type LIKE 'usda%' THEN 'usda' WHEN fs.source_type = 'open_food_facts' THEN 'open_food_facts' ELSE 'user' END) = ANY($4::text[]))
      ORDER BY ts DESC, score DESC, length(f.name) ASC
      LIMIT $3`,
    [tx.userId, q, Math.max(limit * 3, 15), opts.sources ? [...opts.sources] : null],
  );
  const wanted = opts.prepState ?? null;
  const scored = rows.map((r) => {
    let s = Number(r.score) * 0.7 + (r.ts ? 0.25 : 0) + Math.min(r.uses, 10) * 0.01;
    if (wanted) {
      const st = r.preparation_state;
      const match = st === wanted || (wanted === 'raw' && st === 'dry') || (wanted === 'dry' && st === 'raw');
      s += match ? 0.15 : -0.2;
    }
    if (r.kind === 'recipe' || r.kind === 'user_custom') s += 0.03;
    return { id: r.id, score: Math.max(0, Math.min(1, s)), ts: r.ts };
  });
  scored.sort((a, b) => b.score - a.score);
  const top = scored.slice(0, limit);
  const foods = await loadFoods(tx, top.map((t) => t.id));
  return top.flatMap((t) => {
    const food = foods.get(t.id);
    return food ? [{ food, score: round(t.score, 3), method: t.ts ? ('fulltext' as const) : ('trigram' as const) }] : [];
  });
}

export interface ResolvedText {
  food: FoodRecord;
  method: 'user_alias' | 'agent_search' | 'recent';
  confidence: number;
  aliasDefaultGrams: number | null;
  candidates: { food: FoodRecord; score: number }[];
  ambiguous: boolean;
}

/** Alias → search resolution for a free-text food phrase (quantity already removed). */
export async function resolveFoodText(tx: UserTx, text: string, prepState?: PrepState | null): Promise<ResolvedText | null> {
  const normalized = normalizeFoodText(text);
  if (!normalized) return null;
  const alias = await tx.query<{ food_id: string; default_grams: string | null; id: string }>(
    `SELECT id, food_id, default_grams FROM user_food_aliases WHERE user_id = $1 AND alias_normalized = $2`,
    [tx.userId, normalized],
  );
  const a = alias.rows[0];
  if (a) {
    const food = (await loadFoods(tx, [a.food_id])).get(a.food_id);
    if (food) {
      await tx.query(`UPDATE user_food_aliases SET use_count = use_count + 1, last_used_at = now() WHERE id = $1 AND user_id = $2`, [a.id, tx.userId]);
      return { food, method: 'user_alias', confidence: 0.98, aliasDefaultGrams: a.default_grams === null ? null : Number(a.default_grams), candidates: [{ food, score: 1 }], ambiguous: false };
    }
  }
  const state = prepState ?? detectPrepState(text);
  let ranked = await rankFoods(tx, text, { limit: 5, prepState: state });
  if (!ranked.length) {
    const stripped = stripPrepWords(text);
    if (stripped && stripped !== normalized) ranked = await rankFoods(tx, stripped, { limit: 5, prepState: state });
  }
  const best = ranked[0];
  if (!best) return null;
  const second = ranked[1];
  const ambiguous =
    best.score < 0.5 ||
    (!state && second !== undefined && second.score > best.score - 0.04 && second.food.preparationState !== best.food.preparationState);
  return {
    food: best.food,
    method: 'agent_search',
    confidence: round(Math.min(0.99, best.score), 3),
    aliasDefaultGrams: null,
    candidates: ranked.map((r) => ({ food: r.food, score: r.score })),
    ambiguous,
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

function toSearchHit(food: FoodRecord, score: number, method: FoodSearchResultT['match']['method'], userId: string, defaultPortion: { label: string; grams: number } | null): FoodSearchHit {
  return {
    food_id: food.id,
    name: food.name,
    brand: food.brand,
    kind: food.kind,
    preparation_state: food.preparationState as PrepState,
    verification: food.verification as FoodSearchResultT['verification'],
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
  };
}

export const FoodSearchQuery = z.object({
  q: z.string().trim().min(1).max(200).optional(),
  barcode: z.string().regex(/^[0-9]{8,14}$/).optional(),
  preparation_state: z.enum(['raw', 'cooked', 'dry', 'as_packaged', 'prepared', 'unspecified']).optional(),
  limit: z.coerce.number().int().min(1).max(25).default(10),
  sources: z.array(z.enum(['user', 'usda', 'open_food_facts'])).optional(),
});
export type FoodSearchQuery = z.infer<typeof FoodSearchQuery>;

export interface FoodSearchResponse {
  results: FoodSearchHit[];
  warnings: Warning[];
  offline: boolean;
}

async function searchLocal(tx: UserTx, q: FoodSearchQuery): Promise<FoodSearchHit[]> {
  if (q.barcode) {
    const { rows } = await tx.query<{ id: string }>(
      `SELECT f.id FROM foods f WHERE f.barcode_gtin = $2 AND (f.user_id IS NULL OR f.user_id = $1) AND f.archived_at IS NULL ORDER BY f.user_id NULLS LAST LIMIT 5`,
      [tx.userId, q.barcode],
    );
    const foods = await loadFoods(tx, rows.map((r) => r.id));
    const portions = await loadPortions(tx, [...foods.keys()]);
    return [...foods.values()].map((f) => {
      const def = (portions.get(f.id) ?? []).find((p) => p.isDefault) ?? null;
      return toSearchHit(f, 1, 'barcode', tx.userId, def ? { label: def.label, grams: def.gramWeight } : null);
    });
  }
  const text = q.q ?? '';
  const hits: FoodSearchHit[] = [];
  const seen = new Set<string>();
  const alias = await tx.query<{ food_id: string; alias_text: string }>(
    `SELECT food_id, alias_text FROM user_food_aliases WHERE user_id = $1 AND (alias_normalized = $2 OR alias_normalized % $2) ORDER BY similarity(alias_normalized, $2) DESC LIMIT 3`,
    [tx.userId, normalizeFoodText(text)],
  );
  const aliasFoods = await loadFoods(tx, alias.rows.map((r) => r.food_id));
  const ranked = await rankFoods(tx, text, { limit: q.limit, prepState: q.preparation_state ?? detectPrepState(text), ...(q.sources ? { sources: q.sources } : {}) });
  const portions = await loadPortions(tx, [...aliasFoods.keys(), ...ranked.map((r) => r.food.id)]);
  const defaultOf = (id: string) => {
    const p = (portions.get(id) ?? []).find((x) => x.isDefault) ?? null;
    return p ? { label: p.label, grams: p.gramWeight } : null;
  };
  for (const f of aliasFoods.values()) {
    if (seen.has(f.id)) continue;
    seen.add(f.id);
    hits.push(toSearchHit(f, 1, 'alias', tx.userId, defaultOf(f.id)));
  }
  for (const r of ranked) {
    if (seen.has(r.food.id)) continue;
    seen.add(r.food.id);
    hits.push(toSearchHit(r.food, r.score, r.method, tx.userId, defaultOf(r.food.id)));
  }
  return hits.slice(0, q.limit);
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

export async function searchFoods(deps: AppDeps, ctx: ActorContext, q: FoodSearchQuery): Promise<FoodSearchResponse> {
  if (!q.q && !q.barcode) throw Errors.badRequest('Provide q or barcode', 'q');
  const local = await deps.db.withUserTransaction(ctx.userId, (tx) => searchLocal(tx, q), { readOnly: true });
  const warnings: Warning[] = [];
  let offline = false;
  if (q.barcode && local.length === 0 && (q.sources === undefined || q.sources.includes('open_food_facts'))) {
    if (!deps.off) {
      warnings.push({ code: 'SOURCE_UNAVAILABLE', message: 'Barcode not in the local catalogue and Open Food Facts lookups are disabled on this instance.' });
    } else {
      try {
        const product = await deps.off.getProductByBarcode(q.barcode, deps.now());
        if (product) {
          await deps.db.withSystemTransaction((stx) => persistOffFood(stx, product, deps.now()));
          const again = await deps.db.withUserTransaction(ctx.userId, (tx) => searchLocal(tx, q), { readOnly: true });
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

export const RecentFoodsQuery = z.object({ limit: z.coerce.number().int().min(1).max(50).default(20) });

/**
 * The caller's most recently logged foods (active meals, active items), deduplicated by food and ordered by last use —
 * the same `FoodSearchHit` shape (and `FoodSearchResponse` envelope) as search, with `match.method = 'recent'`.
 * Archived foods are skipped.
 */
export async function recentFoods(tx: UserTx, limit = 20): Promise<FoodSearchResponse> {
  const { rows } = await tx.query<{ food_id: string }>(
    `SELECT r.food_id FROM (
       SELECT DISTINCT ON (i.food_id) i.food_id, e.logged_at
         FROM meal_entry_items i
         JOIN meal_entries e ON e.id = i.meal_entry_id AND e.user_id = i.user_id
         JOIN foods f ON f.id = i.food_id AND f.archived_at IS NULL
        WHERE i.user_id = $1 AND i.status = 'active' AND e.status = 'active' AND i.food_id IS NOT NULL
        ORDER BY i.food_id, e.logged_at DESC, i.created_at DESC
     ) r ORDER BY r.logged_at DESC LIMIT $2`,
    [tx.userId, limit],
  );
  const ids = rows.map((r) => r.food_id);
  const foods = await loadFoods(tx, ids);
  const portions = await loadPortions(tx, ids);
  const results: FoodSearchHit[] = [];
  ids.forEach((id, i) => {
    const f = foods.get(id);
    if (!f) return;
    const def = (portions.get(id) ?? []).find((p) => p.isDefault) ?? null;
    results.push(toSearchHit(f, 1 - i / Math.max(ids.length, 1), 'recent', tx.userId, def ? { label: def.label, grams: def.gramWeight } : null));
  });
  return { results, warnings: [], offline: false };
}

// ─────────────────────────────────────────── detail

const DISPLAY_CORE: readonly CoreCode[] = CORE_CODES;

export async function foodDetail(tx: UserTx, foodId: string): Promise<FoodDetailDto> {
  const food = await loadFood(tx, foodId);
  const portions = (await loadPortions(tx, [foodId])).get(foodId) ?? [];
  const lineage = await tx.query<{ source_type: FoodRecord['source']['sourceType']; external_id: string | null; license: 'cc0' | 'odbl' | 'user'; source_version: string; fetched_at: Date; attribution_text: string }>(
    `SELECT source_type, external_id, license, source_version, fetched_at, attribution_text FROM food_sources WHERE food_id = $1 AND (user_id IS NULL OR user_id = $2) ORDER BY fetched_at DESC`,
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

const NullableNutrient = z.number().min(0).max(100000).nullable().optional();

export const CustomFoodInput = z.object({
  name: z.string().trim().min(1).max(300),
  brand: z.string().trim().max(200).nullable().optional(),
  preparation_state: z.enum(['raw', 'cooked', 'dry', 'as_packaged', 'prepared', 'unspecified']).default('unspecified'),
  barcode: z.string().regex(/^[0-9]{8,14}$/).nullable().optional(),
  basis: z.enum(['per_100g', 'per_serving']).default('per_100g'),
  serving: z
    .object({ label: z.string().trim().min(1).max(120), unit_key: z.string().regex(/^[a-z_]{1,32}$/).default('serving'), grams: z.number().gt(0).max(10000) })
    .optional(),
  nutrients: z.object(Object.fromEntries(CORE_CODES.map((c) => [c, NullableNutrient])) as Record<CoreCode, typeof NullableNutrient>),
  micronutrients: z.record(z.string().regex(/^[a-z][a-z0-9_]{1,40}$/), z.object({ amount: z.number().min(0).nullable(), unit: z.enum(['g', 'mg', 'ug', 'µg']) })).optional(),
  alias: z.string().trim().min(1).max(120).optional(),
});
export type CustomFoodInput = z.infer<typeof CustomFoodInput>;

export async function createCustomFood(tx: UserTx, ctx: ActorContext, input: CustomFoodInput): Promise<FoodDetailDto> {
  if (input.basis === 'per_serving' && !input.serving) throw Errors.validation('serving.grams is required when basis = per_serving', 'serving');
  const factor = input.basis === 'per_serving' ? 100 / input.serving!.grams : 1;
  const per100: Record<string, number | null> = {};
  for (const c of CORE_CODES) {
    const v = input.nutrients[c];
    per100[c] = v === null || v === undefined ? null : round(v * factor, 4);
  }
  const missing = CORE_CODES.filter((c) => per100[c] === null);
  const coreKnown = CORE_CODES.length - missing.length;
  const pct = round((coreKnown / CORE_CODES.length) * 100, 2);
  const micros: Record<string, { amount: number | null; unit: string }> = {};
  for (const [k, m] of Object.entries(input.micronutrients ?? {})) micros[k] = { amount: m.amount === null ? null : round(m.amount * factor, 4), unit: m.unit === 'µg' ? 'ug' : m.unit };
  const foodId = uuidv7();
  const sourceId = uuidv7();
  await tx.query(
    `INSERT INTO foods (id, user_id, kind, name, brand_name, search_text, preparation_state, barcode_gtin, verification, primary_source_id)
     VALUES ($1, $2, 'user_custom', $3, $4, $5, $6, $7, 'user', $8)`,
    [foodId, tx.userId, input.name, input.brand ?? null, normalizeFoodText(`${input.name} ${input.brand ?? ''}`), input.preparation_state, input.barcode ?? null, sourceId],
  );
  await tx.query(
    `INSERT INTO food_sources (id, food_id, user_id, source_type, license, source_version, fetched_at, attribution_text)
     VALUES ($1, $2, $3, 'user_entry', 'user', 'user@v1', now(), 'Entered by the user')`,
    [sourceId, foodId, tx.userId],
  );
  await tx.query(
    `INSERT INTO food_nutrients (food_id, food_source_id, basis, ${CORE_CODES.join(', ')}, energy_derivation, micronutrients, completeness_json, completeness_core_pct, derivation)
     VALUES ($1, $2, 'per_100g', ${CORE_CODES.map((_, i) => `$${i + 3}`).join(', ')}, $${CORE_CODES.length + 3}, $${CORE_CODES.length + 4}::jsonb, $${CORE_CODES.length + 5}::jsonb, $${CORE_CODES.length + 6}, 'user')`,
    [
      foodId,
      sourceId,
      ...CORE_CODES.map((c) => per100[c]),
      per100.energy_kcal === null ? null : 'label',
      JSON.stringify(micros),
      JSON.stringify({ core_known: coreKnown, core_total: CORE_CODES.length, core_pct: pct, missing }),
      pct,
    ],
  );
  if (input.serving) {
    await tx.query(
      `INSERT INTO food_portions (food_id, food_source_id, user_id, label, unit_key, unit_quantity, gram_weight, preparation_state, is_default, source, sort_order)
       VALUES ($1, $2, $3, $4, $5, 1, $6, $7, false, 'user', 0)`,
      [foodId, sourceId, tx.userId, input.serving.label, input.serving.unit_key, input.serving.grams, input.preparation_state],
    );
  }
  if (input.alias) {
    await tx.query(
      `INSERT INTO user_food_aliases (user_id, alias_text, alias_normalized, food_id, default_grams, default_preparation_state, origin, confirmed_at)
       VALUES ($1, $2, $3, $4, $5, $6, 'manual', now())
       ON CONFLICT (user_id, alias_normalized) DO UPDATE SET food_id = EXCLUDED.food_id, default_grams = EXCLUDED.default_grams`,
      [tx.userId, input.alias, normalizeFoodText(input.alias), foodId, input.serving?.grams ?? null, input.preparation_state],
    );
  }
  await audit(tx, ctx, { action: 'food.created', entityType: 'food', entityId: foodId, metadata: { name: input.name } });
  return foodDetail(tx, foodId);
}

export function micronutrientUnit(code: string, fallback: string): string {
  const def = (NUTRIENT_REGISTRY as Record<string, { unit: string } | undefined>)[code as NutrientCode];
  return def?.unit ?? fallback;
}

export { mapFoodRow, FOOD_SELECT };
