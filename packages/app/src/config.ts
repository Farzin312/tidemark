/**
 * Instance configuration resolved from the environment (root `.env` in development).
 * Secrets never leave this package: callers receive derived keys / keyrings, not raw env values.
 */
import { loadRootEnv } from '@cadence/db';

export type AppEnv = 'development' | 'staging' | 'production';

export interface AppConfig {
  /** Deployment tier: `CADENCE_ENV` → `VERCEL_ENV` (preview → staging) → `NODE_ENV`. Drives fail-closed defaults. */
  readonly appEnv: AppEnv;
  readonly mode: 'single_user' | 'multi_user';
  readonly publicUrl: string;
  readonly nodeEnv: string | undefined;
  readonly databaseUrl: string | undefined;
  readonly masterKeyB64: string | undefined;
  readonly sessionSecret: string | undefined;
  readonly setupToken: string | undefined;
  readonly offEnabled: boolean;
  readonly offUserAgent: string;
  readonly usdaApiKey: string | undefined;
  readonly allowPrivateModelHosts: boolean;
  /**
   * One-click demo sign-in. Defaults ON only in `development`; unconditionally OFF in `production` even if
   * `CADENCE_DEMO_LOGIN=true` is set; staging defaults OFF (explicit `CADENCE_DEMO_LOGIN=true` opt-in).
   */
  readonly demoLoginEnabled: boolean;
  /** Google OAuth 2.0 web client (per environment). Google sign-in is enabled only when both are set. */
  readonly googleClientId: string | undefined;
  readonly googleClientSecret: string | undefined;
  /** multi_user only: let any verified Google account self-register as a `member` without an invitation. */
  readonly googleOpenSignup: boolean;
  readonly version: string;
}

export const APP_VERSION = '0.1.0';

function bool(v: string | undefined, fallback: boolean): boolean {
  if (v === undefined || v === '') return fallback;
  return /^(1|true|yes|on)$/i.test(v.trim());
}

/** `CADENCE_ENV` (development/dev, staging/preview, production/prod) → `VERCEL_ENV` → `NODE_ENV`. */
export function resolveAppEnv(env: Readonly<Record<string, string | undefined>> = process.env): AppEnv {
  const explicit = env.CADENCE_ENV?.trim().toLowerCase();
  if (explicit === 'development' || explicit === 'dev') return 'development';
  if (explicit === 'staging' || explicit === 'preview') return 'staging';
  if (explicit === 'production' || explicit === 'prod') return 'production';
  const vercel = env.VERCEL_ENV?.trim().toLowerCase();
  if (vercel === 'production') return 'production';
  if (vercel === 'preview') return 'staging';
  if (vercel === 'development') return 'development';
  return env.NODE_ENV === 'production' ? 'production' : 'development';
}

/** Template placeholders (`REPLACE_WITH_…`, `CHANGE_ME…`) copied from `.env.*.example` are treated as unset. */
const PLACEHOLDER_RE = /^(REPLACE_WITH_|CHANGE_ME)/i;

function nonEmpty(v: string | undefined): string | undefined {
  const t = v?.trim();
  return t && !PLACEHOLDER_RE.test(t) ? t : undefined;
}

export function loadConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  loadRootEnv();
  const env = process.env;
  const nodeEnv = env.NODE_ENV;
  const appEnv = overrides.appEnv ?? resolveAppEnv(env);
  const base: AppConfig = {
    appEnv,
    mode: env.CADENCE_MODE === 'multi_user' ? 'multi_user' : 'single_user',
    publicUrl: (env.CADENCE_PUBLIC_URL ?? (env.VERCEL_URL ? `https://${env.VERCEL_URL}` : 'http://localhost:3000')).replace(/\/+$/, ''),
    nodeEnv,
    databaseUrl: env.DATABASE_URL,
    masterKeyB64: env.CADENCE_MASTER_KEY,
    sessionSecret: env.CADENCE_SESSION_SECRET,
    setupToken: nonEmpty(env.CADENCE_SETUP_TOKEN),
    offEnabled: bool(env.CADENCE_OFF_ENABLED, false),
    offUserAgent: env.CADENCE_OFF_USER_AGENT ?? 'Cadence/0.1.0 (local@cadence.invalid)',
    usdaApiKey: env.USDA_FDC_API_KEY || undefined,
    allowPrivateModelHosts: bool(env.CADENCE_ALLOW_PRIVATE_MODEL_HOSTS, false),
    demoLoginEnabled: appEnv === 'production' ? false : bool(env.CADENCE_DEMO_LOGIN, appEnv === 'development'),
    googleClientId: nonEmpty(env.GOOGLE_CLIENT_ID),
    googleClientSecret: nonEmpty(env.GOOGLE_CLIENT_SECRET),
    googleOpenSignup: bool(env.CADENCE_GOOGLE_OPEN_SIGNUP, false),
    version: APP_VERSION,
  };
  return { ...base, ...overrides };
}
