/**
 * Self-contained tool-registry and dispatcher ports for the in-app planner.
 *
 * The concrete registry is generated from `@cadence/contracts` (same 19-tool catalogue that MCP
 * exposes, 04 §5) and the dispatcher is implemented by `@cadence/app`. This package never touches
 * the database or secrets (`.waypost.yaml` rule `no-db-or-crypto-in-agent`).
 */
import type { JsonSchemaObject } from './providers/types';

export type RiskTier = 0 | 1 | 2 | 3;
export type Channel = 'agent' | 'mcp';

export interface ValidationIssue {
  path: string;
  expected: string;
  received: string;
  message?: string;
}

export type ArgsValidation = { ok: true; value: unknown } | { ok: false; issues: ValidationIssue[] };

export interface AgentToolDefinition {
  name: string;
  title?: string;
  description: string;
  /** Self-contained JSON Schema 2020-12 (`$defs` inlined, `additionalProperties: false`). */
  inputSchema: JsonSchemaObject;
  requiredScopes: readonly string[];
  /** Static read-only hint; read-only tools stay available in degraded mode (02 §5.2 rung 4). */
  readOnly: boolean;
  /** Server-side schema validation (zod from contracts). Always runs, regardless of provider strictness. */
  validate(args: unknown): ArgsValidation;
  /** 04 §4 base tier, possibly argument-dependent (e.g. `meals_revise` `delete_entry` → 3). */
  baseTier(args: unknown): RiskTier;
  /** Destructive operations never qualify for same-run self-correction (B-02). */
  isDestructiveOp?(args: unknown): boolean;
  /** Entity + expected revision this call modifies, for same-run self-correction tracking. */
  revisionTarget?(args: unknown): { entityId: string; expectedRevision: number } | null;
  /** Entity + revision a committed result produced. */
  committedEntity?(result: unknown): { entityId: string; revision: number } | null;
}

export interface ToolRegistry {
  readonly catalogVersion: string;
  list(): readonly AgentToolDefinition[];
  get(name: string): AgentToolDefinition | undefined;
}

export function createToolRegistry(defs: readonly AgentToolDefinition[], catalogVersion = '1.0.0'): ToolRegistry {
  const byName = new Map<string, AgentToolDefinition>();
  for (const d of defs) {
    if (byName.has(d.name)) throw new Error(`Duplicate tool definition: ${d.name}`);
    byName.set(d.name, d);
  }
  return { catalogVersion, list: () => [...byName.values()], get: (name) => byName.get(name) };
}

// ─────────────────────────────────────────── tier policy (04 §4, B-02)

export interface PolicyFacts {
  /** Any item needed a pick, or resolution confidence < 0.75. */
  ambiguousResolution: boolean;
  /** Run context contains any `is_untrusted_text` record (02 §7.2, m-02: no length exemption). */
  runTainted: boolean;
  /** `agent.auto_execute_tier1` user preference. */
  autoExecuteTier1: boolean;
  /** Non-destructive revision of an entry created in this same run, no intervening revision. */
  sameRunSelfCorrection: boolean;
  isDestructiveOp: boolean;
}

/** Pure tier resolution, mirroring 04 §4 exactly (B-02 guard on same-run self-correction). */
export function effectiveTier(baseTier: RiskTier, channel: Channel, facts: PolicyFacts): RiskTier {
  let tier: RiskTier = baseTier;
  if (tier === 1 && facts.ambiguousResolution) tier = 2;
  if (tier === 1 && channel === 'agent' && (facts.runTainted || !facts.autoExecuteTier1)) tier = 2;
  if (
    tier === 2 &&
    channel === 'agent' &&
    facts.sameRunSelfCorrection &&
    !facts.runTainted &&
    facts.autoExecuteTier1 &&
    !facts.isDestructiveOp
  ) {
    return 1;
  }
  return tier;
}

// ─────────────────────────────────────────── dispatcher port

/**
 * - `execute`: Tier 0 read / preview (no diary writes).
 * - `commit`: Tier 1 write executed now (auto-execute or same-run self-correction `auto_policy`).
 * - `preview`: Tier 2: build a before/after preview + confirm token; the user confirms in the UI.
 * - `propose`: Tier 3: create an Inbox proposal only; never applies the change.
 */
export type DispatchMode = 'execute' | 'commit' | 'preview' | 'propose';

export interface DispatchRequest {
  runId: string;
  toolCallId: string;
  toolName: string;
  args: unknown;
  mode: DispatchMode;
  effectiveTier: RiskTier;
  baseTier: RiskTier;
  /** `auto_policy` for agent-side auto-confirmation; `null` when a human must still confirm. */
  confirmedVia: 'auto_policy' | null;
  runTainted: boolean;
}

export interface DispatchError {
  code: string;
  message: string;
  retryable?: boolean;
  details?: Record<string, unknown>;
}

export type DispatchResult =
  | {
      ok: true;
      status: 'executed' | 'committed' | 'awaiting_confirmation' | 'proposal_created';
      data: unknown;
      /** Explicit taint signal from the application layer (in addition to payload scanning). */
      untrusted?: boolean;
    }
  | { ok: false; error: DispatchError; untrusted?: boolean };

export interface ToolDispatcherPort {
  execute(req: DispatchRequest): Promise<DispatchResult>;
  /** Optional extra facts the app knows (e.g. preview ambiguity persisted server-side). */
  resolvePolicyFacts?(req: { runId: string; toolName: string; args: unknown }): Promise<Partial<Pick<PolicyFacts, 'ambiguousResolution'>>>;
}

// ─────────────────────────────────────────── untrusted-content detection (02 §7.2)

const UNTRUSTED_FLAG_KEYS = new Set(['untrusted_text', 'is_untrusted_text', 'isUntrustedText', 'contains_untrusted_content']);

/**
 * True when a tool payload carries ANY untrusted third-party text marker: `untrusted_text: true`,
 * `is_untrusted_text: true`, a non-empty `untrusted_fields`, or an `UNTRUSTED_TEXT_PRESENT` warning.
 * There is deliberately no length exemption (m-02): 200 chars is enough for an injected directive.
 */
export function containsUntrustedContent(value: unknown, depth = 0): boolean {
  if (depth > 32 || value === null || typeof value !== 'object') return false;
  if (Array.isArray(value)) return value.some((v) => containsUntrustedContent(v, depth + 1));
  const rec = value as Record<string, unknown>;
  for (const [k, v] of Object.entries(rec)) {
    if (UNTRUSTED_FLAG_KEYS.has(k) && v === true) return true;
    if ((k === 'untrusted_fields' || k === 'untrustedFields') && Array.isArray(v) && v.length > 0) return true;
    if (k === 'code' && v === 'UNTRUSTED_TEXT_PRESENT') return true;
    if (typeof v === 'object' && v !== null && containsUntrustedContent(v, depth + 1)) return true;
  }
  return false;
}
