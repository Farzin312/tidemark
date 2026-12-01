import { open } from '../../../../../server/http';

export const dynamic = 'force-dynamic';

/**
 * Public instance capabilities for `/login` and `/setup`: environment, mode, demo/Google availability and the
 * registration mode. Always `Cache-Control: no-store`; fails closed (no initial-owner registration) when the
 * database is unreachable instead of returning 500.
 */
export const GET = open(({ api }) => api.authStatus());
