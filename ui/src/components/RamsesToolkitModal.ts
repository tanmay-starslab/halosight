import { API_BASE } from '../api/client';
import { bindRovingTablist, syncRovingTablistState } from '../lib/rovingTablist';
import { store } from '../state/store';
import { drawMathText, escapeHtml } from '../utils/mathFormat';
import { uisfx } from '../utils/uisfx';
import { iconSvg } from './IconSprite';
import { UI_SANS, UI_MONO } from '../utils/typography';

import { fmtSciHtml } from '../utils/safeFormat';
import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { consumeEscapeEvent } from '../lib/modalOverlayGuard';
import { LabView } from './LabView';
import { renderSkeletonCardStack, renderSkeletonLines } from '../lib/skeletonMarkup';
import {
  TOOLKIT_UPLOAD_ACCEPT,
  exportToolkitCsv,
  exportToolkitJson,
  exportToolkitScript,
  extractNumericPairs,
  formatEngineProvenance,
  parseUploadedToolkitFile,
  probeToolkitEnvReady,
  triggerToolkitEnvInstall,
  type EngineProvenanceMode,
  type UploadedToolkitDataset,
} from '../lib/toolkitRealTools';
export { fmtSciHtml };
export type RamsesPresetId =
  | 'cosmo_zoom_cgm'
  | 'isolated_disk_ism'
  | 'gmc_turbulent_collapse'
  | 'highz_rt_reionization'
  | 'cluster_icm_mhd';

export type RamsesPlotTab = 'octree' | 'jeans' | 'mach' | 'lab';
export type RamsesExportTab = 'nml' | 'pymses' | 'bibtex';

export interface RamsesOctreeLevel {
  level: number;
  dx_pc: number;
  dx_kpc: number;
  cell_count: number;
  oct_count: number;
  volume_fraction: number;
  mass_fraction: number;
  memory_mb: number;
  cfl_dt_kyr: number;
  subcycle_factor: number;
}

export interface RamsesJeansPoint {
  log10_nh: number;
  t_eq_k: number;
  t_poly_k: number;
  t_eff_k: number;
  t_truelove_k: number;
  p_eff_k_cm3: number;
  lambda_j_pc: number;
  n_jeans: number;
  truelove_safe: boolean;
}

export interface RamsesMachPdfPoint {
  s: number;
  log10_rho_ratio: number;
  p_vol: number;
  p_mass: number;
  above_crit: boolean;
}

export interface RamsesSummary {
  box_len_phys_kpc: number;
  dx_min_pc: number;
  dx_max_kpc: number;
  dynamic_range: number;
  total_cells: number;
  total_octs: number;
  total_memory_gb: number;
  peak_level: number;
  min_jeans_cells: number;
  truelove_satisfied: boolean;
  jeans_mass_at_nstar_msun: number;
  sigma_s: number;
  s_crit: number;
  dense_mass_fraction: number;
  eps_ff_eff: number;
  freefall_time_nstar_myr: number;
  depletion_time_myr: number;
  rt_suppression_factor: number;
  mhd_variance_factor: number;
}

export interface RamsesToolkitResponse {
  preset_id: string | null;
  preset_label: string;
  run_name: string;
  cosmo_enabled: boolean;
  levelmin: number;
  levelmax: number;
  rt_enabled: boolean;
  mhd_enabled: boolean;
  summary: RamsesSummary;
  octree_levels: RamsesOctreeLevel[];
  jeans_curve: RamsesJeansPoint[];
  mach_pdf: RamsesMachPdfPoint[];
  ramses_nml: string;
  pymses_script: string;
  bibtex: string;
  engine_mode?: string;
  engine_used?: string;
  upstream_executed?: boolean;
  upstream_version?: string | null;
  provenance_note?: string;
}

export interface RamsesBridgeStatus {
  toolkit: string;
  native_engine: string;
  native_available: boolean;
  external_engine: string;
  external_available: boolean;
  ramses_available: boolean;
  ramses_version: string | null;
  pymses_available: boolean;
  pymses_version: string | null;
  osyris_available: boolean;
  osyris_version: string | null;
  yt_available: boolean;
  yt_version: string | null;
  default_engine: string;
  export_format: string;
  message: string;
}

export interface RamsesParams {
  preset: RamsesPresetId | null;
  runName: string;
  cosmoEnabled: boolean;
  boxLenMpcH: number;
  redshift: number;
  levelmin: number;
  levelmax: number;
  mRefine: number;
  jeansNcells: number;
  tFloorK: number;
  gammaPoly: number;
  nStarCm3: number;
  machNumber: number;
  virialAlpha: number;
  bTurb: number;
  plasmaBeta: number;
  epsStarBase: number;
  rtEnabled: boolean;
  mhdEnabled: boolean;
}

export interface RamsesToolkitModalOptions {
  onNotify?: (message: string, sub?: string) => void;
  onClose?: () => void;
}

export interface RamsesOpenOptions {
  popout?: boolean;
  presetId?: string | null;
}

export const RAMSES_PRESET_DEFAULTS: Record<RamsesPresetId, RamsesParams> = {
  cosmo_zoom_cgm: {
    preset: 'cosmo_zoom_cgm',
    runName: 'cosmo_zoom_cgm',
    cosmoEnabled: true,
    boxLenMpcH: 25.0,
    redshift: 2.0,
    levelmin: 8,
    levelmax: 20,
    mRefine: 8.0,
    jeansNcells: 4,
    tFloorK: 200.0,
    gammaPoly: 2.0,
    nStarCm3: 10.0,
    machNumber: 6.5,
    virialAlpha: 1.6,
    bTurb: 0.4,
    plasmaBeta: 10.0,
    epsStarBase: 0.02,
    rtEnabled: true,
    mhdEnabled: true,
  },
  isolated_disk_ism: {
    preset: 'isolated_disk_ism',
    runName: 'isolated_disk_ism',
    cosmoEnabled: false,
    boxLenMpcH: 0.06,
    redshift: 0.0,
    levelmin: 7,
    levelmax: 16,
    mRefine: 8.0,
    jeansNcells: 8,
    tFloorK: 100.0,
    gammaPoly: 2.0,
    nStarCm3: 50.0,
    machNumber: 10.0,
    virialAlpha: 1.3,
    bTurb: 0.45,
    plasmaBeta: 4.0,
    epsStarBase: 0.02,
    rtEnabled: true,
    mhdEnabled: true,
  },
  gmc_turbulent_collapse: {
    preset: 'gmc_turbulent_collapse',
    runName: 'gmc_turbulent_collapse',
    cosmoEnabled: false,
    boxLenMpcH: 0.0001,
    redshift: 0.0,
    levelmin: 6,
    levelmax: 14,
    mRefine: 4.0,
    jeansNcells: 16,
    tFloorK: 10.0,
    gammaPoly: 1.333,
    nStarCm3: 1000.0,
    machNumber: 12.0,
    virialAlpha: 1.1,
    bTurb: 0.5,
    plasmaBeta: 1.5,
    epsStarBase: 0.05,
    rtEnabled: false,
    mhdEnabled: true,
  },
  highz_rt_reionization: {
    preset: 'highz_rt_reionization',
    runName: 'highz_rt_reionization',
    cosmoEnabled: true,
    boxLenMpcH: 10.0,
    redshift: 7.0,
    levelmin: 8,
    levelmax: 17,
    mRefine: 8.0,
    jeansNcells: 4,
    tFloorK: 300.0,
    gammaPoly: 2.0,
    nStarCm3: 5.0,
    machNumber: 8.0,
    virialAlpha: 2.0,
    bTurb: 0.4,
    plasmaBeta: 20.0,
    epsStarBase: 0.01,
    rtEnabled: true,
    mhdEnabled: false,
  },
  cluster_icm_mhd: {
    preset: 'cluster_icm_mhd',
    runName: 'cluster_icm_mhd',
    cosmoEnabled: true,
    boxLenMpcH: 50.0,
    redshift: 0.1,
    levelmin: 7,
    levelmax: 16,
    mRefine: 8.0,
    jeansNcells: 4,
    tFloorK: 10000.0,
    gammaPoly: 2.0,
    nStarCm3: 0.1,
    machNumber: 1.8,
    virialAlpha: 3.5,
    bTurb: 0.35,
    plasmaBeta: 80.0,
    epsStarBase: 0.01,
    rtEnabled: false,
    mhdEnabled: true,
  },
};

export function resolveRamsesPresetId(raw: string | null | undefined): RamsesPresetId | null {
  if (!raw) return null;
  const key = raw.trim().toLowerCase();
  if (key in RAMSES_PRESET_DEFAULTS) {
    return key as RamsesPresetId;
  }
  if (key === 'cosmo_zoom' || key === 'cgm_zoom' || key === 'zoom') return 'cosmo_zoom_cgm';
  if (key === 'disk_ism' || key === 'isolated_disk' || key === 'disk') return 'isolated_disk_ism';
  if (key === 'gmc' || key === 'turbulent_gmc') return 'gmc_turbulent_collapse';
  if (key === 'reionization' || key === 'ramses_rt' || key === 'rt') return 'highz_rt_reionization';
  if (key === 'cluster' || key === 'icm_mhd' || key === 'icm') return 'cluster_icm_mhd';
  return null;
}

export function fmtFinite(value: number, digits = 2, fallback = '--'): string {
  if (!Number.isFinite(value)) return fallback;
  return value.toFixed(digits);
}

export function fmtResolutionPc(dxPc: number): string {
  if (!Number.isFinite(dxPc) || dxPc <= 0) return '--';
  if (dxPc >= 1000) return `${(dxPc / 1000).toFixed(2)} kpc`;
  if (dxPc >= 1) return `${dxPc.toFixed(2)} pc`;
  return `${(dxPc * 1000).toFixed(1)} mpc`;
}

export function fmtMemoryGb(gb: number): string {
  if (!Number.isFinite(gb) || gb < 0) return '--';
  if (gb >= 1024) return `${(gb / 1024).toFixed(2)} TB`;
  if (gb >= 1) return `${gb.toFixed(2)} GB`;
  return `${(gb * 1024).toFixed(1)} MB`;
}

const STYLE_ID = 'cgs-ramses-toolkit-styles';

export { ensureStyles as ensureRamsesToolkitStyles };

