/**
 * Idempotent seeds.
 *
 *   npx tsx packages/db/src/seed.ts                 # demo owner + full demo history (dev / demo instances ONLY)
 *   npx tsx packages/db/src/seed.ts --catalog-only  # global USDA foods + exercise catalogue, ZERO users (production-safe)
 *
 * - `seedCatalog()` and `seedDatabase()` share the same global-catalogue writers, inside one transaction guarded by
 *   `pg_advisory_xact_lock(72361002)`. On conflict the writers re-read the winning row ids before inserting children,
 *   so re-runs (or a catalogue that was imported with different ids) stay idempotent.
 *
 * - Every row gets a deterministic UUID (sha256 of a stable name, version-7/variant bits set) and is inserted with
 *   `ON CONFLICT DO NOTHING`, so re-running inserts nothing and never rewrites history (append-only tables stay intact).
 * - The demo timeline is anchored to the date of the first run (stored in preferences `system / seed.anchor_date`),
 *   so a re-run on a later day does not create a second, shifted history.
 * - Runs as the table owner in one transaction (RLS is enabled but not forced for the owner).
 * - Uses @node-rs/argon2 directly: @cadence/db may not depend on @cadence/crypto (.waypost.yaml).
 */
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { hash as argon2Hash, type Algorithm } from '@node-rs/argon2';
import { createPool, loadRootEnv, resolveDatabaseUrl, type Pool, type PoolClient } from './client';
import type { Queryable } from './scoped-db';
import {
  CORE_CODES,
  EXERCISES,
  LABEL_FOODS,
  TEMPLATE_DAYS,
  USDA_FOODS,
  VARIANTS,
  type CoreNutrients,
  type MicroValue,
  type PlannedExercise,
} from './seed-data';

export const DEMO_EMAIL = 'demo@cadence.local';
export const DEMO_PASSWORD = 'CadenceDemo2026!';
export const DEMO_TIMEZONE = 'America/New_York';
const ENGINE_VERSION = 'seed-1.0.0';
const SR_VERSION = 'FDC SR Legacy 2018-04';
const SR_ATTRIBUTION = 'U.S. Department of Agriculture, Agricultural Research Service. FoodData Central — SR Legacy. Public domain (CC0 1.0).';

// ─────────────────────────────────────────── helpers

/** Deterministic UUID with version 7 / RFC 4122 variant bits (passes the app's UUID validators). */
export function seedUuid(name: string): string {
  const b = createHash('sha256').update(`cadence-seed:${name}`).digest();
  b[6] = 0x70 | (b[6]! & 0x0f);
  b[8] = 0x80 | (b[8]! & 0x3f);
  const h = b.subarray(0, 16).toString('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}

class Jsonb {
  constructor(readonly value: unknown) {}
}
const jsonb = (v: unknown): Jsonb => new Jsonb(v);

interface Tally {
  inserted: Record<string, number>;
}

async function ins(c: PoolClient, tally: Tally, table: string, row: Record<string, unknown>): Promise<boolean> {
  const cols = Object.keys(row);
  const vals = cols.map((k) => {
    const v = row[k];
    return v instanceof Jsonb ? JSON.stringify(v.value) : v;
  });
  const ph = cols.map((k, i) => (row[k] instanceof Jsonb ? `$${i + 1}::jsonb` : `$${i + 1}`));
  const res = await c.query(`INSERT INTO ${table} (${cols.join(', ')}) VALUES (${ph.join(', ')}) ON CONFLICT DO NOTHING`, vals);
  const n = res.rowCount ?? 0;
  tally.inserted[table] = (tally.inserted[table] ?? 0) + n;
  return n > 0;
}

/** Local wall-clock time in `tz` → UTC Date (handles DST by re-checking the offset once). */
export function zonedTime(date: string, time: string, tz: string = DEMO_TIMEZONE): Date {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const [hh, mm] = time.split(':').map(Number) as [number, number];
  const wall = Date.UTC(y, m - 1, d, hh, mm);
  const offsetAt = (instant: number): number => {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
    }).formatToParts(new Date(instant));
    const get = (t: string): number => Number(parts.find((p) => p.type === t)?.value);
    return Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second')) - instant;
  };
  let utc = wall - offsetAt(wall);
  utc = wall - offsetAt(utc);
  return new Date(utc);
}

