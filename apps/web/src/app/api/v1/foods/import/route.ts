import { authed, readJson } from '../../../../../server/http';

/** `POST /api/v1/foods/import` — persist a user-selected USDA FDC or Open Food Facts candidate to the local catalogue. */
export const POST = authed(async ({ api, userId, req }) => api.importExternalFood(userId, await readJson(req)), { status: 201 });
