import { AnthropicMessagesAdapter } from './anthropic-messages';
import { OpenAICompatibleAdapter } from './openai-compatible';
import { isRecord } from './http';
import {
  ProviderError,
  type AdapterOptions,
  type Capabilities,
  type ChatProvider,
  type ChatRequest,
  type ToolSpec,
} from './types';

/** Fixed synthetic probe tool (02 §5.2). */
export const ECHO_QUANTITY_TOOL: ToolSpec = {
  name: 'echo_quantity',
  description: 'Echo back a quantity and unit exactly as given. Only call this when explicitly asked to echo a quantity.',
  inputSchema: {
    type: 'object',
    additionalProperties: false,
    required: ['quantity', 'unit'],
    properties: {
      quantity: { type: 'number' },
      unit: { type: 'string', enum: ['g', 'kg', 'oz', 'lb'] },
    },
  },
};

/**
 * Tiny solid-red 16×16 PNG (79 bytes) used by the vision probe. Large enough that vision models reliably see a colour
 * (a 1×1 pixel is sometimes reported as "blank"), small enough to cost a handful of input tokens.
 */
export const VISION_PROBE_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAFklEQVR42mO4IyJCEmIY1TCqYfhqAAACcQQQFd0BdQAAAABJRU5ErkJggg==';

export interface VisionProbeResult {
  vision: boolean;
  /** Set when the provider rejected or failed the image request (never thrown). */
  error?: string;
}

/**
 * Multimodal probe: sends the red PNG and asks for its colour. `vision: true` only when the provider ACCEPTS the
 * image AND the reply names the colour — text-only servers that silently drop image parts (some OpenAI-compatible
 * local runtimes) answer something else and are reported as `vision: false`. Provider rejection (400 "image input
 * not supported", 404, auth, timeouts) is caught and reported as `vision: false`; it never fails the probe.
 * Reasoning is switched off where possible: a thinking model can spend a tiny budget before it writes the answer.
 */
export async function probeVision(provider: ChatProvider, signal?: AbortSignal): Promise<VisionProbeResult> {
  try {
    const res = await provider.complete(
      {
        messages: [
          {
            role: 'user',
            content: 'What single colour fills this image? Reply with one lowercase word only.',
            images: [{ mimeType: 'image/png', base64: VISION_PROBE_PNG_BASE64 }],
          },
        ],
        toolChoice: 'none',
        maxOutputTokens: 64,
        disableReasoning: true,
      },
      signal,
    );
    const text = (res.message.content ?? '').toLowerCase();
    return /\b(red|crimson|scarlet)\b/.test(text) ? { vision: true } : { vision: false, error: 'vision probe: image not recognised' };
  } catch (e) {
    return { vision: false, error: `vision probe: ${(e as Error).message}` };
  }
}

export interface ProbeOptions {
  /** Run the multimodal image probe (default true). Skipped when `connection.capabilities.vision` is overridden. */
  vision?: boolean;
}

export type DegradedMode = 'native_strict' | 'native' | 'json_mode' | 'read_only';

export interface ProbeChecks {
  modelListed: boolean | null;
  toolSelected: boolean;
  argsCompliant: boolean;
  noToolWhenNotNeeded: boolean;
}

export interface ProbeResult {
  ok: boolean;
  capabilities: Capabilities;
  checks: ProbeChecks;
  /** Fallback-ladder rung this connection will run on (02 §5.2). */
  mode: DegradedMode;
  errors: string[];
}

export function createChatProvider(opts: AdapterOptions): ChatProvider {
  return opts.connection.kind === 'anthropic_messages'
    ? new AnthropicMessagesAdapter(opts)
    : new OpenAICompatibleAdapter(opts);
}

function argsComply(args: unknown): boolean {
  if (!isRecord(args)) return false;
  const keys = Object.keys(args).sort();
  return (
    keys.length === 2 &&
    keys[0] === 'quantity' &&
    keys[1] === 'unit' &&
    args.quantity === 42 &&
    args.unit === 'g'
  );
}

/**
 * Capability discovery, run on save and daily (02 §5.2):
 * 1. `GET /v1/models` confirms the model exists (non-fatal when the endpoint is missing).
 * 2. Synthetic `echo_quantity` probe: tool selection + argument compliance (strict first, then non-strict).
 * 3. "No tool when not needed" check.
 * 4. Multimodal image probe (`probeVision`) when the endpoint answered at all; a saved `capabilities.vision`
 *    override wins and skips the network call. Rejection maps to `vision: false` (not an error).
 */
