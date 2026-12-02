/**
 * Phase B6: Live Backend Provenance Resolver & Shared Cache.
 *
 * Resolves whether each Dual-Engine Astronomy Toolkit is running on its
 * `Native Upstream` Python/CLI package or `Built-in Preview` Rust/WASM solver
 * by combining live `/api/backends/status` probe data with per-toolkit user
 * overrides from `settingsStore.get().backendModeByToolkit`.
 */

import { API_BASE } from '../api/client';
import type {
  BackendPackageStatusItem,
  BackendsStatusPayload,
} from '../components/SettingsModal';
import {
  settingsStore,
  type BackendExecutionMode,
} from '../state/settings';
import { TOOLKIT_ID_ALIASES } from './toolkitIds';

export type BackendProvenanceKind = 'native' | 'preview';

export interface BackendProvenanceSummary {
  readonly toolkitId: string;
  readonly kind: BackendProvenanceKind;
  readonly label: 'Native Upstream' | 'Built-in Preview';
  readonly mode: BackendExecutionMode;
  readonly installed: boolean;
  readonly probed: boolean;
  readonly version: string | null;
  readonly packageIds: readonly string[];
  readonly tooltip: string;
}

const CACHE_TTL_MS = 30_000;

type BackendsStatusListener = (payload: BackendsStatusPayload | null) => void;

let cachedPayload: BackendsStatusPayload | null = null;
let cachedAtMs = 0;
let inflightFetch: Promise<BackendsStatusPayload | null> | null = null;
const listeners = new Set<BackendsStatusListener>();

function emitStatusChange(): void {
  for (const fn of listeners) {
    try {
      fn(cachedPayload);
    } catch {
      // Never allow one listener to break other subscribers
    }
  }
}

/**
 * Normalize a toolkit or backend package slug to its canonical registry ID.
 */
export function normalizeBackendToolkitKey(rawId: string): string {
  const key = rawId.trim().toLowerCase();
  if (!key) return '';
  return TOOLKIT_ID_ALIASES[key] ?? key;
}

/**
 * Find all `/api/backends/status` package entries belonging to a given toolkit.
 */
export function matchPackagesForToolkit(
  toolkitId: string,
  packages: readonly BackendPackageStatusItem[],
): BackendPackageStatusItem[] {
  const rawKey = toolkitId.trim().toLowerCase();
  const canonicalKey = normalizeBackendToolkitKey(rawKey);
  if (!canonicalKey) return [];

  return packages.filter((pkg) => {
    const pkgId = pkg.id.trim().toLowerCase();
    const pkgToolkit = pkg.toolkit_id.trim().toLowerCase();
    return (
      pkgId === rawKey ||
      pkgToolkit === rawKey ||
      normalizeBackendToolkitKey(pkgId) === canonicalKey ||
      normalizeBackendToolkitKey(pkgToolkit) === canonicalKey
    );
  });
}

function resolveModeForToolkit(
  toolkitId: string,
  matchedPkgs: readonly BackendPackageStatusItem[],
  payload: BackendsStatusPayload | null,
  localModes: Record<string, BackendExecutionMode>,
): BackendExecutionMode {
  const candidateKeys = new Set<string>();
  const rawKey = toolkitId.trim().toLowerCase();
  const canonicalKey = normalizeBackendToolkitKey(rawKey);
  if (rawKey) candidateKeys.add(rawKey);
  if (canonicalKey) candidateKeys.add(canonicalKey);
  for (const pkg of matchedPkgs) {
    const pkgTk = pkg.toolkit_id.trim().toLowerCase();
    const pkgId = pkg.id.trim().toLowerCase();
    if (pkgTk) candidateKeys.add(pkgTk);
    if (pkgId) candidateKeys.add(pkgId);
  }

  for (const key of candidateKeys) {
    const local = localModes[key];
    if (local === 'auto' || local === 'upstream' || local === 'preview') {
      return local;
    }
  }

  if (payload?.modes && typeof payload.modes === 'object') {
    for (const key of candidateKeys) {
      const serverMode = payload.modes[key];
      if (serverMode === 'auto' || serverMode === 'upstream' || serverMode === 'preview') {
        return serverMode;
      }
    }
  }

  for (const pkg of matchedPkgs) {
    if (pkg.mode === 'auto' || pkg.mode === 'upstream' || pkg.mode === 'preview') {
      return pkg.mode;
    }
  }

  return 'auto';
}

/**
 * Pure provenance resolver for a toolkit card or floating workbench window.
 */
