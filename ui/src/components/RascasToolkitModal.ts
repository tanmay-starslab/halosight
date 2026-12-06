/**
 * Dual-Engine RASCAS / COLT Cosmological Resonant-Line MCRT & Mock MUSE/KCWI IFU Modal.
 *
 * Implements Michel-Dansac et al. (2020) RASCAS & Smith et al. (2015) COLT mock 3D IFU
 * cube synthesis for CGM Ly-alpha, Mg II, and C IV halos with interactive 2D narrowband
 * SB, Moment-1 velocity, and Moment-2 dispersion maps, integrated resonant spectrum,
 * radial SB profile, and CSV / JSON / Python / RASCAS namelist export.
 */

import { API_BASE } from '../api/coreClient';
import { getToolkitGlassIcon } from '../icons/toolkitGlassIcons';
import { prepareHiDpiCanvas } from '../utils/canvasHiDpi';
import { UI_SANS } from '../utils/typography';

import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { consumeEscapeEvent } from '../lib/modalOverlayGuard';
import { bindRovingTablist, syncRovingTablistState } from '../lib/rovingTablist';
import { setDetectedOnlyBadge } from '../lib/engineLabel';
import {
  augmentScriptWithUpload,
  createRealDataBridgeBar,
  resolveHonestEngineProvenance,
  type RealDataBridgeBarHandle,
  type ToolkitUploadInspectResult,
} from '../lib/toolkitRealDataBridge';
export type RascasResonantLine = 'lya' | 'mgii' | 'civ';
export type RascasIfuInstrument = 'muse_wide' | 'muse_deep' | 'kcwi_medium' | 'kcwi_small';

export const RASCAS_PRESET_IDS = [
  'muse_lya_outflow_z3',
  'kcwi_lya_inflow_z23',
  'muse_mgii_halo_z10',
  'kcwi_civ_nebula_z26',
  'muse_mxdf_static_z42',
] as const;

export type RascasPresetId = (typeof RASCAS_PRESET_IDS)[number];

export interface RascasToolkitRequest {
  preset_id: RascasPresetId | string;
  line: RascasResonantLine;
  instrument: RascasIfuInstrument;
  redshift: number;
  log_nhi_cm2: number;
  v_exp_kms: number;
  v_turb_kms: number;
  temperature_k: number;
  tau_dust: number;
  halo_scale_kpc: number;
  inclination_deg: number;
  v_rot_kms: number;
  luminosity_erg_s: number;
  n_spatial: number;
  n_vel: number;
  fov_arcsec: number;
  v_half_window_kms: number;
  n_photons: number;
  seed: number;
}

export interface RascasBridgeStatus {
  toolkit_id: string;
  native_available: boolean;
  native_engine: string;
  rascas_binary_available: boolean;
  colt_binary_available: boolean;
  python_bridge_available: boolean;
  astropy_version?: string | null;
  mpdaf_version?: string | null;
  install_command: string;
  probe_note: string;
}

export interface IfuCubeSummary {
  nx: number;
  ny: number;
  nv: number;
  spaxel_arcsec: number;
  fov_arcsec: number;
  dv_kms: number;
  psf_fwhm_arcsec: number;
  lsf_fwhm_kms: number;
  lambda_rest_a: number;
  lambda_obs_a: number;
  in_instrument_band: boolean;
  instrument_band_a: [number, number];
  kpc_per_arcsec: number;
  luminosity_distance_mpc: number;
  sb_dimming_factor: number;
}

export interface ResonantDiagnostics {
  f_esc: number;
  tau_0: number;
  voigt_a: number;
  doppler_b_kms: number;
  mean_n_scatterings: number;
  blue_peak_v_kms: number;
  red_peak_v_kms: number;
  peak_separation_kms: number;
  blue_red_flux_ratio: number;
  red_asymmetry_af: number;
  spectral_skewness: number;
  fwhm_kms: number;
  total_observed_flux_1e18: number;
  peak_sb_1e18: number;
  half_light_radius_kpc: number;
  half_light_radius_arcsec: number;
  doublet_flux_ratio: number | null;
  kinematic_regime: string;
}

export interface SpectralPoint {
  velocity_kms: number;
  wavelength_obs_a: number;
  flux_1e18: number;
  intrinsic_flux_1e18: number;
  flux_err_1e18: number;
}

export interface RadialSbBin {
  r_arcsec: number;
  r_kpc: number;
  sb_1e18: number;
  sb_err_1e18: number;
  moment1_kms: number;
  moment2_kms: number;
}

export interface RascasToolkitResult {
  toolkit_id: string;
  engine_used: string;
  preset_id: string;
  line: RascasResonantLine;
  line_label: string;
  instrument: RascasIfuInstrument;
  instrument_label: string;
  redshift: number;
  cube_summary: IfuCubeSummary;
  diagnostics: ResonantDiagnostics;
  x_arcsec: number[];
  y_arcsec: number[];
  narrowband_sb_map: number[][];
  moment1_vel_map: number[][];
  moment2_disp_map: number[][];
  radial_sb_profile: RadialSbBin[];
  integrated_spectrum: SpectralPoint[];
  rascas_params_cfg: string;
  run_rascas_colt_py: string;
  bibtex: string;
}

interface PresetDef {
  id: RascasPresetId;
  label: string;
  request: RascasToolkitRequest;
}

