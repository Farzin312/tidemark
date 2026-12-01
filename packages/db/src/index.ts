export const PACKAGE_NAME = '@cadence/db';

export { createPool, loadRootEnv, num, pgErrorInfo, resolveDatabaseUrl, resolveMigrationDatabaseUrl, resolveSslConfig } from './client';
export type { CreatePoolOptions, Pool, PoolClient, QueryResultRow } from './client';
export { MIGRATIONS_DIR, listMigrationFiles, migrationStatus, runMigrations } from './migrate';
export type { MigrationFile, MigrationResult } from './migrate';
export { NotFoundError, ScopedDb } from './scoped-db';
export type { IsolationLevel, Queryable, ScopedDbOptions, SystemTx, UserTx } from './scoped-db';
export { CATALOG_TABLES, catalogCounts, DEMO_EMAIL, DEMO_TIMEZONE, SEED_COUNT_KEYS, seedCatalog, seedCounts, seedDatabase, seedUuid } from './seed';
export type { CatalogCounts, CatalogSeedResult, CatalogTable, SeedCounts, SeedResult } from './seed';

export type * from './repos/types';
export * as identityRepo from './repos/identity';
export * as nutritionRepo from './repos/nutrition';
export * as mealsRepo from './repos/meals';
export * as bodyRepo from './repos/body';
export * as trainingRepo from './repos/training';
export * as agentRepo from './repos/agent';
export * as mcpRepo from './repos/mcp';
export * as rateLimitRepo from './repos/rate-limit';
export type { ConsumeRateLimitInput, RateLimitDecision } from './repos/rate-limit';
