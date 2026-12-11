/**
 * The Node provider catalog for `@chirag127/oz-ai/node`. The array order is the default chain order:
 * keyless gateways first, then other keyless providers that passed the live probe, then providers that use the
 * user's own pasted cookie, then the user's own keys (BYOK), then local Ollama, then providers that are off
 * because they failed the probe or are excluded.
 */

import {
  ANTHROPIC_VERSION,
  G4F_COMMUNITY_URL,
  G4F_EXPLICIT_MODEL,
  G4F_GROQ_URL,
  G4F_NOTICE,
  G4F_NVIDIA_URL,
  G4F_URL,
  GREXLABS_KEY,
  GREXLABS_NOTICE,
  GREXLABS_URL,
  HORDE_ANON_KEY,
  HORDE_NOTICE,
  HORDE_URL,
  LLM7_URL,
  OLLAMA_DEFAULT_URL,
  POLLINATIONS_URL,
} from '../providers.js';

export { ANTHROPIC_VERSION };

/** The date of the live probe that the `probe` fields describe. */
export const NODE_PROBE_DATE = '2026-12-11';

export const G4F_GEMINI_URL = 'https://g4f.space/api/gemini';
export const G4F_POLLINATIONS_URL = 'https://g4f.space/api/pollinations';
export const G4F_CROWLLM_URL = 'https://g4f.space/custom/srv_mrgynwuz08a167112109';
export const G4F_OLLAMA_URL = 'https://g4f.space/api/ollama';
export const KILO_URL = 'https://api.kilo.ai/api/gateway/v1';
export const GEMINI_WEB_URL = 'https://gemini.google.com';
export const HUGGINGCHAT_URL = 'https://huggingface.co/chat';
export const POLLINATIONS_KEY_URL = 'https://gen.pollinations.ai/v1';
/** `{account_id}` is replaced with `cloudflareAccountId` from the config. */
export const CLOUDFLARE_AI_URL = 'https://api.cloudflare.com/client/v4/accounts/{account_id}/ai/v1';

export type NodeProviderId =
  | 'g4f'
  | 'g4f-oss'
  | 'g4f-nvidia'
  | 'g4f-groq'
  | 'g4f-gemini'
  | 'g4f-community'
  | 'g4f-pollinations'
  | 'pollinations'
  | 'grexlabs'
  | 'kilo'
  | 'ai-horde'
  | 'g4f-crowllm'
  | 'gemini-web'
  | 'huggingchat'
  | 'gemini'
  | 'openrouter'
  | 'groq'
  | 'cohere'
  | 'anthropic'
  | 'mistral'
  | 'huggingface'
  | 'nvidia'
  | 'pollinations-key'
  | 'deepinfra'
  | 'cloudflare'
  | 'zhipu'
  | 'moonshot'
  | 'deepseek'
  | 'llm7'
  | 'airforce'
  | 'blackbox'
  | 'custom'
  | 'ollama'
  | 'g4f-ollama'
  | 'g4f-auto'
  | 'g4f-relayrouter'
  | 'g4f-eaon'
  | 'g4f-qwen'
  | 'hf-space-command'
  | 'yqcloud'
  | 'quillbot'
  | 'teachanything'
  | 'opera-aria'
  | 'cloudflare-playground'
  | 'perplexity-web'
  | 'chatgpt-web'
  | 'deepseek-web'
  | 'duckduckgo';

/** Providers that take the user's own key. `kilo` works without one; a key only raises its limits. */
export type NodeKeyId =
  | 'kilo'
  | 'gemini'
  | 'openrouter'
  | 'groq'
  | 'cohere'
  | 'anthropic'
  | 'mistral'
  | 'huggingface'
  | 'nvidia'
  | 'pollinations-key'
  | 'deepinfra'
  | 'cloudflare'
  | 'zhipu'
  | 'moonshot'
  | 'deepseek'
  | 'llm7'
  | 'airforce'
  | 'blackbox'
  | 'custom';

/** Providers that use a cookie header the user copies from their own signed-in browser. */
export type NodeCookieId = 'gemini-web' | 'huggingchat';

