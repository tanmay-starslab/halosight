import { API_BASE } from '../api/client';
import { triggerBlobDownload } from '../lib/exportUtils';
import { consumeEscapeEvent } from '../lib/modalOverlayGuard';
import { observeElementResize, prepareHiDpiCanvas } from '../utils/canvasHiDpi';
import { escapeHtml } from '../utils/mathFormat';
import { uisfx } from '../utils/uisfx';
import { UI_SANS, UI_MONO } from '../utils/typography';
import { getToolkitGlassIcon } from '../icons/toolkitGlassIcons';

import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { bindRovingTablist, syncRovingTablistState } from '../lib/rovingTablist';
import { LabView } from './LabView';
import { renderSkeletonCardStack, renderSkeletonLines } from '../lib/skeletonMarkup';
import {
  TOOLKIT_UPLOAD_WITH_HDF5_ACCEPT,
  exportToolkitCsv,
  exportToolkitJson,
  formatEngineProvenance,
  parseUploadedToolkitFile,
  triggerToolkitEnvInstall,
  type EngineProvenanceMode,
  type UploadedToolkitDataset,
} from '../lib/toolkitRealTools';
import {
  extractPhotometryPointsFromDataset,
  probeUpstreamSedPackage,
  runUpstreamSedEngine,
  type SedPhotometryInputPoint,
  type UpstreamSedExecutionResult,
} from '../lib/sedSpectraRealTools';
export type GalapySfhKind = 'in_situ' | 'delayed_exponential' | 'log_normal';

export interface GalapyToolkitRequest {
  preset_id: string;
  sfh_kind: GalapySfhKind;
  age_gyr: number;
  tau_star_gyr: number;
  psi_max_msun_yr: number;
  sigma_lognormal: number;
  metallicity_z: number;
  redshift: number;
  t_esc_myr: number;
  tau_v_bc: number;
  tau_v_ism: number;
  slope_bc: number;
  slope_ism: number;
  uv_bump_amp: number;
  t_dust_bc_k: number;
  t_dust_ism_k: number;
  beta_bc: number;
  beta_ism: number;
  f_pah: number;
  include_radio: boolean;
  alpha_sync: number;
  q_ir_offset: number;
  include_igm: boolean;
}

export interface GalapyBridgeStatus {
  toolkit: string;
  native_available: boolean;
  native_engine: string;
  python_galapy_available: boolean;
  python_galapy_version: string | null;
  python_astropy_available: boolean;
  active_engine: string;
  install_command: string;
  probe_notes: string;
}

export interface GalapySfhPoint {
  age_gyr: number;
  sfr_msun_yr: number;
  cumulative_mass_msun: number;
}

export interface GalapySedPoint {
  lambda_rest_um: number;
  lambda_obs_um: number;
  nu_rest_hz: number;
  fnu_total_mjy: number;
  fnu_stellar_unatt_mjy: number;
  fnu_stellar_att_mjy: number;
  fnu_dust_bc_mjy: number;
  fnu_dust_ism_mjy: number;
  fnu_pah_mjy: number;
  fnu_radio_ff_mjy: number;
  fnu_radio_sync_mjy: number;
  nu_lnu_total_lsun: number;
  nu_lnu_stellar_unatt_lsun: number;
  nu_lnu_stellar_att_lsun: number;
  nu_lnu_dust_total_lsun: number;
  nu_lnu_radio_total_lsun: number;
}

export interface GalapyPhotometryBand {
  band: string;
  facility: string;
  regime: string;
  lambda_eff_um: number;
  fnu_mjy: number;
  ab_mag: number;
  dominant_component: string;
}

export interface GalapySummary {
  redshift: number;
  luminosity_distance_mpc: number;
  sfh_label: string;
  stellar_mass_msun: number;
  log10_stellar_mass: number;
  formed_mass_msun: number;
  sfr_inst_msun_yr: number;
  sfr_100myr_msun_yr: number;
  ssfr_gyr_inv: number;
  mass_weighted_age_gyr: number;
  l_bol_unatt_lsun: number;
  l_bol_att_lsun: number;
  l_abs_bc_lsun: number;
  l_abs_ism_lsun: number;
  l_abs_total_lsun: number;
  l_ir_total_lsun: number;
  l_dust_bc_lsun: number;
  l_dust_ism_lsun: number;
  l_pah_lsun: number;
  energy_balance_ratio: number;
  energy_balance_rel_err: number;
  absorbed_fraction: number;
  a_v_eff_mag: number;
  a_fuv_eff_mag: number;
  dust_mass_msun: number;
  log10_dust_mass: number;
  t_dust_bc_eff_k: number;
  t_dust_ism_eff_k: number;
  l_radio_1p4ghz_w_hz: number;
  radio_ff_fraction_1p4ghz: number;
  q_ir: number;
}

export interface GalapyPreset {
  id: string;
  name: string;
  summary: string;
  request: GalapyToolkitRequest;
}

export interface GalapyToolkitResult {
  preset_id: string;
  engine_used: string;
  engine_mode?: string;
  upstream_version?: string;
  provenance_note?: string;
  env_group?: string | null;
  request: GalapyToolkitRequest;
  summary: GalapySummary;
  sfh_curve: GalapySfhPoint[];
  sed: GalapySedPoint[];
  photometry: GalapyPhotometryBand[];
  presets: GalapyPreset[];
  run_galapy_py: string;
  bibtex: string;
}

export interface GalapyToolkitModalOptions {
  onPopOut?: () => void;
  onNotify?: (msg: string, sub?: string) => void;
  onRunUpstream?: (handoff: {
    redshift: number;
    points: Array<{ label: string; wave_um: number; flux_ujy: number; err_ujy: number }>;
  }) => void;
}

export const GALAPY_PRESET_IDS = [
  'highz_dsfg',
  'local_starburst',
  'mw_spiral',
  'quiescent_etg',
  'ulirg_merger',
] as const;

export function defaultGalapyRequest(): GalapyToolkitRequest {
  return {
    preset_id: 'highz_dsfg',
    sfh_kind: 'in_situ',
    age_gyr: 0.45,
    tau_star_gyr: 0.3,
    psi_max_msun_yr: 450.0,
    sigma_lognormal: 0.55,
    metallicity_z: 0.02,
    redshift: 2.5,
    t_esc_myr: 12.0,
    tau_v_bc: 2.4,
    tau_v_ism: 0.75,
    slope_bc: 1.3,
    slope_ism: 0.7,
    uv_bump_amp: 0.4,
    t_dust_bc_k: 56.0,
    t_dust_ism_k: 28.0,
    beta_bc: 1.6,
    beta_ism: 1.8,
    f_pah: 0.07,
    include_radio: true,
    alpha_sync: 0.75,
    q_ir_offset: 0.0,
    include_igm: true,
  };
}

const GALAPY_BUILTIN_PRESET_REQUESTS: Record<string, GalapyToolkitRequest> = {
  highz_dsfg: defaultGalapyRequest(),
  local_starburst: {
    preset_id: 'local_starburst',
    sfh_kind: 'in_situ',
    age_gyr: 0.35,
    tau_star_gyr: 0.25,
    psi_max_msun_yr: 18.0,
    sigma_lognormal: 0.5,
    metallicity_z: 0.025,
    redshift: 0.01,
    t_esc_myr: 15.0,
    tau_v_bc: 2.0,
    tau_v_ism: 0.65,
    slope_bc: 1.3,
    slope_ism: 0.7,
    uv_bump_amp: 0.6,
    t_dust_bc_k: 52.0,
    t_dust_ism_k: 26.0,
    beta_bc: 1.6,
    beta_ism: 1.8,
    f_pah: 0.11,
    include_radio: true,
    alpha_sync: 0.72,
    q_ir_offset: 0.0,
    include_igm: true,
  },
  mw_spiral: {
    preset_id: 'mw_spiral',
    sfh_kind: 'delayed_exponential',
    age_gyr: 9.0,
    tau_star_gyr: 3.5,
    psi_max_msun_yr: 6.5,
    sigma_lognormal: 0.6,
    metallicity_z: 0.02,
    redshift: 0.05,
    t_esc_myr: 10.0,
    tau_v_bc: 0.9,
    tau_v_ism: 0.35,
    slope_bc: 1.3,
    slope_ism: 0.7,
    uv_bump_amp: 1.2,
    t_dust_bc_k: 42.0,
    t_dust_ism_k: 21.0,
    beta_bc: 1.6,
    beta_ism: 1.9,
    f_pah: 0.14,
    include_radio: true,
    alpha_sync: 0.78,
    q_ir_offset: 0.05,
    include_igm: true,
  },
  quiescent_etg: {
    preset_id: 'quiescent_etg',
    sfh_kind: 'log_normal',
    age_gyr: 6.5,
    tau_star_gyr: 1.1,
    psi_max_msun_yr: 95.0,
    sigma_lognormal: 0.42,
    metallicity_z: 0.03,
    redshift: 0.4,
    t_esc_myr: 6.0,
    tau_v_bc: 0.25,
    tau_v_ism: 0.08,
    slope_bc: 1.3,
    slope_ism: 0.7,
    uv_bump_amp: 0.2,
    t_dust_bc_k: 36.0,
    t_dust_ism_k: 18.0,
    beta_bc: 1.6,
    beta_ism: 2.0,
    f_pah: 0.05,
    include_radio: true,
    alpha_sync: 0.85,
    q_ir_offset: 0.0,
    include_igm: true,
  },
  ulirg_merger: {
    preset_id: 'ulirg_merger',
    sfh_kind: 'in_situ',
    age_gyr: 0.25,
    tau_star_gyr: 0.18,
    psi_max_msun_yr: 320.0,
    sigma_lognormal: 0.45,
    metallicity_z: 0.025,
    redshift: 0.15,
    t_esc_myr: 22.0,
    tau_v_bc: 4.2,
    tau_v_ism: 1.4,
    slope_bc: 1.3,
    slope_ism: 0.75,
    uv_bump_amp: 0.2,
    t_dust_bc_k: 64.0,
    t_dust_ism_k: 32.0,
    beta_bc: 1.5,
    beta_ism: 1.75,
    f_pah: 0.04,
    include_radio: true,
    alpha_sync: 0.74,
    q_ir_offset: -0.1,
    include_igm: true,
  },
};

export function resolveGalapyPresetRequest(
  presetId: string,
  serverPresets?: readonly GalapyPreset[],
): GalapyToolkitRequest | null {
  const fromServer = serverPresets?.find((p) => p.id === presetId);
  if (fromServer) {
    return { ...fromServer.request };
  }
  const builtin = GALAPY_BUILTIN_PRESET_REQUESTS[presetId];
  return builtin ? { ...builtin } : null;
}

export function fmtGalapyFinite(val: number, digits = 2): string {
  if (!Number.isFinite(val)) return '--';
  const s = Math.abs(val).toFixed(digits);
  return val < 0 ? `\u2212${s}` : s;
}

export function fmtGalapySci(val: number, digits = 2): string {
  if (!Number.isFinite(val)) return '--';
  if (val === 0) return '0';
  const s = Math.abs(val).toExponential(digits);
  return val < 0 ? `\u2212${s}` : s;
}

/**
 * Flat LCDM age of the Universe in Gyr at redshift z (Planck 2018: H0=67.4, Om=0.315, OL=0.685),
 * matching crates/cgs-core/src/galapy_toolkit.rs::cosmic_age_gyr.
 */
