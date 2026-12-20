import { API_BASE } from '../api/client';
import { getToolkitGlassIcon } from '../icons/toolkitGlassIcons';
import { triggerBlobDownload } from '../lib/exportUtils';
import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { bindRovingTablist, syncRovingTablistState } from '../lib/rovingTablist';
import { LabView } from './LabView';
import { renderSkeletonCardStack, renderSkeletonLines } from '../lib/skeletonMarkup';
import { workspaceRouter } from '../state/workspaceRouter';
import { observeElementResize, prepareHiDpiCanvas } from '../utils/canvasHiDpi';
import { drawMathText } from '../utils/mathFormat';
import { UI_MONO, UI_SANS } from '../utils/typography';
import { uisfx } from '../utils/uisfx';
import {
  TOOLKIT_UPLOAD_WITH_HDF5_ACCEPT,
  exportToolkitJson,
  formatEngineProvenance,
  parseUploadedToolkitFile,
  triggerToolkitEnvInstall,
  type EngineProvenanceMode,
  type UploadedToolkitDataset,
} from '../lib/toolkitRealTools';
import {
  extractSpectrum1dFromDataset,
  type SedSpectrum1dPoint,
} from '../lib/sedSpectraRealTools';

export type GrizliGrismId =
  | 'niriss_gr150r'
  | 'niriss_gr150c'
  | 'nircam_wfss_f356w'
  | 'nircam_wfss_f444w'
  | 'hst_wfc3_g102'
  | 'hst_wfc3_g141';

/** Grism wavelength coverage in um (matches `GrismSpec` in crates/cgs-core/src/grizli_toolkit.rs). */
export const GRIZLI_GRISM_RANGE_UM: Record<GrizliGrismId, [number, number]> = {
  niriss_gr150r: [0.8, 2.22],
  niriss_gr150c: [0.8, 2.22],
  nircam_wfss_f356w: [3.135, 3.98],
  nircam_wfss_f444w: [3.88, 4.98],
  hst_wfc3_g102: [0.8, 1.15],
  hst_wfc3_g141: [1.075, 1.7],
};

/** Redshift that puts H-alpha (vacuum 6564.697 A) at the grism's band centre, on the z slider grid. */
export function grismCentreRedshift(grism: GrizliGrismId): number {
  const [lo, hi] = GRIZLI_GRISM_RANGE_UM[grism];
  const z = (0.5 * (lo + hi)) / 0.6564697 - 1;
  return Math.min(7, Math.max(0.4, Number((Math.round(z / 0.02) * 0.02).toFixed(2))));
}

export type GrizliTabId = 'beams' | 'spec_pz' | 'line_maps' | 'code' | 'lab';

export interface GrizliToolkitRequest {
  preset_id: string;
  grism: GrizliGrismId;
  z_true: number;
  z_min: number;
  z_max: number;
  n_z_grid: number;
  position_angles_deg: number[];
  continuum_mag_ab: number;
  uv_slope_beta: number;
  r_eff_arcsec: number;
  sersic_n: number;
  axis_ratio: number;
  line_flux_ha_1e17: number;
  line_flux_oiii_1e17: number;
  line_flux_oii_1e17: number;
  line_r_eff_scale: number;
  contam_strength: number;
  contam_offset_pix: number;
  exposure_s: number;
  snr_scale: number;
  seed: number;
  beams_fits_path?: string;
}

export interface GrizliBeam2D {
  pa_deg: number;
  disperser_label: string;
  n_wave: number;
  n_spatial: number;
  wave_um: number[];
  spatial_arcsec: number[];
  science_2d: number[];
  contam_model_2d: number[];
  clean_2d: number[];
  model_2d: number[];
  residual_2d: number[];
  contam_fraction: number;
  chi2_red: number;
}

export interface GrizliSpectrum1DPoint {
  wave_um: number;
  flux_flam_1e19: number;
  err_flam_1e19: number;
  model_flam_1e19: number;
  contam_flam_1e19: number;
  sensitivity: number;
}

export interface GrizliPzPoint {
  z: number;
  chi2: number;
  pdf: number;
  log_likelihood: number;
}

export interface GrizliRedshiftSummary {
  z_true: number;
  z_map: number;
  z_med: number;
  z_p16: number;
  z_p84: number;
  z_err_minus: number;
  z_err_plus: number;
  dz_over_1pz: number;
  chi2_min: number;
  chi2_continuum_only: number;
  delta_chi2: number;
  chi2_red: number;
  /** Redshift minimising grizli's Tanaka et al. (2018) risk. */
  z_risk: number;
  min_risk: number;
  n_lines_in_bandpass: number;
  /** Lines with measured S/N >= 5 at z_MAP. */
  n_lines_detected: number;
}

export interface GrizliLineMap2D {
  line_id: string;
  label: string;
  rest_wave_um: number;
  obs_wave_um: number;
  in_bandpass: boolean;
  flux_input_1e17: number;
  flux_recovered_1e17: number;
  flux_err_1e17: number;
  snr: number;
  ew_rest_angstrom: number;
  r_eff_line_arcsec: number;
  r_eff_cont_arcsec: number;
  r_eff_ratio: number;
  concentration_c: number;
  stamp_size: number;
  pixel_scale_arcsec: number;
  line_map_2d: number[];
  continuum_map_2d: number[];
}

export interface GrizliPreset {
  id: string;
  name: string;
  summary: string;
  request: GrizliToolkitRequest;
}

export interface GrizliBridgeStatus {
  native_available: boolean;
  native_engine: string;
  python_bridge_available: boolean;
  grizli_version: string | null;
  astropy_version: string | null;
  eazy_version: string | null;
  install_command: string;
  note: string;
}

export interface GrizliToolkitResponse {
  engine_mode?: string;
  preset_id: string;
  grism: GrizliGrismId;
  grism_label: string;
  telescope: string;
  instrument: string;
  disperser: string;
  wave_min_um: number;
  wave_max_um: number;
  spectral_r: number;
  dispersion_ang_per_pix: number;
  pixel_scale_arcsec: number;
  psf_fwhm_arcsec: number;
  position_angles_deg: number[];
  redshift_fit: GrizliRedshiftSummary;
  beams: GrizliBeam2D[];
  spectrum_1d: GrizliSpectrum1DPoint[];
  pz_grid: GrizliPzPoint[];
  line_maps: GrizliLineMap2D[];
  mean_contam_fraction: number;
  residual_rms: number;
  run_grizli_py: string;
  bibtex: string;
  presets: GrizliPreset[];
  elapsed_ms: number;
}

export const GRIZLI_PRESET_IDS = [
  'niriss_glass_z185',
  'nircam_fresco_z52',
  'nircam_eiger_z61',
  'hst_wfc3_g141_z135',
] as const;

export type GrizliPresetId = (typeof GRIZLI_PRESET_IDS)[number];

export const GRIZLI_PRESET_REQUESTS: Readonly<Record<GrizliPresetId, GrizliToolkitRequest>> = {
  niriss_glass_z185: {
    preset_id: 'niriss_glass_z185',
    grism: 'niriss_gr150r',
    z_true: 1.85,
    z_min: 0.4,
    z_max: 3.6,
    n_z_grid: 180,
    position_angles_deg: [0.0, 90.0],
    continuum_mag_ab: 23.4,
    uv_slope_beta: -1.5,
    r_eff_arcsec: 0.24,
    sersic_n: 1.2,
    axis_ratio: 0.68,
    line_flux_ha_1e17: 14.5,
    line_flux_oiii_1e17: 18.0,
    line_flux_oii_1e17: 8.5,
    line_r_eff_scale: 1.25,
    contam_strength: 0.85,
    contam_offset_pix: 2.2,
    exposure_s: 3600.0,
    snr_scale: 1.0,
    seed: 42,
  },
  nircam_fresco_z52: {
    preset_id: 'nircam_fresco_z52',
    grism: 'nircam_wfss_f444w',
    z_true: 5.2,
    z_min: 4.9,
    z_max: 6.5,
    n_z_grid: 180,
    position_angles_deg: [15.0, 105.0],
    continuum_mag_ab: 25.1,
    uv_slope_beta: -1.9,
    r_eff_arcsec: 0.16,
    sersic_n: 1.0,
    axis_ratio: 0.75,
    line_flux_ha_1e17: 9.2,
    line_flux_oiii_1e17: 14.0,
    line_flux_oii_1e17: 4.5,
    line_r_eff_scale: 1.35,
    contam_strength: 0.65,
    contam_offset_pix: -2.6,
    exposure_s: 7040.0,
    snr_scale: 1.0,
    seed: 108,
  },
  nircam_eiger_z61: {
    preset_id: 'nircam_eiger_z61',
    grism: 'nircam_wfss_f356w',
    z_true: 6.12,
    z_min: 5.3,
    z_max: 6.95,
    n_z_grid: 180,
    position_angles_deg: [30.0, 120.0],
    continuum_mag_ab: 25.6,
    uv_slope_beta: -2.1,
    r_eff_arcsec: 0.14,
    sersic_n: 0.9,
    axis_ratio: 0.72,
    line_flux_ha_1e17: 11.0,
    line_flux_oiii_1e17: 16.5,
    line_flux_oii_1e17: 3.8,
    line_r_eff_scale: 1.45,
    contam_strength: 0.7,
    contam_offset_pix: 2.8,
    exposure_s: 8800.0,
    snr_scale: 1.0,
    seed: 204,
  },
  hst_wfc3_g141_z135: {
    preset_id: 'hst_wfc3_g141_z135',
    grism: 'hst_wfc3_g141',
    z_true: 1.35,
    z_min: 0.7,
    z_max: 2.3,
    n_z_grid: 160,
    position_angles_deg: [20.0, 110.0, 200.0],
    continuum_mag_ab: 22.6,
    uv_slope_beta: -1.1,
    r_eff_arcsec: 0.38,
    sersic_n: 1.1,
    axis_ratio: 0.58,
    line_flux_ha_1e17: 22.0,
    line_flux_oiii_1e17: 15.0,
    line_flux_oii_1e17: 11.0,
    line_r_eff_scale: 1.3,
    contam_strength: 1.1,
    contam_offset_pix: 1.9,
    exposure_s: 4800.0,
    snr_scale: 1.0,
    seed: 311,
  },
};

