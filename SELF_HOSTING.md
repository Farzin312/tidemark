# Self-hosting Tidemark

Tidemark runs on a Mac with Docker Desktop, a Linux home server, or a VPS with Docker Engine and the Compose v2 plugin — as well as Vercel + Supabase Postgres. PostgreSQL 16 holds the diary, catalog, accounts, model connections and inbox. The web app and maintenance worker share a Node 22 image. Ollama is optional. (Internal package scopes and `CADENCE_*` environment variables keep their original identifier prefix for stability.)

## Personal single-user setup

Run the following in a fresh checkout. It creates a private `.env`, generates separate secrets, and binds the host ports to loopback. Edit `CADENCE_PUBLIC_URL` to the HTTPS origin your devices will use. On an existing installation, keep the original keys, database credentials, Compose project name and volume.

```sh
(
  set -euC
  umask 077
  password=$(openssl rand -hex 32)
  cat > .env <<ENV
POSTGRES_USER=cadence
POSTGRES_PASSWORD=$password
POSTGRES_DB=cadence
POSTGRES_PORT=127.0.0.1:5432
DATABASE_URL=postgresql://cadence:$password@127.0.0.1:5432/cadence
CADENCE_MODE=single_user
CADENCE_PORT=127.0.0.1:3000
CADENCE_PUBLIC_URL=https://cadence.example.net
CADENCE_MASTER_KEY=$(openssl rand -base64 32)
CADENCE_SESSION_SECRET=$(openssl rand -base64 32)
CADENCE_SETUP_TOKEN=$(openssl rand -hex 32)
CADENCE_SEED_DEMO=false
ENV
)
```

Start the app, worker and database with one command.

```sh
docker compose --profile app up -d --build --wait
```

Open `/setup` on your HTTPS origin. Enter the setup token from your password manager or private `.env`, choose an email and password, and create the owner account. Single-user mode admits one account. The entrypoint waits for PostgreSQL, applies checksummed migrations and starts Next.js. `CADENCE_SEED_DEMO=true` creates a demo owner with publicly documented credentials. Use it only on a disposable instance.

```sh
curl --fail http://127.0.0.1:3000/api/health
docker compose --profile app ps
docker compose logs --tail=50 web worker
```

A successful health response includes `"status":"ok"` and `"database":"ok"`. The worker emits a JSON summary for each transaction. For an upgrade, take a backup, update your checkout and run the same Compose command. Keep the database on its existing major version when updating the application.

### Private HTTPS and mobile installation

For access from your own devices, install Tailscale on the server and the phones, sign them into your tailnet, and enable HTTPS certificates for the tailnet. On the server run `tailscale serve --bg http://127.0.0.1:3000`. Copy the HTTPS origin it prints into `CADENCE_PUBLIC_URL`, then recreate the web service with `docker compose --profile app up -d web`. Restrict access using your tailnet's grants. [Tailscale Serve](https://tailscale.com/kb/1242/tailscale-serve)

For a domain you control, point DNS at the server and run Caddy on the host. A Caddyfile for a publicly reachable HTTPS endpoint can contain the following. Allow ports 80 and 443 to Caddy and keep the app and database bound to loopback. A private LAN can use private DNS and Caddy's `tls internal` if every client trusts its local CA. [Caddy automatic HTTPS](https://caddyserver.com/docs/automatic-https)

```caddyfile
cadence.example.net {
    reverse_proxy 127.0.0.1:3000
}
```

Visit that same HTTPS origin in Safari on iPhone, then choose **Share → Add to Home Screen**. In Chrome on Android choose **Install app** or **Add to Home screen**. A certificate trusted by the device enables the secure session cookie and service worker.

### Local Ollama or a hosted model

For local inference with zero cloud API keys and $0 in provider charges, set `CADENCE_ALLOW_PRIVATE_MODEL_HOSTS=true` in `.env`. Add the local profile and download a model that fits the host's RAM. The initial model download needs internet access.

