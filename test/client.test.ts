import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ANTHROPIC_URL,
  createAiClient,
  customChatUrl,
  ENGLISH_INSTRUCTION,
  HORDE_URL,
  LLM7_URL,
  normalizeOrder,
  OzAiError,
  POLLINATIONS_URL,
  pickHordeModel,
  toAnthropicBody,
  withEnglish,
} from '../src/index.js';
import { anthropicSse, brokenSse, hang, MemoryStorage, mockFetch, sse, status } from './helpers.js';

const GEMINI = 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions';
const GROQ = 'https://api.groq.com/openai/v1/chat/completions';
const HORDE_CHAT = `${HORDE_URL}/chat/completions`;
const HORDE_MODELS = `${HORDE_URL}/models`;
const models = () => Response.json({ data: [{ id: 'koboldcpp/gemma-4-12B-it' }, { id: 'koboldcpp/Qwen3-1.7B' }] });
const messages = [{ role: 'user' as const, content: 'hi' }];
const g = globalThis as Record<string, unknown>;
const OFF = {
  g4f: false,
  'g4f-oss': false,
  'g4f-nvidia': false,
  'g4f-groq': false,
  'g4f-community': false,
  grexlabs: false,
} as const;
const OLD = { enabled: { ...OFF }, defaultRetries: 0 };

afterEach(() => {
  vi.useRealTimers();
  delete g.LanguageModel;
});

describe('createAiClient chain order', () => {
  it('defaults to gpt4free, Pollinations, GrexLabs, then on-device; BYOK only with a key; opt-in tiers off', () => {
    expect(createAiClient({ storage: null }).providers).toEqual([
      'g4f',
      'g4f-oss',
      'g4f-nvidia',
      'g4f-groq',
      'g4f-community',
      'pollinations',
      'grexlabs',
      'chrome-ai',
    ]);
    const client = createAiClient({
      storage: null,
      webLLM: async () => ({ CreateMLCEngine: vi.fn() }),
      keys: { gemini: 'k1', anthropic: 'k2' },
    });
    expect(client.providers).toEqual([
      'g4f',
      'g4f-oss',
      'g4f-nvidia',
      'g4f-groq',
      'g4f-community',
      'pollinations',
      'grexlabs',
      'chrome-ai',
      'webllm',
      'gemini',
      'anthropic',
    ]);
  });

  it('follows the user order and on/off switches, and opt-in tiers when turned on', () => {
    const client = createAiClient({
      storage: null,
      keys: { groq: 'k' },
      order: ['groq', 'ai-horde', 'pollinations'],
      enabled: { ...OFF, 'ai-horde': true, 'chrome-ai': false, llm7: true, ollama: true, puter: true },
    });
    expect(client.providers).toEqual(['groq', 'ai-horde', 'pollinations', 'llm7', 'ollama', 'puter']);
  });

  it('needs both a key and a URL for the custom endpoint', () => {
    expect(createAiClient({ storage: null, keys: { custom: 'k' } }).providers).not.toContain('custom');
    expect(
      createAiClient({ storage: null, keys: { custom: 'k' }, customUrl: 'https://x.example/v1' }).providers,
    ).toContain('custom');
  });

  it('normalizeOrder drops unknown ids and appends missing ones', () => {
    const order = normalizeOrder(['groq', 'nope', 'groq', 'pollinations']);
    expect(order.slice(0, 2)).toEqual(['groq', 'pollinations']);
    expect(order).toHaveLength(19);
  });

  it('configure() changes the chain at run time', () => {
    const client = createAiClient({ storage: null });
    client.configure({ keys: { cohere: 'k' }, enabled: { ...OFF, pollinations: false } });
    expect(client.providers).toEqual(['chrome-ai', 'cohere']);
  });
});

