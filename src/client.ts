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
import {
  ANTHROPIC_URL,
  ANTHROPIC_VERSION,
  BYOK_IDS,
  type ByokId,
  DEFAULT_ORDER,
  HORDE_ANON_KEY,
  HORDE_URL,
  isByokId,
  isProviderId,
  LLM7_URL,
  POLLINATIONS_URL,
  type ProviderId,
  PUTER_URL,
  providerInfo,
  WEBLLM_DEFAULT_MODEL,
} from './providers.js';
import { readAnthropic, readDeltas, readText } from './sse.js';

/** Show this near every AI input. */
export const AI_THIRD_PARTY_NOTICE =
  'AI answers come from third-party AI services. Your prompts are sent to those services, and some of them may store or read them. Do not enter private or sensitive data.';

/** Added as a system instruction to every request unless `english: false`. */
export const ENGLISH_INSTRUCTION = 'Always answer in English, even when the question is in another language.';

/** `local` keeps the prompt on the device: only on-device tiers (Chrome built-in AI, WebLLM) may answer. */
export type Privacy = 'any' | 'local';

export interface ChatRequest {
  messages: ChatMessage[];
  /** OpenAI `tools`. Tiers without tool support (Chrome, WebLLM, Anthropic) are skipped when tools are set. */
  tools?: unknown[];
  signal?: AbortSignal;
  /** Default true. */
  stream?: boolean;
  /** The privacy floor for this feature. Use `local` for personal data. Default `any`. */
  privacy?: Privacy;
  /** Overrides the client's `english` option for this request. */
  english?: boolean;
  /** Anthropic needs a limit. Default 4096. */
  maxTokens?: number;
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

export interface WebLLMProgress {
  progress: number;
  text: string;
}

/** The part of `@mlc-ai/web-llm` this package uses. Pass `() => import('@mlc-ai/web-llm')`. */
export interface WebLLMModule {
  CreateMLCEngine(
    model: string,
    config?: { initProgressCallback?: (report: WebLLMProgress) => void },
  ): Promise<WebLLMEngine>;
  hasModelInCache?(model: string): Promise<boolean>;
}

interface LmSession {
  promptStreaming(input: string, opts?: { signal?: AbortSignal }): ReadableStream<string>;
  destroy?(): void;
}
interface LanguageModelApi {
  availability(opts?: Record<string, unknown>): Promise<string>;
  create(opts?: {
    initialPrompts?: Array<{ role: string; content: string }>;
    signal?: AbortSignal;
    expectedInputs?: unknown[];
    expectedOutputs?: unknown[];
  }): Promise<LmSession>;
}
interface PuterApi {
  ai: { chat(messages: unknown, opts: Record<string, unknown>): Promise<AsyncIterable<{ text?: string }>> };
}
type Globals = { LanguageModel?: LanguageModelApi; puter?: PuterApi };

/** What the user can change in settings. Every field is optional; defaults come from `PROVIDERS`. */
export interface ChainConfig {
  /** Chain order. Unknown ids are dropped; missing ids keep their default place at the end. */
  order?: ProviderId[];
  /** On/off per provider. Without an entry, opt-in and hidden providers are off and the rest are on. */
  enabled?: Partial<Record<ProviderId, boolean>>;
  /** The user's own keys. A BYOK provider without a key is left out of the chain. */
  keys?: Partial<Record<ByokId, string>>;
  /** Model per provider. Without an entry the provider's `defaultModel` is used. */
  models?: Partial<Record<ProviderId, string>>;
  /** Base URL of the custom OpenAI-compatible endpoint, for example `https://api.example.com/v1`. */
  customUrl?: string;
}

export interface AiClientOptions extends ChainConfig {
  /** Loader for the WebLLM tier, for example `() => import('@mlc-ai/web-llm')`. The tier answers only from a model already in the cache. */
  webLLM?: () => Promise<WebLLMModule>;
  /** Add `ENGLISH_INSTRUCTION` to every request. Default true. */
  english?: boolean;
  /** Called each time the chain starts trying a provider. */
  onProviderChange?: (provider: ProviderId) => void;
  /** Called once per finished answer, with the provider that gave it. Use it for local usage counts. */
  onAnswer?: (provider: ProviderId) => void;
  /** Where day-skip flags live. Defaults to `sessionStorage`; `null` keeps them in memory only. */
  storage?: Storage | null;
  fetch?: typeof fetch;
}

interface Tier {
  name: ProviderId;
  /** false = no first-byte limit (sign-in or model load can take minutes). */
  ttfb?: false;
  run(req: ChatRequest, signal: AbortSignal): AsyncIterable<ChatDelta>;
}

/** A tier that cannot run here. Recorded, but the breaker is not tripped. */
class Skip extends Error {}

const textOf = (c: string | ContentPart[] | null): string =>
  typeof c === 'string' ? c : (c ?? []).map((p) => p.text ?? '').join('');

/** Scripts the Gemini Nano models do not handle: Indic scripts, Arabic and Urdu. */
const NON_NANO_SCRIPT = /[؀-ۿऀ-෿]/;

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

/** Adds the English instruction to the first system message, or as a new first message. */
export function withEnglish(messages: ChatMessage[]): ChatMessage[] {
  const [first, ...rest] = messages;
  if (first?.role === 'system') {
    return [{ ...first, content: `${textOf(first.content)}\n\n${ENGLISH_INSTRUCTION}`.trim() }, ...rest];
  }
  return [{ role: 'system', content: ENGLISH_INSTRUCTION }, ...messages];
}

/** Returns a full order: known ids from `order` first, then every other id in its default place. */
export function normalizeOrder(order: readonly unknown[] | undefined): ProviderId[] {
  const seen = new Set<ProviderId>();
  for (const id of order ?? []) if (isProviderId(id)) seen.add(id);
  for (const id of DEFAULT_ORDER) seen.add(id);
  return [...seen];
}

/** Whether a provider is on: the explicit setting, else on unless it is opt-in. */
export function isEnabled(id: ProviderId, enabled: ChainConfig['enabled']): boolean {
  return enabled?.[id] ?? !providerInfo(id).optIn;
}

/** The chat completions URL for a custom base URL. A URL that already ends in `/chat/completions` is kept. */
export function customChatUrl(base: string): string {
  const trimmed = base.trim().replace(/\/+$/, '');
  return /\/chat\/completions$/.test(trimmed) ? trimmed : `${trimmed}/chat/completions`;
}

async function* post(
  f: typeof fetch,
  url: string,
  req: ChatRequest,
  signal: AbortSignal,
  extra: { model?: string; key?: string } = {},
): AsyncGenerator<ChatDelta> {
  const body = {
    messages: req.messages,
    stream: req.stream ?? true,
    ...(extra.model && { model: extra.model }),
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

/** Builds the Anthropic Messages API body from OpenAI messages. System messages become `system`. */
export function toAnthropicBody(req: ChatRequest, model: string): Record<string, unknown> {
  const system = req.messages
    .filter((m) => m.role === 'system')
    .map((m) => textOf(m.content))
    .join('\n\n');
  const messages = req.messages
    .filter((m) => m.role === 'user' || m.role === 'assistant')
    .map((m) => ({ role: m.role, content: textOf(m.content) }));
  return {
    model,
    max_tokens: req.maxTokens ?? 4096,
    stream: req.stream ?? true,
    ...(system && { system }),
    messages,
  };
}

/** The read-once result of `chat()`: iterate it for deltas, or await `text` for the whole answer. */
export class ChatStream implements AsyncIterable<ChatDelta> {
  /** The provider that answered; set once the first delta arrives. */
  provider: ProviderId | undefined;
  readonly #source: AsyncGenerator<ChatDelta & { provider: ProviderId }>;
  readonly #text: Promise<string>;
  #settle!: (text: string, err?: unknown) => void;
  #started = false;

  constructor(source: AsyncGenerator<ChatDelta & { provider: ProviderId }>) {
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
  hooks: { onChange?: (provider: ProviderId) => void; onAnswer?: (provider: ProviderId) => void },
): AsyncGenerator<ChatDelta & { provider: ProviderId }> {
  const attempts: Attempt[] = [];
  const outer = req.signal;
  for (const tier of tiers) {
    const provider = tier.name;
    if (breaker.isOpen(provider)) {
      attempts.push({ provider, reason: 'cooling down' });
      continue;
    }
    outer?.throwIfAborted();
    hooks.onChange?.(provider);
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
      hooks.onAnswer?.(provider);
      return;
    } finally {
      outer?.removeEventListener('abort', stop);
      ctl.abort();
      void it.return?.(undefined)?.catch(() => undefined);
    }
  }
  const local = req.privacy === 'local' ? ' that run on this device' : '';
  throw new OzAiError(`All AI providers${local} failed`, { attempts });
}

export interface AiClient {
  chat(req: ChatRequest): ChatStream;
  /** Provider ids that can run now, in chain order (on, and with a key where one is needed). */
  readonly providers: ProviderId[];
  /** Changes the chain at run time (for example after the user edits settings). Changed keys lift that provider's day-off flag. */
  configure(patch: ChainConfig): void;
  /** Lifts cooldowns and day-off flags for one provider, or for all. */
  resetCooldowns(provider?: ProviderId): void;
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
  let config: ChainConfig = {
    order: opts.order,
    enabled: opts.enabled,
    keys: opts.keys,
    models: opts.models,
    customUrl: opts.customUrl,
  };
  let hordeModels: Promise<string[]> | undefined;
  let puterLoad: Promise<PuterApi> | undefined;
  const engines = new Map<string, Promise<WebLLMEngine>>();

  const modelFor = (id: ProviderId) => config.models?.[id] || providerInfo(id).defaultModel;
  const keyFor = (id: ByokId) => config.keys?.[id]?.trim() || undefined;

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

  const byok = (id: Exclude<ByokId, 'anthropic'>): Tier => ({
    name: id,
    run(req, signal) {
      const key = keyFor(id);
      const base = id === 'custom' ? config.customUrl : providerInfo(id).baseUrl;
      if (!key || !base) throw new Skip('no key set');
      const url = id === 'custom' ? customChatUrl(base) : `${base}/chat/completions`;
      return post(f, url, req, signal, { model: modelFor(id), key });
    },
  });

  const tiers: Record<ProviderId, Tier> = {
    pollinations: {
      name: 'pollinations',
      async *run(req, signal) {
        try {
          yield* post(f, POLLINATIONS_URL, req, signal, { model: modelFor('pollinations') ?? 'openai' });
        } catch (err) {
          // Pollinations answers its 1-reply-per-45-s limit with 402; treat that as a 45 s cooldown, not a lost day.
          if (err instanceof ProviderError && err.status === 402 && /FREE_LIMIT|seconds/i.test(err.body)) {
            throw new ProviderError(429, err.message, '45', err.body);
          }
          throw err;
        }
      },
    },
    'chrome-ai': {
      name: 'chrome-ai',
      async *run(req, signal) {
        const lm = g.LanguageModel;
        if (!lm) throw new Skip('Chrome built-in AI is not available');
        if (req.tools?.length) throw new Skip('Chrome built-in AI has no tools');
        const msgs = req.messages.map((m) => ({ role: m.role, content: textOf(m.content) }));
        if (msgs.some((m) => NON_NANO_SCRIPT.test(m.content))) throw new Skip('Chrome built-in AI lacks this language');
        const langs = {
          expectedInputs: [{ type: 'text', languages: ['en'] }],
          expectedOutputs: [{ type: 'text', languages: ['en'] }],
        };
        // Only a model that is already on the device: `downloadable` would start a large download.
        if ((await lm.availability(langs)) !== 'available') throw new Skip('Chrome built-in AI model is not ready');
        const last = msgs.pop();
        if (last?.role !== 'user') throw new Skip('the last message must come from the user');
        const session = await lm.create({ ...langs, initialPrompts: msgs.filter((m) => m.role !== 'tool'), signal });
        try {
          yield* readText(session.promptStreaming(last.content, { signal }));
        } finally {
          session.destroy?.();
        }
      },
    },
    webllm: {
      name: 'webllm',
      ttfb: false,
      async *run(req) {
        if (req.tools?.length) throw new Skip('WebLLM has no tools');
        if (!opts.webLLM) throw new Skip('WebLLM is not set up');
        const model = modelFor('webllm') ?? WEBLLM_DEFAULT_MODEL;
        const mod = await opts.webLLM();
        // Never download here: the user starts the download in settings.
        if (!mod.hasModelInCache || !(await mod.hasModelInCache(model)))
          throw new Skip('the WebLLM model is not downloaded');
        let engine = engines.get(model);
        if (!engine) {
          engine = mod.CreateMLCEngine(model);
          engine.catch(() => engines.delete(model));
          engines.set(model, engine);
        }
        const chunks = await (await engine).chat.completions.create({ messages: req.messages, stream: true });
        for await (const c of chunks) {
          const content = c.choices?.[0]?.delta?.content;
          if (content) yield { content };
        }
      },
    },
    gemini: byok('gemini'),
    openrouter: byok('openrouter'),
    groq: byok('groq'),
    cohere: byok('cohere'),
    custom: byok('custom'),
    anthropic: {
      name: 'anthropic',
      async *run(req, signal) {
        const key = keyFor('anthropic');
        if (!key) throw new Skip('no key set');
        if (req.tools?.length) throw new Skip('the Anthropic tier has no tools');
        const res = await f(ANTHROPIC_URL, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-api-key': key,
            'anthropic-version': ANTHROPIC_VERSION,
            // Documented opt-in for calls from a browser with the user's own key.
            'anthropic-dangerous-direct-browser-access': 'true',
          },
          body: JSON.stringify(toAnthropicBody(req, modelFor('anthropic') ?? 'claude-opus-5-5')),
          signal,
        });
        if (!res.ok) {
          const text = await res.text().catch(() => '');
          throw new ProviderError(res.status, `HTTP ${res.status}`, res.headers.get('retry-after'), text.slice(0, 500));
        }
        yield* readAnthropic(res);
      },
    },
    'ai-horde': {
      name: 'ai-horde',
      async *run(req, signal) {
        const ids = await loadHordeModels();
        const wanted = config.models?.['ai-horde'];
        const model = wanted && ids.includes(wanted) ? wanted : pickHordeModel(ids);
        if (!model) throw new Skip('AI Horde has no text model online');
        yield* post(f, `${HORDE_URL}/chat/completions`, req, signal, { model, key: HORDE_ANON_KEY });
      },
    },
    llm7: {
      name: 'llm7',
      run: (req, signal) => post(f, `${LLM7_URL}/chat/completions`, req, signal, { model: modelFor('llm7') }),
    },
    puter: {
      name: 'puter',
      ttfb: false,
      async *run(req) {
        const puter = await loadPuter();
        const model = config.models?.puter;
        const parts = await puter.ai.chat(req.messages, {
          stream: true,
          ...(model && { model }),
          ...(req.tools && { tools: req.tools }),
        });
        for await (const part of parts) if (part?.text) yield { content: part.text };
      },
    },
  };

  const canRun = (id: ProviderId): boolean => {
    if (!isEnabled(id, config.enabled)) return false;
    if (id === 'webllm') return Boolean(opts.webLLM);
    if (id === 'custom') return Boolean(keyFor('custom') && config.customUrl?.trim());
    if (isByokId(id)) return Boolean(keyFor(id));
    return true;
  };

  const active = () => normalizeOrder(config.order).filter(canRun);

  return {
    get providers() {
      return active();
    },
    configure(patch) {
      for (const id of BYOK_IDS) {
        if (patch.keys && (patch.keys[id] ?? '') !== (config.keys?.[id] ?? '')) breaker.clear(id);
      }
      config = { ...config, ...patch };
    },
    resetCooldowns: (provider) => breaker.clear(provider),
    chat(req) {
      const english = req.english ?? opts.english ?? true;
      const full: ChatRequest = english ? { ...req, messages: withEnglish(req.messages) } : req;
      const ids = active().filter((id) => req.privacy !== 'local' || providerInfo(id).local);
      return new ChatStream(
        failover(
          ids.map((id) => tiers[id]),
          full,
          breaker,
          { onChange: opts.onProviderChange, onAnswer: opts.onAnswer },
        ),
      );
    },
  };
}
