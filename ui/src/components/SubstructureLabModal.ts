import '../styles/substructure-lab-modal.css';
import { API_BASE } from '../api/client';
import { store } from '../state/store';
import { uisfx } from '../utils/uisfx';
import { drawMathText, formatMathHtml, escapeHtml } from '../utils/mathFormat';
import { iconSvg } from './IconSprite';

import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { bindBackdropClickGuard } from '../lib/modalOverlayGuard';
import { copyTextToClipboard, downloadTextFile } from '../lib/exportUtils';
import { prepareHiDpiCanvas } from '../utils/canvasHiDpi';
import { safeFixed, safeScaledFixed } from '../utils/safeFormat';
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


const VALID_PRESETS = new Set<SubstructurePresetId>([
  'milky_way_tng50',
  'm31_elvis_pair',
  'fire2_baryonic_vs_dmo',
  'saga_analog',
]);
const VALID_PHYSICS_MODES = new Set<PhysicsModeId>(['baryonic', 'dmo']);
const VALID_VIEW_TABS = new Set<SubstructureViewTab>([
  'overview',
  'shmf_lf',
  'tbtf',
  'plane',
  'table',
]);
const VALID_SHMF_MODES = new Set<ShmfSubMode>(['shmf', 'mstar', 'mv']);
const VALID_TBTF_MODES = new Set<TbtfSubMode>(['vc', 'vmax']);
const VALID_PLANE_MODES = new Set<PlaneSubMode>(['disk3d', 'mc_hist', 'poles']);
const VALID_RADIAL_MODES = new Set<RadialSubMode>(['radial', 'table']);
const VALID_SORT_KEYS = new Set<SatSortKey>([
  'name',
  'm_sub',
  'm_star',
  'v_max',
  'v_half',
  'r_frac',
  'state',
]);

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isAbortError(err: unknown): boolean {
  return (
    (typeof DOMException !== 'undefined' &&
      err instanceof DOMException &&
      err.name === 'AbortError') ||
    (err instanceof Error && err.name === 'AbortError')
  );
}

function isValidSubstructureResponse(v: unknown): v is SubstructureAnalyzeResponse {
  return (
    isRecord(v) &&
    isRecord(v.shmf) &&
    Array.isArray(v.shmf.bins) &&
    isRecord(v.satellite_lf) &&
    isRecord(v.tbtf) &&
    isRecord(v.planes) &&
    Array.isArray(v.radial_bins) &&
    Array.isArray(v.subhalos_table)
  );
}

function safeInt(v: unknown, fallback = '\u2014'): string {
  if (typeof v !== 'number' || !Number.isFinite(v)) return fallback;
  return String(Math.round(v));
}

function safeLog10(v: unknown): number | null {
  if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) return null;
  const lg = Math.log10(v);
  return Number.isFinite(lg) ? lg : null;
}

function clampFinite(val: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(val)) return fallback;
  return Math.min(max, Math.max(min, val));
}

function safeRoundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  if (typeof ctx.roundRect === 'function') {
    ctx.roundRect(x, y, w, h, r);
  } else {
    ctx.rect(x, y, w, h);
  }
}

function compareFiniteNumbers(a: unknown, b: unknown, dir: number): number {
  const aOk = typeof a === 'number' && Number.isFinite(a);
  const bOk = typeof b === 'number' && Number.isFinite(b);
  if (!aOk && !bOk) return 0;
  if (!aOk) return 1;
  if (!bOk) return -1;
  return dir * (a - b);
}

function formatPValue(p: number): string {
  if (typeof p !== 'number' || !Number.isFinite(p) || p < 0 || p > 1.000001) return 'N/A';
  const clamped = Math.min(1, p);
  if (clamped < 0.001) return '< 0.001';
  if (clamped < 0.01) return clamped.toFixed(4);
  return clamped.toFixed(3);
}

function formatPExpr(sym: string, p: number): string {
  if (typeof p !== 'number' || !Number.isFinite(p) || p < 0 || p > 1.000001) {
    return `${sym} = N/A`;
  }
  const clamped = Math.min(1, p);
  if (clamped < 0.001) return `${sym} < 0.001`;
  return `${sym} = ${formatPValue(clamped)}`;
}