function ensureStyles(): void {
  if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `
    .ramses-backdrop {
      position: fixed;
      inset: 0;
      z-index: var(--z-modal, 200);
      background: var(--modal-scrim, rgba(6, 10, 18, 0.78));
      backdrop-filter: blur(8px);
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 16px;
    }
    .ramses-backdrop[hidden] { display: none; }
    .ramses-dialog {
      width: min(1240px, 96vw);
      height: min(860px, 92vh);
      background: var(--bg-surface-solid, #0d1320);
      color: var(--text-primary, #e6edf7);
      border: 1px solid var(--border-strong, rgba(120, 165, 225, 0.25));
      border-radius: 14px;
      box-shadow: var(--shadow-modal, 0 24px 64px rgba(0, 0, 0, 0.55));
      display: flex;
      flex-direction: column;
      overflow: hidden;
      font-family: var(--font-sans, system-ui, -apple-system, sans-serif);
    }
    .ramses-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 14px 18px;
      border-bottom: 1px solid var(--border-subtle, rgba(120, 165, 225, 0.18));
      background: var(--bg-chrome, rgba(15, 23, 38, 0.9));
    }
    .ramses-title-wrap { display: flex; flex-direction: column; gap: 2px; }
    .ramses-title { margin: 0; font-size: 16px; font-weight: 600; color: var(--text-primary, #f4f8ff); }
    .ramses-sub { margin: 0; font-size: 12px; color: var(--text-muted, #9ab0cc); }
    .ramses-header-actions { display: flex; align-items: center; gap: 10px; }
    .ramses-status-pill {
      font-size: 11px;
      padding: 4px 10px;
      border-radius: 999px;
      background: rgba(56, 189, 248, 0.14);
      border: 1px solid rgba(56, 189, 248, 0.35);
      color: #bae6fd;
    }
    .ramses-close {
      background: transparent;
      border: 1px solid var(--border-strong, rgba(148, 163, 184, 0.35));
      color: var(--text-primary, #e2e8f0);
      border-radius: 8px;
      width: 32px;
      height: 32px;
      font-size: 18px;
      cursor: pointer;
    }
    .ramses-close:hover, .ramses-close:focus-visible {
      background: var(--bg-hover, rgba(148, 163, 184, 0.2));
      outline: 2px solid #38bdf8;
      outline-offset: 2px;
    }
    .ramses-body {
      flex: 1;
      min-height: 0;
      display: grid;
      grid-template-columns: 310px 1fr;
      overflow: hidden;
    }
    .ramses-controls {
      padding: 14px 16px;
      border-right: 1px solid var(--border-subtle, rgba(120, 165, 225, 0.16));
      overflow-y: auto;
      display: flex;
      flex-direction: column;
      gap: 12px;
      background: var(--bg-surface, rgba(11, 17, 29, 0.72));
    }
    .ramses-field { display: flex; flex-direction: column; gap: 4px; }
    .ramses-field label { font-size: 12px; color: var(--text-secondary, #cbd5e1); font-weight: 500; }
    .ramses-field select, .ramses-field input[type="text"], .ramses-field input[type="number"] {
      background: var(--bg-canvas, #131d31);
      color: var(--text-primary, #f1f5f9);
      border: 1px solid var(--border-strong, rgba(120, 165, 225, 0.28));
      border-radius: 6px;
      padding: 6px 8px;
      font-size: 12px;
      min-width: 0;
    }
    .ramses-grid2 {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 8px;
    }
    .ramses-upstream-box {
      border: 1px solid var(--border-subtle, rgba(120, 165, 225, 0.2));
      border-radius: 8px;
      padding: 8px 10px;
      display: flex;
      flex-direction: column;
      gap: 6px;
      background: var(--bg-surface-2, rgba(18, 28, 46, 0.45));
    }
    .ramses-slider { display: flex; flex-direction: column; gap: 3px; }
    .ramses-slider-head {
      display: flex;
      justify-content: space-between;
      font-size: 12px;
      color: var(--text-secondary, #cbd5e1);
    }
    .ramses-slider-head span { font-family: var(--font-mono, monospace); color: #7dd3fc; }
    .ramses-slider input[type="range"] { width: 100%; accent-color: #38bdf8; }
    .ramses-toggles { display: flex; gap: 14px; flex-wrap: wrap; font-size: 12px; color: var(--text-secondary, #dbeafe); }
    .ramses-toggles label { display: inline-flex; align-items: center; gap: 6px; cursor: pointer; }
    .ramses-stage {
      padding: 14px 18px;
      overflow-y: auto;
      display: flex;
      flex-direction: column;
      gap: 12px;
      min-width: 0;
    }
    .ramses-kpi-strip {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 10px;
    }
    .ramses-kpi {
      background: var(--bg-surface-2, rgba(18, 28, 46, 0.85));
      border: 1px solid var(--border-subtle, rgba(120, 165, 225, 0.18));
      border-radius: 10px;
      padding: 9px 11px;
    }
    .ramses-kpi-label { font-size: 11px; color: var(--text-muted, #94a3b8); }
    .ramses-kpi-val { font-size: 15px; font-weight: 600; color: var(--text-primary, #f8fafc); margin-top: 2px; }
    .ramses-kpi-sub { font-size: 11px; color: #7dd3fc; margin-top: 2px; }
    .ramses-tabs {
      display: flex;
      gap: 6px;
      border-bottom: 1px solid var(--border-subtle, rgba(120, 165, 225, 0.16));
      padding-bottom: 6px;
    }
    .ramses-tab {
      min-height: 28px;
      background: transparent;
      border: 1px solid transparent;
      color: var(--text-muted, #94a3b8);
      padding: 6px 12px;
      border-radius: 7px;
      font-size: 12px;
      font-weight: 500;
      cursor: pointer;
    }
    .ramses-tab.active {
      background: rgba(56, 189, 248, 0.16);
      border-color: rgba(56, 189, 248, 0.4);
      color: #e0f2fe;
    }
    .ramses-body.ramses-body-lab { grid-template-columns: 1fr; }
    .ramses-body.ramses-body-lab .ramses-controls,
    .ramses-body.ramses-body-lab .ramses-kpi-strip,
    .ramses-body.ramses-body-lab .ramses-plot-wrap,
    .ramses-body.ramses-body-lab .ramses-lower { display: none; }
    .ramses-tab:focus-visible { outline: 2px solid #38bdf8; outline-offset: 2px; }
    .ramses-plot-wrap {
      background: var(--canvas-bg, #0a101b);
      border: 1px solid var(--border-subtle, rgba(120, 165, 225, 0.18));
      border-radius: 10px;
      padding: 8px;
      height: 290px;
      position: relative;
    }
    .ramses-plot-skeleton {
      position: absolute;
      inset: 8px;
      z-index: 2;
      display: flex;
      align-items: center;
      padding: 12px;
      border-radius: 6px;
      background: var(--canvas-bg, #0a101b);
    }
    .ramses-plot-skeleton[hidden] { display: none; }
    .ramses-kpi-skeleton { grid-column: 1 / -1; }
    [data-theme='light'] .ramses-plot-skeleton {
      background: #f7f7f2;
    }
    .ramses-canvas { width: 100%; height: 100%; display: block; }
    .ramses-lower {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 12px;
      min-height: 210px;
    }
    .ramses-panel {
      background: var(--bg-surface-2, rgba(15, 23, 38, 0.85));
      border: 1px solid var(--border-subtle, rgba(120, 165, 225, 0.16));
      border-radius: 10px;
      padding: 10px 12px;
      display: flex;
      flex-direction: column;
      gap: 8px;
      min-width: 0;
    }
    .ramses-panel-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }
    .ramses-panel h3 { margin: 0; font-size: 13px; color: var(--text-primary, #e2e8f0); }
    .ramses-table-wrap { max-height: 190px; overflow: auto; }
    .ramses-table { width: 100%; border-collapse: collapse; font-size: 11px; }
    .ramses-table th, .ramses-table td {
      padding: 4px 6px;
      text-align: right;
      border-bottom: 1px solid var(--border-subtle, rgba(120, 165, 225, 0.12));
    }
    .ramses-table th:first-child, .ramses-table td:first-child { text-align: left; }
    .ramses-code {
      margin: 0;
      padding: 8px;
      background: var(--canvas-bg, #080d16);
      border: 1px solid var(--border-subtle, rgba(120, 165, 225, 0.16));
      border-radius: 6px;
      font-family: var(--font-mono, monospace);
      font-size: 11px;
      color: var(--text-secondary, #cbd5e1);
      max-height: 165px;
      overflow: auto;
      white-space: pre;
    }
    .ramses-btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      min-height: 28px;
      background: rgba(56, 189, 248, 0.16);
      border: 1px solid rgba(56, 189, 248, 0.4);
      color: #e0f2fe;
      border-radius: 6px;
      padding: 4px 10px;
      font-size: 11px;
      cursor: pointer;
    }
    .ramses-btn:hover, .ramses-btn:focus-visible {
      background: rgba(56, 189, 248, 0.28);
      outline: 2px solid #38bdf8;
      outline-offset: 2px;
    }
    [data-theme='light'] .ramses-dialog {
      background: var(--bg-surface-solid, #fcfcf9);
      color: var(--text-primary, #111318);
      border-color: var(--border-strong, rgba(17, 19, 24, 0.18));
      box-shadow: var(--shadow-modal, 0 20px 56px rgba(17, 19, 24, 0.22));
    }
    [data-theme='light'] .ramses-header,
    [data-theme='light'] .ramses-controls {
      background: var(--bg-chrome, #f5f5f0);
      border-color: var(--border-subtle, rgba(17, 19, 24, 0.12));
    }
    [data-theme='light'] .ramses-status-pill {
      background: rgba(2, 132, 199, 0.12);
      border-color: rgba(2, 132, 199, 0.35);
      color: #0369a1;
    }
    [data-theme='light'] .ramses-field select,
    [data-theme='light'] .ramses-field input[type="text"],
    [data-theme='light'] .ramses-field input[type="number"] {
      background: #ffffff;
      color: #141821;
      border-color: rgba(17, 19, 24, 0.22);
    }
    [data-theme='light'] .ramses-upstream-box {
      background: #f0f0ea;
      border-color: rgba(17, 19, 24, 0.14);
    }
    [data-theme='light'] .ramses-slider-head span,
    [data-theme='light'] .ramses-kpi-sub {
      color: #0369a1;
    }
    [data-theme='light'] .ramses-kpi,
    [data-theme='light'] .ramses-panel {
      background: #f3f3ee;
      border-color: rgba(17, 19, 24, 0.12);
    }
    [data-theme='light'] .ramses-tab.active,
    [data-theme='light'] .ramses-btn {
      background: rgba(2, 132, 199, 0.12);
      border-color: rgba(2, 132, 199, 0.35);
      color: #0c4a6e;
    }
    [data-theme='light'] .ramses-plot-wrap,
    [data-theme='light'] .ramses-code {
      background: #f7f7f2;
      border-color: rgba(17, 19, 24, 0.14);
      color: #1e293b;
    }
    @media (max-width: 960px) {
      .ramses-body { grid-template-columns: 1fr; }
      .ramses-kpi-strip { grid-template-columns: repeat(2, minmax(0, 1fr)); }
      .ramses-lower { grid-template-columns: 1fr; }
    }
  `;
  document.head.appendChild(style);
}

export class RamsesToolkitModal {
  readonly el: HTMLElement;
  private focusTrap: ModalFocusTrap | null = null;
  private readonly opts: RamsesToolkitModalOptions;
  private root: HTMLDivElement | null = null;
  private isOpenFlag = false;
  private params: RamsesParams = { ...RAMSES_PRESET_DEFAULTS.cosmo_zoom_cgm };
  private activePlotTab: RamsesPlotTab = 'octree';
  private activeExportTab: RamsesExportTab = 'nml';
  private labView: LabView | null = null;
  private lastResponse: RamsesToolkitResponse | null = null;
  private bridgeStatus: RamsesBridgeStatus | null = null;
  private activeEngineMode: EngineProvenanceMode = 'analytical_preview';
  private envReady = false;
  private upstreamVersion: string | null = null;
  private upstreamResult: Record<string, unknown> | null = null;
  private uploadedDataset: UploadedToolkitDataset | null = null;
  private installBusy = false;
  private runAbort: AbortController | null = null;
  private statusAbort: AbortController | null = null;
  private upstreamAbort: AbortController | null = null;
  private runGen = 0;
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private previousFocus: HTMLElement | null = null;
  private unbindPlotTabs: (() => void) | null = null;
  private unbindExportTabs: (() => void) | null = null;
  private keydownHandler: ((e: KeyboardEvent) => void) | null = null;
  private resizeHandler: (() => void) | null = null;

  constructor(opts: RamsesToolkitModalOptions = {}) {
    this.opts = opts;
    this.el = document.createElement('div');
    this.el.className = 'ramses-backdrop';
    this.el.hidden = true;
    this.el.setAttribute('aria-hidden', 'true');
  }

  public isOpen(): boolean {
    return this.isOpenFlag;
  }

  public open(openOpts?: RamsesOpenOptions): void {
    ensureStyles();
    if (!this.root) {
      this.mount();
    }
    if (!this.root) return;

    const deepPreset = resolveRamsesPresetId(openOpts?.presetId);
    if (deepPreset) {
      this.params = { ...RAMSES_PRESET_DEFAULTS[deepPreset] };
    }

    if (!this.isOpenFlag) {
      this.previousFocus =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
    }
    this.isOpenFlag = true;
    this.root.hidden = false;
    this.root.setAttribute('aria-hidden', 'false');
    (this.focusTrap ??= new ModalFocusTrap(this.el, { onEscape: () => this.close() })).activate();
    this.syncControlsFromParams();
    this.bindGlobalListeners();
    uisfx.play('popover-open');

    const closeBtn = this.root.querySelector<HTMLButtonElement>('[data-action="close"]');
    closeBtn?.focus();

    void this.fetchStatus();
    void this.runSimulation();
    if (this.activePlotTab === 'lab') {
      this.setPlotTab('lab');
    }
  }

