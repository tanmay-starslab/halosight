import { API_BASE } from '../api/client';
import { getToolkitGlassIcon } from '../icons/toolkitGlassIcons';
import { triggerBlobDownload } from '../lib/exportUtils';
import { consumeEscapeEvent } from '../lib/modalOverlayGuard';
import { workspaceRouter } from '../state/workspaceRouter';
import { observeElementResize, prepareHiDpiCanvas } from '../utils/canvasHiDpi';
import { formatSciUnicode } from '../utils/mathFormat';
import { uisfx } from '../utils/uisfx';
import { UI_SANS } from '../utils/typography';

import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { bindRovingTablist, syncRovingTablistState } from '../lib/rovingTablist';
import { renderSkeletonCardStack, renderSkeletonLines } from '../lib/skeletonMarkup';
import { LabView } from './LabView';
import {
  TOOLKIT_UPLOAD_WITH_HDF5_ACCEPT,
  exportToolkitJson,
  extractNumericPairs,
  formatEngineProvenance,
  parseUploadedToolkitFile,
  triggerToolkitEnvInstall,
  type EngineProvenanceMode,
  type UploadedToolkitDataset,
} from '../lib/toolkitRealTools';
import {
  isManagedEnvReady,
  runUpstreamPianistpyProfile,
  type UpstreamPianistpyResult,
} from '../lib/sedSpectraRealTools';
export type PianistpyProfileKind = 'nfw' | 'hernquist' | 'dehnen' | 'plummer';
export type PianistpyAnisotropyModel = 'isotropic' | 'osipkov_merritt' | 'cuddeford';
export type PianistpyTabId = 'density' | 'df' | 'los' | 'particles' | 'lab';

export interface PianistpyToolkitRequest {
  preset_id: string;
  profile: PianistpyProfileKind;
  mass_msun: number;
  r_s_kpc: number;
  dehnen_gamma: number;
  anisotropy: PianistpyAnisotropyModel;
  r_a_kpc: number;
  beta_0: number;
  r_t_kpc: number;
  smooth_truncation: boolean;
  n_radial: number;
  n_particles: number;
  seed: number;
}

export interface PianistpyRadialPoint {
  r_kpc: number;
  rho_msun_kpc3: number;
  rho_untruncated_msun_kpc3: number;
  m_enc_msun: number;
  phi_kms2: number;
  psi_kms2: number;
  v_circ_kms: number;
  v_esc_kms: number;
  beta: number;
  sigma_r_kms: number;
  sigma_t_kms: number;
  sigma_3d_kms: number;
}

export interface PianistpyLosPoint {
  r_proj_kpc: number;
  sigma_surf_msun_kpc2: number;
  sigma_los_kms: number;
}

export interface PianistpyDfPoint {
  q_kms2: number;
  q_norm: number;
  f_q: number;
  log10_f_q: number;
  r_equiv_kpc: number;
  is_positive: boolean;
}

export interface PianistpyParticle {
  id: number;
  x_kpc: number;
  y_kpc: number;
  z_kpc: number;
  r_kpc: number;
  vx_kms: number;
  vy_kms: number;
  vz_kms: number;
  v_r_kms: number;
  v_t_kms: number;
  energy_kms2: number;
  l_kpc_kms: number;
  mass_msun: number;
}

export interface PianistpyVirialSummary {
  total_mass_msun: number;
  particle_mass_msun: number;
  r_half_kpc: number;
  v_max_kms: number;
  r_vmax_kpc: number;
  phi_center_kms2: number;
  phi_trunc_kms2: number;
  kinetic_energy_msun_kms2: number;
  potential_energy_msun_kms2: number;
  virial_ratio_2t_over_w: number;
  virial_deviation_pct: number;
  bound_fraction: number;
  empirical_beta_global: number;
  empirical_sigma_1d_kms: number;
  df_non_negative: boolean;
  df_positive_fraction: number;
}

export interface PianistpyPreset {
  id: string;
  name: string;
  summary: string;
  request: PianistpyToolkitRequest;
}

export interface PianistpyBridgeStatus {
  native_engine: string;
  native_available: boolean;
  python_version: string | null;
  pianistpy_available: boolean;
  pianistpy_version: string | null;
  jax_available: boolean;
  jax_version: string | null;
  scipy_available: boolean;
  scipy_version: string | null;
  external_bridge_ready: boolean;
  install_command: string;
}

export interface PianistpyToolkitResponse {
  preset_id: string;
  profile: PianistpyProfileKind;
  anisotropy: PianistpyAnisotropyModel;
  mass_msun: number;
  r_s_kpc: number;
  dehnen_gamma: number;
  r_a_kpc: number;
  beta_0: number;
  r_t_kpc: number;
  smooth_truncation: boolean;
  n_particles: number;
  seed: number;
  virial: PianistpyVirialSummary;
  radial_profile: PianistpyRadialPoint[];
  los_profile: PianistpyLosPoint[];
  df_profile: PianistpyDfPoint[];
  particles: PianistpyParticle[];
  run_pianistpy_py: string;
  bibtex: string;
  presets: PianistpyPreset[];
  elapsed_ms: number;
}

export const PIANISTPY_PRESET_IDS = [
  'mw_nfw_om',
  'dwarf_hernquist_iso',
  'cuspy_dehnen_cuddeford',
  'cluster_plummer_tangential',
] as const;

export type PianistpyPresetId = (typeof PIANISTPY_PRESET_IDS)[number];

export const PIANISTPY_PRESET_REQUESTS: Readonly<Record<PianistpyPresetId, PianistpyToolkitRequest>> = {
  mw_nfw_om: {
    preset_id: 'mw_nfw_om',
    profile: 'nfw',
    mass_msun: 1.0e12,
    r_s_kpc: 16.0,
    dehnen_gamma: 1.0,
    anisotropy: 'osipkov_merritt',
    r_a_kpc: 25.0,
    beta_0: 0.0,
    r_t_kpc: 220.0,
    smooth_truncation: true,
    n_radial: 64,
    n_particles: 600,
    seed: 42,
  },
  dwarf_hernquist_iso: {
    preset_id: 'dwarf_hernquist_iso',
    profile: 'hernquist',
    mass_msun: 1.0e9,
    r_s_kpc: 1.2,
    dehnen_gamma: 1.0,
    anisotropy: 'isotropic',
    r_a_kpc: 4.0,
    beta_0: 0.0,
    r_t_kpc: 15.0,
    smooth_truncation: true,
    n_radial: 64,
    n_particles: 600,
    seed: 101,
  },
  cuspy_dehnen_cuddeford: {
    preset_id: 'cuspy_dehnen_cuddeford',
    profile: 'dehnen',
    mass_msun: 5.0e10,
    r_s_kpc: 4.0,
    dehnen_gamma: 1.5,
    anisotropy: 'cuddeford',
    r_a_kpc: 8.0,
    beta_0: 0.25,
    r_t_kpc: 60.0,
    smooth_truncation: true,
    n_radial: 64,
    n_particles: 600,
    seed: 77,
  },
  cluster_plummer_tangential: {
    preset_id: 'cluster_plummer_tangential',
    profile: 'plummer',
    mass_msun: 5.0e5,
    r_s_kpc: 0.008,
    dehnen_gamma: 1.0,
    anisotropy: 'cuddeford',
    r_a_kpc: 0.03,
    beta_0: -0.3,
    r_t_kpc: 0.12,
    smooth_truncation: true,
    n_radial: 64,
    n_particles: 600,
    seed: 19,
  },
};

export function resolvePianistpyPresetRequest(presetId: string): PianistpyToolkitRequest | null {
  if (PIANISTPY_PRESET_IDS.includes(presetId as PianistpyPresetId)) {
    return { ...PIANISTPY_PRESET_REQUESTS[presetId as PianistpyPresetId] };
  }
  return null;
}

export function defaultPianistpyRequest(): PianistpyToolkitRequest {
  return { ...PIANISTPY_PRESET_REQUESTS.mw_nfw_om };
}

export function formatParticlesCsv(particles: readonly PianistpyParticle[]): string {
  const lines = ['id,x_kpc,y_kpc,z_kpc,vx_kms,vy_kms,vz_kms,v_r_kms,v_t_kms,mass_msun'];
  for (const p of particles) {
    lines.push(
      [
        p.id,
        p.x_kpc.toFixed(6),
        p.y_kpc.toFixed(6),
        p.z_kpc.toFixed(6),
        p.vx_kms.toFixed(4),
        p.vy_kms.toFixed(4),
        p.vz_kms.toFixed(4),
        p.v_r_kms.toFixed(4),
        p.v_t_kms.toFixed(4),
        p.mass_msun.toExponential(6),
      ].join(','),
    );
  }
  return lines.join('\n') + '\n';
}

