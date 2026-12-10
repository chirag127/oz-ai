import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  type AiRouterEnv,
  type CfRequest,
  createAiRouter,
  createRouterState,
  EEA_UK_CH,
  GEMINI_URL,
  GROQ_URL,
  OPENROUTER_URL,
} from '../src/worker.js';
import { FakeD1, hang, mockFetch, sse, status } from './helpers.js';

const env: AiRouterEnv = {
  GEMINI_API_KEY: 'g-key',
  GROQ_API_KEY: 'q-key',
  OPENROUTER_API_KEY: 'o-key',
  ALLOWED_ORIGINS: 'https://oriz.in, http://localhost:3000',
};
const body = { messages: [{ role: 'user', content: 'hi' }], stream: true };

function req(opts: { country?: string; origin?: string; method?: string; body?: string; ip?: string } = {}) {
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    'cf-connecting-ip': opts.ip ?? '1.2.3.4',
  };
  if (opts.origin) headers.origin = opts.origin;
  const method = opts.method ?? 'POST';
  const r = new Request('https://oriz-ai.example.workers.dev/ai/chat', {
    method,
    headers,
    ...(method === 'POST' && { body: opts.body ?? JSON.stringify(body) }),
  }) as CfRequest;
  Object.defineProperty(r, 'cf', { value: { country: opts.country ?? 'IN' } });
  return r;
}

afterEach(() => vi.useRealTimers());

