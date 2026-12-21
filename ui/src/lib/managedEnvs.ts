import {
  fetchEnvsStatusJson,
  notifyEnvMutationCompleted,
  readJsonPayload,
} from '../api/coreClient';
import {
  createScopedAbort,
  hasControlChars,
  normalizeApiBase,
  raceWithAbort,
  readInstallError,
  readNdjson,
  redactInstallLogLine,
  rethrowScopedAbort,
  sanitizeInstallError,
} from './backendInstall';

/** Client for the app-managed toolkit environments (`/api/envs*`, `crates/cgs-server/src/envs.rs`). */

export type EnvState = 'absent' | 'installing' | 'ready' | 'update-available' | 'broken';
export type EnvAction = 'install' | 'update' | 'repair' | 'remove';

const VALID_ENV_ACTIONS = new Set<string>(['install', 'update', 'repair', 'remove']);
const VALID_ENV_STATES = new Set<string>(['absent', 'installing', 'ready', 'update-available', 'broken']);

function isSafePathSegment(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.trim() === value &&
    value !== '.' &&
    value !== '..' &&
    !value.includes('/') &&
    !value.includes('\\') &&
    !hasControlChars(value)
  );
}

export interface EnvPackage {
  name: string;
  version: string | null;
  installed_version: string | null;
  git: boolean;
}

export interface EnvGroup {
  id: string;
  description: string;
  state: EnvState;
  bundled_lock: string;
  installed_lock: string | null;
  size_bytes: number | null;
  download_estimate_bytes: number;
  locked_packages: number;
  packages: EnvPackage[];
  changes: { name: string; from: string | null; to: string | null }[];
  selftest: { ok?: boolean; python?: string; imports?: Record<string, string> } | null;
  op: { id: string; kind: string } | null;
  /** Reason the last install, update or repair failed; cleared by the next success. */
  last_error?: { error: string; op: string; at_ms: number } | null;
}

export interface EnvsStatus {
  root: string | null;
  uv: string | null;
  /** Pinned uv version the next install fetches (sha256-checked) when `uv` is null. */
  uv_bootstrap?: string | null;
  python: string;
  free_bytes: number | null;
  python_bytes?: number;
  cache_bytes?: number;
  groups: EnvGroup[];
}

/** Installs can run: a uv is on the server, or the pinned uv will be fetched on the first install. */
export function envsUvAvailable(s: Pick<EnvsStatus, 'uv' | 'uv_bootstrap'>): boolean {
  if (!s || typeof s !== 'object') return false;
  const hasStr = (v: unknown): boolean => typeof v === 'string' && v.trim().length > 0;
  return hasStr(s.uv) || hasStr(s.uv_bootstrap);
}

export interface EnvOpProgress {
  phase: string | null;
  step: number;
  of: number;
  line: string | null;
}

export interface EnvOpResult {
  ok: boolean;
  cancelled: boolean;
  error: string | null;
}

interface Opts {
  apiBase?: string;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  /** When true, bypass both client and server TTL caches (`?refresh=true`). */
  refresh?: boolean;
  /** Optional client cache TTL override in milliseconds. */
  ttlMs?: number;
  /** Optional timeout in milliseconds; cleaned up on completion or abort. */
  timeoutMs?: number;
}

const doFetch = (opts: Opts): typeof fetch => opts.fetchImpl ?? ((input, init) => fetch(input, init));

function normalizeEnvGroup(raw: unknown): EnvGroup | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  const id = typeof rec.id === 'string' ? rec.id : '';
  const state =
    typeof rec.state === 'string' && VALID_ENV_STATES.has(rec.state)
      ? (rec.state as EnvState)
      : 'broken';
  const packages = Array.isArray(rec.packages)
    ? rec.packages.filter((p): p is EnvPackage => Boolean(p && typeof p === 'object' && !Array.isArray(p)))
    : [];
  const changes = Array.isArray(rec.changes)
    ? rec.changes.filter(
        (c): c is { name: string; from: string | null; to: string | null } =>
          Boolean(c && typeof c === 'object' && !Array.isArray(c)),
      )
    : [];
  const opRec = rec.op && typeof rec.op === 'object' && !Array.isArray(rec.op)
    ? (rec.op as Record<string, unknown>)
    : null;
  const op =
    opRec && isSafePathSegment(opRec.id) && typeof opRec.kind === 'string'
      ? { id: opRec.id, kind: opRec.kind }
      : null;
  let lastError: EnvGroup['last_error'] = rec.last_error === undefined ? undefined : null;
  if (rec.last_error && typeof rec.last_error === 'object' && !Array.isArray(rec.last_error)) {
    const le = rec.last_error as Record<string, unknown>;
    const cleanErr = typeof le.error === 'string' ? sanitizeInstallError(le.error) : '';
    if (cleanErr) {
      lastError = {
        error: cleanErr,
        op: typeof le.op === 'string' ? le.op : '',
        at_ms: typeof le.at_ms === 'number' && Number.isFinite(le.at_ms) ? le.at_ms : 0,
      };
    }
  }
  return {
    ...(rec as unknown as EnvGroup),
    id,
    state,
    packages,
    changes,
    op,
    last_error: lastError,
  };
}

