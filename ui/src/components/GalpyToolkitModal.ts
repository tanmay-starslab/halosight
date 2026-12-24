import { quantityNote } from '../lib/engineProvenanceLine';
import { triggerBlobDownload } from '../lib/exportUtils';
import { labInputRangeError } from '../lib/labInputRange';
import { API_BASE } from '../api/client';
import { workspaceRouter } from '../state/workspaceRouter';
import { observeElementResize, prepareHiDpiCanvas } from '../utils/canvasHiDpi';
import { escapeHtml, formatSciUnicode } from '../utils/mathFormat';
import { uisfx } from '../utils/uisfx';
import { UI_SANS, UI_MONO } from '../utils/typography';

import { fmtSciExp as fmtSci } from '../utils/safeFormat';
import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { consumeEscapeEvent } from '../lib/modalOverlayGuard';
import { bindRovingTablist, syncRovingTablistState } from '../lib/rovingTablist';
import { LabView } from './LabView';
import { setDetectedOnlyBadge } from '../lib/engineLabel';
import { renderSkeletonCardStack } from '../lib/skeletonMarkup';
import {
  Wave3dRealToolsBar,
  type UploadedDatasetInspection,
  type UpstreamRunResponse,
} from '../lib/wave3dRealTools';
export { fmtSci };
export type GalpyIntegratorKind = 'leapfrog' | 'rk4';

export interface GalpyPotentialConfig {
  bulge_mass_1e10: number;
  bulge_a_kpc: number;
  disk_mass_1e10: number;
  disk_a_kpc: number;
  disk_b_kpc: number;
  halo_mass_1e10: number;
  halo_rs_kpc: number;
  halo_qy: number;
  halo_qz: number;
  include_bar: boolean;
  bar_mass_1e10: number;
  bar_a_kpc: number;
  bar_b_kpc: number;
  bar_c_kpc: number;
  bar_pattern_speed_kms_kpc: number;
  bar_angle_deg: number;
}

export interface GalpyInitialPhaseSpace {
  x_kpc: number;
  y_kpc: number;
  z_kpc: number;
  vx_kms: number;
  vy_kms: number;
  vz_kms: number;
}

export interface GalpyStreamConfig {
  enabled: boolean;
  progenitor_mass_msun: number;
  n_particles: number;
  seed: number;
}

export interface GalpyToolkitRequest {
  preset_id: string;
  potential: GalpyPotentialConfig;
  initial: GalpyInitialPhaseSpace;
  integrator: GalpyIntegratorKind;
  t_total_gyr: number;
  n_steps: number;
  stream: GalpyStreamConfig;
}

export interface GalpyOrbitPoint {
  t_gyr: number;
  x_kpc: number;
  y_kpc: number;
  z_kpc: number;
  r_cyl_kpc: number;
  vx_kms: number;
  vy_kms: number;
  vz_kms: number;
  energy_kms2: number;
  jacobi_kms2: number;
  lz_kpc_kms: number;
}

export interface GalpyRotationCurvePoint {
  r_kpc: number;
  v_total_kms: number;
  v_bulge_kms: number;
  v_disk_kms: number;
  v_halo_kms: number;
  v_bar_kms: number;
}

export interface GalpyActionAngleSummary {
  j_r_kpc_kms: number;
  l_z_kpc_kms: number;
  j_z_kpc_kms: number;
  staeckel_delta_kpc: number;
  omega_r_gyr_inv: number;
  omega_phi_gyr_inv: number;
  omega_z_gyr_inv: number;
  r_peri_kpc: number;
  r_apo_kpc: number;
  eccentricity: number;
  z_max_kpc: number;
  r_guiding_kpc: number;
  energy_initial_kms2: number;
  jacobi_initial_kms2: number;
  max_rel_energy_drift: number;
  max_rel_jacobi_drift: number;
  is_bound: boolean;
  axisymmetric_exact: boolean;
}

export interface GalpyStreamParticle {
  x_kpc: number;
  y_kpc: number;
  z_kpc: number;
  r_cyl_kpc: number;
  vx_kms: number;
  vy_kms: number;
  vz_kms: number;
  energy_kms2: number;
  lz_kpc_kms: number;
  release_t_gyr: number;
  arm: 'leading' | 'trailing' | string;
}

export interface GalpyPreset {
  id: string;
  name: string;
  summary: string;
  request: GalpyToolkitRequest;
}

export interface GalpyBridgeStatus {
  native_engine: string;
  native_available: boolean;
  python_version: string | null;
  galpy_available: boolean;
  galpy_version: string | null;
  gala_available: boolean;
  gala_version: string | null;
  astropy_available: boolean;
  astropy_version: string | null;
  external_bridge_ready: boolean;
  install_command: string;
}

export interface GalpyToolkitResponse {
  preset_id: string;
  integrator: GalpyIntegratorKind;
  t_total_gyr: number;
  n_steps: number;
  v_circ_solar_kms: number;
  escape_vel_solar_kms: number;
  actions: GalpyActionAngleSummary;
  orbit: GalpyOrbitPoint[];
  rotation_curve: GalpyRotationCurvePoint[];
  stream_particles: GalpyStreamParticle[];
  run_galpy_gala_py: string;
  bibtex: string;
  presets: GalpyPreset[];
  elapsed_ms: number;
}

export const GALPY_PRESET_IDS = [
  'solar_circle',
  'gd1_stream',
  'pal5_bar',
  'thick_disk',
  'sgr_triaxial',
] as const;

export function defaultGalpyRequest(): GalpyToolkitRequest {
  return {
    preset_id: 'gd1_stream',
    potential: {
      bulge_mass_1e10: 0.5,
      bulge_a_kpc: 0.6,
      disk_mass_1e10: 6.8,
      disk_a_kpc: 3.0,
      disk_b_kpc: 0.28,
      halo_mass_1e10: 44.14,
      halo_rs_kpc: 16.0,
      halo_qy: 1.0,
      halo_qz: 1.0,
      include_bar: false,
      bar_mass_1e10: 1.0,
      bar_a_kpc: 3.5,
      bar_b_kpc: 1.0,
      bar_c_kpc: 0.4,
      bar_pattern_speed_kms_kpc: 40.0,
      bar_angle_deg: 25.0,
    },
    initial: {
      x_kpc: -12.4,
      y_kpc: 0.8,
      z_kpc: 6.5,
      vx_kms: -65.0,
      vy_kms: -205.0,
      vz_kms: -95.0,
    },
    integrator: 'leapfrog',
    t_total_gyr: 2.5,
    n_steps: 1500,
    stream: {
      enabled: true,
      progenitor_mass_msun: 2.0e4,
      n_particles: 140,
      seed: 101,
    },
  };
}

export function localGalpyPresetRequest(id: string): GalpyToolkitRequest | null {
  const base = defaultGalpyRequest();
  if (id === 'gd1_stream') return base;
  if (id === 'solar_circle') {
    return {
      ...base,
      preset_id: 'solar_circle',
      initial: { x_kpc: 8.2, y_kpc: 0.0, z_kpc: 0.025, vx_kms: -11.1, vy_kms: 232.24, vz_kms: 7.25 },
      integrator: 'leapfrog',
      t_total_gyr: 1.5,
      n_steps: 1200,
      stream: { enabled: false, progenitor_mass_msun: 1.0e4, n_particles: 100, seed: 42 },
    };
  }
  if (id === 'pal5_bar') {
    return {
      ...base,
      preset_id: 'pal5_bar',
      potential: {
        ...base.potential,
        include_bar: true,
        bar_mass_1e10: 1.0,
        bar_a_kpc: 3.5,
        bar_b_kpc: 1.0,
        bar_c_kpc: 0.4,
        bar_pattern_speed_kms_kpc: 40.0,
        bar_angle_deg: 25.0,
      },
      initial: { x_kpc: 8.1, y_kpc: 0.2, z_kpc: 16.5, vx_kms: -48.0, vy_kms: -115.0, vz_kms: -12.0 },
      integrator: 'rk4',
      t_total_gyr: 3.0,
      n_steps: 1800,
      stream: { enabled: true, progenitor_mass_msun: 5.0e4, n_particles: 140, seed: 77 },
    };
  }
  if (id === 'thick_disk') {
    return {
      ...base,
      preset_id: 'thick_disk',
      initial: { x_kpc: 8.0, y_kpc: 0.0, z_kpc: 1.2, vx_kms: 75.0, vy_kms: 155.0, vz_kms: 55.0 },
      integrator: 'leapfrog',
      t_total_gyr: 2.0,
      n_steps: 1500,
      stream: { enabled: false, progenitor_mass_msun: 1.0e4, n_particles: 100, seed: 7 },
    };
  }
  if (id === 'sgr_triaxial') {
    return {
      ...base,
      preset_id: 'sgr_triaxial',
      potential: {
        ...base.potential,
        halo_qy: 0.95,
        halo_qz: 0.85,
      },
      initial: { x_kpc: 17.5, y_kpc: 2.5, z_kpc: -6.5, vx_kms: 230.0, vy_kms: 35.0, vz_kms: 195.0 },
      integrator: 'rk4',
      t_total_gyr: 3.5,
      n_steps: 1800,
      stream: { enabled: true, progenitor_mass_msun: 5.0e7, n_particles: 160, seed: 2025 },
    };
  }
  return null;
}

