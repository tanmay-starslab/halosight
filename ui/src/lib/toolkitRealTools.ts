/**
 * Shared Real-Tools helpers for HaloSight scientific toolkit modals:
 * 1. User CSV / TSV / ECSV / JSON / FITS file upload & parsing.
 * 2. Honest engine provenance labels (`Upstream` vs `Analytical Preview`) and
 *    1-click managed `uv` environment / backend package installation.
 * 3. Reproducible script, JSON (with provenance), and RFC-4180 CSV export.
 */

import {
  buildCsvContent,
  downloadCsvFile,
  downloadJsonFile,
  downloadPythonFile,
  downloadTextFile,
  type CsvCellValue,
} from './exportUtils';
import {
  installBackendPackage,
  installFailureLine,
} from './backendInstall';
import {
  fetchEnvs,
  followEnvOp,
  startEnvAction,
  type EnvOpProgress,
} from './managedEnvs';

export type UploadedFileFormat = 'csv' | 'json' | 'fits' | 'hdf5';

export type UploadedRow = Record<string, number | string | null>;

export interface UploadedToolkitDataset {
  readonly filename: string;
  readonly format: UploadedFileFormat;
  readonly columns: readonly string[];
  readonly numericColumns: readonly string[];
  readonly rows: readonly UploadedRow[];
  readonly rowCount: number;
  readonly metadata: Readonly<Record<string, string | number | boolean>>;
  readonly summary: string;
}

export type EngineProvenanceMode = 'upstream' | 'analytical_preview';

export interface EngineProvenanceDisplay {
  readonly mode: EngineProvenanceMode;
  readonly badgeText: string;
  readonly tooltip: string;
  readonly isUpstream: boolean;
  readonly upstreamInstalled: boolean;
  readonly installVisible: boolean;
  readonly installLabel: string;
}

export interface FormatProvenanceOptions {
  readonly toolkitName: string;
  readonly packageLabel: string;
  readonly envGroup: string | null;
  readonly activeMode: EngineProvenanceMode;
  readonly upstreamInstalled: boolean;
  readonly upstreamVersion?: string | null;
  readonly upstreamPrefix?: string;
}

export interface ToolkitEnvInstallOptions {
  readonly envGroup: string | null;
  readonly backendId?: string;
  readonly apiBase?: string;
  readonly fetchImpl?: typeof fetch;
  readonly signal?: AbortSignal;
  readonly onProgress?: (statusText: string) => void;
}

export interface ToolkitEnvInstallResult {
  readonly ok: boolean;
  readonly cancelled: boolean;
  readonly error: string | null;
}

export const TOOLKIT_UPLOAD_ACCEPT = '.csv,.tsv,.txt,.dat,.ecsv,.json,.fits,.fit,.hdf5,.h5,.nml,.athdf';
export const TOOLKIT_UPLOAD_WITH_HDF5_ACCEPT = TOOLKIT_UPLOAD_ACCEPT;
const MAX_UPLOAD_BYTES = 16 * 1024 * 1024;
const MAX_PARSED_ROWS = 20_000;

/**
 * Format an honest engine provenance badge and tooltip.
 * Never labels a result `Upstream` unless `activeMode === 'upstream'`.
 */
export function formatEngineProvenance(opts: FormatProvenanceOptions): EngineProvenanceDisplay {
  const ver = opts.upstreamVersion && opts.upstreamVersion !== 'installed'
    ? ` v${opts.upstreamVersion.trim()}`
    : '';
  const pkgWithVer = `${opts.packageLabel}${ver}`.trim();
  const groupNote = opts.envGroup ? `managed uv env '${opts.envGroup}'` : 'local Python environment';

  if (opts.activeMode === 'upstream') {
    const prefix = opts.upstreamPrefix?.trim() || 'Upstream';
    return {
      mode: 'upstream',
      badgeText: `${prefix} (${pkgWithVer})`,
      tooltip: `Executed with real upstream ${pkgWithVer} in ${groupNote}.`,
      isUpstream: true,
      upstreamInstalled: true,
      installVisible: false,
      installLabel: opts.envGroup ? `Install ${opts.envGroup} env` : `Install ${opts.packageLabel}`,
    };
  }

  if (opts.upstreamInstalled) {
    return {
      mode: 'analytical_preview',
      badgeText: `Analytical Preview (${pkgWithVer} ready)`,
      tooltip: `Showing HaloSight Analytical Preview. Real upstream ${pkgWithVer} is installed in ${groupNote}; click Run Upstream to execute it.`,
      isUpstream: false,
      upstreamInstalled: true,
      installVisible: false,
      installLabel: opts.envGroup ? `Install ${opts.envGroup} env` : `Install ${opts.packageLabel}`,
    };
  }

  return {
    mode: 'analytical_preview',
    badgeText: 'Analytical Preview',
    tooltip: `Showing HaloSight Analytical Preview (${opts.packageLabel} is not installed in ${groupNote}). Click Install to provision the real upstream package.`,
    isUpstream: false,
    upstreamInstalled: false,
    installVisible: true,
    installLabel: opts.envGroup ? `Install Managed Env (${opts.envGroup})` : `Install ${opts.packageLabel}`,
  };
}

