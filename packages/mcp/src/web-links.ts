/**
 * Canonical Tidemark web URLs and deep links shared by MCP discovery (RFC 9728 `resource_documentation`),
 * server `instructions`, and tool receipts. Every link is derived from the public base URL only (no query secrets,
 * credentials or session data), so it is safe to hand to external MCP clients and LLM prompts.
 */
import { canonicalizeResourceUri } from './oauth/metadata';

/** App routes an assistant may point the user to (relative to the public base URL). */
export const TIDEMARK_WEB_ROUTES = {
  today: '/',
  nutrition: '/nutrition',
  training: '/training',
  goals: '/goals',
  progress: '/progress',
  activity: '/activity',
  settings_apps: '/settings#apps',
} as const;

export type TidemarkWebRoute = keyof typeof TIDEMARK_WEB_ROUTES;

const LOCAL_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Canonical base URL (lower-case scheme/host, no trailing slash, no query/fragment/credentials), or null. */
export function canonicalWebBase(publicUrl: string | null | undefined): string | null {
  if (!publicUrl) return null;
  return canonicalizeResourceUri(publicUrl);
}

/** Relative deep link; `nutrition` accepts an optional `YYYY-MM-DD` day. Invalid dates are dropped, never echoed. */
export function webPath(route: TidemarkWebRoute, opts: { date?: string | null } = {}): string {
  const base = TIDEMARK_WEB_ROUTES[route];
  if (route === 'nutrition' && opts.date && LOCAL_DATE.test(opts.date)) return `${base}?date=${opts.date}`;
  return base;
}

/** Absolute deep link when a valid public URL is configured, else the relative path. */
export function webUrl(publicUrl: string | null | undefined, route: TidemarkWebRoute, opts: { date?: string | null } = {}): string {
  const base = canonicalWebBase(publicUrl);
  return `${base ?? ''}${webPath(route, opts)}`;
}

/** RFC 9728 `resource_documentation`: where a user manages connected apps (MCP clients) in Tidemark. */
export function mcpResourceDocumentationUrl(publicUrl: string): string | undefined {
  const base = canonicalWebBase(publicUrl);
  return base ? `${base}${TIDEMARK_WEB_ROUTES.settings_apps}` : undefined;
}

/** One instruction sentence listing deep links (absolute when `publicUrl` is valid). */
export function webLinksInstruction(publicUrl?: string | null): string {
  const base = canonicalWebBase(publicUrl) ?? '';
  const links = [
    `${base}/nutrition?date=YYYY-MM-DD (food diary)`,
    `${base}/training (workouts and programs)`,
    `${base}/goals`,
    `${base}/progress`,
    `${base}/activity (approvals and history)`,
    `${base}/settings#apps (connected apps)`,
  ];
  return `${base ? `The Tidemark web app is ${base}. ` : ''}Deep links: ${links.join(', ')}. Receipts may include web_url; share it instead of inventing links.`;
}
