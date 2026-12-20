import { triggerBlobDownload } from '../lib/exportUtils';
import { consumeEscapeEvent } from '../lib/modalOverlayGuard';
import { API_BASE } from '../api/client';
import { getToolkitGlassIcon } from '../icons/toolkitGlassIcons';
import { workspaceRouter } from '../state/workspaceRouter';
import { observeElementResize, prepareHiDpiCanvas } from '../utils/canvasHiDpi';
import { escapeHtml } from '../utils/mathFormat';
import { uisfx } from '../utils/uisfx';
import { UI_SANS } from '../utils/typography';

import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { bindRovingTablist } from '../lib/rovingTablist';
import { LabView } from './LabView';
import { renderSkeletonCardStack, renderSkeletonLines } from '../lib/skeletonMarkup';
import { fetchEnvs } from '../lib/managedEnvs';
import {
  TOOLKIT_UPLOAD_ACCEPT,
  exportToolkitJson,
  extractNumericTriplets,
  formatEngineProvenance,
  parseUploadedToolkitFile,
  triggerToolkitEnvInstall,
  type EngineProvenanceMode,
  type UploadedToolkitDataset,
} from '../lib/toolkitRealTools';
export type RbcodesContinuumBasis = 'legendre' | 'chebyshev';
export type RbcodesInstrumentId = 'cos' | 'hires' | 'uves' | 'muse' | 'jwst';

export interface RbcodesAbsorberComponent {
  v_offset_kms: number;
  log_n: number;
  b_kms: number;
}

export interface RbcodesToolkitRequest {
  preset_id: string;
  instrument: RbcodesInstrumentId;
  transition_name: string;
  rest_wavelength_a: number;
  f_osc: number;
  gamma_s_inv: number;
  z_abs: number;
  continuum_basis: RbcodesContinuumBasis;
  poly_order: number;
  sigma_clip_low: number;
  sigma_clip_high: number;
  max_clip_iters: number;
  v_min_kms: number;
  v_max_kms: number;
  slice_half_width_kms: number;
  snr: number;
  seed: number;
  components: RbcodesAbsorberComponent[];
  custom_spectrum?: {
    wavelength_obs_a: number[];
    flux: number[];
    error: number[];
  } | null;
  prefer_python_bridge: boolean;
}

export interface RbcodesInstrumentInfo {
  id: string;
  name: string;
  resolving_power: number;
  fwhm_kms: number;
  pixel_kms: number;
  default_snr: number;
  wavelength_coverage: string;
}

export interface RbcodesContinuumSummary {
  basis: RbcodesContinuumBasis;
  poly_order: number;
  poly_coeffs: number[];
  sigma_clip_low: number;
  sigma_clip_high: number;
  clip_iterations_used: number;
  n_continuum_pixels: number;
  n_clipped_pixels: number;
  continuum_rms: number;
  continuum_chi2_red: number;
}

export interface RbcodesMeasurements {
  v_min_kms: number;
  v_max_kms: number;
  n_window_pixels: number;
  ew_rest_a: number;
  ew_rest_err_a: number;
  ew_rest_ma: number;
  ew_rest_err_ma: number;
  ew_rest_3sigma_ma: number;
  ew_snr: number;
  col_density_aodm_cm2: number;
  col_density_aodm_err_cm2: number;
  log_n_aodm: number;
  log_n_aodm_err: number;
  log_n_3sigma: number;
  max_tau_a: number;
  saturated_pixel_count: number;
  is_saturated: boolean;
  v_centroid_kms: number;
  v_centroid_err_kms: number;
  v_05_kms: number;
  v_50_kms: number;
  v_95_kms: number;
  v_90_kms: number;
  v_dispersion_kms: number;
  v_asymmetry: number;
  measured_snr: number;
}

export interface RbcodesBridgeStatus {
  toolkit: string;
  native_available: boolean;
  native_engine_label: string;
  python_bridge_available: boolean;
  rbcodes_installed: boolean;
  rbcodes_version: string | null;
  linetools_installed: boolean;
  astropy_installed: boolean;
  scipy_installed: boolean;
  install_command: string;
  notes: string;
}

export interface RbcodesToolkitResponse {
  preset_id: string;
  engine_used: string;
  instrument: RbcodesInstrumentInfo;
  available_instruments: RbcodesInstrumentInfo[];
  transition_name: string;
  rest_wavelength_a: number;
  f_osc: number;
  gamma_s_inv: number;
  z_abs: number;
  continuum: RbcodesContinuumSummary;
  measurements: RbcodesMeasurements;
  wavelength_obs_a: number[];
  velocity_kms: number[];
  raw_flux: number[];
  raw_error: number[];
  continuum_flux: number[];
  normalized_flux: number[];
  normalized_error: number[];
  continuum_mask: boolean[];
  tau_a_profile: number[];
  n_a_profile: number[];
  run_rbcodes_py: string;
  bibtex: string;
}

export interface RbcodesPreset {
  readonly id: string;
  readonly name: string;
  readonly summary: string;
  readonly request: RbcodesToolkitRequest;
}

export const RBCODES_PRESETS: readonly RbcodesPreset[] = [
  {
    id: 'cos_ovi_cgm',
    name: 'HST/COS O VI 1032 (CGM Warm-Hot Halo)',
    summary: 'Two-component O VI 1031.93 A absorber at z = 0.226 with COS G130M LSF (R = 18000).',
    request: {
      preset_id: 'cos_ovi_cgm',
      instrument: 'cos',
      transition_name: 'O VI 1031.93',
      rest_wavelength_a: 1031.9261,
      f_osc: 0.13254,
      gamma_s_inv: 4.149e8,
      z_abs: 0.226,
      continuum_basis: 'legendre',
      poly_order: 3,
      sigma_clip_low: 2.0,
      sigma_clip_high: 3.0,
      max_clip_iters: 8,
      v_min_kms: -150,
      v_max_kms: 150,
      slice_half_width_kms: 600,
      snr: 18,
      seed: 1032,
      components: [
        { v_offset_kms: -42, log_n: 14.15, b_kms: 28 },
        { v_offset_kms: 36, log_n: 13.95, b_kms: 22 },
      ],
      prefer_python_bridge: false,
    },
  },
  {
    id: 'hires_mgii_outflow',
    name: 'Keck/HIRES Mg II 2796 (Cool Outflow)',
    summary: 'High-resolution R = 48000 three-cloud Mg II 2796.35 A outflow at z = 0.654.',
    request: {
      preset_id: 'hires_mgii_outflow',
      instrument: 'hires',
      transition_name: 'Mg II 2796.35',
      rest_wavelength_a: 2796.3543,
      f_osc: 0.6155,
      gamma_s_inv: 2.625e8,
      z_abs: 0.6542,
      continuum_basis: 'legendre',
      poly_order: 3,
      sigma_clip_low: 2.2,
      sigma_clip_high: 3.0,
      max_clip_iters: 8,
      v_min_kms: -140,
      v_max_kms: 95,
      slice_half_width_kms: 450,
      snr: 30,
      seed: 2796,
      components: [
        { v_offset_kms: -72, log_n: 12.75, b_kms: 11.5 },
        { v_offset_kms: -18, log_n: 13.15, b_kms: 14.0 },
        { v_offset_kms: 34, log_n: 12.55, b_kms: 9.0 },
      ],
      prefer_python_bridge: false,
    },
  },
  {
    id: 'uves_civ_highz',
    name: 'VLT/UVES C IV 1548 (Cosmic Noon CGM)',
    summary: 'Chebyshev continuum fit on R = 45000 multi-component C IV 1548.20 A at z = 2.148.',
    request: {
      preset_id: 'uves_civ_highz',
      instrument: 'uves',
      transition_name: 'C IV 1548.20',
      rest_wavelength_a: 1548.204,
      f_osc: 0.1899,
      gamma_s_inv: 2.643e8,
      z_abs: 2.148,
      continuum_basis: 'chebyshev',
      poly_order: 3,
      sigma_clip_low: 2.0,
      sigma_clip_high: 3.0,
      max_clip_iters: 8,
      v_min_kms: -160,
      v_max_kms: 130,
      slice_half_width_kms: 500,
      snr: 28,
      seed: 1548,
      components: [
        { v_offset_kms: -68, log_n: 13.45, b_kms: 14.0 },
        { v_offset_kms: 8, log_n: 13.85, b_kms: 18.0 },
        { v_offset_kms: 62, log_n: 13.3, b_kms: 12.5 },
      ],
      prefer_python_bridge: false,
    },
  },
  {
    id: 'muse_mgii_downbarrel',
    name: 'VLT/MUSE Mg II 2796 (Down-the-Barrel Wind)',
    summary: 'Blueshifted galactic wind trough at R = 3000 with broad v90 kinematics at z = 1.024.',
    request: {
      preset_id: 'muse_mgii_downbarrel',
      instrument: 'muse',
      transition_name: 'Mg II 2796.35',
      rest_wavelength_a: 2796.3543,
      f_osc: 0.6155,
      gamma_s_inv: 2.625e8,
      z_abs: 1.024,
      continuum_basis: 'legendre',
      poly_order: 2,
      sigma_clip_low: 2.0,
      sigma_clip_high: 3.0,
      max_clip_iters: 6,
      v_min_kms: -380,
      v_max_kms: 140,
      slice_half_width_kms: 900,
      snr: 24,
      seed: 2024,
      components: [
        { v_offset_kms: -165, log_n: 13.65, b_kms: 55.0 },
        { v_offset_kms: -25, log_n: 13.35, b_kms: 42.0 },
      ],
      prefer_python_bridge: false,
    },
  },
  {
    id: 'jwst_hi_lya_highz',
    name: 'JWST/NIRSpec C IV 1548 (EoR z = 5.42)',
    summary: 'High-redshift NIRSpec G235H/G395H absorption profile at z = 5.420 (R = 2700).',
    request: {
      preset_id: 'jwst_hi_lya_highz',
      instrument: 'jwst',
      transition_name: 'C IV 1548.20',
      rest_wavelength_a: 1548.204,
      f_osc: 0.1899,
      gamma_s_inv: 2.643e8,
      z_abs: 5.42,
      continuum_basis: 'chebyshev',
      poly_order: 2,
      sigma_clip_low: 2.0,
      sigma_clip_high: 3.0,
      max_clip_iters: 6,
      v_min_kms: -320,
      v_max_kms: 260,
      slice_half_width_kms: 1000,
      snr: 32,
      seed: 5420,
      components: [
        { v_offset_kms: -85, log_n: 14.1, b_kms: 48.0 },
        { v_offset_kms: 65, log_n: 13.8, b_kms: 38.0 },
      ],
      prefer_python_bridge: false,
    },
  },
] as const;

