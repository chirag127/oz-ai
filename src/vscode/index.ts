/**
 * `@chirag127/oz-ai/vscode`: the Node chain for VS Code extensions. Keys and pasted cookies live in the editor's
 * `SecretStorage`; order, switches, models, timeouts, retries and privacy live in the `ozAi` settings section.
 * The `vscode` module is not imported here: pass `context.secrets` and `vscode.workspace` from your extension.
 */

import { createRuntimeClient, type RuntimeAiClient, type RuntimeClientOptions } from '../runtime/client.js';
import { emptySharedSettings, parseSharedSettings, type SettingsStore, type SharedSettings } from '../runtime/store.js';

export * from '../runtime/shared.js';

/** The part of `vscode.SecretStorage` oz-ai uses. */
export interface SecretStorageLike {
  get(key: string): PromiseLike<string | undefined>;
  store(key: string, value: string): PromiseLike<void>;
  onDidChange?: (listener: (e: { key: string }) => unknown) => { dispose(): unknown };
}
/** The part of `vscode.WorkspaceConfiguration` oz-ai uses. */
export interface ConfigurationLike {
  get<T>(section: string): T | undefined;
  update(section: string, value: unknown, target?: boolean | number): PromiseLike<void>;
}
/** The part of `vscode.workspace` oz-ai uses. */
export interface WorkspaceLike {
  getConfiguration(section: string): ConfigurationLike;
  onDidChangeConfiguration?: (listener: (e: { affectsConfiguration(section: string): boolean }) => unknown) => {
    dispose(): unknown;
  };
}

/** The settings section (`ozAi.order`, `ozAi.enabled`, ...). */
export const VSCODE_SECTION = 'ozAi';
/** The `SecretStorage` key that holds `{ keys, cookies }` as JSON. */
export const VSCODE_SECRET_KEY = 'oz-ai:credentials';

const FIELDS = [
  'order',
  'enabled',
  'models',
  'customUrl',
  'ollamaUrl',
  'cloudflareAccountId',
  'timeouts',
  'retries',
  'featurePrivacy',
  'english',
] as const;

export interface VscodeStoreOptions {
  secrets: SecretStorageLike;
  workspace: WorkspaceLike;
  section?: string;
}

/** A settings store: credentials in `SecretStorage`, everything else in the workspace settings. */
export function vscodeStore(opts: VscodeStoreOptions): SettingsStore {
  const section = opts.section ?? VSCODE_SECTION;
  const read = async (): Promise<SharedSettings | undefined> => {
    const cfg = opts.workspace.getConfiguration(section);
    const raw: Record<string, unknown> = { schema: 2 };
    for (const f of FIELDS) {
      const v = cfg.get(f);
      if (v !== undefined) raw[f] = v;
    }
    try {
      const secret = await opts.secrets.get(VSCODE_SECRET_KEY);
      if (secret) {
        const parsed = JSON.parse(secret) as { keys?: unknown; cookies?: unknown };
        raw.keys = parsed.keys;
        raw.cookies = parsed.cookies;
      }
    } catch {
      // A broken secret entry: run without saved keys.
    }
    return parseSharedSettings(raw, { trustStoredKeys: true, allowCookies: true });
  };
  return {
    load: read,
    async save(settings) {
      const cfg = opts.workspace.getConfiguration(section);
      const base = emptySharedSettings();
      for (const f of FIELDS) {
        const value = settings[f] ?? base[f as keyof SharedSettings];
        // `true` = user (global) settings: never write secrets or settings into a shared workspace file.
        await cfg.update(f, value, true);
      }
      await opts.secrets.store(
        VSCODE_SECRET_KEY,
        JSON.stringify({ keys: settings.keys, cookies: settings.cookies ?? {} }),
      );
    },
    subscribe(listener) {
      const fire = () => {
        void read().then((s) => s && listener(s));
      };
      const a = opts.workspace.onDidChangeConfiguration?.((e) => {
        if (e.affectsConfiguration(section)) fire();
      });
      const b = opts.secrets.onDidChange?.((e) => {
        if (e.key === VSCODE_SECRET_KEY) fire();
      });
      return () => {
        a?.dispose();
        b?.dispose();
      };
    },
  };
}

/** Saves one key in `SecretStorage` (for a "Set API key" command). An empty value removes it. */
export async function setVscodeKey(secrets: SecretStorageLike, id: string, value: string): Promise<void> {
  let current: { keys?: Record<string, string>; cookies?: Record<string, string> } = {};
  try {
    current = JSON.parse((await secrets.get(VSCODE_SECRET_KEY)) ?? '{}');
  } catch {
    current = {};
  }
  const keys = { ...current.keys };
  if (value.trim()) keys[id] = value.trim();
  else delete keys[id];
  await secrets.store(VSCODE_SECRET_KEY, JSON.stringify({ ...current, keys }));
}

export interface VscodeClientOptions extends Omit<RuntimeClientOptions, 'runtime' | 'store'> {
  /** `context.secrets`. */
  secrets?: SecretStorageLike;
  /** `vscode.workspace`. */
  workspace?: WorkspaceLike;
  /** A custom store instead of secrets plus workspace settings. */
  store?: SettingsStore | null;
}

/** Creates the chain in a VS Code extension host (Node). Uses the global `fetch`. */
export function createVscodeClient(opts: VscodeClientOptions = {}): RuntimeAiClient {
  const { secrets, workspace, store, ...rest } = opts;
  const resolved =
    store === null ? undefined : (store ?? (secrets && workspace ? vscodeStore({ secrets, workspace }) : undefined));
  return createRuntimeClient({ ...rest, runtime: 'vscode', ...(resolved && { store: resolved }) });
}
