import { API_BASE } from '../api/client';
import { triggerBlobDownload } from '../lib/exportUtils';
import { consumeEscapeEvent } from '../lib/modalOverlayGuard';
import { workspaceRouter } from '../state/workspaceRouter';
import { observeElementResize, prepareHiDpiCanvas } from '../utils/canvasHiDpi';
import { drawMathText, escapeHtml } from '../utils/mathFormat';
import { uisfx } from '../utils/uisfx';
import { UI_SANS, UI_MONO } from '../utils/typography';
import { getToolkitGlassIcon } from '../icons/toolkitGlassIcons';

import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { bindRovingTablist, syncRovingTablistState } from '../lib/rovingTablist';
import { LabView } from './LabView';
import { setDetectedOnlyBadge } from '../lib/engineLabel';
import { renderSkeletonCardStack, renderSkeletonLines } from '../lib/skeletonMarkup';
export type MsaexpGrating =
  | 'prism_clear'
  | 'g140m_f100lp'
  | 'g235m_f170lp'
  | 'g395m_f290lp';

export interface MsaexpToolkitRequest {
  preset_id: string;
  grating: MsaexpGrating;
  true_redshift: number;
  z_min: number;
  z_max: number;
  snr_continuum: number;
  continuum_ujy: number;
  line_strength: number;
  dust_ebv: number;
  velocity_disp_kms: number;
  lsf_scale: number;
  n_spline: number;
  seed: number;
}

export interface MsaexpSpectrumPoint {
  wave_um: number;
  flux_ujy: number;
  err_ujy: number;
  model_ujy: number;
  continuum_ujy: number;
  lsf_r: number;
  lsf_fwhm_um: number;
}

export interface MsaexpRedshiftPoint {
  z: number;
  chi2: number;
  pdf: number;
}

export interface MsaexpLineMeasurement {
  name: string;
  label: string;
  rest_wave_um: number;
  obs_wave_um: number;
  in_coverage: boolean;
  flux_1e18_cgs: number;
  flux_err_1e18_cgs: number;
  snr: number;
  ew_rest_angstrom: number;
  fwhm_kms: number;
  continuum_ujy: number;
}

export interface MsaexpTrace2D {
  n_spatial: number;
  n_wave: number;
  spatial_arcsec: number[];
  wave_um: number[];
  image_snr: number[];
  extraction_profile: number[];
  /** True when the image is an illustration built from a 1D input spectrum, not 2D data. */
  synthetic_from_1d?: boolean;
}

export interface MsaexpBalmerSummary {
  available: boolean;
  ha_hb_ratio: number | null;
  ha_hb_ratio_err?: number | null;
  ebv_mag: number | null;
  ebv_err_mag?: number | null;
  av_mag: number | null;
  av_err_mag?: number | null;
  note: string;
}

export interface MsaexpBridgeStatus {
  native_available: boolean;
  native_engine: string;
  python_bridge_available: boolean;
  msaexp_version: string | null;
  astropy_version: string | null;
  install_command: string;
  note: string;
}

export interface MsaexpToolkitResponse {
  preset_id: string;
  grating: MsaexpGrating;
  grating_label: string;
  engine_used: string;
  z_spec: number;
  z_err: number;
  z_true_input: number | null;
  chi2_min: number;
  reduced_chi2: number;
  dof: number;
  n_lines_detected: number;
  wave_min_um: number;
  wave_max_um: number;
  median_lsf_r: number;
  balmer: MsaexpBalmerSummary;
  spectrum: MsaexpSpectrumPoint[];
  pz_curve: MsaexpRedshiftPoint[];
  lines: MsaexpLineMeasurement[];
  trace_2d: MsaexpTrace2D;
  run_msaexp_py: string;
  bibtex: string;
  z_quality?: MsaexpZQuality;
  z_quality_note?: string;
  z_alt?: number | null;
  dchi2_alt?: number | null;
  z_grid_points?: number;
  warnings?: string[];
}

export type MsaexpZQuality = 'ok' | 'ambiguous' | 'single_line' | 'no_detection';

/** One-line fit summary; never reports a converged redshift for a no-detection or degenerate fit. */
export function msaexpStatusMessage(res: MsaexpToolkitResponse): string {
  const z = `z = ${res.z_spec.toFixed(4)} ± ${res.z_err.toFixed(4)}`;
  let head: string;
  switch (res.z_quality) {
    case 'no_detection':
      head = `No emission line detected (${res.grating_label}): redshift not constrained`;
      break;
    case 'single_line':
      head = `Single line (${res.grating_label}): ${z} depends on the line identification`;
      break;
    case 'ambiguous':
      head =
        `Ambiguous (${res.grating_label}): ${z}` +
        (res.z_alt != null && res.dchi2_alt != null
          ? `, second solution z = ${res.z_alt.toFixed(4)} at Δχ² = ${res.dchi2_alt.toFixed(1)}`
          : '');
      break;
    default:
      head = `${res.grating_label}: ${z}`;
  }
  const warnings = res.warnings ?? [];
  return warnings.length ? `${head}. ${warnings.join(' ')}` : head;
}

/** E(B-V) KPI text with its propagated 1-sigma error when available. */
export function msaexpEbvText(b: MsaexpBalmerSummary): string {
  if (!b.available || b.ebv_mag === null) return 'N/A';
  return b.ebv_err_mag != null
    ? `${b.ebv_mag.toFixed(2)} ± ${b.ebv_err_mag.toFixed(2)} mag`
    : `${b.ebv_mag.toFixed(3)} mag`;
}

export interface MsaexpPresetSpec {
  id: string;
  name: string;
  summary: string;
  request: MsaexpToolkitRequest;
}

export const MSAEXP_PRESETS: readonly MsaexpPresetSpec[] = [
  {
    id: 'glass_z7_oiii',
    name: 'GLASS-z7 [OIII] Emitter',
    summary: 'PRISM/CLEAR z = 7.20 extreme [OIII]4959/5007 + H-beta + [OII]3727 emitter',
    request: {
      preset_id: 'glass_z7_oiii',
      grating: 'prism_clear',
      true_redshift: 7.2,
      z_min: 0.1,
      z_max: 15.0,
      snr_continuum: 18,
      continuum_ujy: 0.45,
      line_strength: 1.6,
      dust_ebv: 0.12,
      velocity_disp_kms: 85,
      lsf_scale: 1.3,
      n_spline: 6,
      seed: 42,
    },
  },
  {
    id: 'jades_gs_z14',
    name: 'JADES-GS-z14-0',
    summary: 'PRISM/CLEAR z = 14.32 Cosmic Dawn Lyman-alpha break at 1.86 um',
    request: {
      preset_id: 'jades_gs_z14',
      grating: 'prism_clear',
      true_redshift: 14.32,
      z_min: 6.0,
      z_max: 15.0,
      snr_continuum: 14,
      continuum_ujy: 0.25,
      line_strength: 0.6,
      dust_ebv: 0.04,
      velocity_disp_kms: 70,
      lsf_scale: 1.3,
      n_spline: 5,
      seed: 14,
    },
  },
  {
    id: 'gn_z11',
    name: 'GN-z11',
    summary: 'PRISM/CLEAR z = 10.60 luminous reionization-era galaxy with Ly-alpha break',
    request: {
      preset_id: 'gn_z11',
      grating: 'prism_clear',
      true_redshift: 10.6,
      z_min: 4.0,
      z_max: 15.0,
      snr_continuum: 20,
      continuum_ujy: 0.6,
      line_strength: 0.9,
      dust_ebv: 0.05,
      velocity_disp_kms: 90,
      lsf_scale: 1.3,
      n_spline: 6,
      seed: 11,
    },
  },
  {
    id: 'ceers_z2_balmer',
    name: 'CEERS-z2.55 Balmer Disk',
    summary: 'G235M/F170LP z = 2.55 H-beta + [OIII] + H-alpha + [NII] + [SII] Balmer decrement',
    request: {
      preset_id: 'ceers_z2_balmer',
      grating: 'g235m_f170lp',
      true_redshift: 2.55,
      z_min: 1.5,
      z_max: 3.5,
      snr_continuum: 25,
      continuum_ujy: 1.2,
      line_strength: 2.0,
      dust_ebv: 0.35,
      velocity_disp_kms: 95,
      lsf_scale: 1.2,
      n_spline: 5,
      seed: 23,
    },
  },
  {
    id: 'cosmos_z08_pa_alpha',
    name: 'COSMOS-z0.85 Pa-alpha',
    summary: 'G395M/F290LP z = 0.85 dusty star-forming galaxy with Paschen-alpha at 3.47 um',
    request: {
      preset_id: 'cosmos_z08_pa_alpha',
      grating: 'g395m_f290lp',
      true_redshift: 0.85,
      z_min: 0.2,
      z_max: 2.0,
      snr_continuum: 28,
      continuum_ujy: 2.4,
      line_strength: 2.2,
      dust_ebv: 0.65,
      velocity_disp_kms: 110,
      lsf_scale: 1.15,
      n_spline: 5,
      seed: 85,
    },
  },
];

