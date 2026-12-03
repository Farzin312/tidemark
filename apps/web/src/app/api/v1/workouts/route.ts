import { authed, readJson } from '../../../../server/http';

export const POST = authed(async ({ api, userId, req }) => api.startWorkout(userId, await readJson(req)), { status: 201 });
export const DELETE = authed(async ({ api, userId, req }) => api.deleteWorkoutSessions(userId, await readJson(req)), { limit: 'write:bulk' });
