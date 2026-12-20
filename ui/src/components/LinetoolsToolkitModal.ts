import { triggerBlobDownload } from '../lib/exportUtils';
import { consumeEscapeEvent } from '../lib/modalOverlayGuard';
import { API_BASE } from '../api/client';
import { getToolkitGlassIcon } from '../icons/toolkitGlassIcons';
import { workspaceRouter } from '../state/workspaceRouter';
import { observeElementResize, prepareHiDpiCanvas } from '../utils/canvasHiDpi';
import { escapeHtml } from '../utils/mathFormat';
import { uisfx } from '../utils/uisfx';
import { UI_SANS } from '../utils/typography';

import { fmtSciExp as fmtSci } from '../utils/safeFormat';
import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { bindRovingTablist } from '../lib/rovingTablist';
import { LabView } from './LabView';
import { renderSkeletonCardStack, renderSkeletonLines } from '../lib/skeletonMarkup';
import {
  Wave3dRealToolsBar,
  type UploadedDatasetInspection,
  type UpstreamRunResponse,
} from '../lib/wave3dRealTools';
import { joinInlineParts } from '../lib/inlineParts';
export { fmtSci };

export interface ObservedSpectrum1D {
  wavelength_obs_a: number[];
  flux: number[];
  error: number[];
}
export interface AtomicTransition {
  id: string;
  ion: string;
  ion_key: string;
  lambda_rest_a: number;
  f_osc: number;
  gamma_s_inv: number;
  ip_ev: number;
  phase: 'neutral' | 'low' | 'intermediate' | 'high' | string;
  source: string;
  doublet_partner: string | null;
}

export interface VelocitySlicePixel {
  v_kms: number;
  lambda_obs_a: number;
  flux: number;
  error: number;
  tau_a: number;
  n_a_v: number;
  sigma_n_a_v: number;
  in_window: boolean;
  saturated: boolean;
}

export interface TransitionAnalysis {
  transition: AtomicTransition;
  lambda_obs_center_a: number;
  ew_rest_ma: number;
  sigma_ew_rest_ma: number;
  ew_rest_a: number;
  snr_ew: number;
  n_a_cm2: number;
  sigma_n_a_cm2: number;
  log_n_a: number;
  sigma_log_n_a: number;
  log_n_3sigma_limit: number;
  peak_tau_a: number;
  min_flux: number;
  v_centroid_kms: number;
  dv90_kms: number;
  b_eff_kms: number;
  flag: 'detected' | 'saturated' | 'upper_limit' | string;
  slice: VelocitySlicePixel[];
}

export interface IonSystemSummary {
  ion: string;
  ion_key: string;
  phase: string;
  ip_ev: number;
  transitions_used: string[];
  adopted_log_n: number;
  sigma_log_n: number;
  measurement_flag: string;
  doublet_ratio: number | null;
  hidden_saturation_warning: boolean;
  v_centroid_kms: number;
  dv90_kms: number;
}

export interface IonicRatioDiagnostic {
  label: string;
  numerator_ion: string;
  denominator_ion: string;
  log_ratio: number;
  sigma_log_ratio: number;
  limit_flag?: 'detected' | 'lower_limit' | 'upper_limit' | string;
  physical_interpretation: string;
}

export interface CgmAbsSystem {
  name: string;
  z_abs: number;
  v_int_min_kms: number;
  v_int_max_kms: number;
  n_transitions: number;
  n_ions: number;
  n_detected: number;
  n_saturated: number;
  n_upper_limits: number;
  ions: IonSystemSummary[];
  ionic_ratios: IonicRatioDiagnostic[];
  median_v_centroid_kms: number;
  max_dv90_kms: number;
}

export interface LinetoolsToolkitRequest {
  preset_id: string;
  z_abs: number;
  transitions: string[];
  v_window_kms: number;
  v_int_min_kms: number;
  v_int_max_kms: number;
  resolving_power: number;
  snr: number;
  seed: number;
  catalog_query?: string | null;
  spectrum?: ObservedSpectrum1D | null;
}

export interface LinetoolsPreset {
  id: string;
  name: string;
  summary: string;
  request: LinetoolsToolkitRequest;
}

export interface LinetoolsBridgeStatus {
  toolkit_id: string;
  native_available: boolean;
  native_engine: string;
  python_bridge_available: boolean;
  linetools_version: string | null;
  astropy_version: string | null;
  install_command: string;
  probe_note: string;
}

export interface LinetoolsToolkitResult {
  preset_id: string;
  z_abs: number;
  resolving_power: number;
  snr: number;
  v_window_kms: number;
  v_int_min_kms: number;
  v_int_max_kms: number;
  engine: string;
  used_custom_spectrum: boolean;
  analyses: TransitionAnalysis[];
  abs_system: CgmAbsSystem;
  catalog_matches: AtomicTransition[];
  presets: LinetoolsPreset[];
  run_linetools_py: string;
  bibtex: string;
}

export const LINETOOLS_PRESET_IDS: readonly string[] = [
  'cos_halos_lstar',
  'dla_metal_rich',
  'high_ion_warm_hot',
  'mgii_outflow_doublet',
  'weak_igm_lyman_forest',
] as const;

export function defaultLinetoolsRequest(): LinetoolsToolkitRequest {
  return {
    preset_id: 'cos_halos_lstar',
    z_abs: 0.226,
    transitions: [
      'HI 1215',
      'HI 1025',
      'SiII 1260',
      'SiIII 1206',
      'CIV 1548',
      'OVI 1031',
      'OVI 1037',
    ],
    v_window_kms: 350,
    v_int_min_kms: -150,
    v_int_max_kms: 150,
    resolving_power: 18000,
    snr: 24,
    seed: 226,
    catalog_query: null,
  };
}

export function fmtFinite(val: number | null | undefined, digits = 2): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '--';
  const fixed = val.toFixed(digits);
  return val < 0 ? `\u2212${fixed.slice(1)}` : fixed;
}

export const LINETOOLS_CSV_HEADERS: readonly string[] = [
  'transition',
  'ion',
  'lambda_rest_A',
  'lambda_obs_A',
  'W_r_mA',
  'sigma_W_r_mA',
  'log10_N_a',
  'sigma_log10_N_a',
  'dv90_kms',
  'v_centroid_kms',
  'flag',
] as const;

export function buildLinetoolsCsvRows(
  res: LinetoolsToolkitResult,
): Array<Array<string | number>> {
  return res.analyses.map((a) => [
    a.transition.id,
    a.transition.ion,
    Number(a.transition.lambda_rest_a.toFixed(4)),
    Number(a.lambda_obs_center_a.toFixed(4)),
    Number(a.ew_rest_ma.toFixed(2)),
    Number(a.sigma_ew_rest_ma.toFixed(2)),
    Number(a.log_n_a.toFixed(3)),
    Number(a.sigma_log_n_a.toFixed(3)),
    Number(a.dv90_kms.toFixed(2)),
    Number(a.v_centroid_kms.toFixed(2)),
    a.flag,
  ]);
}

const WAVE_COL_ALIASES = [
  'wavelength',
  'wave',
  'lambda',
  'wave_angstrom',
  'lam',
  'lambda_obs_a',
  'wavelength_obs_a',
  'wave_a',
  'lambda_a',
  'wl',
  'wavelength_a',
];
const FLUX_COL_ALIASES = [
  'flux',
  'norm_flux',
  'normalized_flux',
  'flam',
  'f_lambda',
  'intensity',
];
const ERR_COL_ALIASES = [
  'sigma',
  'err',
  'error',
  'flux_err',
  'flux_error',
  'err_flux',
  'error_flux',
  'sig',
];
const CONT_COL_ALIASES = ['continuum', 'cont', 'co', 'cont_flux'];

function findColIndex(headers: string[], aliases: string[]): number {
  const lowered = headers.map((h) => h.trim().toLowerCase());
  for (const alias of aliases) {
    const idx = lowered.indexOf(alias);
    if (idx !== -1) return idx;
  }
  for (const alias of aliases) {
    const idx = lowered.findIndex((h) => h.includes(alias));
    if (idx !== -1) return idx;
  }
  return -1;
}

function decodeBase64Utf8(b64: string): string | null {
  if (!b64) return null;
  try {
    if (typeof atob === 'function') {
      return atob(b64);
    }
    if (typeof Buffer !== 'undefined') {
      return Buffer.from(b64, 'base64').toString('utf8');
    }
    return null;
  } catch {
    return null;
  }
}

function finalizeSpectrumArrays(
  waves: number[],
  fluxes: number[],
  errors: number[],
  conts?: number[],
): ObservedSpectrum1D | null {
  const pts: Array<[number, number, number]> = [];
  const n = Math.min(waves.length, fluxes.length);
  for (let i = 0; i < n; i++) {
    const w = waves[i];
    let f = fluxes[i];
    let e = i < errors.length && Number.isFinite(errors[i]) && errors[i] > 0 ? errors[i] : 0.05;
    if (conts && i < conts.length) {
      const c = conts[i];
      if (!Number.isFinite(c) || c <= 0) continue;
      f /= c;
      e /= c;
    }
    if (Number.isFinite(w) && w > 0 && Number.isFinite(f) && Number.isFinite(e) && e > 0) {
      pts.push([w, f, Math.max(e, 1e-4)]);
    }
  }
  if (pts.length < 5) return null;
  pts.sort((a, b) => a[0] - b[0]);
  const wavelength_obs_a: number[] = [];
  const flux: number[] = [];
  const error: number[] = [];
  let lastW = Number.NEGATIVE_INFINITY;
  for (const [w, f, e] of pts) {
    if (w > lastW + 1e-7) {
      wavelength_obs_a.push(w);
      flux.push(f);
      error.push(e);
      lastW = w;
      if (wavelength_obs_a.length >= 60_000) break;
    }
  }
  return wavelength_obs_a.length >= 5 ? { wavelength_obs_a, flux, error } : null;
}

/**
 * Parse a 1D observed spectrum from an uploaded CSV/TSV/DAT/ECSV/TXT/JSON dataset
 * so it flows directly into `POST /api/toolkits/linetools/run`.
 * Returns `null` for binary FITS files (handled by the upstream Python worker) or unparseable tables.
 */