export function localToday(tz: string = DEMO_TIMEZONE, now: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

export function addDays(date: string, days: number): string {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

const round = (v: number, dp: number): number => Math.round(v * 10 ** dp) / 10 ** dp;

/** Exact decimal string arithmetic for loads (BigInt, scale 1e12). */
const SCALE = 12;
function toScaled(v: string | number): bigint {
  const s = typeof v === 'number' ? v.toString() : v;
  const neg = s.startsWith('-');
  const [int = '0', frac = ''] = (neg ? s.slice(1) : s).split('.');
  const n = BigInt(int + frac.padEnd(SCALE, '0').slice(0, SCALE));
  return neg ? -n : n;
}
function fromScaled(n: bigint): string {
  const neg = n < 0n;
  const abs = (neg ? -n : n).toString().padStart(SCALE + 1, '0');
  return `${neg ? '-' : ''}${abs.slice(0, -SCALE)}.${abs.slice(-SCALE)}`;
}
const LB_TO_KG = toScaled('0.45359237');
const ONE = 10n ** BigInt(SCALE);
/** lb → kg, exact to 12 decimals (25 lb → '11.339809250000'). */
export function lbToKg12(lb: string | number): string {
  return fromScaled((toScaled(lb) * LB_TO_KG) / ONE);
}
const mulScaled = (a: string, b: string): string => fromScaled((toScaled(a) * toScaled(b)) / ONE);
const addScaled = (a: string, b: string): string => fromScaled(toScaled(a) + toScaled(b));
const subScaled = (a: string, b: string): string => fromScaled(toScaled(a) - toScaled(b));

// ─────────────────────────────────────────── nutrient helpers

type Core = CoreNutrients;

function coreFromTuple(n: (number | null)[]): Core {
  const [kcal, p, f, sf, c, fib, sug, na, chol, k] = n as (number | null)[];
  return {
    energy_kcal: kcal ?? null, protein_g: p ?? null, fat_g: f ?? null, saturated_fat_g: sf ?? null, trans_fat_g: null,
    carbohydrate_g: c ?? null, fiber_g: fib ?? null, sugars_g: sug ?? null, added_sugars_g: null, sodium_mg: na ?? null,
    cholesterol_mg: chol ?? null, potassium_mg: k ?? null, alcohol_g: 0,
  };
}

function completeness(core: Core): { json: Record<string, unknown>; pct: number } {
  const missing = CORE_CODES.filter((k) => core[k] === null);
  const known = CORE_CODES.length - missing.length;
  const pct = round((known / CORE_CODES.length) * 100, 2);
  return { json: { core_known: known, core_total: CORE_CODES.length, core_pct: pct, missing }, pct };
}

function scaleCore(core: Core, factor: number, dp = 4): Core {
  const out = {} as Core;
  for (const k of CORE_CODES) out[k] = core[k] === null ? null : round(core[k]! * factor, dp);
  return out;
}

function scaleMicros(m: Record<string, MicroValue>, factor: number): Record<string, MicroValue> {
  const out: Record<string, MicroValue> = {};
  for (const [k, v] of Object.entries(m)) out[k] = v.amount === null ? v : { ...v, amount: round(v.amount * factor, 4) };
  return out;
}

interface FoodInfo {
  id: string;
  sourceId: string;
  nutrientId: string;
  name: string;
  state: string;
  per100: Core;
  micros: Record<string, MicroValue>;
  sourceType: string;
  license: string;
  portions: { id: string; label: string; unit: string; qty: number; grams: number }[];
}


// ─────────────────────────────────────────── shared global-catalogue writers

const G = (name: string): string => seedUuid(`global:${name}`);

/**
 * Global USDA SR Legacy foods + sources + current nutrient profile + portions. Existing rows are matched by stable
 * provenance — `(source_type, external_id, source_version)` for foods/sources, the food's current nutrient profile,
 * and `(label, unit_key, gram_weight)` for portions — and their actual ids are returned, so children never point at a
 * deterministic id that lost an `ON CONFLICT DO NOTHING` race to a pre-existing row.
 */
async function seedGlobalFoods(c: PoolClient, tally: Tally, fetchedAt: Date): Promise<Map<string, FoodInfo>> {
  const foods = new Map<string, FoodInfo>();
  for (const f of USDA_FOODS) {
    const externalId = `ndb:${f.ndb}`;
    const prior = await c.query<{ id: string; food_id: string }>(
      `SELECT id, food_id FROM food_sources WHERE source_type = 'usda_sr_legacy' AND external_id = $1 AND source_version = $2`,
      [externalId, SR_VERSION],
    );
    const foodId = prior.rows[0]?.food_id ?? G(`food:${f.key}`);
    const sourceId = prior.rows[0]?.id ?? G(`source:${f.key}`);
    const per100 = coreFromTuple(f.n);
    const micros = f.micros ?? {};
    const comp = completeness(per100);
    await ins(c, tally, 'foods', {
      id: foodId, kind: 'generic', name: f.name, search_text: normalizeSearch(f.name), preparation_state: f.state,
      cooking_method: f.cookingMethod ?? null, verification: 'authoritative', primary_source_id: sourceId,
    });
    await ins(c, tally, 'food_sources', {
      id: sourceId, food_id: foodId, source_type: 'usda_sr_legacy', license: 'cc0', external_id: externalId, source_version: SR_VERSION,
      source_published_at: '2018-04-01', fetched_at: fetchedAt, source_url: 'https://fdc.nal.usda.gov/', attribution_text: SR_ATTRIBUTION,
      raw_payload: jsonb({ seed: true, ndb: f.ndb, ...(f.caveat ? { caveat: f.caveat } : {}) }),
    });

    // Preserve whichever nutrient profile is already current for this food.
    const current = await c.query<{ id: string }>(`SELECT id FROM food_nutrients WHERE food_id = $1 AND is_current`, [foodId]);
    let nutrientId = current.rows[0]?.id;
    if (!nutrientId) {
      nutrientId = G(`nutrients:${f.key}`);
      await ins(c, tally, 'food_nutrients', {
        id: nutrientId, food_id: foodId, food_source_id: sourceId, basis: 'per_100g', ...per100, energy_derivation: 'atwater_specific',
        micronutrients: jsonb(micros), completeness_json: jsonb(comp.json), completeness_core_pct: comp.pct, derivation: 'analytical',
      });
    }

    // Match existing global portions on stable attributes; never add a second default.
    const existing = await c.query<{ id: string; label: string; unit_key: string; gram_weight: string; is_default: boolean }>(
      `SELECT id, label, unit_key, gram_weight::text, is_default FROM food_portions WHERE food_id = $1 AND user_id IS NULL`,
      [foodId],
    );
    let hasDefault = existing.rows.some((r) => r.is_default);
    const portions: FoodInfo['portions'] = [];
    for (const [i, p] of f.portions.entries()) {
      const match = existing.rows.find((r) => r.label === p.label && r.unit_key === p.unit && Number(r.gram_weight) === p.grams);
      if (match) {
        portions.push({ id: match.id, ...p });
        continue;
      }
      const id = G(`portion:${f.key}:${i}`);
      const makeDefault = i === 0 && !hasDefault;
      await ins(c, tally, 'food_portions', {
        id, food_id: foodId, food_source_id: sourceId, label: p.label, unit_key: p.unit, unit_quantity: p.qty, gram_weight: p.grams,
        preparation_state: f.state, is_default: makeDefault, source: 'usda', sort_order: i,
      });
      if (makeDefault) hasDefault = true;
      portions.push({ id, ...p });
    }
    foods.set(f.key, { id: foodId, sourceId, nutrientId, name: f.name, state: f.state, per100, micros, sourceType: 'usda_sr_legacy', license: 'cc0', portions });
  }
  return foods;
}

interface ExerciseRef {
  id: string;
  bwf: number | null;
  mode: string;
}

/** Global exercise catalogue (matched by global `slug`) and variants (matched by `(exercise_id, global, slug)`). */
async function seedGlobalExercises(
  c: PoolClient,
  tally: Tally,
): Promise<{ exerciseIds: Map<string, ExerciseRef>; variantIds: Map<string, { id: string; bwf: number | null }> }> {
  const exerciseIds = new Map<string, ExerciseRef>();
  for (const e of EXERCISES) {
    const prior = await c.query<{ id: string }>('SELECT id FROM exercises WHERE user_id IS NULL AND slug = $1', [e.slug]);
    const id = prior.rows[0]?.id ?? G(`exercise:${e.slug}`);
    const aliases = e.aliases ?? [];
    const searchText = normalizeSearch([e.name, ...aliases].join(' '));
    const secondary = e.secondary ?? [];
    const didInsert = await ins(c, tally, 'exercises', {
      id, slug: e.slug, name: e.name, aliases, search_text: searchText,
      tracking_type: e.tracking, default_load_mode: e.mode, bodyweight_fraction: e.bwf ?? null, movement_pattern: e.pattern,
      primary_muscles: e.primary, secondary_muscles: secondary, equipment: e.equipment, is_unilateral: e.unilateral ?? false,
      source: 'seed', source_license: 'CC0-1.0',
    });
    if (!didInsert) {
      await c.query(
        `UPDATE exercises SET aliases = $2, search_text = $3, secondary_muscles = $4
           WHERE id = $1 AND user_id IS NULL AND (aliases IS DISTINCT FROM $2 OR search_text IS DISTINCT FROM $3 OR secondary_muscles IS DISTINCT FROM $4)`,
        [id, aliases, searchText, secondary],
      );
    }
    exerciseIds.set(e.slug, { id, bwf: e.bwf ?? null, mode: e.mode });
  }
  const variantIds = new Map<string, { id: string; bwf: number | null }>();
  for (const v of VARIANTS) {
    const ex = exerciseIds.get(v.exercise);
    if (!ex) throw new Error(`seed: unknown exercise ${v.exercise}`);
    const prior = await c.query<{ id: string }>('SELECT id FROM exercise_variants WHERE exercise_id = $1 AND user_id IS NULL AND slug = $2', [ex.id, v.slug]);
    const id = prior.rows[0]?.id ?? G(`variant:${v.exercise}:${v.slug}`);
    await ins(c, tally, 'exercise_variants', {
      id, exercise_id: ex.id, slug: v.slug, name: v.name, grip: v.grip ?? null, stance: v.stance ?? null, angle_degrees: v.angle ?? null,
      equipment_override: v.equipment ?? null, load_mode_override: v.mode ?? null, bodyweight_fraction_override: v.bwf ?? null,
      attributes_json: jsonb(v.attrs ?? {}),
    });
    variantIds.set(`${v.exercise}:${v.slug}`, { id, bwf: v.bwf ?? null });
  }
  return { exerciseIds, variantIds };
}

// ─────────────────────────────────────────── catalogue-only seed (production-safe: zero users)

export const CATALOG_TABLES = ['foods', 'food_sources', 'food_nutrients', 'food_portions', 'exercises', 'exercise_variants'] as const;
export type CatalogTable = (typeof CATALOG_TABLES)[number];

export interface CatalogCounts {
  users: number;
  global_foods: number;
  global_food_sources: number;
  global_food_nutrients: number;
  global_food_portions: number;
  global_exercises: number;
  global_exercise_variants: number;
}

export interface CatalogSeedResult {
  /** Rows inserted by this run per catalogue table (all zeros on a re-run). */
  inserted: Record<CatalogTable, number>;
  /** Committed global catalogue totals (counted inside the seeding transaction). */
  counts: CatalogCounts;
}

export async function catalogCounts(db: Queryable): Promise<CatalogCounts> {
  const { rows } = await db.query<CatalogCounts>(
    `SELECT
       (SELECT count(*)::int FROM users) AS users,
       (SELECT count(*)::int FROM foods WHERE user_id IS NULL) AS global_foods,
       (SELECT count(*)::int FROM food_sources WHERE user_id IS NULL) AS global_food_sources,
       (SELECT count(*)::int FROM food_nutrients n JOIN foods f ON f.id = n.food_id WHERE f.user_id IS NULL) AS global_food_nutrients,
       (SELECT count(*)::int FROM food_portions WHERE user_id IS NULL) AS global_food_portions,
       (SELECT count(*)::int FROM exercises WHERE user_id IS NULL) AS global_exercises,
       (SELECT count(*)::int FROM exercise_variants WHERE user_id IS NULL) AS global_exercise_variants`,
  );
  return rows[0]!;
}

/**
 * Seed ONLY the instance-global catalogue: USDA SR Legacy foods (CC0) and the exercise/variant catalogue. Creates zero
 * users, so it is safe for staging/production. One client, one transaction, `pg_advisory_xact_lock(72361002)` (shared
 * with the demo seed) so concurrent runs serialize and converge.
 */
export async function seedCatalog(pool: Pool, opts: { log?: (m: string) => void; fetchedAt?: Date } = {}): Promise<CatalogSeedResult> {
  const log = opts.log ?? (() => {});
  const tally: Tally = { inserted: {} };
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    await c.query('SELECT pg_advisory_xact_lock(72361002)');
    const foods = await seedGlobalFoods(c, tally, opts.fetchedAt ?? new Date());
    const { exerciseIds, variantIds } = await seedGlobalExercises(c, tally);
    const counts = await catalogCounts(c);
    await c.query('COMMIT');
    log(`catalog committed: ${foods.size} USDA foods, ${exerciseIds.size} exercises, ${variantIds.size} variants`);
    const inserted = Object.fromEntries(CATALOG_TABLES.map((t) => [t, tally.inserted[t] ?? 0])) as Record<CatalogTable, number>;
    return { inserted, counts };
  } catch (err) {
    await c.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    c.release();
  }
}

// ─────────────────────────────────────────── main (demo seed)

export interface SeedResult {
  userId: string;
  anchorDate: string;
  createdUser: boolean;
  inserted: Record<string, number>;
  counts: SeedCounts;
}

export async function seedDatabase(pool: Pool, opts: { log?: (m: string) => void; today?: string; allowProductionSeed?: boolean } = {}): Promise<SeedResult> {
  if (!opts.allowProductionSeed) assertDemoSeedAllowed(pool);
  const log = opts.log ?? (() => {});
  const tally: Tally = { inserted: {} };
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    await c.query('SELECT pg_advisory_xact_lock(72361002)');

    // ── user (hash only when the account does not exist yet)
    const existing = await c.query<{ id: string }>('SELECT id FROM users WHERE email = $1', [DEMO_EMAIL]);
    let userId = existing.rows[0]?.id;
    let createdUser = false;
    if (!userId) {
      userId = seedUuid('user:demo');
      const passwordHash = await argon2Hash(DEMO_PASSWORD, {
        algorithm: 2 as Algorithm, // Argon2id (const enum)
        memoryCost: 19456,
        timeCost: 2,
        parallelism: 1,
        outputLen: 32,
      });
      // The demo account is the owner ONLY on an empty local instance (single-user preview). When an owner already
      // exists, or on staging, it is a plain member so a public demo login can never manage invitations or users.
      const ownerExists = (await c.query('SELECT 1 FROM users WHERE role = $1 LIMIT 1', ['owner'])).rows.length > 0;
      const stagingTier = ['staging', 'preview'].includes((process.env.CADENCE_ENV ?? '').trim().toLowerCase());
      const demoRole = ownerExists || stagingTier ? 'member' : 'owner';
      await ins(c, tally, 'users', { id: userId, email: DEMO_EMAIL, email_verified_at: new Date(), password_hash: passwordHash, role: demoRole });
      createdUser = true;
    }
    await c.query(`SELECT set_config('cadence.user_id', $1, true)`, [userId]);
    const U = (name: string): string => seedUuid(`${userId}:${name}`);

    // ── anchor date
    const anchorRow = await c.query<{ value_json: string }>(
      `SELECT value_json FROM preferences WHERE user_id = $1 AND namespace = 'system' AND key = 'seed.anchor_date'`,
      [userId],
    );
    const D = anchorRow.rows[0]?.value_json ?? opts.today ?? localToday();
    const day = (offset: number): string => addDays(D, offset);
    const at = (offset: number, time: string): Date => zonedTime(day(offset), time);
    log(`anchor date ${D}`);

    // ── profile / preferences / consent
    await ins(c, tally, 'profiles', {
      id: U('profile'), user_id: userId, display_name: 'Demo Athlete', timezone: DEMO_TIMEZONE, locale: 'en-US', unit_system: 'metric',
      body_weight_unit: 'kg', load_unit: 'lb', length_unit: 'cm', distance_unit: 'km', energy_unit: 'kcal', week_start: 1,
      day_boundary_minutes: 180, birth_year: 1991, sex_for_energy_equations: 'male', height_cm: 178.0, activity_level: 'moderate',
      onboarding_completed_at: at(-21, '08:00'),
    });
    const prefs: [string, string, unknown][] = [
      ['system', 'seed.anchor_date', D],
      ['ui', 'theme', 'system'],
      ['nutrition', 'show_micronutrients', true],
      ['nutrition', 'default_meal_slot_by_hour', { '5': 'breakfast', '11': 'lunch', '15': 'snack', '18': 'dinner' }],
      ['nutrition', 'preferred_sources', ['usda_sr_legacy', 'usda_foundation', 'label_ocr']],
      ['agent', 'auto_execute_tier1', true],
      ['agent', 'voice_enabled', false],
      ['notifications', 'weekly_digest', { enabled: true, weekday: 1, hour: 8 }],
      ['training', 'rest_timer_default_s', 120],
    ];
    for (const [ns, key, value] of prefs) {
      await ins(c, tally, 'preferences', { id: U(`pref:${ns}:${key}`), user_id: userId, namespace: ns, key, value_json: jsonb(value), updated_by: 'system' });
    }
    await ins(c, tally, 'consent_records', {
      id: U('consent:privacy'), user_id: userId, consent_type: 'privacy_policy', decision: 'granted', policy_version: '2026-11-01',
      source_channel: 'setup_wizard', details_json: jsonb({ document: 'privacy-policy', locale: 'en-US' }), created_at: at(-21, '08:00'),
    });

    // ── global USDA foods (shared catalogue writer)
    const foods = await seedGlobalFoods(c, tally, at(-21, '08:00'));

    // ── user label foods
    for (const f of LABEL_FOODS) {
      const foodId = U(`food:${f.key}`);
      const sourceId = U(`source:${f.key}`);
      const nutrientId = U(`nutrients:${f.key}`);
      const factor = 100 / f.servingGrams;
      const per100 = scaleCore(coreFromTuple(f.perServing), factor);
      const micros = scaleMicros(f.microsPerServing ?? {}, factor);
      const comp = completeness(per100);
      await ins(c, tally, 'foods', {
        id: foodId, user_id: userId, kind: 'user_custom', name: f.name, brand_name: f.brand, search_text: normalizeSearch(`${f.name} ${f.brand ?? ''}`),
        preparation_state: f.state, verification: f.sourceType === 'label_ocr' ? 'label_verified' : 'user', primary_source_id: sourceId,
      });
      await ins(c, tally, 'food_sources', {
        id: sourceId, food_id: foodId, user_id: userId, source_type: f.sourceType, license: 'user', source_version: `user@${D}`,
        fetched_at: at(-20, '09:00'), attribution_text: 'Entered by user from product label', is_untrusted_text: f.sourceType === 'label_ocr',
      });
      await ins(c, tally, 'food_nutrients', {
        id: nutrientId, food_id: foodId, food_source_id: sourceId, basis: 'per_100g', ...per100, energy_derivation: 'label',
        micronutrients: jsonb(micros), completeness_json: jsonb(comp.json), completeness_core_pct: comp.pct, derivation: 'label',
      });
      const portion = { id: U(`portion:${f.key}`), label: f.servingLabel, unit: f.servingUnit, qty: 1, grams: f.servingGrams };
      await ins(c, tally, 'food_portions', {
        id: portion.id, food_id: foodId, food_source_id: sourceId, label: portion.label, unit_key: portion.unit, unit_quantity: 1,
        gram_weight: portion.grams, preparation_state: f.state, is_default: true, source: 'label', sort_order: 0,
      });
      foods.set(f.key, { id: foodId, sourceId, nutrientId, name: f.name, state: f.state, per100, micros, sourceType: f.sourceType, license: 'user', portions: [portion] });
    }
    const food = (key: string): FoodInfo => {
      const f = foods.get(key);
      if (!f) throw new Error(`seed: unknown food ${key}`);
      return f;
    };

    // ── recipes
    const recipes: { key: string; name: string; description: string; servings: number; cookedWeight: number | null; servingLabel: string;
      ingredients: [string, number, number, string][] }[] = [
      { key: 'turkey_chili', name: 'Turkey Chili', description: 'Batch-cooked lean turkey chili. 1400 g raw → 1148 g cooked (18% moisture loss).',
        servings: 4, cookedWeight: 1148, servingLabel: '1 bowl (1/4 batch)', ingredients: [
          ['ground_turkey_93_raw', 500, 500, 'g'], ['onion', 150, 1.5, 'medium'], ['bell_pepper_red', 150, 1.25, 'medium'], ['garlic', 15, 5, 'clove'],
          ['tomatoes_crushed', 360, 1.5, 'cup'], ['kidney_beans_cooked', 200, 1.125, 'cup'], ['olive_oil', 15, 1.1, 'tbsp'], ['chili_powder', 10, 1.25, 'tbsp'],
        ] },
      { key: 'overnight_oats', name: 'Overnight Protein Oats', description: 'Oats, milk, Greek yogurt, one scoop of whey, chia and blueberries.',
        servings: 1, cookedWeight: null, servingLabel: '1 jar', ingredients: [
          ['oats_rolled_dry', 50, 0.625, 'cup'], ['milk_2pct', 150, 0.6, 'cup'], ['greek_yogurt_nonfat', 100, 100, 'g'],
          ['whey_isolate', 31, 1, 'scoop'], ['chia_seeds', 10, 1, 'tbsp'], ['blueberries', 75, 0.5, 'cup'],
        ] },
    ];
    for (const r of recipes) {
      const recipeId = U(`recipe:${r.key}`);
      const foodId = U(`food:recipe:${r.key}`);
      const sourceId = U(`source:recipe:${r.key}`);
      const nutrientId = U(`nutrients:recipe:${r.key}`);
      const rawTotal = r.ingredients.reduce((s, [, g]) => s + g, 0);
      const yieldGrams = r.cookedWeight ?? rawTotal;
      // Unknown in any ingredient → unknown in the recipe (never silently zero).
      const sum = {} as Core;
      for (const k of CORE_CODES) {
        let total: number | null = 0;
        for (const [key, grams] of r.ingredients) {
          const v = food(key).per100[k];
          if (v === null || total === null) total = null;
          else total += (v * grams) / 100;
        }
        sum[k] = total;
      }
      const per100 = scaleCore(sum, 100 / yieldGrams);
      const microSum: Record<string, MicroValue> = {};
      for (const [key, grams] of r.ingredients) {
        for (const [mk, mv] of Object.entries(food(key).micros)) {
          if (mv.amount === null) continue;
          const prev = microSum[mk];
          microSum[mk] = { unit: mv.unit, amount: round((prev?.amount ?? 0) + (mv.amount * grams) / 100, 4) };
        }
      }
      const micros = scaleMicros(microSum, 100 / yieldGrams);
      const comp = completeness(per100);
      await ins(c, tally, 'recipes', {
        id: recipeId, user_id: userId, name: r.name, description: r.description, servings: r.servings, total_cooked_weight_g: r.cookedWeight,
        yield_basis: r.cookedWeight ? 'measured_cooked_weight' : 'sum_of_ingredients', food_id: foodId, source_kind: 'manual',
      });
      await ins(c, tally, 'foods', {
        id: foodId, user_id: userId, kind: 'recipe', name: r.name, search_text: normalizeSearch(r.name), preparation_state: r.cookedWeight ? 'cooked' : 'prepared',
        verification: 'user', recipe_id: recipeId, primary_source_id: sourceId,
      });
      await ins(c, tally, 'food_sources', {
        id: sourceId, food_id: foodId, user_id: userId, source_type: 'recipe_calculation', license: 'user', source_version: 'recipe@v1',
        fetched_at: at(-19, '18:00'), attribution_text: 'Calculated from recipe ingredients', raw_payload: jsonb({ raw_total_g: rawTotal, yield_g: yieldGrams }),
      });
      await ins(c, tally, 'food_nutrients', {
        id: nutrientId, food_id: foodId, food_source_id: sourceId, basis: 'per_100g', ...per100, energy_derivation: 'calculated',
        micronutrients: jsonb(micros), completeness_json: jsonb(comp.json), completeness_core_pct: comp.pct, derivation: 'recipe',
      });
      const servingGrams = round(yieldGrams / r.servings, 2);
      const portion = { id: U(`portion:recipe:${r.key}`), label: r.servingLabel, unit: 'serving', qty: 1, grams: servingGrams };
      await ins(c, tally, 'food_portions', {
        id: portion.id, food_id: foodId, food_source_id: sourceId, label: portion.label, unit_key: 'serving', unit_quantity: 1, gram_weight: servingGrams,
        preparation_state: r.cookedWeight ? 'cooked' : 'prepared', is_default: true, source: 'derived', sort_order: 0,
      });
      for (const [i, [key, grams, qty, unit]] of r.ingredients.entries()) {
        const f = food(key);
        await ins(c, tally, 'recipe_ingredients', {
          id: U(`recipe:${r.key}:ing:${i}`), recipe_id: recipeId, user_id: userId, position: i, food_id: f.id, grams, quantity_original: qty,
          unit_original: unit, portion_id: f.portions.find((p) => p.unit === unit)?.id ?? null, preparation_state: f.state,
        });
      }
      foods.set(`recipe:${r.key}`, { id: foodId, sourceId, nutrientId, name: r.name, state: r.cookedWeight ? 'cooked' : 'prepared', per100, micros, sourceType: 'recipe_calculation', license: 'user', portions: [portion] });
    }

    // ── aliases
    const aliases: [string, string, number | null, string | null, string | null, string][] = [
      ['chicken', 'chicken_breast_roasted', 150, null, 'cooked', 'manual'],
      ['cooked rice', 'rice_white_long_cooked', null, 'cup', 'cooked', 'agent_confirmed'],
      ['usual oats', 'oats_rolled_dry', 50, null, 'dry', 'manual'],
      ['my scoop', 'whey_isolate', 31, 'scoop', 'dry', 'manual'],
    ];
    for (const [alias, key, grams, portionUnit, state, origin] of aliases) {
      const f = food(key);
      await ins(c, tally, 'user_food_aliases', {
        id: U(`alias:${alias}`), user_id: userId, alias_text: alias, alias_normalized: alias.toLowerCase(), food_id: f.id,
        default_grams: grams ?? f.portions.find((p) => p.unit === portionUnit)?.grams ?? null,
        default_portion_id: portionUnit ? (f.portions.find((p) => p.unit === portionUnit)?.id ?? null) : null,
        default_preparation_state: state, origin, confirmed_at: at(-18, '12:00'), use_count: 6, last_used_at: at(-1, '12:30'),
      });
    }

    // ── exercises & variants (shared global catalogue writer)
    const { exerciseIds, variantIds } = await seedGlobalExercises(c, tally);

    // ── body weight (21 days, 3 skipped, sodium spike) + girths
    const SKIPPED = new Set([-16, -9, -4]);
    const SPIKE = -6;
    const weights = new Map<number, number>();
    for (let o = -20; o <= 0; o++) {
      if (SKIPPED.has(o)) continue;
      const trend = 79.6 + (o + 20) * (-0.35 / 7); // −0.35 kg/week
      const noise = [0.2, -0.1, 0.15, -0.25, 0.05, 0.1, -0.15][(o + 21) % 7]!;
      const kg = round(trend + noise + (o === SPIKE ? 0.9 : o === SPIKE + 1 ? 0.4 : 0), 1);
      weights.set(o, kg);
      await ins(c, tally, 'body_measurements', {
        id: U(`weight:${o}`), user_id: userId, metric: 'body_weight', measured_at: at(o, '06:45'), local_date: day(o), user_timezone: DEMO_TIMEZONE,
        value_canonical: kg, canonical_unit: 'kg', input_value: kg, input_unit: 'kg', source_channel: o % 5 === 0 ? 'agent' : 'manual',
        context_json: jsonb({ fasted: true, post_void: true, ...(o === SPIKE ? { note: 'high-sodium dinner the night before' } : {}) }),
        notes: o === SPIKE ? 'Ramen + soy sauce last night — expect water weight' : null,
      });
    }
    for (const [o, cm] of [[-20, 85.0], [-13, 84.6], [-6, 84.2]] as const) {
      await ins(c, tally, 'body_measurements', {
        id: U(`waist:${o}`), user_id: userId, metric: 'waist', measured_at: at(o, '06:50'), local_date: day(o), user_timezone: DEMO_TIMEZONE,
        value_canonical: cm, canonical_unit: 'cm', input_value: cm, input_unit: 'cm', source_channel: 'manual', context_json: jsonb({ site: 'navel' }),
      });
    }
    await ins(c, tally, 'body_measurements', {
      id: U('rhr:-2'), user_id: userId, metric: 'resting_heart_rate', measured_at: at(-2, '06:40'), local_date: day(-2), user_timezone: DEMO_TIMEZONE,
      value_canonical: 58, canonical_unit: 'bpm', input_value: 58, input_unit: 'bpm', source_channel: 'manual',
    });
    const bodyweightNear = (o: number): string => {
      for (let k = o; k >= -21; k--) {
        const w = weights.get(k);
        if (w !== undefined) return w.toFixed(2);
      }
      return '79.60';
    };

    // ── goals (active) + agent proposal
    const goalsFrom = day(-21);
    await ins(c, tally, 'goals', {
      id: U('goal:nutrition'), user_id: userId, kind: 'nutrition_targets', status: 'active', effective_from: goalsFrom, energy_kcal: 2450, protein_g: 175,
      carbohydrate_g: 270, fat_g: 75, fiber_g: 30, rationale: 'Moderate deficit for ~0.35 kg/week loss while training 3×/week.', proposed_by: 'user',
    });
    await ins(c, tally, 'goals', {
      id: U('goal:weight'), user_id: userId, kind: 'body_weight', status: 'active', effective_from: goalsFrom, target_weight_kg: 76.0,
      target_rate_kg_per_week: -0.35, proposed_by: 'user',
    });
    await ins(c, tally, 'goals', {
      id: U('goal:training'), user_id: userId, kind: 'training_frequency', status: 'active', effective_from: goalsFrom, sessions_per_week: 3, proposed_by: 'user',
    });
    await ins(c, tally, 'goals', {
      id: U('goal:waist'), user_id: userId, kind: 'body_measurement', status: 'active', effective_from: goalsFrom,
      target_json: jsonb({ metric: 'waist', target_cm: 82, unit: 'cm' }), proposed_by: 'user',
    });

    const runId = U('agent_run:weekly-review');
    await ins(c, tally, 'agent_runs', {
      id: runId, user_id: userId, channel: 'chat', input_kind: 'text', input_text: 'My weight trend looks slower this week — should I change my calories?',
      status: 'completed', prompt_version: 'agent-2026.11', tool_catalog_version: '1.0.0', final_message:
        'Your 14-day trend is about −0.30 kg/week, close to the −0.35 target, and the spike on ' + day(SPIKE) +
        ' looks like water from a salty dinner. I drafted a small adjustment (−100 kcal from carbohydrate) for you to review in the Inbox.',
      input_tokens: 2140, output_tokens: 412, llm_call_count: 2, cost_basis: 'unknown', latency_ms: 4800, started_at: at(-1, '20:15'),
      finished_at: at(-1, '20:15'), created_at: at(-1, '20:15'),
    });
    const proposalInput = {
      kind: 'nutrition_targets', effective_from: day(1), energy_kcal: 2350, protein_g: 175, carbohydrate_g: 245, fat_g: 75,
      rationale: 'Trend slightly slower than target over 14 days; small carbohydrate reduction keeps protein and training fuel intact.',
      idempotency_key: 'seed-proposal-0001-nutrition',
    };
    const tiId = U('tool_invocation:goals_propose_update');
    const proposedGoalId = U('goal:nutrition:proposal');
    await ins(c, tally, 'tool_invocations', {
      id: tiId, user_id: userId, agent_run_id: runId, channel: 'agent', tool_name: 'goals_propose_update', tool_version: '1.0.0', risk_tier: 3,
      status: 'proposal_created', input_json: jsonb(proposalInput), input_sha256: createHash('sha256').update(JSON.stringify(proposalInput)).digest(),
      output_json: jsonb({ ok: true, proposal_id: proposedGoalId, status: 'proposed' }), idempotency_key: proposalInput.idempotency_key,
      scopes_used: ['goals:write'], affected_entities: jsonb([{ type: 'goal', id: proposedGoalId }]), duration_ms: 38, created_at: at(-1, '20:15'),
    });
    await ins(c, tally, 'goals', {
      id: proposedGoalId, user_id: userId, kind: 'nutrition_targets', status: 'proposed', effective_from: day(1), energy_kcal: 2350, protein_g: 175,
      carbohydrate_g: 245, fat_g: 75, fiber_g: 30, rationale: proposalInput.rationale, proposed_by: 'agent', proposal_tool_invocation_id: tiId,
      supersedes_goal_id: U('goal:nutrition'),
    });

    // ── workout template (6 sessions / 14 days) — cycle 1 started D−21, cycle 2 started D−7; next = position 4 (Pull)
    const templateId = U('template:6-in-14');
    await ins(c, tally, 'workout_templates', {
      id: templateId, user_id: userId, name: '6-in-14 Upper/Lower/PPL', description: 'Six sessions every 14 days; sequence-preserving rotation.',
      schedule_mode: 'rotating_cycle', cycle_length: 6, cycle_span_days: 14, drift_policy: 'sequence_preserving', anchor_date: day(-21),
      next_cycle_position: 4, cycle_number: 2, is_active: true,
    });
    const dayIds = new Map<number, string>();
    for (const td of TEMPLATE_DAYS) {
      const id = U(`template:6-in-14:day:${td.position}`);
      dayIds.set(td.position, id);
      await ins(c, tally, 'workout_template_days', {
        id, template_id: templateId, user_id: userId, cycle_position: td.position, day_offset: td.offset, name: td.name, focus: td.focus,
        estimated_duration_min: td.durationMin,
        planned_exercises: jsonb(td.exercises.map((p) => ({
          exercise_id: exerciseIds.get(p.slug)!.id, exercise_slug: p.slug, variant_id: p.variant ? variantIds.get(`${p.slug}:${p.variant}`)!.id : null,
          sets: p.sets, reps: p.reps, duration_s: p.durationS ?? null, target_rir: p.rir, load_mode: p.mode ?? exerciseIds.get(p.slug)!.mode,
        }))),
      });
    }

    // 8 completed sessions: cycle 1 positions 2–6, cycle 2 positions 1–3
    const sessions: { cycle: number; position: number; offset: number }[] = [
      ...[2, 3, 4, 5, 6].map((p) => ({ cycle: 1, position: p, offset: -21 + TEMPLATE_DAYS[p - 1]!.offset })),
      ...[1, 2, 3].map((p) => ({ cycle: 2, position: p, offset: -7 + TEMPLATE_DAYS[p - 1]!.offset })),
    ];
    const best = new Map<string, { e1rm: number; load: number; volume: number }>();
    for (const s of sessions) {
      const td = TEMPLATE_DAYS[s.position - 1]!;
      const sessionId = U(`session:c${s.cycle}:p${s.position}`);
      const bw = bodyweightNear(s.offset);
      const startedAt = at(s.offset, '17:45');
      await ins(c, tally, 'workout_sessions', {
        id: sessionId, user_id: userId, template_id: templateId, template_day_id: dayIds.get(s.position), cycle_number: s.cycle,
        cycle_position: s.position, title: td.name, local_date: day(s.offset), user_timezone: DEMO_TIMEZONE, started_at: startedAt,
        ended_at: new Date(startedAt.getTime() + td.durationMin * 60_000), status: 'completed',
        plan_snapshot_json: jsonb({ template_version: 1, day: td.name, exercises: td.exercises.map((e) => e.slug) }), bodyweight_ref_kg: bw,
        bodyweight_ref_source: 'trend', session_rpe: s.cycle === 2 ? 8 : 7.5, source_channel: s.position === 3 && s.cycle === 2 ? 'agent' : 'manual',
      });
      // Progression: an exercise's nth appearance adds n × step.
      for (const [blockIndex, pe] of td.exercises.entries()) {
        const appearances = sessions.filter((x) => x.cycle < s.cycle || (x.cycle === s.cycle && x.position < s.position))
          .filter((x) => TEMPLATE_DAYS[x.position - 1]!.exercises.some((e) => e.slug === pe.slug)).length;
        for (let setIndex = 0; setIndex < pe.sets; setIndex++) {
          await insertSeedSet(c, tally, {
            id: U(`set:c${s.cycle}:p${s.position}:${blockIndex}:${setIndex}`), userId, sessionId, pe, blockIndex, setIndex, appearances, bw,
            exercise: exerciseIds.get(pe.slug)!, variant: pe.variant ? variantIds.get(`${pe.slug}:${pe.variant}`)! : null,
            completedAt: new Date(startedAt.getTime() + (blockIndex * 12 + setIndex * 3 + 5) * 60_000), best,
          });
        }
      }
    }

    // ── cardio (8)
    const cardio: [number, string, string, number, number | null, string | null, number | null, number | null, number | null][] = [
      // offset, type, time, duration_s, input distance, unit, avg HR, max HR, rpe
      [-20, 'run', '07:00', 1860, 5.0, 'km', 148, 165, 6],
      [-18, 'walk', '12:30', 2700, 3.2, 'km', 102, 115, 2],
      [-15, 'indoor_cycle', '07:15', 2400, null, null, 138, 158, 6],
      [-13, 'run', '07:00', 1800, 3.1, 'mi', 151, 170, 7],
      [-10, 'walk', '12:30', 3000, 3.6, 'km', 98, 110, 2],
      [-8, 'row', '07:10', 1200, 5000, 'm', 145, 166, 7],
      [-5, 'hike', '09:00', 7200, 9.4, 'km', 122, 151, 5],
      [-2, 'run', '07:00', 2100, 6.0, 'km', 146, 163, 6],
    ];
    for (const [o, type, time, dur, dist, unit, avg, max, rpe] of cardio) {
      const meters = dist === null ? null : unit === 'mi' ? round(dist * 1609.344, 2) : unit === 'm' ? dist : round(dist * 1000, 2);
      const met = { run: 9.8, walk: 3.5, indoor_cycle: 7.0, row: 7.0, hike: 6.0 }[type] ?? 5;
      await ins(c, tally, 'cardio_activities', {
        id: U(`cardio:${o}`), user_id: userId, activity_type: type, local_date: day(o), user_timezone: DEMO_TIMEZONE, started_at: at(o, time), duration_s: dur,
        distance_m: meters, input_distance: dist, input_distance_unit: unit, avg_heart_rate: avg, max_heart_rate: max,
        elevation_gain_m: type === 'hike' ? 420 : null, energy_kcal_estimate: round(met * Number(bodyweightNear(o)) * (dur / 3600), 1),
        energy_estimate_method: 'met_formula', rpe, source_channel: o === -2 ? 'mcp' : 'manual',
      });
    }

    // ── meals (14 days) + diary days (11 complete, 3 partial)
    const PARTIAL = new Set([-10, -5, 0]);
    let mealCount = 0;
    for (let o = -13; o <= 0; o++) {
      const plan = mealPlanFor(o, PARTIAL.has(o));
      for (const [slotIndex, meal] of plan.entries()) {
        const mealId = U(`meal:${o}:${slotIndex}`);
        const loggedAt = at(o, meal.time);
        const created = await ins(c, tally, 'meal_entries', {
          id: mealId, user_id: userId, logged_date: day(o), logged_at: loggedAt, user_timezone: DEMO_TIMEZONE, meal_slot: meal.slot,
          title: meal.title ?? null, source_channel: meal.channel ?? 'manual', created_at: loggedAt, notes: meal.notes ?? null,
        });
        const itemSnapshots: unknown[] = [];
        for (const [position, it] of meal.items.entries()) {
          const f = food(it.food);
          const portion = it.unit === 'g' ? undefined : f.portions.find((p) => p.unit === it.unit);
          const grams = it.unit === 'g' ? it.qty : round(it.qty * (portion ? portion.grams / portion.qty : NaN), 2);
          if (!Number.isFinite(grams)) throw new Error(`seed: no ${it.unit} portion for ${it.food}`);
          const totals = scaleCore(f.per100, grams / 100, 3);
          const isRecipe = it.food.startsWith('recipe:');
          const snapshot = {
            per_100g: f.per100,
            micronutrients_per_100g: f.micros,
            source: { food_source_id: f.sourceId, source_type: f.sourceType, license: f.license, version: f.sourceType === 'usda_sr_legacy' ? SR_VERSION : 'user' },
            food_nutrient_id: f.nutrientId,
            food_name: f.name,
            engine_version: ENGINE_VERSION,
            completeness: completeness(f.per100).json,
          };
          itemSnapshots.push({ position, food_id: f.id, grams, energy_kcal: totals.energy_kcal });
          await ins(c, tally, 'meal_entry_items', {
            id: U(`meal:${o}:${slotIndex}:item:${position}`), user_id: userId, meal_entry_id: mealId, position, item_kind: isRecipe ? 'recipe' : 'food',
            food_id: f.id, recipe_id: isRecipe ? U(`recipe:${it.food.slice('recipe:'.length)}`) : null, grams, quantity_original: it.qty,
            unit_original: it.unit, portion_id: portion?.id ?? null, preparation_state: f.state, resolution_method: it.method ?? (isRecipe ? 'recipe' : 'manual_pick'),
            resolution_confidence: it.method === 'user_alias' ? 0.98 : null, nutrient_snapshot_json: jsonb(snapshot), snapshot_food_nutrient_id: f.nutrientId,
            energy_kcal: totals.energy_kcal === null ? null : round(totals.energy_kcal, 2), protein_g: totals.protein_g, carbohydrate_g: totals.carbohydrate_g,
            fat_g: totals.fat_g, fiber_g: totals.fiber_g, created_by_revision: 1, updated_by_revision: 1, created_at: loggedAt,
          });
        }
        await ins(c, tally, 'meal_entry_revisions', {
          id: U(`meal:${o}:${slotIndex}:rev:1`), user_id: userId, meal_entry_id: mealId, revision_number: 1, operation: 'create', before_snapshot: null,
          after_snapshot: jsonb({ meal_slot: meal.slot, logged_date: day(o), items: itemSnapshots }), diff_json: jsonb([]),
          source_channel: meal.channel ?? 'manual', actor_type: meal.channel === 'agent' ? 'agent' : 'user', created_at: loggedAt,
        });
        if (created) mealCount++;
      }
      const partial = PARTIAL.has(o);
      await ins(c, tally, 'diary_days', {
        id: U(`diary:${o}`), user_id: userId, logged_date: day(o), completeness_status: partial ? 'partial' : 'complete',
        diary_coverage: partial ? (o === 0 ? 0.35 : 0.6) : 1, source: partial && o !== 0 ? 'user' : 'system',
        notes: o === -10 ? 'Ate out for dinner, not logged' : o === -5 ? 'Hike day — snacks not logged' : null,
      });
    }

    // ── notifications (Inbox)
    const inbox: Record<string, unknown>[] = [
      { key: 'proposal', category: 'proposal_pending', title: 'Review proposed calorie target', body: '2450 → 2350 kcal (carbohydrate 270 → 245 g) from ' + day(1) + '.',
        explain_why: 'The assistant proposed a goal change. Goal changes always need your approval (Tier 3).',
        action_json: jsonb({ type: 'review_goal_proposal', goal_id: proposedGoalId }), related_entity_type: 'goal', related_entity_id: proposedGoalId,
        dedupe_key: `goal-proposal:${proposedGoalId}`, status: 'delivered', delivered_at: at(-1, '20:16'), created_at: at(-1, '20:16') },
      { key: 'workout', category: 'workout_reminder', title: 'Next up: Pull', body: 'Lat pulldown, one-arm row, face pull, hammer curl, chin-ups (~60 min).',
        explain_why: 'Your 6-in-14 template is on position 4 of cycle 2.', action_json: jsonb({ type: 'start_workout', template_day_id: dayIds.get(4) }),
        related_entity_type: 'workout_template_day', related_entity_id: dayIds.get(4), dedupe_key: `workout-reminder:${day(0)}`, status: 'delivered',
        delivered_at: at(0, '07:00'), created_at: at(0, '07:00') },
      { key: 'missed', category: 'missed_log_question', title: 'Was ' + day(-10) + ' a partial day?', body: 'Dinner was not logged. Mark the day as partial so it is excluded from your energy estimate?',
        explain_why: 'Days with missing meals would bias your TDEE estimate low.', dedupe_key: `missed-log:${day(-10)}`, status: 'acted',
        delivered_at: at(-9, '08:00'), read_at: at(-9, '08:30'), acted_at: at(-9, '08:31'), created_at: at(-9, '08:00') },
      { key: 'digest', category: 'weekly_digest', title: 'Your week in review', body: '5 of 6 planned sessions, protein target hit 6/7 days, trend −0.30 kg/week.',
        explain_why: 'Weekly digest is enabled in Settings → Notifications.', dedupe_key: `weekly-digest:${day(-7)}`, status: 'read',
        delivered_at: at(-7, '08:00'), read_at: at(-7, '09:12'), created_at: at(-7, '08:00') },
    ];
    for (const { key, ...n } of inbox) await ins(c, tally, 'notifications', { id: U(`notification:${String(key)}`), user_id: userId, ...n });

    // ── activity (audit_events, append-only)
    const audit: [string, string, string, string | null, string | null, Date, Record<string, unknown>][] = [
      ['onboarding', 'user', 'account.created', 'user', userId, at(-21, '08:00'), { role: 'owner' }],
      ['consent', 'user', 'consent.granted', 'consent_record', U('consent:privacy'), at(-21, '08:00'), { consent_type: 'privacy_policy' }],
      ['goals', 'user', 'goal.created', 'goal', U('goal:nutrition'), at(-21, '08:05'), { kind: 'nutrition_targets' }],
      ['template', 'user', 'template.activated', 'workout_template', templateId, at(-21, '08:10'), { name: '6-in-14 Upper/Lower/PPL' }],
      ['login', 'user', 'auth.login', null, null, at(0, '06:40'), { method: 'password' }],
      ['meal', 'user', 'meal.created', 'meal_entry', U('meal:-1:1'), at(-1, '12:30'), { slot: 'lunch' }],
      ['workout', 'user', 'workout.completed', 'workout_session', U('session:c2:p3'), at(-3, '18:45'), { title: 'Push' }],
      ['weight', 'agent', 'body.weight_logged', 'body_measurement', U('weight:-5'), at(-5, '06:45'), { via: 'chat' }],
      ['proposal', 'agent', 'goal.proposed', 'goal', proposedGoalId, at(-1, '20:15'), { tool: 'goals_propose_update' }],
      ['cardio', 'mcp_client', 'cardio.logged', 'cardio_activity', U('cardio:-2'), at(-2, '07:40'), { activity_type: 'run' }],
    ];
    for (const [key, actor, action, entityType, entityId, when, meta] of audit) {
      await ins(c, tally, 'audit_events', {
        id: U(`audit:${key}`), user_id: userId, actor_type: actor, actor_ref: actor === 'agent' ? runId : null, action, outcome: 'success',
        entity_type: entityType, entity_id: entityId, agent_run_id: actor === 'agent' && key === 'proposal' ? runId : null,
        tool_invocation_id: key === 'proposal' ? tiId : null, metadata_json: jsonb(meta), created_at: when,
      });
    }

    // Count with the SAME client inside the transaction (a pool of size 1 would otherwise stall on re-entry).
    const counts = await seedCounts(c, userId);
    await c.query('COMMIT');
    log(`seed committed (${mealCount} new meals)`);
    return { userId, anchorDate: D, createdUser, inserted: tally.inserted, counts };
  } catch (err) {
    await c.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    c.release();
  }
}

