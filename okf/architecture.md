---
type: Architecture
description: How oz-ai builds its provider chain and fails over across providers and models.
tags: [architecture, failover, providers]
generated: { by: claude-code, at: 2026-12-10 }
sources:
  - id: index
    resource: src/index.ts
    title: oz-ai source (providers, withFailover)
---

# Architecture: provider failover

All logic lives in `src/index.ts`[^index]. Pure payload helpers live in
`src/payload.ts`.

## Provider chain (`providers()`)

Built lazily once and cached. Order depends on the environment
(`IS_BROWSER = typeof window !== 'undefined'`):

- Node: `keyless-ai` (`@chirag127/keyless-ai`, text only), then
  `pollinations-direct` (raw `fetch` to `text.pollinations.ai/openai`), then
  the g4f.dev CDN providers.
- Browser: `keyless-ai` is skipped (its hosts are CORS-blocked or 404). The
  chain leads with the g4f.dev CDN providers and ends with
  `pollinations-direct`.
- g4f.dev CDN providers, in order: `g4f` (bare `Client`, model `auto`),
  `Puter`, `PollinationsAI`, `g4f.space/pollinations`, `g4f.space/groq`,
  `g4f.space/gemini`, `llm7`, `DeepInfra`.
- The CDN client is imported from `https://g4f.dev/dist/js/client.js` with a
  6 s cap; failure or timeout just drops those providers.
- `setProviders(list | null)` overrides or resets the chain (used by tests).

## Failover (`withFailover()`)

- Each provider gets `MAX_RETRIES = 2` attempts with backoff `2^n * 300` ms.
- Each attempt is capped by `OZ_AI_ATTEMPT_TIMEOUT_MS` (default 30000).
- HTTP 401, 402 and 403 from the direct provider are marked permanent and skip
  further retries on that provider.
- If no model was pinned and every provider fails, it cycles every model id
  from `models.list()` across all providers before throwing `OzAiError`.
- Streaming: the direct provider parses SSE with an idle watchdog
  (`OZ_AI_STREAM_IDLE_TIMEOUT_MS`, default 30000) and a 12 s connect timeout.
- The direct provider folds `system` messages into the first user message,
  because the Pollinations free tier stalls on system turns.
- `listModels()` never throws; it returns `[]` on total failure.

[^index]: `src/index.ts`, read 2026-12-10.
