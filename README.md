# @chirag127/oz-ai

One MIT package that calls free LLMs directly from your code. There is no server and no proxy of ours:
every request goes straight from the browser or from Node to the provider.

- It tries providers in order and moves to the next one when a provider fails.
- It speaks the OpenAI chat format and streams.
- Your own API keys are optional. They are passed in config and sent only to that provider.
- Settings UI for the browser: <https://oriz.in/settings/>

It is one npm package with one entry point per runtime. Every entry shares the same chain, stale-reply guard,
privacy levels, timeouts and retries. Only the transport (how a request is sent) and the settings store change.

## Runtimes

| Runtime | Entry | Install | Transport | Settings store | Providers that work there |
| --- | --- | --- | --- | --- | --- |
| Browser page | `@chirag127/oz-ai` | `npm i @chirag127/oz-ai` | `fetch` (needs CORS) | `localStorage` via oriz.in settings | CORS providers, Chrome AI, WebLLM, BYOK, opt-in Ollama |
| Node 20+ and CLI | `@chirag127/oz-ai/node` | `npm i @chirag127/oz-ai` or `npx @chirag127/oz-ai` | `fetch` | config object, CLI reads `OZ_AI_*` | the full Node catalog: gateways, Kilo, AI Horde, your cookies, BYOK, Ollama |
| Userscript | `@chirag127/oz-ai/userscript` or `dist/oz-ai.userscript.js` (global `ozAi`) | `@require` from jsDelivr (below) | `GM_xmlhttpRequest` / `GM.xmlHttpRequest` (no CORS needed) | `GM_getValue` / `GM_setValue` | Node catalog except cookie providers |
| MV3 browser extension | `@chirag127/oz-ai/extension` | `npm i @chirag127/oz-ai` and bundle | `fetch` in the service worker with `host_permissions` | `chrome.storage.local` | Node catalog except cookie providers |
| Cloudflare Workers, Deno, Bun | `@chirag127/oz-ai/worker` | `npm i @chirag127/oz-ai` (Deno: `npm:@chirag127/oz-ai@4.1.0/worker`) | `fetch`, no `node:` imports | config, or an `env` object you pass | Node catalog except cookie and local providers (no Ollama) |
| VS Code extension | `@chirag127/oz-ai/vscode` | `npm i @chirag127/oz-ai` (`@types/vscode` optional peer) | Node `fetch` | keys in `SecretStorage`, the rest in `ozAi.*` settings | the full Node catalog |

Runnable examples for each runtime are in [`examples/`](examples/).

### Userscript

```js
// ==UserScript==
// @name         my script
// @match        https://example.com/*
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @require      https://cdn.jsdelivr.net/npm/@chirag127/oz-ai@4.1.0/dist/oz-ai.userscript.js
// @connect      g4f.space
// @connect      text.pollinations.ai
// @connect      api.grexlabs.in
// @connect      api.kilo.ai
// @connect      oai.aihorde.net
// ==/UserScript==

const ai = ozAi.createUserscriptClient();
const stream = ai.chat({ messages: [{ role: 'user', content: 'Hi' }] });
console.log(stream.provider, await stream.text);
```

- Always pin the version in the `@require` URL.
- Add one `@connect` line per provider host you use. `ozAi.userscriptConnectLines()` prints all of them;
  [`examples/userscript/oz-ai-demo.user.js`](examples/userscript/oz-ai-demo.user.js) has the full list.
- Requests are sent with `anonymous: true`, so the browser's cookies are never attached or read.
- Answers arrive whole by default. Pass `stream: true` to use Tampermonkey's `responseType: 'stream'`.

### Browser extension (MV3)

```json
{
  "manifest_version": 3,
  "permissions": ["storage"],
  "host_permissions": ["https://g4f.space/*", "https://text.pollinations.ai/*", "https://api.grexlabs.in/*",
    "https://api.kilo.ai/*", "https://oai.aihorde.net/*", "https://api.groq.com/*", "http://localhost/*"],
  "background": { "service_worker": "dist/background.js", "type": "module" },
  "content_scripts": [{ "matches": ["https://oriz.in/settings/*"], "js": ["dist/oriz-bridge.js"] }]
}
```

```js
// service worker
import { createExtensionClient, serveAiMessages } from '@chirag127/oz-ai/extension';
serveAiMessages(createExtensionClient());
// content script or popup
import { extensionChat } from '@chirag127/oz-ai/extension';
for await (const d of extensionChat({ messages })) render(d.content);
```

