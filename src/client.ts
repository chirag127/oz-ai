import {
  type Attempt,
  Breaker,
  type ChatDelta,
  type ChatMessage,
  type ContentPart,
  OzAiError,
  ProviderError,
  TTFB_MS,
  tripFor,
  withTtfb,
} from './core.js';
import { readDeltas, readText } from './sse.js';

/** Show this near every AI input. */
export const AI_THIRD_PARTY_NOTICE =
  'AI answers come from third-party AI services. Your prompts are sent to those services, and some of them may store or read them. Do not enter private or sensitive data.';

export const HORDE_URL = 'https://oai.aihorde.net/v1';
/** AI Horde's documented anonymous key. */
export const HORDE_ANON_KEY = '0000000000';
export const POLLINATIONS_URL = 'https://text.pollinations.ai/openai';
export const PUTER_URL = 'https://js.puter.com/v2/';
export const WEBLLM_DEFAULT_MODEL = 'Qwen2.5-1.5B-Instruct-q4f16_1-MLC';

export interface ChatRequest {
  messages: ChatMessage[];
  /** Model hint, sent to the HTTP tiers only. AI Horde uses it only when it is in its model list. */
  model?: string;
  /** OpenAI `tools`. On-device tiers (Chrome, WebLLM) are skipped when tools are set. */
  tools?: unknown[];
  signal?: AbortSignal;
  /** Default true. */
  stream?: boolean;
}

interface WebLLMEngine {
  chat: {
    completions: {
      create(
        req: Record<string, unknown>,
      ): Promise<AsyncIterable<{ choices?: Array<{ delta?: { content?: string | null } }> }>>;
    };
  };
}
export interface WebLLMModule {
  CreateMLCEngine(model: string): Promise<WebLLMEngine>;
}
interface LmSession {
  promptStreaming(input: string, opts?: { signal?: AbortSignal }): ReadableStream<string>;
  destroy?(): void;
}
interface LanguageModelApi {
  availability(): Promise<string>;
  create(opts?: {
    initialPrompts?: Array<{ role: string; content: string }>;
    signal?: AbortSignal;
  }): Promise<LmSession>;
}
interface PuterApi {
  ai: { chat(messages: unknown, opts: Record<string, unknown>): Promise<AsyncIterable<{ text?: string }>> };
}
type Globals = { LanguageModel?: LanguageModelApi; puter?: PuterApi };

export interface AiClientOptions {
  /** Base URL of your `createAiRouter` Worker. Requests go to `<workerUrl>/ai/chat`. */
  workerUrl?: string;
  /** Opt-in WebLLM tier. `true` imports `@mlc-ai/web-llm` at run time; a loader function is better in bundled apps. */
  enableWebLLM?: boolean | (() => Promise<WebLLMModule>);
  webLLMModel?: string;
  /** Opt-in Puter.js tier (the user signs in to Puter and pays from their own allowance). */
  puter?: boolean;
  /** Called each time the chain starts trying a provider. */
  onProviderChange?: (provider: string) => void;
  /** Where day-skip flags live. Defaults to `sessionStorage`; `null` keeps them in memory only. */
  storage?: Storage | null;
  fetch?: typeof fetch;
}

interface Tier {
  name: string;
  /** false = no first-byte limit (sign-in or model download can take minutes). */
  ttfb?: false;
  run(req: ChatRequest, signal: AbortSignal): AsyncIterable<ChatDelta>;
}

/** A tier that cannot run here. Recorded, but the breaker is not tripped. */
class Skip extends Error {}

const textOf = (c: string | ContentPart[] | null): string =>
  typeof c === 'string' ? c : (c ?? []).map((p) => p.text ?? '').join('');

/** Picks the largest general model (up to 40B) from AI Horde's list; skips uncensored and debug builds. */
export function pickHordeModel(ids: string[]): string | undefined {
  const clean = ids.filter((id) => !/uncensored|abliterated|heretic|debug/i.test(id));
  const known = clean.filter((id) => /qwen|gemma|llama|mistral|apertus/i.test(id));
  const pool = known.length ? known : clean;
  const size = (id: string) => {
    const b = Number(/(\d+(?:\.\d+)?)B/i.exec(id)?.[1] ?? 0);
    return b <= 40 ? b : 0;
  };
  return [...pool].sort((a, b) => size(b) - size(a))[0];
}

async function* post(
  f: typeof fetch,
  url: string,
  req: ChatRequest,
  signal: AbortSignal,
  extra: { model?: string; key?: string } = {},
): AsyncGenerator<ChatDelta> {
  const model = extra.model ?? req.model;
  const body = {
    messages: req.messages,
    stream: req.stream ?? true,
    ...(model && { model }),
    ...(req.tools && { tools: req.tools }),
  };
  const res = await f(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(extra.key && { authorization: `Bearer ${extra.key}` }) },
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new ProviderError(res.status, `HTTP ${res.status}`, res.headers.get('retry-after'), text.slice(0, 500));
  }
  yield* readDeltas(res);
}

