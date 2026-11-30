import { authed, readJson } from '../../../../server/http';

export const GET = authed(({ api, userId }) => api.settings(userId));
export const PATCH = authed(async ({ api, userId, req }) => api.updateSettings(userId, await readJson(req)));
