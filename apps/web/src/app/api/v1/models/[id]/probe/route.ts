import { authed } from '../../../../../../server/http';

export const maxDuration = 90;

export const POST = authed<{ id: string }>(({ api, userId, params }) => api.probeModel(userId, params.id), { limit: 'ai:probe' });
