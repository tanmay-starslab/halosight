/**
 * Client for the shared lab framework (`/api/labs/*`): manifests, uploads, jobs, sessions.
 * Pure helpers (defaults, `when` conditions, option checks, engine badge text) are exported
 * so the form logic is tested without a DOM.
 */
import {
  API_BASE,
  onStatusCacheInvalidated,
  readApiErrorMessage,
  readJsonPayload,
  scheduleManagedTimeout,
} from '../api/client';

export type LabOptionType = 'float' | 'int' | 'bool' | 'enum' | 'string';
export type LabValue = number | boolean | string;

export interface LabOptionSpec {
  id: string;
  type: LabOptionType;
  label: string;
  default: LabValue;
  choices?: string[];
  min?: number | null;
  max?: number | null;
  advanced?: boolean;
  help?: string | null;
  when?: string | null;
}

export interface LabInputSpec {
  id: string;
  kind: string;
  label: string;
  required: boolean;
  extensions: string[];
  max_bytes: number;
  input_kind?: string | null;
  accepts_directory?: boolean;
  help?: string | null;
  example?: string | null;
}

export interface LabManifest {
  id: string;
  name: string;
  summary: string;
  env?: string | null;
  native_fallback?: string | null;
  input_kind?: string | null;
  accepts_directory?: boolean;
  upstream: {
    package: string;
    import: string;
    tested_version?: string | null;
    licence?: string | null;
    citation?: string | null;
    bibcode?: string | null;
    backend_id?: string | null;
    homepage?: string | null;
  };
  inputs: LabInputSpec[];
  options: LabOptionSpec[];
  actions: { id: string; label: string; entry: string; timeout_s: number; outputs: string[] }[];
}

export interface LabPreflightCaveat {
  toolkit: string;
  package: string;
  pinned_version: string;
  python_abi: string;
  wheel_platforms: string[];
  no_wheel_platforms: string[];
  caveat: string;
}

export interface LabEngineStatus {
  available: boolean;
  version: string | null;
  python: string;
  env_group?: string | null;
  env?: string | null;
  preflight?: LabPreflightCaveat | null;
  /** False when the lab's plain Run stays on the built-in model although the package is installed. */
  run_uses_upstream?: boolean;
}

export interface LabListEntry {
  id: string;
  name: string;
  summary: string;
  engine: LabEngineStatus;
}

export interface LabsListPayload {
  labs: LabListEntry[];
  errors?: string[];
  preflight_caveats?: LabPreflightCaveat[];
}

export interface LabArtifact {
  type: 'table' | 'figure' | 'series' | 'json' | 'raw' | string;
  path: string;
  label: string;
}

export interface LabEngineStep {
  step: string;
  package: string;
  version: string;
}

export type LabJobStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled' | 'interrupted';

export interface LabJobView {
  job: {
    job_id: string;
    toolkit: string;
    action: string;
    status: LabJobStatus;
    error?: string | null;
    created_ms?: number;
    finished_ms?: number | null;
  };
  progress: number | null;
  stage: string | null;
  engines: LabEngineStep[];
  artifacts: LabArtifact[];
  messages: string[];
  summary: Record<string, unknown> | null;
  log_tail: string;
}

export interface LabTable {
  columns: { id: string; label: string; unit?: string }[];
  rows: (string | number | boolean | null)[][];
}

export interface LabInputRef {
  ref: string;
  name: string;
  bytes?: number;
  preview?: string[];
}

export interface LabSession {
  id?: string;
  toolkit: string;
  title?: string;
  inputs: Record<string, LabInputRef>;
  options: Record<string, LabValue>;
  jobs: string[];
  advanced: boolean;
  updated_ms?: number;
}

export const TERMINAL_STATUSES: readonly LabJobStatus[] = ['succeeded', 'failed', 'cancelled', 'interrupted'];

export function defaultOptions(m: LabManifest): Record<string, LabValue> {
  const opts = Array.isArray(m?.options) ? m.options : [];
  return Object.fromEntries(opts.map((o) => [o.id, o.default]));
}

