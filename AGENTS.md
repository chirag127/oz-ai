# oz-ai agent instructions

`@chirag127/oz-ai` (repo `chirag127/oz-ai`) is a small MIT AI client in the OpenAI format. It has a
browser failover chain (entry `.`), React helpers (`./react`) and a pass-through Cloudflare Worker
router (`./worker`).

This repo is a git submodule at `oriz-kit/packages/ai`. It builds inside the oriz-kit pnpm workspace,
with TypeScript, Vitest and Biome from the oriz-kit root. It has no lockfile of its own.

## Commands (run in `packages/ai`)

| Job       | Command                                                          | Healthy output (tail)                       |
| --------- | ---------------------------------------------------------------- | ------------------------------------------- |
| Typecheck | `pnpm typecheck`                                                 | `$ tsc -p tsconfig.json`, exit 0            |
| Test      | `pnpm test`                                                      | `Test Files  3 passed (3)`                  |
| Build     | `pnpm build`                                                     | `dist/` has index, react, worker `.js/.d.ts` |
| Lint      | `../../node_modules/.bin/biome check --config-path=../../biome.json .` | `Checked N files ... No fixes applied.` |
| Worker    | `cd worker-template && ../node_modules/.bin/wrangler deploy --dry-run` | `Total Upload: ... KiB`                |

The root `biome check packages/ai` ignores this folder (it is a submodule), so run Biome from inside it.

## Layout

- `src/core.ts`: types, `OzAiError`, `ProviderError`, the failover rules (`tripFor`, `Breaker`, `withTtfb`).
- `src/sse.ts`: SSE and JSON delta reader.
- `src/client.ts`: `createAiClient`, the tier list, `ChatStream`, `AI_THIRD_PARTY_NOTICE`.
- `src/react.tsx`: `AiNotice`, `useChat`.
- `src/worker.ts`: `createAiRouter`, `EEA_UK_CH`.
- `test/`: Vitest suites with mocked `fetch`. There is no network in tests.
- `worker-template/`: the `oriz-ai` Worker (`wrangler.jsonc`, `src/index.ts`, README with the secrets).

## Rules

- The browser tier order lives only in `createAiClient` (`src/client.ts`), and the Worker order lives only in `upstreams()` (`src/worker.ts`).
- Use only documented, legitimate requests. No reverse-engineered providers, no bot-check bypass, no spoofed headers.
- The Worker must stay a pure pass-through: never parse or re-encode the upstream stream (Workers Free has a 10 ms CPU limit).
- Never log prompts or keys. No keys in code. Worker keys are Wrangler secrets.
- Keep the core small (about 300 lines of logic). Do not add runtime dependencies.
- Never publish to npm from an agent session. Deploy only to `*.workers.dev`.
- Bug fixes: add a failing test in `test/` first.

## Knowledge

Durable notes live in `okf/` (OKF v0.3). Start at [okf/index.md](okf/index.md).
