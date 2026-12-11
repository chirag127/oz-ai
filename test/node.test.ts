import { describe, expect, it } from 'vitest';
import {
  buildGeminiRequest,
  configFromEnv,
  createNodeAiClient,
  formatPrompt,
  G4F_GEMINI_URL,
  GEMINI_WEB_STREAM_PATH,
  GEMINI_WEB_URL,
  HUGGINGCHAT_URL,
  huggingChatCookie,
  KILO_URL,
  NODE_DEFAULT_ORDER,
  NODE_KEY_IDS,
  NODE_PROVIDERS,
  type NodeChainConfig,
  type NodeProviderId,
  type NodeProviderInfo,
  nodeBlocker,
  nodeProviderInfo,
  nodeProviderStatus,
  normalizeNodeOrder,
  OzAiError,
  parseAppPage,
  parseCookieHeader,
  runCli,
  sapisidHash,
  snapshotOf,
  wrbPayloads,
} from '../src/node/index.js';
import { anthropicSse } from './helpers.js';

const NOW_MS = Date.UTC(2026, 11, 11, 10, 0, 0);
const NOW_S = Math.floor(NOW_MS / 1000);
const now = () => NOW_MS;
const messages = [{ role: 'user' as const, content: 'hi' }];

interface Call {
  url: string;
  init: RequestInit | undefined;
}
type Route = (url: string, init: RequestInit | undefined) => Response | Promise<Response> | undefined;

/** A fetch mock that asks each route in turn and records every call. */
function recorder(...routes: Route[]) {
  const calls: Call[] = [];
  const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    calls.push({ url, init });
    for (const r of routes) {
      const res = await r(url, init);
      if (res) return res;
    }
    throw new TypeError(`unexpected fetch ${url}`);
  }) as typeof globalThis.fetch;
  return { fetch, calls };
}

let idCounter = 0;
function sseMeta(pieces: string[], meta: { id?: string; created?: number } = {}): Response {
  const id = meta.id ?? `chatcmpl-${++idCounter}`;
  const created = meta.created ?? NOW_S;
  const body = `${pieces
    .map((content) => `data: ${JSON.stringify({ id, created, choices: [{ delta: { content } }] })}\n\n`)
    .join('')}data: [DONE]\n\n`;
  return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
}
function jsonReply(content: string, meta: { id?: string; created?: number } = {}): Response {
  return Response.json({
    id: meta.id ?? `chatcmpl-${++idCounter}`,
    created: meta.created ?? NOW_S,
    choices: [{ message: { role: 'assistant', content } }],
  });
}
const header = (init: RequestInit | undefined, name: string) =>
  (init?.headers as Record<string, string> | undefined)?.[name];
const bodyOf = (init: RequestInit | undefined) => JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;

/** Only `id` is on. Adds the key, cookie or URL it needs. */
function only(id: NodeProviderId, extra: NodeChainConfig = {}): NodeChainConfig {
  const info = nodeProviderInfo(id);
  const enabled = Object.fromEntries(NODE_PROVIDERS.map((p) => [p.id, p.id === id])) as NodeChainConfig['enabled'];
  const config: NodeChainConfig = { enabled, ...extra };
  if (info.credential === 'key') config.keys = { [id]: 'test-key', ...extra.keys };
  if (info.credential === 'cookie') config.cookies = { [id]: '__Secure-1PSID=sid; SAPISID=sap', ...extra.cookies };
  if (id === 'custom') config.customUrl = 'https://llm.example.com/v1';
  if (id === 'cloudflare') config.cloudflareAccountId = 'acct123';
  if (id === 'ollama') config.ollamaUrl = 'http://localhost:11434';
  if (info.requiresModel) config.models = { [id]: 'some-model', ...extra.models };
  return config;
}

const openaiRunnable = NODE_PROVIDERS.filter(
  (p) => p.protocol === 'openai' && p.group !== 'disabled' && p.id !== 'ai-horde',
);

