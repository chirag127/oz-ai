---
type: Reference
description: Install, build and test commands for oz-ai with healthy output.
tags: [commands, build, test]
generated: { by: claude-code, at: 2026-12-10 }
sources:
  - id: pkg
    resource: package.json
    title: oz-ai package scripts
---

# Commands

Scripts come from `package.json`[^pkg]. Healthy output was observed on
2026-12-10 with Node 26.

| Job     | Command         | Healthy output (tail)                                  |
| ------- | --------------- | ------------------------------------------------------ |
| Install | `npm ci`        | `added N packages ...`                                 |
| Build   | `npm run build` | `ESM dist\index.js 11.06 KB`, `DTS ... Build success`  |
| Test    | `npm test`      | `Test Files  2 passed (2)`, `Tests  19 passed (19)`    |

- Build uses tsup (`tsup.config.ts`): ESM only, `dts: true`, `clean: true`,
  `@gpt4free/g4f.dev` kept external.
- Tests use vitest (`vitest.config.ts`), including `src/**/*.test.ts` and
  `tests/**/*.test.ts`. Suites: `failover.test.ts`, `payload.test.ts`.
- There is no lint script, no typecheck script and no CI workflow. Only
  Dependabot (`.github/dependabot.yml`, weekly npm and actions) is set up.

[^pkg]: `package.json` scripts `build` and `test`, read 2026-12-10.
