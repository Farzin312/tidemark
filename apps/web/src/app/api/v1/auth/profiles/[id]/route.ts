import { authed, readJson } from '../../../../../../server/http';

export const dynamic = 'force-dynamic';

type Session = { user: { id: string }; householdOwnerId?: string | null; householdOwnerEpoch?: number | null };
const householdOf = (s: Session) => ({ userId: s.user.id, householdOwnerId: s.householdOwnerId ?? null, householdOwnerEpoch: s.householdOwnerEpoch ?? null });

/** Household owner only: `{ display_name?, sex?, mascot_gender?, remove? }` for a linked managed profile. */
export const PATCH = authed<{ id: string }>(async ({ api, session, params, req }) => api.updateHouseholdProfile(householdOf(session), params.id, await readJson(req)));

/** Household owner only: unlink a managed profile (passwordless profiles are disabled and signed out everywhere). */
export const DELETE = authed<{ id: string }>(async ({ api, session, params }) => api.removeHouseholdProfile(householdOf(session), params.id));
