export * from './coreClient';
import {
  API_BASE,
  foldAzimuthDeg,
  readApiErrorMessage,
  readJsonPayload,
} from './coreClient';
import {
  cleanTngApiKey,
  clearTngApiKey,
  getTngSessionApiKey,
  isTngRememberKeyLocally,
  isTngRememberSessionEnabled,
  isTngSessionOnlyMode,
  setTngRememberKeyLocally,
  setTngRememberSessionEnabled,
  setTngSessionApiKey,
  setTngSessionOnlyMode,
  subscribeTngSessionApiKey,
} from '../state/tngKey';
import type { EngineMode, ScaleId } from '../types';

export {
  cleanTngApiKey,
  clearTngApiKey,
  getTngSessionApiKey,
  isTngRememberKeyLocally,
  isTngRememberSessionEnabled,
  isTngSessionOnlyMode,
  setTngRememberKeyLocally,
  setTngRememberSessionEnabled,
  setTngSessionApiKey,
  setTngSessionOnlyMode,
  subscribeTngSessionApiKey,
};

export interface SpectrumExportParams {
  format: 'fits' | 'ascii';
  object: string;
  ion: string;
  lambda_rest_a: number;
  redshift: number;
  resolving_power: number;
  snr: number;
  /** Turbulent broadening the spectrum was made with [km/s]; absent when not known. */
  b_turb_kms?: number;
  estimator?: string;
  cold_phase?: string;
  vel_kms: ArrayLike<number>;
  flux: ArrayLike<number>;
  error?: ArrayLike<number>;
  tau?: ArrayLike<number>;
}

/**
 * Request an observer-ready 1D FITS (`application/fits`) or VPFIT/linetools ASCII `.dat`
 * (`text/plain`) spectrum from `POST /api/spectrum/export`.
 */
export async function exportSpectrumFile(
  params: SpectrumExportParams,
): Promise<{ blob: Blob; filename: string }> {
  const safeObj = (params.object || 'sightline').replace(/[^a-zA-Z0-9_.-]/g, '_');
  const safeIon = (params.ion || 'ion').replace(/[^a-zA-Z0-9_.-]/g, '_');
  const fallbackName = `cgs_${safeObj}_${safeIon}.${params.format === 'fits' ? 'fits' : 'dat'}`;

  const res = await fetch(`${API_BASE}/api/spectrum/export`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      format: params.format,
      object: params.object,
      ion: params.ion,
      lambda_rest_a: params.lambda_rest_a,
      redshift: params.redshift,
      resolving_power: params.resolving_power,
      snr: params.snr,
      b_turb_kms: params.b_turb_kms,
      ...(params.estimator ? { estimator: params.estimator } : {}),
      ...(params.cold_phase ? { cold_phase: params.cold_phase } : {}),
      vel_kms: Array.from(params.vel_kms),
      flux: Array.from(params.flux),
      error: params.error ? Array.from(params.error) : [],
      tau: params.tau ? Array.from(params.tau) : [],
    }),
  });

  if (!res.ok) {
    const detail = await readApiError(res);
    throw new Error(`Spectrum export failed: ${detail}`);
  }

  const disp = res.headers.get('content-disposition') || '';
  const match = disp.match(/filename="?([^";]+)"?/i);
  const filename = match?.[1] || fallbackName;
  const blob = await res.blob();
  return { blob, filename };
}

export interface AzimuthalBin {
  phi_lo: number;
  phi_hi: number;
  n_rays: number;
  n_detected: number;
  median_log_n: number | null;
  p25_log_n: number | null;
  p75_log_n: number | null;
  fc: number;
  fc_lo68: number;
  fc_hi68: number;
}

export interface AzimuthalProfileResult {
  threshold: number;
  total_rays: number;
  bins: AzimuthalBin[];
  major_n_rays: number;
  minor_n_rays: number;
  major_median: number | null;
  minor_median: number | null;
  delta_log_n: number | null;
  major_fc: number;
  major_fc_lo68: number;
  major_fc_hi68: number;
  minor_fc: number;
  minor_fc_lo68: number;
  minor_fc_hi68: number;
  mann_whitney_u: number;
  mann_whitney_z: number;
  p_value: number;
}


function erfcNonnegLocal(x: number): number {
  if (!Number.isFinite(x) || x <= 0) return 1;
  if (x > 27) return 0;
  const t = 1 / (1 + 0.3275911 * x);
  const poly =
    t *
    (0.254829592 +
      t * (-0.284496736 + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429))));
  return Math.max(0, Math.min(1, poly * Math.exp(-x * x)));
}

function wilsonCi68Local(k: number, n: number): [number, number] {
  if (!(n > 0)) return [0, 0];
  const p = Math.max(0, Math.min(n, k)) / n;
  const denom = 1 + 1 / n;
  const center = (p + 1 / (2 * n)) / denom;
  const rad = Math.sqrt(Math.max(0, (p * (1 - p)) / n + 1 / (4 * n * n)));
  const half = rad / denom;
  return [Math.max(0, Math.min(1, center - half)), Math.max(0, Math.min(1, center + half))];
}

function linearSortedQuantileLocal(sorted: number[], q: number): number {
  if (sorted.length === 0) return 0;
  if (sorted.length === 1) return sorted[0];
  const pos = Math.max(0, Math.min(1, q)) * (sorted.length - 1);
  const lo = Math.floor(pos);
  const hi = Math.min(sorted.length - 1, lo + 1);
  return sorted[lo] + (pos - lo) * (sorted[hi] - sorted[lo]);
}

function censoredSortedQuantileLocal(sorted: number[], q: number): number | null {
  if (sorted.length === 0) return null;
  const pos = Math.max(0, Math.min(1, q)) * (sorted.length - 1);
  const lo = sorted[Math.floor(pos)];
  return Number.isFinite(lo) ? linearSortedQuantileLocal(sorted, q) : null;
}

function cmpNumAscLocal(a: number, b: number): number {
  return a === b ? 0 : a < b ? -1 : 1;
}

function mannWhitneyMinorVsMajorLocal(
  minor: number[],
  major: number[],
): { u: number; z: number; p: number } {
  const n1 = minor.length;
  const n2 = major.length;
  if (n1 === 0 || n2 === 0) return { u: 0, z: 0, p: 1 };
  const nTotal = n1 + n2;
  const combined: Array<{ v: number; isMinor: boolean }> = [];
  for (const v of minor) combined.push({ v, isMinor: true });
  for (const v of major) combined.push({ v, isMinor: false });
  combined.sort((a, b) => cmpNumAscLocal(a.v, b.v));

  let rankSumMinor = 0;
  let tieTerm = 0;
  let i = 0;
  while (i < nTotal) {
    let j = i + 1;
    while (
      j < nTotal &&
      (combined[j].v === combined[i].v || Math.abs(combined[j].v - combined[i].v) <= 1e-12)
    ) {
      j++;
    }
    const avgRank = 0.5 * (i + 1 + j);
    const runLen = j - i;
    if (runLen > 1) tieTerm += runLen * runLen * runLen - runLen;
    for (let k = i; k < j; k++) {
      if (combined[k].isMinor) rankSumMinor += avgRank;
    }
    i = j;
  }

  const u1 = Math.max(0, Math.min(n1 * n2, rankSumMinor - 0.5 * n1 * (n1 + 1)));
  const mu = 0.5 * n1 * n2;
  if (nTotal <= 1) return { u: u1, z: 0, p: 1 };
  const varU = ((n1 * n2) / 12) * (nTotal + 1 - tieTerm / (nTotal * (nTotal - 1)));
  if (!Number.isFinite(varU) || varU <= 1e-15) return { u: u1, z: 0, p: 1 };
  const diff = u1 - mu;
  const z = Math.abs(diff) <= 0.5 ? 0 : Math.sign(diff) * ((Math.abs(diff) - 0.5) / Math.sqrt(varU));
  const p = erfcNonnegLocal(Math.abs(z) / Math.SQRT2);
  return { u: u1, z, p };
}

/**
 * Exact client-side mirror of `cgs_core::compute_azimuthal_profile` for zero-flicker
 * synchronous canvas rendering and offline fallback.
 */
