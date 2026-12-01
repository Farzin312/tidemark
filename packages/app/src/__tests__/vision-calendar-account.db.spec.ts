/**
 * Live-PostgreSQL tests for photo analysis (vision), the month calendar, AI-egress consents (remote_stt /
 * remote_vision), recent foods, account self-service (password / username / email), measurement deletion, backdated
 * workouts, the activity date filter and onboarding/profile + model-default settings.
 *
 *   npx vitest run packages/app/src/__tests__/vision-calendar-account.db.spec.ts
 */
import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ChatProvider, ChatRequest, ChatResult, ResolvedConnection } from '@cadence/agent';
import { hashPassword } from '@cadence/crypto';
import { createPool, identityRepo, resolveDatabaseUrl, runMigrations, seedDatabase, type Pool } from '@cadence/db';
import { AppError, CadenceApi, createAppContainer, sniffImageMime, validateImage, type AppContainer } from '../index';
import { hasGrantedConsent } from '../services/consents';

const NOW = new Date('2026-11-30T17:00:00.000Z');
const TODAY = '2026-11-30';

const baseUrl = resolveDatabaseUrl();
const testDbName = `cadence_vision_test_${process.pid}`;
const testUrl = (() => {
  const u = new URL(baseUrl);
  u.pathname = `/${testDbName}`;
  return u.toString();
})();

let admin: pg.Client;
let pool: Pool;
let container: AppContainer;
let api: CadenceApi;
let demoUserId: string;

/** Fake multimodal provider: records requests and answers with `reply`. */
const calls: { conn: ResolvedConnection; req: ChatRequest }[] = [];
let reply = '';
const fakeVision = (connection: ResolvedConnection): ChatProvider => ({
  kind: connection.kind,
  connection,
  async complete(req: ChatRequest): Promise<ChatResult> {
    calls.push({ conn: connection, req });
    return { message: { content: reply, toolCalls: [] }, finishReason: 'stop', usage: { inputTokens: 900, outputTokens: 120 }, model: connection.model };
  },
  async listModels() {
    return [];
  },
});

/** `fn` may throw synchronously (input parsing) or reject. */
async function expectAppError(fn: () => unknown, code: string, status: number): Promise<AppError> {
  try {
    await fn();
  } catch (err) {
    expect(err).toBeInstanceOf(AppError);
    const e = err as AppError;
    expect({ code: e.code, status: e.status }).toEqual({ code, status });
    return e;
  }
  throw new Error(`expected ${code}`);
}

async function newUser(opts: { password?: string; username?: string; email?: string; timezone?: string } = {}): Promise<string> {
  const hex = randomBytes(4).toString('hex');
  const passwordHash = opts.password ? await hashPassword(opts.password) : null;
  return container.db.withSystemTransaction(async (tx) =>
    (
      await identityRepo.createUser(tx, {
        email: opts.email ?? `t-${hex}@example.com`,
        username: opts.username ?? `t_${hex}`,
        passwordHash,
        role: 'member',
        timezone: opts.timezone ?? 'America/New_York',
      })
    ).id,
  );
}

