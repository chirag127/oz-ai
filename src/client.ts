import {
  type Attempt,
  Breaker,
  type ChatDelta,
  type ChatMessage,
  type ContentPart,
  DEFAULT_RETRIES,
  isRetryableError,
  isStaleCreated,
  OzAiError,
  ProviderError,
  SeenIds,
  StaleReplyError,
  TTFB_MS,
  tripFor,
  withTtfb,
} from './core.js';
import { ollamaBaseUrl, probeOllama } from './models.js';
import {
  ANTHROPIC_URL,
  ANTHROPIC_VERSION,
  BYOK_IDS,
  type ByokId,
  DEFAULT_ORDER,
  G4F_COMMUNITY_URL,
  G4F_EXPLICIT_MODEL,
  G4F_GROQ_URL,
  G4F_NVIDIA_URL,
  G4F_URL,
  GREXLABS_KEY,
  GREXLABS_URL,
  groupMembers,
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
import { type ChunkMeta, readAnthropic, readDeltas, readText } from './sse.js';

/** Show this near every AI input. */
export const AI_THIRD_PARTY_NOTICE =
  'AI answers come from third-party AI services. Your prompts are sent to those services, and some of them may store or read them. Do not enter private or sensitive data.';

/** Added as a system instruction to every request unless `english: false`. */
export const ENGLISH_INSTRUCTION = 'Always answer in English, even when the question is in another language.';

/**
 * Privacy floor for a request:
 * - `any`: every enabled tier may answer.
 * - `no-log`: skips tiers that may log prompts (gpt4free, GrexLabs, AI Horde). Use for personal-data features that still allow cloud BYOK or Pollinations.
 * - `local`: keeps the prompt on this device or computer (Chrome built-in AI, WebLLM, Ollama).
 */
export type Privacy = 'any' | 'no-log' | 'local';

export interface ChatRequest {
  messages: ChatMessage[];
  /** OpenAI `tools`. Tiers without tool support (Chrome, WebLLM, Anthropic) are skipped when tools are set. */
  tools?: unknown[];
  signal?: AbortSignal;
  /** Default true. Note: gpt4free `auto` always streams to avoid g4f.space's non-stream cache. */
  stream?: boolean;
  /** The privacy floor for this feature. Use `local` or `no-log` for personal data. Default `any`. */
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
  /** Model per provider. Without an entry (or `'auto'` where a default exists) the provider's `defaultModel` is used. */
  models?: Partial<Record<ProviderId, string>>;
  /** Base URL of the custom OpenAI-compatible endpoint, for example `https://api.example.com/v1`. */
  customUrl?: string;
  /** Base URL of the user's local Ollama server, default `http://localhost:11434`. */
  ollamaUrl?: string;
  /** Per-provider first-byte timeout in ms. Without an entry the provider's default (or 15 s) applies. */
  timeouts?: Partial<Record<ProviderId, number>>;
  /** Per-provider retry count on transient errors (timeout, network, 5xx). Default 1. */
  retries?: Partial<Record<ProviderId, number>>;
}

export interface AiClientOptions extends ChainConfig {
  /** Loader for the WebLLM tier, for example `() => import('@mlc-ai/web-llm')`. The tier answers only from a model already in the cache. */
  webLLM?: () => Promise<WebLLMModule>;
  /** Add `ENGLISH_INSTRUCTION` to every request. Default true. */
  english?: boolean;
  /** Default retries per tier when `retries[id]` is not set. Default `DEFAULT_RETRIES` (1). */
  defaultRetries?: number;
  /** Called each time the chain starts trying a provider. */
  onProviderChange?: (provider: ProviderId) => void;
  /** Called once per finished answer, with the provider that gave it. Use it for local usage counts. */
  onAnswer?: (provider: ProviderId) => void;
  /** Where day-skip flags live. Defaults to `sessionStorage`; `null` keeps them in memory only. */
  storage?: Storage | null;
  /** Clock for breaker and stale-reply checks (tests). Defaults to `Date.now`. */
  now?: () => number;
  fetch?: typeof fetch;
}

interface Tier {
  name: ProviderId;
  /** false = no first-byte limit unless the user set one (sign-in or model load can take minutes). */
  ttfb?: false;
  run(req: ChatRequest, signal: AbortSignal): AsyncIterable<ChatDelta>;
}

/** A tier that cannot run here. Recorded, but the breaker is not tripped and it is not retried. */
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

/** Whether a provider satisfies the requested privacy floor. */
export function allowsPrivacy(id: ProviderId, privacy: Privacy = 'any'): boolean {
  const info = providerInfo(id);
  if (privacy === 'local') return Boolean(info.local);
  if (privacy === 'no-log') return !info.mayLog;
  return true;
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
  extra: { model?: string; key?: string; stream?: boolean; onMeta?: (meta: ChunkMeta) => void } = {},
): AsyncGenerator<ChatDelta> {
  const stream = extra.stream ?? req.stream ?? true;
  const body = {
    messages: req.messages,
    stream,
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
  yield* readDeltas(res, { onMeta: extra.onMeta });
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

interface FailoverControl {
  timeoutFor(provider: ProviderId, tier: Tier): number;
  retriesFor(provider: ProviderId): number;
  now: () => number;
  onChange?: (provider: ProviderId) => void;
  onAnswer?: (provider: ProviderId) => void;
}

async function* failover(
  tiers: Tier[],
  req: ChatRequest,
  breaker: Breaker,
  ctrl: FailoverControl,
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
    ctrl.onChange?.(provider);
    const maxTries = 1 + ctrl.retriesFor(provider);
    const timeoutMs = ctrl.timeoutFor(provider, tier);
    for (let tryIndex = 0; tryIndex < maxTries; tryIndex++) {
      outer?.throwIfAborted();
      const ctl = new AbortController();
      const stop = () => ctl.abort(outer?.reason);
      outer?.addEventListener('abort', stop, { once: true });
      const it = tier.run(req, ctl.signal)[Symbol.asyncIterator]();
      try {
        let first: IteratorResult<ChatDelta>;
        try {
          first = await withTtfb(it.next(), ctl, timeoutMs);
        } catch (err) {
          if (outer?.aborted) throw outer.reason;
          const status = err instanceof ProviderError ? err.status : undefined;
          attempts.push({ provider, status, reason: err instanceof Error ? err.message : String(err) });
          if (err instanceof Skip || err instanceof StaleReplyError) break;
          if (err instanceof ProviderError && err.status > 0 && err.status < 500) {
            const trip = tripFor(err.status, err.retryAfter, ctrl.now());
            // A 402 (no credits) is an account state shared by every tier on the same host (gpt4free).
            const targets = err.status === 402 ? groupMembers(provider) : [provider];
            for (const t of targets) breaker.trip(t, trip);
            break;
          }
          if (isRetryableError(err) && tryIndex + 1 < maxTries) continue;
          break;
        }
        if (first.done) {
          attempts.push({ provider, reason: 'empty answer' });
          if (tryIndex + 1 < maxTries) continue;
          break;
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
        ctrl.onAnswer?.(provider);
        return;
      } finally {
        outer?.removeEventListener('abort', stop);
        ctl.abort();
        void it.return?.(undefined)?.catch(() => undefined);
      }
    }
  }
  const suffix =
    req.privacy === 'local'
      ? ' that run on this device'
      : req.privacy === 'no-log'
        ? ' that meet the privacy level'
        : '';
  throw new OzAiError(`All AI providers${suffix} failed`, { attempts });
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

function clampRetries(value: number | undefined, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(5, Math.max(0, Math.floor(value)));
}

export function createAiClient(opts: AiClientOptions = {}): AiClient {
  const f = opts.fetch ?? ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init));
  const now = opts.now ?? Date.now;
  const g = globalThis as typeof globalThis & Globals;
  const breaker = new Breaker({
    now,
    storage: opts.storage === null ? undefined : (opts.storage ?? defaultStorage()),
  });
  const seenIds = new SeenIds(64);
  const defaultRetries = clampRetries(opts.defaultRetries, DEFAULT_RETRIES);
  let config: ChainConfig = {
    order: opts.order,
    enabled: opts.enabled,
    keys: opts.keys,
    models: opts.models,
    customUrl: opts.customUrl,
    ollamaUrl: opts.ollamaUrl,
    timeouts: opts.timeouts,
    retries: opts.retries,
  };
  let hordeModels: Promise<string[]> | undefined;
  let ollamaModels: Promise<string[]> | undefined;
  let puterLoad: Promise<PuterApi> | undefined;
  const engines = new Map<string, Promise<WebLLMEngine>>();

  const modelFor = (id: ProviderId): string | undefined => {
    const picked = config.models?.[id]?.trim();
    const def = providerInfo(id).defaultModel;
    // Empty or 'auto' falls back to the provider's own default model (which is 'auto' for g4f-auto tiers).
    if (!picked || (picked === 'auto' && def && def !== 'auto')) return def;
    return picked;
  };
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

  const loadOllamaModels = () => {
    ollamaModels ??= probeOllama(config.ollamaUrl, f, 5_000)
      .then((res) => {
        if (!res.ok) throw new ProviderError(0, res.error ?? 'Ollama is not reachable');
        return res.models;
      })
      .catch((err: unknown) => {
        ollamaModels = undefined;
        throw err;
      });
    return ollamaModels;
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

  /** Guarded g4f.space call: never sends non-stream `auto`, rejects stale replies, retries once with stream or explicit model. */
  const g4fTier = (id: 'g4f' | 'g4f-oss' | 'g4f-nvidia' | 'g4f-groq' | 'g4f-community', baseUrl: string): Tier => ({
    name: id,
    async *run(req, signal) {
      const info = providerInfo(id);
      const model = modelFor(id) ?? info.defaultModel ?? 'auto';
      // g4f.space caches non-stream `auto` by normalized prompt; never allow stream:false with `auto`.
      const initialStream = model === 'auto' ? true : info.nonStream ? false : (req.stream ?? true);
      const call = async function* (url: string, callModel: string, stream: boolean): AsyncGenerator<ChatDelta> {
        const started = now();
        const checkFresh = (meta: ChunkMeta) => {
          if (isStaleCreated(meta.created, started)) {
            throw new StaleReplyError('old-created', { responseId: meta.id, created: meta.created });
          }
          if (meta.id && seenIds.checkAndAdd(meta.id)) {
            throw new StaleReplyError('duplicate-id', { responseId: meta.id, created: meta.created });
          }
        };
        yield* post(f, url, req, signal, { model: callModel, stream, onMeta: checkFresh });
      };

      try {
        yield* call(`${baseUrl}/chat/completions`, model, initialStream);
      } catch (err) {
        if (!(err instanceof StaleReplyError)) throw err;
        // On a stale reply, retry once: flip non-stream to stream, or switch `auto` to the explicit model on v1.
        const retryUrl =
          !initialStream || id === 'g4f' || id === 'g4f-oss' || id === 'g4f-groq'
            ? `${baseUrl}/chat/completions`
            : `${G4F_URL}/chat/completions`;
        const retryModel = !initialStream ? model : G4F_EXPLICIT_MODEL;
        yield* call(retryUrl, retryModel, true);
      }
    },
  });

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
    g4f: g4fTier('g4f', G4F_URL),
    'g4f-oss': g4fTier('g4f-oss', G4F_URL),
    'g4f-nvidia': g4fTier('g4f-nvidia', G4F_NVIDIA_URL),
    'g4f-groq': g4fTier('g4f-groq', G4F_GROQ_URL),
    'g4f-community': g4fTier('g4f-community', G4F_COMMUNITY_URL),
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
    grexlabs: {
      name: 'grexlabs',
      run(req, signal) {
        return post(f, `${GREXLABS_URL}/chat/completions`, req, signal, {
          model: modelFor('grexlabs') ?? 'auto:free',
          key: GREXLABS_KEY,
        });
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
        const wanted = config.models?.['ai-horde']?.trim();
        const model = wanted && wanted !== 'auto' && ids.includes(wanted) ? wanted : pickHordeModel(ids);
        if (!model) throw new Skip('AI Horde has no text model online');
        yield* post(f, `${HORDE_URL}/chat/completions`, req, signal, { model, key: HORDE_ANON_KEY });
      },
    },
    llm7: {
      name: 'llm7',
      run: (req, signal) => post(f, `${LLM7_URL}/chat/completions`, req, signal, { model: modelFor('llm7') }),
    },
    ollama: {
      name: 'ollama',
      async *run(req, signal) {
        const base = ollamaBaseUrl(config.ollamaUrl);
        let model = config.models?.ollama?.trim();
        if (!model || model === 'auto') {
          const installed = await loadOllamaModels();
          model = installed[0];
        }
        if (!model) throw new Skip('Ollama has no model installed');
        yield* post(f, `${base}/v1/chat/completions`, req, signal, { model });
      },
    },
    puter: {
      name: 'puter',
      ttfb: false,
      async *run(req) {
        const puter = await loadPuter();
        const picked = config.models?.puter?.trim();
        const model = picked && picked !== 'auto' ? picked : undefined;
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

  const timeoutFor = (id: ProviderId, tier: Tier): number => {
    const custom = config.timeouts?.[id];
    if (typeof custom === 'number' && Number.isFinite(custom) && custom > 0) return custom;
    if (tier.ttfb === false) return 0;
    return providerInfo(id).timeoutMs ?? TTFB_MS;
  };

  const retriesFor = (id: ProviderId): number => clampRetries(config.retries?.[id], defaultRetries);

  return {
    get providers() {
      return active();
    },
    configure(patch) {
      for (const id of BYOK_IDS) {
        if (patch.keys && (patch.keys[id] ?? '') !== (config.keys?.[id] ?? '')) breaker.clear(id);
      }
      if (patch.ollamaUrl !== undefined && patch.ollamaUrl !== config.ollamaUrl) ollamaModels = undefined;
      config = { ...config, ...patch };
    },
    resetCooldowns: (provider) => breaker.clear(provider),
    chat(req) {
      const english = req.english ?? opts.english ?? true;
      const full: ChatRequest = english ? { ...req, messages: withEnglish(req.messages) } : req;
      const ids = active().filter((id) => allowsPrivacy(id, req.privacy));
      return new ChatStream(
        failover(
          ids.map((id) => tiers[id]),
          full,
          breaker,
          { timeoutFor, retriesFor, now, onChange: opts.onProviderChange, onAnswer: opts.onAnswer },
        ),
      );
    },
  };
}
