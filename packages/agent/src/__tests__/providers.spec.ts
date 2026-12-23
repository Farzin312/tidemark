import { listToolDescriptors, TOOL_NAMES } from '@cadence/contracts';
import { describe, expect, it } from 'vitest';
import {
  AnthropicMessagesAdapter,
  CircuitBreaker,
  OpenAICompatibleAdapter,
  OpenAICompatibleSttAdapter,
  OpenAICompatibleTtsAdapter,
  ProviderError,
  probeModelConnection,
  type ChatProvider,
  type ChatRequest,
  type FetchFn,
  type ResolvedConnection,
} from '../index';

type Captured = { url: string; init: RequestInit };

function mockFetch(responses: Array<() => Response>, captured: Captured[] = []): FetchFn {
  let i = 0;
  return async (url, init) => {
    captured.push({ url, init: init ?? {} });
    const next = responses[i++];
    if (!next) throw new Error('no more responses');
    return next();
  };
}
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

const base: ResolvedConnection = { id: 'c', kind: 'openai_compatible', baseUrl: 'http://127.0.0.1:11434/v1/', model: 'qwen', isLocal: true };
const noSleep = { sleep: async () => {}, random: () => 0 };

describe('OpenAICompatibleAdapter', () => {
  it('sends tools as functions, parses tool calls and normalises cached usage', async () => {
    const cap: Captured[] = [];
    const fetchFn = mockFetch(
      [
        () =>
          json({
            model: 'qwen',
            choices: [
              {
                finish_reason: 'tool_calls',
                message: { content: null, tool_calls: [{ id: 'a', type: 'function', function: { name: 'echo_quantity', arguments: '{"quantity":42,"unit":"g"}' } }] },
              },
            ],
            usage: { prompt_tokens: 100, completion_tokens: 10, prompt_tokens_details: { cached_tokens: 40 } },
          }),
      ],
      cap,
    );
    const a = new OpenAICompatibleAdapter({ connection: { ...base, apiKey: 'sk-x', extraHeaders: { 'X-Title': 'Cadence' } }, fetchFn, ...noSleep });
    const res = await a.complete({
      messages: [{ role: 'user', content: 'hi' }],
      tools: [{ name: 'echo_quantity', description: 'd', inputSchema: { type: 'object' } }],
      strictTools: true,
    });
    expect(cap[0]!.url).toBe('http://127.0.0.1:11434/v1/chat/completions');
    const headers = cap[0]!.init.headers as Record<string, string>;
    expect(headers.authorization).toBe('Bearer sk-x');
    expect(headers['X-Title']).toBe('Cadence');
    const body = JSON.parse(cap[0]!.init.body as string) as { tools: Array<{ function: { strict?: boolean } }>; tool_choice: string };
    expect(body.tools[0]!.function.strict).toBe(true);
    expect(body.tool_choice).toBe('auto');
    expect(cap[0]!.init.redirect).toBe('manual');
    expect(res.message.toolCalls[0]).toMatchObject({ name: 'echo_quantity', arguments: { quantity: 42, unit: 'g' } });
    expect(res.usage).toEqual({ inputTokens: 60, outputTokens: 10, cachedInputTokens: 40 });
  });

  it('keeps unparseable tool arguments for the repair loop', async () => {
    const fetchFn = mockFetch([
      () => json({ choices: [{ message: { tool_calls: [{ id: 'a', function: { name: 'x', arguments: '{"q":' } }] } }] }),
    ]);
    const res = await new OpenAICompatibleAdapter({ connection: base, fetchFn, ...noSleep }).complete({ messages: [] });
    expect(res.message.toolCalls[0]!.parseError).toBeDefined();
    expect(res.usage).toBeNull();
  });

  it('retries 429 honouring Retry-After and 5xx, but not 400', async () => {
    const slept: number[] = [];
    const fetchFn = mockFetch([
      () => json({}, 429, { 'retry-after': '2' }),
      () => json({}, 503),
      () => json({ choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] }),
    ]);
    const a = new OpenAICompatibleAdapter({ connection: base, fetchFn, sleep: async (ms) => void slept.push(ms), random: () => 0 });
    const res = await a.complete({ messages: [] });
    expect(res.message.content).toBe('ok');
    expect(slept[0]).toBe(2000);

    const bad = new OpenAICompatibleAdapter({ connection: base, fetchFn: mockFetch([() => json({ error: 'x' }, 400)]), ...noSleep });
    await expect(bad.complete({ messages: [] })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });

  it('enforces zero retention, no training and store:false on Vercel AI Gateway', async () => {
    const cap: Captured[] = [];
    const ok = () => json({ choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] });
    const a = new OpenAICompatibleAdapter({
      connection: { ...base, baseUrl: 'https://AI-Gateway.vercel.sh/v1', model: 'deepseek/deepseek-v4.1-flash-1214', isLocal: false },
      fetchFn: mockFetch([ok, ok], cap),
      ...noSleep,
    });
    await a.complete({ messages: [] });
    await a.complete({ messages: [], disableReasoning: true });
    const [plain, direct] = cap.map((c) => JSON.parse(c.init.body as string) as Record<string, unknown>);
    // Exact match: no `only` (standard keys must work) and no `tags` (paid reporting).
    const providerOptions = { gateway: { zeroDataRetention: true, disallowPromptTraining: true } };
    expect(plain).toMatchObject({ store: false });
    expect(plain!.providerOptions).toEqual(providerOptions);
    expect(plain).not.toHaveProperty('reasoning');
    expect(direct).toMatchObject({ store: false, reasoning: { enabled: false } });
    expect(direct!.providerOptions).toEqual(providerOptions);
  });

  it.each([
    'https://api.openai.com/v1',
    'https://openrouter.ai/api/v1',
    'http://127.0.0.1:11434/v1',
    'https://ai-gateway.vercel.sh.example.test/v1',
    'https://proxy.example.test/ai-gateway.vercel.sh/v1',
    'not a url',
  ])('sends no gateway-only fields to %s', (baseUrl) => {
    const a = new OpenAICompatibleAdapter({ connection: { ...base, baseUrl }, fetchFn: mockFetch([]), ...noSleep });
    expect(a.buildBody({ messages: [], maxOutputTokens: 9, disableReasoning: true })).toEqual({ model: 'qwen', messages: [], stream: false, max_tokens: 9 });
  });
});

