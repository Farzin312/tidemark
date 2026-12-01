import { getContainer } from '../../../../../server/container';
import { authed } from '../../../../../server/http';

/** Owner-only user directory: every account with role, status and last sign-in (403 for admins and members). */
export const GET = authed(({ userId }) => getContainer().auth.listUsers(userId));
