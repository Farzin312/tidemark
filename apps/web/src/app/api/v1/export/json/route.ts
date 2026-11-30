import { authed } from '../../../../../server/http';

export const GET = authed(async ({ api, userId, query }) => {
  const data = await api.exportJson(userId, query);
  const download = query.download === '1' || query.download === 'true';
  return new Response(JSON.stringify(download ? data : { ok: true, data }), {
    status: 200,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      ...(download ? { 'content-disposition': `attachment; filename="cadence-export-${data.exported_at.slice(0, 10)}.json"` } : {}),
    },
  });
}, { limit: 'export' });
