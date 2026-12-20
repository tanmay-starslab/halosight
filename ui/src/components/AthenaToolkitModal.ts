import '../styles/athena-toolkit-modal.css';
import { API_BASE } from '../api/client';
import { copyTextToClipboard } from '../lib/kinematics';
import { store } from '../state/store';
import { escapeHtml } from '../utils/mathFormat';
import { uisfx } from '../utils/uisfx';
import { UI_SANS, UI_MONO } from '../utils/typography';

import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { bindRovingTablist, syncRovingTablistState } from '../lib/rovingTablist';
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
import { openPopoutWindow } from '../lib/popoutWindow';
export type AthenaPresetId =
  | 'sod_shock_tube'
  | 'brio_wu_mhd'
  | 'sedov_taylor_blast'
  | 'kelvin_helmholtz';

export type AthenaRiemannSolver = 'hll' | 'hlld';
export type AthenaSlopeLimiter = 'mc' | 'minmod' | 'none';
export type AthenaTabId = 'field' | 'diagnostics' | 'decks' | 'lab';
export type AthenaField2DKey = 'rho' | 'pressure' | 'speed' | 'b_mag';

export interface AthenaPresetSpec {
  readonly label: string;
  readonly dimensions: 1 | 2;
  readonly riemann_solver: AthenaRiemannSolver;
  readonly slope_limiter: AthenaSlopeLimiter;
  readonly nx: number;
  readonly ny: number;
  readonly gamma: number;
  readonly cfl: number;
  readonly t_end: number;
  readonly b0: number;
  readonly perturbation: number;
  readonly max_steps: number;
  readonly summary: string;
}

export const ATHENA_PRESETS: Record<AthenaPresetId, AthenaPresetSpec> = {
  sod_shock_tube: {
    label: 'Sod Shock Tube (1D)',
    dimensions: 1,
    riemann_solver: 'hlld',
    slope_limiter: 'mc',
    nx: 200,
    ny: 1,
    gamma: 1.4,
    cfl: 0.4,
    t_end: 0.2,
    b0: 0.0,
    perturbation: 0.0,
    max_steps: 600,
    summary: '1D hydrodynamic Riemann shock tube with rarefaction, contact, and shock wave.',
  },
  brio_wu_mhd: {
    label: 'Brio-Wu MHD Shock (1D)',
    dimensions: 1,
    riemann_solver: 'hlld',
    slope_limiter: 'mc',
    nx: 200,
    ny: 1,
    gamma: 2.0,
    cfl: 0.4,
    t_end: 0.1,
    b0: 0.75,
    perturbation: 0.0,
    max_steps: 600,
    summary: '1D ideal-MHD shock tube resolving fast rarefaction, compound wave, and slow shock.',
  },
  sedov_taylor_blast: {
    label: 'Sedov-Taylor Blast (2D)',
    dimensions: 2,
    riemann_solver: 'hll',
    slope_limiter: 'minmod',
    nx: 48,
    ny: 48,
    gamma: 1.6667,
    cfl: 0.35,
    t_end: 0.08,
    b0: 0.0,
    perturbation: 1.0,
    max_steps: 400,
    summary: '2D point explosion forming a self-similar expanding shock shell.',
  },
  kelvin_helmholtz: {
    label: 'Kelvin-Helmholtz (2D)',
    dimensions: 2,
    riemann_solver: 'hlld',
    slope_limiter: 'mc',
    nx: 48,
    ny: 48,
    gamma: 1.6667,
    cfl: 0.35,
    t_end: 0.8,
    b0: 0.0,
    perturbation: 0.05,
    max_steps: 1000,
    summary: '2D magnetized shear-layer instability with optional guide-field stabilization.',
  },
};

interface Profile1DSample {
  x: number;
  rho: number;
  vx: number;
  vy: number;
  pressure: number;
  bx: number;
  by: number;
  mach: number;
  plasma_beta: number;
}

interface Grid2DSnapshot {
  nx: number;
  ny: number;
  x_min: number;
  x_max: number;
  y_min: number;
  y_max: number;
  rho: number[];
  pressure: number[];
  speed: number[];
  b_mag: number[];
}

interface ConservationDiagnostics {
  initial_mass: number;
  final_mass: number;
  mass_rel_error: number;
  initial_momentum_x: number;
  final_momentum_x: number;
  momentum_x_abs_error: number;
  initial_total_energy: number;
  final_total_energy: number;
  energy_rel_error: number;
  thermal_energy: number;
  kinetic_energy: number;
  magnetic_energy: number;
  max_div_b: number;
  peak_density: number;
  min_density: number;
  peak_mach: number;
  min_plasma_beta: number;
  steps_taken: number;
  time_reached: number;
  last_dt: number;
  boundary_condition: string;
  reached_t_end: boolean;
}

interface AthenaRunConfig {
  preset: AthenaPresetId;
  run_name: string;
  riemann_solver: AthenaRiemannSolver;
  slope_limiter: AthenaSlopeLimiter;
  nx: number;
  ny: number;
  gamma: number;
  cfl: number;
  t_end: number;
  b0: number;
  perturbation: number;
  max_steps: number;
}

interface AthenaRunResponse {
  toolkit_id: string;
  engine_mode: string;
  preset: AthenaPresetId;
  preset_label: string;
  dimensions: number;
  config: AthenaRunConfig;
  diagnostics: ConservationDiagnostics;
  profile_1d: Profile1DSample[];
  grid_2d: Grid2DSnapshot | null;
  athinput: string;
  pluto_ini: string;
  bibtex: string;
}

interface AthenaBridgeStatus {
  toolkit_id: string;
  native_engine: string;
  native_available: boolean;
  athena_available: boolean;
  athena_version: string | null;
  pluto_available: boolean;
  pluto_version: string | null;
  athena_read_available?: boolean;
  athena_read_version?: string | null;
  pypluto_available?: boolean;
  pypluto_version?: string | null;
  yt_available?: boolean;
  yt_version?: string | null;
  yt_env_group?: string | null;
  external_bridge_ready: boolean;
  install_hint: string;
}

interface AthenaUploadInspectResult {
  upload_ref?: string;
  summary?: string;
  h5_groups?: string[];
  h5_datasets?: Array<{ path: string; shape: number[]; dtype: string }>;
  detected_params?: Record<string, unknown>;
}

export interface AthenaToolkitModalOptions {
  onNotify?: (msg: string, sub?: string) => void;
}

export function formatFinite(value: number | undefined | null, digits = 3): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 'N/A';
  return value.toFixed(digits);
}

export function formatSciFinite(value: number | undefined | null, digits = 2): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 'N/A';
  if (value === 0) return '0.00e+0';
  return value.toExponential(digits);
}

function resolvePresetAlias(raw: string | null | undefined): AthenaPresetId | null {
  if (!raw) return null;
  const key = raw.trim().toLowerCase().replace(/-/g, '_');
  if (key in ATHENA_PRESETS) return key as AthenaPresetId;
  if (key === 'sod' || key === 'sod_shock') return 'sod_shock_tube';
  if (key === 'brio_wu' || key === 'briowu') return 'brio_wu_mhd';
  if (key === 'sedov' || key === 'sedov_taylor' || key === 'blast') return 'sedov_taylor_blast';
  if (key === 'kh') return 'kelvin_helmholtz';
  return null;
}

/** Inferno-inspired perceptually uniform RGB colormap for 2D MHD fields. */
function infernoColor(t: number): [number, number, number] {
  const x = Math.max(0, Math.min(1, t));
  const stops: readonly [number, number, number][] = [
    [12, 10, 32],
    [72, 18, 102],
    [152, 40, 102],
    [221, 88, 54],
    [249, 166, 32],
    [252, 244, 164],
  ];
  const scaled = x * (stops.length - 1);
  const idx = Math.min(stops.length - 2, Math.floor(scaled));
  const frac = scaled - idx;
  const a = stops[idx];
  const b = stops[idx + 1];
  return [
    Math.round(a[0] + (b[0] - a[0]) * frac),
    Math.round(a[1] + (b[1] - a[1]) * frac),
    Math.round(a[2] + (b[2] - a[2]) * frac),
  ];
}

export class AthenaToolkitModal {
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
  private readonly opts: AthenaToolkitModalOptions;
  private domInitialized = false;
  private openState = false;
  private popoutMode = false;
  private activeTab: AthenaTabId = 'field';
  private labView: LabView | null = null;
  private activePreset: AthenaPresetId = 'brio_wu_mhd';
  private activeField2D: AthenaField2DKey = 'rho';
  private loading = false;
  private errorMsg: string | null = null;
  private result: AthenaRunResponse | null = null;
  private bridgeStatus: AthenaBridgeStatus | null = null;
  private bridgeProbed = false;
  private activeEngineMode: EngineProvenanceMode = 'analytical_preview';
  private activeUpstreamEngine: string | null = null;
  private envReady = false;
  private upstreamVersion: string | null = null;
  private upstreamResult: Record<string, unknown> | null = null;
  private uploadedDataset: UploadedToolkitDataset | null = null;
  private uploadInspectResult: AthenaUploadInspectResult | null = null;
  private upstreamDatasetPath = '';
  private installBusy = false;
  private unsubTheme: (() => void) | null = null;
  private runTimer: number | null = null;
  private runAbortController: AbortController | null = null;
  private bridgeAbortController: AbortController | null = null;
  private upstreamAbortController: AbortController | null = null;
  private runRequestGen = 0;
  private resizeObserver: ResizeObserver | null = null;

  private config: AthenaRunConfig = {
    preset: 'brio_wu_mhd',
    run_name: 'brio_wu_mhd',
    riemann_solver: 'hlld',
    slope_limiter: 'mc',
    nx: 200,
    ny: 1,
    gamma: 2.0,
    cfl: 0.4,
    t_end: 0.1,
    b0: 0.75,
    perturbation: 0.0,
    max_steps: 600,
  };