export function formatParticlesGadgetAscii(res: PianistpyToolkitResponse): string {
  const header = [
    `# ASCII particle table (not a GADGET IC file) generated by HaloSight PIANISTpy`,
    `# Profile=${res.profile} Anisotropy=${res.anisotropy} N=${res.particles.length} Seed=${res.seed}`,
    `# UnitLength_in_kpc=1.0 UnitVelocity_in_kms=1.0 UnitMass_in_1e10Msun=1.0`,
    `# Virial_2T_over_W=${res.virial.virial_ratio_2t_over_w.toFixed(5)} BoundFraction=${res.virial.bound_fraction.toFixed(4)}`,
    `# Columns: id x_kpc y_kpc z_kpc vx_kms vy_kms vz_kms mass_1e10Msun`,
  ];
  for (const p of res.particles) {
    header.push(
      `${p.id} ${p.x_kpc.toFixed(6)} ${p.y_kpc.toFixed(6)} ${p.z_kpc.toFixed(6)} ${p.vx_kms.toFixed(4)} ${p.vy_kms.toFixed(4)} ${p.vz_kms.toFixed(4)} ${(p.mass_msun / 1e10).toExponential(6)}`,
    );
  }
  return header.join('\n') + '\n';
}

const STYLE_ID = 'hs-pianistpy-toolkit-styles';

function ensureStyles(): void {
  if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `
    .hs-pianistpy-backdrop {
      position: fixed;
      inset: 0;
      z-index: var(--z-modal);
      display: flex;
      align-items: center;
      justify-content: center;
      background: rgba(6, 10, 22, 0.72);
      backdrop-filter: blur(8px);
      padding: 16px;
    }
    .hs-pianistpy-backdrop[hidden] { display: none !important; }
    .hs-pianistpy-window {
      width: min(1180px, 96vw);
      height: min(840px, 92vh);
      display: flex;
      flex-direction: column;
      border-radius: 16px;
      overflow: hidden;
      background: var(--bg-panel, #0f1629);
      color: var(--text-primary, #eef3ff);
      border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.22));
      box-shadow: 0 24px 64px rgba(0, 0, 0, 0.45);
    }
    .hs-pianistpy-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 12px 18px;
      border-bottom: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.2));
      background: var(--bg-elevated, rgba(255, 255, 255, 0.03));
    }
    .hs-pianistpy-title-group {
      display: flex;
      align-items: center;
      gap: 12px;
      min-width: 0;
    }
    .hs-pianistpy-title {
      font-size: 16px;
      font-weight: 700;
      margin: 0;
      color: var(--text-primary, #eef3ff);
    }
    .hs-pianistpy-subtitle {
      font-size: 12px;
      margin: 2px 0 0;
      color: var(--text-secondary, #a8b7d4);
    }
    .hs-pianistpy-header-actions {
      display: flex;
      align-items: center;
      gap: 8px;
    }
    .hs-pianistpy-badge {
      font-size: 11px;
      font-weight: 600;
      padding: 4px 10px;
      border-radius: 999px;
      border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.28));
      background: var(--bg-surface, rgba(56, 189, 248, 0.12));
      color: var(--text-primary, #eef3ff);
      white-space: nowrap;
    }
    .hs-pianistpy-body {
      flex: 1;
      min-height: 0;
      display: grid;
      grid-template-columns: 310px 1fr;
      overflow: hidden;
    }
    .hs-pianistpy-body.hs-pianistpy-body-lab {
      grid-template-columns: 1fr;
    }
    .hs-pianistpy-body.hs-pianistpy-body-lab .hs-pianistpy-controls,
    .hs-pianistpy-body.hs-pianistpy-body-lab .hs-pianistpy-kpis,
    .hs-pianistpy-body.hs-pianistpy-body-lab .hs-pianistpy-error-box,
    .hs-pianistpy-body.hs-pianistpy-body-lab .hs-pianistpy-status {
      display: none;
    }
    .hs-pianistpy-window.hs-pianistpy-mode-lab [data-role="bridge-badge"],
    .hs-pianistpy-window.hs-pianistpy-mode-lab [data-action="install-env"],
    .hs-pianistpy-window.hs-pianistpy-mode-lab [data-action="run-upstream"] {
      display: none !important;
    }
    .hs-pianistpy-controls {
      padding: 14px 16px;
      overflow-y: auto;
      border-right: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.2));
      display: flex;
      flex-direction: column;
      gap: 12px;
    }
    .hs-pianistpy-field {
      display: flex;
      flex-direction: column;
      gap: 4px;
    }
    .hs-pianistpy-field label {
      font-size: 12px;
      font-weight: 600;
      color: var(--text-secondary, #b8c7e0);
      display: flex;
      justify-content: space-between;
      align-items: center;
    }
    .hs-pianistpy-field select,
    .hs-pianistpy-field input[type="number"] {
      width: 100%;
      min-height: 24px;
      padding: 6px 8px;
      border-radius: 8px;
      border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.28));
      background: var(--bg-input, rgba(15, 23, 42, 0.65));
      color: var(--text-primary, #eef3ff);
      font-size: 12px;
    }
    .hs-pianistpy-field input[type="range"] {
      width: 100%;
      accent-color: #38bdf8;
    }
    .hs-pianistpy-check {
      display: flex;
      align-items: center;
      gap: 8px;
      font-size: 12px;
      color: var(--text-primary, #eef3ff);
      cursor: pointer;
    }
    .hs-pianistpy-btn-row {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      margin-top: 4px;
    }
    .hs-pianistpy-btn {
      min-height: 24px;
      min-width: 24px;
      padding: 7px 11px;
      border-radius: 8px;
      border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.28));
      background: var(--bg-surface, rgba(255, 255, 255, 0.06));
      color: var(--text-primary, #eef3ff);
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
    }
    .hs-pianistpy-btn:hover {
      border-color: #38bdf8;
    }
    .hs-pianistpy-btn-primary {
      background: #0369a1;
      border-color: #0369a1;
      color: #ffffff;
    }
    .hs-pianistpy-btn-primary:hover {
      background: #075985;
    }
    .hs-pianistpy-main {
      display: flex;
      flex-direction: column;
      min-width: 0;
      min-height: 0;
      padding: 14px 16px;
      gap: 10px;
    }
    .hs-pianistpy-kpis {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 8px;
    }
    .hs-pianistpy-kpi {
      padding: 8px 10px;
      border-radius: 10px;
      border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.2));
      background: var(--bg-elevated, rgba(255, 255, 255, 0.03));
    }
    .hs-pianistpy-kpi-label {
      font-size: 11px;
      color: var(--text-secondary, #a8b7d4);
    }
    .hs-pianistpy-kpi-val {
      font-size: 14px;
      font-weight: 700;
      color: var(--text-primary, #eef3ff);
      margin-top: 2px;
    }
    .hs-pianistpy-tabs {
      display: flex;
      gap: 6px;
      border-bottom: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.2));
      padding-bottom: 8px;
    }
    .hs-pianistpy-tab {
      min-height: 24px;
      min-width: 24px;
      padding: 6px 12px;
      border-radius: 8px;
      border: 1px solid transparent;
      background: transparent;
      color: var(--text-secondary, #a8b7d4);
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
    }
    .hs-pianistpy-tab[aria-selected="true"] {
      background: rgba(56, 189, 248, 0.16);
      border-color: rgba(56, 189, 248, 0.45);
      color: var(--text-primary, #eef3ff);
    }
    .hs-pianistpy-canvas-wrap {
      flex: 1;
      min-height: 280px;
      position: relative;
      border-radius: 12px;
      overflow: hidden;
      border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.2));
      background: var(--bg-canvas, #0a1020);
    }
    .hs-pianistpy-canvas-wrap[hidden],
    .hs-pianistpy-lab-panel[hidden] {
      display: none;
    }
    .hs-pianistpy-lab-panel {
      flex: 1;
      min-height: 0;
      overflow: auto;
    }
    .hs-pianistpy-canvas {
      width: 100%;
      height: 100%;
      display: block;
    }
    .hs-pianistpy-skeleton-layer {
      position: absolute;
      inset: 0;
      z-index: 2;
      padding: 16px;
      display: flex;
      flex-direction: column;
      justify-content: center;
      background: var(--bg-canvas, #0a1020);
    }
    .hs-pianistpy-skeleton-layer[hidden] {
      display: none;
    }
    .hs-pianistpy-error-box {
      padding: 8px 12px;
      border-radius: 8px;
      font-size: 12px;
      line-height: 1.4;
      background: rgba(239, 68, 68, 0.16);
      border: 1px solid rgba(239, 68, 68, 0.45);
      color: #fca5a5;
    }
    .hs-pianistpy-error-box[hidden] {
      display: none;
    }
    .hs-pianistpy-status {
      font-size: 12px;
      color: var(--text-secondary, #a8b7d4);
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 10px;
    }
    [data-theme="light"] .hs-pianistpy-window {
      background: #f8fafc;
      color: #0f172a;
      border-color: #cbd5e1;
    }
    [data-theme="light"] .hs-pianistpy-header,
    [data-theme="light"] .hs-pianistpy-kpi {
      background: #ffffff;
      border-color: #cbd5e1;
    }
    [data-theme="light"] .hs-pianistpy-title,
    [data-theme="light"] .hs-pianistpy-kpi-val,
    [data-theme="light"] .hs-pianistpy-check,
    [data-theme="light"] .hs-pianistpy-badge,
    [data-theme="light"] .hs-pianistpy-btn {
      color: #0f172a;
    }
    [data-theme="light"] .hs-pianistpy-btn-primary {
      background: #0369a1;
      border-color: #0369a1;
      color: #ffffff;
    }
    [data-theme="light"] .hs-pianistpy-btn-primary:hover {
      background: #075985;
    }
    [data-theme="light"] .hs-pianistpy-subtitle,
    [data-theme="light"] .hs-pianistpy-field label,
    [data-theme="light"] .hs-pianistpy-kpi-label,
    [data-theme="light"] .hs-pianistpy-status,
    [data-theme="light"] .hs-pianistpy-tab {
      color: #334155;
    }
    [data-theme="light"] .hs-pianistpy-tab[aria-selected="true"] {
      background: #e0f2fe;
      border-color: #0284c7;
      color: #0c4a6e;
    }
    [data-theme="light"] .hs-pianistpy-field select,
    [data-theme="light"] .hs-pianistpy-field input[type="number"] {
      background: #ffffff;
      color: #0f172a;
      border-color: #94a3b8;
    }
    [data-theme="light"] .hs-pianistpy-canvas-wrap {
      background: #ffffff;
      border-color: #cbd5e1;
    }
    [data-theme="light"] .hs-pianistpy-skeleton-layer {
      background: #ffffff;
    }
    [data-theme="light"] .hs-pianistpy-error-box {
      background: #fee2e2;
      border-color: #f87171;
      color: #991b1b;
    }
    @media (prefers-reduced-motion: reduce) {
      .hs-pianistpy-backdrop,
      .hs-pianistpy-btn,
      .hs-pianistpy-tab {
        transition: none !important;
        animation: none !important;
      }
    }
    @media (max-width: 860px) {
      .hs-pianistpy-body {
        grid-template-columns: 1fr;
        overflow-y: auto;
      }
      .hs-pianistpy-controls {
        border-right: none;
        border-bottom: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.2));
      }
      .hs-pianistpy-kpis {
        grid-template-columns: repeat(2, minmax(0, 1fr));
      }
    }
  `;
  document.head.appendChild(style);
}

