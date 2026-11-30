/**
 * Instance configuration resolved from the environment (root `.env` in development).
 * Secrets never leave this package: callers receive derived keys / keyrings, not raw env values.
 */
import { loadRootEnv } from '@cadence/db';

export interface AppConfig {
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
  /** One-click demo owner sign-in (dev / demo instances only). */
  readonly demoLoginEnabled: boolean;
  readonly version: string;
}

export const APP_VERSION = '0.1.0';

function bool(v: string | undefined, fallback: boolean): boolean {
  if (v === undefined || v === '') return fallback;
  return /^(1|true|yes|on)$/i.test(v.trim());
}

export function loadConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  loadRootEnv();
  const env = process.env;
  const nodeEnv = env.NODE_ENV;
  const base: AppConfig = {
    mode: env.CADENCE_MODE === 'multi_user' ? 'multi_user' : 'single_user',
    publicUrl: (env.CADENCE_PUBLIC_URL ?? 'http://localhost:3000').replace(/\/+$/, ''),
    nodeEnv,
    databaseUrl: env.DATABASE_URL,
    masterKeyB64: env.CADENCE_MASTER_KEY,
    sessionSecret: env.CADENCE_SESSION_SECRET,
    setupToken: env.CADENCE_SETUP_TOKEN,
    offEnabled: bool(env.CADENCE_OFF_ENABLED, false),
    offUserAgent: env.CADENCE_OFF_USER_AGENT ?? 'Cadence/0.1.0 (local@cadence.invalid)',
    usdaApiKey: env.USDA_FDC_API_KEY || undefined,
    allowPrivateModelHosts: bool(env.CADENCE_ALLOW_PRIVATE_MODEL_HOSTS, false),
    demoLoginEnabled: bool(env.CADENCE_DEMO_LOGIN, nodeEnv !== 'production'),
    version: APP_VERSION,
  };
  return { ...base, ...overrides };
}
