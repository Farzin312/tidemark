import { authed, idempotencyKeyOf, readJson } from '../../../../../../server/http';

export const POST = authed<{ id: string }>(async ({ api, userId, req, params }) => api.undoMeal(userId, params.id, await readJson(req), idempotencyKeyOf(req)));