export function formatGrizliSpectrumCsv(res: GrizliToolkitResponse): string {
  const lines = [
    'wave_um,flux_flam_1e19,err_flam_1e19,model_flam_1e19,contam_flam_1e19,sensitivity',
  ];
  for (const pt of res.spectrum_1d) {
    lines.push(
      [
        pt.wave_um.toFixed(6),
        pt.flux_flam_1e19.toFixed(6),
        pt.err_flam_1e19.toFixed(6),
        pt.model_flam_1e19.toFixed(6),
        pt.contam_flam_1e19.toFixed(6),
        pt.sensitivity.toFixed(5),
      ].join(','),
    );
  }
  return lines.join('\n') + '\n';
}

const STYLE_ID = 'hs-grizli-toolkit-styles';

function ensureStyles(): void {
  if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `
    .hs-grizli-backdrop {
      position: fixed;
      inset: 0;
      z-index: var(--z-modal);
      display: flex;
      align-items: center;
      justify-content: center;
      background: rgba(6, 10, 22, 0.74);
      backdrop-filter: blur(8px);
      padding: 16px;
      font-family: var(--font-sans);
    }
    .hs-grizli-backdrop[hidden] { display: none !important; }
    .hs-grizli-window {
      width: min(1220px, 96vw);
      height: min(860px, 92vh);
      display: flex;
      flex-direction: column;
      border-radius: 16px;
      overflow: hidden;
      background: var(--bg-panel, #0f1629);
      color: var(--text-primary, #eef3ff);
      border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.24));
      box-shadow: 0 24px 64px rgba(0, 0, 0, 0.45);
    }
    .hs-grizli-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 12px 18px;
      border-bottom: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.2));
      background: var(--bg-elevated, rgba(255, 255, 255, 0.03));
    }
    .hs-grizli-title-group {
      display: flex;
      align-items: center;
      gap: 12px;
      min-width: 0;
    }
    .hs-grizli-title {
      font-size: 16px;
      font-weight: 700;
      margin: 0;
      color: var(--text-primary, #eef3ff);
    }
    .hs-grizli-subtitle {
      font-size: 12px;
      margin: 2px 0 0;
      color: var(--text-secondary, #94a3b8);
    }
    .hs-grizli-actions {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-shrink: 0;
    }
    .hs-grizli-badge {
      font-size: 11px;
      font-family: var(--font-mono);
      padding: 4px 10px;
      border-radius: 999px;
      border: 1px solid var(--border-subtle, rgba(56, 189, 248, 0.35));
      background: var(--bg-surface, rgba(14, 165, 233, 0.14));
      color: var(--text-primary, #e0f2fe);
      white-space: nowrap;
    }
    .hs-grizli-btn {
      font-family: var(--font-sans);
      font-size: 12px;
      font-weight: 600;
      padding: 6px 12px;
      min-height: 24px;
      min-width: 24px;
      border-radius: 8px;
      border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.3));
      background: var(--bg-surface, rgba(255, 255, 255, 0.06));
      color: var(--text-primary, #eef3ff);
      cursor: pointer;
      transition: background 140ms ease, border-color 140ms ease;
    }
    .hs-grizli-btn:hover {
      background: var(--bg-hover, rgba(255, 255, 255, 0.12));
    }
    .hs-grizli-btn-primary {
      background: #0369a1;
      border-color: #075985;
      color: #ffffff;
    }
    .hs-grizli-btn-primary:hover {
      background: #075985;
    }
    .hs-grizli-body {
      flex: 1;
      min-height: 0;
      display: grid;
      grid-template-columns: 300px 1fr;
      overflow: hidden;
    }
    .hs-grizli-body.hs-grizli-body-lab {
      grid-template-columns: 1fr;
    }
    .hs-grizli-body.hs-grizli-body-lab .hs-grizli-controls,
    .hs-grizli-body.hs-grizli-body-lab [data-role="kpi-row"],
    .hs-grizli-body.hs-grizli-body-lab [data-role="error-banner"],
    .hs-grizli-body.hs-grizli-body-lab [data-role="pa-selector"] {
      display: none;
    }
    .hs-grizli-window.hs-grizli-mode-lab [data-role="bridge-badge"],
    .hs-grizli-window.hs-grizli-mode-lab [data-action="install-env"],
    .hs-grizli-window.hs-grizli-mode-lab [data-action="run-upstream"] {
      display: none !important;
    }
    .hs-grizli-controls {
      padding: 14px 16px;
      border-right: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.2));
      overflow-y: auto;
      display: flex;
      flex-direction: column;
      gap: 10px;
      background: var(--bg-elevated, rgba(255, 255, 255, 0.02));
    }
    .hs-grizli-field {
      display: flex;
      flex-direction: column;
      gap: 4px;
    }
    .hs-grizli-field label {
      font-size: 11px;
      font-weight: 600;
      color: var(--text-secondary, #cbd5e1);
      display: flex;
      justify-content: space-between;
      gap: 8px;
    }
    .hs-grizli-field output {
      font-family: var(--font-mono);
      color: var(--text-primary, #f8fafc);
    }
    .hs-grizli-select, .hs-grizli-input {
      width: 100%;
      font-family: var(--font-sans);
      font-size: 12px;
      padding: 6px 8px;
      min-height: 24px;
      border-radius: 6px;
      border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.3));
      background: var(--bg-input, rgba(15, 23, 42, 0.75));
      color: var(--text-primary, #f8fafc);
    }
    .hs-grizli-stage {
      display: flex;
      flex-direction: column;
      min-width: 0;
      min-height: 0;
      padding: 12px 16px;
      gap: 10px;
      overflow-y: auto;
    }
    .hs-grizli-kpi-row {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 8px;
    }
    .hs-grizli-kpi {
      padding: 8px 10px;
      border-radius: 10px;
      border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.2));
      background: var(--bg-surface, rgba(255, 255, 255, 0.03));
    }
    .hs-grizli-kpi-label {
      font-size: 11px;
      color: var(--text-secondary, #94a3b8);
    }
    .hs-grizli-kpi-val {
      font-family: var(--font-mono);
      font-size: 14px;
      font-weight: 700;
      margin-top: 2px;
      color: var(--text-primary, #f8fafc);
    }
    .hs-grizli-tabs {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
    }
    .hs-grizli-tab-group {
      display: flex;
      gap: 6px;
      flex-wrap: wrap;
    }
    .hs-grizli-tab {
      font-family: var(--font-sans);
      font-size: 12px;
      font-weight: 600;
      padding: 6px 12px;
      min-height: 24px;
      min-width: 24px;
      border-radius: 8px;
      border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.25));
      background: transparent;
      color: var(--text-secondary, #cbd5e1);
      cursor: pointer;
    }
    .hs-grizli-tab[aria-selected="true"] {
      background: #0369a1;
      border-color: #075985;
      color: #ffffff;
    }
    .hs-grizli-panel {
      flex: 1;
      min-height: 360px;
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .hs-grizli-panel[hidden],
    .hs-grizli-lab-pane[hidden] {
      display: none;
    }
    .hs-grizli-lab-pane {
      flex: 1;
      min-height: 0;
      display: flex;
      flex-direction: column;
      overflow: auto;
    }
    .hs-grizli-canvas-wrap {
      flex: 1;
      min-height: 360px;
      position: relative;
      border-radius: 10px;
      border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.2));
      background: var(--bg-canvas, #090e1c);
      overflow: hidden;
    }
    .hs-grizli-canvas-wrap canvas {
      width: 100%;
      height: 100%;
      display: block;
    }
    .hs-grizli-table {
      width: 100%;
      border-collapse: collapse;
      font-size: 12px;
      font-family: var(--font-mono);
    }
    .hs-grizli-table th, .hs-grizli-table td {
      text-align: left;
      padding: 6px 8px;
      border-bottom: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.18));
    }
    .hs-grizli-table th {
      font-family: var(--font-sans);
      font-weight: 600;
      color: var(--text-secondary, #94a3b8);
    }
    .hs-grizli-code {
      margin: 0;
      padding: 12px;
      border-radius: 8px;
      border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.2));
      background: var(--bg-canvas, #090e1c);
      color: var(--text-primary, #e2e8f0);
      font-family: var(--font-mono);
      font-size: 11.5px;
      line-height: 1.5;
      overflow: auto;
      max-height: 260px;
      white-space: pre;
    }
    .hs-grizli-export-row {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      margin-top: 6px;
    }
    .hs-grizli-error {
      padding: 8px 12px;
      border-radius: 8px;
      background: rgba(220, 38, 38, 0.16);
      border: 1px solid rgba(248, 113, 113, 0.5);
      color: var(--text-primary, #fecaca);
      font-size: 12px;
    }
    @media (max-width: 900px) {
      .hs-grizli-body { grid-template-columns: 1fr; }
      .hs-grizli-controls { border-right: none; border-bottom: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.2)); max-height: 280px; }
      .hs-grizli-kpi-row { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    }
    [data-theme="light"] .hs-grizli-window {
      background: #ffffff;
      color: #0f172a;
      border-color: rgba(15, 23, 42, 0.16);
    }
    [data-theme="light"] .hs-grizli-header,
    [data-theme="light"] .hs-grizli-controls {
      background: #f8fafc;
      border-color: rgba(15, 23, 42, 0.12);
    }
    [data-theme="light"] .hs-grizli-title,
    [data-theme="light"] .hs-grizli-kpi-val,
    [data-theme="light"] .hs-grizli-field output {
      color: #0f172a;
    }
    [data-theme="light"] .hs-grizli-subtitle,
    [data-theme="light"] .hs-grizli-kpi-label,
    [data-theme="light"] .hs-grizli-field label,
    [data-theme="light"] .hs-grizli-tab,
    [data-theme="light"] .hs-grizli-table th {
      color: #334155;
    }
    [data-theme="light"] .hs-grizli-select,
    [data-theme="light"] .hs-grizli-input,
    [data-theme="light"] .hs-grizli-btn {
      background: #ffffff;
      color: #0f172a;
      border-color: rgba(15, 23, 42, 0.22);
    }
    [data-theme="light"] .hs-grizli-btn-primary,
    [data-theme="light"] .hs-grizli-tab[aria-selected="true"] {
      background: #0369a1;
      border-color: #075985;
      color: #ffffff;
    }
    [data-theme="light"] .hs-grizli-badge {
      background: #e0f2fe;
      color: #0c4a6e;
      border-color: #7dd3fc;
    }
    [data-theme="light"] .hs-grizli-canvas-wrap,
    [data-theme="light"] .hs-grizli-code {
      background: #f8fafc;
      color: #0f172a;
      border-color: rgba(15, 23, 42, 0.14);
    }
    [data-theme="light"] .hs-grizli-error {
      background: #fef2f2;
      color: #991b1b;
      border-color: #fca5a5;
    }
    @media (prefers-reduced-motion: reduce) {
      .hs-grizli-btn, .hs-grizli-tab { transition: none; animation: none; }
    }
  `;
  document.head.appendChild(style);
}

