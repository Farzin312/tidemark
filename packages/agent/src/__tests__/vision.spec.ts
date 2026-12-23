import { describe, expect, it } from 'vitest';
import {
  AnthropicMessagesAdapter,
  OpenAICompatibleAdapter,
  probeModelConnection,
  probeVision,
  toAnthropicMessages,
  VISION_PROBE_PNG_BASE64,
  type ChatMessage,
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
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const noSleep = { sleep: async () => {}, random: () => 0, retries: 0 };

const openai: ResolvedConnection = { id: 'o', kind: 'openai_compatible', baseUrl: 'https://api.example.test/v1', model: 'gpt-vision', isLocal: false };
const anthropic: ResolvedConnection = { id: 'a', kind: 'anthropic_messages', baseUrl: 'https://api.anthropic.com', model: 'claude-opus-5-5', isLocal: false };

const imageTurn: ChatMessage = {
  role: 'user',
  content: 'What is on this plate?',
  images: [
    { mimeType: 'image/jpeg', base64: '/9j/AAAA' },
    { mimeType: 'image/webp', base64: 'UklGRgAA' },
  ],
};

const toolResp = () =>
  json({ choices: [{ message: { tool_calls: [{ id: 'a', function: { name: 'echo_quantity', arguments: '{"quantity":42,"unit":"g"}' } }] } }] });
const okResp = () => json({ choices: [{ message: { content: 'OK' }, finish_reason: 'stop' }] });

describe('multimodal payload serialization', () => {
  it('OpenAI-compatible: user turn with images becomes text + image_url data-URI parts', () => {
    const body = new OpenAICompatibleAdapter({ connection: openai, fetchFn: mockFetch([]) }).buildBody({ messages: [{ role: 'system', content: 'sys' }, imageTurn] });
    const messages = body.messages as Array<Record<string, unknown>>;
    expect(messages[0]).toEqual({ role: 'system', content: 'sys' });
    expect(messages[1]).toEqual({
      role: 'user',
      content: [
        { type: 'text', text: 'What is on this plate?' },
        { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,/9j/AAAA' } },
        { type: 'image_url', image_url: { url: 'data:image/webp;base64,UklGRgAA' } },
      ],
    });
  });

  it('OpenAI-compatible: text-only user turns keep the plain string content', () => {
    const body = new OpenAICompatibleAdapter({ connection: openai, fetchFn: mockFetch([]) }).buildBody({ messages: [{ role: 'user', content: 'hi', images: [] }] });
    expect((body.messages as unknown[])[0]).toEqual({ role: 'user', content: 'hi' });
  });

  it('Anthropic: images become base64 image blocks ahead of the text block', async () => {
    const cap: Captured[] = [];
    const fetchFn = mockFetch([() => json({ content: [{ type: 'text', text: 'a bowl of rice' }], stop_reason: 'end_turn', usage: { input_tokens: 9, output_tokens: 4 } })], cap);
    const res = await new AnthropicMessagesAdapter({ connection: anthropic, fetchFn, ...noSleep }).complete({ messages: [imageTurn] });
    expect(res.message.content).toBe('a bowl of rice');
    const body = JSON.parse(cap[0]!.init.body as string) as { messages: Array<{ role: string; content: unknown[] }> };
    expect(body.messages).toEqual([
      {
        role: 'user',
        content: [
          { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: '/9j/AAAA' } },
          { type: 'image', source: { type: 'base64', media_type: 'image/webp', data: 'UklGRgAA' } },
          { type: 'text', text: 'What is on this plate?' },
        ],
      },
    ]);
    // Text-only user turns are unchanged.
    expect(toAnthropicMessages([{ role: 'user', content: 'hi' }])).toEqual([{ role: 'user', content: [{ type: 'text', text: 'hi' }] }]);
  });
});

describe('vision probe', () => {
  it('probeVision sends the probe PNG and reports vision when the colour is named', async () => {
    const cap: Captured[] = [];
    const fetchFn = mockFetch([() => json({ choices: [{ message: { content: 'Red.' }, finish_reason: 'stop' }] })], cap);
    const r = await probeVision(new OpenAICompatibleAdapter({ connection: openai, fetchFn, ...noSleep }));
    expect(r).toEqual({ vision: true });
    const body = JSON.parse(cap[0]!.init.body as string) as { messages: Array<{ content: Array<{ type: string; image_url?: { url: string } }> }> };
    expect(body.messages[0]!.content[1]!.image_url!.url).toBe(`data:image/png;base64,${VISION_PROBE_PNG_BASE64}`);
  });

  it('probeVision is not starved by a reasoning model behind Vercel AI Gateway', async () => {
    const cap: Captured[] = [];
    // Mirrors the live failure: with thinking on, or too small a budget, the reply is empty with finish_reason "length".
    const fetchFn: FetchFn = async (url, init) => {
      cap.push({ url, init: init ?? {} });
      const body = JSON.parse(init!.body as string) as { max_tokens: number; reasoning?: { enabled: boolean } };
      const answered = body.reasoning?.enabled === false && body.max_tokens >= 64;
      return json({ choices: [{ message: { content: answered ? 'red' : '' }, finish_reason: answered ? 'stop' : 'length' }] });
    };
    const connection = { ...openai, baseUrl: 'https://ai-gateway.vercel.sh/v1', model: 'deepseek/deepseek-v4.1-flash-1214' };
    expect(await probeVision(new OpenAICompatibleAdapter({ connection, fetchFn, ...noSleep }))).toEqual({ vision: true });
    expect(JSON.parse(cap[0]!.init.body as string)).toMatchObject({
      max_tokens: 64, reasoning: { enabled: false }, store: false,
      providerOptions: { gateway: { zeroDataRetention: true, disallowPromptTraining: true } },
    });
  });

  it('probeVision maps provider rejection and text-only replies to vision:false without throwing', async () => {
    const rejected = await probeVision(
      new OpenAICompatibleAdapter({ connection: openai, fetchFn: mockFetch([() => json({ error: { message: 'image input is not supported' } }, 400)]), ...noSleep }),
    );
    expect(rejected.vision).toBe(false);
    expect(rejected.error).toMatch(/vision probe/);
    const blind = await probeVision(
      new OpenAICompatibleAdapter({ connection: openai, fetchFn: mockFetch([() => json({ choices: [{ message: { content: 'I cannot see images.' } }] })]), ...noSleep }),
    );
    expect(blind.vision).toBe(false);
  });

  it('probeModelConnection detects vision on a compliant multimodal model', async () => {
    const fetchFn = mockFetch([() => json({ data: [{ id: 'gpt-vision' }] }), toolResp, okResp, () => json({ choices: [{ message: { content: 'red' } }] })]);
    const res = await probeModelConnection(new OpenAICompatibleAdapter({ connection: openai, fetchFn, ...noSleep }));
    expect(res.ok).toBe(true);
    expect(res.capabilities.vision).toBe(true);
    expect(res.errors).toEqual([]);
  });

  it('probeModelConnection keeps the probe alive when the provider rejects images (Anthropic)', async () => {
    const anthropicTool = () =>
      json({ content: [{ type: 'tool_use', id: 't', name: 'echo_quantity', input: { quantity: 42, unit: 'g' } }], stop_reason: 'tool_use' });
    const anthropicText = () => json({ content: [{ type: 'text', text: 'OK' }], stop_reason: 'end_turn' });
    const fetchFn = mockFetch([
      () => json({ data: [{ id: 'claude-opus-5-5' }] }),
      anthropicTool,
      anthropicText,
      () => json({ type: 'error', error: { type: 'invalid_request_error', message: 'images unsupported' } }, 400),
    ]);
    const res = await probeModelConnection(new AnthropicMessagesAdapter({ connection: anthropic, fetchFn, ...noSleep }));
    expect(res.ok).toBe(true);
    expect(res.mode).toBe('native_strict');
    expect(res.capabilities.vision).toBe(false);
  });

  it('a saved capabilities.vision override wins and skips the image request', async () => {
    const cap: Captured[] = [];
    const fetchFn = mockFetch([() => json({ data: [] }), toolResp, okResp], cap);
    const res = await probeModelConnection(new OpenAICompatibleAdapter({ connection: { ...openai, capabilities: { vision: true } }, fetchFn, ...noSleep }));
    expect(cap).toHaveLength(3);
    expect(res.capabilities.vision).toBe(true);
    expect(res.capabilities.source).toBe('manual_override');
  });

  it('opts.vision=false skips the image probe; unreachable endpoints are not image-probed', async () => {
    const cap: Captured[] = [];
    const res = await probeModelConnection(new OpenAICompatibleAdapter({ connection: openai, fetchFn: mockFetch([() => json({ data: [] }), toolResp, okResp], cap), ...noSleep }), undefined, { vision: false });
    expect(cap).toHaveLength(3);
    expect(res.capabilities.vision).toBe(false);

    const down: Captured[] = [];
    const dead = await probeModelConnection(new OpenAICompatibleAdapter({ connection: openai, fetchFn: mockFetch([], down), ...noSleep }));
    expect(dead.capabilities.vision).toBe(false);
    expect(down.every((c) => !String(c.init.body ?? '').includes('image_url'))).toBe(true);
  });
});