describe('chat failover', () => {
  it('streams from Pollinations first, with the English instruction added', async () => {
    const bodies: string[] = [];
    const { fetch, calls } = mockFetch([
      [
        POLLINATIONS_URL,
        (init) => {
          bodies.push(String(init?.body));
          return sse(['Hel', 'lo']);
        },
      ],
    ]);
    const seen: string[] = [];
    const answered: string[] = [];
    const client = createAiClient({
      ...OLD,
      fetch,
      storage: null,
      onProviderChange: (p) => seen.push(p),
      onAnswer: (p) => answered.push(p),
    });
    const stream = client.chat({ messages });
    const parts: string[] = [];
    for await (const d of stream) parts.push(d.content);
    expect(parts).toEqual(['Hel', 'lo']);
    expect(await stream.text).toBe('Hello');
    expect(stream.provider).toBe('pollinations');
    expect(seen).toEqual(['pollinations']);
    expect(answered).toEqual(['pollinations']);
    expect(calls).toEqual([POLLINATIONS_URL]);
    const body = JSON.parse(bodies[0] ?? '{}');
    expect(body.model).toBe('openai');
    expect(body.messages[0]).toEqual({ role: 'system', content: ENGLISH_INSTRUCTION });
  });

  it('can skip the English instruction per request', async () => {
    const bodies: string[] = [];
    const { fetch } = mockFetch([
      [
        POLLINATIONS_URL,
        (init) => {
          bodies.push(String(init?.body));
          return sse(['ok']);
        },
      ],
    ]);
    await createAiClient({ ...OLD, fetch, storage: null }).chat({ messages, english: false }).text;
    expect(JSON.parse(bodies[0] ?? '{}').messages).toEqual(messages);
  });

  it('moves to a BYOK tier on 5xx and sends the key only to that provider', async () => {
    const auth: Array<string | undefined> = [];
    const { fetch, calls } = mockFetch([
      [POLLINATIONS_URL, () => status(503)],
      [
        GEMINI,
        (init) => {
          auth.push(new Headers(init?.headers).get('authorization') ?? undefined);
          return sse(['from gemini']);
        },
      ],
    ]);
    const client = createAiClient({ ...OLD, fetch, storage: null, keys: { gemini: 'gem-key' } });
    const stream = client.chat({ messages });
    expect(await stream.text).toBe('from gemini');
    expect(stream.provider).toBe('gemini');
    expect(auth).toEqual(['Bearer gem-key']);
    await client.chat({ messages }).text;
    expect(calls.filter((c) => c === POLLINATIONS_URL)).toHaveLength(2);
  });

  it('treats the Pollinations 45 s 402 limit as a cooldown, not a lost day', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-10T10:00:00Z'));
    const { fetch, calls } = mockFetch([
      [POLLINATIONS_URL, () => status(402, {}, '{"error":"FREE_LIMIT: 1 reply every 45 seconds per IP"}')],
      [GROQ, () => sse(['groq'])],
    ]);
    const client = createAiClient({ ...OLD, fetch, storage: null, keys: { groq: 'k' } });
    expect(await client.chat({ messages }).text).toBe('groq');
    vi.setSystemTime(new Date('2026-12-10T10:00:30Z'));
    await client.chat({ messages }).text;
    expect(calls.filter((c) => c === POLLINATIONS_URL)).toHaveLength(1);
    vi.setSystemTime(new Date('2026-12-10T10:00:46Z'));
    await client.chat({ messages }).text;
    expect(calls.filter((c) => c === POLLINATIONS_URL)).toHaveLength(2);
  });

  it('skips a BYOK provider for the UTC day after 401, until its key changes', async () => {
    const storage = new MemoryStorage();
    const { fetch, calls } = mockFetch([
      [POLLINATIONS_URL, () => status(500)],
      [GEMINI, () => status(401)],
      [GROQ, () => sse(['ok'])],
    ]);
    const client = createAiClient({ ...OLD, fetch, storage, keys: { gemini: 'bad', groq: 'k' } });
    await client.chat({ messages }).text;
    await client.chat({ messages }).text;
    expect(calls.filter((c) => c === GEMINI)).toHaveLength(1);
    const today = new Date().toISOString().slice(0, 10);
    expect(JSON.parse(storage.getItem('oz-ai:day-off') ?? '{}')).toEqual({ gemini: today });
    client.configure({ keys: { gemini: 'new', groq: 'k' } });
    await client.chat({ messages }).text;
    expect(calls.filter((c) => c === GEMINI)).toHaveLength(2);
  });

  it('cools a provider down for Retry-After seconds after 429', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-10T10:00:00Z'));
    const { fetch, calls } = mockFetch([
      [POLLINATIONS_URL, () => status(429, { 'retry-after': '120' })],
      [GROQ, () => sse(['ok'])],
    ]);
    const client = createAiClient({ ...OLD, fetch, storage: null, keys: { groq: 'k' } });
    await client.chat({ messages }).text;
    vi.setSystemTime(new Date('2026-12-10T10:01:59Z'));
    await client.chat({ messages }).text;
    expect(calls.filter((c) => c === POLLINATIONS_URL)).toHaveLength(1);
    vi.setSystemTime(new Date('2026-12-10T10:02:01Z'));
    await client.chat({ messages }).text;
    expect(calls.filter((c) => c === POLLINATIONS_URL)).toHaveLength(2);
  });

  it('moves on when there is no first byte within 15 s', async () => {
    vi.useFakeTimers();
    const { fetch } = mockFetch([
      [POLLINATIONS_URL, hang],
      [GROQ, () => sse(['late but fine'])],
    ]);
    const stream = createAiClient({ ...OLD, fetch, storage: null, keys: { groq: 'k' } }).chat({ messages });
    const text = stream.text;
    await vi.advanceTimersByTimeAsync(14_999);
    expect(stream.provider).toBeUndefined();
    await vi.advanceTimersByTimeAsync(2);
    expect(await text).toBe('late but fine');
    expect(stream.provider).toBe('groq');
  });

  it('surfaces an error and does not switch after a partial stream', async () => {
    const { fetch, calls } = mockFetch([
      [POLLINATIONS_URL, () => brokenSse('half an ans')],
      [GROQ, () => sse(['should not be used'])],
    ]);
    const stream = createAiClient({ ...OLD, fetch, storage: null, keys: { groq: 'k' } }).chat({ messages });
    const parts: string[] = [];
    const err = await (async () => {
      try {
        for await (const d of stream) parts.push(d.content);
      } catch (e) {
        return e;
      }
    })();
    expect(parts).toEqual(['half an ans']);
    expect(err).toBeInstanceOf(OzAiError);
    expect((err as OzAiError).partial).toBe(true);
    expect((err as OzAiError).provider).toBe('pollinations');
    expect(calls).not.toContain(GROQ);
  });

  it('throws OzAiError with every attempt when all providers fail', async () => {
    const { fetch } = mockFetch([
      [POLLINATIONS_URL, () => status(502)],
      [GROQ, () => status(500)],
    ]);
    const err = await createAiClient({ ...OLD, fetch, storage: null, keys: { groq: 'k' } })
      .chat({ messages })
      .text.catch((e: unknown) => e);
    expect(err).toBeInstanceOf(OzAiError);
    expect((err as OzAiError).attempts.map((a) => [a.provider, a.status])).toEqual([
      ['pollinations', 502],
      ['chrome-ai', undefined],
      ['groq', 500],
    ]);
  });

  it('stops at once when the caller aborts', async () => {
    const { fetch, calls } = mockFetch([
      [POLLINATIONS_URL, hang],
      [GROQ, () => sse(['no'])],
    ]);
    const ctl = new AbortController();
    const text = createAiClient({ ...OLD, fetch, storage: null, keys: { groq: 'k' } }).chat({
      messages,
      signal: ctl.signal,
    }).text;
    setTimeout(() => ctl.abort(new Error('user stopped')), 5);
    await expect(text).rejects.toThrow('user stopped');
    expect(calls).not.toContain(GROQ);
  });

  it('privacy local never sends the prompt off the device', async () => {
    const { fetch, calls } = mockFetch([[POLLINATIONS_URL, () => sse(['cloud'])]]);
    const err = await createAiClient({ ...OLD, fetch, storage: null, keys: { groq: 'k' } })
      .chat({ messages, privacy: 'local' })
      .text.catch((e: unknown) => e);
    expect(err).toBeInstanceOf(OzAiError);
    expect((err as Error).message).toBe('All AI providers that run on this device failed');
    expect(calls).toEqual([]);
  });
});

