---
type: Reference
description: Decisions behind oz-ai 0.4.0 and the live provider checks from 2026-12-10.
tags: [decisions, providers]
generated: { by: claude-code, at: 2026-12-10 }
verified: 2026-12-10
stale_after: 2027-03-10
---

# Decisions

## Own adapter instead of a framework (2026-12-10)

- The owner chose an own small MIT adapter in grill round 19 (f5) and dropped g4f in round 15 (ai1).
- The reason is size and CPU. The AI SDK with fallback is about 190 KB gzip and used 31 to 53 ms of CPU per
  streamed request in a Node test. Workers Free allows 10 ms. A pass-through router uses close to 0 ms.
- g4f.dev proxies now return 402 "No cake credits". Reverse-engineered providers need bot-check bypasses,
  so they are not used.
- The package name stays `@chirag127/oz-ai` (owner instruction). Version 0.4.0 replaces the 0.3.x g4f API.

## Live checks (2026-12-10)

- AI Horde `oai.aihorde.net/v1` with key `0000000000`: 200, SSE, about 3 s to the first byte. 22 models.
- Pollinations `text.pollinations.ai/openai`: 200, SSE.
- Gemini OpenAI endpoint: `gemini-3.5-flash-lite` and `gemini-2.5-flash-lite` gave 200 with SSE.
  `gemini-4-hydrogen` and `gemini-flash-latest` gave 503 "high demand". The default model is
  `gemini-3.5-flash-lite`.
- Groq: the key in the workspace `.env` returned 401 "Invalid API Key". OpenRouter returned 401
  "User not found". The router turns both off for the day until the keys are replaced.
- The `oriz-ai` preview Worker on workers.dev streamed a Gemini answer with status 200.
