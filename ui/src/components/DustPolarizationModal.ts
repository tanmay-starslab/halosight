import '../styles/dust-polarization-modal.css';
import { API_BASE } from '../api/client';
import { setLabRefusal } from '../lib/labRefusal';
import { readApiErrorMessage } from '../api/coreClient';
import { store } from '../state/store';
import { uisfx } from '../utils/uisfx';
import { drawMathText, escapeHtml, formatMathHtml } from '../utils/mathFormat';
import { safeFixed, safeSignedFixed } from '../utils/safeFormat';
import { iconSvg } from './IconSprite';

import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { sampleRgb, type RgbStop } from '../utils/colorScale';
import { setupHiDpiCanvas } from '../utils/canvasHiDpi';
import { downloadTextFile } from '../lib/exportUtils';
import { UI_SANS, UI_MONO } from '../utils/typography';
import { getPlotTheme } from '../utils/plotTheme';
import { bindRovingTablist, syncRovingTablistState } from '../lib/rovingTablist';
import { renderSkeletonCardStack, renderSkeletonLines } from '../lib/skeletonMarkup';
export type DustPolTabId = 'stokes' | 'hro_rat' | 'dcf_st21' | 'zeeman';
export type DustPolPresetId =
  | 'orion_a_alma'
  | 'planck_353_cloud'
  | 'fire2_spiral_hawc'
  | 'starforge_core_pol2'
  | 'active_snapshot';
export type DustPolBandId =
  | 'planck_353'
  | 'alma_band7'
  | 'alma_band6'
  | 'sofia_hawc'
  | 'jcmt_pol2';
export type DustPolAxisId = 'z' | 'y' | 'x';
export type DustPolMapLayer = 'stokes_i' | 'nh_col' | 'pol_frac' | 'stokes_q' | 'stokes_u' | 'b_los';

interface DustPolPresetSpec {
  id: DustPolPresetId;
  label: string;
  default_band: DustPolBandId;
  box_size_pc: number;
  peak_nh_cm3: number;
  b0_ug: number;
  t_dust_k: number;
  sigma_v_kms: number;
  alfven_mach: number;
  p0_intrinsic: number;
  alpha_rat: number;
  n_rat_log10_cm2: number;
  inclination_deg: number;
  citation: string;
}

interface DustPolSynthResult {
  preset_id: string;
  preset_label: string;
  band_id: string;
  band_label: string;
  freq_ghz: number;
  wavelength_um: number;
  beam_arcsec: number;
  axis: string;
  axis_label: string;
  source_note: string;
  used_true_bfield: boolean;
  map_size: number;
  box_size_pc: number;
  pixel_pc: number;
  p0_intrinsic: number;
  alpha_rat: number;
  t_dust_k: number;
  sigma_v_kms: number;
  alfven_mach: number;
  inclination_deg: number;
  n_rat_cm2?: number;
  stokes_i_mjy_sr: number[];
  stokes_q_mjy_sr: number[];
  stokes_u_mjy_sr: number[];
  pol_frac: number[];
  chi_deg: number[];
  theta_b_deg: number[];
  log10_nh_cm2: number[];
  b_los_ug: number[];
  b_true_3d_ug: number[];
  b_true_pos_ug: number[];
  mean_nh_cm3: number[];
  lic_drapery: number[];
  i_max_mjy_sr: number;
  i_min_pos_mjy_sr: number;
  q_abs_max_mjy_sr: number;
  u_abs_max_mjy_sr: number;
  pol_frac_median_pct: number;
  pol_frac_max_pct: number;
  log10_nh_min: number;
  log10_nh_max: number;
  b_los_abs_max_ug: number;
  b_true_median_ug: number;
  elapsed_ms: number;
}

interface HroColumnBin {
  log10_nh_center: number;
  log10_nh_lo: number;
  log10_nh_hi: number;
  xi: number;
  xi_err: number;
  frac_parallel: number;
  frac_perpendicular: number;
  pixel_count: number;
  pol_frac_median_pct: number;
  pol_frac_p16_pct: number;
  pol_frac_p84_pct: number;
  rat_model_pct: number;
}

interface HroAngleHistBin {
  phi_center_deg: number;
  low_nh_pdf: number;
  high_nh_pdf: number;
}

interface DcfDensityShell {
  label: string;
  log10_nh_cm3: number;
  log10_nh_col_cm2: number;
  pixel_count: number;
  delta_phi_deg: number;
  sigma_v_kms: number;
  b_dcf_ug: number;
  b_st21_ug: number;
  b_true_pos_ug: number;
  b_true_3d_ug: number;
  dcf_to_true_ratio: number;
  st21_to_true_ratio: number;
  alfven_mach_est: number;
  mass_to_flux_crit: number;
}

interface ZeemanSightlinePoint {
  log10_nh_cm3: number;
  b_los_abs_ug: number;
  b_los_signed_ug: number;
  b_true_3d_ug: number;
  crutcher_bmax_ug: number;
  regime: string;
}

interface HroDcfAnalysisResult {
  preset_id: string;
  preset_label: string;
  band_id: string;
  band_label: string;
  hro_bins: HroColumnBin[];
  angle_hist: HroAngleHistBin[];
  xi_global: number;
  xi_low_nh: number;
  xi_high_nh: number;
  transition_log10_nh: number;
  fitted_alpha_rat: number;
  global_delta_phi_deg: number;
  global_log10_nh_cm3: number;
  global_b_dcf_ug: number;
  global_b_st21_ug: number;
  global_b_true_pos_ug: number;
  global_b_true_3d_ug: number;
  global_dcf_ratio: number;
  global_st21_ratio: number;
  global_alfven_mach: number;
  global_mass_to_flux_crit: number;
  dcf_shells: DcfDensityShell[];
  zeeman_points: ZeemanSightlinePoint[];
  elapsed_ms: number;
}

interface CrutcherCurvePoint {
  log10_nh_cm3: number;
  b_max_ug: number;
  b_median_ug: number;
  b_crit_flux_ug: number;
}

interface ZeemanObsPoint {
  name: string;
  tracer: string;
  log10_nh_cm3: number;
  b_los_ug: number;
  b_los_err_ug: number;
  upper_limit: boolean;
  citation: string;
}

interface PolarimetricObsBenchmark {
  object: string;
  observatory: string;
  band: string;
  log10_nh_cm2: number;
  pol_frac_pct: number;
  b_pos_ug: number;
  xi_hro: number;
  citation: string;
}

interface DustPolBenchmarksBundle {
  presets: DustPolPresetSpec[];
  crutcher_envelope: CrutcherCurvePoint[];
  zeeman_observations: ZeemanObsPoint[];
  polarimetric_benchmarks: PolarimetricObsBenchmark[];
}

export interface DustPolarizationModalOptions {
  onNotify?: (message: string, sub?: string) => void;
  onClose?: () => void;
}

const CMAP_INFERNO: readonly RgbStop[] = [
  [10, 8, 28],
  [54, 16, 102],
  [120, 28, 114],
  [184, 54, 86],
  [230, 96, 48],
  [250, 162, 24],
  [252, 218, 74],
  [254, 252, 198],
];

const CMAP_CIVIDIS: readonly RgbStop[] = [
  [0, 34, 78],
  [52, 76, 110],
  [118, 120, 120],
  [186, 170, 102],
  [252, 232, 58],
];

const CMAP_DIVERGING_DARK: readonly RgbStop[] = [
  [37, 99, 235],
  [56, 189, 248],
  [18, 22, 34],
  [245, 158, 11],
  [239, 68, 68],
];

const CMAP_DIVERGING_LIGHT: readonly RgbStop[] = [
  [29, 78, 216],
  [56, 152, 220],
  [244, 244, 240],
  [217, 119, 6],
  [185, 28, 28],
];

const PRESET_DEFAULTS: Record<
  DustPolPresetId,
  {
    band: DustPolBandId;
    p0: number;
    alphaRat: number;
    tDust: number;
    sigmaV: number;
    alfvenMach: number;
    inclination: number;
  }
> = {
  orion_a_alma: {
    band: 'alma_band7',
    p0: 0.15,
    alphaRat: 0.52,
    tDust: 22.0,
    sigmaV: 1.15,
    alfvenMach: 0.82,
    inclination: 72,
  },
  planck_353_cloud: {
    band: 'planck_353',
    p0: 0.16,
    alphaRat: 0.48,
    tDust: 16.5,
    sigmaV: 0.72,
    alfvenMach: 0.68,
    inclination: 76,
  },
  fire2_spiral_hawc: {
    band: 'sofia_hawc',
    p0: 0.13,
    alphaRat: 0.42,
    tDust: 25.0,
    sigmaV: 7.2,
    alfvenMach: 1.12,
    inclination: 78,
  },
  starforge_core_pol2: {
    band: 'jcmt_pol2',
    p0: 0.14,
    alphaRat: 0.62,
    tDust: 14.0,
    sigmaV: 0.62,
    alfvenMach: 0.58,
    inclination: 68,
  },
  active_snapshot: {
    band: 'planck_353',
    p0: 0.15,
    alphaRat: 0.50,
    tDust: 18.0,
    sigmaV: 1.50,
    alfvenMach: 0.85,
    inclination: 74,
  },
};

function fmtCompact(val: number, digits = 2): string {
  if (!Number.isFinite(val)) return '--';
  const a = Math.abs(val);
  if (a >= 10000 || (a > 0 && a < 0.01)) {
    return val.toExponential(Math.max(1, digits));
  }
  return val.toFixed(Math.max(0, digits));
}

const VALID_DUST_POL_TABS = new Set<DustPolTabId>(['stokes', 'hro_rat', 'dcf_st21', 'zeeman']);
const VALID_DUST_POL_BANDS = new Set<DustPolBandId>([
  'planck_353',
  'alma_band7',
  'alma_band6',
  'sofia_hawc',
  'jcmt_pol2',
]);
const VALID_DUST_POL_AXES = new Set<DustPolAxisId>(['z', 'y', 'x']);
const VALID_DUST_POL_LAYERS = new Set<DustPolMapLayer>([
  'stokes_i',
  'nh_col',
  'pol_frac',
  'stokes_q',
  'stokes_u',
  'b_los',
]);

function clampFinite(val: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(val)) return fallback;
  return Math.min(max, Math.max(min, val));
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isRecordArray(v: unknown): v is Record<string, unknown>[] {
  return Array.isArray(v) && v.every(isRecord);
}

function isAbortError(err: unknown): boolean {
  return (
    (typeof DOMException !== 'undefined' && err instanceof DOMException && err.name === 'AbortError') ||
    (err instanceof Error && err.name === 'AbortError')
  );
}

function isValidSynthResult(v: unknown): v is DustPolSynthResult {
  return (
    isRecord(v) &&
    typeof v.map_size === 'number' &&
    Number.isInteger(v.map_size) &&
    v.map_size >= 1 &&
    Array.isArray(v.stokes_i_mjy_sr) &&
    Array.isArray(v.stokes_q_mjy_sr) &&
    Array.isArray(v.stokes_u_mjy_sr) &&
    Array.isArray(v.pol_frac) &&
    Array.isArray(v.theta_b_deg) &&
    Array.isArray(v.log10_nh_cm2) &&
    Array.isArray(v.b_los_ug)
  );
}

function isValidHroDcfResult(v: unknown): v is HroDcfAnalysisResult {
  return (
    isRecord(v) &&
    isRecordArray(v.hro_bins) &&
    isRecordArray(v.angle_hist) &&
    isRecordArray(v.dcf_shells) &&
    isRecordArray(v.zeeman_points)
  );
}

function isValidBenchmarksBundle(v: unknown): v is DustPolBenchmarksBundle {
  return (
    isRecord(v) &&
    isRecordArray(v.crutcher_envelope) &&
    isRecordArray(v.zeeman_observations) &&
    isRecordArray(v.polarimetric_benchmarks)
  );
}