describe('opt-in keyless tiers', () => {
  it('AI Horde picks a listed model, never "auto", and caches the model list', async () => {
    const bodies: string[] = [];
    const { fetch, calls } = mockFetch([
      [HORDE_MODELS, models],
      [
        HORDE_CHAT,
        (init) => {
          bodies.push(String(init?.body));
          return sse(['ok']);
        },
      ],
    ]);
    const client = createAiClient({
      ...OLD,
      fetch,
      storage: null,
      order: ['ai-horde'],
      enabled: { ...OFF, 'ai-horde': true },
    });
    await client.chat({ messages }).text;
    client.configure({ models: { 'ai-horde': 'auto' } });
    await client.chat({ messages }).text;
    expect(bodies.map((b) => JSON.parse(b).model)).toEqual(['koboldcpp/gemma-4-12B-it', 'koboldcpp/gemma-4-12B-it']);
    expect(calls.filter((c) => c === HORDE_MODELS)).toHaveLength(1);
  });

  it('LLM7 answers keyless when turned on', async () => {
    const { fetch } = mockFetch([
      [POLLINATIONS_URL, () => status(500)],
      [`${LLM7_URL}/chat/completions`, () => sse(['llm7'])],
    ]);
    const stream = createAiClient({ ...OLD, fetch, storage: null, enabled: { ...OFF, llm7: true } }).chat({ messages });
    expect(await stream.text).toBe('llm7');
    expect(stream.provider).toBe('llm7');
  });
});