export const RBCODES_PRESET_IDS: readonly string[] = RBCODES_PRESETS.map((p) => p.id);

export function defaultRbcodesRequest(): RbcodesToolkitRequest {
  const base = RBCODES_PRESETS[0].request;
  return {
    ...base,
    components: base.components.map((c) => ({ ...c })),
  };
}

export function fmtFinite(val: number, digits = 2): string {
  if (!Number.isFinite(val)) return '--';
  const rounded = Number(val.toFixed(digits));
  if (Object.is(rounded, -0) || rounded === 0) return (0).toFixed(digits);
  return rounded < 0 ? `\u2212${Math.abs(rounded).toFixed(digits)}` : rounded.toFixed(digits);
}

export function fmtSigned(val: number, digits = 1): string {
  if (!Number.isFinite(val)) return '--';
  const rounded = Number(val.toFixed(digits));
  if (Object.is(rounded, -0) || rounded === 0) return (0).toFixed(digits);
  if (rounded > 0) return `+${rounded.toFixed(digits)}`;
  return `\u2212${Math.abs(rounded).toFixed(digits)}`;
}

export function buildRbcodesCsv(res: RbcodesToolkitResponse): string {
  const lines = [
    'wavelength_obs_a,velocity_kms,raw_flux,raw_error,continuum_flux,normalized_flux,normalized_error,continuum_mask,tau_a,n_a_cm2_per_kms',
  ];
  const n = res.velocity_kms.length;
  for (let i = 0; i < n; i++) {
    lines.push(
      [
        res.wavelength_obs_a[i]?.toFixed(5) ?? '',
        res.velocity_kms[i]?.toFixed(3) ?? '',
        res.raw_flux[i]?.toFixed(6) ?? '',
        res.raw_error[i]?.toFixed(6) ?? '',
        res.continuum_flux[i]?.toFixed(6) ?? '',
        res.normalized_flux[i]?.toFixed(6) ?? '',
        res.normalized_error[i]?.toFixed(6) ?? '',
        res.continuum_mask[i] ? '1' : '0',
        res.tau_a_profile[i]?.toFixed(6) ?? '',
        res.n_a_profile[i]?.toExponential(4) ?? '',
      ].join(','),
    );
  }
  return `${lines.join('\n')}\n`;
}

type ActiveTab = 'spectrum' | 'aodm' | 'code' | 'lab';

export interface RbcodesToolkitModalOptions {
  onNotify?: (title: string, subtitle?: string) => void;
  onPopOut?: () => void;
}

const STYLE_ID = 'rbcodes-toolkit-modal-styles';

function ensureStyles(): void {
  if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `
.rbc-tk-backdrop {
  position: fixed;
  inset: 0;
  z-index: var(--z-modal, 1200);
  background: rgba(3, 7, 18, 0.72);
  backdrop-filter: blur(8px);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 16px;
}
.rbc-tk-backdrop.hidden { display: none; }
.rbc-tk-backdrop.popout { padding: 0; background: var(--bg-base, #070b14); }
.rbc-tk-dialog {
  width: min(1260px, 96vw);
  height: min(860px, 92vh);
  background: var(--bg-surface, #0d1424);
  color: var(--text-primary, #e2e8f0);
  border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.22));
  border-radius: 16px;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  box-shadow: 0 28px 80px rgba(0, 0, 0, 0.55);
}
.rbc-tk-backdrop.popout .rbc-tk-dialog {
  width: 100vw;
  height: var(--vh, 100vh);
  border-radius: 0;
  border: none;
}
.rbc-tk-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 14px 18px;
  border-bottom: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.18));
  background: var(--bg-elevated, rgba(15, 23, 42, 0.86));
}
.rbc-tk-title-wrap {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
}
.rbc-tk-title {
  margin: 0;
  font-size: 16px;
  font-weight: 700;
  color: var(--text-primary, #f1f5f9);
}
.rbc-tk-subtitle {
  margin: 2px 0 0;
  font-size: 12px;
  color: var(--text-secondary, #94a3b8);
}
.rbc-tk-header-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}
.rbc-tk-badge {
  font-size: 11px;
  font-weight: 600;
  padding: 4px 10px;
  border-radius: 999px;
  border: 1px solid rgba(56, 189, 248, 0.35);
  background: rgba(14, 165, 233, 0.14);
  color: #7dd3fc;
  white-space: nowrap;
}
.rbc-tk-badge.bridge-ready {
  border-color: rgba(52, 211, 153, 0.45);
  background: rgba(16, 185, 129, 0.16);
  color: #6ee7b7;
}
.rbc-tk-icon-btn {
  min-height: 28px;
  min-width: 24px;
  background: transparent;
  color: var(--text-primary, #e2e8f0);
  border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.28));
  border-radius: 8px;
  padding: 6px 10px;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}
.rbc-tk-icon-btn:hover {
  background: rgba(148, 163, 184, 0.14);
}
.rbc-tk-icon-btn:focus-visible,
.rbc-tk-btn:focus-visible,
.rbc-tk-tab:focus-visible,
.rbc-tk-input:focus-visible,
.rbc-tk-select:focus-visible {
  outline: 2px solid #38bdf8;
  outline-offset: 2px;
}
.rbc-tk-body {
  display: grid;
  grid-template-columns: 310px 1fr;
  flex: 1;
  min-height: 0;
}
.rbc-tk-sidebar {
  border-right: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.18));
  padding: 14px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 12px;
  background: var(--bg-panel, rgba(10, 16, 30, 0.55));
}
.rbc-tk-section {
  border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.16));
  border-radius: 10px;
  padding: 10px 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.rbc-tk-section-title {
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--text-secondary, #94a3b8);
}
.rbc-tk-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.rbc-tk-row {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
}
.rbc-tk-label {
  font-size: 12px;
  color: var(--text-secondary, #cbd5e1);
}
.rbc-tk-input,
.rbc-tk-select {
  width: 100%;
  box-sizing: border-box;
  background: var(--bg-input, #0b1220);
  color: var(--text-primary, #f1f5f9);
  border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.28));
  border-radius: 7px;
  padding: 6px 8px;
  font-size: 12.5px;
}
.rbc-tk-btn-row {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
}
.rbc-tk-btn {
  min-height: 28px;
  min-width: 24px;
  padding: 8px 10px;
  border-radius: 8px;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.28));
  background: var(--bg-elevated, rgba(30, 41, 59, 0.85));
  color: var(--text-primary, #f1f5f9);
}
.rbc-tk-btn.primary {
  grid-column: 1 / -1;
  background: #0369a1;
  border-color: #075985;
  color: #ffffff;
}
.rbc-tk-btn.primary:hover { background: #075985; }
.rbc-tk-btn:hover:not(.primary) { background: rgba(148, 163, 184, 0.16); }
.rbc-tk-main {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  padding: 14px 16px;
  gap: 12px;
  overflow-y: auto;
}
.rbc-tk-kpi-grid {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 10px;
}
.rbc-tk-kpi {
  border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.18));
  border-radius: 10px;
  padding: 9px 11px;
  background: var(--bg-elevated, rgba(15, 23, 42, 0.65));
}
.rbc-tk-kpi-label {
  font-size: 11px;
  color: var(--text-secondary, #94a3b8);
}
.rbc-tk-kpi-val {
  font-size: 15px;
  font-weight: 700;
  color: var(--text-primary, #f8fafc);
  margin-top: 2px;
  font-variant-numeric: tabular-nums;
}
.rbc-tk-kpi-sub {
  font-size: 11px;
  color: var(--text-secondary, #94a3b8);
  margin-top: 2px;
}
.rbc-tk-tabs {
  display: flex;
  gap: 6px;
  border-bottom: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.18));
  padding-bottom: 8px;
}
.rbc-tk-tab {
  min-height: 28px;
  min-width: 24px;
  background: transparent;
  color: var(--text-secondary, #94a3b8);
  border: 1px solid transparent;
  border-radius: 8px;
  padding: 6px 12px;
  font-size: 12.5px;
  font-weight: 600;
  cursor: pointer;
}
.rbc-tk-tab[aria-selected="true"] {
  background: rgba(14, 165, 233, 0.18);
  border-color: rgba(56, 189, 248, 0.42);
  color: #e0f2fe;
}
.rbc-tk-panel { display: none; flex-direction: column; gap: 12px; flex: 1; min-height: 0; }
.rbc-tk-panel.active { display: flex; }
.rbc-tk-loading {
  border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.2));
  border-radius: 10px;
  padding: 14px;
  background: var(--bg-elevated, rgba(9, 14, 26, 0.85));
}
.rbc-tk-loading[hidden] { display: none; }
.rbc-tk-canvas-card {
  border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.2));
  border-radius: 10px;
  padding: 10px 12px;
  background: var(--bg-elevated, rgba(9, 14, 26, 0.85));
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.rbc-tk-canvas-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-secondary, #cbd5e1);
}
.rbc-tk-canvas-wrap {
  position: relative;
  width: 100%;
  height: 215px;
}
.rbc-tk-canvas-wrap.tall {
  height: 245px;
}
.rbc-tk-canvas {
  width: 100%;
  height: 100%;
  display: block;
}
.rbc-tk-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 12.5px;
}
.rbc-tk-table th,
.rbc-tk-table td {
  text-align: left;
  padding: 7px 10px;
  border-bottom: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.16));
}
.rbc-tk-table th {
  color: var(--text-secondary, #94a3b8);
  font-weight: 600;
  font-size: 11.5px;
}
.rbc-tk-code {
  margin: 0;
  padding: 12px;
  border-radius: 8px;
  background: #060b16;
  color: #e2e8f0;
  font-family: var(--font-mono);
  font-size: 11.5px;
  line-height: 1.45;
  overflow: auto;
  max-height: 260px;
  border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.2));
}
.rbc-tk-error {
  padding: 10px 12px;
  border-radius: 8px;
  background: rgba(220, 38, 38, 0.16);
  border: 1px solid rgba(248, 113, 113, 0.45);
  color: #fecaca;
  font-size: 12.5px;
}
.rbc-tk-error.hidden { display: none; }

[data-theme="light"] .rbc-tk-dialog {
  background: #ffffff;
  color: #0f172a;
  border-color: #cbd5e1;
}
[data-theme="light"] .rbc-tk-header {
  background: #f8fafc;
  border-bottom-color: #cbd5e1;
}
[data-theme="light"] .rbc-tk-sidebar {
  background: #f8fafc;
  border-right-color: #cbd5e1;
}
[data-theme="light"] .rbc-tk-badge {
  background: #e0f2fe;
  border-color: #0284c7;
  color: #0369a1;
}
[data-theme="light"] .rbc-tk-badge.bridge-ready {
  background: #d1fae5;
  border-color: #059669;
  color: #047857;
}
[data-theme="light"] .rbc-tk-kpi {
  background: #f8fafc;
  border-color: #cbd5e1;
}
[data-theme="light"] .rbc-tk-tab[aria-selected="true"] {
  background: #e0f2fe;
  border-color: #0284c7;
  color: #0c4a6e;
}
[data-theme="light"] .rbc-tk-canvas-card {
  background: #ffffff;
  border-color: #cbd5e1;
}
[data-theme="light"] .rbc-tk-loading {
  background: #ffffff;
  border-color: #cbd5e1;
}
[data-theme="light"] .rbc-tk-input,
[data-theme="light"] .rbc-tk-select {
  background: #ffffff;
  color: #0f172a;
  border-color: #94a3b8;
}
[data-theme="light"] .rbc-tk-btn:not(.primary) {
  background: #f1f5f9;
  color: #0f172a;
  border-color: #94a3b8;
}
[data-theme="light"] .rbc-tk-code {
  background: #f8fafc;
  color: #0f172a;
  border-color: #cbd5e1;
}
[data-theme="light"] .rbc-tk-error {
  background: #fef2f2;
  border-color: #dc2626;
  color: #991b1b;
}

@media (prefers-reduced-motion: reduce) {
  .rbc-tk-backdrop,
  .rbc-tk-dialog,
  .rbc-tk-btn,
  .rbc-tk-tab {
    transition: none !important;
    animation: none !important;
  }
}

@media (max-width: 960px) {
  .rbc-tk-body { grid-template-columns: 1fr; }
  .rbc-tk-kpi-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
.rbc-tk-body.rbc-tk-body-lab { grid-template-columns: 1fr; }
.rbc-tk-body.rbc-tk-body-lab .rbc-tk-sidebar,
.rbc-tk-body.rbc-tk-body-lab .rbc-tk-kpi-grid { display: none; }
`;
  document.head.appendChild(style);
}

