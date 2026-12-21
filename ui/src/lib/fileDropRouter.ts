import type { WorkspaceId } from '../state/workspaceRouter';
import type { IonSpectrum } from '../types';
import type { WcsParams, WcsProjection } from './fitsObservatoryMath';

export const MAX_DROPPED_FITS_BYTES = 128 * 1024 * 1024;
export const MAX_DROPPED_TEXT_BYTES = 32 * 1024 * 1024;
export const MAX_FITS_DIMENSION = 16384;
export const MAX_FITS_PIXELS = 16_777_216;

const VALID_FITS_BITPIX = new Set<number>([8, 16, 32, -32, -64]);
const C_KMS = 299792.458;

export type DroppedFileCategory =
  | 'fits'
  | 'hdf5'
  | 'spectrum-table'
  | 'ds9-region'
  | 'numpy-volume'
  | 'universal-importer'
  | 'unknown';

export type DroppedFileLoader =
  | 'fits-2d'
  | 'hdf5-sim'
  | 'spectra-table'
  | 'ds9-region'
  | 'universal-importer';

export interface DroppedFileRoute {
  category: DroppedFileCategory;
  targetWorkspace: WorkspaceId;
  loader: DroppedFileLoader;
  label: string;
  filename: string;
  extension: string;
  supported: boolean;
}

export interface ParsedSimpleFits2D {
  width: number;
  height: number;
  values: Float32Array;
  bitpix: number;
  objectName: string;
  bunit: string;
  raDeg?: number;
  decDeg?: number;
  pixScaleArcsec?: number;
  pixScaleKpc?: number;
  redshift?: number;
  ctype1?: string;
  ctype2?: string;
  cunit1?: string;
  cunit2?: string;
  wcs?: WcsParams;
}

export interface ParsedSpectrumTable {
  filename: string;
  xLabel: string;
  yLabel: string;
  x: Float32Array;
  y: Float32Array;
  rowCount: number;
}

function stripControlChars(value: string): string {
  let out = '';
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code >= 0x20 && code !== 0x7f) {
      out += value[i];
    }
  }
  return out;
}

function dirKeyOfPath(pathOrName: string): string {
  const cleaned = stripControlChars(pathOrName).trim().replace(/[\\/]+$/, '');
  const lastSep = Math.max(cleaned.lastIndexOf('/'), cleaned.lastIndexOf('\\'));
  if (lastSep < 0) return '';
  const dir = cleaned.slice(0, lastSep).replace(/\\/g, '/').replace(/\/+$/, '');
  return dir || (cleaned.startsWith('/') || cleaned.startsWith('\\') ? '/' : '');
}

export function basenameOfPath(pathOrName: string): string {
  if (typeof pathOrName !== 'string') return '';
  const cleaned = stripControlChars(pathOrName).trim().replace(/[\\/]+$/, '');
  if (!cleaned) return '';
  const parts = cleaned.split(/[\\/]/);
  const last = (parts[parts.length - 1] ?? '').trim();
  if (!last || last === '.' || last === '..') return '';
  return last;
}

export function extractFileExtension(filenameOrPath: string): string {
  const base = basenameOfPath(filenameOrPath).trim().toLowerCase();
  if (base.length > 8 && base.endsWith('.fits.gz')) return '.fits.gz';
  if (base.length > 7 && base.endsWith('.fit.gz')) return '.fit.gz';
  if (base.length > 7 && base.endsWith('.fts.gz')) return '.fts.gz';
  const dotIdx = base.lastIndexOf('.');
  if (dotIdx <= 0 || dotIdx === base.length - 1) return '';
  return base.slice(dotIdx);
}

export function classifyDroppedFile(filenameOrPath: string): DroppedFileRoute {
  if (typeof filenameOrPath !== 'string' || filenameOrPath.includes('\0')) {
    return {
      category: 'unknown',
      targetWorkspace: 'cgm',
      loader: 'universal-importer',
      label: 'Unsupported File',
      filename: typeof filenameOrPath === 'string' ? basenameOfPath(filenameOrPath) : '',
      extension: '',
      supported: false,
    };
  }
  const filename = basenameOfPath(filenameOrPath).trim();
  if (!filename) {
    return {
      category: 'unknown',
      targetWorkspace: 'cgm',
      loader: 'universal-importer',
      label: 'Unsupported File',
      filename: '',
      extension: '',
      supported: false,
    };
  }
  const ext = extractFileExtension(filename);
  const sanitizedPath = stripControlChars(filenameOrPath).trim().replace(/[\\/]+$/, '');

  if (
    ext === '.fits' ||
    ext === '.fit' ||
    ext === '.fts' ||
    ext === '.fits.gz' ||
    ext === '.fit.gz' ||
    ext === '.fts.gz'
  ) {
    return {
      category: 'fits',
      targetWorkspace: 'fits',
      loader: 'fits-2d',
      label: '2D FITS Image',
      filename,
      extension: ext,
      supported: true,
    };
  }

  if (
    ext === '.hdf5' ||
    ext === '.h5' ||
    ext === '.cgs1' ||
    ext === '.cgs-snap' ||
    /(?:^|[\\/])(?:snapdir[_-][^\\/]*|output_\d+[^\\/]*)$/i.test(sanitizedPath)
  ) {
    return {
      category: 'hdf5',
      targetWorkspace: 'cgm',
      loader: 'hdf5-sim',
      label: 'HDF5 Simulation',
      filename,
      extension: ext,
      supported: true,
    };
  }

  if (ext === '.npz' || ext === '.npy') {
    return {
      category: 'numpy-volume',
      targetWorkspace: 'cgm',
      loader: 'hdf5-sim',
      label: 'NumPy Volume',
      filename,
      extension: ext,
      supported: true,
    };
  }

  if (ext === '.csv' || ext === '.tsv' || ext === '.dat') {
    return {
      category: 'spectrum-table',
      targetWorkspace: 'spectra',
      loader: 'spectra-table',
      label: '1D Spectrum Table',
      filename,
      extension: ext,
      supported: true,
    };
  }

  if (ext === '.reg') {
    return {
      category: 'ds9-region',
      targetWorkspace: 'fits',
      loader: 'ds9-region',
      label: 'DS9 Region File',
      filename,
      extension: ext,
      supported: true,
    };
  }

  const universalImporterExts = new Set([
    '.ecsv',
    '.tipsy',
    '.std',
    '.enzo',
    '.ipac',
    '.tbl',
    '.tab',
    '.arrow',
    '.ipc',
    '.cgsarrow',
    '.hierarchy',
    '.ramses',
    '.hydro',
  ]);
  const isRamsesInfoTxt = /^info_.*\.txt$/i.test(filename);
  const isEnzoParam = /^(?:dd|rd)\d+$/i.test(filename);
  if (universalImporterExts.has(ext) || isRamsesInfoTxt || isEnzoParam) {
    return {
      category: 'universal-importer',
      targetWorkspace: 'cgm',
      loader: 'universal-importer',
      label: 'Simulation / Table Import',
      filename,
      extension: ext,
      supported: true,
    };
  }

  return {
    category: 'unknown',
    targetWorkspace: 'cgm',
    loader: 'universal-importer',
    label: 'Unsupported File',
    filename,
    extension: ext,
    supported: false,
  };
}

