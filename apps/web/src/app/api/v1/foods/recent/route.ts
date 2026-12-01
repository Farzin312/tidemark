import { authed } from '../../../../../server/http';

/** `GET /api/v1/foods/recent?limit=20` — the caller's most recently logged foods (search-result shape). */
export const GET = authed(({ api, userId, query }) => api.recentFoods(userId, query));
