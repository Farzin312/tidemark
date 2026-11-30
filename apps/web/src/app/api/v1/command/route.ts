import { authed, readJson } from '../../../../server/http';

export const maxDuration = 300;

export const POST = authed(async ({ api, userId, req }) => api.command(userId, await readJson(req)), { limit: 'ai:command' });
