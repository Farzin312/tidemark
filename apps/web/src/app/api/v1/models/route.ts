import { authed, readJson } from '../../../../server/http';

export const GET = authed(({ api, userId }) => api.models(userId));
export const POST = authed(async ({ api, userId, req }) => api.createModel(userId, await readJson(req)), { status: 201 });
/** The web client deletes with `DELETE /models?id=`. */
export const DELETE = authed(({ api, userId, query }) => api.deleteModel(userId, null, query));
