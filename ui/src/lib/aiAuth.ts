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
  awaitDesktopOpenRouterOAuthCallback,
  cancelDesktopOpenRouterOAuthListener,
  hasTauriBridge,
  openExternalHttpsUrl,
  startDesktopOpenRouterOAuthListener,
  type DesktopOpenRouterCallbackResult,
  type DesktopOpenRouterListenerStart,
} from '../api/coreClient';
import {
  AI_PROVIDER_DEFAULTS,
  getAiKeyStorageMode,
  getEffectiveAiKeyStorageMode,
  setAiProviderApiKey,
  settingsStore,
  type EffectiveAiKeyStorageMode,
  type StudioSettings,
} from '../state/settingsStore';
import { sanitizeDiscoveryText } from './aiAuthDiscovery';

export const OPENROUTER_AUTH_BASE_URL = 'https://openrouter.ai/auth';
export const PKCE_VERIFIER_SESSION_KEY = 'cgs_openrouter_pkce_verifier';
export const OAUTH_STATE_SESSION_KEY = 'cgs_openrouter_oauth_state';
export const DEFAULT_DETECT_TIMEOUT_MS = 10_000;
export const DEFAULT_EXCHANGE_TIMEOUT_MS = 15_000;
export const DEFAULT_DESKTOP_OAUTH_TIMEOUT_MS = 300_000;

const MAX_DETECT_RESPONSE_BYTES = 256 * 1024;
const MAX_EXCHANGE_RESPONSE_BYTES = 64 * 1024;
const MAX_ERROR_MESSAGE_LENGTH = 240;

const PKCE_CHARSET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~';
const OAUTH_STATE_RE = /^[A-Za-z0-9._~-]{16,128}$/;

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
  const finiteLen = Number.isFinite(length) ? Math.floor(length) : 64;
  const clamped = Math.max(43, Math.min(128, finiteLen));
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
  const trimmed = typeof verifier === 'string' ? verifier.trim() : '';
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

/** Generate a cryptographically random OAuth `state` CSRF nonce (16..128 unreserved chars). */
export function generateOAuthState(length = 32): string {
  const finiteLen = Number.isFinite(length) ? Math.floor(length) : 32;
  const clamped = Math.max(16, Math.min(128, finiteLen));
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
 * Build the OpenRouter OAuth PKCE authorization URL.
 * Validates callback URL scheme (`http:` or `https:`), non-empty `S256` challenge,
 * and binds a cryptographic `state` CSRF parameter.
 */
export function buildOpenRouterAuthUrl(
  callbackUrl: string,
  codeChallenge: string,
  state?: string,
): string {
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

  const resolvedState = state !== undefined ? state.trim() : generateOAuthState();
  if (!OAUTH_STATE_RE.test(resolvedState)) {
    throw new Error('Invalid OpenRouter OAuth state parameter');
  }

  const url = new URL(OPENROUTER_AUTH_BASE_URL);
  url.searchParams.set('callback_url', parsedCallback.toString());
  url.searchParams.set('code_challenge', cleanChallenge);
  url.searchParams.set('code_challenge_method', 'S256');
  url.searchParams.set('state', resolvedState);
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
    const trimmed = typeof val === 'string' ? val.trim() : '';
    return trimmed.length >= 43 && trimmed.length <= 128 ? trimmed : null;
  } catch {
    return null;
  }
}

/** Store the ephemeral OAuth CSRF `state` token in tab-scoped `sessionStorage` only. */
export function storeOAuthState(state: string): void {
  try {
    sessionStorage.setItem(OAUTH_STATE_SESSION_KEY, state);
  } catch {
    // sessionStorage unavailable
  }
}

