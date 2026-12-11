/**
 * The Node client (`@chirag127/oz-ai/node`). Same config shape and failover rules as the browser client, with the
 * Node provider catalog. Keys and cookies come only from the config object: the library never reads files or
 * environment variables.
 */

import {
  type ChatRequest,
  ChatStream,
  clampRetries,
  failover,
  freshnessCheck,
  type Privacy,
  post,
  Skip,
  type Tier,
} from '../chain.js';
import { customChatUrl, pickHordeModel, toAnthropicBody, withEnglish } from '../client.js';
import { Breaker, DEFAULT_RETRIES, ProviderError, SeenIds, StaleReplyError } from '../core.js';
import { ollamaBaseUrl, probeOllama } from '../models.js';
import { ANTHROPIC_URL, G4F_EXPLICIT_MODEL, G4F_URL, HORDE_ANON_KEY, HORDE_URL } from '../providers.js';
import { type RuntimeName, runtimeBlocker, sendsBrowserOrigin } from '../runtime/profiles.js';
import { readAnthropic } from '../sse.js';
import { geminiWebChat } from './gemini-web.js';
import { huggingChat } from './huggingchat.js';
import {
  ANTHROPIC_VERSION,
  isNodeCookieId,
  isNodeKeyId,
  isNodeProviderId,
  NODE_COOKIE_IDS,
  NODE_DEFAULT_ORDER,
  NODE_KEY_IDS,
  NODE_PROVIDERS,
  type NodeCookieId,
  type NodeKeyId,
  type NodeProviderId,
  type NodeProviderInfo,
  nodeProviderInfo,
} from './providers.js';

export type { ChatRequest, Privacy };

/** What the user can change. Every field is optional; defaults come from `NODE_PROVIDERS`. */
export interface NodeChainConfig {
  /** Chain order. Unknown ids are dropped; missing ids keep their default place after the listed ones. */
  order?: NodeProviderId[];
  /**
   * On/off per provider. Without an entry: gateways and keyless providers are on, cookie and key providers are on
   * when their cookie or key is set, Ollama is on when `ollamaUrl` is set, and disabled providers are off.
   */
  enabled?: Partial<Record<NodeProviderId, boolean>>;
  /** The user's own keys. Sent only to that provider. */
  keys?: Partial<Record<NodeKeyId, string>>;
  /** The user's own `Cookie` header for a web-app provider, copied by the user from their own signed-in browser. */
  cookies?: Partial<Record<NodeCookieId, string>>;
  /** Model per provider. Without an entry (or `'auto'` where a default exists) the provider's default is used. */
  models?: Partial<Record<NodeProviderId, string>>;
  /** Base URL of the custom OpenAI-compatible endpoint. */
  customUrl?: string;
  /** Base URL of a local Ollama server, for example `http://localhost:11434`. Setting it turns Ollama on. */
  ollamaUrl?: string;
  /** Cloudflare account id for Workers AI (with `keys.cloudflare`). */
  cloudflareAccountId?: string;
  /** Per-provider first-byte timeout in ms. */
  timeouts?: Partial<Record<NodeProviderId, number>>;
  /** Per-provider retries on timeout, network error or 5xx (0 to 5). */
  retries?: Partial<Record<NodeProviderId, number>>;
}

export interface NodeAiClientOptions extends NodeChainConfig {
  /** Add the English instruction to every request. Default true. */
  english?: boolean;
  /** Retries per tier when neither `retries[id]` nor the provider default is set. Default 1. */
  defaultRetries?: number;
  onProviderChange?: (provider: NodeProviderId) => void;
  onAnswer?: (provider: NodeProviderId) => void;
  /** Clock for the breaker and the stale-reply guard (tests). */
  now?: () => number;
  /** The transport: any fetch-like function (for example a `GM_xmlhttpRequest` adapter). Default: global `fetch`. */
  fetch?: typeof fetch;
  /** Where the client runs. It decides which providers can run (no Ollama in a Worker, no cookie providers in a page). Default `node`. */
  runtime?: RuntimeName;
}

