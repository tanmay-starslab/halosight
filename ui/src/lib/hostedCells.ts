/**
 * Real-cell maps for hosted objects: the server turns a hosted object id into its cells and renders them
 * at any pixel size (contract: hosted_cells in `GET /api/maps/limits`, `GET /api/maps/hosted/preflight`,
 * `source: "hosted_cells"` on render, export and jobs). Pure helpers and the exact words shown to the user.
 */

/** Above this many bytes the download waits for one click. */
export const HOSTED_CONFIRM_BYTES = 100e6;

export interface HostedCellsLimits {
  maxPix: number;
  syncMaxDownloadBytes: number;
  exactBudgetPixelCells: number;
  alwaysAsync: boolean;
}

export interface HostedPreflight {
  objectId: string;
  bytes: number;
  cached: boolean;
  nCells: number;
  fitsInMemory: boolean;
  route: 'cells' | 'bricked';
  estDownloadS: number;
  estRenderS: number;
}

export interface HostedProvenance {
  source: string;
  objectId: string;
  nCellsInView: number;
  cellSupport: { p10: number; p50: number; p90: number } | null;
  pixelKpc: number;
  finerThanCells: boolean;
  /** Cells the server still cut at 24 pixels (Fast velocity-dispersion maps); 0 or absent for column, weighted, maxip, and minip maps. */
  supportCappedCells: number;
  outsideBundle: boolean;
}

export interface JobStage {
  name: string;
  state: string;
  progress: number | null;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const hasOwn = (obj: Record<string, unknown>, key: string): boolean => Object.prototype.hasOwnProperty.call(obj, key);
const own = (obj: Record<string, unknown>, key: string): unknown => (hasOwn(obj, key) ? obj[key] : undefined);
const fin = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? (v === 0 ? 0 : v) : null);
const nonNegFin = (v: unknown): number | null => {
  const n = fin(v);
  return n !== null && n >= 0 ? n : null;
};
const nonNegSafeInt = (v: unknown): number | null => {
  const n = nonNegFin(v);
  if (n === null) return null;
  const f = Math.floor(n);
  return Number.isSafeInteger(f) ? f : null;
};
const posSafeInt = (v: unknown): number | null => {
  const n = nonNegSafeInt(v);
  return n !== null && n > 0 ? n : null;
};
const hasControlChar = (s: string): boolean => {
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
};
const stripControlChars = (s: string): string => {
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    out += code <= 0x1f || code === 0x7f ? ' ' : s[i];
  }
  return out;
};
const cleanId = (v: unknown): string | null => {
  if (typeof v !== 'string') return null;
  if (v.trim().length === 0 || hasControlChar(v)) return null;
  return v;
};
const validCellSupport = (
  c: { p10: unknown; p50: unknown; p90: unknown } | null | undefined,
): { p10: number; p50: number; p90: number } | null => {
  if (!isObj(c)) return null;
  const p10 = fin(own(c, 'p10'));
  const p50 = fin(own(c, 'p50'));
  const p90 = fin(own(c, 'p90'));
  if (
    p10 === null ||
    p50 === null ||
    p90 === null ||
    p10 <= 0 ||
    p50 <= 0 ||
    p90 <= 0 ||
    p10 > p50 ||
    p50 > p90
  ) {
    return null;
  }
  return { p10, p50, p90 };
};

export function parseHostedCellsLimits(raw: unknown, async_: unknown): HostedCellsLimits | null {
  if (!isObj(raw)) return null;
  const mx = nonNegSafeInt(own(raw, 'max_pix'));
  if (mx === null || mx < 16) return null;
  const jobs = isObj(async_) ? async_ : {};
  return {
    maxPix: mx,
    syncMaxDownloadBytes: nonNegSafeInt(own(raw, 'sync_max_download_bytes')) ?? 16 * 1024 * 1024,
    exactBudgetPixelCells: posSafeInt(own(raw, 'exact_budget_pixel_cells')) ?? 4e7,
    alwaysAsync: own(jobs, 'hosted_always_async') === true,
  };
}

export function parsePreflight(raw: unknown): HostedPreflight | null {
  if (!isObj(raw) || own(raw, 'available') !== true) return null;
  const objectId = cleanId(own(raw, 'object_id'));
  const bytes = posSafeInt(own(raw, 'bytes'));
  if (objectId === null || bytes === null) return null;
  const rawRoute = own(raw, 'route');
  if (rawRoute !== undefined && rawRoute !== 'cells' && rawRoute !== 'bricked') return null;
  return {
    objectId,
    bytes,
    cached: own(raw, 'cached') === true,
    nCells: nonNegSafeInt(own(raw, 'n_cells')) ?? 0,
    fitsInMemory: own(raw, 'fits_in_memory') !== false,
    route: rawRoute === 'bricked' ? 'bricked' : 'cells',
    estDownloadS: nonNegFin(own(raw, 'est_download_s')) ?? 0,
    estRenderS: nonNegFin(own(raw, 'est_render_s')) ?? 0,
  };
}