export function cosmicAgeGyr(z: number): number {
  const zPos = Number.isFinite(z) && z > 0 ? z : 0;
  const aMax = 1.0 / (1.0 + zPos);
  const tHGyr = 977.792 / 67.4;
  const n = 64;
  const da = aMax / n;
  let sum = 0;
  for (let i = 0; i <= n; i++) {
    const a = i * da;
    const integrand = Math.sqrt(a) / Math.sqrt(0.315 + 0.685 * a * a * a);
    const w = i === 0 || i === n ? 1 : i % 2 === 1 ? 4 : 2;
    sum += w * integrand;
  }
  return (tHGyr * sum * da) / 3.0;
}

const STYLE_ID = 'galapy-toolkit-modal-styles';

export function ensureGalapyToolkitStyles(): void {
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `
    .gp-tk-backdrop {
      position: fixed;
      inset: 0;
      z-index: var(--z-modal, 1200);
      background: rgba(3, 8, 18, 0.78);
      backdrop-filter: blur(8px);
      display: none;
      align-items: center;
      justify-content: center;
      padding: 18px;
    }
    .gp-tk-backdrop.open {
      display: flex;
    }
    .gp-tk-dialog {
      width: min(1320px, 96vw);
      height: min(860px, 92vh);
      background: #0b1322;
      color: #e6eef8;
      border: 1px solid rgba(125, 211, 252, 0.24);
      border-radius: 16px;
      box-shadow: 0 24px 64px rgba(0, 0, 0, 0.65);
      display: flex;
      flex-direction: column;
      overflow: hidden;
      font-family: var(--font-sans, system-ui, -apple-system, sans-serif);
    }
    .gp-tk-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 14px 18px;
      background: linear-gradient(135deg, rgba(16, 30, 54, 0.96), rgba(10, 19, 34, 0.96));
      border-bottom: 1px solid rgba(148, 163, 184, 0.18);
    }
    .gp-tk-title-wrap {
      display: flex;
      flex-direction: column;
      gap: 3px;
      min-width: 0;
    }
    .gp-tk-title-row {
      display: flex;
      align-items: center;
      gap: 10px;
      flex-wrap: wrap;
    }
    .gp-tk-title {
      margin: 0;
      font-size: 16px;
      font-weight: 700;
      letter-spacing: -0.01em;
      color: #f8fafc;
    }
    .gp-tk-subtitle {
      margin: 0;
      font-size: 12px;
      color: #94a3b8;
    }
    .gp-tk-badge {
      display: inline-flex;
      align-items: center;
      padding: 2px 8px;
      border-radius: 999px;
      font-size: 11px;
      font-weight: 600;
      background: rgba(56, 189, 248, 0.14);
      color: #7dd3fc;
      border: 1px solid rgba(56, 189, 248, 0.34);
    }
    .gp-tk-header-actions {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-shrink: 0;
    }
    .gp-tk-btn {
      appearance: none;
      border: 1px solid rgba(148, 163, 184, 0.28);
      background: rgba(30, 41, 59, 0.82);
      color: #e2e8f0;
      border-radius: 8px;
      padding: 6px 11px;
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
      transition: background 140ms ease, border-color 140ms ease;
    }
    .gp-tk-btn:hover {
      background: rgba(51, 65, 85, 0.92);
      border-color: rgba(125, 211, 252, 0.55);
    }
    .gp-tk-btn:focus-visible,
    .gp-tk-tab:focus-visible,
    .gp-tk-input:focus-visible,
    .gp-tk-select:focus-visible {
      outline: 2px solid #38bdf8;
      outline-offset: 2px;
    }
    .gp-tk-btn-primary {
      background: #0369a1;
      border-color: #38bdf8;
      color: #ffffff;
    }
    .gp-tk-btn-primary:hover {
      background: #075985;
    }
    .gp-tk-body {
      flex: 1;
      display: grid;
      grid-template-columns: 330px minmax(0, 1fr);
      min-height: 0;
      overflow: hidden;
    }
    .gp-tk-body.gp-tk-body-lab {
      grid-template-columns: 1fr;
    }
    .gp-tk-body.gp-tk-body-lab .gp-tk-sidebar,
    .gp-tk-body.gp-tk-body-lab .gp-tk-kpis,
    .gp-tk-body.gp-tk-body-lab .gp-tk-error-banner,
    .gp-tk-body.gp-tk-body-lab .gp-tk-status-bar {
      display: none;
    }
    .gp-tk-dialog.gp-tk-mode-lab .gp-tk-tabs .gp-tk-header-actions,
    .gp-tk-dialog.gp-tk-mode-lab [data-slot="engine-badge"],
    .gp-tk-dialog.gp-tk-mode-lab [data-action="install-env"],
    .gp-tk-dialog.gp-tk-mode-lab [data-action="run-upstream"],
    .gp-tk-dialog.gp-tk-mode-lab [data-action="run"] {
      display: none;
    }
    .gp-tk-sidebar {
      border-right: 1px solid rgba(148, 163, 184, 0.16);
      padding: 14px;
      overflow-y: auto;
      display: flex;
      flex-direction: column;
      gap: 12px;
      background: rgba(9, 16, 29, 0.85);
    }
    .gp-tk-section {
      border: 1px solid rgba(148, 163, 184, 0.16);
      border-radius: 10px;
      padding: 10px 11px;
      background: rgba(15, 23, 42, 0.72);
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .gp-tk-section-title {
      margin: 0;
      font-size: 11px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.06em;
      color: #7dd3fc;
    }
    .gp-tk-field {
      display: flex;
      flex-direction: column;
      gap: 4px;
    }
    .gp-tk-field-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      font-size: 12px;
      color: #cbd5e1;
    }
    .gp-tk-val {
      font-variant-numeric: tabular-nums;
      font-weight: 600;
      color: #f8fafc;
    }
    .gp-tk-select,
    .gp-tk-input {
      width: 100%;
      box-sizing: border-box;
      border-radius: 7px;
      border: 1px solid rgba(148, 163, 184, 0.28);
      background: #0f172a;
      color: #f1f5f9;
      padding: 6px 8px;
      font-size: 12px;
    }
    .gp-tk-range {
      width: 100%;
      accent-color: #38bdf8;
      cursor: pointer;
    }
    .gp-tk-check {
      display: flex;
      align-items: center;
      gap: 8px;
      font-size: 12px;
      color: #cbd5e1;
      cursor: pointer;
    }
    .gp-tk-main {
      display: flex;
      flex-direction: column;
      min-width: 0;
      min-height: 0;
      overflow: hidden;
    }
    .gp-tk-kpis {
      display: grid;
      grid-template-columns: repeat(6, minmax(0, 1fr));
      gap: 8px;
      padding: 12px 14px 8px;
      border-bottom: 1px solid rgba(148, 163, 184, 0.14);
    }
    .gp-tk-kpi {
      background: rgba(15, 23, 42, 0.82);
      border: 1px solid rgba(148, 163, 184, 0.16);
      border-radius: 10px;
      padding: 8px 10px;
      display: flex;
      flex-direction: column;
      gap: 2px;
    }
    .gp-tk-kpi-label {
      font-size: 10px;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      color: #94a3b8;
    }
    .gp-tk-kpi-value {
      font-size: 14px;
      font-weight: 700;
      font-variant-numeric: tabular-nums;
      color: #f8fafc;
    }
    .gp-tk-tabs {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 8px 14px;
      border-bottom: 1px solid rgba(148, 163, 184, 0.14);
      flex-wrap: wrap;
    }
    .gp-tk-tablist {
      display: flex;
      gap: 6px;
      flex-wrap: wrap;
    }
    .gp-tk-tab {
      appearance: none;
      min-width: 24px;
      min-height: 24px;
      border: 1px solid rgba(148, 163, 184, 0.24);
      background: transparent;
      color: #cbd5e1;
      border-radius: 8px;
      padding: 5px 11px;
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
    }
    .gp-tk-tab[aria-selected="true"] {
      background: rgba(14, 165, 233, 0.2);
      border-color: #38bdf8;
      color: #f8fafc;
    }
    .gp-tk-panel-wrap {
      flex: 1;
      min-height: 0;
      overflow: auto;
      padding: 12px 14px 14px;
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .gp-tk-panel-wrap[hidden] {
      display: none;
    }
    .gp-tk-canvas-box {
      position: relative;
      flex: 1;
      min-height: 360px;
      border-radius: 12px;
      border: 1px solid rgba(148, 163, 184, 0.18);
      background: #070d18;
      overflow: hidden;
    }
    .gp-tk-canvas {
      display: block;
      width: 100%;
      height: 100%;
    }
    .gp-tk-table-wrap {
      overflow: auto;
      border-radius: 10px;
      border: 1px solid rgba(148, 163, 184, 0.18);
    }
    .gp-tk-table {
      width: 100%;
      border-collapse: collapse;
      font-size: 12px;
      font-variant-numeric: tabular-nums;
    }
    .gp-tk-table th,
    .gp-tk-table td {
      padding: 7px 10px;
      text-align: left;
      border-bottom: 1px solid rgba(148, 163, 184, 0.14);
    }
    .gp-tk-table th {
      position: sticky;
      top: 0;
      background: #0f172a;
      color: #7dd3fc;
      font-weight: 700;
      font-size: 11px;
      text-transform: uppercase;
      letter-spacing: 0.04em;
    }
    .gp-tk-code {
      margin: 0;
      padding: 12px;
      border-radius: 10px;
      border: 1px solid rgba(148, 163, 184, 0.18);
      background: #070d18;
      color: #e2e8f0;
      font-family: var(--font-mono);
      font-size: 12px;
      line-height: 1.5;
      overflow: auto;
      white-space: pre;
    }
    .gp-tk-status-bar {
      padding: 8px 14px;
      border-top: 1px solid rgba(148, 163, 184, 0.16);
      font-size: 11px;
      color: #94a3b8;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      flex-wrap: wrap;
    }
    .gp-tk-error {
      padding: 10px 12px;
      border-radius: 8px;
      background: rgba(220, 38, 38, 0.16);
      border: 1px solid rgba(248, 113, 113, 0.45);
      color: #fecaca;
      font-size: 12px;
    }
    .gp-tk-error-banner {
      margin: 0 14px 8px;
      padding: 9px 12px;
      border-radius: 8px;
      background: rgba(220, 38, 38, 0.16);
      border: 1px solid rgba(248, 113, 113, 0.45);
      color: #fecaca;
      font-size: 12px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
    }
    .gp-tk-error-banner[hidden] {
      display: none;
    }
    .gp-tk-error-dismiss {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      min-width: 24px;
      min-height: 24px;
      background: transparent;
      border: 1px solid rgba(248, 113, 113, 0.45);
      border-radius: 6px;
      color: inherit;
      font-size: 11px;
      padding: 2px 8px;
      cursor: pointer;
      flex-shrink: 0;
    }
    .gp-tk-hint {
      font-size: 11px;
      color: #94a3b8;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
    }
    .gp-tk-hint-warn {
      color: #fca5a5;
      font-weight: 600;
    }
    .gp-tk-hint-btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      min-width: 24px;
      min-height: 24px;
      background: rgba(248, 113, 113, 0.18);
      border: 1px solid rgba(248, 113, 113, 0.45);
      border-radius: 5px;
      color: inherit;
      font-size: 10px;
      padding: 2px 8px;
      cursor: pointer;
    }
    .gp-tk-field-muted {
      opacity: 0.58;
    }
    .gp-tk-eb-grid {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 10px;
    }
    .gp-tk-eb-card {
      border-radius: 10px;
      border: 1px solid rgba(148, 163, 184, 0.18);
      background: rgba(15, 23, 42, 0.78);
      padding: 10px 12px;
      display: flex;
      flex-direction: column;
      gap: 4px;
    }

    /* Light Theme (WCAG 2.2 AA >= 4.5:1) */
    [data-theme="light"] .gp-tk-backdrop {
      background: rgba(15, 23, 42, 0.42);
    }
    [data-theme="light"] .gp-tk-dialog {
      background: #f8fafc;
      color: #0f172a;
      border-color: rgba(15, 23, 42, 0.16);
      box-shadow: 0 24px 64px rgba(15, 23, 42, 0.22);
    }
    [data-theme="light"] .gp-tk-header {
      background: linear-gradient(135deg, #ffffff, #f1f5f9);
      border-bottom-color: rgba(15, 23, 42, 0.12);
    }
    [data-theme="light"] .gp-tk-title {
      color: #0f172a;
    }
    [data-theme="light"] .gp-tk-subtitle,
    [data-theme="light"] .gp-tk-status-bar,
    [data-theme="light"] .gp-tk-kpi-label {
      color: #475569;
    }
    [data-theme="light"] .gp-tk-badge {
      background: #e0f2fe;
      color: #0369a1;
      border-color: #7dd3fc;
    }
    [data-theme="light"] .gp-tk-sidebar {
      background: #f1f5f9;
      border-right-color: rgba(15, 23, 42, 0.12);
    }
    [data-theme="light"] .gp-tk-section,
    [data-theme="light"] .gp-tk-kpi,
    [data-theme="light"] .gp-tk-eb-card {
      background: #ffffff;
      border-color: rgba(15, 23, 42, 0.14);
    }
    [data-theme="light"] .gp-tk-section-title,
    [data-theme="light"] .gp-tk-table th {
      color: #0369a1;
    }
    [data-theme="light"] .gp-tk-table th {
      background: #f1f5f9;
    }
    [data-theme="light"] .gp-tk-field-row,
    [data-theme="light"] .gp-tk-check {
      color: #334155;
    }
    [data-theme="light"] .gp-tk-val,
    [data-theme="light"] .gp-tk-kpi-value {
      color: #0f172a;
    }
    [data-theme="light"] .gp-tk-select,
    [data-theme="light"] .gp-tk-input {
      background: #ffffff;
      color: #0f172a;
      border-color: rgba(15, 23, 42, 0.24);
    }
    [data-theme="light"] .gp-tk-btn {
      background: #ffffff;
      color: #0f172a;
      border-color: rgba(15, 23, 42, 0.22);
    }
    [data-theme="light"] .gp-tk-btn:hover {
      background: #e2e8f0;
    }
    [data-theme="light"] .gp-tk-btn-primary {
      background: #0369a1;
      border-color: #0284c7;
      color: #ffffff;
    }
    [data-theme="light"] .gp-tk-tab {
      color: #334155;
      border-color: rgba(15, 23, 42, 0.18);
    }
    [data-theme="light"] .gp-tk-tab[aria-selected="true"] {
      background: #e0f2fe;
      border-color: #0284c7;
      color: #0c4a6e;
    }
    [data-theme="light"] .gp-tk-canvas-box,
    [data-theme="light"] .gp-tk-code {
      background: #ffffff;
      color: #0f172a;
      border-color: rgba(15, 23, 42, 0.16);
    }
    [data-theme="light"] .gp-tk-error,
    [data-theme="light"] .gp-tk-error-banner {
      background: #fef2f2;
      border-color: #fca5a5;
      color: #991b1b;
    }
    [data-theme="light"] .gp-tk-hint {
      color: #475569;
    }
    [data-theme="light"] .gp-tk-hint-warn {
      color: #b91c1c;
    }

    @media (prefers-reduced-motion: reduce) {
      .gp-tk-btn {
        transition: none;
      }
    }
    @media (max-width: 960px) {
      .gp-tk-body {
        grid-template-columns: 1fr;
      }
      .gp-tk-sidebar {
        max-height: 280px;
        border-right: none;
        border-bottom: 1px solid rgba(148, 163, 184, 0.16);
      }
      .gp-tk-kpis {
        grid-template-columns: repeat(3, minmax(0, 1fr));
      }
    }
  `;
  document.head.appendChild(style);
}

