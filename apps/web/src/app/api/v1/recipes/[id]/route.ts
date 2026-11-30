import { authed, readJson } from '../../../../../server/http';

export const GET = authed<{ id: string }>(({ api, userId, params }) => api.getRecipe(userId, params.id));
export const PATCH = authed<{ id: string }>(async ({ api, userId, req, params }) => api.updateRecipe(userId, params.id, await readJson(req)));
export const DELETE = authed<{ id: string }>(({ api, userId, params }) => api.deleteRecipe(userId, params.id));
