import { authed } from '../../../../../server/http';

export const GET = authed<{ id: string }>(({ api, userId, params }) => api.workout(userId, params.id));
