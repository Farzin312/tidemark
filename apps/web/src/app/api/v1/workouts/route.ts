import { authed, readJson } from '../../../../server/http';

export const POST = authed(async ({ api, userId, req }) => api.startWorkout(userId, await readJson(req)), { status: 201 });