export interface PianistpyToolkitModalOptions {
  onPopOut?: () => void;
  onNotify?: (msg: string, sub?: string) => void;
}

export class PianistpyToolkitModal {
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
  readonly el: HTMLElement;
  private focusTrap: ModalFocusTrap | null = null;
  private req: PianistpyToolkitRequest = defaultPianistpyRequest();
  private lastResult: PianistpyToolkitResponse | null = null;
  private bridgeStatus: PianistpyBridgeStatus | null = null;
  private jaxEnvReady = false;
  private activeEngineMode: EngineProvenanceMode = 'analytical_preview';
  private upstreamResult: UpstreamPianistpyResult | null = null;
  private uploadedDataset: UploadedToolkitDataset | null = null;
  private uploadedPairs: { xCol: string; yCol: string; xs: number[]; ys: number[] } | null = null;
  private installBusy = false;
  private activeTab: PianistpyTabId = 'density';
  private labView: LabView | null = null;
  private isOpen = false;
  private requestSeq = 0;
  private activeController: AbortController | null = null;
  private yawRad = 0.55;
  private pitchRad = 0.35;
  private isDragging3d = false;
  private lastDragX = 0;
  private lastDragY = 0;
  private resizeObserver: ResizeObserver | null = null;
  private previouslyFocused: HTMLElement | null = null;
  private readonly onPopOut?: () => void;
  private readonly onNotify?: (msg: string, sub?: string) => void;
  private readonly handleKeyDown = (ev: KeyboardEvent): void => {
    if (ev.key === 'Escape' && !ev.defaultPrevented && this.isOpen) {
      consumeEscapeEvent(ev);
      this.close();
    }
  };

  private canvasEl!: HTMLCanvasElement;
  private canvasSkeletonEl!: HTMLElement;
  private errorBannerEl!: HTMLElement;
  private statusEl!: HTMLElement;
  private bridgeBadgeEl!: HTMLElement;
  private kpiVirialEl!: HTMLElement;
  private kpiMassEl!: HTMLElement;
  private kpiVmaxEl!: HTMLElement;
  private kpiDfEl!: HTMLElement;

  constructor(options: PianistpyToolkitModalOptions = {}) {
    this.onPopOut = options.onPopOut;
    this.onNotify = options.onNotify;
    ensureStyles();

    this.el = document.createElement('div');
    this.el.className = 'hs-pianistpy-backdrop';
    this.el.setAttribute('role', 'dialog');
    this.el.setAttribute('aria-modal', 'true');
    this.el.setAttribute('aria-label', 'PIANISTpy Anisotropic Halo IC');
    this.el.setAttribute('aria-hidden', 'true');
    this.el.hidden = true;

    this.renderShell();
    this.bindEvents();
    document.body.appendChild(this.el);
  }

