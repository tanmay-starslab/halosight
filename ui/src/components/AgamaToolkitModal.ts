import { API_BASE } from '../api/client';
import { getToolkitGlassIcon } from '../icons/toolkitGlassIcons';
import { escapeCsvCell, triggerBlobDownload } from '../lib/exportUtils';
import { workspaceRouter } from '../state/workspaceRouter';
import { observeElementResize, prepareHiDpiCanvas } from '../utils/canvasHiDpi';
import { drawMathText, formatSciUnicode } from '../utils/mathFormat';
import { UI_MONO, UI_SANS } from '../utils/typography';
import { uisfx } from '../utils/uisfx';

import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { consumeEscapeEvent } from '../lib/modalOverlayGuard';
import { bindRovingTablist, syncRovingTablistState } from '../lib/rovingTablist';
import { LabView } from './LabView';
import { renderSkeletonCardStack } from '../lib/skeletonMarkup';
import {
  TOOLKIT_UPLOAD_ACCEPT,
  exportToolkitJson,
  exportToolkitScript,
  extractNumericPairs,
  formatEngineProvenance,
  parseUploadedToolkitFile,
  triggerToolkitEnvInstall,
  type EngineProvenanceMode,
  type UploadedToolkitDataset,
} from '../lib/toolkitRealTools';
export type AgamaDfKind = 'quasi_isothermal' | 'double_power_law';
export type AgamaTabId = 'actions' | 'rotation' | 'ellipsoid' | 'convergence' | 'lab';

export const AGAMA_UPLOAD_ACCEPT = TOOLKIT_UPLOAD_ACCEPT
  .split(',')
  .filter((ext) => ext !== '.hdf5' && ext !== '.h5')
  .join(',');

/**
 * Convert Agama's NFW scale mass `M_h = 4 pi rho_0 r_s^3` to virial mass `M_vir = M_h * f(c)`
 * where `f(c) = ln(1 + c) - c / (1 + c)`, matching `upstream_dynamics_worker.py`'s NFW convention.
 */
export function convertNfwScaleMassToVirial(haloScaleMassMsun: number, concentration = 12.0): number {
  const c = Math.max(concentration, 1.5);
  const fc = Math.log(1 + c) - c / (1 + c);
  return haloScaleMassMsun * fc;
}

export interface AgamaUpstreamActionTuple {
  label?: string;
  j_r_kpc_kms?: number;
  j_z_kpc_kms?: number;
  l_z_kpc_kms?: number;
  omega_r_kms_kpc?: number;
  omega_z_kms_kpc?: number;
  omega_phi_kms_kpc?: number;
  energy_kms2?: number;
}

export interface AgamaUpstreamOrbit {
  label?: string;
  r_peri_kpc?: number;
  r_apo_kpc?: number;
  z_max_kpc?: number;
  eccentricity?: number;
  x_kpc?: number[];
  y_kpc?: number[];
  z_kpc?: number[];
  vx_kms?: number[];
  vy_kms?: number[];
  vz_kms?: number[];
}

export interface AgamaUpstreamProfilePoint {
  r_kpc?: number;
  v_circ_kms?: number;
  phi_kms2?: number;
}

export interface AgamaUpstreamRunResponse {
  engine_mode?: string;
  engine_used?: string;
  engine_label?: string;
  upstream_version?: string | null;
  fallback_reason?: string | null;
  potential_profile?: AgamaUpstreamProfilePoint[];
  orbits?: AgamaUpstreamOrbit[];
  actions?: AgamaUpstreamActionTuple[];
  summary?: {
    v_circ_solar_kms?: number;
    n_orbits?: number;
    max_energy_drift_rel?: number;
    median_lz_kpc_kms?: number;
    median_jr_kpc_kms?: number;
  };
  reproducible_script?: string;
  bibtex?: string;
  error?: string;
}

export interface AgamaToolkitRequest {
  preset_id: string;
  df_kind: AgamaDfKind;
  bulge_mass_msun: number;
  bulge_scale_kpc: number;
  disk_mass_msun: number;
  disk_scale_r_kpc: number;
  disk_scale_z_kpc: number;
  halo_mass_msun: number;
  halo_scale_kpc: number;
  sigma_r0_kms: number;
  sigma_z0_kms: number;
  r_sigma_kpc: number;
  dpl_slope_in: number;
  dpl_slope_out: number;
  dpl_j0_kpc_kms: number;
  r_min_kpc: number;
  r_max_kpc: number;
  n_iterations: number;
  n_radial: number;
  n_particles: number;
  seed: number;
}

export interface AgamaRadialPoint {
  r_kpc: number;
  v_circ_total_kms: number;
  v_circ_bulge_kms: number;
  v_circ_disk_kms: number;
  v_circ_halo_kms: number;
  v_mean_phi_kms: number;
  sigma_r_kms: number;
  sigma_phi_kms: number;
  sigma_z_kms: number;
  sigma_z_over_sigma_r: number;
  beta_anisotropy: number;
  rho_total_msun_kpc3: number;
  sigma_surf_msun_kpc2: number;
  phi_kms2: number;
  omega_kms_kpc: number;
  kappa_kms_kpc: number;
  nu_kms_kpc: number;
}

export interface AgamaIterationRecord {
  iteration: number;
  max_rel_potential_change: number;
  max_rel_density_change: number;
  total_mass_msun: number;
  v_circ_solar_kms: number;
  virial_ratio_2t_over_w: number;
}

export interface AgamaMockStar {
  id: number;
  component: string;
  r_kpc: number;
  z_kpc: number;
  phi_rad: number;
  v_r_kms: number;
  v_phi_kms: number;
  v_z_kms: number;
  j_r_kpc_kms: number;
  j_z_kpc_kms: number;
  j_phi_kpc_kms: number;
  omega_r_kms_kpc: number;
  omega_z_kms_kpc: number;
  omega_phi_kms_kpc: number;
  energy_kms2: number;
  r_peri_kpc: number;
  r_apo_kpc: number;
  z_max_kpc: number;
  eccentricity: number;
  log10_f_j: number;
}

export interface AgamaModelSummary {
  total_baryonic_mass_msun: number;
  total_model_mass_msun: number;
  v_circ_solar_kms: number;
  v_max_kms: number;
  r_vmax_kpc: number;
  sigma_r_solar_kms: number;
  sigma_phi_solar_kms: number;
  sigma_z_solar_kms: number;
  median_j_r_kpc_kms: number;
  median_j_z_kpc_kms: number;
  median_j_phi_kpc_kms: number;
  mean_eccentricity: number;
  staeckel_delta_solar_kpc: number;
  converged: boolean;
  final_rel_potential_change: number;
  virial_ratio_2t_over_w: number;
}

export interface AgamaPreset {
  id: string;
  name: string;
  summary: string;
  request: AgamaToolkitRequest;
}

export interface AgamaBridgeStatus {
  native_engine: string;
  native_available: boolean;
  python_version: string | null;
  agama_available: boolean;
  agama_version: string | null;
  numpy_available: boolean;
  numpy_version: string | null;
  scipy_available: boolean;
  scipy_version: string | null;
  external_bridge_ready: boolean;
  install_command: string;
}

export interface AgamaToolkitResponse {
  preset_id: string;
  df_kind: AgamaDfKind;
  bulge_mass_msun: number;
  bulge_scale_kpc: number;
  disk_mass_msun: number;
  disk_scale_r_kpc: number;
  disk_scale_z_kpc: number;
  halo_mass_msun: number;
  halo_scale_kpc: number;
  n_iterations: number;
  n_particles: number;
  seed: number;
  summary: AgamaModelSummary;
  radial_profile: AgamaRadialPoint[];
  iterations: AgamaIterationRecord[];
  particles: AgamaMockStar[];
  run_agama_py: string;
  bibtex: string;
  presets: AgamaPreset[];
  elapsed_ms: number;
}

export const AGAMA_PRESET_IDS = [
  'mw_mcmillan_qiso',
  'mw_stellar_halo_dpl',
  'thick_disk_warm',
  'compact_elliptical_dpl',
] as const;

export type AgamaPresetId = (typeof AGAMA_PRESET_IDS)[number];

export const AGAMA_PRESET_REQUESTS: Readonly<Record<AgamaPresetId, AgamaToolkitRequest>> = {
  mw_mcmillan_qiso: {
    preset_id: 'mw_mcmillan_qiso',
    df_kind: 'quasi_isothermal',
    bulge_mass_msun: 9.0e9,
    bulge_scale_kpc: 0.7,
    disk_mass_msun: 5.5e10,
    disk_scale_r_kpc: 3.0,
    disk_scale_z_kpc: 0.35,
    halo_mass_msun: 1.1e12,
    halo_scale_kpc: 18.0,
    sigma_r0_kms: 95.0,
    sigma_z0_kms: 55.0,
    r_sigma_kpc: 7.5,
    dpl_slope_in: 1.4,
    dpl_slope_out: 4.2,
    dpl_j0_kpc_kms: 1500.0,
    r_min_kpc: 0.5,
    r_max_kpc: 30.0,
    n_iterations: 6,
    n_radial: 56,
    n_particles: 480,
    seed: 42,
  },
  mw_stellar_halo_dpl: {
    preset_id: 'mw_stellar_halo_dpl',
    df_kind: 'double_power_law',
    bulge_mass_msun: 1.1e10,
    bulge_scale_kpc: 0.85,
    disk_mass_msun: 4.8e10,
    disk_scale_r_kpc: 3.1,
    disk_scale_z_kpc: 0.4,
    halo_mass_msun: 1.2e12,
    halo_scale_kpc: 19.0,
    sigma_r0_kms: 115.0,
    sigma_z0_kms: 95.0,
    r_sigma_kpc: 10.0,
    dpl_slope_in: 1.5,
    dpl_slope_out: 4.5,
    dpl_j0_kpc_kms: 1800.0,
    r_min_kpc: 0.5,
    r_max_kpc: 45.0,
    n_iterations: 6,
    n_radial: 56,
    n_particles: 480,
    seed: 101,
  },
  thick_disk_warm: {
    preset_id: 'thick_disk_warm',
    df_kind: 'quasi_isothermal',
    bulge_mass_msun: 1.4e10,
    bulge_scale_kpc: 1.0,
    disk_mass_msun: 6.8e10,
    disk_scale_r_kpc: 3.6,
    disk_scale_z_kpc: 0.95,
    halo_mass_msun: 1.4e12,
    halo_scale_kpc: 22.0,
    sigma_r0_kms: 145.0,
    sigma_z0_kms: 105.0,
    r_sigma_kpc: 8.5,
    dpl_slope_in: 1.3,
    dpl_slope_out: 4.0,
    dpl_j0_kpc_kms: 2000.0,
    r_min_kpc: 0.5,
    r_max_kpc: 32.0,
    n_iterations: 6,
    n_radial: 56,
    n_particles: 480,
    seed: 77,
  },
  compact_elliptical_dpl: {
    preset_id: 'compact_elliptical_dpl',
    df_kind: 'double_power_law',
    bulge_mass_msun: 8.5e10,
    bulge_scale_kpc: 2.4,
    disk_mass_msun: 8.0e9,
    disk_scale_r_kpc: 2.2,
    disk_scale_z_kpc: 0.5,
    halo_mass_msun: 1.8e12,
    halo_scale_kpc: 24.0,
    sigma_r0_kms: 190.0,
    sigma_z0_kms: 165.0,
    r_sigma_kpc: 12.0,
    dpl_slope_in: 1.8,
    dpl_slope_out: 4.8,
    dpl_j0_kpc_kms: 2600.0,
    r_min_kpc: 0.4,
    r_max_kpc: 35.0,
    n_iterations: 6,
    n_radial: 56,
    n_particles: 480,
    seed: 2025,
  },
};

