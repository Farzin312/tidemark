import {
  DEFAULT_HOSTED_TIMEOUT_MS,
  DEFAULT_LOCAL_TIMEOUT_MS,
  defaultSleep,
  isRecord,
  joinUrl,
  num,
  readJson,
  requestWithRetry,
  type RetryPolicy,
} from './http';
import { isStrictCompatibleSchema, sanitizeWireToolSchema } from './schema';
import {
  ProviderError,
  type AdapterOptions,
  type ChatMessage,
  type ChatProvider,
  type ChatRequest,
  type ChatResult,
  type FinishReason,
  type ModelInfo,
  type ResolvedConnection,
  type TokenUsage,
  type ToolCall,
} from './types';

export const ANTHROPIC_API_VERSION = '2023-06-01';
export const ANTHROPIC_DEFAULT_BASE_URL = 'https://api.anthropic.com';
const DEFAULT_MAX_TOKENS = 16_000;

type AnthropicBlock = Record<string, unknown>;
type AnthropicMessage = { role: 'user' | 'assistant'; content: AnthropicBlock[] };

/**
 * Anthropic Messages API adapter (`POST /v1/messages`).
 *
 * Raw HTTP rather than `@anthropic-ai/sdk`: every BYOM request must go through the caller-injected,
 * egress-pinned `fetchFn` (02 §7.3), and the SDK is not a workspace dependency.
 *
 * - `tool_choice` is always `auto`: current Claude models reject forced `any`/`tool` (02 §5.2).
 * - `strict: true` is set at the top level of each tool only when the probe confirmed support.
 * - No `temperature`/`thinking` parameters are sent (both are model-gated on current models).
 */
export class AnthropicMessagesAdapter implements ChatProvider {
  readonly kind = 'anthropic_messages' as const;
  readonly connection: ResolvedConnection;
  private readonly fetchFn: AdapterOptions['fetchFn'];
  private readonly policy: RetryPolicy;

  constructor(opts: AdapterOptions) {
    this.connection = opts.connection;
    this.fetchFn = opts.fetchFn;
    this.policy = {
      retries: opts.retries ?? 2,
      baseDelayMs: opts.retryBaseDelayMs ?? 250,
      timeoutMs: opts.connection.timeoutMs ?? (opts.connection.isLocal ? DEFAULT_LOCAL_TIMEOUT_MS : DEFAULT_HOSTED_TIMEOUT_MS),
      sleep: opts.sleep ?? defaultSleep,
      random: opts.random ?? Math.random,
    };
  }

  private base(): string {
    const b = this.connection.baseUrl || ANTHROPIC_DEFAULT_BASE_URL;
    // Accept both `https://api.anthropic.com` and `https://api.anthropic.com/v1`.
    return b.replace(/\/+$/, '').replace(/\/v1$/, '');
  }

  private headers(): Record<string, string> {
    const h: Record<string, string> = {
      'content-type': 'application/json',
      accept: 'application/json',
      'anthropic-version': ANTHROPIC_API_VERSION,
    };
    for (const [k, v] of Object.entries(this.connection.extraHeaders ?? {})) {
      const lk = k.toLowerCase();
      if (lk !== 'x-api-key' && lk !== 'authorization') h[k] = v;
    }
    if (this.connection.apiKey) h['x-api-key'] = this.connection.apiKey;
    return h;
  }

  buildBody(req: ChatRequest): Record<string, unknown> {
    const systemParts = req.messages.filter((m): m is Extract<ChatMessage, { role: 'system' }> => m.role === 'system');
    const body: Record<string, unknown> = {
      model: this.connection.model,
      max_tokens: req.maxOutputTokens ?? this.connection.maxOutputTokens ?? DEFAULT_MAX_TOKENS,
      messages: toAnthropicMessages(req.messages),
    };
    if (systemParts.length > 0) body.system = systemParts.map((m) => m.content).join('\n\n');
    if (req.tools && req.tools.length > 0 && req.toolChoice !== 'none') {
      body.tools = req.tools.map((t) => {
        const inputSchema = sanitizeWireToolSchema(t.inputSchema);
        return {
          name: t.name,
          description: t.description,
          input_schema: inputSchema,
          ...(req.strictTools === true && isStrictCompatibleSchema(inputSchema) ? { strict: true } : {}),
        };
      });
      body.tool_choice = { type: 'auto' };
    }
    return body;
  }

  async complete(req: ChatRequest, signal?: AbortSignal): Promise<ChatResult> {
    const res = await requestWithRetry(
      this.fetchFn,
      joinUrl(this.base(), 'v1/messages'),
      { method: 'POST', headers: this.headers(), body: JSON.stringify(this.buildBody(req)) },
      this.policy,
      signal,
    );
    return parseAnthropicResponse(await readJson(res));
  }

