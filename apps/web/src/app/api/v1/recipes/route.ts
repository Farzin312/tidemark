import { authed, readJson } from '../../../../server/http';

export const GET = authed(({ api, userId }) => api.listRecipes(userId));
export const POST = authed(async ({ api, userId, req }) => api.createRecipe(userId, await readJson(req)), { status: 201 });
