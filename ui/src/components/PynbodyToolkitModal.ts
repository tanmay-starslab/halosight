import { markQuantities, quantityNote } from '../lib/engineProvenanceLine';
import { triggerBlobDownload } from '../lib/exportUtils';
import { API_BASE } from '../api/client';
import { copyTextToClipboard } from '../lib/kinematics';
import { store } from '../state/store';
import { buildToolkitUrl } from '../state/workspaceRouter';
import { escapeHtml } from '../utils/mathFormat';
import { uisfx } from '../utils/uisfx';
import { iconSvg } from './IconSprite';
import { UI_SANS, UI_MONO } from '../utils/typography';

import { formatFinite } from '../utils/safeFormat';
import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { consumeEscapeEvent } from '../lib/modalOverlayGuard';
import { bindRovingTablist, syncRovingTablistState } from '../lib/rovingTablist';
import { LabView } from './LabView';
import { setDetectedOnlyBadge } from '../lib/engineLabel';
import { Wave3dRealToolsBar } from '../lib/wave3dRealTools';
import { renderSkeletonCardStack, renderSkeletonLines } from '../lib/skeletonMarkup';
import { openPopoutWindow } from '../lib/popoutWindow';
export { formatFinite };
export type SimulationFormat = 'tipsy' | 'gadget' | 'ramses' | 'arepo';
export type AlignmentMode = 'face_on' | 'edge_on' | 'principal_axes';

export interface PynbodyToolkitParams {
  target_name: string;
  sim_format: SimulationFormat;
  snapshot_path: string;
  halo_id: number;
  alignment: AlignmentMode;
  align_radius_kpc: number;
  log_m200_msun: number;
  concentration: number;
  log_mstar_msun: number;
  bulge_fraction: number;
  disk_scale_kpc: number;
  bulge_scale_kpc: number;
  gas_fraction: number;
  sigma_gas_kms: number;
  spin_lambda: number;
  redshift: number;
  n_radial_bins: number;
  r_max_kpc: number;
  tangos_db_name: string;
  n_tree_steps: number;
  major_merger_z: number | null;
}

interface PynbodyPreset {
  id: string;
  name: string;
  simulation: string;
  params: PynbodyToolkitParams;
}

interface AlignmentDiagnostics {
  mode: AlignmentMode;
  mode_label: string;
  align_radius_kpc: number;
  j_star_kpc_kms: number;
  j_gas_kpc_kms: number;
  gas_star_misalignment_deg: number;
  spin_lambda: number;
  axis_ratio_ba: number;
  axis_ratio_ca: number;
  triaxiality: number;
  rotation_matrix: number[][];
}

interface RadialProfilePoint {
  r_kpc: number;
  rho_dm_msun_kpc3: number;
  sigma_star_msun_kpc2: number;
  sigma_gas_msun_kpc2: number;
  v_circ_kms: number;
  v_dm_kms: number;
  v_disk_kms: number;
  v_gas_kms: number;
  v_bulge_kms: number;
  kappa_inv_gyr: number;
  toomre_q_gas: number;
  toomre_q_star: number;
  toomre_q_eff: number;
  sigma_sfr_msun_yr_kpc2: number;
}

interface CircularityBin {
  epsilon: number;
  total_pdf: number;
  thin_disk_pdf: number;
  thick_disk_pdf: number;
  bulge_halo_pdf: number;
}

interface CircularitySummary {
  disk_to_total_kin: number;
  thin_disk_fraction: number;
  bulge_to_total_abadi: number;
  mean_circularity: number;
  bin_width: number;
  bins: CircularityBin[];
}

interface TangosTrackPoint {
  step_index: number;
  redshift: number;
  cosmic_time_gyr: number;
  log_m200_msun: number;
  log_mstar_msun: number;
  log_mbh_msun: number;
  disk_to_total: number;
  spin_lambda: number;
  log_ssfr_inv_yr: number;
  major_merger_event: boolean;
}

interface PynbodyBridgeStatus {
  native_engine: string;
  native_available: boolean;
  python_available: boolean;
  pynbody_available: boolean;
  pynbody_version: string | null;
  tangos_available: boolean;
  tangos_version: string | null;
  external_bridge_ready: boolean;
  install_command: string;
}

interface PynbodyToolkitResponse {
  target_name: string;
  sim_format: SimulationFormat;
  sim_format_label: string;
  halo_id: number;
  redshift: number;
  r200_kpc: number;
  v200_kms: number;
  v_max_kms: number;
  r_vmax_kpc: number;
  r_half_star_kpc: number;
  sfr_total_msun_yr: number;
  depletion_time_gyr: number;
  min_toomre_q: number;
  alignment: AlignmentDiagnostics;
  radial_profile: RadialProfilePoint[];
  circularity: CircularitySummary;
  tangos_track: TangosTrackPoint[];
  run_pynbody_tangos_py: string;
  bibtex: string;
  presets: PynbodyPreset[];
  elapsed_ms: number;
}

export const DEFAULT_PYNBODY_PARAMS: PynbodyToolkitParams = {
  target_name: 'NIHAO g8.26e11 Milky Way Analog',
  sim_format: 'tipsy',
  snapshot_path: 'snapshots/g8.26e11.01024',
  halo_id: 1,
  alignment: 'face_on',
  align_radius_kpc: 10.0,
  log_m200_msun: 12.08,
  concentration: 10.5,
  log_mstar_msun: 10.74,
  bulge_fraction: 0.22,
  disk_scale_kpc: 3.4,
  bulge_scale_kpc: 0.9,
  gas_fraction: 0.14,
  sigma_gas_kms: 14.0,
  spin_lambda: 0.042,
  redshift: 0.0,
  n_radial_bins: 40,
  r_max_kpc: 35.0,
  tangos_db_name: 'nihao_mw.db',
  n_tree_steps: 20,
  major_merger_z: 1.4,
};

export const PYNBODY_PRESET_PARAMS: Readonly<Record<string, PynbodyToolkitParams>> = {
  nihao_mw: DEFAULT_PYNBODY_PARAMS,
  romulus25_etg: {
    target_name: 'Romulus25 Halo 12 Massive ETG',
    sim_format: 'tipsy',
    snapshot_path: 'romulus25/cosmo25p.768sg1bwK1BHe75.008192',
    halo_id: 12,
    alignment: 'principal_axes',
    align_radius_kpc: 15.0,
    log_m200_msun: 12.93,
    concentration: 7.2,
    log_mstar_msun: 11.25,
    bulge_fraction: 0.78,
    disk_scale_kpc: 4.8,
    bulge_scale_kpc: 2.6,
    gas_fraction: 0.03,
    sigma_gas_kms: 48.0,
    spin_lambda: 0.015,
    redshift: 0.05,
    n_radial_bins: 40,
    r_max_kpc: 60.0,
    tangos_db_name: 'romulus25.db',
    n_tree_steps: 22,
    major_merger_z: 0.65,
  },
  fire2_dwarf: {
    target_name: 'FIRE-2 m10q Isolated Dwarf',
    sim_format: 'gadget',
    snapshot_path: 'fire2/m10q_res250/output/snapshot_600.hdf5',
    halo_id: 1,
    alignment: 'face_on',
    align_radius_kpc: 4.0,
    log_m200_msun: 10.54,
    concentration: 13.5,
    log_mstar_msun: 8.45,
    bulge_fraction: 0.18,
    disk_scale_kpc: 1.4,
    bulge_scale_kpc: 0.45,
    gas_fraction: 0.48,
    sigma_gas_kms: 11.0,
    spin_lambda: 0.055,
    redshift: 0.0,
    n_radial_bins: 36,
    r_max_kpc: 16.0,
    tangos_db_name: 'fire2_m10q.db',
    n_tree_steps: 18,
    major_merger_z: null,
  },
  tng50_highz_disk: {
    target_name: 'TNG50 Subhalo 104210 z=2 Disk',
    sim_format: 'arepo',
    snapshot_path: 'tng50/snapdir_033/snap_033.0.hdf5',
    halo_id: 104210,
    alignment: 'edge_on',
    align_radius_kpc: 6.0,
    log_m200_msun: 11.78,
    concentration: 5.5,
    log_mstar_msun: 10.4,
    bulge_fraction: 0.34,
    disk_scale_kpc: 2.1,
    bulge_scale_kpc: 0.7,
    gas_fraction: 0.38,
    sigma_gas_kms: 42.0,
    spin_lambda: 0.048,
    redshift: 2.0,
    n_radial_bins: 40,
    r_max_kpc: 24.0,
    tangos_db_name: 'tng50_subhalos.db',
    n_tree_steps: 16,
    major_merger_z: 2.6,
  },
};

export function resolvePynbodyPresetParams(
  presetId: string,
  serverPresets?: ReadonlyArray<{ id: string; params: PynbodyToolkitParams }>,
): PynbodyToolkitParams | null {
  const fromServer = serverPresets?.find((p) => p.id === presetId);
  if (fromServer) return { ...fromServer.params };
  const fromBuiltIn = PYNBODY_PRESET_PARAMS[presetId];
  return fromBuiltIn ? { ...fromBuiltIn } : null;
}

export interface PynbodyToolkitModalOptions {
  onNotify?: (message: string, sub?: string) => void;
  onClose?: () => void;
}

type ActiveTab = 'profiles' | 'circularity' | 'tangos' | 'export' | 'lab';

const STYLE_ID = 'pynbody-toolkit-modal-styles';

export { ensureStyles as ensurePynbodyToolkitStyles };

