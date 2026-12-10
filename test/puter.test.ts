// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAiClient, HORDE_URL, POLLINATIONS_URL, PUTER_URL } from '../src/index.js';
import { mockFetch, sse, status } from './helpers.js';

const g = globalThis as Record<string, unknown>;
const messages = [{ role: 'user' as const, content: 'hi' }];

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

describe('Puter tier', () => {
  it('does not load Puter.js while an earlier tier answers', async () => {
    const { append } = fakePuterScript();
    const { fetch } = mockFetch([
      [`${HORDE_URL}/models`, () => status(500)],
      [POLLINATIONS_URL, () => sse(['pollinations'])],
    ]);
    expect(await createAiClient({ fetch, storage: null, puter: true }).chat({ messages }).text).toBe('pollinations');
    expect(append).not.toHaveBeenCalled();
  });

  it('loads Puter.js lazily from the CDN when the chain reaches it, once', async () => {
    const { append, chat } = fakePuterScript();
    const { fetch } = mockFetch([
      [`${HORDE_URL}/models`, () => status(500)],
      [POLLINATIONS_URL, () => status(503)],
    ]);
    const client = createAiClient({ fetch, storage: null, puter: true });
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
    const { fetch } = mockFetch([
      [`${HORDE_URL}/models`, () => status(500)],
      [POLLINATIONS_URL, () => status(503)],
    ]);
    await expect(createAiClient({ fetch, storage: null }).chat({ messages }).text).rejects.toThrow(
      'All AI providers failed',
    );
    expect(append).not.toHaveBeenCalled();
  });
});
