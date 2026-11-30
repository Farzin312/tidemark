/** RFC 7591 Dynamic Client Registration (rate-limited per IP inside OAuthService). */
import { getContainer } from '../../../server/container';
import { clientIp } from '../../../server/http';

export function POST(req: Request): Promise<Response> {
  return getContainer().oauthRoutes.register(req, { ipKey: clientIp(req) });
}
