/**
 * @cadence/app — authenticated application services. The only package that touches `@cadence/db` and
 * `@cadence/crypto`; the web app imports this barrel and nothing deeper.
 */
export const PACKAGE_NAME = '@cadence/app';

export { APP_VERSION, loadConfig, type AppConfig } from './config';
export { AppError, Errors, toAppError, type AppErrorOptions } from './errors';
export { userCtx, uuidv7, type ActorContext, type AppDeps } from './core';
export { AuthService, InviteInput, LoginInput, RegisterInput, type CurrentUser, type InviteSummary, type ResolvedSession, type SessionIssue } from './auth';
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
export { runTool, decideInvocation, type ToolResult, type ToolRunOptions } from './services/tools';
export { ODBL_NOTICE } from './services/activity-settings-export';
