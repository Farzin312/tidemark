import { authed, readJson } from '../../../../server/http';

export const GET = authed(({ api, userId, query }) => api.hydration(userId, query));
export const POST = authed(async ({ api, userId, req }) => api.logHydration(userId, await readJson(req)), { status: 201 });
