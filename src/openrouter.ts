/**
 * OpenRouter "Connect" with OAuth PKCE, fully in the browser: no server and no client secret.
 * 1. `startOpenRouterConnect()` stores a verifier in sessionStorage and sends the user to openrouter.ai/auth.
 * 2. OpenRouter sends the user back with `?code=...`; `finishOpenRouterConnect()` trades it for a key.
 */

export const OPENROUTER_AUTH_URL = 'https://openrouter.ai/auth';
export const OPENROUTER_KEYS_URL = 'https://openrouter.ai/api/v1/auth/keys';
const VERIFIER_KEY = 'oz-ai:openrouter-verifier';

const b64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');

export function createCodeVerifier(
  random: (a: Uint8Array<ArrayBuffer>) => Uint8Array = (a) => crypto.getRandomValues(a),
): string {
  return b64url(random(new Uint8Array(32)));
}

/** base64url(SHA-256(verifier)), the S256 code challenge. */
export async function codeChallenge(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return b64url(new Uint8Array(digest));
}

export async function openRouterAuthUrl(callbackUrl: string, verifier: string): Promise<string> {
  const url = new URL(OPENROUTER_AUTH_URL);
  url.searchParams.set('callback_url', callbackUrl);
  url.searchParams.set('code_challenge', await codeChallenge(verifier));
  url.searchParams.set('code_challenge_method', 'S256');
  return url.href;
}

function session(): Storage | undefined {
  try {
    return globalThis.sessionStorage;
  } catch {
    return undefined;
  }
}

/** Saves a verifier and returns the URL to send the user to. The caller does `location.assign(url)`. */
export async function startOpenRouterConnect(callbackUrl: string, storage = session()): Promise<string> {
  const verifier = createCodeVerifier();
  storage?.setItem(VERIFIER_KEY, verifier);
  return openRouterAuthUrl(callbackUrl, verifier);
}

/**
 * Reads `code` from the current URL, trades it for a key and removes the verifier.
 * Returns `undefined` when the URL has no code or no verifier was saved (not an OpenRouter return).
 */
export async function finishOpenRouterConnect(
  opts: { url?: string; storage?: Storage; fetch?: typeof fetch } = {},
): Promise<string | undefined> {
  const storage = opts.storage ?? session();
  const code = new URL(opts.url ?? globalThis.location.href).searchParams.get('code');
  const verifier = storage?.getItem(VERIFIER_KEY);
  if (!code || !verifier) return undefined;
  storage?.removeItem(VERIFIER_KEY);
  const f = opts.fetch ?? fetch;
  const res = await f(OPENROUTER_KEYS_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ code, code_verifier: verifier, code_challenge_method: 'S256' }),
  });
  if (!res.ok) throw new Error(`OpenRouter connect failed: HTTP ${res.status}`);
  const json = (await res.json()) as { key?: string };
  if (!json.key) throw new Error('OpenRouter connect failed: no key in the answer');
  return json.key;
}
