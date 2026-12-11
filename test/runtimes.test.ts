import { describe, expect, it, vi } from 'vitest';
import { ENTRIES, measure } from '../scripts/bundles.js';
import {
  AI_PORT_NAME,
  type ChromeLike,
  createExtensionClient,
  extensionChat,
  type PortLike,
  serveAiMessages,
  startOrizExtensionBridge,
} from '../src/extension/index.js';
import { createRuntimeClient } from '../src/runtime/client.js';
import { hostPermissions } from '../src/runtime/profiles.js';
import {
  createMemoryStore,
  emptySharedSettings,
  importFromOriz,
  mergeOrizSettings,
  ORIZ_SETTINGS_KEY,
  parseOrizExport,
  type SharedSettings,
  watchOrizSettings,
} from '../src/runtime/shared.js';
import {
  createUserscriptClient,
  type GmApi,
  gmFetch,
  parseGmHeaders,
  startOrizUserscriptBridge,
  userscriptConnectLines,
} from '../src/userscript/index.js';
import { createVscodeClient, setVscodeKey, VSCODE_SECRET_KEY, vscodeStore } from '../src/vscode/index.js';
import { createWorkerClient } from '../src/worker/index.js';
import { MemoryStorage } from './helpers.js';

const NOW_MS = Date.UTC(2026, 11, 11, 10, 0, 0);
const now = () => NOW_MS;
const messages = [{ role: 'user' as const, content: 'hi' }];
let n = 0;
const sseBody = (pieces: string[]) =>
  `${pieces.map((c) => `data: ${JSON.stringify({ id: `r${++n}`, created: NOW_MS / 1000, choices: [{ delta: { content: c } }] })}\n\n`).join('')}data: [DONE]\n\n`;
const sse = (pieces: string[]) => new Response(sseBody(pieces), { headers: { 'content-type': 'text/event-stream' } });

const allOff = async () => {
  const { NODE_PROVIDERS } = await import('../src/node/providers.js');
  return Object.fromEntries(NODE_PROVIDERS.map((p) => [p.id, false])) as Record<string, boolean>;
};

function orizRecord(extra: Record<string, unknown> = {}) {
  return {
    schema: 2,
    order: ['groq', 'pollinations', 'nope'],
    enabled: { g4f: false, groq: true },
    keys: { groq: 'gsk-secret', openrouter: 'or-secret' },
    models: { groq: 'openai/gpt-oss-20b' },
    customUrl: '',
    ollamaUrl: '',
    timeouts: { groq: 9000 },
    retries: { groq: 0 },
    featurePrivacy: { notes: 'no-log' },
    english: false,
    updatedAt: 100,
    ...extra,
  };
}