`hostPermissions()` returns the full list. List only the hosts you use. The full manifest is in
[`examples/extension/manifest.json`](examples/extension/manifest.json).

### Worker, Deno, Bun

```js
import { createWorkerClient } from '@chirag127/oz-ai/worker';
export default {
  async fetch(request, env) {
    const ai = createWorkerClient({ env }); // reads OZ_AI_KEY_<ID> secrets from env
    return new Response(await ai.chat({ messages: [{ role: 'user', content: 'Hi' }] }).text);
  },
};
```

### VS Code

```js
const { createVscodeClient, setVscodeKey } = await import('@chirag127/oz-ai/vscode');
const ai = createVscodeClient({ secrets: context.secrets, workspace: vscode.workspace });
```

Keys go to `SecretStorage`. Order, switches, models, timeouts, retries and privacy go to the user's `ozAi.*`
settings, never to a workspace file.

## Shared settings with oriz.in

The settings page at <https://oriz.in/settings/> saves one record in `localStorage['oz-ai:settings']`
(schema 2 of `@chirag127/ai-settings`). Every runtime can use the same order, models, timeouts, retries and
privacy choices:

- `importFromOriz()` reads the record when the code runs on `https://oriz.in`. It returns nothing on any other
  origin.
- The bridge copies the record into the runtime's own store and copies it again on every `storage` event:
  - Userscript: add `@match https://oriz.in/settings/*` to the same script and call
    `ozAi.startOrizUserscriptBridge()` there. GM storage belongs to one script, so the bridge must be in it.
  - Extension: a content script on `https://oriz.in/settings/*` calls `startOrizExtensionBridge()`.
- `parseOrizExport(text)` reads a settings file exported on oriz.in (for Workers, Deno, Bun and VS Code).

**Privacy note.** API keys are copied only when the record says you chose to share them (`shareKeys: true`, the
"include my keys" choice on oriz.in). Otherwise only order, switches, models, URLs, timeouts, retries, privacy
and the English choice are copied. When you stop sharing, keys that an earlier sync copied are removed from the
runtime; keys you typed into the runtime itself stay. Cookies are never copied. Copied keys sit in plain text in
GM storage or `chrome.storage.local`, the same as on oriz.in.

The oriz.in settings page still needs a saved `shareKeys` field and a same-tab `oz-ai:settings-changed` event
before keys can move. Until then the bridge copies everything except keys. The change list is in
[`okf/oriz-settings-bridge.md`](okf/oriz-settings-bridge.md).

## Notice

Show `AI_THIRD_PARTY_NOTICE` (or `<AiNotice />`) next to every AI input:

> AI answers come from third-party AI services. Your prompts are sent to those services, and some of them may store or read them. Do not enter private or sensitive data.

## Install

```sh
npm i @chirag127/oz-ai
```

No runtime dependencies. React is an optional peer for `./react`.

## Quick start: browser

```ts
import { createAiClient } from '@chirag127/oz-ai';

const ai = createAiClient({ keys: { gemini: 'your-key' } }); // keys are optional
const stream = ai.chat({ messages: [{ role: 'user', content: 'Explain SIP in two lines.' }] });
for await (const delta of stream) render(delta.content);
console.log(stream.provider, await stream.text);
```

## Quick start: Node

```ts
import { createNodeAiClient } from '@chirag127/oz-ai/node';

const ai = createNodeAiClient({
  keys: { groq: process.env.GROQ_API_KEY }, // optional, you choose where keys come from
});
const stream = ai.chat({ messages: [{ role: 'user', content: 'Say hi.' }] });
for await (const delta of stream) process.stdout.write(delta.content);
```

The library never reads files or environment variables. Your code passes keys and cookies in the config.

## CLI (Node)

```sh
npx @chirag127/oz-ai "What is 6 x 7?"
npx @chirag127/oz-ai --list
npx @chirag127/oz-ai --provider kilo --model openrouter/free "Hello"
echo "Summarize this" | npx @chirag127/oz-ai --privacy no-log
```

| Option | Meaning |
| --- | --- |
| `--provider <id>` | Use only this provider |
| `--model <id>` | Model for `--provider` |
| `--privacy <level>` | `any` (default), `no-log` or `local` |
| `--list` | Every provider, on or off, `mayLog`, and why it is off |
| `--no-english` | Do not add the answer-in-English instruction |

