/**
 * Pluggable settings store and `oriz.in` settings bridge shared by every oz-ai runtime.
 *
 * Reads the schema-2 record written by `@chirag127/ai-settings` under `localStorage['oz-ai:settings']`.
 * API keys are copied only when the record itself marks the user's opt-in (`shareKeys: true` or `includeKeys: true`).
 */

import type { Privacy } from '../chain.js';
import type { ChainConfig } from '../client.js';
import type { NodeChainConfig } from '../node/client.js';
import {
  isNodeCookieId,
  isNodeKeyId,
  isNodeProviderId,
  type NodeCookieId,
  type NodeKeyId,
  type NodeProviderId,
} from '../node/providers.js';
import { type ByokId, isByokId, isProviderId, type ProviderId } from '../providers.js';

/** Canonical origin allowed for `importFromOriz()`. */
export const ORIZ_ORIGIN = 'https://oriz.in';
/** `localStorage` key used by `@chirag127/ai-settings` on `oriz.in`. */
export const ORIZ_SETTINGS_KEY = 'oz-ai:settings';
/** Supported `@chirag127/ai-settings` schema version. */
export const ORIZ_SETTINGS_SCHEMA = 2;
/** Custom window event that the `oriz.in` settings page can dispatch for same-tab bridge updates. */
export const ORIZ_SETTINGS_EVENT = 'oz-ai:settings-changed';

const PRIVACY_LEVELS: readonly Privacy[] = ['any', 'no-log', 'local'];
const FEATURE_ID = /^[\w.-]{1,64}$/;
const MAX_TIMEOUT_MS = 300_000;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isPrivacy = (v: unknown): v is Privacy => PRIVACY_LEVELS.includes(v as Privacy);
const isKnownId = (id: unknown): id is ProviderId | NodeProviderId => isProviderId(id) || isNodeProviderId(id);

/**
 * Portable settings record shared across `oriz.in`, userscripts, browser extensions, Workers and VS Code.
 * Matches schema 2 of `@chirag127/ai-settings` plus optional Node/Worker fields.
 */
export interface SharedSettings {
  order: string[];
  enabled: Record<string, boolean>;
  /** Present only when saved locally in a store or when copied from `oriz.in` with `shareKeys: true`. */
  keys: Partial<Record<NodeKeyId, string>>;
  /** Optional user-pasted cookies (Node / VS Code / Worker only; never copied from `oriz.in`). */
  cookies?: Partial<Record<NodeCookieId, string>>;
  models: Record<string, string>;
  customUrl: string;
  ollamaUrl: string;
  cloudflareAccountId?: string;
  timeouts: Record<string, number>;
  retries: Record<string, number>;
  featurePrivacy: Record<string, Privacy>;
  english: boolean;
  /** True only when the user ticked "Include my keys" / opted in to sharing keys from `oriz.in`. */
  shareKeys: boolean;
  /** Key ids that the bridge copied from `oriz.in`. They are removed again when the user stops sharing keys. */
  orizKeyIds?: string[];
  schema: 2;
  updatedAt: number;
}

/** Pluggable persistence backend for `SharedSettings`. */
export interface SettingsStore {
  load(): Promise<SharedSettings | undefined> | SharedSettings | undefined;
  save(settings: SharedSettings): Promise<void> | void;
  /** Optional live-update subscription (e.g. `chrome.storage.onChanged`, `GM_addValueChangeListener`). */
  subscribe?(listener: (settings: SharedSettings) => void): () => void;
}

/** Pluggable HTTP transport: any `fetch`-compatible function. */
export type Transport = typeof fetch;

export function emptySharedSettings(): SharedSettings {
  return {
    order: [],
    enabled: {},
    keys: {},
    models: {},
    customUrl: '',
    ollamaUrl: '',
    timeouts: {},
    retries: {},
    featurePrivacy: {},
    english: true,
    shareKeys: false,
    schema: ORIZ_SETTINGS_SCHEMA,
    updatedAt: 0,
  };
}

export interface ParseSettingsOptions {
  /**
   * When true, keep `keys` regardless of `shareKeys` (for reading a runtime's own private store).
   * When false (the default for `oriz.in` imports), `keys` are kept only if `raw.shareKeys === true` or `raw.includeKeys === true`.
   */
  trustStoredKeys?: boolean;
  /** Keep `cookies` from a runtime's own private store (never enabled for `oriz.in` imports). */
  allowCookies?: boolean;
  /** Require `raw.schema === 2`. Default true. */
  requireSchema2?: boolean;
}

