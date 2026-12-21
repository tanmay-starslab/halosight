/**
 * Live Background Activity Store for HaloSight.
 *
 * Aggregates background server telemetry (L0-L4 volume LOD cache hit/miss rates,
 * RAM/CPU usage, compute timings), SALSA archive downloads, Agentic tasks &
 * automations, and recent API timings.
 *
 * Strictly polls ONLY while the Background Activity Drawer is open so there is
 * zero idle network or timer overhead when closed.
 */

export interface TelemetryActivity {
  connected: boolean;
  engineMode: string;
  uptimeSec: number;
  cpuCores: number;
  rssMb: number;
  ramUsedMb: number;
  ramTotalMb: number;
  cacheFiles: number;
  cacheMb: number;
  kdtreeBuildMs: number | null;
  lastRaycastMs: number | null;
  lastVoigtMs: number | null;
  lastVoxelizeMs: number | null;
  totalRaycasts: number;
  totalVoxelizations: number;
  localVizHits: number;
  localVizMisses: number;
  localVizEvictions: number;
  localVizEntries: number;
  localVizBytes: number;
  objectCacheHits: number;
  objectCacheMisses: number;
  objectCacheEvictions: number;
  objectCacheEntries: number;
  objectCacheBytes: number;
  diskCacheHits: number;
  diskCacheMisses: number;
  staleServes: number;
  circuitOpenSkips: number;
  lodHitRatePct: number | null;
  objectHitRatePct: number | null;
  diskHitRatePct: number | null;
}

export type ArchiveJobStatus = 'pending' | 'downloading' | 'completed' | 'failed' | 'cancelled';

export interface ArchiveDownloadActivity {
  jobId: string;
  filename: string;
  sim: string;
  snapshot: number | null;
  zTag: string | null;
  status: ArchiveJobStatus;
  bytesDownloaded: number;
  totalBytes: number | null;
  progressPct: number | null;
  cacheHit: boolean;
  error: string | null;
  updatedAtMs: number;
}

export type AgentTaskStatus = 'queued' | 'pending' | 'running' | 'completed' | 'failed' | 'cancelled';

export interface AgentTaskActivity {
  id: string;
  title: string;
  status: AgentTaskStatus;
  progress: number;
  skillId: string | null;
  automationId: string | null;
  summary: string;
  updatedAtMs: number;
}

export interface ApiTimingEntry {
  id: number;
  endpoint: string;
  status: number | null;
  durationMs: number;
  ok: boolean;
  timestampMs: number;
}

export const BACKGROUND_ACTIVITY_DRAWER_ID = 'cgs-bg-activity-drawer';

export interface ActivitySnapshot {
  isOpen: boolean;
  isPolling: boolean;
  online: boolean;
  lastUpdatedMs: number | null;
  activeArchiveCount: number;
  activeTaskCount: number;
  totalActiveCount: number;
  failedArchiveCount: number;
  failedTaskCount: number;
  totalFailedCount: number;
  telemetry: TelemetryActivity;
  archiveDownloads: readonly ArchiveDownloadActivity[];
  agentTasks: readonly AgentTaskActivity[];
  apiTimings: readonly ApiTimingEntry[];
}

export type ActivityListener = (snapshot: ActivitySnapshot) => void;

export interface ActivityStoreOptions {
  apiBase?: string;
  pollIntervalMs?: number;
  maxApiTimings?: number;
  maxArchiveDownloads?: number;
  maxAgentTasks?: number;
  fetchImpl?: typeof fetch;
  nowImpl?: () => number;
  setIntervalImpl?: (fn: () => void, ms: number) => ReturnType<typeof setInterval>;
  clearIntervalImpl?: (handle: ReturnType<typeof setInterval>) => void;
}

export interface ActivityStore {
  get(): ActivitySnapshot;
  subscribe(listener: ActivityListener): () => void;
  setApiBase(apiBase: string): void;
  open(): void;
  close(): void;
  toggle(): boolean;
  pollNow(): Promise<void>;
  recordApiTiming(entry: Omit<ApiTimingEntry, 'id'>): void;
  clearApiTimings(): void;
  dispose(): void;
}