The CLI reads credentials from environment variables only:
`OZ_AI_KEY_<ID>` (for example `OZ_AI_KEY_GROQ`, `OZ_AI_KEY_POLLINATIONS_KEY`), `OZ_AI_COOKIE_GEMINI_WEB`,
`OZ_AI_COOKIE_HUGGINGCHAT`, `OZ_AI_CUSTOM_URL`, `OZ_AI_OLLAMA_URL` and `OZ_AI_CLOUDFLARE_ACCOUNT_ID`.
It prints the answer on stdout and the provider that answered on stderr. It never prints keys.

## Config (every entry)

| Field | Meaning |
| --- | --- |
| `order` | Chain order. Listed ids go first; the rest keep their default place. |
| `enabled` | On or off per provider. |
| `keys` | Your own API keys (BYOK). |
| `cookies` | Node only: your own `Cookie` header for a web-app provider. |
| `models` | Model per provider. `auto` or empty means the provider default. |
| `timeouts` | First-byte timeout per provider, in ms. |
| `retries` | Retries per provider on timeout, network error or 5xx (0 to 5). |
| `customUrl`, `ollamaUrl` | Custom OpenAI-compatible endpoint, local Ollama server. |

Per request: `privacy`, `stream`, `tools`, `signal`, `english`, `maxTokens`.

### Privacy levels

| Level | What can answer |
| --- | --- |
| `any` | Every enabled provider. |
| `no-log` | Skips providers marked `mayLog: true` (keyless gateways, AI Horde, cookie providers, some BYOK). |
| `local` | Only on-device or this computer: Chrome built-in AI, WebLLM, Ollama. |

Use `no-log` or `local` for personal data.

### Failover rules

- 401, 402 or 403: skip the provider for the rest of the UTC day. A 402 on a gpt4free tier skips every gpt4free tier.
- 429: cool down for `Retry-After` or 60 s.
- 5xx, network error or first-byte timeout: retry (`retries`), then move on.
- An error after the first token throws `OzAiError` with `partial: true`; the chain does not switch then.
- **Stale-reply guard** on public gateways: a reply whose `created` is more than 60 s old, or whose `id` was seen
  before, is rejected before any text. The tier retries once with a stream or an explicit model.

## Providers

Probe date for the Node results: 2026-12-11, plain `fetch` from Node, a random nonce in each prompt, so "fresh"
means the reply was not cached. Latency is the full reply time. It changes a lot from run to run.

### Default order (Node entry `./node`)

1. Keyless gateways (on by default):

| id | Browser too | mayLog | Probe | Terms note |
| --- | --- | --- | --- | --- |
| `g4f` (`g4f.space/v1`, `auto`, always streams) | yes | true | works, fresh, 759 ms | gpt4free routes to public servers that may log prompts |
| `g4f-oss` (`g4f.space/v1`, `openai/gpt-oss-120b`) | yes | true | works, fresh | same |
| `g4f-nvidia` (`g4f.space/api/nvidia`) | yes | true | works, fresh, 907 ms | same |
| `g4f-groq` (`g4f.space/api/groq`) | yes | true | works, fresh, 776 ms | same |
| `g4f-gemini` (`g4f.space/api/gemini`, named model required) | no | true | works, fresh, 775 ms | same |
| `g4f-community` (`g4f.space/api/community`, 60 s timeout) | yes | true | works, fresh, about 34 s | same; community servers |
| `g4f-pollinations` (`g4f.space/api/pollinations`, 60 s timeout) | no | true | works, fresh, about 32 s | same; ignores the model |
| `pollinations` (`text.pollinations.ai/openai`) | yes | false | works, fresh, 9.9 s | legacy anonymous route, 1 answer per 45 s, may be retired |
| `grexlabs` (`api.grexlabs.in/v1`, key `anonymous`) | yes | true | works, fresh, 19 s | may log prompts |

2. Other keyless providers that passed the probe (on by default):

| id | Browser too | mayLog | Probe | Terms note |
| --- | --- | --- | --- | --- |
| `kilo` (`api.kilo.ai/api/gateway/v1`, `kilo-auto/free`) | no (no CORS) | true | works, fresh, 2 to 13 s | anonymous tier about 200 requests an hour per IP; optional key |
| `ai-horde` (`oai.aihorde.net/v1`, key `0000000000`) | yes (opt-in) | true | works, fresh, about 10 s | volunteers can read prompts |
| `g4f-crowllm` (one g4f community server) | no | true | works, about 29 to 31 s, 1 timeout | single community server, high terms risk |

3. Your own pasted cookies (on only when you set `cookies[id]`), Node only, reverse-engineered:

| id | mayLog | Terms note |
| --- | --- | --- |
| `gemini-web` (gemini.google.com web app) | true | against Google terms; your account may be locked |
| `huggingchat` (huggingface.co/chat) | true | not an official API; conversations saved to your account |