  private fieldCanvas: HTMLCanvasElement | null = null;
  private energyCanvas: HTMLCanvasElement | null = null;
  private kpiStripEl: HTMLElement | null = null;
  private diagTableEl: HTMLElement | null = null;
  private athinputPreEl: HTMLElement | null = null;
  private plutoPreEl: HTMLElement | null = null;
  private bibtexPreEl: HTMLElement | null = null;
  private statusEl: HTMLElement | null = null;
  private bridgeBadgeEl: HTMLElement | null = null;
  private field2dBarEl: HTMLElement | null = null;
  private previouslyFocused: HTMLElement | null = null;

  constructor(opts: AthenaToolkitModalOptions = {}) {
    this.opts = opts;
    this.el = document.createElement('div');
    this.el.className = 'modal-overlay athena-modal-overlay';
    this.el.hidden = true;
    this.el.setAttribute('role', 'dialog');
    this.el.setAttribute('aria-modal', 'true');
    this.el.setAttribute('aria-hidden', 'true');
    this.el.setAttribute('aria-label', 'Athena++ / PLUTO Grid MHD Simulation');
    document.body.appendChild(this.el);
  }

  public isOpen(): boolean {
    return this.openState;
  }

  public open(options?: { popout?: boolean; preset?: string | null; presetId?: string | null }): void {
    const active = document.activeElement;
    this.previouslyFocused =
      active instanceof HTMLElement && active !== document.body ? active : null;
    this.popoutMode = Boolean(options?.popout);
    const requestedPreset = resolvePresetAlias(options?.presetId ?? options?.preset);
    if (requestedPreset) {
      this.applyPreset(requestedPreset, false);
    }
    this.ensureDom();
    this.syncControlsFromConfig();
    this.el.hidden = false;
    this.el.classList.add('open');
    this.el.setAttribute('aria-hidden', 'false');
    this.el.classList.toggle('toolkit-popout-overlay', this.popoutMode);
    this.openState = true;
    (this.focusTrap ??= new ModalFocusTrap(this.el, {
      onEscape: () => {
        // Handle Escape key dismissal unless running in pop-out window mode
        if (!this.popoutMode) {
          this.close();
        }
      },
    })).activate();
    const dialog = this.el.querySelector<HTMLElement>('.athena-modal-card, .modal-card') ?? this.el;
    if (!dialog.hasAttribute('tabindex')) dialog.setAttribute('tabindex', '-1');
    const firstFocusable = dialog.querySelector<HTMLElement>(
      'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    );
    (firstFocusable ?? dialog).focus();
    uisfx.play('popover-open');
    if (!this.bridgeProbed) {
      this.bridgeProbed = true;
      void this.probeBridgeStatus();
    }
    void this.runSimulation();
    this._bindRovingTablists();
    if (this.activeTab === 'lab') {
      this.switchTab('lab');
    }
  }

  public close(opts?: { silent?: boolean }): void {
    this._unbindRovingTablists();
    this.disposeLabView();
    if (this.runTimer !== null) {
      window.clearTimeout(this.runTimer);
      this.runTimer = null;
    }
    this.runAbortController?.abort();
    this.runAbortController = null;
    this.bridgeAbortController?.abort();
    this.bridgeAbortController = null;
    this.upstreamAbortController?.abort();
    this.upstreamAbortController = null;
    this.openState = false;
    this.el.hidden = true;
    this.el.classList.remove('open');
    this.el.setAttribute('aria-hidden', 'true');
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
  }

  public destroy(): void {
    this._unbindRovingTablists();
    this.disposeLabView();
    this.close();
    this.focusTrap?.destroy();
    if (this.unsubTheme) {
      this.unsubTheme();
      this.unsubTheme = null;
    }
    if (this.resizeObserver) {
      this.resizeObserver.disconnect();
      this.resizeObserver = null;
    }
    this.el.remove();
  }

  private applyPreset(presetId: AthenaPresetId, triggerRun: boolean): void {
    const p = ATHENA_PRESETS[presetId];
    this.activePreset = presetId;
    this.config = {
      preset: presetId,
      run_name: presetId,
      riemann_solver: p.riemann_solver,
      slope_limiter: p.slope_limiter,
      nx: p.nx,
      ny: p.ny,
      gamma: p.gamma,
      cfl: p.cfl,
      t_end: p.t_end,
      b0: p.b0,
      perturbation: p.perturbation,
      max_steps: p.max_steps,
    };
    if (this.domInitialized) {
      this.syncControlsFromConfig();
    }
    if (triggerRun) {
      void this.runSimulation();
    }
  }

  private scheduleDebouncedRun(): void {
    if (this.runTimer !== null) {
      window.clearTimeout(this.runTimer);
    }
    this.runTimer = window.setTimeout(() => {
      this.runTimer = null;
      void this.runSimulation();
    }, 160);
  }

  private async probeBridgeStatus(refresh = false): Promise<void> {
    this.bridgeAbortController?.abort();
    const controller = new AbortController();
    this.bridgeAbortController = controller;
    try {
      const qs = refresh ? '?refresh=1' : '';
      const [resp, envReady] = await Promise.all([
        fetch(`${API_BASE}/api/toolkits/athena/status${qs}`, {
          signal: controller.signal,
        }),
        probeToolkitEnvReady('cgm', { signal: controller.signal }),
      ]);
      if (controller.signal.aborted) return;
      this.envReady = envReady;
      if (resp.ok) {
        this.bridgeStatus = (await resp.json()) as AthenaBridgeStatus;
      }
      this.renderBridgeBadge();
    } catch {
      this.renderBridgeBadge();
    }
  }

  private async runSimulation(): Promise<void> {
    this.runAbortController?.abort();
    const controller = new AbortController();
    this.runAbortController = controller;
    const reqGen = ++this.runRequestGen;

    this.loading = true;
    this.errorMsg = null;
    this.renderStatus();
    if (!this.result) {
      this.renderColdSkeletons();
    }

    try {
      const resp = await fetch(`${API_BASE}/api/toolkits/athena/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(this.config),
        signal: controller.signal,
      });
      if (reqGen !== this.runRequestGen) return;

      if (!resp.ok) {
        let msg = `Solver returned HTTP ${resp.status}`;
        try {
          const errJson = (await resp.json()) as { error?: string };
          if (errJson.error) msg = errJson.error;
        } catch {
          // keep fallback status text
        }
        throw new Error(msg);
      }

      const data = (await resp.json()) as AthenaRunResponse;
      if (reqGen !== this.runRequestGen) return;
      this.result = data;
      this.activeEngineMode = 'analytical_preview';
      this.activeUpstreamEngine = null;
      this.renderBridgeBadge();
      this.loading = false;
      this.errorMsg = null;
      this.renderAllOutputs();
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError') return;
      if (reqGen !== this.runRequestGen) return;
      this.loading = false;
      this.errorMsg = err instanceof Error ? err.message : 'Simulation failed';
      if (!this.result) {
        this.clearColdSkeletons();
      }
      this.renderStatus();
    }
  }

  private ensureDom(): void {
    if (this.domInitialized) return;
    this.domInitialized = true;

    const presetButtons = (Object.entries(ATHENA_PRESETS) as [AthenaPresetId, AthenaPresetSpec][])
      .map(
        ([id, spec]) =>
          `<button type="button" class="athena-preset-btn" data-cursor="pointer" data-preset="${escapeHtml(id)}">${escapeHtml(spec.label)}</button>`,
      )
      .join('');

    if (typeof document !== 'undefined' && typeof document.getElementById === 'function' && document.head && !document.getElementById('cgs-athena-responsive-styles')) {
      const style = document.createElement('style');
      style.id = 'cgs-athena-responsive-styles';
      style.textContent = `
        .athena-modal-card button,
        .athena-modal-card select {
          min-height: 24px;
          min-width: 24px;
        }
        .athena-layout.athena-layout-lab {
          grid-template-columns: 1fr;
        }
        .athena-layout.athena-layout-lab .athena-sidebar,
        .athena-layout.athena-layout-lab .athena-kpi-strip,
        .athena-layout.athena-layout-lab .athena-status-bar {
          display: none;
        }
        [data-theme="light"] .athena-kpi-card,
        [data-theme="light"] .athena-code-block {
          background: var(--bg-surface, #f7f7f2);
          color: var(--text-primary, #111318);
          border-color: var(--border-hairline, rgba(17, 19, 24, 0.14));
        }
        @media (prefers-reduced-motion: reduce) {
          .athena-modal-card *,
          .athena-modal-card *::before,
          .athena-modal-card *::after {
            animation-duration: 0.01ms !important;
            animation-iteration-count: 1 !important;
            transition-duration: 0.01ms !important;
          }
        }
        @media (max-width: 1024px) {
          .athena-layout { grid-template-columns: 1fr !important; overflow-y: auto; }
          .athena-sidebar { max-height: 320px; border-right: none !important; border-bottom: 1px solid var(--border-hairline, rgba(148, 163, 184, 0.2)); }
          .athena-kpi-strip { grid-template-columns: repeat(2, minmax(0, 1fr)) !important; }
        }
      `;
      document.head.appendChild(style);
    }
    this.el.innerHTML = `
      <div class="modal-card athena-modal-card">
        <header class="modal-header athena-header">
          <div class="athena-title-group">
            <h2 class="modal-title">Athena++ / PLUTO Grid MHD</h2>
            <span class="athena-subtitle">Stone et al. (2020) and Mignone et al. (2007)</span>
          </div>
          <div class="athena-header-actions">
            <span class="athena-bridge-badge" data-role="bridge-badge">Analytical Preview</span>
            <button type="button" class="btn-secondary" data-cursor="pointer" data-action="install-env" style="display:none;" data-tooltip="Install managed cgm environment with yt for .athdf post-processing (Athena++ C++ and athena_read require separate local install)">Install Managed Env (cgm)</button>
            <button type="button" class="btn-secondary" data-cursor="pointer" data-action="run-upstream" style="display:none;" data-tooltip="Execute real upstream Athena++/PLUTO binary or .athdf reader (athena_read / yt)">Run Upstream</button>
            <button type="button" class="btn-secondary" data-cursor="pointer" data-action="export-csv" data-tooltip="Export MHD profile or 2D grid as CSV">Export CSV</button>
            <button type="button" class="btn-secondary" data-cursor="pointer" data-action="export-json" data-tooltip="Export simulation results and engine provenance as JSON">Export JSON</button>
            <button type="button" class="btn-secondary athena-popout-btn" data-cursor="pointer" data-action="popout" aria-label="Open in pop-out window">Pop Out</button>
            <button type="button" class="modal-close-btn" data-cursor="pointer" data-action="close" aria-label="Close Athena++ / PLUTO">&times;</button>
          </div>
        </header>

        <div class="athena-layout">
          <aside class="athena-sidebar" aria-label="Simulation controls">
            <section class="athena-section">
              <h3 class="athena-section-title">Canonical Test Problems</h3>
              <div class="athena-preset-grid" role="group" aria-label="MHD problem presets">
                ${presetButtons}
              </div>
            </section>

            <section class="athena-section">
              <h3 class="athena-section-title">Solver and Grid</h3>

              <div class="athena-field-row">
                <label for="athena-run-name-input">Run Identifier</label>
                <input id="athena-run-name-input" type="text" maxlength="64" value="brio_wu_mhd" data-ctrl="run_name" />
              </div>

              <div class="athena-field-row">
                <label for="athena-solver-select">Riemann Solver</label>
                <select id="athena-solver-select" data-cursor="pointer" data-ctrl="riemann_solver">
                  <option value="hlld">HLLD (Miyoshi &amp; Kusano 2005)</option>
                  <option value="hll">HLL (Harten-Lax-van Leer)</option>
                </select>
              </div>

              <div class="athena-field-row">
                <label for="athena-limiter-select">Slope Limiter</label>
                <select id="athena-limiter-select" data-cursor="pointer" data-ctrl="slope_limiter">
                  <option value="mc">MC (2nd-order MUSCL)</option>
                  <option value="minmod">Minmod (TVD)</option>
                  <option value="none">None (1st-order Godunov)</option>
                </select>
              </div>

              <div class="athena-slider-row">
                <div class="athena-slider-head">
                  <label for="athena-nx-range">Grid Cells (Nx)</label>
                  <span class="athena-slider-val" data-val="nx">200</span>
                </div>
                <input id="athena-nx-range" type="range" data-cursor="pointer" min="32" max="512" step="8" value="200" data-ctrl="nx" />
              </div>

              <div class="athena-slider-row" data-role="ny-row" hidden>
                <div class="athena-slider-head">
                  <label for="athena-ny-range">Grid Cells (Ny)</label>
                  <span class="athena-slider-val" data-val="ny">48</span>
                </div>
                <input id="athena-ny-range" type="range" data-cursor="pointer" min="16" max="96" step="8" value="48" data-ctrl="ny" />
              </div>

              <div class="athena-slider-row">
                <div class="athena-slider-head">
                  <label for="athena-gamma-range">Adiabatic Index (&gamma;)</label>
                  <span class="athena-slider-val" data-val="gamma">2.000</span>
                </div>
                <input id="athena-gamma-range" type="range" data-cursor="pointer" min="1.05" max="2.50" step="0.0001" value="2.0" data-ctrl="gamma" />
              </div>

              <div class="athena-slider-row">
                <div class="athena-slider-head">
                  <label for="athena-cfl-range">CFL Number</label>
                  <span class="athena-slider-val" data-val="cfl">0.40</span>
                </div>
                <input id="athena-cfl-range" type="range" data-cursor="pointer" min="0.05" max="0.80" step="0.05" value="0.40" data-ctrl="cfl" />
              </div>

              <div class="athena-slider-row">
                <div class="athena-slider-head">
                  <label for="athena-tend-range">Stop Time (t<sub>end</sub>)</label>
                  <span class="athena-slider-val" data-val="t_end">0.100</span>
                </div>
                <input id="athena-tend-range" type="range" data-cursor="pointer" min="0.005" max="2.50" step="0.005" value="0.10" data-ctrl="t_end" />
              </div>

              <div class="athena-slider-row">
                <div class="athena-slider-head">
                  <label for="athena-b0-range">Guide Field (B<sub>0</sub>)</label>
                  <span class="athena-slider-val" data-val="b0">0.75</span>
                </div>
                <input id="athena-b0-range" type="range" data-cursor="pointer" min="-5.00" max="5.00" step="0.05" value="0.75" data-ctrl="b0" />
              </div>

              <div class="athena-slider-row">
                <div class="athena-slider-head">
                  <label for="athena-pert-range">Blast Energy / Perturbation</label>
                  <span class="athena-slider-val" data-val="perturbation">0.000</span>
                </div>
                <input id="athena-pert-range" type="range" data-cursor="pointer" min="0.00" max="5.00" step="0.005" value="0.00" data-ctrl="perturbation" />
              </div>

              <div class="athena-slider-row">
                <div class="athena-slider-head">
                  <label for="athena-max-steps-range">Max Steps</label>
                  <span class="athena-slider-val" data-val="max_steps">600</span>
                </div>
                <input id="athena-max-steps-range" type="range" data-cursor="pointer" min="50" max="2000" step="50" value="600" data-ctrl="max_steps" />
              </div>

              <div class="athena-field-row">
                <label for="athena-upload-input">User MHD / .athdf / Deck Data</label>
                <input id="athena-upload-input" type="file" accept="${TOOLKIT_UPLOAD_ACCEPT},.ini,.mhd" data-ctrl="upload-file" style="display:none;" />
                <div style="display:flex;gap:6px;">
                  <button type="button" class="btn-secondary" data-cursor="pointer" data-action="upload-file" style="flex:1;">Upload .athdf / CSV / FITS / Deck</button>
                  <button type="button" class="btn-secondary" data-cursor="pointer" data-action="clear-upload" style="display:none;">Clear</button>
                </div>
                <span class="athena-slider-val" data-role="upload-status" style="font-size:11px;white-space:normal;">No user dataset loaded</span>
              </div>

              <div class="athena-field-row">
                <label for="athena-upstream-dataset-input">Local .athdf Dataset Path (optional)</label>
                <input id="athena-upstream-dataset-input" type="text" placeholder="/path/to/blast.out1.00010.athdf" data-ctrl="upstream_dataset_path" />
              </div>

              <div class="athena-run-actions">
                <button type="button" class="btn-primary athena-run-btn" data-cursor="pointer" data-action="run">Run Solver</button>
              </div>
            </section>
          </aside>

          <main class="athena-main">
            <div class="athena-status-bar" data-role="status" aria-live="polite">Ready</div>

            <div class="athena-kpi-strip" data-role="kpi-strip" aria-label="Simulation summary metrics"></div>

            <div class="athena-tabs" role="tablist" aria-label="Athena++ / PLUTO views">
              <button type="button" role="tab" tabindex="0" id="athena-tab-field" aria-controls="athena-panel-field" aria-selected="true" class="athena-tab-btn is-active" data-cursor="pointer" data-tab="field">Profile / 2D Field</button>
              <button type="button" role="tab" tabindex="-1" id="athena-tab-diagnostics" aria-controls="athena-panel-diagnostics" aria-selected="false" class="athena-tab-btn" data-cursor="pointer" data-tab="diagnostics">Conservation &amp; Energy</button>
              <button type="button" role="tab" tabindex="-1" id="athena-tab-decks" aria-controls="athena-panel-decks" aria-selected="false" class="athena-tab-btn" data-cursor="pointer" data-tab="decks">athinput / pluto.ini / BibTeX</button>
              <button type="button" role="tab" tabindex="-1" id="athena-tab-lab" aria-controls="athena-panel-lab" aria-selected="false" class="athena-tab-btn" data-cursor="pointer" data-tab="lab" data-tooltip="Runs Athena++ or athena_read on your .athdf snapshot or parameters">Your data</button>
            </div>

            <section id="athena-panel-field" role="tabpanel" aria-labelledby="athena-tab-field" class="athena-panel" data-panel="field">
              <div class="athena-field2d-bar" data-role="field2d-bar" hidden>
                <span class="athena-field2d-label">2D Field:</span>
                <button type="button" class="athena-chip is-active" data-cursor="pointer" aria-pressed="true" data-field2d="rho">Density (&rho;)</button>
                <button type="button" class="athena-chip" data-cursor="pointer" aria-pressed="false" data-field2d="pressure">Pressure (P)</button>
                <button type="button" class="athena-chip" data-cursor="pointer" aria-pressed="false" data-field2d="speed">Speed (|v|)</button>
                <button type="button" class="athena-chip" data-cursor="pointer" aria-pressed="false" data-field2d="b_mag">Magnetic (|B|)</button>
              </div>
              <div class="athena-canvas-wrap">
                <canvas role="img" class="athena-canvas" data-cursor="crosshair" data-role="field-canvas" aria-label="MHD simulation field plot"></canvas>
              </div>
            </section>

            <section id="athena-panel-diagnostics" role="tabpanel" aria-labelledby="athena-tab-diagnostics" class="athena-panel" data-panel="diagnostics" hidden>
              <div class="athena-canvas-wrap athena-energy-wrap">
                <canvas role="img" class="athena-canvas" data-cursor="crosshair" data-role="energy-canvas" aria-label="Energy partition bar chart"></canvas>
              </div>
              <div class="athena-diag-table-wrap" data-role="diag-table"></div>
            </section>

            <section id="athena-panel-decks" role="tabpanel" aria-labelledby="athena-tab-decks" class="athena-panel" data-panel="decks" hidden>
              <div class="athena-deck-block">
                <div class="athena-deck-toolbar">
                  <span>Athena++ Input Deck (athinput)</span>
                  <div class="athena-deck-btns">
                    <button type="button" class="btn-secondary" data-cursor="pointer" data-copy="athinput">Copy</button>
                    <button type="button" class="btn-secondary" data-cursor="pointer" data-download="athinput">Download</button>
                  </div>
                </div>
                <pre class="athena-code-block" data-role="athinput-pre"></pre>
              </div>

              <div class="athena-deck-block">
                <div class="athena-deck-toolbar">
                  <span>PLUTO 4.4 Input Deck (pluto.ini)</span>
                  <div class="athena-deck-btns">
                    <button type="button" class="btn-secondary" data-cursor="pointer" data-copy="pluto">Copy</button>
                    <button type="button" class="btn-secondary" data-cursor="pointer" data-download="pluto">Download</button>
                  </div>
                </div>
                <pre class="athena-code-block" data-role="pluto-pre"></pre>
              </div>

              <div class="athena-deck-block">
                <div class="athena-deck-toolbar">
                  <span>BibTeX Citations</span>
                  <div class="athena-deck-btns">
                    <button type="button" class="btn-secondary" data-cursor="pointer" data-copy="bibtex">Copy</button>
                  </div>
                </div>
                <pre class="athena-code-block athena-bib-block" data-role="bibtex-pre"></pre>
              </div>
            </section>

            <section id="athena-panel-lab" role="tabpanel" aria-labelledby="athena-tab-lab" class="athena-panel" data-panel="lab" hidden></section>
          </main>
        </div>
      </div>
    `;

    this.fieldCanvas = this.el.querySelector('[data-role="field-canvas"]');
    this.energyCanvas = this.el.querySelector('[data-role="energy-canvas"]');
    this.kpiStripEl = this.el.querySelector('[data-role="kpi-strip"]');
    this.diagTableEl = this.el.querySelector('[data-role="diag-table"]');
    this.athinputPreEl = this.el.querySelector('[data-role="athinput-pre"]');
    this.plutoPreEl = this.el.querySelector('[data-role="pluto-pre"]');
    this.bibtexPreEl = this.el.querySelector('[data-role="bibtex-pre"]');
    this.statusEl = this.el.querySelector('[data-role="status"]');
    this.bridgeBadgeEl = this.el.querySelector('[data-role="bridge-badge"]');
    this.field2dBarEl = this.el.querySelector('[data-role="field2d-bar"]');

    this.renderColdSkeletons();
    this.bindEvents();

    this.unsubTheme = store.subscribe(() => {
      if (this.openState && this.result && this.activeTab !== 'lab') {
        this.drawFieldCanvas();
        this.drawEnergyCanvas();
      }
    });

    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => {
        if (this.openState && this.result) {
          if (this.activeTab === 'field') this.drawFieldCanvas();
          if (this.activeTab === 'diagnostics') this.drawEnergyCanvas();
        }
      });
      const mainEl = this.el.querySelector('.athena-main');
      if (mainEl) this.resizeObserver.observe(mainEl);
    }
  }

  private renderColdSkeletons(): void {
    if (this.kpiStripEl) {
      this.kpiStripEl.innerHTML = `<div style="grid-column: 1 / -1;">${renderSkeletonCardStack({
        label: 'Loading Athena++ and PLUTO MHD summary metrics',
        cards: [
          { titleWidth: 44, lineWidths: [76, 58], compact: true },
          { titleWidth: 38, lineWidths: [70, 52], compact: true },
        ],
      })}</div>`;
    }
    if (this.diagTableEl) {
      this.diagTableEl.innerHTML = renderSkeletonLines({
        label: 'Loading Athena++ and PLUTO conservation diagnostics',
        widths: [50, 86, 74, 62],
        includeTitle: true,
        compact: true,
      });
    }
    if (this.athinputPreEl) {
      this.athinputPreEl.innerHTML = renderSkeletonLines({
        label: 'Loading Athena++ athinput deck preview',
        widths: [56, 84, 72, 60],
        includeTitle: true,
        compact: true,
      });
    }
    if (this.plutoPreEl) {
      this.plutoPreEl.innerHTML = renderSkeletonLines({
        label: 'Loading PLUTO 4.4 pluto.ini deck preview',
        widths: [52, 80, 68, 58],
        includeTitle: true,
        compact: true,
      });
    }
    if (this.bibtexPreEl) {
      this.bibtexPreEl.innerHTML = renderSkeletonLines({
        label: 'Loading Athena++ and PLUTO BibTeX citations',
        widths: [44, 76, 64],
        includeTitle: true,
        compact: true,
      });
    }
  }

  private clearColdSkeletons(): void {
    if (this.kpiStripEl) this.kpiStripEl.innerHTML = '';
    if (this.diagTableEl) this.diagTableEl.innerHTML = '';
    if (this.athinputPreEl) this.athinputPreEl.textContent = 'Athena++ athinput preview unavailable.';
    if (this.plutoPreEl) this.plutoPreEl.textContent = 'PLUTO 4.4 pluto.ini preview unavailable.';
    if (this.bibtexPreEl) this.bibtexPreEl.textContent = 'Athena++ / PLUTO BibTeX unavailable.';
  }

  private bindEvents(): void {
    this.el.addEventListener('click', (e) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;
      if (target === this.el && !this.popoutMode) {
        this.close();
        return;
      }

      const actionBtn = target.closest<HTMLElement>('[data-action]');
      if (actionBtn) {
        const action = actionBtn.dataset.action;
        if (action === 'close') {
          this.close();
        } else if (action === 'run') {
          void this.runSimulation();
        } else if (action === 'install-env') {
          void this.installManagedEnv();
        } else if (action === 'run-upstream') {
          void this.runUpstreamCheck();
        } else if (action === 'upload-file') {
          this.el.querySelector<HTMLInputElement>('[data-ctrl="upload-file"]')?.click();
        } else if (action === 'clear-upload') {
          this.uploadedDataset = null;
          this.uploadInspectResult = null;
          this.syncUploadUi();
          if (this.result) this.drawFieldCanvas();
        } else if (action === 'export-csv') {
          this.exportCsv();
        } else if (action === 'export-json') {
          this.exportJson();
        } else if (action === 'popout') {
          const url = new URL(window.location.href);
          url.searchParams.delete('workspace');
          url.searchParams.set('toolkit', 'athena');
          url.searchParams.set('popout', '1');
          const win = openPopoutWindow(url.toString());
          if (win) win.opener = null;
        }
        return;
      }

      const presetBtn = target.closest<HTMLElement>('[data-preset]');
      if (presetBtn?.dataset.preset && presetBtn.dataset.preset in ATHENA_PRESETS) {
        this.applyPreset(presetBtn.dataset.preset as AthenaPresetId, true);
        return;
      }

      const tabBtn = target.closest<HTMLElement>('[data-tab]');
      if (tabBtn?.dataset.tab) {
        this.switchTab(tabBtn.dataset.tab as AthenaTabId);
        return;
      }

      const fieldBtn = target.closest<HTMLElement>('[data-field2d]');
      if (fieldBtn?.dataset.field2d) {
        this.activeField2D = fieldBtn.dataset.field2d as AthenaField2DKey;
        this.el.querySelectorAll<HTMLElement>('[data-field2d]').forEach((b) => {
          const active = b.dataset.field2d === this.activeField2D;
          b.classList.toggle('is-active', active);
          b.setAttribute('aria-pressed', active ? 'true' : 'false');
        });
        this.drawFieldCanvas();
        return;
      }

      const copyBtn = target.closest<HTMLElement>('[data-copy]');
      if (copyBtn?.dataset.copy && this.result) {
        const kind = copyBtn.dataset.copy;
        const text =
          kind === 'athinput'
            ? this.result.athinput
            : kind === 'pluto'
              ? this.result.pluto_ini
              : this.result.bibtex;
        void copyTextToClipboard(text).then((ok) => {
          this.opts.onNotify?.(ok ? 'Copied to clipboard' : 'Copy unavailable', kind);
        });
        return;
      }

      const dlBtn = target.closest<HTMLElement>('[data-download]');
      if (dlBtn?.dataset.download && this.result) {
        const kind = dlBtn.dataset.download;
        const rawText = kind === 'athinput' ? this.result.athinput : this.result.pluto_ini;
        const note = this.uploadedDataset
          ? `# Uploaded user dataset: ${this.uploadedDataset.summary}\n`
          : '';
        const filename = kind === 'athinput' ? `athinput.${this.config.preset}` : 'pluto.ini';
        exportToolkitScript(filename, `${note}${rawText}`);
      }
    });

    this.el.addEventListener('change', (e) => {
      const target = e.target as HTMLInputElement | HTMLSelectElement | null;
      const ctrl = target?.dataset.ctrl;
      if (!ctrl) return;
      if (ctrl === 'upload-file' && target instanceof HTMLInputElement) {
        const file = target.files?.[0];
        if (file) void this.handleUploadedFile(file);
        target.value = '';
        return;
      }
      if (ctrl === 'riemann_solver') {
        this.config.riemann_solver = target.value as AthenaRiemannSolver;
        void this.runSimulation();
      } else if (ctrl === 'slope_limiter') {
        this.config.slope_limiter = target.value as AthenaSlopeLimiter;
        void this.runSimulation();
      }
    });

    this.el.addEventListener('input', (e) => {
      const target = e.target as HTMLInputElement | null;
      const ctrl = target?.dataset.ctrl;
      if (!ctrl) return;
      if (ctrl === 'run_name') {
        this.config.run_name = target.value.trim() || this.activePreset;
        this.scheduleDebouncedRun();
        return;
      }
      if (ctrl === 'upstream_dataset_path') {
        this.upstreamDatasetPath = target.value.trim();
        return;
      }
      if (target.type !== 'range') return;
      const val = Number(target.value);
      if (!Number.isFinite(val)) return;

      if (ctrl === 'nx') {
        this.config.nx = Math.round(val);
      } else if (ctrl === 'ny') {
        this.config.ny = Math.round(val);
      } else if (ctrl === 'gamma') {
        this.config.gamma = val;
      } else if (ctrl === 'cfl') {
        this.config.cfl = val;
      } else if (ctrl === 't_end') {
        this.config.t_end = val;
      } else if (ctrl === 'b0') {
        this.config.b0 = val;
      } else if (ctrl === 'perturbation') {
        this.config.perturbation = val;
      } else if (ctrl === 'max_steps') {
        this.config.max_steps = Math.round(val);
      }
      this.updateSliderLabels();
      this.scheduleDebouncedRun();
    });
  }

  private ensureLabViewMounted(): void {
    const host = this.el.querySelector<HTMLElement>('#athena-panel-lab');
    if (!host) return;
    if (!this.labView) {
      this.labView = new LabView('athena', {
        onNotify: this.opts.onNotify,
        onOpenBuiltin: () => this.switchTab('field'),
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

  private switchTab(tab: AthenaTabId): void {
    this.activeTab = tab;
    syncRovingTablistState(Array.from(this.el.querySelectorAll<HTMLElement>('[data-tab]')), (btn) => btn.dataset.tab === tab);
    this.el.querySelectorAll<HTMLElement>('[data-tab]').forEach((btn) => {
      btn.classList.toggle('is-active', ((btn) => btn.dataset.tab === tab)(btn));
    });
    const isLab = tab === 'lab';
    this.el.querySelector('.athena-layout')?.classList.toggle('athena-layout-lab', isLab);
    if (this.bridgeBadgeEl) this.bridgeBadgeEl.hidden = isLab;
    this.el.querySelectorAll<HTMLElement>('[data-panel]').forEach((panel) => {
      panel.hidden = panel.dataset.panel !== tab;
    });
    if (isLab) {
      this.ensureLabViewMounted();
      return;
    }
    if (tab === 'field') this.drawFieldCanvas();
    if (tab === 'diagnostics') this.drawEnergyCanvas();
  }

  private syncControlsFromConfig(): void {
    const dim = ATHENA_PRESETS[this.activePreset].dimensions;
    this.el.querySelectorAll<HTMLElement>('[data-preset]').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.preset === this.activePreset);
    });

    const runNameInput = this.el.querySelector<HTMLInputElement>('[data-ctrl="run_name"]');
    if (runNameInput && runNameInput.value !== this.config.run_name) {
      runNameInput.value = this.config.run_name;
    }

    const solverSel = this.el.querySelector<HTMLSelectElement>('[data-ctrl="riemann_solver"]');
    if (solverSel) solverSel.value = this.config.riemann_solver;

    const limSel = this.el.querySelector<HTMLSelectElement>('[data-ctrl="slope_limiter"]');
    if (limSel) limSel.value = this.config.slope_limiter;

    const nxRange = this.el.querySelector<HTMLInputElement>('[data-ctrl="nx"]');
    if (nxRange) {
      nxRange.min = dim === 1 ? '32' : '16';
      nxRange.max = dim === 1 ? '512' : '96';
      nxRange.step = '8';
      nxRange.value = String(this.config.nx);
    }

    const nyRow = this.el.querySelector<HTMLElement>('[data-role="ny-row"]');
    if (nyRow) {
      nyRow.hidden = dim !== 2;
    }
    const nyRange = this.el.querySelector<HTMLInputElement>('[data-ctrl="ny"]');
    if (nyRange) {
      nyRange.disabled = dim !== 2;
      nyRange.value = String(this.config.ny);
    }

    const cflRange = this.el.querySelector<HTMLInputElement>('[data-ctrl="cfl"]');
    if (cflRange) {
      cflRange.max = dim === 1 ? '0.80' : '0.45';
      cflRange.value = String(this.config.cfl);
    }

    const pertRange = this.el.querySelector<HTMLInputElement>('[data-ctrl="perturbation"]');
    if (pertRange) {
      pertRange.min =
        this.activePreset === 'sedov_taylor_blast'
          ? '0.1'
          : this.activePreset === 'kelvin_helmholtz'
            ? '0.005'
            : '0.00';
      pertRange.value = String(this.config.perturbation);
    }

    const setRange = (key: string, val: number) => {
      const el = this.el.querySelector<HTMLInputElement>(`[data-ctrl="${key}"]`);
      if (el) el.value = String(val);
    };
    setRange('gamma', this.config.gamma);
    setRange('t_end', this.config.t_end);
    setRange('b0', this.config.b0);
    setRange('max_steps', this.config.max_steps);
    this.updateSliderLabels();
  }

  private updateSliderLabels(): void {
    const setVal = (key: string, txt: string) => {
      const el = this.el.querySelector<HTMLElement>(`[data-val="${key}"]`);
      if (el) el.textContent = txt;
    };
    const dim = ATHENA_PRESETS[this.activePreset].dimensions;
    setVal('nx', String(this.config.nx));
    setVal('ny', dim === 2 ? String(this.config.ny) : '1');
    setVal('gamma', formatFinite(this.config.gamma, 3));
    setVal('cfl', formatFinite(this.config.cfl, 2));
    setVal('t_end', formatFinite(this.config.t_end, 3));
    setVal('b0', formatFinite(this.config.b0, 2));
    setVal('perturbation', formatFinite(this.config.perturbation, 3));
    setVal('max_steps', String(this.config.max_steps));
  }

  private currentProvenance() {
    const s = this.bridgeStatus;
    let packageLabel = 'yt (.athdf)';
    let envGroup: string | null = 'cgm';
    let upstreamInstalled = false;
    let ver: string | null = this.upstreamVersion;

    if (this.activeEngineMode === 'upstream' && this.activeUpstreamEngine) {
      packageLabel = this.activeUpstreamEngine;
      envGroup = this.activeUpstreamEngine.startsWith('yt')
        ? (s?.yt_env_group ?? 'cgm')
        : null;
      upstreamInstalled = true;
    } else if (s?.athena_available) {
      packageLabel = 'Athena++ binary';
      envGroup = null;
      upstreamInstalled = true;
      ver ??= s.athena_version;
    } else if (s?.pluto_available) {
      packageLabel = 'PLUTO binary';
      envGroup = null;
      upstreamInstalled = true;
      ver ??= s.pluto_version;
    } else if (s?.athena_read_available) {
      packageLabel = 'athena_read';
      envGroup = null;
      upstreamInstalled = true;
      ver ??= s.athena_read_version ?? null;
    } else if (s?.pypluto_available) {
      packageLabel = 'pyPLUTO';
      envGroup = null;
      upstreamInstalled = true;
      ver ??= s.pypluto_version ?? null;
    } else if (s?.yt_available || this.envReady) {
      packageLabel = 'yt (.athdf)';
      envGroup = s?.yt_env_group ?? 'cgm';
      upstreamInstalled = true;
      ver ??= s?.yt_version ?? null;
    }

    return formatEngineProvenance({
      toolkitName: 'Athena++ / PLUTO',
      packageLabel,
      envGroup,
      activeMode: this.activeEngineMode,
      upstreamInstalled,
      upstreamVersion: ver,
      upstreamPrefix: 'Real Upstream',
    });
  }

  private renderBridgeBadge(): void {
    const prov = this.currentProvenance();
    if (this.bridgeBadgeEl) {
      this.bridgeBadgeEl.textContent = prov.badgeText;
      this.bridgeBadgeEl.dataset.tooltip = prov.tooltip;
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
    const st = this.el.querySelector<HTMLElement>('[data-role="upload-status"]');
    const lower = file.name.trim().toLowerCase();
    const isDeckFile =
      lower.endsWith('.ini') ||
      lower.endsWith('.mhd') ||
      lower.startsWith('athinput');
    try {
      let ds: UploadedToolkitDataset;
      if (isDeckFile) {
        const text = await file.text();
        const lineCount = text.split(/\r?\n/).filter((l) => l.trim().length > 0).length;
        ds = {
          filename: file.name,
          format: 'csv',
          columns: [],
          numericColumns: [],
          rows: [],
          rowCount: lineCount,
          metadata: { deck_file: true },
          summary: `${file.name} (Parameter deck): ${lineCount} lines`,
        };
      } else {
        ds = await parseUploadedToolkitFile(file);
      }
      this.uploadedDataset = ds;
      this.uploadInspectResult = null;

      if (ds.format === 'hdf5' || isDeckFile) {
        const uploadName =
          isDeckFile && !lower.includes('.') ? `${file.name}.mhd` : file.name;
        try {
          const buf = await file.arrayBuffer();
          const resp = await fetch(
            `${API_BASE}/api/toolkit-upload/inspect?toolkit=athena&filename=${encodeURIComponent(uploadName)}`,
            {
              method: 'POST',
              body: buf,
            },
          );
          if (resp.ok) {
            const inspected = (await resp.json()) as AthenaUploadInspectResult;
            this.uploadInspectResult = inspected;
            const summaryText = inspected.summary
              ? `${file.name}: ${inspected.summary}`
              : ds.summary;
            this.uploadedDataset = { ...ds, summary: summaryText };
            this.applyInspectedParams(inspected.detected_params);
          }
        } catch {
          // Offline / test fallback retains local parsed summary
        }
      }

      this.syncUploadUi();
      if (this.statusEl) {
        this.statusEl.textContent = `Loaded ${this.uploadedDataset.summary}`;
      }
      this.opts.onNotify?.('Loaded user dataset', this.uploadedDataset.summary);
      if (this.result) this.drawFieldCanvas();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (st) st.textContent = `Upload error: ${msg}`;
      this.opts.onNotify?.('Upload failed', msg);
    }
  }

  private applyInspectedParams(dp: Record<string, unknown> | undefined): void {
    if (!dp) return;
    let changed = false;
    const presetAlias =
      typeof dp.preset === 'string' ? resolvePresetAlias(dp.preset) : null;
    if (presetAlias) {
      this.applyPreset(presetAlias, false);
      changed = true;
    }
    const num = (k: string): number | null => {
      const v = dp[k];
      return typeof v === 'number' && Number.isFinite(v) ? v : null;
    };
    const nx1 = num('nx1');
    if (nx1 !== null && nx1 >= 16) {
      const dim = ATHENA_PRESETS[this.activePreset].dimensions;
      this.config.nx = Math.min(dim === 1 ? 512 : 96, Math.round(nx1));
      changed = true;
    }
    const nx2 = num('nx2');
    if (nx2 !== null && nx2 > 1 && ATHENA_PRESETS[this.activePreset].dimensions === 2) {
      this.config.ny = Math.max(16, Math.min(96, Math.round(nx2)));
      changed = true;
    }
    const gamma = num('gamma');
    if (gamma !== null && gamma >= 1.05 && gamma <= 2.5) {
      this.config.gamma = gamma;
      changed = true;
    }
    const cfl = num('cfl');
    if (cfl !== null && cfl >= 0.05 && cfl <= 0.8) {
      const cflMax = ATHENA_PRESETS[this.activePreset].dimensions === 1 ? 0.8 : 0.45;
      this.config.cfl = Math.min(cflMax, cfl);
      changed = true;
    }
    const tEnd = num('t_end');
    if (tEnd !== null && tEnd >= 0.005 && tEnd <= 2.5) {
      this.config.t_end = tEnd;
      changed = true;
    }
    const maxSteps = num('max_steps');
    if (maxSteps !== null && maxSteps >= 1) {
      this.config.max_steps = Math.min(2000, Math.round(maxSteps));
      changed = true;
    }
    const b0 = num('b0');
    if (b0 !== null && b0 >= -5.0 && b0 <= 5.0) {
      this.config.b0 = b0;
      changed = true;
    }
    const pert = num('perturbation');
    if (pert !== null && pert >= 0.0 && pert <= 5.0) {
      this.config.perturbation = pert;
      changed = true;
    }
    if (changed) {
      this.syncControlsFromConfig();
      void this.runSimulation();
    }
  }

  private syncUploadUi(): void {
    const st = this.el.querySelector<HTMLElement>('[data-role="upload-status"]');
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
      envGroup: 'cgm',
      onProgress: (txt) => {
        if (this.statusEl) this.statusEl.textContent = `Installing cgm env (yt): ${txt.slice(0, 80)}`;
      },
    });
    this.installBusy = false;
    if (btn) btn.disabled = false;
    if (res.ok) {
      this.opts.onNotify?.('Managed cgm environment ready', 'yt installed for .athdf post-processing');
      await this.probeBridgeStatus(true);
    } else {
      if (this.statusEl) this.statusEl.textContent = `Install failed: ${res.error ?? 'Unknown error'}`;
      this.renderBridgeBadge();
    }
  }

  private async runUpstreamCheck(): Promise<void> {
    this.upstreamAbortController?.abort();
    const controller = new AbortController();
    this.upstreamAbortController = controller;
    if (this.statusEl) {
      this.statusEl.textContent = 'Running upstream Athena++ / .athdf execution...';
      this.statusEl.classList.remove('is-error', 'is-warning');
    }
    try {
      const payload: Record<string, unknown> = {
        field: this.activeField2D,
        run_config: this.config,
      };
      if (this.uploadInspectResult?.upload_ref) {
        payload.upload_ref = this.uploadInspectResult.upload_ref;
      } else if (this.upstreamDatasetPath) {
        payload.dataset_path = this.upstreamDatasetPath;
      }

      const resp = await fetch(`${API_BASE}/api/toolkits/athena/upstream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;

      const data = (await resp.json()) as {
        ok?: boolean;
        engine_mode?: string;
        engine_used?: string;
        upstream_version?: string | null;
        message?: string;
        error?: string;
        summary?: string;
        profile_1d?: Profile1DSample[];
        grid_2d?: Grid2DSnapshot | null;
      };
      this.upstreamResult = data as Record<string, unknown>;

      if (resp.ok && data.ok && data.engine_mode === 'upstream') {
        this.activeEngineMode = 'upstream';
        this.activeUpstreamEngine =
          data.engine_used === 'yt' ? 'yt (.athdf)' : String(data.engine_used ?? 'upstream');
        if (data.upstream_version) this.upstreamVersion = data.upstream_version;
        if (
          this.result &&
          ((Array.isArray(data.profile_1d) && data.profile_1d.length >= 2) || data.grid_2d)
        ) {
          const has2d = Boolean(data.grid_2d);
          this.result = {
            ...this.result,
            engine_mode: `Real Upstream (${this.activeUpstreamEngine})`,
            dimensions: has2d ? 2 : 1,
            profile_1d: Array.isArray(data.profile_1d) ? data.profile_1d : this.result.profile_1d,
            grid_2d: data.grid_2d ?? null,
          };
          this.renderAllOutputs();
        }
        this.renderBridgeBadge();
        if (this.statusEl) {
          const ver = this.upstreamVersion ? ` v${this.upstreamVersion}` : '';
          this.statusEl.textContent =
            data.summary ?? `Real Upstream active (${this.activeUpstreamEngine}${ver})`;
        }
      } else {
        this.activeEngineMode = 'analytical_preview';
        this.activeUpstreamEngine = null;
        this.renderBridgeBadge();
        if (this.statusEl) {
          this.statusEl.textContent =
            data.message ?? data.error ?? 'Analytical Preview active (no local binary or .athdf dataset executed)';
        }
      }
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError') return;
      this.activeEngineMode = 'analytical_preview';
      this.activeUpstreamEngine = null;
      this.renderBridgeBadge();
      if (this.statusEl) {
        this.statusEl.textContent = `Upstream check unavailable: ${err instanceof Error ? err.message : String(err)}`;
      }
    }
  }

  private exportCsv(): void {
    if (!this.result) return;
    if (this.result.dimensions === 2 && this.result.grid_2d) {
      const g = this.result.grid_2d;
      const rows: Array<[number, number, number, number, number, number]> = [];
      for (let j = 0; j < g.ny; j += 1) {
        for (let i = 0; i < g.nx; i += 1) {
          const idx = j * g.nx + i;
          rows.push([i, j, g.rho[idx], g.pressure[idx], g.speed[idx], g.b_mag[idx]]);
        }
      }
      exportToolkitCsv(`athena_${this.config.preset}_2d.csv`, ['i', 'j', 'rho', 'pressure', 'speed', 'b_mag'], rows);
    } else {
      exportToolkitCsv(
        `athena_${this.config.preset}_1d.csv`,
        ['x', 'rho', 'vx', 'vy', 'pressure', 'bx', 'by', 'mach', 'plasma_beta'],
        this.result.profile_1d.map((s) => [s.x, s.rho, s.vx, s.vy, s.pressure, s.bx, s.by, s.mach, s.plasma_beta]),
      );
    }
    this.opts.onNotify?.('Exported Athena++ CSV', this.config.preset);
  }

  private exportJson(): void {
    if (!this.result) return;
    const prov = this.currentProvenance();
    exportToolkitJson(
      `athena_${this.config.preset}.json`,
      {
        toolkit: 'athena',
        engine_mode: prov.mode,
        engine_label: prov.badgeText,
        env_group: this.activeUpstreamEngine?.startsWith('yt') ? (this.bridgeStatus?.yt_env_group ?? 'cgm') : null,
        upstream_version: this.upstreamVersion ?? this.bridgeStatus?.athena_version ?? null,
        uploaded_file: this.uploadedDataset?.filename ?? null,
        uploaded_rows: this.uploadedDataset?.rowCount ?? 0,
      },
      this.config,
      {
        analytical_preview: this.result,
        upstream: this.upstreamResult,
      },
    );
    this.opts.onNotify?.('Exported Athena++ JSON', prov.badgeText);
  }

  private renderStatus(): void {
    if (!this.statusEl) return;
    if (this.loading) {
      this.statusEl.textContent = 'Integrating finite-volume MHD equations...';
      this.statusEl.classList.remove('is-error', 'is-warning');
    } else if (this.errorMsg) {
      this.statusEl.textContent = `Error: ${this.errorMsg}`;
      this.statusEl.classList.add('is-error');
      this.statusEl.classList.remove('is-warning');
    } else if (this.result) {
      const d = this.result.diagnostics;
      const base = `${this.result.engine_mode}\u2003${d.steps_taken} steps\u2003t = ${formatFinite(d.time_reached, 4)}\u2003dt = ${formatSciFinite(d.last_dt, 2)}`;
      if (!d.reached_t_end) {
        this.statusEl.textContent = `${base}\u2003Warning: stopped at max_steps (${d.steps_taken}/${this.config.max_steps}) before t_end = ${formatFinite(this.config.t_end, 3)}`;
        this.statusEl.classList.add('is-warning');
      } else {
        this.statusEl.textContent = base;
        this.statusEl.classList.remove('is-warning');
      }
      this.statusEl.classList.remove('is-error');
    }
  }

  private renderAllOutputs(): void {
    this.renderStatus();
    if (!this.result) return;
    const d = this.result.diagnostics;

    if (this.kpiStripEl) {
      this.kpiStripEl.innerHTML = `
        <div class="athena-kpi-card">
          <span class="athena-kpi-label">Mass Error</span>
          <strong class="athena-kpi-value">${escapeHtml(formatSciFinite(d.mass_rel_error, 2))}</strong>
        </div>
        <div class="athena-kpi-card">
          <span class="athena-kpi-label">Energy Error</span>
          <strong class="athena-kpi-value">${escapeHtml(formatSciFinite(d.energy_rel_error, 2))}</strong>
        </div>
        <div class="athena-kpi-card">
          <span class="athena-kpi-label">Peak Mach</span>
          <strong class="athena-kpi-value">${escapeHtml(formatFinite(d.peak_mach, 2))}</strong>
        </div>
        <div class="athena-kpi-card">
          <span class="athena-kpi-label">Max |div B|</span>
          <strong class="athena-kpi-value">${escapeHtml(formatSciFinite(d.max_div_b, 2))}</strong>
        </div>
      `;
    }

    if (this.field2dBarEl) {
      this.field2dBarEl.hidden = this.result.dimensions !== 2;
    }

    if (this.diagTableEl) {
      this.diagTableEl.innerHTML = `
        <table class="athena-diag-table">
          <thead>
            <tr>
              <th>Diagnostic</th>
              <th>Value</th>
            </tr>
          </thead>
          <tbody>
            <tr><td>Initial / Final Mass</td><td>${escapeHtml(formatFinite(d.initial_mass, 6))} / ${escapeHtml(formatFinite(d.final_mass, 6))}</td></tr>
            <tr><td>Relative Mass Conservation Error</td><td>${escapeHtml(formatSciFinite(d.mass_rel_error, 3))}</td></tr>
            <tr><td>Relative Energy Conservation Error</td><td>${escapeHtml(formatSciFinite(d.energy_rel_error, 3))}</td></tr>
            <tr><td>Momentum-X Conservation Error</td><td>${escapeHtml(formatSciFinite(d.momentum_x_abs_error, 3))}</td></tr>
            <tr><td>Thermal / Kinetic / Magnetic Energy</td><td>${escapeHtml(formatFinite(d.thermal_energy, 4))} / ${escapeHtml(formatFinite(d.kinetic_energy, 4))} / ${escapeHtml(formatFinite(d.magnetic_energy, 4))}</td></tr>
            <tr><td>Density Range (min / peak)</td><td>${escapeHtml(formatFinite(d.min_density, 4))} / ${escapeHtml(formatFinite(d.peak_density, 4))}</td></tr>
            <tr><td>Min Plasma Beta</td><td>${escapeHtml(d.min_plasma_beta >= 1e5 ? 'Hydro (no B)' : formatFinite(d.min_plasma_beta, 3))}</td></tr>
            <tr><td>Steps / Max Steps</td><td>${escapeHtml(String(d.steps_taken))} / ${escapeHtml(String(this.config.max_steps))}</td></tr>
            <tr><td>Reached Target Time (t_end)</td><td>${escapeHtml(d.reached_t_end ? `Yes (t = ${formatFinite(d.time_reached, 4)})` : `No - truncated at max_steps before t_end = ${formatFinite(this.config.t_end, 3)}`)}</td></tr>
            <tr><td>Boundary Condition</td><td>${escapeHtml(d.boundary_condition)}</td></tr>
          </tbody>
        </table>
      `;
    }

    if (this.athinputPreEl) this.athinputPreEl.textContent = this.result.athinput;
    if (this.plutoPreEl) this.plutoPreEl.textContent = this.result.pluto_ini;
    if (this.bibtexPreEl) this.bibtexPreEl.textContent = this.result.bibtex;

    this.drawFieldCanvas();
    this.drawEnergyCanvas();
  }

  private drawFieldCanvas(): void {
    if (this.activeTab === 'lab') return;
    const canvas = this.fieldCanvas;
    if (!canvas || !this.result) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const rect = canvas.getBoundingClientRect();
    const width = Math.max(360, Math.round(rect.width || 640));
    const height = Math.max(260, Math.round(rect.height || 340));
    canvas.width = width * dpr;
    canvas.height = height * dpr;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const styles = getComputedStyle(document.documentElement);
    const bg = styles.getPropertyValue('--canvas-bg').trim() || '#0b1020';
    const text = styles.getPropertyValue('--text-primary').trim() || '#e6edf7';
    const muted = styles.getPropertyValue('--text-secondary').trim() || '#9aa8c2';
    const gridColor = styles.getPropertyValue('--border-hairline').trim() || 'rgba(255,255,255,0.12)';

    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, width, height);

    if (this.result.dimensions === 2 && this.result.grid_2d) {
      this.draw2DHeatmap(ctx, width, height, this.result.grid_2d, text, muted);
    } else {
      this.draw1DProfiles(ctx, width, height, this.result.profile_1d, text, muted, gridColor);
    }
  }

  private draw1DProfiles(
    ctx: CanvasRenderingContext2D,
    width: number,
    height: number,
    samples: Profile1DSample[],
    textColor: string,
    mutedColor: string,
    gridColor: string,
  ): void {
    if (samples.length < 2) return;

    const series = [
      { label: 'Density (rho)', color: '#38bdf8', get: (s: Profile1DSample) => s.rho },
      { label: 'Pressure (P)', color: '#fb923c', get: (s: Profile1DSample) => s.pressure },
      { label: 'Velocity (vx)', color: '#4ade80', get: (s: Profile1DSample) => s.vx },
      { label: 'Magnetic (By)', color: '#c084fc', get: (s: Profile1DSample) => s.by },
    ];

    const pairs =
      this.uploadedDataset && this.uploadedDataset.rows.length > 0
        ? extractNumericPairs(
            this.uploadedDataset,
            ['x', 'pos', 'r', 'r_kpc'],
            ['rho', 'density', 'pressure', 'p', 'vx', 'by'],
          )
        : null;

    const legendItems: Array<{ label: string; color: string }> = series.map((s) => ({
      label: s.label,
      color: s.color,
    }));
    if (pairs) {
      legendItems.push({ label: `Upload (${pairs.yCol})`, color: '#fbbf24' });
    }

    const padL = 56;
    const padR = 20;
    const maxLegendX = width - padR;
    ctx.font = `11px ${UI_SANS}`;
    let lxMeasure = padL;
    let legendRows = 1;
    for (const item of legendItems) {
      const itemW = Math.ceil(ctx.measureText(item.label).width) + 26;
      if (lxMeasure > padL && lxMeasure + itemW > maxLegendX) {
        legendRows += 1;
        lxMeasure = padL;
      }
      lxMeasure += itemW;
    }

    const padT = Math.max(30, legendRows * 16 + 14);
    const padB = 42;
    const plotW = width - padL - padR;
    const plotH = Math.max(80, height - padT - padB);

    let simXMin = Infinity;
    let simXMax = -Infinity;
    for (const s of samples) {
      if (Number.isFinite(s.x)) {
        if (s.x < simXMin) simXMin = s.x;
        if (s.x > simXMax) simXMax = s.x;
      }
    }
    if (!Number.isFinite(simXMin) || !Number.isFinite(simXMax) || simXMax <= simXMin) {
      simXMin = 0;
      simXMax = 1;
    }
    const simXSpan = simXMax - simXMin;

    let minY = Infinity;
    let maxY = -Infinity;
    for (const s of samples) {
      for (const line of series) {
        const v = line.get(s);
        if (Number.isFinite(v)) {
          if (v < minY) minY = v;
          if (v > maxY) maxY = v;
        }
      }
    }
    if (pairs) {
      for (const yv of pairs.ys) {
        if (Number.isFinite(yv)) {
          if (yv < minY) minY = yv;
          if (yv > maxY) maxY = yv;
        }
      }
    }
    if (!Number.isFinite(minY) || !Number.isFinite(maxY) || maxY <= minY) {
      minY = -1;
      maxY = 1;
    }
    const spanY = (maxY - minY) * 1.1;
    const midY = 0.5 * (minY + maxY);
    const yLo = midY - 0.5 * spanY;
    const yHi = midY + 0.5 * spanY;

    ctx.strokeStyle = gridColor;
    ctx.lineWidth = 1;
    for (let i = 0; i <= 4; i++) {
      const yy = padT + (plotH * i) / 4;
      ctx.beginPath();
      ctx.moveTo(padL, yy);
      ctx.lineTo(padL + plotW, yy);
      ctx.stroke();
      const val = yHi - ((yHi - yLo) * i) / 4;
      ctx.fillStyle = mutedColor;
      ctx.font = `11px ${UI_MONO}`;
      ctx.textAlign = 'right';
      ctx.fillText(val.toFixed(2), padL - 6, yy + 4);
    }

    // Numeric X-axis ticks
    for (let i = 0; i <= 4; i++) {
      const frac = i / 4;
      const xx = padL + frac * plotW;
      const xVal = simXMin + frac * simXSpan;
      ctx.strokeStyle = gridColor;
      ctx.beginPath();
      ctx.moveTo(xx, padT);
      ctx.lineTo(xx, padT + plotH + 4);
      ctx.stroke();
      ctx.fillStyle = mutedColor;
      ctx.font = `11px ${UI_MONO}`;
      ctx.textAlign = i === 0 ? 'left' : i === 4 ? 'right' : 'center';
      ctx.fillText(xVal.toFixed(2), xx, padT + plotH + 16);
    }

    ctx.strokeStyle = mutedColor;
    ctx.strokeRect(padL, padT, plotW, plotH);

    for (const line of series) {
      ctx.strokeStyle = line.color;
      ctx.lineWidth = 2;
      ctx.beginPath();
      samples.forEach((s, idx) => {
        const px = padL + ((s.x - simXMin) / simXSpan) * plotW;
        const py = padT + ((yHi - line.get(s)) / (yHi - yLo)) * plotH;
        if (idx === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.stroke();
    }

    if (pairs && pairs.xs.length > 0) {
      let upXMin = Infinity;
      let upXMax = -Infinity;
      for (const x of pairs.xs) {
        if (Number.isFinite(x)) {
          if (x < upXMin) upXMin = x;
          if (x > upXMax) upXMax = x;
        }
      }
      const fitsSimDomain = upXMin >= simXMin - 1e-6 && upXMax <= simXMax + 1e-6;
      const upSpan = upXMax - upXMin;
      ctx.fillStyle = '#fbbf24';
      for (let i = 0; i < pairs.xs.length; i += 1) {
        const xv = pairs.xs[i];
        const yv = pairs.ys[i];
        if (!Number.isFinite(xv) || !Number.isFinite(yv)) continue;
        const frac = fitsSimDomain
          ? (xv - simXMin) / simXSpan
          : upSpan > 0
            ? (xv - upXMin) / upSpan
            : 0.5;
        if (frac < 0 || frac > 1 || yv < yLo || yv > yHi) continue;
        const px = padL + frac * plotW;
        const py = padT + ((yHi - yv) / (yHi - yLo)) * plotH;
        ctx.beginPath();
        ctx.arc(px, py, 3.2, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Adaptive wrapping legend
    let lx = padL;
    let ly = 10;
    ctx.font = `11px ${UI_SANS}`;
    ctx.textAlign = 'left';
    for (const item of legendItems) {
      const itemW = Math.ceil(ctx.measureText(item.label).width) + 26;
      if (lx > padL && lx + itemW > maxLegendX) {
        lx = padL;
        ly += 16;
      }
      ctx.fillStyle = item.color;
      ctx.fillRect(lx, ly, 10, 10);
      ctx.fillStyle = textColor;
      ctx.fillText(item.label, lx + 14, ly + 9);
      lx += itemW;
    }

    ctx.fillStyle = mutedColor;
    ctx.font = `11px ${UI_SANS}`;
    ctx.textAlign = 'center';
    ctx.fillText('Position x (code units)', padL + plotW / 2, height - 6);
  }

  private draw2DHeatmap(
    ctx: CanvasRenderingContext2D,
    width: number,
    height: number,
    snap: Grid2DSnapshot,
    textColor: string,
    mutedColor: string,
  ): void {
    const arr = snap[this.activeField2D];
    if (!arr || arr.length !== snap.nx * snap.ny) return;

    let vmin = Infinity;
    let vmax = -Infinity;
    for (const v of arr) {
      if (Number.isFinite(v)) {
        if (v < vmin) vmin = v;
        if (v > vmax) vmax = v;
      }
    }
    if (!Number.isFinite(vmin) || !Number.isFinite(vmax) || vmax <= vmin) {
      vmin = 0;
      vmax = 1;
    }

    const padL = 56;
    const padR = 88;
    const padT = 28;
    const padB = 42;
    const barW = 14;
    const size = Math.max(80, Math.min(width - padL - padR - barW, height - padT - padB));
    const ox = Math.max(padL, Math.floor((width - size - barW - 76) / 2));
    const oy = Math.max(padT, Math.floor((height - size - 12) / 2));

    const cellW = size / snap.nx;
    const cellH = size / snap.ny;
    for (let j = 0; j < snap.ny; j++) {
      for (let i = 0; i < snap.nx; i++) {
        const val = arr[j * snap.nx + i];
        const t = (val - vmin) / (vmax - vmin);
        const [r, g, b] = infernoColor(t);
        ctx.fillStyle = `rgb(${r},${g},${b})`;
        // Flip y so y_max is at top
        const py = oy + (snap.ny - 1 - j) * cellH;
        ctx.fillRect(ox + i * cellW, py, Math.ceil(cellW), Math.ceil(cellH));
      }
    }

    ctx.strokeStyle = mutedColor;
    ctx.strokeRect(ox, oy, size, size);

    const xMin = Number.isFinite(snap.x_min) ? snap.x_min : 0;
    const xMax = Number.isFinite(snap.x_max) ? snap.x_max : 1;
    const yMin = Number.isFinite(snap.y_min) ? snap.y_min : 0;
    const yMax = Number.isFinite(snap.y_max) ? snap.y_max : 1;

    ctx.font = `11px ${UI_MONO}`;
    ctx.fillStyle = mutedColor;
    for (let i = 0; i <= 4; i++) {
      const frac = i / 4;
      const xx = ox + frac * size;
      const xVal = xMin + frac * (xMax - xMin);
      ctx.beginPath();
      ctx.moveTo(xx, oy + size);
      ctx.lineTo(xx, oy + size + 4);
      ctx.stroke();
      ctx.textAlign = i === 0 ? 'left' : i === 4 ? 'right' : 'center';
      ctx.fillText(xVal.toFixed(2), xx, oy + size + 16);

      const yy = oy + size - frac * size;
      const yVal = yMin + frac * (yMax - yMin);
      ctx.beginPath();
      ctx.moveTo(ox - 4, yy);
      ctx.lineTo(ox, yy);
      ctx.stroke();
      ctx.textAlign = 'right';
      ctx.fillText(yVal.toFixed(2), ox - 7, yy + 4);
    }

    ctx.font = `11px ${UI_SANS}`;
    ctx.textAlign = 'center';
    ctx.fillText('x (code units)', ox + size / 2, oy + size + 32);

    ctx.save();
    ctx.translate(14, oy + size / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.textAlign = 'center';
    ctx.fillText('y (code units)', 0, 0);
    ctx.restore();

    // Colorbar
    const bx = ox + size + 14;
    for (let k = 0; k < size; k++) {
      const t = 1 - k / Math.max(1, size - 1);
      const [r, g, b] = infernoColor(t);
      ctx.fillStyle = `rgb(${r},${g},${b})`;
      ctx.fillRect(bx, oy + k, barW, 1.5);
    }
    ctx.strokeStyle = mutedColor;
    ctx.strokeRect(bx, oy, barW, size);

    const fieldLabelMap: Record<AthenaField2DKey, string> = {
      rho: 'Density',
      pressure: 'Pressure',
      speed: 'Speed |v|',
      b_mag: 'Magnetic |B|',
    };
    ctx.fillStyle = mutedColor;
    ctx.font = `10px ${UI_SANS}`;
    ctx.textAlign = 'left';
    ctx.fillText(fieldLabelMap[this.activeField2D], bx, oy - 8);

    ctx.fillStyle = textColor;
    ctx.font = `11px ${UI_MONO}`;
    ctx.textAlign = 'left';
    ctx.fillText(vmax.toFixed(3), bx + barW + 6, oy + 10);
    ctx.fillText(vmin.toFixed(3), bx + barW + 6, oy + size);

    ctx.fillStyle = mutedColor;
    ctx.font = `11px ${UI_SANS}`;
    ctx.textAlign = 'center';
    const uploadNote = this.uploadedDataset ? `\u2003Upload: ${this.uploadedDataset.filename}` : '';
    ctx.fillText(
      `2D ${fieldLabelMap[this.activeField2D]} (${snap.nx}x${snap.ny})${uploadNote}`,
      ox + size / 2,
      oy - 8,
    );
  }

  private drawEnergyCanvas(): void {
    if (this.activeTab === 'lab') return;
    const canvas = this.energyCanvas;
    if (!canvas || !this.result) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const rect = canvas.getBoundingClientRect();
    const width = Math.max(320, Math.round(rect.width || 560));
    const height = Math.max(150, Math.round(rect.height || 170));
    canvas.width = width * dpr;
    canvas.height = height * dpr;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const styles = getComputedStyle(document.documentElement);
    const bg = styles.getPropertyValue('--canvas-bg').trim() || '#0b1020';
    const text = styles.getPropertyValue('--text-primary').trim() || '#e6edf7';
    const muted = styles.getPropertyValue('--text-secondary').trim() || '#9aa8c2';

    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, width, height);

    const d = this.result.diagnostics;
    const bars = [
      { label: 'Thermal', value: d.thermal_energy, color: '#fb923c' },
      { label: 'Kinetic', value: d.kinetic_energy, color: '#4ade80' },
      { label: 'Magnetic', value: d.magnetic_energy, color: '#c084fc' },
    ];
    const maxVal = Math.max(1e-6, ...bars.map((b) => b.value));
    const padL = 78;
    const padR = 76;
    const rowH = 34;
    const startY = 28;

    ctx.font = `12px ${UI_SANS}`;
    bars.forEach((bar, idx) => {
      const y = startY + idx * rowH;
      const barW = Math.max(2, ((width - padL - padR) * bar.value) / maxVal);
      ctx.fillStyle = text;
      ctx.textAlign = 'right';
      ctx.fillText(bar.label, padL - 10, y + 16);
      ctx.fillStyle = bar.color;
      ctx.fillRect(padL, y + 4, barW, 18);
      ctx.fillStyle = muted;
      ctx.textAlign = 'left';
      ctx.font = `11px ${UI_MONO}`;
      ctx.fillText(formatFinite(bar.value, 4), padL + barW + 8, y + 17);
      ctx.font = `12px ${UI_SANS}`;
    });
  }
}
