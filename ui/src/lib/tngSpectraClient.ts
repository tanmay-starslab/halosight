import '../styles/tng-salsa-banner.css';
import {
  API_BASE,
  cleanTngApiKey,
  getTngSessionApiKey,
  type HostedSightlineEntry,
} from '../api/client';
import type { PinnedComparisonRef } from '../state/comparison';
import type { IonSpectrum, ScaleId, SpectralBand } from '../types';

export type TngLoadMode = 'cutout_only' | 'spectra_only' | 'cutout_and_spectra';
export type TngLoadModeInput = TngLoadMode | 'both' | 'spectra-only' | 'cutout-only';
export type TngSightlinePickMode = 'index' | 'random' | 'nearest';

/**
 * Normalize a SALSA / TNG load mode string, accepting both canonical snake_case
 * (`cutout_only`, `spectra_only`, `cutout_and_spectra`) and user-facing aliases
 * (`cutout-only`, `spectra-only`, `both`).
 */
export function normalizeTngLoadMode(raw: string | null | undefined): TngLoadMode {
  const key = (raw ?? '').trim().toLowerCase();
  if (key === 'spectra_only' || key === 'spectra-only' || key === 'spectra') {
    return 'spectra_only';
  }
  if (key === 'cutout_and_spectra' || key === 'cutout-and-spectra' || key === 'both') {
    return 'cutout_and_spectra';
  }
  return 'cutout_only';
}

export interface SalsaSimulationSpec {
  name: string;
  active: boolean;
  box_size_ckpc_h: number;
  little_h: number;
  spectra_file_count: number;
  integral_file_count: number;
  sightline_configs: string[];
  integral_fields: string[];
  max_redshift: number;
}

export interface SalsaEpochSpec {
  redshift: number;
  z_tag: string;
  tng_snapshot: number;
}

export interface SalsaInstrumentSpec {
  key: string;
  label: string;
  wave_min_a: number;
  wave_max_a: number;
  delta_lambda_a: number | null;
  grid_kind: string;
  r_min: number | null;
  r_max: number | null;
  lsf_kind: string;
}

export interface SalsaIonSpec {
  key: string;
  label: string;
  primary_line: string;
  primary_lambda_a: number;
  cgs_ion: string | null;
  band: string;
}

export interface SalsaSightlineConfigSpec {
  key: string;
  label: string;
  rays_type: string;
  n_rays_per_dim: number;
  proj_axis: number;
  total_rays: number;
  is_uniform_grid: boolean;
  is_halo_targeted: boolean;
}

export interface SalsaIntegralFieldSpec {
  key: string;
  label: string;
  units: string;
  description: string;
}

export interface TngSpectraCatalog {
  simulations: SalsaSimulationSpec[];
  redshifts: SalsaEpochSpec[];
  instruments: SalsaInstrumentSpec[];
  ions: SalsaIonSpec[];
  sightline_configs: SalsaSightlineConfigSpec[];
  integral_fields: SalsaIntegralFieldSpec[];
  supported_modes: string[];
  has_server_key: boolean;
  api_base: string;
}

export interface TngSpectraFilesQuery {
  sim: string;
  snap?: number;
  redshift?: number;
  z_tag?: string;
  config?: string;
  instrument?: string;
  ion?: string;
  include_integrals?: boolean;
  source?: 'auto' | 'remote' | 'cache';
}

export interface TngSpectraFileEntry {
  filename: string;
  sim: string;
  z_tag: string;
  redshift: number;
  snapshot: number | null;
  config: string;
  instrument: string;
  ion: string;
  ext: string;
  is_integral: boolean;
  url: string | null;
  size_bytes: number | null;
  cached_locally: boolean;
  local_path: string | null;
}

export interface TngSpectraFilesResponse {
  sim: string;
  source: string;
  total_files: number;
  files: TngSpectraFileEntry[];
}

export interface TngSpectraFetchRequest {
  sim: string;
  snap?: number;
  redshift?: number;
  z_tag?: string;
  config?: string;
  instrument?: string;
  ion: string;
  index?: number | 'random' | 'nearest' | null;
  subhalo_pos_ckpc_h?: [number, number, number];
  box_size_ckpc_h?: number;
  little_h?: number;
  max_b_kpc?: number;
  cutout_half_extent_kpc?: number;
  local_path?: string;
  bypass_cache?: boolean;
}

export interface CutoutRayGeometry {
  b_kpc: number;
  azimuth_deg: number;
  p0_kpc: [number, number, number];
  p1_kpc: [number, number, number];
  full_ray_length_kpc: number;
  ray_spec?: Record<string, unknown>;
}

export interface TemetConvertedLine {
  line_name: string;
  ion_key: string;
  cgs_ion: string | null;
  lambda0_a: number;
  velocity_kms: number[];
  tau: number[];
  flux_true: number[];
  flux_lsf: number[];
  ew_rest_a: number;
  log10_n_cm2: number;
  has_native_n: boolean;
  dv90_kms: number;
  has_native_v90: boolean;
  v_centroid_kms: number;
  ion_spectrum?: Record<string, unknown> | null;
}

export interface TngSpectrumUnits {
  wave: string;
  velocity: string;
  flux: string;
  tau: string;
  ew: string;
  column_density: string;
  dv90: string;
  ray_pos: string;
  b_kpc: string;
}

export interface TngSpectrumPayload {
  source: string;
  cache_hit: boolean;
  cache_path: string | null;
  sim: string;
  snapshot: number | null;
  redshift: number;
  z_tag: string;
  config: string;
  instrument: string;
  ion: string;
  ray_index: number | null;
  count: number | null;
  wave_obs_a: number[];
  flux: number[];
  lines: TemetConvertedLine[];
  ray_pos_ckpc_h: [number, number, number] | null;
  ray_dir: [number, number, number] | null;
  ray_total_dl_ckpc_h: number | null;
  cutout_geometry: CutoutRayGeometry | null;
  units: TngSpectrumUnits;
}

export interface TngSpectraSightlinesRequest {
  sim: string;
  snap?: number;
  redshift?: number;
  z_tag?: string;
  config?: string;
  instrument?: string;
  ion?: string;
  subhalo_pos_ckpc_h: [number, number, number];
  box_size_ckpc_h?: number;
  little_h?: number;
  max_b_kpc?: number;
  limit?: number;
  cutout_half_extent_kpc?: number;
  local_path?: string;
}

export interface SightlineLineMetrics {
  ew_obs_a: number | null;
  ew_rest_a: number | null;
  n_cm2: number | null;
  log10_n_cm2: number | null;
  v90_kms: number | null;
}

export interface TngSightlineEntry {
  ray_index: number;
  b_kpc: number;
  azimuth_deg: number;
  ray_pos_ckpc_h: [number, number, number];
  ray_dir?: [number, number, number] | null;
  ray_total_dl_ckpc_h?: number | null;
  cutout_geometry: CutoutRayGeometry;
  cached: boolean;
  lines: Record<string, SightlineLineMetrics>;
}

export interface TngSpectraSightlinesResponse {
  sim: string;
  snapshot: number | null;
  redshift: number;
  z_tag: string;
  config: string;
  matching_mode: string;
  box_size_ckpc_h: number;
  little_h: number;
  subhalo_pos_ckpc_h: [number, number, number];
  max_b_kpc: number;
  total_matched: number;
  sightlines: TngSightlineEntry[];
}

export interface TngSpectraLoadLocalRequest {
  path: string;
  action?: 'inspect' | 'extract' | 'match_subhalo';
  index?: number;
  subhalo_pos_ckpc_h?: [number, number, number];
  box_size_ckpc_h?: number;
  little_h?: number;
  max_b_kpc?: number;
  limit?: number;
  cutout_half_extent_kpc?: number;
}

export interface TngSpectraInspectLocalResponse {
  path?: string;
  file_kind?: string;
  simName?: string;
  redshift?: number;
  snapshot?: number;
  instrument?: string;
  count?: number;
  lineNames?: string[];
  has_native_n?: boolean;
  has_native_v90?: boolean;
  datasets?: string[];
  [key: string]: unknown;
}

export interface CachedTngSpectrumEntry {
  sim: string;
  snap: number | null;
  config: string;
  instrument: string;
  ion: string;
  ray_index: number;
  size_bytes: number;
  modified_unix_s: number;
  path: string;
}

