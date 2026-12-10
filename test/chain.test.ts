import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createAiClient,
  fetchProviderModels,
  G4F_COMMUNITY_URL,
  G4F_EXPLICIT_MODEL,
  G4F_GROQ_URL,
  G4F_NVIDIA_URL,
  G4F_URL,
  GREXLABS_URL,
  HORDE_URL,
  isStaleCreated,
  OLLAMA_DEFAULT_URL,
  OzAiError,
  POLLINATIONS_URL,
  type ProviderId,
  probeOllama,
  SeenIds,
} from '../src/index.js';
import { hang, mockFetch, status } from './helpers.js';

const V1 = `${G4F_URL}/chat/completions`;
const NVIDIA = `${G4F_NVIDIA_URL}/chat/completions`;
const GROQ_G4F = `${G4F_GROQ_URL}/chat/completions`;
const COMMUNITY = `${G4F_COMMUNITY_URL}/chat/completions`;
const GREX = `${GREXLABS_URL}/chat/completions`;
const OLLAMA_TAGS = `${OLLAMA_DEFAULT_URL}/api/tags`;
const OLLAMA_CHAT = `${OLLAMA_DEFAULT_URL}/v1/chat/completions`;
const messages = [{ role: 'user' as const, content: 'hi' }];

/** Fixed clock: 2026-12-11T10:00:00Z. */
const NOW_MS = Date.UTC(2026, 11, 11, 10, 0, 0);
const NOW_S = Math.floor(NOW_MS / 1000);
const now = () => NOW_MS;

let idCounter = 0;
const freshId = () => `chatcmpl-${++idCounter}`;

/** OpenAI SSE with `id` and `created` on every chunk. */
function sseMeta(pieces: string[], meta: { id?: string; created?: number } = {}): Response {
  const id = meta.id ?? freshId();
  const created = meta.created ?? NOW_S;
  const body = `${pieces
    .map((content) => `data: ${JSON.stringify({ id, created, choices: [{ delta: { content } }] })}\n\n`)
    .join('')}data: [DONE]\n\n`;
  return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
}

/** A non-streamed OpenAI JSON reply. */
function jsonReply(content: string, meta: { id?: string; created?: number } = {}): Response {
  return Response.json({
    id: meta.id ?? freshId(),
    created: meta.created ?? NOW_S,
    choices: [{ message: { role: 'assistant', content } }],
  });
}

const bodyOf = (init: RequestInit | undefined) => JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;

/** Turns every default keyless tier off except the listed ones. */
const only = (...ids: ProviderId[]): Partial<Record<ProviderId, boolean>> => {
  const off: Partial<Record<ProviderId, boolean>> = {
    g4f: false,
    'g4f-oss': false,
    'g4f-nvidia': false,
    'g4f-groq': false,
    'g4f-community': false,
    pollinations: false,
    grexlabs: false,
    'chrome-ai': false,
  };
  for (const id of ids) off[id] = true;
  return off;
};

afterEach(() => {
  vi.useRealTimers();
});