describe('shared settings and importFromOriz', () => {
  it('reads order, models, timeouts and privacy but no keys without opt-in', () => {
    const storage = new MemoryStorage();
    storage.setItem(ORIZ_SETTINGS_KEY, JSON.stringify(orizRecord()));
    const s = importFromOriz({ storage, origin: 'https://oriz.in' });
    expect(s?.order).toEqual(['groq', 'pollinations']);
    expect(s?.keys).toEqual({});
    expect(s?.shareKeys).toBe(false);
    expect(s?.models.groq).toBe('openai/gpt-oss-20b');
    expect(s?.timeouts.groq).toBe(9000);
    expect(s?.featurePrivacy.notes).toBe('no-log');
  });

  it('copies keys only when the record says the user opted in', () => {
    const storage = new MemoryStorage();
    storage.setItem(ORIZ_SETTINGS_KEY, JSON.stringify(orizRecord({ shareKeys: true })));
    expect(importFromOriz({ storage, origin: 'https://oriz.in' })?.keys).toEqual({
      groq: 'gsk-secret',
      openrouter: 'or-secret',
    });
  });

  it('returns nothing off oriz.in, on a wrong schema or on broken JSON', () => {
    const storage = new MemoryStorage();
    storage.setItem(ORIZ_SETTINGS_KEY, JSON.stringify(orizRecord({ shareKeys: true })));
    expect(importFromOriz({ storage, origin: 'https://evil.example' })).toBeUndefined();
    storage.setItem(ORIZ_SETTINGS_KEY, JSON.stringify(orizRecord({ schema: 1 })));
    expect(importFromOriz({ storage, origin: 'https://oriz.in' })).toBeUndefined();
    storage.setItem(ORIZ_SETTINGS_KEY, '{broken');
    expect(importFromOriz({ storage, origin: 'https://oriz.in' })).toBeUndefined();
  });

  it('re-syncs on the storage event', () => {
    const storage = new MemoryStorage();
    const listeners = new Map<string, (e: { key?: string | null }) => void>();
    const target = {
      addEventListener: (t: string, l: (e: { key?: string | null }) => void) => listeners.set(t, l),
      removeEventListener: (t: string) => listeners.delete(t),
    };
    const seen: SharedSettings[] = [];
    const stop = watchOrizSettings((s) => void seen.push(s), { storage, origin: 'https://oriz.in', target });
    expect(seen).toHaveLength(0);
    storage.setItem(ORIZ_SETTINGS_KEY, JSON.stringify(orizRecord()));
    listeners.get('storage')?.({ key: 'other' });
    expect(seen).toHaveLength(0);
    listeners.get('storage')?.({ key: ORIZ_SETTINGS_KEY });
    expect(seen).toHaveLength(1);
    stop();
    expect(listeners.size).toBe(0);
  });

  it('merge removes keys that an earlier sync copied once the user stops sharing, and keeps local keys', () => {
    const shared = mergeOrizSettings(
      { ...emptySharedSettings(), keys: { mistral: 'local-only' } },
      { ...emptySharedSettings(), shareKeys: true, keys: { groq: 'g' } },
    );
    expect(shared.keys).toEqual({ mistral: 'local-only', groq: 'g' });
    expect(shared.orizKeyIds).toEqual(['groq']);
    const unshared = mergeOrizSettings(shared, { ...emptySharedSettings(), shareKeys: false });
    expect(unshared.keys).toEqual({ mistral: 'local-only' });
    expect(unshared.orizKeyIds).toBeUndefined();
  });

  it('parseOrizExport keeps keys only when the exported file has them', () => {
    const withKeys = JSON.stringify({ format: 'oz-ai-settings', version: 2, settings: orizRecord() });
    expect(parseOrizExport(withKeys).keys.groq).toBe('gsk-secret');
    const { keys: _k, ...noKeys } = orizRecord();
    expect(parseOrizExport(JSON.stringify({ format: 'oz-ai-settings', settings: noKeys })).keys).toEqual({});
    expect(() => parseOrizExport('nope')).toThrow(/valid settings file/);
  });
});

describe('shared runtime client', () => {
  it('applies store settings (order, keys, models) and the feature privacy floor', async () => {
    const off = await allOff();
    const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
    const fetch = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(url), body: JSON.parse(String(init?.body)) });
      return sse(['o', 'k']);
    }) as unknown as typeof globalThis.fetch;
    const store = createMemoryStore({
      ...emptySharedSettings(),
      enabled: { ...off, groq: true, g4f: true },
      keys: { groq: 'k' },
      models: { groq: 'm1' },
      featurePrivacy: { notes: 'no-log' },
    });
    const client = createRuntimeClient({ runtime: 'worker', fetch, now, store, defaultRetries: 0 });
    const stream = client.chat({ messages, feature: 'notes' });
    expect(await stream.text).toBe('ok');
    expect(stream.provider).toBe('groq');
    expect(calls[0]?.url).toBe('https://api.groq.com/openai/v1/chat/completions');
    expect(calls[0]?.body.model).toBe('m1');
  });

  it('picks up store changes after the first read', async () => {
    const off = await allOff();
    const store = createMemoryStore({ ...emptySharedSettings(), enabled: { ...off, kilo: true } });
    const client = createRuntimeClient({ runtime: 'node', store, fetch: vi.fn() as unknown as typeof fetch });
    await client.ready;
    expect(client.providers).toEqual(['kilo']);
    await store.save({ ...emptySharedSettings(), enabled: { ...off, grexlabs: true } });
    expect(client.providers).toEqual(['grexlabs']);
  });
});

