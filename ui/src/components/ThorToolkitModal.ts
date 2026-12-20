import { triggerBlobDownload } from '../lib/exportUtils';
import { consumeEscapeEvent } from '../lib/modalOverlayGuard';
import { API_BASE } from '../api/client';
import { workspaceRouter } from '../state/workspaceRouter';
import { observeElementResize, prepareHiDpiCanvas } from '../utils/canvasHiDpi';
import { drawMathText, escapeHtml, formatSciUnicode } from '../utils/mathFormat';
import { UI_MONO } from '../utils/typography';
import { uisfx } from '../utils/uisfx';
import { getToolkitGlassIcon } from '../icons/toolkitGlassIcons';

import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { bindRovingTablist, syncRovingTablistState } from '../lib/rovingTablist';
import { LabView } from './LabView';
import { renderSkeletonCardStack, renderSkeletonLines } from '../lib/skeletonMarkup';
import {
  TOOLKIT_UPLOAD_ACCEPT,
  exportToolkitJson,
  extractNumericPairs,
  formatEngineProvenance,
  parseUploadedToolkitFile,
  triggerToolkitEnvInstall,
  type EngineProvenanceMode,
  type UploadedToolkitDataset,
} from '../lib/toolkitRealTools';
export type ThorResonantLine = 'lya' | 'mgii' | 'civ';
export type ThorVelocityProfile = 'constant_shell' | 'linear_hubble' | 'beta_wind';

export interface ThorToolkitRequest {
  preset_id: string;
  line: ThorResonantLine;
  log10_column_density_cm2: number;
  temperature_k: number;
  v_turb_kms: number;
  v_exp_kms: number;
  velocity_profile: ThorVelocityProfile;
  tau_dust: number;
  dust_albedo: number;
  r_inner_kpc: number;
  r_outer_kpc: number;
  density_slope: number;
  intrinsic_fwhm_kms: number;
  redshift: number;
  log10_luminosity_erg_s: number;
  n_voronoi_cells: number;
  n_photons: number;
  core_skipping: boolean;
  x_crit_override: number | null;
  seed: number;
}

export interface ThorSpectrumBin {
  velocity_kms: number;
  wavelength_a: number;
  flux_normalized: number;
  flux_intrinsic_normalized: number;
  photon_count: number;
}

export interface ThorSbBin {
  r_proj_kpc: number;
  r_over_rvir: number;
  sb_cgs: number;
  log10_sb: number;
  sb_normalized: number;
  escaped_photons: number;
  mean_scatterings: number;
}

export interface ThorVoronoiRadialBin {
  r_kpc: number;
  n_cells: number;
  mean_cell_radius_kpc: number;
  n_ion_cm3: number;
  v_rad_kms: number;
  tau_cell_line_center: number;
}

export interface ThorDiagnostics {
  f_esc: number;
  f_dust_absorbed: number;
  f_truncated: number;
  f_direct_escape: number;
  photons_launched: number;
  photons_escaped: number;
  photons_dust_absorbed: number;
  photons_truncated: number;
  mean_scatterings: number;
  median_scatterings: number;
  max_scatterings: number;
  total_skipped_core_events: number;
  core_skipping_speedup: number;
  blue_peak_v_kms: number;
  red_peak_v_kms: number;
  peak_separation_kms: number;
  blue_to_red_flux_ratio: number;
  asymmetry_index: number;
  doublet_ratio_blue_red: number | null;
  tau_0_line_center: number;
  voigt_a: number;
  doppler_b_kms: number;
  x_crit_used: number;
  sb_scale_length_kpc: number;
  mean_voronoi_cells_traversed: number;
  mean_voronoi_cell_radius_kpc: number;
  runtime_ms: number;
}

export interface ThorPreset {
  id: string;
  name: string;
  summary: string;
  request: ThorToolkitRequest;
}

export interface ThorBridgeStatus {
  toolkit_id: string;
  native_available: boolean;
  native_engine: string;
  thor_binary_available: boolean;
  python_bridge_available: boolean;
  python_packages: string[];
  install_command: string;
  probe_note: string;
}

export interface ThorToolkitResult {
  toolkit_id: string;
  engine_used: string;
  preset_id: string;
  line: ThorResonantLine;
  line_display_name: string;
  rest_wavelength_a: number;
  secondary_wavelength_a: number | null;
  request: ThorToolkitRequest;
  diagnostics: ThorDiagnostics;
  spectrum: ThorSpectrumBin[];
  sb_profile: ThorSbBin[];
  voronoi_radial_profile: ThorVoronoiRadialBin[];
  presets: ThorPreset[];
  run_thor_py: string;
  bibtex: string;
}

export interface ThorToolkitModalOptions {
  onNotify?: (msg: string, sub?: string) => void;
  onPopOut?: () => void;
}

export const THOR_DEFAULT_REQUEST: ThorToolkitRequest = {
  preset_id: 'lya_outflow_shell',
  line: 'lya',
  log10_column_density_cm2: 20.0,
  temperature_k: 10000,
  v_turb_kms: 15,
  v_exp_kms: 150,
  velocity_profile: 'constant_shell',
  tau_dust: 0.25,
  dust_albedo: 0.32,
  r_inner_kpc: 5,
  r_outer_kpc: 100,
  density_slope: 1.5,
  intrinsic_fwhm_kms: 120,
  redshift: 2.0,
  log10_luminosity_erg_s: 42.5,
  n_voronoi_cells: 256,
  n_photons: 2500,
  core_skipping: true,
  x_crit_override: null,
  seed: 42,
};

export const THOR_PRESET_LABELS: ReadonlyArray<{ id: string; label: string; line: ThorResonantLine }> = [
  { id: 'lya_outflow_shell', label: 'Ly-α Outflow Shell', line: 'lya' },
  { id: 'lya_infalling_halo', label: 'Ly-α Infalling Halo', line: 'lya' },
  { id: 'lya_static_neufeld', label: 'Static Neufeld Halo', line: 'lya' },
  { id: 'mgii_galactic_wind', label: 'Mg II Wind Doublet', line: 'mgii' },
  { id: 'civ_highz_cgm', label: 'C IV High-z CGM', line: 'civ' },
];

export function buildThorCsv(result: ThorToolkitResult): string {
  const lines: string[] = [
    '# THOR Voronoi Monte Carlo Radiative Transfer Spectrum & Surface Brightness Export',
    `# preset=${result.preset_id}, line=${result.line}, f_esc=${result.diagnostics.f_esc.toFixed(4)}, mean_scatterings=${result.diagnostics.mean_scatterings.toFixed(2)}`,
    'section,x_value,y_primary,y_secondary,count',
  ];
  for (const bin of result.spectrum) {
    lines.push(
      `spectrum,${bin.velocity_kms.toFixed(3)},${bin.flux_normalized.toFixed(6)},${bin.flux_intrinsic_normalized.toFixed(6)},${bin.photon_count}`,
    );
  }
  for (const sb of result.sb_profile) {
    lines.push(
      `sb_profile,${sb.r_proj_kpc.toFixed(3)},${sb.sb_cgs.toExponential(6)},${sb.mean_scatterings.toFixed(3)},${sb.escaped_photons}`,
    );
  }
  return `${lines.join('\n')}\n`;
}

export class ThorToolkitModal {
  public readonly el: HTMLDivElement;
  private focusTrap: ModalFocusTrap | null = null;
  private readonly opts: ThorToolkitModalOptions;
  private isOpen = false;
  private isPopout = false;
  private req: ThorToolkitRequest = { ...THOR_DEFAULT_REQUEST };
  private status: ThorBridgeStatus | null = null;
  private rtUpstreamAvailable = false;
  private rtUpstreamVersion: string | null = null;
  private activeEngineMode: EngineProvenanceMode = 'analytical_preview';
  private upstreamResult: Record<string, unknown> | null = null;
  private uploadedDataset: UploadedToolkitDataset | null = null;
  private uploadedSpectrumOverlay: { xs: number[]; ys: number[] } | null = null;
  private installBusy = false;
  private result: ThorToolkitResult | null = null;
  private presets: ThorPreset[] = [];
  private runAbortController: AbortController | null = null;
  private statusAbortController: AbortController | null = null;
  private upstreamAbortController: AbortController | null = null;
  private errorMsg: string | null = null;
  private activeDiagTab: 'summary' | 'voronoi' | 'script' | 'lab' = 'summary';
  private labView: LabView | null = null;
  private resizeObservers: ResizeObserver[] = [];
  private keydownHandler: ((e: KeyboardEvent) => void) | null = null;
  private themeObserver: MutationObserver | null = null;
  private tablistCleanup: (() => void) | null = null;
  private previouslyFocused: HTMLElement | null = null;

  constructor(opts: ThorToolkitModalOptions = {}) {
    this.opts = opts;
    this.el = document.createElement('div');
    this.mount();
  }

  public open(options?: { popout?: boolean; presetId?: string | null }): void {
    this.isPopout = Boolean(options?.popout);
    const active = document.activeElement;
    this.previouslyFocused =
      active instanceof HTMLElement && active !== document.body && active !== document.documentElement
        ? active
        : null;
    this.el.hidden = false;
    this.el.setAttribute('aria-hidden', 'false');
    this.el.classList.toggle('thor-modal-popout', this.isPopout);
    (this.focusTrap ??= new ModalFocusTrap(this.el)).activate();
    this.isOpen = true;
    uisfx.play('popover-open');
    const closeBtn = this.el.querySelector<HTMLElement>('[data-thor-close]');
    closeBtn?.focus();
    void this.fetchStatus();
    if (options?.presetId) {
      this.applyPreset(options.presetId);
    } else {
      this.syncInputsToDom();
      void this.runSimulation();
    }
    if (this.activeDiagTab === 'lab') {
      this.setDiagTab('lab');
    }
  }

