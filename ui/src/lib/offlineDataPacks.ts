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
    if (raw === null || raw === '') return true;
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
      const keysToRemove: string[] = [];
      for (let i = 0; i < storage.length; i += 1) {
        const key = storage.key(i);
        if (!key || key === OFFLINE_PREFER_LOCAL_PACKS_KEY) continue;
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
  const serverReachable = opts.telemetry !== null || opts.packStatus !== null;
  const cacheFiles =
    typeof opts.telemetry?.cache_files === 'number' && Number.isFinite(opts.telemetry.cache_files)
      ? Math.max(0, Math.round(opts.telemetry.cache_files))
      : null;
  const packMb =
    typeof opts.packStatus?.total_mb === 'number' && Number.isFinite(opts.packStatus.total_mb)
      ? Math.max(0, opts.packStatus.total_mb)
      : typeof opts.packStatus?.total_bytes === 'number' && Number.isFinite(opts.packStatus.total_bytes)
        ? Math.max(0, opts.packStatus.total_bytes / (1024 * 1024))
        : typeof opts.packStatus?.total_size_bytes === 'number' &&
            Number.isFinite(opts.packStatus.total_size_bytes)
          ? Math.max(0, opts.packStatus.total_size_bytes / (1024 * 1024))
          : null;

  const telemetryCacheMb =
    typeof opts.telemetry?.cache_mb === 'number' && Number.isFinite(opts.telemetry.cache_mb)
      ? Math.max(0, opts.telemetry.cache_mb)
      : null;

  const cacheMb =
    telemetryCacheMb !== null || packMb !== null
      ? (telemetryCacheMb ?? 0) + (packMb ?? 0)
      : null;

  let localPackCount: number | null = null;
  if (typeof opts.packStatus?.pack_count === 'number' && Number.isFinite(opts.packStatus.pack_count)) {
    localPackCount = Math.max(0, Math.round(opts.packStatus.pack_count));
  } else if (Array.isArray(opts.packStatus?.packs)) {
    localPackCount = opts.packStatus.packs.filter(
      (entry) => !(entry && typeof entry === 'object' && (entry as { valid?: unknown }).valid === false),
    ).length;
  } else if (Array.isArray(opts.packStatus?.files)) {
    localPackCount = opts.packStatus.files.filter(
      (entry) => !(entry && typeof entry === 'object' && (entry as { valid?: unknown }).valid === false),
    ).length;
  } else if (typeof opts.packStatus?.file_count === 'number' && Number.isFinite(opts.packStatus.file_count)) {
    localPackCount = Math.max(0, Math.round(opts.packStatus.file_count));
  }

  const totalEntries =
    typeof opts.packStatus?.total_entries === 'number' && Number.isFinite(opts.packStatus.total_entries)
      ? Math.max(0, Math.round(opts.packStatus.total_entries))
      : null;

  const hasPreviewEntry = (entries: unknown): boolean => {
    if (!Array.isArray(entries)) return false;
    return entries.some((item) => {
      if (!item || typeof item !== 'object') return false;
      const e = item as { level?: unknown; dims?: unknown };
      if (e.level !== 0 || !Array.isArray(e.dims) || e.dims.length !== 3) return false;
      return e.dims.every((d) => typeof d === 'number' && Number.isFinite(d) && d > 0 && d <= 64);
    });
  };

  const hasDetectedPreviewPack = ((): boolean | 'unknown' | null => {
    if (opts.packStatus?.pack_dir_configured === false) return null;
    const list = Array.isArray(opts.packStatus?.files)
      ? opts.packStatus.files
      : Array.isArray(opts.packStatus?.packs)
        ? opts.packStatus.packs
        : null;
    if (!list) return null;
    let sawTruncated = opts.packStatus?.scan_truncated === true;
    const found = list.some((entry) => {
      if (typeof entry === 'string') return entry.toLowerCase().includes('preview');
      if (entry && typeof entry === 'object') {
        const rec = entry as {
          filename?: unknown;
          valid?: unknown;
          entry_count?: unknown;
          entries?: unknown;
          entries_truncated?: unknown;
        };
        if (rec.valid === false || rec.entry_count === 0) return false;
        const recTruncated =
          rec.entries_truncated === true ||
          (typeof rec.entry_count === 'number' &&
            rec.entry_count > (Array.isArray(rec.entries) ? rec.entries.length : 0));
        if (recTruncated) {
          sawTruncated = true;
        }
        if (Array.isArray(rec.entries) && rec.entries.length > 0) {
          if (hasPreviewEntry(rec.entries)) return true;
          return false;
        }
        return typeof rec.filename === 'string' && rec.filename.toLowerCase().includes('preview');
      }
      return false;
    });
    if (found) return true;
    return sawTruncated ? 'unknown' : false;
  })();

  const previewPackReady: boolean | null =
    typeof opts.packStatus?.preview_pack_ready === 'boolean'
      ? opts.packStatus.preview_pack_ready
      : opts.packStatus?.pack_dir_configured === false
        ? null
        : hasDetectedPreviewPack === 'unknown'
          ? null
          : hasDetectedPreviewPack !== null
            ? hasDetectedPreviewPack
            : typeof opts.packStatus?.offline_ready === 'boolean'
              ? opts.packStatus.offline_ready
              : null;

  const rawDir = opts.packStatus?.pack_dir ?? opts.packStatus?.cache_dir;
  const cacheDir = typeof rawDir === 'string' && rawDir.trim().length > 0 ? rawDir.trim() : null;

  const connectivity: OfflineConnectivityMode = !opts.browserOnline
    ? 'offline-browser'
    : serverReachable
      ? 'online-local-server'
      : 'offline-standalone';

  const connectivityLabel =
    connectivity === 'offline-browser'
      ? 'Offline Mode (Local Ready)'
      : connectivity === 'online-local-server'
        ? opts.preferLocalPacks
          ? 'Local-First Ready'
          : 'Online (Archive Enabled)'
        : 'Standalone Offline Ready';

  const browserMemoryCacheBytes = opts.browserMemoryCacheBytes ?? getClientCacheBytes();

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
    opts.preferLocalPacks
      ? 'Remote Hugging Face fetch skipped when local pack exists'
      : 'Remote Hugging Face fetch permitted on demand',
  );

  return {
    connectivity,
    connectivityLabel,
    serverReachable,
    browserOnline: opts.browserOnline,
    preferLocalPacks: opts.preferLocalPacks,
    cacheFiles,
    cacheMb,
    packMb,
    localPackCount,
    totalEntries,
    previewPackReady,
    cacheDir,
    browserMemoryCacheBytes,
    summaryLine: parts.join(' | '),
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

  const isAbortLikeError = (err: unknown): boolean =>
    Boolean(err && typeof err === 'object' && (err as { name?: unknown }).name === 'AbortError');

  const safeFetchJson = async <T>(path: string): Promise<T | null> => {
    if (signal?.aborted) {
      throw signal.reason ?? new DOMException('The operation was aborted.', 'AbortError');
    }
    try {
      const res = await fetchImpl(`${apiBase}${path}`, { signal });
      if (!res.ok) return null;
      return (await res.json()) as T;
    } catch (err) {
      if (signal?.aborted || isAbortLikeError(err)) {
        throw err;
      }
      return null;
    }
  };

  const [telemetry, packStatus] = await Promise.all([
    existingTelemetry !== undefined
      ? Promise.resolve(existingTelemetry)
      : safeFetchJson<TelemetryLikePayload>('/api/telemetry'),
    safeFetchJson<OptionalPackServerPayload>('/api/packfile/status'),
  ]);

  let summary = buildOfflinePacksStatusSummary({
    telemetry,
    packStatus,
    browserOnline,
    preferLocalPacks,
    browserMemoryCacheBytes: getClientCacheBytes(),
  });

  // When a packfile's TOC summary was truncated at the default 128-entry cap and no
  // level=0 <=64^3 preview entry appeared in the prefix, paginate boundedly so
  // previewPackReady reflects entries sorted past index 128 accurately.
  if (summary.previewPackReady === null && packStatus && Array.isArray(packStatus.files)) {
    const hasTruncatedFile = packStatus.files.some((item) => {
      if (!item || typeof item !== 'object') return false;
      const rec = item as { valid?: unknown; entries_truncated?: unknown; entry_count?: unknown; entries?: unknown };
      if (rec.valid === false) return false;
      return (
        rec.entries_truncated === true ||
        (typeof rec.entry_count === 'number' &&
          rec.entry_count > (Array.isArray(rec.entries) ? rec.entries.length : 0))
      );
    });
    if (hasTruncatedFile) {
      const PAGE_SIZE = 128;
      const MAX_PAGES = 8;
      let mergedFiles = packStatus.files.map((item) =>
        item && typeof item === 'object' ? { ...(item as Record<string, unknown>) } : item,
      );
      for (let page = 1; page <= MAX_PAGES; page++) {
        const offset = page * PAGE_SIZE;
        const pagePayload = await safeFetchJson<OptionalPackServerPayload>(
          `/api/packfile/status?offset=${offset}&limit=${PAGE_SIZE}`,
        );
        if (!pagePayload || !Array.isArray(pagePayload.files) || pagePayload.files.length === 0) {
          break;
        }
        let anyMoreTruncated = false;
        for (const pageItem of pagePayload.files) {
          if (!pageItem || typeof pageItem !== 'object') continue;
          const pRec = pageItem as {
            filename?: unknown;
            valid?: unknown;
            entries?: unknown;
            entries_truncated?: unknown;
          };
          if (pRec.valid === false) continue;
          if (pRec.entries_truncated === true) anyMoreTruncated = true;
          if (Array.isArray(pRec.entries) && pRec.entries.length > 0 && typeof pRec.filename === 'string') {
            const target = mergedFiles.find(
              (m) => m && typeof m === 'object' && (m as { filename?: unknown }).filename === pRec.filename,
            ) as { entries?: unknown[]; entries_truncated?: boolean } | undefined;
            if (target) {
              const existing = Array.isArray(target.entries) ? target.entries : [];
              target.entries = existing.concat(pRec.entries);
              target.entries_truncated = pRec.entries_truncated === true;
            }
          }
        }
        const mergedStatus: OptionalPackServerPayload = {
          ...packStatus,
          files: mergedFiles,
        };
        summary = buildOfflinePacksStatusSummary({
          telemetry,
          packStatus: mergedStatus,
          browserOnline,
          preferLocalPacks,
          browserMemoryCacheBytes: getClientCacheBytes(),
        });
        if (summary.previewPackReady !== null || !anyMoreTruncated) {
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
      if (status && status.localPackCount !== null) {
        badgeText = `${status.localPackCount} pack${status.localPackCount === 1 ? '' : 's'} cached`;
        badgeState = status.localPackCount > 0 ? 'ready' : 'local';
      } else if (status && status.cacheMb !== null && status.cacheMb > 0) {
        badgeText = `${status.cacheMb.toFixed(1)} MB cached`;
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
