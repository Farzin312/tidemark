import { authed } from '../../../../../server/http';

export const GET = authed(async ({ api, userId, query }) => {
  const file = await api.exportCsv(userId, query);
  return new Response(file.content, {
    status: 200,
    headers: {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': `attachment; filename="${file.filename.replace(/[^A-Za-z0-9._-]/g, '_')}"`,
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    },
  });
}, { limit: 'export' });
