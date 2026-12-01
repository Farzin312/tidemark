import { authed, ok, readJson, setSessionCookie } from '../../../../../server/http';

/**
 * Change the password (`{ current_password, new_password }`). Every other session is signed out (session epoch bump);
 * this device receives a fresh cookie.
 */
export const POST = authed(
  async ({ api, userId, req }) => {
    const issue = await api.changePassword(userId, await readJson(req));
    const res = ok({ changed: true });
    setSessionCookie(res, issue);
    return res;
  },
  { limit: 'auth:account' },
);
