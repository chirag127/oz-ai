# @chirag127/oz-ai

A small MIT AI client for the browser that uses the OpenAI request format. It tries a list of free providers in order and moves to the next one when a provider fails. The package also ships a Cloudflare Worker router that passes answers through unchanged.

No g4f and no reverse-engineered endpoints. Every provider is either documented for anonymous use or called with your own free key, kept in the Worker.

## Notice

Show `AI_THIRD_PARTY_NOTICE` (or `<AiNotice />`) next to every AI input:

> AI answers come from third-party AI services. Your prompts are sent to those services, and some of them may store or read them. Do not enter private or sensitive data.

## Install

```sh
npm i @chirag127/oz-ai
```

React (for `./react`) and `@mlc-ai/web-llm` (for the WebLLM tier) are optional peer dependencies.

## Browser chain (entry `.`)

1. `chrome-ai`: Chrome built-in AI (Prompt API, `LanguageModel` global). Used only when `availability()` is `available`. Skipped when the request has tools.
2. `ai-horde`: `https://oai.aihorde.net/v1` with AI Horde's documented anonymous key `0000000000`. The model comes from `/v1/models` (cached), because `auto` returns 404.
3. `pollinations`: `https://text.pollinations.ai/openai`, plain documented requests only.
4. `puter`: Puter.js, loaded from `https://js.puter.com/v2/` only when the chain reaches it. Opt in with `puter: true`. The user signs in to Puter.
5. `worker`: your `createAiRouter` Worker at `<workerUrl>/ai/chat`.
6. `webllm`: opt-in on-device model through `import('@mlc-ai/web-llm')`.

```ts
import { AI_THIRD_PARTY_NOTICE, createAiClient } from '@chirag127/oz-ai';

const ai = createAiClient({ workerUrl: 'https://oriz-ai.example.workers.dev', puter: true });
const stream = ai.chat({ messages: [{ role: 'user', content: 'Hello' }] });
for await (const delta of stream) render(delta.content);
console.log(stream.provider, await stream.text);
```

`chat()` returns a stream you can read once. Iterate it for deltas, or await `text` for the whole answer.

## Failover rules

- 402 (and 401 or 403): skip the provider for the rest of the UTC day. In the browser the flag is kept in `sessionStorage`.
- 429: cool down for `Retry-After` seconds, or 60 s when it is missing. The Pollinations "1 reply per 45 s" 402 counts as a 45 s cooldown.
- 5xx, a network error, or no first byte within 15 s: try the next provider.
- A failure after output started throws `OzAiError` with `partial: true`. The chain does not switch silently.
- When every provider fails, `OzAiError.attempts` lists each provider and status.
- Puter and WebLLM have no first-byte limit, because sign-in and model download can take minutes.

## React (entry `./react`)

```tsx
import { AiNotice, useChat } from '@chirag127/oz-ai/react';

const { messages, send, stop, busy, error, provider } = useChat({ workerUrl });
```

## Worker router (entry `./worker`)

`createAiRouter(env)` handles `POST /ai/chat` with an OpenAI body, and `stream: true` works. It returns the upstream body as is, with no SSE parsing, so a streamed answer costs almost no CPU on Workers Free.

Order: Gemini (OpenAI-compatible endpoint; skipped when `request.cf.country` is in the EU, EEA, UK or CH), Groq, OpenRouter `:free`, then Workers AI (`env.AI` binding, or the REST endpoint). The failover rules match the browser chain. Cooldowns are kept in the isolate. With an optional D1 binding `DB` (table in `worker-template/schema.sql`), the day-off flags and a daily answer count per provider are kept in D1, and `DAILY_LIMITS` (for example `gemini=900,openrouter=45`) stops a provider before its quota runs out.

Guards: a CORS allowlist (`ALLOWED_ORIGINS`), a body size limit (`MAX_BODY_BYTES`, default 64 KiB), and a per-IP limit (`RATE_LIMIT_PER_MINUTE`, default 20). The response header `x-oz-ai-provider` names the provider that answered. `x-oz-ai-skipped` lists the providers that were skipped and their status codes. The router never logs prompts or keys.

See [`worker-template/`](./worker-template) for a ready Worker, its `wrangler.jsonc`, and the secrets it needs.

## Limits

- AI Horde runs on volunteer workers, so its queue can be slow, and the workers can read prompts.
- Pollinations allows about 1 reply per 45 s per IP, and the endpoint is a legacy one.
- Chrome built-in AI works only in desktop Chrome with enough disk space and memory.
- The Worker cooldowns and IP counters reset when the isolate restarts. Without D1, the day-off flags do too.

## License

[MIT](./LICENSE)
