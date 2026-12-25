import '../styles/xrism-sz-modal.css';
import { API_BASE } from '../api/client';
import { setLabRefusal } from '../lib/labRefusal';
import { store } from '../state/store';
import { uisfx } from '../utils/uisfx';
import { drawMathText, escapeHtml, formatMathHtml } from '../utils/mathFormat';
import { iconSvg } from './IconSprite';

import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { bindBackdropClickGuard } from '../lib/modalOverlayGuard';
import { sampleRgb, type RgbStop } from '../utils/colorScale';
import { setupHiDpiCanvas } from '../utils/canvasHiDpi';
import { downloadTextFile, sanitizeExportFilename } from '../lib/exportUtils';
import { safeFixed, safeRoundLocale, safeScaledFixed } from '../utils/safeFormat';
import { UI_SANS } from '../utils/typography';
import { getPlotTheme } from '../utils/plotTheme';
import { bindRovingTablist, syncRovingTablistState } from '../lib/rovingTablist';
import { renderSkeletonCardStack, renderSkeletonLines } from '../lib/skeletonMarkup';
export type XrismSzTabId = 'spectrum' | 'sz_maps' | 'hydrostatic' | 'benchmarks';
export type XrismPresetId =
  | 'perseus'
  | 'a2029'
  | 'coma'
  | 'centaurus'
  | 'virgo'
  | 'active_snapshot';

interface XrismClusterPresetSpec {
  id: XrismPresetId;
  label: string;
  morphology: string;
  redshift: number;
  kt_kev: number;
  sigma_turb_kms: number;
  v_bulk_kms: number;
  z_fe_solar: number;
  tau_w: number;
  ne0_cm3: number;
  rc_kpc: number;
  beta: number;
  r500_kpc: number;
  m500_msun: number;
  y500_mpc2: number;
  lx_erg_s: number;
  cool_core: boolean;
  citation: string;
}

interface XrismFeLineInfo {
  id: string;
  label: string;
  ion: string;
  rest_energy_kev: number;
  shifted_energy_kev: number;
  obs_energy_kev: number;
  emissivity_rel: number;
  optical_depth: number;
  escape_fraction: number;
  thermal_sigma_ev: number;
  turb_sigma_ev: number;
  lsf_sigma_ev: number;
  total_fwhm_ev: number;
  integrated_counts: number;
}

interface XrismSpectrumResult {
  preset_id: string;
  preset_label: string;
  source_note: string;
  redshift: number;
  kt_kev: number;
  sigma_turb_kms: number;
  v_bulk_kms: number;
  z_fe_solar: number;
  tau_w: number;
  exposure_ks: number;
  fwhm_lsf_ev: number;
  bin_width_ev: number;
  energy_rest_kev: number[];
  energy_obs_kev: number[];
  counts_model: number[];
  counts_observed: number[];
  counts_err: number[];
  continuum_counts: number[];
  counts_optically_thin: number[];
  counts_ccd_comparison: number[];
  comp_w: number[];
  comp_x: number[];
  comp_y: number[];
  comp_z: number[];
  comp_lya1: number[];
  comp_lya2: number[];
  lines: XrismFeLineInfo[];
  total_counts: number;
  fe_k_line_counts: number;
  recovered_v_bulk_kms: number;
  recovered_sigma_turb_kms: number;
  recovered_fwhm_ev: number;
  true_total_fwhm_ev: number;
  fwhm_recovery_error_pct: number;
  p_nt_over_p_tot: number;
  mach_1d: number;
  mach_3d: number;
  sound_speed_kms: number;
  w_to_z_ratio: number;
  w_to_z_optically_thin: number;
  resonance_suppression_frac: number;
  fe26_to_fe25_ratio: number;
  elapsed_ms: number;
}

interface XrismRadialProfileBin {
  r_kpc: number;
  r_over_r500: number;
  ne_cm3: number;
  kt_kev: number;
  sigma_turb_kms: number;
  p_th_kev_cm3: number;
  p_nt_kev_cm3: number;
  p_nt_over_p_tot: number;
  m_hse_msun: number;
  m_true_msun: number;
  one_minus_b: number;
  b_hse: number;
  compton_y: number;
  compton_y_beta_analytic: number;
  ksz_dt_uk: number;
  sx_rel: number;
}

interface XrismSzHydrostaticResult {
  preset_id: string;
  preset_label: string;
  source_note: string;
  redshift: number;
  kt_kev: number;
  sigma_turb_kms: number;
  ne0_cm3: number;
  rc_kpc: number;
  beta: number;
  r500_kpc: number;
  map_size: number;
  half_extent_kpc: number;
  pixel_kpc: number;
  compton_y_map: number[];
  ksz_dt_uk_map: number[];
  sx_map: number[];
  y_peak: number;
  y_min_pos: number;
  ksz_abs_max_uk: number;
  y500_mpc2: number;
  m500_true_msun: number;
  m500_hse_msun: number;
  lx_erg_s: number;
  b_hse_500: number;
  one_minus_b_500: number;
  p_nt_frac_core: number;
  p_nt_frac_r500: number;
  radial_bins: XrismRadialProfileBin[];
  elapsed_ms: number;
}

interface ClusterScalingPoint {
  name: string;
  survey: string;
  m500_1e14_msun: number;
  y500_1e5_mpc2: number;
  y500_err_1e5_mpc2: number;
  kt_kev: number;
  lx_1e44_erg_s: number;
  lx_err_1e44_erg_s: number;
  redshift: number;
}

interface XrismTurbulenceBenchmark {
  cluster: string;
  mission: string;
  sigma_turb_kms: number;
  sigma_turb_err_kms: number;
  p_nt_over_p_tot: number;
  kt_kev: number;
  reference: string;
}

interface HydrostaticBiasBenchmark {
  survey: string;
  method: string;
  one_minus_b: number;
  err: number;
  reference: string;
}

interface ScalingRelationBandPoint {
  x: number;
  y_median: number;
  y_lo: number;
  y_hi: number;
}

interface XrismBenchmarksBundle {
  presets: XrismClusterPresetSpec[];
  scaling_points: ClusterScalingPoint[];
  ym_planck_band: ScalingRelationBandPoint[];
  lxt_rexcess_erosita_band: ScalingRelationBandPoint[];
  xrism_turbulence_benchmarks: XrismTurbulenceBenchmark[];
  hydrostatic_bias_benchmarks: HydrostaticBiasBenchmark[];
}

export interface XrismSzModalOptions {
  onNotify?: (message: string, sub?: string) => void;
  onClose?: () => void;
}

const CMAP_INFERNO: readonly RgbStop[] = [
  [10, 7, 26],
  [54, 15, 102],
  [120, 26, 112],
  [184, 52, 86],
  [230, 95, 48],
  [250, 160, 24],
  [252, 218, 70],
  [253, 252, 192],
];

const CMAP_CIVIDIS: readonly RgbStop[] = [
  [0, 34, 78],
  [56, 78, 110],
  [122, 122, 120],
  [189, 173, 102],
  [253, 231, 55],
];

const CMAP_KSZ_DARK: readonly RgbStop[] = [
  [37, 99, 235],
  [56, 189, 248],
  [18, 22, 32],
  [245, 158, 11],
  [239, 68, 68],
];

const CMAP_KSZ_LIGHT: readonly RgbStop[] = [
  [29, 78, 216],
  [56, 152, 220],
  [242, 242, 238],
  [217, 119, 6],
  [185, 28, 28],
];

const PRESET_DEFAULTS: Record<
  XrismPresetId,
  { kt: number; sigma: number; vbulk: number; zfe: number; tauw: number; label: string }
> = {
  perseus: {
    kt: 4.05,
    sigma: 164,
    vbulk: 0,
    zfe: 0.65,
    tauw: 2.2,
    label: 'Model: Perseus (XRISM / Hitomi)',
  },
  a2029: {
    kt: 7.6,
    sigma: 169,
    vbulk: 25,
    zfe: 0.48,
    tauw: 1.6,
    label: 'Model: Abell 2029 (XRISM PV)',
  },
  coma: {
    kt: 8.2,
    sigma: 208,
    vbulk: -450,
    zfe: 0.36,
    tauw: 0.45,
    label: 'Model: Coma (A1656 / XRISM)',
  },
  centaurus: {
    kt: 3.2,
    sigma: 122,
    vbulk: 135,
    zfe: 1.05,
    tauw: 2.6,
    label: 'Model: Centaurus (A3526 / XRISM)',
  },
  virgo: {
    kt: 2.35,
    sigma: 148,
    vbulk: -35,
    zfe: 0.72,
    tauw: 1.9,
    label: 'Model: Virgo / M87',
  },
  active_snapshot: {
    kt: 5.6,
    sigma: 185,
    vbulk: 40,
    zfe: 0.42,
    tauw: 1.1,
    label: 'TNG-Cluster Active Snapshot',
  },
};

const VALID_XRISM_TABS: ReadonlySet<XrismSzTabId> = new Set([
  'spectrum',
  'sz_maps',
  'hydrostatic',
  'benchmarks',
]);

const MAX_MAP_DIM = 1024;
const MAX_ERROR_LEN = 240;

const PARAM_BOUNDS: Record<'sigma' | 'kt' | 'zfe' | 'tauw' | 'vbulk' | 'exp', readonly [number, number]> = {
  sigma: [0, 600],
  kt: [1.5, 12.0],
  zfe: [0.1, 1.5],
  tauw: [0.0, 4.0],
  vbulk: [-600, 600],
  exp: [10, 500],
};

function clampFinite(raw: unknown, min: number, max: number): number | null {
  if (typeof raw === 'string' && raw.trim() === '') return null;
  if (typeof raw !== 'number' && typeof raw !== 'string') return null;
  const n = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(n)) return null;
  return Math.max(min, Math.min(max, n));
}

function isPlainRecord(val: unknown): val is Record<string, unknown> {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val);
}

function isSafeMapDim(dim: unknown): dim is number {
  return typeof dim === 'number' && Number.isInteger(dim) && dim >= 1 && dim <= MAX_MAP_DIM;
}

function isValidSpectrumResult(val: unknown): val is XrismSpectrumResult {
  if (!isPlainRecord(val)) return false;
  const obj = val;
  return (
    Array.isArray(obj.energy_rest_kev) &&
    Array.isArray(obj.counts_model) &&
    Array.isArray(obj.counts_observed) &&
    Array.isArray(obj.counts_err) &&
    Array.isArray(obj.continuum_counts) &&
    Array.isArray(obj.lines)
  );
}

function isValidSzResult(val: unknown): val is XrismSzHydrostaticResult {
  if (!isPlainRecord(val)) return false;
  const obj = val;
  return (
    Array.isArray(obj.radial_bins) &&
    Array.isArray(obj.compton_y_map) &&
    Array.isArray(obj.ksz_dt_uk_map) &&
    typeof obj.map_size === 'number' &&
    Number.isInteger(obj.map_size) &&
    obj.map_size >= 0 &&
    obj.map_size <= MAX_MAP_DIM
  );
}

function isValidBenchmarks(val: unknown): val is XrismBenchmarksBundle {
  if (!isPlainRecord(val)) return false;
  const obj = val;
  return (
    Array.isArray(obj.scaling_points) &&
    Array.isArray(obj.ym_planck_band) &&
    Array.isArray(obj.lxt_rexcess_erosita_band) &&
    Array.isArray(obj.xrism_turbulence_benchmarks) &&
    Array.isArray(obj.hydrostatic_bias_benchmarks)
  );
}

function safePct(v: unknown, digits = 1, fallback = '\u2014'): string {
  if (typeof v !== 'number' || !Number.isFinite(v)) return fallback;
  return `${(v * 100).toFixed(digits)}%`;
}

function safeErrorText(err: unknown, fallback = 'Request failed'): string {
  const raw = err instanceof Error ? err.message : typeof err === 'string' ? err : String(err ?? '');
  let cleaned = '';
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code >= 0x20 && code !== 0x7f) cleaned += raw[i];
  }
  const trimmed = cleaned.trim();
  if (!trimmed) return fallback;
  return trimmed.length > MAX_ERROR_LEN ? `${trimmed.slice(0, MAX_ERROR_LEN)}...` : trimmed;
}

function safeScheduleTimeout(fn: () => void, ms: number): number {
  if (typeof window !== 'undefined' && typeof window.setTimeout === 'function') {
    return window.setTimeout(fn, ms);
  }
  return setTimeout(fn, ms) as unknown as number;
}

function safeClearTimeout(id: number): void {
  if (typeof window !== 'undefined' && typeof window.clearTimeout === 'function') {
    window.clearTimeout(id);
    return;
  }
  clearTimeout(id as unknown as ReturnType<typeof setTimeout>);
}

function isPresetId(val: string): val is XrismPresetId {
  return Object.prototype.hasOwnProperty.call(PRESET_DEFAULTS, val);
}