export function fmtAxisFlux(v: number): string {
  if (!Number.isFinite(v)) return '--';
  const abs = Math.abs(v);
  if (abs > 0 && (abs < 1e-2 || abs >= 1e4)) {
    const s = v.toExponential(2);
    return v < 0 ? `\u2212${s.slice(1)}` : s;
  }
  return fmtFinite(v, 2);
}

export class RbcodesToolkitModal {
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
  private readonly opts: RbcodesToolkitModalOptions;
  private backdrop: HTMLDivElement | null = null;
  private isOpenFlag = false;
  private isPopout = false;
  private activeTab: ActiveTab = 'spectrum';
  private labView: LabView | null = null;
  private request: RbcodesToolkitRequest = defaultRbcodesRequest();
  private lastResult: RbcodesToolkitResponse | null = null;
  private bridgeStatus: RbcodesBridgeStatus | null = null;
  private cgmEnvReady = false;
  private activeEngineMode: EngineProvenanceMode = 'analytical_preview';
  private upstreamResult: Record<string, unknown> | null = null;
  private uploadedDataset: UploadedToolkitDataset | null = null;
  private installBusy = false;

  private runAbortController: AbortController | null = null;
  private statusAbortController: AbortController | null = null;
  private runRequestGen = 0;
  private statusRequestGen = 0;
  private resizeObservers: ResizeObserver[] = [];
  private previouslyFocused: HTMLElement | null = null;
  private readonly boundKeydown: (ev: KeyboardEvent) => void;

  constructor(opts: RbcodesToolkitModalOptions = {}) {
    this.opts = opts;
    this.el = typeof document !== 'undefined' ? document.createElement('div') : (null as unknown as HTMLDivElement);
    this.boundKeydown = (ev: KeyboardEvent) => {
      if (this.isOpenFlag && !this.isPopout && ev.key === 'Escape' && !ev.defaultPrevented) {
        consumeEscapeEvent(ev);
        this.close();
      }
    };
  }

  public isOpen(): boolean {
    return this.isOpenFlag;
  }

  public open(opts?: { popout?: boolean; presetId?: string | null }): void {
    ensureStyles();
    this.isPopout = Boolean(opts?.popout);
    if (opts?.presetId) {
      const preset = RBCODES_PRESETS.find((p) => p.id === opts.presetId);
      if (preset) {
        this.request = {
          ...preset.request,
          components: preset.request.components.map((c) => ({ ...c })),
        };
      }
    }
    this.mountIfNeeded();
    if (!this.backdrop) return;
    this.previouslyFocused =
      typeof document !== 'undefined' && document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    this.backdrop.classList.remove('hidden');
    this.backdrop.setAttribute('aria-hidden', 'false');
    (this.focusTrap ??= new ModalFocusTrap(this.el)).activate();
    this.backdrop.classList.toggle('popout', this.isPopout);
    this.q<HTMLButtonElement>('#rbc-popout-btn')?.classList.toggle('hidden', this.isPopout);
    this.isOpenFlag = true;
    uisfx.play('popover-open');
    document.addEventListener('keydown', this.boundKeydown);
    this.syncInputsFromRequest();
    this.q<HTMLButtonElement>('#rbc-close-btn')?.focus();
    void this.fetchBridgeStatus();
    void this.runAnalysis();
    this._bindRovingTablists();
    if (this.activeTab === 'lab') {
      this.switchTab('lab');
    }
  }

  public close(opts?: { silent?: boolean }): void {
    this._unbindRovingTablists();
    this.focusTrap?.deactivate({ restoreFocus: !opts?.silent });
    this.disposeLabView();
    if (!this.isOpenFlag) return;
    this.abortPendingRequests();
    this.isOpenFlag = false;
    if (!opts?.silent) uisfx.play('popover-close');
    document.removeEventListener('keydown', this.boundKeydown);
    this.backdrop?.classList.add('hidden');
    this.backdrop?.setAttribute('aria-hidden', 'true');
    if (this.previouslyFocused && typeof this.previouslyFocused.focus === 'function') {
      this.previouslyFocused.focus();
    }
    this.previouslyFocused = null;
  }

  public destroy(): void {
    this._unbindRovingTablists();
    this.focusTrap?.destroy();
    this.disposeLabView();
    this.close({ silent: true });
    for (const obs of this.resizeObservers) obs.disconnect();
    this.resizeObservers = [];
    this.backdrop?.remove();
    this.backdrop = null;
  }

