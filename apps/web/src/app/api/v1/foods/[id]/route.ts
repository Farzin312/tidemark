import { authed } from '../../../../../server/http';

export const GET = authed<{ id: string }>(({ api, userId, params }) => api.foodDetail(userId, params.id));