/**
 * 1-click install for a toolkit's managed `uv` environment group (preferred) or
 * catalog backend package (when not in a `uv` group, e.g. CIGALE).
 */
export async function triggerToolkitEnvInstall(
  opts: ToolkitEnvInstallOptions,
): Promise<ToolkitEnvInstallResult> {
  if (opts.envGroup) {
    opts.onProgress?.(`Starting managed env '${opts.envGroup}' install...`);
    const started = await startEnvAction(opts.envGroup, 'install', {
      apiBase: opts.apiBase,
      fetchImpl: opts.fetchImpl,
      signal: opts.signal,
    });
    if (started.error || !started.opId) {
      return {
        ok: false,
        cancelled: false,
        error: started.error ?? `Failed to start '${opts.envGroup}' environment install`,
      };
    }
    const res = await followEnvOp(
      started.opId,
      (p: EnvOpProgress) => {
        const phase = p.phase ? `${p.phase}` : 'installing';
        const step = p.of > 0 ? ` (${p.step}/${p.of})` : '';
        const line = p.line ? `: ${p.line}` : '';
        opts.onProgress?.(`${phase}${step}${line}`);
      },
      {
        apiBase: opts.apiBase,
        fetchImpl: opts.fetchImpl,
        signal: opts.signal,
      },
    );
    return {
      ok: res.ok,
      cancelled: res.cancelled,
      error: res.error,
    };
  }

  if (opts.backendId) {
    let lastLog: string | null = null;
    opts.onProgress?.(`Installing ${opts.backendId}...`);
    const res = await installBackendPackage(
      opts.backendId,
      (line) => {
        lastLog = line;
        opts.onProgress?.(line);
      },
      {
        apiBase: opts.apiBase,
        fetchImpl: opts.fetchImpl,
        signal: opts.signal,
      },
    );
    return {
      ok: res.ok,
      cancelled: false,
      error: res.ok ? null : installFailureLine(res, lastLog),
    };
  }

  return {
    ok: false,
    cancelled: false,
    error: 'No managed environment group or backend package ID configured',
  };
}

/**
 * Probe whether a managed `uv` environment group is currently installed and ready.
 */
export async function probeToolkitEnvReady(
  envGroup: string,
  opts: { apiBase?: string; fetchImpl?: typeof fetch; signal?: AbortSignal } = {},
): Promise<boolean> {
  try {
    const status = await fetchEnvs(false, opts);
    const group = status.groups.find((g) => g.id === envGroup);
    return group?.state === 'ready';
  } catch {
    return false;
  }
}

const HDF5_MAGIC = [0x89, 0x48, 0x44, 0x46, 0x0d, 0x0a, 0x1a, 0x0a] as const;

function hasHdf5Magic(bytes?: Uint8Array): boolean {
  if (!bytes || bytes.length < HDF5_MAGIC.length) return false;
  for (let i = 0; i < HDF5_MAGIC.length; i += 1) {
    if (bytes[i] !== HDF5_MAGIC[i]) return false;
  }
  return true;
}

/**
 * Detect uploaded file format from extension (or FITS / HDF5 magic header).
 */
export function detectUploadedFormat(filename: string, bytes?: Uint8Array): UploadedFileFormat {
  const lower = filename.trim().toLowerCase();
  if (lower.endsWith('.hdf5') || lower.endsWith('.h5') || lower.endsWith('.athdf')) return 'hdf5';
  if (lower.endsWith('.fits') || lower.endsWith('.fit')) return 'fits';
  if (lower.endsWith('.json')) return 'json';
  if (hasHdf5Magic(bytes)) return 'hdf5';
  if (bytes && bytes.length >= 9) {
    const magic = String.fromCharCode(...bytes.slice(0, 9));
    if (magic === 'SIMPLE  =') return 'fits';
  }
  if (
    bytes &&
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x48 &&
    bytes[2] === 0x44 &&
    bytes[3] === 0x46 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'hdf5';
  }
  return 'csv';
}

function isNonFiniteToken(raw: string): boolean {
  const lower = raw.trim().toLowerCase();
  return (
    lower === 'nan' ||
    lower === 'null' ||
    lower === 'inf' ||
    lower === '+inf' ||
    lower === '-inf' ||
    lower === 'infinity' ||
    lower === '+infinity' ||
    lower === '-infinity'
  );
}

