import { authed, readJson } from '../../../../../server/http';

export const PATCH = authed<{ id: string }>(async ({ api, userId, req, params }) => api.updateTemplate(userId, params.id, await readJson(req)));
