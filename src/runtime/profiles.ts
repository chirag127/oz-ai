/**
 * Runtime profiles: which Node-catalog providers can run in each runtime, and which hosts a runtime must be
 * allowed to reach (`@connect` lines for userscripts, `host_permissions` for extensions).
 */

import { NODE_PROVIDERS, type NodeProviderInfo } from '../node/providers.js';
import { ANTHROPIC_URL } from '../providers.js';

/** Where a client runs. Every runtime uses the same chain, stale guard, privacy levels, timeouts and retries. */
export type RuntimeName = 'node' | 'vscode' | 'worker' | 'userscript' | 'extension';

export const RUNTIMES: readonly RuntimeName[] = ['node', 'vscode', 'worker', 'userscript', 'extension'];

/** Why a provider cannot run in this runtime, or `undefined` when it can. */
export function runtimeBlocker(
  runtime: RuntimeName,
  info: Pick<NodeProviderInfo, 'credential' | 'local'>,
): string | undefined {
  if (runtime === 'worker' && info.local) return 'local providers do not run in a Worker, Deno Deploy or Bun server';
  if ((runtime === 'userscript' || runtime === 'extension') && info.credential === 'cookie') {
    return `cookie providers do not run in a ${runtime}: a pasted Cookie header cannot be sent there without the browser's own cookies`;
  }
  return undefined;
}

/** Runtimes whose requests carry a browser or extension origin. */
export const sendsBrowserOrigin = (runtime: RuntimeName): boolean =>
  runtime === 'userscript' || runtime === 'extension';

/**
 * Host names of every provider that can run in `runtime` (disabled providers and `custom` are left out).
 * Use them for the userscript `@connect` lines and the extension `host_permissions`.
 */
export function providerHosts(runtime: RuntimeName): string[] {
  const hosts = new Set<string>();
  for (const p of NODE_PROVIDERS) {
    if (p.group === 'disabled' || runtimeBlocker(runtime, p)) continue;
    const url = p.protocol === 'anthropic' ? ANTHROPIC_URL : p.baseUrl;
    if (url) hosts.add(new URL(url).hostname);
  }
  return [...hosts].sort();
}

/** Match patterns for an MV3 manifest `host_permissions` list. `http://localhost/*` covers Ollama on any port. */
export function hostPermissions(runtime: RuntimeName = 'extension'): string[] {
  return providerHosts(runtime).map((h) => (h === 'localhost' ? 'http://localhost/*' : `https://${h}/*`));
}
