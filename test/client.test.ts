import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAiClient, HORDE_URL, OzAiError, POLLINATIONS_URL, pickHordeModel } from '../src/index.js';
import { brokenSse, hang, MemoryStorage, mockFetch, sse, status } from './helpers.js';

const models = () => Response.json({ data: [{ id: 'koboldcpp/gemma-4-12B-it' }, { id: 'koboldcpp/Qwen3-1.7B' }] });
const HORDE_CHAT = `${HORDE_URL}/chat/completions`;
const HORDE_MODELS = `${HORDE_URL}/models`;
const messages = [{ role: 'user' as const, content: 'hi' }];
const g = globalThis as Record<string, unknown>;

afterEach(() => {
  vi.useRealTimers();
  delete g.LanguageModel;
});

describe('createAiClient chain', () => {
  it('lists tiers in the documented order', () => {
    const client = createAiClient({ workerUrl: 'https://w.example', puter: true, enableWebLLM: true, storage: null });
    expect(client.providers).toEqual(['chrome-ai', 'ai-horde', 'pollinations', 'puter', 'worker', 'webllm']);
    expect(createAiClient({ storage: null }).providers).toEqual(['chrome-ai', 'ai-horde', 'pollinations']);
  });

  it('streams deltas and the final text from the first working provider', async () => {
    const { fetch, calls } = mockFetch([
      [HORDE_MODELS, models],
      [HORDE_CHAT, () => sse(['Hel', 'lo'])],
    ]);
    const seen: string[] = [];
    const client = createAiClient({ fetch, storage: null, onProviderChange: (p) => seen.push(p) });
    const stream = client.chat({ messages });
    const parts: string[] = [];
    for await (const d of stream) parts.push(d.content);
    expect(parts).toEqual(['Hel', 'lo']);
    expect(await stream.text).toBe('Hello');
    expect(stream.provider).toBe('ai-horde');
    expect(seen).toEqual(['chrome-ai', 'ai-horde']);
    expect(calls).toEqual([HORDE_MODELS, HORDE_CHAT]);
  });

  it('picks a listed Horde model, never "auto", and caches the model list', async () => {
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
    const client = createAiClient({ fetch, storage: null });
    await client.chat({ messages }).text;
    await client.chat({ messages, model: 'auto' }).text;
    expect(bodies.map((b) => JSON.parse(b).model)).toEqual(['koboldcpp/gemma-4-12B-it', 'koboldcpp/gemma-4-12B-it']);
    expect(calls.filter((c) => c === HORDE_MODELS)).toHaveLength(1);
  });

  it('moves to the next provider on 5xx without blocking the failed one', async () => {
    const { fetch, calls } = mockFetch([
      [HORDE_MODELS, models],
      [HORDE_CHAT, () => status(503)],
      [POLLINATIONS_URL, () => sse(['from pollinations'])],
    ]);
    const client = createAiClient({ fetch, storage: null });
    const stream = client.chat({ messages });
    expect(await stream.text).toBe('from pollinations');
    expect(stream.provider).toBe('pollinations');
    await client.chat({ messages }).text;
    expect(calls.filter((c) => c === HORDE_CHAT)).toHaveLength(2);
  });

  it('skips a provider for the rest of the UTC day after 402 and stores the flag', async () => {
    const storage = new MemoryStorage();
    const { fetch, calls } = mockFetch([
      [HORDE_MODELS, models],
      [HORDE_CHAT, () => status(402)],
      [POLLINATIONS_URL, () => sse(['ok'])],
    ]);
    const client = createAiClient({ fetch, storage });
    await client.chat({ messages }).text;
    await client.chat({ messages }).text;
    expect(calls.filter((c) => c === HORDE_CHAT)).toHaveLength(1);
    const today = new Date().toISOString().slice(0, 10);
    expect(JSON.parse(storage.getItem('oz-ai:day-off') ?? '{}')).toEqual({ 'ai-horde': today });
    // A new client in the same tab reads the flag.
    await createAiClient({ fetch, storage }).chat({ messages }).text;
    expect(calls.filter((c) => c === HORDE_CHAT)).toHaveLength(1);
  });

  it('cools a provider down for Retry-After seconds after 429', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-10T10:00:00Z'));
    const { fetch, calls } = mockFetch([
      [HORDE_MODELS, models],
      [HORDE_CHAT, () => status(429, { 'retry-after': '120' })],
      [POLLINATIONS_URL, () => sse(['ok'])],
    ]);
    const client = createAiClient({ fetch, storage: null });
    await client.chat({ messages }).text;
    vi.setSystemTime(new Date('2026-12-10T10:01:59Z'));
    await client.chat({ messages }).text;
    expect(calls.filter((c) => c === HORDE_CHAT)).toHaveLength(1);
    vi.setSystemTime(new Date('2026-12-10T10:02:01Z'));
    await client.chat({ messages }).text;
    expect(calls.filter((c) => c === HORDE_CHAT)).toHaveLength(2);
  });

  it('uses a 60 s cooldown when 429 has no Retry-After', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-10T10:00:00Z'));
    const { fetch, calls } = mockFetch([
      [HORDE_MODELS, models],
      [HORDE_CHAT, () => status(429)],
      [POLLINATIONS_URL, () => sse(['ok'])],
    ]);
    const client = createAiClient({ fetch, storage: null });
    await client.chat({ messages }).text;
    vi.setSystemTime(new Date('2026-12-10T10:00:59Z'));
    await client.chat({ messages }).text;
    vi.setSystemTime(new Date('2026-12-10T10:01:01Z'));
    await client.chat({ messages }).text;
    expect(calls.filter((c) => c === HORDE_CHAT)).toHaveLength(2);
  });

  it('treats the Pollinations per-IP 402 limit as a 45 s cooldown, not a lost day', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-10T10:00:00Z'));
    const { fetch, calls } = mockFetch([
      [HORDE_MODELS, () => status(500)],
      [POLLINATIONS_URL, () => status(402, {}, '{"error":"FREE_LIMIT: 1 reply every 45 seconds per IP"}')],
      ['https://w.example/ai/chat', () => sse(['worker'])],
    ]);
    const client = createAiClient({ fetch, storage: null, workerUrl: 'https://w.example' });
    expect(await client.chat({ messages }).text).toBe('worker');
    vi.setSystemTime(new Date('2026-12-10T10:00:46Z'));
    await client.chat({ messages }).text;
    expect(calls.filter((c) => c === POLLINATIONS_URL)).toHaveLength(2);
  });

  it('moves on when there is no first byte within 15 s', async () => {
    vi.useFakeTimers();
    const { fetch } = mockFetch([
      [HORDE_MODELS, models],
      [HORDE_CHAT, hang],
      [POLLINATIONS_URL, () => sse(['late but fine'])],
    ]);
    const stream = createAiClient({ fetch, storage: null }).chat({ messages });
    const text = stream.text;
    await vi.advanceTimersByTimeAsync(14_999);
    expect(stream.provider).toBeUndefined();
    await vi.advanceTimersByTimeAsync(2);
    expect(await text).toBe('late but fine');
    expect(stream.provider).toBe('pollinations');
  });

  it('surfaces an error and does not switch after a partial stream', async () => {
    const { fetch, calls } = mockFetch([
      [HORDE_MODELS, models],
      [HORDE_CHAT, () => brokenSse('half an ans')],
      [POLLINATIONS_URL, () => sse(['should not be used'])],
    ]);
    const stream = createAiClient({ fetch, storage: null }).chat({ messages });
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
    expect((err as OzAiError).provider).toBe('ai-horde');
    expect(calls).not.toContain(POLLINATIONS_URL);
    await expect(stream.text).rejects.toBeInstanceOf(OzAiError);
  });

  it('throws OzAiError with every attempt when all providers fail', async () => {
    const { fetch } = mockFetch([
      [HORDE_MODELS, models],
      [HORDE_CHAT, () => status(500)],
      [POLLINATIONS_URL, () => status(502)],
    ]);
    const err = await createAiClient({ fetch, storage: null })
      .chat({ messages })
      .text.catch((e: unknown) => e);
    expect(err).toBeInstanceOf(OzAiError);
    expect((err as OzAiError).partial).toBe(false);
    expect((err as OzAiError).attempts.map((a) => [a.provider, a.status])).toEqual([
      ['chrome-ai', undefined],
      ['ai-horde', 500],
      ['pollinations', 502],
    ]);
  });

  it('stops at once when the caller aborts', async () => {
    const { fetch, calls } = mockFetch([
      [HORDE_MODELS, models],
      [HORDE_CHAT, hang],
      [POLLINATIONS_URL, () => sse(['no'])],
    ]);
    const ctl = new AbortController();
    const text = createAiClient({ fetch, storage: null }).chat({ messages, signal: ctl.signal }).text;
    setTimeout(() => ctl.abort(new Error('user stopped')), 5);
    await expect(text).rejects.toThrow('user stopped');
    expect(calls).not.toContain(POLLINATIONS_URL);
  });
});

