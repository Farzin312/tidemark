import { Errors, toSessionUser } from '@cadence/app';
import { currentSession, fail, ok, setSessionCookie } from '../../../../../server/http';
import type { NextRequest } from 'next/server';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest): Promise<Response> {
  try {
    const session = await currentSession(req);
    if (!session) throw Errors.unauthenticated();
    const res = ok(toSessionUser(session.user));
    if (session.reissue) setSessionCookie(res, session.reissue);
    return res;
  } catch (err) {
    return fail(err);
  }
}
