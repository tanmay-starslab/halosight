import '../styles/palette-card-shell.css';
import '../styles/hdf5-modal.css';
import '../styles/local-survey-control.css';
import { bindRovingTablist, syncRovingTablistState } from '../lib/rovingTablist';
import {
  API_BASE,
  clearSupplementaryCatalogs,
  fetchCatalogColumns,
  inspectCatalogPath,
  loadSupplementaryCatalogs,
  openNativeSnapshot,
  subscribeCatalogOverview,
  unitToKpcFactor,
  type CatalogColumnsOverview,
  type CatalogInspectResponse,
  type StreamingLoadStats,
  type SubvolumeFilterOptions,
} from '../api/client';
import { NATIVE_BENCHMARK_CLUSTER, NATIVE_BENCHMARK_GALAXY } from '../data/catalog';
import { store } from '../state/store';
import type { CosmicObject, Hdf5ModalTabId, ScaleId } from '../types';
import { uisfx } from '../utils/uisfx';
import { renderShellGlassIcon } from '../icons/shellGlassIcons';
import { iconSvg } from './IconSprite';
import { TngApiTab, type TngOpenCutoutPayload } from './TngApiTab';
import { DreamsProjectTab } from './DreamsProjectTab';
import type { TngLoadedSalsaEvent } from '../lib/tngSpectraClient';

import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { escapeHtml, formatCenterKpc } from '../utils/mathFormat';
import { activityStore } from '../state/activityStore';
import { followEnvOp, startEnvAction } from '../lib/managedEnvs';
import { formatSimCodeLabel, resolveSnapshotSuiteLabel } from '../utils/simCodeLabels';
import { bindBackdropClickGuard, consumeEscapeEvent, hasOpenModalOverlay } from '../lib/modalOverlayGuard';
import { renderSkeletonCardStack, renderSkeletonLines } from '../lib/skeletonMarkup';
import { loadSamplingLabel } from '../lib/loadSampling';
interface FsEntry {
  name: string;
  path: string;
  is_dir: boolean;
  size_bytes: number;
  is_hdf5: boolean;
  kind?: string;
  format?: string;
  is_simulation?: boolean;
  is_snapshot_dir?: boolean;
  is_snapdir?: boolean;
  is_multifile?: boolean;
  is_fits?: boolean;
  is_npz?: boolean;
  shard_count?: number;
  num_shards?: number;
  file_count?: number;
  total_bytes?: number;
  total_size_bytes?: number;
}

interface FsShortcut {
  label: string;
  path: string;
}

interface FsListResponse {
  current_dir: string;
  parent_dir: string | null;
  entries: FsEntry[];
  home_dir?: string | null;
  shortcuts?: FsShortcut[];
}

type FsEntryKind = 'dir' | 'snapdir' | 'hdf5' | 'fits' | 'npz' | 'ramses' | 'enzo';

interface NormalizedInspection {
  name: string;
  path: string;
  resolvedPath: string;
  code: string;
  format: string;
  shardCount: number;
  totalSizeBytes: number;
  redshift: number | null;
  boxSizeLabel: string;
  boxSizeKpc: number | null;
  dimensionsLabel: string | null;
  gasCount: number;
  dmCount: number;
  starsCount: number;
  bhCount: number;
  extraPartCount: number;
  voxelCount: number;
  isFitsCube: boolean;
  fields: string[];
  inspectMs: number;
  raw: Record<string, unknown>;
}

const SUPPORTED_EXT_RE = /\.(hdf5|h5|fits|fit|fts|npz|npy|cgs-snap|cgs1)$/i;
const MAX_LOCAL_PATH_LENGTH = 4096;
const MIN_CATALOG_SNAPSHOT = 0;
const MAX_CATALOG_SNAPSHOT = 1000;

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

function validateLocalPath(rawPath: string): { ok: true; path: string } | { ok: false; error: string } {
  const path = rawPath.trim();
  if (path.length === 0) {
    return { ok: false, error: 'Enter a valid local file or directory path.' };
  }
  if (path.length > MAX_LOCAL_PATH_LENGTH) {
    return { ok: false, error: `Path exceeds maximum supported length (${MAX_LOCAL_PATH_LENGTH} characters).` };
  }
  if (hasControlChars(path)) {
    return { ok: false, error: 'Path contains invalid control characters.' };
  }
  return { ok: true, path };
}

function parseOptionalSnapshot(
  rawValue: string,
): { ok: true; value: number | null } | { ok: false; error: string } {
  const trimmed = rawValue.trim();
  if (trimmed.length === 0) {
    return { ok: true, value: null };
  }
  if (!/^\d+$/.test(trimmed)) {
    return {
      ok: false,
      error: `Snapshot must be an integer between ${MIN_CATALOG_SNAPSHOT} and ${MAX_CATALOG_SNAPSHOT}.`,
    };
  }
  const n = Number(trimmed);
  if (!Number.isInteger(n) || n < MIN_CATALOG_SNAPSHOT || n > MAX_CATALOG_SNAPSHOT) {
    return {
      ok: false,
      error: `Snapshot must be an integer between ${MIN_CATALOG_SNAPSHOT} and ${MAX_CATALOG_SNAPSHOT}.`,
    };
  }
  return { ok: true, value: n };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === 'AbortError';
}

function normalizeTabId(raw: unknown): Hdf5ModalTabId {
  if (raw === 'tng' || raw === 'catalogs' || raw === 'dreams') return raw;
  return 'local';
}

function formatFiniteCount(value: unknown): string {
  const n = asNumber(value);
  return (n !== null && n > 0 ? Math.round(n) : 0).toLocaleString('en-US');
}

function formatFiniteFixed(value: unknown, digits = 1): string {
  const n = asNumber(value);
  return (n !== null && n >= 0 ? n : 0).toFixed(digits);
}

function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const tb = 1024 * 1024 * 1024 * 1024;
  const gb = 1024 * 1024 * 1024;
  const mb = 1024 * 1024;
  const kb = 1024;
  if (bytes >= tb) return `${(bytes / tb).toFixed(2)} TB`;
  if (bytes >= gb) return `${(bytes / gb).toFixed(2)} GB`;
  if (bytes >= mb) return `${(bytes / mb).toFixed(1)} MB`;
  if (bytes >= kb) return `${(bytes / kb).toFixed(1)} KB`;
  return `${Math.round(bytes)} B`;
}

function formatCompactCount(count: number): string {
  if (!Number.isFinite(count) || count <= 0) return '0';
  if (count >= 1e9) return `${(count / 1e9).toFixed(2)}B`;
  if (count >= 1e6) return `${(count / 1e6).toFixed(2)}M`;
  if (count >= 1e4) return `${(count / 1e3).toFixed(1)}k`;
  return Math.round(count).toLocaleString('en-US');
}

function basenameOf(rawPath: string): string {
  const trimmed = rawPath.replace(/[\\/]+$/, '');
  const parts = trimmed.split(/[\\/]/);
  return parts[parts.length - 1] || rawPath;
}

