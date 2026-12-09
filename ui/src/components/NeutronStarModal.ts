import '../styles/neutron-star-modal.css';
import { API_BASE } from '../api/client';
import { store } from '../state/store';
import { drawMathText, escapeHtml } from '../utils/mathFormat';
import { uisfx } from '../utils/uisfx';
import { iconSvg } from './IconSprite';

import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { setupHiDpiCanvas } from '../utils/canvasHiDpi';
import { downloadTextFile } from '../lib/exportUtils';
import { UI_SANS, UI_MONO } from '../utils/typography';
import { getPlotTheme } from '../utils/plotTheme';
import { fmtSci } from '../utils/safeFormat';
import { bindRovingTablist, syncRovingTablistState } from '../lib/rovingTablist';
import { renderSkeletonCardStack, renderSkeletonLines } from '../lib/skeletonMarkup';
export type NeutronStarTabId = 'tov' | 'interior' | 'pulsar' | 'radio';
export type EosPresetId = 'sly4' | 'ap4' | 'mpa1' | 'h4' | 'dd2';

interface EosPresetSpec {
  id: EosPresetId;
  name: string;
  family: string;
  tagline: string;
  log10_p1: number;
  gamma1: number;
  gamma2: number;
  gamma3: number;
  reference: string;
}

interface TovStarSolution {
  rho_c_g_cm3: number;
  log10_rho_c: number;
  p_c_dyne_cm2: number;
  mass_msun: number;
  radius_km: number;
  compactness: number;
  y_surface: number;
  love_k2: number;
  lambda_tidal: number;
  central_cs2: number;
  surface_redshift_z: number;
}

interface InteriorProfilePoint {
  r_km: number;
  r_over_r_star: number;
  rho_g_cm3: number;
  log10_rho: number;
  rho_over_rho_nuc: number;
  p_dyne_cm2: number;
  log10_p: number;
  enclosed_mass_msun: number;
  cs2: number;
  y_tidal: number;
}

interface EosCurvePoint {
  rho_g_cm3: number;
  log10_rho: number;
  rho_over_rho_nuc: number;
  p_dyne_cm2: number;
  log10_p: number;
  eps_erg_cm3: number;
  cs2: number;
}

interface EosComparisonCurve {
  preset_id: EosPresetId;
  preset_name: string;
  m_tov_msun: number;
  r_14_km: number;
  lambda_14: number;
  points: TovStarSolution[];
}

interface EosScorecardRow {
  preset_id: EosPresetId;
  preset_name: string;
  family: string;
  m_tov_msun: number;
  r_14_km: number;
  r_208_km: number | null;
  lambda_14: number;
  lambda_tilde_gw170817: number;
  max_cs2: number;
  pass_2msun: boolean;
  pass_nicer_j0030: boolean;
  pass_nicer_j0740: boolean;
  pass_nicer_j0437: boolean;
  pass_gw170817_lambda: boolean;
  pass_causal: boolean;
  verdict: string;
}

interface PulsarCatalogEntry {
  id: string;
  name: string;
  common_name: string;
  class_name: string;
  period_s: number;
  pdot: number;
  dm_pc_cm3: number;
  distance_kpc: number;
  b_surface_g: number;
  tau_c_yr: number;
  edot_erg_s: number;
  mass_msun: number | null;
  notes: string;
}

interface DispersionSweepPoint {
  nu_mhz: number;
  delay_ms: number;
  tau_scatter_ms: number;
}

interface ScatteredPulsePoint {
  t_ms: number;
  flux_400mhz: number;
  flux_800mhz: number;
  flux_1400mhz: number;
  flux_intrinsic: number;
}

interface DispersedWaterfallGrid {
  n_freq: number;
  n_time: number;
  nu_min_mhz: number;
  nu_max_mhz: number;
  t_min_ms: number;
  t_max_ms: number;
  sweep_400_to_1400_ms: number;
  tau_400mhz_ms: number;
  tau_800mhz_ms: number;
  tau_1400mhz_ms: number;
  intensity: number[];
}

interface NicerContourConstraint {
  id: string;
  name: string;
  mission: string;
  mass_msun: number;
  mass_err_lo: number;
  mass_err_hi: number;
  radius_km: number;
  radius_err_lo: number;
  radius_err_hi: number;
  lambda_14_median: number | null;
  lambda_14_err_lo: number | null;
  lambda_14_err_hi: number | null;
  contour_68_r: number[];
  contour_68_m: number[];
  contour_95_r: number[];
  contour_95_m: number[];
  reference: string;
}

interface NeutronStarResult {
  eos_preset_id: EosPresetId;
  eos_preset_name: string;
  eos_family: string;
  stiffness_scale: number;
  target_mass_requested_msun: number;
  target_mass_actual_msun: number;
  m_tov_msun: number;
  r_at_m_tov_km: number;
  rho_c_at_m_tov_g_cm3: number;
  r_14_km: number;
  lambda_14: number;
  k2_14: number;
  lambda_tilde_bns14: number;
  lambda_tilde_gw170817: number;
  max_compactness: number;
  buchdahl_limit: number;
  max_cs2_at_tov: number;
  target_star: TovStarSolution;
  mr_sequence: TovStarSolution[];
  comparison_eos: EosComparisonCurve[];
  interior_profile: InteriorProfilePoint[];
  eos_curve: EosCurvePoint[];
  scorecard: EosScorecardRow[];
  active_scorecard: EosScorecardRow;
  selected_pulsar: PulsarCatalogEntry;
  dm_pc_cm3: number;
  pulse_width_ms: number;
  dispersion_sweep: DispersionSweepPoint[];
  scattered_pulse: ScatteredPulsePoint[];
  waterfall: DispersedWaterfallGrid;
  elapsed_ms: number;
}

interface NeutronStarBenchmarksBundle {
  eos_presets: EosPresetSpec[];
  nicer_gw_constraints: NicerContourConstraint[];
  heavy_pulsar_mass_bound_msun: number;
  gw170817_lambda14_upper: number;
  buchdahl_compactness_limit: number;
  causal_r_over_gm_limit: number;
  b_qed_gauss: number;
  pulsars: PulsarCatalogEntry[];
}

export interface NeutronStarModalOptions {
  onNotify?: (message: string, sub?: string) => void;
  onClose?: () => void;
}

function fmtAgeYr(yr: number): string {
  if (!Number.isFinite(yr) || yr <= 0) return '--';
  if (yr < 1e3) return `${yr.toFixed(0)} yr`;
  if (yr < 1e6) return `${(yr / 1e3).toFixed(2)} kyr`;
  if (yr < 1e9) return `${(yr / 1e6).toFixed(2)} Myr`;
  return `${(yr / 1e9).toFixed(2)} Gyr`;
}

function fmtDurationMs(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '0 ms';
  if (ms < 0.01) return `${(ms * 1e3).toFixed(2)} us`;
  if (ms < 10) return `${ms.toFixed(2)} ms`;
  if (ms < 1000) return `${ms.toFixed(1)} ms`;
  return `${(ms / 1000).toFixed(2)} s`;
}

function plasmaRgb(tRaw: number, isLight: boolean): [number, number, number] {
  const t = Math.max(0, Math.min(1, tRaw));
  const stops: Array<[number, number, number]> = isLight
    ? [
        [248, 248, 245],
        [254, 217, 118],
        [253, 141, 60],
        [227, 26, 28],
        [128, 0, 38],
        [38, 12, 68],
      ]
    : [
        [11, 13, 24],
        [66, 12, 110],
        [147, 38, 103],
        [221, 81, 58],
        [252, 165, 10],
        [252, 255, 164],
      ];
  const scaled = t * (stops.length - 1);
  const i0 = Math.min(stops.length - 2, Math.floor(scaled));
  const f = scaled - i0;
  const a = stops[i0];
  const b = stops[i0 + 1];
  return [
    Math.round(a[0] + f * (b[0] - a[0])),
    Math.round(a[1] + f * (b[1] - a[1])),
    Math.round(a[2] + f * (b[2] - a[2])),
  ];
}

interface PulsarHitTarget {
  id: string;
  x: number;
  y: number;
}

export class NeutronStarModal {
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
  private _focusTrap: ModalFocusTrap | null = null;
  readonly el: HTMLElement;
  private openFlag = false;
  private activeTab: NeutronStarTabId = 'tov';

  private eosPreset: EosPresetId = 'sly4';
  private stiffnessScale = 1.0;
  private targetMass = 1.40;
  private pulsarId = 'crab';
  private dmPcCm3 = 56.77;
  private pulseWidthMs = 2.5;

  private showComparisonEos = true;
  private showNicerContours = true;
  private showGrLimits = true;

  private data: NeutronStarResult | null = null;
  private benchmarks: NeutronStarBenchmarksBundle | null = null;
  private fetchTimer: number | null = null;
  private reqSeq = 0;

  private pulsarHitTargets: PulsarHitTarget[] = [];

  private statusEl!: HTMLElement;
  private eosSelect!: HTMLSelectElement;
  private pulsarSelect!: HTMLSelectElement;
  private kpiStripEl!: HTMLElement;

  private mrCanvas!: HTMLCanvasElement;
  private lambdaCanvas!: HTMLCanvasElement;
  private interiorCanvas!: HTMLCanvasElement;
  private eosCanvas!: HTMLCanvasElement;
  private ppdotCanvas!: HTMLCanvasElement;
  private edotCanvas!: HTMLCanvasElement;
  private waterfallCanvas!: HTMLCanvasElement;
  private pulseCanvas!: HTMLCanvasElement;

  private pulsarDiagEl!: HTMLElement;
  private pulsarTableBodyEl!: HTMLElement;
  private scorecardBodyEl!: HTMLElement;
  private radioReadoutEl!: HTMLElement;

  private resizeObserver: ResizeObserver | null = null;
  private abortCtrl: AbortController | null = null;
  private benchAbortCtrl: AbortController | null = null;
  private unsubStore: (() => void) | null = null;

  constructor(private opts: NeutronStarModalOptions = {}) {
    this.el = document.createElement('div');
    this.el.className = 'modal-backdrop ns-backdrop';
    this.el.setAttribute('aria-hidden', 'true');
    this.render();
    this.bindEvents();

    this.unsubStore = store.subscribe((_state, changed) => {
      if (this.openFlag && changed.has('theme')) {
        this.renderActiveTabVisuals();
      }
    });
  }

  isOpen(): boolean {
    return this.openFlag;
  }

  open(): void {
    (this._focusTrap ??= new ModalFocusTrap(this.el)).activate();
    if (this.openFlag) return;
    this.openFlag = true;
    this.el.classList.add('open');
    this.el.setAttribute('aria-hidden', 'false');
    uisfx.play('popover-open');
    this.attachResizeObserver();
    if (!this.benchmarks) {
      void this.loadBenchmarks();
    }
    void this.fetchAnalysis();
      this._bindRovingTablists();
  }

  close(opts?: { silent?: boolean }): void {
    this._unbindRovingTablists();
    this._focusTrap?.deactivate({ restoreFocus: !opts?.silent });
    if (!this.openFlag) return;
    this.openFlag = false;
    this.cancelPendingRequests();
    this.el.classList.remove('open');
    this.el.setAttribute('aria-hidden', 'true');
    if (!opts?.silent) uisfx.play('popover-close');
    this.detachResizeObserver();
    this.opts.onClose?.();
  }

  destroy(): void {
    this._unbindRovingTablists();
    this.openFlag = false;
    this._focusTrap?.destroy();
    this._focusTrap = null;
    this.cancelPendingRequests();
    this.detachResizeObserver();
    this.unsubStore?.();
    this.unsubStore = null;
  }

  dispose(): void {
    this.destroy();
  }

  private cancelPendingRequests(): void {
    if (this.fetchTimer !== null) {
      window.clearTimeout(this.fetchTimer);
      this.fetchTimer = null;
    }
    this.abortCtrl?.abort();
    this.abortCtrl = null;
    this.benchAbortCtrl?.abort();
    this.benchAbortCtrl = null;
    this.reqSeq += 1;
  }

