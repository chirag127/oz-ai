/**
 * Userscript transport and settings store on the userscript manager API (Tampermonkey, Violentmonkey and others).
 * `GM_xmlhttpRequest` runs outside the page, so providers without browser CORS work too. Requests are sent with
 * `anonymous: true`: the browser's own cookies are never attached and never read.
 */

import { ORIZ_SETTINGS_KEY, parseSharedSettings, type SettingsStore, type SharedSettings } from '../runtime/store.js';

export interface GmResponse {
  status: number;
  statusText?: string;
  responseHeaders?: string;
  responseText?: string;
  response?: unknown;
}

export interface GmRequestDetails {
  method: string;
  url: string;
  headers: Record<string, string>;
  data?: string;
  responseType?: 'text' | 'stream';
  anonymous: true;
  onload?: (res: GmResponse) => void;
  onloadstart?: (res: GmResponse) => void;
  onerror?: (res: unknown) => void;
  ontimeout?: (res: unknown) => void;
  onabort?: (res: unknown) => void;
}

export type GmXhr = (details: GmRequestDetails) => unknown;

/** The userscript manager functions oz-ai uses. Pass them explicitly when your manager does not expose globals. */
export interface GmApi {
  xmlHttpRequest?: GmXhr;
  getValue?: (key: string, fallback?: unknown) => unknown;
  setValue?: (key: string, value: unknown) => unknown;
  addValueChangeListener?: (
    key: string,
    cb: (key: string, oldValue: unknown, newValue: unknown, remote: boolean) => void,
  ) => unknown;
  removeValueChangeListener?: (id: unknown) => unknown;
}

declare const GM_xmlhttpRequest: GmXhr | undefined;
declare const GM_getValue: GmApi['getValue'];
declare const GM_setValue: GmApi['setValue'];
declare const GM_addValueChangeListener: GmApi['addValueChangeListener'];
declare const GM_removeValueChangeListener: GmApi['removeValueChangeListener'];
declare const GM: { xmlHttpRequest?: GmXhr; getValue?: GmApi['getValue']; setValue?: GmApi['setValue'] } | undefined;

/** Finds the GM functions: explicit ones first, then `GM_*` globals, then the `GM.*` object. */
export function resolveGm(gm: GmApi = {}): GmApi {
  const dotted = typeof GM === 'object' && GM !== null ? GM : undefined;
  return {
    xmlHttpRequest:
      gm.xmlHttpRequest ??
      (typeof GM_xmlhttpRequest === 'function' ? GM_xmlhttpRequest : undefined) ??
      dotted?.xmlHttpRequest,
    getValue: gm.getValue ?? (typeof GM_getValue === 'function' ? GM_getValue : undefined) ?? dotted?.getValue,
    setValue: gm.setValue ?? (typeof GM_setValue === 'function' ? GM_setValue : undefined) ?? dotted?.setValue,
    addValueChangeListener:
      gm.addValueChangeListener ??
      (typeof GM_addValueChangeListener === 'function' ? GM_addValueChangeListener : undefined),
    removeValueChangeListener:
      gm.removeValueChangeListener ??
      (typeof GM_removeValueChangeListener === 'function' ? GM_removeValueChangeListener : undefined),
  };
}

/** Parses the `responseHeaders` string of a GM response. */
export function parseGmHeaders(raw: string | undefined): Headers {
  const headers = new Headers();
  for (const line of (raw ?? '').split(/\r?\n/)) {
    const at = line.indexOf(':');
    if (at <= 0) continue;
    try {
      headers.append(line.slice(0, at).trim(), line.slice(at + 1).trim());
    } catch {
      // Skip a header name the Headers class rejects.
    }
  }
  return headers;
}

const NULL_BODY = new Set([101, 103, 204, 205, 304]);

function headerRecord(init: HeadersInit | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  new Headers(init).forEach((value, key) => {
    out[key] = value;
  });
  return out;
}

export interface GmFetchOptions {
  /** Ask for `responseType: 'stream'` (Tampermonkey) so answers stream token by token. Default false: the reply arrives whole. */
  stream?: boolean;
}

/** A `fetch`-like function on `GM_xmlhttpRequest` (or `GM.xmlHttpRequest`). Each provider host needs an `@connect` line. */
export function gmFetch(xhr: GmXhr, opts: GmFetchOptions = {}): typeof fetch {
  return ((input: RequestInfo | URL, init: RequestInit = {}) =>
    new Promise<Response>((resolve, reject) => {
      const url = typeof Request !== 'undefined' && input instanceof Request ? input.url : String(input);
      const signal = init.signal ?? undefined;
      if (signal?.aborted) {
        reject(signal.reason ?? new DOMException('aborted', 'AbortError'));
        return;
      }
      let settled = false;
      const done = (fn: () => void) => {
        if (settled) return;
        settled = true;
        signal?.removeEventListener('abort', onAbort);
        fn();
      };
      const respond = (res: GmResponse, body: BodyInit | null) => {
        if (!res.status) {
          done(() => reject(new TypeError(`network error (${url.split('?')[0]})`)));
          return;
        }
        done(() =>
          resolve(
            new Response(NULL_BODY.has(res.status) ? null : body, {
              status: res.status,
              statusText: res.statusText ?? '',
              headers: parseGmHeaders(res.responseHeaders),
            }),
          ),
        );
      };
      const handle = xhr({
        method: (init.method ?? 'GET').toUpperCase(),
        url,
        headers: headerRecord(init.headers),
        ...(init.body !== undefined && init.body !== null && { data: String(init.body) }),
        responseType: opts.stream ? 'stream' : 'text',
        anonymous: true,
        onloadstart: opts.stream
          ? (res) => {
              if (res.response instanceof ReadableStream) respond(res, res.response);
            }
          : undefined,
        onload: (res) => respond(res, typeof res.response === 'string' ? res.response : (res.responseText ?? '')),
        onerror: () => done(() => reject(new TypeError(`network error (${url.split('?')[0]})`))),
        ontimeout: () => done(() => reject(new TypeError('request timed out'))),
        onabort: () => done(() => reject(signal?.reason ?? new DOMException('aborted', 'AbortError'))),
      });
      function onAbort() {
        (handle as { abort?: () => void } | undefined)?.abort?.();
        done(() => reject(signal?.reason ?? new DOMException('aborted', 'AbortError')));
      }
      signal?.addEventListener('abort', onAbort, { once: true });
    })) as typeof fetch;
}

/** A settings store on `GM_getValue` / `GM_setValue` (needs `@grant` for both). Cookies are never stored here. */
export function gmStore(gm: GmApi, key = ORIZ_SETTINGS_KEY): SettingsStore {
  const { getValue, setValue } = gm;
  if (!getValue || !setValue) {
    throw new Error('oz-ai needs @grant GM_getValue and @grant GM_setValue for its settings (or pass store: null).');
  }
  const parse = (raw: unknown): SharedSettings | undefined => {
    try {
      const value = typeof raw === 'string' ? JSON.parse(raw) : raw;
      return parseSharedSettings(value, { trustStoredKeys: true });
    } catch {
      return undefined;
    }
  };
  return {
    async load() {
      return parse(await getValue(key, undefined));
    },
    async save(settings) {
      await setValue(key, JSON.stringify(settings));
    },
    subscribe(listener) {
      if (!gm.addValueChangeListener) return () => undefined;
      const id = gm.addValueChangeListener(key, (_k, _old, next) => {
        const parsed = parse(next);
        if (parsed) listener(parsed);
      });
      return () => gm.removeValueChangeListener?.(id);
    },
  };
}