export interface NodeAiClient {
  chat(req: ChatRequest): ChatStream<NodeProviderId>;
  /** Provider ids that can run now, in chain order. */
  readonly providers: NodeProviderId[];
  configure(patch: NodeChainConfig): void;
  resetCooldowns(provider?: NodeProviderId): void;
}

export interface NodeProviderStatus {
  id: NodeProviderId;
  label: string;
  group: NodeProviderInfo['group'];
  mayLog: boolean;
  active: boolean;
  /** Why the provider is not active. */
  reason?: string;
}

/** Known ids from `order` first, then every other id in its default place. */
export function normalizeNodeOrder(order: readonly unknown[] | undefined): NodeProviderId[] {
  const seen = new Set<NodeProviderId>();
  for (const id of order ?? []) if (isNodeProviderId(id)) seen.add(id);
  for (const id of NODE_DEFAULT_ORDER) seen.add(id);
  return [...seen];
}

const keyOf = (id: NodeProviderId, config: NodeChainConfig): string | undefined =>
  isNodeKeyId(id) ? config.keys?.[id]?.trim() || undefined : undefined;
const cookieOf = (id: NodeProviderId, config: NodeChainConfig): string | undefined =>
  isNodeCookieId(id) ? config.cookies?.[id]?.trim() || undefined : undefined;

/** Whether a provider is switched on (explicit setting, else its group default). */
export function isNodeEnabled(id: NodeProviderId, config: NodeChainConfig): boolean {
  const explicit = config.enabled?.[id];
  if (explicit !== undefined) return explicit;
  const info = nodeProviderInfo(id);
  switch (info.group) {
    case 'gateway':
    case 'keyless':
      return true;
    case 'cookie':
      return Boolean(cookieOf(id, config));
    case 'byok':
      return Boolean(keyOf(id, config));
    case 'local':
      return Boolean(config.ollamaUrl?.trim());
    default:
      return false;
  }
}

/** Why a provider cannot run with this config, or `undefined` when it can. */
export function nodeBlocker(
  id: NodeProviderId,
  config: NodeChainConfig,
  runtime: RuntimeName = 'node',
): string | undefined {
  const info = nodeProviderInfo(id);
  if (info.protocol === 'unsupported') return info.disabled ?? 'not supported';
  const blocked = runtimeBlocker(runtime, info);
  if (blocked) return blocked;
  if (!isNodeEnabled(id, config)) {
    if (info.disabled) return info.disabled;
    if (info.credential === 'key') return `needs keys['${id}']`;
    if (info.credential === 'cookie') return `needs cookies['${id}']`;
    if (info.credential === 'local') return 'needs ollamaUrl or enabled.ollama';
    return 'switched off';
  }
  if (info.credential === 'key' && !keyOf(id, config)) return `needs keys['${id}']`;
  if (info.credential === 'cookie' && !cookieOf(id, config)) return `needs cookies['${id}']`;
  if (id === 'custom' && !config.customUrl?.trim()) return 'needs customUrl';
  if (id === 'cloudflare' && !config.cloudflareAccountId?.trim()) return 'needs cloudflareAccountId';
  if (info.requiresModel && !config.models?.[id]?.trim()) return `needs models['${id}']`;
  return undefined;
}

/** Every provider with whether it would run now, for settings screens and `oz-ai --list`. */
export function nodeProviderStatus(config: NodeChainConfig = {}, runtime: RuntimeName = 'node'): NodeProviderStatus[] {
  return normalizeNodeOrder(config.order).map((id) => {
    const info = nodeProviderInfo(id);
    const reason = nodeBlocker(id, config, runtime);
    return {
      id,
      label: info.label,
      group: info.group,
      mayLog: info.mayLog,
      active: !reason,
      ...(reason && { reason }),
    };
  });
}

/** Whether a provider meets the privacy floor. */
export function allowsNodePrivacy(id: NodeProviderId, privacy: Privacy = 'any'): boolean {
  const info = nodeProviderInfo(id);
  if (privacy === 'local') return Boolean(info.local);
  if (privacy === 'no-log') return !info.mayLog;
  return true;
}

