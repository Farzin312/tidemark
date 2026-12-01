import { clientIpOf, LoginInput, parseInput, toSessionUser } from '@cadence/app';
import { getContainer } from '../../../../../server/container';
import { open, ok, readJson, setSessionCookie } from '../../../../../server/http';

/**
 * Sign in with `{ identifier, password }` (email or username) or the legacy `{ email, password }`.
 * 15 attempts / 5 min per client IP (`auth:login:<ipHash>`), on top of the per-account 5-failure lockout.
 */
export const POST = open(
  async ({ req }) => {
    const input = parseInput(LoginInput, await readJson(req));
    const c = getContainer();
    const ipHash = Buffer.from(c.hashClientIp(clientIpOf(req)), 'hex');
    const issue = await c.auth.loginWithPassword(input.identifier, input.password, { ipHash });
    const res = ok(toSessionUser(issue.user));
    setSessionCookie(res, issue);
    return res;
  },
  { limit: 'auth:login' },
);
