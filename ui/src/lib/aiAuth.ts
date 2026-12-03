/**
 * Zero-Friction AI Authentication utilities:
 * - RFC 7636 PKCE `S256` verifier/challenge generator (Web Crypto API)
 * - OpenRouter OAuth PKCE authorization URL builder & callback exchange client
 * - Local AI provider auto-detection client (`GET /api/ai/providers/detect`)
 *
 * Security invariants:
 * - Never writes PKCE verifiers or API keys to `localStorage`.
 * - Never logs OAuth codes, verifiers, or returned API keys.
 */

import {
  AI_PROVIDER_DEFAULTS,
  isAiSessionStorageOptIn,
  setAiSessionApiKey,
  settingsStore,
  type StudioSettings,
} from '../state/settingsStore';

export const OPENROUTER_AUTH_BASE_URL = 'https://openrouter.ai/auth';
export const PKCE_VERIFIER_SESSION_KEY = 'cgs_openrouter_pkce_verifier';

const PKCE_CHARSET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~';

export interface PkcePair {
  verifier: string;
  challenge: string;
  method: 'S256';
}

export interface DetectedEnvKeys {
  anthropic: boolean;
  openai: boolean;
  gemini: boolean;
  openrouter: boolean;
  tng: boolean;
}

export interface DetectedLocalCli {
  id: string;
  available: boolean;
}

export interface DetectedOllamaStatus {
  reachable: boolean;
  models: string[];
}

export interface DetectedAiProviders {
  source: 'env';
  server_env_allowed?: boolean;
  env_keys: DetectedEnvKeys;
  local_clis: DetectedLocalCli[];
  ollama: DetectedOllamaStatus;
}

export interface OpenRouterExchangeResult {
  key: string;
  provider: string;
  source: string;
}

const BASE64URL_ALPHABET =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

/** Encode a byte array as unpadded URL-safe Base64 (RFC 4648 Section 5). */
export function base64UrlEncode(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const hasB1 = i + 1 < bytes.length;
    const hasB2 = i + 2 < bytes.length;
    const b1 = hasB1 ? bytes[i + 1] : 0;
    const b2 = hasB2 ? bytes[i + 2] : 0;
    const triplet = (b0 << 16) | (b1 << 8) | b2;
    out += BASE64URL_ALPHABET[(triplet >> 18) & 0x3f];
    out += BASE64URL_ALPHABET[(triplet >> 12) & 0x3f];
    if (hasB1) out += BASE64URL_ALPHABET[(triplet >> 6) & 0x3f];
    if (hasB2) out += BASE64URL_ALPHABET[triplet & 0x3f];
  }
  return out;
}

/**
 * Generate a cryptographically random RFC 7636 PKCE `code_verifier`
 * of length 43..128 using unreserved URI characters `[A-Za-z0-9-._~]`.
 */
export function generatePkceVerifier(length = 64): string {
  const clamped = Math.max(43, Math.min(128, Math.floor(length)));
  const random = new Uint8Array(clamped);
  const cryptoObj = globalThis.crypto;
  if (!cryptoObj || typeof cryptoObj.getRandomValues !== 'function') {
    throw new Error('Web Crypto API getRandomValues is unavailable');
  }
  cryptoObj.getRandomValues(random);
  let out = '';
  for (let i = 0; i < clamped; i++) {
    out += PKCE_CHARSET[random[i] % PKCE_CHARSET.length];
  }
  return out;
}

/**
 * Compute RFC 7636 PKCE `S256` challenge: `BASE64URL(SHA-256(ASCII(verifier)))`.
 */
export async function computePkceChallenge(verifier: string): Promise<string> {
  const trimmed = verifier.trim();
  if (trimmed.length < 43 || trimmed.length > 128) {
    throw new Error('PKCE verifier must be between 43 and 128 characters');
  }
  const cryptoObj = globalThis.crypto;
  if (!cryptoObj?.subtle || typeof cryptoObj.subtle.digest !== 'function') {
    throw new Error('Web Crypto SubtleCrypto SHA-256 is unavailable');
  }
  const data = new TextEncoder().encode(trimmed);
  const digest = await cryptoObj.subtle.digest('SHA-256', data);
  return base64UrlEncode(new Uint8Array(digest));
}