describe('createAiRouter order and geo', () => {
  it('lists the EEA, UK and CH codes', () => {
    for (const c of ['DE', 'FR', 'NO', 'IS', 'LI', 'GB', 'CH']) expect(EEA_UK_CH.has(c)).toBe(true);
    expect(EEA_UK_CH.has('IN')).toBe(false);
    expect(EEA_UK_CH.has('US')).toBe(false);
  });

  it('tries Gemini first outside the EEA', async () => {
    const { fetch, calls } = mockFetch([[GEMINI_URL, () => sse(['g'])]]);
    const res = await createAiRouter(env, { fetch, state: createRouterState() })(req({ country: 'IN' }));
    expect(res.headers.get('x-oz-ai-provider')).toBe('gemini');
    expect(calls).toEqual([GEMINI_URL]);
  });

  it('skips Gemini for EEA, UK and CH visitors', async () => {
    const { fetch, calls } = mockFetch([[GROQ_URL, () => sse(['q'])]]);
    for (const country of ['DE', 'GB', 'CH']) {
      const res = await createAiRouter(env, { fetch, state: createRouterState() })(req({ country }));
      expect(res.headers.get('x-oz-ai-provider')).toBe('groq');
    }
    expect(calls).not.toContain(GEMINI_URL);
  });

  it('sends the key and the model for each upstream, never the client model', async () => {
    const inits: RequestInit[] = [];
    const { fetch } = mockFetch([
      [
        GEMINI_URL,
        (init) => {
          if (init) inits.push(init);
          return sse(['g']);
        },
      ],
    ]);
    const res = await createAiRouter(
      { ...env, GEMINI_MODEL: 'gemini-x' },
      { fetch, state: createRouterState() },
    )(req({ body: JSON.stringify({ ...body, model: 'gpt-anything' }) }));
    expect(res.status).toBe(200);
    expect(JSON.parse(String(inits[0]?.body)).model).toBe('gemini-x');
    expect(new Headers(inits[0]?.headers).get('authorization')).toBe('Bearer g-key');
  });

  it('falls back through Groq and OpenRouter to the Workers AI binding', async () => {
    const run = vi.fn(async () => new ReadableStream({ start: (c) => c.close() }));
    const { fetch, calls } = mockFetch([
      [GEMINI_URL, () => status(500)],
      [GROQ_URL, () => status(503)],
      [OPENROUTER_URL, () => status(502)],
    ]);
    const res = await createAiRouter({ ...env, AI: { run } }, { fetch, state: createRouterState() })(req());
    expect(res.headers.get('x-oz-ai-provider')).toBe('workers-ai');
    expect(res.headers.get('content-type')).toBe('text/event-stream');
    expect(calls).toEqual([GEMINI_URL, GROQ_URL, OPENROUTER_URL]);
    expect(res.headers.get('x-oz-ai-skipped')).toBe('gemini=500, groq=503, openrouter=502');
    expect(run).toHaveBeenCalledWith(expect.stringMatching(/^@cf\//), expect.objectContaining({ stream: true }));
  });

  it('uses the Workers AI REST endpoint when there is no binding', async () => {
    const rest = 'https://api.cloudflare.com/client/v4/accounts/acc/ai/v1/chat/completions';
    const { fetch, calls } = mockFetch([[rest, () => sse(['cf'])]]);
    const res = await createAiRouter(
      { CLOUDFLARE_ACCOUNT_ID: 'acc', CLOUDFLARE_API_TOKEN: 't', ALLOWED_ORIGINS: '*' },
      { fetch, state: createRouterState() },
    )(req());
    expect(res.headers.get('x-oz-ai-provider')).toBe('workers-ai');
    expect(calls).toEqual([rest]);
  });

  it('returns 503 with Retry-After when every upstream fails', async () => {
    const { fetch } = mockFetch([
      [GEMINI_URL, () => status(500)],
      [GROQ_URL, () => status(500)],
      [OPENROUTER_URL, () => status(500)],
    ]);
    const res = await createAiRouter(env, { fetch, state: createRouterState() })(req());
    expect(res.status).toBe(503);
    expect(res.headers.get('retry-after')).toBe('60');
  });
});

describe('createAiRouter pass-through', () => {
  it('returns the upstream body stream object unchanged', async () => {
    const upstream = sse(['a', 'b']);
    const upstreamBody = upstream.body;
    const { fetch } = mockFetch([[GEMINI_URL, () => upstream]]);
    const res = await createAiRouter(env, { fetch, state: createRouterState() })(req());
    expect(res.body).toBe(upstreamBody);
    expect(res.headers.get('content-type')).toBe('text/event-stream');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.text()).toContain('data: [DONE]');
  });
});

describe('createAiRouter failover rules', () => {
  it('skips an upstream for the UTC day after 402', async () => {
    const state = createRouterState();
    const { fetch, calls } = mockFetch([
      [GEMINI_URL, () => status(402)],
      [GROQ_URL, () => sse(['q'])],
    ]);
    const route = createAiRouter(env, { fetch, state });
    await route(req({ ip: 'a' }));
    await route(req({ ip: 'b' }));
    expect(calls.filter((c) => c === GEMINI_URL)).toHaveLength(1);
  });

  it('cools an upstream down for Retry-After after 429', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-10T10:00:00Z'));
    const state = createRouterState();
    const { fetch, calls } = mockFetch([
      [GEMINI_URL, () => status(429, { 'retry-after': '30' })],
      [GROQ_URL, () => sse(['q'])],
    ]);
    const route = createAiRouter(env, { fetch, state });
    await route(req({ ip: 'a' }));
    vi.setSystemTime(new Date('2026-12-10T10:00:29Z'));
    await route(req({ ip: 'b' }));
    vi.setSystemTime(new Date('2026-12-10T10:00:31Z'));
    await route(req({ ip: 'c' }));
    expect(calls.filter((c) => c === GEMINI_URL)).toHaveLength(2);
  });

  it('moves on after 5xx without a cooldown', async () => {
    const state = createRouterState();
    const { fetch, calls } = mockFetch([
      [GEMINI_URL, () => status(503)],
      [GROQ_URL, () => sse(['q'])],
    ]);
    const route = createAiRouter(env, { fetch, state });
    await route(req({ ip: 'a' }));
    await route(req({ ip: 'b' }));
    expect(calls.filter((c) => c === GEMINI_URL)).toHaveLength(2);
  });

  it('moves on when an upstream sends no first byte within 15 s', async () => {
    vi.useFakeTimers();
    const { fetch } = mockFetch([
      [GEMINI_URL, hang],
      [GROQ_URL, () => sse(['q'])],
    ]);
    const pending = createAiRouter(env, { fetch, state: createRouterState() })(req());
    await vi.advanceTimersByTimeAsync(15_001);
    const res = await pending;
    expect(res.headers.get('x-oz-ai-provider')).toBe('groq');
  });
});

