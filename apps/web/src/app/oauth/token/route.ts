/** OAuth 2.1 token endpoint (authorization_code + PKCE S256, refresh_token rotation with reuse detection). */
import { getContainer } from '../../../server/container';

function handle(req: Request): Promise<Response> {
  return getContainer().oauthRoutes.token(req);
}

export const POST = handle;
export const OPTIONS = handle;
