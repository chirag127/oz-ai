---
type: Reference
description: Typecheck, test, build, lint and deploy commands for oz-ai with healthy output.
tags: [commands, build, test, deploy]
generated: { by: claude-code, at: 2026-12-10 }
sources:
  - id: pkg
    resource: package.json
    title: oz-ai package scripts
---

# Commands

The scripts come from `package.json`[^pkg]. Run them in `packages/ai` inside the oriz-kit workspace.
The healthy output below was seen on 2026-12-10 with Node 26.

| Job       | Command                                                                 | Healthy output (tail)                    |
| --------- | ----------------------------------------------------------------------- | ---------------------------------------- |
| Typecheck | `pnpm typecheck`                                                        | `$ tsc -p tsconfig.json`, exit 0         |
| Test      | `pnpm test`                                                             | `Test Files  3 passed (3)`               |
| Build     | `pnpm build`                                                            | `dist/` with `index`, `react`, `worker`  |
| Lint      | `../../node_modules/.bin/biome check --config-path=../../biome.json .`  | `No fixes applied.`                      |
| Dry run   | `cd worker-template && ../node_modules/.bin/wrangler deploy --dry-run`  | `Total Upload: 8.78 KiB / gzip: 3.29 KiB` |

- Install dependencies from the oriz-kit root (pnpm workspace). This package has no lockfile of its own.
- `wrangler` is a devDependency pinned at an exact version. Deploys go only to `*.workers.dev`.
- Secrets for the Worker: `GEMINI_API_KEY`, `GROQ_API_KEY`, `OPENROUTER_API_KEY` (`wrangler secret put`).

[^pkg]: `package.json` scripts, read 2026-12-10.
