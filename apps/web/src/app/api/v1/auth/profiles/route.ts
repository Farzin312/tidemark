import { authed, readJson } from '../../../../../server/http';

export const dynamic = 'force-dynamic';

/**
 * Linked household profiles. `GET` lists what this session may switch between — a standalone member / admin session
 * (no household claim in its sealed cookie) only ever sees itself with `can_switch: false`. `POST` (household owner
 * only) creates a passwordless managed profile `{ display_name, sex?, mascot_gender?, unit_system? }`.
 */
export const GET = authed(async ({ api, session }) => api.householdProfiles(householdOf(session)));

export const POST = authed(async ({ api, session, req }) => api.createHouseholdProfile(householdOf(session), await readJson(req)), {
  status: 201,
  limit: 'auth:account',
});

function householdOf(session: { user: { id: string }; householdOwnerId?: string | null; householdOwnerEpoch?: number | null }) {
  return { userId: session.user.id, householdOwnerId: session.householdOwnerId ?? null, householdOwnerEpoch: session.householdOwnerEpoch ?? null };
}
