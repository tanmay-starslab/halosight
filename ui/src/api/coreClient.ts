import { hashSeed } from '../utils/sharedHelpers';
import { resolveSnapshotSuiteLabel } from '../utils/simCodeLabels';
import { parseSpiceAbsorbers, type SpiceAbsorber } from '../lib/spiceAbsorbers';
import {
  APP_VERSION,
  DEFAULT_B_TURB_KMS,
  EMISSION_LINE_MAP,
  EMISSION_LINES_12,
  FIELD_MAP,
  IONS_16,
  LIBRARY_B_TURB_KMS,
  LIBRARY_SIIV_LINE,
  SPECTRA_LINE_CATALOG,
} from '../data/catalog';
import { parseLineCatalog, setLineCatalog, type CatalogLine, type LineCatalog } from '../lib/lineCatalog';
import { volumeDecodeClient } from '../workers/volumeDecodeClient';
import { getIonAtomicLine, snrPerPixel } from '../lib/kinematics';
import { BINARY_ACCEPT, isNumericArray, readPayload } from './binaryPayload';
import { parseCellAttribution, type CellAttribution } from '../lib/cellContribution';
import {
  DEFAULT_COALESCER_TTL_MS,
  RequestCoalescer,
  appendRefreshQueryParam,
  type CoalesceOptions,
  type InvalidationListener,
} from '../lib/requestCoalescer';
import {
  coreAbortRegistry,
  createLinkedAbort,
  inFlightTracker,
} from './requestScheduler';
export {
  DEFAULT_COALESCER_TTL_MS,
  RequestCoalescer,
  appendRefreshQueryParam,
  type CoalesceOptions,
  type InvalidationListener,
  type RequestCoalescerOptions,
} from '../lib/requestCoalescer';
export {
  KeyedAbortController,
  coreAbortRegistry,
  createDebouncedAbortableTask,
  createInFlightTracker,
  createLinkedAbort,
  inFlightTracker,
  isAbortError,
  type DebouncedAbortOptions,
  type DebouncedAbortableTask,
  type InFlightJob,
  type InFlightListener,
  type InFlightSnapshot,
  type InFlightTracker,
  type InFlightWorkspace,
} from './requestScheduler';

import type {
  CloudyModelId,
  CosmicObject,
  EmissionLineId,
  EngineMode,
  FieldId,
  IonSpectrum,
  LosProfileSample,
  MultiMessengerIntegrals,
  RayGeometry,
  RenderMode,
  ScaleId,
  SightlineAnomalyFlag,
  SightlineProvenanceCapsule,
  SpectraControls,
  UpdateAsset,
  UpdateCheckResult,
  VoigtComponent,
  VolumeCube,
} from '../types';

export interface ScalePhysicsConfig {
  unit: 'pc' | 'kpc' | 'Mpc';
  defaultVelWindow: number;
  minVelWindow: number;
  maxVelWindow: number;
  velStep: number;
  defaultImpactB: number;
}

export const SCALE_PHYSICS: Record<ScaleId, ScalePhysicsConfig> = {
  ISM: {
    unit: 'pc',
    defaultVelWindow: 250,
    minVelWindow: 100,
    maxVelWindow: 800,
    velStep: 25,
    defaultImpactB: 0.28,
  },
  CGM: {
    unit: 'kpc',
    defaultVelWindow: 600,
    minVelWindow: 200,
    maxVelWindow: 1500,
    velStep: 50,
    defaultImpactB: 0.28,
  },
  ICM: {
    unit: 'Mpc',
    defaultVelWindow: 1200,
    minVelWindow: 400,
    maxVelWindow: 2500,
    velStep: 50,
    defaultImpactB: 0.25,
  },
  IGM: {
    unit: 'Mpc',
    defaultVelWindow: 800,
    minVelWindow: 250,
    maxVelWindow: 2000,
    velStep: 50,
    defaultImpactB: 0.30,
  },
};

export function getCanonicalUnit(object: Pick<CosmicObject, 'scale' | 'unit'>): CosmicObject['unit'] {
  if (object.scale === 'ISM') return object.unit === 'AU' ? 'AU' : 'pc';
  if (object.scale === 'CGM') return 'kpc';
  return 'Mpc';
}

export function unitToKpcFactor(unit: CosmicObject['unit']): number {
  if (unit === 'AU') return 4.8481368e-9;
  if (unit === 'pc') return 1e-3;
  if (unit === 'Mpc') return 1e3;
  return 1;
}

export interface PhysicalRayBounds {
  unit: CosmicObject['unit'];
  halfBox: number;
  maxImpact: number;
  step: number;
  toKpc: number;
}

function niceSliderStep(maxVal: number): number {
  const raw = Math.max(1e-4, maxVal / 120);
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const norm = raw / mag;
  const mult = norm <= 1.5 ? 1 : norm <= 3.5 ? 2 : norm <= 7.5 ? 5 : 10;
  return Number((mult * mag).toPrecision(2));
}

export function getPhysicalRayBounds(
  object: Pick<CosmicObject, 'scale' | 'boxSize' | 'unit'>,
): PhysicalRayBounds {
  const unit = getCanonicalUnit(object);
  const fallbackBox =
    object.scale === 'ISM' ? 50 : object.scale === 'CGM' ? 320 : object.scale === 'ICM' ? 8 : 20;
  const rawBox = Number.isFinite(object.boxSize) && object.boxSize > 0 ? object.boxSize : fallbackBox;
  const halfBox = Math.max(1e-4, rawBox * 0.5);
  const maxImpact = halfBox * 0.92;
  return {
    unit,
    halfBox,
    maxImpact,
    step: niceSliderStep(maxImpact),
    toKpc: unitToKpcFactor(unit),
  };
}

/**
 * Default sightline length [kpc] per scale, mirroring `ScaleLinePreset::sightline_length_kpc`
 * in `cgs-core/src/voigt_fit.rs`: CGM and ICM traverse the halo from -R to +R (catalog
 * `r200c`, in kpc), ISM and IGM cross the box once (SALSA, Nelson et al. 2025,
 * arXiv:2510.19904); always clamped to the box. Returns 0 when no finite positive length exists.
 */
export function sightlineLengthKpc(scale: string, rHaloKpc: number, boxKpc: number): number {
  const ok = (x: number) => Number.isFinite(x) && x > 0;
  let len = Infinity;
  if ((scale === 'CGM' || scale === 'ICM') && ok(rHaloKpc)) len = 2 * rHaloKpc;
  if (ok(boxKpc)) len = Math.min(len, boxKpc);
  return Number.isFinite(len) ? len : 0;
}

/** Default ray length [kpc] for an object; falls back to the historical 1.1 x box. */
export function defaultRayLengthKpc(
  object: Pick<CosmicObject, 'scale' | 'boxSize' | 'unit' | 'r200c'>,
): number {
  const bounds = getPhysicalRayBounds(object);
  const boxKpc = 2 * bounds.halfBox * bounds.toKpc;
  return sightlineLengthKpc(object.scale, object.r200c ?? NaN, boxKpc) || boxKpc * 1.1;
}

export function formatPhysicalLength(
  val: number,
  unit: CosmicObject['unit'],
  compact = false,
): string {
  if (!Number.isFinite(val) || val <= 0) return `0 ${unit}`;
  if (val < 1) return `${val.toFixed(2)} ${unit}`;
  if (val < 10) return `${compact ? val.toFixed(1) : val.toFixed(2)} ${unit}`;
  if (val < 100) return `${compact ? Math.round(val) : val.toFixed(1)} ${unit}`;
  return `${Math.round(val)} ${unit}`;
}

/**
 * Detect whether the frontend is running inside the Tauri desktop WebView.
 */
export function isTauriRuntime(): boolean {
  if (typeof window === 'undefined') return false;
  const win = window as unknown as Record<string, unknown>;
  return (
    '__TAURI_INTERNALS__' in win ||
    '__TAURI__' in win ||
    window.location.protocol === 'tauri:' ||
    window.location.hostname === 'tauri.localhost' ||
    (window.location.protocol !== 'http:' && window.location.protocol !== 'https:')
  );
}

let configuredApiBase: string | null = null;
let desktopAuthToken = '';
let desktopBackendError: string | null = null;
let desktopBackendFailed = false;
const wrappedFetchWindows = new WeakSet<object>();
const linkRoutingWindows = new WeakSet<object>();

/**
 * Resolve API base URL for both browser-served (cgs-server) and Tauri desktop webview
 * (`tauri://localhost` or `http://tauri.localhost` where `window.__TAURI_INTERNALS__` is present).
 */
export function getApiBase(): string {
  if (configuredApiBase !== null) return configuredApiBase;
  if (desktopBackendFailed) return '';
  if (typeof window === 'undefined') return '';
  return isTauriRuntime() ? 'http://127.0.0.1:8790' : '';
}

export let API_BASE = getApiBase();

export function getDesktopAuthToken(): string {
  return desktopAuthToken;
}

export function getDesktopBackendError(): string | null {
  return desktopBackendError;
}

const MAX_TIMER_DELAY_MS = 2_147_483_647;
const MAX_ERROR_BODY_BYTES = 16 * 1024;
const MAX_API_ERROR_MESSAGE_LEN = 280;

const API_SECRET_LITERAL_RE =
  /(?:[Bb][Ee][Aa][Rr][Ee][Rr]\s+[A-Za-z0-9._~+/=-]{6,}|[Bb][Aa][Ss][Ii][Cc]\s+[A-Za-z0-9._~+/=-]{8,}|eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}|(?<![A-Za-z0-9])(?:sk-[A-Za-z0-9_-]{8,}|AIza[0-9A-Za-z_-]{16,}|gh[pousr]_[A-Za-z0-9]{12,}|github_pat_[A-Za-z0-9_]{16,}|glpat-[A-Za-z0-9_-]{16,}|xox[baprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16})\b)/g;

const API_SECRET_QUERY_RE =
  /(?:(?<![A-Za-z0-9_-])|(?<=%(?:3[Ff]|26|3[Bb]|20|22|27)))(x-tng-api-key|live[_-]?token|session[_-]?token|auth[_-]?token|bearer[_-]?token|access[_-]?token|refresh[_-]?token|id[_-]?token|client[_-]?secret|api[_-]?key|code[_-]?verifier|password|secret|token|key|code|state)(=|%3[Dd])(?:(?!%(?:26|23|3[Bb]|20|22|27))[^\s&;#\x22\x27,])+/gi;

const API_SECRET_KV_RE =
  /(\\\x22|[\x22\x27]?)\b(x-tng-api-key|authorization|set-cookie|cookie|password|client[_-]?secret|live[_-]?token|session[_-]?token|auth[_-]?token|bearer[_-]?token|access[_-]?token|refresh[_-]?token|id[_-]?token|code[_-]?verifier|api[_-]?key|secret)\1\s*([:=])\s*(?:\\\x22(?:[^\x22\\]|\\.)*\\\x22|\x22(?:[^\x22\\]|\\.)*\x22|\x27(?:[^\x27\\]|\\.)*\x27|(?:(?:bearer|basic|token|api[_-]?key|key|oauth)\s+)?[^\s&,;}\]]+)/gi;

const HTML_OR_XML_BODY_RE =
  /^<(?:!doctype|html|head|body|title|h[1-6]|div|p|section|main|script|style|\?xml|error)\b/i;

function makeAbortError(reason?: unknown, fallbackMessage = 'Aborted'): Error {
  if (reason instanceof Error) return reason;
  const msg = typeof reason === 'string' && reason.trim() ? reason.trim() : fallbackMessage;
  if (typeof DOMException !== 'undefined') {
    return new DOMException(msg, 'AbortError');
  }
  const err = new Error(msg);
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

function awaitWithCallerSignal<T>(task: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return task;
  if (signal.aborted) {
    return Promise.reject(makeAbortError(signal.reason));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      reject(makeAbortError(signal.reason));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    task.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      },
    );
  });
}

function stripAsciiControlChars(text: string): string {
  let out = '';
  let last = 0;
  let inRun = false;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    const isControl = code < 0x20 || code === 0x7f;
    if (isControl) {
      if (!inRun) {
        if (i > last) out += text.slice(last, i);
        out += ' ';
        inRun = true;
      }
      last = i + 1;
    } else {
      inRun = false;
    }
  }
  if (last === 0) return text;
  if (last < text.length) out += text.slice(last);
  return out;
}

/**
 * Schedule a timeout bound to `window` (when available) or `globalThis`, returning
 * an idempotent cancel callback that always clears on the exact host that scheduled it.
 * @internal
 */
export function scheduleManagedTimeout(callback: () => void, delayMs: number): () => void {
  const safeDelay =
    Number.isFinite(delayMs) && delayMs >= 0
      ? Math.min(Math.floor(delayMs), MAX_TIMER_DELAY_MS)
      : 0;
  const win =
    typeof window !== 'undefined' && typeof window.setTimeout === 'function' ? window : null;
  if (win) {
    const clearFn =
      typeof win.clearTimeout === 'function'
        ? win.clearTimeout.bind(win)
        : globalThis.clearTimeout.bind(globalThis);
    const id = win.setTimeout(callback, safeDelay);
    let cleared = false;
    return () => {
      if (cleared) return;
      cleared = true;
      clearFn(id);
    };
  }
  const id = globalThis.setTimeout(callback, safeDelay);
  let cleared = false;
  return () => {
    if (cleared) return;
    cleared = true;
    globalThis.clearTimeout(id);
  };
}

/**
 * Strip control characters, redact tokens/API keys/credentials (including the active
 * desktop launch token and any caller-supplied secrets), and bound length for safe UI errors.
 * @internal
 */
export function sanitizeApiErrorText(
  raw: string,
  extraSecrets: readonly string[] = [],
): string {
  if (typeof raw !== 'string') return '';
  let out = stripAsciiControlChars(raw)
    .replace(API_SECRET_LITERAL_RE, '[redacted]')
    .replace(API_SECRET_QUERY_RE, '$1$2[redacted]')
    .replace(API_SECRET_KV_RE, '$1$2$1$3[redacted]');
  const secretsToScrub = desktopAuthToken ? [desktopAuthToken, ...extraSecrets] : extraSecrets;
  for (const secret of secretsToScrub) {
    if (typeof secret !== 'string') continue;
    const trimmed = secret.trim();
    if (trimmed.length < 6) continue;
    out = out.split(trimmed).join('[redacted]');
    const encoded = encodeURIComponent(trimmed);
    if (encoded !== trimmed) {
      out = out.split(encoded).join('[redacted]');
    }
  }
  out = out.replace(/\s+/g, ' ').trim();
  if (out.length > MAX_API_ERROR_MESSAGE_LEN) {
    return `${out.slice(0, MAX_API_ERROR_MESSAGE_LEN - 3).trimEnd()}...`;
  }
  return out;
}

async function readBoundedResponseText(
  res: Response,
  maxBytes = MAX_ERROR_BODY_BYTES,
  signal?: AbortSignal,
): Promise<{ text: string; truncated: boolean; readFailed: boolean }> {
  if (!res || res.bodyUsed) {
    return { text: '', truncated: false, readFailed: false };
  }
  const body = res.body;
  if (signal?.aborted) {
    if (body && !body.locked && typeof body.cancel === 'function') {
      await body.cancel(signal.reason).catch(() => undefined);
    }
    return { text: '', truncated: false, readFailed: true };
  }
  if (body && typeof body.getReader === 'function') {
    const reader = body.getReader();
    const onAbort = () => {
      void reader.cancel(signal?.reason).catch(() => undefined);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    const chunks: Uint8Array[] = [];
    let total = 0;
    let truncated = false;
    try {
      while (true) {
        if (signal?.aborted) {
          return { text: '', truncated: false, readFailed: true };
        }
        const { value, done } = await reader.read();
        if (signal?.aborted) {
          return { text: '', truncated: false, readFailed: true };
        }
        if (done) break;
        if (!value || value.byteLength === 0) continue;
        const remaining = maxBytes - total;
        if (remaining <= 0) {
          truncated = true;
          await reader.cancel().catch(() => undefined);
          break;
        }
        if (value.byteLength > remaining) {
          chunks.push(value.subarray(0, remaining));
          total += remaining;
          truncated = true;
          await reader.cancel().catch(() => undefined);
          break;
        }
        chunks.push(value);
        total += value.byteLength;
      }
    } catch {
      return { text: '', truncated: false, readFailed: true };
    } finally {
      signal?.removeEventListener('abort', onAbort);
      try {
        reader.releaseLock();
      } catch {
        // ignore if already released
      }
    }
    if (total === 0) {
      return { text: '', truncated, readFailed: false };
    }
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return {
      text: new TextDecoder('utf-8', { fatal: false }).decode(merged),
      truncated,
      readFailed: false,
    };
  }
  if (typeof res.text === 'function') {
    try {
      const full = await res.text();
      if (full.length > maxBytes) {
        return { text: full.slice(0, maxBytes), truncated: true, readFailed: false };
      }
      return { text: full, truncated: false, readFailed: false };
    } catch {
      return { text: '', truncated: false, readFailed: true };
    }
  }
  if (typeof res.json === 'function') {
    try {
      const val = await res.json();
      if (val === null || val === undefined) {
        return { text: '', truncated: false, readFailed: false };
      }
      const serialized = JSON.stringify(val);
      if (typeof serialized !== 'string') {
        return { text: '', truncated: false, readFailed: false };
      }
      if (serialized.length > maxBytes) {
        return { text: serialized.slice(0, maxBytes), truncated: true, readFailed: false };
      }
      return { text: serialized, truncated: false, readFailed: false };
    } catch {
      return { text: '', truncated: false, readFailed: true };
    }
  }
  return { text: '', truncated: false, readFailed: false };
}

export interface ReadApiErrorOptions {
  extraSecrets?: readonly string[];
  /** Ordered JSON fields to inspect for error text (defaults to `['error', 'detail', 'message']`). */
  fields?: readonly string[];
  /** Prefix extracted detail with `HTTP <status>: ` when not already prefixed. */
  includeStatusPrefix?: boolean;
  /** Custom fallback when the body has no usable detail (defaults to `HTTP <status>`). */
  fallback?: string;
  /** When true, only accept JSON error fields and ignore plain-text/HTML bodies. */
  jsonOnly?: boolean;
  /** Optional abort signal to cancel reading a stalled error body. */
  signal?: AbortSignal;
}

/**
 * Parse a non-2xx HTTP response body into an honest, secret-redacted, length-bounded
 * message without crashing on empty, non-JSON, HTML, binary, or truncated bodies.
 * @internal
 */
export async function readApiErrorMessage(
  res: Response,
  options: ReadApiErrorOptions = {},
): Promise<string> {
  const status = typeof res.status === 'number' && Number.isFinite(res.status) ? res.status : 0;
  const baseStatus = status > 0 ? `HTTP ${status}` : 'HTTP error';
  const rawStatusText = sanitizeApiErrorText(res.statusText || '', options.extraSecrets);
  const statusText = rawStatusText && rawStatusText !== String(status) ? rawStatusText : '';
  const hasExplicitFallback = options.fallback !== undefined;
  const fallback = hasExplicitFallback
    ? options.fallback!
    : statusText
      ? options.includeStatusPrefix
        ? `${baseStatus}: ${statusText}`
        : `${baseStatus} ${statusText}`
      : baseStatus;
  const withPrefix = (msg: string): string =>
    options.includeStatusPrefix && !msg.startsWith(baseStatus) ? `${baseStatus}: ${msg}` : msg;

  const contentType = (res.headers?.get?.('content-type') ?? '').split(';')[0].trim().toLowerCase();
  const { text, truncated, readFailed } = await readBoundedResponseText(
    res,
    MAX_ERROR_BODY_BYTES,
    options.signal,
  );
  if (readFailed) {
    return fallback;
  }
  const trimmed = text.trim();
  if (!trimmed) {
    return fallback;
  }

  const looksJson = contentType.includes('json') || trimmed.startsWith('{') || trimmed.startsWith('[');
  if (looksJson) {
    if (truncated) {
      if (options.jsonOnly) return fallback;
      const base = hasExplicitFallback && fallback ? fallback : baseStatus;
      return options.includeStatusPrefix && base === baseStatus
        ? `${baseStatus}: truncated error response`
        : `${base} (truncated error response)`;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      if (options.jsonOnly) return fallback;
      const base = hasExplicitFallback && fallback ? fallback : baseStatus;
      return options.includeStatusPrefix && base === baseStatus
        ? `${baseStatus}: invalid JSON error response`
        : `${base} (invalid JSON error response)`;
    }
    if (typeof parsed === 'string') {
      const clean = sanitizeApiErrorText(parsed, options.extraSecrets);
      return clean ? withPrefix(clean) : fallback;
    }
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const rec = parsed as Record<string, unknown>;
      const fields = options.fields ?? ['error', 'detail', 'message'];
      for (const field of fields) {
        const val = rec[field];
        if (typeof val === 'string') {
          const clean = sanitizeApiErrorText(val, options.extraSecrets);
          if (clean) return withPrefix(clean);
        } else if (val && typeof val === 'object' && !Array.isArray(val)) {
          const nested = (val as Record<string, unknown>).message;
          if (typeof nested === 'string') {
            const clean = sanitizeApiErrorText(nested, options.extraSecrets);
            if (clean) return withPrefix(clean);
          }
        }
      }
    }
    return fallback;
  }

  if (options.jsonOnly) {
    return fallback;
  }

  if (
    contentType.includes('html') ||
    contentType.includes('xml') ||
    HTML_OR_XML_BODY_RE.test(trimmed)
  ) {
    return fallback;
  }

  if (
    contentType.startsWith('image/') ||
    contentType.startsWith('audio/') ||
    contentType.startsWith('video/') ||
    contentType === 'application/octet-stream' ||
    contentType === 'application/fits' ||
    contentType === 'application/x-cgs-bin'
  ) {
    return fallback;
  }

  const clean = sanitizeApiErrorText(trimmed, options.extraSecrets);
  if (!clean) {
    return fallback;
  }
  const suffix = truncated && !clean.endsWith('...') ? '...' : '';
  return `${baseStatus}: ${clean}${suffix}`;
}

/**
 * Safely parse a 2xx JSON response body, turning empty, HTML, or malformed/truncated
 * JSON payloads into honest sanitized errors without leaking raw response bodies.
 * @internal
 */
export async function readJsonPayload<T>(res: Response, context?: string): Promise<T> {
  const status = typeof res.status === 'number' && Number.isFinite(res.status) ? res.status : 0;
  const statusTag = status > 0 ? `HTTP ${status}` : 'HTTP error';
  const prefix = context ? `${context}: ` : '';
  const contentType = (res.headers?.get?.('content-type') ?? '').toLowerCase();
  if (contentType.includes('text/html')) {
    throw new Error(`${prefix}Expected JSON but received HTML (${statusTag})`);
  }
  if (typeof res.text !== 'function' && typeof res.json === 'function') {
    let parsedFallback: unknown;
    try {
      parsedFallback = await res.json();
    } catch {
      throw new Error(`${prefix}Malformed JSON response (${statusTag})`);
    }
    if (parsedFallback === null || parsedFallback === undefined) {
      throw new Error(`${prefix}Unexpected empty JSON payload (${statusTag})`);
    }
    return parsedFallback as T;
  }
  let rawText: string;
  try {
    rawText = await res.text();
  } catch {
    throw new Error(`${prefix}Failed to read JSON response body (${statusTag})`);
  }
  const trimmed = rawText.trim();
  if (!trimmed) {
    throw new Error(`${prefix}Empty JSON response body (${statusTag})`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    throw new Error(`${prefix}Malformed JSON response (${statusTag})`);
  }
  if (parsed === null || parsed === undefined) {
    throw new Error(`${prefix}Unexpected empty JSON payload (${statusTag})`);
  }
  return parsed as T;
}

function installDesktopFetchAuth(): void {
  if (typeof window === 'undefined' || typeof window.fetch !== 'function') {
    return;
  }
  if (wrappedFetchWindows.has(window)) {
    return;
  }
  const nativeFetch = window.fetch.bind(window);
  window.fetch = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const token = desktopAuthToken;
    const base = API_BASE;
    if (token && base) {
      const urlStr =
        typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url;
      const isRootRelativeApi =
        urlStr === '/api' ||
        urlStr.startsWith('/api/') ||
        urlStr.startsWith('/api?') ||
        urlStr === '/live' ||
        urlStr.startsWith('/live/') ||
        urlStr.startsWith('/live?');
      if (isRootRelativeApi) {
        const target = `${base}${urlStr}`;
        const headers = new Headers(
          init?.headers ?? (input instanceof Request ? input.headers : undefined),
        );
        if (!headers.has('Authorization')) {
          headers.set('Authorization', `Bearer ${token}`);
        }
        if (typeof input === 'string' || input instanceof URL) {
          return nativeFetch(target, { ...init, headers });
        }
        return nativeFetch(new Request(target, input), { ...init, headers });
      }
      let matchesEmbeddedApi = false;
      try {
        const expected = new URL(base);
        const resolved = new URL(urlStr, window.location?.href || 'http://localhost/');
        matchesEmbeddedApi =
          (resolved.protocol === 'http:' || resolved.protocol === 'https:') &&
          resolved.origin === expected.origin &&
          (resolved.pathname === '/api' ||
            resolved.pathname.startsWith('/api/') ||
            resolved.pathname === '/live' ||
            resolved.pathname.startsWith('/live/'));
      } catch {
        matchesEmbeddedApi = false;
      }
      if (matchesEmbeddedApi) {
        const headers = new Headers(
          init?.headers ?? (input instanceof Request ? input.headers : undefined),
        );
        if (!headers.has('Authorization')) {
          headers.set('Authorization', `Bearer ${token}`);
        }
        return nativeFetch(input, { ...init, headers });
      }
    }
    return nativeFetch(input, init);
  };
  wrappedFetchWindows.add(window);
}

