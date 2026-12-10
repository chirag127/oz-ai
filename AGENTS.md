# oz-ai agent instructions

`@chirag127/oz-ai` (repo `chirag127/oz-ai`) is a strictly client-side MIT AI client in the OpenAI format.
There is no server and no Worker router.

This repo is a git submodule at `oriz-kit/packages/ai`. It builds inside the oriz-kit pnpm workspace,
with TypeScript, Vitest and Biome from the oriz-kit root. It has no lockfile of its own.

## Commands (run in `packages/ai`)

| Job       | Command                                                                | Healthy output (tail)                     |
| --------- | ---------------------------------------------------------------------- | ----------------------------------------- |
| Typecheck | `pnpm typecheck`                                                       | `$ tsc -p tsconfig.json`, exit 0          |
| Test      | `pnpm test`                                                            | `Test Files  3 passed (3)`                |
| Build     | `pnpm build`                                                           | `dist/` has index, react, helpers `.js/.d.ts` |
| Lint      | `../../node_modules/.bin/biome check --config-path=../../biome.json .` | `Checked N files ... No fixes applied.`   |
| Probe     | `pnpm probe`                                                           | 9 endpoints with preflight/response CORS  |

The root `biome check packages/ai` ignores this folder (it is a submodule), so run Biome from inside it.

## Layout

- `src/core.ts`: types, `OzAiError`, `ProviderError`, failover rules (`tripFor`, `Breaker`, `withTtfb`).
- `src/providers.ts`: `PROVIDERS`, `DEFAULT_ORDER`, URLs, default models and notices.
- `src/sse.ts`: OpenAI SSE/JSON, Anthropic Messages SSE/JSON and text-stream readers.
- `src/client.ts`: `createAiClient`, `ChatStream`, `privacy: 'local'`, `withEnglish`, `AI_THIRD_PARTY_NOTICE`.
- `src/chrome.ts`: `chromeTranslate`, `chromeSummarize`, `chromeDetectLanguage`, `chromeAiSupport`.
- `src/ondevice.ts`: `createOnDevice` (MODNet, BiRefNet-lite, Whisper tiny, SmolVLM, Tesseract OCR), `downloadAdvice`.
- `src/openrouter.ts`: OpenRouter OAuth PKCE `startOpenRouterConnect` and `finishOpenRouterConnect`.
- `src/react.tsx`: `AiNotice`, `useChat`.
- `scripts/probe-endpoints.ts` and `scripts/endpoints-baseline.json`: monthly endpoint CORS probe.
- `.github/workflows/probe-endpoints.yml`: monthly GitHub Action that opens an issue on change.
- `test/`: Vitest suites with mocked `fetch`. No network in tests.

## Rules

- Strictly client-side: no server or Worker router of our own.
- Provider order defaults live in `src/providers.ts`; tier implementations live in `src/client.ts`.
- Use only documented, legitimate requests. No reverse-engineered providers, no bot-check bypass, no spoofed headers.
- Never log prompts or keys. No keys in code.
- Never download an on-device model without a user tap, and never automatically on 2G or Data Saver.
- Do not add runtime dependencies.
- Never publish to npm from an agent session.
- Bug fixes: add a failing test in `test/` first.

## Knowledge

Durable notes live in `okf/` (OKF v0.3). Start at [okf/index.md](okf/index.md).