/** The read-once result of `chat()`: iterate it for deltas, or await `text` for the whole answer. */
export class ChatStream implements AsyncIterable<ChatDelta> {
  /** The provider that answered; set once the first delta arrives. */
  provider: string | undefined;
  readonly #source: AsyncGenerator<ChatDelta & { provider: string }>;
  readonly #text: Promise<string>;
  #settle!: (text: string, err?: unknown) => void;
  #started = false;

  constructor(source: AsyncGenerator<ChatDelta & { provider: string }>) {
    this.#source = source;
    this.#text = new Promise<string>((resolve, reject) => {
      this.#settle = (text, err) => (err === undefined ? resolve(text) : reject(err));
    });
    this.#text.catch(() => undefined);
  }

  /** The whole answer. Reading it without iterating drains the stream. */
  get text(): Promise<string> {
    if (!this.#started) void this.#drain();
    return this.#text;
  }

  async #drain(): Promise<void> {
    try {
      for await (const _ of this) {
        // Deltas are collected by the iterator.
      }
    } catch {
      // The error is already in `text`.
    }
  }

  async *[Symbol.asyncIterator](): AsyncGenerator<ChatDelta> {
    if (this.#started) throw new Error('A chat stream can be read only once');
    this.#started = true;
    let text = '';
    try {
      for await (const { provider, ...delta } of this.#source) {
        this.provider = provider;
        text += delta.content;
        yield delta;
      }
    } catch (err) {
      this.#settle(text, err);
      throw err;
    } finally {
      this.#settle(text);
    }
  }
}

async function* failover(
  tiers: Tier[],
  req: ChatRequest,
  breaker: Breaker,
  onChange?: (provider: string) => void,
): AsyncGenerator<ChatDelta & { provider: string }> {
  const attempts: Attempt[] = [];
  const outer = req.signal;
  for (const tier of tiers) {
    const provider = tier.name;
    if (breaker.isOpen(provider)) {
      attempts.push({ provider, reason: 'cooling down' });
      continue;
    }
    outer?.throwIfAborted();
    onChange?.(provider);
    const ctl = new AbortController();
    const stop = () => ctl.abort(outer?.reason);
    outer?.addEventListener('abort', stop, { once: true });
    const it = tier.run(req, ctl.signal)[Symbol.asyncIterator]();
    try {
      let first: IteratorResult<ChatDelta>;
      try {
        first = await withTtfb(it.next(), ctl, tier.ttfb === false ? 0 : TTFB_MS);
      } catch (err) {
        if (outer?.aborted) throw outer.reason;
        const status = err instanceof ProviderError ? err.status : undefined;
        attempts.push({ provider, status, reason: err instanceof Error ? err.message : String(err) });
        if (err instanceof ProviderError && err.status > 0)
          breaker.trip(provider, tripFor(err.status, err.retryAfter, Date.now()));
        continue;
      }
      if (first.done) {
        attempts.push({ provider, reason: 'empty answer' });
        continue;
      }
      try {
        yield { ...first.value, provider };
        for (let r = await it.next(); !r.done; r = await it.next()) yield { ...r.value, provider };
      } catch (err) {
        if (outer?.aborted) throw outer.reason;
        throw new OzAiError(`${provider} failed after its answer started`, {
          provider,
          partial: true,
          attempts,
          cause: err,
        });
      }
      return;
    } finally {
      outer?.removeEventListener('abort', stop);
      ctl.abort();
      void it.return?.(undefined)?.catch(() => undefined);
    }
  }
  throw new OzAiError('All AI providers failed', { attempts });
}

export interface AiClient {
  chat(req: ChatRequest): ChatStream;
  /** Provider names in chain order. */
  readonly providers: string[];
}

function defaultStorage(): Storage | undefined {
  try {
    return globalThis.sessionStorage;
  } catch {
    return undefined;
  }
}

