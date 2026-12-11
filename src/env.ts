/**
 * Builds a chain config from `OZ_AI_*` variables. The library calls it only on an env object that the caller
 * passes (the CLI passes `process.env`, a Worker passes its `env` binding); it never reads the environment itself.
 */

import type { NodeChainConfig } from './node/client.js';
import { NODE_COOKIE_IDS, NODE_KEY_IDS } from './node/providers.js';

const envName = (prefix: string, id: string) => `${prefix}${id.toUpperCase().replace(/-/g, '_')}`;

/** Reads `OZ_AI_KEY_<ID>`, `OZ_AI_COOKIE_<ID>`, `OZ_AI_CUSTOM_URL`, `OZ_AI_OLLAMA_URL` and `OZ_AI_CLOUDFLARE_ACCOUNT_ID`. Non-string values are ignored. */
export function configFromEnv(env: Record<string, unknown>): NodeChainConfig {
  const pick = (name: string) => {
    const value = env[name];
    return typeof value === 'string' ? value.trim() || undefined : undefined;
  };
  const keys: NodeChainConfig['keys'] = {};
  for (const id of NODE_KEY_IDS) {
    const value = pick(envName('OZ_AI_KEY_', id));
    if (value) keys[id] = value;
  }
  const cookies: NodeChainConfig['cookies'] = {};
  for (const id of NODE_COOKIE_IDS) {
    const value = pick(envName('OZ_AI_COOKIE_', id));
    if (value) cookies[id] = value;
  }
  const customUrl = pick('OZ_AI_CUSTOM_URL');
  const ollamaUrl = pick('OZ_AI_OLLAMA_URL');
  const cloudflareAccountId = pick('OZ_AI_CLOUDFLARE_ACCOUNT_ID');
  return {
    keys,
    cookies,
    ...(customUrl && { customUrl }),
    ...(ollamaUrl && { ollamaUrl }),
    ...(cloudflareAccountId && { cloudflareAccountId }),
  };
}