const PRESETS: readonly PresetDef[] = [
  {
    id: 'muse_lya_outflow_z3',
    label: 'MUSE z=3.15 Lyα Outflow Halo',
    request: {
      preset_id: 'muse_lya_outflow_z3',
      line: 'lya',
      instrument: 'muse_wide',
      redshift: 3.15,
      log_nhi_cm2: 19.6,
      v_exp_kms: 160,
      v_turb_kms: 45,
      temperature_k: 15000,
      tau_dust: 0.35,
      halo_scale_kpc: 18,
      inclination_deg: 55,
      v_rot_kms: 95,
      luminosity_erg_s: 3.5e42,
      n_spatial: 24,
      n_vel: 64,
      fov_arcsec: 10,
      v_half_window_kms: 900,
      n_photons: 4000,
      seed: 42,
    },
  },
  {
    id: 'kcwi_lya_inflow_z23',
    label: 'KCWI z=2.35 Lyα Cold Inflow',
    request: {
      preset_id: 'kcwi_lya_inflow_z23',
      line: 'lya',
      instrument: 'kcwi_small',
      redshift: 2.35,
      log_nhi_cm2: 19.2,
      v_exp_kms: -115,
      v_turb_kms: 35,
      temperature_k: 12000,
      tau_dust: 0.12,
      halo_scale_kpc: 24,
      inclination_deg: 45,
      v_rot_kms: 120,
      luminosity_erg_s: 4.8e42,
      n_spatial: 24,
      n_vel: 64,
      fov_arcsec: 12,
      v_half_window_kms: 800,
      n_photons: 4000,
      seed: 235,
    },
  },
  {
    id: 'muse_mgii_halo_z10',
    label: 'MUSE z=0.95 Mg II Wind Halo',
    request: {
      preset_id: 'muse_mgii_halo_z10',
      line: 'mgii',
      instrument: 'muse_wide',
      redshift: 0.95,
      log_nhi_cm2: 19.8,
      v_exp_kms: 140,
      v_turb_kms: 55,
      temperature_k: 10000,
      tau_dust: 0.45,
      halo_scale_kpc: 14,
      inclination_deg: 65,
      v_rot_kms: 145,
      luminosity_erg_s: 1.6e41,
      n_spatial: 24,
      n_vel: 64,
      fov_arcsec: 10,
      v_half_window_kms: 1200,
      n_photons: 4000,
      seed: 95,
    },
  },
  {
    id: 'kcwi_civ_nebula_z26',
    label: 'KCWI z=2.60 C IV QSO Nebula',
    request: {
      preset_id: 'kcwi_civ_nebula_z26',
      line: 'civ',
      instrument: 'kcwi_medium',
      redshift: 2.6,
      log_nhi_cm2: 18.9,
      v_exp_kms: 90,
      v_turb_kms: 70,
      temperature_k: 80000,
      tau_dust: 0.15,
      halo_scale_kpc: 32,
      inclination_deg: 40,
      v_rot_kms: 110,
      luminosity_erg_s: 2.2e43,
      n_spatial: 24,
      n_vel: 64,
      fov_arcsec: 14,
      v_half_window_kms: 1100,
      n_photons: 4000,
      seed: 260,
    },
  },
  {
    id: 'muse_mxdf_static_z42',
    label: 'MUSE MXDF z=4.20 Static Halo',
    request: {
      preset_id: 'muse_mxdf_static_z42',
      line: 'lya',
      instrument: 'muse_deep',
      redshift: 4.2,
      log_nhi_cm2: 20.0,
      v_exp_kms: 0,
      v_turb_kms: 30,
      temperature_k: 10000,
      tau_dust: 0.25,
      halo_scale_kpc: 16,
      inclination_deg: 30,
      v_rot_kms: 45,
      luminosity_erg_s: 6.5e42,
      n_spatial: 24,
      n_vel: 64,
      fov_arcsec: 9,
      v_half_window_kms: 900,
      n_photons: 4000,
      seed: 420,
    },
  },
];

export function defaultRascasRequest(): RascasToolkitRequest {
  return { ...PRESETS[0].request };
}

export function fmtFinite(v: number, digits = 2): string {
  if (!Number.isFinite(v)) return '--';
  const s = v.toFixed(digits);
  return v < 0 ? `\u2212${s.slice(1)}` : s;
}

export function fmtSci(v: number, digits = 2): string {
  if (!Number.isFinite(v)) return '--';
  return v.toExponential(digits);
}

type ActiveTab = 'maps' | 'spectrum' | 'radial' | 'export';

export interface RascasToolkitModalOptions {
  onNotify?: (title: string, detail?: string) => void;
  onPopOut?: () => void;
}

const STYLE_ID = 'rascas-toolkit-modal-styles';

