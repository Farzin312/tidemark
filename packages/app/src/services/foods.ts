/**
 * Food catalogue: full-text/trigram search over visible foods (global USDA/CC0 + user custom + recipes),
 * alias resolution, barcode lookup with an Open Food Facts fallback (ODbL runtime cache, graceful offline),
 * food detail (FoodDetailDto) and custom-food creation.
 */
import { z } from 'zod/v4';
import { CustomFoodInput, CustomFoodPatchInput, FoodAliasInput } from '@cadence/contracts';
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
  type MicroValue,
  type Per100,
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

const FALLBACK_STOP_WORDS = new Set(['and', 'are', 'for', 'from', 'my', 'pct', 'plus', 'some', 'the', 'usual', 'with']);

type RankedFoodMethod = 'fulltext' | 'trigram' | 'token_overlap';

/** Candidate foods for free text, best first. `score` ∈ [0,1]. */
export async function rankFoods(
  tx: UserTx,
  text: string,
  opts: { limit?: number; prepState?: PrepState | null; sources?: readonly ('user' | 'usda' | 'open_food_facts')[] } = {},
): Promise<{ food: FoodRecord; score: number; method: RankedFoodMethod }[]> {
  const q = normalizeFoodText(text);
  if (!q) return [];
  const limit = opts.limit ?? 10;
  const sources = opts.sources ?? null;
  const visibleFoods = `FROM foods f
       JOIN food_nutrients fn ON fn.food_id = f.id AND fn.is_current
       JOIN food_sources fs ON fs.id = fn.food_source_id
      WHERE (f.user_id IS NULL OR f.user_id = $1) AND f.archived_at IS NULL AND f.merged_into_food_id IS NULL
        AND ($3::text[] IS NULL OR (CASE WHEN fs.source_type LIKE 'usda%' THEN 'usda' WHEN fs.source_type = 'open_food_facts' THEN 'open_food_facts' ELSE 'user' END) = ANY($3::text[]))`;
  const { rows } = await tx.query<ScoredRow>(
    `SELECT f.id, f.preparation_state, f.kind,
            GREATEST(similarity(f.search_text, $2), word_similarity($2, f.search_text))::float8 AS score,
            (f.search_tsv @@ plainto_tsquery('simple', $2)) AS ts,
            (SELECT count(*)::int FROM meal_entry_items mi WHERE mi.user_id = $1 AND mi.food_id = f.id) AS uses
       ${visibleFoods}
        AND (f.search_tsv @@ plainto_tsquery('simple', $2) OR f.search_text ILIKE '%' || $2 || '%' OR word_similarity($2, f.search_text) > 0.45)
      ORDER BY ts DESC, score DESC, length(f.name) ASC, f.id
      LIMIT $4`,
    [tx.userId, q, sources, Math.max(limit * 3, 15)],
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
    return { id: r.id, score: Math.max(0, Math.min(1, s)), method: r.ts ? ('fulltext' as const) : ('trigram' as const) };
  });
  scored.sort((a, b) => b.score - a.score);
  const top: { id: string; score: number; method: RankedFoodMethod }[] = scored.slice(0, limit);
  const tokens = [...new Set(q.split(' ').filter((token) => token.length >= 3 && !FALLBACK_STOP_WORDS.has(token)))];
  if (rows.length < 3 && top.length < limit && tokens.length >= 2) {
    const fallback = await tx.query<{ id: string; similarity: number; token_matches: number }>(
      `SELECT f.id, similarity(f.search_text, $2)::float8 AS similarity,
              (SELECT count(*)::int FROM unnest($4::text[]) AS t(token)
                WHERE t.token = ANY(tsvector_to_array(f.search_tsv))) AS token_matches
         ${visibleFoods}
          AND f.search_tsv @@ to_tsquery('simple', $5) AND NOT (f.id = ANY($6::uuid[]))
        ORDER BY token_matches DESC, similarity DESC, length(f.name) ASC, f.id
        LIMIT $7`,
      [tx.userId, q, sources, tokens, tokens.join(' | '), top.map((hit) => hit.id), limit - top.length],
    );
    // Shared tokens are useful suggestions, but must stay below the automatic resolution threshold.
    const ceiling = Math.min(0.44, top.at(-1)?.score ?? 1);
    for (const row of fallback.rows) {
      const score = ceiling * (row.token_matches + row.similarity) / (tokens.length + 1);
      top.push({ id: row.id, score, method: 'token_overlap' });
    }
  }
  const foods = await loadFoods(tx, top.map((t) => t.id));
  return top.flatMap((t) => {
    const food = foods.get(t.id);
    return food ? [{ food, score: round(t.score, 3), method: t.method }] : [];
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
      return { food, method: 'user_alias', confidence: 0.98, aliasDefaultGrams: a.default_grams === null ? null : Number(a.default_grams), candidates: [{ food, score: 1 }], ambiguous: false };
    }
  }
  const state = prepState ?? detectPrepState(text);
  let ranked = await rankFoods(tx, text, { limit: 5, prepState: state });
  if (!ranked.length || ranked[0]?.method === 'token_overlap') {
    const stripped = stripPrepWords(text);
    if (stripped && stripped !== normalized) {
      const strippedRanked = await rankFoods(tx, stripped, { limit: 5, prepState: state });
      if (strippedRanked.length) ranked = strippedRanked;
    }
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
  const aliasFoods = await loadFoods(tx, alias.rows.map((r) => r.food_id), false);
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
    hits.push(toSearchHit(r.food, r.score, r.method === 'token_overlap' ? 'fulltext' : r.method, tx.userId, defaultOf(r.food.id)));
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