/**
 * Validates and normalizes a raw JSON object into `SharedSettings`.
 * Returns `undefined` if `raw` is not an object or does not match schema 2.
 */
export function parseSharedSettings(raw: unknown, opts: ParseSettingsOptions = {}): SharedSettings | undefined {
  if (!isRecord(raw)) return undefined;
  const requireSchema2 = opts.requireSchema2 ?? true;
  if (requireSchema2 && raw.schema !== ORIZ_SETTINGS_SCHEMA) return undefined;

  const optedIn = raw.shareKeys === true || raw.includeKeys === true;
  const keepKeys = opts.trustStoredKeys === true || optedIn;

  const order: string[] = [];
  if (Array.isArray(raw.order)) {
    const seen = new Set<string>();
    for (const id of raw.order) {
      if (isKnownId(id) && !seen.has(id)) {
        seen.add(id);
        order.push(id);
      }
    }
  }

  const enabled: Record<string, boolean> = {};
  if (isRecord(raw.enabled)) {
    for (const [id, on] of Object.entries(raw.enabled)) {
      if (isKnownId(id) && typeof on === 'boolean') enabled[id] = on;
    }
  }

  const keys: Partial<Record<NodeKeyId, string>> = {};
  if (keepKeys && isRecord(raw.keys)) {
    for (const [id, key] of Object.entries(raw.keys)) {
      if (isNodeKeyId(id) && typeof key === 'string' && key.trim()) keys[id] = key.trim();
    }
  }

  const cookies: Partial<Record<NodeCookieId, string>> = {};
  if (opts.allowCookies && isRecord(raw.cookies)) {
    for (const [id, val] of Object.entries(raw.cookies)) {
      if (isNodeCookieId(id) && typeof val === 'string' && val.trim()) cookies[id] = val.trim();
    }
  }

  const models: Record<string, string> = {};
  if (isRecord(raw.models)) {
    for (const [id, m] of Object.entries(raw.models)) {
      if (isKnownId(id) && typeof m === 'string' && m.trim()) models[id] = m.trim();
    }
  }

  const timeouts: Record<string, number> = {};
  if (isRecord(raw.timeouts)) {
    for (const [id, ms] of Object.entries(raw.timeouts)) {
      if (isKnownId(id) && typeof ms === 'number' && Number.isFinite(ms) && ms > 0) {
        timeouts[id] = Math.min(MAX_TIMEOUT_MS, Math.round(ms));
      }
    }
  }

  const retries: Record<string, number> = {};
  if (isRecord(raw.retries)) {
    for (const [id, n] of Object.entries(raw.retries)) {
      if (isKnownId(id) && typeof n === 'number' && Number.isFinite(n)) {
        retries[id] = Math.min(5, Math.max(0, Math.floor(n)));
      }
    }
  }

  const featurePrivacy: Record<string, Privacy> = {};
  if (isRecord(raw.featurePrivacy)) {
    for (const [id, level] of Object.entries(raw.featurePrivacy)) {
      if (FEATURE_ID.test(id) && isPrivacy(level)) featurePrivacy[id] = level;
    }
  }

  const orizKeyIds =
    opts.trustStoredKeys && Array.isArray(raw.orizKeyIds) ? raw.orizKeyIds.filter(isNodeKeyId) : undefined;

  const cloudflareAccountId =
    typeof raw.cloudflareAccountId === 'string' && raw.cloudflareAccountId.trim()
      ? raw.cloudflareAccountId.trim()
      : undefined;

  return {
    order,
    enabled,
    keys,
    ...(Object.keys(cookies).length > 0 && { cookies }),
    models,
    customUrl: typeof raw.customUrl === 'string' ? raw.customUrl.trim() : '',
    ollamaUrl: typeof raw.ollamaUrl === 'string' ? raw.ollamaUrl.trim() : '',
    ...(cloudflareAccountId && { cloudflareAccountId }),
    timeouts,
    retries,
    featurePrivacy,
    english: typeof raw.english === 'boolean' ? raw.english : true,
    shareKeys: optedIn,
    ...(orizKeyIds?.length && { orizKeyIds }),
    schema: ORIZ_SETTINGS_SCHEMA,
    updatedAt: typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt) ? raw.updatedAt : 0,
  };
}

