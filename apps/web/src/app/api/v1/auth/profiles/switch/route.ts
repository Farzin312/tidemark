import { toSessionUser } from '@cadence/app';
import { authed, ok, readJson, setSessionCookie } from '../../../../../../server/http';

export const dynamic = 'force-dynamic';

/**
 * Switch this household session to another linked profile (or back to the owner): `{ user_id }`. The household is
 * taken from the sealed cookie, never the body; the response carries a fresh cookie for the target profile.
 */
export const POST = authed(async ({ api, session, req }) => {
  const issue = await api.switchHouseholdProfile(
    { userId: session.user.id, householdOwnerId: session.householdOwnerId ?? null, householdOwnerEpoch: session.householdOwnerEpoch ?? null },
    await readJson(req),
  );
  const res = ok({ user: toSessionUser(issue.user), active_user_id: issue.user.id });
  setSessionCookie(res, issue);
  return res;
});