function formatLogMass(val: number): string {
  if (typeof val !== 'number' || !Number.isFinite(val) || val <= 0) return 'Dark';
  const lg = Math.log10(val);
  return Number.isFinite(lg) ? lg.toFixed(2) : 'Dark';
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
  private activePointerId: number | null = null;
  private dragStartX = 0;
  private dragStartY = 0;
  private dragStartYaw = 0;
  private dragStartPitch = 0;

  private data: SubstructureAnalyzeResponse | null = null;
  private loading = false;
  private destroyed = false;
  private redrawRafId: number | null = null;
  private reqSeq = 0;
  private abortCtrl: AbortController | null = null;
  private backdropGuardCleanup: (() => void) | null = null;
  private eventCleanups: Array<() => void> = [];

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
      if (this.destroyed || !this.openState) return;
      if (changed.has('theme') || changed.has('colorblindSafe')) {
        this.redrawAll();
      }
    });
  }

  private on(
    target: EventTarget | null | undefined,
    type: string,
    handler: EventListenerOrEventListenerObject,
    options?: boolean | AddEventListenerOptions,
  ): void {
    if (!target || typeof target.addEventListener !== 'function') return;
    target.addEventListener(type, handler, options);
    this.eventCleanups.push(() => {
      if (typeof target.removeEventListener === 'function') {
        target.removeEventListener(type, handler, options);
      }
    });
  }

  private cancelRedraw(): void {
    if (this.redrawRafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.redrawRafId);
    }
    this.redrawRafId = null;
  }

  private scheduleRedraw(): void {
    this.cancelRedraw();
    if (this.destroyed || !this.openState) return;
    if (typeof requestAnimationFrame === 'function') {
      this.redrawRafId = requestAnimationFrame(() => {
        this.redrawRafId = null;
        if (!this.destroyed && this.openState) this.redrawAll();
      });
    } else {
      this.redrawAll();
    }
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
              <option value="milky_way_tng50" selected>Model: Milky Way + TNG50</option>
              <option value="m31_elvis_pair">Model: M31 / ELVIS Pair</option>
              <option value="fire2_baryonic_vs_dmo">Model: FIRE-2 Baryonic vs DMO</option>
              <option value="saga_analog">Model: SAGA Analog</option>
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
              <canvas role="img" tabindex="0" class="sub-canvas sub-canvas-grab" data-slot="plane-canvas" aria-label="Substructure Lab plane plot"></canvas>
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
                    <th scope="col" tabindex="0" aria-sort="none" data-sort="name">Satellite</th>
                    <th scope="col" tabindex="0" aria-sort="none" data-sort="m_sub">${formatMathHtml('$\\log M_{\\rm sub}$')}</th>
                    <th scope="col" tabindex="0" aria-sort="none" data-sort="m_star">${formatMathHtml('$\\log M_\\star$')}</th>
                    <th scope="col" tabindex="0" aria-sort="descending" data-sort="v_max">${formatMathHtml('$V_{\\max}$')}</th>
                    <th scope="col" tabindex="0" aria-sort="none" data-sort="v_half">${formatMathHtml('$V_{1/2}$')}</th>
                    <th scope="col" tabindex="0" aria-sort="none" data-sort="r_frac">${formatMathHtml('$r/R_{200c}$')}</th>
                    <th scope="col" tabindex="0" aria-sort="none" data-sort="state">Status</th>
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
    this.backdropGuardCleanup = bindBackdropClickGuard(this.el, () => this.close());

    this.on(this.el.querySelector('[data-sub-close]'), 'click', () => this.close());

    this.on(this.presetSelectEl, 'change', () => {
      const next = this.presetSelectEl.value as SubstructurePresetId;
      if (!VALID_PRESETS.has(next)) {
        this.presetSelectEl.value = this.preset;
        return;
      }
      uisfx.play('select');
      this.preset = next;
      void this.fetchAnalysis();
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-sub-mode]').forEach((btn) => {
      this.on(btn, 'click', () => {
        const next = btn.dataset.subMode as PhysicsModeId;
        if (!VALID_PHYSICS_MODES.has(next) || next === this.physicsMode) return;
        uisfx.play('select');
        this.physicsMode = next;
        this.syncControls();
        void this.fetchAnalysis();
      });
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-sub-tab]').forEach((btn) => {
      this.on(btn, 'click', () => {
        const next = btn.dataset.subTab as SubstructureViewTab;
        if (!VALID_VIEW_TABS.has(next) || next === this.viewTab) return;
        uisfx.play('select');
        this.viewTab = next;
        if (next === 'table') {
          this.radialMode = 'table';
        } else if (next === 'overview') {
          this.radialMode = 'radial';
        }
        this.syncControls();
        this.applyLayoutMode();
        this.scheduleRedraw();
      });
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-shmf-mode]').forEach((btn) => {
      this.on(btn, 'click', () => {
        const next = btn.dataset.shmfMode as ShmfSubMode;
        if (!VALID_SHMF_MODES.has(next) || next === this.shmfMode) return;
        uisfx.play('click');
        this.shmfMode = next;
        this.syncControls();
        this.drawShmfPanel();
      });
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-tbtf-mode]').forEach((btn) => {
      this.on(btn, 'click', () => {
        const next = btn.dataset.tbtfMode as TbtfSubMode;
        if (!VALID_TBTF_MODES.has(next) || next === this.tbtfMode) return;
        uisfx.play('click');
        this.tbtfMode = next;
        this.syncControls();
        this.drawTbtfPanel();
      });
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-plane-mode]').forEach((btn) => {
      this.on(btn, 'click', () => {
        const next = btn.dataset.planeMode as PlaneSubMode;
        if (!VALID_PLANE_MODES.has(next) || next === this.planeMode) return;
        uisfx.play('click');
        this.planeMode = next;
        this.isDragging3d = false;
        this.activePointerId = null;
        this.syncControls();
        this.drawPlanePanel();
      });
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-radial-mode]').forEach((btn) => {
      this.on(btn, 'click', () => {
        const next = btn.dataset.radialMode as RadialSubMode;
        if (!VALID_RADIAL_MODES.has(next) || next === this.radialMode) return;
        uisfx.play('click');
        this.radialMode = next;
        this.syncControls();
        this.syncRadialOrTable();
        if (next === 'radial') {
          this.scheduleRedraw();
        }
      });
    });

    // Sortable Satellite Table headers (pointer + keyboard)
    const toggleSort = (key: SatSortKey) => {
      if (!VALID_SORT_KEYS.has(key)) return;
      if (this.sortKey === key) {
        this.sortAsc = !this.sortAsc;
      } else {
        this.sortKey = key;
        this.sortAsc = key === 'name' || key === 'r_frac';
      }
      uisfx.play('click');
      this.renderSatelliteTable();
    };
    this.el.querySelectorAll<HTMLTableCellElement>('.sub-sat-table th[data-sort]').forEach((th) => {
      this.on(th, 'click', () => toggleSort(th.dataset.sort as SatSortKey));
      this.on(th, 'keydown', (ev) => {
        const ke = ev as KeyboardEvent;
        if (ke.key === 'Enter' || ke.key === ' ') {
          ke.preventDefault();
          toggleSort(th.dataset.sort as SatSortKey);
        }
      });
    });

    // Interactive 3D satellite plane drag rotation & keyboard orbit
    this.on(this.planeCanvasEl, 'pointerdown', (ev) => {
      const e = ev as PointerEvent;
      if (this.planeMode !== 'disk3d') return;
      if (!Number.isFinite(e.clientX) || !Number.isFinite(e.clientY)) return;
      this.isDragging3d = true;
      this.activePointerId = Number.isFinite(e.pointerId) ? e.pointerId : null;
      this.dragStartX = e.clientX;
      this.dragStartY = e.clientY;
      this.dragStartYaw = this.camYaw;
      this.dragStartPitch = this.camPitch;
      if (this.activePointerId !== null && typeof this.planeCanvasEl.setPointerCapture === 'function') {
        try {
          this.planeCanvasEl.setPointerCapture(this.activePointerId);
        } catch {
          // Ignore synthetic/unsupported pointer capture
        }
      }
    });

    this.on(this.planeCanvasEl, 'pointermove', (ev) => {
      const e = ev as PointerEvent;
      if (!this.isDragging3d || this.planeMode !== 'disk3d') return;
      if (!Number.isFinite(e.clientX) || !Number.isFinite(e.clientY)) return;
      const dx = e.clientX - this.dragStartX;
      const dy = e.clientY - this.dragStartY;
      this.camYaw = this.dragStartYaw + dx * 0.012;
      this.camPitch = clampFinite(this.dragStartPitch + dy * 0.012, -1.42, 1.42, 0.24);
      this.drawPlanePanel();
    });

    const endDrag = () => {
      if (this.activePointerId !== null && typeof this.planeCanvasEl.releasePointerCapture === 'function') {
        try {
          this.planeCanvasEl.releasePointerCapture(this.activePointerId);
        } catch {
          // Ignore if capture was already released
        }
      }
      this.isDragging3d = false;
      this.activePointerId = null;
    };
    this.on(this.planeCanvasEl, 'pointerup', endDrag);
    this.on(this.planeCanvasEl, 'pointercancel', endDrag);
    this.on(this.planeCanvasEl, 'dblclick', () => {
      if (this.planeMode !== 'disk3d') return;
      this.camYaw = 0.42;
      this.camPitch = 0.24;
      uisfx.play('click');
      this.drawPlanePanel();
    });
    this.on(this.planeCanvasEl, 'keydown', (ev) => {
      if (this.planeMode !== 'disk3d') return;
      const ke = ev as KeyboardEvent;
      const step = ke.shiftKey ? 0.22 : 0.1;
      if (ke.key === 'ArrowLeft') {
        ke.preventDefault();
        this.camYaw -= step;
        this.drawPlanePanel();
      } else if (ke.key === 'ArrowRight') {
        ke.preventDefault();
        this.camYaw += step;
        this.drawPlanePanel();
      } else if (ke.key === 'ArrowUp') {
        ke.preventDefault();
        this.camPitch = clampFinite(this.camPitch + step, -1.42, 1.42, 0.24);
        this.drawPlanePanel();
      } else if (ke.key === 'ArrowDown') {
        ke.preventDefault();
        this.camPitch = clampFinite(this.camPitch - step, -1.42, 1.42, 0.24);
        this.drawPlanePanel();
      } else if (ke.key === 'r' || ke.key === 'R' || ke.key === 'Home') {
        ke.preventDefault();
        this.camYaw = 0.42;
        this.camPitch = 0.24;
        uisfx.play('click');
        this.drawPlanePanel();
      }
    });

    // Hover inspect for SHMF and TBTF canvases
    this.on(this.shmfCanvasEl, 'pointermove', (ev) => this.handleShmfHover(ev as PointerEvent));
    this.on(this.tbtfCanvasEl, 'pointermove', (ev) => this.handleTbtfHover(ev as PointerEvent));

    // CSV & LaTeX export buttons
    this.on(this.el.querySelector('[data-sub-csv]'), 'click', () => this.exportCsv());
    this.on(this.el.querySelector('[data-sub-latex]'), 'click', () => {
      void this.copyLatex();
    });

    if (typeof ResizeObserver !== 'undefined') {
      this.ro = new ResizeObserver(() => {
        if (!this.destroyed && this.openState) this.scheduleRedraw();
      });
      this.ro.observe(this.gridEl);
    }
  }

  isOpen(): boolean {
    return this.openState;
  }

  open(preset?: SubstructurePresetId): void {
    if (this.destroyed) return;
    if (preset && VALID_PRESETS.has(preset)) {
      this.preset = preset;
      this.presetSelectEl.value = preset;
    }
    (this._focusTrap ??= new ModalFocusTrap(this.el, { onEscape: () => this.close() })).activate();
    this.openState = true;
    this.el.classList.add('open');
    this.el.setAttribute('aria-hidden', 'false');
    uisfx.play('popover-open');
    this.syncControls();
    this.applyLayoutMode();
    if (!this.data || this.data.preset !== this.preset || this.data.physics_mode !== this.physicsMode) {
      void this.fetchAnalysis();
    } else {
      this.scheduleRedraw();
    }
  }

  close(opts: { silent?: boolean } = {}): void {
    this._focusTrap?.deactivate({ restoreFocus: !opts?.silent });
    this.cancelRedraw();
    this.isDragging3d = false;
    this.activePointerId = null;
    this.reqSeq += 1;
    const wasLoading = this.loading;
    this.loading = false;
    this.abortCtrl?.abort();
    this.abortCtrl = null;
    if (wasLoading && this.statusEl) {
      this.statusEl.textContent = 'Ready';
    }
    if (!this.openState) return;
    this.openState = false;
    this.el.classList.remove('open');
    this.el.setAttribute('aria-hidden', 'true');
    if (!opts.silent) uisfx.play('popover-close');
    this.opts.onClose?.();
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.openState = false;
    this.loading = false;
    this.isDragging3d = false;
    this.activePointerId = null;
    this.reqSeq += 1;
    this.cancelRedraw();
    this._focusTrap?.destroy();
    this._focusTrap = null;
    this.abortCtrl?.abort();
    this.abortCtrl = null;
    this.ro?.disconnect();
    this.ro = null;
    this.unsubStore?.();
    this.unsubStore = null;
    this.backdropGuardCleanup?.();
    this.backdropGuardCleanup = null;
    for (const cleanup of this.eventCleanups) cleanup();
    this.eventCleanups = [];
    if (typeof this.el.remove === 'function') this.el.remove();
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
    if (this.planeCanvasEl) {
      this.planeCanvasEl.setAttribute('tabindex', this.planeMode === 'disk3d' ? '0' : '-1');
    }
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
    if (this.destroyed) return;
    this.abortCtrl?.abort();
    const ctrl = new AbortController();
    this.abortCtrl = ctrl;
    const seq = ++this.reqSeq;
    this.loading = true;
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
      if (seq !== this.reqSeq || !this.openState || this.destroyed || ctrl.signal.aborted) return;
      if (!resp.ok) {
        let detail = '';
        try {
          detail = (await resp.text()).slice(0, 240);
        } catch {
          detail = '';
        }
        throw new Error(detail ? `HTTP ${resp.status}: ${detail}` : `HTTP ${resp.status}`);
      }
      const raw: unknown = await resp.json();
      if (seq !== this.reqSeq || !this.openState || this.destroyed || ctrl.signal.aborted) return;
      if (!isValidSubstructureResponse(raw)) {
        throw new Error('Invalid substructure analysis payload');
      }
      const payload = raw;
      this.data = payload;
      this.loading = false;
      this.statusEl.textContent = `${safeFixed(payload.elapsed_ms, 1, '0.0')} ms, N=${safeInt(payload.shmf.n_total_subhalos, '0')}`;
      this.renderKpis();
      this.renderSatelliteTable();
      this.syncRadialOrTable();
      this.scheduleRedraw();
    } catch (err) {
      if (ctrl.signal.aborted || isAbortError(err)) return;
      if (seq !== this.reqSeq || !this.openState || this.destroyed) return;
      this.loading = false;
      const msg = (err instanceof Error ? err.message : String(err)).slice(0, 240);
      this.statusEl.textContent = 'Error';
      if (!this.data) {
        this.kpiStripEl.innerHTML = '';
        this.tableBodyEl.innerHTML =
          '<tr><td colspan="7">Substructure analysis unavailable.</td></tr>';
      }
      this.opts.onNotify?.('Substructure Lab error', msg);
    } finally {
      if (this.abortCtrl === ctrl) this.abortCtrl = null;
    }
  }

  private renderKpis(): void {
    const d = this.data;
    if (!d) return;

    const mHost12 =
      typeof d.host_m200_msun === 'number' && Number.isFinite(d.host_m200_msun)
        ? (d.host_m200_msun / 1e12).toFixed(2)
        : '\u2014';
    const nFail = d.tbtf.n_massive_failures;
    const failCls =
      typeof nFail !== 'number' || !Number.isFinite(nFail)
        ? ''
        : nFail === 0
          ? 'sub-kpi-ok'
          : nFail <= 2
            ? 'sub-kpi-warn'
            : 'sub-kpi-alert';
    const pCa = d.planes.p_value_ca;
    const pCls =
      typeof pCa !== 'number' || !Number.isFinite(pCa) || pCa < 0 || pCa > 1.000001
        ? ''
        : pCa < 0.01
          ? 'sub-kpi-alert'
          : pCa < 0.05
            ? 'sub-kpi-warn'
            : 'sub-kpi-ok';

    this.kpiStripEl.innerHTML = `
      <div class="sub-kpi-card">
        <span class="sub-kpi-label">${formatMathHtml('Host Halo ($M_{200c}$ / $R_{200c}$)')}</span>
        <span class="sub-kpi-val">${formatMathHtml(`${mHost12}×10^{12} M_sun, ${safeFixed(d.host_r200_kpc, 0)} kpc`)}</span>
      </div>
      <div class="sub-kpi-card">
        <span class="sub-kpi-label">${formatMathHtml('SHMF MLE Slope $\\alpha$ (Aq: 1.90)')}</span>
        <span class="sub-kpi-val">${formatMathHtml(`${safeFixed(d.shmf.alpha_mle, 2)} ± ${safeFixed(d.shmf.alpha_err, 2)}`)}</span>
      </div>
      <div class="sub-kpi-card ${failCls}">
        <span class="sub-kpi-label">${formatMathHtml('Too-Big-to-Fail $N_{\\rm TBTF}$')}</span>
        <span class="sub-kpi-val">${safeInt(nFail)} (DMO ${safeInt(d.tbtf.n_massive_failures_dmo_ref)} / Bary ${safeInt(d.tbtf.n_massive_failures_baryonic_ref)})</span>
      </div>
      <div class="sub-kpi-card">
        <span class="sub-kpi-label">${formatMathHtml('Satellites ($N_{\\rm lum}$ / $f_{\\rm dark}$)')}</span>
        <span class="sub-kpi-val">${safeInt(d.shmf.n_luminous)} lum, ${safeScaledFixed(d.shmf.f_dark_overall, 100, 0)}% dark</span>
      </div>
      <div class="sub-kpi-card">
        <span class="sub-kpi-label">${formatMathHtml('3D Plane ($c/a$, $\\Delta_{\\rm rms}$)')}</span>
        <span class="sub-kpi-val">${safeFixed(d.planes.c_over_a, 3)}, ${safeFixed(d.planes.delta_rms_kpc, 1)} kpc</span>
      </div>
      <div class="sub-kpi-card ${pCls}">
        <span class="sub-kpi-label">${formatMathHtml('Isotropic Null $p_{\\rm iso}$ (1000 MC)')}</span>
        <span class="sub-kpi-val">${formatPValue(pCa)}, ${safeScaledFixed(d.planes.f_corotating, 100, 0)}% corot</span>
      </div>
    `;

    // Update TBTF panel badge
    const badgeState =
      typeof nFail !== 'number' || !Number.isFinite(nFail)
        ? ''
        : nFail === 0
          ? 'is-ok'
          : nFail <= 2
            ? 'is-warn'
            : 'is-fail';
    this.tbtfBadgeEl.className = badgeState ? `sub-tbtf-badge mono ${badgeState}` : 'sub-tbtf-badge mono';
    this.tbtfBadgeEl.innerHTML = formatMathHtml(
      `$N_{\\rm TBTF} = ${safeInt(nFail)}$ (DMO ${safeInt(d.tbtf.n_massive_failures_dmo_ref)} → Bary ${safeInt(d.tbtf.n_massive_failures_baryonic_ref)})`,
    );

    this.planeReadoutEl.innerHTML = formatMathHtml(
      `$c/a = ${safeFixed(d.planes.c_over_a, 2)}$   $\\Delta_{\\rm rms} = ${safeFixed(d.planes.delta_rms_kpc, 1)}$ kpc   $${formatPExpr('p', pCa)}$`,
    );
    this.radialReadoutEl.innerHTML = formatMathHtml(
      `Inner survival: ${safeScaledFixed(d.inner_depletion_ratio, 100, 0)}%   $f_q = ${safeScaledFixed(d.f_quenched_overall, 100, 0)}\\%$`,
    );
  }

  private renderSatelliteTable(): void {
    const d = this.data;
    if (!d) return;
    const rows = Array.isArray(d.subhalos_table) ? [...d.subhalos_table] : [];
    const dir = this.sortAsc ? 1 : -1;
    rows.sort((a, b) => {
      switch (this.sortKey) {
        case 'name':
          return dir * String(a.name ?? '').localeCompare(String(b.name ?? ''));
        case 'm_sub':
          return compareFiniteNumbers(a.m_sub_msun, b.m_sub_msun, dir);
        case 'm_star':
          return compareFiniteNumbers(a.m_star_msun, b.m_star_msun, dir);
        case 'v_max':
          return compareFiniteNumbers(a.v_max_kms, b.v_max_kms, dir);
        case 'v_half':
          return compareFiniteNumbers(a.v_half_kms, b.v_half_kms, dir);
        case 'r_frac':
          return compareFiniteNumbers(a.r_over_r200, b.r_over_r200, dir);
        case 'state': {
          const score = (s: SubhaloRecord) =>
            s.is_massive_failure ? 3 : !s.is_luminous ? 2 : s.is_quenched ? 1 : 0;
          return dir * (score(a) - score(b));
        }
      }
    });

    this.el.querySelectorAll<HTMLTableCellElement>('.sub-sat-table th[data-sort]').forEach((th) => {
      const sorted = th.dataset.sort === this.sortKey;
      th.classList.toggle('is-sorted', sorted);
      th.dataset.dir = sorted ? (this.sortAsc ? 'asc' : 'desc') : '';
      th.setAttribute('aria-sort', sorted ? (this.sortAsc ? 'ascending' : 'descending') : 'none');
    });

    if (rows.length === 0) {
      this.tableBodyEl.innerHTML = '<tr><td colspan="7">No subhalos available.</td></tr>';
      return;
    }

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
            <td class="sub-sat-name">${escapeHtml(String(s.name ?? ''))}</td>
            <td class="mono">${formatLogMass(s.m_sub_msun)}</td>
            <td class="mono">${formatLogMass(s.m_star_msun)}</td>
            <td class="mono">${safeFixed(s.v_max_kms, 1)}</td>
            <td class="mono">${safeFixed(s.v_half_kms, 1)}</td>
            <td class="mono">${safeFixed(s.r_over_r200, 2)}</td>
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
    const setup = prepareHiDpiCanvas(canvas, {
      minSize: 16,
      minW: 120,
      minH: 90,
      fallbackW: 480,
      fallbackH: 260,
    });
    if (!setup) return null;
    return { ctx: setup.ctx, w: setup.w, h: setup.h };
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
        if (!Array.isArray(pts) || pts.length === 0) return;
        if (fillBand) {
          ctx.beginPath();
          let started = false;
          for (const p of pts) {
            if (!Number.isFinite(p.x)) continue;
            const yHi = safeLog10(p.y_hi);
            if (yHi === null) continue;
            const px = toX(p.x);
            const py = toY(yHi);
            if (!started) {
              ctx.moveTo(px, py);
              started = true;
            } else ctx.lineTo(px, py);
          }
          for (let i = pts.length - 1; i >= 0; i--) {
            const p = pts[i];
            if (!Number.isFinite(p.x)) continue;
            const yLo = safeLog10(p.y_lo);
            if (yLo === null) continue;
            ctx.lineTo(toX(p.x), toY(yLo));
          }
          if (started) {
            ctx.closePath();
            ctx.fillStyle = pal.bandFill;
            ctx.fill();
          }
        }
        ctx.beginPath();
        ctx.setLineDash(dash);
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.5;
        let first = true;
        for (const p of pts) {
          if (!Number.isFinite(p.x)) continue;
          const ly = safeLog10(p.y);
          if (ly === null) continue;
          const px = toX(p.x);
          const py = toY(ly);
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
      const validBins = Array.isArray(d.shmf.bins)
        ? d.shmf.bins.filter(
            (b) => Number.isFinite(b.log10_mu_min) && Number.isFinite(b.count_cum) && b.count_cum > 0,
          )
        : [];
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
        const err = Number.isFinite(b.count_cum_err) ? Math.max(0, b.count_cum_err) : 0;
        const lo = Math.max(0.5, b.count_cum - err);
        const hi = Math.max(lo, b.count_cum + err);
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
        { label: `Active (α=${safeFixed(d.shmf.alpha_mle, 2)})`, color: pal.primary, dash: [] },
        { label: 'Aquarius DMO (08)', color: pal.gold, dash: [5, 3] },
        { label: 'ELVIS Pair (14)', color: pal.violet, dash: [2, 3] },
        { label: 'TNG50 Hydro (21)', color: pal.secondary, dash: [6, 2] },
      ]);
      this.shmfReadoutEl.innerHTML = formatMathHtml(
        `$\\alpha = ${safeFixed(d.shmf.alpha_mle, 2)} \\pm ${safeFixed(d.shmf.alpha_err, 2)}$   $N(>10^{-3}) = ${safeFixed(d.shmf.norm_cum_at_1e3, 0)}$`,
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
      const saga = Array.isArray(d.satellite_lf.saga_mstar_envelope)
        ? d.satellite_lf.saga_mstar_envelope.filter((p) => Number.isFinite(p.x))
        : [];
      if (saga.length > 0) {
        ctx.beginPath();
        let started = false;
        saga.forEach((p) => {
          const hiVal = typeof p.y_hi === 'number' && Number.isFinite(p.y_hi) ? p.y_hi : p.y;
          if (!Number.isFinite(hiVal)) return;
          const px = toX(p.x);
          const py = toY(Math.log10(Math.max(0.05, hiVal)));
          if (!started) {
            ctx.moveTo(px, py);
            started = true;
          } else ctx.lineTo(px, py);
        });
        for (let i = saga.length - 1; i >= 0; i--) {
          const p = saga[i];
          const loVal = typeof p.y_lo === 'number' && Number.isFinite(p.y_lo) ? p.y_lo : p.y;
          if (!Number.isFinite(loVal)) continue;
          ctx.lineTo(toX(p.x), toY(Math.log10(Math.max(0.05, loVal))));
        }
        if (started) {
          ctx.closePath();
          ctx.fillStyle = pal.bandFill;
          ctx.fill();
        }
      }

      const drawLine = (pts: BenchmarkCurvePoint[], color: string, dash: number[], width = 1.6) => {
        if (!Array.isArray(pts) || pts.length === 0) return;
        ctx.beginPath();
        ctx.setLineDash(dash);
        ctx.strokeStyle = color;
        ctx.lineWidth = width;
        let first = true;
        for (const p of pts) {
          if (!Number.isFinite(p.x)) continue;
          const ly = safeLog10(p.y);
          if (ly === null) continue;
          const px = toX(p.x);
          const py = toY(ly);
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
      const pts = Array.isArray(d.satellite_lf.mstar_cum)
        ? d.satellite_lf.mstar_cum.filter(
            (p) => Number.isFinite(p.log10_mstar) && Number.isFinite(p.n_cum) && p.n_cum > 0,
          )
        : [];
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
        { label: `Active (${String(d.physics_mode ?? '').toUpperCase()})`, color: pal.primary, dash: [] },
        { label: 'SAGA DR3 (16-84%)', color: pal.gold, dash: [5, 3] },
        { label: 'Milky Way (DW+20)', color: pal.secondary, dash: [] },
        { label: 'M31 PAndAS (Mc12)', color: pal.violet, dash: [3, 3] },
      ]);
      this.shmfReadoutEl.innerHTML = formatMathHtml(
        `SAGA-bright: ${safeInt(d.satellite_lf.n_bright_saga)}, Classical: ${safeInt(d.satellite_lf.n_classical_mw_like)}`,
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

      const saga = Array.isArray(d.satellite_lf.saga_mv_envelope)
        ? d.satellite_lf.saga_mv_envelope.filter((p) => Number.isFinite(p.x))
        : [];
      if (saga.length > 0) {
        ctx.beginPath();
        let started = false;
        saga.forEach((p) => {
          const hiVal = typeof p.y_hi === 'number' && Number.isFinite(p.y_hi) ? p.y_hi : p.y;
          if (!Number.isFinite(hiVal)) return;
          const px = toX(p.x);
          const py = toY(Math.log10(Math.max(0.05, hiVal)));
          if (!started) {
            ctx.moveTo(px, py);
            started = true;
          } else ctx.lineTo(px, py);
        });
        for (let i = saga.length - 1; i >= 0; i--) {
          const p = saga[i];
          const loVal = typeof p.y_lo === 'number' && Number.isFinite(p.y_lo) ? p.y_lo : p.y;
          if (!Number.isFinite(loVal)) continue;
          ctx.lineTo(toX(p.x), toY(Math.log10(Math.max(0.05, loVal))));
        }
        if (started) {
          ctx.closePath();
          ctx.fillStyle = pal.bandFill;
          ctx.fill();
        }
      }

      const drawLine = (pts: BenchmarkCurvePoint[], color: string, dash: number[]) => {
        if (!Array.isArray(pts) || pts.length === 0) return;
        ctx.beginPath();
        ctx.setLineDash(dash);
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.6;
        let first = true;
        for (const p of pts) {
          if (!Number.isFinite(p.x)) continue;
          const ly = safeLog10(p.y);
          if (ly === null) continue;
          const px = toX(p.x);
          const py = toY(ly);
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

      const pts = Array.isArray(d.satellite_lf.mv_cum)
        ? d.satellite_lf.mv_cum.filter(
            (p) => Number.isFinite(p.m_v) && Number.isFinite(p.n_cum) && p.n_cum > 0,
          )
        : [];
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
        { label: `Active (${String(d.physics_mode ?? '').toUpperCase()})`, color: pal.primary, dash: [] },
        { label: 'SAGA 16-84% Band', color: pal.gold, dash: [5, 3] },
        { label: 'Milky Way', color: pal.secondary, dash: [] },
        { label: 'M31 (PAndAS)', color: pal.violet, dash: [3, 3] },
      ]);
    }
  }

  private handleShmfHover(e: PointerEvent): void {
    const d = this.data;
    if (!d || this.shmfMode !== 'shmf') return;
    if (!Number.isFinite(e.clientX)) return;
    const rect = this.shmfCanvasEl.getBoundingClientRect();
    if (!Number.isFinite(rect.width) || rect.width <= 0) return;
    const mx = e.clientX - rect.left;
    const b = this.shmfPlotBox;
    if (b.w <= 0 || mx < b.x || mx > b.x + b.w) return;
    const logMu = b.xMin + ((mx - b.x) / b.w) * (b.xMax - b.xMin);
    if (!Number.isFinite(logMu)) return;
    let nearest: ShmfBin | null = null;
    let bestDist = Infinity;
    for (const bin of d.shmf.bins) {
      if (!Number.isFinite(bin.log10_mu_min)) continue;
      const dist = Math.abs(bin.log10_mu_min - logMu);
      if (dist < bestDist) {
        bestDist = dist;
        nearest = bin;
      }
    }
    if (nearest) {
      this.shmfReadoutEl.innerHTML = formatMathHtml(
        `$\\log\\mu = ${safeFixed(nearest.log10_mu_min, 2)}$   $N = ${safeInt(nearest.count_cum)}$   $f_{\\rm dark} = ${safeScaledFixed(nearest.f_dark, 100, 0)}\\%$`,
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
      for (const curve of Array.isArray(d.tbtf.subhalo_curves) ? d.tbtf.subhalo_curves : []) {
        if (!Number.isFinite(curve.v_max_kms) || curve.v_max_kms < 22.0) continue;
        if (!Array.isArray(curve.r_grid_kpc) || !Array.isArray(curve.vc_kms)) continue;
        ctx.beginPath();
        ctx.strokeStyle = curve.is_massive_failure
          ? pal.danger
          : pal.isLight
            ? 'rgba(3, 105, 161, 0.50)'
            : 'rgba(56, 189, 248, 0.48)';
        ctx.lineWidth = curve.is_massive_failure ? 1.85 : 1.15;
        let started = false;
        curve.r_grid_kpc.forEach((r, idx) => {
          const lr = safeLog10(r);
          const vc = curve.vc_kms[idx];
          if (lr === null || !Number.isFinite(vc)) return;
          const px = toX(lr);
          const py = toY(vc);
          if (!started) {
            ctx.moveTo(px, py);
            started = true;
          } else ctx.lineTo(px, py);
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

      for (const dsph of Array.isArray(d.tbtf.classical_dsphs) ? d.tbtf.classical_dsphs : []) {
        const lr = safeLog10(dsph.r_half_kpc);
        if (lr === null || !Number.isFinite(dsph.v_half_kms)) continue;
        const err = Number.isFinite(dsph.v_half_err_kms) ? Math.max(0, dsph.v_half_err_kms) : 0;
        const px = toX(lr);
        const py = toY(dsph.v_half_kms);
        const pyLo = toY(dsph.v_half_kms - err);
        const pyHi = toY(dsph.v_half_kms + err);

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
        ctx.fillText(String(dsph.name ?? ''), px + ox, py + oy);
      }

      ctx.restore();

      // Legend top-left
      this.drawLegendBox(ctx, pal, padL + 6, padT + 6, 152, [
        { label: `TBTF Failure (${safeInt(d.tbtf.n_massive_failures)})`, color: pal.danger, dash: [] },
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
      const vmaxFn = Array.isArray(d.tbtf.vmax_function) ? d.tbtf.vmax_function : [];
      ctx.beginPath();
      ctx.strokeStyle = pal.gold;
      ctx.setLineDash([5, 3]);
      ctx.lineWidth = 1.6;
      let dmoStarted = false;
      for (const p of vmaxFn) {
        if (!Number.isFinite(p.v_max_kms)) continue;
        const ly = safeLog10(p.n_cum_dmo_ref);
        if (ly === null) continue;
        const px = toX(p.v_max_kms);
        const py = toY(ly);
        if (!dmoStarted) {
          ctx.moveTo(px, py);
          dmoStarted = true;
        } else ctx.lineTo(px, py);
      }
      ctx.stroke();
      ctx.setLineDash([]);

      // Active velocity function
      const valid = vmaxFn.filter(
        (p) => Number.isFinite(p.v_max_kms) && Number.isFinite(p.n_cum) && p.n_cum > 0,
      );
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
        { label: `Active (${String(d.physics_mode ?? '').toUpperCase()})`, color: pal.primary, dash: [] },
        { label: 'Aquarius DMO Ref', color: pal.gold, dash: [5, 3] },
        { label: 'TBTF Regime (>30)', color: pal.danger, dash: [4, 3] },
      ]);
    }
  }

  private handleTbtfHover(e: PointerEvent): void {
    const d = this.data;
    if (!d || this.tbtfMode !== 'vc') return;
    if (!Number.isFinite(e.clientX) || !Number.isFinite(e.clientY)) return;
    const rect = this.tbtfCanvasEl.getBoundingClientRect();
    if (!Number.isFinite(rect.width) || !Number.isFinite(rect.height)) return;
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    const b = this.tbtfPlotBox;
    if (b.w <= 0 || b.h <= 0 || b.vMax <= 0 || mx < b.x || mx > b.x + b.w || my < b.y || my > b.y + b.h) {
      return;
    }

    const toX = (logR: number) => b.x + ((logR - b.logRMin) / (b.logRMax - b.logRMin)) * b.w;
    const toY = (v: number) => b.y + b.h - (v / b.vMax) * b.h;
    for (const dsph of Array.isArray(d.tbtf.classical_dsphs) ? d.tbtf.classical_dsphs : []) {
      const lr = safeLog10(dsph.r_half_kpc);
      if (lr === null || !Number.isFinite(dsph.v_half_kms)) continue;
      const dx = mx - toX(lr);
      const dy = my - toY(dsph.v_half_kms);
      if (dx * dx + dy * dy < 144) {
        this.tbtfBadgeEl.innerHTML = formatMathHtml(
          `${dsph.name}: $r_{1/2}=${safeFixed(dsph.r_half_kpc, 2)}$ kpc   $V_{1/2}=${safeFixed(dsph.v_half_kms, 1)} \\pm ${safeFixed(dsph.v_half_err_kms, 1)}$ km/s`,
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
    const rVir =
      typeof d.host_r200_kpc === 'number' && Number.isFinite(d.host_r200_kpc) && d.host_r200_kpc > 0
        ? d.host_r200_kpc
        : 200;
    const scale = Math.min(w * 0.36, h * 0.40) / Math.max(80, rVir);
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
    const sats = Array.isArray(d.planes.satellites)
      ? d.planes.satellites.filter(
          (sat) =>
            Number.isFinite(sat.proj_major_kpc) &&
            Number.isFinite(sat.proj_inter_kpc) &&
            Number.isFinite(sat.proj_minor_kpc),
        )
      : [];
    const projected = sats.map((sat) => {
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

      const logMstar = Number.isFinite(p.sat.log10_mstar) ? p.sat.log10_mstar : 6.0;
      const radius = clampFinite(2.2 + (logMstar - 5.0) * 0.72, 2.8, 6.2, 3.2);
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
    safeRoundRect(ctx, gx, gy, gw, gh, 7);
    ctx.fill();
    ctx.stroke();

    const pVal = d.planes.p_value_ca;
    const pValid = typeof pVal === 'number' && Number.isFinite(pVal) && pVal >= 0 && pVal <= 1.000001;
    const pColor = !pValid ? pal.muted : pVal < 0.01 ? pal.danger : pVal < 0.05 ? pal.gold : pal.secondary;

    ctx.font = `700 9.5px ${UI_SANS}`;
    ctx.fillStyle = pal.muted;
    ctx.fillText('PLANE ANISOTROPY', gx + 8, gy + 15);

    drawMathText(ctx, `c/a = ${safeFixed(d.planes.c_over_a, 3)}`, gx + 8, gy + 31, {
      color: pal.text,
      size: 11,
      weight: 600,
    });
    drawMathText(ctx, `b/a = ${safeFixed(d.planes.b_over_a, 3)}`, gx + 8, gy + 46, {
      color: pal.muted,
      size: 10,
    });
    drawMathText(ctx, `Δ_{rms} = ${safeFixed(d.planes.delta_rms_kpc, 1)} kpc`, gx + 8, gy + 61, {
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
    safeRoundRect(ctx, barX, barY, barW, barH, 4);
    ctx.fill();

    // Fill length = rarity (-log10(p)/3 clamped to [0.05, 1])
    const rarity = pValid ? clampFinite(-Math.log10(Math.max(1e-3, pVal)) / 3.0, 0.05, 1.0, 0.05) : 0;
    if (rarity > 0) {
      ctx.fillStyle = pColor;
      ctx.beginPath();
      safeRoundRect(ctx, barX, barY, barW * rarity, barH, 4);
      ctx.fill();
    }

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
    ctx.fillText(`Co-rot (${safeScaledFixed(d.planes.f_corotating, 100, 0)}%)`, barX + 11, gy + gh - 19);

    ctx.fillStyle = pal.danger;
    ctx.beginPath();
    ctx.arc(barX + 4, gy + gh - 9, 3, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = pal.muted;
    ctx.fillText('Counter-rot', barX + 11, gy + gh - 6);

    // Subtle interaction hint bottom-left
    ctx.font = `500 9px ${UI_SANS}`;
    ctx.fillStyle = pal.muted;
    ctx.fillText('Drag to orbit   Double-click reset', 10, h - 8);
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

    const hist = Array.isArray(d.planes.mc_ca_histogram) ? d.planes.mc_ca_histogram : [];
    let maxFrac = 0.18;
    for (const b of hist) {
      if (typeof b.fraction === 'number' && Number.isFinite(b.fraction) && b.fraction > 0) {
        maxFrac = Math.max(maxFrac, b.fraction * 1.18);
      }
    }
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
    if (Number.isFinite(d.planes.mc_ca_p05) && Number.isFinite(d.planes.mc_ca_p95)) {
      const x05 = toX(clampFinite(d.planes.mc_ca_p05, 0, 1, 0));
      const x95 = toX(clampFinite(d.planes.mc_ca_p95, 0, 1, 1));
      ctx.fillStyle = pal.bandFill;
      ctx.fillRect(Math.min(x05, x95), padT, Math.max(1, Math.abs(x95 - x05)), ph);
    }

    // Histogram bars
    const nBins = hist.length;
    const bw = pw / Math.max(1, nBins);
    for (let i = 0; i < nBins; i++) {
      const b = hist[i];
      if (!Number.isFinite(b.fraction) || b.fraction < 0) continue;
      const bx = padL + i * bw + 1;
      const by = toY(Math.min(maxFrac, b.fraction));
      const bh = padT + ph - by;
      ctx.fillStyle = pal.isLight ? 'rgba(3, 105, 161, 0.42)' : 'rgba(56, 189, 248, 0.45)';
      ctx.fillRect(bx, by, Math.max(2, bw - 2), bh);
      ctx.strokeStyle = pal.primary;
      ctx.lineWidth = 1;
      ctx.strokeRect(bx, by, Math.max(2, bw - 2), bh);
    }

    // Observed c/a marker line
    if (Number.isFinite(d.planes.c_over_a)) {
      const xObs = toX(clampFinite(d.planes.c_over_a, 0, 1, 0));
      ctx.strokeStyle = pal.danger;
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.moveTo(xObs, padT);
      ctx.lineTo(xObs, padT + ph);
      ctx.stroke();
    }

    // Median MC dashed line
    if (Number.isFinite(d.planes.mc_ca_median)) {
      const xMed = toX(clampFinite(d.planes.mc_ca_median, 0, 1, 0.5));
      ctx.strokeStyle = pal.gold;
      ctx.setLineDash([4, 3]);
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(xMed, padT);
      ctx.lineTo(xMed, padT + ph);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    this.drawLegendBox(ctx, pal, padL + pw - 166, padT + 6, 160, [
      { label: `Obs c/a=${safeFixed(d.planes.c_over_a, 3)} (${formatPExpr('p', d.planes.p_value_ca)})`, color: pal.danger, dash: [] },
      { label: `Iso Median (${safeFixed(d.planes.mc_ca_median, 2)})`, color: pal.gold, dash: [4, 3] },
      { label: `${safeInt(d.planes.n_mc)} Isotropic MC Trials`, color: pal.primary, dash: [] },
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
    for (const sat of Array.isArray(d.planes.satellites) ? d.planes.satellites : []) {
      if (
        sat.has_valid_pole === false ||
        !Number.isFinite(sat.pole_lon_deg) ||
        !Number.isFinite(sat.pole_lat_deg)
      ) {
        continue;
      }
      validPoleCount += 1;
      const [px, py] = aitoff(sat.pole_lon_deg, clampFinite(sat.pole_lat_deg, -90, 90, 0));
      ctx.fillStyle = sat.is_corotating ? pal.secondary : pal.danger;
      ctx.strokeStyle = pal.plotBg;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(px, py, 3.6, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }

    // Plane normal marker
    if (Array.isArray(d.planes.plane_normal) && d.planes.plane_normal.length >= 3) {
      const [nxVec, nyVec, nzVec] = d.planes.plane_normal;
      const normalNorm = Math.hypot(nxVec, nyVec, nzVec);
      if (Number.isFinite(normalNorm) && normalNorm > 1e-9) {
        const nLon = (Math.atan2(nyVec / normalNorm, nxVec / normalNorm) * 180) / Math.PI;
        const nLat = (Math.asin(clampFinite(nzVec / normalNorm, -1, 1, 0)) * 180) / Math.PI;
        const [nx, ny] = aitoff(nLon, nLat);
        ctx.strokeStyle = pal.gold;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(nx, ny, 7, 0, Math.PI * 2);
        ctx.stroke();
      }
    }

    // Mean orbital pole marker (omit when undefined: zero vector or < 2 valid poles)
    if (Array.isArray(d.planes.mean_orbital_pole) && d.planes.mean_orbital_pole.length >= 3) {
      const [mxVec, myVec, mzVec] = d.planes.mean_orbital_pole;
      const meanPoleNorm = Math.hypot(mxVec, myVec, mzVec);
      if (validPoleCount >= 2 && Number.isFinite(meanPoleNorm) && meanPoleNorm > 1e-9) {
        const mLon = (Math.atan2(myVec / meanPoleNorm, mxVec / meanPoleNorm) * 180) / Math.PI;
        const mLat = (Math.asin(clampFinite(mzVec / meanPoleNorm, -1, 1, 0)) * 180) / Math.PI;
        const [mx, my] = aitoff(mLon, mLat);
        ctx.fillStyle = pal.gold;
        ctx.beginPath();
        ctx.arc(mx, my, 4.2, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    drawMathText(
      ctx,
      `Aitoff Orbital Poles, Δ_{std} = ${safeFixed(d.planes.pole_dispersion_deg, 1)}°, ${formatPExpr('p_{pole}', d.planes.p_value_poles)}`,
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
    const bins = Array.isArray(d.radial_bins) ? d.radial_bins : [];
    const bw = pw / Math.max(1, bins.length);
    for (let i = 0; i < bins.length; i++) {
      const b = bins[i];
      if (!Number.isFinite(b.depletion_ratio_hydro_over_dmo)) continue;
      const val = clampFinite(b.depletion_ratio_hydro_over_dmo, 0, 1.18, 0);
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
    let cumStarted = false;
    for (const b of bins) {
      if (!Number.isFinite(b.r_over_r200_max) || !Number.isFinite(b.cumulative_fraction)) continue;
      const px = toX(clampFinite(b.r_over_r200_max, 0, 1.2, 0));
      const py = toY(clampFinite(b.cumulative_fraction, 0, 1.2, 0));
      if (!cumStarted) {
        ctx.moveTo(toX(0), toY(0));
        cumStarted = true;
      }
      ctx.lineTo(px, py);
    }
    ctx.stroke();
    ctx.setLineDash([]);

    // Quenched satellite fraction f_q(r/R200) with Wilson 68% error bars
    const qBins = bins.filter(
      (b) =>
        b.n_luminous > 0 &&
        Number.isFinite(b.r_over_r200_center) &&
        Number.isFinite(b.f_quenched),
    );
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
      if (Number.isFinite(b.f_quenched_lo) && Number.isFinite(b.f_quenched_hi)) {
        ctx.strokeStyle = pal.danger;
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.moveTo(px, toY(b.f_quenched_lo));
        ctx.lineTo(px, toY(b.f_quenched_hi));
        ctx.stroke();
      }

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
      if (!Number.isFinite(px)) continue;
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
      if (!Number.isFinite(py)) continue;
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
    safeRoundRect(ctx, x, y, w, h, 5);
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
    if (this.destroyed || !this.data) return;
    if (typeof this.data.csv !== 'string' || this.data.csv.length === 0) return;
    uisfx.play('select');
    const filename = `halosight_substructure_${this.preset}_${this.physicsMode}.csv`;
    downloadTextFile(this.data.csv, filename, 'text/csv;charset=utf-8');
    this.opts.onNotify?.('Exported Substructure CSV', filename);
  }

  private async copyLatex(): Promise<void> {
    if (this.destroyed || !this.data) return;
    const latex = this.data.apj_latex;
    if (typeof latex !== 'string' || latex.length === 0) return;
    const presetLabel = String(this.data.preset_label ?? this.preset);
    const modeLabel = String(this.data.physics_mode ?? this.physicsMode);
    const filename = `halosight_substructure_${this.preset}_${this.physicsMode}.tex`;
    uisfx.play('select');
    const copied = await copyTextToClipboard(latex);
    if (this.destroyed) return;
    if (copied) {
      this.opts.onNotify?.('Copied ApJ LaTeX Table', `${presetLabel} (${modeLabel})`);
    } else {
      downloadTextFile(latex, filename, 'text/plain;charset=utf-8');
      this.opts.onNotify?.('Downloaded ApJ LaTeX Table', filename);
    }
  }
}