export function computeAzimuthalProfileLocal(
  azDeg: ArrayLike<number>,
  logN: ArrayLike<number>,
  threshold: number,
  nBins = 6,
): AzimuthalProfileResult {
  const binsCount = Math.max(1, Math.min(90, Math.round(nBins || 6)));
  const effThresh = Number.isFinite(threshold) ? threshold : 0;
  const nPairs = Math.min(azDeg.length, logN.length);
  const folded: Array<[number, number]> = [];
  for (let i = 0; i < nPairs; i++) {
    const az = azDeg[i];
    const ln = logN[i];
    // Retain zero-column sightlines encoded as -Infinity as non-detections
    if (Number.isFinite(az) && (Number.isFinite(ln) || ln === -Infinity)) {
      folded.push([foldAzimuthDeg(az), ln]);
    }
  }

  const step = 90 / binsCount;
  const bins: AzimuthalBin[] = [];
  for (let b = 0; b < binsCount; b++) {
    const phiLo = b * step;
    const phiHi = (b + 1) * step;
    const isLast = b + 1 === binsCount;
    const vals: number[] = [];
    let nDet = 0;
    for (const [phi, ln] of folded) {
      const inBin = isLast
        ? phi >= phiLo - 1e-9 && phi <= phiHi + 1e-9
        : phi >= phiLo - 1e-9 && phi < phiHi - 1e-9;
      if (!inBin) continue;
      vals.push(ln);
      if (ln >= effThresh) nDet++;
    }
    const nRays = vals.length;
    if (nRays > 0) {
      vals.sort(cmpNumAscLocal);
      const [lo, hi] = wilsonCi68Local(nDet, nRays);
      bins.push({
        phi_lo: phiLo,
        phi_hi: phiHi,
        n_rays: nRays,
        n_detected: nDet,
        median_log_n: censoredSortedQuantileLocal(vals, 0.5),
        p25_log_n: censoredSortedQuantileLocal(vals, 0.25),
        p75_log_n: censoredSortedQuantileLocal(vals, 0.75),
        fc: nDet / nRays,
        fc_lo68: lo,
        fc_hi68: hi,
      });
    } else {
      bins.push({
        phi_lo: phiLo,
        phi_hi: phiHi,
        n_rays: 0,
        n_detected: 0,
        median_log_n: null,
        p25_log_n: null,
        p75_log_n: null,
        fc: 0,
        fc_lo68: 0,
        fc_hi68: 0,
      });
    }
  }

  const majorVals: number[] = [];
  let majorDet = 0;
  const minorVals: number[] = [];
  let minorDet = 0;
  for (const [phi, ln] of folded) {
    if (phi <= 30 + 1e-9) {
      majorVals.push(ln);
      if (ln >= effThresh) majorDet++;
    } else if (phi >= 60 - 1e-9) {
      minorVals.push(ln);
      if (ln >= effThresh) minorDet++;
    }
  }

  let majorMedian: number | null = null;
  let majorFc = 0;
  let majorLo = 0;
  let majorHi = 0;
  if (majorVals.length > 0) {
    const s = [...majorVals].sort(cmpNumAscLocal);
    majorMedian = censoredSortedQuantileLocal(s, 0.5);
    majorFc = majorDet / majorVals.length;
    [majorLo, majorHi] = wilsonCi68Local(majorDet, majorVals.length);
  }

  let minorMedian: number | null = null;
  let minorFc = 0;
  let minorLo = 0;
  let minorHi = 0;
  if (minorVals.length > 0) {
    const s = [...minorVals].sort(cmpNumAscLocal);
    minorMedian = censoredSortedQuantileLocal(s, 0.5);
    minorFc = minorDet / minorVals.length;
    [minorLo, minorHi] = wilsonCi68Local(minorDet, minorVals.length);
  }

  const deltaLogN =
    minorMedian !== null && majorMedian !== null ? minorMedian - majorMedian : null;
  const mw = mannWhitneyMinorVsMajorLocal(minorVals, majorVals);

  return {
    threshold: effThresh,
    total_rays: folded.length,
    bins,
    major_n_rays: majorVals.length,
    minor_n_rays: minorVals.length,
    major_median: majorMedian,
    minor_median: minorMedian,
    delta_log_n: deltaLogN,
    major_fc: majorFc,
    major_fc_lo68: majorLo,
    major_fc_hi68: majorHi,
    minor_fc: minorFc,
    minor_fc_lo68: minorLo,
    minor_fc_hi68: minorHi,
    mann_whitney_u: mw.u,
    mann_whitney_z: mw.z,
    p_value: mw.p,
  };
}

/**
 * Compute azimuthal CGM bimodality profile via Rust cgs-server (`POST /api/kinematics/azimuthal`),
 * falling back cleanly to the identical local algorithm if offline.
 */
export async function fetchAzimuthalProfile(params: {
  az_deg: ArrayLike<number>;
  log_n: ArrayLike<number>;
  threshold: number;
  n_bins?: number;
  signal?: AbortSignal;
}): Promise<AzimuthalProfileResult> {
  const nBins = params.n_bins ?? 6;
  try {
    const res = await fetch(`${API_BASE}/api/kinematics/azimuthal`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        az_deg: Array.from(params.az_deg),
        log_n: Array.from(params.log_n),
        threshold: params.threshold,
        n_bins: nBins,
      }),
      signal: params.signal,
    });
    if (res.ok) {
      const json = (await res.json()) as AzimuthalProfileResult | null;
      if (json && typeof json === 'object' && Array.isArray(json.bins) && typeof json.p_value === 'number') {
        return json;
      }
    }
  } catch (err) {
    if (params.signal?.aborted) throw err;
  }
  return computeAzimuthalProfileLocal(params.az_deg, params.log_n, params.threshold, nBins);
}

/** Pixel statistics of a full-precision ion column map (`POST /api/projections/column-stats`). */
export interface ColumnStatsResponse {
  /** `active` for the loaded snapshot; `demo-*` for a built-in demo. */
  source: string;
  ion: string;
  rvir_kpc: number;
  redshift: number;
  n_pixels: number;
  dx_per_pixel: number;
  cddf_log_n: number[];
  cddf: Array<number | null>;
  r_rvir_edges: number[];
  pixels_per_bin: number[];
  log_n_p16: Array<number | null>;
  log_n_p50: Array<number | null>;
  log_n_p84: Array<number | null>;
  covering: Array<{
    log_n_min: number;
    f_c: Array<number | null>;
    f_c_cumulative: Array<number | null>;
  }>;
}

export async function fetchColumnStats(params: {
  ion: string;
  thresholds: number[];
  model?: string;
  signal?: AbortSignal;
}): Promise<ColumnStatsResponse> {
  const payload: { ion: string; thresholds: number[]; model?: string } = {
    ion: params.ion,
    thresholds: params.thresholds,
  };
  if (params.model) {
    payload.model = params.model;
  }
  const res = await fetch(`${API_BASE}/api/projections/column-stats`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal: params.signal,
  });
  if (!res.ok) {
    const detail = await readApiErrorMessage(res, { includeStatusPrefix: true });
    throw new Error(`column-stats ${detail}`);
  }
  return readJsonPayload<ColumnStatsResponse>(res, 'column-stats');
}

/* ============================================================================
 * Wave 29A: Universal TNG Supplementary & Multi-Simulation Catalog Auto-Joiner
 * ============================================================================ */

export interface CatalogColumnMeta {
  key: string;
  label: string;
  unit: string;
  description: string;
  family: string;
  family_label: string;
  log_recommended: boolean;
  min: number | null;
  max: number | null;
  finite_count: number;
  dtype: 'float64' | 'int64' | 'string';
}

export interface JoinedCatalogSummary {
  id: string;
  name: string;
  path: string;
  family: string;
  family_label: string;
  snapshot_num: number | null;
  id_column: string;
  row_count: number;
  matched_rows: number;
  duplicate_id_count?: number;
  column_count: number;
}

export interface CatalogColumnsOverview {
  loaded_count: number;
  row_count: number;
  join_mode: 'left' | 'inner';
  join_elapsed_ms: number;
  catalogs: JoinedCatalogSummary[];
  columns: CatalogColumnMeta[];
}

export interface CatalogInspectFileInfo {
  path: string;
  name: string;
  format?: string;
  family?: string;
  family_label?: string;
  default_group?: string;
  snapshot_num?: number | null;
  available_snapshots?: number[];
  available_groups?: string[];
  id_dataset?: string;
  row_count?: number;
  datasets?: Array<{ name: string; shape: number[]; dtype: string; unit?: string }>;
  size_bytes?: number;
  inspect_ms?: number;
  error?: string;
}

export interface CatalogInspectResponse extends CatalogInspectFileInfo {
  is_dir?: boolean;
  file_count?: number;
  files?: CatalogInspectFileInfo[];
}

export interface CatalogColumnFilter {
  column: string;
  min?: number | null;
  max?: number | null;
}