export const NODE_KEY_IDS: readonly NodeKeyId[] = [
  'kilo',
  'gemini',
  'openrouter',
  'groq',
  'cohere',
  'anthropic',
  'mistral',
  'huggingface',
  'nvidia',
  'pollinations-key',
  'deepinfra',
  'cloudflare',
  'zhipu',
  'moonshot',
  'deepseek',
  'llm7',
  'airforce',
  'blackbox',
  'custom',
];
export const NODE_COOKIE_IDS: readonly NodeCookieId[] = ['gemini-web', 'huggingchat'];

/** Where a provider sits in the default chain. */
export type NodeGroup = 'gateway' | 'keyless' | 'cookie' | 'byok' | 'local' | 'disabled';

/** How the provider is called. `unsupported` providers are listed for reference but never run. */
export type NodeProtocol = 'openai' | 'anthropic' | 'gemini-web' | 'huggingchat' | 'ollama' | 'unsupported';

/** `none`: no credential. `optional-key`: works without a key. `key`, `cookie`: needs the user's own. */
export type NodeCredential = 'none' | 'optional-key' | 'key' | 'cookie' | 'local';

export interface NodeProbe {
  at: string;
  works: boolean;
  /** Median or single full-reply latency from the probe, when known. */
  latencyMs?: number;
  note?: string;
}

export interface NodeProviderInfo {
  id: NodeProviderId;
  label: string;
  group: NodeGroup;
  protocol: NodeProtocol;
  credential: NodeCredential;
  /** OpenAI-compatible base URL (`/chat/completions` is added). */
  baseUrl?: string;
  defaultModel?: string;
  /** No usable default model: the user must set `models[id]`. */
  requiresModel?: boolean;
  /** A documented anonymous bearer key, sent when the user gives none. */
  anonKey?: string;
  /** Tiers that share one account state: a 402 trips all of them. */
  account?: 'gpt4free';
  /** The provider, or the servers it routes to, may log or read prompts. Skipped for `privacy: 'no-log'`. */
  mayLog: boolean;
  /** Runs on the user's own computer. The only tiers allowed for `privacy: 'local'`. */
  local?: boolean;
  /** Short terms and risk notice to show next to the provider. */
  termsNotice: string;
  /** Default first-byte timeout in ms. */
  timeoutMs: number;
  /** Default retries on timeout, network error or 5xx. Without it the client default (1) applies. */
  retries?: number;
  /** The provider can stream. */
  streaming: boolean;
  /** Ask for a non-streamed reply when the model is not `auto`. */
  nonStream?: boolean;
  /** Reject cached or repeated replies (old `created`, seen `id`) before any text is delivered. */
  staleGuard: boolean;
  /** Set when the provider is off by default because it failed the probe or is excluded. */
  disabled?: string;
  /** Also in the browser chain (entry `.`). */
  inBrowser: boolean;
  /** Calls a private web backend, not a documented API. */
  reverseEngineered?: boolean;
  keyUrl?: string;
  probe?: NodeProbe;
}

const probe = (works: boolean, latencyMs?: number, note?: string): NodeProbe => ({
  at: NODE_PROBE_DATE,
  works,
  ...(latencyMs !== undefined && { latencyMs }),
  ...(note && { note }),
});

export const KEYLESS_GATEWAY_NOTICE =
  'Free keyless third-party gateway with no SLA. Prompts go to servers it picks, and they may log them. Do not send personal data.';
export const KILO_NOTICE =
  'Kilo AI Gateway anonymous tier (about 200 requests an hour per IP). Free models route to third parties that may log prompts. Node only (no browser CORS).';
export const GEMINI_WEB_NOTICE =
  'Reverse-engineered Gemini web app, signed in with your own Google cookies. Not an official API and against its terms: Google may lock or limit your account. Prompts are saved in your Gemini activity. Node only.';
export const HUGGINGCHAT_NOTICE =
  'Reverse-engineered HuggingChat web app, signed in with your own huggingface.co cookie. Not an official API: Hugging Face may limit your account. Conversations are saved to your account. Node only.';
export const BYOK_NOTICE = 'Your own key, sent only to that provider. The provider terms and billing apply.';
export const EXCLUDED_NOTICE = 'Excluded: never runs.';