/** Read and immediately remove the ephemeral OAuth CSRF `state` token from `sessionStorage`. */
export function consumeOAuthState(): string | null {
  try {
    const val = sessionStorage.getItem(OAUTH_STATE_SESSION_KEY);
    sessionStorage.removeItem(OAUTH_STATE_SESSION_KEY);
    const trimmed = val?.trim() ?? '';
    return OAUTH_STATE_RE.test(trimmed) ? trimmed : null;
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

/** Extract `?state=...` from an OAuth callback query string, if present. */
export function extractOpenRouterCallbackState(search: string): string | null {
  try {
    const params = new URLSearchParams(search);
    const state = params.get('state')?.trim() ?? '';
    return state.length > 0 ? state : null;
  } catch {
    return null;
  }
}

/** Extract `?error=...` and optional `?error_description=...` from an OAuth callback query string. */
export function extractOpenRouterCallbackError(
  search: string,
): { error: string; errorDescription: string | null } | null {
  try {
    const params = new URLSearchParams(search);
    const error = params.get('error')?.trim() ?? '';
    if (!error) return null;
    const desc = params.get('error_description')?.trim() ?? '';
    return { error, errorDescription: desc.length > 0 ? desc : null };
  } catch {
    return null;
  }
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function sanitizeAuthErrorText(
  raw: string,
  extraSecrets: readonly string[] = [],
  fallback = 'Authentication request failed',
): string {
  let out = sanitizeDiscoveryText(raw);
  for (const secret of extraSecrets) {
    if (typeof secret !== 'string') continue;
    const trimmed = secret.trim();
    if (trimmed.length < 16) continue;
    out = out.split(trimmed).join('[redacted]');
    const encoded = encodeURIComponent(trimmed);
    if (encoded !== trimmed) {
      out = out.split(encoded).join('[redacted]');
    }
  }
  out = out.trim();
  if (!out) return fallback;
  if (out.length > MAX_ERROR_MESSAGE_LENGTH) {
    return `${out.slice(0, MAX_ERROR_MESSAGE_LENGTH - 3).trimEnd()}...`;
  }
  return out;
}

function formatOAuthErrorMessage(
  error: string,
  errorDescription?: string | null,
  extraSecrets: readonly string[] = [],
): string {
  const cleanErr = sanitizeAuthErrorText(error, extraSecrets, 'oauth_error');
  const cleanDesc =
    typeof errorDescription === 'string' && errorDescription.trim().length > 0
      ? sanitizeAuthErrorText(errorDescription, extraSecrets, '')
      : '';
  const combined = cleanDesc ? `${cleanErr}: ${cleanDesc}` : cleanErr;
  if (combined.length > MAX_ERROR_MESSAGE_LENGTH) {
    return `${combined.slice(0, MAX_ERROR_MESSAGE_LENGTH - 3).trimEnd()}...`;
  }
  return combined;
}

function normalizeTimeoutMs(timeoutMs: number | undefined, fallbackMs: number): number {
  if (timeoutMs === undefined || !Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    return fallbackMs;
  }
  return Math.max(1, Math.floor(timeoutMs));
}

function makeAbortError(reason?: unknown, fallbackMessage = 'Aborted'): Error {
  if (reason instanceof Error) {
    if (reason.name === 'AbortError' || reason.name === 'TimeoutError') {
      return reason;
    }
    const err = new Error(sanitizeAuthErrorText(reason.message, [], fallbackMessage));
    err.name = 'AbortError';
    return err;
  }
  if (typeof DOMException !== 'undefined') {
    return new DOMException(fallbackMessage, 'AbortError');
  }
  const err = new Error(fallbackMessage);
  err.name = 'AbortError';
  return err;
}

function makeTimeoutError(message: string): Error {
  if (typeof DOMException !== 'undefined') {
    return new DOMException(message, 'TimeoutError');
  }
  const err = new Error(message);
  err.name = 'TimeoutError';
  return err;
}

interface ScopedAbort {
  signal: AbortSignal;
  timedOut: () => boolean;
  abortError: () => Error;
  race: <T>(promise: Promise<T>, onCancel?: () => void) => Promise<T>;
  dispose: () => void;
}

function createScopedAbort(
  externalSignal: AbortSignal | undefined,
  timeoutMs: number,
  timeoutMessage: string,
): ScopedAbort {
  const controller = new AbortController();
  let didTimeout = false;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const onExternalAbort = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    controller.abort(externalSignal?.reason);
  };

  if (externalSignal?.aborted) {
    controller.abort(externalSignal.reason);
  } else {
    if (externalSignal) {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
    timer = setTimeout(() => {
      timer = null;
      didTimeout = true;
      controller.abort(makeTimeoutError(timeoutMessage));
    }, timeoutMs);
  }

  const abortError = () =>
    didTimeout
      ? makeTimeoutError(timeoutMessage)
      : makeAbortError(externalSignal?.reason ?? controller.signal.reason);

  const race = <T>(promise: Promise<T>, onCancel?: () => void): Promise<T> => {
    promise.catch(() => {});

    if (controller.signal.aborted) {
      try {
        onCancel?.();
      } catch {
        // Ignore cleanup errors
      }
      return Promise.reject(abortError());
    }

    return new Promise<T>((resolve, reject) => {
      let settled = false;
      let cancelQueued = false;

      const cleanup = () => {
        controller.signal.removeEventListener('abort', onAbort);
      };

      const onAbort = () => {
        if (settled || cancelQueued) return;
        cancelQueued = true;
        try {
          onCancel?.();
        } catch {
          // Ignore cleanup errors
        }
        const err = abortError();
        if (didTimeout || onCancel) {
          settled = true;
          cleanup();
          reject(err);
          return;
        }
        // Defer one microtask so cooperative fetchImpl rejections win while stalled mocks still reject cleanly.
        queueMicrotask(() => {
          if (settled) return;
          settled = true;
          cleanup();
          reject(err);
        });
      };

      controller.signal.addEventListener('abort', onAbort, { once: true });

      promise.then(
        (value) => {
          if (settled) return;
          settled = true;
          cleanup();
          resolve(value);
        },
        (err) => {
          if (settled) return;
          settled = true;
          cleanup();
          reject(err);
        },
      );
    });
  };

  const dispose = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    if (externalSignal) {
      externalSignal.removeEventListener('abort', onExternalAbort);
    }
  };

  return {
    signal: controller.signal,
    timedOut: () => didTimeout,
    abortError,
    race,
    dispose,
  };
}

function cancelResponseBody(res: Response): void {
  try {
    const p = res.body?.cancel?.();
    if (p && typeof p.catch === 'function') {
      void p.catch(() => {});
    }
  } catch {
    // Ignore stream cancel errors
  }
}

type JsonReadResult =
  | { ok: true; value: unknown }
  | { ok: false; reason: 'empty' | 'invalid_json' | 'too_large' };

function formatJsonReadFailureReason(reason: 'empty' | 'invalid_json' | 'too_large'): string {
  if (reason === 'empty') return 'empty response';
  if (reason === 'too_large') return 'response too large';
  return 'invalid JSON response';
}

async function readJsonPayloadSafe(
  res: Response,
  scoped: ScopedAbort,
  maxBytes: number,
): Promise<JsonReadResult> {
  if (scoped.signal.aborted) {
    cancelResponseBody(res);
    throw scoped.abortError();
  }

  if (typeof res.body?.getReader === 'function') {
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let totalBytes = 0;
    let canceled = false;
    const cancelReader = () => {
      if (canceled) return;
      canceled = true;
      void reader.cancel().catch(() => {});
    };
    try {
      while (true) {
        const chunk = await scoped.race(reader.read(), cancelReader);
        if (scoped.signal.aborted) {
          cancelReader();
          throw scoped.abortError();
        }
        if (chunk.done) break;
        if (!(chunk.value instanceof Uint8Array)) continue;
        totalBytes += chunk.value.byteLength;
        if (totalBytes > maxBytes) {
          cancelReader();
          return { ok: false, reason: 'too_large' };
        }
        chunks.push(chunk.value);
      }
    } finally {
      try {
        reader.releaseLock();
      } catch {
        // Ignore releaseLock errors
      }
    }
    if (scoped.signal.aborted) {
      throw scoped.abortError();
    }
    if (totalBytes === 0) return { ok: false, reason: 'empty' };
    const merged = new Uint8Array(totalBytes);
    let offset = 0;
    for (const part of chunks) {
      merged.set(part, offset);
      offset += part.byteLength;
    }
    const raw = new TextDecoder().decode(merged);
    if (!raw.trim()) return { ok: false, reason: 'empty' };
    try {
      return { ok: true, value: JSON.parse(raw) };
    } catch {
      return { ok: false, reason: 'invalid_json' };
    }
  }

  if (typeof res.text === 'function') {
    const raw = await scoped.race(res.text(), () => cancelResponseBody(res));
    if (scoped.signal.aborted) {
      throw scoped.abortError();
    }
    if (typeof raw !== 'string' || !raw.trim()) return { ok: false, reason: 'empty' };
    if (new TextEncoder().encode(raw).byteLength > maxBytes) {
      return { ok: false, reason: 'too_large' };
    }
    try {
      return { ok: true, value: JSON.parse(raw) };
    } catch {
      return { ok: false, reason: 'invalid_json' };
    }
  }

  if (typeof res.json === 'function') {
    try {
      const value = await scoped.race(res.json(), () => cancelResponseBody(res));
      if (scoped.signal.aborted) {
        throw scoped.abortError();
      }
      return { ok: true, value };
    } catch (err) {
      if (scoped.signal.aborted) throw scoped.abortError();
      return { ok: false, reason: 'invalid_json' };
    }
  }

  return { ok: false, reason: 'empty' };
}

function normalizeDetectedAiProviders(raw: unknown): DetectedAiProviders {
  if (!isPlainRecord(raw)) {
    throw new Error('Provider detection failed (invalid payload)');
  }
  const envKeys = isPlainRecord(raw.env_keys) ? raw.env_keys : null;
  const ollama = isPlainRecord(raw.ollama) ? raw.ollama : null;
  return {
    source: 'env',
    ...(typeof raw.server_env_allowed === 'boolean'
      ? { server_env_allowed: raw.server_env_allowed }
      : {}),
    env_keys: {
      anthropic: envKeys?.anthropic === true,
      openai: envKeys?.openai === true,
      gemini: envKeys?.gemini === true,
      openrouter: envKeys?.openrouter === true,
      tng: envKeys?.tng === true,
    },
    local_clis: Array.isArray(raw.local_clis)
      ? raw.local_clis
          .filter(
            (c): c is { id: string; available?: unknown } =>
              isPlainRecord(c) && typeof c.id === 'string' && c.id.trim().length > 0,
          )
          .map((c) => ({
            id: sanitizeDiscoveryText(c.id),
            available: c.available === true,
          }))
          .filter((c) => c.id.length > 0)
      : [],
    ollama: {
      reachable: ollama?.reachable === true,
      models: Array.isArray(ollama?.models)
        ? ollama.models
            .filter((m): m is string => typeof m === 'string')
            .map((m) => sanitizeDiscoveryText(m))
            .filter((m) => m.length > 0)
        : [],
    },
  };
}

/**
 * Query `GET /api/ai/providers/detect` for server env key booleans,
 * installed local CLIs, and local Ollama availability/models.
 */
export async function detectLocalAiProviders(
  apiBase = '',
  fetchImpl: typeof fetch = fetch,
  signal?: AbortSignal,
  timeoutMs: number = DEFAULT_DETECT_TIMEOUT_MS,
): Promise<DetectedAiProviders> {
  const effectiveTimeout = normalizeTimeoutMs(timeoutMs, DEFAULT_DETECT_TIMEOUT_MS);
  const scoped = createScopedAbort(
    signal,
    effectiveTimeout,
    'Provider detection timed out',
  );
  try {
    if (scoped.signal.aborted) {
      throw makeAbortError(signal?.reason);
    }
    const res = await scoped.race(
      fetchImpl(`${apiBase}/api/ai/providers/detect`, {
        method: 'GET',
        signal: scoped.signal,
      }),
    );
    if (!res || typeof res !== 'object') {
      throw new Error('Provider detection failed (invalid response)');
    }
    if (!res.ok) {
      cancelResponseBody(res);
      const statusLabel = Number.isFinite(res.status) ? String(res.status) : 'unknown';
      throw new Error(`Provider detection failed (HTTP ${statusLabel})`);
    }
    const parsed = await readJsonPayloadSafe(res, scoped, MAX_DETECT_RESPONSE_BYTES);
    if (!parsed.ok) {
      throw new Error(`Provider detection failed (${formatJsonReadFailureReason(parsed.reason)})`);
    }
    return normalizeDetectedAiProviders(parsed.value);
  } catch (err) {
    if (scoped.timedOut()) {
      throw makeTimeoutError('Provider detection timed out');
    }
    if (err instanceof Error && (err.name === 'AbortError' || err.name === 'TimeoutError')) {
      throw err;
    }
    if (err instanceof Error) {
      throw new Error(sanitizeAuthErrorText(err.message, [], 'Provider detection failed'));
    }
    throw new Error('Provider detection failed');
  } finally {
    scoped.dispose();
  }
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
  signal?: AbortSignal,
  timeoutMs: number = DEFAULT_EXCHANGE_TIMEOUT_MS,
): Promise<OpenRouterExchangeResult> {
  const cleanCode = typeof code === 'string' ? code.trim() : '';
  const cleanVerifier = typeof codeVerifier === 'string' ? codeVerifier.trim() : '';
  if (!cleanCode || !cleanVerifier) {
    throw new Error('OpenRouter OAuth exchange missing required code or verifier');
  }
  const secrets = [cleanCode, cleanVerifier];
  const effectiveTimeout = normalizeTimeoutMs(timeoutMs, DEFAULT_EXCHANGE_TIMEOUT_MS);
  const scoped = createScopedAbort(
    signal,
    effectiveTimeout,
    'OpenRouter OAuth exchange timed out',
  );
  try {
    if (scoped.signal.aborted) {
      throw makeAbortError(signal?.reason);
    }
    const res = await scoped.race(
      fetchImpl(`${apiBase}/api/ai/oauth/openrouter/exchange`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          code: cleanCode,
          code_verifier: cleanVerifier,
          code_challenge_method: 'S256',
        }),
        signal: scoped.signal,
      }),
    );
    if (!res || typeof res !== 'object') {
      throw new Error('OpenRouter OAuth exchange failed (invalid response)');
    }
    const statusLabel = Number.isFinite(res.status) ? String(res.status) : 'unknown';
    const parsed = await readJsonPayloadSafe(res, scoped, MAX_EXCHANGE_RESPONSE_BYTES);
    const body = parsed.ok && isPlainRecord(parsed.value) ? parsed.value : {};
    const rawKey = typeof body.key === 'string' ? body.key.trim() : '';
    const rawErr = typeof body.error === 'string' ? body.error : '';
    const bodySecrets = rawKey ? [...secrets, rawKey] : secrets;
    const safeErr = rawErr ? sanitizeAuthErrorText(rawErr, bodySecrets, '') : '';

    if (!res.ok) {
      throw new Error(safeErr || `OpenRouter OAuth exchange failed (HTTP ${statusLabel})`);
    }
    if (!parsed.ok) {
      throw new Error(
        `OpenRouter OAuth exchange failed (${formatJsonReadFailureReason(parsed.reason)})`,
      );
    }
    if (!rawKey) {
      throw new Error(safeErr || `OpenRouter OAuth exchange failed (HTTP ${statusLabel})`);
    }
    return {
      key: rawKey,
      provider:
        typeof body.provider === 'string' && body.provider.trim().length > 0
          ? body.provider.trim()
          : 'openrouter',
      source:
        typeof body.source === 'string' && body.source.trim().length > 0
          ? body.source.trim()
          : 'oauth_pkce',
    };
  } catch (err) {
    if (scoped.timedOut()) {
      throw makeTimeoutError('OpenRouter OAuth exchange timed out');
    }
    if (err instanceof Error && (err.name === 'AbortError' || err.name === 'TimeoutError')) {
      throw err;
    }
    if (err instanceof Error) {
      throw new Error(
        sanitizeAuthErrorText(err.message, secrets, 'OpenRouter OAuth exchange failed'),
      );
    }
    throw new Error('OpenRouter OAuth exchange failed');
  } finally {
    scoped.dispose();
  }
}