  private ensureLabViewMounted(): void {
    const host = this.q<HTMLElement>('#rbc-panel-lab');
    if (!host) return;
    if (!this.labView) {
      this.labView = new LabView('rbcodes', {
        onNotify: this.opts.onNotify,
        onOpenBuiltin: () => this.switchTab('spectrum'),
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
    this.setColdLoadingVisible(false);
    this.runAbortController?.abort();
    this.runAbortController = null;
    this.statusAbortController?.abort();
    this.statusAbortController = null;
  }

  private setColdLoadingVisible(visible: boolean): void {
    const loadingEl = this.q<HTMLElement>('[data-rbc-loading]');
    const tbody = this.q<HTMLElement>('#rbc-kin-tbody');
    if (loadingEl) {
      if (visible) {
        loadingEl.innerHTML = renderSkeletonCardStack({
          label: 'Running rbcodes continuum fit and AODM analysis',
          cards: [
            { titleWidth: 48, lineWidths: [92, 84, 74] },
            { titleWidth: 40, lineWidths: [82, 66], compact: true },
          ],
        });
        loadingEl.hidden = false;
      } else {
        loadingEl.hidden = true;
        loadingEl.innerHTML = '';
      }
    }
    if (tbody && !this.lastResult) {
      if (visible) {
        tbody.innerHTML = `<tr><td colspan="4">${renderSkeletonLines({
          label: 'Loading rbcodes kinematics diagnostics',
          widths: [54, 84, 68],
        })}</td></tr>`;
      } else {
        tbody.innerHTML = '';
      }
    }
  }

  private q<T extends Element>(selector: string): T | null {
    return this.backdrop ? this.backdrop.querySelector<T>(selector) : null;
  }

  private mountIfNeeded(): void {
    if (this.backdrop || typeof document === 'undefined') return;
    const backdrop = this.el;
    backdrop.className = 'rbc-tk-backdrop hidden';
    backdrop.setAttribute('role', 'presentation');

    const presetOptions = RBCODES_PRESETS.map(
      (p) => `<option value="${escapeHtml(p.id)}">${escapeHtml(p.name)}</option>`,
    ).join('');

    const iconMarkup = getToolkitGlassIcon('rbcodes', 32);

    backdrop.innerHTML = `
      <div class="rbc-tk-dialog" role="dialog" aria-modal="true" aria-labelledby="rbc-tk-title">
        <div class="rbc-tk-header">
          <div class="rbc-tk-title-wrap">
            ${iconMarkup}
            <div>
              <h2 class="rbc-tk-title" id="rbc-tk-title">rbcodes CGM Absorption-Line Spectroscopy</h2>
              <p class="rbc-tk-subtitle">Interactive Legendre/Chebyshev continuum fitting, rest-frame equivalent width, AODM column density, and v<sub>90</sub> kinematics</p>
            </div>
          </div>
          <div class="rbc-tk-header-actions">
            <span class="rbc-tk-badge" id="rbc-bridge-badge">Analytical Preview</span>
            <button type="button" class="rbc-tk-btn" id="rbc-install-env-btn" data-action="install-env" data-cursor="pointer" data-tooltip="Install managed cgm Python environment with rbcodes" style="display:none;">Install Managed Env (cgm)</button>
            <button type="button" class="rbc-tk-btn" id="rbc-run-upstream-btn" data-action="run-upstream" data-cursor="pointer" data-tooltip="Execute with real upstream Python rbcodes package" style="display:none;">Run Upstream</button>
            <button type="button" class="rbc-tk-icon-btn" id="rbc-popout-btn" data-cursor="pointer" data-tooltip="Open rbcodes in dedicated window">Pop Out</button>
            <button type="button" class="rbc-tk-icon-btn" id="rbc-close-btn" data-cursor="pointer" data-tooltip="Close rbcodes toolkit (Esc)" aria-label="Close">Close</button>
          </div>
        </div>
        <div class="rbc-tk-body">
          <aside class="rbc-tk-sidebar">
            <div class="rbc-tk-section">
              <div class="rbc-tk-section-title">Sightline &amp; Instrument</div>
              <label class="rbc-tk-field">
                <span class="rbc-tk-label">Curated CGM/IGM Preset</span>
                <select class="rbc-tk-select" id="rbc-preset" data-cursor="pointer">${presetOptions}</select>
              </label>
              <label class="rbc-tk-field">
                <span class="rbc-tk-label">Spectrograph Preset</span>
                <select class="rbc-tk-select" id="rbc-instrument" data-cursor="pointer">
                  <option value="cos">HST/COS (R = 18000)</option>
                  <option value="hires">Keck/HIRES (R = 48000)</option>
                  <option value="uves">VLT/UVES (R = 45000)</option>
                  <option value="muse">VLT/MUSE (R = 3000)</option>
                  <option value="jwst">JWST/NIRSpec (R = 2700)</option>
                </select>
              </label>
              <div class="rbc-tk-row">
                <label class="rbc-tk-field">
                  <span class="rbc-tk-label">Redshift z<sub>abs</sub></span>
                  <input class="rbc-tk-input" id="rbc-zabs" type="number" step="any" min="-0.05" max="15" />
                </label>
                <label class="rbc-tk-field">
                  <span class="rbc-tk-label">Continuum S/N</span>
                  <input class="rbc-tk-input" id="rbc-snr" type="number" step="any" min="2" max="500" />
                </label>
              </div>
            </div>

            <div class="rbc-tk-section">
              <div class="rbc-tk-section-title">Continuum Fit &amp; Sigma-Clipping</div>
              <div class="rbc-tk-row">
                <label class="rbc-tk-field">
                  <span class="rbc-tk-label">Basis</span>
                  <select class="rbc-tk-select" id="rbc-basis" data-cursor="pointer">
                    <option value="legendre">Legendre</option>
                    <option value="chebyshev">Chebyshev</option>
                  </select>
                </label>
                <label class="rbc-tk-field">
                  <span class="rbc-tk-label">Poly Order</span>
                  <input class="rbc-tk-input" id="rbc-order" type="number" step="1" min="0" max="6" />
                </label>
              </div>
              <div class="rbc-tk-row">
                <label class="rbc-tk-field">
                  <span class="rbc-tk-label">&sigma; Clip Low</span>
                  <input class="rbc-tk-input" id="rbc-clip-lo" type="number" step="any" min="0.5" max="10" />
                </label>
                <label class="rbc-tk-field">
                  <span class="rbc-tk-label">&sigma; Clip High</span>
                  <input class="rbc-tk-input" id="rbc-clip-hi" type="number" step="any" min="0.5" max="10" />
                </label>
              </div>
            </div>

            <div class="rbc-tk-section">
              <div class="rbc-tk-section-title">Velocity Integration Window</div>
              <div class="rbc-tk-row">
                <label class="rbc-tk-field">
                  <span class="rbc-tk-label">v<sub>min</sub> (km s<sup>&minus;1</sup>)</span>
                  <input class="rbc-tk-input" id="rbc-vmin" type="number" step="any" min="-5000" max="5000" />
                </label>
                <label class="rbc-tk-field">
                  <span class="rbc-tk-label">v<sub>max</sub> (km s<sup>&minus;1</sup>)</span>
                  <input class="rbc-tk-input" id="rbc-vmax" type="number" step="any" min="-5000" max="5000" />
                </label>
              </div>
            </div>

            <div class="rbc-tk-section">
              <div class="rbc-tk-section-title">Execution Engine</div>
              <label class="rbc-tk-field" data-cursor="pointer" style="flex-direction:row;align-items:center;gap:8px;">
                <input type="checkbox" id="rbc-prefer-python" data-cursor="pointer" />
                <span class="rbc-tk-label">Use Python rbcodes bridge (Legendre)</span>
              </label>
              <div id="rbc-install-row" style="margin-top:6px;">
                <button type="button" class="rbc-tk-btn" id="rbc-install-cgm-btn" data-cursor="pointer" data-tooltip="Install managed cgm environment containing rongmon/rbcodes">Install rbcodes Env</button>
              </div>
            </div>

            <div class="rbc-tk-btn-row">
              <button type="button" class="rbc-tk-btn primary" id="rbc-run-btn" data-cursor="pointer">Run Spectroscopy Fit</button>
              <button type="button" class="rbc-tk-btn" id="rbc-csv-btn" data-cursor="pointer" data-tooltip="Download velocity profile CSV">Export CSV</button>
              <button type="button" class="rbc-tk-btn" id="rbc-json-btn" data-cursor="pointer" data-tooltip="Download full analysis JSON">Export JSON</button>
              <button type="button" class="rbc-tk-btn" id="rbc-py-btn" data-cursor="pointer" data-tooltip="Download reproducible run_rbcodes.py">Export Python</button>
              <button type="button" class="rbc-tk-btn" id="rbc-bib-btn" data-cursor="pointer" data-tooltip="Copy BibTeX citations">Copy BibTeX</button>
            </div>

            <div class="rbc-tk-section">
              <div class="rbc-tk-section-title">User Spectrum Data</div>
              <input id="rbc-upload-input" type="file" accept="${TOOLKIT_UPLOAD_ACCEPT}" data-input="upload-file" style="display:none;" />
              <div style="display:flex;gap:6px;">
                <button type="button" class="rbc-tk-btn" id="rbc-upload-btn" data-action="upload-file" data-cursor="pointer" style="flex:1;" data-tooltip="Upload 1D spectrum CSV, TSV, JSON, FITS, or HDF5">Upload CSV / FITS / JSON / HDF5</button>
                <button type="button" class="rbc-tk-btn" id="rbc-clear-upload-btn" data-action="clear-upload" data-cursor="pointer" style="display:none;">Clear</button>
              </div>
              <div class="rbc-tk-label" id="rbc-upload-status" data-role="upload-status">No user spectrum loaded</div>
            </div>
          </aside>

          <main class="rbc-tk-main">
            <div class="rbc-tk-error hidden" id="rbc-error" role="alert"></div>
            <div class="rbc-tk-kpi-grid" id="rbc-kpi-grid">
              <div class="rbc-tk-kpi">
                <div class="rbc-tk-kpi-label">Rest Equivalent Width W<sub>r</sub></div>
                <div class="rbc-tk-kpi-val" id="rbc-kpi-ew">--</div>
                <div class="rbc-tk-kpi-sub" id="rbc-kpi-ew-sub">3&sigma; limit: --</div>
              </div>
              <div class="rbc-tk-kpi">
                <div class="rbc-tk-kpi-label">AODM log<sub>10</sub>(N / cm<sup>&minus;2</sup>)</div>
                <div class="rbc-tk-kpi-val" id="rbc-kpi-logn">--</div>
                <div class="rbc-tk-kpi-sub" id="rbc-kpi-logn-sub">Peak &tau;<sub>a</sub>: --</div>
              </div>
              <div class="rbc-tk-kpi">
                <div class="rbc-tk-kpi-label">Centroid Velocity v<sub>cent</sub></div>
                <div class="rbc-tk-kpi-val" id="rbc-kpi-vcent">--</div>
                <div class="rbc-tk-kpi-sub" id="rbc-kpi-vcent-sub">km s<sup>&minus;1</sup></div>
              </div>
              <div class="rbc-tk-kpi">
                <div class="rbc-tk-kpi-label">Kinematic Width v<sub>90</sub></div>
                <div class="rbc-tk-kpi-val" id="rbc-kpi-v90">--</div>
                <div class="rbc-tk-kpi-sub" id="rbc-kpi-v90-sub">[v<sub>05</sub>, v<sub>95</sub>]: --</div>
              </div>
              <div class="rbc-tk-kpi">
                <div class="rbc-tk-kpi-label">Continuum Fit RMS</div>
                <div class="rbc-tk-kpi-val" id="rbc-kpi-cont">--</div>
                <div class="rbc-tk-kpi-sub" id="rbc-kpi-cont-sub">&chi;<sup>2</sup><sub>&nu;</sub>: --</div>
              </div>
            </div>

            <div class="rbc-tk-tabs" role="tablist" aria-label="rbcodes analysis views">
              <button type="button" class="rbc-tk-tab" role="tab" id="rbc-tab-spectrum" aria-controls="rbc-panel-spectrum" aria-selected="true" tabindex="0" data-tab="spectrum" data-cursor="pointer">Spectrum &amp; Continuum</button>
              <button type="button" class="rbc-tk-tab" role="tab" id="rbc-tab-aodm" aria-controls="rbc-panel-aodm" aria-selected="false" tabindex="-1" data-tab="aodm" data-cursor="pointer">AODM &amp; Kinematics</button>
              <button type="button" class="rbc-tk-tab" role="tab" id="rbc-tab-code" aria-controls="rbc-panel-code" aria-selected="false" tabindex="-1" data-tab="code" data-cursor="pointer">Python &amp; BibTeX</button>
              <button type="button" class="rbc-tk-tab" role="tab" id="rbc-tab-lab" aria-controls="rbc-panel-lab" aria-selected="false" tabindex="-1" data-tab="lab" data-cursor="pointer" data-tooltip="Runs rbcodes itself on your spectrum">Your data</button>
            </div>

            <div class="rbc-tk-loading" data-rbc-loading hidden></div>

            <section class="rbc-tk-panel active" id="rbc-panel-spectrum" role="tabpanel" aria-labelledby="rbc-tab-spectrum">
              <div class="rbc-tk-canvas-card">
                <div class="rbc-tk-canvas-title" id="rbc-raw-title">Raw Flux &amp; Sigma-Clipped Polynomial Continuum</div>
                <div class="rbc-tk-canvas-wrap">
                  <canvas role="img" class="rbc-tk-canvas" id="rbc-raw-canvas" data-cursor="crosshair" aria-label="Raw Flux & Sigma-Clipped Polynomial Continuum plot"></canvas>
                </div>
              </div>
              <div class="rbc-tk-canvas-card">
                <div class="rbc-tk-canvas-title" id="rbc-norm-title">Continuum-Normalized Flux, Equivalent Width Window &amp; v<sub>90</sub> Calipers</div>
                <div class="rbc-tk-canvas-wrap">
                  <canvas role="img" class="rbc-tk-canvas" id="rbc-norm-canvas" data-cursor="crosshair" aria-label="Continuum-Normalized Flux, Equivalent Width Window & v 90 Calipers plot"></canvas>
                </div>
              </div>
            </section>

            <section class="rbc-tk-panel" id="rbc-panel-aodm" role="tabpanel" aria-labelledby="rbc-tab-aodm">
              <div class="rbc-tk-canvas-card">
                <div class="rbc-tk-canvas-title">Apparent Optical Depth &tau;<sub>a</sub>(v) &amp; Cumulative Profile</div>
                <div class="rbc-tk-canvas-wrap tall">
                  <canvas role="img" class="rbc-tk-canvas" id="rbc-aodm-canvas" data-cursor="crosshair" aria-label="Rbcodes rbc aodm plot"></canvas>
                </div>
              </div>
              <div class="rbc-tk-canvas-card">
                <div class="rbc-tk-canvas-title">Absorption-Line Kinematics &amp; Continuum Diagnostics Table</div>
                <table class="rbc-tk-table">
                  <thead>
                    <tr>
                      <th>Diagnostic</th>
                      <th>Measured Value</th>
                      <th>Uncertainty / Range</th>
                      <th>Notes</th>
                    </tr>
                  </thead>
                  <tbody id="rbc-kin-tbody"></tbody>
                </table>
              </div>
            </section>

            <section class="rbc-tk-panel" id="rbc-panel-code" role="tabpanel" aria-labelledby="rbc-tab-code">
              <div class="rbc-tk-canvas-card">
                <div class="rbc-tk-canvas-title">Canonical rongmon/rbcodes Python Script (run_rbcodes.py)</div>
                <pre class="rbc-tk-code" id="rbc-py-code"></pre>
              </div>
              <div class="rbc-tk-canvas-card">
                <div class="rbc-tk-canvas-title">BibTeX Citations</div>
                <pre class="rbc-tk-code" id="rbc-bib-code"></pre>
              </div>
            </section>

            <section class="rbc-tk-panel" id="rbc-panel-lab" role="tabpanel" aria-labelledby="rbc-tab-lab" data-rbc-lab-host></section>
          </main>
        </div>
      </div>
    `;

    backdrop.addEventListener('click', (ev) => {
      if (ev.target === backdrop && !this.isPopout) {
        this.close();
      }
    });

    document.body.appendChild(backdrop);
    this.backdrop = backdrop;
    this.bindEvents();
  }

  private bindEvents(): void {
    this.q<HTMLButtonElement>('#rbc-close-btn')?.addEventListener('click', () => {
      this.close();
    });
    this.q<HTMLButtonElement>('#rbc-popout-btn')?.addEventListener('click', () => {
      if (this.opts.onPopOut) {
        this.opts.onPopOut();
      } else {
        workspaceRouter.popOutToolkit('rbcodes');
      }
    });

    this.q<HTMLSelectElement>('#rbc-preset')?.addEventListener('change', (ev) => {
      const id = (ev.target as HTMLSelectElement).value;
      const preset = RBCODES_PRESETS.find((p) => p.id === id);
      if (preset) {
        this.request = {
          ...preset.request,
          components: preset.request.components.map((c) => ({ ...c })),
        };
        this.syncInputsFromRequest();
        void this.runAnalysis();
      }
    });

    this.q<HTMLButtonElement>('#rbc-run-btn')?.addEventListener('click', () => {
      this.readInputsIntoRequest();
      this.request.prefer_python_bridge = false;
      this.activeEngineMode = 'analytical_preview';
      this.renderEngineBadge();
      void this.runAnalysis();
    });

    this.q<HTMLButtonElement>('#rbc-install-env-btn')?.addEventListener('click', () => {
      void this.installManagedEnv();
    });

    this.q<HTMLButtonElement>('#rbc-run-upstream-btn')?.addEventListener('click', () => {
      this.readInputsIntoRequest();
      void this.runUpstreamRbcodes();
    });

    this.q<HTMLButtonElement>('#rbc-upload-btn')?.addEventListener('click', () => {
      const inp = this.q<HTMLInputElement>('#rbc-upload-input');
      if (inp) {
        inp.value = '';
        inp.click();
      }
    });

    this.q<HTMLInputElement>('#rbc-upload-input')?.addEventListener('change', (ev) => {
      const file = (ev.target as HTMLInputElement).files?.[0];
      if (file) void this.handleUploadedFile(file);
    });

    this.q<HTMLButtonElement>('#rbc-clear-upload-btn')?.addEventListener('click', () => {
      this.uploadedDataset = null;
      this.request.custom_spectrum = null;
      this.syncUploadUi();
      void this.runAnalysis();
    });

    this.q<HTMLInputElement>('#rbc-prefer-python')?.addEventListener('change', (ev) => {
      this.request.prefer_python_bridge = (ev.target as HTMLInputElement).checked;
      void this.runAnalysis();
    });

    this.q<HTMLButtonElement>('#rbc-install-cgm-btn')?.addEventListener('click', () => {
      void this.installManagedEnv();
    });

    this.q<HTMLButtonElement>('#rbc-csv-btn')?.addEventListener('click', () => {
      if (!this.lastResult) return;
      const csv = buildRbcodesCsv(this.lastResult);
      triggerBlobDownload(
        new Blob([csv], { type: 'text/csv;charset=utf-8' }),
        `rbcodes_${this.lastResult.preset_id}.csv`,
      );
      this.opts.onNotify?.('Exported CSV', `rbcodes_${this.lastResult.preset_id}.csv`);
    });

    this.q<HTMLButtonElement>('#rbc-json-btn')?.addEventListener('click', () => {
      if (!this.lastResult) return;
      const prov = this.currentProvenance();
      exportToolkitJson(
        `rbcodes_${this.lastResult.preset_id}.json`,
        {
          toolkit: 'rbcodes',
          engine_mode: prov.mode,
          engine_label: prov.badgeText,
          env_group: 'cgm',
          upstream_version: this.bridgeStatus?.rbcodes_version ?? null,
          uploaded_file: this.uploadedDataset?.filename ?? null,
          uploaded_rows: this.uploadedDataset?.rowCount ?? 0,
        },
        this.request,
        {
          analytical_preview: this.lastResult,
          upstream: this.upstreamResult,
        },
      );
      this.opts.onNotify?.('Exported JSON', `rbcodes_${this.lastResult.preset_id}.json`);
    });

    this.q<HTMLButtonElement>('#rbc-py-btn')?.addEventListener('click', () => {
      if (!this.lastResult) return;
      triggerBlobDownload(
        new Blob([this.lastResult.run_rbcodes_py], { type: 'text/x-python;charset=utf-8' }),
        'run_rbcodes.py',
      );
      this.opts.onNotify?.('Exported Python Script', 'run_rbcodes.py');
    });

    this.q<HTMLButtonElement>('#rbc-bib-btn')?.addEventListener('click', () => {
      if (!this.lastResult) return;
      void navigator.clipboard?.writeText(this.lastResult.bibtex);
      this.opts.onNotify?.('Copied BibTeX', 'Bordoloi+22, Savage & Sembach 1991, Prochaska & Wolfe 1997');
    });

    const tabButtons = this.backdrop?.querySelectorAll<HTMLButtonElement>('.rbc-tk-tab') ?? [];
    for (const btn of tabButtons) {
      btn.addEventListener('click', () => {
        const tab = btn.dataset.tab as ActiveTab | undefined;
        if (tab) this.switchTab(tab);
      });
    }

    for (const canvasId of ['#rbc-raw-canvas', '#rbc-norm-canvas', '#rbc-aodm-canvas']) {
      const canvas = this.q<HTMLCanvasElement>(canvasId);
      if (canvas?.parentElement) {
        const obs = observeElementResize(canvas.parentElement, () => {
          if (this.lastResult && this.activeTab !== 'lab') this.renderCanvases(this.lastResult);
        });
        if (obs) this.resizeObservers.push(obs);
      }
    }
  }

  private switchTab(tab: ActiveTab): void {
    this.activeTab = tab;
    const tabs: ActiveTab[] = ['spectrum', 'aodm', 'code', 'lab'];
    for (const t of tabs) {
      const btn = this.q<HTMLButtonElement>(`#rbc-tab-${t}`);
      if (btn) {
        btn.setAttribute('aria-selected', t === tab ? 'true' : 'false');
        btn.setAttribute('tabindex', t === tab ? '0' : '-1');
      }
      this.q<HTMLElement>(`#rbc-panel-${t}`)?.classList.toggle('active', t === tab);
    }
    const isLab = tab === 'lab';
    this.q<HTMLElement>('.rbc-tk-body')?.classList.toggle('rbc-tk-body-lab', isLab);
    const badge = this.q<HTMLElement>('#rbc-bridge-badge');
    if (badge) badge.hidden = isLab;
    if (isLab) {
      this.ensureLabViewMounted();
      return;
    }
    if (this.lastResult) {
      this.renderCanvases(this.lastResult);
    }
  }

  private syncInputsFromRequest(): void {
    const setVal = (sel: string, v: string | number) => {
      const el = this.q<HTMLInputElement | HTMLSelectElement>(sel);
      if (el) el.value = String(v);
    };
    setVal('#rbc-preset', this.request.preset_id);
    setVal('#rbc-instrument', this.request.instrument);
    setVal('#rbc-zabs', this.request.z_abs);
    setVal('#rbc-snr', this.request.snr);
    setVal('#rbc-basis', this.request.continuum_basis);
    setVal('#rbc-order', this.request.poly_order);
    setVal('#rbc-clip-lo', this.request.sigma_clip_low);
    setVal('#rbc-clip-hi', this.request.sigma_clip_high);
    setVal('#rbc-vmin', this.request.v_min_kms);
    setVal('#rbc-vmax', this.request.v_max_kms);
    const pyToggle = this.q<HTMLInputElement>('#rbc-prefer-python');
    if (pyToggle) pyToggle.checked = Boolean(this.request.prefer_python_bridge);
  }

  private readNum(sel: string, fallback: number): number {
    const raw = this.q<HTMLInputElement>(sel)?.value.trim();
    if (!raw) return fallback;
    const n = Number(raw);
    return Number.isFinite(n) ? n : fallback;
  }

  private readInputsIntoRequest(): void {
    const inst = this.q<HTMLSelectElement>('#rbc-instrument')?.value as RbcodesInstrumentId | undefined;
    if (inst) this.request.instrument = inst;
    const basis = this.q<HTMLSelectElement>('#rbc-basis')?.value as RbcodesContinuumBasis | undefined;
    if (basis) this.request.continuum_basis = basis;

    this.request.z_abs = this.readNum('#rbc-zabs', this.request.z_abs);
    this.request.snr = this.readNum('#rbc-snr', this.request.snr);
    this.request.poly_order = Math.max(0, Math.min(6, Math.round(this.readNum('#rbc-order', this.request.poly_order))));
    const orderInput = this.q<HTMLInputElement>('#rbc-order');
    if (orderInput) orderInput.value = String(this.request.poly_order);
    this.request.sigma_clip_low = this.readNum('#rbc-clip-lo', this.request.sigma_clip_low);
    this.request.sigma_clip_high = this.readNum('#rbc-clip-hi', this.request.sigma_clip_high);
    this.request.v_min_kms = this.readNum('#rbc-vmin', this.request.v_min_kms);
    this.request.v_max_kms = this.readNum('#rbc-vmax', this.request.v_max_kms);
    const pyToggle = this.q<HTMLInputElement>('#rbc-prefer-python');
    if (pyToggle) this.request.prefer_python_bridge = pyToggle.checked;
  }

  private setError(msg: string | null): void {
    const el = this.q<HTMLElement>('#rbc-error');
    if (!el) return;
    if (!msg) {
      el.classList.add('hidden');
      el.textContent = '';
    } else {
      el.classList.remove('hidden');
      el.textContent = msg;
    }
  }

  private currentProvenance() {
    const installed = Boolean(this.bridgeStatus?.rbcodes_installed || this.cgmEnvReady);
    return formatEngineProvenance({
      toolkitName: 'rbcodes',
      packageLabel: 'rbcodes',
      envGroup: 'cgm',
      activeMode: this.activeEngineMode,
      upstreamInstalled: installed,
      upstreamVersion: this.bridgeStatus?.rbcodes_version ?? null,
      upstreamPrefix: 'Real Upstream',
    });
  }

  private renderEngineBadge(): void {
    const prov = this.currentProvenance();
    const badge = this.q<HTMLElement>('#rbc-bridge-badge');
    if (badge) {
      badge.classList.toggle('bridge-ready', prov.isUpstream);
      badge.textContent = prov.badgeText;
      badge.setAttribute('data-tooltip', prov.tooltip);
    }
    const installBtn = this.q<HTMLButtonElement>('#rbc-install-env-btn');
    if (installBtn) {
      installBtn.style.display = prov.installVisible ? 'inline-block' : 'none';
      installBtn.textContent = prov.installLabel;
    }
    const runUpstreamBtn = this.q<HTMLButtonElement>('#rbc-run-upstream-btn');
    if (runUpstreamBtn) {
      runUpstreamBtn.style.display = prov.upstreamInstalled ? 'inline-block' : 'none';
    }
  }

  private syncUploadUi(): void {
    const st = this.q<HTMLElement>('#rbc-upload-status');
    const clr = this.q<HTMLButtonElement>('#rbc-clear-upload-btn');
    if (st) {
      st.textContent = this.uploadedDataset ? this.uploadedDataset.summary : 'No user spectrum loaded';
    }
    if (clr) {
      clr.style.display = this.uploadedDataset ? 'inline-block' : 'none';
    }
  }

  private async handleUploadedFile(file: File): Promise<void> {
    this.setError(null);
    try {
      const ds = await parseUploadedToolkitFile(file);
      this.uploadedDataset = ds;
      const tri = extractNumericTriplets(
        ds,
        ['wave_a', 'wavelength', 'wave', 'lambda', 'vel', 'velocity'],
        ['flux', 'norm_flux', 'normalized_flux', 'value'],
        ['err', 'error', 'flux_err', 'sigma'],
      );
      if (tri && tri.xs.length >= 10) {
        const isVel = tri.xCol.toLowerCase().includes('vel');
        const cKms = 299792.458;
        const obsCenter = this.request.rest_wavelength_a * (1 + this.request.z_abs);
        const waveA = isVel
          ? tri.xs.map((v) => obsCenter * (1 + v / cKms))
          : tri.xs;
        this.request.custom_spectrum = {
          wavelength_obs_a: waveA,
          flux: tri.ys,
          error: tri.errs,
        };
      }
      this.syncUploadUi();
      this.opts.onNotify?.('Loaded user spectrum', ds.summary);
      if (this.request.custom_spectrum) {
        await this.runAnalysis();
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.setError(`Upload failed: ${msg}`);
    }
  }

  private async installManagedEnv(): Promise<void> {
    if (this.installBusy) return;
    this.installBusy = true;
    const btn = this.q<HTMLButtonElement>('#rbc-install-env-btn');
    if (btn) btn.disabled = true;
    const res = await triggerToolkitEnvInstall({
      envGroup: 'cgm',
      backendId: 'rbcodes',
      onProgress: (line) => {
        const st = this.q<HTMLElement>('#rbc-upload-status');
        if (st) st.textContent = `Installing cgm env: ${line.slice(0, 72)}`;
      },
    });
    this.installBusy = false;
    if (btn) btn.disabled = false;
    if (res.ok) {
      this.opts.onNotify?.('Installed cgm environment', 'Re-probing rbcodes...');
      await this.fetchBridgeStatus();
      this.syncUploadUi();
    } else {
      this.setError(`Managed env install failed: ${res.error ?? 'Unknown error'}`);
      this.syncUploadUi();
    }
  }

  private async runUpstreamRbcodes(): Promise<void> {
    this.setError(null);
    this.request.prefer_python_bridge = true;
    await this.runAnalysis();
    if (this.lastResult?.engine_used === 'python_rbcodes_bridge') {
      this.activeEngineMode = 'upstream';
      this.upstreamResult = {
        engine_used: this.lastResult.engine_used,
        measurements: this.lastResult.measurements,
      };
      this.renderEngineBadge();
      return;
    }
    if (this.lastResult) {
      try {
        const resp = await fetch(`${API_BASE}/api/upstream-spec/run-step`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            step: 'aodm',
            wave_a: this.lastResult.wavelength_obs_a,
            flux: this.lastResult.raw_flux,
            err: this.lastResult.raw_error,
            continuum: this.lastResult.continuum_flux,
            z_abs: this.lastResult.z_abs,
            rest_wave_a: this.lastResult.rest_wavelength_a,
            f_osc: this.lastResult.f_osc,
            gamma_s_inv: this.lastResult.gamma_s_inv,
            v_min_kms: this.request.v_min_kms,
            v_max_kms: this.request.v_max_kms,
          }),
        });
        const out = (await resp.json().catch(() => ({}))) as Record<string, unknown>;
        if (resp.ok && out.engine_mode === 'upstream') {
          this.upstreamResult = out;
          this.activeEngineMode = 'upstream';
          this.renderEngineBadge();
          this.opts.onNotify?.('Real Upstream rbcodes completed', 'AODM measured in managed cgm env');
          return;
        }
      } catch {
        // Fall through to honest Analytical Preview
      }
    }
    this.activeEngineMode = 'analytical_preview';
    this.renderEngineBadge();
  }

  private async fetchBridgeStatus(): Promise<void> {
    this.statusAbortController?.abort();
    const ctrl = new AbortController();
    this.statusAbortController = ctrl;
    const gen = ++this.statusRequestGen;

    try {
      const [resp, envs] = await Promise.all([
        fetch(`${API_BASE}/api/toolkits/rbcodes/status`, { signal: ctrl.signal }),
        fetchEnvs(false, { signal: ctrl.signal }).catch(() => null),
      ]);
      if (gen !== this.statusRequestGen) return;
      if (envs) {
        const cgm = envs.groups.find((g) => g.id === 'cgm');
        this.cgmEnvReady = cgm?.state === 'ready';
      }
      if (resp.ok) {
        this.bridgeStatus = (await resp.json()) as RbcodesBridgeStatus;
      }
      this.renderEngineBadge();
    } catch {
      // Ignore abort or offline probe errors
      this.renderEngineBadge();
    }
  }

  private async runAnalysis(): Promise<void> {
    this.runAbortController?.abort();
    const ctrl = new AbortController();
    this.runAbortController = ctrl;
    const gen = ++this.runRequestGen;
    this.setError(null);
    if (!this.lastResult) {
      this.setColdLoadingVisible(true);
    }

    try {
      const resp = await fetch(`${API_BASE}/api/toolkits/rbcodes/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(this.request),
        signal: ctrl.signal,
      });
      if (gen !== this.runRequestGen) return;
      if (!resp.ok) {
        this.setColdLoadingVisible(false);
        const errPayload = (await resp.json().catch(() => ({}))) as { error?: string };
        this.setError(errPayload.error ?? `rbcodes run failed (HTTP ${resp.status})`);
        return;
      }
      const data = (await resp.json()) as RbcodesToolkitResponse;
      if (gen !== this.runRequestGen) return;
      this.lastResult = data;
      this.setColdLoadingVisible(false);
      this.activeEngineMode = data.engine_used === 'python_rbcodes_bridge' ? 'upstream' : 'analytical_preview';
      this.renderEngineBadge();
      this.renderResult(data);
    } catch (err) {
      if (gen !== this.runRequestGen) return;
      this.setColdLoadingVisible(false);
      if ((err as Error)?.name === 'AbortError') return;
      this.setError(`Network error running rbcodes: ${(err as Error)?.message ?? String(err)}`);
    }
  }

  private renderResult(res: RbcodesToolkitResponse): void {
    this.activeEngineMode = res.engine_used === 'python_rbcodes_bridge' ? 'upstream' : 'analytical_preview';
    this.renderEngineBadge();
    const m = res.measurements;
    const c = res.continuum;

    const setText = (sel: string, text: string) => {
      const el = this.q<HTMLElement>(sel);
      if (el) el.textContent = text;
    };

    setText('#rbc-kpi-ew', `${fmtFinite(m.ew_rest_ma, 1)} \u00b1 ${fmtFinite(m.ew_rest_err_ma, 1)} m\u00c5`);
    setText('#rbc-kpi-ew-sub', `S/N = ${fmtFinite(m.ew_snr, 1)}, 3\u03c3 = ${fmtFinite(m.ew_rest_3sigma_ma, 1)} m\u00c5`);

    const satPrefix = m.is_saturated ? '>' : '';
    setText('#rbc-kpi-logn', `${satPrefix}${fmtFinite(m.log_n_aodm, 2)} \u00b1 ${fmtFinite(m.log_n_aodm_err, 2)}`);
    setText('#rbc-kpi-logn-sub', `Peak \u03c4_a = ${fmtFinite(m.max_tau_a, 2)}, 3\u03c3 = ${fmtFinite(m.log_n_3sigma, 2)}`);

    setText('#rbc-kpi-vcent', `${fmtSigned(m.v_centroid_kms, 1)} \u00b1 ${fmtFinite(m.v_centroid_err_kms, 1)}`);
    setText('#rbc-kpi-vcent-sub', `Median v50 = ${fmtSigned(m.v_50_kms, 1)} km s\u207b\u00b9`);

    setText('#rbc-kpi-v90', `${fmtFinite(m.v_90_kms, 1)} km s\u207b\u00b9`);
    setText('#rbc-kpi-v90-sub', `[${fmtSigned(m.v_05_kms, 0)}, ${fmtSigned(m.v_95_kms, 0)}] km s\u207b\u00b9`);

    setText('#rbc-kpi-cont', `${fmtFinite(c.continuum_rms * 100, 2)}%`);
    setText('#rbc-kpi-cont-sub', `Reduced \u03c7\u00b2 = ${fmtFinite(c.continuum_chi2_red, 2)}, Clipped: ${c.n_clipped_pixels} px`);

    const tbody = this.q<HTMLElement>('#rbc-kin-tbody');
    if (tbody) {
      const rows: Array<[string, string, string, string]> = [
        [
          'Rest Equivalent Width W_r',
          `${fmtFinite(m.ew_rest_ma, 2)} m\u00c5 (${fmtFinite(m.ew_rest_a, 4)} \u00c5)`,
          `\u00b1 ${fmtFinite(m.ew_rest_err_ma, 2)} m\u00c5`,
          `Detection S/N = ${fmtFinite(m.ew_snr, 1)}; 3\u03c3 limit = ${fmtFinite(m.ew_rest_3sigma_ma, 1)} m\u00c5`,
        ],
        [
          'AODM Column Density log\u2081\u2080 N',
          `${satPrefix}${fmtFinite(m.log_n_aodm, 3)} dex`,
          `\u00b1 ${fmtFinite(m.log_n_aodm_err, 3)} dex`,
          m.is_saturated
            ? `Saturated lower limit (${m.saturated_pixel_count} saturated pixels)`
            : `Unsaturated; 3\u03c3 upper limit = ${fmtFinite(m.log_n_3sigma, 2)} dex`,
        ],
        [
          'Centroid Velocity v_cent',
          `${fmtSigned(m.v_centroid_kms, 2)} km s\u207b\u00b9`,
          `\u00b1 ${fmtFinite(m.v_centroid_err_kms, 2)} km s\u207b\u00b9`,
          `Integration window [${fmtSigned(m.v_min_kms, 1)}, ${fmtSigned(m.v_max_kms, 1)}] km s\u207b\u00b9 (${m.n_window_pixels} px)`,
        ],
        [
          'Prochaska & Wolfe v_90 Width',
          `${fmtFinite(m.v_90_kms, 1)} km s\u207b\u00b9`,
          `v05 = ${fmtSigned(m.v_05_kms, 1)}, v95 = ${fmtSigned(m.v_95_kms, 1)}`,
          `Median v50 = ${fmtSigned(m.v_50_kms, 1)} km s\u207b\u00b9`,
        ],
        [
          'Velocity Dispersion & Asymmetry',
          `\u03c3_v = ${fmtFinite(m.v_dispersion_kms, 1)} km s\u207b\u00b9`,
          `A_v = ${fmtSigned(m.v_asymmetry, 3)}`,
          `Measured continuum S/N = ${fmtFinite(m.measured_snr, 1)} per pixel`,
        ],
        [
          'Continuum Polynomial Fit',
          `${c.basis.toUpperCase()} order ${c.poly_order}`,
          `RMS = ${fmtFinite(c.continuum_rms, 4)}`,
          `${c.n_continuum_pixels} continuum px (${c.n_clipped_pixels} clipped in ${c.clip_iterations_used} iters)`,
        ],
        [
          'Instrument & Transition',
          res.instrument.name,
          `R = ${fmtFinite(res.instrument.resolving_power, 0)} (FWHM ${fmtFinite(res.instrument.fwhm_kms, 1)} km s\u207b\u00b9)`,
          `${res.transition_name} (\u03bb\u2080 = ${fmtFinite(res.rest_wavelength_a, 2)} \u00c5, z = ${fmtFinite(res.z_abs, 4)})`,
        ],
        [
          'Execution Engine',
          res.engine_used === 'python_rbcodes_bridge' ? 'Upstream Python rbcodes' : 'Analytical Preview (Rust)',
          res.engine_used,
          res.engine_used === 'python_rbcodes_bridge'
            ? 'Measured via local rongmon/rbcodes Python bridge'
            : 'Self-contained Rust continuum/AODM Analytical Preview',
        ],
      ];
      tbody.innerHTML = rows
        .map(
          ([k, v, u, n]) =>
            `<tr><td>${escapeHtml(k)}</td><td>${escapeHtml(v)}</td><td>${escapeHtml(u)}</td><td>${escapeHtml(n)}</td></tr>`,
        )
        .join('');
    }

    setText('#rbc-py-code', res.run_rbcodes_py);
    setText('#rbc-bib-code', res.bibtex);

    if (this.activeTab !== 'lab') {
      this.renderCanvases(res);
    }
  }

  private isLightTheme(): boolean {
    return typeof document !== 'undefined' && document.documentElement.getAttribute('data-theme') === 'light';
  }

  private renderCanvases(res: RbcodesToolkitResponse): void {
    this.drawRawContinuumCanvas(res);
    this.drawNormalizedCanvas(res);
    this.drawAodmCanvas(res);
  }

  private drawRawContinuumCanvas(res: RbcodesToolkitResponse): void {
    const canvas = this.q<HTMLCanvasElement>('#rbc-raw-canvas');
    if (!canvas) return;
    const prep = prepareHiDpiCanvas(canvas, { minSize: 16 });
    if (!prep) return;
    const { ctx, w: width, h: height } = prep;
    const light = this.isLightTheme();

    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = light ? '#ffffff' : '#090e1a';
    ctx.fillRect(0, 0, width, height);

    const padL = 56;
    const padR = 18;
    const padT = 16;
    const padB = 34;
    const plotW = Math.max(10, width - padL - padR);
    const plotH = Math.max(10, height - padT - padB);

    const vel = res.velocity_kms;
    const flux = res.raw_flux;
    const cont = res.continuum_flux;
    const mask = res.continuum_mask;
    if (vel.length < 2) return;

    const vLo = vel[0];
    const vHi = vel[vel.length - 1];
    let fMin = Infinity;
    let fMax = -Infinity;
    for (let i = 0; i < flux.length; i++) {
      if (flux[i] < fMin) fMin = flux[i];
      if (flux[i] > fMax) fMax = flux[i];
      if (cont[i] < fMin) fMin = cont[i];
      if (cont[i] > fMax) fMax = cont[i];
    }
    const rawSpan = fMax - fMin;
    const scaleRef = Math.max(Math.abs(fMax), Math.abs(fMin));
    const ySpan = rawSpan > 0 ? rawSpan : Math.max(scaleRef * 0.2, 1e-30);
    const yMin = fMin - 0.1 * ySpan;
    const yMax = fMax + 0.12 * ySpan;

    const xOf = (v: number) => padL + ((v - vLo) / Math.max(1e-6, vHi - vLo)) * plotW;
    const yOf = (y: number) => padT + (1 - (y - yMin) / Math.max(1e-300, yMax - yMin)) * plotH;

    // Velocity window shading
    const wx0 = Math.max(padL, xOf(res.measurements.v_min_kms));
    const wx1 = Math.min(padL + plotW, xOf(res.measurements.v_max_kms));
    if (wx1 > wx0) {
      ctx.fillStyle = light ? 'rgba(2, 132, 199, 0.11)' : 'rgba(56, 189, 248, 0.13)';
      ctx.fillRect(wx0, padT, wx1 - wx0, plotH);
    }

    // Grid & axes
    ctx.strokeStyle = light ? '#cbd5e1' : 'rgba(148, 163, 184, 0.25)';
    ctx.lineWidth = 1;
    ctx.strokeRect(padL, padT, plotW, plotH);

    // Raw flux step line
    ctx.strokeStyle = light ? '#334155' : '#94a3b8';
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    for (let i = 0; i < vel.length; i++) {
      const x = xOf(vel[i]);
      const y = yOf(flux[i]);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();

    // Continuum mask dots (sampled for clarity)
    const stride = Math.max(1, Math.floor(vel.length / 90));
    for (let i = 0; i < vel.length; i += stride) {
      if (!mask[i]) continue;
      ctx.fillStyle = light ? '#059669' : '#34d399';
      ctx.beginPath();
      ctx.arc(xOf(vel[i]), yOf(flux[i]), 2.1, 0, Math.PI * 2);
      ctx.fill();
    }

    // Fitted continuum curve
    ctx.strokeStyle = light ? '#0284c7' : '#38bdf8';
    ctx.lineWidth = 2.0;
    ctx.beginPath();
    for (let i = 0; i < vel.length; i++) {
      const x = xOf(vel[i]);
      const y = yOf(cont[i]);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();

    // Axis labels
    ctx.fillStyle = light ? '#1e293b' : '#cbd5e1';
    ctx.font = `11px ${UI_SANS}`;
    ctx.textAlign = 'center';
    ctx.fillText('Rest-Frame Velocity (km s\u207b\u00b9)', padL + plotW * 0.5, height - 8);
    ctx.textAlign = 'right';
    ctx.fillText(fmtAxisFlux(yMax), padL - 6, padT + 10);
    ctx.fillText(fmtAxisFlux(yMin), padL - 6, padT + plotH);
    ctx.textAlign = 'left';
    ctx.fillText(`${fmtSigned(vLo, 0)}`, padL, padT + plotH + 14);
    ctx.textAlign = 'right';
    ctx.fillText(`${fmtSigned(vHi, 0)}`, padL + plotW, padT + plotH + 14);
  }

  private drawNormalizedCanvas(res: RbcodesToolkitResponse): void {
    const canvas = this.q<HTMLCanvasElement>('#rbc-norm-canvas');
    if (!canvas) return;
    const prep = prepareHiDpiCanvas(canvas, { minSize: 16 });
    if (!prep) return;
    const { ctx, w: width, h: height } = prep;
    const light = this.isLightTheme();

    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = light ? '#ffffff' : '#090e1a';
    ctx.fillRect(0, 0, width, height);

    const padL = 56;
    const padR = 18;
    const padT = 16;
    const padB = 34;
    const plotW = Math.max(10, width - padL - padR);
    const plotH = Math.max(10, height - padT - padB);

    const vel = res.velocity_kms;
    const nf = res.normalized_flux;
    if (vel.length < 2) return;

    const vLo = vel[0];
    const vHi = vel[vel.length - 1];
    const yMin = -0.1;
    const yMax = 1.3;
    const xOf = (v: number) => padL + ((v - vLo) / Math.max(1e-6, vHi - vLo)) * plotW;
    const yOf = (y: number) => padT + (1 - (y - yMin) / (yMax - yMin)) * plotH;

    // Continuum unity & zero reference lines
    ctx.strokeStyle = light ? 'rgba(100, 116, 139, 0.45)' : 'rgba(148, 163, 184, 0.35)';
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(padL, yOf(1.0));
    ctx.lineTo(padL + plotW, yOf(1.0));
    ctx.moveTo(padL, yOf(0.0));
    ctx.lineTo(padL + plotW, yOf(0.0));
    ctx.stroke();
    ctx.setLineDash([]);

    // Shaded equivalent width area inside [v_min, v_max]
    const m = res.measurements;
    ctx.fillStyle = light ? 'rgba(2, 132, 199, 0.22)' : 'rgba(56, 189, 248, 0.24)';
    ctx.beginPath();
    let started = false;
    let firstX = padL;
    let lastX = padL;
    for (let i = 0; i < vel.length; i++) {
      if (vel[i] < m.v_min_kms || vel[i] > m.v_max_kms) continue;
      const x = xOf(vel[i]);
      const y = yOf(Math.min(1.0, Math.max(yMin, nf[i])));
      if (!started) {
        firstX = x;
        ctx.moveTo(x, yOf(1.0));
        ctx.lineTo(x, y);
        started = true;
      } else {
        ctx.lineTo(x, y);
      }
      lastX = x;
    }
    if (started) {
      ctx.lineTo(lastX, yOf(1.0));
      ctx.lineTo(firstX, yOf(1.0));
      ctx.closePath();
      ctx.fill();
    }

    // Normalized flux profile
    ctx.strokeStyle = light ? '#0f172a' : '#f1f5f9';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    for (let i = 0; i < vel.length; i++) {
      const x = xOf(vel[i]);
      const y = yOf(Math.max(yMin, Math.min(yMax, nf[i])));
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();

    // v_05 and v_95 calipers + centroid velocity line
    const drawVLine = (v: number, color: string, dashed: boolean) => {
      const x = xOf(v);
      if (x < padL || x > padL + plotW) return;
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.4;
      ctx.setLineDash(dashed ? [4, 3] : []);
      ctx.beginPath();
      ctx.moveTo(x, padT);
      ctx.lineTo(x, padT + plotH);
      ctx.stroke();
      ctx.setLineDash([]);
    };
    drawVLine(m.v_05_kms, light ? '#059669' : '#34d399', true);
    drawVLine(m.v_95_kms, light ? '#059669' : '#34d399', true);
    drawVLine(m.v_centroid_kms, light ? '#d97706' : '#fbbf24', false);

    ctx.strokeStyle = light ? '#cbd5e1' : 'rgba(148, 163, 184, 0.25)';
    ctx.lineWidth = 1;
    ctx.strokeRect(padL, padT, plotW, plotH);

    ctx.fillStyle = light ? '#1e293b' : '#cbd5e1';
    ctx.font = `11px ${UI_SANS}`;
    ctx.textAlign = 'center';
    ctx.fillText('Rest-Frame Velocity (km s\u207b\u00b9)', padL + plotW * 0.5, height - 8);
    ctx.textAlign = 'right';
    ctx.fillText('1.0', padL - 6, yOf(1.0) + 4);
    ctx.fillText('0.0', padL - 6, yOf(0.0) + 4);
  }

  private drawAodmCanvas(res: RbcodesToolkitResponse): void {
    const canvas = this.q<HTMLCanvasElement>('#rbc-aodm-canvas');
    if (!canvas) return;
    const prep = prepareHiDpiCanvas(canvas, { minSize: 16 });
    if (!prep) return;
    const { ctx, w: width, h: height } = prep;
    const light = this.isLightTheme();

    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = light ? '#ffffff' : '#090e1a';
    ctx.fillRect(0, 0, width, height);

    const padL = 56;
    const padR = 40;
    const padT = 18;
    const padB = 34;
    const plotW = Math.max(10, width - padL - padR);
    const plotH = Math.max(10, height - padT - padB);

    const vel = res.velocity_kms;
    const tau = res.tau_a_profile;
    if (vel.length < 2) return;

    const vLo = vel[0];
    const vHi = vel[vel.length - 1];
    let maxTau = 0.25;
    for (const t of tau) {
      if (t > maxTau) maxTau = t;
    }
    maxTau *= 1.15;

    const xOf = (v: number) => padL + ((v - vLo) / Math.max(1e-6, vHi - vLo)) * plotW;
    const yOf = (t: number) => padT + (1 - t / maxTau) * plotH;
    const yOfCdf = (f: number) => padT + (1 - Math.max(0, Math.min(1, f))) * plotH;

    // Velocity window shading
    const m = res.measurements;
    const wx0 = Math.max(padL, xOf(m.v_min_kms));
    const wx1 = Math.min(padL + plotW, xOf(m.v_max_kms));
    if (wx1 > wx0) {
      ctx.fillStyle = light ? 'rgba(16, 185, 129, 0.12)' : 'rgba(52, 211, 153, 0.13)';
      ctx.fillRect(wx0, padT, wx1 - wx0, plotH);
    }

    // tau_a(v) curve
    ctx.strokeStyle = light ? '#0284c7' : '#38bdf8';
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    for (let i = 0; i < vel.length; i++) {
      const x = xOf(vel[i]);
      const y = yOf(Math.max(0, tau[i]));
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();

    // Cumulative optical-depth CDF curve inside [v_min_kms, v_max_kms]
    const winPts: Array<{ v: number; cum: number }> = [];
    let runningTau = 0;
    for (let i = 0; i < vel.length; i++) {
      if (vel[i] < m.v_min_kms || vel[i] > m.v_max_kms) continue;
      const dv =
        i === 0
          ? Math.abs(vel[1] - vel[0])
          : i === vel.length - 1
            ? Math.abs(vel[i] - vel[i - 1])
            : 0.5 * Math.abs(vel[i + 1] - vel[i - 1]);
      if (winPts.length === 0) {
        winPts.push({ v: vel[i] - 0.5 * dv, cum: 0 });
      }
      runningTau += Math.max(0, tau[i]) * Math.max(dv, 1e-6);
      winPts.push({ v: vel[i] + 0.5 * dv, cum: runningTau });
    }
    if (runningTau > 1e-12 && winPts.length >= 2) {
      ctx.strokeStyle = light ? '#d97706' : '#fbbf24';
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      for (let i = 0; i < winPts.length; i++) {
        const x = Math.max(padL, Math.min(padL + plotW, xOf(winPts[i].v)));
        const y = yOfCdf(winPts[i].cum / runningTau);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();

      // v_05, v_50, and v_95 cumulative percentile markers
      const drawMarker = (v: number, color: string, dashed: boolean) => {
        const x = xOf(v);
        if (x < padL || x > padL + plotW) return;
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.25;
        ctx.setLineDash(dashed ? [4, 3] : []);
        ctx.beginPath();
        ctx.moveTo(x, padT);
        ctx.lineTo(x, padT + plotH);
        ctx.stroke();
        ctx.setLineDash([]);
      };
      drawMarker(m.v_05_kms, light ? '#059669' : '#34d399', true);
      drawMarker(m.v_50_kms, light ? '#d97706' : '#fbbf24', false);
      drawMarker(m.v_95_kms, light ? '#059669' : '#34d399', true);
    }

    ctx.strokeStyle = light ? '#cbd5e1' : 'rgba(148, 163, 184, 0.25)';
    ctx.lineWidth = 1;
    ctx.strokeRect(padL, padT, plotW, plotH);

    ctx.fillStyle = light ? '#1e293b' : '#cbd5e1';
    ctx.font = `11px ${UI_SANS}`;
    ctx.textAlign = 'center';
    ctx.fillText('Rest-Frame Velocity (km s\u207b\u00b9)', padL + plotW * 0.5, height - 8);
    ctx.textAlign = 'right';
    ctx.fillText(fmtFinite(maxTau, 2), padL - 6, padT + 10);
    ctx.fillText('0.00', padL - 6, padT + plotH);
    ctx.textAlign = 'left';
    ctx.fillStyle = light ? '#b45309' : '#fbbf24';
    ctx.fillText('100%', padL + plotW + 4, padT + 10);
    ctx.fillText('0%', padL + plotW + 4, padT + plotH);
  }
}