export async function probeModelConnection(provider: ChatProvider, signal?: AbortSignal, opts: ProbeOptions = {}): Promise<ProbeResult> {
  const errors: string[] = [];
  const conn = provider.connection;
  let modelListed: boolean | null = null;
  let maxContextTokens: number | undefined;
  let maxOutputTokens: number | undefined;
  try {
    const models = await provider.listModels(signal);
    const found = models.find((m) => m.id === conn.model);
    modelListed = models.length === 0 ? null : Boolean(found);
    maxContextTokens = found?.maxInputTokens;
    maxOutputTokens = found?.maxOutputTokens;
    if (modelListed === false) errors.push(`Model "${conn.model}" not listed by the provider`);
  } catch (e) {
    errors.push(`models endpoint: ${(e as Error).message}`);
  }

  const echoReq = (strict: boolean): ChatRequest => ({
    messages: [
      { role: 'system', content: 'You are a capability probe. Follow the instruction exactly.' },
      { role: 'user', content: 'Call the echo_quantity tool with quantity 42 and unit "g". Do not reply with text.' },
    ],
    tools: [ECHO_QUANTITY_TOOL],
    toolChoice: 'auto',
    strictTools: strict,
    // Room for a reasoning model to think and still emit the tool call.
    maxOutputTokens: 512,
  });

  let toolSelected = false;
  let argsCompliant = false;
  let strictToolSchemas = false;
  let reachable = false;
  for (const strict of [true, false]) {
    try {
      const res = await provider.complete(echoReq(strict), signal);
      reachable = true;
      const call = res.message.toolCalls.find((c) => c.name === ECHO_QUANTITY_TOOL.name);
      toolSelected = Boolean(call);
      argsCompliant = call ? argsComply(call.arguments) : false;
      strictToolSchemas = strict && toolSelected;
      break;
    } catch (e) {
      // A 400 means the endpoint is up but rejected the request shape (strict schemas / tools unsupported).
      if (e instanceof ProviderError && e.code === 'BAD_REQUEST') reachable = true;
      // A 400 on the strict attempt usually means "strict unsupported"; retry without it.
      if (strict && e instanceof ProviderError && e.code === 'BAD_REQUEST') continue;
      errors.push(`tool probe: ${(e as Error).message}`);
      break;
    }
  }

  let noToolWhenNotNeeded = false;
  if (toolSelected) {
    try {
      const res = await provider.complete(
        {
          messages: [{ role: 'user', content: 'Reply with the single word OK. Do not call any tool.' }],
          tools: [ECHO_QUANTITY_TOOL],
          toolChoice: 'auto',
          maxOutputTokens: 128,
          disableReasoning: true,
        },
        signal,
      );
      noToolWhenNotNeeded = res.message.toolCalls.length === 0;
    } catch (e) {
      errors.push(`no-tool probe: ${(e as Error).message}`);
    }
  }

  const override = conn.capabilities?.vision;
  let vision = false;
  if (typeof override === 'boolean') vision = override;
  else if (opts.vision !== false && reachable) {
    const v = await probeVision(provider, signal);
    vision = v.vision;
  }

  const tools = toolSelected && argsCompliant;
  const mode: DegradedMode = tools && noToolWhenNotNeeded ? (strictToolSchemas ? 'native_strict' : 'native') : 'read_only';
  const capabilities: Capabilities = {
    tools,
    strictToolSchemas: tools && strictToolSchemas,
    // Cadence never forces a specific tool; Anthropic models reject forced tool_choice.
    forcedToolChoice: false,
    parallelToolCalls: false,
    jsonMode: false,
    streaming: false,
    vision,
    ...(maxContextTokens === undefined ? {} : { maxContextTokens }),
    ...(maxOutputTokens === undefined ? {} : { maxOutputTokens }),
    source: 'probe',
    ...(conn.capabilities ?? {}),
  };
  if (conn.capabilities && Object.keys(conn.capabilities).length > 0) capabilities.source = 'manual_override';
  return { ok: mode !== 'read_only', capabilities, checks: { modelListed, toolSelected, argsCompliant, noToolWhenNotNeeded }, mode, errors };
}