export interface CatalogScatterQueryRequest {
  x_col: string;
  y_col: string;
  color_col?: string | null;
  x_log?: boolean;
  y_log?: boolean;
  color_log?: boolean;
  filters?: CatalogColumnFilter[];
  max_points?: number;
}

export interface CatalogScatterPoint {
  id: number;
  x: number;
  y: number;
  color?: number | null;
}

export interface CatalogBinnedMedian {
  x_center: number;
  y_median: number;
  y_p16: number;
  y_p84: number;
  count: number;
}

export interface CatalogScatterQueryResponse {
  points: CatalogScatterPoint[];
  x_meta: CatalogColumnMeta;
  y_meta: CatalogColumnMeta;
  color_meta?: CatalogColumnMeta | null;
  x_log: boolean;
  y_log: boolean;
  color_log: boolean;
  pearson_r: number | null;
  spearman_rho: number | null;
  slope: number | null;
  intercept: number | null;
  median_y_binned: CatalogBinnedMedian[];
  total_matched: number;
  subsampled: boolean;
}

export interface SubhaloDossierField {
  key: string;
  label: string;
  value: number | null;
  str_value?: string | null;
  unit: string;
  description: string;
}

export interface SubhaloDossierGroup {
  family: string;
  family_label: string;
  table_name: string;
  snapshot_num: number | null;
  fields: SubhaloDossierField[];
}

export interface SubhaloDossier {
  subhalo_id: number;
  groups: SubhaloDossierGroup[];
}

type CatalogOverviewListener = (overview: CatalogColumnsOverview) => void;
const catalogOverviewListeners = new Set<CatalogOverviewListener>();
let lastCatalogOverview: CatalogColumnsOverview | null = null;

export function getCachedCatalogOverview(): CatalogColumnsOverview | null {
  return lastCatalogOverview;
}

export function subscribeCatalogOverview(listener: CatalogOverviewListener): () => void {
  catalogOverviewListeners.add(listener);
  return () => {
    catalogOverviewListeners.delete(listener);
  };
}

function emitCatalogOverview(overview: CatalogColumnsOverview): void {
  lastCatalogOverview = overview;
  for (const fn of catalogOverviewListeners) {
    try {
      fn(overview);
    } catch {
      // ignore subscriber errors
    }
  }
}

async function readApiError(res: Response, extraSecrets: readonly string[] = []): Promise<string> {
  return readApiErrorMessage(res, { extraSecrets });
}

export async function inspectCatalogPath(path: string): Promise<CatalogInspectResponse> {
  const res = await fetch(`${API_BASE}/api/catalog/inspect`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path }),
  });
  if (!res.ok) {
    throw new Error(await readApiError(res));
  }
  return readJsonPayload<CatalogInspectResponse>(res);
}

export async function loadSupplementaryCatalogs(req: {
  paths?: string[];
  snapshot?: number | null;
  group?: string | null;
  join_mode?: 'left' | 'inner';
  append?: boolean;
  demo_bundle?: string;
  max_rows?: number;
}): Promise<CatalogColumnsOverview> {
  const res = await fetch(`${API_BASE}/api/catalog/load`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(req),
  });
  if (!res.ok) {
    throw new Error(await readApiError(res));
  }
  const overview = await readJsonPayload<CatalogColumnsOverview>(res);
  emitCatalogOverview(overview);
  return overview;
}

export async function fetchCatalogColumns(): Promise<CatalogColumnsOverview> {
  const res = await fetch(`${API_BASE}/api/catalog/columns`);
  if (!res.ok) {
    throw new Error(await readApiError(res));
  }
  const overview = await readJsonPayload<CatalogColumnsOverview>(res);
  emitCatalogOverview(overview);
  return overview;
}

export async function queryCatalogScatter(
  req: CatalogScatterQueryRequest,
): Promise<CatalogScatterQueryResponse> {
  const res = await fetch(`${API_BASE}/api/catalog/query`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(req),
  });
  if (!res.ok) {
    throw new Error(await readApiError(res));
  }
  return readJsonPayload<CatalogScatterQueryResponse>(res);
}

export async function fetchSubhaloDossier(subhaloId: number, signal?: AbortSignal): Promise<SubhaloDossier> {
  const res = await fetch(`${API_BASE}/api/catalog/subhalo/${encodeURIComponent(String(subhaloId))}`, { signal });
  if (!res.ok) {
    throw new Error(await readApiError(res));
  }
  return readJsonPayload<SubhaloDossier>(res);
}

export async function clearSupplementaryCatalogs(): Promise<void> {
  const res = await fetch(`${API_BASE}/api/catalog/clear`, {
    method: 'POST',
  });
  if (!res.ok) {
    throw new Error(await readApiError(res));
  }
  emitCatalogOverview({
    loaded_count: 0,
    row_count: 0,
    join_mode: 'left',
    join_elapsed_ms: 0,
    catalogs: [],
    columns: [],
  });
}

// ============================================================================
// Wave 29B: Direct IllustrisTNG Web API Connector & SSD Write-Through Cache
// ============================================================================

export interface TngCosmology {
  name: string;
  h: number;
  omega_m: number;
  omega_lambda: number;
  omega_b: number;
}

export interface TngRedshiftPreset {
  snap: number;
  redshift: number;
  label: string;
}

export interface TngSimulationInfo {
  name: string;
  box_size_mpc_h: number;
  box_size_mpc: number;
  m_baryon_msun: number | null;
  m_dm_msun: number;
  is_dark: boolean;
  scale: ScaleId;
  description: string;
}

export interface TngSearchCategory {
  id: string;
  label: string;
  short_label: string;
}

export interface TngSearchFieldSpec {
  key: string;
  category: string;
  label: string;
  short_label: string;
  unit: string;
  value_kind: 'log_mass' | 'float' | 'int' | 'bool' | string;
  valid_min: number;
  valid_max: number;
  default_min: number | null;
  default_max: number | null;
  description: string;
}

export interface TngSearchFieldsResponse {
  categories: TngSearchCategory[];
  fields: TngSearchFieldSpec[];
}

export interface TngSearchFilter {
  field: string;
  min?: number;
  max?: number;
  eq?: string;
}

export type TngCutoutProfile = 'cgm_minimal' | 'mhd_metals' | 'standard' | 'gas_only' | 'full';

export interface TngSubhaloMeta {
  sim: string;
  snap: number;
  subhalo_id: number;
  redshift: number | null;
  log_mstar: number | null;
  log_mtot: number | null;
  log_mgas: number | null;
  log_mbh: number | null;
  sfr: number | null;
  primary_flag: boolean | null;
  halfmassrad_stars_ckpc_h: number | null;
  len_gas: number | null;
  len_stars: number | null;
  len_dm: number | null;
  len_bhs?: number | null;
  pos_ckpc_h: [number, number, number] | null;
  fields_preset?: string | null;
  has_stars?: boolean | null;
  has_bhs?: boolean | null;
  has_dm?: boolean | null;
  sha256_short?: string | null;
  cutout_query?: string | null;
}

export interface CachedTngCutout {
  sim: string;
  snap: number;
  subhalo_id: number;
  path: string;
  size_bytes: number;
  has_mpb: boolean;
  mpb_path: string | null;
  fields_preset?: string | null;
  has_stars?: boolean | null;
  has_bhs?: boolean | null;
  has_dm?: boolean | null;
  sha256_short?: string | null;
  modified_unix_s?: number | null;
  meta: TngSubhaloMeta | null;
}

export interface TngCacheListResponse {
  total_count: number;
  total_bytes: number;
  cached_cutouts: CachedTngCutout[];
  elapsed_ms: number;
}

export interface TngCacheDeleteResponse {
  deleted: boolean;
  sim: string;
  snap: number;
  subhalo_id: number;
  freed_bytes: number;
  remaining_count: number;
}

export interface TngBatchFetchRequest {
  sim: string;
  snap: number;
  subhalo_ids: number[];
  cutout_profile?: TngCutoutProfile;
  fields_preset?: TngCutoutProfile;
  force_refresh?: boolean;
}

export interface TngBatchItemResult {
  subhalo_id: number;
  status: 'ok' | 'error' | string;
  cached: boolean;
  bytes: number;
  fields_preset: string;
  cutout_path?: string;
  sha256_short?: string;
  elapsed_ms: number;
  error?: string;
  error_category?: string;
}

export interface TngBatchFetchResponse {
  sim: string;
  snap: number;
  cutout_profile: string;
  total: number;
  succeeded: number;
  cached_hits: number;
  downloaded: number;
  failed: number;
  total_bytes: number;
  total_elapsed_ms: number;
  items: TngBatchItemResult[];
}