/** `"<option> == <literal>"`; anything else (or no condition) shows the field. */
export function isOptionVisible(o: LabOptionSpec, values: Record<string, LabValue>, advanced: boolean): boolean {
  if (o.advanced && !advanced) return false;
  const m = /^\s*([a-z0-9_]+)\s*==\s*(.+?)\s*$/.exec(o.when ?? '');
  if (!m) return true;
  const raw = m[2].replace(/^["']|["']$/g, '');
  const val = values && Object.prototype.hasOwnProperty.call(values, m[1]) ? values[m[1]] : undefined;
  return String(val) === raw;
}

/** Mirror of the server check, so the form flags a bad value before Run. */
export function checkOption(o: LabOptionSpec, v: unknown): string | null {
  const hasMin = typeof o.min === 'number' && Number.isFinite(o.min);
  const hasMax = typeof o.max === 'number' && Number.isFinite(o.max);
  const inBounds = (x: number) =>
    (!hasMin || x >= (o.min as number)) && (!hasMax || x <= (o.max as number))
      ? null
      : `between ${hasMin ? o.min : '-inf'} and ${hasMax ? o.max : 'inf'}`;
  switch (o.type) {
    case 'float':
      return typeof v === 'number' && Number.isFinite(v) ? inBounds(v) : 'a number';
    case 'int':
      return typeof v === 'number' && Number.isInteger(v) ? inBounds(v) : 'a whole number';
    case 'bool':
      return typeof v === 'boolean' ? null : 'true or false';
    case 'enum':
      return typeof v === 'string' && Array.isArray(o.choices) && o.choices.includes(v)
        ? null
        : 'one of the listed choices';
    case 'string':
      return typeof v === 'string' && v.length <= 1024 ? null : 'a short text';
    default:
      return 'a supported value';
  }
}

/** Badge text that names what actually ran; never claims upstream without an engine record. */
export function engineBadgeText(steps: LabEngineStep[], status: LabEngineStatus | null, pkg: string): string {
  if (Array.isArray(steps) && steps.length > 0) {
    let only: string | null = null;
    for (const s of steps) {
      const label = `${s.package} ${s.version}`;
      if (only === null) {
        only = label;
      } else if (only !== label) {
        return 'Mixed';
      }
    }
    if (only !== null) return only;
  }
  if (status?.available) return `${pkg} ${status.version ?? ''}`.trim();
  return `${pkg} not installed`;
}

export function formatCell(v: unknown): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) return '';
    if (Number.isInteger(v)) return String(v);
    const a = Math.abs(v);
    return a !== 0 && (a < 1e-3 || a >= 1e6) ? v.toExponential(3) : String(Number(v.toPrecision(5)));
  }
  return String(v);
}

export function newSessionId(): string {
  const rnd =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
  return `s-${rnd.toLowerCase()}`.replace(/[^a-z0-9_-]/g, '').slice(0, 48);
}

export interface LabRequestOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
}

const DEFAULT_LAB_FETCH_TIMEOUT_MS = 30_000;
const DEFAULT_LAB_REQUEST_TIMEOUT_MS = 60_000;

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