export function defaultMsaexpRequest(): MsaexpToolkitRequest {
  return { ...MSAEXP_PRESETS[0].request };
}

export function serializeMsaexpCsv(res: MsaexpToolkitResponse): string {
  const header = 'wave_um,flux_ujy,err_ujy,model_ujy,continuum_ujy,lsf_r,lsf_fwhm_um';
  const rows = res.spectrum.map((pt) =>
    [
      pt.wave_um.toFixed(6),
      pt.flux_ujy.toFixed(6),
      pt.err_ujy.toFixed(6),
      pt.model_ujy.toFixed(6),
      pt.continuum_ujy.toFixed(6),
      pt.lsf_r.toFixed(2),
      pt.lsf_fwhm_um.toFixed(6),
    ].join(','),
  );
  return [header, ...rows].join('\n');
}

export interface MsaexpToolkitModalOptions {
  onClose?: () => void;
  onPopOut?: () => void;
  onNotify?: (msg: string, sub?: string) => void;
}

type MsaexpTabId = 'fit' | 'lab';

const STYLE_ID = 'msaexp-toolkit-modal-styles';

function ensureStyles(): void {
  if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `
.msaexp-backdrop {
  position: fixed;
  inset: 0;
  z-index: var(--z-modal);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 18px;
  background: rgba(5, 9, 18, 0.72);
  backdrop-filter: blur(8px);
}
.msaexp-backdrop.hidden { display: none; }
.msaexp-backdrop.msaexp-popout {
  position: relative;
  inset: auto;
  z-index: 1;
  padding: 0;
  background: transparent;
  backdrop-filter: none;
  min-height: var(--vh, 100vh);
}
.msaexp-dialog {
  width: min(1320px, 96vw);
  max-height: 92vh;
  display: flex;
  flex-direction: column;
  background: var(--bg-panel, #0f1626);
  color: var(--text-primary, #edf2fb);
  border: 1px solid var(--border-subtle, rgba(148, 175, 220, 0.24));
  border-radius: 14px;
  box-shadow: 0 24px 64px rgba(0, 0, 0, 0.45);
  overflow: hidden;
}
.msaexp-popout .msaexp-dialog {
  width: 100%;
  max-height: none;
  min-height: var(--vh, 100vh);
  border-radius: 0;
  border: none;
}
.msaexp-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 14px 18px;
  border-bottom: 1px solid var(--border-subtle, rgba(148, 175, 220, 0.2));
  background: var(--bg-elevated, rgba(18, 27, 46, 0.92));
}
.msaexp-title-group { display: flex; flex-direction: column; gap: 2px; }
.msaexp-title { margin: 0; font-size: 16px; font-weight: 700; letter-spacing: 0.01em; }
.msaexp-subtitle { font-size: 12px; color: var(--text-secondary, #a8b7d4); }
.msaexp-header-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.msaexp-pill {
  display: inline-flex;
  align-items: center;
  padding: 4px 10px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
  border: 1px solid var(--border-subtle, rgba(148, 175, 220, 0.3));
  background: rgba(56, 189, 248, 0.14);
  color: var(--text-primary, #e6f4ff);
}
.msaexp-btn {
  padding: 6px 12px;
  min-height: 24px;
  min-width: 24px;
  border-radius: 8px;
  border: 1px solid var(--border-subtle, rgba(148, 175, 220, 0.32));
  background: var(--bg-surface, rgba(25, 36, 58, 0.9));
  color: var(--text-primary, #edf2fb);
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  transition: background 140ms ease, border-color 140ms ease;
}
.msaexp-btn:hover { border-color: #38bdf8; }
.msaexp-btn-primary {
  background: #0369a1;
  border-color: #38bdf8;
  color: #ffffff;
}
.msaexp-btn-primary:hover { background: #075985; }
.msaexp-body {
  display: grid;
  grid-template-columns: 310px 1fr;
  gap: 14px;
  padding: 14px 18px 18px;
  overflow: auto;
  flex: 1;
}
.msaexp-body.msaexp-body-lab {
  grid-template-columns: 1fr;
}
.msaexp-body.msaexp-body-lab .msaexp-sidebar {
  display: none;
}
.msaexp-dialog.msaexp-mode-lab [data-slot="bridge-pill"] {
  display: none !important;
}
.msaexp-tabs {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
  border-bottom: 1px solid var(--border-subtle, rgba(148, 175, 220, 0.2));
  padding-bottom: 8px;
}
.msaexp-tab {
  padding: 6px 12px;
  min-height: 24px;
  min-width: 24px;
  border-radius: 7px;
  border: 1px solid var(--border-subtle, rgba(148, 175, 220, 0.28));
  background: transparent;
  color: var(--text-secondary, #b2c2de);
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}
.msaexp-tab[aria-selected="true"] {
  background: #0369a1;
  border-color: #38bdf8;
  color: #ffffff;
}
.msaexp-tab:focus-visible {
  outline: 2px solid #38bdf8;
  outline-offset: 2px;
}
.msaexp-panel-wrap {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}
.msaexp-panel-wrap[hidden] {
  display: none;
}
@media (max-width: 960px) {
  .msaexp-body { grid-template-columns: 1fr; }
}
.msaexp-sidebar {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding-right: 4px;
}
.msaexp-card {
  background: var(--bg-surface, rgba(17, 25, 42, 0.72));
  border: 1px solid var(--border-subtle, rgba(148, 175, 220, 0.2));
  border-radius: 10px;
  padding: 12px;
}
.msaexp-card h3 {
  margin: 0 0 8px;
  font-size: 12px;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--text-secondary, #9db0d1);
}
.msaexp-preset-grid {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.msaexp-preset-btn {
  padding: 5px 9px;
  min-height: 24px;
  min-width: 24px;
  border-radius: 7px;
  font-size: 11px;
  font-weight: 600;
  border: 1px solid var(--border-subtle, rgba(148, 175, 220, 0.28));
  background: transparent;
  color: var(--text-primary, #edf2fb);
  cursor: pointer;
}
.msaexp-preset-btn.active {
  background: #0369a1;
  border-color: #38bdf8;
  color: #ffffff;
}
.msaexp-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin-bottom: 8px;
}
.msaexp-field-row {
  display: flex;
  justify-content: space-between;
  font-size: 12px;
}
.msaexp-field label { color: var(--text-secondary, #b2c2de); font-weight: 500; }
.msaexp-field output { font-family: var(--font-mono); font-weight: 600; }
.msaexp-select {
  width: 100%;
  padding: 6px 8px;
  min-height: 24px;
  border-radius: 7px;
  border: 1px solid var(--border-subtle, rgba(148, 175, 220, 0.3));
  background: var(--bg-panel, #0f1626);
  color: var(--text-primary, #edf2fb);
  font-size: 12px;
}
.msaexp-main {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}
.msaexp-kpi-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
  gap: 8px;
}
.msaexp-kpi {
  background: var(--bg-surface, rgba(17, 25, 42, 0.72));
  border: 1px solid var(--border-subtle, rgba(148, 175, 220, 0.2));
  border-radius: 9px;
  padding: 9px 11px;
}
.msaexp-kpi-label { font-size: 11px; color: var(--text-secondary, #9db0d1); }
.msaexp-kpi-value {
  font-size: 15px;
  font-weight: 700;
  font-family: var(--font-mono);
  margin-top: 2px;
}
.msaexp-canvas-wrap {
  position: relative;
  width: 100%;
  height: 300px;
}
.msaexp-canvas-wrap.msaexp-pz-wrap {
  height: 170px;
}
.msaexp-canvas {
  width: 100%;
  height: 100%;
  display: block;
  border-radius: 8px;
}
.msaexp-table-wrap { overflow-x: auto; }
.msaexp-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 12px;
}
.msaexp-table th,
.msaexp-table td {
  padding: 6px 8px;
  text-align: right;
  border-bottom: 1px solid var(--border-subtle, rgba(148, 175, 220, 0.16));
  font-variant-numeric: tabular-nums;
}
.msaexp-table th:first-child,
.msaexp-table td:first-child { text-align: left; }
.msaexp-table th { color: var(--text-secondary, #9db0d1); font-weight: 600; }
.msaexp-badge-det {
  display: inline-block;
  padding: 1px 6px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
  background: rgba(16, 185, 129, 0.18);
  color: #34d399;
}
.msaexp-badge-nondet {
  display: inline-block;
  padding: 1px 6px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
  background: rgba(148, 163, 184, 0.18);
  color: var(--text-secondary, #9db0d1);
}
.msaexp-export-row {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.msaexp-status-msg {
  font-size: 12px;
  color: var(--text-secondary, #9db0d1);
  min-height: 16px;
}
:root[data-theme="light"] .msaexp-dialog,
[data-theme="light"] .msaexp-dialog {
  background: #ffffff;
  color: #0f172a;
  border-color: #cbd5e1;
}
:root[data-theme="light"] .msaexp-header,
[data-theme="light"] .msaexp-header {
  background: #f8fafc;
  border-bottom-color: #cbd5e1;
}
:root[data-theme="light"] .msaexp-card,
[data-theme="light"] .msaexp-card,
:root[data-theme="light"] .msaexp-kpi,
[data-theme="light"] .msaexp-kpi {
  background: #f8fafc;
  border-color: #cbd5e1;
}
:root[data-theme="light"] .msaexp-subtitle,
[data-theme="light"] .msaexp-subtitle,
:root[data-theme="light"] .msaexp-card h3,
[data-theme="light"] .msaexp-card h3,
:root[data-theme="light"] .msaexp-field label,
[data-theme="light"] .msaexp-field label,
:root[data-theme="light"] .msaexp-kpi-label,
[data-theme="light"] .msaexp-kpi-label,
:root[data-theme="light"] .msaexp-table th,
[data-theme="light"] .msaexp-table th,
:root[data-theme="light"] .msaexp-status-msg,
[data-theme="light"] .msaexp-status-msg {
  color: #334155;
}
:root[data-theme="light"] .msaexp-btn,
[data-theme="light"] .msaexp-btn,
:root[data-theme="light"] .msaexp-preset-btn,
[data-theme="light"] .msaexp-preset-btn,
:root[data-theme="light"] .msaexp-select,
[data-theme="light"] .msaexp-select {
  background: #ffffff;
  color: #0f172a;
  border-color: #94a3b8;
}
:root[data-theme="light"] .msaexp-btn-primary,
[data-theme="light"] .msaexp-btn-primary,
:root[data-theme="light"] .msaexp-preset-btn.active,
[data-theme="light"] .msaexp-preset-btn.active {
  background: #0369a1;
  border-color: #0369a1;
  color: #ffffff;
}
:root[data-theme="light"] .msaexp-pill,
[data-theme="light"] .msaexp-pill {
  background: #e0f2fe;
  color: #0c4a6e;
  border-color: #7dd3fc;
}
:root[data-theme="light"] .msaexp-badge-det,
[data-theme="light"] .msaexp-badge-det {
  background: #dcfce7;
  color: #166534;
}
:root[data-theme="light"] .msaexp-tab,
[data-theme="light"] .msaexp-tab {
  color: #334155;
  border-color: #94a3b8;
}
:root[data-theme="light"] .msaexp-tab[aria-selected="true"],
[data-theme="light"] .msaexp-tab[aria-selected="true"] {
  background: #0369a1;
  border-color: #0369a1;
  color: #ffffff;
}
@media (prefers-reduced-motion: reduce) {
  .msaexp-btn,
  .msaexp-preset-btn,
  .msaexp-tab {
    transition: none;
    animation: none;
  }
}
`;
  document.head.appendChild(style);
}