export function resolveAgamaPresetRequest(presetId: string): AgamaToolkitRequest | null {
  if (AGAMA_PRESET_IDS.includes(presetId as AgamaPresetId)) {
    return { ...AGAMA_PRESET_REQUESTS[presetId as AgamaPresetId] };
  }
  return null;
}

export function defaultAgamaRequest(): AgamaToolkitRequest {
  return { ...AGAMA_PRESET_REQUESTS.mw_mcmillan_qiso };
}

function fmtAgamaCsvNum(v: number, decimals: number): string {
  return Number.isFinite(v) ? v.toFixed(decimals) : '';
}

export function formatAgamaStarsCsv(particles: readonly AgamaMockStar[]): string {
  const lines = [
    'id,component,r_kpc,z_kpc,phi_rad,v_r_kms,v_phi_kms,v_z_kms,j_r_kpc_kms,j_z_kpc_kms,j_phi_kpc_kms,r_peri_kpc,r_apo_kpc,z_max_kpc,eccentricity,log10_f_j',
  ];
  for (const s of particles) {
    lines.push(
      [
        escapeCsvCell(s.id),
        escapeCsvCell(s.component),
        fmtAgamaCsvNum(s.r_kpc, 5),
        fmtAgamaCsvNum(s.z_kpc, 5),
        fmtAgamaCsvNum(s.phi_rad, 5),
        fmtAgamaCsvNum(s.v_r_kms, 3),
        fmtAgamaCsvNum(s.v_phi_kms, 3),
        fmtAgamaCsvNum(s.v_z_kms, 3),
        fmtAgamaCsvNum(s.j_r_kpc_kms, 3),
        fmtAgamaCsvNum(s.j_z_kpc_kms, 3),
        fmtAgamaCsvNum(s.j_phi_kpc_kms, 3),
        fmtAgamaCsvNum(s.r_peri_kpc, 4),
        fmtAgamaCsvNum(s.r_apo_kpc, 4),
        fmtAgamaCsvNum(s.z_max_kpc, 4),
        fmtAgamaCsvNum(s.eccentricity, 4),
        fmtAgamaCsvNum(s.log10_f_j, 4),
      ].join(','),
    );
  }
  return lines.join('\n') + '\n';
}

export function formatAgamaProfileCsv(profile: readonly AgamaRadialPoint[]): string {
  const lines = [
    'r_kpc,v_circ_total_kms,v_circ_bulge_kms,v_circ_disk_kms,v_circ_halo_kms,v_mean_phi_kms,sigma_r_kms,sigma_phi_kms,sigma_z_kms,sigma_z_over_sigma_r,beta_anisotropy,phi_kms2',
  ];
  for (const p of profile) {
    lines.push(
      [
        fmtAgamaCsvNum(p.r_kpc, 5),
        fmtAgamaCsvNum(p.v_circ_total_kms, 3),
        fmtAgamaCsvNum(p.v_circ_bulge_kms, 3),
        fmtAgamaCsvNum(p.v_circ_disk_kms, 3),
        fmtAgamaCsvNum(p.v_circ_halo_kms, 3),
        fmtAgamaCsvNum(p.v_mean_phi_kms, 3),
        fmtAgamaCsvNum(p.sigma_r_kms, 3),
        fmtAgamaCsvNum(p.sigma_phi_kms, 3),
        fmtAgamaCsvNum(p.sigma_z_kms, 3),
        fmtAgamaCsvNum(p.sigma_z_over_sigma_r, 4),
        fmtAgamaCsvNum(p.beta_anisotropy, 4),
        fmtAgamaCsvNum(p.phi_kms2, 2),
      ].join(','),
    );
  }
  return lines.join('\n') + '\n';
}

const STYLE_ID = 'hs-agama-toolkit-styles';

function ensureStyles(): void {
  if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `
.hs-agama-backdrop {
  position: fixed;
  inset: 0;
  z-index: var(--z-modal);
  background: rgba(6, 10, 22, 0.72);
  backdrop-filter: blur(8px);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 18px;
  font-family: var(--font-sans);
}
.hs-agama-backdrop[hidden] { display: none !important; }
.hs-agama-backdrop.is-popout {
  padding: 0;
  background: var(--bg-canvas, #0b1020);
}
.hs-agama-modal {
  width: min(1240px, 96vw);
  height: min(860px, 92vh);
  background: var(--bg-elevated, #10172b);
  color: var(--text-primary, #f1f5f9);
  border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.28));
  border-radius: 16px;
  box-shadow: 0 24px 64px rgba(0, 0, 0, 0.5);
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.hs-agama-backdrop.is-popout .hs-agama-modal {
  width: 100vw;
  height: var(--vh, 100vh);
  border-radius: 0;
  border: none;
}
.hs-agama-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 14px 18px;
  border-bottom: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.22));
  background: var(--bg-surface, rgba(15, 23, 42, 0.85));
}
.hs-agama-title-wrap {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
}
.hs-agama-title {
  margin: 0;
  font-size: 16px;
  font-weight: 700;
  color: var(--text-primary, #f8fafc);
  letter-spacing: -0.01em;
}
.hs-agama-subtitle {
  margin: 2px 0 0;
  font-size: 12px;
  color: var(--text-secondary, #cbd5e1);
}
.hs-agama-header-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.hs-agama-badge {
  font-family: var(--font-mono);
  font-size: 11px;
  padding: 4px 10px;
  border-radius: 999px;
  border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.35));
  background: var(--bg-canvas, rgba(15, 23, 42, 0.6));
  color: var(--text-primary, #e2e8f0);
}
.hs-agama-btn {
  min-height: 24px;
  min-width: 24px;
  font-family: var(--font-sans);
  font-size: 12px;
  font-weight: 600;
  padding: 6px 12px;
  border-radius: 8px;
  border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.35));
  background: var(--bg-surface, #1e293b);
  color: var(--text-primary, #f8fafc);
  cursor: pointer;
}
.hs-agama-btn:hover {
  border-color: var(--accent, #38bdf8);
}
.hs-agama-btn-primary {
  background: #0369a1;
  border-color: #0369a1;
  color: #ffffff;
}
.hs-agama-btn-primary:hover {
  background: #075985;
  border-color: #075985;
}
.hs-agama-body {
  display: grid;
  grid-template-columns: 310px 1fr;
  flex: 1;
  min-height: 0;
}
.hs-agama-body.hs-agama-body-lab {
  grid-template-columns: 1fr;
}
.hs-agama-body.hs-agama-body-lab .hs-agama-sidebar,
.hs-agama-body.hs-agama-body-lab .hs-agama-footer {
  display: none;
}
.hs-agama-modal.hs-agama-mode-lab [data-slot="bridge-badge"],
.hs-agama-modal.hs-agama-mode-lab [data-action="install-env"],
.hs-agama-modal.hs-agama-mode-lab [data-action="run-upstream"] {
  display: none !important;
}
.hs-agama-tabpanel {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
}
.hs-agama-tabpanel[hidden],
.hs-agama-lab-pane[hidden] {
  display: none;
}
.hs-agama-lab-pane {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  overflow: auto;
}
.hs-agama-sidebar {
  padding: 14px;
  border-right: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.22));
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 10px;
  background: var(--bg-surface, rgba(15, 23, 42, 0.45));
}
.hs-agama-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.hs-agama-field label {
  font-size: 11px;
  font-weight: 600;
  color: var(--text-secondary, #cbd5e1);
  display: flex;
  justify-content: space-between;
}
.hs-agama-field select,
.hs-agama-field input {
  min-height: 24px;
  font-family: var(--font-mono);
  font-size: 12px;
  padding: 6px 8px;
  border-radius: 7px;
  border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.32));
  background: var(--bg-canvas, #0f172a);
  color: var(--text-primary, #f8fafc);
}
.hs-agama-grid2 {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
}
.hs-agama-main {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  padding: 14px 16px;
  gap: 12px;
}
.hs-agama-tabs {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
.hs-agama-tab-list {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}
.hs-agama-tab {
  min-height: 24px;
  min-width: 24px;
  font-family: var(--font-sans);
  font-size: 12px;
  font-weight: 600;
  padding: 6px 12px;
  border-radius: 8px;
  border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.28));
  background: transparent;
  color: var(--text-secondary, #cbd5e1);
  cursor: pointer;
}
.hs-agama-tab[aria-selected="true"] {
  background: #0369a1;
  border-color: #0369a1;
  color: #ffffff;
}
.hs-agama-kpis {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 8px;
}
.hs-agama-kpi {
  padding: 8px 10px;
  border-radius: 10px;
  border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.24));
  background: var(--bg-surface, rgba(15, 23, 42, 0.6));
}
.hs-agama-kpi-label {
  font-size: 11px;
  color: var(--text-secondary, #cbd5e1);
}
.hs-agama-kpi-val {
  margin-top: 2px;
  font-family: var(--font-mono);
  font-size: 13px;
  font-weight: 700;
  color: var(--text-primary, #f8fafc);
}
.hs-agama-canvas-wrap {
  position: relative;
  flex: 1;
  min-height: 300px;
  border-radius: 12px;
  border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.25));
  background: var(--bg-canvas, #0b1020);
  overflow: hidden;
}
.hs-agama-canvas {
  width: 100%;
  height: 100%;
  display: block;
}
.hs-agama-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  font-size: 12px;
  color: var(--text-secondary, #cbd5e1);
}
.hs-agama-export-row {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}
.hs-agama-error {
  padding: 8px 10px;
  border-radius: 8px;
  border: 1px solid #ef4444;
  background: rgba(239, 68, 68, 0.14);
  color: var(--text-primary, #fecaca);
  font-size: 12px;
}
[data-theme="light"] .hs-agama-modal {
  background: var(--bg-elevated, #ffffff);
  color: var(--text-primary, #0f172a);
  border-color: var(--border-subtle, rgba(15, 23, 42, 0.16));
}
[data-theme="light"] .hs-agama-kpi {
  background: var(--bg-surface, #f4f4f0);
  border-color: var(--border-subtle, rgba(15, 23, 42, 0.12));
}
[data-theme="light"] .hs-agama-canvas-wrap {
  background: var(--bg-canvas, #f8fafc);
  border-color: var(--border-subtle, rgba(15, 23, 42, 0.14));
}
[data-theme="light"] .hs-agama-error {
  border-color: rgba(185, 28, 28, 0.4);
  background: rgba(220, 38, 38, 0.08);
  color: #991b1b;
}
@media (prefers-reduced-motion: reduce) {
  .hs-agama-backdrop, .hs-agama-btn, .hs-agama-tab {
    transition: none !important;
    animation: none !important;
  }
}
@media (max-width: 900px) {
  .hs-agama-body { grid-template-columns: 1fr; }
  .hs-agama-sidebar { border-right: none; border-bottom: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.22)); max-height: 260px; }
  .hs-agama-kpis { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
`;
  document.head.appendChild(style);
}

export interface AgamaToolkitModalOptions {
  onNotify?: (title: string, detail?: string) => void;
  onPopOut?: () => void;
}