function hashSeed(str: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function classifyFsEntry(entry: FsEntry): {
  kind: FsEntryKind;
  isLoadable: boolean;
  badgeText: string;
  shardCount: number;
  displayBytes: number;
} {
  const safeName = typeof entry.name === 'string' ? entry.name : '';
  const lower = safeName.toLowerCase();
  const rawKind = String(entry.kind ?? entry.format ?? '').toLowerCase();
  const rawShard = asNumber(entry.shard_count ?? entry.num_shards ?? entry.file_count) ?? 0;
  const shardCount = rawShard > 0 ? Math.min(1_000_000, Math.round(rawShard)) : 0;
  const rawBytes = asNumber(entry.total_bytes ?? entry.total_size_bytes ?? entry.size_bytes) ?? 0;
  const displayBytes = rawBytes > 0 ? rawBytes : 0;

  if (entry.is_dir) {
    const isRamsesDir = rawKind === 'ramses' || rawKind === 'amr-yt' || rawKind === 'enzo';
    const looksSnapdir =
      Boolean(entry.is_snapshot_dir) ||
      Boolean(entry.is_snapdir) ||
      Boolean(entry.is_multifile) ||
      isRamsesDir ||
      rawKind === 'snapdir' ||
      rawKind === 'multifile' ||
      rawKind === 'multifile_hdf5' ||
      shardCount > 0 ||
      /^snapdir[_-]/i.test(safeName) ||
      /^snapshot[_-]\d+$/i.test(safeName);
    if (isRamsesDir) {
      return {
        kind: 'snapdir',
        isLoadable: true,
        badgeText: rawKind === 'enzo' ? 'Enzo' : 'RAMSES',
        shardCount: 0,
        displayBytes,
      };
    }
    if (looksSnapdir) {
      return {
        kind: 'snapdir',
        isLoadable: true,
        badgeText: shardCount > 0 ? `${shardCount} ${shardCount === 1 ? 'shard' : 'shards'}` : 'Snapdir',
        shardCount,
        displayBytes,
      };
    }
    return {
      kind: 'dir',
      isLoadable: false,
      badgeText: '',
      shardCount: 0,
      displayBytes: 0,
    };
  }

  if (rawKind === 'enzo' || rawKind === 'athena') {
    return { kind: 'enzo', isLoadable: true, badgeText: rawKind === 'enzo' ? 'Enzo' : 'Athena++', shardCount: 1, displayBytes };
  }

  if (rawKind === 'ramses' || /^info_\d+\.txt$/i.test(lower)) {
    return {
      kind: 'ramses',
      isLoadable: true,
      badgeText: 'RAMSES',
      shardCount: Math.max(1, shardCount),
      displayBytes,
    };
  }

  if (entry.is_fits || rawKind === 'fits' || rawKind === 'fits_cube' || /\.(fits|fit|fts)$/.test(lower)) {
    return {
      kind: 'fits',
      isLoadable: true,
      badgeText: 'FITS',
      shardCount: Math.max(1, shardCount),
      displayBytes,
    };
  }

  if (entry.is_npz || rawKind === 'npz' || rawKind === 'npy' || /\.(npz|npy)$/.test(lower)) {
    return {
      kind: 'npz',
      isLoadable: true,
      badgeText: lower.endsWith('.npy') ? 'NPY' : 'NPZ',
      shardCount: Math.max(1, shardCount),
      displayBytes,
    };
  }

  if (
    entry.is_hdf5 ||
    rawKind === 'hdf5' ||
    rawKind === 'cgs1' ||
    /\.(hdf5|h5|cgs-snap|cgs1)$/.test(lower)
  ) {
    const isChunk = /\.\d+\.(hdf5|h5)$/.test(lower);
    const isCgs1 = rawKind === 'cgs1' || lower.endsWith('.cgs-snap') || lower.endsWith('.cgs1');
    return {
      kind: 'hdf5',
      isLoadable: true,
      badgeText: shardCount > 1 ? `${shardCount} shards` : isCgs1 ? 'CGS1' : isChunk ? 'Shard' : 'HDF5',
      shardCount: Math.max(1, shardCount),
      displayBytes,
    };
  }

  return {
    kind: 'hdf5',
    isLoadable: Boolean(entry.is_simulation),
    badgeText: 'Sim',
    shardCount: Math.max(1, shardCount),
    displayBytes,
  };
}

/** What went wrong reading a file and what to do about it; `needsReader` when Python lacks h5py or yt. */
export function explainReadError(raw: string): { text: string; needsReader: boolean } {
  const detail = raw
    .replace(/^(Header inspection failed: |Bridge --inspect failed: )+/, '')
    .replace(/^ERROR: (failed to load snapshot|inspect failed for) .+?: (?=\S)/, '');
  if (/h5py is not installed for|pip install yt|Failed to spawn .+ (bridge worker|inspect)/.test(detail)) {
    return { text: 'The Python on this computer cannot read simulation files yet.', needsReader: true };
  }
  const cut = /truncated file: eof = (\d+).*stored_eof = (\d+)/.exec(detail);
  if (cut) {
    const [have, want] = [formatFileSize(Number(cut[1])), formatFileSize(Number(cut[2]))];
    return { text: `This file is incomplete: ${have} of ${want}. Copy it again or pick another file.`, needsReader: false };
  }
  if (/file signature not found|missing superblock signature/.test(detail)) {
    return { text: 'This is not an HDF5 file. Pick another file.', needsReader: false };
  }
  if (/yt \S+ does not recognise/.test(detail)) {
    return { text: 'This is not a simulation file HaloSight can read. Pick another file.', needsReader: false };
  }
  return { text: detail, needsReader: false };
}

function asNumber(val: unknown): number | null {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string' && val.trim().length > 0) {
    const n = Number(val);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

function extractPartTypeCounts(raw: Record<string, unknown>): {
  gas: number;
  dm: number;
  stars: number;
  bh: number;
  extra: number;
  fieldsFromParts: string[];
} {
  let gas = 0;
  let dm = 0;
  let stars = 0;
  let bh = 0;
  let extra = 0;
  const fieldsFromParts: string[] = [];

  const applyMap = (obj: Record<string, unknown>) => {
    for (const [k, v] of Object.entries(obj)) {
      const key = k.toLowerCase();
      let count = asNumber(v);
      if (count === null && v && typeof v === 'object') {
        const rec = v as Record<string, unknown>;
        count = asNumber(rec.count ?? rec.num_particles ?? rec.n ?? rec.total ?? rec.length);
        const flds = rec.fields ?? rec.datasets;
        if (Array.isArray(flds)) {
          for (const f of flds) {
            if (typeof f === 'string' && f.trim()) fieldsFromParts.push(f.trim());
          }
        }
      }
      if (count === null || count < 0) continue;
      if (key === 'parttype0' || key === '0' || key === 'gas' || key === 'cells') {
        gas = Math.max(gas, count);
      } else if (key === 'parttype1' || key === '1' || key === 'dm' || key === 'dark_matter' || key === 'darkmatter') {
        dm = Math.max(dm, count);
      } else if (key === 'parttype4' || key === '4' || key === 'stars' || key === 'star') {
        stars = Math.max(stars, count);
      } else if (key === 'parttype5' || key === '5' || key === 'bh' || key === 'black_holes' || key === 'blackholes') {
        bh = Math.max(bh, count);
      } else if (key === 'parttype2' || key === 'parttype3' || key === '2' || key === '3') {
        extra += count;
      }
    }
  };

  const partSources = [
    raw.part_types,
    raw.part_counts,
    raw.parttype_counts,
    raw.part_type_counts,
    raw.particle_counts,
    raw.particles,
  ];
  for (const src of partSources) {
    if (!src) continue;
    if (Array.isArray(src)) {
      for (const item of src) {
        if (!item || typeof item !== 'object') continue;
        const rec = item as Record<string, unknown>;
        const label = String(rec.type ?? rec.part_type ?? rec.name ?? rec.label ?? rec.id ?? '').toLowerCase();
        const count = Math.max(0, asNumber(rec.count ?? rec.num_particles ?? rec.total ?? rec.n) ?? 0);
        const flds = rec.fields ?? rec.datasets;
        if (Array.isArray(flds)) {
          for (const f of flds) {
            if (typeof f === 'string' && f.trim()) fieldsFromParts.push(f.trim());
          }
        }
        if (label.includes('parttype0') || label === '0' || label.includes('gas')) gas = Math.max(gas, count);
        else if (label.includes('parttype1') || label === '1' || label.includes('dark') || label === 'dm') dm = Math.max(dm, count);
        else if (label.includes('parttype4') || label === '4' || label.includes('star')) stars = Math.max(stars, count);
        else if (label.includes('parttype5') || label === '5' || label.includes('black') || label === 'bh') bh = Math.max(bh, count);
        else extra += count;
      }
    } else if (typeof src === 'object') {
      applyMap(src as Record<string, unknown>);
    }
  }

  const numPartTotal = raw.num_part_total ?? (raw.header as Record<string, unknown> | undefined)?.num_part_total;
  if (Array.isArray(numPartTotal)) {
    gas = Math.max(gas, asNumber(numPartTotal[0]) ?? 0);
    dm = Math.max(dm, asNumber(numPartTotal[1]) ?? 0);
    extra = Math.max(extra, (asNumber(numPartTotal[2]) ?? 0) + (asNumber(numPartTotal[3]) ?? 0));
    stars = Math.max(stars, asNumber(numPartTotal[4]) ?? 0);
    bh = Math.max(bh, asNumber(numPartTotal[5]) ?? 0);
  }

  // Top-level fallbacks
  gas = Math.max(gas, asNumber(raw.parttype0_count ?? raw.part_type_0 ?? raw.gas_count ?? raw.num_gas ?? raw.num_cells) ?? 0);
  dm = Math.max(dm, asNumber(raw.parttype1_count ?? raw.part_type_1 ?? raw.dm_count ?? raw.dark_matter_count ?? raw.num_dm) ?? 0);
  stars = Math.max(stars, asNumber(raw.parttype4_count ?? raw.part_type_4 ?? raw.star_count ?? raw.stars_count ?? raw.num_stars) ?? 0);
  bh = Math.max(bh, asNumber(raw.parttype5_count ?? raw.part_type_5 ?? raw.bh_count ?? raw.black_hole_count ?? raw.num_bh) ?? 0);

  return { gas, dm, stars, bh, extra, fieldsFromParts };
}

// SIM_CODE_LABELS & formatSimCodeLabel live in ../utils/simCodeLabels.ts.

function normalizeInspectionResponse(
  requestedPath: string,
  raw: Record<string, unknown>,
  elapsedMs: number,
): NormalizedInspection {
  const header = (raw.header && typeof raw.header === 'object' ? raw.header : {}) as Record<string, unknown>;
  const fitsHeader = (raw.fits_header && typeof raw.fits_header === 'object' ? raw.fits_header : {}) as Record<string, unknown>;
  const resolvedPath = String(raw.resolved_path ?? raw.canonical_path ?? raw.root_path ?? raw.path ?? requestedPath);
  const name = String(raw.display_name ?? raw.name ?? raw.title ?? basenameOf(resolvedPath));

  const rawCode = String(
    raw.code ??
      raw.simulation_code ??
      raw.detected_code ??
      raw.sim_code ??
      raw.format_label ??
      raw.format ??
      raw.kind ??
      '',
  ).trim();
  const lowerPath = resolvedPath.toLowerCase();
  const isFitsCube =
    /\.(fits|fit|fts)$/.test(lowerPath) ||
    rawCode.toLowerCase().includes('fits') ||
    String(raw.format ?? '').toLowerCase().includes('fits') ||
    Object.keys(fitsHeader).length > 0;

  const code = formatSimCodeLabel(rawCode, isFitsCube, lowerPath);

  const format = String(raw.format ?? (isFitsCube ? 'fits' : /\.(npz|npy)$/.test(lowerPath) ? 'npz' : 'hdf5'));

  const shardsArr = Array.isArray(raw.shards) ? raw.shards : Array.isArray(raw.shard_paths) ? raw.shard_paths : null;
  const shardCount = Math.max(
    1,
    Math.round(
      asNumber(raw.shard_count ?? raw.num_shards ?? raw.num_files ?? header.num_files_per_snapshot) ??
        (shardsArr ? shardsArr.length : 1),
    ),
  );

  const totalSizeBytes = Math.max(
    0,
    asNumber(raw.total_bytes ?? raw.total_size_bytes ?? raw.size_bytes ?? raw.disk_bytes) ??
      ((asNumber(raw.total_size_gb) ?? 0) * 1024 * 1024 * 1024 ||
        (asNumber(raw.total_size_mb) ?? 0) * 1024 * 1024 ||
        0),
  );

  const redshift = asNumber(raw.redshift ?? raw.z ?? header.redshift ?? header.Redshift);

  const rawShape =
    raw.grid_dims ??
    fitsHeader.dims_3d ??
    raw.shape ??
    raw.cube_shape ??
    raw.dimensions ??
    raw.naxis_dims ??
    raw.axes_shape ??
    fitsHeader.axes;
  let dimensionsLabel: string | null = null;
  let shapeVoxelCount = 0;
  if (Array.isArray(rawShape) && rawShape.length > 0) {
    const dims = rawShape.map((d) => asNumber(d)).filter((d): d is number => d !== null && d > 0);
    if (dims.length > 0) {
      dimensionsLabel = dims.map((d) => Math.round(d)).join(' × ');
      const prod = dims.reduce((acc, d) => acc * Math.round(d), 1);
      shapeVoxelCount = Number.isFinite(prod) && prod > 0 ? prod : 0;
    }
  } else if (typeof rawShape === 'string' && rawShape.trim().length > 0) {
    dimensionsLabel = rawShape.trim();
  }

  const boxSizeVal = asNumber(
    raw.box_size_kpc ??
      raw.box_size ??
      raw.box_size_ckpc_h ??
      header.box_size_kpc ??
      header.box_size ??
      header.BoxSize,
  );
  const boxUnit = String(raw.box_unit ?? raw.unit ?? (raw.box_size_ckpc_h !== undefined ? 'ckpc/h' : 'kpc')).trim();
  let boxSizeLabel = 'N/A';
  let boxSizeKpc: number | null = null;
  if (boxSizeVal !== null && boxSizeVal > 0) {
    boxSizeKpc = boxUnit.toLowerCase().startsWith('mpc') ? boxSizeVal * 1000 : boxSizeVal;
    if (boxUnit === 'kpc' && boxSizeVal >= 5000) {
      boxSizeLabel = `${(boxSizeVal / 1000).toFixed(1)} Mpc`;
    } else if (boxSizeVal >= 100) {
      boxSizeLabel = `${Math.round(boxSizeVal).toLocaleString('en-US')} ${boxUnit}`;
    } else {
      boxSizeLabel = `${boxSizeVal.toFixed(1)} ${boxUnit}`;
    }
  } else if (dimensionsLabel) {
    boxSizeLabel = dimensionsLabel;
  }

  const { gas, dm, stars, bh, extra, fieldsFromParts } = extractPartTypeCounts(raw);
  const voxelCount = asNumber(raw.num_voxels ?? raw.voxel_count ?? raw.total_voxels) ?? shapeVoxelCount;

  const fieldSet = new Set<string>();
  const addFields = (arr: unknown) => {
    if (!Array.isArray(arr)) return;
    for (const item of arr) {
      if (typeof item === 'string' && item.trim()) {
        fieldSet.add(item.trim());
      } else if (item && typeof item === 'object') {
        const rec = item as Record<string, unknown>;
        const fname = rec.canonical ?? rec.name ?? rec.field ?? rec.label ?? rec.source_path;
        if (typeof fname === 'string' && fname.trim()) fieldSet.add(fname.trim());
      }
    }
  };
  addFields(raw.fields);
  addFields(raw.detected_fields);
  addFields(raw.gas_fields);
  addFields(raw.available_fields);
  addFields(raw.axes);
  addFields(raw.ctypes);
  addFields(fitsHeader.ctype);
  for (const f of fieldsFromParts) fieldSet.add(f);
  if (typeof raw.bunit === 'string' && raw.bunit.trim()) {
    fieldSet.add(`BUNIT: ${raw.bunit.trim()}`);
  }
  if (typeof fitsHeader.unit === 'string' && fitsHeader.unit.trim()) {
    fieldSet.add(`BUNIT: ${fitsHeader.unit.trim()}`);
  }
  if (typeof header.BUNIT === 'string' && header.BUNIT.trim()) {
    fieldSet.add(`BUNIT: ${header.BUNIT.trim()}`);
  }

  const rawInspectMs = asNumber(raw.inspect_ms ?? raw.elapsed_ms ?? raw.latency_ms);
  const inspectMs = rawInspectMs !== null && rawInspectMs >= 0 ? rawInspectMs : Math.max(0, elapsedMs);

  return {
    name,
    path: requestedPath,
    resolvedPath,
    code,
    format,
    shardCount,
    totalSizeBytes,
    redshift,
    boxSizeLabel,
    boxSizeKpc,
    dimensionsLabel,
    gasCount: gas,
    dmCount: dm,
    starsCount: stars,
    bhCount: bh,
    extraPartCount: extra,
    voxelCount,
    isFitsCube,
    fields: Array.from(fieldSet),
    inspectMs,
    raw,
  };
}

function inferScaleFromPath(path: string, inspect: NormalizedInspection | null): ScaleId {
  const lower = path.toLowerCase();
  if (lower.includes('cluster') || lower.includes('icm')) return 'ICM';
  if (lower.includes('igm') || lower.includes('cosmic_web')) return 'IGM';
  if (
    lower.includes('ism') ||
    lower.includes('rtml') ||
    lower.includes('gmc') ||
    inspect?.isFitsCube ||
    /\.(fits|fit|fts)$/.test(lower)
  ) {
    return 'ISM';
  }
  return 'CGM';
}

function inferFormatLabel(path: string): string {
  const lower = path.toLowerCase();
  if (/\.(fits|fit|fts)$/.test(lower)) return 'FITS 3D Cube';
  if (/\.(npz|npy)$/.test(lower)) return 'NPZ Volume';
  if (/\.(cgs-snap|cgs1)$/.test(lower)) return 'CGS1';
  if (/(?:^|[\\/])info_\d+\.txt$/i.test(lower) || /(?:^|[\\/])output_\d+(?:[\\/]|$)/i.test(lower)) {
    return 'RAMSES';
  }
  if (/snapdir[_-]/i.test(lower)) return 'Multi-File HDF5';
  return 'Local HDF5';
}

export function ensureBrowserStyles(): void {
  if (typeof document === 'undefined' || document.getElementById('cgs-hdf5-browser-styles')) return;
  const style = document.createElement('style');
  style.id = 'cgs-hdf5-browser-styles';
  style.textContent = `
    .sim-modal-card {
      width: min(680px, calc(100vw - 32px));
      max-height: calc(var(--vh, 100vh) - 10vh);
      overflow-y: auto;
      padding: 16px;
      gap: 10px;
    }
    .sim-modal-head {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 12px;
    }
    .sim-modal-title {
      font-size: 15.5px;
      font-weight: 600;
      color: var(--text-primary);
      line-height: 1.25;
    }
    .sim-modal-sub {
      font-size: 12.5px;
      color: var(--text-muted);
      margin-top: 3px;
      line-height: 1.35;
    }
    .sim-path-row {
      display: flex;
      gap: 6px;
      align-items: center;
    }
    .sim-inspect-btn {
      height: 32px;
      padding: 0 11px;
      flex-shrink: 0;
      font-size: 12.5px;
    }
    .sim-inspect-card {
      display: flex;
      flex-direction: column;
      gap: 9px;
      padding: 11px 12px;
      border-radius: 10px;
      border: 1px solid var(--accent-border);
      background: color-mix(in srgb, var(--bg-surface-2) 86%, var(--accent-soft) 14%);
      box-shadow: var(--glass-specular);
    }
    .sim-inspect-card[hidden] {
      display: none !important;
    }
    .sim-inspect-card.is-loading {
      border-color: var(--border-hairline);
      background: var(--bg-surface-2);
    }
    .sim-inspect-card.is-error {
      border-color: rgba(248, 113, 113, 0.45);
      background: rgba(248, 113, 113, 0.08);
    }
    .sim-inspect-top {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
    }
    .sim-inspect-id {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      min-width: 0;
      flex: 1;
    }
    .sim-code-badge {
      display: inline-flex;
      align-items: center;
      height: 22px;
      padding: 0 8px;
      border-radius: 999px;
      font-size: 11.5px;
      font-weight: 600;
      letter-spacing: 0.01em;
      background: var(--accent-soft);
      border: 1px solid var(--accent-border);
      color: var(--accent-text);
      white-space: nowrap;
      flex-shrink: 0;
    }
    .sim-inspect-name {
      font-size: 13px;
      font-weight: 600;
      color: var(--text-primary);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .sim-inspect-pills {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      flex-shrink: 0;
    }
    .sim-meta-pill {
      display: inline-flex;
      align-items: center;
      height: 21px;
      padding: 0 7px;
      border-radius: 999px;
      font-size: 11.5px;
      font-variant-numeric: tabular-nums;
      background: var(--bg-canvas);
      border: 1px solid var(--border-hairline);
      color: var(--text-secondary);
      white-space: nowrap;
    }
    .sim-meta-pill.is-latency {
      color: var(--text-muted);
    }
    .sim-stats-grid {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 6px;
    }
    .sim-stat-tile {
      display: flex;
      flex-direction: column;
      gap: 2px;
      padding: 6px 8px;
      border-radius: 7px;
      background: var(--bg-canvas);
      border: 1px solid var(--border-hairline);
      min-width: 0;
    }
    .sim-stat-label {
      font-size: 10.5px;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      color: var(--text-muted);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .sim-stat-val {
      font-size: 13px;
      font-weight: 600;
      font-variant-numeric: tabular-nums;
      color: var(--text-primary);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .sim-stat-val.is-zero {
      color: var(--text-muted);
      font-weight: 500;
    }
    .sim-meta-strip {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 6px 14px;
      font-size: 12px;
      color: var(--text-secondary);
      font-variant-numeric: tabular-nums;
    }
    .sim-meta-kv {
      display: inline-flex;
      align-items: baseline;
      gap: 5px;
    }
    .sim-meta-k {
      color: var(--text-muted);
      font-size: 11.5px;
    }
    .sim-meta-v {
      color: var(--text-primary);
      font-weight: 500;
    }
    .sim-fields-wrap {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 4px;
    }
    .sim-fields-label {
      font-size: 11px;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      color: var(--text-muted);
      margin-right: 4px;
    }
    .sim-field-chip {
      padding: 1px 6px;
      border-radius: 5px;
      font-size: 11px;
      background: var(--bg-hover);
      border: 1px solid var(--border-hairline);
      color: var(--text-secondary);
      white-space: nowrap;
    }
    .sim-inspect-path {
      font-size: 11.5px;
      color: var(--text-muted);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .hdf5-fs-panel {
      display: flex;
      flex-direction: column;
      border: 1px solid var(--border-hairline);
      border-radius: 10px;
      background: var(--bg-canvas);
      overflow: hidden;
    }
    .hdf5-fs-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 7px 10px;
      border-bottom: 1px solid var(--border-hairline);
      background: var(--bg-hover);
      flex-wrap: wrap;
    }
    .hdf5-fs-title-wrap {
      display: inline-flex;
      align-items: center;
      gap: 7px;
      min-width: 0;
    }
    .hdf5-fs-title {
      font-size: 12.5px;
      font-weight: 600;
      color: var(--text-primary);
    }
    .hdf5-fs-count {
      font-size: 12px;
      color: var(--text-muted);
    }
    .hdf5-fs-toolbar {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      flex-wrap: wrap;
    }
    .hdf5-fs-pill {
      height: 26px;
      padding: 0 9px;
      border-radius: 6px;
      font-size: 12px;
      font-weight: 500;
      background: var(--bg-surface-2);
      border: 1px solid var(--border-hairline);
      color: var(--text-secondary);
      display: inline-flex;
      align-items: center;
      gap: 4px;
    }
    .hdf5-fs-pill:hover:not(:disabled) {
      border-color: var(--accent-border);
      background: var(--accent-soft);
      color: var(--accent-text);
    }
    .hdf5-fs-pill:disabled {
      opacity: 0.42;
      cursor: not-allowed;
    }
    .hdf5-fs-pathbar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 6px 10px;
      border-bottom: 1px solid var(--border-hairline);
      font-size: 12px;
      color: var(--text-muted);
      background: var(--bg-canvas);
    }
    .hdf5-fs-path-text {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      direction: ltr;
      text-align: left;
      flex: 1;
      min-width: 0;
      color: var(--text-secondary);
    }
    .hdf5-fs-list {
      max-height: 150px;
      min-height: 76px;
      overflow-y: auto;
      padding: 4px;
      display: flex;
      flex-direction: column;
      gap: 2px;
    }
    .hdf5-fs-row {
      width: 100%;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 7px 9px;
      border-radius: 6px;
      text-align: left;
      font-size: 13px;
      color: var(--text-primary);
      border: 1px solid transparent;
    }
    .hdf5-fs-row:hover {
      background: var(--bg-hover);
      border-color: var(--border-hairline);
    }
    .hdf5-fs-row.is-hdf5,
    .hdf5-fs-row.is-loadable {
      background: color-mix(in srgb, var(--accent-soft) 38%, transparent);
    }
    .hdf5-fs-row.is-hdf5:hover,
    .hdf5-fs-row.is-loadable:hover {
      background: var(--accent-soft);
      border-color: var(--accent-border);
    }
    .hdf5-fs-row.is-selected {
      background: var(--accent-soft);
      border-color: var(--accent-border);
    }
    .hdf5-fs-row-main {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      flex: 1;
      min-width: 0;
      padding: 0;
      margin: 0;
      background: transparent;
      border: none;
      color: inherit;
      font: inherit;
      text-align: left;
      cursor: pointer;
    }
    .hdf5-fs-row-main:focus-visible {
      outline: 2px solid var(--accent);
      outline-offset: 2px;
      border-radius: 4px;
    }
    .hdf5-fs-row-left {
      display: inline-flex;
      align-items: center;
      gap: 7px;
      min-width: 0;
      flex: 1;
    }
    .hdf5-fs-name {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .hdf5-fs-row.is-hdf5 .hdf5-fs-name,
    .hdf5-fs-row.is-loadable .hdf5-fs-name {
      color: var(--accent-text);
      font-weight: 500;
    }
    .hdf5-fs-row-right {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      flex-shrink: 0;
      font-size: 12px;
      color: var(--text-muted);
    }
    .hdf5-fs-size-badge {
      padding: 2px 7px;
      border-radius: 999px;
      font-size: 11.5px;
      font-variant-numeric: tabular-nums;
      background: var(--bg-surface-2);
      border: 1px solid var(--border-hairline);
      color: var(--text-secondary);
      white-space: nowrap;
    }
    .hdf5-fs-kind-badge {
      padding: 2px 7px;
      border-radius: 999px;
      font-size: 11px;
      font-weight: 600;
      background: var(--accent-soft);
      border: 1px solid var(--accent-border);
      color: var(--accent-text);
      white-space: nowrap;
    }
    .hdf5-fs-inline-btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      min-width: 24px;
      min-height: 24px;
      padding: 2px 7px;
      border-radius: 5px;
      font-size: 11.5px;
      font-weight: 500;
      background: var(--bg-surface-2);
      border: 1px solid var(--border-hairline);
      color: var(--text-secondary);
      white-space: nowrap;
      cursor: pointer;
    }
    .hdf5-fs-inline-btn:hover {
      border-color: var(--accent-border);
      color: var(--accent-text);
    }
    .hdf5-fs-empty {
      padding: 22px 12px;
      text-align: center;
      font-size: 12.5px;
      color: var(--text-muted);
    }
    [data-theme='light'] .sim-inspect-card {
      background: rgba(255, 255, 253, 0.96);
      border-color: rgba(17, 19, 24, 0.18);
    }
    [data-theme='light'] .sim-stat-tile,
    [data-theme='light'] .sim-meta-pill {
      background: rgba(244, 244, 239, 0.94);
      border-color: rgba(17, 19, 24, 0.14);
    }
    @media (max-width: 600px) {
      .sim-stats-grid {
        grid-template-columns: repeat(2, minmax(0, 1fr));
      }
    }
  `;
  document.head.appendChild(style);
}

export interface Hdf5ModalOptions {
  onOpenScalingExplorer?: (mode?: 'atlas' | 'supplementary') => void;
  onNotify?: (message: string, sub?: string) => void;
  onLoadSalsaSpectrum?: (event: TngLoadedSalsaEvent) => Promise<void> | void;
}

export class Hdf5Modal {
  private _focusTrap: ModalFocusTrap | null = null;
  private _unsubStore: (() => void) | null = null;
  private _unsubCatalog: (() => void) | null = null;
  private _unbindBackdrop: (() => void) | null = null;
  private destroyed = false;
  readonly el: HTMLElement;
  private readonly opts: Hdf5ModalOptions;
  private pathInput!: HTMLInputElement;
  private dropzone!: HTMLElement;
  private inspectCardEl!: HTMLElement;
  private regionDetailsEl!: HTMLDetailsElement;
  private regionSummaryBadgeEl!: HTMLElement;
  private regionRamHintEl!: HTMLElement;
  private regionRadiusInput!: HTMLInputElement;
  private regionCxInput!: HTMLInputElement;
  private regionCyInput!: HTMLInputElement;
  private regionCzInput!: HTMLInputElement;
  private feedbackEl!: HTMLElement;
  private fsCountEl!: HTMLElement;
  private fsShortcutsEl!: HTMLElement;
  private fsUpBtn!: HTMLButtonElement;
  private fsCurrentDirEl!: HTMLElement;
  private fsEntriesEl!: HTMLElement;
  private localPanelEl!: HTMLElement;
  private tngTab!: TngApiTab;
  private dreamsTab!: DreamsProjectTab;
  private activeTab: Hdf5ModalTabId = 'local';

  // Wave 29A Supplementary Catalog tab elements
  private catalogsPaneEl!: HTMLElement;
  private catPathInput!: HTMLInputElement;
  private catSnapInput!: HTMLInputElement;
  private catInspectCardEl!: HTMLElement;
  private catAttachedMetaEl!: HTMLElement;
  private catAttachedListEl!: HTMLElement;
  private catOpenExplorerBtn!: HTMLButtonElement;
  private catClearBtn!: HTMLButtonElement;
  private catFeedbackEl!: HTMLElement;
  private catJoinMode: 'left' | 'inner' = 'left';
  private catOverview: CatalogColumnsOverview | null = null;

  private currentDir: string | null = null;
  private parentDir: string | null = null;
  private selectedPath: string | null = null;
  private lastInspection: NormalizedInspection | null = null;
  private lastStreamingSummary: string | null = null;
  private lastLoadPath = '';
  private lastLoadWarnings: string[] = [];
  /** Files the typed centre and the radius belong to; '' for whichever is opened next. */
  private centerPath = '';
  private radiusPath = '';
  private loadPoll: ReturnType<typeof setInterval> | null = null;
  private budgetMode: 'auto' | '250k' | '1m' | '4m' | 'unlimited' = 'auto';
  private browseReqId = 0;
  private inspectReqId = 0;
  private openReqId = 0;
  private catInspectReqId = 0;
  private catRefreshReqId = 0;
  private catOpSeq = 0;
  private catOpInFlight = false;
  private browseAbortCtrl: AbortController | null = null;
  private inspectAbortCtrl: AbortController | null = null;
  private openAbortCtrl: AbortController | null = null;
  private focusRafId: number | null = null;
  private dndOverlayRafId: number | null = null;
  private openerEl: HTMLElement | null = null;
  private restoreFocusOnClose = true;

  constructor(opts: Hdf5ModalOptions = {}) {
    this.opts = opts;
    ensureBrowserStyles();
    this.el = document.createElement('div');
    this.el.className = 'modal-backdrop';
    this.el.setAttribute('aria-hidden', 'true');
    this.render();
    this.syncWindowDropOverlayCopy();

    this._unsubCatalog = subscribeCatalogOverview((overview) => {
      if (this.destroyed || !this.isOpen() || this.catOpInFlight) return;
      this.catOverview = isPlainRecord(overview) ? overview : null;
      this.renderAttachedCatalogs();
    });

    const syncOpenState = (open: boolean) => {
      if (this.destroyed) return;
      this.el.classList.toggle('open', open);
      this.el.setAttribute('aria-hidden', open ? 'false' : 'true');
      if (open) {
        this.applyActiveTabDom(this.activeTab);
        this.openerEl = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        this.restoreFocusOnClose = true;
        (this._focusTrap ??= new ModalFocusTrap(this.el, {
          onEscape: () => this.handleEscape(),
        })).activate({ focusFirst: false });
        this.feedbackEl.classList.remove('is-error');
        this.renderLoadFeedback();
        this.syncCenterInUse();
        void this.browseDir(this.currentDir ?? undefined);
        void this.refreshAttachedCatalogs();
        void this.tngTab.refreshMetadata();
        this.scheduleFocusActiveTabInput();
      } else {
        this._focusTrap?.deactivate({ restoreFocus: false });
        this.cancelPendingWork();
        this.tngTab.stopArchivePolling();
        this.tngTab.closeSalsaInfoPopover();
        this.dreamsTab.closeInfoPopover();
        const shouldRestore = this.restoreFocusOnClose;
        this.restoreFocusOnClose = true;
        const opener = this.openerEl;
        this.openerEl = null;
        if (shouldRestore && opener && document.contains(opener)) {
          opener.focus();
        }
      }
    };

    this._unsubStore = store.subscribe((state, changed) => {
      if (this.destroyed) return;
      const nextTab = normalizeTabId(state.hdf5ModalTab);
      if (changed.has('hdf5ModalTab') && nextTab !== this.activeTab) {
        this.activeTab = nextTab;
        if (state.hdf5ModalOpen && !changed.has('hdf5ModalOpen')) {
          this.setActiveTab(nextTab);
        } else {
          this.applyActiveTabDom(nextTab);
        }
      }
      if (changed.has('hdf5ModalOpen')) {
        syncOpenState(state.hdf5ModalOpen);
      }
    });

    if (store.get().hdf5ModalOpen) {
      this.activeTab = normalizeTabId(store.get().hdf5ModalTab);
      syncOpenState(true);
    }
  }

  private cancelFocusRaf(): void {
    if (this.focusRafId !== null) {
      cancelAnimationFrame(this.focusRafId);
      this.focusRafId = null;
    }
  }

  private scheduleFocusActiveTabInput(): void {
    this.cancelFocusRaf();
    if (typeof requestAnimationFrame !== 'function') return;
    this.focusRafId = requestAnimationFrame(() => {
      this.focusRafId = null;
      if (this.destroyed || !this.isOpen()) return;
      this.focusActiveTabInput();
    });
  }

  private resetLoadingCardsOnCancel(): void {
    if (this.inspectCardEl.dataset.inspectState === 'loading') {
      this.inspectCardEl.hidden = true;
      this.inspectCardEl.dataset.inspectState = 'idle';
      this.inspectCardEl.classList.remove('is-loading', 'is-error');
      this.inspectCardEl.innerHTML = '';
    }
    if (this.catInspectCardEl.dataset.inspectState === 'loading') {
      this.catInspectCardEl.hidden = true;
      this.catInspectCardEl.dataset.inspectState = 'idle';
      this.catInspectCardEl.classList.remove('is-loading', 'is-error');
      this.catInspectCardEl.innerHTML = '';
    }
    if (this.catOpInFlight) {
      this.catOpInFlight = false;
      this.catFeedbackEl.classList.remove('is-error');
      this.catFeedbackEl.textContent = '';
    }
  }

  private cancelPendingWork(): void {
    this.cancelFocusRaf();
    this.browseAbortCtrl?.abort();
    this.browseAbortCtrl = null;
    this.inspectAbortCtrl?.abort();
    this.inspectAbortCtrl = null;
    if (this.openAbortCtrl) {
      // The server stops reading when the request goes away.
      this.openAbortCtrl.abort();
      this.openAbortCtrl = null;
      this.stopLoadPoll();
      this.feedbackEl.textContent = '';
    }
    this.browseReqId += 1;
    this.inspectReqId += 1;
    this.openReqId += 1;
    this.catInspectReqId += 1;
    this.catRefreshReqId += 1;
    this.catOpSeq += 1;
    this.resetLoadingCardsOnCancel();
  }

  open(tab?: Hdf5ModalTabId): void {
    if (this.destroyed) return;
    const normalizedTab = tab ? normalizeTabId(tab) : undefined;
    const wasOpen = store.get().hdf5ModalOpen;
    if (normalizedTab) {
      this.activeTab = normalizedTab;
      this.applyActiveTabDom(normalizedTab);
    }
    if (!wasOpen) {
      store.patch({
        hdf5ModalOpen: true,
        ...(normalizedTab ? { hdf5ModalTab: normalizedTab } : {}),
      });
    } else {
      this.setActiveTab(normalizedTab ?? this.activeTab);
    }
  }

  private handleEscape(): void {
    if (this.destroyed) return;
    if (hasOpenModalOverlay(this.el)) {
      return;
    }
    if (this.activeTab === 'dreams' && this.dreamsTab.dismissInfoPopover()) {
      return;
    }
    if (this.activeTab === 'tng' && this.tngTab.dismissSalsaInfoPopover()) {
      return;
    }
    this.close();
  }

  close(opts?: { silent?: boolean }): void {
    if (this.destroyed) return;
    this.restoreFocusOnClose = !opts?.silent;
    this.cancelPendingWork();
    this._focusTrap?.deactivate({ restoreFocus: false });
    if (!store.get().hdf5ModalOpen) return;
    if (!opts?.silent) uisfx.play('popover-close');
    store.patch({ hdf5ModalOpen: false });
  }

  isOpen(): boolean {
    return !this.destroyed && store.get().hdf5ModalOpen;
  }

  private applyActiveTabDom(tab: Hdf5ModalTabId): void {
    this.activeTab = tab;
    this.localPanelEl.hidden = tab !== 'local';
    this.tngTab.el.hidden = tab !== 'tng';
    this.catalogsPaneEl.hidden = tab !== 'catalogs';
    this.dreamsTab.el.hidden = tab !== 'dreams';
    if (tab !== 'tng') this.tngTab.closeSalsaInfoPopover();
    if (tab !== 'dreams') this.dreamsTab.closeInfoPopover();
    syncRovingTablistState(Array.from(this.el.querySelectorAll<HTMLButtonElement>('[data-sim-tab]')), (btn) => btn.dataset.simTab === tab);
    this.el.querySelectorAll<HTMLButtonElement>('[data-sim-tab]').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.simTab === tab);
    });
  }

  private focusActiveTabInput(): void {
    if (this.activeTab === 'catalogs') {
      this.catPathInput.focus();
    } else if (this.activeTab === 'tng') {
      this.tngTab.focusPrimaryInput();
    } else if (this.activeTab === 'dreams') {
      this.dreamsTab.focusPrimaryInput();
    } else {
      this.pathInput.focus();
    }
  }

  setActiveTab(tab: Hdf5ModalTabId): void {
    if (this.destroyed) return;
    const normalized = normalizeTabId(tab);
    this.applyActiveTabDom(normalized);
    if (store.get().hdf5ModalTab !== normalized) {
      store.patch({ hdf5ModalTab: normalized });
    }
    if (normalized === 'catalogs') {
      void this.refreshAttachedCatalogs();
    } else if (normalized === 'tng') {
      void this.tngTab.refreshMetadata();
    }
    this.scheduleFocusActiveTabInput();
  }

  private syncWindowDropOverlayCopy(): void {
    if (typeof document === 'undefined' || typeof requestAnimationFrame !== 'function') return;
    const apply = () => {
      this.dndOverlayRafId = null;
      if (this.destroyed) return;
      const overlay = document.querySelector<HTMLElement>('[data-slot="window-dnd-overlay"]');
      if (!overlay) return;
      overlay.setAttribute(
        'aria-label',
        'Drop simulation snapshot or 3D cube (.hdf5, .h5, .fits, .fit, .npz)',
      );
      const titleEl = overlay.querySelector<HTMLElement>('.cgs-dnd-title');
      if (titleEl) {
        titleEl.textContent = 'Drop .hdf5, .h5, .fits, .fit, or .npz Simulation to Load';
      }
      const subEl = overlay.querySelector<HTMLElement>('.cgs-dnd-sub');
      if (subEl) {
        subEl.textContent =
          'Streams snapshots, multi-file snapdirs, cutouts, FITS 3D cubes, and NPZ volumes into the Rust KD-tree & CLOUDY engine';
      }
    };
    this.dndOverlayRafId = requestAnimationFrame(apply);
  }

  private render(): void {
    this.el.innerHTML = `
      <div class="palette-card sim-modal-card" role="dialog" aria-modal="true" aria-labelledby="sim-modal-title" tabindex="-1" data-sim-modal="true">
        <div class="sim-modal-head">
          <div>
            <div id="sim-modal-title" class="sim-modal-title">Open Simulation &amp; Catalogs</div>
            <div class="sim-modal-sub">
              Snapshots, multi-file snapdirs, FITS 3D cubes, direct TNG Web API &amp; supplementary catalogs
            </div>
          </div>
          <button type="button" class="icon-btn" data-action="close" aria-label="Close">${iconSvg('close', 14)}</button>
        </div>

        <div class="sim-modal-tabs" role="tablist" aria-label="Simulation or catalog source">
          <button
            type="button"
            class="sim-modal-tab is-active"
            id="sim-tab-local"
            role="tab"
            tabindex="0"
            aria-selected="true"
            aria-controls="sim-panel-local"
            data-sim-tab="local"
          >
            ${renderShellGlassIcon('status-fits', 15)}
            <span>Local Files</span>
          </button>
          <button
            type="button"
            class="sim-modal-tab"
            id="sim-tab-tng"
            role="tab"
            tabindex="-1"
            aria-selected="false"
            aria-controls="sim-panel-tng"
            data-sim-tab="tng"
          >
            ${renderShellGlassIcon('status-sync', 15)}
            <span>Fetch from TNG API</span>
          </button>
          <button
            type="button"
            class="sim-modal-tab"
            id="sim-tab-catalogs"
            role="tab"
            tabindex="-1"
            aria-selected="false"
            aria-controls="sim-panel-catalogs"
            data-sim-tab="catalogs"
          >
            ${renderShellGlassIcon('rail-layers', 15)}
            <span>Supplementary Catalogs</span>
          </button>
          <button
            type="button"
            class="sim-modal-tab"
            id="sim-tab-dreams"
            role="tab"
            tabindex="-1"
            aria-selected="false"
            aria-controls="sim-panel-dreams"
            data-sim-tab="dreams"
          >
            ${renderShellGlassIcon('status-orbit', 15)}
            <span>DREAMS</span>
          </button>
        </div>

        <div class="sim-local-panel" id="sim-panel-local" role="tabpanel" aria-labelledby="sim-tab-local" data-sim-panel="local">
        <div class="hdf5-dropzone" style="padding:11px 14px;" data-slot="dropzone">
          <div style="font-size:13px;font-weight:500;color:var(--text-primary);margin-bottom:3px;">Drop a simulation file or snapdir (.hdf5, .h5, .fits, .fit, .npz)</div>
          <div style="font-size:12px;color:var(--text-muted);">Supports IllustrisTNG, FIRE-2, SIMBA, EAGLE, SWIFT, Auriga, Enzo/FOGGIE, Athena++, and FITS 3D cubes</div>
        </div>

        <div class="sim-path-row">
          <input
            type="text"
            class="studio-input mono"
            style="height:32px;flex:1;min-width:0;"
            data-slot="path-input"
            aria-label="Simulation file or snapshot directory path"
            placeholder="/scratch/.../snapdir_600 or cutout.hdf5 or cube.fits"
          />
          <button type="button" class="mini-pill-btn sim-inspect-btn" data-action="inspect-path" data-tooltip="Inspect simulation header, shards, and particle counts">Inspect</button>
          <button type="button" class="primary-btn" style="height:32px;padding:0 14px;flex-shrink:0;" data-action="submit-path">Open Simulation</button>
        </div>

        <div class="sim-inspect-card" data-sim-inspect-card="true" data-inspect-state="idle" hidden></div>

        <details class="sim-region-details" data-slot="region-budget-details">
          <summary class="sim-region-summary" data-slot="region-budget-summary">
            <span class="sim-region-summary-left">
              <span class="sim-region-caret" aria-hidden="true">▸</span>
              <span>Region &amp; Memory Budget</span>
            </span>
            <span class="sim-region-summary-badge mono" data-slot="region-summary-badge">Full Cutout, Auto</span>
          </summary>
          <div class="sim-region-body">
            <div class="sim-region-hint" data-slot="region-ram-hint" hidden></div>
            <div class="sim-region-section">
              <span class="sim-region-label">Region Preset</span>
              <div class="sim-region-pills" role="group" aria-label="Region crop presets" data-slot="region-presets">
                <button type="button" class="sim-region-pill is-active" data-region-preset="full" data-radius="" aria-pressed="true">Full Cutout</button>
                <button type="button" class="sim-region-pill" data-region-preset="halo-250" data-radius="250" aria-pressed="false">250 kpc Halo</button>
                <button type="button" class="sim-region-pill" data-region-preset="cgm-500" data-radius="500" aria-pressed="false">500 kpc CGM</button>
                <button type="button" class="sim-region-pill" data-region-preset="cluster-2000" data-radius="2000" aria-pressed="false">2 Mpc Cluster</button>
              </div>
            </div>
            <div class="sim-region-inputs-row">
              <label class="sim-region-field">
                <span class="sim-region-label">Radius (kpc)</span>
                <input
                  type="number"
                  class="studio-input mono sim-region-num"
                  data-slot="region-radius"
                  min="0"
                  step="any"
                  placeholder="Full"
                  aria-label="Crop radius in kpc"
                />
              </label>
              <div class="sim-region-field">
                <span class="sim-region-label">Center (x, y, z kpc) <span class="sim-region-subhint">blank = automatic</span></span>
                <div class="sim-region-xyz">
                  <input type="number" class="studio-input mono sim-region-num" data-slot="region-cx" step="any" placeholder="X" aria-label="Center X in kpc" />
                  <input type="number" class="studio-input mono sim-region-num" data-slot="region-cy" step="any" placeholder="Y" aria-label="Center Y in kpc" />
                  <input type="number" class="studio-input mono sim-region-num" data-slot="region-cz" step="any" placeholder="Z" aria-label="Center Z in kpc" />
                </div>
              </div>
            </div>
            <div class="sim-region-section">
              <span class="sim-region-label">Cell Budget</span>
              <div class="sim-region-pills" role="group" aria-label="Cell memory budget" data-slot="budget-presets">
                <button type="button" class="sim-region-pill is-active" data-budget-preset="auto" aria-pressed="true">Auto</button>
                <button type="button" class="sim-region-pill" data-budget-preset="250k" aria-pressed="false">250k</button>
                <button type="button" class="sim-region-pill" data-budget-preset="1m" aria-pressed="false">1M</button>
                <button type="button" class="sim-region-pill" data-budget-preset="4m" aria-pressed="false">4M</button>
                <button type="button" class="sim-region-pill" data-budget-preset="unlimited" aria-pressed="false">Unlimited</button>
              </div>
            </div>
          </div>
        </details>

        <div class="hdf5-fs-panel" data-slot="fs-browser" aria-label="Browse Local Files">
          <div class="hdf5-fs-header">
            <div class="hdf5-fs-title-wrap">
              <span class="hdf5-fs-title">Browse Local Simulations</span>
              <span class="mono hdf5-fs-count" data-slot="fs-count">Scanning…</span>
            </div>
            <div class="hdf5-fs-toolbar">
              <span class="hdf5-fs-toolbar" data-slot="fs-shortcuts"></span>
              <button
                type="button"
                class="hdf5-fs-pill"
                data-action="fs-up"
                data-tooltip="Go to parent directory"
                disabled
              >↑ Up</button>
              <button
                type="button"
                class="hdf5-fs-pill"
                data-action="fs-refresh"
                data-tooltip="Refresh directory listing"
                aria-label="Refresh directory listing"
              >${iconSvg('refresh', 13)}</button>
            </div>
          </div>
          <div class="hdf5-fs-pathbar">
            <span class="mono hdf5-fs-path-text" data-slot="fs-current-dir">…</span>
          </div>
          <div class="hdf5-fs-list" data-slot="fs-entries" role="list" aria-label="Local directories, snapdirs, HDF5, FITS, and NPZ files">
            ${renderSkeletonCardStack({
              label: 'Scanning local simulations',
              cards: [
                { titleWidth: 46, lineWidths: [74], compact: true },
                { titleWidth: 38, lineWidths: [66], compact: true },
                { titleWidth: 54, lineWidths: [60], compact: true },
              ],
            })}
          </div>
        </div>

        <div style="display:flex;gap:6px;flex-wrap:wrap;">
          <button type="button" class="mini-pill-btn" style="height:28px;flex:1;" data-action="preset-galaxy">Benchmark: TNG50-1 Galaxy Halo</button>
          <button type="button" class="mini-pill-btn" style="height:28px;flex:1;" data-action="preset-cluster">Benchmark: TNG-Cluster ICM Core</button>
        </div>
        <div class="mono hdf5-feedback is-pinned" data-slot="feedback" role="status" aria-live="polite"></div>
        </div>

        <div data-slot="tng-tab-host"></div>
        <div data-slot="dreams-tab-host"></div>

        <div class="sim-pane" id="sim-panel-catalogs" role="tabpanel" aria-labelledby="sim-tab-catalogs" data-sim-pane="catalogs" hidden>
          <div class="cat-intro-note">
            Auto-detect &amp; hash-join IllustrisTNG supplementary HDF5 catalogs (stellar_circs, hih2_galaxy, stellar_assembly, sfr_catalog, disperse, fof_subhalo_tab_*), CAESAR/SIMBA, FIRE-2, EAGLE, or CSV/TSV tables by SubfindID / GroupID.
          </div>

          <div class="sim-path-row">
            <input
              type="text"
              class="studio-input mono"
              style="height:32px;flex:1;min-width:0;"
              data-slot="cat-path-input"
              aria-label="Supplementary catalog HDF5, CSV, or folder path"
              placeholder="/path/to/stellar_circs.hdf5 or /folder/of/tng_catalogs or simba.csv"
            />
            <button type="button" class="mini-pill-btn sim-inspect-btn" data-action="cat-inspect" data-tooltip="Inspect HDF5/CSV catalog family, snapshots, and columns">Inspect</button>
            <button type="button" class="primary-btn" style="height:32px;padding:0 13px;flex-shrink:0;" data-action="cat-attach">Attach &amp; Join</button>
          </div>

          <div class="cat-options-row">
            <div class="cat-options-left">
              <label class="cat-inline-field">
                <span>Snapshot</span>
                <input
                  type="number"
                  class="studio-input mono cat-snap-input"
                  data-slot="cat-snapshot-input"
                  min="0"
                  max="1000"
                  placeholder="Auto (99)"
                  aria-label="Optional snapshot number"
                />
              </label>
              <div class="cat-join-seg" role="group" aria-label="Multi-catalog join mode">
                <button type="button" class="cat-join-pill is-active" data-cat-join-mode="left" aria-pressed="true">Left Join</button>
                <button type="button" class="cat-join-pill" data-cat-join-mode="inner" aria-pressed="false">Inner Join</button>
              </div>
            </div>
            <button type="button" class="cat-demo-btn" data-action="cat-load-demo" data-tooltip="Load 500-subhalo TNG50-1 Snap 99 joined supplementary bundle (stellar_circs + hih2_galaxy + stellar_assembly + disperse)">
              ${iconSvg('scatter', 13)}
              <span>Load Demo TNG50 Supplementary Bundle</span>
            </button>
          </div>

          <div class="sim-inspect-card" data-slot="cat-inspect-card" data-inspect-state="idle" hidden></div>

          <div class="cat-attached-panel" data-slot="cat-attached-panel">
            <div class="cat-attached-head">
              <div class="hdf5-fs-title-wrap">
                <span class="cat-attached-title">Attached Session Catalogs</span>
                <span class="cat-attached-meta mono" data-slot="cat-attached-meta">None loaded</span>
              </div>
              <div class="cat-attached-actions">
                <button type="button" class="mini-pill-btn" style="height:26px;padding:0 9px;font-size:12px;" data-action="cat-clear" disabled>Clear</button>
                <button type="button" class="primary-btn" style="height:26px;padding:0 11px;font-size:12px;" data-action="cat-open-explorer" disabled>Open in Scaling Explorer</button>
              </div>
            </div>
            <div class="cat-attached-list" data-slot="cat-attached-list">
              <div class="hdf5-fs-empty">No supplementary catalogs attached yet. Enter a local path above or click "Load Demo TNG50 Supplementary Bundle".</div>
            </div>
          </div>

          <div class="mono hdf5-feedback" data-slot="cat-feedback" role="status" aria-live="polite"></div>
        </div>
      </div>
    `;

    this.localPanelEl = this.el.querySelector('[data-sim-panel="local"]')!;
    this.tngTab = new TngApiTab({
      onOpenCutout: (payload) => this.openTngCutout(payload),
      onLoadSalsaSpectrum: async (event) => {
        if (this.opts.onLoadSalsaSpectrum) {
          await this.opts.onLoadSalsaSpectrum(event);
        }
      },
    });
    this.tngTab.el.id = 'sim-panel-tng';
    this.tngTab.el.setAttribute('role', 'tabpanel');
    this.tngTab.el.setAttribute('aria-labelledby', 'sim-tab-tng');
    const tngHost = this.el.querySelector('[data-slot="tng-tab-host"]');
    tngHost?.replaceWith(this.tngTab.el);

    this.dreamsTab = new DreamsProjectTab({
      onOpenLocalDestination: (localPath) => {
        this.pathInput.value = localPath;
        this.setActiveTab('local');
        void this.browseDir(localPath);
      },
      onShowHosted: () => {
        this.close();
        if (store.get().activeScale !== 'CGM') store.selectObject(NATIVE_BENCHMARK_GALAXY);
        store.patch({ suiteFilter: 'ALL', searchQuery: 'DREAMS' });
      },
      onBrowseLocalFiles: (localPath) => {
        this.pathInput.value = localPath ?? '';
        this.setActiveTab('local');
        void this.browseDir(localPath || this.currentDir || undefined);
      },
    });
    this.dreamsTab.el.id = 'sim-panel-dreams';
    this.dreamsTab.el.setAttribute('role', 'tabpanel');
    this.dreamsTab.el.setAttribute('aria-labelledby', 'sim-tab-dreams');
    const dreamsHost = this.el.querySelector('[data-slot="dreams-tab-host"]');
    dreamsHost?.replaceWith(this.dreamsTab.el);

    this.pathInput = this.el.querySelector('[data-slot="path-input"]')!;
    this.dropzone = this.el.querySelector('[data-slot="dropzone"]')!;
    this.inspectCardEl = this.el.querySelector('[data-sim-inspect-card]')!;
    this.regionDetailsEl = this.el.querySelector('[data-slot="region-budget-details"]')!;
    this.regionSummaryBadgeEl = this.el.querySelector('[data-slot="region-summary-badge"]')!;
    this.regionRamHintEl = this.el.querySelector('[data-slot="region-ram-hint"]')!;
    this.regionRadiusInput = this.el.querySelector('[data-slot="region-radius"]')!;
    this.regionCxInput = this.el.querySelector('[data-slot="region-cx"]')!;
    this.regionCyInput = this.el.querySelector('[data-slot="region-cy"]')!;
    this.regionCzInput = this.el.querySelector('[data-slot="region-cz"]')!;
    this.feedbackEl = this.el.querySelector('[data-slot="feedback"]')!;
    this.fsCountEl = this.el.querySelector('[data-slot="fs-count"]')!;
    this.fsShortcutsEl = this.el.querySelector('[data-slot="fs-shortcuts"]')!;
    this.fsUpBtn = this.el.querySelector('[data-action="fs-up"]')!;
    this.fsCurrentDirEl = this.el.querySelector('[data-slot="fs-current-dir"]')!;
    this.fsEntriesEl = this.el.querySelector('[data-slot="fs-entries"]')!;

    this.catalogsPaneEl = this.el.querySelector('[data-sim-pane="catalogs"]')!;
    this.catPathInput = this.el.querySelector('[data-slot="cat-path-input"]')!;
    this.catSnapInput = this.el.querySelector('[data-slot="cat-snapshot-input"]')!;
    this.catInspectCardEl = this.el.querySelector('[data-slot="cat-inspect-card"]')!;
    this.catAttachedMetaEl = this.el.querySelector('[data-slot="cat-attached-meta"]')!;
    this.catAttachedListEl = this.el.querySelector('[data-slot="cat-attached-list"]')!;
    this.catOpenExplorerBtn = this.el.querySelector('[data-action="cat-open-explorer"]')!;
    this.catClearBtn = this.el.querySelector('[data-action="cat-clear"]')!;
    this.catFeedbackEl = this.el.querySelector('[data-slot="cat-feedback"]')!;

    bindRovingTablist(this.el.querySelector<HTMLElement>('.sim-modal-tabs[role="tablist"]'));
    this.el.querySelectorAll<HTMLButtonElement>('[data-sim-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (this.destroyed) return;
        const raw = btn.dataset.simTab;
        const next: 'local' | 'tng' | 'catalogs' | 'dreams' =
          raw === 'catalogs'
            ? 'catalogs'
            : raw === 'tng'
              ? 'tng'
              : raw === 'dreams'
                ? 'dreams'
                : 'local';
        uisfx.play('click');
        this.setActiveTab(next);
      });
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-cat-join-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (this.destroyed) return;
        const mode = btn.dataset.catJoinMode === 'inner' ? 'inner' : 'left';
        this.catJoinMode = mode;
        uisfx.play('click');
        this.el.querySelectorAll<HTMLButtonElement>('[data-cat-join-mode]').forEach((b) => {
          const active = b.dataset.catJoinMode === mode;
          b.classList.toggle('is-active', active);
          b.setAttribute('aria-pressed', String(active));
        });
      });
    });

    this.el.querySelector('[data-action="cat-inspect"]')?.addEventListener('click', () => {
      if (this.destroyed) return;
      const p = this.catPathInput.value.trim();
      if (!p) {
        this.catFeedbackEl.classList.add('is-error');
        this.catFeedbackEl.textContent = 'Enter a catalog HDF5, CSV, or folder path to inspect.';
        return;
      }
      uisfx.play('click');
      void this.inspectCatalogInput(p);
    });

    this.el.querySelector('[data-action="cat-attach"]')?.addEventListener('click', () => {
      if (this.destroyed) return;
      const p = this.catPathInput.value.trim();
      if (!p) {
        this.catFeedbackEl.classList.add('is-error');
        this.catFeedbackEl.textContent = 'Enter a catalog HDF5, CSV, or folder path to attach.';
        return;
      }
      uisfx.play('select');
      void this.attachCatalogPath(p);
    });

    this.catPathInput.addEventListener('keydown', (e) => {
      if (this.destroyed) return;
      if (e.key === 'Enter') {
        const p = this.catPathInput.value.trim();
        if (!p) return;
        uisfx.play('select');
        void this.attachCatalogPath(p);
      } else if (e.key === 'Escape') {
        consumeEscapeEvent(e);
        this.handleEscape();
      }
    });

    this.el.querySelector('[data-action="cat-load-demo"]')?.addEventListener('click', () => {
      if (this.destroyed) return;
      uisfx.play('select');
      void this.loadDemoTngBundle();
    });

    this.catClearBtn.addEventListener('click', () => {
      if (this.destroyed) return;
      uisfx.play('click');
      void this.clearAllCatalogs();
    });

    this.catOpenExplorerBtn.addEventListener('click', () => {
      if (this.destroyed) return;
      uisfx.play('select');
      this.close({ silent: true });
      this.opts.onOpenScalingExplorer?.('supplementary');
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-region-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (this.destroyed) return;
        uisfx.play('click');
        const radiusStr = btn.dataset.radius ?? '';
        this.regionRadiusInput.value = radiusStr;
        this.radiusPath = '';
        this.syncRegionPresetPills();
        this.updateRegionSummaryBadge();
      });
    });

    this.regionRadiusInput.addEventListener('input', () => {
      if (this.destroyed) return;
      this.radiusPath = '';
      this.syncRegionPresetPills();
      this.updateRegionSummaryBadge();
    });

    for (const inp of [this.regionCxInput, this.regionCyInput, this.regionCzInput]) {
      inp.addEventListener('input', () => {
        if (this.destroyed) return;
        this.centerPath = this.pathInput.value.trim();
        this.updateRegionSummaryBadge();
      });
    }

    this.el.querySelectorAll<HTMLButtonElement>('[data-budget-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (this.destroyed) return;
        uisfx.play('click');
        const mode = (btn.dataset.budgetPreset ?? 'auto') as
          | 'auto'
          | '250k'
          | '1m'
          | '4m'
          | 'unlimited';
        this.budgetMode = mode;
        this.el.querySelectorAll<HTMLButtonElement>('[data-budget-preset]').forEach((b) => {
          const active = b.dataset.budgetPreset === mode;
          b.classList.toggle('is-active', active);
          b.setAttribute('aria-pressed', String(active));
        });
        this.updateRegionSummaryBadge();
      });
    });

    this._unbindBackdrop = bindBackdropClickGuard(this.el, () => {
      if (this.destroyed) return;
      this.close();
    });

    this.el.querySelector('[data-action="close"]')?.addEventListener('click', () => {
      if (this.destroyed) return;
      this.close();
    });

    this.el.querySelector('[data-action="inspect-path"]')?.addEventListener('click', () => {
      if (this.destroyed) return;
      const p = this.pathInput.value.trim();
      if (!p) {
        this.feedbackEl.classList.add('is-error');
        this.feedbackEl.textContent = 'Enter a simulation file or snapshot directory path to inspect.';
        return;
      }
      uisfx.play('click');
      void this.inspectPath(p);
    });

    this.el.querySelector('[data-action="submit-path"]')?.addEventListener('click', () => {
      if (this.destroyed) return;
      const p = this.pathInput.value.trim();
      if (!p) {
        this.feedbackEl.classList.add('is-error');
        this.feedbackEl.textContent = 'Enter a simulation file or snapshot directory path to open.';
        return;
      }
      uisfx.play('select');
      void this.openPath(p);
    });

    this.fsUpBtn.addEventListener('click', () => {
      if (this.destroyed || !this.parentDir) return;
      uisfx.play('click');
      void this.browseDir(this.parentDir);
    });

    this.el.querySelector('[data-action="fs-refresh"]')?.addEventListener('click', () => {
      if (this.destroyed) return;
      uisfx.play('click');
      void this.browseDir(this.currentDir ?? undefined);
    });

    this.pathInput.addEventListener('keydown', (e) => {
      if (this.destroyed) return;
      if (e.key === 'Enter') {
        const p = this.pathInput.value.trim();
        if (!p) return;
        uisfx.play('select');
        void this.openPath(p);
      } else if (e.key === 'Escape') {
        consumeEscapeEvent(e);
        this.handleEscape();
      }
    });

    this.el.querySelector('[data-action="preset-galaxy"]')?.addEventListener('click', () => {
      if (this.destroyed) return;
      uisfx.play('select');
      this.selectBenchmark(NATIVE_BENCHMARK_GALAXY);
    });

    this.el.querySelector('[data-action="preset-cluster"]')?.addEventListener('click', () => {
      if (this.destroyed) return;
      uisfx.play('select');
      this.selectBenchmark(NATIVE_BENCHMARK_CLUSTER);
    });

    this.dropzone.addEventListener('dragover', (e) => {
      if (this.destroyed) return;
      e.preventDefault();
      e.stopPropagation();
      this.dropzone.classList.add('dragover');
    });
    this.dropzone.addEventListener('dragleave', () => {
      if (this.destroyed) return;
      this.dropzone.classList.remove('dragover');
    });
    this.dropzone.addEventListener('drop', (e) => {
      if (this.destroyed) return;
      e.preventDefault();
      e.stopPropagation();
      this.dropzone.classList.remove('dragover');
      const file = e.dataTransfer?.files?.[0];
      if (!file) return;
      const maybeNativePath = (file as File & { path?: unknown }).path;
      const target =
        typeof maybeNativePath === 'string' && maybeNativePath.trim().length > 0
          ? maybeNativePath.trim()
          : typeof file.name === 'string'
            ? file.name.trim()
            : '';
      const valid = validateLocalPath(target);
      if (!valid.ok) {
        this.feedbackEl.classList.add('is-error');
        this.feedbackEl.textContent = valid.error;
        return;
      }
      uisfx.play('select');
      this.pathInput.value = valid.path;
      const isSupportedTarget =
        SUPPORTED_EXT_RE.test(valid.path) || /^info_\d+\.txt$/i.test(basenameOf(valid.path));
      if (!isSupportedTarget && !valid.path.includes('/') && !valid.path.includes('\\')) {
        this.feedbackEl.classList.add('is-error');
        this.feedbackEl.textContent = 'Unsupported format. Drop .hdf5, .h5, .fits, .fit, or .npz.';
        return;
      }
      if (valid.path.startsWith('/') || /^[A-Za-z]:[\\/]/.test(valid.path)) {
        void this.inspectPath(valid.path);
      } else {
        this.feedbackEl.classList.remove('is-error');
        this.feedbackEl.textContent = `Dropped "${file.name}" — select it in Browse Local Simulations below or prepend its folder path above.`;
      }
    });
  }

  private async browseDir(dir?: string): Promise<void> {
    if (this.destroyed) return;
    if (dir !== undefined) {
      const checked = validateLocalPath(dir);
      if (!checked.ok) {
        this.fsCountEl.textContent = 'Unavailable';
        this.fsEntriesEl.innerHTML = '';
        const empty = document.createElement('div');
        empty.className = 'hdf5-fs-empty';
        empty.setAttribute('role', 'status');
        empty.textContent = checked.error;
        this.fsEntriesEl.appendChild(empty);
        return;
      }
      dir = checked.path;
    }

    this.browseAbortCtrl?.abort();
    const ctrl = new AbortController();
    this.browseAbortCtrl = ctrl;
    const reqId = ++this.browseReqId;
    const isCurrent = () => !this.destroyed && reqId === this.browseReqId && !ctrl.signal.aborted;

    this.fsCountEl.textContent = 'Scanning…';
    if (!this.fsEntriesEl.querySelector('.hdf5-fs-row') || (dir && dir !== this.currentDir)) {
      this.fsEntriesEl.innerHTML = renderSkeletonCardStack({
        label: 'Scanning local simulations',
        cards: [
          { titleWidth: 46, lineWidths: [74], compact: true },
          { titleWidth: 38, lineWidths: [66], compact: true },
          { titleWidth: 54, lineWidths: [60], compact: true },
        ],
      });
    }
    const query = dir ? `?dir=${encodeURIComponent(dir)}` : '';

    try {
      const res = await fetch(`${API_BASE}/api/fs/list${query}`, { signal: ctrl.signal });
      if (!isCurrent()) return;
      if (!res.ok) {
        let detail = `HTTP ${res.status}`;
        try {
          const errJson: unknown = await res.json();
          if (isPlainRecord(errJson) && typeof errJson.error === 'string' && errJson.error.trim()) {
            detail = errJson.error;
          }
        } catch {
          // ignore parse failure
        }
        this.fsCountEl.textContent = 'Unavailable';
        this.fsEntriesEl.innerHTML = '';
        const empty = document.createElement('div');
        empty.className = 'hdf5-fs-empty';
        empty.setAttribute('role', 'status');
        empty.textContent = `Could not browse directory (${detail}). Enter a path manually above.`;
        this.fsEntriesEl.appendChild(empty);
        return;
      }

      const data: unknown = await res.json();
      if (!isCurrent()) return;
      if (!isPlainRecord(data)) {
        this.fsCountEl.textContent = 'Unavailable';
        this.fsEntriesEl.innerHTML = '';
        const empty = document.createElement('div');
        empty.className = 'hdf5-fs-empty';
        empty.setAttribute('role', 'status');
        empty.textContent = 'Received malformed directory listing from server.';
        this.fsEntriesEl.appendChild(empty);
        return;
      }

      const parsed = data as unknown as FsListResponse;
      const currentDir = typeof parsed.current_dir === 'string' ? parsed.current_dir : (dir ?? '');
      const parentDir = typeof parsed.parent_dir === 'string' && parsed.parent_dir.length > 0
        ? parsed.parent_dir
        : null;
      const entries = Array.isArray(parsed.entries)
        ? parsed.entries.filter(
            (e): e is FsEntry =>
              isPlainRecord(e) && typeof e.name === 'string' && typeof e.path === 'string',
          )
        : [];

      this.currentDir = currentDir;
      this.parentDir = parentDir;
      this.fsCurrentDirEl.textContent = currentDir;
      this.fsCurrentDirEl.dataset.tooltip = currentDir;
      this.fsUpBtn.disabled = !this.parentDir;

      this.renderShortcuts(parsed);
      this.renderEntries(entries);
    } catch (err) {
      if (isAbortError(err) || !isCurrent()) return;
      this.fsCountEl.textContent = 'Offline';
      this.fsEntriesEl.innerHTML = '';
      const empty = document.createElement('div');
      empty.className = 'hdf5-fs-empty';
      empty.setAttribute('role', 'status');
      empty.textContent = 'Local filesystem browser requires cgs-server. Enter a path, or use a benchmark button below to load the hosted copy.';
      this.fsEntriesEl.appendChild(empty);
    } finally {
      if (this.browseAbortCtrl === ctrl) {
        this.browseAbortCtrl = null;
      }
    }
  }

  private renderShortcuts(data: FsListResponse): void {
    const shortcuts: FsShortcut[] = Array.isArray(data.shortcuts)
      ? data.shortcuts.filter(
          (sc): sc is FsShortcut =>
            isPlainRecord(sc) && typeof sc.label === 'string' && typeof sc.path === 'string' && sc.path.trim().length > 0,
        )
      : [];
    if (shortcuts.length === 0 && typeof data.home_dir === 'string' && data.home_dir.trim().length > 0) {
      shortcuts.push({ label: 'Home', path: data.home_dir });
    }

    this.fsShortcutsEl.innerHTML = '';
    for (const sc of shortcuts) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'hdf5-fs-pill';
      btn.dataset.action = 'fs-shortcut';
      btn.dataset.fsShortcutPath = sc.path;
      btn.textContent = sc.label;
      btn.dataset.tooltip = `Jump to ${sc.path}`;
      btn.addEventListener('click', () => {
        uisfx.play('click');
        void this.browseDir(sc.path);
      });
      this.fsShortcutsEl.appendChild(btn);
    }
  }

  private renderEntries(entries: FsEntry[]): void {
    let dirCount = 0;
    let snapdirCount = 0;
    let simFileCount = 0;
    for (const e of entries) {
      const cls = classifyFsEntry(e);
      if (cls.kind === 'dir') dirCount += 1;
      else if (cls.kind === 'snapdir') snapdirCount += 1;
      else if (cls.isLoadable) simFileCount += 1;
    }

    const parts: string[] = [];
    if (dirCount > 0) parts.push(`${dirCount} ${dirCount === 1 ? 'folder' : 'folders'}`);
    if (snapdirCount > 0) parts.push(`${snapdirCount} ${snapdirCount === 1 ? 'snapdir' : 'snapdirs'}`);
    if (simFileCount > 0) parts.push(`${simFileCount} ${simFileCount === 1 ? 'file' : 'files'}`);
    this.fsCountEl.textContent = parts.length > 0 ? parts.join(', ') : '0 items';

    this.fsEntriesEl.innerHTML = '';
    if (entries.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'hdf5-fs-empty';
      empty.textContent =
        'No folders or simulation files here.';
      this.fsEntriesEl.appendChild(empty);
      return;
    }

    const frag = document.createDocumentFragment();
    for (const entry of entries) {
      const info = classifyFsEntry(entry);
      const isSelected = this.selectedPath === entry.path;

      const row = document.createElement('div');
      row.className = `hdf5-fs-row${info.isLoadable ? ' is-loadable' : ''}${info.kind === 'hdf5' ? ' is-hdf5' : ''}${isSelected ? ' is-selected' : ''}`;
      row.setAttribute('role', 'listitem');
      row.dataset.fsPath = entry.path;
      row.dataset.fsKind = info.kind;
      if (info.isLoadable) {
        row.dataset.simLoadable = 'true';
      }

      const rowMain = document.createElement('button');
      rowMain.type = 'button';
      rowMain.className = 'hdf5-fs-row-main';
      rowMain.setAttribute('aria-pressed', String(isSelected));
      rowMain.dataset.tooltip = entry.path;

      const left = document.createElement('span');
      left.className = 'hdf5-fs-row-left';

      const icon = document.createElement('span');
      icon.setAttribute('aria-hidden', 'true');
      icon.style.display = 'inline-flex';
      icon.style.flexShrink = '0';
      icon.style.color = info.isLoadable ? 'var(--gold)' : 'var(--text-secondary)';
      if (info.kind === 'dir') {
        icon.innerHTML = renderShellGlassIcon('rail-explore', 14);
      } else if (info.kind === 'snapdir') {
        icon.innerHTML = renderShellGlassIcon('rail-layers', 14);
      } else {
        icon.innerHTML = renderShellGlassIcon('status-fits', 14);
      }

      const nameEl = document.createElement('span');
      nameEl.className = info.isLoadable ? 'hdf5-fs-name mono' : 'hdf5-fs-name';
      nameEl.textContent = entry.name;

      left.append(icon, nameEl);

      const metaRight = document.createElement('span');
      metaRight.className = 'hdf5-fs-row-right mono';

      let actionBtn: HTMLButtonElement | null = null;

      if (info.kind === 'dir') {
        metaRight.textContent = '›';
      } else if (info.kind === 'snapdir') {
        const badge = document.createElement('span');
        badge.className = 'hdf5-fs-kind-badge';
        badge.textContent =
          info.shardCount > 0 && info.displayBytes > 0
            ? `${info.shardCount} ${info.shardCount === 1 ? 'shard' : 'shards'}  ${formatFileSize(info.displayBytes)}`
            : info.badgeText;
        metaRight.appendChild(badge);

        if (info.shardCount === 0 && info.displayBytes > 0) {
          const sizeBadge = document.createElement('span');
          sizeBadge.className = 'hdf5-fs-size-badge';
          sizeBadge.textContent = formatFileSize(info.displayBytes);
          metaRight.appendChild(sizeBadge);
        }

        const isRamsesDir =
          (entry.format ?? entry.kind ?? '').toLowerCase() === 'ramses' ||
          ['amr-yt', 'enzo'].includes((entry.format ?? entry.kind ?? '').toLowerCase());
        const browseBtn = document.createElement('button');
        browseBtn.type = 'button';
        browseBtn.className = 'hdf5-fs-inline-btn';
        browseBtn.dataset.action = 'browse-snapdir';
        browseBtn.dataset.tooltip = isRamsesDir
          ? 'Open folder to view its files'
          : 'Open folder to view individual shards';
        browseBtn.setAttribute(
          'aria-label',
          isRamsesDir ? `Browse files in ${entry.name}` : `Browse shards in ${entry.name}`,
        );
        browseBtn.textContent = isRamsesDir ? 'Files ›' : 'Shards ›';
        browseBtn.addEventListener('click', (ev) => {
          ev.stopPropagation();
          uisfx.play('click');
          void this.browseDir(entry.path);
        });
        actionBtn = browseBtn;
      } else {
        const kindBadge = document.createElement('span');
        kindBadge.className = 'hdf5-fs-kind-badge';
        kindBadge.textContent = info.badgeText;
        metaRight.appendChild(kindBadge);

        if (info.displayBytes > 0) {
          const sizeBadge = document.createElement('span');
          sizeBadge.className = 'hdf5-fs-size-badge';
          sizeBadge.textContent = formatFileSize(info.displayBytes);
          metaRight.appendChild(sizeBadge);
        }

        const openTag = document.createElement('button');
        openTag.type = 'button';
        openTag.className = 'hdf5-fs-inline-btn';
        openTag.style.color = 'var(--accent-text)';
        openTag.textContent = 'Open';
        openTag.dataset.tooltip = 'Load immediately';
        openTag.setAttribute('aria-label', `Open ${entry.name}`);
        openTag.addEventListener('click', (ev) => {
          ev.stopPropagation();
          uisfx.play('select');
          this.pathInput.value = entry.path;
          void this.openPath(entry.path);
        });
        actionBtn = openTag;
      }

      rowMain.append(left, metaRight);

      rowMain.addEventListener('click', () => {
        if (info.kind === 'dir') {
          uisfx.play('click');
          void this.browseDir(entry.path);
          return;
        }
        uisfx.play('click');
        this.selectEntryRow(entry.path);
        this.pathInput.value = entry.path;
        void this.inspectPath(entry.path);
      });

      rowMain.addEventListener('dblclick', () => {
        if (!info.isLoadable) return;
        uisfx.play('select');
        this.pathInput.value = entry.path;
        void this.openPath(entry.path);
      });

      row.appendChild(rowMain);
      if (actionBtn) {
        row.appendChild(actionBtn);
      }

      frag.appendChild(row);
    }

    this.fsEntriesEl.appendChild(frag);
  }

  private selectEntryRow(path: string): void {
    this.selectedPath = path;
    this.fsEntriesEl.querySelectorAll<HTMLElement>('.hdf5-fs-row').forEach((el) => {
      const active = el.dataset.fsPath === path;
      el.classList.toggle('is-selected', active);
      const mainBtn = el.querySelector<HTMLButtonElement>('.hdf5-fs-row-main');
      mainBtn?.setAttribute('aria-pressed', String(active));
    });
  }

  private async inspectPath(path: string): Promise<void> {
    if (this.destroyed) return;
    const valid = validateLocalPath(path);
    if (!valid.ok) {
      this.lastInspection = null;
      this.renderInspectError(path, valid.error);
      return;
    }
    const cleanPath = valid.path;
    this.claimRegionFor(cleanPath);
    this.selectEntryRow(cleanPath);
    if (!this.openAbortCtrl) {
      this.feedbackEl.classList.remove('is-error');
      this.feedbackEl.textContent = '';
    }

    this.inspectAbortCtrl?.abort();
    const ctrl = new AbortController();
    this.inspectAbortCtrl = ctrl;
    const reqId = ++this.inspectReqId;
    const isCurrent = () => !this.destroyed && reqId === this.inspectReqId && !ctrl.signal.aborted;
    const t0 = performance.now();

    this.inspectCardEl.hidden = false;
    this.inspectCardEl.dataset.inspectState = 'loading';
    this.inspectCardEl.classList.remove('is-error');
    this.inspectCardEl.classList.add('is-loading');
    this.inspectCardEl.innerHTML = `
      <div class="sim-inspect-top">
        <span class="sim-inspect-name">Inspecting ${escapeHtml(basenameOf(cleanPath))}…</span>
        <span class="sim-meta-pill mono">POST /api/simulation/inspect</span>
      </div>
      ${renderSkeletonLines({
        label: `Inspecting ${basenameOf(cleanPath)}`,
        widths: [56, 82, 68],
        compact: true,
      })}
    `;

    try {
      const res = await fetch(`${API_BASE}/api/simulation/inspect`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: cleanPath }),
        signal: ctrl.signal,
      });
      if (!isCurrent()) return;

      const elapsedMs = performance.now() - t0;
      if (!res.ok) {
        let detail = `HTTP ${res.status}`;
        try {
          const errJson: unknown = await res.json();
          if (isPlainRecord(errJson) && typeof errJson.error === 'string' && errJson.error.trim()) {
            detail = errJson.error;
          }
        } catch {
          // ignore parse failure
        }
        this.lastInspection = null;
        this.renderInspectError(cleanPath, detail);
        return;
      }

      const raw: unknown = await res.json();
      if (!isCurrent()) return;
      if (!isPlainRecord(raw)) {
        this.lastInspection = null;
        this.renderInspectError(cleanPath, 'Malformed inspection response from server.');
        return;
      }

      const info = normalizeInspectionResponse(cleanPath, raw, elapsedMs);
      const unreadable = Array.isArray(raw.warnings)
        ? raw.warnings.find((w): w is string => typeof w === 'string' && w.startsWith('Header inspection failed'))
        : undefined;
      if (unreadable) {
        this.lastInspection = null;
        this.renderInspectError(cleanPath, unreadable);
        return;
      }
      this.lastInspection = info;
      this.renderInspectCard(info);
      this.syncLargeSimulationRamHint(info);
    } catch (err) {
      if (isAbortError(err) || !isCurrent()) return;
      this.lastInspection = null;
      this.renderInspectError(cleanPath, err instanceof Error ? err.message : String(err));
    } finally {
      if (this.inspectAbortCtrl === ctrl) {
        this.inspectAbortCtrl = null;
      }
    }
  }

  private renderInspectError(path: string, raw: string): void {
    const { text: detail, needsReader } = explainReadError(raw);
    if (needsReader && !this.openAbortCtrl) this.offerReaderInstall(() => this.inspectPath(path));
    this.inspectCardEl.hidden = false;
    this.inspectCardEl.dataset.inspectState = 'error';
    this.inspectCardEl.classList.remove('is-loading');
    this.inspectCardEl.classList.add('is-error');
    this.inspectCardEl.innerHTML = `
      <div class="sim-inspect-top">
        <span class="sim-inspect-name">Inspection unavailable for ${escapeHtml(basenameOf(path))}</span>
      </div>
      <div class="sim-inspect-path mono" role="alert">${escapeHtml(detail)}</div>
    `;
  }

  private renderInspectCard(info: NormalizedInspection): void {
    this.inspectCardEl.hidden = false;
    this.inspectCardEl.dataset.inspectState = 'ready';
    this.inspectCardEl.classList.remove('is-loading', 'is-error');

    const shardText =
      info.shardCount > 1 ? `${info.shardCount} shards` : '1 file';
    const sizeText =
      info.totalSizeBytes > 0 ? formatFileSize(info.totalSizeBytes) : 'Unknown size';
    const redshiftText =
      info.redshift !== null ? `z = ${info.redshift.toFixed(3)}` : 'N/A';
    const safeMs = Number.isFinite(info.inspectMs) && info.inspectMs > 0 ? info.inspectMs : 0.1;
    const latencyText = `${Math.max(0.1, safeMs).toFixed(safeMs < 10 ? 1 : 0)} ms`;

    const hasPartCounts =
      info.gasCount > 0 || info.dmCount > 0 || info.starsCount > 0 || info.bhCount > 0;

    const recognised =
      info.raw.sim_code !== 'YtGeneric' || hasPartCounts || info.fields.length > 0 || info.boxSizeKpc !== null;

    const firstTileLabel = !hasPartCounts && info.isFitsCube ? 'Voxels' : 'Gas';
    const firstTileCount = !hasPartCounts && info.isFitsCube ? info.voxelCount : info.gasCount;

    const tiles: Array<{ label: string; count: number; detail: string }> = [
      {
        label: firstTileLabel,
        count: firstTileCount,
        detail: firstTileLabel === 'Voxels' ? 'Total 3D cube voxels' : 'PartType0 Gas cells / particles',
      },
      {
        label: 'Dark Matter',
        count: info.dmCount,
        detail: 'PartType1 Dark Matter particles',
      },
      {
        label: 'Stars',
        count: info.starsCount,
        detail: 'PartType4 Star particles',
      },
      {
        label: 'Black Holes',
        count: info.bhCount,
        detail: 'PartType5 Black Hole particles',
      },
    ];

    const tilesHtml = tiles
      .map(
        (t) => `
        <div class="sim-stat-tile" data-tooltip="${escapeHtml(`${t.detail}: ${Math.round(t.count).toLocaleString('en-US')}`)}">
          <span class="sim-stat-label">${escapeHtml(t.label)}</span>
          <span class="sim-stat-val mono${t.count <= 0 ? ' is-zero' : ''}">${escapeHtml(formatCompactCount(t.count))}</span>
        </div>`,
      )
      .join('');

    const visibleFields = info.fields.slice(0, 12);
    const hiddenFieldCount = Math.max(0, info.fields.length - visibleFields.length);
    const fieldsHtml =
      visibleFields.length > 0
        ? `
          <div class="sim-fields-wrap">
            <span class="sim-fields-label">Fields</span>
            ${visibleFields.map((f) => `<span class="sim-field-chip mono">${escapeHtml(f)}</span>`).join('')}
            ${hiddenFieldCount > 0 ? `<span class="sim-field-chip mono">+${hiddenFieldCount} more</span>` : ''}
          </div>
        `
        : '';

    // Server-side inspection problems (bridge failure, missing shards, no gas).
    const warnings = Array.isArray(info.raw.warnings)
      ? info.raw.warnings.filter((w): w is string => typeof w === 'string')
      : [];
    // One alert region so screen readers announce the set once.
    const warningsHtml = warnings.length
      ? `<div role="alert">${warnings
          .map((w) => `<div class="sim-inspect-warning" data-sim-warning>${escapeHtml(w)}</div>`)
          .join('')}</div>`
      : '';

    const boxTitle = info.isFitsCube && info.dimensionsLabel ? 'Cube' : 'Box Size';
    const boxDisplay =
      info.isFitsCube && info.dimensionsLabel ? info.dimensionsLabel : info.boxSizeLabel;

    this.inspectCardEl.innerHTML = `
      <div class="sim-inspect-top">
        <div class="sim-inspect-id">
          <span class="sim-code-badge" data-sim-code>${escapeHtml(recognised ? info.code : 'Unknown format')}</span>
          <span class="sim-inspect-name mono" data-tooltip="${escapeHtml(info.resolvedPath)}">${escapeHtml(info.name)}</span>
        </div>
        <div class="sim-inspect-pills">
          <span class="sim-meta-pill mono" data-sim-shards>${escapeHtml(shardText)}</span>
          <span class="sim-meta-pill mono" data-sim-size>${escapeHtml(sizeText)}</span>
          <span class="sim-meta-pill is-latency mono">${escapeHtml(latencyText)}</span>
        </div>
      </div>

      <div class="sim-meta-strip">
        <span class="sim-meta-kv"><span class="sim-meta-k">Redshift</span><span class="sim-meta-v mono">${escapeHtml(redshiftText)}</span></span>
        <span class="sim-meta-kv"><span class="sim-meta-k">${escapeHtml(boxTitle)}</span><span class="sim-meta-v mono">${escapeHtml(boxDisplay)}</span></span>
        ${info.extraPartCount > 0 ? `<span class="sim-meta-kv"><span class="sim-meta-k">Low-Res DM</span><span class="sim-meta-v mono">${escapeHtml(formatCompactCount(info.extraPartCount))}</span></span>` : ''}
      </div>

      ${firstTileCount > 0 || hasPartCounts
        ? `<div class="sim-stats-grid" data-sim-parttypes>${tilesHtml}</div>`
        : `<div class="sim-inspect-path" data-sim-parttypes>${recognised ? 'Cells are counted when the file opens.' : 'Inspect could not read this file. Open it to see whether HaloSight can.'}</div>`}

      ${fieldsHtml}

      ${warningsHtml}

      <div class="sim-inspect-path mono" data-tooltip="${escapeHtml(info.resolvedPath)}">${escapeHtml(info.resolvedPath)}</div>
    `;
  }

  private buildCosmicObjectFromOpenResponse(
    path: string,
    data: Record<string, unknown>,
    elapsedMs: number,
    scaleOverride?: ScaleId,
  ): { object: CosmicObject; latencyMs: number } {
    const meta = (data.meta && typeof data.meta === 'object' ? data.meta : {}) as Record<string, unknown>;
    const inspect =
      this.lastInspection &&
      (this.lastInspection.path === path || this.lastInspection.resolvedPath === path)
        ? this.lastInspection
        : null;

    const scaleRaw = String(data.scale ?? meta.scale ?? '').toUpperCase();
    const scale: ScaleId =
      scaleOverride ??
      (scaleRaw === 'ISM' || scaleRaw === 'CGM' || scaleRaw === 'ICM' || scaleRaw === 'IGM'
        ? (scaleRaw as ScaleId)
        : inferScaleFromPath(path, inspect));

    const unitRaw = String(data.unit ?? meta.unit ?? '');
    const hasExplicitUnit =
      unitRaw === 'AU' || unitRaw === 'pc' || unitRaw === 'kpc' || unitRaw === 'Mpc';
    const unit: CosmicObject['unit'] = hasExplicitUnit
      ? (unitRaw as CosmicObject['unit'])
      : scale === 'ICM' || scale === 'IGM'
        ? 'Mpc'
        : scale === 'ISM'
          ? 'pc'
          : 'kpc';

    const kpcToUnit = 1 / unitToKpcFactor(unit);
    const rvirKpc = asNumber(meta.rvir_kpc);
    const boxSizeKpc =
      (rvirKpc !== null && rvirKpc > 0 ? rvirKpc * 2 : null) ??
      asNumber(data.box_size_kpc ?? meta.box_size_kpc) ??
      (hasExplicitUnit ? null : asNumber(data.box_size ?? meta.box_size)) ??
      inspect?.boxSizeKpc ??
      null;
    const explicitUnitBoxSize = hasExplicitUnit
      ? asNumber(data.box_size ?? meta.box_size)
      : null;
    const boxSize =
      boxSizeKpc !== null
        ? boxSizeKpc * kpcToUnit
        : explicitUnitBoxSize ??
          (scale === 'ICM' ? 8 : scale === 'IGM' ? 20 : scale === 'ISM' ? 50 : 320);

    const cells = Math.max(
      1,
      Math.round(
        asNumber(meta.num_cells ?? data.num_cells ?? data.cells ?? data.num_voxels) ??
          inspect?.gasCount ??
          inspect?.voxelCount ??
          100_000,
      ),
    );

    const redshift = asNumber(meta.redshift ?? data.redshift) ?? inspect?.redshift ?? 0.0;
    const shardCount = Math.max(
      1,
      Math.round(asNumber(data.shard_count ?? meta.shard_count) ?? inspect?.shardCount ?? 1),
    );
    const rawStats =
      data.streaming_stats && typeof data.streaming_stats === 'object'
        ? (data.streaming_stats as StreamingLoadStats)
        : undefined;
    const reader =
      typeof rawStats?.reader === 'string' && rawStats.reader.trim()
        ? rawStats.reader.trim()
        : undefined;
    const centerKpc = Array.isArray(meta.center_kpc) && meta.center_kpc.length === 3 && meta.center_kpc.every(Number.isFinite)
      ? (meta.center_kpc as [number, number, number])
      : undefined;
    const centerSource = typeof rawStats?.center_source === 'string' ? rawStats.center_source : undefined;
    const rawSuite = String(
      data.code ??
        data.simulation_code ??
        meta.format ??
        inspect?.code ??
        '',
    );
    const suite = resolveSnapshotSuiteLabel(rawSuite, reader, inferFormatLabel(path));
    const name = String(meta.name ?? data.name ?? inspect?.name ?? basenameOf(path));
    const massLabel = String(
      data.mass_label ??
        (shardCount > 1 ? `${shardCount} shards` : inspect?.isFitsCube ? 'FITS 3D Cube' : 'Local Sim'),
    );

    const latencyMs =
      asNumber(data.kdtree_build_ms ?? data.load_ms ?? data.elapsed_ms ?? data.latency_ms) ??
      elapsedMs;

    const object: CosmicObject = {
      id: `native-${hashSeed(path).toString(16)}`,
      name,
      scale,
      suite,
      redshift,
      massLabel,
      boxSize,
      unit,
      cells,
      hdf5Path: path,
      ...(reader ? { reader } : {}),
      ...(centerKpc ? { centerKpc } : {}),
      ...(centerSource ? { centerSource } : {}),
    };

    return { object, latencyMs };
  }

  private syncRegionPresetPills(): void {
    const raw = this.regionRadiusInput.value.trim();
    const num = raw.length > 0 ? Number(raw) : null;
    this.el.querySelectorAll<HTMLButtonElement>('[data-region-preset]').forEach((btn) => {
      const target = btn.dataset.radius ?? '';
      const active =
        target === ''
          ? raw === ''
          : num !== null && Number.isFinite(num) && Math.abs(num - Number(target)) < 1e-6;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    });
  }

  private updateRegionSummaryBadge(): void {
    const rawRad = this.regionRadiusInput.value.trim();
    const radNum = rawRad.length > 0 ? Number(rawRad) : null;
    let regionLabel = 'Full Cutout';
    if (radNum !== null && Number.isFinite(radNum) && radNum > 0) {
      if (Math.abs(radNum - 250) < 1e-6) regionLabel = '250 kpc Halo';
      else if (Math.abs(radNum - 500) < 1e-6) regionLabel = '500 kpc CGM';
      else if (Math.abs(radNum - 2000) < 1e-6) regionLabel = '2 Mpc Cluster';
      else regionLabel = `r <= ${radNum} kpc`;
    }
    const budgetLabels: Record<typeof this.budgetMode, string> = {
      auto: 'Auto',
      '250k': '250k',
      '1m': '1M',
      '4m': '4M',
      unlimited: 'Unlimited',
    };
    const isLarge = (this.lastInspection?.gasCount ?? 0) > 5_000_000;
    const budgetText =
      this.budgetMode === 'auto' && isLarge ? 'Auto (1M cap)' : budgetLabels[this.budgetMode];
    this.regionSummaryBadgeEl.textContent = `${regionLabel}, ${budgetText}`;
  }

  private syncLargeSimulationRamHint(info: NormalizedInspection): void {
    const isLarge = info.gasCount > 5_000_000;
    this.regionDetailsEl.classList.toggle('is-large-box', isLarge);
    if (isLarge) {
      this.regionDetailsEl.open = true;
      this.regionRamHintEl.hidden = false;
      const sizeNote = info.totalSizeBytes > 0 ? `, ${formatFileSize(info.totalSizeBytes)}` : '';
      this.regionRamHintEl.textContent = `Large simulation (${formatCompactCount(info.gasCount)} gas cells${sizeNote}). Auto loads at most one million; in a smaller region they show more detail.`;
    } else {
      this.regionRamHintEl.hidden = true;
      this.regionRamHintEl.textContent = '';
    }
    this.updateRegionSummaryBadge();
  }

  /** A centre or radius used for one file must not crop the next one. */
  private claimRegionFor(path: string): void {
    if (this.centerPath && this.centerPath !== path) {
      for (const el of [this.regionCxInput, this.regionCyInput, this.regionCzInput]) el.value = '';
    }
    if (this.radiusPath && this.radiusPath !== path) this.regionRadiusInput.value = '';
    this.syncRegionPresetPills();
    this.updateRegionSummaryBadge();
    this.centerPath = this.radiusPath = path;
    this.syncCenterInUse(path);
  }

  /** Show the centre the open file is drawn around where a new one is typed. */
  private syncCenterInUse(path = this.pathInput.value.trim()): void {
    const obj = store.get().activeObject;
    const c = obj?.hdf5Path && (!path || path === obj.hdf5Path) ? obj.centerKpc : undefined;
    [this.regionCxInput, this.regionCyInput, this.regionCzInput].forEach((el, i) => {
      el.placeholder = c ? formatCenterKpc([c[i]]).replace(' kpc', '') : 'XYZ'[i];
    });
    if (!c || !obj?.hdf5Path) return;
    if (!this.pathInput.value) this.pathInput.value = obj.hdf5Path;
    if (this.pathInput.value === obj.hdf5Path) this.regionDetailsEl.open = true;
  }

  private inspectionOf(path: string): NormalizedInspection | null {
    const info = this.lastInspection;
    return info && (info.path === path || info.resolvedPath === path) ? info : null;
  }

  /** Why the typed centre cannot be used, or null. */
  private centerProblem(path: string): string | null {
    const typed = [this.regionCxInput, this.regionCyInput, this.regionCzInput].map((el) => el.value.trim());
    if (typed.every((v) => !v)) return null;
    if (typed.some((v) => !v)) return 'Type all three centre values, or none.';
    const info = this.inspectionOf(path);
    const box = info && !info.isFitsCube && info.raw.is_cutout !== true ? info.boxSizeKpc : null;
    // Isolated runs are centred on 0, so a negative value inside the box size is fine.
    return box && typed.some((v) => Math.abs(Number(v)) > box)
      ? `This centre is outside the file's box (${Math.round(box)} kpc wide).`
      : null;
  }

  private getSubvolumeFilter(path: string): SubvolumeFilterOptions {
    const filter: SubvolumeFilterOptions = {};
    const radRaw = this.regionRadiusInput.value.trim();
    if (radRaw.length > 0) {
      const r = Number(radRaw);
      if (Number.isFinite(r) && r > 0) {
        filter.radius_kpc = r;
      }
    }
    const cxRaw = this.regionCxInput.value.trim();
    const cyRaw = this.regionCyInput.value.trim();
    const czRaw = this.regionCzInput.value.trim();
    if (cxRaw.length > 0 && cyRaw.length > 0 && czRaw.length > 0) {
      const cx = Number(cxRaw);
      const cy = Number(cyRaw);
      const cz = Number(czRaw);
      if (Number.isFinite(cx) && Number.isFinite(cy) && Number.isFinite(cz)) {
        filter.center_kpc = [cx, cy, cz];
      }
    }
    if (this.budgetMode === '250k') {
      filter.max_cells = 250_000;
    } else if (this.budgetMode === '1m') {
      filter.max_cells = 1_000_000;
    } else if (this.budgetMode === '4m') {
      filter.max_cells = 4_000_000;
    } else if (this.budgetMode === 'auto' && (this.inspectionOf(path)?.gasCount ?? 0) > 5_000_000) {
      filter.max_cells = 1_000_000;
    }
    return filter;
  }

  /** Last load summary, plus the bridge's unit/placeholder warnings behind one hover target. */
  private renderLoadFeedback(): void {
    this.feedbackEl.textContent = '';
    const path = this.pathInput.value.trim();
    if (path && path !== this.lastLoadPath) return;
    this.feedbackEl.textContent = this.lastStreamingSummary ?? '';
    const n = this.lastLoadWarnings.length;
    if (n === 0) return;
    const warn = document.createElement('span');
    warn.className = 'hdf5-load-warn';
    warn.tabIndex = 0;
    warn.textContent = `${n} import ${n === 1 ? 'warning' : 'warnings'}`;
    warn.setAttribute('data-tip-title', 'Not read from the file');
    warn.setAttribute('data-tip', this.lastLoadWarnings.join('\n'));
    this.feedbackEl.append(' ', warn);
  }

  private formatStreamingTelemetry(
    stats: StreamingLoadStats | undefined,
    filter: SubvolumeFilterOptions,
    fallbackCells: number,
    elapsedMs: number,
  ): string {
    const safeFallback = Number.isFinite(fallbackCells) && fallbackCells > 0 ? Math.round(fallbackCells) : 0;
    const safeElapsed = Number.isFinite(elapsedMs) && elapsedMs > 0 ? Math.round(elapsedMs) : 0;
    if (!stats || !isPlainRecord(stats)) {
      return `Loaded ${safeFallback.toLocaleString('en-US')} cells in ${safeElapsed} ms`;
    }
    const loadedVal = asNumber(stats.cells_loaded) ?? safeFallback;
    const scannedVal = asNumber(stats.raw_cells_scanned) ?? loadedVal;
    const shardsRead = Math.max(0, Math.round(asNumber(stats.shards_read) ?? 0));
    const shardsTotal = Math.max(0, Math.round(asNumber(stats.shards_total) ?? 0));
    const shardsSkipped = Math.max(0, Math.round(asNumber(stats.shards_skipped) ?? 0));
    const loadedStr = Math.max(0, Math.round(loadedVal)).toLocaleString('en-US');
    const scannedStr = Math.max(0, Math.round(scannedVal)).toLocaleString('en-US');
    const details: string[] = [];
    if (shardsTotal > 1 || shardsSkipped > 0) {
      const skipTxt = shardsSkipped > 0 ? `, ${shardsSkipped} skipped` : '';
      details.push(`${shardsRead}/${shardsTotal} shards${skipTxt}`);
    }
    if (stats.cropped_by_radius && filter.radius_kpc) {
      details.push(`r <= ${filter.radius_kpc} kpc`);
    }
    if (stats.strided_by_budget) {
      details.push(loadSamplingLabel(stats).toLowerCase() || 'subsampled');
    }
    if (typeof stats.reader === 'string' && stats.reader.trim()) {
      details.push(stats.reader.trim());
    }
    const detailSuffix = details.length > 0 ? ` (${details.join(', ')})` : '';
    const statsMs = asNumber(stats.elapsed_ms);
    const ms = Math.max(1, Math.round(statsMs !== null && statsMs > 0 ? statsMs : safeElapsed));
    return `Loaded ${loadedStr} / ${scannedStr} cells${detailSuffix} in ${ms} ms`;
  }

  private async postOpenEndpoint(
    endpoint: string,
    path: string,
    filter: SubvolumeFilterOptions,
    signal?: AbortSignal,
  ): Promise<{ ok: true; data: Record<string, unknown> } | { ok: false; status: number; error: string }> {
    const filterFields: Record<string, unknown> = {};
    if (filter.center_kpc) filterFields.center_kpc = filter.center_kpc;
    if (filter.radius_kpc !== undefined) filterFields.radius_kpc = filter.radius_kpc;
    if (filter.max_cells !== undefined) filterFields.max_cells = filter.max_cells;
    const payload =
      endpoint === '/api/snapshot/open'
        ? { path_or_preset: path, ...filterFields }
        : { path, ...filterFields };
    const res = await fetch(`${API_BASE}${endpoint}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal,
    });
    if (res.ok) {
      try {
        const data: unknown = await res.json();
        if (!isPlainRecord(data)) {
          return { ok: false, status: res.status, error: 'Malformed server response' };
        }
        return { ok: true, data };
      } catch {
        return { ok: false, status: res.status, error: 'Malformed server response' };
      }
    }
    let detail = `HTTP ${res.status}`;
    try {
      const errJson: unknown = await res.json();
      if (isPlainRecord(errJson) && typeof errJson.error === 'string' && errJson.error.trim()) {
        detail = errJson.error;
      }
    } catch {
      // ignore parse failure
    }
    return { ok: false, status: res.status, error: detail };
  }

  private async openTngCutout(payload: TngOpenCutoutPayload): Promise<void> {
    if (this.destroyed) return;
    this.pathInput.value = payload.path;
    const isCluster = payload.sim.startsWith('TNG-Cluster') || payload.sim.startsWith('TNG300');
    const scale: ScaleId = isCluster ? 'ICM' : 'CGM';
    const mstarText =
      payload.meta && typeof payload.meta.log_mstar === 'number' && Number.isFinite(payload.meta.log_mstar)
        ? `log M* = ${payload.meta.log_mstar.toFixed(2)}`
        : `Snap ${payload.snap}`;
    const rawZ = payload.meta?.redshift;
    const redshift = typeof rawZ === 'number' && Number.isFinite(rawZ) && rawZ >= 0 ? rawZ : 0.0;
    const tngOverride: Partial<CosmicObject> = {
      name: `${payload.sim} Subhalo ${payload.subhaloId}`,
      suite: `${payload.sim} (TNG API)`,
      scale,
      redshift,
      massLabel: mstarText,
    };
    await this.openPath(payload.path, tngOverride);
  }

  // The benchmarks are hosted catalog objects, not files cgs-server can open; select them as the command palette does.
  private selectBenchmark(object: CosmicObject): void {
    store.patch({ engineMode: 'rust-local', hdf5ModalOpen: false });
    store.selectObject(object);
  }

  private async openPath(path: string, objectOverride?: Partial<CosmicObject>): Promise<void> {
    if (this.destroyed) return;
    const valid = validateLocalPath(path);
    if (!valid.ok) {
      this.feedbackEl.classList.add('is-error');
      this.feedbackEl.textContent = valid.error;
      if (objectOverride) {
        throw new Error(valid.error);
      }
      return;
    }
    const cleanPath = valid.path;

    this.openAbortCtrl?.abort();
    const ctrl = new AbortController();
    this.openAbortCtrl = ctrl;
    const reqId = ++this.openReqId;
    const isCurrent = () => !this.destroyed && reqId === this.openReqId && !ctrl.signal.aborted;

    this.claimRegionFor(cleanPath);
    const t0 = performance.now();
    this.startLoadFeedback(cleanPath, t0);

    try {
      // Auto needs the cell count, and a typed centre the box, whether or not Inspect was pressed.
      if (!this.inspectionOf(cleanPath) && (this.budgetMode === 'auto' || this.regionCxInput.value.trim())) {
        await this.inspectPath(cleanPath);
        if (!isCurrent()) return;
      }
      const problem = this.centerProblem(cleanPath);
      if (problem) throw new Error(problem);
      const filter = this.getSubvolumeFilter(cleanPath);

      // Primary: generalized POST /api/simulation/open
      const primary = await this.postOpenEndpoint('/api/simulation/open', cleanPath, filter, ctrl.signal);
      if (!isCurrent()) return;
      if (primary.ok) {
        const elapsed = performance.now() - t0;
        const { object, latencyMs } = this.buildCosmicObjectFromOpenResponse(
          cleanPath,
          primary.data,
          elapsed,
          objectOverride?.scale,
        );
        const merged = objectOverride ? { ...object, ...objectOverride } : object;
        const stats = isPlainRecord(primary.data.streaming_stats)
          ? (primary.data.streaming_stats as unknown as StreamingLoadStats)
          : undefined;
        this.commitLoadedSnapshot(merged, latencyMs, stats, filter, elapsed);
        return;
      }

      // Graceful fallback when running against servers exposing /api/hdf5/open or /api/snapshot/open
      if (primary.status === 404 || primary.status === 405) {
        const hdf5Fallback = await this.postOpenEndpoint('/api/hdf5/open', cleanPath, filter, ctrl.signal);
        if (!isCurrent()) return;
        if (hdf5Fallback.ok) {
          const elapsed = performance.now() - t0;
          const { object, latencyMs } = this.buildCosmicObjectFromOpenResponse(
            cleanPath,
            hdf5Fallback.data,
            elapsed,
            objectOverride?.scale,
          );
          const merged = objectOverride ? { ...object, ...objectOverride } : object;
          const stats = isPlainRecord(hdf5Fallback.data.streaming_stats)
            ? (hdf5Fallback.data.streaming_stats as unknown as StreamingLoadStats)
            : undefined;
          this.commitLoadedSnapshot(merged, latencyMs, stats, filter, elapsed);
          return;
        }
        if (hdf5Fallback.status === 404 || hdf5Fallback.status === 405) {
          const res = await openNativeSnapshot(cleanPath, undefined, filter);
          if (!isCurrent()) return;
          const merged = objectOverride ? { ...res.object, ...objectOverride } : res.object;
          this.commitLoadedSnapshot(merged, res.latencyMs, res.streamingStats, filter);
          return;
        }
        throw new Error(hdf5Fallback.error);
      }

      throw new Error(primary.error);
    } catch (err) {
      if (isAbortError(err) || !isCurrent()) return;
      const { text, needsReader } = explainReadError(err instanceof Error ? err.message : String(err));
      // The line below says it; a card without counts would contradict it.
      if (!this.inspectionOf(cleanPath)?.gasCount) this.inspectCardEl.hidden = true;
      // Cancel in Activity ends the load from the server's side; that is no error.
      this.feedbackEl.classList.toggle('is-error', text !== 'Load stopped');
      this.feedbackEl.textContent = text;
      if (needsReader) this.offerReaderInstall(() => this.openPath(path, objectOverride));
      if (objectOverride) {
        throw err;
      }
    } finally {
      if (this.openAbortCtrl === ctrl) {
        this.openAbortCtrl = null;
        this.stopLoadPoll();
      }
    }
  }

  /** One line while a file loads: name, share read, seconds, Cancel. The share is the one Activity shows. */
  private startLoadFeedback(path: string, t0: number): void {
    this.stopLoadPoll();
    const name = basenameOf(path);
    const status = document.createElement('span');
    status.setAttribute('aria-hidden', 'true'); // it changes every second
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.className = 'mini-pill-btn';
    cancel.dataset.action = 'cancel-open';
    cancel.textContent = 'Cancel';
    cancel.addEventListener('click', () => {
      this.cancelPendingWork();
      this.feedbackEl.textContent = 'Load stopped.';
      this.pathInput.focus();
    });
    const paint = () => {
      const task = activityStore.get().agentTasks.find((t) => t.status === 'running' && t.title === `Open ${name}`);
      const share = task && task.progress > 0 ? ` ${task.progress}%,` : '';
      status.textContent = `Opening ${name},${share} ${Math.round((performance.now() - t0) / 1000)} s`;
    };
    paint();
    this.feedbackEl.classList.remove('is-error');
    this.feedbackEl.replaceChildren(status, ' ', cancel);
    this.loadPoll = setInterval(() => {
      paint();
      void activityStore.pollNow();
    }, 1000);
  }

  private stopLoadPoll(): void {
    if (this.loadPoll === null) return;
    clearInterval(this.loadPoll);
    this.loadPoll = null;
    // Once the server has noticed, so Activity does not keep a load that is over.
    setTimeout(() => void activityStore.pollNow(), 400);
  }

  /** Installs the managed environment with h5py and yt, then repeats what failed for lack of it. */
  private offerReaderInstall(retry: () => Promise<void>): void {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'primary-btn';
    btn.style.cssText = 'height:26px;padding:0 11px;font-size:12px;';
    btn.dataset.action = 'install-reader';
    btn.textContent = 'Install Managed cgm Env';
    btn.dataset.tooltip = 'Installs h5py and yt in their own folder. Your Python is not changed';
    btn.addEventListener('click', async () => {
      const seq = this.openReqId;
      const say = (text: string, isError = false) => {
        if (this.destroyed || seq !== this.openReqId) return;
        this.feedbackEl.classList.toggle('is-error', isError);
        this.feedbackEl.textContent = text;
      };
      say('Installing the file readers');
      try {
        const { opId, error } = await startEnvAction('cgm', 'install', { apiBase: API_BASE });
        const res = opId
          ? await followEnvOp(opId, (p) => say(`Installing the file readers${p.of ? `, step ${p.step} of ${p.of}` : ''}`), { apiBase: API_BASE })
          : { ok: false, error: error ?? 'The install did not start' };
        if (this.destroyed || seq !== this.openReqId) return;
        if (res.ok) await retry();
        else if (/CGS_ENABLE_LOCAL_TERMINAL/.test(res.error ?? '')) {
          say('This server does not allow installs. Restart it with CGS_ENABLE_LOCAL_TERMINAL=1, or set CGS_PYTHON to a Python with h5py and yt.', true);
        } else say(`Install failed: ${res.error ?? 'stopped'}`, true);
      } catch (err) {
        say(`Install failed: ${err instanceof Error ? err.message : String(err)}`, true);
      }
    });
    this.feedbackEl.classList.add('is-error');
    this.feedbackEl.replaceChildren('The Python on this computer cannot read simulation files yet. ', btn);
  }

  private commitLoadedSnapshot(
    opened: CosmicObject,
    latencyMs: number,
    streamingStats?: StreamingLoadStats,
    filter: SubvolumeFilterOptions = {},
    wallMs?: number,
  ): void {
    const object = { ...opened, loadSampling: loadSamplingLabel(streamingStats) || undefined };
    const summary = this.formatStreamingTelemetry(
      streamingStats,
      filter,
      object.cells,
      wallMs ?? latencyMs,
    );
    this.lastLoadPath = object.hdf5Path ?? '';
    this.lastStreamingSummary = object.centerKpc
      ? `${summary}. Centre ${formatCenterKpc(object.centerKpc)}${object.centerSource ? ` (${object.centerSource})` : ''}`
      : summary;
    this.lastLoadWarnings = Array.isArray(streamingStats?.unit_warnings)
      ? streamingStats.unit_warnings.filter((w): w is string => typeof w === 'string')
      : [];
    this.feedbackEl.classList.remove('is-error');
    this.renderLoadFeedback();
    if (streamingStats && isPlainRecord(streamingStats)) {
      this.feedbackEl.dataset.streamingStats = JSON.stringify(streamingStats);
    }

    object.openedWith = { ...filter };
    const existing = store.get().nativeSnapshots.filter((s) => s.id !== object.id);
    store.patch({
      engineMode: 'rust-local',
      nativeSnapshots: [object, ...existing],
      hdf5ModalOpen: false,
    });
    store.selectObject(object);
    store.updateTelemetry({
      voxelizeLatencyMs: latencyMs,
      lastError: null,
    });
  }

  private async refreshAttachedCatalogs(): Promise<void> {
    if (this.destroyed) return;
    const reqId = ++this.catRefreshReqId;
    const opSeq = this.catOpSeq;
    try {
      const overview = await fetchCatalogColumns();
      if (this.destroyed || reqId !== this.catRefreshReqId || opSeq !== this.catOpSeq) return;
      this.catOverview = isPlainRecord(overview) ? overview : null;
      this.renderAttachedCatalogs();
    } catch {
      // Server offline or not yet available
    }
  }

  private renderAttachedCatalogs(): void {
    const ov = this.catOverview;
    const catalogs = ov && Array.isArray(ov.catalogs) ? ov.catalogs.filter((c) => isPlainRecord(c)) : [];
    const columns = ov && Array.isArray(ov.columns) ? ov.columns : [];
    const rawCount = ov ? asNumber(ov.loaded_count) : null;
    const count = rawCount !== null && rawCount >= 0 ? Math.round(rawCount) : catalogs.length;
    this.catClearBtn.disabled = count === 0;
    this.catOpenExplorerBtn.disabled = count === 0;

    if (!ov || count === 0) {
      this.catAttachedMetaEl.textContent = 'None loaded';
      this.catAttachedListEl.innerHTML =
        '<div class="hdf5-fs-empty">No supplementary catalogs attached yet. Enter a local HDF5/CSV/folder path above or click "Load Demo TNG50 Supplementary Bundle".</div>';
      return;
    }

    const joinLabel = ov.join_mode === 'inner' ? 'Inner' : 'Left';
    this.catAttachedMetaEl.textContent = `${count} ${count === 1 ? 'table' : 'tables'}, ${formatFiniteCount(ov.row_count)} rows, ${columns.length} cols, ${joinLabel} (${formatFiniteFixed(ov.join_elapsed_ms, 1)} ms)`;

    this.catAttachedListEl.innerHTML = catalogs
      .map((cat) => {
        const snapTag =
          cat.snapshot_num !== null && cat.snapshot_num !== undefined && Number.isFinite(cat.snapshot_num)
            ? `Snap ${Math.round(cat.snapshot_num)}`
            : String(cat.id_column ?? '');
        return `
          <div class="cat-attached-chip" data-cat-family="${escapeHtml(String(cat.family ?? ''))}">
            <div class="cat-chip-left">
              <span class="cat-chip-family">${escapeHtml(String(cat.family_label ?? cat.family ?? 'Catalog'))}</span>
              <span class="cat-chip-name mono" data-tooltip="${escapeHtml(String(cat.path ?? ''))}">${escapeHtml(String(cat.name ?? ''))}</span>
            </div>
            <div class="cat-chip-right mono">
              <span>${escapeHtml(snapTag)}</span>
              <span>|</span>
              <span>${formatFiniteCount(cat.matched_rows)}/${formatFiniteCount(cat.row_count)} rows</span>
              <span>|</span>
              <span>${formatFiniteCount(cat.column_count)} cols</span>
            </div>
          </div>
        `;
      })
      .join('');
  }

  private async inspectCatalogInput(path: string): Promise<void> {
    if (this.destroyed) return;
    const valid = validateLocalPath(path);
    if (!valid.ok) {
      this.catInspectCardEl.hidden = false;
      this.catInspectCardEl.dataset.inspectState = 'error';
      this.catInspectCardEl.classList.remove('is-loading');
      this.catInspectCardEl.classList.add('is-error');
      this.catInspectCardEl.innerHTML = `<div class="sim-inspect-path mono" role="alert">${escapeHtml(valid.error)}</div>`;
      return;
    }
    const cleanPath = valid.path;
    const reqId = ++this.catInspectReqId;
    this.catInspectCardEl.hidden = false;
    this.catInspectCardEl.dataset.inspectState = 'loading';
    this.catInspectCardEl.classList.remove('is-error');
    this.catInspectCardEl.classList.add('is-loading');
    this.catInspectCardEl.innerHTML = `
      <div class="sim-inspect-top"><span class="sim-inspect-name">Inspecting ${escapeHtml(basenameOf(cleanPath))}…</span></div>
      ${renderSkeletonLines({
        label: `Inspecting catalog ${basenameOf(cleanPath)}`,
        widths: [52, 78],
        compact: true,
      })}
    `;
    try {
      const info = await inspectCatalogPath(cleanPath);
      if (this.destroyed || reqId !== this.catInspectReqId) return;
      if (!isPlainRecord(info)) {
        throw new Error('Malformed catalog inspection response.');
      }
      this.renderCatalogInspectCard(info);
    } catch (err) {
      if (this.destroyed || reqId !== this.catInspectReqId) return;
      this.catInspectCardEl.dataset.inspectState = 'error';
      this.catInspectCardEl.classList.remove('is-loading');
      this.catInspectCardEl.classList.add('is-error');
      this.catInspectCardEl.innerHTML = `<div class="sim-inspect-path mono" role="alert">${escapeHtml(err instanceof Error ? err.message : String(err))}</div>`;
    }
  }

  private renderCatalogInspectCard(info: CatalogInspectResponse): void {
    this.catInspectCardEl.hidden = false;
    this.catInspectCardEl.dataset.inspectState = 'ready';
    this.catInspectCardEl.classList.remove('is-loading', 'is-error');

    const infoPath = typeof info.path === 'string' ? info.path : '';
    const infoName = typeof info.name === 'string' ? info.name : basenameOf(infoPath);

    if (info.is_dir && Array.isArray(info.files)) {
      const files = info.files.filter((f) => isPlainRecord(f));
      const chips = files
        .slice(0, 8)
        .map(
          (f) =>
            `<span class="sim-field-chip mono">${escapeHtml(String(f.name ?? ''))} (${escapeHtml(String(f.family_label ?? f.family ?? 'Catalog'))}, ${formatFiniteCount(f.row_count)} rows)</span>`,
        )
        .join('');
      const fileCount = asNumber(info.file_count);
      this.catInspectCardEl.innerHTML = `
        <div class="sim-inspect-top">
          <div class="sim-inspect-id">
            <span class="sim-code-badge">Catalog Folder</span>
            <span class="sim-inspect-name mono">${escapeHtml(basenameOf(infoPath))}</span>
          </div>
          <div class="sim-inspect-pills">
            <span class="sim-meta-pill mono">${fileCount !== null && fileCount >= 0 ? Math.round(fileCount) : files.length} files</span>
            <span class="sim-meta-pill is-latency mono">${formatFiniteFixed(info.inspect_ms, 1)} ms</span>
          </div>
        </div>
        <div class="sim-fields-wrap">${chips || '<span class="sim-inspect-path">No supported catalog files found</span>'}</div>
      `;
      return;
    }

    const datasets = Array.isArray(info.datasets) ? info.datasets.filter((d) => isPlainRecord(d)) : [];
    const dsChips = datasets
      .slice(0, 10)
      .map((d) => `<span class="sim-field-chip mono">${escapeHtml(String(d.name ?? ''))}</span>`)
      .join('');
    const extraDs = Math.max(0, datasets.length - 10);
    const availSnaps = Array.isArray(info.available_snapshots)
      ? info.available_snapshots.filter((s) => typeof s === 'number' && Number.isFinite(s))
      : [];
    const snapText =
      info.snapshot_num !== undefined && info.snapshot_num !== null && Number.isFinite(info.snapshot_num)
        ? `Snap ${Math.round(info.snapshot_num)}`
        : availSnaps.length > 0
          ? `Snaps: ${availSnaps.slice(-4).join(', ')}`
          : 'Single table';

    this.catInspectCardEl.innerHTML = `
      <div class="sim-inspect-top">
        <div class="sim-inspect-id">
          <span class="sim-code-badge">${escapeHtml(String(info.family_label ?? info.family ?? 'Tabular Catalog'))}</span>
          <span class="sim-inspect-name mono" data-tooltip="${escapeHtml(infoPath)}">${escapeHtml(infoName)}</span>
        </div>
        <div class="sim-inspect-pills">
          <span class="sim-meta-pill mono">${formatFiniteCount(info.row_count)} rows</span>
          <span class="sim-meta-pill mono">${escapeHtml(snapText)}</span>
          <span class="sim-meta-pill is-latency mono">${formatFiniteFixed(info.inspect_ms, 1)} ms</span>
        </div>
      </div>
      <div class="sim-meta-strip">
        <span class="sim-meta-kv"><span class="sim-meta-k">ID Key</span><span class="sim-meta-v mono">${escapeHtml(String(info.id_dataset ?? 'row_index'))}</span></span>
        <span class="sim-meta-kv"><span class="sim-meta-k">Group</span><span class="sim-meta-v mono">${escapeHtml(String(info.default_group ?? '/'))}</span></span>
      </div>
      ${dsChips ? `<div class="sim-fields-wrap"><span class="sim-fields-label">Columns</span>${dsChips}${extraDs > 0 ? `<span class="sim-field-chip mono">+${extraDs} more</span>` : ''}</div>` : ''}
    `;
  }

  private async attachCatalogPath(path: string): Promise<void> {
    if (this.destroyed) return;
    const valid = validateLocalPath(path);
    if (!valid.ok) {
      this.catFeedbackEl.classList.add('is-error');
      this.catFeedbackEl.textContent = valid.error;
      return;
    }
    const snapParsed = parseOptionalSnapshot(this.catSnapInput.value);
    if (!snapParsed.ok) {
      this.catFeedbackEl.classList.add('is-error');
      this.catFeedbackEl.textContent = snapParsed.error;
      return;
    }
    const cleanPath = valid.path;
    const opSeq = ++this.catOpSeq;
    this.catOpInFlight = true;
    this.catFeedbackEl.classList.remove('is-error');
    this.catFeedbackEl.textContent = `Loading & auto-joining ${basenameOf(cleanPath)}…`;
    try {
      const ov = await loadSupplementaryCatalogs({
        paths: [cleanPath],
        snapshot: snapParsed.value,
        join_mode: this.catJoinMode,
        append: (this.catOverview?.loaded_count ?? 0) > 0,
      });
      if (this.destroyed || opSeq !== this.catOpSeq) return;
      if (!isPlainRecord(ov)) {
        throw new Error('Malformed catalog overview response.');
      }
      this.catOverview = ov;
      this.renderAttachedCatalogs();
      const loadedCount = formatFiniteCount(ov.loaded_count);
      const colCount = Array.isArray(ov.columns) ? ov.columns.length : 0;
      this.catFeedbackEl.textContent = `Joined ${loadedCount} tables (${formatFiniteCount(ov.row_count)} rows, ${colCount} columns) in ${formatFiniteFixed(ov.join_elapsed_ms, 1)} ms`;
      this.opts.onNotify?.(
        'Attached supplementary catalog',
        `${loadedCount} tables, ${colCount} joined columns`,
      );
    } catch (err) {
      if (this.destroyed || opSeq !== this.catOpSeq) return;
      this.catFeedbackEl.classList.add('is-error');
      this.catFeedbackEl.textContent = `Catalog load failed: ${err instanceof Error ? err.message : String(err)}`;
    } finally {
      if (opSeq === this.catOpSeq) {
        this.catOpInFlight = false;
      }
    }
  }

  private async loadDemoTngBundle(): Promise<void> {
    if (this.destroyed) return;
    const opSeq = ++this.catOpSeq;
    this.catOpInFlight = true;
    this.catFeedbackEl.classList.remove('is-error');
    this.catFeedbackEl.textContent = 'Loading Demo TNG50-1 Snap 99 Supplementary Bundle…';
    try {
      const ov = await loadSupplementaryCatalogs({
        demo_bundle: 'tng50-supp',
        join_mode: this.catJoinMode,
        append: false,
      });
      if (this.destroyed || opSeq !== this.catOpSeq) return;
      if (!isPlainRecord(ov)) {
        throw new Error('Malformed catalog overview response.');
      }
      this.catOverview = ov;
      this.renderAttachedCatalogs();
      const loadedCount = formatFiniteCount(ov.loaded_count);
      const colCount = Array.isArray(ov.columns) ? ov.columns.length : 0;
      this.catFeedbackEl.textContent = `Loaded TNG50-1 Demo Bundle: ${loadedCount} joined tables, ${formatFiniteCount(ov.row_count)} subhalos, ${colCount} columns (${formatFiniteFixed(ov.join_elapsed_ms, 1)} ms)`;
      this.opts.onNotify?.(
        'Loaded TNG50-1 Supplementary Bundle',
        `${loadedCount} catalogs, ${formatFiniteCount(ov.row_count)} subhalos`,
      );
    } catch (err) {
      if (this.destroyed || opSeq !== this.catOpSeq) return;
      this.catFeedbackEl.classList.add('is-error');
      this.catFeedbackEl.textContent = `Failed to load demo bundle: ${err instanceof Error ? err.message : String(err)}`;
    } finally {
      if (opSeq === this.catOpSeq) {
        this.catOpInFlight = false;
      }
    }
  }

  private async clearAllCatalogs(): Promise<void> {
    if (this.destroyed) return;
    const opSeq = ++this.catOpSeq;
    try {
      await clearSupplementaryCatalogs();
      if (this.destroyed || opSeq !== this.catOpSeq) return;
      this.catOverview = null;
      this.catInspectCardEl.hidden = true;
      this.catInspectCardEl.dataset.inspectState = 'idle';
      this.catFeedbackEl.classList.remove('is-error');
      this.catFeedbackEl.textContent = 'Cleared attached session catalogs.';
    } catch (err) {
      if (this.destroyed || opSeq !== this.catOpSeq) return;
      this.catFeedbackEl.classList.add('is-error');
      this.catFeedbackEl.textContent = `Clear failed: ${err instanceof Error ? err.message : String(err)}`;
    }
  }

  destroy(): void {
    if (this.destroyed) return;
    this.close({ silent: true });
    this.destroyed = true;
    this.cancelPendingWork();
    if (this.dndOverlayRafId !== null) {
      cancelAnimationFrame(this.dndOverlayRafId);
      this.dndOverlayRafId = null;
    }
    this._unbindBackdrop?.();
    this._unbindBackdrop = null;
    this._unsubCatalog?.();
    this._unsubCatalog = null;
    this.tngTab?.destroy();
    this.dreamsTab?.destroy();
    this._focusTrap?.destroy();
    this._focusTrap = null;
    this._unsubStore?.();
    this._unsubStore = null;
    this.el.remove();
  }
}
