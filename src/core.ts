/** Shared types, errors and failover rules for the browser client. */

export type Role = 'system' | 'user' | 'assistant' | 'tool';

export interface ContentPart {
  type: string;
  text?: string;
  [key: string]: unknown;
}

/** One OpenAI chat message. */
export interface ChatMessage {
  role: Role;
  content: string | ContentPart[] | null;
  name?: string;
  tool_calls?: unknown[];
  tool_call_id?: string;
}

/** One streamed piece of the answer. `tool_calls` are OpenAI tool-call deltas, passed through as is. */
export interface ChatDelta {
  content: string;
  tool_calls?: unknown[];
}

export interface Attempt {
  provider: string;
  status?: number;
  reason: string;
}

/** Thrown when every provider failed, or when a provider failed after its output started. */
export class OzAiError extends Error {
  readonly attempts: Attempt[];
  readonly provider: string | undefined;
  /** True when some output was already delivered before the failure. The chain does not switch then. */
  readonly partial: boolean;

  constructor(
    message: string,
    opts: { attempts?: Attempt[]; provider?: string; partial?: boolean; cause?: unknown } = {},
  ) {
    super(message, { cause: opts.cause });
    this.name = 'OzAiError';
    this.attempts = opts.attempts ?? [];
    this.provider = opts.provider;
    this.partial = opts.partial ?? false;
  }
}

/** An HTTP or provider failure before any output. `status` 0 means a network error or a timeout. */
export class ProviderError extends Error {
  readonly status: number;
  readonly retryAfter: string | null;
  readonly body: string;

  constructor(status: number, message: string, retryAfter: string | null = null, body = '') {
    super(message);
    this.name = 'ProviderError';
    this.status = status;
    this.retryAfter = retryAfter;
    this.body = body;
  }
}

/** What to do with a provider after a failure. */
export type Trip = { kind: 'day' } | { kind: 'cooldown'; ms: number } | { kind: 'next' };

/** No first byte within this time means: try the next provider. */
export const TTFB_MS = 15_000;
export const DEFAULT_COOLDOWN_MS = 60_000;

/** Parses a `Retry-After` value (seconds or an HTTP date). Falls back to 60 s. */
export function retryAfterMs(value: string | null, now: number): number {
  if (!value) return DEFAULT_COOLDOWN_MS;
  const secs = Number(value);
  const ms = Number.isFinite(secs) ? secs * 1000 : Date.parse(value) - now;
  return Number.isFinite(ms) && ms > 0 ? Math.min(ms, 86_400_000) : DEFAULT_COOLDOWN_MS;
}

/**
 * 402 = quota gone for the UTC day (401 and 403 too: a bad key or a blocked origin will not fix itself),
 * 429 = cool down, anything else = just try the next provider.
 */
export function tripFor(status: number, retryAfter: string | null, now: number): Trip {
  if (status === 401 || status === 402 || status === 403) return { kind: 'day' };
  if (status === 429) return { kind: 'cooldown', ms: retryAfterMs(retryAfter, now) };
  return { kind: 'next' };
}

export const utcDay = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

/** Rejects with a status-0 `ProviderError` and aborts `ctl` when `promise` takes longer than `ms`. 0 = no limit. */
export function withTtfb<T>(promise: Promise<T>, ctl: AbortController, ms: number): Promise<T> {
  if (!ms) return promise;
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new ProviderError(0, `no first byte within ${ms / 1000} s`));
      ctl.abort();
    }, ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err: unknown) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

/** Per-provider breaker: cooldowns in memory, day flags in memory plus optional storage. */
export class Breaker {
  readonly #until = new Map<string, number>();
  readonly #now: () => number;
  readonly #storage: Storage | undefined;
  readonly #key: string;
  #days: Record<string, string> = {};

  constructor(opts: { now?: () => number; storage?: Storage | undefined; key?: string } = {}) {
    this.#now = opts.now ?? Date.now;
    this.#storage = opts.storage;
    this.#key = opts.key ?? 'oz-ai:day-off';
    try {
      this.#days = JSON.parse(this.#storage?.getItem(this.#key) ?? '{}') as Record<string, string>;
    } catch {
      this.#days = {};
    }
  }

  isOpen(name: string): boolean {
    const now = this.#now();
    return this.#days[name] === utcDay(now) || (this.#until.get(name) ?? 0) > now;
  }

  trip(name: string, trip: Trip): void {
    if (trip.kind === 'cooldown') this.#until.set(name, this.#now() + trip.ms);
    if (trip.kind !== 'day') return;
    this.#days[name] = utcDay(this.#now());
    this.#save();
  }

  /** Lifts the cooldown and day flag of one provider, or of all (for example after the user changes a key). */
  clear(name?: string): void {
    if (name === undefined) {
      this.#until.clear();
      this.#days = {};
    } else {
      this.#until.delete(name);
      delete this.#days[name];
    }
    this.#save();
  }

  #save(): void {
    try {
      this.#storage?.setItem(this.#key, JSON.stringify(this.#days));
    } catch {
      // Storage full or blocked: the in-memory flag still applies.
    }
  }
}