/**
 * Configure the dynamically discovered embedded Tauri server base URL and per-launch token.
 */
export function configureEmbeddedServer(baseUrl: string, token = ''): void {
  const cleanBase = baseUrl.trim().replace(/\/+$/, '');
  configuredApiBase = cleanBase;
  API_BASE = cleanBase;
  desktopAuthToken = token.trim();
  desktopBackendError = null;
  desktopBackendFailed = false;
  if (desktopAuthToken) {
    installDesktopFetchAuth();
  }
}

export interface EmbeddedServerConfig {
  port: number;
  base_url: string;
  token: string;
  portals_ready?: boolean;
  docs_ready?: boolean;
  toolkits_ready?: boolean;
  scripts_ready?: boolean;
  os_version?: string | null;
}

let desktopOsVersion = '';
/** OS name and version from the desktop host, '' in a browser. */
export function getDesktopOsVersion(): string {
  return desktopOsVersion;
}

/**
 * Discover the dynamic loopback port and per-launch auth token from the Tauri host
 * via `get_embedded_server_config`. No-op in browser mode.
 */
type TauriInvoke = <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;

function tauriInvoke(): TauriInvoke | null {
  if (!isTauriRuntime() || typeof window === 'undefined') return null;
  const win = window as unknown as {
    __TAURI__?: { core?: { invoke?: TauriInvoke } };
    __TAURI_INTERNALS__?: { invoke?: TauriInvoke };
  };
  const invoke = win.__TAURI__?.core?.invoke ?? win.__TAURI_INTERNALS__?.invoke;
  return typeof invoke === 'function' ? invoke : null;
}

export interface InitDesktopBackendOptions {
  maxWaitMs?: number;
  initialDelayMs?: number;
}

export async function initDesktopBackend(
  options: InitDesktopBackendOptions = {},
): Promise<EmbeddedServerConfig | null> {
  desktopBackendError = null;
  desktopBackendFailed = false;
  const invoke = tauriInvoke();
  if (!invoke) return null;

  const maxWaitMs = Math.max(0, options.maxWaitMs ?? 30_000);
  let delayMs = Math.max(1, options.initialDelayMs ?? 50);
  const startedAt = Date.now();

  while (true) {
    try {
      const cfg = await invoke<EmbeddedServerConfig>('get_embedded_server_config');
      if (cfg && typeof cfg.base_url === 'string' && cfg.base_url.trim()) {
        configureEmbeddedServer(cfg.base_url, typeof cfg.token === 'string' ? cfg.token : '');
        desktopOsVersion = typeof cfg.os_version === 'string' ? cfg.os_version.trim() : '';
        return cfg;
      }
      desktopBackendFailed = true;
      desktopBackendError = 'Embedded server returned an empty configuration.';
      configuredApiBase = '';
      API_BASE = '';
      desktopAuthToken = '';
      return null;
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : String(err || 'Embedded server failed to start.');
      const elapsed = Date.now() - startedAt;
      const retryable = /\bnot ready\b/i.test(msg);
      if (retryable && elapsed < maxWaitMs) {
        const waitMs = Math.min(delayMs, Math.max(1, maxWaitMs - elapsed));
        await new Promise((resolve) => setTimeout(resolve, waitMs));
        delayMs = Math.min(500, Math.round(delayMs * 1.5));
        continue;
      }
      desktopBackendFailed = true;
      desktopBackendError = msg;
      // Never fall back to an unauthenticated hardcoded :8790 port inside Tauri,
      // which could route desktop requests to an unrelated local process.
      configuredApiBase = '';
      API_BASE = '';
      desktopAuthToken = '';
      return null;
    }
  }
}

export interface HealthResponse {
  status: string;
  cores?: number;
  memory_mb?: number;
  version?: string;
}

export interface SubvolumeFilterOptions {
  center_kpc?: [number, number, number];
  radius_kpc?: number;
  max_cells?: number;
}

export interface StreamingLoadStats {
  /** How the view centre was chosen. */
  center_source?: string;
  shards_total: number;
  shards_read: number;
  shards_skipped: number;
  raw_cells_scanned: number;
  cells_loaded: number;
  cropped_by_radius: boolean;
  strided_by_budget: boolean;
  /** Cells in the selection per cell loaded, when the budget thinned the load. */
  stride_factor?: number;
  /** `full`, `stride` (every k-th cell) or `blocks` (contiguous blocks, patchy). */
  sampling?: string;
  /** True when mass, SFR and dust of each kept cell were multiplied by `stride_factor`. */
  extensive_rescaled?: boolean;
  star_stride_factor?: number;
  /** How the stars were thinned: `stride` (mass and light rescaled) or `blocks` (not). */
  star_sampling?: string;
  elapsed_ms: number;
  /** Unit fallbacks and placeholder values the loader used; absent when there were none. */
  unit_warnings?: string[];
  /** Reader string emitted by the bridge (e.g. `"yt 4.4.0 (flash_hdf5)"`). */
  reader?: string;
}

export interface SnapshotOpenResponse {
  ok: boolean;
  object: CosmicObject;
  latencyMs: number;
  source: 'rust-local';
  message?: string;
  streamingStats?: StreamingLoadStats;
}


function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Check for new releases via GET /api/check-update, with graceful fallback.
 */
export async function checkForUpdates(): Promise<UpdateCheckResult> {
  const controller = new AbortController();
  const clearTimer = scheduleManagedTimeout(
    () => controller.abort(makeTimeoutError('Update check timed out')),
    5000,
  );
  try {
    const res = await fetch(`${API_BASE}/api/check-update`, { signal: controller.signal });
    if (res.ok) {
      const json = await readJsonPayload<Partial<UpdateCheckResult>>(res);
      if (json && typeof json === 'object' && !Array.isArray(json)) {
        return {
          current_version: json.current_version || APP_VERSION,
          latest_version: json.latest_version || APP_VERSION,
          update_available: Boolean(json.update_available),
          release_url:
            json.release_url || 'https://github.com/tanmay-starslab/halosight/releases',
          notes: json.notes || '',
          assets: Array.isArray(json.assets) ? json.assets : [],
          platform: json.platform || 'desktop',
          arch: json.arch || 'universal',
          status: json.status || 'up_to_date',
        };
      }
    }
  } catch {
    // fallback below
  } finally {
    clearTimer();
  }
  return {
    current_version: APP_VERSION,
    latest_version: APP_VERSION,
    update_available: false,
    release_url: 'https://github.com/tanmay-starslab/halosight/releases',
    notes: '',
    assets: [],
    platform: 'desktop',
    arch: 'universal',
    status: 'offline',
  };
}

export interface DesktopUpdateStatus {
  enabled: boolean;
  available: boolean;
  version: string | null;
  notes: string | null;
}

export interface DesktopUpdateCheckOutcome {
  status: DesktopUpdateStatus | null;
  error: string | null;
}

/**
 * Ask the desktop shell's signed updater (`desktop_update_check`), preserving any
 * invocation/manifest error so UI callers can distinguish failed checks from unsigned builds.
 */
export async function desktopUpdateCheckDetailed(): Promise<DesktopUpdateCheckOutcome> {
  const invoke = tauriInvoke();
  if (!invoke) return { status: null, error: null };
  try {
    const status = await invoke<DesktopUpdateStatus>('desktop_update_check');
    return { status, error: null };
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err || 'Desktop updater check failed');
    return { status: null, error };
  }
}

/**
 * Ask the desktop shell's signed updater (`desktop_update_check`). Returns null in the browser,
 * in older shells, or when the check fails, so callers fall back to download links.
 */
export async function desktopUpdateCheck(): Promise<DesktopUpdateStatus | null> {
  const { status } = await desktopUpdateCheckDetailed();
  return status;
}

export interface DesktopUpdateProgress {
  stage: 'downloading' | 'downloaded' | 'installing' | 'restarting';
  downloaded_bytes: number;
  total_bytes: number | null;
}

type TauriEventListen = <T>(
  event: string,
  handler: (ev: { payload?: T }) => void,
) => Promise<() => void>;

/** Runs one shell update command while forwarding `cgs-update-progress` events. */
async function runUpdateCommand(
  command: 'desktop_update_download' | 'desktop_update_install',
  expectedVersion?: string,
  onProgress?: (progress: DesktopUpdateProgress) => void,
): Promise<void> {
  const invoke = tauriInvoke();
  if (!invoke) throw new Error('In-app updates need the desktop app');
  let unlisten: (() => void) | null = null;
  let cleanedUp = false;
  if (onProgress && typeof window !== 'undefined') {
    const listen = (window as unknown as { __TAURI__?: { event?: { listen?: TauriEventListen } } })
      .__TAURI__?.event?.listen;
    if (typeof listen === 'function') {
      try {
        const stop = await listen<DesktopUpdateProgress>('cgs-update-progress', (ev) => {
          if (!cleanedUp && ev?.payload) {
            onProgress(ev.payload);
          }
        });
        if (cleanedUp) {
          stop();
        } else {
          unlisten = stop;
        }
      } catch {
        // Ignore progress listener setup failures so the command itself can proceed
      }
    }
  }
  try {
    await invoke<void>(command, expectedVersion ? { expectedVersion } : undefined);
  } finally {
    cleanedUp = true;
    if (unlisten) {
      try {
        unlisten();
      } catch {
        // ignore unlisten failures
      }
    }
  }
}

/** Background step: download and verify, keep the package in the shell. Nothing is installed. */
export function desktopUpdateDownload(
  expectedVersion?: string,
  onProgress?: (progress: DesktopUpdateProgress) => void,
): Promise<void> {
  return runUpdateCommand('desktop_update_download', expectedVersion, onProgress);
}

/** Install the downloaded package (downloading first when none is kept) and restart. */
export function desktopUpdateInstall(
  expectedVersion?: string,
  onProgress?: (progress: DesktopUpdateProgress) => void,
): Promise<void> {
  return runUpdateCommand('desktop_update_install', expectedVersion, onProgress);
}

export function hasTauriBridge(): boolean {
  return tauriInvoke() !== null;
}

export interface DesktopOpenRouterListenerStart {
  listener_id: string;
  callback_url: string;
}

export interface DesktopOpenRouterCallbackResult {
  code?: string | null;
  state?: string | null;
  error?: string | null;
  error_description?: string | null;
}

/** Open an `https://` URL in the OS system browser via Tauri's opener plugin. */
export async function openExternalHttpsUrl(rawUrl: string): Promise<void> {
  const invoke = tauriInvoke();
  if (!invoke) {
    throw new Error('Desktop external browser bridge is unavailable');
  }
  const base = typeof window !== 'undefined' && window.location?.href ? window.location.href : 'https://openrouter.ai/';
  const safeHref = externalHttpsUrl(rawUrl, base);
  if (!safeHref) {
    throw new Error('External browser URL must use https without embedded credentials');
  }
  await invoke<void>('plugin:opener|open_url', { url: safeHref });
}

export async function startDesktopOpenRouterOAuthListener(): Promise<DesktopOpenRouterListenerStart> {
  const invoke = tauriInvoke();
  if (!invoke) {
    throw new Error('Desktop OAuth loopback bridge is unavailable');
  }
  return invoke<DesktopOpenRouterListenerStart>('start_openrouter_oauth_listener');
}

export async function awaitDesktopOpenRouterOAuthCallback(
  listenerId: string,
): Promise<DesktopOpenRouterCallbackResult> {
  const invoke = tauriInvoke();
  if (!invoke) {
    throw new Error('Desktop OAuth loopback bridge is unavailable');
  }
  return invoke<DesktopOpenRouterCallbackResult>('await_openrouter_oauth_callback', { listenerId });
}

export async function cancelDesktopOpenRouterOAuthListener(listenerId?: string): Promise<void> {
  const invoke = tauriInvoke();
  if (!invoke) return;
  await invoke<void>('cancel_openrouter_oauth_listener', {
    listenerId: listenerId ?? null,
  }).catch(() => undefined);
}