export interface CachedTngHdf5Entry {
  filename: string;
  parsed: Record<string, unknown> | null;
  size_bytes: number;
  modified_unix_s: number;
  path: string;
}

export interface TngSpectraCacheResponse {
  cache_dir: string;
  total_files: number;
  total_bytes: number;
  spectra_entries: CachedTngSpectrumEntry[];
  hdf5_files: CachedTngHdf5Entry[];
}

export type TngArchiveDownloadStatus = 'pending' | 'downloading' | 'completed' | 'failed';

export interface TngArchiveDownloadJob {
  job_id: string;
  filename: string;
  sim: string;
  snapshot: number | null;
  redshift: number;
  z_tag: string;
  config: string;
  instrument: string | null;
  ion: string | null;
  integral_field: string | null;
  status: TngArchiveDownloadStatus;
  bytes_downloaded: number;
  total_bytes: number | null;
  max_bytes: number;
  cache_hit: boolean;
  local_path: string | null;
  error: string | null;
  created_unix_s: number;
  updated_unix_s: number;
}

export interface TngSpectraDownloadArchiveRequest {
  sim: string;
  snap?: number;
  redshift?: number;
  z_tag?: string;
  config?: string;
  instrument?: string;
  ion?: string;
  integral_field?: string;
  max_bytes?: number;
  overwrite?: boolean;
}

export type TngSightlineExportFormat = 'csv' | 'json';

export interface TngSpectraExportSightlinesRequest {
  format?: TngSightlineExportFormat;
  line_name?: string;
  sightlines?: TngSightlineEntry[];
  sim?: string;
  snap?: number;
  redshift?: number;
  z_tag?: string;
  config?: string;
  instrument?: string;
  ion?: string;
  subhalo_pos_ckpc_h?: [number, number, number];
  box_size_ckpc_h?: number;
  little_h?: number;
  max_b_kpc?: number;
  limit?: number;
  cutout_half_extent_kpc?: number;
  local_path?: string;
}

export interface SightlineLineSummaryStats {
  line_name: string;
  n_sightlines_with_line: number;
  ew_rest_a_median: number | null;
  ew_rest_a_mean: number | null;
  log10_n_cm2_median: number | null;
  log10_n_cm2_mean: number | null;
  v90_kms_median: number | null;
  v90_kms_mean: number | null;
}

export interface TngSightlinesExportSummary {
  total_sightlines: number;
  min_b_kpc: number | null;
  median_b_kpc: number | null;
  max_b_kpc: number | null;
  per_line: SightlineLineSummaryStats[];
}

export interface TngSightlinesExportJson {
  sim: string;
  snapshot: number | null;
  redshift: number;
  z_tag: string;
  config: string;
  matching_mode: string;
  summary: TngSightlinesExportSummary;
  sightlines: TngSightlineEntry[];
}

export interface TngSightlinesExportResult {
  format: TngSightlineExportFormat;
  filename: string;
  contentType: string;
  text: string;
  json: TngSightlinesExportJson | null;
}

export interface TngLoadedSalsaEvent {
  mode: 'spectra_only' | 'cutout_and_spectra';
  payload: TngSpectrumPayload;
  sightlines: TngSightlineEntry[];
}

export interface TngSpectraClientOptions {
  apiBase?: string;
  fetchImpl?: typeof fetch;
  /** Optional retry count for transient HTTP 429/502/503/504 responses (default 0). */
  maxRetries?: number;
  /** Base backoff delay in ms for client-side retries (default 250). */
  retryDelayMs?: number;
}

// ============================================================================
// Static Fallback Registry (mirrors crates/cgs-core/src/io/temet_spectra.rs)
// ============================================================================

export const FALLBACK_SALSA_SIMULATIONS: SalsaSimulationSpec[] = [
  {
    name: 'TNG50-1',
    active: true,
    box_size_ckpc_h: 35000,
    little_h: 0.6774,
    spectra_file_count: 283,
    integral_file_count: 26,
    sightline_configs: ['n1000d2-fullbox', 'n2000d2-rndfullbox'],
    integral_fields: ['dm', 'frm'],
    max_redshift: 7.0,
  },
  {
    name: 'Eagle100-1',
    active: true,
    box_size_ckpc_h: 67770,
    little_h: 0.6777,
    spectra_file_count: 124,
    integral_file_count: 14,
    sightline_configs: ['n1000d2-fullbox'],
    integral_fields: ['dm'],
    max_redshift: 6.0,
  },
  {
    name: 'Simba100-1',
    active: true,
    box_size_ckpc_h: 100000,
    little_h: 0.68,
    spectra_file_count: 105,
    integral_file_count: 14,
    sightline_configs: ['n1000d2-fullbox'],
    integral_fields: ['dm'],
    max_redshift: 6.0,
  },
  {
    name: 'TNG-Cluster',
    active: true,
    box_size_ckpc_h: 680000,
    little_h: 0.6774,
    spectra_file_count: 49,
    integral_file_count: 0,
    sightline_configs: ['n50d2-rndzoomhalos'],
    integral_fields: [],
    max_redshift: 0.5,
  },
];

export const FALLBACK_SALSA_REDSHIFTS: SalsaEpochSpec[] = [
  { redshift: 0.0, z_tag: '0.0', tng_snapshot: 99 },
  { redshift: 0.1, z_tag: '0.1', tng_snapshot: 91 },
  { redshift: 0.2, z_tag: '0.2', tng_snapshot: 84 },
  { redshift: 0.3, z_tag: '0.3', tng_snapshot: 78 },
  { redshift: 0.4, z_tag: '0.4', tng_snapshot: 72 },
  { redshift: 0.5, z_tag: '0.5', tng_snapshot: 67 },
  { redshift: 0.7, z_tag: '0.7', tng_snapshot: 59 },
  { redshift: 1.0, z_tag: '1.0', tng_snapshot: 50 },
  { redshift: 1.5, z_tag: '1.5', tng_snapshot: 40 },
  { redshift: 2.0, z_tag: '2.0', tng_snapshot: 33 },
  { redshift: 3.0, z_tag: '3.0', tng_snapshot: 25 },
  { redshift: 4.0, z_tag: '4.0', tng_snapshot: 21 },
  { redshift: 5.0, z_tag: '5.0', tng_snapshot: 17 },
  { redshift: 6.0, z_tag: '6.0', tng_snapshot: 13 },
  { redshift: 7.0, z_tag: '7.0', tng_snapshot: 11 },
];

export const FALLBACK_SALSA_INSTRUMENTS: SalsaInstrumentSpec[] = [
  { key: 'idealized', label: 'Idealized (No LSF)', wave_min_a: 800, wave_max_a: 30000, delta_lambda_a: 0.01, grid_kind: 'linear', r_min: null, r_max: null, lsf_kind: 'none' },
  { key: 'DESI', label: 'DESI', wave_min_a: 3600, wave_max_a: 9824, delta_lambda_a: 0.8, grid_kind: 'linear', r_min: 1970, r_max: 5261, lsf_kind: 'gaussian_tabulated' },
  { key: 'KECK-HIRES-B14', label: 'Keck/HIRES (B14)', wave_min_a: 3000, wave_max_a: 9250, delta_lambda_a: null, grid_kind: 'ln_linear', r_min: 67000, r_max: 67000, lsf_kind: 'gaussian_constant' },
  { key: 'COS-G130M', label: 'HST/COS G130M', wave_min_a: 892, wave_max_a: 1480, delta_lambda_a: 0.00997, grid_kind: 'linear', r_min: 12000, r_max: 16000, lsf_kind: 'cos_tabulated' },
  { key: 'COS-G160M', label: 'HST/COS G160M', wave_min_a: 1374, wave_max_a: 1811, delta_lambda_a: 0.01223, grid_kind: 'linear', r_min: 13000, r_max: 20000, lsf_kind: 'cos_tabulated' },
  { key: 'COS-G185M', label: 'HST/COS G185M', wave_min_a: 1664, wave_max_a: 2133, delta_lambda_a: 0.035, grid_kind: 'linear', r_min: 16000, r_max: 20000, lsf_kind: 'cos_tabulated' },
  { key: 'SDSS-BOSS', label: 'SDSS/BOSS', wave_min_a: 3543, wave_max_a: 10400, delta_lambda_a: null, grid_kind: 'log10_linear', r_min: 1507, r_max: 2547, lsf_kind: 'gaussian_tabulated' },
  { key: '4MOST-HRS', label: '4MOST HRS', wave_min_a: 3926, wave_max_a: 6790, delta_lambda_a: 0.08, grid_kind: 'linear', r_min: 17894, r_max: 20988, lsf_kind: 'gaussian_tabulated' },
  { key: 'XSHOOTER-NIR-04', label: 'VLT/X-Shooter NIR 0.4"', wave_min_a: 9827, wave_max_a: 24807, delta_lambda_a: 0.2, grid_kind: 'linear', r_min: 11600, r_max: 11600, lsf_kind: 'gaussian_constant' },
];

