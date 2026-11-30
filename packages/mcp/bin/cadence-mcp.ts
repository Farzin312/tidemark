#!/usr/bin/env -S npx tsx
/**
 * cadence-mcp — stdio ⇄ Streamable HTTP bridge for local MCP hosts (04 §1, §8.1).
 * Holds zero database credentials; all logic lives in `src/cli/stdio-bridge.ts`.
 *
 *   cadence-mcp --server https://cadence.example.home
 */
import { runStdioBridge } from '../src/cli/stdio-bridge';

runStdioBridge(process.argv.slice(2)).catch((err: unknown) => {
  process.stderr.write(`cadence-mcp: fatal: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