export function parseUploadedSpectrum1D(
  upload: UploadedDatasetInspection | null,
): ObservedSpectrum1D | null {
  if (!upload || !upload.contentBase64) return null;
  const ext = (upload.filename.split('.').pop() ?? '').toLowerCase();
  if (ext === 'fits' || ext === 'fit') return null;

  const text = decodeBase64Utf8(upload.contentBase64);
  if (!text) return null;

  if (ext === 'json' || upload.format === 'json') {
    try {
      const parsed = JSON.parse(text) as unknown;
      if (Array.isArray(parsed) && parsed.length >= 5 && typeof parsed[0] === 'object' && parsed[0] !== null) {
        const keys = Object.keys(parsed[0] as Record<string, unknown>);
        const iw = findColIndex(keys, WAVE_COL_ALIASES);
        const ifl = findColIndex(keys, FLUX_COL_ALIASES);
        const ie = findColIndex(keys, ERR_COL_ALIASES);
        const ic = findColIndex(keys, CONT_COL_ALIASES);
        if (iw === -1 || ifl === -1) return null;
        const kw = keys[iw];
        const kf = keys[ifl];
        const ke = ie !== -1 ? keys[ie] : null;
        const kc = ic !== -1 ? keys[ic] : null;
        const waves: number[] = [];
        const fluxes: number[] = [];
        const errs: number[] = [];
        const conts: number[] | undefined = kc ? [] : undefined;
        for (const row of parsed) {
          if (!row || typeof row !== 'object') continue;
          const rec = row as Record<string, unknown>;
          waves.push(Number(rec[kw]));
          fluxes.push(Number(rec[kf]));
          errs.push(ke ? Number(rec[ke]) : 0.05);
          if (conts && kc) conts.push(Number(rec[kc]));
        }
        return finalizeSpectrumArrays(waves, fluxes, errs, conts);
      }
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const root = parsed as Record<string, unknown>;
        const obj =
          root.spectrum && typeof root.spectrum === 'object' && !Array.isArray(root.spectrum)
            ? (root.spectrum as Record<string, unknown>)
            : root;
        const keys = Object.keys(obj);
        const iw = findColIndex(keys, WAVE_COL_ALIASES);
        const ifl = findColIndex(keys, FLUX_COL_ALIASES);
        const ie = findColIndex(keys, ERR_COL_ALIASES);
        const ic = findColIndex(keys, CONT_COL_ALIASES);
        if (iw === -1 || ifl === -1) return null;
        const rawW = obj[keys[iw]];
        const rawF = obj[keys[ifl]];
        if (!Array.isArray(rawW) || !Array.isArray(rawF)) return null;
        const rawE = ie !== -1 && Array.isArray(obj[keys[ie]]) ? (obj[keys[ie]] as unknown[]) : [];
        const rawC = ic !== -1 && Array.isArray(obj[keys[ic]]) ? (obj[keys[ic]] as unknown[]) : undefined;
        return finalizeSpectrumArrays(
          rawW.map(Number),
          rawF.map(Number),
          rawE.map(Number),
          rawC ? rawC.map(Number) : undefined,
        );
      }
      return null;
    } catch {
      return null;
    }
  }

  const lines = text
    .split(/\r?\n/)
    .map((ln) => ln.trim())
    .filter((ln) => ln.length > 0 && !ln.startsWith('#'));
  if (lines.length < 5) return null;

  const first = lines[0];
  const delim = first.includes('\t') ? '\t' : first.includes(',') ? ',' : null;
  const splitRow = (line: string): string[] =>
    delim ? line.split(delim).map((s) => s.trim()) : line.split(/\s+/);

  const firstTokens = splitRow(first);
  const hasHeader = firstTokens.some((tok) => Number.isNaN(Number(tok)));
  let iw = 0;
  let ifl = 1;
  let ie = 2;
  let ic = -1;
  let startIdx = 0;
  if (hasHeader) {
    iw = findColIndex(firstTokens, WAVE_COL_ALIASES);
    ifl = findColIndex(firstTokens, FLUX_COL_ALIASES);
    ie = findColIndex(firstTokens, ERR_COL_ALIASES);
    ic = findColIndex(firstTokens, CONT_COL_ALIASES);
    if (iw === -1 || ifl === -1) return null;
    startIdx = 1;
  }

  const waves: number[] = [];
  const fluxes: number[] = [];
  const errs: number[] = [];
  const conts: number[] | undefined = ic !== -1 ? [] : undefined;
  for (let i = startIdx; i < lines.length; i++) {
    const toks = splitRow(lines[i]);
    if (toks.length <= Math.max(iw, ifl)) continue;
    waves.push(Number(toks[iw]));
    fluxes.push(Number(toks[ifl]));
    errs.push(ie !== -1 && ie < toks.length ? Number(toks[ie]) : 0.05);
    if (conts && ic !== -1 && ic < toks.length) conts.push(Number(toks[ic]));
  }
  return finalizeSpectrumArrays(waves, fluxes, errs, conts);
}

type LinetoolsTab = 'stack' | 'aodm' | 'catalog' | 'export' | 'lab';

export interface LinetoolsToolkitModalOptions {
  onNotify?: (title: string, subtitle?: string) => void;
  onPopOut?: () => void;
}

const STYLE_ID = 'hs-linetools-toolkit-modal-styles';