  public close(opts?: { silent?: boolean }): void {
    this.focusTrap?.deactivate({ restoreFocus: false });
    this.disposeLabView();
    if (!this.isOpenFlag) return;
    this.isOpenFlag = false;
    this.clearTimersAndRequests();
    this.unbindGlobalListeners();
    if (this.root) {
      this.root.hidden = true;
      this.root.setAttribute('aria-hidden', 'true');
    }
    if (!opts?.silent && this.previousFocus && document.contains(this.previousFocus)) {
      this.previousFocus.focus();
    }
    this.previousFocus = null;
    uisfx.play('popover-close');
    this.opts.onClose?.();
  }

  public destroy(): void {
    this.focusTrap?.destroy();
    this.disposeLabView();
    this.clearTimersAndRequests();
    this.unbindGlobalListeners();
    this.unbindPlotTabs?.();
    this.unbindPlotTabs = null;
    this.unbindExportTabs?.();
    this.unbindExportTabs = null;
    this.root?.remove();
    this.root = null;
    this.isOpenFlag = false;
  }

  private ensureLabViewMounted(): void {
    const host = this.root?.querySelector<HTMLElement>('[data-role="lab-panel"]');
    if (!host) return;
    if (!this.labView) {
      this.labView = new LabView('ramses', {
        onNotify: this.opts.onNotify,
        onOpenBuiltin: () => this.setPlotTab('octree'),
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

  private setPlotTab(next: RamsesPlotTab): void {
    this.activePlotTab = next;
    const plotTabs = Array.from(
      this.root?.querySelectorAll<HTMLButtonElement>('[data-tablist="plot"] [data-plot-tab]') ?? [],
    );
    syncRovingTablistState(plotTabs, (t) => t.dataset.plotTab === next);
    const isLab = next === 'lab';
    this.root?.querySelector('.ramses-body')?.classList.toggle('ramses-body-lab', isLab);
    const pill = this.root?.querySelector<HTMLElement>('[data-role="bridge-status"]');
    if (pill) pill.hidden = isLab;
    const plotPanel = this.root?.querySelector<HTMLElement>('#ramses-plot-panel');
    const labPanel = this.root?.querySelector<HTMLElement>('#ramses-lab-panel');
    if (plotPanel) {
      plotPanel.hidden = isLab;
      if (!isLab) {
        plotPanel.setAttribute('aria-labelledby', `ramses-plot-tab-${next}`);
      }
    }
    if (labPanel) labPanel.hidden = !isLab;
    if (isLab) {
      this.ensureLabViewMounted();
      return;
    }
    this.drawPlot();
  }

  private clearTimersAndRequests(): void {
    this.runGen += 1;
    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    this.runAbort?.abort();
    this.runAbort = null;
    this.statusAbort?.abort();
    this.statusAbort = null;
    this.upstreamAbort?.abort();
    this.upstreamAbort = null;
  }

  private bindGlobalListeners(): void {
    this.unbindGlobalListeners();
    this.keydownHandler = (e: KeyboardEvent) => {
      if (!this.isOpenFlag || !this.root || e.defaultPrevented) return;
      if (e.key === 'Escape') {
        consumeEscapeEvent(e);
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        this.close();
        return;
      }
      if (e.key === 'Tab') {
        this.trapFocus(e);
      }
    };
    this.resizeHandler = () => {
      if (this.isOpenFlag && this.lastResponse && this.activePlotTab !== 'lab') {
        this.drawPlot();
      }
    };
    window.addEventListener('keydown', this.keydownHandler);
    window.addEventListener('resize', this.resizeHandler);
  }

  private unbindGlobalListeners(): void {
    if (this.keydownHandler) {
      window.removeEventListener('keydown', this.keydownHandler);
      this.keydownHandler = null;
    }
    if (this.resizeHandler) {
      window.removeEventListener('resize', this.resizeHandler);
      this.resizeHandler = null;
    }
  }

  private trapFocus(e: KeyboardEvent): void {
    if (!this.root) return;
    const dialog = this.root.querySelector<HTMLElement>('.ramses-dialog');
    if (!dialog) return;
    const focusables = Array.from(
      dialog.querySelectorAll<HTMLElement>(
        'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      ),
    ).filter((el) => el.offsetParent !== null);
    if (focusables.length === 0) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    const active = document.activeElement;
    const inside = active !== null && dialog.contains(active);
    if (e.shiftKey && (!inside || active === first)) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && (!inside || active === last)) {
      e.preventDefault();
      first.focus();
    }
  }

  private mount(): void {
    const backdrop = this.el as HTMLDivElement;
    backdrop.innerHTML = `
      <div class="ramses-dialog" role="dialog" aria-modal="true" aria-label="RAMSES / Pymses AMR Octree Hydrodynamics">
        <header class="ramses-header">
          <div class="ramses-title-wrap">
            <h2 class="ramses-title">${iconSvg('sliders')} RAMSES / Pymses AMR Octree</h2>
            <p class="ramses-sub">Adaptive octree refinement, Truelove Jeans floor, and RT/MHD turbulent star formation (Teyssier 2002)</p>
          </div>
          <div class="ramses-header-actions">
            <span class="ramses-status-pill" data-role="bridge-status" aria-live="polite">Analytical Preview</span>
            <button type="button" class="ramses-btn" data-action="install-env" data-cursor="pointer" style="display:none;" data-tooltip="Install managed cgm environment with yt and osyris for RAMSES snapshots">Install Managed Env (cgm)</button>
            <button type="button" class="ramses-btn" data-action="run-upstream" data-cursor="pointer" style="display:none;" data-tooltip="Verify local pymses / osyris / yt upstream reader readiness">Run Upstream</button>
            <button type="button" class="ramses-btn" data-action="export-csv" data-cursor="pointer" data-tooltip="Export AMR octree levels as CSV">Export CSV</button>
            <button type="button" class="ramses-btn" data-action="export-json" data-cursor="pointer" data-tooltip="Export simulation results and engine provenance as JSON">Export JSON</button>
            <button type="button" class="ramses-close" data-action="close" data-cursor="pointer" aria-label="Close RAMSES">&times;</button>
          </div>
        </header>

        <div class="ramses-body">
          <aside class="ramses-controls" aria-label="AMR Simulation Parameters">
            <div class="ramses-field">
              <label for="ramses-preset">Simulation Preset</label>
              <select id="ramses-preset" data-param="preset" data-cursor="pointer">
                <option value="cosmo_zoom_cgm">Cosmological Zoom-In CGM (z = 2.0)</option>
                <option value="isolated_disk_ism">Isolated Disk Galaxy ISM (z = 0.0)</option>
                <option value="gmc_turbulent_collapse">Turbulent GMC Collapse (100 pc)</option>
                <option value="highz_rt_reionization">High-z RAMSES-RT Reionization (z = 7.0)</option>
                <option value="cluster_icm_mhd">Galaxy Cluster ICM MHD (z = 0.1)</option>
                <option value="custom">Custom Parameters</option>
              </select>
            </div>

            <div class="ramses-field">
              <label for="ramses-run-name">Run Identifier</label>
              <input id="ramses-run-name" type="text" data-param="runName" value="cosmo_zoom_cgm" maxlength="48" />
            </div>

            <div class="ramses-grid2">
              <div class="ramses-field">
                <label for="ramses-boxlen">Box Size (Mpc/h or Mpc)</label>
                <input id="ramses-boxlen" type="number" min="0.0001" max="500" step="any" value="25" data-param="boxLenMpcH" />
              </div>
              <div class="ramses-field">
                <label for="ramses-redshift">Redshift z</label>
                <input id="ramses-redshift" type="number" min="0" max="20" step="0.1" value="2" data-param="redshift" />
              </div>
            </div>

            <div class="ramses-slider">
              <div class="ramses-slider-head">
                <label for="ramses-lmin">Coarse Level (levelmin)</label>
                <span data-val="levelmin">8</span>
              </div>
              <input id="ramses-lmin" type="range" min="4" max="12" step="1" value="8" data-param="levelmin" />
            </div>

            <div class="ramses-slider">
              <div class="ramses-slider-head">
                <label for="ramses-lmax">Finest Level (levelmax)</label>
                <span data-val="levelmax">20</span>
              </div>
              <input id="ramses-lmax" type="range" min="5" max="24" step="1" value="20" data-param="levelmax" />
            </div>

            <div class="ramses-slider">
              <div class="ramses-slider-head">
                <label for="ramses-mrefine">Mass Refine Threshold m<sub>refine</sub></label>
                <span data-val="mRefine">8.0</span>
              </div>
              <input id="ramses-mrefine" type="range" min="1" max="64" step="0.5" value="8" data-param="mRefine" />
            </div>

            <div class="ramses-slider">
              <div class="ramses-slider-head">
                <label for="ramses-jeans">Truelove Jeans Cells</label>
                <span data-val="jeansNcells">4</span>
              </div>
              <input id="ramses-jeans" type="range" min="1" max="32" step="1" value="4" data-param="jeansNcells" />
            </div>

            <div class="ramses-slider">
              <div class="ramses-slider-head">
                <label for="ramses-tfloor">Polytropic Floor T<sub>floor</sub> (K)</label>
                <span data-val="tFloorK">200</span>
              </div>
              <input id="ramses-tfloor" type="range" min="10" max="10000" step="10" value="200" data-param="tFloorK" />
            </div>

            <div class="ramses-slider">
              <div class="ramses-slider-head">
                <label for="ramses-gpoly">Polytropic Index &gamma;<sub>poly</sub></label>
                <span data-val="gammaPoly">2.00</span>
              </div>
              <input id="ramses-gpoly" type="range" min="1.0" max="2.5" step="0.05" value="2.0" data-param="gammaPoly" />
            </div>

            <div class="ramses-field">
              <label for="ramses-nstar">SF Density Threshold n<sub>*</sub> (H cm<sup>-3</sup>)</label>
              <input id="ramses-nstar" type="number" min="0.001" max="100000" step="any" value="10" data-param="nStarCm3" />
            </div>

            <div class="ramses-slider">
              <div class="ramses-slider-head">
                <label for="ramses-mach">Turbulent Mach Number</label>
                <span data-val="machNumber">6.5</span>
              </div>
              <input id="ramses-mach" type="range" min="0.5" max="25.0" step="0.5" value="6.5" data-param="machNumber" />
            </div>

            <div class="ramses-slider">
              <div class="ramses-slider-head">
                <label for="ramses-alpha">Virial Parameter &alpha;<sub>vir</sub></label>
                <span data-val="virialAlpha">1.60</span>
              </div>
              <input id="ramses-alpha" type="range" min="0.3" max="10.0" step="0.1" value="1.6" data-param="virialAlpha" />
            </div>

            <div class="ramses-slider">
              <div class="ramses-slider-head">
                <label for="ramses-bturb">Turbulence Forcing b<sub>turb</sub></label>
                <span data-val="bTurb">0.40</span>
              </div>
              <input id="ramses-bturb" type="range" min="0.25" max="1.0" step="0.01" value="0.4" data-param="bTurb" />
            </div>

            <div class="ramses-slider">
              <div class="ramses-slider-head">
                <label for="ramses-beta">Plasma &beta; (MHD)</label>
                <span data-val="plasmaBeta">10.0</span>
              </div>
              <input id="ramses-beta" type="range" min="0.2" max="100.0" step="0.2" value="10.0" data-param="plasmaBeta" />
            </div>

            <div class="ramses-slider">
              <div class="ramses-slider-head">
                <label for="ramses-eps-star">Baseline SFE &varepsilon;<sub>*</sub></label>
                <span data-val="epsStarBase">0.020</span>
              </div>
              <input id="ramses-eps-star" type="range" min="0.001" max="0.25" step="0.005" value="0.02" data-param="epsStarBase" />
            </div>

            <div class="ramses-toggles" aria-label="Physics Modules">
              <label data-cursor="pointer"><input type="checkbox" data-param="cosmoEnabled" data-cursor="pointer" checked /> Cosmo</label>
              <label data-cursor="pointer"><input type="checkbox" data-param="rtEnabled" data-cursor="pointer" checked /> RAMSES-RT</label>
              <label data-cursor="pointer"><input type="checkbox" data-param="mhdEnabled" data-cursor="pointer" checked /> CT-MHD</label>
            </div>

            <div class="ramses-upstream-box">
              <div class="ramses-field">
                <label for="ramses-snapshot-path">Upstream Snapshot (output_XXXXX / info_XXXXX.txt)</label>
                <input id="ramses-snapshot-path" type="text" placeholder="/data/output_00001 or info_00001.txt" data-role="upstream-snapshot-path" />
              </div>
              <div class="ramses-field">
                <label for="ramses-upstream-reader">Upstream Reader</label>
                <select id="ramses-upstream-reader" data-role="upstream-reader" data-cursor="pointer">
                  <option value="auto">Auto (osyris / yt / pymses)</option>
                  <option value="osyris">osyris.RamsesDataset</option>
                  <option value="yt">yt.load</option>
                  <option value="pymses">pymses.RamsesOutput</option>
                </select>
              </div>
              <span data-role="upstream-result" style="font-size:11px;color:var(--text-muted, #94a3b8);">Analytical Preview active; enter snapshot path and click Run Upstream to load real RAMSES data.</span>
            </div>

            <div class="ramses-field">
              <label for="ramses-upload-input">User AMR / Snapshot / Namelist Data</label>
              <input id="ramses-upload-input" type="file" accept="${TOOLKIT_UPLOAD_ACCEPT}" data-ctrl="upload-file" style="display:none;" />
              <div style="display:flex;gap:6px;">
                <button type="button" class="ramses-btn" data-action="upload-file" data-cursor="pointer" style="flex:1;">Upload CSV / FITS / JSON / HDF5 / NML</button>
                <button type="button" class="ramses-btn" data-action="clear-upload" data-cursor="pointer" style="display:none;">Clear</button>
              </div>
              <span data-slot="upload-status" style="font-size:11px;color:var(--text-muted, #94a3b8);">No user dataset loaded</span>
            </div>
          </aside>

          <main class="ramses-stage">
            <div class="ramses-error-banner" data-role="run-error" role="alert" hidden style="padding:8px 12px;border-radius:6px;background:rgba(239,68,68,0.14);border:1px solid rgba(248,113,113,0.45);color:#fecaca;font-size:12px;"></div>
            <div class="ramses-kpi-strip" data-role="kpi"></div>

            <div class="ramses-tabs" role="tablist" aria-label="Diagnostic Plot Views" data-tablist="plot">
              <button type="button" id="ramses-plot-tab-octree" class="ramses-tab active" role="tab" aria-selected="true" aria-controls="ramses-plot-panel" tabindex="0" data-plot-tab="octree" data-cursor="pointer">Octree Hierarchy</button>
              <button type="button" id="ramses-plot-tab-jeans" class="ramses-tab" role="tab" aria-selected="false" aria-controls="ramses-plot-panel" tabindex="-1" data-plot-tab="jeans" data-cursor="pointer">Truelove Jeans Floor</button>
              <button type="button" id="ramses-plot-tab-mach" class="ramses-tab" role="tab" aria-selected="false" aria-controls="ramses-plot-panel" tabindex="-1" data-plot-tab="mach" data-cursor="pointer">Turbulent Mach PDF</button>
              <button type="button" id="ramses-plot-tab-lab" class="ramses-tab" role="tab" aria-selected="false" aria-controls="ramses-lab-panel" tabindex="-1" data-plot-tab="lab" data-cursor="pointer" data-tooltip="Runs osyris or yt itself on your RAMSES output directory">Your data</button>
            </div>

            <div class="ramses-plot-wrap" id="ramses-plot-panel" role="tabpanel" aria-labelledby="ramses-plot-tab-octree">
              <div class="ramses-plot-skeleton" data-role="plot-skeleton" hidden></div>
              <canvas role="img" class="ramses-canvas" data-cursor="crosshair" aria-label="RAMSES AMR Diagnostic Plot"></canvas>
            </div>

            <section class="ramses-lab-panel" id="ramses-lab-panel" role="tabpanel" aria-labelledby="ramses-plot-tab-lab" data-role="lab-panel" hidden></section>

            <div class="ramses-lower">
              <section class="ramses-panel">
                <div class="ramses-panel-head">
                  <h3>AMR Octree Level Breakdown</h3>
                </div>
                <div class="ramses-table-wrap">
                  <table class="ramses-table">
                    <thead>
                      <tr>
                        <th>Level</th>
                        <th>dx</th>
                        <th>Cells</th>
                        <th>Vol %</th>
                        <th>Mass %</th>
                        <th>CFL dt (kyr)</th>
                      </tr>
                    </thead>
                    <tbody data-role="octree-table"></tbody>
                  </table>
                </div>
              </section>

              <section class="ramses-panel">
                <div class="ramses-panel-head">
                  <div class="ramses-tabs" role="tablist" aria-label="Export Artifacts" data-tablist="export" style="border:none;padding:0">
                    <button type="button" id="ramses-export-tab-nml" class="ramses-tab active" role="tab" aria-selected="true" aria-controls="ramses-export-panel" tabindex="0" data-export-tab="nml" data-cursor="pointer">ramses.nml</button>
                    <button type="button" id="ramses-export-tab-pymses" class="ramses-tab" role="tab" aria-selected="false" aria-controls="ramses-export-panel" tabindex="-1" data-export-tab="pymses" data-cursor="pointer">run_pymses.py</button>
                    <button type="button" id="ramses-export-tab-bibtex" class="ramses-tab" role="tab" aria-selected="false" aria-controls="ramses-export-panel" tabindex="-1" data-export-tab="bibtex" data-cursor="pointer">BibTeX</button>
                  </div>
                  <div style="display:flex;gap:6px;">
                    <button type="button" class="ramses-btn" data-action="copy-export" data-cursor="pointer">Copy</button>
                    <button type="button" class="ramses-btn" data-action="download-export" data-cursor="pointer">Download</button>
                  </div>
                </div>
                <pre class="ramses-code" id="ramses-export-panel" role="tabpanel" aria-labelledby="ramses-export-tab-nml" tabindex="0" data-role="export-code"></pre>
              </section>
            </div>
          </main>
        </div>
      </div>
    `;

    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) this.close();
    });
    backdrop.querySelector('[data-action="close"]')?.addEventListener('click', () => this.close());
    backdrop.querySelector('[data-action="copy-export"]')?.addEventListener('click', () => {
      void this.copyCurrentExport();
    });
    backdrop.querySelector('[data-action="download-export"]')?.addEventListener('click', () => {
      this.downloadCurrentExport();
    });
    backdrop.querySelector('[data-action="install-env"]')?.addEventListener('click', () => {
      void this.installManagedEnv();
    });
    backdrop.querySelector('[data-action="run-upstream"]')?.addEventListener('click', () => {
      void this.runUpstreamCheck();
    });
    backdrop.querySelector('[data-action="export-csv"]')?.addEventListener('click', () => {
      this.exportCsv();
    });
    backdrop.querySelector('[data-action="export-json"]')?.addEventListener('click', () => {
      this.exportJson();
    });
    const uploadInput = backdrop.querySelector<HTMLInputElement>('[data-ctrl="upload-file"]');
    backdrop.querySelector('[data-action="upload-file"]')?.addEventListener('click', () => {
      uploadInput?.click();
    });
    uploadInput?.addEventListener('change', () => {
      const file = uploadInput.files?.[0];
      if (file) void this.handleUploadedFile(file);
      uploadInput.value = '';
    });
    backdrop.querySelector('[data-action="clear-upload"]')?.addEventListener('click', () => {
      this.uploadedDataset = null;
      this.syncUploadUi();
      if (this.lastResponse) this.drawPlot();
    });

    // Preset selector
    const presetSel = backdrop.querySelector<HTMLSelectElement>('[data-param="preset"]');
    presetSel?.addEventListener('change', () => {
      const id = resolveRamsesPresetId(presetSel.value);
      if (id) {
        this.params = { ...RAMSES_PRESET_DEFAULTS[id] };
        this.syncControlsFromParams();
        void this.runSimulation();
      } else {
        this.params.preset = null;
        void this.runSimulation();
      }
    });

    // Run name input
    const runNameEl = backdrop.querySelector<HTMLInputElement>('[data-param="runName"]');
    runNameEl?.addEventListener('input', () => {
      this.params.runName = runNameEl.value;
      this.params.preset = null;
      this.syncPresetDropdown();
      this.scheduleRun();
    });

    // Numeric & range controls (debounced, clearing preset to null on manual edit)
    const numericKeys: (keyof RamsesParams)[] = [
      'boxLenMpcH',
      'redshift',
      'levelmin',
      'levelmax',
      'mRefine',
      'jeansNcells',
      'tFloorK',
      'gammaPoly',
      'nStarCm3',
      'machNumber',
      'virialAlpha',
      'bTurb',
      'plasmaBeta',
      'epsStarBase',
    ];
    for (const key of numericKeys) {
      const input = backdrop.querySelector<HTMLInputElement>(`input[data-param="${key}"]`);
      input?.addEventListener('input', () => {
        const val = Number(input.value);
        if (!Number.isFinite(val)) return;
        (this.params as unknown as Record<string, unknown>)[key] = val;
        if (key === 'levelmin' && this.params.levelmax <= this.params.levelmin) {
          this.params.levelmax = Math.min(24, this.params.levelmin + 1);
        }
        if (key === 'levelmax' && this.params.levelmin >= this.params.levelmax) {
          this.params.levelmin = Math.max(4, this.params.levelmax - 1);
        }
        this.params.preset = null;
        this.syncControlsFromParams();
        this.scheduleRun();
      });
    }

    // Physics toggles
    for (const key of ['cosmoEnabled', 'rtEnabled', 'mhdEnabled'] as const) {
      const cb = backdrop.querySelector<HTMLInputElement>(`input[data-param="${key}"]`);
      cb?.addEventListener('change', () => {
        this.params[key] = cb.checked;
        this.params.preset = null;
        this.syncPresetDropdown();
        this.scheduleRun();
      });
    }

    // Plot tablist with WCAG 2.2 AA roving tabindex and aria-labelledby sync
    const plotTablist = backdrop.querySelector<HTMLElement>('[data-tablist="plot"]');
    if (plotTablist) {
      this.unbindPlotTabs = bindRovingTablist(plotTablist);
      const plotTabs = Array.from(plotTablist.querySelectorAll<HTMLButtonElement>('[data-plot-tab]'));
      for (const tab of plotTabs) {
        tab.addEventListener('click', () => {
          const next = tab.dataset.plotTab as RamsesPlotTab;
          if (!next) return;
          this.setPlotTab(next);
        });
      }
    }

    // Export tablist with WCAG 2.2 AA roving tabindex and aria-labelledby sync
    const exportTablist = backdrop.querySelector<HTMLElement>('[data-tablist="export"]');
    if (exportTablist) {
      this.unbindExportTabs = bindRovingTablist(exportTablist);
      const exportTabs = Array.from(
        exportTablist.querySelectorAll<HTMLButtonElement>('[data-export-tab]'),
      );
      const exportPanel = backdrop.querySelector<HTMLElement>('#ramses-export-panel');
      for (const tab of exportTabs) {
        tab.addEventListener('click', () => {
          const next = tab.dataset.exportTab as RamsesExportTab;
          if (!next) return;
          this.activeExportTab = next;
          syncRovingTablistState(exportTabs, (t) => t.dataset.exportTab === next);
          if (exportPanel && tab.id) {
            exportPanel.setAttribute('aria-labelledby', tab.id);
          }
          this.renderExportCode();
        });
      }
    }

    document.body.appendChild(backdrop);
    this.root = backdrop;
  }

  private syncPresetDropdown(): void {
    if (!this.root) return;
    const sel = this.root.querySelector<HTMLSelectElement>('[data-param="preset"]');
    if (sel) {
      sel.value = this.params.preset ?? 'custom';
    }
  }

  private syncControlsFromParams(): void {
    if (!this.root) return;
    this.syncPresetDropdown();

    const runNameEl = this.root.querySelector<HTMLInputElement>('[data-param="runName"]');
    if (runNameEl && runNameEl.value !== this.params.runName) {
      runNameEl.value = this.params.runName;
    }

    const numBindings: [keyof RamsesParams, string][] = [
      ['boxLenMpcH', String(this.params.boxLenMpcH)],
      ['redshift', fmtFinite(this.params.redshift, 2)],
      ['levelmin', String(Math.round(this.params.levelmin))],
      ['levelmax', String(Math.round(this.params.levelmax))],
      ['mRefine', fmtFinite(this.params.mRefine, 1)],
      ['jeansNcells', String(Math.round(this.params.jeansNcells))],
      ['tFloorK', fmtFinite(this.params.tFloorK, 0)],
      ['gammaPoly', fmtFinite(this.params.gammaPoly, 2)],
      ['nStarCm3', String(this.params.nStarCm3)],
      ['machNumber', fmtFinite(this.params.machNumber, 1)],
      ['virialAlpha', fmtFinite(this.params.virialAlpha, 2)],
      ['bTurb', fmtFinite(this.params.bTurb, 2)],
      ['plasmaBeta', fmtFinite(this.params.plasmaBeta, 1)],
      ['epsStarBase', fmtFinite(this.params.epsStarBase, 3)],
    ];
    for (const [key, label] of numBindings) {
      const input = this.root.querySelector<HTMLInputElement>(`input[data-param="${key}"]`);
      if (input && document.activeElement !== input) {
        input.value = String(this.params[key]);
      }
      const span = this.root.querySelector<HTMLElement>(`[data-val="${key}"]`);
      if (span) span.textContent = label;
    }

    const cosmoCb = this.root.querySelector<HTMLInputElement>('input[data-param="cosmoEnabled"]');
    if (cosmoCb) cosmoCb.checked = this.params.cosmoEnabled;
    const rtCb = this.root.querySelector<HTMLInputElement>('input[data-param="rtEnabled"]');
    if (rtCb) rtCb.checked = this.params.rtEnabled;
    const mhdCb = this.root.querySelector<HTMLInputElement>('input[data-param="mhdEnabled"]');
    if (mhdCb) mhdCb.checked = this.params.mhdEnabled;
  }

  private scheduleRun(): void {
    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer);
    }
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      void this.runSimulation();
    }, 140);
  }

  private currentProvenance() {
    const d = this.bridgeStatus;
    const pkgLabel = d?.osyris_available
      ? 'osyris'
      : d?.pymses_available
        ? 'pymses'
        : d?.ramses_available
          ? 'ramses'
          : d?.yt_available || this.envReady
            ? 'yt / osyris'
            : 'osyris / yt';
    const upstreamInstalled = Boolean(
      d?.ramses_available || d?.pymses_available || d?.osyris_available || d?.yt_available || this.envReady,
    );
    const ver =
      this.upstreamVersion ??
      d?.osyris_version ??
      d?.pymses_version ??
      d?.yt_version ??
      d?.ramses_version ??
      null;
    return formatEngineProvenance({
      toolkitName: 'RAMSES',
      packageLabel: pkgLabel,
      envGroup: 'cgm',
      activeMode: this.activeEngineMode,
      upstreamInstalled,
      upstreamVersion: ver,
      upstreamPrefix: 'Real Upstream',
    });
  }

  private renderBridgeStatus(): void {
    const prov = this.currentProvenance();
    const pill = this.root?.querySelector<HTMLElement>('[data-role="bridge-status"]');
    if (pill) {
      pill.textContent = prov.badgeText;
      pill.dataset.tooltip = prov.tooltip;
    }
    const installBtn = this.root?.querySelector<HTMLButtonElement>('[data-action="install-env"]');
    if (installBtn) {
      installBtn.style.display = prov.installVisible ? 'inline-block' : 'none';
      installBtn.textContent = prov.installLabel;
    }
    const upstreamBtn = this.root?.querySelector<HTMLButtonElement>('[data-action="run-upstream"]');
    if (upstreamBtn) {
      upstreamBtn.style.display = prov.upstreamInstalled ? 'inline-block' : 'none';
    }
  }

  private applyDetectedNmlParams(detected: Record<string, unknown>): boolean {
    let changed = false;
    if (typeof detected.cosmo_enabled === 'boolean') {
      this.params.cosmoEnabled = detected.cosmo_enabled;
      changed = true;
    }
    if (typeof detected.rt_enabled === 'boolean') {
      this.params.rtEnabled = detected.rt_enabled;
      changed = true;
    }
    if (typeof detected.mhd_enabled === 'boolean') {
      this.params.mhdEnabled = detected.mhd_enabled;
      changed = true;
    }
    if (typeof detected.box_len_mpc_h === 'number' && Number.isFinite(detected.box_len_mpc_h) && detected.box_len_mpc_h > 0) {
      this.params.boxLenMpcH = detected.box_len_mpc_h;
      changed = true;
    }
    if (typeof detected.redshift === 'number' && Number.isFinite(detected.redshift) && detected.redshift >= 0) {
      this.params.redshift = detected.redshift;
      changed = true;
    }
    if (typeof detected.levelmin === 'number' && Number.isFinite(detected.levelmin)) {
      this.params.levelmin = Math.max(4, Math.min(12, Math.round(detected.levelmin)));
      changed = true;
    }
    if (typeof detected.levelmax === 'number' && Number.isFinite(detected.levelmax)) {
      this.params.levelmax = Math.max(this.params.levelmin + 1, Math.min(24, Math.round(detected.levelmax)));
      changed = true;
    }
    if (typeof detected.m_refine === 'number' && Number.isFinite(detected.m_refine) && detected.m_refine > 0) {
      this.params.mRefine = detected.m_refine;
      changed = true;
    }
    if (typeof detected.jeans_ncells === 'number' && Number.isFinite(detected.jeans_ncells)) {
      this.params.jeansNcells = Math.max(1, Math.min(64, Math.round(detected.jeans_ncells)));
      changed = true;
    }
    if (typeof detected.t_floor_k === 'number' && Number.isFinite(detected.t_floor_k) && detected.t_floor_k > 0) {
      this.params.tFloorK = detected.t_floor_k;
      changed = true;
    }
    if (typeof detected.gamma_poly === 'number' && Number.isFinite(detected.gamma_poly) && detected.gamma_poly > 0) {
      this.params.gammaPoly = detected.gamma_poly;
      changed = true;
    }
    if (typeof detected.n_star_cm3 === 'number' && Number.isFinite(detected.n_star_cm3) && detected.n_star_cm3 > 0) {
      this.params.nStarCm3 = detected.n_star_cm3;
      changed = true;
    }
    if (typeof detected.eps_star_base === 'number' && Number.isFinite(detected.eps_star_base) && detected.eps_star_base > 0) {
      this.params.epsStarBase = detected.eps_star_base;
      changed = true;
    }
    if (changed) {
      this.params.preset = null;
      this.syncControlsFromParams();
    }
    return changed;
  }

  private parseNmlClientSide(text: string): Record<string, unknown> {
    const detected: Record<string, unknown> = {};
    for (const raw of text.split(/\r?\n/)) {
      const trimmed = raw.trim();
      if (!trimmed || trimmed.startsWith('!') || trimmed.startsWith('#') || trimmed.startsWith('&') || trimmed === '/') {
        continue;
      }
      const eq = trimmed.indexOf('=');
      if (eq <= 0) continue;
      const key = trimmed.slice(0, eq).trim().toLowerCase();
      const valRaw = trimmed.slice(eq + 1).split(/[!#]/)[0].trim().replace(/^['"]|['"]$/g, '');
      if (key === 'cosmo') {
        if (valRaw.toLowerCase() === '.true.' || valRaw.toLowerCase() === 'true') detected.cosmo_enabled = true;
        else if (valRaw.toLowerCase() === '.false.' || valRaw.toLowerCase() === 'false') detected.cosmo_enabled = false;
      } else if (key === 'rt') {
        if (valRaw.toLowerCase() === '.true.' || valRaw.toLowerCase() === 'true') detected.rt_enabled = true;
        else if (valRaw.toLowerCase() === '.false.' || valRaw.toLowerCase() === 'false') detected.rt_enabled = false;
      } else if (key === 'riemann') {
        if (valRaw.toLowerCase() === 'hlld') detected.mhd_enabled = true;
        else if (valRaw.toLowerCase() === 'hllc') detected.mhd_enabled = false;
      } else if (key === 'm_refine') {
        const first = Number(valRaw.split(',')[0]?.trim());
        if (Number.isFinite(first) && first > 0) detected.m_refine = first;
      } else if (key === 'jeans_refine') {
        const first = Number(valRaw.split(',')[0]?.trim());
        if (Number.isFinite(first) && first >= 1) detected.jeans_ncells = Math.round(first);
      } else {
        const num = Number(valRaw);
        if (!Number.isFinite(num)) continue;
        if (key === 'boxlen' && num > 0) detected.box_len_mpc_h = num;
        else if (key === 'aout' && num > 0 && num <= 1) detected.redshift = Math.max(0, 1 / num - 1);
        else if (key === 'levelmin' && num >= 4) detected.levelmin = num;
        else if (key === 'levelmax' && num >= 5) detected.levelmax = num;
        else if (key === 't2_star' && num > 0) detected.t_floor_k = num;
        else if (key === 'g_star' && num > 0) detected.gamma_poly = num;
        else if (key === 'n_star' && num > 0) detected.n_star_cm3 = num;
        else if (key === 'eps_star' && num > 0) detected.eps_star_base = num;
      }
    }
    return detected;
  }

  private async handleUploadedFile(file: File): Promise<void> {
    const st = this.root?.querySelector<HTMLElement>('[data-slot="upload-status"]');
    try {
      if (file.name.toLowerCase().endsWith('.nml')) {
        const text = await file.text();
        let detected = this.parseNmlClientSide(text);
        let summary = `NML (${Object.keys(detected).length} parameters detected)`;
        try {
          const resp = await fetch(
            `${API_BASE}/api/toolkit-upload/inspect?toolkit=ramses&filename=${encodeURIComponent(file.name)}`,
            { method: 'POST', body: text },
          );
          if (resp.ok) {
            const inspected = (await resp.json()) as {
              detected_params?: Record<string, unknown>;
              summary?: string;
            };
            if (inspected.detected_params && Object.keys(inspected.detected_params).length > 0) {
              detected = { ...detected, ...inspected.detected_params };
            }
            if (inspected.summary) summary = inspected.summary;
          }
        } catch {
          // Offline / test fallback uses client-side .nml parser
        }
        this.uploadedDataset = {
          filename: file.name,
          format: 'json',
          columns: Object.keys(detected),
          numericColumns: Object.keys(detected).filter((k) => typeof detected[k] === 'number'),
          rows: [detected as Record<string, number | string | null>],
          rowCount: Object.keys(detected).length,
          metadata: { source: 'ramses_nml' },
          summary,
        };
        this.syncUploadUi();
        this.setRunError(null);
        if (this.applyDetectedNmlParams(detected)) {
          await this.runSimulation();
        }
        this.opts.onNotify?.('Loaded RAMSES namelist', summary);
        return;
      }

      const ds = await parseUploadedToolkitFile(file);
      this.uploadedDataset = ds;
      this.syncUploadUi();
      this.setRunError(null);
      this.opts.onNotify?.('Loaded user dataset', ds.summary);
      if (this.lastResponse) this.drawPlot();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (st) st.textContent = `Upload error: ${msg}`;
      this.opts.onNotify?.('Upload failed', msg);
    }
  }

  private syncUploadUi(): void {
    const st = this.root?.querySelector<HTMLElement>('[data-slot="upload-status"]');
    const clr = this.root?.querySelector<HTMLButtonElement>('[data-action="clear-upload"]');
    if (st) st.textContent = this.uploadedDataset ? this.uploadedDataset.summary : 'No user dataset loaded';
    if (clr) clr.style.display = this.uploadedDataset ? 'inline-block' : 'none';
  }

  private async installManagedEnv(): Promise<void> {
    if (this.installBusy) return;
    this.installBusy = true;
    const btn = this.root?.querySelector<HTMLButtonElement>('[data-action="install-env"]');
    const pill = this.root?.querySelector<HTMLElement>('[data-role="bridge-status"]');
    if (btn) btn.disabled = true;
    const res = await triggerToolkitEnvInstall({
      envGroup: 'cgm',
      onProgress: (txt) => {
        if (pill) pill.textContent = `Installing cgm: ${txt.slice(0, 48)}`;
      },
    });
    this.installBusy = false;
    if (btn) btn.disabled = false;
    if (res.ok) {
      this.opts.onNotify?.('Managed cgm environment ready', 'yt and osyris installed for RAMSES');
      await this.fetchStatus(true);
    } else {
      this.setRunError(`Managed env install failed: ${res.error ?? 'Unknown error'}`);
      this.renderBridgeStatus();
    }
  }

  private resolveSelectedUpstreamReader(): 'osyris' | 'yt' | 'pymses' {
    const sel = this.root?.querySelector<HTMLSelectElement>('[data-role="upstream-reader"]')?.value;
    if (sel === 'osyris' || sel === 'yt' || sel === 'pymses') return sel;
    if (this.bridgeStatus?.osyris_available) return 'osyris';
    if (this.bridgeStatus?.yt_available) return 'yt';
    if (this.bridgeStatus?.pymses_available) return 'pymses';
    if (this.envReady) return 'osyris';
    return 'yt';
  }

  private async runUpstreamCheck(): Promise<void> {
    const moduleName = this.resolveSelectedUpstreamReader();
    const snapInput = this.root?.querySelector<HTMLInputElement>('[data-role="upstream-snapshot-path"]');
    const snapPath = snapInput?.value.trim() ?? '';
    const resultEl = this.root?.querySelector<HTMLElement>('[data-role="upstream-result"]');
    const pill = this.root?.querySelector<HTMLElement>('[data-role="bridge-status"]');

    this.upstreamAbort?.abort();
    const ctrl = new AbortController();
    this.upstreamAbort = ctrl;

    if (!snapPath) {
      if (pill) pill.textContent = `Probing upstream ${moduleName}...`;
      try {
        const resp = await fetch(`${API_BASE}/api/upstream/inspect?module=${encodeURIComponent(moduleName)}`, {
          signal: ctrl.signal,
        });
        const data = (await resp.json()) as {
          ok?: boolean;
          installed?: boolean;
          version?: string | null;
          error?: string;
        };
        if (!this.isOpenFlag || ctrl.signal.aborted) return;
        this.upstreamResult = data as Record<string, unknown>;
        this.activeEngineMode = 'analytical_preview';
        if (data.version) this.upstreamVersion = data.version;
        this.renderBridgeStatus();
        if (resp.ok && data.ok && data.installed) {
          const msg = `${moduleName}${data.version ? ` v${data.version}` : ''} verified; enter a RAMSES output_XXXXX or info_XXXXX.txt path to run real snapshot loading.`;
          if (resultEl) resultEl.textContent = msg;
          this.opts.onNotify?.(`Verified ${moduleName}${data.version ? ` v${data.version}` : ''}`, msg);
        } else {
          const msg = data.error ?? `Upstream ${moduleName} not installed; Analytical Preview active`;
          if (resultEl) resultEl.textContent = msg;
          this.setRunError(msg);
        }
      } catch (err) {
        if ((err as { name?: string } | null)?.name === 'AbortError') return;
        this.activeEngineMode = 'analytical_preview';
        this.renderBridgeStatus();
        this.setRunError(err instanceof Error ? err.message : 'Upstream check failed');
      }
      return;
    }

    // Real upstream execution via POST /api/upstream/run
    const noutMatch = snapPath.match(/(?:output|info)_(\d+)/i);
    const nout = noutMatch ? Math.max(1, Number.parseInt(noutMatch[1], 10)) : 1;
    const parentDir = snapPath.replace(/[\\/]+(?:output_\d+[\\/]*|info_\d+\.txt)$/i, '') || '.';
    const runBody =
      moduleName === 'yt'
        ? { module: 'yt', method: 'load', dataset_path: snapPath, kwargs: {} }
        : moduleName === 'osyris'
          ? { module: 'osyris', method: 'RamsesDataset', kwargs: { nout, path: parentDir } }
          : { module: 'pymses', method: 'RamsesOutput', kwargs: { output_path: parentDir, iout: nout } };

    if (pill) pill.textContent = `Running ${moduleName}.${runBody.method}...`;
    if (resultEl) resultEl.textContent = `Submitting ${moduleName}.${runBody.method} job...`;
    try {
      const startRes = await fetch(`${API_BASE}/api/upstream/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(runBody),
        signal: ctrl.signal,
      });
      const started = (await startRes.json()) as {
        job_id?: string;
        status?: string;
        result?: unknown;
        version?: string | null;
        error?: string;
      };
      if (!this.isOpenFlag || ctrl.signal.aborted) return;
      if (!startRes.ok) {
        throw new Error(started.error ?? `HTTP ${startRes.status}`);
      }

      let finalJob: {
        status?: string;
        result?: unknown;
        version?: string | null;
        error?: string;
      } = started;

      if (started.job_id && started.status !== 'succeeded' && started.status !== 'failed') {
        for (let attempt = 0; attempt < 40; attempt += 1) {
          if (ctrl.signal.aborted || !this.isOpenFlag) return;
          const pollRes = await fetch(
            `${API_BASE}/api/upstream/jobs/${encodeURIComponent(started.job_id)}`,
            { signal: ctrl.signal },
          );
          if (!pollRes.ok) break;
          const polled = (await pollRes.json()) as {
            status?: string;
            result?: unknown;
            version?: string | null;
            error?: string;
          };
          finalJob = polled;
          if (polled.status === 'succeeded' || polled.status === 'failed' || polled.status === 'cancelled') {
            break;
          }
          await new Promise((r) => setTimeout(r, 150));
        }
      }

      if (!this.isOpenFlag || ctrl.signal.aborted) return;
      if (finalJob.status === 'succeeded') {
        this.upstreamResult = finalJob as Record<string, unknown>;
        if (finalJob.version) this.upstreamVersion = finalJob.version;
        this.activeEngineMode = 'upstream';
        this.setRunError(null);
        this.renderBridgeStatus();
        const summary = `Executed ${moduleName}.${runBody.method} (${finalJob.version ? `v${finalJob.version}` : 'upstream'})`;
        if (resultEl) resultEl.textContent = summary;
        this.opts.onNotify?.('RAMSES Real Upstream Executed', summary);
      } else {
        this.activeEngineMode = 'analytical_preview';
        this.renderBridgeStatus();
        const errMsg = finalJob.error ?? `Upstream ${moduleName}.${runBody.method} failed`;
        if (resultEl) resultEl.textContent = errMsg;
        this.setRunError(errMsg);
      }
    } catch (err) {
      if ((err as { name?: string } | null)?.name === 'AbortError') return;
      this.activeEngineMode = 'analytical_preview';
      this.renderBridgeStatus();
      const errMsg = err instanceof Error ? err.message : 'Upstream execution failed';
      if (resultEl) resultEl.textContent = errMsg;
      this.setRunError(errMsg);
    }
  }

  private exportCsv(): void {
    if (!this.lastResponse) return;
    exportToolkitCsv(
      `ramses_${this.params.runName || 'amr'}_octree.csv`,
      ['level', 'dx_pc', 'dx_kpc', 'cell_count', 'oct_count', 'volume_fraction', 'mass_fraction', 'memory_mb', 'cfl_dt_kyr', 'subcycle_factor'],
      this.lastResponse.octree_levels.map((l) => [
        l.level,
        l.dx_pc,
        l.dx_kpc,
        l.cell_count,
        l.oct_count,
        l.volume_fraction,
        l.mass_fraction,
        l.memory_mb,
        l.cfl_dt_kyr,
        l.subcycle_factor,
      ]),
    );
    this.opts.onNotify?.('Exported RAMSES CSV', `${this.lastResponse.octree_levels.length} AMR levels`);
  }

  private exportJson(): void {
    if (!this.lastResponse) return;
    const prov = this.currentProvenance();
    exportToolkitJson(
      `ramses_${this.params.runName || 'amr'}.json`,
      {
        toolkit: 'ramses',
        engine_mode: prov.mode,
        engine_label: prov.badgeText,
        env_group: 'cgm',
        upstream_version: this.upstreamVersion ?? this.bridgeStatus?.osyris_version ?? this.bridgeStatus?.pymses_version ?? this.bridgeStatus?.yt_version ?? null,
        uploaded_file: this.uploadedDataset?.filename ?? null,
        uploaded_rows: this.uploadedDataset?.rowCount ?? 0,
      },
      this.params,
      {
        analytical_preview: this.lastResponse,
        upstream: this.upstreamResult,
      },
    );
    this.opts.onNotify?.('Exported RAMSES JSON', prov.badgeText);
  }

  private downloadCurrentExport(): void {
    const content = this.getCurrentExportText();
    if (!content) return;
    const filename =
      this.activeExportTab === 'nml'
        ? 'ramses.nml'
        : this.activeExportTab === 'pymses'
          ? 'run_pymses.py'
          : 'ramses_citations.bib';
    const note = this.uploadedDataset
      ? `# Uploaded user dataset: ${this.uploadedDataset.summary}\n`
      : '';
    exportToolkitScript(filename, this.activeExportTab === 'pymses' ? `${note}${content}` : content);
    this.opts.onNotify?.(`Downloaded ${filename}`);
  }

  private async fetchStatus(refresh = false): Promise<void> {
    this.statusAbort?.abort();
    const ctrl = new AbortController();
    this.statusAbort = ctrl;
    try {
      const statusUrl = `${API_BASE}/api/toolkits/ramses/status${refresh ? '?refresh=1' : ''}`;
      const [res, envReady] = await Promise.all([
        fetch(statusUrl, { signal: ctrl.signal }),
        probeToolkitEnvReady('cgm', { signal: ctrl.signal }),
      ]);
      if (ctrl.signal.aborted) return;
      this.envReady = envReady;
      if (res.ok) {
        this.bridgeStatus = (await res.json()) as RamsesBridgeStatus;
      }
      this.renderBridgeStatus();
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') return;
      this.renderBridgeStatus();
    }
  }

  private setColdLoading(active: boolean): void {
    if (!this.root) return;
    const plotSkel = this.root.querySelector<HTMLElement>('[data-role="plot-skeleton"]');
    if (plotSkel) {
      if (active) {
        plotSkel.hidden = false;
        plotSkel.innerHTML = renderSkeletonCardStack({
          label: 'Rendering RAMSES AMR diagnostic plot',
          cards: [
            { titleWidth: 42, lineWidths: [92, 84, 76] },
            { titleWidth: 34, lineWidths: [72], compact: true },
          ],
        });
      } else {
        plotSkel.hidden = true;
        plotSkel.innerHTML = '';
      }
    }
    const kpiEl = this.root.querySelector<HTMLElement>('[data-role="kpi"]');
    if (kpiEl) {
      if (active) {
        kpiEl.innerHTML = renderSkeletonCardStack({
          label: 'Computing RAMSES AMR summary metrics',
          className: 'ramses-kpi-skeleton',
          cards: [{ titleWidth: 48, lineWidths: [84, 66], compact: true }],
        });
      } else if (kpiEl.innerHTML.includes('cgs-skeleton-stack')) {
        kpiEl.innerHTML = '';
      }
    }
    const tbody = this.root.querySelector<HTMLElement>('[data-role="octree-table"]');
    if (tbody) {
      if (active) {
        tbody.innerHTML = `<tr><td colspan="6">${renderSkeletonLines({
          label: 'Loading RAMSES AMR octree levels',
          widths: [88, 76, 68, 60],
          compact: true,
        })}</td></tr>`;
      } else if (tbody.innerHTML.includes('cgs-skeleton-stack')) {
        tbody.innerHTML = '';
      }
    }
  }

  private async runSimulation(): Promise<void> {
    this.runAbort?.abort();
    const ctrl = new AbortController();
    this.runAbort = ctrl;
    const gen = ++this.runGen;
    if (!this.lastResponse) {
      this.setColdLoading(true);
    }

    const payload = {
      preset: this.params.preset,
      run_name: this.params.runName,
      cosmo_enabled: this.params.cosmoEnabled,
      box_len_mpc_h: this.params.boxLenMpcH,
      redshift: this.params.redshift,
      levelmin: Math.round(this.params.levelmin),
      levelmax: Math.round(this.params.levelmax),
      m_refine: this.params.mRefine,
      jeans_ncells: Math.round(this.params.jeansNcells),
      t_floor_k: this.params.tFloorK,
      gamma_poly: this.params.gammaPoly,
      n_star_cm3: this.params.nStarCm3,
      mach_number: this.params.machNumber,
      virial_alpha: this.params.virialAlpha,
      b_turb: this.params.bTurb,
      plasma_beta: this.params.plasmaBeta,
      eps_star_base: this.params.epsStarBase,
      rt_enabled: this.params.rtEnabled,
      mhd_enabled: this.params.mhdEnabled,
    };

    try {
      const res = await fetch(`${API_BASE}/api/toolkits/ramses/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: ctrl.signal,
      });
      if (!this.isOpenFlag || ctrl.signal.aborted || gen !== this.runGen) return;
      if (!res.ok) {
        let detail = `RAMSES simulation request failed (HTTP ${res.status})`;
        const rawText = await res.text().catch(() => '');
        if (!this.isOpenFlag || ctrl.signal.aborted || gen !== this.runGen) return;
        if (rawText.trim()) {
          try {
            const parsed = JSON.parse(rawText) as { error?: string; message?: string };
            detail = parsed.error ?? parsed.message ?? rawText.trim();
          } catch {
            detail = rawText.trim();
          }
        }
        this.setRunError(detail);
        this.opts.onNotify?.('RAMSES simulation error', detail);
        return;
      }
      const data = (await res.json()) as RamsesToolkitResponse;
      if (!this.isOpenFlag || ctrl.signal.aborted || gen !== this.runGen) return;
      this.setRunError(null);
      this.lastResponse = data;
      this.activeEngineMode =
        data.engine_mode === 'upstream' || data.upstream_executed
          ? 'upstream'
          : 'analytical_preview';
      this.renderBridgeStatus();
      this.renderAll();
    } catch (err) {
      if ((err as { name?: string } | null)?.name === 'AbortError') return;
      if (!this.isOpenFlag || ctrl.signal.aborted || gen !== this.runGen) return;
      const detail =
        err instanceof Error && err.message
          ? err.message
          : 'Unable to reach RAMSES AMR API endpoint.';
      this.setRunError(detail);
      this.opts.onNotify?.('RAMSES simulation error', detail);
    }
  }

  private setRunError(message: string | null): void {
    const el = this.root?.querySelector<HTMLElement>('[data-role="run-error"]');
    if (!el) return;
    if (!message) {
      el.hidden = true;
      el.textContent = '';
    } else {
      this.setColdLoading(false);
      el.hidden = false;
      el.textContent = message;
    }
  }

  private renderAll(): void {
    this.setColdLoading(false);
    this.renderKpis();
    this.renderOctreeTable();
    this.renderExportCode();
    this.drawPlot();
  }

  private renderKpis(): void {
    if (!this.root || !this.lastResponse) return;
    const el = this.root.querySelector<HTMLElement>('[data-role="kpi"]');
    if (!el) return;
    const s = this.lastResponse.summary;
    const trueloveLabel = s.truelove_satisfied ? 'Truelove PASS' : 'Under-resolved';
    el.innerHTML = `
      <div class="ramses-kpi">
        <div class="ramses-kpi-label">Finest Resolution dx<sub>min</sub></div>
        <div class="ramses-kpi-val">${escapeHtml(fmtResolutionPc(s.dx_min_pc))}</div>
        <div class="ramses-kpi-sub">Range 2<sup>${this.lastResponse.levelmax - this.lastResponse.levelmin}</sup> (L${this.lastResponse.levelmin} to L${this.lastResponse.levelmax})</div>
      </div>
      <div class="ramses-kpi">
        <div class="ramses-kpi-label">Truelove Jeans Min N<sub>J</sub></div>
        <div class="ramses-kpi-val">${escapeHtml(fmtFinite(s.min_jeans_cells, 2))} cells</div>
        <div class="ramses-kpi-sub">${escapeHtml(trueloveLabel)} (M<sub>J</sub> = ${fmtSciHtml(s.jeans_mass_at_nstar_msun)} M<sub>☉</sub>)</div>
      </div>
      <div class="ramses-kpi">
        <div class="ramses-kpi-label">Turbulent SFE &varepsilon;<sub>ff</sub></div>
        <div class="ramses-kpi-val">${escapeHtml(fmtFinite(s.eps_ff_eff * 100, 2))}%</div>
        <div class="ramses-kpi-sub">&sigma;<sub>s</sub> = ${escapeHtml(fmtFinite(s.sigma_s, 2))}, t<sub>dep</sub> = ${escapeHtml(fmtFinite(s.depletion_time_myr, 1))} Myr</div>
      </div>
      <div class="ramses-kpi">
        <div class="ramses-kpi-label">AMR Memory Footprint</div>
        <div class="ramses-kpi-val">${escapeHtml(fmtMemoryGb(s.total_memory_gb))}</div>
        <div class="ramses-kpi-sub">${fmtSciHtml(s.total_octs)} octs (peak L${s.peak_level})</div>
      </div>
    `;
  }

  private renderOctreeTable(): void {
    if (!this.root || !this.lastResponse) return;
    const tbody = this.root.querySelector<HTMLElement>('[data-role="octree-table"]');
    if (!tbody) return;
    tbody.innerHTML = this.lastResponse.octree_levels
      .map(
        (lvl) => `
        <tr>
          <td>L${lvl.level}</td>
          <td>${escapeHtml(fmtResolutionPc(lvl.dx_pc))}</td>
          <td>${fmtSciHtml(lvl.cell_count)}</td>
          <td>${escapeHtml(fmtFinite(lvl.volume_fraction * 100, 2))}%</td>
          <td>${escapeHtml(fmtFinite(lvl.mass_fraction * 100, 2))}%</td>
          <td>${escapeHtml(fmtFinite(lvl.cfl_dt_kyr, 2))}</td>
        </tr>`,
      )
      .join('');
  }

  private renderExportCode(): void {
    if (!this.root || !this.lastResponse) return;
    const pre = this.root.querySelector<HTMLElement>('[data-role="export-code"]');
    if (!pre) return;
    pre.textContent = this.getCurrentExportText();
  }

  private getCurrentExportText(): string {
    if (!this.lastResponse) return '';
    if (this.activeExportTab === 'nml') return this.lastResponse.ramses_nml;
    if (this.activeExportTab === 'pymses') return this.lastResponse.pymses_script;
    return this.lastResponse.bibtex;
  }

  private async copyCurrentExport(): Promise<void> {
    const text = this.getCurrentExportText();
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      this.opts.onNotify?.('Copied RAMSES export', this.activeExportTab);
    } catch {
      this.opts.onNotify?.('Clipboard unavailable', 'Select and copy manually');
    }
  }

  private getCanvasPalette(): {
    isLight: boolean;
    bg: string;
    grid: string;
    text: string;
    muted: string;
    bar: string;
    cyan: string;
    amber: string;
    emerald: string;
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
        grid: 'rgba(15, 23, 42, 0.14)',
        text: '#0f172a',
        muted: '#475569',
        bar: 'rgba(2, 132, 199, 0.55)',
        cyan: '#0284c7',
        amber: '#b45309',
        emerald: '#059669',
        danger: '#dc2626',
      };
    }
    return {
      isLight: false,
      bg: '#0a101b',
      grid: 'rgba(148, 163, 184, 0.16)',
      text: '#cbd5e1',
      muted: '#94a3b8',
      bar: 'rgba(56, 189, 248, 0.55)',
      cyan: '#38bdf8',
      amber: '#f59e0b',
      emerald: '#34d399',
      danger: '#f87171',
    };
  }

  private drawPlot(): void {
    if (!this.root || !this.lastResponse || this.activePlotTab === 'lab') return;
    const canvas = this.root.querySelector<HTMLCanvasElement>('.ramses-canvas');
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(320, Math.floor(rect.width));
    const h = Math.max(200, Math.floor(rect.height));
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.floor(w * dpr);
    canvas.height = Math.floor(h * dpr);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const pal = this.getCanvasPalette();
    ctx.fillStyle = pal.bg;
    ctx.fillRect(0, 0, w, h);

    if (this.activePlotTab === 'octree') {
      this.drawOctreeChart(ctx, w, h, this.lastResponse.octree_levels);
    } else if (this.activePlotTab === 'jeans') {
      this.drawJeansChart(ctx, w, h, this.lastResponse.jeans_curve);
    } else {
      this.drawMachPdfChart(ctx, w, h, this.lastResponse.mach_pdf, this.lastResponse.summary);
    }
  }

  private drawOctreeChart(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    levels: RamsesOctreeLevel[],
  ): void {
    if (levels.length === 0) return;
    const pal = this.getCanvasPalette();
    const pad = { l: 58, r: 58, t: 26, b: 42 };
    const pw = w - pad.l - pad.r;
    const ph = h - pad.t - pad.b;

    const maxLogCells = Math.max(...levels.map((l) => Math.log10(Math.max(1, l.cell_count))), 2);
    const minLogCells = 0;
    const maxMass = Math.max(...levels.map((l) => l.mass_fraction), 0.05);

    // Gridlines & left-Y / right-Y numeric ticks
    ctx.strokeStyle = pal.grid;
    ctx.lineWidth = 1;
    ctx.font = `10px ${UI_MONO}`;
    for (let i = 0; i <= 4; i++) {
      const frac = 1 - i / 4;
      const y = pad.t + (ph * i) / 4;
      ctx.beginPath();
      ctx.moveTo(pad.l, y);
      ctx.lineTo(w - pad.r, y);
      ctx.stroke();

      const logVal = minLogCells + (maxLogCells - minLogCells) * frac;
      ctx.fillStyle = pal.muted;
      ctx.textAlign = 'right';
      ctx.fillText(logVal.toFixed(1), pad.l - 6, y + 3);

      const massPctVal = (maxMass / 0.9) * frac * 100;
      ctx.fillStyle = pal.amber;
      ctx.textAlign = 'left';
      ctx.fillText(`${massPctVal.toFixed(0)}%`, w - pad.r + 6, y + 3);
    }

    // Bars for log10(cell_count)
    const barW = Math.max(8, (pw / levels.length) * 0.56);
    levels.forEach((lvl, idx) => {
      const cx = pad.l + ((idx + 0.5) / levels.length) * pw;
      const logN = Math.log10(Math.max(1, lvl.cell_count));
      const barH = ((logN - minLogCells) / (maxLogCells - minLogCells)) * ph;
      ctx.fillStyle = pal.bar;
      ctx.fillRect(cx - barW / 2, pad.t + ph - barH, barW, barH);

      ctx.fillStyle = pal.muted;
      ctx.font = `11px ${UI_MONO}`;
      ctx.textAlign = 'center';
      ctx.fillText(`L${lvl.level}`, cx, pad.t + ph + 15);
    });

    // Mass fraction overlay curve
    ctx.strokeStyle = pal.amber;
    ctx.lineWidth = 2;
    ctx.beginPath();
    levels.forEach((lvl, idx) => {
      const cx = pad.l + ((idx + 0.5) / levels.length) * pw;
      const y = pad.t + ph - (lvl.mass_fraction / maxMass) * ph * 0.9;
      if (idx === 0) ctx.moveTo(cx, y);
      else ctx.lineTo(cx, y);
    });
    ctx.stroke();

    // Axis titles & legend
    ctx.save();
    ctx.translate(14, pad.t + ph / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.fillStyle = pal.muted;
    ctx.font = `11px ${UI_SANS}`;
    ctx.textAlign = 'center';
    ctx.fillText('log₁₀(AMR Cells)', 0, 0);
    ctx.restore();

    ctx.save();
    ctx.translate(w - 12, pad.t + ph / 2);
    ctx.rotate(Math.PI / 2);
    ctx.fillStyle = pal.amber;
    ctx.font = `11px ${UI_SANS}`;
    ctx.textAlign = 'center';
    ctx.fillText('Mass Fraction fM', 0, 0);
    ctx.restore();

    ctx.fillStyle = pal.muted;
    ctx.font = `11px ${UI_SANS}`;
    ctx.textAlign = 'center';
    ctx.fillText('AMR Refinement Level', pad.l + pw / 2, h - 6);

    ctx.fillStyle = pal.text;
    ctx.font = `11px ${UI_SANS}`;
    ctx.textAlign = 'left';
    ctx.fillText('Blue bars: log₁₀(AMR Cells), Amber line: Mass Fraction fM(L)', pad.l, 15);

    if (this.uploadedDataset && this.uploadedDataset.rows.length > 0 && levels.length > 0) {
      const pairs = extractNumericPairs(
        this.uploadedDataset,
        ['level', 'l', 'amr_level'],
        ['cell_count', 'cells', 'log10_cells', 'n_cells'],
      );
      if (pairs) {
        const minL = levels[0].level;
        const maxL = levels[levels.length - 1].level;
        ctx.fillStyle = pal.emerald;
        for (let i = 0; i < pairs.xs.length; i += 1) {
          const lv = pairs.xs[i];
          if (lv < minL || lv > maxL) continue;
          const rawVal = pairs.ys[i];
          const logN = !pairs.yCol.toLowerCase().includes('log') && rawVal > 0 ? Math.log10(rawVal) : rawVal;
          const cx = pad.l + (((lv - minL) + 0.5) / Math.max(1, levels.length)) * pw;
          const cy = pad.t + ph - ((logN - minLogCells) / (maxLogCells - minLogCells)) * ph;
          ctx.beginPath();
          ctx.arc(cx, Math.max(pad.t, Math.min(pad.t + ph, cy)), 4, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
  }

  private drawJeansChart(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    curve: RamsesJeansPoint[],
  ): void {
    if (curve.length < 2) return;
    const pal = this.getCanvasPalette();
    const pad = { l: 58, r: 22, t: 26, b: 42 };
    const pw = w - pad.l - pad.r;
    const ph = h - pad.t - pad.b;

    const xMin = -5;
    const xMax = 5;
    const yMin = 0.5;
    const yMax = 7.0;
    const mapX = (x: number) => pad.l + ((x - xMin) / (xMax - xMin)) * pw;
    const mapY = (logT: number) =>
      pad.t + ph - ((Math.min(yMax, Math.max(yMin, logT)) - yMin) / (yMax - yMin)) * ph;

    // Gridlines and numeric X / Y axis ticks
    ctx.strokeStyle = pal.grid;
    ctx.lineWidth = 1;
    ctx.font = `10px ${UI_MONO}`;
    for (const logT of [1, 2, 3, 4, 5, 6, 7]) {
      const y = mapY(logT);
      ctx.beginPath();
      ctx.moveTo(pad.l, y);
      ctx.lineTo(w - pad.r, y);
      ctx.stroke();
      ctx.fillStyle = pal.muted;
      ctx.textAlign = 'right';
      ctx.fillText(logT.toFixed(1), pad.l - 6, y + 3);
    }
    for (const xTick of [-4, -2, 0, 2, 4]) {
      const x = mapX(xTick);
      ctx.beginPath();
      ctx.moveTo(x, pad.t);
      ctx.lineTo(x, pad.t + ph);
      ctx.stroke();
      ctx.fillStyle = pal.muted;
      ctx.textAlign = 'center';
      ctx.fillText(String(xTick), x, pad.t + ph + 14);
    }

    // Truelove under-resolved shaded zone below T_truelove
    ctx.fillStyle = 'rgba(239, 68, 68, 0.14)';
    ctx.beginPath();
    ctx.moveTo(mapX(curve[0].log10_nh), pad.t + ph);
    for (const pt of curve) {
      ctx.lineTo(mapX(pt.log10_nh), mapY(Math.log10(Math.max(1, pt.t_truelove_k))));
    }
    ctx.lineTo(mapX(curve[curve.length - 1].log10_nh), pad.t + ph);
    ctx.closePath();
    ctx.fill();

    const drawSeries = (getter: (p: RamsesJeansPoint) => number, color: string, dash: number[] = []) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = 2;
      ctx.setLineDash(dash);
      ctx.beginPath();
      curve.forEach((pt, idx) => {
        const x = mapX(pt.log10_nh);
        const y = mapY(Math.log10(Math.max(1, getter(pt))));
        if (idx === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();
      ctx.setLineDash([]);
    };

    drawSeries((p) => p.t_truelove_k, pal.danger, [5, 4]);
    drawSeries((p) => p.t_poly_k, pal.amber, [3, 3]);
    drawSeries((p) => p.t_eff_k, pal.cyan);

    if (this.uploadedDataset && this.uploadedDataset.rows.length > 0) {
      const pairs = extractNumericPairs(
        this.uploadedDataset,
        ['log10_nh', 'log_nh', 'nh', 'n_h'],
        ['t_eff_k', 't_eff', 'temp_k', 'temperature', 't_k', 'log10_t'],
      );
      if (pairs) {
        ctx.fillStyle = pal.emerald;
        for (let i = 0; i < pairs.xs.length; i += 1) {
          const rawX = pairs.xs[i];
          const logN = !pairs.xCol.toLowerCase().includes('log') && rawX > 0 ? Math.log10(rawX) : rawX;
          const rawY = pairs.ys[i];
          const logT = !pairs.yCol.toLowerCase().includes('log') && rawY > 0 ? Math.log10(rawY) : rawY;
          if (logN < xMin || logN > xMax) continue;
          ctx.beginPath();
          ctx.arc(mapX(logN), mapY(logT), 3.5, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }

    ctx.save();
    ctx.translate(14, pad.t + ph / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.fillStyle = pal.muted;
    ctx.font = `11px ${UI_SANS}`;
    ctx.textAlign = 'center';
    ctx.fillText('log₁₀(T / K)', 0, 0);
    ctx.restore();

    ctx.fillStyle = pal.muted;
    ctx.font = `11px ${UI_SANS}`;
    ctx.textAlign = 'center';
    ctx.fillText('log₁₀(nH / cm⁻³)', pad.l + pw / 2, h - 6);
    ctx.textAlign = 'left';
    ctx.fillStyle = pal.text;
    ctx.fillText('Cyan: Effective T, Amber: Polytropic Floor, Red dashed: Truelove Limit', pad.l, 15);
  }

  private drawMachPdfChart(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    pdf: RamsesMachPdfPoint[],
    summary: RamsesSummary,
  ): void {
    if (pdf.length < 2) return;
    const pal = this.getCanvasPalette();
    const pad = { l: 58, r: 22, t: 26, b: 42 };
    const pw = w - pad.l - pad.r;
    const ph = h - pad.t - pad.b;

    const sMin = pdf[0].s;
    const sMax = pdf[pdf.length - 1].s;
    const pMax = Math.max(...pdf.map((p) => Math.max(p.p_vol, p.p_mass)), 0.05);
    const mapX = (s: number) => pad.l + ((s - sMin) / Math.max(1e-6, sMax - sMin)) * pw;
    const mapY = (p: number) => pad.t + ph - (p / pMax) * ph * 0.92;

    // Gridlines and numeric X / Y axis ticks
    ctx.strokeStyle = pal.grid;
    ctx.lineWidth = 1;
    ctx.font = `10px ${UI_MONO}`;
    for (let i = 0; i <= 4; i++) {
      const frac = 1 - i / 4;
      const pVal = (pMax / 0.92) * frac;
      const y = pad.t + (ph * i) / 4;
      ctx.beginPath();
      ctx.moveTo(pad.l, y);
      ctx.lineTo(w - pad.r, y);
      ctx.stroke();
      ctx.fillStyle = pal.muted;
      ctx.textAlign = 'right';
      ctx.fillText(pVal.toFixed(2), pad.l - 6, y + 3);
    }
    for (let i = 0; i <= 4; i++) {
      const sTick = sMin + ((sMax - sMin) * i) / 4;
      const x = mapX(sTick);
      ctx.beginPath();
      ctx.moveTo(x, pad.t);
      ctx.lineTo(x, pad.t + ph);
      ctx.stroke();
      ctx.fillStyle = pal.muted;
      ctx.textAlign = 'center';
      ctx.fillText(sTick.toFixed(1), x, pad.t + ph + 14);
    }

    // Shaded star-forming dense tail above s_crit
    ctx.fillStyle = 'rgba(16, 185, 129, 0.22)';
    ctx.beginPath();
    let started = false;
    for (const pt of pdf) {
      if (!pt.above_crit) continue;
      const x = mapX(pt.s);
      if (!started) {
        ctx.moveTo(x, pad.t + ph);
        started = true;
      }
      ctx.lineTo(x, mapY(pt.p_mass));
    }
    if (started) {
      ctx.lineTo(mapX(pdf[pdf.length - 1].s), pad.t + ph);
      ctx.closePath();
      ctx.fill();
    }

    // Volume PDF
    ctx.strokeStyle = pal.cyan;
    ctx.lineWidth = 2;
    ctx.beginPath();
    pdf.forEach((pt, idx) => {
      const x = mapX(pt.s);
      const y = mapY(pt.p_vol);
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    // Mass PDF
    ctx.strokeStyle = pal.emerald;
    ctx.lineWidth = 2;
    ctx.beginPath();
    pdf.forEach((pt, idx) => {
      const x = mapX(pt.s);
      const y = mapY(pt.p_mass);
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    // Vertical s_crit line
    if (summary.s_crit >= sMin && summary.s_crit <= sMax) {
      const xc = mapX(summary.s_crit);
      ctx.strokeStyle = pal.amber;
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      ctx.moveTo(xc, pad.t);
      ctx.lineTo(xc, pad.t + ph);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    if (this.uploadedDataset && this.uploadedDataset.rows.length > 0) {
      const pairs = extractNumericPairs(
        this.uploadedDataset,
        ['s', 'log_overdensity', 'log10_rho_ratio'],
        ['p_vol', 'p_mass', 'pdf', 'probability'],
      );
      if (pairs) {
        ctx.fillStyle = pal.cyan;
        for (let i = 0; i < pairs.xs.length; i += 1) {
          const sVal = pairs.xCol.toLowerCase().includes('log10')
            ? pairs.xs[i] * Math.LN10
            : pairs.xs[i];
          const pVal = pairs.ys[i];
          if (sVal < sMin || sVal > sMax || pVal < 0) continue;
          ctx.beginPath();
          ctx.arc(mapX(sVal), Math.max(pad.t, Math.min(pad.t + ph, mapY(pVal))), 3.5, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }

    ctx.save();
    ctx.translate(14, pad.t + ph / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.fillStyle = pal.muted;
    ctx.font = `11px ${UI_SANS}`;
    ctx.textAlign = 'center';
    ctx.fillText('PDF p(s)', 0, 0);
    ctx.restore();

    ctx.fillStyle = pal.muted;
    ctx.font = `11px ${UI_SANS}`;
    ctx.textAlign = 'center';
    ctx.fillText('Log Overdensity s = ln(ρ / ρ₀)', pad.l + pw / 2, h - 6);
    ctx.textAlign = 'left';
    ctx.fillStyle = pal.text;
    drawMathText(ctx, 'Cyan: Volume PDF p_{V}(s), Green: Mass PDF p_{M}(s), Amber: s_{crit}', pad.l, 15, {
      color: pal.text,
      align: 'left',
    });
  }
}
