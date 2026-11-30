import { authed, readJson } from '../../../../../server/http';

export const POST = authed(async ({ api, userId, req }) => api.logMeasurement(userId, await readJson(req)), { status: 201, limit: 'write:bulk' });
/** The web client voids with `DELETE /body/measurements?measurement_id=&reason=`. */
export const DELETE = authed(({ api, userId, query }) => api.voidMeasurement(userId, null, query));
