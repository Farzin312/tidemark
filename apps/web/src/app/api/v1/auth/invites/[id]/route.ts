import { getContainer } from '../../../../../../server/container';
import { authed } from '../../../../../../server/http';

/** Revoke an unused pending invitation (owner/admin only; 404 when missing, not theirs, or already used). */
export const DELETE = authed<{ id: string }>(({ userId, params }) => getContainer().auth.revokeInvite(userId, params.id));