export interface CompleteOpenRouterOAuthOptions {
  apiBase?: string;
  fetchImpl?: typeof fetch;
  onNotify?: (title: string, subtitle?: string) => void;
  locationSearch?: string;
  locationHref?: string;
  replaceUrl?: (cleanedUrl: string) => void;
  signal?: AbortSignal;
  timeoutMs?: number;
}

export type OpenRouterOAuthCompletionResult =
  | { status: 'idle' }
  | {
      status: 'completed';
      provider: 'openrouter';
      sessionOptIn: boolean;
      storageMode: EffectiveAiKeyStorageMode;
    }
  | { status: 'failed'; error: string };

async function exchangeAndPersistOpenRouterCode(params: {
  code: string;
  verifier: string;
  apiBase?: string;
  fetchImpl?: typeof fetch;
  onNotify?: (title: string, subtitle?: string) => void;
  signal?: AbortSignal;
  timeoutMs?: number;
  rethrowAbort?: boolean;
}): Promise<OpenRouterOAuthCompletionResult> {
  try {
    const exchanged = await exchangeOpenRouterPkceCode(
      params.code,
      params.verifier,
      params.apiBase ?? '',
      params.fetchImpl ?? fetch,
      params.signal,
      params.timeoutMs,
    );
    if (params.signal?.aborted) {
      throw makeAbortError(params.signal.reason);
    }
    const preferredMode = getAiKeyStorageMode('openrouter');
    setAiProviderApiKey('openrouter', exchanged.key, preferredMode);
    const effectiveMode = getEffectiveAiKeyStorageMode('openrouter');
    const sessionOptIn = effectiveMode === 'session';

    const cur = settingsStore.get();
    const prevDefaults = AI_PROVIDER_DEFAULTS[cur.aiProvider];
    const patch: Partial<StudioSettings> = {
      aiProvider: 'openrouter',
      aiBaseUrl: AI_PROVIDER_DEFAULTS.openrouter.baseUrl,
      aiUseServerEnv: false,
    };
    if (!cur.aiModelId || cur.aiModelId === prevDefaults.modelId) {
      patch.aiModelId = AI_PROVIDER_DEFAULTS.openrouter.modelId;
    }
    settingsStore.update(patch);
    const subtitle =
      effectiveMode === 'device'
        ? 'OpenRouter key remembered on this device (excluded from JSON exports)'
        : effectiveMode === 'session'
          ? 'OAuth PKCE session key stored for this browser session (tab only)'
          : 'OpenRouter OAuth key held in memory for this session';
    params.onNotify?.('Signed in with OpenRouter', subtitle);
    return {
      status: 'completed',
      provider: 'openrouter',
      sessionOptIn,
      storageMode: effectiveMode,
    };
  } catch (err) {
    if (params.rethrowAbort) {
      if (params.signal?.aborted) {
        throw makeAbortError(params.signal.reason);
      }
      if (err instanceof Error && (err.name === 'AbortError' || err.name === 'TimeoutError')) {
        throw err;
      }
    }
    params.onNotify?.(
      'OpenRouter OAuth exchange failed',
      'Please retry sign-in from Settings',
    );
    const safeError =
      err instanceof Error
        ? sanitizeAuthErrorText(
            err.message,
            [params.code, params.verifier],
            'OpenRouter OAuth exchange failed',
          )
        : 'OpenRouter OAuth exchange failed';
    return {
      status: 'failed',
      error: safeError,
    };
  }
}