describe('AnthropicMessagesAdapter', () => {
  it('maps system/tool turns, sends strict tools with tool_choice auto, parses tool_use + cache usage', async () => {
    const cap: Captured[] = [];
    const fetchFn = mockFetch(
      [
        () =>
          json({
            model: 'claude-opus-5-5',
            stop_reason: 'tool_use',
            content: [
              { type: 'text', text: 'Calling' },
              { type: 'tool_use', id: 'toolu_1', name: 'echo_quantity', input: { quantity: 42, unit: 'g' } },
            ],
            usage: { input_tokens: 50, output_tokens: 20, cache_read_input_tokens: 400 },
          }),
      ],
      cap,
    );
    const a = new AnthropicMessagesAdapter({
      connection: { id: 'a', kind: 'anthropic_messages', baseUrl: 'https://api.anthropic.com/v1', model: 'claude-opus-5-5', apiKey: 'sk-ant', isLocal: false },
      fetchFn,
      ...noSleep,
    });
    const res = await a.complete({
      messages: [
        { role: 'system', content: 'sys' },
        { role: 'user', content: 'u' },
        { role: 'assistant', content: null, toolCalls: [{ id: 't1', name: 'x', arguments: { a: 1 } }, { id: 't2', name: 'x', arguments: {} }] },
        { role: 'tool', toolCallId: 't1', name: 'x', content: '{}' },
        { role: 'tool', toolCallId: 't2', name: 'x', content: '{}', isError: true },
      ],
      tools: [{ name: 'x', description: 'd', inputSchema: { type: 'object', additionalProperties: false } }],
      strictTools: true,
    });
    expect(cap[0]!.url).toBe('https://api.anthropic.com/v1/messages');
    const h = cap[0]!.init.headers as Record<string, string>;
    expect(h['x-api-key']).toBe('sk-ant');
    expect(h['anthropic-version']).toBe('2023-06-01');
    const body = JSON.parse(cap[0]!.init.body as string) as Record<string, unknown> & {
      messages: Array<{ role: string; content: Array<{ type: string }> }>;
      tools: Array<{ strict?: boolean; input_schema: unknown }>;
    };
    expect(body.system).toBe('sys');
    expect(body.tool_choice).toEqual({ type: 'auto' });
    expect(body.tools[0]!.strict).toBe(true);
    expect(body).not.toHaveProperty('temperature');
    // Both tool results merged into ONE user turn.
    expect(body.messages).toHaveLength(3);
    expect(body.messages[2]!.content.map((b) => b.type)).toEqual(['tool_result', 'tool_result']);
    expect(res.finishReason).toBe('tool_calls');
    expect(res.message.toolCalls[0]).toMatchObject({ id: 'toolu_1', arguments: { quantity: 42, unit: 'g' } });
    expect(res.usage).toEqual({ inputTokens: 50, outputTokens: 20, cachedInputTokens: 400 });
  });

  it('surfaces refusal and drops tool calls', async () => {
    const fetchFn = mockFetch([() => json({ stop_reason: 'refusal', content: [{ type: 'tool_use', id: 'x', name: 'y', input: {} }], usage: { input_tokens: 1, output_tokens: 1 } })]);
    const a = new AnthropicMessagesAdapter({ connection: { ...base, kind: 'anthropic_messages', isLocal: false }, fetchFn, ...noSleep });
    const res = await a.complete({ messages: [{ role: 'user', content: 'u' }] });
    expect(res.finishReason).toBe('refusal');
    expect(res.message.toolCalls).toHaveLength(0);
  });
});