  private render(): void {
    this.el.innerHTML = `
      <div class="ns-card" role="dialog" aria-modal="true" aria-label="Neutron Star EoS, NICER M-R and Pulsar Observatory">
        <div class="ns-header">
          <div class="ns-header-left">
            <span class="ns-header-icon">${iconSvg('star', 14)}</span>
            <h2 class="ns-title">Neutron Star EoS, NICER M-R &amp; Pulsar Observatory</h2>
            <span class="ns-status mono" data-slot="status" role="status" aria-live="polite">Ready</span>
          </div>
          <div class="ns-header-controls">
            <div class="ns-select-wrap">
              <label class="ns-ctrl-label" for="ns-eos-select">Nuclear EoS</label>
              <select id="ns-eos-select" class="ns-select" data-slot="eos-select" data-cursor="pointer">
                <option value="sly4">SLy4 (Skyrme Fiducial)</option>
                <option value="ap4">AP4 (Compact Variational)</option>
                <option value="mpa1">MPA1 (Stiff-Medium DBHF)</option>
                <option value="h4">H4 (Hyperon Stiff Crust)</option>
                <option value="dd2">DD2 (RMF Stiff)</option>
              </select>
            </div>
            <button class="ns-btn" type="button" data-action="export-csv" data-cursor="pointer" data-tooltip="Download TOV M-R-Lambda table as RFC-4180 CSV">CSV</button>
            <button class="ns-btn" type="button" data-action="export-latex" data-cursor="pointer" data-tooltip="Download ApJ deluxetable* LaTeX EoS scorecard">ApJ LaTeX</button>
            <button class="ns-btn" type="button" data-action="export-bibtex" data-cursor="pointer" data-tooltip="Download ADS BibTeX references">BibTeX</button>
            <button class="ns-btn" type="button" data-action="reset" data-cursor="pointer" data-tooltip="Reset parameters to SLy4 fiducial & Crab pulsar">Reset</button>
            <button class="ns-close-btn" type="button" data-action="close" data-cursor="pointer" aria-label="Close Observatory">
              ${iconSvg('close', 14)}
            </button>
          </div>
        </div>

        <div class="ns-tabs" role="tablist" aria-label="Neutron Star Observatory Views">
          <button class="ns-tab-btn active" type="button" role="tab" tabindex="0" aria-selected="true" data-tab="tov" data-cursor="pointer">
            1. TOV Mass-Radius &amp; NICER Constraints
          </button>
          <button class="ns-tab-btn" type="button" role="tab" tabindex="-1" aria-selected="false" data-tab="interior" data-cursor="pointer">
            2. Interior Structure &amp; Nuclear EoS
          </button>
          <button class="ns-tab-btn" type="button" role="tab" tabindex="-1" aria-selected="false" data-tab="pulsar" data-cursor="pointer">
            3. Pulsar P-Pdot &amp; Magnetar Plane
          </button>
          <button class="ns-tab-btn" type="button" role="tab" tabindex="-1" aria-selected="false" data-tab="radio" data-cursor="pointer">
            4. Dispersed Radio Pulse &amp; EoS Scorecard
          </button>
        </div>

        <div class="ns-body">
          <aside class="ns-sidebar">
            <div class="ns-section-head">Relativistic TOV &amp; Nuclear EoS</div>

            <div class="ns-slider-row">
              <div class="ns-slider-head">
                <span>Nuclear Stiffness Scale</span>
                <span class="mono" data-val="stiffness">1.00x</span>
              </div>
              <input type="range" min="0.75" max="1.35" step="0.02" value="1.00" data-param="stiffness" data-cursor="pointer" aria-label="Nuclear Stiffness Scale" />
            </div>

            <div class="ns-slider-row">
              <div class="ns-slider-head">
                <span>Target Mass M<sub>target</sub></span>
                <span class="mono" data-val="targetMass">1.40 M<sub>&#9737;</sub></span>
              </div>
              <input type="range" min="1.00" max="2.30" step="0.05" value="1.40" data-param="targetMass" data-cursor="pointer" aria-label="Target Neutron Star Mass" />
            </div>

            <div class="ns-toggles">
              <label class="ns-check" data-cursor="pointer">
                <input type="checkbox" checked data-toggle="comparison" data-cursor="pointer" />
                <span>Overlay All 5 Nuclear EoS Curves</span>
              </label>
              <label class="ns-check" data-cursor="pointer">
                <input type="checkbox" checked data-toggle="nicer" data-cursor="pointer" />
                <span>NICER &amp; GW170817 Contours</span>
              </label>
              <label class="ns-check" data-cursor="pointer">
                <input type="checkbox" checked data-toggle="limits" data-cursor="pointer" />
                <span>Buchdahl &amp; Causal GR Limits</span>
              </label>
            </div>

            <div class="ns-section-head">Pulsar &amp; Radio ISM Propagation</div>

            <div class="ns-slider-row">
              <div class="ns-slider-head">
                <span>ATNF / McGill Target</span>
              </div>
              <select class="ns-select ns-select-full" data-slot="pulsar-select" data-cursor="pointer" aria-label="Select ATNF or McGill Pulsar">
                <option value="crab">Crab Pulsar (PSR B0531+21)</option>
                <option value="vela">Vela Pulsar (PSR B0833-45)</option>
                <option value="b1919">First Pulsar (PSR B1919+21)</option>
                <option value="j0740">PSR J0740+6620 (NICER 2.08 M&#9737;)</option>
                <option value="j0437">PSR J0437-4715 (NICER 1.42 M&#9737;)</option>
                <option value="j0030">PSR J0030+0451 (NICER 1.34 M&#9737;)</option>
                <option value="b1937">PSR B1937+21 (Fastest Classic MSP)</option>
                <option value="b1913">Hulse-Taylor (PSR B1913+16)</option>
                <option value="j0737">Double Pulsar (PSR J0737-3039A)</option>
                <option value="sgr1935">SGR 1935+2154 (FRB Magnetar)</option>
                <option value="sgr1806">SGR 1806-20 (Giant Flare Magnetar)</option>
                <option value="1e2259">1E 2259+586 (CTB 109 Magnetar)</option>
                <option value="j1745">PSR J1745-2900 (GC Magnetar)</option>
                <option value="j0952">PSR J0952-0607 (Black Widow 2.35 M&#9737;)</option>
              </select>
            </div>

            <div class="ns-slider-row">
              <div class="ns-slider-head">
                <span>Dispersion Measure DM</span>
                <span class="mono" data-val="dm">56.8 pc cm<sup>-3</sup></span>
              </div>
              <input type="range" min="2" max="1500" step="1" value="57" data-param="dm" data-cursor="pointer" aria-label="Dispersion Measure DM" />
            </div>

            <div class="ns-slider-row">
              <div class="ns-slider-head">
                <span>Intrinsic Pulse Width</span>
                <span class="mono" data-val="pulseWidth">2.5 ms</span>
              </div>
              <input type="range" min="0.5" max="15.0" step="0.5" value="2.5" data-param="pulseWidth" data-cursor="pointer" aria-label="Intrinsic Pulse Width" />
            </div>

            <div class="ns-physics-box">
              <div class="ns-physics-title">Relativistic Solver Kernel</div>
              <div class="ns-physics-line">RK4 TOV + Hinderer (2008) Riccati y(r) ODE</div>
              <div class="ns-physics-line">Read et al. (2009) 4-crust + 3-core polytropes</div>
              <div class="ns-physics-line">Cold-plasma &#957;<sup>-2</sup> sweep + Bhat+04 &#957;<sup>-4.4</sup> EMG</div>
            </div>
          </aside>

          <main class="ns-main">
            <div class="ns-kpi-strip" data-slot="kpi-strip"></div>

            <!-- Tab 1: TOV Mass-Radius & NICER Constraints -->
            <section class="ns-panel active" data-panel="tov">
              <div class="ns-grid-2">
                <div class="ns-canvas-card">
                  <div class="ns-card-head">
                    <span class="ns-card-title">Relativistic TOV Mass-Radius Relation &amp; NICER / GW170817 Contours</span>
                    <span class="ns-badge mono" data-badge="mr-badge">SLy4</span>
                  </div>
                  <div class="ns-canvas-wrap ns-tall-wrap">
                    <canvas role="img" class="ns-canvas" data-canvas="mr" data-cursor="crosshair" aria-label="Neutron Star mr plot"></canvas>
                  </div>
                </div>
                <div class="ns-canvas-card">
                  <div class="ns-card-head">
                    <span class="ns-card-title">Tidal Deformability &#923;(M) vs. GW170817 Bound</span>
                    <span class="ns-badge mono" data-badge="lambda-badge">GW170817 &#923;<sub>1.4</sub> &le; 580</span>
                  </div>
                  <div class="ns-canvas-wrap ns-tall-wrap">
                    <canvas role="img" class="ns-canvas" data-canvas="lambda" data-cursor="crosshair" aria-label="Neutron Star lambda plot"></canvas>
                  </div>
                </div>
              </div>
            </section>

            <!-- Tab 2: Interior Structure & Nuclear EoS -->
            <section class="ns-panel" data-panel="interior">
              <div class="ns-grid-2">
                <div class="ns-canvas-card">
                  <div class="ns-card-head">
                    <span class="ns-card-title">Interior Radial Structure: &#961;(r), P(r) &amp; Enclosed Mass m(r)</span>
                    <span class="ns-badge mono" data-badge="interior-badge">M = 1.40 M<sub>&#9737;</sub></span>
                  </div>
                  <div class="ns-canvas-wrap ns-tall-wrap">
                    <canvas role="img" class="ns-canvas" data-canvas="interior" data-cursor="crosshair" aria-label="Neutron Star interior plot"></canvas>
                  </div>
                </div>
                <div class="ns-canvas-card">
                  <div class="ns-card-head">
                    <span class="ns-card-title">Nuclear EoS P(&#961;) &amp; Relativistic Sound Speed c<sub>s</sub><sup>2</sup>/c<sup>2</sup></span>
                    <span class="ns-badge mono" data-badge="eos-badge">Causal c<sub>s</sub><sup>2</sup> &le; c<sup>2</sup></span>
                  </div>
                  <div class="ns-canvas-wrap ns-tall-wrap">
                    <canvas role="img" class="ns-canvas" data-canvas="eos" data-cursor="crosshair" aria-label="Neutron Star eos plot"></canvas>
                  </div>
                </div>
              </div>
            </section>

            <!-- Tab 3: Pulsar P-Pdot & Magnetar Plane -->
            <section class="ns-panel" data-panel="pulsar">
              <div class="ns-grid-2">
                <div class="ns-canvas-card">
                  <div class="ns-card-head">
                    <span class="ns-card-title">Pulsar P-P&#775; Diagram, Magnetar B<sub>QED</sub> &amp; Death Line</span>
                    <span class="ns-badge mono">Click any pulsar</span>
                  </div>
                  <div class="ns-canvas-wrap ns-tall-wrap">
                    <canvas role="img" class="ns-canvas ns-canvas-clickable" data-canvas="ppdot" data-cursor="crosshair" aria-label="Neutron Star ppdot plot"></canvas>
                  </div>
                </div>
                <div class="ns-stack-col">
                  <div class="ns-diag-card" data-slot="pulsar-diag"></div>
                  <div class="ns-canvas-card">
                    <div class="ns-card-head">
                      <span class="ns-card-title">Spin-Down Luminosity E&#775; Budget (14 ATNF / McGill Objects)</span>
                      <span class="ns-badge mono">I = 10<sup>45</sup> g cm<sup>2</sup></span>
                    </div>
                    <div class="ns-canvas-wrap ns-mid-wrap">
                      <canvas role="img" class="ns-canvas" data-canvas="edot" data-cursor="crosshair" aria-label="Neutron Star edot plot"></canvas>
                    </div>
                  </div>
                  <div class="ns-table-card">
                    <div class="ns-card-head">
                      <span class="ns-card-title">ATNF / McGill Pulsar &amp; Magnetar Catalog</span>
                      <span class="ns-badge mono">14 Objects</span>
                    </div>
                    <div class="ns-table-scroll ns-table-compact-scroll">
                      <table class="ns-table">
                        <thead>
                          <tr>
                            <th>Object</th>
                            <th>Class</th>
                            <th>P (s)</th>
                            <th>P&#775; (s s<sup>-1</sup>)</th>
                            <th>B<sub>s</sub> (G)</th>
                            <th>&#964;<sub>c</sub></th>
                          </tr>
                        </thead>
                        <tbody data-slot="pulsar-tbody"></tbody>
                      </table>
                    </div>
                  </div>
                </div>
              </div>
            </section>

            <!-- Tab 4: Dispersed Radio Pulse & EoS Scorecard -->
            <section class="ns-panel" data-panel="radio">
              <div class="ns-grid-2">
                <div class="ns-stack-col">
                  <div class="ns-canvas-card">
                    <div class="ns-card-head">
                      <span class="ns-card-title">Dispersed Radio Dynamic Spectrum (400-1400 MHz Waterfall)</span>
                      <span class="ns-badge mono" data-badge="sweep-badge">DM 56.8</span>
                    </div>
                    <div class="ns-canvas-wrap ns-half-wrap">
                      <canvas role="img" class="ns-canvas" data-canvas="waterfall" data-cursor="crosshair" aria-label="Neutron Star waterfall plot"></canvas>
                    </div>
                  </div>
                  <div class="ns-canvas-card">
                    <div class="ns-card-head">
                      <span class="ns-card-title">ISM-Scattered Pulse Profile (Bhat+04 &#957;<sup>-4.4</sup> EMG Tail)</span>
                      <span class="ns-badge mono" data-badge="scatter-badge">400 / 800 / 1400 MHz</span>
                    </div>
                    <div class="ns-canvas-wrap ns-half-wrap">
                      <canvas role="img" class="ns-canvas" data-canvas="pulse" data-cursor="crosshair" aria-label="Neutron Star pulse plot"></canvas>
                    </div>
                  </div>
                </div>
                <div class="ns-stack-col">
                  <div class="ns-table-card">
                    <div class="ns-card-head">
                      <span class="ns-card-title">Multi-Messenger Nuclear EoS Scorecard (NICER / GW170817 / 2 M<sub>&#9737;</sub>)</span>
                      <span class="ns-badge mono">Click row to load EoS</span>
                    </div>
                    <div class="ns-table-scroll">
                      <table class="ns-table">
                        <thead>
                          <tr>
                            <th>EoS</th>
                            <th>M<sub>TOV</sub></th>
                            <th>R<sub>1.4</sub></th>
                            <th>&#923;<sub>1.4</sub></th>
                            <th>2 M<sub>&#9737;</sub></th>
                            <th>NICER</th>
                            <th>GW170817</th>
                            <th>Verdict</th>
                          </tr>
                        </thead>
                        <tbody data-slot="scorecard-tbody"></tbody>
                      </table>
                    </div>
                  </div>
                  <div class="ns-diag-card" data-slot="radio-readout"></div>
                </div>
              </div>
            </section>
          </main>
        </div>
      </div>
    `;

    this.statusEl = this.el.querySelector('[data-slot="status"]')!;
    this.eosSelect = this.el.querySelector('[data-slot="eos-select"]')!;
    this.pulsarSelect = this.el.querySelector('[data-slot="pulsar-select"]')!;
    this.kpiStripEl = this.el.querySelector('[data-slot="kpi-strip"]')!;
    this.pulsarDiagEl = this.el.querySelector('[data-slot="pulsar-diag"]')!;
    this.pulsarTableBodyEl = this.el.querySelector('[data-slot="pulsar-tbody"]')!;
    this.scorecardBodyEl = this.el.querySelector('[data-slot="scorecard-tbody"]')!;
    this.radioReadoutEl = this.el.querySelector('[data-slot="radio-readout"]')!;

    this.mrCanvas = this.el.querySelector('[data-canvas="mr"]')!;
    this.lambdaCanvas = this.el.querySelector('[data-canvas="lambda"]')!;
    this.interiorCanvas = this.el.querySelector('[data-canvas="interior"]')!;
    this.eosCanvas = this.el.querySelector('[data-canvas="eos"]')!;
    this.ppdotCanvas = this.el.querySelector('[data-canvas="ppdot"]')!;
    this.edotCanvas = this.el.querySelector('[data-canvas="edot"]')!;
    this.waterfallCanvas = this.el.querySelector('[data-canvas="waterfall"]')!;
    this.pulseCanvas = this.el.querySelector('[data-canvas="pulse"]')!;
    this.renderColdSkeletons();
  }

