import { authed, readJson } from '../../../../server/http';

export const GET = authed(({ api, userId, query }) => api.exercises(userId, query));
export const POST = authed(async ({ api, userId, req }) => api.createExercise(userId, await readJson(req)), { status: 201 });