describe('userscript entry', () => {
  it('parses GM response headers', () => {
    const h = parseGmHeaders('Content-Type: text/event-stream\r\nRetry-After: 5\r\nbad line');
    expect(h.get('content-type')).toBe('text/event-stream');
    expect(h.get('retry-after')).toBe('5');
  });

  it('gmFetch sends anonymous requests and maps status, headers and body', async () => {
    const xhr = vi.fn((d: Parameters<NonNullable<GmApi['xmlHttpRequest']>>[0]) => {
      queueMicrotask(() =>
        d.onload?.({ status: 429, responseHeaders: 'retry-after: 7', responseText: '{"error":"slow"}' }),
      );
      return { abort: vi.fn() };
    });
    const f = gmFetch(xhr);
    const res = await f('https://api.groq.com/x', {
      method: 'POST',
      headers: { authorization: 'Bearer k' },
      body: '{}',
    });
    expect(res.status).toBe(429);
    expect(res.headers.get('retry-after')).toBe('7');
    expect(await res.text()).toBe('{"error":"slow"}');
    const sent = xhr.mock.calls[0]?.[0];
    expect(sent?.anonymous).toBe(true);
    expect(sent?.headers.authorization).toBe('Bearer k');
    expect(sent?.method).toBe('POST');
  });

  it('gmFetch rejects on network errors and aborts the GM request on signal abort', async () => {
    const abort = vi.fn();
    const xhr = vi.fn((d: Parameters<NonNullable<GmApi['xmlHttpRequest']>>[0]) => {
      if (d.url.includes('fail')) queueMicrotask(() => d.onerror?.({}));
      return { abort };
    });
    const f = gmFetch(xhr);
    await expect(f('https://fail.example/')).rejects.toThrow(/network error/);
    const ctl = new AbortController();
    const p = f('https://hang.example/', { signal: ctl.signal });
    ctl.abort();
    await expect(p).rejects.toBeDefined();
    expect(abort).toHaveBeenCalled();
  });

  it('gmFetch streams with responseType stream', async () => {
    const xhr = vi.fn((d: Parameters<NonNullable<GmApi['xmlHttpRequest']>>[0]) => {
      queueMicrotask(() =>
        d.onloadstart?.({
          status: 200,
          responseHeaders: 'content-type: text/event-stream',
          response: new Response(sseBody(['a', 'b'])).body,
        }),
      );
      return {};
    });
    const res = await gmFetch(xhr, { stream: true })('https://g4f.space/v1/chat/completions');
    expect(xhr.mock.calls[0]?.[0].responseType).toBe('stream');
    expect(await res.text()).toContain('data:');
  });

  it('runs the chain over GM_xmlhttpRequest with settings from GM storage, and skips cookie providers', async () => {
    const off = await allOff();
    const values = new Map<string, unknown>();
    values.set(
      ORIZ_SETTINGS_KEY,
      JSON.stringify({
        ...emptySharedSettings(),
        enabled: { ...off, kilo: true, 'gemini-web': true },
        cookies: { 'gemini-web': 'x=1' },
      }),
    );
    const xhr = vi.fn((d: Parameters<NonNullable<GmApi['xmlHttpRequest']>>[0]) => {
      queueMicrotask(() =>
        d.onload?.({
          status: 200,
          responseHeaders: 'content-type: text/event-stream',
          responseText: sseBody(['4', '2']),
        }),
      );
      return {};
    });
    const gm: GmApi = { xmlHttpRequest: xhr, getValue: (k) => values.get(k), setValue: (k, v) => values.set(k, v) };
    const client = createUserscriptClient({ gm, now, defaultRetries: 0 });
    const stream = client.chat({ messages });
    expect(await stream.text).toBe('42');
    expect(stream.provider).toBe('kilo');
    expect(xhr.mock.calls[0]?.[0].url).toBe('https://api.kilo.ai/api/gateway/v1/chat/completions');
    expect(client.status().find((s) => s.id === 'gemini-web')?.reason).toMatch(/cookie providers do not run/);
  });

  it('throws a clear error without GM_xmlhttpRequest', () => {
    expect(() => createUserscriptClient({ gm: {}, store: null })).toThrow(/@grant GM_xmlhttpRequest/);
  });

  it('lists one @connect line per provider host', () => {
    const lines = userscriptConnectLines();
    expect(lines).toContain('// @connect      g4f.space');
    expect(lines).toContain('// @connect      api.kilo.ai');
    expect(lines.some((l) => l.includes('gemini.google.com'))).toBe(false);
  });

  it('the oriz.in bridge copies settings into GM storage, keys only with opt-in', async () => {
    const values = new Map<string, unknown>();
    const gm: GmApi = { getValue: (k) => values.get(k), setValue: (k, v) => values.set(k, v) };
    const local = new MemoryStorage();
    local.setItem(ORIZ_SETTINGS_KEY, JSON.stringify(orizRecord()));
    const g = globalThis as Record<string, unknown>;
    g.localStorage = local;
    g.location = { origin: 'https://oriz.in' };
    try {
      startOrizUserscriptBridge(gm)();
      await vi.waitFor(() => expect(values.has(ORIZ_SETTINGS_KEY)).toBe(true));
      const saved = JSON.parse(String(values.get(ORIZ_SETTINGS_KEY)));
      expect(saved.keys).toEqual({});
      expect(saved.order[0]).toBe('groq');
    } finally {
      delete g.localStorage;
      delete g.location;
    }
  });
});

