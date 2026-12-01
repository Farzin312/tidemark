/**
 * MCP Streamable HTTP endpoint. Unauthenticated requests get 401 with
 * `WWW-Authenticate: Bearer resource_metadata="…/.well-known/oauth-protected-resource"` (RFC 9728).
 */
import { getContainer } from '../../../server/container';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

function handle(req: Request): Promise<Response> {
  return getContainer().mcp.handle(req);
}

export const GET = handle;
export const POST = handle;
export const DELETE = handle;
export const OPTIONS = handle;
