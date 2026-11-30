import { toSessionUser } from '@cadence/app';
import { getContainer } from '../../../../../server/container';
import { open, ok, setSessionCookie } from '../../../../../server/http';

export const POST = open(
  async () => {
    const issue = await getContainer().auth.loginDemoOwner();
    const res = ok(toSessionUser(issue.user));
    setSessionCookie(res, issue);
    return res;
  },
  { limit: 'auth:demo' },
);