function ensureStyles(): void {
  if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `
.rascas-tk-backdrop {
  position: fixed;
  inset: 0;
  z-index: var(--z-modal);
  background: rgba(5, 8, 16, 0.72);
  backdrop-filter: blur(8px);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 16px;
}
.rascas-tk-backdrop[hidden] { display: none; }
.rascas-tk-dialog {
  width: min(1160px, 96vw);
  max-height: 92vh;
  background: #0d1322;
  color: #e6edf8;
  border: 1px solid rgba(148, 163, 184, 0.28);
  border-radius: 16px;
  box-shadow: 0 24px 64px rgba(0, 0, 0, 0.55);
  display: flex;
  flex-direction: column;
  overflow: hidden;
  font-family: var(--font-sans, system-ui, -apple-system, sans-serif);
}
[data-theme="light"] .rascas-tk-dialog {
  background: #f8fafc;
  color: #0f172a;
  border-color: rgba(15, 23, 42, 0.16);
  box-shadow: 0 20px 52px rgba(15, 23, 42, 0.18);
}
.rascas-tk-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 14px 18px;
  border-bottom: 1px solid rgba(148, 163, 184, 0.22);
}
[data-theme="light"] .rascas-tk-header {
  border-bottom-color: rgba(15, 23, 42, 0.12);
}
.rascas-tk-title-wrap {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
}
.rascas-tk-title {
  margin: 0;
  font-size: 1.05rem;
  font-weight: 650;
  line-height: 1.25;
}
.rascas-tk-subtitle {
  margin: 2px 0 0;
  font-size: 0.78rem;
  color: #9fb2cc;
}
[data-theme="light"] .rascas-tk-subtitle {
  color: #334155;
}
.rascas-tk-header-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}
.rascas-tk-badge {
  font-size: 0.72rem;
  font-weight: 600;
  padding: 4px 10px;
  border-radius: 999px;
  background: rgba(56, 189, 248, 0.16);
  color: #7dd3fc;
  border: 1px solid rgba(56, 189, 248, 0.36);
}
[data-theme="light"] .rascas-tk-badge {
  background: #e0f2fe;
  color: #0369a1;
  border-color: #7dd3fc;
}
.rascas-tk-btn {
  background: rgba(30, 41, 59, 0.85);
  color: #e6edf8;
  border: 1px solid rgba(148, 163, 184, 0.34);
  border-radius: 8px;
  padding: 6px 12px;
  font-size: 0.8rem;
  font-weight: 600;
  cursor: pointer;
  transition: background 140ms ease, border-color 140ms ease;
}
.rascas-tk-btn:hover { background: rgba(51, 65, 85, 0.95); }
.rascas-tk-btn:focus-visible {
  outline: 2px solid #38bdf8;
  outline-offset: 2px;
}
.rascas-tk-btn-primary {
  background: #0369a1;
  color: #ffffff;
  border-color: #0284c7;
}
.rascas-tk-btn-primary:hover { background: #075985; }
[data-theme="light"] .rascas-tk-btn {
  background: #ffffff;
  color: #0f172a;
  border-color: rgba(15, 23, 42, 0.22);
}
[data-theme="light"] .rascas-tk-btn:hover { background: #e2e8f0; }
[data-theme="light"] .rascas-tk-btn-primary {
  background: #0369a1;
  color: #ffffff;
  border-color: #0369a1;
}
.rascas-tk-body {
  display: grid;
  grid-template-columns: 300px 1fr;
  min-height: 0;
  flex: 1;
  overflow: hidden;
}
@media (max-width: 860px) {
  .rascas-tk-body { grid-template-columns: 1fr; overflow-y: auto; }
}
.rascas-tk-controls {
  padding: 14px 16px;
  border-right: 1px solid rgba(148, 163, 184, 0.2);
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
[data-theme="light"] .rascas-tk-controls {
  border-right-color: rgba(15, 23, 42, 0.12);
}
.rascas-tk-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.rascas-tk-field label {
  font-size: 0.74rem;
  font-weight: 600;
  color: #cbd5e1;
  display: flex;
  justify-content: space-between;
}
[data-theme="light"] .rascas-tk-field label { color: #1e293b; }
.rascas-tk-field select,
.rascas-tk-field input[type="number"] {
  background: #131c31;
  color: #f1f5f9;
  border: 1px solid rgba(148, 163, 184, 0.32);
  border-radius: 7px;
  padding: 6px 8px;
  font-size: 0.8rem;
}
[data-theme="light"] .rascas-tk-field select,
[data-theme="light"] .rascas-tk-field input[type="number"] {
  background: #ffffff;
  color: #0f172a;
  border-color: rgba(15, 23, 42, 0.22);
}
.rascas-tk-field select:focus-visible,
.rascas-tk-field input:focus-visible {
  outline: 2px solid #38bdf8;
  outline-offset: 1px;
}
.rascas-tk-main {
  padding: 14px 18px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.rascas-tk-kpis {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(120px, 1fr));
  gap: 8px;
}
.rascas-tk-kpi {
  background: rgba(15, 23, 42, 0.75);
  border: 1px solid rgba(148, 163, 184, 0.22);
  border-radius: 10px;
  padding: 8px 10px;
}
[data-theme="light"] .rascas-tk-kpi {
  background: #ffffff;
  border-color: rgba(15, 23, 42, 0.14);
}
.rascas-tk-kpi-label {
  font-size: 0.68rem;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: #94a3b8;
}
[data-theme="light"] .rascas-tk-kpi-label { color: #475569; }
.rascas-tk-kpi-val {
  font-size: 0.96rem;
  font-weight: 700;
  margin-top: 2px;
  font-variant-numeric: tabular-nums;
}
.rascas-tk-tabs {
  display: flex;
  gap: 6px;
  border-bottom: 1px solid rgba(148, 163, 184, 0.22);
  padding-bottom: 8px;
}
.rascas-tk-tab {
  background: transparent;
  color: #cbd5e1;
  border: 1px solid transparent;
  border-radius: 8px;
  padding: 6px 12px;
  font-size: 0.8rem;
  font-weight: 600;
  cursor: pointer;
}
.rascas-tk-tab[aria-selected="true"] {
  background: rgba(56, 189, 248, 0.16);
  color: #7dd3fc;
  border-color: rgba(56, 189, 248, 0.42);
}
[data-theme="light"] .rascas-tk-tab { color: #334155; }
[data-theme="light"] .rascas-tk-tab[aria-selected="true"] {
  background: #e0f2fe;
  color: #0369a1;
  border-color: #38bdf8;
}
.rascas-tk-tab:focus-visible {
  outline: 2px solid #38bdf8;
  outline-offset: 2px;
}
.rascas-tk-canvas-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px;
}
@media (max-width: 960px) {
  .rascas-tk-canvas-grid { grid-template-columns: 1fr; }
}
.rascas-tk-panel {
  background: rgba(15, 23, 42, 0.6);
  border: 1px solid rgba(148, 163, 184, 0.22);
  border-radius: 10px;
  padding: 10px;
}
[data-theme="light"] .rascas-tk-panel {
  background: #ffffff;
  border-color: rgba(15, 23, 42, 0.14);
}
.rascas-tk-panel-title {
  font-size: 0.76rem;
  font-weight: 650;
  margin-bottom: 6px;
}
.rascas-tk-canvas {
  width: 100%;
  height: 230px;
  display: block;
  border-radius: 6px;
}
.rascas-tk-canvas-wide {
  width: 100%;
  height: 300px;
  display: block;
  border-radius: 6px;
}
.rascas-tk-code {
  background: #070b14;
  color: #e2e8f0;
  border: 1px solid rgba(148, 163, 184, 0.25);
  border-radius: 8px;
  padding: 10px;
  font-family: var(--font-mono);
  font-size: 0.74rem;
  max-height: 220px;
  overflow: auto;
  white-space: pre;
}
[data-theme="light"] .rascas-tk-code {
  background: #f1f5f9;
  color: #0f172a;
  border-color: rgba(15, 23, 42, 0.16);
}
.rascas-tk-error {
  padding: 8px 12px;
  border-radius: 8px;
  background: rgba(239, 68, 68, 0.16);
  color: #fecaca;
  border: 1px solid rgba(239, 68, 68, 0.45);
  font-size: 0.8rem;
}
[data-theme="light"] .rascas-tk-error {
  background: #fee2e2;
  color: #991b1b;
  border-color: #fca5a5;
}
@media (prefers-reduced-motion: reduce) {
  .rascas-tk-btn,
  .rascas-tk-tab {
    transition: none !important;
  }
}
`;
  document.head.appendChild(style);
}

function isLightTheme(): boolean {
  return (
    typeof document !== 'undefined' &&
    document.documentElement.getAttribute('data-theme') === 'light'
  );
}

function sampleMagma(t: number): [number, number, number] {
  const c = Math.max(0, Math.min(1, t));
  const r = Math.round(Math.min(255, Math.pow(c, 0.58) * 252));
  const g = Math.round(Math.min(255, Math.pow(c, 1.45) * 228));
  const b = Math.round(Math.min(255, (0.12 + 0.72 * Math.sin(c * Math.PI * 0.92)) * 220));
  return [r, g, b];
}

function sampleDivergingBlueRed(t: number): [number, number, number] {
  const c = Math.max(-1, Math.min(1, t));
  if (c < 0) {
    const a = -c;
    return [
      Math.round(235 * (1 - a) + 37 * a),
      Math.round(240 * (1 - a) + 99 * a),
      Math.round(248 * (1 - a) + 235 * a),
    ];
  }
  const a = c;
  return [
    Math.round(235 * (1 - a) + 220 * a),
    Math.round(240 * (1 - a) + 38 * a),
    Math.round(248 * (1 - a) + 38 * a),
  ];
}

function sampleViridis(t: number): [number, number, number] {
  const c = Math.max(0, Math.min(1, t));
  const r = Math.round(68 + 185 * Math.pow(c, 1.4));
  const g = Math.round(1 + 228 * Math.pow(c, 0.85));
  const b = Math.round(84 + 100 * Math.sin(c * Math.PI) * (1 - 0.55 * c));
  return [Math.min(255, r), Math.min(255, g), Math.min(255, b)];
}