  private renderColdSkeletons(): void {
    if (!this.data) {
      this.kpiStripEl.innerHTML = `<div style="grid-column:1 / -1">${renderSkeletonCardStack({
        label: 'Loading relativistic TOV neutron star and pulsar telemetry',
        cards: [{ titleWidth: 44, lineWidths: [78, 56], compact: true }],
      })}</div>`;
      this.pulsarDiagEl.innerHTML = renderSkeletonLines({
        label: 'Loading pulsar spin-down diagnostics',
        widths: [52, 84, 70, 62],
        includeTitle: true,
      });
      this.scorecardBodyEl.innerHTML = `<tr><td colspan="8">${renderSkeletonCardStack({
        label: 'Computing nuclear EoS scorecard',
        cards: [
          { titleWidth: 42, lineWidths: [80], compact: true },
          { titleWidth: 36, lineWidths: [72], compact: true },
        ],
      })}</td></tr>`;
      this.radioReadoutEl.innerHTML = renderSkeletonLines({
        label: 'Computing ISM dispersion and scattering diagnostics',
        widths: [58, 82, 74, 60],
        includeTitle: true,
      });
    }
    if (!this.benchmarks && this.benchAbortCtrl !== null) {
      this.pulsarTableBodyEl.innerHTML = `<tr><td colspan="6">${renderSkeletonCardStack({
        label: 'Loading ATNF and McGill pulsar catalog',
        cards: [
          { titleWidth: 48, lineWidths: [78], compact: true },
          { titleWidth: 40, lineWidths: [70], compact: true },
        ],
      })}</td></tr>`;
    }
  }

