import { vi } from 'vitest';

export type Handler = (init: RequestInit | undefined) => Response | Promise<Response>;

/** An Anthropic Messages SSE response with one `text_delta` per piece. */
export function anthropicSse(pieces: string[]): Response {
  const ev = (type: string, data: object) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
  const body = [
    ev('message_start', { message: { id: 'msg_1' } }),
    ev('content_block_start', { index: 0, content_block: { type: 'text', text: '' } }),
    ...pieces.map((text) => ev('content_block_delta', { index: 0, delta: { type: 'text_delta', text } })),
    ev('content_block_stop', { index: 0 }),
    ev('message_delta', { delta: { stop_reason: 'end_turn' } }),
    ev('message_stop', {}),
  ].join('');
  return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
}

/** A fetch mock that routes by URL prefix and records every URL it was called with. */
export function mockFetch(routes: Array<[string, Handler]>) {
  const calls: string[] = [];
  const fn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    calls.push(url);
    const route = routes.find(([prefix]) => url.startsWith(prefix));
    if (!route) throw new TypeError(`unexpected fetch ${url}`);
    return route[1](init);
  });
  return { fetch: fn as unknown as typeof fetch, calls };
}

const line = (content: string) => `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`;

/** An OpenAI SSE response with one chunk per piece. */
export function sse(pieces: string[], status = 200): Response {
  const body = `${pieces.map(line).join('')}data: [DONE]\n\n`;
  return new Response(body, { status, headers: { 'content-type': 'text/event-stream' } });
}

/** An SSE response that sends one chunk and then breaks. */
export function brokenSse(first: string): Response {
  let sent = false;
  const stream = new ReadableStream<Uint8Array>({
    pull(ctl) {
      if (sent) {
        ctl.error(new Error('connection reset'));
        return;
      }
      sent = true;
      ctl.enqueue(new TextEncoder().encode(line(first)));
    },
  });
  return new Response(stream, { headers: { 'content-type': 'text/event-stream' } });
}

export const status = (code: number, headers: Record<string, string> = {}, body = '') =>
  new Response(body || `{"error":"${code}"}`, { status: code, headers });

/** Never answers; rejects when the request is aborted. */
export const hang: Handler = (init) =>
  new Promise<Response>((_, reject) => {
    init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
  });

export class MemoryStorage implements Storage {
  readonly #map = new Map<string, string>();
  get length() {
    return this.#map.size;
  }
  clear() {
    this.#map.clear();
  }
  getItem(key: string) {
    return this.#map.get(key) ?? null;
  }
  key(index: number) {
    return [...this.#map.keys()][index] ?? null;
  }
  removeItem(key: string) {
    this.#map.delete(key);
  }
  setItem(key: string, value: string) {
    this.#map.set(key, value);
  }
}
