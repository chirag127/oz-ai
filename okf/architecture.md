---
type: Architecture
description: How oz-ai 2.0.0 orders its client-side tiers, enforces the local privacy floor, and runs on-device models.
tags: [architecture, failover, providers, byok, on-device]
generated: { by: claude-code, at: 2026-12-11 }
verified: 2026-12-11
sources:
  - id: providers
    resource: src/providers.ts
    title: Provider catalog
  - id: client
    resource: src/client.ts
    title: Browser client
  - id: ondevice
    resource: src/ondevice.ts
    title: On-device model helpers
  - id: core
    resource: src/core.ts
    title: Failover rules
---

# Architecture: client-side chain and on-device helpers

## Default chain (`src/providers.ts`, `src/client.ts`)

Every call runs straight from the browser[^providers][^client]. The user can reorder all providers and toggle each one on or off via `ChainConfig`. Default order:

1. `pollinations`: `text.pollinations.ai/openai`, model `openai`. Its 1-reply-per-45-s 402 `FREE_LIMIT` becomes a 45 s cooldown.
2. `chrome-ai`: Chrome `LanguageModel` (desktop only), used only when `availability()` is `available` and the text has no Indic/Arabic script.
3. `webllm`: smallest model `SmolLM2-360M-Instruct-q4f16_1-MLC` (~207 MB). Never downloads during a chat; answers only when `hasModelInCache` is true.
4. BYOK tiers (skipped when no key is set): `gemini`, `openrouter` (with PKCE Connect in `src/openrouter.ts`), `groq`, `cohere`, `anthropic` (Messages API with `anthropic-dangerous-direct-browser-access: true`), and `custom` (needs both key and URL).
5. Opt-in keyless tiers (off by default): `ai-horde` (anonymous key `0000000000`, notice that volunteers can read prompts) and `llm7` (`api.llm7.io/v1`, model `gpt-oss:20b`).
6. Hidden opt-in: `puter` (`js.puter.com/v2/`, loaded lazily only when enabled and reached).

## Privacy floor and English replies

- `privacy: 'local'` restricts the chain to tiers marked `local: true` (`chrome-ai`, `webllm`).
- `withEnglish()` adds `ENGLISH_INSTRUCTION` unless `english: false`.

## On-device helpers (`src/chrome.ts`, `src/ondevice.ts`)

- Chrome helpers (`chromeTranslate`, `chromeSummarize`, `chromeDetectLanguage`) return `undefined` unless the model is ready (or `allowDownload: true` is passed on a tap).
- `createOnDevice`[^ondevice] wraps `@huggingface/transformers` (MODNet 6.6 MB, BiRefNet lite 115 MB HD opt-in, Whisper tiny 41 MB, SmolVLM 256M 189 MB opt-in) and `tesseract.js` OCR (`tessdata_fast`). Models load from the Hugging Face CDN only after `download()` is called from a tap; `downloadAdvice()` formats the size, adds a Wi-Fi hint above 50 MB and sets `autoAllowed: false` on 2G or Data Saver.

## Failover rules (`src/core.ts`)

`tripFor`[^core] turns 401/402/403 into a UTC-day skip (cleared by `configure()` when a key changes), 429 into a `Retry-After` or 60 s cooldown, and 5xx / network error / 15 s TTFB timeout into an immediate move to the next provider. A failure after the first token throws `OzAiError` with `partial: true`.

[^providers]: `src/providers.ts`, written 2026-12-11.
[^client]: `src/client.ts`, written 2026-12-11.
[^ondevice]: `src/ondevice.ts`, written 2026-12-11.
[^core]: `src/core.ts`, updated 2026-12-11.