```sh
docker compose --profile app --profile local-ai up -d --build --wait
docker compose exec ollama ollama pull qwen3:4b
docker compose exec ollama ollama list
```

In model connection settings choose chat, provider label `ollama`, adapter `openai_compatible`, base URL `http://ollama.internal:11434/v1`, and model ID `qwen3:4b`. Leave the API key empty. Mark the connection as default and use the connection probe to check your model. Compose persists model files in `ollama_data` and publishes Ollama's host port on loopback. The internal hostname resolves from the web container. Model downloads, hardware and electricity are the host operator's responsibility.

To configure the same connection through the API, sign in to the Cadence origin and run this in that page's browser console. Save one connection per model. The probe reports the capabilities the installed model actually supports.

```js
const response = await fetch('/api/v1/models', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    display_name: 'Home Ollama', purpose: 'chat', provider_label: 'ollama',
    provider_kind: 'openai_compatible', base_url: 'http://ollama.internal:11434/v1',
    model_id: 'qwen3:4b', timeout_ms: 180000, is_default: true
  })
})
const model = await response.json()
if (!response.ok) throw new Error(model.error.message)
const probe = await fetch(`/api/v1/models/${model.data.id}/probe`, { method: 'POST' })
console.log(await probe.json())
```

For bring-your-own-model (BYOM), use the model ID available to your provider account and enter its API key in the connection form. The corresponding API is `POST /api/v1/models`. Hosted inference sends the selected prompt and tool context to the provider and incurs charges under your account.

| Provider label | Adapter | Base URL |
| --- | --- | --- |
| `openai` | `openai_compatible` | `https://api.openai.com/v1` |
| `anthropic` | `anthropic_messages` | `https://api.anthropic.com` |
| `openrouter` | `openai_compatible` | `https://openrouter.ai/api/v1` |

### Private MCP for Claude, Codex and Cursor

The Streamable HTTP endpoint is `https://YOUR-HOST/api/mcp`. Use a client on the tailnet or LAN that can reach this exact HTTPS origin. For example, register the server in Claude Code or Codex CLI and complete browser authorization.

```sh
claude mcp add --transport http cadence https://YOUR-HOST/api/mcp
codex mcp add cadence --url https://YOUR-HOST/api/mcp
codex mcp login cadence
```

Cursor supports a remote MCP entry in its MCP configuration.

```json
{"mcpServers":{"cadence":{"url":"https://YOUR-HOST/api/mcp"}}}
```

For a desktop client with stdio support, install Node 22.13 or newer and run `npm ci` in a local Cadence checkout. Run `npm run build:bridge` there and configure the client to launch the bundle it writes. Each client session starts its own bridge, and the bundle needs about half the memory of running the TypeScript source through `tsx`. Rebuild it after an update. The bridge opens a browser for sign-in, consent and a loopback callback. Cloud-hosted connectors need network access from their own infrastructure. A local desktop bridge lets the host stay on the tailnet.

```json
{
  "mcpServers": {
    "cadence": {
      "command": "node",
      "args": ["/absolute/path/to/cadence/packages/mcp/dist/cadence-mcp.mjs",
               "--server", "https://YOUR-HOST", "--scope", "nutrition:read"]
    }
  }
}
```

Grant only the scopes the integration needs. The desktop bridge stores OAuth state under `~/.config/cadence-mcp/`, and every bridge for the same host shares one sign-in. Revoke a client from Cadence's MCP client settings when retiring the integration.

## Community and family accounts

Set `CADENCE_MODE=multi_user` and use the same deployment command. On a fresh instance, create the owner first. On an existing single-user instance the owner retains their account and data. Keep private network access restricted to the intended group. Enabling private model hosts gives users who can configure model connections access to services reachable from the web container. Use a dedicated network for a shared installation.

An owner or admin creates an invitation for a specific email and role through `POST /api/v1/auth/invites` with their authenticated session, for example `{"email":"family-member@example.net","role":"member"}`. Share the returned invite privately. It expires after seven days and can be redeemed once. The invitee can register through `/setup` using invite mode or post `email`, `password` and `invite_token` to `/api/v1/auth/register`.