export interface TngSimulationsResponse {
  simulations: TngSimulationInfo[];
  redshift_presets: TngRedshiftPreset[];
  cosmology: TngCosmology;
  has_server_key: boolean;
  cached_cutouts: CachedTngCutout[];
  search_categories?: TngSearchCategory[];
  search_fields?: TngSearchFieldSpec[];
}

export interface TngSearchRequest {
  sim: string;
  snap: number;
  log_mstar_min?: number;
  log_mstar_max?: number;
  sfr_min?: number;
  sfr_max?: number;
  log_mbh_min?: number;
  primary_only?: boolean;
  filters?: TngSearchFilter[];
  limit?: number;
  offset?: number;
  order_by?: string;
}

export interface TngSearchRow {
  id: number;
  sim: string;
  snap: number;
  log_mstar: number | null;
  log_mtot?: number | null;
  mass_log_msun: number | null;
  sfr: number | null;
  log_mbh: number | null;
  mass_gas: number | null;
  log_mgas: number | null;
  halfmassrad_stars?: number | null;
  vmax?: number | null;
  veldisp?: number | null;
  gasmetallicity?: number | null;
  starmetallicity?: number | null;
  len_gas?: number | null;
  len_stars?: number | null;
  primary_flag: boolean | null;
  grnr?: number | null;
  extra_fields?: Record<string, unknown>;
  cached: boolean;
  cached_preset?: string | null;
}

export interface TngSearchResponse {
  sim: string;
  snap: number;
  count: number;
  limit?: number;
  offset?: number;
  has_next?: boolean;
  has_prev?: boolean;
  results: TngSearchRow[];
  elapsed_ms: number;
}

export interface TngFetchCutoutRequest {
  sim: string;
  snap: number;
  subhalo_id: number;
  cutout_profile?: TngCutoutProfile;
  fields_preset?: TngCutoutProfile;
  force_refresh?: boolean;
  auto_open?: boolean;
  max_cells?: number;
}

export interface TngFetchCutoutResponse {
  status: string;
  sim: string;
  snap: number;
  subhalo_id: number;
  fields_preset: string;
  cutout_path: string;
  meta: TngSubhaloMeta;
  cached: boolean;
  bytes: number;
  elapsed_ms: number;
  auto_open: boolean;
  max_cells: number | null;
  has_mpb: boolean;
}

export interface TngFetchTreeResponse {
  status: string;
  sim: string;
  snap: number;
  subhalo_id: number;
  mpb_path: string;
  cached: boolean;
  bytes: number;
  elapsed_ms: number;
}

export interface TngVerifyKeyResponse {
  valid: boolean;
  key_source: 'session' | 'server' | 'none' | string;
  simulation_count: number;
  sample_simulations: string[];
  status_code: number;
  detail: string;
  elapsed_ms: number;
}

function buildTngHeaders(apiKey?: string): Record<string, string> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const raw = apiKey !== undefined ? apiKey : (getTngSessionApiKey() ?? '');
  const cleaned = cleanTngApiKey(raw);
  if (cleaned) {
    headers['X-TNG-API-Key'] = cleaned;
  } else if (raw.trim()) {
    // Pass raw trimmed value when non-empty ASCII so server can report format error explicitly
    const asciiSafe = raw.trim().replace(/[^\x20-\x7e]/g, '');
    if (asciiSafe) {
      headers['X-TNG-API-Key'] = asciiSafe;
    }
  }
  return headers;
}

async function parseTngError(res: Response, apiKey?: string): Promise<string> {
  const sessionKey = getTngSessionApiKey() ?? '';
  const secrets = [apiKey ?? '', cleanTngApiKey(apiKey ?? ''), sessionKey, cleanTngApiKey(sessionKey)];
  return readApiError(res, secrets);
}

/**
 * Live-verify the provided (or server-configured) IllustrisTNG API key via `POST /api/tng/verify-key`.
 */
export async function verifyTngApiKey(apiKey?: string): Promise<TngVerifyKeyResponse> {
  const res = await fetch(`${API_BASE}/api/tng/verify-key`, {
    method: 'POST',
    headers: buildTngHeaders(apiKey),
  });
  if (!res.ok) {
    throw new Error(await parseTngError(res, apiKey));
  }
  return readJsonPayload<TngVerifyKeyResponse>(res);
}

/**
 * Fetch supported IllustrisTNG simulations, redshift presets, server API key presence,
 * and locally cached SSD cutouts via `GET /api/tng/simulations`.
 */
export async function fetchTngSimulations(): Promise<TngSimulationsResponse> {
  const res = await fetch(`${API_BASE}/api/tng/simulations`);
  if (!res.ok) {
    throw new Error(await parseTngError(res));
  }
  return readJsonPayload<TngSimulationsResponse>(res);
}

/**
 * Search IllustrisTNG subhalos by stellar mass, SFR, BH mass, and central status
 * via `POST /api/tng/search`.
 */
export async function searchTngSubhalos(
  req: TngSearchRequest,
  apiKey?: string,
): Promise<TngSearchResponse> {
  const res = await fetch(`${API_BASE}/api/tng/search`, {
    method: 'POST',
    headers: buildTngHeaders(apiKey),
    body: JSON.stringify(req),
  });
  if (!res.ok) {
    throw new Error(await parseTngError(res, apiKey));
  }
  return readJsonPayload<TngSearchResponse>(res);
}

/**
 * Stream and atomically cache a TNG `cutout.hdf5` + `meta.json` via `POST /api/tng/fetch-cutout`.
 */
export async function fetchTngCutout(
  req: TngFetchCutoutRequest,
  apiKey?: string,
): Promise<TngFetchCutoutResponse> {
  const res = await fetch(`${API_BASE}/api/tng/fetch-cutout`, {
    method: 'POST',
    headers: buildTngHeaders(apiKey),
    body: JSON.stringify(req),
  });
  if (!res.ok) {
    throw new Error(await parseTngError(res, apiKey));
  }
  return readJsonPayload<TngFetchCutoutResponse>(res);
}

/**
 * Stream and atomically cache a SubLink main progenitor branch (`mpb.hdf5`)
 * via `POST /api/tng/fetch-tree`.
 */
export async function fetchTngTree(
  req: { sim: string; snap: number; subhalo_id: number; force_refresh?: boolean },
  apiKey?: string,
): Promise<TngFetchTreeResponse> {
  const res = await fetch(`${API_BASE}/api/tng/fetch-tree`, {
    method: 'POST',
    headers: buildTngHeaders(apiKey),
    body: JSON.stringify(req),
  });
  if (!res.ok) {
    throw new Error(await parseTngError(res, apiKey));
  }
  return readJsonPayload<TngFetchTreeResponse>(res);
}

/**
 * List locally cached IllustrisTNG cutouts with disk size and SHA-256 telemetry
 * via `GET /api/tng/cache`.
 */
export async function fetchTngCache(): Promise<TngCacheListResponse> {
  const res = await fetch(`${API_BASE}/api/tng/cache`);
  if (!res.ok) {
    throw new Error(await parseTngError(res));
  }
  return readJsonPayload<TngCacheListResponse>(res);
}

/**
 * Delete a single locally cached IllustrisTNG cutout directory
 * via `DELETE /api/tng/cache/{sim}/{snap}/{subhalo_id}`.
 */
export async function deleteTngCacheEntry(
  sim: string,
  snap: number,
  subhaloId: number,
): Promise<TngCacheDeleteResponse> {
  const res = await fetch(
    `${API_BASE}/api/tng/cache/${encodeURIComponent(sim)}/${encodeURIComponent(String(snap))}/${encodeURIComponent(String(subhaloId))}`,
    { method: 'DELETE' },
  );
  if (!res.ok) {
    throw new Error(await parseTngError(res));
  }
  return readJsonPayload<TngCacheDeleteResponse>(res);
}

/**
 * Run bounded sequential multi-subhalo cutout prefetch via `POST /api/tng/batch-fetch`.
 */
export async function batchFetchTngCutouts(
  req: TngBatchFetchRequest,
  apiKey?: string,
): Promise<TngBatchFetchResponse> {
  const res = await fetch(`${API_BASE}/api/tng/batch-fetch`, {
    method: 'POST',
    headers: buildTngHeaders(apiKey),
    body: JSON.stringify(req),
  });
  if (!res.ok) {
    throw new Error(await parseTngError(res, apiKey));
  }
  return readJsonPayload<TngBatchFetchResponse>(res);
}

// ============================================================================
// Wave 31A: SubLink / LHaloTree Merger Tree & Cosmic Assembly History
// ============================================================================