/** The absolute URL when `raw` leaves the app over https; null for app, loopback, relative, other schemes and userinfo. */
export function externalHttpsUrl(raw: string, base: string): string | null {
  try {
    const url = new URL(raw, base);
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

/**
 * Desktop only. Tauri opens window.open and target=_blank to the app or the embedded server as pop-out
 * windows (onNewWindow in tauri.conf.json) and drops everything else, so https links go to the system
 * browser through the opener plugin instead.
 */
export function installDesktopLinkRouting(win: Window = window): boolean {
  const invoke = tauriInvoke();
  if (!invoke) return false;
  if (linkRoutingWindows.has(win)) return true;
  const openExternal = (url: string) => {
    invoke<void>('plugin:opener|open_url', { url }).catch((err) => console.warn('Could not open link', err));
  };
  const nativeOpen = win.open.bind(win);
  win.open = (url?: string | URL, target?: string, features?: string) => {
    const href = url === undefined ? null : externalHttpsUrl(String(url), win.location.href);
    if (!href) return nativeOpen(url, target, features);
    openExternal(href);
    return null;
  };
  win.document?.addEventListener('click', (ev) => {
    if (ev.defaultPrevented || ev.button !== 0) return;
    const link = (ev.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
    if (!link || link.target.toLowerCase() !== '_blank' || link.hasAttribute('download')) return;
    const href = externalHttpsUrl(link.href, win.location.href);
    if (!href) return;
    ev.preventDefault();
    openExternal(href);
  });
  linkRoutingWindows.add(win);
  return true;
}

/** The release installer matching this desktop's OS and CPU (server reports Rust OS/ARCH names). */
export function pickInstallerAsset(
  assets: UpdateAsset[],
  platform: string,
  arch: string,
): UpdateAsset | undefined {
  const isArm64 = arch === 'aarch64' || arch === 'arm64';
  const archTags = isArm64
    ? platform === 'linux'
      ? ['aarch64', 'arm64']
      : ['aarch64']
    : platform === 'linux'
      ? ['amd64', 'x86_64', 'x64']
      : ['x64'];
  const exts =
    platform === 'macos'
      ? ['.dmg']
      : platform === 'windows'
        ? ['-setup.exe', '.msi']
        : platform === 'linux'
          ? ['.AppImage', '.deb', '.rpm']
          : [];
  for (const ext of exts) {
    for (const tag of archTags) {
      const hit = assets.find((a) => a.name.endsWith(ext) && a.name.includes(tag));
      if (hit) return hit;
    }
  }
  return undefined;
}

/**
 * Check if the local Rust cgs-server is alive.
 */
export async function checkBackendHealth(): Promise<HealthResponse | null> {
  const controller = new AbortController();
  const clearTimer = scheduleManagedTimeout(
    () => controller.abort(makeTimeoutError('Backend health check timed out')),
    1400,
  );
  try {
    const res = await fetch(`${API_BASE}/api/telemetry`, { signal: controller.signal });
    if (!res.ok) return null;
    const tel = await readJsonPayload<Record<string, unknown>>(res);
    if (!tel || typeof tel !== 'object' || Array.isArray(tel)) return null;
    return {
      status: 'ok',
      cores: tel.cpu_cores as number | undefined,
      memory_mb: tel.ram_used_mb as number | undefined,
      version: tel.version as string | undefined,
    };
  } catch {
    return null;
  } finally {
    clearTimer();
  }
}

export interface SimulationInspectResult {
  format: string;
  sim_code: string;
  display_name: string;
  root_path: string;
  shard_count: number;
  shards: string[];
  total_bytes: number;
  part_types?: {
    gas: number;
    dm: number;
    stars: number;
    bh: number;
  };
  redshift?: number | null;
  box_size_kpc?: number | null;
  grid_dims?: [number, number, number] | null;
  is_multifile?: boolean;
  estimated_ram_gb?: number;
  recommended_mode?: string;
  inspect_ms?: number;
  [key: string]: unknown;
}

export interface LocalTextFileReadResponse {
  path: string;
  filename: string;
  size_bytes: number;
  content: string;
}

/**
 * Read a confined local astronomy text file (.csv, .tsv, .dat, .ecsv, .reg)
 * via `GET /api/fs/read` (used by desktop/Tauri native drag-and-drop).
 */
export async function readLocalTextFile(filePath: string): Promise<LocalTextFileReadResponse> {
  const res = await fetch(`${API_BASE}/api/fs/read?path=${encodeURIComponent(filePath)}`);
  if (!res.ok) {
    throw new Error(await readApiErrorMessage(res));
  }
  return readJsonPayload<LocalTextFileReadResponse>(res);
}

/**
 * Open a local simulation snapshot, multi-file snapdir, FITS 3D cube, or NPZ volume
 * via Rust cgs-server (POST /api/simulation/open with fallback to POST /api/snapshot/open).
 * Rejects with the server's error, or when cgs-server is unreachable.
 */
export async function openNativeSnapshot(
  pathOrPreset: string,
  presetObject?: CosmicObject,
  filter?: SubvolumeFilterOptions,
): Promise<SnapshotOpenResponse> {
  const t0 = performance.now();
  const lowerPath = pathOrPreset.toLowerCase();
  const isFits = /\.(fits|fit|fts)$/.test(lowerPath);
  const isNpz = /\.(npz|npy)$/.test(lowerPath);
  const defaultFormatLabel = isFits
    ? 'FITS 3D Cube'
    : isNpz
      ? 'NPZ Volume'
      : /snapdir[_-]/i.test(lowerPath)
        ? 'Multi-File HDF5'
        : 'Local HDF5';

  const filterFields: Record<string, unknown> = {};
  if (filter?.center_kpc) filterFields.center_kpc = filter.center_kpc;
  if (typeof filter?.radius_kpc === 'number' && Number.isFinite(filter.radius_kpc) && filter.radius_kpc > 0) {
    filterFields.radius_kpc = filter.radius_kpc;
  }
  if (typeof filter?.max_cells === 'number' && Number.isFinite(filter.max_cells) && filter.max_cells > 0) {
    filterFields.max_cells = Math.round(filter.max_cells);
  }

  const postOpen = async (endpoint: string) =>
    fetch(`${API_BASE}${endpoint}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(
        endpoint === '/api/snapshot/open'
          ? { path_or_preset: pathOrPreset, ...filterFields }
          : { path: pathOrPreset, ...filterFields },
      ),
    });

  let res: Response;
  try {
    res = await postOpen('/api/simulation/open');
    if (res.status === 404 || res.status === 405) {
      res = await postOpen('/api/snapshot/open');
    }
  } catch (err) {
    // Without cgs-server nothing can be opened: report it instead of inventing a load.
    const detail = sanitizeApiErrorText(err instanceof Error ? err.message : String(err));
    throw new Error(`cgs-server not reachable (${detail})`);
  }
  if (!res.ok) {
    throw new Error(await readApiErrorMessage(res));
  }
  const data = await readJsonPayload<Record<string, any>>(res);
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error('Malformed snapshot open response');
  }
  const meta = data.meta ?? {};
  const latencyMs = Number(data.kdtree_build_ms ?? data.latency_ms ?? (performance.now() - t0));
  const defaultScale: CosmicObject['scale'] = isFits ? 'ISM' : 'CGM';
  const streamingStats: StreamingLoadStats | undefined =
    data.streaming_stats && typeof data.streaming_stats === 'object'
      ? (data.streaming_stats as StreamingLoadStats)
      : undefined;
  const reader = typeof streamingStats?.reader === 'string' && streamingStats.reader.trim()
    ? streamingStats.reader.trim()
    : undefined;
  const scale = (data.scale ?? defaultScale) as CosmicObject['scale'];
  const unitRaw = String(data.unit ?? meta.unit ?? '');
  const hasExplicitUnit =
    unitRaw === 'AU' || unitRaw === 'pc' || unitRaw === 'kpc' || unitRaw === 'Mpc';
  const unit: CosmicObject['unit'] = hasExplicitUnit
    ? (unitRaw as CosmicObject['unit'])
    : scale === 'ICM' || scale === 'IGM'
      ? 'Mpc'
      : scale === 'ISM'
        ? 'pc'
        : 'kpc';
  const rawRvirKpc = Number(meta.rvir_kpc);
  const rawBoxKpc = Number(meta.box_size_kpc ?? data.box_size_kpc);
  const rawBox = Number(data.box_size ?? meta.box_size);
  const kpcBox =
    Number.isFinite(rawRvirKpc) && rawRvirKpc > 0
      ? rawRvirKpc * 2
      : Number.isFinite(rawBoxKpc) && rawBoxKpc > 0
        ? rawBoxKpc
        : !hasExplicitUnit && Number.isFinite(rawBox) && rawBox > 0
          ? rawBox
          : null;
  const boxSize =
    kpcBox !== null
      ? kpcBox / unitToKpcFactor(unit)
      : hasExplicitUnit && Number.isFinite(rawBox) && rawBox > 0
        ? rawBox
        : scale === 'ICM'
          ? 8
          : scale === 'IGM'
            ? 20
            : scale === 'ISM'
              ? 50
              : 320;
  const base = presetObject ?? {
    id: `native-${hashSeed(pathOrPreset).toString(16)}`,
    name: meta.name || pathOrPreset.split('/').pop() || 'Local Simulation',
    scale,
    suite: resolveSnapshotSuiteLabel(
      String(meta.format ?? data.format ?? ''),
      reader,
      defaultFormatLabel,
    ),
    redshift: Number(meta.redshift ?? data.redshift ?? 0.0),
    massLabel:
      data.mass_label ??
      (Number(data.shard_count) > 1
        ? `${Number(data.shard_count)} shards`
        : isFits
          ? 'FITS 3D Cube'
          : 'Local Simulation'),
    boxSize,
    unit,
    cells: Number(meta.num_cells ?? data.cells ?? 100_000),
    hdf5Path: pathOrPreset,
    ...(reader ? { reader } : {}),
  };
  return {
    ok: true,
    object: {
      ...base,
      cells: Number(meta.num_cells ?? data.cells ?? base.cells),
      hdf5Path: pathOrPreset,
      ...(reader ? { reader } : {}),
      ...(Array.isArray(meta.center_kpc) && streamingStats?.center_source
        ? { centerKpc: meta.center_kpc, centerSource: streamingStats.center_source }
        : {}),
    },
    latencyMs,
    source: 'rust-local',
    streamingStats,
  };
}

interface PackfileStatusEntrySummary {
  object_id: string;
  level: number;
  field: string;
  dims?: [number, number, number];
  dtype?: string;
}

interface PackfileStatusFilePayload {
  filename: string;
  valid?: boolean;
  entry_count?: number;
  entries_truncated?: boolean;
  entries?: PackfileStatusEntrySummary[];
}

/**
 * Shared in-flight coalescer & short-TTL (15s) cache for read-only status and
 * environment probe endpoints (`/api/backends/status`, `/api/envs`,
 * `/api/toolkits/<id>/status`).
 */
export const statusRequestCoalescer = new RequestCoalescer({
  defaultTtlMs: DEFAULT_COALESCER_TTL_MS,
});

export interface StatusFetchOptions extends CoalesceOptions {
  apiBase?: string;
  fetchImpl?: typeof fetch;
}

async function readStatusErrorMessage(resp: Response): Promise<string> {
  return readApiErrorMessage(resp);
}

/**
 * Coalesced JSON `GET` helper for read-only status/environment endpoints.
 *
 * - Concurrent callers share a single in-flight HTTP request.
 * - Successful responses are cached for `ttlMs` (default 15s).
 * - Errors/non-2xx responses are never cached.
 * - `refresh: true` bypasses the client cache and appends `?refresh=true`
 *   (or `&refresh=true`) to also bypass server-side status probe caches.
 */
export function fetchCoalescedStatusJson<T>(
  path: string,
  opts: StatusFetchOptions = {},
): Promise<T> {
  const base = opts.apiBase ?? API_BASE;
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  const url = `${base}${normalizedPath}`;
  const fetcher: typeof fetch = opts.fetchImpl ?? ((input, init) => fetch(input, init));

  return statusRequestCoalescer.get<T>(
    url,
    async (requestUrl, signal) => {
      const resp = await fetcher(requestUrl, { signal });
      if (!resp.ok) {
        throw new Error(await readStatusErrorMessage(resp));
      }
      return readJsonPayload<T>(resp);
    },
    {
      refresh: opts.refresh,
      ttlMs: opts.ttlMs,
      signal: opts.signal,
    },
  );
}

/** Coalesced fetch for `GET /api/backends/status[?refresh=true]`. */
export function fetchBackendsStatusJson<T = unknown>(
  opts: StatusFetchOptions = {},
): Promise<T> {
  return fetchCoalescedStatusJson<T>('/api/backends/status', opts);
}

/** Coalesced fetch for `GET /api/envs[?sizes=1][&refresh=true]`. */
export function fetchEnvsStatusJson<T = unknown>(
  opts: StatusFetchOptions & { sizes?: boolean } = {},
): Promise<T> {
  const path = opts.sizes ? '/api/envs?sizes=1' : '/api/envs';
  return fetchCoalescedStatusJson<T>(path, opts);
}

/** Coalesced fetch for `GET /api/toolkits/<id>/status[?refresh=true]`. */
export function fetchToolkitStatusJson<T = unknown>(
  toolkitId: string,
  opts: StatusFetchOptions = {},
): Promise<T> {
  return fetchCoalescedStatusJson<T>(
    `/api/toolkits/${encodeURIComponent(toolkitId)}/status`,
    opts,
  );
}

/** Invalidate cached status/env entries (all entries or matching key/path prefix). */
export function invalidateStatusCaches(keyOrPrefix?: string): void {
  statusRequestCoalescer.invalidate(keyOrPrefix);
}

/** Subscribe to status cache invalidations (used to keep secondary caches in sync). */
export function onStatusCacheInvalidated(listener: InvalidationListener): () => void {
  return statusRequestCoalescer.onInvalidate(listener);
}

/**
 * Invalidate all client-side environment, backend, and toolkit status caches
 * after any `/api/envs/*` mutation (install, update, repair, remove, cancel,
 * cache clear) completes.
 */
export function notifyEnvMutationCompleted(): void {
  statusRequestCoalescer.invalidate('/api/envs');
  statusRequestCoalescer.invalidate('/api/backends/status');
  statusRequestCoalescer.invalidate('/api/toolkits/');
}

interface PackfileStatusPayload {
  pack_dir_configured?: boolean;
  offline_ready?: boolean;
  files?: PackfileStatusFilePayload[];
}

let packfileStatusCache: { fetchedAt: number; payload: PackfileStatusPayload | null } | null = null;
const PACKFILE_STATUS_CACHE_TTL_MS = 10_000;

export async function fetchPackfileStatusCached(
  signal?: AbortSignal,
  opts: { refresh?: boolean } = {},
): Promise<PackfileStatusPayload | null> {
  const forceRefresh = opts.refresh === true;
  if (!forceRefresh && packfileStatusCache && Date.now() - packfileStatusCache.fetchedAt < PACKFILE_STATUS_CACHE_TTL_MS) {
    return packfileStatusCache.payload;
  }
  const cacheGen = clientDatasetCacheGeneration;
  try {
    const url = forceRefresh
      ? appendRefreshQueryParam(`${API_BASE}/api/packfile/status`)
      : `${API_BASE}/api/packfile/status`;
    const res = await fetch(url, { signal });
    if (!res.ok) {
      if (cacheGen === clientDatasetCacheGeneration) {
        packfileStatusCache = { fetchedAt: Date.now(), payload: null };
      }
      return null;
    }
    const payload = (await res.json()) as PackfileStatusPayload;
    if (cacheGen === clientDatasetCacheGeneration) {
      packfileStatusCache = { fetchedAt: Date.now(), payload };
    }
    return payload;
  } catch (err) {
    if (signal?.aborted) throw err;
    return null;
  }
}

export function buildCandidatePackfileObjectIds(object: CosmicObject): string[] {
  const out: string[] = [];
  const push = (id: string | undefined | null) => {
    const trimmed = id?.trim();
    if (trimmed && !out.includes(trimmed)) {
      out.push(trimmed);
    }
  };

  push(object.id);
  push(object.rawId);

  const suite = object.suite?.trim();
  const strippedId = object.id.replace(/^(ism|cgm|icm|igm)-/i, '');
  const snaps: string[] = [];
  for (const cand of [object.rawId, strippedId, object.id]) {
    const t = cand?.trim();
    if (t && !snaps.includes(t)) snaps.push(t);
  }
  if (suite) {
    for (const snap of snaps) {
      push(`${suite}/${snap}`);
      push(`${suite}:${snap}`);
      push(`${suite}_${snap}`);
    }
  }
  if (object.id.includes('/')) {
    const idx = object.id.indexOf('/');
    const sim = object.id.slice(0, idx);
    const snap = object.id.slice(idx + 1);
    push(`${sim}:${snap}`);
    push(`${sim}_${snap}`);
  } else if (object.id.includes(':')) {
    const idx = object.id.indexOf(':');
    const sim = object.id.slice(0, idx);
    const snap = object.id.slice(idx + 1);
    push(`${sim}/${snap}`);
    push(`${sim}_${snap}`);
  }
  return out;
}

function findPackfileMatch(
  status: PackfileStatusPayload | null,
  candidateObjectIds: readonly string[],
  candidateFields: readonly string[],
  lodLevel: number,
): { pack: string; objectId: string; field: string; lod: number } | null {
  if (!status?.offline_ready || !Array.isArray(status.files)) return null;
  const objPriority = new Map<string, number>();
  candidateObjectIds.forEach((id, idx) => objPriority.set(id, idx));
  const fieldPriority = new Map<string, number>();
  candidateFields.forEach((fld, idx) => fieldPriority.set(fld, idx));

  let best: {
    pack: string;
    objectId: string;
    field: string;
    lod: number;
    lodDist: number;
    voxels: number;
    fieldIdx: number;
    objIdx: number;
  } | null = null;

  for (const file of status.files) {
    if (!file || file.valid === false || !Array.isArray(file.entries)) continue;
    for (const entry of file.entries) {
      const objIdx = objPriority.get(entry.object_id);
      if (objIdx === undefined) continue;
      const fieldIdx = fieldPriority.get(entry.field);
      if (fieldIdx === undefined) continue;
      const lodDist = Math.abs(entry.level - lodLevel);
      const voxels =
        Array.isArray(entry.dims) && entry.dims.length === 3
          ? entry.dims[0] * entry.dims[1] * entry.dims[2]
          : 0;
      const better =
        !best ||
        lodDist < best.lodDist ||
        (lodDist === best.lodDist &&
          (voxels > best.voxels ||
            (voxels === best.voxels &&
              (fieldIdx < best.fieldIdx ||
                (fieldIdx === best.fieldIdx && objIdx < best.objIdx)))));
      if (better) {
        best = {
          pack: file.filename,
          objectId: entry.object_id,
          field: entry.field,
          lod: entry.level,
          lodDist,
          voxels,
          fieldIdx,
          objIdx,
        };
      }
    }
  }
  return best
    ? { pack: best.pack, objectId: best.objectId, field: best.field, lod: best.lod }
    : null;
}

function normalizeFloatPayloadToUnit(
  count: number,
  readAt: (index: number) => number,
): { data: Float32Array<ArrayBuffer>; minVal?: number; maxVal?: number } {
  let minVal = Infinity;
  let maxVal = -Infinity;
  let finiteCount = 0;
  for (let i = 0; i < count; i++) {
    const v = readAt(i);
    if (Number.isFinite(v)) {
      finiteCount++;
      if (v < minVal) minVal = v;
      if (v > maxVal) maxVal = v;
    }
  }
  const out = new Float32Array(new ArrayBuffer(count * 4));
  if (finiteCount === 0) {
    out.fill(Number.NaN);
    return { data: out, minVal: undefined, maxVal: undefined };
  }
  const span = maxVal - minVal || 1;
  const invSpan = 1 / span;
  for (let i = 0; i < count; i++) {
    const v = readAt(i);
    out[i] = Number.isFinite(v) ? Math.max(0, Math.min(1, (v - minVal) * invSpan)) : Number.NaN;
  }
  return { data: out, minVal, maxVal };
}

export function decodePackfileVolumeBytes(
  buf: ArrayBuffer,
  dimsHeader: string | null,
  dtypeHeader: string | null,
): {
  dim: number;
  dims: [number, number, number];
  data: Float32Array<ArrayBuffer>;
  minVal?: number;
  maxVal?: number;
} | null {
  const trimmedDims = (dimsHeader ?? '').trim();
  if (!/^\d+x\d+x\d+$/.test(trimmedDims)) return null;
  const parts = trimmedDims.split('x').map((p) => Number.parseInt(p, 10));
  if (parts.length !== 3 || parts.some((d) => !Number.isInteger(d) || d <= 0)) return null;
  const [nx, ny, nz] = parts;
  const dims: [number, number, number] = [nx, ny, nz];
  const count = nx * ny * nz;
  if (!Number.isSafeInteger(count) || count <= 0 || count > 512 * 512 * 512) return null;
  const dim = Math.max(nx, ny, nz);
  const dtype = (dtypeHeader ?? 'f32').trim().toLowerCase();

  if (dtype === 'f32') {
    if (buf.byteLength < count * 4) return null;
    const dv = new DataView(buf);
    const norm = normalizeFloatPayloadToUnit(count, (i) => dv.getFloat32(i * 4, true));
    return { dim, dims, data: norm.data, minVal: norm.minVal, maxVal: norm.maxVal };
  }
  if (dtype === 'u8') {
    if (buf.byteLength < count) return null;
    const src = new Uint8Array(buf, 0, count);
    const out = new Float32Array(new ArrayBuffer(count * 4));
    for (let i = 0; i < count; i++) out[i] = src[i] / 255;
    return { dim, dims, data: out };
  }
  if (dtype === 'u16') {
    if (buf.byteLength < count * 2) return null;
    const dv = new DataView(buf);
    const out = new Float32Array(new ArrayBuffer(count * 4));
    for (let i = 0; i < count; i++) out[i] = dv.getUint16(i * 2, true) / 65535;
    return { dim, dims, data: out };
  }
  if (dtype === 'f64') {
    if (buf.byteLength < count * 8) return null;
    const dv = new DataView(buf);
    const norm = normalizeFloatPayloadToUnit(count, (i) => dv.getFloat64(i * 8, true));
    return { dim, dims, data: norm.data, minVal: norm.minVal, maxVal: norm.maxVal };
  }
  if (dtype === 'bytes') {
    let channels = 0;
    if (buf.byteLength === count * 4) channels = 4;
    else if (buf.byteLength === count * 3) channels = 3;
    else if (buf.byteLength === count * 2) channels = 2;
    else if (buf.byteLength === count) channels = 1;
    else return null;

    const src = new Uint8Array(buf);
    const out = new Float32Array(new ArrayBuffer(count * 4));
    if (channels === 1) {
      for (let i = 0; i < count; i++) out[i] = src[i] / 255;
    } else if (channels === 2) {
      for (let i = 0; i < count; i++) {
        out[i] = (src[i * 2] + src[i * 2 + 1]) / (2 * 255);
      }
    } else {
      for (let i = 0; i < count; i++) {
        const base = i * channels;
        out[i] = (0.2126 * src[base] + 0.7152 * src[base + 1] + 0.0722 * src[base + 2]) / 255;
      }
    }
    return { dim, dims, data: out };
  }
  return null;
}

const PACKFILE_ION_FIELDS = new Set(['HI', 'MgII', 'CIV', 'OVI', 'NeVIII', 'OVII', 'OVIII']);

function isPackfileFileTruncated(f: PackfileStatusFilePayload | null | undefined): boolean {
  if (!f || f.valid === false) return false;
  return (
    f.entries_truncated === true ||
    (typeof f.entry_count === 'number' &&
      f.entry_count > (Array.isArray(f.entries) ? f.entries.length : 0))
  );
}

function resolvePackfileEmissionSpec(
  matchedField: string,
  fallbackSpec: (typeof EMISSION_LINES_12)[number],
): (typeof EMISSION_LINES_12)[number] {
  const raw = matchedField.startsWith('SB_') ? matchedField.slice(3) : matchedField;
  const direct = EMISSION_LINE_MAP[raw as EmissionLineId];
  if (direct) return direct;
  const byPrefix = EMISSION_LINES_12.find(
    (spec) => spec.id === raw || spec.id.startsWith(`${raw}_`),
  );
  return byPrefix ?? fallbackSpec;
}

function parseFiniteHeaderNumber(raw: string | null): number | undefined {
  if (raw === null) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : undefined;
}

/**
 * Attempt to resolve and decode a local `CGSPACK1` volume entry via `/api/packfile/status`
 * and `/api/packfile/entry`. Returns `null` when local packs are disabled, unconfigured, or
 * contain no matching entry so callers can fall back to hosted packs or synthesis cleanly.
 */
export async function fetchLocalPackfileVolumeCube(params: {
  engineMode?: EngineMode;
  object: CosmicObject;
  field: FieldId;
  renderMode?: RenderMode;
  emissionLine?: EmissionLineId;
  center: [number, number, number];
  halfExtent: number;
  lodLevel: number;
  signal?: AbortSignal;
}): Promise<VolumeCube | null> {
  if (!isPreferLocalOfflinePacksEnabled()) return null;
  const {
    engineMode = 'hf-cloud',
    object,
    field,
    renderMode,
    emissionLine,
    center,
    halfExtent,
    lodLevel,
    signal,
  } = params;
  const t0 = performance.now();
  const isEmission = renderMode === 'emission';
  const lineId: EmissionLineId = emissionLine ?? 'Ha_6563';
  const lineSpec = EMISSION_LINE_MAP[lineId];
  const candidateFields = isEmission
    ? [`SB_${lineId}`]
    : field === 'nH'
      ? ['nH', 'density']
      : PACKFILE_ION_FIELDS.has(field)
        ? [field, `SB_${field}`]
        : [field];

  try {
    const packStatus = await fetchPackfileStatusCached(signal);
    if (!packStatus?.offline_ready || !Array.isArray(packStatus.files)) return null;

    const candidateObjectIds = buildCandidatePackfileObjectIds(object);
    let match = findPackfileMatch(packStatus, candidateObjectIds, candidateFields, lodLevel);
    let entryResponse: { res: Response; lod: number; field: string } | null = null;

    if (!match) {
      const truncatedFiles = packStatus.files.filter(isPackfileFileTruncated);
      if (truncatedFiles.length > 0 && candidateObjectIds.length > 0) {
        // Query server-side ?object_id= status filter in parallel so intermediate LODs (1..3)
        // past the 128-entry default manifest cap are discovered in O(1) RTT without blind 404s.
        const filteredResponses = await Promise.all(
          candidateObjectIds.map(async (candObjId) => {
            try {
              const statusUrl = `${API_BASE}/api/packfile/status?object_id=${encodeURIComponent(candObjId)}`;
              const res = await fetch(statusUrl, { signal });
              if (!res.ok) return null;
              return (await res.json()) as PackfileStatusPayload;
            } catch (err) {
              if (signal?.aborted) throw err;
              return null;
            }
          }),
        );
        const mergedFiles: PackfileStatusFilePayload[] = [];
        const stillTruncatedMap = new Map<string, PackfileStatusFilePayload>();
        for (const payload of filteredResponses) {
          if (!payload?.offline_ready || !Array.isArray(payload.files)) continue;
          for (const f of payload.files) {
            if (!f || f.valid === false) continue;
            mergedFiles.push(f);
            if (isPackfileFileTruncated(f) && !stillTruncatedMap.has(f.filename)) {
              stillTruncatedMap.set(f.filename, f);
            }
          }
        }
        if (mergedFiles.length > 0) {
          match = findPackfileMatch(
            { offline_ready: true, files: mergedFiles },
            candidateObjectIds,
            candidateFields,
            lodLevel,
          );
        }
        if (!match && stillTruncatedMap.size > 0) {
          // Bounded fallback only when a file remains truncated even after ?object_id= filtering
          // (e.g., >128 entries for one object_id or legacy mocks ignoring ?object_id=).
          const probeLods = lodLevel === 0 ? [0] : [lodLevel, 0];
          probeLoop: for (const file of stillTruncatedMap.values()) {
            for (const probeLod of probeLods) {
              for (const candField of candidateFields) {
                for (const candObjId of candidateObjectIds) {
                  const entryParams = new URLSearchParams({
                    pack: file.filename,
                    object_id: candObjId,
                    field: candField,
                    lod: String(probeLod),
                  });
                  const res = await fetch(
                    `${API_BASE}/api/packfile/entry?${entryParams.toString()}`,
                    { method: 'GET', signal },
                  );
                  if (res.ok) {
                    entryResponse = { res, lod: probeLod, field: candField };
                    break probeLoop;
                  }
                }
              }
            }
          }
        }
      }
    }

    if (match && !entryResponse) {
      const entryParams = new URLSearchParams({
        pack: match.pack,
        object_id: match.objectId,
        field: match.field,
        lod: String(match.lod),
      });
      const res = await fetch(`${API_BASE}/api/packfile/entry?${entryParams.toString()}`, {
        method: 'GET',
        signal,
      });
      if (res.ok) {
        entryResponse = { res, lod: match.lod, field: match.field };
      }
    }

    if (!entryResponse) return null;

    const { res, lod: matchedLod, field: matchedField } = entryResponse;
    const buf = await res.arrayBuffer();
    const decoded = decodePackfileVolumeBytes(
      buf,
      res.headers.get('x-cgs-pack-dims'),
      res.headers.get('x-cgs-pack-dtype'),
    );
    if (!decoded || decoded.dims[0] < 1 || decoded.dims[1] < 1 || decoded.dims[2] < 1) {
      return null;
    }

    const lookupUs = Number(res.headers.get('x-cgs-pack-lookup-us'));
    const latencyMs =
      Number.isFinite(lookupUs) && lookupUs >= 0 ? lookupUs / 1000 : performance.now() - t0;
    const headerModel = res.headers.get('x-cgs-ionization-model')?.trim() || undefined;
    const ionizationModel = headerModel ?? 'c17-fg11';
    const hiSource = res.headers.get('x-cgs-hi-source')?.trim() || undefined;
    const treatAsEmission = isEmission || matchedField.startsWith('SB_');

    if (treatAsEmission) {
      const resolvedSpec = resolvePackfileEmissionSpec(matchedField, lineSpec);
      const sbMin =
        decoded.minVal !== undefined
          ? decoded.minVal
          : (parseFiniteHeaderNumber(res.headers.get('x-cgs-sb-min')) ?? resolvedSpec.sb_min);
      const sbMax =
        decoded.maxVal !== undefined
          ? decoded.maxVal
          : (parseFiniteHeaderNumber(res.headers.get('x-cgs-sb-max')) ?? resolvedSpec.sb_max);
      return {
        dim: decoded.dim,
        dims: decoded.dims,
        data: decoded.data,
        field: matchedField,
        center,
        halfExtent,
        unit: object.unit,
        lodLevel: matchedLod,
        minVal: sbMin,
        maxVal: sbMax,
        latencyMs,
        source: engineMode,
        isPhysicalEmission: true,
        sbMin,
        sbMax,
        ionizationModel,
        hiSource,
      };
    }

    const meta = FIELD_MAP[field];
    return {
      dim: decoded.dim,
      dims: decoded.dims,
      data: decoded.data,
      field,
      center,
      halfExtent,
      unit: object.unit,
      lodLevel: matchedLod,
      minVal: decoded.minVal ?? meta?.logMin ?? -6,
      maxVal: decoded.maxVal ?? meta?.logMax ?? 0,
      latencyMs,
      source: engineMode,
      isPhysicalEmission: false,
      ionizationModel,
      hiSource,
    };
  } catch (err) {
    if (signal?.aborted) throw err;
    return null;
  }
}

/**
 * Fetch or synthesize a 3D binary float32 volume cube from cgs-server (`/api/volume/voxelize`),
 * local `.cgs-pack` archives (`/api/packfile/entry`), or analytical preview fallback.
 */
export async function fetchVolumeCube(params: {
  engineMode: EngineMode;
  object: CosmicObject;
  field: FieldId;
  renderMode?: RenderMode;
  emissionLine?: EmissionLineId;
  center: [number, number, number];
  halfExtent: number;
  lodLevel: number;
  /** Selected CLOUDY ionization grid (`c23-fg20` default or `c17-fg11`) for ion fields. */
  model?: CloudyModelId;
  signal?: AbortSignal;
  /** Optional keyed abort slot so newer requests for the same key abort superseded ones. */
  cancelKey?: string;
}): Promise<VolumeCube> {
  const { signal: linkedSignal, cleanup } = createLinkedAbort(
    coreAbortRegistry,
    params.cancelKey,
    params.signal,
  );
  const doneTracking = inFlightTracker.begin({
    key: params.cancelKey ?? 'volume-cube',
    label: 'Updating 3D volume…',
    workspace: 'cgm',
  });
  try {
    return await fetchVolumeCubeInternal({ ...params, signal: linkedSignal });
  } finally {
    cleanup();
    doneTracking();
  }
}

async function fetchVolumeCubeInternal(params: {
  engineMode: EngineMode;
  object: CosmicObject;
  field: FieldId;
  renderMode?: RenderMode;
  emissionLine?: EmissionLineId;
  center: [number, number, number];
  halfExtent: number;
  lodLevel: number;
  model?: CloudyModelId;
  signal?: AbortSignal;
}): Promise<VolumeCube> {
  const { engineMode, object, field, renderMode, emissionLine, center, halfExtent, lodLevel, model, signal } = params;
  const dim = lodLevel >= 4 ? 72 : 64;
  const t0 = performance.now();
  const isEmission = renderMode === 'emission';
  const lineId: EmissionLineId = emissionLine ?? 'Ha_6563';
  const lineSpec = EMISSION_LINE_MAP[lineId];

  // Send ion density fields (`HI`..`OVIII`, including `NeVIII`) directly to `/api/volume/voxelize`
  // when not in emission mode; keep `SB_${field}` only as a secondary legacy packfile alias.
  const rustField = isEmission ? `SB_${lineId}` : field;

  const kpcScale = unitToKpcFactor(getCanonicalUnit(object));
  const centerKpc: [number, number, number] = [
    center[0] * kpcScale,
    center[1] * kpcScale,
    center[2] * kpcScale,
  ];
  const halfExtentKpc = halfExtent * kpcScale;

  if (engineMode !== 'rust-local' && isPreferLocalOfflinePacksEnabled()) {
    const packCube = await fetchLocalPackfileVolumeCube(params);
    if (packCube) {
      return packCube;
    }
  } else if (engineMode === 'rust-local') {
    try {
      const res = await fetch(`${API_BASE}/api/volume/voxelize`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          center_kpc: centerKpc,
          half_width_kpc: halfExtentKpc,
          resolution: dim,
          field: rustField,
          redshift: object.redshift,
          encoding: 'f32',
          ...(model ? { model } : {}),
        }),
        signal,
      });

      if (res.ok) {
        const contentType = res.headers.get('content-type') || '';
        if (contentType.includes('application/octet-stream')) {
          const buf = await res.arrayBuffer();
          const alreadyScaled = isEmission && res.headers.get('x-cgs-eps-ref') !== null;
          const decoded = await volumeDecodeClient.decodeVolumeBuffer(buf, {
            levelCount: 1,
            isEmission,
            alreadyScaled,
            encoding: 'f32',
          });
          const level0 = decoded.levels[0];
          const cubeDim = decoded.dim;
          if (level0 && cubeDim >= 16) {
            const latencyMs = Number(
              res.headers.get('x-cgs-elapsed-ms') ??
                res.headers.get('x-cgs-latency-ms') ??
                (performance.now() - t0),
            );
            const headerModel = res.headers.get('x-cgs-ionization-model')?.trim() || undefined;
            const ionizationModel = headerModel ?? model;
            const hiSource = res.headers.get('x-cgs-hi-source')?.trim() || undefined;
            if (isEmission) {
              const sbMin = Number(res.headers.get('x-cgs-sb-min') ?? lineSpec.sb_min);
              const sbMax = Number(res.headers.get('x-cgs-sb-max') ?? lineSpec.sb_max);
              return {
                dim: cubeDim,
                data: level0.data,
                field: rustField,
                center,
                halfExtent,
                unit: object.unit,
                lodLevel,
                minVal: sbMin,
                maxVal: sbMax,
                latencyMs,
                source: engineMode,
                isPhysicalEmission: true,
                sbMin,
                sbMax,
                ionizationModel,
                hiSource,
              };
            }
            const meta = FIELD_MAP[field];
            return {
              dim: cubeDim,
              data: level0.data,
              field,
              center,
              halfExtent,
              unit: object.unit,
              lodLevel,
              minVal: meta?.logMin ?? -6,
              maxVal: meta?.logMax ?? 0,
              latencyMs,
              source: engineMode,
              isPhysicalEmission: false,
              ionizationModel,
              hiSource,
            };
          }
        }
      }
    } catch (err) {
      if (signal?.aborted) throw err;
    }
  }

  // Physics-inspired procedural multi-scale 3D gas volume fallback (runs in ~8-14ms)
  const fallbackField: FieldId = isEmission
    ? lineSpec.band === 'X-ray'
      ? 'OVII'
      : lineSpec.band === 'Optical' || lineSpec.band === 'NUV'
        ? 'HI'
        : 'OVI'
    : field;
  const data = synthesizePhysicalVolume(object, fallbackField, center, halfExtent, dim);
  const latencyMs = Math.max(4.5, performance.now() - t0);
  const meta = FIELD_MAP[field];
  return {
    dim,
    data,
    field: isEmission ? rustField : field,
    center,
    halfExtent,
    unit: object.unit,
    lodLevel,
    minVal: isEmission ? lineSpec.sb_min : (meta?.logMin ?? -6),
    maxVal: isEmission ? lineSpec.sb_max : (meta?.logMax ?? 0),
    latencyMs,
    source: 'synthetic',
    isPhysicalEmission: false,
    sbMin: isEmission ? lineSpec.sb_min : undefined,
    sbMax: isEmission ? lineSpec.sb_max : undefined,
  };
}

function synthesizePhysicalVolume(
  object: CosmicObject,
  field: FieldId,
  center: [number, number, number],
  halfExtent: number,
  dim: number,
): Float32Array<ArrayBuffer> {
  const out = new Float32Array(dim * dim * dim);
  const seed = hashSeed(`${object.id}:${field}`);
  const p1 = (seed & 0xff) * 0.04;
  const p2 = ((seed >>> 8) & 0xff) * 0.04;
  const p3 = ((seed >>> 16) & 0xff) * 0.04;

  const scaleNorm = object.boxSize * 0.5 || 1;
  const isIonShell = field === 'OVI' || field === 'NeVIII' || field === 'CIV';
  const isColdClump = field === 'HI' || field === 'MgII';
  const isHotCore = field === 'T' || field === 'OVII' || field === 'OVIII' || field === 'EM' || field === 'Pth';
  const isFilamentary = object.scale === 'IGM' || object.scale === 'ISM' || field === 'Mach';

  let idx = 0;
  const denom = Math.max(1, dim - 1);
  for (let z = 0; z < dim; z++) {
    const fz = dim === 1 ? 0 : (z / denom) * 2 - 1;
    const wz = (center[2] + fz * halfExtent) / scaleNorm;
    for (let y = 0; y < dim; y++) {
      const fy = dim === 1 ? 0 : (y / denom) * 2 - 1;
      const wy = (center[1] + fy * halfExtent) / scaleNorm;
      for (let x = 0; x < dim; x++) {
        const fx = dim === 1 ? 0 : (x / denom) * 2 - 1;
        const wx = (center[0] + fx * halfExtent) / scaleNorm;

        const r2 = wx * wx + wy * wy + wz * wz;
        const r = Math.sqrt(r2);

        // Multi-frequency anisotropic filament & turbulent cascade
        const n1 =
          Math.sin(wx * 4.3 + p1 + Math.cos(wy * 3.1 + p2)) *
          Math.cos(wy * 4.7 + p2 + Math.sin(wz * 3.7 + p3)) *
          Math.sin(wz * 4.1 + p3 + Math.cos(wx * 2.9));
        const n2 =
          Math.sin(wx * 10.5 - wy * 6.2 + p2) *
          Math.cos(wy * 9.3 + wz * 7.8 + p3) *
          Math.sin(wz * 11.1 + wx * 5.4 + p1);
        const ridge = 1.0 - Math.abs(n1);
        const filament = Math.pow(Math.max(0, ridge), isFilamentary ? 3.2 : 2.1);

        // Radial halo / disk / core profiles
        let val = 0;
        if (isFilamentary) {
          const web = filament * 0.72 + Math.max(0, n2) * 0.28;
          const envelope = Math.exp(-r2 * 0.55);
          val = web * (0.45 + 0.55 * envelope);
        } else if (isColdClump) {
          const disk = Math.exp(-Math.abs(wy) * 6.5) * Math.exp(-(wx * wx + wz * wz) * 3.5);
          const clouds = Math.pow(Math.max(0, 0.55 * n1 + 0.45 * n2), 2.2) * Math.exp(-r2 * 1.4);
          val = Math.min(1, disk * 0.92 + clouds * 1.35 + filament * 0.25 * Math.exp(-r2 * 1.8));
        } else if (isIonShell) {
          const shell = Math.exp(-Math.pow((r - 0.42) / 0.24, 2));
          const core = Math.exp(-r2 * 3.2) * 0.35;
          val = (shell * 0.78 + core) * (0.52 + 0.48 * filament + 0.22 * n2);
        } else if (isHotCore) {
          const betaProfile = 1.0 / Math.pow(1.0 + r2 * 6.2, 1.15);
          const shocks = Math.pow(Math.max(0, n2), 2.0) * 0.32 * Math.exp(-r2 * 1.1);
          val = betaProfile * (0.76 + 0.24 * filament) + shocks;
        } else if (field === 'K' || field === 'tcool') {
          const invCore = 1.0 - Math.exp(-r2 * 2.5);
          const outer = Math.exp(-r2 * 0.7);
          val = invCore * outer * (0.6 + 0.4 * filament) + 0.18 * Math.max(0, n2);
        } else {
          // nH, Z
          const nfw = 1.0 / (0.18 + Math.pow(r, 1.35) * 2.4);
          val = Math.min(1, nfw * 0.28 * (0.65 + 0.45 * filament + 0.25 * Math.max(0, n2)));
        }

        // Soft spherical boundary fade so box edges don't clip harshly
        const edgeFade = Math.max(0, Math.min(1, (1.02 - Math.max(Math.abs(fx), Math.abs(fy), Math.abs(fz))) * 4.5));
        out[idx++] = Math.max(0, Math.min(1, val * edgeFade));
      }
    }
  }
  return out;
}

// =================================================================================================
// Real Hosted Sightline Catalogs (`catalog.json`), TNGS v1/v2 Binaries (`s/<sid>.bin`),
// and Multi-Component Voigt Catalogs (`components.json` / `c/<sid>.json`) via Local SSD Cache
// =================================================================================================

const HF_ALLOWED_PREFIX = 'https://huggingface.co/datasets/tanmay-starslab/';
const C_KMS = 299792.458;
const FWHM_TO_SIGMA = 1 / 2.35482;
const SIGMA0 = 0.02654008;
const SQPI = Math.sqrt(Math.PI);
const ISQPI = 1 / SQPI;
const LSF_FLOOR = 0.3;
const LSF_HALF = 4;
const TNGS_MAX_WEB_N = 20001;

export const TNGS_REGISTRY_KEYS = [
  'HI',
  'MgII',
  'SiII',
  'CII',
  'SiIII',
  'CIII',
  'SiIV',
  'CIV',
  'NV',
  'OVI',
  'NeVIII',
  'OVII',
] as const;

export const COMP_FLAG = {
  SAT: 1,
  BOUND: 2,
  MAXCOMP: 4,
  POORFIT: 8,
  EDGE: 16,
  NOERR: 32,
  DAMPED: 64,
  BUDGET: 128,
} as const;

const DEFAULT_COMP_KEYS = ['v', 'dv', 'logN', 'dlogN', 'b', 'db', 'region', 'flag', 'EW'] as const;

export interface HostedComponentDetail {
  v: number;
  dv: number | null;
  logN: number;
  dlogN: number | null;
  b: number;
  db: number | null;
  region: number;
  flag: number;
  ew: number | null;
  isLowerLimit: boolean;
  logNLo: number | null;
}

export interface HostedSightlineEntry {
  id: string;
  orientation?: string;
  b_kpc: number;
  azimuth_deg?: number;
  inclination_deg?: number;
  seed?: number | null;
  v_sys?: number;
  source?: string;
  data_version?: number;
  lines?: string[];
  W_kms?: Record<string, number>;
  logN?: Record<string, number>;
  logN_aod?: Record<string, number>;
  ions?: Record<string, { n_comp?: number; min_flux?: number; showcase?: boolean }>;
  has_components?: boolean;
  rank?: number | null;
  score?: number | null;
  n_showcase_ions?: number | null;
  star?: boolean;
  showcase?: boolean;
  p0?: [number, number, number];
  p1?: [number, number, number];
  n_fit?: Record<string, number>;
}

export interface HostedCatalog {
  version?: number;
  registry_tag?: string;
  scoring?: string;
  generation?: Record<string, unknown>;
  galaxy?: {
    sim?: string;
    snapshot?: number;
    redshift?: number;
    subhalo_id?: string | number;
    R200c_kpc?: number;
    M200c_Msun?: number;
    Mstar_Msun?: number;
    SFR_Msun_yr?: number;
  };
  ions?: string[];
  spectra_source?: {
    source?: string;
    label?: string;
    short?: string;
    path?: string;
    text?: string;
    ion_model?: string;
  };
  entries: HostedSightlineEntry[];
}

export interface DecodedTngsLine {
  n: number;
  u0: number;
  du: number;
  rest: number;
  flux: Float64Array;
}

export interface DecodedTngs {
  version: 1 | 2;
  vSys: number | null;
  skipped: string[];
  lines: Record<string, DecodedTngsLine>;
}

export interface HostedSightlineMeta {
  sid: string;
  bKpc: number;
  azimuthDeg: number;
  inclinationDeg: number;
  orientation: string;
  vSys: number;
  totalComponents: number;
  catalogSize: number;
  sightlineIndex: number;
  entryIds: string[];
  entries?: HostedSightlineEntry[];
  provenanceLabel: string;
  /** Ion model of a pre-computed library ray ({@link hostedLibraryIonModel}); unset for cast rays. */
  ionModel?: string;
  cacheStatus: string;
  componentsByIonId: Record<string, HostedComponentDetail[]>;
}

export interface CastSightlineResult {
  spectra: IonSpectrum[];
  latencyMs: number;
  source: 'rust-local' | 'hf-cloud' | 'synthetic';
  provenance: string;
  hosted?: HostedSightlineMeta;
  losProfile?: LosProfileSample[] | null;
  provenanceCapsule?: SightlineProvenanceCapsule | null;
  anomalies?: SightlineAnomalyFlag[];
  multiMessenger?: MultiMessengerIntegrals | null;
  /** Server base noise seed (decimal u64), for client-side re-convolution. */
  noiseSeed?: string;
  absorbers?: SpiceAbsorber[];
  /** Server-reported snapshot source ('rust-object-local', 'rust-loaded', 'hosted_option_b', etc.). */
  serverSource?: string;
  /** True when the server synthesized spectra from a procedural/demo snapshot instead of real simulation cells. */
  serverSynthetic?: boolean;
  /** Server `data_provenance`: `simulation_cells` or `procedural_stand_in` (what the spectra were cast on). */
  dataProvenance?: string;
  /** Resolved Hugging Face Option B CGS1 gas bundle URL when `serverSource === 'hosted_option_b'`. */
  bundleUrl?: string;
  /** Structured explanation when `/api/hosted/raycast` had no Option B bundle yet and fell back to procedural preview. */
  fallbackReason?: string;
  /** Why the server was not used, when `source` is 'synthetic'. */
  error?: string;
}

interface AtomicLineData {
  lam0_A: number;
  f: number;
  gamma_s: number;
}

interface ParsedComponentsBundle {
  compKeys: string[];
  paramsTag: string | null;
  fitter: string | null;
  atomic: Record<string, AtomicLineData>;
  entries: Record<string, Record<string, unknown>>;
  aod: Record<string, Record<string, unknown>>;
}

interface CachedSightlineComponents {
  ions: Record<string, HostedComponentDetail[]>;
  atomic: Record<string, AtomicLineData>;
}

// Weideman (1994) N=32 Faddeeva rational coefficients (exact port of portals/cgm/js/fit.js)
const WN = 32;
const WL = Math.sqrt(WN / Math.SQRT2);
const WA: Float64Array = (() => {
  const M = 2 * WN;
  const f = new Float64Array(2 * M);
  for (let k = -M + 1; k <= M - 1; k++) {
    const t = WL * Math.tan((k * Math.PI) / M / 2);
    f[k + M] = Math.exp(-t * t) * (WL * WL + t * t);
  }
  f[0] = 0;
  const fs = new Float64Array(2 * M);
  for (let j = 0; j < 2 * M; j++) fs[j] = f[(j + M) % (2 * M)];
  const a = new Float64Array(WN);
  for (let n = 1; n <= WN; n++) {
    let s = 0;
    for (let j = 0; j < 2 * M; j++) s += fs[j] * Math.cos((2 * Math.PI * j * n) / (2 * M));
    a[WN - n] = s / (2 * M);
  }
  return a;
})();

function voigtH(x: number, y: number): number {
  if (Math.abs(x) > 10) {
    const d = x * x + y * y;
    const zr = x / d;
    const zi = -y / d;
    const q2r = zr * zr - zi * zi;
    const q2i = 2 * zr * zi;
    const q4r = q2r * q2r - q2i * q2i;
    const q4i = 2 * q2r * q2i;
    const q6r = q4r * q2r - q4i * q2i;
    const q6i = q4r * q2i + q4i * q2r;
    const q8r = q4r * q4r - q4i * q4i;
    const q8i = 2 * q4r * q4i;
    const sr = 1 + 0.5 * q2r + 0.75 * q4r + 1.875 * q6r + 6.5625 * q8r;
    const si = 0.5 * q2i + 0.75 * q4i + 1.875 * q6i + 6.5625 * q8i;
    const pi = zr * si + zi * sr;
    return -pi * ISQPI;
  }
  const dr = WL + y;
  const di = -x;
  const nr = WL - y;
  const ni = x;
  const den = dr * dr + di * di;
  const Zr = (nr * dr + ni * di) / den;
  const Zi = (ni * dr - nr * di) / den;
  let pr = 0;
  let pi = 0;
  for (let k = 0; k < WN; k++) {
    const tr = pr * Zr - pi * Zi + WA[k];
    const ti = pr * Zi + pi * Zr;
    pr = tr;
    pi = ti;
  }
  const ir = dr / den;
  const ii = -di / den;
  const i2r = ir * ir - ii * ii;
  const i2i = 2 * ir * ii;
  return 2 * (pr * i2r - pi * i2i) + ir * ISQPI;
}

function ensureSlash(u: string): string {
  return u.endsWith('/') ? u : `${u}/`;
}

/**
 * Resolve the true hosted catalog/spectra base URL for any of the 945 objects across
 * ISM (38), CGM (519), ICM (382), and IGM (6), returning null for local HDF5 snapshots.
 */
export function resolveHostedBaseUrl(object: CosmicObject): string | null {
  if (object.hdf5Path || object.id.startsWith('native-')) return null;

  const rawId = (object.rawId ?? object.id.replace(/^(ism|cgm|icm|igm)-/i, '')).trim();
  if (object.baseUrl && object.baseUrl.startsWith(HF_ALLOWED_PREFIX)) {
    return ensureSlash(object.baseUrl);
  }

  if (object.scale === 'CGM') {
    if (object.id === 'cgm-488530' || rawId === '488530') {
      return '/portals/cgm/data/';
    }
    return `/portals/cgm/data/gal/${rawId}/`;
  }
  if (object.scale === 'ISM') {
    return `/portals/ism/data/gal/${rawId}/`;
  }
  if (object.scale === 'IGM') {
    if (rawId === 'simba100_cosmic_web') {
      return '/portals/igm/data/';
    }
    return `/portals/igm/data/gal/${rawId}/`;
  }
  if (object.scale === 'ICM') {
    if (object.baseUrl && object.baseUrl.startsWith('/portals/')) {
      return ensureSlash(object.baseUrl);
    }
    return `/portals/icm/data/gal/${rawId}/`;
  }
  return object.baseUrl ? ensureSlash(object.baseUrl) : null;
}

/**
 * Base URL of the object's precomputed sightline library (`catalog.json`, `s/<sid>.bin`, `components.json`),
 * or null when it has none: local snapshots, and hosted objects with `nRays === 0` (the real ISM cell bundles,
 * whose sightlines are cast from the hosted cells). Nothing is fetched for a library that does not exist.
 */
export function resolveHostedLibraryBaseUrl(object: CosmicObject): string | null {
  return object.nRays === 0 ? null : resolveHostedBaseUrl(object);
}

const OFFLINE_PREFER_LOCAL_STORAGE_KEY = 'cgs.offline.preferLocalPacks';

/**
 * Read the persisted Wave 84E "Prefer Local Offline Packs" preference directly
 * without introducing a circular module dependency. Defaults to `true`.
 */
export function isPreferLocalOfflinePacksEnabled(): boolean {
  try {
    if (typeof localStorage === 'undefined') return true;
    const raw = localStorage.getItem(OFFLINE_PREFER_LOCAL_STORAGE_KEY);
    if (raw === null || raw === '') return true;
    const normalized = raw.trim().toLowerCase();
    if (normalized === 'false' || normalized === '0' || normalized === 'off') return false;
    return true;
  } catch {
    return true;
  }
}

/**
 * Route Hugging Face URLs through `cgs-server`'s local SSD cache (`/api/hf-cache?url=...`)
 * and bundled portal paths through `${API_BASE}/portals/...`.
 */
export function toServerAssetUrl(url: string): string {
  let resolved = url;
  const isPublicDocsRoute =
    url === '/docs' ||
    url.startsWith('/docs/') ||
    url.startsWith('/docs?') ||
    url.startsWith('/docs#');
  if (url.startsWith(HF_ALLOWED_PREFIX)) {
    const preferLocal = isPreferLocalOfflinePacksEnabled() ? '1' : '0';
    resolved = `${API_BASE}/api/hf-cache?url=${encodeURIComponent(url)}&prefer_local=${preferLocal}`;
  } else if (url.startsWith('/')) {
    resolved = `${API_BASE}${url}`;
  }
  if (!isPublicDocsRoute && desktopAuthToken && API_BASE && resolved.startsWith(`${API_BASE}/`)) {
    const relPath = resolved.slice(API_BASE.length);
    const isApiRoute =
      relPath === '/api' ||
      relPath.startsWith('/api/') ||
      relPath.startsWith('/api?') ||
      relPath.startsWith('/api#');
    if (isApiRoute) {
      return resolved;
    }
    const hashIdx = resolved.indexOf('#');
    const basePart = hashIdx >= 0 ? resolved.slice(0, hashIdx) : resolved;
    const hashPart = hashIdx >= 0 ? resolved.slice(hashIdx) : '';
    const queryIdx = basePart.indexOf('?');
    const queryStr = queryIdx >= 0 ? basePart.slice(queryIdx + 1) : '';
    if (!new URLSearchParams(queryStr).has('token')) {
      const sep = queryIdx >= 0 ? '&' : '?';
      return `${basePart}${sep}token=${encodeURIComponent(desktopAuthToken)}${hashPart}`;
    }
  }
  return resolved;
}

export const MAX_CLIENT_GUNZIP_BYTES = 64 * 1024 * 1024;

export async function maybeGunzipArrayBuffer(
  buf: ArrayBuffer,
  maxBytes: number = MAX_CLIENT_GUNZIP_BYTES,
): Promise<ArrayBuffer> {
  if (buf.byteLength >= 2) {
    const head = new Uint8Array(buf, 0, 2);
    if (head[0] === 0x1f && head[1] === 0x8b) {
      if (typeof DecompressionStream === 'undefined') {
        throw new Error('Gzip decompression is unavailable in this browser runtime');
      }
      const cap = Math.max(1, Math.floor(maxBytes));
      const stream = new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'));
      const reader = stream.getReader();
      const chunks: Uint8Array[] = [];
      let total = 0;
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          if (!value || value.byteLength === 0) continue;
          total += value.byteLength;
          if (total > cap) {
            await reader.cancel().catch(() => {});
            throw new Error(`Decompressed gzip payload exceeds limit (${cap} bytes)`);
          }
          chunks.push(value);
        }
      } finally {
        reader.releaseLock();
      }
      const out = new Uint8Array(new ArrayBuffer(total));
      let offset = 0;
      for (const chunk of chunks) {
        out.set(chunk, offset);
        offset += chunk.byteLength;
      }
      return out.buffer;
    }
  }
  return buf;
}

