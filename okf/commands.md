---
type: Reference
description: Typecheck, test, build, lint and endpoint probe commands for oz-ai 2.0.0.
tags: [commands, build, test, probe]
generated: { by: claude-code, at: 2026-12-11 }
verified: 2026-12-11
sources:
  - id: pkg
    resource: package.json
    title: oz-ai package scripts
---

# Commands

Run in `packages/ai` inside the `oriz-kit` pnpm workspace[^pkg].

| Job       | Command                                                                | Healthy output (tail)                       |
| --------- | ---------------------------------------------------------------------- | ------------------------------------------- |
| Typecheck | `pnpm typecheck`                                                       | `$ tsc -p tsconfig.json`, exit 0            |
| Test      | `pnpm test`                                                            | `Test Files  3 passed (3)`                  |
| Build     | `pnpm build`                                                           | `dist/` with index, react and helper files  |
| Lint      | `../../node_modules/.bin/biome check --config-path=../../biome.json .` | `Checked N files ... No fixes applied.`     |
| Probe     | `pnpm probe`                                                           | 9 endpoints with preflight/response CORS    |

[^pkg]: `package.json`, updated 2026-12-11.