  private renderShell(): void {
    const iconSvg = getToolkitGlassIcon('pianistpy', 30);
    this.el.innerHTML = `
      <div class="hs-pianistpy-window">
        <div class="hs-pianistpy-header">
          <div class="hs-pianistpy-title-group">
            <span class="hs-pianistpy-icon">${iconSvg}</span>
            <div>
              <h2 class="hs-pianistpy-title">PIANISTpy Anisotropic Halo &amp; IC</h2>
              <p class="hs-pianistpy-subtitle">Spherical anisotropic equilibrium halos (Osipkov-Merritt &amp; Cuddeford) + N-body IC sampler</p>
            </div>
          </div>
          <div class="hs-pianistpy-header-actions">
            <span class="hs-pianistpy-badge" data-role="bridge-badge" data-tooltip="HaloSight Analytical Preview Jeans/DF solver; install managed jax env for real upstream pianistpy">Analytical Preview</span>
            <button type="button" class="hs-pianistpy-btn" data-cursor="pointer" data-action="install-env" style="display:none;" data-tooltip="Install managed Python uv environment 'jax' with PIANISTpy and JAX">Install Managed Env (jax)</button>
            <button type="button" class="hs-pianistpy-btn" data-cursor="pointer" data-action="run-upstream" style="display:none;" data-tooltip="Execute real upstream Python/JAX PIANISTpy via HaloSight upstream runner">Run Upstream</button>
            <button type="button" class="hs-pianistpy-btn" data-cursor="pointer" data-action="popout" data-tooltip="Open PIANISTpy in a dedicated window">Pop Out</button>
            <button type="button" class="hs-pianistpy-btn" data-cursor="pointer" data-action="close" data-tooltip="Close PIANISTpy">Close</button>
          </div>
        </div>
        <div class="hs-pianistpy-body">
          <aside class="hs-pianistpy-controls">
            <div class="hs-pianistpy-field">
              <label for="pianistpy-preset">Halo Preset</label>
              <select id="pianistpy-preset" data-cursor="pointer" data-input="preset_id">
                <option value="mw_nfw_om">Milky Way NFW (Osipkov-Merritt)</option>
                <option value="dwarf_hernquist_iso">Classical dSph Hernquist (Isotropic)</option>
                <option value="cuspy_dehnen_cuddeford">Cuspy Dehnen (Cuddeford Radial)</option>
                <option value="cluster_plummer_tangential">Globular Plummer (Tangential Core)</option>
              </select>
            </div>
            <div class="hs-pianistpy-field">
              <label for="pianistpy-profile">Density Profile</label>
              <select id="pianistpy-profile" data-cursor="pointer" data-input="profile">
                <option value="nfw">NFW</option>
                <option value="hernquist">Hernquist</option>
                <option value="dehnen">Dehnen (general γ)</option>
                <option value="plummer">Plummer</option>
              </select>
            </div>
            <div class="hs-pianistpy-field">
              <label for="pianistpy-aniso">Velocity Anisotropy β(r)</label>
              <select id="pianistpy-aniso" data-cursor="pointer" data-input="anisotropy">
                <option value="osipkov_merritt">Osipkov-Merritt</option>
                <option value="cuddeford">Cuddeford</option>
                <option value="isotropic">Isotropic (β = 0)</option>
              </select>
            </div>
            <div class="hs-pianistpy-field">
              <label for="pianistpy-logm" data-tooltip="M₀ normalises the untruncated profile (NFW: mass inside 10 rₛ); the delivered mass after the taper is shown as Total Mass"><span>Profile Mass log₁₀(M₀ / M☉)</span><span data-val="logm">12.00</span></label>
              <input id="pianistpy-logm" type="range" min="4.5" max="15.0" step="0.1" value="12.0" data-cursor="pointer" data-input="logm">
            </div>
            <div class="hs-pianistpy-field">
              <label for="pianistpy-rs"><span>Scale Radius rₛ [kpc]</span><span data-val="r_s_kpc">16.0</span></label>
              <input id="pianistpy-rs" type="number" min="0.001" max="5000" step="0.1" value="16.0" data-input="r_s_kpc">
            </div>
            <div class="hs-pianistpy-field" data-group="dehnen">
              <label for="pianistpy-gamma"><span>Dehnen Inner Slope γ</span><span data-val="dehnen_gamma">1.00</span></label>
              <input id="pianistpy-gamma" type="range" min="0.0" max="1.95" step="0.05" value="1.0" data-cursor="pointer" data-input="dehnen_gamma">
            </div>
            <div class="hs-pianistpy-field" data-group="ra">
              <label for="pianistpy-ra"><span>Anisotropy Radius rₐ [kpc]</span><span data-val="r_a_kpc">25.0</span></label>
              <input id="pianistpy-ra" type="number" min="0.001" max="10000" step="0.5" value="25.0" data-input="r_a_kpc">
            </div>
            <div class="hs-pianistpy-field" data-group="beta0">
              <label for="pianistpy-beta0"><span>Central Anisotropy β₀</span><span data-val="beta_0">0.00</span></label>
              <input id="pianistpy-beta0" type="range" min="-0.5" max="0.5" step="0.05" value="0.0" data-cursor="pointer" data-input="beta_0">
            </div>
            <div class="hs-pianistpy-field">
              <label for="pianistpy-rt"><span>Truncation Radius rₜ [kpc]</span><span data-val="r_t_kpc">220.0</span></label>
              <input id="pianistpy-rt" type="number" min="0.01" max="50000" step="1.0" value="220.0" data-input="r_t_kpc">
            </div>
            <label class="hs-pianistpy-check" data-cursor="pointer">
              <input type="checkbox" checked data-cursor="pointer" data-input="smooth_truncation">
              <span data-tooltip="HaloSight radial density taper; the Python export uses PIANISTpy phase-space truncation">Smooth density taper at rₜ</span>
            </label>
            <div class="hs-pianistpy-field">
              <label for="pianistpy-npart"><span>N-Body Particles N</span><span data-val="n_particles">600</span></label>
              <input id="pianistpy-npart" type="range" min="100" max="3000" step="50" value="600" data-cursor="pointer" data-input="n_particles">
            </div>
            <div class="hs-pianistpy-field">
              <label for="pianistpy-seed"><span>PRNG Seed</span></label>
              <input id="pianistpy-seed" type="number" min="0" max="9999999" step="1" value="42" data-input="seed">
            </div>
            <div class="hs-pianistpy-field">
              <label for="pianistpy-upload-input"><span>User Halo Profile / ICs</span></label>
              <input id="pianistpy-upload-input" type="file" accept="${TOOLKIT_UPLOAD_WITH_HDF5_ACCEPT}" data-input="upload-file" style="display:none;" aria-label="Upload user halo profile or particle IC file">
              <div style="display:flex;gap:6px;">
                <button type="button" class="hs-pianistpy-btn" data-cursor="pointer" data-action="upload-file" style="flex:1;">Upload CSV / FITS / HDF5</button>
                <button type="button" class="hs-pianistpy-btn" data-cursor="pointer" data-action="clear-upload" style="display:none;">Clear</button>
              </div>
              <div data-role="upload-status" style="font-size:11px;opacity:0.85;">No user dataset loaded</div>
            </div>
            <div class="hs-pianistpy-btn-row">
              <button type="button" class="hs-pianistpy-btn hs-pianistpy-btn-primary" data-cursor="pointer" data-action="run" data-tooltip="Solve equilibrium halo and resample N-body ICs">Solve &amp; Sample</button>
              <button type="button" class="hs-pianistpy-btn" data-cursor="pointer" data-action="export-csv" data-tooltip="Download 6D particle ICs as CSV">CSV</button>
              <button type="button" class="hs-pianistpy-btn" data-cursor="pointer" data-action="export-json" data-tooltip="Download full PIANISTpy equilibrium and IC payload with provenance as JSON">JSON</button>
              <button type="button" class="hs-pianistpy-btn" data-cursor="pointer" data-action="export-gadget" data-tooltip="Download particles as an ASCII table (kpc, km/s, 10¹⁰ M☉)">ASCII</button>
              <button type="button" class="hs-pianistpy-btn" data-cursor="pointer" data-action="export-py" data-tooltip="Download canonical run_pianistpy.py script">Python</button>
              <button type="button" class="hs-pianistpy-btn" data-cursor="pointer" data-action="copy-bibtex" data-tooltip="Copy PIANISTpy BibTeX citations">BibTeX</button>
            </div>
          </aside>
          <section class="hs-pianistpy-main">
            <div class="hs-pianistpy-error-box" data-role="error-banner" role="alert" hidden></div>
            <div class="hs-pianistpy-kpis">
              <div class="hs-pianistpy-kpi">
                <div class="hs-pianistpy-kpi-label">Virial Ratio 2T/|W|</div>
                <div class="hs-pianistpy-kpi-val" data-kpi="virial">--</div>
              </div>
              <div class="hs-pianistpy-kpi">
                <div class="hs-pianistpy-kpi-label">Total Mass &amp; r₁/₂</div>
                <div class="hs-pianistpy-kpi-val" data-kpi="mass">--</div>
              </div>
              <div class="hs-pianistpy-kpi">
                <div class="hs-pianistpy-kpi-label">Peak V_max</div>
                <div class="hs-pianistpy-kpi-val" data-kpi="vmax">--</div>
              </div>
              <div class="hs-pianistpy-kpi">
                <div class="hs-pianistpy-kpi-label">Bound &amp; DF f(Q) ≥ 0</div>
                <div class="hs-pianistpy-kpi-val" data-kpi="df">--</div>
              </div>
            </div>
            <div class="hs-pianistpy-tabs" role="tablist" aria-label="PIANISTpy diagnostics">
              <button type="button" id="pianistpy-tab-density" class="hs-pianistpy-tab" data-cursor="pointer" role="tab" tabindex="0" aria-selected="true" aria-controls="pianistpy-tabpanel" data-tab="density">Density &amp; Anisotropy</button>
              <button type="button" id="pianistpy-tab-df" class="hs-pianistpy-tab" data-cursor="pointer" role="tab" tabindex="-1" aria-selected="false" aria-controls="pianistpy-tabpanel" data-tab="df">Phase-Space f(E,L)</button>
              <button type="button" id="pianistpy-tab-los" class="hs-pianistpy-tab" data-cursor="pointer" role="tab" tabindex="-1" aria-selected="false" aria-controls="pianistpy-tabpanel" data-tab="los">LOS Dispersion</button>
              <button type="button" id="pianistpy-tab-particles" class="hs-pianistpy-tab" data-cursor="pointer" role="tab" tabindex="-1" aria-selected="false" aria-controls="pianistpy-tabpanel" data-tab="particles">3D Particle IC Preview</button>
              <button type="button" id="pianistpy-tab-lab" class="hs-pianistpy-tab" data-cursor="pointer" role="tab" tabindex="-1" aria-selected="false" aria-controls="pianistpy-panel-lab" data-tab="lab" data-tooltip="Runs pianistpy equilibrium sampling on your parameters">Your data</button>
            </div>
            <div id="pianistpy-tabpanel" class="hs-pianistpy-canvas-wrap" role="tabpanel" aria-labelledby="pianistpy-tab-density">
              <div class="hs-pianistpy-skeleton-layer" data-role="canvas-skeleton" hidden></div>
              <canvas role="img" class="hs-pianistpy-canvas" data-cursor="crosshair" data-role="canvas" aria-label="Pianistpy diagnostic plot"></canvas>
            </div>
            <div id="pianistpy-panel-lab" class="hs-pianistpy-lab-panel" role="tabpanel" aria-labelledby="pianistpy-tab-lab" hidden></div>
            <div class="hs-pianistpy-status" data-role="status" role="status" aria-live="polite">Ready to solve spherical anisotropic halo equilibrium.</div>
          </section>
        </div>
      </div>
    `;

    this.canvasEl = this.el.querySelector('[data-role="canvas"]') as HTMLCanvasElement;
    this.canvasSkeletonEl = this.el.querySelector('[data-role="canvas-skeleton"]') as HTMLElement;
    this.errorBannerEl = this.el.querySelector('[data-role="error-banner"]') as HTMLElement;
    this.statusEl = this.el.querySelector('[data-role="status"]') as HTMLElement;
    this.bridgeBadgeEl = this.el.querySelector('[data-role="bridge-badge"]') as HTMLElement;
    this.kpiVirialEl = this.el.querySelector('[data-kpi="virial"]') as HTMLElement;
    this.kpiMassEl = this.el.querySelector('[data-kpi="mass"]') as HTMLElement;
    this.kpiVmaxEl = this.el.querySelector('[data-kpi="vmax"]') as HTMLElement;
    this.kpiDfEl = this.el.querySelector('[data-kpi="df"]') as HTMLElement;
    this.renderColdSkeletons();
  }

  private renderColdSkeletons(): void {
    this.errorBannerEl.textContent = '';
    this.errorBannerEl.hidden = true;
    for (const el of [this.kpiVirialEl, this.kpiMassEl, this.kpiVmaxEl, this.kpiDfEl]) {
      el.innerHTML = renderSkeletonLines({
        label: 'Loading PIANISTpy equilibrium halo KPI',
        widths: [74],
        compact: true,
      });
    }
    this.canvasSkeletonEl.innerHTML = renderSkeletonCardStack({
      label: 'Loading PIANISTpy anisotropic halo profiles and phase-space diagnostics',
      cards: [
        { titleWidth: 44, lineWidths: [82, 64], compact: true },
        { titleWidth: 38, lineWidths: [74, 56], compact: true },
      ],
    });
    this.canvasSkeletonEl.hidden = false;
  }