describe('Chrome built-in AI tier', () => {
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

  it('answers on device when LanguageModel is available', async () => {
    const create = fakeLm('available');
    const { fetch, calls } = mockFetch([]);
    const stream = createAiClient({ fetch, storage: null }).chat({
      messages: [
        { role: 'system', content: 'be short' },
        { role: 'user', content: 'hi' },
      ],
    });
    expect(await stream.text).toBe('on device');
    expect(stream.provider).toBe('chrome-ai');
    expect(calls).toEqual([]);
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({ initialPrompts: [{ role: 'system', content: 'be short' }] }),
    );
  });

  it('skips when the model is not ready, or when tools are set', async () => {
    fakeLm('downloadable');
    const { fetch } = mockFetch([
      [HORDE_MODELS, models],
      [HORDE_CHAT, () => sse(['horde'])],
    ]);
    const client = createAiClient({ fetch, storage: null });
    const first = client.chat({ messages });
    expect(await first.text).toBe('horde');
    fakeLm('available');
    const second = client.chat({ messages, tools: [{ type: 'function', function: { name: 'x' } }] });
    expect(await second.text).toBe('horde');
    expect(second.provider).toBe('ai-horde');
  });
});

describe('pickHordeModel', () => {
  it('prefers the largest known general model and skips uncensored builds', () => {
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
