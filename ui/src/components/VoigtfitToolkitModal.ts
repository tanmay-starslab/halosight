import { triggerBlobDownload } from '../lib/exportUtils';
import { labInputRangeError } from '../lib/labInputRange';
import { consumeEscapeEvent } from '../lib/modalOverlayGuard';
import { API_BASE } from '../api/client';
import { workspaceRouter } from '../state/workspaceRouter';
import { observeElementResize, prepareHiDpiCanvas } from '../utils/canvasHiDpi';
import { drawMathText, escapeHtml } from '../utils/mathFormat';
import { uisfx } from '../utils/uisfx';
import { UI_SANS } from '../utils/typography';
import { getToolkitGlassIcon } from '../icons/toolkitGlassIcons';

import { engineModeOf } from '../lib/engineProvenanceLine';
import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { bindRovingTablist, syncRovingTablistState } from '../lib/rovingTablist';
import { LabView } from './LabView';
import { renderSkeletonCardStack, renderSkeletonLines } from '../lib/skeletonMarkup';
import {
  formatEngineProvenance,
  triggerToolkitEnvInstall,
  type EngineProvenanceMode,
} from '../lib/toolkitRealTools';
export type VoigtfitLsfMode = 'gaussian' | 'cos_g130m_lp4' | 'cos_g160m_lp4';

export interface VoigtfitComponentInput {
  v_kms: number;
  log_t_k: number;
  b_turb_kms: number;
  log_n_by_ion: Record<string, number>;
  tie_kinematics: boolean;
}

export interface VoigtfitObservedLine {
  line_tag: string;
  vel_kms: number[];
  flux: number[];
  err: number[];
}

export interface VoigtfitLineSpec {
  line_tag: string;
  ion: string;
  label: string;
  lambda_rest_a: number;
  f_osc: number;
  gamma_s: number;
  atomic_mass_amu: number;
}

export interface VoigtfitToolkitRequest {
  preset_id: string;
  z_sys: number;
  resolving_power: number;
  lsf_mode: VoigtfitLsfMode;
  snr: number;
  v_half_kms: number;
  n_pixels: number;
  line_tags: string[];
  components: VoigtfitComponentInput[];
  run_lm_fit: boolean;
  fit_temperature: boolean;
  max_iter: number;
  seed: number;
  observed_lines?: VoigtfitObservedLine[];
}

export interface VoigtfitIonComponentResult {
  ion: string;
  atomic_mass_amu: number;
  log_n: number;
  log_n_err: number;
  b_thermal_kms: number;
  b_turb_kms: number;
  b_total_kms: number;
  thermal_fraction: number;
}

export interface VoigtfitComponentResult {
  index: number;
  v_kms: number;
  v_err_kms: number;
  z_comp: number;
  log_t_k: number;
  log_t_err_k: number;
  b_turb_kms: number;
  b_turb_err_kms: number;
  tie_kinematics: boolean;
  ions: VoigtfitIonComponentResult[];
  /** Parameters that ended on their fit bound (`v_kms`, `b_turb_kms`, `log_t_k`, `log_n_<ion>`). */
  at_bound?: string[];
  /** `log_t_k` was held at its input value, not fitted. */
  log_t_fixed?: boolean;
}

export interface VoigtfitLineResult {
  line_tag: string;
  ion: string;
  label: string;
  lambda_rest_a: number;
  f_osc: number;
  gamma_s: number;
  vel_kms: number[];
  obs_flux: number[];
  err_flux: number[];
  model_flux: number[];
  component_fluxes: number[][];
  residuals_sigma: number[];
  chi2: number;
  reduced_chi2: number;
  rms_residual_sigma: number;
  ew_rest_ma: number;
  peak_tau: number;
  used_cos_lsf: boolean;
}

export interface VoigtfitFitSummary {
  converged: boolean;
  /** `converged`, `stalled`, `max_iter` or `not_run`. */
  termination?: string;
  iterations: number;
  n_pixels_total: number;
  n_free_params: number;
  dof: number;
  chi2: number;
  reduced_chi2: number;
  rms_residual_sigma: number;
  aic: number;
  bic: number;
  total_log_n_by_ion: Record<string, number>;
  absorber_class: string;
  delta_v90_kms: number;
  delta_v90_line?: string;
  delta_v90_pw97?: boolean;
}

export interface VoigtfitBridgeStatus {
  toolkit: string;
  native_engine: string;
  native_available: boolean;
  python_voigtfit_available: boolean;
  python_voigtfit_version: string | null;
  install_command: string;
  recommended_mode: string;
  workflow_note: string;
}

export interface VoigtfitUpstreamIonComparison {
  component_index: number;
  ion: string;
  native_v_kms: number;
  upstream_v_kms: number;
  delta_v_kms: number;
  native_b_total_kms: number;
  upstream_b_total_kms: number;
  delta_b_kms: number;
  native_log_n: number;
  upstream_log_n: number;
  upstream_log_n_err: number;
  delta_log_n: number;
}

export interface VoigtfitUpstreamComparison {
  python_voigtfit_version: string;
  runtime_ms: number;
  upstream_chi2: number;
  upstream_reduced_chi2: number;
  upstream_dof: number;
  native_reduced_chi2: number;
  max_abs_delta_v_kms: number;
  max_abs_delta_log_n: number;
  max_abs_delta_b_kms: number;
  upstream_total_log_n_by_ion: Record<string, number>;
  rows: VoigtfitUpstreamIonComparison[];
}

export interface VoigtfitToolkitResult {
  engine: string;
  preset_id: string;
  z_sys: number;
  resolving_power: number;
  lsf_mode: VoigtfitLsfMode;
  summary: VoigtfitFitSummary;
  components: VoigtfitComponentResult[];
  lines: VoigtfitLineResult[];
  latex_table: string;
  csv_table: string;
  run_voigtfit_py: string;
  bibtex: string;
  supported_lines?: VoigtfitLineSpec[];
  upstream_comparison?: VoigtfitUpstreamComparison;
}

export interface VoigtfitToolkitModalOptions {
  onNotify?: (msg: string, sub?: string) => void;
  onPopOut?: () => void;
}

export const VOIGTFIT_PRESET_IDS = [
  'dla_z25',
  'sub_dla_z18',
  'cgm_civ_siiv',
  'mgii_outflow',
] as const;

export type VoigtfitPresetId = (typeof VOIGTFIT_PRESET_IDS)[number];

const PRESET_MAP: Record<VoigtfitPresetId, { label: string; summary: string; request: VoigtfitToolkitRequest }> = {
  dla_z25: {
    label: 'High-z DLA (z = 2.50, UVES)',
    summary: 'Damped Ly-alpha system with Fe II, Si II, and Zn II tied kinematics.',
    request: {
      preset_id: 'dla_z25',
      z_sys: 2.5018,
      resolving_power: 45000,
      lsf_mode: 'gaussian',
      snr: 40,
      v_half_kms: 220,
      n_pixels: 240,
      line_tags: ['HI_1215', 'FeII_1608', 'SiII_1808', 'ZnII_2026'],
      components: [
        {
          v_kms: -28.0,
          log_t_k: 3.65,
          b_turb_kms: 7.5,
          log_n_by_ion: { HI: 20.52, FeII: 14.82, SiII: 15.32, ZnII: 12.68 },
          tie_kinematics: true,
        },
        {
          v_kms: 24.0,
          log_t_k: 3.85,
          b_turb_kms: 10.2,
          log_n_by_ion: { HI: 20.08, FeII: 14.48, SiII: 14.96, ZnII: 12.22 },
          tie_kinematics: true,
        },
      ],
      run_lm_fit: true,
      fit_temperature: false,
      max_iter: 35,
      seed: 202501,
    },
  },
  sub_dla_z18: {
    label: 'Sub-DLA Complex (z = 1.82, HIRES)',
    summary: 'Three-component super-LLS with H I, Si II, Fe II, and Mg II.',
    request: {
      preset_id: 'sub_dla_z18',
      z_sys: 1.8245,
      resolving_power: 48000,
      lsf_mode: 'gaussian',
      snr: 35,
      v_half_kms: 260,
      n_pixels: 240,
      line_tags: ['HI_1215', 'SiII_1526', 'FeII_1608', 'MgII_2796'],
      components: [
        {
          v_kms: -36.0,
          log_t_k: 3.9,
          b_turb_kms: 8.2,
          log_n_by_ion: { HI: 19.35, SiII: 14.55, FeII: 14.2, MgII: 13.85 },
          tie_kinematics: true,
        },
        {
          v_kms: 8.0,
          log_t_k: 3.7,
          b_turb_kms: 11.4,
          log_n_by_ion: { HI: 19.25, SiII: 14.7, FeII: 14.35, MgII: 14.05 },
          tie_kinematics: true,
        },
        {
          v_kms: 54.0,
          log_t_k: 4.1,
          b_turb_kms: 9.0,
          log_n_by_ion: { HI: 18.4, SiII: 13.8, FeII: 13.45, MgII: 13.25 },
          tie_kinematics: true,
        },
      ],
      run_lm_fit: true,
      fit_temperature: false,
      max_iter: 35,
      seed: 202502,
    },
  },
  cgm_civ_siiv: {
    label: 'Warm-Hot CGM (z = 0.13, HST/COS)',
    summary: 'Multi-phase H I + C IV + Si IV cloud. COS G160M LSF on C IV and Si IV; H I lies below G160M and uses R.',
    request: {
      preset_id: 'cgm_civ_siiv',
      z_sys: 0.13,
      resolving_power: 18000,
      lsf_mode: 'cos_g160m_lp4',
      snr: 25,
      v_half_kms: 240,
      n_pixels: 220,
      line_tags: ['HI_1215', 'CIV_1548', 'CIV_1550', 'SiIV_1393'],
      components: [
        {
          v_kms: -48.0,
          log_t_k: 4.65,
          b_turb_kms: 12.0,
          log_n_by_ion: { HI: 14.65, CIV: 13.95, SiIV: 13.35 },
          tie_kinematics: true,
        },
        {
          v_kms: 4.0,
          log_t_k: 4.85,
          b_turb_kms: 16.5,
          log_n_by_ion: { HI: 15.1, CIV: 14.2, SiIV: 13.6 },
          tie_kinematics: true,
        },
        {
          v_kms: 62.0,
          log_t_k: 4.4,
          b_turb_kms: 10.5,
          log_n_by_ion: { HI: 14.2, CIV: 13.55, SiIV: 12.95 },
          tie_kinematics: true,
        },
      ],
      run_lm_fit: true,
      fit_temperature: true,
      max_iter: 35,
      seed: 202503,
    },
  },
  mgii_outflow: {
    label: 'Galactic Wind Mg II (z = 0.85, X-Shooter)',
    summary: 'Four-component Mg II + Fe II galactic outflow spanning 200 km/s.',
    request: {
      preset_id: 'mgii_outflow',
      z_sys: 0.8512,
      resolving_power: 22000,
      lsf_mode: 'gaussian',
      snr: 30,
      v_half_kms: 280,
      n_pixels: 240,
      line_tags: ['MgII_2796', 'MgII_2803', 'FeII_2382', 'FeII_2600'],
      components: [
        {
          v_kms: -92.0,
          log_t_k: 4.0,
          b_turb_kms: 14.0,
          log_n_by_ion: { MgII: 13.45, FeII: 13.3 },
          tie_kinematics: true,
        },
        {
          v_kms: -24.0,
          log_t_k: 3.9,
          b_turb_kms: 12.5,
          log_n_by_ion: { MgII: 13.85, FeII: 13.75 },
          tie_kinematics: true,
        },
        {
          v_kms: 34.0,
          log_t_k: 4.1,
          b_turb_kms: 15.5,
          log_n_by_ion: { MgII: 13.65, FeII: 13.5 },
          tie_kinematics: true,
        },
        {
          v_kms: 108.0,
          log_t_k: 4.2,
          b_turb_kms: 18.0,
          log_n_by_ion: { MgII: 13.15, FeII: 12.95 },
          tie_kinematics: true,
        },
      ],
      run_lm_fit: true,
      fit_temperature: false,
      max_iter: 35,
      seed: 202504,
    },
  },
};

