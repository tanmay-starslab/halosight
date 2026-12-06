import '../styles/substructure-lab-modal.css';
import { API_BASE } from '../api/client';
import { store } from '../state/store';
import { uisfx } from '../utils/uisfx';
import { drawMathText, formatMathHtml, escapeHtml } from '../utils/mathFormat';
import { iconSvg } from './IconSprite';

import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { UI_SANS } from '../utils/typography';
export type SubstructurePresetId =
  | 'milky_way_tng50'
  | 'm31_elvis_pair'
  | 'fire2_baryonic_vs_dmo'
  | 'saga_analog';

export type PhysicsModeId = 'baryonic' | 'dmo';
export type SubstructureViewTab = 'overview' | 'shmf_lf' | 'tbtf' | 'plane' | 'table';
export type ShmfSubMode = 'shmf' | 'mstar' | 'mv';
export type TbtfSubMode = 'vc' | 'vmax';
export type PlaneSubMode = 'disk3d' | 'mc_hist' | 'poles';
export type RadialSubMode = 'radial' | 'table';
export type SatSortKey = 'name' | 'm_sub' | 'm_star' | 'v_max' | 'v_half' | 'r_frac' | 'state';

interface ShmfBin {
  log10_mu_center: number;
  log10_mu_min: number;
  log10_mu_max: number;
  count_diff: number;
  dn_dlog10_mu: number;
  dn_dlog10_mu_err: number;
  count_cum: number;
  count_cum_err: number;
  f_luminous: number;
  f_dark: number;
  f_luminous_lo: number;
  f_luminous_hi: number;
}

interface BenchmarkCurvePoint {
  x: number;
  y: number;
  y_lo: number | null;
  y_hi: number | null;
}

interface ShmfResult {
  n_total_subhalos: number;
  n_luminous: number;
  n_dark: number;
  f_dark_overall: number;
  alpha_mle: number;
  alpha_err: number;
  mu_min_fit: number;
  mu_max_fit: number;
  norm_cum_at_1e3: number;
  bins: ShmfBin[];
  aquarius_curve: BenchmarkCurvePoint[];
  elvis_curve: BenchmarkCurvePoint[];
  tng50_curve: BenchmarkCurvePoint[];
}

interface SatLfPoint {
  log10_mstar: number;
  n_cum: number;
  n_cum_err: number;
}

interface SatMvPoint {
  m_v: number;
  n_cum: number;
  n_cum_err: number;
}

interface SatelliteLfResult {
  n_bright_saga: number;
  n_classical_mw_like: number;
  mstar_cum: SatLfPoint[];
  mv_cum: SatMvPoint[];
  mw_mstar_benchmark: BenchmarkCurvePoint[];
  m31_mstar_benchmark: BenchmarkCurvePoint[];
  saga_mstar_envelope: BenchmarkCurvePoint[];
  mw_mv_benchmark: BenchmarkCurvePoint[];
  m31_mv_benchmark: BenchmarkCurvePoint[];
  saga_mv_envelope: BenchmarkCurvePoint[];
}

interface ClassicalDsphPoint {
  name: string;
  r_half_kpc: number;
  v_half_kms: number;
  v_half_err_kms: number;
  log10_mstar: number;
  m_v_mag: number;
}

interface SubhaloVcCurve {
  subhalo_id: number;
  name: string;
  v_max_kms: number;
  r_max_kpc: number;
  r_half_kpc: number;
  v_half_kms: number;
  core_factor: number;
  is_luminous: boolean;
  is_massive_failure: boolean;
  r_grid_kpc: number[];
  vc_kms: number[];
}

interface VmaxFuncPoint {
  v_max_kms: number;
  n_cum: number;
  n_cum_dmo_ref: number;
}

interface TbtfResult {
  v_max_threshold_kms: number;
  n_above_25_kms: number;
  n_above_30_kms: number;
  n_massive_failures: number;
  n_massive_failures_dmo_ref: number;
  n_massive_failures_baryonic_ref: number;
  baryonic_suppression_fraction: number;
  classical_dsphs: ClassicalDsphPoint[];
  subhalo_curves: SubhaloVcCurve[];
  vmax_function: VmaxFuncPoint[];
}

interface SatellitePlanePoint {
  subhalo_id: number;
  name: string;
  pos_kpc: [number, number, number];
  vel_kms: [number, number, number];
  proj_major_kpc: number;
  proj_inter_kpc: number;
  proj_minor_kpc: number;
  pole_lon_deg: number;
  pole_lat_deg: number;
  has_valid_pole?: boolean;
  is_corotating: boolean;
  log10_mstar: number;
  v_max_kms: number;
}

interface McHistBin {
  ca_center: number;
  count: number;
  fraction: number;
}

interface PlaneOfSatellitesResult {
  n_satellites_used: number;
  c_over_a: number;
  b_over_a: number;
  c_over_a_reduced: number;
  b_over_a_reduced: number;
  delta_rms_kpc: number;
  plane_normal: [number, number, number];
  major_axis: [number, number, number];
  inter_axis: [number, number, number];
  mean_orbital_pole: [number, number, number];
  pole_alignment_deg: number;
  pole_dispersion_deg: number;
  f_corotating: number;
  n_mc: number;
  p_value_ca: number;
  p_value_poles: number;
  mc_ca_median: number;
  mc_ca_p05: number;
  mc_ca_p95: number;
  mc_ca_histogram: McHistBin[];
  satellites: SatellitePlanePoint[];
}

interface RadialSubstructureBin {
  r_over_r200_center: number;
  r_over_r200_min: number;
  r_over_r200_max: number;
  n_subhalos: number;
  n_dmo_ref: number;
  depletion_ratio_hydro_over_dmo: number;
  cumulative_fraction: number;
  n_luminous: number;
  n_quenched: number;
  f_quenched: number;
  f_quenched_lo: number;
  f_quenched_hi: number;
}

interface SubhaloRecord {
  id: number;
  name: string;
  m_sub_msun: number;
  m_peak_msun: number;
  mu_ratio: number;
  m_star_msun: number;
  m_v_mag: number | null;
  v_max_kms: number;
  r_max_kpc: number;
  r_half_kpc: number;
  v_half_kms: number;
  pos_kpc: [number, number, number];
  vel_kms: [number, number, number];
  r_3d_kpc: number;
  r_over_r200: number;
  is_luminous: boolean;
  is_quenched: boolean;
  is_massive_failure: boolean;
  core_factor: number;
}

interface SubstructureAnalyzeResponse {
  preset: string;
  preset_label: string;
  physics_mode: string;
  physics_mode_label: string;
  host_m200_msun: number;
  host_r200_kpc: number;
  shmf: ShmfResult;
  satellite_lf: SatelliteLfResult;
  tbtf: TbtfResult;
  planes: PlaneOfSatellitesResult;
  radial_bins: RadialSubstructureBin[];
  f_quenched_overall: number;
  inner_depletion_ratio: number;
  subhalos_table: SubhaloRecord[];
  provenance: string;
  elapsed_ms: number;
  csv: string;
  apj_latex: string;
}

export interface SubstructureLabModalOptions {
  onNotify?: (message: string, sub?: string) => void;
  onClose?: () => void;
}


function formatPValue(p: number): string {
  if (!Number.isFinite(p)) return 'N/A';
  if (p < 0.001) return '< 0.001';
  if (p < 0.01) return p.toFixed(4);
  return p.toFixed(3);
}

function formatPExpr(sym: string, p: number): string {
  if (!Number.isFinite(p)) return `${sym} = N/A`;
  if (p < 0.001) return `${sym} < 0.001`;
  return `${sym} = ${formatPValue(p)}`;
}

function formatLogMass(val: number): string {
  if (!Number.isFinite(val) || val <= 0) return 'Dark';
  return Math.log10(val).toFixed(2);
}

interface ThemePalette {
  isLight: boolean;
  bg: string;
  plotBg: string;
  grid: string;
  axis: string;
  text: string;
  muted: string;
  primary: string;
  secondary: string;
  danger: string;
  dangerFill: string;
  success: string;
  gold: string;
  violet: string;
  bandFill: string;
  diskFill: string;
  diskStroke: string;
}

function getThemePalette(isLight: boolean, cvd: boolean): ThemePalette {
  if (isLight) {
    return {
      isLight: true,
      bg: '#fafaf7',
      plotBg: '#ffffff',
      grid: 'rgba(17, 24, 39, 0.09)',
      axis: 'rgba(17, 24, 39, 0.45)',
      text: '#111827',
      muted: '#4b5563',
      primary: cvd ? '#0072B2' : '#0369a1',
      secondary: cvd ? '#009E73' : '#0f766e',
      danger: cvd ? '#D55E00' : '#be123c',
      dangerFill: cvd ? 'rgba(213, 94, 0, 0.16)' : 'rgba(190, 18, 60, 0.14)',
      success: cvd ? '#009E73' : '#047857',
      gold: cvd ? '#E69F00' : '#b45309',
      violet: cvd ? '#CC79A7' : '#6d28d9',
      bandFill: cvd ? 'rgba(0, 114, 178, 0.14)' : 'rgba(180, 83, 9, 0.13)',
      diskFill: cvd ? 'rgba(0, 114, 178, 0.12)' : 'rgba(3, 105, 161, 0.11)',
      diskStroke: cvd ? 'rgba(0, 114, 178, 0.55)' : 'rgba(3, 105, 161, 0.52)',
    };
  }
  return {
    isLight: false,
    bg: '#0b0e16',
    plotBg: '#0e1320',
    grid: 'rgba(226, 232, 240, 0.09)',
    axis: 'rgba(226, 232, 240, 0.42)',
    text: '#f1f5f9',
    muted: '#94a3b8',
    primary: cvd ? '#56B4E9' : '#38bdf8',
    secondary: cvd ? '#009E73' : '#34d399',
    danger: cvd ? '#D55E00' : '#fb7185',
    dangerFill: cvd ? 'rgba(213, 94, 0, 0.22)' : 'rgba(251, 113, 133, 0.18)',
    success: cvd ? '#009E73' : '#34d399',
    gold: cvd ? '#E69F00' : '#fbbf24',
    violet: cvd ? '#CC79A7' : '#a78bfa',
    bandFill: cvd ? 'rgba(86, 180, 233, 0.16)' : 'rgba(251, 191, 36, 0.14)',
    diskFill: cvd ? 'rgba(86, 180, 233, 0.13)' : 'rgba(56, 189, 248, 0.12)',
    diskStroke: cvd ? 'rgba(86, 180, 233, 0.55)' : 'rgba(56, 189, 248, 0.52)',
  };
}

export class SubstructureLabModal {
  private _focusTrap: ModalFocusTrap | null = null;
  readonly el: HTMLElement;
  private readonly opts: SubstructureLabModalOptions;

  private openState = false;
  private preset: SubstructurePresetId = 'milky_way_tng50';
  private physicsMode: PhysicsModeId = 'baryonic';
  private viewTab: SubstructureViewTab = 'overview';
  private shmfMode: ShmfSubMode = 'shmf';
  private tbtfMode: TbtfSubMode = 'vc';
  private planeMode: PlaneSubMode = 'disk3d';
  private radialMode: RadialSubMode = 'radial';

