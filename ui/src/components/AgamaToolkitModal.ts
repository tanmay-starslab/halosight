import { API_BASE } from '../api/client';
import { getToolkitGlassIcon } from '../icons/toolkitGlassIcons';
import { triggerBlobDownload } from '../lib/exportUtils';
import { workspaceRouter } from '../state/workspaceRouter';
import { observeElementResize, prepareHiDpiCanvas } from '../utils/canvasHiDpi';
import { drawMathText, formatSciUnicode } from '../utils/mathFormat';
import { UI_MONO, UI_SANS } from '../utils/typography';
import { uisfx } from '../utils/uisfx';

import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { consumeEscapeEvent } from '../lib/modalOverlayGuard';
import { bindRovingTablist } from '../lib/rovingTablist';
import { setDetectedOnlyBadge } from '../lib/engineLabel';
export type AgamaDfKind = 'quasi_isothermal' | 'double_power_law';
export type AgamaTabId = 'actions' | 'rotation' | 'ellipsoid' | 'convergence';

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

export function formatAgamaStarsCsv(particles: readonly AgamaMockStar[]): string {
  const lines = [
    'id,component,r_kpc,z_kpc,phi_rad,v_r_kms,v_phi_kms,v_z_kms,j_r_kpc_kms,j_z_kpc_kms,j_phi_kpc_kms,r_peri_kpc,r_apo_kpc,z_max_kpc,eccentricity,log10_f_j',
  ];
  for (const s of particles) {
    lines.push(
      [
        s.id,
        s.component,
        s.r_kpc.toFixed(5),
        s.z_kpc.toFixed(5),
        s.phi_rad.toFixed(5),
        s.v_r_kms.toFixed(3),
        s.v_phi_kms.toFixed(3),
        s.v_z_kms.toFixed(3),
        s.j_r_kpc_kms.toFixed(3),
        s.j_z_kpc_kms.toFixed(3),
        s.j_phi_kpc_kms.toFixed(3),
        s.r_peri_kpc.toFixed(4),
        s.r_apo_kpc.toFixed(4),
        s.z_max_kpc.toFixed(4),
        s.eccentricity.toFixed(4),
        s.log10_f_j.toFixed(4),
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
        p.r_kpc.toFixed(5),
        p.v_circ_total_kms.toFixed(3),
        p.v_circ_bulge_kms.toFixed(3),
        p.v_circ_disk_kms.toFixed(3),
        p.v_circ_halo_kms.toFixed(3),
        p.v_mean_phi_kms.toFixed(3),
        p.sigma_r_kms.toFixed(3),
        p.sigma_phi_kms.toFixed(3),
        p.sigma_z_kms.toFixed(3),
        p.sigma_z_over_sigma_r.toFixed(4),
        p.beta_anisotropy.toFixed(4),
        p.phi_kms2.toFixed(2),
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
  private req: AgamaToolkitRequest = defaultAgamaRequest();
  private result: AgamaToolkitResponse | null = null;
  private bridgeStatus: AgamaBridgeStatus | null = null;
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
    this.el.setAttribute('aria-label', 'Agama Action-Angle Galactic Dynamics Studio');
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
      this.previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    }
    this.isOpenFlag = true;
    this.el.hidden = false;
    (this.focusTrap ??= new ModalFocusTrap(this.el)).activate();
    this.el.setAttribute('aria-hidden', 'false');
    document.addEventListener('keydown', this.onKeyDown);
    uisfx.play('popover-open');

    const closeBtn = this.el.querySelector<HTMLElement>('[data-action="close"]');
    closeBtn?.focus();

    if (this.canvasWrapEl && !this.resizeObserver) {
      this.resizeObserver = observeElementResize(this.canvasWrapEl, () => {
        this.renderCanvas();
      });
    }

    void this.fetchBridgeStatus();
    await this.runModel();
      this._bindRovingTablists();
  }

  close(opts?: { silent?: boolean }): void {
    this._unbindRovingTablists();
    this.focusTrap?.deactivate();
    if (!this.isOpenFlag) return;
    this.isOpenFlag = false;
    this.el.hidden = true;
    this.el.setAttribute('aria-hidden', 'true');
    document.removeEventListener('keydown', this.onKeyDown);
    this.abortCtrl?.abort();
    this.abortCtrl = null;
    const prev = this.previousFocus;
    this.previousFocus = null;
    if (prev && typeof prev.focus === 'function' && prev.isConnected) {
      prev.focus();
    }
    if (!opts?.silent) uisfx.play('popover-close');
  }

  dispose(): void {
    this._unbindRovingTablists();
    this.focusTrap?.destroy();
    this.close({ silent: true });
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
              <h2 class="hs-agama-title">Agama Action-Angle Galaxy Studio</h2>
              <p class="hs-agama-subtitle">Staeckel-fudge actions (Jᵣ, Jz, Jφ) | DoublePowerLaw &amp; QuasiIsothermal f(J) | Self-consistent bulge + disk + halo</p>
            </div>
          </div>
          <div class="hs-agama-header-actions">
            <span class="hs-agama-badge" data-slot="bridge-badge" data-tooltip="Native Rust engine active; probes optional local Python agama bridge">Engine: Rust Native</span>
            <button type="button" class="hs-agama-btn" data-action="popout" data-tooltip="Open Agama Studio in a dedicated browser window">Pop Out</button>
            <button type="button" class="hs-agama-btn" data-action="close" aria-label="Close Agama Studio">Close</button>
          </div>
        </header>
        <div class="hs-agama-body">
          <aside class="hs-agama-sidebar" aria-label="Agama model parameters">
            <div class="hs-agama-field">
              <label for="hs-agama-preset">Galaxy Preset</label>
              <select id="hs-agama-preset" data-field="preset_id">
                <option value="mw_mcmillan_qiso">Milky Way Disk (QuasiIsothermal)</option>
                <option value="mw_stellar_halo_dpl">Milky Way Halo (DoublePowerLaw)</option>
                <option value="thick_disk_warm">Warm Thick-Disk Galaxy (QuasiIsothermal)</option>
                <option value="compact_elliptical_dpl">Compact Elliptical (DoublePowerLaw)</option>
              </select>
            </div>
            <div class="hs-agama-field">
              <label for="hs-agama-df">Distribution Function f(J)</label>
              <select id="hs-agama-df" data-field="df_kind">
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
                <input id="hs-agama-mh" type="number" step="0.1" min="0.001" max="1000" data-field="halo_mass_1e12" value="1.1"/>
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
                <label for="hs-agama-iter">Iterations</label>
                <input id="hs-agama-iter" type="number" step="1" min="1" max="15" data-field="n_iterations" value="6"/>
              </div>
            </div>
            <div class="hs-agama-grid2">
              <div class="hs-agama-field">
                <label for="hs-agama-npart">Mock Stars</label>
                <input id="hs-agama-npart" type="number" step="64" min="64" max="4000" data-field="n_particles" value="480"/>
              </div>
              <div class="hs-agama-field">
                <label for="hs-agama-seed">Seed</label>
                <input id="hs-agama-seed" type="number" step="1" min="0" max="999999" data-field="seed" value="42"/>
              </div>
            </div>
            <button type="button" class="hs-agama-btn hs-agama-btn-primary" data-action="run">Solve Self-Consistent Model</button>
            <div class="hs-agama-error" data-slot="error" hidden role="alert" aria-live="assertive"></div>
          </aside>
          <section class="hs-agama-main">
            <div class="hs-agama-tabs">
              <div class="hs-agama-tab-list" role="tablist" aria-label="Agama visualization panels">
                <button type="button" class="hs-agama-tab" role="tab" data-tab="actions" aria-selected="true">Action Space (Jᵣ, Jφ, Jz)</button>
                <button type="button" class="hs-agama-tab" role="tab" data-tab="rotation" aria-selected="false">Rotation Curve v_c(R)</button>
                <button type="button" class="hs-agama-tab" role="tab" data-tab="ellipsoid" aria-selected="false">Velocity Ellipsoid (σ_R, σ_φ, σ_z)</button>
                <button type="button" class="hs-agama-tab" role="tab" data-tab="convergence" aria-selected="false">Convergence &amp; Meridional (R, z)</button>
              </div>
            </div>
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
                <div class="hs-agama-kpi-label">Virial 2T/|W| | Δ(R₀)</div>
                <div class="hs-agama-kpi-val" data-kpi="virial">--</div>
              </div>
            </div>
            <div class="hs-agama-canvas-wrap" data-slot="canvas-wrap">
              <canvas class="hs-agama-canvas" data-slot="canvas" aria-label="Agama interactive astrophysics plot"></canvas>
            </div>
            <footer class="hs-agama-footer">
              <span data-slot="footer-info">Ready | Vasiliev (2019), MNRAS, 482, 1525</span>
              <div class="hs-agama-export-row">
                <button type="button" class="hs-agama-btn" data-action="export-stars-csv">Export Stars CSV</button>
                <button type="button" class="hs-agama-btn" data-action="export-profile-csv">Export Profile CSV</button>
                <button type="button" class="hs-agama-btn" data-action="export-json">Export JSON</button>
                <button type="button" class="hs-agama-btn" data-action="export-python">Export run_agama.py</button>
                <button type="button" class="hs-agama-btn" data-action="copy-bibtex">Copy BibTeX</button>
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

    this.el.addEventListener('click', (e) => {
      if (e.target === this.el && !this.isPopout) {
        this.close();
        return;
      }
      const btn = (e.target as HTMLElement).closest<HTMLElement>('[data-action], [data-tab]');
      if (!btn) return;

      const tab = btn.dataset.tab as AgamaTabId | undefined;
      if (tab) {
        this.activeTab = tab;
        this.el.querySelectorAll<HTMLElement>('[data-tab]').forEach((t) => {
          t.setAttribute('aria-selected', t.dataset.tab === tab ? 'true' : 'false');
        });
        this.renderCanvas();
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
            triggerBlobDownload(
              new Blob([JSON.stringify(this.result, null, 2)], { type: 'application/json;charset=utf-8' }),
              `agama_${this.result.preset_id}.json`,
            );
          }
          break;
        case 'export-python':
          if (this.result) {
            triggerBlobDownload(
              new Blob([this.result.run_agama_py], { type: 'text/x-python;charset=utf-8' }),
              'run_agama.py',
            );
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
    setVal('n_iterations', this.req.n_iterations);
    setVal('n_particles', this.req.n_particles);
    setVal('seed', this.req.seed);
  }

  private readControlsIntoRequest(): void {
    const num = (field: string, fallback: number): number => {
      const el = this.el.querySelector<HTMLInputElement>(`[data-field="${field}"]`);
      const v = el ? Number(el.value) : NaN;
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
      n_iterations: Math.round(num('n_iterations', 6)),
      n_particles: Math.round(num('n_particles', 480)),
      seed: Math.max(0, Math.round(num('seed', 42))),
    };
  }

  private async fetchBridgeStatus(): Promise<void> {
    try {
      const resp = await fetch(`${API_BASE}/api/toolkits/agama/status`);
      if (!resp.ok) return;
      const status = (await resp.json()) as AgamaBridgeStatus;
      this.bridgeStatus = status;
      if (this.statusBadgeEl) {
        if (status.agama_available) {
          setDetectedOnlyBadge(this.statusBadgeEl, `agama ${status.agama_version ?? ''}`);
        } else {
          this.statusBadgeEl.textContent = 'Engine: Rust Native';
        }
      }
    } catch {
      // Keep default native badge
    }
  }

  private async runModel(): Promise<void> {
    this.abortCtrl?.abort();
    const ctrl = new AbortController();
    this.abortCtrl = ctrl;

    if (this.errorEl) {
      this.errorEl.hidden = true;
      this.errorEl.textContent = '';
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
        return;
      }
      this.result = data as AgamaToolkitResponse;
      this.updateSummaryUi();
      this.renderCanvas();
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') return;
      if (this.errorEl) {
        this.errorEl.textContent = err instanceof Error ? err.message : 'Agama solver request failed';
        this.errorEl.hidden = false;
      }
    }
  }

  private updateSummaryUi(): void {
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
      this.kpiEls.virial.textContent = `${s.virial_ratio_2t_over_w.toFixed(3)} | ${s.staeckel_delta_solar_kpc.toFixed(2)} kpc`;
    }
    if (this.footerInfoEl) {
      const bridgeTxt = this.bridgeStatus?.agama_available ? 'Native Rust, agama detected' : 'Native Rust Staeckel-fudge';
      this.footerInfoEl.textContent = `${bridgeTxt} | M_tot = ${formatSciUnicode(s.total_model_mass_msun)} M☉ | N = ${r.n_particles} | ${r.elapsed_ms.toFixed(1)} ms`;
    }
  }

  private isLightTheme(): boolean {
    if (typeof document === 'undefined') return false;
    return document.documentElement.dataset.theme === 'light';
  }

  private renderCanvas(): void {
    if (!this.canvasEl || !this.canvasWrapEl || !this.result) return;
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
    const res = this.result!;
    const stars = res.particles;
    const gap = 18;
    const pad = 48;
    const panelW = Math.floor((w - pad * 2 - gap) / 2);
    const panelH = h - pad * 2;

    const jphiVals = stars.map((s) => s.j_phi_kpc_kms);
    const xMin = Math.min(-200, ...jphiVals);
    const xMax = Math.max(500, ...jphiVals);
    const sqJrMax = Math.max(10, ...stars.map((s) => Math.sqrt(Math.max(0, s.j_r_kpc_kms))));
    const sqJzMax = Math.max(10, ...stars.map((s) => Math.sqrt(Math.max(0, s.j_z_kpc_kms))));

    const drawScatterPanel = (
      ox: number,
      title: string,
      yLabel: string,
      yMax: number,
      getY: (s: AgamaMockStar) => number,
    ) => {
      ctx.fillStyle = p.panelBg;
      ctx.fillRect(ox, pad, panelW, panelH);
      ctx.strokeStyle = p.axis;
      ctx.lineWidth = 1;
      ctx.strokeRect(ox, pad, panelW, panelH);

      // Grid lines
      ctx.strokeStyle = p.grid;
      for (let i = 1; i < 4; i++) {
        const gx = ox + (panelW * i) / 4;
        const gy = pad + (panelH * i) / 4;
        ctx.beginPath();
        ctx.moveTo(gx, pad);
        ctx.lineTo(gx, pad + panelH);
        ctx.moveTo(ox, gy);
        ctx.lineTo(ox + panelW, gy);
        ctx.stroke();
      }

      // Points colored by galactic component (bulge / disk / halo)
      for (const s of stars) {
        const nx = (s.j_phi_kpc_kms - xMin) / Math.max(1, xMax - xMin);
        const ny = getY(s) / Math.max(1, yMax);
        const px = ox + nx * panelW;
        const py = pad + panelH - Math.min(1, ny) * panelH;
        ctx.fillStyle =
          s.component === 'bulge' ? p.bulge : s.component === 'disk' ? p.disk : p.halo;
        ctx.globalAlpha = 0.78;
        ctx.beginPath();
        ctx.arc(px, py, 2.6, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;

      ctx.fillStyle = p.text;
      ctx.font = `600 12px ${UI_SANS}`;
      ctx.fillText(title, ox + 10, pad - 12);

      ctx.fillStyle = p.muted;
      ctx.font = `11px ${UI_MONO}`;
      ctx.fillText(`Jφ [${xMin.toFixed(0)}, ${xMax.toFixed(0)}] kpc km/s`, ox + 10, pad + panelH + 22);
      ctx.fillText(yLabel, ox + 10, pad + 16);
    };

    drawScatterPanel(
      pad,
      'Radial Action Space: √Jᵣ vs Jφ',
      `√Jᵣ max ${sqJrMax.toFixed(1)}`,
      sqJrMax * 1.05,
      (s) => Math.sqrt(Math.max(0, s.j_r_kpc_kms)),
    );
    drawScatterPanel(
      pad + panelW + gap,
      'Vertical Action Space: √Jz vs Jφ',
      `√Jz max ${sqJzMax.toFixed(1)}`,
      sqJzMax * 1.05,
      (s) => Math.sqrt(Math.max(0, s.j_z_kpc_kms)),
    );

    // Legend
    const legY = 20;
    const legItems: Array<[string, string]> = [
      ['Bulge', p.bulge],
      ['Disk', p.disk],
      ['Halo', p.halo],
    ];
    let lx = w - 210;
    ctx.font = `600 11px ${UI_SANS}`;
    for (const [label, col] of legItems) {
      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.arc(lx, legY - 4, 4, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = p.text;
      ctx.fillText(label, lx + 8, legY);
      lx += 64;
    }
  }

  private drawRotationCurve(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    p: Record<string, string>,
  ): void {
    const prof = this.result!.radial_profile;
    const padL = 62;
    const padR = 24;
    const padT = 38;
    const padB = 46;
    const pw = w - padL - padR;
    const ph = h - padT - padB;

    ctx.fillStyle = p.panelBg;
    ctx.fillRect(padL, padT, pw, ph);
    ctx.strokeStyle = p.axis;
    ctx.strokeRect(padL, padT, pw, ph);

    const rMax = prof[prof.length - 1]?.r_kpc ?? 30;
    const vMax = Math.max(100, ...prof.map((pt) => pt.v_circ_total_kms)) * 1.12;

    // Grid & ticks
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

    ctx.fillStyle = p.text;
    ctx.font = `600 12px ${UI_SANS}`;
    drawMathText(ctx, 'Circular Velocity Decomposition v_{c}(R) [km s^{-1}]', padL, 22);
    ctx.fillStyle = p.muted;
    ctx.font = `11px ${UI_MONO}`;
    ctx.fillText(`Galactocentric Radius R [0 .. ${rMax.toFixed(1)} kpc]`, padL + pw / 2 - 110, h - 14);

    // Legend
    const items: Array<[string, string]> = [
      ['Total v_c', p.total],
      ['Bulge', p.bulge],
      ['Disk', p.disk],
      ['Dark Halo', p.halo],
    ];
    let lx = padL + pw - 290;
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
    const prof = this.result!.radial_profile;
    const padL = 62;
    const padR = 24;
    const padT = 38;
    const padB = 46;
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
    }

    const plotCurve = (getY: (pt: AgamaRadialPoint) => number, color: string, lw = 2.2) => {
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
    ctx.fillText(`Galactocentric Radius R [0 .. ${rMax.toFixed(1)} kpc]`, padL + pw / 2 - 110, h - 14);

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
    const res = this.result!;
    const gap = 20;
    const pad = 48;
    const panelW = Math.floor((w - pad * 2 - gap) / 2);
    const panelH = h - pad * 2;

    // Left: Iteration convergence log10(max |dPhi/Phi|)
    const ox1 = pad;
    ctx.fillStyle = p.panelBg;
    ctx.fillRect(ox1, pad, panelW, panelH);
    ctx.strokeStyle = p.axis;
    ctx.strokeRect(ox1, pad, panelW, panelH);

    const iters = res.iterations;
    const logVals = iters.map((it) => Math.log10(Math.max(1e-6, it.max_rel_potential_change)));
    const yLo = Math.min(-4, ...logVals) - 0.3;
    const yHi = Math.max(-0.5, ...logVals) + 0.3;

    ctx.strokeStyle = p.total;
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    iters.forEach((_it, idx) => {
      const nx = iters.length > 1 ? idx / (iters.length - 1) : 0.5;
      const ny = (logVals[idx] - yLo) / Math.max(0.5, yHi - yLo);
      const x = ox1 + 14 + nx * (panelW - 28);
      const y = pad + panelH - 14 - ny * (panelH - 28);
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    ctx.fillStyle = p.text;
    ctx.font = `600 12px ${UI_SANS}`;
    ctx.fillText('Self-Consistent Convergence log₁₀ |ΔΦ/Φ|', ox1 + 8, pad - 12);
    ctx.fillStyle = p.muted;
    ctx.font = `11px ${UI_MONO}`;
    ctx.fillText(`Iterations 1 .. ${iters.length}`, ox1 + 8, pad + panelH + 22);

    // Right: Meridional (R, z) cross-section of mock stars
    const ox2 = pad + panelW + gap;
    ctx.fillStyle = p.panelBg;
    ctx.fillRect(ox2, pad, panelW, panelH);
    ctx.strokeStyle = p.axis;
    ctx.strokeRect(ox2, pad, panelW, panelH);

    const rMax = Math.max(10, ...res.particles.map((s) => s.r_kpc));
    const zMax = Math.max(3, ...res.particles.map((s) => Math.abs(s.z_kpc)));
    for (const s of res.particles) {
      const px = ox2 + (s.r_kpc / rMax) * panelW;
      const py = pad + panelH * 0.5 - (s.z_kpc / (2 * zMax)) * panelH;
      ctx.fillStyle =
        s.component === 'bulge' ? p.bulge : s.component === 'disk' ? p.disk : p.halo;
      ctx.globalAlpha = 0.78;
      ctx.beginPath();
      ctx.arc(px, py, 2.4, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;

    ctx.fillStyle = p.text;
    ctx.font = `600 12px ${UI_SANS}`;
    ctx.fillText('Meridional Mock Sample (R, z)', ox2 + 8, pad - 12);
    ctx.fillStyle = p.muted;
    ctx.font = `11px ${UI_MONO}`;
    ctx.fillText(`R [0 .. ${rMax.toFixed(1)} kpc] | z [±${zMax.toFixed(1)} kpc]`, ox2 + 8, pad + panelH + 22);
  }
}