function isLightTheme(): boolean {
  if (typeof document === 'undefined') return false;
  return (
    document.documentElement.dataset.theme === 'light' ||
    document.body.classList.contains('light-theme')
  );
}

/** Viridis-inspired perceptually uniform color ramp for 2D grism beams & line maps. */
function rampColor(t: number, light: boolean): [number, number, number] {
  const u = Math.max(0, Math.min(1, t));
  if (light) {
    // High-contrast deep indigo -> teal -> amber on light background
    const r = Math.round(244 - 190 * Math.pow(u, 0.85) + 140 * Math.pow(u, 2.4));
    const g = Math.round(247 - 155 * Math.pow(u, 0.9) + 60 * Math.pow(u, 2.2));
    const b = Math.round(252 - 110 * Math.pow(u, 1.1) - 110 * Math.pow(u, 2.5));
    return [Math.max(0, Math.min(255, r)), Math.max(0, Math.min(255, g)), Math.max(0, Math.min(255, b))];
  }
  const r = Math.round(14 + 235 * Math.pow(u, 1.35));
  const g = Math.round(20 + 200 * Math.sin(u * Math.PI * 0.85));
  const b = Math.round(52 + 170 * Math.sin(u * Math.PI * 0.65) * (1 - 0.5 * u));
  return [Math.max(0, Math.min(255, r)), Math.max(0, Math.min(255, g)), Math.max(0, Math.min(255, b))];
}

function divergingColor(v: number, light: boolean): [number, number, number] {
  const u = Math.max(-1, Math.min(1, v));
  const base = light ? 245 : 22;
  if (u >= 0) {
    const r = Math.round(base + (light ? -20 : 210) * u);
    const g = Math.round(base + (light ? -155 : 40) * u);
    const b = Math.round(base + (light ? -175 : 30) * u);
    return [Math.max(0, Math.min(255, r)), Math.max(0, Math.min(255, g)), Math.max(0, Math.min(255, b))];
  }
  const a = -u;
  const r = Math.round(base + (light ? -185 : 20) * a);
  const g = Math.round(base + (light ? -115 : 135) * a);
  const b = Math.round(base + (light ? -15 : 225) * a);
  return [Math.max(0, Math.min(255, r)), Math.max(0, Math.min(255, g)), Math.max(0, Math.min(255, b))];
}

export interface GrizliToolkitModalOptions {
  onPopOut?: () => void;
  onNotify?: (msg: string, sub?: string) => void;
}

export class GrizliToolkitModal {
  readonly el: HTMLElement;
  private readonly onPopOut?: () => void;
  private readonly onNotify?: (msg: string, sub?: string) => void;
  private backdrop: HTMLDivElement | null = null;
  private activeTab: GrizliTabId = 'beams';
  private labView: LabView | null = null;
  private activePaIndex = 0;
  private req: GrizliToolkitRequest = { ...GRIZLI_PRESET_REQUESTS.niriss_glass_z185 };
  private result: GrizliToolkitResponse | null = null;
  private bridgeStatus: GrizliBridgeStatus | null = null;
  private activeEngineMode: EngineProvenanceMode = 'analytical_preview';
  private uploadedDataset: UploadedToolkitDataset | null = null;
  private uploadedSpectrum: SedSpectrum1dPoint[] | null = null;
  private beamsFitsPath = '';
  private installBusy = false;
  private isLoading = false;
  private errorMsg: string | null = null;
  private runSeq = 0;
  private activeAbortController: AbortController | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private openState = false;
  private previouslyFocused: HTMLElement | null = null;
  private readonly focusTrap: ModalFocusTrap;
  private unbindTablist: (() => void) | null = null;

  constructor(options: GrizliToolkitModalOptions = {}) {
    this.onPopOut = options.onPopOut;
    this.onNotify = options.onNotify;
    const backdrop = document.createElement('div');
    backdrop.className = 'hs-grizli-backdrop';
    backdrop.hidden = true;
    backdrop.setAttribute('role', 'dialog');
    backdrop.setAttribute('aria-modal', 'true');
    backdrop.setAttribute('aria-hidden', 'true');
    backdrop.setAttribute('aria-label', 'grizli JWST and HST Slitless Grism');
    this.el = backdrop;
    this.backdrop = backdrop;
    this.focusTrap = new ModalFocusTrap(backdrop, { onEscape: () => this.close() });
  }

  public isOpen(): boolean {
    return this.openState;
  }

  public async open(opts?: { preset?: string }): Promise<void> {
    ensureStyles();
    this.previouslyFocused =
      typeof document !== 'undefined' && typeof HTMLElement !== 'undefined' && document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    if (opts?.preset && Object.prototype.hasOwnProperty.call(GRIZLI_PRESET_REQUESTS, opts.preset)) {
      this.req = {
        ...GRIZLI_PRESET_REQUESTS[opts.preset as GrizliPresetId],
        position_angles_deg: [...GRIZLI_PRESET_REQUESTS[opts.preset as GrizliPresetId].position_angles_deg],
      };
    }
    this.mountIfNeeded();
    this.openState = true;
    if (this.backdrop) {
      this.backdrop.hidden = false;
      this.backdrop.setAttribute('aria-hidden', 'false');
    }
    this.focusTrap.activate();
    this.bindTablist();
    if (this.activeTab === 'lab') {
      this.switchTab('lab');
      this.backdrop?.querySelector<HTMLButtonElement>('#grizli-tab-lab')?.focus();
    }
    uisfx.play('popover-open');
    void this.fetchBridgeStatus();
    await this.runSolver();
  }

  public close(opts?: { silent?: boolean }): void {
    this.unbindTablist?.();
    this.unbindTablist = null;
    this.disposeLabView();
    if (this.activeAbortController) {
      this.activeAbortController.abort();
      this.activeAbortController = null;
    }
    if (this.resizeObserver) {
      this.resizeObserver.disconnect();
      this.resizeObserver = null;
    }
    if (!this.openState) {
      this.focusTrap.deactivate({ restoreFocus: false });
      return;
    }
    this.openState = false;
    if (this.backdrop) {
      this.backdrop.hidden = true;
      this.backdrop.setAttribute('aria-hidden', 'true');
    }
    this.focusTrap.deactivate({ restoreFocus: false });
    if (!opts?.silent) {
      uisfx.play('popover-close');
      if (this.previouslyFocused && typeof this.previouslyFocused.focus === 'function') {
        this.previouslyFocused.focus();
      }
    }
    this.previouslyFocused = null;
  }

  public destroy(): void {
    this.disposeLabView();
    this.close();
    this.unbindTablist?.();
    this.unbindTablist = null;
    this.focusTrap.destroy();
    this.backdrop?.remove();
  }