function ensureStyles(): void {
  if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `
.pynbody-tk-backdrop {
  position: fixed;
  inset: 0;
  z-index: var(--z-modal, 200);
  display: none;
  align-items: center;
  justify-content: center;
  background: var(--modal-scrim, rgba(6, 7, 10, 0.68));
  padding: 18px;
}
.pynbody-tk-backdrop.open {
  display: flex;
}
.pynbody-tk-backdrop.popout {
  padding: 0;
  background: var(--bg-canvas, #090a0d);
}
.pynbody-tk-card {
  width: min(1320px, 96vw);
  height: min(880px, 94vh);
  display: flex;
  flex-direction: column;
  background: var(--bg-surface-solid, #111216);
  color: var(--text-primary, #f4f5f7);
  border: 1px solid var(--border-strong, rgba(255, 255, 255, 0.18));
  border-radius: 14px;
  box-shadow: var(--shadow-modal, 0 28px 72px rgba(0, 0, 0, 0.8));
  overflow: hidden;
  font-family: var(--font-sans, ${UI_SANS});
}
.pynbody-tk-backdrop.popout .pynbody-tk-card {
  width: 100vw;
  height: var(--vh, 100vh);
  border-radius: 0;
  border: none;
}
.pynbody-tk-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 18px;
  border-bottom: 1px solid var(--border-subtle, rgba(255, 255, 255, 0.1));
  background: var(--bg-elevated, rgba(255, 255, 255, 0.02));
  flex-wrap: wrap;
}
.pynbody-tk-title-wrap {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}
.pynbody-tk-title {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
  letter-spacing: -0.01em;
}
.pynbody-tk-engine-badge {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 3px 9px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 500;
  border: 1px solid rgba(110, 231, 183, 0.35);
  background: rgba(16, 185, 129, 0.12);
  color: #a7f3d0;
}
.pynbody-tk-engine-badge.bridge-ready {
  border-color: rgba(96, 165, 250, 0.45);
  background: rgba(59, 130, 246, 0.16);
  color: #bfdbfe;
}
.pynbody-tk-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.pynbody-tk-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 28px;
  padding: 6px 11px;
  border-radius: 7px;
  border: 1px solid var(--border-subtle, rgba(255, 255, 255, 0.16));
  background: rgba(255, 255, 255, 0.04);
  color: var(--text-primary, #f4f5f7);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
}
.pynbody-tk-btn:hover {
  background: rgba(255, 255, 255, 0.1);
}
.pynbody-tk-btn:focus-visible,
.pynbody-tk-tab:focus-visible,
.pynbody-tk-preset:focus-visible,
.pynbody-tk-input:focus-visible,
.pynbody-tk-range:focus-visible,
.pynbody-tk-select:focus-visible {
  outline: 2px solid #60a5fa;
  outline-offset: 2px;
}
.pynbody-tk-body {
  display: grid;
  grid-template-columns: 310px minmax(0, 1fr);
  flex: 1;
  min-height: 0;
  overflow: hidden;
}
.pynbody-tk-body.pynbody-tk-body-lab {
  grid-template-columns: 1fr;
}
.pynbody-tk-body.pynbody-tk-body-lab .pynbody-tk-sidebar,
.pynbody-tk-body.pynbody-tk-body-lab .pynbody-tk-kpis,
.pynbody-tk-body.pynbody-tk-body-lab .pynbody-tk-status-line {
  display: none;
}
@media (max-width: 920px) {
  .pynbody-tk-body {
    grid-template-columns: 1fr;
    overflow-y: auto;
  }
}
.pynbody-tk-sidebar {
  border-right: 1px solid var(--border-subtle, rgba(255, 255, 255, 0.1));
  padding: 14px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.pynbody-tk-section-title {
  font-size: 11px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--text-secondary, #9ca3af);
  margin: 0 0 6px 0;
}
.pynbody-tk-presets {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 6px;
}
.pynbody-tk-preset {
  min-height: 28px;
  padding: 6px 8px;
  border-radius: 7px;
  border: 1px solid rgba(255, 255, 255, 0.14);
  background: rgba(255, 255, 255, 0.03);
  color: var(--text-primary, #f4f5f7);
  font-size: 11px;
  text-align: left;
  cursor: pointer;
}
.pynbody-tk-preset.active {
  border-color: #60a5fa;
  background: rgba(59, 130, 246, 0.16);
}
.pynbody-tk-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.pynbody-tk-field-row {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  font-size: 12px;
  color: var(--text-secondary, #cbd5e1);
}
.pynbody-tk-field-val {
  font-family: ${UI_MONO};
  font-size: 11px;
  color: var(--text-primary, #f4f5f7);
}
.pynbody-tk-select,
.pynbody-tk-input {
  width: 100%;
  box-sizing: border-box;
  padding: 6px 8px;
  border-radius: 6px;
  border: 1px solid rgba(255, 255, 255, 0.16);
  background: rgba(15, 23, 42, 0.65);
  color: var(--text-primary, #f4f5f7);
  font-size: 12px;
}
.pynbody-tk-range {
  width: 100%;
  accent-color: #60a5fa;
}
.pynbody-tk-main {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  padding: 14px 18px;
  gap: 12px;
  overflow-y: auto;
}
.pynbody-tk-kpis {
  display: grid;
  grid-template-columns: repeat(6, minmax(0, 1fr));
  gap: 8px;
}
@media (max-width: 1100px) {
  .pynbody-tk-kpis {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
}
.pynbody-tk-kpi {
  padding: 9px 10px;
  border-radius: 8px;
  border: 1px solid rgba(255, 255, 255, 0.1);
  background: rgba(255, 255, 255, 0.025);
}
.pynbody-tk-kpi-label {
  font-size: 11px;
  color: var(--text-secondary, #9ca3af);
  margin-bottom: 3px;
}
.pynbody-tk-kpi-val {
  font-family: ${UI_MONO};
  font-size: 14px;
  font-weight: 600;
  color: var(--text-primary, #f4f5f7);
}
.pynbody-tk-tablist {
  display: flex;
  gap: 6px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.1);
  padding-bottom: 8px;
}
.pynbody-tk-tab {
  min-height: 28px;
  min-width: 24px;
  padding: 6px 12px;
  border-radius: 7px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--text-secondary, #9ca3af);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
}
.pynbody-tk-tab[aria-selected="true"] {
  border-color: rgba(96, 165, 250, 0.45);
  background: rgba(59, 130, 246, 0.16);
  color: #f4f5f7;
}
.pynbody-tk-panel {
  flex: 1;
  min-height: 360px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.pynbody-tk-panel[hidden] {
  display: none;
}
.pynbody-tk-canvas-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
  flex: 1;
  min-height: 340px;
}
@media (max-width: 980px) {
  .pynbody-tk-canvas-grid {
    grid-template-columns: 1fr;
  }
}
.pynbody-tk-canvas-box {
  position: relative;
  border: 1px solid rgba(255, 255, 255, 0.1);
  border-radius: 10px;
  background: rgba(8, 10, 15, 0.85);
  padding: 10px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.pynbody-tk-canvas-skeleton {
  position: absolute;
  inset: 34px 10px 10px;
  z-index: 2;
  display: flex;
  align-items: center;
  padding: 10px;
  border-radius: 6px;
  background: rgba(8, 10, 15, 0.94);
}
.pynbody-tk-canvas-skeleton[hidden] {
  display: none;
}
[data-theme='light'] .pynbody-tk-canvas-skeleton {
  background: var(--bg-canvas, #ebebe5);
}
.pynbody-tk-canvas-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-primary, #e5e7eb);
}
.pynbody-tk-canvas {
  width: 100%;
  height: 290px;
  display: block;
}
.pynbody-tk-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 12px;
  font-family: ${UI_MONO};
}
.pynbody-tk-table th,
.pynbody-tk-table td {
  padding: 6px 8px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.08);
  text-align: left;
}
.pynbody-tk-table th {
  color: var(--text-secondary, #9ca3af);
  font-weight: 500;
}
.pynbody-tk-code {
  margin: 0;
  padding: 12px;
  border-radius: 8px;
  border: 1px solid rgba(255, 255, 255, 0.1);
  background: rgba(5, 7, 12, 0.9);
  color: #e2e8f0;
  font-family: ${UI_MONO};
  font-size: 11.5px;
  line-height: 1.5;
  overflow: auto;
  max-height: 260px;
  white-space: pre;
}
.pynbody-tk-status-line {
  font-size: 11.5px;
  color: var(--text-secondary, #9ca3af);
}
[data-theme='light'] .pynbody-tk-header {
  background: var(--bg-surface-2, rgba(233, 233, 226, 0.94));
  border-bottom-color: var(--border-hairline, rgba(17, 19, 24, 0.13));
}
[data-theme='light'] .pynbody-tk-engine-badge {
  border-color: rgba(21, 128, 61, 0.38);
  background: rgba(22, 163, 74, 0.12);
  color: #166534;
}
[data-theme='light'] .pynbody-tk-engine-badge.bridge-ready {
  border-color: rgba(29, 78, 216, 0.38);
  background: rgba(37, 99, 235, 0.12);
  color: #1e40af;
}
[data-theme='light'] .pynbody-tk-btn {
  background: var(--bg-input, #ffffff);
  border-color: var(--border-strong, rgba(17, 19, 24, 0.25));
  color: var(--text-primary, #111318);
}
[data-theme='light'] .pynbody-tk-btn:hover {
  background: var(--bg-hover, rgba(17, 19, 24, 0.055));
}
[data-theme='light'] .pynbody-tk-preset {
  background: var(--bg-surface, rgba(250, 250, 247, 0.96));
  border-color: var(--border-hairline, rgba(17, 19, 24, 0.13));
  color: var(--text-primary, #111318);
}
[data-theme='light'] .pynbody-tk-preset.active {
  border-color: #1d4ed8;
  background: rgba(37, 99, 235, 0.12);
  color: #1e3a8a;
}
[data-theme='light'] .pynbody-tk-select,
[data-theme='light'] .pynbody-tk-input {
  background: var(--bg-input, #ffffff);
  border-color: var(--border-strong, rgba(17, 19, 24, 0.25));
  color: var(--text-primary, #111318);
}
[data-theme='light'] .pynbody-tk-kpi {
  background: var(--bg-surface-2, rgba(233, 233, 226, 0.94));
  border-color: var(--border-hairline, rgba(17, 19, 24, 0.13));
}
[data-theme='light'] .pynbody-tk-tablist {
  border-bottom-color: var(--border-hairline, rgba(17, 19, 24, 0.13));
}
[data-theme='light'] .pynbody-tk-tab[aria-selected="true"] {
  border-color: rgba(29, 78, 216, 0.45);
  background: rgba(37, 99, 235, 0.12);
  color: #1e3a8a;
}
[data-theme='light'] .pynbody-tk-canvas-box {
  background: var(--bg-canvas, #ebebe5);
  border-color: var(--border-hairline, rgba(17, 19, 24, 0.13));
}
[data-theme='light'] .pynbody-tk-canvas-title {
  color: var(--text-primary, #111318);
}
[data-theme='light'] .pynbody-tk-table th,
[data-theme='light'] .pynbody-tk-table td {
  border-bottom-color: var(--border-hairline, rgba(17, 19, 24, 0.13));
}
[data-theme='light'] .pynbody-tk-code {
  background: var(--bg-canvas, #f3f3ef);
  border-color: var(--border-hairline, rgba(17, 19, 24, 0.13));
  color: var(--text-primary, #111318);
}
[data-theme='light'] .pynbody-tk-btn:focus-visible,
[data-theme='light'] .pynbody-tk-tab:focus-visible,
[data-theme='light'] .pynbody-tk-preset:focus-visible,
[data-theme='light'] .pynbody-tk-input:focus-visible,
[data-theme='light'] .pynbody-tk-select:focus-visible {
  outline-color: var(--focus-ring);
}
`;
  document.head.appendChild(style);
}

