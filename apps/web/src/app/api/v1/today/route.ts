import { authed } from '../../../../server/http';

export const dynamic = 'force-dynamic';

export const GET = authed(({ api, userId, query }) => api.today(userId, query));
