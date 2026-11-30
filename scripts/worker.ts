import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { createPool, rateLimitRepo, type Pool } from '@cadence/db';

const usage = 'Usage: npx tsx scripts/worker.ts [--once] [--interval-seconds=60]';

// Category settings can be a boolean or the seed's { enabled, weekday, hour } object.
// Compute diary dates using the same local day boundary as meal logging.
const reminders = `
  WITH settings AS (
    SELECT p.user_id, pref.key, pref.value_json AS cfg, p.week_start,
           now() AT TIME ZONE tz.name AS wall, p.day_boundary_minutes
      FROM preferences pref
      JOIN profiles p USING (user_id)
      JOIN users u ON u.id = p.user_id AND u.status = 'active'
      JOIN pg_timezone_names tz ON tz.name = p.timezone
     WHERE pref.namespace = 'notifications'
       AND pref.key IN ('weekly_digest','missed_log_question')
       AND (pref.value_json = 'true'::jsonb OR pref.value_json @> '{"enabled":true}')
  ), schedule AS (
    SELECT *, (wall - make_interval(mins => day_boundary_minutes))::date AS today
      FROM settings
     WHERE extract(hour FROM wall) BETWEEN 8 AND 20
       AND extract(hour FROM wall) >= CASE WHEN cfg->>'hour' ~ '^([0-9]|1[0-9]|2[0-3])$'
                                           THEN (cfg->>'hour')::int ELSE 8 END
  ), activity AS (
    SELECT s.*, recent.days_logged
      FROM schedule s
      CROSS JOIN LATERAL (
        SELECT count(DISTINCT logged_date)::int AS days_logged FROM meal_entries
         WHERE user_id = s.user_id AND status = 'active' AND logged_date BETWEEN s.today - 7 AND s.today - 1
      ) recent
  ), candidates AS (
    SELECT user_id, key, 'weekly-digest:' || today AS dedupe,
           'Your week in review' AS title,
           format('You logged meals on %s of the last 7 days.', days_logged) AS body,
           'You enabled weekly digests and logged meals during the past week.' AS reason
      FROM activity
     WHERE key = 'weekly_digest' AND days_logged > 0 AND extract(isodow FROM today) =
           CASE WHEN cfg->>'weekday' ~ '^[1-7]$' THEN (cfg->>'weekday')::int ELSE week_start END
    UNION ALL
    SELECT user_id, key, 'missed-log:' || (today - 1),
           'Would you like to review yesterday?', 'Your diary has no meal entries for yesterday.',
           'You enabled missed-log questions and logged meals on at least two other days this week.'
      FROM activity a
     WHERE key = 'missed_log_question' AND days_logged >= 2
       AND NOT EXISTS (SELECT 1 FROM meal_entries WHERE user_id = a.user_id AND logged_date = a.today - 1 AND status = 'active')
       AND NOT EXISTS (SELECT 1 FROM diary_days WHERE user_id = a.user_id AND logged_date = a.today - 1 AND completeness_status <> 'unlogged')
  )
  INSERT INTO notifications (user_id, category, dedupe_key, title, body, explain_why, status, delivered_at)
  SELECT user_id, key, dedupe, title, body, reason, 'delivered', now() FROM candidates
  ON CONFLICT (user_id, dedupe_key) DO NOTHING RETURNING category`;

async function sweep(pool: Pool) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query("SET LOCAL statement_timeout = '60s'");
    const lock = await client.query('SELECT pg_try_advisory_xact_lock(72361002) AS acquired');
    if (!lock.rows[0].acquired) {
      await client.query('COMMIT');
      return { event: 'worker_busy' };
    }
    // A consumed code or rotated refresh remains evidence of replay while its grant is usable.
    const tokens = await client.query<{ token_type: string; count: number }>(`
      WITH removed AS (
        DELETE FROM mcp_tokens t WHERE (expires_at <= now() OR revoked_at IS NOT NULL)
           AND NOT (token_type IN ('authorization_code','refresh') AND consumed_at IS NOT NULL
             AND EXISTS (SELECT 1 FROM mcp_tokens live WHERE live.family_id = t.family_id
                AND live.expires_at > now() AND live.revoked_at IS NULL AND live.consumed_at IS NULL))
        RETURNING token_type
      ) SELECT token_type, count(*)::int FROM removed GROUP BY token_type`);
    const keys = await client.query('DELETE FROM sync_idempotency_keys WHERE expires_at <= now()');
    const expiredRateLimits = await rateLimitRepo.pruneExpiredRateLimits(client);
    const undo = await client.query(`UPDATE notifications SET status = 'expired', snoozed_until = NULL
      WHERE category = 'undo_available' AND expires_at <= now()
        AND status IN ('pending','scheduled','delivered','read','snoozed')`);
    const inserted = await client.query<{ category: string }>(reminders);
    await client.query('COMMIT');
    return {
      event: 'sweep', tokens_removed: Object.fromEntries(tokens.rows.map(t => [t.token_type, t.count])),
      idempotency_keys_removed: keys.rowCount, rate_limit_buckets_removed: expiredRateLimits, undo_notices_expired: undo.rowCount,
      weekly_reminders: inserted.rows.filter(n => n.category === 'weekly_digest').length,
      missed_log_reminders: inserted.rows.filter(n => n.category === 'missed_log_question').length,
    };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

async function main() {
  const { values } = parseArgs({ options: {
    once: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
    'interval-seconds': { type: 'string', default: '60' },
  } });
  if (values.help) { console.log(usage); return; }
  const interval = Number(values['interval-seconds']);
  if (!Number.isSafeInteger(interval) || interval < 1 || interval > 2147483) throw new Error('Invalid interval in seconds');
  const stop = new AbortController();
  const shutdown = () => stop.abort();
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
  const pool = createPool({ max: 1, applicationName: 'cadence-worker' });
  pool.on('error', (err: Error) => console.error(JSON.stringify({ event: 'connection_error', message: err.message })));
  try {
    while (!stop.signal.aborted) {
      try {
        console.log(JSON.stringify(await sweep(pool)));
      } catch (err) {
        if (values.once) throw err;
        console.error(JSON.stringify({ event: 'sweep_failed', message: (err as Error).message }));
      }
      if (values.once || stop.signal.aborted) break;
      try { await delay(interval * 1000, undefined, { signal: stop.signal }); }
      catch (err) { if (!stop.signal.aborted) throw err; }
    }
  } finally {
    await pool.end();
    process.off('SIGTERM', shutdown);
    process.off('SIGINT', shutdown);
  }
}
main().catch((err: Error) => { console.error(JSON.stringify({ event: 'worker_failed', message: err.message })); process.exitCode = 1; });