/** Generate a fresh RFC 7636 `S256` PKCE verifier + challenge pair. */
export async function createPkcePair(length = 64): Promise<PkcePair> {
  const verifier = generatePkceVerifier(length);
  const challenge = await computePkceChallenge(verifier);
  return { verifier, challenge, method: 'S256' };
}

/**
 * Build the OpenRouter OAuth PKCE authorization URL.
 * Validates callback URL scheme (`http:` or `https:`) and non-empty `S256` challenge.
 */
export function buildOpenRouterAuthUrl(callbackUrl: string, codeChallenge: string): string {
  const cleanCallback = callbackUrl.trim();
  const cleanChallenge = codeChallenge.trim();
  if (!cleanChallenge || !/^[A-Za-z0-9_-]{32,128}$/.test(cleanChallenge)) {
    throw new Error('Invalid PKCE S256 code_challenge');
  }
  let parsedCallback: URL;
  try {
    parsedCallback = new URL(cleanCallback);
  } catch {
    throw new Error('Invalid OpenRouter OAuth callback_url');
  }
  if (parsedCallback.protocol !== 'http:' && parsedCallback.protocol !== 'https:') {
    throw new Error('OpenRouter OAuth callback_url must use http or https');
  }

  const url = new URL(OPENROUTER_AUTH_BASE_URL);
  url.searchParams.set('callback_url', parsedCallback.toString());
  url.searchParams.set('code_challenge', cleanChallenge);
  url.searchParams.set('code_challenge_method', 'S256');
  return url.toString();
}

/** Store the ephemeral PKCE verifier in tab-scoped `sessionStorage` only. */
export function storePkceVerifier(verifier: string): void {
  try {
    sessionStorage.setItem(PKCE_VERIFIER_SESSION_KEY, verifier);
  } catch {
    // sessionStorage unavailable
  }
}

/** Read and immediately remove the ephemeral PKCE verifier from `sessionStorage`. */
export function consumePkceVerifier(): string | null {
  try {
    const val = sessionStorage.getItem(PKCE_VERIFIER_SESSION_KEY);
    sessionStorage.removeItem(PKCE_VERIFIER_SESSION_KEY);
    return val && val.trim().length >= 43 ? val.trim() : null;
  } catch {
    return null;
  }
}

/** Extract `?code=...` from an OAuth callback query string, if present. */
export function extractOpenRouterCallbackCode(search: string): string | null {
  try {
    const params = new URLSearchParams(search);
    const code = params.get('code')?.trim() ?? '';
    return code.length > 0 ? code : null;
  } catch {
    return null;
  }
}

/**
 * Query `GET /api/ai/providers/detect` for server env key booleans,
 * installed local CLIs, and local Ollama availability/models.
 */
export async function detectLocalAiProviders(
  apiBase = '',
  fetchImpl: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<DetectedAiProviders> {
  const res = await fetchImpl(`${apiBase}/api/ai/providers/detect`, {
    method: 'GET',
    signal,
  });
  if (!res.ok) {
    throw new Error(`Provider detection failed (HTTP ${res.status})`);
  }
  const data = (await res.json()) as Partial<DetectedAiProviders>;
  return {
    source: 'env',
    ...(typeof data.server_env_allowed === 'boolean'
      ? { server_env_allowed: data.server_env_allowed }
      : {}),
    env_keys: {
      anthropic: Boolean(data.env_keys?.anthropic),
      openai: Boolean(data.env_keys?.openai),
      gemini: Boolean(data.env_keys?.gemini),
      openrouter: Boolean(data.env_keys?.openrouter),
      tng: Boolean(data.env_keys?.tng),
    },
    local_clis: Array.isArray(data.local_clis)
      ? data.local_clis.map((c) => ({
          id: String(c?.id ?? ''),
          available: Boolean(c?.available),
        }))
      : [],
    ollama: {
      reachable: Boolean(data.ollama?.reachable),
      models: Array.isArray(data.ollama?.models)
        ? data.ollama.models.map((m) => String(m)).filter((m) => m.length > 0)
        : [],
    },
  };
}

/**
 * Exchange an OpenRouter OAuth PKCE `code` + `code_verifier` via the local server
 * (`POST /api/ai/oauth/openrouter/exchange`).
 */
export async function exchangeOpenRouterPkceCode(
  code: string,
  codeVerifier: string,
  apiBase = '',
  fetchImpl: typeof fetch = fetch,
): Promise<OpenRouterExchangeResult> {
  const res = await fetchImpl(`${apiBase}/api/ai/oauth/openrouter/exchange`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      code: code.trim(),
      code_verifier: codeVerifier.trim(),
      code_challenge_method: 'S256',
    }),
  });
  const body = (await res.json().catch(() => ({}))) as Partial<OpenRouterExchangeResult> & {
    error?: string;
  };
  if (!res.ok || !body.key) {
    throw new Error(body.error || `OpenRouter OAuth exchange failed (HTTP ${res.status})`);
  }
  return {
    key: String(body.key),
    provider: String(body.provider ?? 'openrouter'),
    source: String(body.source ?? 'oauth_pkce'),
  };
}

