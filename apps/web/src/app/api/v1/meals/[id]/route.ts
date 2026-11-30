import { authed, idempotencyKeyOf, readJson } from '../../../../../server/http';

export const PATCH = authed<{ id: string }>(async ({ api, userId, req, params }) => api.reviseMeal(userId, params.id, await readJson(req), idempotencyKeyOf(req)));
export const DELETE = authed<{ id: string }>(({ api, userId, params, query }) => api.deleteMeal(userId, params.id, query));
