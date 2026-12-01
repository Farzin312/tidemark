import { authed, readJson } from '../../../../server/http';

export const GET = authed(({ api, userId }) => api.listTemplates(userId));
export const POST = authed(async ({ api, userId, req }) => api.createTemplate(userId, await readJson(req)), { status: 201 });
/** The web client sends `PATCH /templates` with the id in the body. */
export const PATCH = authed(async ({ api, userId, req }) => api.updateTemplate(userId, null, await readJson(req)));