function hasAsciiControlChar(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

function assertNonEmptyId(value: string, label: string): string {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  if (!trimmed || trimmed === '.' || trimmed === '..' || hasAsciiControlChar(trimmed)) {
    throw new Error(`Invalid ${label}`);
  }
  return trimmed;
}

function encodeArtifactPath(path: string): string {
  if (typeof path !== 'string' || !path.trim() || hasAsciiControlChar(path) || path.includes('\\')) {
    throw new Error('Invalid artifact path');
  }
  const parts = path.split('/');
  for (const part of parts) {
    if (!part || part === '.' || part === '..') {
      throw new Error('Invalid artifact path');
    }
  }
  return parts.map(enc).join('/');
}

async function fetchWithSignal<T>(
  fetcher: typeof fetch,
  url: string,
  init: RequestInit | undefined,
  opts: LabRequestOptions | undefined,
  defaultTimeoutMs: number,
  consume: (resp: Response) => Promise<T>,
): Promise<T> {
  const activeSignals = [init?.signal, opts?.signal].filter((s): s is AbortSignal => Boolean(s));
  for (const s of activeSignals) {
    if (s.aborted) {
      throw makeAbortError(s.reason);
    }
  }
  const rawTimeout = opts?.timeoutMs ?? defaultTimeoutMs;
  const timeoutMs = Number.isFinite(rawTimeout) && rawTimeout > 0 ? Math.floor(rawTimeout) : 0;

  let signal: AbortSignal | undefined = activeSignals.length === 1 ? activeSignals[0] : undefined;
  let cleanup = () => {};
  if (activeSignals.length > 1 || timeoutMs > 0) {
    const ctrl = new AbortController();
    signal = ctrl.signal;
    const listeners: Array<{ src: AbortSignal; fn: () => void }> = [];
    for (const src of activeSignals) {
      const fn = () => {
        ctrl.abort(src.reason);
      };
      src.addEventListener('abort', fn, { once: true });
      listeners.push({ src, fn });
    }
    const cancelTimer =
      timeoutMs > 0
        ? scheduleManagedTimeout(() => {
            ctrl.abort(makeTimeoutError(`Lab request timed out after ${timeoutMs} ms`));
          }, timeoutMs)
        : () => {};
    let cleaned = false;
    cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      cancelTimer();
      for (const { src, fn } of listeners) {
        src.removeEventListener('abort', fn);
      }
    };
  }

  try {
    const resp = await fetcher(url, signal ? { ...init, signal } : init);
    return await consume(resp);
  } finally {
    cleanup();
  }
}

async function raceWithAbortAndTimeout<T>(
  promise: Promise<T>,
  signal: AbortSignal | undefined,
  timeoutMs: number,
  fallbackOnAbort: () => T,
): Promise<T> {
  if (signal?.aborted) {
    return fallbackOnAbort();
  }
  if (!signal && !(timeoutMs > 0)) {
    return promise;
  }
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    let cancelTimer = () => {};
    const onAbort = () => {
      if (settled) return;
      settled = true;
      cancelTimer();
      if (signal) {
        signal.removeEventListener('abort', onAbort);
      }
      resolve(fallbackOnAbort());
    };
    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
    }
    if (timeoutMs > 0) {
      cancelTimer = scheduleManagedTimeout(onAbort, timeoutMs);
    }
    promise.then(
      (value) => {
        if (settled) return;
        settled = true;
        cancelTimer();
        if (signal) {
          signal.removeEventListener('abort', onAbort);
        }
        resolve(value);
      },
      (err) => {
        if (settled) return;
        settled = true;
        cancelTimer();
        if (signal) {
          signal.removeEventListener('abort', onAbort);
        }
        reject(err);
      },
    );
  });
}

async function json<T>(resp: Response): Promise<T> {
  if (!resp.ok) {
    const status = typeof resp.status === 'number' && Number.isFinite(resp.status) ? resp.status : 0;
    const fallback = status > 0 ? `HTTP ${status}` : 'HTTP error';
    throw new Error(await readApiErrorMessage(resp, { fallback }));
  }
  return readJsonPayload<T>(resp);
}

async function assertOk(resp: Response): Promise<void> {
  if (!resp.ok) {
    const status = typeof resp.status === 'number' && Number.isFinite(resp.status) ? resp.status : 0;
    const fallback = status > 0 ? `HTTP ${status}` : 'HTTP error';
    throw new Error(await readApiErrorMessage(resp, { fallback }));
  }
  await resp.body?.cancel?.().catch(() => undefined);
}

const enc = encodeURIComponent;

const LABS_CACHE_TTL_MS = 30_000;
type LabsListListener = (payload: LabsListPayload | null) => void;