  public isModalOpen(): boolean {
    return this.isOpen;
  }

  public close(opts?: { silent?: boolean }): void {
    this.disposeLabView();
    this.runAbortController?.abort();
    this.runAbortController = null;
    this.statusAbortController?.abort();
    this.statusAbortController = null;
    this.upstreamAbortController?.abort();
    this.upstreamAbortController = null;
    if (!this.isOpen) {
      this.focusTrap?.deactivate({ restoreFocus: false });
      return;
    }
    this.el.hidden = true;
    this.el.setAttribute('aria-hidden', 'true');
    this.isOpen = false;
    this.focusTrap?.deactivate({ restoreFocus: !opts?.silent });
    if (!opts?.silent) uisfx.play('popover-close');
    const prev = this.previouslyFocused;
    this.previouslyFocused = null;
    if (
      !opts?.silent &&
      prev &&
      prev !== document.body &&
      prev !== document.documentElement &&
      document.contains(prev) &&
      document.activeElement !== prev
    ) {
      prev.focus();
    }
  }

  public destroy(): void {
    this.focusTrap?.destroy();
    this.disposeLabView();
    this.tablistCleanup?.();
    this.tablistCleanup = null;
    this.runAbortController?.abort();
    this.runAbortController = null;
    this.statusAbortController?.abort();
    this.statusAbortController = null;
    this.upstreamAbortController?.abort();
    this.upstreamAbortController = null;
    for (const ro of this.resizeObservers) {
      ro.disconnect();
    }
    this.resizeObservers = [];
    if (this.keydownHandler) {
      window.removeEventListener('keydown', this.keydownHandler);
      this.keydownHandler = null;
    }
    if (this.themeObserver) {
      this.themeObserver.disconnect();
      this.themeObserver = null;
    }
    this.el.remove();
    this.isOpen = false;
  }

  private injectStyles(): void {
    if (document.getElementById('thor-toolkit-modal-styles')) return;
    const style = document.createElement('style');
    style.id = 'thor-toolkit-modal-styles';
    style.textContent = `
      .thor-overlay {
        position: fixed;
        inset: 0;
        z-index: var(--z-modal, 1200);
        background: rgba(6, 10, 20, 0.78);
        backdrop-filter: blur(8px);
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 18px;
        box-sizing: border-box;
      }
      .thor-overlay[hidden] { display: none; }
      .thor-overlay.thor-modal-popout {
        padding: 0;
        background: var(--bg-primary, #0b1120);
      }
      .thor-shell {
        width: min(1320px, 96vw);
        max-height: 92vh;
        display: flex;
        flex-direction: column;
        background: var(--panel-bg, #0f172a);
        color: var(--text-primary, #f1f5f9);
        border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.25));
        border-radius: 14px;
        box-shadow: 0 24px 64px rgba(0, 0, 0, 0.55);
        overflow: hidden;
      }
      .thor-modal-popout .thor-shell {
        width: 100vw;
        max-height: var(--vh, 100vh);
        height: var(--vh, 100vh);
        border-radius: 0;
        border: none;
      }
      .thor-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        padding: 14px 18px;
        border-bottom: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.22));
        background: var(--panel-header-bg, rgba(15, 23, 42, 0.92));
      }
      .thor-title-group {
        display: flex;
        flex-direction: column;
        gap: 2px;
      }
      .thor-title {
        margin: 0;
        font-size: 16px;
        font-weight: 700;
        letter-spacing: 0.01em;
        color: var(--text-primary, #f8fafc);
      }
      .thor-subtitle {
        margin: 0;
        font-size: 12px;
        color: var(--text-secondary, #cbd5e1);
      }
      .thor-header-actions {
        display: flex;
        align-items: center;
        gap: 8px;
        flex-wrap: wrap;
      }
      .thor-badge {
        font-size: 11px;
        font-weight: 600;
        padding: 4px 10px;
        border-radius: 999px;
        border: 1px solid rgba(56, 189, 248, 0.45);
        background: rgba(14, 116, 144, 0.28);
        color: #e0f2fe;
      }
      [data-theme="light"] .thor-badge {
        background: #e0f2fe;
        border-color: #0284c7;
        color: #0c4a6e;
      }
      .thor-btn {
        appearance: none;
        border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.32));
        background: var(--btn-bg, rgba(30, 41, 59, 0.85));
        color: var(--text-primary, #f1f5f9);
        border-radius: 8px;
        padding: 6px 11px;
        min-height: 24px;
        min-width: 24px;
        font-size: 12px;
        font-weight: 600;
        cursor: pointer;
        transition: background 140ms ease, border-color 140ms ease;
      }
      .thor-btn:hover {
        border-color: #38bdf8;
        background: rgba(14, 165, 233, 0.18);
      }
      .thor-btn-primary {
        background: #0369a1;
        border-color: #38bdf8;
        color: #ffffff;
      }
      .thor-btn-primary:hover {
        background: #075985;
      }
      .thor-btn:disabled {
        opacity: 0.55;
        cursor: not-allowed;
      }
      .thor-body {
        display: grid;
        grid-template-columns: 320px minmax(0, 1fr);
        gap: 0;
        flex: 1;
        min-height: 0;
        overflow: hidden;
      }
      .thor-body.thor-body-lab {
        grid-template-columns: 1fr;
      }
      .thor-body.thor-body-lab .thor-sidebar,
      .thor-body.thor-body-lab .thor-kpi-grid,
      .thor-body.thor-body-lab .thor-canvas-grid {
        display: none;
      }
      @media (max-width: 960px) {
        .thor-body {
          grid-template-columns: 1fr;
          overflow-y: auto;
        }
      }
      .thor-sidebar {
        padding: 14px 16px;
        border-right: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.2));
        overflow-y: auto;
        display: flex;
        flex-direction: column;
        gap: 12px;
      }
      .thor-presets {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
      }
      .thor-preset-btn {
        font-size: 11px;
        padding: 5px 9px;
        min-height: 24px;
        border-radius: 999px;
        border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.3));
        background: transparent;
        color: var(--text-primary, #e2e8f0);
        cursor: pointer;
      }
      .thor-preset-btn.active {
        background: #0369a1;
        border-color: #38bdf8;
        color: #ffffff;
      }
      .thor-field {
        display: flex;
        flex-direction: column;
        gap: 4px;
      }
      .thor-field-row {
        display: flex;
        justify-content: space-between;
        align-items: center;
        font-size: 12px;
        color: var(--text-secondary, #cbd5e1);
      }
      .thor-field-val {
        font-family: var(--font-mono);
        font-size: 12px;
        font-weight: 600;
        color: var(--text-primary, #f8fafc);
      }
      .thor-input, .thor-select {
        width: 100%;
        box-sizing: border-box;
        padding: 6px 8px;
        border-radius: 7px;
        border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.3));
        background: var(--input-bg, #0b1222);
        color: var(--text-primary, #f8fafc);
        font-size: 12px;
      }
      .thor-range {
        width: 100%;
        accent-color: #38bdf8;
      }
      .thor-checkbox-row {
        display: flex;
        align-items: center;
        gap: 8px;
        font-size: 12px;
        color: var(--text-primary, #f1f5f9);
      }
      .thor-main {
        padding: 14px 16px;
        overflow-y: auto;
        display: flex;
        flex-direction: column;
        gap: 14px;
      }
      .thor-kpi-grid {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(135px, 1fr));
        gap: 10px;
      }
      .thor-kpi-card {
        padding: 10px 12px;
        border-radius: 10px;
        border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.22));
        background: var(--card-bg, rgba(30, 41, 59, 0.55));
      }
      .thor-kpi-label {
        font-size: 11px;
        color: var(--text-secondary, #cbd5e1);
        margin-bottom: 3px;
      }
      .thor-kpi-value {
        font-size: 16px;
        font-weight: 700;
        font-family: var(--font-mono);
        color: var(--text-primary, #f8fafc);
      }
      .thor-canvas-grid {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: 12px;
      }
      @media (max-width: 1080px) {
        .thor-canvas-grid {
          grid-template-columns: 1fr;
        }
      }
      .thor-panel {
        border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.22));
        border-radius: 10px;
        background: var(--card-bg, rgba(15, 23, 42, 0.72));
        padding: 10px 12px;
        display: flex;
        flex-direction: column;
        gap: 8px;
      }
      .thor-panel-title {
        margin: 0;
        font-size: 13px;
        font-weight: 700;
        color: var(--text-primary, #f8fafc);
      }
      .thor-canvas-wrap {
        position: relative;
        width: 100%;
        height: 260px;
      }
      .thor-canvas-wrap canvas {
        width: 100%;
        height: 100%;
        display: block;
      }
      .thor-tabs {
        display: flex;
        gap: 6px;
        border-bottom: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.2));
        padding-bottom: 8px;
      }
      .thor-tab {
        font-size: 12px;
        font-weight: 600;
        padding: 5px 10px;
        min-height: 24px;
        min-width: 24px;
        border-radius: 7px;
        border: 1px solid transparent;
        background: transparent;
        color: var(--text-secondary, #cbd5e1);
        cursor: pointer;
      }
      .thor-tab.active {
        border-color: #38bdf8;
        background: rgba(2, 132, 199, 0.2);
        color: var(--text-primary, #f8fafc);
      }
      .thor-table {
        width: 100%;
        border-collapse: collapse;
        font-size: 12px;
        font-family: var(--font-mono);
      }
      .thor-table th, .thor-table td {
        text-align: left;
        padding: 6px 8px;
        border-bottom: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.16));
      }
      .thor-table th {
        color: var(--text-secondary, #cbd5e1);
        font-weight: 600;
      }
      .thor-code {
        margin: 0;
        padding: 10px 12px;
        border-radius: 8px;
        background: rgba(2, 6, 23, 0.72);
        color: #e2e8f0;
        font-size: 11px;
        line-height: 1.45;
        overflow-x: auto;
        max-height: 220px;
      }
      .thor-error {
        padding: 10px 12px;
        border-radius: 8px;
        border: 1px solid #f87171;
        background: rgba(127, 29, 29, 0.35);
        color: #fecaca;
        font-size: 12px;
      }
      [data-theme="light"] .thor-shell {
        background: #ffffff;
        color: #0f172a;
        border-color: #cbd5e1;
      }
      [data-theme="light"] .thor-header {
        background: #f8fafc;
        border-bottom-color: #cbd5e1;
      }
      [data-theme="light"] .thor-title,
      [data-theme="light"] .thor-field-val,
      [data-theme="light"] .thor-kpi-value,
      [data-theme="light"] .thor-panel-title,
      [data-theme="light"] .thor-checkbox-row {
        color: #0f172a;
      }
      [data-theme="light"] .thor-subtitle,
      [data-theme="light"] .thor-field-row,
      [data-theme="light"] .thor-kpi-label,
      [data-theme="light"] .thor-tab,
      [data-theme="light"] .thor-table th {
        color: #334155;
      }
      [data-theme="light"] .thor-btn,
      [data-theme="light"] .thor-preset-btn {
        background: #f1f5f9;
        color: #0f172a;
        border-color: #94a3b8;
      }
      [data-theme="light"] .thor-btn-primary,
      [data-theme="light"] .thor-preset-btn.active {
        background: #0369a1;
        border-color: #0369a1;
        color: #ffffff;
      }
      [data-theme="light"] .thor-input,
      [data-theme="light"] .thor-select {
        background: #ffffff;
        color: #0f172a;
        border-color: #94a3b8;
      }
      [data-theme="light"] .thor-kpi-card,
      [data-theme="light"] .thor-panel {
        background: #f8fafc;
        border-color: #cbd5e1;
      }
      [data-theme="light"] .thor-code {
        background: #f1f5f9;
        color: #0f172a;
        border: 1px solid #cbd5e1;
      }
      [data-theme="light"] .thor-error {
        background: #fef2f2;
        color: #991b1b;
        border-color: #dc2626;
      }
      @media (prefers-reduced-motion: reduce) {
        .thor-btn { transition: none; }
      }
    `;
    document.head.appendChild(style);
  }