function ensureStyles(): void {
  if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `
.lt-tk-backdrop {
  position: fixed;
  inset: 0;
  z-index: var(--z-modal);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 16px;
  background: rgba(6, 10, 18, 0.72);
  backdrop-filter: blur(8px);
}
.lt-tk-backdrop.popout-mode {
  position: static;
  inset: auto;
  z-index: 1;
  padding: 0;
  background: transparent;
  backdrop-filter: none;
  min-height: var(--vh, 100vh);
}
.lt-tk-dialog {
  width: min(1240px, 96vw);
  max-height: 92vh;
  display: flex;
  flex-direction: column;
  border-radius: 16px;
  border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.24));
  background: var(--bg-panel, #0f172a);
  color: var(--text-primary, #f1f5f9);
  box-shadow: 0 24px 64px rgba(2, 6, 23, 0.6);
  overflow: hidden;
}
.lt-tk-backdrop.popout-mode .lt-tk-dialog {
  width: 100%;
  max-height: none;
  border-radius: 0;
  border: none;
  box-shadow: none;
}
.lt-tk-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 14px 18px;
  border-bottom: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.2));
  background: var(--bg-elevated, rgba(15, 23, 42, 0.92));
}
.lt-tk-title-wrap {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
}
.lt-tk-title {
  margin: 0;
  font-size: 16px;
  font-weight: 700;
  color: var(--text-primary, #f8fafc);
}
.lt-tk-subtitle {
  margin: 2px 0 0;
  font-size: 12px;
  color: var(--text-secondary, #cbd5e1);
}
.lt-tk-header-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.lt-tk-badge {
  font-size: 11px;
  font-weight: 600;
  padding: 4px 10px;
  border-radius: 999px;
  border: 1px solid rgba(56, 189, 248, 0.45);
  background: rgba(14, 116, 144, 0.26);
  color: #bae6fd;
}
.lt-tk-badge.bridge-ready {
  border-color: rgba(52, 211, 153, 0.5);
  background: rgba(6, 95, 70, 0.34);
  color: #a7f3d0;
}
.lt-tk-btn {
  min-height: 28px;
  min-width: 24px;
  padding: 6px 12px;
  border-radius: 8px;
  border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.3));
  background: var(--bg-surface, rgba(30, 41, 59, 0.85));
  color: var(--text-primary, #f1f5f9);
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}
.lt-tk-btn.primary {
  background: #0369a1;
  border-color: #38bdf8;
  color: #ffffff;
}
.lt-tk-btn.primary:hover {
  background: #075985;
}
.lt-tk-btn:focus-visible,
.lt-tk-tab:focus-visible,
.lt-tk-input:focus-visible,
.lt-tk-select:focus-visible {
  outline: 2px solid #38bdf8;
  outline-offset: 2px;
}
.lt-tk-body {
  display: grid;
  grid-template-columns: 300px minmax(0, 1fr);
  min-height: 0;
  flex: 1;
  overflow: hidden;
}
.lt-tk-body.lt-tk-body-lab {
  grid-template-columns: 1fr;
}
.lt-tk-body.lt-tk-body-lab .lt-tk-sidebar,
.lt-tk-body.lt-tk-body-lab .lt-tk-kpis {
  display: none;
}
@media (max-width: 900px) {
  .lt-tk-body {
    grid-template-columns: 1fr;
    overflow-y: auto;
  }
}
.lt-tk-sidebar {
  padding: 14px;
  border-right: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.2));
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.lt-tk-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.lt-tk-label {
  display: flex;
  justify-content: space-between;
  font-size: 12px;
  font-weight: 600;
  color: var(--text-secondary, #cbd5e1);
}
.lt-tk-input,
.lt-tk-select {
  width: 100%;
  box-sizing: border-box;
  padding: 6px 8px;
  border-radius: 8px;
  border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.3));
  background: var(--bg-surface, rgba(15, 23, 42, 0.85));
  color: var(--text-primary, #f8fafc);
  font-size: 12px;
}
.lt-tk-grid2 {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
}
.lt-tk-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.lt-tk-chip {
  display: inline-flex;
  align-items: center;
  min-height: 24px;
  min-width: 24px;
  font-size: 11px;
  font-weight: 600;
  padding: 3px 8px;
  border-radius: 999px;
  border: 1px solid rgba(56, 189, 248, 0.45);
  background: rgba(14, 116, 144, 0.25);
  color: #e0f2fe;
  cursor: pointer;
}
.lt-tk-main {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  padding: 14px 16px;
  gap: 12px;
}
.lt-tk-kpis {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 10px;
}
.lt-tk-kpis > .cgs-skeleton-stack {
  grid-column: 1 / -1;
}
@media (max-width: 720px) {
  .lt-tk-kpis {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
.lt-tk-kpi {
  padding: 10px 12px;
  border-radius: 10px;
  border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.2));
  background: var(--bg-surface, rgba(30, 41, 59, 0.55));
}
.lt-tk-kpi-label {
  font-size: 11px;
  color: var(--text-secondary, #cbd5e1);
}
.lt-tk-kpi-val {
  margin-top: 3px;
  font-size: 15px;
  font-weight: 700;
  color: var(--text-primary, #f8fafc);
}
.lt-tk-tabs {
  display: flex;
  gap: 6px;
  border-bottom: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.2));
  padding-bottom: 8px;
  flex-wrap: wrap;
}
.lt-tk-tab {
  min-height: 28px;
  min-width: 24px;
  padding: 6px 12px;
  border-radius: 8px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--text-secondary, #cbd5e1);
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}
.lt-tk-tab[aria-selected="true"] {
  background: rgba(14, 116, 144, 0.34);
  border-color: rgba(56, 189, 248, 0.55);
  color: #e0f2fe;
}
.lt-tk-panel {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.lt-tk-canvas-card {
  border-radius: 12px;
  border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.2));
  background: rgba(9, 14, 26, 0.72);
  padding: 10px 12px;
}
.lt-tk-canvas-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-secondary, #cbd5e1);
  margin-bottom: 6px;
}
.lt-tk-canvas {
  width: 100%;
  height: 360px;
  display: block;
}
.lt-tk-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 12px;
}
.lt-tk-table th,
.lt-tk-table td {
  padding: 6px 8px;
  text-align: left;
  border-bottom: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.16));
}
.lt-tk-table th {
  color: var(--text-secondary, #cbd5e1);
  font-weight: 700;
}
.lt-tk-code {
  margin: 0;
  padding: 12px;
  border-radius: 10px;
  border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.2));
  background: #0b1220;
  color: #e2e8f0;
  font-family: var(--font-mono);
  font-size: 12px;
  overflow-x: auto;
  white-space: pre;
}
.lt-tk-error {
  padding: 10px 12px;
  border-radius: 8px;
  border: 1px solid rgba(248, 113, 113, 0.55);
  background: rgba(127, 29, 29, 0.35);
  color: #fecaca;
  font-size: 12px;
}
.lt-tk-flag {
  display: inline-block;
  padding: 2px 7px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 700;
}
.lt-tk-flag.detected {
  background: rgba(6, 95, 70, 0.35);
  color: #a7f3d0;
}
.lt-tk-flag.saturated {
  background: rgba(146, 64, 14, 0.4);
  color: #fde68a;
}
.lt-tk-flag.upper_limit {
  background: rgba(51, 65, 85, 0.55);
  color: #cbd5e1;
}
@media (prefers-reduced-motion: reduce) {
  .lt-tk-backdrop,
  .lt-tk-btn,
  .lt-tk-tab {
    transition: none;
    animation: none;
  }
}

/* Light-theme WCAG 2.2 AA overrides (>= 4.5:1 contrast) */
[data-theme="light"] .lt-tk-dialog {
  background: #ffffff;
  color: #0f172a;
  border-color: #cbd5e1;
}
[data-theme="light"] .lt-tk-header {
  background: #f8fafc;
  border-bottom-color: #cbd5e1;
}
[data-theme="light"] .lt-tk-badge {
  background: #e0f2fe;
  border-color: #0284c7;
  color: #075985;
}
[data-theme="light"] .lt-tk-badge.bridge-ready {
  background: #d1fae5;
  border-color: #059669;
  color: #065f46;
}
[data-theme="light"] .lt-tk-btn {
  background: #f1f5f9;
  border-color: #94a3b8;
  color: #0f172a;
}
[data-theme="light"] .lt-tk-btn.primary {
  background: #0369a1;
  border-color: #075985;
  color: #ffffff;
}
[data-theme="light"] .lt-tk-input,
[data-theme="light"] .lt-tk-select {
  background: #ffffff;
  border-color: #94a3b8;
  color: #0f172a;
}
[data-theme="light"] .lt-tk-chip {
  background: #e0f2fe;
  border-color: #0284c7;
  color: #075985;
}
[data-theme="light"] .lt-tk-kpi {
  background: #f8fafc;
  border-color: #cbd5e1;
}
[data-theme="light"] .lt-tk-tab[aria-selected="true"] {
  background: #e0f2fe;
  border-color: #0284c7;
  color: #075985;
}
[data-theme="light"] .lt-tk-canvas-card {
  background: #f8fafc;
  border-color: #cbd5e1;
}
[data-theme="light"] .lt-tk-code {
  background: #f8fafc;
  border-color: #cbd5e1;
  color: #0f172a;
}
[data-theme="light"] .lt-tk-error {
  background: #fee2e2;
  border-color: #dc2626;
  color: #991b1b;
}
[data-theme="light"] .lt-tk-flag.detected {
  background: #d1fae5;
  color: #065f46;
}
[data-theme="light"] .lt-tk-flag.saturated {
  background: #fef3c7;
  color: #92400e;
}
[data-theme="light"] .lt-tk-flag.upper_limit {
  background: #e2e8f0;
  color: #334155;
}
`;
  document.head.appendChild(style);
}

const PALETTE_DARK = ['#38bdf8', '#f59e0b', '#34d399', '#f472b6', '#a78bfa', '#fb7185', '#2dd4bf'];
const PALETTE_LIGHT = ['#0369a1', '#b45309', '#047857', '#be185d', '#6d28d9', '#be123c', '#0f766e'];

export class LinetoolsToolkitModal {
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
  private readonly opts: LinetoolsToolkitModalOptions;
  private popoutMode = false;
  private isOpen = false;
  private activeTab: LinetoolsTab = 'stack';
  private request: LinetoolsToolkitRequest = defaultLinetoolsRequest();
  private result: LinetoolsToolkitResult | null = null;
  private bridgeStatus: LinetoolsBridgeStatus | null = null;
  private loading = false;
  private errorMessage: string | null = null;
  private catalogFilter = '';
  private runController: AbortController | null = null;
  private statusController: AbortController | null = null;
  private runRequestGen = 0;
  private statusRequestGen = 0;
  private resizeObserver: ResizeObserver | null = null;
  private keydownHandler: ((e: KeyboardEvent) => void) | null = null;
  private previouslyFocused: HTMLElement | null = null;
  private realToolsBar: Wave3dRealToolsBar | null = null;
  private labView: LabView | null = null;

