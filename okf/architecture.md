---
type: Architecture
description: How oz-ai 3.0.0 orders its client-side tiers, guards against stale g4f replies, enforces privacy floors and runs on-device models.
tags: [architecture, failover, providers, gpt4free, byok, on-device, ollama]
generated: { by: claude-code, at: 2026-12-11 }
verified: 2026-12-11
sources:
  - id: providers
    resource: src/providers.ts
    title: Provider catalog
  - id: client
    resource: src/client.ts
    title: Browser client
  - id: models
    resource: src/models.ts
    title: Model list and Ollama probe helpers
  - id: ondevice
    resource: src/ondevice.ts
    title: On-device model helpers
  - id: core
    resource: src/core.ts
    title: Failover rules and stale-reply guard
---

# Architecture: client-side chain and on-device helpers

## Default chain (`src/providers.ts`, `src/client.ts`)

Every call runs straight from the browser via plain `fetch` (no GPL g4f client bundled)[^providers][^client]. The user can reorder all providers, toggle each on or off, pick models, and set per-tier timeouts and retries via `ChainConfig`. Default order:

1. gpt4free group (`g4f` on `g4f.space/v1` model `auto` with `stream: true`, `g4f-oss` on `g4f.space/v1` model `openai/gpt-oss-120b` non-stream, `g4f-nvidia` on `g4f.space/api/nvidia`, `g4f-groq` on `g4f.space/api/groq`, `g4f-community` on `g4f.space/api/community`). Non-stream `auto` is never sent.
2. `pollinations`: `text.pollinations.ai/openai`, model `openai`. Its 1-reply-per-45-s 402 `FREE_LIMIT` becomes a 45 s cooldown.
3. `grexlabs`: `api.grexlabs.in/v1`, key `anonymous`, model `auto:free`. Marked `mayLog: true`.
4. `chrome-ai` and `webllm` (on-device; `webllm` never downloads during chat).
5. BYOK tiers (skipped when no key is set): `gemini`, `openrouter` (with PKCE Connect in `src/openrouter.ts`), `groq`, `cohere`, `anthropic` (Messages API with `anthropic-dangerous-direct-browser-access: true`), and `custom` (needs both key and URL).
6. Opt-in tiers (off by default): `ai-horde` (anonymous key `0000000000`, `mayLog: true`), `llm7` (`api.llm7.io/v1`), `ollama` (local server at `http://localhost:11434`, `local: true`, never probed without a Connect click).
7. Hidden opt-in: `puter` (`js.puter.com/v2/`, loaded lazily only when enabled and reached).

## Stale-reply guard (`src/core.ts`, `src/sse.ts`, `src/client.ts`)

Every g4f.space call inspects response `id` and `created` before yielding any delta[^core][^client]. A reply is rejected with `StaleReplyError` if `created < requestStart - 60 s` or `id` was already seen in a 64-entry `SeenIds` LRU. On stale, the tier retries once with `stream: true` or explicit `openai/gpt-oss-120b`, then falls to the next tier.

## Privacy floor and English replies

- `privacy: 'local'` restricts the chain to `local: true` tiers (`chrome-ai`, `webllm`, `ollama`).
- `privacy: 'no-log'` skips `mayLog: true` tiers (`g4f*`, `grexlabs`, `ai-horde`).
- `withEnglish()` adds `ENGLISH_INSTRUCTION` unless `english: false`.

## Model lists and Ollama probe (`src/models.ts`)

- `fetchProviderModels(id, opts)` fetches `/models` where CORS allows, filtering GrexLabs to `:free` models and falling back to defaults when a BYOK key is absent or a fetch fails[^models].
- `probeOllama(url)` queries `/api/tags` (fallback `/v1/models`) only when triggered by a user Connect click.

## On-device helpers (`src/chrome.ts`, `src/ondevice.ts`)

- Chrome helpers (`chromeTranslate`, `chromeSummarize`, `chromeDetectLanguage`) return `undefined` unless the model is ready (or `allowDownload: true` is passed on a tap).
- `createOnDevice`[^ondevice] wraps `@huggingface/transformers` (MODNet 6.6 MB, BiRefNet lite 115 MB HD opt-in, Whisper tiny 41 MB, SmolVLM 256M 189 MB opt-in) and `tesseract.js` OCR (`tessdata_fast`).

## Failover rules (`src/core.ts`)

`tripFor`[^core] turns 401/402/403 into a UTC-day skip (402 on a g4f tier skips the whole `gpt4free` group; editing a BYOK key lifts its flag), 429 into a `Retry-After` or 60 s cooldown, and 5xx / network error / TTFB timeout into up to `retries[id]` (default 1) retries before moving on. A failure after the first token throws `OzAiError` with `partial: true`.

[^providers]: `src/providers.ts`, updated 2026-12-11.
[^client]: `src/client.ts`, updated 2026-12-11.
[^models]: `src/models.ts`, written 2026-12-11.
[^ondevice]: `src/ondevice.ts`, written 2026-12-11.
[^core]: `src/core.ts`, updated 2026-12-11.
