import { parseInput, RegisterInput, toSessionUser } from '@cadence/app';
import { getContainer } from '../../../../../server/container';
import { open, ok, readJson, setSessionCookie } from '../../../../../server/http';

/** First-owner setup or invite redemption (`invite_token`); 10 / 15 min per client IP. */
export const POST = open(
  async ({ req }) => {
    const input = parseInput(RegisterInput, await readJson(req));
    const issue = await getContainer().auth.registerUser(input);
    const res = ok(toSessionUser(issue.user), 201);
    setSessionCookie(res, issue);
    return res;
  },
  { limit: 'auth:register' },
);
