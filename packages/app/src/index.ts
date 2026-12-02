/**
 * @cadence/app — authenticated application services. The only package that touches `@cadence/db` and
 * `@cadence/crypto`; the web app imports this barrel and nothing deeper.
 */
export const PACKAGE_NAME = '@cadence/app';

export { APP_VERSION, loadConfig, resolveAppEnv, type AppConfig, type AppEnv } from './config';
export { AppError, Errors, toAppError, type AppErrorOptions } from './errors';
export { userCtx, uuidv7, type ActorContext, type AppDeps } from './core';
export {
  AuthService,
  BOOTSTRAP_LOCK_KEY,
  InviteInput,
  LoginInput,
  NEW_USERNAME_PATTERN,
  RegisterInput,
  USERNAME_PATTERN,
  type AuthStatusDto,
  type CurrentUser,
  type InviteSummary,
  type ManagedUserSummary,
  type ResolvedSession,
  type SessionIssue,
} from './auth';
export {
  GOOGLE_CALLBACK_PATH,
  GoogleAuthError,
  GoogleAuthService,
  safeRelativePath,
  toGoogleAuthErrorCode,
  type GoogleAuthComplete,
  type GoogleAuthErrorCode,
  type GoogleAuthStart,
  type GoogleCookieOptions,
  type GoogleIdTokenVerifier,
} from './google-auth';
export { createAppContainer, defaultPoolMax, type AppContainer, type AppContainerOptions } from './container';
export { allowedRequestOrigins, assertSameOrigin, clientIpOf, errorResponse, isStateChangingMethod, requestSourceOrigin } from './http-guards';
export { type MaintenanceSweepResult } from './maintenance';
export {
  PgRateLimiter,
  RATE_LIMITS,
  rateLimitedError,
  rateLimitHeaders,
  rateLimitingDisabled,
  type RateLimitBucket,
  type RateLimitPolicy,
  type RateLimitResult,
} from './rate-limit';
export {
  CadenceApi,
  hydrationView,
  normalizeBulk,
  normalizeCustomFood,
  normalizeDayCompleteness,
  normalizeDecision,
  normalizeGoalInput,
  normalizeHydration,
  normalizeWorkoutStart,
  parseId,
  parseInput,
  toSessionUser,
  type CadenceApiOptions,
  type HydrationView,
  type SessionUserDto,
  type QueryInput,
  type TranscriptDto,
} from './api';
export { McpToolExecutor, PgOAuthStore, toMcpErrorCode } from './mcp/ports';
export {
  agentToolRegistry,
  COACH_MODES,
  CommandInput,
  ConfirmInput,
  createAgentDispatcher,
  parseCardio,
  parseMealDump,
  parseWorkoutLines,
  type CoachCard,
  type CoachMode,
  type CommandDeps,
  type CommandResponse,
  type StagedItem,
} from './services/command';
export { CustomFoodInput, CustomFoodPatchInput, FoodAliasInput, type FoodSearchHit, type FoodSearchResponse } from './services/foods';
export { CustomExerciseInput, CustomExercisePatchInput, ExerciseVariantInput } from './services/training';
export { runTool, decideInvocation, type ToolResult, type ToolRunOptions } from './services/tools';
export { ODBL_NOTICE } from './services/activity-settings-export';
export { hasGrantedConsent, listConsents, updateConsent, USER_MANAGED_CONSENTS } from './services/consents';
export { calendarMonth } from './services/calendar';
export { getHydrationDay, logHydration, HydrationInput, type HydrationDay, type HydrationEntry } from './services/hydration';
export { getStreaks } from './services/streaks';
export { getGamificationSummary, type GamificationPrefetch } from './services/gamification';
export {
  analyzeVision,
  extractJsonObject,
  NO_VISION_MODEL_MESSAGE,
  normalizeVisionOutput,
  sniffImageMime,
  validateImage,
  VISION_MAX_BYTES,
  VisionAnalyzeInput,
  visionSystemPrompt,
  type VisionProviderFactory,
} from './services/vision';
export { PROGRAM_PRESETS, getProgramPreset, installProgramPreset, listProgramPresets, type ProgramPreset } from './services/programs';
export type { WorkoutTemplateDto as WorkoutTemplate } from '@cadence/contracts';
