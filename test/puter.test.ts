// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAiClient, POLLINATIONS_URL, PUTER_URL } from '../src/index.js';
import { mockFetch, sse, status } from './helpers.js';

const g = globalThis as Record<string, unknown>;
const messages = [{ role: 'user' as const, content: 'hi' }];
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
  vi.restoreAllMocks();
  delete g.puter;
});

function fakePuterScript() {
  const chat = vi.fn(async () =>
    (async function* () {
      yield { text: 'from ' };
      yield { text: 'puter' };
    })(),
  );
  const append = vi.spyOn(document.head, 'appendChild').mockImplementation(<T extends Node>(node: T): T => {
    g.puter = { ai: { chat } };
    queueMicrotask(() => (node as unknown as HTMLScriptElement).onload?.(new Event('load')));
    return node;
  });
  return { append, chat };
}

describe('Puter tier (hidden opt-in)', () => {
  it('does not load Puter.js while an earlier tier answers', async () => {
    const { append } = fakePuterScript();
    const { fetch } = mockFetch([[POLLINATIONS_URL, () => sse(['pollinations'])]]);
    const client = createAiClient({ ...OLD, fetch, storage: null, enabled: { ...OFF, puter: true } });
    expect(await client.chat({ messages }).text).toBe('pollinations');
    expect(append).not.toHaveBeenCalled();
  });

  it('loads Puter.js lazily from the CDN when the chain reaches it, once', async () => {
    const { append, chat } = fakePuterScript();
    const { fetch } = mockFetch([[POLLINATIONS_URL, () => status(503)]]);
    const client = createAiClient({ ...OLD, fetch, storage: null, enabled: { ...OFF, puter: true }, english: false });
    const stream = client.chat({ messages });
    expect(await stream.text).toBe('from puter');
    expect(stream.provider).toBe('puter');
    expect(append).toHaveBeenCalledTimes(1);
    const script = append.mock.calls[0]?.[0] as HTMLScriptElement | undefined;
    expect(script?.src).toBe(PUTER_URL);
    expect(chat).toHaveBeenCalledWith(messages, expect.objectContaining({ stream: true }));
    await client.chat({ messages }).text;
    expect(append).toHaveBeenCalledTimes(1);
  });

  it('is off unless enabled', async () => {
    const { append } = fakePuterScript();
    const { fetch } = mockFetch([[POLLINATIONS_URL, () => status(503)]]);
    await expect(createAiClient({ ...OLD, fetch, storage: null }).chat({ messages }).text).rejects.toThrow(
      'All AI providers failed',
    );
    expect(append).not.toHaveBeenCalled();
  });
});
