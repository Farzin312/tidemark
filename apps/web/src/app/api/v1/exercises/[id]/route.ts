import { authed, readJson } from '../../../../../server/http';

export const GET = authed<{ id: string }>(({ api, userId, params }) => api.getExercise(userId, params.id));
export const PATCH = authed<{ id: string }>(async ({ api, userId, req, params }) => api.updateExercise(userId, params.id, await readJson(req)));
export const DELETE = authed<{ id: string }>(({ api, userId, params }) => api.archiveExercise(userId, params.id));