  private clearColdSkeletons(errorMessage?: string): void {
    this.canvasSkeletonEl.innerHTML = '';
    this.canvasSkeletonEl.hidden = true;
    if (!this.lastResult) {
      for (const el of [this.kpiVirialEl, this.kpiMassEl, this.kpiVmaxEl, this.kpiDfEl]) {
        el.textContent = '--';
      }
    }
    if (errorMessage) {
      this.errorBannerEl.textContent = errorMessage;
      this.errorBannerEl.hidden = false;
    } else {
      this.errorBannerEl.textContent = '';
      this.errorBannerEl.hidden = true;
    }
  }

  private bindEvents(): void {
    this.el.addEventListener('click', (ev) => {
      if (ev.target === this.el) {
        this.close();
        return;
      }
      const btn = (ev.target as HTMLElement | null)?.closest<HTMLElement>('[data-action],[data-tab]');
      if (!btn) return;

      const tab = btn.dataset.tab as PianistpyTabId | undefined;
      if (tab) {
        this.setActiveTab(tab);
        return;
      }

      switch (btn.dataset.action) {
        case 'close':
          this.close();
          break;
        case 'install-env':
          void this.installManagedEnv();
          break;
        case 'run-upstream':
          void this.runUpstreamModel();
          break;
        case 'upload-file': {
          const inp = this.el.querySelector<HTMLInputElement>('[data-input="upload-file"]');
          if (inp) {
            inp.value = '';
            inp.click();
          }
          break;
        }
        case 'clear-upload':
          this.uploadedDataset = null;
          this.uploadedPairs = null;
          this.syncUploadUi();
          this.drawCanvas();
          break;
        case 'popout':
          if (this.onPopOut) {
            this.onPopOut();
          } else {
            workspaceRouter.popOutToolkit('pianistpy');
          }
          break;
        case 'run':
          void this.runSolver();
          break;
        case 'export-csv':
          this.exportCsv();
          break;
        case 'export-json':
          this.exportJson();
          break;
        case 'export-gadget':
          this.exportGadget();
          break;
        case 'export-py':
          this.exportPython();
          break;
        case 'copy-bibtex':
          void this.copyBibtex();
          break;
      }
    });

    this.el.addEventListener('change', (ev) => {
      const target = ev.target as HTMLInputElement | HTMLSelectElement | null;
      if (!target || !target.dataset.input) return;
      if (target.dataset.input === 'upload-file') {
        const file = (target as HTMLInputElement).files?.[0];
        if (file) void this.handleFileUpload(file);
        return;
      }
      this.handleInputChange(target);
    });

    this.el.addEventListener('input', (ev) => {
      const target = ev.target as HTMLInputElement | null;
      if (!target || target.type !== 'range' || !target.dataset.input) return;
      this.syncReadoutsFromInputs();
    });

    // Interactive 3D orbit drag on particle preview
    this.canvasEl.addEventListener('pointerdown', (ev) => {
      if (this.activeTab !== 'particles') return;
      this.isDragging3d = true;
      this.lastDragX = ev.clientX;
      this.lastDragY = ev.clientY;
      this.canvasEl.setPointerCapture?.(ev.pointerId);
    });
    this.canvasEl.addEventListener('pointermove', (ev) => {
      if (!this.isDragging3d || this.activeTab !== 'particles') return;
      const dx = ev.clientX - this.lastDragX;
      const dy = ev.clientY - this.lastDragY;
      this.lastDragX = ev.clientX;
      this.lastDragY = ev.clientY;
      this.yawRad += dx * 0.01;
      this.pitchRad = Math.max(-1.45, Math.min(1.45, this.pitchRad + dy * 0.01));
      this.drawCanvas();
    });
    const endDrag = () => {
      this.isDragging3d = false;
    };
    this.canvasEl.addEventListener('pointerup', endDrag);
    this.canvasEl.addEventListener('pointercancel', endDrag);
  }

  private handleInputChange(target: HTMLInputElement | HTMLSelectElement): void {
    const key = target.dataset.input;
    if (key === 'preset_id') {
      const serverPreset = this.lastResult?.presets.find((p) => p.id === target.value)?.request;
      const presetReq = serverPreset ?? resolvePianistpyPresetRequest(target.value);
      if (presetReq) {
        this.req = { ...presetReq };
        this.syncInputsFromRequest();
        void this.runSolver();
        return;
      }
      this.req.preset_id = target.value;
    } else if (key === 'profile') {
      this.req.profile = target.value as PianistpyProfileKind;
      this.req.preset_id = 'custom';
    } else if (key === 'anisotropy') {
      this.req.anisotropy = target.value as PianistpyAnisotropyModel;
      this.req.preset_id = 'custom';
    } else if (key === 'logm') {
      const logm = Number(target.value);
      if (Number.isFinite(logm)) this.req.mass_msun = Math.pow(10, logm);
      this.req.preset_id = 'custom';
    } else if (key === 'r_s_kpc') {
      const v = Number(target.value);
      if (Number.isFinite(v) && v > 0) {
        this.req.r_s_kpc = v;
        if (this.req.r_t_kpc <= 1.6 * v) {
          this.req.r_t_kpc = Number((v * 8.0).toFixed(3));
        }
      }
      this.req.preset_id = 'custom';
    } else if (key === 'dehnen_gamma') {
      const v = Number(target.value);
      if (Number.isFinite(v)) this.req.dehnen_gamma = v;
      this.req.preset_id = 'custom';
    } else if (key === 'r_a_kpc') {
      const v = Number(target.value);
      if (Number.isFinite(v) && v > 0) this.req.r_a_kpc = v;
      this.req.preset_id = 'custom';
    } else if (key === 'beta_0') {
      const v = Number(target.value);
      if (Number.isFinite(v)) this.req.beta_0 = v;
      this.req.preset_id = 'custom';
    } else if (key === 'r_t_kpc') {
      const v = Number(target.value);
      if (Number.isFinite(v) && v > 0) this.req.r_t_kpc = v;
      this.req.preset_id = 'custom';
    } else if (key === 'smooth_truncation') {
      this.req.smooth_truncation = (target as HTMLInputElement).checked;
      this.req.preset_id = 'custom';
    } else if (key === 'n_particles') {
      const v = Math.round(Number(target.value));
      if (Number.isFinite(v)) this.req.n_particles = v;
    } else if (key === 'seed') {
      const v = Math.max(0, Math.round(Number(target.value)));
      if (Number.isFinite(v)) this.req.seed = v;
    }
    this.syncInputsFromRequest();
    void this.runSolver();
  }

  private syncInputsFromRequest(): void {
    const setVal = (key: string, val: string) => {
      const el = this.el.querySelector<HTMLInputElement | HTMLSelectElement>(`[data-input="${key}"]`);
      if (el) el.value = val;
    };
    if (PIANISTPY_PRESET_IDS.includes(this.req.preset_id as PianistpyPresetId)) {
      setVal('preset_id', this.req.preset_id);
    }
    setVal('profile', this.req.profile);
    setVal('anisotropy', this.req.anisotropy);
    setVal('logm', Math.log10(Math.max(1e3, this.req.mass_msun)).toFixed(2));
    setVal('r_s_kpc', String(this.req.r_s_kpc));
    setVal('dehnen_gamma', this.req.dehnen_gamma.toFixed(2));
    setVal('r_a_kpc', String(this.req.r_a_kpc));
    setVal('beta_0', this.req.beta_0.toFixed(2));
    setVal('r_t_kpc', String(this.req.r_t_kpc));
    setVal('n_particles', String(this.req.n_particles));
    setVal('seed', String(this.req.seed));
    const chk = this.el.querySelector<HTMLInputElement>('[data-input="smooth_truncation"]');
    if (chk) chk.checked = this.req.smooth_truncation;

    const dehnenGroup = this.el.querySelector<HTMLElement>('[data-group="dehnen"]');
    if (dehnenGroup) dehnenGroup.style.opacity = this.req.profile === 'dehnen' ? '1' : '0.45';
    const raGroup = this.el.querySelector<HTMLElement>('[data-group="ra"]');
    if (raGroup) raGroup.style.opacity = this.req.anisotropy === 'isotropic' ? '0.45' : '1';
    const b0Group = this.el.querySelector<HTMLElement>('[data-group="beta0"]');
    if (b0Group) b0Group.style.opacity = this.req.anisotropy === 'cuddeford' ? '1' : '0.45';

    this.syncReadoutsFromInputs();
  }

  private syncReadoutsFromInputs(): void {
    const readVal = (key: string) =>
      this.el.querySelector<HTMLInputElement>(`[data-input="${key}"]`)?.value ?? '';
    const setText = (key: string, text: string) => {
      const el = this.el.querySelector<HTMLElement>(`[data-val="${key}"]`);
      if (el) el.textContent = text;
    };
    setText('logm', Number(readVal('logm') || 12).toFixed(2));
    setText('r_s_kpc', readVal('r_s_kpc'));
    setText('dehnen_gamma', Number(readVal('dehnen_gamma') || 1).toFixed(2));
    setText('r_a_kpc', readVal('r_a_kpc'));
    setText('beta_0', Number(readVal('beta_0') || 0).toFixed(2));
    setText('r_t_kpc', readVal('r_t_kpc'));
    setText('n_particles', readVal('n_particles'));
  }

