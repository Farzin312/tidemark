/** Least-privilege OAuth scopes (04 §3). */
import { z } from 'zod/v4';

export const SCOPES = [
  'nutrition:read',
  'nutrition:write',
  'training:read',
  'training:write',
  'metrics:read',
  'metrics:write',
  'goals:read',
  'goals:write',
  'profile:read',
] as const;

export const Scope = z.enum(SCOPES);
export type Scope = z.infer<typeof Scope>;

export const SCOPE_DESCRIPTIONS: Readonly<Record<Scope, string>> = {
  'nutrition:read': 'Foods catalogue, diary reads, nutrition totals',
  'nutrition:write': 'Meal previews, commits, revisions, undo; food-alias proposals',
  'training:read': 'Exercise catalogue, sessions, sets, PRs, schedule, cardio',
  'training:write': 'Start, log and finish workouts; log cardio',
  'metrics:read': 'Body measurements, trends, TDEE estimate',
  'metrics:write': 'Log or void body measurements',
  'goals:read': 'Active goals and pending proposals',
  'goals:write': 'Create goal proposals only (never activates)',
  'profile:read': 'Units, timezone, display and coaching preferences, food aliases list',
};

export const WRITE_SCOPES: ReadonlySet<Scope> = new Set<Scope>([
  'nutrition:write',
  'training:write',
  'metrics:write',
  'goals:write',
]);

/** A PWA session grants every user scope (02 §3.1). */
export const ALL_SCOPES: ReadonlySet<Scope> = new Set<Scope>(SCOPES);

export function isScope(value: string): value is Scope {
  return (SCOPES as readonly string[]).includes(value);
}

/** Parse a space-delimited OAuth scope string, dropping unknown scopes. */
export function parseScopeString(value: string | null | undefined): Scope[] {
  if (!value) return [];
  const out: Scope[] = [];
  for (const part of value.split(/\s+/)) {
    if (part && isScope(part) && !out.includes(part)) out.push(part);
  }
  return out;
}

export function hasAllScopes(granted: ReadonlySet<Scope> | readonly Scope[], required: readonly Scope[]): boolean {
  const set = granted instanceof Set ? granted : new Set(granted as readonly Scope[]);
  return required.every((s) => set.has(s));
}

export function hasAnyScope(granted: ReadonlySet<Scope> | readonly Scope[], candidates: readonly Scope[]): boolean {
  const set = granted instanceof Set ? granted : new Set(granted as readonly Scope[]);
  return candidates.some((s) => set.has(s));
}
