/** The provider list: ids, labels, endpoints, default models and notices. The chain order lives in `createAiClient`. */

export type ProviderId =
  | 'pollinations'
  | 'chrome-ai'
  | 'webllm'
  | 'gemini'
  | 'openrouter'
  | 'groq'
  | 'cohere'
  | 'anthropic'
  | 'custom'
  | 'ai-horde'
  | 'llm7'
  | 'puter';

/** Providers that need the user's own key (BYOK). The key stays on the device and goes only to that provider. */
export type ByokId = 'gemini' | 'openrouter' | 'groq' | 'cohere' | 'anthropic' | 'custom';

export type ProviderKind = 'keyless' | 'on-device' | 'byok';

export interface ProviderInfo {
  id: ProviderId;
  label: string;
  kind: ProviderKind;
  /** OpenAI-compatible base URL (`/chat/completions` is added). Anthropic uses its own Messages API. */
  baseUrl?: string;
  defaultModel?: string;
  /** Suggested models for the model picker. Any model id the provider accepts also works. */
  models?: string[];
  /** Off until the user turns it on. */
  optIn: boolean;
  /** Not shown in settings unless the app asks for hidden providers. */
  hidden?: boolean;
  /** Runs on the device: the prompt never leaves it. */
  local?: boolean;
  /** Short cost label for settings. */
  cost: string;
  /** Shown next to the provider in settings. */
  notice?: string;
  /** Where the user creates a key. */
  keyUrl?: string;
}

export const POLLINATIONS_URL = 'https://text.pollinations.ai/openai';
export const HORDE_URL = 'https://oai.aihorde.net/v1';
/** AI Horde's documented anonymous key. */
export const HORDE_ANON_KEY = '0000000000';
export const LLM7_URL = 'https://api.llm7.io/v1';
export const PUTER_URL = 'https://js.puter.com/v2/';
export const ANTHROPIC_URL = 'https://api.anthropic.com/v1/messages';
export const ANTHROPIC_VERSION = '2026-10-21';
/** The smallest WebLLM chat model (about 207 MB download, 376 MB of GPU memory). */
export const WEBLLM_DEFAULT_MODEL = 'SmolLM2-360M-Instruct-q4f16_1-MLC';

export const HORDE_NOTICE = 'AI Horde runs on volunteer computers. The volunteers can read your prompts.';
export const BYOK_KEY_NOTICE = 'Your key stays on this device and is sent only to that provider.';

export const PROVIDERS: readonly ProviderInfo[] = [
  {
    id: 'pollinations',
    label: 'Pollinations',
    kind: 'keyless',
    baseUrl: POLLINATIONS_URL,
    defaultModel: 'openai',
    optIn: false,
    cost: 'Free, no key',
    notice: 'One answer every 45 seconds per network. The chain moves on while it waits.',
  },
  {
    id: 'chrome-ai',
    label: 'Chrome built-in AI',
    kind: 'on-device',
    optIn: false,
    local: true,
    cost: 'Free, on this device',
    notice: 'Desktop Chrome only. English, Japanese, Spanish, German and French.',
  },
  {
    id: 'webllm',
    label: 'WebLLM (on this device)',
    kind: 'on-device',
    defaultModel: WEBLLM_DEFAULT_MODEL,
    optIn: false,
    local: true,
    cost: 'Free, on this device',
    notice: 'Needs WebGPU. Downloads a small model (about 207 MB) only after you tap Download.',
  },
  {
    id: 'gemini',
    label: 'Google Gemini',
    kind: 'byok',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    defaultModel: 'gemini-3.5-flash-lite',
    models: ['gemini-3.5-flash-lite', 'gemini-2.5-flash-lite', 'gemini-2.5-flash'],
    optIn: false,
    cost: 'Free key',
    notice: 'Google may use free-tier prompts to improve its products.',
    keyUrl: 'https://aistudio.google.com/apikey',
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    kind: 'byok',
    baseUrl: 'https://openrouter.ai/api/v1',
    defaultModel: 'google/gemma-4-31b-it:free',
    models: ['google/gemma-4-31b-it:free'],
    optIn: false,
    cost: 'Free models (50 a day)',
    keyUrl: 'https://openrouter.ai/settings/keys',
  },
  {
    id: 'groq',
    label: 'Groq',
    kind: 'byok',
    baseUrl: 'https://api.groq.com/openai/v1',
    defaultModel: 'openai/gpt-oss-120b',
    models: ['openai/gpt-oss-120b', 'openai/gpt-oss-20b'],
    optIn: false,
    cost: 'Free key',
    keyUrl: 'https://console.groq.com/keys',
  },
  {
    id: 'cohere',
    label: 'Cohere',
    kind: 'byok',
    baseUrl: 'https://api.cohere.ai/compatibility/v1',
    defaultModel: 'command-a-03-2025',
    models: ['command-a-03-2025'],
    optIn: false,
    cost: 'Free trial key (1,000 calls a month)',
    keyUrl: 'https://dashboard.cohere.com/api-keys',
  },
  {
    id: 'anthropic',
    label: 'Anthropic Claude',
    kind: 'byok',
    defaultModel: 'claude-opus-5-5',
    models: ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'],
    optIn: false,
    cost: 'Paid key',
    keyUrl: 'https://console.anthropic.com/settings/keys',
  },
  {
    id: 'custom',
    label: 'Custom (OpenAI-compatible)',
    kind: 'byok',
    optIn: false,
    cost: 'Your own',
    notice: 'Any OpenAI-compatible endpoint that allows browser calls (CORS).',
  },
  {
    id: 'ai-horde',
    label: 'AI Horde',
    kind: 'keyless',
    baseUrl: HORDE_URL,
    optIn: true,
    cost: 'Free, no key',
    notice: HORDE_NOTICE,
  },
  {
    id: 'llm7',
    label: 'LLM7',
    kind: 'keyless',
    baseUrl: LLM7_URL,
    defaultModel: 'gpt-oss:20b',
    optIn: true,
    cost: 'Free hourly allowance, no key',
  },
  {
    id: 'puter',
    label: 'Puter.js',
    kind: 'keyless',
    optIn: true,
    hidden: true,
    cost: 'Free with a Puter account',
    notice: 'Loads a script from puter.com and asks you to sign in to Puter.',
  },
];

/** The default chain order: Pollinations, on-device, then the user's own keys, then the opt-in providers. */
export const DEFAULT_ORDER: readonly ProviderId[] = PROVIDERS.map((p) => p.id);

export const BYOK_IDS: readonly ByokId[] = ['gemini', 'openrouter', 'groq', 'cohere', 'anthropic', 'custom'];

const BY_ID = new Map(PROVIDERS.map((p) => [p.id, p]));

export function providerInfo(id: ProviderId): ProviderInfo {
  const info = BY_ID.get(id);
  if (!info) throw new TypeError(`Unknown AI provider: ${id}`);
  return info;
}

export const isProviderId = (id: unknown): id is ProviderId => typeof id === 'string' && BY_ID.has(id as ProviderId);
export const isByokId = (id: unknown): id is ByokId => BYOK_IDS.includes(id as ByokId);