async function insertConn(uid: string, c: { purpose: string; local: boolean; isDefault?: boolean; overrides?: Record<string, unknown>; probed?: Record<string, unknown> }): Promise<string> {
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO model_connections (user_id, display_name, purpose, provider_kind, provider_label, base_url, model_id, data_egress, is_default,
                                    capabilities_json, capabilities_overrides_json, timeout_ms, max_retries)
     VALUES ($1, $2, $3, 'openai_compatible', $4, $5, $6, $7, $8, $9::jsonb, $10::jsonb, 60000, 0) RETURNING id`,
    [
      uid,
      `${c.purpose} ${c.local ? 'local' : 'remote'}`,
      c.purpose,
      c.local ? 'ollama' : 'openai',
      c.local ? 'http://127.0.0.1:11434/v1' : 'https://8.8.8.8/v1',
      c.local ? 'llava-test' : 'gpt-vision-test',
      c.local ? 'local_network' : 'remote_third_party',
      c.isDefault ?? true,
      JSON.stringify(c.probed ?? {}),
      JSON.stringify(c.overrides ?? {}),
    ],
  );
  return rows[0]!.id;
}

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAFklEQVR42mO4IyJCEmIY1TCqYfhqAAACcQQQFd0BdQAAAABJRU5ErkJggg==', 'base64');
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), randomBytes(64)]);
const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.from([0x20, 0, 0, 0]), Buffer.from('WEBPVP8 '), randomBytes(32)]);
const blob = (bytes: Uint8Array, type: string) => new Blob([new Uint8Array(bytes)], { type });

beforeAll(async () => {
  admin = new pg.Client({ connectionString: baseUrl });
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS ${testDbName} WITH (FORCE)`);
  await admin.query(`CREATE DATABASE ${testDbName}`);
  pool = createPool({ connectionString: testUrl, max: 6, applicationName: 'cadence-vision-test' });
  await runMigrations(pool);
  demoUserId = (await seedDatabase(pool, { today: TODAY })).userId;
  container = createAppContainer({
    pool,
    now: () => NOW,
    config: {
      appEnv: 'development',
      databaseUrl: testUrl,
      publicUrl: 'http://localhost:3000',
      nodeEnv: 'test',
      mode: 'single_user',
      sessionSecret: randomBytes(32).toString('base64'),
      masterKeyB64: randomBytes(32).toString('base64'),
      demoLoginEnabled: true,
      offEnabled: false,
      allowPrivateModelHosts: true,
    },
  });
  api = new CadenceApi(container, { visionProvider: fakeVision });
}, 180_000);

afterAll(async () => {
  await container?.close();
  await pool?.end();
  if (admin) {
    await admin.query(`DROP DATABASE IF EXISTS ${testDbName} WITH (FORCE)`);
    await admin.end();
  }
}, 60_000);

async function foodId(name: string): Promise<string> {
  const { rows } = await pool.query<{ id: string }>(`SELECT id FROM foods WHERE name = $1 AND user_id IS NULL LIMIT 1`, [name]);
  if (!rows[0]) throw new Error(`seed food missing: ${name}`);
  return rows[0].id;
}
const CHICKEN = 'Chicken, broiler, breast, meat only, roasted';
const RICE = 'Rice, white, long-grain, regular, enriched, cooked';

// ─────────────────────────────────────────── vision

describe('vision: image validation', () => {
  it('sniffs JPEG / PNG / WebP magic bytes and rejects everything else', () => {
    expect(sniffImageMime(JPEG)).toBe('image/jpeg');
    expect(sniffImageMime(PNG)).toBe('image/png');
    expect(sniffImageMime(WEBP)).toBe('image/webp');
    expect(sniffImageMime(Buffer.from('GIF89a........'))).toBeNull();
    expect(validateImage(PNG, '')).toBe('image/png');
    expect(validateImage(JPEG, 'image/jpg')).toBe('image/jpeg');
  });

  it('400 on bad magic bytes, a declared/actual type mismatch, empty files and files over 5 MB', async () => {
    const uid = await newUser();
    await expectAppError(() => api.analyzeVision(uid, blob(Buffer.from('%PDF-1.7 not an image'), 'image/jpeg')), 'VALIDATION_FAILED', 400);
    const mismatch = await expectAppError(() => api.analyzeVision(uid, blob(PNG, 'image/jpeg')), 'VALIDATION_FAILED', 400);
    expect(mismatch.message).toMatch(/does not match/);
    await expectAppError(() => api.analyzeVision(uid, blob(new Uint8Array(0), 'image/png')), 'VALIDATION_FAILED', 400);
    const big = Buffer.concat([JPEG, Buffer.alloc(5 * 1024 * 1024)]);
    const tooBig = await expectAppError(() => api.analyzeVision(uid, blob(big, 'image/jpeg')), 'VALIDATION_FAILED', 400);
    expect(tooBig.field).toBe('image');
    await expectAppError(() => api.analyzeVision(uid, blob(PNG, 'image/png'), { kind: 'selfie' }), 'VALIDATION_FAILED', 400);
    expect(calls).toHaveLength(0);
  });
});

