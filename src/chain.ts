/** Request, stream and failover code shared by the browser client (`.`) and the Node client (`./node`). */

import {
  type Attempt,
  type Breaker,
  type ChatDelta,
  type ChatMessage,
  type ContentPart,
  isRetryableError,
  isStaleCreated,
  OzAiError,
  ProviderError,
  type SeenIds,
  StaleReplyError,
  tripFor,
  withTtfb,
} from './core.js';
import type { ProviderId } from './providers.js';
import { type ChunkMeta, readDeltas } from './sse.js';

/**
 * Privacy floor for a request:
 * - `any`: every enabled tier may answer.
 * - `no-log`: skips tiers that may log prompts (gpt4free, GrexLabs, AI Horde). Use for personal-data features that still allow cloud BYOK or Pollinations.
 * - `local`: keeps the prompt on this device or computer (Chrome built-in AI, WebLLM, Ollama).
 */
export type Privacy = 'any' | 'no-log' | 'local';

export interface ChatRequest {
  messages: ChatMessage[];
  /** OpenAI `tools`. Tiers without tool support (Chrome, WebLLM, Anthropic) are skipped when tools are set. */
  tools?: unknown[];
  signal?: AbortSignal;
  /** Default true. Note: gpt4free `auto` always streams to avoid g4f.space's non-stream cache. */
  stream?: boolean;
  /** The privacy floor for this feature. Use `local` or `no-log` for personal data. Default `any`. */
  privacy?: Privacy;
  /** Overrides the client's `english` option for this request. */
  english?: boolean;
  /** Anthropic needs a limit. Default 4096. */
  maxTokens?: number;
}

/** One provider in a chain. */
export interface Tier<P extends string = string> {
  name: P;
  /** false = no first-byte limit unless the user set one (sign-in or model load can take minutes). */
  ttfb?: false;
  run(req: ChatRequest, signal: AbortSignal): AsyncIterable<ChatDelta>;
}

/** A tier that cannot run here. Recorded, but the breaker is not tripped and it is not retried. */
export class Skip extends Error {}

export const textOf = (c: string | ContentPart[] | null): string =>
  typeof c === 'string' ? c : (c ?? []).map((p) => p.text ?? '').join('');

export interface PostOptions {
  model?: string;
  /** Sent as `Authorization: Bearer <key>`. */
  key?: string;
  stream?: boolean;
  onMeta?: (meta: ChunkMeta) => void;
  /** Extra request headers (for example `x-api-key`). */
  headers?: Record<string, string>;
}

/** POSTs an OpenAI chat completion request and yields its deltas (SSE or JSON). Non-2xx becomes a `ProviderError`. */
export async function* post(
  f: typeof fetch,
  url: string,
  req: ChatRequest,
  signal: AbortSignal,
  extra: PostOptions = {},
): AsyncGenerator<ChatDelta> {
  const stream = extra.stream ?? req.stream ?? true;
  const body = {
    messages: req.messages,
    stream,
    ...(extra.model && { model: extra.model }),
    ...(req.tools && { tools: req.tools }),
  };
  const res = await f(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(extra.key && { authorization: `Bearer ${extra.key}` }),
      ...extra.headers,
    },
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new ProviderError(res.status, `HTTP ${res.status}`, res.headers.get('retry-after'), text.slice(0, 500));
  }
  yield* readDeltas(res, { onMeta: extra.onMeta });
}

/**
 * The stale-reply guard for public gateways: a reply whose `created` is more than 60 s older than `startedMs`,
 * or whose `id` was seen before, throws `StaleReplyError` before any text is delivered.
 */
export function freshnessCheck(seenIds: SeenIds, startedMs: number): (meta: ChunkMeta) => void {
  return (meta) => {
    if (isStaleCreated(meta.created, startedMs)) {
      throw new StaleReplyError('old-created', { responseId: meta.id, created: meta.created });
    }
    if (meta.id && seenIds.checkAndAdd(meta.id)) {
      throw new StaleReplyError('duplicate-id', { responseId: meta.id, created: meta.created });
    }
  };
}

export function clampRetries(value: number | undefined, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(5, Math.max(0, Math.floor(value)));
}

/** The read-once result of `chat()`: iterate it for deltas, or await `text` for the whole answer. */
export class ChatStream<P extends string = ProviderId> implements AsyncIterable<ChatDelta> {
  /** The provider that answered; set once the first delta arrives. */
  provider: P | undefined;
  readonly #source: AsyncGenerator<ChatDelta & { provider: P }>;
  readonly #text: Promise<string>;
  #settle!: (text: string, err?: unknown) => void;
  #started = false;