export class AgamaToolkitModal {
  private _rovingTablistCleanups: Array<() => void> = [];
  private _bindRovingTablists(): void {
    this._unbindRovingTablists();
    if (typeof this.el?.querySelectorAll !== 'function') return;
    this._rovingTablistCleanups = Array.from(
      this.el.querySelectorAll<HTMLElement>('[role="tablist"]'),
    ).map((tl) => bindRovingTablist(tl));
    this.syncTablistState();
  }
  private syncTablistState(): void {
    const tabs = Array.from(this.el.querySelectorAll<HTMLElement>('[role="tab"]'));
    if (tabs.length > 0) {
      syncRovingTablistState(tabs, (t) => t.dataset.tab === this.activeTab);
    }
    const tabpanel = this.el.querySelector<HTMLElement>('#hs-agama-tabpanel');
    if (tabpanel && this.activeTab !== 'lab') {
      tabpanel.setAttribute('aria-labelledby', `hs-agama-tab-${this.activeTab}`);
    }
  }
  private _unbindRovingTablists(): void {
    if (Array.isArray(this._rovingTablistCleanups)) {
      for (const fn of this._rovingTablistCleanups) fn();
    }
    this._rovingTablistCleanups = [];
  }
  readonly el: HTMLElement;
  private focusTrap: ModalFocusTrap | null = null;
  private readonly opts: AgamaToolkitModalOptions;
  private isOpenFlag = false;
  private isPopout = false;
  private activeTab: AgamaTabId = 'actions';
  private labView: LabView | null = null;
  private req: AgamaToolkitRequest = defaultAgamaRequest();
  private result: AgamaToolkitResponse | null = null;
  private bridgeStatus: AgamaBridgeStatus | null = null;
  private activeEngineMode: EngineProvenanceMode = 'analytical_preview';
  private upstreamVersion: string | null = null;
  private upstreamResult: AgamaUpstreamRunResponse | null = null;
  private uploadedDataset: UploadedToolkitDataset | null = null;
  private installBusy = false;
  private abortCtrl: AbortController | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private previousFocus: HTMLElement | null = null;
  private canvasEl: HTMLCanvasElement | null = null;
  private canvasWrapEl: HTMLElement | null = null;
  private statusBadgeEl: HTMLElement | null = null;
  private kpiEls: Record<string, HTMLElement> = {};
  private footerInfoEl: HTMLElement | null = null;
  private errorEl: HTMLElement | null = null;
  private readonly onKeyDown: (e: KeyboardEvent) => void;

  constructor(opts: AgamaToolkitModalOptions = {}) {
    this.opts = opts;
    ensureStyles();
    this.el = document.createElement('div');
    this.el.className = 'hs-agama-backdrop';
    this.el.setAttribute('role', 'dialog');
    this.el.setAttribute('aria-modal', 'true');
    this.el.setAttribute('aria-label', 'Agama Action-Angle Galactic Dynamics');
    this.el.setAttribute('aria-hidden', 'true');
    this.el.hidden = true;

    this.onKeyDown = (e: KeyboardEvent) => {
      if (this.isOpenFlag && !this.isPopout && e.key === 'Escape') {
        consumeEscapeEvent(e);
        e.preventDefault();
        this.close();
      }
    };

    this.buildDom();
  }

  isOpen(): boolean {
    return this.isOpenFlag;
  }

  async open(options?: { preset?: string; popout?: boolean }): Promise<void> {
    this.isPopout = Boolean(options?.popout);
    this.el.classList.toggle('is-popout', this.isPopout);
    if (options?.preset) {
      const resolved = resolveAgamaPresetRequest(options.preset);
      if (resolved) {
        this.req = resolved;
        this.syncControlsFromRequest();
      }
    }
    if (typeof document !== 'undefined') {
      const cur = document.activeElement;
      this.previousFocus =
        cur instanceof HTMLElement &&
        cur !== document.body &&
        cur !== document.documentElement &&
        !this.el.contains(cur)
          ? cur
          : null;
    }
    this.isOpenFlag = true;
    this.el.hidden = false;
    this.el.setAttribute('aria-hidden', 'false');
    (this.focusTrap ??= new ModalFocusTrap(this.el)).activate();
    document.addEventListener('keydown', this.onKeyDown);
    uisfx.play('popover-open');
    this._bindRovingTablists();

    if (this.activeTab === 'lab') {
      this.switchTab('lab');
      this.el.querySelector<HTMLElement>('#hs-agama-tab-lab')?.focus();
    } else {
      const closeBtn = this.el.querySelector<HTMLElement>('[data-action="close"]');
      closeBtn?.focus();
    }

    if (this.canvasWrapEl && !this.resizeObserver) {
      this.resizeObserver = observeElementResize(this.canvasWrapEl, () => {
        this.renderCanvas();
      });
    }

    void this.fetchBridgeStatus();
    await this.runModel();
  }

  close(opts?: { silent?: boolean; restoreFocus?: boolean }): void {
    this._unbindRovingTablists();
    this.disposeLabView();
    const shouldRestoreFocus = opts?.restoreFocus !== false;
    const hadFocusTrap = Boolean(this.focusTrap);
    this.focusTrap?.deactivate({ restoreFocus: shouldRestoreFocus });
    if (!this.isOpenFlag) return;
    this.isOpenFlag = false;
    this.el.hidden = true;
    this.el.setAttribute('aria-hidden', 'true');
    document.removeEventListener('keydown', this.onKeyDown);
    this.abortCtrl?.abort();
    this.abortCtrl = null;
    const prev = this.previousFocus;
    this.previousFocus = null;
    if (
      !hadFocusTrap &&
      shouldRestoreFocus &&
      !opts?.silent &&
      prev &&
      prev !== document.body &&
      prev !== document.documentElement &&
      typeof prev.focus === 'function' &&
      prev.isConnected &&
      !prev.hidden
    ) {
      prev.focus();
    }
    if (!opts?.silent) uisfx.play('popover-close');
  }

  dispose(): void {
    this._unbindRovingTablists();
    this.disposeLabView();
    this.focusTrap?.destroy();
    this.close({ silent: true, restoreFocus: false });
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.el.remove();
  }

