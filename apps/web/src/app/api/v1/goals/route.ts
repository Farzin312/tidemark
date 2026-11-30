import { authed, readJson } from '../../../../server/http';

export const GET = authed(({ api, userId }) => api.goals(userId));
export const POST = authed(async ({ api, userId, req }) => api.createGoal(userId, await readJson(req)), { status: 201 });