function parseUploadedGalpyInitial(
  upload: UploadedDatasetInspection,
  fallback: GalpyInitialPhaseSpace,
): GalpyInitialPhaseSpace | null {
  const row0 = upload.preview_rows?.[0];
  if (!row0 || typeof row0 !== 'object') return null;
  const norm = new Map<string, number>();
  for (const [k, v] of Object.entries(row0)) {
    const n = Number(v);
    if (Number.isFinite(n)) norm.set(k.trim().toLowerCase(), n);
  }
  const pick = (names: string[]): number | undefined => {
    for (const name of names) {
      const val = norm.get(name);
      if (val !== undefined) return val;
    }
    return undefined;
  };
  const x = pick(['x_kpc', 'x']);
  const y = pick(['y_kpc', 'y']);
  const r = pick(['r_kpc', 'r', 'r_gal']);
  const z = pick(['z_kpc', 'z']) ?? fallback.z_kpc;
  const vz = pick(['vz_kms', 'vz', 'v_z']) ?? fallback.vz_kms;
  if (x !== undefined && y !== undefined) {
    return {
      x_kpc: x,
      y_kpc: y,
      z_kpc: z,
      vx_kms: pick(['vx_kms', 'vx']) ?? fallback.vx_kms,
      vy_kms: pick(['vy_kms', 'vy']) ?? fallback.vy_kms,
      vz_kms: vz,
    };
  }
  if (r !== undefined) {
    const vr = pick(['vr_kms', 'vr', 'v_r']) ?? 0;
    const vt = pick(['vt_kms', 'vt', 'v_t', 'vphi', 'v_phi']) ?? 220;
    const phiRad = ((pick(['phi_deg', 'phi']) ?? 0) * Math.PI) / 180;
    const c = Math.cos(phiRad);
    const s = Math.sin(phiRad);
    return {
      x_kpc: r * c,
      y_kpc: r * s,
      z_kpc: z,
      vx_kms: vr * c - vt * s,
      vy_kms: vr * s + vt * c,
      vz_kms: vz,
    };
  }
  return null;
}

export function fmtFinite(n: number | null | undefined, digits = 2, fallback = '--'): string {
  if (typeof n !== 'number' || !Number.isFinite(n)) return fallback;
  return n < 0 ? `\u2212${Math.abs(n).toFixed(digits)}` : n.toFixed(digits);
}

export interface GalpyToolkitModalOptions {
  onNotify?: (message: string, sub?: string) => void;
  onPopOut?: () => void;
  onClose?: () => void;
}

type GalpyTabId = 'orbit' | 'rotcurve' | 'conservation' | 'export' | 'lab';

const STYLE_ID = 'galpy-toolkit-modal-styles';

function ensureStyles(): void {
  if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `
.galpy-tk-backdrop {
  position: fixed;
  inset: 0;
  z-index: var(--z-modal, 200);
  display: none;
  align-items: center;
  justify-content: center;
  background: var(--modal-scrim, rgba(6, 7, 10, 0.72));
  padding: 16px;
}
.galpy-tk-backdrop.open { display: flex; }
.galpy-tk-backdrop.popout { padding: 0; background: var(--bg-canvas, #0b0d12); }
.galpy-tk-dialog {
  width: min(1240px, 96vw);
  max-height: 92vh;
  display: flex;
  flex-direction: column;
  background: var(--bg-panel, #11151d);
  color: var(--text-primary, #eef2f8);
  border: 1px solid var(--border-subtle, rgba(255, 255, 255, 0.12));
  border-radius: 12px;
  box-shadow: var(--shadow-modal, 0 24px 64px rgba(0, 0, 0, 0.55));
  overflow: hidden;
  font-family: ${UI_SANS};
}
.galpy-tk-backdrop.popout .galpy-tk-dialog {
  width: 100vw;
  height: var(--vh, 100vh);
  max-height: var(--vh, 100vh);
  border-radius: 0;
  border: none;
}
.galpy-tk-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 14px 18px;
  border-bottom: 1px solid var(--border-subtle, rgba(255, 255, 255, 0.1));
  background: var(--bg-elevated, #151a24);
}
.galpy-tk-title-wrap { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.galpy-tk-title { margin: 0; font-size: 16px; font-weight: 600; letter-spacing: -0.01em; }
.galpy-tk-sub { margin: 0; font-size: 12px; color: var(--text-muted, #9aa6b8); }
.galpy-tk-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.galpy-tk-badge {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 10px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 500;
  border: 1px solid rgba(99, 179, 237, 0.35);
  background: rgba(56, 189, 248, 0.12);
  color: #bae6fd;
}
[data-theme="light"] .galpy-tk-badge {
  border-color: rgba(3, 105, 161, 0.36);
  background: rgba(3, 105, 161, 0.10);
  color: #075985;
}
.galpy-tk-badge.bridge-ready {
  border-color: rgba(74, 222, 128, 0.45);
  background: rgba(34, 197, 94, 0.14);
  color: #bbf7d0;
}
[data-theme="light"] .galpy-tk-badge.bridge-ready {
  border-color: rgba(21, 128, 61, 0.38);
  background: rgba(21, 128, 61, 0.11);
  color: #166534;
}
.galpy-tk-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 28px;
  padding: 6px 11px;
  border-radius: 7px;
  border: 1px solid var(--border-subtle, rgba(255, 255, 255, 0.14));
  background: var(--bg-surface, #1a2130);
  color: var(--text-primary, #eef2f8);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
}
.galpy-tk-btn:hover { background: var(--bg-hover, #232c40); }
.galpy-tk-btn:focus-visible,
.galpy-tk-input:focus-visible,
.galpy-tk-select:focus-visible,
.galpy-tk-tab:focus-visible {
  outline: 2px solid #38bdf8;
  outline-offset: 2px;
}
[data-theme="light"] .galpy-tk-btn:focus-visible,
[data-theme="light"] .galpy-tk-input:focus-visible,
[data-theme="light"] .galpy-tk-select:focus-visible,
[data-theme="light"] .galpy-tk-tab:focus-visible {
  outline-color: #0369a1;
}
.galpy-tk-btn.primary {
  background: #0369a1;
  border-color: #38bdf8;
  color: #ffffff;
}
.galpy-tk-btn.primary:hover { background: #075985; }
[data-theme="light"] .galpy-tk-btn.primary {
  border-color: #075985;
}
.galpy-tk-body {
  display: grid;
  grid-template-columns: 330px 1fr;
  min-height: 0;
  flex: 1;
  overflow: hidden;
}
.galpy-tk-body.galpy-tk-body-lab {
  grid-template-columns: 1fr;
}
.galpy-tk-body.galpy-tk-body-lab .galpy-tk-sidebar,
.galpy-tk-body.galpy-tk-body-lab .galpy-tk-kpis,
.galpy-tk-body.galpy-tk-body-lab .galpy-tk-status-line {
  display: none;
}
@media (max-width: 900px) {
  .galpy-tk-body { grid-template-columns: 1fr; overflow-y: auto; }
}
.galpy-tk-sidebar {
  padding: 14px 16px;
  border-right: 1px solid var(--border-subtle, rgba(255, 255, 255, 0.1));
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 12px;
  background: var(--bg-panel, #11151d);
}
.galpy-tk-group {
  border: 1px solid var(--border-subtle, rgba(255, 255, 255, 0.08));
  border-radius: 8px;
  padding: 10px 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  background: rgba(255, 255, 255, 0.02);
}
[data-theme="light"] .galpy-tk-group {
  background: var(--bg-surface, #fafaf7);
  border-color: rgba(17, 19, 24, 0.13);
}
.galpy-tk-group-title {
  margin: 0;
  font-size: 11px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--text-muted, #9aa6b8);
}
.galpy-tk-grid2 { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
.galpy-tk-grid3 { display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 6px; }
.galpy-tk-field { display: flex; flex-direction: column; gap: 4px; }
.galpy-tk-label { font-size: 11px; color: var(--text-secondary, #cbd5e1); }
.galpy-tk-input, .galpy-tk-select {
  width: 100%;
  box-sizing: border-box;
  min-height: 28px;
  padding: 6px 8px;
  border-radius: 6px;
  border: 1px solid var(--border-subtle, rgba(255, 255, 255, 0.14));
  background: var(--bg-input, #0b0e14);
  color: var(--text-primary, #eef2f8);
  font-size: 12px;
  font-family: ${UI_MONO};
}
.galpy-tk-check {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 28px;
  font-size: 12px;
  color: var(--text-primary, #eef2f8);
  cursor: pointer;
}
.galpy-tk-main {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  padding: 14px 16px;
  gap: 12px;
}
.galpy-tk-kpis {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(135px, 1fr));
  gap: 8px;
}
.galpy-kpi-skeleton {
  grid-column: 1 / -1;
}
.galpy-tk-kpi {
  padding: 8px 10px;
  border-radius: 8px;
  border: 1px solid var(--border-subtle, rgba(255, 255, 255, 0.09));
  background: rgba(255, 255, 255, 0.025);
  display: flex;
  flex-direction: column;
  gap: 2px;
}
[data-theme="light"] .galpy-tk-kpi {
  background: #f4f5f0;
  border-color: rgba(17, 19, 24, 0.14);
}
.galpy-tk-kpi-label { font-size: 11px; color: var(--text-muted, #9aa6b8); }
.galpy-tk-kpi-val { font-size: 14px; font-weight: 600; font-family: ${UI_MONO}; color: var(--text-primary, #f8fafc); }
.galpy-tk-tabs {
  display: flex;
  gap: 6px;
  border-bottom: 1px solid var(--border-subtle, rgba(255, 255, 255, 0.1));
  padding-bottom: 8px;
  flex-wrap: wrap;
}
.galpy-tk-tab {
  min-height: 28px;
  padding: 6px 12px;
  border-radius: 6px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--text-muted, #9aa6b8);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
}
.galpy-tk-tab[aria-selected="true"] {
  background: rgba(56, 189, 248, 0.16);
  border-color: rgba(56, 189, 248, 0.45);
  color: #e0f2fe;
}
[data-theme="light"] .galpy-tk-tab[aria-selected="true"] {
  background: rgba(3, 105, 161, 0.12);
  border-color: rgba(3, 105, 161, 0.42);
  color: #075985;
}
.galpy-tk-stage {
  flex: 1;
  min-height: 300px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  overflow: auto;
}
.galpy-tk-canvas-row {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
  flex: 1;
  min-height: 290px;
}
@media (max-width: 720px) {
  .galpy-tk-canvas-row { grid-template-columns: 1fr; }
}
.galpy-tk-canvas-card {
  border: 1px solid var(--border-subtle, rgba(255, 255, 255, 0.1));
  border-radius: 8px;
  background: #0a0d14;
  padding: 8px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
[data-theme="light"] .galpy-tk-canvas-card {
  background: #ffffff;
  border-color: rgba(17, 19, 24, 0.14);
}
.galpy-tk-canvas-title {
  font-size: 11px;
  font-weight: 600;
  color: var(--text-secondary, #cbd5e1);
  display: flex;
  justify-content: space-between;
}
.galpy-tk-canvas {
  width: 100%;
  height: 280px;
  display: block;
  border-radius: 6px;
}
.galpy-tk-code {
  margin: 0;
  padding: 12px;
  border-radius: 8px;
  background: #090c12;
  border: 1px solid var(--border-subtle, rgba(255, 255, 255, 0.1));
  color: #dbeafe;
  font-family: ${UI_MONO};
  font-size: 11.5px;
  line-height: 1.5;
  overflow: auto;
  max-height: 240px;
  white-space: pre;
}
[data-theme="light"] .galpy-tk-code {
  background: #f4f5f0;
  border-color: rgba(17, 19, 24, 0.14);
  color: #111318;
}
.galpy-tk-status-line {
  font-size: 11px;
  color: var(--text-muted, #9aa6b8);
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 10px;
}
.galpy-tk-error {
  padding: 8px 12px;
  border-radius: 7px;
  background: rgba(239, 68, 68, 0.15);
  border: 1px solid rgba(248, 113, 113, 0.45);
  color: #fecaca;
  font-size: 12px;
}
.galpy-tk-main.is-out-of-date > :is(#galpy-kpis, #galpy-stage) { opacity: 0.35; }
.galpy-tk-input[aria-invalid="true"] { border-color: #f87171; }
[data-theme="light"] .galpy-tk-error {
  background: rgba(220, 38, 38, 0.10);
  border-color: rgba(185, 28, 28, 0.42);
  color: #991b1b;
}
`;
  document.head.appendChild(style);
}

