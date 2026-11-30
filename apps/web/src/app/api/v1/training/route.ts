import { authed } from '../../../../server/http';

export const GET = authed(({ api, userId }) => api.training(userId));
