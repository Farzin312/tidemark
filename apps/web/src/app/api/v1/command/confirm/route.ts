import { authed, readJson } from '../../../../../server/http';

export const POST = authed(async ({ api, userId, req }) => api.confirm(userId, await readJson(req)));