export interface DroppedFileEntry<T = string> {
  item: T;
  name: string;
  route: DroppedFileRoute;
}

export interface MultiFileDropPlan<T = string> {
  routes: DroppedFileEntry<T>[];
  unsupported: DroppedFileEntry<T>[];
  collapsedShardGroups: number;
}

export interface BrowserDropItemLike {
  kind?: string;
  webkitGetAsEntry?: () => { isDirectory?: boolean; isFile?: boolean; name?: string } | null;
}

export interface BrowserDropFileLike {
  name: string;
  size: number;
  type?: string;
}

/**
 * Parse `<prefix>.<digits>.(hdf5|h5)` so multi-shard snapshot drops collapse to one load.
 */
export function parseHdf5ShardName(
  filenameOrPath: string,
): { groupKey: string; shardIndex: number } | null {
  if (typeof filenameOrPath !== 'string' || filenameOrPath.includes('\0')) return null;
  const base = basenameOfPath(filenameOrPath).trim();
  const match = base.match(/^(.+)\.(\d+)\.(hdf5|h5)$/i);
  if (!match) return null;
  const shardIndex = Number.parseInt(match[2], 10);
  if (!Number.isSafeInteger(shardIndex) || shardIndex < 0) return null;
  return {
    groupKey: `${match[1].toLowerCase()}.${match[3].toLowerCase()}`,
    shardIndex,
  };
}

const CATEGORY_LOAD_PRIORITY: Record<DroppedFileCategory, number> = {
  fits: 0,
  hdf5: 1,
  'numpy-volume': 1,
  'universal-importer': 2,
  'spectrum-table': 3,
  'ds9-region': 4,
  unknown: 5,
};

/**
 * Route a batch of dropped files: collapses multi-shard HDF5 siblings to their lowest-index
 * shard and orders compatible companion files (e.g. `.fits` before `.reg`) deterministically.
 */
export function planMultiFileDrop<T>(
  items: readonly T[],
  getName: (item: T) => string,
): MultiFileDropPlan<T> {
  if (!Array.isArray(items) || typeof getName !== 'function') {
    return { routes: [], unsupported: [], collapsedShardGroups: 0 };
  }
  const supported: DroppedFileEntry<T>[] = [];
  const unsupported: DroppedFileEntry<T>[] = [];

  for (const item of items) {
    if (item === null || item === undefined) continue;
    const name = getName(item);
    if (typeof name !== 'string' || basenameOfPath(name).length === 0) continue;
    const route = classifyDroppedFile(name);
    const entry: DroppedFileEntry<T> = { item, name, route };
    if (route.supported) {
      supported.push(entry);
    } else {
      unsupported.push(entry);
    }
  }

  // Collapse multi-shard HDF5 drops (e.g. snap_099.0.hdf5 + snap_099.1.hdf5) to the lowest shard index
  // within the same directory so identically named snapshots in separate folders stay distinct.
  const shardGroups = new Map<string, Array<{ entry: DroppedFileEntry<T>; shardIndex: number; order: number }>>();
  const deduped: Array<{ entry: DroppedFileEntry<T>; order: number }> = [];

  supported.forEach((entry, order) => {
    if (entry.route.category === 'hdf5') {
      const shard = parseHdf5ShardName(entry.name);
      if (shard) {
        const scopedKey = `${dirKeyOfPath(entry.name)}\0${shard.groupKey}`;
        const list = shardGroups.get(scopedKey) ?? [];
        list.push({ entry, shardIndex: shard.shardIndex, order });
        shardGroups.set(scopedKey, list);
        return;
      }
    }
    deduped.push({ entry, order });
  });

  let collapsedShardGroups = 0;
  for (const group of shardGroups.values()) {
    group.sort((a, b) => a.shardIndex - b.shardIndex || a.order - b.order);
    if (group.length > 1) collapsedShardGroups += 1;
    deduped.push({ entry: group[0].entry, order: group[0].order });
  }

  deduped.sort((a, b) => {
    const pa = CATEGORY_LOAD_PRIORITY[a.entry.route.category];
    const pb = CATEGORY_LOAD_PRIORITY[b.entry.route.category];
    return pa - pb || a.order - b.order;
  });

  return {
    routes: deduped.map((d) => d.entry),
    unsupported,
    collapsedShardGroups,
  };
}

