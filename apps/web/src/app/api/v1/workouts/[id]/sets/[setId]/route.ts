import { authed } from '../../../../../../../server/http';

export const DELETE = authed<{ id: string; setId: string }>(({ api, userId, params }) => api.deleteSet(userId, params.id, params.setId));