/** A fake `chrome` with storage, onChanged and connectable ports. */
function fakeChrome() {
  const data: Record<string, unknown> = {};
  const changeListeners = new Set<(c: Record<string, { newValue?: unknown }>, area: string) => void>();
  const connectListeners = new Set<(p: PortLike) => void>();
  const makePair = (name: string): [PortLike, PortLike] => {
    const side = () => ({ msg: new Set<(m: unknown) => void>(), disc: new Set<() => void>() });
    const a = side();
    const b = side();
    const port = (me: ReturnType<typeof side>, other: ReturnType<typeof side>): PortLike => ({
      name,
      postMessage: (m) =>
        queueMicrotask(() => {
          for (const l of other.msg) l(structuredClone(m));
        }),
      disconnect: () =>
        queueMicrotask(() => {
          for (const l of other.disc) l();
        }),
      onMessage: { addListener: (cb) => me.msg.add(cb) },
      onDisconnect: { addListener: (cb) => me.disc.add(cb) },
    });
    return [port(a, b), port(b, a)];
  };
  const chrome: ChromeLike = {
    storage: {
      local: {
        get: async (k) => (k in data ? { [k]: data[k] } : {}),
        set: async (items) => {
          Object.assign(data, items);
          const changes = Object.fromEntries(Object.entries(items).map(([k, v]) => [k, { newValue: v }]));
          for (const l of changeListeners) l(changes, 'local');
        },
      },
      onChanged: { addListener: (cb) => changeListeners.add(cb), removeListener: (cb) => changeListeners.delete(cb) },
    },
    runtime: {
      connect: ({ name }) => {
        const [client, server] = makePair(name);
        for (const l of connectListeners) l(server);
        return client;
      },
      onConnect: { addListener: (cb) => connectListeners.add(cb), removeListener: (cb) => connectListeners.delete(cb) },
    },
  };
  return { chrome, data };
}