/**
 * Detect a dropped directory in browser DnD via `webkitGetAsEntry()?.isDirectory`,
 * falling back to 0-byte extensionless `File` heuristics when `items` is unavailable.
 */
export function isBrowserDirectoryEntry(
  file: BrowserDropFileLike,
  item?: BrowserDropItemLike | null,
): boolean {
  if (item && typeof item.webkitGetAsEntry === 'function') {
    try {
      const entry = item.webkitGetAsEntry();
      if (entry && typeof entry.isDirectory === 'boolean') {
        return entry.isDirectory;
      }
    } catch {
      // fall through to 0-byte heuristic
    }
  }
  if (!file || typeof file !== 'object') return false;
  const ext = extractFileExtension(typeof file.name === 'string' ? file.name : '');
  return file.size === 0 && (file.type ?? '') === '' && ext === '';
}

export function getFolderDropRejectionMessage(folderName: string): string {
  const label = basenameOfPath(folderName).trim() || 'folder';
  return `Folder "${label}" cannot be uploaded directly in the browser (0-byte directory entry). Open it by local path in Open Simulation or use the desktop app.`;
}

export function isSupportedDroppedFile(filenameOrPath: string): boolean {
  return classifyDroppedFile(filenameOrPath).supported;
}

export function pickPrimaryDroppedFile(names: readonly string[]): DroppedFileRoute | null {
  if (!Array.isArray(names)) return null;
  const cleaned = names.filter((n) => typeof n === 'string' && basenameOfPath(n).length > 0);
  if (cleaned.length === 0) return null;
  const plan = planMultiFileDrop(cleaned, (n) => n);
  return plan.routes[0]?.route ?? plan.unsupported[0]?.route ?? null;
}

export interface DroppedFileSizeCheck {
  allowed: boolean;
  maxBytes: number;
  actualBytes: number;
  title?: string;
  message?: string;
}

export function getMaxDroppedBytesForCategory(category: DroppedFileCategory): number | null {
  if (category === 'fits') return MAX_DROPPED_FITS_BYTES;
  if (
    category === 'ds9-region' ||
    category === 'spectrum-table' ||
    category === 'universal-importer'
  ) {
    return MAX_DROPPED_TEXT_BYTES;
  }
  return null;
}

export function checkDroppedFileSize(
  fileOrSize: Pick<BrowserDropFileLike, 'name' | 'size'>,
  route?: DroppedFileRoute,
): DroppedFileSizeCheck {
  if (!fileOrSize || typeof fileOrSize !== 'object') {
    return {
      allowed: false,
      maxBytes: 0,
      actualBytes: 0,
      title: 'Invalid dropped file',
      message: 'No file metadata was provided',
    };
  }
  const resolvedRoute =
    route ?? classifyDroppedFile(typeof fileOrSize.name === 'string' ? fileOrSize.name : '');
  const displayName = resolvedRoute.filename || 'file';
  const maxBytes = getMaxDroppedBytesForCategory(resolvedRoute.category);
  const rawSize = fileOrSize.size;
  if (typeof rawSize !== 'number' || Number.isNaN(rawSize) || rawSize < 0) {
    return {
      allowed: false,
      maxBytes: maxBytes ?? 0,
      actualBytes: 0,
      title: 'Invalid file size',
      message: `${displayName} reported an invalid size`,
    };
  }
  const actualBytes = rawSize;
  if (maxBytes === null) {
    if (!Number.isFinite(actualBytes)) {
      return {
        allowed: false,
        maxBytes: 0,
        actualBytes,
        title: 'Invalid file size',
        message: `${displayName} reported an invalid size`,
      };
    }
    return { allowed: true, maxBytes: Number.POSITIVE_INFINITY, actualBytes };
  }
  if (actualBytes <= maxBytes) {
    return { allowed: true, maxBytes, actualBytes };
  }
  const limitMb = Math.round(maxBytes / (1024 * 1024));
  const actualMb = Number.isFinite(actualBytes) ? (actualBytes / (1024 * 1024)).toFixed(1) : 'infinite';
  if (resolvedRoute.category === 'fits') {
    return {
      allowed: false,
      maxBytes,
      actualBytes,
      title: 'FITS file too large for quick 2D loader',
      message: `${displayName} (${actualMb} MB) exceeds ${limitMb} MB; open in IFU Cube for streaming`,
    };
  }
  if (resolvedRoute.category === 'ds9-region') {
    return {
      allowed: false,
      maxBytes,
      actualBytes,
      title: 'DS9 region file too large',
      message: `${displayName} (${actualMb} MB) exceeds ${limitMb} MB limit`,
    };
  }
  if (resolvedRoute.category === 'spectrum-table') {
    return {
      allowed: false,
      maxBytes,
      actualBytes,
      title: 'Spectrum table too large for browser drop',
      message: `${displayName} (${actualMb} MB) exceeds ${limitMb} MB limit; enter its local path in Universal Importer instead`,
    };
  }
  return {
    allowed: false,
    maxBytes,
    actualBytes,
    title: 'File too large for browser upload',
    message: `${displayName} (${actualMb} MB) exceeds ${limitMb} MB limit; enter its local path instead`,
  };
}