function expectedUrl(info: NodeProviderInfo): string {
  if (info.id === 'custom') return 'https://llm.example.com/v1/chat/completions';
  if (info.id === 'cloudflare') return 'https://api.cloudflare.com/client/v4/accounts/acct123/ai/v1/chat/completions';
  return `${info.baseUrl}/chat/completions`;
}

describe('node catalog', () => {
  it('has unique ids, a terms notice, a mayLog flag and a timeout on every provider', () => {
    const ids = NODE_PROVIDERS.map((p) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const p of NODE_PROVIDERS) {
      expect(p.termsNotice.length, p.id).toBeGreaterThan(10);
      expect(typeof p.mayLog, p.id).toBe('boolean');
      expect(p.timeoutMs, p.id).toBeGreaterThan(0);
      if (p.group === 'disabled') expect(p.disabled, p.id).toBeTruthy();
    }
  });

  it('orders gateways first, then keyless, cookie, BYOK, local and disabled', () => {
    const rank = { gateway: 0, keyless: 1, cookie: 2, byok: 3, local: 4, disabled: 5 } as const;
    const ranks = NODE_PROVIDERS.map((p) => rank[p.group]);
    expect([...ranks].sort((a, b) => a - b)).toEqual(ranks);
    expect(NODE_DEFAULT_ORDER.slice(0, 3)).toEqual(['g4f', 'g4f-oss', 'g4f-nvidia']);
    expect(NODE_DEFAULT_ORDER).toContain('pollinations');
    expect(NODE_DEFAULT_ORDER).toContain('grexlabs');
  });

  it('turns on only gateways and keyless providers by default', () => {
    const on = createNodeAiClient({ fetch: recorder().fetch }).providers;
    expect(on).toEqual(NODE_PROVIDERS.filter((p) => p.group === 'gateway' || p.group === 'keyless').map((p) => p.id));
  });

  it('turns key, cookie and local providers on when their credential is set', () => {
    const client = createNodeAiClient({
      fetch: recorder().fetch,
      keys: { groq: 'k' },
      cookies: { huggingchat: 'hf-chat=abc' },
      ollamaUrl: 'http://localhost:11434',
    });
    expect(client.providers).toEqual(expect.arrayContaining(['groq', 'huggingchat', 'ollama']));
    expect(client.providers).not.toContain('gemini');
    expect(client.providers).not.toContain('gemini-web');
  });

  it('keeps excluded providers off even when enabled, with a reason', () => {
    for (const id of ['quillbot', 'chatgpt-web', 'deepseek-web', 'opera-aria'] as const) {
      expect(nodeBlocker(id, { enabled: { [id]: true } }), id).toMatch(/Excluded/);
    }
    const status = nodeProviderStatus();
    expect(status.find((s) => s.id === 'g4f-ollama')).toMatchObject({
      active: false,
      reason: expect.stringMatching(/429/),
    });
  });

  it('normalizes the order: listed ids first, unknown ids dropped', () => {
    const order = normalizeNodeOrder(['kilo', 'nope', 'g4f']);
    expect(order.slice(0, 2)).toEqual(['kilo', 'g4f']);
    expect(order).toHaveLength(NODE_PROVIDERS.length);
  });
});

