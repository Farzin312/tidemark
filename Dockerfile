FROM node:22-bookworm-slim AS dependencies
WORKDIR /opt/cadence
ENV NEXT_TELEMETRY_DISABLED=1
COPY package.json package-lock.json ./
COPY apps/web/package.json apps/web/
COPY packages/agent/package.json packages/agent/
COPY packages/app/package.json packages/app/
COPY packages/contracts/package.json packages/contracts/
COPY packages/crypto/package.json packages/crypto/
COPY packages/db/package.json packages/db/
COPY packages/domain/package.json packages/domain/
COPY packages/food-sources/package.json packages/food-sources/
COPY packages/mcp/package.json packages/mcp/
RUN npm ci --include=dev --include=optional --no-audit --no-fund \
 && node -e "const a = require('@node-rs/argon2'); if (!a.verifySync(a.hashSync('build-check'), 'build-check')) process.exit(1)"

FROM dependencies AS build
COPY apps/web/ apps/web/
COPY packages/ packages/
COPY tsconfig*.json ./
RUN npm run build && rm -rf apps/web/.next/cache

FROM node:22-bookworm-slim AS runtime
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1
WORKDIR /opt/cadence
RUN groupadd --system cadence && useradd --system --gid cadence --create-home cadence
# The migration, seed, importer and maintenance CLIs execute workspace TypeScript at runtime.
COPY --from=build /opt/cadence/ ./
COPY scripts/docker-entrypoint.sh scripts/worker.ts scripts/import-usda.ts scripts/
RUN mkdir -p apps/web/.next/cache && chown cadence:cadence apps/web/.next/cache
USER cadence
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s CMD node -e "fetch('http://127.0.0.1:3000/api/health').then(async r => process.exit(r.ok && (await r.json()).data?.status === 'ok' ? 0 : 1)).catch(() => process.exit(1))"
ENTRYPOINT ["./scripts/docker-entrypoint.sh"]