/**
 * Decode a raw or gzip-wrapped `s/<sid>.bin` TNGS sightline binary (v1 or v2),
 * matching `portals/cgm/js/fit.js::decodeTNGS` exactly.
 */
export async function decodeTngsBinary(
  arrayBuffer: ArrayBuffer,
  keys?: readonly string[] | null,
): Promise<DecodedTngs> {
  const rawBuf = await maybeGunzipArrayBuffer(arrayBuffer);
  const len = rawBuf.byteLength;
  const dv = new DataView(rawBuf);
  if (
    len < 8 ||
    String.fromCharCode(dv.getUint8(0), dv.getUint8(1), dv.getUint8(2), dv.getUint8(3)) !== 'TNGS'
  ) {
    throw new Error('not a TNGS sightline binary');
  }

  const reg = new Set<string>(keys && keys.length > 0 ? keys : TNGS_REGISTRY_KEYS);
  const ver = dv.getUint8(4);
  const nl = dv.getUint8(5);
  const lines: Record<string, DecodedTngsLine> = {};
  const skipped: string[] = [];

  if (ver === 1) {
    const V1 = ['OVI', 'HILyb', 'CIII'];
    if (nl !== 3) throw new Error(`TNGS v1: expected 3 lines, got ${nl}`);
    let o = 8;
    for (let l = 0; l < 3; l++) {
      if (o + 36 > len) throw new Error('truncated TNGS binary');
      const n = dv.getUint32(o, true);
      const lam0 = dv.getFloat64(o + 4, true);
      const dlg = dv.getFloat64(o + 12, true);
      const rest = dv.getFloat64(o + 20, true);
      o += 36;
      const k = V1[l];
      if (!(n >= 1 && n <= TNGS_MAX_WEB_N)) {
        throw new Error(`TNGS v1: line ${JSON.stringify(k)} has n ${n} outside 1..${TNGS_MAX_WEB_N}`);
      }
      if (!(Number.isFinite(lam0) && Number.isFinite(dlg) && Number.isFinite(rest))) {
        throw new Error(`TNGS v1: line ${JSON.stringify(k)} has non-finite lam0, dlg or rest`);
      }
      if (!(rest > 0 && dlg > 0)) {
        throw new Error(`TNGS v1: line ${JSON.stringify(k)} has non-positive rest or dlg`);
      }
      if (o + 2 * n > len) throw new Error('truncated TNGS binary');
      const u0 = C_KMS * (lam0 / rest - 1);
      const du = (C_KMS * dlg) / rest;
      if (!(Number.isFinite(u0) && Number.isFinite(du) && du > 0)) {
        throw new Error(`TNGS v1: line ${JSON.stringify(k)} produced invalid grid (u0=${u0}, du=${du})`);
      }
      if (k === 'HILyb' || !reg.has(k)) {
        skipped.push(k);
      } else {
        const flux = new Float64Array(n);
        for (let i = 0; i < n; i++) flux[i] = dv.getUint16(o + 2 * i, true) / 65535;
        lines[k] = {
          n,
          u0,
          du,
          rest,
          flux,
        };
      }
      o += 2 * n;
    }
    if (o !== len) throw new Error('trailing bytes in TNGS binary');
    return { version: 1, vSys: null, skipped, lines };
  }

  if (ver !== 2) throw new Error(`unsupported TNGS version ${ver}`);
  if (len < 16) throw new Error('truncated TNGS binary');
  if (!(nl >= 1 && nl <= 255)) {
    throw new Error(`TNGS v2: nlines ${nl} outside 1..255`);
  }
  const vSys = dv.getFloat64(8, true);
  if (!Number.isFinite(vSys)) throw new Error('TNGS v2: v_sys not finite');

  let o = 16;
  const seen = new Set<string>();
  for (let l = 0; l < nl; l++) {
    if (o + 40 > len) throw new Error('truncated TNGS binary');
    let end = 8;
    while (end > 0 && dv.getUint8(o + end - 1) === 0) end--;
    let k = '';
    for (let i = 0; i < end; i++) {
      const c = dv.getUint8(o + i);
      k += c < 128 ? String.fromCharCode(c) : '\ufffd';
    }
    const n = dv.getUint32(o + 8, true);
    const u0 = dv.getFloat64(o + 16, true);
    const du = dv.getFloat64(o + 24, true);
    const rest = dv.getFloat64(o + 32, true);
    o += 40;
    if (seen.has(k)) throw new Error(`duplicate line key ${JSON.stringify(k)} in TNGS binary`);
    seen.add(k);
    if (!(n >= 1 && n <= TNGS_MAX_WEB_N)) {
      throw new Error(`TNGS v2: line ${JSON.stringify(k)} has n ${n} outside 1..${TNGS_MAX_WEB_N}`);
    }
    if (!(Number.isFinite(u0) && Number.isFinite(du) && Number.isFinite(rest))) {
      throw new Error(`TNGS v2: line ${JSON.stringify(k)} has non-finite u0/du/rest`);
    }
    if (!(du > 0)) {
      throw new Error(`TNGS v2: line ${JSON.stringify(k)} has du ${du} <= 0`);
    }
    if (!(rest > 0)) {
      throw new Error(`TNGS v2: line ${JSON.stringify(k)} has non-positive rest ${rest}`);
    }
    if (o + 2 * n > len) throw new Error('truncated TNGS binary');
    if (!reg.has(k)) {
      skipped.push(k);
    } else {
      const flux = new Float64Array(n);
      for (let i = 0; i < n; i++) flux[i] = dv.getUint16(o + 2 * i, true) / 65535;
      lines[k] = { n, u0, du, rest, flux };
    }
    o += 2 * n;
  }
  if (o !== len) throw new Error('trailing bytes in TNGS binary');
  return { version: 2, vSys, skipped, lines };
}

