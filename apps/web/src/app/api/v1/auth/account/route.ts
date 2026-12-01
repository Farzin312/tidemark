import { authed, readJson } from '../../../../../server/http';

/** Update username and/or email (`current_password` required to change email when the account has a password). */
export const PATCH = authed(async ({ api, userId, req }) => api.updateAccount(userId, await readJson(req)), { limit: 'auth:account' });
