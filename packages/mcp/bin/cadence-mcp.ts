#!/usr/bin/env -S npx tsx
/**
 * cadence-mcp — stdio ⇄ Streamable HTTP bridge for local MCP hosts (04 §1, §8.1).
 * Holds zero database credentials; all logic lives in `src/cli/stdio-bridge.ts`.
 *
 *   cadence-mcp --server https://cadence.example.home
 */
import '../src/cli/main';