describe('every OpenAI-compatible node provider', () => {
  for (const info of openaiRunnable) {
    it(`${info.id}: request shape and SSE parsing`, async () => {
      const { fetch, calls } = recorder((url) =>
        url.endsWith('/chat/completions') ? sseMeta(['he', 'llo']) : undefined,
      );
      const client = createNodeAiClient({ fetch, now, english: false, ...only(info.id) });
      const stream = client.chat({ messages });
      expect(await stream.text).toBe('hello');
      expect(stream.provider).toBe(info.id);
      const call = calls[0];
      expect(call?.url).toBe(expectedUrl(info));
      expect(call?.init?.method).toBe('POST');
      expect(header(call?.init, 'content-type')).toBe('application/json');
      const body = bodyOf(call?.init);
      expect(body.messages).toEqual(messages);
      const model = info.requiresModel ? 'some-model' : info.defaultModel;
      if (model) expect(body.model).toBe(model);
      expect(body.stream).toBe(!info.nonStream || model === 'auto');
      const auth = header(call?.init, 'authorization');
      if (info.credential === 'key' || info.id === 'custom') expect(auth).toBe('Bearer test-key');
      else if (info.anonKey) expect(auth).toBe(`Bearer ${info.anonKey}`);
      else expect(auth).toBeUndefined();
    });

    it(`${info.id}: maps errors to the breaker and moves on`, async () => {
      const { fetch } = recorder((url) =>
        url.endsWith('/chat/completions') ? new Response('{"error":"nope"}', { status: 401 }) : undefined,
      );
      const client = createNodeAiClient({ fetch, now, ...only(info.id) });
      const err = await client.chat({ messages }).text.catch((e: unknown) => e);
      expect(err).toBeInstanceOf(OzAiError);
      expect((err as OzAiError).attempts[0]).toMatchObject({ provider: info.id, status: 401 });
      // 401 skips the provider for the rest of the UTC day.
      const again = await client.chat({ messages }).text.catch((e: unknown) => e);
      expect((again as OzAiError).attempts[0]).toMatchObject({ provider: info.id, reason: 'cooling down' });
    });

    if (info.staleGuard) {
      it(`${info.id}: rejects a stale cached reply before any text`, async () => {
        const { fetch, calls } = recorder((url) =>
          url.endsWith('/chat/completions') ? sseMeta(['old'], { created: NOW_S - 3600 }) : undefined,
        );
        const client = createNodeAiClient({ fetch, now, defaultRetries: 0, ...only(info.id) });
        const err = await client.chat({ messages }).text.catch((e: unknown) => e);
        expect(err).toBeInstanceOf(OzAiError);
        // gpt4free tiers and non-streamed calls retry once; other guarded tiers give up at once.
        expect(calls.length).toBe(info.account === 'gpt4free' || info.nonStream ? 2 : 1);
        expect((err as OzAiError).attempts.at(-1)?.reason).toMatch(/stale/);
      });
    }
  }

  it('g4f: never sends non-stream auto', async () => {
    const { fetch, calls } = recorder(() => sseMeta(['ok']));
    await createNodeAiClient({ fetch, now, ...only('g4f') }).chat({ messages, stream: false }).text;
    expect(bodyOf(calls[0]?.init)).toMatchObject({ model: 'auto', stream: true });
  });

  it('g4f-gemini: always sends a named model, never auto', async () => {
    const { fetch, calls } = recorder(() => sseMeta(['ok']));
    await createNodeAiClient({ fetch, now, ...only('g4f-gemini'), models: { 'g4f-gemini': 'auto' } }).chat({ messages })
      .text;
    expect(calls[0]?.url).toBe(`${G4F_GEMINI_URL}/chat/completions`);
    expect(bodyOf(calls[0]?.init).model).toBe('models/gemini-flash-lite-latest');
  });

  it('g4f-oss: a duplicate id flips the non-streamed call to a stream', async () => {
    const { fetch, calls } = recorder((_, init) =>
      bodyOf(init).stream ? sseMeta(['fresh']) : jsonReply('cached', { id: 'same' }),
    );
    const client = createNodeAiClient({ fetch, now, ...only('g4f-oss') });
    expect(await client.chat({ messages }).text).toBe('cached');
    expect(await client.chat({ messages }).text).toBe('fresh');
    expect(calls.map((c) => bodyOf(c.init).stream)).toEqual([false, false, true]);
  });

  it('a gpt4free 402 skips the whole gpt4free group', async () => {
    const { fetch } = recorder((url) =>
      url.startsWith('https://g4f.space/') ? new Response('{}', { status: 402 }) : sseMeta(['pollinations']),
    );
    const client = createNodeAiClient({ fetch, now, defaultRetries: 0 });
    expect(await client.chat({ messages }).text).toBe('pollinations');
    const err = await createNodeAiClient({ fetch, now, ...only('g4f-nvidia') })
      .chat({ messages })
      .text.catch((e) => e);
    expect(err).toBeInstanceOf(OzAiError);
    const stream = client.chat({ messages });
    await stream.text;
    expect(stream.provider).toBe('pollinations');
  });

  it('a 429 cools down and a 5xx is retried, then the chain moves on', async () => {
    let n = 0;
    const { fetch, calls } = recorder((url) => {
      if (url === `${KILO_URL}/chat/completions`)
        return new Response('{}', { status: 429, headers: { 'retry-after': '30' } });
      if (url.includes('grexlabs')) return ++n === 1 ? new Response('{}', { status: 503 }) : sseMeta(['grex']);
      return undefined;
    });
    const config = only('grexlabs');
    config.enabled = { ...config.enabled, kilo: true };
    config.order = ['kilo', 'grexlabs'];
    const stream = createNodeAiClient({ fetch, now, ...config }).chat({ messages });
    expect(await stream.text).toBe('grex');
    expect(calls.map((c) => c.url.split('/')[2])).toEqual(['api.kilo.ai', 'api.grexlabs.in', 'api.grexlabs.in']);
  });

  it('pollinations: its 45 s 402 becomes a cooldown, not a lost day', async () => {
    const { fetch } = recorder(() => new Response('{"error":"FREE_LIMIT wait 45 seconds"}', { status: 402 }));
    const err = (await createNodeAiClient({ fetch, now, ...only('pollinations') })
      .chat({ messages })
      .text.catch((e) => e)) as OzAiError;
    expect(err.attempts[0]?.status).toBe(429);
  });

  it('privacy no-log skips mayLog providers, local keeps only Ollama', async () => {
    const { fetch, calls } = recorder(
      (url) => (url.includes('/api/tags') ? Response.json({ models: [{ name: 'llama3' }] }) : undefined),
      () => sseMeta(['x']),
    );
    const client = createNodeAiClient({ fetch, now, ollamaUrl: 'http://localhost:11434' });
    const s1 = client.chat({ messages, privacy: 'no-log' });
    await s1.text;
    expect(s1.provider).toBe('pollinations');
    const s2 = client.chat({ messages, privacy: 'local' });
    await s2.text;
    expect(s2.provider).toBe('ollama');
    expect(calls.at(-1)?.url).toBe('http://localhost:11434/v1/chat/completions');
  });

  it('an error after the first token throws a partial OzAiError and does not switch', async () => {
    let sent = false;
    const body = new ReadableStream<Uint8Array>({
      pull(ctl) {
        if (sent) return ctl.error(new Error('reset'));
        sent = true;
        ctl.enqueue(
          new TextEncoder().encode(`data: ${JSON.stringify({ choices: [{ delta: { content: 'a' } }] })}\n\n`),
        );
      },
    });
    const { fetch } = recorder(() => new Response(body, { headers: { 'content-type': 'text/event-stream' } }));
    const err = (await createNodeAiClient({ fetch, now, ...only('kilo') })
      .chat({ messages })
      .text.catch((e) => e)) as OzAiError;
    expect(err.partial).toBe(true);
    expect(err.provider).toBe('kilo');
  });
});

