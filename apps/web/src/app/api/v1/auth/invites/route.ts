import { InviteInput, parseInput } from '@cadence/app';
import { getContainer } from '../../../../../server/container';
import { authed, readJson } from '../../../../../server/http';

export const GET = authed(({ userId }) => getContainer().auth.listInvites(userId));
export const POST = authed(async ({ userId, req }) => getContainer().auth.createInvite(userId, parseInput(InviteInput, await readJson(req))), { status: 201 });
