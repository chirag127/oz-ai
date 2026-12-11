---
type: Reference
description: Install, typecheck, lint, test, build, size and probe commands for oz-ai 4.1.0 (standalone npm repo).
tags: [commands, build, test, probe]
generated: { by: claude-code, at: 2026-12-11 }
verified: 2026-12-11
sources:
  - id: pkg
    resource: package.json
    title: oz-ai package scripts
---

# Commands

Run in the repo root. Since 4.0.0 the repo builds on its own with npm and `package-lock.json`[^pkg].

| Job        | Command              | Healthy output (tail)                              |
| ---------- | -------------------- | -------------------------------------------------- |
| Install    | `npm ci`             | `added N packages`                                 |
| Typecheck  | `npm run typecheck`  | `tsc -p tsconfig.json`, exit 0                     |
| Lint       | `npm run lint`       | `Checked N files ... No fixes applied.`            |
| Test       | `npm test`           | `Test Files  7 passed (7)`                         |
| Build      | `npm run build`      | `built dist/oz-ai.userscript.js`                   |
| Size       | `npm run size`       | One line per entry, none marked `OVER`             |
| Live probe | `npm run probe:live` | A table of Node providers (network, not a test)    |
| CORS probe | `npm run probe`      | Browser endpoints with preflight and response CORS |

[^pkg]: `package.json`, updated 2026-12-11.