export const FALLBACK_SALSA_IONS: SalsaIonSpec[] = [
  { key: 'AlII', label: 'Al II', primary_line: 'AlII_1670', primary_lambda_a: 1670.787, cgs_ion: null, band: 'UV' },
  { key: 'CI', label: 'C I', primary_line: 'CI_1656', primary_lambda_a: 1656.9283, cgs_ion: null, band: 'UV' },
  { key: 'CII', label: 'C II', primary_line: 'CII_1334', primary_lambda_a: 1334.532, cgs_ion: 'CII', band: 'UV' },
  { key: 'CIII', label: 'C III', primary_line: 'CIII_977', primary_lambda_a: 977.0201, cgs_ion: 'CIII', band: 'UV' },
  { key: 'CIV', label: 'C IV', primary_line: 'CIV_1548', primary_lambda_a: 1548.195, cgs_ion: 'CIV', band: 'UV' },
  { key: 'CaII', label: 'Ca II', primary_line: 'CaII_3934', primary_lambda_a: 3934.777, cgs_ion: null, band: 'Optical' },
  { key: 'FeI', label: 'Fe I', primary_line: 'FeI_2484', primary_lambda_a: 2484.0209, cgs_ion: null, band: 'UV' },
  { key: 'FeII', label: 'Fe II', primary_line: 'FeII_2600', primary_lambda_a: 2600.1729, cgs_ion: 'FeII', band: 'UV' },
  { key: 'HI', label: 'H I', primary_line: 'HI_1215', primary_lambda_a: 1215.6701, cgs_ion: 'HI', band: 'UV' },
  { key: 'MgII', label: 'Mg II', primary_line: 'MgII_2796', primary_lambda_a: 2796.3543, cgs_ion: 'MgII', band: 'UV' },
  { key: 'NII', label: 'N II', primary_line: 'NII_1083', primary_lambda_a: 1083.9937, cgs_ion: null, band: 'UV' },
  { key: 'NIII', label: 'N III', primary_line: 'NIII_989', primary_lambda_a: 989.799, cgs_ion: null, band: 'UV' },
  { key: 'NV', label: 'N V', primary_line: 'NV_1238', primary_lambda_a: 1238.821, cgs_ion: 'NV', band: 'UV' },
  { key: 'NaI', label: 'Na I', primary_line: 'NaI_5891', primary_lambda_a: 5891.5826, cgs_ion: null, band: 'Optical' },
  { key: 'NeVIII', label: 'Ne VIII', primary_line: 'NeVIII_770', primary_lambda_a: 770.409, cgs_ion: 'NeVIII', band: 'EUV' },
  { key: 'OI', label: 'O I', primary_line: 'OI_1302', primary_lambda_a: 1302.1685, cgs_ion: 'OI', band: 'UV' },
  { key: 'OVI', label: 'O VI', primary_line: 'OVI_1031', primary_lambda_a: 1031.9261, cgs_ion: 'OVI', band: 'UV' },
  { key: 'OVII', label: 'O VII', primary_line: 'OVII_21', primary_lambda_a: 21.6019, cgs_ion: 'OVII', band: 'X-ray' },
  { key: 'OVIII', label: 'O VIII', primary_line: 'OVIII_18b', primary_lambda_a: 18.9671, cgs_ion: 'OVIII', band: 'X-ray' },
  { key: 'SiII', label: 'Si II', primary_line: 'SiII_1260', primary_lambda_a: 1260.4221, cgs_ion: 'SiII', band: 'UV' },
  { key: 'SiIII', label: 'Si III', primary_line: 'SiIII_1206', primary_lambda_a: 1206.5, cgs_ion: 'SiIII', band: 'UV' },
  { key: 'SiIV', label: 'Si IV', primary_line: 'SiIV_1393', primary_lambda_a: 1393.755, cgs_ion: 'SiIV', band: 'UV' },
];

export const FALLBACK_SALSA_CONFIGS: SalsaSightlineConfigSpec[] = [
  {
    key: 'n1000d2-fullbox',
    label: 'Full-Box Uniform Grid (1000x1000)',
    rays_type: 'fullbox',
    n_rays_per_dim: 1000,
    proj_axis: 2,
    total_rays: 1000000,
    is_uniform_grid: true,
    is_halo_targeted: false,
  },
  {
    key: 'n2000d2-rndfullbox',
    label: 'Full-Box Random (2000x2000)',
    rays_type: 'rndfullbox',
    n_rays_per_dim: 2000,
    proj_axis: 2,
    total_rays: 4000000,
    is_uniform_grid: false,
    is_halo_targeted: false,
  },
  {
    key: 'n50d2-rndzoomhalos',
    label: 'Zoom Halos Random (50x50 / halo)',
    rays_type: 'rndzoomhalos',
    n_rays_per_dim: 50,
    proj_axis: 2,
    total_rays: 880000,
    is_uniform_grid: false,
    is_halo_targeted: true,
  },
];

export const FALLBACK_SALSA_CATALOG: TngSpectraCatalog = {
  simulations: FALLBACK_SALSA_SIMULATIONS,
  redshifts: FALLBACK_SALSA_REDSHIFTS,
  instruments: FALLBACK_SALSA_INSTRUMENTS,
  ions: FALLBACK_SALSA_IONS,
  sightline_configs: FALLBACK_SALSA_CONFIGS,
  integral_fields: [
    { key: 'dm', label: 'Dispersion Measure (DM)', units: 'pc cm⁻³', description: 'Line-of-sight electron column integral' },
    { key: 'frm', label: 'Faraday Rotation Measure (RM)', units: 'rad m⁻²', description: 'Line-of-sight magnetized plasma rotation measure' },
  ],
  supported_modes: ['cutout_only', 'spectra_only', 'cutout_and_spectra'],
  has_server_key: false,
  api_base: 'https://www.tng-project.org/api',
};

// ============================================================================
// HTTP Helpers
// ============================================================================

function resolveHeaders(apiKey?: string, includeJson = false): Record<string, string> {
  const headers: Record<string, string> = {};
  if (includeJson) {
    headers['Content-Type'] = 'application/json';
  }
  const key = cleanTngApiKey(apiKey ?? getTngSessionApiKey() ?? '');
  if (key.length > 0) {
    headers['x-tng-api-key'] = key;
  }
  return headers;
}

export class TngSpectraNotFoundError extends Error {
  readonly requestedFilename: string | null;
  readonly availableFiles: TngSpectraFileEntry[];

  constructor(
    message: string,
    requestedFilename: string | null = null,
    availableFiles: TngSpectraFileEntry[] = [],
  ) {
    super(message);
    this.name = 'TngSpectraNotFoundError';
    this.requestedFilename = requestedFilename;
    this.availableFiles = availableFiles;
  }
}

export interface TngHttpErrorInfo {
  status: number;
  category: string;
  retryable: boolean;
  message: string;
  hint: string;
}

/**
 * Classify HTTP 403/404/503/504 (and 401/429/502) responses from TNG/SALSA
 * endpoints into actionable user error messages and retryability metadata.
 */
