import { authed, readJson } from '../../../../../../server/http';

export const POST = authed<{ id: string }>(async ({ api, userId, params, req }) => api.saveWorkoutTemplate(userId, params.id, await readJson(req)), { status: 201 });