export type HistoryDemoPreset = 'mw_starforming' | 'quenched_elliptical' | 'cluster_bcg';

export interface AssemblyMeta {
  source_kind: string;
  sim_name: string;
  subhalo_id: number;
  root_snap: number;
  n_snaps: number;
  n_mergers_total: number;
  n_major_mergers: number;
  n_minor_mergers: number;
  last_major_merger_t_lb_gyr: number | null;
  last_major_merger_z: number | null;
  kinetic_switch_t_lb_gyr: number | null;
  kinetic_switch_z: number | null;
  quenching_t_lb_gyr: number | null;
  quenching_z: number | null;
  final_ex_situ_frac: number;
}

export interface MpbPoint {
  snap_num: number;
  redshift: number;
  lookback_gyr: number;
  subfind_id: number;
  subhalo_id: number;
  m200c_msun: number;
  mstar_msun: number;
  mstar_insitu_msun: number;
  mstar_exsitu_msun: number;
  mgas_msun: number;
  sfr_msun_yr: number;
  ssfr_yr_inv: number;
  z_gas_zsun: number;
  rhalf_star_kpc: number;
  mbh_msun: number;
  mdot_bh_msun_yr: number;
  eddington_ratio: number;
  cum_egy_therm_erg: number;
  cum_egy_kin_erg: number;
  chi_kin_threshold: number;
}

export interface TreeNode {
  node_id: number;
  snap_num: number;
  redshift: number;
  lookback_gyr: number;
  subfind_id: number;
  mstar_msun: number;
  mgas_msun: number;
  gas_frac: number;
  is_mpb: boolean;
  branch_depth: number;
  parent_node_id: number | null;
}

export interface TreeEdge {
  from_node_id: number;
  to_node_id: number;
  is_mpb: boolean;
  is_merger: boolean;
  mass_ratio?: number | null;
}

export interface MergerEvent {
  merger_id: number;
  snap_num: number;
  redshift: number;
  t_lb_gyr: number;
  mass_ratio: number;
  classification: 'major' | 'minor' | 'mini';
  m1_msun: number;
  m2_msun: number;
  progenitor_node_id: number;
  progenitor_subfind_id: number;
  descendant_node_id: number;
  gas_frac_progenitor: number;
  is_wet: boolean;
}

export interface AssemblyHistory {
  meta: AssemblyMeta;
  mpb: MpbPoint[];
  dag_nodes: TreeNode[];
  dag_edges: TreeEdge[];
  mergers: MergerEvent[];
}

export interface HistoryLoadRequest {
  path?: string;
  bh_mergers_path?: string;
  bh_details_path?: string;
  subhalo_id?: number;
  cached_tng?: {
    sim: string;
    snap: number;
    subhalo_id: number;
  };
  demo_preset?: HistoryDemoPreset;
}

export async function fetchActiveAssemblyHistory(): Promise<AssemblyHistory> {
  const res = await fetch(`${API_BASE}/api/history/active`);
  if (!res.ok) {
    throw new Error(await readApiError(res));
  }
  return readJsonPayload<AssemblyHistory>(res);
}

export async function loadAssemblyHistory(req: HistoryLoadRequest): Promise<AssemblyHistory> {
  const res = await fetch(`${API_BASE}/api/history/load`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(req),
  });
  if (!res.ok) {
    throw new Error(await readApiError(res));
  }
  return readJsonPayload<AssemblyHistory>(res);
}

// ============================================================================
// Wave 32: Optical Morphology (CAS / Gini-M20 / Sersic n), UVJ / CMD & Cosmic Web
// ============================================================================

export type MorphEnvPreset = 'active' | 'spiral_disk' | 'elliptical_bulge' | 'major_merger';
export type OpticalViewMode = 'face_on' | 'edge_on';
export type CosmicWebClass = 'node' | 'filament' | 'sheet' | 'void';

export interface SersicProfileResult {
  sersic_n: number;
  sersic_re_kpc: number;
  sersic_re_px: number;
  sersic_ie: number;
  rms_residual_mag: number;
  r_kpc: number[];
  mu_r: number[];
  sersic_model_mu: number[];
}

export interface OpticalMorphologyMetrics {
  centroid_x_px: number;
  centroid_y_px: number;
  ellipticity: number;
  position_angle_deg: number;
  r_petrosian_px: number;
  r_petrosian_kpc: number;
  r_half_px: number;
  r_half_kpc: number;
  r20_px: number;
  r80_px: number;
  concentration_c: number;
  asymmetry_a: number;
  smoothness_s: number;
  gini: number;
  m20: number;
  s_g_m20: number;
  is_merger: boolean;
  morph_locus: string;
  sersic: SersicProfileResult;
}

export interface GalaxyPhotometry {
  m_r_abs: number;
  g_minus_r: number;
  u_minus_v: number;
  v_minus_j: number;
  av_dust_mag: number;
  is_quiescent_uvj: boolean;
  uvj_class: string;
  source_label: string;
}

export interface PopulationGalaxyPoint {
  id: number;
  gini: number;
  m20: number;
  u_minus_v: number;
  v_minus_j: number;
  m_r_abs: number;
  g_minus_r: number;
  sersic_n: number;
  is_quiescent: boolean;
  is_merger: boolean;
}

export interface MorphologyAnalysisResponse {
  preset: string;
  view: OpticalViewMode;
  source_label: string;
  image_source: string;
  cutout_size: number;
  fov_kpc: number;
  cutout_rgb_base64: string;
  metrics: OpticalMorphologyMetrics;
  photometry: GalaxyPhotometry;
  population_source: string;
  population: PopulationGalaxyPoint[];
}

export interface CosmicWebFractions {
  f_vol_node: number;
  f_vol_filament: number;
  f_vol_sheet: number;
  f_vol_void: number;
  f_mass_node: number;
  f_mass_filament: number;
  f_mass_sheet: number;
  f_mass_void: number;
}

export interface DisperseCompass {
  d_skel_mpc_h: number;
  d_node_mpc_h: number;
  d_saddle_1_mpc_h: number;
  d_saddle_2_mpc_h: number | null;
  d_minima_mpc_h: number;
  delta_5: number;
  subhalo_id: number | null;
  from_catalog: boolean;
  source_label: string;
}

export interface EnvironmentAnalysisResponse {
  source_label: string;
  preset: string;
  grid_n: number;
  box_size_mpc: number;
  smoothing_mpc: number;
  lambda_th: number;
  halo_class: CosmicWebClass;
  halo_class_label: string;
  halo_eigenvalues: [number, number, number];
  halo_shear_qr: number;
  halo_overdensity: number;
  halo_slice_xy: [number, number];
  fractions: CosmicWebFractions;
  slice_classes: number[];
  slice_log_one_plus_delta: number[];
  slice_shear_qr: number[];
  disperse: DisperseCompass;
}

export async function fetchMorphologyAnalysis(req: {
  preset?: MorphEnvPreset;
  view?: OpticalViewMode;
  subhalo_id?: number;
}): Promise<MorphologyAnalysisResponse> {
  const res = await fetch(`${API_BASE}/api/analysis/morphology`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(req),
  });
  if (!res.ok) {
    throw new Error(await readApiError(res));
  }
  return readJsonPayload<MorphologyAnalysisResponse>(res);
}

export async function fetchEnvironmentAnalysis(req: {
  preset?: MorphEnvPreset;
  grid_n?: number;
  smoothing_mpc?: number;
  lambda_th?: number;
  subhalo_id?: number;
}): Promise<EnvironmentAnalysisResponse> {
  const res = await fetch(`${API_BASE}/api/analysis/environment`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(req),
  });
  if (!res.ok) {
    throw new Error(await readApiError(res));
  }
  return readJsonPayload<EnvironmentAnalysisResponse>(res);
}

// ============================================================================
// Wave 30B: On-the-Fly Galaxy Kinematics, HI/H2 Partitioning & Resolved KS Lab
// ============================================================================

export type H2ModelId = 'br06' | 'k13' | 'gk11';

export interface CircularityBin {
  eps_min: number;
  eps_max: number;
  eps_center: number;
  pdf: number;
  mass_frac: number;
  count: number;
}

export interface RotationCurveBin {
  r_min_kpc: number;
  r_max_kpc: number;
  r_mid_kpc: number;
  v_circ_kms: number;
  star_v_rot_kms: number | null;
  star_sigma_kms: number | null;
  star_v_over_sigma: number | null;
  star_count: number;
  gas_v_rot_kms: number | null;
  gas_sigma_kms: number | null;
  gas_v_over_sigma: number | null;
  gas_count: number;
}