type ActiveTab = 'sed' | 'sfh' | 'photometry' | 'export' | 'lab';
type SedDisplayMode = 'fnu_obs' | 'nu_lnu_rest';

export class GalapyToolkitModal {
  private _rovingTablistCleanups: Array<() => void> = [];
  private _bindRovingTablists(): void {
    this._unbindRovingTablists();
    if (typeof this.el?.querySelectorAll !== 'function') return;
    this._rovingTablistCleanups = Array.from(
      this.el.querySelectorAll<HTMLElement>('[role="tablist"]'),
    ).map((tl) => {
      const tabs = Array.from(tl.querySelectorAll<HTMLButtonElement>('[data-tab]'));
      syncRovingTablistState(tabs, (b) => b.dataset.tab === this.activeTab);
      return bindRovingTablist(tl);
    });
  }
  private _unbindRovingTablists(): void {
    if (Array.isArray(this._rovingTablistCleanups)) {
      for (const fn of this._rovingTablistCleanups) fn();
    }
    this._rovingTablistCleanups = [];
  }
  public readonly el: HTMLDivElement;
  private focusTrap: ModalFocusTrap | null = null;
  private readonly backdrop: HTMLDivElement;
  private readonly options: GalapyToolkitModalOptions;
  private isOpen = false;
  private activeTab: ActiveTab = 'sed';
  private labView: LabView | null = null;
  private sedMode: SedDisplayMode = 'fnu_obs';
  private req: GalapyToolkitRequest = defaultGalapyRequest();
  private result: GalapyToolkitResult | null = null;
  private bridgeStatus: GalapyBridgeStatus | null = null;
  private activeEngineMode: EngineProvenanceMode = 'analytical_preview';
  private upstreamResult: UpstreamSedExecutionResult | null = null;
  private uploadedDataset: UploadedToolkitDataset | null = null;
  private uploadedPoints: SedPhotometryInputPoint[] | null = null;
  private installBusy = false;
  private runController: AbortController | null = null;
  private statusController: AbortController | null = null;
  private runRequestGen = 0;
  private statusRequestGen = 0;
  private resizeObserver: ResizeObserver | null = null;
  private previouslyFocusedEl: HTMLElement | null = null;
  private readonly onKeyDown: (ev: KeyboardEvent) => void;

  constructor(options: GalapyToolkitModalOptions = {}) {
    this.options = options;
    ensureGalapyToolkitStyles();
    this.backdrop = document.createElement('div');
    this.el = this.backdrop;
    this.backdrop.className = 'gp-tk-backdrop';
    this.backdrop.setAttribute('aria-hidden', 'true');
    this.backdrop.innerHTML = this.buildSkeletonHtml();
    document.body.appendChild(this.backdrop);

    this.onKeyDown = (ev: KeyboardEvent) => {
      if (this.isOpen && ev.key === 'Escape' && !ev.defaultPrevented) {
        consumeEscapeEvent(ev);
        this.close();
      }
    };

    this.backdrop.addEventListener('click', (ev) => {
      if (ev.target === this.backdrop) {
        this.close();
      }
    });

    this.bindStaticControls();
  }

