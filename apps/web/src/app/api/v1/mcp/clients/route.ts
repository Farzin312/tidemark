import { authed } from '../../../../../server/http';

export const GET = authed(({ api, userId }) => api.mcpClients(userId));
/** The web client revokes with `DELETE /mcp/clients?id=`. */
export const DELETE = authed(({ api, userId, query }) => api.revokeMcpClient(userId, null, query));
