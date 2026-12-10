# @chirag127/oz-ai

A small, strictly client-side MIT AI client in the OpenAI format. There is no server and no proxy of our own.
It tries providers in order and moves to the next one when a provider fails.

Every provider is either documented for anonymous browser use, runs on the device or the user's own computer,
or uses the user's own key (BYOK) sent straight from the browser to that provider. No GPL client code is
bundled: every hosted tier is a plain `fetch` call.

## Notice

Show `AI_THIRD_PARTY_NOTICE` (or `<AiNotice />`) next to every AI input:

> AI answers come from third-party AI services. Your prompts are sent to those services, and some of them may store or read them. Do not enter private or sensitive data.

## Install

```sh
npm i @chirag127/oz-ai
```

React (for `./react`) is an optional peer dependency. On-device models (`@mlc-ai/web-llm`,
`@huggingface/transformers`, `tesseract.js`) are passed in as lazy `() => import(...)` loaders so apps that do
not use them ship zero extra bytes.

## Default chain (entry `.`)

The user can reorder every provider, turn each one on or off, pick a model, and set timeouts and retries in
settings (`ChainConfig`). Default order:

1. **gpt4free** (plain `fetch`, no GPL client bundled, stale-reply guard on every call):
   - `g4f`: `https://g4f.space/v1/chat/completions`, model `auto` with `stream: true` (never non-stream `auto`,
     which g4f.space caches by a normalized prompt).
   - `g4f-oss`: same endpoint, explicit model `openai/gpt-oss-120b` (non-stream).
   - `g4f-nvidia`: `https://g4f.space/api/nvidia/chat/completions`, model `auto` (`stream: true`).
   - `g4f-groq`: `https://g4f.space/api/groq/chat/completions`, explicit model `openai/gpt-oss-120b`.
   - `g4f-community`: `https://g4f.space/api/community/chat/completions`, model `auto` (`stream: true`, 20 s TTFB).
2. `pollinations`: `https://text.pollinations.ai/openai`, model `openai`. Its per-IP 1-reply-per-45-s 402
   becomes a 45 s cooldown so the chain moves on.
3. `grexlabs`: `https://api.grexlabs.in/v1`, anonymous key `anonymous`, model `auto:free`. Prompts may be
   logged; skipped when `privacy` is `'no-log'` or `'local'`.
4. **On-device:**
   - `chrome-ai`: Chrome built-in AI (`LanguageModel`), desktop only. Used only when `availability()` is
     `available` and the text uses a script Gemini Nano handles.
   - `webllm`: opt-in download on the device (smallest model `SmolLM2-360M-Instruct-q4f16_1-MLC`, ~207 MB,
     WebGPU). Never downloads during a chat; answers only once the user downloaded the model. Offered on phones
     too.
5. **User's own keys (BYOK)**, skipped until the user adds a key:
   - `gemini` (`generativelanguage.googleapis.com/v1beta/openai`, default `gemini-3.5-flash-lite`)
   - `openrouter` (`openrouter.ai/api/v1`, default `google/gemma-4-31b-it:free`, plus PKCE Connect helpers)
   - `groq` (`api.groq.com/openai/v1`, default `openai/gpt-oss-120b`)
   - `cohere` (`api.cohere.ai/compatibility/v1`, default `command-a-03-2025`)
   - `anthropic` (`api.anthropic.com/v1/messages` with `anthropic-dangerous-direct-browser-access: true`)
   - `custom` (any OpenAI-compatible base URL with CORS)
6. **Opt-in tiers** (off by default):
   - `ai-horde` (`oai.aihorde.net/v1`, anonymous key `0000000000`; `HORDE_NOTICE` warns that volunteers can read prompts)
   - `llm7` (`api.llm7.io/v1`, default `gpt-oss:20b`)
   - `ollama` (local Ollama at `http://localhost:11434`, started with `OLLAMA_ORIGINS=https://oriz.in`; connect
     only when the user clicks Connect)
7. **Hidden opt-in:**
   - `puter` (`js.puter.com/v2/`, loaded lazily only when enabled and reached)

```ts
import { createAiClient } from '@chirag127/oz-ai';

const ai = createAiClient({ keys: { gemini: 'your-key' } });
const stream = ai.chat({ messages: [{ role: 'user', content: 'Explain SIP in two lines.' }] });
for await (const delta of stream) render(delta.content);
console.log(stream.provider, await stream.text);
```

- **Stale-reply guard:** a gpt4free reply is rejected as stale if its `created` timestamp is more than 60 s
  before the request started or its `id` was seen before (64-id LRU). On stale, the tier retries once with
  `stream: true` or the explicit model `openai/gpt-oss-120b`, then falls to the next tier.
- **Privacy floor:** pass `privacy: 'local'` for personal data (only `chrome-ai`, `webllm`, `ollama`), or
  `privacy: 'no-log'` to skip tiers that may log prompts (`g4f*`, `grexlabs`, `ai-horde`).
- **Per-tier timeouts and retries:** `timeouts` (ms, default 15 s) and `retries` (default 1 on 5xx/network/timeout).
- **Live model lists:** `fetchProviderModels(id, opts)` reads `/models` where CORS allows, and `probeOllama(url)`
  checks a local Ollama server after a user clicks Connect.
- **English answers:** `ENGLISH_INSTRUCTION` is added to every request by default. Pass `english: false` to
  skip it.
- **Failover rules:** 401/402/403 skips the provider for the UTC day (a 402 on g4f skips the whole g4f group;
  editing a BYOK key lifts its flag); 429 cools down for `Retry-After` or 60 s; 5xx, network error or first-byte
  timeout retries according to `retries` and moves on; an error after the first token throws `OzAiError` with
  `partial: true`.

## On-device helpers

- **Chrome built-in AI:** `chromeTranslate`, `chromeSummarize`, `chromeDetectLanguage`, `chromeAiSupport`.
  Nothing downloads unless `allowDownload: true` is passed from a user tap.
- **transformers.js and Tesseract.js:** `createOnDevice({ transformers, tesseract })` with `removeBackground`
  (MODNet 6.6 MB, BiRefNet lite 115 MB HD opt-in), `transcribe` (Whisper tiny 41 MB), `describeImage`
  (SmolVLM 256M 189 MB opt-in) and `ocr` (Tesseract.js `tessdata_fast`). Call `downloadAdvice(bytes)` to show
  size, suggest Wi-Fi above 50 MB and avoid automatic downloads on 2G or Data Saver.
- **OpenRouter PKCE:** `startOpenRouterConnect(callbackUrl)` and `finishOpenRouterConnect()`.

## Monthly endpoint check

`.github/workflows/probe-endpoints.yml` runs `node scripts/probe-endpoints.ts` on the 1st of each month with
`Origin: https://oriz.in` and dummy keys, and opens a GitHub issue when CORS or reachability changes.

## React (entry `./react`)

```tsx
import { AiNotice, useChat } from '@chirag127/oz-ai/react';

const { messages, send, stop, busy, error, provider } = useChat({ keys: { gemini } });
```

Pair with `@chirag127/ai-settings` for a ready-made settings panel, consent dialog and `<AiAssist>` button.

## License

MIT