export function isGzippedFitsFilename(filenameOrPath: string): boolean {
  const ext = extractFileExtension(filenameOrPath);
  return ext === '.fits.gz' || ext === '.fit.gz' || ext === '.fts.gz';
}

export function isGzipBuffer(buffer: ArrayBuffer): boolean {
  if (!buffer || typeof buffer.byteLength !== 'number' || buffer.byteLength < 2) return false;
  try {
    const view = new Uint8Array(buffer, 0, 2);
    return view[0] === 0x1f && view[1] === 0x8b;
  } catch {
    return false;
  }
}

/**
 * Decompress a gzip-compressed ArrayBuffer using the standard Web Streams API
 * while enforcing a strict maximum output byte cap against gzip bombs.
 */
export async function decompressGzipBuffer(
  buffer: ArrayBuffer,
  maxBytes: number = MAX_DROPPED_FITS_BYTES,
): Promise<ArrayBuffer | null> {
  if (typeof DecompressionStream === 'undefined') return null;
  if (!buffer || typeof buffer.byteLength !== 'number' || buffer.byteLength === 0) return null;
  if (typeof maxBytes !== 'number' || !Number.isFinite(maxBytes) || maxBytes < 0) return null;
  let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  try {
    const ds = new DecompressionStream('gzip');
    const source = new Blob([buffer]).stream().pipeThrough(ds);
    reader = source.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        try {
          await reader.cancel();
        } catch {
          // ignore cancel error
        }
        return null;
      }
      chunks.push(value);
    }

    const out = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      out.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return out.buffer;
  } catch {
    try {
      await reader?.cancel();
    } catch {
      // ignore cancel error
    }
    return null;
  } finally {
    try {
      reader?.releaseLock();
    } catch {
      // ignore releaseLock error
    }
  }
}

/**
 * Lightweight uncompressed FITS 2D primary-HDU parser for instant browser drag-and-drop.
 * Supports BITPIX = 8, 16, 32, -32, -64 and NAXIS >= 2 (takes first 2D slice for cubes).
 */