export function parseProvenance(raw: unknown): HostedProvenance | null {
  if (!isObj(raw) || own(raw, 'source') !== 'hosted_cells') return null;
  const synthetic = own(raw, 'synthetic');
  // Never label synthetic (or ambiguously marked) payloads as real hosted gas cells.
  if (synthetic !== undefined && synthetic !== false) return null;
  const objectId = cleanId(own(raw, 'object_id'));
  if (objectId === null) return null;
  const rawSupport = own(raw, 'cell_support_kpc');
  const rawRegion = own(raw, 'region');
  const region = isObj(rawRegion) ? rawRegion : {};
  return {
    source: 'hosted_cells',
    objectId,
    nCellsInView: nonNegSafeInt(own(raw, 'n_cells_in_view')) ?? 0,
    cellSupport: isObj(rawSupport) ? validCellSupport(rawSupport as { p10: unknown; p50: unknown; p90: unknown }) : null,
    pixelKpc: nonNegFin(own(raw, 'pixel_kpc')) ?? 0,
    finerThanCells: own(raw, 'finer_than_cells') === true,
    supportCappedCells: nonNegSafeInt(own(raw, 'support_capped_cells')) ?? 0,
    outsideBundle: own(region, 'outside_bundle') === true,
  };
}

function formatFixedSig2(x: number): string {
  const s = (x * (1 + 1e-12)).toPrecision(2);
  const expMatch = /^(-?)(\d)(?:\.(\d+))?e([+-]\d+)$/i.exec(s);
  if (!expMatch) return s;
  const [, sign, lead, frac = '', expStr] = expMatch;
  const exp = Number(expStr);
  if (!Number.isFinite(exp) || exp < -18 || exp >= 0) return s;
  const digits = `${lead}${frac}`;
  const zeros = -exp - 1;
  return `${sign}0.${'0'.repeat(zeros)}${digits}`;
}

/** Two significant digits, no exponent, ties round up: 0.0195 gives 0.020, 0.78125 gives 0.78, 12.5 gives 13. */
export function sig2(x: number): string {
  if (!Number.isFinite(x)) return '';
  if (x === 0) return '0.0';
  if (Math.abs(x) >= 10) return String(Math.round(x));
  return formatFixedSig2(x);
}

export const megabytes = (bytes: number): string => {
  if (!Number.isFinite(bytes) || bytes < 0) return '';
  const mb = bytes / 1e6;
  return mb < 10 ? mb.toFixed(1) : String(Math.round(mb));
};

export const previewLabel = (dim: number, voxelKpc: number | null): string => {
  const safeDim = typeof dim === 'number' && Number.isFinite(dim) && dim > 0 ? Math.floor(dim) : null;
  const cube = safeDim !== null ? `Preview from ${safeDim} cube` : 'Preview from cube';
  return typeof voxelKpc === 'number' && Number.isFinite(voxelKpc) && voxelKpc > 0
    ? `${cube}, voxel ${sig2(voxelKpc)} kpc`
    : cube;
};

export const REFINING_NOTE = 'Refining with real cells';
export const INTERPOLATION_NOTE = 'Pixels finer than the cells show the smoothing kernel of each cell, with no new information.';
export const CAPPED_NOTE = 'Some wide cells were cut at 24 pixels in this map.';

/** The warning under the map: kernel smoothing when pixels are finer than the cells, and cut cells when the server reports them. */
export function cellWarning(p: HostedProvenance): string {
  if (!p || typeof p !== 'object') return '';
  const capped = Number.isFinite(p.supportCappedCells) && p.supportCappedCells > 0;
  return [p.finerThanCells === true ? INTERPOLATION_NOTE : '', capped ? CAPPED_NOTE : ''].filter(Boolean).join(' ');
}
export const NO_SERVER_NOTE = 'Real-cell maps need the HaloSight server or desktop app.';
export const downloadLine = (bytes: number): string => {
  if (!Number.isFinite(bytes) || bytes <= 0) return 'Download real cells, once';
  return `Download ${megabytes(bytes)} MB of real cells, once`;
};