function roundHalfAway(x: number, decimals: number): number {
  const p = Math.pow(10, decimals);
  return (Math.sign(x) * Math.floor(Math.abs(x) * p + 0.5)) / p + 0;
}

export function isComponentLowerLimit(flag: number): boolean {
  const f = flag | 0;
  return Boolean(f & COMP_FLAG.NOERR) || (Boolean(f & COMP_FLAG.SAT) && !Boolean(f & COMP_FLAG.DAMPED));
}

function finiteNum(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

export function annotateComponentLimits(
  ions: Record<string, HostedComponentDetail[]>,
  aod?: Record<string, unknown> | null,
): Record<string, HostedComponentDetail[]> {
  const out: Record<string, HostedComponentDetail[]> = {};
  for (const [k, list] of Object.entries(ions)) {
    const reg = new Map<number, number>();
    const ent = aod && aod[k];
    if (Array.isArray(ent) && Array.isArray(ent[1])) {
      for (const g of ent[1]) {
        if (Array.isArray(g) && g.length >= 4) {
          const regId = finiteNum(g[0]);
          const aodLogN = finiteNum(g[3]);
          if (regId !== null && aodLogN !== null) reg.set(regId, aodLogN);
        }
      }
    }

    const res = list.map((c) => ({ ...c }));
    const byRegion = new Map<number, HostedComponentDetail[]>();
    for (const c of res) {
      if (reg.has(c.region)) {
        const grp = byRegion.get(c.region) ?? [];
        grp.push(c);
        byRegion.set(c.region, grp);
      }
    }

    for (const [rId, group] of byRegion.entries()) {
      const aLog = reg.get(rId);
      if (aLog === undefined || !Number.isFinite(aLog)) continue;
      let mLin = 0;
      let wLin = 0;
      for (const c of group) {
        if (!Number.isFinite(c.logN)) continue;
        const nLin = Math.pow(10, c.logN);
        if (c.isLowerLimit) wLin += nLin;
        else mLin += nLin;
      }
      if (!(wLin > 0)) continue;
      const nTot = Math.pow(10, aLog);
      const pool = nTot - mLin > 0 ? nTot - mLin : (nTot * wLin) / (wLin + mLin);
      if (!(pool > 0) || !Number.isFinite(pool)) continue;
      const lp = Math.log10(pool);
      const lw = Math.log10(wLin);
      for (const c of group) {
        if (c.isLowerLimit && Number.isFinite(c.logN)) {
          const lo = lp + c.logN - lw;
          if (Number.isFinite(lo)) c.logNLo = roundHalfAway(lo, 3);
        }
      }
    }
    out[k] = res;
  }
  return out;
}

function parseAtomicMap(paramsObj: unknown): Record<string, AtomicLineData> {
  const out: Record<string, AtomicLineData> = {};
  if (!paramsObj || typeof paramsObj !== 'object') return out;
  const atomic = (paramsObj as Record<string, unknown>).atomic;
  if (!atomic || typeof atomic !== 'object') return out;
  for (const [k, raw] of Object.entries(atomic as Record<string, unknown>)) {
    if (!raw || typeof raw !== 'object') continue;
    const obj = raw as Record<string, unknown>;
    const lam0 = finiteNum(obj.lam0 ?? obj.lam0_A);
    const f = finiteNum(obj.f);
    const gamma = finiteNum(obj.gamma ?? obj.gamma_s) ?? 0;
    if (lam0 !== null && lam0 > 0 && f !== null && f > 0) {
      out[k] = { lam0_A: lam0, f, gamma_s: gamma };
    }
  }
  return out;
}

function normalizeComponentsForEntry(
  rawEntry: Record<string, unknown> | null | undefined,
  compKeys: readonly string[],
  topAod?: Record<string, unknown> | null,
): Record<string, HostedComponentDetail[]> {
  if (!rawEntry || typeof rawEntry !== 'object') return {};
  const ions: Record<string, HostedComponentDetail[]> = {};
  const inlineAod =
    rawEntry.aod && typeof rawEntry.aod === 'object'
      ? (rawEntry.aod as Record<string, unknown>)
      : null;

  for (const [ionKey, rawList] of Object.entries(rawEntry)) {
    if (ionKey === 'aod' || !Array.isArray(rawList)) continue;
    const parsed: HostedComponentDetail[] = [];
    for (const item of rawList) {
      let rec: Record<string, unknown>;
      if (Array.isArray(item)) {
        rec = {};
        for (let i = 0; i < compKeys.length; i++) rec[compKeys[i]] = item[i];
      } else if (item && typeof item === 'object') {
        rec = item as Record<string, unknown>;
      } else {
        continue;
      }
      const v = finiteNum(rec.v);
      const logN = finiteNum(rec.logN);
      const b = finiteNum(rec.b);
      if (v === null || logN === null || b === null) continue;
      const flag = Number(rec.flag ?? 0) | 0;
      const region = Number(rec.region ?? 0) | 0;
      parsed.push({
        v,
        dv: finiteNum(rec.dv),
        logN,
        dlogN: finiteNum(rec.dlogN),
        b,
        db: finiteNum(rec.db),
        region,
        flag,
        ew: finiteNum(rec.EW ?? rec.ew),
        isLowerLimit: isComponentLowerLimit(flag),
        logNLo: null,
      });
    }
    ions[ionKey] = parsed;
  }

  return annotateComponentLimits(ions, topAod ?? inlineAod);
}

// In-memory LRU caches for instant R / S/N / velocity window scrubbing with zero network roundtrips
const hostedCatalogCache = new Map<string, { catalog: HostedCatalog; cacheStatus: string }>();
const hostedCatalogInFlight = new Map<string, Promise<{ catalog: HostedCatalog; cacheStatus: string } | null>>();
const hostedBinCache = new Map<string, { decoded: DecodedTngs; cacheStatus: string }>();
const hostedBinInFlight = new Map<string, Promise<{ decoded: DecodedTngs; cacheStatus: string } | null>>();
const hostedCompsBundleCache = new Map<string, ParsedComponentsBundle | null>();
const hostedCompsBundleInFlight = new Map<string, Promise<ParsedComponentsBundle | null>>();
const hostedSightlineCompsCache = new Map<string, CachedSightlineComponents>();

export interface ClientCacheLimits {
  quotaMb: number;
  maxBytes: number;
  catalogMax: number;
  binMax: number;
  compsBundleMax: number;
  sightlineCompsMax: number;
}

export function computeClientCacheLimits(quotaMb: number): ClientCacheLimits {
  const safeMb = Number.isFinite(quotaMb) ? Math.max(256, Math.min(4096, Math.round(quotaMb))) : 1024;
  const scale = safeMb / 1024;
  return {
    quotaMb: safeMb,
    maxBytes: safeMb * 1024 * 1024,
    catalogMax: Math.max(4, Math.round(24 * scale)),
    binMax: Math.max(4, Math.round(32 * scale)),
    compsBundleMax: Math.max(2, Math.round(8 * scale)),
    sightlineCompsMax: Math.max(8, Math.round(64 * scale)),
  };
}

let activeClientCacheLimits: ClientCacheLimits = computeClientCacheLimits(1024);

/** Per-map byte accounting so variable-sized entries respect the MB quota ceiling. */
const cacheEntryBytes = new WeakMap<Map<unknown, unknown>, Map<unknown, number>>();

function getByteTable<K, V>(map: Map<K, V>): Map<unknown, number> {
  const raw = map as unknown as Map<unknown, unknown>;
  let tbl = cacheEntryBytes.get(raw);
  if (!tbl) {
    tbl = new Map<unknown, number>();
    cacheEntryBytes.set(raw, tbl);
  }
  return tbl;
}

function estimateCacheValueBytes(val: unknown): number {
  if (val === null || val === undefined) return 64;
  if (typeof val === 'string') return val.length * 2 + 32;
  if (typeof val === 'number' || typeof val === 'boolean') return 16;
  if (ArrayBuffer.isView(val)) return val.byteLength + 64;
  if (Array.isArray(val)) {
    let total = 64;
    const n = val.length;
    if (n > 0) {
      const sampleCount = Math.min(n, 8);
      let sampleBytes = 0;
      for (let i = 0; i < sampleCount; i++) sampleBytes += estimateCacheValueBytes(val[i]);
      total += Math.round((sampleBytes / sampleCount) * n);
    }
    return total;
  }
  if (typeof val === 'object') {
    let total = 64;
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      total += k.length * 2 + estimateCacheValueBytes(v);
    }
    return total;
  }
  return 64;
}

function getAllHostedCaches(): Array<Map<unknown, unknown>> {
  return [
    hostedCatalogCache as unknown as Map<unknown, unknown>,
    hostedBinCache as unknown as Map<unknown, unknown>,
    hostedCompsBundleCache as unknown as Map<unknown, unknown>,
    hostedSightlineCompsCache as unknown as Map<unknown, unknown>,
  ];
}

export function getClientCacheBytes(): number {
  let total = 0;
  for (const m of getAllHostedCaches()) {
    const tbl = cacheEntryBytes.get(m);
    if (!tbl) continue;
    for (const b of tbl.values()) total += b;
  }
  return total;
}

function trimLruMap<K, V>(map: Map<K, V>, maxSize: number): void {
  const tbl = getByteTable(map);
  while (map.size > maxSize) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
    tbl.delete(oldest);
  }
}

function enforceByteBudget(maxBytes: number): void {
  let total = getClientCacheBytes();
  if (total <= maxBytes) return;
  const caches = getAllHostedCaches();
  let progressed = true;
  while (total > maxBytes && progressed) {
    progressed = false;
    // Evict oldest entry from whichever cache currently holds the most bytes
    let targetMap: Map<unknown, unknown> | null = null;
    let targetBytes = 0;
    for (const m of caches) {
      if (m.size === 0) continue;
      const tbl = cacheEntryBytes.get(m);
      let mBytes = 0;
      if (tbl) {
        for (const b of tbl.values()) mBytes += b;
      }
      if (mBytes >= targetBytes) {
        targetBytes = mBytes;
        targetMap = m;
      }
    }
    if (!targetMap) break;
    const oldest = targetMap.keys().next().value;
    if (oldest === undefined) break;
    const tbl = cacheEntryBytes.get(targetMap);
    const evicted = tbl?.get(oldest) ?? 0;
    targetMap.delete(oldest);
    tbl?.delete(oldest);
    total = Math.max(0, total - evicted);
    progressed = true;
  }
}

/** @internal */
export function getClientCacheLimits(): ClientCacheLimits {
  return { ...activeClientCacheLimits };
}

export function applyClientCacheQuota(quotaMb: number): ClientCacheLimits {
  activeClientCacheLimits = computeClientCacheLimits(quotaMb);
  trimLruMap(hostedCatalogCache, activeClientCacheLimits.catalogMax);
  trimLruMap(hostedBinCache, activeClientCacheLimits.binMax);
  trimLruMap(hostedCompsBundleCache, activeClientCacheLimits.compsBundleMax);
  trimLruMap(hostedSightlineCompsCache, activeClientCacheLimits.sightlineCompsMax);
  enforceByteBudget(activeClientCacheLimits.maxBytes);
  return { ...activeClientCacheLimits };
}

/** Monotonic generation counter bumped on cache clear so in-flight fetches cannot repopulate stale entries. */
let clientDatasetCacheGeneration = 0;

/**
 * Clear all browser-side in-memory dataset metadata and binary sightline caches.
 * Also invalidates in-flight cache writes via a generation guard so concurrent loads
 * cannot repopulate the cache after it has been cleared.
 * Returns the number of evicted entries and estimated bytes reclaimed.
 */
export function clearClientDatasetCache(): { clearedEntries: number; freedBytes: number } {
  clientDatasetCacheGeneration += 1;
  const freedBytes = getClientCacheBytes();
  let clearedEntries = 0;
  for (const m of getAllHostedCaches()) {
    clearedEntries += m.size;
    m.clear();
    const tbl = cacheEntryBytes.get(m);
    if (tbl) tbl.clear();
  }
  hostedCatalogInFlight.clear();
  hostedBinInFlight.clear();
  hostedCompsBundleInFlight.clear();
  packfileStatusCache = null;
  statusRequestCoalescer.invalidate();
  return { clearedEntries, freedBytes };
}

export interface ServerCacheQuotaResult {
  quota_mb: number;
  evicted_files: number;
  freed_mb: number;
  remaining_mb: number;
}

/**
 * Push the active cache quota ceiling to cgs-server (`POST /api/cache/quota`) so cached
 * HDF5 cutouts, volume bricks, and SSD artifacts on disk are evicted to `<= quotaMb`.
 */
export async function syncServerCacheQuota(
  quotaMb: number,
  signal?: AbortSignal,
): Promise<ServerCacheQuotaResult | null> {
  const safeMb = computeClientCacheLimits(quotaMb).quotaMb;
  try {
    const res = await fetch(`${API_BASE}/api/cache/quota`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ quota_mb: safeMb }),
      signal,
    });
    if (!res.ok) return null;
    return (await res.json()) as ServerCacheQuotaResult;
  } catch {
    return null;
  }
}

function lruSet<K, V>(map: Map<K, V>, key: K, val: V, maxSize: number): void {
  const tbl = getByteTable(map);
  map.delete(key);
  tbl.delete(key);
  map.set(key, val);
  tbl.set(key, estimateCacheValueBytes(val));
  trimLruMap(map, maxSize);
  enforceByteBudget(activeClientCacheLimits.maxBytes);
}

async function fetchHostedCatalogCached(
  baseUrl: string,
  signal?: AbortSignal,
): Promise<{ catalog: HostedCatalog; cacheStatus: string } | null> {
  if (signal?.aborted) {
    throw signal.reason ?? new DOMException('Aborted', 'AbortError');
  }
  const hit = hostedCatalogCache.get(baseUrl);
  if (hit) {
    lruSet(hostedCatalogCache, baseUrl, hit, activeClientCacheLimits.catalogMax);
    return hit;
  }
  let task = hostedCatalogInFlight.get(baseUrl);
  if (!task) {
    const cacheGen = clientDatasetCacheGeneration;
    const url = toServerAssetUrl(`${baseUrl}catalog.json`);
    task = (async () => {
      try {
        const res = await fetch(url);
        if (!res.ok) return null;
        const raw = (await res.json()) as HostedCatalog;
        if (!raw || !Array.isArray(raw.entries) || raw.entries.length === 0) return null;
        const cacheStatus =
          res.headers.get('x-cgs-cache') ?? res.headers.get('x-cgs-portal-source') ?? 'SSD';
        const entry = { catalog: raw, cacheStatus };
        if (cacheGen === clientDatasetCacheGeneration) {
          lruSet(hostedCatalogCache, baseUrl, entry, activeClientCacheLimits.catalogMax);
        }
        return entry;
      } catch {
        return null;
      } finally {
        if (cacheGen === clientDatasetCacheGeneration) {
          hostedCatalogInFlight.delete(baseUrl);
        }
      }
    })();
    hostedCatalogInFlight.set(baseUrl, task);
  }

  return awaitWithCallerSignal(task, signal);
}

export async function fetchHostedCatalog(
  object: CosmicObject,
  signal?: AbortSignal,
): Promise<HostedCatalog | null> {
  const baseUrl = resolveHostedLibraryBaseUrl(object);
  if (!baseUrl) return null;
  const res = await fetchHostedCatalogCached(baseUrl, signal);
  return res?.catalog ?? null;
}

async function fetchHostedBinCached(
  baseUrl: string,
  sid: string,
  registryKeys?: readonly string[],
  signal?: AbortSignal,
): Promise<{ decoded: DecodedTngs; cacheStatus: string } | null> {
  if (signal?.aborted) {
    throw makeAbortError(signal.reason);
  }
  const key = `${baseUrl}|${sid}`;
  const hit = hostedBinCache.get(key);
  if (hit) {
    lruSet(hostedBinCache, key, hit, activeClientCacheLimits.binMax);
    return hit;
  }
  let task = hostedBinInFlight.get(key);
  if (!task) {
    const cacheGen = clientDatasetCacheGeneration;
    const url = toServerAssetUrl(`${baseUrl}s/${encodeURIComponent(sid)}.bin`);
    task = (async () => {
      try {
        const res = await fetch(url);
        if (!res.ok) return null;
        const buf = await res.arrayBuffer();
        const decoded = await decodeTngsBinary(buf, registryKeys);
        const cacheStatus =
          res.headers.get('x-cgs-cache') ?? res.headers.get('x-cgs-portal-source') ?? 'SSD';
        const val = { decoded, cacheStatus };
        if (cacheGen === clientDatasetCacheGeneration) {
          lruSet(hostedBinCache, key, val, activeClientCacheLimits.binMax);
        }
        return val;
      } catch {
        return null;
      } finally {
        if (cacheGen === clientDatasetCacheGeneration) {
          hostedBinInFlight.delete(key);
        }
      }
    })();
    hostedBinInFlight.set(key, task);
  }

  return awaitWithCallerSignal(task, signal);
}

async function fetchHostedComponentsBundleCached(
  baseUrl: string,
  signal?: AbortSignal,
): Promise<ParsedComponentsBundle | null> {
  if (signal?.aborted) {
    throw makeAbortError(signal.reason);
  }
  if (hostedCompsBundleCache.has(baseUrl)) {
    const val = hostedCompsBundleCache.get(baseUrl) ?? null;
    lruSet(hostedCompsBundleCache, baseUrl, val, activeClientCacheLimits.compsBundleMax);
    return val;
  }
  let task = hostedCompsBundleInFlight.get(baseUrl);
  if (!task) {
    const cacheGen = clientDatasetCacheGeneration;
    const url = toServerAssetUrl(`${baseUrl}components.json`);
    task = (async () => {
      try {
        const res = await fetch(url);
        if (!res.ok) {
          if (cacheGen === clientDatasetCacheGeneration) {
            lruSet(hostedCompsBundleCache, baseUrl, null, activeClientCacheLimits.compsBundleMax);
          }
          return null;
        }
        const raw = await readJsonPayload<Record<string, unknown>>(res);
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
          return null;
        }
        const compKeys =
          Array.isArray(raw.comp_keys) && raw.comp_keys.length > 0
            ? raw.comp_keys.map(String)
            : [...DEFAULT_COMP_KEYS];
        const bundle: ParsedComponentsBundle = {
          compKeys,
          paramsTag: typeof raw.params_tag === 'string' ? raw.params_tag : null,
          fitter: typeof raw.fitter === 'string' ? raw.fitter : null,
          atomic: parseAtomicMap(raw.params),
          entries:
            raw.entries && typeof raw.entries === 'object'
              ? (raw.entries as Record<string, Record<string, unknown>>)
              : {},
          aod:
            raw.aod && typeof raw.aod === 'object'
              ? (raw.aod as Record<string, Record<string, unknown>>)
              : {},
        };
        if (cacheGen === clientDatasetCacheGeneration) {
          lruSet(hostedCompsBundleCache, baseUrl, bundle, activeClientCacheLimits.compsBundleMax);
        }
        return bundle;
      } catch {
        return null;
      } finally {
        if (cacheGen === clientDatasetCacheGeneration) {
          hostedCompsBundleInFlight.delete(baseUrl);
        }
      }
    })();
    hostedCompsBundleInFlight.set(baseUrl, task);
  }

  return awaitWithCallerSignal(task, signal);
}

async function fetchHostedSightlineComponents(
  baseUrl: string,
  sid: string,
  signal?: AbortSignal,
): Promise<CachedSightlineComponents> {
  const key = `${baseUrl}|${sid}`;
  const hit = hostedSightlineCompsCache.get(key);
  if (hit) {
    lruSet(hostedSightlineCompsCache, key, hit, activeClientCacheLimits.sightlineCompsMax);
    return hit;
  }

  // If the full components.json is already in memory, resolve in O(1) without extra fetch
  if (hostedCompsBundleCache.has(baseUrl)) {
    const bundle = hostedCompsBundleCache.get(baseUrl);
    const ions = bundle
      ? normalizeComponentsForEntry(bundle.entries[sid], bundle.compKeys, bundle.aod[sid])
      : {};
    const val: CachedSightlineComponents = { ions, atomic: bundle?.atomic ?? {} };
    lruSet(hostedSightlineCompsCache, key, val, activeClientCacheLimits.sightlineCompsMax);
    return val;
  }

  const cacheGen = clientDatasetCacheGeneration;
  // Per-sightline `c/<sid>.json` slices are hosted on the CGM portal; HF dataset packs
  // (ISM/ICM/IGM/multi-galaxy CGM) bundle all sightlines in `components.json` (cached once on SSD + RAM).
  const tryPerSightlineSliceFirst = baseUrl.startsWith('/portals/cgm/');

  if (tryPerSightlineSliceFirst) {
    try {
      const sliceUrl = toServerAssetUrl(`${baseUrl}c/${encodeURIComponent(sid)}.json`);
      const res = await fetch(sliceUrl, { signal });
      if (res.ok) {
        const raw = (await res.json()) as Record<string, unknown>;
        const compKeys =
          Array.isArray(raw.comp_keys) && raw.comp_keys.length > 0
            ? raw.comp_keys.map(String)
            : [...DEFAULT_COMP_KEYS];
        const entriesMap =
          raw.entries && typeof raw.entries === 'object'
            ? (raw.entries as Record<string, Record<string, unknown>>)
            : null;
        const aodMap =
          raw.aod && typeof raw.aod === 'object'
            ? (raw.aod as Record<string, Record<string, unknown>>)
            : null;
        const entryRaw =
          entriesMap?.[sid] ??
          (raw.components && typeof raw.components === 'object'
            ? (raw.components as Record<string, unknown>)
            : null);
        if (entryRaw) {
          const topAod = (aodMap?.[sid] as Record<string, unknown> | undefined) ?? aodMap;
          const ions = normalizeComponentsForEntry(entryRaw, compKeys, topAod);
          const val: CachedSightlineComponents = { ions, atomic: parseAtomicMap(raw.params) };
          if (cacheGen === clientDatasetCacheGeneration) {
            lruSet(hostedSightlineCompsCache, key, val, activeClientCacheLimits.sightlineCompsMax);
          }
          return val;
        }
      }
    } catch (err) {
      if (signal?.aborted) throw err;
    }
  }

  // Load full `components.json` bundle (SSD-cached and reused in O(1) across all sightlines)
  const bundle = await fetchHostedComponentsBundleCached(baseUrl, signal);
  const ions = bundle
    ? normalizeComponentsForEntry(bundle.entries[sid], bundle.compKeys, bundle.aod[sid])
    : {};
  const val: CachedSightlineComponents = { ions, atomic: bundle?.atomic ?? {} };
  if (cacheGen === clientDatasetCacheGeneration) {
    lruSet(hostedSightlineCompsCache, key, val, activeClientCacheLimits.sightlineCompsMax);
  }
  return val;
}