export function classifyTngHttpError(
  status: number,
  serverDetail?: string,
  diagnosticHint?: string,
): TngHttpErrorInfo {
  const detail = serverDetail?.trim() ?? '';
  const customHint = diagnosticHint?.trim() ?? '';

  if (status === 401) {
    const hint =
      customHint ||
      'Verify your TNG API key at tng-project.org/users/profile/ or paste a valid key.';
    return {
      status,
      category: 'auth_unauthorized',
      retryable: false,
      message: detail
        ? detail.includes(hint)
          ? detail
          : `${detail} ${hint}`
        : `IllustrisTNG authentication failed (HTTP 401). ${hint}`,
      hint,
    };
  }
  if (status === 403) {
    const hint =
      customHint ||
      'Verify your TNG API key at tng-project.org/users/profile/, or click Clear saved key and re-enter it.';
    return {
      status,
      category: 'auth_forbidden',
      retryable: false,
      message: detail
        ? detail.includes(hint)
          ? detail
          : `${detail} ${hint}`
        : `IllustrisTNG access forbidden (HTTP 403). ${hint}`,
      hint,
    };
  }
  if (status === 404) {
    const hint =
      customHint ||
      'Verify the Simulation (TNG50-1, Eagle100-1, Simba100-1, TNG-Cluster), Redshift, Config, Instrument, and Ion.';
    return {
      status,
      category: 'not_found',
      retryable: false,
      message: detail || `Requested TNG/SALSA resource was not found (HTTP 404). ${hint}`,
      hint,
    };
  }
  if (status === 429) {
    const hint = customHint || 'Rate limit reached; retry shortly or use local SSD cache.';
    return {
      status,
      category: 'rate_limited',
      retryable: true,
      message: detail ? `${detail} ${hint}` : `IllustrisTNG rate limit reached (HTTP 429). ${hint}`,
      hint,
    };
  }
  if (status === 503) {
    const hint =
      customHint ||
      'IllustrisTNG/SALSA upstream service is temporarily unavailable; retry shortly or load a locally cached HDF5 file.';
    return {
      status,
      category: 'service_unavailable',
      retryable: true,
      message: detail
        ? detail.includes(hint)
          ? detail
          : `${detail} ${hint}`
        : `IllustrisTNG/SALSA service unavailable (HTTP 503). ${hint}`,
      hint,
    };
  }
  if (status === 504) {
    const hint =
      customHint ||
      'Upstream TNG/SALSA gateway timed out; retry shortly, choose a smaller cutout preset, or load from local SSD cache.';
    return {
      status,
      category: 'gateway_timeout',
      retryable: true,
      message: detail
        ? detail.includes(hint)
          ? detail
          : `${detail} ${hint}`
        : `IllustrisTNG/SALSA gateway timed out (HTTP 504). ${hint}`,
      hint,
    };
  }
  if (status === 500) {
    const hint = customHint || 'Transient upstream server error; retry shortly.';
    return {
      status,
      category: 'internal_server_error',
      retryable: true,
      message: detail
        ? detail.includes(hint)
          ? detail
          : `${detail} ${hint}`
        : `IllustrisTNG upstream internal server error (HTTP 500). ${hint}`,
      hint,
    };
  }
  if (status === 502) {
    const hint = customHint || 'Transient upstream gateway error; retry shortly.';
    return {
      status,
      category: 'bad_gateway',
      retryable: true,
      message: detail ? `${detail} ${hint}` : `IllustrisTNG upstream bad gateway (HTTP 502). ${hint}`,
      hint,
    };
  }
  const hint = customHint || 'Check request parameters and retry.';
  return {
    status,
    category: 'upstream_error',
    retryable: false,
    message: detail || `IllustrisTNG/SALSA request failed (HTTP ${status}).`,
    hint,
  };
}

function parseRetryAfterMs(headers: Headers): number {
  const raw = headers.get('Retry-After')?.trim();
  if (!raw) return 0;
  const secs = Number(raw);
  if (!Number.isFinite(secs) || secs < 0) return 0;
  return Math.min(10_000, Math.round(secs * 1000));
}

/**
 * Execute a fetch with bounded exponential backoff on transient HTTP 429/500/502/503/504 responses.
 */
export async function fetchWithRetryBackoff(
  url: string,
  init: RequestInit,
  opts?: TngSpectraClientOptions,
): Promise<Response> {
  const doFetch = opts?.fetchImpl ?? fetch;
  const maxRetries = Math.max(0, Math.min(4, Math.floor(opts?.maxRetries ?? 0)));
  const baseDelayMs = Math.max(0, opts?.retryDelayMs ?? 250);

  let lastRes: Response | null = null;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const res = await doFetch(url, init);
    lastRes = res;
    const isTransient =
      res.status === 429 ||
      res.status === 500 ||
      res.status === 502 ||
      res.status === 503 ||
      res.status === 504;
    if (!isTransient || attempt === maxRetries) {
      return res;
    }
    const retryAfterMs =
      res.status === 429 || res.status === 503 ? parseRetryAfterMs(res.headers) : 0;
    const delayMs = Math.max(baseDelayMs * Math.pow(2, attempt), retryAfterMs);
    if (delayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
  return lastRes!;
}

async function parseJsonOrThrow<T>(res: Response, fallbackPrefix: string): Promise<T> {
  if (!res.ok) {
    let detail = '';
    let diagnosticHint = '';
    let requestedFilename: string | null = null;
    let availableFiles: TngSpectraFileEntry[] = [];
    try {
      const body = (await res.json()) as {
        error?: string;
        message?: string;
        diagnostic_hint?: string;
        requested_filename?: string;
        available_files?: TngSpectraFileEntry[];
      };
      if (typeof body.error === 'string' && body.error.trim()) {
        detail = body.error.trim();
      } else if (typeof body.message === 'string' && body.message.trim()) {
        detail = body.message.trim();
      }
      if (typeof body.diagnostic_hint === 'string' && body.diagnostic_hint.trim()) {
        diagnosticHint = body.diagnostic_hint.trim();
      }
      if (typeof body.requested_filename === 'string' && body.requested_filename.trim()) {
        requestedFilename = body.requested_filename.trim();
      }
      if (Array.isArray(body.available_files)) {
        availableFiles = body.available_files;
      }
    } catch {
      // keep HTTP status message
    }
    if (res.status === 404 && (requestedFilename || availableFiles.length > 0)) {
      throw new TngSpectraNotFoundError(
        detail || `${fallbackPrefix} (HTTP 404)`,
        requestedFilename,
        availableFiles,
      );
    }
    if (
      res.status === 401 ||
      res.status === 403 ||
      res.status === 404 ||
      res.status === 429 ||
      res.status === 500 ||
      res.status === 502 ||
      res.status === 503 ||
      res.status === 504
    ) {
      const classified = classifyTngHttpError(res.status, detail || undefined, diagnosticHint || undefined);
      throw new Error(classified.message);
    }
    throw new Error(detail || `${fallbackPrefix} (HTTP ${res.status})`);
  }
  return (await res.json()) as T;
}

// ============================================================================
// API Route Wrappers (/api/tng/spectra/*)
// ============================================================================

export async function fetchTngSpectraCatalog(
  opts?: TngSpectraClientOptions,
): Promise<TngSpectraCatalog> {
  const base = opts?.apiBase ?? API_BASE;
  const res = await fetchWithRetryBackoff(
    `${base}/api/tng/spectra/catalog`,
    {
      method: 'GET',
      headers: { Accept: 'application/json' },
    },
    opts,
  );
  return parseJsonOrThrow<TngSpectraCatalog>(res, 'Failed to fetch TNG SALSA catalog');
}

export async function fetchTngSpectraFiles(
  query: TngSpectraFilesQuery,
  apiKey?: string,
  opts?: TngSpectraClientOptions,
): Promise<TngSpectraFilesResponse> {
  const base = opts?.apiBase ?? API_BASE;
  const params = new URLSearchParams();
  params.set('sim', query.sim);
  if (query.snap !== undefined) params.set('snap', String(query.snap));
  if (query.redshift !== undefined) params.set('redshift', String(query.redshift));
  if (query.z_tag) params.set('z_tag', query.z_tag);
  if (query.config) params.set('config', query.config);
  if (query.instrument) params.set('instrument', query.instrument);
  if (query.ion) params.set('ion', query.ion);
  if (query.include_integrals) params.set('include_integrals', 'true');
  if (query.source) params.set('source', query.source);

  const res = await fetchWithRetryBackoff(
    `${base}/api/tng/spectra/files?${params.toString()}`,
    {
      method: 'GET',
      headers: resolveHeaders(apiKey, false),
    },
    opts,
  );
  return parseJsonOrThrow<TngSpectraFilesResponse>(res, 'Failed to list TNG SALSA files');
}

export async function fetchTngSpectrum(
  req: TngSpectraFetchRequest,
  apiKey?: string,
  opts?: TngSpectraClientOptions,
): Promise<TngSpectrumPayload> {
  const base = opts?.apiBase ?? API_BASE;
  const res = await fetchWithRetryBackoff(
    `${base}/api/tng/spectra/fetch`,
    {
      method: 'POST',
      headers: resolveHeaders(apiKey, true),
      body: JSON.stringify(req),
    },
    opts,
  );
  return parseJsonOrThrow<TngSpectrumPayload>(res, 'Failed to fetch TNG SALSA spectrum');
}

export async function fetchTngSightlines(
  req: TngSpectraSightlinesRequest,
  apiKey?: string,
  opts?: TngSpectraClientOptions,
): Promise<TngSpectraSightlinesResponse> {
  const base = opts?.apiBase ?? API_BASE;
  const res = await fetchWithRetryBackoff(
    `${base}/api/tng/spectra/sightlines`,
    {
      method: 'POST',
      headers: resolveHeaders(apiKey, true),
      body: JSON.stringify(req),
    },
    opts,
  );
  return parseJsonOrThrow<TngSpectraSightlinesResponse>(res, 'Failed to match TNG SALSA sightlines');
}

export async function loadLocalTngSpectra(
  req: TngSpectraLoadLocalRequest,
  opts?: TngSpectraClientOptions,
): Promise<TngSpectrumPayload | TngSpectraInspectLocalResponse | TngSpectraSightlinesResponse> {
  const base = opts?.apiBase ?? API_BASE;
  const doFetch = opts?.fetchImpl ?? fetch;
  const res = await doFetch(`${base}/api/tng/spectra/load-local`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(req),
  });
  return parseJsonOrThrow<
    TngSpectrumPayload | TngSpectraInspectLocalResponse | TngSpectraSightlinesResponse
  >(res, 'Failed to load local SALSA HDF5 file');
}