  constructor(source: AsyncGenerator<ChatDelta & { provider: P }>) {
    this.#source = source;
    this.#text = new Promise<string>((resolve, reject) => {
      this.#settle = (text, err) => (err === undefined ? resolve(text) : reject(err));
    });
    this.#text.catch(() => undefined);
  }

  /** The whole answer. Reading it without iterating drains the stream. */
  get text(): Promise<string> {
    if (!this.#started) void this.#drain();
    return this.#text;
  }

  async #drain(): Promise<void> {
    try {
      for await (const _ of this) {
        // Deltas are collected by the iterator.
      }
    } catch {
      // The error is already in `text`.
    }
  }

  async *[Symbol.asyncIterator](): AsyncGenerator<ChatDelta> {
    if (this.#started) throw new Error('A chat stream can be read only once');
    this.#started = true;
    let text = '';
    try {
      for await (const { provider, ...delta } of this.#source) {
        this.provider = provider;
        text += delta.content;
        yield delta;
      }
    } catch (err) {
      this.#settle(text, err);
      throw err;
    } finally {
      this.#settle(text);
    }
  }
}

export interface FailoverControl<P extends string> {
  timeoutFor(provider: P, tier: Tier<P>): number;
  retriesFor(provider: P): number;
  now: () => number;
  /** Providers that share account state with `provider` (a 402 trips all of them). Default: only itself. */
  groupOf?: (provider: P) => P[];
  onChange?: (provider: P) => void;
  onAnswer?: (provider: P) => void;
}

/** Tries each tier in order; switches only before the first delta. */
export async function* failover<P extends string>(
  tiers: Tier<P>[],
  req: ChatRequest,
  breaker: Breaker,
  ctrl: FailoverControl<P>,
): AsyncGenerator<ChatDelta & { provider: P }> {
  const attempts: Attempt[] = [];
  const outer = req.signal;
  for (const tier of tiers) {
    const provider = tier.name;
    if (breaker.isOpen(provider)) {
      attempts.push({ provider, reason: 'cooling down' });
      continue;
    }
    outer?.throwIfAborted();
    ctrl.onChange?.(provider);
    const maxTries = 1 + ctrl.retriesFor(provider);
    const timeoutMs = ctrl.timeoutFor(provider, tier);
    for (let tryIndex = 0; tryIndex < maxTries; tryIndex++) {
      outer?.throwIfAborted();
      const ctl = new AbortController();
      const stop = () => ctl.abort(outer?.reason);
      outer?.addEventListener('abort', stop, { once: true });
      const it = tier.run(req, ctl.signal)[Symbol.asyncIterator]();
      try {
        let first: IteratorResult<ChatDelta>;
        try {
          first = await withTtfb(it.next(), ctl, timeoutMs);
        } catch (err) {
          if (outer?.aborted) throw outer.reason;
          const status = err instanceof ProviderError ? err.status : undefined;
          attempts.push({ provider, status, reason: err instanceof Error ? err.message : String(err) });
          if (err instanceof Skip || err instanceof StaleReplyError) break;
          if (err instanceof ProviderError && err.status > 0 && err.status < 500) {
            const trip = tripFor(err.status, err.retryAfter, ctrl.now());
            // A 402 (no credits) is an account state shared by every tier on the same host (gpt4free).
            const targets = err.status === 402 ? (ctrl.groupOf?.(provider) ?? [provider]) : [provider];
            for (const t of targets) breaker.trip(t, trip);
            break;
          }
          if (isRetryableError(err) && tryIndex + 1 < maxTries) continue;
          break;
        }
        if (first.done) {
          attempts.push({ provider, reason: 'empty answer' });
          if (tryIndex + 1 < maxTries) continue;
          break;
        }
        try {
          yield { ...first.value, provider };
          for (let r = await it.next(); !r.done; r = await it.next()) yield { ...r.value, provider };
        } catch (err) {
          if (outer?.aborted) throw outer.reason;
          throw new OzAiError(`${provider} failed after its answer started`, {
            provider,
            partial: true,
            attempts,
            cause: err,
          });
        }
        ctrl.onAnswer?.(provider);
        return;
      } finally {
        outer?.removeEventListener('abort', stop);
        ctl.abort();
        void it.return?.(undefined)?.catch(() => undefined);
      }
    }
  }
  const suffix =
    req.privacy === 'local'
      ? ' that run on this device'
      : req.privacy === 'no-log'
        ? ' that meet the privacy level'
        : '';
  throw new OzAiError(`All AI providers${suffix} failed`, { attempts });
}
