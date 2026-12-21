/**
 * Wave 84E: Offline Data Packs & Local Cache state, status probing, and
 * browser-side dataset metadata cache management.
 */

import { clearClientDatasetCache, getClientCacheBytes } from '../api/coreClient';
import { clearHostedVizManifestCache } from './hostedVizCube';
import { escapeHtml } from '../utils/mathFormat';

export const OFFLINE_PREFER_LOCAL_PACKS_KEY = 'cgs.offline.preferLocalPacks';

export const OFFLINE_PACK_CLI_COMMAND =
  'python3 scripts/build_offline_preview_pack.py --verify';

/** Browser localStorage key prefixes belonging to dataset/catalog metadata caches. */
export const DATASET_METADATA_CACHE_PREFIXES: readonly string[] = [
  'cgs.dataset.',
  'cgs.catalog.',
  'cgs.pack.',
  'cgs.hf.',
  'cgs_dataset_',
  'cgs_catalog_',
];

export interface OfflinePackTierDescriptor {
  id: 'tier1' | 'tier2' | 'tier3';
  tierLabel: string;
  title: string;
  summary: string;
  footprint: string;
}

export const OFFLINE_PACK_TIERS: readonly OfflinePackTierDescriptor[] = [
  {
    id: 'tier1',
    tierLabel: 'Tier 1',
    title: 'Tier 1: Built-in Analytic + 64^3 Preview Pack (~15 MB)',
    summary:
      'Zero-network startup with analytic CGM halo profiles and compact 64^3 coarse simulation volumes.',
    footprint: '~15 MB',
  },
  {
    id: 'tier2',
    tierLabel: 'Tier 2',
    title: 'Tier 2: Local 256^3 Packfile Cache (indexed SSD reads)',
    summary:
      'Indexed local .cgs-pack volumes on SSD with CRC32-verified seek-and-read access for fast sightlines, slices, and 3D rendering.',
    footprint: 'Local SSD pack',
  },
  {
    id: 'tier3',
    tierLabel: 'Tier 3',
    title: 'Tier 3: On-Demand Archive Streaming',
    summary:
      'Optional remote Hugging Face and archive cutout streaming used only when a local pack is unavailable.',
    footprint: 'Network optional',
  },
];

export interface OptionalPackServerPayload {
  pack_dir_configured?: boolean;
  pack_dir_exists?: boolean;
  pack_count?: number;
  file_count?: number;
  packs?: unknown[];
  files?: unknown[];
  total_entries?: number;
  preview_pack_ready?: boolean;
  offline_ready?: boolean;
  total_mb?: number;
  total_bytes?: number;
  total_size_bytes?: number;
  scan_truncated?: boolean;
  cache_dir?: string | null;
  pack_dir?: string | null;
}

export interface TelemetryLikePayload {
  cache_files?: number;
  cache_mb?: number;
  engine_mode?: string;
}

export type OfflineConnectivityMode = 'online-local-server' | 'offline-browser' | 'offline-standalone';

export interface OfflinePacksStatusSummary {
  connectivity: OfflineConnectivityMode;
  connectivityLabel: string;
  serverReachable: boolean;
  browserOnline: boolean;
  preferLocalPacks: boolean;
  cacheFiles: number | null;
  cacheMb: number | null;
  packMb: number | null;
  localPackCount: number | null;
  totalEntries: number | null;
  previewPackReady: boolean | null;
  cacheDir: string | null;
  browserMemoryCacheBytes: number;
  summaryLine: string;
}

export interface ClearBrowserMetadataCacheResult {
  memoryEntries: number;
  memoryBytes: number;
  storageKeysRemoved: number;
}

function resolveDefaultStorage(): Storage | null {
  try {
    if (typeof localStorage !== 'undefined') return localStorage;
  } catch {
    // Storage access blocked (e.g., private browsing or restricted iframe)
  }
  return null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function hasOwn(obj: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function ownGet(obj: Record<string, unknown> | null, key: string): unknown {
  return obj && hasOwn(obj, key) ? obj[key] : undefined;
}

function nonNegFiniteOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

function nonNegIntOrNull(value: unknown): number | null {
  const n = nonNegFiniteOrNull(value);
  return n !== null ? Math.round(n) : null;
}

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) {
      return true;
    }
  }
  return false;
}

