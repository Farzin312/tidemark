/** RFC 7009 token revocation. */
import { getContainer } from '../../../server/container';

function handle(req: Request): Promise<Response> {
  return getContainer().oauthRoutes.revoke(req);
}

export const POST = handle;
export const OPTIONS = handle;
