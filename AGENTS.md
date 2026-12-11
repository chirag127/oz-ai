# oz-ai agent instructions

`@chirag127/oz-ai` (repo `chirag127/oz-ai`) is an MIT AI client in the OpenAI format with no server of ours.
Entry `.` is the browser chain. Entry `./node` is the Node chain and the `oz-ai` CLI.

Since 4.0.0 the repo builds on its own with npm (`package-lock.json`). It no longer needs the oriz-kit workspace.

## Commands (run in the repo root)

| Job       | Command              | Healthy output (tail)                         |
| --------- | -------------------- | --------------------------------------------- |
| Install   | `npm ci`             | `added N packages`                            |
| Typecheck | `npm run typecheck`  | `tsc -p tsconfig.json`, exit 0                |
| Lint      | `npm run lint`       | `Checked N files ... No fixes applied.`       |
| Test      | `npm test`           | `Test Files  5 passed (5)`                    |
| Build     | `npm run build`      | `dist/` and `dist/node/` with `.js` and `.d.ts` |
| Live probe | `npm run probe:live` | A table of Node providers (network, not a test) |
| CORS probe | `npm run probe`     | Browser endpoints with preflight and response CORS |

## Layout

- `src/core.ts`: types, errors, failover rules, `Breaker`, `SeenIds`.
- `src/chain.ts`: `ChatRequest`, `Privacy`, `post`, `failover`, `ChatStream`, `freshnessCheck` (shared by both entries).
- `src/providers.ts`, `src/client.ts`: the browser catalog and `createAiClient`.
- `src/node/providers.ts`: `NODE_PROVIDERS` (order, group, mayLog, termsNotice, timeouts, probe results).
- `src/node/client.ts`: `createNodeAiClient`, `nodeBlocker`, `nodeProviderStatus`.
- `src/node/gemini-web.ts`, `src/node/huggingchat.ts`: web-app providers that use the user's own pasted cookie.
- `src/node/cli.ts`, `src/node/bin.ts`: the `oz-ai` CLI.
- `scripts/probe.ts`: live Node probe. `scripts/probe-endpoints.ts`: monthly browser CORS probe.
- `.github/workflows/release.yml`: npm trusted publishing, gated on the repo variable `NPM_TRUSTED_PUBLISHING`.

## Rules

- No server or proxy of our own.
- Only plain HTTPS requests. No CAPTCHA or Turnstile solving, no anti-bot or fingerprint evasion, no spoofed
  user agents, no headless browsers, no cookie harvesting. Cookies and keys come only from the user's config.
- The library never reads files or environment variables for keys. Only the CLI reads `OZ_AI_*` variables.
- Every Node provider has a `termsNotice` and a `mayLog` flag. Providers that fail the probe stay in the
  catalog as `group: 'disabled'` with a reason.
- Keep the browser entry free of `node:` imports.
- Never log prompts, keys or cookies. No keys in code.
- Do not add runtime dependencies.
- Tests never hit the network (mock `fetch`).
- Never publish to npm from an agent session.
- Bug fixes: add a failing test in `test/` first.

## Knowledge

Durable notes live in `okf/` (OKF v0.3). Start at [okf/index.md](okf/index.md).
