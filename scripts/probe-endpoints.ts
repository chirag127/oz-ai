// Monthly probe of the keyless and BYOK endpoints, sent with `Origin: https://oriz.in` the way a browser would.
// Run: node scripts/probe-endpoints.ts [--baseline scripts/endpoints-baseline.json] [--write] [--report out.md]
// It uses dummy keys only, so it never needs a secret. No dependencies: Node 22.14+ runs it as is.

import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const ORIGIN = 'https://oriz.in';

export interface Endpoint {
  id: string;
  kind: 'keyless' | 'byok';
  url: string;
  method: 'GET' | 'POST';
  /** Request headers the browser would send (and preflight). */
  headers: Record<string, string>;
  body?: unknown;
}

const chat = (model?: string) => ({
  ...(model && { model }),
  messages: [{ role: 'user', content: 'Say OK' }],
  stream: false,
  max_tokens: 8,
});
const bearer = { authorization: 'Bearer dummy-key-for-cors-probe', 'content-type': 'application/json' };

export const ENDPOINTS: Endpoint[] = [
  {
    id: 'pollinations',
    kind: 'keyless',
    url: 'https://text.pollinations.ai/openai',
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: chat('openai'),
  },
  {
    id: 'g4f',
    kind: 'keyless',
    url: 'https://g4f.space/v1/chat/completions',
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: chat('openai/gpt-oss-120b'),
  },
  {
    id: 'g4f-nvidia',
    kind: 'keyless',
    url: 'https://g4f.space/api/nvidia/chat/completions',
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: { ...chat('auto'), stream: true },
  },
  {
    id: 'g4f-groq',
    kind: 'keyless',
    url: 'https://g4f.space/api/groq/chat/completions',
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: chat('openai/gpt-oss-120b'),
  },
  {
    id: 'g4f-community',
    kind: 'keyless',
    url: 'https://g4f.space/api/community/chat/completions',
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: { ...chat('auto'), stream: true },
  },
  {
    id: 'grexlabs',
    kind: 'keyless',
    url: 'https://api.grexlabs.in/v1/chat/completions',
    method: 'POST',
    headers: { authorization: 'Bearer anonymous', 'content-type': 'application/json' },
    body: chat('auto:free'),
  },
  {
    id: 'ai-horde',
    kind: 'keyless',
    url: 'https://oai.aihorde.net/v1/models',
    method: 'GET',
    headers: { authorization: 'Bearer 0000000000' },
  },
  {
    id: 'llm7',
    kind: 'keyless',
    url: 'https://api.llm7.io/v1/chat/completions',
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: chat('gpt-oss:20b'),
  },
  { id: 'puter', kind: 'keyless', url: 'https://js.puter.com/v2/', method: 'GET', headers: {} },
  {
    id: 'gemini',
    kind: 'byok',
    url: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
    method: 'POST',
    headers: bearer,
    body: chat('gemini-3.5-flash-lite'),
  },
  {
    id: 'openrouter',
    kind: 'byok',
    url: 'https://openrouter.ai/api/v1/chat/completions',
    method: 'POST',
    headers: bearer,
    body: chat('google/gemma-4-31b-it:free'),
  },
  {
    id: 'groq',
    kind: 'byok',
    url: 'https://api.groq.com/openai/v1/chat/completions',
    method: 'POST',
    headers: bearer,
    body: chat('openai/gpt-oss-120b'),
  },
  {
    id: 'cohere',
    kind: 'byok',
    url: 'https://api.cohere.ai/compatibility/v1/chat/completions',
    method: 'POST',
    headers: bearer,
    body: chat('command-a-03-2025'),
  },
  {
    id: 'anthropic',
    kind: 'byok',
    url: 'https://api.anthropic.com/v1/messages',
    method: 'POST',
    headers: {
      'x-api-key': 'dummy-key-for-cors-probe',
      'anthropic-version': '2026-10-21',
      'anthropic-dangerous-direct-browser-access': 'true',
      'content-type': 'application/json',
    },
    body: { model: 'claude-haiku-5-5', max_tokens: 8, messages: [{ role: 'user', content: 'Say OK' }] },
  },
];

export type Health = 'up' | 'gone' | 'down';

export interface ProbeResult {
  id: string;
  /** The preflight allowed this origin (or `*`). GET without custom headers needs no preflight: true. */
  preflightCors: boolean;
  /** The real response carried Access-Control-Allow-Origin, so the browser can read it (also error bodies). */
  responseCors: boolean;
  status: number;
  health: Health;
}

