/**
 * Chrome extension (MV3) helpers: a settings store on `chrome.storage.local` and a small port protocol so content
 * scripts and popups can stream answers from the service worker, where the provider hosts are in `host_permissions`.
 */

import { ChatStream } from '../chain.js';
import { type Attempt, OzAiError } from '../core.js';
import type { NodeProviderId } from '../node/providers.js';
import type { RuntimeAiClient, RuntimeChatRequest } from '../runtime/client.js';
import { ORIZ_SETTINGS_KEY, parseSharedSettings, type SettingsStore, type SharedSettings } from '../runtime/store.js';

export interface StorageAreaLike {
  get(keys: string): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
}
export interface StorageChangeEventLike {
  addListener(cb: (changes: Record<string, { newValue?: unknown }>, area: string) => void): void;
  removeListener(cb: (changes: Record<string, { newValue?: unknown }>, area: string) => void): void;
}
export interface PortLike {
  name: string;
  postMessage(message: unknown): void;
  disconnect(): void;
  onMessage: { addListener(cb: (message: unknown) => void): void };
  onDisconnect: { addListener(cb: () => void): void };
}
/** The part of the `chrome` API oz-ai uses. */
export interface ChromeLike {
  storage?: { local: StorageAreaLike; onChanged?: StorageChangeEventLike };
  runtime?: {
    connect(info: { name: string }): PortLike;
    onConnect: { addListener(cb: (port: PortLike) => void): void; removeListener?(cb: (port: PortLike) => void): void };
  };
}

/** The port name used by `serveAiMessages` and `extensionChat`. */
export const AI_PORT_NAME = 'oz-ai';

function globalChrome(): ChromeLike | undefined {
  const g = globalThis as { chrome?: ChromeLike; browser?: ChromeLike };
  return g.chrome ?? g.browser;
}

function needChrome(given?: ChromeLike): ChromeLike {
  const c = given ?? globalChrome();
  if (!c) throw new Error('oz-ai/extension needs the chrome extension API (run it in an extension context).');
  return c;
}

/** A settings store on `chrome.storage.local` (needs the `storage` permission). */
export function chromeStore(opts: { chrome?: ChromeLike; key?: string } = {}): SettingsStore {
  const key = opts.key ?? ORIZ_SETTINGS_KEY;
  const storage = needChrome(opts.chrome).storage;
  if (!storage) throw new Error('oz-ai/extension needs the "storage" permission for its settings.');
  const parse = (raw: unknown): SharedSettings | undefined => {
    try {
      return parseSharedSettings(typeof raw === 'string' ? JSON.parse(raw) : raw, { trustStoredKeys: true });
    } catch {
      return undefined;
    }
  };
  return {
    async load() {
      return parse((await storage.local.get(key))[key]);
    },
    async save(settings) {
      await storage.local.set({ [key]: settings });
    },
    subscribe(listener) {
      if (!storage.onChanged) return () => undefined;
      const cb = (changes: Record<string, { newValue?: unknown }>, area: string) => {
        if (area !== 'local' || !(key in changes)) return;
        const parsed = parse(changes[key]?.newValue);
        if (parsed) listener(parsed);
      };
      storage.onChanged.addListener(cb);
      return () => storage.onChanged?.removeListener(cb);
    },
  };
}

type WireRequest = Omit<RuntimeChatRequest, 'signal'>;
type WireMessage =
  | { type: 'delta'; delta: { content: string; tool_calls?: unknown[] }; provider: NodeProviderId }
  | { type: 'done'; provider?: NodeProviderId }
  | { type: 'error'; message: string; attempts?: Attempt[]; partial?: boolean };

/**
 * Serves chat requests from content scripts and popups in the service worker. Each request uses its own port;
 * closing the port aborts the request. Returns a stop function.
 */
export function serveAiMessages(client: RuntimeAiClient, opts: { chrome?: ChromeLike } = {}): () => void {
  const runtime = needChrome(opts.chrome).runtime;
  if (!runtime) throw new Error('oz-ai/extension needs chrome.runtime.');
  const onConnect = (port: PortLike) => {
    if (port.name !== AI_PORT_NAME) return;
    const ctl = new AbortController();
    let closed = false;
    port.onDisconnect.addListener(() => {
      closed = true;
      ctl.abort();
    });
    const send = (m: WireMessage) => {
      if (!closed) port.postMessage(m);
    };
    port.onMessage.addListener((message) => {
      const req = (message as { request?: WireRequest } | null)?.request;
      if (!req || !Array.isArray(req.messages)) {
        send({ type: 'error', message: 'oz-ai: bad request' });
        return;
      }
      void (async () => {
        const stream = client.chat({ ...req, signal: ctl.signal });
        try {
          for await (const delta of stream) send({ type: 'delta', delta, provider: stream.provider as NodeProviderId });
          send({ type: 'done', provider: stream.provider });
        } catch (err) {
          send({
            type: 'error',
            message: err instanceof Error ? err.message : String(err),
            ...(err instanceof OzAiError && { attempts: err.attempts, partial: err.partial }),
          });
        }
      })();
    });
  };
  runtime.onConnect.addListener(onConnect);
  return () => runtime.onConnect.removeListener?.(onConnect);
}

/** Asks the service worker (`serveAiMessages`) for an answer from a content script or popup. Streams like `chat()`. */
export function extensionChat(req: RuntimeChatRequest, opts: { chrome?: ChromeLike } = {}): ChatStream<NodeProviderId> {
  const runtime = needChrome(opts.chrome).runtime;
  if (!runtime) throw new Error('oz-ai/extension needs chrome.runtime.');
  const { signal, ...wire } = req;
  async function* source(): AsyncGenerator<{ content: string; tool_calls?: unknown[]; provider: NodeProviderId }> {
    signal?.throwIfAborted();
    const port = (runtime as NonNullable<ChromeLike['runtime']>).connect({ name: AI_PORT_NAME });
    const queue: WireMessage[] = [];
    let wake: (() => void) | undefined;
    let gone = false;
    const push = (m: WireMessage) => {
      queue.push(m);
      wake?.();
    };
    port.onMessage.addListener((m) => push(m as WireMessage));
    port.onDisconnect.addListener(() => {
      gone = true;
      wake?.();
    });
    const onAbort = () => port.disconnect();
    signal?.addEventListener('abort', onAbort, { once: true });
    port.postMessage({ request: wire });
    try {
      for (;;) {
        const m = queue.shift();
        if (!m) {
          if (signal?.aborted) throw signal.reason;
          if (gone) throw new OzAiError('The extension service worker closed the connection');
          await new Promise<void>((resolve) => {
            wake = resolve;
          });
          wake = undefined;
          continue;
        }
        if (m.type === 'delta') yield { ...m.delta, provider: m.provider };
        else if (m.type === 'done') return;
        else throw new OzAiError(m.message, { attempts: m.attempts ?? [], partial: m.partial ?? false });
      }
    } finally {
      signal?.removeEventListener('abort', onAbort);
      if (!gone) port.disconnect();
    }
  }
  return new ChatStream<NodeProviderId>(source());
}
