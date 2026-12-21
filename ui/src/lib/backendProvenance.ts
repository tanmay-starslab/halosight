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
const PROTOTYPE_KEYS = new Set<string>(['__proto__', 'constructor', 'prototype']);

function isRecord(v: unknown): v is Record<string, unknown> {
  return Boolean(v && typeof v === 'object' && !Array.isArray(v));
}

function sanitizeVersion(raw: string): string {
  // Strip ASCII control characters and angle brackets so a malformed backend
  // version string can never inject newlines or markup into text/tooltips.
  let out = '';
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    const ch = raw[i];
    out += code < 0x20 || code === 0x7f || ch === '<' || ch === '>' ? ' ' : ch;
  }
  return out.replace(/\s+/g, ' ').trim();
}

function isValidPackageItem(v: unknown): v is BackendPackageStatusItem {
  return (
    isRecord(v) &&
    Object.hasOwn(v, 'id') &&
    typeof v.id === 'string' &&
    v.id.trim().length > 0
  );
}

function isUpstreamExecutable(pkg: BackendPackageStatusItem): boolean {
  if (!Object.hasOwn(pkg, 'upstream_exec')) {
    return true;
  }
  return (
    pkg.upstream_exec === undefined ||
    pkg.upstream_exec === null ||
    pkg.upstream_exec === true
  );
}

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
  if (typeof rawId !== 'string') return '';
  const key = rawId.trim().toLowerCase();
  if (!key) return '';
  if (Object.hasOwn(TOOLKIT_ID_ALIASES, key) && !PROTOTYPE_KEYS.has(key)) {
    const mapped = TOOLKIT_ID_ALIASES[key];
    return typeof mapped === 'string' ? mapped : key;
  }
  return key;
}

/**
 * Find all `/api/backends/status` package entries belonging to a given toolkit.
 */
export function matchPackagesForToolkit(
  toolkitId: string,
  packages: readonly BackendPackageStatusItem[],
): BackendPackageStatusItem[] {
  if (typeof toolkitId !== 'string' || !Array.isArray(packages)) return [];
  const rawKey = toolkitId.trim().toLowerCase();
  const canonicalKey = normalizeBackendToolkitKey(rawKey);
  if (!canonicalKey) return [];

  return packages.filter((pkg) => {
    if (!isValidPackageItem(pkg)) return false;
    const pkgId = pkg.id.trim().toLowerCase();
    const pkgToolkit =
      Object.hasOwn(pkg, 'toolkit_id') && typeof pkg.toolkit_id === 'string'
        ? pkg.toolkit_id.trim().toLowerCase()
        : '';
    const pkgCanonical = normalizeBackendToolkitKey(pkgId);
    if (pkgId === rawKey || pkgCanonical === canonicalKey) {
      return true;
    }
    if (pkgToolkit && pkgToolkit === rawKey) {
      return true;
    }
    if (pkgToolkit && normalizeBackendToolkitKey(pkgToolkit) === canonicalKey) {
      return !BUILTIN_TOOLKIT_SET.has(pkgCanonical) || pkgCanonical === canonicalKey;
    }
    return false;
  });
}

function isValidMode(v: unknown): v is BackendExecutionMode {
  return v === 'auto' || v === 'upstream' || v === 'preview';
}

function readOwnMode(map: unknown, key: string): BackendExecutionMode | undefined {
  if (!key || PROTOTYPE_KEYS.has(key) || !isRecord(map) || !Object.hasOwn(map, key)) {
    return undefined;
  }
  const value = map[key];
  return isValidMode(value) ? value : undefined;
}

