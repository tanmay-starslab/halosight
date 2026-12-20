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
const fin = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

export function parseHostedCellsLimits(raw: unknown, async_: unknown): HostedCellsLimits | null {
  if (!isObj(raw)) return null;
  const mx = fin(raw.max_pix);
  if (mx === null || mx < 16) return null;
  const jobs = isObj(async_) ? async_ : {};
  return {
    maxPix: Math.floor(mx),
    syncMaxDownloadBytes: fin(raw.sync_max_download_bytes) ?? 16 * 1024 * 1024,
    exactBudgetPixelCells: fin(raw.exact_budget_pixel_cells) ?? 4e7,
    alwaysAsync: jobs.hosted_always_async === true,
  };
}

export function parsePreflight(raw: unknown): HostedPreflight | null {
  if (!isObj(raw) || raw.available !== true) return null;
  const bytes = fin(raw.bytes);
  if (bytes === null || typeof raw.object_id !== 'string') return null;
  return {
    objectId: raw.object_id,
    bytes,
    cached: raw.cached === true,
    nCells: fin(raw.n_cells) ?? 0,
    fitsInMemory: raw.fits_in_memory !== false,
    route: raw.route === 'bricked' ? 'bricked' : 'cells',
    estDownloadS: fin(raw.est_download_s) ?? 0,
    estRenderS: fin(raw.est_render_s) ?? 0,
  };
}

export function parseProvenance(raw: unknown): HostedProvenance | null {
  if (!isObj(raw) || raw.source !== 'hosted_cells' || typeof raw.object_id !== 'string') return null;
  const c = isObj(raw.cell_support_kpc) ? raw.cell_support_kpc : null;
  const p10 = c ? fin(c.p10) : null;
  const p50 = c ? fin(c.p50) : null;
  const p90 = c ? fin(c.p90) : null;
  const region = isObj(raw.region) ? raw.region : {};
  return {
    source: raw.source,
    objectId: raw.object_id,
    nCellsInView: fin(raw.n_cells_in_view) ?? 0,
    cellSupport: p10 !== null && p50 !== null && p90 !== null ? { p10, p50, p90 } : null,
    pixelKpc: fin(raw.pixel_kpc) ?? 0,
    finerThanCells: raw.finer_than_cells === true,
    supportCappedCells: fin(raw.support_capped_cells) ?? 0,
    outsideBundle: region.outside_bundle === true,
  };
}

/** Two significant digits, no exponent, ties round up: 0.0195 gives 0.020, 0.78125 gives 0.78, 12.5 gives 13. */
export function sig2(x: number): string {
  if (!Number.isFinite(x)) return '';
  return x >= 10 ? String(Math.round(x)) : (x * (1 + 1e-12)).toPrecision(2);
}

export const megabytes = (bytes: number): string => {
  const mb = bytes / 1e6;
  return mb < 10 ? mb.toFixed(1) : String(Math.round(mb));
};

export const previewLabel = (dim: number, voxelKpc: number | null): string =>
  voxelKpc !== null && voxelKpc > 0 ? `Preview from ${dim} cube, voxel ${sig2(voxelKpc)} kpc` : `Preview from ${dim} cube`;

export const REFINING_NOTE = 'Refining with real cells';
export const INTERPOLATION_NOTE = 'Pixels finer than the cells show the smoothing kernel of each cell, with no new information.';
export const CAPPED_NOTE = 'Some wide cells were cut at 24 pixels in this map.';

/** The warning under the map: kernel smoothing when pixels are finer than the cells, and cut cells when the server reports them. */
export function cellWarning(p: HostedProvenance): string {
  return [p.finerThanCells ? INTERPOLATION_NOTE : '', p.supportCappedCells > 0 ? CAPPED_NOTE : ''].filter(Boolean).join(' ');
}
export const NO_SERVER_NOTE = 'Real-cell maps need the HaloSight server or desktop app.';
export const downloadLine = (bytes: number): string => `Download ${megabytes(bytes)} MB of real cells, once`;

/** The one line under a real-cell map, from the server's own numbers. */
export function provenanceLine(p: HostedProvenance): string {
  const c = p.cellSupport;
  const cells = c ? `cell size ${sig2(c.p10)} to ${sig2(c.p90)} kpc (median ${sig2(c.p50)})` : 'no cells in this view';
  const line = `Real gas cells, ${cells}. Pixel ${sig2(p.pixelKpc)} kpc.`;
  return p.outsideBundle ? `${line} Beyond the 400 kpc of hosted cells, no data.` : line;
}

/** Status text for a running job: the stage and, for the download, how far. */
export function stageText(stage: unknown, stages: unknown): string {
  const list = Array.isArray(stages) ? stages.filter(isObj) : [];
  const cur = list.find((s) => s.name === stage) ?? null;
  switch (stage) {
    case 'download': {
      const p = cur ? fin(cur.progress) : null;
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
      return { text: 'Exact deposition is too heavy at this size, use Fast or fewer pixels or a smaller field of view', action: 'fast' };
    case 'out_of_region':
      return { text: 'This view is beyond the 400 kpc of hosted cells', action: null };
    case 'particle_type_unavailable':
      return { text: HOSTED_GAS_ONLY_LIMIT, action: null };
    case 'invalid_fov':
      return { text: typeof d.reason === 'string' && d.reason ? `Field of view refused, ${d.reason}` : 'Field of view refused', action: null };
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
  if (typeof body.code === 'string') return { code: body.code, detail: body.detail };
  if (typeof body.error_code === 'string') return { code: body.error_code, detail: body.error_detail };
  return null;
}
