---
type: Reference
description: Decisions behind oz-ai 3.0.0, 4.0.0 and 4.1.0: runtime entries, gpt4free tiers with stale guard, the Node entry, keyless and cookie providers, exclusions and live probes.
tags: [decisions, providers, cors, gpt4free, ollama, node, cli]
generated: { by: claude-code, at: 2026-12-11 }
verified: 2026-12-11
stale_after: 2027-03-11
---

# Decisions

## 4.1.0: one entry per runtime (2026-12-11, owner form answers)

- Owner choices: support userscripts, MV3 extensions, Cloudflare Workers / Deno / Bun and VS Code; one npm
  package `@chirag127/oz-ai` with one entry per runtime; userscripts load it with `@require` from jsDelivr pinned
  to a version; keys and order are shared with the oriz.in settings.
- `src/runtime/client.ts` wraps the Node chain with a pluggable transport (`fetch`) and settings store, so every
  runtime keeps the same chain, stale guard, privacy levels, timeouts and retries.
- `src/runtime/profiles.ts` blocks cookie providers in userscripts and extensions, and local providers (Ollama)
  in Workers. The Anthropic tier sends `anthropic-dangerous-direct-browser-access` only where a browser origin goes.
- Userscript transport `gmFetch` always sends `anonymous: true`, so browser cookies are never attached or read.
- The VS Code entry never imports `vscode`; it takes `context.secrets` and `vscode.workspace` and writes
  settings to the user scope only.
- Workers are tested with Vitest and a mocked `fetch`: Defender blocks `workerd.exe` on the owner's PC.
- `npm run size` and `test/runtimes.test.ts` check a gzip budget per entry and no `node:` imports in the
  browser, userscript, extension and worker bundles.

## 4.0.0: Node entry, CLI and standalone build (2026-12-11, owner form answers)

- Owner choices: runtimes Browser and Node; reverse-engineered providers on by default; keyless gateways
  (g4f.space, Pollinations, GrexLabs) first; publish as `@chirag127/oz-ai`.
- The browser entry `.` keeps its 3.0.0 chain. Shared request and failover code moved to `src/chain.ts`.
- New entry `./node` (`createNodeAiClient`) with `NODE_PROVIDERS` in `src/node/providers.ts`. Order: gateways,
  then keyless providers that passed the probe (`kilo`, `ai-horde`, `g4f-crowllm`), then cookie providers
  (`gemini-web`, `huggingchat`, on only when the user passes a cookie), then BYOK, then `ollama`, then disabled.
- Live probe 2026-12-11 (plain Node fetch, nonce prompts): all 12 keyless Node providers answered fresh.
  `g4f-ollama` (429), `g4f-auto` and `g4f-eaon` (HTML), `g4f-relayrouter` (403), `g4f-qwen` (404) and
  `hf-space-command` (401) failed and are `group: 'disabled'`.
- Excluded for safety or terms: Yqcloud (its backend tells third-party callers to stop), QuillBot and Teach
  Anything (Cloudflare challenge on a plain fetch), Opera Aria (client impersonation), Cloudflare playground,
  Perplexity web, ChatGPT web, DeepSeek web, Duck.ai (challenges, proof of work or impersonation).
- The library never reads files or environment variables. Only the CLI reads `OZ_AI_*` variables.
- The repo now builds standalone with npm, so it no longer depends on the oriz-kit workspace.
- `.github/workflows/release.yml` publishes with npm trusted publishing and provenance, gated on the repo
  variable `NPM_TRUSTED_PUBLISHING == 'true'`.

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