const allows = (h: Headers) => {
  const acao = h.get('access-control-allow-origin');
  return acao === '*' || acao === ORIGIN;
};

/** 2xx, 4xx (a rejected dummy key, a rate limit) mean the endpoint is there. 404/410 mean it moved. */
export function healthOf(status: number): Health {
  if (status === 404 || status === 410) return 'gone';
  if (status >= 200 && status < 500) return 'up';
  return 'down';
}

const needsPreflight = (e: Endpoint) =>
  e.method !== 'GET' || Object.keys(e.headers).some((k) => k !== 'content-type' || e.headers[k] !== 'text/plain');

export async function probe(e: Endpoint, f: typeof fetch = fetch, timeoutMs = 30_000): Promise<ProbeResult> {
  let preflightCors = true;
  try {
    if (needsPreflight(e)) {
      const pre = await f(e.url, {
        method: 'OPTIONS',
        headers: {
          origin: ORIGIN,
          'access-control-request-method': e.method,
          'access-control-request-headers': Object.keys(e.headers).join(','),
        },
        signal: AbortSignal.timeout(timeoutMs),
      });
      preflightCors = allows(pre.headers);
    }
    const res = await f(e.url, {
      method: e.method,
      headers: { origin: ORIGIN, ...e.headers },
      ...(e.body !== undefined && { body: JSON.stringify(e.body) }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    await res.body?.cancel().catch(() => undefined);
    return {
      id: e.id,
      preflightCors,
      responseCors: allows(res.headers),
      status: res.status,
      health: healthOf(res.status),
    };
  } catch {
    return { id: e.id, preflightCors: false, responseCors: false, status: 0, health: 'down' };
  }
}

/** Fields that should stay the same month to month. The exact status is left out: rate limits change it. */
export type Stable = Pick<ProbeResult, 'id' | 'preflightCors' | 'responseCors' | 'health'>;

export const stable = ({ id, preflightCors, responseCors, health }: ProbeResult | Stable): Stable => ({
  id,
  preflightCors,
  responseCors,
  health,
});

/** Lines that describe each change from the baseline. Empty when nothing changed. */
export function diff(baseline: Stable[], now: Stable[]): string[] {
  const before = new Map(baseline.map((b) => [b.id, b]));
  const lines: string[] = [];
  for (const n of now) {
    const b = before.get(n.id);
    if (!b) {
      lines.push(`- ${n.id}: new endpoint (${JSON.stringify(n)})`);
      continue;
    }
    for (const k of ['preflightCors', 'responseCors', 'health'] as const) {
      if (b[k] !== n[k]) lines.push(`- ${n.id}: ${k} was ${String(b[k])}, now ${String(n[k])}`);
    }
  }
  return lines;
}

export function report(changes: string[], results: ProbeResult[]): string {
  const rows = results.map((r) => `| ${r.id} | ${r.preflightCors} | ${r.responseCors} | ${r.status} | ${r.health} |`);
  return [
    `The monthly probe from \`Origin: ${ORIGIN}\` found ${changes.length} change(s) from the baseline.`,
    '',
    ...changes,
    '',
    '| Provider | Preflight CORS | Response CORS | Status | Health |',
    '| --- | --- | --- | --- | --- |',
    ...rows,
    '',
    'Check the provider docs, update `src/providers.ts` if needed, then refresh the baseline with',
    '`node scripts/probe-endpoints.ts --baseline scripts/endpoints-baseline.json --write`.',
  ].join('\n');
}

async function main(argv: string[]): Promise<number> {
  const arg = (name: string) => {
    const i = argv.indexOf(name);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const results: ProbeResult[] = [];
  for (const e of ENDPOINTS) results.push(await probe(e));
  for (const r of results)
    console.log(`${r.id}\tpreflight=${r.preflightCors}\tresponse=${r.responseCors}\t${r.status}`);
  const baselinePath = arg('--baseline');
  if (!baselinePath) return 0;
  const now = results.map(stable);
  if (argv.includes('--write')) {
    writeFileSync(baselinePath, `${JSON.stringify(now, null, 2)}\n`);
    console.log(`baseline written: ${baselinePath}`);
    return 0;
  }
  const changes = diff(JSON.parse(readFileSync(baselinePath, 'utf8')) as Stable[], now);
  const out = arg('--report');
  if (changes.length && out) writeFileSync(out, report(changes, results));
  console.log(changes.length ? `CHANGED:\n${changes.join('\n')}` : 'no change from the baseline');
  return changes.length ? 2 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2));
}