  private sortKey: SatSortKey = 'v_max';
  private sortAsc = false;

  // Interactive 3D Satellite Plane camera (defaults to crisp ~14 deg tilted edge-on disk view)
  private camYaw = 0.42;
  private camPitch = 0.24;
  private isDragging3d = false;
  private dragStartX = 0;
  private dragStartY = 0;
  private dragStartYaw = 0;
  private dragStartPitch = 0;

  private data: SubstructureAnalyzeResponse | null = null;
  private reqSeq = 0;
  private abortCtrl: AbortController | null = null;

  private statusEl!: HTMLElement;
  private kpiStripEl!: HTMLElement;
  private gridEl!: HTMLElement;
  private shmfCanvasEl!: HTMLCanvasElement;
  private shmfReadoutEl!: HTMLElement;
  private tbtfCanvasEl!: HTMLCanvasElement;
  private tbtfBadgeEl!: HTMLElement;
  private planeCanvasEl!: HTMLCanvasElement;
  private planeReadoutEl!: HTMLElement;
  private radialCanvasWrapEl!: HTMLElement;
  private radialCanvasEl!: HTMLCanvasElement;
  private radialReadoutEl!: HTMLElement;
  private tableWrapEl!: HTMLElement;
  private tableBodyEl!: HTMLElement;
  private presetSelectEl!: HTMLSelectElement;

  private ro: ResizeObserver | null = null;
  private unsubStore: (() => void) | null = null;

  // Hit-testing geometry caches
  private shmfPlotBox = { x: 48, y: 16, w: 200, h: 150, xMin: -4.2, xMax: -0.7, yMin: -0.1, yMax: 2.7 };
  private tbtfPlotBox = { x: 48, y: 16, w: 200, h: 150, logRMin: -1.0, logRMax: 0.48, vMax: 60 };

  constructor(opts: SubstructureLabModalOptions = {}) {
    this.opts = opts;
    this.el = document.createElement('div');
    this.el.id = 'substructure-lab-modal';
    this.el.className = 'modal-backdrop sub-backdrop';
    this.el.setAttribute('data-substructure-lab-modal', '');
    this.el.setAttribute('aria-hidden', 'true');

    this.render();
    this.bindEvents();

    this.unsubStore = store.subscribe((_state, changed) => {
      if (!this.openState) return;
      if (changed.has('theme') || changed.has('colorblindSafe')) {
        this.redrawAll();
      }
    });
  }

  private render(): void {
    this.el.innerHTML = `
      <div
        class="sub-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="cgs-substructure-title"
        tabindex="-1"
        data-substructure-dialog
      >
        <div class="sub-header">
          <div class="sub-header-left">
            <span class="sub-header-icon">${iconSvg('morph-web', 15)}</span>
            <h2 id="cgs-substructure-title" class="sub-title">Substructure &amp; Satellites Lab</h2>
            <span class="sub-status mono" data-slot="sub-status" role="status" aria-live="polite">Ready</span>
          </div>

          <div class="sub-header-controls">
            <select class="sub-select" data-slot="sub-preset" aria-label="Host and simulation preset">
              <option value="milky_way_tng50" selected>Milky Way + TNG50</option>
              <option value="m31_elvis_pair">M31 / ELVIS Pair</option>
              <option value="fire2_baryonic_vs_dmo">FIRE-2 Baryonic vs DMO</option>
              <option value="saga_analog">SAGA Analog</option>
            </select>

            <div class="sub-seg-group" role="group" aria-label="Physics mode">
              <button
                type="button"
                class="sub-seg-btn active"
                data-sub-mode="baryonic"
                aria-pressed="true"
                data-tooltip="Baryonic hydro simulation with central disk tidal disruption and supernova cores"
              >Baryonic</button>
              <button
                type="button"
                class="sub-seg-btn"
                data-sub-mode="dmo"
                aria-pressed="false"
                data-tooltip="Dark-Matter-Only (DMO) benchmark without disk tidal stripping or core formation"
              >DMO</button>
            </div>

            <div class="sub-seg-group" role="group" aria-label="Workspace layout">
              <button type="button" class="sub-seg-btn active" data-sub-tab="overview" aria-pressed="true">4-Panel</button>
              <button type="button" class="sub-seg-btn" data-sub-tab="shmf_lf" aria-pressed="false">SHMF / LF</button>
              <button type="button" class="sub-seg-btn" data-sub-tab="tbtf" aria-pressed="false">TBTF</button>
              <button type="button" class="sub-seg-btn" data-sub-tab="plane" aria-pressed="false">3D Plane</button>
              <button type="button" class="sub-seg-btn" data-sub-tab="table" aria-pressed="false">Table</button>
            </div>

            <button type="button" class="sub-action-btn sub-action-secondary" data-sub-csv data-tooltip="Export subhalo catalog and diagnostics as CSV">
              <span>CSV</span>
            </button>
            <button type="button" class="sub-action-btn" data-sub-latex data-tooltip="Copy ApJ LaTeX deluxetable to clipboard">
              <span>LaTeX</span>
            </button>
            <button type="button" class="icon-btn" data-sub-close aria-label="Close Substructure and Satellites Lab" data-tooltip="Close (Esc)">
              ${iconSvg('close', 14)}
            </button>
          </div>
        </div>

        <div class="sub-kpi-strip" data-slot="sub-kpi-strip"></div>

        <div class="sub-grid mode-overview" data-slot="sub-grid">
          <!-- Panel 1: Cumulative SHMF & Satellite Luminosity Function -->
          <section class="sub-panel" data-sub-panel="shmf" aria-label="Cumulative SHMF and Satellite Luminosity Function">
            <div class="sub-panel-head">
              <div class="sub-panel-head-left">
                <span class="sub-panel-title">${formatMathHtml('SHMF & Satellite LF')}</span>
                <div class="sub-mini-seg" role="group" aria-label="SHMF and LF view">
                  <button type="button" class="sub-mini-btn active" data-shmf-mode="shmf" aria-pressed="true">${formatMathHtml('$N(>\\mu)$')}</button>
                  <button type="button" class="sub-mini-btn" data-shmf-mode="mstar" aria-pressed="false">${formatMathHtml('$N(>M_\\star)$')}</button>
                  <button type="button" class="sub-mini-btn" data-shmf-mode="mv" aria-pressed="false">${formatMathHtml('$N(<M_V)$')}</button>
                </div>
              </div>
              <span class="sub-panel-readout mono" data-slot="shmf-readout">Aquarius / ELVIS / TNG50</span>
            </div>
            <div class="sub-canvas-wrap">
              <canvas role="img" class="sub-canvas" data-slot="shmf-canvas" aria-label="Substructure Lab shmf plot"></canvas>
            </div>
          </section>

          <!-- Panel 2: Too-Big-to-Fail (V_circ vs r_1/2) -->
          <section class="sub-panel" data-sub-panel="tbtf" aria-label="Too-Big-to-Fail Diagnostic">
            <div class="sub-panel-head">
              <div class="sub-panel-head-left">
                <span class="sub-panel-title">${formatMathHtml('Too-Big-to-Fail ($V_{\\rm circ}$ vs $r_{1/2}$)')}</span>
                <div class="sub-mini-seg" role="group" aria-label="TBTF view">
                  <button type="button" class="sub-mini-btn active" data-tbtf-mode="vc" aria-pressed="true">${formatMathHtml('$V_c(r)$')}</button>
                  <button type="button" class="sub-mini-btn" data-tbtf-mode="vmax" aria-pressed="false">${formatMathHtml('$N(>V_{\\max})$')}</button>
                </div>
              </div>
              <span class="sub-tbtf-badge mono" data-slot="tbtf-badge">Failures: --</span>
            </div>
            <div class="sub-canvas-wrap">
              <canvas role="img" class="sub-canvas" data-slot="tbtf-canvas" aria-label="Substructure Lab tbtf plot"></canvas>
            </div>
          </section>

          <!-- Panel 3: Interactive 3D Satellite Plane & Best-Fit Disk Projection -->
          <section class="sub-panel" data-sub-panel="plane" aria-label="3D Plane of Satellites Anisotropy">
            <div class="sub-panel-head">
              <div class="sub-panel-head-left">
                <span class="sub-panel-title">${formatMathHtml('3D Satellite Plane (Pawlowski+14)')}</span>
                <div class="sub-mini-seg" role="group" aria-label="3D Plane view">
                  <button type="button" class="sub-mini-btn active" data-plane-mode="disk3d" aria-pressed="true">3D Disk</button>
                  <button type="button" class="sub-mini-btn" data-plane-mode="mc_hist" aria-pressed="false">${formatMathHtml('MC $p$-val')}</button>
                  <button type="button" class="sub-mini-btn" data-plane-mode="poles" aria-pressed="false">Orbital Poles</button>
                </div>
              </div>
              <span class="sub-panel-readout mono" data-slot="plane-readout">Drag to rotate 3D plane</span>
            </div>
            <div class="sub-canvas-wrap">
              <canvas role="img" class="sub-canvas sub-canvas-grab" data-slot="plane-canvas" aria-label="Substructure Lab plane plot"></canvas>
            </div>
          </section>

          <!-- Panel 4: Radial Distribution, Quenched Fraction & Sortable Table -->
          <section class="sub-panel" data-sub-panel="radial" aria-label="Radial Distribution, Quenched Fraction and Satellite Table">
            <div class="sub-panel-head">
              <div class="sub-panel-head-left">
                <span class="sub-panel-title">${formatMathHtml('Radial Depletion & Quenched Fraction $f_q$')}</span>
                <div class="sub-mini-seg" role="group" aria-label="Radial or table view">
                  <button type="button" class="sub-mini-btn active" data-radial-mode="radial" aria-pressed="true">${formatMathHtml('Radial / $f_q$')}</button>
                  <button type="button" class="sub-mini-btn" data-radial-mode="table" aria-pressed="false">Satellites</button>
                </div>
              </div>
              <span class="sub-panel-readout mono" data-slot="radial-readout">Disk stripping &amp; quenching</span>
            </div>
            <div class="sub-canvas-wrap" data-slot="radial-canvas-wrap">
              <canvas role="img" class="sub-canvas" data-slot="radial-canvas" aria-label="Substructure Lab radial profile plot"></canvas>
            </div>
            <div class="sub-table-scroll" data-slot="sat-table-wrap" hidden>
              <table class="sub-sat-table">
                <thead>
                  <tr>
                    <th data-sort="name">Satellite</th>
                    <th data-sort="m_sub">${formatMathHtml('$\\log M_{\\rm sub}$')}</th>
                    <th data-sort="m_star">${formatMathHtml('$\\log M_\\star$')}</th>
                    <th data-sort="v_max">${formatMathHtml('$V_{\\max}$')}</th>
                    <th data-sort="v_half">${formatMathHtml('$V_{1/2}$')}</th>
                    <th data-sort="r_frac">${formatMathHtml('$r/R_{200c}$')}</th>
                    <th data-sort="state">Status</th>
                  </tr>
                </thead>
                <tbody data-slot="sat-table-tbody"></tbody>
              </table>
            </div>
          </section>
        </div>
      </div>
    `;

    this.statusEl = this.el.querySelector('[data-slot="sub-status"]')!;
    this.kpiStripEl = this.el.querySelector('[data-slot="sub-kpi-strip"]')!;
    this.gridEl = this.el.querySelector('[data-slot="sub-grid"]')!;
    this.presetSelectEl = this.el.querySelector('[data-slot="sub-preset"]')!;
    this.shmfCanvasEl = this.el.querySelector('[data-slot="shmf-canvas"]')!;
    this.shmfReadoutEl = this.el.querySelector('[data-slot="shmf-readout"]')!;
    this.tbtfCanvasEl = this.el.querySelector('[data-slot="tbtf-canvas"]')!;
    this.tbtfBadgeEl = this.el.querySelector('[data-slot="tbtf-badge"]')!;
    this.planeCanvasEl = this.el.querySelector('[data-slot="plane-canvas"]')!;
    this.planeReadoutEl = this.el.querySelector('[data-slot="plane-readout"]')!;
    this.radialCanvasWrapEl = this.el.querySelector('[data-slot="radial-canvas-wrap"]')!;
    this.radialCanvasEl = this.el.querySelector('[data-slot="radial-canvas"]')!;
    this.radialReadoutEl = this.el.querySelector('[data-slot="radial-readout"]')!;
    this.tableWrapEl = this.el.querySelector('[data-slot="sat-table-wrap"]')!;
    this.tableBodyEl = this.el.querySelector('[data-slot="sat-table-tbody"]')!;
  }