describe('createAiRouter daily counters in D1', () => {
  it('keeps a 402 day-off across isolates', async () => {
    const db = new FakeD1();
    const { fetch, calls } = mockFetch([
      [GEMINI_URL, () => status(402)],
      [GROQ_URL, () => sse(['q'])],
    ]);
    await createAiRouter({ ...env, DB: db }, { fetch, state: createRouterState() })(req());
    const res = await createAiRouter({ ...env, DB: db }, { fetch, state: createRouterState() })(req());
    expect(res.headers.get('x-oz-ai-provider')).toBe('groq');
    expect(res.headers.get('x-oz-ai-skipped')).toBe('gemini=day-off');
    expect(calls.filter((c) => c === GEMINI_URL)).toHaveLength(1);
  });

  it('counts answers per provider per UTC day and stops at the daily limit', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-10T10:00:00Z'));
    const db = new FakeD1();
    const { fetch, calls } = mockFetch([
      [GEMINI_URL, () => sse(['g'])],
      [GROQ_URL, () => sse(['q'])],
    ]);
    const route = () =>
      createAiRouter({ ...env, DB: db, DAILY_LIMITS: 'gemini=2' }, { fetch, state: createRouterState() })(req());
    for (let i = 0; i < 3; i++) await route();
    expect(calls.filter((c) => c === GEMINI_URL)).toHaveLength(2);
    expect(db.rows.get('2026-12-10|gemini')?.count).toBe(2);
    expect(db.rows.get('2026-12-10|groq')?.count).toBe(1);
    vi.setSystemTime(new Date('2026-12-11T00:00:01Z'));
    expect((await route()).headers.get('x-oz-ai-provider')).toBe('gemini');
  });

  it('still answers when D1 fails', async () => {
    const broken = {
      prepare(): never {
        throw new Error('d1 down');
      },
    };
    const { fetch } = mockFetch([[GEMINI_URL, () => sse(['g'])]]);
    const res = await createAiRouter({ ...env, DB: broken }, { fetch, state: createRouterState() })(req());
    expect(res.status).toBe(200);
    expect(res.headers.get('x-oz-ai-skipped')).toBe('d1=error');
  });
});

describe('createAiRouter guards', () => {
  const ok = () => mockFetch([[GEMINI_URL, () => sse(['g'])]]).fetch;

  it('allows listed origins and echoes them in CORS headers', async () => {
    const res = await createAiRouter(env, { fetch: ok(), state: createRouterState() })(
      req({ origin: 'https://oriz.in' }),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get('access-control-allow-origin')).toBe('https://oriz.in');
    expect(res.headers.get('vary')).toBe('Origin');
  });

  it('rejects other origins with 403 and no CORS header', async () => {
    const { fetch, calls } = mockFetch([]);
    const res = await createAiRouter(env, { fetch, state: createRouterState() })(
      req({ origin: 'https://evil.example' }),
    );
    expect(res.status).toBe(403);
    expect(res.headers.get('access-control-allow-origin')).toBeNull();
    expect(calls).toEqual([]);
  });

  it('answers the CORS preflight', async () => {
    const res = await createAiRouter(env, { fetch: ok(), state: createRouterState() })(
      req({ origin: 'http://localhost:3000', method: 'OPTIONS' }),
    );
    expect(res.status).toBe(204);
    expect(res.headers.get('access-control-allow-methods')).toContain('POST');
    expect(res.headers.get('access-control-allow-headers')).toBe('content-type');
  });

  it('rejects large bodies, bad JSON and missing messages', async () => {
    const route = createAiRouter({ ...env, MAX_BODY_BYTES: '100' }, { fetch: ok(), state: createRouterState() });
    expect((await route(req({ body: JSON.stringify({ messages: ['x'.repeat(200)] }) }))).status).toBe(413);
    expect((await route(req({ body: '{nope' }))).status).toBe(400);
    expect((await route(req({ body: '{"messages":[]}' }))).status).toBe(400);
  });

  it('limits requests per IP per minute', async () => {
    const route = createAiRouter({ ...env, RATE_LIMIT_PER_MINUTE: '2' }, { fetch: ok(), state: createRouterState() });
    expect((await route(req({ ip: 'x' }))).status).toBe(200);
    expect((await route(req({ ip: 'x' }))).status).toBe(200);
    const limited = await route(req({ ip: 'x' }));
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get('retry-after'))).toBeGreaterThan(0);
    expect((await route(req({ ip: 'y' }))).status).toBe(200);
  });

  it('serves only POST /ai/chat', async () => {
    const route = createAiRouter(env, { fetch: ok(), state: createRouterState() });
    expect((await route(new Request('https://w.example/other', { method: 'POST' }))).status).toBe(404);
    expect((await route(req({ method: 'GET' }))).status).toBe(405);
  });

  it('never logs prompts or keys', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) => vi.spyOn(console, m));
    const { fetch } = mockFetch([
      [GEMINI_URL, () => status(500)],
      [GROQ_URL, () => sse(['q'])],
    ]);
    await createAiRouter(env, { fetch, state: createRouterState() })(req());
    for (const s of spies) expect(s).not.toHaveBeenCalled();
  });
});