Global foods are shared. Meals, measurements, workouts, model connections and notifications carry ownership. User transactions in multi-user mode set the tenant ID transaction-locally and switch to the `cadence_app` role. PostgreSQL row-level security and composite foreign keys enforce visibility and cross-table ownership. Migrations and maintenance need a privileged database login. Protect its credentials and host access accordingly.

## Vercel + Supabase Postgres

Use a dedicated Supabase project and a Vercel Next.js project for Cadence. Choose a region close to the database. In Supabase's **Connect** dialog, copy the connection strings for your project, URL-encoding special characters in the database password. Use the PostgreSQL database credentials for the server, separate from any Supabase API keys. Disable the Supabase Data API for a dedicated Cadence database, or restrict its exposed schemas and grants. Cadence's application and OAuth routes are its external API.

| Server environment variable | Value or purpose |
| --- | --- |
| `DATABASE_URL` | Supabase **Transaction pooler**, port `6543`, for short-lived application transactions |
| `DIRECT_URL` | Supabase **direct** PostgreSQL connection on port `5432`, for migration DDL and session-level advisory locks. On an IPv4-only migration host use the **Session pooler** on port `5432`. |
| `CADENCE_DB_SSL` | `require` for TLS. To verify the server certificate, configure a trusted CA and set `CADENCE_DB_SSL_REJECT_UNAUTHORIZED=true`. |
| `CADENCE_PUBLIC_URL` | Stable production HTTPS origin, for example `https://cadence.example.net` |
| `CADENCE_MODE` | `single_user` for a personal account or `multi_user` for an invite-only instance |
| `CADENCE_MASTER_KEY`, `CADENCE_SESSION_SECRET`, `CADENCE_SETUP_TOKEN` | Generate and preserve the independent secrets from the personal setup above. |
| `CADENCE_DEMO_LOGIN` | `false` |
| `CRON_SECRET` | A separate random secret, for example the output of `openssl rand -hex 32`. Vercel sends it as a bearer token when invoking the cron route. |

1. Before the first deployment and each schema upgrade, export `DIRECT_URL`, `DATABASE_URL` and the TLS settings into a trusted migration environment. From the repository root run `npm ci && npm run db:migrate`. The migration login needs to create the required extensions, schemas and roles. Verify that a multi-user login can assume the non-bypass `cadence_app` role. Use a separate database for preview and test deployments.
2. Import the monorepo into Vercel with Node 22, the Next.js preset and access to the workspace packages outside `apps/web`. The web workspace produces `apps/web/.next` when built from the repository root. The repository includes both root `vercel.json` and `apps/web/vercel.json`, so deploying with `apps/web` as Vercel's Root Directory (with inclusion of files outside that directory enabled) automatically runs the monorepo build and registers the cron schedule. Confirm the build detects Next.js and deploys the HTTP routes as Node functions.
3. Configure the production environment in Vercel, deploy, visit `/api/health` and create the owner at `/setup`. The root `vercel.json` declares `/api/internal/cron` at `0 4 * * *` (04:00 UTC daily). Confirm the schedule in the production deployment's Cron Jobs and check the invocation logs. Vercel uses an authenticated GET request. Keep `CRON_SECRET` server-side. Continuous polling belongs in a long-running worker or an external scheduler.
4. For a backup, export the direct connection as the backup process's `DATABASE_URL` on a trusted machine with compatible PostgreSQL clients. A managed Supabase database also contains provider-managed schemas. Use Supabase's supported backup and recovery tools for a whole-project restore, and drill recovery on a separate project.

Vercel handles short web requests and scheduled maintenance with little host administration. Function duration limits, process restarts and routing across instances affect persistent MCP/SSE sessions. Railway or Fly.io with Supabase can keep the web process and a separate maintenance worker running and can accommodate long-lived streams. Configure proxy timeouts and session routing when using replicas. Docker Compose on your own machine provides local PostgreSQL and private Ollama inference at $0 in model-provider fees. A Vercel function cannot reach the Ollama container on your home machine's loopback interface.