export function defaultVoigtfitRequest(presetId: VoigtfitPresetId = 'dla_z25'): VoigtfitToolkitRequest {
  const src = PRESET_MAP[presetId] ?? PRESET_MAP.dla_z25;
  return structuredClone(src.request);
}

const C_KMS = 299792.458;

/** Fallback mirror of canonical Morton (2003) supported lines before first API response. */
export const DEFAULT_VOIGTFIT_LINES: VoigtfitLineSpec[] = [
  { line_tag: 'HI_1215', ion: 'HI', label: 'H I 1215.67', lambda_rest_a: 1215.6701, f_osc: 0.4164, gamma_s: 6.265e8, atomic_mass_amu: 1.008 },
  { line_tag: 'HI_1025', ion: 'HI', label: 'H I 1025.72', lambda_rest_a: 1025.7223, f_osc: 0.07912, gamma_s: 1.897e8, atomic_mass_amu: 1.008 },
  { line_tag: 'FeII_1608', ion: 'FeII', label: 'Fe II 1608.45', lambda_rest_a: 1608.4511, f_osc: 0.0577, gamma_s: 2.74e8, atomic_mass_amu: 55.845 },
  { line_tag: 'FeII_2344', ion: 'FeII', label: 'Fe II 2344.21', lambda_rest_a: 2344.2139, f_osc: 0.114, gamma_s: 2.68e8, atomic_mass_amu: 55.845 },
  { line_tag: 'FeII_2382', ion: 'FeII', label: 'Fe II 2382.77', lambda_rest_a: 2382.7652, f_osc: 0.320, gamma_s: 3.13e8, atomic_mass_amu: 55.845 },
  { line_tag: 'FeII_2600', ion: 'FeII', label: 'Fe II 2600.17', lambda_rest_a: 2600.1729, f_osc: 0.2394, gamma_s: 2.70e8, atomic_mass_amu: 55.845 },
  { line_tag: 'SiII_1260', ion: 'SiII', label: 'Si II 1260.42', lambda_rest_a: 1260.4221, f_osc: 1.18, gamma_s: 2.95e9, atomic_mass_amu: 28.085 },
  { line_tag: 'SiII_1526', ion: 'SiII', label: 'Si II 1526.71', lambda_rest_a: 1526.7070, f_osc: 0.133, gamma_s: 1.13e9, atomic_mass_amu: 28.085 },
  { line_tag: 'SiII_1808', ion: 'SiII', label: 'Si II 1808.01', lambda_rest_a: 1808.0129, f_osc: 0.00208, gamma_s: 2.38e6, atomic_mass_amu: 28.085 },
  { line_tag: 'CIV_1548', ion: 'CIV', label: 'C IV 1548.20', lambda_rest_a: 1548.2040, f_osc: 0.1899, gamma_s: 2.643e8, atomic_mass_amu: 12.011 },
  { line_tag: 'CIV_1550', ion: 'CIV', label: 'C IV 1550.78', lambda_rest_a: 1550.7810, f_osc: 0.09475, gamma_s: 2.628e8, atomic_mass_amu: 12.011 },
  { line_tag: 'MgII_2796', ion: 'MgII', label: 'Mg II 2796.35', lambda_rest_a: 2796.3543, f_osc: 0.6155, gamma_s: 2.625e8, atomic_mass_amu: 24.305 },
  { line_tag: 'MgII_2803', ion: 'MgII', label: 'Mg II 2803.53', lambda_rest_a: 2803.5315, f_osc: 0.3058, gamma_s: 2.595e8, atomic_mass_amu: 24.305 },
  { line_tag: 'SiIV_1393', ion: 'SiIV', label: 'Si IV 1393.76', lambda_rest_a: 1393.7602, f_osc: 0.513, gamma_s: 8.80e8, atomic_mass_amu: 28.085 },
  { line_tag: 'SiIV_1402', ion: 'SiIV', label: 'Si IV 1402.77', lambda_rest_a: 1402.7729, f_osc: 0.254, gamma_s: 8.62e8, atomic_mass_amu: 28.085 },
  { line_tag: 'OVI_1031', ion: 'OVI', label: 'O VI 1031.93', lambda_rest_a: 1031.9261, f_osc: 0.1325, gamma_s: 4.149e8, atomic_mass_amu: 15.999 },
  { line_tag: 'OVI_1037', ion: 'OVI', label: 'O VI 1037.62', lambda_rest_a: 1037.6167, f_osc: 0.06580, gamma_s: 4.076e8, atomic_mass_amu: 15.999 },
  { line_tag: 'ZnII_2026', ion: 'ZnII', label: 'Zn II 2026.14', lambda_rest_a: 2026.1370, f_osc: 0.501, gamma_s: 4.07e8, atomic_mass_amu: 65.38 },
  { line_tag: 'CrII_2056', ion: 'CrII', label: 'Cr II 2056.26', lambda_rest_a: 2056.2569, f_osc: 0.103, gamma_s: 4.07e8, atomic_mass_amu: 51.996 },
  { line_tag: 'OI_1302', ion: 'OI', label: 'O I 1302.17', lambda_rest_a: 1302.1685, f_osc: 0.0480, gamma_s: 5.65e8, atomic_mass_amu: 15.999 },
];

/** Resample sorted `(x, flux, err)` onto a uniform monotonic velocity grid (`40..=1200` pixels). */
function resampleUniformVelocityWindow(
  velIn: number[],
  fluxIn: number[],
  errIn: number[],
  nTarget: number,
): { vel_kms: number[]; flux: number[]; err: number[] } | null {
  if (velIn.length < 2) return null;
  const n = Math.max(40, Math.min(1200, Math.round(nTarget)));
  const vMin = velIn[0];
  const vMax = velIn[velIn.length - 1];
  if (!(vMax > vMin)) return null;
  const dv = (vMax - vMin) / (n - 1);
  const vel_kms: number[] = new Array(n);
  const flux: number[] = new Array(n);
  const err: number[] = new Array(n);
  let j = 0;
  for (let i = 0; i < n; i++) {
    const v = vMin + i * dv;
    vel_kms[i] = v;
    while (j + 2 < velIn.length && velIn[j + 1] < v) j++;
    const x0 = velIn[j];
    const x1 = velIn[j + 1];
    const t = x1 > x0 ? Math.max(0, Math.min(1, (v - x0) / (x1 - x0))) : 0;
    flux[i] = fluxIn[j] * (1 - t) + fluxIn[j + 1] * t;
    err[i] = Math.max(1e-4, errIn[j] * (1 - t) + errIn[j + 1] * t);
  }
  return { vel_kms, flux, err };
}

/**
 * Extract uniform observed velocity windows for `lineTags` from an array of `(axis, flux, err)`.
 * If `axis` values are strictly positive wavelengths (> 300 A), converts each transition via
 * `v = c * (lambda / (lambda_rest * (1 + z_sys)) - 1)`. Otherwise treats `axis` as velocity [km/s]
 * for the first selected line.
 */
export function buildVoigtfitObservedLinesFromArrays(
  axis: number[],
  flux: number[],
  err: number[],
  lineTags: string[],
  supportedLines: VoigtfitLineSpec[],
  zSys: number,
  vHalfKms: number,
): { observed: VoigtfitObservedLine[]; matchedTags: string[]; isWavelength: boolean } {
  const pts: Array<[number, number, number]> = [];
  const len = Math.min(axis.length, flux.length);
  for (let i = 0; i < len; i++) {
    const x = axis[i];
    const f = flux[i];
    const e = i < err.length && Number.isFinite(err[i]) && err[i] > 0 ? err[i] : 0.04;
    if (Number.isFinite(x) && Number.isFinite(f)) {
      pts.push([x, f, e]);
    }
  }
  pts.sort((a, b) => a[0] - b[0]);
  if (pts.length < 10) {
    return { observed: [], matchedTags: [], isWavelength: false };
  }
  const xMin = pts[0][0];
  const xMax = pts[pts.length - 1][0];
  const isWavelength = xMin > 300 && xMax > 300;
  const specByTag = new Map(supportedLines.map((l) => [l.line_tag.toLowerCase(), l]));
  const observed: VoigtfitObservedLine[] = [];
  const matchedTags: string[] = [];

  if (isWavelength) {
    for (const tag of lineTags) {
      const spec = specByTag.get(tag.toLowerCase());
      if (!spec) continue;
      const lamCen = spec.lambda_rest_a * (1 + zSys);
      const halfSpan = Math.max(30, vHalfKms);
      const vSlice: number[] = [];
      const fSlice: number[] = [];
      const eSlice: number[] = [];
      for (const [lam, f, e] of pts) {
        const v = C_KMS * (lam / lamCen - 1);
        if (v >= -halfSpan && v <= halfSpan) {
          vSlice.push(v);
          fSlice.push(f);
          eSlice.push(e);
        }
      }
      if (vSlice.length >= 10) {
        const resampled = resampleUniformVelocityWindow(
          vSlice,
          fSlice,
          eSlice,
          Math.max(40, Math.min(1200, vSlice.length)),
        );
        if (resampled) {
          observed.push({ line_tag: spec.line_tag, ...resampled });
          matchedTags.push(spec.line_tag);
        }
      }
    }
  } else if (lineTags.length > 0) {
    const vSlice = pts.map((p) => p[0]);
    const fSlice = pts.map((p) => p[1]);
    const eSlice = pts.map((p) => p[2]);
    const resampled = resampleUniformVelocityWindow(
      vSlice,
      fSlice,
      eSlice,
      Math.max(40, Math.min(1200, vSlice.length)),
    );
    if (resampled) {
      observed.push({ line_tag: lineTags[0], ...resampled });
      matchedTags.push(lineTags[0]);
    }
  }
  return { observed, matchedTags, isWavelength };
}

/** Parse whitespace/comma/tab-delimited 2- or 3-column observed spectrum into `observed_lines`. */
export function parseVoigtfitObservedLines(
  text: string,
  lineTags: string[],
  supportedLines: VoigtfitLineSpec[],
  zSys: number,
  vHalfKms: number,
): { observed: VoigtfitObservedLine[]; matchedTags: string[]; isWavelength: boolean } {
  const axis: number[] = [];
  const flux: number[] = [];
  const err: number[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || line.startsWith(';')) continue;
    const cols = line.split(/[\s,;]+/).map(Number);
    if (cols.length < 2 || !Number.isFinite(cols[0]) || !Number.isFinite(cols[1])) continue;
    axis.push(cols[0]);
    flux.push(cols[1]);
    err.push(cols.length >= 3 && Number.isFinite(cols[2]) && cols[2] > 0 ? cols[2] : 0.04);
  }
  return buildVoigtfitObservedLinesFromArrays(
    axis,
    flux,
    err,
    lineTags,
    supportedLines,
    zSys,
    vHalfKms,
  );
}

export function fmtFinite(val: number | undefined | null, digits = 2): string {
  if (typeof val !== 'number' || !Number.isFinite(val)) return '--';
  const rounded = Object.is(val, -0) ? 0 : val;
  const abs = Math.abs(rounded).toFixed(digits);
  return rounded < 0 ? `\u2212${abs}` : abs;
}