let cachedLabsPayload: LabsListPayload | null = null;
let cachedLabsAtMs = 0;
let labsCacheGeneration = 0;
let inflightLabsFetch: Promise<LabsListPayload | null> | null = null;
const labsListeners = new Set<LabsListListener>();

onStatusCacheInvalidated((keyOrPrefix) => {
  if (
    !keyOrPrefix ||
    keyOrPrefix.includes('/api/labs') ||
    keyOrPrefix.includes('/api/backends/status') ||
    keyOrPrefix.includes('/api/envs')
  ) {
    labsCacheGeneration += 1;
    cachedLabsAtMs = 0;
    inflightLabsFetch = null;
  }
});

function clonePreflightCaveat(c: LabPreflightCaveat): LabPreflightCaveat {
  return {
    ...c,
    wheel_platforms: Array.isArray(c.wheel_platforms) ? c.wheel_platforms.slice() : [],
    no_wheel_platforms: Array.isArray(c.no_wheel_platforms) ? c.no_wheel_platforms.slice() : [],
  };
}

function cloneLabsPayload(payload: LabsListPayload | null): LabsListPayload | null {
  if (!payload || typeof payload !== 'object') return null;
  return {
    ...payload,
    labs: Array.isArray(payload.labs)
      ? payload.labs
          .filter((lab): lab is LabListEntry => Boolean(lab && typeof lab === 'object'))
          .map((lab) => ({
            ...lab,
            engine:
              lab.engine && typeof lab.engine === 'object'
                ? {
                    ...lab.engine,
                    ...(lab.engine.preflight && typeof lab.engine.preflight === 'object'
                      ? { preflight: clonePreflightCaveat(lab.engine.preflight) }
                      : {}),
                  }
                : { available: false, version: null, python: '' },
          }))
      : [],
    ...(Array.isArray(payload.errors)
      ? { errors: payload.errors.filter((e): e is string => typeof e === 'string') }
      : {}),
    ...(Array.isArray(payload.preflight_caveats)
      ? {
          preflight_caveats: payload.preflight_caveats
            .filter((c): c is LabPreflightCaveat => Boolean(c && typeof c === 'object'))
            .map(clonePreflightCaveat),
        }
      : {}),
  };
}

function emitLabsListChange(): void {
  const snapshot = Array.from(labsListeners);
  for (const fn of snapshot) {
    try {
      fn(cachedLabsPayload);
    } catch {
      // Never let one subscriber break others.
    }
  }
}

export function getCachedLabsList(): LabsListPayload | null {
  return cachedLabsPayload;
}

export function setCachedLabsList(payload: LabsListPayload | null): void {
  labsCacheGeneration += 1;
  inflightLabsFetch = null;
  cachedLabsPayload = cloneLabsPayload(payload);
  cachedLabsAtMs = cachedLabsPayload ? Date.now() : 0;
  emitLabsListChange();
}

export function subscribeLabsList(listener: LabsListListener): () => void {
  labsListeners.add(listener);
  return () => {
    labsListeners.delete(listener);
  };
}

