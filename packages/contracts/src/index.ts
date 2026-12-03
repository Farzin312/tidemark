/**
 * @cadence/contracts — canonical barrel. Shared zod schemas, the 24 MCP/agent tool contracts,
 * scopes, error codes, tier policy (B-02), JSON Schema 2020-12 descriptors and REST DTOs.
 *
 * Boundary: imports nothing from @cadence/db or @cadence/crypto.
 * Schemas are built with `zod/v4`; consumers should use the exported TS types (or `zod/v4`) for inference.
 */
export const PACKAGE_NAME = '@cadence/contracts';

export * from './common';
export * from './errors';
export * from './scopes';
export * from './policy';
export * from './tools';
export * from './json-schema';
export * from './api-dtos';
export * from './training-programs';
export * from './training-activity';
export * from './catalog-inputs';
