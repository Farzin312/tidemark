import { authed, idempotencyKeyOf, readJson } from '../../../../server/http';

export const POST = authed(async ({ api, userId, req }) => api.createMeal(userId, await readJson(req), idempotencyKeyOf(req)), { status: 201 });