function orientationToIncDeg(orientation: string | undefined): number {
  const o = (orientation ?? '').toLowerCase();
  if (o.startsWith('face')) return 12;
  if (o.startsWith('edge')) return 86;
  return 58;
}

/** Inclination the client assigns a hosted catalog entry (catalog value, else from its orientation). */
export function hostedEntryInclinationDeg(entry: HostedSightlineEntry): number {
  return typeof entry.inclination_deg === 'number' && Number.isFinite(entry.inclination_deg)
    ? entry.inclination_deg
    : orientationToIncDeg(entry.orientation);
}

/** Store ray for a selected hosted sightline (impactB = b / halfBox, clamped as the store does). */
export function hostedSelectionRay(
  object: CosmicObject,
  bKpc: number,
  azimuthDeg: number,
  inclinationDeg: number,
): RayGeometry {
  const bounds = getPhysicalRayBounds(object);
  const bPhys = bKpc / Math.max(1e-9, bounds.toKpc);
  return {
    impactB: Math.max(0, Math.min(0.95, bPhys / Math.max(1e-6, bounds.halfBox))),
    azimuthDeg,
    inclinationDeg,
  };
}

/** The hosted ray a cast opens with when no sid is selected (shared by Spectra and 2D Maps). */
export function selectHostedSightlineEntry(
  catalog: HostedCatalog,
  object: CosmicObject,
  ray: RayGeometry,
  requestedSid?: string | null,
  matchRayGeometry?: boolean,
): { entry: HostedSightlineEntry; index: number } | null {
  const entries = catalog.entries;
  if (!entries || entries.length === 0) return null;

  if (requestedSid) {
    const idx = entries.findIndex((e) => e.id === requestedSid);
    if (idx >= 0) return { entry: entries[idx], index: idx };
  }

  const bounds = getPhysicalRayBounds(object);
  const r200Kpc =
    (catalog.galaxy?.R200c_kpc && catalog.galaxy.R200c_kpc > 0 ? catalog.galaxy.R200c_kpc : null) ??
    (object.r200c && object.r200c > 0 ? object.r200c : null) ??
    bounds.halfBox * bounds.toKpc;

  if (matchRayGeometry) {
    // ray.impactB is a fraction of the object half-box everywhere in the store (slider, hostedSelectionRay).
    const halfBoxKpc = bounds.halfBox * bounds.toKpc;
    let bestIdx = 0;
    let bestDist = Infinity;
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i];
      const rho = Number.isFinite(e.b_kpc) ? e.b_kpc / Math.max(1e-6, halfBoxKpc) : 0.25;
      const db = Math.abs(rho - ray.impactB) / 0.05;
      const az = Number.isFinite(e.azimuth_deg) ? Number(e.azimuth_deg) : 0;
      const daz = Math.abs((((az - ray.azimuthDeg + 540) % 360) + 360) % 360 - 180) / 30;
      const inc =
        typeof e.inclination_deg === 'number' && Number.isFinite(e.inclination_deg)
          ? e.inclination_deg
          : orientationToIncDeg(e.orientation);
      const dinc = Math.abs(inc - ray.inclinationDeg) / 30;
      const dist = db + daz + dinc * 0.6;
      if (dist < bestDist) {
        bestDist = dist;
        bestIdx = i;
      }
    }
    return { entry: entries[bestIdx], index: bestIdx };
  }

  // Default opening sightline: prioritize starred / showcase / rich multi-ion sightlines with components
  let bestIdx = 0;
  let bestScore = -Infinity;
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    const hasStar = e.star || e.showcase ? 1000 : 0;
    const showIons = (Number(e.n_showcase_ions) || 0) * 80;
    const hasComps = e.has_components ? 40 : 0;
    const rankBonus =
      typeof e.rank === 'number' && Number.isFinite(e.rank) ? Math.max(0, 50 - e.rank) : 0;
    const scoreBonus =
      typeof e.score === 'number' && Number.isFinite(e.score) ? Math.min(40, e.score * 4) : 0;
    const bPenalty = Number.isFinite(e.b_kpc)
      ? Math.abs(e.b_kpc / Math.max(1e-6, r200Kpc) - 0.25) * 15
      : 5;
    const total = hasStar + showIons + hasComps + rankBonus + scoreBonus - bPenalty;
    if (total > bestScore) {
      bestScore = total;
      bestIdx = i;
    }
  }
  return { entry: entries[bestIdx], index: bestIdx };
}

function sampleLineLinear(
  vOut: Float32Array,
  line: DecodedTngsLine,
  vSys: number,
): Float32Array<ArrayBuffer> {
  const m = vOut.length;
  const out = new Float32Array(m);
  const { n, u0, du, flux } = line;
  if (n === 0) {
    out.fill(1);
    return out;
  }
  const v0 = u0 + vSys;
  const vLast = u0 + (n - 1) * du + vSys;
  for (let k = 0; k < m; k++) {
    const x = vOut[k];
    if (x < v0 || x > vLast) {
      out[k] = 1;
      continue;
    }
    const fIdx = (x - v0) / du;
    const j = Math.max(0, Math.min(n - 2, Math.floor(fIdx)));
    const t = Math.max(0, Math.min(1, fIdx - j));
    out[k] = n === 1 ? flux[0] : flux[j] + (flux[j + 1] - flux[j]) * t;
  }
  return out;
}

function sampleLineWithLsf(
  vOut: Float32Array,
  g: Float64Array,
  u0: number,
  du: number,
  vSys: number,
  R: number,
  box: number,
): Float32Array<ArrayBuffer> {
  const n = g.length;
  const m = vOut.length;
  const out = new Float32Array(m);
  if (n === 0) {
    out.fill(1);
    return out;
  }
  const v0 = u0 + vSys;
  const vLast = u0 + (n - 1) * du + vSys;
  if (!(R > 0) || !Number.isFinite(R)) {
    for (let k = 0; k < m; k++) {
      const x = vOut[k];
      if (x < v0 || x > vLast) {
        out[k] = 1;
        continue;
      }
      const fIdx = (x - v0) / du;
      const j = Math.max(0, Math.min(n - 2, Math.floor(fIdx)));
      const t = Math.max(0, Math.min(1, fIdx - j));
      out[k] = n === 1 ? g[0] : g[j] + (g[j + 1] - g[j]) * t;
    }
    return out;
  }

  const sig = (C_KMS / R) * FWHM_TO_SIGMA;
  const s = Math.sqrt(Math.max(sig * sig - (box * box) / 12, (LSF_FLOOR * du) ** 2));
  const h = Math.max(1, Math.min(600, Math.ceil((LSF_HALF * s) / du)));
  const inv2s2 = 0.5 / (s * s);

  for (let k = 0; k < m; k++) {
    const x = vOut[k];
    if (x < v0 || x > vLast) {
      out[k] = 1;
      continue;
    }
    const jc = Math.floor((x - v0) / du + 0.5);
    let acc = 0;
    let wSum = 0;
    for (let j = jc - h; j <= jc + h; j++) {
      const dv = x - (v0 + j * du);
      const w = Math.exp(-dv * dv * inv2s2);
      const idx = j < 0 ? 0 : j > n - 1 ? n - 1 : j;
      acc += w * g[idx];
      wSum += w;
    }
    out[k] = wSum > 0 ? acc / wSum : 1;
  }
  return out;
}

function buildVoigtFineFlux(
  atom: AtomicLineData,
  comps: Pick<HostedComponentDetail, 'v' | 'logN' | 'b'>[],
  vMin: number,
  vMax: number,
  du: number,
): { u0: number; du: number; flux: Float64Array } {
  const n = Math.max(2, Math.min(8001, Math.ceil((vMax - vMin) / du) + 1));
  const actualDu = (vMax - vMin) / (n - 1);
  const tau = new Float64Array(n);
  const lamCm = atom.lam0_A * 1e-8;
  const kTau = (SIGMA0 * atom.f * lamCm) / (SQPI * 1e5);
  const a0 = ((atom.gamma_s || 0) * lamCm) / (4 * Math.PI * 1e5);

  for (const c of comps) {
    if (!(c.b > 0) || !Number.isFinite(c.logN) || !Number.isFinite(c.v)) continue;
    const A = kTau * Math.pow(10, c.logN);
    const a = a0 / c.b;
    const ib = 1 / c.b;
    const C = A * a * ISQPI * ib;
    for (let i = 0; i < n; i++) {
      const v = vMin + i * actualDu;
      const x = (v - c.v) * ib;
      if (Math.abs(x) > 15 && a < 0.05 && C < 1e-8 * x * x) continue;
      tau[i] += A * voigtH(x, a) * ib;
    }
  }

  const flux = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    flux[i] = Math.exp(-Math.min(80, tau[i]));
  }
  return { u0: vMin, du: actualDu, flux };
}

const ION_META_BY_KEY = new Map(IONS_16.map((ion) => [ion.ion, ion]));

export function buildHostedIonSpectra(
  entry: HostedSightlineEntry,
  decoded: DecodedTngs,
  compsData: CachedSightlineComponents,
  controls: SpectraControls,
  catalogIons?: string[],
  bypassLsf = false,
): { spectra: IonSpectrum[]; componentsByIonId: Record<string, HostedComponentDetail[]>; totalComponents: number } {
  const vSys = decoded.vSys !== null && Number.isFinite(decoded.vSys) ? decoded.vSys : (Number(entry.v_sys) || 0);
  const vWin = controls.velWindow;
  const nPix = 301;
  const velocity = new Float32Array(nPix);
  const dv = (2 * vWin) / (nPix - 1);
  for (let i = 0; i < nPix; i++) {
    velocity[i] = -vWin + i * dv;
  }

  const orderedKeys = (catalogIons && catalogIons.length > 0 ? catalogIons : [...TNGS_REGISTRY_KEYS]).filter(
    (k) => Boolean(decoded.lines[k]),
  );
  for (const k of Object.keys(decoded.lines)) {
    if (!orderedKeys.includes(k)) orderedKeys.push(k);
  }

  const spectra: IonSpectrum[] = [];
  const componentsByIonId: Record<string, HostedComponentDetail[]> = {};
  let totalComponents = 0;

  for (const ionKey of orderedKeys) {
    const line = decoded.lines[ionKey];
    if (!line) continue;
    const speciesMeta = ION_META_BY_KEY.get(ionKey);
    // Use the catalog row only when it is the same transition: hosted Si IV is the 1403 line, the row is 1394.
    const meta =
      speciesMeta && !(line.rest > 0 && Math.abs(speciesMeta.wavelengthA - line.rest) > 0.5) ? speciesMeta : undefined;
    const ionId = meta?.id ?? `${ionKey}_${Math.round(line.rest)}`;
    const band = speciesMeta?.band ?? (line.rest < 100 ? 'X-ray' : line.rest < 912 ? 'EUV' : 'UV');
    const wavelengthA = Number.isFinite(line.rest) && line.rest > 0 ? line.rest : (meta?.wavelengthA ?? 1215.67);
    const label = meta?.label ?? `${ionKey} ${wavelengthA >= 100 ? Math.round(wavelengthA) : wavelengthA.toFixed(1)}`;
    const R = bypassLsf
      ? 0
      : band === 'UV'
        ? controls.rUV
        : band === 'EUV'
          ? controls.rEUV
          : controls.rXray;

    const intrinsic = sampleLineLinear(velocity, line, vSys);
    const lsfFlux = bypassLsf
      ? new Float32Array(intrinsic)
      : sampleLineWithLsf(velocity, line.flux, line.u0, line.du, vSys, R, line.du);

    const detailComps = compsData.ions[ionKey] ?? [];
    componentsByIonId[ionId] = detailComps;
    totalComponents += detailComps.length;

    let voigtFit: Float32Array<ArrayBuffer> = lsfFlux;
    if (detailComps.length > 0) {
      const ref = getIonAtomicLine(ionId, wavelengthA);
      const atom: AtomicLineData = compsData.atomic[ionKey] ?? {
        lam0_A: wavelengthA,
        f: ref.fOsc,
        gamma_s: ref.gammaS,
      };
      const padV = R > 0 ? Math.max(80, (C_KMS / Math.max(300, R)) * 3) : 80;
      const fineDu = Math.max(0.5, Math.min(2.0, (2 * (vWin + padV)) / 2400));
      const fineModel = buildVoigtFineFlux(atom, detailComps, -vWin - padV, vWin + padV, fineDu);
      voigtFit = sampleLineWithLsf(velocity, fineModel.flux, fineModel.u0, fineModel.du, 0, R, 0);
    }

    // Deterministic Gaussian photon noise on the LSF-convolved spectrum; controls.snr is per resolution element
    const noisy = new Float32Array(nPix);
    const sigmaNoise = 1 / snrPerPixel(Math.max(2, controls.snr), dv, R);
    const rng = mulberry32(hashSeed(`${entry.id}|${ionKey}|${R}|${controls.snr}`));
    // Over the library's own grid: many of its lines are narrower than the pixels drawn here.
    let ewKmS = 0;
    for (let i = 0; i < line.flux.length; i++) {
      if (Math.abs(line.u0 + i * line.du + vSys) <= vWin) {
        ewKmS += (1 - Math.max(0, Math.min(1, line.flux[i]))) * line.du;
      }
    }
    for (let i = 0; i < nPix; i++) {
      const u1 = Math.max(1e-7, rng());
      const u2 = rng();
      const g = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
      noisy[i] = Math.max(-0.15, Math.min(1.35, lsfFlux[i] + g * sigmaNoise));
    }

    const ewMilliA = Math.max(0, (ewKmS / C_KMS) * wavelengthA * 1000);
    const rawLogN = entry.logN?.[ionKey] ?? entry.logN_aod?.[ionKey];
    let logNTotal = typeof rawLogN === 'number' && Number.isFinite(rawLogN) && rawLogN > 0 ? rawLogN : 0;
    if (logNTotal === 0 && detailComps.length > 0) {
      let sumN = 0;
      for (const c of detailComps) {
        const effLogN = c.isLowerLimit && c.logNLo !== null ? Math.min(c.logN, c.logNLo) : c.logN;
        if (Number.isFinite(effLogN) && effLogN > 0) sumN += Math.pow(10, effLogN);
      }
      if (sumN > 0) logNTotal = Math.log10(sumN);
    }

    const components: VoigtComponent[] = detailComps.map((c) => ({
      vCenter: c.v,
      logN: c.isLowerLimit && c.logNLo !== null ? Math.min(c.logN, c.logNLo) : c.logN,
      bDoppler: c.b,
    }));

    spectra.push({
      ionId,
      label,
      band,
      wavelengthA,
      velocity,
      intrinsic,
      noisy,
      voigtFit,
      logNTotal,
      ...(typeof entry.logN?.[ionKey] === 'number' && logNTotal === entry.logN[ionKey] ? { gasLogN: logNTotal } : {}),
      ewMilliA,
      components,
      fluxErr: new Float32Array(nPix).fill(sigmaNoise),
      ...(compsData.atomic[ionKey] ? { atom: compsData.atomic[ionKey] } : {}),
      bTurbKms: LIBRARY_B_TURB_KMS,
    });
  }

  return { spectra, componentsByIonId, totalComponents };
}

/**
 * Ion model a hosted sightline library was made with, as its catalog records it. The TNG50 488530
 * catalog has no `spectra_source` and names only its Trident version: that library used Trident's
 * HM2012 table (the rule of `TRIDENT_SRC` in portals/cgm/js/app.js).
 */
export function hostedLibraryIonModel(catalog: HostedCatalog): string {
  const { ion_table: ionTable, trident } = catalog.generation ?? {};
  for (const v of [catalog.spectra_source?.ion_model, ionTable]) {
    if (typeof v === 'string' && v.trim()) return v.trim();
  }
  return trident ? 'Trident HM2012' : 'ion model not recorded';
}

export function deriveHostedProvenance(catalog: HostedCatalog, baseUrl: string): string {
  const sourceKind = baseUrl.startsWith('/portals/') ? 'Bundled Portal' : 'HF SSD';
  const pickStr = (val: unknown, keys: readonly string[]): string | null => {
    if (typeof val === 'string') {
      const s = val.trim();
      return s.length > 0 ? s : null;
    }
    if (!val || typeof val !== 'object') return null;
    const obj = val as Record<string, unknown>;
    for (const k of keys) {
      const v = obj[k];
      if (typeof v === 'string' && v.trim().length > 0) {
        return v.trim();
      }
    }
    return null;
  };

  const explicit =
    pickStr(catalog.spectra_source, ['provenance', 'label', 'description']) ??
    pickStr(catalog.generation, ['provenance', 'label']);
  if (explicit) {
    return `${explicit} (${sourceKind})`;
  }

  const sim =
    pickStr(catalog.galaxy, ['simulation', 'suite', 'sim', 'name']) ??
    pickStr(catalog.generation, ['simulation', 'code']) ??
    pickStr(catalog.spectra_source, ['simulation', 'source', 'code']);
  const cloudy =
    pickStr(catalog.generation, ['cloudy_version', 'ionization_model', 'cloudy', 'ion_table']) ??
    pickStr(catalog.spectra_source, ['cloudy_version', 'ionization_model']);

  if (sim && cloudy) return `${sim} / ${cloudy} (${sourceKind})`;
  if (sim) return `${sim} (${sourceKind})`;
  if (cloudy) return `Hosted Atlas / ${cloudy} (${sourceKind})`;
  return `Hosted Atlas (${sourceKind})`;
}

async function fetchRealHostedSightlineSpectrum(params: {
  object: CosmicObject;
  ray: RayGeometry;
  controls: SpectraControls;
  sightlineId?: string | null;
  matchRayGeometry?: boolean;
  bypassLsf?: boolean;
  signal?: AbortSignal;
}): Promise<CastSightlineResult | null> {
  const { object, ray, controls, sightlineId, matchRayGeometry, bypassLsf = false, signal } = params;
  const baseUrl = resolveHostedLibraryBaseUrl(object);
  if (!baseUrl) return null;

  const t0 = performance.now();
  const catRes = await fetchHostedCatalogCached(baseUrl, signal);
  if (!catRes || signal?.aborted) return null;

  const picked = selectHostedSightlineEntry(
    catRes.catalog,
    object,
    ray,
    sightlineId,
    matchRayGeometry,
  );
  if (!picked) return null;

  const { entry, index } = picked;
  const [binRes, compsData] = await Promise.all([
    fetchHostedBinCached(baseUrl, entry.id, catRes.catalog.ions, signal),
    fetchHostedSightlineComponents(baseUrl, entry.id, signal),
  ]);
  if (!binRes || signal?.aborted) return null;

  const built = buildHostedIonSpectra(
    entry,
    binRes.decoded,
    compsData,
    controls,
    catRes.catalog.ions,
    bypassLsf,
  );
  if (built.spectra.length === 0) return null;

  const vSys =
    binRes.decoded.vSys !== null && Number.isFinite(binRes.decoded.vSys)
      ? binRes.decoded.vSys
      : (Number(entry.v_sys) || 0);
  const incDeg = hostedEntryInclinationDeg(entry);
  const provenance = deriveHostedProvenance(catRes.catalog, baseUrl);

  return {
    spectra: built.spectra,
    latencyMs: Math.max(0.4, performance.now() - t0),
    source: 'hf-cloud',
    provenance,
    losProfile: null,
    hosted: {
      sid: entry.id,
      bKpc: Number.isFinite(entry.b_kpc) ? entry.b_kpc : 0,
      azimuthDeg: Number.isFinite(entry.azimuth_deg) ? Number(entry.azimuth_deg) : 0,
      inclinationDeg: incDeg,
      orientation: entry.orientation || 'random',
      vSys,
      totalComponents: built.totalComponents,
      catalogSize: catRes.catalog.entries.length,
      sightlineIndex: index,
      entryIds: catRes.catalog.entries.map((e) => e.id),
      entries: catRes.catalog.entries,
      provenanceLabel: provenance,
      ionModel: hostedLibraryIonModel(catRes.catalog),
      cacheStatus: binRes.cacheStatus,
      componentsByIonId: built.componentsByIonId,
    },
  };
}

export function mapRustSpectraPayload(rawSpectra: Array<Record<string, unknown>>): IonSpectrum[] {
  return rawSpectra.map((s, idx) => {
    const meta = IONS_16.find((m) => m.ion === s.name);
    const fitObj = s.voigt_fit as
      | { model_flux?: number[]; components?: Array<Record<string, number>> }
      | null
      | undefined;
    const fluxLsf = (s.flux_lsf as ArrayLike<number>) ?? (s.voigt_fit as ArrayLike<number>) ?? [];
    return {
      ionId: String(meta?.id ?? s.name ?? s.ion_id ?? s.ionId ?? `ion-${idx}`),
      label: String(s.label ?? meta?.label ?? `Ion ${idx}`),
      band: (s.band ?? meta?.band ?? 'UV') as IonSpectrum['band'],
      wavelengthA: Number(
        s.lambda_a ?? s.wavelength_a ?? s.wavelengthA ?? meta?.wavelengthA ?? 1215.67,
      ),
      velocity: new Float32Array(((s.velocity_kms ?? s.velocity) as ArrayLike<number>) ?? []),
      intrinsic: new Float32Array(((s.flux_true ?? s.intrinsic) as ArrayLike<number>) ?? []),
      noisy: new Float32Array(((s.flux_observed ?? s.noisy) as ArrayLike<number>) ?? []),
      ...(isNumericArray(s.flux_err) ? { fluxErr: new Float32Array(s.flux_err) } : {}),
      ...(typeof s.b_turb_kms === 'number' ? { bTurbKms: s.b_turb_kms } : {}),
      voigtFit: new Float32Array(fitObj?.model_flux ?? fluxLsf),
      logNTotal: Number(s.log10_n_cm2 ?? s.log_n_total ?? s.logNTotal ?? 0),
      ...(Number(s.log10_n_cm2) > 0 ? { gasLogN: Number(s.log10_n_cm2) } : {}),
      ewMilliA: Number(
        s.ew_angstrom != null ? Number(s.ew_angstrom) * 1000 : (s.ew_ma ?? s.ewMilliA ?? 0),
      ),
      components: (fitObj?.components ?? []).map((c) => ({
        vCenter: Number(c.v_center_kms ?? 0),
        logN: Number(c.log10_n_cm2 ?? 0),
        bDoppler: Number(c.b_kms ?? 15),
      })),
    };
  });
}

export interface CastLocalSurveyParams {
  n_rays?: number;
  b_min_kpc?: number;
  b_max_kpc?: number;
  seed?: number;
  model?: 'c17-fg11' | 'c23-fg20';
  estimator?: 'nearest_cell';
  signal?: AbortSignal;
}