export function parseSimpleFits2D(buffer: ArrayBuffer, fallbackName = 'Dropped FITS'): ParsedSimpleFits2D | null {
  if (
    !buffer ||
    typeof buffer.byteLength !== 'number' ||
    buffer.byteLength < 2880 ||
    buffer.byteLength > MAX_DROPPED_FITS_BYTES
  ) {
    return null;
  }
  const bytes = new Uint8Array(buffer);
  const decoder = new TextDecoder('ascii');

  let offset = 0;
  let endFound = false;
  const headers = new Map<string, string>();

  const parseQuotedCardValue = (afterEq: string): string => {
    // FITS single-quoted string with '' escape decoding
    let out = '';
    let idx = 1;
    while (idx < afterEq.length) {
      const ch = afterEq[idx];
      if (ch === "'") {
        if (afterEq[idx + 1] === "'") {
          out += "'";
          idx += 2;
        } else {
          break;
        }
      } else {
        out += ch;
        idx += 1;
      }
    }
    return `'${out}'`;
  };

  while (offset + 2880 <= bytes.byteLength && !endFound) {
    const block = decoder.decode(bytes.subarray(offset, offset + 2880));
    for (let i = 0; i < 2880; i += 80) {
      const card = block.slice(i, i + 80);
      const key = card.slice(0, 8).trim();
      if (key === 'END' && !(card[8] === '=' && card[9] === ' ')) {
        endFound = true;
        break;
      }
      if (card[8] === '=' && card[9] === ' ') {
        const afterEq = card.slice(10).trimStart();
        if (afterEq.startsWith("'")) {
          headers.set(key, parseQuotedCardValue(afterEq));
        } else {
          const rawVal = afterEq.split('/')[0].trim();
          headers.set(key, rawVal);
        }
      }
    }
    offset += 2880;
  }

  if (!endFound) return null;
  const bitpix = parseInt(headers.get('BITPIX') ?? '', 10);
  const naxis = parseInt(headers.get('NAXIS') ?? '', 10);
  const naxis1 = parseInt(headers.get('NAXIS1') ?? '', 10);
  const naxis2 = parseInt(headers.get('NAXIS2') ?? '', 10);
  if (
    !VALID_FITS_BITPIX.has(bitpix) ||
    !Number.isFinite(naxis) ||
    naxis < 2 ||
    !Number.isFinite(naxis1) ||
    !Number.isFinite(naxis2) ||
    naxis1 <= 0 ||
    naxis2 <= 0 ||
    naxis1 > MAX_FITS_DIMENSION ||
    naxis2 > MAX_FITS_DIMENSION
  ) {
    return null;
  }

  const count = naxis1 * naxis2;
  if (!Number.isSafeInteger(count) || count > MAX_FITS_PIXELS) return null;

  const bytesPerPix = Math.abs(bitpix) / 8;
  const dataBytes = count * bytesPerPix;
  if (!Number.isSafeInteger(dataBytes) || offset + dataBytes > buffer.byteLength) return null;

  const parseFinite = (key: string): number | undefined => {
    const raw = headers.get(key)?.trim();
    if (!raw) return undefined;
    // Normalize legacy Fortran 'D'/'d' exponents (e.g. 1.0D+03 -> 1.0E+03)
    const normalized = raw.replace(/[Dd](?=[+-]?\d)/g, 'E');
    const n = Number(normalized);
    return Number.isFinite(n) ? n : undefined;
  };

  const bscale = parseFinite('BSCALE') ?? 1;
  const bzero = parseFinite('BZERO') ?? 0;
  const blankRaw = bitpix > 0 ? parseFinite('BLANK') : undefined;
  const blankInt = blankRaw !== undefined && Number.isInteger(blankRaw) ? blankRaw : undefined;

  const view = new DataView(buffer, offset, count * bytesPerPix);
  const values = new Float32Array(count);

  for (let i = 0; i < count; i++) {
    let raw = 0;
    const pos = i * bytesPerPix;
    if (bitpix === -32) {
      raw = view.getFloat32(pos, false);
    } else if (bitpix === -64) {
      raw = view.getFloat64(pos, false);
    } else if (bitpix === 16) {
      raw = view.getInt16(pos, false);
    } else if (bitpix === 32) {
      raw = view.getInt32(pos, false);
    } else if (bitpix === 8) {
      raw = view.getUint8(pos);
    } else {
      return null;
    }
    if (blankInt !== undefined && raw === blankInt) {
      values[i] = Number.NaN;
    } else {
      values[i] = Number.isFinite(raw) ? raw * bscale + bzero : Number.NaN;
    }
  }

  const stripQuotes = (s: string | undefined, fallback: string) => {
    if (!s) return fallback;
    const trimmed = s.trim();
    if (trimmed.startsWith("'") && trimmed.endsWith("'")) {
      return trimmed.slice(1, -1).trim() || fallback;
    }
    return trimmed || fallback;
  };

  const ctype1 = stripQuotes(headers.get('CTYPE1'), '');
  const ctype2 = stripQuotes(headers.get('CTYPE2'), '');
  const cunit1 = stripQuotes(headers.get('CUNIT1'), '');
  const cunit2 = stripQuotes(headers.get('CUNIT2'), '');
  const redshiftRaw = parseFinite('REDSHIFT') ?? parseFinite('Z');
  const redshift = redshiftRaw !== undefined && redshiftRaw >= 0 ? redshiftRaw : undefined;

  const physicalUnitToKpc = (u: string): number | undefined => {
    const norm = u.trim().toLowerCase();
    if (norm === 'kpc') return 1;
    if (norm === 'pc') return 1e-3;
    if (norm === 'mpc') return 1e3;
    return undefined;
  };

  const angularUnitToDeg = (u: string): number | undefined => {
    const norm = u.trim().toLowerCase();
    if (norm === '' || norm === 'deg' || norm === 'degree' || norm === 'degrees') return 1;
    if (norm === 'arcsec' || norm === 'arcsecond' || norm === 'arcseconds' || norm === '"') {
      return 1 / 3600;
    }
    if (norm === 'arcmin' || norm === 'arcminute' || norm === 'arcminutes' || norm === "'") {
      return 1 / 60;
    }
    if (norm === 'rad' || norm === 'radian' || norm === 'radians') {
      return 180 / Math.PI;
    }
    return undefined;
  };

  const inferProjection = (ct1: string, ct2: string): WcsProjection | undefined => {
    const norm = (ct: string) => ct.trim().toUpperCase().replace(/-SIP$/, '');
    const u1 = norm(ct1);
    const u2 = norm(ct2);
    const check = (u: string): WcsProjection | null => {
      if (u.endsWith('-TAN')) return 'TAN';
      if (u.endsWith('-SIN')) return 'SIN';
      if (u.endsWith('-CAR')) return 'CAR';
      return null;
    };
    const found = check(u1) ?? check(u2);
    if (found) return found;
    // Reject unknown explicit projection codes (e.g. -AIT, -ZEA, -ARC, -MOL) rather than misrouting to TAN
    const hasExplicitProj = /-[A-Z]{3}$/.test(u1) || /-[A-Z]{3}$/.test(u2);
    return hasExplicitProj ? undefined : 'TAN';
  };

  const kpcFactor1 = physicalUnitToKpc(cunit1);
  const kpcFactor2 = physicalUnitToKpc(cunit2);
  const ctype1Up = ctype1.toUpperCase();
  const ctype2Up = ctype2.toUpperCase();
  const isPhysicalCartesian =
    kpcFactor1 !== undefined ||
    kpcFactor2 !== undefined ||
    ctype1Up.startsWith('OFFSET') ||
    ctype2Up.startsWith('OFFSET') ||
    ctype1Up.startsWith('LINEAR') ||
    ctype2Up.startsWith('LINEAR') ||
    ctype1Up.endsWith('-KPC') ||
    ctype2Up.endsWith('-KPC') ||
    ctype1Up.endsWith('-PC') ||
    ctype2Up.endsWith('-PC') ||
    ctype1Up.endsWith('-MPC') ||
    ctype2Up.endsWith('-MPC') ||
    ctype1Up === 'PIXEL' ||
    ctype2Up === 'PIXEL';
  const hasExplicitCtype = ctype1Up.length > 0 || ctype2Up.length > 0;
  const isCelestialCtype =
    /^(RA|DEC|GLON|GLAT|ELON|ELAT|HLON|HLAT|SLON|SLAT|LON|LAT)/.test(ctype1Up) ||
    /^(RA|DEC|GLON|GLAT|ELON|ELAT|HLON|HLAT|SLON|SLAT|LON|LAT)/.test(ctype2Up);
  const allowCelestial = !hasExplicitCtype || isCelestialCtype;

  const crpix1 = parseFinite('CRPIX1') ?? (naxis1 + 1) * 0.5;
  const crpix2 = parseFinite('CRPIX2') ?? (naxis2 + 1) * 0.5;
  const crval1Raw = parseFinite('CRVAL1');
  const crval2Raw = parseFinite('CRVAL2');
  const cd11Raw = parseFinite('CD1_1');
  const cd12Raw = parseFinite('CD1_2');
  const cd21Raw = parseFinite('CD2_1');
  const cd22Raw = parseFinite('CD2_2');
  const hasCdMatrix =
    cd11Raw !== undefined ||
    cd12Raw !== undefined ||
    cd21Raw !== undefined ||
    cd22Raw !== undefined;
  const cdelt1Raw = parseFinite('CDELT1');
  const cdelt2Raw = parseFinite('CDELT2');

  let raDeg: number | undefined;
  let decDeg: number | undefined;
  let pixScaleArcsec: number | undefined;
  let pixScaleKpc: number | undefined;
  let wcs: WcsParams | undefined;

  if (isPhysicalCartesian) {
    const f1 = kpcFactor1 ?? kpcFactor2 ?? 1;
    const f2 = kpcFactor2 ?? kpcFactor1 ?? 1;
    if (hasCdMatrix) {
      const c11 = (cd11Raw ?? 0) * f1;
      const c12 = (cd12Raw ?? 0) * f1;
      const c21 = (cd21Raw ?? 0) * f2;
      const c22 = (cd22Raw ?? 0) * f2;
      const sx = Math.hypot(c11, c21);
      const sy = Math.hypot(c12, c22);
      const scale = sx > 0 && sy > 0 ? Math.sqrt(sx * sy) : sx || sy;
      if (scale > 0) pixScaleKpc = scale;
    } else if (cdelt1Raw !== undefined || cdelt2Raw !== undefined) {
      const sx = Math.abs((cdelt1Raw ?? cdelt2Raw ?? 0) * f1);
      const sy = Math.abs((cdelt2Raw ?? cdelt1Raw ?? 0) * f2);
      const scale = sx > 0 && sy > 0 ? Math.sqrt(sx * sy) : sx || sy;
      if (scale > 0) pixScaleKpc = scale;
    }
  } else if (allowCelestial) {
    const deg1 = angularUnitToDeg(cunit1) ?? 1;
    const deg2 = angularUnitToDeg(cunit2) ?? 1;
    const isLatAxis = (ct: string) => /^(DEC|GLAT|ELAT|HLAT|SLAT|LAT)(?:-|$)/.test(ct);
    const isLonAxis = (ct: string) => /^(RA|GLON|ELON|HLON|SLON|LON)(?:-|$)/.test(ct);
    const swappedAxes = isLatAxis(ctype1Up) && isLonAxis(ctype2Up);
    const proj = inferProjection(ctype1, ctype2);

    raDeg = swappedAxes
      ? crval2Raw !== undefined
        ? crval2Raw * deg2
        : undefined
      : crval1Raw !== undefined
        ? crval1Raw * deg1
        : undefined;
    decDeg = swappedAxes
      ? crval1Raw !== undefined
        ? crval1Raw * deg1
        : undefined
      : crval2Raw !== undefined
        ? crval2Raw * deg2
        : undefined;

    let degPerPix: number | undefined;
    if (hasCdMatrix) {
      const rawCd11 = (cd11Raw ?? 0) * deg1;
      const rawCd12 = (cd12Raw ?? 0) * deg1;
      const rawCd21 = (cd21Raw ?? 0) * deg2;
      const rawCd22 = (cd22Raw ?? 0) * deg2;
      // WcsParams always treats row 1 as longitude (RA) and row 2 as latitude (Dec)
      const [cd1_1, cd1_2, cd2_1, cd2_2] = swappedAxes
        ? [rawCd21, rawCd22, rawCd11, rawCd12]
        : [rawCd11, rawCd12, rawCd21, rawCd22];
      const sx = Math.hypot(cd1_1, cd2_1);
      const sy = Math.hypot(cd1_2, cd2_2);
      const scale = sx > 0 && sy > 0 ? Math.sqrt(sx * sy) : sx || sy;
      if (scale > 0) {
        degPerPix = scale;
        if (raDeg !== undefined && decDeg !== undefined && proj !== undefined) {
          wcs = {
            projection: proj,
            crpix1,
            crpix2,
            crval1: raDeg,
            crval2: decDeg,
            cd1_1,
            cd1_2,
            cd2_1,
            cd2_2,
          };
        }
      }
    } else if (cdelt1Raw !== undefined || cdelt2Raw !== undefined) {
      const cdelt1 =
        cdelt1Raw !== undefined
          ? cdelt1Raw * deg1
          : cdelt2Raw !== undefined
            ? -Math.abs(cdelt2Raw * deg2)
            : 0;
      const cdelt2 =
        cdelt2Raw !== undefined
          ? cdelt2Raw * deg2
          : cdelt1Raw !== undefined
            ? Math.abs(cdelt1Raw * deg1)
            : 0;
      const sx = Math.abs(cdelt1);
      const sy = Math.abs(cdelt2);
      const scale = sx > 0 && sy > 0 ? Math.sqrt(sx * sy) : sx || sy;
      if (scale > 0) {
        degPerPix = scale;
        if (raDeg !== undefined && decDeg !== undefined && proj !== undefined) {
          const pc1_1 = parseFinite('PC1_1');
          const pc1_2 = parseFinite('PC1_2');
          const pc2_1 = parseFinite('PC2_1');
          const pc2_2 = parseFinite('PC2_2');
          const crota2 = parseFinite('CROTA2');
          if (swappedAxes) {
            const hasPc =
              pc1_1 !== undefined ||
              pc1_2 !== undefined ||
              pc2_1 !== undefined ||
              pc2_2 !== undefined;
            let orig11 = cdelt1;
            let orig12 = 0;
            let orig21 = 0;
            let orig22 = cdelt2;
            if (hasPc) {
              orig11 = cdelt1 * (pc1_1 ?? 1);
              orig12 = cdelt1 * (pc1_2 ?? 0);
              orig21 = cdelt2 * (pc2_1 ?? 0);
              orig22 = cdelt2 * (pc2_2 ?? 1);
            } else if (crota2 !== undefined && crota2 !== 0) {
              const rho = (crota2 * Math.PI) / 180;
              const c = Math.cos(rho);
              const s = Math.sin(rho);
              orig11 = cdelt1 * c;
              orig12 = -cdelt2 * s;
              orig21 = cdelt1 * s;
              orig22 = cdelt2 * c;
            }
            wcs = {
              projection: proj,
              crpix1,
              crpix2,
              crval1: raDeg,
              crval2: decDeg,
              cd1_1: orig21,
              cd1_2: orig22,
              cd2_1: orig11,
              cd2_2: orig12,
            };
          } else {
            wcs = {
              projection: proj,
              crpix1,
              crpix2,
              crval1: raDeg,
              crval2: decDeg,
              cdelt1,
              cdelt2,
              pc1_1,
              pc1_2,
              pc2_1,
              pc2_2,
              crota2,
            };
          }
        }
      }
    }
    pixScaleArcsec = degPerPix ? degPerPix * 3600 : undefined;
  }

  const safeFallbackName =
    typeof fallbackName === 'string' ? stripControlChars(fallbackName).trim() || 'Dropped FITS' : 'Dropped FITS';
  const rawObjectName = stripControlChars(stripQuotes(headers.get('OBJECT'), safeFallbackName)).trim();
  const safeCtype1 = stripControlChars(ctype1);
  const safeCtype2 = stripControlChars(ctype2);
  const safeCunit1 = stripControlChars(cunit1);
  const safeCunit2 = stripControlChars(cunit2);
  return {
    width: naxis1,
    height: naxis2,
    values,
    bitpix,
    objectName: rawObjectName || safeFallbackName,
    bunit: stripControlChars(stripQuotes(headers.get('BUNIT'), 'counts')),
    raDeg,
    decDeg,
    pixScaleArcsec,
    pixScaleKpc,
    redshift,
    ctype1: safeCtype1 || undefined,
    ctype2: safeCtype2 || undefined,
    cunit1: safeCunit1 || undefined,
    cunit2: safeCunit2 || undefined,
    wcs,
  };
}