const g4f = (
  id: NodeProviderId,
  label: string,
  baseUrl: string,
  defaultModel: string,
  extra: Partial<NodeProviderInfo> = {},
): NodeProviderInfo => ({
  id,
  label,
  group: 'gateway',
  protocol: 'openai',
  credential: 'none',
  baseUrl,
  defaultModel,
  account: 'gpt4free',
  mayLog: true,
  termsNotice: `${G4F_NOTICE} Docs: https://g4f.dev/docs/ready_to_use.md`,
  timeoutMs: 15_000,
  streaming: true,
  staleGuard: true,
  inBrowser: true,
  ...extra,
});

const byok = (
  id: NodeKeyId,
  label: string,
  baseUrl: string | undefined,
  defaultModel: string | undefined,
  keyUrl: string,
  extra: Partial<NodeProviderInfo> = {},
): NodeProviderInfo => ({
  id,
  label,
  group: 'byok',
  protocol: 'openai',
  credential: 'key',
  ...(baseUrl && { baseUrl }),
  ...(defaultModel ? { defaultModel } : { requiresModel: true }),
  mayLog: false,
  termsNotice: BYOK_NOTICE,
  timeoutMs: 30_000,
  streaming: true,
  staleGuard: false,
  inBrowser: false,
  keyUrl,
  ...extra,
});

const off = (
  id: NodeProviderId,
  label: string,
  url: string,
  reason: string,
  extra: Partial<NodeProviderInfo> = {},
): NodeProviderInfo => ({
  id,
  label,
  group: 'disabled',
  protocol: 'unsupported',
  credential: 'none',
  baseUrl: url,
  mayLog: true,
  termsNotice: `${EXCLUDED_NOTICE} ${reason}`,
  timeoutMs: 15_000,
  streaming: false,
  staleGuard: false,
  disabled: reason,
  inBrowser: false,
  reverseEngineered: true,
  ...extra,
});

