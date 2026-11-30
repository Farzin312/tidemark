/** RFC 8414 Authorization Server Metadata. */
import { getContainer } from '../../../../server/container';

export const dynamic = 'force-dynamic';

export function GET(req: Request): Response {
  return getContainer().oauthRoutes.authorizationServerMetadata(req);
}