/** Converts `SharedSettings` into a `NodeChainConfig` (used by Node, userscript, extension, Worker and VS Code). */
export function settingsToNodeConfig(settings: SharedSettings): NodeChainConfig & { english: boolean } {
  const order = settings.order.filter(isNodeProviderId);
  const enabled: NodeChainConfig['enabled'] = {};
  for (const [id, on] of Object.entries(settings.enabled)) {
    if (isNodeProviderId(id)) enabled[id] = on;
  }
  const models: NodeChainConfig['models'] = {};
  for (const [id, m] of Object.entries(settings.models)) {
    if (isNodeProviderId(id)) models[id] = m;
  }
  const timeouts: NodeChainConfig['timeouts'] = {};
  for (const [id, ms] of Object.entries(settings.timeouts)) {
    if (isNodeProviderId(id)) timeouts[id] = ms;
  }
  const retries: NodeChainConfig['retries'] = {};
  for (const [id, n] of Object.entries(settings.retries)) {
    if (isNodeProviderId(id)) retries[id] = n;
  }
  return {
    order,
    enabled,
    keys: { ...settings.keys },
    cookies: { ...settings.cookies },
    models,
    customUrl: settings.customUrl,
    ollamaUrl: settings.ollamaUrl,
    cloudflareAccountId: settings.cloudflareAccountId ?? '',
    timeouts,
    retries,
    english: settings.english,
  };
}

/** Converts `SharedSettings` into a browser `ChainConfig`. */
export function settingsToBrowserConfig(settings: SharedSettings): ChainConfig & { english: boolean } {
  const order = settings.order.filter(isProviderId);
  const enabled: ChainConfig['enabled'] = {};
  for (const [id, on] of Object.entries(settings.enabled)) {
    if (isProviderId(id)) enabled[id] = on;
  }
  const keys: Partial<Record<ByokId, string>> = {};
  for (const [id, key] of Object.entries(settings.keys)) {
    if (isByokId(id) && key) keys[id] = key;
  }
  const models: ChainConfig['models'] = {};
  for (const [id, m] of Object.entries(settings.models)) {
    if (isProviderId(id)) models[id] = m;
  }
  const timeouts: ChainConfig['timeouts'] = {};
  for (const [id, ms] of Object.entries(settings.timeouts)) {
    if (isProviderId(id)) timeouts[id] = ms;
  }
  const retries: ChainConfig['retries'] = {};
  for (const [id, n] of Object.entries(settings.retries)) {
    if (isProviderId(id)) retries[id] = n;
  }
  return {
    ...(order.length > 0 && { order }),
    enabled,
    keys,
    models,
    ...(settings.customUrl && { customUrl: settings.customUrl }),
    ...(settings.ollamaUrl && { ollamaUrl: settings.ollamaUrl }),
    timeouts,
    retries,
    english: settings.english,
  };
}

/** The `format` field of a settings file exported on `oriz.in/settings`. */
export const ORIZ_EXPORT_FORMAT = 'oz-ai-settings';

/**
 * Reads a settings file exported on `oriz.in/settings` (or a plain schema-2 record). The file has keys only when the
 * user ticked "Include my keys" on export, so keys are kept only then. Throws on invalid input.
 */
export function parseOrizExport(text: string): SharedSettings {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error('This is not a valid settings file (JSON).');
  }
  const raw = isRecord(json) && json.format === ORIZ_EXPORT_FORMAT ? json.settings : json;
  if (!isRecord(raw)) throw new Error('This is not an oz-ai settings file.');
  const hasKeys = isRecord(raw.keys) && Object.keys(raw.keys).length > 0;
  const parsed = parseSharedSettings({ ...raw, schema: ORIZ_SETTINGS_SCHEMA, shareKeys: hasKeys });
  if (!parsed) throw new Error('This is not an oz-ai settings file.');
  return parsed;
}

export interface ImportFromOrizOptions {
  /** Storage to read from. Defaults to `globalThis.localStorage`. */
  storage?: Storage | undefined;
  /** Current page origin. Defaults to `globalThis.location?.origin`. Must equal `allowedOrigin` (`https://oriz.in`). */
  origin?: string | undefined;
  /** Allowed origin. Defaults to `https://oriz.in`. */
  allowedOrigin?: string;
  /** Storage key. Defaults to `oz-ai:settings`. */
  key?: string;
}