describe('extension entry', () => {
  it('lists host_permissions for every provider host', () => {
    const hosts = hostPermissions();
    expect(hosts).toContain('https://g4f.space/*');
    expect(hosts).toContain('http://localhost/*');
    expect(hosts.every((h) => h.endsWith('/*'))).toBe(true);
  });

  it('runs the chain with settings from chrome.storage.local and streams to a content script over a port', async () => {
    const off = await allOff();
    const { chrome } = fakeChrome();
    await chrome.storage?.local.set({
      [ORIZ_SETTINGS_KEY]: { ...emptySharedSettings(), enabled: { ...off, grexlabs: true } },
    });
    const fetch = vi.fn(async () => sse(['he', 'llo'])) as unknown as typeof globalThis.fetch;
    const client = createExtensionClient({ chrome, fetch, now, defaultRetries: 0 });
    const stop = serveAiMessages(client, { chrome });
    const stream = extensionChat({ messages }, { chrome });
    const parts: string[] = [];
    for await (const d of stream) parts.push(d.content);
    expect(parts.join('')).toBe('hello');
    expect(stream.provider).toBe('grexlabs');
    stop();
  });

  it('sends the chain error with its attempts to the content script', async () => {
    const off = await allOff();
    const { chrome } = fakeChrome();
    const fetch = vi.fn(async () => new Response('{}', { status: 500 })) as unknown as typeof globalThis.fetch;
    const client = createExtensionClient({
      chrome,
      fetch,
      now,
      store: null,
      enabled: { ...off, grexlabs: true },
      defaultRetries: 0,
    });
    serveAiMessages(client, { chrome });
    await expect(extensionChat({ messages }, { chrome }).text).rejects.toMatchObject({
      name: 'OzAiError',
      attempts: [expect.objectContaining({ provider: 'grexlabs', status: 500 })],
    });
  });

  it('ignores ports with another name', () => {
    const { chrome } = fakeChrome();
    const client = createExtensionClient({ chrome, store: null });
    serveAiMessages(client, { chrome });
    const port = chrome.runtime?.connect({ name: 'other' });
    expect(port?.name).toBe('other');
    expect(AI_PORT_NAME).toBe('oz-ai');
  });

  it('the oriz.in content-script bridge copies keys only with opt-in', async () => {
    const { chrome, data } = fakeChrome();
    const local = new MemoryStorage();
    local.setItem(ORIZ_SETTINGS_KEY, JSON.stringify(orizRecord({ shareKeys: true })));
    const g = globalThis as Record<string, unknown>;
    g.localStorage = local;
    g.location = { origin: 'https://oriz.in' };
    try {
      startOrizExtensionBridge({ chrome })();
      await vi.waitFor(() => expect(data[ORIZ_SETTINGS_KEY]).toBeDefined());
      expect((data[ORIZ_SETTINGS_KEY] as SharedSettings).keys).toEqual({ groq: 'gsk-secret', openrouter: 'or-secret' });
    } finally {
      delete g.localStorage;
      delete g.location;
    }
  });

  it.each([
    ['no shareKeys field', {}],
    ['shareKeys false', { shareKeys: false }],
  ])('the oriz.in content-script bridge copies no keys with %s', async (_label, extra) => {
    const { chrome, data } = fakeChrome();
    const local = new MemoryStorage();
    local.setItem(ORIZ_SETTINGS_KEY, JSON.stringify(orizRecord(extra)));
    const g = globalThis as Record<string, unknown>;
    g.localStorage = local;
    g.location = { origin: 'https://oriz.in' };
    try {
      startOrizExtensionBridge({ chrome })();
      await vi.waitFor(() => expect(data[ORIZ_SETTINGS_KEY]).toBeDefined());
      expect((data[ORIZ_SETTINGS_KEY] as SharedSettings).keys).toEqual({});
    } finally {
      delete g.localStorage;
      delete g.location;
    }
  });
});

