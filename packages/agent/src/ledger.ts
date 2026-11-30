import type { PricingTable, TokenUsage } from './providers/types';

export type CostBasis = 'priced' | 'local_zero' | 'unknown';

export interface RunCost {
  /** Micro-USD (`BIGINT` in `agent_runs`). `null` when `costBasis = 'unknown'`: never estimated. */
  costUsdMicros: number | null;
  costBasis: CostBasis;
  pricingAsOf?: string;
}

export interface CostLedgerInput {
  usage: TokenUsage | null;
  /** STT audio length; priced via `audioPerMinuteUsd`. */
  audioSeconds?: number;
  isLocal: boolean;
  pricing?: PricingTable | null;
}

/** USD per 1M tokens == micro-USD per token, so `tokens × price` is already micro-USD. */
function tokenMicros(tokens: number | undefined, perMTokUsd: number): number {
  return (tokens ?? 0) * perMTokUsd;
}

/**
 * Token & audio cost ledger (02 §5.5). Local endpoints are `local_zero`. Missing usage or a missing
 * price table yields `unknown` with `costUsdMicros: null` (shown as "—"), never an estimate.
 */
export function calculateRunCostMicros(input: CostLedgerInput): RunCost {
  if (input.isLocal) return { costUsdMicros: 0, costBasis: 'local_zero' };
  const p = input.pricing;
  if (!p || p.currency !== 'USD') return { costUsdMicros: null, costBasis: 'unknown' };

  const hasAudio = input.audioSeconds !== undefined && input.audioSeconds > 0;
  const hasTokens = input.usage !== null;
  if (!hasTokens && !hasAudio) return { costUsdMicros: null, costBasis: 'unknown' };
  if (hasAudio && p.audioPerMinuteUsd === undefined) return { costUsdMicros: null, costBasis: 'unknown' };

  let micros = 0;
  if (input.usage) {
    const u = input.usage;
    if ((u.cachedInputTokens ?? 0) > 0 && p.cachedInputPerMTokUsd === undefined) {
      // Unknown cache price: bill cached tokens at the full input rate (an upper bound, not a guess).
      micros += tokenMicros(u.cachedInputTokens, p.inputPerMTokUsd);
    } else {
      micros += tokenMicros(u.cachedInputTokens, p.cachedInputPerMTokUsd ?? 0);
    }
    micros += tokenMicros(u.inputTokens, p.inputPerMTokUsd);
    micros += tokenMicros(u.cacheWriteInputTokens, p.cacheWritePerMTokUsd ?? p.inputPerMTokUsd);
    micros += tokenMicros(u.outputTokens, p.outputPerMTokUsd);
  }
  if (hasAudio && p.audioPerMinuteUsd !== undefined) {
    micros += ((input.audioSeconds ?? 0) / 60) * p.audioPerMinuteUsd * 1_000_000;
  }
  return { costUsdMicros: Math.round(micros), costBasis: 'priced', pricingAsOf: p.asOf };
}

/** Sums usage across LLM calls; any call with unreported usage makes the total unknown (`null`). */
export function sumUsage(usages: ReadonlyArray<TokenUsage | null>): TokenUsage | null {
  if (usages.length === 0) return { inputTokens: 0, outputTokens: 0 };
  const total: Required<TokenUsage> = { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, cacheWriteInputTokens: 0 };
  for (const u of usages) {
    if (u === null) return null;
    total.inputTokens += u.inputTokens;
    total.outputTokens += u.outputTokens;
    total.cachedInputTokens += u.cachedInputTokens ?? 0;
    total.cacheWriteInputTokens += u.cacheWriteInputTokens ?? 0;
  }
  return total;
}
