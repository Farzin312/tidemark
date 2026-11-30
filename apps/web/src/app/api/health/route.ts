import { open } from '../../../server/http';

export const dynamic = 'force-dynamic';

export const GET = open(({ api }) => api.health());