describe('Anthropic tier', () => {
  it('sends the browser-access header and reads text deltas', async () => {
    let headers = new Headers();
    let body: Record<string, unknown> = {};
    const { fetch } = mockFetch([
      [POLLINATIONS_URL, () => status(500)],
      [
        ANTHROPIC_URL,
        (init) => {
          headers = new Headers(init?.headers);
          body = JSON.parse(String(init?.body));
          return anthropicSse(['Hi ', 'there']);
        },
      ],
    ]);
    const stream = createAiClient({ ...OLD, fetch, storage: null, keys: { anthropic: 'ak' } }).chat({ messages });
    expect(await stream.text).toBe('Hi there');
    expect(headers.get('x-api-key')).toBe('ak');
    expect(headers.get('anthropic-dangerous-direct-browser-access')).toBe('true');
    expect(headers.get('authorization')).toBeNull();
    expect(body.system).toBe(ENGLISH_INSTRUCTION);
    expect(body.messages).toEqual(messages);
  });

  it('toAnthropicBody moves system messages to `system`', () => {
    const b = toAnthropicBody(
      {
        messages: [
          { role: 'system', content: 'a' },
          { role: 'user', content: 'b' },
        ],
        stream: false,
      },
      'claude-haiku-5-5',
    );
    expect(b).toEqual({
      model: 'claude-haiku-5-5',
      max_tokens: 4096,
      stream: false,
      system: 'a',
      messages: [{ role: 'user', content: 'b' }],
    });
  });
});

describe('custom endpoint', () => {
  it('adds /chat/completions once', () => {
    expect(customChatUrl('https://x.example/v1/')).toBe('https://x.example/v1/chat/completions');
    expect(customChatUrl('https://x.example/v1/chat/completions')).toBe('https://x.example/v1/chat/completions');
  });

  it('calls the custom URL with the custom key and model', async () => {
    let body: Record<string, unknown> = {};
    const { fetch } = mockFetch([
      [POLLINATIONS_URL, () => status(500)],
      [
        'https://x.example/v1/chat/completions',
        (init) => {
          body = JSON.parse(String(init?.body));
          return sse(['custom']);
        },
      ],
    ]);
    const stream = createAiClient({
      ...OLD,
      fetch,
      storage: null,
      keys: { custom: 'ck' },
      customUrl: 'https://x.example/v1',
      models: { custom: 'my-model' },
    }).chat({ messages });
    expect(await stream.text).toBe('custom');
    expect(body.model).toBe('my-model');
  });
});