function isLightTheme(): boolean {
  if (typeof document === 'undefined') return false;
  return document.documentElement.getAttribute('data-theme') === 'light';
}

/** Maximum uploaded FITS / CSV file size in bytes (16 MiB). */
export const MAX_MSAEXP_UPLOAD_BYTES = 16 * 1024 * 1024;

/** Chunked O(N) Uint8Array -> base64 encoder avoiding O(N^2) string concatenation. */
export function encodeMsaexpBytesToBase64(bytes: Uint8Array): string {
  const CHUNK = 0x8000;
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += CHUNK) {
    parts.push(String.fromCharCode(...bytes.subarray(i, i + CHUNK)));
  }
  return btoa(parts.join(''));
}

/** Detect whether an uploaded spectrum file is binary FITS (or .fits.gz) vs CSV/ASCII. */
export function isFitsUploadFile(filename: string, bytes?: Uint8Array): boolean {
  if (bytes && bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) return true;
  if (bytes && bytes.length >= 9) {
    const head = String.fromCharCode(...bytes.subarray(0, 9));
    if (head === 'SIMPLE  =') return true;
  }
  return /\.(fits|fit|fts)(\.gz)?$/i.test(filename.trim());
}

export class MsaexpToolkitModal {
  private readonly options: MsaexpToolkitModalOptions;
  public readonly el: HTMLElement;
  private focusTrap: ModalFocusTrap | null = null;
  private state: MsaexpToolkitRequest = defaultMsaexpRequest();
  private lastResult: MsaexpToolkitResponse | null = null;
  private bridgeStatus: MsaexpBridgeStatus | null = null;
  private isOpen = false;
  private isPopout = false;
  private mounted = false;
  private activeTab: MsaexpTabId = 'fit';
  private labView: LabView | null = null;
  private rovingTablistCleanups: Array<() => void> = [];
  private specCanvas: HTMLCanvasElement | null = null;
  private pzCanvas: HTMLCanvasElement | null = null;
  private resizeObserverSpec: ResizeObserver | null = null;
  private resizeObserverPz: ResizeObserver | null = null;
  private activeRequestSeq = 0;
  private previouslyFocused: HTMLElement | null = null;
  private readonly handleKeyDown = (e: KeyboardEvent): void => {
    if (e.key === 'Escape' && !e.defaultPrevented && this.isOpen && !this.isPopout) {
      consumeEscapeEvent(e);
      this.close();
    }
  };

  constructor(options: MsaexpToolkitModalOptions = {}) {
    this.options = options;
    const backdrop = document.createElement('div');
    backdrop.className = 'msaexp-backdrop hidden';
    backdrop.setAttribute('role', 'dialog');
    backdrop.setAttribute('aria-modal', 'true');
    backdrop.setAttribute('aria-hidden', 'true');
    backdrop.setAttribute('aria-label', 'msaexp JWST NIRSpec MSA Spectroscopy');
    this.el = backdrop;
  }

  public getIsOpen(): boolean {
    return this.isOpen;
  }

  public isModalOpen(): boolean {
    return this.isOpen;
  }

  public getBridgeStatus(): MsaexpBridgeStatus | null {
    return this.bridgeStatus;
  }