  async listModels(signal?: AbortSignal): Promise<ModelInfo[]> {
    const res = await requestWithRetry(
      this.fetchFn,
      joinUrl(this.base(), 'v1/models?limit=1000'),
      { method: 'GET', headers: this.headers() },
      { ...this.policy, retries: Math.min(this.policy.retries, 1) },
      signal,
    );
    const json = await readJson(res);
    const data = isRecord(json) && Array.isArray(json.data) ? json.data : [];
    const out: ModelInfo[] = [];
    for (const m of data) {
      if (!isRecord(m) || typeof m.id !== 'string') continue;
      const maxIn = num(m.max_input_tokens);
      const maxOut = num(m.max_tokens);
      out.push({
        id: m.id,
        ...(typeof m.display_name === 'string' ? { displayName: m.display_name } : {}),
        ...(maxIn === undefined ? {} : { maxInputTokens: maxIn }),
        ...(maxOut === undefined ? {} : { maxOutputTokens: maxOut }),
      });
    }
    return out;
  }
}

/**
 * Converts neutral messages into Anthropic's alternating user/assistant turns. Consecutive tool
 * results are merged into ONE user message (splitting them discourages parallel tool use).
 */
export function toAnthropicMessages(messages: ChatMessage[]): AnthropicMessage[] {
  const out: AnthropicMessage[] = [];
  const push = (role: 'user' | 'assistant', blocks: AnthropicBlock[]) => {
    const last = out[out.length - 1];
    if (last && last.role === role) last.content.push(...blocks);
    else out.push({ role, content: [...blocks] });
  };
  for (const m of messages) {
    switch (m.role) {
      case 'system':
        break;
      case 'user':
        // Anthropic recommends images before the text that refers to them.
        push('user', [
          ...(m.images ?? []).map((img) => ({ type: 'image', source: { type: 'base64', media_type: img.mimeType, data: img.base64 } })),
          { type: 'text', text: m.content },
        ]);
        break;
      case 'assistant': {
        const blocks: AnthropicBlock[] = [];
        if (m.content) blocks.push({ type: 'text', text: m.content });
        for (const tc of m.toolCalls ?? []) {
          blocks.push({ type: 'tool_use', id: tc.id, name: tc.name, input: isRecord(tc.arguments) ? tc.arguments : {} });
        }
        if (blocks.length > 0) push('assistant', blocks);
        break;
      }
      case 'tool':
        push('user', [
          { type: 'tool_result', tool_use_id: m.toolCallId, content: m.content, ...(m.isError ? { is_error: true } : {}) },
        ]);
        break;
    }
  }
  return out;
}

function mapStop(reason: unknown): FinishReason {
  switch (reason) {
    case 'end_turn':
    case 'stop_sequence':
      return 'stop';
    case 'tool_use':
      return 'tool_calls';
    case 'max_tokens':
      return 'length';
    case 'refusal':
      return 'refusal';
    default:
      return 'other';
  }
}

export function parseAnthropicUsage(u: unknown): TokenUsage | null {
  if (!isRecord(u)) return null;
  const input = num(u.input_tokens);
  const output = num(u.output_tokens);
  if (input === undefined || output === undefined) return null;
  const cacheRead = num(u.cache_read_input_tokens);
  const cacheWrite = num(u.cache_creation_input_tokens);
  // Anthropic's input_tokens already excludes cache reads/writes.
  return {
    inputTokens: input,
    outputTokens: output,
    ...(cacheRead ? { cachedInputTokens: cacheRead } : {}),
    ...(cacheWrite ? { cacheWriteInputTokens: cacheWrite } : {}),
  };
}

export function parseAnthropicResponse(json: unknown): ChatResult {
  if (!isRecord(json) || !Array.isArray(json.content)) {
    throw new ProviderError('BAD_RESPONSE', 'Anthropic response has no content array');
  }
  const stop = mapStop(json.stop_reason);
  const texts: string[] = [];
  const toolCalls: ToolCall[] = [];
  // Check stop_reason before trusting content: a refusal carries no tool calls to run.
  for (const block of json.content) {
    if (!isRecord(block)) continue;
    if (block.type === 'text' && typeof block.text === 'string') texts.push(block.text);
    else if (block.type === 'tool_use' && stop !== 'refusal') {
      toolCalls.push({
        id: typeof block.id === 'string' ? block.id : `toolu_${toolCalls.length}`,
        name: typeof block.name === 'string' ? block.name : '',
        // Always parsed JSON (never raw-string matched).
        arguments: block.input ?? {},
      });
    }
  }
  return {
    message: { content: texts.length > 0 ? texts.join('\n') : null, toolCalls },
    finishReason: stop === 'tool_calls' || toolCalls.length > 0 ? (stop === 'length' ? 'length' : 'tool_calls') : stop,
    usage: parseAnthropicUsage(json.usage),
    ...(typeof json.model === 'string' ? { model: json.model } : {}),
  };
}