describe('worker entry (Cloudflare Workers, Deno, Bun)', () => {
  it('reads keys from an env binding, config keys win, and Ollama never runs', async () => {
    const off = await allOff();
    const calls: Array<{ url: string; auth: string | undefined }> = [];
    const fetch = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(url), auth: (init?.headers as Record<string, string> | undefined)?.authorization });
      return sse(['ok']);
    }) as unknown as typeof globalThis.fetch;
    const client = createWorkerClient({
      env: {
        OZ_AI_KEY_GROQ: 'from-env',
        OZ_AI_KEY_MISTRAL: 'm-env',
        OZ_AI_OLLAMA_URL: 'http://localhost:11434',
        OTHER: 1,
      },
      keys: { mistral: 'm-config' },
      enabled: { ...off, ollama: true, groq: true, mistral: true },
      order: ['ollama', 'mistral', 'groq'],
      fetch,
      now,
      defaultRetries: 0,
    });
    expect(client.providers).toEqual(['mistral', 'groq']);
    expect(client.status().find((s) => s.id === 'ollama')?.reason).toMatch(/local providers do not run/);
    expect(await client.chat({ messages }).text).toBe('ok');
    expect(calls[0]?.auth).toBe('Bearer m-config');
  });

  it('keeps the stale-reply guard on gateways', async () => {
    const off = await allOff();
    const old = `data: ${JSON.stringify({ id: 'x', created: NOW_MS / 1000 - 3600, choices: [{ delta: { content: 'cached' } }] })}\n\n`;
    let i = 0;
    const fetch = vi.fn(async () =>
      i++ === 0 ? new Response(old, { headers: { 'content-type': 'text/event-stream' } }) : sse(['fresh']),
    ) as unknown as typeof globalThis.fetch;
    const client = createWorkerClient({ enabled: { ...off, g4f: true }, fetch, now, defaultRetries: 0 });
    expect(await client.chat({ messages }).text).toBe('fresh');
  });
});

describe('vscode entry', () => {
  function fakeVscode() {
    const secrets = new Map<string, string>();
    const config: Record<string, unknown> = {};
    const updates: Array<[string, unknown, unknown]> = [];
    return {
      secrets: {
        get: async (k: string) => secrets.get(k),
        store: async (k: string, v: string) => void secrets.set(k, v),
      },
      workspace: {
        getConfiguration: () => ({
          get: <T>(k: string) => config[k] as T | undefined,
          update: async (k: string, v: unknown, target?: unknown) => {
            updates.push([k, v, target]);
            config[k] = v;
          },
        }),
      },
      config,
      raw: secrets,
      updates,
    };
  }

  it('keeps keys in SecretStorage and order in the user settings', async () => {
    const off = await allOff();
    const vs = fakeVscode();
    vs.config.order = ['groq'];
    vs.config.enabled = { ...off, groq: true };
    await setVscodeKey(vs.secrets, 'groq', ' gsk ');
    expect(JSON.parse(vs.raw.get(VSCODE_SECRET_KEY) ?? '{}')).toEqual({ keys: { groq: 'gsk' } });
    const fetch = vi.fn(async () => sse(['ok'])) as unknown as typeof globalThis.fetch;
    const client = createVscodeClient({ secrets: vs.secrets, workspace: vs.workspace, fetch, now, defaultRetries: 0 });
    await client.ready;
    expect(client.providers).toEqual(['groq']);
    expect(await client.chat({ messages }).text).toBe('ok');
  });

  it('never writes keys into the settings file', async () => {
    const vs = fakeVscode();
    const store = vscodeStore(vs);
    await store.save({ ...emptySharedSettings(), keys: { groq: 'secret' }, order: ['groq'] });
    expect(vs.updates.every(([k, , target]) => k !== 'keys' && target === true)).toBe(true);
    expect(JSON.stringify(vs.config)).not.toContain('secret');
    expect(vs.raw.get(VSCODE_SECRET_KEY)).toContain('secret');
    await setVscodeKey(vs.secrets, 'groq', '');
    expect(JSON.parse(vs.raw.get(VSCODE_SECRET_KEY) ?? '{}').keys).toEqual({});
  });
});

describe('bundle size and runtime purity', () => {
  it.each(ENTRIES.map((e) => [e.name, e] as const))(
    '%s stays within its gzip budget',
    async (_name, entry) => {
      const m = await measure(entry);
      expect(m.gzip, `${m.name} gzip`).toBeLessThanOrEqual(m.budget);
      if (entry.noNode) expect(m.nodeImports, m.name).toEqual([]);
    },
    60_000,
  );
});
