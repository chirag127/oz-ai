import type { ChatDelta } from './core.js';

interface Chunk {
  choices?: Array<{
    delta?: { content?: string | null; tool_calls?: unknown[] };
    message?: { content?: string | null; tool_calls?: unknown[] };
  }>;
  /** Workers AI binding format. */
  response?: unknown;
  error?: { message?: string } | string;
}

function toDelta(chunk: Chunk): ChatDelta | null {
  if (chunk.error) {
    throw new Error(typeof chunk.error === 'string' ? chunk.error : (chunk.error.message ?? 'stream error'));
  }
  const part = chunk.choices?.[0]?.delta ?? chunk.choices?.[0]?.message;
  const content = part ? (part.content ?? '') : typeof chunk.response === 'string' ? chunk.response : '';
  const toolCalls = part?.tool_calls;
  if (!content && !toolCalls?.length) return null;
  return toolCalls?.length ? { content, tool_calls: toolCalls } : { content };
}

/** Reads an OpenAI chat response (SSE or plain JSON) as deltas. Empty deltas are skipped. */
export async function* readDeltas(res: Response): AsyncGenerator<ChatDelta> {
  const type = res.headers.get('content-type') ?? '';
  if (!res.body || !type.includes('text/event-stream')) {
    const delta = toDelta((await res.json()) as Chunk);
    if (delta) yield delta;
    return;
  }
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
        if (!line.startsWith('data:')) continue;
        const data = line.slice(5).trim();
        if (data === '[DONE]') return;
        let chunk: Chunk;
        try {
          chunk = JSON.parse(data) as Chunk;
        } catch {
          continue;
        }
        const delta = toDelta(chunk);
        if (delta) yield delta;
      }
      if (done) return;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

/** Reads a stream of text pieces (Chrome Prompt API) as deltas. */
export async function* readText(stream: ReadableStream<string>): AsyncGenerator<ChatDelta> {
  const reader = stream.getReader();
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return;
      if (value) yield { content: value };
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}
