/** Small helpers for the Node web-app providers: prompt flattening, cookie parsing and line streams. */

import { textOf } from '../chain.js';
import type { ChatMessage } from '../core.js';

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * Flattens chat messages into one prompt for web apps that take a single text box.
 * A lone user message is sent as is; a conversation becomes `Role: text` lines ending in `Assistant:`.
 */
export function formatPrompt(messages: ChatMessage[]): string {
  const msgs = messages.filter((m) => m.role !== 'tool').map((m) => ({ role: m.role, text: textOf(m.content) }));
  const [only] = msgs;
  if (msgs.length === 1 && only?.role === 'user') return only.text;
  return `${msgs.map((m) => `${cap(m.role)}: ${m.text}`).join('\n')}\nAssistant:`;
}

/** Parses a `Cookie` header string (`a=1; b=2`) into a map. */
export function parseCookieHeader(header: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    out.set(part.slice(0, eq).trim(), part.slice(eq + 1).trim());
  }
  return out;
}

/** Yields each non-empty line of a streamed response body. */
export async function* readLines(res: Response): AsyncGenerator<string> {
  if (!res.body) return;
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = done ? '' : (lines.pop() ?? '');
      for (const raw of lines) {
        const line = raw.trim();
        if (line) yield line;
      }
      if (done) return;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

export function tryJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
