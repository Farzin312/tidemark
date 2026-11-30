import { authed } from '../../../../../../server/http';

export const DELETE = authed<{ id: string }>(({ api, userId, params }) => api.revokeMcpClient(userId, params.id));