describe('gpt4free tier', () => {
  it('calls g4f.space/v1 with model auto and stream: true first', async () => {
    const bodies: Record<string, unknown>[] = [];
    const { fetch, calls } = mockFetch([
      [
        V1,
        (init) => {
          bodies.push(bodyOf(init));
          return sseMeta(['39', '1']);
        },
      ],
    ]);
    const stream = createAiClient({ fetch, now, storage: null }).chat({ messages });
    expect(await stream.text).toBe('391');
    expect(stream.provider).toBe('g4f');
    expect(calls).toEqual([V1]);
    expect(bodies[0]?.model).toBe('auto');
    expect(bodies[0]?.stream).toBe(true);
  });

  it('never sends non-stream auto, even when the caller asks for stream: false', async () => {
    const bodies: Record<string, unknown>[] = [];
    const { fetch } = mockFetch([
      [
        V1,
        (init) => {
          bodies.push(bodyOf(init));
          return sseMeta(['ok']);
        },
      ],
    ]);
    await createAiClient({ fetch, now, storage: null }).chat({ messages, stream: false }).text;
    expect(bodies[0]).toMatchObject({ model: 'auto', stream: true });
    // A user who picks 'auto' for the explicit tier still gets its default explicit model, non-stream.
    bodies.length = 0;
    const { fetch: f2 } = mockFetch([
      [
        V1,
        (init) => {
          bodies.push(bodyOf(init));
          return jsonReply('fine');
        },
      ],
    ]);
    await createAiClient({
      fetch: f2,
      now,
      storage: null,
      enabled: only('g4f-oss'),
      models: { 'g4f-oss': 'auto' },
    }).chat({ messages }).text;
    expect(bodies[0]).toMatchObject({ model: G4F_EXPLICIT_MODEL, stream: false });
  });

  it('falls back to the explicit gpt-oss-120b model non-stream, then nvidia, groq and community', async () => {
    const order: string[] = [];
    const bodies: Record<string, unknown>[] = [];
    const { fetch } = mockFetch([
      [
        V1,
        (init) => {
          const b = bodyOf(init);
          order.push(`v1:${String(b.model)}:${String(b.stream)}`);
          return status(503);
        },
      ],
      [
        NVIDIA,
        (init) => {
          order.push(`nvidia:${String(bodyOf(init).model)}`);
          return status(500);
        },
      ],
      [
        GROQ_G4F,
        (init) => {
          order.push(`groq:${String(bodyOf(init).model)}`);
          return status(502);
        },
      ],
      [
        COMMUNITY,
        (init) => {
          bodies.push(bodyOf(init));
          order.push('community');
          return sseMeta(['from community']);
        },
      ],
    ]);
    const stream = createAiClient({ fetch, now, storage: null, defaultRetries: 0 }).chat({ messages });
    expect(await stream.text).toBe('from community');
    expect(stream.provider).toBe('g4f-community');
    expect(order).toEqual([
      'v1:auto:true',
      `v1:${G4F_EXPLICIT_MODEL}:false`,
      'nvidia:auto',
      `groq:${G4F_EXPLICIT_MODEL}`,
      'community',
    ]);
    expect(bodies[0]).toMatchObject({ model: 'auto', stream: true });
  });

  it('a 402 (no credits) skips every gpt4free tier for the day and moves to Pollinations', async () => {
    const { fetch, calls } = mockFetch([
      [V1, () => status(402, {}, '{"error":"No cake credits"}')],
      [POLLINATIONS_URL, () => sseMeta(['pollinations'])],
    ]);
    const client = createAiClient({ fetch, now, storage: null });
    const stream = client.chat({ messages });
    expect(await stream.text).toBe('pollinations');
    expect(calls.filter((c) => c.startsWith('https://g4f.space'))).toEqual([V1]);
    await client.chat({ messages }).text;
    expect(calls.filter((c) => c.startsWith('https://g4f.space'))).toHaveLength(1);
  });
});

describe('stale reply guard', () => {
  it('rejects a reply whose created time is over 60 s before the request and retries once with the explicit model', async () => {
    const bodies: Record<string, unknown>[] = [];
    const { fetch } = mockFetch([
      [
        V1,
        (init) => {
          const b = bodyOf(init);
          bodies.push(b);
          return b.model === 'auto'
            ? sseMeta(['PONG-14817'], { id: 'gen-old', created: NOW_S - 3600 })
            : sseMeta(['ZEBRA-1']);
        },
      ],
    ]);
    const stream = createAiClient({ fetch, now, storage: null }).chat({ messages });
    expect(await stream.text).toBe('ZEBRA-1');
    expect(stream.provider).toBe('g4f');
    expect(bodies.map((b) => [b.model, b.stream])).toEqual([
      ['auto', true],
      [G4F_EXPLICIT_MODEL, true],
    ]);
  });

  it('accepts a reply created within 60 s', async () => {
    const { fetch, calls } = mockFetch([[V1, () => sseMeta(['fresh'], { created: NOW_S - 59 })]]);
    expect(await createAiClient({ fetch, now, storage: null }).chat({ messages }).text).toBe('fresh');
    expect(calls).toHaveLength(1);
  });

  it('treats a repeated response id as stale', async () => {
    const { fetch, calls } = mockFetch([[V1, () => sseMeta(['same'], { id: 'gen-repeat' })]]);
    const client = createAiClient({ fetch, now, storage: null, enabled: only('g4f', 'pollinations') });
    expect(await client.chat({ messages }).text).toBe('same');
    // Second call: auto returns the seen id, the explicit retry returns it too, so the tier gives up.
    const { fetch: f2 } = mockFetch([
      [V1, () => sseMeta(['same'], { id: 'gen-repeat' })],
      [POLLINATIONS_URL, () => sseMeta(['next tier'])],
    ]);
    client.configure({});
    const c2 = createAiClient({ fetch: f2, now, storage: null, enabled: only('g4f', 'pollinations') });
    expect(await c2.chat({ messages }).text).toBe('same');
    const s = c2.chat({ messages });
    expect(await s.text).toBe('next tier');
    expect(s.provider).toBe('pollinations');
    expect(calls).toHaveLength(1);
  });

  it('a stale non-stream reply on the explicit tier is retried once with stream: true', async () => {
    const bodies: Record<string, unknown>[] = [];
    const { fetch } = mockFetch([
      [
        V1,
        (init) => {
          const b = bodyOf(init);
          bodies.push(b);
          return b.stream === false ? jsonReply('cached', { created: NOW_S - 600 }) : sseMeta(['streamed fresh']);
        },
      ],
    ]);
    const stream = createAiClient({ fetch, now, storage: null, enabled: only('g4f-oss') }).chat({ messages });
    expect(await stream.text).toBe('streamed fresh');
    expect(bodies.map((b) => [b.model, b.stream])).toEqual([
      [G4F_EXPLICIT_MODEL, false],
      [G4F_EXPLICIT_MODEL, true],
    ]);
  });

  it('falls to the next tier when the retry is stale too', async () => {
    const { fetch, calls } = mockFetch([
      [V1, () => sseMeta(['old'], { created: NOW_S - 999 })],
      [POLLINATIONS_URL, () => sseMeta(['pollinations'])],
    ]);
    const stream = createAiClient({ fetch, now, storage: null, enabled: only('g4f', 'pollinations') }).chat({
      messages,
    });
    expect(await stream.text).toBe('pollinations');
    expect(calls.filter((c) => c === V1)).toHaveLength(2);
  });

  it('helpers: isStaleCreated and SeenIds LRU', () => {
    expect(isStaleCreated(NOW_S - 61, NOW_MS)).toBe(true);
    expect(isStaleCreated(NOW_S - 60, NOW_MS)).toBe(false);
    expect(isStaleCreated(undefined, NOW_MS)).toBe(false);
    expect(isStaleCreated(NOW_MS - 120_000, NOW_MS)).toBe(true);
    const ids = new SeenIds(2);
    expect(ids.checkAndAdd('a')).toBe(false);
    expect(ids.checkAndAdd('b')).toBe(false);
    expect(ids.checkAndAdd('a')).toBe(true);
    expect(ids.checkAndAdd('c')).toBe(false);
    expect(ids.has('b')).toBe(false);
    expect(ids.size).toBe(2);
  });
});

