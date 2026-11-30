import { authed, readJson } from '../../../../../server/http';

export const PATCH = authed(async ({ api, userId, req }) => api.setDay(userId, await readJson(req)));
export const POST = PATCH;