  private mountIfNeeded(): void {
    if (!this.backdrop || typeof document === 'undefined') return;
    const backdrop = this.backdrop;
    // createLazyModal attaches `el` before open(), so render the shell on first open
    // whether or not the backdrop is already in the document.
    if (!backdrop.parentElement) document.body.appendChild(backdrop);
    if (backdrop.querySelector('.hs-grizli-window')) return;

    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) this.close();
    });
    this.renderShell();
  }

  private async fetchBridgeStatus(): Promise<void> {
    try {
      const resp = await fetch(`${API_BASE}/api/toolkits/grizli/status`);
      if (resp.ok) {
        this.bridgeStatus = (await resp.json()) as GrizliBridgeStatus;
        this.updateStatusBadge();
      }
    } catch {
      // Keep default analytical preview badge on network error
    }
  }

  private async runSolver(useUpstreamBeams = false): Promise<void> {
    const seq = ++this.runSeq;
    if (this.activeAbortController) {
      this.activeAbortController.abort();
    }
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    this.activeAbortController = controller;

    this.isLoading = true;
    this.errorMsg = null;
    this.updateErrorBanner();
    if (!this.result) {
      this.renderColdSkeletons();
    }
    try {
      const payload: GrizliToolkitRequest = useUpstreamBeams && this.beamsFitsPath.trim()
        ? { ...this.req, beams_fits_path: this.beamsFitsPath.trim() }
        : { ...this.req };
      const resp = await fetch(`${API_BASE}/api/toolkits/grizli/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: controller?.signal,
      });
      if (seq !== this.runSeq) return;
      if (!resp.ok) {
        const errPayload = await resp.json().catch(() => ({ error: `HTTP ${resp.status}` }));
        if (seq !== this.runSeq) return;
        throw new Error(errPayload.error || `HTTP ${resp.status}`);
      }
      const nextResult = (await resp.json()) as GrizliToolkitResponse;
      if (seq !== this.runSeq) return;
      this.result = nextResult;
      this.activeEngineMode = nextResult.engine_mode === 'upstream' ? 'upstream' : 'analytical_preview';
      this.updateStatusBadge();
      if (this.activeEngineMode === 'upstream' && this.result.beams.length === 0 && this.activeTab === 'beams') {
        this.activeTab = 'spec_pz';
        syncRovingTablistState(Array.from(this.backdrop?.querySelectorAll<HTMLButtonElement>('[data-tab]') ?? []), (b) => b.dataset.tab === this.activeTab);
        this.backdrop?.querySelector<HTMLElement>('#grizli-tabpanel')?.setAttribute('aria-labelledby', `grizli-tab-${this.activeTab}`);
      }
      if (this.activePaIndex >= this.result.beams.length) {
        this.activePaIndex = 0;
      }
    } catch (err) {
      if (seq !== this.runSeq) return;
      if (err instanceof Error && err.name === 'AbortError') return;
      this.activeEngineMode = 'analytical_preview';
      this.updateStatusBadge();
      this.errorMsg = err instanceof Error ? err.message : String(err);
      if (!this.result) {
        this.clearColdSkeletons();
      }
    } finally {
      if (seq === this.runSeq) {
        if (this.activeAbortController === controller) {
          this.activeAbortController = null;
        }
        this.isLoading = false;
        this.renderResults();
      }
    }
  }

  private renderShell(): void {
    if (!this.backdrop) return;
    const iconSvg = getToolkitGlassIcon('grizli', 34);
    this.backdrop.innerHTML = `
      <div class="hs-grizli-window">
        <div class="hs-grizli-header">
          <div class="hs-grizli-title-group">
            <div>${iconSvg}</div>
            <div>
              <h2 class="hs-grizli-title">grizli Slitless Grism</h2>
              <p class="hs-grizli-subtitle">Synthetic multi-PA grism beams, p(z) and measured line fluxes for JWST NIRISS, NIRCam WFSS and HST WFC3</p>
            </div>
          </div>
          <div class="hs-grizli-actions">
            <span class="hs-grizli-badge" data-role="bridge-badge" data-tooltip="In-app runs use a Synthetic forward model, not upstream grizli. Supply a confined *.beams.fits path and click Run Upstream to run real grizli.">Analytical Preview</span>
            <button type="button" class="hs-grizli-btn" data-cursor="pointer" data-action="install-env" style="display:none;" data-tooltip="Install Python grizli package via HaloSight backend installer">Install grizli</button>
            <button type="button" class="hs-grizli-btn" data-cursor="pointer" data-action="run-upstream" style="display:none;" data-tooltip="Execute real upstream grizli multifit.MultiBeam on the confined *.beams.fits path">Run Upstream</button>
            ${
              this.onPopOut
                ? '<button type="button" class="hs-grizli-btn" data-cursor="pointer" data-action="popout" data-tooltip="Open grizli in a detached studio window">Pop Out</button>'
                : ''
            }
            <button type="button" class="hs-grizli-btn" data-cursor="pointer" data-action="close" data-tooltip="Close grizli">Close</button>
          </div>
        </div>
        <div class="hs-grizli-body">
          <aside class="hs-grizli-controls">
            <div class="hs-grizli-field">
              <label for="hs-grizli-preset">Survey Preset</label>
              <select id="hs-grizli-preset" class="hs-grizli-select" data-cursor="pointer" data-input="preset">
                <option value="niriss_glass_z185">JWST NIRISS GR150R/C GLASS (z = 1.85)</option>
                <option value="nircam_fresco_z52">JWST NIRCam WFSS F444W FRESCO (z = 5.20)</option>
                <option value="nircam_eiger_z61">JWST NIRCam WFSS F356W EIGER (z = 6.12)</option>
                <option value="hst_wfc3_g141_z135">HST WFC3/IR G141 3D-HST (z = 1.35)</option>
              </select>
            </div>
            <div class="hs-grizli-field">
              <label for="hs-grizli-grism">Grism Disperser</label>
              <select id="hs-grizli-grism" class="hs-grizli-select" data-cursor="pointer" data-input="grism">
                <option value="niriss_gr150r">JWST NIRISS GR150R (0.80 - 2.22 um)</option>
                <option value="niriss_gr150c">JWST NIRISS GR150C (0.80 - 2.22 um)</option>
                <option value="nircam_wfss_f356w">JWST NIRCam WFSS F356W (3.14 - 3.98 um)</option>
                <option value="nircam_wfss_f444w">JWST NIRCam WFSS F444W (3.88 - 4.98 um)</option>
                <option value="hst_wfc3_g102">HST WFC3/IR G102 (0.80 - 1.15 um)</option>
                <option value="hst_wfc3_g141">HST WFC3/IR G141 (1.08 - 1.70 um)</option>
              </select>
            </div>
            <div class="hs-grizli-field">
              <label for="hs-grizli-pa">Position Angles (deg)</label>
              <select id="hs-grizli-pa" class="hs-grizli-select" data-cursor="pointer" data-input="pa">
                <option value="0,90">2 Orthogonal PAs (0, 90 deg)</option>
                <option value="15,105">2 Roll PAs (15, 105 deg)</option>
                <option value="30,120">2 Roll PAs (30, 120 deg)</option>
                <option value="20,110,200">3 Roll PAs (20, 110, 200 deg)</option>
                <option value="0">Single PA (0 deg)</option>
              </select>
            </div>
            <div class="hs-grizli-field">
              <label for="hs-grizli-z">Target Redshift z <output data-out="z_true"></output></label>
              <input id="hs-grizli-z" type="range" min="0.4" max="7.0" step="0.02" data-cursor="pointer" data-input="z_true" />
            </div>
            <div class="hs-grizli-field">
              <label for="hs-grizli-contam">Contamination Strength <output data-out="contam_strength"></output></label>
              <input id="hs-grizli-contam" type="range" min="0" max="2.5" step="0.05" data-cursor="pointer" data-input="contam_strength" />
            </div>
            <div class="hs-grizli-field">
              <label for="hs-grizli-reff">Continuum R_e (arcsec) <output data-out="r_eff_arcsec"></output></label>
              <input id="hs-grizli-reff" type="range" min="0.06" max="0.80" step="0.02" data-cursor="pointer" data-input="r_eff_arcsec" />
            </div>
            <div class="hs-grizli-field">
              <label for="hs-grizli-lscale">Line/Cont R_e Ratio <output data-out="line_r_eff_scale"></output></label>
              <input id="hs-grizli-lscale" type="range" min="0.5" max="2.5" step="0.05" data-cursor="pointer" data-input="line_r_eff_scale" />
            </div>
            <div class="hs-grizli-field">
              <label for="hs-grizli-ha">H-alpha Flux (1e-17 cgs) <output data-out="line_flux_ha_1e17"></output></label>
              <input id="hs-grizli-ha" type="range" min="0" max="60" step="0.5" data-cursor="pointer" data-input="line_flux_ha_1e17" />
            </div>
            <div class="hs-grizli-field">
              <label for="hs-grizli-oiii">[OIII] 5007 Flux (1e-17 cgs) <output data-out="line_flux_oiii_1e17"></output></label>
              <input id="hs-grizli-oiii" type="range" min="0" max="60" step="0.5" data-cursor="pointer" data-input="line_flux_oiii_1e17" />
            </div>
            <div class="hs-grizli-field">
              <label for="hs-grizli-oii">[OII] 3727 Flux (1e-17 cgs) <output data-out="line_flux_oii_1e17"></output></label>
              <input id="hs-grizli-oii" type="range" min="0" max="40" step="0.5" data-cursor="pointer" data-input="line_flux_oii_1e17" />
            </div>
            <div class="hs-grizli-field">
              <label for="hs-grizli-upload-input">User 1D Spectrum / Grism Data</label>
              <input id="hs-grizli-upload-input" type="file" accept="${TOOLKIT_UPLOAD_WITH_HDF5_ACCEPT}" data-input="upload-file" style="display:none;" aria-label="Upload user 1D spectrum or grism catalog" />
              <div style="display:flex;gap:6px;">
                <button type="button" class="hs-grizli-btn" data-cursor="pointer" data-action="upload-file" style="flex:1;">Upload CSV / FITS / HDF5</button>
                <button type="button" class="hs-grizli-btn" data-cursor="pointer" data-action="clear-upload" style="display:none;">Clear</button>
              </div>
              <div data-role="upload-status" style="font-size:11px;opacity:0.85;">No user dataset loaded</div>
            </div>
            <div class="hs-grizli-field">
              <label for="hs-grizli-beams-path">Upstream *.beams.fits Path</label>
              <input id="hs-grizli-beams-path" type="text" class="hs-grizli-select" data-input="beams_fits_path" placeholder="Confined path to *.beams.fits" />
            </div>
            <button type="button" class="hs-grizli-btn hs-grizli-btn-primary" data-cursor="pointer" data-action="run">Forward-Model &amp; Fit p(z)</button>
            <div class="hs-grizli-export-row">
              <button type="button" class="hs-grizli-btn" data-cursor="pointer" data-action="export-csv" data-tooltip="Download optimal 1D extracted grism spectrum as CSV">CSV</button>
              <button type="button" class="hs-grizli-btn" data-cursor="pointer" data-action="export-json" data-tooltip="Download full grizli multi-PA JSON payload">JSON</button>
              <button type="button" class="hs-grizli-btn" data-cursor="pointer" data-action="export-py" data-tooltip="Download reproducible run_grizli.py script">Python</button>
            </div>
          </aside>
          <section class="hs-grizli-stage">
            <div data-role="error-banner" hidden class="hs-grizli-error" role="alert" aria-live="assertive"></div>
            <div class="hs-grizli-kpi-row" data-role="kpi-row"></div>
            <div class="hs-grizli-tabs">
              <div class="hs-grizli-tab-group" role="tablist" aria-label="Grizli grism views">
                <button type="button" id="grizli-tab-beams" class="hs-grizli-tab" role="tab" tabindex="0" data-cursor="pointer" data-tab="beams" aria-controls="grizli-tabpanel" aria-selected="true">2D Grism Beams</button>
                <button type="button" id="grizli-tab-spec_pz" class="hs-grizli-tab" role="tab" tabindex="-1" data-cursor="pointer" data-tab="spec_pz" aria-controls="grizli-tabpanel" aria-selected="false">1D Spectrum & p(z)</button>
                <button type="button" id="grizli-tab-line_maps" class="hs-grizli-tab" role="tab" tabindex="-1" data-cursor="pointer" data-tab="line_maps" aria-controls="grizli-tabpanel" aria-selected="false">2D Line Maps</button>
                <button type="button" id="grizli-tab-code" class="hs-grizli-tab" role="tab" tabindex="-1" data-cursor="pointer" data-tab="code" aria-controls="grizli-tabpanel" aria-selected="false">Python & BibTeX</button>
                <button type="button" id="grizli-tab-lab" class="hs-grizli-tab" role="tab" tabindex="-1" data-cursor="pointer" data-tab="lab" aria-controls="grizli-panel-lab" aria-selected="false" data-tooltip="Runs grizli on your beams FITS file or parameters">Your data</button>
              </div>
              <div data-role="pa-selector"></div>
            </div>
            <div id="grizli-tabpanel" class="hs-grizli-panel" data-role="panel" role="tabpanel" aria-labelledby="grizli-tab-beams"></div>
            <div id="grizli-panel-lab" class="hs-grizli-lab-pane" role="tabpanel" aria-labelledby="grizli-tab-lab" tabindex="0" hidden></div>
          </section>
        </div>
      </div>
    `;

    this.bindControls();
    this.bindTablist();
    this.syncControlsFromRequest();
    this.renderColdSkeletons();
  }

  private renderColdSkeletons(): void {
    const kpiRow = this.backdrop?.querySelector<HTMLElement>('[data-role="kpi-row"]');
    if (kpiRow) {
      kpiRow.innerHTML = `<div style="grid-column: 1 / -1;">${renderSkeletonCardStack({
        label: 'Loading grizli slitless grism redshift and contamination KPIs',
        cards: [
          { titleWidth: 42, lineWidths: [78, 60], compact: true },
          { titleWidth: 38, lineWidths: [72, 54], compact: true },
        ],
      })}</div>`;
    }
    const panel = this.backdrop?.querySelector<HTMLElement>('[data-role="panel"]');
    if (panel) {
      panel.innerHTML = renderSkeletonLines({
        label: 'Loading grizli 2D grism beams, spectrum, and p(z) diagnostics',
        widths: [56, 88, 76, 68],
        includeTitle: true,
        compact: true,
      });
    }
  }

  private clearColdSkeletons(): void {
    const kpiRow = this.backdrop?.querySelector<HTMLElement>('[data-role="kpi-row"]');
    if (kpiRow) {
      kpiRow.innerHTML = `<div class="hs-grizli-kpi"><div class="hs-grizli-kpi-label">Status</div><div class="hs-grizli-kpi-val">${this.errorMsg ? 'Unavailable' : 'Ready'}</div></div>`;
    }
    const panel = this.backdrop?.querySelector<HTMLElement>('[data-role="panel"]');
    if (panel) {
      panel.innerHTML = this.errorMsg
        ? '<div class="hs-grizli-kpi-label">grizli grism diagnostics unavailable.</div>'
        : '';
    }
  }

  private bindControls(): void {
    if (!this.backdrop) return;
    this.backdrop.querySelector('[data-action="close"]')?.addEventListener('click', () => this.close());
    this.backdrop.querySelector('[data-action="install-env"]')?.addEventListener('click', () => {
      void this.installGrizliBackend();
    });
    this.backdrop.querySelector('[data-action="run-upstream"]')?.addEventListener('click', () => {
      if (!this.beamsFitsPath.trim()) {
        this.errorMsg = 'Upstream grizli (multifit.MultiBeam) requires a confined *.beams.fits path on the server. Using Synthetic forward model (Analytical Preview).';
        this.activeEngineMode = 'analytical_preview';
        this.updateStatusBadge();
        this.updateErrorBanner();
        return;
      }
      uisfx.play('popover-open');
      void this.runSolver(true);
    });
    const uploadInput = this.backdrop.querySelector<HTMLInputElement>('[data-input="upload-file"]');
    this.backdrop.querySelector('[data-action="upload-file"]')?.addEventListener('click', () => {
      if (!uploadInput) return;
      uploadInput.value = '';
      uploadInput.click();
    });
    uploadInput?.addEventListener('change', () => {
      const file = uploadInput.files?.[0];
      if (file) void this.handleFileUpload(file);
    });
    this.backdrop.querySelector('[data-action="clear-upload"]')?.addEventListener('click', () => {
      this.uploadedDataset = null;
      this.uploadedSpectrum = null;
      this.syncUploadUi();
      this.renderActivePanel();
    });
    this.backdrop.querySelector<HTMLInputElement>('[data-input="beams_fits_path"]')?.addEventListener('input', (ev) => {
      this.beamsFitsPath = (ev.target as HTMLInputElement).value.trim();
    });
    this.backdrop.querySelector('[data-action="popout"]')?.addEventListener('click', () => {
      this.close();
      if (this.onPopOut) this.onPopOut();
      else workspaceRouter.popOutToolkit('grizli');
    });
    this.backdrop.querySelector('[data-action="run"]')?.addEventListener('click', () => {
      uisfx.play('popover-open');
      void this.runSolver();
    });
    this.backdrop.querySelector('[data-action="export-csv"]')?.addEventListener('click', () => {
      if (!this.result) return;
      triggerBlobDownload(
        new Blob([formatGrizliSpectrumCsv(this.result)], { type: 'text/csv;charset=utf-8' }),
        `grizli_${this.result.preset_id}_1d.csv`,
      );
    });
    this.backdrop.querySelector('[data-action="export-json"]')?.addEventListener('click', () => {
      if (!this.result) return;
      const prov = this.currentProvenance();
      exportToolkitJson(
        `grizli_${this.result.preset_id}.json`,
        {
          toolkit: 'grizli',
          engine_mode: prov.mode,
          engine_label: prov.badgeText,
          env_group: null,
          upstream_version: this.bridgeStatus?.grizli_version ?? null,
          uploaded_file: this.uploadedDataset?.filename ?? null,
          uploaded_rows: this.uploadedDataset?.rowCount ?? 0,
        },
        this.req,
        this.result,
      );
    });
    this.backdrop.querySelector('[data-action="export-py"]')?.addEventListener('click', () => {
      if (!this.result) return;
      triggerBlobDownload(
        new Blob([this.result.run_grizli_py], { type: 'text/x-python;charset=utf-8' }),
        'run_grizli.py',
      );
    });

    const presetSel = this.backdrop.querySelector<HTMLSelectElement>('[data-input="preset"]');
    presetSel?.addEventListener('change', () => {
      const id = presetSel.value as GrizliPresetId;
      if (Object.prototype.hasOwnProperty.call(GRIZLI_PRESET_REQUESTS, id)) {
        this.req = {
          ...GRIZLI_PRESET_REQUESTS[id],
          position_angles_deg: [...GRIZLI_PRESET_REQUESTS[id].position_angles_deg],
        };
        this.activePaIndex = 0;
        this.syncControlsFromRequest();
        void this.runSolver();
      }
    });

    const grismSel = this.backdrop.querySelector<HTMLSelectElement>('[data-input="grism"]');
    grismSel?.addEventListener('change', () => {
      this.req.grism = grismSel.value as GrizliGrismId;
      // Keep the target inside the new grism's line coverage.
      const z = grismCentreRedshift(this.req.grism);
      this.req.z_true = z;
      this.req.z_min = Math.max(0.1, Number((z - 1.2).toFixed(2)));
      this.req.z_max = Number((z + 1.2).toFixed(2));
      this.syncControlsFromRequest();
      void this.runSolver();
    });

    const paSel = this.backdrop.querySelector<HTMLSelectElement>('[data-input="pa"]');
    paSel?.addEventListener('change', () => {
      this.req.position_angles_deg = paSel.value.split(',').map((s) => Number(s.trim()));
      this.activePaIndex = 0;
      void this.runSolver();
    });

    const numericKeys: Array<keyof GrizliToolkitRequest> = [
      'z_true',
      'contam_strength',
      'r_eff_arcsec',
      'line_r_eff_scale',
      'line_flux_ha_1e17',
      'line_flux_oiii_1e17',
      'line_flux_oii_1e17',
    ];
    for (const key of numericKeys) {
      const el = this.backdrop.querySelector<HTMLInputElement>(`[data-input="${key}"]`);
      if (!el) continue;
      el.addEventListener('input', () => {
        const val = Number(el.value);
        if (Number.isFinite(val)) {
          (this.req as unknown as Record<string, number>)[key] = val;
          if (key === 'z_true') {
            this.req.z_min = Math.max(0.1, Number((val - 1.2).toFixed(2)));
            this.req.z_max = Number((val + 1.2).toFixed(2));
          }
          this.syncOutputs();
        }
      });
      el.addEventListener('change', () => {
        void this.runSolver();
      });
    }

    this.backdrop.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next = btn.dataset.tab as GrizliTabId;
        if (next && next !== this.activeTab) {
          this.switchTab(next);
        }
      });
    });
  }

  private bindTablist(): void {
    this.unbindTablist?.();
    const tablist = this.backdrop?.querySelector<HTMLElement>('[role="tablist"]') ?? null;
    this.unbindTablist = bindRovingTablist(tablist);
    syncRovingTablistState(
      Array.from(this.backdrop?.querySelectorAll<HTMLButtonElement>('[data-tab]') ?? []),
      (b) => b.dataset.tab === this.activeTab,
    );
  }

  private ensureLabViewMounted(): void {
    const host = this.backdrop?.querySelector<HTMLElement>('#grizli-panel-lab');
    if (!host) return;
    if (!this.labView) {
      this.labView = new LabView('grizli', {
        onNotify: this.onNotify,
        onOpenBuiltin: () => this.switchTab('beams'),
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

  private switchTab(next: GrizliTabId): void {
    this.activeTab = next;
    syncRovingTablistState(
      Array.from(this.backdrop?.querySelectorAll<HTMLButtonElement>('[data-tab]') ?? []),
      (b) => b.dataset.tab === next,
    );
    const isLab = next === 'lab';
    this.backdrop?.querySelector('.hs-grizli-body')?.classList.toggle('hs-grizli-body-lab', isLab);
    this.backdrop?.querySelector('.hs-grizli-window')?.classList.toggle('hs-grizli-mode-lab', isLab);
    const builtinPanel = this.backdrop?.querySelector<HTMLElement>('#grizli-tabpanel');
    const labPanel = this.backdrop?.querySelector<HTMLElement>('#grizli-panel-lab');
    if (builtinPanel) {
      builtinPanel.hidden = isLab;
      if (!isLab) {
        builtinPanel.setAttribute('aria-labelledby', `grizli-tab-${next}`);
      }
    }
    if (labPanel) labPanel.hidden = !isLab;
    if (isLab) {
      if (this.resizeObserver) {
        this.resizeObserver.disconnect();
        this.resizeObserver = null;
      }
      this.ensureLabViewMounted();
      return;
    }
    this.renderActivePanel();
  }

  private syncControlsFromRequest(): void {
    if (!this.backdrop) return;
    const setVal = (sel: string, val: string) => {
      const el = this.backdrop?.querySelector<HTMLInputElement | HTMLSelectElement>(sel);
      if (el) el.value = val;
    };
    setVal('[data-input="preset"]', this.req.preset_id);
    setVal('[data-input="grism"]', this.req.grism);
    const paValue = this.req.position_angles_deg.map((p) => String(Math.round(p))).join(',');
    const paSel = this.backdrop.querySelector<HTMLSelectElement>('[data-input="pa"]');
    if (paSel) {
      if (!Array.from(paSel.options).some((opt) => opt.value === paValue)) {
        const customOpt = document.createElement('option');
        customOpt.value = paValue;
        customOpt.textContent = `Custom PAs (${paValue} deg)`;
        paSel.appendChild(customOpt);
      }
      paSel.value = paValue;
    }
    setVal('[data-input="z_true"]', String(this.req.z_true));
    setVal('[data-input="contam_strength"]', String(this.req.contam_strength));
    setVal('[data-input="r_eff_arcsec"]', String(this.req.r_eff_arcsec));
    setVal('[data-input="line_r_eff_scale"]', String(this.req.line_r_eff_scale));
    setVal('[data-input="line_flux_ha_1e17"]', String(this.req.line_flux_ha_1e17));
    setVal('[data-input="line_flux_oiii_1e17"]', String(this.req.line_flux_oiii_1e17));
    setVal('[data-input="line_flux_oii_1e17"]', String(this.req.line_flux_oii_1e17));
    this.syncOutputs();
  }

  private syncOutputs(): void {
    if (!this.backdrop) return;
    const setOut = (key: string, text: string) => {
      const el = this.backdrop?.querySelector<HTMLOutputElement>(`[data-out="${key}"]`);
      if (el) el.textContent = text;
    };
    setOut('z_true', this.req.z_true.toFixed(2));
    setOut('contam_strength', this.req.contam_strength.toFixed(2));
    setOut('r_eff_arcsec', `${this.req.r_eff_arcsec.toFixed(2)}"`);
    setOut('line_r_eff_scale', `${this.req.line_r_eff_scale.toFixed(2)}x`);
    setOut('line_flux_ha_1e17', this.req.line_flux_ha_1e17.toFixed(1));
    setOut('line_flux_oiii_1e17', this.req.line_flux_oiii_1e17.toFixed(1));
    setOut('line_flux_oii_1e17', this.req.line_flux_oii_1e17.toFixed(1));
  }

  private currentProvenance() {
    return formatEngineProvenance({
      toolkitName: 'grizli',
      packageLabel: 'grizli',
      envGroup: null,
      activeMode: this.activeEngineMode,
      upstreamInstalled: Boolean(this.bridgeStatus?.python_bridge_available),
      upstreamVersion: this.bridgeStatus?.grizli_version ?? null,
    });
  }

  private syncUploadUi(): void {
    const st = this.backdrop?.querySelector<HTMLElement>('[data-role="upload-status"]');
    const clr = this.backdrop?.querySelector<HTMLButtonElement>('[data-action="clear-upload"]');
    if (st) {
      if (this.uploadedDataset) {
        const ptInfo = this.uploadedSpectrum ? ` (${this.uploadedSpectrum.length} spectral pts)` : '';
        st.textContent = `${this.uploadedDataset.summary}${ptInfo}`;
      } else {
        st.textContent = 'No user dataset loaded';
      }
    }
    if (clr) clr.style.display = this.uploadedDataset ? 'inline-block' : 'none';
  }

  private async handleFileUpload(file: File): Promise<void> {
    try {
      const ds = await parseUploadedToolkitFile(file);
      this.uploadedDataset = ds;
      this.uploadedSpectrum = extractSpectrum1dFromDataset(ds);
      this.errorMsg = null;
      this.syncUploadUi();
      this.updateErrorBanner();
      this.renderActivePanel();
    } catch (err) {
      this.errorMsg = `Upload failed: ${err instanceof Error ? err.message : String(err)}`;
      this.updateErrorBanner();
    }
  }

  private async installGrizliBackend(): Promise<void> {
    if (this.installBusy) return;
    this.installBusy = true;
    this.updateStatusBadge();
    const res = await triggerToolkitEnvInstall({
      envGroup: null,
      backendId: 'grizli',
      onProgress: (txt) => {
        const badge = this.backdrop?.querySelector<HTMLElement>('[data-role="bridge-badge"]');
        if (badge) badge.textContent = `Installing grizli: ${txt.slice(0, 32)}`;
      },
    });
    this.installBusy = false;
    if (res.ok) {
      await this.fetchBridgeStatus();
    } else {
      this.errorMsg = `Install failed: ${res.error ?? 'Unknown error'}`;
      this.updateErrorBanner();
      this.updateStatusBadge();
    }
  }

  private updateStatusBadge(): void {
    const prov = this.currentProvenance();
    const badge = this.backdrop?.querySelector<HTMLElement>('[data-role="bridge-badge"]');
    if (badge) {
      badge.textContent = prov.badgeText;
      badge.dataset.tooltip = prov.isUpstream
        ? prov.tooltip
        : `Synthetic forward model (Analytical Preview, not upstream grizli). ${prov.tooltip}`;
    }
    const installBtn = this.backdrop?.querySelector<HTMLButtonElement>('[data-action="install-env"]');
    if (installBtn) {
      installBtn.style.display = prov.installVisible ? 'inline-block' : 'none';
      installBtn.textContent = prov.installLabel;
      installBtn.disabled = this.installBusy;
    }
    const upstreamBtn = this.backdrop?.querySelector<HTMLButtonElement>('[data-action="run-upstream"]');
    if (upstreamBtn) {
      upstreamBtn.style.display = prov.upstreamInstalled ? 'inline-block' : 'none';
    }
  }

  private updateErrorBanner(): void {
    const banner = this.backdrop?.querySelector<HTMLElement>('[data-role="error-banner"]');
    if (!banner) return;
    if (this.errorMsg) {
      banner.hidden = false;
      banner.textContent = this.errorMsg;
    } else {
      banner.hidden = true;
      banner.textContent = '';
    }
  }

  private renderResults(): void {
    this.updateErrorBanner();
    const kpiRow = this.backdrop?.querySelector<HTMLElement>('[data-role="kpi-row"]');
    const paSlot = this.backdrop?.querySelector<HTMLElement>('[data-role="pa-selector"]');
    if (!kpiRow || !paSlot) return;

    if (!this.result) {
      if (this.isLoading) {
        this.renderColdSkeletons();
      } else {
        this.clearColdSkeletons();
      }
      return;
    }

    const zf = this.result.redshift_fit;
    const zKpi =
      this.result.engine_mode === 'upstream' || zf.n_lines_detected > 0
        ? `${zf.z_map.toFixed(4)} (+${zf.z_err_plus.toFixed(4)}/-${zf.z_err_minus.toFixed(4)})`
        : 'No line detected';
    const disperserLabel = this.result.disperser || this.result.instrument || 'MultiBeam';
    const disperserKpi =
      this.result.spectral_r > 0
        ? `${disperserLabel} (R ~ ${Math.round(this.result.spectral_r)})`
        : disperserLabel;
    kpiRow.innerHTML = `
      <div class="hs-grizli-kpi" data-tooltip="Needs one line at S/N 5 or more in synthetic preview; upstream grizli reports MultiBeam fit_redshift z_MAP">
        <div class="hs-grizli-kpi-label">Recovered z_MAP</div>
        <div class="hs-grizli-kpi-val" data-role="zmap-kpi">${zKpi}</div>
      </div>
      <div class="hs-grizli-kpi">
        <div class="hs-grizli-kpi-label">Line Significance</div>
        <div class="hs-grizli-kpi-val">dChi2 = ${zf.delta_chi2.toFixed(1)}</div>
      </div>
      <div class="hs-grizli-kpi">
        <div class="hs-grizli-kpi-label">Contamination Fraction</div>
        <div class="hs-grizli-kpi-val">${(this.result.mean_contam_fraction * 100).toFixed(1)}%</div>
      </div>
      <div class="hs-grizli-kpi">
        <div class="hs-grizli-kpi-label">Disperser Mode</div>
        <div class="hs-grizli-kpi-val">${disperserKpi}</div>
      </div>
    `;

    paSlot.innerHTML = this.result.beams
      .map(
        (b, idx) =>
          `<button type="button" class="hs-grizli-btn" data-cursor="pointer" data-pa-idx="${idx}" style="${
            idx === this.activePaIndex ? 'border-color:#0369a1;font-weight:700;' : ''
          }">PA ${Math.round(b.pa_deg)} deg</button>`,
      )
      .join(' ');
    paSlot.querySelectorAll<HTMLButtonElement>('[data-pa-idx]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.activePaIndex = Number(btn.dataset.paIdx ?? 0);
        this.renderResults();
      });
    });

    this.renderActivePanel();
  }

  private renderActivePanel(): void {
    if (this.activeTab === 'lab') return;
    const panel = this.backdrop?.querySelector<HTMLElement>('[data-role="panel"]');
    if (!panel || !this.result) return;
    if (this.resizeObserver) {
      this.resizeObserver.disconnect();
      this.resizeObserver = null;
    }

    if (this.activeTab === 'code') {
      panel.innerHTML = `
        <div>
          <h3 style="margin:0 0 6px;font-size:13px;">Canonical run_grizli.py</h3>
          <pre class="hs-grizli-code"></pre>
        </div>
        <div>
          <h3 style="margin:6px 0;font-size:13px;">BibTeX Citation</h3>
          <pre class="hs-grizli-code" data-role="bibtex"></pre>
        </div>
      `;
      const codeEl = panel.querySelector('pre.hs-grizli-code');
      const bibEl = panel.querySelector('[data-role="bibtex"]');
      if (codeEl) codeEl.textContent = this.result.run_grizli_py;
      if (bibEl) bibEl.textContent = this.result.bibtex;
      return;
    }

    if (this.activeTab === 'line_maps') {
      const rows = this.result.line_maps
        .map(
          (lm) => `
          <tr>
            <td>${lm.label}</td>
            <td>${lm.in_bandpass ? lm.obs_wave_um.toFixed(3) + ' um' : 'Out of band'}</td>
            <td>${lm.in_bandpass ? `${lm.flux_recovered_1e17.toFixed(2)} +/- ${lm.flux_err_1e17.toFixed(2)}` : '--'}</td>
            <td>${lm.flux_input_1e17.toFixed(2)}</td>
            <td>${lm.in_bandpass ? lm.snr.toFixed(1) : '--'}</td>
            <td>${lm.in_bandpass ? `${lm.ew_rest_angstrom.toFixed(0)} A` : '--'}</td>
            <td>${lm.r_eff_line_arcsec.toFixed(3)}" / ${lm.r_eff_cont_arcsec.toFixed(3)}" (${lm.r_eff_ratio.toFixed(2)}x)</td>
          </tr>
        `,
        )
        .join('');
      panel.innerHTML = `
        <div class="hs-grizli-canvas-wrap" style="min-height:250px;"><canvas data-cursor="crosshair" data-role="canvas" aria-label="Grizli diagnostic plot"></canvas></div>
        <table class="hs-grizli-table">
          <thead>
            <tr>
              <th>Emission Line</th>
              <th>Observed Wave</th>
              <th data-tooltip="Template fit on the continuum-weighted extraction; lines more extended than the continuum come out low">Measured Flux (1e-17 cgs)</th>
              <th>Input</th>
              <th>S/N</th>
              <th>Rest EW</th>
              <th data-tooltip="From the input morphology">R_e(line) / R_e(cont)</th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      `;
    } else {
      panel.innerHTML = `<div class="hs-grizli-canvas-wrap"><canvas data-cursor="crosshair" data-role="canvas" aria-label="Grizli diagnostic plot"></canvas></div>`;
    }

    const wrap = panel.querySelector<HTMLElement>('.hs-grizli-canvas-wrap');
    const canvas = panel.querySelector<HTMLCanvasElement>('[data-role="canvas"]');
    if (!wrap || !canvas) return;

    const redraw = () => this.drawCanvas(canvas);
    redraw();
    this.resizeObserver = observeElementResize(wrap, redraw);
  }

  private drawCanvas(canvas: HTMLCanvasElement): void {
    if (!this.result) return;
    const setup = prepareHiDpiCanvas(canvas, { minSize: 16 });
    if (!setup) return;
    const { ctx, w: width, h: height } = setup;
    if (width < 40 || height < 40) return;

    const light = isLightTheme();
    const bg = light ? '#f8fafc' : '#090e1c';
    const textPrimary = light ? '#0f172a' : '#f1f5f9';
    const textMuted = light ? '#475569' : '#94a3b8';
    const gridColor = light ? 'rgba(15, 23, 42, 0.14)' : 'rgba(148, 163, 184, 0.2)';

    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, width, height);

    if (this.activeTab === 'beams') {
      this.drawBeams2D(ctx, width, height, light, textPrimary, textMuted);
    } else if (this.activeTab === 'spec_pz') {
      this.drawSpecAndPz(ctx, width, height, light, textPrimary, textMuted, gridColor);
    } else if (this.activeTab === 'line_maps') {
      this.drawLineMaps2D(ctx, width, height, light, textPrimary, textMuted);
    }
  }

  private drawBeams2D(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    light: boolean,
    textPrimary: string,
    textMuted: string,
  ): void {
    if (!this.result || this.result.beams.length === 0) return;
    const beam = this.result.beams[this.activePaIndex] ?? this.result.beams[0];
    const panels: Array<{ title: string; data: number[]; diverging: boolean }> = [
      { title: `${beam.disperser_label} Raw 2D Science Beam (Target + Contam)`, data: beam.science_2d, diverging: false },
      { title: `Forward-Modeled 2D Neighbor Contamination (${(beam.contam_fraction * 100).toFixed(1)}%)`, data: beam.contam_model_2d, diverging: false },
      { title: 'Contamination-Subtracted 2D Beam (Science - Contam)', data: beam.clean_2d, diverging: false },
      { title: `2D Fit Residual (Clean - Model, Chi2_red = ${beam.chi2_red.toFixed(2)})`, data: beam.residual_2d, diverging: true },
    ];

    const padL = 56;
    const padR = 16;
    const padT = 14;
    const padB = 28;
    const gap = 22;
    const plotW = Math.max(40, w - padL - padR);
    const panelH = Math.max(30, (h - padT - padB - gap * (panels.length - 1)) / panels.length);

    const maxRef = Math.max(
      1e-4,
      ...beam.science_2d.map((v) => Math.abs(v)),
    );

    panels.forEach((p, idx) => {
      const y0 = padT + idx * (panelH + gap);
      ctx.fillStyle = textPrimary;
      ctx.font = `600 11px ${UI_SANS}`;
      ctx.fillText(p.title, padL, y0 + 11);

      const imgY = y0 + 15;
      const imgH = Math.max(16, panelH - 16);
      const cellW = plotW / beam.n_wave;
      const cellH = imgH / beam.n_spatial;
      const localScale = p.diverging
        ? Math.max(1e-4, ...p.data.map((v) => Math.abs(v)))
        : maxRef;

      for (let iy = 0; iy < beam.n_spatial; iy++) {
        for (let ix = 0; ix < beam.n_wave; ix++) {
          const val = p.data[iy * beam.n_wave + ix] ?? 0;
          const [r, g, b] = p.diverging
            ? divergingColor(val / localScale, light)
            : rampColor(Math.asinh((val / localScale) * 5) / Math.asinh(5), light);
          ctx.fillStyle = `rgb(${r},${g},${b})`;
          ctx.fillRect(
            padL + ix * cellW,
            imgY + (beam.n_spatial - 1 - iy) * cellH,
            Math.ceil(cellW + 0.5),
            Math.ceil(cellH + 0.5),
          );
        }
      }

      ctx.strokeStyle = textMuted;
      ctx.lineWidth = 1;
      ctx.strokeRect(padL, imgY, plotW, imgH);
    });

    // Wavelength axis label at bottom
    ctx.fillStyle = textMuted;
    ctx.font = `11px ${UI_MONO}`;
    const nTicks = 5;
    for (let i = 0; i <= nTicks; i++) {
      const frac = i / nTicks;
      const wave = this.result.wave_min_um + frac * (this.result.wave_max_um - this.result.wave_min_um);
      const x = padL + frac * plotW;
      ctx.fillText(`${wave.toFixed(2)} um`, x - 18, h - 8);
    }
  }

  private drawSpecAndPz(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    light: boolean,
    textPrimary: string,
    textMuted: string,
    gridColor: string,
  ): void {
    if (!this.result) return;
    const spec = this.result.spectrum_1d;
    const pz = this.result.pz_grid;
    const padL = 56;
    const padR = 18;
    const plotW = Math.max(60, w - padL - padR);
    const topY = 24;
    const topH = Math.max(80, h * 0.50 - 24);
    const botY = topY + topH + 46;
    const botH = Math.max(70, h - botY - 28);

    // --- TOP: 1D Extracted Spectrum ---
    const wMin = spec.length > 0
      ? this.result.wave_min_um
      : this.uploadedSpectrum && this.uploadedSpectrum.length > 0
        ? Math.min(...this.uploadedSpectrum.map((p) => p.wave_um))
        : 0.8;
    const wMax = spec.length > 0
      ? this.result.wave_max_um
      : this.uploadedSpectrum && this.uploadedSpectrum.length > 0
        ? Math.max(...this.uploadedSpectrum.map((p) => p.wave_um))
        : 2.2;
    const yVals = spec.flatMap((p) => [p.flux_flam_1e19, p.model_flam_1e19]);
    if (this.uploadedSpectrum) {
      for (const up of this.uploadedSpectrum) yVals.push(up.flux);
    }
    const yMin = Math.min(0, ...yVals);
    const yMax = Math.max(1e-3, ...yVals) * 1.15;

    const xOfWave = (wu: number) => padL + ((wu - wMin) / Math.max(1e-4, wMax - wMin)) * plotW;
    const yOfFlux = (f: number) => topY + topH - ((f - yMin) / Math.max(1e-4, yMax - yMin)) * topH;

    ctx.strokeStyle = gridColor;
    ctx.lineWidth = 1;
    ctx.strokeRect(padL, topY, plotW, topH);

    // Line markers
    const zMap = this.result.redshift_fit.z_map;
    const markers = [
      { label: '[OII]', rest: 0.3728 },
      { label: 'Hb', rest: 0.4863 },
      { label: '[OIII]', rest: 0.5008 },
      { label: 'Ha', rest: 0.6565 },
    ];
    ctx.setLineDash([4, 4]);
    ctx.strokeStyle = light ? '#b45309' : '#f59e0b';
    ctx.fillStyle = light ? '#92400e' : '#fcd34d';
    ctx.font = `600 10px ${UI_SANS}`;
    for (const m of markers) {
      const obs = m.rest * (1 + zMap);
      if (obs >= wMin && obs <= wMax) {
        const xm = xOfWave(obs);
        ctx.beginPath();
        ctx.moveTo(xm, topY);
        ctx.lineTo(xm, topY + topH);
        ctx.stroke();
        ctx.fillText(m.label, xm + 3, topY + 12);
      }
    }
    ctx.setLineDash([]);

    // Extracted 1D flux curve
    ctx.strokeStyle = light ? '#1d4ed8' : '#38bdf8';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    spec.forEach((pt, idx) => {
      const x = xOfWave(pt.wave_um);
      const y = yOfFlux(pt.flux_flam_1e19);
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    // Forward model overlay
    ctx.strokeStyle = light ? '#be123c' : '#fb7185';
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    spec.forEach((pt, idx) => {
      const x = xOfWave(pt.wave_um);
      const y = yOfFlux(pt.model_flam_1e19);
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    // Uploaded user 1D spectrum overlay
    if (this.uploadedSpectrum && this.uploadedSpectrum.length > 0) {
      ctx.strokeStyle = light ? '#059669' : '#34d399';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      let started = false;
      for (const up of this.uploadedSpectrum) {
        if (up.wave_um < wMin || up.wave_um > wMax) continue;
        const x = xOfWave(up.wave_um);
        const y = yOfFlux(up.flux);
        if (!started) {
          ctx.moveTo(x, y);
          started = true;
        } else {
          ctx.lineTo(x, y);
        }
      }
      ctx.stroke();
    }

    ctx.fillStyle = textPrimary;
    ctx.font = `600 11px ${UI_SANS}`;
    ctx.fillText('Optimal 1D Extracted Spectrum (blue) & Forward Model (rose) [1e-19 cgs/A]', padL, topY - 7);

    // --- BOTTOM: Joint 2D Redshift Posterior p(z) ---
    const zMin = pz[0]?.z ?? 0;
    const zMax = pz[pz.length - 1]?.z ?? 1;
    const pMax = Math.max(1e-6, ...pz.map((p) => p.pdf)) * 1.1;
    const xOfZ = (z: number) => padL + ((z - zMin) / Math.max(1e-4, zMax - zMin)) * plotW;
    const yOfP = (p: number) => botY + botH - (p / pMax) * botH;

    ctx.strokeStyle = gridColor;
    ctx.strokeRect(padL, botY, plotW, botH);

    // Shaded p16..p84 credible band
    const x16 = xOfZ(this.result.redshift_fit.z_p16);
    const x84 = xOfZ(this.result.redshift_fit.z_p84);
    ctx.fillStyle = light ? 'rgba(2, 132, 199, 0.16)' : 'rgba(56, 189, 248, 0.18)';
    ctx.fillRect(x16, botY, Math.max(2, x84 - x16), botH);

    // p(z) curve
    ctx.strokeStyle = light ? '#0369a1' : '#34d399';
    ctx.lineWidth = 2.0;
    ctx.beginPath();
    pz.forEach((pt, idx) => {
      const x = xOfZ(pt.z);
      const y = yOfP(pt.pdf);
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    // z_MAP vertical marker
    const xMap = xOfZ(zMap);
    ctx.strokeStyle = light ? '#be123c' : '#fb7185';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(xMap, botY);
    ctx.lineTo(xMap, botY + botH);
    ctx.stroke();

    ctx.fillStyle = textPrimary;
    ctx.font = `600 11px ${UI_SANS}`;
    drawMathText(
      ctx,
      this.result.redshift_fit.n_lines_detected > 0
        ? `Joint Multi-PA 2D Redshift Posterior p(z)\u2003z_{MAP} = ${zMap.toFixed(4)}\u2003z_{risk} = ${this.result.redshift_fit.z_risk.toFixed(4)}`
        : 'Joint Multi-PA 2D Redshift Posterior p(z), no line detected',
      padL,
      botY - 7,
    );

    ctx.fillStyle = textMuted;
    ctx.font = `11px ${UI_MONO}`;
    for (let i = 0; i <= 4; i++) {
      const frac = i / 4;
      const zv = zMin + frac * (zMax - zMin);
      ctx.fillText(`z=${zv.toFixed(2)}`, padL + frac * plotW - 18, h - 8);
    }
  }

  private drawLineMaps2D(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    light: boolean,
    textPrimary: string,
    textMuted: string,
  ): void {
    if (!this.result) return;
    const maps = this.result.line_maps;
    const n = maps.length;
    const pad = 18;
    const gap = 18;
    const availW = (w - pad * 2 - gap * (n - 1)) / Math.max(1, n);
    const boxSize = Math.max(40, Math.min(availW, h - 56));

    maps.forEach((lm, idx) => {
      const x0 = pad + idx * (availW + gap) + (availW - boxSize) * 0.5;
      const y0 = 28;
      ctx.fillStyle = textPrimary;
      ctx.font = `600 11px ${UI_SANS}`;
      ctx.fillText(
        `${lm.label} ${lm.in_bandpass ? 'input map' : '(Out of band)'}`,
        x0,
        y0 - 8,
      );

      const s = lm.stamp_size;
      const cell = boxSize / s;
      const maxVal = Math.max(1e-5, ...lm.line_map_2d.map((v) => Math.max(0, v)));
      for (let iy = 0; iy < s; iy++) {
        for (let ix = 0; ix < s; ix++) {
          const val = lm.line_map_2d[iy * s + ix] ?? 0;
          const t = lm.in_bandpass ? Math.asinh((Math.max(0, val) / maxVal) * 4) / Math.asinh(4) : 0;
          const [r, g, b] = rampColor(t, light);
          ctx.fillStyle = `rgb(${r},${g},${b})`;
          ctx.fillRect(x0 + ix * cell, y0 + (s - 1 - iy) * cell, Math.ceil(cell + 0.5), Math.ceil(cell + 0.5));
        }
      }

      // Draw R_e(cont) dashed circle and R_e(line) solid circle
      const cx = x0 + boxSize * 0.5;
      const cy = y0 + boxSize * 0.5;
      const pixPerArcsec = boxSize / (s * lm.pixel_scale_arcsec);

      ctx.strokeStyle = light ? '#0f172a' : '#e2e8f0';
      ctx.setLineDash([3, 3]);
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.arc(cx, cy, Math.min(boxSize * 0.45, lm.r_eff_cont_arcsec * pixPerArcsec), 0, Math.PI * 2);
      ctx.stroke();

      if (lm.in_bandpass) {
        ctx.setLineDash([]);
        ctx.strokeStyle = light ? '#0284c7' : '#34d399';
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.arc(cx, cy, Math.min(boxSize * 0.48, lm.r_eff_line_arcsec * pixPerArcsec), 0, Math.PI * 2);
        ctx.stroke();
      }

      ctx.setLineDash([]);
      ctx.strokeStyle = textMuted;
      ctx.lineWidth = 1;
      ctx.strokeRect(x0, y0, boxSize, boxSize);

      ctx.fillStyle = textMuted;
      ctx.font = `10px ${UI_MONO}`;
      drawMathText(ctx, `R_{e,line} = ${lm.r_eff_line_arcsec.toFixed(2)}" (${lm.r_eff_ratio.toFixed(2)}x cont)`, x0, y0 + boxSize + 15);
    });
  }
}