function finiteAt(arr: readonly number[] | undefined, idx: number, fallback = NaN): number {
  if (!Array.isArray(arr) || idx < 0 || idx >= arr.length) return fallback;
  const v = arr[idx];
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function finiteMin(values: readonly number[], fallback: number): number {
  let out = Infinity;
  for (const v of values) {
    if (Number.isFinite(v) && v < out) out = v;
  }
  return Number.isFinite(out) ? out : fallback;
}

function finiteMax(values: readonly number[], fallback: number): number {
  let out = -Infinity;
  for (const v of values) {
    if (Number.isFinite(v) && v > out) out = v;
  }
  return Number.isFinite(out) ? out : fallback;
}

export class DustPolarizationModal {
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
  private _unsubStore: (() => void) | null = null;
  private _roTargetEl: Element | null = null;
  readonly el: HTMLElement;
  private openFlag = false;
  private activeTab: DustPolTabId = 'stokes';
  private preset: DustPolPresetId = 'orion_a_alma';
  private band: DustPolBandId = 'alma_band7';
  private axis: DustPolAxisId = 'z';
  private mapLayer: DustPolMapLayer = 'stokes_i';

  private p0Intrinsic = 0.15;
  private alphaRat = 0.52;
  private tDustK = 22.0;
  private sigmaVKms = 1.15;
  private alfvenMach = 0.82;
  private inclinationDeg = 72;

  private showDrapery = true;
  private showVectors = true;
  private showContours = true;
  private showBenchmarks = true;

  private synthData: DustPolSynthResult | null = null;
  private hroDcfData: HroDcfAnalysisResult | null = null;
  private benchmarks: DustPolBenchmarksBundle | null = null;
  private reqSeq = 0;
  private fetchTimer: number | null = null;
  private redrawRafId: number | null = null;
  private pendingRefresh = false;
  private hoverPixel: { ix: number; iy: number } | null = null;

  private statusEl!: HTMLElement;
  private presetSelect!: HTMLSelectElement;
  private bandSelect!: HTMLSelectElement;
  private axisSelect!: HTMLSelectElement;
  private layerSelect!: HTMLSelectElement;
  private kpiStripEl!: HTMLElement;
  private hoverReadoutEl!: HTMLElement;
  private dcfTableBodyEl!: HTMLElement;
  private benchTableBodyEl!: HTMLElement;

  private mainMapCanvas!: HTMLCanvasElement;
  private stokesQCanvas!: HTMLCanvasElement;
  private stokesUCanvas!: HTMLCanvasElement;
  private hroXiCanvas!: HTMLCanvasElement;
  private ratDepolCanvas!: HTMLCanvasElement;
  private hroHistCanvas!: HTMLCanvasElement;
  private dcfCompCanvas!: HTMLCanvasElement;
  private dcfRatioCanvas!: HTMLCanvasElement;
  private zeemanPlaneCanvas!: HTMLCanvasElement;

  private resizeObserver: ResizeObserver | null = null;

  constructor(private opts: DustPolarizationModalOptions = {}) {
    this.el = document.createElement('div');
    this.el.className = 'modal-backdrop dustpol-backdrop';
    this.el.setAttribute('aria-hidden', 'true');
    this.renderShell();
    this.bindEvents();

    this._unsubStore = store.subscribe((_state, changed) => {
      if (!this.destroyed && this.openFlag && (changed.has('theme') || changed.has('colorblindSafe'))) {
        this.redrawActiveTab();
      }
    });
  }

  isOpen(): boolean {
    return this.openFlag;
  }

  private scheduleRedraw(): void {
    if (this.redrawRafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.redrawRafId);
      this.redrawRafId = null;
    }
    if (this.destroyed || !this.openFlag) return;
    if (typeof requestAnimationFrame === 'function') {
      this.redrawRafId = requestAnimationFrame(() => {
        this.redrawRafId = null;
        if (!this.destroyed && this.openFlag) this.redrawActiveTab();
      });
    } else {
      this.redrawActiveTab();
    }
  }

  open(tab?: DustPolTabId): void {
    if (this.destroyed) return;
    if (tab && VALID_DUST_POL_TABS.has(tab)) this.activeTab = tab;
    this.openFlag = true;
    this.el.classList.add('open');
    this.el.setAttribute('aria-hidden', 'false');
    if (this.resizeObserver && this._roTargetEl) this.resizeObserver.observe(this._roTargetEl);
    (this._focusTrap ??= new ModalFocusTrap(this.el, { onEscape: () => this.close() })).activate();
    uisfx.play('popover-open');
    this.syncTabButtons();
    if (this.pendingRefresh || !this.synthData || !this.hroDcfData || !this.benchmarks) {
      this.pendingRefresh = false;
      void this.refreshAll(!this.benchmarks);
    } else {
      this.scheduleRedraw();
    }
    this._bindRovingTablists();
  }

  private destroyed = false;
  private refreshAbortController: AbortController | null = null;
  private exportAbortController: AbortController | null = null;

  private abortPendingRequests(): void {
    this.reqSeq += 1;
    this.refreshAbortController?.abort();
    this.refreshAbortController = null;
    this.exportAbortController?.abort();
    this.exportAbortController = null;
  }

  close(opts?: { silent?: boolean }): void {
    this._unbindRovingTablists();
    if (this.redrawRafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.redrawRafId);
      this.redrawRafId = null;
    }
    const hadPendingRefresh = this.refreshAbortController !== null || this.fetchTimer !== null;
    this.abortPendingRequests();
    if (this.fetchTimer !== null) {
      window.clearTimeout(this.fetchTimer);
      this.fetchTimer = null;
    }
    if (hadPendingRefresh) {
      this.pendingRefresh = true;
    }
    this.resizeObserver?.disconnect();
    this._focusTrap?.deactivate({ restoreFocus: !opts?.silent });
    if (!this.openFlag) return;
    this.openFlag = false;
    this.el.classList.remove('open');
    this.el.setAttribute('aria-hidden', 'true');
    if (!opts?.silent) uisfx.play('popover-close');
    this.opts.onClose?.();
  }

  private renderShell(): void {
    this.el.innerHTML = `
      <div class="dustpol-card" role="dialog" aria-modal="true" aria-label="Multi-Band Dust Polarization, Zeeman and Polarimetric" tabindex="-1">
        <header class="dustpol-header">
          <div class="dustpol-header-left">
            <span class="dustpol-header-icon" aria-hidden="true">${iconSvg('mhd-field', 14)}</span>
            <h2 class="dustpol-title">${formatMathHtml('Dust Polarization, Zeeman $B_{\\rm LOS}$ & ALMA / Planck / SOFIA')}</h2>
            <span class="dustpol-status mono" data-slot="status" role="status" aria-live="polite">Ready</span>
          </div>
          <div class="dustpol-header-controls">
            <label class="dustpol-ctrl-wrap">
              <span class="dustpol-ctrl-label">Model</span>
              <select class="dustpol-select" data-slot="preset-select" data-cursor="pointer" aria-label="Dust polarization preset">
                <option value="orion_a_alma">Model: Orion A Filament / ALMA Band 7</option>
                <option value="planck_353_cloud">Model: Planck 353 GHz Molecular Cloud</option>
                <option value="fire2_spiral_hawc">Model: FIRE-2 Spiral Arm / HAWC+</option>
                <option value="starforge_core_pol2">Model: STARFORGE Dense Core / POL-2</option>
                <option value="active_snapshot">Active Loaded GasSnapshot</option>
              </select>
            </label>
            <button type="button" class="dustpol-btn" data-action="export-csv" data-cursor="pointer" data-tooltip="Export Stokes, HRO, DCF/ST21 and Zeeman tables as RFC-4180 CSV">
              ${iconSvg('download', 12)}<span>CSV</span>
            </button>
            <button type="button" class="dustpol-btn" data-action="export-latex" data-cursor="pointer" data-tooltip="Export ApJ deluxetable* LaTeX table">
              ${iconSvg('file', 12)}<span>ApJ LaTeX</span>
            </button>
            <button type="button" class="dustpol-btn" data-action="export-bibtex" data-cursor="pointer" data-tooltip="Export ADS BibTeX references">
              ${iconSvg('file', 12)}<span>BibTeX</span>
            </button>
            <button type="button" class="dustpol-close-btn" data-action="close" data-cursor="pointer" aria-label="Close Dust Polarization">
              ${iconSvg('close', 14)}
            </button>
          </div>
        </header>

        <nav class="dustpol-tabs" role="tablist" aria-label="Dust polarization analysis views">
          <button type="button" id="dustpol-tab-stokes" class="dustpol-tab-btn active" role="tab" aria-selected="true" aria-controls="dustpol-pane-stokes" tabindex="0" data-tab="stokes" data-cursor="pointer">
            <span>1. ${formatMathHtml('Stokes $I/Q/U$ & $B_{\\rm POS}$ Drapery Map')}</span>
          </button>
          <button type="button" id="dustpol-tab-hro_rat" class="dustpol-tab-btn" role="tab" aria-selected="false" aria-controls="dustpol-pane-hro_rat" tabindex="-1" data-tab="hro_rat" data-cursor="pointer">
            <span>2. ${formatMathHtml('HRO $\\xi(N_H)$ & RAT Depolarization $p(N_H)$')}</span>
          </button>
          <button type="button" id="dustpol-tab-dcf_st21" class="dustpol-tab-btn" role="tab" aria-selected="false" aria-controls="dustpol-pane-dcf_st21" tabindex="-1" data-tab="dcf_st21" data-cursor="pointer">
            <span>3. ${formatMathHtml('DCF vs. ST21 vs. True $B$-Field Diagnostics')}</span>
          </button>
          <button type="button" id="dustpol-tab-zeeman" class="dustpol-tab-btn" role="tab" aria-selected="false" aria-controls="dustpol-pane-zeeman" tabindex="-1" data-tab="zeeman" data-cursor="pointer">
            <span>4. ${formatMathHtml('Zeeman $B_{\\rm LOS}$–$n_H$ Crutcher+12 Plane')}</span>
          </button>
        </nav>

        <div class="dustpol-body">
          <aside class="dustpol-sidebar" aria-label="Observatory band and dust polarimetry controls">
            <div class="dustpol-section-head">Observatory &amp; Geometry</div>

            <label class="dustpol-field-row">
              <span>Observatory Band</span>
              <select class="dustpol-select dustpol-select-full" data-slot="band-select" data-cursor="pointer" aria-label="Observatory polarimetric band">
                <option value="alma_band7">ALMA Band 7 (870 um / 345 GHz)</option>
                <option value="planck_353">Planck HFI 353 GHz (850 um)</option>
                <option value="alma_band6">ALMA Band 6 (1.3 mm / 230 GHz)</option>
                <option value="sofia_hawc">SOFIA HAWC+ (214 um)</option>
                <option value="jcmt_pol2">JCMT POL-2 (850 um)</option>
              </select>
            </label>

            <div class="dustpol-inline-grid">
              <label class="dustpol-field-row">
                <span>LOS Axis</span>
                <select class="dustpol-select dustpol-select-full" data-slot="axis-select" data-cursor="pointer" aria-label="Line of sight axis">
                  <option value="z">XY (LOS Z)</option>
                  <option value="y">XZ (LOS Y)</option>
                  <option value="x">YZ (LOS X)</option>
                </select>
              </label>
              <label class="dustpol-field-row">
                <span>Map Layer</span>
                <select class="dustpol-select dustpol-select-full" data-slot="layer-select" data-cursor="pointer" aria-label="Displayed polarimetric layer">
                  <option value="stokes_i">Stokes I</option>
                  <option value="nh_col">Column Nₕ</option>
                  <option value="pol_frac">Pol. p (%)</option>
                  <option value="stokes_q">Stokes Q</option>
                  <option value="stokes_u">Stokes U</option>
                  <option value="b_los">Zeeman B(LOS)</option>
                </select>
              </label>
            </div>

            <div class="dustpol-section-head">Grain Alignment &amp; MHD Turbulence</div>

            <div class="dustpol-slider-row">
              <div class="dustpol-slider-head">
                <label for="dustpol-p0">${formatMathHtml('Intrinsic Pol. $p_0$')}</label>
                <span class="mono" data-val="p0">15.0%</span>
              </div>
              <input id="dustpol-p0" type="range" min="0.04" max="0.25" step="0.005" value="0.15" data-param="p0" data-cursor="pointer" />
            </div>

            <div class="dustpol-slider-row">
              <div class="dustpol-slider-head">
                <label for="dustpol-alpha">${formatMathHtml('RAT Slope $\\alpha_p$')}</label>
                <span class="mono" data-val="alpha">0.52</span>
              </div>
              <input id="dustpol-alpha" type="range" min="0.00" max="1.00" step="0.02" value="0.52" data-param="alpha" data-cursor="pointer" />
            </div>

            <div class="dustpol-slider-row">
              <div class="dustpol-slider-head">
                <label for="dustpol-td">${formatMathHtml('Dust Temp. $T_d$')}</label>
                <span class="mono" data-val="td">22.0 K</span>
              </div>
              <input id="dustpol-td" type="range" min="10" max="50" step="0.5" value="22.0" data-param="td" data-cursor="pointer" />
            </div>

            <div class="dustpol-slider-row">
              <div class="dustpol-slider-head">
                <label for="dustpol-sigmav">${formatMathHtml('Turbulence $\\sigma_v$')}</label>
                <span class="mono" data-val="sigmav">1.15 km s<sup>&minus;1</sup></span>
              </div>
              <input id="dustpol-sigmav" type="range" min="0.25" max="12.0" step="0.01" value="1.15" data-param="sigmav" data-cursor="pointer" />
            </div>

            <div class="dustpol-slider-row">
              <div class="dustpol-slider-head">
                <label for="dustpol-ma">${formatMathHtml('Alfvén Mach $M_A$')}</label>
                <span class="mono" data-val="ma">0.82</span>
              </div>
              <input id="dustpol-ma" type="range" min="0.20" max="2.40" step="0.01" value="0.82" data-param="ma" data-cursor="pointer" />
            </div>

            <div class="dustpol-slider-row">
              <div class="dustpol-slider-head">
                <label for="dustpol-inc">${formatMathHtml('Inclination $\\gamma_{\\rm tilt}$')}</label>
                <span class="mono" data-val="inc">72&deg;</span>
              </div>
              <input id="dustpol-inc" type="range" min="15" max="90" step="1" value="72" data-param="inc" data-cursor="pointer" />
            </div>

            <div class="dustpol-section-head">Overlays</div>
            <div class="dustpol-toggles">
              <label class="dustpol-check" data-cursor="pointer">
                <input type="checkbox" data-toggle="drapery" checked />
                <span>Planck LIC Drapery Texture</span>
              </label>
              <label class="dustpol-check" data-cursor="pointer">
                <input type="checkbox" data-toggle="vectors" checked />
                <span>${formatMathHtml('$B_{\\rm POS}$ Half-Vector Whiskers ($\\chi + \\pi/2$)')}</span>
              </label>
              <label class="dustpol-check" data-cursor="pointer">
                <input type="checkbox" data-toggle="contours" checked />
                <span>${formatMathHtml('Column-Density $N_H$ Contours')}</span>
              </label>
              <label class="dustpol-check" data-cursor="pointer">
                <input type="checkbox" data-toggle="benchmarks" checked />
                <span>Planck / ALMA / HAWC+ / Crutcher+12 Overlays</span>
              </label>
            </div>

            <div class="dustpol-physics-note" data-slot="source-note">
              ${formatMathHtml('$Q = \\int p_{\\rm eff} j_\\nu \\cos(2\\psi)\\sin^2\\gamma\\,dl$, $B_{\\rm ST21} = \\sqrt{2\\pi\\rho}\\,\\sigma_v / \\sqrt{\\delta\\phi}$')}
            </div>
          </aside>

          <main class="dustpol-main">
            <div class="dustpol-kpi-strip" data-slot="kpi-strip"></div>

            <!-- Tab 1: Stokes I/Q/U & B_POS Drapery Map -->
            <section id="dustpol-pane-stokes" class="dustpol-tab-pane active" role="tabpanel" aria-labelledby="dustpol-tab-stokes" data-pane="stokes">
              <div class="dustpol-stokes-grid">
                <div class="dustpol-panel-card dustpol-main-map-card">
                  <div class="dustpol-panel-head">
                    <span class="dustpol-card-title">${formatMathHtml('Thermal Dust Stokes Map & $B_{\\rm POS}$ Drapery')}</span>
                    <span class="dustpol-readout mono" data-slot="hover-readout">${formatMathHtml('Hover map to inspect $(I, Q, U, p, \\theta_B, N_H, B_{\\rm LOS})$')}</span>
                  </div>
                  <div class="dustpol-canvas-wrap dustpol-map-main-wrap">
                    <canvas role="img" class="dustpol-canvas" data-canvas="main-map" data-cursor="crosshair" aria-label="Dust Polarization diagnostic 2D spatial map plot"></canvas>
                  </div>
                </div>
                <div class="dustpol-qu-col">
                  <div class="dustpol-panel-card">
                    <div class="dustpol-panel-head">
                      <span class="dustpol-card-title">${formatMathHtml('Stokes $Q$ (MJy sr$^{-1}$)')}</span>
                      <span class="dustpol-sub-badge mono" data-slot="q-badge"></span>
                    </div>
                    <div class="dustpol-canvas-wrap dustpol-map-sub-wrap">
                      <canvas role="img" class="dustpol-canvas" data-canvas="stokes-q" data-cursor="crosshair" aria-label="Dust Polarization stokes q plot"></canvas>
                    </div>
                  </div>
                  <div class="dustpol-panel-card">
                    <div class="dustpol-panel-head">
                      <span class="dustpol-card-title">${formatMathHtml('Stokes $U$ (MJy sr$^{-1}$)')}</span>
                      <span class="dustpol-sub-badge mono" data-slot="u-badge"></span>
                    </div>
                    <div class="dustpol-canvas-wrap dustpol-map-sub-wrap">
                      <canvas role="img" class="dustpol-canvas" data-canvas="stokes-u" data-cursor="crosshair" aria-label="Dust Polarization stokes u plot"></canvas>
                    </div>
                  </div>
                </div>
              </div>
            </section>

            <!-- Tab 2: HRO xi(N_H) & RAT Depolarization p(N_H) -->
            <section id="dustpol-pane-hro_rat" class="dustpol-tab-pane" role="tabpanel" aria-labelledby="dustpol-tab-hro_rat" data-pane="hro_rat" hidden>
              <div class="dustpol-grid-2">
                <div class="dustpol-panel-card">
                  <div class="dustpol-panel-head">
                    <span class="dustpol-card-title">${formatMathHtml('Histogram of Relative Orientations $\\xi(N_H)$ (Soler+13 / Planck XXXV)')}</span>
                  </div>
                  <div class="dustpol-canvas-wrap dustpol-plot-med-wrap">
                    <canvas role="img" class="dustpol-canvas" data-canvas="hro-xi" data-cursor="crosshair" aria-label="Dust Polarization hro xi plot"></canvas>
                  </div>
                </div>
                <div class="dustpol-panel-card">
                  <div class="dustpol-panel-head">
                    <span class="dustpol-card-title">${formatMathHtml('RAT Depolarization $p(N_H) \\propto N_H^{-\\alpha_p}$ & Field Tangling')}</span>
                  </div>
                  <div class="dustpol-canvas-wrap dustpol-plot-med-wrap">
                    <canvas role="img" class="dustpol-canvas" data-canvas="rat-depol" data-cursor="crosshair" aria-label="Dust Polarization rat depol plot"></canvas>
                  </div>
                </div>
              </div>
              <div class="dustpol-panel-card">
                <div class="dustpol-panel-head">
                  <span class="dustpol-card-title">${formatMathHtml('Relative Orientation PDF $P(\\phi)$: Diffuse Striations vs. Dense Filament')}</span>
                </div>
                <div class="dustpol-canvas-wrap dustpol-plot-short-wrap">
                  <canvas role="img" class="dustpol-canvas" data-canvas="hro-hist" data-cursor="crosshair" aria-label="Dust Polarization hro histogram plot"></canvas>
                </div>
              </div>
            </section>

            <!-- Tab 3: DCF vs ST21 vs True B-Field Diagnostics -->
            <section id="dustpol-pane-dcf_st21" class="dustpol-tab-pane" role="tabpanel" aria-labelledby="dustpol-tab-dcf_st21" data-pane="dcf_st21" hidden>
              <div class="dustpol-grid-2">
                <div class="dustpol-panel-card">
                  <div class="dustpol-panel-head">
                    <span class="dustpol-card-title">${formatMathHtml('Magnetic Field Strength: $B_{\\rm DCF}$ vs. $B_{\\rm ST21}$ vs. True $|B_{\\rm 3D}|$')}</span>
                  </div>
                  <div class="dustpol-canvas-wrap dustpol-plot-med-wrap">
                    <canvas role="img" class="dustpol-canvas" data-canvas="dcf-comp" data-cursor="crosshair" aria-label="Dust Polarization dcf comp plot"></canvas>
                  </div>
                </div>
                <div class="dustpol-panel-card">
                  <div class="dustpol-panel-head">
                    <span class="dustpol-card-title">${formatMathHtml('Estimator Accuracy Ratio $B_{\\rm est} / |B_{\\rm true}|$ vs. Density Shell')}</span>
                  </div>
                  <div class="dustpol-canvas-wrap dustpol-plot-med-wrap">
                    <canvas role="img" class="dustpol-canvas" data-canvas="dcf-ratio" data-cursor="crosshair" aria-label="Dust Polarization dcf ratio plot"></canvas>
                  </div>
                </div>
              </div>
              <div class="dustpol-table-wrap">
                <table class="dustpol-table" aria-label="DCF and ST21 density shell comparison">
                  <thead>
                    <tr>
                      <th>Density Shell</th>
                      <th>${formatMathHtml('$\\log_{10} n_H$')}</th>
                      <th>${formatMathHtml('$\\delta\\phi$ (deg)')}</th>
                      <th>${formatMathHtml('$B_{\\rm DCF}$ ($\\mu$G)')}</th>
                      <th>${formatMathHtml('$B_{\\rm ST21}$ ($\\mu$G)')}</th>
                      <th>${formatMathHtml('$|B_{\\rm true}|$ ($\\mu$G)')}</th>
                      <th>${formatMathHtml('$B_{\\rm DCF}/B_{\\rm true}$')}</th>
                      <th>${formatMathHtml('$B_{\\rm ST21}/B_{\\rm true}$')}</th>
                      <th>${formatMathHtml('$\\mu_\\Phi / \\mu_{\\rm crit}$')}</th>
                    </tr>
                  </thead>
                  <tbody data-slot="dcf-table-body"></tbody>
                </table>
              </div>
            </section>

            <!-- Tab 4: Zeeman B_LOS - n_H Crutcher+12 Plane -->
            <section id="dustpol-pane-zeeman" class="dustpol-tab-pane" role="tabpanel" aria-labelledby="dustpol-tab-zeeman" data-pane="zeeman" hidden>
              <div class="dustpol-panel-card">
                <div class="dustpol-panel-head">
                  <span class="dustpol-card-title">${formatMathHtml('Zeeman $|B_{\\rm LOS}|$ vs. $n_H$ Crutcher (2012) Scaling ($B_{\\max} \\propto n_H^{0.65}$ above $n_0 = 300\\,\\mathrm{cm}^{-3}$)')}</span>
                </div>
                <div class="dustpol-canvas-wrap dustpol-plot-zeeman-wrap">
                  <canvas role="img" class="dustpol-canvas" data-canvas="zeeman-plane" data-cursor="crosshair" aria-label="Dust Polarization zeeman plane plot"></canvas>
                </div>
              </div>
              <div class="dustpol-table-wrap">
                <table class="dustpol-table" aria-label="Observatory polarimetric benchmarks">
                  <thead>
                    <tr>
                      <th>Object</th>
                      <th>Observatory</th>
                      <th>Band</th>
                      <th>${formatMathHtml('$\\log_{10} N_H$')}</th>
                      <th>${formatMathHtml('$p$ (%)')}</th>
                      <th>${formatMathHtml('$B_{\\rm POS}$ ($\\mu$G)')}</th>
                      <th>${formatMathHtml('$\\xi_{\\rm HRO}$')}</th>
                      <th>Reference</th>
                    </tr>
                  </thead>
                  <tbody data-slot="bench-table-body"></tbody>
                </table>
              </div>
            </section>
          </main>
        </div>
      </div>
    `;

    this.statusEl = this.el.querySelector('[data-slot="status"]')!;
    this.presetSelect = this.el.querySelector('[data-slot="preset-select"]')!;
    this.bandSelect = this.el.querySelector('[data-slot="band-select"]')!;
    this.axisSelect = this.el.querySelector('[data-slot="axis-select"]')!;
    this.layerSelect = this.el.querySelector('[data-slot="layer-select"]')!;
    this.kpiStripEl = this.el.querySelector('[data-slot="kpi-strip"]')!;
    this.hoverReadoutEl = this.el.querySelector('[data-slot="hover-readout"]')!;
    this.dcfTableBodyEl = this.el.querySelector('[data-slot="dcf-table-body"]')!;
    this.benchTableBodyEl = this.el.querySelector('[data-slot="bench-table-body"]')!;

    this.mainMapCanvas = this.el.querySelector('[data-canvas="main-map"]')!;
    this.stokesQCanvas = this.el.querySelector('[data-canvas="stokes-q"]')!;
    this.stokesUCanvas = this.el.querySelector('[data-canvas="stokes-u"]')!;
    this.hroXiCanvas = this.el.querySelector('[data-canvas="hro-xi"]')!;
    this.ratDepolCanvas = this.el.querySelector('[data-canvas="rat-depol"]')!;
    this.hroHistCanvas = this.el.querySelector('[data-canvas="hro-hist"]')!;
    this.dcfCompCanvas = this.el.querySelector('[data-canvas="dcf-comp"]')!;
    this.dcfRatioCanvas = this.el.querySelector('[data-canvas="dcf-ratio"]')!;
    this.zeemanPlaneCanvas = this.el.querySelector('[data-canvas="zeeman-plane"]')!;
  }

  private bindEvents(): void {
    this.el.addEventListener('click', (e) => {
      if (this.destroyed) return;
      if (e.target === this.el) {
        this.close();
        return;
      }
      const targetEl = e.target instanceof Element ? e.target : null;
      const btn = targetEl?.closest<HTMLElement>('[data-action], [data-tab]') ?? null;
      if (!btn) return;
      const action = btn.dataset.action;
      const tab = btn.dataset.tab as DustPolTabId | undefined;
      if (action === 'close') {
        this.close();
      } else if (action === 'export-csv') {
        void this.handleExport('csv');
      } else if (action === 'export-latex') {
        void this.handleExport('latex');
      } else if (action === 'export-bibtex') {
        void this.handleExport('bibtex');
      } else if (tab && VALID_DUST_POL_TABS.has(tab)) {
        uisfx.play('select');
        this.activeTab = tab;
        this.syncTabButtons();
        this.scheduleRedraw();
      }
    });

    this.presetSelect?.addEventListener('change', () => {
      if (this.destroyed) return;
      const next = this.presetSelect.value as DustPolPresetId;
      if (!Object.prototype.hasOwnProperty.call(PRESET_DEFAULTS, next)) {
        this.presetSelect.value = this.preset;
        return;
      }
      this.preset = next;
      const def = PRESET_DEFAULTS[next];
      this.band = def.band;
      this.p0Intrinsic = def.p0;
      this.alphaRat = def.alphaRat;
      this.tDustK = def.tDust;
      this.sigmaVKms = def.sigmaV;
      this.alfvenMach = def.alfvenMach;
      this.inclinationDeg = def.inclination;
      this.syncControlsFromState();
      uisfx.play('select');
      this.scheduleFetch();
    });

    this.bandSelect?.addEventListener('change', () => {
      if (this.destroyed) return;
      const next = this.bandSelect.value as DustPolBandId;
      if (!VALID_DUST_POL_BANDS.has(next)) {
        this.bandSelect.value = this.band;
        return;
      }
      this.band = next;
      uisfx.play('select');
      this.scheduleFetch();
    });

    this.axisSelect?.addEventListener('change', () => {
      if (this.destroyed) return;
      const next = this.axisSelect.value as DustPolAxisId;
      if (!VALID_DUST_POL_AXES.has(next)) {
        this.axisSelect.value = this.axis;
        return;
      }
      this.axis = next;
      uisfx.play('select');
      this.scheduleFetch();
    });

    this.layerSelect?.addEventListener('change', () => {
      if (this.destroyed) return;
      const next = this.layerSelect.value as DustPolMapLayer;
      if (!VALID_DUST_POL_LAYERS.has(next)) {
        this.layerSelect.value = this.mapLayer;
        return;
      }
      this.mapLayer = next;
      uisfx.play('select');
      this.redrawActiveTab();
    });

    this.el.querySelectorAll<HTMLInputElement>('input[data-param]').forEach((inp) => {
      inp.addEventListener('input', () => {
        if (this.destroyed) return;
        const key = inp.dataset.param;
        const val = parseFloat(inp.value);
        if (!Number.isFinite(val)) return;
        if (key === 'p0') this.p0Intrinsic = clampFinite(val, 0.04, 0.25, this.p0Intrinsic);
        else if (key === 'alpha') this.alphaRat = clampFinite(val, 0.0, 1.0, this.alphaRat);
        else if (key === 'td') this.tDustK = clampFinite(val, 10, 50, this.tDustK);
        else if (key === 'sigmav') this.sigmaVKms = clampFinite(val, 0.25, 12.0, this.sigmaVKms);
        else if (key === 'ma') this.alfvenMach = clampFinite(val, 0.2, 2.4, this.alfvenMach);
        else if (key === 'inc') this.inclinationDeg = clampFinite(val, 15, 90, this.inclinationDeg);
        else return;
        this.syncSliderLabels();
        this.scheduleFetch();
      });
    });

    this.el.querySelectorAll<HTMLInputElement>('input[data-toggle]').forEach((chk) => {
      chk.addEventListener('change', () => {
        if (this.destroyed) return;
        const key = chk.dataset.toggle;
        if (key === 'drapery') this.showDrapery = chk.checked;
        else if (key === 'vectors') this.showVectors = chk.checked;
        else if (key === 'contours') this.showContours = chk.checked;
        else if (key === 'benchmarks') this.showBenchmarks = chk.checked;
        this.redrawActiveTab();
      });
    });

    // Interactive pixel hover inspection on main Stokes/drapery map
    this.mainMapCanvas?.addEventListener('mousemove', (e) => {
      if (this.destroyed || !this.synthData) return;
      const n = Math.min(2048, Math.floor(this.synthData.map_size));
      if (!Number.isFinite(n) || n <= 0) return;
      const rect = this.mainMapCanvas.getBoundingClientRect();
      if (!Number.isFinite(rect.width) || !Number.isFinite(rect.height)) return;
      const px = e.clientX - rect.left;
      const py = e.clientY - rect.top;
      const padL = 52;
      const padR = 72;
      const padT = 18;
      const padB = 34;
      const plotW = rect.width - padL - padR;
      const plotH = rect.height - padT - padB;
      const side = Math.min(plotW, plotH);
      if (!Number.isFinite(side) || side <= 0) return;
      const ox = padL + (plotW - side) * 0.5;
      const oy = padT + (plotH - side) * 0.5;
      const u = (px - ox) / side;
      const v = 1 - (py - oy) / side;
      if (Number.isFinite(u) && Number.isFinite(v) && u >= 0 && u <= 1 && v >= 0 && v <= 1) {
        const ix = Math.min(n - 1, Math.max(0, Math.floor(u * n)));
        const iy = Math.min(n - 1, Math.max(0, Math.floor(v * n)));
        this.hoverPixel = { ix, iy };
        this.updateHoverReadout();
      } else if (this.hoverPixel) {
        this.hoverPixel = null;
        this.updateHoverReadout();
      }
    });

    this.mainMapCanvas?.addEventListener('mouseleave', () => {
      if (this.destroyed) return;
      if (this.hoverPixel) {
        this.hoverPixel = null;
        this.updateHoverReadout();
      }
    });

    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => {
        if (!this.destroyed && this.openFlag) this.redrawActiveTab();
      });
      this._roTargetEl = this.el;
    }
  }

  private syncControlsFromState(): void {
    if (this.bandSelect) this.bandSelect.value = this.band;
    const setInp = (param: string, val: number) => {
      const el = this.el.querySelector<HTMLInputElement>(`input[data-param="${param}"]`);
      if (el) el.value = String(val);
    };
    setInp('p0', this.p0Intrinsic);
    setInp('alpha', this.alphaRat);
    setInp('td', this.tDustK);
    setInp('sigmav', this.sigmaVKms);
    setInp('ma', this.alfvenMach);
    setInp('inc', this.inclinationDeg);
    this.syncSliderLabels();
  }

  private syncSliderLabels(): void {
    const setHtml = (slot: string, html: string) => {
      const el = this.el.querySelector(`[data-val="${slot}"]`);
      if (el) el.innerHTML = html;
    };
    setHtml('p0', `${safeFixed(this.p0Intrinsic * 100, 1)}%`);
    setHtml('alpha', safeFixed(this.alphaRat, 2));
    setHtml('td', `${safeFixed(this.tDustK, 1)} K`);
    setHtml('sigmav', `${safeFixed(this.sigmaVKms, 2)} km s<sup>&minus;1</sup>`);
    setHtml('ma', safeFixed(this.alfvenMach, 2));
    setHtml('inc', `${Number.isFinite(this.inclinationDeg) ? Math.round(this.inclinationDeg) : '\u2014'}&deg;`);
  }

  private syncTabButtons(): void {
    const tabs = Array.from(this.el.querySelectorAll<HTMLButtonElement>('[data-tab]'));
    syncRovingTablistState(tabs, (btn) => btn.dataset.tab === this.activeTab);
    this.el.querySelectorAll<HTMLElement>('[data-pane]').forEach((pane) => {
      const active = pane.dataset.pane === this.activeTab;
      pane.classList.toggle('active', active);
      pane.hidden = !active;
    });
  }

  private buildRequestPayload() {
    return {
      preset: Object.prototype.hasOwnProperty.call(PRESET_DEFAULTS, this.preset) ? this.preset : 'orion_a_alma',
      band: VALID_DUST_POL_BANDS.has(this.band) ? this.band : 'alma_band7',
      axis: VALID_DUST_POL_AXES.has(this.axis) ? this.axis : 'z',
      map_size: 80,
      los_steps: 24,
      p0_intrinsic: clampFinite(this.p0Intrinsic, 0.04, 0.25, 0.15),
      alpha_rat: clampFinite(this.alphaRat, 0.0, 1.0, 0.52),
      t_dust_k: clampFinite(this.tDustK, 10, 50, 22.0),
      sigma_v_kms: clampFinite(this.sigmaVKms, 0.25, 12.0, 1.15),
      alfven_mach: clampFinite(this.alfvenMach, 0.2, 2.4, 0.82),
      inclination_deg: clampFinite(this.inclinationDeg, 15, 90, 72),
    };
  }

  private scheduleFetch(): void {
    if (this.destroyed) return;
    if (this.fetchTimer !== null) {
      window.clearTimeout(this.fetchTimer);
    }
    this.fetchTimer = window.setTimeout(() => {
      this.fetchTimer = null;
      if (!this.destroyed) void this.refreshAll(false);
    }, 110);
  }

  private renderColdSkeletons(): void {
    if (this.kpiStripEl) {
      this.kpiStripEl.innerHTML = `<div style="grid-column:1 / -1">${renderSkeletonCardStack({
        label: 'Synthesizing dust polarization and magnetic field metrics',
        cards: [{ titleWidth: 44, lineWidths: [78, 56], compact: true }],
      })}</div>`;
    }
    if (this.dcfTableBodyEl) {
      this.dcfTableBodyEl.innerHTML = `<tr><td colspan="9">${renderSkeletonLines({
        label: 'Loading DCF and ST21 density shell comparison',
        widths: [86, 70, 78],
        compact: true,
      })}</td></tr>`;
    }
    if (!this.benchmarks && this.benchTableBodyEl) {
      this.benchTableBodyEl.innerHTML = `<tr><td colspan="8">${renderSkeletonLines({
        label: 'Loading observatory polarimetric benchmarks',
        widths: [84, 68, 76],
        compact: true,
      })}</td></tr>`;
    }
  }

  private clearColdSkeletonsOnError(): void {
    if (this.kpiStripEl) this.kpiStripEl.innerHTML = '';
    if (this.dcfTableBodyEl) this.dcfTableBodyEl.innerHTML = '';
    if (!this.benchmarks && this.benchTableBodyEl) this.benchTableBodyEl.innerHTML = '';
  }

  private async refreshAll(loadBenchmarks: boolean): Promise<void> {
    if (this.destroyed) return;
    this.pendingRefresh = false;
    this.refreshAbortController?.abort();
    const controller = new AbortController();
    this.refreshAbortController = controller;
    const seq = ++this.reqSeq;
    if (!this.synthData || !this.hroDcfData) {
      this.renderColdSkeletons();
    }
    if (this.statusEl) this.statusEl.textContent = 'Synthesizing Stokes & HRO...';
    const payload = JSON.stringify(this.buildRequestPayload());

    try {
      const analyzeJob = fetch(`${API_BASE}/api/dust-pol/analyze`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: payload,
        signal: controller.signal,
      });
      const needBenchmarks = loadBenchmarks || !this.benchmarks;
      const jobs: Promise<Response>[] = [analyzeJob];
      if (needBenchmarks) {
        jobs.push(fetch(`${API_BASE}/api/dust-pol/benchmarks`, { signal: controller.signal }));
      }

      const settled = await Promise.allSettled(jobs);
      if (this.destroyed || controller.signal.aborted || seq !== this.reqSeq) return;

      let benchmarksFailed = false;
      if (needBenchmarks) {
        const bmRes = settled[1];
        if (bmRes?.status === 'fulfilled' && bmRes.value.ok) {
          try {
            const bmJson: unknown = await bmRes.value.json();
            if (this.destroyed || controller.signal.aborted || seq !== this.reqSeq) return;
            if (isValidBenchmarksBundle(bmJson)) {
              this.benchmarks = bmJson;
            } else {
              benchmarksFailed = true;
            }
          } catch {
            benchmarksFailed = true;
          }
        } else {
          benchmarksFailed = true;
        }
      }

      const analyzeSettled = settled[0];
      if (!analyzeSettled || analyzeSettled.status !== 'fulfilled') {
        throw analyzeSettled?.status === 'rejected' ? analyzeSettled.reason : new Error('Request failed');
      }
      if (!analyzeSettled.value.ok) {
        throw new Error(await readApiErrorMessage(analyzeSettled.value));
      }

      const parsed: unknown = await analyzeSettled.value.json();
      if (this.destroyed || controller.signal.aborted || seq !== this.reqSeq) return;
      if (
        !isRecord(parsed) ||
        !isValidSynthResult(parsed.synth) ||
        !isValidHroDcfResult(parsed.hro_dcf)
      ) {
        throw new Error('Invalid dust polarization response payload');
      }
      const synth = parsed.synth;
      const hroDcf = parsed.hro_dcf;

      this.synthData = synth;
      this.hroDcfData = hroDcf;
      setLabRefusal(this.el, '.dustpol-main', null);
      const synthMapN = Math.min(2048, Math.floor(synth.map_size));
      if (
        this.hoverPixel &&
        (this.hoverPixel.ix < 0 || this.hoverPixel.ix >= synthMapN || this.hoverPixel.iy < 0 || this.hoverPixel.iy >= synthMapN)
      ) {
        this.hoverPixel = null;
      }

      const hasSynthMs = Number.isFinite(synth.elapsed_ms);
      const hasHroMs = Number.isFinite(hroDcf.elapsed_ms);
      const totalMsStr =
        hasSynthMs || hasHroMs
          ? `${((hasSynthMs ? synth.elapsed_ms : 0) + (hasHroMs ? hroDcf.elapsed_ms : 0)).toFixed(0)} ms`
          : '— ms';
      const bandShort =
        typeof synth.band_label === 'string' && synth.band_label.length > 0
          ? synth.band_label.split('(')[0].trim()
          : this.band;
      if (this.statusEl) {
        this.statusEl.textContent = `${bandShort}\u2003${synth.map_size}x${synth.map_size}\u2003${totalMsStr}`;
      }

      const noteEl = this.el.querySelector('[data-slot="source-note"]');
      if (noteEl) {
        noteEl.textContent = typeof synth.source_note === 'string' ? synth.source_note : '';
      }

      this.renderKpis();
      this.renderTables();
      if (benchmarksFailed && !this.benchmarks && this.benchTableBodyEl) {
        this.benchTableBodyEl.innerHTML = '<tr><td colspan="8">Polarimetric benchmarks unavailable.</td></tr>';
      }
      this.updateHoverReadout();
      this.redrawActiveTab();
    } catch (err) {
      if (this.destroyed || controller.signal.aborted || seq !== this.reqSeq || isAbortError(err)) return;
      const msg = err instanceof Error ? err.message : String(err);
      if (!this.synthData || !this.hroDcfData) {
        this.clearColdSkeletonsOnError();
      }
      if (this.benchmarks) {
        this.renderTables();
      } else if (this.benchTableBodyEl) {
        this.benchTableBodyEl.innerHTML = '<tr><td colspan="8">Polarimetric benchmarks unavailable.</td></tr>';
      }
      this.synthData = null;
      this.hroDcfData = null;
      setLabRefusal(this.el, '.dustpol-main', msg);
      if (this.statusEl) this.statusEl.textContent = `Error: ${msg}`;
      this.opts.onNotify?.('Dust Polarization API error', msg);
    } finally {
      if (this.refreshAbortController === controller) {
        this.refreshAbortController = null;
      }
    }
  }

  private async handleExport(format: 'csv' | 'latex' | 'bibtex'): Promise<void> {
    if (this.destroyed) return;
    this.exportAbortController?.abort();
    const controller = new AbortController();
    this.exportAbortController = controller;
    try {
      const resp = await fetch(`${API_BASE}/api/dust-pol/export`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          format,
          params: this.buildRequestPayload(),
        }),
        signal: controller.signal,
      });
      if (this.destroyed || controller.signal.aborted) return;
      if (!resp.ok) throw new Error(await readApiErrorMessage(resp));
      const data: unknown = await resp.json();
      if (this.destroyed || controller.signal.aborted) return;
      if (
        !isRecord(data) ||
        typeof data.filename !== 'string' ||
        data.filename.trim().length === 0 ||
        typeof data.content !== 'string'
      ) {
        throw new Error('Invalid export response payload');
      }
      const mime =
        format === 'csv'
          ? 'text/csv;charset=utf-8'
          : 'text/plain;charset=utf-8';
      downloadTextFile(data.content, data.filename, mime);
      uisfx.play('select');
      this.opts.onNotify?.(`Exported ${data.filename}`, `Format: ${format.toUpperCase()}`);
    } catch (err) {
      if (this.destroyed || controller.signal.aborted || isAbortError(err)) return;
      const msg = err instanceof Error ? err.message : String(err);
      this.opts.onNotify?.('Export failed', msg);
    } finally {
      if (this.exportAbortController === controller) {
        this.exportAbortController = null;
      }
    }
  }

  private renderKpis(): void {
    const s = this.synthData;
    const h = this.hroDcfData;
    if (!s || !h || !this.kpiStripEl) return;

    const kpis: Array<{ label: string; value: string; sub: string; tone?: string }> = [
      {
        label: formatMathHtml('Median Pol. $p$'),
        value: `${safeFixed(s.pol_frac_median_pct, 2)}%`,
        sub: formatMathHtml(`Max ${safeFixed(s.pol_frac_max_pct, 1)}%\u2003$\\alpha_{\\rm fit} = ${safeFixed(h.fitted_alpha_rat, 2)}$`),
        tone: 'gold',
      },
      {
        label: formatMathHtml('HRO $\\xi$ Transition'),
        value: formatMathHtml(`$10^{${safeFixed(h.transition_log10_nh, 2)}}$ cm$^{-2}$`),
        sub: formatMathHtml(`Low $N_H$: ${safeSignedFixed(h.xi_low_nh, 2)}\u2003High $N_H$: ${safeSignedFixed(h.xi_high_nh, 2)}`),
        tone:
          Number.isFinite(h.xi_low_nh) && Number.isFinite(h.xi_high_nh) && h.xi_low_nh > h.xi_high_nh
            ? 'emerald'
            : 'cyan',
      },
      {
        label: formatMathHtml('$B_{\\rm DCF}$ (Classical)'),
        value: `${fmtCompact(h.global_b_dcf_ug, 1)} \u03bcG`,
        sub: formatMathHtml(`$B_{\\rm DCF}/B_{\\rm true} = ${safeFixed(h.global_dcf_ratio, 2)}$ ($\\delta\\phi = ${safeFixed(h.global_delta_phi_deg, 1)}\u00b0$)`),
        tone: 'cyan',
      },
      {
        label: formatMathHtml('$B_{\\rm ST21}$ (Skalidis+21)'),
        value: `${fmtCompact(h.global_b_st21_ug, 1)} \u03bcG`,
        sub: formatMathHtml(`$B_{\\rm ST21}/B_{\\rm true} = ${safeFixed(h.global_st21_ratio, 2)}$\u2003True ${fmtCompact(h.global_b_true_3d_ug, 1)} $\\mu$G`),
        tone: 'emerald',
      },
      {
        label: formatMathHtml('Zeeman $|B_{\\rm LOS}|_{\\max}$'),
        value: `${fmtCompact(s.b_los_abs_max_ug, 1)} \u03bcG`,
        sub: formatMathHtml(`$M_A = ${safeFixed(h.global_alfven_mach, 2)}$\u2003$\\mu_\\Phi/\\mu_{\\rm crit} = ${safeFixed(h.global_mass_to_flux_crit, 2)}$`),
        tone: 'violet',
      },
    ];

    this.kpiStripEl.innerHTML = kpis
      .map(
        (k) => `
        <div class="dustpol-kpi-card dustpol-kpi-${k.tone ?? 'gold'}">
          <div class="dustpol-kpi-label">${k.label}</div>
          <div class="dustpol-kpi-value mono">${k.value}</div>
          <div class="dustpol-kpi-sub">${k.sub}</div>
        </div>
      `,
      )
      .join('');

    const qBadge = this.el.querySelector('[data-slot="q-badge"]');
    const uBadge = this.el.querySelector('[data-slot="u-badge"]');
    if (qBadge) qBadge.textContent = `\u00b1${fmtCompact(s.q_abs_max_mjy_sr, 2)} MJy/sr`;
    if (uBadge) uBadge.textContent = `\u00b1${fmtCompact(s.u_abs_max_mjy_sr, 2)} MJy/sr`;
  }

  private renderTables(): void {
    if (this.hroDcfData && this.dcfTableBodyEl && Array.isArray(this.hroDcfData.dcf_shells)) {
      const rows = this.hroDcfData.dcf_shells
        .map(
          (sh) => `
          <tr>
            <td><strong>${escapeHtml(sh.label)}</strong></td>
            <td class="mono">${safeFixed(sh.log10_nh_cm3, 2)}</td>
            <td class="mono">${safeFixed(sh.delta_phi_deg, 1)}</td>
            <td class="mono">${fmtCompact(sh.b_dcf_ug, 1)}</td>
            <td class="mono">${fmtCompact(sh.b_st21_ug, 1)}</td>
            <td class="mono"><strong>${fmtCompact(sh.b_true_3d_ug, 1)}</strong></td>
            <td class="mono">${safeFixed(sh.dcf_to_true_ratio, 2)}x</td>
            <td class="mono">${safeFixed(sh.st21_to_true_ratio, 2)}x</td>
            <td class="mono">${safeFixed(sh.mass_to_flux_crit, 2)}</td>
          </tr>
        `,
        )
        .join('');
      this.dcfTableBodyEl.innerHTML = rows;
    }

    if (this.benchmarks && this.benchTableBodyEl && Array.isArray(this.benchmarks.polarimetric_benchmarks)) {
      const brows = this.benchmarks.polarimetric_benchmarks
        .map(
          (b) => `
          <tr>
            <td><strong>${escapeHtml(b.object)}</strong></td>
            <td>${escapeHtml(b.observatory)}</td>
            <td class="mono">${escapeHtml(b.band)}</td>
            <td class="mono">${safeFixed(b.log10_nh_cm2, 2)}</td>
            <td class="mono">${safeFixed(b.pol_frac_pct, 1)}%</td>
            <td class="mono">${fmtCompact(b.b_pos_ug, 0)}</td>
            <td class="mono">${safeSignedFixed(b.xi_hro, 2)}</td>
            <td>${escapeHtml(b.citation)}</td>
          </tr>
        `,
        )
        .join('');
      this.benchTableBodyEl.innerHTML = brows;
    }
  }

  private updateHoverReadout(): void {
    const s = this.synthData;
    if (!s || !this.hoverReadoutEl) return;
    const n = Math.min(2048, Math.floor(s.map_size));
    if (!Number.isFinite(n) || n <= 0) return;
    if (this.hoverPixel) {
      const { ix, iy } = this.hoverPixel;
      if (ix < 0 || ix >= n || iy < 0 || iy >= n) {
        this.hoverPixel = null;
      }
    }
    if (!this.hoverPixel) {
      this.hoverReadoutEl.innerHTML = formatMathHtml(
        `${typeof s.band_label === 'string' ? s.band_label : ''}\u2003Box ${safeFixed(s.box_size_pc, 2)} pc\u2003Hover map to inspect pixel`,
      );
      return;
    }
    const { ix, iy } = this.hoverPixel;
    const idx = iy * n + ix;
    const iVal = finiteAt(s.stokes_i_mjy_sr, idx);
    const pRaw = finiteAt(s.pol_frac, idx);
    const pPct = Number.isFinite(pRaw) ? pRaw * 100 : NaN;
    const tb = finiteAt(s.theta_b_deg, idx);
    const lnh = finiteAt(s.log10_nh_cm2, idx);
    const blos = finiteAt(s.b_los_ug, idx);
    const blosStr = Number.isFinite(blos) ? `${blos >= 0 ? '+' : ''}${fmtCompact(blos, 1)}` : '--';
    this.hoverReadoutEl.innerHTML = formatMathHtml(
      `$I=${fmtCompact(iVal, 1)}$\u2003$p=${safeFixed(pPct, 1)}\\%$\u2003$\\theta_B=${safeFixed(tb, 0)}^\\circ$\u2003$\\log N_H=${safeFixed(lnh, 2)}$\u2003$B_{\\rm LOS}=${blosStr}\\,\\mu$G`,
    );
  }

  private redrawActiveTab(): void {
    if (this.destroyed || !this.openFlag) return;
    if (this.activeTab === 'stokes') {
      this.drawMainStokesMap();
      this.drawMiniStokesCanvas(this.stokesQCanvas, 'Q');
      this.drawMiniStokesCanvas(this.stokesUCanvas, 'U');
    } else if (this.activeTab === 'hro_rat') {
      this.drawHroXiPlot();
      this.drawRatDepolPlot();
      this.drawHroAngleHist();
    } else if (this.activeTab === 'dcf_st21') {
      this.drawDcfComparisonPlot();
      this.drawDcfRatioPlot();
    } else if (this.activeTab === 'zeeman') {
      this.drawZeemanCrutcherPlane();
    }
  }

  // -------------------------------------------------------------------------
  // Tab 1: Stokes I / Q / U & Planck LIC Drapery Map
  // -------------------------------------------------------------------------

  private drawMainStokesMap(): void {
    const setup = setupHiDpiCanvas(this.mainMapCanvas);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const th = getPlotTheme();
    const s = this.synthData;

    ctx.fillStyle = th.bg;
    ctx.fillRect(0, 0, w, h);
    if (!s || !Number.isFinite(s.map_size)) return;

    const n = Math.min(2048, Math.floor(s.map_size));
    if (n <= 0) return;
    const padL = 52;
    const padR = 72;
    const padT = 18;
    const padB = 34;
    const plotW = Math.max(80, w - padL - padR);
    const plotH = Math.max(80, h - padT - padB);
    const side = Math.min(plotW, plotH);
    const ox = padL + (plotW - side) * 0.5;
    const oy = padT + (plotH - side) * 0.5;

    const cvd = store.get().colorblindSafe;
    const divCmap = th.isLight ? CMAP_DIVERGING_LIGHT : CMAP_DIVERGING_DARK;
    const seqCmap = cvd ? CMAP_CIVIDIS : CMAP_INFERNO;

    let minVal = 0;
    let maxVal = 1;
    let isDiverging = false;
    let cbLabel = 'log10 I_nu [MJy/sr]';
    const layerVals = new Float64Array(n * n);

    if (this.mapLayer === 'stokes_i') {
      const iMax = Number.isFinite(s.i_max_mjy_sr) ? s.i_max_mjy_sr : 1;
      const iMinPos = Number.isFinite(s.i_min_pos_mjy_sr) ? s.i_min_pos_mjy_sr : iMax * 1e-4;
      const lo = Math.log10(Math.max(iMinPos, iMax * 1e-4, 1e-6));
      const hi = Math.log10(Math.max(iMax, 1e-5));
      minVal = lo;
      maxVal = hi;
      cbLabel = 'log₁₀ I_ν [MJy sr⁻¹]';
      for (let i = 0; i < n * n; i++) {
        layerVals[i] = Math.log10(Math.max(finiteAt(s.stokes_i_mjy_sr, i, 0), Math.pow(10, lo)));
      }
    } else if (this.mapLayer === 'nh_col') {
      minVal = Number.isFinite(s.log10_nh_min) ? s.log10_nh_min : 20;
      maxVal = Number.isFinite(s.log10_nh_max) ? s.log10_nh_max : 23;
      cbLabel = 'log₁₀ N_H [cm⁻²]';
      for (let i = 0; i < n * n; i++) layerVals[i] = finiteAt(s.log10_nh_cm2, i, minVal);
    } else if (this.mapLayer === 'pol_frac') {
      minVal = 0;
      maxVal = Math.max(5, Number.isFinite(s.pol_frac_max_pct) ? s.pol_frac_max_pct : 5);
      cbLabel = 'p [%]';
      for (let i = 0; i < n * n; i++) layerVals[i] = finiteAt(s.pol_frac, i, 0) * 100;
    } else if (this.mapLayer === 'stokes_q') {
      isDiverging = true;
      const m = Math.max(Number.isFinite(s.q_abs_max_mjy_sr) ? s.q_abs_max_mjy_sr : 1e-4, 1e-4);
      minVal = -m;
      maxVal = m;
      cbLabel = 'Stokes Q [MJy sr⁻¹]';
      for (let i = 0; i < n * n; i++) layerVals[i] = finiteAt(s.stokes_q_mjy_sr, i, 0);
    } else if (this.mapLayer === 'stokes_u') {
      isDiverging = true;
      const m = Math.max(Number.isFinite(s.u_abs_max_mjy_sr) ? s.u_abs_max_mjy_sr : 1e-4, 1e-4);
      minVal = -m;
      maxVal = m;
      cbLabel = 'Stokes U [MJy sr⁻¹]';
      for (let i = 0; i < n * n; i++) layerVals[i] = finiteAt(s.stokes_u_mjy_sr, i, 0);
    } else {
      isDiverging = true;
      const m = Math.max(Number.isFinite(s.b_los_abs_max_ug) ? s.b_los_abs_max_ug : 1, 1);
      minVal = -m;
      maxVal = m;
      cbLabel = 'B_LOS [μG]';
      for (let i = 0; i < n * n; i++) layerVals[i] = finiteAt(s.b_los_ug, i, 0);
    }

    const span = Math.max(maxVal - minVal, 1e-9);
    const off = document.createElement('canvas');
    off.width = n;
    off.height = n;
    const octx = off.getContext('2d');
    if (octx) {
      const img = octx.createImageData(n, n);
      const data = img.data;
      const cmap = isDiverging ? divCmap : seqCmap;
      for (let iy = 0; iy < n; iy++) {
        const flipY = n - 1 - iy;
        for (let ix = 0; ix < n; ix++) {
          const srcIdx = iy * n + ix;
          const t = (layerVals[srcIdx] - minVal) / span;
          let [r, g, b] = sampleRgb(cmap, t);
          if (this.showDrapery) {
            const lic = finiteAt(s.lic_drapery, srcIdx, 0.5);
            const mod = 0.72 + 0.54 * lic;
            r = Math.min(255, Math.round(r * mod));
            g = Math.min(255, Math.round(g * mod));
            b = Math.min(255, Math.round(b * mod));
          }
          const dst = (flipY * n + ix) * 4;
          data[dst] = r;
          data[dst + 1] = g;
          data[dst + 2] = b;
          data[dst + 3] = 255;
        }
      }
      octx.putImageData(img, 0, 0);
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(off, ox, oy, side, side);
    }

    // Column-density contours (marching squares with linear edge interpolation)
    if (this.showContours && n >= 2 && Number.isFinite(s.log10_nh_min) && Number.isFinite(s.log10_nh_max)) {
      const nhSpan = Math.max(s.log10_nh_max - s.log10_nh_min, 0.2);
      const levels = [0.35, 0.58, 0.78].map((f) => s.log10_nh_min + f * nhSpan);
      ctx.save();
      ctx.strokeStyle = th.isLight ? 'rgba(15, 20, 30, 0.36)' : 'rgba(255, 255, 255, 0.32)';
      ctx.lineWidth = 0.9;
      const cellPx = side / n;
      const interp = (va: number, vb: number, lvl: number) => {
        const d = vb - va;
        if (Math.abs(d) < 1e-12) return 0.5;
        return Math.min(1, Math.max(0, (lvl - va) / d));
      };
      for (const lvl of levels) {
        ctx.beginPath();
        for (let iy = 0; iy < n - 1; iy++) {
          const y0 = oy + side - (iy + 0.5) * cellPx;
          const y1 = y0 - cellPx;
          for (let ix = 0; ix < n - 1; ix++) {
            const x0 = ox + (ix + 0.5) * cellPx;
            const x1 = x0 + cellPx;
            const v00 = finiteAt(s.log10_nh_cm2, iy * n + ix);
            const v10 = finiteAt(s.log10_nh_cm2, iy * n + ix + 1);
            const v11 = finiteAt(s.log10_nh_cm2, (iy + 1) * n + ix + 1);
            const v01 = finiteAt(s.log10_nh_cm2, (iy + 1) * n + ix);
            if (!Number.isFinite(v00) || !Number.isFinite(v10) || !Number.isFinite(v11) || !Number.isFinite(v01)) {
              continue;
            }
            const mask =
              (v00 >= lvl ? 1 : 0) |
              (v10 >= lvl ? 2 : 0) |
              (v11 >= lvl ? 4 : 0) |
              (v01 >= lvl ? 8 : 0);
            if (mask === 0 || mask === 15) continue;

            const edgePt = (edge: number): [number, number] => {
              if (edge === 0) return [x0 + interp(v00, v10, lvl) * cellPx, y0];
              if (edge === 1) return [x1, y0 - interp(v10, v11, lvl) * cellPx];
              if (edge === 2) return [x0 + interp(v01, v11, lvl) * cellPx, y1];
              return [x0, y0 - interp(v00, v01, lvl) * cellPx];
            };

            let segs: Array<[number, number]>;
            if (mask === 1 || mask === 14) segs = [[3, 0]];
            else if (mask === 2 || mask === 13) segs = [[0, 1]];
            else if (mask === 3 || mask === 12) segs = [[3, 1]];
            else if (mask === 4 || mask === 11) segs = [[1, 2]];
            else if (mask === 6 || mask === 9) segs = [[0, 2]];
            else if (mask === 7 || mask === 8) segs = [[3, 2]];
            else if (mask === 5) {
              const center = 0.25 * (v00 + v10 + v11 + v01);
              segs = center >= lvl ? [[3, 2], [0, 1]] : [[3, 0], [1, 2]];
            } else {
              const center = 0.25 * (v00 + v10 + v11 + v01);
              segs = center >= lvl ? [[3, 0], [1, 2]] : [[3, 2], [0, 1]];
            }
            for (const [e0, e1] of segs) {
              const [px0, py0] = edgePt(e0);
              const [px1, py1] = edgePt(e1);
              ctx.moveTo(px0, py0);
              ctx.lineTo(px1, py1);
            }
          }
        }
        ctx.stroke();
      }
      ctx.restore();
    }

    // B_POS polarization half-vector whiskers (chi + pi/2)
    if (this.showVectors) {
      const stride = Math.max(4, Math.floor(n / 18));
      const cellPx = side / n;
      const halfLen = cellPx * stride * 0.36;
      ctx.save();
      ctx.lineCap = 'round';
      for (let iy = Math.floor(stride / 2); iy < n; iy += stride) {
        for (let ix = Math.floor(stride / 2); ix < n; ix += stride) {
          const idx = iy * n + ix;
          const tbDeg = finiteAt(s.theta_b_deg, idx);
          const polVal = finiteAt(s.pol_frac, idx);
          if (!Number.isFinite(tbDeg) || !Number.isFinite(polVal)) continue;
          const tb = (tbDeg * Math.PI) / 180;
          const p0Safe = Number.isFinite(s.p0_intrinsic) ? s.p0_intrinsic : 0.05;
          const pNorm = Math.min(1, Math.max(0, polVal / Math.max(p0Safe, 0.05)));
          const len = halfLen * (0.45 + 0.55 * pNorm);
          const cx = ox + (ix + 0.5) * cellPx;
          const cy = oy + side - (iy + 0.5) * cellPx;
          const dx = Math.cos(tb) * len;
          const dy = -Math.sin(tb) * len;

          ctx.strokeStyle = 'rgba(0, 0, 0, 0.55)';
          ctx.lineWidth = 2.4;
          ctx.beginPath();
          ctx.moveTo(cx - dx, cy - dy);
          ctx.lineTo(cx + dx, cy + dy);
          ctx.stroke();

          ctx.strokeStyle = th.isLight ? '#fffdf5' : '#f8fafc';
          ctx.lineWidth = 1.15;
          ctx.beginPath();
          ctx.moveTo(cx - dx, cy - dy);
          ctx.lineTo(cx + dx, cy + dy);
          ctx.stroke();
        }
      }
      ctx.restore();
    }

    // Frame border & physical parsec axes
    ctx.strokeStyle = th.border;
    ctx.lineWidth = 1;
    ctx.strokeRect(ox, oy, side, side);

    const halfPc = Number.isFinite(s.box_size_pc) ? 0.5 * s.box_size_pc : 0;
    ctx.fillStyle = th.textSec;
    ctx.font = `10px ${UI_MONO}`;
    const ticks = [-1, -0.5, 0, 0.5, 1];
    for (const frac of ticks) {
      const tx = ox + (0.5 + 0.5 * frac) * side;
      const ty = oy + (0.5 - 0.5 * frac) * side;
      const val = frac * halfPc;
      const lbl = Math.abs(halfPc) >= 50 ? val.toFixed(0) : val.toFixed(2);
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillText(lbl, tx, oy + side + 5);
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.fillText(lbl, ox - 6, ty);
    }

    ctx.fillStyle = th.text;
    ctx.font = `11px ${UI_SANS}`;
    drawMathText(ctx, 'Δx [pc]', ox + side * 0.5, oy + side + 20, {
      align: 'center',
      baseline: 'top',
    });
    ctx.save();
    ctx.translate(14, oy + side * 0.5);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'Δy [pc]', 0, 0, { align: 'center', baseline: 'top' });
    ctx.restore();

    // Vertical colorbar
    const cbX = ox + side + 12;
    const cbW = 12;
    const cmap = isDiverging ? divCmap : seqCmap;
    for (let row = 0; row < Math.floor(side); row++) {
      const t = 1 - row / Math.max(1, side - 1);
      const [r, g, b] = sampleRgb(cmap, t);
      ctx.fillStyle = `rgb(${r},${g},${b})`;
      ctx.fillRect(cbX, oy + row, cbW, 1.5);
    }
    ctx.strokeStyle = th.border;
    ctx.strokeRect(cbX, oy, cbW, side);

    ctx.fillStyle = th.textSec;
    ctx.font = `9.5px ${UI_MONO}`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText(fmtCompact(maxVal, 1), cbX + cbW + 4, oy);
    ctx.textBaseline = 'middle';
    ctx.fillText(fmtCompact(0.5 * (minVal + maxVal), 1), cbX + cbW + 4, oy + side * 0.5);
    ctx.textBaseline = 'bottom';
    ctx.fillText(fmtCompact(minVal, 1), cbX + cbW + 4, oy + side);

    ctx.save();
    ctx.translate(w - 10, oy + side * 0.5);
    ctx.rotate(-Math.PI / 2);
    ctx.fillStyle = th.text;
    ctx.font = `10px ${UI_SANS}`;
    drawMathText(ctx, cbLabel, 0, 0, { align: 'center', baseline: 'bottom' });
    ctx.restore();
  }

  private drawMiniStokesCanvas(canvas: HTMLCanvasElement, kind: 'Q' | 'U'): void {
    const setup = setupHiDpiCanvas(canvas);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const th = getPlotTheme();
    const s = this.synthData;

    ctx.fillStyle = th.bg;
    ctx.fillRect(0, 0, w, h);
    if (!s || !Number.isFinite(s.map_size)) return;

    const n = Math.min(2048, Math.floor(s.map_size));
    if (n <= 0) return;
    const pad = 10;
    const side = Math.min(w - 2 * pad, h - 2 * pad);
    if (!Number.isFinite(side) || side <= 0) return;
    const ox = (w - side) * 0.5;
    const oy = (h - side) * 0.5;
    const vals = kind === 'Q' ? s.stokes_q_mjy_sr : s.stokes_u_mjy_sr;
    const rawMax = kind === 'Q' ? s.q_abs_max_mjy_sr : s.u_abs_max_mjy_sr;
    const maxAbs = Math.max(Number.isFinite(rawMax) ? rawMax : 1e-4, 1e-4);
    const cmap = th.isLight ? CMAP_DIVERGING_LIGHT : CMAP_DIVERGING_DARK;

    const off = document.createElement('canvas');
    off.width = n;
    off.height = n;
    const octx = off.getContext('2d');
    if (octx) {
      const img = octx.createImageData(n, n);
      const data = img.data;
      for (let iy = 0; iy < n; iy++) {
        const fy = n - 1 - iy;
        for (let ix = 0; ix < n; ix++) {
          const val = finiteAt(vals, iy * n + ix, 0);
          const t = 0.5 + 0.5 * (val / maxAbs);
          const [r, g, b] = sampleRgb(cmap, t);
          const dst = (fy * n + ix) * 4;
          data[dst] = r;
          data[dst + 1] = g;
          data[dst + 2] = b;
          data[dst + 3] = 255;
        }
      }
      octx.putImageData(img, 0, 0);
      ctx.drawImage(off, ox, oy, side, side);
    }

    ctx.strokeStyle = th.border;
    ctx.strokeRect(ox, oy, side, side);
  }

  // -------------------------------------------------------------------------
  // Tab 2: HRO xi(N_H), RAT Depolarization p(N_H) & Angular Histogram
  // -------------------------------------------------------------------------

  private drawHroXiPlot(): void {
    const setup = setupHiDpiCanvas(this.hroXiCanvas);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const th = getPlotTheme();
    const d = this.hroDcfData;

    ctx.fillStyle = th.panelBg;
    ctx.fillRect(0, 0, w, h);
    if (!d || !Array.isArray(d.hro_bins)) return;
    const bins = d.hro_bins.filter((b) => Number.isFinite(b.log10_nh_center) && Number.isFinite(b.xi));
    if (bins.length === 0) return;

    const padL = 52;
    const padR = 16;
    const padT = 18;
    const padB = 38;
    const pw = w - padL - padR;
    const ph = h - padT - padB;
    if (pw <= 0 || ph <= 0) return;

    const xMin = Math.min(20.6, bins[0].log10_nh_center - 0.15);
    const xMax = Math.max(23.5, bins[bins.length - 1].log10_nh_center + 0.15);
    const yMin = -1.0;
    const yMax = 1.0;
    const toX = (x: number) => padL + ((x - xMin) / Math.max(xMax - xMin, 0.2)) * pw;
    const toY = (y: number) => padT + ((yMax - y) / (yMax - yMin)) * ph;

    // Parallel (xi > 0) vs Perpendicular (xi < 0) shaded bands
    const yZero = toY(0);
    ctx.fillStyle = th.emeraldSoft;
    ctx.fillRect(padL, padT, pw, yZero - padT);
    ctx.fillStyle = th.roseSoft;
    ctx.fillRect(padL, yZero, pw, padT + ph - yZero);

    // Gridlines
    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    for (const yv of [-0.75, -0.5, -0.25, 0.25, 0.5, 0.75]) {
      const py = toY(yv);
      ctx.beginPath();
      ctx.moveTo(padL, py);
      ctx.lineTo(padL + pw, py);
      ctx.stroke();
    }

    // Zero line
    ctx.strokeStyle = th.border;
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    ctx.moveTo(padL, yZero);
    ctx.lineTo(padL + pw, yZero);
    ctx.stroke();
    ctx.setLineDash([]);

    // Planck XXXV canonical transition vertical marker at log10(N_H) = 21.7
    if (21.7 >= xMin && 21.7 <= xMax) {
      const tx = toX(21.7);
      ctx.strokeStyle = th.gold;
      ctx.setLineDash([5, 4]);
      ctx.lineWidth = 1.3;
      ctx.beginPath();
      ctx.moveTo(tx, padT);
      ctx.lineTo(tx, padT + ph);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = th.gold;
      ctx.font = `10px ${UI_SANS}`;
      drawMathText(ctx, 'Planck XXXV: N_H = 10^21.7', tx + 5, padT + 26, { align: 'left', baseline: 'top' });
    }

    // Regime labels
    ctx.font = `10px ${UI_SANS}`;
    ctx.fillStyle = th.emerald;
    drawMathText(ctx, 'Parallel (B_POS ∥ iso-N_H, ξ > 0)', padL + 8, padT + 8, {
      align: 'left',
      baseline: 'top',
    });
    ctx.fillStyle = th.rose;
    drawMathText(ctx, 'Perpendicular (B_POS ⊥ iso-N_H, ξ < 0)', padL + 8, padT + ph - 8, {
      align: 'left',
      baseline: 'bottom',
    });

    // Benchmarks overlay
    if (this.showBenchmarks && this.benchmarks && Array.isArray(this.benchmarks.polarimetric_benchmarks)) {
      for (const b of this.benchmarks.polarimetric_benchmarks) {
        if (!Number.isFinite(b.log10_nh_cm2) || !Number.isFinite(b.xi_hro)) continue;
        if (b.log10_nh_cm2 < xMin || b.log10_nh_cm2 > xMax) continue;
        const bx = toX(b.log10_nh_cm2);
        const by = toY(Math.max(-1, Math.min(1, b.xi_hro)));
        ctx.fillStyle = th.violet;
        ctx.beginPath();
        ctx.arc(bx, by, 4, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = th.panelBg;
        ctx.lineWidth = 1;
        ctx.stroke();
      }
    }

    // Model xi(N_H) curve + error bars
    ctx.strokeStyle = th.cyan;
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    bins.forEach((b, i) => {
      const px = toX(b.log10_nh_center);
      const py = toY(Math.max(-1, Math.min(1, b.xi)));
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.stroke();

    for (const b of bins) {
      const px = toX(b.log10_nh_center);
      const py = toY(Math.max(-1, Math.min(1, b.xi)));
      const err = Number.isFinite(b.xi_err) ? Math.max(0, b.xi_err) : 0;
      const yLo = toY(Math.max(-1, b.xi - err));
      const yHi = toY(Math.min(1, b.xi + err));
      ctx.strokeStyle = th.cyan;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(px, yLo);
      ctx.lineTo(px, yHi);
      ctx.stroke();

      ctx.fillStyle = th.cyan;
      ctx.beginPath();
      ctx.arc(px, py, 3.6, 0, Math.PI * 2);
      ctx.fill();
    }

    // Axes & ticks
    ctx.strokeStyle = th.border;
    ctx.lineWidth = 1;
    ctx.strokeRect(padL, padT, pw, ph);

    ctx.fillStyle = th.textSec;
    ctx.font = `10px ${UI_MONO}`;
    for (let x = Math.ceil(xMin * 2) / 2; x <= xMax; x += 0.5) {
      const px = toX(x);
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillText(x.toFixed(1), px, padT + ph + 5);
    }
    for (const yv of [-1, -0.5, 0, 0.5, 1]) {
      const py = toY(yv);
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.fillText(yv.toFixed(1), padL - 6, py);
    }

    ctx.fillStyle = th.text;
    ctx.font = `11px ${UI_SANS}`;
    drawMathText(ctx, 'log_10(N_H / cm^-2)', padL + pw * 0.5, h - 6, {
      align: 'center',
      baseline: 'bottom',
    });
    ctx.save();
    ctx.translate(14, padT + ph * 0.5);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'HRO ξ(N_H)', 0, 0, { align: 'center', baseline: 'top' });
    ctx.restore();
  }

  private drawRatDepolPlot(): void {
    const setup = setupHiDpiCanvas(this.ratDepolCanvas);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const th = getPlotTheme();
    const d = this.hroDcfData;

    ctx.fillStyle = th.panelBg;
    ctx.fillRect(0, 0, w, h);
    if (!d || !Array.isArray(d.hro_bins)) return;
    const bins = d.hro_bins.filter((b) => Number.isFinite(b.log10_nh_center));
    if (bins.length === 0) return;

    const padL = 52;
    const padR = 16;
    const padT = 18;
    const padB = 38;
    const pw = w - padL - padR;
    const ph = h - padT - padB;
    if (pw <= 0 || ph <= 0) return;

    const xMin = Math.min(20.6, bins[0].log10_nh_center - 0.15);
    const xMax = Math.max(23.5, bins[bins.length - 1].log10_nh_center + 0.15);
    const dataPcts: number[] = [];
    for (const b of bins) {
      if (Number.isFinite(b.pol_frac_p16_pct) && b.pol_frac_p16_pct > 0) dataPcts.push(b.pol_frac_p16_pct);
      if (Number.isFinite(b.pol_frac_median_pct) && b.pol_frac_median_pct > 0) dataPcts.push(b.pol_frac_median_pct);
      if (Number.isFinite(b.pol_frac_p84_pct) && b.pol_frac_p84_pct > 0) dataPcts.push(b.pol_frac_p84_pct);
      if (Number.isFinite(b.rat_model_pct) && b.rat_model_pct > 0) dataPcts.push(b.rat_model_pct);
    }
    if (this.showBenchmarks && this.benchmarks && Array.isArray(this.benchmarks.polarimetric_benchmarks)) {
      for (const b of this.benchmarks.polarimetric_benchmarks) {
        if (
          Number.isFinite(b.log10_nh_cm2) &&
          b.log10_nh_cm2 >= xMin &&
          b.log10_nh_cm2 <= xMax &&
          Number.isFinite(b.pol_frac_pct) &&
          b.pol_frac_pct > 0
        ) {
          dataPcts.push(b.pol_frac_pct);
        }
      }
    }
    const minDataPct = dataPcts.length > 0 ? finiteMin(dataPcts, 0.5) : 0.5;
    const maxDataPct = dataPcts.length > 0 ? finiteMax(dataPcts, 28) : 28;
    const yMin = Math.min(-0.3, Math.floor((Math.log10(Math.max(0.02, minDataPct)) - 0.08) * 10) / 10);
    const yMax = Math.max(1.45, Math.ceil((Math.log10(Math.max(1, maxDataPct)) + 0.08) * 10) / 10);
    const toX = (x: number) => padL + ((x - xMin) / Math.max(xMax - xMin, 0.2)) * pw;
    const toY = (pct: number) => {
      const safePct = Number.isFinite(pct) ? pct : 1e-3;
      const ly = Math.min(yMax, Math.max(yMin, Math.log10(Math.max(1e-3, safePct))));
      return padT + ((yMax - ly) / Math.max(yMax - yMin, 0.2)) * ph;
    };

    // Grid
    const yTicks = [0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 40].filter((pv) => {
      const ly = Math.log10(pv);
      return ly >= yMin - 1e-6 && ly <= yMax + 1e-6;
    });
    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    for (const pv of yTicks) {
      const py = toY(pv);
      ctx.beginPath();
      ctx.moveTo(padL, py);
      ctx.lineTo(padL + pw, py);
      ctx.stroke();
    }

    // 16-84% IQR shaded envelope
    ctx.fillStyle = th.goldSoft;
    ctx.beginPath();
    bins.forEach((b, i) => {
      const px = toX(b.log10_nh_center);
      const py = toY(b.pol_frac_p84_pct);
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    for (let i = bins.length - 1; i >= 0; i--) {
      const b = bins[i];
      ctx.lineTo(toX(b.log10_nh_center), toY(b.pol_frac_p16_pct));
    }
    ctx.closePath();
    ctx.fill();

    // Pure RAT theoretical curve (dashed)
    ctx.strokeStyle = th.cyan;
    ctx.setLineDash([5, 4]);
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    bins.forEach((b, i) => {
      const px = toX(b.log10_nh_center);
      const py = toY(b.rat_model_pct);
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.stroke();
    ctx.setLineDash([]);

    // Measured median p(N_H)
    ctx.strokeStyle = th.gold;
    ctx.lineWidth = 2.3;
    ctx.beginPath();
    bins.forEach((b, i) => {
      const px = toX(b.log10_nh_center);
      const py = toY(b.pol_frac_median_pct);
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.stroke();

    for (const b of bins) {
      ctx.fillStyle = th.gold;
      ctx.beginPath();
      ctx.arc(toX(b.log10_nh_center), toY(b.pol_frac_median_pct), 3.3, 0, Math.PI * 2);
      ctx.fill();
    }

    // Observational points
    if (this.showBenchmarks && this.benchmarks && Array.isArray(this.benchmarks.polarimetric_benchmarks)) {
      for (const b of this.benchmarks.polarimetric_benchmarks) {
        if (
          !Number.isFinite(b.log10_nh_cm2) ||
          !Number.isFinite(b.pol_frac_pct) ||
          b.log10_nh_cm2 < xMin ||
          b.log10_nh_cm2 > xMax
        ) {
          continue;
        }
        const bx = toX(b.log10_nh_cm2);
        const by = toY(b.pol_frac_pct);
        ctx.fillStyle = th.violet;
        ctx.fillRect(bx - 3.5, by - 3.5, 7, 7);
      }
    }

    // Legend
    ctx.font = `10px ${UI_SANS}`;
    ctx.fillStyle = th.gold;
    drawMathText(ctx, 'Synthetic p(N_H) (16–84%)', padL + 8, padT + 10, {
      align: 'left',
      baseline: 'top',
    });
    ctx.fillStyle = th.cyan;
    drawMathText(
      ctx,
      `Pure RAT N_H^-α_p (α_fit = ${safeFixed(d.fitted_alpha_rat, 2)})`,
      padL + 8,
      padT + 25,
      { align: 'left', baseline: 'top' },
    );

    ctx.strokeStyle = th.border;
    ctx.strokeRect(padL, padT, pw, ph);

    ctx.fillStyle = th.textSec;
    ctx.font = `10px ${UI_MONO}`;
    for (let x = Math.ceil(xMin * 2) / 2; x <= xMax; x += 0.5) {
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillText(x.toFixed(1), toX(x), padT + ph + 5);
    }
    for (const pv of yTicks) {
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.fillText(`${pv}%`, padL - 6, toY(pv));
    }

    ctx.fillStyle = th.text;
    ctx.font = `11px ${UI_SANS}`;
    drawMathText(ctx, 'log_10(N_H / cm^-2)', padL + pw * 0.5, h - 6, {
      align: 'center',
      baseline: 'bottom',
    });
    ctx.save();
    ctx.translate(14, padT + ph * 0.5);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'p [%]', 0, 0, { align: 'center', baseline: 'top' });
    ctx.restore();
  }

  private drawHroAngleHist(): void {
    const setup = setupHiDpiCanvas(this.hroHistCanvas);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const th = getPlotTheme();
    const d = this.hroDcfData;

    ctx.fillStyle = th.panelBg;
    ctx.fillRect(0, 0, w, h);
    if (!d || !Array.isArray(d.angle_hist) || d.angle_hist.length === 0) return;

    const padL = 52;
    const padR = 16;
    const padT = 18;
    const padB = 34;
    const pw = w - padL - padR;
    const ph = h - padT - padB;
    if (pw <= 0 || ph <= 0) return;

    const pdfVals: number[] = [];
    for (const b of d.angle_hist) {
      if (Number.isFinite(b.low_nh_pdf)) pdfVals.push(b.low_nh_pdf);
      if (Number.isFinite(b.high_nh_pdf)) pdfVals.push(b.high_nh_pdf);
    }
    const maxPdf = Math.max(0.22, finiteMax(pdfVals, 0.22)) * 1.15;
    const n = d.angle_hist.length;
    const groupW = pw / n;

    // Uniform isotropic reference line 1/n
    const yIso = padT + ph * (1 - 1 / (n * maxPdf));
    ctx.strokeStyle = th.border;
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    ctx.moveTo(padL, yIso);
    ctx.lineTo(padL + pw, yIso);
    ctx.stroke();
    ctx.setLineDash([]);

    d.angle_hist.forEach((b, i) => {
      const gx = padL + i * groupW;
      const bw = groupW * 0.36;
      const lowPdf = Number.isFinite(b.low_nh_pdf) ? Math.max(0, b.low_nh_pdf) : 0;
      const highPdf = Number.isFinite(b.high_nh_pdf) ? Math.max(0, b.high_nh_pdf) : 0;
      const hLow = (Math.min(maxPdf, lowPdf) / maxPdf) * ph;
      const hHigh = (Math.min(maxPdf, highPdf) / maxPdf) * ph;

      ctx.fillStyle = th.emerald;
      ctx.fillRect(gx + groupW * 0.12, padT + ph - hLow, bw, hLow);

      ctx.fillStyle = th.rose;
      ctx.fillRect(gx + groupW * 0.52, padT + ph - hHigh, bw, hHigh);

      ctx.fillStyle = th.textSec;
      ctx.font = `9.5px ${UI_MONO}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillText(
        Number.isFinite(b.phi_center_deg) ? `${Math.round(b.phi_center_deg)}\u00b0` : '--',
        gx + groupW * 0.5,
        padT + ph + 4,
      );
    });

    ctx.strokeStyle = th.border;
    ctx.strokeRect(padL, padT, pw, ph);

    drawMathText(ctx, 'Low N_{H} (Diffuse Striations)', padL + 8, padT + 6, {
      align: 'left',
      baseline: 'top',
      size: 10,
      color: th.emerald,
    });
    drawMathText(ctx, 'High N_{H} (Dense Filament)', padL + 178, padT + 6, {
      align: 'left',
      baseline: 'top',
      size: 10,
      color: th.rose,
    });

    ctx.fillStyle = th.text;
    ctx.font = `10.5px ${UI_SANS}`;
    drawMathText(
      ctx,
      'Relative Angle φ between B_POS and iso-N_H [deg]',
      padL + pw * 0.5,
      h - 5,
      { align: 'center', baseline: 'bottom' },
    );
  }

  // -------------------------------------------------------------------------
  // Tab 3: DCF vs ST21 vs True 3D |B| Diagnostics
  // -------------------------------------------------------------------------

  private drawDcfComparisonPlot(): void {
    const setup = setupHiDpiCanvas(this.dcfCompCanvas);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const th = getPlotTheme();
    const d = this.hroDcfData;

    ctx.fillStyle = th.panelBg;
    ctx.fillRect(0, 0, w, h);
    if (!d || !Array.isArray(d.dcf_shells)) return;
    const shells = d.dcf_shells.filter((s) => Number.isFinite(s.log10_nh_cm3));
    if (shells.length === 0) return;

    const padL = 56;
    const padR = 16;
    const padT = 22;
    const padB = 38;
    const pw = w - padL - padR;
    const ph = h - padT - padB;
    if (pw <= 0 || ph <= 0) return;

    const xs = shells.map((s) => s.log10_nh_cm3);
    const xMin = finiteMin(xs, 1) - 0.2;
    const xMax = finiteMax(xs, 4) + 0.2;
    const allB = shells
      .flatMap((s) => [s.b_dcf_ug, s.b_st21_ug, s.b_true_3d_ug, s.b_true_pos_ug])
      .filter((v) => Number.isFinite(v) && v > 0);
    const yMin = Math.floor(Math.log10(Math.max(1, finiteMin(allB, 1) * 0.6)) * 2) / 2;
    const yMax = Math.ceil(Math.log10(Math.max(10, finiteMax(allB, 10) * 1.5)) * 2) / 2;

    const toX = (x: number) => padL + ((x - xMin) / Math.max(xMax - xMin, 0.3)) * pw;
    const toY = (b: number) => {
      const safeB = Number.isFinite(b) ? b : 0.5;
      const ly = Math.log10(Math.max(0.5, safeB));
      return padT + ((yMax - ly) / Math.max(yMax - yMin, 0.5)) * ph;
    };

    ctx.strokeStyle = th.grid;
    for (let ly = Math.ceil(yMin); ly <= Math.floor(yMax); ly += 1) {
      const py = toY(Math.pow(10, ly));
      ctx.beginPath();
      ctx.moveTo(padL, py);
      ctx.lineTo(padL + pw, py);
      ctx.stroke();
    }

    const drawSeries = (
      vals: number[],
      color: string,
      dash: number[],
      radius: number,
    ) => {
      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = 2.2;
      ctx.setLineDash(dash);
      ctx.beginPath();
      let started = false;
      shells.forEach((s, i) => {
        if (!Number.isFinite(vals[i])) return;
        const px = toX(s.log10_nh_cm3);
        const py = toY(vals[i]);
        if (!started) {
          ctx.moveTo(px, py);
          started = true;
        } else {
          ctx.lineTo(px, py);
        }
      });
      ctx.stroke();
      ctx.setLineDash([]);
      shells.forEach((s, i) => {
        if (!Number.isFinite(vals[i])) return;
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(toX(s.log10_nh_cm3), toY(vals[i]), radius, 0, Math.PI * 2);
        ctx.fill();
      });
      ctx.restore();
    };

    drawSeries(shells.map((s) => s.b_true_3d_ug), th.gold, [], 4.2);
    drawSeries(shells.map((s) => s.b_st21_ug), th.emerald, [], 3.6);
    drawSeries(shells.map((s) => s.b_dcf_ug), th.cyan, [6, 3], 3.4);
    drawSeries(shells.map((s) => s.b_true_pos_ug), th.slate, [3, 3], 2.6);

    ctx.strokeStyle = th.border;
    ctx.strokeRect(padL, padT, pw, ph);

    ctx.fillStyle = th.textSec;
    ctx.font = `10px ${UI_MONO}`;
    for (let x = Math.ceil(xMin * 2) / 2; x <= xMax; x += 0.5) {
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillText(x.toFixed(1), toX(x), padT + ph + 5);
    }
    for (let ly = Math.ceil(yMin); ly <= Math.floor(yMax); ly += 1) {
      drawMathText(ctx, `10^{${ly}}`, padL - 6, toY(Math.pow(10, ly)), {
        align: 'right',
        baseline: 'middle',
        size: 10,
        color: th.textSec,
        family: UI_MONO,
      });
    }

    // Legend
    ctx.font = `10px ${UI_SANS}`;
    const legItems: Array<[string, string]> = [
      ['True |B_{3D}|', th.gold],
      ['B_{ST21} (Skalidis+21)', th.emerald],
      ['B_{DCF} (Classical)', th.cyan],
    ];
    legItems.forEach(([txt, col], i) => {
      ctx.fillStyle = col;
      drawMathText(ctx, txt, padL + 10, padT + 10 + i * 14, { align: 'left', baseline: 'top' });
    });

    ctx.fillStyle = th.text;
    ctx.font = `11px ${UI_SANS}`;
    drawMathText(ctx, 'log_10(n_H / cm^-3)', padL + pw * 0.5, h - 6, {
      align: 'center',
      baseline: 'bottom',
    });
    ctx.save();
    ctx.translate(14, padT + ph * 0.5);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'B [μG]', 0, 0, { align: 'center', baseline: 'top' });
    ctx.restore();
  }

  private drawDcfRatioPlot(): void {
    const setup = setupHiDpiCanvas(this.dcfRatioCanvas);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const th = getPlotTheme();
    const d = this.hroDcfData;

    ctx.fillStyle = th.panelBg;
    ctx.fillRect(0, 0, w, h);
    if (!d || !Array.isArray(d.dcf_shells) || d.dcf_shells.length === 0) return;

    const padL = 52;
    const padR = 16;
    const padT = 22;
    const padB = 38;
    const pw = w - padL - padR;
    const ph = h - padT - padB;
    if (pw <= 0 || ph <= 0) return;

    const n = d.dcf_shells.length;
    const ratioVals = d.dcf_shells
      .flatMap((s) => [s.dcf_to_true_ratio, s.st21_to_true_ratio])
      .filter((v) => Number.isFinite(v) && v >= 0);
    const maxRatio = Math.min(6.0, Math.max(2.5, finiteMax(ratioVals, 2.5) * 1.15));
    const toY = (r: number) => {
      const safeR = Number.isFinite(r) ? r : 0;
      return padT + ph * (1 - Math.min(maxRatio, Math.max(0, safeR)) / maxRatio);
    };

    // Exact 1.0x target band (0.75x - 1.25x)
    const yHi = toY(1.25);
    const yLo = toY(0.75);
    ctx.fillStyle = th.emeraldSoft;
    ctx.fillRect(padL, yHi, pw, yLo - yHi);

    const yOne = toY(1.0);
    ctx.strokeStyle = th.gold;
    ctx.setLineDash([5, 3]);
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(padL, yOne);
    ctx.lineTo(padL + pw, yOne);
    ctx.stroke();
    ctx.setLineDash([]);

    const groupW = pw / n;
    d.dcf_shells.forEach((sh, i) => {
      const gx = padL + i * groupW;
      const bw = groupW * 0.32;
      const yDcf = toY(sh.dcf_to_true_ratio);
      const ySt21 = toY(sh.st21_to_true_ratio);

      ctx.fillStyle = th.cyan;
      ctx.fillRect(gx + groupW * 0.14, yDcf, bw, padT + ph - yDcf);

      ctx.fillStyle = th.emerald;
      ctx.fillRect(gx + groupW * 0.54, ySt21, bw, padT + ph - ySt21);

      ctx.fillStyle = th.textSec;
      ctx.font = `9px ${UI_MONO}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillText(`S${i + 1}`, gx + groupW * 0.5, padT + ph + 5);
    });

    ctx.strokeStyle = th.border;
    ctx.strokeRect(padL, padT, pw, ph);

    ctx.fillStyle = th.textSec;
    ctx.font = `10px ${UI_MONO}`;
    for (let r = 0; r <= Math.floor(maxRatio); r += 1) {
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.fillText(`${r.toFixed(1)}x`, padL - 6, toY(r));
    }

    ctx.font = `10px ${UI_SANS}`;
    ctx.fillStyle = th.cyan;
    drawMathText(ctx, 'B_DCF/B_true', padL + 10, padT + 10, { align: 'left', baseline: 'top' });
    ctx.fillStyle = th.emerald;
    drawMathText(ctx, 'B_ST21/B_true', padL + 105, padT + 10, { align: 'left', baseline: 'top' });
    ctx.fillStyle = th.gold;
    drawMathText(ctx, '±25% Ideal Band', padL + 205, padT + 10, {
      align: 'left',
      baseline: 'top',
    });

    ctx.fillStyle = th.text;
    ctx.font = `11px ${UI_SANS}`;
    drawMathText(ctx, 'Density Shell (S1 Diffuse → S6 Core)', padL + pw * 0.5, h - 6, {
      align: 'center',
      baseline: 'bottom',
    });
  }

  // -------------------------------------------------------------------------
  // Tab 4: Zeeman B_LOS - n_H Crutcher (2012) Scaling Plane
  // -------------------------------------------------------------------------

  private drawZeemanCrutcherPlane(): void {
    const setup = setupHiDpiCanvas(this.zeemanPlaneCanvas);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const th = getPlotTheme();
    const d = this.hroDcfData;
    const bm = this.benchmarks;

    ctx.fillStyle = th.panelBg;
    ctx.fillRect(0, 0, w, h);

    const padL = 58;
    const padR = 20;
    const padT = 22;
    const padB = 40;
    const pw = w - padL - padR;
    const ph = h - padT - padB;
    if (pw <= 0 || ph <= 0) return;

    const xMin = 0.0;
    const xMax = 6.8;
    const yMin = 0.0; // 1 uG
    const yMax = 3.8; // ~6300 uG
    const toX = (logN: number) => padL + ((logN - xMin) / (xMax - xMin)) * pw;
    const toY = (bUg: number) => {
      const ly = Math.log10(Math.max(1.0, bUg));
      return padT + ((yMax - ly) / (yMax - yMin)) * ph;
    };

    // Grid
    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    for (let x = 1; x <= 6; x++) {
      const px = toX(x);
      ctx.beginPath();
      ctx.moveTo(px, padT);
      ctx.lineTo(px, padT + ph);
      ctx.stroke();
    }
    for (let y = 0; y <= 3; y++) {
      const py = toY(Math.pow(10, y));
      ctx.beginPath();
      ctx.moveTo(padL, py);
      ctx.lineTo(padL + pw, py);
      ctx.stroke();
    }

    // Crutcher (2012) n_0 = 300 cm^-3 vertical transition marker
    const xN0 = toX(Math.log10(300));
    ctx.strokeStyle = th.border;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(xN0, padT);
    ctx.lineTo(xN0, padT + ph);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = th.textMuted;
    ctx.font = `10px ${UI_SANS}`;
    drawMathText(ctx, 'n_0 = 300 cm^-3', xN0 + 5, padT + ph - 10, {
      align: 'left',
      baseline: 'bottom',
    });

    // Crutcher (2012) Bayesian upper envelope B_max(n_H)
    if (bm && Array.isArray(bm.crutcher_envelope) && bm.crutcher_envelope.length > 1) {
      const envPts = bm.crutcher_envelope.filter(
        (pt) =>
          Number.isFinite(pt.log10_nh_cm3) &&
          pt.log10_nh_cm3 >= xMin &&
          pt.log10_nh_cm3 <= xMax &&
          Number.isFinite(pt.b_max_ug),
      );
      if (envPts.length > 0) {
        // Shaded allowed region below B_max
        ctx.fillStyle = th.goldSoft;
        ctx.beginPath();
        envPts.forEach((pt, idx) => {
          const px = toX(pt.log10_nh_cm3);
          const py = toY(pt.b_max_ug);
          if (idx === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        });
        ctx.lineTo(toX(xMax), padT + ph);
        ctx.lineTo(toX(xMin), padT + ph);
        ctx.closePath();
        ctx.fill();

        // Upper envelope solid curve
        ctx.strokeStyle = th.gold;
        ctx.lineWidth = 2.4;
        ctx.beginPath();
        envPts.forEach((pt, idx) => {
          const px = toX(pt.log10_nh_cm3);
          const py = toY(pt.b_max_ug);
          if (idx === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        });
        ctx.stroke();

        // Median B_LOS = 0.5 B_max dashed line
        ctx.strokeStyle = th.gold;
        ctx.setLineDash([5, 4]);
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        let medStarted = false;
        for (const pt of envPts) {
          if (!Number.isFinite(pt.b_median_ug)) continue;
          const px = toX(pt.log10_nh_cm3);
          const py = toY(pt.b_median_ug);
          if (!medStarted) {
            ctx.moveTo(px, py);
            medStarted = true;
          } else {
            ctx.lineTo(px, py);
          }
        }
        ctx.stroke();
        ctx.setLineDash([]);
      }
    }

    // Synthetic snapshot / preset Zeeman sightlines
    if (d && Array.isArray(d.zeeman_points)) {
      for (const pt of d.zeeman_points) {
        if (!Number.isFinite(pt.log10_nh_cm3) || !Number.isFinite(pt.b_los_abs_ug)) continue;
        if (pt.log10_nh_cm3 < xMin || pt.log10_nh_cm3 > xMax) continue;
        const px = toX(pt.log10_nh_cm3);
        const py = toY(pt.b_los_abs_ug);
        ctx.fillStyle = th.cyan;
        ctx.globalAlpha = 0.78;
        ctx.beginPath();
        ctx.arc(px, py, 3.2, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
    }

    // Curated Crutcher+10/12 HI / OH / CN Zeeman observational detections
    if (this.showBenchmarks && bm && Array.isArray(bm.zeeman_observations)) {
      for (const obs of bm.zeeman_observations) {
        if (!Number.isFinite(obs.log10_nh_cm3) || !Number.isFinite(obs.b_los_ug)) continue;
        if (obs.log10_nh_cm3 < xMin || obs.log10_nh_cm3 > xMax) continue;
        const px = toX(obs.log10_nh_cm3);
        const py = toY(obs.b_los_ug);
        const tracer = typeof obs.tracer === 'string' ? obs.tracer : '';
        const col = tracer.startsWith('HI')
          ? th.emerald
          : tracer.startsWith('OH')
            ? th.orange
            : th.rose;

        const errUg = Number.isFinite(obs.b_los_err_ug) ? Math.max(0, obs.b_los_err_ug) : 0;
        const yHi = toY(obs.b_los_ug + errUg);
        const yLo = toY(Math.max(1.0, obs.b_los_ug - errUg));
        ctx.strokeStyle = col;
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.moveTo(px, yLo);
        ctx.lineTo(px, yHi);
        ctx.stroke();

        ctx.fillStyle = col;
        ctx.beginPath();
        ctx.arc(px, py, 4.4, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = th.panelBg;
        ctx.lineWidth = 1;
        ctx.stroke();
      }
    }

    // Frame & labels
    ctx.strokeStyle = th.border;
    ctx.lineWidth = 1;
    ctx.strokeRect(padL, padT, pw, ph);

    for (let x = 0; x <= 6; x++) {
      drawMathText(ctx, `10^{${x}}`, toX(x), padT + ph + 5, {
        align: 'center',
        baseline: 'top',
        size: 10,
        color: th.textSec,
        family: UI_MONO,
      });
    }
    for (let y = 0; y <= 3; y++) {
      drawMathText(ctx, `10^{${y}}`, padL - 7, toY(Math.pow(10, y)), {
        align: 'right',
        baseline: 'middle',
        size: 10,
        color: th.textSec,
        family: UI_MONO,
      });
    }

    // Legend
    ctx.font = `10px ${UI_SANS}`;
    const legend: Array<[string, string]> = [
      ['Crutcher (2012) B_max ∝ n_H^0.65', th.gold],
      ['Synthetic Sightlines |B_LOS|', th.cyan],
      ['HI 21 cm Zeeman (Heiles & Troland)', th.emerald],
      ['OH 18 cm Zeeman (Troland & Crutcher)', th.orange],
      ['CN 3 mm Zeeman (Falgarone+08 / Crutcher+10)', th.rose],
    ];
    legend.forEach(([txt, col], idx) => {
      ctx.fillStyle = col;
      drawMathText(ctx, txt, padL + 10, padT + 10 + idx * 14, { align: 'left', baseline: 'top' });
    });

    ctx.fillStyle = th.text;
    ctx.font = `11px ${UI_SANS}`;
    drawMathText(ctx, 'n_H [cm^-3]', padL + pw * 0.5, h - 6, {
      align: 'center',
      baseline: 'bottom',
    });
    ctx.save();
    ctx.translate(15, padT + ph * 0.5);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, '|B_LOS| [μG]', 0, 0, {
      align: 'center',
      baseline: 'top',
    });
    ctx.restore();
  }

  destroy(): void {
    this.destroyed = true;
    this._unbindRovingTablists();
    this.close({ silent: true });
    this.abortPendingRequests();
    this._focusTrap?.destroy();
    this._focusTrap = null;
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this._unsubStore?.();
    this._unsubStore = null;
    this.el.remove();
  }
}