4. Your own keys (on only when you set `keys[id]`): `gemini`, `openrouter`, `groq`, `cohere`, `anthropic`,
   `mistral`, `huggingface`, `nvidia`, `pollinations-key` (gen.pollinations.ai `sk_` key), `deepinfra`,
   `cloudflare` (plus `cloudflareAccountId`), `zhipu`, `moonshot`, `deepseek`, `llm7`, `airforce` (set
   `models.airforce`; some models are unmoderated), `blackbox` (set `models.blackbox`), `custom`.
   Gemini, LLM7 and Airforce are `mayLog: true`. `kilo` also takes an optional key.

5. `ollama`: your local server, on when `ollamaUrl` is set. `local: true`.

6. Off, with a reason (see `oz-ai --list`):
   - Failed the probe: `g4f-ollama` (429 on every call), `g4f-auto` and `g4f-eaon` (HTML page), `g4f-relayrouter`
     (403), `g4f-qwen` (404), `hf-space-command` (401, needs login). OpenAI-compatible ones can be retried with
     `enabled: { id: true }`.
   - Excluded, never run: `yqcloud` (its owner tells third-party callers to stop), `quillbot` and `teachanything`
     (Cloudflare challenge), `opera-aria` (client impersonation), `cloudflare-playground` (browser check),
     `perplexity-web` (TLS impersonation), `chatgpt-web` (proof of work and Turnstile), `deepseek-web` (proof of
     work), `duckduckgo` (anti-bot headers).

Every Node provider entry in `NODE_PROVIDERS` has `id`, `group`, `mayLog`, `termsNotice`, `timeoutMs`,
`retries`, `streaming`, `staleGuard` and, when off, `disabled`.

### Default order (browser entry `.`)

Unchanged from 3.0.0: `g4f`, `g4f-oss`, `g4f-nvidia`, `g4f-groq`, `g4f-community`, `pollinations`, `grexlabs`,
`chrome-ai`, `webllm`, then BYOK (`gemini`, `openrouter`, `groq`, `cohere`, `anthropic`, `custom`), then opt-in
`ai-horde`, `llm7`, `ollama` and hidden `puter`.

- `chrome-ai`: Chrome built-in AI, used only when the model is already on the device.
- `webllm`: never downloads during a chat; the user starts the download.
- `ollama`: start it with `OLLAMA_ORIGINS=https://oriz.in`.
- Anthropic in the browser sends the documented `anthropic-dangerous-direct-browser-access: true` header.

## Risks of reverse-engineered providers

Read this before you set a cookie.

- `gemini-web` and `huggingchat` call private web-app backends, not documented APIs. They can break at any
  time without notice.
- Using them may break the provider terms. Google or Hugging Face may limit, lock or close your account.
- They act as you: prompts and answers are saved in your account history.
- Cookies are as powerful as your password. Pass them only from your own secure storage. Never commit them,
  log them or share them. oz-ai never reads, exports or collects browser cookies; you paste your own.
- oz-ai does not solve CAPTCHAs or Turnstile, fake a browser, spoof a user agent or evade anti-bot checks.
  Providers that need any of that are excluded.
- Keyless gateways have no SLA and may log prompts. Do not send personal data to `mayLog: true` providers.

## Live probe

```sh
npm run probe:live          # builds, then probes keyless providers and any provider whose OZ_AI_* variable is set
node scripts/probe.ts --all # after a build: also re-checks disabled OpenAI-compatible providers
```

Tests never touch the network. `scripts/probe-endpoints.ts` is the monthly browser CORS probe
(`.github/workflows/probe-endpoints.yml`).

## On-device helpers (browser)

- Chrome built-in AI: `chromeTranslate`, `chromeSummarize`, `chromeDetectLanguage`, `chromeAiSupport`.
- transformers.js and Tesseract.js: `createOnDevice({ transformers, tesseract })` and `downloadAdvice(bytes)`.
- OpenRouter PKCE: `startOpenRouterConnect(callbackUrl)` and `finishOpenRouterConnect()`.

## React (entry `./react`)

```tsx
import { AiNotice, useChat } from '@chirag127/oz-ai/react';

const { messages, send, stop, busy, error, provider } = useChat({ keys: { gemini } });
```

## Release

`.github/workflows/release.yml` publishes to npm with trusted publishing (OIDC) and provenance on a `v*` tag or
a published release, only when the repo variable `NPM_TRUSTED_PUBLISHING` is `true`.

## License

MIT
