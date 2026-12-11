/**
 * `@chirag127/oz-ai/userscript` and the `dist/oz-ai.userscript.js` IIFE (global `ozAi`) for `@require`.
 * The Node-catalog chain over `GM_xmlhttpRequest`, with settings in GM storage.
 */

import { startOrizBridge } from '../runtime/bridge.js';
import { createRuntimeClient, type RuntimeAiClient, type RuntimeClientOptions } from '../runtime/client.js';
import { providerHosts } from '../runtime/profiles.js';
import type { SettingsStore } from '../runtime/store.js';
import { type GmApi, type GmFetchOptions, gmFetch, gmStore, resolveGm } from './gm.js';

export * from '../runtime/shared.js';
export { type GmApi, type GmFetchOptions, type GmResponse, gmFetch, gmStore, parseGmHeaders, resolveGm } from './gm.js';

export interface UserscriptClientOptions extends Omit<RuntimeClientOptions, 'runtime' | 'store'> {
  /** GM functions. Without them oz-ai looks for `GM_*` globals, then `GM.*`. */
  gm?: GmApi;
  /** Settings store. Default: GM storage. `null`: no saved settings. */
  store?: SettingsStore | null;
  /** Stream answers with `responseType: 'stream'` (Tampermonkey). Default false. */
  stream?: GmFetchOptions['stream'];
}

/** Creates the chain for a userscript. Throws when `GM_xmlhttpRequest` is not granted. */
export function createUserscriptClient(opts: UserscriptClientOptions = {}): RuntimeAiClient {
  const { gm: given, store, stream, ...rest } = opts;
  const gm = resolveGm(given);
  let transport = rest.fetch;
  if (!transport) {
    if (!gm.xmlHttpRequest) {
      throw new Error(
        'oz-ai needs @grant GM_xmlhttpRequest (or GM.xmlHttpRequest) and one @connect line per provider.',
      );
    }
    transport = gmFetch(gm.xmlHttpRequest, { stream });
  }
  return createRuntimeClient({
    ...rest,
    runtime: 'userscript',
    fetch: transport,
    ...(store !== null && { store: store ?? gmStore(gm) }),
  });
}

/** The `@connect` lines for every provider that can run in a userscript. */
export function userscriptConnectLines(): string[] {
  return providerHosts('userscript').map((host) => `// @connect      ${host}`);
}

/**
 * For a userscript with `@match https://oriz.in/settings/*`: copies the oriz.in settings into GM storage now and on
 * every change. Keys are copied only when the user opted in on oriz.in.
 */
export function startOrizUserscriptBridge(gm?: GmApi): () => void {
  return startOrizBridge({ store: gmStore(resolveGm(gm)) });
}