function cloneBackendsStatusPayload(
  payload: BackendsStatusPayload | null,
): BackendsStatusPayload | null {
  if (!isRecord(payload)) return null;
  const modes: Record<string, BackendExecutionMode> = {};
  if (Object.hasOwn(payload, 'modes') && isRecord(payload.modes)) {
    for (const [key, value] of Object.entries(payload.modes)) {
      if (!PROTOTYPE_KEYS.has(key) && isValidMode(value)) {
        modes[key] = value;
      }
    }
  }
  const packages: BackendPackageStatusItem[] =
    Object.hasOwn(payload, 'packages') && Array.isArray(payload.packages)
      ? payload.packages.filter(isValidPackageItem).map((pkg) => ({ ...pkg }))
      : [];
  return {
    ...(payload as unknown as BackendsStatusPayload),
    modes,
    packages,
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
  const pkgId = Object.hasOwn(pkg, 'id') && typeof pkg.id === 'string' ? pkg.id.trim().toLowerCase() : '';
  const pkgTk =
    Object.hasOwn(pkg, 'toolkit_id') && typeof pkg.toolkit_id === 'string'
      ? pkg.toolkit_id.trim().toLowerCase()
      : '';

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
    const local = readOwnMode(localModes, key);
    if (local) return local;
  }

  for (const key of orderedKeys) {
    const serverMode = readOwnMode(payload?.modes, key);
    if (serverMode) return serverMode;
  }

  if (Object.hasOwn(pkg, 'mode') && isValidMode(pkg.mode)) {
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
    const local = readOwnMode(localModes, key);
    if (local) return local;
  }
  for (const key of keys) {
    const serverMode = readOwnMode(payload?.modes, key);
    if (serverMode) return serverMode;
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
  const safeToolkitId = typeof toolkitId === 'string' ? toolkitId : '';
  const rawKey = safeToolkitId.trim().toLowerCase();
  const canonicalKey = normalizeBackendToolkitKey(rawKey);
  const validPayload =
    isRecord(payload) && Object.hasOwn(payload, 'packages') && Array.isArray(payload.packages)
      ? (payload as unknown as BackendsStatusPayload)
      : null;
  const matchedPkgs = validPayload ? matchPackagesForToolkit(safeToolkitId, validPayload.packages) : [];
  const packageIds = matchedPkgs.map((p) => p.id);

  const pkgStates = matchedPkgs.map((pkg) => {
    const otherPkgIds = new Set(
      matchedPkgs
        .filter((p) => p !== pkg)
        .map((p) => p.id.trim().toLowerCase())
        .filter(Boolean),
    );
    const mode = resolveModeForPackage(pkg, rawKey, canonicalKey, otherPkgIds, validPayload, localModes);
    const isInstalled = Object.hasOwn(pkg, 'installed') && pkg.installed === true;
    return {
      pkg,
      mode,
      isInstalled,
      isNative: isInstalled && mode !== 'preview' && isUpstreamExecutable(pkg),
    };
  });

  const installedStates = pkgStates.filter((s) => s.isInstalled);
  const nativeStates = pkgStates.filter((s) => s.isNative);
  const installed = installedStates.length > 0;
  const probeFailed =
    validPayload !== null &&
    Object.hasOwn(validPayload, 'ok') &&
    validPayload.ok === false &&
    !installed;
  const probed = validPayload !== null && !probeFailed;

  const pickVersion = (states: typeof pkgStates): string | null => {
    for (const s of states) {
      const clean =
        Object.hasOwn(s.pkg, 'version') && typeof s.pkg.version === 'string'
          ? sanitizeVersion(s.pkg.version)
          : '';
      const v = clean && clean.toLowerCase() !== 'installed' ? clean : '';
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
      toolkitId: safeToolkitId,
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
      toolkitId: safeToolkitId,
      kind: 'preview',
      label: 'Built-in Preview',
      mode,
      installed: true,
      probed,
      version,
      packageIds,
      tooltip: installedStates.some((s) => s.mode !== 'preview' && !isUpstreamExecutable(s.pkg))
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
      : resolveFallbackMode(rawKey, canonicalKey, validPayload, localModes);

  if (mode === 'preview') {
    return {
      toolkitId: safeToolkitId,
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

  const tooltip = probeFailed
    ? 'Built-in Preview active (backend status probe failed). Click to open Settings > Scientific Backends.'
    : !probed
      ? 'Built-in Preview active while probing local Python environment. Click to open Settings > Scientific Backends.'
      : mode === 'upstream'
        ? 'Real Upstream requested, but package is not installed yet (falling back to Built-in Preview). Click to install in Settings > Scientific Backends.'
        : 'Built-in Preview active (upstream package not installed). Click to install or configure in Settings > Scientific Backends.';

  return {
    toolkitId: safeToolkitId,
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
  cacheGeneration += 1;
  inflightFetch = null;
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
  const startGen = (cacheGeneration += 1);

  const markUnreachable = (): BackendsStatusPayload | null => {
    if (cacheGeneration !== startGen) {
      return cachedPayload;
    }
    const changed = lastProbeReachable !== false;
    lastProbeReachable = false;
    if (changed) emitStatusChange();
    return cachedPayload;
  };

  let req: Promise<BackendsStatusPayload | null> | null = null;
  req = (async (): Promise<BackendsStatusPayload | null> => {
    try {
      const resp = await fetcher(url);
      if (!resp || !resp.ok || typeof resp.json !== 'function') return markUnreachable();
      const data: unknown = await resp.json();
      if (!isRecord(data) || !Array.isArray(data.packages)) return markUnreachable();
      if (cacheGeneration !== startGen) {
        return cachedPayload;
      }
      cachedPayload = cloneBackendsStatusPayload(data as unknown as BackendsStatusPayload);
      cachedAtMs = Date.now();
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
  cacheGeneration += 1;
  cachedPayload = null;
  cachedAtMs = 0;
  lastProbeReachable = null;
  inflightFetch = null;
  listeners.clear();
}