function finiteAt(arr: unknown, idx: number, fallback = 0): number | null {
  if (!Array.isArray(arr) || idx < 0 || idx >= arr.length) return null;
  const v = arr[idx];
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

export class XrismSzModal {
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
  private _roTargetEl: Element | null = null;
  private backdropClickCleanup: (() => void) | null = null;
  private domCleanups: Array<() => void> = [];
  private drawRafId: number | null = null;
  private destroyed = false;
  readonly el: HTMLElement;
  private openFlag = false;
  private activeTab: XrismSzTabId = 'spectrum';
  private preset: XrismPresetId = 'perseus';
  private ktKev = 4.05;
  private sigmaTurbKms = 164;
  private vBulkKms = 0;
  private zFeSolar = 0.65;
  private tauW = 2.2;
  private exposureKs = 100;
  private editedParams = new Set<'kt' | 'sigma' | 'vbulk' | 'zfe' | 'tauw'>();

  private showComponents = true;
  private showOpticallyThin = true;
  private showPoisson = true;
  private showCcd = false;

  private specData: XrismSpectrumResult | null = null;
  private szData: XrismSzHydrostaticResult | null = null;
  private benchmarks: XrismBenchmarksBundle | null = null;
  private loading = false;
  private fetchTimer: number | null = null;
  private reqSeq = 0;
  private exportSeq = 0;

  private mainEl: HTMLElement | null = null;
  private statusEl!: HTMLElement;
  private presetSelect!: HTMLSelectElement;
  private kpiStripEl!: HTMLElement;
  private specLoadingEl!: HTMLElement;
  private lineTableBodyEl!: HTMLElement;
  private benchTableBodyEl!: HTMLElement;

  private specCanvas!: HTMLCanvasElement;
  private tszCanvas!: HTMLCanvasElement;
  private kszCanvas!: HTMLCanvasElement;
  private szRadialCanvas!: HTMLCanvasElement;
  private massCanvas!: HTMLCanvasElement;
  private biasCanvas!: HTMLCanvasElement;
  private ymCanvas!: HTMLCanvasElement;
  private lxtCanvas!: HTMLCanvasElement;

  private abortCtrl: AbortController | null = null;
  private exportAbortCtrl: AbortController | null = null;
  private needsRefresh = false;
  private resizeObserver: ResizeObserver | null = null;
  private unsubStore: (() => void) | null = null;

  constructor(private opts: XrismSzModalOptions = {}) {
    this.el = document.createElement('div');
    this.el.className = 'modal-backdrop xrism-backdrop';
    this.el.setAttribute('aria-hidden', 'true');
    this.renderShell();
    this.bindEvents();

    this.unsubStore = store.subscribe((_state, changed) => {
      if (!this.destroyed && this.openFlag && (changed.has('theme') || changed.has('colorblindSafe'))) {
        this.scheduleDraw();
      }
    });
  }

  private cancelScheduledDraw(): void {
    if (this.drawRafId === null) return;
    if (typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.drawRafId);
    }
    this.drawRafId = null;
  }

  private scheduleDraw(): void {
    if (this.destroyed || !this.openFlag) return;
    if (typeof requestAnimationFrame !== 'function') {
      this.redrawActiveTab();
      return;
    }
    this.cancelScheduledDraw();
    this.drawRafId = requestAnimationFrame(() => {
      this.drawRafId = null;
      if (this.destroyed || !this.openFlag) return;
      this.redrawActiveTab();
    });
  }

  private setBusy(busy: boolean): void {
    this.mainEl?.setAttribute?.('aria-busy', busy ? 'true' : 'false');
  }

  isOpen(): boolean {
    return this.openFlag;
  }

  open(tab?: XrismSzTabId): void {
    if (this.destroyed) return;
    if (tab && VALID_XRISM_TABS.has(tab)) this.activeTab = tab;
    this.openFlag = true;
    this.el.classList.add('open');
    this.el.setAttribute('aria-hidden', 'false');
    if (this.resizeObserver && this._roTargetEl) this.resizeObserver.observe(this._roTargetEl);
    if (!this.backdropClickCleanup) {
      this.backdropClickCleanup = bindBackdropClickGuard(this.el, () => this.close());
    }
    (this._focusTrap ??= new ModalFocusTrap(this.el, {
      onEscape: () => this.close(),
    })).activate();
    uisfx.play('popover-open');
    this.syncTabButtons();
    if (this.needsRefresh || !this.specData || !this.szData || !this.benchmarks) {
      this.needsRefresh = false;
      void this.refreshAll(!this.benchmarks);
    } else {
      this.renderKpis();
      this.scheduleDraw();
    }
    this._bindRovingTablists();
  }

  close(opts?: { silent?: boolean }): void {
    this._unbindRovingTablists();
    this.backdropClickCleanup?.();
    this.backdropClickCleanup = null;
    this.cancelScheduledDraw();
    this.resizeObserver?.disconnect();
    this._focusTrap?.deactivate({ restoreFocus: !opts?.silent });
    if (!this.openFlag) {
      this.cancelPendingRequests(true);
      this.setBusy(false);
      if (!this.specData || !this.szData) this.setColdLoadingSkeletons(false);
      return;
    }
    this.openFlag = false;
    this.cancelPendingRequests(true);
    this.setBusy(false);
    if (!this.specData || !this.szData) this.setColdLoadingSkeletons(false);
    this.el.classList.remove('open');
    this.el.setAttribute('aria-hidden', 'true');
    if (!opts?.silent) uisfx.play('popover-close');
    this.opts.onClose?.();
  }

  dispose(): void {
    this._unbindRovingTablists();
    this.backdropClickCleanup?.();
    this.backdropClickCleanup = null;
    for (const cleanup of this.domCleanups) cleanup();
    this.domCleanups = [];
    this.cancelScheduledDraw();
    this._focusTrap?.destroy();
    this._focusTrap = null;
    this.openFlag = false;
    this.destroyed = true;
    this.cancelPendingRequests(true);
    this.setBusy(false);
    if (!this.specData || !this.szData) this.setColdLoadingSkeletons(false);
    this.el?.classList?.remove('open');
    this.el?.setAttribute?.('aria-hidden', 'true');
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.unsubStore?.();
    this.unsubStore = null;
  }

  private cancelPendingRequests(markDirty = false): void {
    const hadPending = this.fetchTimer !== null || this.abortCtrl !== null;
    if (this.fetchTimer !== null) {
      safeClearTimeout(this.fetchTimer);
      this.fetchTimer = null;
    }
    this.abortCtrl?.abort();
    this.abortCtrl = null;
    this.reqSeq += 1;
    this.exportAbortCtrl?.abort();
    this.exportAbortCtrl = null;
    this.exportSeq += 1;
    if (hadPending) {
      this.loading = false;
      this.setBusy(false);
      if (markDirty) this.needsRefresh = true;
    }
  }

  private renderShell(): void {
    this.el.innerHTML = `
      <div class="xrism-card" role="dialog" aria-modal="true" aria-label="XRISM Microcalorimeter, SZ and Hydrostatic Mass Bias Lab" tabindex="-1">
        <header class="xrism-header">
          <div class="xrism-header-left">
            <span class="xrism-header-icon" aria-hidden="true">${iconSvg('explainer', 14)}</span>
            <h2 class="xrism-title">${formatMathHtml('XRISM Resolve Fe-K Microcalorimeter, SZ & Hydrostatic Bias Lab')}</h2>
            <span class="xrism-status mono" data-slot="status" role="status" aria-live="polite">Ready</span>
          </div>
          <div class="xrism-header-controls">
            <label class="xrism-preset-wrap">
              <span class="xrism-ctrl-label">Cluster</span>
              <select class="xrism-select" data-slot="preset-select" data-cursor="pointer" aria-label="Cluster preset">
                <option value="perseus">Model: Perseus (XRISM / Hitomi)</option>
                <option value="a2029">Model: Abell 2029 (XRISM PV)</option>
                <option value="coma">Model: Coma (A1656 / XRISM)</option>
                <option value="centaurus">Model: Centaurus (A3526 / XRISM)</option>
                <option value="virgo">Model: Virgo / M87</option>
                <option value="active_snapshot">TNG-Cluster Active Snapshot</option>
              </select>
            </label>
            <button type="button" class="xrism-btn" data-action="export-csv" data-cursor="pointer" data-tooltip="Export spectrum & radial profiles as CSV">
              ${iconSvg('download', 12)}<span>CSV</span>
            </button>
            <button type="button" class="xrism-btn" data-action="export-latex" data-cursor="pointer" data-tooltip="Export ApJ deluxetable* LaTeX">
              ${iconSvg('file', 12)}<span>ApJ LaTeX</span>
            </button>
            <button type="button" class="xrism-close-btn" data-action="close" data-cursor="pointer" aria-label="Close XRISM SZ Lab" data-tooltip="Close (Esc)">
              ${iconSvg('close', 14)}
            </button>
          </div>
        </header>

        <nav class="xrism-tabs" role="tablist" aria-label="XRISM and SZ analysis views">
          <button type="button" id="xrism-tab-spectrum" class="xrism-tab-btn active" role="tab" aria-selected="true" aria-controls="xrism-panel-spectrum" tabindex="0" data-tab="spectrum" data-cursor="pointer">
            <span>1. ${formatMathHtml('XRISM Resolve Fe-K (6.5–7.1 keV)')}</span>
          </button>
          <button type="button" id="xrism-tab-sz_maps" class="xrism-tab-btn" role="tab" aria-selected="false" aria-controls="xrism-panel-sz_maps" tabindex="-1" data-tab="sz_maps" data-cursor="pointer">
            <span>2. ${formatMathHtml('Compton-y tSZ & kSZ Maps')}</span>
          </button>
          <button type="button" id="xrism-tab-hydrostatic" class="xrism-tab-btn" role="tab" aria-selected="false" aria-controls="xrism-panel-hydrostatic" tabindex="-1" data-tab="hydrostatic" data-cursor="pointer">
            <span>3. ${formatMathHtml('Hydrostatic Bias $b_{\\rm HSE}(r)$ & $P_{\\rm NT}/P_{\\rm tot}$')}</span>
          </button>
          <button type="button" id="xrism-tab-benchmarks" class="xrism-tab-btn" role="tab" aria-selected="false" aria-controls="xrism-panel-benchmarks" tabindex="-1" data-tab="benchmarks" data-cursor="pointer">
            <span>4. ${formatMathHtml('$Y_{500}$–$M_{500}$ & $L_X$–$T_X$ Benchmarks')}</span>
          </button>
        </nav>

        <div class="xrism-body">
          <aside class="xrism-sidebar" aria-label="Microcalorimeter and ICM parameters">
            <div class="xrism-section-head">ICM &amp; Microcalorimeter Controls</div>

            <div class="xrism-slider-row">
              <div class="xrism-slider-head">
                <label for="xrism-sigma">${formatMathHtml('Turbulence $\\sigma_{\\rm turb}$')}</label>
                <span class="mono" data-val="sigma">164 km s<sup>&minus;1</sup></span>
              </div>
              <input id="xrism-sigma" type="range" min="0" max="600" step="5" value="164" data-param="sigma" data-cursor="pointer" />
            </div>

            <div class="xrism-slider-row">
              <div class="xrism-slider-head">
                <label for="xrism-kt">${formatMathHtml('Temperature $k_B T$')}</label>
                <span class="mono" data-val="kt">4.05 keV</span>
              </div>
              <input id="xrism-kt" type="range" min="1.5" max="12.0" step="0.05" value="4.05" data-param="kt" data-cursor="pointer" />
            </div>

            <div class="xrism-slider-row">
              <div class="xrism-slider-head">
                <label for="xrism-zfe">${formatMathHtml('Iron Abundance $Z_{\\rm Fe}$')}</label>
                <span class="mono" data-val="zfe">0.65 Z<sub>&#8857;</sub></span>
              </div>
              <input id="xrism-zfe" type="range" min="0.10" max="1.50" step="0.05" value="0.65" data-param="zfe" data-cursor="pointer" />
            </div>

            <div class="xrism-slider-row">
              <div class="xrism-slider-head">
                <label for="xrism-tauw">${formatMathHtml('Resonance Scattering $\\tau_w$')}</label>
                <span class="mono" data-val="tauw">2.20</span>
              </div>
              <input id="xrism-tauw" type="range" min="0.0" max="4.0" step="0.1" value="2.2" data-param="tauw" data-cursor="pointer" />
            </div>

            <div class="xrism-slider-row">
              <div class="xrism-slider-head">
                <label for="xrism-vbulk">${formatMathHtml('Bulk Velocity $v_{\\rm bulk}$')}</label>
                <span class="mono" data-val="vbulk">+0 km s<sup>&minus;1</sup></span>
              </div>
              <input id="xrism-vbulk" type="range" min="-600" max="600" step="10" value="0" data-param="vbulk" data-cursor="pointer" />
            </div>

            <div class="xrism-slider-row">
              <div class="xrism-slider-head">
                <label for="xrism-exp">XRISM Exposure Time</label>
                <span class="mono" data-val="exp">100 ks</span>
              </div>
              <input id="xrism-exp" type="range" min="10" max="500" step="10" value="100" data-param="exp" data-cursor="pointer" />
            </div>

            <div class="xrism-section-head">Spectral Overlays</div>
            <div class="xrism-toggles">
              <label class="xrism-check" data-cursor="pointer">
                <input type="checkbox" data-toggle="components" data-cursor="pointer" checked />
                <span>${formatMathHtml('Fe XXV ($w, x, y, z$) & Fe XXVI (Ly$\\alpha_{1,2}$)')}</span>
              </label>
              <label class="xrism-check" data-cursor="pointer">
                <input type="checkbox" data-toggle="thin" data-cursor="pointer" checked />
                <span>${formatMathHtml('Optically Thin Reference ($\\tau_w = 0$)')}</span>
              </label>
              <label class="xrism-check" data-cursor="pointer">
                <input type="checkbox" data-toggle="poisson" data-cursor="pointer" checked />
                <span>Deterministic Poisson Counts</span>
              </label>
              <label class="xrism-check" data-cursor="pointer">
                <input type="checkbox" data-toggle="ccd" data-cursor="pointer" />
                <span>Chandra ACIS CCD (130 eV) Overlay</span>
              </label>
            </div>

            <div class="xrism-physics-box">
              <div class="xrism-physics-title">Core Relations</div>
              <div class="xrism-eq">${formatMathHtml('$P_{\\rm NT}/P_{\\rm tot} = \\mu m_p \\sigma_{\\rm turb}^2 / (k_B T + \\mu m_p \\sigma_{\\rm turb}^2)$')}</div>
              <div class="xrism-eq">${formatMathHtml('$1 - b(r) = M_{\\rm HSE}(r) / M_{\\rm true}(r)$')}</div>
              <div class="xrism-eq">${formatMathHtml('$y = (\\sigma_T / m_e c^2)\\,∫\\,n_e k_B T_e\\,dl$')}</div>
            </div>
          </aside>

          <main class="xrism-main">
            <div class="xrism-kpi-strip" data-slot="kpi-strip">
              <div style="grid-column: 1 / -1;">
                ${renderSkeletonCardStack({
                  label: 'Loading XRISM and SZ cluster KPIs',
                  cards: [{ titleWidth: 42, lineWidths: [76], compact: true }],
                })}
              </div>
            </div>

            <!-- Tab 1: XRISM Resolve Fe-K Microcalorimeter -->
            <section id="xrism-panel-spectrum" class="xrism-panel active" role="tabpanel" aria-labelledby="xrism-tab-spectrum" data-panel="spectrum">
              <div class="xrism-canvas-wrap xrism-spec-wrap">
                <canvas role="img" class="xrism-canvas" data-canvas="spectrum" data-cursor="crosshair" aria-label="Xrism Sz spectrum plot"></canvas>
                <div data-slot="xrism-spec-loading" style="position:absolute;inset:0;display:flex;align-items:center;justify-content:center;padding:16px;pointer-events:none;">
                  ${renderSkeletonCardStack({
                    label: 'Synthesizing XRISM Resolve Fe-K spectrum',
                    cards: [{ titleWidth: 48, lineWidths: [82, 64] }],
                  })}
                </div>
              </div>
              <div class="xrism-table-wrap">
                <table class="xrism-table" aria-label="Fe-K microcalorimeter line parameters">
                  <thead>
                    <tr>
                      <th>Transition</th>
                      <th>${formatMathHtml('Rest $E_0$ (keV)')}</th>
                      <th>${formatMathHtml('Obs $E$ (keV)')}</th>
                      <th>${formatMathHtml('$\\sigma_{\\rm th}$ (eV)')}</th>
                      <th>${formatMathHtml('$\\sigma_{\\rm turb}$ (eV)')}</th>
                      <th>Total FWHM (eV)</th>
                      <th>${formatMathHtml('$p_{\\rm esc}(\\tau_w)$')}</th>
                      <th>Counts</th>
                    </tr>
                  </thead>
                  <tbody data-slot="line-table">
                    <tr>
                      <td colspan="8">
                        ${renderSkeletonLines({
                          label: 'Loading Fe-K microcalorimeter line table',
                          widths: [72, 86, 60],
                        })}
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </section>

            <!-- Tab 2: Compton-y tSZ & kSZ Maps -->
            <section id="xrism-panel-sz_maps" class="xrism-panel" role="tabpanel" aria-labelledby="xrism-tab-sz_maps" data-panel="sz_maps" hidden>
              <div class="xrism-grid-2">
                <div class="xrism-canvas-card">
                  <div class="xrism-card-title">${formatMathHtml('Thermal SZ Compton-$y$ Map ($\\log_{10} y$)')}</div>
                  <div class="xrism-canvas-wrap xrism-map-wrap">
                    <canvas role="img" class="xrism-canvas" data-canvas="tsz" data-cursor="crosshair" aria-label="Xrism Sz tsz plot"></canvas>
                  </div>
                </div>
                <div class="xrism-canvas-card">
                  <div class="xrism-card-title">${formatMathHtml('Kinematic SZ $\\Delta T_{\\rm kSZ}$ Map ($\\mu$K)')}</div>
                  <div class="xrism-canvas-wrap xrism-map-wrap">
                    <canvas role="img" class="xrism-canvas" data-canvas="ksz" data-cursor="crosshair" aria-label="Xrism Sz ksz plot"></canvas>
                  </div>
                </div>
              </div>
              <div class="xrism-canvas-card xrism-radial-card">
                <div class="xrism-card-title">${formatMathHtml('Radial Compton-$y(R)$ vs Analytical $\\beta$-Model & $|\\Delta T_{\\rm kSZ}(R)|$')}</div>
                <div class="xrism-canvas-wrap xrism-radial-wrap">
                  <canvas role="img" class="xrism-canvas" data-canvas="sz-radial" data-cursor="crosshair" aria-label="Xrism Sz sz radial profile plot"></canvas>
                </div>
              </div>
            </section>

            <!-- Tab 3: Hydrostatic Mass Bias & P_NT/P_tot -->
            <section id="xrism-panel-hydrostatic" class="xrism-panel" role="tabpanel" aria-labelledby="xrism-tab-hydrostatic" data-panel="hydrostatic" hidden>
              <div class="xrism-grid-2 xrism-grid-tall">
                <div class="xrism-canvas-card">
                  <div class="xrism-card-title">${formatMathHtml('Enclosed Mass $M_{\\rm true}(r)$ vs Hydrostatic $M_{\\rm HSE}(r)$')}</div>
                  <div class="xrism-canvas-wrap xrism-tall-wrap">
                    <canvas role="img" class="xrism-canvas" data-canvas="mass" data-cursor="crosshair" aria-label="Xrism Sz mass plot"></canvas>
                  </div>
                </div>
                <div class="xrism-canvas-card">
                  <div class="xrism-card-title">${formatMathHtml('Hydrostatic Bias $1 - b(r)$ & Non-Thermal Support $P_{\\rm NT}/P_{\\rm tot}(r)$')}</div>
                  <div class="xrism-canvas-wrap xrism-tall-wrap">
                    <canvas role="img" class="xrism-canvas" data-canvas="bias" data-cursor="crosshair" aria-label="Xrism Sz bias plot"></canvas>
                  </div>
                </div>
              </div>
            </section>

            <!-- Tab 4: Y500-M500 & Lx-Tx Benchmarks -->
            <section id="xrism-panel-benchmarks" class="xrism-panel" role="tabpanel" aria-labelledby="xrism-tab-benchmarks" data-panel="benchmarks" hidden>
              <div class="xrism-grid-2">
                <div class="xrism-canvas-card">
                  <div class="xrism-card-title">${formatMathHtml('$Y_{500}$–$M_{500}$ Scaling (Planck / ACT / SPT / XRISM)')}</div>
                  <div class="xrism-canvas-wrap xrism-bench-wrap">
                    <canvas role="img" class="xrism-canvas" data-canvas="ym" data-cursor="crosshair" aria-label="Xrism Sz ym plot"></canvas>
                  </div>
                </div>
                <div class="xrism-canvas-card">
                  <div class="xrism-card-title">${formatMathHtml('$L_X$–$T_X$ Scaling (REXCESS / eROSITA / XRISM)')}</div>
                  <div class="xrism-canvas-wrap xrism-bench-wrap">
                    <canvas role="img" class="xrism-canvas" data-canvas="lxt" data-cursor="crosshair" aria-label="Xrism Sz lxt plot"></canvas>
                  </div>
                </div>
              </div>
              <div class="xrism-table-wrap">
                <table class="xrism-table" aria-label="XRISM and SZ cluster benchmarks">
                  <thead>
                    <tr>
                      <th>Cluster / Survey</th>
                      <th>Mission / Method</th>
                      <th>${formatMathHtml('$\\sigma_{\\rm turb}$ (km s$^{-1}$)')}</th>
                      <th>${formatMathHtml('$P_{\\rm NT}/P_{\\rm tot}$ / $1 - b$')}</th>
                      <th>Reference</th>
                    </tr>
                  </thead>
                  <tbody data-slot="bench-table">
                    <tr>
                      <td colspan="5">
                        ${renderSkeletonLines({
                          label: 'Loading XRISM and SZ cluster benchmarks',
                          widths: [68, 82, 54],
                        })}
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </section>
          </main>
        </div>
      </div>
    `;

    this.mainEl = this.el.querySelector('.xrism-main');
    this.statusEl = this.el.querySelector('[data-slot="status"]')!;
    this.presetSelect = this.el.querySelector('[data-slot="preset-select"]')!;
    this.kpiStripEl = this.el.querySelector('[data-slot="kpi-strip"]')!;
    this.specLoadingEl = this.el.querySelector('[data-slot="xrism-spec-loading"]')!;
    this.lineTableBodyEl = this.el.querySelector('[data-slot="line-table"]')!;
    this.benchTableBodyEl = this.el.querySelector('[data-slot="bench-table"]')!;

    this.specCanvas = this.el.querySelector('[data-canvas="spectrum"]')!;
    this.tszCanvas = this.el.querySelector('[data-canvas="tsz"]')!;
    this.kszCanvas = this.el.querySelector('[data-canvas="ksz"]')!;
    this.szRadialCanvas = this.el.querySelector('[data-canvas="sz-radial"]')!;
    this.massCanvas = this.el.querySelector('[data-canvas="mass"]')!;
    this.biasCanvas = this.el.querySelector('[data-canvas="bias"]')!;
    this.ymCanvas = this.el.querySelector('[data-canvas="ym"]')!;
    this.lxtCanvas = this.el.querySelector('[data-canvas="lxt"]')!;
  }

  private on(target: EventTarget | null | undefined, type: string, handler: EventListener): void {
    if (!target || typeof target.addEventListener !== 'function') return;
    target.addEventListener(type, handler);
    this.domCleanups.push(() => {
      if (typeof target.removeEventListener === 'function') {
        target.removeEventListener(type, handler);
      }
    });
  }

  private bindEvents(): void {
    this.on(this.el.querySelector('[data-action="close"]'), 'click', () => {
      if (!this.destroyed) this.close();
    });
    this.on(this.el.querySelector('[data-action="export-csv"]'), 'click', () => {
      if (!this.destroyed) void this.handleExport('csv');
    });
    this.on(this.el.querySelector('[data-action="export-latex"]'), 'click', () => {
      if (!this.destroyed) void this.handleExport('latex');
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((btn) => {
      this.on(btn, 'click', () => {
        if (this.destroyed) return;
        const tab = btn.dataset.tab as XrismSzTabId;
        if (!tab || !VALID_XRISM_TABS.has(tab) || tab === this.activeTab) return;
        uisfx.play('select');
        this.activeTab = tab;
        this.syncTabButtons();
        this.renderKpis();
        this.scheduleDraw();
      });
    });

    this.on(this.presetSelect, 'change', () => {
      if (this.destroyed || !this.presetSelect) return;
      const next = this.presetSelect.value;
      if (!isPresetId(next)) return;
      uisfx.play('select');
      this.applyPresetDefaults(next);
      void this.refreshAll(false);
    });

    const bindSlider = (
      param: 'sigma' | 'kt' | 'zfe' | 'tauw' | 'vbulk' | 'exp',
      setter: (v: number) => void,
    ) => {
      const input = this.el.querySelector<HTMLInputElement>(`[data-param="${param}"]`);
      if (!input) return;
      const [min, max] = PARAM_BOUNDS[param];
      this.on(input, 'input', () => {
        if (this.destroyed) return;
        const clamped = clampFinite(input.value, min, max);
        if (clamped === null) {
          this.syncSliderInputs();
          return;
        }
        if (String(clamped) !== input.value && Number(input.value) !== clamped) {
          input.value = String(clamped);
        }
        setter(clamped);
        this.syncSliderReadouts();
        this.scheduleFetch();
      });
    };

    bindSlider('sigma', (v) => {
      this.sigmaTurbKms = v;
      this.editedParams.add('sigma');
    });
    bindSlider('kt', (v) => {
      this.ktKev = v;
      this.editedParams.add('kt');
    });
    bindSlider('zfe', (v) => {
      this.zFeSolar = v;
      this.editedParams.add('zfe');
    });
    bindSlider('tauw', (v) => {
      this.tauW = v;
      this.editedParams.add('tauw');
    });
    bindSlider('vbulk', (v) => {
      this.vBulkKms = v;
      this.editedParams.add('vbulk');
    });
    bindSlider('exp', (v) => (this.exposureKs = v));

    const bindToggle = (name: string, setter: (checked: boolean) => void) => {
      const box = this.el.querySelector<HTMLInputElement>(`[data-toggle="${name}"]`);
      if (!box) return;
      this.on(box, 'change', () => {
        if (this.destroyed) return;
        uisfx.play('click');
        setter(Boolean(box.checked));
        this.redrawActiveTab();
      });
    };

    bindToggle('components', (v) => (this.showComponents = v));
    bindToggle('thin', (v) => (this.showOpticallyThin = v));
    bindToggle('poisson', (v) => (this.showPoisson = v));
    bindToggle('ccd', (v) => (this.showCcd = v));

    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => {
        if (!this.destroyed && this.openFlag) this.scheduleDraw();
      });
      const mainEl = this.el.querySelector('.xrism-main');
      if (mainEl) this._roTargetEl = mainEl;
    }
  }

  private applyPresetDefaults(preset: XrismPresetId): void {
    if (!isPresetId(preset)) return;
    this.preset = preset;
    this.editedParams.clear();
    const d = PRESET_DEFAULTS[preset];
    this.ktKev = d.kt;
    this.sigmaTurbKms = d.sigma;
    this.vBulkKms = d.vbulk;
    this.zFeSolar = d.zfe;
    this.tauW = d.tauw;

    this.syncSliderInputs();
    this.syncSliderReadouts();
  }

  private syncSliderInputs(): void {
    const setInput = (param: string, val: number) => {
      const el = this.el?.querySelector<HTMLInputElement>(`[data-param="${param}"]`);
      if (el && Number.isFinite(val)) el.value = String(val);
    };
    setInput('sigma', this.sigmaTurbKms);
    setInput('kt', this.ktKev);
    setInput('zfe', this.zFeSolar);
    setInput('tauw', this.tauW);
    setInput('vbulk', this.vBulkKms);
    setInput('exp', this.exposureKs);
  }

  private syncSliderReadouts(): void {
    const setHtml = (key: string, html: string) => {
      const node = this.el?.querySelector(`[data-val="${key}"]`);
      if (node) node.innerHTML = html;
    };
    setHtml('sigma', `${safeRoundLocale(this.sigmaTurbKms)} km s<sup>&minus;1</sup>`);
    setHtml('kt', `${safeFixed(this.ktKev, 2)} keV`);
    setHtml('zfe', `${safeFixed(this.zFeSolar, 2)} Z<sub>&#8857;</sub>`);
    setHtml('tauw', safeFixed(this.tauW, 2));
    const vBulkHtml = Number.isFinite(this.vBulkKms)
      ? `${this.vBulkKms < 0 ? '&minus;' : '+'}${Math.abs(Math.round(this.vBulkKms))} km s<sup>&minus;1</sup>`
      : '\u2014';
    setHtml('vbulk', vBulkHtml);
    setHtml('exp', `${safeRoundLocale(this.exposureKs)} ks`);
  }

  private syncTabButtons(): void {
    if (typeof this.el?.querySelectorAll !== 'function') return;
    const tabs = Array.from(this.el.querySelectorAll<HTMLButtonElement>('[data-tab]'));
    syncRovingTablistState(tabs, (btn) => btn.dataset.tab === this.activeTab);
    this.el.querySelectorAll<HTMLElement>('[data-panel]').forEach((panel) => {
      const active = panel.dataset.panel === this.activeTab;
      panel.classList.toggle('active', active);
      panel.hidden = !active;
    });
  }

  private scheduleFetch(): void {
    if (this.destroyed) return;
    if (this.fetchTimer !== null) safeClearTimeout(this.fetchTimer);
    this.fetchTimer = safeScheduleTimeout(() => {
      this.fetchTimer = null;
      if (this.destroyed) return;
      void this.refreshAll(false);
    }, 90);
  }

  private buildSpectrumPayload(): Record<string, unknown> {
    const isSnap = this.preset === 'active_snapshot';
    const payload: Record<string, unknown> = {
      preset: this.preset,
      exposure_ks: this.exposureKs,
      fwhm_lsf_ev: 5.0,
    };
    if (!isSnap || this.editedParams.has('kt')) payload.kt_kev = this.ktKev;
    if (!isSnap || this.editedParams.has('sigma')) payload.sigma_turb_kms = this.sigmaTurbKms;
    if (!isSnap || this.editedParams.has('vbulk')) payload.v_bulk_kms = this.vBulkKms;
    if (!isSnap || this.editedParams.has('zfe')) payload.z_fe_solar = this.zFeSolar;
    if (!isSnap || this.editedParams.has('tauw')) payload.tau_w = this.tauW;
    return payload;
  }

  private buildSzPayload(): Record<string, unknown> {
    const isSnap = this.preset === 'active_snapshot';
    const payload: Record<string, unknown> = {
      preset: this.preset,
      map_size: 80,
      n_radial_bins: 36,
    };
    if (!isSnap || this.editedParams.has('kt')) payload.kt_kev = this.ktKev;
    if (!isSnap || this.editedParams.has('sigma')) payload.sigma_turb_kms = this.sigmaTurbKms;
    if (!isSnap || this.editedParams.has('vbulk')) payload.v_bulk_kms = this.vBulkKms;
    return payload;
  }

  private setColdLoadingSkeletons(active: boolean): void {
    if (this.specLoadingEl) {
      this.specLoadingEl.hidden = !active;
      if (this.specLoadingEl.style) {
        this.specLoadingEl.style.display = active ? 'flex' : 'none';
      }
    }
    if (!this.specData || !this.szData) {
      if (this.kpiStripEl) {
        this.kpiStripEl.innerHTML = active
          ? `<div style="grid-column: 1 / -1;">${renderSkeletonCardStack({
              label: 'Loading XRISM and SZ cluster KPIs',
              cards: [{ titleWidth: 42, lineWidths: [76], compact: true }],
            })}</div>`
          : '';
      }
    }
    if (!this.specData && this.lineTableBodyEl) {
      this.lineTableBodyEl.innerHTML = active
        ? `<tr><td colspan="8">${renderSkeletonLines({
            label: 'Loading Fe-K microcalorimeter line table',
            widths: [72, 86, 60],
          })}</td></tr>`
        : '';
    }
    if (!this.benchmarks && this.benchTableBodyEl) {
      this.benchTableBodyEl.innerHTML = active
        ? `<tr><td colspan="5">${renderSkeletonLines({
            label: 'Loading XRISM and SZ cluster benchmarks',
            widths: [68, 82, 54],
          })}</td></tr>`
        : '';
    }
  }

  private async refreshAll(includeBenchmarks: boolean): Promise<void> {
    if (this.destroyed) return;
    this.abortCtrl?.abort();
    const ctrl = new AbortController();
    this.abortCtrl = ctrl;
    this.needsRefresh = false;
    const seq = ++this.reqSeq;
    this.loading = true;
    this.setBusy(true);
    if (this.statusEl) this.statusEl.textContent = 'Synthesizing...';
    if (!this.specData || !this.szData) {
      this.setColdLoadingSkeletons(true);
    }

    try {
      const specReq = fetch(`${API_BASE}/api/xrism/spectrum`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: ctrl.signal,
        body: JSON.stringify(this.buildSpectrumPayload()),
      }).then(async (r) => {
        if (!r.ok) {
          const errBody = (await r.json().catch(() => null)) as { error?: unknown } | null;
          const detail = typeof errBody?.error === 'string' && errBody.error.trim() ? `: ${errBody.error.trim()}` : '';
          throw new Error(`Spectrum HTTP ${r.status}${detail}`);
        }
        const json = await r.json();
        if (!isValidSpectrumResult(json)) {
          throw new Error('Malformed spectrum response payload');
        }
        return json;
      });

      const szReq = fetch(`${API_BASE}/api/xrism/sz-hydrostatic`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: ctrl.signal,
        body: JSON.stringify(this.buildSzPayload()),
      }).then(async (r) => {
        if (!r.ok) {
          const errBody = (await r.json().catch(() => null)) as { error?: unknown } | null;
          const detail = typeof errBody?.error === 'string' && errBody.error.trim() ? `: ${errBody.error.trim()}` : '';
          throw new Error(`SZ/HSE HTTP ${r.status}${detail}`);
        }
        const json = await r.json();
        if (!isValidSzResult(json)) {
          throw new Error('Malformed SZ/HSE response payload');
        }
        return json;
      });

      const benchReq =
        includeBenchmarks || !this.benchmarks
          ? fetch(`${API_BASE}/api/xrism/benchmarks`, { signal: ctrl.signal }).then(async (r) => {
              if (!r.ok) {
                const errBody = (await r.json().catch(() => null)) as { error?: unknown } | null;
                const detail = typeof errBody?.error === 'string' && errBody.error.trim() ? `: ${errBody.error.trim()}` : '';
                throw new Error(`Benchmarks HTTP ${r.status}${detail}`);
              }
              const json = await r.json();
              if (!isValidBenchmarks(json)) {
                throw new Error('Malformed benchmarks response payload');
              }
              return json;
            })
          : Promise.resolve(this.benchmarks);

      const [spec, sz, bench] = await Promise.all([specReq, szReq, benchReq]);
      if (this.destroyed || ctrl.signal.aborted || seq !== this.reqSeq) return;

      this.specData = spec;
      this.szData = sz;
      setLabRefusal(this.el, '.xrism-main', null);
      this.benchmarks = bench;
      this.setColdLoadingSkeletons(false);
      if (this.preset === 'active_snapshot') {
        if (!this.editedParams.has('kt') && Number.isFinite(spec.kt_kev)) {
          this.ktKev = spec.kt_kev;
        }
        if (!this.editedParams.has('sigma') && Number.isFinite(spec.sigma_turb_kms)) {
          this.sigmaTurbKms = spec.sigma_turb_kms;
        }
        if (!this.editedParams.has('vbulk') && Number.isFinite(spec.v_bulk_kms)) {
          this.vBulkKms = spec.v_bulk_kms;
        }
        if (!this.editedParams.has('zfe') && Number.isFinite(spec.z_fe_solar)) {
          this.zFeSolar = spec.z_fe_solar;
        }
        if (!this.editedParams.has('tauw') && Number.isFinite(spec.tau_w)) {
          this.tauW = spec.tau_w;
        }
        this.syncSliderInputs();
        this.syncSliderReadouts();
      }
      this.loading = false;
      this.setBusy(false);
      const totalElapsed =
        Number.isFinite(spec.elapsed_ms) && Number.isFinite(sz.elapsed_ms)
          ? spec.elapsed_ms + sz.elapsed_ms
          : null;
      if (this.statusEl) {
        this.statusEl.textContent =
          totalElapsed !== null ? `Resolve 5 eV, ${totalElapsed.toFixed(1)} ms` : 'Resolve 5 eV';
      }

      this.renderKpis();
      this.renderLineTable();
      this.renderBenchmarkTable();
      this.scheduleDraw();
    } catch (err) {
      if (this.destroyed || ctrl.signal.aborted || seq !== this.reqSeq) return;
      ctrl.abort();
      this.loading = false;
      this.setBusy(false);
      this.setColdLoadingSkeletons(false);
      const msg = safeErrorText(err);
      this.specData = null;
      this.szData = null;
      setLabRefusal(this.el, '.xrism-main', msg);
      if (this.statusEl) this.statusEl.textContent = `Error: ${msg}`;
    } finally {
      if (this.abortCtrl === ctrl) this.abortCtrl = null;
    }
  }

  private async handleExport(format: 'csv' | 'latex'): Promise<void> {
    if (this.destroyed) return;
    uisfx.play('click');
    this.exportAbortCtrl?.abort();
    const ctrl = new AbortController();
    this.exportAbortCtrl = ctrl;
    const seq = ++this.exportSeq;
    try {
      const resp = await fetch(`${API_BASE}/api/xrism/export`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: ctrl.signal,
        body: JSON.stringify({
          format,
          scope: 'combined',
          spectrum: this.buildSpectrumPayload(),
          sz_hydrostatic: this.buildSzPayload(),
        }),
      });
      if (this.destroyed || ctrl.signal.aborted || seq !== this.exportSeq) return;
      if (!resp.ok) {
        const errBody = (await resp.json().catch(() => null)) as { error?: unknown } | null;
        const detail = typeof errBody?.error === 'string' && errBody.error.trim() ? `: ${errBody.error.trim()}` : '';
        throw new Error(`HTTP ${resp.status}${detail}`);
      }
      const data = (await resp.json().catch(() => null)) as { filename?: unknown; content?: unknown } | null;
      if (!isPlainRecord(data) || typeof data.content !== 'string' || typeof data.filename !== 'string') {
        throw new Error('Malformed export response payload');
      }
      if (data.content.length === 0) {
        throw new Error('Empty export response payload');
      }
      const safeName = sanitizeExportFilename(
        data.filename,
        format === 'csv' ? 'xrism_sz_export.csv' : 'xrism_sz_export.tex',
      );
      downloadTextFile(
        data.content,
        safeName,
        format === 'csv' ? 'text/csv;charset=utf-8' : 'application/x-tex;charset=utf-8',
      );
      this.opts.onNotify?.(
        format === 'csv' ? 'Exported XRISM / SZ CSV' : 'Exported ApJ LaTeX Table',
        safeName,
      );
    } catch (err) {
      if (this.destroyed || ctrl.signal.aborted || seq !== this.exportSeq) return;
      const msg = safeErrorText(err);
      this.opts.onNotify?.('Export failed', msg);
    } finally {
      if (this.exportAbortCtrl === ctrl) this.exportAbortCtrl = null;
    }
  }

  private renderKpis(): void {
    if (!this.kpiStripEl) return;
    const s = this.specData;
    const h = this.szData;
    if (!s || !h) {
      if (this.loading) {
        this.kpiStripEl.innerHTML = `<div style="grid-column: 1 / -1;">${renderSkeletonCardStack({
          label: 'Loading XRISM and SZ cluster KPIs',
          cards: [{ titleWidth: 42, lineWidths: [76], compact: true }],
        })}</div>`;
      } else {
        this.kpiStripEl.innerHTML = '';
      }
      return;
    }

    let cards: Array<{ label: string; value: string; sub: string }> = [];
    if (this.activeTab === 'spectrum') {
      cards = [
        {
          label: formatMathHtml('Recovered $\\sigma_{\\rm turb}$'),
          value: formatMathHtml(`${safeFixed(s.recovered_sigma_turb_kms, 1)} km/s`),
          sub: `FWHM ${safeFixed(s.recovered_fwhm_ev, 2)} eV (err ${safeFixed(s.fwhm_recovery_error_pct, 2)}%)`,
        },
        {
          label: formatMathHtml('$P_{\\rm NT}/P_{\\rm tot}$'),
          value: safePct(s.p_nt_over_p_tot, 1),
          sub: formatMathHtml(`$M_{\\rm 1D} = ${safeFixed(s.mach_1d, 2)}$, $c_s = ${safeRoundLocale(s.sound_speed_kms)}$ km/s`),
        },
        {
          label: formatMathHtml('Resonance $w/z$ Ratio'),
          value: safeFixed(s.w_to_z_ratio, 2),
          sub: formatMathHtml(
            `Thin ${safeFixed(s.w_to_z_optically_thin, 2)}, ${
              Number.isFinite(s.resonance_suppression_frac)
                ? `\u2212${safePct(s.resonance_suppression_frac, 0)}`
                : '\u2014'
            } at $\\tau_w=${safeFixed(s.tau_w, 1)}$`,
          ),
        },
        {
          label: formatMathHtml('Fe XXVI / Fe XXV'),
          value: safeFixed(s.fe26_to_fe25_ratio, 3),
          sub: formatMathHtml(`$k_B T = ${safeFixed(s.kt_kev, 2)}$ keV, $Z_{\\rm Fe} = ${safeFixed(s.z_fe_solar, 2)}\\,Z_\\odot$`),
        },
        {
          label: 'Fe-K Photon Budget',
          value: `${safeRoundLocale(s.fe_k_line_counts)} cts`,
          sub: `${safeRoundLocale(s.exposure_ks)} ks, z = ${safeFixed(s.redshift, 4)}`,
        },
      ];
    } else if (this.activeTab === 'sz_maps') {
      cards = [
        {
          label: formatMathHtml('Peak Compton-$y_0$'),
          value: `${safeScaledFixed(h.y_peak, 1e4, 2)} &times; 10<sup>&minus;4</sup>`,
          sub: formatMathHtml(`$n_{e,0} = ${safeFixed(h.ne0_cm3, 3)}$ cm^-3`),
        },
        {
          label: formatMathHtml('Integrated $Y_{500}$'),
          value: `${safeScaledFixed(h.y500_mpc2, 1e5, 2)} &times; 10<sup>&minus;5</sup> Mpc<sup>2</sup>`,
          sub: formatMathHtml(`$R_{500} = ${safeRoundLocale(h.r500_kpc)}$ kpc`),
        },
        {
          label: formatMathHtml('Peak $|\\Delta T_{\\rm kSZ}|$'),
          value: `${safeFixed(h.ksz_abs_max_uk, 1)} &mu;K`,
          sub: formatMathHtml(`$\\sigma_{\\rm turb} = ${safeRoundLocale(h.sigma_turb_kms)}$ km/s`),
        },
        {
          label: formatMathHtml('X-Ray Luminosity $L_X$'),
          value: `${safeScaledFixed(h.lx_erg_s, 1e-44, 2)} &times; 10<sup>44</sup> erg s<sup>&minus;1</sup>`,
          sub: formatMathHtml(`$\\beta = ${safeFixed(h.beta, 2)}$, $r_c = ${safeRoundLocale(h.rc_kpc)}$ kpc`),
        },
      ];
    } else if (this.activeTab === 'hydrostatic') {
      cards = [
        {
          label: formatMathHtml('Mass Bias $1 - b_{500}$'),
          value: safeFixed(h.one_minus_b_500, 3),
          sub: formatMathHtml(`$b_{\\rm HSE} = ${safePct(h.b_hse_500, 1).replace(/%/g, '\\%')}$ at $R_{500}$`),
        },
        {
          label: formatMathHtml('True Mass $M_{500,\\rm true}$'),
          value: `${safeScaledFixed(h.m500_true_msun, 1e-14, 2)} &times; 10<sup>14</sup> M<sub>&#8857;</sub>`,
          sub: formatMathHtml(`$R_{500} = ${safeRoundLocale(h.r500_kpc)}$ kpc`),
        },
        {
          label: formatMathHtml('HSE Mass $M_{500,\\rm HSE}$'),
          value: `${safeScaledFixed(h.m500_hse_msun, 1e-14, 2)} &times; 10<sup>14</sup> M<sub>&#8857;</sub>`,
          sub: 'Thermal pressure only',
        },
        {
          label: formatMathHtml('Core vs $R_{500}$ $P_{\\rm NT}/P_{\\rm tot}$'),
          value: `${safePct(h.p_nt_frac_core, 1)} &rarr; ${safePct(h.p_nt_frac_r500, 1)}`,
          sub: 'Radial turbulent support profile',
        },
      ];
    } else {
      const suiteCount = Array.isArray(this.benchmarks?.scaling_points)
        ? this.benchmarks.scaling_points.length
        : 0;
      cards = [
        {
          label: 'Active Cluster',
          value: escapeHtml(String(h.preset_label ?? '\u2014')),
          sub: `z = ${safeFixed(h.redshift, 4)}`,
        },
        {
          label: formatMathHtml('$M_{500}$ & $Y_{500}$'),
          value: `${safeScaledFixed(h.m500_true_msun, 1e-14, 2)} &times; 10<sup>14</sup> M<sub>&#8857;</sub>`,
          sub: formatMathHtml(`$Y_{500} = ${safeScaledFixed(h.y500_mpc2, 1e5, 2)} \\times 10^{-5}$ Mpc^2`),
        },
        {
          label: formatMathHtml('$L_X$ & $k_B T$'),
          value: `${safeScaledFixed(h.lx_erg_s, 1e-44, 2)} &times; 10<sup>44</sup> erg s<sup>&minus;1</sup>`,
          sub: formatMathHtml(`$k_B T = ${safeFixed(h.kt_kev, 2)}$ keV`),
        },
        {
          label: 'Benchmark Suites',
          value: `${suiteCount} Clusters`,
          sub: 'Planck / ACT / SPT / eROSITA / XRISM',
        },
      ];
    }

    this.kpiStripEl.innerHTML = cards
      .map(
        (c) => `
      <div class="xrism-kpi">
        <div class="xrism-kpi-label">${c.label}</div>
        <div class="xrism-kpi-val mono">${c.value}</div>
        <div class="xrism-kpi-sub">${c.sub}</div>
      </div>`,
      )
      .join('');
  }

  private renderLineTable(): void {
    const s = this.specData;
    if (!s || !this.lineTableBodyEl) return;
    const lines = Array.isArray(s.lines)
      ? s.lines.filter((ln): ln is XrismFeLineInfo => isPlainRecord(ln))
      : [];
    this.lineTableBodyEl.innerHTML = lines
      .map(
        (ln) => `
      <tr>
        <td><strong>${escapeHtml(String(ln.label ?? ''))}</strong></td>
        <td class="mono">${safeFixed(ln.rest_energy_kev, 4)}</td>
        <td class="mono">${safeFixed(ln.obs_energy_kev, 4)}</td>
        <td class="mono">${safeFixed(ln.thermal_sigma_ev, 2)}</td>
        <td class="mono">${safeFixed(ln.turb_sigma_ev, 2)}</td>
        <td class="mono">${safeFixed(ln.total_fwhm_ev, 2)}</td>
        <td class="mono">${safeFixed(ln.escape_fraction, 3)}</td>
        <td class="mono">${safeRoundLocale(ln.integrated_counts)}</td>
      </tr>`,
      )
      .join('');
  }

  private renderBenchmarkTable(): void {
    const bm = this.benchmarks;
    if (!bm || !this.benchTableBodyEl) return;
    const rows: string[] = [];
    const turbBench = Array.isArray(bm.xrism_turbulence_benchmarks)
      ? bm.xrism_turbulence_benchmarks.filter((t): t is XrismTurbulenceBenchmark => isPlainRecord(t))
      : [];
    for (const t of turbBench) {
      rows.push(`
        <tr>
          <td><strong>${escapeHtml(String(t.cluster ?? ''))}</strong></td>
          <td>${escapeHtml(String(t.mission ?? ''))}</td>
          <td class="mono">${safeFixed(t.sigma_turb_kms, 0)} &plusmn; ${safeFixed(t.sigma_turb_err_kms, 0)}</td>
          <td class="mono">${formatMathHtml(`$P_{\\rm NT}/P_{\\rm tot} = ${safePct(t.p_nt_over_p_tot, 1).replace(/%/g, '\\%')}$`)}</td>
          <td>${escapeHtml(String(t.reference ?? ''))}</td>
        </tr>`);
    }
    const biasBench = Array.isArray(bm.hydrostatic_bias_benchmarks)
      ? bm.hydrostatic_bias_benchmarks.filter((b): b is HydrostaticBiasBenchmark => isPlainRecord(b))
      : [];
    for (const b of biasBench) {
      rows.push(`
        <tr>
          <td><strong>${escapeHtml(String(b.survey ?? ''))}</strong></td>
          <td>${escapeHtml(String(b.method ?? ''))}</td>
          <td class="mono">&mdash;</td>
          <td class="mono">${formatMathHtml(`$1 - b = ${safeFixed(b.one_minus_b, 2)} \\pm ${safeFixed(b.err, 2)}$`)}</td>
          <td>${escapeHtml(String(b.reference ?? ''))}</td>
        </tr>`);
    }
    this.benchTableBodyEl.innerHTML = rows.join('');
  }

  private redrawActiveTab(): void {
    if (this.destroyed || !this.openFlag) return;
    if (this.activeTab === 'spectrum') {
      if (this.specCanvas) this.drawSpectrumCanvas();
    } else if (this.activeTab === 'sz_maps') {
      if (this.tszCanvas) this.drawSzMap(this.tszCanvas, 'tsz');
      if (this.kszCanvas) this.drawSzMap(this.kszCanvas, 'ksz');
      if (this.szRadialCanvas) this.drawSzRadialCanvas();
    } else if (this.activeTab === 'hydrostatic') {
      if (this.massCanvas) this.drawMassProfileCanvas();
      if (this.biasCanvas) this.drawBiasProfileCanvas();
    } else if (this.activeTab === 'benchmarks') {
      if (this.ymCanvas) this.drawYmScalingCanvas();
      if (this.lxtCanvas) this.drawLxtScalingCanvas();
    }
  }

  // =========================================================================
  // Tab 1: XRISM Resolve Fe-K Microcalorimeter Canvas (Spectrum + Residuals)
  // =========================================================================
  private drawSpectrumCanvas(): void {
    const s = this.specData;
    const setup = setupHiDpiCanvas(this.specCanvas);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const th = getPlotTheme();

    ctx.fillStyle = th.bg;
    ctx.fillRect(0, 0, w, h);

    if (!s || s.energy_rest_kev.length === 0) {
      if (!this.loading) {
        ctx.fillStyle = th.textMuted;
        ctx.font = `12px ${UI_SANS}`;
        ctx.textAlign = 'center';
        ctx.fillText('No data', w / 2, h / 2);
      }
      return;
    }

    const padL = 62;
    const padR = 20;
    const padT = 30;
    const padB = 40;
    const gap = 14;
    const plotW = Math.max(120, w - padL - padR);
    const totalPlotH = Math.max(120, h - padT - padB - gap);
    const mainH = Math.round(totalPlotH * 0.74);
    const resH = totalPlotH - mainH;
    const mainTop = padT;
    const resTop = mainTop + mainH + gap;

    // Focus view on 6.55 - 7.04 keV so Fe XXV w/x/y/z and Fe XXVI Lyα1/2 fill the canvas crisply
    const eMin = 6.56;
    const eMax = 7.03;

    let yMax = 10;
    const specLen = s.energy_rest_kev.length;
    for (let i = 0; i < specLen; i++) {
      const e = s.energy_rest_kev[i];
      if (!Number.isFinite(e) || e < eMin || e > eMax) continue;
      const cm = finiteAt(s.counts_model, i, 0);
      if (cm !== null) yMax = Math.max(yMax, cm);
      if (this.showPoisson) {
        const co = finiteAt(s.counts_observed, i, 0);
        if (co !== null) yMax = Math.max(yMax, co);
      }
      if (this.showOpticallyThin) {
        const ct = finiteAt(s.counts_optically_thin, i, 0);
        if (ct !== null) yMax = Math.max(yMax, ct);
      }
    }
    if (!Number.isFinite(yMax) || yMax <= 0) {
      yMax = 10;
    } else {
      const scaled = yMax * 1.18;
      if (Number.isFinite(scaled)) yMax = scaled;
    }

    const toX = (e: number) => padL + ((e - eMin) / (eMax - eMin)) * plotW;
    const toY = (v: number) => mainTop + mainH - (Math.max(0, v) / yMax) * mainH;
    const toResY = (sig: number) => resTop + resH * 0.5 - (Math.max(-3.8, Math.min(3.8, sig)) / 4.0) * (resH * 0.45);

    // Panel backgrounds
    ctx.fillStyle = th.panelBg;
    ctx.fillRect(padL, mainTop, plotW, mainH);
    ctx.fillRect(padL, resTop, plotW, resH);

    // Grid lines
    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    const eTicks = [6.60, 6.65, 6.70, 6.75, 6.80, 6.85, 6.90, 6.95, 7.00];
    for (const et of eTicks) {
      const x = toX(et);
      ctx.beginPath();
      ctx.moveTo(x, mainTop);
      ctx.lineTo(x, mainTop + mainH);
      ctx.moveTo(x, resTop);
      ctx.lineTo(x, resTop + resH);
      ctx.stroke();
    }
    for (let k = 1; k <= 4; k++) {
      const y = mainTop + (mainH * k) / 5;
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + plotW, y);
      ctx.stroke();
    }

    // Clip to main panel for curves
    ctx.save();
    ctx.beginPath();
    ctx.rect(padL, mainTop, plotW, mainH);
    ctx.clip();

    // Individual component decomposition fills (w, x, y, z, Lyα1, Lyα2)
    if (this.showComponents) {
      const compSpecs: Array<{ arr: number[]; color: string }> = [
        { arr: s.comp_w, color: th.cyan },
        { arr: s.comp_x, color: th.violet },
        { arr: s.comp_y, color: th.orange },
        { arr: s.comp_z, color: th.emerald },
        { arr: s.comp_lya1, color: th.rose },
        { arr: s.comp_lya2, color: th.accent },
      ];
      for (const cs of compSpecs) {
        if (!Array.isArray(cs.arr)) continue;
        ctx.beginPath();
        let started = false;
        for (let i = 0; i < specLen; i++) {
          const e = s.energy_rest_kev[i];
          if (!Number.isFinite(e) || e < eMin || e > eMax) continue;
          const cont = finiteAt(s.continuum_counts, i, 0) ?? 0;
          const comp = finiteAt(cs.arr, i, 0) ?? 0;
          const x = toX(e);
          const y = toY(cont + comp);
          if (!started) {
            ctx.moveTo(x, toY(cont));
            ctx.lineTo(x, y);
            started = true;
          } else {
            ctx.lineTo(x, y);
          }
        }
        if (!started) continue;
        for (let i = specLen - 1; i >= 0; i--) {
          const e = s.energy_rest_kev[i];
          if (!Number.isFinite(e) || e < eMin || e > eMax) continue;
          const cont = finiteAt(s.continuum_counts, i, 0) ?? 0;
          ctx.lineTo(toX(e), toY(cont));
        }
        ctx.closePath();
        ctx.globalAlpha = th.isLight ? 0.22 : 0.24;
        ctx.fillStyle = cs.color;
        ctx.fill();
        ctx.globalAlpha = 0.85;
        ctx.strokeStyle = cs.color;
        ctx.lineWidth = 1.1;
        ctx.stroke();
      }
      ctx.globalAlpha = 1.0;
    }

    // Optically thin (tau_w = 0) dashed overlay to illustrate resonance scattering suppression
    if (this.showOpticallyThin && Number.isFinite(s.tau_w) && s.tau_w > 0.01 && Array.isArray(s.counts_optically_thin)) {
      ctx.save();
      ctx.setLineDash([4, 3]);
      ctx.strokeStyle = th.rose;
      ctx.lineWidth = 1.35;
      ctx.beginPath();
      let started = false;
      for (let i = 0; i < specLen; i++) {
        const e = s.energy_rest_kev[i];
        const v = finiteAt(s.counts_optically_thin, i, NaN);
        if (!Number.isFinite(e) || e < eMin || e > eMax || v === null || !Number.isFinite(v)) continue;
        const x = toX(e);
        const y = toY(v);
        if (!started) {
          ctx.moveTo(x, y);
          started = true;
        } else {
          ctx.lineTo(x, y);
        }
      }
      ctx.stroke();
      ctx.restore();
    }

    // Chandra ACIS 130 eV CCD comparison
    if (this.showCcd && Array.isArray(s.counts_ccd_comparison)) {
      ctx.save();
      ctx.setLineDash([2, 3]);
      ctx.strokeStyle = th.slate;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      let started = false;
      for (let i = 0; i < specLen; i++) {
        const e = s.energy_rest_kev[i];
        const v = finiteAt(s.counts_ccd_comparison, i, NaN);
        if (!Number.isFinite(e) || e < eMin || e > eMax || v === null || !Number.isFinite(v)) continue;
        const x = toX(e);
        const y = toY(v);
        if (!started) {
          ctx.moveTo(x, y);
          started = true;
        } else {
          ctx.lineTo(x, y);
        }
      }
      ctx.stroke();
      ctx.restore();
    }

    // Bremsstrahlung continuum
    ctx.save();
    ctx.setLineDash([3, 3]);
    ctx.strokeStyle = th.textMuted;
    ctx.lineWidth = 1.1;
    ctx.beginPath();
    let startedCont = false;
    for (let i = 0; i < specLen; i++) {
      const e = s.energy_rest_kev[i];
      const v = finiteAt(s.continuum_counts, i, NaN);
      if (!Number.isFinite(e) || e < eMin || e > eMax || v === null || !Number.isFinite(v)) continue;
      const x = toX(e);
      const y = toY(v);
      if (!startedCont) {
        ctx.moveTo(x, y);
        startedCont = true;
      } else {
        ctx.lineTo(x, y);
      }
    }
    ctx.stroke();
    ctx.restore();

    // Poisson observed step histogram + error bars
    if (this.showPoisson) {
      ctx.strokeStyle = th.isLight ? 'rgba(17,19,24,0.52)' : 'rgba(244,245,247,0.52)';
      ctx.lineWidth = 1.0;
      ctx.beginPath();
      for (let i = 0; i < specLen; i++) {
        const e = s.energy_rest_kev[i];
        const obs = finiteAt(s.counts_observed, i, NaN);
        const err = finiteAt(s.counts_err, i, 0) ?? 0;
        if (!Number.isFinite(e) || e < eMin || e > eMax || obs === null || !Number.isFinite(obs)) continue;
        const x = toX(e);
        const y = toY(obs);
        const yLo = toY(obs - err);
        const yHi = toY(obs + err);
        ctx.moveTo(x, yLo);
        ctx.lineTo(x, yHi);
        ctx.moveTo(x - 1.2, y);
        ctx.lineTo(x + 1.2, y);
      }
      ctx.stroke();
    }

    // Total XRISM Resolve 5 eV model line
    ctx.strokeStyle = th.accent;
    ctx.lineWidth = 2.0;
    ctx.beginPath();
    let startedTot = false;
    for (let i = 0; i < specLen; i++) {
      const e = s.energy_rest_kev[i];
      const v = finiteAt(s.counts_model, i, NaN);
      if (!Number.isFinite(e) || e < eMin || e > eMax || v === null || !Number.isFinite(v)) continue;
      const x = toX(e);
      const y = toY(v);
      if (!startedTot) {
        ctx.moveTo(x, y);
        startedTot = true;
      } else {
        ctx.lineTo(x, y);
      }
    }
    ctx.stroke();

    // Vertical line markers with crisp labels
    const markerLabels: Record<string, { short: string; yOff: number }> = {
      z: { short: 'z (6.637)', yOff: 14 },
      y: { short: 'y', yOff: 28 },
      x: { short: 'x', yOff: 14 },
      w: { short: 'w (6.700)', yOff: 14 },
      lya2: { short: 'Lyα2', yOff: 28 },
      lya1: { short: 'Lyα1 (6.973)', yOff: 14 },
    };
    const linesList = Array.isArray(s.lines)
      ? s.lines.filter((ln): ln is XrismFeLineInfo => isPlainRecord(ln))
      : [];
    for (const ln of linesList) {
      if (!Number.isFinite(ln.shifted_energy_kev) || ln.shifted_energy_kev < eMin || ln.shifted_energy_kev > eMax) continue;
      const x = toX(ln.shifted_energy_kev);
      ctx.save();
      ctx.setLineDash([2, 3]);
      ctx.strokeStyle = th.border;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x, mainTop);
      ctx.lineTo(x, mainTop + mainH);
      ctx.stroke();
      ctx.restore();

      const meta = Object.prototype.hasOwnProperty.call(markerLabels, ln.id)
        ? markerLabels[ln.id]
        : { short: String(ln.id ?? ''), yOff: 14 };
      drawMathText(ctx, meta.short, x + 3, mainTop + meta.yOff, {
        size: 10,
        weight: 600,
        color: th.textSec,
        align: ln.id === 'z' || ln.id === 'y' ? 'right' : 'left',
      });
    }

    ctx.restore();

    // Residual panel
    ctx.save();
    ctx.beginPath();
    ctx.rect(padL, resTop, plotW, resH);
    ctx.clip();
    const zeroY = toResY(0);
    ctx.strokeStyle = th.border;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(padL, zeroY);
    ctx.lineTo(padL + plotW, zeroY);
    ctx.stroke();

    ctx.fillStyle = th.cyan;
    for (let i = 0; i < specLen; i++) {
      const e = s.energy_rest_kev[i];
      const obs = finiteAt(s.counts_observed, i, NaN);
      const mod = finiteAt(s.counts_model, i, NaN);
      const err = finiteAt(s.counts_err, i, 1) ?? 1;
      if (
        !Number.isFinite(e) ||
        e < eMin ||
        e > eMax ||
        obs === null ||
        mod === null ||
        !Number.isFinite(obs) ||
        !Number.isFinite(mod)
      ) {
        continue;
      }
      const resid = (obs - mod) / Math.max(1.0, err);
      const x = toX(e);
      const y = toResY(resid);
      ctx.fillRect(x - 1, Math.min(zeroY, y), 2, Math.max(1.5, Math.abs(y - zeroY)));
    }
    ctx.restore();

    // Borders
    ctx.strokeStyle = th.border;
    ctx.lineWidth = 1;
    ctx.strokeRect(padL, mainTop, plotW, mainH);
    ctx.strokeRect(padL, resTop, plotW, resH);

    // Axes ticks & labels
    ctx.fillStyle = th.textMuted;
    ctx.font = `10.5px ${UI_SANS}`;
    ctx.textAlign = 'center';
    for (const et of eTicks) {
      ctx.fillText(et.toFixed(2), toX(et), resTop + resH + 14);
    }
    ctx.textAlign = 'right';
    for (let k = 0; k <= 4; k++) {
      const val = (yMax * (4 - k)) / 4;
      const y = mainTop + (mainH * k) / 4;
      ctx.fillText(Math.round(val).toString(), padL - 6, y + 4);
    }
    ctx.fillText('+3σ', padL - 6, toResY(3) + 3);
    ctx.fillText('0', padL - 6, zeroY + 3);
    ctx.fillText('−3σ', padL - 6, toResY(-3) + 3);

    // Axis titles & header legend
    drawMathText(
      ctx,
      'Rest-Frame Photon Energy [keV]',
      padL + plotW / 2,
      resTop + resH + 31,
      { size: 11.5, weight: 500, color: th.textSec, align: 'center' },
    );

    ctx.save();
    ctx.translate(15, mainTop + mainH / 2);
    ctx.rotate(-Math.PI / 2);
    const yAxisLabel =
      Number.isFinite(s.bin_width_ev) && Math.abs(s.bin_width_ev - 1.0) >= 0.05
        ? `Counts / ${s.bin_width_ev.toFixed(1)} eV bin`
        : 'Counts / eV bin';
    drawMathText(ctx, yAxisLabel, 0, 0, {
      size: 11,
      weight: 500,
      color: th.textSec,
      align: 'center',
    });
    ctx.restore();

    drawMathText(
      ctx,
      `${String(s.preset_label ?? '')}   XRISM Resolve 5 eV FWHM   k_B T = ${safeFixed(s.kt_kev, 2)} keV   sigma_turb = ${safeRoundLocale(s.sigma_turb_kms)} km/s`,
      padL + 2,
      18,
      { size: 11.5, weight: 600, color: th.text, align: 'left' },
    );
  }

  // =========================================================================
  // Tab 2: 2D Thermal SZ Compton-y & Kinematic SZ ΔT_kSZ Sky Maps
  // =========================================================================
  private drawSzMap(canvas: HTMLCanvasElement, kind: 'tsz' | 'ksz'): void {
    const h = this.szData;
    const setup = setupHiDpiCanvas(canvas);
    if (!setup) return;
    const { ctx, w, h: ch } = setup;
    const th = getPlotTheme();

    ctx.fillStyle = th.bg;
    ctx.fillRect(0, 0, w, ch);
    if (!h || !isSafeMapDim(h.map_size) || !Number.isFinite(h.half_extent_kpc) || h.half_extent_kpc <= 0) {
      return;
    }

    const n = h.map_size;
    const srcArr = kind === 'tsz' ? h.compton_y_map : h.ksz_dt_uk_map;
    if (!Array.isArray(srcArr) || srcArr.length < n * n) return;

    const padL = 42;
    const padR = 64;
    const padT = 14;
    const padB = 34;
    const sizePx = Math.max(100, Math.min(w - padL - padR, ch - padT - padB));
    const mapX = Math.floor(padL + (w - padL - padR - sizePx) / 2);
    const mapY = Math.floor(padT + (ch - padT - padB - sizePx) / 2);

    const off = document.createElement('canvas');
    off.width = n;
    off.height = n;
    const octx = off.getContext('2d');
    if (!octx) return;
    const img = octx.createImageData(n, n);

    const cvd = store.get().colorblindSafe;
    const tszStops = cvd ? CMAP_CIVIDIS : CMAP_INFERNO;
    const kszStops = th.isLight ? CMAP_KSZ_LIGHT : CMAP_KSZ_DARK;

    const yMinSafe = Number.isFinite(h.y_min_pos) ? Math.max(1e-7, h.y_min_pos) : 1e-7;
    const yPeakSafe = Number.isFinite(h.y_peak)
      ? Math.max(h.y_peak, yMinSafe, 1e-6)
      : Math.max(yMinSafe, 1e-4);
    const logMin = Math.log10(yMinSafe);
    const rawLogMax = Math.log10(yPeakSafe);
    const logMax = Number.isFinite(rawLogMax) ? Math.max(logMin + 0.5, rawLogMax) : logMin + 1.0;
    const logSpan = logMax - logMin;
    const kMax = Number.isFinite(h.ksz_abs_max_uk) ? Math.max(5.0, h.ksz_abs_max_uk) : 5.0;

    for (let py = 0; py < n; py++) {
      for (let px = 0; px < n; px++) {
        const srcIdx = (n - 1 - py) * n + px;
        let rgb: [number, number, number];
        const rawVal = srcArr[srcIdx];
        if (kind === 'tsz') {
          const t =
            typeof rawVal === 'number' && Number.isFinite(rawVal)
              ? (Math.log10(Math.max(1e-8, rawVal)) - logMin) / logSpan
              : 0;
          rgb = sampleRgb(tszStops, t);
        } else {
          const t =
            typeof rawVal === 'number' && Number.isFinite(rawVal)
              ? 0.5 + 0.5 * (rawVal / kMax)
              : 0.5;
          rgb = sampleRgb(kszStops, t);
        }
        const di = (py * n + px) * 4;
        img.data[di] = rgb[0];
        img.data[di + 1] = rgb[1];
        img.data[di + 2] = rgb[2];
        img.data[di + 3] = 255;
      }
    }
    octx.putImageData(img, 0, 0);

    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(off, mapX, mapY, sizePx, sizePx);
    ctx.strokeStyle = th.border;
    ctx.lineWidth = 1;
    ctx.strokeRect(mapX, mapY, sizePx, sizePx);

    // R_500 dashed aperture ring
    const cx = mapX + sizePx * 0.5;
    const cy = mapY + sizePx * 0.5;
    const r500Px = Number.isFinite(h.r500_kpc) && h.r500_kpc > 0
      ? (h.r500_kpc / h.half_extent_kpc) * (sizePx * 0.5)
      : NaN;
    if (Number.isFinite(r500Px) && r500Px > 0) {
      ctx.save();
      ctx.setLineDash([5, 4]);
      ctx.strokeStyle = kind === 'tsz' ? '#ffffff' : th.accent;
      ctx.lineWidth = 1.3;
      ctx.beginPath();
      ctx.arc(cx, cy, r500Px, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();

      drawMathText(ctx, 'R_500', cx + r500Px * 0.68, cy - r500Px * 0.68, {
        size: 10.5,
        weight: 600,
        color: kind === 'tsz' ? '#ffffff' : th.text,
        align: 'left',
      });
    }

    // Colorbar
    const cbX = mapX + sizePx + 12;
    const cbW = 12;
    for (let y = 0; y < sizePx; y++) {
      const t = 1 - y / Math.max(1, sizePx - 1);
      const [r, g, b] = sampleRgb(kind === 'tsz' ? tszStops : kszStops, t);
      ctx.fillStyle = `rgb(${r},${g},${b})`;
      ctx.fillRect(cbX, mapY + y, cbW, 1.5);
    }
    ctx.strokeStyle = th.border;
    ctx.strokeRect(cbX, mapY, cbW, sizePx);

    ctx.fillStyle = th.textMuted;
    ctx.font = `10px ${UI_SANS}`;
    ctx.textAlign = 'left';
    if (kind === 'tsz') {
      ctx.fillText(logMax.toFixed(1), cbX + cbW + 5, mapY + 9);
      ctx.fillText(((logMin + logMax) * 0.5).toFixed(1), cbX + cbW + 5, mapY + sizePx / 2 + 3);
      ctx.fillText(logMin.toFixed(1), cbX + cbW + 5, mapY + sizePx);
    } else {
      ctx.fillText(`+${kMax.toFixed(0)}`, cbX + cbW + 5, mapY + 9);
      ctx.fillText('0 μK', cbX + cbW + 5, mapY + sizePx / 2 + 3);
      ctx.fillText(`−${kMax.toFixed(0)}`, cbX + cbW + 5, mapY + sizePx);
    }

    // Spatial extent axis label
    const extMpc = (h.half_extent_kpc / 1000).toFixed(2);
    drawMathText(
      ctx,
      `Projected X [−${extMpc} to +${extMpc} Mpc]`,
      cx,
      mapY + sizePx + 22,
      { size: 10.5, color: th.textSec, align: 'center' },
    );
  }

  private drawSzRadialCanvas(): void {
    const h = this.szData;
    const setup = setupHiDpiCanvas(this.szRadialCanvas);
    if (!setup) return;
    const { ctx, w, h: ch } = setup;
    const th = getPlotTheme();

    ctx.fillStyle = th.bg;
    ctx.fillRect(0, 0, w, ch);
    if (!h || h.radial_bins.length === 0) return;

    const padL = 62;
    const padR = 58;
    const padT = 16;
    const padB = 34;
    const plotW = Math.max(120, w - padL - padR);
    const plotH = Math.max(80, ch - padT - padB);

    ctx.fillStyle = th.panelBg;
    ctx.fillRect(padL, padT, plotW, plotH);

    const bins = Array.isArray(h.radial_bins)
      ? h.radial_bins.filter((b) => b && typeof b === 'object' && Number.isFinite(b.r_over_r500) && b.r_over_r500 > 0)
      : [];
    if (bins.length === 0) return;

    let rMinVal = Infinity;
    let rMaxVal = -Infinity;
    let yLo = Infinity;
    let yHi = -Infinity;
    let kPeak = 10.0;
    for (const b of bins) {
      const lr = Math.log10(Math.max(1e-3, b.r_over_r500));
      if (lr < rMinVal) rMinVal = lr;
      if (lr > rMaxVal) rMaxVal = lr;
      if (Number.isFinite(b.compton_y)) {
        const ly = Math.log10(Math.max(1e-8, b.compton_y));
        if (ly < yLo) yLo = ly;
        if (ly > yHi) yHi = ly;
      }
      if (Number.isFinite(b.ksz_dt_uk)) {
        kPeak = Math.max(kPeak, Math.abs(b.ksz_dt_uk));
      }
    }
    const rMin = Math.min(Math.log10(0.02), rMinVal);
    let rMax = Math.max(Math.log10(1.2), rMaxVal);
    if (!(rMax > rMin)) rMax = rMin + 1;
    let yLogMin = Number.isFinite(yLo) ? Math.floor(yLo * 2) / 2 - 0.3 : -7.0;
    let yLogMax = Number.isFinite(yHi) ? Math.ceil(yHi * 2) / 2 + 0.3 : -3.0;
    if (!(yLogMax > yLogMin)) {
      yLogMin -= 0.5;
      yLogMax += 0.5;
    }
    const kMax = Math.max(10.0, kPeak) * 1.15;

    const toX = (r5: number) => padL + ((Math.log10(Math.max(1e-3, r5)) - rMin) / (rMax - rMin)) * plotW;
    const toY = (yv: number) => padT + plotH - ((Math.log10(Math.max(1e-8, yv)) - yLogMin) / (yLogMax - yLogMin)) * plotH;
    const toYKsz = (kv: number) => padT + plotH - (Math.abs(kv) / kMax) * plotH;

    // Grid
    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    for (const rt of [0.05, 0.1, 0.2, 0.5, 1.0]) {
      const x = toX(rt);
      if (x >= padL && x <= padL + plotW) {
        ctx.beginPath();
        ctx.moveTo(x, padT);
        ctx.lineTo(x, padT + plotH);
        ctx.stroke();
      }
    }

    // Analytical beta-model dashed curve & model profiles clipped to plot area
    ctx.save();
    ctx.beginPath();
    ctx.rect(padL, padT, plotW, plotH);
    ctx.clip();

    ctx.save();
    ctx.setLineDash([4, 3]);
    ctx.strokeStyle = th.textMuted;
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    let startedBeta = false;
    for (const b of bins) {
      if (!Number.isFinite(b.compton_y_beta_analytic)) continue;
      const x = toX(b.r_over_r500);
      const y = toY(b.compton_y_beta_analytic);
      if (!startedBeta) {
        ctx.moveTo(x, y);
        startedBeta = true;
      } else {
        ctx.lineTo(x, y);
      }
    }
    ctx.stroke();
    ctx.restore();

    // Compton-y profile
    ctx.strokeStyle = th.accent;
    ctx.lineWidth = 2.0;
    ctx.beginPath();
    let startedY = false;
    for (const b of bins) {
      if (!Number.isFinite(b.compton_y)) continue;
      const x = toX(b.r_over_r500);
      const y = toY(b.compton_y);
      if (!startedY) {
        ctx.moveTo(x, y);
        startedY = true;
      } else {
        ctx.lineTo(x, y);
      }
    }
    ctx.stroke();

    // |Delta T_kSZ| curve on right axis
    ctx.strokeStyle = th.cyan;
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    let startedKsz = false;
    for (const b of bins) {
      if (!Number.isFinite(b.ksz_dt_uk)) continue;
      const x = toX(b.r_over_r500);
      const y = toYKsz(b.ksz_dt_uk);
      if (!startedKsz) {
        ctx.moveTo(x, y);
        startedKsz = true;
      } else {
        ctx.lineTo(x, y);
      }
    }
    ctx.stroke();
    ctx.restore();

    ctx.strokeStyle = th.border;
    ctx.strokeRect(padL, padT, plotW, plotH);

    // Ticks
    ctx.fillStyle = th.textMuted;
    ctx.font = `10px ${UI_SANS}`;
    ctx.textAlign = 'center';
    for (const rt of [0.05, 0.1, 0.2, 0.5, 1.0]) {
      const x = toX(rt);
      if (x >= padL && x <= padL + plotW) {
        ctx.fillText(rt.toString(), x, padT + plotH + 13);
      }
    }
    drawMathText(ctx, `10^{${yLogMax.toFixed(1)}}`, padL - 6, padT + 10, {
      size: 10,
      color: th.accent,
      align: 'right',
    });
    drawMathText(ctx, `10^{${yLogMin.toFixed(1)}}`, padL - 6, padT + plotH, {
      size: 10,
      color: th.accent,
      align: 'right',
    });

    ctx.textAlign = 'left';
    ctx.fillStyle = th.cyan;
    ctx.fillText(`${kMax.toFixed(0)} μK`, padL + plotW + 6, padT + 10);
    ctx.fillText('0 μK', padL + plotW + 6, padT + plotH);

    drawMathText(ctx, 'Radius R / R_500', padL + plotW / 2, padT + plotH + 27, {
      size: 10.5,
      color: th.textSec,
      align: 'center',
    });

    // Inline legend
    drawMathText(ctx, '— Compton-y (Model)', padL + 10, padT + 14, {
      size: 10,
      weight: 600,
      color: th.accent,
      align: 'left',
    });
    drawMathText(ctx, '- - Analytical β-Model', padL + 148, padT + 14, {
      size: 10,
      color: th.textMuted,
      align: 'left',
    });
    drawMathText(ctx, '— |ΔT_kSZ| [μK]', padL + 290, padT + 14, {
      size: 10,
      weight: 600,
      color: th.cyan,
      align: 'left',
    });
  }

  // =========================================================================
  // Tab 3: Hydrostatic Mass Profile & Bias 1-b(r) + P_NT/P_tot(r)
  // =========================================================================
  private drawMassProfileCanvas(): void {
    const h = this.szData;
    const setup = setupHiDpiCanvas(this.massCanvas);
    if (!setup) return;
    const { ctx, w, h: ch } = setup;
    const th = getPlotTheme();

    ctx.fillStyle = th.bg;
    ctx.fillRect(0, 0, w, ch);
    if (!h || h.radial_bins.length === 0) return;

    const padL = 62;
    const padR = 20;
    const padT = 26;
    const padB = 42;
    const plotW = Math.max(120, w - padL - padR);
    const plotH = Math.max(120, ch - padT - padB);

    ctx.fillStyle = th.panelBg;
    ctx.fillRect(padL, padT, plotW, plotH);

    const bins = Array.isArray(h.radial_bins)
      ? h.radial_bins.filter(
          (b) =>
            b &&
            typeof b === 'object' &&
            Number.isFinite(b.r_over_r500) &&
            b.r_over_r500 > 0 &&
            Number.isFinite(b.m_hse_msun) &&
            Number.isFinite(b.m_true_msun),
        )
      : [];
    if (bins.length === 0) return;

    let rMinVal = Infinity;
    let rMaxVal = -Infinity;
    let mLo = Infinity;
    let mHi = -Infinity;
    for (const b of bins) {
      const lr = Math.log10(Math.max(1e-3, b.r_over_r500));
      if (lr < rMinVal) rMinVal = lr;
      if (lr > rMaxVal) rMaxVal = lr;
      const lMh = Math.log10(Math.max(1e11, b.m_hse_msun));
      const lMt = Math.log10(Math.max(1e11, b.m_true_msun));
      mLo = Math.min(mLo, lMh, lMt);
      mHi = Math.max(mHi, lMh, lMt);
    }
    const rMin = Math.min(Math.log10(0.02), rMinVal);
    let rMax = Math.max(Math.log10(1.3), rMaxVal);
    if (!(rMax > rMin)) rMax = rMin + 1;
    let mMin = Number.isFinite(mLo) ? Math.floor(mLo * 2) / 2 - 0.2 : 12;
    let mMax = Number.isFinite(mHi) ? Math.ceil(mHi * 2) / 2 + 0.2 : 15;
    if (!(mMax > mMin)) {
      mMin -= 0.5;
      mMax += 0.5;
    }

    const toX = (r5: number) => padL + ((Math.log10(Math.max(1e-3, r5)) - rMin) / (rMax - rMin)) * plotW;
    const toY = (m: number) => padT + plotH - ((Math.log10(Math.max(1e11, m)) - mMin) / (mMax - mMin)) * plotH;

    // Grid
    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    for (const rt of [0.05, 0.1, 0.2, 0.5, 1.0]) {
      const x = toX(rt);
      if (x >= padL && x <= padL + plotW) {
        ctx.beginPath();
        ctx.moveTo(x, padT);
        ctx.lineTo(x, padT + plotH);
        ctx.stroke();
      }
    }
    for (let lm = Math.ceil(mMin); lm <= Math.floor(mMax); lm++) {
      const y = toY(10 ** lm);
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + plotW, y);
      ctx.stroke();
    }

    // Shaded hydrostatic bias gap & mass profiles clipped to plot area
    ctx.save();
    ctx.beginPath();
    ctx.rect(padL, padT, plotW, plotH);
    ctx.clip();

    ctx.beginPath();
    bins.forEach((b, i) => {
      const x = toX(b.r_over_r500);
      const y = toY(b.m_true_msun);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    for (let i = bins.length - 1; i >= 0; i--) {
      ctx.lineTo(toX(bins[i].r_over_r500), toY(bins[i].m_hse_msun));
    }
    ctx.closePath();
    ctx.fillStyle = th.rose;
    ctx.globalAlpha = th.isLight ? 0.18 : 0.22;
    ctx.fill();
    ctx.globalAlpha = 1.0;

    // M_true(r)
    ctx.strokeStyle = th.cyan;
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    bins.forEach((b, i) => {
      const x = toX(b.r_over_r500);
      const y = toY(b.m_true_msun);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    // M_HSE(r)
    ctx.strokeStyle = th.accent;
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    bins.forEach((b, i) => {
      const x = toX(b.r_over_r500);
      const y = toY(b.m_hse_msun);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();
    ctx.restore();

    // R_500 vertical reference
    const x500 = toX(1.0);
    ctx.save();
    ctx.setLineDash([4, 3]);
    ctx.strokeStyle = th.border;
    ctx.beginPath();
    ctx.moveTo(x500, padT);
    ctx.lineTo(x500, padT + plotH);
    ctx.stroke();
    ctx.restore();

    ctx.strokeStyle = th.border;
    ctx.strokeRect(padL, padT, plotW, plotH);

    // Ticks & Labels
    ctx.fillStyle = th.textMuted;
    ctx.font = `10.5px ${UI_SANS}`;
    ctx.textAlign = 'center';
    for (const rt of [0.05, 0.1, 0.2, 0.5, 1.0]) {
      const x = toX(rt);
      if (x >= padL && x <= padL + plotW) {
        ctx.fillText(rt.toString(), x, padT + plotH + 15);
      }
    }
    for (let lm = Math.ceil(mMin); lm <= Math.floor(mMax); lm++) {
      const y = toY(10 ** lm);
      drawMathText(ctx, `10^{${lm}}`, padL - 6, y + 4, {
        size: 10.5,
        color: th.textMuted,
        align: 'right',
      });
    }

    drawMathText(ctx, 'Radius r / R_500', padL + plotW / 2, padT + plotH + 33, {
      size: 11,
      color: th.textSec,
      align: 'center',
    });
    ctx.save();
    ctx.translate(14, padT + plotH / 2);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'Enclosed Mass M(<r) [M_sun]', 0, 0, {
      size: 11,
      color: th.textSec,
      align: 'center',
    });
    ctx.restore();

    // Legend
    drawMathText(ctx, '— M_true(r) (Thermal + Non-Thermal)', padL + 10, padT + 16, {
      size: 10.5,
      weight: 600,
      color: th.cyan,
      align: 'left',
    });
    drawMathText(ctx, '— M_HSE(r) (Hydrostatic Thermal Only)', padL + 10, padT + 32, {
      size: 10.5,
      weight: 600,
      color: th.accent,
      align: 'left',
    });
    drawMathText(ctx, `R_500 (${safeRoundLocale(h.r500_kpc)} kpc)`, x500 - 4, padT + plotH - 8, {
      size: 10,
      color: th.textMuted,
      align: 'right',
    });
  }

  private drawBiasProfileCanvas(): void {
    const h = this.szData;
    const setup = setupHiDpiCanvas(this.biasCanvas);
    if (!setup) return;
    const { ctx, w, h: ch } = setup;
    const th = getPlotTheme();

    ctx.fillStyle = th.bg;
    ctx.fillRect(0, 0, w, ch);
    if (!h || h.radial_bins.length === 0) return;

    const padL = 56;
    const padR = 20;
    const padT = 26;
    const padB = 42;
    const plotW = Math.max(120, w - padL - padR);
    const plotH = Math.max(120, ch - padT - padB);

    ctx.fillStyle = th.panelBg;
    ctx.fillRect(padL, padT, plotW, plotH);

    const bins = Array.isArray(h.radial_bins)
      ? h.radial_bins.filter(
          (b) => b && typeof b === 'object' && Number.isFinite(b.r_over_r500) && b.r_over_r500 > 0,
        )
      : [];
    if (bins.length === 0) return;

    let rMinVal = Infinity;
    let rMaxVal = -Infinity;
    for (const b of bins) {
      const lr = Math.log10(Math.max(1e-3, b.r_over_r500));
      if (lr < rMinVal) rMinVal = lr;
      if (lr > rMaxVal) rMaxVal = lr;
    }
    const rMin = Math.min(Math.log10(0.02), rMinVal);
    let rMax = Math.max(Math.log10(1.3), rMaxVal);
    if (!(rMax > rMin)) rMax = rMin + 1;
    const toX = (r5: number) => padL + ((Math.log10(Math.max(1e-3, r5)) - rMin) / (rMax - rMin)) * plotW;
    const toY = (v: number) => padT + plotH - Math.max(0, Math.min(1.05, v)) / 1.05 * plotH;

    // Literature bands: Planck CMB-SZ (0.62 +/- 0.03) & Weak Lensing WtG/CCCP (0.72 - 0.85)
    ctx.fillStyle = th.rose;
    ctx.globalAlpha = th.isLight ? 0.14 : 0.16;
    ctx.fillRect(padL, toY(0.65), plotW, toY(0.59) - toY(0.65));

    ctx.fillStyle = th.violet;
    ctx.globalAlpha = th.isLight ? 0.12 : 0.15;
    ctx.fillRect(padL, toY(0.85), plotW, toY(0.72) - toY(0.85));
    ctx.globalAlpha = 1.0;

    // Grid
    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    for (const yv of [0.2, 0.4, 0.6, 0.8, 1.0]) {
      const y = toY(yv);
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + plotW, y);
      ctx.stroke();
    }
    for (const rt of [0.05, 0.1, 0.2, 0.5, 1.0]) {
      const x = toX(rt);
      if (x >= padL && x <= padL + plotW) {
        ctx.beginPath();
        ctx.moveTo(x, padT);
        ctx.lineTo(x, padT + plotH);
        ctx.stroke();
      }
    }

    // 1 - b(r) and P_NT / P_tot (r) curves clipped to plot area
    ctx.save();
    ctx.beginPath();
    ctx.rect(padL, padT, plotW, plotH);
    ctx.clip();

    ctx.strokeStyle = th.emerald;
    ctx.lineWidth = 2.3;
    ctx.beginPath();
    let startedBias = false;
    for (const b of bins) {
      if (!Number.isFinite(b.one_minus_b)) continue;
      const x = toX(b.r_over_r500);
      const y = toY(b.one_minus_b);
      if (!startedBias) {
        ctx.moveTo(x, y);
        startedBias = true;
      } else {
        ctx.lineTo(x, y);
      }
    }
    ctx.stroke();

    // P_NT / P_tot (r) curve
    ctx.strokeStyle = th.orange;
    ctx.lineWidth = 2.3;
    ctx.beginPath();
    let startedPnt = false;
    for (const b of bins) {
      if (!Number.isFinite(b.p_nt_over_p_tot)) continue;
      const x = toX(b.r_over_r500);
      const y = toY(b.p_nt_over_p_tot);
      if (!startedPnt) {
        ctx.moveTo(x, y);
        startedPnt = true;
      } else {
        ctx.lineTo(x, y);
      }
    }
    ctx.stroke();
    ctx.restore();

    ctx.strokeStyle = th.border;
    ctx.strokeRect(padL, padT, plotW, plotH);

    // Band annotations
    drawMathText(ctx, 'Weak Lensing (WtG / CCCP)', padL + 8, toY(0.81), {
      size: 9.5,
      color: th.violet,
      align: 'left',
    });
    drawMathText(ctx, 'Planck CMB+SZ (0.62 ± 0.03)', padL + 8, toY(0.615), {
      size: 9.5,
      color: th.rose,
      align: 'left',
    });

    // Ticks
    ctx.fillStyle = th.textMuted;
    ctx.font = `10.5px ${UI_SANS}`;
    ctx.textAlign = 'center';
    for (const rt of [0.05, 0.1, 0.2, 0.5, 1.0]) {
      const x = toX(rt);
      if (x >= padL && x <= padL + plotW) {
        ctx.fillText(rt.toString(), x, padT + plotH + 15);
      }
    }
    ctx.textAlign = 'right';
    for (const yv of [0.0, 0.2, 0.4, 0.6, 0.8, 1.0]) {
      ctx.fillText(yv.toFixed(1), padL - 6, toY(yv) + 4);
    }

    drawMathText(ctx, 'Radius r / R_500', padL + plotW / 2, padT + plotH + 33, {
      size: 11,
      color: th.textSec,
      align: 'center',
    });
    ctx.save();
    ctx.translate(14, padT + plotH / 2);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'Fraction / Mass Ratio', 0, 0, {
      size: 11,
      color: th.textSec,
      align: 'center',
    });
    ctx.restore();

    drawMathText(ctx, '— 1 − b_HSE(r) = M_HSE / M_true', padL + plotW - 8, padT + 15, {
      size: 10.5,
      weight: 600,
      color: th.emerald,
      align: 'right',
    });
    drawMathText(ctx, '— P_NT / P_tot (r)', padL + plotW - 8, padT + 31, {
      size: 10.5,
      weight: 600,
      color: th.orange,
      align: 'right',
    });
  }

  // =========================================================================
  // Tab 4: Y500-M500 & Lx-Tx Cluster Scaling Relation Benchmarks
  // =========================================================================
  private drawYmScalingCanvas(): void {
    const bm = this.benchmarks;
    const h = this.szData;
    const setup = setupHiDpiCanvas(this.ymCanvas);
    if (!setup) return;
    const { ctx, w, h: ch } = setup;
    const th = getPlotTheme();

    ctx.fillStyle = th.bg;
    ctx.fillRect(0, 0, w, ch);
    if (!bm) return;

    const padL = 62;
    const padR = 18;
    const padT = 20;
    const padB = 38;
    const plotW = Math.max(120, w - padL - padR);
    const plotH = Math.max(110, ch - padT - padB);

    ctx.fillStyle = th.panelBg;
    ctx.fillRect(padL, padT, plotW, plotH);

    // X: log10(M500 / 1e14 Msun) in [-0.15, 1.38] (0.7 to 24e14)
    // Y: log10(Y500 / 1e-5 Mpc^2) in [-0.6, 1.85]
    const xMin = -0.15;
    const xMax = 1.38;
    const yMin = -0.6;
    const yMax = 1.85;
    const toX = (m14: number) => padL + ((Math.log10(Math.max(0.1, m14)) - xMin) / (xMax - xMin)) * plotW;
    const toY = (y5: number) => padT + plotH - ((Math.log10(Math.max(0.05, y5)) - yMin) / (yMax - yMin)) * plotH;

    // Grid
    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    for (const xt of [1, 2, 5, 10, 20]) {
      const x = toX(xt);
      ctx.beginPath();
      ctx.moveTo(x, padT);
      ctx.lineTo(x, padT + plotH);
      ctx.stroke();
    }
    for (const yt of [0.5, 1, 5, 10, 50]) {
      const y = toY(yt);
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + plotW, y);
      ctx.stroke();
    }

    // Planck self-similar band, survey points, and active model star clipped to plot area
    ctx.save();
    ctx.beginPath();
    ctx.rect(padL, padT, plotW, plotH);
    ctx.clip();

    const band = Array.isArray(bm.ym_planck_band)
      ? bm.ym_planck_band.filter(
          (p) =>
            p &&
            Number.isFinite(p.x) &&
            Number.isFinite(p.y_hi) &&
            Number.isFinite(p.y_lo) &&
            Number.isFinite(p.y_median),
        )
      : [];
    if (band.length > 1) {
      ctx.beginPath();
      band.forEach((p, i) => {
        const x = toX(p.x);
        const y = toY(p.y_hi);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      for (let i = band.length - 1; i >= 0; i--) {
        ctx.lineTo(toX(band[i].x), toY(band[i].y_lo));
      }
      ctx.closePath();
      ctx.fillStyle = th.cyan;
      ctx.globalAlpha = th.isLight ? 0.14 : 0.18;
      ctx.fill();
      ctx.globalAlpha = 1.0;

      ctx.strokeStyle = th.cyan;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      band.forEach((p, i) => {
        const x = toX(p.x);
        const y = toY(p.y_median);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();
    }

    // Survey points
    const surveyColor = (survey: string): string => {
      const sName = String(survey ?? '');
      if (sName.includes('XRISM') || sName.includes('Hitomi')) return th.emerald;
      if (sName.includes('Planck')) return th.cyan;
      if (sName.includes('ACT')) return th.violet;
      if (sName.includes('SPT')) return th.rose;
      return th.orange;
    };

    const pts = Array.isArray(bm.scaling_points) ? bm.scaling_points : [];
    for (const pt of pts) {
      if (!isPlainRecord(pt) || !Number.isFinite(pt.m500_1e14_msun) || !Number.isFinite(pt.y500_1e5_mpc2)) continue;
      const err = Number.isFinite(pt.y500_err_1e5_mpc2) ? pt.y500_err_1e5_mpc2 : 0;
      const x = toX(pt.m500_1e14_msun);
      const y = toY(pt.y500_1e5_mpc2);
      const yLo = toY(Math.max(0.05, pt.y500_1e5_mpc2 - err));
      const yHi = toY(pt.y500_1e5_mpc2 + err);
      const col = surveyColor(pt.survey);

      ctx.strokeStyle = col;
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.moveTo(x, yLo);
      ctx.lineTo(x, yHi);
      ctx.stroke();

      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.arc(x, y, 4.0, 0, Math.PI * 2);
      ctx.fill();
    }

    // Active model star
    if (h && Number.isFinite(h.m500_true_msun) && Number.isFinite(h.y500_mpc2)) {
      const mx = toX(h.m500_true_msun / 1e14);
      const my = toY(h.y500_mpc2 * 1e5);
      drawStar(ctx, mx, my, 8.5, th.accent, th.bg);
      drawMathText(ctx, 'Active Model', mx + 10, my + 4, {
        size: 10,
        weight: 600,
        color: th.accent,
      });
    }
    ctx.restore();

    ctx.strokeStyle = th.border;
    ctx.strokeRect(padL, padT, plotW, plotH);

    ctx.fillStyle = th.textMuted;
    ctx.font = `10px ${UI_SANS}`;
    ctx.textAlign = 'center';
    for (const xt of [1, 2, 5, 10, 20]) {
      ctx.fillText(String(xt), toX(xt), padT + plotH + 14);
    }
    ctx.textAlign = 'right';
    for (const yt of [0.5, 1, 5, 10, 50]) {
      ctx.fillText(String(yt), padL - 6, toY(yt) + 3);
    }

    drawMathText(ctx, 'M_500 [10^{14} M_sun]', padL + plotW / 2, padT + plotH + 31, {
      size: 10.5,
      color: th.textSec,
      align: 'center',
    });
    ctx.save();
    ctx.translate(14, padT + plotH / 2);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'Y_500 [10^{-5} Mpc^2]', 0, 0, {
      size: 10.5,
      color: th.textSec,
      align: 'center',
    });
    ctx.restore();

    drawMathText(ctx, 'Planck 2015   ACT-DR5   SPT-SZ   eROSITA   XRISM', padL + 8, padT + 14, {
      size: 9.8,
      color: th.textSec,
      align: 'left',
    });
  }

  private drawLxtScalingCanvas(): void {
    const bm = this.benchmarks;
    const h = this.szData;
    const setup = setupHiDpiCanvas(this.lxtCanvas);
    if (!setup) return;
    const { ctx, w, h: ch } = setup;
    const th = getPlotTheme();

    ctx.fillStyle = th.bg;
    ctx.fillRect(0, 0, w, ch);
    if (!bm) return;

    const padL = 62;
    const padR = 18;
    const padT = 20;
    const padB = 38;
    const plotW = Math.max(120, w - padL - padR);
    const plotH = Math.max(110, ch - padT - padB);

    ctx.fillStyle = th.panelBg;
    ctx.fillRect(padL, padT, plotW, plotH);

    // X: log10(kT [keV]) in [0.15, 1.22] (~1.4 to 16.5 keV)
    // Y: log10(L_X / 1e44 erg/s) in [-0.7, 1.85]
    const xMin = 0.15;
    const xMax = 1.22;
    const yMin = -0.7;
    const yMax = 1.85;
    const toX = (kt: number) => padL + ((Math.log10(Math.max(0.5, kt)) - xMin) / (xMax - xMin)) * plotW;
    const toY = (lx44: number) => padT + plotH - ((Math.log10(Math.max(0.05, lx44)) - yMin) / (yMax - yMin)) * plotH;

    // Grid
    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    for (const xt of [2, 3, 5, 8, 12]) {
      const x = toX(xt);
      ctx.beginPath();
      ctx.moveTo(x, padT);
      ctx.lineTo(x, padT + plotH);
      ctx.stroke();
    }
    for (const yt of [0.5, 1, 5, 10, 50]) {
      const y = toY(yt);
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + plotW, y);
      ctx.stroke();
    }

    // REXCESS band, survey points, and active model star clipped to plot area
    ctx.save();
    ctx.beginPath();
    ctx.rect(padL, padT, plotW, plotH);
    ctx.clip();

    const band = Array.isArray(bm.lxt_rexcess_erosita_band)
      ? bm.lxt_rexcess_erosita_band.filter(
          (p) =>
            p &&
            Number.isFinite(p.x) &&
            Number.isFinite(p.y_hi) &&
            Number.isFinite(p.y_lo) &&
            Number.isFinite(p.y_median),
        )
      : [];
    if (band.length > 1) {
      ctx.beginPath();
      band.forEach((p, i) => {
        const x = toX(p.x);
        const y = toY(p.y_hi);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      for (let i = band.length - 1; i >= 0; i--) {
        ctx.lineTo(toX(band[i].x), toY(band[i].y_lo));
      }
      ctx.closePath();
      ctx.fillStyle = th.orange;
      ctx.globalAlpha = th.isLight ? 0.14 : 0.18;
      ctx.fill();
      ctx.globalAlpha = 1.0;

      ctx.strokeStyle = th.orange;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      band.forEach((p, i) => {
        const x = toX(p.x);
        const y = toY(p.y_median);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();
    }

    const surveyColor = (survey: string): string => {
      const sName = String(survey ?? '');
      if (sName.includes('XRISM') || sName.includes('Hitomi')) return th.emerald;
      if (sName.includes('eROSITA')) return th.orange;
      if (sName.includes('Planck')) return th.cyan;
      if (sName.includes('ACT')) return th.violet;
      return th.rose;
    };

    const pts = Array.isArray(bm.scaling_points) ? bm.scaling_points : [];
    for (const pt of pts) {
      if (!isPlainRecord(pt) || !Number.isFinite(pt.kt_kev) || !Number.isFinite(pt.lx_1e44_erg_s)) continue;
      const err = Number.isFinite(pt.lx_err_1e44_erg_s) ? pt.lx_err_1e44_erg_s : 0;
      const x = toX(pt.kt_kev);
      const y = toY(pt.lx_1e44_erg_s);
      const yLo = toY(Math.max(0.05, pt.lx_1e44_erg_s - err));
      const yHi = toY(pt.lx_1e44_erg_s + err);
      const col = surveyColor(pt.survey);

      ctx.strokeStyle = col;
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.moveTo(x, yLo);
      ctx.lineTo(x, yHi);
      ctx.stroke();

      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.arc(x, y, 4.0, 0, Math.PI * 2);
      ctx.fill();
    }

    if (h && Number.isFinite(h.kt_kev) && Number.isFinite(h.lx_erg_s)) {
      const mx = toX(h.kt_kev);
      const my = toY(h.lx_erg_s / 1e44);
      drawStar(ctx, mx, my, 8.5, th.accent, th.bg);
      drawMathText(ctx, 'Active Model', mx + 10, my + 4, {
        size: 10,
        weight: 600,
        color: th.accent,
      });
    }
    ctx.restore();

    ctx.strokeStyle = th.border;
    ctx.strokeRect(padL, padT, plotW, plotH);

    ctx.fillStyle = th.textMuted;
    ctx.font = `10px ${UI_SANS}`;
    ctx.textAlign = 'center';
    for (const xt of [2, 3, 5, 8, 12]) {
      ctx.fillText(String(xt), toX(xt), padT + plotH + 14);
    }
    ctx.textAlign = 'right';
    for (const yt of [0.5, 1, 5, 10, 50]) {
      ctx.fillText(String(yt), padL - 6, toY(yt) + 3);
    }

    drawMathText(ctx, 'ICM Temperature k_B T [keV]', padL + plotW / 2, padT + plotH + 31, {
      size: 10.5,
      color: th.textSec,
      align: 'center',
    });
    ctx.save();
    ctx.translate(14, padT + plotH / 2);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'L_X [10^{44} erg/s]', 0, 0, {
      size: 10.5,
      color: th.textSec,
      align: 'center',
    });
    ctx.restore();

    drawMathText(ctx, 'REXCESS (Pratt+09)   eROSITA eRASS1   XRISM', padL + 8, padT + 14, {
      size: 9.8,
      color: th.textSec,
      align: 'left',
    });
  }

  destroy(): void {
    this.close({ silent: true });
    this.dispose();
    this.el?.remove();
  }
}

function drawStar(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  outerR: number,
  fill: string,
  stroke: string,
): void {
  if (!Number.isFinite(cx) || !Number.isFinite(cy) || !Number.isFinite(outerR) || outerR <= 0) {
    return;
  }
  const innerR = outerR * 0.45;
  ctx.save();
  ctx.beginPath();
  for (let i = 0; i < 10; i++) {
    const r = i % 2 === 0 ? outerR : innerR;
    const ang = -Math.PI / 2 + (i * Math.PI) / 5;
    const x = cx + r * Math.cos(ang);
    const y = cy + r * Math.sin(ang);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.strokeStyle = stroke;
  ctx.lineWidth = 1.4;
  ctx.stroke();
  ctx.restore();
}
