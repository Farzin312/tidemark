import { authed } from '../../../../../server/http';

export const GET = authed(({ api, userId, query }) => api.listCustomFoods(userId, query));