  private buildSkeletonHtml(): string {
    return `
      <div class="gp-tk-dialog" role="dialog" aria-modal="true" aria-labelledby="gp-tk-heading">
        <header class="gp-tk-header">
          <div style="display:flex;align-items:center;gap:10px;min-width:0;"><span aria-hidden="true" style="flex-shrink:0;display:inline-flex;">${getToolkitGlassIcon('galapy', 30)}</span><div class="gp-tk-title-wrap">
            <div class="gp-tk-title-row">
              <h2 class="gp-tk-title" id="gp-tk-heading">GalaPy Panchromatic SED</h2>
              <span class="gp-tk-badge" data-slot="engine-badge" data-tooltip="Built-in analytical Rust SED preview; Run does not execute Python galapy">Analytical Preview</span>
            </div>
            <p class="gp-tk-subtitle">UV-to-radio galaxy SED synthesis with two-component Charlot &amp; Fall dust attenuation, energy-balanced MBB + PAH re-emission, and radio continuum</p>
          </div></div>
          <div class="gp-tk-header-actions">
            <button type="button" class="gp-tk-btn" data-action="install-env" data-cursor="pointer" hidden data-tooltip="Install Python galapy-fit package via HaloSight backend installer">Install galapy</button>
            <button type="button" class="gp-tk-btn" data-action="run-upstream" data-cursor="pointer" hidden data-tooltip="Execute real upstream GalaPy Python SED fitting">Run Upstream</button>
            ${
              this.options.onRunUpstream
                ? `<button type="button" class="gp-tk-btn" data-action="sed-lab" data-cursor="pointer" data-tooltip="Hand off photometry and redshift to the Upstream SED Workbench">SED Lab</button>`
                : ''
            }
            ${
              this.options.onPopOut
                ? `<button type="button" class="gp-tk-btn" data-action="popout" data-cursor="pointer" data-tooltip="Open GalaPy Studio in a dedicated window">Pop Out</button>`
                : ''
            }
            <button type="button" class="gp-tk-btn gp-tk-btn-primary" data-action="run" data-cursor="pointer" data-tooltip="Recompute panchromatic SED with current parameters">Run SED</button>
            <button type="button" class="gp-tk-btn" data-action="close" data-cursor="pointer" aria-label="Close GalaPy" data-tooltip="Close modal (Esc)">Close</button>
          </div>
        </header>

        <div class="gp-tk-body">
          <aside class="gp-tk-sidebar" aria-label="GalaPy model parameters">
            <div class="gp-tk-section">
              <h3 class="gp-tk-section-title">Astrophysical Preset</h3>
              <div class="gp-tk-field">
                <select class="gp-tk-select" data-input="preset_id" data-cursor="pointer" aria-label="Astrophysical preset">
                  <option value="highz_dsfg">High-z Dusty Star-Forming Galaxy (z = 2.5)</option>
                  <option value="local_starburst">Local Starburst (M82-like, z = 0.01)</option>
                  <option value="mw_spiral">Milky Way Main-Sequence Spiral (z = 0.05)</option>
                  <option value="quiescent_etg">Quiescent Early-Type Galaxy (z = 0.4)</option>
                  <option value="ulirg_merger">ULIRG Starburst Merger (z = 0.15)</option>
                </select>
              </div>
            </div>

            <div class="gp-tk-section">
              <h3 class="gp-tk-section-title">Star Formation History</h3>
              <div class="gp-tk-field">
                <label class="gp-tk-field-row" for="gp-sfh-kind"><span>SFH Model</span></label>
                <select id="gp-sfh-kind" class="gp-tk-select" data-input="sfh_kind" data-cursor="pointer">
                  <option value="in_situ">In-Situ (Lapi / Pantoni)</option>
                  <option value="delayed_exponential">Delayed Exponential</option>
                  <option value="log_normal">Log-Normal</option>
                </select>
              </div>
              <div class="gp-tk-field">
                <div class="gp-tk-field-row"><span>Redshift z</span><span class="gp-tk-val" data-val="redshift">2.50</span></div>
                <input class="gp-tk-range" type="range" min="0" max="10" step="0.05" data-input="redshift" aria-label="Redshift z" />
              </div>
              <div class="gp-tk-field">
                <div class="gp-tk-field-row"><span>Galaxy Age (Gyr)</span><span class="gp-tk-val" data-val="age_gyr">0.45</span></div>
                <input class="gp-tk-range" type="range" min="0.05" max="12.0" step="0.05" data-input="age_gyr" aria-label="Galaxy age in Gyr" />
                <div class="gp-tk-hint" data-slot="cosmic-age-hint"></div>
              </div>
              <div class="gp-tk-field">
                <div class="gp-tk-field-row"><span>Timescale &tau;* (Gyr)</span><span class="gp-tk-val" data-val="tau_star_gyr">0.30</span></div>
                <input class="gp-tk-range" type="range" min="0.05" max="6.0" step="0.05" data-input="tau_star_gyr" aria-label="Characteristic SFH timescale in Gyr" />
              </div>
              <div class="gp-tk-field" data-field="sigma_lognormal">
                <div class="gp-tk-field-row"><span>Log-Normal &sigma;</span><span class="gp-tk-val" data-val="sigma_lognormal">0.55</span></div>
                <input class="gp-tk-range" type="range" min="0.1" max="2.5" step="0.05" data-input="sigma_lognormal" aria-label="Log-normal SFH dispersion sigma" />
              </div>
              <div class="gp-tk-field">
                <div class="gp-tk-field-row"><span>Peak SFR (M&#9737; yr&#8315;&#185;)</span><span class="gp-tk-val" data-val="psi_max_msun_yr">450</span></div>
                <input class="gp-tk-range" type="range" min="1" max="1500" step="1" data-input="psi_max_msun_yr" aria-label="Peak star formation rate" />
              </div>
              <div class="gp-tk-field">
                <div class="gp-tk-field-row"><span>Metallicity Z</span><span class="gp-tk-val" data-val="metallicity_z">0.0200</span></div>
                <input class="gp-tk-range" type="range" min="0.0005" max="0.05" step="0.0005" data-input="metallicity_z" aria-label="Stellar metallicity mass fraction Z" />
              </div>
            </div>

            <div class="gp-tk-section">
              <h3 class="gp-tk-section-title">Charlot &amp; Fall Dust Attenuation</h3>
              <div class="gp-tk-field">
                <div class="gp-tk-field-row"><span>Birth-Cloud &tau;V (MC)</span><span class="gp-tk-val" data-val="tau_v_bc">2.40</span></div>
                <input class="gp-tk-range" type="range" min="0" max="8" step="0.05" data-input="tau_v_bc" aria-label="Birth-cloud V-band optical depth" />
              </div>
              <div class="gp-tk-field">
                <div class="gp-tk-field-row"><span>Diffuse ISM &tau;V (DD)</span><span class="gp-tk-val" data-val="tau_v_ism">0.75</span></div>
                <input class="gp-tk-range" type="range" min="0" max="4" step="0.05" data-input="tau_v_ism" aria-label="Diffuse ISM V-band optical depth" />
              </div>
              <div class="gp-tk-field">
                <div class="gp-tk-field-row"><span>Birth-Cloud Slope &delta;_BC</span><span class="gp-tk-val" data-val="slope_bc">1.30</span></div>
                <input class="gp-tk-range" type="range" min="0.3" max="2.5" step="0.05" data-input="slope_bc" aria-label="Birth-cloud attenuation power-law slope" />
              </div>
              <div class="gp-tk-field">
                <div class="gp-tk-field-row"><span>Diffuse ISM Slope &delta;_ISM</span><span class="gp-tk-val" data-val="slope_ism">0.70</span></div>
                <input class="gp-tk-range" type="range" min="0.3" max="2.5" step="0.05" data-input="slope_ism" aria-label="Diffuse ISM attenuation power-law slope" />
              </div>
              <div class="gp-tk-field">
                <div class="gp-tk-field-row"><span>Escape Time (Myr)</span><span class="gp-tk-val" data-val="t_esc_myr">12.0</span></div>
                <input class="gp-tk-range" type="range" min="1" max="50" step="1" data-input="t_esc_myr" aria-label="Birth-cloud escape time in Myr" />
              </div>
              <div class="gp-tk-field">
                <div class="gp-tk-field-row"><span>2175 &Aring; UV Bump</span><span class="gp-tk-val" data-val="uv_bump_amp">0.40</span></div>
                <input class="gp-tk-range" type="range" min="0" max="3" step="0.1" data-input="uv_bump_amp" aria-label="2175 Angstrom UV bump amplitude" />
              </div>
            </div>

            <div class="gp-tk-section">
              <h3 class="gp-tk-section-title">Dust Re-Emission &amp; Radio</h3>
              <div class="gp-tk-field">
                <div class="gp-tk-field-row"><span>Warm Dust T_BC (K)</span><span class="gp-tk-val" data-val="t_dust_bc_k">56</span></div>
                <input class="gp-tk-range" type="range" min="25" max="100" step="1" data-input="t_dust_bc_k" aria-label="Warm birth-cloud dust temperature in Kelvin" />
              </div>
              <div class="gp-tk-field">
                <div class="gp-tk-field-row"><span>Cold Dust T_ISM (K)</span><span class="gp-tk-val" data-val="t_dust_ism_k">28</span></div>
                <input class="gp-tk-range" type="range" min="12" max="50" step="1" data-input="t_dust_ism_k" aria-label="Cold diffuse ISM dust temperature in Kelvin" />
              </div>
              <div class="gp-tk-field">
                <div class="gp-tk-field-row"><span>Warm Dust &beta;_BC</span><span class="gp-tk-val" data-val="beta_bc">1.60</span></div>
                <input class="gp-tk-range" type="range" min="1.0" max="2.5" step="0.05" data-input="beta_bc" aria-label="Birth-cloud dust emissivity index beta" />
              </div>
              <div class="gp-tk-field">
                <div class="gp-tk-field-row"><span>Cold Dust &beta;_ISM</span><span class="gp-tk-val" data-val="beta_ism">1.80</span></div>
                <input class="gp-tk-range" type="range" min="1.0" max="2.5" step="0.05" data-input="beta_ism" aria-label="Diffuse ISM dust emissivity index beta" />
              </div>
              <div class="gp-tk-field">
                <div class="gp-tk-field-row"><span>MIR PAH Fraction</span><span class="gp-tk-val" data-val="f_pah">0.07</span></div>
                <input class="gp-tk-range" type="range" min="0" max="0.30" step="0.01" data-input="f_pah" aria-label="MIR PAH luminosity fraction" />
              </div>
              <div class="gp-tk-field">
                <div class="gp-tk-field-row"><span>Synchrotron &alpha;</span><span class="gp-tk-val" data-val="alpha_sync">0.75</span></div>
                <input class="gp-tk-range" type="range" min="0.45" max="1.15" step="0.02" data-input="alpha_sync" aria-label="Synchrotron spectral index" />
              </div>
              <div class="gp-tk-field">
                <div class="gp-tk-field-row"><span>FIR-Radio &Delta;q_IR</span><span class="gp-tk-val" data-val="q_ir_offset">0.00</span></div>
                <input class="gp-tk-range" type="range" min="-1.0" max="1.0" step="0.05" data-input="q_ir_offset" aria-label="Offset to FIR-radio correlation q_IR" />
              </div>
              <label class="gp-tk-check" data-cursor="pointer">
                <input type="checkbox" data-input="include_radio" checked />
                <span>Include Free-Free &amp; Synchrotron Radio</span>
              </label>
              <label class="gp-tk-check" data-cursor="pointer">
                <input type="checkbox" data-input="include_igm" checked />
                <span>Include Madau IGM Ly&alpha; Attenuation</span>
              </label>
            </div>

            <div class="gp-tk-section">
              <h3 class="gp-tk-section-title">User Photometry / SED Data</h3>
              <input id="gp-upload-input" type="file" accept="${TOOLKIT_UPLOAD_WITH_HDF5_ACCEPT}" data-input="upload-file" hidden aria-label="Upload user photometry or spectrum file" />
              <div style="display:flex;gap:6px;">
                <button type="button" class="gp-tk-btn" data-action="upload-file" data-cursor="pointer" style="flex:1;">Upload CSV / FITS / HDF5</button>
                <button type="button" class="gp-tk-btn" data-action="clear-upload" data-cursor="pointer" hidden>Clear</button>
              </div>
              <div class="gp-tk-hint" data-slot="upload-status">No user dataset loaded</div>
            </div>
          </aside>

          <section class="gp-tk-main">
            <div class="gp-tk-kpis" data-slot="kpis">${this.buildKpisSkeletonHtml()}</div>

            <div class="gp-tk-tabs">
              <div class="gp-tk-tablist" role="tablist" aria-label="GalaPy output views">
                <button type="button" id="gp-tk-tab-sed" class="gp-tk-tab" role="tab" tabindex="0" data-tab="sed" data-cursor="pointer" aria-controls="gp-tk-tabpanel" aria-selected="true">Panchromatic SED</button>
                <button type="button" id="gp-tk-tab-sfh" class="gp-tk-tab" role="tab" tabindex="-1" data-tab="sfh" data-cursor="pointer" aria-controls="gp-tk-tabpanel" aria-selected="false">SFH &amp; Energy Balance</button>
                <button type="button" id="gp-tk-tab-photometry" class="gp-tk-tab" role="tab" tabindex="-1" data-tab="photometry" data-cursor="pointer" aria-controls="gp-tk-tabpanel" aria-selected="false">Photometry (25 Bands)</button>
                <button type="button" id="gp-tk-tab-export" class="gp-tk-tab" role="tab" tabindex="-1" data-tab="export" data-cursor="pointer" aria-controls="gp-tk-tabpanel" aria-selected="false">Python &amp; BibTeX</button>
                <button type="button" id="gp-tk-tab-lab" class="gp-tk-tab" role="tab" tabindex="-1" data-tab="lab" data-cursor="pointer" aria-controls="gp-tk-panel-lab" aria-selected="false" data-tooltip="Runs galapy on your photometry table or parameters">Your data</button>
              </div>
              <div class="gp-tk-header-actions">
                <button type="button" class="gp-tk-btn" data-action="toggle-sed-mode" data-cursor="pointer" data-tooltip="Switch between observed flux density (mJy) and rest-frame luminosity">Observed F&nu; (mJy)</button>
                <button type="button" class="gp-tk-btn" data-action="export-csv" data-cursor="pointer" data-tooltip="Download 25-band broadband photometry as CSV">CSV</button>
                <button type="button" class="gp-tk-btn" data-action="export-json" data-cursor="pointer" data-tooltip="Download full GalaPy SED result as JSON">JSON</button>
                <button type="button" class="gp-tk-btn" data-action="export-py" data-cursor="pointer" data-tooltip="Download canonical run_galapy.py script">run_galapy.py</button>
              </div>
            </div>

            <div class="gp-tk-error-banner" data-slot="error-banner" role="alert" aria-live="assertive" hidden></div>

            <div id="gp-tk-tabpanel" class="gp-tk-panel-wrap" data-slot="panel" role="tabpanel" aria-labelledby="gp-tk-tab-sed">${this.buildPanelSkeletonHtml()}</div>
            <div id="gp-tk-panel-lab" class="gp-tk-panel-wrap" data-slot="lab-panel" role="tabpanel" aria-labelledby="gp-tk-tab-lab" hidden></div>

            <footer class="gp-tk-status-bar">
              <span data-slot="status-text" role="status" aria-live="polite">Ready</span>
              <span data-slot="bridge-text">Probing local GalaPy bridge...</span>
            </footer>
          </section>
        </div>
      </div>
    `;
  }

