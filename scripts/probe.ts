// Live probe of the Node chain. It is not part of the tests: it calls real providers over the network.
// Run: npm run probe:live   (builds first, then: node scripts/probe.ts [--all] [--json])
// Keyless and gateway providers are always probed. BYOK and cookie providers run only when their
// OZ_AI_KEY_<ID> or OZ_AI_COOKIE_<ID> variable is set. --all also re-checks disabled OpenAI-compatible providers.
// Keys and cookies are never printed.

import { pathToFileURL } from 'node:url';

type NodeApi = typeof import('../src/node/index.js');

const api = (await import(new URL('../dist/node/index.js', import.meta.url).href)) as NodeApi;

export interface LiveResult {
  id: string;
  group: string;
  works: boolean;
  fresh: boolean;
  latencyMs: number;
  status?: number;
  note: string;
}

const nonce = () => `OZ${Math.random().toString(36).slice(2, 10).toUpperCase()}`;

async function probeOne(id: string, base: ReturnType<NodeApi['configFromEnv']>): Promise<LiveResult> {
  const info = api.nodeProviderInfo(id as Parameters<NodeApi['nodeProviderInfo']>[0]);
  const enabled = Object.fromEntries(api.NODE_PROVIDERS.map((p) => [p.id, p.id === info.id]));
  const client = api.createNodeAiClient({ ...base, enabled, english: false, defaultRetries: 0, retries: {} });
  const token = nonce();
  const started = Date.now();
  try {
    const stream = client.chat({
      messages: [{ role: 'user', content: `Reply with exactly this token and nothing else: ${token}` }],
    });
    const text = await stream.text;
    return {
      id: info.id,
      group: info.group,
      works: true,
      fresh: text.includes(token),
      latencyMs: Date.now() - started,
      note: text.replace(/\s+/g, ' ').slice(0, 40),
    };
  } catch (err) {
    const attempt = err instanceof api.OzAiError ? err.attempts.at(-1) : undefined;
    return {
      id: info.id,
      group: info.group,
      works: false,
      fresh: false,
      latencyMs: Date.now() - started,
      ...(attempt?.status !== undefined && { status: attempt.status }),
      note: (attempt?.reason ?? (err instanceof Error ? err.message : String(err))).slice(0, 60),
    };
  }
}

export function table(results: LiveResult[]): string {
  const head = ['id', 'group', 'works', 'fresh', 'latency ms', 'status', 'note'];
  const rows = results.map((r) => [
    r.id,
    r.group,
    String(r.works),
    String(r.fresh),
    String(r.latencyMs),
    r.status === undefined ? '' : String(r.status),
    r.note,
  ]);
  const widths = head.map((h, i) => Math.max(h.length, ...rows.map((row) => row[i]?.length ?? 0)));
  const line = (cells: string[]) => cells.map((c, i) => c.padEnd(widths[i] ?? 0)).join('  ');
  return [line(head), line(widths.map((w) => '-'.repeat(w))), ...rows.map(line)].join('\n');
}

async function main(argv: string[]): Promise<number> {
  const base = api.configFromEnv(process.env);
  const ids = api.NODE_PROVIDERS.filter((p) => {
    if (p.group === 'gateway' || p.group === 'keyless') return true;
    if (p.group === 'disabled') return argv.includes('--all') && p.protocol === 'openai';
    if (p.id === 'ollama') return Boolean(base.ollamaUrl);
    return !api.nodeBlocker(p.id, base);
  }).map((p) => p.id);
  // probeOne turns on only the probed provider, so --all can also re-check disabled ones.
  const results = await Promise.all(ids.map((id) => probeOne(id, base)));
  console.log(argv.includes('--json') ? JSON.stringify(results, null, 2) : table(results));
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2));
}