export interface CatalogKinematicsComparison {
  subhalo_id: number;
  catalog_name: string;
  circ_above_07_frac: number | null;
  circ_above_07_minus_below_neg07: number | null;
  circ_twice_below_0_frac: number | null;
  j_star_kpc_kms: number | null;
  b_over_a: number | null;
  c_over_a: number | null;
  triaxiality: number | null;
}

export interface GalaxyKinematicsResponse {
  snapshot_name: string;
  redshift: number;
  stars_synthesized: boolean;
  num_stars_total: number;
  num_stars_aperture: number;
  stellar_mass_msun: number;
  stellar_mass_aperture_msun: number;
  r_half_star_kpc: number;
  aperture_kpc: number;
  dm_m200c_used_msun: number;
  center_kpc: [number, number, number];
  bulk_vel_kms: [number, number, number];
  l_hat: [number, number, number];
  x_hat: [number, number, number];
  y_hat: [number, number, number];
  circ_above_07_frac: number;
  circ_above_07_minus_below_neg07: number;
  circ_twice_below_0_frac: number;
  kappa_rot: number;
  j_star_kpc_kms: number;
  b_over_a: number;
  c_over_a: number;
  triaxiality: number;
  v_max_kms: number;
  circularity_hist: CircularityBin[];
  rotation_curve: RotationCurveBin[];
  elapsed_ms: number;
  source: string;
  is_demo_fallback: boolean;
  detected_subhalo_id: number | null;
  catalog_comparison?: CatalogKinematicsComparison | null;
  csv: string;
}

export interface HiH2RadialBin {
  r_min_kpc: number;
  r_max_kpc: number;
  r_mid_kpc: number;
  sigma_hi_msun_pc2: number;
  sigma_h2_msun_pc2: number;
  sigma_neutral_msun_pc2: number;
  sigma_gas_msun_pc2: number;
  sigma_sfr_msun_yr_kpc2: number;
  f_h2: number;
}

export interface KennicuttSchmidtPixel {
  x_kpc: number;
  y_kpc: number;
  r_kpc: number;
  sigma_gas: number;
  sigma_hi: number;
  sigma_h2: number;
  sigma_sfr: number;
  tau_dep_gyr: number | null;
}

export interface KsReferenceLine {
  label: string;
  tau_dep_gyr: number | null;
  slope: number;
  intercept: number;
  basis: string;
}

export interface CatalogHiH2Comparison {
  subhalo_id: number;
  catalog_name: string;
  m_hi_msun: number | null;
  m_h2_br06_msun: number | null;
  m_h2_k13_msun: number | null;
  m_h2_gk11_msun: number | null;
  m_neutral_h_msun: number | null;
  f_h2: number | null;
  r_hi_kpc: number | null;
  r_h2_kpc: number | null;
}

export interface HiH2AnalysisResponse {
  snapshot_name: string;
  redshift: number;
  model: H2ModelId;
  model_name: string;
  pixel_kpc: number;
  max_radius_kpc: number;
  has_explicit_sfr: boolean;
  m_hi_msun: number;
  m_h2_msun: number;
  m_neutral_h_msun: number;
  mass_conservation_rel_err: number;
  f_h2: number;
  r_half_hi_kpc: number;
  r_half_h2_kpc: number;
  r_mol_transition_kpc: number | null;
  total_sfr_msun_yr: number;
  tau_dep_h2_gyr: number | null;
  radial_profile: HiH2RadialBin[];
  ks_pixels: KennicuttSchmidtPixel[];
  ks_reference_lines: KsReferenceLine[];
  elapsed_ms: number;
  source: string;
  is_demo_fallback: boolean;
  detected_subhalo_id: number | null;
  catalog_comparison?: CatalogHiH2Comparison | null;
  csv: string;
}

export async function fetchGalaxyKinematics(
  req: {
    aperture_kpc?: number;
    m200c_msun?: number;
    radial_bins?: number;
    subhalo_id?: number;
    fallback_preset?: string;
  } = {},
  opts?: { signal?: AbortSignal },
): Promise<GalaxyKinematicsResponse> {
  const res = await fetch(`${API_BASE}/api/analysis/galaxy-kinematics`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal: opts?.signal,
    body: JSON.stringify(req),
  });
  if (!res.ok) {
    throw new Error(await readApiError(res));
  }
  return readJsonPayload<GalaxyKinematicsResponse>(res);
}

export async function fetchHiH2Analysis(
  req: {
    model?: H2ModelId;
    pixel_kpc?: number;
    max_radius_kpc?: number;
    subhalo_id?: number;
    fallback_preset?: string;
  } = {},
  opts?: { signal?: AbortSignal },
): Promise<HiH2AnalysisResponse> {
  const res = await fetch(`${API_BASE}/api/analysis/hih2`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal: opts?.signal,
    body: JSON.stringify(req),
  });
  if (!res.ok) {
    throw new Error(await readApiError(res));
  }
  return readJsonPayload<HiH2AnalysisResponse>(res);
}

// ============================================================================
// Wave 30A: 3D Thermodynamic, Precipitation (t_cool/t_ff) & Cool-Core Profiles
// ============================================================================

export type RadialProfileSector = 'all_sky' | 'major_disk' | 'minor_outflow';

export interface RadialShellBin {
  r_inner_kpc: number;
  r_mid_kpc: number;
  r_outer_kpc: number;
  r_over_r200: number;
  r_over_r500: number;
  cell_count: number;
  ne_cm3: number;
  ne_median_cm3: number;
  ne_p16: number;
  ne_p84: number;
  nh_cm3: number;
  t_mw_k: number;
  t_mw_kev: number;
  t_sl_kev: number | null;
  z_mw_zsun: number;
  entropy_kev_cm2: number;
  entropy_p16: number;
  entropy_p84: number;
  pth_erg_cm3: number;
  m_enc_gas_msun: number;
  m_enc_total_msun: number;
  m_hse_msun: number | null;
  b_hse: number | null;
  tcool_gyr: number;
  tff_gyr: number;
  tcool_over_tff: number;
  mdot_in_cold: number;
  mdot_out_cold: number;
  mdot_in_warm: number;
  mdot_out_warm: number;
  mdot_in_hot: number;
  mdot_out_hot: number;
  mdot_net_msun_yr: number;
}

export interface CoolCoreScorecard {
  tcool0_gyr: number;
  k0_kev_cm2: number;
  ne0_cm3: number;
  c_sb: number;
  alpha_sb: number;
  min_tcool_tff: number;
  b_hse_median: number | null;
  classification: string;
  classification_code: 'SCC' | 'WCC' | 'NCC' | string;
  com_offset_r200: number;
  relaxedness_label: 'Relaxed' | 'Disturbed' | string;
}

export interface RadialProfilesRequest {
  n_bins?: number;
  r_min_kpc?: number;
  r_max_kpc?: number;
  sector?: RadialProfileSector;
  r200c_kpc?: number;
  r500c_kpc?: number;
  m200c_msun?: number;
  mstar_msun?: number;
  demo_scale?: 'cgm' | 'icm' | 'ism' | 'igm';
  engine_mode?: EngineMode;
  halo_meta?: {
    name?: string;
    scale?: ScaleId;
    m200c?: number;
    r200c?: number;
    mstar?: number;
    redshift?: number;
  };
}

export interface RadialProfilesResponse {
  bins: RadialShellBin[];
  sector: RadialProfileSector;
  scorecard: CoolCoreScorecard;
  csv: string;
  latex: string;
  source_kind: string;
  snapshot_name: string;
  num_cells: number;
  elapsed_ms: number;
  r200c_kpc: number;
  r500c_kpc: number;
  m200c_msun: number;
  redshift: number;
}

/**
 * Compute 3D thermodynamic, precipitation (t_cool/t_ff), entropy, hydrostatic mass,
 * and multi-phase mass-flux radial profiles via Rust cgs-server
 * (`POST /api/analysis/radial-profiles`), with an analytical Virial NFW+Beta fallback if offline.
 */
export async function fetchRadialProfiles(
  req: RadialProfilesRequest,
  signal?: AbortSignal,
): Promise<RadialProfilesResponse> {
  try {
    const res = await fetch(`${API_BASE}/api/analysis/radial-profiles`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(req),
      signal,
    });
    if (res.ok) {
      const json = (await res.json()) as RadialProfilesResponse | null;
      if (json && typeof json === 'object' && Array.isArray(json.bins) && json.scorecard) {
        return json;
      }
    }
  } catch (err) {
    if (signal?.aborted) throw err;
  }
  return buildOfflineVirialRadialProfile(req);
}

