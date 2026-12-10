---
type: Architecture
description: How oz-ai orders its browser tiers and Worker upstreams and how it fails over between them.
tags: [architecture, failover, providers, worker]
generated: { by: claude-code, at: 2026-12-10 }
sources:
  - id: client
    resource: src/client.ts
    title: Browser client
  - id: worker
    resource: src/worker.ts
    title: Worker router
  - id: core
    resource: src/core.ts
    title: Failover rules
---

# Architecture: provider chains

## Browser chain (`createAiClient`)

The tiers are defined in `src/client.ts`[^client], in this order:

1. `chrome-ai`: the `LanguageModel` global (Prompt API). Used only when `availability()` returns `available`
   and the request has no tools.
2. `ai-horde`: `oai.aihorde.net/v1` with the anonymous key `0000000000`. The model is picked from
   `/v1/models` (cached per client) by `pickHordeModel`, because `auto` returns 404.
3. `pollinations`: `text.pollinations.ai/openai`. Its per-IP 402 `FREE_LIMIT` is mapped to a 45 s cooldown.
4. `puter`: opt-in. The script `js.puter.com/v2/` is added only when the chain reaches this tier.
5. `worker`: `<workerUrl>/ai/chat`.
6. `webllm`: opt-in. It loads `@mlc-ai/web-llm` with a dynamic import, or through a loader function.

A tier that cannot run here (no API, model not ready, tools set) is skipped without tripping the breaker.

## Worker router (`createAiRouter`)

The upstreams are built in `upstreams()` in `src/worker.ts`[^worker], in this order: Gemini (skipped for the
`EEA_UK_CH` countries), Groq, OpenRouter `:free`, then Workers AI (binding, or the REST endpoint as a
fallback). The router returns `new Response(upstream.body)` without reading the stream. Guards run before
any upstream call: CORS allowlist, 405/404, per-IP limit, body size, JSON shape.

With the optional D1 binding `DB`, the router reads the `ai_usage` rows for the UTC day once per request,
skips providers with `off = 1` (`day-off`) or a `count` at its `DAILY_LIMITS` value (`limit`), adds 1 to
`count` after each answer, and sets `off = 1` after 401, 402 or 403. D1 errors are swallowed and shown as
`d1=error` in `x-oz-ai-skipped`; the in-isolate breaker still applies.

## Failover rules (`src/core.ts`)

`tripFor`[^core] maps a status code to an action:

- 401, 402 and 403: the provider is off for the rest of the UTC day.
- 429: a cooldown for `Retry-After` (60 s by default, 24 h at most).
- Anything else (5xx, network error, 15 s with no first byte from `withTtfb`): try the next provider, with
  no cooldown.

`Breaker` keeps cooldowns in memory and the day flags in memory plus optional `sessionStorage`.
After the first delta, the chain is locked to that provider, and a later failure throws `OzAiError` with
`partial: true`.

## Notice

`AI_THIRD_PARTY_NOTICE` and `<AiNotice />` tell users that prompts go to third-party AI services and that
they should not enter private data.

[^client]: `src/client.ts`, written 2026-12-10.
[^worker]: `src/worker.ts`, written 2026-12-10.
[^core]: `src/core.ts`, written 2026-12-10.