export async function fetchTngSpectraCache(
  opts?: TngSpectraClientOptions,
): Promise<TngSpectraCacheResponse> {
  const base = opts?.apiBase ?? API_BASE;
  const res = await fetchWithRetryBackoff(
    `${base}/api/tng/spectra/cache`,
    {
      method: 'GET',
      headers: { Accept: 'application/json' },
    },
    opts,
  );
  return parseJsonOrThrow<TngSpectraCacheResponse>(res, 'Failed to read TNG SALSA cache');
}

export async function startTngArchiveDownload(
  req: TngSpectraDownloadArchiveRequest,
  apiKey?: string,
  opts?: TngSpectraClientOptions,
): Promise<TngArchiveDownloadJob> {
  const base = opts?.apiBase ?? API_BASE;
  const doFetch = opts?.fetchImpl ?? fetch;
  const res = await doFetch(`${base}/api/tng/spectra/download-archive`, {
    method: 'POST',
    headers: resolveHeaders(apiKey, true),
    body: JSON.stringify(req),
  });
  return parseJsonOrThrow<TngArchiveDownloadJob>(
    res,
    'Failed to start TNG SALSA HDF5 archive download',
  );
}

export async function pollTngArchiveDownload(
  jobId: string,
  opts?: TngSpectraClientOptions,
): Promise<TngArchiveDownloadJob> {
  const trimmed = jobId.trim();
  if (!trimmed) {
    throw new Error('Archive download job ID is required');
  }
  const base = opts?.apiBase ?? API_BASE;
  const doFetch = opts?.fetchImpl ?? fetch;
  const res = await doFetch(
    `${base}/api/tng/spectra/download-archive/${encodeURIComponent(trimmed)}`,
    {
      method: 'GET',
      headers: { Accept: 'application/json' },
    },
  );
  return parseJsonOrThrow<TngArchiveDownloadJob>(
    res,
    'Failed to poll TNG SALSA HDF5 archive download',
  );
}