type ExportTab = 'latex' | 'csv' | 'python' | 'bibtex';
type MainTab = 'fit' | 'lab';

const COMP_COLORS_DARK = ['#38bdf8', '#f59e0b', '#a78bfa', '#34d399', '#fb7185', '#facc15'];
const COMP_COLORS_LIGHT = ['#0369a1', '#b45309', '#6d28d9', '#047857', '#be123c', '#a16207'];

const STYLE_ID = 'voigtfit-toolkit-modal-styles';

function ensureStyles(): void {
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `
.vf-tk-backdrop {
  position: fixed;
  inset: 0;
  z-index: var(--z-modal);
  background: rgba(6, 10, 22, 0.72);
  backdrop-filter: blur(8px);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 16px;
}
.vf-tk-backdrop.popout {
  padding: 0;
  background: var(--bg-app, #0b1020);
}
.vf-tk-dialog {
  width: min(1320px, 96vw);
  height: min(900px, 92dvh);
  background: var(--bg-panel, #11182c);
  color: var(--text-primary, #f1f5f9);
  border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.24));
  border-radius: 16px;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  box-shadow: 0 24px 60px rgba(0, 0, 0, 0.45);
}
.vf-tk-backdrop.popout .vf-tk-dialog {
  width: 100vw;
  height: var(--vh, 100dvh);
  border-radius: 0;
  border: none;
}
.vf-tk-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px 12px;
  padding: 12px 16px;
  border-bottom: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.2));
  background: var(--bg-elevated, rgba(15, 23, 42, 0.72));
}
.vf-tk-title-group {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.vf-tk-title {
  margin: 0;
  font-size: 1.05rem;
  font-weight: 700;
  color: var(--text-primary, #f8fafc);
}
.vf-tk-subtitle {
  margin: 0;
  font-size: 0.78rem;
  color: var(--text-secondary, #cbd5e1);
}
.vf-tk-header-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}
.vf-tk-badge {
  font-size: 0.74rem;
  font-weight: 600;
  padding: 4px 10px;
  border-radius: 999px;
  background: rgba(56, 189, 248, 0.16);
  color: #bae6fd;
  border: 1px solid rgba(56, 189, 248, 0.36);
}
.vf-tk-badge.bridge-ready {
  background: rgba(16, 185, 129, 0.18);
  color: #a7f3d0;
  border-color: rgba(16, 185, 129, 0.42);
}
.vf-tk-flag {
  font-size: 0.72rem;
  color: var(--text-muted, #94a3b8);
}
.vf-tk-btn {
  border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.3));
  background: var(--bg-control, rgba(30, 41, 59, 0.85));
  color: var(--text-primary, #f1f5f9);
  border-radius: 8px;
  padding: 6px 12px;
  min-height: 24px;
  min-width: 24px;
  font-size: 0.8rem;
  font-weight: 600;
  cursor: pointer;
}
.vf-tk-btn:hover {
  border-color: rgba(56, 189, 248, 0.65);
}
.vf-tk-btn.primary {
  background: #0369a1;
  border-color: #38bdf8;
  color: #ffffff;
}
.vf-tk-btn.primary:hover {
  background: #075985;
}
.vf-tk-btn:focus-visible,
.vf-tk-input:focus-visible,
.vf-tk-select:focus-visible,
.vf-tk-tab:focus-visible,
.vf-tk-line-pill:focus-visible {
  outline: 2px solid #38bdf8;
  outline-offset: 2px;
}
.vf-tk-body {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: 330px 1fr;
  overflow: hidden;
}
.vf-tk-sidebar {
  border-right: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.2));
  padding: 14px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
@media (max-width: 900px) {
  .vf-tk-body {
    grid-template-columns: 1fr;
    overflow-y: auto;
  }
  .vf-tk-sidebar {
    border-right: none;
    border-bottom: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.2));
    overflow-y: visible;
  }
  .vf-tk-kpis {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
@media (max-width: 600px) {
  .vf-tk-backdrop {
    padding: 0;
  }
  .vf-tk-dialog {
    width: 100vw;
    height: 100dvh;
    border-radius: 0;
  }
  .vf-tk-header-actions {
    flex-wrap: wrap;
  }
}
.vf-tk-line-picker {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}
.vf-tk-line-chip {
  border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.28));
  background: transparent;
  color: var(--text-secondary, #cbd5e1);
  border-radius: 999px;
  padding: 2px 8px;
  min-height: 24px;
  display: inline-flex;
  align-items: center;
  font-size: 0.72rem;
  font-weight: 600;
  cursor: pointer;
}
.vf-tk-line-chip[aria-pressed="true"] {
  background: rgba(56, 189, 248, 0.22);
  border-color: #38bdf8;
  color: #e0f2fe;
}
.vf-tk-obs-row {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
}
.vf-tk-obs-status {
  font-size: 0.74rem;
  color: var(--text-secondary, #cbd5e1);
}
.vf-tk-upstream-card {
  background: var(--bg-card, rgba(15, 23, 42, 0.6));
  border: 1px solid rgba(16, 185, 129, 0.36);
  border-radius: 10px;
  padding: 10px 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  flex-shrink: 0;
}
.vf-tk-upstream-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 14px;
  font-size: 0.76rem;
  color: var(--text-secondary, #cbd5e1);
}
.vf-tk-section {
  background: var(--bg-card, rgba(15, 23, 42, 0.55));
  border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.18));
  border-radius: 10px;
  padding: 10px 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.vf-tk-section-title {
  margin: 0;
  font-size: 0.78rem;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--text-secondary, #cbd5e1);
}
.vf-tk-grid2 {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
}
.vf-tk-field {
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.vf-tk-field label {
  font-size: 0.74rem;
  color: var(--text-secondary, #cbd5e1);
}
.vf-tk-input,
.vf-tk-select {
  width: 100%;
  box-sizing: border-box;
  border-radius: 7px;
  border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.28));
  background: var(--bg-input, rgba(15, 23, 42, 0.85));
  color: var(--text-primary, #f8fafc);
  padding: 6px 8px;
  font-size: 0.8rem;
}
.vf-tk-check {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 0.79rem;
  color: var(--text-primary, #f1f5f9);
}
.vf-tk-comp-card {
  border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.22));
  border-radius: 8px;
  padding: 8px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.vf-tk-comp-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 0.76rem;
  font-weight: 700;
}
.vf-tk-body.vf-tk-body-lab {
  grid-template-columns: 1fr;
}
.vf-tk-body.vf-tk-body-lab .vf-tk-sidebar {
  display: none;
}
.vf-tk-main {
  padding: 14px 16px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}
.vf-tk-kpis {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 8px;
}
.vf-tk-kpi {
  background: var(--bg-card, rgba(15, 23, 42, 0.6));
  border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.2));
  border-radius: 10px;
  padding: 8px 10px;
}
.vf-tk-kpi-label {
  font-size: 0.71rem;
  color: var(--text-secondary, #cbd5e1);
}
.vf-tk-kpi-val {
  font-size: 1.02rem;
  font-weight: 700;
  color: var(--text-primary, #f8fafc);
  margin-top: 2px;
}
.vf-tk-canvas-card {
  background: var(--bg-card, rgba(15, 23, 42, 0.6));
  border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.2));
  border-radius: 12px;
  padding: 10px 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.vf-tk-canvas-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
}
.vf-tk-canvas-title {
  font-size: 0.82rem;
  font-weight: 700;
  color: var(--text-secondary, #cbd5e1);
}
.vf-tk-line-pills {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.vf-tk-line-pill {
  border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.3));
  background: transparent;
  color: var(--text-primary, #e2e8f0);
  border-radius: 999px;
  padding: 3px 10px;
  min-height: 24px;
  display: inline-flex;
  align-items: center;
  font-size: 0.75rem;
  font-weight: 600;
  cursor: pointer;
}
.vf-tk-line-pill[aria-pressed="true"] {
  background: rgba(56, 189, 248, 0.22);
  border-color: #38bdf8;
  color: #e0f2fe;
}
.vf-tk-canvas-wrap {
  width: 100%;
  height: 330px;
  position: relative;
}
.vf-tk-canvas-wrap canvas {
  width: 100%;
  height: 100%;
  display: block;
}
.vf-tk-table-wrap {
  /* A shrinkable flex child with overflow collapses to its border (2px) in the results column. */
  flex-shrink: 0;
  max-height: 360px;
  overflow: auto;
  border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.2));
  border-radius: 10px;
}
.vf-tk-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 0.78rem;
}
.vf-tk-table th,
.vf-tk-table td {
  padding: 6px 8px;
  border-bottom: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.14));
  text-align: right;
  white-space: nowrap;
}
.vf-tk-table th:first-child,
.vf-tk-table td:first-child,
.vf-tk-table th:nth-child(6),
.vf-tk-table td:nth-child(6) {
  text-align: left;
}
.vf-tk-table th {
  font-weight: 700;
  color: var(--text-secondary, #cbd5e1);
  background: var(--bg-elevated, rgba(15, 23, 42, 0.7));
}
.vf-tk-tabs {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
.vf-tk-tablist {
  display: flex;
  gap: 6px;
}
.vf-tk-tab {
  border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.28));
  background: transparent;
  color: var(--text-secondary, #cbd5e1);
  border-radius: 8px;
  padding: 5px 10px;
  min-height: 24px;
  font-size: 0.78rem;
  font-weight: 600;
  cursor: pointer;
}
.vf-tk-tab[aria-selected="true"] {
  background: rgba(56, 189, 248, 0.2);
  border-color: #38bdf8;
  color: #e0f2fe;
}
.vf-tk-code {
  margin: 0;
  padding: 10px 12px;
  border-radius: 10px;
  border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.22));
  background: #090e1c;
  color: #e2e8f0;
  font-family: var(--font-mono);
  font-size: 0.75rem;
  line-height: 1.45;
  max-height: 200px;
  overflow: auto;
  white-space: pre;
}
.vf-tk-error {
  padding: 8px 12px;
  border-radius: 8px;
  background: rgba(220, 38, 38, 0.16);
  border: 1px solid rgba(248, 113, 113, 0.45);
  color: #fecaca;
  font-size: 0.8rem;
}

/* Light Theme WCAG 2.2 AA Overrides (>= 4.5:1 contrast) */
[data-theme="light"] .vf-tk-btn {
  background: #f5f5f0;
  color: #111318;
  border-color: #cbd5e1;
}
[data-theme="light"] .vf-tk-btn:hover {
  background: #eaeae2;
  border-color: #0369a1;
}
[data-theme="light"] .vf-tk-btn.primary {
  background: #0369a1;
  border-color: #0369a1;
  color: #ffffff;
}
[data-theme="light"] .vf-tk-btn.primary:hover {
  background: #075985;
}
[data-theme="light"] .vf-tk-section {
  background: #f8f8f4;
  border-color: #d6d6ce;
}
[data-theme="light"] .vf-tk-badge {
  background: #e0f2fe;
  color: #0c4a6e;
  border-color: #7dd3fc;
}
[data-theme="light"] .vf-tk-badge.bridge-ready {
  background: #d1fae5;
  color: #065f46;
  border-color: #6ee7b7;
}
[data-theme="light"] .vf-tk-kpi {
  background: #f8f8f4;
  border-color: #d6d6ce;
}
[data-theme="light"] .vf-tk-tab[aria-selected="true"] {
  background: #e0f2fe;
  border-color: #0369a1;
  color: #0c4a6e;
}
[data-theme="light"] .vf-tk-line-pill[aria-pressed="true"],
[data-theme="light"] .vf-tk-line-chip[aria-pressed="true"] {
  background: #e0f2fe;
  border-color: #0369a1;
  color: #0c4a6e;
}
[data-theme="light"] .vf-tk-upstream-card {
  background: #f0fdf4;
  border-color: #6ee7b7;
}
[data-theme="light"] .vf-tk-canvas-card {
  background: #ffffff;
  border-color: #cbd5e1;
}
[data-theme="light"] .vf-tk-code {
  background: #f8fafc;
  color: #0f172a;
  border-color: #cbd5e1;
}
.vf-tk-main.is-out-of-date > #vf-main-pane-fit { opacity: 0.35; }
.vf-tk-input[aria-invalid="true"] { border-color: #f87171; }
[data-theme="light"] .vf-tk-error {
  background: #fee2e2;
  color: #991b1b;
  border-color: #f87171;
}
@media (prefers-reduced-motion: reduce) {
  .vf-tk-backdrop,
  .vf-tk-dialog,
  .vf-tk-btn {
    transition: none !important;
    animation: none !important;
  }
}
`;
  document.head.appendChild(style);
}

