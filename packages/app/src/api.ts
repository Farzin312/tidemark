/**
 * HTTP-facing application API. Every `/api/v1/**` route calls exactly one method here with the authenticated user id
 * and the raw (untrusted) body or query. This layer validates with zod (400 on malformed input; services raise 422 for
 * domain rule violations), normalises the web client's payload variants, and runs each operation in one RLS-scoped
 * user transaction. Secrets (BYOM keys) are decrypted only inside service calls and never returned.
 */
import { z } from 'zod/v4';
import { OpenAICompatibleSttAdapter, OpenAICompatibleTtsAdapter, ProviderError, type ResolvedConnection } from '@cadence/agent';
import {
  ActivityDeleteIds,
  CardioPatchInput,
  ChangePasswordSchema,
  ModelConnectionPatchDto,
  ModelConnectionUpsertDto,
  UpdateAccountSchema,
  UpdateConsentSchema,
  WorkoutSessionPatchInput,
  type CalendarSummaryDto,
  type HydrationDayDto,
  type ConsentStatusDto,
  type GamificationSummaryDto,
  type ModelConnectionDto,
  type TodayDashboardDto,
  type VisionAnalyzeResultDto,
} from '@cadence/contracts';
import { DEMO_EMAIL, type UserTx } from '@cadence/db';
import {
  HouseholdProfileCreateInput,
  HouseholdProfilePatchInput,
  HouseholdSwitchInput,
  type AuthStatusDto,
  type CurrentUser,
  type HouseholdProfilesDto,
  type HouseholdProfileSummary,
  type HouseholdSession,
  type SessionIssue,
} from './auth';
import type { AppContainer } from './container';
import { audit, getProfileInfo, todayFor, type ActorContext } from './core';
import { AppError, Errors } from './errors';
import { addDays } from './util/time';
import {
  ActivityQuery,
  actOnInbox,
  executeUndo,
  exportCsv,
  exportJson,
  ExportQuery,
  getSettings,
  InboxActInput,
  listActivity,
  listInbox,
  listMcpClients,
  ProfilePatchInput,
  revokeMcpClient,
  SettingsPatchInput,
  UndoRequest,
  updateSettings,
} from './services/activity-settings-export';
import { calendarMonth } from './services/calendar';
import { CardioInput, CardioQuery, deleteCardio, deleteCardioBulk, getCardioOverview, logCardio, updateCardio } from './services/cardio';
import { hasGrantedConsent, listConsents, updateConsent } from './services/consents';
import { CommandInput, confirmCommand, ConfirmInput, runCommand } from './services/command';
import { CORE_CODES } from './services/food-core';
import {
  archiveCustomFood, createCustomFood, CustomFoodInput, CustomFoodPatchInput, deleteFoodAlias, foodDetail,
  CustomFoodsQuery, FoodAliasInput, FoodSearchQuery, importExternalFood, ImportExternalFoodInput,
  listCustomFoods, listFoodAliases, recentFoods, RecentFoodsQuery, searchFoods, updateCustomFood, upsertFoodAlias,
} from './services/foods';
import { getHydrationDay, HydrationInput, logHydration, type HydrationDay } from './services/hydration';
import { createGoal, decideGoal, GoalCreateInput, GoalDecisionInput, getGoalOverview } from './services/goals';
import {
  createModelConnection,
  defaultConnectionId,
  defaultSttConnectionId,
  deleteModelConnection,
  listModelConnections,
  modelFetch,
  modelMutationScope,
  recordProbe,
  resolveConnection,
  runProbe,
  updateModelConnection,
  withInstanceModelWrite,
} from './services/models';
import {
  BulkMealInput,
  bulkMeals,
  createMeal,
  DayCompletenessInput,
  deleteMeal,
  getNutritionDay,
  MealCreateInput,
  MealReviseInput,
  MealUndoInput,
  reviseMeal,
  setDayCompleteness,
  undoMeal,
} from './services/nutrition';
import { installProgramPreset, InstallProgramPresetInput, listProgramPresets } from './services/programs';
import { getProgressOverview, logMeasurement, MeasurementInput, voidMeasurement } from './services/progress';
import { archiveRecipe, createRecipe, getRecipe, listRecipes, RecipeInput, RecipePatchInput, updateRecipe } from './services/recipes';
import { getGamificationSummary } from './services/gamification';
import { getToday } from './services/today';
import { decideInvocation } from './services/tools';
import { analyzeVision, VisionAnalyzeInput, type VisionProviderFactory } from './services/vision';
import {
  archiveCustomExercise,
  archiveTemplate,
  createCustomExercise,
  createExerciseVariant,
  createTemplate,
  CustomExerciseInput,
  CustomExercisePatchInput,
  deleteSets,
  deleteWorkoutSessions,
  ExerciseSearchQuery,
  ExerciseVariantInput,
  finishWorkout,
  FinishInput,
  getExercise,
  getSession,
  getTemplate,
  getTrainingOverview,
  getWorkoutAdherence,
  listTemplates,
  logSets,
  LogSetsInput,
  previousSets,
  PreviousSetsInput,
  saveWorkoutTemplate,
  SaveWorkoutTemplateInput,
  searchExercises,
  startWorkout,
  TemplateInput,
  TemplatePatchInput,
  updateCustomExercise,
  updateSet,
  updateTemplate,
  updateWorkoutSession,
  WorkoutSetPatchInput,
  WorkoutStartInput,
} from './services/training';

export type RawInput = unknown;
export type QueryInput = Record<string, string | string[] | undefined>;

const Uuid = z.uuid();
const LocalDate = z.iso.date();

/** zod parse → 400 VALIDATION_FAILED with the first offending field. */
export function parseInput<S extends z.ZodType>(schema: S, raw: unknown): z.infer<S> {
  const r = schema.safeParse(raw);
  if (r.success) return r.data;
  const issue = r.error.issues[0];
  const field = issue && issue.path.length ? issue.path.map(String).join('.') : undefined;
  throw Errors.badRequest(issue ? `${field ? `${field}: ` : ''}${issue.message}` : 'Invalid input', field, {
    issues: r.error.issues.slice(0, 10).map((i) => ({ path: i.path.map(String).join('.'), message: i.message })),
  });
}

export function parseId(raw: string | undefined | null, entity = 'id'): string {
  const r = Uuid.safeParse(raw);
  if (!r.success) throw Errors.badRequest(`${entity} must be a UUID`, entity);
  return r.data;
}

