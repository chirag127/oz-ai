import { vi } from 'vitest';

export type Handler = (init: RequestInit | undefined) => Response | Promise<Response>;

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

/** An in-memory stand-in for the D1 `ai_usage` table. Keys are `day|provider`. */
export class FakeD1 {
  readonly rows = new Map<string, { count: number; off: number }>();

  prepare(query: string) {
    return {
      bind: (...values: unknown[]) => ({
        run: async () => {
          const [day, provider] = values.map(String);
          const key = `${day}|${provider}`;
          const row = this.rows.get(key) ?? { count: 0, off: 0 };
          if (query.includes('SET count')) row.count += 1;
          else if (query.includes('SET off')) row.off = 1;
          this.rows.set(key, row);
          return { success: true };
        },
        all: async <T>() => {
          const day = String(values[0]);
          const results = [...this.rows]
            .filter(([key]) => key.startsWith(`${day}|`))
            .map(([key, row]) => ({ provider: key.split('|')[1], ...row }));
          return { results: results as T[] };
        },
      }),
    };
  }
}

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
