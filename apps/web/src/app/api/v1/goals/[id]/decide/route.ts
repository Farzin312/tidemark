import { authed, readJson } from '../../../../../../server/http';

export const POST = authed<{ id: string }>(async ({ api, userId, req, params }) => api.decideGoal(userId, params.id, await readJson(req)));
