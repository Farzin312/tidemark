import { authed, readJson } from '../../../../../server/http';

export const GET = authed(({ api, userId }) => api.listFoodAliases(userId));
export const POST = authed(async ({ api, userId, req }) => api.upsertFoodAlias(userId, await readJson(req)));
