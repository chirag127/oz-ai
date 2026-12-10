# oriz-ai Worker template

A Cloudflare Worker that serves `POST /ai/chat` with `createAiRouter` from `@chirag127/oz-ai/worker`.
It passes the upstream answer through unchanged, so it fits the Workers Free 10 ms CPU limit.

## Provider order

1. Gemini (OpenAI-compatible endpoint). Skipped for visitors in the EU, EEA, UK and Switzerland.
2. Groq.
3. OpenRouter, a `:free` model.
4. Workers AI, through the `AI` binding.

A provider is skipped for the rest of the UTC day after 401, 402 or 403. After 429 it cools down for the
`Retry-After` time (60 s by default). After 5xx, a network error or no first byte within 15 s, the next
provider is tried. The state lives in the isolate memory only.

## Secrets

Set each one with `wrangler secret put <NAME>`. Leave one out to drop that provider.

| Name | Used for |
| --- | --- |
| `GEMINI_API_KEY` | Gemini API free tier |
| `GROQ_API_KEY` | Groq |
| `OPENROUTER_API_KEY` | OpenRouter `:free` models |

The Workers AI binding needs no secret. Without a binding, set `CLOUDFLARE_ACCOUNT_ID` and
`CLOUDFLARE_API_TOKEN` to use the Workers AI REST endpoint instead.

## Variables

| Name | Default | Meaning |
| --- | --- | --- |
| `ALLOWED_ORIGINS` | none | Comma-separated browser origins, or `*`. Other origins get 403. |
| `RATE_LIMIT_PER_MINUTE` | `20` | Requests per IP per minute, per isolate. |
| `MAX_BODY_BYTES` | `65536` | Largest request body. |
| `GEMINI_MODEL`, `GROQ_MODEL`, `OPENROUTER_MODEL`, `WORKERS_AI_MODEL` | see `src/worker.ts` | Model per provider. |

## Deploy

```sh
npx wrangler deploy
```

The Worker never logs prompts or keys.