export function createAiClient(opts: AiClientOptions = {}): AiClient {
  const f = opts.fetch ?? ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init));
  const g = globalThis as typeof globalThis & Globals;
  const breaker = new Breaker({ storage: opts.storage === null ? undefined : (opts.storage ?? defaultStorage()) });
  let hordeModels: Promise<string[]> | undefined;
  let puterLoad: Promise<PuterApi> | undefined;
  let engine: Promise<WebLLMEngine> | undefined;

  const loadHordeModels = () => {
    hordeModels ??= f(`${HORDE_URL}/models`, { headers: { authorization: `Bearer ${HORDE_ANON_KEY}` } })
      .then(async (res) => {
        if (!res.ok) throw new ProviderError(res.status, `models HTTP ${res.status}`, res.headers.get('retry-after'));
        const json = (await res.json()) as { data?: Array<{ id: string }> };
        return (json.data ?? []).map((m) => m.id);
      })
      .catch((err: unknown) => {
        hordeModels = undefined;
        throw err;
      });
    return hordeModels;
  };

  const loadPuter = (): Promise<PuterApi> => {
    if (g.puter) return Promise.resolve(g.puter);
    if (typeof document === 'undefined') return Promise.reject(new Skip('Puter.js needs a browser'));
    puterLoad ??= new Promise<PuterApi>((resolve, reject) => {
      const script = document.createElement('script');
      script.src = PUTER_URL;
      script.async = true;
      script.onload = () => (g.puter ? resolve(g.puter) : reject(new ProviderError(0, 'Puter.js did not start')));
      script.onerror = () => reject(new ProviderError(0, 'Puter.js failed to load'));
      document.head.appendChild(script);
    }).catch((err: unknown) => {
      puterLoad = undefined;
      throw err;
    });
    return puterLoad;
  };

  const tiers: Tier[] = [
    {
      name: 'chrome-ai',
      async *run(req, signal) {
        const lm = g.LanguageModel;
        if (!lm) throw new Skip('Chrome built-in AI is not available');
        if (req.tools?.length) throw new Skip('Chrome built-in AI has no tools');
        if ((await lm.availability()) !== 'available') throw new Skip('Chrome built-in AI model is not ready');
        const msgs = req.messages.map((m) => ({ role: m.role, content: textOf(m.content) }));
        const last = msgs.pop();
        if (last?.role !== 'user') throw new Skip('the last message must come from the user');
        const session = await lm.create({ initialPrompts: msgs.filter((m) => m.role !== 'tool'), signal });
        try {
          yield* readText(session.promptStreaming(last.content, { signal }));
        } finally {
          session.destroy?.();
        }
      },
    },
    {
      name: 'ai-horde',
      async *run(req, signal) {
        const ids = await loadHordeModels();
        const model = req.model && ids.includes(req.model) ? req.model : pickHordeModel(ids);
        if (!model) throw new Skip('AI Horde has no text model online');
        yield* post(f, `${HORDE_URL}/chat/completions`, req, signal, { model, key: HORDE_ANON_KEY });
      },
    },
    {
      name: 'pollinations',
      async *run(req, signal) {
        try {
          yield* post(f, POLLINATIONS_URL, req, signal, { model: req.model ?? 'openai' });
        } catch (err) {
          // Pollinations answers its 1-reply-per-45-s limit with 402; treat that as a short cooldown, not a lost day.
          if (err instanceof ProviderError && err.status === 402 && /FREE_LIMIT|seconds/i.test(err.body)) {
            throw new ProviderError(429, err.message, '45', err.body);
          }
          throw err;
        }
      },
    },
  ];
  if (opts.puter) {
    tiers.push({
      name: 'puter',
      ttfb: false,
      async *run(req) {
        const puter = await loadPuter();
        const parts = await puter.ai.chat(req.messages, {
          stream: true,
          ...(req.model && { model: req.model }),
          ...(req.tools && { tools: req.tools }),
        });
        for await (const part of parts) if (part?.text) yield { content: part.text };
      },
    });
  }
  if (opts.workerUrl) {
    const url = new URL('/ai/chat', opts.workerUrl).href;
    tiers.push({ name: 'worker', run: (req, signal) => post(f, url, req, signal) });
  }
  if (opts.enableWebLLM) {
    const loader = opts.enableWebLLM;
    const specifier = '@mlc-ai/web-llm';
    tiers.push({
      name: 'webllm',
      ttfb: false,
      async *run(req) {
        if (req.tools?.length) throw new Skip('WebLLM tier has no tools');
        engine ??= (
          typeof loader === 'function'
            ? loader()
            : (import(/* webpackIgnore: true */ /* @vite-ignore */ specifier) as Promise<WebLLMModule>)
        ).then((mod) => mod.CreateMLCEngine(opts.webLLMModel ?? WEBLLM_DEFAULT_MODEL));
        const chunks = await (await engine).chat.completions.create({ messages: req.messages, stream: true });
        for await (const c of chunks) {
          const content = c.choices?.[0]?.delta?.content;
          if (content) yield { content };
        }
      },
    });
  }

  return {
    providers: tiers.map((t) => t.name),
    chat: (req) => new ChatStream(failover(tiers, req, breaker, opts.onProviderChange)),
  };
}