// ─────────────────────────────────────────── sets

async function insertSeedSet(
  c: PoolClient,
  tally: Tally,
  a: {
    id: string;
    userId: string;
    sessionId: string;
    pe: PlannedExercise;
    blockIndex: number;
    setIndex: number;
    appearances: number;
    bw: string;
    exercise: { id: string; bwf: number | null; mode: string };
    variant: { id: string; bwf: number | null } | null;
    completedAt: Date;
    best: Map<string, { e1rm: number; load: number; volume: number }>;
  },
): Promise<void> {
  const { pe } = a;
  const mode = pe.mode ?? (a.exercise.mode as PlannedExercise['mode']) ?? 'external';
  const fraction = a.variant?.bwf ?? a.exercise.bwf;
  const isDuration = pe.reps === null;
  // Last set of a block drops one rep on later appearances for realism; top sets get the step.
  const reps = isDuration ? null : Math.max(1, pe.reps! - (a.setIndex === pe.sets - 1 && a.appearances === 0 ? 1 : 0));
  let inputLoad: string | null = null;
  let canonical: string | null = null;
  let effective: string | null = null;
  if (pe.loadLb !== null) {
    inputLoad = (pe.loadLb + pe.stepLb * a.appearances).toFixed(2);
    canonical = lbToKg12(inputLoad);
  }
  const bwPart = fraction !== null && mode !== 'external' ? mulScaled(a.bw, fraction.toFixed(3)) : null;
  if (isDuration) effective = null;
  else if (mode === 'external') effective = canonical;
  else if (mode === 'bodyweight_only') effective = bwPart;
  else if (mode === 'weighted_bodyweight') effective = bwPart && canonical ? addScaled(bwPart, canonical) : null;
  else if (mode === 'assisted_bodyweight') effective = bwPart && canonical ? subScaled(bwPart, canonical) : null;

  const effNum = effective === null ? null : Number(effective);
  const e1rm = effNum !== null && reps !== null && reps <= 12 ? round(effNum * (1 + reps / 30), 2) : null;
  const flags: string[] = [];
  if (effNum !== null && reps !== null) {
    const prev = a.best.get(pe.slug);
    const volume = (effNum ?? 0) * (reps ?? 0);
    if (prev) {
      if (e1rm !== null && e1rm > prev.e1rm + 0.005) flags.push('e1rm');
      if (effNum! > prev.load + 0.0005) flags.push('load');
    }
    a.best.set(pe.slug, {
      e1rm: Math.max(prev?.e1rm ?? 0, e1rm ?? 0),
      load: Math.max(prev?.load ?? 0, effNum ?? 0),
      volume: Math.max(prev?.volume ?? 0, volume),
    });
  }
  await ins(c, tally, 'exercise_sets', {
    id: a.id, user_id: a.userId, session_id: a.sessionId, exercise_id: a.exercise.id, variant_id: a.variant?.id ?? null, block_index: a.blockIndex,
    set_index: a.setIndex, set_type: pe.setType === 'top' && a.setIndex === 0 ? 'top' : 'working', load_mode: mode, input_load: inputLoad,
    input_unit: inputLoad === null ? null : 'lb', canonical_load_kg: canonical,
    bodyweight_ref_kg: mode === 'external' ? null : a.bw, bodyweight_fraction: mode === 'external' ? null : fraction,
    effective_load_kg: effective, reps, rir: pe.rir, duration_s: isDuration ? (pe.durationS ?? 30) : null, e1rm_kg: e1rm, pr_flags: flags,
    is_completed: true, completed_at: a.completedAt,
  });
}