export class RascasToolkitModal {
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
  private readonly options: RascasToolkitModalOptions;
  private backdrop: HTMLDivElement | null = null;
  private req: RascasToolkitRequest = defaultRascasRequest();
  private result: RascasToolkitResult | null = null;
  private bridgeStatus: RascasBridgeStatus | null = null;
  private activeTab: ActiveTab = 'maps';
  private openState = false;
  private previouslyFocused: HTMLElement | null = null;
  private runController: AbortController | null = null;
  private statusController: AbortController | null = null;
  private runRequestGen = 0;
  private statusRequestGen = 0;
  private realBridge: RealDataBridgeBarHandle | null = null;
  private readonly onKeyDown = (e: KeyboardEvent): void => {
    if (e.key === 'Escape' && this.openState) {
      consumeEscapeEvent(e);
      this.close();
    }
  };

  constructor(options: RascasToolkitModalOptions = {}) {
    this.options = options;
    this.el = document.createElement('div');
    this.el.className = 'rascas-tk-backdrop';
    this.el.hidden = true;
    this.el.setAttribute('aria-hidden', 'true');
  }

  public isOpen(): boolean {
    return this.openState;
  }

  public async open(opts?: { popout?: boolean; presetId?: string | null }): Promise<void> {
    if (opts?.popout && this.options.onPopOut) {
      this.options.onPopOut();
      return;
    }
    ensureStyles();
    this.previouslyFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (!this.backdrop) {
      this.buildDom();
    }
    if (opts?.presetId) {
      const normalized = opts.presetId.trim().toLowerCase();
      const matched = PRESETS.find((p) => p.id.toLowerCase() === normalized);
      if (matched) {
        this.req = { ...matched.request };
        this.syncControlsFromRequest();
      }
    }
    if (this.backdrop) {
      this.backdrop.hidden = false;
    (this.focusTrap ??= new ModalFocusTrap(this.el)).activate();
      this.backdrop.setAttribute('aria-hidden', 'false');
    }
    this.openState = true;
    window.addEventListener('keydown', this.onKeyDown);
    const closeBtn = this.backdrop?.querySelector<HTMLButtonElement>('[data-action="close"]');
    closeBtn?.focus();
    void this.fetchStatus();
    void this.runSimulation();
      this._bindRovingTablists();
  }

  public close(opts?: { silent?: boolean }): void {
    this._unbindRovingTablists();
    this.focusTrap?.deactivate({ restoreFocus: !opts?.silent });
    this.openState = false;
    this.abortPendingRequests();
    window.removeEventListener('keydown', this.onKeyDown);
    if (this.backdrop) {
      this.backdrop.hidden = true;
      this.backdrop.setAttribute('aria-hidden', 'true');
    }
    if (this.previouslyFocused && typeof this.previouslyFocused.focus === 'function') {
      this.previouslyFocused.focus();
      this.previouslyFocused = null;
    }
  }