/**
 * Complete any pending OpenRouter OAuth PKCE redirect (`?code=...`, `?state=...`, `?error=...`)
 * at application startup before lazy modals are instantiated.
 */
export async function completePendingOpenRouterOAuth(
  options: CompleteOpenRouterOAuthOptions = {},
): Promise<OpenRouterOAuthCompletionResult> {
  const hasWindow = typeof window !== 'undefined';
  const rawSearch = options.locationSearch ?? (hasWindow ? window.location.search : '');
  const search = typeof rawSearch === 'string' ? rawSearch : '';
  const code = extractOpenRouterCallbackCode(search);
  const callbackState = extractOpenRouterCallbackState(search);
  const errorInfo = extractOpenRouterCallbackError(search);

  let hasRawOAuthParam = false;
  try {
    const searchParams = new URLSearchParams(search);
    hasRawOAuthParam =
      searchParams.has('code') ||
      searchParams.has('state') ||
      searchParams.has('error') ||
      searchParams.has('error_description');
  } catch {
    hasRawOAuthParam = false;
  }

  const hasOAuthParams =
    Boolean(code) || Boolean(callbackState) || Boolean(errorInfo) || hasRawOAuthParam;

  if (!hasOAuthParams) return { status: 'idle' };

  const rawHref = options.locationHref ?? (hasWindow ? window.location.href : '');
  const href = typeof rawHref === 'string' ? rawHref : '';
  if (href) {
    try {
      const cleanedUrl = new URL(href);
      cleanedUrl.searchParams.delete('code');
      cleanedUrl.searchParams.delete('state');
      cleanedUrl.searchParams.delete('error');
      cleanedUrl.searchParams.delete('error_description');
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

  const verifier = consumePkceVerifier();
  const expectedState = consumeOAuthState();

  if (errorInfo) {
    const errMsg = formatOAuthErrorMessage(errorInfo.error, errorInfo.errorDescription, [
      code ?? '',
      verifier ?? '',
      expectedState ?? '',
      callbackState ?? '',
    ]);
    options.onNotify?.('OpenRouter sign-in cancelled or failed', errMsg);
    return { status: 'failed', error: errMsg };
  }

  if (!code) {
    if (expectedState !== null || verifier !== null) {
      const errMsg = 'OpenRouter OAuth callback missing authorization code';
      options.onNotify?.('OpenRouter sign-in failed', errMsg);
      return { status: 'failed', error: errMsg };
    }
    return { status: 'idle' };
  }

  if (!verifier) return { status: 'idle' };

  if (expectedState !== null || callbackState !== null) {
    if (!expectedState || !callbackState || !constantTimeEqual(callbackState, expectedState)) {
      const errMsg = 'OpenRouter OAuth state mismatch';
      options.onNotify?.(
        'OpenRouter OAuth security check failed',
        'OAuth state mismatch; please retry sign-in from Settings',
      );
      return { status: 'failed', error: errMsg };
    }
  }

  return exchangeAndPersistOpenRouterCode({
    code,
    verifier,
    apiBase: options.apiBase,
    fetchImpl: options.fetchImpl,
    onNotify: options.onNotify,
    signal: options.signal,
    timeoutMs: options.timeoutMs,
  });
}

export interface DesktopOpenRouterOAuthBridge {
  hasBridge?: () => boolean;
  startListener?: () => Promise<DesktopOpenRouterListenerStart>;
  openExternalUrl?: (url: string) => Promise<void>;
  awaitCallback?: (listenerId: string) => Promise<DesktopOpenRouterCallbackResult>;
  cancelListener?: (listenerId?: string) => Promise<void>;
}

export interface RunDesktopOpenRouterOAuthOptions {
  apiBase?: string;
  fetchImpl?: typeof fetch;
  onNotify?: (title: string, subtitle?: string) => void;
  onStatus?: (message: string) => void;
  onListenerStarted?: (listenerId: string) => void;
  bridge?: DesktopOpenRouterOAuthBridge;
  signal?: AbortSignal;
  timeoutMs?: number;
}

/**
 * Run OpenRouter OAuth PKCE in the Tauri desktop shell via a loopback HTTP listener
 * and the OS system browser (`tauri-plugin-opener`), never navigating the app WebView away.
 */
export async function runDesktopOpenRouterOAuth(
  options: RunDesktopOpenRouterOAuthOptions = {},
): Promise<OpenRouterOAuthCompletionResult> {
  const bridge = options.bridge ?? {};
  const hasBridge = bridge.hasBridge ?? hasTauriBridge;
  if (!hasBridge()) {
    throw new Error(
      'OpenRouter OAuth PKCE requires the desktop loopback callback bridge or an http/https browser session',
    );
  }

  const startListener = bridge.startListener ?? startDesktopOpenRouterOAuthListener;
  const openExternal = bridge.openExternalUrl ?? openExternalHttpsUrl;
  const awaitCallback = bridge.awaitCallback ?? awaitDesktopOpenRouterOAuthCallback;
  const cancelListener = bridge.cancelListener ?? cancelDesktopOpenRouterOAuthListener;

  const effectiveTimeout = normalizeTimeoutMs(
    options.timeoutMs,
    DEFAULT_DESKTOP_OAUTH_TIMEOUT_MS,
  );
  const scoped = createScopedAbort(
    options.signal,
    effectiveTimeout,
    'OpenRouter OAuth sign-in timed out',
  );
  if (scoped.signal.aborted) {
    scoped.dispose();
    throw makeAbortError(options.signal?.reason);
  }

  let verifier = '';
  let expectedState = '';
  let listenerId = '';
  try {
    const pair = await scoped.race(createPkcePair(64));
    verifier = pair.verifier;
    expectedState = generateOAuthState();

    const started = await scoped.race(startListener());
    if (!isPlainRecord(started)) {
      throw new Error('Desktop OAuth loopback listener returned invalid metadata');
    }
    const rawListenerId =
      typeof started.listener_id === 'string' ? started.listener_id.trim() : '';
    if (!rawListenerId) {
      throw new Error('Desktop OAuth loopback listener missing listener_id');
    }
    listenerId = rawListenerId;
    options.onListenerStarted?.(listenerId);

    const rawCallbackUrl =
      typeof started.callback_url === 'string' ? started.callback_url : '';
    const authUrl = buildOpenRouterAuthUrl(rawCallbackUrl, pair.challenge, expectedState);
    options.onStatus?.('Opening OpenRouter sign-in in your system browser...');
    await scoped.race(openExternal(authUrl));
    options.onStatus?.('Waiting for OpenRouter sign-in callback in your browser...');

    const callback = await scoped.race(awaitCallback(listenerId));
    listenerId = '';

    if (!isPlainRecord(callback)) {
      const errMsg = 'OpenRouter OAuth callback payload was invalid';
      options.onNotify?.('OpenRouter sign-in failed', errMsg);
      return { status: 'failed', error: errMsg };
    }

    const cbError = typeof callback.error === 'string' ? callback.error.trim() : '';
    const cbErrorDesc =
      typeof callback.error_description === 'string' ? callback.error_description : null;
    const cbCode = typeof callback.code === 'string' ? callback.code.trim() : '';
    const cbState = typeof callback.state === 'string' ? callback.state.trim() : '';

    if (cbError) {
      const errMsg = formatOAuthErrorMessage(cbError, cbErrorDesc, [
        cbCode,
        verifier,
        expectedState,
        cbState,
      ]);
      options.onNotify?.('OpenRouter sign-in cancelled or failed', errMsg);
      return { status: 'failed', error: errMsg };
    }

    if (!cbCode) {
      const errMsg = 'OpenRouter OAuth callback missing authorization code';
      options.onNotify?.('OpenRouter sign-in failed', errMsg);
      return { status: 'failed', error: errMsg };
    }

    if (!cbState || !constantTimeEqual(cbState, expectedState)) {
      const errMsg = 'OpenRouter OAuth state mismatch';
      options.onNotify?.(
        'OpenRouter OAuth security check failed',
        'OAuth state mismatch; please retry sign-in from Settings',
      );
      return { status: 'failed', error: errMsg };
    }

    return await exchangeAndPersistOpenRouterCode({
      code: cbCode,
      verifier,
      apiBase: options.apiBase,
      fetchImpl: options.fetchImpl,
      onNotify: options.onNotify,
      signal: scoped.signal,
      timeoutMs: Math.min(effectiveTimeout, DEFAULT_EXCHANGE_TIMEOUT_MS),
      rethrowAbort: true,
    });
  } catch (err) {
    if (scoped.timedOut()) {
      throw makeTimeoutError('OpenRouter OAuth sign-in timed out');
    }
    if (err instanceof Error && (err.name === 'AbortError' || err.name === 'TimeoutError')) {
      throw err;
    }
    if (err instanceof Error) {
      throw new Error(
        sanitizeAuthErrorText(
          err.message,
          [verifier, expectedState],
          'OpenRouter OAuth sign-in failed',
        ),
      );
    }
    throw new Error('OpenRouter OAuth sign-in failed');
  } finally {
    scoped.dispose();
    if (listenerId) {
      await Promise.resolve()
        .then(() => cancelListener(listenerId))
        .catch(() => {});
    }
  }
}