export interface CompleteOpenRouterOAuthOptions {
  apiBase?: string;
  fetchImpl?: typeof fetch;
  onNotify?: (title: string, subtitle?: string) => void;
  locationSearch?: string;
  locationHref?: string;
  replaceUrl?: (cleanedUrl: string) => void;
}

export type OpenRouterOAuthCompletionResult =
  | { status: 'idle' }
  | { status: 'completed'; provider: 'openrouter'; sessionOptIn: boolean }
  | { status: 'failed'; error: string };

/**
 * Complete any pending OpenRouter OAuth PKCE redirect (`?code=...`) at application startup
 * before lazy modals are instantiated.
 */
export async function completePendingOpenRouterOAuth(
  options: CompleteOpenRouterOAuthOptions = {},
): Promise<OpenRouterOAuthCompletionResult> {
  const hasWindow = typeof window !== 'undefined';
  const search = options.locationSearch ?? (hasWindow ? window.location.search : '');
  const code = extractOpenRouterCallbackCode(search);
  if (!code) return { status: 'idle' };

  const verifier = consumePkceVerifier();
  if (!verifier) return { status: 'idle' };

  const href = options.locationHref ?? (hasWindow ? window.location.href : '');
  if (href) {
    try {
      const cleanedUrl = new URL(href);
      cleanedUrl.searchParams.delete('code');
      const nextUrl = cleanedUrl.toString();
      if (options.replaceUrl) {
        options.replaceUrl(nextUrl);
      } else if (hasWindow) {
        window.history.replaceState({}, document.title, nextUrl);
      }
    } catch {
      // Ignore history errors in restricted frames
    }
  }

  try {
    const exchanged = await exchangeOpenRouterPkceCode(
      code,
      verifier,
      options.apiBase ?? '',
      options.fetchImpl ?? fetch,
    );
    const sessionOptIn = isAiSessionStorageOptIn();
    setAiSessionApiKey(exchanged.key, sessionOptIn);
    const cur = settingsStore.get();
    const prevDefaults = AI_PROVIDER_DEFAULTS[cur.aiProvider];
    const patch: Partial<StudioSettings> = {
      aiProvider: 'openrouter',
      aiBaseUrl: AI_PROVIDER_DEFAULTS.openrouter.baseUrl,
    };
    if (!cur.aiModelId || cur.aiModelId === prevDefaults.modelId) {
      patch.aiModelId = AI_PROVIDER_DEFAULTS.openrouter.modelId;
    }
    settingsStore.update(patch);
    options.onNotify?.(
      'Signed in with OpenRouter',
      sessionOptIn
        ? 'OAuth PKCE session key stored in sessionStorage (tab only)'
        : 'OAuth PKCE session key stored in memory only',
    );
    return { status: 'completed', provider: 'openrouter', sessionOptIn };
  } catch (err) {
    options.onNotify?.(
      'OpenRouter OAuth exchange failed',
      'Please retry sign-in from Settings',
    );
    return {
      status: 'failed',
      error: err instanceof Error ? err.message : 'OpenRouter OAuth exchange failed',
    };
  }
}
