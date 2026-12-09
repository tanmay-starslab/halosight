/**
 * Phase B6: Live Backend Provenance Resolver & Shared Cache.
 *
 * Resolves whether each Dual-Engine Astronomy Toolkit is running on its
 * `Native Upstream` Python/CLI package or `Built-in Preview` Rust/WASM solver
 * by combining live `/api/backends/status` probe data with per-toolkit user
 * overrides from `settingsStore.get().backendModeByToolkit`.
 */

import { API_BASE, onStatusCacheInvalidated } from '../api/coreClient';
import type {
  BackendPackageStatusItem,
  BackendsStatusPayload,
} from '../components/SettingsModal';
import {
  settingsStore,
  type BackendExecutionMode,
} from '../state/settings';
import { BUILTIN_TOOLKIT_IDS, TOOLKIT_ID_ALIASES } from './toolkitIds';

const BUILTIN_TOOLKIT_SET = new Set<string>(BUILTIN_TOOLKIT_IDS);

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
let cacheGeneration = 0;
let lastProbeReachable: boolean | null = null;
let inflightFetch: Promise<BackendsStatusPayload | null> | null = null;
const listeners = new Set<BackendsStatusListener>();

// Automatically expire cached backend status when an env mutation or explicit
// status cache invalidation occurs.
onStatusCacheInvalidated((keyOrPrefix) => {
  if (!keyOrPrefix || keyOrPrefix.includes('/api/backends/status')) {
    cacheGeneration += 1;
    cachedAtMs = 0;
    inflightFetch = null;
  }
});

/**
 * Returns whether the most recent `/api/backends/status` probe reached the
 * backend (`true`), failed/timed out (`false`), or has not yet run (`null`).
 */
export function isBackendsStatusReachable(): boolean | null {
  return lastProbeReachable;
}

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
    const pkgCanonical = normalizeBackendToolkitKey(pkgId);
    if (pkgId === rawKey || pkgCanonical === canonicalKey) {
      return true;
    }
    if (pkgToolkit === rawKey) {
      return true;
    }
    if (normalizeBackendToolkitKey(pkgToolkit) === canonicalKey) {
      return !BUILTIN_TOOLKIT_SET.has(pkgCanonical) || pkgCanonical === canonicalKey;
    }
    return false;
  });
}

function isValidMode(v: unknown): v is BackendExecutionMode {
  return v === 'auto' || v === 'upstream' || v === 'preview';
}

function cloneBackendsStatusPayload(
  payload: BackendsStatusPayload | null,
): BackendsStatusPayload | null {
  if (!payload) return null;
  return {
    ...payload,
    modes: payload.modes && typeof payload.modes === 'object' ? { ...payload.modes } : {},
    packages: Array.isArray(payload.packages)
      ? payload.packages.map((pkg) => ({ ...pkg }))
      : [],
  };
}

function resolveModeForPackage(
  pkg: BackendPackageStatusItem,
  rawKey: string,
  canonicalKey: string,
  otherPkgIds: ReadonlySet<string>,
  payload: BackendsStatusPayload | null,
  localModes: Record<string, BackendExecutionMode>,
): BackendExecutionMode {
  const pkgId = pkg.id.trim().toLowerCase();
  const pkgTk = pkg.toolkit_id.trim().toLowerCase();

  // Check package-specific override first, then toolkit-level keys that do not
  // belong to a sibling package in the same multi-package toolkit.
  const orderedKeys: string[] = [];
  const pushUnique = (k: string) => {
    if (k && !orderedKeys.includes(k)) orderedKeys.push(k);
  };
  pushUnique(pkgId);
  for (const k of [pkgTk, rawKey, canonicalKey]) {
    if (k && (k === pkgId || k === rawKey || !otherPkgIds.has(k))) {
      pushUnique(k);
    }
  }

  for (const key of orderedKeys) {
    const local = localModes[key];
    if (isValidMode(local)) return local;
  }

  if (payload?.modes && typeof payload.modes === 'object') {
    for (const key of orderedKeys) {
      const serverMode = payload.modes[key];
      if (isValidMode(serverMode)) return serverMode;
    }
  }

  if (isValidMode(pkg.mode)) {
    return pkg.mode;
  }

  return 'auto';
}