describe('node providers with their own protocol', () => {
  it('ai-horde: picks a model from the live list and sends the anonymous key', async () => {
    const { fetch, calls } = recorder(
      (url) =>
        url.endsWith('/models')
          ? Response.json({ data: [{ id: 'koboldcpp/debug-x' }, { id: 'koboldcpp/Apertus-v1.5-8B' }] })
          : undefined,
      () => jsonReply('horde'),
    );
    const stream = createNodeAiClient({ fetch, now, ...only('ai-horde') }).chat({ messages });
    expect(await stream.text).toBe('horde');
    expect(bodyOf(calls[1]?.init).model).toBe('koboldcpp/Apertus-v1.5-8B');
    expect(header(calls[1]?.init, 'authorization')).toBe('Bearer 0000000000');
  });

  it('anthropic: Messages API body, key header and text deltas', async () => {
    const { fetch, calls } = recorder(() => anthropicSse(['Hel', 'lo']));
    const stream = createNodeAiClient({ fetch, now, english: false, ...only('anthropic') }).chat({ messages });
    expect(await stream.text).toBe('Hello');
    expect(calls[0]?.url).toBe('https://api.anthropic.com/v1/messages');
    expect(header(calls[0]?.init, 'x-api-key')).toBe('test-key');
    expect(header(calls[0]?.init, 'anthropic-dangerous-direct-browser-access')).toBeUndefined();
    expect(bodyOf(calls[0]?.init)).toMatchObject({ model: 'claude-opus-5-5', max_tokens: 4096 });
  });

  it('ollama: lists installed models, then posts to /v1/chat/completions', async () => {
    const { fetch, calls } = recorder(
      (url) => (url.endsWith('/api/tags') ? Response.json({ models: [{ name: 'qwen3:4b' }] }) : undefined),
      () => sseMeta(['local']),
    );
    expect(await createNodeAiClient({ fetch, now, ...only('ollama') }).chat({ messages }).text).toBe('local');
    expect(bodyOf(calls[1]?.init).model).toBe('qwen3:4b');
  });

  describe('gemini-web', () => {
    const appHtml = `<script>window.WIZ_global_data = {"SNlM0e":"xsrf-token","FdrFJe":"-1234","x":"boq_assistant-bard-web-server_20261201.01_p0"};</script>`;
    const line = (text: string) =>
      JSON.stringify([['wrb.fr', null, JSON.stringify([null, ['c_1', 'r_1'], null, null, [['rc_1', [text]]]])]]);
    const streamBody = `)]}'\n\n120\n${line('Hel')}\n30\n${line('Hello')}\n30\n${line('Hello there')}\n`;

    it('reads the XSRF token, signs the request and yields only new text', async () => {
      const { fetch, calls } = recorder(
        (url) => (url === `${GEMINI_WEB_URL}/app` ? new Response(appHtml) : undefined),
        (url) => (url.startsWith(`${GEMINI_WEB_URL}${GEMINI_WEB_STREAM_PATH}`) ? new Response(streamBody) : undefined),
      );
      const deltas: string[] = [];
      const stream = createNodeAiClient({ fetch, now, english: false, ...only('gemini-web') }).chat({ messages });
      for await (const d of stream) deltas.push(d.content);
      expect(deltas).toEqual(['Hel', 'lo', ' there']);
      expect(header(calls[0]?.init, 'cookie')).toBe('__Secure-1PSID=sid; SAPISID=sap');
      const post = calls[1];
      const url = new URL(post?.url ?? '');
      expect(url.searchParams.get('bl')).toBe('boq_assistant-bard-web-server_20261201.01_p0');
      expect(url.searchParams.get('f.sid')).toBe('-1234');
      expect(url.searchParams.get('rt')).toBe('c');
      const form = new URLSearchParams(String(post?.init?.body));
      expect(form.get('at')).toBe('xsrf-token');
      const inner = JSON.parse(JSON.parse(form.get('f.req') ?? '[]')[1]) as unknown[];
      expect((inner[0] as unknown[])[0]).toBe('hi');
      expect(inner[79]).toBe(1);
      expect(header(post?.init, 'authorization')).toBe(await sapisidHash('sap', NOW_S));
      expect(header(post?.init, 'user-agent')).toBeUndefined();
    });

    it('maps a signed-out page (no token) to 401 and skips the tier for the day', async () => {
      const { fetch } = recorder(() => new Response('<html>sign in</html>'));
      const err = (await createNodeAiClient({ fetch, now, ...only('gemini-web') })
        .chat({ messages })
        .text.catch((e) => e)) as OzAiError;
      expect(err.attempts[0]).toMatchObject({ provider: 'gemini-web', status: 401 });
    });

    it('needs a __Secure-1PSID cookie', async () => {
      const { fetch, calls } = recorder(() => new Response(appHtml));
      const err = (await createNodeAiClient({
        fetch,
        now,
        ...only('gemini-web', { cookies: { 'gemini-web': 'SAPISID=x' } }),
      })
        .chat({ messages })
        .text.catch((e) => e)) as OzAiError;
      expect(err.attempts[0]?.status).toBe(401);
      expect(calls).toHaveLength(0);
    });

    it('helpers: request layout, snapshots and SAPISIDHASH', async () => {
      const req = buildGeminiRequest('p', 'gemini-3.5-flash-lite', 'ID');
      expect(req).toHaveLength(97);
      expect(req[79]).toBe(6);
      expect(req[59]).toBe('ID');
      expect(snapshotOf([null, null, null, null, [['rc', ['a', 'ab']]]])).toBe('ab');
      expect(snapshotOf('x')).toBeUndefined();
      expect(wrbPayloads([['wrb.fr', null, '[1]'], ['other']])).toEqual([[1]]);
      expect(parseAppPage('nothing').at).toBeUndefined();
      const { createHash } = await import('node:crypto');
      const want = createHash('sha1').update('1 abc https://gemini.google.com').digest('hex');
      expect(await sapisidHash('abc', 1)).toBe(`SAPISIDHASH 1_${want}`);
    });
  });

  describe('huggingchat', () => {
    it('creates a conversation, reads the message id and streams NDJSON tokens', async () => {
      const ndjson = [
        { type: 'status', status: 'started' },
        { type: 'stream', token: 'Hi' },
        { type: 'stream', token: ' there\u0000' },
        { type: 'finalAnswer', text: 'Hi there' },
        { type: 'stream', token: 'ignored' },
      ]
        .map((e) => JSON.stringify(e))
        .join('\n');
      const { fetch, calls } = recorder(
        (url, init) =>
          url === `${HUGGINGCHAT_URL}/conversation` && init?.method === 'POST'
            ? Response.json({ conversationId: 'c1' })
            : undefined,
        (url) =>
          url === `${HUGGINGCHAT_URL}/api/v2/conversations/c1`
            ? Response.json({ json: { messages: [{ id: 'm0' }, { id: 'm1' }] } })
            : undefined,
        (url) => (url === `${HUGGINGCHAT_URL}/conversation/c1` ? new Response(ndjson) : undefined),
      );
      const stream = createNodeAiClient({
        fetch,
        now,
        english: false,
        ...only('huggingchat', { cookies: { huggingchat: 'abc123' } }),
      }).chat({ messages });
      expect(await stream.text).toBe('Hi there');
      expect(header(calls[0]?.init, 'cookie')).toBe('hf-chat=abc123');
      expect(bodyOf(calls[0]?.init)).toEqual({ model: 'omni' });
      const form = calls[2]?.init?.body as FormData;
      expect(JSON.parse(String(form.get('data')))).toMatchObject({ inputs: 'hi', id: 'm1', web_search: false });
    });

    it('maps a 401 on create to a day skip', async () => {
      const { fetch } = recorder(() => new Response('{"error":"You have to be logged in."}', { status: 401 }));
      const err = (await createNodeAiClient({ fetch, now, ...only('huggingchat') })
        .chat({ messages })
        .text.catch((e) => e)) as OzAiError;
      expect(err.attempts[0]).toMatchObject({ provider: 'huggingchat', status: 401 });
    });

    it('keeps a full cookie header as is', () => {
      expect(huggingChatCookie('hf-chat=x; token=y')).toBe('hf-chat=x; token=y');
    });
  });
});