  private bindEvents(): void {
    this.el.addEventListener('click', (e) => {
      if (e.target === this.el) {
        this.close();
      }
    });

    this.el.querySelector('[data-action="close"]')?.addEventListener('click', () => this.close());

    this.el.querySelector('[data-action="reset"]')?.addEventListener('click', () => {
      uisfx.play('click');
      this.eosPreset = 'sly4';
      this.stiffnessScale = 1.0;
      this.targetMass = 1.40;
      this.pulsarId = 'crab';
      this.dmPcCm3 = 56.77;
      this.pulseWidthMs = 2.5;
      this.syncControlsToState();
      void this.fetchAnalysis();
    });

    this.el.querySelector('[data-action="export-csv"]')?.addEventListener('click', () => {
      void this.runExport('csv');
    });
    this.el.querySelector('[data-action="export-latex"]')?.addEventListener('click', () => {
      void this.runExport('latex');
    });
    this.el.querySelector('[data-action="export-bibtex"]')?.addEventListener('click', () => {
      void this.runExport('bibtex');
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tab = btn.dataset.tab as NeutronStarTabId;
        if (!tab || tab === this.activeTab) return;
        uisfx.play('click');
        this.setActiveTab(tab);
      });
    });

    this.eosSelect.addEventListener('change', () => {
      this.eosPreset = this.eosSelect.value as EosPresetId;
      uisfx.play('click');
      void this.fetchAnalysis();
    });

    this.pulsarSelect.addEventListener('change', () => {
      this.selectPulsarById(this.pulsarSelect.value, true);
    });

    const bindSlider = (param: string, onValue: (val: number) => void) => {
      const input = this.el.querySelector<HTMLInputElement>(`input[data-param="${param}"]`);
      if (!input) return;
      input.addEventListener('input', () => {
        onValue(parseFloat(input.value));
        this.syncSliderReadouts();
        this.scheduleFetch();
      });
    };

    bindSlider('stiffness', (v) => {
      this.stiffnessScale = v;
    });
    bindSlider('targetMass', (v) => {
      this.targetMass = v;
    });
    bindSlider('dm', (v) => {
      this.dmPcCm3 = v;
    });
    bindSlider('pulseWidth', (v) => {
      this.pulseWidthMs = v;
    });

    const bindToggle = (name: string, setter: (v: boolean) => void) => {
      const input = this.el.querySelector<HTMLInputElement>(`input[data-toggle="${name}"]`);
      if (!input) return;
      input.addEventListener('change', () => {
        setter(input.checked);
        this.renderActiveTabVisuals();
      });
    };

    bindToggle('comparison', (v) => {
      this.showComparisonEos = v;
    });
    bindToggle('nicer', (v) => {
      this.showNicerContours = v;
    });
    bindToggle('limits', (v) => {
      this.showGrLimits = v;
    });

    // Clickable P-Pdot canvas to pick pulsars directly
    this.ppdotCanvas.addEventListener('click', (e) => {
      if (this.pulsarHitTargets.length === 0) return;
      const rect = this.ppdotCanvas.getBoundingClientRect();
      const cx = e.clientX - rect.left;
      const cy = e.clientY - rect.top;
      let bestId: string | null = null;
      let bestDist2 = 18 * 18;
      for (const hit of this.pulsarHitTargets) {
        const dx = hit.x - cx;
        const dy = hit.y - cy;
        const d2 = dx * dx + dy * dy;
        if (d2 < bestDist2) {
          bestDist2 = d2;
          bestId = hit.id;
        }
      }
      if (bestId) {
        this.selectPulsarById(bestId, true);
      }
    });
  }

  private selectPulsarById(id: string, syncDm: boolean): void {
    this.pulsarId = id;
    if (syncDm && this.benchmarks) {
      const found = this.benchmarks.pulsars.find((p) => p.id === id);
      if (found) {
        this.dmPcCm3 = Math.max(2, Math.min(1500, found.dm_pc_cm3));
      }
    }
    this.syncControlsToState();
    uisfx.play('click');
    void this.fetchAnalysis();
  }

  private syncControlsToState(): void {
    this.eosSelect.value = this.eosPreset;
    this.pulsarSelect.value = this.pulsarId;
    const setVal = (param: string, val: number) => {
      const el = this.el.querySelector<HTMLInputElement>(`input[data-param="${param}"]`);
      if (el) el.value = String(val);
    };
    setVal('stiffness', this.stiffnessScale);
    setVal('targetMass', this.targetMass);
    setVal('dm', Math.round(this.dmPcCm3));
    setVal('pulseWidth', this.pulseWidthMs);
    this.syncSliderReadouts();
  }

  private syncSliderReadouts(): void {
    const setHtml = (slot: string, html: string) => {
      const el = this.el.querySelector(`[data-val="${slot}"]`);
      if (el) el.innerHTML = html;
    };
    setHtml('stiffness', `${this.stiffnessScale.toFixed(2)}x`);
    setHtml('targetMass', `${this.targetMass.toFixed(2)} M<sub>&#9737;</sub>`);
    setHtml('dm', `${this.dmPcCm3.toFixed(1)} pc cm<sup>-3</sup>`);
    setHtml('pulseWidth', `${this.pulseWidthMs.toFixed(1)} ms`);
  }

  private setActiveTab(tab: NeutronStarTabId): void {
    this.activeTab = tab;
    syncRovingTablistState(Array.from(this.el.querySelectorAll<HTMLButtonElement>('[data-tab]')), (btn) => btn.dataset.tab === tab);
    this.el.querySelectorAll<HTMLElement>('[data-panel]').forEach((panel) => {
      panel.classList.toggle('active', panel.dataset.panel === tab);
    });
    requestAnimationFrame(() => this.renderActiveTabVisuals());
  }

  private attachResizeObserver(): void {
    if (this.resizeObserver || typeof ResizeObserver === 'undefined') return;
    this.resizeObserver = new ResizeObserver(() => {
      if (this.openFlag) {
        this.renderActiveTabVisuals();
      }
    });
    const main = this.el.querySelector('.ns-main');
    if (main) this.resizeObserver.observe(main);
  }

  private detachResizeObserver(): void {
    if (this.resizeObserver) {
      this.resizeObserver.disconnect();
      this.resizeObserver = null;
    }
  }

  private scheduleFetch(): void {
    if (this.fetchTimer !== null) {
      window.clearTimeout(this.fetchTimer);
    }
    this.fetchTimer = window.setTimeout(() => {
      this.fetchTimer = null;
      void this.fetchAnalysis();
    }, 85);
  }

  private async loadBenchmarks(): Promise<void> {
    this.benchAbortCtrl?.abort();
    const ctrl = new AbortController();
    this.benchAbortCtrl = ctrl;
    this.renderColdSkeletons();
    try {
      const res = await fetch(`${API_BASE}/api/neutron-star/benchmarks`, { signal: ctrl.signal });
      if (!res.ok) {
        if (!this.benchmarks) this.pulsarTableBodyEl.innerHTML = '';
        return;
      }
      const bench = (await res.json()) as NeutronStarBenchmarksBundle;
      if (ctrl.signal.aborted) return;
      this.benchmarks = bench;
      if (this.openFlag) {
        this.renderPulsarCatalogTable();
        this.renderActiveTabVisuals();
      }
    } catch {
      if (!ctrl.signal.aborted && !this.benchmarks) {
        this.pulsarTableBodyEl.innerHTML = '';
      }
    } finally {
      if (this.benchAbortCtrl === ctrl) this.benchAbortCtrl = null;
    }
  }

  private buildRequestPayload(): Record<string, unknown> {
    return {
      eos_preset: this.eosPreset,
      stiffness_scale: this.stiffnessScale,
      target_mass_msun: this.targetMass,
      pulsar_id: this.pulsarId,
      dm_pc_cm3: this.dmPcCm3,
      pulse_width_ms: this.pulseWidthMs,
    };
  }

  private async fetchAnalysis(): Promise<void> {
    this.abortCtrl?.abort();
    const ctrl = new AbortController();
    this.abortCtrl = ctrl;
    const seq = ++this.reqSeq;
    this.statusEl.textContent = 'Solving TOV...';
    this.renderColdSkeletons();
    try {
      const res = await fetch(`${API_BASE}/api/neutron-star/analyze`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: ctrl.signal,
        body: JSON.stringify(this.buildRequestPayload()),
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const parsed = (await res.json()) as NeutronStarResult;
      if (ctrl.signal.aborted || seq !== this.reqSeq) return;
      this.data = parsed;
      this.statusEl.textContent = `${parsed.eos_preset_name} | ${parsed.elapsed_ms.toFixed(1)} ms`;
      this.updateAllReadouts();
      requestAnimationFrame(() => this.renderActiveTabVisuals());
    } catch (err) {
      if (ctrl.signal.aborted || (err as { name?: string })?.name === 'AbortError' || seq !== this.reqSeq) return;
      if (!this.data) {
        this.kpiStripEl.innerHTML = '';
        this.pulsarDiagEl.innerHTML = '';
        this.scorecardBodyEl.innerHTML = '';
        this.radioReadoutEl.innerHTML = '';
      }
      const msg = err instanceof Error ? err.message : 'Request failed';
      this.statusEl.textContent = `Error: ${msg}`;
    } finally {
      if (this.abortCtrl === ctrl) this.abortCtrl = null;
    }
  }

  private async runExport(format: 'csv' | 'latex' | 'bibtex'): Promise<void> {
    try {
      const res = await fetch(`${API_BASE}/api/neutron-star/export`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          format,
          params: this.buildRequestPayload(),
        }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const payload = (await res.json()) as {
        format: string;
        filename: string;
        content: string;
      };
      const mime =
        format === 'csv' ? 'text/csv;charset=utf-8' : 'text/plain;charset=utf-8';
      downloadTextFile(payload.content, payload.filename, mime);
      uisfx.play('select');
      this.opts.onNotify?.(
        `Exported ${payload.filename}`,
        `Neutron Star EoS (${this.eosPreset.toUpperCase()})`,
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Export failed';
      this.opts.onNotify?.('Neutron Star Export Failed', msg);
    }
  }

  private updateAllReadouts(): void {
    const d = this.data;
    if (!d) return;

    const pass2m = d.active_scorecard.pass_2msun;
    const passGw = d.active_scorecard.pass_gw170817_lambda;
    const bRatio = d.selected_pulsar.b_surface_g / 4.414e13;

    this.kpiStripEl.innerHTML = `
      <div class="ns-kpi ${pass2m ? 'ns-kpi-good' : 'ns-kpi-warn'}">
        <div class="ns-kpi-label">Max TOV Mass M<sub>TOV</sub></div>
        <div class="ns-kpi-val mono">${d.m_tov_msun.toFixed(2)} M<sub>&#9737;</sub></div>
        <div class="ns-kpi-sub">R = ${d.r_at_m_tov_km.toFixed(2)} km | ${pass2m ? 'Passes 2.01 M<sub>&#9737;</sub>' : 'Below 2.01 M<sub>&#9737;</sub>'}</div>
      </div>
      <div class="ns-kpi ns-kpi-accent">
        <div class="ns-kpi-label">Canonical Radius R<sub>1.4</sub></div>
        <div class="ns-kpi-val mono">${d.r_14_km.toFixed(2)} km</div>
        <div class="ns-kpi-sub">NICER: 11.36 / 12.71 km</div>
      </div>
      <div class="ns-kpi ${passGw ? 'ns-kpi-good' : 'ns-kpi-warn'}">
        <div class="ns-kpi-label">Tidal Deformability &#923;<sub>1.4</sub></div>
        <div class="ns-kpi-val mono">${d.lambda_14.toFixed(0)}</div>
        <div class="ns-kpi-sub">k<sub>2</sub> = ${d.k2_14.toFixed(3)} | GW170817 &#923;&#771; = ${d.lambda_tilde_gw170817.toFixed(0)}</div>
      </div>
      <div class="ns-kpi">
        <div class="ns-kpi-label">Target Star (${d.target_star.mass_msun.toFixed(2)} M<sub>&#9737;</sub>)</div>
        <div class="ns-kpi-val mono">R = ${d.target_star.radius_km.toFixed(2)} km</div>
        <div class="ns-kpi-sub">C = ${d.target_star.compactness.toFixed(3)} | z<sub>surf</sub> = ${d.target_star.surface_redshift_z.toFixed(3)}</div>
      </div>
      <div class="ns-kpi">
        <div class="ns-kpi-label">${escapeHtml(d.selected_pulsar.common_name)}</div>
        <div class="ns-kpi-val mono">B<sub>s</sub> = ${fmtSci(d.selected_pulsar.b_surface_g, 2)} G</div>
        <div class="ns-kpi-sub">&#964;<sub>c</sub> = ${fmtAgeYr(d.selected_pulsar.tau_c_yr)} | ${bRatio >= 1 ? `${bRatio.toFixed(1)} B<sub>QED</sub>` : `${(bRatio * 100).toFixed(1)}% B<sub>QED</sub>`}</div>
      </div>
      <div class="ns-kpi">
        <div class="ns-kpi-label">400-1400 MHz Sweep</div>
        <div class="ns-kpi-val mono">${fmtDurationMs(d.waterfall.sweep_400_to_1400_ms)}</div>
        <div class="ns-kpi-sub">DM ${d.dm_pc_cm3.toFixed(1)} | &#964;<sub>400</sub> = ${fmtDurationMs(d.waterfall.tau_400mhz_ms)}</div>
      </div>
    `;

    const setBadge = (key: string, html: string) => {
      const el = this.el.querySelector(`[data-badge="${key}"]`);
      if (el) el.innerHTML = html;
    };
    setBadge('mr-badge', `${escapeHtml(d.eos_preset_name)} | M<sub>TOV</sub> ${d.m_tov_msun.toFixed(2)} M<sub>&#9737;</sub>`);
    setBadge('lambda-badge', `&#923;<sub>1.4</sub> = ${d.lambda_14.toFixed(0)} (GW170817 &le; 580)`);
    setBadge('interior-badge', `M = ${d.target_star.mass_msun.toFixed(2)} M<sub>&#9737;</sub> | R = ${d.target_star.radius_km.toFixed(2)} km`);
    setBadge('eos-badge', `max c<sub>s</sub><sup>2</sup>/c<sup>2</sup> = ${d.max_cs2_at_tov.toFixed(2)}`);
    setBadge('sweep-badge', `DM ${d.dm_pc_cm3.toFixed(1)} | &#916;t = ${fmtDurationMs(d.waterfall.sweep_400_to_1400_ms)}`);
    setBadge('scatter-badge', `&#964;<sub>400</sub> = ${fmtDurationMs(d.waterfall.tau_400mhz_ms)} | &#964;<sub>1400</sub> = ${fmtDurationMs(d.waterfall.tau_1400mhz_ms)}`);

    this.renderPulsarDiagnosticsCard();
    this.renderPulsarCatalogTable();
    this.renderScorecardTable();
    this.renderRadioReadoutCard();
  }

  private renderPulsarDiagnosticsCard(): void {
    const p = this.data?.selected_pulsar;
    if (!p) return;
    const isMagnetar = p.b_surface_g >= 4.414e13;
    const bQeds = p.b_surface_g / 4.414e13;
    const massNote =
      p.mass_msun !== null ? `${p.mass_msun.toFixed(2)} M<sub>&#9737;</sub>` : 'Canonical 1.4 M<sub>&#9737;</sub>';
    this.pulsarDiagEl.innerHTML = `
      <div class="ns-diag-head">
        <div>
          <div class="ns-diag-title">${escapeHtml(p.common_name)} <span class="mono ns-diag-sub">${escapeHtml(p.name)}</span></div>
          <div class="ns-diag-notes">${escapeHtml(p.notes)}</div>
        </div>
        <span class="ns-pill ${isMagnetar ? 'ns-pill-warn' : 'ns-pill-accent'}">${escapeHtml(p.class_name)}</span>
      </div>
      <div class="ns-diag-grid">
        <div class="ns-diag-stat">
          <span class="ns-diag-k">Spin Period P</span>
          <span class="ns-diag-v mono">${p.period_s < 0.05 ? `${(p.period_s * 1000).toFixed(3)} ms` : `${p.period_s.toFixed(4)} s`}</span>
        </div>
        <div class="ns-diag-stat">
          <span class="ns-diag-k">Spin-Down P&#775;</span>
          <span class="ns-diag-v mono">${fmtSci(p.pdot, 2)} s s<sup>-1</sup></span>
        </div>
        <div class="ns-diag-stat">
          <span class="ns-diag-k">Dipole Field B<sub>s</sub></span>
          <span class="ns-diag-v mono">${fmtSci(p.b_surface_g, 2)} G (${bQeds >= 0.1 ? `${bQeds.toFixed(2)} B<sub>QED</sub>` : `${fmtSci(bQeds, 1)} B<sub>QED</sub>`})</span>
        </div>
        <div class="ns-diag-stat">
          <span class="ns-diag-k">Characteristic Age &#964;<sub>c</sub></span>
          <span class="ns-diag-v mono">${fmtAgeYr(p.tau_c_yr)}</span>
        </div>
        <div class="ns-diag-stat">
          <span class="ns-diag-k">Spin-Down Power E&#775;</span>
          <span class="ns-diag-v mono">${fmtSci(p.edot_erg_s, 2)} erg s<sup>-1</sup></span>
        </div>
        <div class="ns-diag-stat">
          <span class="ns-diag-k">DM / Distance / Mass</span>
          <span class="ns-diag-v mono">${p.dm_pc_cm3.toFixed(1)} pc cm<sup>-3</sup> | ${p.distance_kpc.toFixed(2)} kpc | ${massNote}</span>
        </div>
      </div>
    `;
  }

  private renderPulsarCatalogTable(): void {
    const pulsars = this.benchmarks?.pulsars ?? [];
    if (pulsars.length === 0) return;
    this.pulsarTableBodyEl.innerHTML = pulsars
      .map((p) => {
        const active = p.id === this.pulsarId;
        return `
          <tr class="ns-row-click ${active ? 'ns-row-highlight' : ''}" data-pulsar-id="${escapeHtml(p.id)}" data-cursor="pointer">
            <td><strong>${escapeHtml(p.common_name)}</strong></td>
            <td>${escapeHtml(p.class_name)}</td>
            <td class="mono">${p.period_s < 0.05 ? `${(p.period_s * 1000).toFixed(2)} ms` : `${p.period_s.toFixed(3)} s`}</td>
            <td class="mono">${fmtSci(p.pdot, 1)}</td>
            <td class="mono">${fmtSci(p.b_surface_g, 1)}</td>
            <td class="mono">${fmtAgeYr(p.tau_c_yr)}</td>
          </tr>
        `;
      })
      .join('');

    this.pulsarTableBodyEl.querySelectorAll<HTMLTableRowElement>('tr[data-pulsar-id]').forEach((row) => {
      row.addEventListener('click', () => {
        const id = row.dataset.pulsarId;
        if (id) this.selectPulsarById(id, true);
      });
    });
  }

  private renderScorecardTable(): void {
    const d = this.data;
    if (!d) return;
    const rows = [...d.scorecard];
    const scaled = Math.abs(d.stiffness_scale - 1.0) > 0.005;
    if (scaled) {
      rows.push(d.active_scorecard);
    }

    const badge = (ok: boolean, label?: string) =>
      `<span class="ns-pass-badge ${ok ? 'ns-pass' : 'ns-fail'}">${label ?? (ok ? 'Pass' : 'Fail')}</span>`;

    this.scorecardBodyEl.innerHTML = rows
      .map((row, idx) => {
        const isActiveRow = scaled
          ? idx === rows.length - 1
          : row.preset_id === d.eos_preset_id;
        const nicerPassCount =
          (row.pass_nicer_j0030 ? 1 : 0) +
          (row.pass_nicer_j0740 ? 1 : 0) +
          (row.pass_nicer_j0437 ? 1 : 0);
        const nicerOk = nicerPassCount === 3;
        return `
          <tr class="ns-row-click ${isActiveRow ? 'ns-row-highlight' : ''}" data-eos-id="${escapeHtml(row.preset_id)}" data-cursor="pointer">
            <td><strong>${escapeHtml(row.preset_name)}</strong></td>
            <td class="mono">${row.m_tov_msun.toFixed(2)} M<sub>&#9737;</sub></td>
            <td class="mono">${row.r_14_km.toFixed(2)} km</td>
            <td class="mono">${row.lambda_14.toFixed(0)}</td>
            <td>${badge(row.pass_2msun)}</td>
            <td>${badge(nicerOk, `${nicerPassCount}/3`)}</td>
            <td>${badge(row.pass_gw170817_lambda)}</td>
            <td class="mono">${escapeHtml(row.verdict)}</td>
          </tr>
        `;
      })
      .join('');

    this.scorecardBodyEl.querySelectorAll<HTMLTableRowElement>('tr[data-eos-id]').forEach((row) => {
      row.addEventListener('click', () => {
        const id = row.dataset.eosId as EosPresetId | undefined;
        if (id) {
          this.eosPreset = id;
          this.stiffnessScale = 1.0;
          this.syncControlsToState();
          uisfx.play('click');
          void this.fetchAnalysis();
        }
      });
    });
  }

  private renderRadioReadoutCard(): void {
    const d = this.data;
    if (!d) return;
    const wf = d.waterfall;
    this.radioReadoutEl.innerHTML = `
      <div class="ns-diag-head">
        <div>
          <div class="ns-diag-title">Cold-Plasma Dispersion &amp; ISM Multipath Scattering Diagnostics</div>
          <div class="ns-diag-notes">Active target: ${escapeHtml(d.selected_pulsar.common_name)} (${escapeHtml(d.selected_pulsar.name)}) at DM = ${d.dm_pc_cm3.toFixed(1)} pc cm<sup>-3</sup></div>
        </div>
        <span class="ns-pill ns-pill-accent">Bhat+04 &#957;<sup>-4.4</sup></span>
      </div>
      <div class="ns-diag-grid">
        <div class="ns-diag-stat">
          <span class="ns-diag-k">400 to 1400 MHz Sweep</span>
          <span class="ns-diag-v mono">${fmtDurationMs(wf.sweep_400_to_1400_ms)}</span>
        </div>
        <div class="ns-diag-stat">
          <span class="ns-diag-k">Scattering &#964;<sub>s</sub> (400 MHz)</span>
          <span class="ns-diag-v mono">${fmtDurationMs(wf.tau_400mhz_ms)}</span>
        </div>
        <div class="ns-diag-stat">
          <span class="ns-diag-k">Scattering &#964;<sub>s</sub> (800 MHz)</span>
          <span class="ns-diag-v mono">${fmtDurationMs(wf.tau_800mhz_ms)}</span>
        </div>
        <div class="ns-diag-stat">
          <span class="ns-diag-k">Scattering &#964;<sub>s</sub> (1400 MHz)</span>
          <span class="ns-diag-v mono">${fmtDurationMs(wf.tau_1400mhz_ms)}</span>
        </div>
        <div class="ns-diag-stat">
          <span class="ns-diag-k">Intrinsic Width &#963;<sub>w</sub></span>
          <span class="ns-diag-v mono">${d.pulse_width_ms.toFixed(1)} ms</span>
        </div>
        <div class="ns-diag-stat">
          <span class="ns-diag-k">GW170817 Binary &#923;&#771; (1.46+1.27 M<sub>&#9737;</sub>)</span>
          <span class="ns-diag-v mono">${d.lambda_tilde_gw170817.toFixed(0)} (${d.active_scorecard.pass_gw170817_lambda ? 'Allowed' : 'Disfavored'})</span>
        </div>
      </div>
    `;
  }

  private renderActiveTabVisuals(): void {
    if (!this.data) return;
    if (this.activeTab === 'tov') {
      this.drawMrCanvas();
      this.drawLambdaCanvas();
    } else if (this.activeTab === 'interior') {
      this.drawInteriorCanvas();
      this.drawEosCanvas();
    } else if (this.activeTab === 'pulsar') {
      this.drawPpdotCanvas();
      this.drawEdotCanvas();
    } else if (this.activeTab === 'radio') {
      this.drawWaterfallCanvas();
      this.drawPulseCanvas();
    }
  }

  // -------------------------------------------------------------------------
  // Canvas 1A: Relativistic TOV Mass-Radius Diagram + NICER / GW170817
  // -------------------------------------------------------------------------
  private drawMrCanvas(): void {
    const d = this.data;
    if (!d) return;
    const setup = setupHiDpiCanvas(this.mrCanvas);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const theme = getPlotTheme();

    ctx.fillStyle = theme.panelBg;
    ctx.fillRect(0, 0, w, h);

    const pad = { l: 56, r: 20, t: 22, b: 44 };
    const pw = Math.max(80, w - pad.l - pad.r);
    const ph = Math.max(80, h - pad.t - pad.b);

    const rMin = 8.0;
    const rMax = 16.5;
    const mMin = 0.6;
    const mMax = 2.65;

    const xOf = (r: number) => pad.l + ((r - rMin) / (rMax - rMin)) * pw;
    const yOf = (m: number) => pad.t + ph - ((m - mMin) / (mMax - mMin)) * ph;

    // Gridlines
    ctx.strokeStyle = theme.grid;
    ctx.lineWidth = 1;
    for (let r = 9; r <= 16; r += 1) {
      const x = xOf(r);
      ctx.beginPath();
      ctx.moveTo(x, pad.t);
      ctx.lineTo(x, pad.t + ph);
      ctx.stroke();
    }
    for (let m = 0.8; m <= 2.601; m += 0.2) {
      const y = yOf(m);
      ctx.beginPath();
      ctx.moveTo(pad.l, y);
      ctx.lineTo(pad.l + pw, y);
      ctx.stroke();
    }

    // Clip to plot interior for shaded zones & curves
    ctx.save();
    ctx.beginPath();
    ctx.rect(pad.l, pad.t, pw, ph);
    ctx.clip();

    // 1. Buchdahl (R = 9/4 GM/c^2) & Causal (R = 2.94 GM/c^2) exclusion wedges
    const rGSun = 1.476625;
    if (this.showGrLimits) {
      // Causal exclusion wedge: R < 2.94 * G M / c^2
      ctx.beginPath();
      ctx.moveTo(xOf(rMin), yOf(mMax));
      ctx.lineTo(xOf(2.94 * rGSun * mMax), yOf(mMax));
      ctx.lineTo(xOf(2.94 * rGSun * mMin), yOf(mMin));
      ctx.lineTo(xOf(rMin), yOf(mMin));
      ctx.closePath();
      ctx.fillStyle = theme.isLight ? 'rgba(190, 18, 60, 0.08)' : 'rgba(251, 113, 133, 0.11)';
      ctx.fill();

      // Buchdahl exclusion wedge: R < 2.25 * G M / c^2
      ctx.beginPath();
      ctx.moveTo(xOf(rMin), yOf(mMax));
      ctx.lineTo(xOf(2.25 * rGSun * mMax), yOf(mMax));
      ctx.lineTo(xOf(2.25 * rGSun * mMin), yOf(mMin));
      ctx.lineTo(xOf(rMin), yOf(mMin));
      ctx.closePath();
      ctx.fillStyle = theme.isLight ? 'rgba(15, 23, 42, 0.12)' : 'rgba(148, 163, 184, 0.16)';
      ctx.fill();

      ctx.strokeStyle = theme.rose;
      ctx.setLineDash([4, 4]);
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(xOf(2.94 * rGSun * mMin), yOf(mMin));
      ctx.lineTo(xOf(2.94 * rGSun * mMax), yOf(mMax));
      ctx.stroke();
      ctx.setLineDash([]);

      ctx.font = `600 10px ${UI_SANS}`;
      ctx.fillStyle = theme.rose;
      ctx.fillText('Causal Limit', xOf(8.25), yOf(2.44));
      ctx.fillStyle = theme.textMuted;
      ctx.fillText('Buchdahl', xOf(8.18), yOf(2.56));
    }

    // 2. Heavy pulsar 2.01 M_sun horizontal band (PSR J0740 / J0348)
    const y201 = yOf(2.01);
    const y215 = yOf(2.15);
    ctx.fillStyle = theme.isLight ? 'rgba(109, 40, 217, 0.08)' : 'rgba(167, 139, 250, 0.11)';
    ctx.fillRect(pad.l, y215, pw, y201 - y215);
    ctx.strokeStyle = theme.violet;
    ctx.setLineDash([5, 4]);
    ctx.lineWidth = 1.1;
    ctx.beginPath();
    ctx.moveTo(pad.l, y201);
    ctx.lineTo(pad.l + pw, y201);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.font = `600 10px ${UI_SANS}`;
    ctx.fillStyle = theme.violet;
    ctx.fillText('PSR J0740+6620 (2.08 ± 0.07 M☉)', xOf(12.85), yOf(2.18));

    // 3. NICER & GW170817 1-sigma / 2-sigma contours
    if (this.showNicerContours && this.benchmarks) {
      const contourColors: Record<string, string> = {
        nicer_j0030: theme.cyan,
        nicer_j0740: theme.violet,
        nicer_j0437: theme.emerald,
        gw170817: theme.orange,
      };
      for (const c of this.benchmarks.nicer_gw_constraints) {
        const col = contourColors[c.id] ?? theme.cyan;
        // 95% outer contour
        if (c.contour_95_r.length > 2) {
          ctx.beginPath();
          c.contour_95_r.forEach((rv, idx) => {
            const x = xOf(rv);
            const y = yOf(c.contour_95_m[idx]);
            if (idx === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
          });
          ctx.closePath();
          ctx.fillStyle = `${col}1c`;
          ctx.fill();
          ctx.strokeStyle = `${col}66`;
          ctx.lineWidth = 1;
          ctx.stroke();
        }
        // 68% inner contour
        if (c.contour_68_r.length > 2) {
          ctx.beginPath();
          c.contour_68_r.forEach((rv, idx) => {
            const x = xOf(rv);
            const y = yOf(c.contour_68_m[idx]);
            if (idx === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
          });
          ctx.closePath();
          ctx.fillStyle = `${col}36`;
          ctx.fill();
          ctx.strokeStyle = col;
          ctx.lineWidth = 1.4;
          ctx.stroke();
        }
        // Center crosshair & short label
        const cx = xOf(c.radius_km);
        const cy = yOf(c.mass_msun);
        ctx.fillStyle = col;
        ctx.beginPath();
        ctx.arc(cx, cy, 2.8, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // 4. Comparison EoS family curves
    const eosPalette: Record<string, string> = {
      sly4: theme.cyan,
      ap4: theme.emerald,
      mpa1: theme.violet,
      h4: theme.rose,
      dd2: theme.orange,
    };

    if (this.showComparisonEos) {
      for (const curve of d.comparison_eos) {
        const isSamePreset =
          curve.preset_id === d.eos_preset_id && Math.abs(d.stiffness_scale - 1.0) < 0.005;
        if (isSamePreset) continue;
        const col = eosPalette[curve.preset_id] ?? theme.slate;
        ctx.strokeStyle = `${col}aa`;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        curve.points.forEach((pt, idx) => {
          const x = xOf(pt.radius_km);
          const y = yOf(pt.mass_msun);
          if (idx === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        });
        ctx.stroke();
        const peak = curve.points[curve.points.length - 1];
        if (peak) {
          ctx.font = `600 9.5px ${UI_MONO}`;
          ctx.fillStyle = col;
          ctx.fillText(curve.preset_name, xOf(peak.radius_km) + 4, yOf(peak.mass_msun) - 3);
        }
      }
    }

    // 5. Active EoS M(R) curve (bold gold accent)
    ctx.strokeStyle = theme.accent;
    ctx.lineWidth = 3.0;
    ctx.beginPath();
    d.mr_sequence.forEach((pt, idx) => {
      const x = xOf(pt.radius_km);
      const y = yOf(pt.mass_msun);
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    // Mark M_TOV peak
    const peak = d.mr_sequence[d.mr_sequence.length - 1];
    if (peak) {
      const px = xOf(peak.radius_km);
      const py = yOf(peak.mass_msun);
      ctx.fillStyle = theme.accent;
      ctx.beginPath();
      ctx.arc(px, py, 5, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = theme.panelBg;
      ctx.lineWidth = 1.5;
      ctx.stroke();
      ctx.font = `700 10.5px ${UI_MONO}`;
      ctx.fillStyle = theme.accent;
      ctx.fillText(
        `${d.eos_preset_name} (${peak.mass_msun.toFixed(2)} M☉)`,
        Math.min(px + 7, pad.l + pw - 115),
        Math.max(py - 7, pad.t + 14),
      );
    }

    // Mark Target Star M_target on active curve
    const tx = xOf(d.target_star.radius_km);
    const ty = yOf(d.target_star.mass_msun);
    ctx.fillStyle = theme.text;
    ctx.beginPath();
    ctx.arc(tx, ty, 5.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = theme.accent;
    ctx.lineWidth = 2.2;
    ctx.stroke();

    ctx.restore();

    // Axes & Ticks
    ctx.strokeStyle = theme.border;
    ctx.lineWidth = 1.2;
    ctx.strokeRect(pad.l, pad.t, pw, ph);

    ctx.fillStyle = theme.textSec;
    ctx.font = `500 10.5px ${UI_MONO}`;
    ctx.textAlign = 'center';
    for (let r = 9; r <= 16; r += 1) {
      ctx.fillText(`${r}`, xOf(r), pad.t + ph + 16);
    }
    ctx.textAlign = 'right';
    for (let m = 0.8; m <= 2.601; m += 0.2) {
      ctx.fillText(m.toFixed(1), pad.l - 7, yOf(m) + 3.5);
    }

    // Axis titles
    ctx.textAlign = 'center';
    ctx.fillStyle = theme.text;
    ctx.font = `600 11.5px ${UI_SANS}`;
    ctx.fillText('Neutron Star Radius R (km)', pad.l + pw / 2, h - 10);

    ctx.save();
    ctx.translate(16, pad.t + ph / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.fillText('Gravitational Mass M (M☉)', 0, 0);
    ctx.restore();

    // Compact legend in bottom-right
    const legItems: Array<{ label: string; color: string }> = [
      { label: `Active: ${d.eos_preset_name}`, color: theme.accent },
      { label: 'NICER J0030+0451', color: theme.cyan },
      { label: 'NICER J0437-4715', color: theme.emerald },
      { label: 'NICER J0740+6620', color: theme.violet },
      { label: 'GW170817 (LIGO)', color: theme.orange },
    ];
    const legW = 148;
    const legH = legItems.length * 16 + 10;
    const legX = pad.l + pw - legW - 8;
    const legY = pad.t + ph - legH - 8;
    ctx.fillStyle = theme.isLight ? 'rgba(255,255,255,0.92)' : 'rgba(13,16,23,0.88)';
    ctx.fillRect(legX, legY, legW, legH);
    ctx.strokeStyle = theme.border;
    ctx.lineWidth = 1;
    ctx.strokeRect(legX, legY, legW, legH);
    ctx.textAlign = 'left';
    ctx.font = `500 10px ${UI_SANS}`;
    legItems.forEach((item, i) => {
      const yy = legY + 14 + i * 16;
      ctx.fillStyle = item.color;
      ctx.fillRect(legX + 8, yy - 6, 10, 6);
      ctx.fillStyle = theme.textSec;
      ctx.fillText(item.label, legX + 24, yy);
    });
  }

  // -------------------------------------------------------------------------
  // Canvas 1B: Tidal Deformability Lambda(M) vs GW170817 Bound
  // -------------------------------------------------------------------------
  private drawLambdaCanvas(): void {
    const d = this.data;
    if (!d) return;
    const setup = setupHiDpiCanvas(this.lambdaCanvas);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const theme = getPlotTheme();

    ctx.fillStyle = theme.panelBg;
    ctx.fillRect(0, 0, w, h);

    const pad = { l: 62, r: 20, t: 22, b: 44 };
    const pw = Math.max(80, w - pad.l - pad.r);
    const ph = Math.max(80, h - pad.t - pad.b);

    const mMin = 1.0;
    const mMax = 2.45;
    const logLMin = 0.5; // ~3
    const logLMax = 3.8; // ~6300

    const xOf = (m: number) => pad.l + ((m - mMin) / (mMax - mMin)) * pw;
    const yOf = (lam: number) => {
      const lv = Math.log10(Math.max(1.0, lam));
      return pad.t + ph - ((lv - logLMin) / (logLMax - logLMin)) * ph;
    };

    // Grid
    ctx.strokeStyle = theme.grid;
    ctx.lineWidth = 1;
    for (let m = 1.0; m <= 2.41; m += 0.2) {
      const x = xOf(m);
      ctx.beginPath();
      ctx.moveTo(x, pad.t);
      ctx.lineTo(x, pad.t + ph);
      ctx.stroke();
    }
    for (let p = 1; p <= 3; p += 1) {
      const y = yOf(Math.pow(10, p));
      ctx.beginPath();
      ctx.moveTo(pad.l, y);
      ctx.lineTo(pad.l + pw, y);
      ctx.stroke();
    }

    ctx.save();
    ctx.beginPath();
    ctx.rect(pad.l, pad.t, pw, ph);
    ctx.clip();

    // GW170817 90% credible band at M = 1.4 M_sun: Lambda_1.4 = 190 (+390/-120) -> [70, 580]
    const y580 = yOf(580);
    const y70 = yOf(70);
    const y190 = yOf(190);
    const x14 = xOf(1.40);

    // Shaded upper-limit disallowed band above 580 around 1.4 M_sun
    ctx.fillStyle = theme.isLight ? 'rgba(194, 65, 12, 0.08)' : 'rgba(251, 146, 60, 0.11)';
    ctx.fillRect(xOf(1.33), y580, xOf(1.47) - xOf(1.33), y70 - y580);

    // Horizontal dashed GW170817 90% upper bound line Lambda_1.4 <= 580
    ctx.strokeStyle = theme.orange;
    ctx.setLineDash([5, 4]);
    ctx.lineWidth = 1.3;
    ctx.beginPath();
    ctx.moveTo(pad.l, y580);
    ctx.lineTo(pad.l + pw, y580);
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.font = `600 10px ${UI_SANS}`;
    ctx.fillStyle = theme.orange;
    ctx.textAlign = 'right';
    ctx.fillText('GW170817 90% Bound: Λ₁.₄ ≤ 580', pad.l + pw - 8, y580 - 6);
    ctx.textAlign = 'left';

    // GW170817 error bar at M = 1.40 M_sun
    ctx.strokeStyle = theme.orange;
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.moveTo(x14, y70);
    ctx.lineTo(x14, y580);
    ctx.moveTo(x14 - 7, y70);
    ctx.lineTo(x14 + 7, y70);
    ctx.moveTo(x14 - 7, y580);
    ctx.lineTo(x14 + 7, y580);
    ctx.stroke();
    ctx.fillStyle = theme.orange;
    ctx.beginPath();
    ctx.arc(x14, y190, 4.2, 0, Math.PI * 2);
    ctx.fill();

    // Comparison EoS Lambda(M) curves
    const eosPalette: Record<string, string> = {
      sly4: theme.cyan,
      ap4: theme.emerald,
      mpa1: theme.violet,
      h4: theme.rose,
      dd2: theme.orange,
    };

    if (this.showComparisonEos) {
      for (const curve of d.comparison_eos) {
        if (curve.preset_id === d.eos_preset_id && Math.abs(d.stiffness_scale - 1.0) < 0.005) {
          continue;
        }
        const col = eosPalette[curve.preset_id] ?? theme.slate;
        ctx.strokeStyle = `${col}b0`;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        let started = false;
        for (const pt of curve.points) {
          if (pt.mass_msun < mMin || pt.lambda_tidal <= 0) continue;
          const x = xOf(pt.mass_msun);
          const y = yOf(pt.lambda_tidal);
          if (!started) {
            ctx.moveTo(x, y);
            started = true;
          } else {
            ctx.lineTo(x, y);
          }
        }
        ctx.stroke();
      }
    }

    // Active EoS Lambda(M) curve
    ctx.strokeStyle = theme.accent;
    ctx.lineWidth = 3.0;
    ctx.beginPath();
    let started = false;
    for (const pt of d.mr_sequence) {
      if (pt.mass_msun < mMin || pt.lambda_tidal <= 0) continue;
      const x = xOf(pt.mass_msun);
      const y = yOf(pt.lambda_tidal);
      if (!started) {
        ctx.moveTo(x, y);
        started = true;
      } else {
        ctx.lineTo(x, y);
      }
    }
    ctx.stroke();

    // Highlight active Lambda_1.4
    if (d.lambda_14 > 0) {
      const lx = xOf(1.40);
      const ly = yOf(d.lambda_14);
      ctx.fillStyle = theme.accent;
      ctx.beginPath();
      ctx.arc(lx, ly, 5.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = theme.panelBg;
      ctx.lineWidth = 1.6;
      ctx.stroke();
      ctx.font = `700 10.5px ${UI_MONO}`;
      ctx.fillStyle = theme.accent;
      ctx.fillText(`Λ₁.₄ = ${d.lambda_14.toFixed(0)}`, lx + 9, ly - 6);
    }

    // Highlight target mass star
    if (d.target_star.lambda_tidal > 0 && d.target_star.mass_msun >= mMin) {
      const tx = xOf(d.target_star.mass_msun);
      const ty = yOf(d.target_star.lambda_tidal);
      ctx.fillStyle = theme.text;
      ctx.beginPath();
      ctx.arc(tx, ty, 4.8, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = theme.accent;
      ctx.lineWidth = 2;
      ctx.stroke();
    }

    ctx.restore();

    // Axes & labels
    ctx.strokeStyle = theme.border;
    ctx.lineWidth = 1.2;
    ctx.strokeRect(pad.l, pad.t, pw, ph);

    ctx.fillStyle = theme.textSec;
    ctx.font = `500 10.5px ${UI_MONO}`;
    ctx.textAlign = 'center';
    for (let m = 1.0; m <= 2.41; m += 0.2) {
      ctx.fillText(m.toFixed(1), xOf(m), pad.t + ph + 16);
    }
    ctx.textAlign = 'right';
    for (const val of [10, 100, 1000, 5000]) {
      const y = yOf(val);
      if (y >= pad.t && y <= pad.t + ph) {
        ctx.fillText(`${val}`, pad.l - 7, y + 3.5);
      }
    }

    ctx.textAlign = 'center';
    ctx.fillStyle = theme.text;
    ctx.font = `600 11.5px ${UI_SANS}`;
    ctx.fillText('Neutron Star Mass M (M☉)', pad.l + pw / 2, h - 10);

    ctx.save();
    ctx.translate(16, pad.t + ph / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.fillText('Tidal Deformability Λ = (2/3) k₂ C⁻⁵', 0, 0);
    ctx.restore();

    // Legend top-right
    const legItems = [
      { label: `Active: ${d.eos_preset_name}`, color: theme.accent },
      { label: 'SLy4 (Soft-Fiducial)', color: theme.cyan },
      { label: 'AP4 (Compact)', color: theme.emerald },
      { label: 'MPA1 (Stiff-Med)', color: theme.violet },
      { label: 'DD2 / H4 (Stiff)', color: theme.rose },
    ];
    const legW = 148;
    const legH = legItems.length * 16 + 10;
    const legX = pad.l + pw - legW - 8;
    const legY = pad.t + 8;
    ctx.fillStyle = theme.isLight ? 'rgba(255,255,255,0.92)' : 'rgba(13,16,23,0.88)';
    ctx.fillRect(legX, legY, legW, legH);
    ctx.strokeStyle = theme.border;
    ctx.lineWidth = 1;
    ctx.strokeRect(legX, legY, legW, legH);
    ctx.textAlign = 'left';
    ctx.font = `500 10px ${UI_SANS}`;
    legItems.forEach((item, i) => {
      const yy = legY + 14 + i * 16;
      ctx.fillStyle = item.color;
      ctx.fillRect(legX + 8, yy - 6, 10, 6);
      ctx.fillStyle = theme.textSec;
      ctx.fillText(item.label, legX + 24, yy);
    });
  }

  // -------------------------------------------------------------------------
  // Canvas 2A: Interior Radial Structure rho(r), P(r), m(r)
  // -------------------------------------------------------------------------
  private drawInteriorCanvas(): void {
    const d = this.data;
    if (!d || d.interior_profile.length < 2) return;
    const setup = setupHiDpiCanvas(this.interiorCanvas);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const theme = getPlotTheme();

    ctx.fillStyle = theme.panelBg;
    ctx.fillRect(0, 0, w, h);

    const pad = { l: 58, r: 54, t: 22, b: 44 };
    const pw = Math.max(80, w - pad.l - pad.r);
    const ph = Math.max(80, h - pad.t - pad.b);

    const rMax = Math.max(10.0, d.target_star.radius_km * 1.04);
    const mMax = Math.max(1.5, d.target_star.mass_msun * 1.15);

    const xOf = (r: number) => pad.l + (r / rMax) * pw;
    // Left axis: normalized density rho/rho_c and pressure P/P_c on [0, 1.05]
    const yNorm = (v: number) => pad.t + ph - (Math.max(0, Math.min(1.05, v)) / 1.05) * ph;
    // Right axis: enclosed mass m(r) [M_sun]
    const yMass = (m: number) => pad.t + ph - (Math.max(0, Math.min(mMax, m)) / mMax) * ph;

    // Grid
    ctx.strokeStyle = theme.grid;
    ctx.lineWidth = 1;
    for (let i = 0; i <= 5; i += 1) {
      const y = yNorm(i * 0.2);
      ctx.beginPath();
      ctx.moveTo(pad.l, y);
      ctx.lineTo(pad.l + pw, y);
      ctx.stroke();
    }
    for (let r = 2; r < rMax; r += 2) {
      const x = xOf(r);
      ctx.beginPath();
      ctx.moveTo(x, pad.t);
      ctx.lineTo(x, pad.t + ph);
      ctx.stroke();
    }

    const rhoC = Math.max(1e14, d.interior_profile[0].rho_g_cm3);
    const pC = Math.max(1e30, d.interior_profile[0].p_dyne_cm2);

    // Crust-core boundary (rho ~ 0.5 * rho_nuc = 1.4e14 g cm^-3)
    const crustPt = d.interior_profile.find((pt) => pt.rho_g_cm3 <= 1.4e14);
    if (crustPt) {
      const cx = xOf(crustPt.r_km);
      const sx = xOf(d.target_star.radius_km);
      ctx.fillStyle = theme.isLight ? 'rgba(3, 105, 161, 0.08)' : 'rgba(56, 189, 248, 0.10)';
      ctx.fillRect(cx, pad.t, Math.max(2, sx - cx), ph);
      ctx.strokeStyle = theme.cyan;
      ctx.setLineDash([4, 3]);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(cx, pad.t);
      ctx.lineTo(cx, pad.t + ph);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.font = `600 9.5px ${UI_SANS}`;
      ctx.fillStyle = theme.cyan;
      ctx.textAlign = 'right';
      ctx.fillText('Crust', cx - 4, pad.t + 14);
    }

    // Density profile rho(r)/rho_c
    ctx.strokeStyle = theme.cyan;
    ctx.lineWidth = 2.6;
    ctx.beginPath();
    d.interior_profile.forEach((pt, idx) => {
      const x = xOf(pt.r_km);
      const y = yNorm(pt.rho_g_cm3 / rhoC);
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    // Pressure profile P(r)/P_c
    ctx.strokeStyle = theme.rose;
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    d.interior_profile.forEach((pt, idx) => {
      const x = xOf(pt.r_km);
      const y = yNorm(pt.p_dyne_cm2 / pC);
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    // Sound speed c_s^2(r)/c^2
    ctx.strokeStyle = theme.emerald;
    ctx.setLineDash([5, 3]);
    ctx.lineWidth = 2.0;
    ctx.beginPath();
    d.interior_profile.forEach((pt, idx) => {
      const x = xOf(pt.r_km);
      const y = yNorm(pt.cs2);
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();
    ctx.setLineDash([]);

    // Enclosed mass m(r) on right axis
    ctx.strokeStyle = theme.accent;
    ctx.lineWidth = 2.8;
    ctx.beginPath();
    d.interior_profile.forEach((pt, idx) => {
      const x = xOf(pt.r_km);
      const y = yMass(pt.enclosed_mass_msun);
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    // Frame & ticks
    ctx.strokeStyle = theme.border;
    ctx.lineWidth = 1.2;
    ctx.strokeRect(pad.l, pad.t, pw, ph);

    ctx.fillStyle = theme.textSec;
    ctx.font = `500 10.5px ${UI_MONO}`;
    ctx.textAlign = 'center';
    for (let r = 0; r <= rMax; r += 2) {
      ctx.fillText(`${r}`, xOf(r), pad.t + ph + 16);
    }
    ctx.textAlign = 'right';
    for (let i = 0; i <= 5; i += 1) {
      const v = i * 0.2;
      ctx.fillText(v.toFixed(1), pad.l - 7, yNorm(v) + 3.5);
    }
    ctx.textAlign = 'left';
    ctx.fillStyle = theme.accent;
    for (let i = 0; i <= 5; i += 1) {
      const mv = (mMax * i) / 5;
      ctx.fillText(mv.toFixed(2), pad.l + pw + 6, yMass(mv) + 3.5);
    }

    // Axis labels
    ctx.textAlign = 'center';
    ctx.fillStyle = theme.text;
    ctx.font = `600 11.5px ${UI_SANS}`;
    ctx.fillText('Radial Coordinate r (km)', pad.l + pw / 2, h - 10);

    ctx.save();
    ctx.translate(16, pad.t + ph / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.fillText('Normalized ρ/ρ₀, P/P₀ & cₛ²/c²', 0, 0);
    ctx.restore();

    ctx.save();
    ctx.translate(w - 13, pad.t + ph / 2);
    ctx.rotate(Math.PI / 2);
    ctx.fillStyle = theme.accent;
    ctx.fillText('Enclosed Mass m(r) (M☉)', 0, 0);
    ctx.restore();

    // Legend
    const legItems = [
      { label: `ρ(r)/ρ₀ (ρ₀ = ${(rhoC / 2.8e14).toFixed(1)} ρnuc)`, color: theme.cyan },
      { label: `P(r)/P₀ (P₀ = ${fmtSci(pC, 1)})`, color: theme.rose },
      { label: `Enclosed m(r) (M = ${d.target_star.mass_msun.toFixed(2)} M☉)`, color: theme.accent },
      { label: `Sound speed cₛ²/c² (center ${d.target_star.central_cs2.toFixed(2)})`, color: theme.emerald },
    ];
    const legW = 210;
    const legH = legItems.length * 16 + 10;
    const legX = pad.l + 10;
    const legY = pad.t + ph - legH - 10;
    ctx.fillStyle = theme.isLight ? 'rgba(255,255,255,0.92)' : 'rgba(13,16,23,0.88)';
    ctx.fillRect(legX, legY, legW, legH);
    ctx.strokeStyle = theme.border;
    ctx.strokeRect(legX, legY, legW, legH);
    ctx.textAlign = 'left';
    ctx.font = `500 9.8px ${UI_SANS}`;
    legItems.forEach((item, i) => {
      const yy = legY + 14 + i * 16;
      ctx.fillStyle = item.color;
      ctx.fillRect(legX + 8, yy - 6, 10, 6);
      ctx.fillStyle = theme.textSec;
      ctx.fillText(item.label, legX + 24, yy);
    });
  }

  // -------------------------------------------------------------------------
  // Canvas 2B: Nuclear EoS P(rho) (top) & Sound Speed c_s^2/c^2 (bottom)
  // -------------------------------------------------------------------------
  private drawEosCanvas(): void {
    const d = this.data;
    if (!d || d.eos_curve.length < 2) return;
    const setup = setupHiDpiCanvas(this.eosCanvas);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const theme = getPlotTheme();

    ctx.fillStyle = theme.panelBg;
    ctx.fillRect(0, 0, w, h);

    const padL = 58;
    const padR = 20;
    const padT = 18;
    const padB = 42;
    const gap = 24;
    const pw = Math.max(80, w - padL - padR);
    const totalH = Math.max(120, h - padT - padB - gap);
    const hTop = Math.floor(totalH * 0.54);
    const hBot = totalH - hTop;
    const topY0 = padT;
    const botY0 = padT + hTop + gap;

    const lrMin = 13.0;
    const lrMax = 15.6;
    const xOf = (lr: number) => padL + ((lr - lrMin) / (lrMax - lrMin)) * pw;

    // Top panel: log10 P [dyne cm^-2]
    const lpMin = 31.0;
    const lpMax = 36.8;
    const yTop = (lp: number) => topY0 + hTop - ((lp - lpMin) / (lpMax - lpMin)) * hTop;

    // Bottom panel: c_s^2 / c^2
    const csMin = 0.0;
    const csMax = 1.25;
    const yBot = (cs: number) =>
      botY0 + hBot - ((Math.max(csMin, Math.min(csMax, cs)) - csMin) / (csMax - csMin)) * hBot;

    // Grid & vertical density markers (rho_nuc, rho_1, rho_2)
    ctx.strokeStyle = theme.grid;
    ctx.lineWidth = 1;
    for (let lr = 13.5; lr <= 15.51; lr += 0.5) {
      const x = xOf(lr);
      ctx.beginPath();
      ctx.moveTo(x, topY0);
      ctx.lineTo(x, topY0 + hTop);
      ctx.moveTo(x, botY0);
      ctx.lineTo(x, botY0 + hBot);
      ctx.stroke();
    }

    const densityMarks = [
      { lr: Math.log10(2.8e14), label: 'ρnuc', color: theme.cyan },
      { lr: 14.7, label: 'ρ₁', color: theme.textMuted },
      { lr: 15.0, label: 'ρ₂', color: theme.textMuted },
    ];
    for (const m of densityMarks) {
      const x = xOf(m.lr);
      ctx.strokeStyle = `${m.color}80`;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(x, topY0);
      ctx.lineTo(x, topY0 + hTop);
      ctx.moveTo(x, botY0);
      ctx.lineTo(x, botY0 + hBot);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.font = `600 9.5px ${UI_MONO}`;
      ctx.fillStyle = m.color;
      ctx.textAlign = 'center';
      ctx.fillText(m.label, x, topY0 + 12);
    }

    // Top curve: P(rho)
    ctx.save();
    ctx.beginPath();
    ctx.rect(padL, topY0, pw, hTop);
    ctx.clip();
    ctx.strokeStyle = theme.accent;
    ctx.lineWidth = 2.6;
    ctx.beginPath();
    d.eos_curve.forEach((pt, idx) => {
      const x = xOf(pt.log10_rho);
      const y = yTop(pt.log10_p);
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    // Mark central density of target star
    const targetLr = d.target_star.log10_rho_c;
    const targetLp = Math.log10(Math.max(1e30, d.target_star.p_c_dyne_cm2));
    ctx.fillStyle = theme.text;
    ctx.beginPath();
    ctx.arc(xOf(targetLr), yTop(targetLp), 4.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = theme.accent;
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.restore();

    // Bottom panel: causal limit (1.0), conformal limit (1/3), and c_s^2(rho)
    ctx.save();
    ctx.beginPath();
    ctx.rect(padL, botY0, pw, hBot);
    ctx.clip();

    // Superluminal zone > 1
    ctx.fillStyle = theme.isLight ? 'rgba(190, 18, 60, 0.09)' : 'rgba(251, 113, 133, 0.12)';
    ctx.fillRect(padL, botY0, pw, yBot(1.0) - botY0);

    // Causal line c_s^2 = 1
    ctx.strokeStyle = theme.rose;
    ctx.setLineDash([5, 3]);
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(padL, yBot(1.0));
    ctx.lineTo(padL + pw, yBot(1.0));
    ctx.stroke();

    // Conformal QCD line c_s^2 = 1/3
    ctx.strokeStyle = theme.teal;
    ctx.setLineDash([3, 4]);
    ctx.beginPath();
    ctx.moveTo(padL, yBot(1.0 / 3.0));
    ctx.lineTo(padL + pw, yBot(1.0 / 3.0));
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.font = `600 9.5px ${UI_SANS}`;
    ctx.textAlign = 'left';
    ctx.fillStyle = theme.rose;
    ctx.fillText('Causal Limit cₛ² = c²', padL + 6, yBot(1.0) - 4);
    ctx.fillStyle = theme.teal;
    ctx.fillText('Conformal Limit cₛ² = 1/3', padL + 6, yBot(1.0 / 3.0) - 4);

    // Speed of sound curve
    ctx.strokeStyle = theme.emerald;
    ctx.lineWidth = 2.6;
    ctx.beginPath();
    d.eos_curve.forEach((pt, idx) => {
      const x = xOf(pt.log10_rho);
      const y = yBot(pt.cs2);
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    // Mark central c_s^2 of target star
    ctx.fillStyle = theme.text;
    ctx.beginPath();
    ctx.arc(xOf(targetLr), yBot(d.target_star.central_cs2), 4.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = theme.emerald;
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.restore();

    // Borders & tick labels
    ctx.strokeStyle = theme.border;
    ctx.lineWidth = 1.2;
    ctx.strokeRect(padL, topY0, pw, hTop);
    ctx.strokeRect(padL, botY0, pw, hBot);

    ctx.fillStyle = theme.textSec;
    ctx.font = `500 10px ${UI_MONO}`;
    ctx.textAlign = 'right';
    for (let lp = 32; lp <= 36; lp += 1) {
      ctx.fillText(`${lp}`, padL - 7, yTop(lp) + 3.5);
    }
    for (const cs of [0.0, 0.33, 0.67, 1.0]) {
      ctx.fillText(cs.toFixed(2), padL - 7, yBot(cs) + 3.5);
    }
    ctx.textAlign = 'center';
    for (let lr = 13.0; lr <= 15.51; lr += 0.5) {
      ctx.fillText(lr.toFixed(1), xOf(lr), botY0 + hBot + 15);
    }

    ctx.fillStyle = theme.text;
    ctx.font = `600 11.5px ${UI_SANS}`;
    ctx.fillText('Rest-Mass Density log₁₀(ρ / g cm⁻³)', padL + pw / 2, h - 9);

    ctx.save();
    ctx.translate(15, topY0 + hTop / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.fillText('log₁₀ P (dyne cm⁻²)', 0, 0);
    ctx.restore();

    ctx.save();
    ctx.translate(15, botY0 + hBot / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.fillText('cₛ² / c²', 0, 0);
    ctx.restore();
  }

  // -------------------------------------------------------------------------
  // Canvas 3A: Pulsar P-Pdot Diagram & Magnetar Plane
  // -------------------------------------------------------------------------
  private drawPpdotCanvas(): void {
    const pulsars = this.benchmarks?.pulsars ?? [];
    const setup = setupHiDpiCanvas(this.ppdotCanvas);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const theme = getPlotTheme();

    ctx.fillStyle = theme.panelBg;
    ctx.fillRect(0, 0, w, h);

    const pad = { l: 60, r: 22, t: 24, b: 44 };
    const pw = Math.max(80, w - pad.l - pad.r);
    const ph = Math.max(80, h - pad.t - pad.b);

    const lpMin = -3.1; // 0.8 ms
    const lpMax = 1.4; // 25 s
    const lpdMin = -21.5;
    const lpdMax = -8.5;

    const xOf = (logP: number) => pad.l + ((logP - lpMin) / (lpMax - lpMin)) * pw;
    const yOf = (logPd: number) => pad.t + ph - ((logPd - lpdMin) / (lpdMax - lpdMin)) * ph;

    // Grid
    ctx.strokeStyle = theme.grid;
    ctx.lineWidth = 1;
    for (let lp = -3; lp <= 1; lp += 1) {
      const x = xOf(lp);
      ctx.beginPath();
      ctx.moveTo(x, pad.t);
      ctx.lineTo(x, pad.t + ph);
      ctx.stroke();
    }
    for (let lpd = -21; lpd <= -9; lpd += 2) {
      const y = yOf(lpd);
      ctx.beginPath();
      ctx.moveTo(pad.l, y);
      ctx.lineTo(pad.l + pw, y);
      ctx.stroke();
    }

    ctx.save();
    ctx.beginPath();
    ctx.rect(pad.l, pad.t, pw, ph);
    ctx.clip();

    // 1. Pulsar death line graveyard shading: log10(Pdot) < 3*log10(P) - 16.55
    ctx.beginPath();
    ctx.moveTo(xOf(lpMin), yOf(3 * lpMin - 16.55));
    ctx.lineTo(xOf(lpMax), yOf(3 * lpMax - 16.55));
    ctx.lineTo(xOf(lpMax), yOf(lpdMin));
    ctx.lineTo(xOf(lpMin), yOf(lpdMin));
    ctx.closePath();
    ctx.fillStyle = theme.isLight ? 'rgba(100, 116, 139, 0.12)' : 'rgba(148, 163, 184, 0.10)';
    ctx.fill();

    ctx.strokeStyle = theme.slate;
    ctx.setLineDash([6, 4]);
    ctx.lineWidth = 1.3;
    ctx.beginPath();
    ctx.moveTo(xOf(lpMin), yOf(3 * lpMin - 16.55));
    ctx.lineTo(xOf(lpMax), yOf(3 * lpMax - 16.55));
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.font = `600 9.5px ${UI_SANS}`;
    ctx.fillStyle = theme.textMuted;
    ctx.fillText('Pulsar Death Line', xOf(0.15), yOf(-16.8));

    // 2. Constant surface dipole field B_s lines: log10(Pdot) = 2*log10(B/3.2e19) - log10(P)
    for (const logB of [8, 10, 12, 14, 15]) {
      const cB = 2 * (logB - Math.log10(3.2e19));
      ctx.strokeStyle = theme.isLight ? 'rgba(3, 105, 161, 0.25)' : 'rgba(56, 189, 248, 0.22)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(xOf(lpMin), yOf(cB - lpMin));
      ctx.lineTo(xOf(lpMax), yOf(cB - lpMax));
      ctx.stroke();
      const labelLp = logB >= 14 ? 0.55 : -2.55;
      const labelLpd = cB - labelLp;
      if (labelLpd > lpdMin + 0.5 && labelLpd < lpdMax - 0.5) {
        ctx.font = `500 9px ${UI_MONO}`;
        ctx.fillStyle = theme.cyan;
        drawMathText(ctx, `10^{${logB}} G`, xOf(labelLp), yOf(labelLpd) - 3, { align: 'left', size: 9, weight: 500, color: theme.cyan, family: UI_MONO });
      }
    }

    // 3. QED critical field B_QED = 4.414e13 G highlighted
    const cQed = 2 * (Math.log10(4.414e13) - Math.log10(3.2e19));
    ctx.strokeStyle = theme.rose;
    ctx.setLineDash([5, 3]);
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(xOf(lpMin), yOf(cQed - lpMin));
    ctx.lineTo(xOf(lpMax), yOf(cQed - lpMax));
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.font = `700 9.5px ${UI_SANS}`;
    ctx.fillStyle = theme.rose;
    ctx.fillText('B(QED) = 4.4×10¹³ G (Magnetars)', xOf(-1.65), yOf(cQed + 1.65) - 6);

    // 4. Constant characteristic age tau_c lines: log10(Pdot) = log10(P) - log10(2 * tau_c_s)
    for (const [yr, label] of [
      [1e3, '1 kyr'],
      [1e5, '100 kyr'],
      [1e7, '10 Myr'],
      [1e9, '1 Gyr'],
    ] as Array<[number, string]>) {
      const cAge = -Math.log10(2.0 * yr * 3.15576e7);
      ctx.strokeStyle = theme.isLight ? 'rgba(154, 101, 8, 0.22)' : 'rgba(234, 179, 8, 0.20)';
      ctx.setLineDash([2, 4]);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(xOf(lpMin), yOf(lpMin + cAge));
      ctx.lineTo(xOf(lpMax), yOf(lpMax + cAge));
      ctx.stroke();
      ctx.setLineDash([]);
      const lx = -1.9;
      const ly = lx + cAge;
      if (ly > lpdMin + 0.5 && ly < lpdMax - 0.5) {
        ctx.font = `500 9px ${UI_MONO}`;
        ctx.fillStyle = theme.amber;
        ctx.fillText(label, xOf(lx), yOf(ly) - 3);
      }
    }

    // 5. Plot all 14 curated ATNF / McGill pulsars & magnetars
    const classColors: Record<string, string> = {
      'Young Pulsar': theme.cyan,
      'Canonical Pulsar': theme.slate,
      'Millisecond Pulsar': theme.emerald,
      'Relativistic Binary': theme.violet,
      Magnetar: theme.rose,
    };

    this.pulsarHitTargets = [];
    for (const p of pulsars) {
      const x = xOf(Math.log10(p.period_s));
      const y = yOf(Math.log10(p.pdot));
      this.pulsarHitTargets.push({ id: p.id, x, y });
      const col = classColors[p.class_name] ?? theme.accent;
      const isSelected = p.id === this.pulsarId;

      if (isSelected) {
        ctx.strokeStyle = theme.accent;
        ctx.lineWidth = 2.4;
        ctx.beginPath();
        ctx.arc(x, y, 9, 0, Math.PI * 2);
        ctx.stroke();
      }

      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.arc(x, y, isSelected ? 5.2 : 4.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = theme.panelBg;
      ctx.lineWidth = 1.2;
      ctx.stroke();

      // Short non-overlapping labels for iconic objects + selected
      const shortNames: Record<string, string> = {
        crab: 'Crab',
        vela: 'Vela',
        b1919: 'B1919+21',
        j0740: 'J0740',
        j0437: 'J0437',
        j0030: 'J0030',
        b1937: 'B1937',
        b1913: 'Hulse-Taylor',
        j0737: 'J0737A',
        sgr1935: 'SGR 1935',
        sgr1806: 'SGR 1806',
        '1e2259': '1E 2259',
        j1745: 'J1745 GC',
        j0952: 'J0952',
      };
      const offsetY: Record<string, number> = {
        j0740: -7,
        j0437: -7,
        j0030: 12,
        j0952: 12,
        j1745: 12,
        sgr1935: -8,
      };
      const label = shortNames[p.id] ?? p.common_name;
      ctx.font = `${isSelected ? '700' : '500'} 9.5px ${UI_SANS}`;
      ctx.fillStyle = isSelected ? theme.accent : theme.textSec;
      ctx.textAlign = x > pad.l + pw - 75 ? 'right' : 'left';
      const dx = x > pad.l + pw - 75 ? -7 : 7;
      ctx.fillText(label, x + dx, y + (offsetY[p.id] ?? -5));
    }

    ctx.restore();

    // Frame & tick labels
    ctx.strokeStyle = theme.border;
    ctx.lineWidth = 1.2;
    ctx.strokeRect(pad.l, pad.t, pw, ph);

    ctx.fillStyle = theme.textSec;
    ctx.font = `500 10.5px ${UI_MONO}`;
    ctx.textAlign = 'center';
    for (const [lp, txt] of [
      [-3, '1 ms'],
      [-2, '10 ms'],
      [-1, '0.1 s'],
      [0, '1 s'],
      [1, '10 s'],
    ] as Array<[number, string]>) {
      ctx.fillText(txt, xOf(lp), pad.t + ph + 16);
    }
    ctx.textAlign = 'right';
    for (let lpd = -21; lpd <= -9; lpd += 2) {
      drawMathText(ctx, `10^{${lpd}}`, pad.l - 6, yOf(lpd) + 3.5, { align: 'right', size: 10, color: theme.textMuted, family: UI_MONO });
    }

    ctx.textAlign = 'center';
    ctx.fillStyle = theme.text;
    ctx.font = `600 11.5px ${UI_SANS}`;
    ctx.fillText('Spin Period P (s)', pad.l + pw / 2, h - 10);

    ctx.save();
    ctx.translate(15, pad.t + ph / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.fillText('Period Derivative Ṗ (s s⁻¹)', 0, 0);
    ctx.restore();
  }

  // -------------------------------------------------------------------------
  // Canvas 3B: Spin-down luminosity E_dot horizontal log bar chart
  // -------------------------------------------------------------------------
  private drawEdotCanvas(): void {
    const pulsars = this.benchmarks?.pulsars ?? [];
    const setup = setupHiDpiCanvas(this.edotCanvas);
    if (!setup || pulsars.length === 0) return;
    const { ctx, w, h } = setup;
    const theme = getPlotTheme();

    ctx.fillStyle = theme.panelBg;
    ctx.fillRect(0, 0, w, h);

    const sorted = [...pulsars].sort((a, b) => b.edot_erg_s - a.edot_erg_s).slice(0, 10);
    const pad = { l: 112, r: 58, t: 12, b: 28 };
    const pw = Math.max(60, w - pad.l - pad.r);
    const ph = Math.max(60, h - pad.t - pad.b);

    const logMin = 30.5;
    const logMax = 39.2;
    const xOf = (le: number) =>
      pad.l + ((Math.max(logMin, Math.min(logMax, le)) - logMin) / (logMax - logMin)) * pw;

    const rowH = ph / sorted.length;
    sorted.forEach((p, idx) => {
      const y = pad.t + idx * rowH;
      const le = Math.log10(Math.max(1e30, p.edot_erg_s));
      const bw = Math.max(3, xOf(le) - pad.l);
      const isSelected = p.id === this.pulsarId;

      ctx.fillStyle = isSelected
        ? theme.accent
        : p.class_name === 'Magnetar'
          ? theme.rose
          : p.class_name === 'Millisecond Pulsar'
            ? theme.emerald
            : theme.cyan;
      ctx.fillRect(pad.l, y + 3, bw, Math.max(6, rowH - 6));

      ctx.font = `${isSelected ? '700' : '500'} 9.8px ${UI_SANS}`;
      ctx.fillStyle = isSelected ? theme.accent : theme.textSec;
      ctx.textAlign = 'right';
      const shortBarLabels: Record<string, string> = {
        crab: 'Crab Pulsar',
        vela: 'Vela Pulsar',
        b1919: 'PSR B1919+21',
        j0740: 'PSR J0740+6620',
        j0437: 'PSR J0437-4715',
        j0030: 'PSR J0030+0451',
        b1937: 'PSR B1937+21',
        b1913: 'Hulse-Taylor',
        j0737: 'Double Pulsar A',
        sgr1935: 'SGR 1935+2154',
        sgr1806: 'SGR 1806-20',
        '1e2259': '1E 2259+586',
        j1745: 'PSR J1745-2900',
        j0952: 'PSR J0952-0607',
      };
      ctx.fillText(shortBarLabels[p.id] ?? p.name, pad.l - 6, y + rowH * 0.66);

      ctx.font = `500 9.5px ${UI_MONO}`;
      ctx.fillStyle = theme.textMuted;
      ctx.textAlign = 'left';
      drawMathText(ctx, `10^{${le.toFixed(1)}}`, pad.l + bw + 5, y + rowH * 0.66, { align: 'left', size: 9.5, weight: 500, color: theme.textMuted, family: UI_MONO });
    });

    ctx.strokeStyle = theme.border;
    ctx.beginPath();
    ctx.moveTo(pad.l, pad.t);
    ctx.lineTo(pad.l, pad.t + ph);
    ctx.lineTo(pad.l + pw, pad.t + ph);
    ctx.stroke();

    ctx.fillStyle = theme.textMuted;
    ctx.font = `500 9.8px ${UI_MONO}`;
    ctx.textAlign = 'center';
    ctx.fillText('log₁₀ Ė (erg s⁻¹)', pad.l + pw / 2, h - 7);
  }

  // -------------------------------------------------------------------------
  // Canvas 4A: 400-1400 MHz Dispersed Radio Dynamic Spectrum Waterfall
  // -------------------------------------------------------------------------
  private drawWaterfallCanvas(): void {
    const d = this.data;
    if (!d) return;
    const wf = d.waterfall;
    const setup = setupHiDpiCanvas(this.waterfallCanvas);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const theme = getPlotTheme();

    ctx.fillStyle = theme.panelBg;
    ctx.fillRect(0, 0, w, h);

    const pad = { l: 58, r: 20, t: 18, b: 40 };
    const pw = Math.max(80, w - pad.l - pad.r);
    const ph = Math.max(80, h - pad.t - pad.b);

    const cellW = pw / wf.n_time;
    const cellH = ph / wf.n_freq;

    // Render waterfall cells (low freq at bottom, high freq at top)
    for (let f = 0; f < wf.n_freq; f += 1) {
      const y = pad.t + ph - (f + 1) * cellH;
      for (let t = 0; t < wf.n_time; t += 1) {
        const val = wf.intensity[f * wf.n_time + t] ?? 0;
        const [r, g, b] = plasmaRgb(Math.pow(val, 0.72), theme.isLight);
        ctx.fillStyle = `rgb(${r},${g},${b})`;
        ctx.fillRect(pad.l + t * cellW, y, Math.ceil(cellW + 0.5), Math.ceil(cellH + 0.5));
      }
    }

    // Overlay exact cold-plasma nu^-2 dispersion track
    const xOfT = (tMs: number) =>
      pad.l + ((tMs - wf.t_min_ms) / Math.max(1e-6, wf.t_max_ms - wf.t_min_ms)) * pw;
    const yOfNu = (nu: number) =>
      pad.t + ph - ((nu - wf.nu_min_mhz) / Math.max(1, wf.nu_max_mhz - wf.nu_min_mhz)) * ph;

    ctx.strokeStyle = theme.isLight ? '#111318' : '#38bdf8';
    ctx.setLineDash([4, 3]);
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    let started = false;
    for (let i = 0; i <= 40; i += 1) {
      const nu = wf.nu_min_mhz + ((wf.nu_max_mhz - wf.nu_min_mhz) * i) / 40;
      const dt =
        4.148808e6 *
        d.dm_pc_cm3 *
        (1.0 / (nu * nu) - 1.0 / (wf.nu_max_mhz * wf.nu_max_mhz));
      const x = xOfT(dt);
      const y = yOfNu(nu);
      if (!started) {
        ctx.moveTo(x, y);
        started = true;
      } else {
        ctx.lineTo(x, y);
      }
    }
    ctx.stroke();
    ctx.setLineDash([]);

    // Frame & Ticks
    ctx.strokeStyle = theme.border;
    ctx.lineWidth = 1.2;
    ctx.strokeRect(pad.l, pad.t, pw, ph);

    ctx.fillStyle = theme.textSec;
    ctx.font = `500 10px ${UI_MONO}`;
    ctx.textAlign = 'right';
    for (const nu of [400, 600, 800, 1000, 1200, 1400]) {
      ctx.fillText(`${nu}`, pad.l - 6, yOfNu(nu) + 3.5);
    }
    ctx.textAlign = 'center';
    for (let i = 0; i <= 4; i += 1) {
      const tVal = wf.t_min_ms + ((wf.t_max_ms - wf.t_min_ms) * i) / 4;
      ctx.fillText(fmtDurationMs(Math.max(0, tVal)), xOfT(tVal), pad.t + ph + 15);
    }

    ctx.fillStyle = theme.text;
    ctx.font = `600 11px ${UI_SANS}`;
    ctx.fillText('Arrival Delay Relative to 1400 MHz (ν⁻² Dispersion)', pad.l + pw / 2, h - 8);

    ctx.save();
    ctx.translate(15, pad.t + ph / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.fillText('Freq ν (MHz)', 0, 0);
    ctx.restore();
  }

  // -------------------------------------------------------------------------
  // Canvas 4B: De-dispersed ISM-Scattered Pulse Profile (400 / 800 / 1400 MHz)
  // -------------------------------------------------------------------------
  private drawPulseCanvas(): void {
    const d = this.data;
    if (!d || d.scattered_pulse.length < 2) return;
    const setup = setupHiDpiCanvas(this.pulseCanvas);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const theme = getPlotTheme();

    ctx.fillStyle = theme.panelBg;
    ctx.fillRect(0, 0, w, h);

    const pad = { l: 54, r: 20, t: 18, b: 40 };
    const pw = Math.max(80, w - pad.l - pad.r);
    const ph = Math.max(80, h - pad.t - pad.b);

    const tMin = d.scattered_pulse[0].t_ms;
    const tMax = d.scattered_pulse[d.scattered_pulse.length - 1].t_ms;
    const xOf = (t: number) => pad.l + ((t - tMin) / Math.max(1e-6, tMax - tMin)) * pw;
    const yOf = (f: number) => pad.t + ph - (Math.max(0, Math.min(1.08, f)) / 1.08) * ph;

    // Grid
    ctx.strokeStyle = theme.grid;
    ctx.lineWidth = 1;
    for (const v of [0.25, 0.5, 0.75, 1.0]) {
      const y = yOf(v);
      ctx.beginPath();
      ctx.moveTo(pad.l, y);
      ctx.lineTo(pad.l + pw, y);
      ctx.stroke();
    }

    const drawSeries = (
      getter: (pt: ScatteredPulsePoint) => number,
      color: string,
      width: number,
      dashed = false,
    ) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.setLineDash(dashed ? [4, 3] : []);
      ctx.beginPath();
      d.scattered_pulse.forEach((pt, idx) => {
        const x = xOf(pt.t_ms);
        const y = yOf(getter(pt));
        if (idx === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();
      ctx.setLineDash([]);
    };

    drawSeries((p) => p.flux_intrinsic, theme.textMuted, 1.4, true);
    drawSeries((p) => p.flux_1400mhz, theme.cyan, 2.2);
    drawSeries((p) => p.flux_800mhz, theme.emerald, 2.2);
    drawSeries((p) => p.flux_400mhz, theme.rose, 2.6);

    ctx.strokeStyle = theme.border;
    ctx.lineWidth = 1.2;
    ctx.strokeRect(pad.l, pad.t, pw, ph);

    ctx.fillStyle = theme.textSec;
    ctx.font = `500 10px ${UI_MONO}`;
    ctx.textAlign = 'right';
    for (const v of [0, 0.5, 1.0]) {
      ctx.fillText(v.toFixed(1), pad.l - 6, yOf(v) + 3.5);
    }
    ctx.textAlign = 'center';
    for (let i = 0; i <= 4; i += 1) {
      const tv = tMin + ((tMax - tMin) * i) / 4;
      ctx.fillText(`${tv.toFixed(1)}`, xOf(tv), pad.t + ph + 15);
    }

    ctx.fillStyle = theme.text;
    ctx.font = `600 11px ${UI_SANS}`;
    ctx.fillText('De-dispersed Pulse Phase Time (ms)', pad.l + pw / 2, h - 8);

    ctx.save();
    ctx.translate(15, pad.t + ph / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.fillText('Normalized Flux', 0, 0);
    ctx.restore();

    // Legend
    const legItems = [
      { label: '400 MHz (Strong tail)', color: theme.rose },
      { label: '800 MHz (UHF)', color: theme.emerald },
      { label: '1400 MHz (L-band)', color: theme.cyan },
      { label: 'Intrinsic Gaussian', color: theme.textMuted },
    ];
    const legW = 148;
    const legH = legItems.length * 15 + 8;
    const legX = pad.l + pw - legW - 8;
    const legY = pad.t + 8;
    ctx.fillStyle = theme.isLight ? 'rgba(255,255,255,0.92)' : 'rgba(13,16,23,0.88)';
    ctx.fillRect(legX, legY, legW, legH);
    ctx.strokeStyle = theme.border;
    ctx.strokeRect(legX, legY, legW, legH);
    ctx.textAlign = 'left';
    ctx.font = `500 9.6px ${UI_SANS}`;
    legItems.forEach((item, i) => {
      const yy = legY + 13 + i * 15;
      ctx.fillStyle = item.color;
      ctx.fillRect(legX + 8, yy - 6, 10, 5);
      ctx.fillStyle = theme.textSec;
      ctx.fillText(item.label, legX + 23, yy);
    });
  }

}
