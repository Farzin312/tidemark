/**
 * Server-side loader for the public auth capabilities shown on `/login` and `/setup`.
 * Fails CLOSED: if the status cannot be read, nothing optional is offered (no demo, no Google, no owner setup).
 * Server-only — imports the app container. Never import this from a client component.
 */
import type { AuthStatusDto } from '../../../lib/client/api';
import * as serverContainer from '../../../server/container';

export const CLOSED_AUTH_STATUS: AuthStatusDto = {
  env: 'production',
  mode: 'multi_user',
  demo_login_enabled: false,
  google_auth_enabled: false,
  has_owner: true,
  registration_mode: 'invite_only',
  setup_token_required: true,
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Field-by-field validation: anything missing or malformed takes its closed default. */
export function normalizeAuthStatus(raw: unknown): AuthStatusDto {
  const r = isRecord(raw) && raw.ok === true && isRecord(raw.data) ? raw.data : raw;
  if (!isRecord(r)) return CLOSED_AUTH_STATUS;
  const env = r.env === 'development' || r.env === 'staging' ? r.env : 'production';
  const registration = r.registration_mode === 'initial_owner' || r.registration_mode === 'closed' ? r.registration_mode : 'invite_only';
  return {
    env,
    mode: r.mode === 'single_user' ? 'single_user' : 'multi_user',
    demo_login_enabled: env !== 'production' && r.demo_login_enabled === true,
    google_auth_enabled: r.google_auth_enabled === true,
    has_owner: r.has_owner !== false,
    registration_mode: registration,
    setup_token_required: r.setup_token_required !== false,
  };
}

type StatusSource = { authStatus?: () => Promise<unknown> } | null | undefined;

export async function loadAuthStatus(): Promise<AuthStatusDto> {
  try {
    const mod = serverContainer as unknown as { getContainer?: () => unknown; getApi?: () => unknown };
    const container = mod.getContainer?.();
    const candidates: StatusSource[] = [isRecord(container) ? (container.api as StatusSource) : null, mod.getApi?.() as StatusSource];
    for (const source of candidates) {
      if (source && typeof source.authStatus === 'function') return normalizeAuthStatus(await source.authStatus());
    }
    return CLOSED_AUTH_STATUS;
  } catch {
    return CLOSED_AUTH_STATUS;
  }
}