describe('vision: model selection and consent gate', () => {
  it('422 NO_VISION_MODEL without a vision connection or a vision-capable chat model', async () => {
    const uid = await newUser();
    const none = await expectAppError(() => api.analyzeVision(uid, blob(PNG, 'image/png')), 'NO_VISION_MODEL', 422);
    expect(none.message).toBe('Configure a vision-capable model in Settings -> Models to analyze photos.');
    // A chat model whose probe said vision:false is not used.
    await insertConn(uid, { purpose: 'chat', local: true, probed: { tools: true, vision: false } });
    await expectAppError(() => api.analyzeVision(uid, blob(PNG, 'image/png')), 'NO_VISION_MODEL', 422);
    expect(calls).toHaveLength(0);
  });

  it('falls back to the default chat model when its manual override marks it vision-capable (PATCH /models/:id)', async () => {
    const uid = await newUser();
    const chat = await insertConn(uid, { purpose: 'chat', local: true, probed: { tools: true, vision: false } });
    const patched = await api.updateModel(uid, chat, { capabilities_overrides: { vision: true } });
    expect(patched.capabilities).toMatchObject({ vision: true, tools: true, source: 'manual_override' });
    reply = JSON.stringify({ kind: 'scale', summary: 'Scale reads 81.4 kg.', confidence: 'high', caveats: [], scale: { weight: 81.4, unit: 'kg', confidence: 'high' } });
    const res = await api.analyzeVision(uid, blob(JPEG, 'image/jpeg'), { kind: 'scale' });
    expect(res).toMatchObject({ kind: 'scale', scale: { weight: 81.4, unit: 'kg' }, model_id: 'llava-test' });
    expect(calls.at(-1)!.conn.id).toBe(chat);
    // Clearing the override (null) restores the probed value.
    const cleared = await api.updateModel(uid, chat, { capabilities_overrides: { vision: null } });
    expect(cleared.capabilities.vision).toBe(false);
    await expectAppError(() => api.analyzeVision(uid, blob(PNG, 'image/png')), 'NO_VISION_MODEL', 422);
  });

  it('403 CONSENT_REQUIRED for a remote vision model until remote_vision is granted; connection-scoped revoke wins', async () => {
    const uid = await newUser();
    const remote = await insertConn(uid, { purpose: 'vision', local: false });
    const before = calls.length;
    const denied = await expectAppError(() => api.analyzeVision(uid, blob(PNG, 'image/png')), 'CONSENT_REQUIRED', 403);
    expect(denied.details).toEqual({ consent_type: 'remote_vision', connection_id: remote });
    // remote_stt consent does not cover photos.
    await api.updateConsent(uid, { consent_type: 'remote_stt', decision: 'granted' });
    await expectAppError(() => api.analyzeVision(uid, blob(PNG, 'image/png')), 'CONSENT_REQUIRED', 403);
    expect(calls.length).toBe(before);

    await api.updateConsent(uid, { consent_type: 'remote_vision', decision: 'granted' });
    reply = JSON.stringify({ kind: 'label', summary: 'Granola label', confidence: 'medium', caveats: ['Glare over sodium row'], label: { name: 'Granola', serving_size: '1/2 cup (45 g)', serving_grams: 45, kcal: 200, protein_g: 5, carbs_g: 30, fat_g: 7 } });
    const ok = await api.analyzeVision(uid, blob(WEBP, 'image/webp'), { kind: 'label' });
    expect(ok.label).toMatchObject({ kcal: 200, serving_grams: 45 });
    expect(calls.at(-1)!.req.messages[1]).toMatchObject({ role: 'user', images: [{ mimeType: 'image/webp' }] });

    await api.updateConsent(uid, { consent_type: 'remote_vision', decision: 'revoked', subject_type: 'model_connection', subject_id: remote });
    await expectAppError(() => api.analyzeVision(uid, blob(PNG, 'image/png')), 'CONSENT_REQUIRED', 403);
  });

  it('local vision models need no consent; the mocked multimodal reply is normalised and validated', async () => {
    const uid = await newUser();
    const local = await insertConn(uid, { purpose: 'vision', local: true });
    reply = [
      'Here is the analysis:',
      '```json',
      JSON.stringify({
        kind: 'meal',
        summary: 'Grilled chicken with rice and broccoli.',
        confidence: 'medium',
        caveats: ['Cooking oil is not visible', 'Rice depth is hard to judge'],
        items: [
          { name: 'Grilled chicken breast', quantity: 1, unit: 'piece', estimated_grams: '150', kcal: 248, protein_g: 46.5, carbs_g: 0, fat_g: 5.4, kcal_range: [300, 210], confidence: 'high', brand: 'ignored' },
          { name: 'White rice', quantity: 1, unit: 'cup', estimated_grams: 180, kcal: 234, protein_g: 4.3, carbs_g: 50.8, fat_g: 0.5, confidence: 'unsure' },
        ],
        extra: 'dropped',
      }),
      '```',
    ].join('\n');
    const res = await api.analyzeVision(uid, blob(PNG, 'image/png'), { kind: 'auto', note: 'about one cup of rice' });
    expect(res.kind).toBe('meal');
    expect(res.items).toHaveLength(2);
    expect(res.items![0]).toEqual({
      name: 'Grilled chicken breast', quantity: 1, unit: 'piece', estimated_grams: 150, kcal: 248, protein_g: 46.5, carbs_g: 0, fat_g: 5.4, kcal_range: [210, 300], confidence: 'high',
    });
    expect(res.items![1]!.confidence).toBe('low');
    expect(res.caveats).toHaveLength(2);
    expect(res).not.toHaveProperty('extra');
    const sent = calls.at(-1)!;
    expect(sent.conn.id).toBe(local);
    expect(sent.req.messages[0]!.content).toMatch(/kcal_range/);
    expect(sent.req.messages[1]).toMatchObject({ role: 'user', images: [{ mimeType: 'image/png', base64: PNG.toString('base64') }] });
    expect(sent.req.messages[1]!.content).toContain('about one cup of rice');
    // Audit carries metadata only — never image bytes.
    const { rows } = await pool.query<{ metadata_json: Record<string, unknown> }>(`SELECT metadata_json FROM audit_events WHERE user_id = $1 AND action = 'vision.analyze'`, [uid]);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.metadata_json).toMatchObject({ kind: 'meal', mime: 'image/png', data_egress: 'local_network', bytes: PNG.length });
    expect(JSON.stringify(rows[0]!.metadata_json)).not.toContain(PNG.toString('base64').slice(0, 24));

    reply = 'Sorry, I cannot help with that.';
    await expectAppError(() => api.analyzeVision(uid, blob(PNG, 'image/png')), 'VISION_UNREADABLE', 502);
  });
});