function resolveFallbackMode(
  rawKey: string,
  canonicalKey: string,
  payload: BackendsStatusPayload | null,
  localModes: Record<string, BackendExecutionMode>,
): BackendExecutionMode {
  const keys = rawKey && rawKey !== canonicalKey ? [rawKey, canonicalKey] : [canonicalKey || rawKey];
  for (const key of keys) {
    if (!key) continue;
    const local = localModes[key];
    if (isValidMode(local)) return local;
  }
  if (payload?.modes && typeof payload.modes === 'object') {
    for (const key of keys) {
      if (!key) continue;
      const serverMode = payload.modes[key];
      if (isValidMode(serverMode)) return serverMode;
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
  const rawKey = toolkitId.trim().toLowerCase();
  const canonicalKey = normalizeBackendToolkitKey(rawKey);
  const matchedPkgs = payload ? matchPackagesForToolkit(toolkitId, payload.packages) : [];
  const probed = payload !== null;
  const packageIds = matchedPkgs.map((p) => p.id);

  const pkgStates = matchedPkgs.map((pkg) => {
    const otherPkgIds = new Set(
      matchedPkgs.filter((p) => p !== pkg).map((p) => p.id.trim().toLowerCase()),
    );
    const mode = resolveModeForPackage(pkg, rawKey, canonicalKey, otherPkgIds, payload, localModes);
    return {
      pkg,
      mode,
      isNative: pkg.installed && mode !== 'preview' && pkg.upstream_exec !== false,
    };
  });

  const installedStates = pkgStates.filter((s) => s.pkg.installed);
  const nativeStates = pkgStates.filter((s) => s.isNative);
  const installed = installedStates.length > 0;

  const pickVersion = (states: typeof pkgStates): string | null => {
    for (const s of states) {
      const v = s.pkg.version && s.pkg.version !== 'installed' ? s.pkg.version.trim() : '';
      if (v.length > 0) return v;
    }
    return null;
  };

  if (nativeStates.length > 0) {
    const mode: BackendExecutionMode = nativeStates.some((s) => s.mode === 'upstream')
      ? 'upstream'
      : 'auto';
    const version = pickVersion(nativeStates);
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

  if (installed) {
    // At least one matched package is installed, yet none are native (forced to preview or non-executable).
    const version = pickVersion(installedStates);
    const mode: BackendExecutionMode = installedStates.every((s) => s.mode === 'preview')
      ? 'preview'
      : installedStates.some((s) => s.mode === 'upstream')
        ? 'upstream'
        : 'auto';
    return {
      toolkitId,
      kind: 'preview',
      label: 'Built-in Preview',
      mode,
      installed: true,
      probed,
      version,
      packageIds,
      tooltip: installedStates.some((s) => s.mode !== 'preview' && s.pkg.upstream_exec === false)
        ? 'Upstream package installed, but this toolkit still runs the built-in engine. Click to open Settings > Scientific Backends.'
        : 'Built-in Preview forced in Settings (upstream package is installed). Click to open Settings > Scientific Backends.',
    };
  }

  const mode: BackendExecutionMode =
    pkgStates.length > 0
      ? pkgStates.every((s) => s.mode === 'preview')
        ? 'preview'
        : pkgStates.some((s) => s.mode === 'upstream')
          ? 'upstream'
          : 'auto'
      : resolveFallbackMode(rawKey, canonicalKey, payload, localModes);

  if (mode === 'preview') {
    return {
      toolkitId,
      kind: 'preview',
      label: 'Built-in Preview',
      mode: 'preview',
      installed: false,
      probed,
      version: null,
      packageIds,
      tooltip: 'Built-in Preview mode active. Click to open Settings > Scientific Backends.',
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
  cachedPayload = cloneBackendsStatusPayload(payload);
  cachedAtMs = cachedPayload ? Date.now() : 0;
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
  /** Alias for `force`: bypass client TTL cache and request fresh server probe. */
  refresh?: boolean;
  fetcher?: typeof fetch;
  apiBase?: string;
}

/**
 * Fetch `/api/backends/status` with in-flight deduplication and short TTL cache.
 */
export async function fetchBackendsStatus(
  opts: FetchBackendsStatusOptions = {},
): Promise<BackendsStatusPayload | null> {
  const force = Boolean(opts.force || opts.refresh);
  const now = Date.now();
  if (!force && cachedPayload && now - cachedAtMs < CACHE_TTL_MS) {
    return cachedPayload;
  }
  if (!force && inflightFetch) {
    return inflightFetch;
  }

  const fetcher = opts.fetcher ?? (typeof fetch === 'function' ? fetch : undefined);
  if (!fetcher) return cachedPayload;

  const base = opts.apiBase ?? API_BASE;
  const url = force ? `${base}/api/backends/status?refresh=1` : `${base}/api/backends/status`;
  const startGen = cacheGeneration;

  const markUnreachable = (): BackendsStatusPayload | null => {
    const changed = lastProbeReachable !== false;
    lastProbeReachable = false;
    if (changed) emitStatusChange();
    return cachedPayload;
  };

  let req: Promise<BackendsStatusPayload | null> | null = null;
  req = (async (): Promise<BackendsStatusPayload | null> => {
    try {
      const resp = await fetcher(url);
      if (!resp.ok) return markUnreachable();
      const data = (await resp.json()) as BackendsStatusPayload;
      if (!data || !Array.isArray(data.packages)) return markUnreachable();
      cachedPayload = cloneBackendsStatusPayload(data);
      cachedAtMs = cacheGeneration === startGen ? Date.now() : 0;
      lastProbeReachable = true;
      emitStatusChange();
      return cachedPayload;
    } catch {
      return markUnreachable();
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
  lastProbeReachable = null;
  inflightFetch = null;
  listeners.clear();
}