describe('probeModelConnection', () => {
  it('classifies a compliant model as native tool calling', async () => {
    const toolResp = () =>
      json({ choices: [{ message: { tool_calls: [{ id: 'a', function: { name: 'echo_quantity', arguments: '{"quantity":42,"unit":"g"}' } }] } }] });
    const fetchFn = mockFetch([
      () => json({ data: [{ id: 'qwen' }] }),
      () => json({ error: 'strict unsupported' }, 400),
      toolResp,
      () => json({ choices: [{ message: { content: 'OK' }, finish_reason: 'stop' }] }),
    ]);
    const res = await probeModelConnection(new OpenAICompatibleAdapter({ connection: base, fetchFn, ...noSleep }));
    expect(res.mode).toBe('native');
    expect(res.capabilities).toMatchObject({ tools: true, strictToolSchemas: false, forcedToolChoice: false, source: 'probe' });
    expect(res.checks).toEqual({ modelListed: true, toolSelected: true, argsCompliant: true, noToolWhenNotNeeded: true });
  });

  it('leaves reasoning models room to answer: larger budgets, thinking off for the short checks', async () => {
    const seen: ChatRequest[] = [];
    const provider: ChatProvider = {
      kind: 'openai_compatible',
      connection: base,
      listModels: async () => [],
      complete: async (req) => {
        seen.push(req);
        const toolCalls = seen.length === 1 ? [{ id: 'a', name: 'echo_quantity', arguments: { quantity: 42, unit: 'g' } }] : [];
        return { message: { content: 'red', toolCalls }, finishReason: 'stop', usage: null };
      },
    };
    const res = await probeModelConnection(provider);
    expect(res).toMatchObject({ mode: 'native_strict', capabilities: { tools: true, vision: true } });
    expect(seen.map((r) => [r.maxOutputTokens, r.disableReasoning])).toEqual([[512, undefined], [128, true], [64, true]]);
  });
});

describe('CircuitBreaker', () => {
  it('opens after 5 consecutive failures, half-opens after cooldown, closes on success', async () => {
    let t = 0;
    const b = new CircuitBreaker({ now: () => t });
    for (let i = 0; i < 5; i++) b.recordFailure();
    expect(b.getState()).toBe('open');
    await expect(b.execute(async () => 1)).rejects.toMatchObject({ code: 'CIRCUIT_OPEN' });
    t = 30_000;
    expect(b.getState()).toBe('half_open');
    expect(b.tryAcquire()).toBe(true);
    expect(b.tryAcquire()).toBe(false); // single trial
    b.recordSuccess();
    expect(b.getState()).toBe('closed');
  });

  it('opens at ≥50% failures over a full 20-call window', () => {
    const b = new CircuitBreaker();
    for (let i = 0; i < 19; i++) (i % 2 === 0 ? b.recordSuccess() : b.recordFailure());
    expect(b.getState()).toBe('closed');
    b.recordFailure(); // 20th call: 10/20 failures
    expect(b.getState()).toBe('open');
  });

  it('a failed half-open trial re-opens', () => {
    let t = 0;
    const b = new CircuitBreaker({ now: () => t, consecutiveFailureThreshold: 1 });
    b.recordFailure();
    t = 31_000;
    expect(b.tryAcquire()).toBe(true);
    b.recordFailure();
    expect(b.getState()).toBe('open');
  });
});

