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
 */
export async function probeModelConnection(provider: ChatProvider, signal?: AbortSignal): Promise<ProbeResult> {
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
    maxOutputTokens: 256,
  });

  let toolSelected = false;
  let argsCompliant = false;
  let strictToolSchemas = false;
  for (const strict of [true, false]) {
    try {
      const res = await provider.complete(echoReq(strict), signal);
      const call = res.message.toolCalls.find((c) => c.name === ECHO_QUANTITY_TOOL.name);
      toolSelected = Boolean(call);
      argsCompliant = call ? argsComply(call.arguments) : false;
      strictToolSchemas = strict && toolSelected;
      break;
    } catch (e) {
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
          maxOutputTokens: 64,
        },
        signal,
      );
      noToolWhenNotNeeded = res.message.toolCalls.length === 0;
    } catch (e) {
      errors.push(`no-tool probe: ${(e as Error).message}`);
    }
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
    vision: false,
    ...(maxContextTokens === undefined ? {} : { maxContextTokens }),
    ...(maxOutputTokens === undefined ? {} : { maxOutputTokens }),
    source: 'probe',
    ...(conn.capabilities ?? {}),
  };
  if (conn.capabilities && Object.keys(conn.capabilities).length > 0) capabilities.source = 'manual_override';
  return { ok: mode !== 'read_only', capabilities, checks: { modelListed, toolSelected, argsCompliant, noToolWhenNotNeeded }, mode, errors };
}
