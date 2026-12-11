# oz-ai agent instructions

`@chirag127/oz-ai` (repo `chirag127/oz-ai`) is an MIT AI client in the OpenAI format with no server of ours.
One npm package, one entry per runtime: `.` (browser chain), `./node` (Node chain and the `oz-ai` CLI),
`./userscript` (plus the IIFE `dist/oz-ai.userscript.js`, global `ozAi`), `./extension` (MV3), `./worker`
(Cloudflare Workers, Deno, Bun) and `./vscode`. The runtime entries reuse the Node chain through
`src/runtime/client.ts` with a pluggable transport and settings store.

Since 4.0.0 the repo builds on its own with npm (`package-lock.json`). It no longer needs the oriz-kit workspace.

## Commands (run in the repo root)

| Job       | Command              | Healthy output (tail)                         |
| --------- | -------------------- | --------------------------------------------- |
| Install   | `npm ci`             | `added N packages`                            |
| Typecheck | `npm run typecheck`  | `tsc -p tsconfig.json`, exit 0                |
| Lint      | `npm run lint`       | `Checked N files ... No fixes applied.`       |
| Test      | `npm test`           | `Test Files  7 passed (7)`                    |
| Build     | `npm run build`      | `built dist/oz-ai.userscript.js`              |
| Size      | `npm run size`       | One line per entry, none marked `OVER`        |
| Live probe | `npm run probe:live` | A table of Node providers (network, not a test) |
| CORS probe | `npm run probe`     | Browser endpoints with preflight and response CORS |

## Layout

- `src/core.ts`: types, errors, failover rules, `Breaker`, `SeenIds`.
- `src/chain.ts`: `ChatRequest`, `Privacy`, `post`, `failover`, `ChatStream`, `freshnessCheck` (shared by both entries).
- `src/providers.ts`, `src/client.ts`: the browser catalog and `createAiClient`.
- `src/node/providers.ts`: `NODE_PROVIDERS` (order, group, mayLog, termsNotice, timeouts, probe results).
- `src/node/client.ts`: `createNodeAiClient`, `nodeBlocker`, `nodeProviderStatus`.
- `src/node/gemini-web.ts`, `src/node/huggingchat.ts`: web-app providers that use the user's own pasted cookie.
- `src/node/cli.ts`, `src/node/bin.ts`: the `oz-ai` CLI. `src/env.ts`: `configFromEnv` (CLI and Worker `env`).
- `src/runtime/`: `profiles.ts` (which providers run where, `@connect` hosts, `host_permissions`), `client.ts`
  (`createRuntimeClient`), `store.ts` (shared settings, `importFromOriz`), `bridge.ts` (oriz.in bridge).
- `src/userscript/`, `src/extension/`, `src/worker/`, `src/vscode/`: one entry per runtime.
- `scripts/bundles.ts`: builds the userscript IIFE and checks the gzip budget of every entry.
- `examples/`: a minimal userscript, MV3 extension, Worker, Deno and Bun script, and VS Code command.
- `scripts/probe.ts`: live Node probe. `scripts/probe-endpoints.ts`: monthly browser CORS probe.
- `.github/workflows/release.yml`: npm trusted publishing, gated on the repo variable `NPM_TRUSTED_PUBLISHING`.

## Rules

- No server or proxy of our own.
- Only plain HTTPS requests. No CAPTCHA or Turnstile solving, no anti-bot or fingerprint evasion, no spoofed
  user agents, no headless browsers, no cookie harvesting. Cookies and keys come only from the user's config.
- The library never reads files or environment variables for keys. Only the CLI reads `OZ_AI_*` variables.
- Every Node provider has a `termsNotice` and a `mayLog` flag. Providers that fail the probe stay in the
  catalog as `group: 'disabled'` with a reason.
- Keep the browser, userscript, extension and worker entries free of `node:` imports (`npm run size` checks it).
- Never import the `vscode` module: the VS Code entry takes `context.secrets` and `vscode.workspace` as arguments.
- Do not run `wrangler dev`, miniflare or workerd on the owner's Windows PC (Defender blocks workerd.exe). Test
  the Worker entry with Vitest and a mocked `fetch`.
- Keys cross from oriz.in into another runtime only when the record has `shareKeys: true`.
- Never log prompts, keys or cookies. No keys in code.
- Do not add runtime dependencies.
- Tests never hit the network (mock `fetch`).
- Never publish to npm from an agent session.
- Bug fixes: add a failing test in `test/` first.

## Knowledge

Durable notes live in `okf/` (OKF v0.3). Start at [okf/index.md](okf/index.md).
