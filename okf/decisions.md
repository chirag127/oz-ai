---
type: Reference
description: Decisions behind oz-ai 2.0.0: strictly client-side, no AI Worker, BYOK presets and live CORS checks.
tags: [decisions, providers, cors]
generated: { by: claude-code, at: 2026-12-11 }
verified: 2026-12-11
stale_after: 2027-03-11
---

# Decisions

## Strictly client-side, Worker router removed (2026-12-11, grill round 21)

- Removed `src/worker.ts`, `worker-template/` and the `./worker` export. No AI server of our own means zero server cost, zero abuse surface and zero keys to rotate.
- Default order: Pollinations (`text.pollinations.ai/openai`, model `openai`), then on-device (Chrome built-in AI, WebLLM smallest model `SmolLM2-360M-Instruct-q4f16_1-MLC` opt-in download), then the user's own keys (BYOK).
- Opt-in keyless tiers: AI Horde (with `HORDE_NOTICE` warning that volunteers can read prompts) and LLM7. Hidden opt-in: Puter.js.
- BYOK presets: Gemini, OpenRouter (with browser PKCE Connect), Groq, Cohere, Anthropic (`anthropic-dangerous-direct-browser-access: true`), and custom OpenAI-compatible URL. Providers without working CORS (Cerebras error bodies, SambaNova, NVIDIA NIM, GitHub Models, Kilo, Z.ai) stay excluded.
- Package bumped to `2.0.0` (removed `./worker` and `workerUrl`).

## Live endpoint probe (2026-12-11)

`node scripts/probe-endpoints.ts --baseline scripts/endpoints-baseline.json --write` from `Origin: https://oriz.in`:

- `pollinations`, `ai-horde`, `llm7`: preflight CORS true, response CORS true, HTTP 200.
- `puter`: script GET HTTP 200 (loaded via `<script>`, no CORS header needed).
- `gemini`, `openrouter`, `groq`, `cohere`, `anthropic`: preflight CORS true, response CORS true, HTTP 400/401 on dummy key (error body readable in browser).
- `.github/workflows/probe-endpoints.yml` re-runs this probe monthly and opens an issue on any change.