export async function fetchLabsList(opts: {
  force?: boolean;
  fetcher?: typeof fetch;
  apiBase?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
} = {}): Promise<LabsListPayload | null> {
  if (opts.signal?.aborted) {
    return cachedLabsPayload;
  }
  const force = Boolean(opts.force);
  const now = Date.now();
  if (!force && cachedLabsPayload && now - cachedLabsAtMs < LABS_CACHE_TTL_MS) {
    return cachedLabsPayload;
  }
  if (!force && inflightLabsFetch) {
    const waiterTimeoutMs =
      typeof opts.timeoutMs === 'number' && Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0
        ? Math.floor(opts.timeoutMs)
        : 0;
    return opts.signal || waiterTimeoutMs > 0
      ? raceWithAbortAndTimeout(inflightLabsFetch, opts.signal, waiterTimeoutMs, () => cachedLabsPayload)
      : inflightLabsFetch;
  }
  const fetcher = opts.fetcher ?? (typeof fetch === 'function' ? fetch : undefined);
  if (!fetcher) return cachedLabsPayload;

  const base = opts.apiBase ?? API_BASE;
  const startGen = labsCacheGeneration;
  let req: Promise<LabsListPayload | null> | null = null;
  req = (async (): Promise<LabsListPayload | null> => {
    try {
      return await fetchWithSignal(
        fetcher,
        `${base}/api/labs`,
        undefined,
        { signal: opts.signal, timeoutMs: opts.timeoutMs },
        DEFAULT_LAB_FETCH_TIMEOUT_MS,
        async (resp) => {
          if (labsCacheGeneration !== startGen || opts.signal?.aborted) {
            await resp.body?.cancel?.().catch(() => undefined);
            return cachedLabsPayload;
          }
          if (!resp.ok) {
            await resp.body?.cancel?.().catch(() => undefined);
            return cachedLabsPayload;
          }
          const data = await readJsonPayload<LabsListPayload>(resp, 'Labs list');
          if (labsCacheGeneration !== startGen || opts.signal?.aborted) {
            return cachedLabsPayload;
          }
          if (!data || !Array.isArray(data.labs)) return cachedLabsPayload;
          cachedLabsPayload = cloneLabsPayload(data);
          cachedLabsAtMs = Date.now();
          emitLabsListChange();
          return cachedLabsPayload;
        },
      );
    } catch {
      return cachedLabsPayload;
    } finally {
      if (inflightLabsFetch === req) {
        inflightLabsFetch = null;
      }
    }
  })();

  if (!opts.signal) {
    inflightLabsFetch = req;
  }
  return req;
}

export function resetLabsListCacheForTests(): void {
  labsCacheGeneration += 1;
  cachedLabsPayload = null;
  cachedLabsAtMs = 0;
  inflightLabsFetch = null;
  labsListeners.clear();
}