export class VoigtfitToolkitModal {
  private _rovingTablistCleanups: Array<() => void> = [];
  private _bindRovingTablists(): void {
    this._unbindRovingTablists();
    if (typeof this.el?.querySelectorAll !== 'function') return;
    this._rovingTablistCleanups = Array.from(
      this.el.querySelectorAll<HTMLElement>('[role="tablist"]'),
    ).map((tl) => bindRovingTablist(tl));
  }
  private _unbindRovingTablists(): void {
    if (Array.isArray(this._rovingTablistCleanups)) {
      for (const fn of this._rovingTablistCleanups) fn();
    }
    this._rovingTablistCleanups = [];
  }
  public readonly el: HTMLDivElement;
  private focusTrap: ModalFocusTrap | null = null;
  private opts: VoigtfitToolkitModalOptions;
  private isOpen = false;
  private isPopout = false;
  private req: VoigtfitToolkitRequest = defaultVoigtfitRequest('dla_z25');
  private lastResult: VoigtfitToolkitResult | null = null;
  private supportedLines: VoigtfitLineSpec[] = [...DEFAULT_VOIGTFIT_LINES];
  private observedSourceLabel: string | null = null;
  private pythonVoigtfitAvailable = false;
  private pythonVoigtfitVersion: string | null = null;
  private activeEngineMode: EngineProvenanceMode = 'analytical_preview';
  private installBusy = false;
  private selectedLineIdx = 0;
  private exportTab: ExportTab = 'latex';
  private activeMainTab: MainTab = 'fit';
  private labView: LabView | null = null;
  private runController: AbortController | null = null;
  private statusController: AbortController | null = null;
  private runRequestGen = 0;
  private statusRequestGen = 0;
  private resizeObserver: ResizeObserver | null = null;
  private keydownHandler: ((e: KeyboardEvent) => void) | null = null;
  private previouslyFocused: HTMLElement | null = null;

  constructor(opts: VoigtfitToolkitModalOptions = {}) {
    this.opts = opts;
    ensureStyles();
    this.el = this.buildDom();
    this.el.setAttribute('aria-hidden', 'true');
    this.el.style.display = 'none';
    document.body.appendChild(this.el);
    this.renderColdSkeletons();
  }

  public open(opts?: { popout?: boolean }): void {
    this.previouslyFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    this.isPopout = Boolean(opts?.popout);
    this.el.classList.toggle('popout', this.isPopout);
    this.el.setAttribute('aria-hidden', 'false');
    (this.focusTrap ??= new ModalFocusTrap(this.el)).activate();
    this.el.style.display = 'flex';
    this.isOpen = true;
    uisfx.play('popover-open');
    this.syncControlsFromRequest();
    void this.fetchBridgeStatus();
    void this.runFit();
    this.q<HTMLButtonElement>('#vf-tk-close')?.focus();
    this._bindRovingTablists();
    if (this.activeMainTab === 'lab') {
      this.setMainTab('lab');
    }
  }

  public isModalOpen(): boolean {
    return this.isOpen;
  }

  public close(opts?: { silent?: boolean }): void {
    this._unbindRovingTablists();
    this.focusTrap?.deactivate({ restoreFocus: !opts?.silent });
    this.disposeLabView();
    this.abortPendingRequests();
    this.el.setAttribute('aria-hidden', 'true');
    this.el.style.display = 'none';
    if (!this.isOpen) return;
    this.isOpen = false;
    if (!opts?.silent) {
      uisfx.play('popover-close');
      if (this.previouslyFocused && typeof this.previouslyFocused.focus === 'function') {
        this.previouslyFocused.focus();
      }
    }
    this.previouslyFocused = null;
  }

  public destroy(): void {
    this._unbindRovingTablists();
    this.focusTrap?.destroy();
    this.disposeLabView();
    this.abortPendingRequests();
    if (this.resizeObserver) {
      this.resizeObserver.disconnect();
      this.resizeObserver = null;
    }
    if (this.keydownHandler) {
      window.removeEventListener('keydown', this.keydownHandler);
      this.keydownHandler = null;
    }
    this.el.remove();
    this.isOpen = false;
  }

  private ensureLabViewMounted(): void {
    const host = this.q<HTMLElement>('#vf-main-pane-lab');
    if (!host) return;
    if (!this.labView) {
      this.labView = new LabView('voigtfit', {
        onNotify: this.opts.onNotify,
        onOpenBuiltin: () => this.setMainTab('fit'),
      });
      void this.labView.load();
    }
    if (this.labView.el.parentElement !== host) {
      host.replaceChildren(this.labView.el);
    }
  }

  private disposeLabView(): void {
    this.labView?.destroy();
    this.labView = null;
  }

  private setMainTab(tab: MainTab): void {
    this.activeMainTab = tab;
    const tabs = Array.from(this.el.querySelectorAll<HTMLButtonElement>('[data-vf-main-tab]'));
    syncRovingTablistState(tabs, (b) => b.dataset.vfMainTab === tab);
    const isLab = tab === 'lab';
    this.q('.vf-tk-body')?.classList.toggle('vf-tk-body-lab', isLab);
    const badge = this.q<HTMLElement>('#vf-tk-bridge-badge');
    if (badge) badge.hidden = isLab;
    const fitPane = this.q<HTMLElement>('#vf-main-pane-fit');
    const labPane = this.q<HTMLElement>('#vf-main-pane-lab');
    if (fitPane) fitPane.style.display = isLab ? 'none' : 'flex';
    if (labPane) labPane.hidden = !isLab;
    if (isLab) {
      this.ensureLabViewMounted();
      return;
    }
    if (this.lastResult) {
      this.renderCanvas();
    }
  }

  private abortPendingRequests(): void {
    if (this.runController) {
      this.runController.abort();
      this.runController = null;
    }
    if (this.statusController) {
      this.statusController.abort();
      this.statusController = null;
    }
  }

  private q<T extends Element>(selector: string): T | null {
    return this.el.querySelector<T>(selector);
  }

