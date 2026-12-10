'use client';

import { useCallback, useRef, useState } from 'react';
import { AI_THIRD_PARTY_NOTICE, type AiClient, type AiClientOptions, createAiClient } from './client.js';
import type { ChatMessage } from './core.js';
import type { ProviderId } from './providers.js';

export interface AiNoticeProps {
  className?: string;
  text?: string;
}

/** The third-party AI notice. Default classes are shadcn/ui tokens. */
export function AiNotice({ className = 'text-sm text-muted-foreground', text = AI_THIRD_PARTY_NOTICE }: AiNoticeProps) {
  return (
    <p role="note" className={className}>
      {text}
    </p>
  );
}

export interface UseChat {
  messages: ChatMessage[];
  send(content: string): Promise<void>;
  stop(): void;
  busy: boolean;
  error: Error | null;
  /** The provider that answered last. */
  provider: ProviderId | undefined;
  setMessages(messages: ChatMessage[]): void;
}

/** A tiny chat state hook over `createAiClient`. The client is created once, on the first render. */
export function useChat(options: AiClientOptions | AiClient = {}): UseChat {
  const clientRef = useRef<AiClient | null>(null);
  clientRef.current ??= 'chat' in options ? options : createAiClient(options);
  const abortRef = useRef<AbortController | null>(null);
  const historyRef = useRef<ChatMessage[]>([]);
  const [messages, setState] = useState<ChatMessage[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const [provider, setProvider] = useState<ProviderId>();

  const setMessages = useCallback((next: ChatMessage[]) => {
    historyRef.current = next;
    setState(next);
  }, []);

  const send = useCallback(
    async (content: string) => {
      const client = clientRef.current;
      if (!client) return;
      abortRef.current?.abort();
      const ctl = new AbortController();
      abortRef.current = ctl;
      const history: ChatMessage[] = [...historyRef.current, { role: 'user', content }];
      setMessages([...history, { role: 'assistant', content: '' }]);
      setBusy(true);
      setError(null);
      try {
        const stream = client.chat({ messages: history, signal: ctl.signal });
        let text = '';
        for await (const delta of stream) {
          text += delta.content;
          setProvider(stream.provider);
          setMessages([...history, { role: 'assistant', content: text }]);
        }
      } catch (err) {
        if (!ctl.signal.aborted) setError(err instanceof Error ? err : new Error(String(err)));
      } finally {
        if (abortRef.current === ctl) {
          abortRef.current = null;
          setBusy(false);
        }
      }
    },
    [setMessages],
  );

  const stop = useCallback(() => abortRef.current?.abort(), []);
  return { messages, send, stop, busy, error, provider, setMessages };
}