export class PynbodyToolkitModal {
  private _rovingTablistCleanups: Array<() => void> = [];
  private _bindRovingTablists(): void {
    this._unbindRovingTablists();
    if (typeof this.el?.querySelectorAll !== 'function') return;
    this._rovingTablistCleanups = Array.from(
      this.el.querySelectorAll<HTMLElement>('[role="tablist"]'),
    ).map((tl) => {
      const tabs = Array.from(tl.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
      syncRovingTablistState(tabs, (btn) => btn.dataset.tab === this.activeTab);
      return bindRovingTablist(tl);
    });
  }
  private _unbindRovingTablists(): void {
    if (Array.isArray(this._rovingTablistCleanups)) {
      for (const fn of this._rovingTablistCleanups) fn();
    }
    this._rovingTablistCleanups = [];
  }
  public readonly el: HTMLElement;
  private focusTrap: ModalFocusTrap | null = null;
  private readonly opts: PynbodyToolkitModalOptions;
  private backdrop: HTMLElement | null = null;
  private isOpen = false;
  private isPopout = false;
  private activeTab: ActiveTab = 'profiles';
  private labView: LabView | null = null;
  private params: PynbodyToolkitParams = { ...DEFAULT_PYNBODY_PARAMS };
  private activePresetId = 'nihao_mw';
  private pendingPresetId: string | null = null;
  private lastResponse: PynbodyToolkitResponse | null = null;
  private bridgeStatus: PynbodyBridgeStatus | null = null;
  private abortCtrl: AbortController | null = null;
  private statusAbortCtrl: AbortController | null = null;
  private fetchTimer: ReturnType<typeof setTimeout> | null = null;
  private requestGen = 0;
  private previouslyFocused: HTMLElement | null = null;
  private realToolsBar: Wave3dRealToolsBar | null = null;
  private readonly keydownHandler = (e: KeyboardEvent): void => {
    if (!e.defaultPrevented && this.isOpen && e.key === 'Escape' && !this.isPopout) {
      consumeEscapeEvent(e);
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      this.close();
    }
  };

  constructor(opts: PynbodyToolkitModalOptions = {}) {
    this.opts = opts;
    ensureStyles();
    this.el = document.createElement('div');
    this.el.className = 'pynbody-tk-backdrop';
    this.el.setAttribute('role', 'dialog');
    this.el.setAttribute('aria-modal', 'true');
    this.el.setAttribute('aria-hidden', 'true');
    this.el.setAttribute('aria-labelledby', 'pynbody-tk-title');
    this.mount();
  }

  public open(options?: { popout?: boolean; presetId?: string }): void {
    ensureStyles();
    const active = document.activeElement;
    this.previouslyFocused =
      active instanceof HTMLElement && active !== document.body ? active : null;
    this.isPopout = Boolean(options?.popout);
    this.isOpen = true;
    this.backdrop?.classList.add('open');
    this.backdrop?.classList.toggle('popout', this.isPopout);
    this.backdrop?.setAttribute('aria-hidden', 'false');
    (this.focusTrap ??= new ModalFocusTrap(this.el, {
      onEscape: () => {
        if (this.isOpen && !this.isPopout) {
          this.close();
        }
      },
    })).activate();
    document.addEventListener('keydown', this.keydownHandler);
    const dialog = this.backdrop?.querySelector<HTMLElement>('.pynbody-tk-card') ?? this.backdrop;
    if (dialog) {
      if (!dialog.hasAttribute('tabindex')) dialog.setAttribute('tabindex', '-1');
      const firstFocusable = dialog.querySelector<HTMLElement>(
        'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      );
      (firstFocusable ?? dialog).focus();
    }
    uisfx.play('popover-open');

    if (options?.presetId) {
      const resolved = resolvePynbodyPresetParams(options.presetId, this.lastResponse?.presets);
      if (resolved) {
        this.activePresetId = options.presetId;
        this.params = resolved;
        this.pendingPresetId = null;
        this.syncControlsFromParams();
      } else {
        this.pendingPresetId = options.presetId;
      }
    } else {
      this.pendingPresetId = null;
    }
    void this.fetchBridgeStatus();
    void this.realToolsBar?.refreshEnvStatus();
    void this.runModel();
    this._bindRovingTablists();
    if (this.activeTab === 'lab') {
      this.switchTab('lab');
    }
  }

  public close(opts?: { silent?: boolean }): void {
    this._unbindRovingTablists();
    this.disposeLabView();
    if (!this.isOpen) {
      this.focusTrap?.deactivate({ restoreFocus: !opts?.silent });
      return;
    }
    this.isOpen = false;
    this.pendingPresetId = null;
    if (this.fetchTimer !== null) {
      clearTimeout(this.fetchTimer);
      this.fetchTimer = null;
    }
    this.abortCtrl?.abort();
    this.abortCtrl = null;
    this.statusAbortCtrl?.abort();
    this.statusAbortCtrl = null;
    this.requestGen += 1;
    document.removeEventListener('keydown', this.keydownHandler);
    this.backdrop?.classList.remove('open');
    this.backdrop?.setAttribute('aria-hidden', 'true');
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
    uisfx.play('popover-close');
    this.opts.onClose?.();
  }

  public destroy(): void {
    this._unbindRovingTablists();
    this.disposeLabView();
    this.focusTrap?.destroy();
    this.close();
    document.removeEventListener('keydown', this.keydownHandler);
    this.realToolsBar?.dispose();
    this.realToolsBar = null;
    this.el.remove();
    this.backdrop = null;
  }

  public isModalOpen(): boolean {
    return this.isOpen;
  }

  private mount(): void {
    const backdrop = this.el;

    backdrop.innerHTML = `
      <div class="pynbody-tk-card">
        <header class="pynbody-tk-header">
          <div class="pynbody-tk-title-wrap">
            <h2 id="pynbody-tk-title" class="pynbody-tk-title">pynbody / Tangos Halo &amp; Disk Profiler</h2>
            <span class="pynbody-tk-engine-badge" data-slot="engine" aria-live="polite">Analytical Preview</span>
          </div>
          <div class="pynbody-tk-actions">
            <button type="button" class="pynbody-tk-btn" data-action="export-py" data-cursor="pointer">Export Python Script</button>
            <button type="button" class="pynbody-tk-btn" data-action="copy-bibtex" data-cursor="pointer">Copy BibTeX</button>
            <button type="button" class="pynbody-tk-btn" data-action="popout" data-cursor="pointer">Pop Out</button>
            <button type="button" class="pynbody-tk-btn" data-action="close" data-cursor="pointer" aria-label="Close pynbody Tangos toolkit">
              ${iconSvg('close', 14)} Close
            </button>
          </div>
        </header>
        <div data-pynbody-realtools-slot></div>

        <div class="pynbody-tk-body">
          <aside class="pynbody-tk-sidebar" aria-label="Simulation Halo and Disk Controls">
            <div>
              <h3 class="pynbody-tk-section-title">Simulation Presets</h3>
              <div class="pynbody-tk-presets" data-slot="presets">
                <button type="button" class="pynbody-tk-preset active" data-preset="nihao_mw" data-cursor="pointer">NIHAO MW Disk</button>
                <button type="button" class="pynbody-tk-preset" data-preset="romulus25_etg" data-cursor="pointer">Romulus25 ETG</button>
                <button type="button" class="pynbody-tk-preset" data-preset="fire2_dwarf" data-cursor="pointer">FIRE-2 Dwarf</button>
                <button type="button" class="pynbody-tk-preset" data-preset="tng50_highz_disk" data-cursor="pointer">TNG50 z=2 Disk</button>
              </div>
            </div>

            <div class="pynbody-tk-field">
              <label for="pynbody-target" class="pynbody-tk-field-row">Target Label</label>
              <input id="pynbody-target" type="text" class="pynbody-tk-input" data-ctrl="target_name"
                aria-label="Human-readable simulation target label" value="NIHAO g8.26e11 Milky Way Analog" />
            </div>

            <div class="pynbody-tk-field">
              <label for="pynbody-format" class="pynbody-tk-field-row">Snapshot Format</label>
              <select id="pynbody-format" class="pynbody-tk-select" data-ctrl="sim_format" data-cursor="pointer">
                <option value="tipsy">Tipsy / ChaNGa / GASOLINE2</option>
                <option value="gadget">Gadget / GIZMO HDF5</option>
                <option value="ramses">RAMSES AMR</option>
                <option value="arepo">AREPO / IllustrisTNG HDF5</option>
              </select>
            </div>

            <div class="pynbody-tk-field">
              <label for="pynbody-snap-path" class="pynbody-tk-field-row">Snapshot Path</label>
              <input id="pynbody-snap-path" type="text" class="pynbody-tk-input" data-ctrl="snapshot_path"
                aria-label="Relative simulation snapshot path" value="snapshots/g8.26e11.01024" />
            </div>

            <div class="pynbody-tk-field">
              <label for="pynbody-halo-id" class="pynbody-tk-field-row">Halo Catalog ID</label>
              <input id="pynbody-halo-id" type="number" class="pynbody-tk-input" data-ctrl="halo_id"
                aria-label="Halo catalog ID" min="0" max="10000000" step="1" value="1" />
            </div>

            <div class="pynbody-tk-field">
              <label for="pynbody-align" class="pynbody-tk-field-row">Alignment Frame</label>
              <select id="pynbody-align" class="pynbody-tk-select" data-ctrl="alignment" data-cursor="pointer">
                <option value="face_on">Face-On (L along +z)</option>
                <option value="edge_on">Edge-On (L along +y)</option>
                <option value="principal_axes">Principal Inertia Axes</option>
              </select>
            </div>

            <div class="pynbody-tk-field">
              <div class="pynbody-tk-field-row">
                <label for="pynbody-align-r">Alignment Radius R<sub>align</sub> (kpc)</label>
                <span class="pynbody-tk-field-val" data-val="align_radius_kpc">10.0</span>
              </div>
              <input id="pynbody-align-r" type="range" class="pynbody-tk-range" data-ctrl="align_radius_kpc"
                aria-label="Angular momentum alignment radius in kiloparsecs" min="1" max="50" step="0.5" value="10.0" />
            </div>

            <div class="pynbody-tk-field">
              <div class="pynbody-tk-field-row">
                <label for="pynbody-m200">log\u2081\u2080(M\u2082\u2080\u2080 / M\u2609)</label>
                <span class="pynbody-tk-field-val" data-val="log_m200_msun">12.08</span>
              </div>
              <input id="pynbody-m200" type="range" class="pynbody-tk-range" data-ctrl="log_m200_msun"
                aria-label="Virial mass log10 M200 in solar masses" min="9.5" max="14.5" step="0.05" value="12.08" />
            </div>

            <div class="pynbody-tk-field">
              <div class="pynbody-tk-field-row">
                <label for="pynbody-conc">NFW Concentration c\u2082\u2080\u2080</label>
                <span class="pynbody-tk-field-val" data-val="concentration">10.5</span>
              </div>
              <input id="pynbody-conc" type="range" class="pynbody-tk-range" data-ctrl="concentration"
                aria-label="NFW halo concentration" min="3" max="22" step="0.5" value="10.5" />
            </div>

            <div class="pynbody-tk-field">
              <div class="pynbody-tk-field-row">
                <label for="pynbody-mstar">log\u2081\u2080(M\u22c6 / M\u2609)</label>
                <span class="pynbody-tk-field-val" data-val="log_mstar_msun">10.74</span>
              </div>
              <input id="pynbody-mstar" type="range" class="pynbody-tk-range" data-ctrl="log_mstar_msun"
                aria-label="Stellar mass log10 Mstar in solar masses" min="7.5" max="12.0" step="0.05" value="10.74" />
            </div>

            <div class="pynbody-tk-field">
              <div class="pynbody-tk-field-row">
                <label for="pynbody-bt">Bulge Fraction B/T</label>
                <span class="pynbody-tk-field-val" data-val="bulge_fraction">0.22</span>
              </div>
              <input id="pynbody-bt" type="range" class="pynbody-tk-range" data-ctrl="bulge_fraction"
                aria-label="Intrinsic bulge to total mass fraction" min="0.0" max="0.92" step="0.02" value="0.22" />
            </div>

            <div class="pynbody-tk-field">
              <div class="pynbody-tk-field-row">
                <label for="pynbody-rd">Disk Scale Length R<sub>d</sub> (kpc)</label>
                <span class="pynbody-tk-field-val" data-val="disk_scale_kpc">3.4</span>
              </div>
              <input id="pynbody-rd" type="range" class="pynbody-tk-range" data-ctrl="disk_scale_kpc"
                aria-label="Exponential disk scale length in kiloparsecs" min="0.6" max="10.0" step="0.1" value="3.4" />
            </div>

            <div class="pynbody-tk-field">
              <div class="pynbody-tk-field-row">
                <label for="pynbody-ab">Bulge Scale Radius a<sub>b</sub> (kpc)</label>
                <span class="pynbody-tk-field-val" data-val="bulge_scale_kpc">0.90</span>
              </div>
              <input id="pynbody-ab" type="range" class="pynbody-tk-range" data-ctrl="bulge_scale_kpc"
                aria-label="Hernquist bulge scale radius in kiloparsecs" min="0.2" max="8.0" step="0.05" value="0.90" />
            </div>

            <div class="pynbody-tk-field">
              <div class="pynbody-tk-field-row">
                <label for="pynbody-fgas">Cold Gas Fraction f<sub>gas</sub></label>
                <span class="pynbody-tk-field-val" data-val="gas_fraction">0.14</span>
              </div>
              <input id="pynbody-fgas" type="range" class="pynbody-tk-range" data-ctrl="gas_fraction"
                aria-label="Cold gas mass fraction" min="0.01" max="0.70" step="0.01" value="0.14" />
            </div>

            <div class="pynbody-tk-field">
              <div class="pynbody-tk-field-row">
                <label for="pynbody-siggas">Gas Dispersion &sigma;<sub>gas</sub> (km s<sup>&minus;1</sup>)</label>
                <span class="pynbody-tk-field-val" data-val="sigma_gas_kms">14.0</span>
              </div>
              <input id="pynbody-siggas" type="range" class="pynbody-tk-range" data-ctrl="sigma_gas_kms"
                aria-label="Gas radial velocity dispersion in km per second" min="6" max="80" step="1" value="14" />
            </div>

            <div class="pynbody-tk-field">
              <div class="pynbody-tk-field-row">
                <label for="pynbody-spin">Halo Spin &lambda;&prime;</label>
                <span class="pynbody-tk-field-val" data-val="spin_lambda">0.042</span>
              </div>
              <input id="pynbody-spin" type="range" class="pynbody-tk-range" data-ctrl="spin_lambda"
                aria-label="Bullock halo spin parameter lambda prime" min="0.005" max="0.15" step="0.005" value="0.042" />
            </div>

            <div class="pynbody-tk-field">
              <div class="pynbody-tk-field-row">
                <label for="pynbody-nbins">Radial Profile Bins</label>
                <span class="pynbody-tk-field-val" data-val="n_radial_bins">40</span>
              </div>
              <input id="pynbody-nbins" type="range" class="pynbody-tk-range" data-ctrl="n_radial_bins"
                aria-label="Number of logarithmic radial profile bins" min="16" max="80" step="2" value="40" />
            </div>

            <div class="pynbody-tk-field">
              <div class="pynbody-tk-field-row">
                <label for="pynbody-rmax">Max Radius R<sub>max</sub> (kpc)</label>
                <span class="pynbody-tk-field-val" data-val="r_max_kpc">35.0</span>
              </div>
              <input id="pynbody-rmax" type="range" class="pynbody-tk-range" data-ctrl="r_max_kpc"
                aria-label="Maximum radial profile extent in kiloparsecs" min="5" max="300" step="1" value="35" />
            </div>

            <div class="pynbody-tk-field">
              <label for="pynbody-tangos-db" class="pynbody-tk-field-row">Tangos DB Name</label>
              <input id="pynbody-tangos-db" type="text" class="pynbody-tk-input" data-ctrl="tangos_db_name"
                aria-label="Tangos SQLite database identifier" value="nihao_mw.db" />
            </div>

            <div class="pynbody-tk-field">
              <div class="pynbody-tk-field-row">
                <label for="pynbody-tree-steps">Merger Tree Steps</label>
                <span class="pynbody-tk-field-val" data-val="n_tree_steps">20</span>
              </div>
              <input id="pynbody-tree-steps" type="range" class="pynbody-tk-range" data-ctrl="n_tree_steps"
                aria-label="Number of Tangos merger-tree progenitor steps" min="8" max="32" step="1" value="20" />
            </div>

            <div class="pynbody-tk-field">
              <div class="pynbody-tk-field-row">
                <label for="pynbody-z">Snapshot Redshift z</label>
                <span class="pynbody-tk-field-val" data-val="redshift">0.00</span>
              </div>
              <input id="pynbody-z" type="range" class="pynbody-tk-range" data-ctrl="redshift"
                aria-label="Snapshot redshift" min="0.0" max="4.0" step="0.05" value="0.0" />
            </div>

            <div class="pynbody-tk-field">
              <div class="pynbody-tk-field-row">
                <label for="pynbody-mergerz">Major Merger z</label>
                <span class="pynbody-tk-field-val" data-val="major_merger_z">1.40</span>
              </div>
              <input id="pynbody-mergerz" type="range" class="pynbody-tk-range" data-ctrl="major_merger_z"
                aria-label="Redshift of last major merger" min="0.0" max="6.0" step="0.1" value="1.4" />
            </div>
          </aside>

          <main class="pynbody-tk-main">
            <section class="pynbody-tk-kpis" aria-label="Halo and Disk Summary Metrics">
              <div class="pynbody-tk-kpi">
                <div class="pynbody-tk-kpi-label">R<sub>200</sub> (kpc)</div>
                <div class="pynbody-tk-kpi-val" data-kpi="r200">--</div>
              </div>
              <div class="pynbody-tk-kpi">
                <div class="pynbody-tk-kpi-label">V<sub>max</sub> (km s<sup>&minus;1</sup>)</div>
                <div class="pynbody-tk-kpi-val" data-kpi="vmax">--</div>
              </div>
              <div class="pynbody-tk-kpi">
                <div class="pynbody-tk-kpi-label" data-quantity="circularity">D/T<sub>kin</sub></div>
                <div class="pynbody-tk-kpi-val" data-kpi="dt">--</div>
              </div>
              <div class="pynbody-tk-kpi">
                <div class="pynbody-tk-kpi-label" data-quantity="circularity">B/T<sub>Abadi</sub></div>
                <div class="pynbody-tk-kpi-val" data-kpi="bt">--</div>
              </div>
              <div class="pynbody-tk-kpi">
                <div class="pynbody-tk-kpi-label" data-quantity="radial_profile.toomre_q_eff">min Q<sub>eff</sub></div>
                <div class="pynbody-tk-kpi-val" data-kpi="qmin">--</div>
              </div>
              <div class="pynbody-tk-kpi">
                <div class="pynbody-tk-kpi-label" data-quantity="sfr_total_msun_yr">SFR (M<sub>\u2609</sub> yr<sup>&minus;1</sup>)</div>
                <div class="pynbody-tk-kpi-val" data-kpi="sfr">--</div>
              </div>
            </section>

            <div class="pynbody-tk-tablist" role="tablist" aria-label="pynbody and Tangos Analysis Views">
              <button type="button" role="tab" id="pynbody-tab-profiles" class="pynbody-tk-tab active" data-tab="profiles" data-cursor="pointer" aria-selected="true" aria-controls="pynbody-panel-profiles" tabindex="0">
                Rotation &amp; Toomre Q
              </button>
              <button type="button" role="tab" id="pynbody-tab-circularity" class="pynbody-tk-tab" data-tab="circularity" data-cursor="pointer" aria-selected="false" aria-controls="pynbody-panel-circularity" tabindex="-1">
                Circularity &amp; Alignment
              </button>
              <button type="button" role="tab" id="pynbody-tab-tangos" class="pynbody-tk-tab" data-tab="tangos" data-cursor="pointer" aria-selected="false" aria-controls="pynbody-panel-tangos" tabindex="-1">
                Tangos Merger Tree
              </button>
              <button type="button" role="tab" id="pynbody-tab-export" class="pynbody-tk-tab" data-tab="export" data-cursor="pointer" aria-selected="false" aria-controls="pynbody-panel-export" tabindex="-1">
                Python &amp; BibTeX
              </button>
              <button type="button" role="tab" id="pynbody-tab-lab" class="pynbody-tk-tab" data-tab="lab" data-cursor="pointer" aria-selected="false" aria-controls="pynbody-panel-lab" tabindex="-1" data-tooltip="Runs pynbody and tangos on your snapshot or parameters">
                Your data
              </button>
            </div>

            <div id="pynbody-panel-profiles" class="pynbody-tk-panel" data-panel="profiles" role="tabpanel" aria-labelledby="pynbody-tab-profiles" tabindex="0">
              <div class="pynbody-tk-canvas-grid">
                <div class="pynbody-tk-canvas-box">
                  <div class="pynbody-tk-canvas-title">Multi-Component Rotation Curve v_circ(r)</div>
                  <div class="pynbody-tk-canvas-skeleton" data-slot="vcirc-skeleton" hidden></div>
                  <canvas role="img" class="pynbody-tk-canvas" data-canvas="vcirc" data-cursor="crosshair" aria-label="Multi-component rotation curve plot"></canvas>
                </div>
                <div class="pynbody-tk-canvas-box">
                  <div class="pynbody-tk-canvas-title" data-quantity="radial_profile.toomre_q_eff">Toomre Q Stability &amp; SFR Surface Density</div>
                  <div class="pynbody-tk-canvas-skeleton" data-slot="toomre-skeleton" hidden></div>
                  <canvas role="img" class="pynbody-tk-canvas" data-canvas="toomre" data-cursor="crosshair" aria-label="Toomre Q and star formation surface density plot"></canvas>
                </div>
              </div>
            </div>

            <div id="pynbody-panel-circularity" class="pynbody-tk-panel" data-panel="circularity" role="tabpanel" aria-labelledby="pynbody-tab-circularity" tabindex="0" hidden>
              <div class="pynbody-tk-canvas-grid">
                <div class="pynbody-tk-canvas-box">
                  <div class="pynbody-tk-canvas-title" data-quantity="circularity">Stellar Circularity Distribution P(j_z / j_circ)</div>
                  <div class="pynbody-tk-canvas-skeleton" data-slot="circ-skeleton" hidden></div>
                  <canvas role="img" class="pynbody-tk-canvas" data-canvas="circ" data-cursor="crosshair" aria-label="Stellar kinematic circularity histogram"></canvas>
                </div>
                <div class="pynbody-tk-canvas-box">
                  <div class="pynbody-tk-canvas-title">Angular Momentum &amp; Reduced Inertia Alignment</div>
                  <div data-slot="alignment-table"></div>
                </div>
              </div>
            </div>

            <div id="pynbody-panel-tangos" class="pynbody-tk-panel" data-panel="tangos" role="tabpanel" aria-labelledby="pynbody-tab-tangos" tabindex="0" hidden>
              <div class="pynbody-tk-canvas-grid">
                <div class="pynbody-tk-canvas-box">
                  <div class="pynbody-tk-canvas-title" data-quantity="tangos_track">Tangos Progenitor Mass Assembly (M200, Mstar, MBH)</div>
                  <div class="pynbody-tk-canvas-skeleton" data-slot="tangos-mass-skeleton" hidden></div>
                  <canvas role="img" class="pynbody-tk-canvas" data-canvas="tangos-mass" data-cursor="crosshair" aria-label="Tangos progenitor mass evolution plot"></canvas>
                </div>
                <div class="pynbody-tk-canvas-box">
                  <div class="pynbody-tk-canvas-title" data-quantity="tangos_track">Morphology D/T &amp; sSFR Along Merger Tree</div>
                  <div class="pynbody-tk-canvas-skeleton" data-slot="tangos-dt-skeleton" hidden></div>
                  <canvas role="img" class="pynbody-tk-canvas" data-canvas="tangos-dt" data-cursor="crosshair" aria-label="Tangos disk to total and sSFR evolution plot"></canvas>
                </div>
              </div>
            </div>

            <div id="pynbody-panel-export" class="pynbody-tk-panel" data-panel="export" role="tabpanel" aria-labelledby="pynbody-tab-export" tabindex="0" hidden>
              <div class="pynbody-tk-canvas-box">
                <div class="pynbody-tk-canvas-title">run_pynbody_tangos.py</div>
                <pre class="pynbody-tk-code" data-slot="python-code" tabindex="0"></pre>
              </div>
              <div class="pynbody-tk-canvas-box">
                <div class="pynbody-tk-canvas-title">BibTeX Citations (Pontzen+13, Pontzen &amp; Tremmel 2018)</div>
                <pre class="pynbody-tk-code" data-slot="bibtex-code" tabindex="0"></pre>
              </div>
            </div>

            <div id="pynbody-panel-lab" class="pynbody-tk-panel" data-panel="lab" role="tabpanel" aria-labelledby="pynbody-tab-lab" tabindex="0" hidden></div>

            <div class="pynbody-tk-status-line" data-slot="status" aria-live="polite">Ready.</div>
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
    const rtSlot = backdrop.querySelector<HTMLElement>('[data-pynbody-realtools-slot]');
    if (rtSlot) {
      this.realToolsBar = new Wave3dRealToolsBar({
        toolkit: 'pynbody',
        envGroup: 'cgm',
        upstreamLabel: 'pynbody + tangos',
        acceptExtensions: ['.hdf5', '.h5', '.std', '.tipsy', '.csv', '.tsv', '.txt', '.dat', '.json'],
        uploadHint: 'HDF5 / Tipsy / Particle CSV',
        getParams: () => {
          this.readControlsIntoParams();
          return {
            preset: this.activePresetId,
            sim_format: this.params.sim_format,
            halo_id: this.params.halo_id,
            alignment: this.params.alignment,
            align_radius_kpc: this.params.align_radius_kpc,
            n_bins: this.params.n_radial_bins,
            log10_m200: this.params.log_m200_msun,
            concentration: this.params.concentration,
            log10_mstar: this.params.log_mstar_msun,
            bulge_fraction: this.params.bulge_fraction,
            disk_scale_kpc: this.params.disk_scale_kpc,
            bulge_scale_kpc: this.params.bulge_scale_kpc,
            gas_fraction: this.params.gas_fraction,
            sigma_gas_kms: this.params.sigma_gas_kms,
            spin_lambda: this.params.spin_lambda,
            redshift: this.params.redshift,
            r_max_kpc: this.params.r_max_kpc,
            r200_kpc: this.lastResponse?.r200_kpc ?? 200.0,
            n_tree_steps: this.params.n_tree_steps,
            major_merger_z: this.params.major_merger_z,
          };
        },
        getScriptExport: () =>
          this.lastResponse
            ? { filename: 'run_pynbody_tangos.py', content: this.lastResponse.run_pynbody_tangos_py }
            : null,
        getJsonExport: (_prov, _upload, upstreamResult) =>
          this.lastResponse || upstreamResult?.result
            ? { filename: `pynbody_${this.activePresetId}.json`, data: this.lastResponse }
            : null,
        getCsvExport: (_upload, upstreamResult) => {
          const bins = upstreamResult?.engine_mode === 'upstream'
            ? (upstreamResult.result?.profile_bins as Array<Record<string, unknown>> | undefined)
            : undefined;
          if (Array.isArray(bins) && bins.length > 0) {
            return {
              filename: `pynbody_upstream_profile_${this.activePresetId}.csv`,
              headers: ['r_kpc', 'density_msun_kpc3', 'mass_enc_msun'],
              rows: bins.map((pt) => [
                Number(pt.r_kpc ?? 0),
                Number(pt.density_msun_kpc3 ?? 0),
                Number(pt.mass_enc_msun ?? 0),
              ]),
            };
          }
          if (!this.lastResponse) return null;
          return {
            filename: `pynbody_profile_${this.activePresetId}.csv`,
            headers: [
              'r_kpc',
              'rho_dm_msun_kpc3',
              'sigma_star_msun_kpc2',
              'sigma_gas_msun_kpc2',
              'v_circ_kms',
              'v_dm_kms',
              'v_disk_kms',
              'v_gas_kms',
              'toomre_q_eff',
            ],
            rows: this.lastResponse.radial_profile.map((pt) => [
              pt.r_kpc,
              pt.rho_dm_msun_kpc3,
              pt.sigma_star_msun_kpc2,
              pt.sigma_gas_msun_kpc2,
              pt.v_circ_kms,
              pt.v_dm_kms,
              pt.v_disk_kms,
              pt.v_gas_kms,
              pt.toomre_q_eff,
            ]),
          };
        },
        onStatusChanged: (mode, label) => {
          const badge = backdrop.querySelector<HTMLElement>('[data-slot="engine"]');
          if (!badge) return;
          if (mode === 'upstream') {
            badge.classList.add('bridge-ready');
            badge.textContent = label;
          } else {
            this.renderEngineBadge();
          }
        },
        runInWindow: () => {
          this.readControlsIntoParams();
          return this.runModel(true);
        },
        onNotify: (msg, detail) => this.opts.onNotify?.(msg, detail),
      });
      rtSlot.appendChild(this.realToolsBar.el);
    }
    backdrop.querySelector('[data-action="export-py"]')?.addEventListener('click', () => this.exportPython());
    backdrop.querySelector('[data-action="copy-bibtex"]')?.addEventListener('click', () => this.copyBibtex());
    backdrop.querySelector('[data-action="popout"]')?.addEventListener('click', () => this.openPopoutWindow());

    backdrop.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tab = btn.dataset.tab as ActiveTab;
        this.switchTab(tab);
      });
    });

    backdrop.querySelectorAll<HTMLButtonElement>('[data-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.preset;
        if (!id) return;
        const resolved = resolvePynbodyPresetParams(id, this.lastResponse?.presets);
        if (!resolved) return;
        this.pendingPresetId = null;
        this.activePresetId = id;
        this.params = resolved;
        this.syncControlsFromParams();
        this.scheduleRun();
      });
    });

    backdrop.querySelectorAll<HTMLInputElement | HTMLSelectElement>('[data-ctrl]').forEach((el) => {
      const handler = () => {
        this.readControlsIntoParams();
        this.scheduleRun();
      };
      el.addEventListener('input', handler);
      el.addEventListener('change', handler);
    });

    document.body.appendChild(backdrop);
    this.backdrop = backdrop;
  }

  private ensureLabViewMounted(): void {
    const host = this.backdrop?.querySelector<HTMLElement>('#pynbody-panel-lab');
    if (!host) return;
    if (!this.labView) {
      this.labView = new LabView('pynbody-tangos', {
        onNotify: this.opts.onNotify,
        onOpenBuiltin: () => this.switchTab('profiles'),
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

  private switchTab(tab: ActiveTab): void {
    this.activeTab = tab;
    if (!this.backdrop) return;
    const tabs = Array.from(this.backdrop.querySelectorAll<HTMLButtonElement>('[data-tab]'));
    tabs.forEach((btn) => btn.classList.toggle('active', btn.dataset.tab === tab));
    syncRovingTablistState(tabs, (btn) => btn.dataset.tab === tab);
    const isLab = tab === 'lab';
    this.backdrop.querySelector('.pynbody-tk-body')?.classList.toggle('pynbody-tk-body-lab', isLab);
    const badge = this.backdrop.querySelector<HTMLElement>('[data-slot="engine"]');
    if (badge) badge.hidden = isLab;
    this.backdrop.querySelectorAll<HTMLElement>('[data-panel]').forEach((panel) => {
      panel.hidden = panel.dataset.panel !== tab;
    });
    if (isLab) {
      this.ensureLabViewMounted();
      return;
    }
    if (this.lastResponse) {
      this.renderActiveTabPlots(this.lastResponse);
    }
  }

  private openPopoutWindow(): void {
    const url = new URL(buildToolkitUrl('pynbody-tangos'), window.location.origin);
    url.searchParams.set('preset', this.activePresetId);
    url.searchParams.delete('workflow');
    url.searchParams.delete('step');
    url.searchParams.delete('lab');
    openPopoutWindow(url.toString());
  }

  private syncControlsFromParams(): void {
    if (!this.backdrop) return;
    const activeEl = typeof document !== 'undefined' ? document.activeElement : null;
    const setVal = (ctrl: string, val: string) => {
      const el = this.backdrop?.querySelector<HTMLInputElement | HTMLSelectElement>(`[data-ctrl="${ctrl}"]`);
      if (el && el !== activeEl) el.value = val;
      const readout = this.backdrop?.querySelector<HTMLElement>(`[data-val="${ctrl}"]`);
      if (readout) readout.textContent = val;
    };
    setVal('target_name', this.params.target_name);
    setVal('sim_format', this.params.sim_format);
    setVal('snapshot_path', this.params.snapshot_path);
    setVal('halo_id', String(this.params.halo_id));
    setVal('alignment', this.params.alignment);
    setVal('align_radius_kpc', this.params.align_radius_kpc.toFixed(1));
    setVal('log_m200_msun', this.params.log_m200_msun.toFixed(2));
    setVal('concentration', this.params.concentration.toFixed(1));
    setVal('log_mstar_msun', this.params.log_mstar_msun.toFixed(2));
    setVal('bulge_fraction', this.params.bulge_fraction.toFixed(2));
    setVal('disk_scale_kpc', this.params.disk_scale_kpc.toFixed(1));
    setVal('bulge_scale_kpc', this.params.bulge_scale_kpc.toFixed(2));
    setVal('gas_fraction', this.params.gas_fraction.toFixed(2));
    setVal('sigma_gas_kms', this.params.sigma_gas_kms.toFixed(1));
    setVal('spin_lambda', this.params.spin_lambda.toFixed(3));
    setVal('n_radial_bins', String(this.params.n_radial_bins));
    setVal('r_max_kpc', this.params.r_max_kpc.toFixed(1));
    setVal('tangos_db_name', this.params.tangos_db_name);
    setVal('n_tree_steps', String(this.params.n_tree_steps));
    setVal('redshift', this.params.redshift.toFixed(2));
    setVal('major_merger_z', this.params.major_merger_z === null ? '0.0' : this.params.major_merger_z.toFixed(2));

    this.backdrop.querySelectorAll<HTMLButtonElement>('[data-preset]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.preset === this.activePresetId);
    });
  }

  private readControlsIntoParams(): void {
    if (!this.backdrop) return;
    const num = (ctrl: string, fallback: number): number => {
      const el = this.backdrop?.querySelector<HTMLInputElement>(`[data-ctrl="${ctrl}"]`);
      const v = el ? Number(el.value) : fallback;
      return Number.isFinite(v) ? v : fallback;
    };
    const sel = (ctrl: string, fallback: string): string => {
      const el = this.backdrop?.querySelector<HTMLSelectElement>(`[data-ctrl="${ctrl}"]`);
      return el?.value || fallback;
    };
    const txt = (ctrl: string, fallback: string): string => {
      const el = this.backdrop?.querySelector<HTMLInputElement>(`[data-ctrl="${ctrl}"]`);
      const val = el?.value?.trim() ?? '';
      return val.length > 0 ? val : fallback;
    };

    this.params.target_name = txt('target_name', DEFAULT_PYNBODY_PARAMS.target_name);
    this.params.sim_format = sel('sim_format', 'tipsy') as SimulationFormat;
    this.params.snapshot_path = txt('snapshot_path', DEFAULT_PYNBODY_PARAMS.snapshot_path);
    this.params.halo_id = Math.max(0, Math.round(num('halo_id', 1)));
    this.params.alignment = sel('alignment', 'face_on') as AlignmentMode;
    this.params.align_radius_kpc = num('align_radius_kpc', 10.0);
    this.params.log_m200_msun = num('log_m200_msun', 12.08);
    this.params.concentration = num('concentration', 10.5);
    this.params.log_mstar_msun = num('log_mstar_msun', 10.74);
    this.params.bulge_fraction = num('bulge_fraction', 0.22);
    this.params.disk_scale_kpc = num('disk_scale_kpc', 3.4);
    this.params.bulge_scale_kpc = num('bulge_scale_kpc', 0.9);
    this.params.gas_fraction = num('gas_fraction', 0.14);
    this.params.sigma_gas_kms = num('sigma_gas_kms', 14.0);
    this.params.spin_lambda = num('spin_lambda', 0.042);
    this.params.n_radial_bins = Math.min(80, Math.max(16, Math.round(num('n_radial_bins', 40))));
    this.params.r_max_kpc = num('r_max_kpc', 35.0);
    this.params.tangos_db_name = txt('tangos_db_name', DEFAULT_PYNBODY_PARAMS.tangos_db_name);
    this.params.n_tree_steps = Math.min(32, Math.max(8, Math.round(num('n_tree_steps', 20))));
    this.params.redshift = num('redshift', 0.0);
    const mz = num('major_merger_z', 1.4);
    this.params.major_merger_z = mz > this.params.redshift + 0.08 ? mz : null;

    this.syncControlsFromParams();
  }

  private scheduleRun(): void {
    if (this.fetchTimer !== null) {
      clearTimeout(this.fetchTimer);
    }
    this.fetchTimer = setTimeout(() => {
      this.fetchTimer = null;
      void this.runModel();
    }, 90);
  }

  private async fetchBridgeStatus(): Promise<void> {
    this.statusAbortCtrl?.abort();
    const ctrl = new AbortController();
    this.statusAbortCtrl = ctrl;

    try {
      const resp = await fetch(`${API_BASE}/api/toolkits/pynbody-tangos/status`, {
        signal: ctrl.signal,
      });
      if (!resp.ok || !this.isOpen) return;
      const status = (await resp.json()) as PynbodyBridgeStatus;
      if (!this.isOpen) return;
      this.bridgeStatus = status;
      this.renderEngineBadge();
    } catch {
      // Ignore abort or offline probe errors; native badge remains visible.
    }
  }

  private renderEngineBadge(): void {
    const badge = this.backdrop?.querySelector<HTMLElement>('[data-slot="engine"]');
    if (!badge) return;
    if (this.realToolsBar?.getEngineMode() === 'upstream') {
      return;
    }
    if (this.bridgeStatus?.external_bridge_ready) {
      badge.classList.add('bridge-ready');
      setDetectedOnlyBadge(badge, `pynbody ${this.bridgeStatus.pynbody_version ?? ''}, tangos ${this.bridgeStatus.tangos_version ?? ''}`);
      badge.textContent = `Analytical Preview (pynbody ${this.bridgeStatus.pynbody_version ?? ''} detected)`.replace(/\s+/g, ' ');
    } else {
      badge.classList.remove('bridge-ready');
      badge.textContent = 'Analytical Preview (Python export ready)';
      if (this.bridgeStatus?.install_command) {
        badge.dataset.tooltip = `Install local bridge: ${this.bridgeStatus.install_command}`;
      }
    }
  }

  private setColdLoading(active: boolean): void {
    if (!this.backdrop) return;
    const slots: Array<{ slot: string; label: string }> = [
      { slot: 'vcirc-skeleton', label: 'Computing pynbody multi-component rotation curve' },
      { slot: 'toomre-skeleton', label: 'Computing Toomre Q stability profile' },
      { slot: 'circ-skeleton', label: 'Computing stellar circularity distribution' },
      { slot: 'tangos-mass-skeleton', label: 'Computing Tangos progenitor mass assembly' },
      { slot: 'tangos-dt-skeleton', label: 'Computing Tangos morphology evolution' },
    ];
    for (const { slot, label } of slots) {
      const el = this.backdrop.querySelector<HTMLElement>(`[data-slot="${slot}"]`);
      if (!el) continue;
      if (active) {
        el.hidden = false;
        el.innerHTML = renderSkeletonCardStack({
          label,
          cards: [
            { titleWidth: 46, lineWidths: [90, 78] },
            { titleWidth: 38, lineWidths: [82, 66], compact: true },
          ],
        });
      } else {
        el.hidden = true;
        el.innerHTML = '';
      }
    }
    const alignSlot = this.backdrop.querySelector<HTMLElement>('[data-slot="alignment-table"]');
    if (alignSlot) {
      if (active) {
        alignSlot.innerHTML = renderSkeletonLines({
          label: 'Computing angular momentum alignment diagnostics',
          widths: [60, 88, 76, 82, 68],
          includeTitle: true,
        });
      } else if (alignSlot.innerHTML.includes('cgs-skeleton-stack')) {
        alignSlot.innerHTML = '';
      }
    }
  }

  private async runModel(requireUpstream = false): Promise<void> {
    const gen = ++this.requestGen;
    this.abortCtrl?.abort();
    const ctrl = new AbortController();
    this.abortCtrl = ctrl;

    const statusEl = this.backdrop?.querySelector<HTMLElement>('[data-slot="status"]');
    if (statusEl) statusEl.textContent = 'Computing halo, disk, circularity, and Tangos merger-tree profiles...';
    if (!this.lastResponse) {
      this.setColdLoading(true);
    }

    try {
      const resp = await fetch(`${API_BASE}/api/toolkits/pynbody-tangos/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(requireUpstream ? { ...this.params, engine_mode: 'upstream' } : this.params),
        signal: ctrl.signal,
      });
      const data = (await resp.json()) as PynbodyToolkitResponse & { error?: string };
      if (!resp.ok) throw new Error(data.error ?? `HTTP ${resp.status}`);
      if (!this.isOpen || gen !== this.requestGen) return;

      this.lastResponse = data;
      if (this.pendingPresetId) {
        const requestedId = this.pendingPresetId;
        this.pendingPresetId = null;
        const resolved = resolvePynbodyPresetParams(requestedId, data.presets);
        if (resolved) {
          this.activePresetId = requestedId;
          this.params = resolved;
          this.syncControlsFromParams();
          void this.runModel();
          return;
        }
      }
      this.renderResponse(data);
    } catch (err) {
      if ((err as Error)?.name === 'AbortError' || !this.isOpen || gen !== this.requestGen) return;
      this.setColdLoading(false);
      if (statusEl) {
        statusEl.textContent = `Evaluation failed: ${(err as Error)?.message ?? 'network error'}`;
      }
    }
  }

  private renderResponse(data: PynbodyToolkitResponse): void {
    if (!this.backdrop) return;
    this.setColdLoading(false);
    const setKpi = (key: string, val: string) => {
      const el = this.backdrop?.querySelector<HTMLElement>(`[data-kpi="${key}"]`);
      if (el) el.textContent = val;
    };

    setKpi('r200', formatFinite(data.r200_kpc, 1));
    setKpi('vmax', formatFinite(data.v_max_kms, 1));
    setKpi('dt', formatFinite(data.circularity.disk_to_total_kin, 2));
    setKpi('bt', formatFinite(data.circularity.bulge_to_total_abadi, 2));
    setKpi('qmin', formatFinite(data.min_toomre_q, 2));
    setKpi('sfr', formatFinite(data.sfr_total_msun_yr, 2));

    const pySlot = this.backdrop.querySelector<HTMLElement>('[data-slot="python-code"]');
    if (pySlot) pySlot.textContent = data.run_pynbody_tangos_py;
    const bibSlot = this.backdrop.querySelector<HTMLElement>('[data-slot="bibtex-code"]');
    if (bibSlot) bibSlot.textContent = data.bibtex;

    const alignSlot = this.backdrop.querySelector<HTMLElement>('[data-slot="alignment-table"]');
    if (alignSlot) {
      const a = data.alignment;
      const matRows = a.rotation_matrix
        .map(
          (row, idx) =>
            `<tr><th data-quantity="alignment.rotation_matrix">R[${idx}]</th><td>${row.map((v) => formatFinite(v, 4)).join('  ')}</td></tr>`,
        )
        .join('');
      alignSlot.innerHTML = `
        <table class="pynbody-tk-table">
          <tbody>
            <tr><th>Frame</th><td>${escapeHtml(a.mode_label)}</td></tr>
            <tr><th>j_star (kpc km/s)</th><td>${formatFinite(a.j_star_kpc_kms, 1)}</td></tr>
            <tr><th>j_gas (kpc km/s)</th><td>${formatFinite(a.j_gas_kpc_kms, 1)}</td></tr>
            <tr><th>Gas-Star Tilt (deg)</th><td>${formatFinite(a.gas_star_misalignment_deg, 1)}</td></tr>
            <tr><th data-quantity="alignment.axis_ratio_ca">Axis Ratios b/a, c/a</th><td>${formatFinite(a.axis_ratio_ba, 3)}, ${formatFinite(a.axis_ratio_ca, 3)}</td></tr>
            <tr><th>Triaxiality T</th><td>${formatFinite(a.triaxiality, 3)}</td></tr>
            ${matRows}
          </tbody>
        </table>
      `;
    }

    const statusEl = this.backdrop.querySelector<HTMLElement>('[data-slot="status"]');
    if (statusEl) {
      statusEl.textContent = `${data.target_name}, ${data.sim_format_label}, R_half = ${formatFinite(data.r_half_star_kpc, 2)} kpc, t_dep = ${formatFinite(data.depletion_time_gyr, 2)} Gyr${quantityNote(data, 'sfr_total_msun_yr')}, ${formatFinite(data.elapsed_ms, 2)} ms`;
    }

    markQuantities(this.backdrop, data);
    this.renderActiveTabPlots(data);
  }

  private renderActiveTabPlots(data: PynbodyToolkitResponse): void {
    if (this.activeTab === 'profiles') {
      this.drawRotationCurve(data.radial_profile);
      this.drawToomreAndSfr(data.radial_profile);
    } else if (this.activeTab === 'circularity') {
      this.drawCircularity(data.circularity);
    } else if (this.activeTab === 'tangos') {
      this.drawTangosMass(data.tangos_track);
      this.drawTangosDt(data.tangos_track);
    }
  }

  private getCanvasPalette(): {
    isLight: boolean;
    bg: string;
    axis: string;
    grid: string;
    text: string;
    muted: string;
    total: string;
    blue: string;
    emerald: string;
    amber: string;
    purple: string;
    pink: string;
    cyan: string;
    danger: string;
  } {
    const isLight =
      store.get().theme === 'light' ||
      (typeof document !== 'undefined' &&
        document.documentElement.getAttribute('data-theme') === 'light');
    if (isLight) {
      return {
        isLight: true,
        bg: '#ffffff',
        axis: 'rgba(15, 23, 42, 0.36)',
        grid: 'rgba(15, 23, 42, 0.08)',
        text: '#0f172a',
        muted: '#475569',
        total: '#0f172a',
        blue: '#1d4ed8',
        emerald: '#047857',
        amber: '#b45309',
        purple: '#6d28d9',
        pink: '#be185d',
        cyan: '#0369a1',
        danger: '#dc2626',
      };
    }
    return {
      isLight: false,
      bg: '#090c14',
      axis: 'rgba(148, 163, 184, 0.30)',
      grid: 'rgba(148, 163, 184, 0.10)',
      text: '#cbd5e1',
      muted: '#94a3b8',
      total: '#f8fafc',
      blue: '#60a5fa',
      emerald: '#34d399',
      amber: '#fbbf24',
      purple: '#c084fc',
      pink: '#f472b6',
      cyan: '#38bdf8',
      danger: '#f87171',
    };
  }

  private prepCanvas(name: string): { ctx: CanvasRenderingContext2D; w: number; h: number } | null {
    const canvas = this.backdrop?.querySelector<HTMLCanvasElement>(`[data-canvas="${name}"]`);
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(320, Math.round(rect.width || 460));
    const h = Math.max(240, Math.round(rect.height || 290));
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const pal = this.getCanvasPalette();
    ctx.fillStyle = pal.bg;
    ctx.fillRect(0, 0, w, h);
    return { ctx, w, h };
  }

  private drawAxes(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    xLabel: string,
    yLabel: string,
    domain?: {
      xMin: number;
      xMax: number;
      yMin: number;
      yMax: number;
      xDigits?: number;
      yDigits?: number;
      rightAxis?: {
        label: string;
        yMin: number;
        yMax: number;
        yDigits?: number;
        color?: string;
      };
    },
  ): { x0: number; y0: number; pw: number; ph: number } {
    const pal = this.getCanvasPalette();
    const x0 = 56;
    const y0 = 18;
    const rightPad = domain?.rightAxis ? 54 : 18;
    const pw = w - x0 - rightPad;
    const ph = h - y0 - 44;
    ctx.strokeStyle = pal.axis;
    ctx.lineWidth = 1;
    ctx.strokeRect(x0, y0, pw, ph);

    if (domain) {
      const nTicks = 4;
      const xd = domain.xDigits ?? 1;
      const yd = domain.yDigits ?? 1;
      ctx.font = `10px ${UI_MONO}`;
      for (let i = 0; i <= nTicks; i++) {
        const f = i / nTicks;
        const x = x0 + f * pw;
        const xv = domain.xMin + f * (domain.xMax - domain.xMin);
        ctx.strokeStyle = pal.grid;
        ctx.beginPath();
        ctx.moveTo(x, y0);
        ctx.lineTo(x, y0 + ph);
        ctx.stroke();
        ctx.strokeStyle = pal.axis;
        ctx.beginPath();
        ctx.moveTo(x, y0 + ph);
        ctx.lineTo(x, y0 + ph + 4);
        ctx.stroke();
        ctx.fillStyle = pal.muted;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        ctx.fillText(xv.toFixed(xd), x, y0 + ph + 6);

        const y = y0 + ph - f * ph;
        const yv = domain.yMin + f * (domain.yMax - domain.yMin);
        ctx.strokeStyle = pal.grid;
        ctx.beginPath();
        ctx.moveTo(x0, y);
        ctx.lineTo(x0 + pw, y);
        ctx.stroke();
        ctx.strokeStyle = pal.axis;
        ctx.beginPath();
        ctx.moveTo(x0 - 4, y);
        ctx.lineTo(x0, y);
        ctx.stroke();
        ctx.fillStyle = pal.muted;
        ctx.textAlign = 'right';
        ctx.textBaseline = 'middle';
        ctx.fillText(yv.toFixed(yd), x0 - 7, y);

        if (domain.rightAxis) {
          const ryd = domain.rightAxis.yDigits ?? 1;
          const ryv = domain.rightAxis.yMin + f * (domain.rightAxis.yMax - domain.rightAxis.yMin);
          ctx.strokeStyle = pal.axis;
          ctx.beginPath();
          ctx.moveTo(x0 + pw, y);
          ctx.lineTo(x0 + pw + 4, y);
          ctx.stroke();
          ctx.fillStyle = domain.rightAxis.color ?? pal.muted;
          ctx.textAlign = 'left';
          ctx.textBaseline = 'middle';
          ctx.fillText(ryv.toFixed(ryd), x0 + pw + 7, y);
        }
      }
    }

    ctx.fillStyle = pal.text;
    ctx.font = `11px ${UI_SANS}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    ctx.fillText(xLabel, x0 + pw / 2, h - 8);

    ctx.save();
    ctx.translate(14, y0 + ph / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.fillText(yLabel, 0, 0);
    ctx.restore();

    if (domain?.rightAxis) {
      ctx.save();
      ctx.fillStyle = domain.rightAxis.color ?? pal.text;
      ctx.font = `10.5px ${UI_SANS}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'alphabetic';
      ctx.translate(w - 11, y0 + ph / 2);
      ctx.rotate(Math.PI / 2);
      ctx.fillText(domain.rightAxis.label, 0, 0);
      ctx.restore();
    }
    return { x0, y0, pw, ph };
  }

  private drawWrappedLegend(
    ctx: CanvasRenderingContext2D,
    items: ReadonlyArray<{ label: string; color: string }>,
    x0: number,
    y0: number,
    pw: number,
  ): void {
    ctx.font = `10.5px ${UI_MONO}`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    let lx = x0 + 8;
    let ly = y0 + 14;
    const maxX = x0 + pw - 6;
    const rowHeight = 13;
    for (const item of items) {
      const measured =
        typeof ctx.measureText === 'function' ? ctx.measureText(item.label).width : item.label.length * 6.5;
      const itemW = Math.max(measured, item.label.length * 6.0) + 12;
      if (lx > x0 + 8 && lx + itemW > maxX) {
        lx = x0 + 8;
        ly += rowHeight;
      }
      ctx.fillStyle = item.color;
      ctx.fillText(item.label, lx, ly);
      lx += itemW;
    }
  }

  private drawRotationCurve(pts: RadialProfilePoint[]): void {
    const prep = this.prepCanvas('vcirc');
    if (!prep || pts.length < 2) return;
    const { ctx, w, h } = prep;
    const pal = this.getCanvasPalette();
    const rMax = Math.max(...pts.map((p) => p.r_kpc), 1);
    const vMax = Math.max(...pts.map((p) => p.v_circ_kms), 50) * 1.12;
    const { x0, y0, pw, ph } = this.drawAxes(ctx, w, h, 'Radius r (kpc)', 'Circular Velocity (km/s)', {
      xMin: 0,
      xMax: rMax,
      yMin: 0,
      yMax: vMax,
      xDigits: 0,
      yDigits: 0,
    });
    const mapX = (r: number) => x0 + (r / rMax) * pw;
    const mapY = (v: number) => y0 + ph - (v / vMax) * ph;

    const series: Array<{ label: string; color: string; fn: (p: RadialProfilePoint) => number; width: number }> = [
      { label: 'Total', color: pal.total, fn: (p) => p.v_circ_kms, width: 2.3 },
      { label: 'DM Halo', color: pal.blue, fn: (p) => p.v_dm_kms, width: 1.6 },
      { label: 'Disk', color: pal.emerald, fn: (p) => p.v_disk_kms, width: 1.6 },
      { label: 'Bulge', color: pal.amber, fn: (p) => p.v_bulge_kms, width: 1.5 },
      { label: 'Gas', color: pal.purple, fn: (p) => p.v_gas_kms, width: 1.4 },
    ];

    for (const s of series) {
      ctx.beginPath();
      ctx.strokeStyle = s.color;
      ctx.lineWidth = s.width;
      pts.forEach((p, idx) => {
        const x = mapX(p.r_kpc);
        const y = mapY(s.fn(p));
        if (idx === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();
    }

    this.drawWrappedLegend(ctx, series, x0, y0, pw);
  }

  private drawToomreAndSfr(pts: RadialProfilePoint[]): void {
    const prep = this.prepCanvas('toomre');
    if (!prep || pts.length < 2) return;
    const { ctx, w, h } = prep;
    const pal = this.getCanvasPalette();
    const rMax = Math.max(...pts.map((p) => p.r_kpc), 1);
    const qMax = 12.0;
    const logSfrVals = pts.map((p) => Math.log10(Math.max(p.sigma_sfr_msun_yr_kpc2, 1e-8)));
    const sfrMin = Math.floor(Math.min(...logSfrVals, -4.5));
    const sfrMax = Math.ceil(Math.max(...logSfrVals, -0.5));
    const sfrSpan = Math.max(1.0, sfrMax - sfrMin);

    const { x0, y0, pw, ph } = this.drawAxes(ctx, w, h, 'Radius r (kpc)', 'Toomre Q', {
      xMin: 0,
      xMax: rMax,
      yMin: 0,
      yMax: qMax,
      xDigits: 0,
      yDigits: 0,
      rightAxis: {
        label: 'log\u2081\u2080(\u03a3SFR / M\u2609 yr\u207b\u00b9 kpc\u207b\u00b2)',
        yMin: sfrMin,
        yMax: sfrMin + sfrSpan,
        yDigits: 1,
        color: pal.amber,
      },
    });
    const mapX = (r: number) => x0 + (r / rMax) * pw;
    const mapY = (q: number) => y0 + ph - (Math.min(q, qMax) / qMax) * ph;
    const mapSfrY = (logSfr: number) =>
      y0 + ph - (Math.min(Math.max(logSfr, sfrMin), sfrMin + sfrSpan) - sfrMin) / sfrSpan * ph;

    // Q = 1 stability threshold line
    const yOne = mapY(1.0);
    ctx.strokeStyle = pal.isLight ? 'rgba(220, 38, 38, 0.55)' : 'rgba(248, 113, 113, 0.55)';
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(x0, yOne);
    ctx.lineTo(x0 + pw, yOne);
    ctx.stroke();
    ctx.setLineDash([]);

    const drawCurve = (color: string, fn: (p: RadialProfilePoint) => number, yMapper: (v: number) => number, dashed = false) => {
      ctx.beginPath();
      ctx.strokeStyle = color;
      ctx.lineWidth = 2;
      if (dashed) ctx.setLineDash([5, 3]);
      pts.forEach((p, idx) => {
        const x = mapX(p.r_kpc);
        const y = yMapper(fn(p));
        if (idx === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();
      if (dashed) ctx.setLineDash([]);
    };

    drawCurve(pal.cyan, (p) => p.toomre_q_eff, mapY);
    drawCurve(pal.purple, (p) => p.toomre_q_gas, mapY);
    drawCurve(pal.amber, (p) => Math.log10(Math.max(p.sigma_sfr_msun_yr_kpc2, 1e-8)), mapSfrY, true);

    this.drawWrappedLegend(
      ctx,
      [
        { label: 'Qeff', color: pal.cyan },
        { label: 'Qgas', color: pal.purple },
        { label: 'log\u2081\u2080 \u03a3SFR', color: pal.amber },
        { label: 'Q = 1 unstable', color: pal.danger },
      ],
      x0,
      y0,
      pw,
    );
  }

  private drawCircularity(circ: CircularitySummary): void {
    const prep = this.prepCanvas('circ');
    if (!prep || circ.bins.length < 2) return;
    const { ctx, w, h } = prep;
    const pal = this.getCanvasPalette();
    const epsMin = -1.2;
    const epsMax = 1.2;
    const yMax = Math.max(...circ.bins.map((b) => b.total_pdf), 0.5) * 1.15;
    const { x0, y0, pw, ph } = this.drawAxes(ctx, w, h, 'Circularity jz / jcirc', 'Normalized PDF', {
      xMin: epsMin,
      xMax: epsMax,
      yMin: 0,
      yMax,
      xDigits: 1,
      yDigits: 1,
    });
    const mapX = (e: number) => x0 + ((e - epsMin) / (epsMax - epsMin)) * pw;
    const mapY = (p: number) => y0 + ph - (p / yMax) * ph;

    // Vertical marker at epsilon = 0.7 (disk cut)
    const xDisk = mapX(0.7);
    ctx.strokeStyle = pal.isLight ? 'rgba(4, 120, 87, 0.50)' : 'rgba(52, 211, 153, 0.45)';
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(xDisk, y0);
    ctx.lineTo(xDisk, y0 + ph);
    ctx.stroke();
    ctx.setLineDash([]);

    const curves: Array<{ label: string; color: string; fn: (b: CircularityBin) => number; width: number }> = [
      { label: 'Total', color: pal.total, fn: (b) => b.total_pdf, width: 2.2 },
      { label: 'Thin Disk', color: pal.emerald, fn: (b) => b.thin_disk_pdf, width: 1.6 },
      { label: 'Thick Disk', color: pal.blue, fn: (b) => b.thick_disk_pdf, width: 1.5 },
      { label: 'Bulge/Halo', color: pal.amber, fn: (b) => b.bulge_halo_pdf, width: 1.6 },
    ];

    for (const c of curves) {
      ctx.beginPath();
      ctx.strokeStyle = c.color;
      ctx.lineWidth = c.width;
      circ.bins.forEach((b, idx) => {
        const x = mapX(b.epsilon);
        const y = mapY(c.fn(b));
        if (idx === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();
    }

    this.drawWrappedLegend(ctx, curves, x0, y0, pw);
  }

  private drawTangosMass(track: TangosTrackPoint[]): void {
    const prep = this.prepCanvas('tangos-mass');
    if (!prep || track.length < 2) return;
    const { ctx, w, h } = prep;
    const pal = this.getCanvasPalette();
    const tMin = track[0].cosmic_time_gyr;
    const tMax = Math.max(track[track.length - 1].cosmic_time_gyr, tMin + 0.5);
    const yMin = 5.0;
    const yMax = 14.0;
    const { x0, y0, pw, ph } = this.drawAxes(ctx, w, h, 'Cosmic Time (Gyr)', 'log\u2081\u2080(M / M\u2609)', {
      xMin: tMin,
      xMax: tMax,
      yMin,
      yMax,
      xDigits: 1,
      yDigits: 0,
    });
    const mapX = (t: number) => x0 + ((t - tMin) / (tMax - tMin)) * pw;
    const mapY = (m: number) => y0 + ph - ((m - yMin) / (yMax - yMin)) * ph;

    const curves: Array<{ label: string; color: string; fn: (p: TangosTrackPoint) => number }> = [
      { label: 'M\u2082\u2080\u2080', color: pal.blue, fn: (p) => p.log_m200_msun },
      { label: 'M*', color: pal.emerald, fn: (p) => p.log_mstar_msun },
      { label: 'M(BH)', color: pal.pink, fn: (p) => p.log_mbh_msun },
    ];

    for (const pt of track) {
      if (pt.major_merger_event) {
        const xm = mapX(pt.cosmic_time_gyr);
        ctx.strokeStyle = pal.isLight ? 'rgba(180, 83, 9, 0.55)' : 'rgba(251, 191, 36, 0.65)';
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(xm, y0);
        ctx.lineTo(xm, y0 + ph);
        ctx.stroke();
        ctx.setLineDash([]);
      }
    }

    for (const c of curves) {
      ctx.beginPath();
      ctx.strokeStyle = c.color;
      ctx.lineWidth = 2;
      track.forEach((p, idx) => {
        const x = mapX(p.cosmic_time_gyr);
        const y = mapY(c.fn(p));
        if (idx === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();
    }

    this.drawWrappedLegend(ctx, curves, x0, y0, pw);
  }

  private drawTangosDt(track: TangosTrackPoint[]): void {
    const prep = this.prepCanvas('tangos-dt');
    if (!prep || track.length < 2) return;
    const { ctx, w, h } = prep;
    const pal = this.getCanvasPalette();
    const tMin = track[0].cosmic_time_gyr;
    const tMax = Math.max(track[track.length - 1].cosmic_time_gyr, tMin + 0.5);
    const ssfrVals = track.map((p) => p.log_ssfr_inv_yr).filter((v) => Number.isFinite(v));
    const ssfrMin = ssfrVals.length ? Math.floor(Math.min(...ssfrVals, -12.5)) : -13;
    const ssfrMax = ssfrVals.length ? Math.ceil(Math.max(...ssfrVals, -8.5)) : -8;
    const ssfrSpan = Math.max(1.0, ssfrMax - ssfrMin);

    const { x0, y0, pw, ph } = this.drawAxes(ctx, w, h, 'Cosmic Time (Gyr)', 'Disk Fraction D/T', {
      xMin: tMin,
      xMax: tMax,
      yMin: 0,
      yMax: 1,
      xDigits: 1,
      yDigits: 2,
      rightAxis: {
        label: 'log\u2081\u2080(sSFR / yr\u207b\u00b9)',
        yMin: ssfrMin,
        yMax: ssfrMin + ssfrSpan,
        yDigits: 1,
        color: pal.cyan,
      },
    });
    const mapX = (t: number) => x0 + ((t - tMin) / (tMax - tMin)) * pw;
    const mapY = (dt: number) => y0 + ph - Math.min(Math.max(dt, 0), 1) * ph;
    const mapSsfrY = (val: number) =>
      y0 + ph - ((Math.min(Math.max(val, ssfrMin), ssfrMin + ssfrSpan) - ssfrMin) / ssfrSpan) * ph;

    ctx.beginPath();
    ctx.strokeStyle = pal.emerald;
    ctx.lineWidth = 2.2;
    track.forEach((p, idx) => {
      const x = mapX(p.cosmic_time_gyr);
      const y = mapY(p.disk_to_total);
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    ctx.beginPath();
    ctx.strokeStyle = pal.cyan;
    ctx.lineWidth = 1.9;
    ctx.setLineDash([5, 3]);
    track.forEach((p, idx) => {
      const x = mapX(p.cosmic_time_gyr);
      const y = mapSsfrY(p.log_ssfr_inv_yr);
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();
    ctx.setLineDash([]);

    this.drawWrappedLegend(
      ctx,
      [
        { label: 'Kinematic D/T(t)', color: pal.emerald },
        { label: 'log\u2081\u2080 sSFR', color: pal.cyan },
      ],
      x0,
      y0,
      pw,
    );
  }

  private exportPython(): void {
    if (!this.lastResponse) return;
    const blob = new Blob([this.lastResponse.run_pynbody_tangos_py], { type: 'text/x-python' });
    triggerBlobDownload(blob, 'run_pynbody_tangos.py');
    this.opts.onNotify?.('Exported run_pynbody_tangos.py', 'Ready to execute with local pynbody and tangos');
  }

  private copyBibtex(): void {
    if (!this.lastResponse) return;
    void copyTextToClipboard(this.lastResponse.bibtex).then((ok) => {
      this.opts.onNotify?.(
        ok ? 'Copied BibTeX citations' : 'Copy unavailable',
        ok ? 'Pontzen et al. (2013) and Pontzen & Tremmel (2018)' : 'Clipboard access denied',
      );
    });
  }
}
