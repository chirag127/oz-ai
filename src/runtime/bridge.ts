/**
 * The oriz.in settings bridge: copies the oriz.in settings record into a runtime's own store (userscript GM
 * storage or `chrome.storage.local`). Keys move only when the record says the user opted in to sharing them.
 */

import type { NodeKeyId } from '../node/providers.js';
import { type SettingsStore, type SharedSettings, type WatchOrizOptions, watchOrizSettings } from './store.js';

/**
 * Merges the oriz.in record into the runtime's local copy.
 * - Order, switches, models, URLs, timeouts, retries, privacy and English always come from oriz.in.
 * - With `shareKeys: true` the oriz.in keys are copied over the local ones, and their ids are remembered.
 * - Without it no key is copied, and keys that an earlier sync copied are removed again. Keys the user typed into
 *   the runtime itself, and pasted cookies, are kept.
 */
export function mergeOrizSettings(local: SharedSettings | undefined, remote: SharedSettings): SharedSettings {
  const keys: SharedSettings['keys'] = { ...local?.keys };
  const copied = new Set<string>(local?.orizKeyIds ?? []);
  if (remote.shareKeys) {
    for (const [id, key] of Object.entries(remote.keys) as Array<[NodeKeyId, string]>) {
      keys[id] = key;
      copied.add(id);
    }
  } else {
    for (const id of copied) delete keys[id as NodeKeyId];
    copied.clear();
  }
  return {
    ...remote,
    keys,
    ...(local?.cookies && { cookies: local.cookies }),
    ...(copied.size > 0 ? { orizKeyIds: [...copied].sort() } : {}),
  };
}

export interface OrizBridgeOptions extends WatchOrizOptions {
  /** Where the copy goes: `gmStore()` in a userscript, `chromeStore()` in an extension content script. */
  store: SettingsStore;
  /** Called after each copy, with whether keys were part of it. */
  onSynced?: (settings: SharedSettings, info: { keysCopied: number }) => void;
}

/** Starts copying the oriz.in record now and on every change. Returns a stop function. Does nothing off oriz.in. */
export function startOrizBridge(opts: OrizBridgeOptions): () => void {
  let queue = Promise.resolve();
  return watchOrizSettings((remote) => {
    queue = queue
      .then(async () => {
        const local = await opts.store.load();
        if (
          local &&
          remote.updatedAt > 0 &&
          local.updatedAt > remote.updatedAt &&
          local.shareKeys === remote.shareKeys
        ) {
          return;
        }
        const merged = mergeOrizSettings(local, remote);
        await opts.store.save(merged);
        opts.onSynced?.(merged, { keysCopied: remote.shareKeys ? Object.keys(remote.keys).length : 0 });
      })
      .catch(() => undefined);
  }, opts);
}
