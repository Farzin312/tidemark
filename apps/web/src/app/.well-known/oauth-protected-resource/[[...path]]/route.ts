/** RFC 9728 Protected Resource Metadata (bare and path-suffixed `/.well-known/oauth-protected-resource/api/mcp`). */
import { getContainer } from '../../../../server/container';

export const dynamic = 'force-dynamic';

export function GET(req: Request): Response {
  return getContainer().oauthRoutes.protectedResourceMetadata(req);
}
