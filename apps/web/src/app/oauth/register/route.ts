/** RFC 7591 Dynamic Client Registration (rate-limited per IP inside OAuthService). */
import { getContainer } from '../../../server/container';
import { clientIp } from '../../../server/http';

function handle(req: Request): Promise<Response> {
  return getContainer().oauthRoutes.register(req, { ipKey: clientIp(req) });
}

export const POST = handle;
export const OPTIONS = handle;