describe('GrexLabs tier', () => {
  it('sends the anonymous key and model auto:free', async () => {
    let headers = new Headers();
    let body: Record<string, unknown> = {};
    const { fetch } = mockFetch([
      [
        GREX,
        (init) => {
          headers = new Headers(init?.headers);
          body = bodyOf(init);
          return sseMeta(['grex']);
        },
      ],
    ]);
    const stream = createAiClient({ fetch, now, storage: null, enabled: only('grexlabs') }).chat({ messages });
    expect(await stream.text).toBe('grex');
    expect(stream.provider).toBe('grexlabs');
    expect(headers.get('authorization')).toBe('Bearer anonymous');
    expect(body.model).toBe('auto:free');
  });
});

describe('privacy levels', () => {
  it('no-log skips gpt4free, GrexLabs and AI Horde', async () => {
    const { fetch, calls } = mockFetch([[POLLINATIONS_URL, () => sseMeta(['private enough'])]]);
    const client = createAiClient({ fetch, now, storage: null, enabled: { 'ai-horde': true } });
    const stream = client.chat({ messages, privacy: 'no-log' });
    expect(await stream.text).toBe('private enough');
    expect(calls).toEqual([POLLINATIONS_URL]);
    expect(calls.some((c) => c.startsWith(GREXLABS_URL) || c.startsWith(HORDE_URL))).toBe(false);
  });

  it('local allows Ollama on this computer but no cloud tier', async () => {
    const { fetch, calls } = mockFetch([
      [OLLAMA_TAGS, () => Response.json({ models: [{ name: 'llama3.2:1b' }] })],
      [OLLAMA_CHAT, () => sseMeta(['on this pc'])],
    ]);
    const stream = createAiClient({ fetch, now, storage: null, enabled: { ollama: true } }).chat({
      messages,
      privacy: 'local',
    });
    expect(await stream.text).toBe('on this pc');
    expect(stream.provider).toBe('ollama');
    expect(calls).toEqual([OLLAMA_TAGS, OLLAMA_CHAT]);
  });
});