export function resolveToolkitBackendProvenance(
  toolkitId: string,
  payload: BackendsStatusPayload | null,
  localModes: Record<string, BackendExecutionMode> = settingsStore.get().backendModeByToolkit,
): BackendProvenanceSummary {
  const matchedPkgs = payload ? matchPackagesForToolkit(toolkitId, payload.packages) : [];
  const mode = resolveModeForToolkit(toolkitId, matchedPkgs, payload, localModes);
  const installedPkgs = matchedPkgs.filter((p) => p.installed);
  const installed = installedPkgs.length > 0;
  const probed = payload !== null;

  const versions = installedPkgs
    .map((p) => (p.version && p.version !== 'installed' ? p.version.trim() : ''))
    .filter((v) => v.length > 0);
  const version = versions.length > 0 ? versions[0] : null;
  const packageIds = matchedPkgs.map((p) => p.id);

  if (mode === 'preview') {
    const detail = installed
      ? 'Built-in Preview forced in Settings (upstream package is installed). Click to open Settings > Scientific Backends.'
      : 'Built-in Preview mode active. Click to open Settings > Scientific Backends.';
    return {
      toolkitId,
      kind: 'preview',
      label: 'Built-in Preview',
      mode,
      installed,
      probed,
      version,
      packageIds,
      tooltip: detail,
    };
  }

  if (installed) {
    const verLabel = version ? ` (v${version})` : '';
    const modeNote = mode === 'upstream' ? 'Real Upstream mode' : 'Auto mode';
    return {
      toolkitId,
      kind: 'native',
      label: 'Native Upstream',
      mode,
      installed: true,
      probed,
      version,
      packageIds,
      tooltip: `Native Upstream detected${verLabel} in ${modeNote}. Click to configure in Settings > Scientific Backends.`,
    };
  }

  const tooltip = !probed
    ? 'Built-in Preview active while probing local Python environment. Click to open Settings > Scientific Backends.'
    : mode === 'upstream'
      ? 'Real Upstream requested, but package is not installed yet (falling back to Built-in Preview). Click to install in Settings > Scientific Backends.'
      : 'Built-in Preview active (upstream package not installed). Click to install or configure in Settings > Scientific Backends.';

  return {
    toolkitId,
    kind: 'preview',
    label: 'Built-in Preview',
    mode,
    installed: false,
    probed,
    version: null,
    packageIds,
    tooltip,
  };
}

export function getCachedBackendsStatus(): BackendsStatusPayload | null {
  return cachedPayload;
}

export function setCachedBackendsStatus(payload: BackendsStatusPayload | null): void {
  cachedPayload = payload;
  cachedAtMs = payload ? Date.now() : 0;
  emitStatusChange();
}

export function subscribeBackendsStatus(listener: BackendsStatusListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export interface FetchBackendsStatusOptions {
  force?: boolean;
  fetcher?: typeof fetch;
  apiBase?: string;
}

/**
 * Fetch `/api/backends/status` with in-flight deduplication and short TTL cache.
 */
export async function fetchBackendsStatus(
  opts: FetchBackendsStatusOptions = {},
): Promise<BackendsStatusPayload | null> {
  const now = Date.now();
  if (!opts.force && cachedPayload && now - cachedAtMs < CACHE_TTL_MS) {
    return cachedPayload;
  }
  if (!opts.force && inflightFetch) {
    return inflightFetch;
  }

  const fetcher = opts.fetcher ?? (typeof fetch === 'function' ? fetch : undefined);
  if (!fetcher) return cachedPayload;

  const base = opts.apiBase ?? API_BASE;
  const url = opts.force ? `${base}/api/backends/status?refresh=1` : `${base}/api/backends/status`;

  let req: Promise<BackendsStatusPayload | null> | null = null;
  req = (async (): Promise<BackendsStatusPayload | null> => {
    try {
      const resp = await fetcher(url);
      if (!resp.ok) return cachedPayload;
      const data = (await resp.json()) as BackendsStatusPayload;
      if (!data || !Array.isArray(data.packages)) return cachedPayload;
      cachedPayload = data;
      cachedAtMs = Date.now();
      emitStatusChange();
      return data;
    } catch {
      return cachedPayload;
    } finally {
      if (inflightFetch === req) {
        inflightFetch = null;
      }
    }
  })();

  inflightFetch = req;
  return req;
}

/**
 * Test helper to clear cached status and listeners cleanly between unit tests.
 */
export function resetBackendsStatusCacheForTests(): void {
  cachedPayload = null;
  cachedAtMs = 0;
  inflightFetch = null;
  listeners.clear();
}