const PATH_TRAVERSAL_SEG_RE = /(?:^|[/\\])\.\.(?:$|[/\\])/;
const ENCODED_PATH_TRAVERSAL_RE =
  /(?:^|[/\\]|%2f|%5c)(?:\.\.|%2e%2e|%2e\.|\.%2e)(?:$|[/\\ ?#]|%2f|%5c)/i;
const URI_SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;
const WINDOWS_DRIVE_RE = /^[a-zA-Z]:[/\\]/;

function hasTraversalSegment(path: string): boolean {
  if (PATH_TRAVERSAL_SEG_RE.test(path) || ENCODED_PATH_TRAVERSAL_RE.test(path)) {
    return true;
  }
  try {
    const decoded = decodeURIComponent(path);
    if (decoded !== path) {
      return PATH_TRAVERSAL_SEG_RE.test(decoded) || ENCODED_PATH_TRAVERSAL_RE.test(decoded);
    }
  } catch {
    return true;
  }
  return false;
}

function sanitizePackDir(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (hasControlChars(trimmed)) return null;
  if (PATH_TRAVERSAL_SEG_RE.test(trimmed)) return null;
  if (URI_SCHEME_RE.test(trimmed) && !WINDOWS_DRIVE_RE.test(trimmed)) return null;
  return trimmed;
}

function isSafePackFilename(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!trimmed) return false;
  if (hasControlChars(trimmed)) return false;
  if (PATH_TRAVERSAL_SEG_RE.test(trimmed)) return false;
  if (URI_SCHEME_RE.test(trimmed) && !WINDOWS_DRIVE_RE.test(trimmed)) return false;
  return true;
}

function normalizePackApiBase(apiBase: string): string | null {
  if (typeof apiBase !== 'string') return null;
  const trimmed = apiBase.trim();
  if (trimmed === '') return '';
  if (hasControlChars(trimmed)) return null;
  if (trimmed.includes('\\')) return null;
  if (hasTraversalSegment(trimmed)) return null;
  if (trimmed.startsWith('/')) {
    if (trimmed.startsWith('//')) return null;
    if (trimmed.includes('?') || trimmed.includes('#')) return null;
    return trimmed.replace(/\/+$/, '');
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (parsed.username || parsed.password) return null;
    if (parsed.search || parsed.hash) return null;
    if (hasTraversalSegment(parsed.pathname)) return null;
    return `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`;
  } catch {
    return null;
  }
}

const MAX_STORAGE_SCAN_KEYS = 100_000;

/**
 * Read the user's "Prefer Local Offline Packs" preference from localStorage.
 * Defaults to `true` (offline-first) when unset or unreadable.
 */
export function getPreferLocalOfflinePacks(
  storage: Pick<Storage, 'getItem'> | null = resolveDefaultStorage(),
): boolean {
  if (!storage) return true;
  try {
    const raw = storage.getItem(OFFLINE_PREFER_LOCAL_PACKS_KEY);
    if (typeof raw !== 'string' || raw === '') return true;
    const normalized = raw.trim().toLowerCase();
    if (normalized === 'false' || normalized === '0' || normalized === 'off') return false;
    if (normalized === 'true' || normalized === '1' || normalized === 'on') return true;
    return true;
  } catch {
    return true;
  }
}

/**
 * Persist the user's "Prefer Local Offline Packs" preference cleanly in localStorage.
 */
export function setPreferLocalOfflinePacks(
  enabled: boolean,
  storage: Pick<Storage, 'setItem'> | null = resolveDefaultStorage(),
): boolean {
  const value = Boolean(enabled);
  if (storage) {
    try {
      storage.setItem(OFFLINE_PREFER_LOCAL_PACKS_KEY, value ? 'true' : 'false');
    } catch {
      // Ignore QuotaExceededError / security errors in restricted environments
    }
  }
  return value;
}

/**
 * Clear browser-side dataset metadata cache (in-memory LRU caches in `coreClient`
 * plus any persisted dataset/catalog metadata keys in localStorage).
 * Does NOT remove user settings, API keys, or the offline preference toggle itself.
 */
export function clearBrowserDatasetMetadataCache(
  storage: Storage | null = resolveDefaultStorage(),
): ClearBrowserMetadataCacheResult {
  const mem = clearClientDatasetCache();
  clearHostedVizManifestCache();
  let storageKeysRemoved = 0;

  if (storage) {
    try {
      const rawLen = storage.length;
      const len =
        typeof rawLen === 'number' && Number.isFinite(rawLen) && rawLen > 0
          ? Math.min(Math.floor(rawLen), MAX_STORAGE_SCAN_KEYS)
          : 0;
      const keysToRemove: string[] = [];
      for (let i = 0; i < len; i += 1) {
        const key = storage.key(i);
        if (typeof key !== 'string' || !key || key === OFFLINE_PREFER_LOCAL_PACKS_KEY) continue;
        if (DATASET_METADATA_CACHE_PREFIXES.some((prefix) => key.startsWith(prefix))) {
          keysToRemove.push(key);
        }
      }
      for (const key of keysToRemove) {
        storage.removeItem(key);
        storageKeysRemoved += 1;
      }
    } catch {
      // Ignore storage access errors
    }
  }

  return {
    memoryEntries: mem.clearedEntries,
    memoryBytes: mem.freedBytes,
    storageKeysRemoved,
  };
}

export function formatByteCount(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

/**
 * Build a normalized OfflinePacksStatusSummary from telemetry and optional pack endpoint payloads.
 * Pure function suitable for unit testing and UI rendering.
 */
export function buildOfflinePacksStatusSummary(opts: {
  telemetry: TelemetryLikePayload | null;
  packStatus: OptionalPackServerPayload | null;
  browserOnline: boolean;
  preferLocalPacks: boolean;
  browserMemoryCacheBytes?: number;
}): OfflinePacksStatusSummary {
  const telemetry = isRecord(opts?.telemetry) ? opts.telemetry : null;
  const packStatus = isRecord(opts?.packStatus) ? opts.packStatus : null;
  const serverReachable = telemetry !== null || packStatus !== null;

  const cacheFiles = nonNegIntOrNull(ownGet(telemetry, 'cache_files'));

  const totalMbRaw = nonNegFiniteOrNull(ownGet(packStatus, 'total_mb'));
  const totalBytesRaw = nonNegFiniteOrNull(ownGet(packStatus, 'total_bytes'));
  const totalSizeBytesRaw = nonNegFiniteOrNull(ownGet(packStatus, 'total_size_bytes'));
  const packMb =
    totalMbRaw !== null
      ? totalMbRaw
      : totalBytesRaw !== null
        ? totalBytesRaw / (1024 * 1024)
        : totalSizeBytesRaw !== null
          ? totalSizeBytesRaw / (1024 * 1024)
          : null;

  const telemetryCacheMb = nonNegFiniteOrNull(ownGet(telemetry, 'cache_mb'));

  const cacheMb =
    telemetryCacheMb !== null || packMb !== null
      ? (telemetryCacheMb ?? 0) + (packMb ?? 0)
      : null;

  const isValidPackEntry = (entry: unknown): boolean => {
    if (typeof entry === 'string') return isSafePackFilename(entry);
    if (!isRecord(entry)) return false;
    const valid = ownGet(entry, 'valid');
    if (valid === false) return false;
    if (valid !== undefined && valid !== true) return false;
    const filename = ownGet(entry, 'filename');
    if (filename !== undefined && !isSafePackFilename(filename)) return false;
    if (valid === true) return true;
    if (isSafePackFilename(filename)) return true;
    return Array.isArray(ownGet(entry, 'entries'));
  };

  const packCountRaw = nonNegIntOrNull(ownGet(packStatus, 'pack_count'));
  const packsList = ownGet(packStatus, 'packs');
  const filesList = ownGet(packStatus, 'files');
  const fileCountRaw = nonNegIntOrNull(ownGet(packStatus, 'file_count'));

  let localPackCount: number | null = null;
  if (packCountRaw !== null) {
    localPackCount = packCountRaw;
  } else if (Array.isArray(packsList)) {
    localPackCount = packsList.filter(isValidPackEntry).length;
  } else if (Array.isArray(filesList)) {
    localPackCount = filesList.filter(isValidPackEntry).length;
  } else if (fileCountRaw !== null) {
    localPackCount = fileCountRaw;
  }

  const totalEntries = nonNegIntOrNull(ownGet(packStatus, 'total_entries'));

  const hasPreviewEntry = (entries: unknown): boolean => {
    if (!Array.isArray(entries)) return false;
    return entries.some((item) => {
      if (!isRecord(item)) return false;
      const level = ownGet(item, 'level');
      const dims = ownGet(item, 'dims');
      if (level !== 0 || !Array.isArray(dims) || dims.length !== 3) return false;
      return dims.every(
        (d) => typeof d === 'number' && Number.isInteger(d) && d > 0 && d <= 64,
      );
    });
  };

  const packDirConfigured = ownGet(packStatus, 'pack_dir_configured');
  const scanTruncated = ownGet(packStatus, 'scan_truncated');

  const hasDetectedPreviewPack = ((): boolean | 'unknown' | null => {
    if (packDirConfigured === false) return null;
    const list = Array.isArray(filesList)
      ? filesList
      : Array.isArray(packsList)
        ? packsList
        : null;
    if (!list) return null;
    let sawTruncated = scanTruncated === true;
    const found = list.some((entry) => {
      if (typeof entry === 'string') {
        return isSafePackFilename(entry) && entry.toLowerCase().includes('preview');
      }
      if (isRecord(entry)) {
        const valid = ownGet(entry, 'valid');
        const entryCountRaw = ownGet(entry, 'entry_count');
        const entryCount = nonNegFiniteOrNull(entryCountRaw);
        const entries = ownGet(entry, 'entries');
        const entriesTruncated = ownGet(entry, 'entries_truncated');
        const filename = ownGet(entry, 'filename');
        if (valid === false || (valid !== undefined && valid !== true) || entryCount === 0) {
          return false;
        }
        const recTruncated =
          entriesTruncated === true ||
          (entryCount !== null && entryCount > (Array.isArray(entries) ? entries.length : 0));
        if (recTruncated) {
          sawTruncated = true;
        }
        if (Array.isArray(entries) && entries.length > 0) {
          if (hasPreviewEntry(entries)) return true;
          return false;
        }
        return isSafePackFilename(filename) && filename.toLowerCase().includes('preview');
      }
      return false;
    });
    if (found) return true;
    return sawTruncated ? 'unknown' : false;
  })();

  const previewPackReadyRaw = ownGet(packStatus, 'preview_pack_ready');
  const offlineReadyRaw = ownGet(packStatus, 'offline_ready');
  const previewPackReady: boolean | null =
    typeof previewPackReadyRaw === 'boolean'
      ? previewPackReadyRaw
      : packDirConfigured === false
        ? null
        : hasDetectedPreviewPack === 'unknown'
          ? null
          : hasDetectedPreviewPack !== null
            ? hasDetectedPreviewPack
            : typeof offlineReadyRaw === 'boolean'
              ? offlineReadyRaw
              : null;

  const cacheDir =
    sanitizePackDir(ownGet(packStatus, 'pack_dir')) ??
    sanitizePackDir(ownGet(packStatus, 'cache_dir'));

  const browserOnline = opts?.browserOnline !== false;
  const preferLocalPacks = opts?.preferLocalPacks !== false;

  const connectivity: OfflineConnectivityMode = !browserOnline
    ? 'offline-browser'
    : serverReachable
      ? 'online-local-server'
      : 'offline-standalone';

  const connectivityLabel =
    connectivity === 'offline-browser'
      ? 'Offline Mode (Local Ready)'
      : connectivity === 'online-local-server'
        ? preferLocalPacks
          ? 'Local-First Ready'
          : 'Online (Archive Enabled)'
        : 'Standalone Offline Ready';

  const rawMemBytes = opts?.browserMemoryCacheBytes;
  const browserMemoryCacheBytes =
    typeof rawMemBytes === 'number' && Number.isFinite(rawMemBytes) && rawMemBytes >= 0
      ? Math.round(rawMemBytes)
      : Math.max(0, getClientCacheBytes());

  const parts: string[] = [];
  if (localPackCount !== null) {
    parts.push(`${localPackCount} local pack${localPackCount === 1 ? '' : 's'} detected`);
  } else if (cacheFiles !== null) {
    parts.push(`${cacheFiles} cached SSD file${cacheFiles === 1 ? '' : 's'}`);
  } else {
    parts.push('Tier 1 built-in analytic pack active');
  }

  if (cacheMb !== null) {
    parts.push(`${cacheMb.toFixed(1)} MB local cache`);
  }
  parts.push(
    preferLocalPacks
      ? 'Remote Hugging Face fetch skipped when local pack exists'
      : 'Remote Hugging Face fetch permitted on demand',
  );

  return {
    connectivity,
    connectivityLabel,
    serverReachable,
    browserOnline,
    preferLocalPacks,
    cacheFiles,
    cacheMb,
    packMb,
    localPackCount,
    totalEntries,
    previewPackReady,
    cacheDir,
    browserMemoryCacheBytes,
    summaryLine: parts.join('; '),
  };
}

/**
 * Gracefully probe server endpoints for local cache & offline pack status.
 * Never throws if optional endpoints return 404/501 or if the server is offline.
 */
export async function probeOfflinePacksStatus(
  apiBase: string,
  fetchImpl: typeof fetch = fetch,
  signal?: AbortSignal,
  existingTelemetry?: TelemetryLikePayload | null,
): Promise<OfflinePacksStatusSummary> {
  const browserOnline =
    typeof navigator !== 'undefined' && typeof navigator.onLine === 'boolean'
      ? navigator.onLine
      : true;
  const preferLocalPacks = getPreferLocalOfflinePacks();
  const normalizedBase = normalizePackApiBase(apiBase);

  const isAbortLikeError = (err: unknown): boolean =>
    Boolean(err && typeof err === 'object' && (err as { name?: unknown }).name === 'AbortError');

  const safeFetchJson = async (path: string): Promise<Record<string, unknown> | null> => {
    if (signal?.aborted) {
      throw signal.reason ?? new DOMException('The operation was aborted.', 'AbortError');
    }
    if (normalizedBase === null || typeof fetchImpl !== 'function') {
      return null;
    }
    try {
      const res = await fetchImpl(`${normalizedBase}${path}`, { signal });
      if (!res || !res.ok) return null;
      const json: unknown = await res.json();
      return isRecord(json) ? json : null;
    } catch (err) {
      if (signal?.aborted || isAbortLikeError(err)) {
        throw err;
      }
      return null;
    }
  };

  const telemetryCandidate =
    existingTelemetry !== undefined
      ? isRecord(existingTelemetry)
        ? existingTelemetry
        : null
      : undefined;

  const [telemetry, packStatus] = await Promise.all([
    telemetryCandidate !== undefined
      ? Promise.resolve(telemetryCandidate)
      : safeFetchJson('/api/telemetry'),
    safeFetchJson('/api/packfile/status'),
  ]);

  let summary = buildOfflinePacksStatusSummary({
    telemetry: telemetry as TelemetryLikePayload | null,
    packStatus: packStatus as OptionalPackServerPayload | null,
    browserOnline,
    preferLocalPacks,
    browserMemoryCacheBytes: getClientCacheBytes(),
  });

  // When a packfile's TOC summary was truncated at the default 128-entry cap and no
  // level=0 <=64^3 preview entry appeared in the prefix, paginate boundedly so
  // previewPackReady reflects entries sorted past index 128 accurately.
  const initialFiles = ownGet(packStatus, 'files');
  if (summary.previewPackReady === null && packStatus && Array.isArray(initialFiles)) {
    const hasTruncatedFile = initialFiles.some((item) => {
      if (!isRecord(item)) return false;
      const valid = ownGet(item, 'valid');
      if (valid === false || (valid !== undefined && valid !== true)) return false;
      const entryCount = nonNegFiniteOrNull(ownGet(item, 'entry_count'));
      const entries = ownGet(item, 'entries');
      return (
        ownGet(item, 'entries_truncated') === true ||
        (entryCount !== null && entryCount > (Array.isArray(entries) ? entries.length : 0))
      );
    });
    if (hasTruncatedFile) {
      const PAGE_SIZE = 128;
      const MAX_PAGES = 8;
      const mergedFiles: unknown[] = [];
      const targetByFilename = new Map<string, Record<string, unknown>>();
      for (const item of initialFiles) {
        if (!isRecord(item)) {
          mergedFiles.push(item);
          continue;
        }
        const clone = Object.assign(Object.create(null) as Record<string, unknown>, item);
        const existingEntries = ownGet(clone, 'entries');
        if (Array.isArray(existingEntries)) {
          clone.entries = existingEntries.slice();
        }
        const fname = ownGet(clone, 'filename');
        if (isSafePackFilename(fname) && !targetByFilename.has(fname)) {
          targetByFilename.set(fname, clone);
        }
        mergedFiles.push(clone);
      }

      for (let page = 1; page <= MAX_PAGES; page++) {
        const offset = page * PAGE_SIZE;
        const pagePayload = await safeFetchJson(
          `/api/packfile/status?offset=${offset}&limit=${PAGE_SIZE}`,
        );
        const pageFiles = ownGet(pagePayload, 'files');
        if (!pagePayload || !Array.isArray(pageFiles) || pageFiles.length === 0) {
          break;
        }
        let anyMoreTruncated = false;
        let anyProgress = false;
        for (const pageItem of pageFiles) {
          if (!isRecord(pageItem)) continue;
          const valid = ownGet(pageItem, 'valid');
          if (valid === false || (valid !== undefined && valid !== true)) continue;
          const pEntries = ownGet(pageItem, 'entries');
          const pFilename = ownGet(pageItem, 'filename');
          const pTruncated = ownGet(pageItem, 'entries_truncated') === true;
          if (pTruncated) anyMoreTruncated = true;
          if (Array.isArray(pEntries) && pEntries.length > 0 && isSafePackFilename(pFilename)) {
            const target = targetByFilename.get(pFilename);
            if (target) {
              const existing = Array.isArray(target.entries) ? target.entries : [];
              target.entries = existing.concat(pEntries);
              target.entries_truncated = pTruncated;
              anyProgress = true;
            }
          }
        }
        const mergedStatus = Object.assign(Object.create(null) as Record<string, unknown>, packStatus, {
          files: mergedFiles,
        });
        summary = buildOfflinePacksStatusSummary({
          telemetry: telemetry as TelemetryLikePayload | null,
          packStatus: mergedStatus as OptionalPackServerPayload,
          browserOnline,
          preferLocalPacks,
          browserMemoryCacheBytes: getClientCacheBytes(),
        });
        if (summary.previewPackReady !== null || !anyMoreTruncated || !anyProgress) {
          break;
        }
      }
    }
  }

  return summary;
}

/**
 * Render the 3-tier offline data pack overview rows.
 * Enforces Calm Graphite rules: zero pill-button clutter, zero raw title=, zero middle dots/bullets, zero emojis.
 */
export function renderOfflinePackTiersHtml(status?: OfflinePacksStatusSummary | null): string {
  const localPackCount = nonNegIntOrNull(status?.localPackCount);
  const cacheMb = nonNegFiniteOrNull(status?.cacheMb);

  return OFFLINE_PACK_TIERS.map((tier) => {
    let badgeText = tier.footprint;
    let badgeState: 'ready' | 'local' | 'optional' = 'optional';

    if (tier.id === 'tier1') {
      if (status?.previewPackReady === true) {
        badgeText = 'Ready Offline';
        badgeState = 'ready';
      } else if (status?.previewPackReady === false) {
        badgeText = 'Analytic Only';
        badgeState = 'local';
      } else {
        badgeText = 'Analytic Ready';
        badgeState = 'local';
      }
    } else if (tier.id === 'tier2') {
      if (localPackCount !== null) {
        badgeText = `${localPackCount} pack${localPackCount === 1 ? '' : 's'} cached`;
        badgeState = localPackCount > 0 ? 'ready' : 'local';
      } else if (cacheMb !== null && cacheMb > 0) {
        badgeText = `${cacheMb.toFixed(1)} MB cached`;
        badgeState = 'ready';
      } else {
        badgeText = 'Local SSD pack';
        badgeState = 'local';
      }
    } else if (tier.id === 'tier3') {
      if (status && !status.browserOnline) {
        badgeText = 'Paused Offline';
      } else if (status?.preferLocalPacks) {
        badgeText = 'Fallback Only';
      } else {
        badgeText = 'On Demand';
      }
      badgeState = 'optional';
    }

    return `
      <div class="settings-offline-tier-row" role="listitem" data-offline-tier="${escapeHtml(tier.id)}">
        <div class="settings-offline-tier-main">
          <div class="settings-offline-tier-title">${escapeHtml(tier.title)}</div>
          <div class="settings-offline-tier-desc">${escapeHtml(tier.summary)}</div>
        </div>
        <span class="settings-offline-tier-badge is-${badgeState}" data-offline-tier-badge="${escapeHtml(tier.id)}">${escapeHtml(badgeText)}</span>
      </div>
    `;
  }).join('');
}
