/** RFC 7009 token revocation. */
import { getContainer } from '../../../server/container';

export function POST(req: Request): Promise<Response> {
  return getContainer().oauthRoutes.revoke(req);
}
