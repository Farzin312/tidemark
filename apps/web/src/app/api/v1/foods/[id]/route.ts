import { authed, readJson } from '../../../../../server/http';

export const GET = authed<{ id: string }>(({ api, userId, params }) => api.foodDetail(userId, params.id));
export const PATCH = authed<{ id: string }>(async ({ api, userId, req, params }) => api.updateFood(userId, params.id, await readJson(req)));
export const DELETE = authed<{ id: string }>(({ api, userId, params }) => api.archiveFood(userId, params.id));
