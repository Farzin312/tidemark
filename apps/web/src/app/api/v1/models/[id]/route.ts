import { authed, readJson } from '../../../../../server/http';

/** Rename, make default, or save capability overrides (e.g. `{ "capabilities_overrides": { "vision": true } }`). */
export const PATCH = authed<{ id: string }>(async ({ api, userId, params, req }) => api.updateModel(userId, params.id, await readJson(req)));
export const DELETE = authed<{ id: string }>(({ api, userId, params }) => api.deleteModel(userId, params.id));