const DEFAULT_POLL_INTERVAL_MS = 2500;
const DEFAULT_MAX_API_TIMINGS = 24;
const DEFAULT_MAX_ARCHIVE_DOWNLOADS = 100;
const DEFAULT_MAX_AGENT_TASKS = 100;

function clampOptionInt(value: unknown, fallback: number, min: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.trunc(value));
}

function finiteNum(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function nullableFiniteNum(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export function computeHitRatePct(hits: number, misses: number): number | null {
  const h = Math.max(0, finiteNum(hits, 0));
  const m = Math.max(0, finiteNum(misses, 0));
  const total = h + m;
  if (total <= 0) return null;
  return Math.round((h / total) * 1000) / 10;
}

export function formatBytes(bytes: number): string {
  const safe = Math.max(0, finiteNum(bytes, 0));
  if (safe < 1024) return `${Math.round(safe)} B`;
  const kb = safe / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(1)} MB`;
  return `${(mb / 1024).toFixed(2)} GB`;
}

export function formatDurationMs(ms: number | null | undefined): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return '--';
  if (ms < 1) return '<1 ms';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(2)} s`;
}

export function formatTimestamp(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '--:--:--';
  const d = new Date(ms);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

export function defaultTelemetryActivity(): TelemetryActivity {
  return {
    connected: false,
    engineMode: 'standby',
    uptimeSec: 0,
    cpuCores: 0,
    rssMb: 0,
    ramUsedMb: 0,
    ramTotalMb: 0,
    cacheFiles: 0,
    cacheMb: 0,
    kdtreeBuildMs: null,
    lastRaycastMs: null,
    lastVoigtMs: null,
    lastVoxelizeMs: null,
    totalRaycasts: 0,
    totalVoxelizations: 0,
    localVizHits: 0,
    localVizMisses: 0,
    localVizEvictions: 0,
    localVizEntries: 0,
    localVizBytes: 0,
    objectCacheHits: 0,
    objectCacheMisses: 0,
    objectCacheEvictions: 0,
    objectCacheEntries: 0,
    objectCacheBytes: 0,
    diskCacheHits: 0,
    diskCacheMisses: 0,
    staleServes: 0,
    circuitOpenSkips: 0,
    lodHitRatePct: null,
    objectHitRatePct: null,
    diskHitRatePct: null,
  };
}

function normalizeArchiveStatus(raw: unknown): ArchiveJobStatus {
  const s = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (s === 'canceled') return 'cancelled';
  if (
    s === 'downloading' ||
    s === 'completed' ||
    s === 'failed' ||
    s === 'cancelled' ||
    s === 'pending'
  ) {
    return s;
  }
  return 'pending';
}

function normalizeTaskStatus(raw: unknown): AgentTaskStatus {
  const s = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (s === 'canceled') return 'cancelled';
  if (
    s === 'queued' ||
    s === 'pending' ||
    s === 'running' ||
    s === 'completed' ||
    s === 'failed' ||
    s === 'cancelled'
  ) {
    return s;
  }
  return 'queued';
}

function parseTelemetryPayload(raw: Record<string, unknown>): TelemetryActivity {
  const localVizHits = finiteNum(raw.local_viz_hits);
  const localVizMisses = finiteNum(raw.local_viz_misses);
  const objectCacheHits = finiteNum(raw.object_cache_hits);
  const objectCacheMisses = finiteNum(raw.object_cache_misses);
  const diskCacheHits = finiteNum(raw.disk_cache_hits);
  const diskCacheMisses = finiteNum(raw.disk_cache_misses);

  return {
    connected: true,
    engineMode: typeof raw.engine_mode === 'string' && raw.engine_mode.trim() ? raw.engine_mode.trim() : 'active',
    uptimeSec: finiteNum(raw.uptime_sec),
    cpuCores: finiteNum(raw.cpu_cores),
    rssMb: finiteNum(raw.rss_mb),
    ramUsedMb: finiteNum(raw.ram_used_mb),
    ramTotalMb: finiteNum(raw.ram_total_mb),
    cacheFiles: finiteNum(raw.cache_files),
    cacheMb: finiteNum(raw.cache_mb),
    kdtreeBuildMs: nullableFiniteNum(raw.kdtree_build_ms),
    lastRaycastMs: nullableFiniteNum(raw.last_raycast_ms),
    lastVoigtMs: nullableFiniteNum(raw.last_voigt_ms),
    lastVoxelizeMs: nullableFiniteNum(raw.last_voxelize_ms),
    totalRaycasts: finiteNum(raw.total_raycasts),
    totalVoxelizations: finiteNum(raw.total_voxelizations),
    localVizHits,
    localVizMisses,
    localVizEvictions: finiteNum(raw.local_viz_evictions),
    localVizEntries: finiteNum(raw.local_viz_entries),
    localVizBytes: finiteNum(raw.local_viz_bytes),
    objectCacheHits,
    objectCacheMisses,
    objectCacheEvictions: finiteNum(raw.object_cache_evictions),
    objectCacheEntries: finiteNum(raw.object_cache_entries),
    objectCacheBytes: finiteNum(raw.object_cache_bytes),
    diskCacheHits,
    diskCacheMisses,
    staleServes: finiteNum(raw.stale_serves),
    circuitOpenSkips: finiteNum(raw.circuit_open_skips),
    lodHitRatePct: computeHitRatePct(localVizHits, localVizMisses),
    objectHitRatePct: computeHitRatePct(objectCacheHits, objectCacheMisses),
    diskHitRatePct: computeHitRatePct(diskCacheHits, diskCacheMisses),
  };
}

function isActiveArchiveStatus(status: ArchiveJobStatus): boolean {
  return status === 'pending' || status === 'downloading';
}

function isActiveTaskStatus(status: AgentTaskStatus): boolean {
  return status === 'running' || status === 'queued' || status === 'pending';
}

function shouldReplaceEntry<T extends { updatedAtMs: number; status: S }, S>(
  prev: T | undefined,
  next: T,
  isActive: (status: S) => boolean,
): boolean {
  if (!prev) return true;
  if (next.updatedAtMs !== prev.updatedAtMs) {
    return next.updatedAtMs > prev.updatedAtMs;
  }
  // At identical timestamps, never let a stale active update revert a terminal entry.
  return isActive(prev.status) || !isActive(next.status);
}

function partitionActiveAndTerminal<T extends { status: S }, S>(
  entries: Iterable<T>,
  isActive: (status: S) => boolean,
): { active: T[]; terminal: T[] } {
  const active: T[] = [];
  const terminal: T[] = [];
  for (const entry of entries) {
    if (isActive(entry.status)) {
      active.push(entry);
    } else {
      terminal.push(entry);
    }
  }
  return { active, terminal };
}

function parseArchiveDownloadsPayload(
  raw: unknown,
  maxEntries = DEFAULT_MAX_ARCHIVE_DOWNLOADS,
): ArchiveDownloadActivity[] {
  const list = Array.isArray(raw)
    ? raw
    : raw && typeof raw === 'object' && Array.isArray((raw as { jobs?: unknown }).jobs)
      ? (raw as { jobs: unknown[] }).jobs
      : [];

  const byId = new Map<string, ArchiveDownloadActivity>();
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const jobId = typeof rec.job_id === 'string' ? rec.job_id.trim() : '';
    if (!jobId) continue;
    const status = normalizeArchiveStatus(rec.status);
    const bytesDownloaded = Math.max(0, finiteNum(rec.bytes_downloaded));
    const rawTotalBytes = nullableFiniteNum(rec.total_bytes);
    const totalBytes = rawTotalBytes !== null && rawTotalBytes >= 0 ? rawTotalBytes : null;
    let progressPct: number | null = null;
    if (status === 'completed') {
      progressPct = 100;
    } else if (totalBytes !== null && totalBytes > 0) {
      progressPct = Math.max(0, Math.min(100, Math.round((bytesDownloaded / totalBytes) * 100)));
    }
    const updatedUnixS = finiteNum(rec.updated_unix_s);
    const snapshot =
      rec.snapshot !== null && rec.snapshot !== undefined ? nullableFiniteNum(rec.snapshot) : null;
    const zTag = typeof rec.z_tag === 'string' && rec.z_tag.trim() ? rec.z_tag.trim() : null;
    const next: ArchiveDownloadActivity = {
      jobId,
      filename: typeof rec.filename === 'string' && rec.filename.trim() ? rec.filename : jobId,
      sim: typeof rec.sim === 'string' && rec.sim.trim() ? rec.sim : 'TNG',
      snapshot,
      zTag,
      status,
      bytesDownloaded,
      totalBytes,
      progressPct,
      cacheHit: Boolean(rec.cache_hit),
      error: typeof rec.error === 'string' && rec.error.trim() ? rec.error.trim() : null,
      updatedAtMs: updatedUnixS > 0 ? updatedUnixS * 1000 : 0,
    };
    const prev = byId.get(jobId);
    if (shouldReplaceEntry(prev, next, isActiveArchiveStatus)) {
      byId.set(jobId, next);
    }
  }
  const { active, terminal } = partitionActiveAndTerminal(byId.values(), isActiveArchiveStatus);
  const maxTerminal = Math.max(0, maxEntries - active.length);
  // Preserve server order when no terminal entries are evicted; otherwise rank
  // newest-first before capping so recent terminal history/failures are kept.
  if (terminal.length > maxTerminal) {
    terminal.sort((a, b) => b.updatedAtMs - a.updatedAtMs);
    return [...active, ...terminal.slice(0, maxTerminal)];
  }
  return [...active, ...terminal];
}

function parseAgentTasksPayload(
  raw: unknown,
  maxEntries = DEFAULT_MAX_AGENT_TASKS,
): AgentTaskActivity[] {
  const list = Array.isArray(raw)
    ? raw
    : raw && typeof raw === 'object' && Array.isArray((raw as { tasks?: unknown }).tasks)
      ? (raw as { tasks: unknown[] }).tasks
      : [];

  const byId = new Map<string, AgentTaskActivity>();
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const id = typeof rec.id === 'string' ? rec.id.trim() : '';
    if (!id) continue;
    const status = normalizeTaskStatus(rec.status);
    const rawProgress = finiteNum(rec.progress, status === 'completed' ? 100 : 0);
    const next: AgentTaskActivity = {
      id,
      title: typeof rec.title === 'string' && rec.title.trim() ? rec.title.trim() : id,
      status,
      progress: Math.max(0, Math.min(100, Math.round(rawProgress))),
      skillId: typeof rec.skill_id === 'string' && rec.skill_id.trim() ? rec.skill_id.trim() : null,
      automationId:
        typeof rec.automation_id === 'string' && rec.automation_id.trim()
          ? rec.automation_id.trim()
          : null,
      summary: typeof rec.summary === 'string' ? rec.summary.trim() : '',
      updatedAtMs: Math.max(0, finiteNum(rec.updated_at_ms)),
    };
    const prev = byId.get(id);
    if (shouldReplaceEntry(prev, next, isActiveTaskStatus)) {
      byId.set(id, next);
    }
  }
  const { active, terminal } = partitionActiveAndTerminal(byId.values(), isActiveTaskStatus);
  active.sort((a, b) => b.updatedAtMs - a.updatedAtMs);
  terminal.sort((a, b) => b.updatedAtMs - a.updatedAtMs);
  const maxTerminal = Math.max(0, maxEntries - active.length);
  return [...active, ...terminal.slice(0, maxTerminal)];
}

