import { z } from 'zod/v4';
import { parseInput } from '@cadence/app';
import { getContainer } from '../../../../../../server/container';
import { authed, readJson } from '../../../../../../server/http';

const UserStatusInput = z.object({ status: z.enum(['active', 'disabled']) });

/**
 * Owner-only: enable or disable an account (`{ "status": "active" | "disabled" }`). Disabling signs the user out
 * everywhere and revokes their MCP tokens. The owner cannot change their own status or the owner account.
 */
export const PATCH = authed<{ id: string }>(async ({ userId, params, req }) => {
  const body = parseInput(UserStatusInput, await readJson(req));
  return getContainer().auth.setUserStatus(userId, params.id, body.status);
});
