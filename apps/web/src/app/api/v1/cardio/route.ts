import { authed, readJson } from '../../../../server/http';

export const GET = authed(({ api, userId, query }) => api.cardio(userId, query));
export const POST = authed(async ({ api, userId, req }) => api.logCardio(userId, await readJson(req)), { status: 201, limit: 'write:bulk' });
export const DELETE = authed(async ({ api, userId, req }) => api.deleteCardioBulk(userId, await readJson(req)), { limit: 'write:bulk' });
