import { authed, idempotencyKeyOf, readJson } from '../../../../../server/http';

export const POST = authed(async ({ api, userId, req }) => api.bulkMeals(userId, await readJson(req), idempotencyKeyOf(req)), { status: 201, limit: 'write:bulk' });