// ─────────────────────────────────────────── consents + remote STT

describe('consents', () => {
  it('lists every user-managed type (none by default) and records global + connection-scoped decisions with audit', async () => {
    const uid = await newUser();
    const initial = await api.consents(uid);
    expect(initial.map((c) => [c.consent_type, c.decision])).toEqual([
      ['external_ai_transmission', 'none'],
      ['remote_stt', 'none'],
      ['remote_vision', 'none'],
      ['tts', 'none'],
    ]);
    const conn = await insertConn(uid, { purpose: 'vision', local: false });
    await api.updateConsent(uid, { consent_type: 'remote_vision', decision: 'granted' });
    const after = await api.updateConsent(uid, { consent_type: 'remote_vision', decision: 'revoked', subject_type: 'model_connection', subject_id: conn });
    expect(after.find((c) => c.consent_type === 'remote_vision' && c.subject_type === 'none')).toMatchObject({ decision: 'granted' });
    expect(after.find((c) => c.subject_id === conn)).toMatchObject({ consent_type: 'remote_vision', decision: 'revoked', subject_type: 'model_connection' });
    const audits = await pool.query<{ n: number }>(`SELECT count(*)::int AS n FROM audit_events WHERE user_id = $1 AND action = 'consent.update'`, [uid]);
    expect(audits.rows[0]!.n).toBe(2);

    await expectAppError(() => api.updateConsent(uid, { consent_type: 'privacy_policy', decision: 'granted' }), 'VALIDATION_FAILED', 400);
    await expectAppError(() => api.updateConsent(uid, { consent_type: 'remote_stt', decision: 'granted', subject_type: 'model_connection' }), 'VALIDATION_FAILED', 400);
    // Another user's connection id is a 404.
    const other = await newUser();
    await expectAppError(() => api.updateConsent(other, { consent_type: 'remote_stt', decision: 'granted', subject_type: 'model_connection', subject_id: conn }), 'NOT_FOUND', 404);
  });

  it('hasGrantedConsent: connection-scoped decision wins, else global; remote STT is refused with CONSENT_REQUIRED', async () => {
    const uid = await newUser();
    const stt = await insertConn(uid, { purpose: 'stt', local: false });
    const audio = new Blob([randomBytes(256)], { type: 'audio/webm' });
    const denied = await expectAppError(() => api.transcribe(uid, audio, 'voice.webm'), 'CONSENT_REQUIRED', 403);
    expect(denied.details).toEqual({ consent_type: 'remote_stt', connection_id: stt });
    const check = (type: 'remote_stt' | 'remote_vision', id?: string) => container.db.withUserTransaction(uid, (tx) => hasGrantedConsent(tx, type, id));

    expect(await check('remote_stt', stt)).toBe(false);
    await api.updateConsent(uid, { consent_type: 'remote_stt', decision: 'granted', subject_type: 'model_connection', subject_id: stt });
    expect(await check('remote_stt', stt)).toBe(true); // connection-scoped grant
    expect(await check('remote_stt')).toBe(false); // no global grant
    expect(await check('remote_vision', stt)).toBe(false); // types are independent
    await api.updateConsent(uid, { consent_type: 'remote_stt', decision: 'granted' });
    await api.updateConsent(uid, { consent_type: 'remote_stt', decision: 'revoked', subject_type: 'model_connection', subject_id: stt });
    expect(await check('remote_stt', stt)).toBe(false); // scoped revoke beats global grant
    expect(await check('remote_stt', randomUuid())).toBe(true); // other connections follow the global grant
  });
});