  public destroy(): void {
    this._unbindRovingTablists();
    this.focusTrap?.destroy();
    this.realBridge?.destroy();
    this.realBridge = null;
    this.close();
    this.backdrop?.remove();
    this.backdrop = null;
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

  private buildDom(): void {
    const backdrop = this.el;
    backdrop.addEventListener('click', (ev) => {
      if (ev.target === backdrop) this.close();
    });

    const iconHtml = getToolkitGlassIcon('rascas', 34);
    const presetOptions = PRESETS.map(
      (p) => `<option value="${p.id}">${p.label}</option>`,
    ).join('');

    backdrop.innerHTML = `
      <div class="rascas-tk-dialog" role="dialog" aria-modal="true" aria-labelledby="rascas-tk-title">
        <div class="rascas-tk-header">
          <div class="rascas-tk-title-wrap">
            <div>${iconHtml}</div>
            <div>
              <h2 class="rascas-tk-title" id="rascas-tk-title">RASCAS / COLT Resonant-Line MCRT &amp; Mock IFU Studio</h2>
              <p class="rascas-tk-subtitle">Michel-Dansac+20 / Smith+15 CGM emission halos and mock VLT/MUSE &amp; Keck/KCWI 3D cubes</p>
            </div>
          </div>
          <div class="rascas-tk-header-actions">
            <span class="rascas-tk-badge" data-role="bridge-badge" data-tooltip="Built-in Rust Analytical Preview readiness and optional local RASCAS/COLT bridge">Analytical Preview</span>
            <button type="button" class="rascas-tk-btn" data-action="popout" data-tooltip="Open RASCAS/COLT Studio in a detached window">Pop Out</button>
            <button type="button" class="rascas-tk-btn" data-action="close" aria-label="Close RASCAS/COLT Studio" data-tooltip="Close modal (Esc)">Close</button>
          </div>
        </div>
        <div class="rascas-tk-body">
          <aside class="rascas-tk-controls" aria-label="RASCAS/COLT physical parameters">
            <div class="rascas-tk-field">
              <label for="rascas-preset">Astrophysical Preset</label>
              <select id="rascas-preset" data-field="preset_id">${presetOptions}</select>
            </div>
            <div class="rascas-tk-field">
              <label for="rascas-line">Resonant Transition</label>
              <select id="rascas-line" data-field="line">
                <option value="lya">H I Lyα 1215.67 Å</option>
                <option value="mgii">Mg II 2796 / 2803 Å</option>
                <option value="civ">C IV 1548 / 1550 Å</option>
              </select>
            </div>
            <div class="rascas-tk-field">
              <label for="rascas-inst">IFU Instrument (PSF / LSF)</label>
              <select id="rascas-inst" data-field="instrument">
                <option value="muse_wide">VLT/MUSE WFM-AO (0.65", 115 km/s)</option>
                <option value="muse_deep">VLT/MUSE MXDF Deep (0.55", 105 km/s)</option>
                <option value="kcwi_medium">Keck/KCWI Medium BM (0.80", 75 km/s)</option>
                <option value="kcwi_small">Keck/KCWI Small BH2 (0.70", 30 km/s)</option>
              </select>
            </div>
            <div class="rascas-tk-field">
              <label for="rascas-z">Redshift z <span data-val="redshift">3.15</span></label>
              <input id="rascas-z" type="number" step="0.05" min="0.05" max="10" data-field="redshift" value="3.15" />
            </div>
            <div class="rascas-tk-field">
              <label for="rascas-nhi">log₁₀(N_HI / cm⁻²) <span data-val="log_nhi_cm2">19.60</span></label>
              <input id="rascas-nhi" type="number" step="0.1" min="16" max="22" data-field="log_nhi_cm2" value="19.6" />
            </div>
            <div class="rascas-tk-field">
              <label for="rascas-vexp">Radial v_exp (km/s, &gt;0 outflow) <span data-val="v_exp_kms">160</span></label>
              <input id="rascas-vexp" type="number" step="10" min="-500" max="500" data-field="v_exp_kms" value="160" />
            </div>
            <div class="rascas-tk-field">
              <label for="rascas-vturb">Turbulent b_turb (km/s) <span data-val="v_turb_kms">45</span></label>
              <input id="rascas-vturb" type="number" step="5" min="5" max="250" data-field="v_turb_kms" value="45" />
            </div>
            <div class="rascas-tk-field">
              <label for="rascas-tdust">Dust Optical Depth τ_dust <span data-val="tau_dust">0.35</span></label>
              <input id="rascas-tdust" type="number" step="0.05" min="0" max="5" data-field="tau_dust" value="0.35" />
            </div>
            <div class="rascas-tk-field">
              <label for="rascas-scale">Halo Scale Radius (kpc) <span data-val="halo_scale_kpc">18</span></label>
              <input id="rascas-scale" type="number" step="1" min="2" max="80" data-field="halo_scale_kpc" value="18" />
            </div>
            <div class="rascas-tk-field">
              <label for="rascas-vrot">CGM Rotation v_rot (km/s) <span data-val="v_rot_kms">95</span></label>
              <input id="rascas-vrot" type="number" step="10" min="0" max="350" data-field="v_rot_kms" value="95" />
            </div>
            <button type="button" class="rascas-tk-btn rascas-tk-btn-primary" data-action="run" data-tooltip="Synthesize 3D mock IFU cube and resonant-line MCRT diagnostics">Run MCRT Synthesis</button>
          </aside>
          <section class="rascas-tk-main">
            <div class="rascas-tk-error" data-role="error" role="alert" hidden></div>
            <div class="rascas-tk-kpis" data-role="kpis"></div>
            <div class="rascas-tk-tabs" role="tablist" aria-label="RASCAS/COLT views">
              <button type="button" class="rascas-tk-tab" role="tab" tabindex="0" aria-selected="true" data-tab="maps">2D IFU Maps</button>
              <button type="button" class="rascas-tk-tab" role="tab" tabindex="-1" aria-selected="false" data-tab="spectrum">Integrated Spectrum</button>
              <button type="button" class="rascas-tk-tab" role="tab" tabindex="-1" aria-selected="false" data-tab="radial">Radial SB Profile</button>
              <button type="button" class="rascas-tk-tab" role="tab" tabindex="-1" aria-selected="false" data-tab="export">Export &amp; Code</button>
            </div>
            <div data-tabpanel="maps">
              <div class="rascas-tk-canvas-grid">
                <div class="rascas-tk-panel">
                  <div class="rascas-tk-panel-title">Narrowband Surface Brightness</div>
                  <canvas role="img" class="rascas-tk-canvas" data-canvas="sb" aria-label="Narrowband Surface Brightness plot"></canvas>
                </div>
                <div class="rascas-tk-panel">
                  <div class="rascas-tk-panel-title">Moment-1 Velocity (km/s)</div>
                  <canvas role="img" class="rascas-tk-canvas" data-canvas="m1" aria-label="Rascas m1 plot"></canvas>
                </div>
                <div class="rascas-tk-panel">
                  <div class="rascas-tk-panel-title">Moment-2 Dispersion (km/s)</div>
                  <canvas role="img" class="rascas-tk-canvas" data-canvas="m2" aria-label="Rascas m2 plot"></canvas>
                </div>
              </div>
            </div>
            <div data-tabpanel="spectrum" hidden>
              <div class="rascas-tk-panel">
                <div class="rascas-tk-panel-title">Spatially Integrated Resonant-Line Profile (Observed LSF vs Intrinsic MCRT)</div>
                <canvas role="img" class="rascas-tk-canvas-wide" data-canvas="spectrum" aria-label="Rascas spectrum plot"></canvas>
              </div>
            </div>
            <div data-tabpanel="radial" hidden>
              <div class="rascas-tk-panel">
                <div class="rascas-tk-panel-title">Azimuthally Averaged Radial Surface Brightness Profile</div>
                <canvas role="img" class="rascas-tk-canvas-wide" data-canvas="radial" aria-label="Azimuthally Averaged Radial Surface Brightness Profile plot"></canvas>
              </div>
            </div>
            <div data-tabpanel="export" hidden>
              <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:10px;">
                <button type="button" class="rascas-tk-btn" data-export="csv" data-tooltip="Download integrated spectrum and radial profile as CSV">Download CSV</button>
                <button type="button" class="rascas-tk-btn" data-export="json" data-tooltip="Download full 2D maps, spectrum, and diagnostics JSON">Download JSON</button>
                <button type="button" class="rascas-tk-btn" data-export="python" data-tooltip="Download reproducible Python RASCAS/COLT script">Download Python</button>
                <button type="button" class="rascas-tk-btn" data-export="cfg" data-tooltip="Download RASCAS params_RASCAS.cfg namelist">Download RASCAS .cfg</button>
              </div>
              <div class="rascas-tk-panel" style="margin-bottom:10px;">
                <div class="rascas-tk-panel-title">Reproducible Python Script (run_rascas_colt.py)</div>
                <pre class="rascas-tk-code" data-code="python"></pre>
              </div>
              <div class="rascas-tk-panel">
                <div class="rascas-tk-panel-title">Canonical RASCAS Namelist (params_RASCAS.cfg)</div>
                <pre class="rascas-tk-code" data-code="cfg"></pre>
              </div>
            </div>
          </section>
        </div>
      </div>
    `;

    backdrop.querySelector('[data-action="close"]')?.addEventListener('click', () => this.close());
    backdrop.querySelector('[data-action="popout"]')?.addEventListener('click', () => {
      this.options.onPopOut?.();
    });
    backdrop.querySelector('[data-action="run"]')?.addEventListener('click', () => {
      void this.runSimulation();
    });

    backdrop.querySelector<HTMLSelectElement>('[data-field="preset_id"]')?.addEventListener('change', (ev) => {
      const id = (ev.target as HTMLSelectElement).value;
      const found = PRESETS.find((p) => p.id === id);
      if (found) {
        this.req = { ...found.request };
        this.syncControlsFromRequest();
        void this.runSimulation();
      }
    });

    const bindField = (field: keyof RascasToolkitRequest, isNumeric: boolean) => {
      const el = backdrop.querySelector<HTMLInputElement | HTMLSelectElement>(`[data-field="${field}"]`);
      el?.addEventListener('change', () => {
        if (isNumeric) {
          const val = Number(el.value);
          if (Number.isFinite(val)) {
            (this.req as unknown as Record<string, unknown>)[field] = val;
          }
        } else {
          (this.req as unknown as Record<string, unknown>)[field] = el.value;
        }
        this.syncControlsFromRequest();
        void this.runSimulation();
      });
    };

    bindField('line', false);
    bindField('instrument', false);
    bindField('redshift', true);
    bindField('log_nhi_cm2', true);
    bindField('v_exp_kms', true);
    bindField('v_turb_kms', true);
    bindField('tau_dust', true);
    bindField('halo_scale_kpc', true);
    bindField('v_rot_kms', true);

    backdrop.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tab = btn.dataset.tab as ActiveTab;
        if (tab) this.setTab(tab);
      });
    });

    backdrop.querySelectorAll<HTMLButtonElement>('[data-export]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const kind = btn.dataset.export;
        if (kind) this.handleExport(kind);
      });
    });

    document.body.appendChild(backdrop);
    this.backdrop = backdrop;
    const dialogEl = backdrop.querySelector<HTMLElement>('.rascas-tk-dialog');
    const bodyEl = backdrop.querySelector<HTMLElement>('.rascas-tk-body');
    if (dialogEl && bodyEl) {
      this.realBridge?.destroy();
      this.realBridge = createRealDataBridgeBar({
        toolkit: 'rascas',
        toolkitName: 'RASCAS / COLT Resonant-Line MCRT & Mock IFU Studio',
        upstreamLabel: 'RASCAS / COLT',
        envGroup: 'cgm',
        onUploadInspected: (res: ToolkitUploadInspectResult) => {
          const dp = res.detected_params;
          let changed = false;
          if (typeof dp.redshift === 'number' && Number.isFinite(dp.redshift)) {
            this.req.redshift = Math.max(0.05, Math.min(10, dp.redshift));
            changed = true;
          }
          if (typeof dp.tau_dust === 'number' && Number.isFinite(dp.tau_dust)) {
            this.req.tau_dust = Math.max(0, Math.min(5, dp.tau_dust));
            changed = true;
          }
          if (typeof dp.v_exp_kms === 'number' && Number.isFinite(dp.v_exp_kms)) {
            this.req.v_exp_kms = Math.max(-500, Math.min(500, dp.v_exp_kms));
            changed = true;
          }
          if (changed) {
            this.syncControlsFromRequest();
            void this.runSimulation();
          }
        },
        onEnvReady: () => {
          void this.fetchStatus();
        },
        onExportHandoff: () => {
          if (!this.result) return null;
          return {
            toolkit: 'rascas',
            toolkitName: 'RASCAS / COLT Resonant-Line MCRT & Mock IFU Studio',
            provenance: this.realBridge!.getProvenance(),
            envGroup: 'cgm',
            params: { ...this.req },
            upload: this.realBridge!.getUpload(),
            scriptFilename: 'run_rascas_colt.py',
            scriptContent: augmentScriptWithUpload(
              this.result.run_rascas_colt_py,
              this.realBridge!.getUpload(),
              'python',
            ),
            bibtex: this.result.bibtex,
          };
        },
        onNotify: (title, subtitle) => this.options.onNotify?.(title, subtitle),
      });
      dialogEl.insertBefore(this.realBridge.element, bodyEl);
    }
    this.syncControlsFromRequest();
  }

  private syncControlsFromRequest(): void {
    if (!this.backdrop) return;
    const setVal = (field: string, value: string | number) => {
      const el = this.backdrop?.querySelector<HTMLInputElement | HTMLSelectElement>(`[data-field="${field}"]`);
      if (el) el.value = String(value);
      const lbl = this.backdrop?.querySelector<HTMLElement>(`[data-val="${field}"]`);
      if (lbl) lbl.textContent = typeof value === 'number' ? fmtFinite(value, field === 'redshift' || field === 'tau_dust' || field === 'log_nhi_cm2' ? 2 : 0) : String(value);
    };
    setVal('preset_id', this.req.preset_id);
    setVal('line', this.req.line);
    setVal('instrument', this.req.instrument);
    setVal('redshift', this.req.redshift);
    setVal('log_nhi_cm2', this.req.log_nhi_cm2);
    setVal('v_exp_kms', this.req.v_exp_kms);
    setVal('v_turb_kms', this.req.v_turb_kms);
    setVal('tau_dust', this.req.tau_dust);
    setVal('halo_scale_kpc', this.req.halo_scale_kpc);
    setVal('v_rot_kms', this.req.v_rot_kms);
  }

  private setTab(tab: ActiveTab): void {
    this.activeTab = tab;
    if (!this.backdrop) return;
    syncRovingTablistState(Array.from(this.backdrop.querySelectorAll<HTMLButtonElement>('[data-tab]')), (btn) => btn.dataset.tab === tab);
    this.backdrop.querySelectorAll<HTMLElement>('[data-tabpanel]').forEach((panel) => {
      panel.hidden = panel.dataset.tabpanel !== tab;
    });
    this.renderVisuals();
  }

  private async fetchStatus(): Promise<void> {
    const gen = ++this.statusRequestGen;
    if (this.statusController) this.statusController.abort();
    const ctrl = new AbortController();
    this.statusController = ctrl;
    try {
      const resp = await fetch(`${API_BASE}/api/toolkits/rascas/status`, { signal: ctrl.signal });
      if (!resp.ok || gen !== this.statusRequestGen) return;
      this.bridgeStatus = (await resp.json()) as RascasBridgeStatus;
      const badge = this.backdrop?.querySelector<HTMLElement>('[data-role="bridge-badge"]');
      if (badge && this.bridgeStatus) {
        const anyUpstream =
          this.bridgeStatus.rascas_binary_available ||
          this.bridgeStatus.colt_binary_available ||
          this.bridgeStatus.python_bridge_available;
        const prov = resolveHonestEngineProvenance({
          upstreamLabel: 'RASCAS / COLT',
          upstreamExecuted: false,
          upstreamDetected: anyUpstream,
          envGroup: 'cgm',
        });
        if (this.bridgeStatus.rascas_binary_available) {
          setDetectedOnlyBadge(badge, 'RASCAS');
          badge.textContent = prov.badgeText;
        } else if (this.bridgeStatus.python_bridge_available) {
          setDetectedOnlyBadge(badge, 'RASCAS Python tools');
          badge.textContent = prov.badgeText;
        } else {
          badge.textContent = prov.badgeText;
          badge.dataset.tooltip = prov.tooltip;
        }
        this.realBridge?.setProvenance({
          upstreamExecuted: false,
          upstreamDetected: anyUpstream,
        });
      }
      void this.realBridge?.refreshEnvStatus();
    } catch {
      // Ignore abort / network errors on passive status probe
    }
  }

  private async runSimulation(): Promise<void> {
    const gen = ++this.runRequestGen;
    if (this.runController) this.runController.abort();
    const ctrl = new AbortController();
    this.runController = ctrl;
    this.setError(null);
    try {
      const resp = await fetch(`${API_BASE}/api/toolkits/rascas/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(this.req),
        signal: ctrl.signal,
      });
      if (gen !== this.runRequestGen) return;
      if (!resp.ok) {
        const errPayload = (await resp.json().catch(() => ({}))) as { error?: string };
        this.setError(errPayload.error ?? `Request failed with HTTP ${resp.status}`);
        return;
      }
      this.result = (await resp.json()) as RascasToolkitResult;
      this.renderKpis();
      this.renderCodeExports();
      this.renderVisuals();
    } catch (err) {
      if ((err as Error)?.name === 'AbortError' || gen !== this.runRequestGen) return;
      this.setError(err instanceof Error ? err.message : 'Failed to run RASCAS/COLT synthesis');
    }
  }

  private setError(msg: string | null): void {
    const el = this.backdrop?.querySelector<HTMLElement>('[data-role="error"]');
    if (!el) return;
    if (msg) {
      el.textContent = msg;
      el.hidden = false;
    } else {
      el.textContent = '';
      el.hidden = true;
    }
  }

  private renderKpis(): void {
    const container = this.backdrop?.querySelector<HTMLElement>('[data-role="kpis"]');
    if (!container || !this.result) return;
    const d = this.result.diagnostics;
    const c = this.result.cube_summary;
    const items = [
      { label: 'Escape Fraction f_esc', val: `${fmtFinite(d.f_esc * 100, 1)}%` },
      { label: 'Blue / Red Ratio', val: fmtFinite(d.blue_red_flux_ratio, 2) },
      { label: 'Asymmetry A_f', val: fmtFinite(d.red_asymmetry_af, 2) },
      { label: 'Peak Sep (km/s)', val: fmtFinite(d.peak_separation_kms, 0) },
      { label: 'Peak SB (10⁻¹⁸)', val: fmtFinite(d.peak_sb_1e18, 2) },
      { label: 'Half-Light R₅₀', val: `${fmtFinite(d.half_light_radius_kpc, 1)} kpc` },
      { label: 'Obs λ (Å)', val: `${fmtFinite(c.lambda_obs_a, 1)}` },
    ];
    container.innerHTML = items
      .map(
        (it) => `<div class="rascas-tk-kpi">
          <div class="rascas-tk-kpi-label">${it.label}</div>
          <div class="rascas-tk-kpi-val">${it.val}</div>
        </div>`,
      )
      .join('');
  }

  private renderCodeExports(): void {
    if (!this.backdrop || !this.result) return;
    const pyEl = this.backdrop.querySelector<HTMLElement>('[data-code="python"]');
    if (pyEl) pyEl.textContent = this.result.run_rascas_colt_py;
    const cfgEl = this.backdrop.querySelector<HTMLElement>('[data-code="cfg"]');
    if (cfgEl) cfgEl.textContent = this.result.rascas_params_cfg;
  }

  private renderVisuals(): void {
    if (!this.result || !this.backdrop) return;
    if (this.activeTab === 'maps') {
      this.drawMapCanvas('sb', this.result.narrowband_sb_map, 'magma', 'SB');
      this.drawMapCanvas('m1', this.result.moment1_vel_map, 'diverging', 'km/s');
      this.drawMapCanvas('m2', this.result.moment2_disp_map, 'viridis', 'km/s');
    } else if (this.activeTab === 'spectrum') {
      this.drawSpectrumCanvas();
    } else if (this.activeTab === 'radial') {
      this.drawRadialCanvas();
    }
  }

  private drawMapCanvas(
    key: string,
    grid: number[][],
    cmap: 'magma' | 'diverging' | 'viridis',
    unitLabel: string,
  ): void {
    const canvas = this.backdrop?.querySelector<HTMLCanvasElement>(`[data-canvas="${key}"]`);
    if (!canvas || !grid.length || !grid[0].length) return;
    const setup = prepareHiDpiCanvas(canvas, { minW: 200, minH: 180, fallbackW: 240, fallbackH: 230 });
    if (!setup) return;
    const { ctx, w, h } = setup;

    const light = isLightTheme();
    ctx.fillStyle = light ? '#f8fafc' : '#090e1a';
    ctx.fillRect(0, 0, w, h);

    const ny = grid.length;
    const nx = grid[0].length;
    let vmin = Infinity;
    let vmax = -Infinity;
    for (let y = 0; y < ny; y++) {
      for (let x = 0; x < nx; x++) {
        const val = grid[y][x];
        if (Number.isFinite(val)) {
          if (val < vmin) vmin = val;
          if (val > vmax) vmax = val;
        }
      }
    }
    const vAbs = Math.max(Math.abs(vmin), Math.abs(vmax), 1e-6);

    const padL = 12;
    const padT = 10;
    const padB = 26;
    const size = Math.min(w - padL * 2, h - padT - padB);
    const ox = Math.round((w - size) / 2);
    const oy = padT;
    const cellW = size / nx;
    const cellH = size / ny;

    for (let y = 0; y < ny; y++) {
      for (let x = 0; x < nx; x++) {
        const val = grid[ny - 1 - y][x];
        let rgb: [number, number, number];
        if (cmap === 'diverging') {
          rgb = sampleDivergingBlueRed(val / vAbs);
        } else if (cmap === 'magma') {
          const norm = vmax > 0 ? Math.sqrt(Math.max(0, val) / vmax) : 0;
          rgb = sampleMagma(norm);
        } else {
          const norm = vmax > 0 ? Math.max(0, val) / vmax : 0;
          rgb = sampleViridis(norm);
        }
        ctx.fillStyle = `rgb(${rgb[0]},${rgb[1]},${rgb[2]})`;
        ctx.fillRect(ox + x * cellW, oy + y * cellH, Math.ceil(cellW), Math.ceil(cellH));
      }
    }

    ctx.strokeStyle = light ? 'rgba(15,23,42,0.28)' : 'rgba(148,163,184,0.32)';
    ctx.strokeRect(ox, oy, size, size);

    ctx.fillStyle = light ? '#1e293b' : '#cbd5e1';
    ctx.font = `11px ${UI_SANS}`;
    const rangeTxt =
      cmap === 'diverging'
        ? `Range: \u2212${fmtFinite(vAbs, 0)} to +${fmtFinite(vAbs, 0)} ${unitLabel}`
        : `Peak: ${fmtFinite(vmax, 2)} ${unitLabel}`;
    ctx.fillText(rangeTxt, ox, oy + size + 16);
  }

  private drawSpectrumCanvas(): void {
    const canvas = this.backdrop?.querySelector<HTMLCanvasElement>('[data-canvas="spectrum"]');
    if (!canvas || !this.result) return;
    const spec = this.result.integrated_spectrum;
    if (!spec.length) return;

    const setup = prepareHiDpiCanvas(canvas, { minW: 320, minH: 220, fallbackW: 680, fallbackH: 300 });
    if (!setup) return;
    const { ctx, w, h } = setup;

    const light = isLightTheme();
    ctx.fillStyle = light ? '#ffffff' : '#090e1a';
    ctx.fillRect(0, 0, w, h);

    const pad = { l: 54, r: 20, t: 22, b: 38 };
    const pw = w - pad.l - pad.r;
    const ph = h - pad.t - pad.b;

    const vMin = spec[0].velocity_kms;
    const vMax = spec[spec.length - 1].velocity_kms;
    let fMax = 1e-6;
    for (const p of spec) {
      fMax = Math.max(fMax, p.flux_1e18, p.intrinsic_flux_1e18);
    }
    fMax *= 1.12;

    const toX = (v: number) => pad.l + ((v - vMin) / Math.max(1, vMax - vMin)) * pw;
    const toY = (f: number) => pad.t + ph - (Math.max(0, f) / fMax) * ph;

    // Grid & zero velocity reference
    ctx.strokeStyle = light ? 'rgba(15,23,42,0.12)' : 'rgba(148,163,184,0.16)';
    ctx.lineWidth = 1;
    ctx.strokeRect(pad.l, pad.t, pw, ph);

    ctx.setLineDash([4, 4]);
    ctx.strokeStyle = light ? 'rgba(15,23,42,0.35)' : 'rgba(148,163,184,0.45)';
    ctx.beginPath();
    ctx.moveTo(toX(0), pad.t);
    ctx.lineTo(toX(0), pad.t + ph);
    ctx.stroke();
    ctx.setLineDash([]);

    // Intrinsic MCRT profile (dashed amber)
    ctx.strokeStyle = light ? '#d97706' : '#fbbf24';
    ctx.lineWidth = 1.6;
    ctx.setLineDash([5, 3]);
    ctx.beginPath();
    spec.forEach((p, idx) => {
      const x = toX(p.velocity_kms);
      const y = toY(p.intrinsic_flux_1e18);
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();
    ctx.setLineDash([]);

    // Observed PSF+LSF profile (solid cyan)
    ctx.strokeStyle = light ? '#0369a1' : '#38bdf8';
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    spec.forEach((p, idx) => {
      const x = toX(p.velocity_kms);
      const y = toY(p.flux_1e18);
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    // Axis labels
    ctx.fillStyle = light ? '#1e293b' : '#cbd5e1';
    ctx.font = `11px ${UI_SANS}`;
    ctx.fillText('Rest-Frame Velocity (km/s)', pad.l + pw / 2 - 70, h - 10);
    ctx.fillText('Flux (10⁻¹⁸)', 6, pad.t + 12);
    ctx.fillText(`${fmtFinite(vMin, 0)}`, pad.l, pad.t + ph + 14);
    ctx.fillText('0', toX(0) - 3, pad.t + ph + 14);
    ctx.fillText(`${fmtFinite(vMax, 0)}`, pad.l + pw - 26, pad.t + ph + 14);
  }

  private drawRadialCanvas(): void {
    const canvas = this.backdrop?.querySelector<HTMLCanvasElement>('[data-canvas="radial"]');
    if (!canvas || !this.result) return;
    const bins = this.result.radial_sb_profile;
    if (!bins.length) return;

    const setup = prepareHiDpiCanvas(canvas, { minW: 320, minH: 220, fallbackW: 680, fallbackH: 300 });
    if (!setup) return;
    const { ctx, w, h } = setup;

    const light = isLightTheme();
    ctx.fillStyle = light ? '#ffffff' : '#090e1a';
    ctx.fillRect(0, 0, w, h);

    const pad = { l: 56, r: 20, t: 22, b: 38 };
    const pw = w - pad.l - pad.r;
    const ph = h - pad.t - pad.b;

    const rMax = Math.max(...bins.map((b) => b.r_kpc), 1);
    const sbMax = Math.max(...bins.map((b) => b.sb_1e18), 1e-4) * 1.15;

    const toX = (r: number) => pad.l + (r / rMax) * pw;
    const toY = (sb: number) => pad.t + ph - (Math.max(0, sb) / sbMax) * ph;

    ctx.strokeStyle = light ? 'rgba(15,23,42,0.12)' : 'rgba(148,163,184,0.16)';
    ctx.strokeRect(pad.l, pad.t, pw, ph);

    ctx.strokeStyle = light ? '#0f766e' : '#2dd4bf';
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    bins.forEach((b, i) => {
      const x = toX(b.r_kpc);
      const y = toY(b.sb_1e18);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    ctx.fillStyle = light ? '#0f766e' : '#5eead4';
    for (const b of bins) {
      const x = toX(b.r_kpc);
      const y = toY(b.sb_1e18);
      ctx.beginPath();
      ctx.arc(x, y, 3.5, 0, Math.PI * 2);
      ctx.fill();
    }

    // Half-light radius marker
    const r50 = this.result.diagnostics.half_light_radius_kpc;
    if (r50 > 0 && r50 <= rMax) {
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = light ? '#be123c' : '#fb7185';
      ctx.beginPath();
      ctx.moveTo(toX(r50), pad.t);
      ctx.lineTo(toX(r50), pad.t + ph);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    ctx.fillStyle = light ? '#1e293b' : '#cbd5e1';
    ctx.font = `11px ${UI_SANS}`;
    ctx.fillText('Projected Radius (kpc)', pad.l + pw / 2 - 55, h - 10);
    ctx.fillText('SB (10⁻¹⁸)', 6, pad.t + 12);
    ctx.fillText(`R₅₀ = ${fmtFinite(r50, 1)} kpc`, pad.l + 8, pad.t + 14);
  }

  private handleExport(kind: string): void {
    if (!this.result) return;
    let content = '';
    let filename = 'rascas_export.txt';
    let mime = 'text/plain;charset=utf-8';

    if (kind === 'json') {
      content = JSON.stringify(this.result, null, 2);
      filename = `rascas_${this.result.preset_id}.json`;
      mime = 'application/json;charset=utf-8';
    } else if (kind === 'python') {
      content = augmentScriptWithUpload(
        this.result.run_rascas_colt_py,
        this.realBridge?.getUpload() ?? null,
        'python',
      );
      filename = 'run_rascas_colt.py';
    } else if (kind === 'cfg') {
      content = this.result.rascas_params_cfg;
      filename = 'params_RASCAS.cfg';
    } else if (kind === 'csv') {
      const rows = [
        '# Integrated Resonant-Line Spectrum',
        'velocity_kms,wavelength_obs_a,flux_1e18,intrinsic_flux_1e18,flux_err_1e18',
      ];
      for (const p of this.result.integrated_spectrum) {
        rows.push(
          `${p.velocity_kms.toFixed(3)},${p.wavelength_obs_a.toFixed(4)},${p.flux_1e18.toFixed(6)},${p.intrinsic_flux_1e18.toFixed(6)},${p.flux_err_1e18.toFixed(6)}`,
        );
      }
      rows.push('');
      rows.push('# Radial Surface-Brightness & Kinematics Profile');
      rows.push('r_arcsec,r_kpc,sb_1e18,sb_err_1e18,moment1_kms,moment2_kms');
      for (const bin of this.result.radial_sb_profile) {
        rows.push(
          `${bin.r_arcsec.toFixed(4)},${bin.r_kpc.toFixed(4)},${bin.sb_1e18.toFixed(6)},${bin.sb_err_1e18.toFixed(6)},${bin.moment1_kms.toFixed(3)},${bin.moment2_kms.toFixed(3)}`,
        );
      }
      content = rows.join('\n') + '\n';
      filename = `rascas_${this.result.preset_id}_spectrum_and_radial.csv`;
      mime = 'text/csv;charset=utf-8';
    }

    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    this.options.onNotify?.('Exported RASCAS/COLT artifact', filename);
  }
}