[Supabase connection modes](https://supabase.com/docs/guides/database/connecting-to-postgres) · [Vercel cron jobs](https://vercel.com/docs/cron-jobs) · [Vercel monorepos](https://vercel.com/docs/monorepos)

## Back up and restore

Run these commands on the host from the repository root. By default they use PostgreSQL 16 tools inside `cadence-postgres`. Export `DATABASE_URL` to target another instance using locally installed PostgreSQL 16 client tools. The scripts read exported environment variables. Compose's project `.env` alone leaves the scripts in Docker-container mode.

```sh
./scripts/backup.sh
./scripts/backup.sh --encrypt
./scripts/restore.sh --dry-run ./backups/ARCHIVE.dump.enc
```

Keep backup archives outside version control. The backup command prints its timestamped file path. `--directory DIR` selects another destination. For unattended encryption supply `CADENCE_BACKUP_PASSPHRASE` through a secret manager. The encrypted format uses salted AES-256-CBC with PBKDF2-SHA256 and 600,000 iterations. Use a trusted off-host destination and protect integrity with authenticated storage or a separately signed checksum. Store the passphrase and master key separately from the archive. The database dump includes every account's health records and encrypted provider secrets. Keep an encrypted copy of the original `.env` for recovery. Downloaded Ollama models can be pulled again.

For a recovery drill, use a fresh cluster of the same PostgreSQL major version with the same login role. Run the Cadence migrations once on it to create the cluster-wide roles and grants, which a single-database dump cannot create. Check your target, validate the backup, and stop writers before replacing database objects. On a dedicated Compose installation:

```sh
docker compose --profile app stop worker web
./scripts/restore.sh --dry-run ./backups/ARCHIVE.dump.enc
./scripts/restore.sh --yes ./backups/ARCHIVE.dump.enc
docker compose --profile app up -d --wait
curl --fail http://127.0.0.1:3000/api/health
```

Restore uses one transaction. The default dry run reads the archive without applying SQL. `--yes` replaces the archived objects in the selected database. Check a diary entry and a model connection after recovery. Decryption temporarily needs private local storage large enough for the plaintext dump.

## Import food data and run maintenance

Download and unzip a USDA **SR Legacy** or **Foundation** JSON export. The importer streams food records, keeps the FDC ID and CC0 provenance, and preserves unknown nutrient values. One transaction commits each new FDC ID, so rerunning a partially completed import skips completed records. A dry run validates and normalizes input without connecting to PostgreSQL. [USDA FoodData Central downloads](https://fdc.nal.usda.gov/download-datasets/)

```sh
docker compose exec -T web npx --no-install tsx scripts/import-usda.ts --file /dev/stdin --dry-run --limit 10 < foundationDownload.json
docker compose exec -T web npx --no-install tsx scripts/import-usda.ts --file /dev/stdin < foundationDownload.json
docker compose exec -T web npx --no-install tsx scripts/worker.ts --once
```

The worker polls every 60 seconds. Pass `--interval-seconds=300` for a five-minute interval or schedule `--once` with cron. Concurrent sweeps use a PostgreSQL advisory lock. OAuth replay evidence is retained while a token family remains live. Expired MCP sessions, idempotency keys and distributed rate-limit buckets are removed. Expired undo inbox notices are marked expired while edit history remains available.

Inbox reminders require per-category opt-in. The settings API accepts `notifications.weekly_digest` as `{"enabled":true,"weekday":1,"hour":8}` (Monday, local time) and `notifications.missed_log_question` as `true`. The worker considers the profile's diary boundary, recent meals and days explicitly marked skipped or complete. Reminders are delivered between 08:00 and 20:59 local time and are deduplicated even after dismissal. Set a category to `false` to turn it off.
