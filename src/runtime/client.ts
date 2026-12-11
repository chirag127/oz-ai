/**
 * The shared runtime client: the Node chain (same failover, stale guard, privacy levels, timeouts and retries)
 * with a pluggable transport (`fetch`) and a pluggable settings store. Every runtime entry builds on it.
 */

import type { ChatRequest, Privacy } from '../chain.js';
import { ChatStream } from '../chain.js';
import {
  createNodeAiClient,
  type NodeAiClient,
  type NodeAiClientOptions,
  type NodeChainConfig,
  type NodeProviderStatus,
  nodeProviderStatus,
} from '../node/client.js';
import type { NodeProviderId } from '../node/providers.js';
import type { RuntimeName } from './profiles.js';
import { type SettingsStore, type SharedSettings, settingsToNodeConfig } from './store.js';

const RANK: Record<Privacy, number> = { any: 0, 'no-log': 1, local: 2 };

/** The strictest of the given privacy levels (`local` beats `no-log` beats `any`). */
export function strictestPrivacy(...levels: Array<Privacy | undefined>): Privacy {
  let out: Privacy = 'any';
  for (const level of levels) if (level && RANK[level] > RANK[out]) out = level;
  return out;
}

export interface RuntimeChatRequest extends ChatRequest {
  /** App feature id (for example `summary`). The user's privacy choice for it in the shared settings applies, never looser than `privacy`. */
  feature?: string;
}

export interface RuntimeClientOptions extends NodeAiClientOptions {
  runtime: RuntimeName;
  /** The user's saved settings. They override the options given in code, keys are merged over `keys`. */
  store?: SettingsStore;
}

export interface RuntimeAiClient {
  chat(req: RuntimeChatRequest): ChatStream<NodeProviderId>;
  /** Provider ids that can run now, in chain order (after the store has loaded). */
  readonly providers: NodeProviderId[];
  /** Every provider and why it is off here. */
  status(): NodeProviderStatus[];
  configure(patch: NodeChainConfig): void;
  resetCooldowns(provider?: NodeProviderId): void;
  /** Resolves when the store has been read once. `chat()` waits for it on its own. */
  readonly ready: Promise<void>;
  /** Reads the store again. */
  reload(): Promise<void>;
  /** The settings last read from the store. */
  readonly settings: SharedSettings | undefined;
  /** Stops listening to store changes. */
  close(): void;
}

export function createRuntimeClient(opts: RuntimeClientOptions): RuntimeAiClient {
  const { store, runtime, ...rest } = opts;
  const base: NodeChainConfig = {
    order: rest.order,
    enabled: rest.enabled,
    keys: rest.keys,
    cookies: rest.cookies,
    models: rest.models,
    customUrl: rest.customUrl,
    ollamaUrl: rest.ollamaUrl,
    cloudflareAccountId: rest.cloudflareAccountId,
    timeouts: rest.timeouts,
    retries: rest.retries,
  };
  const inner: NodeAiClient = createNodeAiClient({ ...rest, runtime });
  let current: NodeChainConfig = { ...base };
  let settings: SharedSettings | undefined;

  const apply = (next: SharedSettings | undefined) => {
    settings = next;
    if (!next) return;
    const { english: _e, ...cfg } = settingsToNodeConfig(next);
    current = {
      ...base,
      ...cfg,
      order: cfg.order?.length ? cfg.order : base.order,
      keys: { ...base.keys, ...cfg.keys },
      cookies: { ...base.cookies, ...cfg.cookies },
      enabled: { ...base.enabled, ...cfg.enabled },
      models: { ...base.models, ...cfg.models },
      timeouts: { ...base.timeouts, ...cfg.timeouts },
      retries: { ...base.retries, ...cfg.retries },
      customUrl: cfg.customUrl || base.customUrl,
      ollamaUrl: cfg.ollamaUrl || base.ollamaUrl,
      cloudflareAccountId: cfg.cloudflareAccountId || base.cloudflareAccountId,
    };
    inner.configure(current);
  };

  const reload = async () => {
    apply(store ? await store.load() : undefined);
  };
  const ready = reload().catch(() => undefined);
  const unsubscribe = store?.subscribe?.((next) => apply(next)) ?? (() => undefined);

  return {
    get providers() {
      return inner.providers;
    },
    get settings() {
      return settings;
    },
    ready,
    reload,
    status: () => nodeProviderStatus(current, runtime),
    configure(patch) {
      // Code changes survive later store updates.
      Object.assign(base, patch);
      current = { ...current, ...patch };
      inner.configure(patch);
    },
    resetCooldowns: (provider) => inner.resetCooldowns(provider),
    close: unsubscribe,
    chat(req) {
      let stream: ChatStream<NodeProviderId> | undefined;
      const source = async function* () {
        await ready;
        const { feature, ...plain } = req;
        const privacy = strictestPrivacy(req.privacy, feature ? settings?.featurePrivacy[feature] : undefined);
        const english = req.english ?? settings?.english ?? rest.english ?? true;
        stream = inner.chat({ ...plain, privacy, english });
        for await (const delta of stream) yield { ...delta, provider: stream.provider as NodeProviderId };
      };
      return new ChatStream<NodeProviderId>(source());
    },
  };
}
