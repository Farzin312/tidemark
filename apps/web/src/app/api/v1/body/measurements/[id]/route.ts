import { authed } from '../../../../../../server/http';

export const DELETE = authed<{ id: string }>(({ api, userId, params, query }) => api.voidMeasurement(userId, params.id, query));
