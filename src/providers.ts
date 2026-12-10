/** The provider list: ids, labels, endpoints, default models and notices. The chain order lives in `createAiClient`. */

export type ProviderId =
  | 'g4f'
  | 'g4f-oss'
  | 'g4f-nvidia'
  | 'g4f-groq'
  | 'g4f-community'
  | 'pollinations'
  | 'grexlabs'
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
  | 'ollama'
  | 'puter';

/** Providers that need the user's own key (BYOK). The key stays on the device and goes only to that provider. */
export type ByokId = 'gemini' | 'openrouter' | 'groq' | 'cohere' | 'anthropic' | 'custom';

/** `keyless`: a public service. `on-device`: runs in the browser. `local-server`: runs on the user's own computer. */
export type ProviderKind = 'keyless' | 'on-device' | 'byok' | 'local-server';

/** Providers that share one host and one account state (for example a 402 "no credits" day-off). */
export type ProviderGroup = 'gpt4free';

export interface ProviderInfo {
  id: ProviderId;
  label: string;
  kind: ProviderKind;
  group?: ProviderGroup;
  /** OpenAI-compatible base URL (`/chat/completions` and `/models` are added). Anthropic uses its own Messages API. */
  baseUrl?: string;
  defaultModel?: string;
  /** Suggested models for the model picker. Any model id the provider accepts also works. */
  models?: string[];
  /** Off until the user turns it on. */
  optIn: boolean;
  /** Not shown in settings unless the app asks for hidden providers. */
  hidden?: boolean;
  /** Runs on the device or on the user's own computer: the prompt never goes to a third party. */
  local?: boolean;
  /** The provider (or the servers it routes to) may log or read prompts. Skipped for `privacy: 'no-log'`. */
  mayLog?: boolean;
  /** Ask for a non-streamed reply when the model is not `auto` (g4f.space caches non-streamed `auto`, so `auto` always streams). */
  nonStream?: boolean;
  /** Default first-byte limit in ms. Without it the client default (`TTFB_MS`, 15 s) applies. */
  timeoutMs?: number;
  /** Short cost label for settings. */
  cost: string;
  /** Shown next to the provider in settings. */
  notice?: string;
  /** Where the user creates a key. */
  keyUrl?: string;
}

/** gpt4free hosted API. All g4f tiers are plain `fetch` calls: no gpt4free (GPL) code is bundled. */
export const G4F_URL = 'https://g4f.space/v1';
export const G4F_NVIDIA_URL = 'https://g4f.space/api/nvidia';
export const G4F_GROQ_URL = 'https://g4f.space/api/groq';
export const G4F_COMMUNITY_URL = 'https://g4f.space/api/community';
/** The explicit model used when a streamed `auto` reply looks stale. */
export const G4F_EXPLICIT_MODEL = 'openai/gpt-oss-120b';
export const POLLINATIONS_URL = 'https://text.pollinations.ai/openai';
export const GREXLABS_URL = 'https://api.grexlabs.in/v1';
/** GrexLabs' documented anonymous key. */
export const GREXLABS_KEY = 'anonymous';
export const HORDE_URL = 'https://oai.aihorde.net/v1';
/** AI Horde's documented anonymous key. */
export const HORDE_ANON_KEY = '0000000000';
export const LLM7_URL = 'https://api.llm7.io/v1';
export const OLLAMA_DEFAULT_URL = 'http://localhost:11434';
/** The origin Ollama must allow, for example `OLLAMA_ORIGINS=https://oriz.in ollama serve`. */
export const OLLAMA_ORIGINS_HINT = 'OLLAMA_ORIGINS=https://oriz.in';
export const PUTER_URL = 'https://js.puter.com/v2/';
export const ANTHROPIC_URL = 'https://api.anthropic.com/v1/messages';
export const ANTHROPIC_VERSION = '2026-10-21';
/** The smallest WebLLM chat model (about 207 MB download, 376 MB of GPU memory). */
export const WEBLLM_DEFAULT_MODEL = 'SmolLM2-360M-Instruct-q4f16_1-MLC';