  public async open(opts?: { popout?: boolean }): Promise<void> {
    ensureStyles();
    this.isPopout = Boolean(opts?.popout);
    if (!this.mounted) {
      this.mount();
    }
    this.previouslyFocused =
      typeof document !== 'undefined' && document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    this.el.classList.remove('hidden');
    this.el.setAttribute('aria-hidden', 'false');
    (this.focusTrap ??= new ModalFocusTrap(this.el)).activate();
    this.el.classList.toggle('msaexp-popout', this.isPopout);
    this.isOpen = true;
    window.addEventListener('keydown', this.handleKeyDown);
    uisfx.play('popover-open');
    this.bindRovingTablists();
    if (this.activeTab === 'lab') {
      this.switchTab('lab');
      this.el.querySelector<HTMLButtonElement>('#msaexp-tab-lab')?.focus();
    } else {
      const closeBtn = this.el.querySelector<HTMLButtonElement>('[data-action="close"]');
      closeBtn?.focus();
    }
    void this.fetchBridgeStatus();
    await this.runFit();
  }

  private destroyed = false;
  private statusAbortController: AbortController | null = null;
  private runAbortController: AbortController | null = null;
  private uploadedFile:
    | { filename: string; kind: 'fits'; fits_base64: string }
    | { filename: string; kind: 'csv'; csv_text: string }
    | null = null;

  private abortPendingRequests(): void {
    this.activeRequestSeq += 1;
    this.statusAbortController?.abort();
    this.statusAbortController = null;
    this.runAbortController?.abort();
    this.runAbortController = null;
  }

  public close(opts?: { silent?: boolean }): void {
    this.unbindRovingTablists();
    this.disposeLabView();
    this.abortPendingRequests();
    this.focusTrap?.deactivate({ restoreFocus: !opts?.silent });
    if (!this.isOpen) return;
    this.isOpen = false;
    window.removeEventListener('keydown', this.handleKeyDown);
    this.el.classList.add('hidden');
    this.el.setAttribute('aria-hidden', 'true');
    if (!opts?.silent) {
      uisfx.play('popover-close');
      this.previouslyFocused?.focus();
    }
    this.previouslyFocused = null;
    this.options.onClose?.();
  }

  public destroy(): void {
    this.destroyed = true;
    this.unbindRovingTablists();
    this.disposeLabView();
    this.abortPendingRequests();
    this.focusTrap?.destroy();
    this.focusTrap = null;
    window.removeEventListener('keydown', this.handleKeyDown);
    this.resizeObserverSpec?.disconnect();
    this.resizeObserverPz?.disconnect();
    this.resizeObserverSpec = null;
    this.resizeObserverPz = null;
    this.el.remove();
    this.mounted = false;
    this.isOpen = false;
    this.previouslyFocused = null;
  }