function positiveFiniteOr(value: number | undefined | null, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback;
}

function buildOfflineVirialRadialProfile(req: RadialProfilesRequest): RadialProfilesResponse {
  const rawNBins =
    typeof req.n_bins === 'number' && Number.isFinite(req.n_bins) ? Math.round(req.n_bins) : 24;
  const nBins = Math.max(8, Math.min(64, rawNBins));
  const sector: RadialProfileSector = req.sector ?? 'all_sky';
  const scale = req.halo_meta?.scale ?? 'CGM';
  const metaM200 = req.halo_meta?.m200c;
  const isCluster =
    scale === 'ICM' || (typeof metaM200 === 'number' && Number.isFinite(metaM200) && metaM200 >= 5e13);
  const defaultR200 = isCluster ? 1500 : 220;
  const defaultM200 = isCluster ? 4.2e14 : 1.2e12;
  const r200 = positiveFiniteOr(req.r200c_kpc, positiveFiniteOr(req.halo_meta?.r200c, defaultR200));
  const r500 = positiveFiniteOr(req.r500c_kpc, 0.65 * r200);
  const m200 = positiveFiniteOr(req.m200c_msun, positiveFiniteOr(req.halo_meta?.m200c, defaultM200));
  const redshift =
    typeof req.halo_meta?.redshift === 'number' && Number.isFinite(req.halo_meta.redshift)
      ? req.halo_meta.redshift
      : 0;
  const defaultRMin = Math.max(0.5, 0.01 * r200);
  const rMin = Math.max(1e-3, positiveFiniteOr(req.r_min_kpc, defaultRMin));
  const rMax = Math.max(rMin * 1.1, positiveFiniteOr(req.r_max_kpc, 1.5 * r200));
  const lnMin = Math.log(rMin);
  const lnMax = Math.log(rMax);
  const dln = (lnMax - lnMin) / nBins;
  const kBKev = 8.617333262e-8;
  const kBErg = 1.380649e-16;
  const gCgs = 6.6743e-8;
  const msunG = 1.98847e33;
  const kpcCm = 3.08567758e21;
  const gyrS = 3.15576e16;
  const tVir = isCluster ? 4.8e7 : 1.6e6;
  const ne0 = isCluster ? 0.032 : 0.008;
  const [neSec, tSec, outBoost, inBoost] =
    sector === 'major_disk'
      ? [1.3, 0.75, 0.35, 1.8]
      : sector === 'minor_outflow'
        ? [0.85, 1.25, 2.3, 0.4]
        : [1.0, 1.0, 1.0, 1.0];

  const bins: RadialShellBin[] = [];
  for (let i = 0; i < nBins; i++) {
    const rIn = Math.exp(lnMin + i * dln);
    const rOut = Math.exp(lnMin + (i + 1) * dln);
    const rMid = Math.sqrt(rIn * rOut);
    const x200 = rMid / r200;
    const ne =
      ne0 * neSec * Math.pow(1 + Math.pow(rMid / (0.035 * r200), 2), -0.95) +
      0.04 * ne0 * neSec * Math.pow(1 + Math.pow(rMid / (0.22 * r200), 2), -0.85);
    const nh = ne / 1.16;
    const dip = (0.4 + Math.pow(rMid / (0.08 * r200), 1.4)) / (1 + Math.pow(rMid / (0.08 * r200), 1.4));
    const tMwK = Math.max(1e4, tVir * 1.15 * dip * Math.pow(1 + Math.pow(x200 / 0.6, 2), -0.28) * tSec);
    const tMwKev = tMwK * kBKev;
    const tSlKev = tMwKev > 0.5 ? tMwKev * 0.92 : null;
    const entropy = kBKev * tMwK * Math.pow(ne, -2 / 3);
    const pth = 1.92 * ne * kBErg * tMwK;
    const mEncTot = m200 * Math.min(1.35, Math.pow(x200, 1.15));
    const rCm = rMid * kpcCm;
    const tffGyr = Math.sqrt((2 * rCm * rCm * rCm) / (gCgs * mEncTot * msunG)) / gyrS;
    const lam = 1e-23 * (2.5 * Math.exp(-Math.pow((Math.log10(tMwK) - 4.25) / 0.28, 2)) + 3.0 * Math.exp(-Math.pow((Math.log10(tMwK) - 5.3) / 0.55, 2))) + 1.4e-27 * Math.sqrt(tMwK);
    const tcoolGyr = (1.5 * 1.92 * ne * kBErg * tMwK) / (ne * nh * Math.max(lam, 1e-27)) / gyrS;
    const mdotScale = Math.pow(m200 / 1e12, 0.85);
    const env = Math.exp(-Math.pow((Math.log(Math.max(0.01, x200)) + 1.2) / 1.1, 2));
    const mInCold = -2.2 * mdotScale * env * inBoost;
    const mOutCold = 0.6 * mdotScale * env * outBoost;
    const mInWarm = -1.4 * mdotScale * env * inBoost;
    const mOutWarm = 1.8 * mdotScale * env * outBoost;
    const mInHot = -1.0 * mdotScale * (0.4 + 0.6 * x200) * inBoost;
    const mOutHot = 3.0 * mdotScale * env * outBoost;

    bins.push({
      r_inner_kpc: rIn,
      r_mid_kpc: rMid,
      r_outer_kpc: rOut,
      r_over_r200: x200,
      r_over_r500: rMid / r500,
      cell_count: 1024,
      ne_cm3: ne,
      ne_median_cm3: ne * 0.94,
      ne_p16: ne * 0.62,
      ne_p84: ne * 1.48,
      nh_cm3: nh,
      t_mw_k: tMwK,
      t_mw_kev: tMwKev,
      t_sl_kev: tSlKev,
      z_mw_zsun: 0.45,
      entropy_kev_cm2: entropy,
      entropy_p16: entropy * 0.68,
      entropy_p84: entropy * 1.45,
      pth_erg_cm3: pth,
      m_enc_gas_msun: 0.12 * mEncTot,
      m_enc_total_msun: mEncTot,
      m_hse_msun: 0.92 * mEncTot,
      b_hse: 0.08,
      tcool_gyr: tcoolGyr,
      tff_gyr: tffGyr,
      tcool_over_tff: tffGyr > 0 ? tcoolGyr / tffGyr : 0,
      mdot_in_cold: mInCold,
      mdot_out_cold: mOutCold,
      mdot_in_warm: mInWarm,
      mdot_out_warm: mOutWarm,
      mdot_in_hot: mInHot,
      mdot_out_hot: mOutHot,
      mdot_net_msun_yr: mInCold + mOutCold + mInWarm + mOutWarm + mInHot + mOutHot,
    });
  }

  const first = bins[0];
  const minRatio = bins.reduce(
    (m, b) => (b.r_over_r200 >= 0.01 && b.r_over_r200 <= 0.5 ? Math.min(m, b.tcool_over_tff) : m),
    Infinity,
  );
  const code = first.tcool_gyr < 1 || first.entropy_kev_cm2 < 30 ? 'SCC' : first.tcool_gyr <= 7.7 ? 'WCC' : 'NCC';
  const classification =
    code === 'SCC'
      ? 'Strong Cool Core (SCC)'
      : code === 'WCC'
        ? 'Weak Cool Core (WCC)'
        : 'Non-Cool Core (NCC)';

  const csvRows = [
    'r_mid_kpc,r_over_r200,ne_cm3,t_mw_k,entropy_kev_cm2,tcool_gyr,tff_gyr,tcool_over_tff,mdot_net_msun_yr',
    ...bins.map(
      (b) =>
        `${b.r_mid_kpc.toFixed(4)},${b.r_over_r200.toFixed(5)},${b.ne_cm3.toExponential(4)},${b.t_mw_k.toExponential(4)},${b.entropy_kev_cm2.toExponential(4)},${b.tcool_gyr.toExponential(4)},${b.tff_gyr.toExponential(4)},${b.tcool_over_tff.toFixed(4)},${b.mdot_net_msun_yr.toFixed(4)}`,
    ),
  ];

  return {
    bins,
    sector,
    scorecard: {
      tcool0_gyr: first.tcool_gyr,
      k0_kev_cm2: first.entropy_kev_cm2,
      ne0_cm3: first.ne_cm3,
      c_sb: isCluster ? 0.16 : 0.24,
      alpha_sb: 0.85,
      min_tcool_tff: Number.isFinite(minRatio) ? minRatio : first.tcool_over_tff,
      b_hse_median: 0.08,
      classification,
      classification_code: code,
      com_offset_r200: 0.025,
      relaxedness_label: 'Relaxed',
    },
    csv: `${csvRows.join('\n')}\n`,
    latex: `% HaloSight Virial Reference Table\n\\begin{deluxetable}{rrrr}\n\\startdata\n${bins
      .slice(0, 12)
      .map(
        (b) =>
          `${b.r_mid_kpc.toFixed(2)} & ${b.ne_cm3.toExponential(2)} & ${b.entropy_kev_cm2.toFixed(1)} & ${b.tcool_over_tff.toFixed(2)} \\\\`,
      )
      .join('\n')}\n\\enddata\n\\end{deluxetable}\n`,
    source_kind: 'Virial NFW+Beta Reference',
    snapshot_name: req.halo_meta?.name ?? `Virial ${scale} Reference`,
    num_cells: 0,
    elapsed_ms: 1.2,
    r200c_kpc: r200,
    r500c_kpc: r500,
    m200c_msun: m200,
    redshift,
  };
}