function normalizeEnvsStatus(data: unknown): EnvsStatus {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error('Malformed environments status response');
  }
  const rec = data as Record<string, unknown>;
  if (rec.groups !== undefined && !Array.isArray(rec.groups)) {
    throw new Error('Malformed environments status response');
  }
  const groups = Array.isArray(rec.groups)
    ? rec.groups.map(normalizeEnvGroup).filter((g): g is EnvGroup => g !== null)
    : [];
  return { ...(rec as unknown as EnvsStatus), groups };
}

export async function fetchEnvs(sizes: boolean, opts: Opts = {}): Promise<EnvsStatus> {
  const safeOpts = opts ?? {};
  const scoped = createScopedAbort(safeOpts.signal, safeOpts.timeoutMs);
  try {
    const data = await fetchEnvsStatusJson<unknown>({
      sizes: Boolean(sizes),
      apiBase: safeOpts.apiBase !== undefined ? normalizeApiBase(safeOpts.apiBase) : undefined,
      fetchImpl: safeOpts.fetchImpl,
      signal: scoped.signal,
      refresh: safeOpts.refresh,
      ttlMs: safeOpts.ttlMs,
    });
    return normalizeEnvsStatus(data);
  } catch (err) {
    rethrowScopedAbort(err, scoped, 'Fetching environments timed out');
  } finally {
    scoped.cleanup();
  }
}

/** Start an op. Install, update and repair return an op id; remove returns the bytes freed. */
export async function startEnvAction(
  group: string,
  action: EnvAction,
  opts: Opts = {},
): Promise<{ opId?: string; freedBytes?: number; error?: string }> {
  if (!isSafePathSegment(group)) return { error: 'Invalid environment group' };
  if (!VALID_ENV_ACTIONS.has(action)) return { error: 'Invalid environment action' };
  const safeOpts = opts ?? {};
  const scoped = createScopedAbort(safeOpts.signal, safeOpts.timeoutMs);
  try {
    const resp = await doFetch(safeOpts)(
      `${normalizeApiBase(safeOpts.apiBase)}/api/envs/${encodeURIComponent(group)}/${action}`,
      { method: 'POST', signal: scoped.signal },
    );
    if (!resp.ok) return { error: await readInstallError(resp, scoped.signal) };
    let body: unknown;
    try {
      body = await raceWithAbort(readJsonPayload<unknown>(resp, 'Environment action'), scoped.signal);
    } catch (err) {
      if (scoped.signal?.aborted) {
        throw err;
      }
      const msg = err instanceof Error ? sanitizeInstallError(err.message) : '';
      return { error: msg || 'Malformed server response' };
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return { error: 'Malformed server response' };
    }
    const rec = body as Record<string, unknown>;
    const opId = isSafePathSegment(rec.op_id) ? rec.op_id : undefined;
    const freedBytes =
      typeof rec.freed_bytes === 'number' && Number.isFinite(rec.freed_bytes) && rec.freed_bytes >= 0
        ? rec.freed_bytes
        : undefined;
    if (action !== 'remove' && !opId) {
      return { error: 'Invalid operation id from server' };
    }
    notifyEnvMutationCompleted();
    return { opId, freedBytes };
  } catch (err) {
    rethrowScopedAbort(err, scoped, 'Environment action timed out');
  } finally {
    scoped.cleanup();
  }
}

/**
 * Follow an op's event stream from its start (it is replayed from the server's log, so this also
 * reattaches after a reload). Calls `onProgress` on each phase or log line.
 */