export function createActivityStore(options: ActivityStoreOptions = {}): ActivityStore {
  let apiBase = (typeof options.apiBase === 'string' ? options.apiBase : '').replace(/\/+$/, '');
  const pollIntervalMs = clampOptionInt(options.pollIntervalMs, DEFAULT_POLL_INTERVAL_MS, 250);
  const maxApiTimings = clampOptionInt(options.maxApiTimings, DEFAULT_MAX_API_TIMINGS, 4);
  const maxArchiveDownloads = clampOptionInt(
    options.maxArchiveDownloads,
    DEFAULT_MAX_ARCHIVE_DOWNLOADS,
    1,
  );
  const maxAgentTasks = clampOptionInt(options.maxAgentTasks, DEFAULT_MAX_AGENT_TASKS, 1);
  const fetchImpl = options.fetchImpl ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
  const nowImpl = options.nowImpl ?? (() => Date.now());
  const setIntervalImpl =
    options.setIntervalImpl ?? ((fn: () => void, ms: number) => globalThis.setInterval(fn, ms));
  const clearIntervalImpl =
    options.clearIntervalImpl ??
    ((handle: ReturnType<typeof setInterval>) => globalThis.clearInterval(handle));

  let state: ActivitySnapshot = {
    isOpen: false,
    isPolling: false,
    online: false,
    lastUpdatedMs: null,
    activeArchiveCount: 0,
    activeTaskCount: 0,
    totalActiveCount: 0,
    failedArchiveCount: 0,
    failedTaskCount: 0,
    totalFailedCount: 0,
    telemetry: defaultTelemetryActivity(),
    archiveDownloads: [],
    agentTasks: [],
    apiTimings: [],
  };

  let timingSeq = 1;
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let inFlightAbort: AbortController | null = null;
  let pollInFlight = false;
  let disposed = false;
  const listeners = new Set<ActivityListener>();

  const emit = () => {
    for (const listener of Array.from(listeners)) {
      if (disposed || !listeners.has(listener)) continue;
      try {
        listener(state);
      } catch {
        // Isolate subscriber failures so other status surfaces stay in sync.
      }
    }
  };

  const appendTiming = (entry: Omit<ApiTimingEntry, 'id'>): readonly ApiTimingEntry[] => {
    const next: ApiTimingEntry = {
      endpoint: typeof entry.endpoint === 'string' ? entry.endpoint : '',
      status: nullableFiniteNum(entry.status),
      durationMs: Math.max(0, finiteNum(entry.durationMs, 0)),
      ok: Boolean(entry.ok),
      timestampMs: finiteNum(entry.timestampMs, nowImpl()),
      id: timingSeq++,
    };
    const combined = [next, ...state.apiTimings];
    return combined.slice(0, maxApiTimings);
  };

  const stopPollingLoop = () => {
    if (pollTimer !== null) {
      clearIntervalImpl(pollTimer);
      pollTimer = null;
    }
    if (inFlightAbort) {
      inFlightAbort.abort();
      inFlightAbort = null;
    }
    pollInFlight = false;
  };

  const timedJsonFetch = async (
    endpoint: string,
    signal: AbortSignal,
  ): Promise<{ ok: boolean; status: number | null; data: unknown; timing: Omit<ApiTimingEntry, 'id'> }> => {
    const started = nowImpl();
    try {
      const res = await fetchImpl(`${apiBase}${endpoint}`, { signal });
      const durationMs = Math.max(0, nowImpl() - started);
      let data: unknown = null;
      if (res.ok) {
        try {
          data = await res.json();
        } catch {
          data = null;
        }
      }
      return {
        ok: res.ok,
        status: res.status,
        data,
        timing: {
          endpoint,
          status: res.status,
          durationMs,
          ok: res.ok,
          timestampMs: nowImpl(),
        },
      };
    } catch {
      const durationMs = Math.max(0, nowImpl() - started);
      return {
        ok: false,
        status: null,
        data: null,
        timing: {
          endpoint,
          status: null,
          durationMs,
          ok: false,
          timestampMs: nowImpl(),
        },
      };
    }
  };

  const pollNow = async (): Promise<void> => {
    if (disposed || pollInFlight) return;
    pollInFlight = true;
    const controller = new AbortController();
    inFlightAbort = controller;

    state = { ...state, isPolling: true };
    emit();

    if (disposed || controller.signal.aborted || inFlightAbort !== controller) {
      return;
    }

    try {
      const [telRes, archRes, tasksRes] = await Promise.all([
        timedJsonFetch('/api/telemetry', controller.signal),
        timedJsonFetch('/api/tng/spectra/archive/status', controller.signal),
        timedJsonFetch('/api/ai/tasks', controller.signal),
      ]);

      if (disposed || controller.signal.aborted || inFlightAbort !== controller) {
        return;
      }

      const nextTelemetry =
        telRes.ok &&
        telRes.data &&
        typeof telRes.data === 'object' &&
        !Array.isArray(telRes.data)
          ? parseTelemetryPayload(telRes.data as Record<string, unknown>)
          : { ...state.telemetry, connected: false };

      const nextArchives = archRes.ok
        ? parseArchiveDownloadsPayload(archRes.data, maxArchiveDownloads)
        : state.archiveDownloads;

      const nextTasks = tasksRes.ok
        ? parseAgentTasksPayload(tasksRes.data, maxAgentTasks)
        : state.agentTasks;

      const anyOk = telRes.ok || archRes.ok || tasksRes.ok;

      const activeArchiveCount =
        anyOk && archRes.ok
          ? nextArchives.filter((j) => isActiveArchiveStatus(j.status)).length
          : 0;
      const activeTaskCount =
        anyOk && tasksRes.ok
          ? nextTasks.filter((t) => isActiveTaskStatus(t.status)).length
          : 0;
      const failedArchiveCount =
        anyOk && archRes.ok
          ? nextArchives.filter((j) => j.status === 'failed').length
          : 0;
      const failedTaskCount =
        anyOk && tasksRes.ok
          ? nextTasks.filter((t) => t.status === 'failed').length
          : 0;

      let nextTimings = state.apiTimings;
      for (const r of [telRes, archRes, tasksRes]) {
        nextTimings = [
          { ...r.timing, id: timingSeq++ },
          ...nextTimings,
        ].slice(0, maxApiTimings);
      }

      state = {
        ...state,
        isPolling: false,
        online: anyOk,
        lastUpdatedMs: nowImpl(),
        activeArchiveCount,
        activeTaskCount,
        totalActiveCount: activeArchiveCount + activeTaskCount,
        failedArchiveCount,
        failedTaskCount,
        totalFailedCount: failedArchiveCount + failedTaskCount,
        telemetry: nextTelemetry,
        archiveDownloads: nextArchives,
        agentTasks: nextTasks,
        apiTimings: nextTimings,
      };
      emit();
    } finally {
      if (inFlightAbort === controller) {
        inFlightAbort = null;
        pollInFlight = false;
        if (state.isPolling) {
          state = { ...state, isPolling: false };
          emit();
        }
      }
    }
  };

  const startPollingLoop = () => {
    stopPollingLoop();
    void pollNow();
    if (disposed || !state.isOpen || pollTimer !== null) return;
    pollTimer = setIntervalImpl(() => {
      if (disposed || !state.isOpen) {
        stopPollingLoop();
        return;
      }
      void pollNow();
    }, pollIntervalMs);
  };

  return {
    get(): ActivitySnapshot {
      return state;
    },

    subscribe(listener: ActivityListener): () => void {
      if (disposed || typeof listener !== 'function') return () => {};
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    setApiBase(nextBase: string): void {
      apiBase = (typeof nextBase === 'string' ? nextBase : '').replace(/\/+$/, '');
    },

    open(): void {
      if (disposed || state.isOpen) return;
      state = { ...state, isOpen: true };
      emit();
      if (disposed || !state.isOpen) return;
      startPollingLoop();
    },

    close(): void {
      if (disposed || !state.isOpen) return;
      stopPollingLoop();
      state = { ...state, isOpen: false, isPolling: false };
      emit();
    },

    toggle(): boolean {
      if (disposed) return false;
      if (state.isOpen) {
        this.close();
        return false;
      }
      this.open();
      return true;
    },

    pollNow,

    recordApiTiming(entry: Omit<ApiTimingEntry, 'id'>): void {
      if (disposed) return;
      state = {
        ...state,
        apiTimings: appendTiming(entry),
      };
      emit();
    },

    clearApiTimings(): void {
      if (disposed || state.apiTimings.length === 0) return;
      state = { ...state, apiTimings: [] };
      emit();
    },

    dispose(): void {
      if (disposed) return;
      disposed = true;
      stopPollingLoop();
      state = { ...state, isOpen: false, isPolling: false };
      listeners.clear();
    },
  };
}

export const activityStore = createActivityStore();