/** The one line under a real-cell map, from the server's own numbers. */
export function provenanceLine(p: HostedProvenance): string {
  const c = validCellSupport(p?.cellSupport);
  const nCells =
    typeof p?.nCellsInView === 'number' && Number.isFinite(p.nCellsInView) && p.nCellsInView > 0
      ? Math.floor(p.nCellsInView)
      : 0;
  const cells = c
    ? `cell size ${sig2(c.p10)} to ${sig2(c.p90)} kpc (median ${sig2(c.p50)})`
    : nCells > 0
      ? `${nCells} cells in this view`
      : 'no cells in this view';
  const hasPixel = typeof p?.pixelKpc === 'number' && Number.isFinite(p.pixelKpc) && p.pixelKpc >= 0;
  const line = hasPixel
    ? `Real gas cells, ${cells}. Pixel ${sig2(p.pixelKpc)} kpc.`
    : `Real gas cells, ${cells}.`;
  return p?.outsideBundle === true ? `${line} Beyond the hosted cells, no data.` : line;
}

/** Status text for a running job: the stage and, for the download, how far. */
export function stageText(stage: unknown, stages: unknown): string {
  const list = Array.isArray(stages) ? stages.filter(isObj) : [];
  const cur = list.find((s) => own(s, 'name') === stage) ?? null;
  switch (stage) {
    case 'download': {
      const p = cur ? fin(own(cur, 'progress')) : null;
      return p === null ? 'Downloading' : `Downloading ${Math.round(Math.min(1, Math.max(0, p)) * 100)}%`;
    }
    case 'parse':
      return 'Parsing';
    case 'render':
      return 'Drawing';
    case 'encode':
      return 'Finishing';
    default:
      return '';
  }
}

export interface HostedError {
  text: string;
  /** Button after the text: retry the same request, or switch to the Fast kernel. */
  action: 'retry' | 'fast' | null;
}

/** Standing limit for hosted cell packs: gas cells only; stars need local PartType4, dark matter unsupported. */
export const HOSTED_GAS_ONLY_LIMIT =
  'Hosted packs currently include gas cells only. Stellar maps require a local simulation file with PartType4; dark-matter maps are not supported yet.';

/** Plain words for a contract error code; null for codes this table does not know. */
export function hostedErrorInfo(code: string, detail: unknown): HostedError | null {
  if (typeof code !== 'string') return null;
  const d = isObj(detail) ? detail : {};
  switch (code) {
    case 'bundle_not_found':
      return { text: 'No real cells hosted for this object', action: null };
    case 'bundle_too_large_use_bricked':
      return { text: 'This object is too large for in-memory cells, the 256 cube stays', action: null };
    case 'bundle_download_failed':
      return { text: 'The download of real cells failed, try again', action: 'retry' };
    case 'bundle_download_timeout':
      return { text: 'The download of real cells timed out, the part already loaded is kept', action: 'retry' };
    case 'exact_budget_exceeded':
      if (own(d, 'suggestion') === 'maxip_or_minip') {
        return { text: 'The temet rule is too heavy at this size, use fewer pixels or plain Maximum or Minimum', action: null };
      }
      return { text: 'Exact deposition is too heavy at this size, use Fast or fewer pixels or a smaller field of view', action: 'fast' };
    case 'out_of_region':
      return { text: 'This view is beyond the hosted cells', action: null };
    case 'particle_type_unavailable':
      return { text: HOSTED_GAS_ONLY_LIMIT, action: null };
    case 'invalid_fov': {
      const rawReason = own(d, 'reason');
      const reason = typeof rawReason === 'string' ? stripControlChars(rawReason).trim() : '';
      return { text: reason ? `Field of view refused, ${reason}` : 'Field of view refused', action: null };
    }
    case 'missing_object_id':
      return { text: 'The map request had no object', action: null };
    case 'memory_busy':
      return { text: 'Server memory is busy with other maps, try again', action: 'retry' };
    case 'queue_full':
      return { text: 'Server queue is full, try again shortly', action: 'retry' };
    default:
      return null;
  }
}

/** Contract error body, or the failed-job fields, to `{code, detail}`. */
export function errorCodeOf(body: unknown): { code: string; detail: unknown } | null {
  if (!isObj(body)) return null;
  const code = cleanId(own(body, 'code'));
  if (code !== null) return { code, detail: own(body, 'detail') };
  const errCode = cleanId(own(body, 'error_code'));
  if (errCode !== null) return { code: errCode, detail: own(body, 'error_detail') };
  return null;
}
