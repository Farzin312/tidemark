import { defineConfig } from 'vitest/config';
import path from 'node:path';

export default defineConfig({
  resolve: {
    alias: {
      '@cadence/domain': path.resolve(__dirname, 'packages/domain/src/index.ts'),
      '@cadence/contracts': path.resolve(__dirname, 'packages/contracts/src/index.ts'),
      '@cadence/crypto': path.resolve(__dirname, 'packages/crypto/src/index.ts'),
      '@cadence/db': path.resolve(__dirname, 'packages/db/src/index.ts'),
      '@cadence/food-sources': path.resolve(__dirname, 'packages/food-sources/src/index.ts'),
      '@cadence/agent': path.resolve(__dirname, 'packages/agent/src/index.ts'),
      '@cadence/mcp': path.resolve(__dirname, 'packages/mcp/src/index.ts'),
      '@cadence/app': path.resolve(__dirname, 'packages/app/src/index.ts'),
    },
  },
  test: {
    environment: 'node',
    globals: false,
    testTimeout: 15000,
    hookTimeout: 20000,
    include: ['packages/**/*.spec.ts', 'apps/**/*.spec.ts'],
  },
});
