import { authed, readJson } from '../../../../../server/http';

export const GET = authed<{ id: string }>(({ api, userId, params }) => api.workout(userId, params.id));
export const PATCH = authed<{ id: string }>(async ({ api, userId, params, req }) => api.updateWorkoutSession(userId, params.id, await readJson(req)));
export const DELETE = authed<{ id: string }>(({ api, userId, params }) => api.deleteWorkoutSession(userId, params.id));
