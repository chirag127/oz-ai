import { Breaker, TTFB_MS, tripFor, utcDay, withTtfb } from './core.js';

/** Gemini's free tier may not be offered here: EU 27, EEA (IS, LI, NO), UK (GB) and Switzerland. */
export const EEA_UK_CH: ReadonlySet<string> = new Set(
  'AT BE BG HR CY CZ DK EE FI FR DE GR HU IE IT LV LT LU MT NL PL PT RO SK SI ES SE IS LI NO GB UK CH'.split(' '),
);

export const GEMINI_URL = 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions';
export const GROQ_URL = 'https://api.groq.com/openai/v1/chat/completions';
export const OPENROUTER_URL = 'https://openrouter.ai/api/v1/chat/completions';

/** The Workers AI binding (`env.AI`). */
export interface AiBinding {
  run(model: string, input: Record<string, unknown>): Promise<unknown>;
}

export interface AiRouterEnv {
  GEMINI_API_KEY?: string;
  GROQ_API_KEY?: string;
  OPENROUTER_API_KEY?: string;
  AI?: AiBinding;
  /** Used for the Workers AI REST endpoint only when there is no `AI` binding. */
  CLOUDFLARE_ACCOUNT_ID?: string;
  CLOUDFLARE_API_TOKEN?: string;
  /** Comma-separated exact origins, or `*`. */
  ALLOWED_ORIGINS?: string;
  GEMINI_MODEL?: string;
  GROQ_MODEL?: string;
  OPENROUTER_MODEL?: string;
  WORKERS_AI_MODEL?: string;
  MAX_BODY_BYTES?: string;
  RATE_LIMIT_PER_MINUTE?: string;
  /** Optional D1 database with the `ai_usage` table (`worker-template/schema.sql`) for daily counters. */
  DB?: D1Like;
  /** Answers per provider per UTC day, for example `gemini=900,groq=900,openrouter=45,workers-ai=180`. */
  DAILY_LIMITS?: string;
}

/** The small part of the D1 binding the router uses. */
export interface D1Like {
  prepare(query: string): {
    bind(...values: unknown[]): {
      run(): Promise<unknown>;
      all<T>(): Promise<{ results: T[] }>;
    };
  };
}

type UsageRow = { provider: string; count: number; off: number };

const USAGE_READ = 'SELECT provider, count, off FROM ai_usage WHERE day = ?1';
const USAGE_COUNT =
  'INSERT INTO ai_usage (day, provider, count) VALUES (?1, ?2, 1) ON CONFLICT (day, provider) DO UPDATE SET count = count + 1';
const USAGE_OFF =
  'INSERT INTO ai_usage (day, provider, off) VALUES (?1, ?2, 1) ON CONFLICT (day, provider) DO UPDATE SET off = 1';

function parseLimits(value: string | undefined): Map<string, number> {
  const limits = new Map<string, number>();
  for (const part of (value ?? '').split(',')) {
    const [name, raw] = part.split('=').map((s) => s.trim());
    const n = Number(raw);
    if (name && Number.isFinite(n) && n >= 0) limits.set(name, n);
  }
  return limits;
}

/** Runs one D1 write. A failed write never fails the answer. */
async function usageWrite(db: D1Like | undefined, query: string, day: string, provider: string): Promise<void> {
  if (!db) return;
  try {
    await db.prepare(query).bind(day, provider).run();
  } catch {
    // D1 is best effort: the in-isolate breaker still applies.
  }
}

/** Request with Cloudflare's `cf` properties. */
export interface CfRequest extends Request {
  cf?: { country?: string };
}

type ChatBody = { messages: unknown[]; [key: string]: unknown };
interface Upstream {
  name: string;
  /** Skip for EEA, UK and CH visitors. */
  geo?: boolean;
  call(body: ChatBody, signal: AbortSignal): Promise<Response>;
}

/** In-isolate state: provider breaker and per-IP counters. Reset when the isolate restarts; D1 keeps day flags. */
export interface RouterState {
  breaker: Breaker;
  hits: Map<string, { start: number; count: number }>;
}
export const createRouterState = (): RouterState => ({ breaker: new Breaker(), hits: new Map() });
const isolateState = createRouterState();