export function createNodeAiClient(opts: NodeAiClientOptions = {}): NodeAiClient {
  const f = opts.fetch ?? ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init));
  const now = opts.now ?? Date.now;
  const runtime = opts.runtime ?? 'node';
  const breaker = new Breaker({ now });
  const seenIds = new SeenIds(64);
  const defaultRetries = clampRetries(opts.defaultRetries, DEFAULT_RETRIES);
  let config: NodeChainConfig = {
    order: opts.order,
    enabled: opts.enabled,
    keys: opts.keys,
    cookies: opts.cookies,
    models: opts.models,
    customUrl: opts.customUrl,
    ollamaUrl: opts.ollamaUrl,
    cloudflareAccountId: opts.cloudflareAccountId,
    timeouts: opts.timeouts,
    retries: opts.retries,
  };
  let hordeModels: Promise<string[]> | undefined;
  let ollamaModels: Promise<string[]> | undefined;

  const modelFor = (id: NodeProviderId): string | undefined => {
    const picked = config.models?.[id]?.trim();
    const def = nodeProviderInfo(id).defaultModel;
    if (!picked || (picked === 'auto' && def && def !== 'auto')) return def;
    return picked;
  };

  const chatUrl = (info: NodeProviderInfo): string => {
    if (info.id === 'custom') return customChatUrl(config.customUrl ?? '');
    let base = info.baseUrl ?? '';
    if (info.id === 'cloudflare') {
      base = base.replace('{account_id}', encodeURIComponent(config.cloudflareAccountId?.trim() ?? ''));
    }
    return `${base}/chat/completions`;
  };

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

  const openaiTier = (info: NodeProviderInfo): Tier<NodeProviderId> => ({
    name: info.id,
    async *run(req, signal) {
      let model = modelFor(info.id);
      if (info.id === 'ai-horde') {
        const ids = await loadHordeModels();
        const wanted = config.models?.['ai-horde']?.trim();
        model = wanted && wanted !== 'auto' && ids.includes(wanted) ? wanted : pickHordeModel(ids);
        if (!model) throw new Skip('AI Horde has no text model online');
      }
      const url = chatUrl(info);
      const key = keyOf(info.id, config) ?? info.anonKey;
      // g4f.space caches non-streamed `auto` by prompt, so `auto` always streams.
      const initialStream = model === 'auto' ? true : info.nonStream ? false : (req.stream ?? true);
      const call = (u: string, m: string | undefined, stream: boolean) =>
        post(f, u, req, signal, {
          model: m,
          key,
          stream,
          ...(info.staleGuard && { onMeta: freshnessCheck(seenIds, now()) }),
        });
      try {
        yield* call(url, model, initialStream);
      } catch (err) {
        if (err instanceof StaleReplyError) {
          // Retry once: flip non-stream to stream, or switch a gpt4free tier to the explicit model on /v1.
          if (!initialStream) {
            yield* call(url, model, true);
            return;
          }
          if (info.account === 'gpt4free') {
            yield* call(`${G4F_URL}/chat/completions`, G4F_EXPLICIT_MODEL, true);
            return;
          }
          throw err;
        }
        // Pollinations answers its 1-reply-per-45-s limit with 402: a 45 s cooldown, not a lost day.
        if (
          info.id === 'pollinations' &&
          err instanceof ProviderError &&
          err.status === 402 &&
          /FREE_LIMIT|seconds/i.test(err.body)
        ) {
          throw new ProviderError(429, err.message, '45', err.body);
        }
        throw err;
      }
    },
  });

  const tierFor = (id: NodeProviderId): Tier<NodeProviderId> => {
    const info = nodeProviderInfo(id);
    switch (info.protocol) {
      case 'openai':
        return openaiTier(info);
      case 'anthropic':
        return {
          name: id,
          async *run(req, signal) {
            const key = keyOf(id, config);
            if (!key) throw new Skip('no key set');
            if (req.tools?.length) throw new Skip('the Anthropic tier has no tools');
            const res = await f(ANTHROPIC_URL, {
              method: 'POST',
              headers: {
                'content-type': 'application/json',
                'x-api-key': key,
                'anthropic-version': ANTHROPIC_VERSION,
                // Documented opt-in for calls that carry a browser or extension origin, with the user's own key.
                ...(sendsBrowserOrigin(runtime) && { 'anthropic-dangerous-direct-browser-access': 'true' }),
              },
              body: JSON.stringify(toAnthropicBody(req, modelFor(id) ?? 'claude-opus-5-5')),
              signal,
            });
            if (!res.ok) {
              const text = await res.text().catch(() => '');
              throw new ProviderError(
                res.status,
                `HTTP ${res.status}`,
                res.headers.get('retry-after'),
                text.slice(0, 500),
              );
            }
            yield* readAnthropic(res);
          },
        };
      case 'gemini-web':
        return {
          name: id,
          run(req, signal) {
            const cookie = cookieOf(id, config);
            if (!cookie) throw new Skip('no cookie set');
            if (req.tools?.length) throw new Skip('Gemini web has no tools');
            const model = modelFor(id) ?? 'gemini-3.6-flash';
            return geminiWebChat(f, { cookie, model, messages: req.messages, signal, nowMs: now() });
          },
        };
      case 'huggingchat':
        return {
          name: id,
          run(req, signal) {
            const cookie = cookieOf(id, config);
            if (!cookie) throw new Skip('no cookie set');
            if (req.tools?.length) throw new Skip('HuggingChat has no tools');
            return huggingChat(f, { cookie, model: modelFor(id) ?? 'omni', messages: req.messages, signal });
          },
        };
      case 'ollama':
        return {
          name: id,
          async *run(req, signal) {
            const base = ollamaBaseUrl(config.ollamaUrl);
            let model = config.models?.ollama?.trim();
            if (!model || model === 'auto') model = (await loadOllamaModels())[0];
            if (!model) throw new Skip('Ollama has no model installed');
            yield* post(f, `${base}/v1/chat/completions`, req, signal, { model });
          },
        };
      default:
        return {
          name: id,
          run() {
            throw new Skip(info.disabled ?? 'not supported');
          },
        };
    }
  };

  const active = () => normalizeNodeOrder(config.order).filter((id) => !nodeBlocker(id, config, runtime));

  const timeoutFor = (id: NodeProviderId): number => {
    const custom = config.timeouts?.[id];
    if (typeof custom === 'number' && Number.isFinite(custom) && custom > 0) return custom;
    return nodeProviderInfo(id).timeoutMs;
  };
  const retriesFor = (id: NodeProviderId): number =>
    clampRetries(config.retries?.[id], nodeProviderInfo(id).retries ?? defaultRetries);
  const groupOf = (id: NodeProviderId): NodeProviderId[] => {
    const account = nodeProviderInfo(id).account;
    return account ? NODE_PROVIDERS.filter((p) => p.account === account).map((p) => p.id) : [id];
  };

  return {
    get providers() {
      return active();
    },
    configure(patch) {
      for (const id of NODE_KEY_IDS) {
        if (patch.keys && (patch.keys[id] ?? '') !== (config.keys?.[id] ?? '')) breaker.clear(id);
      }
      for (const id of NODE_COOKIE_IDS) {
        if (patch.cookies && (patch.cookies[id] ?? '') !== (config.cookies?.[id] ?? '')) breaker.clear(id);
      }
      if (patch.ollamaUrl !== undefined && patch.ollamaUrl !== config.ollamaUrl) ollamaModels = undefined;
      config = { ...config, ...patch };
    },
    resetCooldowns: (provider) => breaker.clear(provider),
    chat(req) {
      const english = req.english ?? opts.english ?? true;
      const full: ChatRequest = english ? { ...req, messages: withEnglish(req.messages) } : req;
      const ids = active().filter((id) => allowsNodePrivacy(id, req.privacy));
      return new ChatStream<NodeProviderId>(
        failover(ids.map(tierFor), full, breaker, {
          timeoutFor,
          retriesFor,
          now,
          groupOf,
          onChange: opts.onProviderChange,
          onAnswer: opts.onAnswer,
        }),
      );
    },
  };
}