export const G4F_NOTICE =
  'gpt4free sends prompts to public AI servers it picks. Those servers may log prompts. Not used for personal data.';
export const GREXLABS_NOTICE = 'GrexLabs may log prompts. It is never used for features that handle personal data.';
export const HORDE_NOTICE = 'AI Horde runs on volunteer computers. The volunteers can read your prompts.';
export const OLLAMA_NOTICE = `Runs on this computer. Start Ollama with ${OLLAMA_ORIGINS_HINT}, then press Connect. The browser asks once whether this site may reach devices on your local network: choose Allow.`;
export const BYOK_KEY_NOTICE = 'Your key stays on this device and is sent only to that provider.';

const g4f = (
  id: ProviderId,
  label: string,
  baseUrl: string,
  defaultModel: string,
  extra: Partial<ProviderInfo> = {},
): ProviderInfo => ({
  id,
  label,
  kind: 'keyless',
  group: 'gpt4free',
  baseUrl,
  defaultModel,
  optIn: false,
  mayLog: true,
  cost: 'Free, no key',
  notice: G4F_NOTICE,
  ...extra,
});

export const PROVIDERS: readonly ProviderInfo[] = [
  g4f('g4f', 'gpt4free (auto)', G4F_URL, 'auto'),
  g4f('g4f-oss', 'gpt4free (gpt-oss-120b)', G4F_URL, G4F_EXPLICIT_MODEL, { nonStream: true }),
  g4f('g4f-nvidia', 'gpt4free NVIDIA', G4F_NVIDIA_URL, 'auto'),
  g4f('g4f-groq', 'gpt4free Groq', G4F_GROQ_URL, G4F_EXPLICIT_MODEL, { nonStream: true }),
  g4f('g4f-community', 'gpt4free community', G4F_COMMUNITY_URL, 'auto', { timeoutMs: 20_000 }),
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
    id: 'grexlabs',
    label: 'GrexLabs',
    kind: 'keyless',
    baseUrl: GREXLABS_URL,
    defaultModel: 'auto:free',
    models: ['auto:free'],
    optIn: false,
    mayLog: true,
    cost: 'Free models (ending in :free), no key',
    notice: GREXLABS_NOTICE,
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
    notice: 'Needs WebGPU. Downloads a small model (about 207 MB) only after you tap Download. Works on phones too.',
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
    mayLog: true,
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
    id: 'ollama',
    label: 'Ollama (this computer)',
    kind: 'local-server',
    optIn: true,
    local: true,
    timeoutMs: 60_000,
    cost: 'Free, on this computer',
    notice: OLLAMA_NOTICE,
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

/** The default chain order: gpt4free, Pollinations, GrexLabs, on-device, the user's own keys, then the opt-in providers. */
export const DEFAULT_ORDER: readonly ProviderId[] = PROVIDERS.map((p) => p.id);

export const BYOK_IDS: readonly ByokId[] = ['gemini', 'openrouter', 'groq', 'cohere', 'anthropic', 'custom'];

const BY_ID = new Map(PROVIDERS.map((p) => [p.id, p]));

export function providerInfo(id: ProviderId): ProviderInfo {
  const info = BY_ID.get(id);
  if (!info) throw new TypeError(`Unknown AI provider: ${id}`);
  return info;
}

/** Every provider in the same group as `id` (only `id` itself when it has no group). */
export function groupMembers(id: ProviderId): ProviderId[] {
  const group = providerInfo(id).group;
  return group ? PROVIDERS.filter((p) => p.group === group).map((p) => p.id) : [id];
}

export const isProviderId = (id: unknown): id is ProviderId => typeof id === 'string' && BY_ID.has(id as ProviderId);
export const isByokId = (id: unknown): id is ByokId => BYOK_IDS.includes(id as ByokId);