  private bindStaticControls(): void {
    const closeBtn = this.backdrop.querySelector<HTMLButtonElement>('[data-action="close"]');
    closeBtn?.addEventListener('click', () => this.close());

    const installBtn = this.backdrop.querySelector<HTMLButtonElement>('[data-action="install-env"]');
    installBtn?.addEventListener('click', () => {
      void this.installGalapyBackend();
    });

    const runUpstreamBtn = this.backdrop.querySelector<HTMLButtonElement>('[data-action="run-upstream"]');
    runUpstreamBtn?.addEventListener('click', () => {
      void this.runUpstreamModel();
    });

    const sedLabBtn = this.backdrop.querySelector<HTMLButtonElement>('[data-action="sed-lab"]');
    sedLabBtn?.addEventListener('click', () => {
      if (!this.options.onRunUpstream) return;
      const pts = this.uploadedPoints ?? (this.result?.photometry ?? [])
        .filter((p) => p.fnu_mjy > 0)
        .map((p) => ({
          label: p.band,
          wave_um: p.lambda_eff_um,
          flux_ujy: p.fnu_mjy * 1e3,
          err_ujy: Math.max(p.fnu_mjy * 1e3 * 0.08, 1e-4),
        }));
      this.close();
      this.options.onRunUpstream({ redshift: this.req.redshift, points: pts });
    });

    const uploadInput = this.backdrop.querySelector<HTMLInputElement>('[data-input="upload-file"]');
    this.backdrop.querySelector<HTMLButtonElement>('[data-action="upload-file"]')?.addEventListener('click', () => {
      if (!uploadInput) return;
      uploadInput.value = '';
      uploadInput.click();
    });
    uploadInput?.addEventListener('change', () => {
      const file = uploadInput.files?.[0];
      if (file) void this.handleFileUpload(file);
    });
    this.backdrop.querySelector<HTMLButtonElement>('[data-action="clear-upload"]')?.addEventListener('click', () => {
      this.uploadedDataset = null;
      this.uploadedPoints = null;
      this.syncUploadUi();
      this.renderActivePanel();
    });

    const popOutBtn = this.backdrop.querySelector<HTMLButtonElement>('[data-action="popout"]');
    popOutBtn?.addEventListener('click', () => {
      uisfx.play('popover-open');
      this.options.onPopOut?.();
    });

    const runBtn = this.backdrop.querySelector<HTMLButtonElement>('[data-action="run"]');
    runBtn?.addEventListener('click', () => {
      uisfx.play('popover-open');
      void this.runModel();
    });

    const toggleModeBtn = this.backdrop.querySelector<HTMLButtonElement>('[data-action="toggle-sed-mode"]');
    toggleModeBtn?.addEventListener('click', () => {
      uisfx.play('popover-open');
      this.sedMode = this.sedMode === 'fnu_obs' ? 'nu_lnu_rest' : 'fnu_obs';
      toggleModeBtn.textContent = this.sedMode === 'fnu_obs' ? 'Observed F\u03bd (mJy)' : 'Rest \u03bdL\u03bd (L\u2609)';
      if (this.activeTab === 'sed') {
        this.renderActivePanel();
      }
    });

    this.backdrop.querySelector<HTMLButtonElement>('[data-action="export-csv"]')?.addEventListener('click', () => {
      this.exportCsv();
    });
    this.backdrop.querySelector<HTMLButtonElement>('[data-action="export-json"]')?.addEventListener('click', () => {
      this.exportJson();
    });
    this.backdrop.querySelector<HTMLButtonElement>('[data-action="export-py"]')?.addEventListener('click', () => {
      this.exportPython();
    });

    this.backdrop.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextTab = btn.dataset.tab as ActiveTab;
        if (!nextTab || nextTab === this.activeTab) return;
        this.switchTab(nextTab);
      });
    });

    const presetSelect = this.backdrop.querySelector<HTMLSelectElement>('[data-input="preset_id"]');
    presetSelect?.addEventListener('change', () => {
      const resolved = resolveGalapyPresetRequest(presetSelect.value, this.result?.presets);
      if (resolved) {
        this.req = resolved;
        this.syncControlsFromRequest();
      } else {
        this.req.preset_id = presetSelect.value;
      }
      void this.runModel();
    });

    const sfhSelect = this.backdrop.querySelector<HTMLSelectElement>('[data-input="sfh_kind"]');
    sfhSelect?.addEventListener('change', () => {
      this.req.sfh_kind = sfhSelect.value as GalapySfhKind;
      this.updateSfhFieldVisibility();
      void this.runModel();
    });

    const numericKeys: Array<keyof GalapyToolkitRequest> = [
      'redshift',
      'age_gyr',
      'tau_star_gyr',
      'sigma_lognormal',
      'psi_max_msun_yr',
      'metallicity_z',
      'tau_v_bc',
      'tau_v_ism',
      'slope_bc',
      'slope_ism',
      't_esc_myr',
      'uv_bump_amp',
      't_dust_bc_k',
      't_dust_ism_k',
      'beta_bc',
      'beta_ism',
      'f_pah',
      'alpha_sync',
      'q_ir_offset',
    ];
    for (const key of numericKeys) {
      const input = this.backdrop.querySelector<HTMLInputElement>(`[data-input="${key}"]`);
      if (!input) continue;
      input.addEventListener('input', () => {
        const v = Number(input.value);
        if (Number.isFinite(v)) {
          (this.req as unknown as Record<string, number>)[key] = v;
          this.updateControlValueLabel(key, v);
          if (key === 'redshift' || key === 'age_gyr') {
            this.updateCosmicAgeHint();
          }
        }
      });
      input.addEventListener('change', () => {
        void this.runModel();
      });
    }

    const cosmicAgeHint = this.backdrop.querySelector<HTMLElement>('[data-slot="cosmic-age-hint"]');
    cosmicAgeHint?.addEventListener('click', (ev) => {
      const target = ev.target as HTMLElement | null;
      if (target?.dataset?.action === 'clamp-age') {
        const maxAge = Math.max(0.05, Math.floor(cosmicAgeGyr(this.req.redshift) * 20) / 20);
        this.req.age_gyr = maxAge;
        this.syncControlsFromRequest();
        void this.runModel();
      }
    });

    const errorBanner = this.backdrop.querySelector<HTMLElement>('[data-slot="error-banner"]');
    errorBanner?.addEventListener('click', (ev) => {
      const target = ev.target as HTMLElement | null;
      if (target?.dataset?.action === 'dismiss-error') {
        this.clearErrorBanner();
      }
    });

    for (const key of ['include_radio', 'include_igm'] as const) {
      const box = this.backdrop.querySelector<HTMLInputElement>(`[data-input="${key}"]`);
      box?.addEventListener('change', () => {
        this.req[key] = box.checked;
        void this.runModel();
      });
    }
  }

  private updateControlValueLabel(key: keyof GalapyToolkitRequest, val: number): void {
    const el = this.backdrop.querySelector<HTMLElement>(`[data-val="${key}"]`);
    if (!el) return;
    if (key === 'psi_max_msun_yr' || key === 't_dust_bc_k' || key === 't_dust_ism_k') {
      el.textContent = fmtGalapyFinite(val, 0);
    } else if (key === 't_esc_myr') {
      el.textContent = fmtGalapyFinite(val, 1);
    } else if (key === 'metallicity_z') {
      el.textContent = fmtGalapyFinite(val, 4);
    } else {
      el.textContent = fmtGalapyFinite(val, 2);
    }
  }

  private updateCosmicAgeHint(): void {
    const el = this.backdrop.querySelector<HTMLElement>('[data-slot="cosmic-age-hint"]');
    if (!el) return;
    const tUniv = cosmicAgeGyr(this.req.redshift);
    const exceeds = this.req.age_gyr > tUniv;
    el.classList.toggle('gp-tk-hint-warn', exceeds);
    if (exceeds) {
      el.innerHTML = `<span>Exceeds t_univ(z=${escapeHtml(fmtGalapyFinite(this.req.redshift, 2))}) = ${escapeHtml(fmtGalapyFinite(tUniv, 2))} Gyr</span><button type="button" class="gp-tk-hint-btn" data-action="clamp-age">Clamp</button>`;
    } else {
      el.textContent = `Cosmic age t_univ(z=${fmtGalapyFinite(this.req.redshift, 2)}) = ${fmtGalapyFinite(tUniv, 2)} Gyr`;
    }
  }

  private updateSfhFieldVisibility(): void {
    const field = this.backdrop.querySelector<HTMLElement>('[data-field="sigma_lognormal"]');
    if (!field) return;
    field.classList.toggle('gp-tk-field-muted', this.req.sfh_kind !== 'log_normal');
  }

  private showErrorBanner(msg: string): void {
    const banner = this.backdrop.querySelector<HTMLElement>('[data-slot="error-banner"]');
    if (!banner) return;
    banner.hidden = false;
    banner.innerHTML = `<span>GalaPy synthesis failed: ${escapeHtml(msg)}</span><button type="button" class="gp-tk-error-dismiss" data-action="dismiss-error" aria-label="Dismiss error">Dismiss</button>`;
  }

  private clearErrorBanner(): void {
    const banner = this.backdrop.querySelector<HTMLElement>('[data-slot="error-banner"]');
    if (!banner) return;
    banner.hidden = true;
    banner.innerHTML = '';
  }

  private syncControlsFromRequest(): void {
    const setVal = (key: keyof GalapyToolkitRequest, val: string | number | boolean) => {
      const el = this.backdrop.querySelector<HTMLInputElement | HTMLSelectElement>(`[data-input="${key}"]`);
      if (!el) return;
      if (el instanceof HTMLInputElement && el.type === 'checkbox') {
        el.checked = Boolean(val);
      } else {
        el.value = String(val);
      }
      if (typeof val === 'number') {
        this.updateControlValueLabel(key, val);
      }
    };
    setVal('preset_id', this.req.preset_id);
    setVal('sfh_kind', this.req.sfh_kind);
    setVal('redshift', this.req.redshift);
    setVal('age_gyr', this.req.age_gyr);
    setVal('tau_star_gyr', this.req.tau_star_gyr);
    setVal('sigma_lognormal', this.req.sigma_lognormal);
    setVal('psi_max_msun_yr', this.req.psi_max_msun_yr);
    setVal('metallicity_z', this.req.metallicity_z);
    setVal('tau_v_bc', this.req.tau_v_bc);
    setVal('tau_v_ism', this.req.tau_v_ism);
    setVal('slope_bc', this.req.slope_bc);
    setVal('slope_ism', this.req.slope_ism);
    setVal('t_esc_myr', this.req.t_esc_myr);
    setVal('uv_bump_amp', this.req.uv_bump_amp);
    setVal('t_dust_bc_k', this.req.t_dust_bc_k);
    setVal('t_dust_ism_k', this.req.t_dust_ism_k);
    setVal('beta_bc', this.req.beta_bc);
    setVal('beta_ism', this.req.beta_ism);
    setVal('f_pah', this.req.f_pah);
    setVal('alpha_sync', this.req.alpha_sync);
    setVal('q_ir_offset', this.req.q_ir_offset);
    setVal('include_radio', this.req.include_radio);
    setVal('include_igm', this.req.include_igm);
    this.updateCosmicAgeHint();
    this.updateSfhFieldVisibility();
  }

  public abortPendingRequests(): void {
    this.runController?.abort();
    this.runController = null;
    this.statusController?.abort();
    this.statusController = null;
  }

  public open(presetId?: string): void {
    if (presetId) {
      const resolved = resolveGalapyPresetRequest(presetId, this.result?.presets);
      if (resolved) {
        this.req = resolved;
      }
    }
    this.previouslyFocusedEl =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    this.isOpen = true;
    this.backdrop.classList.add('open');
    (this.focusTrap ??= new ModalFocusTrap(this.el)).activate();
    this.backdrop.setAttribute('aria-hidden', 'false');
    window.addEventListener('keydown', this.onKeyDown);
    this.syncControlsFromRequest();
    this.backdrop.querySelector<HTMLButtonElement>('[data-action="close"]')?.focus();
    void this.fetchStatus();
    void this.runModel();
    this._bindRovingTablists();
    if (this.activeTab === 'lab') {
      this.switchTab('lab');
      this.backdrop.querySelector<HTMLButtonElement>('#gp-tk-tab-lab')?.focus();
    }
  }

  public close(opts?: { silent?: boolean }): void {
    this._unbindRovingTablists();
    this.disposeLabView();
    this.focusTrap?.deactivate({ restoreFocus: !opts?.silent });
    if (!this.isOpen) return;
    this.isOpen = false;
    this.backdrop.classList.remove('open');
    this.backdrop.setAttribute('aria-hidden', 'true');
    window.removeEventListener('keydown', this.onKeyDown);
    this.abortPendingRequests();
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.previouslyFocusedEl?.focus();
    this.previouslyFocusedEl = null;
  }

  public destroy(): void {
    this._unbindRovingTablists();
    this.disposeLabView();
    this.focusTrap?.destroy();
    this.close({ silent: true });
    this.backdrop.remove();
  }

  private currentProvenance() {
    return formatEngineProvenance({
      toolkitName: 'GalaPy',
      packageLabel: 'galapy',
      envGroup: null,
      activeMode: this.activeEngineMode,
      upstreamInstalled: Boolean(this.bridgeStatus?.python_galapy_available),
      upstreamVersion: this.upstreamResult?.engine_version ?? this.bridgeStatus?.python_galapy_version ?? null,
    });
  }

  private renderEngineBadge(): void {
    const prov = this.currentProvenance();
    const badge = this.backdrop.querySelector<HTMLElement>('[data-slot="engine-badge"]');
    if (badge) {
      badge.textContent = prov.badgeText;
      if (badge.dataset) badge.dataset.tooltip = prov.tooltip;
    }
    const installBtn = this.backdrop.querySelector<HTMLButtonElement>('[data-action="install-env"]');
    if (installBtn) {
      installBtn.hidden = !prov.installVisible;
      installBtn.textContent = prov.installLabel;
      installBtn.disabled = this.installBusy;
    }
    const upstreamBtn = this.backdrop.querySelector<HTMLButtonElement>('[data-action="run-upstream"]');
    if (upstreamBtn) {
      upstreamBtn.hidden = !prov.upstreamInstalled;
    }
  }

  private syncUploadUi(): void {
    const st = this.backdrop.querySelector<HTMLElement>('[data-slot="upload-status"]');
    const clr = this.backdrop.querySelector<HTMLButtonElement>('[data-action="clear-upload"]');
    if (st) {
      if (this.uploadedDataset) {
        const ptInfo = this.uploadedPoints ? ` (${this.uploadedPoints.length} SED pts mapped)` : '';
        st.textContent = `${this.uploadedDataset.summary}${ptInfo}`;
      } else {
        st.textContent = 'No user dataset loaded';
      }
    }
    if (clr) clr.hidden = !this.uploadedDataset;
  }

  private async handleFileUpload(file: File): Promise<void> {
    const statusEl = this.backdrop.querySelector<HTMLElement>('[data-slot="status-text"]');
    try {
      const ds = await parseUploadedToolkitFile(file);
      this.uploadedDataset = ds;
      this.uploadedPoints = extractPhotometryPointsFromDataset(ds);
      this.syncUploadUi();
      if (statusEl) statusEl.textContent = `Loaded ${ds.summary}`;
      this.renderActivePanel();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.showErrorBanner(`Upload failed: ${msg}`);
    }
  }

  private async installGalapyBackend(): Promise<void> {
    if (this.installBusy) return;
    this.installBusy = true;
    this.renderEngineBadge();
    const statusEl = this.backdrop.querySelector<HTMLElement>('[data-slot="status-text"]');
    const res = await triggerToolkitEnvInstall({
      envGroup: null,
      backendId: 'galapy',
      onProgress: (txt) => {
        if (statusEl) statusEl.textContent = `Installing galapy-fit: ${txt.slice(0, 64)}`;
      },
    });
    this.installBusy = false;
    if (res.ok) {
      if (statusEl) statusEl.textContent = 'Installed galapy-fit. Re-probing GalaPy bridge...';
      await this.fetchStatus();
    } else {
      this.showErrorBanner(`Install failed: ${res.error ?? 'Unknown error'}`);
      this.renderEngineBadge();
    }
  }

  private async runUpstreamModel(): Promise<void> {
    const statusEl = this.backdrop.querySelector<HTMLElement>('[data-slot="status-text"]');
    const pts =
      this.uploadedPoints ??
      (this.result?.photometry ?? [])
        .filter((p) => p.fnu_mjy > 0)
        .map((p) => ({
          label: p.band,
          wave_um: p.lambda_eff_um,
          flux_ujy: p.fnu_mjy * 1e3,
          err_ujy: Math.max(p.fnu_mjy * 1e3 * 0.08, 1e-4),
        }));
    if (pts.length === 0) {
      if (statusEl) statusEl.textContent = 'Run preview or upload photometry before running upstream GalaPy.';
      return;
    }
    if (statusEl) statusEl.textContent = 'Running real upstream GalaPy Python engine...';
    const zLo = Math.max(0.01, Number((this.req.redshift - 0.5).toFixed(2)));
    const zHi = Number((this.req.redshift + 0.5).toFixed(2));
    const sfhModel =
      this.req.sfh_kind === 'in_situ'
        ? 'in_situ'
        : this.req.sfh_kind === 'delayed_exponential'
          ? 'delayed'
          : 'exponential';
    const res = await runUpstreamSedEngine({
      engine: 'galapy',
      sampler: 'auto',
      dataKind: 'photometry',
      points: pts,
      priors: {
        z: [zLo, zHi],
        log_mstar: [7.0, 12.5],
        av_mag: [0.0, 4.0],
        log_age_gyr: [-1.5, 1.1],
        log_z_zsun: [-2.0, 0.4],
      },
      sfhModel,
      dustLaw: 'cf00',
    });
    if (res.ok && res.engine_mode === 'upstream') {
      this.upstreamResult = res;
      this.activeEngineMode = 'upstream';
      this.renderEngineBadge();
      const bf = res.best_fit;
      if (statusEl) {
        statusEl.textContent = `Upstream GalaPy v${res.engine_version ?? ''} (${res.sampler_used}): z=${bf?.z.toFixed(3) ?? '--'}, chi2=${res.chi2.toFixed(2)}`;
      }
      this.renderActivePanel();
    } else {
      this.activeEngineMode = 'analytical_preview';
      this.renderEngineBadge();
      if (statusEl) {
        statusEl.textContent = res.fallback_reason ?? res.error ?? 'Upstream GalaPy unavailable; Analytical Preview active';
      }
    }
  }

  private async fetchStatus(): Promise<void> {
    this.statusController?.abort();
    const controller = new AbortController();
    this.statusController = controller;
    const gen = ++this.statusRequestGen;

    try {
      const [resp, sedPkg] = await Promise.all([
        fetch(`${API_BASE}/api/toolkits/galapy/status`, {
          signal: controller.signal,
        }),
        probeUpstreamSedPackage('galapy', { signal: controller.signal }),
      ]);
      if (!resp.ok || gen !== this.statusRequestGen) return;
      const data = (await resp.json()) as GalapyBridgeStatus;
      if (gen !== this.statusRequestGen) return;
      if (sedPkg?.installed) {
        data.python_galapy_available = true;
        data.python_galapy_version = sedPkg.version ?? data.python_galapy_version;
      }
      this.bridgeStatus = data;
      this.renderEngineBadge();
      const bridgeEl = this.backdrop.querySelector<HTMLElement>('[data-slot="bridge-text"]');
      if (bridgeEl && data.probe_notes) {
        bridgeEl.textContent = data.probe_notes;
      }
    } catch {
      // Aborted or offline
    }
  }

  private buildKpisSkeletonHtml(): string {
    return renderSkeletonLines({
      label: 'Loading GalaPy SED summary metrics',
      widths: [58, 76, 64],
    });
  }

  private buildPanelSkeletonHtml(): string {
    return renderSkeletonCardStack({
      label: 'Synthesizing GalaPy panchromatic SED',
      cards: [
        { titleWidth: 48, lineWidths: [84, 62] },
        { titleWidth: 40, lineWidths: [76, 54] },
      ],
    });
  }

  private async runModel(): Promise<void> {
    this.runController?.abort();
    const controller = new AbortController();
    this.runController = controller;
    const gen = ++this.runRequestGen;

    const statusEl = this.backdrop.querySelector<HTMLElement>('[data-slot="status-text"]');
    if (statusEl) statusEl.textContent = 'Synthesizing panchromatic UV-to-radio SED...';
    if (!this.result) {
      const kpisEl = this.backdrop.querySelector<HTMLElement>('[data-slot="kpis"]');
      if (kpisEl) kpisEl.innerHTML = this.buildKpisSkeletonHtml();
      const panelEl = this.backdrop.querySelector<HTMLElement>('[data-slot="panel"]');
      if (panelEl) panelEl.innerHTML = this.buildPanelSkeletonHtml();
    }

    try {
      const resp = await fetch(`${API_BASE}/api/toolkits/galapy/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(this.req),
        signal: controller.signal,
      });
      if (gen !== this.runRequestGen) return;
      if (!resp.ok) {
        const errBody = await resp.json().catch(() => ({ error: `HTTP ${resp.status}` }));
        throw new Error(errBody.error || `HTTP ${resp.status}`);
      }
      const payload = (await resp.json()) as GalapyToolkitResult;
      if (gen !== this.runRequestGen) return;
      this.clearErrorBanner();
      this.result = payload;
      this.activeEngineMode = payload.engine_mode === 'upstream' ? 'upstream' : 'analytical_preview';
      this.renderEngineBadge();
      this.renderKpis();
      this.renderActivePanel();
      if (statusEl) {
        statusEl.textContent = `Energy balance L_IR / L_abs = ${fmtGalapyFinite(payload.summary.energy_balance_ratio, 6)}\u2003${payload.sed.length} SED bins\u2003${payload.photometry.length} bands`;
      }
    } catch (err) {
      if (controller.signal.aborted || gen !== this.runRequestGen) return;
      const msg = err instanceof Error ? err.message : String(err);
      if (!this.result) {
        const kpisEl = this.backdrop.querySelector<HTMLElement>('[data-slot="kpis"]');
        if (kpisEl) kpisEl.innerHTML = '';
        const panelEl = this.backdrop.querySelector<HTMLElement>('[data-slot="panel"]');
        if (panelEl) panelEl.innerHTML = '';
      }
      this.showErrorBanner(msg);
      if (statusEl) statusEl.textContent = 'Error running GalaPy model';
    }
  }

  private renderKpis(): void {
    const slot = this.backdrop.querySelector<HTMLElement>('[data-slot="kpis"]');
    if (!slot || !this.result) return;
    const s = this.result.summary;
    const cards = [
      { label: 'log\u2081\u2080(M*/M\u2609)', value: fmtGalapyFinite(s.log10_stellar_mass, 2) },
      { label: 'SFR (100 Myr)', value: `${fmtGalapyFinite(s.sfr_100myr_msun_yr, 1)} M\u2609/yr` },
      { label: 'A_V / A_FUV', value: `${fmtGalapyFinite(s.a_v_eff_mag, 2)} / ${fmtGalapyFinite(s.a_fuv_eff_mag, 2)} mag` },
      { label: 'L_IR (8\u20131000 \u03bcm)', value: `${fmtGalapySci(s.l_ir_total_lsun, 2)} L\u2609` },
      { label: 'log\u2081\u2080(M_dust/M\u2609)', value: fmtGalapyFinite(s.log10_dust_mass, 2) },
      { label: 'FIR-Radio q_IR', value: this.req.include_radio ? fmtGalapyFinite(s.q_ir, 2) : 'Radio Off' },
    ];
    slot.innerHTML = cards
      .map(
        (c) => `
          <div class="gp-tk-kpi">
            <span class="gp-tk-kpi-label">${escapeHtml(c.label)}</span>
            <span class="gp-tk-kpi-value">${escapeHtml(c.value)}</span>
          </div>
        `,
      )
      .join('');
  }

  private ensureLabViewMounted(): void {
    const host = this.backdrop.querySelector<HTMLElement>('#gp-tk-panel-lab');
    if (!host) return;
    if (!this.labView) {
      this.labView = new LabView('galapy', {
        onNotify: this.options.onNotify,
        onOpenBuiltin: () => this.switchTab('sed'),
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

  private switchTab(nextTab: ActiveTab): void {
    this.activeTab = nextTab;
    syncRovingTablistState(
      Array.from(this.backdrop.querySelectorAll<HTMLButtonElement>('[data-tab]')),
      (b) => b.dataset.tab === nextTab,
    );
    const isLab = nextTab === 'lab';
    this.backdrop.querySelector('.gp-tk-body')?.classList.toggle('gp-tk-body-lab', isLab);
    this.backdrop.querySelector('.gp-tk-dialog')?.classList.toggle('gp-tk-mode-lab', isLab);
    const panelWrap = this.backdrop.querySelector<HTMLElement>('#gp-tk-tabpanel');
    const labPanel = this.backdrop.querySelector<HTMLElement>('#gp-tk-panel-lab');
    if (panelWrap) {
      panelWrap.hidden = isLab;
      if (!isLab) {
        panelWrap.setAttribute('aria-labelledby', `gp-tk-tab-${nextTab}`);
      }
    }
    if (labPanel) {
      labPanel.hidden = !isLab;
    }
    if (isLab) {
      this.resizeObserver?.disconnect();
      this.resizeObserver = null;
      this.ensureLabViewMounted();
      return;
    }
    this.renderActivePanel();
  }

  private renderActivePanel(): void {
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    if (this.activeTab === 'lab') return;
    const panel = this.backdrop.querySelector<HTMLElement>('[data-slot="panel"]');
    if (!panel || !this.result) return;

    if (this.activeTab === 'sed') {
      panel.innerHTML = `<div class="gp-tk-canvas-box"><canvas role="img" class="gp-tk-canvas" data-canvas="sed" data-cursor="crosshair" aria-label="Galapy SED plot"></canvas></div>`;
      const canvas = panel.querySelector<HTMLCanvasElement>('[data-canvas="sed"]');
      const box = panel.querySelector<HTMLElement>('.gp-tk-canvas-box');
      if (canvas && box) {
        const draw = () => this.drawSedCanvas(canvas, box);
        draw();
        this.resizeObserver = observeElementResize(box, draw);
      }
      return;
    }

    if (this.activeTab === 'sfh') {
      const s = this.result.summary;
      panel.innerHTML = `
        <div class="gp-tk-eb-grid">
          <div class="gp-tk-eb-card">
            <span class="gp-tk-kpi-label">Absorbed Stellar Energy</span>
            <span class="gp-tk-kpi-value">${escapeHtml(fmtGalapySci(s.l_abs_total_lsun, 3))} L\u2609</span>
            <span class="gp-tk-subtitle">BC: ${escapeHtml(fmtGalapySci(s.l_abs_bc_lsun, 2))}\u2003ISM: ${escapeHtml(fmtGalapySci(s.l_abs_ism_lsun, 2))} (${escapeHtml(fmtGalapyFinite(s.absorbed_fraction * 100, 1))}% abs)</span>
          </div>
          <div class="gp-tk-eb-card">
            <span class="gp-tk-kpi-label">Re-Emitted Dust + PAH Energy</span>
            <span class="gp-tk-kpi-value">${escapeHtml(fmtGalapySci(s.l_ir_total_lsun, 3))} L\u2609</span>
            <span class="gp-tk-subtitle">Warm MBB: ${escapeHtml(fmtGalapySci(s.l_dust_bc_lsun, 2))}\u2003Cold MBB: ${escapeHtml(fmtGalapySci(s.l_dust_ism_lsun, 2))}\u2003PAH: ${escapeHtml(fmtGalapySci(s.l_pah_lsun, 2))}</span>
          </div>
          <div class="gp-tk-eb-card">
            <span class="gp-tk-kpi-label">Energy Balance Conservation</span>
            <span class="gp-tk-kpi-value">L_IR / L_abs = ${escapeHtml(fmtGalapyFinite(s.energy_balance_ratio, 6))}</span>
            <span class="gp-tk-subtitle">T_BC,eff = ${escapeHtml(fmtGalapyFinite(s.t_dust_bc_eff_k, 1))} K\u2003T_ISM,eff = ${escapeHtml(fmtGalapyFinite(s.t_dust_ism_eff_k, 1))} K\u2003MW Age = ${escapeHtml(fmtGalapyFinite(s.mass_weighted_age_gyr, 2))} Gyr</span>
          </div>
        </div>
        <div class="gp-tk-canvas-box"><canvas role="img" class="gp-tk-canvas" data-canvas="sfh" data-cursor="crosshair" aria-label="Galapy star formation history plot"></canvas></div>
      `;
      const canvas = panel.querySelector<HTMLCanvasElement>('[data-canvas="sfh"]');
      const box = panel.querySelector<HTMLElement>('.gp-tk-canvas-box');
      if (canvas && box) {
        const draw = () => this.drawSfhCanvas(canvas, box);
        draw();
        this.resizeObserver = observeElementResize(box, draw);
      }
      return;
    }

    if (this.activeTab === 'photometry') {
      const rows = this.result.photometry
        .map(
          (b) => `
          <tr>
            <td><strong>${escapeHtml(b.band)}</strong></td>
            <td>${escapeHtml(b.facility)}</td>
            <td>${escapeHtml(b.regime)}</td>
            <td>${escapeHtml(b.lambda_eff_um >= 1000 ? fmtGalapyFinite(b.lambda_eff_um, 0) : fmtGalapyFinite(b.lambda_eff_um, 3))}</td>
            <td>${escapeHtml(fmtGalapySci(b.fnu_mjy, 3))}</td>
            <td>${escapeHtml(fmtGalapyFinite(b.ab_mag, 2))}</td>
            <td>${escapeHtml(b.dominant_component)}</td>
          </tr>
        `,
        )
        .join('');
      panel.innerHTML = `
        <div class="gp-tk-table-wrap">
          <table class="gp-tk-table">
            <thead>
              <tr>
                <th>Band</th>
                <th>Facility</th>
                <th>Regime</th>
                <th>&lambda;_eff (&mu;m)</th>
                <th>F_&nu; (mJy)</th>
                <th>AB mag</th>
                <th>Dominant Component</th>
              </tr>
            </thead>
            <tbody>${rows}</tbody>
          </table>
        </div>
      `;
      return;
    }

    panel.innerHTML = `
      <h3 class="gp-tk-section-title">Canonical Python Reproduction Script (run_galapy.py)</h3>
      <pre class="gp-tk-code">${escapeHtml(this.result.run_galapy_py)}</pre>
      <h3 class="gp-tk-section-title">BibTeX Citations</h3>
      <pre class="gp-tk-code">${escapeHtml(this.result.bibtex)}</pre>
    `;
  }

  private drawSedCanvas(canvas: HTMLCanvasElement, box: HTMLElement): void {
    if (!this.result) return;
    const isLight = document.documentElement.getAttribute('data-theme') === 'light';
    const setup = prepareHiDpiCanvas(canvas, {
      fallbackW: Math.max(320, box.clientWidth),
      fallbackH: Math.max(320, box.clientHeight),
    });
    if (!setup) return;
    const { ctx, w, h } = setup;

    const pad = { left: 66, right: 24, top: 34, bottom: 48 };
    const pw = w - pad.left - pad.right;
    const ph = h - pad.top - pad.bottom;

    ctx.fillStyle = isLight ? '#ffffff' : '#070d18';
    ctx.fillRect(0, 0, w, h);

    const sed = this.result.sed;
    const useObs = this.sedMode === 'fnu_obs';

    const xVals = sed.map((p) => Math.log10(Math.max(1e-3, useObs ? p.lambda_obs_um : p.lambda_rest_um)));
    const yTotal = sed.map((p) => (useObs ? p.fnu_total_mjy : p.nu_lnu_total_lsun));
    const maxYVal = Math.max(...yTotal, 1e-12);
    const yMax = Math.ceil(Math.log10(maxYVal) + 0.5);
    const yMin = yMax - 7.0;
    const xMin = Math.floor(Math.min(...xVals) * 2) / 2;
    const xMax = Math.ceil(Math.max(...xVals) * 2) / 2;

    const toX = (lx: number) => pad.left + ((lx - xMin) / Math.max(1e-6, xMax - xMin)) * pw;
    const toY = (ly: number) => pad.top + ((yMax - ly) / Math.max(1e-6, yMax - yMin)) * ph;

    // Regime bands
    const regimes: Array<[number, number, string]> = [
      [-1.0, -0.45, 'UV'],
      [-0.45, 0.0, 'Opt'],
      [0.0, 0.5, 'NIR'],
      [0.5, 1.5, 'MIR/PAH'],
      [1.5, 2.5, 'FIR'],
      [2.5, 3.5, 'Sub-mm'],
      [3.5, 6.0, 'Radio'],
    ];
    ctx.font = `600 10px ${UI_SANS}`;
    ctx.textAlign = 'center';
    regimes.forEach(([a, b, label], idx) => {
      const xa = Math.max(pad.left, toX(a));
      const xb = Math.min(pad.left + pw, toX(b));
      if (xb <= xa) return;
      ctx.fillStyle = isLight
        ? idx % 2 === 0
          ? 'rgba(15, 23, 42, 0.03)'
          : 'rgba(2, 132, 199, 0.03)'
        : idx % 2 === 0
          ? 'rgba(148, 163, 184, 0.04)'
          : 'rgba(56, 189, 248, 0.04)';
      ctx.fillRect(xa, pad.top, xb - xa, ph);
      if (xb - xa > 34) {
        ctx.fillStyle = isLight ? '#475569' : '#94a3b8';
        ctx.fillText(label, 0.5 * (xa + xb), pad.top + 13);
      }
    });

    // Grid lines
    ctx.strokeStyle = isLight ? 'rgba(15, 23, 42, 0.10)' : 'rgba(148, 163, 184, 0.14)';
    ctx.lineWidth = 1;
    ctx.font = `11px ${UI_MONO}`;
    ctx.fillStyle = isLight ? '#334155' : '#94a3b8';

    const formatPow10 = (exp: number): string => {
      const supMap: Record<string, string> = {
        '-': '\u207b',
        '0': '\u2070',
        '1': '\u00b9',
        '2': '\u00b2',
        '3': '\u00b3',
        '4': '\u2074',
        '5': '\u2075',
        '6': '\u2076',
        '7': '\u2077',
        '8': '\u2078',
        '9': '\u2079',
      };
      const sup = String(exp)
        .split('')
        .map((c) => supMap[c] ?? c)
        .join('');
      return `10${sup}`;
    };

    for (let gx = Math.ceil(xMin); gx <= Math.floor(xMax); gx++) {
      const px = toX(gx);
      ctx.beginPath();
      ctx.moveTo(px, pad.top);
      ctx.lineTo(px, pad.top + ph);
      ctx.stroke();
      ctx.textAlign = 'center';
      ctx.fillText(formatPow10(gx), px, pad.top + ph + 16);
    }
    for (let gy = Math.ceil(yMin); gy <= Math.floor(yMax); gy++) {
      const py = toY(gy);
      ctx.beginPath();
      ctx.moveTo(pad.left, py);
      ctx.lineTo(pad.left + pw, py);
      ctx.stroke();
      ctx.textAlign = 'right';
      ctx.fillText(`${gy}`, pad.left - 8, py + 4);
    }

    // Plot helper
    const drawCurve = (
      extractor: (p: GalapySedPoint) => number,
      color: string,
      width: number,
      dash: number[] = [],
    ) => {
      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.setLineDash(dash);
      ctx.beginPath();
      let started = false;
      for (let i = 0; i < sed.length; i++) {
        const yRaw = extractor(sed[i]);
        if (!Number.isFinite(yRaw) || yRaw <= 0) {
          started = false;
          continue;
        }
        const ly = Math.log10(yRaw);
        if (ly < yMin - 0.3) {
          started = false;
          continue;
        }
        const px = toX(xVals[i]);
        const py = toY(Math.max(yMin, Math.min(yMax, ly)));
        if (!started) {
          ctx.moveTo(px, py);
          started = true;
        } else {
          ctx.lineTo(px, py);
        }
      }
      ctx.stroke();
      ctx.restore();
    };

    drawCurve(
      (p) => (useObs ? p.fnu_stellar_unatt_mjy : p.nu_lnu_stellar_unatt_lsun),
      isLight ? '#0284c7' : '#38bdf8',
      1.3,
      [5, 4],
    );
    drawCurve(
      (p) => (useObs ? p.fnu_stellar_att_mjy : p.nu_lnu_stellar_att_lsun),
      isLight ? '#0369a1' : '#22d3ee',
      1.8,
    );
    drawCurve(
      (p) => (useObs ? p.fnu_dust_bc_mjy + p.fnu_dust_ism_mjy + p.fnu_pah_mjy : p.nu_lnu_dust_total_lsun),
      isLight ? '#d97706' : '#fb923c',
      1.9,
    );
    if (this.req.include_radio) {
      drawCurve(
        (p) => (useObs ? p.fnu_radio_ff_mjy + p.fnu_radio_sync_mjy : p.nu_lnu_radio_total_lsun),
        isLight ? '#9333ea' : '#c084fc',
        1.7,
      );
    }
    drawCurve(
      (p) => (useObs ? p.fnu_total_mjy : p.nu_lnu_total_lsun),
      isLight ? '#0f172a' : '#f8fafc',
      2.3,
    );

    // Overlay broadband photometry markers in observed mode
    if (useObs) {
      ctx.fillStyle = isLight ? '#e11d48' : '#fb7185';
      for (const b of this.result.photometry) {
        if (b.fnu_mjy <= 0) continue;
        const lx = Math.log10(b.lambda_eff_um);
        const ly = Math.log10(b.fnu_mjy);
        if (lx < xMin || lx > xMax || ly < yMin || ly > yMax) continue;
        ctx.beginPath();
        ctx.arc(toX(lx), toY(ly), 3.3, 0, Math.PI * 2);
        ctx.fill();
      }
      if (this.uploadedPoints && this.uploadedPoints.length > 0) {
        ctx.fillStyle = isLight ? '#059669' : '#34d399';
        for (const up of this.uploadedPoints) {
          const fMjy = up.flux_ujy * 1e-3;
          if (fMjy <= 0) continue;
          const lx = Math.log10(up.wave_um);
          const ly = Math.log10(fMjy);
          if (lx < xMin || lx > xMax || ly < yMin || ly > yMax) continue;
          ctx.fillRect(toX(lx) - 3, toY(ly) - 3, 6, 6);
        }
      }
    }

    // Axes border
    ctx.strokeStyle = isLight ? '#334155' : '#64748b';
    ctx.lineWidth = 1.2;
    ctx.strokeRect(pad.left, pad.top, pw, ph);

    // Axis titles (Unicode, zero raw LaTeX)
    ctx.fillStyle = isLight ? '#0f172a' : '#e2e8f0';
    ctx.font = `600 12px ${UI_SANS}`;
    ctx.textAlign = 'center';
    ctx.fillText(
      useObs ? 'Observed Wavelength \u03bb_obs (\u03bcm)' : 'Rest-Frame Wavelength \u03bb_rest (\u03bcm)',
      pad.left + pw / 2,
      h - 12,
    );
    ctx.save();
    ctx.translate(18, pad.top + ph / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.fillText(
      useObs ? 'log\u2081\u2080 F_\u03bd (mJy)' : 'log\u2081\u2080 \u03bdL_\u03bd (L\u2609)',
      0,
      0,
    );
    ctx.restore();

    // Legend
    const legendItems: Array<[string, string]> = [
      ['Total SED', isLight ? '#0f172a' : '#f8fafc'],
      ['Stellar (Unatt)', isLight ? '#0284c7' : '#38bdf8'],
      ['Stellar (Att)', isLight ? '#0369a1' : '#22d3ee'],
      ['Dust MBB + PAH', isLight ? '#d97706' : '#fb923c'],
      ['Radio (FF+Sync)', isLight ? '#9333ea' : '#c084fc'],
    ];
    let lx = pad.left + 8;
    ctx.font = `600 11px ${UI_SANS}`;
    ctx.textAlign = 'left';
    for (const [label, color] of legendItems) {
      ctx.fillStyle = color;
      ctx.fillRect(lx, 12, 12, 3);
      ctx.fillStyle = isLight ? '#1e293b' : '#cbd5e1';
      ctx.fillText(label, lx + 16, 17);
      lx += ctx.measureText(label).width + 32;
    }
  }

  private drawSfhCanvas(canvas: HTMLCanvasElement, box: HTMLElement): void {
    if (!this.result) return;
    const isLight = document.documentElement.getAttribute('data-theme') === 'light';
    const setup = prepareHiDpiCanvas(canvas, {
      fallbackW: Math.max(320, box.clientWidth),
      fallbackH: Math.max(260, box.clientHeight),
    });
    if (!setup) return;
    const { ctx, w, h } = setup;

    const pad = { left: 66, right: 24, top: 28, bottom: 44 };
    const pw = w - pad.left - pad.right;
    const ph = h - pad.top - pad.bottom;

    ctx.fillStyle = isLight ? '#ffffff' : '#070d18';
    ctx.fillRect(0, 0, w, h);

    const pts = this.result.sfh_curve;
    const maxT = Math.max(...pts.map((p) => p.age_gyr), 0.1);
    const maxSfr = Math.max(...pts.map((p) => p.sfr_msun_yr), 1.0) * 1.12;
    const toX = (t: number) => pad.left + (t / maxT) * pw;
    const toY = (sfr: number) => pad.top + (1 - sfr / maxSfr) * ph;

    // Shade recent birth-cloud escape window [age - t_esc, age]
    const tEscGyr = this.req.t_esc_myr * 1e-3;
    const xStart = toX(Math.max(0, maxT - tEscGyr));
    ctx.fillStyle = isLight ? 'rgba(217, 119, 6, 0.14)' : 'rgba(251, 146, 60, 0.18)';
    ctx.fillRect(xStart, pad.top, pad.left + pw - xStart, ph);

    // Fill under SFH curve
    ctx.beginPath();
    ctx.moveTo(toX(pts[0].age_gyr), pad.top + ph);
    for (const p of pts) {
      ctx.lineTo(toX(p.age_gyr), toY(p.sfr_msun_yr));
    }
    ctx.lineTo(toX(pts[pts.length - 1].age_gyr), pad.top + ph);
    ctx.closePath();
    ctx.fillStyle = isLight ? 'rgba(2, 132, 199, 0.16)' : 'rgba(56, 189, 248, 0.18)';
    ctx.fill();

    // Stroke SFH curve
    ctx.beginPath();
    pts.forEach((p, idx) => {
      const px = toX(p.age_gyr);
      const py = toY(p.sfr_msun_yr);
      if (idx === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.strokeStyle = isLight ? '#0284c7' : '#38bdf8';
    ctx.lineWidth = 2.2;
    ctx.stroke();

    ctx.strokeStyle = isLight ? '#334155' : '#64748b';
    ctx.lineWidth = 1.2;
    ctx.strokeRect(pad.left, pad.top, pw, ph);

    ctx.fillStyle = isLight ? '#0f172a' : '#e2e8f0';
    ctx.font = `600 12px ${UI_SANS}`;
    ctx.textAlign = 'center';
    ctx.fillText('Time Since Star-Formation Onset (Gyr)', pad.left + pw / 2, h - 10);
    ctx.save();
    ctx.translate(18, pad.top + ph / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.fillText('SFR (M\u2609 / yr)', 0, 0);
    ctx.restore();
  }

  private exportCsv(): void {
    if (!this.result) return;
    exportToolkitCsv(
      `galapy_${this.result.preset_id}_photometry.csv`,
      ['band', 'facility', 'regime', 'lambda_eff_um', 'fnu_mjy', 'ab_mag', 'dominant_component'],
      this.result.photometry.map((b) => [
        b.band,
        b.facility,
        b.regime,
        b.lambda_eff_um,
        b.fnu_mjy,
        b.ab_mag,
        b.dominant_component,
      ]),
    );
  }

  private exportJson(): void {
    if (!this.result) return;
    const prov = this.currentProvenance();
    exportToolkitJson(
      `galapy_${this.result.preset_id}_sed.json`,
      {
        toolkit: 'galapy',
        engine_mode: prov.mode,
        engine_label: prov.badgeText,
        env_group: null,
        upstream_version: this.upstreamResult?.engine_version ?? this.bridgeStatus?.python_galapy_version ?? null,
        uploaded_file: this.uploadedDataset?.filename ?? null,
        uploaded_rows: this.uploadedDataset?.rowCount ?? 0,
      },
      this.req,
      {
        analytical_preview: this.result,
        upstream: this.upstreamResult,
      },
    );
  }

  private exportPython(): void {
    if (!this.result) return;
    const blob = new Blob([this.result.run_galapy_py], { type: 'text/x-python;charset=utf-8' });
    triggerBlobDownload(blob, 'run_galapy.py');
  }
}