function parseCellValue(raw: string): number | string | null {
  const trimmed = raw.trim();
  if (trimmed === '' || isNonFiniteToken(trimmed)) {
    return null;
  }
  const num = Number(trimmed);
  if (Number.isFinite(num)) return num;
  return trimmed;
}

function splitCsvLine(line: string, delimiter: string): string[] {
  if (delimiter === 'whitespace') {
    return line.trim().split(/\s+/);
  }
  const cells: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === delimiter && !inQuotes) {
      cells.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  cells.push(cur);
  return cells;
}

/**
 * Parse CSV, TSV, ECSV, or whitespace-delimited ASCII table text.
 */
export function parseDelimitedText(filename: string, text: string): UploadedToolkitDataset {
  const rawLines = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  let commentHeader: string[] | null = null;
  const dataLines: string[] = [];

  for (const line of rawLines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (trimmed.startsWith('#')) {
      // Capture ECSV/ASCII comment header if it looks like column names (not YAML directives)
      const body = trimmed.replace(/^#+\s*/, '');
      if (body && !body.includes(':') && !body.startsWith('%') && !body.startsWith('-')) {
        const tokens = body.includes(',')
          ? splitCsvLine(body, ',').map((s) => s.trim()).filter(Boolean)
          : body.split(/\s+/).filter(Boolean);
        if (tokens.length >= 2 && tokens.every((t) => /^[A-Za-z_][\w./()-]*$/.test(t))) {
          commentHeader = tokens;
        }
      }
      continue;
    }
    dataLines.push(trimmed);
    if (dataLines.length > MAX_PARSED_ROWS + 1) break;
  }

  if (dataLines.length === 0) {
    throw new Error(`No data rows found in ${filename}`);
  }

  const first = dataLines[0];
  const delimiter = first.includes(',')
    ? ','
    : first.includes('\t')
      ? '\t'
      : 'whitespace';

  const firstCells = splitCsvLine(first, delimiter).map((s) => s.trim());
  const firstLineIsHeader = firstCells.some(
    (c) => c !== '' && !isNonFiniteToken(c) && !Number.isFinite(Number(c)),
  );

  let columns: string[];
  let startIdx: number;
  if (firstLineIsHeader) {
    columns = firstCells.map((c, idx) => c || `col_${idx + 1}`);
    startIdx = 1;
  } else if (commentHeader && commentHeader.length === firstCells.length) {
    columns = commentHeader;
    startIdx = 0;
  } else {
    columns = firstCells.map((_, idx) => `col_${idx + 1}`);
    startIdx = 0;
  }

  const rows: UploadedRow[] = [];
  for (let i = startIdx; i < dataLines.length && rows.length < MAX_PARSED_ROWS; i += 1) {
    const cells = splitCsvLine(dataLines[i], delimiter);
    if (cells.length === 0) continue;
    const row: UploadedRow = {};
    for (let c = 0; c < columns.length; c += 1) {
      row[columns[c]] = c < cells.length ? parseCellValue(cells[c]) : null;
    }
    rows.push(row);
  }

  if (rows.length === 0) {
    throw new Error(`Header found but no data rows in ${filename}`);
  }

  const numericColumns = columns.filter((col) =>
    rows.some((r) => typeof r[col] === 'number' && Number.isFinite(r[col] as number)),
  );

  return {
    filename,
    format: 'csv',
    columns,
    numericColumns,
    rows,
    rowCount: rows.length,
    metadata: {},
    summary: `${filename}: ${rows.length} rows, ${columns.length} cols (${columns.slice(0, 4).join(', ')}${columns.length > 4 ? ', ...' : ''})`,
  };
}

/**
 * Parse a JSON file containing either an array of row objects, a column-oriented object
 * of arrays, or a flat parameter object.
 */
export function parseJsonDataset(filename: string, text: string): UploadedToolkitDataset {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    throw new Error(`Invalid JSON in ${filename}: ${err instanceof Error ? err.message : String(err)}`);
  }

  const rows: UploadedRow[] = [];
  let columns: string[] = [];
  const metadata: Record<string, string | number | boolean> = {};

  if (Array.isArray(parsed)) {
    const colSet = new Set<string>();
    for (const item of parsed.slice(0, MAX_PARSED_ROWS)) {
      if (item && typeof item === 'object' && !Array.isArray(item)) {
        const row: UploadedRow = {};
        for (const [k, v] of Object.entries(item as Record<string, unknown>)) {
          colSet.add(k);
          if (typeof v === 'number' && Number.isFinite(v)) row[k] = v;
          else if (typeof v === 'string') row[k] = parseCellValue(v);
          else row[k] = null;
        }
        rows.push(row);
      }
    }
    columns = Array.from(colSet);
  } else if (parsed && typeof parsed === 'object') {
    const obj = parsed as Record<string, unknown>;
    // Check for nested data/rows/table array
    const nestedArrayKey = ['rows', 'data', 'table', 'photometry', 'halos', 'absorbers', 'spectrum', 'power_spectrum', 'cmb']
      .find((k) => Array.isArray(obj[k]));
    if (nestedArrayKey) {
      for (const [k, v] of Object.entries(obj)) {
        if (k === nestedArrayKey) continue;
        if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
          metadata[k] = v;
        }
      }
      const sub = parseJsonDataset(filename, JSON.stringify(obj[nestedArrayKey]));
      return {
        ...sub,
        metadata: { ...metadata, ...sub.metadata },
      };
    }

    // Check for HaloSight provenance export wrapper { provenance, params, result: { ... } }
    // Require a non-array nested object so column-oriented arrays like { input: [1, 2], output: [3, 4] }
    // are not misclassified as wrappers.
    const nestedObjKey = ['result', 'results', 'output', 'payload'].find(
      (k) => obj[k] !== null && typeof obj[k] === 'object' && !Array.isArray(obj[k]),
    );
    if (nestedObjKey) {
      for (const metaContainerKey of ['provenance', 'params', 'parameters', 'meta']) {
        const mc = obj[metaContainerKey];
        if (mc && typeof mc === 'object' && !Array.isArray(mc)) {
          for (const [mk, mv] of Object.entries(mc as Record<string, unknown>)) {
            if (typeof mv === 'string' || typeof mv === 'number' || typeof mv === 'boolean') {
              metadata[mk] = mv;
            }
          }
        }
      }
      for (const [k, v] of Object.entries(obj)) {
        if (k === nestedObjKey) continue;
        if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
          metadata[k] = v;
        }
      }
      const sub = parseJsonDataset(filename, JSON.stringify(obj[nestedObjKey]));
      return {
        ...sub,
        metadata: { ...metadata, ...sub.metadata },
      };
    }

    // Check for column-oriented arrays { colA: [...], colB: [...] }
    const arrayEntries = Object.entries(obj).filter(([, v]) => Array.isArray(v) && v.length > 0);
    if (arrayEntries.length > 0) {
      columns = arrayEntries.map(([k]) => k);
      const maxLen = Math.min(
        MAX_PARSED_ROWS,
        Math.max(...arrayEntries.map(([, v]) => (v as unknown[]).length)),
      );
      for (const [k, v] of Object.entries(obj)) {
        if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
          metadata[k] = v;
        }
      }
      for (let i = 0; i < maxLen; i += 1) {
        const row: UploadedRow = {};
        for (const [col, arr] of arrayEntries) {
          const val = (arr as unknown[])[i];
          if (typeof val === 'number' && Number.isFinite(val)) row[col] = val;
          else if (typeof val === 'string') row[col] = parseCellValue(val);
          else row[col] = null;
        }
        rows.push(row);
      }
    } else {
      // Single flat parameter/record object
      const row: UploadedRow = {};
      for (const [k, v] of Object.entries(obj)) {
        if (typeof v === 'number' && Number.isFinite(v)) {
          columns.push(k);
          row[k] = v;
          metadata[k] = v;
        } else if (typeof v === 'string') {
          columns.push(k);
          row[k] = v;
          metadata[k] = v;
        } else if (typeof v === 'boolean') {
          metadata[k] = v;
        }
      }
      if (columns.length > 0) rows.push(row);
    }
  }

  if (rows.length === 0 || columns.length === 0) {
    throw new Error(`No tabular or parameter fields found in JSON file ${filename}`);
  }

  const numericColumns = columns.filter((col) =>
    rows.some((r) => typeof r[col] === 'number' && Number.isFinite(r[col] as number)),
  );

  return {
    filename,
    format: 'json',
    columns,
    numericColumns,
    rows,
    rowCount: rows.length,
    metadata,
    summary: `${filename} (JSON): ${rows.length} rows, ${columns.length} fields (${columns.slice(0, 4).join(', ')}${columns.length > 4 ? ', ...' : ''})`,
  };
}