export interface CastLocalSurveyResponse {
  entries: HostedSightlineEntry[];
  n_rays: number;
  elapsed_ms: number;
  b_min_kpc: number;
  b_max_kpc: number;
  model: string;
  model_label?: string;
  seed?: number;
  ions?: string[];
  disk_frame?: [[number, number, number], [number, number, number], [number, number, number]];
  center_kpc?: [number, number, number];
  galaxy?: HostedCatalog['galaxy'];
}

/**
 * Cast a Rayon-parallel stratified exact SALSA Voronoi sightline survey across the
 * currently loaded local simulation snapshot via POST /api/simulation/cast-survey.
 */
export async function castLocalSimulationSurvey(
  params: CastLocalSurveyParams = {},
): Promise<CastLocalSurveyResponse> {
  const { signal, ...bodyFields } = params;
  return inFlightTracker.track(
    {
      key: 'local-survey',
      label: 'Running sightline survey…',
      workspace: 'spectra',
    },
    async () => {
      const res = await fetch(`${API_BASE}/api/simulation/cast-survey`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(bodyFields),
        signal,
      });
      if (!res.ok) {
        throw new Error(await readApiErrorMessage(res));
      }
      return readJsonPayload<CastLocalSurveyResponse>(res);
    },
  );
}

/**
 * Fetch real hosted sightline spectra (`catalog.json` + `s/<sid>.bin` + `components.json`)
 * through `cgs-server`'s local SSD cache for all 945 hosted objects, or cast a live sightline
 * ray via Rust `cgs-server` (`POST /api/ray/cast` for Local HDF5, `POST /api/spectrum` for
 * custom rays / offline hosted fallback), with graceful client synthesis if server is offline.
 */
export async function castSightlineRay(params: {
  engineMode: EngineMode;
  object: CosmicObject;
  ray: RayGeometry;
  controls: SpectraControls;
  sightlineId?: string | null;
  customRay?: boolean;
  matchRayGeometry?: boolean;
  rayEndpoints?: { p0: [number, number, number]; p1: [number, number, number] } | null;
  model?: 'c17-fg11' | 'c23-fg20';
  bypassLsf?: boolean;
  zObs?: number;
  signal?: AbortSignal;
  /** Optional keyed abort slot so rapid scrubs immediately cancel superseded casts. */
  cancelKey?: string;
}): Promise<CastSightlineResult> {
  const { signal: linkedSignal, cleanup } = createLinkedAbort(
    coreAbortRegistry,
    params.cancelKey,
    params.signal,
  );
  const doneTracking = inFlightTracker.begin({
    key: params.cancelKey ?? 'sightline-ray',
    label: 'Updating spectrum…',
    workspace: 'spectra',
  });
  try {
    return await castSightlineRayInternal({ ...params, signal: linkedSignal });
  } finally {
    cleanup();
    doneTracking();
  }
}

export interface CellAttributionParams extends RayCastParams {
  engineMode: EngineMode;
  model?: 'c17-fg11' | 'c23-fg20';
  /** Backend ion name (`IONS_16[].ion`, e.g. `OVI`). */
  ion: string;
  vLoKms: number;
  vHiKms: number;
  signal?: AbortSignal;
}

const CELL_ATTRIBUTION_CACHE_MAX = 24;
const cellAttributionCache = new Map<string, CellAttribution>();

/**
 * Trace the optical depth of one ion in a velocity window back to the ray's gas cells
 * (`attribution` on `POST /api/ray/cast` for local snapshots, `POST /api/hosted/raycast` for hosted
 * Option B cells). Requested lazily by the Spectra pane and cached per ray, ion and window. The server
 * re-casts the ray; LSF and noise do not enter tau, so they stay out of the cache key.
 */
export async function fetchCellAttribution(params: CellAttributionParams): Promise<CellAttribution> {
  const { object, engineMode, model, ion, rayEndpoints, signal, controls } = params;
  const isLocalSnapshot =
    engineMode === 'rust-local' || Boolean(object.hdf5Path) || object.id.startsWith('native-');
  const { rayPayload, synthesisPayload, halfBoxKpc } = buildRayRequest(params);
  const vWin = controls.velWindow;
  const lo = Math.max(-vWin, Math.min(params.vLoKms, params.vHiKms));
  const hi = Math.min(vWin, Math.max(params.vLoKms, params.vHiKms));
  if (!(hi > lo)) throw new Error('Velocity window is outside the spectrum');
  const key = JSON.stringify([
    isLocalSnapshot ? 'local' : 'hosted',
    object.id,
    object.baseUrl ?? null,
    rayPayload,
    rayEndpoints ?? null,
    model ?? null,
    params.controls.estimator ?? null,
    synthesisPayload.b_turb_kms,
    synthesisPayload.v_min_kms,
    synthesisPayload.redshift,
    ion,
    lo,
    hi,
  ]);
  const hit = cellAttributionCache.get(key);
  if (hit) {
    cellAttributionCache.delete(key);
    cellAttributionCache.set(key, hit);
    return hit;
  }
  const body = {
    ray: rayPayload,
    ...(model ? { model } : {}),
    ...(params.controls.estimator ? { estimator: params.controls.estimator } : {}),
    synthesis: synthesisPayload,
    include_samples: false,
    include_absorbers: false,
    include_flux_true: false,
    include_flux_lsf: false,
    attribution: { ion, v_lo_kms: lo, v_hi_kms: hi, cell_profiles: true },
    ...(isLocalSnapshot
      ? {}
      : {
          object_id: object.id,
          ...(object.baseUrl ? { base_url: object.baseUrl } : {}),
          ...(rayEndpoints ? { p0: rayEndpoints.p0, p1: rayEndpoints.p1 } : {}),
          scale: object.scale,
          suite: object.suite,
          box_size: halfBoxKpc * 2,
        }),
  };
  const res = await fetch(
    `${API_BASE}${isLocalSnapshot ? '/api/ray/cast' : '/api/hosted/raycast'}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: BINARY_ACCEPT },
      body: JSON.stringify(body),
      signal,
    },
  );
  if (!res.ok) {
    throw new Error(await readApiErrorMessage(res, { includeStatusPrefix: true }));
  }
  let json: any;
  try {
    json = await readPayload<any>(res);
  } catch (err) {
    if (err instanceof SyntaxError) {
      throw new Error(`Malformed JSON response (HTTP ${res.status})`);
    }
    throw new Error(
      sanitizeApiErrorText(err instanceof Error ? err.message : String(err)) ||
        `Malformed response (HTTP ${res.status})`,
    );
  }
  if (!json || typeof json !== 'object') {
    throw new Error(`Malformed response (HTTP ${res.status})`);
  }
  if (json.synthetic === true || (!isLocalSnapshot && json.source !== 'hosted_option_b')) {
    throw new Error('Not simulation cells');
  }
  const parsed = parseCellAttribution(json.attribution, rayPayload.length_kpc);
  if (!parsed) throw new Error('Server returned no attribution');
  cellAttributionCache.set(key, parsed);
  if (cellAttributionCache.size > CELL_ATTRIBUTION_CACHE_MAX) {
    cellAttributionCache.delete(cellAttributionCache.keys().next().value as string);
  }
  return parsed;
}

let lineCatalogRequest: Promise<LineCatalog | null> | null = null;

/** The server's line list, fetched once. Null from a server without `/api/lines` (the picker then keeps its built-in lines). */
export function fetchLineCatalog(): Promise<LineCatalog | null> {
  lineCatalogRequest ??= (async () => {
    let catalog: LineCatalog | null = null;
    try {
      const res = await fetch(`${API_BASE}/api/lines`, { headers: { Accept: 'application/json' } });
      if (res.ok) catalog = parseLineCatalog(await res.json(), [...SPECTRA_LINE_CATALOG, LIBRARY_SIIV_LINE]);
      else if (res.status !== 404) lineCatalogRequest = null;
    } catch {
      // No server yet: the next caller asks again. A 404 is an older server and stays the answer.
      lineCatalogRequest = null;
    }
    if (catalog) setLineCatalog(catalog);
    return catalog;
  })();
  return lineCatalogRequest;
}

export interface LineCastParams extends RayCastParams {
  engineMode: EngineMode;
  model: 'c17-fg11' | 'c23-fg20';
  /** `rayEndpoints` are a library entry's, in simulation-box axes; the gas cells are in the disk frame. */
  boxFrame?: boolean;
}

const LINE_CACHE_MAX = 512;
const lineSpectrumCache = new Map<string, IonSpectrum>();

/** Everything a generated line depends on: the object, the ray, the model and the instrument settings. */
export function lineCastKey(params: LineCastParams): string {
  const { object, engineMode, model } = params;
  const { rayPayload, synthesisPayload } = buildRayRequest(params);
  return JSON.stringify([
    engineMode,
    object.id,
    object.hdf5Path ?? null,
    object.baseUrl ?? null,
    rayPayload,
    Boolean(params.boxFrame),
    synthesisPayload,
    model,
    params.controls.estimator ?? null,
  ]);
}

/** A line already generated for this ray and these settings. */
export function cachedLineSpectrum(castKey: string, lineId: string): IonSpectrum | null {
  return lineSpectrumCache.get(`${castKey}|${lineId}`) ?? null;
}

/** Drops generated lines: another file can be loaded under the same object id. */
export function clearLineSpectrumCache(): void {
  lineSpectrumCache.clear();
}

/**
 * Generate `lines` on this ray (`lines` on `POST /api/ray/cast` for local snapshots and on
 * `POST /api/hosted/raycast` for hosted gas cells) and cache each one. Rejects with the server's
 * sentence; there is no procedural or client-side stand-in for a line. `rayEndpoints` must already
 * be in the frame of the gas cells; `castKey` is the `lineCastKey` the results are cached under.
 */
export async function fetchLineSpectra(
  params: Omit<LineCastParams, 'boxFrame'> & { castKey: string; lines: readonly CatalogLine[]; signal?: AbortSignal },
): Promise<IonSpectrum[]> {
  const { object, engineMode, model, rayEndpoints, castKey, lines, signal } = params;
  const isLocalSnapshot =
    engineMode === 'rust-local' || Boolean(object.hdf5Path) || object.id.startsWith('native-');
  const { rayPayload, synthesisPayload, halfBoxKpc } = buildRayRequest(params);
  const res = await fetch(`${API_BASE}${isLocalSnapshot ? '/api/ray/cast' : '/api/hosted/raycast'}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: BINARY_ACCEPT },
    body: JSON.stringify({
      ray: rayPayload,
      model,
      lines: lines.map((l) => l.serverId),
      ...(params.controls.estimator ? { estimator: params.controls.estimator } : {}),
      synthesis: synthesisPayload,
      include_samples: false,
      include_absorbers: false,
      ...(isLocalSnapshot
        ? {}
        : {
            object_id: object.id,
            ...(object.baseUrl ? { base_url: object.baseUrl } : {}),
            ...(rayEndpoints ? { p0: rayEndpoints.p0, p1: rayEndpoints.p1 } : {}),
            scale: object.scale,
            suite: object.suite,
            box_size: halfBoxKpc * 2,
          }),
    }),
    signal,
  });
  if (!res.ok) {
    throw new Error(await readApiErrorMessage(res, { fields: ['fallback_reason', 'error'] }));
  }
  const json = await readPayload<any>(res);
  if (!isLocalSnapshot && (json?.synthetic === true || json?.source !== 'hosted_option_b')) {
    throw new Error('The server has no gas cells for this object');
  }
  const rows = new Map<string, Record<string, unknown>>(
    (Array.isArray(json?.line_spectra) ? json.line_spectra : []).map((r: any) => [String(r?.line_id), r]),
  );
  const missing = lines.filter((l) => !rows.has(l.serverId));
  if (missing.length > 0) throw new Error(`The server did not return ${missing.map((l) => l.label).join(', ')}`);
  return lines.map((l) => {
    const r = rows.get(l.serverId)!;
    const spec: IonSpectrum = {
      ...mapRustSpectraPayload([{ ...r, ion_id: l.id, label: l.label }])[0],
      atom: { lam0_A: Number(r.lambda_a), f: Number(r.f_osc), gamma_s: Number(r.gamma_s) },
      ...(typeof json.estimator?.id === 'string' ? { estimator: json.estimator.id } : {}),
      ...(typeof json.cold_phase === 'string' ? { coldPhase: json.cold_phase } : {}),
      line: {
        ionModel: String(r.ion_model ?? ''),
        atomicSource: String(r.atomic_source ?? ''),
        abundanceSource: String(r.abundance_source ?? ''),
        notes: Array.isArray(r.notes) ? r.notes.map(String) : [],
        ...(json.coverage?.partial_coverage === true ? { coverage: Number(json.coverage.coverage_fraction) } : {}),
      },
    };
    const key = `${castKey}|${l.id}`;
    lineSpectrumCache.delete(key);
    lineSpectrumCache.set(key, spec);
    if (lineSpectrumCache.size > LINE_CACHE_MAX) {
      lineSpectrumCache.delete(lineSpectrumCache.keys().next().value as string);
    }
    return spec;
  });
}

type RayCastParams = Pick<
  Parameters<typeof castSightlineRay>[0],
  'object' | 'ray' | 'controls' | 'rayEndpoints' | 'bypassLsf' | 'zObs'
>;

/** Ray and synthesis request bodies shared by the spectrum cast and the cell attribution call. */
function buildRayRequest(params: RayCastParams) {
  const { object, ray, controls, rayEndpoints, bypassLsf = false, zObs } = params;
  const phi = (ray.azimuthDeg * Math.PI) / 180;
  const theta = (ray.inclinationDeg * Math.PI) / 180;
  const dx = Math.sin(theta) * Math.cos(phi);
  const dy = Math.cos(theta);
  const dz = Math.sin(theta) * Math.sin(phi);
  // Orthogonal impact vector
  const rx = Math.abs(dy) > 0.9 ? 1 : 0;
  const ry = Math.abs(dy) > 0.9 ? 0 : 1;
  const rz = 0;
  let px = dy * rz - dz * ry;
  let py = dz * rx - dx * rz;
  let pz = dx * ry - dy * rx;
  const plen = Math.hypot(px, py, pz) || 1;
  px /= plen;
  py /= plen;
  pz /= plen;

  const bounds = getPhysicalRayBounds(object);
  const halfBoxKpc = bounds.halfBox * bounds.toKpc;
  const bKpc = Math.max(0, Math.min(0.95, ray.impactB)) * halfBoxKpc;
  const halfLenKpc = 0.5 * defaultRayLengthKpc(object);
  let originKpc: [number, number, number] = [
    px * bKpc - dx * halfLenKpc,
    py * bKpc - dy * halfLenKpc,
    pz * bKpc - dz * halfLenKpc,
  ];
  let rayDir: [number, number, number] = [dx, dy, dz];
  let rayLengthKpc = halfLenKpc * 2;
  if (
    rayEndpoints &&
    Array.isArray(rayEndpoints.p0) &&
    Array.isArray(rayEndpoints.p1) &&
    rayEndpoints.p0.length === 3 &&
    rayEndpoints.p1.length === 3
  ) {
    const vx = rayEndpoints.p1[0] - rayEndpoints.p0[0];
    const vy = rayEndpoints.p1[1] - rayEndpoints.p0[1];
    const vz = rayEndpoints.p1[2] - rayEndpoints.p0[2];
    const vlen = Math.hypot(vx, vy, vz);
    if (Number.isFinite(vlen) && vlen > 1e-6) {
      originKpc = [rayEndpoints.p0[0], rayEndpoints.p0[1], rayEndpoints.p0[2]];
      rayDir = [vx / vlen, vy / vlen, vz / vlen];
      rayLengthKpc = vlen;
    }
  }
  const rayPayload = {
    origin_kpc: originKpc,
    direction: rayDir,
    length_kpc: rayLengthKpc,
    num_samples: 256,
  };
  const synthesisPayload = {
    v_min_kms: -controls.velWindow,
    v_max_kms: controls.velWindow,
    num_pixels: 241,
    b_turb_kms: controls.bTurbKms ?? DEFAULT_B_TURB_KMS,
    // null is the server's "no LSF"; it refuses 0.
    resolving_power: bypassLsf ? null : controls.rUV,
    resolving_power_euv: bypassLsf ? null : controls.rEUV,
    resolving_power_xray: bypassLsf ? null : controls.rXray,
    ...(!bypassLsf && controls.uvLsf && (controls.bandFilter === 'ALL' || controls.bandFilter === 'UV')
      ? { lsf: controls.uvLsf }
      : {}),
    redshift:
      typeof zObs === 'number' && Number.isFinite(zObs) && zObs > 0
        ? zObs
        : Number.isFinite(object.redshift) && object.redshift > 0
          ? object.redshift
          : 0,
    snr: controls.snr,
    noise_seed: 42,
    run_voigt_fit: false,
  };

  return { rayPayload, synthesisPayload, halfBoxKpc, rayLengthKpc };
}

async function castSightlineRayInternal(params: {
  engineMode: EngineMode;
  object: CosmicObject;
  ray: RayGeometry;
  controls: SpectraControls;
  sightlineId?: string | null;
  customRay?: boolean;
  matchRayGeometry?: boolean;
  rayEndpoints?: { p0: [number, number, number]; p1: [number, number, number] } | null;
  model?: 'c17-fg11' | 'c23-fg20';
  bypassLsf?: boolean;
  zObs?: number;
  signal?: AbortSignal;
}): Promise<CastSightlineResult> {
  const {
    engineMode,
    object,
    ray,
    controls,
    sightlineId,
    customRay,
    matchRayGeometry,
    rayEndpoints,
    model,
    bypassLsf = false,
    signal,
  } = params;
  const t0 = performance.now();
  const isLocalSnapshot =
    engineMode === 'rust-local' || Boolean(object.hdf5Path) || object.id.startsWith('native-');
  let lastError: string | undefined;

  // 1. Real hosted catalog + TNGS binary + components.json through cgs-server SSD cache
  //    (returns null at once when the object has no precomputed sightline library: the real ISM bundles)
  if (!isLocalSnapshot && !customRay && !rayEndpoints) {
    try {
      const hostedRes = await fetchRealHostedSightlineSpectrum({
        object,
        ray,
        controls,
        sightlineId,
        matchRayGeometry,
        bypassLsf,
        signal,
      });
      if (hostedRes) {
        return hostedRes;
      }
    } catch (err) {
      if (signal?.aborted) throw err;
      lastError = err instanceof Error ? err.message : String(err);
    }
  }

  // 2. Live Rust SALSA + CLOUDY raycast:
  //    - Local HDF5 via POST /api/ray/cast
  //    - Hosted catalog custom ray: POST /api/hosted/raycast first (HF Option B CGS1 gas cells, if a bundle is
  //      published); otherwise POST /api/spectrum on the procedural object model. Callers read `dataProvenance`.
  const endpoint = isLocalSnapshot ? `${API_BASE}/api/ray/cast` : `${API_BASE}/api/spectrum`;

  const { rayPayload, synthesisPayload, halfBoxKpc } = buildRayRequest(params);
  const estimatorPayload = controls.estimator ? { estimator: controls.estimator } : {};

  let hostedFallbackReason: string | undefined;
  if (!isLocalSnapshot) {
    try {
      const hostedRaycastRes = await fetch(`${API_BASE}/api/hosted/raycast`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: BINARY_ACCEPT },
        body: JSON.stringify({
          object_id: object.id,
          ...(object.baseUrl ? { base_url: object.baseUrl } : {}),
          ...(rayEndpoints ? { p0: rayEndpoints.p0, p1: rayEndpoints.p1 } : {}),
          ray: rayPayload,
          ...(model ? { model } : {}),
          ...estimatorPayload,
          synthesis: synthesisPayload,
          include_samples: false,
          include_absorbers: true,
          scale: object.scale,
          suite: object.suite,
          box_size: halfBoxKpc * 2,
        }),
        signal,
      });
      if (hostedRaycastRes.ok) {
        const json = await readPayload<any>(hostedRaycastRes);
        if (
          Array.isArray(json.spectra) &&
          json.spectra.length > 0 &&
          json.synthetic !== true &&
          json.source === 'hosted_option_b' &&
          (json.data_provenance ?? 'simulation_cells') === 'simulation_cells'
        ) {
          return parseRustRayCastResponse(json, t0, undefined);
        }
      } else {
        const reason = await readApiErrorMessage(hostedRaycastRes, {
          fields: ['fallback_reason', 'error'],
          fallback: '',
          jsonOnly: true,
        });
        if (reason) {
          hostedFallbackReason = reason;
        }
      }
    } catch (err) {
      if (signal?.aborted) throw err;
      // Network or endpoint error: fall through cleanly to /api/spectrum procedural preview
    }
  }

  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: BINARY_ACCEPT },
      body: JSON.stringify({
        ray: rayPayload,
        ...(model ? { model } : {}),
        ...estimatorPayload,
        synthesis: synthesisPayload,
        include_samples: false,
        include_absorbers: true,
        ...(!isLocalSnapshot
          ? {
              object_id: object.id,
              scale: object.scale,
              suite: object.suite,
              box_size: halfBoxKpc * 2,
            }
          : {}),
      }),
      signal,
    });

    if (res.ok) {
      const json = await readPayload<any>(res);
      if (Array.isArray(json.spectra) && json.spectra.length > 0) {
        return parseRustRayCastResponse(json, t0, hostedFallbackReason);
      }
      lastError = 'Server returned no spectra';
    } else {
      lastError = await readApiErrorMessage(res, { includeStatusPrefix: true });
    }
  } catch (err) {
    if (signal?.aborted) throw err;
    lastError = sanitizeApiErrorText(err instanceof Error ? err.message : String(err)) || 'Request failed';
  }

  const spectra = synthesize16IonSpectra(object, ray, controls, bypassLsf);
  return {
    spectra,
    latencyMs: performance.now() - t0,
    source: 'synthetic',
    provenance: OFFLINE_PREVIEW_PROVENANCE,
    ...(hostedFallbackReason ? { fallbackReason: hostedFallbackReason } : {}),
    error: lastError,
  };
}