describe('Ollama tier (opt-in)', () => {
  it('is off by default and never touches localhost', async () => {
    const { fetch, calls } = mockFetch([[V1, () => sseMeta(['cloud'])]]);
    const client = createAiClient({ fetch, now, storage: null });
    expect(client.providers).not.toContain('ollama');
    await client.chat({ messages }).text;
    expect(calls.some((c) => c.includes('localhost'))).toBe(false);
  });

  it('uses the picked model and a custom URL', async () => {
    let body: Record<string, unknown> = {};
    const { fetch, calls } = mockFetch([
      [
        'http://127.0.0.1:8080/v1/chat/completions',
        (init) => {
          body = bodyOf(init);
          return sseMeta(['ok']);
        },
      ],
    ]);
    await createAiClient({
      fetch,
      now,
      storage: null,
      enabled: only('ollama'),
      ollamaUrl: 'http://127.0.0.1:8080/v1/',
      models: { ollama: 'qwen3:0.6b' },
    }).chat({ messages }).text;
    expect(body.model).toBe('qwen3:0.6b');
    expect(calls).toEqual(['http://127.0.0.1:8080/v1/chat/completions']);
  });

  it('probeOllama lists installed models and reports errors', async () => {
    const { fetch } = mockFetch([[OLLAMA_TAGS, () => Response.json({ models: [{ name: 'b' }, { name: 'a' }] })]]);
    expect(await probeOllama(undefined, fetch)).toEqual({ ok: true, url: OLLAMA_DEFAULT_URL, models: ['b', 'a'] });
    const down = await probeOllama('http://localhost:1', mockFetch([]).fetch);
    expect(down.ok).toBe(false);
    expect(down.error).toContain('unexpected fetch');
  });
});

describe('per-tier timeouts and retries', () => {
  it('retries a 5xx once on the same tier by default', async () => {
    let n = 0;
    const { fetch, calls } = mockFetch([[V1, () => (++n === 1 ? status(503) : sseMeta(['second try']))]]);
    const stream = createAiClient({ fetch, now, storage: null, enabled: only('g4f') }).chat({ messages });
    expect(await stream.text).toBe('second try');
    expect(calls).toEqual([V1, V1]);
  });

  it('does not retry a 4xx, and respects retries: 0', async () => {
    const { fetch, calls } = mockFetch([
      [V1, () => status(400)],
      [POLLINATIONS_URL, () => status(503)],
    ]);
    const err = await createAiClient({
      fetch,
      now,
      storage: null,
      enabled: only('g4f', 'pollinations'),
      retries: { pollinations: 0 },
    })
      .chat({ messages })
      .text.catch((e: unknown) => e);
    expect(err).toBeInstanceOf(OzAiError);
    expect(calls).toEqual([V1, POLLINATIONS_URL]);
  });

  it('uses the per-tier first-byte timeout', async () => {
    vi.useFakeTimers();
    const { fetch } = mockFetch([
      [V1, hang],
      [POLLINATIONS_URL, () => sseMeta(['after timeout'])],
    ]);
    const stream = createAiClient({
      fetch,
      now,
      storage: null,
      enabled: only('g4f', 'pollinations'),
      timeouts: { g4f: 2_000 },
      retries: { g4f: 0 },
    }).chat({ messages });
    const text = stream.text;
    await vi.advanceTimersByTimeAsync(1_999);
    expect(stream.provider).toBeUndefined();
    await vi.advanceTimersByTimeAsync(2);
    expect(await text).toBe('after timeout');
    expect(stream.provider).toBe('pollinations');
  });
});

describe('fetchProviderModels', () => {
  it('lists GrexLabs :free models only, keeping the default first', async () => {
    const { fetch } = mockFetch([
      [`${GREXLABS_URL}/models`, () => Response.json({ data: [{ id: 'gpt-x' }, { id: 'llama:free' }] })],
    ]);
    expect(await fetchProviderModels('grexlabs', { fetch })).toEqual(['auto:free', 'llama:free']);
  });

  it('reads g4f.space /models and falls back to defaults on error or missing key', async () => {
    const { fetch } = mockFetch([[`${G4F_URL}/models`, () => Response.json({ data: [{ id: 'auto' }, { id: 'm1' }] })]]);
    expect(await fetchProviderModels('g4f', { fetch })).toEqual(['auto', 'm1']);
    expect(await fetchProviderModels('g4f-nvidia', { fetch: mockFetch([]).fetch })).toEqual(['auto']);
    const noKey = vi.fn();
    expect(await fetchProviderModels('groq', { fetch: noKey as unknown as typeof fetch })).toEqual([
      'openai/gpt-oss-120b',
      'openai/gpt-oss-20b',
    ]);
    expect(noKey).not.toHaveBeenCalled();
  });

  it('sends the user key for BYOK lists', async () => {
    let auth: string | null = null;
    const { fetch } = mockFetch([
      [
        'https://api.groq.com/openai/v1/models',
        (init) => {
          auth = new Headers(init?.headers).get('authorization');
          return Response.json({ data: [{ id: 'llama-4' }] });
        },
      ],
    ]);
    expect(await fetchProviderModels('groq', { fetch, key: 'gk' })).toEqual(['openai/gpt-oss-120b', 'llama-4']);
    expect(auth).toBe('Bearer gk');
  });
});
