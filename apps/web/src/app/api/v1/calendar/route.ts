import { authed } from '../../../../server/http';

/** `GET /api/v1/calendar?month=YYYY-MM` (defaults to the user's current local month). */
export const GET = authed(({ api, userId, query }) => api.calendar(userId, query));
