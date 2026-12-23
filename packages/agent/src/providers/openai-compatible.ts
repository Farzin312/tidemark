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

export { sanitizeWireToolSchema as sanitizeOpenAIToolSchema };

const VERCEL_AI_GATEWAY_HOST = 'ai-gateway.vercel.sh';

function isVercelAiGateway(baseUrl: string): boolean {
  try {
    return new URL(baseUrl).hostname === VERCEL_AI_GATEWAY_HOST;
  } catch {
    return false;
  }
}

/**
 * OpenAI-compatible `/v1/chat/completions` adapter. Covers OpenAI, Ollama (`/v1`), LM Studio,
 * vLLM, OpenRouter and any endpoint speaking the same wire format. `baseUrl` must include the
 * API prefix (e.g. `http://127.0.0.1:11434/v1`).
 */
export class OpenAICompatibleAdapter implements ChatProvider {
  readonly kind = 'openai_compatible' as const;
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

  private headers(): Record<string, string> {
    const h: Record<string, string> = { 'content-type': 'application/json', accept: 'application/json' };
    for (const [k, v] of Object.entries(this.connection.extraHeaders ?? {})) {
      if (k.toLowerCase() !== 'authorization') h[k] = v;
    }
    if (this.connection.apiKey) h.authorization = `Bearer ${this.connection.apiKey}`;
    return h;
  }

  buildBody(req: ChatRequest): Record<string, unknown> {
    const body: Record<string, unknown> = {
      model: this.connection.model,
      messages: req.messages.map(toOpenAIMessage),
      stream: false,
    };
    const maxTokens = req.maxOutputTokens ?? this.connection.maxOutputTokens;
    if (maxTokens !== undefined) body.max_tokens = maxTokens;
    if (req.tools && req.tools.length > 0) {
      body.tools = req.tools.map((t) => {
        const parameters = sanitizeWireToolSchema(t.inputSchema);
        const strict = req.strictTools === true && isStrictCompatibleSchema(parameters);
        return {
          type: 'function',
          function: {
            name: t.name,
            description: t.description,
            parameters,
            ...(strict ? { strict: true } : {}),
          },
        };
      });
      body.tool_choice = req.toolChoice ?? 'auto';
    }
    if (isVercelAiGateway(this.connection.baseUrl)) {
      // Privacy is enforced per request: route only to zero-retention, no-training providers and store nothing.
      // No `only` (standard gateway keys must work too) and no `tags` (they add a paid reporting surcharge).
      body.store = false;
      body.providerOptions = { gateway: { zeroDataRetention: true, disallowPromptTraining: true } };
      if (req.disableReasoning === true) body.reasoning = { enabled: false };
    }
    return body;
  }

  async complete(req: ChatRequest, signal?: AbortSignal): Promise<ChatResult> {
    const res = await requestWithRetry(
      this.fetchFn,
      joinUrl(this.connection.baseUrl, 'chat/completions'),
      { method: 'POST', headers: this.headers(), body: JSON.stringify(this.buildBody(req)) },
      this.policy,
      signal,
    );
    return parseOpenAIChatResponse(await readJson(res));
  }

  async listModels(signal?: AbortSignal): Promise<ModelInfo[]> {
    const res = await requestWithRetry(
      this.fetchFn,
      joinUrl(this.connection.baseUrl, 'models'),
      { method: 'GET', headers: this.headers() },
      { ...this.policy, retries: Math.min(this.policy.retries, 1) },
      signal,
    );
    const json = await readJson(res);
    const data = isRecord(json) && Array.isArray(json.data) ? json.data : [];
    const out: ModelInfo[] = [];
    for (const m of data) {
      if (isRecord(m) && typeof m.id === 'string') {
        const ctx = num(m.context_length) ?? num(m.max_model_len);
        out.push({ id: m.id, ...(ctx === undefined ? {} : { maxInputTokens: ctx }) });
      }
    }
    return out;
  }
}