  private buildDom(): HTMLDivElement {
    const backdrop = document.createElement('div');
    backdrop.className = 'vf-tk-backdrop';
    backdrop.innerHTML = `
      <div class="vf-tk-dialog" role="dialog" aria-modal="true" aria-labelledby="vf-tk-title">
        <header class="vf-tk-header">
          <div style="display:flex;align-items:center;gap:10px;min-width:0;"><span aria-hidden="true" style="flex-shrink:0;display:inline-flex;">${getToolkitGlassIcon('voigtfit', 30)}</span><div class="vf-tk-title-group">
            <h2 id="vf-tk-title" class="vf-tk-title">VoigtFit QSO, CGM &amp; DLA Multi-Component Fitter</h2>
            <p class="vf-tk-subtitle">Tied-kinematics multi-ion Faddeeva Voigt synthesis, thermal/turbulent b decomposition, and Levenberg-Marquardt fitting</p>
          </div></div>
          <div class="vf-tk-header-actions">
            <span id="vf-tk-bridge-badge" class="vf-tk-badge" data-tooltip="Built-in Rust Faddeeva + LM Analytical Preview and optional upstream Python VoigtFit bridge">Analytical Preview</span>
            <button type="button" id="vf-install-env" class="vf-tk-btn" data-cursor="pointer" style="display:none;" data-tooltip="Install the managed uv cgm environment with VoigtFit">Install cgm env (uv)</button>
            <button type="button" id="vf-tk-popout" class="vf-tk-btn" data-cursor="pointer" data-tooltip="Open VoigtFit in a dedicated browser window">Pop Out</button>
            <button type="button" id="vf-tk-close" class="vf-tk-btn" data-cursor="pointer" aria-label="Close VoigtFit modal" data-tooltip="Close VoigtFit">Close</button>
          </div>
        </header>
        <div class="vf-tk-body">
          <aside class="vf-tk-sidebar">
            <section class="vf-tk-section">
              <h3 class="vf-tk-section-title">Astrophysical Preset</h3>
              <div class="vf-tk-field">
                <label for="vf-preset">System Template</label>
                <select id="vf-preset" class="vf-tk-select" data-cursor="pointer">
                  ${VOIGTFIT_PRESET_IDS.map((id) => `<option value="${id}">${escapeHtml(PRESET_MAP[id].label)}</option>`).join('')}
                  <option value="custom" disabled hidden>Custom</option>
                </select>
              </div>
              <div class="vf-tk-grid2">
                <div class="vf-tk-field">
                  <label for="vf-z-sys">Systemic z<sub>abs</sub></label>
                  <input id="vf-z-sys" class="vf-tk-input" type="number" min="0" max="15" step="any" />
                </div>
                <div class="vf-tk-field">
                  <label for="vf-res">Resolution R</label>
                  <input id="vf-res" class="vf-tk-input" type="number" min="500" max="300000" step="any" />
                </div>
              </div>
              <div class="vf-tk-grid2">
                <div class="vf-tk-field">
                  <label for="vf-snr">Continuum SNR</label>
                  <input id="vf-snr" class="vf-tk-input" type="number" min="2" max="500" step="any" />
                </div>
                <div class="vf-tk-field">
                  <label for="vf-vhalf">Half-Width (km s<sup>-1</sup>)</label>
                  <input id="vf-vhalf" class="vf-tk-input" type="number" min="30" max="15000" step="any" />
                </div>
              </div>
              <div class="vf-tk-field">
                <label for="vf-lsf">Instrument LSF Kernel</label>
                <select id="vf-lsf" class="vf-tk-select" data-cursor="pointer">
                  <option value="gaussian">Gaussian (c / R)</option>
                  <option value="cos_g130m_lp4">HST/COS G130M LP4 (FUV)</option>
                  <option value="cos_g160m_lp4">HST/COS G160M LP4 (FUV)</option>
                </select>
              </div>
              <label class="vf-tk-check" data-cursor="pointer">
                <input id="vf-run-lm" type="checkbox" data-cursor="pointer" checked />
                <span>Run Levenberg-Marquardt fit</span>
              </label>
              <label class="vf-tk-check" data-cursor="pointer">
                <input id="vf-fit-temp" type="checkbox" data-cursor="pointer" checked />
                <span>Joint thermal + turbulent b decomposition</span>
              </label>
              <button type="button" id="vf-run-btn" class="vf-tk-btn primary" data-cursor="pointer" data-tooltip="Synthesize profiles and run Levenberg-Marquardt minimization">Run</button>
              <button type="button" id="vf-run-upstream" class="vf-tk-btn" data-cursor="pointer" disabled data-tooltip="Run local Python VoigtFit on the same data and compare against the native Rust fit">Compare Upstream VoigtFit</button>
            </section>
            <section class="vf-tk-section">
              <h3 class="vf-tk-section-title">Observed Spectrum</h3>
              <div class="vf-tk-obs-row">
                <input id="vf-upload-input" type="file" accept=".dat,.txt,.csv,.tsv,.fits,.fit,.fits.gz" hidden />
                <button type="button" id="vf-upload-btn" class="vf-tk-btn" data-cursor="pointer" data-tooltip="Upload a 1D ASCII, CSV, TSV, or FITS spectrum into observed_lines">Upload Spectrum</button>
                <button type="button" id="vf-clear-obs" class="vf-tk-btn" data-cursor="pointer" style="display:none;" data-tooltip="Clear uploaded observed data and revert to synthetic mock spectra">Clear Observed</button>
              </div>
              <div id="vf-obs-status" class="vf-tk-obs-status">Mock spectrum (seeded)</div>
            </section>
            <section class="vf-tk-section">
              <h3 class="vf-tk-section-title">Transitions</h3>
              <div id="vf-line-picker" class="vf-tk-line-picker" aria-label="Transition line picker"></div>
            </section>
            <section class="vf-tk-section">
              <div class="vf-tk-comp-head">
                <h3 class="vf-tk-section-title">Tied Components</h3>
                <button type="button" id="vf-add-comp" class="vf-tk-btn" data-cursor="pointer" data-tooltip="Add a tied-kinematics velocity component">Add Component</button>
              </div>
              <div id="vf-comp-list"></div>
            </section>
          </aside>
          <main class="vf-tk-main">
            <div id="vf-error" class="vf-tk-error" style="display:none;" role="alert"></div>
            <div class="vf-tk-tablist" role="tablist" aria-label="VoigtFit views">
              <button type="button" id="vf-main-tab-fit" class="vf-tk-tab" role="tab" tabindex="0" aria-selected="true" aria-controls="vf-main-pane-fit" data-cursor="pointer" data-vf-main-tab="fit">Fit &amp; Profiles</button>
              <button type="button" id="vf-main-tab-lab" class="vf-tk-tab" role="tab" tabindex="-1" aria-selected="false" aria-controls="vf-main-pane-lab" data-cursor="pointer" data-vf-main-tab="lab" data-tooltip="Runs VoigtFit itself on your 1D absorption spectrum">Your data</button>
            </div>
            <div id="vf-main-pane-fit" role="tabpanel" aria-labelledby="vf-main-tab-fit" style="display:flex;flex-direction:column;gap:12px;">
            <section class="vf-tk-kpis" aria-label="Fit summary metrics">
              <div class="vf-tk-kpi">
                <div class="vf-tk-kpi-label">Reduced &chi;<sup>2</sup><sub>&nu;</sub></div>
                <div id="vf-kpi-chi2" class="vf-tk-kpi-val">--</div>
              </div>
              <div class="vf-tk-kpi">
                <div class="vf-tk-kpi-label">Absorber Class</div>
                <div id="vf-kpi-class" class="vf-tk-kpi-val">--</div>
              </div>
              <div class="vf-tk-kpi">
                <div class="vf-tk-kpi-label">Total log<sub>10</sub> N(H I)</div>
                <div id="vf-kpi-nhi" class="vf-tk-kpi-val">--</div>
              </div>
              <div class="vf-tk-kpi">
                <div class="vf-tk-kpi-label">&Delta;v<sub>90</sub> (km s<sup>-1</sup>)</div>
                <div id="vf-kpi-dv90" class="vf-tk-kpi-val">--</div>
              </div>
              <div class="vf-tk-kpi">
                <div class="vf-tk-kpi-label">LM Convergence</div>
                <div id="vf-kpi-iter" class="vf-tk-kpi-val">--</div>
              </div>
            </section>

            <section class="vf-tk-canvas-card">
              <div class="vf-tk-canvas-header">
                <div class="vf-tk-canvas-title">Multi-Component Velocity Profile &amp; Normalized Residuals</div>
                <div id="vf-line-pills" class="vf-tk-line-pills" aria-label="Transition selector"></div>
              </div>
              <div id="vf-canvas-wrap" class="vf-tk-canvas-wrap">
                <canvas role="img" id="vf-canvas" data-cursor="crosshair" aria-label="Multi-Component Velocity Profile & Normalized Residuals plot"></canvas>
              </div>
            </section>

            <section class="vf-tk-table-wrap" aria-label="Fitted component parameters">
              <table class="vf-tk-table">
                <thead>
                  <tr>
                    <th>Comp</th>
                    <th>v (km s<sup>-1</sup>)</th>
                    <th>z</th>
                    <th>log<sub>10</sub>(T / K)</th>
                    <th>b<sub>turb</sub></th>
                    <th>Ion</th>
                    <th>b<sub>th</sub></th>
                    <th>b<sub>tot</sub></th>
                    <th>f<sub>th</sub></th>
                    <th>log<sub>10</sub> N</th>
                  </tr>
                </thead>
                <tbody id="vf-comp-tbody"></tbody>
              </table>
            </section>

            <section id="vf-upstream-card" class="vf-tk-upstream-card" style="display:none;" aria-label="Native versus upstream Python VoigtFit comparison">
              <div class="vf-tk-comp-head">
                <h3 class="vf-tk-section-title">Native Rust vs Upstream Python VoigtFit</h3>
                <span id="vf-upstream-badge" class="vf-tk-badge bridge-ready"></span>
              </div>
              <div id="vf-upstream-meta" class="vf-tk-upstream-meta"></div>
              <div class="vf-tk-table-wrap">
                <table class="vf-tk-table">
                  <thead>
                    <tr>
                      <th>Comp</th>
                      <th>Ion</th>
                      <th>v Native / Up (&Delta;v)</th>
                      <th>b<sub>tot</sub> Native / Up (&Delta;b)</th>
                      <th>log<sub>10</sub> N Native / Up (&Delta;log N)</th>
                    </tr>
                  </thead>
                  <tbody id="vf-upstream-tbody"></tbody>
                </table>
              </div>
            </section>

            <section class="vf-tk-section">
              <div class="vf-tk-tabs">
                <div class="vf-tk-tablist" role="tablist" aria-label="VoigtFit export formats">
                  <button type="button" id="vf-tab-latex" class="vf-tk-tab" role="tab" tabindex="0" aria-selected="true" aria-controls="vf-export-code" data-cursor="pointer" data-vf-tab="latex">LaTeX Table</button>
                  <button type="button" id="vf-tab-csv" class="vf-tk-tab" role="tab" tabindex="-1" aria-selected="false" aria-controls="vf-export-code" data-cursor="pointer" data-vf-tab="csv">CSV Table</button>
                  <button type="button" id="vf-tab-python" class="vf-tk-tab" role="tab" tabindex="-1" aria-selected="false" aria-controls="vf-export-code" data-cursor="pointer" data-vf-tab="python">run_voigtfit.py</button>
                  <button type="button" id="vf-tab-bibtex" class="vf-tk-tab" role="tab" tabindex="-1" aria-selected="false" aria-controls="vf-export-code" data-cursor="pointer" data-vf-tab="bibtex">BibTeX</button>
                </div>
                <div style="display:flex;gap:6px;">
                  <button type="button" id="vf-copy-export" class="vf-tk-btn" data-cursor="pointer" data-tooltip="Copy current export to clipboard">Copy</button>
                  <button type="button" id="vf-download-export" class="vf-tk-btn" data-cursor="pointer" data-tooltip="Download current export file">Download</button>
                </div>
              </div>
              <pre id="vf-export-code" class="vf-tk-code" role="tabpanel" aria-labelledby="vf-tab-latex"></pre>
            </section>
            </div>
            <div id="vf-main-pane-lab" role="tabpanel" aria-labelledby="vf-main-tab-lab" hidden></div>
          </main>
        </div>
      </div>
    `;

    backdrop.querySelector('#vf-tk-close')?.addEventListener('click', () => this.close());
    backdrop.querySelector('#vf-tk-popout')?.addEventListener('click', () => {
      if (this.opts.onPopOut) {
        this.opts.onPopOut();
      } else {
        workspaceRouter.popOutToolkit('voigtfit');
      }
    });
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop && !this.isPopout) {
        this.close();
      }
    });

    backdrop.querySelector<HTMLSelectElement>('#vf-preset')?.addEventListener('change', (e) => {
      const val = (e.target as HTMLSelectElement).value as VoigtfitPresetId;
      if (val in PRESET_MAP) {
        this.req = defaultVoigtfitRequest(val);
        this.observedSourceLabel = null;
        this.selectedLineIdx = 0;
        this.syncControlsFromRequest();
        void this.runFit();
      }
    });

    backdrop.querySelector('#vf-run-btn')?.addEventListener('click', () => {
      uisfx.play('click');
      this.readInputsIntoRequest();
      void this.runFit();
    });

    backdrop.querySelector('#vf-run-upstream')?.addEventListener('click', () => {
      uisfx.play('click');
      this.readInputsIntoRequest();
      void this.runFit(true);
    });

    backdrop.querySelector('#vf-install-env')?.addEventListener('click', () => {
      uisfx.play('click');
      void this.installManagedEnv();
    });

    const uploadInput = backdrop.querySelector<HTMLInputElement>('#vf-upload-input');
    backdrop.querySelector('#vf-upload-btn')?.addEventListener('click', () => {
      uploadInput?.click();
    });
    uploadInput?.addEventListener('change', () => {
      const file = uploadInput.files?.[0];
      if (file) {
        void this.handleObservedFileUpload(file);
        uploadInput.value = '';
      }
    });
    backdrop.querySelector('#vf-clear-obs')?.addEventListener('click', () => {
      delete this.req.observed_lines;
      this.observedSourceLabel = null;
      this.syncObservedStatus();
      void this.runFit();
    });

    backdrop.querySelector('#vf-add-comp')?.addEventListener('click', () => {
      if (this.req.components.length >= 12) return;
      this.readInputsIntoRequest();
      const ref = this.req.components[this.req.components.length - 1];
      const nextIons: Record<string, number> = {};
      for (const [k, v] of Object.entries(ref.log_n_by_ion)) {
        nextIons[k] = Number(Math.max(11.0, v - 0.4).toFixed(2));
      }
      this.req.components.push({
        v_kms: Number((ref.v_kms + 35).toFixed(1)),
        log_t_k: ref.log_t_k,
        b_turb_kms: ref.b_turb_kms,
        log_n_by_ion: nextIons,
        tie_kinematics: true,
      });
      this.req.preset_id = 'custom';
      this.syncControlsFromRequest();
      void this.runFit();
    });

    backdrop.querySelectorAll<HTMLButtonElement>('[data-vf-main-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tab = btn.dataset.vfMainTab as MainTab | undefined;
        if (tab) this.setMainTab(tab);
      });
    });

    backdrop.querySelectorAll<HTMLButtonElement>('[data-vf-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tab = btn.dataset.vfTab as ExportTab;
        if (!tab) return;
        if (this.activeMainTab !== 'fit') {
          this.setMainTab('fit');
        }
        this.exportTab = tab;
        syncRovingTablistState(Array.from(backdrop.querySelectorAll<HTMLButtonElement>('[data-vf-tab]')), (b) => b.dataset.vfTab === tab);
        backdrop.querySelector<HTMLElement>('#vf-export-code')?.setAttribute('aria-labelledby', `vf-tab-${tab}`);
        this.renderExportPane();
      });
    });

    backdrop.querySelector('#vf-copy-export')?.addEventListener('click', () => {
      const text = this.currentExportText();
      if (!text) return;
      void navigator.clipboard?.writeText(text);
      this.opts.onNotify?.('VoigtFit export copied', this.currentExportFilename());
    });

    backdrop.querySelector('#vf-download-export')?.addEventListener('click', () => {
      const text = this.currentExportText();
      if (!text) return;
      const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
      triggerBlobDownload(blob, this.currentExportFilename());
    });

    const wrap = backdrop.querySelector<HTMLDivElement>('#vf-canvas-wrap');
    if (wrap) {
      this.resizeObserver = observeElementResize(wrap, () => {
        if (this.isOpen && this.lastResult && this.activeMainTab !== 'lab') {
          this.renderCanvas();
        }
      });
    }

    this.keydownHandler = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented && this.isOpen && !this.isPopout) {
        consumeEscapeEvent(e);
        this.close();
      }
    };
    window.addEventListener('keydown', this.keydownHandler);
    return backdrop;
  }

  private syncControlsFromRequest(): void {
    const setVal = (sel: string, v: string) => {
      const el = this.q<HTMLInputElement | HTMLSelectElement>(sel);
      if (el) el.value = v;
    };
    setVal('#vf-preset', this.req.preset_id);
    setVal('#vf-z-sys', String(this.req.z_sys));
    setVal('#vf-res', String(this.req.resolving_power));
    setVal('#vf-snr', String(this.req.snr));
    setVal('#vf-vhalf', String(this.req.v_half_kms));
    setVal('#vf-lsf', this.req.lsf_mode);

    const lmChk = this.q<HTMLInputElement>('#vf-run-lm');
    if (lmChk) lmChk.checked = this.req.run_lm_fit;
    const tChk = this.q<HTMLInputElement>('#vf-fit-temp');
    if (tChk) tChk.checked = this.req.fit_temperature;

    this.syncObservedStatus();
    this.renderLinePicker();
    this.renderComponentEditors();
  }

  private syncObservedStatus(): void {
    const status = this.q<HTMLDivElement>('#vf-obs-status');
    const clearBtn = this.q<HTMLButtonElement>('#vf-clear-obs');
    const obsCount = this.req.observed_lines?.length ?? 0;
    if (status) {
      status.textContent =
        obsCount > 0
          ? `Observed: ${this.observedSourceLabel ?? 'spectrum'} (${obsCount} line${obsCount === 1 ? '' : 's'})`
          : 'Mock spectrum (seeded)';
    }
    if (clearBtn) {
      clearBtn.style.display = obsCount > 0 ? 'inline-flex' : 'none';
    }
  }

  private renderLinePicker(): void {
    const picker = this.q<HTMLDivElement>('#vf-line-picker');
    if (!picker) return;
    const selected = new Set(this.req.line_tags.map((t) => t.toLowerCase()));
    picker.innerHTML = this.supportedLines
      .map((l) => {
        const active = selected.has(l.line_tag.toLowerCase());
        return `<button type="button" class="vf-tk-line-chip" data-cursor="pointer" aria-pressed="${active ? 'true' : 'false'}" data-vf-pick="${escapeHtml(l.line_tag)}" data-tooltip="${escapeHtml(l.label)} (${l.lambda_rest_a.toFixed(2)} A, f=${l.f_osc})">${escapeHtml(l.line_tag.replace('_', ' '))}</button>`;
      })
      .join('');
    picker.querySelectorAll<HTMLButtonElement>('[data-vf-pick]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tag = btn.dataset.vfPick;
        if (!tag) return;
        this.toggleLineTag(tag);
      });
    });
  }

  private toggleLineTag(tag: string): void {
    this.readInputsIntoRequest();
    const idx = this.req.line_tags.findIndex((t) => t.toLowerCase() === tag.toLowerCase());
    if (idx >= 0) {
      if (this.req.line_tags.length <= 1) return;
      this.req.line_tags.splice(idx, 1);
      if (this.req.observed_lines) {
        this.req.observed_lines = this.req.observed_lines.filter(
          (o) => o.line_tag.toLowerCase() !== tag.toLowerCase(),
        );
        if (this.req.observed_lines.length === 0) {
          delete this.req.observed_lines;
          this.observedSourceLabel = null;
        }
      }
    } else {
      if (this.req.line_tags.length >= 10) return;
      this.req.line_tags.push(tag);
      // Adding a line invalidates partial observed_lines unless all tags are covered
      if (this.req.observed_lines && this.req.observed_lines.length > 0) {
        delete this.req.observed_lines;
        this.observedSourceLabel = null;
      }
    }
    // Sync component log_n_by_ion keys with active ions from selected line_tags
    const specByTag = new Map(this.supportedLines.map((l) => [l.line_tag.toLowerCase(), l]));
    const activeIons = new Set<string>();
    for (const t of this.req.line_tags) {
      const spec = specByTag.get(t.toLowerCase());
      if (spec) activeIons.add(spec.ion);
    }
    for (const comp of this.req.components) {
      for (const ion of activeIons) {
        if (!(ion in comp.log_n_by_ion)) {
          comp.log_n_by_ion[ion] = ion === 'HI' ? 14.5 : 13.5;
        }
      }
      for (const existing of Object.keys(comp.log_n_by_ion)) {
        if (!activeIons.has(existing)) {
          delete comp.log_n_by_ion[existing];
        }
      }
    }
    this.req.preset_id = 'custom';
    this.selectedLineIdx = 0;
    this.syncControlsFromRequest();
    void this.runFit();
  }

  private async handleObservedFileUpload(file: File): Promise<void> {
    this.readInputsIntoRequest();
    const errBox = this.q<HTMLDivElement>('#vf-error');
    if (errBox) errBox.style.display = 'none';
    try {
      const lower = file.name.toLowerCase();
      let parsed: { observed: VoigtfitObservedLine[]; matchedTags: string[]; isWavelength: boolean };
      if (lower.endsWith('.fits') || lower.endsWith('.fit') || lower.endsWith('.fits.gz')) {
        const buf = await file.arrayBuffer();
        const bytes = new Uint8Array(buf);
        let bin = '';
        for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
        const res = await fetch(`${API_BASE}/api/voigt/parse-spectrum`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            filename: file.name,
            fits_base64: btoa(bin),
            redshift: this.req.z_sys,
          }),
        });
        const payload = await res.json();
        if (!res.ok) {
          throw new Error(String(payload?.error ?? `FITS import failed (${res.status})`));
        }
        const axis: number[] = Array.isArray(payload.wavelength_a)
          ? payload.wavelength_a
          : Array.isArray(payload.vel_kms)
            ? payload.vel_kms
            : [];
        const flux: number[] = Array.isArray(payload.flux_norm)
          ? payload.flux_norm
          : Array.isArray(payload.flux_raw)
            ? payload.flux_raw
            : [];
        const err: number[] = Array.isArray(payload.flux_err) ? payload.flux_err : [];
        parsed = buildVoigtfitObservedLinesFromArrays(
          axis,
          flux,
          err,
          this.req.line_tags,
          this.supportedLines,
          this.req.z_sys,
          this.req.v_half_kms,
        );
      } else {
        const text = await file.text();
        parsed = parseVoigtfitObservedLines(
          text,
          this.req.line_tags,
          this.supportedLines,
          this.req.z_sys,
          this.req.v_half_kms,
        );
      }
      if (parsed.observed.length === 0) {
        throw new Error(
          `No selected transitions matched ${file.name} at z_sys = ${this.req.z_sys}. Check redshift or transition selection.`,
        );
      }
      // Restrict line_tags and component ions to matched transitions so observed_lines covers all line_tags
      this.req.line_tags = parsed.matchedTags;
      this.req.observed_lines = parsed.observed;
      const specByTag = new Map(this.supportedLines.map((l) => [l.line_tag.toLowerCase(), l]));
      const activeIons = new Set<string>();
      for (const t of this.req.line_tags) {
        const spec = specByTag.get(t.toLowerCase());
        if (spec) activeIons.add(spec.ion);
      }
      for (const comp of this.req.components) {
        for (const ion of activeIons) {
          if (!(ion in comp.log_n_by_ion)) comp.log_n_by_ion[ion] = ion === 'HI' ? 14.5 : 13.5;
        }
        for (const existing of Object.keys(comp.log_n_by_ion)) {
          if (!activeIons.has(existing)) delete comp.log_n_by_ion[existing];
        }
      }
      this.req.preset_id = 'custom';
      this.observedSourceLabel = file.name;
      this.selectedLineIdx = 0;
      this.syncControlsFromRequest();
      void this.runFit();
    } catch (err) {
      if (errBox) {
        errBox.textContent = `Spectrum upload failed: ${(err as Error)?.message ?? 'parse error'}`;
        errBox.style.display = 'block';
      }
    }
  }

  private renderComponentEditors(): void {
    const list = this.q<HTMLDivElement>('#vf-comp-list');
    if (!list) return;
    list.innerHTML = this.req.components
      .map((c, idx) => {
        const ionInputs = Object.entries(c.log_n_by_ion)
          .map(
            ([ion, val], ionIdx) => `
            <div class="vf-tk-field">
              <label for="vf-comp-${idx}-ion-${ionIdx}">log<sub>10</sub> N(${escapeHtml(ion)})</label>
              <input id="vf-comp-${idx}-ion-${ionIdx}" class="vf-tk-input" type="number" min="8" max="23.5" step="any" data-vf-comp="${idx}" data-vf-ion="${escapeHtml(ion)}" value="${val}" aria-label="Component ${idx + 1} log10 column density for ${escapeHtml(ion)}" />
            </div>`,
          )
          .join('');
        return `
          <div class="vf-tk-comp-card">
            <div class="vf-tk-comp-head">
              <span>Component ${idx + 1}</span>
              ${this.req.components.length > 1 ? `<button type="button" class="vf-tk-btn" data-cursor="pointer" data-vf-del="${idx}" data-tooltip="Remove component ${idx + 1}">Remove</button>` : ''}
            </div>
            <div class="vf-tk-grid2">
              <div class="vf-tk-field">
                <label for="vf-comp-${idx}-v">v (km s<sup>-1</sup>)</label>
                <input id="vf-comp-${idx}-v" class="vf-tk-input" type="number" min="-5000" max="5000" step="any" data-vf-comp="${idx}" data-vf-field="v_kms" value="${c.v_kms}" aria-label="Component ${idx + 1} velocity in km/s" />
              </div>
              <div class="vf-tk-field">
                <label for="vf-comp-${idx}-bturb">b<sub>turb</sub> (km s<sup>-1</sup>)</label>
                <input id="vf-comp-${idx}-bturb" class="vf-tk-input" type="number" min="0.5" max="150" step="any" data-vf-comp="${idx}" data-vf-field="b_turb_kms" value="${c.b_turb_kms}" aria-label="Component ${idx + 1} turbulent Doppler parameter b_turb" />
              </div>
              <div class="vf-tk-field">
                <label for="vf-comp-${idx}-logt">log<sub>10</sub>(T / K)</label>
                <input id="vf-comp-${idx}-logt" class="vf-tk-input" type="number" min="2" max="7" step="any" data-vf-comp="${idx}" data-vf-field="log_t_k" value="${c.log_t_k}" aria-label="Component ${idx + 1} log10 temperature" />
              </div>
              ${ionInputs}
            </div>
          </div>`;
      })
      .join('');

    list.querySelectorAll<HTMLButtonElement>('[data-vf-del]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.vfDel);
        if (Number.isInteger(idx) && this.req.components.length > 1) {
          this.readInputsIntoRequest();
          this.req.components.splice(idx, 1);
          this.req.preset_id = 'custom';
          this.syncControlsFromRequest();
          void this.runFit();
        }
      });
    });
  }

  private readNum(id: string, fallback: number): number {
    const raw = this.q<HTMLInputElement>(id)?.value.trim();
    if (!raw) return fallback;
    const parsed = Number(raw);
    return Number.isFinite(parsed) ? parsed : fallback;
  }

  private readInputsIntoRequest(): void {
    this.req.z_sys = this.readNum('#vf-z-sys', this.req.z_sys);
    this.req.resolving_power = this.readNum('#vf-res', this.req.resolving_power);
    this.req.snr = this.readNum('#vf-snr', this.req.snr);
    this.req.v_half_kms = this.readNum('#vf-vhalf', this.req.v_half_kms);

    const lsfEl = this.q<HTMLSelectElement>('#vf-lsf');
    if (lsfEl) this.req.lsf_mode = lsfEl.value as VoigtfitLsfMode;

    const lmChk = this.q<HTMLInputElement>('#vf-run-lm');
    if (lmChk) this.req.run_lm_fit = lmChk.checked;
    const tChk = this.q<HTMLInputElement>('#vf-fit-temp');
    if (tChk) this.req.fit_temperature = tChk.checked;

    const list = this.q<HTMLDivElement>('#vf-comp-list');
    if (list) {
      list.querySelectorAll<HTMLInputElement>('input[data-vf-comp]').forEach((inp) => {
        const idx = Number(inp.dataset.vfComp);
        const comp = this.req.components[idx];
        if (!comp) return;
        const raw = inp.value.trim();
        if (!raw) return;
        const v = Number(raw);
        if (!Number.isFinite(v)) return;
        if (inp.dataset.vfField === 'v_kms') comp.v_kms = v;
        else if (inp.dataset.vfField === 'b_turb_kms') comp.b_turb_kms = v;
        else if (inp.dataset.vfField === 'log_t_k') comp.log_t_k = v;
        else if (inp.dataset.vfIon) comp.log_n_by_ion[inp.dataset.vfIon] = v;
      });
    }
  }

  private async fetchBridgeStatus(): Promise<void> {
    if (this.statusController) this.statusController.abort();
    const ctrl = new AbortController();
    this.statusController = ctrl;
    const gen = ++this.statusRequestGen;

    try {
      const res = await fetch(`${API_BASE}/api/toolkits/voigtfit/status`, { signal: ctrl.signal });
      if (!res.ok) return;
      const data = (await res.json()) as VoigtfitBridgeStatus;
      if (gen !== this.statusRequestGen) return;
      this.pythonVoigtfitAvailable = Boolean(data.python_voigtfit_available);
      this.pythonVoigtfitVersion = data.python_voigtfit_version ?? null;
      const upBtn = this.q<HTMLButtonElement>('#vf-run-upstream');
      if (upBtn) {
        upBtn.disabled = !this.pythonVoigtfitAvailable;
        upBtn.setAttribute(
          'data-tooltip',
          this.pythonVoigtfitAvailable
            ? `Run local Python VoigtFit ${data.python_voigtfit_version ?? ''} on the exact same data and compare`
            : 'Python VoigtFit is not detected locally (install managed cgm env via uv or pip install VoigtFit)',
        );
      }
      this.renderBridgeBadge();
    } catch {
      // Aborted or offline
    }
  }

  private renderBridgeBadge(): void {
    const badge = this.q<HTMLSpanElement>('#vf-tk-bridge-badge');
    const installBtn = this.q<HTMLButtonElement>('#vf-install-env');
    const prov = formatEngineProvenance({
      toolkitName: 'VoigtFit',
      packageLabel: 'VoigtFit',
      envGroup: 'cgm',
      activeMode: this.activeEngineMode,
      upstreamInstalled: this.pythonVoigtfitAvailable,
      upstreamVersion:
        this.lastResult?.upstream_comparison?.python_voigtfit_version ?? this.pythonVoigtfitVersion,
    });
    if (badge) {
      badge.classList.toggle('bridge-ready', prov.isUpstream || prov.upstreamInstalled);
      badge.textContent = prov.badgeText;
      badge.setAttribute('data-tooltip', prov.tooltip);
    }
    if (installBtn) {
      installBtn.style.display = prov.installVisible ? 'inline-flex' : 'none';
      installBtn.textContent = prov.installLabel;
    }
  }

  private async installManagedEnv(): Promise<void> {
    if (this.installBusy) return;
    this.installBusy = true;
    const installBtn = this.q<HTMLButtonElement>('#vf-install-env');
    const badge = this.q<HTMLSpanElement>('#vf-tk-bridge-badge');
    const errBox = this.q<HTMLDivElement>('#vf-error');
    if (installBtn) installBtn.disabled = true;
    if (errBox) errBox.style.display = 'none';
    const res = await triggerToolkitEnvInstall({
      envGroup: 'cgm',
      onProgress: (txt) => {
        if (badge) badge.textContent = `Installing cgm: ${txt.slice(0, 48)}`;
      },
    });
    this.installBusy = false;
    if (installBtn) installBtn.disabled = false;
    if (res.ok) {
      await this.fetchBridgeStatus();
    } else {
      if (errBox) {
        errBox.textContent = `Managed cgm env install failed: ${res.error ?? 'Unknown error'}`;
        errBox.style.display = 'block';
      }
      this.renderBridgeBadge();
    }
  }

  private renderColdSkeletons(): void {
    const pills = this.q<HTMLDivElement>('#vf-line-pills');
    if (pills) {
      pills.innerHTML = renderSkeletonLines({
        label: 'Loading VoigtFit transition velocity profiles',
        widths: [100],
        compact: true,
      });
    }
    const tbody = this.q<HTMLTableSectionElement>('#vf-comp-tbody');
    if (tbody) {
      tbody.innerHTML = `<tr><td colspan="10">${renderSkeletonCardStack({
        label: 'Loading VoigtFit tied-component parameters',
        cards: [
          { titleWidth: 42, lineWidths: [84, 66], compact: true },
          { titleWidth: 36, lineWidths: [76, 58], compact: true },
        ],
      })}</td></tr>`;
    }
    const exportPre = this.q<HTMLPreElement>('#vf-export-code');
    if (exportPre) {
      exportPre.innerHTML = renderSkeletonLines({
        label: 'Loading VoigtFit LaTeX and Python export deck',
        widths: [56, 86, 72, 64],
        includeTitle: true,
        compact: true,
      });
    }
  }

  private clearColdSkeletons(): void {
    const pills = this.q<HTMLDivElement>('#vf-line-pills');
    if (pills) pills.innerHTML = '';
    const tbody = this.q<HTMLTableSectionElement>('#vf-comp-tbody');
    if (tbody) {
      tbody.innerHTML = '<tr><td colspan="10">VoigtFit component table unavailable.</td></tr>';
    }
    const exportPre = this.q<HTMLPreElement>('#vf-export-code');
    if (exportPre) {
      exportPre.textContent = 'VoigtFit export unavailable.';
    }
  }

  private async runFit(withUpstream = false): Promise<void> {
    if (this.runController) this.runController.abort();
    const ctrl = new AbortController();
    this.runController = ctrl;
    const gen = ++this.runRequestGen;

    const errBox = this.q<HTMLDivElement>('#vf-error');
    // The fit on screen belongs to the last run that worked, not to settings that were refused.
    const showError = (message: string) => {
      this.q('.vf-tk-main')?.classList.toggle('is-out-of-date', Boolean(message));
      if (!errBox) return;
      errBox.textContent = message;
      errBox.style.display = message ? 'block' : 'none';
    };
    const rangeError = labInputRangeError(this.q('.vf-tk-sidebar'));
    showError(rangeError ?? '');
    if (rangeError) return;
    const upBtn = this.q<HTMLButtonElement>('#vf-run-upstream');
    if (withUpstream && upBtn) {
      upBtn.disabled = true;
      upBtn.textContent = 'Running Python VoigtFit...';
    }
    if (!this.lastResult) {
      this.renderColdSkeletons();
    }

    try {
      const endpoint = withUpstream
        ? `${API_BASE}/api/toolkits/voigtfit/upstream`
        : `${API_BASE}/api/toolkits/voigtfit/run`;
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(this.req),
        signal: ctrl.signal,
      });
      const payload = await res.json();
      if (gen !== this.runRequestGen) return;
      if (!res.ok) {
        showError(String(payload?.error ?? `VoigtFit request failed (${res.status})`));
        if (!this.lastResult) {
          this.clearColdSkeletons();
        }
        return;
      }
      this.lastResult = payload as VoigtfitToolkitResult;
      this.activeEngineMode = engineModeOf(payload);
      this.renderBridgeBadge();
      if (Array.isArray(this.lastResult.supported_lines) && this.lastResult.supported_lines.length > 0) {
        this.supportedLines = this.lastResult.supported_lines;
        this.renderLinePicker();
      }
      if (this.selectedLineIdx >= this.lastResult.lines.length) {
        this.selectedLineIdx = 0;
      }
      this.renderResult();
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') return;
      showError(`VoigtFit error: ${(err as Error)?.message ?? 'network failure'}`);
      if (!this.lastResult) {
        this.clearColdSkeletons();
      }
    } finally {
      if (withUpstream && upBtn && gen === this.runRequestGen) {
        upBtn.disabled = !this.pythonVoigtfitAvailable;
        upBtn.textContent = 'Compare Upstream VoigtFit';
      }
    }
  }

  private renderResult(): void {
    const res = this.lastResult;
    if (!res) return;

    const setText = (sel: string, text: string) => {
      const el = this.q<HTMLElement>(sel);
      if (el) el.textContent = text;
    };

    setText('#vf-kpi-chi2', fmtFinite(res.summary.reduced_chi2, 3));
    setText('#vf-kpi-class', res.summary.absorber_class);
    const nhi = res.summary.total_log_n_by_ion.HI;
    setText('#vf-kpi-nhi', typeof nhi === 'number' ? fmtFinite(nhi, 2) : 'N/A');
    setText('#vf-kpi-dv90', fmtFinite(res.summary.delta_v90_kms, 1));
    const dv90El = this.q<HTMLElement>('#vf-kpi-dv90');
    if (dv90El) {
      const tag = res.summary.delta_v90_line ?? '';
      const note = res.summary.delta_v90_pw97 ? '' : ' (no low-ion line has 0.1 \u2264 F_min \u2264 0.6)';
      if (tag) dv90El.setAttribute('data-tooltip', `Measured on ${tag.replace('_', ' ')}${note}`);
      else dv90El.removeAttribute('data-tooltip');
    }
    setText(
      '#vf-kpi-iter',
      res.summary.iterations === 0 && !res.summary.converged
        ? 'No fit (0 iter)'
        : res.summary.converged
          ? `${res.summary.iterations} ${engineModeOf(res) === 'upstream' ? 'evaluations' : 'iter'}`
          : res.summary.termination === 'stalled'
            ? `Stalled (${res.summary.iterations})`
            : `Max (${res.summary.iterations})`,
    );

    const pills = this.q<HTMLDivElement>('#vf-line-pills');
    if (pills) {
      pills.innerHTML = res.lines
        .map(
          (l, idx) =>
            `<button type="button" class="vf-tk-line-pill" data-cursor="pointer" aria-pressed="${idx === this.selectedLineIdx ? 'true' : 'false'}" data-vf-line="${idx}">${escapeHtml(l.label)}</button>`,
        )
        .join('');
      pills.querySelectorAll<HTMLButtonElement>('[data-vf-line]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const idx = Number(btn.dataset.vfLine);
          if (Number.isInteger(idx)) {
            this.selectedLineIdx = idx;
            pills.querySelectorAll<HTMLButtonElement>('[data-vf-line]').forEach((b) => {
              b.setAttribute('aria-pressed', Number(b.dataset.vfLine) === idx ? 'true' : 'false');
            });
            this.renderCanvas();
          }
        });
      });
    }

    const tbody = this.q<HTMLTableSectionElement>('#vf-comp-tbody');
    if (tbody) {
      const rows: string[] = [];
      // A value on its fit bound or held fixed has no error bar.
      const pm = (c: VoigtfitComponentResult, name: string, val: number, err: number, fixed = false): string => {
        if (fixed) return `${fmtFinite(val, 2)} <span class="vf-tk-flag" data-tooltip="Held fixed, not fitted">fixed</span>`;
        if (c.at_bound?.includes(name)) {
          return `${fmtFinite(val, 2)} <span class="vf-tk-flag" data-tooltip="At the fit bound: a limit, not a measurement">bound</span>`;
        }
        return `${fmtFinite(val, 2)} &plusmn; ${fmtFinite(err, 2)}`;
      };
      for (const c of res.components) {
        for (const ion of c.ions) {
          rows.push(`
            <tr>
              <td>C${c.index + 1}</td>
              <td>${pm(c, 'v_kms', c.v_kms, c.v_err_kms)}</td>
              <td>${fmtFinite(c.z_comp, 6)}</td>
              <td>${pm(c, 'log_t_k', c.log_t_k, c.log_t_err_k, c.log_t_fixed === true)}</td>
              <td>${pm(c, 'b_turb_kms', c.b_turb_kms, c.b_turb_err_kms)}</td>
              <td>${escapeHtml(ion.ion)}</td>
              <td>${fmtFinite(ion.b_thermal_kms, 2)}</td>
              <td>${fmtFinite(ion.b_total_kms, 2)}</td>
              <td>${Math.round(ion.thermal_fraction * 100)}%</td>
              <td>${pm(c, `log_n_${ion.ion}`, ion.log_n, ion.log_n_err)}</td>
            </tr>`);
        }
      }
      tbody.innerHTML = rows.join('');
    }

    const upCard = this.q<HTMLElement>('#vf-upstream-card');
    if (upCard) {
      const cmp = res.upstream_comparison;
      if (!cmp) {
        upCard.style.display = 'none';
      } else {
        upCard.style.display = 'flex';
        setText('#vf-upstream-badge', `VoigtFit ${cmp.python_voigtfit_version} (${cmp.runtime_ms} ms)`);
        const meta = this.q<HTMLDivElement>('#vf-upstream-meta');
        if (meta) {
          meta.innerHTML = [
            `<span>&chi;<sup>2</sup><sub>&nu;</sub>: Native ${fmtFinite(cmp.native_reduced_chi2, 3)} / Upstream ${fmtFinite(cmp.upstream_reduced_chi2, 3)} (dof ${cmp.upstream_dof})</span>`,
            `<span>max |&Delta;v| = ${fmtFinite(cmp.max_abs_delta_v_kms, 3)} km s<sup>-1</sup></span>`,
            `<span>max |&Delta;b| = ${fmtFinite(cmp.max_abs_delta_b_kms, 3)} km s<sup>-1</sup></span>`,
            `<span>max |&Delta;log N| = ${fmtFinite(cmp.max_abs_delta_log_n, 4)} dex</span>`,
          ].join('');
        }
        const upBody = this.q<HTMLTableSectionElement>('#vf-upstream-tbody');
        if (upBody) {
          upBody.innerHTML = cmp.rows
            .map(
              (r) => `
              <tr>
                <td>C${r.component_index + 1}</td>
                <td>${escapeHtml(r.ion)}</td>
                <td>${fmtFinite(r.native_v_kms, 2)} / ${fmtFinite(r.upstream_v_kms, 2)} (${fmtFinite(r.delta_v_kms, 2)})</td>
                <td>${fmtFinite(r.native_b_total_kms, 2)} / ${fmtFinite(r.upstream_b_total_kms, 2)} (${fmtFinite(r.delta_b_kms, 2)})</td>
                <td>${fmtFinite(r.native_log_n, 3)} / ${fmtFinite(r.upstream_log_n, 3)} (${fmtFinite(r.delta_log_n, 4)})</td>
              </tr>`,
            )
            .join('');
        }
      }
    }

    this.renderExportPane();
    this.renderCanvas();
  }

  private currentExportText(): string {
    if (!this.lastResult) return '';
    if (this.exportTab === 'latex') return this.lastResult.latex_table;
    if (this.exportTab === 'csv') return this.lastResult.csv_table;
    if (this.exportTab === 'python') return this.lastResult.run_voigtfit_py;
    return this.lastResult.bibtex;
  }

  private currentExportFilename(): string {
    if (this.exportTab === 'latex') return 'voigtfit_table.tex';
    if (this.exportTab === 'csv') return 'voigtfit_components.csv';
    if (this.exportTab === 'python') return 'run_voigtfit.py';
    return 'voigtfit.bib';
  }

  private renderExportPane(): void {
    const pre = this.q<HTMLPreElement>('#vf-export-code');
    if (pre) {
      pre.textContent = this.currentExportText();
    }
  }

  private renderCanvas(): void {
    const canvas = this.q<HTMLCanvasElement>('#vf-canvas');
    const res = this.lastResult;
    if (!canvas || !res || res.lines.length === 0 || this.activeMainTab === 'lab') return;

    const line = res.lines[this.selectedLineIdx] ?? res.lines[0];
    const setup = prepareHiDpiCanvas(canvas, { minSize: 40 });
    if (!setup) return;
    const { ctx, w, h } = setup;

    const isLight = document.documentElement.getAttribute('data-theme') === 'light';
    const bg = isLight ? '#ffffff' : '#090f1f';
    const grid = isLight ? 'rgba(15, 23, 42, 0.10)' : 'rgba(148, 163, 184, 0.14)';
    const axis = isLight ? '#334155' : '#94a3b8';
    const text = isLight ? '#0f172a' : '#e2e8f0';
    const obsColor = isLight ? '#475569' : '#cbd5e1';
    const modelColor = isLight ? '#0284c7' : '#38bdf8';
    const residColor = isLight ? '#7c3aed' : '#c084fc';
    const compColors = isLight ? COMP_COLORS_LIGHT : COMP_COLORS_DARK;

    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    const padL = 56;
    const padR = 18;
    const padT = 26;
    const padB = 34;
    const gap = 14;
    const plotW = Math.max(40, w - padL - padR);
    const totalPlotH = Math.max(60, h - padT - padB - gap);
    const topH = Math.round(totalPlotH * 0.68);
    const botY = padT + topH + gap;
    const botH = totalPlotH - topH;

    const vMin = line.vel_kms[0] ?? -200;
    const vMax = line.vel_kms[line.vel_kms.length - 1] ?? 200;
    const vSpan = Math.max(1e-3, vMax - vMin);
    const xOf = (v: number) => padL + ((v - vMin) / vSpan) * plotW;
    const yFlux = (f: number) => padT + (1 - (f + 0.1) / 1.3) * topH;
    const yRes = (r: number) => botY + (1 - (r + 4) / 8) * botH;

    // Grid lines
    ctx.strokeStyle = grid;
    ctx.lineWidth = 1;
    for (const fTick of [0, 0.5, 1.0]) {
      const y = yFlux(fTick);
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + plotW, y);
      ctx.stroke();
    }
    for (const rTick of [-3, 0, 3]) {
      const y = yRes(rTick);
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + plotW, y);
      ctx.stroke();
    }

    // Individual component profiles (dashed)
    ctx.save();
    ctx.setLineDash([4, 3]);
    ctx.lineWidth = 1.25;
    line.component_fluxes.forEach((cf, idx) => {
      ctx.strokeStyle = compColors[idx % compColors.length];
      ctx.beginPath();
      for (let i = 0; i < line.vel_kms.length; i++) {
        const x = xOf(line.vel_kms[i]);
        const y = yFlux(cf[i]);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    });
    ctx.restore();

    // Observed spectrum (stepped). The mock noise is unclipped, so at low S/N pixels reach past
    // the flux axis; clamp for display only, as the residuals are, to keep them out of the title.
    ctx.strokeStyle = obsColor;
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    for (let i = 0; i < line.vel_kms.length; i++) {
      const x = xOf(line.vel_kms[i]);
      const y = yFlux(Math.max(-0.1, Math.min(1.2, line.obs_flux[i])));
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();

    // Combined Voigt model
    ctx.strokeStyle = modelColor;
    ctx.lineWidth = 2.1;
    ctx.beginPath();
    for (let i = 0; i < line.vel_kms.length; i++) {
      const x = xOf(line.vel_kms[i]);
      const y = yFlux(line.model_flux[i]);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();

    // Component velocity tick marks at top
    res.components.forEach((c, idx) => {
      const x = xOf(c.v_kms);
      if (x >= padL && x <= padL + plotW) {
        ctx.strokeStyle = compColors[idx % compColors.length];
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.moveTo(x, padT + 2);
        ctx.lineTo(x, padT + 12);
        ctx.stroke();
      }
    });

    // Residuals
    ctx.strokeStyle = residColor;
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    for (let i = 0; i < line.vel_kms.length; i++) {
      const x = xOf(line.vel_kms[i]);
      const rClamped = Math.max(-4, Math.min(4, line.residuals_sigma[i]));
      const y = yRes(rClamped);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();

    // Frame borders
    ctx.strokeStyle = axis;
    ctx.lineWidth = 1;
    ctx.strokeRect(padL, padT, plotW, topH);
    ctx.strokeRect(padL, botY, plotW, botH);

    // Axis labels (Unicode typography, zero raw LaTeX)
    ctx.fillStyle = text;
    ctx.font = `600 11px ${UI_SANS}`;
    ctx.textAlign = 'left';
    const lsfTag = line.used_cos_lsf ? 'COS LSF' : `R = ${Math.round(res.resolving_power)}`;
    drawMathText(
      ctx,
      `${line.label}   W_{r} = ${fmtFinite(line.ew_rest_ma, 1)} m\u00c5   \u03c7^{2}_{\u03bd} = ${fmtFinite(line.reduced_chi2, 2)}   ${lsfTag}`,
      padL,
      16,
    );

    ctx.fillStyle = axis;
    ctx.font = `10px ${UI_SANS}`;
    ctx.textAlign = 'right';
    for (const fTick of [0, 0.5, 1.0]) {
      ctx.fillText(fTick.toFixed(1), padL - 6, yFlux(fTick) + 3);
    }
    for (const rTick of [-3, 0, 3]) {
      const lbl = rTick < 0 ? `\u2212${Math.abs(rTick)}\u03c3` : `${rTick}\u03c3`;
      ctx.fillText(lbl, padL - 6, yRes(rTick) + 3);
    }

    // X ticks
    ctx.textAlign = 'center';
    for (let k = 0; k <= 4; k++) {
      const vTick = vMin + (k / 4) * vSpan;
      const x = xOf(vTick);
      ctx.fillText(fmtFinite(vTick, 0), x, botY + botH + 14);
    }
    ctx.fillStyle = text;
    ctx.fillText('Velocity Offset v (km s\u207b\u00b9)', padL + plotW / 2, h - 6);
  }
}
