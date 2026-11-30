# Contributing to Tidemark

Install Node.js 22, npm, Git, Docker with Compose v2, and the Waypost CLI. Start at the repository root and read `AGENTS.md` (and the project skills under `.agents/skills/`). Run `waypost context --changed` for the affected components and checks.

## Development setup

```sh
npm ci
cp -n .env.example .env
docker compose up -d --wait db
npm run db:migrate
npm run dev
```

Generate two independent 32-byte base64 secrets for `CADENCE_MASTER_KEY` and `CADENCE_SESSION_SECRET` and choose a private setup token before creating accounts. Local development can use `http://localhost:3000`. To populate a disposable development database with sample history, run `npm run db:seed`. Keep real accounts and health records out of development and test databases.

## Workspace layout

| Path | Responsibility |
| --- | --- |
| `apps/web` | Next.js UI, PWA, HTTP and OAuth routes |
| `packages/contracts` | DTOs, tool schemas, scopes and risk policies |
| `packages/domain` | Pure nutrition, progress and training math |
| `packages/db` | PostgreSQL migrations, transactions, RLS, repositories and seeds |
| `packages/crypto` | Passwords, sealed sessions and versioned secret envelopes |
| `packages/food-sources` | Food normalization, provenance and guarded network transport |
| `packages/agent`, `packages/mcp` | Model adapters, planner, MCP server, OAuth and local bridge |
| `packages/app` | Application services, ownership checks and shared execution paths |
| `scripts`, `fixtures` | Operator CLIs, evaluation runner and deterministic examples |

Use the application service entry points for user operations. Keep deterministic calculations in the domain package and database access in the authorized persistence paths. Add a forward migration for a schema change. Applied migration checksums are part of the database contract.

## Fixtures and checks

For a math change, add or extend a JSON fixture in `fixtures/domain`. Record inputs, units, rounding precision, expected outputs and relevant revisions. Use decimal strings where precision matters. Derive expected values independently of the implementation, then exercise the fixture in the corresponding domain test. Cover unknown nutrient values and measured zeros separately.

For an AI evaluation, define the actor, seed, turns and machine-checkable expectations in `fixtures/agent-evals/cases`. Implement the corresponding deterministic scenario in `mock-cases.ts` using the in-memory sandbox. Keep schema, allowed case IDs, case count, expected turns and the runner's seed list synchronized when extending the release corpus. Include a concrete state assertion for writes, scope boundaries and confirmation behavior. Use synthetic food records and account data.

```sh
npm run typecheck
npm run lint
npm test
npm run test:db
npm run eval:ai -- --mode mock
npm run build
npm run check:secrets
```

Run the database suite against a development PostgreSQL 16 login that can create temporary test databases. The mock evaluation requires no paid provider credentials. Build the web app before checking its static bundles for secrets.

## Waypost and review

Use `waypost graph` to inspect dependencies, `waypost spec --component ID` to read a component's contract and `waypost history` to see policy changes. If the component graph or verification policy changes, run `waypost sync --apply` and review the resulting policy and lockfile diff.

```sh
waypost graph --check-boundaries
waypost verify --all
```

Include the affected behavior, relevant fixture or reproduction, commands run and verification status in the pull request. Give schema changes an upgrade and recovery path. Submit security reports through the project's private reporting process. [Security policy](SECURITY.md)

## Code and data licenses

Contributions to the software are distributed under the MIT License. Keep third-party notices and their licenses with their dependencies. [MIT License](LICENSE)

USDA FoodData Central SR Legacy and Foundation data are public domain (CC0). Preserve FDC ID, data type, release or publication date, source URL, license and attribution when importing or publishing a catalog fixture. The offline USDA importer accepts these two release families.

Open Food Facts uses ODbL for its database. Keep its optional runtime cache and ODbL-derived rows identified by provenance, and maintain separate exports and attribution. Keep ODbL material out of redistributed CC0 seeds, fixtures and catalog dumps. For mixed sources, track the derivative's lineage and review redistribution obligations before publishing. [USDA data policy](https://fdc.nal.usda.gov/data-documentation/) · [Open Food Facts terms](https://world.openfoodfacts.org/terms-of-use)