function parseRustRayCastResponse(
  json: any,
  t0: number,
  fallbackReason?: string,
): CastSightlineResult {
  const estimator = typeof json.estimator?.id === 'string' ? json.estimator.id : undefined;
  const coldPhase = typeof json.cold_phase === 'string' ? json.cold_phase : undefined;
  const spectra = mapRustSpectraPayload(json.spectra as Array<Record<string, unknown>>).map((sp) => ({
    ...sp,
    ...(estimator ? { estimator } : {}),
    ...(coldPhase ? { coldPhase } : {}),
  }));
  const latencyMs = Number(json.total_ms ?? json.latency_ms ?? (performance.now() - t0));
  const rawLos = Array.isArray(json.los_profile) ? (json.los_profile as Array<Record<string, unknown>>) : null;
  const parsedLos: LosProfileSample[] = [];
  if (rawLos) {
    for (const item of rawLos) {
      if (!item || typeof item !== 'object') continue;
      const s_kpc = Number(item.s_kpc);
      const log_nh = Number(item.log_nh);
      const log_t = Number(item.log_t);
      const log_z = Number(item.log_z);
      const v_los_kms = Number(item.v_los_kms);
      if (
        Number.isFinite(s_kpc) &&
        Number.isFinite(log_nh) &&
        Number.isFinite(log_t) &&
        Number.isFinite(log_z) &&
        Number.isFinite(v_los_kms)
      ) {
        const dm_cum = Number(item.dm_cum);
        const rm_cum = Number(item.rm_cum);
        const y_cum = Number(item.y_cum);
        parsedLos.push({
          s_kpc,
          log_nh,
          log_t,
          log_z,
          v_los_kms,
          ...(Number.isFinite(dm_cum) ? { dm_cum } : {}),
          ...(Number.isFinite(rm_cum) ? { rm_cum } : {}),
          ...(Number.isFinite(y_cum) ? { y_cum } : {}),
        });
      }
    }
  }
  const parsedCapsule =
    json.provenance && typeof json.provenance === 'object'
      ? (json.provenance as SightlineProvenanceCapsule)
      : null;
  const parsedAnomalies = Array.isArray(json.anomalies)
    ? (json.anomalies as SightlineAnomalyFlag[])
    : [];
  const rawMm =
    json.multi_messenger && typeof json.multi_messenger === 'object'
      ? (json.multi_messenger as Record<string, unknown>)
      : null;
  const parsedMultiMessenger: MultiMessengerIntegrals | null =
    rawMm &&
    Number.isFinite(Number(rawMm.dm_pc_cm3)) &&
    Number.isFinite(Number(rawMm.compton_y)) &&
    Number.isFinite(Number(rawMm.ksz_dt_uk))
      ? {
          dm_pc_cm3: Number(rawMm.dm_pc_cm3),
          rm_rad_m2: Number.isFinite(Number(rawMm.rm_rad_m2)) ? Number(rawMm.rm_rad_m2) : 0,
          compton_y: Number(rawMm.compton_y),
          ksz_b: Number.isFinite(Number(rawMm.ksz_b)) ? Number(rawMm.ksz_b) : 0,
          ksz_dt_uk: Number(rawMm.ksz_dt_uk),
          has_bfield: Boolean(rawMm.has_bfield),
          path_length_kpc: Number.isFinite(Number(rawMm.path_length_kpc))
            ? Number(rawMm.path_length_kpc)
            : 0,
        }
      : null;
  const serverSource = typeof json.source === 'string' ? json.source : undefined;
  const dataProvenance = typeof json.data_provenance === 'string' ? json.data_provenance : undefined;
  // The explicit field wins: any value other than `simulation_cells` is not a cast on real cells.
  // shortcut: `hosted_precomputed_spectra` (remote_hf, never sent by this UI) also lands on the procedural badge; give it its own badge if the UI starts requesting it.
  const serverSynthetic =
    (dataProvenance !== undefined && dataProvenance !== 'simulation_cells') ||
    (typeof json.synthetic === 'boolean'
      ? json.synthetic
      : isProceduralServerSnapshot({
          serverSource,
          provenanceCapsule: parsedCapsule,
        }));
  const isHostedOptionB = !serverSynthetic && serverSource === 'hosted_option_b';
  const bundleUrl = typeof json.bundle_url === 'string' ? json.bundle_url : undefined;
  return {
    spectra,
    latencyMs,
    source: 'rust-local',
    provenance: serverSynthetic
      ? PROCEDURAL_OBJECT_PROVENANCE
      : isHostedOptionB
        ? HOSTED_OPTION_B_PROVENANCE
        : LIVE_RUST_PROVENANCE,
    losProfile: parsedLos.length > 0 ? parsedLos : null,
    provenanceCapsule: parsedCapsule,
    anomalies: parsedAnomalies,
    multiMessenger: parsedMultiMessenger,
    ...(typeof json.noise_seed === 'string' ? { noiseSeed: json.noise_seed } : {}),
    absorbers: parseSpiceAbsorbers(json.absorbers),
    ...(serverSource ? { serverSource } : {}),
    serverSynthetic,
    ...(dataProvenance ? { dataProvenance } : {}),
    ...(bundleUrl ? { bundleUrl } : {}),
    ...(fallbackReason ? { fallbackReason } : {}),
  };
}

export const LIVE_RUST_PROVENANCE = 'Live Rust SALSA + CLOUDY';
/** Label for real Hugging Face Option B CGS1 gas-cell raycasts cast via `POST /api/hosted/raycast`. */
export const HOSTED_OPTION_B_PROVENANCE = 'Hosted Option B (HF)';
/** Label for server-side procedural/demo snapshots: Rust synthesized spectra from synthetic cells, not real simulation data. */
export const PROCEDURAL_OBJECT_PROVENANCE = 'Procedural object model (not simulation data)';
/** Label for client-side procedural spectra: no backend was reached, so this is not simulation data. */
export const OFFLINE_PREVIEW_PROVENANCE = 'Offline procedural preview (not simulation data)';

/**
 * True when a Rust server spectrum or raycast payload came from a procedural/demo snapshot
 * (`snapshot_format === "Synthetic"`, `source === "rust-object-local"`, or `synthetic === true`)
 * rather than loaded simulation particle or grid data.
 */
export function isProceduralServerSnapshot(info: {
  source?: string | null;
  serverSource?: string | null;
  synthetic?: boolean | null;
  provenanceCapsule?: Pick<SightlineProvenanceCapsule, 'snapshot_format'> | null;
}): boolean {
  if (info.synthetic === true) return true;
  if (info.serverSource === 'rust-object-local' || info.source === 'rust-object-local') return true;
  const fmt = info.provenanceCapsule?.snapshot_format ?? '';
  return /^synthetic$/i.test(fmt.trim());
}

/**
 * Offline procedural preview used only when no backend answers: toy cloud columns, exact Voigt
 * profiles, Gaussian LSF applied to the flux, and Gaussian noise of sigma = 1/(S/N).
 */
export function synthesize16IonSpectra(
  object: CosmicObject,
  ray: RayGeometry,
  controls: SpectraControls,
  bypassLsf = false,
): IonSpectrum[] {
  const nPix = 240;
  const vMax = controls.velWindow;
  const velocity = new Float32Array(nPix);
  const dv = (2 * vMax) / (nPix - 1);
  for (let i = 0; i < nPix; i++) {
    velocity[i] = -vMax + i * dv;
  }

  // Deterministic cloud kinematics along the sightline parameterized smoothly by (b, phi, theta)
  const objSeed = hashSeed(object.id);
  const phiRad = (ray.azimuthDeg * Math.PI) / 180;
  const thetaRad = (ray.inclinationDeg * Math.PI) / 180;
  const b = ray.impactB;

  // Scale-characteristic virial velocity & temperature
  const scaleVvir =
    object.scale === 'ISM' ? 45 :
    object.scale === 'CGM' ? 175 :
    object.scale === 'ICM' ? 680 : 260;

  const scaleLogT =
    object.scale === 'ISM' ? 4.4 :
    object.scale === 'CGM' ? 5.65 :
    object.scale === 'ICM' ? 7.35 : 5.9;

  // Generate 3 coherent kinematic cloud complexes along this sightline
  const clouds = [0, 1, 2].map((k) => {
    const phase = (objSeed % 997) * 0.013 + k * 2.17;
    const vBase =
      Math.sin(phiRad * (1 + k * 0.5) + phase) *
      Math.sin(thetaRad + k * 0.7) *
      scaleVvir *
      (0.35 + 0.55 * (1 - b * 0.65));
    const logTCloud = scaleLogT + (k - 1) * 0.85 + 0.25 * Math.cos(phiRad * 2 + k);
    const weight = Math.exp(-b * (1.15 + k * 0.55)) * (0.75 + 0.25 * Math.cos(thetaRad * 2 + phase));
    return { vCenter: vBase, logT: logTCloud, weight };
  });

  const cKmS = 299792.458;

  return IONS_16.map((ion, ionIdx) => {
    const R = bypassLsf
      ? 0
      : ion.band === 'UV'
        ? controls.rUV
        : ion.band === 'EUV'
          ? controls.rEUV
          : controls.rXray;

    const rng = mulberry32(objSeed ^ (ionIdx * 2654435761) ^ Math.round(ray.impactB * 1000) ^ Math.round(ray.azimuthDeg * 10));

    const components: VoigtComponent[] = [];
    let totalN = 0;

    for (let k = 0; k < clouds.length; k++) {
      const cl = clouds[k];
      const tempMatch = Math.exp(-Math.pow((cl.logT - ion.logTpeak) / 0.85, 2));
      const baseLogN =
        ion.ion === 'HI' ? 14.9 :
        ion.band === 'X-ray' ? 15.6 :
        ion.band === 'EUV' ? 13.9 : 13.7;
      const logN = baseLogN + Math.log10(Math.max(0.015, cl.weight * (0.18 + 1.15 * tempMatch)));
      const bThermal = Math.sqrt(Math.pow(10, Math.min(7.2, ion.logTpeak)) / 1e4) * (ion.ion === 'HI' ? 12.9 : 4.2);
      const bTurb = scaleVvir * 0.12 * (0.7 + 0.5 * (k / 2));
      const bDoppler = Math.max(8, Math.min(240, Math.hypot(bThermal, bTurb)));

      if (logN > 11.4) {
        components.push({
          vCenter: cl.vCenter + (k - 1) * 14 * Math.sin(phiRad + ionIdx),
          logN,
          bDoppler,
        });
        totalN += Math.pow(10, logN);
      }
    }

    // Exact Voigt tau on a fine grid, then the instrument LSF is applied to the flux (not to tau).
    const pad =
      (R > 0 ? 5 * (cKmS / Math.max(300, R)) : 0) +
      3 * Math.max(0, ...components.map((c) => c.bDoppler));
    const fine = buildVoigtFineFlux(
      { lam0_A: ion.wavelengthA, f: ion.fOsc, gamma_s: ion.gamma },
      components.map((c) => ({ v: c.vCenter, logN: c.logN, b: c.bDoppler })),
      -vMax - pad,
      vMax + pad,
      0.5,
    );
    const intrinsic = sampleLineWithLsf(velocity, fine.flux, fine.u0, fine.du, 0, 0, 0);
    const voigtFit =
      R > 0
        ? sampleLineWithLsf(velocity, fine.flux, fine.u0, fine.du, 0, Math.max(300, R), 0)
        : new Float32Array(intrinsic);
    let ewKmS = 0;
    for (let i = 0; i < fine.flux.length; i++) ewKmS += (1 - fine.flux[i]) * fine.du;

    // Gaussian noise; controls.snr is per resolution element
    const noisy = new Float32Array(nPix);
    const sigmaNoise = 1 / snrPerPixel(Math.max(2, controls.snr), dv, R > 0 ? Math.max(300, R) : 0);
    for (let i = 0; i < nPix; i++) {
      // Box-Muller
      const u1 = Math.max(1e-6, rng());
      const u2 = rng();
      const g = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
      noisy[i] = Math.max(-0.15, Math.min(1.35, voigtFit[i] + g * sigmaNoise));
    }

    const ewMilliA = Math.max(0, (ewKmS / cKmS) * ion.wavelengthA * 1000);
    const logNTotal = totalN > 0 ? Math.log10(totalN) : 0;

    return {
      ionId: ion.id,
      label: ion.label,
      band: ion.band,
      wavelengthA: ion.wavelengthA,
      velocity,
      intrinsic,
      noisy,
      voigtFit,
      logNTotal,
      ...(logNTotal > 0 ? { gasLogN: logNTotal } : {}),
      ewMilliA,
      components,
      fluxErr: new Float32Array(nPix).fill(sigmaNoise),
      atom: { lam0_A: ion.wavelengthA, f: ion.fOsc, gamma_s: ion.gamma },
    };
  });
}

export interface VelocityXcorrResult {
  dv_peak_kms: number;
  r_max: number;
  fwhm_kms: number;
  lags_kms: number[];
  xi: number[];
  aligned: boolean;
}

function interpSortedLocal(xs: number[], ys: number[], x: number): number {
  const n = xs.length;
  if (n === 0) return 0;
  if (x <= xs[0]) return ys[0];
  if (x >= xs[n - 1]) return ys[n - 1];
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (xs[mid] <= x) lo = mid;
    else hi = mid;
  }
  const span = xs[hi] - xs[lo];
  if (span <= 0) return ys[lo];
  const t = (x - xs[lo]) / span;
  return ys[lo] + t * (ys[hi] - ys[lo]);
}

/**
 * Pure TypeScript fallback mirror of `cgs_core::kinematics::compute_velocity_xcorr`
 * used only when `POST /api/kinematics/xcorr` is unavailable (static/offline mode).
 */
export function computeVelocityXcorrLocal(
  velKms: ArrayLike<number>,
  fluxA: ArrayLike<number>,
  fluxB: ArrayLike<number>,
  maxLagKms = 250,
): VelocityXcorrResult {
  const nRaw = Math.min(velKms.length, fluxA.length, fluxB.length);
  if (nRaw < 3) {
    return { dv_peak_kms: 0, r_max: 0, fwhm_kms: 0, lags_kms: [], xi: [], aligned: false };
  }

  // Collect finite velocity samples and absorption decrements d(v) = max(0, 1 - F(v))
  const samples: Array<[number, number, number]> = [];
  for (let i = 0; i < nRaw; i++) {
    const v = Number(velKms[i]);
    if (!Number.isFinite(v)) continue;
    const fa = Number.isFinite(fluxA[i]) ? Number(fluxA[i]) : 1;
    const fb = Number.isFinite(fluxB[i]) ? Number(fluxB[i]) : 1;
    samples.push([v, Math.max(0, 1 - fa), Math.max(0, 1 - fb)]);
  }
  const n = samples.length;
  if (n < 3) {
    return { dv_peak_kms: 0, r_max: 0, fwhm_kms: 0, lags_kms: [], xi: [], aligned: false };
  }

  let ascending = true;
  let descending = true;
  for (let i = 1; i < n; i++) {
    if (samples[i][0] < samples[i - 1][0]) ascending = false;
    if (samples[i][0] > samples[i - 1][0]) descending = false;
  }
  if (!ascending) {
    if (descending) {
      samples.reverse();
    } else {
      samples.sort((a, b) => a[0] - b[0]);
    }
  }

  const vStart = samples[0][0];
  const vEnd = samples[n - 1][0];
  const span = vEnd - vStart;
  if (!Number.isFinite(span) || span <= 1e-9) {
    return { dv_peak_kms: 0, r_max: 0, fwhm_kms: 0, lags_kms: [], xi: [], aligned: false };
  }
  const dv = span / (n - 1);

  let uniform = true;
  for (let i = 1; i < n; i++) {
    const step = samples[i][0] - samples[i - 1][0];
    if (step <= 0 || Math.abs(step - dv) > 0.01 * dv) {
      uniform = false;
      break;
    }
  }

  const da = new Float64Array(n);
  const db = new Float64Array(n);
  let meanAAll = 0;
  let meanBAll = 0;
  if (uniform) {
    for (let i = 0; i < n; i++) {
      da[i] = samples[i][1];
      db[i] = samples[i][2];
      meanAAll += da[i];
      meanBAll += db[i];
    }
  } else {
    const xs = samples.map((s) => s[0]);
    const ya = samples.map((s) => s[1]);
    const yb = samples.map((s) => s[2]);
    for (let i = 0; i < n; i++) {
      const v = vStart + i * dv;
      da[i] = interpSortedLocal(xs, ya, v);
      db[i] = interpSortedLocal(xs, yb, v);
      meanAAll += da[i];
      meanBAll += db[i];
    }
  }
  meanAAll /= n;
  meanBAll /= n;
  let varAAll = 0;
  let varBAll = 0;
  for (let i = 0; i < n; i++) {
    varAAll += (da[i] - meanAAll) ** 2;
    varBAll += (db[i] - meanBAll) ** 2;
  }

  const effMaxLag = Number.isFinite(maxLagKms) && maxLagKms > 0 ? Math.min(maxLagKms, 0.85 * span) : Math.min(250, 0.5 * span);
  const maxLagPix = Math.max(0, Math.min(n - 3, Math.floor(effMaxLag / dv)));
  const lags: number[] = [];
  const xi: number[] = [];

  if (varAAll <= 1e-12 || varBAll <= 1e-12) {
    for (let k = -maxLagPix; k <= maxLagPix; k++) {
      lags.push(k * dv);
      xi.push(0);
    }
    return { dv_peak_kms: 0, r_max: 0, fwhm_kms: 0, lags_kms: lags, xi, aligned: false };
  }

  for (let k = -maxLagPix; k <= maxLagPix; k++) {
    lags.push(k * dv);
    const startA = k >= 0 ? 0 : -k;
    const startB = k >= 0 ? k : 0;
    const len = n - Math.abs(k);
    if (len < 3) {
      xi.push(0);
      continue;
    }
    let sumA = 0;
    let sumB = 0;
    for (let j = 0; j < len; j++) {
      sumA += da[startA + j];
      sumB += db[startB + j];
    }
    const mA = sumA / len;
    const mB = sumB / len;
    let num = 0;
    let denA = 0;
    let denB = 0;
    for (let j = 0; j < len; j++) {
      const xa = da[startA + j] - mA;
      const xb = db[startB + j] - mB;
      num += xa * xb;
      denA += xa * xa;
      denB += xb * xb;
    }
    xi.push(denA > 1e-12 && denB > 1e-12 ? Math.max(-1, Math.min(1, num / Math.sqrt(denA * denB))) : 0);
  }

  let bestIdx = 0;
  let bestVal = -Infinity;
  for (let i = 0; i < xi.length; i++) {
    if (xi[i] > bestVal + 1e-12 || (Math.abs(xi[i] - bestVal) <= 1e-12 && Math.abs(lags[i]) < Math.abs(lags[bestIdx]))) {
      bestVal = xi[i];
      bestIdx = i;
    }
  }

  let dvPeak = lags[bestIdx];
  let rMax = Math.max(-1, Math.min(1, xi[bestIdx]));
  if (bestIdx > 0 && bestIdx + 1 < xi.length) {
    const ym = xi[bestIdx - 1];
    const y0 = xi[bestIdx];
    const yp = xi[bestIdx + 1];
    const denom = ym - 2 * y0 + yp;
    if (denom < -1e-12) {
      const delta = Math.max(-0.5, Math.min(0.5, (0.5 * (ym - yp)) / denom));
      dvPeak = lags[bestIdx] + delta * dv;
      rMax = Math.max(-1, Math.min(1, y0 - 0.25 * (ym - yp) * delta));
    }
  }

  let fwhm = 0;
  if (rMax > 1e-9 && xi.length >= 3) {
    const half = 0.5 * rMax;
    let vLeft = lags[0];
    let leftCrossed = false;
    for (let i = bestIdx; i > 0; i--) {
      if (xi[i - 1] <= half) {
        const yHi = xi[i];
        const yLo = xi[i - 1];
        const frac = Math.abs(yHi - yLo) > 1e-12 ? Math.max(0, Math.min(1, (yHi - half) / (yHi - yLo))) : 0.5;
        vLeft = lags[i] - frac * (lags[i] - lags[i - 1]);
        leftCrossed = true;
        break;
      }
    }
    let vRight = lags[xi.length - 1];
    let rightCrossed = false;
    for (let j = bestIdx; j + 1 < xi.length; j++) {
      if (xi[j + 1] <= half) {
        const yHi = xi[j];
        const yLo = xi[j + 1];
        const frac = Math.abs(yHi - yLo) > 1e-12 ? Math.max(0, Math.min(1, (yHi - half) / (yHi - yLo))) : 0.5;
        vRight = lags[j] + frac * (lags[j + 1] - lags[j]);
        rightCrossed = true;
        break;
      }
    }
    if (leftCrossed && rightCrossed) {
      fwhm = Math.max(0, vRight - vLeft);
    } else if (leftCrossed) {
      fwhm = Math.max(0, 2 * (dvPeak - vLeft));
    } else if (rightCrossed) {
      fwhm = Math.max(0, 2 * (vRight - dvPeak));
    } else {
      fwhm = 0;
    }
  }

  return {
    dv_peak_kms: dvPeak,
    r_max: rMax,
    fwhm_kms: fwhm,
    lags_kms: lags,
    xi,
    aligned: Math.abs(dvPeak) <= 15 && rMax >= 0.5,
  };
}

/**
 * Compute multi-ion velocity cross-correlation ξ(Δv) via Rust cgs-server (`POST /api/kinematics/xcorr`),
 * falling back cleanly to the identical local algorithm if offline.
 */
export async function computeVelocityXcorr(params: {
  vel_kms: ArrayLike<number>;
  flux_a: ArrayLike<number>;
  flux_b: ArrayLike<number>;
  max_lag_kms?: number;
  signal?: AbortSignal;
  cancelKey?: string;
}): Promise<VelocityXcorrResult> {
  const maxLag = params.max_lag_kms ?? 220;
  const { signal: linkedSignal, cleanup } = createLinkedAbort(
    coreAbortRegistry,
    params.cancelKey,
    params.signal,
  );
  const doneTracking = inFlightTracker.begin({
    key: params.cancelKey ?? 'velocity-xcorr',
    label: 'Computing cross-correlation…',
    workspace: 'spectra',
  });
  try {
    const res = await fetch(`${API_BASE}/api/kinematics/xcorr`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        vel_kms: Array.from(params.vel_kms),
        flux_a: Array.from(params.flux_a),
        flux_b: Array.from(params.flux_b),
        max_lag_kms: maxLag,
      }),
      signal: linkedSignal,
    });
    if (res.ok) {
      const json = (await res.json()) as VelocityXcorrResult;
      if (
        typeof json.dv_peak_kms === 'number' &&
        typeof json.r_max === 'number' &&
        Array.isArray(json.lags_kms) &&
        Array.isArray(json.xi)
      ) {
        return json;
      }
    }
  } catch (err) {
    if (linkedSignal?.aborted) throw err;
  } finally {
    cleanup();
    doneTracking();
  }
  return computeVelocityXcorrLocal(params.vel_kms, params.flux_a, params.flux_b, maxLag);
}


/**
 * Cosmological flat-LCDM parameters returned by `/api/raycast/compound`.
 */
export interface CompoundRayCosmology {
  h0_kms_mpc: number;
  omega_m: number;
  omega_l: number;
}

/**
 * Typed response summary from `POST /api/raycast/compound`, preserving `provenanceCapsule`,
 * `anomalies`, and `cosmology` so the Spectra pane can surface compound-ray LUT clamping notices.
 */
export interface CompoundRayApiResponse {
  z_start: number;
  z_end: number;
  total_length_kpc: number;
  delta_x: number;
  num_segments: number;
  provenanceCapsule: SightlineProvenanceCapsule | null;
  anomalies: SightlineAnomalyFlag[];
  cosmology: CompoundRayCosmology | null;
  raw: Record<string, unknown>;
}

export async function castCompoundRay(params: {
  z_start: number;
  z_end?: number;
  n_segments?: number;
  seed?: number;
  model?: string;
  signal?: AbortSignal;
}): Promise<CompoundRayApiResponse> {
  return inFlightTracker.track(
    {
      key: 'compound-ray',
      label: 'Computing compound ray…',
      workspace: 'spectra',
    },
    async () => {
      const qs = params.model ? `?model=${encodeURIComponent(params.model)}` : '';
      const res = await fetch(`${API_BASE}/api/raycast/compound${qs}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          z_start: params.z_start,
          ...(params.z_end !== undefined ? { z_end: params.z_end } : {}),
          ...(params.n_segments !== undefined ? { n_segments: params.n_segments } : {}),
          ...(params.seed !== undefined ? { seed: params.seed } : {}),
        }),
        signal: params.signal,
      });
      if (!res.ok) {
        throw new Error(
          await readApiErrorMessage(res, {
            fallback: `Compound raycast failed (${res.status})`,
          }),
        );
      }
      const json = await readJsonPayload<Record<string, unknown>>(res);
      if (!json || typeof json !== 'object' || Array.isArray(json)) {
        throw new Error(`Malformed compound raycast response (HTTP ${res.status})`);
      }
      const provenanceCapsule =
        json.provenance && typeof json.provenance === 'object'
          ? (json.provenance as SightlineProvenanceCapsule)
          : null;
      const anomalies = Array.isArray(json.anomalies)
        ? (json.anomalies as SightlineAnomalyFlag[])
        : [];
      const rawCosmo =
        json.cosmology && typeof json.cosmology === 'object'
          ? (json.cosmology as Record<string, unknown>)
          : null;
      const cosmology: CompoundRayCosmology | null =
        rawCosmo &&
        Number.isFinite(Number(rawCosmo.h0_kms_mpc)) &&
        Number.isFinite(Number(rawCosmo.omega_m)) &&
        Number.isFinite(Number(rawCosmo.omega_l))
          ? {
              h0_kms_mpc: Number(rawCosmo.h0_kms_mpc),
              omega_m: Number(rawCosmo.omega_m),
              omega_l: Number(rawCosmo.omega_l),
            }
          : null;
      return {
        z_start: Number(json.z_start ?? params.z_start),
        z_end: Number(json.z_end ?? params.z_end ?? 0),
        total_length_kpc: Number(json.total_length_kpc ?? 0),
        delta_x: Number(json.delta_x ?? 0),
        num_segments: Number(json.num_segments ?? 0),
        provenanceCapsule,
        anomalies,
        cosmology,
        raw: json,
      };
    },
  );
}

/**
 * Fold any sky-plane azimuthal angle (deg) into [0, 90] where
 * 0 deg = major axis (disk plane) and 90 deg = minor axis (bipolar outflow).
 */
export function foldAzimuthDeg(azDeg: number): number {
  if (!Number.isFinite(azDeg)) return 0;
  let a = ((azDeg % 180) + 180) % 180;
  if (a > 90) a = 180 - a;
  return Math.max(0, Math.min(90, a));
}