describe('voice adapters', () => {
  it('STT uploads multipart and prices audio', async () => {
    const cap: Captured[] = [];
    const fetchFn = mockFetch([() => json({ text: ' 180 grams rice ', duration: 60 })], cap);
    const stt = new OpenAICompatibleSttAdapter({
      connection: {
        ...base,
        isLocal: false,
        model: 'whisper-1',
        pricing: { currency: 'USD', asOf: '2026-11-01', inputPerMTokUsd: 0, outputPerMTokUsd: 0, audioPerMinuteUsd: 0.006 },
      },
      fetchFn,
      ...noSleep,
    });
    const res = await stt.transcribe({ audio: new Blob([new Uint8Array(10)], { type: 'audio/mp4' }), filename: 'v.m4a' });
    expect(cap[0]!.url).toBe('http://127.0.0.1:11434/v1/audio/transcriptions');
    expect(cap[0]!.init.body).toBeInstanceOf(FormData);
    expect((cap[0]!.init.body as FormData).get('model')).toBe('whisper-1');
    expect(res.text).toBe('180 grams rice');
    expect(res.cost).toMatchObject({ costUsdMicros: 6000, costBasis: 'priced' });
  });

  it('STT rejects audio over 120 s; TTS is off by default', async () => {
    const stt = new OpenAICompatibleSttAdapter({ connection: base, fetchFn: mockFetch([]), ...noSleep });
    await expect(stt.transcribe({ audio: new Blob([]), filename: 'a.webm', durationSeconds: 121 })).rejects.toBeInstanceOf(ProviderError);
    const tts = new OpenAICompatibleTtsAdapter({ connection: base, fetchFn: mockFetch([]) });
    expect(tts.enabled).toBe(false);
    await expect(tts.synthesize('hi')).rejects.toMatchObject({ code: 'TTS_DISABLED' });
  });

  it('strips object-level oneOf/$schema and omits strict on optional/bounded schemas', () => {
    const a = new OpenAICompatibleAdapter({ connection: base, fetchFn: mockFetch([]), ...noSleep });
    const body = a.buildBody({
      messages: [{ role: 'user', content: 'hi' }],
      strictTools: true,
      tools: [
        {
          name: 'echo_quantity',
          description: 'strict ok',
          inputSchema: {
            $schema: 'https://json-schema.org/draft/2020-12/schema',
            type: 'object',
            additionalProperties: false,
            required: ['quantity'],
            properties: { quantity: { type: 'number' } },
          },
        },
        {
          name: 'foods_search',
          description: 'optional + oneOf',
          inputSchema: {
            $schema: 'https://json-schema.org/draft/2020-12/schema',
            type: 'object',
            additionalProperties: false,
            properties: {
              query: { type: 'string', minLength: 1 },
              barcode: { type: 'string' },
              items: {
                type: 'array',
                items: {
                  type: 'object',
                  additionalProperties: false,
                  properties: { food_id: { type: 'string' }, text: { type: 'string' } },
                  oneOf: [{ required: ['food_id'] }, { required: ['text'] }],
                },
              },
            },
            oneOf: [{ required: ['query'] }, { required: ['barcode'] }],
          },
        },
      ],
    }) as { tools: Array<{ function: { name: string; strict?: boolean; parameters: Record<string, unknown> } }> };

    const echoTool = body.tools[0]!.function;
    expect(echoTool.strict).toBe(true);
    expect(echoTool.parameters.$schema).toBeUndefined();

    const searchTool = body.tools[1]!.function;
    expect(searchTool.strict).toBeUndefined();
    expect(searchTool.parameters.$schema).toBeUndefined();
    expect(searchTool.parameters.oneOf).toBeUndefined();
    const itemSchema = ((searchTool.parameters.properties as Record<string, unknown>).items as { items: Record<string, unknown> }).items;
    expect(itemSchema.oneOf).toBeUndefined();
  });
  it('builds wire-safe OpenAI functions from all 24 application contracts', () => {
    const adapter = new OpenAICompatibleAdapter({ connection: base, fetchFn: mockFetch([]), ...noSleep });
    const tools = listToolDescriptors().map(({ name, description, inputSchema }) => ({
      name, description, inputSchema: { ...inputSchema, type: 'object' as const },
    }));
    const body = adapter.buildBody({ messages: [{ role: 'user', content: 'Hi' }], strictTools: true, tools }) as {
      tools: { function: { name: string; strict?: boolean; parameters: Record<string, unknown> } }[];
    };
    expect(body.tools).toHaveLength(24);
    expect(body.tools.map(({ function: { name } }) => name)).toEqual(TOOL_NAMES);
    for (const { function: tool } of body.tools) {
      expect(tool.parameters).toMatchObject({ type: 'object', additionalProperties: false });
      expect(JSON.stringify(tool.parameters)).not.toMatch(/"oneOf"|"\$schema"/);
      if (['foods_manage', 'recipes_manage', 'exercises_manage', 'workouts_query'].includes(tool.name)) {
        expect(tool.strict).toBeUndefined();
      }
    }
  });

});
