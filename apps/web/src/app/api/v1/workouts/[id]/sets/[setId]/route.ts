import { authed, readJson } from '../../../../../../../server/http';

export const DELETE = authed<{ id: string; setId: string }>(({ api, userId, params }) => api.deleteSet(userId, params.id, params.setId));
export const PATCH = authed<{ id: string; setId: string }>(async ({ api, userId, params, req }) => api.updateSet(userId, params.id, params.setId, await readJson(req)));