describe('node text helpers', () => {
  it('formatPrompt keeps a lone user message and flattens a conversation', () => {
    expect(formatPrompt(messages)).toBe('hi');
    expect(
      formatPrompt([
        { role: 'system', content: 'Be brief.' },
        { role: 'user', content: 'Q' },
      ]),
    ).toBe('System: Be brief.\nUser: Q\nAssistant:');
  });

  it('parseCookieHeader splits on semicolons and keeps = in values', () => {
    expect(Object.fromEntries(parseCookieHeader('a=1; b=x=y; bad'))).toEqual({ a: '1', b: 'x=y' });
  });
});

describe('oz-ai CLI', () => {
  const io = (fetch?: typeof globalThis.fetch, env: Record<string, string> = {}) => {
    const out: string[] = [];
    const err: string[] = [];
    return { out, err, io: { out: (t: string) => out.push(t), err: (t: string) => err.push(t), env, fetch } };
  };

  it('reads keys and cookies from OZ_AI_* environment variables only', () => {
    const config = configFromEnv({
      OZ_AI_KEY_GROQ: ' g ',
      OZ_AI_KEY_POLLINATIONS_KEY: 'p',
      OZ_AI_COOKIE_GEMINI_WEB: 'c',
      OZ_AI_OLLAMA_URL: 'http://localhost:11434',
      GROQ_API_KEY: 'ignored',
    });
    expect(config).toEqual({
      keys: { groq: 'g', 'pollinations-key': 'p' },
      cookies: { 'gemini-web': 'c' },
      ollamaUrl: 'http://localhost:11434',
    });
    expect(NODE_KEY_IDS).toContain('pollinations-key');
  });

  it('--list prints every provider with on/off and mayLog', async () => {
    const t = io();
    expect(await runCli(['--list'], t.io)).toBe(0);
    const text = t.out.join('');
    expect(text.trim().split('\n')).toHaveLength(NODE_PROVIDERS.length);
    expect(text).toMatch(/^g4f\s+gateway\s+on\s+mayLog=true/m);
    expect(text).toMatch(/^groq\s+byok\s+off .*needs keys\['groq'\]/m);
  });

  it('streams an answer from the chain and names the provider on stderr', async () => {
    // The CLI uses the real clock, so the reply must be fresh now (the stale guard rejects older replies).
    const { fetch } = recorder(() => sseMeta(['4', '2'], { created: Math.floor(Date.now() / 1000) }));
    const t = io(fetch);
    expect(await runCli(['what', 'is', '6x7'], t.io)).toBe(0);
    expect(t.out.join('')).toBe('42\n');
    expect(t.err.join('')).toContain('answered by g4f');
  });

  it('--provider and --model use only that provider', async () => {
    const { fetch, calls } = recorder(() => sseMeta(['ok']));
    const t = io(fetch);
    expect(await runCli(['--provider', 'kilo', '--model', 'openrouter/free', 'hi'], t.io)).toBe(0);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(`${KILO_URL}/chat/completions`);
    expect(bodyOf(calls[0]?.init).model).toBe('openrouter/free');
  });

  it('rejects unknown providers, a provider without its key and bad privacy levels', async () => {
    expect(await runCli(['--provider', 'nope', 'hi'], io().io)).toBe(2);
    const t = io();
    expect(await runCli(['--provider', 'groq', 'hi'], t.io)).toBe(2);
    expect(t.err.join('')).toContain("needs keys['groq']");
    expect(await runCli(['--privacy', 'secret', 'hi'], io().io)).toBe(2);
    expect(await runCli(['--model', 'x', 'hi'], io().io)).toBe(2);
    expect(await runCli([], io().io)).toBe(2);
  });

  it('prints every attempt when all providers fail', async () => {
    const { fetch } = recorder(() => new Response('{}', { status: 500 }));
    const t = io(fetch);
    expect(await runCli(['--provider', 'grexlabs', 'hi'], t.io)).toBe(1);
    expect(t.err.join('')).toMatch(/grexlabs HTTP 500/);
  });
});