  private buildDom(): void {
    const iconSvg = getToolkitGlassIcon('agama', 34);
    this.el.innerHTML = `
      <div class="hs-agama-modal">
        <header class="hs-agama-header">
          <div class="hs-agama-title-wrap">
            ${iconSvg}
            <div>
              <h2 class="hs-agama-title">Agama Action-Angle Dynamics</h2>
              <p class="hs-agama-subtitle">Staeckel-fudge actions (Jᵣ, Jz, Jφ)\u2003DoublePowerLaw &amp; QuasiIsothermal f(J)\u2003Self-consistent bulge + disk + halo</p>
            </div>
          </div>
          <div class="hs-agama-header-actions">
            <span class="hs-agama-badge" data-slot="bridge-badge" data-tooltip="Analytical Preview active; probes optional local Python agama bridge">Analytical Preview</span>
            <button type="button" class="hs-agama-btn" data-cursor="pointer" data-action="install-env" style="display:none;">Install agama</button>
            <button type="button" class="hs-agama-btn" data-cursor="pointer" data-action="run-upstream" style="display:none;">Run Upstream</button>
            <button type="button" class="hs-agama-btn" data-cursor="pointer" data-action="popout" data-tooltip="Open Agama Studio in a dedicated browser window">Pop Out</button>
            <button type="button" class="hs-agama-btn" data-cursor="pointer" data-action="close" aria-label="Close Agama">Close</button>
          </div>
        </header>
        <div class="hs-agama-body">
          <aside class="hs-agama-sidebar" aria-label="Agama model parameters">
            <div class="hs-agama-field">
              <label for="hs-agama-preset">Galaxy Preset</label>
              <select id="hs-agama-preset" data-cursor="pointer" data-field="preset_id">
                <option value="mw_mcmillan_qiso">Milky Way Disk (QuasiIsothermal)</option>
                <option value="mw_stellar_halo_dpl">Milky Way Halo (DoublePowerLaw)</option>
                <option value="thick_disk_warm">Warm Thick-Disk Galaxy (QuasiIsothermal)</option>
                <option value="compact_elliptical_dpl">Compact Elliptical (DoublePowerLaw)</option>
              </select>
            </div>
            <div class="hs-agama-field">
              <label for="hs-agama-df">Distribution Function f(J)</label>
              <select id="hs-agama-df" data-cursor="pointer" data-field="df_kind">
                <option value="quasi_isothermal">QuasiIsothermal (Disk)</option>
                <option value="double_power_law">DoublePowerLaw (Spheroid / Halo)</option>
              </select>
            </div>
            <div class="hs-agama-grid2">
              <div class="hs-agama-field">
                <label for="hs-agama-mb">Bulge Mass (10⁹ M☉)</label>
                <input id="hs-agama-mb" type="number" step="0.5" min="0" max="10000" data-field="bulge_mass_1e9" value="9.0"/>
              </div>
              <div class="hs-agama-field">
                <label for="hs-agama-ab">Bulge a (kpc)</label>
                <input id="hs-agama-ab" type="number" step="0.1" min="0.05" max="50" data-field="bulge_scale_kpc" value="0.7"/>
              </div>
            </div>
            <div class="hs-agama-grid2">
              <div class="hs-agama-field">
                <label for="hs-agama-md">Disk Mass (10¹⁰ M☉)</label>
                <input id="hs-agama-md" type="number" step="0.2" min="0" max="1000" data-field="disk_mass_1e10" value="5.5"/>
              </div>
              <div class="hs-agama-field">
                <label for="hs-agama-rd">Disk R_d (kpc)</label>
                <input id="hs-agama-rd" type="number" step="0.1" min="0.2" max="40" data-field="disk_scale_r_kpc" value="3.0"/>
              </div>
            </div>
            <div class="hs-agama-grid2">
              <div class="hs-agama-field">
                <label for="hs-agama-zd">Disk z_d (kpc)</label>
                <input id="hs-agama-zd" type="number" step="0.05" min="0.02" max="10" data-field="disk_scale_z_kpc" value="0.35"/>
              </div>
              <div class="hs-agama-field">
                <label for="hs-agama-mh">Halo Mass (10¹² M☉)</label>
                <input id="hs-agama-mh" type="number" step="0.1" min="0.00001" max="1000" data-field="halo_mass_1e12" value="1.1"/>
              </div>
            </div>
            <div class="hs-agama-grid2">
              <div class="hs-agama-field">
                <label for="hs-agama-rs">Halo r_s (kpc)</label>
                <input id="hs-agama-rs" type="number" step="0.5" min="0.5" max="500" data-field="halo_scale_kpc" value="18.0"/>
              </div>
              <div class="hs-agama-field">
                <label for="hs-agama-sr0">σ_R0 (km/s)</label>
                <input id="hs-agama-sr0" type="number" step="5" min="5" max="400" data-field="sigma_r0_kms" value="95"/>
              </div>
            </div>
            <div class="hs-agama-grid2">
              <div class="hs-agama-field">
                <label for="hs-agama-sz0">σ_z0 (km/s)</label>
                <input id="hs-agama-sz0" type="number" step="5" min="5" max="350" data-field="sigma_z0_kms" value="55"/>
              </div>
              <div class="hs-agama-field">
                <label for="hs-agama-rsig">Dispersion R_σ (kpc)</label>
                <input id="hs-agama-rsig" type="number" step="0.5" min="0.5" max="50" data-field="r_sigma_kpc" value="7.5"/>
              </div>
            </div>
            <div class="hs-agama-grid2">
              <div class="hs-agama-field">
                <label for="hs-agama-dpl-in">DPL slope_in</label>
                <input id="hs-agama-dpl-in" type="number" step="0.1" min="0" max="2.9" data-field="dpl_slope_in" value="1.4"/>
              </div>
              <div class="hs-agama-field">
                <label for="hs-agama-dpl-out">DPL slope_out</label>
                <input id="hs-agama-dpl-out" type="number" step="0.1" min="3.05" max="8" data-field="dpl_slope_out" value="4.2"/>
              </div>
            </div>
            <div class="hs-agama-grid2">
              <div class="hs-agama-field">
                <label for="hs-agama-dpl-j0">DPL J₀ (kpc km/s)</label>
                <input id="hs-agama-dpl-j0" type="number" step="50" min="10" max="500000" data-field="dpl_j0_kpc_kms" value="1500"/>
              </div>
              <div class="hs-agama-field">
                <label for="hs-agama-iter">Iterations</label>
                <input id="hs-agama-iter" type="number" step="1" min="1" max="15" data-field="n_iterations" value="6"/>
              </div>
            </div>
            <div class="hs-agama-grid2">
              <div class="hs-agama-field">
                <label for="hs-agama-rmin">R_min (kpc)</label>
                <input id="hs-agama-rmin" type="number" step="0.1" min="0.1" max="10" data-field="r_min_kpc" value="0.5"/>
              </div>
              <div class="hs-agama-field">
                <label for="hs-agama-rmax">R_max (kpc)</label>
                <input id="hs-agama-rmax" type="number" step="1" min="2" max="200" data-field="r_max_kpc" value="30"/>
              </div>
            </div>
            <div class="hs-agama-grid2">
              <div class="hs-agama-field">
                <label for="hs-agama-nrad">Radial Bins</label>
                <input id="hs-agama-nrad" type="number" step="4" min="16" max="160" data-field="n_radial" value="56"/>
              </div>
              <div class="hs-agama-field">
                <label for="hs-agama-npart">Mock Stars</label>
                <input id="hs-agama-npart" type="number" step="64" min="64" max="4000" data-field="n_particles" value="480"/>
              </div>
            </div>
            <div class="hs-agama-field">
              <label for="hs-agama-seed">Seed</label>
              <input id="hs-agama-seed" type="number" step="1" min="0" max="999999" data-field="seed" value="42"/>
            </div>
            <div class="hs-agama-field">
              <label for="hs-agama-upload-input">User Phase-Space / Rotation Data</label>
              <input id="hs-agama-upload-input" type="file" accept="${AGAMA_UPLOAD_ACCEPT}" data-ctrl="upload-file" style="display:none;"/>
              <div style="display:flex;gap:6px;">
                <button type="button" class="hs-agama-btn" data-cursor="pointer" data-action="upload-file" style="flex:1;">Upload CSV / FITS / JSON</button>
                <button type="button" class="hs-agama-btn" data-cursor="pointer" data-action="clear-upload" style="display:none;">Clear</button>
              </div>
              <div data-slot="upload-status" style="font-size:11px;color:var(--text-secondary, #cbd5e1);white-space:normal;">No user dataset loaded</div>
            </div>
            <button type="button" class="hs-agama-btn hs-agama-btn-primary" data-cursor="pointer" data-action="run">Solve Self-Consistent Model</button>
            <div class="hs-agama-error" data-slot="error" hidden role="alert" aria-live="assertive"></div>
          </aside>
          <section class="hs-agama-main">
            <div class="hs-agama-tabs">
              <div class="hs-agama-tab-list" role="tablist" aria-label="Agama visualization panels">
                <button type="button" id="hs-agama-tab-actions" class="hs-agama-tab" data-cursor="pointer" role="tab" data-tab="actions" aria-selected="true" aria-controls="hs-agama-tabpanel" tabindex="0">Action Space (Jᵣ, Jφ, Jz)</button>
                <button type="button" id="hs-agama-tab-rotation" class="hs-agama-tab" data-cursor="pointer" role="tab" data-tab="rotation" aria-selected="false" aria-controls="hs-agama-tabpanel" tabindex="-1">Rotation Curve v_c(R)</button>
                <button type="button" id="hs-agama-tab-ellipsoid" class="hs-agama-tab" data-cursor="pointer" role="tab" data-tab="ellipsoid" aria-selected="false" aria-controls="hs-agama-tabpanel" tabindex="-1">Velocity Ellipsoid (σ_R, σ_φ, σ_z)</button>
                <button type="button" id="hs-agama-tab-convergence" class="hs-agama-tab" data-cursor="pointer" role="tab" data-tab="convergence" aria-selected="false" aria-controls="hs-agama-tabpanel" tabindex="-1">Convergence &amp; Meridional (R, z)</button>
                <button type="button" id="hs-agama-tab-lab" class="hs-agama-tab" data-cursor="pointer" role="tab" data-tab="lab" aria-selected="false" aria-controls="hs-agama-panel-lab" tabindex="-1" data-tooltip="Runs agama on your potential INI or parameters">Your data</button>
              </div>
            </div>
            <div id="hs-agama-tabpanel" class="hs-agama-tabpanel" role="tabpanel" aria-labelledby="hs-agama-tab-actions" tabindex="0">
              <div class="hs-agama-kpis">
                <div class="hs-agama-kpi">
                  <div class="hs-agama-kpi-label">Solar v_c (8.2 kpc)</div>
                  <div class="hs-agama-kpi-val" data-kpi="vc_solar">--</div>
                </div>
                <div class="hs-agama-kpi">
                  <div class="hs-agama-kpi-label">Ellipsoid σ(R, φ, z)</div>
                  <div class="hs-agama-kpi-val" data-kpi="ellipsoid">--</div>
                </div>
                <div class="hs-agama-kpi">
                  <div class="hs-agama-kpi-label">Median (Jᵣ, Jz)</div>
                  <div class="hs-agama-kpi-val" data-kpi="actions">--</div>
                </div>
                <div class="hs-agama-kpi">
                  <div class="hs-agama-kpi-label">Virial 2T/|W|\u2003Δ(R₀)</div>
                  <div class="hs-agama-kpi-val" data-kpi="virial">--</div>
                </div>
              </div>
              <div class="hs-agama-canvas-wrap" data-slot="canvas-wrap">
                <canvas role="img" class="hs-agama-canvas" data-cursor="crosshair" data-slot="canvas" aria-label="Agama interactive astrophysics plot"></canvas>
              </div>
            </div>
            <div id="hs-agama-panel-lab" class="hs-agama-lab-pane" role="tabpanel" aria-labelledby="hs-agama-tab-lab" tabindex="0" hidden></div>
            <footer class="hs-agama-footer">
              <span data-slot="footer-info">Ready\u2003Vasiliev (2019), MNRAS, 482, 1525</span>
              <div class="hs-agama-export-row">
                <button type="button" class="hs-agama-btn" data-cursor="pointer" data-action="export-stars-csv">Export Stars CSV</button>
                <button type="button" class="hs-agama-btn" data-cursor="pointer" data-action="export-profile-csv">Export Profile CSV</button>
                <button type="button" class="hs-agama-btn" data-cursor="pointer" data-action="export-json">Export JSON</button>
                <button type="button" class="hs-agama-btn" data-cursor="pointer" data-action="export-python">Export run_agama.py</button>
                <button type="button" class="hs-agama-btn" data-cursor="pointer" data-action="copy-bibtex">Copy BibTeX</button>
              </div>
            </footer>
          </section>
        </div>
      </div>
    `;

    this.canvasEl = this.el.querySelector('[data-slot="canvas"]');
    this.canvasWrapEl = this.el.querySelector('[data-slot="canvas-wrap"]');
    this.statusBadgeEl = this.el.querySelector('[data-slot="bridge-badge"]');
    this.footerInfoEl = this.el.querySelector('[data-slot="footer-info"]');
    this.errorEl = this.el.querySelector('[data-slot="error"]');
    for (const key of ['vc_solar', 'ellipsoid', 'actions', 'virial']) {
      const node = this.el.querySelector<HTMLElement>(`[data-kpi="${key}"]`);
      if (node) this.kpiEls[key] = node;
    }
    this.renderColdSkeletons();

    this.el.addEventListener('click', (e) => {
      if (e.target === this.el && !this.isPopout) {
        this.close();
        return;
      }
      const btn = (e.target as HTMLElement).closest<HTMLElement>('[data-action], [data-tab]');
      if (!btn) return;

      const tab = btn.dataset.tab as AgamaTabId | undefined;
      if (tab) {
        this.switchTab(tab);
        return;
      }

      switch (btn.dataset.action) {
        case 'close':
          this.close();
          break;
        case 'popout':
          if (this.opts.onPopOut) {
            this.opts.onPopOut();
          } else {
            workspaceRouter.popOutToolkit('agama');
          }
          break;
        case 'run':
          this.readControlsIntoRequest();
          void this.runModel();
          break;
        case 'install-env':
          void this.installManagedEnv();
          break;
        case 'run-upstream':
          void this.runUpstreamModel();
          break;
        case 'upload-file':
          this.el.querySelector<HTMLInputElement>('[data-ctrl="upload-file"]')?.click();
          break;
        case 'clear-upload':
          this.uploadedDataset = null;
          this.syncUploadUi();
          if (this.result) this.renderCanvas();
          break;
        case 'export-stars-csv':
          if (this.result) {
            triggerBlobDownload(
              new Blob([formatAgamaStarsCsv(this.result.particles)], { type: 'text/csv;charset=utf-8' }),
              `agama_${this.result.preset_id}_stars.csv`,
            );
          }
          break;
        case 'export-profile-csv':
          if (this.result) {
            triggerBlobDownload(
              new Blob([formatAgamaProfileCsv(this.result.radial_profile)], { type: 'text/csv;charset=utf-8' }),
              `agama_${this.result.preset_id}_profile.csv`,
            );
          }
          break;
        case 'export-json':
          if (this.result) {
            const prov = this.currentProvenance();
            exportToolkitJson(
              `agama_${this.result.preset_id}.json`,
              {
                toolkit: 'agama',
                engine_mode: prov.mode,
                engine_label: prov.badgeText,
                env_group: null,
                upstream_version: this.upstreamVersion ?? this.bridgeStatus?.agama_version ?? null,
                uploaded_file: this.uploadedDataset?.filename ?? null,
                uploaded_rows: this.uploadedDataset?.rowCount ?? 0,
              },
              this.req,
              {
                analytical_preview: this.result,
                upstream: this.upstreamResult,
              },
            );
            this.opts.onNotify?.('Exported Agama JSON', prov.badgeText);
          }
          break;
        case 'export-python':
          if (this.activeEngineMode === 'upstream' && this.upstreamResult?.reproducible_script) {
            const note = this.uploadedDataset
              ? `# Uploaded user dataset: ${this.uploadedDataset.summary}\n`
              : '';
            exportToolkitScript('run_agama.py', `${note}${this.upstreamResult.reproducible_script}`);
          } else if (this.result) {
            const note = this.uploadedDataset
              ? `# Uploaded user dataset: ${this.uploadedDataset.summary}\n`
              : '';
            exportToolkitScript('run_agama.py', `${note}${this.result.run_agama_py}`);
          }
          break;
        case 'copy-bibtex':
          if (this.result && typeof navigator !== 'undefined' && navigator.clipboard) {
            void navigator.clipboard.writeText(this.result.bibtex);
            this.opts.onNotify?.('Copied Agama BibTeX', 'Vasiliev (2019), Binney (2012), Posti+15');
          }
          break;
      }
    });

    const presetSel = this.el.querySelector<HTMLSelectElement>('[data-field="preset_id"]');
    presetSel?.addEventListener('change', () => {
      const resolved = resolveAgamaPresetRequest(presetSel.value);
      if (resolved) {
        this.req = resolved;
        this.syncControlsFromRequest();
        void this.runModel();
      }
    });

    const uploadInput = this.el.querySelector<HTMLInputElement>('[data-ctrl="upload-file"]');
    uploadInput?.addEventListener('change', () => {
      const file = uploadInput.files?.[0];
      if (file) void this.handleUploadedFile(file);
      uploadInput.value = '';
    });
  }