function one(q: QueryInput, key: string): string | undefined {
  const v = q[key];
  return Array.isArray(v) ? v[0] : v;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

// ─────────────────────────────────────────── client payload compatibility

/** Accept the legacy per-100g payload alongside the catalog's basis/nutrients format. */
export function normalizeCustomFood(raw: unknown): unknown {
  if (!isRecord(raw)) return raw;
  const { per_100g, barcode_gtin, serving: rawServing, ...fields } = raw;
  const serving = isRecord(rawServing)
    ? { label: rawServing.label, grams: rawServing.grams ?? rawServing.gram_weight, unit_key: rawServing.unit_key }
    : rawServing;
  const normalized = {
    ...fields,
    ...(fields.barcode === undefined && typeof barcode_gtin === 'string' && barcode_gtin !== '' ? { barcode: barcode_gtin } : {}),
    ...(serving !== undefined ? { serving } : {}),
  };
  if (!isRecord(per_100g)) return normalized;
  const core: Record<string, number | null> = {};
  const micro: Record<string, { amount: number | null; unit: 'g' | 'mg' | 'ug' }> = {};
  for (const [key, rawValue] of Object.entries(per_100g)) {
    const value = typeof rawValue === 'number' && Number.isFinite(rawValue) ? rawValue : null;
    if ((CORE_CODES as readonly string[]).includes(key)) core[key] = value;
    else {
      const match = key.match(/^([a-z][a-z0-9_]*?)_(mg|ug|mcg|g)$/);
      if (match) micro[match[1]!] = { amount: value, unit: match[2] === 'mcg' ? 'ug' : (match[2] as 'g' | 'mg' | 'ug') };
    }
  }
  return {
    ...normalized,
    ...(fields.brand === '' ? { brand: null } : {}),
    ...(fields.barcode === '' ? { barcode: null } : {}),
    basis: fields.nutrients === undefined ? 'per_100g' : fields.basis,
    nutrients: fields.nutrients ?? core,
    ...(fields.micronutrients === undefined && Object.keys(micro).length ? { micronutrients: micro } : {}),
  };
}

/** UI goal proposal `{ kind, changes:{...}, rationale }` → `GoalCreateInput` (proposal mode). */
export function normalizeGoalInput(raw: unknown): unknown {
  if (!isRecord(raw) || !isRecord(raw.changes)) return raw;
  const { changes, ...rest } = raw;
  return { mode: 'propose', ...rest, ...changes };
}

/** UI decisions `accept|reject` → `approve|reject`. */
export function normalizeDecision(raw: unknown): unknown {
  if (!isRecord(raw)) return raw;
  return raw.decision === 'accept' ? { ...raw, decision: 'approve' } : raw;
}

/** Normalise hydration increments sent by the web client and older API callers. */
export function normalizeHydration(raw: unknown): unknown {
  if (!isRecord(raw)) return raw;
  return {
    ...raw,
    date: raw.logged_date ?? raw.date,
    water_ml: raw.amount_ml ?? raw.add_ml ?? raw.ml ?? raw.water_ml,
    note: raw.kind === 'electrolyte' ? 'electrolyte' : raw.note,
  };
}

export type HydrationView = HydrationDayDto & {
  sodium_mg: number;
  potassium_mg: number;
  magnesium_mg: number;
  entries: Array<HydrationDayDto['entries'][number] & { amount_ml: number; logged_at: string; kind: string }>;
};

export function hydrationView(day: HydrationDay): HydrationView {
  return {
    date: day.date,
    total_ml: day.water_ml,
    target_ml: day.target_ml,
    sodium_mg: day.sodium_mg,
    potassium_mg: day.potassium_mg,
    magnesium_mg: day.magnesium_mg,
    entries: day.entries.map((e) => ({
      id: e.id, ml: e.water_ml ?? 0, at: e.at,
      amount_ml: e.water_ml ?? 0, logged_at: e.at, kind: e.note === 'electrolyte' ? 'electrolyte' : 'water',
    })),
  };
}

/** UI bulk `{ meals:[...] }` → `{ mode:'items', entries }`. */
export function normalizeBulk(raw: unknown): unknown {
  if (!isRecord(raw) || raw.mode !== undefined || !Array.isArray(raw.meals)) return raw;
  return { mode: 'items', entries: raw.meals, ...(raw.dry_run !== undefined ? { dry_run: raw.dry_run } : {}) };
}

/** UI `{ ad_hoc_title }` → `{ title }`. */
export function normalizeWorkoutStart(raw: unknown): unknown {
  if (!isRecord(raw) || raw.ad_hoc_title === undefined) return raw;
  const { ad_hoc_title, ...rest } = raw;
  return { ...rest, title: ad_hoc_title };
}

/** UI `{ date, logging_completeness }` → `{ date, status }`. */
export function normalizeDayCompleteness(raw: unknown): unknown {
  if (!isRecord(raw) || raw.logging_completeness === undefined) return raw;
  const { logging_completeness, ...rest } = raw;
  return { ...rest, status: logging_completeness };
}

/** UI inbox `snooze` without a time → 24 h; `accept` maps to the service's accept. */
export function normalizeInboxAct(raw: unknown): unknown {
  if (!isRecord(raw)) return raw;
  if (raw.action === 'snooze' && raw.snooze_until === undefined && raw.snooze_hours === undefined) return { ...raw, snooze_hours: 24 };
  return raw;
}

const SetDayBody = z.object({ date: LocalDate });
const DeleteMealQuery = z.object({ expected_revision: z.coerce.number().int().min(1).optional() });
const ProgressQueryCompat = z.object({ from: LocalDate.optional(), to: LocalDate.optional(), unit: z.enum(['kg', 'lb']).optional(), days: z.coerce.number().int().min(1).max(3650).optional() });
const VoidQuery = z.object({ measurement_id: Uuid, reason: z.string().trim().min(1).max(300).default('Removed by user') });

export interface TranscriptDto {
  text: string;
  confidence: number | null;
  engine: string | null;
  language: string | null;
}

export interface SessionUserDto {
  user_id: string;
  email: string | null;
  username: string | null;
  display_name: string | null;
  role: CurrentUser['role'];
  timezone: string;
  is_demo: boolean;
}

export function toSessionUser(u: CurrentUser): SessionUserDto {
  return { user_id: u.id, email: u.email, username: u.username, display_name: u.display_name, role: u.role, timezone: u.timezone, is_demo: u.email === DEMO_EMAIL };
}

// ─────────────────────────────────────────── voice call capabilities

export type VoiceSupport = 'dedicated' | 'openai_reusable' | 'browser_only';
export type VoiceTtsMode = 'off' | 'browser' | 'provider';

export interface VoicePreferencesDto {
  call_enabled: boolean;
  tts_mode: VoiceTtsMode;
  auto_listen: boolean;
  voice_name: string;
  reuse_openai_audio: boolean;
}

export interface VoiceCapabilitiesDto {
  has_chat: boolean;
  chat_provider_label: string | null;
  chat_model_id: string | null;
  chat_display_name: string | null;
  stt_support: VoiceSupport;
  tts_support: VoiceSupport;
  /** Plain-English summary of what this user's connected AI can do for voice, and what it costs / sends where. */
  provider_note: string;
  consents: { remote_stt: boolean; tts: boolean };
  preferences: VoicePreferencesDto;
}

export const VOICE_PREFERENCE_DEFAULTS: VoicePreferencesDto = {
  call_enabled: false,
  tts_mode: 'browser',
  auto_listen: true,
  voice_name: 'alloy',
  reuse_openai_audio: false,
};

/** Hosted OpenAI only: the one provider whose chat key also unlocks Whisper STT and `gpt-4o-mini-tts`. */
const OPENAI_AUDIO_HOST = 'api.openai.com';
const OPENAI_REUSE_STT_MODEL = 'whisper-1';
const OPENAI_REUSE_TTS_MODEL = 'gpt-4o-mini-tts';
export const MAX_TTS_CHARS = 1200;
const VoiceName = z.string().trim().regex(/^[A-Za-z0-9_-]{1,64}$/, 'voice must be 1–64 letters, digits, "-" or "_"');
const SpeakInput = z.object({ text: z.string().min(1).max(20_000), voice: VoiceName.optional() });

function hostOf(baseUrl: string): string | null {
  try {
    return new URL(baseUrl).hostname.toLowerCase();
  } catch {
    return null;
  }
}

/** True when a connection is hosted OpenAI (`api.openai.com`) with a stored key — reusable for audio endpoints. */
export function isOpenAiAudioEligible(conn: Pick<ResolvedConnection, 'baseUrl' | 'apiKey' | 'kind'> | Pick<ModelConnectionDto, 'base_url' | 'has_secret' | 'provider_kind'>): boolean {
  if ('baseUrl' in conn) return conn.kind === 'openai_compatible' && hostOf(conn.baseUrl) === OPENAI_AUDIO_HOST && Boolean(conn.apiKey);
  return conn.provider_kind === 'openai_compatible' && hostOf(conn.base_url) === OPENAI_AUDIO_HOST && conn.has_secret;
}

/** Speech-friendly text: drop markdown markup (code fences, backticks, emphasis, headings, links) and cap the length. */
export function speechText(raw: string, max = MAX_TTS_CHARS): string {
  const text = raw
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[`*#]+/g, '')
    .replace(/(^|\s)_+|_+(\s|$)/g, '$1$2')
    .replace(/^\s*>\s?/gm, '')
    .replace(/^\s*[-+]\s+/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const sentence = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('! '), cut.lastIndexOf('? '));
  return (sentence > max * 0.6 ? cut.slice(0, sentence + 1) : cut).trim();
}

async function readVoicePreferences(tx: UserTx): Promise<VoicePreferencesDto> {
  const { rows } = await tx.query<{ key: string; value_json: unknown }>(
    `SELECT key, value_json FROM preferences WHERE user_id = $1 AND namespace = 'voice'`, [tx.userId],
  );
  const m = new Map(rows.map((r) => [r.key, r.value_json]));
  const bool = (k: string, d: boolean) => (typeof m.get(k) === 'boolean' ? (m.get(k) as boolean) : d);
  const mode = m.get('tts_mode');
  const voice = VoiceName.safeParse(m.get('voice_name'));
  return {
    call_enabled: bool('call_enabled', VOICE_PREFERENCE_DEFAULTS.call_enabled),
    tts_mode: mode === 'off' || mode === 'browser' || mode === 'provider' ? mode : VOICE_PREFERENCE_DEFAULTS.tts_mode,
    auto_listen: bool('auto_listen', VOICE_PREFERENCE_DEFAULTS.auto_listen),
    voice_name: voice.success ? voice.data : VOICE_PREFERENCE_DEFAULTS.voice_name,
    reuse_openai_audio: bool('reuse_openai_audio', VOICE_PREFERENCE_DEFAULTS.reuse_openai_audio),
  };
}

const PROVIDER_NAMES: Record<string, string> = {
  openai: 'OpenAI', anthropic: 'Anthropic', ollama: 'Ollama', lm_studio: 'LM Studio', vllm: 'vLLM', openrouter: 'OpenRouter', whisper_local: 'local Whisper', custom: 'a custom provider',
};

function voiceProviderNote(a: {
  chat: ModelConnectionDto | null; stt: ModelConnectionDto | null; tts: ModelConnectionDto | null;
  sttSupport: VoiceSupport; ttsSupport: VoiceSupport; reuse: boolean;
}): string {
  const parts: string[] = [];
  const name = (c: ModelConnectionDto) => `${PROVIDER_NAMES[c.provider_label] ?? c.provider_label} (${c.model_id})${c.scope === 'instance' ? ', shared with you' : ''}`;
  if (!a.chat) {
    parts.push('No AI model is connected, so voice calls use the on-device coach with your browser’s built-in speech recognition and voice. Nothing you say leaves this device for speech processing.');
  } else {
    parts.push(`Your coach runs on ${name(a.chat)}; each spoken turn is sent to it as a normal text message.`);
    if (a.chat.provider_label === 'anthropic' && a.sttSupport === 'browser_only' && a.ttsSupport === 'browser_only') {
      parts.push('Anthropic has no speech-to-text or text-to-speech API, so listening and speaking use your browser’s built-in voice features at no extra cost.');
    }
  }
  if (a.stt) parts.push(`Speech-to-text uses ${name(a.stt)}${a.stt.data_egress === 'local_network' ? ' on your network' : '; audio is sent to that provider and billed by them once you consent'}.`);
  if (a.tts) parts.push(`Spoken replies can use ${name(a.tts)}${a.tts.data_egress === 'local_network' ? ' on your network' : '; reply text is sent to that provider and billed by them once you consent'}.`);
  const reusable = (a.sttSupport === 'openai_reusable' ? 1 : 0) + (a.ttsSupport === 'openai_reusable' ? 1 : 0);
  if (reusable > 0) {
    parts.push(
      a.reuse
        ? 'Your OpenAI key is also used for audio (Whisper transcription and gpt-4o-mini-tts voice); that usage is billed to the OpenAI account behind the key.'
        : 'Your OpenAI key could also transcribe (Whisper) and speak (gpt-4o-mini-tts) if you turn on “Reuse OpenAI for audio”; that usage is billed to your OpenAI account. Until then your browser handles speech for free.',
    );
  } else if (a.chat && !a.stt && !a.tts && a.chat.provider_label !== 'anthropic') {
    parts.push('This provider has no audio models connected here, so listening and speaking use your browser’s built-in voice features.');
  }
  return parts.join(' ');
}

// ─────────────────────────────────────────── facade

export interface CadenceApiOptions {
  /** Test seam: build the vision provider (defaults to the real BYOM adapter behind `modelFetch`). */
  visionProvider?: VisionProviderFactory;
}

export class CadenceApi {
  constructor(
    private readonly c: AppContainer,
    private readonly opts: CadenceApiOptions = {},
  ) {}

  private ctx(userId: string, requestId?: string): ActorContext {
    return { userId, actor: 'user', channel: 'manual', ...(requestId ? { requestId } : {}) };
  }

  private tx<T>(userId: string, fn: (tx: UserTx, ctx: ActorContext, now: Date) => Promise<T>, readOnly = false): Promise<T> {
    return this.c.db.withUserTransaction(userId, (tx) => fn(tx, this.ctx(userId), this.c.deps.now()), readOnly ? { readOnly: true } : {});
  }

  async health(): Promise<{ status: 'ok' | 'degraded'; version: string; env: AppContainer['config']['appEnv']; database: 'ok' | 'unreachable'; mode: AppContainer['config']['mode']; time: string }> {
    let database: 'ok' | 'unreachable' = 'ok';
    try {
      await this.c.pool.query('SELECT 1');
    } catch {
      database = 'unreachable';
    }
    return {
      status: database === 'ok' ? 'ok' : 'degraded',
      version: this.c.config.version,
      env: this.c.config.appEnv,
      database,
      mode: this.c.config.mode,
      time: this.c.deps.now().toISOString(),
    };
  }

  /** Public sign-in/setup capabilities (`GET /api/v1/auth/status`); never throws — fails closed when the DB is down. */
  authStatus(): Promise<AuthStatusDto> {
    return this.c.auth.getAuthStatus();
  }

  // today / nutrition
  today(userId: string, q: QueryInput): Promise<TodayDashboardDto> {
    const date = one(q, 'date');
    const d = date ? parseInput(LocalDate, date) : undefined;
    return this.tx(userId, (tx, _c, now) => getToday(tx, now, d), true);
  }

  /** Level/XP, Tide mascot, daily rings, monthly challenges and medals — derived on read (`GET /api/v1/gamification`). */
  gamification(userId: string): Promise<GamificationSummaryDto> {
    return this.tx(userId, (tx, _c, now) => getGamificationSummary(tx, now), true);
  }

  nutritionDay(userId: string, q: QueryInput) {
    const date = one(q, 'date');
    return this.tx(
      userId,
      async (tx, _c, now) => getNutritionDay(tx, date ? parseInput(LocalDate, date) : todayFor(await getProfileInfo(tx), now)),
      true,
    );
  }

  setDay(userId: string, raw: RawInput) {
    const norm = normalizeDayCompleteness(raw);
    parseInput(SetDayBody, norm);
    const input = parseInput(DayCompletenessInput, norm);
    return this.tx(userId, (tx, ctx) => setDayCompleteness(tx, ctx, input));
  }

  createMeal(userId: string, raw: RawInput, idempotencyKey?: string) {
    const input = parseInput(MealCreateInput, withIdem(raw, idempotencyKey));
    return this.tx(userId, (tx, ctx, now) => createMeal(tx, ctx, now, input));
  }

  bulkMeals(userId: string, raw: RawInput, idempotencyKey?: string) {
    const input = parseInput(BulkMealInput, withIdem(normalizeBulk(raw), idempotencyKey));
    return this.tx(userId, (tx, ctx, now) => bulkMeals(tx, ctx, now, input));
  }

  reviseMeal(userId: string, id: string, raw: RawInput, idempotencyKey?: string) {
    const entryId = parseId(id, 'meal_entry_id');
    const input = parseInput(MealReviseInput, withIdem(raw, idempotencyKey));
    return this.tx(userId, (tx, ctx, now) => reviseMeal(tx, ctx, now, entryId, input));
  }

  deleteMeal(userId: string, id: string, q: QueryInput) {
    const entryId = parseId(id, 'meal_entry_id');
    const { expected_revision } = parseInput(DeleteMealQuery, { expected_revision: one(q, 'expected_revision') });
    return this.tx(userId, (tx, ctx, now) => deleteMeal(tx, ctx, now, entryId, expected_revision));
  }

  undoMeal(userId: string, id: string, raw: RawInput, idempotencyKey?: string) {
    const entryId = parseId(id, 'meal_entry_id');
    const input = parseInput(MealUndoInput, raw ?? {});
    return this.tx(userId, (tx, ctx, now) => undoMeal(tx, ctx, now, entryId, input.revision_number, { idempotencyKey }));
  }

  searchFoods(userId: string, q: QueryInput) {
    const rawSources = q.sources;
    const sources = Array.isArray(rawSources)
      ? rawSources
      : typeof rawSources === 'string' && rawSources.trim()
        ? rawSources.split(',').map((s) => s.trim()).filter(Boolean)
        : undefined;
    const rawIncludeExt = one(q, 'include_external');
    const include_external = rawIncludeExt === 'true' ? true : rawIncludeExt === 'false' ? false : undefined;
    const input = parseInput(FoodSearchQuery, {
      q: one(q, 'q') ?? one(q, 'query'),
      barcode: one(q, 'barcode'),
      preparation_state: one(q, 'preparation_state'),
      limit: one(q, 'limit'),
      ...(sources?.length ? { sources } : {}),
      meal_slot: one(q, 'meal_slot'),
      ...(include_external !== undefined ? { include_external } : {}),
    });
    return searchFoods(this.c.deps, this.ctx(userId), input);
  }

  recentFoods(userId: string, q: QueryInput) {
    const { limit, meal_slot } = parseInput(RecentFoodsQuery, { limit: one(q, 'limit'), meal_slot: one(q, 'meal_slot') });
    return this.tx(userId, (tx, _ctx, now) => recentFoods(tx, limit, meal_slot, now), true);
  }

  importExternalFood(userId: string, raw: RawInput) {
    const input = parseInput(ImportExternalFoodInput, raw);
    return importExternalFood(this.c.deps, this.ctx(userId), input);
  }

  listCustomFoods(userId: string, q: QueryInput = {}) {
    const { limit } = parseInput(CustomFoodsQuery, { limit: one(q, 'limit') });
    return this.tx(userId, (tx) => listCustomFoods(tx, limit), true);
  }

  foodDetail(userId: string, id: string) {
    const foodId = parseId(id, 'food_id');
    return this.tx(userId, (tx) => foodDetail(tx, foodId), true);
  }

  createFood(userId: string, raw: RawInput) {
    const input = parseInput(CustomFoodInput, normalizeCustomFood(raw));
    return this.tx(userId, (tx, ctx) => createCustomFood(tx, ctx, input));
  }

  updateFood(userId: string, id: string, raw: RawInput) {
    const foodId = parseId(id, 'food_id');
    const input = parseInput(CustomFoodPatchInput, normalizeCustomFood(raw));
    return this.tx(userId, (tx, ctx) => updateCustomFood(tx, ctx, foodId, input));
  }

  archiveFood(userId: string, id: string) {
    const foodId = parseId(id, 'food_id');
    return this.tx(userId, (tx, ctx) => archiveCustomFood(tx, ctx, foodId));
  }

  listFoodAliases(userId: string) {
    return this.tx(userId, (tx) => listFoodAliases(tx), true);
  }

  upsertFoodAlias(userId: string, raw: RawInput) {
    const input = parseInput(FoodAliasInput, raw);
    return this.tx(userId, (tx, ctx) => upsertFoodAlias(tx, ctx, input));
  }

  deleteFoodAlias(userId: string, id: string) {
    const aliasId = parseId(id, 'alias_id');
    return this.tx(userId, (tx, ctx) => deleteFoodAlias(tx, ctx, aliasId));
  }

  // recipes
  listRecipes(userId: string) {
    return this.tx(userId, (tx) => listRecipes(tx), true);
  }
  getRecipe(userId: string, id: string) {
    const rid = parseId(id, 'recipe_id');
    return this.tx(userId, (tx) => getRecipe(tx, rid), true);
  }
  createRecipe(userId: string, raw: RawInput) {
    const input = parseInput(RecipeInput, raw);
    return this.tx(userId, (tx, ctx) => createRecipe(tx, ctx, input));
  }
  updateRecipe(userId: string, id: string, raw: RawInput) {
    const rid = parseId(id, 'recipe_id');
    const input = parseInput(RecipePatchInput, raw);
    return this.tx(userId, (tx, ctx) => updateRecipe(tx, ctx, rid, input));
  }
  deleteRecipe(userId: string, id: string) {
    const rid = parseId(id, 'recipe_id');
    return this.tx(userId, (tx, ctx) => archiveRecipe(tx, ctx, rid));
  }

  // hydration
  hydration(userId: string, q: QueryInput): Promise<HydrationView> {
    const date = one(q, 'date');
    return this.tx(userId, async (tx, _c, now) => hydrationView(await getHydrationDay(tx, date ? parseInput(LocalDate, date) : todayFor(await getProfileInfo(tx), now))), true);
  }
  logHydration(userId: string, raw: RawInput): Promise<HydrationView> {
    const input = parseInput(HydrationInput, normalizeHydration(raw));
    return this.tx(userId, async (tx, ctx, now) => hydrationView(await logHydration(tx, ctx, now, input)));
  }

  // goals
  goals(userId: string) {
    return this.tx(userId, (tx, _c, now) => getGoalOverview(tx, this.c.config, now), true);
  }
  createGoal(userId: string, raw: RawInput) {
    const input = parseInput(GoalCreateInput, normalizeGoalInput(raw));
    return this.tx(userId, (tx, ctx, now) => createGoal(tx, ctx, this.c.config, now, input));
  }
  decideGoal(userId: string, id: string, raw: RawInput) {
    const gid = parseId(id, 'goal_id');
    const input = parseInput(GoalDecisionInput, normalizeDecision(raw));
    return this.tx(userId, (tx, ctx) => decideGoal(tx, ctx, gid, input));
  }

  // training
  training(userId: string) {
    return this.tx(userId, (tx, _c, now) => getTrainingOverview(tx, now), true);
  }
  exercises(userId: string, q: QueryInput) {
    const input = parseInput(ExerciseSearchQuery, {
      q: one(q, 'q') ?? one(q, 'query'),
      movement_pattern: one(q, 'movement_pattern'),
      equipment: one(q, 'equipment'),
      limit: one(q, 'limit'),
    });
    return this.tx(userId, (tx) => searchExercises(tx, input), true);
  }
  createExercise(userId: string, raw: RawInput) {
    const input = parseInput(CustomExerciseInput, raw);
    return this.tx(userId, (tx, ctx) => createCustomExercise(tx, ctx, input));
  }
  getExercise(userId: string, id: string) {
    const exerciseId = parseId(id, 'exercise_id');
    return this.tx(userId, (tx) => getExercise(tx, exerciseId), true);
  }
  updateExercise(userId: string, id: string, raw: RawInput) {
    const exerciseId = parseId(id, 'exercise_id');
    const patch = parseInput(CustomExercisePatchInput, raw);
    return this.tx(userId, (tx, ctx) => updateCustomExercise(tx, ctx, exerciseId, patch));
  }
  archiveExercise(userId: string, id: string) {
    const exerciseId = parseId(id, 'exercise_id');
    return this.tx(userId, (tx, ctx) => archiveCustomExercise(tx, ctx, exerciseId));
  }
  createExerciseVariant(userId: string, id: string, raw: RawInput) {
    const exerciseId = parseId(id, 'exercise_id');
    const input = parseInput(ExerciseVariantInput, raw);
    return this.tx(userId, (tx, ctx) => createExerciseVariant(tx, ctx, exerciseId, input));
  }
  previousSets(userId: string, q: QueryInput) {
    const ids = parseInput(PreviousSetsInput, one(q, 'exercise_ids')?.split(',').map((value) => value.trim()));
    return this.tx(userId, (tx) => previousSets(tx, ids), true);
  }
  startWorkout(userId: string, raw: RawInput) {
    const input = parseInput(WorkoutStartInput, normalizeWorkoutStart(raw));
    return this.tx(userId, (tx, ctx, now) => startWorkout(tx, ctx, now, input));
  }
  workout(userId: string, id: string) {
    const sid = parseId(id, 'session_id');
    return this.tx(userId, async (tx) => ({ ...(await getSession(tx, sid)), adherence: await getWorkoutAdherence(tx, sid) }), true);
  }
  updateWorkoutSession(userId: string, id: string, raw: RawInput) {
    const sessionId = parseId(id, 'session_id');
    const patch = parseInput(WorkoutSessionPatchInput, raw);
    return this.tx(userId, (tx, ctx, now) => updateWorkoutSession(tx, ctx, now, sessionId, patch));
  }
  deleteWorkoutSession(userId: string, id: string) {
    const sessionId = parseId(id, 'session_id');
    return this.tx(userId, (tx, ctx) => deleteWorkoutSessions(tx, ctx, [sessionId]));
  }
  deleteWorkoutSessions(userId: string, raw: RawInput) {
    const { session_ids } = parseInput(z.strictObject({ session_ids: ActivityDeleteIds }), raw);
    return this.tx(userId, (tx, ctx) => deleteWorkoutSessions(tx, ctx, session_ids));
  }
  logSets(userId: string, id: string, raw: RawInput) {
    const sid = parseId(id, 'session_id');
    const input = parseInput(LogSetsInput, raw);
    return this.tx(userId, (tx, ctx, now) => logSets(tx, ctx, now, sid, input));
  }
  updateSet(userId: string, id: string, setId: string, raw: RawInput) {
    const sid = parseId(id, 'session_id');
    const set = parseId(setId, 'set_id');
    const input = parseInput(WorkoutSetPatchInput, raw);
    return this.tx(userId, (tx, ctx, now) => updateSet(tx, ctx, now, sid, set, input));
  }
  saveWorkoutTemplate(userId: string, id: string, raw: RawInput) {
    const sid = parseId(id, 'session_id');
    const input = parseInput(SaveWorkoutTemplateInput, raw);
    return this.tx(userId, (tx, ctx, now) => saveWorkoutTemplate(tx, ctx, now, sid, input));
  }
  deleteSet(userId: string, id: string, setId: string) {
    const sid = parseId(id, 'session_id');
    const set = parseId(setId, 'set_id');
    return this.tx(userId, (tx, ctx) => deleteSets(tx, ctx, sid, [set]));
  }
  finishWorkout(userId: string, id: string, raw: RawInput) {
    const sid = parseId(id, 'session_id');
    const input = parseInput(FinishInput, raw ?? {});
    return this.tx(userId, (tx, ctx, now) => finishWorkout(tx, ctx, now, sid, input));
  }
  listTemplates(userId: string) {
    return this.tx(userId, async (tx) => {
      const templates = await listTemplates(tx);
      return { active_id: templates.find((template) => template.is_active)?.id ?? null, templates, presets: listProgramPresets() };
    }, true);
  }
  getTemplate(userId: string, id: string) {
    const tid = parseId(id, 'template_id');
    return this.tx(userId, (tx) => getTemplate(tx, tid), true);
  }
  createTemplate(userId: string, raw: RawInput) {
    if (isRecord(raw) && typeof raw.preset_id === 'string') {
      const { preset_id, ...options } = parseInput(InstallProgramPresetInput, raw);
      return this.tx(userId, (tx, ctx, now) => installProgramPreset(tx, ctx, now, preset_id, options));
    }
    const input = parseInput(TemplateInput, raw);
    return this.tx(userId, (tx, ctx, now) => createTemplate(tx, ctx, now, input));
  }
  updateTemplate(userId: string, id: string | null, raw: RawInput) {
    const tid = parseId(id ?? (isRecord(raw) && typeof raw.id === 'string' ? raw.id : null), 'template_id');
    const input = parseInput(TemplatePatchInput, raw);
    return this.tx(userId, (tx, ctx, now) => updateTemplate(tx, ctx, tid, input, now));
  }
  archiveTemplate(userId: string, id: string) {
    const tid = parseId(id, 'template_id');
    return this.tx(userId, async (tx, ctx) => {
      await archiveTemplate(tx, ctx, tid);
      return { archived: true as const, template_id: tid };
    });
  }

  // cardio
  cardio(userId: string, q: QueryInput) {
    const input = parseInput(CardioQuery, { from: one(q, 'from'), to: one(q, 'to'), activity_type: one(q, 'activity_type'), limit: one(q, 'limit') });
    return this.tx(userId, (tx, _c, now) => getCardioOverview(tx, now, input), true);
  }
  logCardio(userId: string, raw: RawInput) {
    const input = parseInput(CardioInput, raw);
    return this.tx(userId, (tx, ctx, now) => logCardio(tx, ctx, now, input));
  }
  deleteCardio(userId: string, id: string) {
    const cid = parseId(id, 'cardio_activity_id');
    return this.tx(userId, (tx, ctx) => deleteCardio(tx, ctx, cid));
  }
  updateCardio(userId: string, id: string, raw: RawInput) {
    const activityId = parseId(id, 'cardio_activity_id');
    const patch = parseInput(CardioPatchInput, raw);
    return this.tx(userId, (tx, ctx, now) => updateCardio(tx, ctx, now, activityId, patch));
  }
  deleteCardioBulk(userId: string, raw: RawInput) {
    const { ids } = parseInput(z.strictObject({ ids: ActivityDeleteIds }), raw);
    return this.tx(userId, (tx, ctx) => deleteCardioBulk(tx, ctx, ids));
  }

  // progress / body
  progress(userId: string, q: QueryInput) {
    const input = parseInput(ProgressQueryCompat, { from: one(q, 'from'), to: one(q, 'to'), unit: one(q, 'unit'), days: one(q, 'days') });
    return this.tx(
      userId,
      async (tx, _c, now) => {
        const { days, ...rest } = input;
        if (days !== undefined && rest.from === undefined) {
          const to = rest.to ?? todayFor(await getProfileInfo(tx), now);
          return getProgressOverview(tx, now, { ...rest, to, from: addDays(to, -(days - 1)) });
        }
        return getProgressOverview(tx, now, rest);
      },
      true,
    );
  }
  logMeasurement(userId: string, raw: RawInput) {
    const input = parseInput(MeasurementInput, raw);
    return this.tx(userId, (tx, ctx, now) => logMeasurement(tx, ctx, now, input));
  }
  voidMeasurement(userId: string, id: string | null, q: QueryInput) {
    const input = parseInput(VoidQuery, { measurement_id: id ?? one(q, 'measurement_id'), reason: one(q, 'reason') });
    return this.tx(userId, (tx, ctx) => voidMeasurement(tx, ctx, input.measurement_id, input.reason));
  }

  // command / voice
  command(userId: string, raw: RawInput) {
    return runCommand(this.c.deps, this.ctx(userId), parseInput(CommandInput, raw));
  }
  confirm(userId: string, raw: RawInput) {
    return confirmCommand(this.c.deps, this.ctx(userId), parseInput(ConfirmInput, raw));
  }

  async transcribe(userId: string, audio: Blob | null, filename: string, durationSeconds?: number): Promise<TranscriptDto> {
    if (!audio || audio.size === 0) throw Errors.badRequest('audio file is required', 'audio');
    const { connection, egress } = await this.tx(userId, async (tx) => {
      const id = await defaultSttConnectionId(tx);
      let conn: ResolvedConnection | null = id ? await resolveConnection(tx, this.c.deps.keyring, id, this.c.config) : null;
      let base = conn;
      if (!conn) {
        // Opt-in: reuse a hosted OpenAI chat connection's key for Whisper when no dedicated STT model exists.
        const prefs = await readVoicePreferences(tx);
        const chatId = prefs.reuse_openai_audio ? await defaultConnectionId(tx, 'chat') : null;
        const chat = chatId ? await resolveConnection(tx, this.c.deps.keyring, chatId, this.c.config) : null;
        if (chat && isOpenAiAudioEligible(chat)) {
          base = chat;
          conn = { ...chat, model: OPENAI_REUSE_STT_MODEL };
        }
      }
      if (!conn || !base) throw new AppError('SOURCE_UNAVAILABLE', 'No speech-to-text model is configured. Use on-device dictation or add an STT model in Settings.', 422);
      if (!conn.isLocal && !(await hasGrantedConsent(tx, 'remote_stt', conn.id))) {
        throw new AppError('CONSENT_REQUIRED', 'Remote speech-to-text needs your consent first (Settings → Models).', 403, {
          details: { consent_type: 'remote_stt', connection_id: conn.id },
        });
      }
      return { connection: conn, egress: base };
    });
    try {
      // `egress` is the resolved original, carrying the caller's pinned egress profile for SSRF-checked fetches.
      const stt = new OpenAICompatibleSttAdapter({ connection, fetchFn: modelFetch(this.c.config, egress) });
      const r = await stt.transcribe({ audio, filename, ...(durationSeconds !== undefined ? { durationSeconds } : {}) });
      return { text: r.text, confidence: r.confidence, engine: connection.model, language: r.language ?? null };
    } catch (err) {
      if (err instanceof ProviderError) {
        if (err.code === 'AUDIO_TOO_LARGE') throw new AppError('VALIDATION_FAILED', err.message, 422, { field: 'audio' });
        throw Errors.sourceUnavailable(`Transcription failed (${err.code})`);
      }
      throw err;
    }
  }

  /**
   * `GET /api/v1/voice/capabilities` — what live voice calls can use for THIS user: their resolved chat / STT / TTS
   * connections (own, shared household, or instance-wide), consent state and `voice.*` preferences. Secret-free.
   */
  voiceCapabilities(userId: string): Promise<VoiceCapabilitiesDto> {
    return this.tx(
      userId,
      async (tx) => {
        const chatId = await defaultConnectionId(tx, 'chat');
        const sttId = await defaultConnectionId(tx, 'stt');
        const ttsId = await defaultConnectionId(tx, 'tts');
        const listed = await listModelConnections(tx);
        const find = (id: string | null) => (id ? (listed.find((c) => c.id === id) ?? null) : null);
        const chat = find(chatId);
        const stt = find(sttId);
        const tts = find(ttsId);
        const prefs = await readVoicePreferences(tx);
        const reusable = chat !== null && isOpenAiAudioEligible(chat);
        const sttSupport: VoiceSupport = stt ? 'dedicated' : reusable ? 'openai_reusable' : 'browser_only';
        const ttsSupport: VoiceSupport = tts ? 'dedicated' : reusable ? 'openai_reusable' : 'browser_only';
        const sttSubject = stt?.id ?? (reusable ? chat.id : null);
        const ttsSubject = tts?.id ?? (reusable ? chat.id : null);
        const consents = {
          remote_stt: await hasGrantedConsent(tx, 'remote_stt', sttSubject),
          tts: await hasGrantedConsent(tx, 'tts', ttsSubject),
        };
        return {
          has_chat: chat !== null,
          chat_provider_label: chat?.provider_label ?? null,
          chat_model_id: chat?.model_id ?? null,
          chat_display_name: chat?.display_name ?? null,
          stt_support: sttSupport,
          tts_support: ttsSupport,
          provider_note: voiceProviderNote({ chat, stt, tts, sttSupport, ttsSupport, reuse: prefs.reuse_openai_audio }),
          consents,
          preferences: prefs,
        };
      },
      true,
    );
  }

  /**
   * `POST /api/v1/voice/speak` — provider text-to-speech for a coach reply. Opt-in only: `voice.tts_mode` must be
   * `provider` (422 `TTS_DISABLED`), remote providers need the `tts` consent (403 `CONSENT_REQUIRED`). Uses the
   * dedicated TTS connection, else — when `voice.reuse_openai_audio` is on — the hosted OpenAI chat key with
   * `gpt-4o-mini-tts`. Markdown is stripped and the text capped at 1200 characters. Nothing is stored but an audit row.
   */
  async synthesizeSpeech(userId: string, text: string, voiceOverride?: string): Promise<{ audio: ArrayBuffer; contentType: string }> {
    const input = parseInput(SpeakInput, { text, ...(voiceOverride !== undefined ? { voice: voiceOverride } : {}) });
    const spoken = speechText(input.text);
    if (!spoken) throw Errors.badRequest('Nothing to say: the text is empty once formatting is removed', 'text');
    const plan = await this.tx(userId, async (tx, ctx) => {
      const prefs = await readVoicePreferences(tx);
      if (prefs.tts_mode !== 'provider') {
        throw new AppError('TTS_DISABLED', 'Provider voice is off. Choose “AI provider voice” in Settings → Voice to hear replies from your model.', 422, { field: 'voice.tts_mode' });
      }
      const ttsId = await defaultConnectionId(tx, 'tts');
      let conn: ResolvedConnection | null = ttsId ? await resolveConnection(tx, this.c.deps.keyring, ttsId, this.c.config) : null;
      let base = conn;
      let reused = false;
      if (!conn && prefs.reuse_openai_audio) {
        const chatId = await defaultConnectionId(tx, 'chat');
        const chat = chatId ? await resolveConnection(tx, this.c.deps.keyring, chatId, this.c.config) : null;
        if (chat && isOpenAiAudioEligible(chat)) {
          base = chat;
          conn = { ...chat, model: OPENAI_REUSE_TTS_MODEL };
          reused = true;
        }
      }
      if (!conn || !base) {
        throw new AppError('SOURCE_UNAVAILABLE', 'No text-to-speech model is available. Add a TTS model in Settings → Models, turn on “Reuse OpenAI for audio”, or use browser voice.', 422);
      }
      if (!conn.isLocal && !(await hasGrantedConsent(tx, 'tts', conn.id))) {
        throw new AppError('CONSENT_REQUIRED', 'Spoken replies from a remote provider need your consent first.', 403, {
          details: { consent_type: 'tts', connection_id: conn.id },
        });
      }
      await audit(tx, ctx, {
        action: 'voice.tts', entityType: 'model_connection', entityId: conn.id,
        metadata: { chars: spoken.length, model: conn.model, reused_openai_chat: reused, data_egress: conn.isLocal ? 'local_network' : 'remote_third_party' },
      });
      return { conn, base, voice: input.voice ?? prefs.voice_name };
    });
    try {
      const tts = new OpenAICompatibleTtsAdapter({ connection: plan.conn, fetchFn: modelFetch(this.c.config, plan.base), enabled: true, voice: plan.voice });
      return await tts.synthesize(spoken, AbortSignal.timeout(60_000), 'mp3');
    } catch (err) {
      if (err instanceof ProviderError) throw Errors.sourceUnavailable(`Speech synthesis failed (${err.code})`);
      throw err;
    }
  }

  // household profiles (session-scoped: the household comes from the decrypted cookie, never the request body)
  householdProfiles(session: HouseholdSession): Promise<HouseholdProfilesDto> {
    return this.c.auth.listHouseholdProfiles(session);
  }
  createHouseholdProfile(session: HouseholdSession, raw: RawInput): Promise<HouseholdProfileSummary> {
    return this.c.auth.createHouseholdProfile(session, parseInput(HouseholdProfileCreateInput, raw));
  }
  /** Returns the new session for the switched-to profile; the route sets the cookie. */
  switchHouseholdProfile(session: HouseholdSession, raw: RawInput): Promise<SessionIssue> {
    const { user_id } = parseInput(HouseholdSwitchInput, raw);
    return this.c.auth.switchHouseholdProfile(session, user_id);
  }
  updateHouseholdProfile(session: HouseholdSession, id: string, raw: RawInput) {
    const uid = parseId(id, 'id');
    return this.c.auth.updateHouseholdProfile(session, uid, parseInput(HouseholdProfilePatchInput, raw));
  }
  removeHouseholdProfile(session: HouseholdSession, id: string) {
    const uid = parseId(id, 'id');
    return this.c.auth.updateHouseholdProfile(session, uid, { remove: true });
  }

  /**
   * `POST /api/v1/vision/analyze` (multipart: `image` file + optional `kind`, `note`). Bytes stay in memory for the
   * one provider request; nothing about the image is persisted beyond an audit row (size, type, model, egress).
   */
  async analyzeVision(userId: string, image: Blob | null, fields: { kind?: unknown; note?: unknown } = {}): Promise<VisionAnalyzeResultDto> {
    if (!image || image.size === 0) throw Errors.badRequest('image file is required', 'image');
    if (image.size > 5 * 1024 * 1024) throw Errors.badRequest('Image is larger than 5 MB. Resize or crop it and try again.', 'image', { max_bytes: 5 * 1024 * 1024 });
    const input = parseInput(VisionAnalyzeInput, {
      ...(typeof fields.kind === 'string' && fields.kind !== '' ? { kind: fields.kind } : {}),
      ...(typeof fields.note === 'string' && fields.note.trim() !== '' ? { note: fields.note } : {}),
    });
    const bytes = new Uint8Array(await image.arrayBuffer());
    return analyzeVision(this.c.deps, this.ctx(userId), { bytes, declaredType: image.type || null, input }, this.opts.visionProvider);
  }

  // calendar
  calendar(userId: string, q: QueryInput): Promise<CalendarSummaryDto> {
    const month = one(q, 'month');
    return this.tx(userId, (tx, _c, now) => calendarMonth(tx, now, month && month !== '' ? month : undefined), true);
  }

  // consents (AI data egress)
  consents(userId: string): Promise<ConsentStatusDto[]> {
    return this.tx(userId, (tx) => listConsents(tx), true);
  }
  updateConsent(userId: string, raw: RawInput): Promise<ConsentStatusDto[]> {
    const input = parseInput(UpdateConsentSchema, raw);
    return this.tx(userId, (tx, ctx) => updateConsent(tx, ctx, input));
  }

  // account self-service
  /** Returns a fresh session (the epoch bump signs out every other device); the route sets the cookie. */
  changePassword(userId: string, raw: RawInput): Promise<SessionIssue> {
    const input = parseInput(ChangePasswordSchema, raw);
    return this.c.auth.changePassword(userId, input.current_password, input.new_password);
  }
  async updateAccount(userId: string, raw: RawInput): Promise<SessionUserDto> {
    const input = parseInput(UpdateAccountSchema, raw);
    return toSessionUser(await this.c.auth.updateAccount(userId, input));
  }

  // activity / inbox / undo
  activity(userId: string, q: QueryInput) {
    const input = parseInput(ActivityQuery, { limit: one(q, 'limit'), before: one(q, 'before'), channel: one(q, 'channel'), entity_type: one(q, 'entity_type'), date: one(q, 'date') });
    return this.tx(userId, (tx, _c, now) => listActivity(tx, now, input), true);
  }
  inbox(userId: string, q: QueryInput) {
    const includeClosed = one(q, 'include_closed') === 'true';
    return this.tx(userId, (tx, _c, now) => listInbox(tx, now, { includeClosed }), true);
  }
  actOnInbox(userId: string, id: string, raw: RawInput) {
    const nid = parseId(id, 'inbox_item_id');
    const input = parseInput(InboxActInput, normalizeInboxAct(raw));
    return this.tx(userId, (tx, ctx, now) =>
      actOnInbox(tx, ctx, now, nid, input, {
        confirmTool: (t, invocationId, decision) => decideInvocation(this.c.deps, t, ctx, invocationId, decision),
      }),
    );
  }
  undo(userId: string, raw: RawInput) {
    const input = parseInput(UndoRequest, raw);
    return this.tx(userId, (tx, ctx, now) => executeUndo(tx, ctx, now, input));
  }

  // settings / models / MCP clients
  settings(userId: string) {
    return this.tx(userId, (tx) => getSettings(tx, this.c.config), true);
  }
  updateSettings(userId: string, raw: RawInput) {
    const input = parseInput(SettingsPatchInput, raw);
    return this.tx(userId, (tx, ctx, now) => updateSettings(tx, ctx, now, this.c.config, input));
  }
  /** `PATCH /api/v1/settings/profile` — the body IS the profile patch (incl. `onboarding_completed_at`). */
  updateProfile(userId: string, raw: RawInput) {
    const profile = parseInput(ProfilePatchInput, raw);
    return this.tx(userId, (tx, ctx, now) => updateSettings(tx, ctx, now, this.c.config, { profile }));
  }
  models(userId: string) {
    return this.tx(userId, (tx) => listModelConnections(tx), true);
  }
  createModel(userId: string, raw: RawInput) {
    const input = parseInput(ModelConnectionUpsertDto, raw);
    if (input.scope === 'instance') {
      const ctx = this.ctx(userId);
      return withInstanceModelWrite(this.c.db, ctx, (tx) => createModelConnection(tx, ctx, this.c.config, this.c.deps.keyring, input));
    }
    return this.tx(userId, (tx, ctx) => createModelConnection(tx, ctx, this.c.config, this.c.deps.keyring, input));
  }
  async updateModel(userId: string, id: string, raw: RawInput) {
    const mid = parseId(id, 'id');
    const input = parseInput(ModelConnectionPatchDto, raw);
    const scope = await this.tx(userId, (tx) => modelMutationScope(tx, mid), true);
    if (input.scope !== undefined && input.scope !== scope) throw Errors.validation('Model scope cannot be changed', 'scope');
    if (scope === 'instance') {
      const ctx = this.ctx(userId);
      return withInstanceModelWrite(this.c.db, ctx, (tx) => updateModelConnection(tx, ctx, mid, input));
    }
    return this.tx(userId, (tx, ctx) => updateModelConnection(tx, ctx, mid, input));
  }
  async deleteModel(userId: string, id: string | null, q: QueryInput = {}) {
    const mid = parseId(id ?? one(q, 'id'), 'id');
    const scope = await this.tx(userId, (tx) => modelMutationScope(tx, mid), true);
    if (scope === 'instance') {
      const ctx = this.ctx(userId);
      return withInstanceModelWrite(this.c.db, ctx, (tx) => deleteModelConnection(tx, ctx, mid));
    }
    return this.tx(userId, (tx, ctx) => deleteModelConnection(tx, ctx, mid));
  }
  async probeModel(userId: string, id: string) {
    const mid = parseId(id, 'id');
    const { scope, conn } = await this.tx(userId, async (tx) => ({
      scope: await modelMutationScope(tx, mid),
      conn: await resolveConnection(tx, this.c.deps.keyring, mid, this.c.config),
    }), true);
    const started = Date.now();
    const result = await runProbe(this.c.config, conn);
    const latency = Date.now() - started;
    const ctx = this.ctx(userId);
    const outcome = scope === 'instance'
      ? await withInstanceModelWrite(this.c.db, ctx, (tx) => recordProbe(tx, ctx, mid, result))
      : await this.tx(userId, (tx) => recordProbe(tx, ctx, mid, result));
    return {
      compatibility_tier: outcome.connection.compatibility_tier,
      ok: result.ok,
      latency_ms: latency,
      message: result.ok ? `Mode: ${result.mode}` : result.errors.slice(0, 3).join('; ') || 'Probe failed',
      mode: result.mode,
      checks: result.checks,
      capabilities: outcome.probe.capabilities,
      connection: outcome.connection,
    };
  }
  mcpClients(userId: string) {
    return this.tx(userId, (tx) => listMcpClients(tx), true);
  }
  revokeMcpClient(userId: string, id: string | null, q: QueryInput = {}) {
    const cid = parseId(id ?? one(q, 'id'), 'id');
    return this.tx(userId, (tx, ctx) => revokeMcpClient(tx, ctx, cid));
  }

  // export
  exportCsv(userId: string, q: QueryInput) {
    const input = parseInput(ExportQuery, { kind: one(q, 'kind'), from: one(q, 'from'), to: one(q, 'to') });
    return this.tx(userId, (tx, ctx) => exportCsv(tx, ctx, input));
  }
  exportJson(userId: string, q: QueryInput) {
    const input = parseInput(z.object({ from: LocalDate.optional(), to: LocalDate.optional() }), { from: one(q, 'from'), to: one(q, 'to') });
    return this.tx(userId, (tx, ctx, now) => exportJson(tx, ctx, this.c.config, now, input));
  }
}

function withIdem(raw: unknown, key: string | undefined): unknown {
  if (!key || !isRecord(raw) || raw.idempotency_key !== undefined) return raw;
  return /^[A-Za-z0-9_-]{16,128}$/.test(key) ? { ...raw, idempotency_key: key } : raw;
}