export const labApi = {
  async listLabs(opts?: LabRequestOptions): Promise<LabsListPayload | null> {
    return fetchLabsList(opts);
  },
  async getLab(
    id: string,
    opts?: LabRequestOptions,
  ): Promise<{ manifest: LabManifest; engine: LabEngineStatus }> {
    const safeId = assertNonEmptyId(id, 'lab ID');
    return fetchWithSignal(
      fetch,
      `${API_BASE}/api/labs/${enc(safeId)}`,
      undefined,
      opts,
      DEFAULT_LAB_REQUEST_TIMEOUT_MS,
      (resp) => json(resp),
    );
  },
  async upload(
    sid: string,
    toolkit: string,
    slot: string,
    file: File,
    opts?: LabRequestOptions,
  ): Promise<LabInputRef & { ok: boolean }> {
    const safeSid = assertNonEmptyId(sid, 'session ID');
    const safeToolkit = assertNonEmptyId(toolkit, 'toolkit ID');
    const safeSlot = assertNonEmptyId(slot, 'input slot');
    const url = `${API_BASE}/api/labs/sessions/${enc(safeSid)}/inputs/${enc(safeSlot)}?toolkit=${enc(safeToolkit)}&name=${enc(file.name)}`;
    return fetchWithSignal(
      fetch,
      url,
      { method: 'POST', body: file, headers: { 'Content-Type': 'application/octet-stream' } },
      opts,
      0,
      (resp) => json(resp),
    );
  },
  async run(
    body: {
      toolkit: string;
      action: string;
      session_id: string;
      inputs: Record<string, string>;
      options: Record<string, LabValue>;
    },
    opts?: LabRequestOptions,
  ): Promise<{ job_id: string }> {
    return fetchWithSignal(
      fetch,
      `${API_BASE}/api/labs/run`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...body, target: 'local' }),
      },
      opts,
      DEFAULT_LAB_REQUEST_TIMEOUT_MS,
      (resp) => json(resp),
    );
  },
  async job(id: string, opts?: LabRequestOptions): Promise<LabJobView> {
    const safeId = assertNonEmptyId(id, 'job ID');
    return fetchWithSignal(
      fetch,
      `${API_BASE}/api/labs/jobs/${enc(safeId)}`,
      undefined,
      opts,
      DEFAULT_LAB_REQUEST_TIMEOUT_MS,
      (resp) => json(resp),
    );
  },
  async cancel(id: string, opts?: LabRequestOptions): Promise<void> {
    const safeId = assertNonEmptyId(id, 'job ID');
    return fetchWithSignal(
      fetch,
      `${API_BASE}/api/labs/jobs/${enc(safeId)}/cancel`,
      { method: 'POST' },
      opts,
      DEFAULT_LAB_REQUEST_TIMEOUT_MS,
      (resp) => assertOk(resp),
    );
  },
  async fileBlob(id: string, path: string, opts?: LabRequestOptions): Promise<Blob> {
    const safeId = assertNonEmptyId(id, 'job ID');
    const encodedPath = encodeArtifactPath(path);
    return fetchWithSignal(
      fetch,
      `${API_BASE}/api/labs/jobs/${enc(safeId)}/files/${encodedPath}`,
      undefined,
      opts,
      0,
      async (resp) => {
        if (!resp.ok) {
          const status = typeof resp.status === 'number' && Number.isFinite(resp.status) ? resp.status : 0;
          throw new Error(await readApiErrorMessage(resp, { fallback: status > 0 ? `HTTP ${status}` : 'HTTP error' }));
        }
        return resp.blob();
      },
    );
  },
  async blob(id: string, what: 'log' | 'export', opts?: LabRequestOptions): Promise<Blob> {
    const safeId = assertNonEmptyId(id, 'job ID');
    return fetchWithSignal(
      fetch,
      `${API_BASE}/api/labs/jobs/${enc(safeId)}/${what}`,
      undefined,
      opts,
      0,
      async (resp) => {
        if (!resp.ok) {
          const status = typeof resp.status === 'number' && Number.isFinite(resp.status) ? resp.status : 0;
          throw new Error(await readApiErrorMessage(resp, { fallback: status > 0 ? `HTTP ${status}` : 'HTTP error' }));
        }
        return resp.blob();
      },
    );
  },
  async sessions(
    toolkit: string,
    opts?: LabRequestOptions,
  ): Promise<{ id: string; title: string | null; updated_ms: number }[]> {
    const safeToolkit = assertNonEmptyId(toolkit, 'toolkit ID');
    const r = await fetchWithSignal(
      fetch,
      `${API_BASE}/api/labs/sessions?toolkit=${enc(safeToolkit)}`,
      undefined,
      opts,
      DEFAULT_LAB_REQUEST_TIMEOUT_MS,
      (resp) =>
        json<{ sessions?: { id: string; title: string | null; updated_ms: number }[] }>(resp),
    );
    return Array.isArray(r.sessions) ? r.sessions : [];
  },
  async getSession(sid: string, opts?: LabRequestOptions): Promise<LabSession | null> {
    const safeSid = assertNonEmptyId(sid, 'session ID');
    return fetchWithSignal(
      fetch,
      `${API_BASE}/api/labs/sessions/${enc(safeSid)}`,
      undefined,
      opts,
      DEFAULT_LAB_REQUEST_TIMEOUT_MS,
      async (resp) => {
        if (!resp.ok) {
          await resp.body?.cancel?.().catch(() => undefined);
          return null;
        }
        if (resp.status === 204) return null;
        return readJsonPayload<LabSession>(resp);
      },
    );
  },
  async saveSession(sid: string, s: LabSession, opts?: LabRequestOptions): Promise<void> {
    const safeSid = assertNonEmptyId(sid, 'session ID');
    return fetchWithSignal(
      fetch,
      `${API_BASE}/api/labs/sessions/${enc(safeSid)}`,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(s),
      },
      opts,
      DEFAULT_LAB_REQUEST_TIMEOUT_MS,
      (resp) => assertOk(resp),
    );
  },
};