export class GalpyToolkitModal {
  private _rovingTablistCleanups: Array<() => void> = [];
  private _bindRovingTablists(): void {
    this._unbindRovingTablists();
    if (typeof this.el?.querySelectorAll !== 'function') return;
    this._rovingTablistCleanups = Array.from(
      this.el.querySelectorAll<HTMLElement>('[role="tablist"]'),
    ).map((tl) => {
      const tabs = Array.from(tl.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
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
  private readonly opts: GalpyToolkitModalOptions;
  private backdrop: HTMLDivElement;
  private isOpen = false;
  private isPopout = false;
  private req: GalpyToolkitRequest = defaultGalpyRequest();
  private result: GalpyToolkitResponse | null = null;
  private upstreamResult: UpstreamRunResponse | null = null;
  private bridgeStatus: GalpyBridgeStatus | null = null;
  private activeTab: GalpyTabId = 'orbit';
  private errorMessage: string | null = null;
  private isRunning = false;

  private runAbort: AbortController | null = null;
  private statusAbort: AbortController | null = null;
  private runRequestGen = 0;
  private statusRequestGen = 0;

  private readonly onKeyDown = (e: KeyboardEvent): void => {
    if (!e.defaultPrevented && e.key === 'Escape' && this.isOpen && !this.isPopout) {
      consumeEscapeEvent(e);
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      this.close();
    }
  };

  private previouslyFocused: HTMLElement | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private realToolsBar: Wave3dRealToolsBar | null = null;
  private labView: LabView | null = null;

  constructor(opts: GalpyToolkitModalOptions = {}) {
    this.opts = opts;
    ensureStyles();
    this.backdrop = document.createElement('div');
    this.el = this.backdrop;
    this.mount();
    this.resizeObserver = observeElementResize(
      this.q('#galpy-stage') ?? this.backdrop,
      () => {
        if (this.isOpen && (this.result || this.upstreamResult?.result)) this.redrawActiveCanvases();
      },
    );
  }

  public getIsOpen(): boolean {
    return this.isOpen;
  }

  public open(opts?: { popout?: boolean }): void {
    ensureStyles();
    const active = document.activeElement;
    this.previouslyFocused =
      active instanceof HTMLElement && active !== document.body ? active : null;
    this.isPopout = Boolean(opts?.popout);
    this.backdrop.classList.toggle('popout', this.isPopout);
    this.backdrop.classList.add('open');
    this.backdrop.setAttribute('aria-hidden', 'false');
    (this.focusTrap ??= new ModalFocusTrap(this.el)).activate();
    this.isOpen = true;
    document.addEventListener('keydown', this.onKeyDown);
    const dialog = this.backdrop.querySelector<HTMLElement>('[role="dialog"], .galpy-tk-card') ?? this.backdrop;
    if (!dialog.hasAttribute('tabindex')) dialog.setAttribute('tabindex', '-1');
    const firstFocusable = dialog.querySelector<HTMLElement>(
      'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    );
    (firstFocusable ?? dialog).focus();
    uisfx.play('popover-open');
    this._bindRovingTablists();
    void this.fetchBridgeStatus();
    void this.realToolsBar?.refreshEnvStatus();
    void this.runSimulation();
    if (this.activeTab === 'lab') {
      this.renderStage();
    }
  }

  public close(opts?: { silent?: boolean }): void {
    this._unbindRovingTablists();
    this.disposeLabView();
    if (!this.isOpen) {
      this.focusTrap?.deactivate({ restoreFocus: !opts?.silent });
      return;
    }
    this.abortPendingRequests();
    this.setColdLoading(false);
    this.isOpen = false;
    this.backdrop.classList.remove('open');
    this.backdrop.setAttribute('aria-hidden', 'true');
    document.removeEventListener('keydown', this.onKeyDown);
    if (this.focusTrap) {
      this.focusTrap.deactivate({ restoreFocus: !opts?.silent });
    } else if (
      !opts?.silent &&
      this.previouslyFocused &&
      this.previouslyFocused !== document.body &&
      document.contains(this.previouslyFocused)
    ) {
      this.previouslyFocused.focus();
    }
    this.previouslyFocused = null;
    if (!opts?.silent) uisfx.play('popover-close');
    this.opts.onClose?.();
  }

  public destroy(): void {
    this._unbindRovingTablists();
    this.focusTrap?.destroy();
    this.disposeLabView();
    this.close({ silent: true });
    document.removeEventListener('keydown', this.onKeyDown);
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.realToolsBar?.dispose();
    this.realToolsBar = null;
    this.backdrop.remove();
  }

  private ensureLabViewMounted(host: HTMLElement): void {
    if (!this.labView) {
      this.labView = new LabView('galpy-gala', {
        onNotify: this.opts.onNotify,
        onOpenBuiltin: () => {
          this.activeTab = 'orbit';
          this.syncTabState();
          this.renderStage();
        },
      });
      void this.labView.load();
    }
    if (this.labView.el.parentElement !== host) {
      host.replaceChildren(this.labView.el);
    }
  }

  private detachLabView(host: HTMLElement): void {
    if (this.labView && this.labView.el.parentElement === host) {
      this.labView.el.remove();
    }
  }

  private renderBuiltInPendingOrUnavailable(stage: HTMLElement, title: string): void {
    if (this.isRunning) {
      stage.innerHTML = renderSkeletonCardStack({
        label: `Loading ${title} diagnostics`,
        cards: [{ titleWidth: 42, lineWidths: [88, 72] }],
      });
      return;
    }
    const detail = this.errorMessage ?? 'Click Run Simulation to compute built-in diagnostics for this view.';
    stage.innerHTML = `<div class="galpy-tk-canvas-card"><div class="galpy-tk-canvas-title"><span>${escapeHtml(title)}</span><span>Built-in preview</span></div><div class="galpy-tk-status-line" style="padding:0;">${escapeHtml(detail)}</div></div>`;
  }

  private disposeLabView(): void {
    this.labView?.destroy();
    this.labView = null;
  }

  private abortPendingRequests(): void {
    this.isRunning = false;
    if (this.runAbort) {
      this.runAbort.abort();
      this.runAbort = null;
    }
    if (this.statusAbort) {
      this.statusAbort.abort();
      this.statusAbort = null;
    }
    this.runRequestGen += 1;
    this.statusRequestGen += 1;
  }

  private mount(): void {
    const backdrop = this.backdrop;
    backdrop.className = 'galpy-tk-backdrop';
    backdrop.setAttribute('role', 'presentation');
    backdrop.setAttribute('aria-hidden', 'true');
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop && !this.isPopout) {
        this.close();
      }
    });

    backdrop.innerHTML = `
      <div class="galpy-tk-dialog" role="dialog" aria-modal="true" aria-labelledby="galpy-tk-title">
        <header class="galpy-tk-header">
          <div class="galpy-tk-title-wrap">
            <h2 id="galpy-tk-title" class="galpy-tk-title">galpy / gala Galactic Dynamics</h2>
            <p class="galpy-tk-sub">MWPotential2014 + Rotating Bar, Staeckel Actions (J_R, L_z, J_z), Fardal+15 Tidal Streams</p>
          </div>
          <div class="galpy-tk-actions">
            <span id="galpy-tk-bridge-badge" class="galpy-tk-badge" aria-live="polite">Analytical Preview</span>
            <button type="button" class="galpy-tk-btn" id="galpy-tk-export-py" data-cursor="pointer" aria-label="Download run_galpy_gala.py">Export Python</button>
            <button type="button" class="galpy-tk-btn" id="galpy-tk-export-bib" data-cursor="pointer" aria-label="Copy BibTeX citations">BibTeX</button>
            <button type="button" class="galpy-tk-btn" id="galpy-tk-popout" data-cursor="pointer" aria-label="Pop out galpy / gala toolkit">Pop Out</button>
            <button type="button" class="galpy-tk-btn" id="galpy-tk-close" data-cursor="pointer" aria-label="Close galpy / gala toolkit">Close</button>
          </div>
        </header>
        <div data-galpy-realtools-slot></div>

        <div class="galpy-tk-body">
          <aside class="galpy-tk-sidebar" aria-label="Galactic dynamics parameters">
            <div class="galpy-tk-group">
              <h3 class="galpy-tk-group-title">Preset &amp; Integrator</h3>
              <div class="galpy-tk-field">
                <label class="galpy-tk-label" for="galpy-preset">Orbit / Stream Preset</label>
                <select id="galpy-preset" class="galpy-tk-select" data-cursor="pointer">
                  <option value="gd1_stream">GD-1 Retrograde Halo Stream</option>
                  <option value="solar_circle">Solar Neighborhood Disk</option>
                  <option value="pal5_bar">Palomar 5 Barred Potential</option>
                  <option value="thick_disk">Thick-Disk Eccentric Orbit</option>
                  <option value="sgr_triaxial">Triaxial Halo Polar Stream</option>
                </select>
              </div>
              <div class="galpy-tk-grid2">
                <div class="galpy-tk-field">
                  <label class="galpy-tk-label" for="galpy-integrator">Integrator</label>
                  <select id="galpy-integrator" class="galpy-tk-select" data-cursor="pointer">
                    <option value="leapfrog">Leapfrog (Symplectic)</option>
                    <option value="rk4">RK4 (4th Order)</option>
                  </select>
                </div>
                <div class="galpy-tk-field">
                  <label class="galpy-tk-label" for="galpy-t-total">Duration (Gyr)</label>
                  <input id="galpy-t-total" class="galpy-tk-input" type="number" step="0.05" min="0.05" max="10" />
                </div>
              </div>
              <div class="galpy-tk-field">
                <label class="galpy-tk-label" for="galpy-n-steps">Integration Steps</label>
                <input id="galpy-n-steps" class="galpy-tk-input" type="number" step="50" min="50" max="4000" />
              </div>
            </div>

            <div class="galpy-tk-group">
              <h3 class="galpy-tk-group-title">MWPotential2014 + Triaxial Halo</h3>
              <div class="galpy-tk-grid2">
                <div class="galpy-tk-field">
                  <label class="galpy-tk-label" for="galpy-disk-m">Disk M (10¹⁰ M☉)</label>
                  <input id="galpy-disk-m" class="galpy-tk-input" type="number" step="0.2" min="0" max="100" />
                </div>
                <div class="galpy-tk-field">
                  <label class="galpy-tk-label" for="galpy-halo-m">NFW M_h (10¹⁰ M☉)</label>
                  <input id="galpy-halo-m" class="galpy-tk-input" type="number" step="1" min="0" max="500" />
                </div>
                <div class="galpy-tk-field">
                  <label class="galpy-tk-label" for="galpy-halo-qy">Halo q_y</label>
                  <input id="galpy-halo-qy" class="galpy-tk-input" type="number" step="0.05" min="0.5" max="1.5" />
                </div>
                <div class="galpy-tk-field">
                  <label class="galpy-tk-label" for="galpy-halo-qz">Halo q_z</label>
                  <input id="galpy-halo-qz" class="galpy-tk-input" type="number" step="0.05" min="0.5" max="1.5" />
                </div>
              </div>
              <label class="galpy-tk-check" for="galpy-include-bar" data-cursor="pointer">
                <input id="galpy-include-bar" type="checkbox" data-cursor="pointer" />
                <span>Include Rotating Galactic Bar (Long &amp; Murali 1992)</span>
              </label>
              <div class="galpy-tk-grid2">
                <div class="galpy-tk-field">
                  <label class="galpy-tk-label" for="galpy-bar-omega">Pattern Ω_b (km s⁻¹ kpc⁻¹)</label>
                  <input id="galpy-bar-omega" class="galpy-tk-input" type="number" step="2" min="-150" max="150" />
                </div>
                <div class="galpy-tk-field">
                  <label class="galpy-tk-label" for="galpy-bar-mass">Bar M (10¹⁰ M☉)</label>
                  <input id="galpy-bar-mass" class="galpy-tk-input" type="number" step="0.1" min="0" max="20" />
                </div>
              </div>
            </div>

            <div class="galpy-tk-group">
              <h3 class="galpy-tk-group-title">Initial Phase Space (kpc, km s⁻¹)</h3>
              <div class="galpy-tk-grid3">
                <div class="galpy-tk-field">
                  <label class="galpy-tk-label" for="galpy-x0">x (kpc)</label>
                  <input id="galpy-x0" class="galpy-tk-input" type="number" step="0.2" />
                </div>
                <div class="galpy-tk-field">
                  <label class="galpy-tk-label" for="galpy-y0">y (kpc)</label>
                  <input id="galpy-y0" class="galpy-tk-input" type="number" step="0.2" />
                </div>
                <div class="galpy-tk-field">
                  <label class="galpy-tk-label" for="galpy-z0">z (kpc)</label>
                  <input id="galpy-z0" class="galpy-tk-input" type="number" step="0.2" />
                </div>
                <div class="galpy-tk-field">
                  <label class="galpy-tk-label" for="galpy-vx0">v_x</label>
                  <input id="galpy-vx0" class="galpy-tk-input" type="number" step="5" />
                </div>
                <div class="galpy-tk-field">
                  <label class="galpy-tk-label" for="galpy-vy0">v_y</label>
                  <input id="galpy-vy0" class="galpy-tk-input" type="number" step="5" />
                </div>
                <div class="galpy-tk-field">
                  <label class="galpy-tk-label" for="galpy-vz0">v_z</label>
                  <input id="galpy-vz0" class="galpy-tk-input" type="number" step="5" />
                </div>
              </div>
            </div>

            <div class="galpy-tk-group">
              <h3 class="galpy-tk-group-title">Mock Tidal Stream (Fardal+15)</h3>
              <label class="galpy-tk-check" for="galpy-stream-enabled" data-cursor="pointer">
                <input id="galpy-stream-enabled" type="checkbox" data-cursor="pointer" />
                <span>Generate Leading &amp; Trailing Spray</span>
              </label>
              <div class="galpy-tk-grid2">
                <div class="galpy-tk-field">
                  <label class="galpy-tk-label" for="galpy-prog-mass">Progenitor M (M☉)</label>
                  <input id="galpy-prog-mass" class="galpy-tk-input" type="number" step="100" min="100" max="100000000000" />
                </div>
                <div class="galpy-tk-field">
                  <label class="galpy-tk-label" for="galpy-stream-n">Particles (even)</label>
                  <input id="galpy-stream-n" class="galpy-tk-input" type="number" step="2" min="2" max="240" />
                </div>
              </div>
            </div>

            <button type="button" id="galpy-run-btn" class="galpy-tk-btn primary" data-cursor="pointer">Run</button>
          </aside>

          <section class="galpy-tk-main" aria-label="Orbit integration diagnostics and visualizations">
            <div id="galpy-error-box" class="galpy-tk-error" style="display:none;" role="alert"></div>
            <div id="galpy-kpis" class="galpy-tk-kpis" aria-label="Orbital and action-angle metrics"></div>

            <div class="galpy-tk-tabs" role="tablist" aria-label="Visualization views">
              <button type="button" id="galpy-tab-orbit" class="galpy-tk-tab" role="tab" data-tab="orbit" data-cursor="pointer" aria-selected="true" aria-controls="galpy-stage" tabindex="0">Orbit &amp; Stream</button>
              <button type="button" id="galpy-tab-rotcurve" class="galpy-tk-tab" role="tab" data-tab="rotcurve" data-cursor="pointer" aria-selected="false" aria-controls="galpy-stage" tabindex="-1">Rotation Curve</button>
              <button type="button" id="galpy-tab-conservation" class="galpy-tk-tab" role="tab" data-tab="conservation" data-cursor="pointer" aria-selected="false" aria-controls="galpy-stage" tabindex="-1">Jacobi &amp; Actions</button>
              <button type="button" id="galpy-tab-export" class="galpy-tk-tab" role="tab" data-tab="export" data-cursor="pointer" aria-selected="false" aria-controls="galpy-stage" tabindex="-1">Python &amp; BibTeX</button>
              <button type="button" id="galpy-tab-lab" class="galpy-tk-tab" role="tab" data-tab="lab" data-cursor="pointer" aria-selected="false" aria-controls="galpy-stage" tabindex="-1" data-tooltip="Runs galpy and gala itself on your initial phase-space table">Your data</button>
            </div>

            <div id="galpy-stage" class="galpy-tk-stage" role="tabpanel" aria-labelledby="galpy-tab-orbit" tabindex="0"></div>

            <div class="galpy-tk-status-line">
              <span id="galpy-status-text">Ready</span>
              <span id="galpy-timing-text"></span>
            </div>
          </section>
        </div>
      </div>
    `;

    document.body.appendChild(backdrop);
    this.backdrop = backdrop;
    this.syncInputsFromRequest();
    this.syncTabState();
    const rtSlot = this.q<HTMLElement>('[data-galpy-realtools-slot]');
    if (rtSlot) {
      this.realToolsBar = new Wave3dRealToolsBar({
        toolkit: 'galpy',
        envGroup: 'dyn',
        upstreamLabel: 'galpy + gala',
        acceptExtensions: ['.csv', '.tsv', '.txt', '.dat', '.ecsv', '.fits', '.fit', '.json'],
        uploadHint: '6D Phase-Space CSV / FITS',
        getParams: () => {
          this.readInputsIntoRequest();
          return {
            preset_id: this.req.preset_id,
            integrator: this.req.integrator,
            t_max_gyr: this.req.t_total_gyr,
            n_steps: this.req.n_steps,
            include_bar: this.req.potential.include_bar,
            bar_omega_kms_kpc: this.req.potential.bar_pattern_speed_kms_kpc,
            potential: { ...this.req.potential },
            stream: { ...this.req.stream },
            ic: {
              x_kpc: this.req.initial.x_kpc,
              y_kpc: this.req.initial.y_kpc,
              z_kpc: this.req.initial.z_kpc,
              vx_kms: this.req.initial.vx_kms,
              vy_kms: this.req.initial.vy_kms,
              vz_kms: this.req.initial.vz_kms,
            },
          };
        },
        getScriptExport: () =>
          this.result
            ? { filename: 'run_galpy_gala.py', content: this.result.run_galpy_gala_py }
            : null,
        getJsonExport: (_prov, _upload, upstreamResult) => {
          const activeUp =
            upstreamResult?.engine_mode === 'upstream' && upstreamResult.result
              ? upstreamResult.result
              : null;
          if (!this.result && !activeUp) return null;
          return {
            filename: `galpy_${this.req.preset_id}.json`,
            data: activeUp ?? this.result,
          };
        },
        getCsvExport: (_upload, upstreamResult) => {
          const upSamples = upstreamResult?.engine_mode === 'upstream'
            ? (upstreamResult.result?.orbit_samples as Array<Record<string, unknown>> | undefined)
            : undefined;
          if (Array.isArray(upSamples) && upSamples.length > 0) {
            return {
              filename: `galpy_upstream_orbit_${this.req.preset_id}.csv`,
              headers: ['t_gyr', 'x_kpc', 'y_kpc', 'r_kpc', 'z_kpc'],
              rows: upSamples.map((pt) => [
                Number(pt.t_gyr ?? 0),
                Number(pt.x_kpc ?? 0),
                Number(pt.y_kpc ?? 0),
                Number(pt.r_kpc ?? 0),
                Number(pt.z_kpc ?? 0),
              ]),
            };
          }
          if (!this.result) return null;
          return {
            filename: `galpy_orbit_${this.req.preset_id}.csv`,
            headers: [
              't_gyr',
              'x_kpc',
              'y_kpc',
              'z_kpc',
              'r_cyl_kpc',
              'vx_kms',
              'vy_kms',
              'vz_kms',
              'energy_kms2',
              'lz_kpc_kms',
            ],
            rows: this.result.orbit.map((pt) => [
              pt.t_gyr,
              pt.x_kpc,
              pt.y_kpc,
              pt.z_kpc,
              pt.r_cyl_kpc,
              pt.vx_kms,
              pt.vy_kms,
              pt.vz_kms,
              pt.energy_kms2,
              pt.lz_kpc_kms,
            ]),
          };
        },
        onUploadChanged: (upload) => {
          this.upstreamResult = null;
          if (!upload) {
            void this.runSimulation();
            return;
          }
          const parsed = parseUploadedGalpyInitial(upload, this.req.initial);
          if (parsed) {
            this.req.initial = parsed;
            this.syncInputsFromRequest();
            void this.runSimulation();
          }
        },
        onUpstreamResult: (res) => {
          this.applyUpstreamResult(res);
        },
        runInWindow: () => {
          this.upstreamResult = null;
          this.readInputsIntoRequest();
          return this.runSimulation(true);
        },
        onStatusChanged: (mode, label) => {
          const badge = this.q('#galpy-tk-bridge-badge');
          if (!badge) return;
          if (mode === 'upstream') {
            badge.className = 'galpy-tk-badge bridge-ready';
            badge.textContent = label;
          } else {
            this.renderBridgeBadge();
          }
        },
        onNotify: (msg, detail) => this.opts.onNotify?.(msg, detail),
      });
      rtSlot.appendChild(this.realToolsBar.el);
    }

    this.bindEvents();
  }

  private q<T extends HTMLElement>(sel: string): T | null {
    return this.backdrop ? this.backdrop.querySelector<T>(sel) : null;
  }

  private bindEvents(): void {
    this.q('#galpy-tk-close')?.addEventListener('click', () => this.close());
    this.q('#galpy-tk-popout')?.addEventListener('click', () => {
      if (this.opts.onPopOut) {
        this.opts.onPopOut();
      } else {
        workspaceRouter.popOutToolkit('galpy-gala');
      }
    });
    this.q('#galpy-tk-export-py')?.addEventListener('click', () => this.downloadPythonScript());
    this.q('#galpy-tk-export-bib')?.addEventListener('click', () => void this.copyBibtex());
    const runWithInputs = () => {
      this.upstreamResult = null;
      this.readInputsIntoRequest();
      void this.runSimulation();
    };
    this.q('#galpy-run-btn')?.addEventListener('click', runWithInputs);
    // Changed numbers apply on their own, like the other labs.
    this.q('.galpy-tk-sidebar')?.addEventListener('change', (e) => {
      if ((e.target as HTMLElement).id !== 'galpy-preset') runWithInputs();
    });

    this.q<HTMLSelectElement>('#galpy-preset')?.addEventListener('change', (e) => {
      const id = (e.target as HTMLSelectElement).value;
      this.upstreamResult = null;
      const presetReq =
        this.result?.presets.find((p) => p.id === id)?.request ?? localGalpyPresetRequest(id);
      if (presetReq) {
        this.req = structuredClone(presetReq);
        this.syncInputsFromRequest();
        void this.runSimulation();
      } else {
        this.req.preset_id = id;
        void this.runSimulation();
      }
    });

    this.backdrop?.querySelectorAll<HTMLButtonElement>('.galpy-tk-tab').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tab = btn.dataset.tab as GalpyTabId | undefined;
        if (!tab) return;
        this.activeTab = tab;
        this.syncTabState();
        this.renderStage();
      });
    });
  }

  private syncTabState(): void {
    const tabs = Array.from(
      this.backdrop?.querySelectorAll<HTMLButtonElement>('.galpy-tk-tab') ?? [],
    );
    syncRovingTablistState(tabs, (b) => b.dataset.tab === this.activeTab);
    const stage = this.q<HTMLDivElement>('#galpy-stage');
    if (stage) {
      stage.setAttribute('aria-labelledby', `galpy-tab-${this.activeTab}`);
    }
  }

  private applyUpstreamResult(res: UpstreamRunResponse): void {
    if (res.engine_mode !== 'upstream' || !res.result) {
      this.upstreamResult = null;
      return;
    }
    this.upstreamResult = res;
    const up = res.result as Record<string, unknown>;
    const potName = typeof up.potential === 'string' ? up.potential : 'galpy';
    const engineName = typeof up.engine === 'string' ? up.engine : 'galpy';
    this.errorMessage = null;
    this.setColdLoading(false);
    this.renderError();
    this.renderKpis();
    this.renderStage();
    this.updateStatusLine(`Upstream ${engineName} (${potName})`);
  }

  private syncInputsFromRequest(): void {
    const setVal = (id: string, val: string | number) => {
      const el = this.q<HTMLInputElement | HTMLSelectElement>(id);
      if (el) el.value = String(val);
    };
    const setChk = (id: string, val: boolean) => {
      const el = this.q<HTMLInputElement>(id);
      if (el) el.checked = val;
    };
    setVal('#galpy-preset', this.req.preset_id);
    setVal('#galpy-integrator', this.req.integrator);
    setVal('#galpy-t-total', this.req.t_total_gyr);
    setVal('#galpy-n-steps', this.req.n_steps);
    setVal('#galpy-disk-m', this.req.potential.disk_mass_1e10);
    setVal('#galpy-halo-m', this.req.potential.halo_mass_1e10);
    setVal('#galpy-halo-qy', this.req.potential.halo_qy);
    setVal('#galpy-halo-qz', this.req.potential.halo_qz);
    setChk('#galpy-include-bar', this.req.potential.include_bar);
    setVal('#galpy-bar-omega', this.req.potential.bar_pattern_speed_kms_kpc);
    setVal('#galpy-bar-mass', this.req.potential.bar_mass_1e10);
    setVal('#galpy-x0', this.req.initial.x_kpc);
    setVal('#galpy-y0', this.req.initial.y_kpc);
    setVal('#galpy-z0', this.req.initial.z_kpc);
    setVal('#galpy-vx0', this.req.initial.vx_kms);
    setVal('#galpy-vy0', this.req.initial.vy_kms);
    setVal('#galpy-vz0', this.req.initial.vz_kms);
    setChk('#galpy-stream-enabled', this.req.stream.enabled);
    setVal('#galpy-prog-mass', this.req.stream.progenitor_mass_msun);
    setVal('#galpy-stream-n', this.req.stream.n_particles);
  }

  private readInputsIntoRequest(): void {
    const num = (id: string, fallback: number): number => {
      const raw = this.q<HTMLInputElement>(id)?.value.trim();
      if (!raw) return fallback;
      const v = Number(raw);
      return Number.isFinite(v) ? v : fallback;
    };
    const chk = (id: string): boolean => Boolean(this.q<HTMLInputElement>(id)?.checked);

    const integ = this.q<HTMLSelectElement>('#galpy-integrator')?.value;
    this.req.integrator = integ === 'rk4' ? 'rk4' : 'leapfrog';
    this.req.t_total_gyr = num('#galpy-t-total', this.req.t_total_gyr);
    this.req.n_steps = Math.round(num('#galpy-n-steps', this.req.n_steps));
    this.req.potential.disk_mass_1e10 = num('#galpy-disk-m', this.req.potential.disk_mass_1e10);
    this.req.potential.halo_mass_1e10 = num('#galpy-halo-m', this.req.potential.halo_mass_1e10);
    this.req.potential.halo_qy = num('#galpy-halo-qy', this.req.potential.halo_qy);
    this.req.potential.halo_qz = num('#galpy-halo-qz', this.req.potential.halo_qz);
    this.req.potential.include_bar = chk('#galpy-include-bar');
    this.req.potential.bar_pattern_speed_kms_kpc = num(
      '#galpy-bar-omega',
      this.req.potential.bar_pattern_speed_kms_kpc,
    );
    this.req.potential.bar_mass_1e10 = num('#galpy-bar-mass', this.req.potential.bar_mass_1e10);
    this.req.initial.x_kpc = num('#galpy-x0', this.req.initial.x_kpc);
    this.req.initial.y_kpc = num('#galpy-y0', this.req.initial.y_kpc);
    this.req.initial.z_kpc = num('#galpy-z0', this.req.initial.z_kpc);
    this.req.initial.vx_kms = num('#galpy-vx0', this.req.initial.vx_kms);
    this.req.initial.vy_kms = num('#galpy-vy0', this.req.initial.vy_kms);
    this.req.initial.vz_kms = num('#galpy-vz0', this.req.initial.vz_kms);
    this.req.stream.enabled = chk('#galpy-stream-enabled');
    this.req.stream.progenitor_mass_msun = num(
      '#galpy-prog-mass',
      this.req.stream.progenitor_mass_msun,
    );
    this.req.stream.n_particles = Math.round(num('#galpy-stream-n', this.req.stream.n_particles));
  }

  private async fetchBridgeStatus(): Promise<void> {
    if (this.statusAbort) this.statusAbort.abort();
    const ac = new AbortController();
    this.statusAbort = ac;
    const gen = ++this.statusRequestGen;

    try {
      const resp = await fetch(`${API_BASE}/api/toolkits/galpy-gala/status`, {
        signal: ac.signal,
      });
      if (!resp.ok || gen !== this.statusRequestGen || !this.isOpen) return;
      this.bridgeStatus = (await resp.json()) as GalpyBridgeStatus;
      this.renderBridgeBadge();
    } catch {
      // Ignore abort or offline error; native badge remains visible
    }
  }

  private renderBridgeBadge(): void {
    const badge = this.q<HTMLSpanElement>('#galpy-tk-bridge-badge');
    if (!badge) return;
    if (this.realToolsBar?.getEngineMode() === 'upstream') {
      return;
    }
    const s = this.bridgeStatus;
    if (s?.external_bridge_ready) {
      const parts: string[] = [];
      if (s.galpy_available) parts.push(`galpy ${s.galpy_version ?? ''}`.trim());
      if (s.gala_available) parts.push(`gala ${s.gala_version ?? ''}`.trim());
      badge.className = 'galpy-tk-badge bridge-ready';
      setDetectedOnlyBadge(badge, parts.join(', '));
      badge.textContent = `Analytical Preview (${parts.join(', ')} detected)`;
    } else {
      badge.className = 'galpy-tk-badge';
      badge.textContent = 'Analytical Preview';
    }
  }

  private setColdLoading(active: boolean): void {
    if (this.activeTab === 'lab') return;
    const kpis = this.q<HTMLDivElement>('#galpy-kpis');
    if (kpis) {
      if (active) {
        kpis.innerHTML = renderSkeletonCardStack({
          label: 'Computing galpy orbital and action-angle metrics',
          className: 'galpy-kpi-skeleton',
          cards: [{ titleWidth: 46, lineWidths: [84, 68], compact: true }],
        });
      } else if (kpis.innerHTML.includes('cgs-skeleton-stack')) {
        kpis.innerHTML = '';
      }
    }
    const stage = this.q<HTMLDivElement>('#galpy-stage');
    if (stage) {
      if (active) {
        stage.innerHTML = renderSkeletonCardStack({
          label: 'Integrating 3D galactic orbit and tidal stream',
          cards: [
            { titleWidth: 42, lineWidths: [92, 84, 76] },
            { titleWidth: 36, lineWidths: [72, 60], compact: true },
          ],
        });
      } else if (stage.innerHTML.includes('cgs-skeleton-stack')) {
        stage.innerHTML = '';
      }
    }
  }

  private async runSimulation(requireUpstream = false): Promise<void> {
    if (this.runAbort) this.runAbort.abort();
    const ac = new AbortController();
    this.runAbort = ac;
    const gen = ++this.runRequestGen;

    this.errorMessage = labInputRangeError(this.q('.galpy-tk-sidebar'));
    if (this.errorMessage) {
      this.setColdLoading(false);
      this.renderError();
      this.updateStatusLine('Not run');
      this.isRunning = false;
      const btn = this.q<HTMLButtonElement>('#galpy-run-btn');
      if (btn) btn.disabled = false;
      return;
    }
    this.isRunning = true;
    const runBtn = this.q<HTMLButtonElement>('#galpy-run-btn');
    if (runBtn) runBtn.disabled = true;
    this.updateStatusLine('Integrating 3D orbit and Staeckel actions...');
    if (!this.result && !this.upstreamResult?.result) {
      this.setColdLoading(true);
    }

    try {
      const resp = await fetch(`${API_BASE}/api/toolkits/galpy-gala/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(requireUpstream ? { ...this.req, engine_mode: 'upstream' } : this.req),
        signal: ac.signal,
      });
      const data = await resp.json();
      if (gen !== this.runRequestGen || !this.isOpen) return;
      if (!resp.ok) {
        this.setColdLoading(false);
        this.errorMessage = typeof data?.error === 'string' ? data.error : `HTTP ${resp.status}`;
        this.renderError();
        this.updateStatusLine('Integration failed');
        return;
      }
      this.result = data as GalpyToolkitResponse;
      this.setColdLoading(false);
      this.renderError();
      this.renderKpis();
      this.renderStage();
      this.updateStatusLine(
        `Integrated ${this.result.n_steps} steps (${this.result.integrator.toUpperCase()})`,
        `${fmtFinite(this.result.elapsed_ms, 1)} ms`,
      );
    } catch (err) {
      if (gen !== this.runRequestGen || !this.isOpen) return;
      if (err instanceof DOMException && err.name === 'AbortError') return;
      this.setColdLoading(false);
      this.errorMessage = err instanceof Error ? err.message : 'Network error';
      this.renderError();
      this.updateStatusLine('Request failed');
    } finally {
      if (gen === this.runRequestGen) {
        this.isRunning = false;
        const runBtn = this.q<HTMLButtonElement>('#galpy-run-btn');
        if (runBtn) runBtn.disabled = false;
      }
    }
  }

  private updateStatusLine(status: string, timing = ''): void {
    const st = this.q('#galpy-status-text');
    const tm = this.q('#galpy-timing-text');
    if (st) st.textContent = status;
    if (tm) tm.textContent = timing;
  }

  private renderError(): void {
    // The numbers and plots on screen belong to the last run that worked, not to these settings.
    this.q('.galpy-tk-main')?.classList.toggle('is-out-of-date', Boolean(this.errorMessage));
    const box = this.q<HTMLDivElement>('#galpy-error-box');
    if (!box) return;
    if (this.errorMessage) {
      box.style.display = 'block';
      box.textContent = this.errorMessage;
    } else {
      box.style.display = 'none';
      box.textContent = '';
    }
  }

  private renderKpis(): void {
    const container = this.q<HTMLDivElement>('#galpy-kpis');
    if (!container) return;
    const up =
      this.upstreamResult?.engine_mode === 'upstream' && this.upstreamResult.result
        ? (this.upstreamResult.result as Record<string, unknown>)
        : null;
    if (up) {
      const num = (k: string): number | null => {
        const v = Number(up[k]);
        return Number.isFinite(v) ? v : null;
      };
      const items: Array<[string, string]> = [
        ['Engine', typeof up.engine === 'string' ? up.engine : 'galpy'],
        ['L_z (kpc km s⁻¹)', fmtFinite(num('lz_kpc_kms'), 1)],
        ['Energy E (km² s⁻²)', fmtFinite(num('energy_kms2'), 1)],
        ['r_peri / r_apo (kpc)', `${fmtFinite(num('r_peri_kpc'), 2)} / ${fmtFinite(num('r_apo_kpc'), 2)}`],
        ['Eccentricity e', fmtFinite(num('eccentricity'), 3)],
        ['z_max (kpc)', fmtFinite(num('z_max_kpc'), 2)],
        ['v_c(R₀)', `${fmtFinite(num('vcirc_at_r0_kms'), 1)} km s⁻¹`],
        ['Input Source', typeof up.input_source === 'string' ? up.input_source : 'parameters'],
      ];
      container.innerHTML = items
        .map(
          ([label, val]) =>
            `<div class="galpy-tk-kpi"><span class="galpy-tk-kpi-label">${escapeHtml(label)}</span><span class="galpy-tk-kpi-val">${escapeHtml(val)}</span></div>`,
        )
        .join('');
      return;
    }
    if (!this.result) return;
    const a = this.result.actions;
    const items: Array<[string, string]> = [
      [`J_R (kpc km s⁻¹)${quantityNote(this.result, 'actions.j_r_kpc_kms')}`, fmtFinite(a.j_r_kpc_kms, 1)],
      ['L_z (kpc km s⁻¹)', fmtFinite(a.l_z_kpc_kms, 1)],
      [`J_z (kpc km s⁻¹)${quantityNote(this.result, 'actions.j_r_kpc_kms')}`, fmtFinite(a.j_z_kpc_kms, 1)],
      [`r_peri / r_apo (kpc)${quantityNote(this.result, 'orbit')}`, `${fmtFinite(a.r_peri_kpc, 2)} / ${fmtFinite(a.r_apo_kpc, 2)}`],
      ['Eccentricity e', fmtFinite(a.eccentricity, 3)],
      ['z_max (kpc)', fmtFinite(a.z_max_kpc, 2)],
      ['v_c(8 kpc)', `${fmtFinite(this.result.v_circ_solar_kms, 1)} km s⁻¹`],
      ['Max |ΔE_J / E_J|', fmtSci(a.max_rel_jacobi_drift, 1)],
    ];
    container.innerHTML = items
      .map(
        ([label, val]) =>
          `<div class="galpy-tk-kpi"><span class="galpy-tk-kpi-label">${escapeHtml(label)}</span><span class="galpy-tk-kpi-val">${escapeHtml(val)}</span></div>`,
      )
      .join('');
  }

  private getActiveOrbitPoints(): Array<{ x_kpc: number; y_kpc: number; r_cyl_kpc: number; z_kpc: number }> {
    const upSamples =
      this.upstreamResult?.engine_mode === 'upstream'
        ? (this.upstreamResult.result?.orbit_samples as Array<Record<string, unknown>> | undefined)
        : undefined;
    if (Array.isArray(upSamples) && upSamples.length > 0) {
      return upSamples.map((pt) => ({
        x_kpc: Number(pt.x_kpc ?? 0),
        y_kpc: Number(pt.y_kpc ?? 0),
        r_cyl_kpc: Number(pt.r_kpc ?? Math.hypot(Number(pt.x_kpc ?? 0), Number(pt.y_kpc ?? 0))),
        z_kpc: Number(pt.z_kpc ?? 0),
      }));
    }
    return this.result?.orbit ?? [];
  }

  private renderStage(): void {
    const stage = this.q<HTMLDivElement>('#galpy-stage');
    if (!stage) return;
    const isLab = this.activeTab === 'lab';
    this.q('.galpy-tk-body')?.classList.toggle('galpy-tk-body-lab', isLab);
    const badge = this.q<HTMLElement>('#galpy-tk-bridge-badge');
    if (badge) badge.hidden = isLab;
    const rtSlot = this.q<HTMLElement>('[data-galpy-realtools-slot]');
    if (rtSlot) rtSlot.hidden = isLab;
    if (isLab) {
      this.ensureLabViewMounted(stage);
      return;
    }
    this.detachLabView(stage);
    const hasUpstream =
      this.upstreamResult?.engine_mode === 'upstream' && Boolean(this.upstreamResult.result);
    if (!this.result && !hasUpstream) {
      if (this.isRunning) {
        this.setColdLoading(true);
      } else {
        this.setColdLoading(false);
        if (this.errorMessage) {
          this.renderBuiltInPendingOrUnavailable(stage, 'Orbit Integration Unavailable');
        } else {
          stage.replaceChildren();
        }
      }
      return;
    }

    if (this.activeTab === 'orbit') {
      stage.innerHTML = `
        <div class="galpy-tk-canvas-row">
          <div class="galpy-tk-canvas-card">
            <div class="galpy-tk-canvas-title"><span>Galactic Plane (X, Y)</span><span>kpc</span></div>
            <canvas role="img" id="galpy-canvas-xy" class="galpy-tk-canvas" data-cursor="crosshair" width="480" height="300" aria-label="Galpy galpy diagnostic xy plot"></canvas>
          </div>
          <div class="galpy-tk-canvas-card">
            <div class="galpy-tk-canvas-title"><span>Meridional Plane (R, z)</span><span>kpc</span></div>
            <canvas role="img" id="galpy-canvas-rz" class="galpy-tk-canvas" data-cursor="crosshair" width="480" height="300" aria-label="Galpy galpy diagnostic rz plot"></canvas>
          </div>
        </div>
      `;
      this.drawOrbitXY();
      this.drawOrbitRZ();
    } else if (this.activeTab === 'rotcurve') {
      if (!this.result) {
        this.renderBuiltInPendingOrUnavailable(stage, 'Circular Velocity Decomposition v_c(R)');
        return;
      }
      stage.innerHTML = `
        <div class="galpy-tk-canvas-card">
          <div class="galpy-tk-canvas-title"><span>Circular Velocity Decomposition v_c(R)</span><span>km s⁻¹ vs kpc</span></div>
          <canvas role="img" id="galpy-canvas-vc" class="galpy-tk-canvas" data-cursor="crosshair" width="900" height="310" aria-label="Galpy galpy diagnostic vc plot"></canvas>
        </div>
      `;
      this.drawRotationCurve();
    } else if (this.activeTab === 'conservation') {
      if (!this.result) {
        this.renderBuiltInPendingOrUnavailable(stage, 'Jacobi Integral Conservation');
        return;
      }
      const a = this.result.actions;
      stage.innerHTML = `
        <div class="galpy-tk-canvas-card">
          <div class="galpy-tk-canvas-title"><span>Jacobi Integral Conservation ΔE_J / |E_J,0|</span><span>${escapeHtml(this.result.integrator.toUpperCase())}</span></div>
          <canvas role="img" id="galpy-canvas-ej" class="galpy-tk-canvas" data-cursor="crosshair" width="900" height="240" aria-label="Jacobi Integral Conservation ΔE_J / |E_J,0| plot"></canvas>
        </div>
        <div class="galpy-tk-kpis">
          <div class="galpy-tk-kpi"><span class="galpy-tk-kpi-label">Ω_R (Gyr⁻¹)</span><span class="galpy-tk-kpi-val">${escapeHtml(fmtFinite(a.omega_r_gyr_inv, 2))}</span></div>
          <div class="galpy-tk-kpi"><span class="galpy-tk-kpi-label">Ω_φ (Gyr⁻¹)</span><span class="galpy-tk-kpi-val">${escapeHtml(fmtFinite(a.omega_phi_gyr_inv, 2))}</span></div>
          <div class="galpy-tk-kpi"><span class="galpy-tk-kpi-label">Ω_z (Gyr⁻¹)</span><span class="galpy-tk-kpi-val">${escapeHtml(fmtFinite(a.omega_z_gyr_inv, 2))}</span></div>
          <div class="galpy-tk-kpi"><span class="galpy-tk-kpi-label">Staeckel Δ (kpc)</span><span class="galpy-tk-kpi-val">${escapeHtml(fmtFinite(a.staeckel_delta_kpc, 2))}</span></div>
          <div class="galpy-tk-kpi"><span class="galpy-tk-kpi-label">Guiding R_g (kpc)</span><span class="galpy-tk-kpi-val">${escapeHtml(fmtFinite(a.r_guiding_kpc, 2))}</span></div>
          <div class="galpy-tk-kpi"><span class="galpy-tk-kpi-label">v_esc(8 kpc)</span><span class="galpy-tk-kpi-val">${escapeHtml(fmtFinite(this.result.escape_vel_solar_kms, 1))} km s⁻¹</span></div>
        </div>
      `;
      this.drawConservation();
    } else {
      if (!this.result) {
        this.renderBuiltInPendingOrUnavailable(stage, 'Python & BibTeX Export');
        return;
      }
      stage.innerHTML = `
        <div class="galpy-tk-canvas-card">
          <div class="galpy-tk-canvas-title"><span>run_galpy_gala.py (Reproducible External Script)</span><span>gala + galpy</span></div>
          <pre class="galpy-tk-code" tabindex="0">${escapeHtml(this.result.run_galpy_gala_py)}</pre>
        </div>
        <div class="galpy-tk-canvas-card">
          <div class="galpy-tk-canvas-title"><span>BibTeX Citations</span><span>Bovy 2015, Price-Whelan 2017</span></div>
          <pre class="galpy-tk-code" tabindex="0">${escapeHtml(this.result.bibtex)}</pre>
        </div>
      `;
    }
  }

  private redrawActiveCanvases(): void {
    if (this.activeTab === 'lab') return;
    if (!this.result && !this.upstreamResult?.result) return;
    if (this.activeTab === 'orbit') {
      this.drawOrbitXY();
      this.drawOrbitRZ();
    } else if (this.activeTab === 'rotcurve') {
      this.drawRotationCurve();
    } else if (this.activeTab === 'conservation') {
      this.drawConservation();
    }
  }

  private drawOrbitXY(): void {
    const canvas = this.q<HTMLCanvasElement>('#galpy-canvas-xy');
    const orbit = this.getActiveOrbitPoints();
    if (!canvas || orbit.length === 0) return;
    const setup = prepareHiDpiCanvas(canvas, { minSize: 16 });
    if (!setup) return;
    const { ctx, w, h } = setup;
    ctx.fillStyle = '#090d14';
    ctx.fillRect(0, 0, w, h);

    const stream = this.upstreamResult?.engine_mode === 'upstream' ? [] : (this.result?.stream_particles ?? []);
    let lim = 10.0;
    for (const p of orbit) lim = Math.max(lim, Math.abs(p.x_kpc), Math.abs(p.y_kpc));
    for (const s of stream) lim = Math.max(lim, Math.abs(s.x_kpc), Math.abs(s.y_kpc));
    lim *= 1.15;

    const pad = 40;
    const scale = Math.min(w - 2 * pad, h - 2 * pad) / (2 * lim);
    const cx = w / 2;
    const cy = h / 2;
    const sx = (x: number) => cx + x * scale;
    const sy = (y: number) => cy - y * scale;

    // Crosshairs, border frame & numeric axis ticks
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.2)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(pad, cy);
    ctx.lineTo(w - pad, cy);
    ctx.moveTo(cx, pad);
    ctx.lineTo(cx, h - pad);
    ctx.stroke();

    const tickLim = Math.round(lim * 0.5);
    const xTicks = [-tickLim, 0, tickLim];
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.35)';
    ctx.fillStyle = '#94a3b8';
    ctx.font = `10px ${UI_MONO}`;
    for (const tv of xTicks) {
      const tx = sx(tv);
      ctx.beginPath();
      ctx.moveTo(tx, h - pad);
      ctx.lineTo(tx, h - pad + 4);
      ctx.stroke();
      ctx.fillText(`${tv}`, tx - 10, h - pad + 15);
      const ty = sy(tv);
      ctx.beginPath();
      ctx.moveTo(pad - 4, ty);
      ctx.lineTo(pad, ty);
      ctx.stroke();
      ctx.fillText(`${tv}`, 4, ty + 3);
    }
    ctx.fillText('X (kpc)', w - 58, h - 6);
    ctx.fillText('Y (kpc)', 6, pad - 6);

    // Optional bar footprint
    if (this.req.potential.include_bar) {
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(-((this.req.potential.bar_angle_deg * Math.PI) / 180));
      ctx.strokeStyle = 'rgba(251, 191, 36, 0.65)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.ellipse(
        0,
        0,
        this.req.potential.bar_a_kpc * scale,
        this.req.potential.bar_b_kpc * scale,
        0,
        0,
        2 * Math.PI,
      );
      ctx.stroke();
      ctx.restore();
    }

    // Orbit path
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.72)';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    orbit.forEach((p, idx) => {
      const px = sx(p.x_kpc);
      const py = sy(p.y_kpc);
      if (idx === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.stroke();

    // Stream particles
    for (const sp of stream) {
      ctx.fillStyle = sp.arm === 'leading' ? '#f59e0b' : '#a78bfa';
      ctx.beginPath();
      ctx.arc(sx(sp.x_kpc), sy(sp.y_kpc), 2.3, 0, 2 * Math.PI);
      ctx.fill();
    }

    // Start & end markers
    if (orbit.length > 0) {
      const p0 = orbit[0];
      const pEnd = orbit[orbit.length - 1];
      ctx.fillStyle = '#22c55e';
      ctx.beginPath();
      ctx.arc(sx(p0.x_kpc), sy(p0.y_kpc), 4.0, 0, 2 * Math.PI);
      ctx.fill();
      ctx.fillStyle = '#f43f5e';
      ctx.beginPath();
      ctx.arc(sx(pEnd.x_kpc), sy(pEnd.y_kpc), 4.0, 0, 2 * Math.PI);
      ctx.fill();
    }

    ctx.fillStyle = '#94a3b8';
    ctx.font = `11px ${UI_MONO}`;
    ctx.fillText(`Range: \u00b1${lim.toFixed(1)} kpc`, 10, 18);
    if (stream.length > 0) {
      ctx.fillStyle = '#f59e0b';
      ctx.fillText('Leading', w - 130, 18);
      ctx.fillStyle = '#a78bfa';
      ctx.fillText('Trailing', w - 68, 18);
    }
  }

  private drawOrbitRZ(): void {
    const canvas = this.q<HTMLCanvasElement>('#galpy-canvas-rz');
    const orbit = this.getActiveOrbitPoints();
    if (!canvas || orbit.length === 0) return;
    const setup = prepareHiDpiCanvas(canvas, { minSize: 16 });
    if (!setup) return;
    const { ctx, w, h } = setup;
    ctx.fillStyle = '#090d14';
    ctx.fillRect(0, 0, w, h);

    const stream = this.upstreamResult?.engine_mode === 'upstream' ? [] : (this.result?.stream_particles ?? []);
    let rMax = 10.0;
    let zMax = 3.0;
    for (const p of orbit) {
      rMax = Math.max(rMax, p.r_cyl_kpc);
      zMax = Math.max(zMax, Math.abs(p.z_kpc));
    }
    for (const s of stream) {
      rMax = Math.max(rMax, s.r_cyl_kpc);
      zMax = Math.max(zMax, Math.abs(s.z_kpc));
    }
    rMax *= 1.12;
    zMax *= 1.2;

    const padL = 48;
    const padR = 16;
    const padT = 26;
    const padB = 34;
    const plotW = w - padL - padR;
    const plotH = h - padT - padB;
    const sx = (r: number) => padL + (r / rMax) * plotW;
    const sy = (z: number) => padT + plotH * 0.5 - (z / zMax) * (plotH * 0.5);

    ctx.strokeStyle = 'rgba(148, 163, 184, 0.25)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(padL, padT + plotH * 0.5);
    ctx.lineTo(w - padR, padT + plotH * 0.5);
    ctx.moveTo(padL, padT);
    ctx.lineTo(padL, h - padB);
    ctx.lineTo(w - padR, h - padB);
    ctx.stroke();

    // Numeric axis ticks & axis labels
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.35)';
    ctx.fillStyle = '#94a3b8';
    ctx.font = `10px ${UI_MONO}`;
    for (const rTick of [0, rMax * 0.5, rMax]) {
      const tx = sx(rTick);
      ctx.beginPath();
      ctx.moveTo(tx, h - padB);
      ctx.lineTo(tx, h - padB + 4);
      ctx.stroke();
      ctx.fillText(rTick.toFixed(1), Math.max(padL - 4, Math.min(w - padR - 24, tx - 10)), h - padB + 15);
    }
    for (const zTick of [-zMax, 0, zMax]) {
      const ty = sy(zTick);
      ctx.beginPath();
      ctx.moveTo(padL - 4, ty);
      ctx.lineTo(padL, ty);
      ctx.stroke();
      ctx.fillText(zTick.toFixed(1), 4, ty + 3);
    }
    ctx.fillText('R (kpc)', w - 58, h - 4);
    ctx.fillText('z (kpc)', 4, padT - 6);

    ctx.strokeStyle = 'rgba(56, 189, 248, 0.78)';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    orbit.forEach((p, idx) => {
      const px = sx(p.r_cyl_kpc);
      const py = sy(p.z_kpc);
      if (idx === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.stroke();

    for (const sp of stream) {
      ctx.fillStyle = sp.arm === 'leading' ? '#f59e0b' : '#a78bfa';
      ctx.beginPath();
      ctx.arc(sx(sp.r_cyl_kpc), sy(sp.z_kpc), 2.2, 0, 2 * Math.PI);
      ctx.fill();
    }

    ctx.fillStyle = '#94a3b8';
    ctx.font = `11px ${UI_MONO}`;
    ctx.fillText(`R: 0 to ${rMax.toFixed(1)} kpc`, padL + 4, 16);
    ctx.fillText(`z: \u00b1${zMax.toFixed(1)} kpc`, w - 125, 16);
  }

  private drawRotationCurve(): void {
    const canvas = this.q<HTMLCanvasElement>('#galpy-canvas-vc');
    if (!canvas || !this.result) return;
    const setup = prepareHiDpiCanvas(canvas, { minSize: 16 });
    if (!setup) return;
    const { ctx, w, h } = setup;
    ctx.fillStyle = '#090d14';
    ctx.fillRect(0, 0, w, h);

    const rc = this.result.rotation_curve;
    if (rc.length === 0) return;
    const rMax = rc[rc.length - 1].r_kpc;
    let vMax = 250.0;
    for (const pt of rc) vMax = Math.max(vMax, pt.v_total_kms * 1.15);

    const padL = 52;
    const padR = 20;
    const padT = 26;
    const padB = 34;
    const plotW = w - padL - padR;
    const plotH = h - padT - padB;
    const sx = (r: number) => padL + (r / rMax) * plotW;
    const sy = (v: number) => padT + plotH - (v / vMax) * plotH;

    // Grid
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.2)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(padL, padT);
    ctx.lineTo(padL, h - padB);
    ctx.lineTo(w - padR, h - padB);
    ctx.stroke();

    // Solar circle guide at R = 8 kpc
    const xSun = sx(8.0);
    ctx.strokeStyle = 'rgba(250, 204, 21, 0.35)';
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(xSun, padT);
    ctx.lineTo(xSun, h - padB);
    ctx.stroke();
    ctx.setLineDash([]);

    const drawSeries = (getter: (p: GalpyRotationCurvePoint) => number, color: string, lw = 1.8) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = lw;
      ctx.beginPath();
      rc.forEach((pt, idx) => {
        const px = sx(pt.r_kpc);
        const py = sy(getter(pt));
        if (idx === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.stroke();
    };

    drawSeries((p) => p.v_bulge_kms, '#fb7185', 1.4);
    drawSeries((p) => p.v_disk_kms, '#38bdf8', 1.6);
    drawSeries((p) => p.v_halo_kms, '#a78bfa', 1.6);
    if (this.req.potential.include_bar) {
      drawSeries((p) => p.v_bar_kms, '#fbbf24', 1.4);
    }
    drawSeries((p) => p.v_total_kms, '#f8fafc', 2.4);

    // Legend & axes
    ctx.font = `11px ${UI_MONO}`;
    const legend: Array<[string, string]> = [
      ['Total', '#f8fafc'],
      ['Disk', '#38bdf8'],
      ['NFW Halo', '#a78bfa'],
      ['Bulge', '#fb7185'],
    ];
    if (this.req.potential.include_bar) legend.push(['Bar', '#fbbf24']);
    let lx = padL + 10;
    for (const [name, col] of legend) {
      ctx.fillStyle = col;
      ctx.fillText(name, lx, 16);
      lx += name.length * 8 + 18;
    }
    ctx.fillStyle = '#94a3b8';
    ctx.fillText('0', padL - 14, h - padB + 4);
    ctx.fillText(`${Math.round(vMax)}`, 8, padT + 8);
    ctx.fillText('R = 8 kpc', xSun + 4, padT + 14);
    ctx.fillText(`R = ${rMax.toFixed(0)} kpc`, w - 85, h - 10);
  }

  private drawConservation(): void {
    const canvas = this.q<HTMLCanvasElement>('#galpy-canvas-ej');
    if (!canvas || !this.result) return;
    const setup = prepareHiDpiCanvas(canvas, { minSize: 16 });
    if (!setup) return;
    const { ctx, w, h } = setup;
    ctx.fillStyle = '#090d14';
    ctx.fillRect(0, 0, w, h);

    const orbit = this.result.orbit;
    if (orbit.length < 2) return;
    const ej0 = orbit[0].jacobi_kms2;
    const scale = Math.max(Math.abs(ej0), 1.0);
    const drifts = orbit.map((p) => (p.jacobi_kms2 - ej0) / scale);
    let maxAbs = 1e-8;
    for (const d of drifts) maxAbs = Math.max(maxAbs, Math.abs(d));
    maxAbs *= 1.25;

    const padL = 70;
    const padR = 20;
    const padT = 24;
    const padB = 28;
    const plotW = w - padL - padR;
    const plotH = h - padT - padB;
    const tMax = orbit[orbit.length - 1].t_gyr || 1.0;

    ctx.strokeStyle = 'rgba(148, 163, 184, 0.25)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(padL, padT + plotH * 0.5);
    ctx.lineTo(w - padR, padT + plotH * 0.5);
    ctx.moveTo(padL, padT);
    ctx.lineTo(padL, h - padB);
    ctx.stroke();

    ctx.strokeStyle = '#34d399';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    orbit.forEach((p, idx) => {
      const px = padL + (p.t_gyr / tMax) * plotW;
      const py = padT + plotH * 0.5 - (drifts[idx] / maxAbs) * (plotH * 0.45);
      if (idx === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.stroke();

    ctx.fillStyle = '#94a3b8';
    ctx.font = `11px ${UI_MONO}`;
    ctx.fillText(`+${formatSciUnicode(maxAbs, 1)}`, 6, padT + 10);
    ctx.fillText(`\u2212${formatSciUnicode(maxAbs, 1)}`, 6, h - padB);
    ctx.fillText(`t = 0 to ${tMax.toFixed(2)} Gyr`, w - 140, h - 8);
  }

  private downloadPythonScript(): void {
    if (!this.result) return;
    const blob = new Blob([this.result.run_galpy_gala_py], { type: 'text/x-python' });
    triggerBlobDownload(blob, 'run_galpy_gala.py');
    this.opts.onNotify?.('Exported run_galpy_gala.py', 'Reproducible gala + galpy script saved');
  }

  private async copyBibtex(): Promise<void> {
    if (!this.result) return;
    try {
      await navigator.clipboard.writeText(this.result.bibtex);
      this.opts.onNotify?.('Copied BibTeX', 'Bovy (2015), Price-Whelan (2017), Binney (2012), Fardal+15');
    } catch {
      this.opts.onNotify?.('BibTeX ready', 'Open the Python & BibTeX tab to copy');
    }
  }
}