// ============================================================================
// Wave 36A: Observational Survey Cross-Match & Real-Data Overlay Engine
// ============================================================================

export type ObsDomain = 'cgm_radial' | 'cgm_covering' | 'icm_profile' | 'sz_scaling';
export type ObsLimitFlag = 'detection' | 'upper_limit' | 'lower_limit';

export interface ObsPoint {
  x: number;
  x_alt?: number | null;
  y: number;
  y_err_lo: number;
  y_err_hi: number;
  limit_flag: ObsLimitFlag;
  ion?: string | null;
  sub_sample?: string | null;
  label?: string | null;
}

export interface ObsEnvelopeBand {
  sub_sample: string;
  quantity: string;
  x_unit: string;
  y_unit: string;
  band_x: number[];
  band_lo: number[];
  band_med: number[];
  band_hi: number[];
}

export interface ObsSurvey {
  id: string;
  name: string;
  short_label: string;
  citation: string;
  bibcode: string;
  doi?: string | null;
  bibtex: string;
  redshift_range: string;
  domain: ObsDomain;
  x_label: string;
  y_label: string;
  x_unit: string;
  x_alt_unit?: string | null;
  y_unit: string;
  ions: string[];
  sub_samples: string[];
  is_custom: boolean;
  points: ObsPoint[];
  bands: ObsEnvelopeBand[];
}

export interface ObsUploadRequest {
  name: string;
  csv_text: string;
  domain?: ObsDomain;
  x_label?: string;
  y_label?: string;
  x_unit?: string;
  y_unit?: string;
  ion?: string;
  citation?: string;
  redshift_range?: string;
}

export interface ObsCrossmatchRequest {
  survey_id: string;
  ion?: string | null;
  sub_sample?: string | null;
  use_x_alt?: boolean;
  use_log_y?: boolean;
  sim_x: number[];
  sim_y: number[];
}

export interface ObsCrossmatchResult {
  survey_id: string;
  survey_name: string;
  survey_citation: string;
  bibcode: string;
  bibtex: string;
  ion?: string | null;
  sub_sample?: string | null;
  ks_d: number;
  ks_p: number;
  chi2_red: number;
  chi2_total: number;
  dof: number;
  median_offset: number;
  mad_scatter: number;
  n_sim: number;
  n_det: number;
  n_limits: number;
  limit_satisfaction_frac: number;
  latex_row: string;
}

let obsSurveysCache: ObsSurvey[] | null = null;
let obsSurveysInFlight: Promise<ObsSurvey[]> | null = null;
const obsSurveySubscribers = new Set<(surveys: ObsSurvey[]) => void>();

function notifyObsSurveySubscribers(surveys: ObsSurvey[]): void {
  obsSurveysCache = surveys;
  for (const fn of obsSurveySubscribers) {
    try {
      fn(surveys);
    } catch {
      // ignore subscriber errors
    }
  }
}

export function getCachedObsSurveys(): ObsSurvey[] {
  return obsSurveysCache ? [...obsSurveysCache] : [];
}

export function subscribeObsSurveys(fn: (surveys: ObsSurvey[]) => void): () => void {
  obsSurveySubscribers.add(fn);
  if (obsSurveysCache) {
    fn([...obsSurveysCache]);
  }
  return () => {
    obsSurveySubscribers.delete(fn);
  };
}

export async function fetchObsSurveys(force = false): Promise<ObsSurvey[]> {
  if (!force && obsSurveysCache) {
    return [...obsSurveysCache];
  }
  if (!force && obsSurveysInFlight) {
    return obsSurveysInFlight;
  }
  const req = (async () => {
    try {
      const res = await fetch(`${API_BASE}/api/obs/surveys`);
      if (!res.ok) {
        throw new Error(await readApiError(res));
      }
      const json = await readJsonPayload<{ surveys?: ObsSurvey[] }>(res);
      const list = json && typeof json === 'object' && Array.isArray(json.surveys) ? json.surveys : [];
      notifyObsSurveySubscribers(list);
      return [...list];
    } finally {
      obsSurveysInFlight = null;
    }
  })();
  obsSurveysInFlight = req;
  return req;
}

export async function uploadObsSurvey(req: ObsUploadRequest): Promise<ObsSurvey> {
  const res = await fetch(`${API_BASE}/api/obs/upload`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(req),
  });
  if (!res.ok) {
    throw new Error(await readApiError(res));
  }
  const json = await readJsonPayload<{ survey?: ObsSurvey }>(res);
  if (!json || typeof json !== 'object' || !json.survey || typeof json.survey !== 'object') {
    throw new Error('Malformed survey upload response');
  }
  const uploaded = json.survey;
  const prev = obsSurveysCache ? [...obsSurveysCache] : [];
  const idx = prev.findIndex((s) => s.id === uploaded.id);
  if (idx >= 0) prev[idx] = uploaded;
  else prev.push(uploaded);
  notifyObsSurveySubscribers(prev);
  return uploaded;
}

export async function runObsCrossmatch(
  req: ObsCrossmatchRequest,
  signal?: AbortSignal,
): Promise<ObsCrossmatchResult> {
  const res = await fetch(`${API_BASE}/api/obs/crossmatch`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(req),
    signal,
  });
  if (!res.ok) {
    throw new Error(await readApiError(res));
  }
  return readJsonPayload<ObsCrossmatchResult>(res);
}

/** Instrument preset from `GET /api/science/synthetic-ifu/instruments` (values cite the preset `reference`). */
export interface SyntheticIfuInstrument {
  id: string;
  display_name: string;
  resolving_power: number;
  spaxel_arcsec: number;
  psf_fwhm_arcsec: number;
  fov_arcsec: number;
  default_line_name: string;
  reference: string;
}

/** Request body shared by `/api/ifu/load` (`synthetic`) and `/api/science/synthetic-ifu/fits`. */
export interface SyntheticIfuCubeRequest {
  instrument: string;
  nx: number;
  ny: number;
  exposure_time_s: number;
}

/** Simulation PPV emission cube, shared by `/api/ifu/load` (`ppv`) and `/api/science/ppv/fits`. */
export interface PpvCubeRequest {
  line: string;
  instrument?: string;
  n_pix?: number;
  n_chan?: number;
  dv_kms?: number;
}

/** Build the PPV cube of the active snapshot server-side and return it as FITS with WCS. */
export async function fetchPpvFits(req: PpvCubeRequest, signal?: AbortSignal): Promise<Blob> {
  const res = await fetch(`${API_BASE}/api/science/ppv/fits`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(req),
    signal,
  });
  if (!res.ok) throw new Error(await readApiError(res));
  return res.blob();
}

export async function fetchSyntheticIfuInstruments(signal?: AbortSignal): Promise<SyntheticIfuInstrument[]> {
  const res = await fetch(`${API_BASE}/api/science/synthetic-ifu/instruments`, { signal });
  if (!res.ok) throw new Error(await readApiError(res));
  const json = await readJsonPayload<{ instruments?: SyntheticIfuInstrument[] }>(res);
  if (!json || typeof json !== 'object' || !Array.isArray(json.instruments)) {
    throw new Error('Malformed synthetic IFU instruments response');
  }
  return json.instruments;
}

/** Synthesize the cube server-side and return it as a FITS file with WCS. */
export async function fetchSyntheticIfuFits(req: SyntheticIfuCubeRequest, signal?: AbortSignal): Promise<Blob> {
  const res = await fetch(`${API_BASE}/api/science/synthetic-ifu/fits`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(req),
    signal,
  });
  if (!res.ok) throw new Error(await readApiError(res));
  return res.blob();
}