// ─────────────────────────────────────────── meal plan

interface SeedMealItem {
  food: string;
  qty: number;
  unit: string;
  method?: 'manual_pick' | 'user_alias' | 'agent_search' | 'repeat' | 'recent' | 'recipe' | 'barcode';
}
interface SeedMeal {
  slot: string;
  time: string;
  title?: string;
  channel?: 'manual' | 'agent' | 'mcp';
  notes?: string;
  items: SeedMealItem[];
}

function mealPlanFor(offset: number, partial: boolean): SeedMeal[] {
  const v = ((offset % 4) + 4) % 4;
  const breakfast: SeedMeal = v % 2 === 0
    ? { slot: 'breakfast', time: '07:30', title: 'Overnight oats', items: [{ food: 'recipe:overnight_oats', qty: 1, unit: 'serving' }, { food: 'coffee_brewed', qty: 1, unit: 'cup' }] }
    : { slot: 'breakfast', time: '07:40', items: [
      { food: 'egg_whole_raw', qty: 3, unit: 'egg' }, { food: 'bread_whole_wheat', qty: 2, unit: 'slice' }, { food: 'butter', qty: 1, unit: 'pat' },
      { food: 'orange', qty: 1, unit: 'medium' }, { food: 'coffee_brewed', qty: 1, unit: 'cup' }] };
  const lunch: SeedMeal = v === 3
    ? { slot: 'lunch', time: '12:30', title: 'Leftover chili', items: [{ food: 'recipe:turkey_chili', qty: 1, unit: 'serving' }, { food: 'cheddar', qty: 1, unit: 'oz' }] }
    : { slot: 'lunch', time: '12:30', title: 'Chicken & rice bowl', channel: offset % 3 === 0 ? 'agent' : 'manual', items: [
      { food: 'chicken_breast_roasted', qty: 150, unit: 'g', method: 'user_alias' }, { food: 'rice_white_long_cooked', qty: 1, unit: 'cup', method: 'user_alias' },
      { food: 'broccoli_cooked', qty: 1, unit: 'cup' }, { food: 'olive_oil', qty: 1, unit: 'tsp' }] };
  const snack: SeedMeal = { slot: 'snack', time: '15:30', items: v % 2 === 0
    ? [{ food: 'greek_yogurt_nonfat', qty: 1, unit: 'container' }, { food: 'blueberries', qty: 0.5, unit: 'cup' }, { food: 'almonds', qty: 1, unit: 'oz' }]
    : [{ food: 'whey_isolate', qty: 1, unit: 'scoop', method: 'user_alias' }, { food: 'banana', qty: 1, unit: 'medium' }, { food: 'peanut_butter', qty: 1, unit: 'tbsp' }] };
  const dinners: SeedMeal[] = [
    { slot: 'dinner', time: '19:00', title: 'Turkey chili', items: [{ food: 'recipe:turkey_chili', qty: 1.5, unit: 'serving' }, { food: 'avocado', qty: 1, unit: 'half' }] },
    { slot: 'dinner', time: '19:15', title: 'Salmon, potato, salad', items: [
      { food: 'salmon_farmed_cooked', qty: 1, unit: 'fillet' }, { food: 'potato_baked', qty: 1, unit: 'medium' }, { food: 'romaine', qty: 2, unit: 'cup' },
      { food: 'olive_oil', qty: 1, unit: 'tbsp' }] },
    { slot: 'dinner', time: '19:00', title: 'Pasta night', notes: offset === -7 ? 'Restaurant ramen the night before the spike' : undefined, items: [
      { food: 'pasta_cooked', qty: 2, unit: 'cup' }, { food: 'beef_ground_90_cooked', qty: 120, unit: 'g' }, { food: 'tomatoes_crushed', qty: 1, unit: 'cup' },
      { food: 'cheddar', qty: 1, unit: 'slice' }] },
    { slot: 'dinner', time: '18:45', title: 'Tofu stir-fry', items: [
      { food: 'tofu_firm', qty: 200, unit: 'g' }, { food: 'rice_jasmine_cooked', qty: 1.5, unit: 'cup' }, { food: 'bell_pepper_red', qty: 1, unit: 'medium' },
      { food: 'broccoli_raw', qty: 1, unit: 'cup' }, { food: 'olive_oil', qty: 1, unit: 'tbsp' }] },
  ];
  const dinner = dinners[v]!;
  const supplements: SeedMeal = { slot: 'other', time: '08:00', title: 'Supplements', items: [
    { food: 'creatine', qty: 1, unit: 'scoop' }, { food: 'multivitamin', qty: 1, unit: 'tablet' }] };
  if (offset === 0) return [breakfast, supplements];
  if (offset === -10) return [breakfast, supplements, lunch, snack];
  if (offset === -5) return [breakfast, supplements, dinner];
  return [breakfast, supplements, lunch, snack, dinner];
}