  private ensureLabViewMounted(): void {
    const host = this.el.querySelector<HTMLElement>('#pianistpy-panel-lab');
    if (!host) return;
    if (!this.labView) {
      this.labView = new LabView('pianistpy', {
        onNotify: this.onNotify,
        onOpenBuiltin: () => this.setActiveTab('density'),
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

  private setActiveTab(tab: PianistpyTabId): void {
    this.activeTab = tab;
    syncRovingTablistState(Array.from(this.el.querySelectorAll<HTMLButtonElement>('[data-tab]')), (btn) => btn.dataset.tab === tab);
    const isLab = tab === 'lab';
    this.el.querySelector('.hs-pianistpy-body')?.classList.toggle('hs-pianistpy-body-lab', isLab);
    this.el.querySelector('.hs-pianistpy-window')?.classList.toggle('hs-pianistpy-mode-lab', isLab);
    const tabpanel = this.el.querySelector<HTMLElement>('#pianistpy-tabpanel');
    const labPanel = this.el.querySelector<HTMLElement>('#pianistpy-panel-lab');
    if (tabpanel) {
      tabpanel.hidden = isLab;
      if (!isLab) {
        tabpanel.setAttribute('aria-labelledby', `pianistpy-tab-${tab}`);
      }
    }
    if (labPanel) {
      labPanel.hidden = !isLab;
    }
    if (isLab) {
      this.ensureLabViewMounted();
      return;
    }
    this.drawCanvas();
  }

  async open(opts?: { preset?: string }): Promise<void> {
    this.previouslyFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    this.isOpen = true;
    this.el.hidden = false;
    (this.focusTrap ??= new ModalFocusTrap(this.el)).activate();
    this.el.setAttribute('aria-hidden', 'false');
    document.addEventListener('keydown', this.handleKeyDown);
    uisfx.play('popover-open');
    if (opts?.preset) {
      const serverPreset = this.lastResult?.presets.find((p) => p.id === opts.preset)?.request;
      const presetReq = serverPreset ?? resolvePianistpyPresetRequest(opts.preset);
      if (presetReq) {
        this.req = { ...presetReq };
      }
    }
    this.syncInputsFromRequest();
    this.resizeObserver?.disconnect();
    this.resizeObserver = observeElementResize(this.canvasEl.parentElement as HTMLElement, () => {
      if (this.isOpen && this.activeTab !== 'lab') this.drawCanvas();
    });
    const closeBtn = this.el.querySelector<HTMLButtonElement>('[data-action="close"]');
    closeBtn?.focus();
    this._bindRovingTablists();
    if (this.activeTab === 'lab') {
      this.setActiveTab('lab');
      this.el.querySelector<HTMLButtonElement>('#pianistpy-tab-lab')?.focus();
    }
    void this.fetchBridgeStatus();
    await this.runSolver();
  }

  close(opts?: { silent?: boolean }): void {
    this._unbindRovingTablists();
    this.disposeLabView();
    this.focusTrap?.deactivate({ restoreFocus: !opts?.silent });
    if (!this.isOpen) return;
    this.isOpen = false;
    this.activeController?.abort();
    this.activeController = null;
    this.el.hidden = true;
    this.el.setAttribute('aria-hidden', 'true');
    document.removeEventListener('keydown', this.handleKeyDown);
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    if (!opts?.silent) {
      uisfx.play('popover-close');
    }
    const prev = this.previouslyFocused;
    this.previouslyFocused = null;
    if (!opts?.silent && prev && prev.isConnected) {
      prev.focus();
    }
  }

  public destroy(): void {
    this._unbindRovingTablists();
    this.disposeLabView();
    this.focusTrap?.destroy();
    this.activeController?.abort();
    this.activeController = null;
    document.removeEventListener('keydown', this.handleKeyDown);
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.el.remove();
  }

  isVisible(): boolean {
    return this.isOpen;
  }

  public isModalOpen(): boolean {
    return this.isOpen;
  }

  private currentProvenance() {
    const installed = Boolean(this.bridgeStatus?.external_bridge_ready || this.jaxEnvReady);
    return formatEngineProvenance({
      toolkitName: 'PIANISTpy',
      packageLabel: 'pianistpy',
      envGroup: 'jax',
      activeMode: this.activeEngineMode,
      upstreamInstalled: installed,
      upstreamVersion: this.bridgeStatus?.pianistpy_version ?? null,
    });
  }

  private renderEngineBadge(): void {
    const prov = this.currentProvenance();
    this.bridgeBadgeEl.textContent = prov.badgeText;
    this.bridgeBadgeEl.dataset.tooltip = prov.tooltip;
    const installBtn = this.el.querySelector<HTMLButtonElement>('[data-action="install-env"]');
    if (installBtn) {
      installBtn.style.display = prov.installVisible ? 'inline-block' : 'none';
      installBtn.textContent = prov.installLabel;
      installBtn.disabled = this.installBusy;
    }
    const upstreamBtn = this.el.querySelector<HTMLButtonElement>('[data-action="run-upstream"]');
    if (upstreamBtn) {
      upstreamBtn.style.display = prov.upstreamInstalled ? 'inline-block' : 'none';
    }
  }

  private syncUploadUi(): void {
    const st = this.el.querySelector<HTMLElement>('[data-role="upload-status"]');
    const clr = this.el.querySelector<HTMLButtonElement>('[data-action="clear-upload"]');
    if (st) {
      if (this.uploadedDataset) {
        const pairNote = this.uploadedPairs
          ? ` (${this.uploadedPairs.xs.length} pts: ${this.uploadedPairs.xCol} vs ${this.uploadedPairs.yCol})`
          : '';
        st.textContent = `${this.uploadedDataset.summary}${pairNote}`;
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
      this.uploadedPairs = extractNumericPairs(
        ds,
        ['r_kpc', 'r_proj_kpc', 'r', 'radius', 'log10_r'],
        ['rho_msun_kpc3', 'rho', 'log10_rho', 'sigma_los_kms', 'sigma_r_kms', 'v_circ_kms'],
      );
      this.syncUploadUi();
      this.statusEl.textContent = `Loaded ${ds.summary}`;
      this.drawCanvas();
    } catch (err) {
      this.statusEl.textContent = `Upload failed: ${err instanceof Error ? err.message : String(err)}`;
    }
  }

  private async installManagedEnv(): Promise<void> {
    if (this.installBusy) return;
    this.installBusy = true;
    this.renderEngineBadge();
    const res = await triggerToolkitEnvInstall({
      envGroup: 'jax',
      backendId: 'pianistpy',
      onProgress: (txt) => {
        this.statusEl.textContent = `Installing jax env: ${txt.slice(0, 64)}`;
      },
    });
    this.installBusy = false;
    if (res.ok) {
      this.statusEl.textContent = 'Managed jax environment installed. Re-probing PIANISTpy...';
      await this.fetchBridgeStatus();
    } else {
      this.statusEl.textContent = `Install failed: ${res.error ?? 'Unknown error'}`;
      this.renderEngineBadge();
    }
  }

  private async runUpstreamModel(): Promise<void> {
    this.statusEl.textContent = 'Running real upstream PIANISTpy in managed jax env...';
    const res = await runUpstreamPianistpyProfile({
      profile: this.req.profile,
      dehnenGamma: this.req.dehnen_gamma,
    });
    this.upstreamResult = res;
    if (res.ok && res.engine_mode === 'upstream') {
      this.activeEngineMode = 'upstream';
      this.renderEngineBadge();
      const tail = res.stdout_tail.trim().split('\n').pop() ?? 'OK';
      this.statusEl.textContent = `Upstream PIANISTpy executed (${res.elapsed_ms?.toFixed(0) ?? '--'} ms): ${tail.slice(0, 96)}`;
    } else {
      this.activeEngineMode = 'analytical_preview';
      this.renderEngineBadge();
      this.statusEl.textContent = `Upstream unavailable (${res.error ?? 'not ready'}); Analytical Preview active`;
    }
  }

  private async fetchBridgeStatus(): Promise<void> {
    try {
      const [resp, envReady] = await Promise.all([
        fetch(`${API_BASE}/api/toolkits/pianistpy/status`),
        isManagedEnvReady('jax'),
      ]);
      if (resp.ok) {
        this.bridgeStatus = (await resp.json()) as PianistpyBridgeStatus;
      }
      this.jaxEnvReady = envReady;
      this.renderEngineBadge();
    } catch {
      this.renderEngineBadge();
    }
  }

  private async runSolver(): Promise<void> {
    this.activeController?.abort();
    const controller = new AbortController();
    this.activeController = controller;
    const seq = ++this.requestSeq;
    const payload = { ...this.req };

    this.statusEl.textContent = 'Solving spherical Jeans & Eddington/anisotropic DF equilibrium...';
    if (!this.lastResult) {
      this.renderColdSkeletons();
    } else {
      this.errorBannerEl.textContent = '';
      this.errorBannerEl.hidden = true;
    }
    try {
      const resp = await fetch(`${API_BASE}/api/toolkits/pianistpy/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      if (seq !== this.requestSeq) return;
      if (!resp.ok) {
        const err = await resp.json().catch(() => ({ error: `HTTP ${resp.status}` }));
        if (seq !== this.requestSeq) return;
        const msg = `Validation error: ${String(err.error ?? resp.statusText)}`;
        this.statusEl.textContent = msg;
        // A rejected model must not leave the previous model's KPIs, plots and exports on screen.
        this.lastResult = null;
        this.clearColdSkeletons(msg);
        this.drawCanvas();
        return;
      }
      const data = (await resp.json()) as PianistpyToolkitResponse;
      if (seq !== this.requestSeq) return;
      this.lastResult = data;
      this.clearColdSkeletons();
      this.activeEngineMode = 'analytical_preview';
      this.renderEngineBadge();
      this.updateKpis(data);
      this.drawCanvas();
      this.statusEl.textContent = `Solved ${data.profile.toUpperCase()} (${data.anisotropy.replace('_', ' ')}) with N = ${data.particles.length} particles in ${data.elapsed_ms.toFixed(1)} ms`;
    } catch (err) {
      if (controller.signal.aborted || seq !== this.requestSeq) return;
      const msg = `Solver request failed: ${err instanceof Error ? err.message : String(err)}`;
      this.statusEl.textContent = msg;
      this.clearColdSkeletons(msg);
    } finally {
      if (this.activeController === controller) {
        this.activeController = null;
      }
    }
  }

  private updateKpis(data: PianistpyToolkitResponse): void {
    const v = data.virial;
    this.kpiVirialEl.textContent = `${v.virial_ratio_2t_over_w.toFixed(3)} (${v.virial_deviation_pct.toFixed(1)}% dev)`;
    this.kpiMassEl.textContent = `${formatSciUnicode(v.total_mass_msun)} M☉, ${v.r_half_kpc.toFixed(2)} kpc`;
    this.kpiVmaxEl.textContent = `${v.v_max_kms.toFixed(1)} km s⁻¹ @ ${v.r_vmax_kpc.toFixed(1)} kpc`;
    this.kpiDfEl.textContent = `${(v.bound_fraction * 100).toFixed(0)}% bound, DF ${(v.df_positive_fraction * 100).toFixed(0)}% >= 0`;
  }

  private exportCsv(): void {
    if (!this.lastResult) return;
    const csv = formatParticlesCsv(this.lastResult.particles);
    triggerBlobDownload(new Blob([csv], { type: 'text/csv;charset=utf-8' }), `pianistpy_${this.lastResult.profile}_ic.csv`);
  }

  private exportJson(): void {
    if (!this.lastResult) return;
    const prov = this.currentProvenance();
    exportToolkitJson(
      `pianistpy_${this.lastResult.profile}_equilibrium.json`,
      {
        toolkit: 'pianistpy',
        engine_mode: prov.mode,
        engine_label: prov.badgeText,
        env_group: 'jax',
        upstream_version: this.bridgeStatus?.pianistpy_version ?? null,
        uploaded_file: this.uploadedDataset?.filename ?? null,
        uploaded_rows: this.uploadedDataset?.rowCount ?? 0,
      },
      this.req,
      {
        analytical_preview: this.lastResult,
        upstream: this.upstreamResult,
      },
    );
  }

  private exportGadget(): void {
    if (!this.lastResult) return;
    const txt = formatParticlesGadgetAscii(this.lastResult);
    triggerBlobDownload(new Blob([txt], { type: 'text/plain;charset=utf-8' }), `pianistpy_${this.lastResult.profile}_gadget.dat`);
  }

  private exportPython(): void {
    if (!this.lastResult) return;
    triggerBlobDownload(
      new Blob([this.lastResult.run_pianistpy_py], { type: 'text/x-python;charset=utf-8' }),
      'run_pianistpy.py',
    );
  }

  private async copyBibtex(): Promise<void> {
    if (!this.lastResult) return;
    try {
      await navigator.clipboard.writeText(this.lastResult.bibtex);
      this.statusEl.textContent = 'Copied PIANISTpy BibTeX citations to clipboard.';
    } catch {
      this.statusEl.textContent = 'Clipboard unavailable; use Python export for citation details.';
    }
  }

  private isLightTheme(): boolean {
    return document.documentElement.getAttribute('data-theme') === 'light';
  }

  private drawCanvas(): void {
    if (this.activeTab === 'lab') return;
    const setup = prepareHiDpiCanvas(this.canvasEl, { minSize: 16 });
    if (!setup) return;
    const { ctx, w: width, h: height } = setup;

    const light = this.isLightTheme();
    const bg = light ? '#ffffff' : '#0a1020';
    const fg = light ? '#0f172a' : '#e2e8f0';
    const muted = light ? '#475569' : '#94a3b8';
    const gridCol = light ? 'rgba(15, 23, 42, 0.10)' : 'rgba(148, 163, 184, 0.14)';

    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, width, height);

    if (!this.lastResult) {
      ctx.fillStyle = muted;
      ctx.font = `13px ${UI_SANS}`;
      ctx.textAlign = 'center';
      ctx.fillText('Run PIANISTpy solver to visualize equilibrium halo profiles.', width / 2, height / 2);
      return;
    }

    if (this.activeTab === 'density') {
      this.drawDensityAndAnisotropy(ctx, width, height, fg, muted, gridCol, light);
    } else if (this.activeTab === 'df') {
      this.drawDfProfile(ctx, width, height, fg, muted, gridCol, light);
    } else if (this.activeTab === 'los') {
      this.drawLosDispersion(ctx, width, height, fg, muted, gridCol, light);
    } else {
      this.drawParticles3d(ctx, width, height, fg, muted, light);
    }
  }

  private drawDensityAndAnisotropy(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    fg: string,
    muted: string,
    gridCol: string,
    light: boolean,
  ): void {
    const pts = this.lastResult!.radial_profile;
    if (pts.length < 2) return;

    const padL = 64;
    const padR = 24;
    const padT = 28;
    const gap = 36;
    const padB = 34;
    const panelH = (h - padT - padB - gap) / 2;
    const plotW = w - padL - padR;

    const logR = pts.map((p) => Math.log10(Math.max(1e-6, p.r_kpc)));
    const minLogR = Math.min(...logR);
    const maxLogR = Math.max(...logR);
    const xMap = (lr: number) => padL + ((lr - minLogR) / Math.max(1e-6, maxLogR - minLogR)) * plotW;

    // Top panel: log10 rho(r) truncated vs untruncated
    const logRho = pts.map((p) => Math.log10(Math.max(1e-12, p.rho_msun_kpc3)));
    const logRhoRaw = pts.map((p) => Math.log10(Math.max(1e-12, p.rho_untruncated_msun_kpc3)));
    const minY1 = Math.min(...logRho.filter((v) => v > -11.5), ...logRhoRaw) - 0.3;
    const maxY1 = Math.max(...logRhoRaw) + 0.3;
    const yMap1 = (v: number) => padT + (1 - (v - minY1) / Math.max(1e-6, maxY1 - minY1)) * panelH;

    ctx.strokeStyle = gridCol;
    ctx.strokeRect(padL, padT, plotW, panelH);

    // Untruncated dashed reference
    ctx.save();
    ctx.setLineDash([5, 4]);
    ctx.strokeStyle = muted;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    pts.forEach((_, i) => {
      const x = xMap(logR[i]);
      const y = yMap1(logRhoRaw[i]);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();
    ctx.restore();

    // Truncated density solid curve
    ctx.strokeStyle = light ? '#0369a1' : '#38bdf8';
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    pts.forEach((_, i) => {
      const x = xMap(logR[i]);
      const y = yMap1(Math.max(minY1, logRho[i]));
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    // Uploaded user radial density overlay when numeric (r, rho) columns match
    if (this.uploadedPairs && this.uploadedPairs.yCol.toLowerCase().includes('rho')) {
      const yIsLog = this.uploadedPairs.yCol.toLowerCase().includes('log');
      const xIsLog = this.uploadedPairs.xCol.toLowerCase().includes('log');
      ctx.fillStyle = light ? '#059669' : '#34d399';
      for (let i = 0; i < this.uploadedPairs.xs.length; i += 1) {
        const xv = this.uploadedPairs.xs[i];
        const yv = this.uploadedPairs.ys[i];
        const lx = xIsLog ? xv : xv > 0 ? Math.log10(xv) : Number.NaN;
        const ly = yIsLog ? yv : yv > 0 ? Math.log10(yv) : Number.NaN;
        if (!Number.isFinite(lx) || !Number.isFinite(ly)) continue;
        if (lx < minLogR || lx > maxLogR || ly < minY1 || ly > maxY1) continue;
        ctx.fillRect(xMap(lx) - 3, yMap1(ly) - 3, 6, 6);
      }
    }

    ctx.fillStyle = fg;
    ctx.font = `600 12px ${UI_SANS}`;
    ctx.textAlign = 'left';
    ctx.fillText('Density Profile log₁₀ ρ(r) [M☉ kpc⁻³] (solid: truncated, dashed: analytic)', padL, padT - 8);

    // Bottom panel: beta(r) and sigma_r / sigma_t
    const top2 = padT + panelH + gap;
    ctx.strokeStyle = gridCol;
    ctx.strokeRect(padL, top2, plotW, panelH);

    const minB = -0.6;
    const maxB = 1.05;
    const yMapB = (b: number) => top2 + (1 - (b - minB) / (maxB - minB)) * panelH;

    // Zero reference line for beta = 0
    ctx.save();
    ctx.setLineDash([4, 4]);
    ctx.strokeStyle = muted;
    ctx.beginPath();
    ctx.moveTo(padL, yMapB(0));
    ctx.lineTo(padL + plotW, yMapB(0));
    ctx.stroke();
    ctx.restore();

    // beta(r) curve
    ctx.strokeStyle = light ? '#b45309' : '#fbbf24';
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    pts.forEach((p, i) => {
      const x = xMap(logR[i]);
      const y = yMapB(p.beta);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    ctx.fillStyle = fg;
    ctx.font = `600 12px ${UI_SANS}`;
    ctx.fillText('Velocity Anisotropy Profile β(r) = 1 - σₜ² / σᵣ²', padL, top2 - 8);

    ctx.fillStyle = muted;
    ctx.font = `11px ${UI_SANS}`;
    ctx.textAlign = 'center';
    ctx.fillText(`log₁₀(r / kpc)  [${minLogR.toFixed(2)} to ${maxLogR.toFixed(2)}]`, padL + plotW / 2, h - 10);
  }

  private drawDfProfile(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    fg: string,
    muted: string,
    gridCol: string,
    light: boolean,
  ): void {
    const pts = this.lastResult!.df_profile;
    if (pts.length < 2) return;

    const padL = 66;
    const padR = 26;
    const padT = 36;
    const padB = 42;
    const plotW = w - padL - padR;
    const plotH = h - padT - padB;

    const minX = Math.min(...pts.map((p) => p.q_norm));
    const maxX = Math.max(...pts.map((p) => p.q_norm));
    const validY = pts.filter((p) => p.is_positive && p.log10_f_q > -29).map((p) => p.log10_f_q);
    const minY = validY.length ? Math.min(...validY) - 0.5 : -12;
    const maxY = validY.length ? Math.max(...validY) + 0.5 : 2;

    const xMap = (q: number) => padL + ((q - minX) / Math.max(1e-6, maxX - minX)) * plotW;
    const yMap = (y: number) => padT + (1 - (y - minY) / Math.max(1e-6, maxY - minY)) * plotH;

    ctx.strokeStyle = gridCol;
    ctx.strokeRect(padL, padT, plotW, plotH);

    ctx.strokeStyle = light ? '#6d28d9' : '#a78bfa';
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    let started = false;
    for (const p of pts) {
      if (!p.is_positive || p.log10_f_q <= -29) continue;
      const x = xMap(p.q_norm);
      const y = yMap(p.log10_f_q);
      if (!started) {
        ctx.moveTo(x, y);
        started = true;
      } else {
        ctx.lineTo(x, y);
      }
    }
    ctx.stroke();

    // Mark any negative DF bins in crimson
    for (const p of pts) {
      if (!p.is_positive) {
        const x = xMap(p.q_norm);
        ctx.fillStyle = '#ef4444';
        ctx.beginPath();
        ctx.arc(x, padT + plotH - 6, 3.5, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    ctx.fillStyle = fg;
    ctx.font = `600 13px ${UI_SANS}`;
    ctx.textAlign = 'left';
    ctx.fillText('Phase-Space Distribution Function log₁₀ f(Q) vs Normalized Energy Q / Ψ₀', padL, padT - 12);

    ctx.fillStyle = muted;
    ctx.font = `11px ${UI_SANS}`;
    ctx.textAlign = 'center';
    ctx.fillText('Normalized Augmented Energy Q / Ψ₀', padL + plotW / 2, h - 12);
  }

  private drawLosDispersion(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    fg: string,
    muted: string,
    gridCol: string,
    light: boolean,
  ): void {
    const los = this.lastResult!.los_profile;
    const rad = this.lastResult!.radial_profile;
    if (los.length < 2) return;

    const padL = 66;
    const padR = 26;
    const padT = 36;
    const padB = 42;
    const plotW = w - padL - padR;
    const plotH = h - padT - padB;

    const logR = los.map((p) => Math.log10(Math.max(1e-6, p.r_proj_kpc)));
    const minX = Math.min(...logR);
    const maxX = Math.max(...logR);
    const maxV = Math.max(
      1,
      ...los.map((p) => p.sigma_los_kms),
      ...rad.map((p) => p.sigma_r_kms),
      ...rad.map((p) => p.sigma_t_kms),
    ) * 1.1;

    const xMap = (lr: number) => padL + ((lr - minX) / Math.max(1e-6, maxX - minX)) * plotW;
    const yMap = (v: number) => padT + (1 - v / maxV) * plotH;

    ctx.strokeStyle = gridCol;
    ctx.strokeRect(padL, padT, plotW, plotH);

    // sigma_r(r)
    ctx.strokeStyle = light ? '#0284c7' : '#38bdf8';
    ctx.lineWidth = 2;
    ctx.beginPath();
    rad.forEach((p, i) => {
      const x = xMap(Math.log10(Math.max(1e-6, p.r_kpc)));
      const y = yMap(p.sigma_r_kms);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    // sigma_t(r)
    ctx.strokeStyle = light ? '#0f766e' : '#2dd4bf';
    ctx.lineWidth = 2;
    ctx.beginPath();
    rad.forEach((p, i) => {
      const x = xMap(Math.log10(Math.max(1e-6, p.r_kpc)));
      const y = yMap(p.sigma_t_kms);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    // sigma_LOS(R)
    ctx.strokeStyle = light ? '#be123c' : '#fb7185';
    ctx.lineWidth = 2.6;
    ctx.beginPath();
    los.forEach((p, i) => {
      const x = xMap(logR[i]);
      const y = yMap(p.sigma_los_kms);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    ctx.fillStyle = fg;
    ctx.font = `600 13px ${UI_SANS}`;
    ctx.textAlign = 'left';
    ctx.fillText('Velocity Dispersions [km s⁻¹]: σ_LOS(R) (rose), σᵣ(r) (sky), σₜ(r) (teal)', padL, padT - 12);

    ctx.fillStyle = muted;
    ctx.font = `11px ${UI_SANS}`;
    ctx.textAlign = 'center';
    ctx.fillText(`Projected / 3D Radius log₁₀(R / kpc)  [max σ = ${maxV.toFixed(1)} km s⁻¹]`, padL + plotW / 2, h - 12);
  }

  private drawParticles3d(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    fg: string,
    muted: string,
    light: boolean,
  ): void {
    const res = this.lastResult!;
    const pts = res.particles;
    const cx = w / 2;
    const cy = h / 2 + 8;
    const scale = Math.min(w, h) * 0.42 / Math.max(1e-6, res.r_t_kpc);

    const cosY = Math.cos(this.yawRad);
    const sinY = Math.sin(this.yawRad);
    const cosP = Math.cos(this.pitchRad);
    const sinP = Math.sin(this.pitchRad);

    // Truncation shell circle
    ctx.strokeStyle = light ? 'rgba(15, 23, 42, 0.20)' : 'rgba(148, 163, 184, 0.25)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.arc(cx, cy, res.r_t_kpc * scale, 0, Math.PI * 2);
    ctx.stroke();

    // Half-mass radius circle
    ctx.save();
    ctx.setLineDash([4, 4]);
    ctx.strokeStyle = light ? 'rgba(2, 132, 199, 0.45)' : 'rgba(56, 189, 248, 0.45)';
    ctx.beginPath();
    ctx.arc(cx, cy, res.virial.r_half_kpc * scale, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();

    const vScale = Math.max(1, res.virial.empirical_sigma_1d_kms * 1.8);
    for (const p of pts) {
      const rx = p.x_kpc * cosY - p.z_kpc * sinY;
      const rz0 = p.x_kpc * sinY + p.z_kpc * cosY;
      const ry = p.y_kpc * cosP - rz0 * sinP;
      const sx = cx + rx * scale;
      const sy = cy - ry * scale;
      const normV = Math.max(-1, Math.min(1, p.v_r_kms / vScale));
      ctx.fillStyle =
        normV >= 0
          ? light
            ? `rgba(217, 119, 6, ${(0.45 + 0.5 * normV).toFixed(2)})`
            : `rgba(251, 191, 36, ${(0.45 + 0.5 * normV).toFixed(2)})`
          : light
            ? `rgba(2, 132, 199, ${(0.45 - 0.5 * normV).toFixed(2)})`
            : `rgba(56, 189, 248, ${(0.45 - 0.5 * normV).toFixed(2)})`;
      ctx.beginPath();
      ctx.arc(sx, sy, 2.2, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.fillStyle = fg;
    ctx.font = `600 13px ${UI_SANS}`;
    ctx.textAlign = 'left';
    ctx.fillText(`3D N-Body Halo IC Preview (N = ${pts.length}, drag to rotate)`, 16, 24);

    ctx.fillStyle = muted;
    ctx.font = `11px ${UI_SANS}`;
    ctx.fillText('Color: radial velocity vᵣ (sky: infall, amber: outflow), dashed: r₁/₂, solid: rₜ', 16, h - 12);
  }
}
