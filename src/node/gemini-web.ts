/**
 * Gemini web (gemini.google.com) with the user's own pasted Google cookies. Node only.
 *
 * Reverse-engineered from the public web app request shape documented by gpt4free (`needs_auth/Gemini.py`),
 * re-implemented with plain `fetch`: no gpt4free code is bundled. It sends only the user's cookie, the page's own
 * XSRF token (`SNlM0e`) and a `SAPISIDHASH` built from the user's cookie. It sends no browser user agent,
 * fingerprint or challenge answer. Google may change or block it at any time.
 */

import type { ChatDelta, ChatMessage } from '../core.js';
import { ProviderError } from '../core.js';
import { GEMINI_WEB_URL } from './providers.js';
import { formatPrompt, parseCookieHeader, readLines, tryJson } from './text.js';

export const GEMINI_WEB_STREAM_PATH = '/_/BardChatUi/data/assistant.lamda.BardFrontendService/StreamGenerate';
/** Used when the app page does not name a build label. */
export const GEMINI_WEB_DEFAULT_BL = 'boq_assistant-bard-web-server_20260525.09_p0';

/** Web model name to the app's model mode (request field 79). */
export const GEMINI_WEB_MODES: Readonly<Record<string, number>> = {
  'gemini-3.6-flash': 1,
  'gemini-3.5-flash-lite': 6,
  'gemini-3.1-pro': 3,
  'gemini-3.7-flash': 1,
  'gemini-3.8-flash': 1,
  'gemini-3.8-pro': 3,
};

const XSRF = /SNlM0e(?:\\?"|"):\\?"(.*?)(?:\\?"|")/;
const SID = /FdrFJe(?:\\?"|"):\\?"([\d-]+)(?:\\?"|")/;
const BUILD = /boq_assistant-bard-web-server_[A-Za-z0-9_.-]+/;

const hex = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');

/** `SAPISIDHASH <ts>_<sha1("<ts> <SAPISID> <origin>")>`, the header Google web apps send with a signed-in cookie. */
export async function sapisidHash(sapisid: string, nowSec: number, origin = GEMINI_WEB_URL): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(`${nowSec} ${sapisid} ${origin}`));
  return `SAPISIDHASH ${nowSec}_${hex(digest)}`;
}

/** Reads the XSRF token, build label and session id from the `/app` page. */
export function parseAppPage(html: string): { at?: string; bl: string; sid?: string } {
  return {
    at: XSRF.exec(html)?.[1],
    bl: BUILD.exec(html)?.[0] ?? GEMINI_WEB_DEFAULT_BL,
    sid: SID.exec(html)?.[1],
  };
}

/** The inner request array for one new conversation turn. */
export function buildGeminiRequest(prompt: string, model: string, requestId: string, language = 'en'): unknown[] {
  const request: unknown[] = new Array(97).fill(null);
  request[0] = [prompt, 0, null, [], null, null, 0];
  request[1] = [language];
  request[2] = ['', '', '', null, null, null, null, null, null, ''];
  request[6] = [1];
  request[7] = 1;
  request[10] = 1;
  request[11] = 0;
  request[17] = [[0]];
  request[18] = 0;
  request[27] = 1;
  request[30] = [4];
  request[41] = [1];
  request[53] = 0;
  request[59] = requestId;
  request[61] = [];
  request[68] = 2;
  request[79] = GEMINI_WEB_MODES[model] ?? 1;
  request[80] = 1;
  request[91] = 0;
  request[96] = 1;
  return request;
}

/** The latest full-text snapshot in one parsed response part (`part[4][i][1]`), if any. */
export function snapshotOf(part: unknown): string | undefined {
  if (!Array.isArray(part)) return undefined;
  const candidates: unknown = part[4];
  if (!Array.isArray(candidates)) return undefined;
  const snaps: string[] = [];
  for (const c of candidates) {
    if (!Array.isArray(c) || c.length <= 1) continue;
    const v: unknown = c[1];
    if (typeof v === 'string') snaps.push(v);
    else if (Array.isArray(v)) for (const s of v) if (typeof s === 'string') snaps.push(s);
  }
  return snaps.at(-1);
}

/** Every `wrb.fr` payload in one stream line, parsed. */
export function wrbPayloads(line: unknown): unknown[] {
  if (!Array.isArray(line)) return [];
  const out: unknown[] = [];
  for (const item of line) {
    if (Array.isArray(item) && item[0] === 'wrb.fr' && typeof item[2] === 'string') {
      const inner = tryJson(item[2]);
      if (inner !== undefined) out.push(inner);
    }
  }
  return out;
}

export interface GeminiWebRequest {
  cookie: string;
  model: string;
  messages: ChatMessage[];
  signal: AbortSignal;
  nowMs: number;
}

/** One Gemini web answer as deltas. The app sends growing snapshots; only the new text is yielded. */
export async function* geminiWebChat(f: typeof fetch, req: GeminiWebRequest): AsyncGenerator<ChatDelta> {
  const cookies = parseCookieHeader(req.cookie);
  if (!cookies.get('__Secure-1PSID')) throw new ProviderError(401, 'Gemini web: the cookie has no __Secure-1PSID');
  const page = await f(`${GEMINI_WEB_URL}/app`, { headers: { cookie: req.cookie }, signal: req.signal });
  if (!page.ok) throw new ProviderError(page.status, `HTTP ${page.status}`, page.headers.get('retry-after'));
  const { at, bl, sid } = parseAppPage(await page.text());
  if (!at) throw new ProviderError(401, 'Gemini web: the cookie is not signed in (no SNlM0e token)');

  const params = new URLSearchParams({
    bl,
    hl: 'en',
    _reqid: String(100_000 + Math.floor(Math.random() * 900_000)),
    rt: 'c',
    ...(sid && { 'f.sid': sid }),
  });
  const inner = buildGeminiRequest(formatPrompt(req.messages), req.model, crypto.randomUUID().toUpperCase());
  const body = new URLSearchParams({ 'f.req': JSON.stringify([null, JSON.stringify(inner)]), at });
  const sapisid = cookies.get('SAPISID') ?? cookies.get('__Secure-1PAPISID');
  const res = await f(`${GEMINI_WEB_URL}${GEMINI_WEB_STREAM_PATH}?${params}`, {
    method: 'POST',
    headers: {
      cookie: req.cookie,
      'content-type': 'application/x-www-form-urlencoded;charset=UTF-8',
      'x-same-domain': '1',
      ...(sapisid && { authorization: await sapisidHash(sapisid, Math.floor(req.nowMs / 1000)) }),
    },
    body: body.toString(),
    signal: req.signal,
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new ProviderError(res.status, `HTTP ${res.status}`, res.headers.get('retry-after'), text.slice(0, 300));
  }
  let last = '';
  for await (const line of readLines(res)) {
    for (const part of wrbPayloads(tryJson(line))) {
      const snap = snapshotOf(part);
      if (snap === undefined || snap.length <= last.length || !snap.startsWith(last)) continue;
      const content = snap.slice(last.length);
      last = snap;
      yield { content };
    }
  }
}