function randomUuid(): string {
  const h = randomBytes(16).toString('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

// ─────────────────────────────────────────── calendar, backdated workouts, measurements, activity

describe('calendar', () => {
  it('aggregates meals (kcal), workouts, cardio and weigh-ins per local day of the month', async () => {
    const uid = await newUser();
    const chicken = await foodId(CHICKEN);
    await api.createMeal(uid, { logged_date: TODAY, meal_slot: 'lunch', items: [{ food_id: chicken, quantity: 200, unit: 'g' }] });
    await api.createMeal(uid, { logged_date: TODAY, meal_slot: 'dinner', items: [{ food_id: chicken, quantity: 100, unit: 'g' }] });
    await api.createMeal(uid, { logged_date: '2026-11-03', meal_slot: 'lunch', items: [{ food_id: chicken, quantity: 100, unit: 'g' }] });
    await api.createMeal(uid, { logged_date: '2026-10-31', meal_slot: 'lunch', items: [{ food_id: chicken, quantity: 100, unit: 'g' }] });
    // Backdated workout: started_at decides the local day.
    const started = await api.startWorkout(uid, { title: 'Backfilled push', started_at: '2026-11-28T15:00:00Z' });
    expect(started.session.local_date).toBe('2026-11-28');
    expect(started.session.started_at).toBe('2026-11-28T15:00:00.000Z');
    await api.finishWorkout(uid, started.session.id, { action: 'finish', ended_at: '2026-11-28T16:00:00Z' });
    await api.logCardio(uid, { activity_type: 'run', duration_s: 1800, started_at: '2026-11-03T12:00:00Z' });
    const m = await api.logMeasurement(uid, { metric: 'body_weight', value: 80.2, unit: 'kg', local_date: '2026-11-28' });

    const cal = await api.calendar(uid, { month: '2026-11' });
    expect(cal.month).toBe('2026-11');
    expect(cal.today).toBe(TODAY);
    expect(cal.days.map((d) => d.date)).toEqual(['2026-11-03', '2026-11-28', TODAY]);
    const today = cal.days.find((d) => d.date === TODAY)!;
    expect(today).toMatchObject({ meals: 2, workouts: 0, cardio: 0, weighed_in: false });
    expect(today.kcal).toBeGreaterThan(400); // 300 g roast chicken breast ≈ 495 kcal
    expect(cal.days.find((d) => d.date === '2026-11-03')).toMatchObject({ meals: 1, cardio: 1, workouts: 0 });
    expect(cal.days.find((d) => d.date === '2026-11-28')).toMatchObject({ meals: 0, kcal: 0, workouts: 1, weighed_in: true });

    // Deleting the measurement (DELETE /body/measurements/:id) removes the weigh-in flag; foreign ids are 404.
    const other = await newUser();
    await expectAppError(() => api.voidMeasurement(other, m.measurement_id, {}), 'NOT_FOUND', 404);
    expect(await api.voidMeasurement(uid, m.measurement_id, {})).toEqual({ measurement_id: m.measurement_id, status: 'deleted' });
    await expectAppError(() => api.voidMeasurement(uid, m.measurement_id, {}), 'NOT_FOUND', 404);
    const after = await api.calendar(uid, { month: '2026-11' });
    expect(after.days.find((d) => d.date === '2026-11-28')).toMatchObject({ weighed_in: false, workouts: 1 });

    expect((await api.calendar(uid, {})).month).toBe('2026-11');
    expect((await api.calendar(uid, { month: '2026-10' })).days.map((d) => d.date)).toEqual(['2026-10-31']);
    await expectAppError(() => api.calendar(uid, { month: '2026-13' }), 'VALIDATION_FAILED', 400);
    await expectAppError(() => api.calendar(uid, { month: 'Nov' }), 'VALIDATION_FAILED', 400);
  });

  it('respects the day boundary for "today" and for late-night meals', async () => {
    const uid = await newUser({ timezone: 'UTC' });
    await api.updateProfile(uid, { day_boundary_minutes: 180 });
    // 01:30 UTC on Dec 1 with a 3 h boundary still belongs to Nov 30.
    const late = new Date('2026-12-01T01:30:00.000Z');
    const lateContainer = createAppContainer({ pool, now: () => late, config: { ...container.config } });
    try {
      const lateApi = new CadenceApi(lateContainer);
      const meal = await lateApi.createMeal(uid, { logged_at: late.toISOString(), meal_slot: 'snack', items: [{ food_id: await foodId(RICE), quantity: 100, unit: 'g' }] });
      expect(meal.entry.logged_date).toBe('2026-11-30');
      const cal = await lateApi.calendar(uid, {});
      expect(cal).toMatchObject({ month: '2026-11', today: '2026-11-30' });
      expect(cal.days.map((d) => d.date)).toEqual(['2026-11-30']);
      expect((await lateApi.calendar(uid, { month: '2026-12' })).days).toEqual([]);
    } finally {
      await lateContainer.close();
    }
  });
});

describe('activity date filter', () => {
  it('returns only events whose local day (timezone + boundary) matches ?date=', async () => {
    const uid = await newUser();
    await api.logMeasurement(uid, { metric: 'body_weight', value: 70, unit: 'kg' });
    await pool.query(
      `INSERT INTO audit_events (user_id, actor_type, action, created_at) VALUES ($1, 'user', 'settings.update', '2026-11-29T15:00:00Z'), ($1, 'user', 'settings.update', '2026-11-30T03:00:00Z')`,
      [uid],
    );
    const today = await api.activity(uid, { date: TODAY });
    expect(today.map((a) => a.action)).toEqual(['body_measurement.log']);
    // 03:00 UTC on Nov 30 is Nov 29 22:00 in New York.
    const yesterday = await api.activity(uid, { date: '2026-11-29' });
    expect(yesterday).toHaveLength(2);
    expect((await api.activity(uid, {})).length).toBe(3);
    await expectAppError(() => api.activity(uid, { date: '30/11/2026' }), 'VALIDATION_FAILED', 400);
  });
});

// ─────────────────────────────────────────── recent foods

describe('recent foods', () => {
  it('returns the caller’s recently logged foods, deduplicated and most recent first, in search-hit shape', async () => {
    const uid = await newUser();
    const chicken = await foodId(CHICKEN);
    const rice = await foodId(RICE);
    await api.createMeal(uid, { logged_at: '2026-11-29T12:00:00Z', items: [{ food_id: chicken, quantity: 100, unit: 'g' }] });
    await api.createMeal(uid, { logged_at: '2026-11-30T12:00:00Z', items: [{ food_id: rice, quantity: 150, unit: 'g' }, { food_id: chicken, quantity: 120, unit: 'g' }] });
    await api.createMeal(uid, { logged_at: '2026-11-28T12:00:00Z', items: [{ food_id: rice, quantity: 150, unit: 'g' }] });
    const res = await api.recentFoods(uid, {});
    expect(res.results.map((r) => r.food_id).sort()).toEqual([chicken, rice].sort());
    expect(res.results).toHaveLength(2);
    expect(res.results[0]!.match.method).toBe('recent');
    expect(res.results[0]!.per_100g.energy_kcal).not.toBeUndefined();
    expect((await api.recentFoods(uid, { limit: '1' })).results).toHaveLength(1);
    expect((await api.recentFoods(await newUser(), {})).results).toEqual([]);
    await expectAppError(() => api.recentFoods(uid, { limit: '500' }), 'VALIDATION_FAILED', 400);
  });
});

// ─────────────────────────────────────────── account self-service

describe('account self-service', () => {
  it('changes the password: verifies the current one, audits, signs out other sessions and re-issues this one', async () => {
    const hex = randomBytes(3).toString('hex');
    const uid = await newUser({ username: `pw_${hex}`, password: 'Original-Password-2026' });
    const oldSession = await container.auth.loginWithPassword(`pw_${hex}`, 'Original-Password-2026');
    await expectAppError(() => api.changePassword(uid, { current_password: 'Wrong-Password-2026', new_password: 'Brand-New-Password-2026' }), 'INVALID_CURRENT_PASSWORD', 403);
    await expectAppError(() => api.changePassword(uid, { new_password: 'Brand-New-Password-2026' }), 'INVALID_CURRENT_PASSWORD', 403);
    await expectAppError(() => api.changePassword(uid, { current_password: 'Original-Password-2026', new_password: 'short' }), 'VALIDATION_FAILED', 400);
    const denied = await pool.query<{ n: number }>(`SELECT count(*)::int AS n FROM audit_events WHERE user_id = $1 AND action = 'auth.password_change' AND outcome = 'denied'`, [uid]);
    expect(denied.rows[0]!.n).toBe(2);

    const issue = await api.changePassword(uid, { current_password: 'Original-Password-2026', new_password: 'Brand-New-Password-2026' });
    expect(issue.user.id).toBe(uid);
    expect(await container.auth.getCurrentUser(oldSession.token)).toBeNull();
    expect((await container.auth.getCurrentUser(issue.token))?.user.id).toBe(uid);
    await expectAppError(() => container.auth.loginWithPassword(`pw_${hex}`, 'Original-Password-2026'), 'UNAUTHENTICATED', 401);
    expect((await container.auth.loginWithPassword(`pw_${hex}`, 'Brand-New-Password-2026')).user.id).toBe(uid);
    const ok = await pool.query<{ n: number }>(`SELECT count(*)::int AS n FROM audit_events WHERE user_id = $1 AND action = 'auth.password_change' AND outcome = 'success'`, [uid]);
    expect(ok.rows[0]!.n).toBe(1);
  });

  it('password-less accounts (e.g. Google) can set a first password without a current one', async () => {
    const uid = await newUser();
    const issue = await api.changePassword(uid, { new_password: 'First-Password-2026!' });
    expect(issue.user.id).toBe(uid);
    const { rows } = await pool.query<{ ok: boolean }>(`SELECT password_hash LIKE '$argon2id$%' AS ok FROM users WHERE id = $1`, [uid]);
    expect(rows[0]!.ok).toBe(true);
  });

  it('updates username freely and email only with the current password; normalises and maps conflicts to 409', async () => {
    const hex = randomBytes(3).toString('hex');
    const uid = await newUser({ username: `acct_${hex}`, email: `acct-${hex}@example.com`, password: 'Account-Password-2026' });
    const taken = await newUser({ username: `taken_${hex}`, email: `taken-${hex}@example.com` });
    expect(taken).not.toBe(uid);

    const renamed = await api.updateAccount(uid, { username: `  Renamed_${hex} ` });
    expect(renamed).toMatchObject({ user_id: uid, username: `renamed_${hex}` });
    await expectAppError(() => api.updateAccount(uid, { username: `TAKEN_${hex}` }), 'USERNAME_TAKEN', 409);
    await expectAppError(() => api.updateAccount(uid, { username: 'x' }), 'VALIDATION_FAILED', 400);

    await expectAppError(() => api.updateAccount(uid, { email: `new-${hex}@example.com` }), 'INVALID_CURRENT_PASSWORD', 403);
    await expectAppError(() => api.updateAccount(uid, { email: `new-${hex}@example.com`, current_password: 'nope-nope-nope' }), 'INVALID_CURRENT_PASSWORD', 403);
    await expectAppError(() => api.updateAccount(uid, { email: `TAKEN-${hex}@example.com`, current_password: 'Account-Password-2026' }), 'CONFLICT', 409);
    const moved = await api.updateAccount(uid, { email: `  New-${hex}@Example.COM `, current_password: 'Account-Password-2026' });
    expect(moved.email).toBe(`new-${hex}@example.com`);
    expect((await container.auth.loginWithPassword(`new-${hex}@example.com`, 'Account-Password-2026')).user.id).toBe(uid);
    await expectAppError(() => api.updateAccount(uid, {}), 'VALIDATION_FAILED', 400);

    const { rows } = await pool.query<{ outcome: string; fields: string[] }>(
      `SELECT outcome, ARRAY(SELECT jsonb_array_elements_text(metadata_json->'fields')) AS fields FROM audit_events WHERE user_id = $1 AND action = 'auth.account_update' ORDER BY created_at, id`,
      [uid],
    );
    expect(rows.map((r) => [r.outcome, r.fields.join(',')])).toEqual([
      ['success', 'username'],
      ['denied', 'email'],
      ['denied', 'email'],
      ['success', 'email'],
    ]);
  });
});

// ─────────────────────────────────────────── settings: onboarding + model defaults

describe('settings: onboarding and model defaults', () => {
  it('PATCH /settings/profile sets onboarding_completed_at; settings expose model defaults incl. vision', async () => {
    const uid = await newUser();
    expect((await api.settings(uid)).profile.onboarding_completed_at).toBeNull();
    const s = await api.updateProfile(uid, { onboarding_completed_at: '2026-11-30T16:00:00Z' });
    expect(s.profile.onboarding_completed_at).toBe('2026-11-30T16:00:00.000Z');
    expect((await api.updateProfile(uid, { onboarding_completed_at: null })).profile.onboarding_completed_at).toBeNull();
    await expectAppError(() => api.updateProfile(uid, { onboarding_completed_at: 'yesterday' }), 'VALIDATION_FAILED', 400);

    const v1 = await insertConn(uid, { purpose: 'vision', local: true, isDefault: true });
    const v2 = await insertConn(uid, { purpose: 'vision', local: true, isDefault: false });
    const chat = await insertConn(uid, { purpose: 'chat', local: true });
    expect((await api.settings(uid)).model_defaults).toEqual({
      default_chat_connection_id: chat,
      default_stt_connection_id: null,
      default_tts_connection_id: null,
      default_vision_connection_id: v1,
    });
    const switched = await api.updateSettings(uid, { model_defaults: { vision: v2 } });
    expect(switched.model_defaults?.default_vision_connection_id).toBe(v2);
    await expectAppError(() => api.updateSettings(uid, { model_defaults: { vision: chat } }), 'VALIDATION_FAILED', 422);
    await expectAppError(() => api.updateSettings(uid, { model_defaults: { vision: randomUuid() } }), 'NOT_FOUND', 404);
    expect(demoUserId).toBeTruthy();
  });
});
