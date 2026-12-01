import type { WorkspaceId } from '../state/workspaceRouter';
import type { IonSpectrum } from '../types';

export const MAX_DROPPED_FITS_BYTES = 128 * 1024 * 1024;
export const MAX_DROPPED_TEXT_BYTES = 16 * 1024 * 1024;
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
}

export interface ParsedSpectrumTable {
  filename: string;
  xLabel: string;
  yLabel: string;
  x: Float32Array;
  y: Float32Array;
  rowCount: number;
}

export function basenameOfPath(pathOrName: string): string {
  const parts = pathOrName.split(/[\\/]/);
  return parts[parts.length - 1] || pathOrName;
}

export function extractFileExtension(filenameOrPath: string): string {
  const base = basenameOfPath(filenameOrPath).trim().toLowerCase();
  if (base.endsWith('.fits.gz')) return '.fits.gz';
  if (base.endsWith('.fit.gz')) return '.fit.gz';
  if (base.endsWith('.fts.gz')) return '.fts.gz';
  const dotIdx = base.lastIndexOf('.');
  if (dotIdx <= 0 || dotIdx === base.length - 1) return '';
  return base.slice(dotIdx);
}

export function classifyDroppedFile(filenameOrPath: string): DroppedFileRoute {
  const filename = basenameOfPath(filenameOrPath).trim();
  const ext = extractFileExtension(filename);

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
    ext === '.cgs-snap' ||
    /(?:^|[\\/])snapdir[_-][^\\/]*$/i.test(filenameOrPath.trim())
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

  if (ext === '.csv' || ext === '.tsv' || ext === '.dat' || ext === '.ecsv') {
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

export function isSupportedDroppedFile(filenameOrPath: string): boolean {
  return classifyDroppedFile(filenameOrPath).supported;
}

export function pickPrimaryDroppedFile(names: readonly string[]): DroppedFileRoute | null {
  const cleaned = names.filter((n) => typeof n === 'string' && n.trim().length > 0);
  if (cleaned.length === 0) return null;
  const routes = cleaned.map((name) => classifyDroppedFile(name));
  return routes.find((r) => r.supported) ?? routes[0] ?? null;
}

export function isGzippedFitsFilename(filenameOrPath: string): boolean {
  const ext = extractFileExtension(filenameOrPath);
  return ext === '.fits.gz' || ext === '.fit.gz' || ext === '.fts.gz';
}

export function isGzipBuffer(buffer: ArrayBuffer): boolean {
  if (buffer.byteLength < 2) return false;
  const view = new Uint8Array(buffer, 0, 2);
  return view[0] === 0x1f && view[1] === 0x8b;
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
  try {
    const ds = new DecompressionStream('gzip');
    const source = new Blob([buffer]).stream().pipeThrough(ds);
    const reader = source.getReader();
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
    return null;
  }
}

/**
 * Lightweight uncompressed FITS 2D primary-HDU parser for instant browser drag-and-drop.
 * Supports BITPIX = 8, 16, 32, -32, -64 and NAXIS >= 2 (takes first 2D slice for cubes).
 */
export function parseSimpleFits2D(buffer: ArrayBuffer, fallbackName = 'Dropped FITS'): ParsedSimpleFits2D | null {
  if (buffer.byteLength < 2880 || buffer.byteLength > MAX_DROPPED_FITS_BYTES) return null;
  const bytes = new Uint8Array(buffer);
  const decoder = new TextDecoder('ascii');

  let offset = 0;
  let endFound = false;
  const headers = new Map<string, string>();

  while (offset + 2880 <= bytes.byteLength && !endFound) {
    const block = decoder.decode(bytes.subarray(offset, offset + 2880));
    for (let i = 0; i < 2880; i += 80) {
      const card = block.slice(i, i + 80);
      const key = card.slice(0, 8).trim();
      if (key === 'END') {
        endFound = true;
        break;
      }
      if (card[8] === '=' && card[9] === ' ') {
        const afterEq = card.slice(10).trimStart();
        if (afterEq.startsWith("'")) {
          const endQuote = afterEq.indexOf("'", 1);
          const rawVal = endQuote > 0 ? afterEq.slice(0, endQuote + 1) : afterEq.split('/')[0].trim();
          headers.set(key, rawVal);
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

  const bscale = Number.isFinite(Number(headers.get('BSCALE'))) ? Number(headers.get('BSCALE')) : 1;
  const bzero = Number.isFinite(Number(headers.get('BZERO'))) ? Number(headers.get('BZERO')) : 0;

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
    values[i] = Number.isFinite(raw) ? raw * bscale + bzero : Number.NaN;
  }

  const stripQuotes = (s: string | undefined, fallback: string) => {
    if (!s) return fallback;
    const trimmed = s.trim();
    if (trimmed.startsWith("'") && trimmed.endsWith("'")) {
      return trimmed.slice(1, -1).trim() || fallback;
    }
    return trimmed || fallback;
  };

  const crval1 = Number(headers.get('CRVAL1'));
  const crval2 = Number(headers.get('CRVAL2'));
  const cdelt1 = Number(headers.get('CDELT1'));
  const cd11 = Number(headers.get('CD1_1'));
  const degPerPix = Number.isFinite(cdelt1) && cdelt1 !== 0
    ? Math.abs(cdelt1)
    : Number.isFinite(cd11) && cd11 !== 0
      ? Math.abs(cd11)
      : undefined;

  return {
    width: naxis1,
    height: naxis2,
    values,
    bitpix,
    objectName: stripQuotes(headers.get('OBJECT'), fallbackName),
    bunit: stripQuotes(headers.get('BUNIT'), 'counts'),
    raDeg: Number.isFinite(crval1) ? crval1 : undefined,
    decDeg: Number.isFinite(crval2) ? crval2 : undefined,
    pixScaleArcsec: degPerPix ? degPerPix * 3600 : undefined,
  };
}

/**
 * Parse a 2-column (or multi-column) CSV/TSV/ASCII 1D spectrum table.
 */
export function parseSpectrumTableText(text: string, filename: string): ParsedSpectrumTable | null {
  const lines = text.split(/\r?\n/);
  const xs: number[] = [];
  const ys: number[] = [];
  let xLabel = 'Velocity / Wavelength';
  let yLabel = 'Flux';

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const parts = line.includes('\t')
      ? line.split('\t')
      : line.includes(',')
        ? line.split(',')
        : line.split(/\s+/);
    if (parts.length < 2) continue;
    const x = Number(parts[0].trim());
    const y = Number(parts[1].trim());
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      if (xs.length === 0) {
        xLabel = parts[0].trim() || xLabel;
        yLabel = parts[1].trim() || yLabel;
      }
      continue;
    }
    xs.push(x);
    ys.push(y);
  }

  if (xs.length < 4) return null;
  return {
    filename,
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