describe('on-device tiers', () => {
  const fakeLm = (availability: string) => {
    const create = vi.fn(async () => ({
      promptStreaming: () =>
        new ReadableStream<string>({
          start(ctl) {
            ctl.enqueue('on ');
            ctl.enqueue('device');
            ctl.close();
          },
        }),
    }));
    g.LanguageModel = { availability: async () => availability, create };
    return create;
  };

  it('Chrome built-in AI answers when its model is ready and Pollinations failed', async () => {
    const create = fakeLm('available');
    const { fetch } = mockFetch([[POLLINATIONS_URL, () => status(500)]]);
    const stream = createAiClient({ ...OLD, fetch, storage: null }).chat({
      messages: [
        { role: 'system', content: 'be short' },
        { role: 'user', content: 'hi' },
      ],
      english: false,
    });
    expect(await stream.text).toBe('on device');
    expect(stream.provider).toBe('chrome-ai');
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({ initialPrompts: [{ role: 'system', content: 'be short' }] }),
    );
  });

  it('Chrome built-in AI skips a model that still needs a download, tools, and Hindi text', async () => {
    fakeLm('downloadable');
    const { fetch } = mockFetch([
      [POLLINATIONS_URL, () => status(500)],
      [GROQ, () => sse(['groq'])],
    ]);
    const client = createAiClient({ ...OLD, fetch, storage: null, keys: { groq: 'k' } });
    expect(await client.chat({ messages }).text).toBe('groq');
    fakeLm('available');
    const tools = client.chat({ messages, tools: [{ type: 'function', function: { name: 'x' } }] });
    expect(await tools.text).toBe('groq');
    const hindi = client.chat({ messages: [{ role: 'user', content: 'नमस्ते' }] });
    expect(await hindi.text).toBe('groq');
  });

  it('WebLLM never downloads during a chat, and answers from a cached model', async () => {
    const create = vi.fn(async () => ({
      chat: {
        completions: {
          create: async () =>
            (async function* () {
              yield { choices: [{ delta: { content: 'local' } }] };
            })(),
        },
      },
    }));
    let cached = false;
    const webLLM = async () => ({ CreateMLCEngine: create, hasModelInCache: async () => cached });
    const client = createAiClient({ storage: null, webLLM, order: ['webllm'], enabled: { pollinations: false } });
    await expect(client.chat({ messages, privacy: 'local' }).text).rejects.toBeInstanceOf(OzAiError);
    expect(create).not.toHaveBeenCalled();
    cached = true;
    const stream = client.chat({ messages, privacy: 'local' });
    expect(await stream.text).toBe('local');
    expect(stream.provider).toBe('webllm');
  });
});

describe('helpers', () => {
  it('withEnglish appends to an existing system message', () => {
    expect(withEnglish([{ role: 'system', content: 'Be short.' }, ...messages])[0]).toEqual({
      role: 'system',
      content: `Be short.\n\n${ENGLISH_INSTRUCTION}`,
    });
  });

  it('pickHordeModel prefers the largest known general model and skips uncensored builds', () => {
    const ids = [
      'koboldcpp/Qwen3.5-35B-A3B-heretic-v2',
      'koboldcpp/Gemma-4-E4B-it-Ultra-Uncensored-Heretic',
      'koboldcpp/gemma-4-12B-it',
      'koboldcpp/Llama-3.2-3B-Instruct',
      'koboldcpp/Cydonia-24B-v4zg-Q4_K_M',
    ];
    expect(pickHordeModel(ids)).toBe('koboldcpp/gemma-4-12B-it');
    expect(pickHordeModel([])).toBeUndefined();
  });
});
