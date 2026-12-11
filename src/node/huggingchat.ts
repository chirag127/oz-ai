/**
 * HuggingChat (huggingface.co/chat) with the user's own pasted `hf-chat` cookie. Node only.
 *
 * Reverse-engineered from the public web app flow documented by gpt4free (`needs_auth/hf/HuggingChat.py`),
 * re-implemented with plain `fetch`: create a conversation, read its last message id, then post the prompt and
 * read the NDJSON stream. It sends only the user's cookie: no browser user agent, fingerprint or challenge answer.
 */

import type { ChatDelta, ChatMessage } from '../core.js';
import { ProviderError } from '../core.js';
import { HUGGINGCHAT_URL } from './providers.js';
import { formatPrompt, readLines, tryJson } from './text.js';

/** Accepts a full `Cookie` header or just the `hf-chat` cookie value. */
export const huggingChatCookie = (raw: string): string => (raw.includes('=') ? raw : `hf-chat=${raw}`);

export interface HuggingChatRequest {
  cookie: string;
  model: string;
  messages: ChatMessage[];
  signal: AbortSignal;
}

async function fail(res: Response): Promise<never> {
  const text = await res.text().catch(() => '');
  throw new ProviderError(res.status, `HTTP ${res.status}`, res.headers.get('retry-after'), text.slice(0, 300));
}

export async function* huggingChat(f: typeof fetch, req: HuggingChatRequest): AsyncGenerator<ChatDelta> {
  const cookie = huggingChatCookie(req.cookie.trim());
  const created = await f(`${HUGGINGCHAT_URL}/conversation`, {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ model: req.model }),
    signal: req.signal,
  });
  if (!created.ok) await fail(created);
  const { conversationId } = (await created.json()) as { conversationId?: string };
  if (!conversationId) throw new ProviderError(401, 'HuggingChat: no conversation id (is the cookie signed in?)');

  const conv = await f(`${HUGGINGCHAT_URL}/api/v2/conversations/${encodeURIComponent(conversationId)}`, {
    headers: { cookie },
    signal: req.signal,
  });
  if (!conv.ok) await fail(conv);
  const data = (await conv.json()) as {
    json?: { messages?: Array<{ id?: string }> };
    messages?: Array<{ id?: string }>;
  };
  const messageId = (data.json?.messages ?? data.messages ?? []).at(-1)?.id;
  if (!messageId) throw new ProviderError(0, 'HuggingChat: no message id in the new conversation');

  const form = new FormData();
  form.append(
    'data',
    JSON.stringify({
      inputs: formatPrompt(req.messages),
      id: messageId,
      is_retry: false,
      is_continue: false,
      web_search: false,
      tools: [],
    }),
  );
  const res = await f(`${HUGGINGCHAT_URL}/conversation/${encodeURIComponent(conversationId)}`, {
    method: 'POST',
    headers: { cookie },
    body: form,
    signal: req.signal,
  });
  if (!res.ok) await fail(res);
  for await (const line of readLines(res)) {
    const event = tryJson(line) as { type?: string; token?: string; message?: string } | undefined;
    if (!event || typeof event !== 'object') continue;
    if (event.type === 'stream' && event.token) {
      const content = event.token.replaceAll('\u0000', '');
      if (content) yield { content };
    } else if (event.type === 'finalAnswer') {
      return;
    } else if (event.type === 'error') {
      throw new Error(event.message ?? 'HuggingChat stream error');
    }
  }
}
