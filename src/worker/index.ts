/**
 * `@chirag127/oz-ai/worker`: the chain for Cloudflare Workers, Deno and Bun. Plain `fetch`, no `node:` imports, no
 * local providers (Ollama). Keys come from the config or from an `env` object that you pass (`OZ_AI_KEY_<ID>`).
 */

import { configFromEnv } from '../env.js';
import { createRuntimeClient, type RuntimeAiClient, type RuntimeClientOptions } from '../runtime/client.js';

export * from '../runtime/shared.js';

export interface WorkerClientOptions extends Omit<RuntimeClientOptions, 'runtime'> {
  /** A Worker `env` binding, `Deno.env.toObject()` or `Bun.env`. Read only for `OZ_AI_*` names. Config keys win. */
  env?: Record<string, unknown>;
}

export function createWorkerClient(opts: WorkerClientOptions = {}): RuntimeAiClient {
  const { env, ...rest } = opts;
  const fromEnv = env ? configFromEnv(env) : {};
  return createRuntimeClient({
    ...fromEnv,
    ...rest,
    keys: { ...fromEnv.keys, ...rest.keys },
    cookies: { ...fromEnv.cookies, ...rest.cookies },
    runtime: 'worker',
  });
}
