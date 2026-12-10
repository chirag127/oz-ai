import {
  ANTHROPIC_URL,
  ANTHROPIC_VERSION,
  GREXLABS_KEY,
  GREXLABS_URL,
  HORDE_ANON_KEY,
  HORDE_URL,
  isByokId,
  OLLAMA_DEFAULT_URL,
  POLLINATIONS_URL,
  type ProviderId,
  providerInfo,
} from './providers.js';

/** Normalizes an Ollama base URL (strips trailing slashes, `/v1` or `/v1/chat/completions`). */
export function ollamaBaseUrl(base?: string): string {
  const raw = (base?.trim() || OLLAMA_DEFAULT_URL).replace(/\/+$/, '');
  return raw.replace(/\/v1(?:\/chat\/completions)?$/, '');
}

/** The `/models` URL for a custom OpenAI-compatible base URL. */
export function customModelsUrl(base: string): string {
  const trimmed = base
    .trim()
    .replace(/\/+$/, '')
    .replace(/\/chat\/completions$/, '');
  return /\/models$/.test(trimmed) ? trimmed : `${trimmed}/models`;
}

export interface FetchModelsOptions {
  key?: string;
  customUrl?: string;
  ollamaUrl?: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
}

export interface OllamaProbeResult {
  ok: boolean;
  url: string;
  models: string[];
  error?: string;
}

function extractModelIds(json: unknown): string[] {
  if (Array.isArray(json)) {
    return json
      .map((item) => {
        if (typeof item === 'string') return item;
        if (item && typeof item === 'object') {
          const r = item as Record<string, unknown>;
          if (typeof r.id === 'string') return r.id;
          if (typeof r.name === 'string') return r.name;
        }
        return '';
      })
      .filter(Boolean);
  }
  if (!json || typeof json !== 'object') return [];
  const obj = json as Record<string, unknown>;
  if (Array.isArray(obj.data)) return extractModelIds(obj.data);
  if (Array.isArray(obj.models)) return extractModelIds(obj.models);
  return [];
}

function uniqueSorted(ids: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const id of ids) {
    const clean = id.trim();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
  }
  return out;
}

function abortAfter(ms: number): { signal: AbortSignal; done: () => void } {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(new DOMException('timeout', 'AbortError')), ms);
  return { signal: ctl.signal, done: () => clearTimeout(timer) };
}

/**
 * Probes a local Ollama server. Call this only after the user clicks Connect: reaching `localhost` from an HTTPS
 * site triggers the browser's local-network permission prompt once.
 */
export async function probeOllama(
  baseUrl?: string,
  fetchFn: typeof fetch = (i, init) => fetch(i, init),
  timeoutMs = 5_000,
): Promise<OllamaProbeResult> {
  const url = ollamaBaseUrl(baseUrl);
  const { signal, done } = abortAfter(timeoutMs);
  try {
    const res = await fetchFn(`${url}/api/tags`, { method: 'GET', signal });
    if (res.ok) {
      const models = uniqueSorted(extractModelIds(await res.json()));
      return { ok: true, url, models };
    }
    const fallback = await fetchFn(`${url}/v1/models`, { method: 'GET', signal });
    if (fallback.ok) {
      const models = uniqueSorted(extractModelIds(await fallback.json()));
      return { ok: true, url, models };
    }
    return { ok: false, url, models: [], error: `HTTP ${res.status}` };
  } catch (err) {
    return {
      ok: false,
      url,
      models: [],
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    done();
  }
}

/**
 * Fetches live model ids from a provider's `/models` endpoint where CORS allows it.
 * Returns static defaults when a provider has no browser-readable list or is missing its key.
 */
export async function fetchProviderModels(id: ProviderId, opts: FetchModelsOptions = {}): Promise<string[]> {
  const info = providerInfo(id);
  const fallback = uniqueSorted([...(info.defaultModel ? [info.defaultModel] : []), ...(info.models ?? [])]);
  const f = opts.fetch ?? ((i: RequestInfo | URL, init?: RequestInit) => fetch(i, init));
  const timeoutMs = opts.timeoutMs ?? 8_000;

  if (id === 'chrome-ai' || id === 'webllm' || id === 'puter') return fallback;

  if (id === 'ollama') {
    const res = await probeOllama(opts.ollamaUrl, f, timeoutMs);
    return res.ok && res.models.length ? res.models : fallback;
  }

  let url: string | undefined;
  const headers: Record<string, string> = {};

  if (id === 'pollinations') {
    url = POLLINATIONS_URL.replace(/\/openai$/, '/models');
  } else if (id === 'grexlabs') {
    url = `${GREXLABS_URL}/models`;
    headers.authorization = `Bearer ${GREXLABS_KEY}`;
  } else if (id === 'ai-horde') {
    url = `${HORDE_URL}/models`;
    headers.authorization = `Bearer ${HORDE_ANON_KEY}`;
  } else if (id === 'anthropic') {
    const key = opts.key?.trim();
    if (!key) return fallback;
    url = ANTHROPIC_URL.replace(/\/messages$/, '/models');
    headers['x-api-key'] = key;
    headers['anthropic-version'] = ANTHROPIC_VERSION;
    headers['anthropic-dangerous-direct-browser-access'] = 'true';
  } else if (id === 'custom') {
    const base = opts.customUrl?.trim();
    if (!base) return fallback;
    url = customModelsUrl(base);
    if (opts.key?.trim()) headers.authorization = `Bearer ${opts.key.trim()}`;
  } else if (info.baseUrl) {
    url = `${info.baseUrl}/models`;
    if (isByokId(id)) {
      const key = opts.key?.trim();
      // OpenRouter's /models list is public; other BYOK providers need the user's key.
      if (!key && id !== 'openrouter') return fallback;
      if (key) headers.authorization = `Bearer ${key}`;
    }
  }

  if (!url) return fallback;
  const { signal, done } = abortAfter(timeoutMs);
  try {
    const res = await f(url, { method: 'GET', headers, signal });
    if (!res.ok) return fallback;
    let ids = extractModelIds(await res.json());
    if (id === 'grexlabs') ids = ids.filter((m) => m.endsWith(':free'));
    if (id === 'openrouter' && !opts.key?.trim()) ids = ids.filter((m) => m.endsWith(':free'));
    const merged = uniqueSorted([...(info.defaultModel ? [info.defaultModel] : []), ...ids]);
    return merged.length ? merged : fallback;
  } catch {
    return fallback;
  } finally {
    done();
  }
}