  constructor(opts: LinetoolsToolkitModalOptions = {}) {
    this.opts = opts;
    this.el = document.createElement('div');
    this.el.className = 'lt-tk-backdrop';
    this.el.style.display = 'none';
    this.el.setAttribute('aria-hidden', 'true');
    this.el.addEventListener('click', (e) => {
      if (e.target === this.el && !this.popoutMode) {
        this.close();
      }
    });
    document.body.appendChild(this.el);

    this.keydownHandler = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented && this.isOpen && !this.popoutMode) {
        consumeEscapeEvent(e);
        this.close();
      }
    };
    window.addEventListener('keydown', this.keydownHandler);
  }

  public open(options?: { popout?: boolean }): void {
    ensureStyles();
    this.previouslyFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    this.popoutMode = Boolean(options?.popout);
    this.isOpen = true;
    this.el.style.display = 'flex';
    (this.focusTrap ??= new ModalFocusTrap(this.el)).activate();
    this.el.setAttribute('aria-hidden', 'false');
    this.el.classList.toggle('popout-mode', this.popoutMode);
    uisfx.play('popover-open');
    this.loading = !this.result;
    this.render();
    void this.fetchStatus();
    void this.realToolsBar?.refreshEnvStatus();
    void this.runAnalysis();
      this._bindRovingTablists();
  }

  public isModalOpen(): boolean {
    return this.isOpen;
  }

  public close(opts?: { silent?: boolean }): void {
    this._unbindRovingTablists();
    this.focusTrap?.deactivate({ restoreFocus: !opts?.silent });
    this.disposeLabView();
    this.abortPendingRequests();
    if (!this.isOpen) return;
    this.isOpen = false;
    this.el.style.display = 'none';
    this.el.setAttribute('aria-hidden', 'true');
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
    this.realToolsBar?.dispose();
    this.realToolsBar = null;
    this.el.remove();
    this.isOpen = false;
  }

  private ensureLabViewMounted(): void {
    const host = this.el.querySelector<HTMLElement>('.lt-tk-panel');
    if (!host) return;
    if (!this.labView) {
      this.labView = new LabView('linetools', {
        onNotify: this.opts.onNotify,
        onOpenBuiltin: () => this.switchTab('stack'),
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

  private abortPendingRequests(): void {
    this.loading = false;
    if (this.runController) {
      this.runController.abort();
      this.runController = null;
    }
    if (this.statusController) {
      this.statusController.abort();
      this.statusController = null;
    }
  }

  private syncEngineBadge(overrideMode?: 'upstream' | 'analytical_preview', overrideLabel?: string): void {
    const badge = this.el.querySelector<HTMLElement>('[data-lt-engine-badge]');
    if (!badge) return;
    const bridgeReady = Boolean(this.bridgeStatus?.python_bridge_available);
    const mode = overrideMode ?? (this.realToolsBar?.getEngineMode() === 'upstream' ? 'upstream' : 'analytical_preview');
    const upstreamActive = mode === 'upstream';
    const label = upstreamActive
      ? (overrideLabel || 'Upstream (linetools + specutils)')
      : bridgeReady
        ? `Analytical Preview (linetools ${this.bridgeStatus?.linetools_version ?? 'detected'})`
        : (overrideLabel || 'Analytical Preview');
    badge.textContent = label;
    badge.classList.toggle('bridge-ready', upstreamActive || bridgeReady);
    badge.setAttribute(
      'data-tooltip',
      upstreamActive
        ? 'Real upstream linetools + specutils execution active'
        : (this.bridgeStatus?.probe_note ?? 'Analytical Preview active; run upstream for real linetools execution'),
    );
  }

  private async fetchStatus(): Promise<void> {
    if (this.statusController) this.statusController.abort();
    const ctrl = new AbortController();
    this.statusController = ctrl;
    const gen = ++this.statusRequestGen;

    try {
      const resp = await fetch(`${API_BASE}/api/toolkits/linetools/status`, {
        signal: ctrl.signal,
      });
      if (!resp.ok || gen !== this.statusRequestGen) return;
      this.bridgeStatus = (await resp.json()) as LinetoolsBridgeStatus;
      this.syncEngineBadge();
    } catch {
      // Keep native badge fallback silently when aborted or offline
    }
  }

  private async runAnalysis(): Promise<void> {
    if (this.runController) this.runController.abort();
    const ctrl = new AbortController();
    this.runController = ctrl;
    const gen = ++this.runRequestGen;
    this.errorMessage = null;
    this.loading = true;
    if (!this.result) {
      this.render();
    }

    try {
      const resp = await fetch(`${API_BASE}/api/toolkits/linetools/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(this.request),
        signal: ctrl.signal,
      });
      if (gen !== this.runRequestGen) return;
      if (!resp.ok) {
        const errJson = (await resp.json().catch(() => ({}))) as { error?: string };
        this.loading = false;
        this.errorMessage = errJson.error ?? `Request failed (HTTP ${resp.status})`;
        this.render();
        return;
      }
      this.result = (await resp.json()) as LinetoolsToolkitResult;
      this.loading = false;
      this.render();
    } catch (err) {
      if (gen !== this.runRequestGen) return;
      this.loading = false;
      if ((err as Error).name !== 'AbortError') {
        this.errorMessage = 'Unable to reach linetools backend endpoint.';
        this.render();
      }
    }
  }

  private exportCsv(): void {
    if (!this.result) return;
    const header = `${LINETOOLS_CSV_HEADERS.join(',')}\n`;
    const rows = buildLinetoolsCsvRows(this.result)
      .map((row) => row.join(','))
      .join('\n');
    triggerBlobDownload(
      new Blob([`${header}${rows}\n`], { type: 'text/csv;charset=utf-8' }),
      `linetools_${this.result.preset_id}.csv`,
    );
    this.opts.onNotify?.('Exported linetools CSV', `${this.result.analyses.length} transitions`);
  }

  private exportJson(): void {
    if (!this.result) return;
    triggerBlobDownload(
      new Blob([JSON.stringify(this.result, null, 2)], { type: 'application/json;charset=utf-8' }),
      `linetools_${this.result.preset_id}.json`,
    );
    this.opts.onNotify?.('Exported linetools JSON', this.result.abs_system.name);
  }

  private exportPython(): void {
    if (!this.result) return;
    triggerBlobDownload(
      new Blob([this.result.run_linetools_py], { type: 'text/x-python;charset=utf-8' }),
      'run_linetools.py',
    );
    this.opts.onNotify?.('Exported run_linetools.py', 'Reproducible Python linetools script');
  }

  private isLightTheme(): boolean {
    return typeof document !== 'undefined' && document.documentElement.getAttribute('data-theme') === 'light';
  }

  private render(): void {
    if (this.resizeObserver) {
      this.resizeObserver.disconnect();
      this.resizeObserver = null;
    }

    // Preserve focused element identity across full re-renders
    const activeEl =
      typeof document !== 'undefined' && document.activeElement instanceof HTMLElement && this.el.contains(document.activeElement)
        ? document.activeElement
        : null;
    const focusedId = activeEl?.id || null;
    const focusedTab = activeEl?.getAttribute('data-tab') || null;
    const focusedSelStart =
      activeEl instanceof HTMLInputElement ? activeEl.selectionStart : null;
    const focusedSelEnd =
      activeEl instanceof HTMLInputElement ? activeEl.selectionEnd : null;

    const res = this.result;
    const bridgeReady = Boolean(this.bridgeStatus?.python_bridge_available);
    const upstreamActive = this.realToolsBar?.getEngineMode() === 'upstream';
    const bridgeLabel = upstreamActive
      ? 'Upstream (linetools + specutils)'
      : bridgeReady
        ? `Analytical Preview (linetools ${escapeHtml(this.bridgeStatus?.linetools_version ?? 'detected')})`
        : 'Analytical Preview';

    const presets = res?.presets ?? [
      { id: 'cos_halos_lstar', name: 'COS-Halos L* Multi-Phase CGM', summary: '', request: defaultLinetoolsRequest() },
      { id: 'dla_metal_rich', name: 'High-z Metal-Rich DLA', summary: '', request: defaultLinetoolsRequest() },
      { id: 'high_ion_warm_hot', name: 'Warm-Hot CGM Corona (O VI + Ne VIII)', summary: '', request: defaultLinetoolsRequest() },
      { id: 'mgii_outflow_doublet', name: 'Starburst Mg II / Fe II Outflow', summary: '', request: defaultLinetoolsRequest() },
      { id: 'weak_igm_lyman_forest', name: 'Optically Thin IGM Ly-alpha Forest', summary: '', request: defaultLinetoolsRequest() },
    ];

    const iconSvg = getToolkitGlassIcon('linetools', 30);
    const singleTransition = this.request.transitions.length <= 1;

    this.el.innerHTML = `
      <div class="lt-tk-dialog" role="dialog" aria-modal="true" aria-label="linetools UV and Optical CGM Absorption Line">
        <header class="lt-tk-header">
          <div class="lt-tk-title-wrap">
            ${iconSvg}
            <div>
              <h2 class="lt-tk-title">linetools CGM Absorption Line</h2>
              <p class="lt-tk-subtitle">Morton 2003 / Cashman+17 Atomic Catalog, Velocity Slicing, AODM N<sub>a</sub>(v) &amp; Multi-Ion AbsSystem</p>
            </div>
          </div>
          <div class="lt-tk-header-actions">
            <span class="lt-tk-badge ${bridgeReady || upstreamActive ? 'bridge-ready' : ''}" data-lt-engine-badge ${this.activeTab === 'lab' ? 'hidden' : ''} data-tooltip="${escapeHtml(this.bridgeStatus?.probe_note ?? 'Analytical Preview active; run upstream for real linetools execution')}">${bridgeLabel}</span>
            ${
              !this.popoutMode && this.opts.onPopOut
                ? '<button type="button" class="lt-tk-btn" data-act="popout" data-cursor="pointer" data-tooltip="Open linetools in a dedicated window">Pop Out</button>'
                : ''
            }
            ${
              !this.popoutMode
                ? '<button type="button" class="lt-tk-btn" data-act="close" data-cursor="pointer" aria-label="Close linetools studio">Close</button>'
                : ''
            }
          </div>
        </header>
        <div data-lt-realtools-slot ${this.activeTab === 'lab' ? 'hidden' : ''}></div>

        <div class="lt-tk-body${this.activeTab === 'lab' ? ' lt-tk-body-lab' : ''}">
          <aside class="lt-tk-sidebar">
            <div class="lt-tk-field">
              <label class="lt-tk-label" for="lt-preset">Astrophysical Preset</label>
              <select id="lt-preset" class="lt-tk-select" data-cursor="pointer">
                ${presets
                  .map(
                    (p) =>
                      `<option value="${escapeHtml(p.id)}" ${p.id === this.request.preset_id ? 'selected' : ''}>${escapeHtml(p.name)}</option>`,
                  )
                  .join('')}
              </select>
            </div>

            <div class="lt-tk-grid2">
              <div class="lt-tk-field">
                <label class="lt-tk-label" for="lt-zabs">Redshift z<sub>abs</sub></label>
                <input id="lt-zabs" class="lt-tk-input" type="number" step="0.005" min="0" max="12" value="${this.request.z_abs}" />
              </div>
              <div class="lt-tk-field">
                <label class="lt-tk-label" for="lt-vwin">Slice &plusmn;v (km s<sup>&minus;1</sup>)</label>
                <input id="lt-vwin" class="lt-tk-input" type="number" step="25" min="30" max="1500" value="${this.request.v_window_kms}" />
              </div>
            </div>

            <div class="lt-tk-grid2">
              <div class="lt-tk-field">
                <label class="lt-tk-label" for="lt-vmin">v<sub>min</sub> (km s<sup>&minus;1</sup>)</label>
                <input id="lt-vmin" class="lt-tk-input" type="number" step="10" min="-1500" max="1400" value="${this.request.v_int_min_kms}" />
              </div>
              <div class="lt-tk-field">
                <label class="lt-tk-label" for="lt-vmax">v<sub>max</sub> (km s<sup>&minus;1</sup>)</label>
                <input id="lt-vmax" class="lt-tk-input" type="number" step="10" min="-1400" max="1500" value="${this.request.v_int_max_kms}" />
              </div>
            </div>

            <div class="lt-tk-grid2">
              <div class="lt-tk-field">
                <label class="lt-tk-label" for="lt-res">Resolving R</label>
                <input id="lt-res" class="lt-tk-input" type="number" step="1000" min="1000" max="150000" value="${this.request.resolving_power}" />
              </div>
              <div class="lt-tk-field">
                <label class="lt-tk-label" for="lt-snr">Continuum S/N</label>
                <input id="lt-snr" class="lt-tk-input" type="number" step="2" min="3" max="500" value="${this.request.snr}" />
              </div>
            </div>

            <div class="lt-tk-field">
              <span class="lt-tk-label">Active Transitions (${this.request.transitions.length})</span>
              <div class="lt-tk-chips">
                ${this.request.transitions
                  .map(
                    (id) =>
                      `<button type="button" class="lt-tk-chip" data-remove-line="${escapeHtml(id)}" data-cursor="pointer" ${singleTransition ? 'disabled aria-disabled="true"' : ''} data-tooltip="${singleTransition ? 'At least one transition is required' : `Remove ${escapeHtml(id)} from sightline`}">${escapeHtml(id)} &times;</button>`,
                  )
                  .join('')}
              </div>
            </div>

            <button type="button" class="lt-tk-btn primary" data-act="run" data-cursor="pointer">Run linetools Analysis</button>

            <div class="lt-tk-grid2">
              <button type="button" class="lt-tk-btn" data-act="csv" data-cursor="pointer" data-tooltip="Download AODM &amp; equivalent width table as CSV">Export CSV</button>
              <button type="button" class="lt-tk-btn" data-act="json" data-cursor="pointer" data-tooltip="Download full AbsSystem payload as JSON">Export JSON</button>
            </div>
            <button type="button" class="lt-tk-btn" data-act="python" data-cursor="pointer" data-tooltip="Download reproducible run_linetools.py script">Export Python Script</button>
          </aside>

          <section class="lt-tk-main">
            ${this.errorMessage ? `<div class="lt-tk-error" role="alert">${escapeHtml(this.errorMessage)}</div>` : ''}

            <div class="lt-tk-kpis">
              ${
                !res && this.loading
                  ? renderSkeletonLines({
                      label: 'Loading linetools AbsSystem summary metrics',
                      widths: [46, 82, 64],
                    })
                  : `
              <div class="lt-tk-kpi">
                <div class="lt-tk-kpi-label">AbsSystem z<sub>abs</sub></div>
                <div class="lt-tk-kpi-val">${fmtFinite(res?.z_abs ?? this.request.z_abs, 4)}</div>
              </div>
              <div class="lt-tk-kpi">
                <div class="lt-tk-kpi-label">Detected / Saturated</div>
                <div class="lt-tk-kpi-val">${res ? `${res.abs_system.n_detected} / ${res.abs_system.n_saturated}` : '--'}</div>
              </div>
              <div class="lt-tk-kpi">
                <div class="lt-tk-kpi-label">Median v<sub>centroid</sub></div>
                <div class="lt-tk-kpi-val">${res ? `${fmtFinite(res.abs_system.median_v_centroid_kms, 1)} km s<sup>&minus;1</sup>` : '--'}</div>
              </div>
              <div class="lt-tk-kpi">
                <div class="lt-tk-kpi-label">Max &Delta;v<sub>90</sub></div>
                <div class="lt-tk-kpi-val">${res ? `${fmtFinite(res.abs_system.max_dv90_kms, 1)} km s<sup>&minus;1</sup>` : '--'}</div>
              </div>`
              }
            </div>

            <div class="lt-tk-tabs" role="tablist" aria-label="linetools analysis views">
              <button type="button" id="lt-tab-stack" class="lt-tk-tab" role="tab" data-tab="stack" data-cursor="pointer" aria-controls="lt-tk-panel" tabindex="${this.activeTab === 'stack' ? '0' : '-1'}" aria-selected="${this.activeTab === 'stack'}">Velocity Stack</button>
              <button type="button" id="lt-tab-aodm" class="lt-tk-tab" role="tab" data-tab="aodm" data-cursor="pointer" aria-controls="lt-tk-panel" tabindex="${this.activeTab === 'aodm' ? '0' : '-1'}" aria-selected="${this.activeTab === 'aodm'}">AODM N<sub>a</sub>(v) &amp; AbsSystem</button>
              <button type="button" id="lt-tab-catalog" class="lt-tk-tab" role="tab" data-tab="catalog" data-cursor="pointer" aria-controls="lt-tk-panel" tabindex="${this.activeTab === 'catalog' ? '0' : '-1'}" aria-selected="${this.activeTab === 'catalog'}">Atomic Line Catalog</button>
              <button type="button" id="lt-tab-export" class="lt-tk-tab" role="tab" data-tab="export" data-cursor="pointer" aria-controls="lt-tk-panel" tabindex="${this.activeTab === 'export' ? '0' : '-1'}" aria-selected="${this.activeTab === 'export'}">Python &amp; BibTeX</button>
              <button type="button" id="lt-tab-lab" class="lt-tk-tab" role="tab" data-tab="lab" data-cursor="pointer" aria-controls="lt-tk-panel" tabindex="${this.activeTab === 'lab' ? '0' : '-1'}" aria-selected="${this.activeTab === 'lab'}" data-tooltip="Runs linetools itself on your 1D absorption spectrum">Your data</button>
            </div>

            <div class="lt-tk-panel" role="tabpanel" id="lt-tk-panel" aria-labelledby="lt-tab-${this.activeTab}">
              ${this.activeTab === 'lab' ? '' : this.renderTabContent()}
            </div>
          </section>
        </div>
      </div>
    `;

    this.bindEvents();
    this._unbindRovingTablists();
    this._bindRovingTablists();
    if (this.activeTab === 'lab') {
      this.ensureLabViewMounted();
    } else {
      this.drawCanvases();
    }

    if (focusedTab) {
      const restoredTab = this.el.querySelector<HTMLElement>(`[role="tab"][data-tab="${focusedTab}"]`);
      restoredTab?.focus();
    } else if (focusedId) {
      const restored = this.el.querySelector<HTMLElement>(`#${CSS.escape(focusedId)}`);
      if (restored) {
        restored.focus();
        if (restored instanceof HTMLInputElement && focusedSelStart !== null && focusedSelEnd !== null) {
          try {
            restored.setSelectionRange(focusedSelStart, focusedSelEnd);
          } catch {
            // number inputs do not support setSelectionRange
          }
        }
      }
    }
  }

  private renderTabContent(): string {
    const res = this.result;
    if (!res) {
      if (this.loading) {
        return `<div class="lt-tk-canvas-card" data-lt-loading>${renderSkeletonCardStack({
          label: 'Running linetools CGM absorption line analysis',
          cards: [
            { titleWidth: 46, lineWidths: [92, 86, 74] },
            { titleWidth: 38, lineWidths: [84, 68], compact: true },
          ],
        })}</div>`;
      }
      if (this.errorMessage) {
        return '';
      }
      return '<div class="lt-tk-canvas-card"><div class="lt-tk-canvas-title">No linetools analysis loaded. Run analysis to inspect transitions.</div></div>';
    }

    if (this.activeTab === 'stack') {
      return `
        <div class="lt-tk-canvas-card">
          <div class="lt-tk-canvas-title">Multi-Ion Rest-Frame Velocity Stack (Normalized Flux vs Velocity)</div>
          <canvas role="img" id="lt-stack-canvas" class="lt-tk-canvas" data-cursor="crosshair" style="height: ${Math.max(300, res.analyses.length * 76)}px" aria-label="Linetools lt stack plot"></canvas>
        </div>
        <div class="lt-tk-canvas-card">
          <div class="lt-tk-canvas-title">Transition Measurements (W<sub>r</sub>, AODM log<sub>10</sub> N<sub>a</sub>, Kinematics)</div>
          <table class="lt-tk-table">
            <thead>
              <tr>
                <th>Transition</th>
                <th>&lambda;<sub>0</sub> (&Aring;)</th>
                <th>W<sub>r</sub> (m&Aring;)</th>
                <th>log<sub>10</sub>(N<sub>a</sub> / cm<sup>&minus;2</sup>)</th>
                <th>&Delta;v<sub>90</sub> (km s<sup>&minus;1</sup>)</th>
                <th>Flag</th>
              </tr>
            </thead>
            <tbody>
              ${res.analyses
                .map((a) => {
                  const logN =
                    a.flag === 'saturated'
                      ? `&gt;${fmtFinite(a.log_n_a, 2)}`
                      : a.flag === 'upper_limit'
                        ? `&lt;${fmtFinite(a.log_n_a, 2)}`
                        : `${fmtFinite(a.log_n_a, 2)} &plusmn; ${fmtFinite(a.sigma_log_n_a, 2)}`;
                  return `<tr>
                    <td><strong>${escapeHtml(a.transition.id)}</strong></td>
                    <td>${fmtFinite(a.transition.lambda_rest_a, 2)}</td>
                    <td>${fmtFinite(a.ew_rest_ma, 1)} &plusmn; ${fmtFinite(a.sigma_ew_rest_ma, 1)}</td>
                    <td>${logN}</td>
                    <td>${fmtFinite(a.dv90_kms, 1)}</td>
                    <td><span class="lt-tk-flag ${escapeHtml(a.flag)}">${escapeHtml(a.flag)}</span></td>
                  </tr>`;
                })
                .join('')}
            </tbody>
          </table>
        </div>
      `;
    }

    if (this.activeTab === 'aodm') {
      return `
        <div class="lt-tk-canvas-card">
          <div class="lt-tk-canvas-title">Apparent Column Density Profile log<sub>10</sub> N<sub>a</sub>(v) vs Velocity</div>
          <canvas role="img" id="lt-aodm-canvas" class="lt-tk-canvas" data-cursor="crosshair" aria-label="Linetools lt aodm plot"></canvas>
        </div>
        <div class="lt-tk-canvas-card">
          <div class="lt-tk-canvas-title">Reconciled CGM AbsSystem: ${escapeHtml(res.abs_system.name)} (${res.abs_system.n_ions} ions)</div>
          <table class="lt-tk-table">
            <thead>
              <tr>
                <th>Ion</th>
                <th>Phase</th>
                <th>IP (eV)</th>
                <th>Adopted log<sub>10</sub> N</th>
                <th>Doublet Ratio</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              ${res.abs_system.ions
                .map((ion) => {
                  const dr =
                    ion.doublet_ratio !== null
                      ? `${fmtFinite(ion.doublet_ratio, 2)}${ion.hidden_saturation_warning ? ' (hidden sat.)' : ''}`
                      : '--';
                  const adoptedStr =
                    ion.measurement_flag === 'upper_limit'
                      ? `&lt; ${fmtFinite(ion.adopted_log_n, 2)}`
                      : ion.measurement_flag === 'lower_limit'
                        ? `&gt; ${fmtFinite(ion.adopted_log_n, 2)}`
                        : `${fmtFinite(ion.adopted_log_n, 2)} &plusmn; ${fmtFinite(ion.sigma_log_n, 2)}`;
                  return `<tr>
                    <td><strong>${escapeHtml(ion.ion)}</strong></td>
                    <td>${escapeHtml(ion.phase)}</td>
                    <td>${fmtFinite(ion.ip_ev, 1)}</td>
                    <td>${adoptedStr}</td>
                    <td>${dr}</td>
                    <td><span class="lt-tk-flag ${escapeHtml(ion.measurement_flag === 'lower_limit' ? 'saturated' : ion.measurement_flag)}">${escapeHtml(ion.measurement_flag)}</span></td>
                  </tr>`;
                })
                .join('')}
            </tbody>
          </table>
        </div>
        ${
          res.abs_system.ionic_ratios.length > 0
            ? `<div class="lt-tk-canvas-card">
                <div class="lt-tk-canvas-title">Diagnostic Ionic Column Ratios</div>
                <table class="lt-tk-table">
                  <thead><tr><th>Ratio</th><th>log<sub>10</sub> Ratio</th><th>Physical Diagnostic</th></tr></thead>
                  <tbody>
                    ${res.abs_system.ionic_ratios
                      .map((r) => {
                        const ratioStr =
                          r.limit_flag === 'upper_limit'
                            ? `&lt; ${fmtFinite(r.log_ratio, 2)}`
                            : r.limit_flag === 'lower_limit'
                              ? `&gt; ${fmtFinite(r.log_ratio, 2)}`
                              : `${fmtFinite(r.log_ratio, 2)} &plusmn; ${fmtFinite(r.sigma_log_ratio, 2)}`;
                        return `<tr>
                          <td><strong>${escapeHtml(r.label)}</strong></td>
                          <td>${ratioStr}</td>
                          <td>${escapeHtml(r.physical_interpretation)}</td>
                        </tr>`;
                      })
                      .join('')}
                  </tbody>
                </table>
              </div>`
            : ''
        }
      `;
    }

    if (this.activeTab === 'catalog') {
      const q = this.catalogFilter.trim().toLowerCase();
      const filtered = res.catalog_matches.filter((t) => {
        if (!q) return true;
        return (
          t.id.toLowerCase().includes(q) ||
          t.ion.toLowerCase().includes(q) ||
          t.source.toLowerCase().includes(q)
        );
      });
      return `
        <div class="lt-tk-canvas-card">
          <div class="lt-tk-field" style="margin-bottom: 10px;">
            <label id="lt-cat-filter-label" class="lt-tk-label" for="lt-cat-filter">Filter Morton 2003 / Cashman+17 Transitions (${filtered.length} shown)</label>
            <input id="lt-cat-filter" class="lt-tk-input" type="text" placeholder="Search ion, wavelength, or source (e.g. OVI, SiII, Cashman)..." value="${escapeHtml(this.catalogFilter)}" />
          </div>
          <table class="lt-tk-table">
            <thead>
              <tr>
                <th>Line ID</th>
                <th>Ion</th>
                <th>&lambda;<sub>0</sub> (&Aring;)</th>
                <th>&lambda;<sub>obs</sub> (&Aring;)</th>
                <th>f<sub>osc</sub></th>
                <th>Source</th>
                <th>Sightline</th>
              </tr>
            </thead>
            <tbody id="lt-cat-tbody">
              ${this.renderCatalogRows(filtered)}
            </tbody>
          </table>
        </div>
      `;
    }

    return `
      <div class="lt-tk-canvas-card">
        <div class="lt-tk-canvas-title">Reproducible Python Script (run_linetools.py)</div>
        <pre class="lt-tk-code">${escapeHtml(res.run_linetools_py)}</pre>
      </div>
      <div class="lt-tk-canvas-card">
        <div class="lt-tk-canvas-title">BibTeX Citations (Prochaska+17, Morton 2003, Cashman+17, Savage &amp; Sembach 1991)</div>
        <pre class="lt-tk-code">${escapeHtml(res.bibtex)}</pre>
      </div>
    `;
  }

  private renderCatalogRows(filtered: AtomicTransition[]): string {
    const singleTransition = this.request.transitions.length <= 1;
    return filtered
      .map((t) => {
        const active = this.request.transitions.includes(t.id);
        const disableRemove = active && singleTransition;
        const lObs = t.lambda_rest_a * (1 + this.request.z_abs);
        return `<tr>
          <td><strong>${escapeHtml(t.id)}</strong></td>
          <td>${escapeHtml(t.ion)}</td>
          <td>${fmtFinite(t.lambda_rest_a, 4)}</td>
          <td>${fmtFinite(lObs, 2)}</td>
          <td>${fmtFinite(t.f_osc, 4)}</td>
          <td>${escapeHtml(t.source)}</td>
          <td><button type="button" class="lt-tk-btn" data-toggle-line="${escapeHtml(t.id)}" data-cursor="pointer" ${disableRemove ? 'disabled aria-disabled="true"' : ''}>${active ? 'Remove' : 'Add'}</button></td>
        </tr>`;
      })
      .join('');
  }

  private applyUpstreamResult(res: UpstreamRunResponse): void {
    if (res.engine_mode !== 'upstream' || !res.result || !this.result) return;
    const payload = res.result;
    const rawList = Array.isArray(payload.transitions)
      ? (payload.transitions as Array<Record<string, unknown>>)
      : [payload];
    if (rawList.length === 0) return;

    let updatedCount = 0;
    const updatedAnalyses = this.result.analyses.map((a) => {
      const match = rawList.find((row) => {
        const rowId = typeof row.id === 'string' ? row.id.trim().toLowerCase() : '';
        const rowTrans = typeof row.transition === 'string' ? row.transition.trim().toLowerCase() : '';
        const rowWrest = Number(row.wrest_angstrom);
        return (
          (rowId && rowId === a.transition.id.toLowerCase()) ||
          (rowTrans && rowTrans === a.transition.id.toLowerCase()) ||
          (Number.isFinite(rowWrest) && Math.abs(rowWrest - a.transition.lambda_rest_a) < 0.15)
        );
      });
      if (!match) return a;
      updatedCount += 1;
      const ewA = Number(match.rest_ew_angstrom);
      const sigEwA = Number(match.rest_ew_err_angstrom);
      const ewMa = Number.isFinite(Number(match.ew_rest_ma))
        ? Number(match.ew_rest_ma)
        : Number.isFinite(ewA)
          ? ewA * 1000
          : a.ew_rest_ma;
      const sigEwMa = Number.isFinite(Number(match.sigma_ew_rest_ma))
        ? Number(match.sigma_ew_rest_ma)
        : Number.isFinite(sigEwA)
          ? sigEwA * 1000
          : a.sigma_ew_rest_ma;
      const logN = match.log_n_aodm !== null && match.log_n_aodm !== undefined && Number.isFinite(Number(match.log_n_aodm))
        ? Number(match.log_n_aodm)
        : a.log_n_a;
      const sigLogN = match.log_n_err !== null && match.log_n_err !== undefined && Number.isFinite(Number(match.log_n_err))
        ? Number(match.log_n_err)
        : a.sigma_log_n_a;
      const flagN = Number(match.flag_n);
      const flag =
        flagN === 2 ? 'saturated' : flagN === 3 ? 'upper_limit' : flagN === 1 ? 'detected' : a.flag;
      return {
        ...a,
        ew_rest_a: Number.isFinite(ewA) ? ewA : a.ew_rest_a,
        ew_rest_ma: ewMa,
        sigma_ew_rest_ma: sigEwMa,
        log_n_a: logN,
        sigma_log_n_a: sigLogN,
        flag,
      };
    });

    if (updatedCount === 0) return;

    const nDetected = updatedAnalyses.filter((a) => a.flag === 'detected').length;
    const nSaturated = updatedAnalyses.filter((a) => a.flag === 'saturated').length;
    const nUpper = updatedAnalyses.filter((a) => a.flag === 'upper_limit').length;
    const updatedIons = this.result.abs_system.ions.map((ion) => {
      const group = updatedAnalyses.filter((a) => a.transition.ion_key === ion.ion_key);
      if (group.length === 0) return ion;
      const det = group.filter((a) => a.flag === 'detected');
      if (det.length > 0) {
        const meanLogN = det.reduce((acc, a) => acc + a.log_n_a, 0) / det.length;
        const meanSig = det.reduce((acc, a) => acc + a.sigma_log_n_a, 0) / det.length;
        return { ...ion, adopted_log_n: meanLogN, sigma_log_n: meanSig, measurement_flag: 'detected' };
      }
      const sat = group.filter((a) => a.flag === 'saturated');
      if (sat.length > 0) {
        const best = sat.reduce((acc, a) => (a.log_n_a > acc.log_n_a ? a : acc), sat[0]);
        return { ...ion, adopted_log_n: best.log_n_a, sigma_log_n: best.sigma_log_n_a, measurement_flag: 'lower_limit' };
      }
      const bestUl = group.reduce((acc, a) => (a.log_n_a < acc.log_n_a ? a : acc), group[0]);
      return { ...ion, adopted_log_n: bestUl.log_n_a, sigma_log_n: 0, measurement_flag: 'upper_limit' };
    });

    this.result = {
      ...this.result,
      engine: 'upstream_linetools',
      analyses: updatedAnalyses,
      abs_system: {
        ...this.result.abs_system,
        n_detected: nDetected,
        n_saturated: nSaturated,
        n_upper_limits: nUpper,
        ions: updatedIons,
      },
    };
    this.render();
  }

  private ensureRealToolsBar(): Wave3dRealToolsBar {
    if (!this.realToolsBar) {
      this.realToolsBar = new Wave3dRealToolsBar({
        toolkit: 'linetools',
        envGroup: 'cgm',
        upstreamLabel: 'linetools + specutils',
        acceptExtensions: ['.fits', '.fit', '.csv', '.tsv', '.txt', '.dat', '.ecsv', '.json'],
        uploadHint: '1D Spectrum FITS / CSV',
        getParams: () => {
          this.readInputsIntoRequest();
          return {
            preset_id: this.request.preset_id,
            z_abs: this.request.z_abs,
            v_window_kms: this.request.v_window_kms,
            v_min_kms: this.request.v_int_min_kms,
            v_max_kms: this.request.v_int_max_kms,
            resolving_power: this.request.resolving_power,
            snr: this.request.snr,
            seed: this.request.seed,
            transitions: [...this.request.transitions],
            wrest_angstrom: this.result?.analyses[0]?.transition.lambda_rest_a ?? 1215.6701,
          };
        },
        getScriptExport: () =>
          this.result
            ? { filename: 'run_linetools.py', content: this.result.run_linetools_py }
            : null,
        getJsonExport: (_prov, _upload, upstreamResult) =>
          this.result || upstreamResult?.result
            ? { filename: `linetools_${this.request.preset_id}.json`, data: this.result }
            : null,
        getCsvExport: (_upload, upstreamResult) => {
          if (this.result) {
            const prefix = upstreamResult?.engine_mode === 'upstream' ? 'linetools_upstream' : 'linetools';
            return {
              filename: `${prefix}_${this.request.preset_id}.csv`,
              headers: [...LINETOOLS_CSV_HEADERS],
              rows: buildLinetoolsCsvRows(this.result),
            };
          }
          if (upstreamResult?.engine_mode === 'upstream' && upstreamResult.result) {
            const r = upstreamResult.result;
            const list = Array.isArray(r.transitions)
              ? (r.transitions as Array<Record<string, unknown>>)
              : [r];
            return {
              filename: `linetools_upstream_${this.request.preset_id}.csv`,
              headers: [...LINETOOLS_CSV_HEADERS],
              rows: list.map((row) => {
                const w0 = Number(row.wrest_angstrom ?? 0);
                const z = Number(row.z_abs ?? this.request.z_abs);
                const ewMa = Number.isFinite(Number(row.ew_rest_ma))
                  ? Number(row.ew_rest_ma)
                  : Number(row.rest_ew_angstrom ?? 0) * 1000;
                const sigEwMa = Number.isFinite(Number(row.sigma_ew_rest_ma))
                  ? Number(row.sigma_ew_rest_ma)
                  : Number(row.rest_ew_err_angstrom ?? 0) * 1000;
                const tid = String(row.id ?? row.transition ?? '');
                return [
                  tid,
                  tid.split(' ')[0] || tid,
                  w0,
                  Number((w0 * (1 + z)).toFixed(4)),
                  ewMa,
                  sigEwMa,
                  row.log_n_aodm === null || row.log_n_aodm === undefined ? null : Number(row.log_n_aodm),
                  row.log_n_err === null || row.log_n_err === undefined ? null : Number(row.log_n_err),
                  0,
                  0,
                  'detected',
                ];
              }),
            };
          }
          return null;
        },
        onUploadChanged: (upload) => {
          this.readInputsIntoRequest();
          if (!upload) {
            this.request.spectrum = undefined;
            void this.runAnalysis();
            return;
          }
          const parsed = parseUploadedSpectrum1D(upload);
          if (parsed) {
            this.request.spectrum = parsed;
            void this.runAnalysis();
          } else {
            this.request.spectrum = undefined;
          }
        },
        onUpstreamResult: (res) => {
          this.applyUpstreamResult(res);
        },
        onStatusChanged: (mode, label) => {
          this.syncEngineBadge(mode, label);
        },
        onNotify: (msg, detail) => this.opts.onNotify?.(msg, detail),
      });
    }
    return this.realToolsBar;
  }

  private switchTab(next: LinetoolsTab): void {
    if (next === this.activeTab) return;
    if (this.activeTab !== 'lab') {
      this.readInputsIntoRequest();
    }
    this.activeTab = next;

    this.el.querySelectorAll<HTMLButtonElement>('[role="tab"][data-tab]').forEach((tabBtn) => {
      const selected = tabBtn.dataset.tab === next;
      tabBtn.setAttribute('aria-selected', String(selected));
      tabBtn.setAttribute('tabindex', selected ? '0' : '-1');
    });

    const isLab = next === 'lab';
    this.el.querySelector('.lt-tk-body')?.classList.toggle('lt-tk-body-lab', isLab);
    const badge = this.el.querySelector<HTMLElement>('[data-lt-engine-badge]');
    if (badge) badge.hidden = isLab;
    const rtSlot = this.el.querySelector<HTMLElement>('[data-lt-realtools-slot]');
    if (rtSlot) rtSlot.hidden = isLab;

    const panel = this.el.querySelector<HTMLElement>('.lt-tk-panel');
    if (panel) {
      if (this.resizeObserver) {
        this.resizeObserver.disconnect();
        this.resizeObserver = null;
      }
      panel.setAttribute('aria-labelledby', `lt-tab-${next}`);
      if (isLab) {
        this.ensureLabViewMounted();
        return;
      }
      panel.innerHTML = this.renderTabContent();
      this.bindPanelEvents();
      this.drawCanvases();
    } else {
      this.render();
    }
  }

  private bindPanelEvents(): void {
    const panel = this.el.querySelector<HTMLElement>('.lt-tk-panel');
    if (!panel) return;

    panel.querySelectorAll<HTMLButtonElement>('[data-toggle-line]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.toggleLine;
        if (!id) return;
        this.readInputsIntoRequest();
        if (this.request.transitions.includes(id)) {
          if (this.request.transitions.length > 1) {
            this.request.transitions = this.request.transitions.filter((t) => t !== id);
            void this.runAnalysis();
          }
        } else if (this.request.transitions.length < 24) {
          this.request.transitions = [...this.request.transitions, id];
          void this.runAnalysis();
        }
      });
    });

    const catInput = panel.querySelector<HTMLInputElement>('#lt-cat-filter');
    catInput?.addEventListener('input', () => {
      this.readInputsIntoRequest();
      this.catalogFilter = catInput.value;
      const res = this.result;
      const tbody = panel.querySelector<HTMLElement>('#lt-cat-tbody');
      const label = panel.querySelector<HTMLElement>('#lt-cat-filter-label');
      if (res && tbody) {
        const q = this.catalogFilter.trim().toLowerCase();
        const filtered = res.catalog_matches.filter((t) => {
          if (!q) return true;
          return (
            t.id.toLowerCase().includes(q) ||
            t.ion.toLowerCase().includes(q) ||
            t.source.toLowerCase().includes(q)
          );
        });
        if (label) {
          label.textContent = `Filter Morton 2003 / Cashman+17 Transitions (${filtered.length} shown)`;
        }
        tbody.innerHTML = this.renderCatalogRows(filtered);
        tbody.querySelectorAll<HTMLButtonElement>('[data-toggle-line]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const id = btn.dataset.toggleLine;
            if (!id) return;
            this.readInputsIntoRequest();
            if (this.request.transitions.includes(id)) {
              if (this.request.transitions.length > 1) {
                this.request.transitions = this.request.transitions.filter((t) => t !== id);
                void this.runAnalysis();
              }
            } else if (this.request.transitions.length < 24) {
              this.request.transitions = [...this.request.transitions, id];
              void this.runAnalysis();
            }
          });
        });
      }
    });
  }

  private bindEvents(): void {
    const root = this.el;
    const rtSlot = root.querySelector<HTMLElement>('[data-lt-realtools-slot]');
    if (rtSlot) {
      rtSlot.appendChild(this.ensureRealToolsBar().el);
    }

    root.querySelector('[data-act="close"]')?.addEventListener('click', () => this.close());
    root.querySelector('[data-act="popout"]')?.addEventListener('click', () => {
      if (this.opts.onPopOut) {
        this.opts.onPopOut();
      } else {
        workspaceRouter.popOutToolkit('linetools');
      }
    });
    root.querySelector('[data-act="run"]')?.addEventListener('click', () => {
      this.readInputsIntoRequest();
      void this.runAnalysis();
    });
    root.querySelector('[data-act="csv"]')?.addEventListener('click', () => this.exportCsv());
    root.querySelector('[data-act="json"]')?.addEventListener('click', () => this.exportJson());
    root.querySelector('[data-act="python"]')?.addEventListener('click', () => this.exportPython());

    const presetEl = root.querySelector<HTMLSelectElement>('#lt-preset');
    presetEl?.addEventListener('change', () => {
      const chosen = this.result?.presets.find((p) => p.id === presetEl.value);
      const currentSpec = this.request.spectrum;
      if (chosen) {
        this.request = {
          ...chosen.request,
          transitions: [...chosen.request.transitions],
          spectrum: currentSpec,
        };
      } else {
        this.request.preset_id = presetEl.value;
      }
      void this.runAnalysis();
    });

    root.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next = btn.dataset.tab as LinetoolsTab | undefined;
        if (next) {
          this.switchTab(next);
        }
      });
    });

    root.querySelectorAll<HTMLButtonElement>('[data-remove-line]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.removeLine;
        if (id && this.request.transitions.length > 1) {
          this.readInputsIntoRequest();
          this.request.transitions = this.request.transitions.filter((t) => t !== id);
          void this.runAnalysis();
        }
      });
    });

    this.bindPanelEvents();
  }

  private readInputsIntoRequest(): void {
    const root = this.el;
    const readNum = (sel: string, fallback: number): number => {
      const el = root.querySelector<HTMLInputElement>(sel);
      const val = el ? Number(el.value) : fallback;
      return Number.isFinite(val) ? val : fallback;
    };
    this.request.z_abs = readNum('#lt-zabs', this.request.z_abs);
    this.request.v_window_kms = readNum('#lt-vwin', this.request.v_window_kms);
    this.request.v_int_min_kms = readNum('#lt-vmin', this.request.v_int_min_kms);
    this.request.v_int_max_kms = readNum('#lt-vmax', this.request.v_int_max_kms);
    this.request.resolving_power = readNum('#lt-res', this.request.resolving_power);
    this.request.snr = readNum('#lt-snr', this.request.snr);
  }

  private drawCanvases(): void {
    if (!this.result || this.activeTab === 'lab') return;
    if (this.activeTab === 'stack') {
      const canvas = this.el.querySelector<HTMLCanvasElement>('#lt-stack-canvas');
      if (canvas) {
        this.drawVelocityStack(canvas, this.result);
        this.resizeObserver = observeElementResize(canvas, () => {
          if (this.result) this.drawVelocityStack(canvas, this.result);
        });
      }
    } else if (this.activeTab === 'aodm') {
      const canvas = this.el.querySelector<HTMLCanvasElement>('#lt-aodm-canvas');
      if (canvas) {
        this.drawAodmCurves(canvas, this.result);
        this.resizeObserver = observeElementResize(canvas, () => {
          if (this.result) this.drawAodmCurves(canvas, this.result);
        });
      }
    }
  }

  private drawVelocityStack(canvas: HTMLCanvasElement, res: LinetoolsToolkitResult): void {
    const prep = prepareHiDpiCanvas(canvas, { minSize: 16 });
    if (!prep) return;
    const { ctx, w, h } = prep;
    const light = this.isLightTheme();
    const palette = light ? PALETTE_LIGHT : PALETTE_DARK;

    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = light ? '#ffffff' : '#090e1a';
    ctx.fillRect(0, 0, w, h);

    const n = res.analyses.length;
    if (n === 0) return;

    const padL = 56;
    const padR = 16;
    const padT = 14;
    const padB = 34;
    const plotW = Math.max(80, w - padL - padR);
    const panelH = Math.max(46, (h - padT - padB) / n);
    const vMin = -res.v_window_kms;
    const vMax = res.v_window_kms;

    const xOf = (v: number) => padL + ((v - vMin) / Math.max(1, vMax - vMin)) * plotW;

    res.analyses.forEach((a, idx) => {
      const yTop = padT + idx * panelH;
      const yBot = yTop + panelH - 6;
      const yOf = (f: number) => {
        const clamped = Math.max(-0.15, Math.min(1.25, f));
        return yBot - ((clamped + 0.15) / 1.4) * (yBot - yTop);
      };

      // Integration window highlight
      const xInt0 = xOf(res.v_int_min_kms);
      const xInt1 = xOf(res.v_int_max_kms);
      ctx.fillStyle = light ? 'rgba(2, 132, 199, 0.08)' : 'rgba(56, 189, 248, 0.10)';
      ctx.fillRect(xInt0, yTop, xInt1 - xInt0, yBot - yTop);

      // Panel border
      ctx.strokeStyle = light ? '#cbd5e1' : 'rgba(148, 163, 184, 0.25)';
      ctx.lineWidth = 1;
      ctx.strokeRect(padL, yTop, plotW, yBot - yTop);

      // Continuum F = 1.0 dashed line
      ctx.save();
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = light ? '#94a3b8' : 'rgba(148, 163, 184, 0.45)';
      ctx.beginPath();
      ctx.moveTo(padL, yOf(1.0));
      ctx.lineTo(padL + plotW, yOf(1.0));
      ctx.stroke();

      // Systemic v = 0 line
      const x0 = xOf(0);
      ctx.strokeStyle = light ? '#64748b' : 'rgba(248, 250, 252, 0.35)';
      ctx.beginPath();
      ctx.moveTo(x0, yTop);
      ctx.lineTo(x0, yBot);
      ctx.stroke();
      ctx.restore();

      // Flux histogram step profile
      ctx.strokeStyle = palette[idx % palette.length];
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      a.slice.forEach((p, i) => {
        const x = xOf(p.v_kms);
        const y = yOf(p.flux);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();

      // Transition label & AODM summary
      ctx.fillStyle = light ? '#0f172a' : '#f1f5f9';
      ctx.font = `600 11px ${UI_SANS}`;
      ctx.textAlign = 'left';
      ctx.fillText(a.transition.id, padL + 8, yTop + 14);

      ctx.fillStyle = light ? '#334155' : '#cbd5e1';
      ctx.textAlign = 'right';
      const summary = joinInlineParts([`W_r = ${fmtFinite(a.ew_rest_ma, 0)} m\u212b`, `log\u2081\u2080 N\u2090 = ${fmtFinite(a.log_n_a, 2)}`]);
      ctx.fillText(summary, padL + plotW - 8, yTop + 14);

      // Y-axis ticks (0 and 1)
      ctx.fillStyle = light ? '#475569' : '#94a3b8';
      ctx.font = `10px ${UI_SANS}`;
      ctx.textAlign = 'right';
      ctx.fillText('1.0', padL - 6, yOf(1.0) + 3);
      ctx.fillText('0.0', padL - 6, yOf(0.0) + 3);
    });

    // Bottom velocity axis
    ctx.fillStyle = light ? '#0f172a' : '#cbd5e1';
    ctx.font = `11px ${UI_SANS}`;
    ctx.textAlign = 'center';
    for (let k = 0; k <= 4; k++) {
      const v = vMin + (k / 4) * (vMax - vMin);
      ctx.fillText(`${Math.round(v)}`, xOf(v), h - 18);
    }
    ctx.fillText('Rest-Frame Velocity v (km s\u207b\u00b9)', padL + plotW / 2, h - 4);
  }

  private drawAodmCurves(canvas: HTMLCanvasElement, res: LinetoolsToolkitResult): void {
    const prep = prepareHiDpiCanvas(canvas, { minSize: 16 });
    if (!prep) return;
    const { ctx, w, h } = prep;
    const light = this.isLightTheme();
    const palette = light ? PALETTE_LIGHT : PALETTE_DARK;

    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = light ? '#ffffff' : '#090e1a';
    ctx.fillRect(0, 0, w, h);

    const padL = 62;
    const padR = 20;
    const plotW = Math.max(80, w - padL - padR);
    const legendCols = Math.max(1, Math.floor((plotW - 12) / 96));
    const legendColW = Math.floor((plotW - 12) / legendCols);
    const legendRows = Math.max(1, Math.ceil(res.analyses.length / legendCols));
    const padT = 12 + legendRows * 15;
    const padB = 40;
    const plotH = Math.max(80, h - padT - padB);
    const vMin = res.v_int_min_kms - 40;
    const vMax = res.v_int_max_kms + 40;

    let yMin = 10.5;
    let yMax = 13.8;
    for (const a of res.analyses) {
      for (const p of a.slice) {
        if (p.v_kms >= vMin && p.v_kms <= vMax && p.n_a_v > 0) {
          const lg = Math.log10(p.n_a_v);
          if (Number.isFinite(lg)) {
            yMin = Math.min(yMin, Math.floor(lg));
            yMax = Math.max(yMax, Math.ceil(lg) + 0.3);
          }
        }
      }
    }

    const xOf = (v: number) => padL + ((v - vMin) / Math.max(1, vMax - vMin)) * plotW;
    const yOf = (lg: number) => padT + plotH - ((lg - yMin) / Math.max(0.5, yMax - yMin)) * plotH;

    // Integration window highlight [v_int_min_kms, v_int_max_kms]
    const xInt0 = xOf(res.v_int_min_kms);
    const xInt1 = xOf(res.v_int_max_kms);
    ctx.fillStyle = light ? 'rgba(2, 132, 199, 0.08)' : 'rgba(56, 189, 248, 0.10)';
    ctx.fillRect(xInt0, padT, xInt1 - xInt0, plotH);

    // Grid border
    ctx.strokeStyle = light ? '#e2e8f0' : 'rgba(148, 163, 184, 0.16)';
    ctx.lineWidth = 1;
    ctx.strokeRect(padL, padT, plotW, plotH);

    // Curves (break path across continuum noise gaps where n_a_v <= 0)
    res.analyses.forEach((a, idx) => {
      const color = palette[idx % palette.length];
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      let started = false;
      const satPts: Array<[number, number]> = [];
      for (const p of a.slice) {
        if (p.v_kms < vMin || p.v_kms > vMax) {
          started = false;
          continue;
        }
        if (p.n_a_v <= 0) {
          started = false;
          continue;
        }
        const lg = Math.log10(p.n_a_v);
        if (!Number.isFinite(lg)) {
          started = false;
          continue;
        }
        const x = xOf(p.v_kms);
        const y = yOf(Math.max(yMin, Math.min(yMax, lg)));
        if (!started) {
          ctx.moveTo(x, y);
          started = true;
        } else {
          ctx.lineTo(x, y);
        }
        if (p.saturated) {
          satPts.push([x, y]);
        }
      }
      ctx.stroke();

      // Mark saturated pixels with upward-pointing lower-limit triangles
      if (satPts.length > 0) {
        ctx.fillStyle = color;
        for (const [sx, sy] of satPts) {
          ctx.beginPath();
          ctx.moveTo(sx, sy - 4);
          ctx.lineTo(sx - 3, sy + 2);
          ctx.lineTo(sx + 3, sy + 2);
          ctx.closePath();
          ctx.fill();
        }
      }

      // Wrapped legend chip inside reserved top band (never clips off narrow canvases)
      const col = idx % legendCols;
      const row = Math.floor(idx / legendCols);
      const lx = padL + 6 + col * legendColW;
      const ly = 14 + row * 15;
      ctx.fillStyle = color;
      ctx.fillRect(lx, ly - 8, 10, 3);
      ctx.fillStyle = light ? '#0f172a' : '#e2e8f0';
      ctx.font = `600 10px ${UI_SANS}`;
      ctx.textAlign = 'left';
      ctx.fillText(a.transition.id, lx + 14, ly - 4);
    });

    // Axes labels
    ctx.fillStyle = light ? '#0f172a' : '#cbd5e1';
    ctx.font = `11px ${UI_SANS}`;
    ctx.textAlign = 'center';
    for (let k = 0; k <= 4; k++) {
      const v = vMin + (k / 4) * (vMax - vMin);
      ctx.fillText(`${Math.round(v)}`, xOf(v), h - 22);
    }
    ctx.fillText('Rest-Frame Velocity v (km s\u207b\u00b9)', padL + plotW / 2, h - 6);

    ctx.textAlign = 'right';
    for (let k = 0; k <= 3; k++) {
      const lg = yMin + (k / 3) * (yMax - yMin);
      ctx.fillText(lg.toFixed(1), padL - 8, yOf(lg) + 4);
    }
    ctx.save();
    ctx.translate(16, padT + plotH / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.textAlign = 'center';
    ctx.fillText('log\u2081\u2080 N\u2090(v) [cm\u207b\u00b2 (km s\u207b\u00b9)\u207b\u00b9]', 0, 0);
    ctx.restore();
  }
}
