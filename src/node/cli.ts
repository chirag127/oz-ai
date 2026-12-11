/**
 * The `oz-ai` command. Keys and cookies come from environment variables only (never from files):
 * `OZ_AI_KEY_<ID>` (for example `OZ_AI_KEY_GROQ`), `OZ_AI_COOKIE_GEMINI_WEB`, `OZ_AI_COOKIE_HUGGINGCHAT`,
 * `OZ_AI_CUSTOM_URL`, `OZ_AI_OLLAMA_URL` and `OZ_AI_CLOUDFLARE_ACCOUNT_ID`.
 */

import { parseArgs } from 'node:util';
import type { Privacy } from '../chain.js';
import { OzAiError } from '../core.js';
import { createNodeAiClient, type NodeChainConfig, nodeBlocker, nodeProviderStatus } from './client.js';
import { isNodeProviderId, NODE_COOKIE_IDS, NODE_KEY_IDS, NODE_PROVIDERS, type NodeProviderId } from './providers.js';

export interface CliIo {
  out(text: string): void;
  err(text: string): void;
  env: Record<string, string | undefined>;
  /** Reads the prompt from standard input when none is given as an argument. */
  stdin?: () => Promise<string>;
  fetch?: typeof fetch;
}

export const CLI_USAGE = `Usage: oz-ai [options] "prompt"

Options:
  --provider <id>   Use only this provider
  --model <id>      Model for --provider
  --privacy <level> any (default), no-log or local
  --list            List every provider and whether it can run
  --no-english      Do not add the answer-in-English instruction
  -h, --help        Show this help

Credentials come from environment variables only, for example OZ_AI_KEY_GROQ,
OZ_AI_COOKIE_GEMINI_WEB, OZ_AI_CUSTOM_URL, OZ_AI_OLLAMA_URL. See https://oriz.in/settings/
`;

const envName = (prefix: string, id: string) => `${prefix}${id.toUpperCase().replace(/-/g, '_')}`;

/** Builds a chain config from `OZ_AI_*` environment variables. */
export function configFromEnv(env: Record<string, string | undefined>): NodeChainConfig {
  const keys: NodeChainConfig['keys'] = {};
  for (const id of NODE_KEY_IDS) {
    const value = env[envName('OZ_AI_KEY_', id)]?.trim();
    if (value) keys[id] = value;
  }
  const cookies: NodeChainConfig['cookies'] = {};
  for (const id of NODE_COOKIE_IDS) {
    const value = env[envName('OZ_AI_COOKIE_', id)]?.trim();
    if (value) cookies[id] = value;
  }
  const pick = (name: string) => env[name]?.trim() || undefined;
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

export async function runCli(argv: string[], io: CliIo): Promise<number> {
  let parsed: ReturnType<typeof parse>;
  try {
    parsed = parse(argv);
  } catch (err) {
    io.err(`${err instanceof Error ? err.message : String(err)}\n\n${CLI_USAGE}`);
    return 2;
  }
  const { values, positionals } = parsed;
  if (values.help) {
    io.out(CLI_USAGE);
    return 0;
  }
  const config = configFromEnv(io.env);

  if (values.list) {
    for (const s of nodeProviderStatus(config)) {
      const row = `${s.id.padEnd(22)} ${s.group.padEnd(9)} ${(s.active ? 'on' : 'off').padEnd(4)} mayLog=${String(s.mayLog).padEnd(5)} ${s.reason ?? ''}`;
      io.out(`${row.trimEnd()}\n`);
    }
    return 0;
  }

  const privacy = values.privacy ?? 'any';
  if (privacy !== 'any' && privacy !== 'no-log' && privacy !== 'local') {
    io.err(`Unknown privacy level: ${privacy}\n`);
    return 2;
  }
  if (values.provider !== undefined) {
    if (!isNodeProviderId(values.provider)) {
      io.err(`Unknown provider: ${values.provider}. Run oz-ai --list.\n`);
      return 2;
    }
    const provider: NodeProviderId = values.provider;
    config.enabled = Object.fromEntries(NODE_PROVIDERS.map((p) => [p.id, p.id === provider]));
    if (values.model) config.models = { [provider]: values.model };
    const blocker = nodeBlocker(provider, config);
    if (blocker) {
      io.err(`${provider} cannot run: ${blocker}\n`);
      return 2;
    }
  } else if (values.model) {
    io.err('--model needs --provider\n');
    return 2;
  }

  let prompt = positionals.join(' ').trim();
  if (!prompt && io.stdin) prompt = (await io.stdin()).trim();
  if (!prompt) {
    io.err(CLI_USAGE);
    return 2;
  }

  const client = createNodeAiClient({ ...config, english: !values['no-english'], fetch: io.fetch });
  const stream = client.chat({ messages: [{ role: 'user', content: prompt }], privacy: privacy as Privacy });
  try {
    for await (const delta of stream) io.out(delta.content);
    io.out('\n');
    io.err(`(answered by ${stream.provider ?? 'unknown'})\n`);
    return 0;
  } catch (err) {
    if (err instanceof OzAiError) {
      io.err(`\n${err.message}\n`);
      for (const a of err.attempts) io.err(`  ${a.provider}${a.status ? ` HTTP ${a.status}` : ''}: ${a.reason}\n`);
    } else {
      io.err(`\n${err instanceof Error ? err.message : String(err)}\n`);
    }
    return 1;
  }
}

function parse(argv: string[]) {
  return parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      provider: { type: 'string' },
      model: { type: 'string' },
      privacy: { type: 'string' },
      list: { type: 'boolean' },
      'no-english': { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  });
}
