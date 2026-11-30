#!/bin/sh
set -eu

# Explicit commands (e.g. a one-shot import) have their own lifecycle.
if [ "$#" -gt 0 ]; then exec "$@"; fi

: "${DATABASE_URL:?Set DATABASE_URL}"
: "${CADENCE_SETUP_TOKEN:?Set a random CADENCE_SETUP_TOKEN for owner registration}"
if [ "$CADENCE_SETUP_TOKEN" = dev-setup-token-cadence ]; then
  echo 'Replace the example setup token before starting the web service.' >&2
  exit 1
fi
node --input-type=module <<'JS'
import pg from 'pg';
import { setTimeout as sleep } from 'node:timers/promises';
const origin = new URL(process.env.CADENCE_PUBLIC_URL || 'http://localhost');
if (origin.protocol !== 'https:' || origin.username || origin.password || origin.pathname !== '/' || origin.search || origin.hash) {
  throw new Error('Set CADENCE_PUBLIC_URL to the HTTPS origin served by your reverse proxy');
}
for (const key of ['CADENCE_MASTER_KEY', 'CADENCE_SESSION_SECRET']) {
  const value = process.env[key] || '';
  if (!/^[A-Za-z0-9+/]{43}=$/.test(value) || Buffer.from(value, 'base64').length !== 32) {
    throw new Error(key + ' requires a 32-byte base64 secret');
  }
}
for (let attempt = 1; ; attempt++) {
  const client = new pg.Client({connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 3000});
  try {
    await client.connect();
    await client.query('SELECT 1');
    break;
  } catch {
    if (attempt === 30) throw new Error('Could not connect to PostgreSQL after 30 attempts');
  } finally {
    await client.end().catch(() => {});
  }
  await sleep(2000);
}
JS
npm run db:migrate
if [ "${CADENCE_SEED_DEMO:-false}" = true ]; then npm run db:seed; fi
exec npm run start