// ─────────────────────────────────────────── misc

export function normalizeSearch(s: string): string {
  return s
    .normalize('NFKD')
    .replace(/[\u0300-\u036F]/g, '')
    .toLowerCase()
    .replace(/%/g, ' pct ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export const SEED_COUNT_KEYS = [
  'users', 'global_foods', 'user_foods', 'recipe_foods', 'cc0_sources', 'food_nutrients', 'food_portions', 'recipes', 'recipe_ingredients', 'aliases', 'exercises', 'exercise_variants', 'workout_templates', 'workout_template_days', 'completed_sessions', 'exercise_sets', 'pr_sets', 'cardio_activities', 'weigh_ins', 'body_measurements', 'meal_entries', 'meal_entry_items', 'meal_entry_revisions', 'diary_complete', 'diary_partial', 'active_goals', 'proposed_goals', 'agent_runs', 'tool_invocations', 'notifications', 'audit_events', 'preferences', 'consent_records',
] as const;
export type SeedCounts = Record<(typeof SEED_COUNT_KEYS)[number], number>;

export async function seedCounts(db: Queryable, userId: string): Promise<SeedCounts> {
  const { rows } = await db.query<SeedCounts>(
    `SELECT
       (SELECT count(*)::int FROM users WHERE id = $1) AS users,
       (SELECT count(*)::int FROM foods WHERE user_id IS NULL) AS global_foods,
       (SELECT count(*)::int FROM foods WHERE user_id = $1 AND kind = 'user_custom') AS user_foods,
       (SELECT count(*)::int FROM foods WHERE user_id = $1 AND kind = 'recipe') AS recipe_foods,
       (SELECT count(*)::int FROM food_sources WHERE license = 'cc0') AS cc0_sources,
       (SELECT count(*)::int FROM food_nutrients) AS food_nutrients,
       (SELECT count(*)::int FROM food_portions) AS food_portions,
       (SELECT count(*)::int FROM recipes WHERE user_id = $1) AS recipes,
       (SELECT count(*)::int FROM recipe_ingredients WHERE user_id = $1) AS recipe_ingredients,
       (SELECT count(*)::int FROM user_food_aliases WHERE user_id = $1) AS aliases,
       (SELECT count(*)::int FROM exercises WHERE user_id IS NULL) AS exercises,
       (SELECT count(*)::int FROM exercise_variants WHERE user_id IS NULL) AS exercise_variants,
       (SELECT count(*)::int FROM workout_templates WHERE user_id = $1) AS workout_templates,
       (SELECT count(*)::int FROM workout_template_days WHERE user_id = $1) AS workout_template_days,
       (SELECT count(*)::int FROM workout_sessions WHERE user_id = $1 AND status = 'completed') AS completed_sessions,
       (SELECT count(*)::int FROM exercise_sets WHERE user_id = $1) AS exercise_sets,
       (SELECT count(*)::int FROM exercise_sets WHERE user_id = $1 AND cardinality(pr_flags) > 0) AS pr_sets,
       (SELECT count(*)::int FROM cardio_activities WHERE user_id = $1) AS cardio_activities,
       (SELECT count(*)::int FROM body_measurements WHERE user_id = $1 AND metric = 'body_weight') AS weigh_ins,
       (SELECT count(*)::int FROM body_measurements WHERE user_id = $1) AS body_measurements,
       (SELECT count(*)::int FROM meal_entries WHERE user_id = $1) AS meal_entries,
       (SELECT count(*)::int FROM meal_entry_items WHERE user_id = $1) AS meal_entry_items,
       (SELECT count(*)::int FROM meal_entry_revisions WHERE user_id = $1) AS meal_entry_revisions,
       (SELECT count(*)::int FROM diary_days WHERE user_id = $1 AND completeness_status = 'complete') AS diary_complete,
       (SELECT count(*)::int FROM diary_days WHERE user_id = $1 AND completeness_status = 'partial') AS diary_partial,
       (SELECT count(*)::int FROM goals WHERE user_id = $1 AND status = 'active') AS active_goals,
       (SELECT count(*)::int FROM goals WHERE user_id = $1 AND status = 'proposed') AS proposed_goals,
       (SELECT count(*)::int FROM agent_runs WHERE user_id = $1) AS agent_runs,
       (SELECT count(*)::int FROM tool_invocations WHERE user_id = $1) AS tool_invocations,
       (SELECT count(*)::int FROM notifications WHERE user_id = $1) AS notifications,
       (SELECT count(*)::int FROM audit_events WHERE user_id = $1) AS audit_events,
       (SELECT count(*)::int FROM preferences WHERE user_id = $1) AS preferences,
       (SELECT count(*)::int FROM consent_records WHERE user_id = $1) AS consent_records`,
    [userId],
  );
  return rows[0]!;
}

/**
 * The demo seed creates an owner with a PUBLISHED password. Refuse it for production tiers and managed (hosted)
 * databases unless explicitly forced with CADENCE_ALLOW_DEMO_SEED=true (e.g. a dedicated hosted demo instance).
 */
function assertDemoSeedAllowed(pool?: Pool): void {
  if (process.env.CADENCE_ALLOW_DEMO_SEED === 'true') return;
  loadRootEnv();
  const env = (process.env.CADENCE_ENV ?? '').trim().toLowerCase();
  const prodTier = env === 'production' || env === 'prod' || (!env && (process.env.VERCEL_ENV === 'production' || process.env.NODE_ENV === 'production'));
  let host = '';
  const connStr = (pool as { options?: { connectionString?: string } } | undefined)?.options?.connectionString;
  try {
    host = new URL(connStr || resolveDatabaseUrl()).hostname;
  } catch {
    /* createPool reports a missing/invalid URL */
  }
  const managed = /(^|\.)(supabase\.(co|com)|neon\.tech)$/i.test(host);
  if (prodTier || managed) {
    throw new Error(
      `Refusing to run the DEMO seed against ${prodTier ? 'a production environment' : `a managed database (${host})`}: it creates an owner with a published password. ` +
        'Use `npm run db:seed:catalog` for hosted instances, or set CADENCE_ALLOW_DEMO_SEED=true for a dedicated demo database.',
    );
  }
}

async function main(): Promise<void> {
  loadRootEnv();
  if (!process.argv.includes('--catalog-only')) assertDemoSeedAllowed();
  const pool = createPool({ max: 2, applicationName: 'cadence-seed' });
  try {
    if (process.argv.includes('--catalog-only')) {
      const res = await seedCatalog(pool, { log: (m) => console.log(m) });
      const inserted = Object.values(res.inserted).reduce((a, b) => a + b, 0);
      console.log(`catalog-only seed (no users created), rows inserted this run: ${inserted}`);
      console.table(res.counts);
      return;
    }
    const res = await seedDatabase(pool, { log: (m) => console.log(m) });
    const inserted = Object.values(res.inserted).reduce((a, b) => a + b, 0);
    console.log(`demo user ${DEMO_EMAIL} (${res.createdUser ? 'created' : 'already present'}), anchor ${res.anchorDate}, rows inserted this run: ${inserted}`);
    console.table(res.counts);
  } finally {
    await pool.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
}