interface FitsHeader {
  cards: Record<string, string>;
  dataOffset: number;
  dataBytes: number;
  nextHduOffset: number;
}

function parseFitsHeader(bytes: Uint8Array, offset: number): FitsHeader | null {
  if (offset + 2880 > bytes.length) return null;
  const decoder = new TextDecoder('ascii');
  const cards: Record<string, string> = {};
  let pos = offset;
  let foundEnd = false;

  while (pos + 2880 <= bytes.length) {
    const block = decoder.decode(bytes.subarray(pos, pos + 2880));
    pos += 2880;
    for (let i = 0; i < 36; i += 1) {
      const card = block.slice(i * 80, (i + 1) * 80);
      const key = card.slice(0, 8).trim();
      if (key === 'END') {
        foundEnd = true;
        break;
      }
      if (card.slice(8, 10) !== '= ') continue;
      let valRaw = card.slice(10).trim();
      // Strip inline comment outside single quotes, decoding FITS doubled '' escapes
      if (valRaw.startsWith("'")) {
        let out = '';
        let idx = 1;
        while (idx < valRaw.length) {
          const ch = valRaw[idx];
          if (ch === "'") {
            if (valRaw[idx + 1] === "'") {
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
        valRaw = out.trim();
      } else {
        const slash = valRaw.indexOf('/');
        if (slash >= 0) valRaw = valRaw.slice(0, slash).trim();
      }
      cards[key] = valRaw;
    }
    if (foundEnd) break;
  }

  if (!foundEnd) return null;
  const bitpix = Math.abs(Number(cards.BITPIX ?? '8'));
  const naxis = Number(cards.NAXIS ?? '0');
  const pcount = Number(cards.PCOUNT ?? '0');
  const gcount = Math.max(1, Number(cards.GCOUNT ?? '1'));

  let dataBytes = 0;
  if (naxis > 0) {
    let prod = 1;
    for (let a = 1; a <= naxis; a += 1) {
      prod *= Math.max(0, Number(cards[`NAXIS${a}`] ?? '0'));
    }
    dataBytes = Math.floor((bitpix / 8) * gcount * (pcount + prod));
  }
  const padded = dataBytes === 0 ? 0 : Math.ceil(dataBytes / 2880) * 2880;
  return {
    cards,
    dataOffset: pos,
    dataBytes,
    nextHduOffset: pos + padded,
  };
}

function parseTformByteWidth(tform: string): { repeat: number; code: string; width: number } | null {
  const m = tform.trim().match(/^(\d*)([A-Za-z])/);
  if (!m) return null;
  const repeat = m[1] ? Math.max(1, Number(m[1])) : 1;
  const code = m[2].toUpperCase();
  const widths: Record<string, number> = {
    L: 1,
    B: 1,
    A: 1,
    I: 2,
    J: 4,
    K: 8,
    E: 4,
    D: 8,
    C: 8,
    M: 16,
  };
  const unit = widths[code];
  if (!unit) return null;
  return { repeat, code, width: repeat * unit };
}

/**
 * Parse a standard FITS file (`.fits` / `.fit`) containing a BINTABLE or ASCII TABLE
 * extension, or a 1D primary spectrum array.
 */
export function parseFitsBytes(filename: string, bytes: Uint8Array): UploadedToolkitDataset {
  if (bytes.length < 2880) {
    throw new Error(`FITS file ${filename} is shorter than one 2880-byte FITS block`);
  }
  const primary = parseFitsHeader(bytes, 0);
  if (!primary || primary.cards.SIMPLE !== 'T') {
    throw new Error(`${filename} is not a valid FITS file (missing SIMPLE = T header)`);
  }

  const metadata: Record<string, string | number | boolean> = {};
  for (const key of ['OBJECT', 'REDSHIFT', 'Z', 'COSMO', 'SURVEY', 'INSTRUME', 'TELESCOP']) {
    if (primary.cards[key] !== undefined) {
      const n = Number(primary.cards[key]);
      metadata[key.toLowerCase()] = Number.isFinite(n) ? n : primary.cards[key];
    }
  }

  // Scan extensions for BINTABLE or TABLE
  let offset = primary.nextHduOffset;
  while (offset + 2880 <= bytes.length) {
    const ext = parseFitsHeader(bytes, offset);
    if (!ext) break;
    const xtension = (ext.cards.XTENSION ?? '').toUpperCase();
    const nRows = Math.min(MAX_PARSED_ROWS, Number(ext.cards.NAXIS2 ?? '0'));
    const rowBytes = Number(ext.cards.NAXIS1 ?? '0');
    const tfields = Number(ext.cards.TFIELDS ?? '0');

    if (xtension === 'BINTABLE' && nRows > 0 && rowBytes > 0 && tfields > 0) {
      const colDefs: Array<{ name: string; offset: number; repeat: number; code: string; width: number }> = [];
      let colOffset = 0;
      for (let f = 1; f <= tfields; f += 1) {
        const name = (ext.cards[`TTYPE${f}`] ?? `col_${f}`).trim();
        const spec = parseTformByteWidth(ext.cards[`TFORM${f}`] ?? '');
        if (!spec) {
          colOffset = -1;
          break;
        }
        colDefs.push({ name, offset: colOffset, ...spec });
        colOffset += spec.width;
      }

      if (colOffset > 0) {
        const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        const decoder = new TextDecoder('ascii');
        const rows: UploadedRow[] = [];
        for (let r = 0; r < nRows; r += 1) {
          const rowStart = ext.dataOffset + r * rowBytes;
          if (rowStart + rowBytes > bytes.length) break;
          const row: UploadedRow = {};
          for (const col of colDefs) {
            const p = rowStart + col.offset;
            if (col.code === 'D') {
              const v = dv.getFloat64(p, false);
              row[col.name] = Number.isFinite(v) ? v : null;
            } else if (col.code === 'E') {
              const v = dv.getFloat32(p, false);
              row[col.name] = Number.isFinite(v) ? v : null;
            } else if (col.code === 'J') {
              row[col.name] = dv.getInt32(p, false);
            } else if (col.code === 'I') {
              row[col.name] = dv.getInt16(p, false);
            } else if (col.code === 'K') {
              const big = dv.getBigInt64(p, false);
              row[col.name] = Number(big);
            } else if (col.code === 'B') {
              row[col.name] = dv.getUint8(p);
            } else if (col.code === 'A') {
              row[col.name] = decoder.decode(bytes.subarray(p, p + col.width)).trim();
            } else {
              row[col.name] = null;
            }
          }
          rows.push(row);
        }
        if (rows.length === 0) {
          throw new Error(
            `FITS BINTABLE in ${filename} is truncated (declared ${nRows} rows of ${rowBytes} bytes, but 0 complete rows present)`,
          );
        }
        const columns = colDefs.map((c) => c.name);
        const numericColumns = columns.filter((col) =>
          rows.some((r) => typeof r[col] === 'number' && Number.isFinite(r[col] as number)),
        );
        return {
          filename,
          format: 'fits',
          columns,
          numericColumns,
          rows,
          rowCount: rows.length,
          metadata,
          summary: `${filename} (FITS BINTABLE): ${rows.length} rows, ${columns.length} cols (${columns.slice(0, 4).join(', ')}${columns.length > 4 ? ', ...' : ''})`,
        };
      }
    }

    if (xtension === 'TABLE' && nRows > 0 && rowBytes > 0 && tfields > 0) {
      const decoder = new TextDecoder('ascii');
      const colDefs: Array<{ name: string; start: number; width: number }> = [];
      for (let f = 1; f <= tfields; f += 1) {
        const name = (ext.cards[`TTYPE${f}`] ?? `col_${f}`).trim();
        const tbcol = Math.max(1, Number(ext.cards[`TBCOL${f}`] ?? '1')) - 1;
        const formMatch = (ext.cards[`TFORM${f}`] ?? 'A8').match(/[A-Za-z](\d+)/);
        const width = formMatch ? Number(formMatch[1]) : 8;
        colDefs.push({ name, start: tbcol, width });
      }
      const rows: UploadedRow[] = [];
      for (let r = 0; r < nRows; r += 1) {
        const rowStart = ext.dataOffset + r * rowBytes;
        if (rowStart + rowBytes > bytes.length) break;
        const rowStr = decoder.decode(bytes.subarray(rowStart, rowStart + rowBytes));
        const row: UploadedRow = {};
        for (const col of colDefs) {
          row[col.name] = parseCellValue(rowStr.slice(col.start, col.start + col.width));
        }
        rows.push(row);
      }
      if (rows.length === 0) {
        throw new Error(
          `FITS ASCII TABLE in ${filename} is truncated (declared ${nRows} rows of ${rowBytes} bytes, but 0 complete rows present)`,
        );
      }
      const columns = colDefs.map((c) => c.name);
      const numericColumns = columns.filter((col) =>
        rows.some((r) => typeof r[col] === 'number' && Number.isFinite(r[col] as number)),
      );
      return {
        filename,
        format: 'fits',
        columns,
        numericColumns,
        rows,
        rowCount: rows.length,
        metadata,
        summary: `${filename} (FITS TABLE): ${rows.length} rows, ${columns.length} cols (${columns.slice(0, 4).join(', ')}${columns.length > 4 ? ', ...' : ''})`,
      };
    }

    offset = ext.nextHduOffset;
  }

  // Fallback: 1D primary array (e.g. simple FITS spectrum)
  const naxis = Number(primary.cards.NAXIS ?? '0');
  const n1 = Math.min(MAX_PARSED_ROWS, Number(primary.cards.NAXIS1 ?? '0'));
  const bitpix = Number(primary.cards.BITPIX ?? '0');
  if (naxis >= 1 && n1 > 0 && (bitpix === -32 || bitpix === -64)) {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const crval1Raw = Number(primary.cards.CRVAL1 ?? '0');
    const cdelt1Raw = Number(primary.cards.CDELT1 ?? primary.cards.CD1_1 ?? '1');
    const crpix1Raw = Number(primary.cards.CRPIX1 ?? '1');
    const crval1 = Number.isFinite(crval1Raw) ? crval1Raw : 0;
    const cdelt1 = Number.isFinite(cdelt1Raw) && cdelt1Raw !== 0 ? cdelt1Raw : 1;
    const crpix1 = Number.isFinite(crpix1Raw) ? crpix1Raw : 1;
    const bscaleRaw = Number(primary.cards.BSCALE ?? '1');
    const bzeroRaw = Number(primary.cards.BZERO ?? '0');
    const bscale = Number.isFinite(bscaleRaw) ? bscaleRaw : 1;
    const bzero = Number.isFinite(bzeroRaw) ? bzeroRaw : 0;
    const stride = Math.abs(bitpix) / 8;
    const rows: UploadedRow[] = [];
    for (let i = 0; i < n1; i += 1) {
      const p = primary.dataOffset + i * stride;
      if (p + stride > bytes.length) break;
      const raw = bitpix === -64 ? dv.getFloat64(p, false) : dv.getFloat32(p, false);
      const val = Number.isFinite(raw) ? raw * bscale + bzero : Number.NaN;
      const coord = crval1 + (i + 1 - crpix1) * cdelt1;
      rows.push({ axis1: coord, value: Number.isFinite(val) ? val : null });
    }
    if (rows.length === 0) {
      throw new Error(
        `FITS 1D primary array in ${filename} is truncated (declared NAXIS1=${n1}, but 0 samples present)`,
      );
    }
    const numericColumns = ['axis1', 'value'].filter((col) =>
      rows.some((r) => typeof r[col] === 'number' && Number.isFinite(r[col] as number)),
    );
    return {
      filename,
      format: 'fits',
      columns: ['axis1', 'value'],
      numericColumns,
      rows,
      rowCount: rows.length,
      metadata,
      summary: `${filename} (FITS 1D): ${rows.length} samples`,
    };
  }

  throw new Error(`FITS file ${filename} contains no readable BINTABLE, TABLE, or 1D primary array`);
}

/**
 * Validate an uploaded HDF5 file (`.hdf5` / `.h5`) by checking its 8-byte
 * superblock signature and extracting container metadata.
 */
export function parseHdf5Bytes(filename: string, bytes: Uint8Array): UploadedToolkitDataset {
  if (!hasHdf5Magic(bytes)) {
    throw new Error(`HDF5 file ${filename} is missing the standard 8-byte HDF5 superblock signature`);
  }
  const superblockVersion = bytes.length > 8 ? bytes[8] : 0;
  if (superblockVersion > 3) {
    throw new Error(
      `HDF5 file ${filename} has invalid superblock version ${superblockVersion} (expected 0..3)`,
    );
  }
  const sizeKb = (bytes.length / 1024).toFixed(1);
  return {
    filename,
    format: 'hdf5',
    columns: [],
    numericColumns: [],
    rows: [],
    rowCount: 0,
    metadata: {
      hdf5_verified: true,
      superblock_version: superblockVersion,
      byte_size: bytes.length,
    },
    summary: `${filename} (HDF5 v${superblockVersion}): ${sizeKb} KB, valid signature`,
  };
}

/**
 * Parse an uploaded browser `File` (CSV, TSV, ECSV, JSON, FITS, or HDF5).
 */
export async function parseUploadedToolkitFile(file: File): Promise<UploadedToolkitDataset> {
  if (file.size > MAX_UPLOAD_BYTES) {
    throw new Error(`File ${file.name} exceeds 16 MiB upload limit`);
  }
  const buf = await file.arrayBuffer();
  return parseUploadedBuffer(file.name, new Uint8Array(buf));
}

/**
 * Parse raw bytes of an uploaded CSV, JSON, FITS, or HDF5 file.
 */
export function parseUploadedBuffer(filename: string, bytes: Uint8Array): UploadedToolkitDataset {
  const format = detectUploadedFormat(filename, bytes);
  if (format === 'hdf5') {
    return parseHdf5Bytes(filename, bytes);
  }
  if (format === 'fits') {
    return parseFitsBytes(filename, bytes);
  }
  const text = new TextDecoder('utf-8').decode(bytes);
  if (format === 'json') {
    return parseJsonDataset(filename, text);
  }
  return parseDelimitedText(filename, text);
}

/**
 * Find the first column name in `dataset` matching any candidate pattern (case-insensitive).
 */
export function findMatchingColumn(
  dataset: UploadedToolkitDataset,
  candidates: readonly string[],
): string | null {
  const lowerMap = new Map<string, string>();
  for (const col of dataset.columns) {
    lowerMap.set(col.trim().toLowerCase(), col);
  }
  for (const cand of candidates) {
    const exact = lowerMap.get(cand.toLowerCase());
    if (exact) return exact;
  }
  for (const cand of candidates) {
    const needle = cand.toLowerCase();
    for (const col of dataset.columns) {
      if (col.toLowerCase().includes(needle)) return col;
    }
  }
  return null;
}

/**
 * Extract finite numeric (x, y) pairs from an uploaded dataset using preferred column names.
 */
export function extractNumericPairs(
  dataset: UploadedToolkitDataset,
  xCandidates: readonly string[],
  yCandidates: readonly string[],
): { xCol: string; yCol: string; xs: number[]; ys: number[] } | null {
  const xCol = findMatchingColumn(dataset, xCandidates) ?? dataset.numericColumns[0] ?? null;
  const yCol =
    findMatchingColumn(dataset, yCandidates) ??
    dataset.numericColumns.find((c) => c !== xCol) ??
    null;
  if (!xCol || !yCol) return null;

  const xs: number[] = [];
  const ys: number[] = [];
  for (const row of dataset.rows) {
    const xv = row[xCol];
    const yv = row[yCol];
    if (typeof xv === 'number' && Number.isFinite(xv) && typeof yv === 'number' && Number.isFinite(yv)) {
      xs.push(xv);
      ys.push(yv);
    }
  }
  if (xs.length === 0) return null;
  return { xCol, yCol, xs, ys };
}

/**
 * Extract finite numeric (x, y, err) triplets from an uploaded dataset.
 * Synthesizes conservative 5% floor uncertainties when no error column is present.
 */
export function extractNumericTriplets(
  dataset: UploadedToolkitDataset,
  xCandidates: readonly string[],
  yCandidates: readonly string[],
  errCandidates: readonly string[],
): { xCol: string; yCol: string; errCol: string | null; xs: number[]; ys: number[]; errs: number[] } | null {
  const xCol = findMatchingColumn(dataset, xCandidates) ?? dataset.numericColumns[0] ?? null;
  const yCol =
    findMatchingColumn(dataset, yCandidates) ??
    dataset.numericColumns.find((c) => c !== xCol) ??
    null;
  if (!xCol || !yCol) return null;
  const matchedErr = findMatchingColumn(dataset, errCandidates);
  const errCol = matchedErr && matchedErr !== xCol && matchedErr !== yCol ? matchedErr : null;

  const xs: number[] = [];
  const ys: number[] = [];
  const errs: number[] = [];
  for (const row of dataset.rows) {
    const xv = row[xCol];
    const yv = row[yCol];
    if (typeof xv === 'number' && Number.isFinite(xv) && typeof yv === 'number' && Number.isFinite(yv)) {
      const evRaw = errCol ? row[errCol] : null;
      const ev =
        typeof evRaw === 'number' && Number.isFinite(evRaw) && evRaw > 0
          ? evRaw
          : Math.max(1e-6, Math.abs(yv) * 0.05);
      xs.push(xv);
      ys.push(yv);
      errs.push(ev);
    }
  }
  if (xs.length === 0) return null;
  return { xCol, yCol, errCol, xs, ys, errs };
}

export interface ProvenanceExportMeta {
  readonly toolkit: string;
  readonly engine_mode: EngineProvenanceMode;
  readonly engine_label: string;
  readonly env_group: string | null;
  readonly upstream_version: string | null;
  readonly uploaded_file: string | null;
  readonly uploaded_rows: number;
}

/**
 * Build a reproducible JSON payload with explicit engine provenance metadata.
 */
export function buildProvenanceJsonPayload<TParams, TResult>(
  meta: ProvenanceExportMeta,
  params: TParams,
  result: TResult,
): Record<string, unknown> {
  return {
    provenance: {
      ...meta,
      exported_at_utc: new Date().toISOString(),
    },
    params,
    result,
  };
}

export function exportToolkitJson<TParams, TResult>(
  filename: string,
  meta: ProvenanceExportMeta,
  params: TParams,
  result: TResult,
): void {
  downloadJsonFile(buildProvenanceJsonPayload(meta, params, result), filename);
}

export function exportToolkitCsv(
  filename: string,
  headers: readonly string[],
  rows: readonly (readonly CsvCellValue[])[],
): void {
  downloadCsvFile(headers, rows, filename);
}

export function exportToolkitScript(filename: string, script: string): void {
  if (filename.endsWith('.py')) {
    downloadPythonFile(script, filename);
  } else {
    downloadTextFile(script, filename);
  }
}

export { buildCsvContent };