  private bindEvents(): void {
    this.el.addEventListener('click', (e) => {
      if (e.target === this.el) this.close();
    });

    this.el.querySelector('[data-sub-close]')?.addEventListener('click', () => this.close());

    this.presetSelectEl.addEventListener('change', () => {
      uisfx.play('select');
      this.preset = this.presetSelectEl.value as SubstructurePresetId;
      void this.fetchAnalysis();
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-sub-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next = btn.dataset.subMode as PhysicsModeId;
        if (next === this.physicsMode) return;
        uisfx.play('select');
        this.physicsMode = next;
        this.syncControls();
        void this.fetchAnalysis();
      });
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-sub-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next = btn.dataset.subTab as SubstructureViewTab;
        if (next === this.viewTab) return;
        uisfx.play('select');
        this.viewTab = next;
        if (next === 'table') {
          this.radialMode = 'table';
        } else if (next === 'overview') {
          this.radialMode = 'radial';
        }
        this.syncControls();
        this.applyLayoutMode();
        requestAnimationFrame(() => this.redrawAll());
      });
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-shmf-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next = btn.dataset.shmfMode as ShmfSubMode;
        if (next === this.shmfMode) return;
        uisfx.play('click');
        this.shmfMode = next;
        this.syncControls();
        this.drawShmfPanel();
      });
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-tbtf-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next = btn.dataset.tbtfMode as TbtfSubMode;
        if (next === this.tbtfMode) return;
        uisfx.play('click');
        this.tbtfMode = next;
        this.syncControls();
        this.drawTbtfPanel();
      });
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-plane-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next = btn.dataset.planeMode as PlaneSubMode;
        if (next === this.planeMode) return;
        uisfx.play('click');
        this.planeMode = next;
        this.syncControls();
        this.drawPlanePanel();
      });
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-radial-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next = btn.dataset.radialMode as RadialSubMode;
        if (next === this.radialMode) return;
        uisfx.play('click');
        this.radialMode = next;
        this.syncControls();
        this.syncRadialOrTable();
        if (next === 'radial') {
          requestAnimationFrame(() => this.drawRadialPanel());
        }
      });
    });

    // Sortable Satellite Table headers
    this.el.querySelectorAll<HTMLTableCellElement>('.sub-sat-table th[data-sort]').forEach((th) => {
      th.addEventListener('click', () => {
        const key = th.dataset.sort as SatSortKey;
        if (this.sortKey === key) {
          this.sortAsc = !this.sortAsc;
        } else {
          this.sortKey = key;
          this.sortAsc = key === 'name' || key === 'r_frac';
        }
        uisfx.play('click');
        this.renderSatelliteTable();
      });
    });

    // Interactive 3D satellite plane drag rotation
    this.planeCanvasEl.addEventListener('pointerdown', (e) => {
      if (this.planeMode !== 'disk3d') return;
      this.isDragging3d = true;
      this.dragStartX = e.clientX;
      this.dragStartY = e.clientY;
      this.dragStartYaw = this.camYaw;
      this.dragStartPitch = this.camPitch;
      this.planeCanvasEl.setPointerCapture(e.pointerId);
    });

    this.planeCanvasEl.addEventListener('pointermove', (e) => {
      if (!this.isDragging3d || this.planeMode !== 'disk3d') return;
      const dx = e.clientX - this.dragStartX;
      const dy = e.clientY - this.dragStartY;
      this.camYaw = this.dragStartYaw + dx * 0.012;
      this.camPitch = Math.max(-1.42, Math.min(1.42, this.dragStartPitch + dy * 0.012));
      this.drawPlanePanel();
    });

    const endDrag = () => {
      this.isDragging3d = false;
    };
    this.planeCanvasEl.addEventListener('pointerup', endDrag);
    this.planeCanvasEl.addEventListener('pointercancel', endDrag);
    this.planeCanvasEl.addEventListener('dblclick', () => {
      if (this.planeMode !== 'disk3d') return;
      this.camYaw = 0.42;
      this.camPitch = 0.24;
      uisfx.play('click');
      this.drawPlanePanel();
    });

    // Hover inspect for SHMF and TBTF canvases
    this.shmfCanvasEl.addEventListener('pointermove', (e) => this.handleShmfHover(e));
    this.tbtfCanvasEl.addEventListener('pointermove', (e) => this.handleTbtfHover(e));

    // CSV & LaTeX export buttons
    this.el.querySelector('[data-sub-csv]')?.addEventListener('click', () => this.exportCsv());
    this.el.querySelector('[data-sub-latex]')?.addEventListener('click', () => this.copyLatex());

    if (typeof ResizeObserver !== 'undefined') {
      this.ro = new ResizeObserver(() => {
        if (this.openState) this.redrawAll();
      });
      this.ro.observe(this.gridEl);
    }
  }

  isOpen(): boolean {
    return this.openState;
  }

  open(preset?: SubstructurePresetId): void {
    (this._focusTrap ??= new ModalFocusTrap(this.el)).activate();
    if (preset) {
      this.preset = preset;
      this.presetSelectEl.value = preset;
    }
    this.openState = true;
    this.el.classList.add('open');
    this.el.setAttribute('aria-hidden', 'false');
    uisfx.play('popover-open');
    this.syncControls();
    this.applyLayoutMode();
    if (!this.data || this.data.preset !== this.preset || this.data.physics_mode !== this.physicsMode) {
      void this.fetchAnalysis();
    } else {
      requestAnimationFrame(() => this.redrawAll());
    }
  }

  close(opts: { silent?: boolean } = {}): void {
    this._focusTrap?.deactivate({ restoreFocus: !opts?.silent });
    this.reqSeq += 1;
    this.abortCtrl?.abort();
    this.abortCtrl = null;
    if (!this.openState) return;
    this.openState = false;
    this.el.classList.remove('open');
    this.el.setAttribute('aria-hidden', 'true');
    if (!opts.silent) uisfx.play('popover-close');
    this.opts.onClose?.();
  }

  destroy(): void {
    this._focusTrap?.destroy();
    this._focusTrap = null;
    this.abortCtrl?.abort();
    this.ro?.disconnect();
    this.unsubStore?.();
    this.el.remove();
  }

  private syncControls(): void {
    this.presetSelectEl.value = this.preset;
    this.el.querySelectorAll<HTMLButtonElement>('[data-sub-mode]').forEach((b) => {
      const act = b.dataset.subMode === this.physicsMode;
      b.classList.toggle('active', act);
      b.setAttribute('aria-pressed', String(act));
    });
    this.el.querySelectorAll<HTMLButtonElement>('[data-sub-tab]').forEach((b) => {
      const act = b.dataset.subTab === this.viewTab;
      b.classList.toggle('active', act);
      b.setAttribute('aria-pressed', String(act));
    });
    this.el.querySelectorAll<HTMLButtonElement>('[data-shmf-mode]').forEach((b) => {
      const act = b.dataset.shmfMode === this.shmfMode;
      b.classList.toggle('active', act);
      b.setAttribute('aria-pressed', String(act));
    });
    this.el.querySelectorAll<HTMLButtonElement>('[data-tbtf-mode]').forEach((b) => {
      const act = b.dataset.tbtfMode === this.tbtfMode;
      b.classList.toggle('active', act);
      b.setAttribute('aria-pressed', String(act));
    });
    this.el.querySelectorAll<HTMLButtonElement>('[data-plane-mode]').forEach((b) => {
      const act = b.dataset.planeMode === this.planeMode;
      b.classList.toggle('active', act);
      b.setAttribute('aria-pressed', String(act));
    });
    this.el.querySelectorAll<HTMLButtonElement>('[data-radial-mode]').forEach((b) => {
      const act = b.dataset.radialMode === this.radialMode;
      b.classList.toggle('active', act);
      b.setAttribute('aria-pressed', String(act));
    });
  }

  private applyLayoutMode(): void {
    this.gridEl.className = `sub-grid mode-${this.viewTab}`;
    const panels: Record<string, HTMLElement | null> = {
      shmf: this.el.querySelector('[data-sub-panel="shmf"]'),
      tbtf: this.el.querySelector('[data-sub-panel="tbtf"]'),
      plane: this.el.querySelector('[data-sub-panel="plane"]'),
      radial: this.el.querySelector('[data-sub-panel="radial"]'),
    };
    const show = (key: keyof typeof panels, visible: boolean) => {
      const el = panels[key];
      if (el) el.hidden = !visible;
    };
    if (this.viewTab === 'overview') {
      show('shmf', true);
      show('tbtf', true);
      show('plane', true);
      show('radial', true);
    } else if (this.viewTab === 'shmf_lf') {
      show('shmf', true);
      show('tbtf', false);
      show('plane', false);
      show('radial', true);
    } else if (this.viewTab === 'tbtf') {
      show('shmf', false);
      show('tbtf', true);
      show('plane', false);
      show('radial', true);
    } else if (this.viewTab === 'plane') {
      show('shmf', false);
      show('tbtf', false);
      show('plane', true);
      show('radial', false);
    } else {
      show('shmf', false);
      show('tbtf', false);
      show('plane', false);
      show('radial', true);
      this.radialMode = 'table';
      this.syncControls();
    }
    this.syncRadialOrTable();
  }

  private syncRadialOrTable(): void {
    const showTable = this.radialMode === 'table';
    this.radialCanvasWrapEl.hidden = showTable;
    this.tableWrapEl.hidden = !showTable;
    if (showTable) {
      this.renderSatelliteTable();
    }
  }

  private async fetchAnalysis(): Promise<void> {
    this.abortCtrl?.abort();
    const ctrl = new AbortController();
    this.abortCtrl = ctrl;
    const seq = ++this.reqSeq;
    this.statusEl.textContent = 'Running Rayon MC…';

    try {
      const resp = await fetch(`${API_BASE}/api/substructure/analyze`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: ctrl.signal,
        body: JSON.stringify({
          preset: this.preset,
          physics_mode: this.physicsMode,
          n_mc: 1000,
        }),
      });
      if (seq !== this.reqSeq || !this.openState || ctrl.signal.aborted) return;
      if (!resp.ok) {
        const text = await resp.text();
        throw new Error(`HTTP ${resp.status}: ${text}`);
      }
      const payload = (await resp.json()) as SubstructureAnalyzeResponse;
      if (seq !== this.reqSeq || !this.openState || ctrl.signal.aborted) return;
      this.data = payload;
      this.statusEl.textContent = `${payload.elapsed_ms.toFixed(1)} ms | N=${payload.shmf.n_total_subhalos}`;
      this.renderKpis();
      this.renderSatelliteTable();
      this.syncRadialOrTable();
      requestAnimationFrame(() => {
        if (this.openState) this.redrawAll();
      });
    } catch (err) {
      if (ctrl.signal.aborted || (err as Error)?.name === 'AbortError') return;
      if (seq !== this.reqSeq || !this.openState) return;
      const msg = err instanceof Error ? err.message : String(err);
      this.statusEl.textContent = 'Error';
      this.opts.onNotify?.('Substructure Lab error', msg);
    }
  }

  private renderKpis(): void {
    const d = this.data;
    if (!d) return;

    const mHost12 = (d.host_m200_msun / 1e12).toFixed(2);
    const failCls =
      d.tbtf.n_massive_failures === 0
        ? 'sub-kpi-ok'
        : d.tbtf.n_massive_failures <= 2
          ? 'sub-kpi-warn'
          : 'sub-kpi-alert';
    const pCls =
      d.planes.p_value_ca < 0.01
        ? 'sub-kpi-alert'
        : d.planes.p_value_ca < 0.05
          ? 'sub-kpi-warn'
          : 'sub-kpi-ok';

    this.kpiStripEl.innerHTML = `
      <div class="sub-kpi-card">
        <span class="sub-kpi-label">${formatMathHtml('Host Halo ($M_{200c}$ / $R_{200c}$)')}</span>
        <span class="sub-kpi-val">${formatMathHtml(`${mHost12}×10^{12} M_sun | ${d.host_r200_kpc.toFixed(0)} kpc`)}</span>
      </div>
      <div class="sub-kpi-card">
        <span class="sub-kpi-label">${formatMathHtml('SHMF MLE Slope $\\alpha$ (Aq: 1.90)')}</span>
        <span class="sub-kpi-val">${formatMathHtml(`${d.shmf.alpha_mle.toFixed(2)} ± ${d.shmf.alpha_err.toFixed(2)}`)}</span>
      </div>
      <div class="sub-kpi-card ${failCls}">
        <span class="sub-kpi-label">${formatMathHtml('Too-Big-to-Fail $N_{\\rm TBTF}$')}</span>
        <span class="sub-kpi-val">${d.tbtf.n_massive_failures} (DMO ${d.tbtf.n_massive_failures_dmo_ref} / Bary ${d.tbtf.n_massive_failures_baryonic_ref})</span>
      </div>
      <div class="sub-kpi-card">
        <span class="sub-kpi-label">${formatMathHtml('Satellites ($N_{\\rm lum}$ / $f_{\\rm dark}$)')}</span>
        <span class="sub-kpi-val">${d.shmf.n_luminous} lum | ${(d.shmf.f_dark_overall * 100).toFixed(0)}% dark</span>
      </div>
      <div class="sub-kpi-card">
        <span class="sub-kpi-label">${formatMathHtml('3D Plane ($c/a$ | $\\Delta_{\\rm rms}$)')}</span>
        <span class="sub-kpi-val">${d.planes.c_over_a.toFixed(3)} | ${d.planes.delta_rms_kpc.toFixed(1)} kpc</span>
      </div>
      <div class="sub-kpi-card ${pCls}">
        <span class="sub-kpi-label">${formatMathHtml('Isotropic Null $p_{\\rm iso}$ (1000 MC)')}</span>
        <span class="sub-kpi-val">${formatPValue(d.planes.p_value_ca)} | ${(d.planes.f_corotating * 100).toFixed(0)}% corot</span>
      </div>
    `;

    // Update TBTF panel badge
    const badgeState =
      d.tbtf.n_massive_failures === 0
        ? 'is-ok'
        : d.tbtf.n_massive_failures <= 2
          ? 'is-warn'
          : 'is-fail';
    this.tbtfBadgeEl.className = `sub-tbtf-badge mono ${badgeState}`;
    this.tbtfBadgeEl.innerHTML = formatMathHtml(
      `$N_{\\rm TBTF} = ${d.tbtf.n_massive_failures}$ (DMO ${d.tbtf.n_massive_failures_dmo_ref} → Bary ${d.tbtf.n_massive_failures_baryonic_ref})`,
    );

    this.planeReadoutEl.innerHTML = formatMathHtml(
      `$c/a = ${d.planes.c_over_a.toFixed(2)}$ | $\\Delta_{\\rm rms} = ${d.planes.delta_rms_kpc.toFixed(1)}$ kpc | $${formatPExpr('p', d.planes.p_value_ca)}$`,
    );
    this.radialReadoutEl.innerHTML = formatMathHtml(
      `Inner survival: ${(d.inner_depletion_ratio * 100).toFixed(0)}% | $f_q = ${(d.f_quenched_overall * 100).toFixed(0)}\\%$`,
    );
  }

  private renderSatelliteTable(): void {
    const d = this.data;
    if (!d) return;
    const rows = [...d.subhalos_table];
    const dir = this.sortAsc ? 1 : -1;
    rows.sort((a, b) => {
      switch (this.sortKey) {
        case 'name':
          return dir * a.name.localeCompare(b.name);
        case 'm_sub':
          return dir * (a.m_sub_msun - b.m_sub_msun);
        case 'm_star':
          return dir * (a.m_star_msun - b.m_star_msun);
        case 'v_max':
          return dir * (a.v_max_kms - b.v_max_kms);
        case 'v_half':
          return dir * (a.v_half_kms - b.v_half_kms);
        case 'r_frac':
          return dir * (a.r_over_r200 - b.r_over_r200);
        case 'state': {
          const score = (s: SubhaloRecord) =>
            s.is_massive_failure ? 3 : !s.is_luminous ? 2 : s.is_quenched ? 1 : 0;
          return dir * (score(a) - score(b));
        }
      }
    });

    this.el.querySelectorAll<HTMLTableCellElement>('.sub-sat-table th[data-sort]').forEach((th) => {
      th.classList.toggle('is-sorted', th.dataset.sort === this.sortKey);
      th.dataset.dir = th.dataset.sort === this.sortKey ? (this.sortAsc ? 'asc' : 'desc') : '';
    });

    this.tableBodyEl.innerHTML = rows
      .map((s) => {
        const badge = s.is_massive_failure
          ? '<span class="sub-chip sub-chip-fail">TBTF Fail</span>'
          : !s.is_luminous
            ? '<span class="sub-chip sub-chip-dark">Dark</span>'
            : s.is_quenched
              ? '<span class="sub-chip sub-chip-quench">Quenched</span>'
              : '<span class="sub-chip sub-chip-sf">Star-Forming</span>';
        return `
          <tr>
            <td class="sub-sat-name">${escapeHtml(s.name)}</td>
            <td class="mono">${formatLogMass(s.m_sub_msun)}</td>
            <td class="mono">${formatLogMass(s.m_star_msun)}</td>
            <td class="mono">${s.v_max_kms.toFixed(1)}</td>
            <td class="mono">${s.v_half_kms.toFixed(1)}</td>
            <td class="mono">${s.r_over_r200.toFixed(2)}</td>
            <td>${badge}</td>
          </tr>
        `;
      })
      .join('');
  }

  private getPalette(): ThemePalette {
    const st = store.get();
    return getThemePalette(st.theme === 'light', st.colorblindSafe);
  }

  private setupCanvas(canvas: HTMLCanvasElement): {
    ctx: CanvasRenderingContext2D;
    w: number;
    h: number;
  } | null {
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(120, Math.floor(rect.width));
    const h = Math.max(90, Math.floor(rect.height));
    const dpr = Math.min(2.5, window.devicePixelRatio || 1);
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { ctx, w, h };
  }

  private redrawAll(): void {
    if (!this.data) return;
    this.drawShmfPanel();
    this.drawTbtfPanel();
    this.drawPlanePanel();
    if (this.radialMode === 'radial') {
      this.drawRadialPanel();
    }
  }

  // ============================================================================
  // Panel 1: Cumulative SHMF & Satellite Luminosity Function
  // ============================================================================

  private drawShmfPanel(): void {
    const d = this.data;
    if (!d) return;
    const setup = this.setupCanvas(this.shmfCanvasEl);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const pal = this.getPalette();

    ctx.fillStyle = pal.plotBg;
    ctx.fillRect(0, 0, w, h);

    const padL = 50;
    const padR = 14;
    const padT = 14;
    const padB = 34;
    const pw = Math.max(60, w - padL - padR);
    const ph = Math.max(50, h - padT - padB);

    if (this.shmfMode === 'shmf') {
      const xMin = -4.2;
      const xMax = -0.8;
      const yMin = -0.15;
      const yMax = 2.75;
      this.shmfPlotBox = { x: padL, y: padT, w: pw, h: ph, xMin, xMax, yMin, yMax };

      const toX = (lx: number) => padL + ((lx - xMin) / (xMax - xMin)) * pw;
      const toY = (ly: number) => padT + ph - ((ly - yMin) / (yMax - yMin)) * ph;

      this.drawGridAxes(
        ctx,
        pal,
        padL,
        padT,
        pw,
        ph,
        [-4, -3, -2, -1],
        [0, 1, 2],
        toX,
        toY,
        (v) => `${v}`,
        (v) => `10^{${v}}`,
        'log10(M_{sub} / M_{host})',
        'N(>M_{sub}/M_{host})',
      );

      ctx.save();
      ctx.beginPath();
      ctx.rect(padL, padT, pw, ph);
      ctx.clip();

      // Benchmark curves: Aquarius, ELVIS, TNG50
      const drawBench = (
        pts: BenchmarkCurvePoint[],
        color: string,
        dash: number[],
        fillBand = false,
      ) => {
        if (fillBand) {
          ctx.beginPath();
          let started = false;
          for (const p of pts) {
            if (!p.y_hi || p.y_hi <= 0) continue;
            const px = toX(p.x);
            const py = toY(Math.log10(p.y_hi));
            if (!started) {
              ctx.moveTo(px, py);
              started = true;
            } else ctx.lineTo(px, py);
          }
          for (let i = pts.length - 1; i >= 0; i--) {
            const p = pts[i];
            if (!p.y_lo || p.y_lo <= 0) continue;
            ctx.lineTo(toX(p.x), toY(Math.log10(p.y_lo)));
          }
          ctx.closePath();
          ctx.fillStyle = pal.bandFill;
          ctx.fill();
        }
        ctx.beginPath();
        ctx.setLineDash(dash);
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.5;
        let first = true;
        for (const p of pts) {
          if (p.y <= 0) continue;
          const px = toX(p.x);
          const py = toY(Math.log10(p.y));
          if (first) {
            ctx.moveTo(px, py);
            first = false;
          } else ctx.lineTo(px, py);
        }
        ctx.stroke();
        ctx.setLineDash([]);
      };

      drawBench(d.shmf.aquarius_curve, pal.gold, [5, 3], true);
      drawBench(d.shmf.elvis_curve, pal.violet, [2, 3], false);
      drawBench(d.shmf.tng50_curve, pal.secondary, [6, 2, 2, 2], false);

      // Active host cumulative SHMF + Poisson error bars
      const validBins = d.shmf.bins.filter((b) => b.count_cum > 0);
      ctx.beginPath();
      ctx.strokeStyle = pal.primary;
      ctx.lineWidth = 2.2;
      validBins.forEach((b, i) => {
        const px = toX(b.log10_mu_min);
        const py = toY(Math.log10(b.count_cum));
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.stroke();

      for (const b of validBins) {
        const px = toX(b.log10_mu_min);
        const py = toY(Math.log10(b.count_cum));
        const lo = Math.max(0.5, b.count_cum - b.count_cum_err);
        const hi = b.count_cum + b.count_cum_err;
        ctx.strokeStyle = pal.primary;
        ctx.lineWidth = 1.1;
        ctx.beginPath();
        ctx.moveTo(px, toY(Math.log10(lo)));
        ctx.lineTo(px, toY(Math.log10(hi)));
        ctx.stroke();

        ctx.fillStyle = pal.primary;
        ctx.beginPath();
        ctx.arc(px, py, 2.8, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();

      // Compact legend (top-right)
      this.drawLegendBox(ctx, pal, padL + pw - 148, padT + 6, 142, [
        { label: `Active (α=${d.shmf.alpha_mle.toFixed(2)})`, color: pal.primary, dash: [] },
        { label: 'Aquarius DMO (08)', color: pal.gold, dash: [5, 3] },
        { label: 'ELVIS Pair (14)', color: pal.violet, dash: [2, 3] },
        { label: 'TNG50 Hydro (21)', color: pal.secondary, dash: [6, 2] },
      ]);
      this.shmfReadoutEl.innerHTML = formatMathHtml(
        `$\\alpha = ${d.shmf.alpha_mle.toFixed(2)} \\pm ${d.shmf.alpha_err.toFixed(2)}$ | $N(>10^{-3}) = ${d.shmf.norm_cum_at_1e3.toFixed(0)}$`,
      );
    } else if (this.shmfMode === 'mstar') {
      const xMin = 4.7;
      const xMax = 9.8;
      const yMin = -0.25;
      const yMax = 1.9;
      this.shmfPlotBox = { x: padL, y: padT, w: pw, h: ph, xMin, xMax, yMin, yMax };

      const toX = (lx: number) => padL + ((lx - xMin) / (xMax - xMin)) * pw;
      const toY = (ly: number) => padT + ph - ((ly - yMin) / (yMax - yMin)) * ph;

      this.drawGridAxes(
        ctx,
        pal,
        padL,
        padT,
        pw,
        ph,
        [5, 6, 7, 8, 9],
        [0, 0.5, 1, 1.5],
        toX,
        toY,
        (v) => `${v}`,
        (v) => (v === 0 ? '1' : v === 1 ? '10' : v === 0.5 ? '3' : '30'),
        'log10(M_{*} / M_{⊙})',
        'N(>M_{*})',
      );

      ctx.save();
      ctx.beginPath();
      ctx.rect(padL, padT, pw, ph);
      ctx.clip();

      // SAGA DR3 16-84% shaded scatter envelope
      const saga = d.satellite_lf.saga_mstar_envelope;
      ctx.beginPath();
      saga.forEach((p, i) => {
        const px = toX(p.x);
        const py = toY(Math.log10(Math.max(0.05, p.y_hi ?? p.y)));
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      for (let i = saga.length - 1; i >= 0; i--) {
        const p = saga[i];
        ctx.lineTo(toX(p.x), toY(Math.log10(Math.max(0.05, p.y_lo ?? p.y))));
      }
      ctx.closePath();
      ctx.fillStyle = pal.bandFill;
      ctx.fill();

      const drawLine = (pts: BenchmarkCurvePoint[], color: string, dash: number[], width = 1.6) => {
        ctx.beginPath();
        ctx.setLineDash(dash);
        ctx.strokeStyle = color;
        ctx.lineWidth = width;
        let first = true;
        for (const p of pts) {
          if (p.y <= 0) continue;
          const px = toX(p.x);
          const py = toY(Math.log10(p.y));
          if (first) {
            ctx.moveTo(px, py);
            first = false;
          } else ctx.lineTo(px, py);
        }
        ctx.stroke();
        ctx.setLineDash([]);
      };

      drawLine(saga, pal.gold, [5, 3], 1.7);
      drawLine(d.satellite_lf.mw_mstar_benchmark, pal.secondary, [], 1.7);
      drawLine(d.satellite_lf.m31_mstar_benchmark, pal.violet, [3, 3], 1.6);

      // Active host cumulative N(>M_*)
      const pts = d.satellite_lf.mstar_cum.filter((p) => p.n_cum > 0);
      ctx.beginPath();
      ctx.strokeStyle = pal.primary;
      ctx.lineWidth = 2.3;
      pts.forEach((p, i) => {
        const px = toX(p.log10_mstar);
        const py = toY(Math.log10(p.n_cum));
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.stroke();
      for (const p of pts) {
        ctx.fillStyle = pal.primary;
        ctx.beginPath();
        ctx.arc(toX(p.log10_mstar), toY(Math.log10(p.n_cum)), 2.5, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();

      this.drawLegendBox(ctx, pal, padL + pw - 152, padT + 6, 146, [
        { label: `Active (${d.physics_mode.toUpperCase()})`, color: pal.primary, dash: [] },
        { label: 'SAGA DR3 (16-84%)', color: pal.gold, dash: [5, 3] },
        { label: 'Milky Way (DW+20)', color: pal.secondary, dash: [] },
        { label: 'M31 PAndAS (Mc12)', color: pal.violet, dash: [3, 3] },
      ]);
      this.shmfReadoutEl.innerHTML = formatMathHtml(
        `SAGA-bright: ${d.satellite_lf.n_bright_saga} | Classical: ${d.satellite_lf.n_classical_mw_like}`,
      );
    } else {
      // Cumulative N(<M_V) — brighter left (-19), fainter right (-5)
      const xMin = -19.0;
      const xMax = -5.0;
      const yMin = -0.25;
      const yMax = 1.95;
      this.shmfPlotBox = { x: padL, y: padT, w: pw, h: ph, xMin, xMax, yMin, yMax };

      const toX = (mv: number) => padL + ((mv - xMin) / (xMax - xMin)) * pw;
      const toY = (ly: number) => padT + ph - ((ly - yMin) / (yMax - yMin)) * ph;

      this.drawGridAxes(
        ctx,
        pal,
        padL,
        padT,
        pw,
        ph,
        [-18, -15, -12, -9, -6],
        [0, 0.5, 1, 1.5],
        toX,
        toY,
        (v) => `${v}`,
        (v) => (v === 0 ? '1' : v === 1 ? '10' : v === 0.5 ? '3' : '30'),
        'M_{V} [mag]',
        'N(<M_{V})',
      );

      ctx.save();
      ctx.beginPath();
      ctx.rect(padL, padT, pw, ph);
      ctx.clip();

      const saga = d.satellite_lf.saga_mv_envelope;
      ctx.beginPath();
      saga.forEach((p, i) => {
        const px = toX(p.x);
        const py = toY(Math.log10(Math.max(0.05, p.y_hi ?? p.y)));
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      for (let i = saga.length - 1; i >= 0; i--) {
        const p = saga[i];
        ctx.lineTo(toX(p.x), toY(Math.log10(Math.max(0.05, p.y_lo ?? p.y))));
      }
      ctx.closePath();
      ctx.fillStyle = pal.bandFill;
      ctx.fill();

      const drawLine = (pts: BenchmarkCurvePoint[], color: string, dash: number[]) => {
        ctx.beginPath();
        ctx.setLineDash(dash);
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.6;
        let first = true;
        for (const p of pts) {
          if (p.y <= 0) continue;
          const px = toX(p.x);
          const py = toY(Math.log10(p.y));
          if (first) {
            ctx.moveTo(px, py);
            first = false;
          } else ctx.lineTo(px, py);
        }
        ctx.stroke();
        ctx.setLineDash([]);
      };

      drawLine(saga, pal.gold, [5, 3]);
      drawLine(d.satellite_lf.mw_mv_benchmark, pal.secondary, []);
      drawLine(d.satellite_lf.m31_mv_benchmark, pal.violet, [3, 3]);

      const pts = d.satellite_lf.mv_cum.filter((p) => p.n_cum > 0);
      ctx.beginPath();
      ctx.strokeStyle = pal.primary;
      ctx.lineWidth = 2.3;
      pts.forEach((p, i) => {
        const px = toX(p.m_v);
        const py = toY(Math.log10(p.n_cum));
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.stroke();
      ctx.restore();

      this.drawLegendBox(ctx, pal, padL + 8, padT + 6, 146, [
        { label: `Active (${d.physics_mode.toUpperCase()})`, color: pal.primary, dash: [] },
        { label: 'SAGA 16-84% Band', color: pal.gold, dash: [5, 3] },
        { label: 'Milky Way', color: pal.secondary, dash: [] },
        { label: 'M31 (PAndAS)', color: pal.violet, dash: [3, 3] },
      ]);
    }
  }

  private handleShmfHover(e: PointerEvent): void {
    const d = this.data;
    if (!d || this.shmfMode !== 'shmf') return;
    const rect = this.shmfCanvasEl.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const b = this.shmfPlotBox;
    if (mx < b.x || mx > b.x + b.w) return;
    const logMu = b.xMin + ((mx - b.x) / b.w) * (b.xMax - b.xMin);
    let nearest: ShmfBin | null = null;
    let bestDist = Infinity;
    for (const bin of d.shmf.bins) {
      const dist = Math.abs(bin.log10_mu_min - logMu);
      if (dist < bestDist) {
        bestDist = dist;
        nearest = bin;
      }
    }
    if (nearest) {
      this.shmfReadoutEl.innerHTML = formatMathHtml(
        `$\\log\\mu = ${nearest.log10_mu_min.toFixed(2)}$ | $N = ${nearest.count_cum}$ | $f_{\\rm dark} = ${(nearest.f_dark * 100).toFixed(0)}\\%$`,
      );
    }
  }

  // ============================================================================
  // Panel 2: Too-Big-to-Fail (V_circ vs r_1/2 & N(>V_max))
  // ============================================================================

  private drawTbtfPanel(): void {
    const d = this.data;
    if (!d) return;
    const setup = this.setupCanvas(this.tbtfCanvasEl);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const pal = this.getPalette();

    ctx.fillStyle = pal.plotBg;
    ctx.fillRect(0, 0, w, h);

    const padL = 48;
    const padR = 14;
    const padT = 14;
    const padB = 34;
    const pw = Math.max(60, w - padL - padR);
    const ph = Math.max(50, h - padT - padB);

    if (this.tbtfMode === 'vc') {
      const logRMin = -1.0; // 0.1 kpc
      const logRMax = 0.48; // 3.0 kpc
      const vMin = 0.0;
      const vMax = 58.0;
      this.tbtfPlotBox = { x: padL, y: padT, w: pw, h: ph, logRMin, logRMax, vMax };

      const toX = (logR: number) => padL + ((logR - logRMin) / (logRMax - logRMin)) * pw;
      const toY = (v: number) => padT + ph - ((v - vMin) / (vMax - vMin)) * ph;

      this.drawGridAxes(
        ctx,
        pal,
        padL,
        padT,
        pw,
        ph,
        [-1.0, Math.log10(0.3), 0.0, Math.log10(3.0)],
        [10, 20, 30, 40, 50],
        toX,
        toY,
        (v) => (Math.abs(v + 1) < 0.05 ? '0.1' : Math.abs(v) < 0.05 ? '1.0' : v < 0 ? '0.3' : '3.0'),
        (v) => `${v}`,
        'r_{1/2} [kpc]',
        'V_{circ}(r) [km s^{-1}]',
      );

      ctx.save();
      ctx.beginPath();
      ctx.rect(padL, padT, pw, ph);
      ctx.clip();

      // Plot subhalo V_c(r) profiles
      for (const curve of d.tbtf.subhalo_curves) {
        if (curve.v_max_kms < 22.0) continue;
        ctx.beginPath();
        ctx.strokeStyle = curve.is_massive_failure
          ? pal.danger
          : pal.isLight
            ? 'rgba(3, 105, 161, 0.50)'
            : 'rgba(56, 189, 248, 0.48)';
        ctx.lineWidth = curve.is_massive_failure ? 1.85 : 1.15;
        curve.r_grid_kpc.forEach((r, idx) => {
          const px = toX(Math.log10(r));
          const py = toY(curve.vc_kms[idx]);
          if (idx === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        });
        ctx.stroke();
      }

      // Overlay all 9 classical Milky Way dSph points with 1-sigma error bars
      const labelOffsets: Record<string, [number, number]> = {
        Fornax: [5, -6],
        Sculptor: [5, -6],
        'Leo I': [6, 9],
        'Leo II': [-2, 13],
        Draco: [-24, -8],
        'Ursa Minor': [5, -6],
        Carina: [5, 11],
        Sextans: [5, 10],
        Sagittarius: [-52, -7],
      };

      for (const dsph of d.tbtf.classical_dsphs) {
        const px = toX(Math.log10(dsph.r_half_kpc));
        const py = toY(dsph.v_half_kms);
        const pyLo = toY(dsph.v_half_kms - dsph.v_half_err_kms);
        const pyHi = toY(dsph.v_half_kms + dsph.v_half_err_kms);

        ctx.strokeStyle = pal.gold;
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.moveTo(px, pyLo);
        ctx.lineTo(px, pyHi);
        ctx.moveTo(px - 3, pyLo);
        ctx.lineTo(px + 3, pyLo);
        ctx.moveTo(px - 3, pyHi);
        ctx.lineTo(px + 3, pyHi);
        ctx.stroke();

        ctx.fillStyle = pal.gold;
        ctx.strokeStyle = pal.plotBg;
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.arc(px, py, 3.8, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();

        const [ox, oy] = labelOffsets[dsph.name] ?? [5, -4];
        ctx.font = `600 9px ${UI_SANS}`;
        ctx.fillStyle = pal.text;
        ctx.fillText(dsph.name, px + ox, py + oy);
      }

      ctx.restore();

      // Legend top-left
      this.drawLegendBox(ctx, pal, padL + 6, padT + 6, 152, [
        { label: `TBTF Failure (${d.tbtf.n_massive_failures})`, color: pal.danger, dash: [] },
        { label: 'Consistent Subhalos', color: pal.primary, dash: [] },
        { label: '9 MW Classical dSphs', color: pal.gold, dash: [] },
      ]);
    } else {
      // Cumulative N(>V_max) velocity function
      const xMin = 10;
      const xMax = 75;
      const yMin = -0.15;
      const yMax = 2.4;
      const toX = (v: number) => padL + ((v - xMin) / (xMax - xMin)) * pw;
      const toY = (ly: number) => padT + ph - ((ly - yMin) / (yMax - yMin)) * ph;

      this.drawGridAxes(
        ctx,
        pal,
        padL,
        padT,
        pw,
        ph,
        [15, 25, 35, 45, 55, 65],
        [0, 1, 2],
        toX,
        toY,
        (v) => `${v}`,
        (v) => `10^{${v}}`,
        'V_{max} [km s^{-1}]',
        'N(>V_{max})',
      );

      ctx.save();
      ctx.beginPath();
      ctx.rect(padL, padT, pw, ph);
      ctx.clip();

      // Highlight TBTF regime V_max >= 30 km/s
      const x30 = toX(30);
      ctx.fillStyle = pal.dangerFill;
      ctx.fillRect(x30, padT, padL + pw - x30, ph);
      ctx.strokeStyle = pal.danger;
      ctx.setLineDash([4, 3]);
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.moveTo(x30, padT);
      ctx.lineTo(x30, padT + ph);
      ctx.stroke();
      ctx.setLineDash([]);

      // DMO reference curve
      ctx.beginPath();
      ctx.strokeStyle = pal.gold;
      ctx.setLineDash([5, 3]);
      ctx.lineWidth = 1.6;
      d.tbtf.vmax_function.forEach((p, i) => {
        if (p.n_cum_dmo_ref <= 0) return;
        const px = toX(p.v_max_kms);
        const py = toY(Math.log10(p.n_cum_dmo_ref));
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.stroke();
      ctx.setLineDash([]);

      // Active velocity function
      const valid = d.tbtf.vmax_function.filter((p) => p.n_cum > 0);
      ctx.beginPath();
      ctx.strokeStyle = pal.primary;
      ctx.lineWidth = 2.3;
      valid.forEach((p, i) => {
        const px = toX(p.v_max_kms);
        const py = toY(Math.log10(p.n_cum));
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.stroke();
      for (const p of valid) {
        ctx.fillStyle = pal.primary;
        ctx.beginPath();
        ctx.arc(toX(p.v_max_kms), toY(Math.log10(p.n_cum)), 2.8, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();

      this.drawLegendBox(ctx, pal, padL + pw - 150, padT + 6, 144, [
        { label: `Active (${d.physics_mode.toUpperCase()})`, color: pal.primary, dash: [] },
        { label: 'Aquarius DMO Ref', color: pal.gold, dash: [5, 3] },
        { label: 'TBTF Regime (>30)', color: pal.danger, dash: [4, 3] },
      ]);
    }
  }

  private handleTbtfHover(e: PointerEvent): void {
    const d = this.data;
    if (!d || this.tbtfMode !== 'vc') return;
    const rect = this.tbtfCanvasEl.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    const b = this.tbtfPlotBox;
    if (mx < b.x || mx > b.x + b.w || my < b.y || my > b.y + b.h) return;

    const toX = (logR: number) => b.x + ((logR - b.logRMin) / (b.logRMax - b.logRMin)) * b.w;
    const toY = (v: number) => b.y + b.h - (v / b.vMax) * b.h;
    for (const dsph of d.tbtf.classical_dsphs) {
      const dx = mx - toX(Math.log10(dsph.r_half_kpc));
      const dy = my - toY(dsph.v_half_kms);
      if (dx * dx + dy * dy < 144) {
        this.tbtfBadgeEl.innerHTML = formatMathHtml(
          `${dsph.name}: $r_{1/2}=${dsph.r_half_kpc.toFixed(2)}$ kpc | $V_{1/2}=${dsph.v_half_kms.toFixed(1)} \\pm ${dsph.v_half_err_kms.toFixed(1)}$ km/s`,
        );
        return;
      }
    }
  }

  // ============================================================================
  // Panel 3: Interactive 3D Satellite Plane, MC p-Value Histogram & Orbital Poles
  // ============================================================================

  private drawPlanePanel(): void {
    const d = this.data;
    if (!d) return;
    const setup = this.setupCanvas(this.planeCanvasEl);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const pal = this.getPalette();

    ctx.fillStyle = pal.plotBg;
    ctx.fillRect(0, 0, w, h);

    if (this.planeMode === 'disk3d') {
      this.drawPlane3dDisk(ctx, w, h, pal, d);
    } else if (this.planeMode === 'mc_hist') {
      this.drawPlaneMcHistogram(ctx, w, h, pal, d);
    } else {
      this.drawOrbitalPolesAitoff(ctx, w, h, pal, d);
    }
  }

  private drawPlane3dDisk(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    pal: ThemePalette,
    d: SubstructureAnalyzeResponse,
  ): void {
    const cx = w * 0.43;
    const cy = h * 0.53;
    const scale = Math.min(w * 0.36, h * 0.40) / Math.max(80, d.host_r200_kpc);
    const cosY = Math.cos(this.camYaw);
    const sinY = Math.sin(this.camYaw);
    const cosP = Math.cos(this.camPitch);
    const sinP = Math.sin(this.camPitch);

    // Project coordinates in the satellite-plane eigenbasis (major, inter, minor/normal)
    // so camPitch = 0 views the best-fit plane strictly EDGE-ON!
    const project = (x: number, y: number, z: number): [number, number, number] => {
      const x1 = x * cosY - y * sinY;
      const y1 = x * sinY + y * cosY;
      const z2 = z * cosP - y1 * sinP;
      const y2 = z * sinP + y1 * cosP;
      return [cx + x1 * scale, cy - z2 * scale, y2];
    };

    const rVir = d.host_r200_kpc;

    // 1. Subtle virial sphere wireframe circles
    ctx.strokeStyle = pal.grid;
    ctx.lineWidth = 1;
    for (const planeIdx of [0, 1, 2]) {
      ctx.beginPath();
      for (let i = 0; i <= 48; i++) {
        const a = (i / 48) * Math.PI * 2;
        const p =
          planeIdx === 0
            ? [rVir * Math.cos(a), rVir * Math.sin(a), 0]
            : planeIdx === 1
              ? [rVir * Math.cos(a), 0, rVir * Math.sin(a)]
              : [0, rVir * Math.cos(a), rVir * Math.sin(a)];
        const [sx, sy] = project(p[0], p[1], p[2]);
        if (i === 0) ctx.moveTo(sx, sy);
        else ctx.lineTo(sx, sy);
      }
      ctx.stroke();
    }

    // 2. Best-fit translucent satellite plane disk (z = 0 in eigenbasis)
    ctx.beginPath();
    for (let i = 0; i <= 64; i++) {
      const a = (i / 64) * Math.PI * 2;
      const [sx, sy] = project(rVir * 0.96 * Math.cos(a), rVir * 0.96 * Math.sin(a), 0);
      if (i === 0) ctx.moveTo(sx, sy);
      else ctx.lineTo(sx, sy);
    }
    ctx.closePath();
    ctx.fillStyle = pal.diskFill;
    ctx.fill();
    ctx.strokeStyle = pal.diskStroke;
    ctx.lineWidth = 1.4;
    ctx.stroke();

    // Inner ring at 0.5 R200
    ctx.beginPath();
    ctx.setLineDash([3, 3]);
    for (let i = 0; i <= 48; i++) {
      const a = (i / 48) * Math.PI * 2;
      const [sx, sy] = project(rVir * 0.5 * Math.cos(a), rVir * 0.5 * Math.sin(a), 0);
      if (i === 0) ctx.moveTo(sx, sy);
      else ctx.lineTo(sx, sy);
    }
    ctx.stroke();
    ctx.setLineDash([]);

    // Best-fit plane normal arrow (n_hat along +z in eigenbasis)
    const [ox, oy] = project(0, 0, 0);
    const [nx, ny] = project(0, 0, rVir * 0.58);
    ctx.strokeStyle = pal.gold;
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.moveTo(ox, oy);
    ctx.lineTo(nx, ny);
    ctx.stroke();
    drawMathText(ctx, 'n̂ (plane)', nx + 5, ny, {
      color: pal.gold,
      size: 10,
      weight: 600,
      baseline: 'middle',
    });

    // Central host galaxy marker
    ctx.fillStyle = pal.gold;
    ctx.beginPath();
    ctx.arc(ox, oy, 4.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = pal.plotBg;
    ctx.lineWidth = 1.2;
    ctx.stroke();

    // 3. Depth-sorted satellites + orthogonal drop stems onto the best-fit disk
    const projected = d.planes.satellites.map((sat) => {
      const [sx, sy, depth] = project(sat.proj_major_kpc, sat.proj_inter_kpc, sat.proj_minor_kpc);
      const [fx, fy] = project(sat.proj_major_kpc, sat.proj_inter_kpc, 0);
      return { sat, sx, sy, fx, fy, depth };
    });
    projected.sort((a, b) => a.depth - b.depth);

    for (const p of projected) {
      const color = p.sat.is_corotating ? pal.secondary : pal.danger;
      // Orthogonal height stem
      ctx.strokeStyle = pal.isLight ? 'rgba(17,24,39,0.22)' : 'rgba(226,232,240,0.24)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(p.fx, p.fy);
      ctx.lineTo(p.sx, p.sy);
      ctx.stroke();

      const radius = Math.max(2.8, Math.min(6.2, 2.2 + (p.sat.log10_mstar - 5.0) * 0.72));
      ctx.fillStyle = color;
      ctx.strokeStyle = pal.plotBg;
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.arc(p.sx, p.sy, radius, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }

    // 4. Embedded MC p-value & Anisotropy Gauge Card on right side
    const gw = Math.min(138, Math.max(114, w * 0.28));
    const gx = w - gw - 8;
    const gy = 8;
    const gh = Math.min(h - 16, 150);

    ctx.fillStyle = pal.isLight ? 'rgba(255, 255, 255, 0.92)' : 'rgba(15, 23, 42, 0.88)';
    ctx.strokeStyle = pal.grid;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(gx, gy, gw, gh, 7);
    ctx.fill();
    ctx.stroke();

    const pVal = d.planes.p_value_ca;
    const pColor = pVal < 0.01 ? pal.danger : pVal < 0.05 ? pal.gold : pal.secondary;

    ctx.font = `700 9.5px ${UI_SANS}`;
    ctx.fillStyle = pal.muted;
    ctx.fillText('PLANE ANISOTROPY', gx + 8, gy + 15);

    drawMathText(ctx, `c/a = ${d.planes.c_over_a.toFixed(3)}`, gx + 8, gy + 31, {
      color: pal.text,
      size: 11,
      weight: 600,
    });
    drawMathText(ctx, `b/a = ${d.planes.b_over_a.toFixed(3)}`, gx + 8, gy + 46, {
      color: pal.muted,
      size: 10,
    });
    drawMathText(ctx, `Δ_{rms} = ${d.planes.delta_rms_kpc.toFixed(1)} kpc`, gx + 8, gy + 61, {
      color: pal.text,
      size: 10.5,
      weight: 600,
    });
    drawMathText(ctx, formatPExpr('p_{iso}', pVal), gx + 8, gy + 78, {
      color: pColor,
      size: 11,
      weight: 700,
    });

    // Visual log-p significance gauge bar (1.0 -> 0.001)
    const barX = gx + 8;
    const barY = gy + 90;
    const barW = gw - 16;
    const barH = 8;
    ctx.fillStyle = pal.grid;
    ctx.beginPath();
    ctx.roundRect(barX, barY, barW, barH, 4);
    ctx.fill();

    // Fill length = rarity (-log10(p)/3 clamped to [0.05, 1])
    const rarity = Math.max(0.05, Math.min(1.0, -Math.log10(Math.max(1e-3, pVal)) / 3.0));
    ctx.fillStyle = pColor;
    ctx.beginPath();
    ctx.roundRect(barX, barY, barW * rarity, barH, 4);
    ctx.fill();

    ctx.font = `600 8.5px ${UI_SANS}`;
    ctx.fillStyle = pal.muted;
    ctx.fillText('Iso', barX, barY + 18);
    ctx.textAlign = 'right';
    ctx.fillText('Planar', barX + barW, barY + 18);
    ctx.textAlign = 'left';

    // Co-rotation legend
    ctx.fillStyle = pal.secondary;
    ctx.beginPath();
    ctx.arc(barX + 4, gy + gh - 22, 3, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = pal.text;
    ctx.font = `500 9px ${UI_SANS}`;
    ctx.fillText(`Co-rot (${(d.planes.f_corotating * 100).toFixed(0)}%)`, barX + 11, gy + gh - 19);

    ctx.fillStyle = pal.danger;
    ctx.beginPath();
    ctx.arc(barX + 4, gy + gh - 9, 3, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = pal.muted;
    ctx.fillText('Counter-rot', barX + 11, gy + gh - 6);

    // Subtle interaction hint bottom-left
    ctx.font = `500 9px ${UI_SANS}`;
    ctx.fillStyle = pal.muted;
    ctx.fillText('Drag to orbit | Double-click reset', 10, h - 8);
  }

  private drawPlaneMcHistogram(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    pal: ThemePalette,
    d: SubstructureAnalyzeResponse,
  ): void {
    const padL = 46;
    const padR = 14;
    const padT = 16;
    const padB = 34;
    const pw = Math.max(60, w - padL - padR);
    const ph = Math.max(50, h - padT - padB);

    const maxFrac = Math.max(0.18, ...d.planes.mc_ca_histogram.map((b) => b.fraction * 1.18));
    const toX = (ca: number) => padL + ca * pw;
    const toY = (f: number) => padT + ph - (f / maxFrac) * ph;

    this.drawGridAxes(
      ctx,
      pal,
      padL,
      padT,
      pw,
      ph,
      [0.0, 0.2, 0.4, 0.6, 0.8, 1.0],
      [0.0, maxFrac * 0.5, maxFrac],
      toX,
      toY,
      (v) => v.toFixed(1),
      (v) => `${(v * 100).toFixed(0)}%`,
      'Minor-to-Major Axis Ratio c/a',
      'MC Fraction',
    );

    // 5-95% isotropic band
    const x05 = toX(d.planes.mc_ca_p05);
    const x95 = toX(d.planes.mc_ca_p95);
    ctx.fillStyle = pal.bandFill;
    ctx.fillRect(x05, padT, Math.max(1, x95 - x05), ph);

    // Histogram bars
    const nBins = d.planes.mc_ca_histogram.length;
    const bw = pw / Math.max(1, nBins);
    for (let i = 0; i < nBins; i++) {
      const b = d.planes.mc_ca_histogram[i];
      const bx = padL + i * bw + 1;
      const by = toY(b.fraction);
      const bh = padT + ph - by;
      ctx.fillStyle = pal.isLight ? 'rgba(3, 105, 161, 0.42)' : 'rgba(56, 189, 248, 0.45)';
      ctx.fillRect(bx, by, Math.max(2, bw - 2), bh);
      ctx.strokeStyle = pal.primary;
      ctx.lineWidth = 1;
      ctx.strokeRect(bx, by, Math.max(2, bw - 2), bh);
    }

    // Observed c/a marker line
    const xObs = toX(d.planes.c_over_a);
    ctx.strokeStyle = pal.danger;
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.moveTo(xObs, padT);
    ctx.lineTo(xObs, padT + ph);
    ctx.stroke();

    // Median MC dashed line
    const xMed = toX(d.planes.mc_ca_median);
    ctx.strokeStyle = pal.gold;
    ctx.setLineDash([4, 3]);
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(xMed, padT);
    ctx.lineTo(xMed, padT + ph);
    ctx.stroke();
    ctx.setLineDash([]);

    this.drawLegendBox(ctx, pal, padL + pw - 166, padT + 6, 160, [
      { label: `Obs c/a=${d.planes.c_over_a.toFixed(3)} (${formatPExpr('p', d.planes.p_value_ca)})`, color: pal.danger, dash: [] },
      { label: `Iso Median (${d.planes.mc_ca_median.toFixed(2)})`, color: pal.gold, dash: [4, 3] },
      { label: `${d.planes.n_mc} Isotropic MC Trials`, color: pal.primary, dash: [] },
    ]);
  }

  private drawOrbitalPolesAitoff(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    pal: ThemePalette,
    d: SubstructureAnalyzeResponse,
  ): void {
    const cx = w * 0.5;
    const cy = h * 0.52;
    const rx = Math.min(w * 0.43, h * 0.72);
    const ry = rx * 0.5;

    const aitoff = (lonDeg: number, latDeg: number): [number, number] => {
      const lam = (lonDeg * Math.PI) / 180;
      const phi = (latDeg * Math.PI) / 180;
      const alpha = Math.acos(Math.max(-1, Math.min(1, Math.cos(phi) * Math.cos(lam / 2))));
      const sinc = alpha < 1e-6 ? 1.0 : Math.sin(alpha) / alpha;
      const x = (2 * Math.cos(phi) * Math.sin(lam / 2)) / sinc / Math.PI;
      const y = (Math.sin(phi) / sinc) / (Math.PI / 2);
      return [cx + x * rx, cy - y * ry];
    };

    // Outline ellipse
    ctx.beginPath();
    ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
    ctx.fillStyle = pal.isLight ? 'rgba(3, 105, 161, 0.04)' : 'rgba(56, 189, 248, 0.05)';
    ctx.fill();
    ctx.strokeStyle = pal.axis;
    ctx.lineWidth = 1.2;
    ctx.stroke();

    // Lat/Lon graticule
    ctx.strokeStyle = pal.grid;
    ctx.lineWidth = 0.85;
    for (const lat of [-60, -30, 0, 30, 60]) {
      ctx.beginPath();
      for (let lon = -180; lon <= 180; lon += 10) {
        const [px, py] = aitoff(lon, lat);
        if (lon === -180) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.stroke();
    }
    for (const lon of [-120, -60, 0, 60, 120]) {
      ctx.beginPath();
      for (let lat = -85; lat <= 85; lat += 10) {
        const [px, py] = aitoff(lon, lat);
        if (lat === -85) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.stroke();
    }

    // Satellite orbital poles (omit satellites with undefined orbital angular momentum)
    let validPoleCount = 0;
    for (const sat of d.planes.satellites) {
      if (sat.has_valid_pole === false) continue;
      validPoleCount += 1;
      const [px, py] = aitoff(sat.pole_lon_deg, sat.pole_lat_deg);
      ctx.fillStyle = sat.is_corotating ? pal.secondary : pal.danger;
      ctx.strokeStyle = pal.plotBg;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(px, py, 3.6, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }

    // Plane normal marker
    const nLon = (Math.atan2(d.planes.plane_normal[1], d.planes.plane_normal[0]) * 180) / Math.PI;
    const nLat = (Math.asin(Math.max(-1, Math.min(1, d.planes.plane_normal[2]))) * 180) / Math.PI;
    const [nx, ny] = aitoff(nLon, nLat);
    ctx.strokeStyle = pal.gold;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(nx, ny, 7, 0, Math.PI * 2);
    ctx.stroke();

    // Mean orbital pole marker (omit when undefined: zero vector or < 2 valid poles)
    const [mxVec, myVec, mzVec] = d.planes.mean_orbital_pole;
    const meanPoleNorm = Math.hypot(mxVec, myVec, mzVec);
    if (validPoleCount >= 2 && Number.isFinite(meanPoleNorm) && meanPoleNorm > 1e-9) {
      const mLon = (Math.atan2(myVec / meanPoleNorm, mxVec / meanPoleNorm) * 180) / Math.PI;
      const mLat = (Math.asin(Math.max(-1, Math.min(1, mzVec / meanPoleNorm))) * 180) / Math.PI;
      const [mx, my] = aitoff(mLon, mLat);
      ctx.fillStyle = pal.gold;
      ctx.beginPath();
      ctx.arc(mx, my, 4.2, 0, Math.PI * 2);
      ctx.fill();
    }

    drawMathText(
      ctx,
      `Aitoff Orbital Poles | Δ_{std} = ${d.planes.pole_dispersion_deg.toFixed(1)}° | ${formatPExpr('p_{pole}', d.planes.p_value_poles)}`,
      cx,
      14,
      { align: 'center', color: pal.text, size: 10.5, weight: 600 },
    );
  }

  // ============================================================================
  // Panel 4: Radial Satellite Distribution & Quenched Fraction
  // ============================================================================

  private drawRadialPanel(): void {
    const d = this.data;
    if (!d) return;
    const setup = this.setupCanvas(this.radialCanvasEl);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const pal = this.getPalette();

    ctx.fillStyle = pal.plotBg;
    ctx.fillRect(0, 0, w, h);

    const padL = 46;
    const padR = 14;
    const padT = 14;
    const padB = 34;
    const pw = Math.max(60, w - padL - padR);
    const ph = Math.max(50, h - padT - padB);

    const toX = (r: number) => padL + r * pw;
    const toY = (f: number) => padT + ph - (f / 1.2) * ph;

    this.drawGridAxes(
      ctx,
      pal,
      padL,
      padT,
      pw,
      ph,
      [0.0, 0.2, 0.4, 0.6, 0.8, 1.0],
      [0.0, 0.25, 0.5, 0.75, 1.0],
      toX,
      toY,
      (v) => v.toFixed(1),
      (v) => v.toFixed(2),
      'r / R_{200c}',
      'Fraction / Ratio',
    );

    ctx.save();
    ctx.beginPath();
    ctx.rect(padL, padT, pw, ph);
    ctx.clip();

    // Reference unity line (N_hydro / N_DMO = 1.0)
    ctx.strokeStyle = pal.muted;
    ctx.setLineDash([4, 3]);
    ctx.lineWidth = 1.1;
    ctx.beginPath();
    ctx.moveTo(padL, toY(1.0));
    ctx.lineTo(padL + pw, toY(1.0));
    ctx.stroke();
    ctx.setLineDash([]);

    // Bar chart of N_hydro / N_DMO radial survival ratio
    const bins = d.radial_bins;
    const bw = pw / Math.max(1, bins.length);
    for (let i = 0; i < bins.length; i++) {
      const b = bins[i];
      const val = Math.min(1.18, b.depletion_ratio_hydro_over_dmo);
      const bx = padL + i * bw + 3;
      const by = toY(val);
      ctx.fillStyle = pal.isLight ? 'rgba(3, 105, 161, 0.24)' : 'rgba(56, 189, 248, 0.26)';
      ctx.fillRect(bx, by, Math.max(4, bw - 6), padT + ph - by);
      ctx.strokeStyle = pal.primary;
      ctx.lineWidth = 1;
      ctx.strokeRect(bx, by, Math.max(4, bw - 6), padT + ph - by);
    }

    // Cumulative radial distribution N(<r)/N_tot
    ctx.beginPath();
    ctx.strokeStyle = pal.secondary;
    ctx.lineWidth = 1.9;
    ctx.setLineDash([5, 3]);
    bins.forEach((b, i) => {
      const px = toX(b.r_over_r200_max);
      const py = toY(b.cumulative_fraction);
      if (i === 0) ctx.moveTo(toX(0), toY(0));
      ctx.lineTo(px, py);
    });
    ctx.stroke();
    ctx.setLineDash([]);

    // Quenched satellite fraction f_q(r/R200) with Wilson 68% error bars
    const qBins = bins.filter((b) => b.n_luminous > 0);
    ctx.beginPath();
    ctx.strokeStyle = pal.danger;
    ctx.lineWidth = 2.1;
    qBins.forEach((b, i) => {
      const px = toX(b.r_over_r200_center);
      const py = toY(b.f_quenched);
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.stroke();

    for (const b of qBins) {
      const px = toX(b.r_over_r200_center);
      const py = toY(b.f_quenched);
      ctx.strokeStyle = pal.danger;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(px, toY(b.f_quenched_lo));
      ctx.lineTo(px, toY(b.f_quenched_hi));
      ctx.stroke();

      ctx.fillStyle = pal.danger;
      ctx.strokeStyle = pal.plotBg;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(px, py, 3.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
    ctx.restore();

    this.drawLegendBox(ctx, pal, padL + 6, padT + 6, 162, [
      { label: 'Survival N_{hydro}/N_{DMO}', color: pal.primary, dash: [] },
      { label: 'Quenched Fraction f_{q}(r)', color: pal.danger, dash: [] },
      { label: 'Cumulative N(<r)/N_{tot}', color: pal.secondary, dash: [5, 3] },
    ]);
  }

  // ============================================================================
  // Shared Publication Axis & Legend Helpers
  // ============================================================================

  private drawGridAxes(
    ctx: CanvasRenderingContext2D,
    pal: ThemePalette,
    padL: number,
    padT: number,
    pw: number,
    ph: number,
    xTicks: number[],
    yTicks: number[],
    toX: (x: number) => number,
    toY: (y: number) => number,
    fmtX: (x: number) => string,
    fmtY: (y: number) => string,
    xLabel: string,
    yLabel: string,
  ): void {
    ctx.strokeStyle = pal.grid;
    ctx.lineWidth = 1;
    for (const xt of xTicks) {
      const px = toX(xt);
      ctx.beginPath();
      ctx.moveTo(px, padT);
      ctx.lineTo(px, padT + ph);
      ctx.stroke();
      drawMathText(ctx, fmtX(xt), px, padT + ph + 12, {
        align: 'center',
        color: pal.muted,
        size: 9.5,
      });
    }
    for (const yt of yTicks) {
      const py = toY(yt);
      ctx.beginPath();
      ctx.moveTo(padL, py);
      ctx.lineTo(padL + pw, py);
      ctx.stroke();
      drawMathText(ctx, fmtY(yt), padL - 6, py, {
        align: 'right',
        baseline: 'middle',
        color: pal.muted,
        size: 9.5,
      });
    }

    ctx.strokeStyle = pal.axis;
    ctx.lineWidth = 1.1;
    ctx.strokeRect(padL, padT, pw, ph);

    drawMathText(ctx, xLabel, padL + pw * 0.5, padT + ph + 26, {
      align: 'center',
      color: pal.text,
      size: 10.5,
      weight: 500,
    });

    ctx.save();
    ctx.translate(13, padT + ph * 0.5);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, yLabel, 0, 0, {
      align: 'center',
      color: pal.text,
      size: 10.5,
      weight: 500,
    });
    ctx.restore();
  }

  private drawLegendBox(
    ctx: CanvasRenderingContext2D,
    pal: ThemePalette,
    x: number,
    y: number,
    w: number,
    items: Array<{ label: string; color: string; dash: number[] }>,
  ): void {
    const h = items.length * 14 + 8;
    ctx.fillStyle = pal.isLight ? 'rgba(255, 255, 255, 0.90)' : 'rgba(11, 14, 22, 0.85)';
    ctx.strokeStyle = pal.grid;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, 5);
    ctx.fill();
    ctx.stroke();

    items.forEach((it, idx) => {
      const ly = y + 11 + idx * 14;
      ctx.strokeStyle = it.color;
      ctx.lineWidth = 2;
      ctx.setLineDash(it.dash);
      ctx.beginPath();
      ctx.moveTo(x + 7, ly);
      ctx.lineTo(x + 21, ly);
      ctx.stroke();
      ctx.setLineDash([]);
      drawMathText(ctx, it.label, x + 26, ly, {
        color: pal.text,
        size: 9.2,
        baseline: 'middle',
      });
    });
  }

  private exportCsv(): void {
    if (!this.data) return;
    uisfx.play('select');
    const blob = new Blob([this.data.csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `halosight_substructure_${this.preset}_${this.physicsMode}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    this.opts.onNotify?.('Exported Substructure CSV', a.download);
  }

  private async copyLatex(): Promise<void> {
    if (!this.data) return;
    uisfx.play('select');
    try {
      await navigator.clipboard.writeText(this.data.apj_latex);
      this.opts.onNotify?.('Copied ApJ LaTeX Table', `${this.data.preset_label} (${this.data.physics_mode})`);
    } catch {
      const blob = new Blob([this.data.apj_latex], { type: 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `halosight_substructure_${this.preset}_${this.physicsMode}.tex`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      this.opts.onNotify?.('Downloaded ApJ LaTeX Table', a.download);
    }
  }
}