export function toOpenAIMessage(m: ChatMessage): Record<string, unknown> {
  switch (m.role) {
    case 'system':
      return { role: 'system', content: m.content };
    case 'user':
      if (m.images && m.images.length > 0) {
        return {
          role: 'user',
          content: [
            { type: 'text', text: m.content },
            ...m.images.map((img) => ({ type: 'image_url', image_url: { url: `data:${img.mimeType};base64,${img.base64}` } })),
          ],
        };
      }
      return { role: 'user', content: m.content };
    case 'assistant': {
      const out: Record<string, unknown> = { role: 'assistant', content: m.content ?? null };
      if (m.toolCalls && m.toolCalls.length > 0) {
        out.tool_calls = m.toolCalls.map((tc) => ({
          id: tc.id,
          type: 'function',
          function: { name: tc.name, arguments: tc.argumentsRaw ?? JSON.stringify(tc.arguments ?? {}) },
        }));
      }
      return out;
    }
    case 'tool':
      return { role: 'tool', tool_call_id: m.toolCallId, content: m.content };
  }
}

function mapFinish(reason: unknown): FinishReason {
  switch (reason) {
    case 'stop':
      return 'stop';
    case 'tool_calls':
    case 'function_call':
      return 'tool_calls';
    case 'length':
      return 'length';
    case 'content_filter':
      return 'content_filter';
    default:
      return 'other';
  }
}

export function parseOpenAIUsage(u: unknown): TokenUsage | null {
  if (!isRecord(u)) return null;
  const prompt = num(u.prompt_tokens);
  const completion = num(u.completion_tokens);
  if (prompt === undefined || completion === undefined) return null;
  const details = isRecord(u.prompt_tokens_details) ? u.prompt_tokens_details : undefined;
  const cached = details ? num(details.cached_tokens) : undefined;
  // OpenAI reports cached tokens as a subset of prompt_tokens; normalise to "uncached + cached".
  return {
    inputTokens: Math.max(0, prompt - (cached ?? 0)),
    outputTokens: completion,
    ...(cached === undefined ? {} : { cachedInputTokens: cached }),
  };
}

export function parseOpenAIChatResponse(json: unknown): ChatResult {
  if (!isRecord(json) || !Array.isArray(json.choices) || json.choices.length === 0) {
    throw new ProviderError('BAD_RESPONSE', 'Provider response has no choices');
  }
  const choice = json.choices[0];
  if (!isRecord(choice) || !isRecord(choice.message)) throw new ProviderError('BAD_RESPONSE', 'Malformed choice');
  const msg = choice.message;
  const toolCalls: ToolCall[] = [];
  if (Array.isArray(msg.tool_calls)) {
    msg.tool_calls.forEach((tc, i) => {
      if (!isRecord(tc) || !isRecord(tc.function)) return;
      const name = typeof tc.function.name === 'string' ? tc.function.name : '';
      const raw = tc.function.arguments;
      const id = typeof tc.id === 'string' && tc.id ? tc.id : `call_${i}`;
      if (typeof raw === 'string') {
        try {
          toolCalls.push({ id, name, arguments: raw.trim() === '' ? {} : (JSON.parse(raw) as unknown), argumentsRaw: raw });
        } catch (e) {
          toolCalls.push({ id, name, arguments: undefined, argumentsRaw: raw, parseError: (e as Error).message });
        }
      } else {
        // Some local servers (e.g. older Ollama builds) return an object instead of a JSON string.
        toolCalls.push({ id, name, arguments: raw ?? {} });
      }
    });
  }
  const content = typeof msg.content === 'string' ? msg.content : null;
  const refusal = typeof msg.refusal === 'string' && msg.refusal ? msg.refusal : null;
  return {
    message: { content: content ?? refusal, toolCalls },
    finishReason: refusal ? 'refusal' : toolCalls.length > 0 ? 'tool_calls' : mapFinish(choice.finish_reason),
    usage: parseOpenAIUsage(json.usage),
    ...(typeof json.model === 'string' ? { model: json.model } : {}),
  };
}