function upstreams(env: AiRouterEnv, f: typeof fetch): Upstream[] {
  const openAi =
    (url: string, key: string, model: string) =>
    (body: ChatBody, signal: AbortSignal): Promise<Response> =>
      f(url, {
        method: 'POST',
        headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
        body: JSON.stringify({ ...body, model }),
        signal,
      });
  const list: Upstream[] = [];
  const cfModel = env.WORKERS_AI_MODEL ?? '@cf/meta/llama-3.3-70b-instruct-fp8-fast';
  if (env.GEMINI_API_KEY) {
    const call = openAi(GEMINI_URL, env.GEMINI_API_KEY, env.GEMINI_MODEL ?? 'gemini-3.5-flash-lite');
    list.push({ name: 'gemini', geo: true, call });
  }
  if (env.GROQ_API_KEY) {
    list.push({ name: 'groq', call: openAi(GROQ_URL, env.GROQ_API_KEY, env.GROQ_MODEL ?? 'openai/gpt-oss-120b') });
  }
  if (env.OPENROUTER_API_KEY) {
    const model = env.OPENROUTER_MODEL ?? 'google/gemma-4-31b-it:free';
    list.push({ name: 'openrouter', call: openAi(OPENROUTER_URL, env.OPENROUTER_API_KEY, model) });
  }
  const ai = env.AI;
  if (ai) {
    list.push({
      name: 'workers-ai',
      async call(body) {
        const { messages, stream, tools, max_tokens } = body;
        try {
          const out = await ai.run(cfModel, {
            messages,
            stream: stream === true,
            ...(tools ? { tools } : {}),
            max_tokens,
          });
          if (out instanceof ReadableStream)
            return new Response(out, { headers: { 'content-type': 'text/event-stream' } });
          return Response.json(out);
        } catch (err) {
          // Error 4006 means the free daily Neurons are used up.
          const quota = /4006|neuron|daily/i.test(err instanceof Error ? err.message : String(err));
          return new Response(null, { status: quota ? 402 : 502 });
        }
      },
    });
  } else if (env.CLOUDFLARE_ACCOUNT_ID && env.CLOUDFLARE_API_TOKEN) {
    const url = `https://api.cloudflare.com/client/v4/accounts/${env.CLOUDFLARE_ACCOUNT_ID}/ai/v1/chat/completions`;
    list.push({ name: 'workers-ai', call: openAi(url, env.CLOUDFLARE_API_TOKEN, cfModel) });
  }
  return list;
}

const reply = (status: number, message: string, headers: Record<string, string>) =>
  Response.json({ error: { message } }, { status, headers: { ...headers, 'cache-control': 'no-store' } });

/** Counts a hit; returns ms to wait when the IP is over its per-minute limit, else 0. */
function rateLimit(state: RouterState, ip: string, limit: number, now: number): number {
  if (state.hits.size > 10_000) state.hits.clear();
  const hit = state.hits.get(ip);
  if (!hit || now - hit.start >= 60_000) {
    state.hits.set(ip, { start: now, count: 1 });
    return 0;
  }
  hit.count += 1;
  return hit.count > limit ? hit.start + 60_000 - now : 0;
}

export interface AiRouterOptions {
  fetch?: typeof fetch;
  state?: RouterState;
}

/**
 * Returns a handler for `POST /ai/chat` (OpenAI body, `stream: true` supported).
 * The upstream body is passed through untouched, so a streamed answer costs almost no CPU.
 * It never logs prompts or keys.
 */