  private syncControlsFromRequest(): void {
    const setVal = (field: string, value: string | number) => {
      const input = this.el.querySelector<HTMLInputElement | HTMLSelectElement>(`[data-field="${field}"]`);
      if (input) input.value = String(value);
    };
    setVal('preset_id', this.req.preset_id);
    setVal('df_kind', this.req.df_kind);
    setVal('bulge_mass_1e9', +(this.req.bulge_mass_msun / 1e9).toFixed(3));
    setVal('bulge_scale_kpc', this.req.bulge_scale_kpc);
    setVal('disk_mass_1e10', +(this.req.disk_mass_msun / 1e10).toFixed(3));
    setVal('disk_scale_r_kpc', this.req.disk_scale_r_kpc);
    setVal('disk_scale_z_kpc', this.req.disk_scale_z_kpc);
    setVal('halo_mass_1e12', +(this.req.halo_mass_msun / 1e12).toFixed(3));
    setVal('halo_scale_kpc', this.req.halo_scale_kpc);
    setVal('sigma_r0_kms', this.req.sigma_r0_kms);
    setVal('sigma_z0_kms', this.req.sigma_z0_kms);
    setVal('r_sigma_kpc', this.req.r_sigma_kpc);
    setVal('dpl_slope_in', this.req.dpl_slope_in);
    setVal('dpl_slope_out', this.req.dpl_slope_out);
    setVal('dpl_j0_kpc_kms', this.req.dpl_j0_kpc_kms);
    setVal('r_min_kpc', this.req.r_min_kpc);
    setVal('r_max_kpc', this.req.r_max_kpc);
    setVal('n_radial', this.req.n_radial);
    setVal('n_iterations', this.req.n_iterations);
    setVal('n_particles', this.req.n_particles);
    setVal('seed', this.req.seed);
  }

  private readControlsIntoRequest(): void {
    const num = (field: string, fallback: number): number => {
      const el = this.el.querySelector<HTMLInputElement>(`[data-field="${field}"]`);
      if (!el) return fallback;
      const raw = el.value.trim();
      if (raw === '') return fallback;
      const v = Number(raw);
      return Number.isFinite(v) ? v : fallback;
    };
    const dfEl = this.el.querySelector<HTMLSelectElement>('[data-field="df_kind"]');
    this.req = {
      ...this.req,
      df_kind: (dfEl?.value === 'double_power_law' ? 'double_power_law' : 'quasi_isothermal'),
      bulge_mass_msun: Math.max(0, num('bulge_mass_1e9', 9.0) * 1e9),
      bulge_scale_kpc: num('bulge_scale_kpc', 0.7),
      disk_mass_msun: Math.max(0, num('disk_mass_1e10', 5.5) * 1e10),
      disk_scale_r_kpc: num('disk_scale_r_kpc', 3.0),
      disk_scale_z_kpc: num('disk_scale_z_kpc', 0.35),
      halo_mass_msun: Math.max(1e7, num('halo_mass_1e12', 1.1) * 1e12),
      halo_scale_kpc: num('halo_scale_kpc', 18.0),
      sigma_r0_kms: num('sigma_r0_kms', 95.0),
      sigma_z0_kms: num('sigma_z0_kms', 55.0),
      r_sigma_kpc: num('r_sigma_kpc', 7.5),
      dpl_slope_in: num('dpl_slope_in', 1.4),
      dpl_slope_out: num('dpl_slope_out', 4.2),
      dpl_j0_kpc_kms: num('dpl_j0_kpc_kms', 1500.0),
      r_min_kpc: num('r_min_kpc', 0.5),
      r_max_kpc: num('r_max_kpc', 30.0),
      n_radial: Math.round(num('n_radial', 56)),
      n_iterations: Math.round(num('n_iterations', 6)),
      n_particles: Math.round(num('n_particles', 480)),
      seed: Math.max(0, Math.round(num('seed', 42))),
    };
  }

  private currentProvenance() {
    return formatEngineProvenance({
      toolkitName: 'Agama',
      packageLabel: 'agama',
      envGroup: null,
      activeMode: this.activeEngineMode,
      upstreamInstalled: Boolean(this.bridgeStatus?.agama_available),
      upstreamVersion: this.upstreamVersion ?? this.bridgeStatus?.agama_version ?? null,
      upstreamPrefix: 'Real Upstream',
    });
  }

  private renderBridgeBadge(): void {
    const prov = this.currentProvenance();
    if (this.statusBadgeEl) {
      this.statusBadgeEl.textContent = prov.badgeText;
      this.statusBadgeEl.dataset.tooltip = prov.tooltip;
    }
    const installBtn = this.el.querySelector<HTMLButtonElement>('[data-action="install-env"]');
    if (installBtn) {
      installBtn.style.display = prov.installVisible ? 'inline-block' : 'none';
      installBtn.textContent = prov.installLabel;
    }
    const upstreamBtn = this.el.querySelector<HTMLButtonElement>('[data-action="run-upstream"]');
    if (upstreamBtn) {
      upstreamBtn.style.display = prov.upstreamInstalled ? 'inline-block' : 'none';
    }
  }

  private async handleUploadedFile(file: File): Promise<void> {
    try {
      if (/\.(hdf5|h5)$/i.test(file.name)) {
        throw new Error(
          `HDF5 tabular extraction is not supported in browser Agama uploads (${file.name}); please upload CSV, TSV, JSON, or FITS.`,
        );
      }
      const ds = await parseUploadedToolkitFile(file);
      if (ds.format === 'hdf5' || ds.rows.length === 0) {
        throw new Error(
          `No tabular phase-space or rotation rows could be extracted from ${file.name}; please upload CSV, TSV, JSON, or FITS.`,
        );
      }
      this.uploadedDataset = ds;
      this.syncUploadUi();
      if (this.errorEl) {
        this.errorEl.hidden = true;
        this.errorEl.textContent = '';
      }
      if (this.footerInfoEl) this.footerInfoEl.textContent = `Loaded ${ds.summary}`;
      this.opts.onNotify?.('Loaded user dataset', ds.summary);
      if (this.result) this.renderCanvas();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const st = this.el.querySelector<HTMLElement>('[data-slot="upload-status"]');
      if (st) st.textContent = `Upload error: ${msg}`;
      if (this.errorEl) {
        this.errorEl.textContent = msg;
        this.errorEl.hidden = false;
      }
      this.opts.onNotify?.('Upload failed', msg);
    }
  }

  private syncUploadUi(): void {
    const st = this.el.querySelector<HTMLElement>('[data-slot="upload-status"]');
    const clr = this.el.querySelector<HTMLButtonElement>('[data-action="clear-upload"]');
    if (st) st.textContent = this.uploadedDataset ? this.uploadedDataset.summary : 'No user dataset loaded';
    if (clr) clr.style.display = this.uploadedDataset ? 'inline-block' : 'none';
  }

  private async installManagedEnv(): Promise<void> {
    if (this.installBusy) return;
    this.installBusy = true;
    const btn = this.el.querySelector<HTMLButtonElement>('[data-action="install-env"]');
    if (btn) btn.disabled = true;
    const res = await triggerToolkitEnvInstall({
      envGroup: null,
      backendId: 'agama',
      onProgress: (line) => {
        if (this.footerInfoEl) this.footerInfoEl.textContent = `Installing agama: ${line.slice(0, 80)}`;
      },
    });
    this.installBusy = false;
    if (btn) btn.disabled = false;
    if (res.ok) {
      this.opts.onNotify?.('Installed agama', 'Re-probing local Python environment...');
      await this.fetchBridgeStatus(true);
    } else {
      if (this.errorEl) {
        this.errorEl.textContent = `Install failed: ${res.error ?? 'Unknown error'}`;
        this.errorEl.hidden = false;
      }
      this.renderBridgeBadge();
    }
  }

  private buildUpstreamInitialConditions(): Array<Record<string, unknown>> {
    if (this.uploadedDataset && this.uploadedDataset.rows.length > 0) {
      const out: Array<Record<string, unknown>> = [];
      for (let i = 0; i < Math.min(8, this.uploadedDataset.rows.length); i += 1) {
        const row = this.uploadedDataset.rows[i];
        const numAt = (keys: string[], fallback: number): number => {
          for (const k of keys) {
            const v = row[k];
            if (typeof v === 'number' && Number.isFinite(v)) return v;
          }
          return fallback;
        };
        const rKpc = numAt(['r_kpc', 'r', 'x_kpc', 'x'], 8.2);
        const zKpc = numAt(['z_kpc', 'z'], 0.02);
        const yKpc = numAt(['y_kpc', 'y'], 0.0);
        const vx = numAt(['vx_kms', 'vx', 'v_r_kms'], 10.0);
        const vy = numAt(['vy_kms', 'vy', 'v_phi_kms', 'v_circ_total_kms'], 225.0);
        const vz = numAt(['vz_kms', 'vz', 'v_z_kms'], 7.0);
        out.push({
          label: `upload_${i + 1}`,
          x_kpc: rKpc,
          y_kpc: yKpc,
          z_kpc: zKpc,
          vx_kms: vx,
          vy_kms: vy,
          vz_kms: vz,
        });
      }
      if (out.length > 0) return out;
    }
    return [
      {
        label: 'solar_orbit',
        x_kpc: 8.2,
        y_kpc: 0.0,
        z_kpc: 0.02,
        vx_kms: 11.1,
        vy_kms: this.result?.summary.v_circ_solar_kms ?? 228.0,
        vz_kms: 7.25,
      },
    ];
  }

