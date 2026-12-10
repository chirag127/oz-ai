---
type: Reference
description: Decisions behind oz-ai 3.0.0: gpt4free plain-fetch tier with stale guard, GrexLabs, local Ollama, per-tier timeouts/retries and live CORS checks.
tags: [decisions, providers, cors, gpt4free, ollama]
generated: { by: claude-code, at: 2026-12-11 }
verified: 2026-12-11
stale_after: 2027-03-11
---

# Decisions

## Chain 3.0.0: gpt4free, GrexLabs, local Ollama and per-tier controls (2026-12-11, round 21 addenda 1 to 3)

- Default chain order: `g4f` (`g4f.space/v1` `auto` stream) -> `g4f-oss` (`g4f.space/v1` `openai/gpt-oss-120b` non-stream) -> `g4f-nvidia` -> `g4f-groq` -> `g4f-community` -> `pollinations` -> `grexlabs` -> `chrome-ai` -> `webllm` -> BYOK (`gemini`, `openrouter`, `groq`, `cohere`, `anthropic`, `custom`).
- All gpt4free calls use plain `fetch` directly: the upstream library is GPL and sleeps 10 s between requests on one instance. Non-stream `auto` is forbidden because `g4f.space` caches it by a normalized prompt.
- Stale-reply guard checks `created < requestStart - 60 s` and a 64-id `SeenIds` LRU before yielding any delta, retrying once with `stream: true` or explicit `openai/gpt-oss-120b` before falling to the next tier.
- GrexLabs (`api.grexlabs.in/v1`, key `anonymous`, model `auto:free`) is on by default with a prompt-logging notice and `mayLog: true` (skipped under `privacy: 'no-log'` and `'local'`).
- Ollama (`http://localhost:11434`, `OLLAMA_ORIGINS=https://oriz.in`) is opt-in and never probed automatically, avoiding unwanted browser local-network permission prompts.
- Per-tier `timeouts` and `retries` (default 1 retry on transient 5xx/network/timeout errors) added to `ChainConfig`.
- Bumped to `3.0.0` because the default chain order and default retry count changed.

## Strictly client-side, Worker router removed (2026-12-11, grill round 21)

- Removed `src/worker.ts`, `worker-template/` and the `./worker` export. No AI server of our own means zero server cost, zero abuse surface and zero keys to rotate.

## Live endpoint probe (2026-12-11)

`node scripts/probe-endpoints.ts --baseline scripts/endpoints-baseline.json --write` from `Origin: https://oriz.in`:

- `pollinations`, `g4f`, `g4f-nvidia`, `g4f-groq`, `g4f-community`, `grexlabs`, `ai-horde`, `llm7`: preflight CORS true, response CORS true, HTTP 200.
- `puter`: script GET HTTP 200 (loaded via `<script>`, no CORS header needed).
- `gemini`, `openrouter`, `groq`, `cohere`, `anthropic`: preflight CORS true, response CORS true, HTTP 400/401 on dummy key (error body readable in browser).
- `.github/workflows/probe-endpoints.yml` re-runs this probe monthly and opens an issue on any change.
