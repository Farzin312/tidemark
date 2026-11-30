import { z } from 'zod/v4';
import { parseInput } from '@cadence/app';
import { getContainer } from '../../../../../server/container';
import { clearSessionCookie, currentSession, open, ok, readJson } from '../../../../../server/http';

const LogoutInput = z.object({ everywhere: z.boolean().optional() });

/**
 * Sign out. Always expires the `cadence_session` cookie (Max-Age=0). With `{ "everywhere": true }` it also bumps
 * `users.session_epoch`, which immediately invalidates every other session cookie for this account.
 */
export const POST = open(async ({ req }) => {
  const input = parseInput(LogoutInput, await readJson(req));
  const everywhere = input.everywhere === true;
  const session = await currentSession(req);
  if (session) await getContainer().auth.logoutSession(session.user.id, { everywhere });
  const res = ok({ signed_out: true, everywhere: everywhere && session !== null });
  clearSessionCookie(res);
  return res;
});