  private async runUpstreamModel(): Promise<void> {
    this.readControlsIntoRequest();
    if (this.errorEl) {
      this.errorEl.hidden = true;
      this.errorEl.textContent = '';
    }
    if (this.footerInfoEl) this.footerInfoEl.textContent = 'Running real upstream agama action-angle solver...';
    const haloConcentration = 12.0;
    try {
      const resp = await fetch(`${API_BASE}/api/upstream-dynamics/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          engine: 'agama',
          workflow: 'actions',
          potential_components: [
            {
              name: 'bulge',
              kind: 'hernquist',
              mass_msun: this.req.bulge_mass_msun,
              scale_a_kpc: this.req.bulge_scale_kpc,
              scale_b_kpc: 0,
            },
            {
              name: 'disk',
              kind: 'miyamoto_nagai',
              mass_msun: this.req.disk_mass_msun,
              scale_a_kpc: this.req.disk_scale_r_kpc,
              scale_b_kpc: this.req.disk_scale_z_kpc,
            },
            {
              name: 'halo',
              kind: 'nfw',
              mass_msun: convertNfwScaleMassToVirial(this.req.halo_mass_msun, haloConcentration),
              scale_a_kpc: this.req.halo_scale_kpc,
              scale_b_kpc: 0,
              concentration: haloConcentration,
            },
          ],
          initial_conditions: this.buildUpstreamInitialConditions(),
          t_max_gyr: 1.5,
          n_steps: 240,
          seed: this.req.seed,
        }),
      });
      const data = (await resp.json()) as AgamaUpstreamRunResponse;
      if (resp.ok && data.engine_mode === 'upstream') {
        this.upstreamResult = data;
        this.activeEngineMode = 'upstream';
        this.upstreamVersion = data.upstream_version ?? this.bridgeStatus?.agama_version ?? null;
        this.renderBridgeBadge();
        this.updateSummaryUi();
        this.renderCanvas();
        const nAct = Array.isArray(data.actions) ? data.actions.length : 0;
        this.opts.onNotify?.('Upstream agama completed', `${nAct} action-angle tuples computed`);
      } else {
        this.activeEngineMode = 'analytical_preview';
        this.renderBridgeBadge();
        const reason = data.fallback_reason ?? data.error ?? 'Upstream agama unavailable; Analytical Preview active';
        if (this.footerInfoEl) this.footerInfoEl.textContent = reason;
      }
    } catch (err) {
      this.activeEngineMode = 'analytical_preview';
      this.renderBridgeBadge();
      if (this.errorEl) {
        this.errorEl.textContent = err instanceof Error ? err.message : 'Upstream agama request failed';
        this.errorEl.hidden = false;
      }
    }
  }

  private async fetchBridgeStatus(refresh = false): Promise<void> {
    try {
      const url = refresh
        ? `${API_BASE}/api/toolkits/agama/status?refresh=1`
        : `${API_BASE}/api/toolkits/agama/status`;
      const resp = await fetch(url);
      if (!resp.ok) return;
      const status = (await resp.json()) as AgamaBridgeStatus;
      this.bridgeStatus = status;
      this.renderBridgeBadge();
    } catch {
      this.renderBridgeBadge();
    }
  }

  private restoreKpiCards(): void {
    const kpis = this.el.querySelector<HTMLElement>('.hs-agama-kpis');
    if (!kpis) return;
    kpis.innerHTML = `
      <div class="hs-agama-kpi">
        <div class="hs-agama-kpi-label">Solar v_c (8.2 kpc)</div>
        <div class="hs-agama-kpi-val" data-kpi="vc_solar">&mdash;</div>
      </div>
      <div class="hs-agama-kpi">
        <div class="hs-agama-kpi-label">Ellipsoid σ(R, φ, z)</div>
        <div class="hs-agama-kpi-val" data-kpi="ellipsoid">&mdash;</div>
      </div>
      <div class="hs-agama-kpi">
        <div class="hs-agama-kpi-label">Median (Jᵣ, Jz)</div>
        <div class="hs-agama-kpi-val" data-kpi="actions">&mdash;</div>
      </div>
      <div class="hs-agama-kpi">
        <div class="hs-agama-kpi-label">Virial 2T/|W|\u2003Δ(R₀)</div>
        <div class="hs-agama-kpi-val" data-kpi="virial">&mdash;</div>
      </div>
    `;
    this.kpiEls = {};
    for (const key of ['vc_solar', 'ellipsoid', 'actions', 'virial']) {
      const node = this.el.querySelector<HTMLElement>(`[data-kpi="${key}"]`);
      if (node) this.kpiEls[key] = node;
    }
  }

  private renderColdSkeletons(): void {
    const kpis = this.el.querySelector<HTMLElement>('.hs-agama-kpis');
    if (kpis) {
      kpis.innerHTML = `<div style="grid-column: 1 / -1;">${renderSkeletonCardStack({
        label: 'Loading Agama action-angle galactic dynamics KPIs',
        cards: [
          { titleWidth: 44, lineWidths: [78, 62], compact: true },
          { titleWidth: 38, lineWidths: [72, 58], compact: true },
        ],
      })}</div>`;
    }
    this.kpiEls = {};
  }

  private clearColdSkeletons(): void {
    this.restoreKpiCards();
  }

  private async runModel(): Promise<void> {
    this.abortCtrl?.abort();
    const ctrl = new AbortController();
    this.abortCtrl = ctrl;

    if (this.errorEl) {
      this.errorEl.hidden = true;
      this.errorEl.textContent = '';
    }
    if (!this.result) {
      this.renderColdSkeletons();
    }

    try {
      const resp = await fetch(`${API_BASE}/api/toolkits/agama/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(this.req),
        signal: ctrl.signal,
      });
      const data = await resp.json();
      if (!resp.ok) {
        const msg = typeof data?.error === 'string' ? data.error : `HTTP ${resp.status}`;
        if (this.errorEl) {
          this.errorEl.textContent = msg;
          this.errorEl.hidden = false;
        }
        if (!this.result) {
          this.clearColdSkeletons();
        }
        return;
      }
      this.result = data as AgamaToolkitResponse;
      if (data?.engine_mode === 'upstream' || data?.upstream_executed) {
        this.upstreamResult = {
          engine_mode: 'upstream',
          engine_used: typeof data.engine_used === 'string' ? data.engine_used : 'agama',
          upstream_version: typeof data.upstream_version === 'string' ? data.upstream_version : null,
          orbits: Array.isArray(data.upstream_orbits) ? data.upstream_orbits : undefined,
          actions: Array.isArray(data.upstream_actions) ? data.upstream_actions : undefined,
          potential_profile: Array.isArray(data.upstream_potential_profile)
            ? data.upstream_potential_profile
            : undefined,
          summary:
            data.upstream_summary && typeof data.upstream_summary === 'object'
              ? data.upstream_summary
              : undefined,
        };
        this.activeEngineMode = 'upstream';
      } else {
        this.upstreamResult = null;
        this.activeEngineMode = 'analytical_preview';
      }
      this.renderBridgeBadge();
      this.updateSummaryUi();
      this.renderCanvas();
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') return;
      if (this.errorEl) {
        this.errorEl.textContent = err instanceof Error ? err.message : 'Agama solver request failed';
        this.errorEl.hidden = false;
      }
      if (!this.result) {
        this.clearColdSkeletons();
      }
    }
  }

  private updateSummaryUi(): void {
    if (!this.el.querySelector('[data-kpi="vc_solar"]')) {
      this.restoreKpiCards();
    }
    const prov = this.currentProvenance();
    if (this.activeEngineMode === 'upstream' && this.upstreamResult) {
      const up = this.upstreamResult;
      const acts = Array.isArray(up.actions) ? up.actions : [];
      const vcSolar = up.summary?.v_circ_solar_kms ?? this.result?.summary.v_circ_solar_kms;
      if (this.kpiEls.vc_solar && typeof vcSolar === 'number' && Number.isFinite(vcSolar)) {
        this.kpiEls.vc_solar.textContent = `${vcSolar.toFixed(1)} km/s`;
      }
      if (this.kpiEls.ellipsoid) {
        this.kpiEls.ellipsoid.textContent = `Upstream Actions (${acts.length} orbits)`;
      }
      const jrVals = acts
        .map((a) => a.j_r_kpc_kms)
        .filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
        .sort((a, b) => a - b);
      const jzVals = acts
        .map((a) => a.j_z_kpc_kms)
        .filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
        .sort((a, b) => a - b);
      const med = (arr: number[], fallback: number): number =>
        arr.length > 0 ? arr[Math.floor(arr.length / 2)] : fallback;
      const medJr = med(jrVals, up.summary?.median_jr_kpc_kms ?? 0);
      const medJz = med(jzVals, 0);
      if (this.kpiEls.actions) {
        this.kpiEls.actions.textContent = `${medJr.toFixed(1)} / ${medJz.toFixed(1)} kpc km/s`;
      }
      if (this.kpiEls.virial) {
        const drift = up.summary?.max_energy_drift_rel;
        this.kpiEls.virial.textContent =
          typeof drift === 'number' && Number.isFinite(drift)
            ? `ΔE/E ${drift.toExponential(1)}\u2003${acts.length} orb`
            : `Upstream\u2003${acts.length} orb`;
      }
      if (this.footerInfoEl) {
        const vcTxt = typeof vcSolar === 'number' && Number.isFinite(vcSolar) ? `\u2003v_c(R₀) = ${vcSolar.toFixed(1)} km/s` : '';
        this.footerInfoEl.textContent = `${prov.badgeText}\u2003${acts.length} orbit action tuples${vcTxt}`;
      }
      return;
    }

    const r = this.result;
    if (!r) return;
    const s = r.summary;
    if (this.kpiEls.vc_solar) {
      this.kpiEls.vc_solar.textContent = `${s.v_circ_solar_kms.toFixed(1)} km/s`;
    }
    if (this.kpiEls.ellipsoid) {
      this.kpiEls.ellipsoid.textContent = `${s.sigma_r_solar_kms.toFixed(0)} / ${s.sigma_phi_solar_kms.toFixed(0)} / ${s.sigma_z_solar_kms.toFixed(0)} km/s`;
    }
    if (this.kpiEls.actions) {
      this.kpiEls.actions.textContent = `${s.median_j_r_kpc_kms.toFixed(0)} / ${s.median_j_z_kpc_kms.toFixed(0)} kpc km/s`;
    }
    if (this.kpiEls.virial) {
      this.kpiEls.virial.textContent = `${s.virial_ratio_2t_over_w.toFixed(3)}\u2003${s.staeckel_delta_solar_kpc.toFixed(2)} kpc`;
    }
    if (this.footerInfoEl) {
      this.footerInfoEl.textContent = `${prov.badgeText}\u2003M_tot = ${formatSciUnicode(s.total_model_mass_msun)} M☉\u2003N = ${r.n_particles}\u2003${r.elapsed_ms.toFixed(1)} ms`;
    }
  }

  private isLightTheme(): boolean {
    if (typeof document === 'undefined') return false;
    return document.documentElement.dataset.theme === 'light';
  }

  private ensureLabViewMounted(): void {
    const host = this.el.querySelector<HTMLElement>('#hs-agama-panel-lab');
    if (!host) return;
    if (!this.labView) {
      this.labView = new LabView('agama', {
        onNotify: this.opts.onNotify,
        onOpenBuiltin: () => this.switchTab('actions'),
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

  private switchTab(tab: AgamaTabId): void {
    this.activeTab = tab;
    this.syncTablistState();
    const isLab = tab === 'lab';
    this.el.querySelector('.hs-agama-body')?.classList.toggle('hs-agama-body-lab', isLab);
    this.el.querySelector('.hs-agama-modal')?.classList.toggle('hs-agama-mode-lab', isLab);
    const builtinPanel = this.el.querySelector<HTMLElement>('#hs-agama-tabpanel');
    const labPanel = this.el.querySelector<HTMLElement>('#hs-agama-panel-lab');
    if (builtinPanel) builtinPanel.hidden = isLab;
    if (labPanel) labPanel.hidden = !isLab;
    if (isLab) {
      this.ensureLabViewMounted();
      return;
    }
    this.renderCanvas();
  }

  private renderCanvas(): void {
    if (this.activeTab === 'lab') return;
    const hasUpstream = this.activeEngineMode === 'upstream' && this.upstreamResult !== null;
    if (!this.canvasEl || !this.canvasWrapEl || (!this.result && !hasUpstream)) return;
    const setup = prepareHiDpiCanvas(this.canvasEl, { minSize: 16 });
    if (!setup) return;
    const ctx = setup.ctx;
    const width = Math.max(320, Math.floor(setup.w));
    const height = Math.max(260, Math.floor(setup.h));

    const light = this.isLightTheme();
    const palette = light
      ? {
          bg: '#f8fafc',
          panelBg: '#ffffff',
          grid: 'rgba(15, 23, 42, 0.12)',
          axis: '#334155',
          text: '#0f172a',
          muted: '#475569',
          total: '#0369a1',
          bulge: '#b45309',
          disk: '#047857',
          halo: '#6d28d9',
          accent: '#be123c',
        }
      : {
          bg: '#090e1c',
          panelBg: '#0f172a',
          grid: 'rgba(148, 163, 184, 0.16)',
          axis: '#94a3b8',
          text: '#f1f5f9',
          muted: '#cbd5e1',
          total: '#38bdf8',
          bulge: '#fbbf24',
          disk: '#34d399',
          halo: '#a78bfa',
          accent: '#fb7185',
        };

    ctx.fillStyle = palette.bg;
    ctx.fillRect(0, 0, width, height);

    if (this.activeTab === 'actions') {
      this.drawActionSpace(ctx, width, height, palette);
    } else if (this.activeTab === 'rotation') {
      this.drawRotationCurve(ctx, width, height, palette);
    } else if (this.activeTab === 'ellipsoid') {
      this.drawVelocityEllipsoid(ctx, width, height, palette);
    } else {
      this.drawConvergenceAndMeridional(ctx, width, height, palette);
    }
  }

  private drawActionSpace(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    p: Record<string, string>,
  ): void {
    const stars = this.result?.particles ?? [];
    const upstreamActs =
      this.activeEngineMode === 'upstream' && Array.isArray(this.upstreamResult?.actions)
        ? this.upstreamResult.actions
        : [];
    const gap = 52;
    const padL = 56;
    const padR = 20;
    const padT = 46;
    const padB = 48;
    const panelW = Math.max(80, Math.floor((w - padL - padR - gap) / 2));
    const panelH = Math.max(80, h - padT - padB);

    const jphiVals = [
      ...stars.map((s) => s.j_phi_kpc_kms),
      ...upstreamActs
        .map((a) => a.l_z_kpc_kms)
        .filter((v): v is number => typeof v === 'number' && Number.isFinite(v)),
    ];
    const xMin = Math.min(-200, ...jphiVals);
    const xMax = Math.max(500, ...jphiVals);
    const sqJrMax = Math.max(
      10,
      ...stars.map((s) => Math.sqrt(Math.max(0, s.j_r_kpc_kms))),
      ...upstreamActs.map((a) => Math.sqrt(Math.max(0, a.j_r_kpc_kms ?? 0))),
    );
    const sqJzMax = Math.max(
      10,
      ...stars.map((s) => Math.sqrt(Math.max(0, s.j_z_kpc_kms))),
      ...upstreamActs.map((a) => Math.sqrt(Math.max(0, a.j_z_kpc_kms ?? 0))),
    );

    const drawScatterPanel = (
      ox: number,
      title: string,
      yLabel: string,
      yMax: number,
      getY: (s: AgamaMockStar) => number,
      getUpstreamY: (a: AgamaUpstreamActionTuple) => number,
    ) => {
      ctx.fillStyle = p.panelBg;
      ctx.fillRect(ox, padT, panelW, panelH);
      ctx.strokeStyle = p.axis;
      ctx.lineWidth = 1;
      ctx.strokeRect(ox, padT, panelW, panelH);

      // Grid lines + numeric X/Y axis ticks
      ctx.strokeStyle = p.grid;
      ctx.fillStyle = p.muted;
      ctx.font = `10px ${UI_MONO}`;
      for (let i = 0; i <= 4; i++) {
        const frac = i / 4;
        const gx = ox + panelW * frac;
        const gy = padT + panelH - panelH * frac;
        if (i > 0 && i < 4) {
          ctx.beginPath();
          ctx.moveTo(gx, padT);
          ctx.lineTo(gx, padT + panelH);
          ctx.moveTo(ox, gy);
          ctx.lineTo(ox + panelW, gy);
          ctx.stroke();
        }
        const xVal = xMin + (xMax - xMin) * frac;
        const yVal = yMax * frac;
        ctx.fillText(xVal.toFixed(0), gx - 12, padT + panelH + 14);
        ctx.fillText(yVal.toFixed(0), ox - 34, gy + 3);
      }

      // Preview DF points colored by galactic component (bulge / disk / halo)
      for (const s of stars) {
        const nx = (s.j_phi_kpc_kms - xMin) / Math.max(1, xMax - xMin);
        const ny = getY(s) / Math.max(1, yMax);
        const px = ox + nx * panelW;
        const py = padT + panelH - Math.min(1, ny) * panelH;
        ctx.fillStyle =
          s.component === 'bulge' ? p.bulge : s.component === 'disk' ? p.disk : p.halo;
        ctx.globalAlpha = upstreamActs.length > 0 ? 0.35 : 0.78;
        ctx.beginPath();
        ctx.arc(px, py, 2.6, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;

      // Upstream agama action tuples highlighted as crisp accent diamonds
      if (upstreamActs.length > 0) {
        ctx.fillStyle = p.accent;
        ctx.strokeStyle = p.text;
        ctx.lineWidth = 1.2;
        for (const a of upstreamActs) {
          const lz = a.l_z_kpc_kms ?? 0;
          const nx = (lz - xMin) / Math.max(1, xMax - xMin);
          const ny = getUpstreamY(a) / Math.max(1, yMax);
          const px = ox + Math.max(0, Math.min(1, nx)) * panelW;
          const py = padT + panelH - Math.max(0, Math.min(1, ny)) * panelH;
          ctx.beginPath();
          ctx.moveTo(px, py - 5);
          ctx.lineTo(px + 5, py);
          ctx.lineTo(px, py + 5);
          ctx.lineTo(px - 5, py);
          ctx.closePath();
          ctx.fill();
          ctx.stroke();
        }
      }

      ctx.fillStyle = p.text;
      ctx.font = `600 12px ${UI_SANS}`;
      ctx.fillText(title, ox, padT - 12);

      // Place yLabel cleanly outside the plot box (header-right) so it never overlaps points
      ctx.fillStyle = p.muted;
      ctx.font = `10px ${UI_MONO}`;
      ctx.fillText(yLabel, ox + Math.max(0, panelW - 96), padT - 12);
      ctx.fillText('Jφ [kpc km/s]', ox + Math.max(0, panelW / 2 - 40), padT + panelH + 32);
    };

    drawScatterPanel(
      padL,
      'Radial Action Space: √Jᵣ vs Jφ',
      `max ${sqJrMax.toFixed(1)}`,
      sqJrMax * 1.05,
      (s) => Math.sqrt(Math.max(0, s.j_r_kpc_kms)),
      (a) => Math.sqrt(Math.max(0, a.j_r_kpc_kms ?? 0)),
    );
    drawScatterPanel(
      padL + panelW + gap,
      'Vertical Action Space: √Jz vs Jφ',
      `max ${sqJzMax.toFixed(1)}`,
      sqJzMax * 1.05,
      (s) => Math.sqrt(Math.max(0, s.j_z_kpc_kms)),
      (a) => Math.sqrt(Math.max(0, a.j_z_kpc_kms ?? 0)),
    );

    // Legend
    const legY = 18;
    const legItems: Array<[string, string]> = [
      ['Bulge', p.bulge],
      ['Disk', p.disk],
      ['Halo', p.halo],
    ];
    if (upstreamActs.length > 0) {
      legItems.push(['Upstream', p.accent]);
    }
    let lx = w - legItems.length * 68;
    ctx.font = `600 11px ${UI_SANS}`;
    for (const [label, col] of legItems) {
      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.arc(lx, legY - 4, 4, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = p.text;
      ctx.fillText(label, lx + 8, legY);
      lx += 68;
    }
  }

  private drawRotationCurve(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    p: Record<string, string>,
  ): void {
    const prof = this.result?.radial_profile ?? [];
    const upProf =
      this.activeEngineMode === 'upstream' && Array.isArray(this.upstreamResult?.potential_profile)
        ? this.upstreamResult.potential_profile.filter(
            (pt): pt is { r_kpc: number; v_circ_kms: number } =>
              typeof pt.r_kpc === 'number' && typeof pt.v_circ_kms === 'number',
          )
        : [];
    const padL = 62;
    const padR = 24;
    const padT = 38;
    const padB = 50;
    const pw = w - padL - padR;
    const ph = h - padT - padB;

    ctx.fillStyle = p.panelBg;
    ctx.fillRect(padL, padT, pw, ph);
    ctx.strokeStyle = p.axis;
    ctx.strokeRect(padL, padT, pw, ph);

    const rMax = Math.max(
      prof[prof.length - 1]?.r_kpc ?? 0,
      upProf[upProf.length - 1]?.r_kpc ?? 0,
      1,
    );
    const vMax =
      Math.max(
        100,
        ...prof.map((pt) => pt.v_circ_total_kms),
        ...upProf.map((pt) => pt.v_circ_kms),
      ) * 1.12;

    // Grid & numeric X/Y ticks
    ctx.strokeStyle = p.grid;
    ctx.fillStyle = p.muted;
    ctx.font = `11px ${UI_MONO}`;
    for (let i = 0; i <= 4; i++) {
      const y = padT + ph - (ph * i) / 4;
      const vVal = (vMax * i) / 4;
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + pw, y);
      ctx.stroke();
      ctx.fillText(vVal.toFixed(0), 14, y + 4);

      const x = padL + (pw * i) / 4;
      const rVal = (rMax * i) / 4;
      if (i > 0 && i < 4) {
        ctx.beginPath();
        ctx.moveTo(x, padT);
        ctx.lineTo(x, padT + ph);
        ctx.stroke();
      }
      ctx.fillText(rVal.toFixed(1), x - 12, padT + ph + 15);
    }

    // Solar radius marker R0 = 8.2 kpc
    if (8.2 <= rMax) {
      const sx = padL + (8.2 / rMax) * pw;
      ctx.strokeStyle = p.accent;
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      ctx.moveTo(sx, padT);
      ctx.lineTo(sx, padT + ph);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = p.accent;
      ctx.fillText('R₀ = 8.2 kpc', sx + 6, padT + 16);
    }

    const plotCurve = (
      getY: (pt: AgamaRadialPoint) => number,
      color: string,
      widthPx: number,
      dashed = false,
    ) => {
      if (prof.length === 0) return;
      ctx.strokeStyle = color;
      ctx.lineWidth = widthPx;
      ctx.setLineDash(dashed ? [6, 4] : []);
      ctx.beginPath();
      prof.forEach((pt, idx) => {
        const x = padL + (pt.r_kpc / rMax) * pw;
        const y = padT + ph - (getY(pt) / vMax) * ph;
        if (idx === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();
      ctx.setLineDash([]);
    };

    plotCurve((pt) => pt.v_circ_bulge_kms, p.bulge, 1.8, true);
    plotCurve((pt) => pt.v_circ_disk_kms, p.disk, 1.8, true);
    plotCurve((pt) => pt.v_circ_halo_kms, p.halo, 1.8, true);
    plotCurve((pt) => pt.v_circ_total_kms, p.total, 2.8, false);

    if (upProf.length > 1) {
      ctx.strokeStyle = p.accent;
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      upProf.forEach((pt, idx) => {
        const x = padL + (pt.r_kpc / rMax) * pw;
        const y = padT + ph - (pt.v_circ_kms / vMax) * ph;
        if (idx === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();
    }

    if (this.uploadedDataset && this.uploadedDataset.rows.length > 0) {
      const pairs = extractNumericPairs(
        this.uploadedDataset,
        ['r_kpc', 'r', 'radius', 'radius_kpc'],
        ['v_circ_total_kms', 'v_circ', 'vc', 'v_c', 'v_phi_kms', 'v'],
      );
      if (pairs) {
        ctx.fillStyle = p.accent;
        for (let i = 0; i < pairs.xs.length; i += 1) {
          const rx = pairs.xs[i];
          const vy = pairs.ys[i];
          if (rx < 0 || rx > rMax || vy < 0 || vy > vMax) continue;
          const px = padL + (rx / rMax) * pw;
          const py = padT + ph - (vy / vMax) * ph;
          ctx.beginPath();
          ctx.arc(px, py, 3.6, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.fillText(`Uploaded (${pairs.yCol})`, padL + 10, padT + 18);
      }
    }

    ctx.fillStyle = p.text;
    ctx.font = `600 12px ${UI_SANS}`;
    drawMathText(ctx, 'Circular Velocity Decomposition v_{c}(R) [km s^{-1}]', padL, 22);
    ctx.fillStyle = p.muted;
    ctx.font = `11px ${UI_MONO}`;
    ctx.fillText('Galactocentric Radius R [kpc]', padL + pw / 2 - 90, h - 8);

    // Legend
    const items: Array<[string, string]> = [
      ['Total v_c', p.total],
      ['Bulge', p.bulge],
      ['Disk', p.disk],
      ['Dark Halo', p.halo],
    ];
    if (upProf.length > 1) {
      items.push(['Upstream', p.accent]);
    }
    let lx = padL + pw - items.length * 72;
    for (const [label, col] of items) {
      ctx.fillStyle = col;
      ctx.fillRect(lx, 14, 10, 3);
      ctx.fillStyle = p.text;
      ctx.fillText(label, lx + 14, 19);
      lx += 72;
    }
  }

  private drawVelocityEllipsoid(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    p: Record<string, string>,
  ): void {
    const prof = this.result?.radial_profile ?? [];
    const padL = 62;
    const padR = 24;
    const padT = 38;
    const padB = 50;
    const pw = w - padL - padR;
    const ph = h - padT - padB;

    ctx.fillStyle = p.panelBg;
    ctx.fillRect(padL, padT, pw, ph);
    ctx.strokeStyle = p.axis;
    ctx.strokeRect(padL, padT, pw, ph);

    const rMax = prof[prof.length - 1]?.r_kpc ?? 30;
    const sMax = Math.max(
      40,
      ...prof.map((pt) => Math.max(pt.sigma_r_kms, pt.sigma_phi_kms, pt.sigma_z_kms)),
    ) * 1.15;

    ctx.strokeStyle = p.grid;
    ctx.fillStyle = p.muted;
    ctx.font = `11px ${UI_MONO}`;
    for (let i = 0; i <= 4; i++) {
      const y = padT + ph - (ph * i) / 4;
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + pw, y);
      ctx.stroke();
      ctx.fillText(((sMax * i) / 4).toFixed(0), 14, y + 4);

      const x = padL + (pw * i) / 4;
      const rVal = (rMax * i) / 4;
      if (i > 0 && i < 4) {
        ctx.beginPath();
        ctx.moveTo(x, padT);
        ctx.lineTo(x, padT + ph);
        ctx.stroke();
      }
      ctx.fillText(rVal.toFixed(1), x - 12, padT + ph + 15);
    }

    const plotCurve = (getY: (pt: AgamaRadialPoint) => number, color: string, lw = 2.2) => {
      if (prof.length === 0) return;
      ctx.strokeStyle = color;
      ctx.lineWidth = lw;
      ctx.beginPath();
      prof.forEach((pt, idx) => {
        const x = padL + (pt.r_kpc / rMax) * pw;
        const y = padT + ph - (getY(pt) / sMax) * ph;
        if (idx === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();
    };

    plotCurve((pt) => pt.sigma_r_kms, p.total, 2.5);
    plotCurve((pt) => pt.sigma_phi_kms, p.disk, 2.2);
    plotCurve((pt) => pt.sigma_z_kms, p.bulge, 2.2);

    ctx.fillStyle = p.text;
    ctx.font = `600 12px ${UI_SANS}`;
    ctx.fillText('Velocity Dispersion Ellipsoid Profiles σ_R, σ_φ, σ_z [km/s]', padL, 22);
    ctx.fillStyle = p.muted;
    ctx.font = `11px ${UI_MONO}`;
    ctx.fillText('Galactocentric Radius R [kpc]', padL + pw / 2 - 90, h - 8);

    const items: Array<[string, string]> = [
      ['σ_R', p.total],
      ['σ_φ', p.disk],
      ['σ_z', p.bulge],
    ];
    let lx = padL + pw - 190;
    for (const [label, col] of items) {
      ctx.fillStyle = col;
      ctx.fillRect(lx, 14, 10, 3);
      ctx.fillStyle = p.text;
      ctx.fillText(label, lx + 14, 19);
      lx += 60;
    }
  }

  private drawConvergenceAndMeridional(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    p: Record<string, string>,
  ): void {
    const iters = this.result?.iterations ?? [];
    const stars = this.result?.particles ?? [];
    const upOrbits =
      this.activeEngineMode === 'upstream' && Array.isArray(this.upstreamResult?.orbits)
        ? this.upstreamResult.orbits
        : [];
    const gap = 52;
    const padL = 56;
    const padR = 20;
    const padT = 46;
    const padB = 48;
    const panelW = Math.max(80, Math.floor((w - padL - padR - gap) / 2));
    const panelH = Math.max(80, h - padT - padB);

    // Left: Iteration convergence log10(max |dPhi/Phi|)
    const ox1 = padL;
    ctx.fillStyle = p.panelBg;
    ctx.fillRect(ox1, padT, panelW, panelH);
    ctx.strokeStyle = p.axis;
    ctx.strokeRect(ox1, padT, panelW, panelH);

    const logVals = iters.map((it) => Math.log10(Math.max(1e-6, it.max_rel_potential_change)));
    const yLo = Math.min(-4, ...logVals) - 0.3;
    const yHi = Math.max(-0.5, ...logVals) + 0.3;

    // Left panel numeric X & Y ticks
    ctx.strokeStyle = p.grid;
    ctx.fillStyle = p.muted;
    ctx.font = `10px ${UI_MONO}`;
    for (let i = 0; i <= 4; i++) {
      const frac = i / 4;
      const gy = padT + panelH - panelH * frac;
      const yVal = yLo + (yHi - yLo) * frac;
      if (i > 0 && i < 4) {
        ctx.beginPath();
        ctx.moveTo(ox1, gy);
        ctx.lineTo(ox1 + panelW, gy);
        ctx.stroke();
      }
      ctx.fillText(yVal.toFixed(1), ox1 - 36, gy + 3);
    }
    const maxIter = Math.max(1, iters.length);
    for (let i = 0; i <= 4; i++) {
      const frac = i / 4;
      const gx = ox1 + 14 + frac * (panelW - 28);
      const iterVal = 1 + frac * Math.max(0, maxIter - 1);
      ctx.fillText(iterVal.toFixed(0), gx - 4, padT + panelH + 14);
    }

    if (iters.length > 0) {
      ctx.strokeStyle = p.total;
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      iters.forEach((_it, idx) => {
        const nx = iters.length > 1 ? idx / (iters.length - 1) : 0.5;
        const ny = (logVals[idx] - yLo) / Math.max(0.5, yHi - yLo);
        const x = ox1 + 14 + nx * (panelW - 28);
        const y = padT + panelH - 14 - ny * (panelH - 28);
        if (idx === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();
    }

    ctx.fillStyle = p.text;
    ctx.font = `600 12px ${UI_SANS}`;
    ctx.fillText('Self-Consistent Convergence log₁₀ |ΔΦ/Φ|', ox1, padT - 12);
    ctx.fillStyle = p.muted;
    ctx.font = `10px ${UI_MONO}`;
    ctx.fillText('Iteration', ox1 + Math.max(0, panelW / 2 - 26), padT + panelH + 32);

    // Right: Meridional (R, z) cross-section of mock stars + upstream orbits
    const ox2 = padL + panelW + gap;
    ctx.fillStyle = p.panelBg;
    ctx.fillRect(ox2, padT, panelW, panelH);
    ctx.strokeStyle = p.axis;
    ctx.strokeRect(ox2, padT, panelW, panelH);

    const orbitRadii: number[] = [];
    const orbitZs: number[] = [];
    for (const orb of upOrbits) {
      const xs = orb.x_kpc ?? [];
      const ys = orb.y_kpc ?? [];
      const zs = orb.z_kpc ?? [];
      const n = Math.min(xs.length, ys.length, zs.length);
      for (let i = 0; i < n; i++) {
        orbitRadii.push(Math.hypot(xs[i], ys[i]));
        orbitZs.push(Math.abs(zs[i]));
      }
    }

    const rMax = Math.max(10, ...stars.map((s) => s.r_kpc), ...orbitRadii);
    const zMax = Math.max(3, ...stars.map((s) => Math.abs(s.z_kpc)), ...orbitZs);

    // Right panel numeric X & Y ticks
    ctx.strokeStyle = p.grid;
    ctx.fillStyle = p.muted;
    ctx.font = `10px ${UI_MONO}`;
    for (let i = 0; i <= 4; i++) {
      const frac = i / 4;
      const gx = ox2 + panelW * frac;
      const gy = padT + panelH - panelH * frac;
      if (i > 0 && i < 4) {
        ctx.beginPath();
        ctx.moveTo(gx, padT);
        ctx.lineTo(gx, padT + panelH);
        ctx.moveTo(ox2, gy);
        ctx.lineTo(ox2 + panelW, gy);
        ctx.stroke();
      }
      ctx.fillText((rMax * frac).toFixed(1), gx - 10, padT + panelH + 14);
      const zTick = -zMax + 2 * zMax * frac;
      ctx.fillText(zTick.toFixed(1), ox2 - 34, gy + 3);
    }

    for (const s of stars) {
      const px = ox2 + (s.r_kpc / rMax) * panelW;
      const py = padT + panelH * 0.5 - (s.z_kpc / (2 * zMax)) * panelH;
      ctx.fillStyle =
        s.component === 'bulge' ? p.bulge : s.component === 'disk' ? p.disk : p.halo;
      ctx.globalAlpha = upOrbits.length > 0 ? 0.35 : 0.78;
      ctx.beginPath();
      ctx.arc(px, py, 2.4, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;

    if (upOrbits.length > 0) {
      ctx.strokeStyle = p.accent;
      ctx.lineWidth = 1.6;
      for (const orb of upOrbits) {
        const xs = orb.x_kpc ?? [];
        const ys = orb.y_kpc ?? [];
        const zs = orb.z_kpc ?? [];
        const n = Math.min(xs.length, ys.length, zs.length);
        if (n < 2) continue;
        ctx.beginPath();
        for (let i = 0; i < n; i++) {
          const r = Math.hypot(xs[i], ys[i]);
          const px = ox2 + (r / rMax) * panelW;
          const py = padT + panelH * 0.5 - (zs[i] / (2 * zMax)) * panelH;
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.stroke();
      }
    }

    ctx.fillStyle = p.text;
    ctx.font = `600 12px ${UI_SANS}`;
    ctx.fillText('Meridional Mock Sample (R, z)', ox2, padT - 12);
    ctx.fillStyle = p.muted;
    ctx.font = `10px ${UI_MONO}`;
    ctx.fillText('R [kpc]', ox2 + Math.max(0, panelW / 2 - 20), padT + panelH + 32);
  }
}
