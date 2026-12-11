/**
 * `@chirag127/oz-ai/extension`: the Node-catalog chain for MV3 service workers (plain `fetch`, provider hosts in
 * `host_permissions`), settings on `chrome.storage.local`, a port helper for content scripts and popups, and the
 * oriz.in settings bridge for a content script on `https://oriz.in/settings/*`.
 */

import { startOrizBridge } from '../runtime/bridge.js';
import { createRuntimeClient, type RuntimeAiClient, type RuntimeClientOptions } from '../runtime/client.js';
import type { SettingsStore } from '../runtime/store.js';
import { type ChromeLike, chromeStore } from './chrome.js';

export * from '../runtime/shared.js';
export {
  AI_PORT_NAME,
  type ChromeLike,
  chromeStore,
  extensionChat,
  type PortLike,
  type StorageAreaLike,
  serveAiMessages,
} from './chrome.js';

export interface ExtensionClientOptions extends Omit<RuntimeClientOptions, 'runtime' | 'store'> {
  chrome?: ChromeLike;
  /** Settings store. Default: `chrome.storage.local`. `null`: no saved settings. */
  store?: SettingsStore | null;
}

/** Creates the chain in a service worker, popup or options page. */
export function createExtensionClient(opts: ExtensionClientOptions = {}): RuntimeAiClient {
  const { chrome, store, ...rest } = opts;
  return createRuntimeClient({
    ...rest,
    runtime: 'extension',
    ...(store !== null && { store: store ?? chromeStore({ chrome }) }),
  });
}

/** For a content script on `https://oriz.in/settings/*`: copies the oriz.in settings into `chrome.storage.local`. */
export function startOrizExtensionBridge(opts: { chrome?: ChromeLike } = {}): () => void {
  return startOrizBridge({ store: chromeStore(opts) });
}