  private mount(): void {
    this.injectStyles();
    const overlay = this.el;
    overlay.className = 'thor-overlay';
    overlay.hidden = true;
    overlay.setAttribute('aria-hidden', 'true');
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-label', 'THOR Voronoi Monte Carlo Radiative Transfer');

    overlay.innerHTML = `
      <div class="thor-shell">
        <header class="thor-header">
          <div style="display:flex;align-items:center;gap:10px;min-width:0;"><span aria-hidden="true" style="flex-shrink:0;display:inline-flex;">${getToolkitGlassIcon('thor', 30)}</span><div class="thor-title-group">
            <h2 class="thor-title">THOR Voronoi Monte Carlo Radiative Transfer</h2>
            <p class="thor-subtitle">Byrohl &amp; Nelson (2026) resonant-line MCRT across unstructured 3D Voronoi CGM halos (Ly-α, Mg II, C IV)</p>
          </div></div>
          <div class="thor-header-actions">
            <span class="thor-badge" data-thor-badge data-tooltip="Engine provenance status">Analytical Preview</span>
            <button type="button" class="thor-btn" data-cursor="pointer" data-thor-install style="display:none;" data-tooltip="Install THOR backend package">Install thor</button>
            <button type="button" class="thor-btn" data-cursor="pointer" data-thor-run-upstream style="display:none;" data-tooltip="Execute with real upstream THOR radiative transfer">Run Upstream</button>
            <button type="button" class="thor-btn" data-cursor="pointer" data-thor-export="csv" data-tooltip="Download emergent spectrum and SB(r) profile as CSV">CSV</button>
            <button type="button" class="thor-btn" data-cursor="pointer" data-thor-export="json" data-tooltip="Download full THOR MCRT payload as JSON">JSON</button>
            <button type="button" class="thor-btn" data-cursor="pointer" data-thor-export="python" data-tooltip="Download canonical Python THOR configuration script">Python</button>
            <button type="button" class="thor-btn" data-cursor="pointer" data-thor-popout data-tooltip="Open THOR Studio in a standalone browser window">Pop Out</button>
            <button type="button" class="thor-btn" data-cursor="pointer" data-thor-close data-tooltip="Close THOR (Escape)">Close</button>
          </div>
        </header>

        <div class="thor-body">
          <aside class="thor-sidebar">
            <div class="thor-field">
              <div class="thor-field-row"><span>Astrophysical Presets</span></div>
              <div class="thor-presets" data-thor-presets>
                ${THOR_PRESET_LABELS.map(
                  (p) =>
                    `<button type="button" class="thor-preset-btn${p.id === this.req.preset_id ? ' active' : ''}" data-cursor="pointer" data-thor-preset="${p.id}" data-tooltip="Load ${escapeHtml(p.label)} preset">${escapeHtml(p.label)}</button>`,
                ).join('')}
              </div>
            </div>

            <div class="thor-field">
              <label class="thor-field-row" for="thor-line-select"><span>Resonant Transition</span></label>
              <select id="thor-line-select" class="thor-select" data-cursor="pointer" data-thor-input="line">
                <option value="lya">H I Ly-α 1215.67 Å</option>
                <option value="mgii">Mg II 2796 / 2803 Å Doublet</option>
                <option value="civ">C IV 1548 / 1551 Å Doublet</option>
              </select>
            </div>

            <div class="thor-field">
              <label class="thor-field-row" for="thor-vprof-select"><span>Velocity Field Profile</span></label>
              <select id="thor-vprof-select" class="thor-select" data-cursor="pointer" data-thor-input="velocity_profile">
                <option value="constant_shell">Constant Expanding / Infalling Shell</option>
                <option value="linear_hubble">Linear Hubble-like Gradient</option>
                <option value="beta_wind">Momentum-Driven Beta Wind</option>
              </select>
            </div>

            <div class="thor-field">
              <label class="thor-field-row" for="thor-col-density">
                <span>Column Density log₁₀(N / cm⁻²)</span>
                <span class="thor-field-val" data-thor-val="log10_column_density_cm2">20.00</span>
              </label>
              <input id="thor-col-density" type="range" class="thor-range" data-cursor="pointer" min="12.0" max="21.5" step="0.1" value="20.0" data-thor-input="log10_column_density_cm2" aria-label="Column density log10 N" />
            </div>

            <div class="thor-field">
              <label class="thor-field-row" for="thor-v-exp">
                <span>Radial Velocity v_exp (km/s)</span>
                <span class="thor-field-val" data-thor-val="v_exp_kms">+150</span>
              </label>
              <input id="thor-v-exp" type="range" class="thor-range" data-cursor="pointer" min="-600" max="600" step="10" value="150" data-thor-input="v_exp_kms" aria-label="Radial velocity v_exp in km/s" />
            </div>

            <div class="thor-field">
              <label class="thor-field-row" for="thor-tau-dust">
                <span>Dust Optical Depth τ_dust</span>
                <span class="thor-field-val" data-thor-val="tau_dust">0.25</span>
              </label>
              <input id="thor-tau-dust" type="range" class="thor-range" data-cursor="pointer" min="0" max="5" step="0.05" value="0.25" data-thor-input="tau_dust" aria-label="Dust optical depth tau_dust" />
            </div>

            <div class="thor-field">
              <label class="thor-field-row" for="thor-r-outer">
                <span>Halo Outer Radius R_vir (kpc)</span>
                <span class="thor-field-val" data-thor-val="r_outer_kpc">100</span>
              </label>
              <input id="thor-r-outer" type="range" class="thor-range" data-cursor="pointer" min="20" max="300" step="5" value="100" data-thor-input="r_outer_kpc" aria-label="Halo outer radius R_vir in kpc" />
            </div>

            <div class="thor-field">
              <label class="thor-field-row" for="thor-temperature">
                <span>Gas Temperature T (K)</span>
                <span class="thor-field-val" data-thor-val="temperature_k">10000</span>
              </label>
              <input id="thor-temperature" type="number" class="thor-input" min="100" max="10000000" step="500" value="10000" data-thor-input="temperature_k" aria-label="Gas temperature in Kelvin" />
            </div>

            <div class="thor-field">
              <label class="thor-field-row" for="thor-v-turb">
                <span>Turbulent Velocity v_turb (km/s)</span>
                <span class="thor-field-val" data-thor-val="v_turb_kms">15</span>
              </label>
              <input id="thor-v-turb" type="range" class="thor-range" data-cursor="pointer" min="0" max="300" step="5" value="15" data-thor-input="v_turb_kms" aria-label="Turbulent velocity v_turb in km/s" />
            </div>

            <div class="thor-field">
              <label class="thor-field-row" for="thor-redshift">
                <span>Redshift z</span>
                <span class="thor-field-val" data-thor-val="redshift">2.00</span>
              </label>
              <input id="thor-redshift" type="range" class="thor-range" data-cursor="pointer" min="0" max="12" step="0.1" value="2.0" data-thor-input="redshift" aria-label="Source redshift z" />
            </div>

            <div class="thor-field">
              <label class="thor-field-row" for="thor-intrinsic-fwhm">
                <span>Intrinsic Line FWHM (km/s)</span>
                <span class="thor-field-val" data-thor-val="intrinsic_fwhm_kms">120</span>
              </label>
              <input id="thor-intrinsic-fwhm" type="range" class="thor-range" data-cursor="pointer" min="10" max="600" step="10" value="120" data-thor-input="intrinsic_fwhm_kms" aria-label="Intrinsic line FWHM in km/s" />
            </div>

            <div class="thor-field">
              <label class="thor-field-row" for="thor-voronoi-cells">
                <span>Voronoi Halo Cells</span>
                <span class="thor-field-val" data-thor-val="n_voronoi_cells">256</span>
              </label>
              <input id="thor-voronoi-cells" type="range" class="thor-range" data-cursor="pointer" min="64" max="1024" step="32" value="256" data-thor-input="n_voronoi_cells" aria-label="Voronoi halo cells" />
            </div>

            <div class="thor-field">
              <label class="thor-field-row" for="thor-n-photons">
                <span>Photon Packets</span>
                <span class="thor-field-val" data-thor-val="n_photons">2500</span>
              </label>
              <input id="thor-n-photons" type="range" class="thor-range" data-cursor="pointer" min="500" max="10000" step="250" value="2500" data-thor-input="n_photons" aria-label="Photon packets" />
            </div>

            <div class="thor-field">
              <label class="thor-field-row" for="thor-seed-input"><span>Deterministic PRNG Seed</span></label>
              <input id="thor-seed-input" type="number" class="thor-input" min="0" max="999999" step="1" value="42" data-thor-input="seed" />
            </div>

            <label class="thor-checkbox-row" data-cursor="pointer" data-tooltip="Enable Ahn+02 / THOR core-skipping acceleration in optically thick cells">
              <input type="checkbox" checked data-cursor="pointer" data-thor-input="core_skipping" />
              <span>Enable Core-Skipping Acceleration</span>
            </label>

            <button type="button" class="thor-btn thor-btn-primary" data-cursor="pointer" data-thor-run>Run Voronoi MCRT</button>

            <div class="thor-field">
              <div class="thor-field-row"><span>User Spectrum / Snapshot Data</span></div>
              <input type="file" accept="${TOOLKIT_UPLOAD_ACCEPT}" data-thor-file style="display:none;" aria-label="Upload user THOR spectrum or data file" />
              <div style="display:flex;gap:6px;">
                <button type="button" class="thor-btn" data-cursor="pointer" data-thor-upload style="flex:1;" data-tooltip="Upload observed resonant spectrum or halo table (CSV, TSV, JSON, FITS, HDF5)">Upload CSV / FITS / JSON / HDF5</button>
                <button type="button" class="thor-btn" data-cursor="pointer" data-thor-clear-upload style="display:none;">Clear</button>
              </div>
              <div class="thor-field-row" data-thor-upload-status style="font-size:11px;">No user dataset loaded</div>
            </div>
          </aside>

          <main class="thor-main">
            <div class="thor-error" data-thor-error hidden role="alert" aria-live="assertive"></div>
            <section class="thor-kpi-grid" data-thor-kpis></section>

            <section class="thor-canvas-grid">
              <div class="thor-panel">
                <h3 class="thor-panel-title">Emergent Resonant Spectrum</h3>
                <div class="thor-canvas-wrap" data-thor-spec-wrap>
                  <canvas role="img" data-cursor="crosshair" data-thor-spec-canvas aria-label="Emergent Resonant Spectrum"></canvas>
                </div>
              </div>
              <div class="thor-panel">
                <h3 class="thor-panel-title">Radial Surface Brightness Profile SB(r)</h3>
                <div class="thor-canvas-wrap" data-thor-sb-wrap>
                  <canvas role="img" data-cursor="crosshair" data-thor-sb-canvas aria-label="Thor diagnostic plot"></canvas>
                </div>
              </div>
            </section>

            <section class="thor-panel">
              <div class="thor-tabs" role="tablist" aria-label="THOR diagnostics" data-thor-tablist>
                <button type="button" class="thor-tab active" role="tab" id="thor-tab-summary" aria-selected="true" aria-controls="thor-tabpanel-body" tabindex="0" data-cursor="pointer" data-thor-tab="summary">Scattering &amp; Escape Diagnostics</button>
                <button type="button" class="thor-tab" role="tab" id="thor-tab-voronoi" aria-selected="false" aria-controls="thor-tabpanel-body" tabindex="-1" data-cursor="pointer" data-thor-tab="voronoi">Voronoi Mesh Shells</button>
                <button type="button" class="thor-tab" role="tab" id="thor-tab-script" aria-selected="false" aria-controls="thor-tabpanel-body" tabindex="-1" data-cursor="pointer" data-thor-tab="script">Python &amp; BibTeX</button>
                <button type="button" class="thor-tab" role="tab" id="thor-tab-lab" aria-selected="false" aria-controls="thor-tabpanel-lab" tabindex="-1" data-cursor="pointer" data-thor-tab="lab" data-tooltip="Runs THOR on your Voronoi halo parameters or spectrum">Your data</button>
              </div>
              <div id="thor-tabpanel-body" role="tabpanel" aria-labelledby="thor-tab-summary" tabindex="0" data-thor-tab-body></div>
              <div id="thor-tabpanel-lab" role="tabpanel" aria-labelledby="thor-tab-lab" tabindex="0" data-thor-lab-body hidden></div>
            </section>
          </main>
        </div>
      </div>
    `;

    overlay.addEventListener('click', (e) => {
      if (e.target === overlay && !this.isPopout) {
        this.close();
      }
    });

    overlay.querySelector('[data-thor-close]')?.addEventListener('click', () => this.close());
    overlay.querySelector('[data-thor-popout]')?.addEventListener('click', () => {
      if (this.opts.onPopOut) {
        this.opts.onPopOut();
      } else {
        workspaceRouter.popOutToolkit('thor');
      }
    });
    overlay.querySelector('[data-thor-run]')?.addEventListener('click', () => {
      this.activeEngineMode = 'analytical_preview';
      this.renderEngineBadge();
      void this.runSimulation();
    });
    overlay.querySelector('[data-thor-install]')?.addEventListener('click', () => {
      void this.installThorBackend();
    });
    overlay.querySelector('[data-thor-run-upstream]')?.addEventListener('click', () => {
      void this.runUpstreamThor();
    });
    overlay.querySelector('[data-thor-upload]')?.addEventListener('click', () => {
      const inp = overlay.querySelector<HTMLInputElement>('[data-thor-file]');
      if (inp) {
        inp.value = '';
        inp.click();
      }
    });
    overlay.querySelector<HTMLInputElement>('[data-thor-file]')?.addEventListener('change', (ev) => {
      const file = (ev.target as HTMLInputElement).files?.[0];
      if (file) void this.handleUploadedFile(file);
    });
    overlay.querySelector('[data-thor-clear-upload]')?.addEventListener('click', () => {
      this.uploadedDataset = null;
      this.uploadedSpectrumOverlay = null;
      this.syncUploadUi();
      this.drawSpectrumCanvas();
    });

    overlay.querySelectorAll<HTMLButtonElement>('[data-thor-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.thorPreset;
        if (!id) return;
        this.applyPreset(id);
      });
    });

    overlay.querySelectorAll<HTMLElement>('[data-thor-input]').forEach((el) => {
      el.addEventListener('input', () => this.readInputsFromDom());
      el.addEventListener('change', () => this.readInputsFromDom());
    });

    const tablistEl = overlay.querySelector<HTMLElement>('[data-thor-tablist]');
    const tabBtns = Array.from(overlay.querySelectorAll<HTMLButtonElement>('[data-thor-tab]'));
    this.tablistCleanup = bindRovingTablist(tablistEl, '[data-thor-tab]');
    tabBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        const tab = btn.dataset.thorTab as 'summary' | 'voronoi' | 'script' | 'lab' | undefined;
        if (!tab) return;
        this.setDiagTab(tab);
      });
    });

    overlay.querySelectorAll<HTMLButtonElement>('[data-thor-export]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const kind = btn.dataset.thorExport;
        if (!this.result) return;
        if (kind === 'csv') {
          triggerBlobDownload(
            new Blob([buildThorCsv(this.result)], { type: 'text/csv;charset=utf-8' }),
            `thor_${this.result.preset_id}.csv`,
          );
          this.opts.onNotify?.('Exported THOR CSV', `${this.result.preset_id}.csv`);
        } else if (kind === 'json') {
          const prov = this.currentProvenance();
          exportToolkitJson(
            `thor_${this.result.preset_id}.json`,
            {
              toolkit: 'thor',
              engine_mode: prov.mode,
              engine_label: prov.badgeText,
              env_group: null,
              upstream_version: this.rtUpstreamVersion,
              uploaded_file: this.uploadedDataset?.filename ?? null,
              uploaded_rows: this.uploadedDataset?.rowCount ?? 0,
            },
            this.req,
            {
              analytical_preview: this.result,
              upstream: this.upstreamResult,
            },
          );
          this.opts.onNotify?.('Exported THOR JSON', `${this.result.preset_id}.json`);
        } else if (kind === 'python') {
          triggerBlobDownload(
            new Blob([this.result.run_thor_py], { type: 'text/x-python;charset=utf-8' }),
            `run_thor_${this.result.preset_id}.py`,
          );
          this.opts.onNotify?.('Exported THOR Python Script', `run_thor_${this.result.preset_id}.py`);
        }
      });
    });

    document.body.appendChild(overlay);

    const specWrap = overlay.querySelector<HTMLElement>('[data-thor-spec-wrap]');
    const sbWrap = overlay.querySelector<HTMLElement>('[data-thor-sb-wrap]');
    if (specWrap) {
      const ro = observeElementResize(specWrap, () => this.drawSpectrumCanvas());
      if (ro) this.resizeObservers.push(ro);
    }
    if (sbWrap) {
      const ro = observeElementResize(sbWrap, () => this.drawSbCanvas());
      if (ro) this.resizeObservers.push(ro);
    }

    this.keydownHandler = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented && this.isOpen && !this.isPopout) {
        consumeEscapeEvent(e);
        this.close();
      }
    };
    window.addEventListener('keydown', this.keydownHandler);

    this.themeObserver = new MutationObserver(() => {
      if (this.isOpen && this.result && this.activeDiagTab !== 'lab') {
        this.drawSpectrumCanvas();
        this.drawSbCanvas();
      }
    });
    this.themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    });
    this.syncInputsToDom();
    this.renderColdSkeletons();
  }

  private renderColdSkeletons(): void {
    const kpiContainer = this.el?.querySelector<HTMLElement>('[data-thor-kpis]');
    if (kpiContainer) {
      kpiContainer.innerHTML = `<div style="grid-column: 1 / -1;">${renderSkeletonCardStack({
        label: 'Loading THOR Voronoi MCRT escape and scattering KPIs',
        cards: [
          { titleWidth: 44, lineWidths: [80, 62], compact: true },
          { titleWidth: 38, lineWidths: [74, 56], compact: true },
        ],
      })}</div>`;
    }
    const tabBody = this.el?.querySelector<HTMLElement>('[data-thor-tab-body]');
    if (tabBody) {
      tabBody.innerHTML = renderSkeletonLines({
        label: 'Loading THOR scattering and Voronoi shell diagnostics',
        widths: [56, 88, 76, 68],
        includeTitle: true,
        compact: true,
      });
    }
  }

  private clearColdSkeletons(): void {
    const kpiContainer = this.el?.querySelector<HTMLElement>('[data-thor-kpis]');
    if (kpiContainer) kpiContainer.innerHTML = '';
    const tabBody = this.el?.querySelector<HTMLElement>('[data-thor-tab-body]');
    if (tabBody) tabBody.textContent = 'THOR Voronoi MCRT diagnostics unavailable.';
  }

  private applyPreset(presetId: string): void {
    const matched = this.presets.find((p) => p.id === presetId);
    if (matched) {
      this.req = { ...matched.request };
    } else {
      this.req.preset_id = presetId;
      if (presetId === 'lya_infalling_halo') {
        this.req = { ...THOR_DEFAULT_REQUEST, preset_id: presetId, v_exp_kms: -150, log10_column_density_cm2: 19.8, tau_dust: 0.15, velocity_profile: 'linear_hubble', seed: 108 };
      } else if (presetId === 'lya_static_neufeld') {
        this.req = { ...THOR_DEFAULT_REQUEST, preset_id: presetId, v_exp_kms: 0, log10_column_density_cm2: 19.5, tau_dust: 0.10, seed: 7 };
      } else if (presetId === 'mgii_galactic_wind') {
        this.req = { ...THOR_DEFAULT_REQUEST, preset_id: presetId, line: 'mgii', v_exp_kms: 180, log10_column_density_cm2: 14.2, tau_dust: 0.30, velocity_profile: 'beta_wind', r_outer_kpc: 80, seed: 2796 };
      } else if (presetId === 'civ_highz_cgm') {
        this.req = { ...THOR_DEFAULT_REQUEST, preset_id: presetId, line: 'civ', v_exp_kms: 120, log10_column_density_cm2: 14.5, tau_dust: 0.12, velocity_profile: 'linear_hubble', r_outer_kpc: 120, seed: 1548 };
      } else {
        this.req = { ...THOR_DEFAULT_REQUEST };
      }
    }
    this.syncInputsToDom();
    void this.runSimulation();
  }

  private syncInputsToDom(): void {
    if (!this.el) return;
    const setVal = (key: string, val: string) => {
      const el = this.el?.querySelector<HTMLInputElement | HTMLSelectElement>(`[data-thor-input="${key}"]`);
      if (el) el.value = val;
    };
    setVal('line', this.req.line);
    setVal('velocity_profile', this.req.velocity_profile);
    setVal('log10_column_density_cm2', String(this.req.log10_column_density_cm2));
    setVal('v_exp_kms', String(this.req.v_exp_kms));
    setVal('tau_dust', String(this.req.tau_dust));
    setVal('r_outer_kpc', String(this.req.r_outer_kpc));
    setVal('temperature_k', String(this.req.temperature_k));
    setVal('v_turb_kms', String(this.req.v_turb_kms));
    setVal('redshift', String(this.req.redshift));
    setVal('intrinsic_fwhm_kms', String(this.req.intrinsic_fwhm_kms));
    setVal('n_voronoi_cells', String(this.req.n_voronoi_cells));
    setVal('n_photons', String(this.req.n_photons));
    setVal('seed', String(this.req.seed));
    const cs = this.el.querySelector<HTMLInputElement>('[data-thor-input="core_skipping"]');
    if (cs) cs.checked = this.req.core_skipping;

    this.el.querySelectorAll<HTMLButtonElement>('[data-thor-preset]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.thorPreset === this.req.preset_id);
    });
    this.updateSliderReadouts();
  }

  private readInputsFromDom(): void {
    if (!this.el) return;
    const num = (key: string, fallback: number): number => {
      const el = this.el?.querySelector<HTMLInputElement>(`[data-thor-input="${key}"]`);
      if (!el || el.value.trim() === '') return fallback;
      const v = Number(el.value);
      return Number.isFinite(v) ? v : fallback;
    };
    const lineEl = this.el.querySelector<HTMLSelectElement>('[data-thor-input="line"]');
    const vpEl = this.el.querySelector<HTMLSelectElement>('[data-thor-input="velocity_profile"]');
    const csEl = this.el.querySelector<HTMLInputElement>('[data-thor-input="core_skipping"]');

    this.req = {
      ...this.req,
      preset_id: 'custom',
      line: (lineEl?.value as ThorResonantLine) || 'lya',
      velocity_profile: (vpEl?.value as ThorVelocityProfile) || 'constant_shell',
      log10_column_density_cm2: num('log10_column_density_cm2', this.req.log10_column_density_cm2),
      v_exp_kms: num('v_exp_kms', this.req.v_exp_kms),
      tau_dust: num('tau_dust', this.req.tau_dust),
      r_outer_kpc: num('r_outer_kpc', this.req.r_outer_kpc),
      temperature_k: Math.min(1e7, Math.max(100, num('temperature_k', this.req.temperature_k))),
      v_turb_kms: Math.min(300, Math.max(0, num('v_turb_kms', this.req.v_turb_kms))),
      redshift: Math.min(12, Math.max(0, num('redshift', this.req.redshift))),
      intrinsic_fwhm_kms: Math.min(1000, Math.max(10, num('intrinsic_fwhm_kms', this.req.intrinsic_fwhm_kms))),
      n_voronoi_cells: Math.round(num('n_voronoi_cells', this.req.n_voronoi_cells)),
      n_photons: Math.round(num('n_photons', this.req.n_photons)),
      seed: Math.max(0, Math.round(num('seed', this.req.seed))),
      core_skipping: csEl ? csEl.checked : true,
    };
    this.el.querySelectorAll<HTMLButtonElement>('[data-thor-preset]').forEach((btn) => {
      btn.classList.remove('active');
    });
    this.updateSliderReadouts();
  }

  private updateSliderReadouts(): void {
    if (!this.el) return;
    const setTxt = (key: string, txt: string) => {
      const el = this.el?.querySelector<HTMLElement>(`[data-thor-val="${key}"]`);
      if (el) el.textContent = txt;
    };
    setTxt('log10_column_density_cm2', this.req.log10_column_density_cm2.toFixed(2));
    setTxt('v_exp_kms', `${this.req.v_exp_kms >= 0 ? '+' : ''}${this.req.v_exp_kms.toFixed(0)}`);
    setTxt('tau_dust', this.req.tau_dust.toFixed(2));
    setTxt('r_outer_kpc', this.req.r_outer_kpc.toFixed(0));
    setTxt('temperature_k', this.req.temperature_k.toFixed(0));
    setTxt('v_turb_kms', this.req.v_turb_kms.toFixed(0));
    setTxt('redshift', this.req.redshift.toFixed(2));
    setTxt('intrinsic_fwhm_kms', this.req.intrinsic_fwhm_kms.toFixed(0));
    setTxt('n_voronoi_cells', String(this.req.n_voronoi_cells));
    setTxt('n_photons', String(this.req.n_photons));
  }

  private currentProvenance() {
    const installed = Boolean(
      this.status?.thor_binary_available || this.status?.python_bridge_available || this.rtUpstreamAvailable,
    );
    return formatEngineProvenance({
      toolkitName: 'THOR',
      packageLabel: 'thor',
      envGroup: null,
      activeMode: this.activeEngineMode,
      upstreamInstalled: installed,
      upstreamVersion: this.rtUpstreamVersion,
      upstreamPrefix: 'Real Upstream',
    });
  }

  private renderEngineBadge(): void {
    const prov = this.currentProvenance();
    const badge = this.el?.querySelector<HTMLElement>('[data-thor-badge]');
    if (badge) {
      badge.textContent = prov.badgeText;
      badge.setAttribute('data-tooltip', prov.tooltip);
    }
    const installBtn = this.el?.querySelector<HTMLButtonElement>('[data-thor-install]');
    if (installBtn) {
      installBtn.style.display = prov.installVisible ? 'inline-block' : 'none';
      installBtn.textContent = prov.installLabel;
    }
    const runUpstreamBtn = this.el?.querySelector<HTMLButtonElement>('[data-thor-run-upstream]');
    if (runUpstreamBtn) {
      runUpstreamBtn.style.display = prov.upstreamInstalled ? 'inline-block' : 'none';
    }
  }

  private syncUploadUi(): void {
    const st = this.el?.querySelector<HTMLElement>('[data-thor-upload-status]');
    const clr = this.el?.querySelector<HTMLButtonElement>('[data-thor-clear-upload]');
    if (st) st.textContent = this.uploadedDataset ? this.uploadedDataset.summary : 'No user dataset loaded';
    if (clr) clr.style.display = this.uploadedDataset ? 'inline-block' : 'none';
  }

  private async handleUploadedFile(file: File): Promise<void> {
    this.errorMsg = null;
    this.renderError();
    try {
      const ds = await parseUploadedToolkitFile(file);
      this.uploadedDataset = ds;
      const meta = ds.metadata;
      const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
      if (typeof meta.log10_column_density_cm2 === 'number' && Number.isFinite(meta.log10_column_density_cm2)) {
        this.req.log10_column_density_cm2 = clamp(meta.log10_column_density_cm2, 10.0, 22.5);
      }
      if (typeof meta.v_exp_kms === 'number' && Number.isFinite(meta.v_exp_kms)) {
        this.req.v_exp_kms = clamp(meta.v_exp_kms, -1000, 1000);
      }
      if (typeof meta.tau_dust === 'number' && Number.isFinite(meta.tau_dust)) {
        this.req.tau_dust = clamp(meta.tau_dust, 0, 20);
      }
      const metaZ =
        typeof meta.redshift === 'number' && Number.isFinite(meta.redshift)
          ? meta.redshift
          : typeof meta.z === 'number' && Number.isFinite(meta.z)
            ? meta.z
            : null;
      if (metaZ !== null) {
        this.req.redshift = clamp(metaZ, 0, 12);
      }
      if (typeof meta.temperature_k === 'number' && Number.isFinite(meta.temperature_k)) {
        this.req.temperature_k = clamp(meta.temperature_k, 100, 1e7);
      }
      const pairs = extractNumericPairs(
        ds,
        ['velocity', 'vel_kms', 'vel', 'v', 'wave_a', 'wavelength'],
        ['flux_normalized', 'flux', 'intensity', 'sb_normalized'],
      );
      if (pairs && pairs.xs.length >= 2) {
        const isWavelengthCol = /wave|lam/i.test(pairs.xCol);
        const restLam =
          this.req.line === 'mgii' ? 2796.352 : this.req.line === 'civ' ? 1548.204 : 1215.6701;
        const cKms = 299792.458;
        const convertedXs = isWavelengthCol
          ? pairs.xs.map((lam) => {
              const lamRest =
                this.req.redshift > 0.05 && lam > restLam * 1.15 ? lam / (1 + this.req.redshift) : lam;
              return (cKms * (lamRest - restLam)) / restLam;
            })
          : pairs.xs;
        const maxY = Math.max(...pairs.ys.map((v) => Math.abs(v)));
        const normYs = maxY > 0 ? pairs.ys.map((v) => v / maxY) : pairs.ys;
        this.uploadedSpectrumOverlay = { xs: convertedXs, ys: normYs };
      } else {
        this.uploadedSpectrumOverlay = null;
      }
      this.syncInputsToDom();
      this.syncUploadUi();
      this.opts.onNotify?.('Loaded THOR dataset', ds.summary);
      await this.runSimulation();
    } catch (err) {
      this.errorMsg = `Upload failed: ${err instanceof Error ? err.message : String(err)}`;
      this.renderError();
    }
  }

  private async installThorBackend(): Promise<void> {
    if (this.installBusy) return;
    this.installBusy = true;
    const btn = this.el?.querySelector<HTMLButtonElement>('[data-thor-install]');
    if (btn) btn.disabled = true;
    const st = this.el?.querySelector<HTMLElement>('[data-thor-upload-status]');
    const res = await triggerToolkitEnvInstall({
      envGroup: null,
      backendId: 'thor',
      onProgress: (line) => {
        if (st) st.textContent = `Installing thor: ${line.slice(0, 72)}`;
      },
    });
    this.installBusy = false;
    if (btn) btn.disabled = false;
    if (res.ok) {
      this.opts.onNotify?.('Installed thor backend', 'Re-probing environment...');
      await this.fetchStatus();
      this.syncUploadUi();
    } else {
      this.errorMsg = `Install failed: ${res.error ?? 'Unknown error'}`;
      this.renderError();
      this.syncUploadUi();
    }
  }

  private async runUpstreamThor(): Promise<void> {
    this.upstreamAbortController?.abort();
    const ctrl = new AbortController();
    this.upstreamAbortController = ctrl;
    this.errorMsg = null;
    this.renderError();
    try {
      const resp = await fetch(`${API_BASE}/api/upstream-rt/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: ctrl.signal,
        body: JSON.stringify({
          engine: 'thor',
          prefer_upstream: true,
          params: {
            engine: 'thor',
            model_name: this.req.preset_id,
            line: this.req.line,
            log_nh_stop: this.req.log10_column_density_cm2,
            temperature_k: this.req.temperature_k,
            redshift: this.req.redshift,
            n_photons: this.req.n_photons,
            v_exp_kms: this.req.v_exp_kms,
            tau_dust: this.req.tau_dust,
          },
        }),
      });
      const out = (await resp.json().catch(() => ({}))) as Record<string, unknown>;
      if (ctrl.signal.aborted || !this.isOpen) return;
      if (resp.ok && out.engine_mode === 'upstream') {
        this.upstreamResult = out;
        this.activeEngineMode = 'upstream';
        this.renderEngineBadge();
        this.opts.onNotify?.('Real Upstream THOR completed', 'Executed via upstream RT worker');
        return;
      }
      const detail =
        typeof out.error === 'string' && out.error.trim()
          ? out.error.trim()
          : typeof out.provenance_note === 'string' && out.provenance_note.trim()
            ? out.provenance_note.trim()
            : `Upstream THOR execution unavailable (HTTP ${resp.status}); showing Analytical Preview.`;
      this.errorMsg = detail;
      this.renderError();
      this.opts.onNotify?.('THOR Upstream Unavailable', detail);
    } catch (err) {
      if (ctrl.signal.aborted || !this.isOpen) return;
      const msg = err instanceof Error ? err.message : String(err);
      this.errorMsg = `Upstream THOR request failed: ${msg}`;
      this.renderError();
    }
    if (!this.isOpen) return;
    this.activeEngineMode = 'analytical_preview';
    this.renderEngineBadge();
  }

  private async fetchStatus(): Promise<void> {
    this.statusAbortController?.abort();
    const ctrl = new AbortController();
    this.statusAbortController = ctrl;
    try {
      const [resp, rtResp] = await Promise.all([
        fetch(`${API_BASE}/api/toolkits/thor/status`, { signal: ctrl.signal }),
        fetch(`${API_BASE}/api/upstream-rt/status`, { signal: ctrl.signal }).catch(() => null),
      ]);
      if (ctrl.signal.aborted || !this.isOpen) return;
      if (resp.ok) {
        this.status = (await resp.json()) as ThorBridgeStatus;
      }
      if (rtResp && rtResp.ok) {
        const rt = (await rtResp.json().catch(() => null)) as {
          engines?: Array<{ id: string; available: boolean; version?: string | null }>;
        } | null;
        if (ctrl.signal.aborted || !this.isOpen) return;
        const thorEng = rt?.engines?.find((e) => e.id === 'thor');
        if (thorEng) {
          this.rtUpstreamAvailable = thorEng.available;
          this.rtUpstreamVersion = thorEng.version ?? null;
        }
      }
      this.renderEngineBadge();
    } catch {
      if (ctrl.signal.aborted || !this.isOpen) return;
      // Status badge stays on Analytical Preview
      this.renderEngineBadge();
    }
  }

  private async runSimulation(): Promise<void> {
    this.runAbortController?.abort();
    const controller = new AbortController();
    this.runAbortController = controller;
    this.errorMsg = null;
    this.renderError();
    const runBtn = this.el?.querySelector<HTMLButtonElement>('[data-thor-run]');
    if (runBtn) {
      runBtn.disabled = true;
      runBtn.textContent = 'Tracing Photons...';
    }
    if (!this.result) {
      this.renderColdSkeletons();
    }

    try {
      const resp = await fetch(`${API_BASE}/api/toolkits/thor/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(this.req),
        signal: controller.signal,
      });
      if (!resp.ok) {
        const errPayload = (await resp.json().catch(() => ({}))) as { error?: string };
        throw new Error(errPayload.error || `HTTP ${resp.status}`);
      }
      const data = (await resp.json()) as ThorToolkitResult;
      if (this.runAbortController !== controller || controller.signal.aborted || !this.isOpen) return;
      this.result = data;
      if (Array.isArray(data.presets) && data.presets.length > 0) {
        this.presets = data.presets;
      }
      this.renderKpis();
      this.renderDiagTab();
      this.drawSpectrumCanvas();
      this.drawSbCanvas();
    } catch (err) {
      if (controller.signal.aborted || !this.isOpen) return;
      this.errorMsg = err instanceof Error ? err.message : 'Failed to run THOR MCRT simulation';
      this.renderError();
      if (!this.result) {
        this.clearColdSkeletons();
      }
    } finally {
      if (this.runAbortController === controller) {
        if (runBtn) {
          runBtn.disabled = false;
          runBtn.textContent = 'Run Voronoi MCRT';
        }
      }
    }
  }

  private renderError(): void {
    const el = this.el?.querySelector<HTMLElement>('[data-thor-error]');
    if (!el) return;
    if (this.errorMsg) {
      el.hidden = false;
      el.textContent = this.errorMsg;
    } else {
      el.hidden = true;
      el.textContent = '';
    }
  }

  private renderKpis(): void {
    const container = this.el?.querySelector<HTMLElement>('[data-thor-kpis]');
    if (!container || !this.result) return;
    const d = this.result.diagnostics;
    const cards: Array<{ label: string; value: string; tip: string }> = [
      {
        label: 'Escape Fraction f_esc',
        value: `${(d.f_esc * 100).toFixed(1)}%`,
        tip: `${d.photons_escaped} of ${d.photons_launched} packets escaped the Voronoi halo`,
      },
      {
        label: 'Dust Absorbed',
        value: `${(d.f_dust_absorbed * 100).toFixed(1)}%`,
        tip: `${d.photons_dust_absorbed} packets destroyed by UV dust absorption`,
      },
      {
        label: 'Mean Scatterings',
        value: d.mean_scatterings.toFixed(1),
        tip: `Median ${d.median_scatterings.toFixed(1)} scatterings; max ${d.max_scatterings}`,
      },
      {
        label: 'Core-Skip Speedup',
        value: `${d.core_skipping_speedup.toFixed(1)}×`,
        tip: `x_crit = ${d.x_crit_used.toFixed(2)}; ${d.total_skipped_core_events} core scatterings skipped`,
      },
      {
        label: 'Peak Separation Δv',
        value: `${d.peak_separation_kms.toFixed(0)} km/s`,
        tip: `Blue peak ${d.blue_peak_v_kms.toFixed(0)} km/s, red peak ${d.red_peak_v_kms.toFixed(0)} km/s`,
      },
      {
        label: 'Halo SB Scale Length',
        value: `${d.sb_scale_length_kpc.toFixed(1)} kpc`,
        tip: `Exponential scale length fitted to projected radial SB(r)`,
      },
    ];

    container.innerHTML = cards
      .map(
        (c) => `
        <div class="thor-kpi-card" data-tooltip="${escapeHtml(c.tip)}">
          <div class="thor-kpi-label">${escapeHtml(c.label)}</div>
          <div class="thor-kpi-value">${escapeHtml(c.value)}</div>
        </div>`,
      )
      .join('');
  }

  private ensureLabViewMounted(): void {
    const host = this.el.querySelector<HTMLElement>('#thor-tabpanel-lab');
    if (!host) return;
    if (!this.labView) {
      this.labView = new LabView('thor', {
        onNotify: this.opts.onNotify,
        onOpenBuiltin: () => this.setDiagTab('summary'),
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

  private setDiagTab(tab: 'summary' | 'voronoi' | 'script' | 'lab'): void {
    this.activeDiagTab = tab;
    const tabBtns = Array.from(this.el.querySelectorAll<HTMLButtonElement>('[data-thor-tab]'));
    syncRovingTablistState(tabBtns, (t) => t.dataset.thorTab === tab);
    const isLab = tab === 'lab';
    this.el.querySelector('.thor-body')?.classList.toggle('thor-body-lab', isLab);
    const badge = this.el.querySelector<HTMLElement>('[data-thor-badge]');
    if (badge) badge.hidden = isLab;
    const diagBody = this.el.querySelector<HTMLElement>('[data-thor-tab-body]');
    const labBody = this.el.querySelector<HTMLElement>('[data-thor-lab-body]');
    if (diagBody) {
      diagBody.hidden = isLab;
      if (!isLab) diagBody.setAttribute('aria-labelledby', `thor-tab-${tab}`);
    }
    if (labBody) labBody.hidden = !isLab;
    if (isLab) {
      this.ensureLabViewMounted();
      return;
    }
    this.renderDiagTab();
    if (this.result) {
      requestAnimationFrame(() => {
        this.drawSpectrumCanvas();
        this.drawSbCanvas();
      });
    }
  }

  private renderDiagTab(): void {
    if (this.activeDiagTab === 'lab') return;
    const body = this.el?.querySelector<HTMLElement>('[data-thor-tab-body]');
    if (!body || !this.result) return;
    const d = this.result.diagnostics;

    if (this.activeDiagTab === 'summary') {
      const doubletRow =
        d.doublet_ratio_blue_red !== null
          ? `<tr><td>Doublet Flux Ratio (Blue / Red)</td><td>${d.doublet_ratio_blue_red.toFixed(3)}</td></tr>`
          : '';
      const truncatedRow =
        d.photons_truncated > 0
          ? `<tr><td>Truncated (Unconverged) Packets</td><td>${d.photons_truncated} (${(d.f_truncated * 100).toFixed(2)}%)</td></tr>`
          : '';
      body.innerHTML = `
        <table class="thor-table">
          <thead>
            <tr><th>Diagnostic</th><th>Value</th></tr>
          </thead>
          <tbody>
            <tr><td>Resonant Line</td><td>${escapeHtml(this.result.line_display_name)}</td></tr>
            <tr><td>Line-Center Optical Depth τ₀</td><td>${escapeHtml(formatSciUnicode(d.tau_0_line_center, 2))}</td></tr>
            <tr><td>Voigt Damping Parameter a</td><td>${escapeHtml(formatSciUnicode(d.voigt_a, 2))}</td></tr>
            <tr><td>Doppler Broadening b_D</td><td>${d.doppler_b_kms.toFixed(2)} km/s</td></tr>
            <tr><td>Blue / Red Flux Ratio</td><td>${d.blue_to_red_flux_ratio.toFixed(3)}</td></tr>
            <tr><td>Spectral Asymmetry (R − B) / (R + B)</td><td>${d.asymmetry_index >= 0 ? '+' : ''}${d.asymmetry_index.toFixed(3)}</td></tr>
            ${doubletRow}
            ${truncatedRow}
            <tr><td>Direct Escape Fraction (0 scatt.)</td><td>${(d.f_direct_escape * 100).toFixed(2)}%</td></tr>
            <tr><td>Mean Voronoi Cells Traversed</td><td>${d.mean_voronoi_cells_traversed.toFixed(1)} (⟨r_cell⟩ = ${d.mean_voronoi_cell_radius_kpc.toFixed(2)} kpc)</td></tr>
            <tr><td>Engine Runtime</td><td>${d.runtime_ms.toFixed(1)} ms</td></tr>
          </tbody>
        </table>
      `;
    } else if (this.activeDiagTab === 'voronoi') {
      body.innerHTML = `
        <table class="thor-table">
          <thead>
            <tr>
              <th>r (kpc)</th>
              <th>Cells</th>
              <th>⟨r_cell⟩ (kpc)</th>
              <th>n_ion (cm⁻³)</th>
              <th>v_rad (km/s)</th>
              <th>τ_cell</th>
            </tr>
          </thead>
          <tbody>
            ${this.result.voronoi_radial_profile
              .map(
                (row) => `
              <tr>
                <td>${row.r_kpc.toFixed(1)}</td>
                <td>${row.n_cells}</td>
                <td>${row.mean_cell_radius_kpc.toFixed(2)}</td>
                <td>${escapeHtml(formatSciUnicode(row.n_ion_cm3, 2))}</td>
                <td>${row.v_rad_kms >= 0 ? '+' : ''}${row.v_rad_kms.toFixed(1)}</td>
                <td>${escapeHtml(formatSciUnicode(row.tau_cell_line_center, 2))}</td>
              </tr>`,
              )
              .join('')}
          </tbody>
        </table>
      `;
    } else {
      body.innerHTML = `
        <pre class="thor-code" tabindex="0">${escapeHtml(this.result.run_thor_py)}</pre>
        <pre class="thor-code" tabindex="0" style="margin-top:8px;">${escapeHtml(this.result.bibtex)}</pre>
      `;
    }
  }

  private getCanvasPalette(): {
    bg: string;
    grid: string;
    axis: string;
    text: string;
    primary: string;
    primaryFill: string;
    secondary: string;
    accent: string;
  } {
    const isLight = document.documentElement.dataset.theme === 'light';
    if (isLight) {
      return {
        bg: '#ffffff',
        grid: '#e2e8f0',
        axis: '#475569',
        text: '#0f172a',
        primary: '#0369a1',
        primaryFill: 'rgba(3, 105, 161, 0.18)',
        secondary: '#64748b',
        accent: '#b45309',
      };
    }
    return {
      bg: '#0b1222',
      grid: 'rgba(148, 163, 184, 0.16)',
      axis: '#94a3b8',
      text: '#e2e8f0',
      primary: '#38bdf8',
      primaryFill: 'rgba(56, 189, 248, 0.20)',
      secondary: '#94a3b8',
      accent: '#fbbf24',
    };
  }

  private drawSpectrumCanvas(): void {
    if (this.activeDiagTab === 'lab') return;
    const canvas = this.el.querySelector<HTMLCanvasElement>('[data-thor-spec-canvas]');
    if (!canvas || !this.result || this.result.spectrum.length === 0) return;
    const setup = prepareHiDpiCanvas(canvas, { minSize: 16 });
    if (!setup) return;
    const { ctx, w, h } = setup;
    const pal = this.getCanvasPalette();

    ctx.fillStyle = pal.bg;
    ctx.fillRect(0, 0, w, h);

    const padL = 48;
    const padR = 16;
    const padT = 18;
    const padB = 36;
    const pw = Math.max(10, w - padL - padR);
    const ph = Math.max(10, h - padT - padB);

    const bins = this.result.spectrum;
    const vMin = bins[0].velocity_kms;
    const vMax = bins[bins.length - 1].velocity_kms;
    const xOf = (v: number) => padL + ((v - vMin) / Math.max(1, vMax - vMin)) * pw;
    const yOf = (f: number) => padT + (1 - Math.min(1.05, Math.max(0, f)) / 1.05) * ph;

    // Grid
    ctx.strokeStyle = pal.grid;
    ctx.lineWidth = 1;
    for (let i = 0; i <= 4; i++) {
      const y = padT + (i / 4) * ph;
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + pw, y);
      ctx.stroke();
    }

    // Systemic v=0 vertical guide
    const x0 = xOf(0);
    if (x0 >= padL && x0 <= padL + pw) {
      ctx.save();
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = pal.axis;
      ctx.beginPath();
      ctx.moveTo(x0, padT);
      ctx.lineTo(x0, padT + ph);
      ctx.stroke();
      ctx.restore();
    }

    // Intrinsic line (dashed)
    ctx.save();
    ctx.setLineDash([5, 4]);
    ctx.strokeStyle = pal.secondary;
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    bins.forEach((b, i) => {
      const x = xOf(b.velocity_kms);
      const y = yOf(b.flux_intrinsic_normalized);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();
    ctx.restore();

    // Emergent spectrum filled area
    ctx.fillStyle = pal.primaryFill;
    ctx.beginPath();
    ctx.moveTo(xOf(bins[0].velocity_kms), padT + ph);
    bins.forEach((b) => ctx.lineTo(xOf(b.velocity_kms), yOf(b.flux_normalized)));
    ctx.lineTo(xOf(bins[bins.length - 1].velocity_kms), padT + ph);
    ctx.closePath();
    ctx.fill();

    // Emergent spectrum stroke
    ctx.strokeStyle = pal.primary;
    ctx.lineWidth = 2;
    ctx.beginPath();
    bins.forEach((b, i) => {
      const x = xOf(b.velocity_kms);
      const y = yOf(b.flux_normalized);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    if (this.uploadedSpectrumOverlay && this.uploadedSpectrumOverlay.xs.length > 0) {
      ctx.fillStyle = pal.accent;
      ctx.strokeStyle = pal.accent;
      for (let i = 0; i < this.uploadedSpectrumOverlay.xs.length; i += 1) {
        const vx = this.uploadedSpectrumOverlay.xs[i];
        const fy = this.uploadedSpectrumOverlay.ys[i];
        if (vx < vMin || vx > vMax) continue;
        ctx.beginPath();
        ctx.arc(xOf(vx), yOf(fy), 2.5, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Axes
    ctx.strokeStyle = pal.axis;
    ctx.lineWidth = 1;
    ctx.strokeRect(padL, padT, pw, ph);

    ctx.fillStyle = pal.text;
    ctx.font = `11px ${UI_MONO}`;
    ctx.textAlign = 'center';
    for (let i = 0; i <= 4; i++) {
      const v = vMin + (i / 4) * (vMax - vMin);
      ctx.fillText(`${Math.round(v)}`, xOf(v), padT + ph + 15);
    }
    ctx.fillText('Velocity Offset (km/s)', padL + pw / 2, h - 6);

    ctx.textAlign = 'right';
    ctx.fillText('1.0', padL - 6, yOf(1.0) + 4);
    ctx.fillText('0.5', padL - 6, yOf(0.5) + 4);
    ctx.fillText('0.0', padL - 6, padT + ph + 4);

    // Legend
    ctx.textAlign = 'left';
    ctx.fillStyle = pal.primary;
    ctx.fillText('Emergent', padL + 8, padT + 14);
    ctx.fillStyle = pal.secondary;
    ctx.fillText('Intrinsic (dashed)', padL + 78, padT + 14);
    if (this.uploadedSpectrumOverlay && this.uploadedSpectrumOverlay.xs.length > 0) {
      ctx.fillStyle = pal.accent;
      ctx.fillText('Uploaded', padL + 206, padT + 14);
    }
  }

  private drawSbCanvas(): void {
    if (this.activeDiagTab === 'lab') return;
    const canvas = this.el.querySelector<HTMLCanvasElement>('[data-thor-sb-canvas]');
    if (!canvas || !this.result || this.result.sb_profile.length === 0) return;
    const setup = prepareHiDpiCanvas(canvas, { minSize: 16 });
    if (!setup) return;
    const { ctx, w, h } = setup;
    const pal = this.getCanvasPalette();

    ctx.fillStyle = pal.bg;
    ctx.fillRect(0, 0, w, h);

    const padL = 54;
    const padR = 16;
    const padT = 18;
    const padB = 36;
    const pw = Math.max(10, w - padL - padR);
    const ph = Math.max(10, h - padT - padB);

    const bins = this.result.sb_profile;
    const rMax = Math.max(1, this.result.request.r_outer_kpc);
    const populated = bins.filter((b) => b.escaped_photons > 0);
    const yMaxVal = populated.length > 0 ? Math.max(...populated.map((b) => b.log10_sb)) + 0.4 : -16;
    const yMinVal = yMaxVal - 4.5;

    const xOf = (r: number) => padL + (r / rMax) * pw;
    const yOf = (logSb: number) =>
      padT + (1 - (Math.max(yMinVal, Math.min(yMaxVal, logSb)) - yMinVal) / Math.max(0.5, yMaxVal - yMinVal)) * ph;

    // Grid
    ctx.strokeStyle = pal.grid;
    ctx.lineWidth = 1;
    for (let i = 0; i <= 4; i++) {
      const y = padT + (i / 4) * ph;
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + pw, y);
      ctx.stroke();
    }

    // SB(r) curve
    ctx.strokeStyle = pal.accent;
    ctx.lineWidth = 2;
    ctx.beginPath();
    let started = false;
    for (const b of bins) {
      if (b.escaped_photons === 0) continue;
      const x = xOf(b.r_proj_kpc);
      const y = yOf(b.log10_sb);
      if (!started) {
        ctx.moveTo(x, y);
        started = true;
      } else {
        ctx.lineTo(x, y);
      }
    }
    ctx.stroke();

    // Points
    ctx.fillStyle = pal.accent;
    for (const b of bins) {
      if (b.escaped_photons === 0) continue;
      ctx.beginPath();
      ctx.arc(xOf(b.r_proj_kpc), yOf(b.log10_sb), 3, 0, Math.PI * 2);
      ctx.fill();
    }

    // Axes
    ctx.strokeStyle = pal.axis;
    ctx.lineWidth = 1;
    ctx.strokeRect(padL, padT, pw, ph);

    ctx.fillStyle = pal.text;
    ctx.font = `11px ${UI_MONO}`;
    ctx.textAlign = 'center';
    for (let i = 0; i <= 4; i++) {
      const r = (i / 4) * rMax;
      ctx.fillText(`${Math.round(r)}`, xOf(r), padT + ph + 15);
    }
    ctx.fillText('Projected Impact Parameter r (kpc)', padL + pw / 2, h - 6);

    ctx.textAlign = 'right';
    for (let i = 0; i <= 3; i++) {
      const val = yMinVal + (i / 3) * (yMaxVal - yMinVal);
      ctx.fillText(val.toFixed(1), padL - 6, yOf(val) + 4);
    }

    ctx.textAlign = 'left';
    ctx.fillStyle = pal.accent;
    drawMathText(
      ctx,
      `log_{10} SB (erg s^{-1} cm^{-2} arcsec^{-2})   r_{s} = ${this.result.diagnostics.sb_scale_length_kpc.toFixed(1)} kpc`,
      padL + 8,
      padT + 14,
      { color: pal.accent, align: 'left' },
    );
  }
}
