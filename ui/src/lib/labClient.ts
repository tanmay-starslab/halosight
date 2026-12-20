/**
 * Client for the shared lab framework (`/api/labs/*`): manifests, uploads, jobs, sessions.
 * Pure helpers (defaults, `when` conditions, option checks, engine badge text) are exported
 * so the form logic is tested without a DOM.
 */
import { API_BASE, onStatusCacheInvalidated } from '../api/client';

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
  return Object.fromEntries(m.options.map((o) => [o.id, o.default]));
}

/** `"<option> == <literal>"`; anything else (or no condition) shows the field. */
export function isOptionVisible(o: LabOptionSpec, values: Record<string, LabValue>, advanced: boolean): boolean {
  if (o.advanced && !advanced) return false;
  const m = /^\s*([a-z0-9_]+)\s*==\s*(.+?)\s*$/.exec(o.when ?? '');
  if (!m) return true;
  const raw = m[2].replace(/^["']|["']$/g, '');
  return String(values[m[1]]) === raw;
}

/** Mirror of the server check, so the form flags a bad value before Run. */
export function checkOption(o: LabOptionSpec, v: unknown): string | null {
  const inBounds = (x: number) =>
    (o.min == null || x >= o.min) && (o.max == null || x <= o.max)
      ? null
      : `between ${o.min ?? '-inf'} and ${o.max ?? 'inf'}`;
  switch (o.type) {
    case 'float':
      return typeof v === 'number' && Number.isFinite(v) ? inBounds(v) : 'a number';
    case 'int':
      return typeof v === 'number' && Number.isInteger(v) ? inBounds(v) : 'a whole number';
    case 'bool':
      return typeof v === 'boolean' ? null : 'true or false';
    case 'enum':
      return typeof v === 'string' && (o.choices ?? []).includes(v) ? null : 'one of the listed choices';
    case 'string':
      return typeof v === 'string' && v.length <= 1024 ? null : 'a short text';
    default:
      return 'a supported value';
  }
}

/** Badge text that names what actually ran; never claims upstream without an engine record. */
export function engineBadgeText(steps: LabEngineStep[], status: LabEngineStatus | null, pkg: string): string {
  if (steps.length > 0) {
    const names = [...new Set(steps.map((s) => `${s.package} ${s.version}`))];
    return names.length === 1 ? names[0] : 'Mixed';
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
    typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
  return `s-${rnd.toLowerCase()}`.replace(/[^a-z0-9_-]/g, '').slice(0, 48);
}

async function json<T>(resp: Response): Promise<T> {
  const body = (await resp.json().catch(() => ({}))) as T & { error?: string };
  if (!resp.ok) throw new Error(body.error || `HTTP ${resp.status}`);
  return body;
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
    wheel_platforms: Array.isArray(c.wheel_platforms) ? [...c.wheel_platforms] : [],
    no_wheel_platforms: Array.isArray(c.no_wheel_platforms) ? [...c.no_wheel_platforms] : [],
  };
}

function cloneLabsPayload(payload: LabsListPayload | null): LabsListPayload | null {
  if (!payload) return null;
  return {
    ...payload,
    labs: Array.isArray(payload.labs)
      ? payload.labs.map((lab) => ({
          ...lab,
          engine: {
            ...lab.engine,
            ...(lab.engine.preflight ? { preflight: clonePreflightCaveat(lab.engine.preflight) } : {}),
          },
        }))
      : [],
    ...(Array.isArray(payload.preflight_caveats)
      ? { preflight_caveats: payload.preflight_caveats.map(clonePreflightCaveat) }
      : {}),
  };
}

function emitLabsListChange(): void {
  for (const fn of labsListeners) {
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
} = {}): Promise<LabsListPayload | null> {
  const force = Boolean(opts.force);
  const now = Date.now();
  if (!force && cachedLabsPayload && now - cachedLabsAtMs < LABS_CACHE_TTL_MS) {
    return cachedLabsPayload;
  }
  if (!force && inflightLabsFetch) {
    return inflightLabsFetch;
  }
  const fetcher = opts.fetcher ?? (typeof fetch === 'function' ? fetch : undefined);
  if (!fetcher) return cachedLabsPayload;

  const base = opts.apiBase ?? API_BASE;
  const startGen = labsCacheGeneration;
  let req: Promise<LabsListPayload | null> | null = null;
  req = (async (): Promise<LabsListPayload | null> => {
    try {
      const resp = await fetcher(`${base}/api/labs`);
      if (labsCacheGeneration !== startGen) return cachedLabsPayload;
      if (!resp.ok) return cachedLabsPayload;
      const data = (await resp.json()) as LabsListPayload;
      if (labsCacheGeneration !== startGen) return cachedLabsPayload;
      if (!data || !Array.isArray(data.labs)) return cachedLabsPayload;
      cachedLabsPayload = cloneLabsPayload(data);
      cachedLabsAtMs = Date.now();
      emitLabsListChange();
      return cachedLabsPayload;
    } catch {
      return cachedLabsPayload;
    } finally {
      if (inflightLabsFetch === req) {
        inflightLabsFetch = null;
      }
    }
  })();

  inflightLabsFetch = req;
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
  async listLabs(): Promise<LabsListPayload | null> {
    return fetchLabsList();
  },
  async getLab(id: string): Promise<{ manifest: LabManifest; engine: LabEngineStatus }> {
    return json(await fetch(`${API_BASE}/api/labs/${enc(id)}`));
  },
  async upload(sid: string, toolkit: string, slot: string, file: File): Promise<LabInputRef & { ok: boolean }> {
    const url = `${API_BASE}/api/labs/sessions/${enc(sid)}/inputs/${enc(slot)}?toolkit=${enc(toolkit)}&name=${enc(file.name)}`;
    return json(await fetch(url, { method: 'POST', body: file, headers: { 'Content-Type': 'application/octet-stream' } }));
  },
  async run(body: {
    toolkit: string;
    action: string;
    session_id: string;
    inputs: Record<string, string>;
    options: Record<string, LabValue>;
  }): Promise<{ job_id: string }> {
    return json(
      await fetch(`${API_BASE}/api/labs/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...body, target: 'local' }),
      }),
    );
  },
  async job(id: string): Promise<LabJobView> {
    return json(await fetch(`${API_BASE}/api/labs/jobs/${enc(id)}`));
  },
  async cancel(id: string): Promise<void> {
    await json(await fetch(`${API_BASE}/api/labs/jobs/${enc(id)}/cancel`, { method: 'POST' }));
  },
  async fileBlob(id: string, path: string): Promise<Blob> {
    const resp = await fetch(`${API_BASE}/api/labs/jobs/${enc(id)}/files/${path.split('/').map(enc).join('/')}`);
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    return resp.blob();
  },
  async blob(id: string, what: 'log' | 'export'): Promise<Blob> {
    const resp = await fetch(`${API_BASE}/api/labs/jobs/${enc(id)}/${what}`);
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    return resp.blob();
  },
  async sessions(toolkit: string): Promise<{ id: string; title: string | null; updated_ms: number }[]> {
    const r = await json<{ sessions: { id: string; title: string | null; updated_ms: number }[] }>(
      await fetch(`${API_BASE}/api/labs/sessions?toolkit=${enc(toolkit)}`),
    );
    return r.sessions;
  },
  async getSession(sid: string): Promise<LabSession | null> {
    const resp = await fetch(`${API_BASE}/api/labs/sessions/${enc(sid)}`);
    return resp.ok ? ((await resp.json()) as LabSession) : null;
  },
  async saveSession(sid: string, s: LabSession): Promise<void> {
    await json(
      await fetch(`${API_BASE}/api/labs/sessions/${enc(sid)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(s),
      }),
    );
  },
};
