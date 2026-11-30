/**
 * Four-tier write-risk policy (04 §4) — pure and unit-tested.
 *
 * B-02 fix: same-run self-correction may only downgrade a Tier-2 call to Tier 1 when the run is
 * untainted, Tier-1 auto-execute is opted in, and the operation is not destructive.
 */
export type RiskTier = 0 | 1 | 2 | 3;

export type PolicyChannel = 'manual' | 'agent' | 'mcp';

/** Minimal slice of the application `CommandContext` the policy needs. */
export interface PolicyContext {
  readonly channel: PolicyChannel;
}

export interface PolicyFacts {
  /** Any item needed a pick, or min resolution confidence < 0.75. */
  readonly ambiguousResolution: boolean;
  /** The agent run's context contains an `is_untrusted_text` record (02 §7.2). */
  readonly runTainted: boolean;
  /** User preference `agent.auto_execute_tier1`. */
  readonly autoExecuteTier1: boolean;
  /** Non-destructive revision of an entry created in the same agent run with no intervening revision. */
  readonly sameRunSelfCorrection: boolean;
  /** Caller-asserted destructive operation (deletes/removals). OR-ed with the tool's own `isDestructive(input)`. */
  readonly isDestructiveOp: boolean;
  /** workout_log_sets: the target session is already completed (Tier 2). */
  readonly targetSessionCompleted?: boolean;
  /** body_metrics_log void: the measurement was created by this same client < 15 min ago (counts as undo, Tier 1). */
  readonly voidIsRecentOwnUndo?: boolean;
}

export const DEFAULT_POLICY_FACTS: PolicyFacts = {
  ambiguousResolution: false,
  runTainted: false,
  autoExecuteTier1: false,
  sameRunSelfCorrection: false,
  isDestructiveOp: false,
};

/** Minimum resolution confidence for an unambiguous Tier-1 commit. */
export const MIN_AUTO_CONFIDENCE = 0.75;

/** The slice of a `ToolDef` the policy needs (any tool from `TOOLS` satisfies it). */
export interface TierSource<I> {
  readonly baseTier: (input: I, ctx: PolicyContext, facts: PolicyFacts) => RiskTier;
  readonly isDestructive: (input: I) => boolean;
}

export function effectiveTier<I>(tool: TierSource<I>, input: I, ctx: PolicyContext, facts: PolicyFacts): RiskTier {
  let tier = tool.baseTier(input, ctx, facts);
  const destructive = facts.isDestructiveOp || tool.isDestructive(input);
  if (tier === 1 && facts.ambiguousResolution) tier = 2;
  if (tier === 1 && ctx.channel === 'agent' && (facts.runTainted || !facts.autoExecuteTier1)) tier = 2;
  if (
    tier === 2 &&
    ctx.channel === 'agent' &&
    facts.sameRunSelfCorrection &&
    !facts.runTainted &&
    facts.autoExecuteTier1 &&
    !destructive
  ) {
    return 1; // auto_policy confirm only when untainted, non-destructive, and Tier-1 auto-execute is opted in
  }
  return tier;
}

export type TierDisposition = 'execute' | 'confirm' | 'proposal';

/**
 * What the channel does with a resolved tier (04 §4 table).
 * - Tier 0: execute.
 * - Tier 1: execute (agent channel only reaches Tier 1 when auto-execute is allowed).
 * - Tier 2: preview → confirm (two-call protocol on MCP; confirm card in-app).
 * - Tier 3: never executes directly; creates a proposal.
 */
export function tierDisposition(tier: RiskTier): TierDisposition {
  if (tier <= 1) return 'execute';
  if (tier === 2) return 'confirm';
  return 'proposal';
}

export const CONFIRMED_VIA = ['ui', 'mcp_second_call', 'mcp_elicitation', 'auto_policy'] as const;
export type ConfirmedVia = (typeof CONFIRMED_VIA)[number];
