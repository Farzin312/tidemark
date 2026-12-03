/**
 * Track 1.5A — linked household profiles (one owner session, per-profile RLS isolation) and opt-in BYOM voice calls.
 * Runs against a throwaway database with Postgres RLS ENFORCED (`cadence_app`), multi-user mode.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { encryptSecret } from '@cadence/crypto';
import { createPool, resolveDatabaseUrl, runMigrations, type Pool } from '@cadence/db';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CadenceApi, createAppContainer, type AppContainer } from '../index';
import { speechText } from '../api';
import type { ResolvedSession } from '../auth';
import { defaultChatConnectionId, resolveConnection } from '../services/models';

const now = new Date('2026-12-02T17:00:00.000Z');
const database = `cadence_household_voice_test_${process.pid}`;
let control: pg.Client;
let pool: Pool;
let app: AppContainer;
let api: CadenceApi;

const PROVIDER_KEY = `sk-household-${randomUUID()}`;
const SPEECH = Buffer.from('ID3-fake-mp3-bytes');
let provider: Server;
let providerUrl: string;
let speechRequests = 0;

beforeAll(async () => {
  const base = resolveDatabaseUrl();
  control = new pg.Client({ connectionString: base });
  await control.connect();
  await control.query(`CREATE DATABASE ${database}`);
  const testUrl = new URL(base);
  testUrl.pathname = database;
  pool = createPool({ connectionString: testUrl.toString(), max: 6 });
  await runMigrations(pool);
  app = createAppContainer({
    pool, now: () => now, enforceRls: true,
    config: {
      appEnv: 'development', nodeEnv: 'test', mode: 'multi_user', databaseUrl: testUrl.toString(),
      publicUrl: 'http://localhost:3000', masterKeyB64: randomBytes(32).toString('base64'),
      sessionSecret: randomBytes(32).toString('base64'), allowPrivateModelHosts: true, offEnabled: false,
    },
  });
  api = new CadenceApi(app);
  provider = createServer((req, res) => {
    if (req.headers.authorization !== `Bearer ${PROVIDER_KEY}`) {
      res.writeHead(401).end();
      return;
    }
    if (req.method === 'POST' && req.url?.endsWith('/audio/speech')) {
      speechRequests += 1;
      res.writeHead(200, { 'content-type': 'audio/mpeg' }).end(SPEECH);
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ data: [{ id: 'fixture' }] }));
  });
  await new Promise<void>((resolve) => provider.listen(0, '127.0.0.1', resolve));
  providerUrl = `http://127.0.0.1:${(provider.address() as AddressInfo).port}/v1`;
}, 30_000);

afterAll(async () => {
  await new Promise<void>((resolve) => (provider ? provider.close(() => resolve()) : resolve()));
  await app?.close();
  await pool?.end();
  if (control) {
    await control.query(`DROP DATABASE IF EXISTS ${database}`);
    await control.end();
  }
});

async function account(role: 'owner' | 'admin' | 'member', name: string): Promise<string> {
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO users (email, role, password_hash) VALUES ($1, $2, '$argon2id$v=19$m=19456,t=2,p=1$fixture$fixture') RETURNING id`,
    [`${randomUUID()}@example.test`, role],
  );
  const id = rows[0]!.id;
  await pool.query(`INSERT INTO profiles (user_id, display_name, timezone, unit_system) VALUES ($1, $2, 'America/New_York', 'imperial')`, [id, name]);
  return id;
}

async function resolve(token: string): Promise<ResolvedSession> {
  const s = await app.auth.getCurrentUser(token);
  if (!s) throw new Error('session did not resolve');
  return s;
}

const hs = (s: ResolvedSession) => ({ userId: s.user.id, householdOwnerId: s.householdOwnerId ?? null, householdOwnerEpoch: s.householdOwnerEpoch ?? null });

async function expectCode(p: Promise<unknown>, status: number, code?: string): Promise<void> {
  await expect(p).rejects.toMatchObject({ status, ...(code ? { code } : {}) });
}

let ownerId: string;
let memberId: string;
let maraId: string;

describe('linked household profiles', () => {
  it('lets the owner create Mara and switch Farzin → Mara → Farzin with isolated per-profile data', async () => {
    expect(app.db.enforcesRls).toBe(true);
    ownerId = await account('owner', 'Farzin');
    const ownerLogin = await app.auth.issueSessionForVerifiedUser(ownerId);
    const owner = await resolve(ownerLogin.token);
    expect(owner).toMatchObject({ householdOwnerId: ownerId, householdOwnerEpoch: 0 });

    const mara = await api.createHouseholdProfile(hs(owner), { display_name: 'Mara', sex: 'female' });
    maraId = mara.id;
    expect(mara).toMatchObject({ display_name: 'Mara', sex: 'female', mascot_gender: 'girl', role: 'member', is_owner: false, has_password: false });
    expect(maraId).not.toBe(ownerId);
    const { rows: [maraRow] } = await pool.query<{ email: string | null; password_hash: string | null; status: string }>('SELECT email, password_hash, status FROM users WHERE id = $1', [maraId]);
    expect(maraRow).toMatchObject({ email: null, password_hash: null, status: 'active' });
    const { rows: [maraProfile] } = await pool.query('SELECT timezone, unit_system, load_unit FROM profiles WHERE user_id = $1', [maraId]);
    expect(maraProfile).toMatchObject({ timezone: 'America/New_York', unit_system: 'imperial', load_unit: 'lb' });

    const listed = await api.householdProfiles(hs(owner));
    expect(listed).toMatchObject({ can_switch: true, active_user_id: ownerId, owner_id: ownerId, share_models: false });
    expect(listed.profiles.map((p) => [p.id, p.is_owner, p.is_active])).toEqual([[ownerId, true, true], [maraId, false, false]]);

    // Farzin → Mara.
    const toMara = await api.switchHouseholdProfile(hs(owner), { user_id: maraId });
    const asMara = await resolve(toMara.token);
    expect(asMara.user.id).toBe(maraId);
    expect(asMara).toMatchObject({ householdOwnerId: ownerId, householdOwnerEpoch: 0 });
    expect((await api.householdProfiles(hs(asMara))).active_user_id).toBe(maraId);

    // Per-profile data under RLS: hydration, preferences and settings never cross profiles.
    await api.logHydration(maraId, { date: '2026-12-02', water_ml: 750 });
    await api.updateSettings(maraId, { preferences: { 'ui.theme': 'dark' } });
    expect((await api.hydration(ownerId, { date: '2026-12-02' })).total_ml).toBe(0);
    expect((await api.hydration(maraId, { date: '2026-12-02' })).total_ml).toBe(750);
    const maraSettings = await api.settings(maraId);
    expect(maraSettings.account.user_id).toBe(maraId);
    expect(maraSettings.preferences['ui.theme']).toBe('dark');
    expect(maraSettings.preferences['mascot.gender']).toBe('girl');
    expect(maraSettings.preferences).not.toHaveProperty('household.managed_by');
    expect((await api.settings(ownerId)).preferences['ui.theme']).not.toBe('dark');
    // The link halves are server-managed: neither side can forge or rewrite them through settings.
    await expectCode(api.updateSettings(maraId, { preferences: { 'household.managed_by': randomUUID() } }), 403);
    await expectCode(api.updateSettings(ownerId, { preferences: { 'household.profile_ids': [] } }), 403);

    // Mara → Farzin.
    const back = await api.switchHouseholdProfile(hs(asMara), { user_id: ownerId });
    const asOwner = await resolve(back.token);
    expect(asOwner.user.id).toBe(ownerId);
    expect(asOwner.householdOwnerId).toBe(ownerId);

    // Owner-side edits of a managed profile.
    const renamed = await api.updateHouseholdProfile(hs(asOwner), maraId, { display_name: 'Mara K', mascot_gender: 'auto' });
    expect(renamed).toMatchObject({ id: maraId, display_name: 'Mara K', mascot_gender: 'auto' });
    await expectCode(api.updateHouseholdProfile(hs(asOwner), ownerId, { display_name: 'x' }), 403);

    const { rows: audits } = await pool.query<{ action: string }>(
      `SELECT action FROM audit_events WHERE action IN ('household.profile_create', 'auth.profile_switch', 'household.profile_update') ORDER BY created_at`,
    );
    expect(new Set(audits.map((a) => a.action))).toEqual(new Set(['household.profile_create', 'auth.profile_switch', 'household.profile_update']));
  });

  it('gives a standalone member no household claim, no owner listing and no way to switch', async () => {
    memberId = await account('member', 'Standalone');
    const login = await app.auth.issueSessionForVerifiedUser(memberId);
    const member = await resolve(login.token);
    expect(member.householdOwnerId).toBeNull();
    expect(member.householdOwnerEpoch).toBeNull();

    const listed = await api.householdProfiles(hs(member));
    expect(listed).toEqual({
      can_switch: false, active_user_id: memberId, owner_id: null, share_models: false,
      profiles: [expect.objectContaining({ id: memberId, is_active: true, is_owner: false })],
    });
    expect(JSON.stringify(listed)).not.toContain(ownerId);
    await expectCode(api.switchHouseholdProfile(hs(member), { user_id: ownerId }), 403);
    await expectCode(api.switchHouseholdProfile(hs(member), { user_id: maraId }), 403);
    await expectCode(api.createHouseholdProfile(hs(member), { display_name: 'Sneaky' }), 403);
    await expectCode(api.updateHouseholdProfile(hs(member), maraId, { display_name: 'x' }), 403);
    // Claiming a household from the request is impossible: the switch only trusts the sealed cookie's claims, and a
    // forged owner id without the owner's epoch / session is refused.
    await expectCode(api.switchHouseholdProfile({ userId: memberId, householdOwnerId: ownerId, householdOwnerEpoch: 99 }, { user_id: ownerId }), 401);

    // A one-sided link (member points at the owner, owner never listed them) does not make them switchable.
    await pool.query(`INSERT INTO preferences (user_id, namespace, key, value_json, updated_by) VALUES ($1, 'household', 'managed_by', to_jsonb($2::text), 'system')`, [memberId, ownerId]);
    const owner = await resolve((await app.auth.issueSessionForVerifiedUser(ownerId)).token);
    await expectCode(api.switchHouseholdProfile(hs(owner), { user_id: memberId }), 404);
    expect((await api.householdProfiles(hs(owner))).profiles.map((p) => p.id)).not.toContain(memberId);
    await pool.query(`DELETE FROM preferences WHERE user_id = $1 AND namespace = 'household'`, [memberId]);
  });

  it('invalidates switched household cookies immediately when the owner revokes sessions or unlinks the profile', async () => {
    const owner = await resolve((await app.auth.issueSessionForVerifiedUser(ownerId)).token);
    const maraToken = (await api.switchHouseholdProfile(hs(owner), { user_id: maraId })).token;
    expect((await resolve(maraToken)).user.id).toBe(maraId);

    // Owner "sign out everywhere" (also what a password change does): owner epoch bump kills Mara's switched cookie.
    await app.auth.logoutSession(ownerId, { everywhere: true });
    expect(await app.auth.getCurrentUser(maraToken)).toBeNull();
    await expectCode(api.switchHouseholdProfile(hs(owner), { user_id: maraId }), 401);

    // Fresh owner login → new Mara session → unlink: cookie dies, passwordless Mara is disabled.
    const owner2 = await resolve((await app.auth.issueSessionForVerifiedUser(ownerId)).token);
    expect(owner2.householdOwnerEpoch).toBe(1);
    const mara2 = (await api.switchHouseholdProfile(hs(owner2), { user_id: maraId })).token;
    expect((await resolve(mara2)).user.id).toBe(maraId);
    const extra = await api.createHouseholdProfile(hs(owner2), { display_name: 'Temp', sex: 'male' });
    expect(extra.mascot_gender).toBe('boy');
    const tempToken = (await api.switchHouseholdProfile(hs(owner2), { user_id: extra.id })).token;
    expect(await api.removeHouseholdProfile(hs(owner2), extra.id)).toEqual({ id: extra.id, removed: true });
    expect(await app.auth.getCurrentUser(tempToken)).toBeNull();
    const { rows: [temp] } = await pool.query<{ status: string }>('SELECT status FROM users WHERE id = $1', [extra.id]);
    expect(temp!.status).toBe('disabled');
    expect((await api.householdProfiles(hs(owner2))).profiles.map((p) => p.id)).toEqual([ownerId, maraId]);
    expect((await resolve(mara2)).user.id).toBe(maraId);
  });

  it('blocks managed household profiles from claiming standalone login credentials', async () => {
    await expectCode(app.auth.updateAccount(maraId, { username: 'mara-escape', email: 'mara-escape@example.com' }), 403);
    await expectCode(app.auth.changePassword(maraId, undefined, 'MyNewStrongPassword123!'), 403);
    const { rows: [mara] } = await pool.query<{ password_hash: string | null; status: string }>('SELECT password_hash, status FROM users WHERE id = $1', [maraId]);
    expect(mara!.password_hash).toBeNull();
    expect(mara!.status).toBe('active');
  });

  it('caps managed profiles per owner', async () => {
    const owner = await resolve((await app.auth.issueSessionForVerifiedUser(ownerId)).token);
    const current = (await api.householdProfiles(hs(owner))).profiles.length - 1;
    // `profile_ids` still counts only linked ids (Temp was removed above).
    for (let i = current; i < 8; i++) await api.createHouseholdProfile(hs(owner), { display_name: `Kid ${i}` });
    await expectCode(api.createHouseholdProfile(hs(owner), { display_name: 'One too many' }), 409, 'HOUSEHOLD_LIMIT');
  });
});

describe('household shared AI models under RLS', () => {
  let ownerConnId: string;

  it('shares the owner’s connections read-only and secret-free, only once the owner opts in', async () => {
    const created = await api.createModel(ownerId, {
      scope: 'user', display_name: 'Owner fixture', purpose: 'chat', provider_label: 'custom',
      provider_kind: 'openai_compatible', base_url: providerUrl, model_id: 'fixture', api_key: PROVIDER_KEY,
    });
    ownerConnId = created.id;
    expect(created).toMatchObject({ scope: 'user', has_secret: true });

    // Not shared yet.
    expect((await api.models(maraId)).map((m) => m.id)).not.toContain(ownerConnId);
    expect(await app.db.withUserTransaction(maraId, (tx) => defaultChatConnectionId(tx))).toBeNull();

    await api.updateSettings(ownerId, { preferences: { 'household.share_models': true } });
    const owner = await resolve((await app.auth.issueSessionForVerifiedUser(ownerId)).token);
    expect((await api.householdProfiles(hs(owner))).share_models).toBe(true);

    const seen = await api.models(maraId);
    const inherited = seen.find((m) => m.id === ownerConnId);
    expect(inherited).toMatchObject({ scope: 'instance', has_secret: true, secret_last4: null });
    expect(JSON.stringify(seen)).not.toContain(PROVIDER_KEY);
    expect(JSON.stringify(seen)).not.toContain(PROVIDER_KEY.slice(-4));

    // Resolution (planner / voice / vision path) works under RLS and decrypts with the owner's AAD.
    const resolved = await app.db.withUserTransaction(maraId, async (tx) => {
      const id = await defaultChatConnectionId(tx);
      expect(id).toBe(ownerConnId);
      // The RLS role is restored after the cross-tenant lookup.
      expect((await tx.query<{ r: string }>('SELECT current_user::text AS r')).rows[0]!.r).toBe('cadence_app');
      return resolveConnection(tx, app.deps.keyring, id!, app.config);
    });
    expect(resolved).toMatchObject({ id: ownerConnId, apiKey: PROVIDER_KEY, baseUrl: providerUrl });

    // A standalone member never sees it.
    expect((await api.models(memberId)).map((m) => m.id)).not.toContain(ownerConnId);
    await expect(app.db.withUserTransaction(memberId, (tx) => resolveConnection(tx, app.deps.keyring, ownerConnId, app.config))).rejects.toMatchObject({ status: 404 });
  });

  it('never lets the linked profile mutate, probe-write or delete the owner’s connection', async () => {
    await expectCode(api.updateModel(maraId, ownerConnId, { display_name: 'hijacked' }), 403);
    await expectCode(api.deleteModel(maraId, ownerConnId), 403);
    await expectCode(api.probeModel(maraId, ownerConnId), 403);
    const { rows: [row] } = await pool.query<{ display_name: string; user_id: string }>('SELECT display_name, user_id FROM model_connections WHERE id = $1', [ownerConnId]);
    expect(row).toEqual({ display_name: 'Owner fixture', user_id: ownerId });
    // Mara's own default is still hers to set; she cannot set the owner's row as "her" default.
    await expect(api.updateSettings(maraId, { model_defaults: { chat: ownerConnId } })).rejects.toMatchObject({ status: 404 });
  });

  it('stops sharing as soon as the owner opts out', async () => {
    await api.updateSettings(ownerId, { preferences: { 'household.share_models': false } });
    expect((await api.models(maraId)).map((m) => m.id)).not.toContain(ownerConnId);
    await expect(app.db.withUserTransaction(maraId, (tx) => resolveConnection(tx, app.deps.keyring, ownerConnId, app.config))).rejects.toMatchObject({ status: 404 });
  });
});

describe('opt-in BYOM voice calls', () => {
  async function insertConnection(userId: string, input: { label: 'openai' | 'anthropic'; kind: 'openai_compatible' | 'anthropic_messages'; baseUrl: string; purpose?: 'chat' | 'stt' | 'tts' }): Promise<string> {
    const id = randomUUID();
    const enc = encryptSecret({ id, userId }, `sk-${input.label}-${randomUUID()}`, app.deps.keyring!);
    await pool.query(
      `INSERT INTO model_connections (id, user_id, display_name, purpose, provider_kind, provider_label, base_url, model_id, data_egress,
                                      secret_ciphertext, secret_nonce, secret_auth_tag, wrapped_dek, key_version, secret_last4, is_default)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'remote_third_party', $9, $10, $11, $12, $13, $14, true)`,
      [id, userId, `${input.label} chat`, input.purpose ?? 'chat', input.kind, input.label, input.baseUrl, input.label === 'openai' ? 'gpt-5-mini' : 'claude-sonnet-5-5',
        enc.secretCiphertext, enc.secretNonce, enc.secretAuthTag, enc.wrappedDek, enc.keyVersion, enc.secretLast4],
    );
    return id;
  }

  it('distinguishes OpenAI (reusable), Anthropic (browser only) and dedicated audio connections', async () => {
    const openaiUser = await account('member', 'OpenAI user');
    await insertConnection(openaiUser, { label: 'openai', kind: 'openai_compatible', baseUrl: 'https://api.openai.com/v1' });
    const openai = await api.voiceCapabilities(openaiUser);
    expect(openai).toMatchObject({
      has_chat: true, chat_provider_label: 'openai', chat_model_id: 'gpt-5-mini', stt_support: 'openai_reusable', tts_support: 'openai_reusable',
      consents: { remote_stt: false, tts: false },
      preferences: { call_enabled: false, tts_mode: 'browser', auto_listen: true, voice_name: 'alloy', reuse_openai_audio: false },
    });
    expect(openai.provider_note).toMatch(/Reuse OpenAI for audio/);
    expect(JSON.stringify(openai)).not.toMatch(/sk-openai/);

    const anthropicUser = await account('member', 'Anthropic user');
    await insertConnection(anthropicUser, { label: 'anthropic', kind: 'anthropic_messages', baseUrl: 'https://api.anthropic.com/v1' });
    const anthropic = await api.voiceCapabilities(anthropicUser);
    expect(anthropic).toMatchObject({ has_chat: true, chat_provider_label: 'anthropic', stt_support: 'browser_only', tts_support: 'browser_only' });
    expect(anthropic.provider_note).toMatch(/Anthropic has no speech-to-text or text-to-speech API/);

    // An OpenAI-compatible host that is NOT api.openai.com is never treated as reusable.
    const proxyUser = await account('member', 'Proxy user');
    await insertConnection(proxyUser, { label: 'openai', kind: 'openai_compatible', baseUrl: 'https://api.openai.com.evil.example/v1' });
    expect(await api.voiceCapabilities(proxyUser)).toMatchObject({ stt_support: 'browser_only', tts_support: 'browser_only' });

    const nobody = await account('member', 'No models');
    const none = await api.voiceCapabilities(nobody);
    expect(none).toMatchObject({ has_chat: false, chat_provider_label: null, stt_support: 'browser_only', tts_support: 'browser_only' });

    await insertConnection(openaiUser, { label: 'openai', kind: 'openai_compatible', baseUrl: 'https://api.openai.com/v1', purpose: 'tts' });
    await api.updateSettings(openaiUser, { preferences: { 'voice.call_enabled': true, 'voice.tts_mode': 'provider', 'voice.voice_name': 'verse', 'voice.reuse_openai_audio': true } });
    expect(await api.voiceCapabilities(openaiUser)).toMatchObject({
      stt_support: 'openai_reusable', tts_support: 'dedicated',
      preferences: { call_enabled: true, tts_mode: 'provider', voice_name: 'verse', reuse_openai_audio: true },
    });
    await expectCode(api.updateSettings(openaiUser, { preferences: { 'voice.tts_mode': 'loud' } }), 422);
  });

  it('refuses provider speech unless opted in AND consented, then speaks cleaned text through the dedicated TTS model', async () => {
    const speaker = await account('admin', 'Speaker'); // admins may use private (fixture) hosts
    const tts = await api.createModel(speaker, {
      scope: 'user', display_name: 'Fixture TTS', purpose: 'tts', provider_label: 'custom', provider_kind: 'openai_compatible',
      base_url: providerUrl, model_id: 'tts-fixture', api_key: PROVIDER_KEY,
    });
    // Treat the fixture as a remote provider so the consent gate applies.
    await pool.query(`UPDATE model_connections SET data_egress = 'remote_third_party' WHERE id = $1`, [tts.id]);

    await expectCode(api.synthesizeSpeech(speaker, 'Hello there'), 422, 'TTS_DISABLED');
    await api.updateSettings(speaker, { preferences: { 'voice.tts_mode': 'browser' } });
    await expectCode(api.synthesizeSpeech(speaker, 'Hello there'), 422, 'TTS_DISABLED');
    await api.updateSettings(speaker, { preferences: { 'voice.tts_mode': 'provider' } });
    await expect(api.synthesizeSpeech(speaker, 'Hello there')).rejects.toMatchObject({
      status: 403, code: 'CONSENT_REQUIRED', details: { consent_type: 'tts', connection_id: tts.id },
    });
    expect(speechRequests).toBe(0);

    await api.updateConsent(speaker, { consent_type: 'tts', decision: 'granted' });
    expect((await api.voiceCapabilities(speaker)).consents.tts).toBe(true);
    const out = await api.synthesizeSpeech(speaker, '## Great **work** today! Here is `code`.', 'nova');
    expect(out.contentType).toBe('audio/mpeg');
    expect(Buffer.from(out.audio).equals(SPEECH)).toBe(true);
    expect(speechRequests).toBe(1);
    await expectCode(api.synthesizeSpeech(speaker, 'hi', 'bad voice!'), 400);
    const { rows } = await pool.query<{ metadata_json: Record<string, unknown> }>(`SELECT metadata_json FROM audit_events WHERE user_id = $1 AND action = 'voice.tts'`, [speaker]);
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows)).not.toContain('Great');
  });

  it('keeps transcription explicit: no dedicated STT and no OpenAI reuse → 422', async () => {
    const user = await account('member', 'No STT');
    await expectCode(api.transcribe(user, new Blob([Buffer.from('RIFF')], { type: 'audio/webm' }), 'voice.webm'), 422, 'SOURCE_UNAVAILABLE');
  });

  it('strips markdown and caps speech at 1200 characters', () => {
    expect(speechText('# Title\n\n**Bold** and _soft_ `x` [link](https://e.example) ```js\nconst a = 1;\n```')).toBe('Title Bold and soft x link');
    const long = speechText('Sentence one is here. '.repeat(200));
    expect(long.length).toBeLessThanOrEqual(1200);
    expect(long.endsWith('.')).toBe(true);
  });
});
