import {
  API_BASE,
  fetchEnvsStatusJson,
  notifyEnvMutationCompleted,
} from '../api/coreClient';
import { readNdjson } from './backendInstall';

/** Client for the app-managed toolkit environments (`/api/envs*`, `crates/cgs-server/src/envs.rs`). */

export type EnvState = 'absent' | 'installing' | 'ready' | 'update-available' | 'broken';
export type EnvAction = 'install' | 'update' | 'repair' | 'remove';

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
  return Boolean(s.uv || s.uv_bootstrap);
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
}

const doFetch = (opts: Opts): typeof fetch => opts.fetchImpl ?? ((input, init) => fetch(input, init));

async function errorOf(resp: Response): Promise<string> {
  try {
    const body = (await resp.json()) as { error?: string };
    if (body.error) return body.error;
  } catch {
    // not JSON
  }
  return `HTTP ${resp.status}`;
}

export async function fetchEnvs(sizes: boolean, opts: Opts = {}): Promise<EnvsStatus> {
  return fetchEnvsStatusJson<EnvsStatus>({
    sizes,
    apiBase: opts.apiBase,
    fetchImpl: opts.fetchImpl,
    signal: opts.signal,
    refresh: opts.refresh,
    ttlMs: opts.ttlMs,
  });
}

/** Start an op. Install, update and repair return an op id; remove returns the bytes freed. */
export async function startEnvAction(
  group: string,
  action: EnvAction,
  opts: Opts = {},
): Promise<{ opId?: string; freedBytes?: number; error?: string }> {
  const resp = await doFetch(opts)(
    `${opts.apiBase ?? API_BASE}/api/envs/${encodeURIComponent(group)}/${action}`,
    { method: 'POST', signal: opts.signal },
  );
  if (!resp.ok) return { error: await errorOf(resp) };
  notifyEnvMutationCompleted();
  const body = (await resp.json()) as { op_id?: string; freed_bytes?: number };
  return { opId: body.op_id, freedBytes: body.freed_bytes };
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
  const resp = await doFetch(opts)(
    `${opts.apiBase ?? API_BASE}/api/envs/ops/${encodeURIComponent(opId)}/events`,
    { signal: opts.signal },
  );
  if (!resp.ok || !resp.body) return { ok: false, cancelled: false, error: await errorOf(resp) };
  const progress: EnvOpProgress = { phase: null, step: 0, of: 0, line: null };
  let result: EnvOpResult = { ok: false, cancelled: false, error: 'Event stream ended early' };
  await readNdjson(resp.body, (f) => {
    if (f.t === 'phase') {
      progress.phase = typeof f.phase === 'string' ? f.phase : null;
      progress.step = typeof f.step === 'number' ? f.step : 0;
      progress.of = typeof f.of === 'number' ? f.of : 0;
      onProgress({ ...progress });
    } else if (f.t === 'log' && typeof f.line === 'string') {
      progress.line = f.line;
      onProgress({ ...progress });
    } else if (f.t === 'done') {
      result = {
        ok: f.ok === true,
        cancelled: f.cancelled === true,
        error: typeof f.error === 'string' ? f.error : null,
      };
    }
  });
  notifyEnvMutationCompleted();
  return result;
}

export async function cancelEnvOp(opId: string, opts: Opts = {}): Promise<string | null> {
  const resp = await doFetch(opts)(
    `${opts.apiBase ?? API_BASE}/api/envs/ops/${encodeURIComponent(opId)}/cancel`,
    { method: 'POST', signal: opts.signal },
  );
  if (resp.ok) {
    notifyEnvMutationCompleted();
    return null;
  }
  return errorOf(resp);
}

export async function clearEnvCache(opts: Opts = {}): Promise<string | null> {
  const resp = await doFetch(opts)(`${opts.apiBase ?? API_BASE}/api/envs/cache`, {
    method: 'DELETE',
    signal: opts.signal,
  });
  if (resp.ok) {
    notifyEnvMutationCompleted();
    return null;
  }
  return errorOf(resp);
}

/** The one button a group offers in its state (remove and cancel are separate). */
export function primaryEnvAction(g: Pick<EnvGroup, 'state'>): Exclude<EnvAction, 'remove'> | null {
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
  if (n == null || !Number.isFinite(n)) return '';
  if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} KB`;
  if (n < 1024 ** 3) return `${Math.round(n / 1024 ** 2)} MB`;
  return `${(n / 1024 ** 3).toFixed(1)} GB`;
}

/** Why the group's last install failed: this session's error first, else the one the server saved. */
export function envFailure(
  g: Pick<EnvGroup, 'last_error'>,
  session?: { error: string; log: string[] },
): { error: string; log: string[] } | undefined {
  return session ?? (g.last_error ? { error: g.last_error.error, log: [] } : undefined);
}
