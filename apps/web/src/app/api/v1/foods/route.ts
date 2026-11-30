import { authed, readJson } from '../../../../server/http';

export const GET = authed(({ api, userId, query }) => api.searchFoods(userId, query));
export const POST = authed(async ({ api, userId, req }) => api.createFood(userId, await readJson(req)), { status: 201 });
