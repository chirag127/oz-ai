import type { ChatDelta } from './core.js';

export interface ChunkMeta {
  id?: string;
  created?: number;
}

interface Chunk {
  id?: string;
  created?: number;
  choices?: Array<{
    delta?: { content?: string | null; tool_calls?: unknown[] };
    message?: { content?: string | null; tool_calls?: unknown[] };
  }>;
  error?: { message?: string } | string;
}

function toDelta(chunk: Chunk): ChatDelta | null {
  if (chunk.error) {
    throw new Error(typeof chunk.error === 'string' ? chunk.error : (chunk.error.message ?? 'stream error'));
  }
  const part = chunk.choices?.[0]?.delta ?? chunk.choices?.[0]?.message;
  const content = part?.content ?? '';
  const toolCalls = part?.tool_calls;
  if (!content && !toolCalls?.length) return null;
  return toolCalls?.length ? { content, tool_calls: toolCalls } : { content };
}

const isSse = (res: Response) =>
  Boolean(res.body) && (res.headers.get('content-type') ?? '').includes('text/event-stream');

/** Yields the `data:` payload of each server-sent event. Stops at `[DONE]`. */
export async function* readSseData(res: Response): AsyncGenerator<string> {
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
        if (!line.startsWith('data:')) continue;
        const data = line.slice(5).trim();
        if (data === '[DONE]') return;
        yield data;
      }
      if (done) return;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

function parse<T>(data: string): T | undefined {
  try {
    return JSON.parse(data) as T;
  } catch {
    return undefined;
  }
}

/**
 * Reads an OpenAI chat response (SSE or plain JSON) as deltas. Empty deltas are skipped.
 * When `onMeta` is provided, it is called once with the response's `id` and `created` before any delta is yielded.
 */
export async function* readDeltas(
  res: Response,
  opts: { onMeta?: (meta: ChunkMeta) => void } = {},
): AsyncGenerator<ChatDelta> {
  if (!isSse(res)) {
    const chunk = (await res.json()) as Chunk;
    opts.onMeta?.({
      ...(typeof chunk.id === 'string' && { id: chunk.id }),
      ...(typeof chunk.created === 'number' && { created: chunk.created }),
    });
    const delta = toDelta(chunk);
    if (delta) yield delta;
    return;
  }
  let metaSent = false;
  for await (const data of readSseData(res)) {
    const chunk = parse<Chunk>(data);
    if (!chunk) continue;
    if (!metaSent && (typeof chunk.id === 'string' || typeof chunk.created === 'number')) {
      metaSent = true;
      opts.onMeta?.({
        ...(typeof chunk.id === 'string' && { id: chunk.id }),
        ...(typeof chunk.created === 'number' && { created: chunk.created }),
      });
    }
    const delta = toDelta(chunk);
    if (delta) {
      // Freshness is judged before the first delta only; later ids never abort a started answer.
      metaSent = true;
      yield delta;
    }
  }
}

interface AnthropicEvent {
  type?: string;
  delta?: { type?: string; text?: string; stop_reason?: string };
  content?: Array<{ type?: string; text?: string }>;
  stop_reason?: string;
  error?: { message?: string };
}

/** Reads an Anthropic Messages API response (SSE or JSON). Only `text_delta` text is kept; thinking is skipped. */
export async function* readAnthropic(res: Response): AsyncGenerator<ChatDelta> {
  if (!isSse(res)) {
    const json = (await res.json()) as AnthropicEvent;
    if (json.error) throw new Error(json.error.message ?? 'Anthropic error');
    const text = (json.content ?? [])
      .filter((b) => b.type === 'text')
      .map((b) => b.text ?? '')
      .join('');
    if (json.stop_reason === 'refusal' && !text) throw new Error('Anthropic declined the request (refusal)');
    if (text) yield { content: text };
    return;
  }
  let sent = false;
  for await (const data of readSseData(res)) {
    const event = parse<AnthropicEvent>(data);
    if (!event) continue;
    if (event.type === 'error') throw new Error(event.error?.message ?? 'Anthropic stream error');
    if (event.type === 'content_block_delta' && event.delta?.type === 'text_delta' && event.delta.text) {
      sent = true;
      yield { content: event.delta.text };
    }
    if (event.type === 'message_delta' && event.delta?.stop_reason === 'refusal' && !sent) {
      throw new Error('Anthropic declined the request (refusal)');
    }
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
