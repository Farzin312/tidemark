/** Starts the bridge. `bin/cadence-mcp.ts` runs this from source, and `npm run build:bridge` bundles it. */
import { runStdioBridge } from './stdio-bridge';

runStdioBridge(process.argv.slice(2)).catch((err: unknown) => {
  process.stderr.write(`cadence-mcp: fatal: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