  private mount(): void {
    const backdrop = this.el;
    this.mounted = true;

    const presetButtons = MSAEXP_PRESETS.map(
      (p) =>
        `<button type="button" class="msaexp-preset-btn${p.id === this.state.preset_id ? ' active' : ''}" data-cursor="pointer" data-preset="${escapeHtml(p.id)}" data-tooltip="${escapeHtml(p.summary)}">${escapeHtml(p.name)}</button>`,
    ).join('');

    backdrop.innerHTML = `
      <div class="msaexp-dialog">
        <header class="msaexp-header">
          <div style="display:flex;align-items:center;gap:10px;min-width:0;"><span aria-hidden="true" style="flex-shrink:0;display:inline-flex;">${getToolkitGlassIcon('msaexp', 30)}</span><div class="msaexp-title-group">
            <h2 class="msaexp-title">msaexp JWST NIRSpec MSA Spectroscopy</h2>
            <div class="msaexp-subtitle">Optimal 1D Extraction, Wavelength-Dependent LSF R(lambda), Joint Spline + Line Fitting (z = 0 to 15)</div>
          </div></div>
          <div class="msaexp-header-actions">
            <span class="msaexp-pill" data-slot="bridge-pill" data-tooltip="Dual-Engine runtime status">Rust Native Engine</span>
            <button type="button" class="msaexp-btn" data-cursor="pointer" data-action="popout" data-tooltip="Open msaexp in a dedicated browser window">Pop Out</button>
            <button type="button" class="msaexp-btn" data-cursor="pointer" data-action="close" data-tooltip="Close msaexp">Close</button>
          </div>
        </header>
        <div class="msaexp-body">
          <aside class="msaexp-sidebar">
            <section class="msaexp-card">
              <h3>JWST NIRSpec Presets</h3>
              <div class="msaexp-preset-grid" data-slot="presets">${presetButtons}</div>
            </section>
            <section class="msaexp-card">
              <h3>Upload Observed 1D Spectrum</h3>
              <input type="file" accept=".fits,.fit,.fts,.fits.gz,.csv,.tsv,.txt,.dat" data-slot="file-input" aria-label="Upload JWST FITS or CSV spectrum" style="display:none;" />
              <div class="msaexp-export-row">
                <button type="button" class="msaexp-btn" data-cursor="pointer" data-action="upload-file" data-tooltip="Load a JWST SPEC1D/EXTRACT1D FITS (.fits, .fits.gz) or CSV/TSV spectrum">Upload FITS / CSV</button>
                <button type="button" class="msaexp-btn" data-cursor="pointer" data-action="clear-upload" data-tooltip="Clear uploaded spectrum and return to preset synthesis" hidden>Clear</button>
              </div>
              <div class="msaexp-status-msg" data-slot="upload-label">Using synthetic preset (or upload DJA SPEC1D FITS / CSV)</div>
            </section>
            <section class="msaexp-card">
              <h3>Disperser &amp; Fitting Controls</h3>
              <div class="msaexp-field">
                <label for="msaexp-grating">NIRSpec MSA Grating</label>
                <select id="msaexp-grating" class="msaexp-select" data-cursor="pointer" data-field="grating">
                  <option value="prism_clear">PRISM/CLEAR (0.60 to 5.30 um)</option>
                  <option value="g140m_f100lp">G140M/F100LP (0.97 to 1.88 um)</option>
                  <option value="g235m_f170lp">G235M/F170LP (1.66 to 3.17 um)</option>
                  <option value="g395m_f290lp">G395M/F290LP (2.87 to 5.27 um)</option>
                </select>
              </div>
              <div class="msaexp-field">
                <div class="msaexp-field-row">
                  <label for="msaexp-z">Input Redshift z</label>
                  <output data-out="true_redshift">7.20</output>
                </div>
                <input id="msaexp-z" type="range" min="0.1" max="14.8" step="0.05" value="7.2" data-cursor="pointer" data-field="true_redshift" />
              </div>
              <div class="msaexp-field">
                <div class="msaexp-field-row">
                  <label for="msaexp-zmin">Grid z_min</label>
                  <output data-out="z_min">0.10</output>
                </div>
                <input id="msaexp-zmin" type="range" min="0.0" max="12.0" step="0.1" value="0.1" data-cursor="pointer" data-field="z_min" />
              </div>
              <div class="msaexp-field">
                <div class="msaexp-field-row">
                  <label for="msaexp-zmax">Grid z_max</label>
                  <output data-out="z_max">15.00</output>
                </div>
                <input id="msaexp-zmax" type="range" min="1.0" max="15.0" step="0.1" value="15.0" data-cursor="pointer" data-field="z_max" />
              </div>
              <div class="msaexp-field">
                <div class="msaexp-field-row">
                  <label for="msaexp-snr">Continuum SNR</label>
                  <output data-out="snr_continuum">18.0</output>
                </div>
                <input id="msaexp-snr" type="range" min="4" max="80" step="1" value="18" data-cursor="pointer" data-field="snr_continuum" />
              </div>
              <div class="msaexp-field">
                <div class="msaexp-field-row">
                  <label for="msaexp-lines">Line Strength Scale</label>
                  <output data-out="line_strength">1.60</output>
                </div>
                <input id="msaexp-lines" type="range" min="0.2" max="5.0" step="0.1" value="1.6" data-cursor="pointer" data-field="line_strength" />
              </div>
              <div class="msaexp-field">
                <div class="msaexp-field-row">
                  <label for="msaexp-ebv">Dust E(B-V) [mag]</label>
                  <output data-out="dust_ebv">0.12</output>
                </div>
                <input id="msaexp-ebv" type="range" min="0.0" max="1.2" step="0.02" value="0.12" data-cursor="pointer" data-field="dust_ebv" />
              </div>
              <div class="msaexp-field">
                <div class="msaexp-field-row">
                  <label for="msaexp-lsf">Shutter LSF Scale</label>
                  <output data-out="lsf_scale">1.30</output>
                </div>
                <input id="msaexp-lsf" type="range" min="0.7" max="2.2" step="0.05" value="1.3" data-cursor="pointer" data-field="lsf_scale" />
              </div>
              <div class="msaexp-field">
                <div class="msaexp-field-row">
                  <label for="msaexp-vel">Velocity Dispersion [km/s]</label>
                  <output data-out="velocity_disp_kms">85</output>
                </div>
                <input id="msaexp-vel" type="range" min="20" max="350" step="5" value="85" data-cursor="pointer" data-field="velocity_disp_kms" />
              </div>
              <button type="button" class="msaexp-btn msaexp-btn-primary" data-cursor="pointer" style="width:100%" data-action="run" data-tooltip="Extract 1D spectrum and fit redshift posterior">Run NIRSpec Fit</button>
              <div class="msaexp-status-msg" data-slot="status-msg" role="status" aria-live="polite"></div>
            </section>
            <section class="msaexp-card">
              <h3>Export Artifacts</h3>
              <div class="msaexp-export-row">
                <button type="button" class="msaexp-btn" data-cursor="pointer" data-action="export-csv" data-tooltip="Download 1D spectrum and model as CSV">CSV</button>
                <button type="button" class="msaexp-btn" data-cursor="pointer" data-action="export-json" data-tooltip="Download full msaexp JSON payload">JSON</button>
                <button type="button" class="msaexp-btn" data-cursor="pointer" data-action="export-py" data-tooltip="Download reproducible run_msaexp.py script">Python</button>
                <button type="button" class="msaexp-btn" data-cursor="pointer" data-action="export-bib" data-tooltip="Download BibTeX citations">BibTeX</button>
              </div>
            </section>
          </aside>
          <main class="msaexp-main">
            <div class="msaexp-tabs" role="tablist" aria-label="msaexp views">
              <button type="button" id="msaexp-tab-fit" class="msaexp-tab" role="tab" tabindex="0" aria-selected="true" aria-controls="msaexp-panel-fit" data-msaexp-tab="fit" data-cursor="pointer">NIRSpec Extraction &amp; Fit</button>
              <button type="button" id="msaexp-tab-lab" class="msaexp-tab" role="tab" tabindex="-1" aria-selected="false" aria-controls="msaexp-panel-lab" data-msaexp-tab="lab" data-cursor="pointer" data-tooltip="Runs msaexp on your 1D spectrum or parameters">Your data</button>
            </div>
            <div id="msaexp-panel-fit" class="msaexp-panel-wrap" role="tabpanel" aria-labelledby="msaexp-tab-fit">
            <section class="msaexp-kpi-grid" data-slot="kpis">
              <div class="msaexp-kpi"><div class="msaexp-kpi-label">Spectroscopic z_spec</div><div class="msaexp-kpi-value" data-kpi="z_spec">---</div></div>
              <div class="msaexp-kpi"><div class="msaexp-kpi-label">Reduced chi2 (dof)</div><div class="msaexp-kpi-value" data-kpi="chi2">---</div></div>
              <div class="msaexp-kpi"><div class="msaexp-kpi-label">Lines Detected (SNR &ge; 3)</div><div class="msaexp-kpi-value" data-kpi="lines">---</div></div>
              <div class="msaexp-kpi"><div class="msaexp-kpi-label">Balmer E(B-V)</div><div class="msaexp-kpi-value" data-kpi="ebv">---</div></div>
              <div class="msaexp-kpi"><div class="msaexp-kpi-label">Median LSF R</div><div class="msaexp-kpi-value" data-kpi="lsf_r">---</div></div>
            </section>
            <section class="msaexp-card">
              <h3>2D Rectified MSA Trace &amp; 1D Optimal Extraction Spectrum</h3>
              <div class="msaexp-canvas-wrap">
                <canvas role="img" class="msaexp-canvas" data-cursor="crosshair" data-canvas="spectrum" aria-label="2D Rectified MSA Trace & 1D Optimal Extraction Spectrum"></canvas>
              </div>
            </section>
            <section class="msaexp-card">
              <h3>Redshift Posterior p(z)</h3>
              <div class="msaexp-canvas-wrap msaexp-pz-wrap">
                <canvas role="img" class="msaexp-canvas" data-cursor="crosshair" data-canvas="pz" aria-label="Msaexp pz plot"></canvas>
              </div>
            </section>
            <section class="msaexp-card">
              <h3>Nebular Emission-Line Measurements</h3>
              <div class="msaexp-table-wrap">
                <table class="msaexp-table">
                  <thead>
                    <tr>
                      <th>Line</th>
                      <th>Rest (um)</th>
                      <th>Obs (um)</th>
                      <th>Flux (10^-18 cgs)</th>
                      <th>SNR</th>
                      <th>EW_rest (A)</th>
                      <th>FWHM (km/s)</th>
                      <th>Status</th>
                    </tr>
                  </thead>
                  <tbody data-slot="lines-tbody"></tbody>
                </table>
              </div>
            </section>
            </div>
            <div id="msaexp-panel-lab" class="msaexp-panel-wrap" role="tabpanel" aria-labelledby="msaexp-tab-lab" tabindex="0" hidden></div>
          </main>
        </div>
      </div>
    `;

    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop && !this.isPopout) {
        this.close();
      }
    });

    backdrop.querySelector('[data-action="close"]')?.addEventListener('click', () => this.close());
    backdrop.querySelectorAll<HTMLButtonElement>('[data-msaexp-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tab = btn.dataset.msaexpTab as MsaexpTabId | undefined;
        if (tab) this.switchTab(tab);
      });
    });
    backdrop.querySelector('[data-action="popout"]')?.addEventListener('click', () => {
      if (this.options.onPopOut) {
        this.options.onPopOut();
      } else {
        workspaceRouter.popOutToolkit('msaexp');
      }
    });
    backdrop.querySelector('[data-action="run"]')?.addEventListener('click', () => {
      void this.runFit();
    });

    backdrop.querySelectorAll<HTMLButtonElement>('[data-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const presetId = btn.dataset.preset;
        const found = MSAEXP_PRESETS.find((p) => p.id === presetId);
        if (!found) return;
        this.uploadedFile = null;
        this.syncUploadSlot();
        this.state = { ...found.request };
        this.syncControlsFromState();
        void this.runFit();
      });
    });

    const fileInput = backdrop.querySelector<HTMLInputElement>('[data-slot="file-input"]');
    backdrop.querySelector('[data-action="upload-file"]')?.addEventListener('click', () => {
      fileInput?.click();
    });
    backdrop.querySelector('[data-action="clear-upload"]')?.addEventListener('click', () => {
      this.uploadedFile = null;
      if (fileInput) fileInput.value = '';
      this.syncUploadSlot();
      void this.runFit();
    });
    fileInput?.addEventListener('change', () => {
      const file = fileInput.files?.[0];
      if (!file) return;
      if (file.size > MAX_MSAEXP_UPLOAD_BYTES) {
        this.setStatusMessage(`Upload rejected: ${file.name} exceeds 16 MiB limit.`);
        fileInput.value = '';
        return;
      }
      const reader = new FileReader();
      reader.onload = () => {
        if (this.destroyed) return;
        const buf = reader.result;
        if (!(buf instanceof ArrayBuffer)) return;
        const bytes = new Uint8Array(buf);
        if (isFitsUploadFile(file.name, bytes)) {
          this.uploadedFile = {
            filename: file.name,
            kind: 'fits',
            fits_base64: encodeMsaexpBytesToBase64(bytes),
          };
        } else {
          const text = new TextDecoder('utf-8').decode(bytes);
          this.uploadedFile = {
            filename: file.name,
            kind: 'csv',
            csv_text: text,
          };
        }
        this.syncUploadSlot();
        void this.runFit();
      };
      reader.onerror = () => {
        this.setStatusMessage(`Failed to read uploaded file: ${file.name}`);
      };
      reader.readAsArrayBuffer(file);
    });

    backdrop.querySelectorAll<HTMLInputElement | HTMLSelectElement>('[data-field]').forEach((ctrl) => {
      ctrl.addEventListener('input', () => {
        const field = ctrl.dataset.field as keyof MsaexpToolkitRequest | undefined;
        if (!field) return;
        if (field === 'grating') {
          this.state.grating = ctrl.value as MsaexpGrating;
        } else {
          const v = Number(ctrl.value);
          if (Number.isFinite(v)) {
            (this.state as unknown as Record<string, number>)[field] = v;
          }
        }
        if (this.state.z_max <= this.state.z_min + 0.1) {
          this.state.z_max = Math.min(15.0, this.state.z_min + 0.5);
        }
        this.syncControlsFromState();
      });
    });

    backdrop.querySelector('[data-action="export-csv"]')?.addEventListener('click', () => {
      if (!this.lastResult) return;
      triggerBlobDownload(
        new Blob([serializeMsaexpCsv(this.lastResult)], { type: 'text/csv;charset=utf-8' }),
        `${this.lastResult.preset_id}_${this.lastResult.grating}_spec.csv`,
      );
    });
    backdrop.querySelector('[data-action="export-json"]')?.addEventListener('click', () => {
      if (!this.lastResult) return;
      triggerBlobDownload(
        new Blob([JSON.stringify(this.lastResult, null, 2)], { type: 'application/json;charset=utf-8' }),
        `${this.lastResult.preset_id}_msaexp.json`,
      );
    });
    backdrop.querySelector('[data-action="export-py"]')?.addEventListener('click', () => {
      if (!this.lastResult) return;
      triggerBlobDownload(
        new Blob([this.lastResult.run_msaexp_py], { type: 'text/x-python;charset=utf-8' }),
        `run_msaexp_${this.lastResult.preset_id}.py`,
      );
    });
    backdrop.querySelector('[data-action="export-bib"]')?.addEventListener('click', () => {
      if (!this.lastResult) return;
      triggerBlobDownload(
        new Blob([this.lastResult.bibtex], { type: 'application/x-bibtex;charset=utf-8' }),
        'msaexp_references.bib',
      );
    });

    document.body.appendChild(backdrop);
    this.specCanvas = backdrop.querySelector<HTMLCanvasElement>('[data-canvas="spectrum"]');
    this.pzCanvas = backdrop.querySelector<HTMLCanvasElement>('[data-canvas="pz"]');
    if (this.specCanvas) {
      this.resizeObserverSpec = observeElementResize(this.specCanvas, () => this.renderSpectrumCanvas());
    }
    if (this.pzCanvas) {
      this.resizeObserverPz = observeElementResize(this.pzCanvas, () => this.renderPzCanvas());
    }
    this.syncControlsFromState();
    this.renderColdSkeletons();
  }

  private renderColdSkeletons(): void {
    const kpis = this.el?.querySelector<HTMLElement>('[data-slot="kpis"]');
    if (kpis) {
      kpis.innerHTML = `<div style="grid-column: 1 / -1;">${renderSkeletonCardStack({
        label: 'Loading msaexp JWST NIRSpec redshift and Balmer KPIs',
        cards: [
          { titleWidth: 44, lineWidths: [76, 58], compact: true },
          { titleWidth: 38, lineWidths: [70, 52], compact: true },
        ],
      })}</div>`;
    }
    const tbody = this.el?.querySelector<HTMLElement>('[data-slot="lines-tbody"]');
    if (tbody) {
      tbody.innerHTML = `<tr><td colspan="8">${renderSkeletonLines({
        label: 'Loading msaexp nebular emission-line measurements',
        widths: [60, 86, 74, 66],
        includeTitle: true,
        compact: true,
      })}</td></tr>`;
    }
  }

  private renderKpiMarkup(values: {
    zSpec: string;
    chi2: string;
    lines: string;
    ebv: string;
    lsfR: string;
  }): void {
    const kpis = this.el?.querySelector<HTMLElement>('[data-slot="kpis"]');
    if (!kpis) return;
    kpis.innerHTML = `
      <div class="msaexp-kpi"><div class="msaexp-kpi-label">Spectroscopic z_spec</div><div class="msaexp-kpi-value" data-kpi="z_spec">${escapeHtml(values.zSpec)}</div></div>
      <div class="msaexp-kpi"><div class="msaexp-kpi-label">Reduced chi2 (dof)</div><div class="msaexp-kpi-value" data-kpi="chi2">${escapeHtml(values.chi2)}</div></div>
      <div class="msaexp-kpi"><div class="msaexp-kpi-label">Lines Detected (SNR &ge; 3)</div><div class="msaexp-kpi-value" data-kpi="lines">${escapeHtml(values.lines)}</div></div>
      <div class="msaexp-kpi"><div class="msaexp-kpi-label">Balmer E(B-V)</div><div class="msaexp-kpi-value" data-kpi="ebv">${escapeHtml(values.ebv)}</div></div>
      <div class="msaexp-kpi"><div class="msaexp-kpi-label">Median LSF R</div><div class="msaexp-kpi-value" data-kpi="lsf_r">${escapeHtml(values.lsfR)}</div></div>
    `;
  }

  private clearColdSkeletons(): void {
    this.renderKpiMarkup({
      zSpec: '---',
      chi2: '---',
      lines: '---',
      ebv: '---',
      lsfR: '---',
    });
    const tbody = this.el?.querySelector<HTMLElement>('[data-slot="lines-tbody"]');
    if (tbody) {
      tbody.innerHTML = '<tr><td colspan="8">msaexp emission-line table unavailable.</td></tr>';
    }
  }

  private syncControlsFromState(): void {
    if (!this.el) return;
    const setVal = (field: keyof MsaexpToolkitRequest, text: string) => {
      const input = this.el?.querySelector<HTMLInputElement | HTMLSelectElement>(`[data-field="${field}"]`);
      if (input) input.value = String(this.state[field]);
      const out = this.el?.querySelector<HTMLOutputElement>(`[data-out="${field}"]`);
      if (out) out.textContent = text;
    };
    setVal('grating', this.state.grating);
    setVal('true_redshift', this.state.true_redshift.toFixed(2));
    setVal('z_min', this.state.z_min.toFixed(2));
    setVal('z_max', this.state.z_max.toFixed(2));
    setVal('snr_continuum', this.state.snr_continuum.toFixed(1));
    setVal('line_strength', this.state.line_strength.toFixed(2));
    setVal('dust_ebv', this.state.dust_ebv.toFixed(2));
    setVal('lsf_scale', this.state.lsf_scale.toFixed(2));
    setVal('velocity_disp_kms', String(Math.round(this.state.velocity_disp_kms)));

    this.el.querySelectorAll<HTMLButtonElement>('[data-preset]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.preset === this.state.preset_id);
    });
  }

  private syncUploadSlot(): void {
    const label = this.el?.querySelector<HTMLElement>('[data-slot="upload-label"]');
    const clearBtn = this.el?.querySelector<HTMLButtonElement>('[data-action="clear-upload"]');
    if (this.uploadedFile) {
      if (label) {
        label.textContent = `Loaded ${this.uploadedFile.kind.toUpperCase()}: ${this.uploadedFile.filename}`;
      }
      if (clearBtn) clearBtn.hidden = false;
    } else {
      if (label) label.textContent = 'Using synthetic preset (or upload DJA SPEC1D FITS / CSV)';
      if (clearBtn) clearBtn.hidden = true;
    }
  }

  private setStatusMessage(msg: string): void {
    const slot = this.el?.querySelector<HTMLElement>('[data-slot="status-msg"]');
    if (slot) slot.textContent = msg;
  }

  private async fetchBridgeStatus(): Promise<void> {
    if (this.destroyed) return;
    this.statusAbortController?.abort();
    const controller = new AbortController();
    this.statusAbortController = controller;
    try {
      const resp = await fetch(`${API_BASE}/api/toolkits/msaexp/status`, {
        signal: controller.signal,
      });
      if (this.destroyed || controller.signal.aborted || !resp.ok) return;
      const data = (await resp.json()) as MsaexpBridgeStatus;
      if (this.destroyed || controller.signal.aborted) return;
      this.bridgeStatus = data;
      const pill = this.el?.querySelector<HTMLElement>('[data-slot="bridge-pill"]');
      if (pill) {
        pill.textContent = 'Rust Native Engine (Python bridge optional)';
        pill.setAttribute('data-tooltip', data.note);
        if (data.python_bridge_available) setDetectedOnlyBadge(pill, `msaexp ${data.msaexp_version ?? ''}`);
      }
    } catch {
      // Non-fatal offline check
    } finally {
      if (this.statusAbortController === controller) {
        this.statusAbortController = null;
      }
    }
  }

  public async runFit(): Promise<void> {
    if (this.destroyed) return;
    this.runAbortController?.abort();
    const controller = new AbortController();
    this.runAbortController = controller;
    const seq = ++this.activeRequestSeq;
    this.setStatusMessage('Running JWST NIRSpec MSA extraction and redshift template fit...');
    if (!this.lastResult) {
      this.renderColdSkeletons();
    }
    try {
      const payload: Record<string, unknown> = this.uploadedFile
        ? {
            ...this.state,
            preset_id: 'custom',
            filename: this.uploadedFile.filename,
            ...(this.uploadedFile.kind === 'fits'
              ? { fits_base64: this.uploadedFile.fits_base64 }
              : { csv_text: this.uploadedFile.csv_text }),
          }
        : { ...this.state };
      const resp = await fetch(`${API_BASE}/api/toolkits/msaexp/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      if (this.destroyed || controller.signal.aborted || seq !== this.activeRequestSeq) return;
      if (!resp.ok) {
        const errText = await resp.text();
        if (this.destroyed || controller.signal.aborted || seq !== this.activeRequestSeq) return;
        if (!this.lastResult) {
          this.clearColdSkeletons();
        }
        this.setStatusMessage(`Fit failed (${resp.status}): ${errText}`);
        return;
      }
      const data = (await resp.json()) as MsaexpToolkitResponse;
      if (this.destroyed || controller.signal.aborted || seq !== this.activeRequestSeq) return;
      this.lastResult = data;
      this.renderResults(data);
      this.setStatusMessage(msaexpStatusMessage(data));
    } catch (err) {
      if (this.destroyed || controller.signal.aborted || seq !== this.activeRequestSeq) return;
      if (!this.lastResult) {
        this.clearColdSkeletons();
      }
      this.setStatusMessage(`Network error: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      if (this.runAbortController === controller) {
        this.runAbortController = null;
      }
    }
  }

  private renderResults(res: MsaexpToolkitResponse): void {
    if (!this.el) return;
    this.renderKpiMarkup({
      zSpec: res.z_quality === 'no_detection' ? 'none' : `${res.z_spec.toFixed(4)} ± ${res.z_err.toFixed(4)}`,
      chi2: `${res.reduced_chi2.toFixed(2)} (${res.dof})`,
      lines: String(res.n_lines_detected),
      ebv: msaexpEbvText(res.balmer),
      lsfR: `R = ${Math.round(res.median_lsf_r)}`,
    });

    const tbody = this.el.querySelector<HTMLElement>('[data-slot="lines-tbody"]');
    if (tbody) {
      tbody.innerHTML = res.lines
        .map((line) => {
          const status = !line.in_coverage
            ? '<span class="msaexp-badge-nondet">Out of band</span>'
            : line.snr >= 3
              ? '<span class="msaexp-badge-det">Detected</span>'
              : '<span class="msaexp-badge-nondet">Upper limit</span>';
          return `
            <tr>
              <td>${escapeHtml(line.label)}</td>
              <td>${line.rest_wave_um.toFixed(4)}</td>
              <td>${line.obs_wave_um.toFixed(4)}</td>
              <td>${line.in_coverage ? `${line.flux_1e18_cgs.toFixed(2)} +/- ${line.flux_err_1e18_cgs.toFixed(2)}` : '---'}</td>
              <td>${line.in_coverage ? line.snr.toFixed(1) : '---'}</td>
              <td>${line.in_coverage ? line.ew_rest_angstrom.toFixed(1) : '---'}</td>
              <td>${line.in_coverage ? Math.round(line.fwhm_kms) : '---'}</td>
              <td>${status}</td>
            </tr>`;
        })
        .join('');
    }

    this.renderSpectrumCanvas();
    this.renderPzCanvas();
  }

  private bindRovingTablists(): void {
    this.unbindRovingTablists();
    this.rovingTablistCleanups = Array.from(
      this.el.querySelectorAll<HTMLElement>('[role="tablist"]'),
    ).map((tl) => {
      const tabs = Array.from(tl.querySelectorAll<HTMLButtonElement>('[data-msaexp-tab]'));
      syncRovingTablistState(tabs, (b) => b.dataset.msaexpTab === this.activeTab);
      return bindRovingTablist(tl);
    });
  }

  private unbindRovingTablists(): void {
    for (const fn of this.rovingTablistCleanups) fn();
    this.rovingTablistCleanups = [];
  }

  private ensureLabViewMounted(): void {
    const host = this.el.querySelector<HTMLElement>('#msaexp-panel-lab');
    if (!host) return;
    if (!this.labView) {
      this.labView = new LabView('msaexp', {
        onNotify: this.options.onNotify,
        onOpenBuiltin: () => this.switchTab('fit'),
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

  private switchTab(tab: MsaexpTabId): void {
    this.activeTab = tab;
    const tabs = Array.from(this.el.querySelectorAll<HTMLButtonElement>('[data-msaexp-tab]'));
    syncRovingTablistState(tabs, (b) => b.dataset.msaexpTab === tab);
    const isLab = tab === 'lab';
    this.el.querySelector('.msaexp-body')?.classList.toggle('msaexp-body-lab', isLab);
    this.el.querySelector('.msaexp-dialog')?.classList.toggle('msaexp-mode-lab', isLab);
    const fitPanel = this.el.querySelector<HTMLElement>('#msaexp-panel-fit');
    const labPanel = this.el.querySelector<HTMLElement>('#msaexp-panel-lab');
    if (fitPanel) fitPanel.hidden = isLab;
    if (labPanel) labPanel.hidden = !isLab;
    if (isLab) {
      this.ensureLabViewMounted();
      return;
    }
    this.renderSpectrumCanvas();
    this.renderPzCanvas();
  }

  private renderSpectrumCanvas(): void {
    if (this.activeTab === 'lab') return;
    const canvas = this.specCanvas;
    const res = this.lastResult;
    if (!canvas || !res || res.spectrum.length < 2) return;
    const prep = prepareHiDpiCanvas(canvas);
    if (!prep) return;
    const { ctx, w, h } = prep;
    const light = isLightTheme();

    const bg = light ? '#ffffff' : '#0b1220';
    const gridColor = light ? 'rgba(15, 23, 42, 0.10)' : 'rgba(148, 175, 220, 0.14)';
    const axisColor = light ? '#334155' : '#94a3b8';
    const textColor = light ? '#0f172a' : '#e2e8f0';
    const dataColor = light ? '#0f172a' : '#cbd5e1';
    const modelColor = light ? '#0369a1' : '#38bdf8';
    const contColor = light ? '#b45309' : '#fbbf24';
    const markerColor = light ? '#047857' : '#34d399';

    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    const padL = 56;
    const padR = 16;
    const padT = 10;
    const traceH = 62;
    const gap = 14;
    const specTop = padT + traceH + gap;
    const padB = 34;
    const plotW = Math.max(10, w - padL - padR);
    const specH = Math.max(10, h - specTop - padB);

    const wMin = res.wave_min_um;
    const wMax = res.wave_max_um;
    const xOf = (wave: number) => padL + ((wave - wMin) / Math.max(1e-6, wMax - wMin)) * plotW;

    // 1. 2D Rectified MSA Trace Strip
    // A 2D image fabricated from 1D input is not drawn.
    const { n_spatial, n_wave, image_snr } = res.trace_2d.synthetic_from_1d
      ? { n_spatial: 0, n_wave: 0, image_snr: [] as number[] }
      : res.trace_2d;
    if (n_spatial > 0 && n_wave > 0 && image_snr.length === n_spatial * n_wave) {
      const cellW = plotW / n_wave;
      const cellH = traceH / n_spatial;
      for (let r = 0; r < n_spatial; r++) {
        for (let c = 0; c < n_wave; c++) {
          const snr = image_snr[r * n_wave + c];
          const t = Math.max(0, Math.min(1, (snr + 2) / 14));
          const red = Math.round(14 + t * 235);
          const grn = Math.round(18 + Math.pow(t, 1.3) * 185);
          const blu = Math.round(44 + Math.sin(t * Math.PI) * 140);
          ctx.fillStyle = `rgb(${red},${grn},${blu})`;
          ctx.fillRect(padL + c * cellW, padT + r * cellH, Math.ceil(cellW) + 0.5, Math.ceil(cellH) + 0.5);
        }
      }
      ctx.strokeStyle = axisColor;
      ctx.lineWidth = 1;
      ctx.strokeRect(padL, padT, plotW, traceH);
      ctx.fillStyle = textColor;
      ctx.font = `11px ${UI_SANS}`;
      ctx.textAlign = 'right';
      ctx.fillText('2D Trace', padL - 6, padT + traceH / 2 + 4);
    }

    // 2. 1D Spectrum Panel
    let yMin = Infinity;
    let yMax = -Infinity;
    for (const pt of res.spectrum) {
      if (pt.flux_ujy < yMin) yMin = pt.flux_ujy;
      if (pt.flux_ujy > yMax) yMax = pt.flux_ujy;
      if (pt.model_ujy > yMax) yMax = pt.model_ujy;
    }
    if (!Number.isFinite(yMin) || !Number.isFinite(yMax) || yMax <= yMin) {
      yMin = 0;
      yMax = 1;
    }
    const yPad = (yMax - yMin) * 0.14;
    yMin -= yPad * 0.4;
    yMax += yPad;
    const yOf = (val: number) => specTop + specH - ((val - yMin) / Math.max(1e-9, yMax - yMin)) * specH;

    // Grid
    ctx.strokeStyle = gridColor;
    ctx.lineWidth = 1;
    for (let g = 0; g <= 4; g++) {
      const gy = specTop + (g / 4) * specH;
      ctx.beginPath();
      ctx.moveTo(padL, gy);
      ctx.lineTo(padL + plotW, gy);
      ctx.stroke();
    }

    // Detected emission-line vertical markers
    ctx.font = `10px ${UI_MONO}`;
    ctx.textAlign = 'center';
    for (const line of res.lines) {
      if (!line.in_coverage || line.snr < 2.5) continue;
      const lx = xOf(line.obs_wave_um);
      ctx.strokeStyle = markerColor;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(lx, specTop);
      ctx.lineTo(lx, specTop + specH);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = markerColor;
      ctx.fillText(line.label, lx, specTop + 11);
    }

    // Observed 1D step curve
    ctx.strokeStyle = dataColor;
    ctx.lineWidth = 1.1;
    ctx.beginPath();
    res.spectrum.forEach((pt, idx) => {
      const x = xOf(pt.wave_um);
      const y = yOf(pt.flux_ujy);
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    // Continuum spline
    ctx.strokeStyle = contColor;
    ctx.lineWidth = 1.25;
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    res.spectrum.forEach((pt, idx) => {
      const x = xOf(pt.wave_um);
      const y = yOf(pt.continuum_ujy);
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();
    ctx.setLineDash([]);

    // Best-fit joint model
    ctx.strokeStyle = modelColor;
    ctx.lineWidth = 1.9;
    ctx.beginPath();
    res.spectrum.forEach((pt, idx) => {
      const x = xOf(pt.wave_um);
      const y = yOf(pt.model_ujy);
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    // Axes & labels (plain Unicode, zero raw LaTeX)
    ctx.strokeStyle = axisColor;
    ctx.lineWidth = 1;
    ctx.strokeRect(padL, specTop, plotW, specH);

    ctx.fillStyle = textColor;
    ctx.font = `11px ${UI_SANS}`;
    ctx.textAlign = 'center';
    for (let t = 0; t <= 5; t++) {
      const val = wMin + (t / 5) * (wMax - wMin);
      const tx = xOf(val);
      ctx.fillText(`${val.toFixed(2)}`, tx, specTop + specH + 14);
    }
    ctx.fillText('Observed Wavelength (um)', padL + plotW / 2, h - 5);

    ctx.textAlign = 'right';
    for (let t = 0; t <= 3; t++) {
      const val = yMin + (t / 3) * (yMax - yMin);
      ctx.fillText(val.toFixed(2), padL - 6, yOf(val) + 3);
    }
  }

  private renderPzCanvas(): void {
    if (this.activeTab === 'lab') return;
    const canvas = this.pzCanvas;
    const res = this.lastResult;
    if (!canvas || !res || res.pz_curve.length < 2) return;
    const prep = prepareHiDpiCanvas(canvas);
    if (!prep) return;
    const { ctx, w, h } = prep;
    const light = isLightTheme();

    const bg = light ? '#ffffff' : '#0b1220';
    const axisColor = light ? '#334155' : '#94a3b8';
    const textColor = light ? '#0f172a' : '#e2e8f0';
    const curveColor = light ? '#0369a1' : '#38bdf8';
    const fillColor = light ? 'rgba(3, 105, 161, 0.18)' : 'rgba(56, 189, 248, 0.22)';
    const peakColor = light ? '#be123c' : '#fb7185';

    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    const padL = 52;
    const padR = 16;
    const padT = 14;
    const padB = 30;
    const plotW = Math.max(10, w - padL - padR);
    const plotH = Math.max(10, h - padT - padB);

    const zMin = res.pz_curve[0].z;
    const zMax = res.pz_curve[res.pz_curve.length - 1].z;
    let pMax = 0;
    for (const pt of res.pz_curve) {
      if (pt.pdf > pMax) pMax = pt.pdf;
    }
    pMax = Math.max(pMax, 1e-6);

    const xOf = (z: number) => padL + ((z - zMin) / Math.max(1e-6, zMax - zMin)) * plotW;
    const yOf = (p: number) => padT + plotH - (p / pMax) * plotH * 0.92;

    // Filled area
    ctx.fillStyle = fillColor;
    ctx.beginPath();
    ctx.moveTo(xOf(res.pz_curve[0].z), padT + plotH);
    for (const pt of res.pz_curve) {
      ctx.lineTo(xOf(pt.z), yOf(pt.pdf));
    }
    ctx.lineTo(xOf(res.pz_curve[res.pz_curve.length - 1].z), padT + plotH);
    ctx.closePath();
    ctx.fill();

    // Curve stroke
    ctx.strokeStyle = curveColor;
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    res.pz_curve.forEach((pt, idx) => {
      const x = xOf(pt.z);
      const y = yOf(pt.pdf);
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    // Best-fit z_spec vertical indicator
    const zx = xOf(res.z_spec);
    ctx.strokeStyle = peakColor;
    ctx.lineWidth = 1.5;
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    ctx.moveTo(zx, padT);
    ctx.lineTo(zx, padT + plotH);
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.fillStyle = peakColor;
    ctx.font = `11px ${UI_MONO}`;
    const labelAlign = zx > padL + plotW * 0.72 ? 'right' : 'left';
    ctx.textAlign = labelAlign;
    const labelX = zx > padL + plotW * 0.72 ? zx - 6 : zx + 6;
    drawMathText(ctx, `z_{spec} = ${res.z_spec.toFixed(4)}`, labelX, padT + 14, {
      color: peakColor,
      align: labelAlign,
    });

    // Axes
    ctx.strokeStyle = axisColor;
    ctx.lineWidth = 1;
    ctx.strokeRect(padL, padT, plotW, plotH);

    ctx.fillStyle = textColor;
    ctx.font = `11px ${UI_SANS}`;
    ctx.textAlign = 'center';
    for (let t = 0; t <= 5; t++) {
      const zVal = zMin + (t / 5) * (zMax - zMin);
      ctx.fillText(zVal.toFixed(1), xOf(zVal), padT + plotH + 13);
    }
    ctx.fillText('Redshift z', padL + plotW / 2, h - 4);

    ctx.textAlign = 'right';
    ctx.fillText('p(z)', padL - 8, padT + plotH / 2 + 4);
  }
}