export const NODE_PROVIDERS: readonly NodeProviderInfo[] = [
  // 1. Keyless gateways first (owner decision 2026-12-11).
  g4f('g4f', 'gpt4free (auto)', G4F_URL, 'auto', { probe: probe(true, 759) }),
  g4f('g4f-oss', 'gpt4free (gpt-oss-120b)', G4F_URL, G4F_EXPLICIT_MODEL, { nonStream: true }),
  g4f('g4f-nvidia', 'gpt4free NVIDIA', G4F_NVIDIA_URL, 'auto', { probe: probe(true, 907) }),
  g4f('g4f-groq', 'gpt4free Groq', G4F_GROQ_URL, G4F_EXPLICIT_MODEL, { nonStream: true, probe: probe(true, 776) }),
  g4f('g4f-gemini', 'gpt4free Gemini', G4F_GEMINI_URL, 'models/gemini-flash-lite-latest', {
    inBrowser: false,
    probe: probe(true, 775, 'A named model is required: `auto` or no model gets HTTP 429.'),
  }),
  g4f('g4f-community', 'gpt4free community', G4F_COMMUNITY_URL, 'auto', {
    timeoutMs: 60_000,
    retries: 0,
    probe: probe(true, 34_478, 'Buffered: the first byte arrives with the whole reply.'),
  }),
  g4f('g4f-pollinations', 'gpt4free Pollinations', G4F_POLLINATIONS_URL, 'openai', {
    timeoutMs: 60_000,
    retries: 0,
    inBrowser: false,
    probe: probe(true, 31_902, 'The server ignores the model and answers with `fusion`.'),
  }),
  {
    id: 'pollinations',
    label: 'Pollinations (legacy anonymous)',
    group: 'gateway',
    protocol: 'openai',
    credential: 'none',
    baseUrl: POLLINATIONS_URL,
    defaultModel: 'openai',
    mayLog: false,
    termsNotice:
      'Pollinations legacy anonymous route: one answer every 45 seconds per network, and it may be retired. Terms: https://pollinations.ai',
    timeoutMs: 30_000,
    streaming: true,
    staleGuard: false,
    inBrowser: true,
    probe: probe(true, 9_880),
  },
  {
    id: 'grexlabs',
    label: 'GrexLabs',
    group: 'gateway',
    protocol: 'openai',
    credential: 'none',
    baseUrl: GREXLABS_URL,
    defaultModel: 'auto:free',
    anonKey: GREXLABS_KEY,
    mayLog: true,
    termsNotice: GREXLABS_NOTICE,
    timeoutMs: 30_000,
    streaming: true,
    staleGuard: false,
    inBrowser: true,
    probe: probe(true, 19_110),
  },
  // 2. Other keyless providers that passed the probe, by freshness then latency.
  {
    id: 'kilo',
    label: 'Kilo AI Gateway (free models)',
    group: 'keyless',
    protocol: 'openai',
    credential: 'optional-key',
    baseUrl: KILO_URL,
    defaultModel: 'kilo-auto/free',
    mayLog: true,
    termsNotice: KILO_NOTICE,
    timeoutMs: 30_000,
    streaming: true,
    staleGuard: false,
    inBrowser: false,
    keyUrl: 'https://kilo.ai/docs/gateway/authentication',
    probe: probe(true, 13_140, '4 of 4 fresh. No CORS header, so Node only.'),
  },
  {
    id: 'ai-horde',
    label: 'AI Horde',
    group: 'keyless',
    protocol: 'openai',
    credential: 'none',
    baseUrl: HORDE_URL,
    anonKey: HORDE_ANON_KEY,
    mayLog: true,
    termsNotice: `${HORDE_NOTICE} Terms: https://aihorde.net`,
    timeoutMs: 120_000,
    retries: 0,
    streaming: true,
    staleGuard: false,
    inBrowser: true,
    probe: probe(true, undefined, 'Fresh non-streamed reply from a volunteer worker; queue time varies.'),
  },
  g4f('g4f-crowllm', 'gpt4free community server (crowllm)', G4F_CROWLLM_URL, 'glm-5.2', {
    group: 'keyless',
    account: undefined,
    termsNotice: `${KEYLESS_GATEWAY_NOTICE} A single community-run server: high terms risk.`,
    timeoutMs: 60_000,
    retries: 0,
    inBrowser: false,
    probe: probe(true, 28_980, '1 of 2 runs answered; the second timed out after 50 s.'),
  }),
  // 3. The user's own pasted cookies. On only when the cookie is in the config.
  {
    id: 'gemini-web',
    label: 'Gemini web (your Google cookies)',
    group: 'cookie',
    protocol: 'gemini-web',
    credential: 'cookie',
    baseUrl: GEMINI_WEB_URL,
    defaultModel: 'gemini-3.6-flash',
    mayLog: true,
    termsNotice: GEMINI_WEB_NOTICE,
    timeoutMs: 60_000,
    streaming: true,
    staleGuard: false,
    inBrowser: false,
    reverseEngineered: true,
    probe: probe(false, undefined, 'Not probed: needs a signed-in cookie.'),
  },
  {
    id: 'huggingchat',
    label: 'HuggingChat (your huggingface.co cookie)',
    group: 'cookie',
    protocol: 'huggingchat',
    credential: 'cookie',
    baseUrl: HUGGINGCHAT_URL,
    defaultModel: 'omni',
    mayLog: true,
    termsNotice: HUGGINGCHAT_NOTICE,
    timeoutMs: 60_000,
    streaming: true,
    staleGuard: false,
    inBrowser: false,
    reverseEngineered: true,
    probe: probe(false, undefined, 'Not probed: needs a signed-in cookie. The public model list answered 200.'),
  },
  // 4. The user's own keys (BYOK). On only when the key is in the config.
  byok(
    'gemini',
    'Google Gemini',
    'https://generativelanguage.googleapis.com/v1beta/openai',
    'gemini-3.5-flash-lite',
    'https://aistudio.google.com/apikey',
    { mayLog: true, termsNotice: `${BYOK_NOTICE} Google may use free-tier prompts to improve its products.` },
  ),
  byok(
    'openrouter',
    'OpenRouter',
    'https://openrouter.ai/api/v1',
    'google/gemma-4-31b-it:free',
    'https://openrouter.ai/settings/keys',
  ),
  byok('groq', 'Groq', 'https://api.groq.com/openai/v1', 'openai/gpt-oss-120b', 'https://console.groq.com/keys'),
  byok(
    'cohere',
    'Cohere',
    'https://api.cohere.ai/compatibility/v1',
    'command-a-03-2025',
    'https://dashboard.cohere.com/api-keys',
  ),
  byok('anthropic', 'Anthropic Claude', undefined, 'claude-opus-5-5', 'https://console.anthropic.com/settings/keys', {
    protocol: 'anthropic',
  }),
  byok(
    'mistral',
    'Mistral',
    'https://api.mistral.ai/v1',
    'mistral-small-latest',
    'https://console.mistral.ai/api-keys',
  ),
  byok(
    'huggingface',
    'Hugging Face router',
    'https://router.huggingface.co/v1',
    'openai/gpt-oss-120b',
    'https://huggingface.co/settings/tokens',
  ),
  byok(
    'nvidia',
    'NVIDIA NIM',
    'https://integrate.api.nvidia.com/v1',
    'openai/gpt-oss-120b',
    'https://build.nvidia.com/settings/api-keys',
  ),
  byok('pollinations-key', 'Pollinations (sk_ key)', POLLINATIONS_KEY_URL, 'openai', 'https://enter.pollinations.ai'),
  byok(
    'deepinfra',
    'DeepInfra',
    'https://api.deepinfra.com/v1/openai',
    'openai/gpt-oss-120b',
    'https://deepinfra.com/dash/api_keys',
  ),
  byok(
    'cloudflare',
    'Cloudflare Workers AI',
    CLOUDFLARE_AI_URL,
    '@cf/meta/llama-3.1-8b-instruct',
    'https://dash.cloudflare.com/profile/api-tokens',
    { termsNotice: `${BYOK_NOTICE} Also needs cloudflareAccountId.` },
  ),
  byok(
    'zhipu',
    'Zhipu GLM',
    'https://open.bigmodel.cn/api/paas/v4',
    'glm-4-flash',
    'https://open.bigmodel.cn/usercenter/apikeys',
  ),
  byok(
    'moonshot',
    'Moonshot Kimi',
    'https://api.moonshot.ai/v1',
    'moonshot-v1-8k',
    'https://platform.moonshot.ai/console/api-keys',
  ),
  byok('deepseek', 'DeepSeek', 'https://api.deepseek.com', 'deepseek-chat', 'https://platform.deepseek.com/api_keys'),
  byok('llm7', 'LLM7', LLM7_URL, 'gpt-oss:20b', 'https://dash.llm7.io', {
    mayLog: true,
    termsNotice: `${BYOK_NOTICE} Logging terms are unknown. The anonymous tier answered 429 (allowance used up) in the probe.`,
    probe: probe(false, 749, 'Anonymous call: HTTP 429, free token allowance reached.'),
  }),
  byok('airforce', 'Airforce', 'https://api.airforce/v1', undefined, 'https://api.airforce', {
    mayLog: true,
    termsNotice: `${BYOK_NOTICE} High terms and content risk: some of its models are unmoderated. Set models.airforce.`,
  }),
  byok('blackbox', 'Blackbox AI', 'https://api.blackbox.ai', undefined, 'https://docs.blackbox.ai', {
    termsNotice: `${BYOK_NOTICE} Set models.blackbox.`,
  }),
  byok('custom', 'Custom (OpenAI-compatible)', undefined, undefined, '', {
    requiresModel: false,
    termsNotice: 'Any OpenAI-compatible endpoint. Its own terms apply.',
  }),
  // 5. Ollama on this computer. On when `ollamaUrl` is set or `enabled.ollama` is true.
  {
    id: 'ollama',
    label: 'Ollama (this computer)',
    group: 'local',
    protocol: 'ollama',
    credential: 'local',
    baseUrl: OLLAMA_DEFAULT_URL,
    mayLog: false,
    local: true,
    termsNotice: 'Runs on this computer. The prompt never leaves it.',
    timeoutMs: 60_000,
    streaming: true,
    staleGuard: false,
    inBrowser: true,
  },
  // 6. Off: failed the probe (OpenAI-compatible, so `enabled[id]: true` can still try them) or excluded.
  g4f('g4f-ollama', 'gpt4free Ollama', G4F_OLLAMA_URL, 'gpt-oss:20b', {
    group: 'disabled',
    inBrowser: false,
    disabled: 'Failed the probe: every chat call answered HTTP 429 rate_limit_exceeded.',
    probe: probe(false, 475, 'HTTP 429 on every model; /models answered 200.'),
  }),
  g4f('g4f-auto', 'gpt4free auto route', 'https://g4f.space/api/auto', 'auto', {
    group: 'disabled',
    inBrowser: false,
    disabled: 'Failed the probe: /chat/completions answered an HTML page, not an API reply.',
    probe: probe(false, 1_021),
  }),
  g4f('g4f-relayrouter', 'gpt4free RelayRouter', 'https://g4f.space/api/relayrouter', 'auto', {
    group: 'disabled',
    inBrowser: false,
    disabled: "Failed the probe: HTTP 403 (model 'glm-5.2' is not enabled for this key).",
    probe: probe(false, 1_528),
  }),
  g4f('g4f-eaon', 'gpt4free community server (eaon)', 'https://g4f.space/custom/srv_mrtd0gge48cb809ab7eb', 'auto', {
    group: 'disabled',
    account: undefined,
    inBrowser: false,
    disabled: 'Failed the probe: /chat/completions answered an HTML page.',
    probe: probe(false, 1_005),
  }),
  g4f('g4f-qwen', 'gpt4free Qwen', 'https://g4f.space/api/qwen', 'qwen3.8-max', {
    group: 'disabled',
    inBrowser: false,
    disabled: 'Failed the probe: HTTP 404 (server not found). Hidden in g4f providers.json.',
    probe: probe(false, 652),
  }),
  off(
    'hf-space-command',
    'Cohere Command HF Space',
    'https://coherelabs-c4ai-command.hf.space/conversation',
    'Failed the probe: HTTP 401 (you have to be logged in).',
    { probe: probe(false, 1_589) },
  ),
  off(
    'yqcloud',
    'Yqcloud',
    'https://api.binjie.fun/api/generateStream',
    'Excluded: the backend answers third-party callers with a warning not to use it, so using it is against its owner wishes.',
    { probe: probe(false, 1_583) },
  ),
  off(
    'quillbot',
    'QuillBot AI chat',
    'https://quillbot.com/api/ai-chat/chat/conversation/{uuid}',
    'Excluded: a plain request gets a Cloudflare challenge (HTTP 403). Passing it would need anti-bot evasion.',
    { probe: probe(false, 627) },
  ),
  off(
    'teachanything',
    'Teach Anything',
    'https://www.teach-anything.com/api/generate',
    'Excluded: a plain request gets a Cloudflare challenge (HTTP 403). g4f uses browser impersonation.',
    { probe: probe(false, 788) },
  ),
  off(
    'opera-aria',
    'Opera Aria',
    'https://composer.opera-api.com/api/v2/a-chat',
    'Excluded: it poses as the Opera Mini app to get anonymous tokens (client impersonation).',
  ),
  off(
    'cloudflare-playground',
    'Cloudflare AI playground',
    'wss://playground.ai.cloudflare.com/agents/playground/{agentId}',
    'Excluded: needs a Cloudflare browser check passed in a real browser session.',
  ),
  off(
    'perplexity-web',
    'Perplexity web',
    'https://www.perplexity.ai/rest/sse/perplexity_ask',
    'Excluded: g4f relies on Chrome TLS impersonation behind Cloudflare.',
  ),
  off(
    'chatgpt-web',
    'ChatGPT web',
    'https://chatgpt.com/backend-api/sentinel/req',
    'Excluded: needs a Sentinel proof of work, a conditional Turnstile and a browser session.',
  ),
  off(
    'deepseek-web',
    'DeepSeek web',
    'https://chat.deepseek.com/api/v0/chat/completion',
    'Excluded: every completion needs a WASM proof of work, even with your own token.',
  ),
  off(
    'duckduckgo',
    'Duck.ai',
    'https://duck.ai/duckchat/v1/chat',
    'Excluded: needs anti-bot challenge headers computed by its web app.',
  ),
];

/** The default Node chain order: the catalog order. */
export const NODE_DEFAULT_ORDER: readonly NodeProviderId[] = NODE_PROVIDERS.map((p) => p.id);

const BY_ID = new Map(NODE_PROVIDERS.map((p) => [p.id, p]));

export function nodeProviderInfo(id: NodeProviderId): NodeProviderInfo {
  const info = BY_ID.get(id);
  if (!info) throw new TypeError(`Unknown AI provider: ${id}`);
  return info;
}

export const isNodeProviderId = (id: unknown): id is NodeProviderId =>
  typeof id === 'string' && BY_ID.has(id as NodeProviderId);
export const isNodeKeyId = (id: unknown): id is NodeKeyId => NODE_KEY_IDS.includes(id as NodeKeyId);
export const isNodeCookieId = (id: unknown): id is NodeCookieId => NODE_COOKIE_IDS.includes(id as NodeCookieId);