export async function followEnvOp(
  opId: string,
  onProgress: (p: EnvOpProgress) => void,
  opts: Opts = {},
): Promise<EnvOpResult> {
  if (!isSafePathSegment(opId)) {
    return { ok: false, cancelled: false, error: 'Invalid operation id' };
  }
  const emitProgress = typeof onProgress === 'function' ? onProgress : () => {};
  const safeOpts = opts ?? {};
  const scoped = createScopedAbort(safeOpts.signal, safeOpts.timeoutMs);
  try {
    const resp = await doFetch(safeOpts)(
      `${normalizeApiBase(safeOpts.apiBase)}/api/envs/ops/${encodeURIComponent(opId)}/events`,
      { signal: scoped.signal },
    );
    if (!resp.ok) return { ok: false, cancelled: false, error: await readInstallError(resp, scoped.signal) };
    if (!resp.body) return { ok: false, cancelled: false, error: 'Empty event stream' };
    const contentType = (resp.headers?.get?.('content-type') ?? '').toLowerCase();
    if (contentType.includes('text/html')) {
      if (typeof resp.body.cancel === 'function') {
        void resp.body.cancel().catch(() => {});
      }
      return { ok: false, cancelled: false, error: 'Expected NDJSON event stream but received HTML' };
    }
    const progress: EnvOpProgress = { phase: null, step: 0, of: 0, line: null };
    let result: EnvOpResult = { ok: false, cancelled: false, error: 'Event stream ended early' };
    let done = false;
    try {
      await readNdjson(
        resp.body,
        (f) => {
          if (done) return;
          if (f.t === 'phase') {
            progress.phase =
              typeof f.phase === 'string' && f.phase.trim().length > 0
                ? redactInstallLogLine(f.phase)
                : null;
            const rawOf =
              typeof f.of === 'number' && Number.isFinite(f.of) && f.of >= 0
                ? Math.floor(f.of)
                : 0;
            const rawStep =
              typeof f.step === 'number' && Number.isFinite(f.step) && f.step >= 0
                ? Math.floor(f.step)
                : 0;
            progress.of = rawOf;
            progress.step = rawOf > 0 ? Math.min(rawStep, rawOf) : rawStep;
            emitProgress({ ...progress });
          } else if (f.t === 'log' && typeof f.line === 'string') {
            progress.line = redactInstallLogLine(f.line);
            emitProgress({ ...progress });
          } else if (f.t === 'done') {
            done = true;
            const cancelled = f.cancelled === true;
            const rawErr = typeof f.error === 'string' ? sanitizeInstallError(f.error) : '';
            const error = rawErr || null;
            const ok = f.ok === true && !cancelled && error === null;
            result = { ok, cancelled, error };
          }
        },
        { signal: scoped.signal },
      );
    } finally {
      notifyEnvMutationCompleted();
    }
    return result;
  } catch (err) {
    rethrowScopedAbort(err, scoped, 'Environment operation timed out');
  } finally {
    scoped.cleanup();
  }
}

export async function cancelEnvOp(opId: string, opts: Opts = {}): Promise<string | null> {
  if (!isSafePathSegment(opId)) return 'Invalid operation id';
  const safeOpts = opts ?? {};
  const scoped = createScopedAbort(safeOpts.signal, safeOpts.timeoutMs);
  try {
    const resp = await doFetch(safeOpts)(
      `${normalizeApiBase(safeOpts.apiBase)}/api/envs/ops/${encodeURIComponent(opId)}/cancel`,
      { method: 'POST', signal: scoped.signal },
    );
    if (resp.ok) {
      notifyEnvMutationCompleted();
      return null;
    }
    return await readInstallError(resp, scoped.signal);
  } catch (err) {
    rethrowScopedAbort(err, scoped, 'Cancelling environment operation timed out');
  } finally {
    scoped.cleanup();
  }
}

export async function clearEnvCache(opts: Opts = {}): Promise<string | null> {
  const safeOpts = opts ?? {};
  const scoped = createScopedAbort(safeOpts.signal, safeOpts.timeoutMs);
  try {
    const resp = await doFetch(safeOpts)(`${normalizeApiBase(safeOpts.apiBase)}/api/envs/cache`, {
      method: 'DELETE',
      signal: scoped.signal,
    });
    if (resp.ok) {
      notifyEnvMutationCompleted();
      return null;
    }
    return await readInstallError(resp, scoped.signal);
  } catch (err) {
    rethrowScopedAbort(err, scoped, 'Clearing environment cache timed out');
  } finally {
    scoped.cleanup();
  }
}

/** The one button a group offers in its state (remove and cancel are separate). */
export function primaryEnvAction(g: Pick<EnvGroup, 'state'>): Exclude<EnvAction, 'remove'> | null {
  if (!g || typeof g !== 'object') return null;
  switch (g.state) {
    case 'absent':
      return 'install';
    case 'update-available':
      return 'update';
    case 'broken':
      return 'repair';
    default:
      return null;
  }
}

export function formatBytes(n: number | null | undefined): string {
  if (n == null || typeof n !== 'number' || !Number.isFinite(n) || n < 0) return '';
  if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} KB`;
  if (n < 1024 ** 3) return `${Math.round(n / 1024 ** 2)} MB`;
  return `${(n / 1024 ** 3).toFixed(1)} GB`;
}

/** Why the group's last install failed: this session's error first, else the one the server saved. */
export function envFailure(
  g: Pick<EnvGroup, 'last_error'>,
  session?: { error: string; log: string[] },
): { error: string; log: string[] } | undefined {
  if (session && typeof session === 'object' && typeof session.error === 'string') {
    const err = sanitizeInstallError(session.error);
    if (err) {
      const log = Array.isArray(session.log)
        ? session.log.filter((l): l is string => typeof l === 'string').map(redactInstallLogLine)
        : [];
      return { error: err, log };
    }
  }
  const saved = g && typeof g === 'object' ? g.last_error : undefined;
  if (saved && typeof saved === 'object' && typeof saved.error === 'string') {
    const err = sanitizeInstallError(saved.error);
    if (err) return { error: err, log: [] };
  }
  return undefined;
}