export function parseContentDispositionFilename(
  headerValue: string | null | undefined,
  fallback: string,
): string {
  if (!headerValue) return fallback;

  let raw: string | undefined;
  const quoted = headerValue.match(/filename="([^"]*)"/i);
  if (quoted) {
    raw = quoted[1];
  } else {
    const bare = headerValue.match(/filename=([^;\s]+)/i);
    if (bare) {
      raw = bare[1].replace(/^["']|["']$/g, '');
    }
  }
  if (!raw) return fallback;

  const trimmed = raw.trim();
  if (!trimmed) return fallback;

  // Strip directory prefixes (POSIX and Windows separators).
  const basename = trimmed.split(/[/\\]/).pop() ?? '';
  // Remove ASCII control characters, unsafe filesystem characters, `..` runs, leading/trailing dots.
  let sanitized = basename
    .replace(/[\x00-\x1f\x7f]/g, '')
    .replace(/[^A-Za-z0-9._-]/g, '')
    .replace(/\.{2,}/g, '.')
    .replace(/^\.+/, '')
    .replace(/\.+$/, '');

  if (sanitized.length > 200) {
    const dotIdx = sanitized.lastIndexOf('.');
    if (dotIdx > 0 && sanitized.length - dotIdx <= 16 && sanitized.length - dotIdx < 200) {
      const ext = sanitized.slice(dotIdx);
      sanitized = `${sanitized.slice(0, 200 - ext.length).replace(/\.+$/, '')}${ext}`;
    } else {
      sanitized = sanitized.slice(0, 200).replace(/\.+$/, '');
    }
  }

  if (
    !sanitized ||
    sanitized === '.' ||
    sanitized === '..' ||
    !/[A-Za-z0-9]/.test(sanitized) ||
    /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(sanitized)
  ) {
    return fallback;
  }
  return sanitized;
}

export async function exportTngSightlines(
  req: TngSpectraExportSightlinesRequest,
  apiKey?: string,
  opts?: TngSpectraClientOptions,
): Promise<TngSightlinesExportResult> {
  const format: TngSightlineExportFormat = req.format === 'json' ? 'json' : 'csv';
  const base = opts?.apiBase ?? API_BASE;
  const doFetch = opts?.fetchImpl ?? fetch;
  const res = await doFetch(`${base}/api/tng/spectra/export-sightlines`, {
    method: 'POST',
    headers: resolveHeaders(apiKey, true),
    body: JSON.stringify({ ...req, format }),
  });

  if (!res.ok) {
    let detail = `Failed to export TNG SALSA sightlines (HTTP ${res.status})`;
    try {
      const body = (await res.json()) as { error?: string; message?: string };
      if (typeof body.error === 'string' && body.error.trim()) {
        detail = body.error.trim();
      } else if (typeof body.message === 'string' && body.message.trim()) {
        detail = body.message.trim();
      }
    } catch {
      // keep HTTP status message
    }
    throw new Error(detail);
  }

  const text = await res.text();
  const simTag = (req.sim ?? 'TNG50-1').replace(/[^A-Za-z0-9_-]/g, '_');
  const fallbackName = `tng_salsa_sightlines_${simTag}.${format}`;
  const filename = parseContentDispositionFilename(
    res.headers.get('content-disposition'),
    fallbackName,
  );
  const contentType =
    res.headers.get('content-type') ??
    (format === 'json' ? 'application/json; charset=utf-8' : 'text/csv; charset=utf-8');

  let parsedJson: TngSightlinesExportJson | null = null;
  if (format === 'json') {
    try {
      parsedJson = JSON.parse(text) as TngSightlinesExportJson;
    } catch {
      throw new Error('Server returned invalid JSON for sightline export');
    }
  }

  return {
    format,
    filename,
    contentType,
    text,
    json: parsedJson,
  };
}

// ============================================================================
// Pure Data Converters & UI Helpers
// ============================================================================

function formatSpacedIon(ionKey: string): string {
  const match = FALLBACK_SALSA_IONS.find((i) => i.key === ionKey);
  if (match) return match.label;
  return ionKey.replace(/^([A-Z][a-z]?)([IVX]+)$/, '$1 $2');
}

export function resolveSpectralBand(lambda0A: number, ionKey?: string): SpectralBand {
  if (ionKey) {
    const spec = FALLBACK_SALSA_IONS.find((i) => i.key === ionKey);
    if (spec?.band === 'X-ray') return 'X-ray';
    if (spec?.band === 'EUV') return 'EUV';
  }
  if (Number.isFinite(lambda0A)) {
    if (lambda0A < 100) return 'X-ray';
    if (lambda0A < 912) return 'EUV';
  }
  return 'UV';
}

export function formatSalsaLineLabel(line: TemetConvertedLine): string {
  const ionLabel = formatSpacedIon(line.ion_key);
  const waveRounded =
    line.lambda0_a < 100 ? line.lambda0_a.toFixed(1) : String(Math.round(line.lambda0_a));
  return `${ionLabel} ${waveRounded}`;
}

/**
 * Convert a server `TngSpectrumPayload` into CGS `IonSpectrum[]` ready for `SpectraPane`
 * standalone rendering or `PinnedComparisonRef` overlay.
 */
export function salsaPayloadToIonSpectra(payload: TngSpectrumPayload): IonSpectrum[] {
  if (!payload || !Array.isArray(payload.lines) || payload.lines.length === 0) {
    return [];
  }

  const out: IonSpectrum[] = [];
  const usedIds = new Set<string>();

  for (const line of payload.lines) {
    if (!Array.isArray(line.velocity_kms) || line.velocity_kms.length < 2) continue;

    const baseId = line.cgs_ion && !usedIds.has(line.cgs_ion) ? line.cgs_ion : line.line_name;
    usedIds.add(baseId);

    const velocity = Float32Array.from(line.velocity_kms);
    const intrinsic =
      Array.isArray(line.flux_true) && line.flux_true.length === velocity.length
        ? Float32Array.from(line.flux_true)
        : Float32Array.from(line.flux_lsf);
    const lsf =
      Array.isArray(line.flux_lsf) && line.flux_lsf.length === velocity.length
        ? Float32Array.from(line.flux_lsf)
        : new Float32Array(intrinsic);

    const logNTotal = Number.isFinite(line.log10_n_cm2) ? line.log10_n_cm2 : 0;
    const ewMilliA = Number.isFinite(line.ew_rest_a) ? Math.max(0, line.ew_rest_a * 1000) : 0;
    const vCenter = Number.isFinite(line.v_centroid_kms) ? line.v_centroid_kms : 0;
    const bDoppler = Number.isFinite(line.dv90_kms) && line.dv90_kms > 0 ? Math.max(5, line.dv90_kms / 2.355) : 20;

    out.push({
      ionId: baseId,
      label: formatSalsaLineLabel(line),
      band: resolveSpectralBand(line.lambda0_a, line.ion_key),
      wavelengthA: Number.isFinite(line.lambda0_a) ? line.lambda0_a : 0,
      velocity,
      intrinsic,
      noisy: lsf,
      voigtFit: new Float32Array(lsf),
      logNTotal,
      ewMilliA,
      components: logNTotal > 0 ? [{ vCenter, logN: logNTotal, bDoppler }] : [],
    });
  }

  return out;
}

/**
 * Convert matched SALSA sightlines into `HostedSightlineEntry[]` for `Viewport3D.setSalsaSightlines`
 * and `SpectraPane` local survey navigation.
 */
export function salsaSightlinesToHostedEntries(
  sightlines: TngSightlineEntry[],
  context?: { sim?: string; config?: string; instrument?: string; ion?: string },
): HostedSightlineEntry[] {
  if (!Array.isArray(sightlines) || sightlines.length === 0) return [];
  return sightlines.map((entry, idx) => {
    const logNMap: Record<string, number> = {};
    const wKmsMap: Record<string, number> = {};
    for (const [lineName, metrics] of Object.entries(entry.lines ?? {})) {
      if (typeof metrics.log10_n_cm2 === 'number' && Number.isFinite(metrics.log10_n_cm2)) {
        logNMap[lineName] = metrics.log10_n_cm2;
      }
      if (typeof metrics.v90_kms === 'number' && Number.isFinite(metrics.v90_kms)) {
        wKmsMap[lineName] = metrics.v90_kms;
      }
    }
    return {
      id: `salsa_r${entry.ray_index}`,
      orientation: context?.config ?? 'n1000d2-fullbox',
      b_kpc: entry.b_kpc,
      azimuth_deg: entry.azimuth_deg,
      inclination_deg: 0,
      source: 'tng-salsa',
      p0: entry.cutout_geometry.p0_kpc,
      p1: entry.cutout_geometry.p1_kpc,
      logN: Object.keys(logNMap).length > 0 ? logNMap : undefined,
      W_kms: Object.keys(wKmsMap).length > 0 ? wKmsMap : undefined,
      rank: idx + 1,
    };
  });
}

/**
 * Build a dot-free provenance string for a loaded SALSA spectrum.
 */
export function buildSalsaProvenanceLabel(payload: TngSpectrumPayload): string {
  const rayPart =
    typeof payload.ray_index === 'number' && Number.isFinite(payload.ray_index)
      ? `Ray #${payload.ray_index}`
      : 'SALSA Ray';
  const cachePart = payload.cache_hit ? 'Cached' : payload.source === 'local_hdf5' ? 'Local HDF5' : 'TNG API';
  return `IllustrisTNG SALSA, ${payload.sim} z=${payload.z_tag}, ${payload.instrument}, ${rayPart} (${cachePart})`;
}

/**
 * Build a `PinnedComparisonRef` from a SALSA spectrum payload so `SpectraPane` can render
 * `Overlay | Diff | Blink` and compute live `Delta log N` vs CGS Voigt synthesis.
 */
export function salsaPayloadToPinnedRef(
  payload: TngSpectrumPayload,
  sightlines: TngSightlineEntry[] = [],
): PinnedComparisonRef {
  const spectra = salsaPayloadToIonSpectra(payload);
  const isCluster = payload.sim.startsWith('TNG-Cluster') || payload.sim.startsWith('TNG300');
  const scale: ScaleId = isCluster ? 'ICM' : 'CGM';
  const rayPart =
    typeof payload.ray_index === 'number' && Number.isFinite(payload.ray_index)
      ? `SALSA Ray #${payload.ray_index}`
      : 'SALSA Ray';

  return {
    id: `tng-salsa:${payload.sim}:${payload.z_tag}:${payload.config}:${payload.instrument}:${payload.ion}:${payload.ray_index ?? 'x'}`,
    label: `TNG SALSA ${payload.sim} z=${payload.z_tag} (${payload.instrument})`,
    suite: `${payload.sim} SALSA`,
    scale,
    bKpc: payload.cutout_geometry?.b_kpc ?? 0,
    rayLabel: rayPart,
    catalog: salsaSightlinesToHostedEntries(sightlines, {
      sim: payload.sim,
      config: payload.config,
      instrument: payload.instrument,
      ion: payload.ion,
    }),
    spectrum: spectra.length > 0 ? spectra : null,
    pinnedAt: Date.now(),
    unit: 'kpc',
  };
}

/**
 * Return sightline configurations compatible with the chosen simulation.
 */
export function filterConfigsForSimulation(
  simName: string,
  configs: SalsaSightlineConfigSpec[],
  sims: SalsaSimulationSpec[],
): SalsaSightlineConfigSpec[] {
  const sim = sims.find((s) => s.name === simName);
  if (!sim || !Array.isArray(sim.sightline_configs) || sim.sightline_configs.length === 0) {
    return configs;
  }
  const allowed = new Set(sim.sightline_configs);
  const filtered = configs.filter((c) => allowed.has(c.key));
  return filtered.length > 0 ? filtered : configs;
}

/**
 * Return LOS integral fields (`dm`, `frm`) supported by the chosen simulation.
 * Returns an empty array when the simulation hosts no SALSA LOS integrals (e.g. `TNG-Cluster`
 * or non-SALSA cutout simulations like `TNG100-1`).
 */
export function filterIntegralFieldsForSimulation(
  simName: string,
  allFields: SalsaIntegralFieldSpec[],
  sims: SalsaSimulationSpec[] = FALLBACK_SALSA_SIMULATIONS,
): SalsaIntegralFieldSpec[] {
  const sim = sims.find((s) => s.name === simName);
  if (!sim || !Array.isArray(sim.integral_fields) || sim.integral_fields.length === 0) {
    return [];
  }
  const allowed = new Set(sim.integral_fields);
  return allFields.filter((f) => allowed.has(f.key));
}

/**
 * Resolve which simulations are selectable in `TngApiTab` for the active load mode.
 * - `spectra_only`: all published SALSA simulations (including spectra-only partner sims
 *   `Eagle100-1` and `Simba100-1`).
 * - `cutout_only` and `cutout_and_spectra`: only backend-supported TNG cutout simulations
 *   (excluding spectra-only partner sims so cutout / subhalo / merger-tree requests never 400).
 */
export function resolveSimulationSelectionForLoadMode<T extends { name: string }>(
  loadMode: TngLoadMode,
  cutoutSims: T[],
  salsaSims: SalsaSimulationSpec[],
  previousSim: string,
): {
  mode: 'spectra_only' | 'cutout';
  allowedNames: string[];
  selectedSim: string;
} {
  if (loadMode === 'spectra_only') {
    const allowedNames = salsaSims.map((s) => s.name);
    const selectedSim = allowedNames.includes(previousSim)
      ? previousSim
      : (allowedNames[0] ?? 'TNG50-1');
    return { mode: 'spectra_only', allowedNames, selectedSim };
  }

  const allowedNames = cutoutSims.map((s) => s.name);
  const fallback = allowedNames.includes('TNG50-1')
    ? 'TNG50-1'
    : (allowedNames[0] ?? 'TNG50-1');
  const selectedSim = allowedNames.includes(previousSim) ? previousSim : fallback;
  return { mode: 'cutout', allowedNames, selectedSim };
}

/**
 * Case-insensitive multi-token filter for hosted SALSA files (spectra + DM/FRM integrals).
 * Matches against filename, simulation, z_tag (with or without `z=`), config, instrument,
 * ion/integral field, and `integral`/`los` keywords for integral archives.
 */
export function filterSalsaHostedFiles(
  files: TngSpectraFileEntry[],
  query: string,
): TngSpectraFileEntry[] {
  const trimmed = query.trim().toLowerCase();
  if (!trimmed) return files;
  const tokens = trimmed.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return files;
  return files.filter((file) => {
    const haystack = [
      file.filename,
      file.sim,
      file.z_tag,
      `z=${file.z_tag}`,
      file.config,
      file.instrument,
      file.ion,
      file.is_integral ? 'integral los' : 'spectrum spectra',
      file.cached_locally ? 'ssd cached' : '',
    ]
      .join(' ')
      .toLowerCase();
    return tokens.every((tok) => haystack.includes(tok));
  });
}

/**
 * Given a sightline config key (e.g. `n50d2-rndzoomhalos`) and the current simulation,
 * return the current simulation if it supports that config, otherwise the first active
 * SALSA simulation that supports it (e.g. `TNG-Cluster` for `n50d2-rndzoomhalos`).
 */
export function preferredSimulationForConfig(
  configKey: string,
  currentSim: string,
  sims: SalsaSimulationSpec[] = FALLBACK_SALSA_SIMULATIONS,
): string {
  const cur = sims.find((s) => s.name === currentSim);
  if (cur && cur.sightline_configs.includes(configKey)) {
    return currentSim;
  }
  const supporting = sims.find((s) => s.sightline_configs.includes(configKey));
  return supporting ? supporting.name : currentSim;
}

/**
 * Map a TNG snapshot number (e.g. `99`, `59`, `13`) to its canonical SALSA `z_tag` (`"0.0"`, `"0.7"`, `"6.0"`).
 */
export function zTagForSalsaSnapshot(
  snap: number,
  epochs: SalsaEpochSpec[] = FALLBACK_SALSA_REDSHIFTS,
): string | undefined {
  const found = epochs.find((e) => e.tng_snapshot === snap);
  return found?.z_tag;
}

export interface SalsaPickValidationResult {
  ok: boolean;
  index?: number | 'random' | 'nearest';
  subhaloPos?: [number, number, number];
  error?: string;
}

/**
 * Validate and resolve the sightline picker selection before calling `/api/tng/spectra/fetch`.
 * Prevents sending `index: 'nearest'` without `subhalo_pos_ckpc_h` (which the server rejects with HTTP 400).
 */
export function resolveSalsaPickRequest(params: {
  loadMode: TngLoadMode;
  pickMode: TngSightlinePickMode;
  rayIndexInput: string;
  activeCutoutPosCkpcH: [number, number, number] | null;
}): SalsaPickValidationResult {
  if (params.pickMode === 'index') {
    const parsed = Number(params.rayIndexInput.trim());
    if (!Number.isInteger(parsed) || parsed < 0) {
      return { ok: false, error: 'Enter a valid non-negative sightline index.' };
    }
    return { ok: true, index: parsed };
  }
  if (params.pickMode === 'nearest') {
    if (params.loadMode === 'spectra_only') {
      return {
        ok: false,
        error:
          'Nearest to Cutout is unavailable in Spectra Only mode. Switch Sightline Picker to Ray Index or Random.',
      };
    }
    if (!params.activeCutoutPosCkpcH) {
      return {
        ok: false,
        error: 'Load a cutout first or switch Sightline Picker to Ray Index / Random.',
      };
    }
    return {
      ok: true,
      index: 'nearest',
      subhaloPos: params.activeCutoutPosCkpcH,
    };
  }
  return { ok: true, index: 'random' };
}

/**
 * Normalize an ion string (e.g. "O VI 1032", "OVI", "Si II 1260", "S III 1190")
 * into a canonical `"<element> <roman>"` lowercase key so distinct elements/ionization states
 * never collide (`O I` != `O VI`, `N II` != `N V`, `Si II` != `S III`).
 */
function normalizeExactIonToken(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const spaced = trimmed.match(/^([A-Za-z]{1,2})\s+([IVX]+)(?:\b|\s|$)/);
  if (spaced) {
    return `${spaced[1].toLowerCase()} ${spaced[2].toLowerCase()}`;
  }
  const compact = trimmed.match(/^([A-Z][a-z]?)([IVX]+)(?:[_-\s]|$)/);
  if (compact) {
    return `${compact[1].toLowerCase()} ${compact[2].toLowerCase()}`;
  }
  return null;
}

/**
 * Find the exact matching CGS `IonSpectrum` for a SALSA line.
 * Strictly requires exact ion identity (`cgs_ion` / `ion_key` or exact `Element RomanNumeral` token);
 * never matches on element-only prefix (`O I` != `O VI`, `N II` != `N V`, `C I` != `C IV`).
 */
export function findMatchingCgsSpectrum(
  spectra: readonly IonSpectrum[],
  line: TemetConvertedLine,
): IonSpectrum | undefined {
  const targetRaw = (line.cgs_ion ?? line.ion_key).trim();
  const summary = formatSalsaLineSummary(line);
  const labelTokens = summary.ionLabel.trim().split(/\s+/);
  const exactElementRoman =
    labelTokens.length >= 2 ? `${labelTokens[0]} ${labelTokens[1]}`.toLowerCase() : null;
  const targetNorm =
    normalizeExactIonToken(line.cgs_ion) ??
    normalizeExactIonToken(line.ion_key) ??
    normalizeExactIonToken(summary.ionLabel);

  return spectra.find((sp) => {
    const spId = sp.ionId.trim();
    if (targetRaw && spId === targetRaw) return true;

    const spLabelLower = sp.label.trim().toLowerCase();
    if (exactElementRoman) {
      if (
        spLabelLower === exactElementRoman ||
        spLabelLower.startsWith(`${exactElementRoman} `)
      ) {
        return true;
      }
    }

    if (targetNorm) {
      const spIdNorm = normalizeExactIonToken(sp.ionId);
      if (spIdNorm && spIdNorm === targetNorm) return true;
      const spLabelNorm = normalizeExactIonToken(sp.label);
      if (spLabelNorm && spLabelNorm === targetNorm) return true;
    }

    return false;
  });
}

export interface SalsaSpectraOnlyProvenance {
  badgeText: string;
  segments: string[];
  title: string;
}

/**
 * Build structured footer provenance for standalone `Spectra Only` mode.
 * Displays `IllustrisTNG SALSA` and the SALSA ray provenance while omitting
 * any unrelated active Atlas impact parameter `b_kpc`.
 */
export function buildSalsaSpectraOnlyProvenance(
  payload: TngSpectrumPayload,
): SalsaSpectraOnlyProvenance {
  const rayPart =
    typeof payload.ray_index === 'number' && Number.isFinite(payload.ray_index)
      ? `Ray #${payload.ray_index}`
      : 'SALSA Ray';
  const sourcePart = payload.cache_hit
    ? 'SSD Cache'
    : payload.source === 'local_hdf5'
      ? 'Local HDF5'
      : 'TNG Web API';
  return {
    badgeText: 'IllustrisTNG SALSA',
    segments: [
      `${payload.sim} z=${payload.z_tag}`,
      payload.instrument,
      `${rayPart} (${sourcePart})`,
    ],
    title: buildSalsaProvenanceLabel(payload),
  };
}

/**
 * Map a SALSA `z_tag` (e.g. `"0.5"`) to its TNG full-snapshot number (`67`).
 */
export function snapForSalsaRedshift(
  zTag: string,
  epochs: SalsaEpochSpec[] = FALLBACK_SALSA_REDSHIFTS,
): number | null {
  const found = epochs.find((e) => e.z_tag === zTag);
  return found ? found.tng_snapshot : null;
}

/**
 * Format pre-computed SALSA line summary metrics for display without dot separators.
 */
export function formatSalsaLineSummary(line: TemetConvertedLine): {
  ionLabel: string;
  logNText: string;
  ewText: string;
  dv90Text: string;
  nSource: string;
} {
  const ionLabel = formatSalsaLineLabel(line);
  const logNText = Number.isFinite(line.log10_n_cm2) ? line.log10_n_cm2.toFixed(2) : 'N/A';
  const ewText = Number.isFinite(line.ew_rest_a) ? `${(line.ew_rest_a * 1000).toFixed(0)} mA` : 'N/A';
  const dv90Text = Number.isFinite(line.dv90_kms) ? `${line.dv90_kms.toFixed(0)} km/s` : 'N/A';
  const nSource = line.has_native_n ? 'SALSA native N' : 'AOD integral';
  return { ionLabel, logNText, ewText, dv90Text, nSource };
}

function formatArchiveBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${Math.round(bytes)} B`;
}

export interface ArchiveProgressDisplay {
  statusLabel: string;
  bytesText: string;
  percent: number | null;
  summaryText: string;
  isTerminal: boolean;
}

/**
 * Format a `TngArchiveDownloadJob` snapshot into concise, dot-free UI progress text.
 */
export function formatArchiveProgress(job: TngArchiveDownloadJob): ArchiveProgressDisplay {
  const statusMap: Record<TngArchiveDownloadStatus, string> = {
    pending: 'Pending',
    downloading: 'Downloading',
    completed: job.cache_hit ? 'Cached' : 'Completed',
    failed: 'Failed',
  };
  const statusLabel = statusMap[job.status] ?? job.status;
  const downloaded = Math.max(0, Number.isFinite(job.bytes_downloaded) ? job.bytes_downloaded : 0);
  const total =
    typeof job.total_bytes === 'number' && Number.isFinite(job.total_bytes) && job.total_bytes > 0
      ? job.total_bytes
      : null;

  let percent: number | null = null;
  if (job.status === 'completed') {
    percent = 100;
  } else if (total !== null) {
    percent = Math.max(0, Math.min(100, Math.round((downloaded / total) * 100)));
  }

  const bytesText =
    total !== null
      ? `${formatArchiveBytes(downloaded)} / ${formatArchiveBytes(total)}${percent !== null ? ` (${percent}%)` : ''}`
      : `${formatArchiveBytes(downloaded)} downloaded`;

  const summaryText =
    job.status === 'failed'
      ? `${statusLabel}: ${job.error?.trim() || 'Archive download failed'}`
      : `${statusLabel}, ${bytesText}`;

  return {
    statusLabel,
    bytesText,
    percent,
    summaryText,
    isTerminal: job.status === 'completed' || job.status === 'failed',
  };
}

export interface SalsaArchiveSelection {
  sim: string;
  snap: number;
  config: string;
  instrument: string;
  ion: string;
}

export interface SalsaSightlineMatchContext extends SalsaArchiveSelection {
  subhaloPosCkpcH: [number, number, number] | null;
}

export interface ActiveTngCutoutPos {
  sim: string;
  snap: number;
  posCkpcH: [number, number, number];
}

/**
 * Return the active cutout's subhalo position only when it belongs to the target
 * simulation and snapshot; prevents rematching a cutout's coordinates against a
 * different simulation or snapshot.
 */
export function resolveActiveCutoutPosForSelection(
  activeCutout: ActiveTngCutoutPos | null | undefined,
  target: Pick<SalsaArchiveSelection, 'sim' | 'snap'>,
): [number, number, number] | null {
  if (!activeCutout) return null;
  if (activeCutout.sim.trim() !== target.sim.trim()) return null;
  if (activeCutout.snap !== target.snap) return null;
  return [
    activeCutout.posCkpcH[0],
    activeCutout.posCkpcH[1],
    activeCutout.posCkpcH[2],
  ];
}

/**
 * Canonical key for a SALSA spectra archive selection (sim, snap, config, instrument, ion).
 */
export function salsaArchiveSelectionKey(sel: SalsaArchiveSelection): string {
  return [
    sel.sim.trim(),
    String(sel.snap),
    sel.config.trim(),
    sel.instrument.trim(),
    sel.ion.trim(),
  ].join('|');
}

export function matchesSalsaArchiveSelection(
  a: SalsaArchiveSelection | null | undefined,
  b: SalsaArchiveSelection | null | undefined,
): boolean {
  if (!a || !b) return false;
  return salsaArchiveSelectionKey(a) === salsaArchiveSelectionKey(b);
}

/**
 * Only auto-populate the SALSA local-path input when a spectra archive download finishes
 * and the UI selection still matches the job's requested selection.
 */
export function shouldAutoPopulateSalsaLocalPath(
  job: Pick<TngArchiveDownloadJob, 'local_path' | 'integral_field'>,
  requestedSelection: SalsaArchiveSelection | null | undefined,
  currentSelection: SalsaArchiveSelection,
): boolean {
  const path = typeof job.local_path === 'string' ? job.local_path.trim() : '';
  if (!path) return false;
  if (job.integral_field) return false;
  return matchesSalsaArchiveSelection(requestedSelection, currentSelection);
}

/**
 * Return the local HDF5 path to forward for a SALSA request, suppressing any
 * auto-populated path whose bound selection no longer matches the target request.
 */
export function resolveEffectiveSalsaLocalPath(
  inputPath: string,
  boundSelection: SalsaArchiveSelection | null | undefined,
  targetSelection: SalsaArchiveSelection,
): string | undefined {
  const trimmed = inputPath.trim();
  if (!trimmed) return undefined;
  if (boundSelection && !matchesSalsaArchiveSelection(boundSelection, targetSelection)) {
    return undefined;
  }
  return trimmed;
}

/**
 * Return true only when an auto-populated SALSA local path is bound to a previous
 * selection that no longer matches the new selection. Manually entered (unbound)
 * paths return false so they are preserved across dropdown changes.
 */
export function shouldClearSalsaLocalPathOnSelectionChange(
  boundSelection: SalsaArchiveSelection | null | undefined,
  nextSelection: SalsaArchiveSelection,
): boolean {
  if (!boundSelection) return false;
  return !matchesSalsaArchiveSelection(boundSelection, nextSelection);
}

export function matchesSalsaSightlineContext(
  a: SalsaSightlineMatchContext | null | undefined,
  b: SalsaSightlineMatchContext | null | undefined,
): boolean {
  if (!a || !b) return false;
  if (!matchesSalsaArchiveSelection(a, b)) return false;
  if (a.subhaloPosCkpcH === null || b.subhaloPosCkpcH === null) {
    return a.subhaloPosCkpcH === b.subhaloPosCkpcH;
  }
  return (
    a.subhaloPosCkpcH[0] === b.subhaloPosCkpcH[0] &&
    a.subhaloPosCkpcH[1] === b.subhaloPosCkpcH[1] &&
    a.subhaloPosCkpcH[2] === b.subhaloPosCkpcH[2]
  );
}

/**
 * Only reuse cached matched sightlines when they are non-empty and their match context
 * matches the current selection and active cutout position.
 */
export function resolveReusableMatchedSightlines(
  sightlines: TngSightlineEntry[],
  matchedContext: SalsaSightlineMatchContext | null | undefined,
  currentContext: SalsaSightlineMatchContext,
): TngSightlineEntry[] | null {
  if (sightlines.length === 0) return null;
  if (!matchesSalsaSightlineContext(matchedContext, currentContext)) return null;
  return sightlines;
}