function normalizeTableHeaderName(raw: string): string {
  return raw
    .replace(/^\uFEFF/, '')
    .trim()
    .replace(/^["']|["']$/g, '')
    .replace(/\s*[\[(].*[\])]\s*$/, '')
    .trim()
    .toLowerCase();
}

function isSpectrumAxisHeader(col: string): boolean {
  return /(?:vel|wave|lam|freq|flux|spec|norm|int|tau|ew|mag|ab|jy|erg|err|continuum|rest|obs|km\/s|ang|nm|um|micron|channel|dv|lambda)/.test(
    col,
  );
}

function isSpatialOrGasCatalogHeader(cols: string[]): boolean {
  const set = new Set(cols);
  const hasSpatialTriplet =
    (set.has('x') && set.has('y') && set.has('z')) ||
    (set.has('x_kpc') && set.has('y_kpc')) ||
    (set.has('x_mpc') && set.has('y_mpc')) ||
    (set.has('pos_x') && set.has('pos_y')) ||
    cols.some((c) => c.startsWith('parttype0/coordinates') || c.startsWith('coordinates['));
  if (hasSpatialTriplet) return true;

  return cols.some((c) =>
    /^(?:n_h|nh|nh_cm3|rho|rho_cgs|rho_code|density|densities|t_k|temp_k|temperature|temperatures|internalenerg(?:y|ies)|u_int|hsml|hsml_kpc|hsmooth|smoothinglength(?:s)?|metallicity|metallicity_zsun|z_sun|z_solar|metals|sfr|sfr_msun_yr|bx|by|bz|bx_ug|by_ug|bz_ug)$/.test(
      c,
    ),
  );
}

/**
 * Parse a 2-column (or multi-column) CSV/TSV/ASCII 1D spectrum table.
 * Returns `null` for ECSV, IPAC, 3D spatial/gas catalogs, or >=4-column non-spectrum tables
 * so they route to the Universal Importer instead of the 1D Spectra workspace.
 */
export function parseSpectrumTableText(text: string, filename: string): ParsedSpectrumTable | null {
  if (typeof text !== 'string' || text.length === 0) return null;
  const safeFilename = typeof filename === 'string' ? basenameOfPath(filename) : '';
  const cleanText = text.replace(/^\uFEFF/, '');
  const lines = cleanText.split(/\r?\n/);
  for (const rawLine of lines.slice(0, 12)) {
    const trimmed = rawLine.trim();
    if (/^#\s*%ecsv/i.test(trimmed)) return null;
  }

  const xs: number[] = [];
  const ys: number[] = [];
  let xLabel = 'Velocity / Wavelength';
  let yLabel = 'Flux';
  let checkedFirstRow = false;

  for (const rawLine of lines) {
    const line = rawLine.replace(/^\uFEFF/, '').trim();
    if (!line || line.startsWith('#') || line.startsWith('\\')) continue;
    if (line.startsWith('|') && line.endsWith('|')) return null;

    const parts = line.includes('\t')
      ? line.split('\t')
      : line.includes(',')
        ? line.split(',')
        : line.split(/\s+/);
    if (parts.length < 2) continue;

    if (!checkedFirstRow) {
      checkedFirstRow = true;
      const normCols = parts.map(normalizeTableHeaderName);
      const firstTwoNumeric =
        parts[0].trim() !== '' &&
        parts[1].trim() !== '' &&
        Number.isFinite(Number(parts[0].trim())) &&
        Number.isFinite(Number(parts[1].trim()));
      if (!firstTwoNumeric && isSpatialOrGasCatalogHeader(normCols)) {
        return null;
      }
      if (parts.length >= 4 && (firstTwoNumeric || !normCols.slice(0, 2).some(isSpectrumAxisHeader))) {
        return null;
      }
    }

    const rawX = parts[0].trim();
    const rawY = parts[1].trim();
    if (rawX === '' || rawY === '') {
      if (xs.length === 0) {
        if (rawX) xLabel = rawX;
        if (rawY) yLabel = rawY;
      }
      continue;
    }
    const x = Number(rawX);
    const y = Number(rawY);
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      if (xs.length === 0) {
        xLabel = rawX || xLabel;
        yLabel = rawY || yLabel;
      }
      continue;
    }
    xs.push(x);
    ys.push(y);
  }

  if (xs.length < 4) return null;
  return {
    filename: safeFilename || 'spectrum',
    xLabel,
    yLabel,
    x: Float32Array.from(xs),
    y: Float32Array.from(ys),
    rowCount: xs.length,
  };
}

/**
 * Convert a parsed 1D CSV/TSV spectrum table into an IonSpectrum suitable for SpectraPane.
 */
export function spectrumTableToIonSpectrum(table: ParsedSpectrumTable): IonSpectrum {
  const n = Math.min(table.x.length, table.y.length);
  const pairs: Array<{ x: number; y: number }> = [];
  for (let i = 0; i < n; i++) {
    const x = table.x[i];
    const y = table.y[i];
    if (Number.isFinite(x) && Number.isFinite(y)) {
      pairs.push({ x, y });
    }
  }
  pairs.sort((a, b) => a.x - b.x);

  const minX = pairs.length > 0 ? pairs[0].x : -500;
  const maxX = pairs.length > 0 ? pairs[pairs.length - 1].x : 500;
  const midX = 0.5 * (minX + maxX);

  const xLabelLower = table.xLabel.toLowerCase();
  const isWavelengthAxis =
    /(wave|lam|ang|micron|\u03bcm|\u00b5m|(?:^|[^a-z])(?:nm|um)(?![a-z]))/.test(xLabelLower) ||
    (!/(vel|kms|km\/s|dv)/.test(xLabelLower) && minX > 100 && maxX > minX);

  const wavelengthToAngstromScale = /(?:micron|\u03bcm|\u00b5m|(?:^|[^a-z])um(?![a-z]))/.test(xLabelLower)
    ? 1e4
    : /(?:nanometer|(?:^|[^a-z])nm(?![a-z]))/.test(xLabelLower)
      ? 10
      : 1;

  const wavelengthA = isWavelengthAxis && midX > 0 ? midX * wavelengthToAngstromScale : 1215.67;
  const velocity = new Float32Array(pairs.length);
  for (let i = 0; i < pairs.length; i++) {
    if (isWavelengthAxis && midX > 0) {
      velocity[i] = (C_KMS * (pairs[i].x - midX)) / midX;
    } else if (minX > 0 || maxX < 0) {
      velocity[i] = pairs[i].x - midX;
    } else {
      velocity[i] = pairs[i].x;
    }
  }

  // Normalize flux only when it is clearly not already continuum-normalized
  const finiteYs = pairs.map((p) => p.y).filter((v) => Number.isFinite(v));
  const sortedYs = [...finiteYs].sort((a, b) => a - b);
  const p90 = sortedYs.length > 0 ? sortedYs[Math.min(sortedYs.length - 1, Math.floor(sortedYs.length * 0.9))] : 1;
  const maxY = sortedYs.length > 0 ? sortedYs[sortedYs.length - 1] : 1;
  const needsNorm = p90 > 0 && (maxY > 1.5 || maxY < 0.05);
  const normScale = needsNorm ? p90 : 1;

  const flux = new Float32Array(pairs.length);
  for (let i = 0; i < pairs.length; i++) {
    flux[i] = pairs[i].y / normScale;
  }

  // Trapezoidal equivalent width estimate (milli-Angstroms)
  let ewVel = 0;
  for (let i = 1; i < pairs.length; i++) {
    const dv = Math.abs(velocity[i] - velocity[i - 1]);
    const depth0 = Math.max(0, 1 - flux[i - 1]);
    const depth1 = Math.max(0, 1 - flux[i]);
    ewVel += 0.5 * (depth0 + depth1) * dv;
  }
  const ewMilliA = (ewVel / C_KMS) * wavelengthA * 1000;

  const baseLabel = basenameOfPath(table.filename).replace(/\.[^.]+$/, '') || 'Imported Spectrum';
  return {
    ionId: 'imported_table',
    label: baseLabel,
    band: 'UV',
    wavelengthA,
    velocity,
    intrinsic: flux,
    noisy: new Float32Array(flux),
    voigtFit: new Float32Array(flux),
    logNTotal: 0,
    ewMilliA: Number.isFinite(ewMilliA) ? ewMilliA : 0,
    components: [],
  };
}