function safeLocalStorage(): Storage | undefined {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
}

function safeOrigin(): string | undefined {
  try {
    return globalThis.location?.origin;
  } catch {
    return undefined;
  }
}

/**
 * Reads the `oriz.in` settings record (`localStorage['oz-ai:settings']`, schema 2) when running on `https://oriz.in`.
 * Returns `undefined` on any other origin, when missing, or when the stored value is not schema 2.
 * API keys are included ONLY when the record sets `shareKeys: true` (or `includeKeys: true`); otherwise `keys` is `{}`.
 */
export function importFromOriz(opts: ImportFromOrizOptions = {}): SharedSettings | undefined {
  const allowedOrigin = opts.allowedOrigin ?? ORIZ_ORIGIN;
  const origin = opts.origin ?? safeOrigin();
  if (origin !== allowedOrigin) return undefined;

  const storage = opts.storage ?? safeLocalStorage();
  if (!storage) return undefined;

  let rawText: string | null;
  try {
    rawText = storage.getItem(opts.key ?? ORIZ_SETTINGS_KEY);
  } catch {
    return undefined;
  }
  if (!rawText) return undefined;

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return undefined;
  }
  return parseSharedSettings(parsed, { trustStoredKeys: false, allowCookies: false, requireSchema2: true });
}

export interface EventTargetLike {
  addEventListener(type: string, listener: (event: { key?: string | null }) => void): void;
  removeEventListener(type: string, listener: (event: { key?: string | null }) => void): void;
}

export interface WatchOrizOptions extends ImportFromOrizOptions {
  /** Event target for `storage` and `oz-ai:settings-changed` events. Defaults to `globalThis.window`. */
  target?: EventTargetLike | undefined;
  /** Read immediately on start. Default true. */
  immediate?: boolean;
}

/**
 * Watches `https://oriz.in` `localStorage['oz-ai:settings']` and calls `onSettings` immediately and on every
 * `storage` (or `oz-ai:settings-changed`) event. Returns a stop function.
 */
export function watchOrizSettings(
  onSettings: (settings: SharedSettings) => void | Promise<void>,
  opts: WatchOrizOptions = {},
): () => void {
  const key = opts.key ?? ORIZ_SETTINGS_KEY;
  const sync = () => {
    const next = importFromOriz(opts);
    if (next) void onSettings(next);
  };
  if (opts.immediate ?? true) sync();

  const target =
    opts.target ??
    (typeof globalThis.window !== 'undefined' ? (globalThis.window as unknown as EventTargetLike) : undefined);
  if (!target) return () => undefined;

  const onStorage = (e: { key?: string | null }) => {
    if (e.key === null || e.key === undefined || e.key === key) sync();
  };
  const onCustom = () => sync();

  target.addEventListener('storage', onStorage);
  target.addEventListener(ORIZ_SETTINGS_EVENT, onCustom);
  return () => {
    target.removeEventListener('storage', onStorage);
    target.removeEventListener(ORIZ_SETTINGS_EVENT, onCustom);
  };
}

/** In-memory `SettingsStore`, useful for tests and stateless runtimes. */
export function createMemoryStore(initial?: SharedSettings): SettingsStore {
  let current = initial ? parseSharedSettings(initial, { trustStoredKeys: true, allowCookies: true }) : undefined;
  const listeners = new Set<(s: SharedSettings) => void>();
  return {
    load: () => current,
    save(next) {
      current = parseSharedSettings(next, { trustStoredKeys: true, allowCookies: true }) ?? emptySharedSettings();
      for (const l of listeners) l(current);
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

/** `SettingsStore` backed by a Web `Storage` (`localStorage` / `sessionStorage`). */
export function createStorageStore(
  storage: Storage | undefined = safeLocalStorage(),
  key = ORIZ_SETTINGS_KEY,
): SettingsStore {
  return {
    load() {
      if (!storage) return undefined;
      try {
        const raw = storage.getItem(key);
        if (!raw) return undefined;
        return parseSharedSettings(JSON.parse(raw), { trustStoredKeys: true, allowCookies: true });
      } catch {
        return undefined;
      }
    },
    save(settings) {
      if (!storage) return;
      storage.setItem(key, JSON.stringify(settings));
    },
  };
}
