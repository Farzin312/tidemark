import { authed, readJson } from '../../../../../server/http';

export const PATCH = authed<{ id: string }>(async ({ api, userId, params, req }) => api.updateCardio(userId, params.id, await readJson(req)));
export const DELETE = authed<{ id: string }>(({ api, userId, params }) => api.deleteCardio(userId, params.id));