export function createAiRouter(
  env: AiRouterEnv,
  opts: AiRouterOptions = {},
): (request: CfRequest) => Promise<Response> {
  const f = opts.fetch ?? ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init));
  const state = opts.state ?? isolateState;
  const allowed = (env.ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);
  const maxBytes = Number(env.MAX_BODY_BYTES ?? 65_536);
  const perMinute = Number(env.RATE_LIMIT_PER_MINUTE ?? 20);
  const limits = parseLimits(env.DAILY_LIMITS);
  const list = upstreams(env, f);

  return async (request) => {
    const url = new URL(request.url);
    const origin = request.headers.get('origin');
    const cors: Record<string, string> = { vary: 'Origin' };
    if (origin) {
      if (!allowed.includes('*') && !allowed.includes(origin)) return reply(403, 'origin not allowed', cors);
      cors['access-control-allow-origin'] = origin;
      cors['access-control-expose-headers'] = 'x-oz-ai-provider, x-oz-ai-skipped, retry-after';
    }
    if (url.pathname !== '/ai/chat') return reply(404, 'not found', cors);
    if (request.method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: {
          ...cors,
          'access-control-allow-methods': 'POST, OPTIONS',
          'access-control-allow-headers': 'content-type',
          'access-control-max-age': '86400',
        },
      });
    }
    if (request.method !== 'POST') return reply(405, 'use POST', { ...cors, allow: 'POST, OPTIONS' });

    const wait = rateLimit(state, request.headers.get('cf-connecting-ip') ?? 'unknown', perMinute, Date.now());
    if (wait) return reply(429, 'too many requests', { ...cors, 'retry-after': String(Math.ceil(wait / 1000)) });
    if (Number(request.headers.get('content-length') ?? 0) > maxBytes) return reply(413, 'body too large', cors);
    const raw = await request.text();
    if (raw.length > maxBytes) return reply(413, 'body too large', cors);
    let body: unknown;
    try {
      body = JSON.parse(raw);
    } catch {
      return reply(400, 'body must be JSON', cors);
    }
    const messages = (body as { messages?: unknown } | null)?.messages;
    if (!Array.isArray(messages) || messages.length === 0 || messages.length > 200) {
      return reply(400, 'messages must be a non-empty array', cors);
    }

    const country = (request.cf?.country ?? request.headers.get('cf-ipcountry') ?? '').toUpperCase();
    // Provider names and status codes only (never bodies), so callers can see why a tier was skipped.
    const skipped: string[] = [];
    const day = utcDay(Date.now());
    const usage = new Map<string, UsageRow>();
    if (env.DB) {
      try {
        const { results } = await env.DB.prepare(USAGE_READ).bind(day).all<UsageRow>();
        for (const row of results) usage.set(row.provider, row);
      } catch {
        skipped.push('d1=error');
      }
    }
    for (const up of list) {
      if (up.geo && EEA_UK_CH.has(country)) {
        skipped.push(`${up.name}=geo`);
        continue;
      }
      const row = usage.get(up.name);
      if (row?.off) {
        skipped.push(`${up.name}=day-off`);
        continue;
      }
      const limit = limits.get(up.name);
      if (limit !== undefined && (row?.count ?? 0) >= limit) {
        skipped.push(`${up.name}=limit`);
        continue;
      }
      if (state.breaker.isOpen(up.name)) {
        skipped.push(`${up.name}=cooldown`);
        continue;
      }
      const ctl = new AbortController();
      let res: Response;
      try {
        res = await withTtfb(up.call(body as ChatBody, ctl.signal), ctl, TTFB_MS);
      } catch {
        skipped.push(`${up.name}=0`);
        continue;
      }
      if (!res.ok) {
        skipped.push(`${up.name}=${res.status}`);
        const trip = tripFor(res.status, res.headers.get('retry-after'), Date.now());
        state.breaker.trip(up.name, trip);
        void res.body?.cancel().catch(() => undefined);
        if (trip.kind === 'day') await usageWrite(env.DB, USAGE_OFF, day, up.name);
        continue;
      }
      await usageWrite(env.DB, USAGE_COUNT, day, up.name);
      return new Response(res.body, {
        status: res.status,
        headers: {
          ...cors,
          'content-type': res.headers.get('content-type') ?? 'application/json',
          'cache-control': 'no-store',
          'x-oz-ai-provider': up.name,
          ...(skipped.length && { 'x-oz-ai-skipped': skipped.join(', ') }),
        },
      });
    }
    return reply(503, 'all AI providers are busy, try again later', {
      ...cors,
      'retry-after': '60',
      ...(skipped.length && { 'x-oz-ai-skipped': skipped.join(', ') }),
    });
  };
}
