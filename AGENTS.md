# oz-ai agent instructions

`@chirag127/oz-ai` (repo `chirag127/oz-ai`) is one keyless, framework-agnostic
TypeScript AI client for the oriz fleet. It exports `chat`, `complete`,
`vision`, `image`, `listModels` and `setProviders`, with streaming,
`AbortSignal` support and multi-provider failover. It throws `OzAiError` only
after every provider fails.

This repo is a nested submodule at `oriz-kit/packages/ai`, but it is its own
Git repo with its own npm (`package-lock.json`) setup.

## Commands

| Job     | Command         | Healthy output (tail)                                   |
| ------- | --------------- | ------------------------------------------------------- |
| Install | `npm ci`        | `added N packages ...`                                  |
| Build   | `npm run build` | `DTS ... Build success in ...ms` and `dist\index.d.ts`  |
| Test    | `npm test`      | `Test Files  2 passed (2)` / `Tests  19 passed (19)`    |

There is no lint or typecheck script and no CI workflow yet (only
`.github/dependabot.yml`). The tsup build runs the declaration build, which
type-checks `src/` with `strict: true`.

## Layout

- `src/index.ts`: provider chain (`providers()`), `withFailover()`, public API.
- `src/payload.ts`: pure helpers (`buildPayload`, `extractContent`,
  `extractDelta`, `extractImageUrl`, `modelId`).
- `src/keyless-ai.d.ts`: types for `@chirag127/keyless-ai`.
- `src/*.test.ts`: vitest suites (co-located; `vitest.config.ts` pins the
  include so they run).
- `tsup.config.ts`: ESM build to `dist/`, `@gpt4free/g4f.dev` external.
- `docs/index.html`: GitHub Pages landing page.

## Rules

- ESM only (`"type": "module"`). Keep it framework-agnostic and browser-safe.
- The provider strategy lives only in `providers()` in `src/index.ts`. Change
  order there, never in consuming sites.
- The g4f.dev client loads from the CDN URL at runtime, time-boxed. Do not
  replace it with a bare `@gpt4free/g4f.dev` import (bundlers cannot resolve it).
- No API keys or secrets in code. The chain must stay keyless.
- Never publish to npm from an agent session.
- Bug fixes: add a failing test in `src/*.test.ts` first.

## Knowledge

Durable notes live in `okf/` (OKF v0.3). Start at [okf/index.md](okf/index.md).
