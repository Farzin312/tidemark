import { authed, readJson } from '../../../../../../server/http';

export const POST = authed<{ id: string }>(async ({ api, userId, req, params }) => api.finishWorkout(userId, params.id, await readJson(req)));
