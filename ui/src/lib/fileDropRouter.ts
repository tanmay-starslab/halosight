import type { WorkspaceId } from '../state/workspaceRouter';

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

/**
 * Lightweight uncompressed FITS 2D primary-HDU parser for instant browser drag-and-drop.
 * Supports BITPIX = 8, 16, 32, -32, -64 and NAXIS >= 2 (takes first 2D slice for cubes).
 */
export function parseSimpleFits2D(buffer: ArrayBuffer, fallbackName = 'Dropped FITS'): ParsedSimpleFits2D | null {
  if (buffer.byteLength < 2880) return null;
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
  if (!Number.isFinite(bitpix) || !Number.isFinite(naxis) || naxis < 2 || naxis1 <= 0 || naxis2 <= 0) {
    return null;
  }

  const bytesPerPix = Math.abs(bitpix) / 8;
  const count = naxis1 * naxis2;
  if (offset + count * bytesPerPix > buffer.byteLength) return null;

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
