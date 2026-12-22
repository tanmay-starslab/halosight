import '../styles/transients-modal.css';
import { API_BASE } from '../api/client';
import { store } from '../state/store';
import { uisfx } from '../utils/uisfx';
import { drawMathText, escapeHtml, formatMathHtml } from '../utils/mathFormat';
import { iconSvg } from './IconSprite';

import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { bindBackdropClickGuard } from '../lib/modalOverlayGuard';
import { setupHiDpiCanvas } from '../utils/canvasHiDpi';
import { downloadTextFile } from '../lib/exportUtils';
import { getPlotTheme } from '../utils/plotTheme';
import { fmtSci, safeFixed, safeRoundLocale, safeSignedFixed } from '../utils/safeFormat';
import { bindRovingTablist, syncRovingTablistState } from '../lib/rovingTablist';
import { renderSkeletonCardStack, renderSkeletonLines } from '../lib/skeletonMarkup';
export type TransientsTabId = 'lightcurves' | 'kilonova' | 'tde' | 'snr';
export type TransientKindId = 'sn_ia' | 'sn_iip' | 'sn_ibc' | 'kilonova' | 'tde';

interface TransientFilterBand {
  id: string;
  label: string;
  survey: string;
  lambda_eff_a: number;
  lsst_m5_single_visit: number;
  ztf_m5_single_visit: number | null;
  color_hex: string;
}

interface TransientPresetSpec {
  id: TransientKindId;
  kind: TransientKindId;
  label: string;
  tag: string;
  redshift: number;
  distance_mpc: number | null;
  m_ej_msun: number;
  m_ni_msun: number;
  e_kin_51: number;
  kappa_cgs: number;
  r0_rsun: number;
  m_blue_msun: number;
  v_blue_c: number;
  kappa_blue_cgs: number;
  m_red_msun: number;
  v_red_c: number;
  kappa_red_cgs: number;
  log10_mbh_msun: number;
  m_star_msun: number;
  bh_spin: number;
  description: string;
  citation: string;
}

interface LightcurvePoint {
  time_days: number;
  l_bol_erg_s: number;
  l_input_erg_s: number;
  l_blue_erg_s: number;
  l_red_erg_s: number;
  t_eff_k: number;
  r_ph_cm: number;
  m_bol_abs: number;
  mag_u: number;
  mag_g: number;
  mag_r: number;
  mag_i: number;
  mag_z: number;
  mag_y: number;
  mag_ks: number;
  color_g_minus_r: number;
  color_g_minus_ks: number;
}

interface KilonovaDiagnostics {
  m_blue_msun: number;
  v_blue_c: number;
  kappa_blue_cgs: number;
  tau_diff_blue_days: number;
  m_red_msun: number;
  v_red_c: number;
  kappa_red_cgs: number;
  tau_diff_red_days: number;
  peak_r_mag_40mpc: number;
  peak_r_time_days: number;
  color_g_ks_1d: number;
  color_g_ks_5d: number;
  delta_g_ks_1_to_5d: number;
  at2017gfo_chi2_red: number;
  f_th_1d: number;
  f_th_7d: number;
  eps_r_1d_cgs: number;
  ejecta_total_msun: number;
  curve_40mpc: LightcurvePoint[];
}

interface TdeFallbackPoint {
  time_days: number;
  l_fallback_erg_s: number;
  l_eddington_capped_erg_s: number;
  l_edd_erg_s: number;
  mdot_msun_yr: number;
}

interface TdeDiagnostics {
  m_bh_msun: number;
  log10_mbh_msun: number;
  m_star_msun: number;
  r_star_rsun: number;
  bh_spin: number;
  r_tidal_cm: number;
  r_schw_cm: number;
  r_tidal_over_r_schw: number;
  m_hills_schw_msun: number;
  m_hills_kerr_msun: number;
  is_direct_capture_schw: boolean;
  is_direct_capture_kerr: boolean;
  t_fallback_days: number;
  mdot_peak_msun_yr: number;
  mdot_edd_msun_yr: number;
  eddington_ratio_peak: number;
  l_edd_erg_s: number;
  l_fb_peak_erg_s: number;
  l_capped_peak_erg_s: number;
  t_bb_k: number;
  fallback_curve: TdeFallbackPoint[];
}

interface TransientLightcurveResult {
  kind: TransientKindId;
  kind_id: string;
  label: string;
  redshift: number;
  distance_mpc: number;
  distance_modulus: number;
  m_ej_msun: number;
  m_ni_msun: number;
  e_kin_51: number;
  kappa_cgs: number;
  r0_rsun: number;
  v_ej_kms: number;
  tau_diff_days: number;
  t_gamma_days: number;
  plateau_days: number | null;
  t_peak_days: number;
  l_peak_erg_s: number;
  l_rad_at_peak_erg_s: number;
  m_bol_peak_abs: number;
  peak_mag_g: number;
  peak_mag_r: number;
  peak_mag_i: number;
  lsst_detectable_days_r: number;
  ztf_detectable_days_r: number;
  lsst_horizon_z_r: number;
  lsst_horizon_mpc_r: number;
  lightcurve: LightcurvePoint[];
  kilonova: KilonovaDiagnostics;
  tde: TdeDiagnostics;
  elapsed_ms: number;
}

interface SnapshotIsmEnvironment {
  snapshot_name: string;
  num_cells_used: number;
  median_nh_cm3: number;
  p16_nh_cm3: number;
  p84_nh_cm3: number;
  median_z_zsun: number;
  median_temp_k: number;
  median_cs_kms: number;
  central_mbh_msun: number | null;
}

interface SnrEvolutionPoint {
  time_yr: number;
  radius_pc: number;
  v_shock_kms: number;
  t_shock_k: number;
  m_swept_msun: number;
  p_radial_msun_kms: number;
  e_thermal_51: number;
  phase: string;
}

interface SnrDensityScalingPoint {
  n_h_cm3: number;
  p_term_z01_msun_kms: number;
  p_term_z1_msun_kms: number;
  p_term_z2_msun_kms: number;
  r_sf_z1_pc: number;
  t_sf_z1_kyr: number;
}

interface SnrFeedbackResult {
  e_sn_51: number;
  m_ej_msun: number;
  n_h_cm3: number;
  metallicity_zsun: number;
  c_s_kms: number;
  from_snapshot: boolean;
  snapshot_env: SnapshotIsmEnvironment | null;
  t_st_yr: number;
  r_st_pc: number;
  t_sf_yr: number;
  r_sf_pc: number;
  t_merge_yr: number;
  r_merge_pc: number;
  m_sf_msun: number;
  p_sf_msun_kms: number;
  p_term_msun_kms: number;
  p_boost_factor: number;
  evolution: SnrEvolutionPoint[];
  density_scaling: SnrDensityScalingPoint[];
  elapsed_ms: number;
}

interface At2017gfoObsPoint {
  time_days: number;
  band: string;
  mag_ab: number;
  mag_err: number;
  reference: string;
}

interface TdeObsBenchmark {
  name: string;
  redshift: number;
  log10_mbh_msun: number;
  m_star_est_msun: number;
  log10_l_peak_erg_s: number;
  t_bb_k: number;
  class_tag: string;
  reference: string;
}

interface HillsPlaneCurvePoint {
  m_star_msun: number;
  r_star_rsun: number;
  m_hills_schw_msun: number;
  m_hills_kerr_0998_msun: number;
}

interface TransientsBenchmarksBundle {
  presets: TransientPresetSpec[];
  filter_bands: TransientFilterBand[];
  at2017gfo_photometry: At2017gfoObsPoint[];
  tde_benchmarks: TdeObsBenchmark[];
  hills_plane_curve: HillsPlaneCurvePoint[];
}

export interface TransientsModalOptions {
  onNotify?: (message: string, sub?: string) => void;
  onClose?: () => void;
}

const VALID_TRANSIENT_TABS = new Set<TransientsTabId>(['lightcurves', 'kilonova', 'tde', 'snr']);
const VALID_TRANSIENT_KINDS = new Set<TransientKindId>([
  'sn_ia',
  'sn_iip',
  'sn_ibc',
  'kilonova',
  'tde',
]);
const VALID_EXPORT_FORMATS = new Set<'csv' | 'latex' | 'bibtex'>(['csv', 'latex', 'bibtex']);

const SLIDER_BOUNDS = {
  z: [0.001, 1.2, 0.05] as const,
  mej: [0.005, 20.0, 1.4] as const,
  mni: [0.0, 1.2, 0.6] as const,
  e51: [0.001, 5.0, 1.0] as const,
  mblue: [0.004, 0.06, 0.02] as const,
  mred: [0.005, 0.1, 0.045] as const,
  kred: [2.0, 20.0, 10.0] as const,
  logmbh: [5.0, 9.0, 6.4] as const,
  spin: [0.0, 0.99, 0.5] as const,
  lognh: [-3.0, 3.0, 0.0] as const,
};

function clampFinite(val: number, min: number, max: number, fallback: number): number {
  if (typeof val !== 'number' || !Number.isFinite(val)) return fallback;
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
    (typeof DOMException !== 'undefined' &&
      err instanceof DOMException &&
      err.name === 'AbortError') ||
    (err instanceof Error && err.name === 'AbortError')
  );
}

function isValidLightcurveResult(v: unknown): v is TransientLightcurveResult {
  return (
    isRecord(v) &&
    isRecordArray(v.lightcurve) &&
    isRecord(v.kilonova) &&
    isRecord(v.tde)
  );
}

function isValidSnrResult(v: unknown): v is SnrFeedbackResult {
  return (
    isRecord(v) &&
    isRecordArray(v.evolution) &&
    isRecordArray(v.density_scaling)
  );
}

function isValidBenchmarksBundle(v: unknown): v is TransientsBenchmarksBundle {
  return isRecord(v);
}

function finitePos(v: unknown): number | null {
  if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) return null;
  return v;
}

function getFiniteRange(values: readonly number[], positiveOnly = false): [number, number] | null {
  let minV = Infinity;
  let maxV = -Infinity;
  for (const v of values) {
    if (typeof v !== 'number' || !Number.isFinite(v)) continue;
    if (positiveOnly && v <= 0) continue;
    if (v < minV) minV = v;
    if (v > maxV) maxV = v;
  }
  if (!Number.isFinite(minV) || !Number.isFinite(maxV) || maxV <= minV) return null;
  return [minV, maxV];
}

export const PRESET_DEFAULTS: Record<
  TransientKindId,
  {
    z: number;
    mEj: number;
    mNi: number;
    e51: number;
    r0: number;
  }
> = {
  sn_ia: { z: 0.05, mEj: 1.4, mNi: 0.6, e51: 1.0, r0: 0.01 },
  sn_iip: { z: 0.03, mEj: 11.5, mNi: 0.055, e51: 1.0, r0: 550.0 },
  sn_ibc: { z: 0.05, mEj: 3.5, mNi: 0.2, e51: 1.5, r0: 2.0 },
  kilonova: { z: 0.0098, mEj: 0.065, mNi: 0.0, e51: 0.002, r0: 0.01 },
  tde: { z: 0.0206, mEj: 1.0, mNi: 0.0, e51: 1.0, r0: 1.0 },
};

export class TransientsModal {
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
  private activeTab: TransientsTabId = 'lightcurves';
  private kind: TransientKindId = 'sn_ia';

  // Supernova / Multiband parameters
  private redshift = 0.05;
  private mEj = 1.4;
  private mNi = 0.6;
  private eKin51 = 1.0;

  // Kilonova parameters
  private mBlue = 0.02;
  private mRed = 0.045;
  private kappaRed = 10.0;

  // TDE parameters
  private log10Mbh = 6.4;
  private mStar = 1.0;
  private bhSpin = 0.5;

  // SNR feedback parameters
  private log10Nh = 0.0;
  private zZsun = 1.0;
  private useSnapshotIsm = true;

  // Overlay toggles
  private showSurveyDepths = true;
  private showAt2017gfoPts = true;

  private lcData: TransientLightcurveResult | null = null;
  private snrData: SnrFeedbackResult | null = null;
  private benchmarks: TransientsBenchmarksBundle | null = null;
  private loading = false;
  private fetchTimer: number | null = null;
  private reqSeq = 0;

  private statusEl!: HTMLElement;
  private kindSelect!: HTMLSelectElement;
  private kpiStripEl!: HTMLElement;
  private lcTableBodyEl!: HTMLElement;
  private knTableBodyEl!: HTMLElement;
  private tdeTableBodyEl!: HTMLElement;
  private snrTableBodyEl!: HTMLElement;
  private snrSnapBadgeEl!: HTMLElement;

  private lcMagCanvas!: HTMLCanvasElement;
  private lcBolCanvas!: HTMLCanvasElement;
  private knFitCanvas!: HTMLCanvasElement;
  private knColorCanvas!: HTMLCanvasElement;
  private tdeHillsCanvas!: HTMLCanvasElement;
  private tdeFallbackCanvas!: HTMLCanvasElement;
  private snrRadiusCanvas!: HTMLCanvasElement;
  private snrMomentumCanvas!: HTMLCanvasElement;

  private abortCtrl: AbortController | null = null;
  private exportAbortCtrl: AbortController | null = null;
  private redrawRafId: number | null = null;
  private destroyed = false;
  private needsRefresh = false;
  private resizeObserver: ResizeObserver | null = null;
  private unsubStore: (() => void) | null = null;
  private backdropGuardCleanup: (() => void) | null = null;
  private eventCleanups: Array<() => void> = [];

  constructor(private opts: TransientsModalOptions = {}) {
    this.el = document.createElement('div');
    this.el.className = 'modal-backdrop trn-backdrop';
    this.el.setAttribute('aria-hidden', 'true');
    this.renderShell();
    this.bindEvents();

    this.unsubStore = store.subscribe((_state, changed) => {
      if (!this.destroyed && this.openFlag && (changed.has('theme') || changed.has('colorblindSafe'))) {
        this.redrawActiveTab();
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

  isOpen(): boolean {
    return this.openFlag;
  }

  open(tab?: TransientsTabId): void {
    if (this.destroyed) return;
    (this._focusTrap ??= new ModalFocusTrap(this.el, { onEscape: () => this.close() })).activate();
    if (tab && VALID_TRANSIENT_TABS.has(tab)) this.activeTab = tab;
    this.openFlag = true;
    this.el.classList.add('open');
    this.el.setAttribute('aria-hidden', 'false');
    uisfx.play('popover-open');
    this.attachResizeObserver();
    this.syncTabButtons();
    if (this.needsRefresh || !this.lcData || !this.snrData || !this.benchmarks) {
      this.needsRefresh = false;
      void this.refreshAll(!this.benchmarks);
    } else {
      this.scheduleRedraw();
    }
    this._bindRovingTablists();
  }

  close(opts?: { silent?: boolean }): void {
    this._unbindRovingTablists();
    this._focusTrap?.deactivate({ restoreFocus: !opts?.silent });
    this.cancelRedraw();
    this.exportAbortCtrl?.abort();
    this.exportAbortCtrl = null;
    if (!this.openFlag) return;
    this.openFlag = false;
    this.cancelPendingRequests(true);
    this.detachResizeObserver();
    this.el.classList.remove('open');
    this.el.setAttribute('aria-hidden', 'true');
    if (!opts?.silent) uisfx.play('popover-close');
    this.opts.onClose?.();
  }

  dispose(): void {
    this.destroyed = true;
    this.openFlag = false;
    this._unbindRovingTablists();
    this.cancelRedraw();
    this._focusTrap?.destroy();
    this._focusTrap = null;
    this.cancelPendingRequests(true);
    this.exportAbortCtrl?.abort();
    this.exportAbortCtrl = null;
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.unsubStore?.();
    this.unsubStore = null;
    this.backdropGuardCleanup?.();
    this.backdropGuardCleanup = null;
    if (Array.isArray(this.eventCleanups)) {
      for (const cleanup of this.eventCleanups) cleanup();
      this.eventCleanups = [];
    }
  }

  destroy(): void {
    this._unbindRovingTablists();
    this.dispose();
    if (typeof this.el?.remove === 'function') this.el.remove();
  }

  private attachResizeObserver(): void {
    if (this.resizeObserver || typeof ResizeObserver === 'undefined') return;
    if (typeof this.el?.querySelector !== 'function') return;
    const card = this.el.querySelector('.trn-card');
    if (!card) return;
    this.resizeObserver = new ResizeObserver(() => {
      if (!this.destroyed && this.openFlag) this.scheduleRedraw();
    });
    this.resizeObserver.observe(card);
  }

  private detachResizeObserver(): void {
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
  }

  private cancelPendingRequests(markDirty = false): void {
    const hadPending = this.fetchTimer !== null || this.abortCtrl !== null;
    if (this.fetchTimer !== null) {
      if (typeof window !== 'undefined' && typeof window.clearTimeout === 'function') {
        window.clearTimeout(this.fetchTimer);
      } else {
        clearTimeout(this.fetchTimer);
      }
      this.fetchTimer = null;
    }
    this.abortCtrl?.abort();
    this.abortCtrl = null;
    this.reqSeq += 1;
    if (hadPending) {
      this.loading = false;
      if (this.statusEl) this.statusEl.textContent = 'Ready';
      if (markDirty) this.needsRefresh = true;
    }
  }

  private renderShell(): void {
    this.el.innerHTML = `
      <div class="trn-card" role="dialog" aria-modal="true" aria-labelledby="cgs-transients-title" tabindex="-1">
        <header class="trn-header">
          <div class="trn-header-left">
            <span class="trn-header-icon" aria-hidden="true">${iconSvg('star', 14)}</span>
            <h2 id="cgs-transients-title" class="trn-title">${formatMathHtml('Supernova Feedback, Kilonovae (GW170817) & TDE Time-Domain')}</h2>
            <span class="trn-status mono" data-slot="status" role="status" aria-live="polite">Ready</span>
          </div>
          <div class="trn-header-controls">
            <label class="trn-preset-wrap" data-tip-title="Transient Channel Preset" data-tip="Switch between Type Ia Arnett, Type II-P Popov plateau, Stripped SN Ib/c, AT2017gfo r-process kilonova, and SMBH TDE.">
              <span class="trn-ctrl-label">Transient</span>
              <select class="trn-select" data-cursor="pointer" data-slot="kind-select" aria-label="Transient Channel Preset">
                <option value="sn_ia">SN Ia (Arnett 56Ni, z = 0.05)</option>
                <option value="sn_iip">SN II-P Plateau (Popov 1993)</option>
                <option value="sn_ibc">Stripped SN Ib/c (Core-Collapse)</option>
                <option value="kilonova">AT2017gfo / GW170817 Kilonova (40 Mpc)</option>
                <option value="tde">SMBH TDE (ASASSN-14li-like)</option>
              </select>
            </label>
            <button type="button" class="trn-btn" data-cursor="pointer" data-action="export-csv" data-tip-title="Export Light Curve CSV" data-tip="Download multiband ugrizy + Ks AB magnitudes and bolometric evolution as CSV.">CSV</button>
            <button type="button" class="trn-btn" data-cursor="pointer" data-action="export-latex" data-tip-title="Export ApJ LaTeX Table" data-tip="Download AASTeX deluxetable* summary of SN, kilonova, TDE, and SNR momentum parameters.">ApJ TeX</button>
            <button type="button" class="trn-btn" data-cursor="pointer" data-action="export-bibtex" data-tip-title="Export ADS BibTeX" data-tip="Download ADS BibTeX citations (Arnett 1982, Popov 1993, Metzger 2019, Hills 1975, Kim & Ostriker 2015).">BibTeX</button>
            <button type="button" class="trn-close-btn" data-cursor="pointer" data-action="close" aria-label="Close Transients">
              ${iconSvg('close', 14)}
            </button>
          </div>
        </header>

        <nav class="trn-tabs" role="tablist" aria-label="Time-Domain Multi-Messenger Views">
          <button type="button" id="trn-tab-lightcurves" aria-controls="trn-panel-lightcurves" class="trn-tab-btn active" role="tab" tabindex="0" aria-selected="true" data-cursor="pointer" data-tab="lightcurves"
            data-tip-title="Multiband ugrizy Light Curves"
            data-tip="Arnett (1982) and Popov (1993) SN, kilonova, and TDE ugrizy AB light curves against Rubin LSST and ZTF 5-sigma depths.">
            ${formatMathHtml('1. Multiband $ugrizy$ Light Curves (SN / Kilonova / TDE)')}
          </button>
          <button type="button" id="trn-tab-kilonova" aria-controls="trn-panel-kilonova" class="trn-tab-btn" role="tab" tabindex="-1" aria-selected="false" data-cursor="pointer" data-tab="kilonova"
            data-tip-title="AT2017gfo / GW170817 Kilonova Lab"
            data-tip="Metzger (2019) blue + red lanthanide two-component r-process kilonova compared against digitized AT2017gfo photometry at 40 Mpc.">
            ${formatMathHtml('2. AT2017gfo / GW170817 $r$-Process Kilonova Lab')}
          </button>
          <button type="button" id="trn-tab-tde" aria-controls="trn-panel-tde" class="trn-tab-btn" role="tab" tabindex="-1" aria-selected="false" data-cursor="pointer" data-tab="tde"
            data-tip-title="TDE Fallback & Hills Mass Plane"
            data-tip="Exact tidal radius vs. Schwarzschild/Kerr capture Hills mass and t⁻⁵/³ fallback luminosity against Eddington limit.">
            ${formatMathHtml('3. TDE Fallback & Hills Mass Plane')}
          </button>
          <button type="button" id="trn-tab-snr" aria-controls="trn-panel-snr" class="trn-tab-btn" role="tab" tabindex="-1" aria-selected="false" data-cursor="pointer" data-tab="snr"
            data-tip-title="Sedov-Taylor / Snowplow SNR ISM Feedback"
            data-tip="Free expansion, Sedov-Taylor t^(2/5), shell cooling t_sf, and Kim & Ostriker (2015) terminal radial momentum from active snapshot ISM.">
            ${formatMathHtml('4. Sedov-Taylor / Snowplow SNR ISM Feedback')}
          </button>
        </nav>

        <div class="trn-body">
          <aside class="trn-sidebar" aria-label="Transient and Host ISM Parameters">
            <div class="trn-section-head">Supernova &amp; Survey Parameters</div>

            <div class="trn-slider-row">
              <div class="trn-slider-head">
                <span>${formatMathHtml('Redshift $z$')}</span>
                <span class="mono" data-val="z">0.050</span>
              </div>
              <input type="range" data-cursor="pointer" data-slider="z" min="0.001" max="1.20" step="0.0002" value="0.05" aria-label="Transient redshift z" />
            </div>

            <div class="trn-slider-row">
              <div class="trn-slider-head">
                <span>${formatMathHtml('Ejecta Mass $M_{\\rm ej}$ [$M_\\odot$]')}</span>
                <span class="mono" data-val="mej">1.40</span>
              </div>
              <input type="range" data-cursor="pointer" data-slider="mej" min="0.005" max="20.0" step="0.005" value="1.40" aria-label="Supernova ejecta mass" />
            </div>

            <div class="trn-slider-row">
              <div class="trn-slider-head">
                <span>${formatMathHtml('Nickel Mass $M_{\\rm Ni}$ [$M_\\odot$]')}</span>
                <span class="mono" data-val="mni">0.60</span>
              </div>
              <input type="range" data-cursor="pointer" data-slider="mni" min="0.00" max="1.20" step="0.005" value="0.60" aria-label="Nickel-56 mass" />
            </div>

            <div class="trn-slider-row">
              <div class="trn-slider-head">
                <span>${formatMathHtml('Kinetic Energy $E_{51}$ [$10^{51}$ erg]')}</span>
                <span class="mono" data-val="e51">1.00</span>
              </div>
              <input type="range" data-cursor="pointer" data-slider="e51" min="0.001" max="5.00" step="0.001" value="1.00" aria-label="Explosion energy E51" />
            </div>

            <div class="trn-section-head">Kilonova (AT2017gfo) Ejecta</div>

            <div class="trn-slider-row">
              <div class="trn-slider-head">
                <span>${formatMathHtml('Blue Ejecta $M_{\\rm blue}$ [$M_\\odot$]')}</span>
                <span class="mono" data-val="mblue">0.020</span>
              </div>
              <input type="range" data-cursor="pointer" data-slider="mblue" min="0.004" max="0.060" step="0.002" value="0.020" aria-label="Kilonova blue ejecta mass" />
            </div>

            <div class="trn-slider-row">
              <div class="trn-slider-head">
                <span>${formatMathHtml('Red Ejecta $M_{\\rm red}$ [$M_\\odot$]')}</span>
                <span class="mono" data-val="mred">0.045</span>
              </div>
              <input type="range" data-cursor="pointer" data-slider="mred" min="0.005" max="0.100" step="0.002" value="0.045" aria-label="Kilonova red ejecta mass" />
            </div>

            <div class="trn-slider-row">
              <div class="trn-slider-head">
                <span>${formatMathHtml('Lanthanide $\\kappa_{\\rm red}$ [cm$^2$ g$^{-1}$]')}</span>
                <span class="mono" data-val="kred">10.0</span>
              </div>
              <input type="range" data-cursor="pointer" data-slider="kred" min="2.0" max="20.0" step="0.5" value="10.0" aria-label="Kilonova red opacity" />
            </div>

            <div class="trn-section-head">TDE SMBH &amp; SNR Host ISM</div>

            <div class="trn-slider-row">
              <div class="trn-slider-head">
                <span>${formatMathHtml('$\\log_{10}(M_{\\rm BH}/M_\\odot)$')}</span>
                <span class="mono" data-val="logmbh">6.40</span>
              </div>
              <input type="range" data-cursor="pointer" data-slider="logmbh" min="5.0" max="9.0" step="0.05" value="6.40" aria-label="SMBH mass for TDE" />
            </div>

            <div class="trn-slider-row">
              <div class="trn-slider-head">
                <span>${formatMathHtml('Kerr Spin $a_\\star$ (TDE Hills)')}</span>
                <span class="mono" data-val="spin">0.50</span>
              </div>
              <input type="range" data-cursor="pointer" data-slider="spin" min="0.00" max="0.99" step="0.01" value="0.50" aria-label="SMBH Kerr spin" />
            </div>

            <div class="trn-slider-row">
              <div class="trn-slider-head">
                <span>${formatMathHtml('ISM $\\log_{10}(n_H)$ [cm$^{-3}$]')}</span>
                <span class="mono" data-val="lognh">0.00</span>
              </div>
              <input type="range" data-cursor="pointer" data-slider="lognh" min="-3.0" max="3.0" step="0.10" value="0.00" aria-label="Ambient ISM log density" />
            </div>

            <div class="trn-toggles">
              <label class="trn-check" data-cursor="pointer">
                <input type="checkbox" data-cursor="pointer" data-toggle="depths" checked />
                <span>${formatMathHtml('Rubin LSST & ZTF 5$\\sigma$ Depths')}</span>
              </label>
              <label class="trn-check" data-cursor="pointer">
                <input type="checkbox" data-cursor="pointer" data-toggle="obs2017" checked />
                <span>AT2017gfo / GW170817 Photometry</span>
              </label>
              <label class="trn-check" data-cursor="pointer">
                <input type="checkbox" data-cursor="pointer" data-toggle="snap-ism" checked />
                <span>${formatMathHtml('Sync SNR $n_H, Z$ from Snapshot')}</span>
              </label>
            </div>

            <div class="trn-physics-box">
              <div class="trn-physics-title">Multi-Messenger Models</div>
              <div class="trn-physics-line">${formatMathHtml('Arnett (1982) $^{56}\\mathrm{Ni}$, Popov (1993) II-P')}</div>
              <div class="trn-physics-line">${formatMathHtml('Metzger (2019) $r$-process, Hills (1975) TDE')}</div>
              <div class="trn-physics-line">${formatMathHtml('Kim & Ostriker (2015) $p_{\\rm term}(n_H, Z)$')}</div>
            </div>
          </aside>

          <section class="trn-main">
            <div class="trn-kpi-strip" data-slot="kpi-strip"></div>

            <!-- Tab 1: Multiband ugrizy Light Curves -->
            <div class="trn-panel active" id="trn-panel-lightcurves" role="tabpanel" aria-labelledby="trn-tab-lightcurves" data-panel="lightcurves">
              <div class="trn-canvas-card trn-hero-card">
                <div class="trn-card-head">
                  <span class="trn-card-title">${formatMathHtml('Rubin LSST $ugrizy$ AB Light Curves vs. $5\\sigma$ Single-Visit Horizons')}</span>
                  <span class="trn-badge mono" data-slot="lc-badge">LSST r-band</span>
                </div>
                <div class="trn-canvas-wrap trn-hero-wrap">
                  <canvas role="img" class="trn-canvas" data-cursor="crosshair" data-canvas="lc-mag" aria-label="Transients light curve mag plot"></canvas>
                </div>
              </div>
              <div class="trn-grid-2">
                <div class="trn-canvas-card">
                  <div class="trn-card-head">
                    <span class="trn-card-title">${formatMathHtml('Bolometric $L_{\\rm bol}(t)$ vs. Heating & Photospheric $T_{\\rm eff}(t)$')}</span>
                    <span class="trn-badge mono" data-slot="bol-badge">Arnett Rule</span>
                  </div>
                  <div class="trn-canvas-wrap trn-sub-wrap">
                    <canvas role="img" class="trn-canvas" data-cursor="crosshair" data-canvas="lc-bol" aria-label="Transients light curve bol plot"></canvas>
                  </div>
                </div>
                <div class="trn-table-card">
                  <div class="trn-card-head">
                    <span class="trn-card-title">Survey Detectability &amp; Peak Diagnostics</span>
                    <span class="trn-badge mono">Planck18</span>
                  </div>
                  <div class="trn-table-scroll">
                    <table class="trn-table">
                      <thead>
                        <tr>
                          <th>Metric</th>
                          <th>Model Value</th>
                          <th>Horizon / Note</th>
                        </tr>
                      </thead>
                      <tbody data-slot="lc-table-body"></tbody>
                    </table>
                  </div>
                </div>
              </div>
            </div>

            <!-- Tab 2: AT2017gfo / GW170817 Kilonova Lab -->
            <div class="trn-panel" id="trn-panel-kilonova" role="tabpanel" aria-labelledby="trn-tab-kilonova" data-panel="kilonova" hidden>
              <div class="trn-grid-2 trn-grid-tall">
                <div class="trn-canvas-card">
                  <div class="trn-card-head">
                    <span class="trn-card-title">${formatMathHtml('Metzger (2019) Two-Component Fit vs. AT2017gfo ($D = 40$ Mpc)')}</span>
                    <span class="trn-badge mono" data-slot="kn-chi2-badge">chi2 --</span>
                  </div>
                  <div class="trn-canvas-wrap trn-tall-wrap">
                    <canvas role="img" class="trn-canvas" data-cursor="crosshair" data-canvas="kn-fit" aria-label="Transients kn fit plot"></canvas>
                  </div>
                </div>
                <div class="trn-canvas-card">
                  <div class="trn-card-head">
                    <span class="trn-card-title">${formatMathHtml('Rapid Redward $g - K_s$ Evolution & Blue / Red $L_{\\rm bol}(t)$')}</span>
                    <span class="trn-badge mono" data-slot="kn-color-badge">g - Ks</span>
                  </div>
                  <div class="trn-canvas-wrap trn-tall-wrap">
                    <canvas role="img" class="trn-canvas" data-cursor="crosshair" data-canvas="kn-color" aria-label="Transients kn color plot"></canvas>
                  </div>
                </div>
              </div>
              <div class="trn-table-card">
                <div class="trn-table-scroll">
                  <table class="trn-table">
                    <thead>
                      <tr>
                        <th>Component</th>
                        <th>Ejecta Mass</th>
                        <th>Velocity</th>
                        <th>Opacity</th>
                        <th>Diffusion Timescale</th>
                        <th>Physical Origin</th>
                      </tr>
                    </thead>
                    <tbody data-slot="kn-table-body"></tbody>
                  </table>
                </div>
              </div>
            </div>

            <!-- Tab 3: TDE Fallback & Hills Mass Plane -->
            <div class="trn-panel" id="trn-panel-tde" role="tabpanel" aria-labelledby="trn-tab-tde" data-panel="tde" hidden>
              <div class="trn-grid-2 trn-grid-tall">
                <div class="trn-canvas-card">
                  <div class="trn-card-head">
                    <span class="trn-card-title">${formatMathHtml('Hills Mass Plane: $M_{\\rm BH}$ vs. $M_\\star$ ($R_t = R_s$ & Kerr $a_\\star$)')}</span>
                    <span class="trn-badge mono" data-slot="tde-hills-badge">Disruptable</span>
                  </div>
                  <div class="trn-canvas-wrap trn-tall-wrap">
                    <canvas role="img" class="trn-canvas" data-cursor="crosshair" data-canvas="tde-hills" aria-label="Transients tde hills plot"></canvas>
                  </div>
                </div>
                <div class="trn-canvas-card">
                  <div class="trn-card-head">
                    <span class="trn-card-title">${formatMathHtml('TDE Fallback $L_{\\rm TDE}(t) \\propto (t/t_{\\rm fb})^{-5/3}$ vs. $L_{\\rm Edd}$')}</span>
                    <span class="trn-badge mono" data-slot="tde-edd-badge">Eddington</span>
                  </div>
                  <div class="trn-canvas-wrap trn-tall-wrap">
                    <canvas role="img" class="trn-canvas" data-cursor="crosshair" data-canvas="tde-fallback" aria-label="Transients tde fallback plot"></canvas>
                  </div>
                </div>
              </div>
              <div class="trn-table-card">
                <div class="trn-table-scroll">
                  <table class="trn-table">
                    <thead>
                      <tr>
                        <th>TDE Event</th>
                        <th>Redshift</th>
                        <th>${formatMathHtml('$\\log_{10} M_{\\rm BH}$')}</th>
                        <th>${formatMathHtml('$\\log_{10} L_{\\rm peak}$')}</th>
                        <th>${formatMathHtml('$T_{\\rm BB}$ [K]')}</th>
                        <th>Classification</th>
                      </tr>
                    </thead>
                    <tbody data-slot="tde-table-body"></tbody>
                  </table>
                </div>
              </div>
            </div>

            <!-- Tab 4: Sedov-Taylor / Snowplow SNR ISM Feedback -->
            <div class="trn-panel" id="trn-panel-snr" role="tabpanel" aria-labelledby="trn-tab-snr" data-panel="snr" hidden>
              <div class="trn-grid-2 trn-grid-tall">
                <div class="trn-canvas-card">
                  <div class="trn-card-head">
                    <span class="trn-card-title">${formatMathHtml('SNR Shock $R_{\\rm SNR}(t)$: Free $\\to$ Sedov-Taylor ($t^{2/5}$) $\\to$ Snowplow')}</span>
                    <span class="trn-badge mono" data-slot="snr-phase-badge">t_sf --</span>
                  </div>
                  <div class="trn-canvas-wrap trn-tall-wrap">
                    <canvas role="img" class="trn-canvas" data-cursor="crosshair" data-canvas="snr-radius" aria-label="Transients snr radius plot"></canvas>
                  </div>
                </div>
                <div class="trn-canvas-card">
                  <div class="trn-card-head">
                    <span class="trn-card-title">${formatMathHtml('Terminal Momentum $p_{\\rm term}(n_H, Z)$ (Kim & Ostriker 2015)')}</span>
                    <span class="trn-badge mono" data-slot="snr-snap-badge">ISM</span>
                  </div>
                  <div class="trn-canvas-wrap trn-tall-wrap">
                    <canvas role="img" class="trn-canvas" data-cursor="crosshair" data-canvas="snr-momentum" aria-label="Transients snr momentum plot"></canvas>
                  </div>
                </div>
              </div>
              <div class="trn-table-card">
                <div class="trn-table-scroll">
                  <table class="trn-table">
                    <thead>
                      <tr>
                        <th>SNR Transition / ISM Metric</th>
                        <th>Time / Density</th>
                        <th>Radius / Scale</th>
                        <th>Momentum / Energy</th>
                        <th>Physical Regime</th>
                      </tr>
                    </thead>
                    <tbody data-slot="snr-table-body"></tbody>
                  </table>
                </div>
              </div>
            </div>
          </section>
        </div>
      </div>
    `;

    this.statusEl = this.el.querySelector('[data-slot="status"]')!;
    this.kindSelect = this.el.querySelector('[data-slot="kind-select"]')!;
    this.kpiStripEl = this.el.querySelector('[data-slot="kpi-strip"]')!;
    this.lcTableBodyEl = this.el.querySelector('[data-slot="lc-table-body"]')!;
    this.knTableBodyEl = this.el.querySelector('[data-slot="kn-table-body"]')!;
    this.tdeTableBodyEl = this.el.querySelector('[data-slot="tde-table-body"]')!;
    this.snrTableBodyEl = this.el.querySelector('[data-slot="snr-table-body"]')!;
    this.snrSnapBadgeEl = this.el.querySelector('[data-slot="snr-snap-badge"]')!;

    this.lcMagCanvas = this.el.querySelector('[data-canvas="lc-mag"]')!;
    this.lcBolCanvas = this.el.querySelector('[data-canvas="lc-bol"]')!;
    this.knFitCanvas = this.el.querySelector('[data-canvas="kn-fit"]')!;
    this.knColorCanvas = this.el.querySelector('[data-canvas="kn-color"]')!;
    this.tdeHillsCanvas = this.el.querySelector('[data-canvas="tde-hills"]')!;
    this.tdeFallbackCanvas = this.el.querySelector('[data-canvas="tde-fallback"]')!;
    this.snrRadiusCanvas = this.el.querySelector('[data-canvas="snr-radius"]')!;
    this.snrMomentumCanvas = this.el.querySelector('[data-canvas="snr-momentum"]')!;
    this.renderColdSkeletons();
  }

  private renderColdSkeletons(): void {
    this.kpiStripEl.innerHTML = `<div style="grid-column: 1 / -1;">${renderSkeletonCardStack({
      label: 'Loading transient KPI diagnostics',
      cards: [{ titleWidth: 42, lineWidths: [82, 60], compact: true }],
    })}</div>`;
    this.lcTableBodyEl.innerHTML = `<tr><td colspan="3">${renderSkeletonLines({
      label: 'Loading survey detectability diagnostics',
      widths: [58, 84, 70],
      includeTitle: true,
      compact: true,
    })}</td></tr>`;
    this.knTableBodyEl.innerHTML = `<tr><td colspan="6">${renderSkeletonLines({
      label: 'Loading AT2017gfo kilonova ejecta diagnostics',
      widths: [52, 86, 68],
      includeTitle: true,
      compact: true,
    })}</td></tr>`;
    this.tdeTableBodyEl.innerHTML = `<tr><td colspan="6">${renderSkeletonLines({
      label: 'Loading TDE observational benchmarks',
      widths: [56, 82, 64],
      includeTitle: true,
      compact: true,
    })}</td></tr>`;
    this.snrTableBodyEl.innerHTML = `<tr><td colspan="5">${renderSkeletonLines({
      label: 'Loading Sedov-Taylor SNR feedback diagnostics',
      widths: [60, 80, 66],
      includeTitle: true,
      compact: true,
    })}</td></tr>`;
  }

  private bindEvents(): void {
    this.backdropGuardCleanup = bindBackdropClickGuard(this.el, () => this.close());

    this.on(this.el.querySelector('[data-action="close"]'), 'click', () => this.close());
    this.on(this.el.querySelector('[data-action="export-csv"]'), 'click', () => void this.handleExport('csv'));
    this.on(this.el.querySelector('[data-action="export-latex"]'), 'click', () => void this.handleExport('latex'));
    this.on(this.el.querySelector('[data-action="export-bibtex"]'), 'click', () => void this.handleExport('bibtex'));

    this.el.querySelectorAll<HTMLButtonElement>('.trn-tab-btn').forEach((btn) => {
      this.on(btn, 'click', () => {
        const tab = btn.dataset.tab as TransientsTabId | undefined;
        if (!tab || !VALID_TRANSIENT_TABS.has(tab) || tab === this.activeTab) return;
        this.activeTab = tab;
        uisfx.play('select');
        this.syncTabButtons();
        this.scheduleRedraw();
      });
    });

    this.on(this.kindSelect, 'change', () => {
      const next = this.kindSelect.value as TransientKindId;
      if (!VALID_TRANSIENT_KINDS.has(next)) {
        this.kindSelect.value = this.kind;
        return;
      }
      this.applyKindDefaults(next);
      uisfx.play('select');
      this.scheduleRefresh();
    });

    const bindSlider = (key: keyof typeof SLIDER_BOUNDS, onVal: (v: number) => void) => {
      const input = this.el.querySelector<HTMLInputElement>(`[data-slider="${key}"]`);
      if (!input) return;
      const [min, max, fallback] = SLIDER_BOUNDS[key];
      this.on(input, 'input', () => {
        const raw = Number(input.value);
        if (!Number.isFinite(raw)) return;
        const clamped = clampFinite(raw, min, max, fallback);
        if (clamped !== raw) input.value = String(clamped);
        onVal(clamped);
        this.syncSliderLabels();
        this.scheduleRefresh();
      });
    };

    bindSlider('z', (v) => {
      this.redshift = v;
    });
    bindSlider('mej', (v) => {
      this.mEj = v;
    });
    bindSlider('mni', (v) => {
      this.mNi = v;
    });
    bindSlider('e51', (v) => {
      this.eKin51 = v;
    });
    bindSlider('mblue', (v) => {
      this.mBlue = v;
    });
    bindSlider('mred', (v) => {
      this.mRed = v;
    });
    bindSlider('kred', (v) => {
      this.kappaRed = v;
    });
    bindSlider('logmbh', (v) => {
      this.log10Mbh = v;
    });
    bindSlider('spin', (v) => {
      this.bhSpin = v;
    });
    bindSlider('lognh', (v) => {
      this.log10Nh = v;
      this.useSnapshotIsm = false;
      const cb = this.el.querySelector<HTMLInputElement>('[data-toggle="snap-ism"]');
      if (cb) cb.checked = false;
    });

    const bindToggle = (key: string, onChange: (checked: boolean) => void) => {
      const cb = this.el.querySelector<HTMLInputElement>(`[data-toggle="${key}"]`);
      if (!cb) return;
      this.on(cb, 'change', () => {
        onChange(cb.checked);
        uisfx.play(cb.checked ? 'toggle-on' : 'toggle-off');
      });
    };

    bindToggle('depths', (c) => {
      this.showSurveyDepths = c;
      this.redrawActiveTab();
    });
    bindToggle('obs2017', (c) => {
      this.showAt2017gfoPts = c;
      this.redrawActiveTab();
    });
    bindToggle('snap-ism', (c) => {
      this.useSnapshotIsm = c;
      this.scheduleRefresh();
    });

    this.syncSliderLabels();
  }

  private applyKindDefaults(kind: TransientKindId): void {
    if (!VALID_TRANSIENT_KINDS.has(kind)) return;
    this.kind = kind;
    const d = PRESET_DEFAULTS[kind];
    this.redshift = clampFinite(d.z, ...SLIDER_BOUNDS.z);
    this.mEj = clampFinite(d.mEj, ...SLIDER_BOUNDS.mej);
    this.mNi = clampFinite(d.mNi, ...SLIDER_BOUNDS.mni);
    this.eKin51 = clampFinite(d.e51, ...SLIDER_BOUNDS.e51);
    const setSlider = (key: string, val: number) => {
      const el = this.el.querySelector<HTMLInputElement>(`[data-slider="${key}"]`);
      if (el) el.value = String(val);
    };
    setSlider('z', this.redshift);
    setSlider('mej', this.mEj);
    setSlider('mni', this.mNi);
    setSlider('e51', this.eKin51);
    this.syncSliderLabels();
  }

  private syncSliderLabels(): void {
    const setVal = (key: string, text: string) => {
      const el = this.el.querySelector(`[data-val="${key}"]`);
      if (el) el.textContent = text;
    };
    setVal('z', safeFixed(this.redshift, this.redshift < 0.02 ? 4 : 3));
    setVal('mej', safeFixed(this.mEj, this.mEj < 0.1 ? 3 : 2));
    setVal('mni', safeFixed(this.mNi, this.mNi > 0 && this.mNi < 0.1 ? 3 : 2));
    setVal('e51', safeFixed(this.eKin51, this.eKin51 < 0.05 ? 3 : 2));
    setVal('mblue', safeFixed(this.mBlue, 3));
    setVal('mred', safeFixed(this.mRed, 3));
    setVal('kred', safeFixed(this.kappaRed, 1));
    setVal('logmbh', safeFixed(this.log10Mbh, 2));
    setVal('spin', safeFixed(this.bhSpin, 2));
    setVal('lognh', safeFixed(this.log10Nh, 2));
  }

  private syncTabButtons(): void {
    syncRovingTablistState(Array.from(this.el.querySelectorAll<HTMLButtonElement>('.trn-tab-btn')), (btn) => btn.dataset.tab === this.activeTab);
    this.el.querySelectorAll<HTMLElement>('.trn-panel').forEach((panel) => {
      const active = panel.dataset.panel === this.activeTab;
      panel.classList.toggle('active', active);
      panel.hidden = !active;
    });
  }

  private scheduleRefresh(): void {
    if (this.destroyed) return;
    if (this.fetchTimer !== null) {
      if (typeof window !== 'undefined' && typeof window.clearTimeout === 'function') {
        window.clearTimeout(this.fetchTimer);
      } else {
        clearTimeout(this.fetchTimer);
      }
    }
    const setFn =
      typeof window !== 'undefined' && typeof window.setTimeout === 'function'
        ? window.setTimeout.bind(window)
        : setTimeout;
    this.fetchTimer = setFn(() => {
      this.fetchTimer = null;
      if (!this.destroyed && this.openFlag) void this.refreshAll(false);
    }, 90) as unknown as number;
  }

  private buildLightcurvePayload(): Record<string, unknown> {
    const z = clampFinite(this.redshift, ...SLIDER_BOUNDS.z);
    const payload: Record<string, unknown> = {
      kind: VALID_TRANSIENT_KINDS.has(this.kind) ? this.kind : 'sn_ia',
      redshift: z,
      m_ej_msun: clampFinite(this.mEj, ...SLIDER_BOUNDS.mej),
      m_ni_msun: clampFinite(this.mNi, ...SLIDER_BOUNDS.mni),
      e_kin_51: clampFinite(this.eKin51, ...SLIDER_BOUNDS.e51),
      m_blue_msun: clampFinite(this.mBlue, ...SLIDER_BOUNDS.mblue),
      m_red_msun: clampFinite(this.mRed, ...SLIDER_BOUNDS.mred),
      kappa_red_cgs: clampFinite(this.kappaRed, ...SLIDER_BOUNDS.kred),
      log10_mbh_msun: clampFinite(this.log10Mbh, ...SLIDER_BOUNDS.logmbh),
      m_star_msun: clampFinite(this.mStar, 0.1, 20.0, 1.0),
      bh_spin: clampFinite(this.bhSpin, ...SLIDER_BOUNDS.spin),
      n_points: 120,
    };
    if (this.kind === 'kilonova' && Math.abs(z - 0.0098) < 0.002) {
      payload.distance_mpc = 40.0;
    }
    return payload;
  }

  private buildSnrPayload(): Record<string, unknown> {
    const e51 = clampFinite(this.eKin51, ...SLIDER_BOUNDS.e51);
    const mEj = clampFinite(this.mEj, ...SLIDER_BOUNDS.mej);
    const logNh = clampFinite(this.log10Nh, ...SLIDER_BOUNDS.lognh);
    const zZsun = clampFinite(this.zZsun, 0.01, 10.0, 1.0);
    const payload: Record<string, unknown> = {
      e_sn_51: Math.max(0.2, e51),
      m_ej_msun: Math.max(1.0, mEj),
      use_snapshot_ism: this.useSnapshotIsm,
      n_points: 100,
    };
    if (!this.useSnapshotIsm) {
      payload.n_h_cm3 = Math.pow(10, logNh);
      payload.metallicity_zsun = zZsun;
    }
    return payload;
  }

  private async refreshAll(loadBenchmarks: boolean): Promise<void> {
    if (this.destroyed) return;
    this.abortCtrl?.abort();
    const ctrl = new AbortController();
    this.abortCtrl = ctrl;
    this.needsRefresh = false;
    const seq = ++this.reqSeq;
    this.loading = true;
    this.statusEl.textContent = 'Computing...';
    if (!this.lcData || !this.snrData) {
      this.renderColdSkeletons();
    }

    try {
      const reqs: Promise<Response>[] = [
        fetch(`${API_BASE}/api/transients/lightcurve`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: ctrl.signal,
          body: JSON.stringify(this.buildLightcurvePayload()),
        }),
        fetch(`${API_BASE}/api/transients/snr-feedback`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: ctrl.signal,
          body: JSON.stringify(this.buildSnrPayload()),
        }),
      ];
      if (loadBenchmarks || !this.benchmarks) {
        reqs.push(fetch(`${API_BASE}/api/transients/benchmarks`, { signal: ctrl.signal }));
      }

      const responses = await Promise.all(reqs);
      if (ctrl.signal.aborted || seq !== this.reqSeq || this.destroyed || !this.openFlag) return;
      if (!responses[0].ok || !responses[1].ok) {
        throw new Error(`HTTP ${responses[0].status}/${responses[1].status}`);
      }

      const rawLc: unknown = await responses[0].json();
      const rawSnr: unknown = await responses[1].json();
      const rawBench: unknown = responses[2]?.ok ? await responses[2].json() : undefined;
      if (ctrl.signal.aborted || seq !== this.reqSeq || this.destroyed || !this.openFlag) return;
      if (!isValidLightcurveResult(rawLc) || !isValidSnrResult(rawSnr)) {
        throw new Error('Malformed transients response payload');
      }
      const lcData = rawLc;
      const snrData = rawSnr;
      const benchmarks = isValidBenchmarksBundle(rawBench) ? rawBench : undefined;
      this.lcData = lcData;
      this.snrData = snrData;
      if (benchmarks) this.benchmarks = benchmarks;

      if (this.snrData.from_snapshot && this.snrData.snapshot_env) {
        const nh = finitePos(this.snrData.n_h_cm3);
        if (nh !== null) {
          this.log10Nh = clampFinite(Math.log10(Math.max(1e-4, nh)), ...SLIDER_BOUNDS.lognh);
          const nhSlider = this.el.querySelector<HTMLInputElement>('[data-slider="lognh"]');
          if (nhSlider) nhSlider.value = String(this.log10Nh.toFixed(2));
          this.syncSliderLabels();
        }
      }

      this.loading = false;
      const totalElapsed =
        (Number.isFinite(this.lcData.elapsed_ms) ? this.lcData.elapsed_ms : 0) +
        (Number.isFinite(this.snrData.elapsed_ms) ? this.snrData.elapsed_ms : 0);
      this.statusEl.textContent = `${totalElapsed.toFixed(1)} ms`;
      this.renderKpis();
      this.renderTables();
      this.redrawActiveTab();
    } catch (err) {
      if (ctrl.signal.aborted || isAbortError(err) || seq !== this.reqSeq || this.destroyed || !this.openFlag) {
        return;
      }
      this.loading = false;
      this.statusEl.textContent = 'Error';
      if (!this.lcData || !this.snrData) {
        this.kpiStripEl.innerHTML = '';
        this.lcTableBodyEl.innerHTML = `<tr><td colspan="3">Transient synthesis unavailable.</td></tr>`;
        this.knTableBodyEl.innerHTML = `<tr><td colspan="6">Kilonova diagnostics unavailable.</td></tr>`;
        this.tdeTableBodyEl.innerHTML = `<tr><td colspan="6">TDE benchmarks unavailable.</td></tr>`;
        this.snrTableBodyEl.innerHTML = `<tr><td colspan="5">SNR feedback diagnostics unavailable.</td></tr>`;
      }
      const msg = (err instanceof Error ? err.message : String(err)).slice(0, 240);
      this.opts.onNotify?.('Transients Studio computation failed', msg);
    } finally {
      if (this.abortCtrl === ctrl) this.abortCtrl = null;
    }
  }

  private async handleExport(format: 'csv' | 'latex' | 'bibtex'): Promise<void> {
    if (this.destroyed || !VALID_EXPORT_FORMATS.has(format)) return;
    this.exportAbortCtrl?.abort();
    const ctrl = new AbortController();
    this.exportAbortCtrl = ctrl;
    try {
      const resp = await fetch(`${API_BASE}/api/transients/export`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: ctrl.signal,
        body: JSON.stringify({
          format,
          lightcurve: this.buildLightcurvePayload(),
          snr: this.buildSnrPayload(),
        }),
      });
      if (this.destroyed || ctrl.signal.aborted || !this.openFlag) return;
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const json: unknown = await resp.json();
      if (this.destroyed || ctrl.signal.aborted || !this.openFlag) return;
      if (
        !isRecord(json) ||
        typeof json.content !== 'string' ||
        json.content.length === 0 ||
        typeof json.filename !== 'string' ||
        json.filename.length === 0
      ) {
        throw new Error('Malformed export payload');
      }
      const mime = format === 'csv' ? 'text/csv;charset=utf-8' : 'text/plain;charset=utf-8';
      downloadTextFile(json.content, json.filename, mime);
      uisfx.play('select');
      this.opts.onNotify?.(`Exported ${format.toUpperCase()}`, json.filename);
    } catch (err) {
      if (this.destroyed || ctrl.signal.aborted || isAbortError(err) || !this.openFlag) return;
      const msg = (err instanceof Error ? err.message : String(err)).slice(0, 240);
      this.opts.onNotify?.('Export failed', msg);
    } finally {
      if (this.exportAbortCtrl === ctrl) this.exportAbortCtrl = null;
    }
  }

  private renderKpis(): void {
    const lc = this.lcData;
    const snr = this.snrData;
    if (!lc || !snr) return;

    const kn = lc.kilonova;
    const tde = lc.tde;
    const items: Array<{ label: string; value: string; sub: string; tone?: string }> = [
      {
        label: formatMathHtml('Peak $L_{\\rm bol}$'),
        value: `${fmtSci(lc.l_peak_erg_s, 2)} erg/s`,
        sub: formatMathHtml(`$t_{\\rm peak} = ${safeFixed(lc.t_peak_days, 1)}$ d`),
      },
      {
        label: formatMathHtml('Peak $r$-band AB'),
        value: `${safeFixed(lc.peak_mag_r, 2)} mag`,
        sub: formatMathHtml(`$M_{\\rm bol} = ${safeFixed(lc.m_bol_peak_abs, 2)}$`),
      },
      {
        label: formatMathHtml('LSST $5\\sigma$ Horizon'),
        value: `z = ${safeFixed(lc.lsst_horizon_z_r, 3)}`,
        sub: `${safeRoundLocale(lc.lsst_horizon_mpc_r)} Mpc (${safeRoundLocale(lc.lsst_detectable_days_r)} d)`,
        tone: 'accent',
      },
      {
        label: formatMathHtml('AT2017gfo $\\Delta(g-K_s)$'),
        value: `${safeSignedFixed(kn.delta_g_ks_1_to_5d, 2)} mag`,
        sub: `r_pk = ${safeFixed(kn.peak_r_mag_40mpc, 2)} AB (40 Mpc)`,
      },
      {
        label: formatMathHtml('TDE Hills $M_{\\rm Hills}$'),
        value: `${fmtSci(tde.m_hills_kerr_msun, 2)} M☉`,
        sub: tde.is_direct_capture_kerr ? 'Direct Horizon Capture' : `Rₜ / Rₛ = ${safeFixed(tde.r_tidal_over_r_schw, 1)}`,
        tone: tde.is_direct_capture_kerr ? 'warn' : 'ok',
      },
      {
        label: formatMathHtml('SNR $p_{\\rm term}$ (KO15)'),
        value: `${fmtSci(snr.p_term_msun_kms, 2)} M☉ km/s`,
        sub: formatMathHtml(`$t_{\\rm sf} = ${safeFixed(typeof snr.t_sf_yr === 'number' && Number.isFinite(snr.t_sf_yr) ? snr.t_sf_yr / 1e3 : NaN, 1)}$ kyr, $n_H = ${fmtSci(snr.n_h_cm3, 2)}$`),
      },
    ];

    this.kpiStripEl.innerHTML = items
      .map(
        (it) => `
          <div class="trn-kpi ${it.tone ? `trn-kpi-${it.tone}` : ''}">
            <div class="trn-kpi-label">${it.label}</div>
            <div class="trn-kpi-val mono">${escapeHtml(it.value)}</div>
            <div class="trn-kpi-sub">${it.sub}</div>
          </div>
        `,
      )
      .join('');

    const setBadge = (slot: string, text: string) => {
      const el = this.el.querySelector(`[data-slot="${slot}"]`);
      if (el) el.textContent = text;
    };
    const tSfKyr =
      typeof snr.t_sf_yr === 'number' && Number.isFinite(snr.t_sf_yr) ? snr.t_sf_yr / 1e3 : NaN;
    setBadge('lc-badge', `r_peak = ${safeFixed(lc.peak_mag_r, 2)} AB, z_max = ${safeFixed(lc.lsst_horizon_z_r, 2)}`);
    setBadge('bol-badge', `tau_m = ${safeFixed(lc.tau_diff_days, 1)} d`);
    setBadge('kn-chi2-badge', `chi2_red = ${safeFixed(kn.at2017gfo_chi2_red, 2)}, D = 40 Mpc`);
    setBadge('kn-color-badge', `1d->5d: ${safeSignedFixed(kn.delta_g_ks_1_to_5d, 2)} mag`);
    setBadge(
      'tde-hills-badge',
      tde.is_direct_capture_kerr ? 'Direct Capture (Swallowed)' : `Disruptable (Rₜ = ${safeFixed(tde.r_tidal_over_r_schw, 1)} Rₛ)`,
    );
    setBadge('tde-edd-badge', `Ṁ/Ṁ(Edd) = ${fmtSci(tde.eddington_ratio_peak, 2)}`);
    setBadge('snr-phase-badge', `t(sf) = ${safeFixed(tSfKyr, 1)} kyr, R(sf) = ${safeFixed(snr.r_sf_pc, 1)} pc`);
    const snapName =
      typeof snr.snapshot_env?.snapshot_name === 'string' ? snr.snapshot_env.snapshot_name : '';
    const shortSnap = snapName.split('(')[0].trim().slice(0, 18);
    this.snrSnapBadgeEl.textContent =
      snr.from_snapshot && snr.snapshot_env
        ? `Snap: ${shortSnap} (nₕ = ${fmtSci(snr.n_h_cm3, 2)})`
        : `Manual ISM (nₕ = ${fmtSci(snr.n_h_cm3, 2)})`;
  }

  private renderTables(): void {
    const lc = this.lcData;
    const snr = this.snrData;
    if (!lc || !snr) return;

    const lcRows = [
      ['Channel / Model', String(lc.label ?? ''), `z = ${safeFixed(lc.redshift, 4)} (D_L = ${safeFixed(lc.distance_mpc, 1)} Mpc)`],
      ['Peak Bolometric L', `${fmtSci(lc.l_peak_erg_s, 2)} erg/s`, `t_peak = ${safeFixed(lc.t_peak_days, 2)} d`],
      ['Diffusion / Trapping', `tau_m = ${safeFixed(lc.tau_diff_days, 1)} d`, `t_gamma = ${safeFixed(lc.t_gamma_days, 1)} d`],
      [
        'Rubin LSST (r = 24.4)',
        `${safeFixed(lc.lsst_detectable_days_r, 0)} days visible`,
        `Horizon z_max = ${safeFixed(lc.lsst_horizon_z_r, 3)}`,
      ],
      [
        'ZTF Single Visit (r = 20.6)',
        `${safeFixed(lc.ztf_detectable_days_r, 0)} days visible`,
        `g_peak = ${safeFixed(lc.peak_mag_g, 2)}, i_peak = ${safeFixed(lc.peak_mag_i, 2)}`,
      ],
    ];
    if (typeof lc.plateau_days === 'number' && Number.isFinite(lc.plateau_days)) {
      lcRows.splice(2, 0, [
        'Popov H-Recombination Plateau',
        `t_p = ${safeFixed(lc.plateau_days, 1)} d`,
        `R_0 = ${safeFixed(lc.r0_rsun, 0)} R_sun`,
      ]);
    }
    this.lcTableBodyEl.innerHTML = lcRows
      .map(
        ([k, v, n]) =>
          `<tr><td><strong>${escapeHtml(k)}</strong></td><td class="mono">${escapeHtml(v)}</td><td>${escapeHtml(n)}</td></tr>`,
      )
      .join('');

    const kn = lc.kilonova;
    this.knTableBodyEl.innerHTML = `
      <tr>
        <td><strong>Blue Component (Lanthanide-Poor)</strong></td>
        <td class="mono">${safeFixed(kn.m_blue_msun, 3)} M☉</td>
        <td class="mono">${safeFixed(kn.v_blue_c, 2)} c</td>
        <td class="mono">${safeFixed(kn.kappa_blue_cgs, 2)} cm²/g</td>
        <td class="mono">${safeFixed(kn.tau_diff_blue_days, 2)} d</td>
        <td>Polar shocked dynamical / neutrino-irradiated wind (Y_e &gt; 0.25)</td>
      </tr>
      <tr>
        <td><strong>Red Component (Lanthanide-Rich)</strong></td>
        <td class="mono">${safeFixed(kn.m_red_msun, 3)} M☉</td>
        <td class="mono">${safeFixed(kn.v_red_c, 2)} c</td>
        <td class="mono">${safeFixed(kn.kappa_red_cgs, 1)} cm²/g</td>
        <td class="mono">${safeFixed(kn.tau_diff_red_days, 2)} d</td>
        <td>Equatorial tidal tail + viscous disk wind (Y_e &lt; 0.20, high-A r-process)</td>
      </tr>
      <tr class="trn-row-highlight">
        <td><strong>Combined AT2017gfo Diagnostics</strong></td>
        <td class="mono">${safeFixed(kn.ejecta_total_msun, 3)} M☉ total</td>
        <td class="mono">f_th(1d) = ${safeFixed(kn.f_th_1d, 2)}</td>
        <td class="mono">g - Ks (1d) = ${safeFixed(kn.color_g_ks_1d, 2)}</td>
        <td class="mono">g - Ks (5d) = ${safeFixed(kn.color_g_ks_5d, 2)}</td>
        <td>Reduced chi2 = ${safeFixed(kn.at2017gfo_chi2_red, 2)} vs. 34 Villar+17 / Cowperthwaite+17 epochs</td>
      </tr>
    `;

    const tdes = Array.isArray(this.benchmarks?.tde_benchmarks) ? this.benchmarks.tde_benchmarks : [];
    this.tdeTableBodyEl.innerHTML =
      tdes.length === 0
        ? '<tr><td colspan="6">No TDE benchmark records available.</td></tr>'
        : tdes
            .map(
              (t) => `
        <tr>
          <td><strong>${escapeHtml(String(t.name ?? ''))}</strong></td>
          <td class="mono">${safeFixed(t.redshift, 4)}</td>
          <td class="mono">${safeFixed(t.log10_mbh_msun, 2)}</td>
          <td class="mono">${safeFixed(t.log10_l_peak_erg_s, 1)}</td>
          <td class="mono">${safeRoundLocale(t.t_bb_k)}</td>
          <td>${escapeHtml(String(t.class_tag ?? ''))} (${escapeHtml(String(t.reference ?? ''))})</td>
        </tr>`,
            )
            .join('');

    const envNote = snr.snapshot_env
      ? `Active Snapshot: ${String(snr.snapshot_env.snapshot_name ?? '')} (${safeRoundLocale(snr.snapshot_env.num_cells_used)} ISM cells, T = ${safeRoundLocale(snr.snapshot_env.median_temp_k)} K)`
      : 'Manual uniform ISM ambient medium';
    const tSfKyr =
      typeof snr.t_sf_yr === 'number' && Number.isFinite(snr.t_sf_yr) ? snr.t_sf_yr / 1e3 : NaN;
    const tMergeKyr =
      typeof snr.t_merge_yr === 'number' && Number.isFinite(snr.t_merge_yr)
        ? snr.t_merge_yr / 1e3
        : NaN;
    this.snrTableBodyEl.innerHTML = `
      <tr>
        <td><strong>Free Expansion -> Sedov-Taylor</strong></td>
        <td class="mono">${safeFixed(snr.t_st_yr, 0)} yr</td>
        <td class="mono">${safeFixed(snr.r_st_pc, 2)} pc</td>
        <td class="mono">M_sw = ${safeFixed(snr.m_ej_msun, 1)} M☉</td>
        <td>Ejecta-dominated -> adiabatic R ~ t^(2/5)</td>
      </tr>
      <tr class="trn-row-highlight">
        <td><strong>Shell Formation / Cooling Onset (t_sf)</strong></td>
        <td class="mono">${safeFixed(tSfKyr, 1)} kyr</td>
        <td class="mono">${safeFixed(snr.r_sf_pc, 1)} pc</td>
        <td class="mono">p_sf = ${fmtSci(snr.p_sf_msun_kms, 2)} M☉ km/s</td>
        <td>Radiative cooling shell forms (M_sf = ${safeRoundLocale(snr.m_sf_msun)} M☉)</td>
      </tr>
      <tr>
        <td><strong>Terminal Momentum / ISM Fade</strong></td>
        <td class="mono">${safeFixed(tMergeKyr, 0)} kyr</td>
        <td class="mono">${safeFixed(snr.r_merge_pc, 1)} pc</td>
        <td class="mono">p_term = ${fmtSci(snr.p_term_msun_kms, 2)} M☉ km/s</td>
        <td>Boost = ${safeFixed(snr.p_boost_factor, 1)}x initial, ${escapeHtml(envNote)}</td>
      </tr>
    `;
  }

  private redrawActiveTab(): void {
    if (!this.openFlag) return;
    if (this.activeTab === 'lightcurves') {
      this.drawMultibandLightcurve();
      this.drawBolometricPanel();
    } else if (this.activeTab === 'kilonova') {
      this.drawKilonovaFit();
      this.drawKilonovaColorAndLum();
    } else if (this.activeTab === 'tde') {
      this.drawTdeHillsPlane();
      this.drawTdeFallback();
    } else if (this.activeTab === 'snr') {
      this.drawSnrRadiusAndVelocity();
      this.drawSnrMomentumScaling();
    }
  }

  // ============================================================================
  // Tab 1 Canvas 1: Multiband ugrizy AB Light Curves vs Rubin LSST 5-sigma
  // ============================================================================
  private drawMultibandLightcurve(): void {
    const setup = setupHiDpiCanvas(this.lcMagCanvas);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const th = getPlotTheme();
    ctx.fillStyle = th.bg;
    ctx.fillRect(0, 0, w, h);

    const lc = this.lcData;
    if (!lc || lc.lightcurve.length < 2) {
      drawMathText(ctx, this.loading ? 'Synthesizing ugrizy AB light curves...' : 'No light curve data', w / 2, h / 2, {
        size: 12,
        color: th.textMuted,
        align: 'center',
      });
      return;
    }

    const padL = 58;
    const padR = 148;
    const padT = 22;
    const padB = 42;
    const plotW = Math.max(120, w - padL - padR);
    const plotH = Math.max(90, h - padT - padB);

    const pts = lc.lightcurve;
    const useLogX = lc.kind === 'kilonova';
    const tRange = getFiniteRange(
      pts.map((p) => p.time_days),
      useLogX,
    );
    if (!tRange) return;
    const [tMin, tMax] = tRange;

    // Determine Y mag bounds (inverted: bright at top, faint at bottom)
    let mBright = Infinity;
    for (const p of pts) {
      for (const mv of [p.mag_u, p.mag_g, p.mag_r, p.mag_i, p.mag_z, p.mag_y]) {
        if (typeof mv === 'number' && Number.isFinite(mv) && mv < mBright) {
          mBright = mv;
        }
      }
    }
    if (!Number.isFinite(mBright)) mBright = 20.0;
    const yTop = Math.floor(mBright - 1.2);
    const yBot = Math.max(yTop + 8.5, Math.min(27.5, Math.ceil(Math.max(mBright + 7.5, 25.4))));

    const xMap = (t: number): number => {
      if (useLogX) {
        const lt = Math.log10(Math.max(tMin, t));
        const l0 = Math.log10(tMin);
        const l1 = Math.log10(tMax);
        return padL + ((lt - l0) / Math.max(1e-6, l1 - l0)) * plotW;
      }
      return padL + ((t - tMin) / Math.max(1e-6, tMax - tMin)) * plotW;
    };
    const yMap = (mag: number): number => padT + ((mag - yTop) / (yBot - yTop)) * plotH;

    // Plot surface & grid
    ctx.fillStyle = th.panelBg;
    ctx.fillRect(padL, padT, plotW, plotH);

    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    const yStep = yBot - yTop > 12 ? 3 : 2;
    for (let m = Math.ceil(yTop / yStep) * yStep; m <= yBot; m += yStep) {
      const y = yMap(m);
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + plotW, y);
      ctx.stroke();
      drawMathText(ctx, `${m.toFixed(0)}`, padL - 8, y + 3.5, { size: 10, color: th.textMuted, align: 'right' });
    }

    const xTicks = useLogX ? [0.3, 0.5, 1, 2, 5, 10, 20] : [0, 20, 40, 60, 80, 100, 120, 160, 200, 240, 300, 400];
    for (const xt of xTicks) {
      if (xt < tMin * 0.99 || xt > tMax * 1.01) continue;
      const x = xMap(xt);
      ctx.beginPath();
      ctx.moveTo(x, padT);
      ctx.lineTo(x, padT + plotH);
      ctx.stroke();
      drawMathText(ctx, xt < 1 ? xt.toFixed(1) : `${Math.round(xt)}`, x, padT + plotH + 15, {
        size: 10,
        color: th.textMuted,
        align: 'center',
      });
    }

    // Clip to plot interior
    ctx.save();
    ctx.beginPath();
    ctx.rect(padL, padT, plotW, plotH);
    ctx.clip();

    // Survey 5-sigma depth horizons
    if (this.showSurveyDepths) {
      const drawHorizon = (mag: number, label: string, color: string, dash: number[], alignRight: boolean) => {
        if (mag < yTop || mag > yBot) return;
        const y = yMap(mag);
        ctx.save();
        ctx.setLineDash(dash);
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.moveTo(padL, y);
        ctx.lineTo(padL + plotW, y);
        ctx.stroke();
        ctx.restore();
        drawMathText(ctx, label, alignRight ? padL + plotW - 10 : padL + 10, y - 5, {
          size: 9.8,
          weight: 600,
          color,
          align: alignRight ? 'right' : 'left',
        });
      };
      drawHorizon(24.4, 'Rubin LSST 5σ r-band (24.4 AB)', th.emerald, [6, 4], false);
      drawHorizon(20.6, 'ZTF 5σ r-band (20.6 AB)', th.amber, [3, 4], true);
    }

    const bands: Array<{ key: keyof LightcurvePoint; label: string; color: string; width: number }> = [
      { key: 'mag_u', label: 'LSST u (367 nm)', color: th.indigo, width: 1.7 },
      { key: 'mag_g', label: 'LSST g (483 nm)', color: th.cyan, width: 2.1 },
      { key: 'mag_r', label: 'LSST r (622 nm)', color: th.emerald, width: 2.4 },
      { key: 'mag_i', label: 'LSST i (755 nm)', color: th.amber, width: 1.9 },
      { key: 'mag_z', label: 'LSST z (869 nm)', color: th.orange, width: 1.8 },
      { key: 'mag_y', label: 'LSST y (971 nm)', color: th.rose, width: 1.7 },
    ];

    for (const b of bands) {
      ctx.strokeStyle = b.color;
      ctx.lineWidth = b.width;
      ctx.beginPath();
      let started = false;
      for (const p of pts) {
        if (!Number.isFinite(p.time_days) || (useLogX && p.time_days <= 0)) continue;
        const mv = Number(p[b.key]);
        if (!Number.isFinite(mv) || mv > 36) continue;
        const x = xMap(p.time_days);
        const y = yMap(mv);
        if (!started) {
          ctx.moveTo(x, y);
          started = true;
        } else {
          ctx.lineTo(x, y);
        }
      }
      ctx.stroke();
    }

    // Peak vertical guide
    if (Number.isFinite(lc.t_peak_days) && (!useLogX || lc.t_peak_days > 0)) {
      const xPk = xMap(lc.t_peak_days);
      ctx.save();
      ctx.setLineDash([2, 3]);
      ctx.strokeStyle = th.textMuted;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(xPk, padT);
      ctx.lineTo(xPk, padT + plotH);
      ctx.stroke();
      ctx.restore();
      drawMathText(ctx, `t_peak = ${safeFixed(lc.t_peak_days, 1)} d`, Math.min(padL + plotW - 68, xPk + 5), padT + 14, {
        size: 9.8,
        weight: 600,
        color: th.textSec,
        align: 'left',
      });
    }

    ctx.restore();

    // Border & Axis Labels
    ctx.strokeStyle = th.border;
    ctx.lineWidth = 1;
    ctx.strokeRect(padL, padT, plotW, plotH);

    drawMathText(
      ctx,
      useLogX ? 'Time Since Merger t [days, log]' : 'Rest-Frame Days Since Explosion / Disruption t [d]',
      padL + plotW / 2,
      padT + plotH + 33,
      { size: 10.8, weight: 600, color: th.textSec, align: 'center' },
    );

    ctx.save();
    ctx.translate(16, padT + plotH / 2);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'Apparent AB Magnitude m_AB [mag]', 0, 0, {
      size: 10.8,
      weight: 600,
      color: th.textSec,
      align: 'center',
    });
    ctx.restore();

    // Right Legend
    const lx = padL + plotW + 12;
    let ly = padT + 14;
    drawMathText(ctx, 'Rubin LSST Filters', lx, ly, { size: 10, weight: 700, color: th.textMuted, align: 'left' });
    ly += 16;
    for (const b of bands) {
      ctx.strokeStyle = b.color;
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.moveTo(lx, ly - 3);
      ctx.lineTo(lx + 16, ly - 3);
      ctx.stroke();
      drawMathText(ctx, b.label, lx + 22, ly, { size: 9.8, color: th.text, align: 'left' });
      ly += 17;
    }
    ly += 6;
    drawMathText(ctx, `z = ${safeFixed(lc.redshift, 3)}`, lx, ly, { size: 9.5, color: th.textMuted, align: 'left' });
    ly += 14;
    drawMathText(ctx, `D_L = ${safeFixed(lc.distance_mpc, 1)} Mpc`, lx, ly, { size: 9.5, color: th.textMuted, align: 'left' });
  }

  // ============================================================================
  // Tab 1 Canvas 2: Bolometric Luminosity & Photospheric Temperature
  // ============================================================================
  private drawBolometricPanel(): void {
    const setup = setupHiDpiCanvas(this.lcBolCanvas);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const th = getPlotTheme();
    ctx.fillStyle = th.bg;
    ctx.fillRect(0, 0, w, h);

    const lc = this.lcData;
    if (!lc || lc.lightcurve.length < 2) return;

    const padL = 56;
    const padR = 54;
    const padT = 18;
    const padB = 38;
    const plotW = Math.max(100, w - padL - padR);
    const plotH = Math.max(80, h - padT - padB);

    const pts = lc.lightcurve;
    const tRange = getFiniteRange(pts.map((p) => p.time_days));
    if (!tRange) return;
    const [tMin, tMax] = tRange;
    let maxLogL = 39.0;
    let minLogL = 45.0;
    for (const p of pts) {
      if (typeof p.l_bol_erg_s === 'number' && Number.isFinite(p.l_bol_erg_s) && p.l_bol_erg_s > 1e35) {
        const ll = Math.log10(p.l_bol_erg_s);
        maxLogL = Math.max(maxLogL, ll);
        minLogL = Math.min(minLogL, ll);
      }
    }
    const yMaxL = Math.ceil(maxLogL + 0.35);
    const yMinL = Math.max(38.0, Math.floor(Math.min(minLogL, yMaxL - 2.5) - 0.3));

    const xMap = (t: number) => padL + ((t - tMin) / Math.max(1e-6, tMax - tMin)) * plotW;
    const yMapL = (ll: number) => padT + ((yMaxL - ll) / Math.max(0.5, yMaxL - yMinL)) * plotH;
    const yMapT = (tk: number) => {
      const tMaxK = lc.kind === 'tde' ? 4.5e4 : 2.2e4;
      const tMinK = 2000;
      return padT + ((tMaxK - Math.min(tMaxK, Math.max(tMinK, tk))) / (tMaxK - tMinK)) * plotH;
    };

    ctx.fillStyle = th.panelBg;
    ctx.fillRect(padL, padT, plotW, plotH);

    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    for (let ll = Math.ceil(yMinL); ll <= Math.floor(yMaxL); ll += 1) {
      const y = yMapL(ll);
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + plotW, y);
      ctx.stroke();
      drawMathText(ctx, `${ll}`, padL - 7, y + 3.5, { size: 9.8, color: th.textMuted, align: 'right' });
    }

    // Clip curves
    ctx.save();
    ctx.beginPath();
    ctx.rect(padL, padT, plotW, plotH);
    ctx.clip();

    // Heating input curve (dashed)
    ctx.save();
    ctx.setLineDash([4, 3]);
    ctx.strokeStyle = th.textMuted;
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    let started = false;
    for (const p of pts) {
      if (!Number.isFinite(p.time_days) || !Number.isFinite(p.l_input_erg_s) || p.l_input_erg_s <= 1e35) continue;
      const x = xMap(p.time_days);
      const y = yMapL(Math.log10(p.l_input_erg_s));
      if (!started) {
        ctx.moveTo(x, y);
        started = true;
      } else {
        ctx.lineTo(x, y);
      }
    }
    ctx.stroke();
    ctx.restore();

    // Bolometric L(t)
    ctx.strokeStyle = th.accent;
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    started = false;
    for (const p of pts) {
      if (!Number.isFinite(p.time_days) || !Number.isFinite(p.l_bol_erg_s) || p.l_bol_erg_s <= 1e35) continue;
      const x = xMap(p.time_days);
      const y = yMapL(Math.log10(p.l_bol_erg_s));
      if (!started) {
        ctx.moveTo(x, y);
        started = true;
      } else {
        ctx.lineTo(x, y);
      }
    }
    ctx.stroke();

    // Effective temperature T_eff(t) on secondary right axis
    ctx.strokeStyle = th.cyan;
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    let tStarted = false;
    for (const p of pts) {
      if (!Number.isFinite(p.time_days) || !Number.isFinite(p.t_eff_k)) continue;
      const x = xMap(p.time_days);
      const y = yMapT(p.t_eff_k);
      if (!tStarted) {
        ctx.moveTo(x, y);
        tStarted = true;
      } else {
        ctx.lineTo(x, y);
      }
    }
    ctx.stroke();
    ctx.restore();

    ctx.strokeStyle = th.border;
    ctx.strokeRect(padL, padT, plotW, plotH);

    // Right Y ticks for T_eff
    const tTicks = lc.kind === 'tde' ? [10000, 20000, 30000, 40000] : [5000, 10000, 15000, 20000];
    for (const tk of tTicks) {
      const y = yMapT(tk);
      drawMathText(ctx, `${Math.round(tk / 1000)}k`, padL + plotW + 6, y + 3.5, {
        size: 9.4,
        color: th.cyan,
        align: 'left',
      });
    }

    drawMathText(ctx, 'Days Post-Explosion t [d]', padL + plotW / 2, padT + plotH + 28, {
      size: 10.2,
      weight: 600,
      color: th.textSec,
      align: 'center',
    });
    ctx.save();
    ctx.translate(15, padT + plotH / 2);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'log_10(L_bol [erg/s])', 0, 0, { size: 10.2, weight: 600, color: th.accent, align: 'center' });
    ctx.restore();
    ctx.save();
    ctx.translate(w - 13, padT + plotH / 2);
    ctx.rotate(Math.PI / 2);
    drawMathText(ctx, 'T_eff [K]', 0, 0, { size: 10, weight: 600, color: th.cyan, align: 'center' });
    ctx.restore();

    drawMathText(ctx, 'L_bol (solid)   L_rad/fb (dashed)   T_eff (cyan)', padL + 8, padT + 14, {
      size: 9.4,
      weight: 600,
      color: th.textSec,
      align: 'left',
    });
  }

  // ============================================================================
  // Tab 2 Canvas 1: Metzger (2019) Two-Component Kilonova vs AT2017gfo (40 Mpc)
  // ============================================================================
  private drawKilonovaFit(): void {
    const setup = setupHiDpiCanvas(this.knFitCanvas);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const th = getPlotTheme();
    ctx.fillStyle = th.bg;
    ctx.fillRect(0, 0, w, h);

    const kn = this.lcData?.kilonova;
    if (!kn || !Array.isArray(kn.curve_40mpc) || kn.curve_40mpc.length < 2) return;

    const padL = 56;
    const padR = 20;
    const padT = 22;
    const padB = 42;
    const plotW = Math.max(120, w - padL - padR);
    const plotH = Math.max(100, h - padT - padB);

    const lMin = Math.log10(0.35);
    const lMax = Math.log10(20.0);
    const yTop = 16.0;
    const yBot = 25.0;

    const xMap = (t: number) => padL + ((Math.log10(Math.max(0.35, t)) - lMin) / (lMax - lMin)) * plotW;
    const yMap = (m: number) => padT + ((m - yTop) / (yBot - yTop)) * plotH;

    ctx.fillStyle = th.panelBg;
    ctx.fillRect(padL, padT, plotW, plotH);

    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    for (let m = 16; m <= 25; m += 2) {
      const y = yMap(m);
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + plotW, y);
      ctx.stroke();
      drawMathText(ctx, `${m}`, padL - 7, y + 3.5, { size: 10, color: th.textMuted, align: 'right' });
    }
    for (const xt of [0.5, 1, 2, 5, 10, 20]) {
      const x = xMap(xt);
      ctx.beginPath();
      ctx.moveTo(x, padT);
      ctx.lineTo(x, padT + plotH);
      ctx.stroke();
      drawMathText(ctx, xt < 1 ? xt.toFixed(1) : `${xt}`, x, padT + plotH + 15, {
        size: 10,
        color: th.textMuted,
        align: 'center',
      });
    }

    const bands: Array<{ id: string; key: keyof LightcurvePoint; color: string }> = [
      { id: 'g', key: 'mag_g', color: th.cyan },
      { id: 'r', key: 'mag_r', color: th.emerald },
      { id: 'i', key: 'mag_i', color: th.amber },
      { id: 'z', key: 'mag_z', color: th.orange },
      { id: 'Ks', key: 'mag_ks', color: th.red },
    ];

    ctx.save();
    ctx.beginPath();
    ctx.rect(padL, padT, plotW, plotH);
    ctx.clip();

    // Model curves
    for (const b of bands) {
      ctx.strokeStyle = b.color;
      ctx.lineWidth = 2.1;
      ctx.beginPath();
      let started = false;
      for (const p of kn.curve_40mpc) {
        if (!Number.isFinite(p.time_days) || p.time_days <= 0) continue;
        const mv = Number(p[b.key]);
        if (!Number.isFinite(mv) || mv > 30) continue;
        const x = xMap(p.time_days);
        const y = yMap(mv);
        if (!started) {
          ctx.moveTo(x, y);
          started = true;
        } else {
          ctx.lineTo(x, y);
        }
      }
      ctx.stroke();
    }

    // Digitized AT2017gfo observations with error bars
    if (this.showAt2017gfoPts && Array.isArray(this.benchmarks?.at2017gfo_photometry)) {
      const colorMap: Record<string, string> = {
        g: th.cyan,
        r: th.emerald,
        i: th.amber,
        z: th.orange,
        Ks: th.red,
      };
      for (const pt of this.benchmarks.at2017gfo_photometry) {
        if (!Number.isFinite(pt.time_days) || pt.time_days <= 0 || !Number.isFinite(pt.mag_ab)) continue;
        const err = Number.isFinite(pt.mag_err) ? Math.max(0, pt.mag_err) : 0;
        const col = colorMap[pt.band] ?? th.text;
        const x = xMap(pt.time_days);
        const y = yMap(pt.mag_ab);
        const ye1 = yMap(pt.mag_ab - err);
        const ye2 = yMap(pt.mag_ab + err);
        ctx.strokeStyle = col;
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.moveTo(x, ye1);
        ctx.lineTo(x, ye2);
        ctx.stroke();

        ctx.fillStyle = col;
        ctx.beginPath();
        ctx.arc(x, y, 3.2, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = th.panelBg;
        ctx.lineWidth = 0.9;
        ctx.stroke();
      }
    }

    // Compact legend box top-right
    const boxW = 148;
    const boxH = 98;
    const bx = padL + plotW - boxW - 8;
    const by = padT + 8;
    ctx.fillStyle = th.isLight ? 'rgba(255,255,255,0.92)' : 'rgba(13,16,23,0.90)';
    ctx.fillRect(bx, by, boxW, boxH);
    ctx.strokeStyle = th.border;
    ctx.lineWidth = 1;
    ctx.strokeRect(bx, by, boxW, boxH);
    let ly = by + 15;
    for (const b of bands) {
      ctx.fillStyle = b.color;
      ctx.beginPath();
      ctx.arc(bx + 12, ly - 3, 3.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = b.color;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(bx + 20, ly - 3);
      ctx.lineTo(bx + 36, ly - 3);
      ctx.stroke();
      drawMathText(ctx, `${b.id}-band (AT2017gfo)`, bx + 42, ly, { size: 9.5, color: th.text, align: 'left' });
      ly += 17;
    }

    ctx.restore();
    ctx.strokeStyle = th.border;
    ctx.strokeRect(padL, padT, plotW, plotH);

    drawMathText(ctx, 'Time Since GW170817 Merger t - t_0 [days, log]', padL + plotW / 2, padT + plotH + 32, {
      size: 10.6,
      weight: 600,
      color: th.textSec,
      align: 'center',
    });
    ctx.save();
    ctx.translate(15, padT + plotH / 2);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'Apparent AB Magnitude at 40 Mpc', 0, 0, {
      size: 10.6,
      weight: 600,
      color: th.textSec,
      align: 'center',
    });
    ctx.restore();
  }

  // ============================================================================
  // Tab 2 Canvas 2: g - Ks Rapid Redward Color & Blue/Red Bolometric Decomposition
  // ============================================================================
  private drawKilonovaColorAndLum(): void {
    const setup = setupHiDpiCanvas(this.knColorCanvas);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const th = getPlotTheme();
    ctx.fillStyle = th.bg;
    ctx.fillRect(0, 0, w, h);

    const kn = this.lcData?.kilonova;
    if (!kn || !Array.isArray(kn.curve_40mpc) || kn.curve_40mpc.length < 2) return;

    const padL = 56;
    const padR = 18;
    const padT = 20;
    const padB = 38;
    const gap = 22;
    const plotW = Math.max(120, w - padL - padR);
    const topH = Math.max(70, Math.floor((h - padT - padB - gap) * 0.48));
    const botY = padT + topH + gap;
    const botH = Math.max(70, h - botY - padB);

    const lMin = Math.log10(0.35);
    const lMax = Math.log10(20.0);
    const xMap = (t: number) => padL + ((Math.log10(Math.max(0.35, t)) - lMin) / (lMax - lMin)) * plotW;

    // Top sub-panel: g - Ks color evolution
    ctx.fillStyle = th.panelBg;
    ctx.fillRect(padL, padT, plotW, topH);
    const cMin = -2.0;
    const cMax = 8.0;
    const yColor = (c: number) => padT + ((cMax - Math.min(cMax, Math.max(cMin, c))) / (cMax - cMin)) * topH;

    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    for (const ct of [-2, 0, 2, 4, 6, 8]) {
      const y = yColor(ct);
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + plotW, y);
      ctx.stroke();
      drawMathText(ctx, `${ct >= 0 ? '+' : ''}${ct}`, padL - 7, y + 3.5, {
        size: 9.5,
        color: th.textMuted,
        align: 'right',
      });
    }

    ctx.save();
    ctx.beginPath();
    ctx.rect(padL, padT, plotW, topH);
    ctx.clip();

    // g - Ks model curve
    ctx.strokeStyle = th.rose;
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    let gKsStarted = false;
    for (const p of kn.curve_40mpc) {
      if (!Number.isFinite(p.time_days) || p.time_days <= 0 || !Number.isFinite(p.color_g_minus_ks)) continue;
      const x = xMap(p.time_days);
      const y = yColor(p.color_g_minus_ks);
      if (!gKsStarted) {
        ctx.moveTo(x, y);
        gKsStarted = true;
      } else ctx.lineTo(x, y);
    }
    ctx.stroke();

    // g - r model curve
    ctx.strokeStyle = th.cyan;
    ctx.lineWidth = 1.7;
    ctx.beginPath();
    let gRStarted = false;
    for (const p of kn.curve_40mpc) {
      if (!Number.isFinite(p.time_days) || p.time_days <= 0 || !Number.isFinite(p.color_g_minus_r)) continue;
      const x = xMap(p.time_days);
      const y = yColor(p.color_g_minus_r);
      if (!gRStarted) {
        ctx.moveTo(x, y);
        gRStarted = true;
      } else ctx.lineTo(x, y);
    }
    ctx.stroke();

    drawMathText(ctx, 'g - K_s (rose)   g - r (cyan) — rapid lanthanide reddening', padL + 8, padT + 14, {
      size: 9.5,
      weight: 600,
      color: th.textSec,
      align: 'left',
    });
    ctx.restore();
    ctx.strokeStyle = th.border;
    ctx.strokeRect(padL, padT, plotW, topH);

    ctx.save();
    ctx.translate(15, padT + topH / 2);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'Color [mag]', 0, 0, { size: 10, weight: 600, color: th.textSec, align: 'center' });
    ctx.restore();

    // Bottom sub-panel: Blue vs Red Bolometric Luminosity
    ctx.fillStyle = th.panelBg;
    ctx.fillRect(padL, botY, plotW, botH);
    const llMin = 39.5;
    const llMax = 42.5;
    const yLum = (ll: number) => botY + ((llMax - Math.min(llMax, Math.max(llMin, ll))) / (llMax - llMin)) * botH;

    ctx.strokeStyle = th.grid;
    for (const lt of [40, 41, 42]) {
      const y = yLum(lt);
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + plotW, y);
      ctx.stroke();
      drawMathText(ctx, `${lt}`, padL - 7, y + 3.5, { size: 9.5, color: th.textMuted, align: 'right' });
    }
    for (const xt of [0.5, 1, 2, 5, 10, 20]) {
      const x = xMap(xt);
      ctx.beginPath();
      ctx.moveTo(x, botY);
      ctx.lineTo(x, botY + botH);
      ctx.stroke();
      drawMathText(ctx, xt < 1 ? xt.toFixed(1) : `${xt}`, x, botY + botH + 14, {
        size: 9.8,
        color: th.textMuted,
        align: 'center',
      });
    }

    ctx.save();
    ctx.beginPath();
    ctx.rect(padL, botY, plotW, botH);
    ctx.clip();

    const drawLumCurve = (getter: (p: LightcurvePoint) => number, col: string, width: number, dash: number[]) => {
      ctx.save();
      ctx.setLineDash(dash);
      ctx.strokeStyle = col;
      ctx.lineWidth = width;
      ctx.beginPath();
      let started = false;
      for (const p of kn.curve_40mpc) {
        if (!Number.isFinite(p.time_days) || p.time_days <= 0) continue;
        const lv = getter(p);
        if (!Number.isFinite(lv) || lv <= 1e38) continue;
        const x = xMap(p.time_days);
        const y = yLum(Math.log10(lv));
        if (!started) {
          ctx.moveTo(x, y);
          started = true;
        } else {
          ctx.lineTo(x, y);
        }
      }
      ctx.stroke();
      ctx.restore();
    };

    drawLumCurve((p) => p.l_bol_erg_s, th.accent, 2.3, []);
    drawLumCurve((p) => p.l_blue_erg_s, th.cyan, 1.9, [5, 3]);
    drawLumCurve((p) => p.l_red_erg_s, th.red, 1.9, [3, 3]);

    drawMathText(ctx, 'L_tot (gold)   L_blue (cyan)   L_red (red)', padL + 8, botY + 14, {
      size: 9.5,
      weight: 600,
      color: th.textSec,
      align: 'left',
    });
    ctx.restore();
    ctx.strokeStyle = th.border;
    ctx.strokeRect(padL, botY, plotW, botH);

    drawMathText(ctx, 'Time Since Merger t - t_0 [days, log]', padL + plotW / 2, botY + botH + 30, {
      size: 10.4,
      weight: 600,
      color: th.textSec,
      align: 'center',
    });
    ctx.save();
    ctx.translate(15, botY + botH / 2);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'log_10(L [erg/s])', 0, 0, { size: 10, weight: 600, color: th.textSec, align: 'center' });
    ctx.restore();
  }

  // ============================================================================
  // Tab 3 Canvas 1: TDE Hills Mass Plane (M_BH vs M_star)
  // ============================================================================
  private drawTdeHillsPlane(): void {
    const setup = setupHiDpiCanvas(this.tdeHillsCanvas);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const th = getPlotTheme();
    ctx.fillStyle = th.bg;
    ctx.fillRect(0, 0, w, h);

    const tde = this.lcData?.tde;
    const rawCurve = Array.isArray(this.benchmarks?.hills_plane_curve)
      ? this.benchmarks.hills_plane_curve
      : [];
    const curve = rawCurve.filter(
      (p) =>
        finitePos(p.m_star_msun) !== null &&
        finitePos(p.m_hills_kerr_0998_msun) !== null &&
        finitePos(p.m_hills_schw_msun) !== null,
    );
    if (!tde || curve.length < 2) return;

    const padL = 56;
    const padR = 20;
    const padT = 22;
    const padB = 42;
    const plotW = Math.max(120, w - padL - padR);
    const plotH = Math.max(100, h - padT - padB);

    const xMin = Math.log10(0.1);
    const xMax = Math.log10(20.0);
    const yMin = 5.0;
    const yMax = 9.5;

    const xMap = (mStar: number) => padL + ((Math.log10(Math.max(0.1, mStar)) - xMin) / (xMax - xMin)) * plotW;
    const yMap = (logMbh: number) => padT + ((yMax - logMbh) / (yMax - yMin)) * plotH;

    ctx.fillStyle = th.panelBg;
    ctx.fillRect(padL, padT, plotW, plotH);

    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    for (let yv = 5; yv <= 9; yv += 1) {
      const y = yMap(yv);
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + plotW, y);
      ctx.stroke();
      drawMathText(ctx, `10^${yv}`, padL - 7, y + 3.5, { size: 9.8, color: th.textMuted, align: 'right' });
    }
    for (const ms of [0.1, 0.3, 1, 3, 10, 20]) {
      const x = xMap(ms);
      ctx.beginPath();
      ctx.moveTo(x, padT);
      ctx.lineTo(x, padT + plotH);
      ctx.stroke();
      drawMathText(ctx, ms < 1 ? ms.toFixed(1) : `${ms}`, x, padT + plotH + 15, {
        size: 9.8,
        color: th.textMuted,
        align: 'center',
      });
    }

    ctx.save();
    ctx.beginPath();
    ctx.rect(padL, padT, plotW, plotH);
    ctx.clip();

    // Shaded Direct-Capture Horizon Zone above Kerr a_* = 0.998 curve
    ctx.fillStyle = th.isLight ? 'rgba(190, 18, 60, 0.12)' : 'rgba(248, 113, 113, 0.14)';
    ctx.beginPath();
    ctx.moveTo(xMap(curve[0].m_star_msun), padT);
    for (const p of curve) {
      ctx.lineTo(xMap(p.m_star_msun), yMap(Math.log10(p.m_hills_kerr_0998_msun)));
    }
    ctx.lineTo(xMap(curve[curve.length - 1].m_star_msun), padT);
    ctx.closePath();
    ctx.fill();

    // Shaded Kerr-Spin Rescue Zone between Schwarzschild and Kerr a_* = 0.998
    ctx.fillStyle = th.isLight ? 'rgba(154, 101, 8, 0.11)' : 'rgba(234, 179, 8, 0.12)';
    ctx.beginPath();
    for (let i = 0; i < curve.length; i++) {
      const x = xMap(curve[i].m_star_msun);
      const y = yMap(Math.log10(curve[i].m_hills_kerr_0998_msun));
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    for (let i = curve.length - 1; i >= 0; i--) {
      ctx.lineTo(xMap(curve[i].m_star_msun), yMap(Math.log10(curve[i].m_hills_schw_msun)));
    }
    ctx.closePath();
    ctx.fill();

    // Schwarzschild Hills boundary (R_t = R_s)
    ctx.strokeStyle = th.rose;
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    for (let i = 0; i < curve.length; i++) {
      const x = xMap(curve[i].m_star_msun);
      const y = yMap(Math.log10(curve[i].m_hills_schw_msun));
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();

    // Kerr a_* = 0.998 Hills boundary
    ctx.save();
    ctx.setLineDash([6, 4]);
    ctx.strokeStyle = th.accent;
    ctx.lineWidth = 2.0;
    ctx.beginPath();
    for (let i = 0; i < curve.length; i++) {
      const x = xMap(curve[i].m_star_msun);
      const y = yMap(Math.log10(curve[i].m_hills_kerr_0998_msun));
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
    ctx.restore();

    drawMathText(ctx, 'Direct Horizon Capture (Swallowed Whole)', padL + 10, padT + 16, {
      size: 9.8,
      weight: 700,
      color: th.rose,
      align: 'left',
    });
    drawMathText(ctx, 'Kerr Spin Rescue (a_* -> 0.998)', padL + plotW - 10, yMap(8.48), {
      size: 9.5,
      weight: 600,
      color: th.accent,
      align: 'right',
    });
    drawMathText(ctx, 'Observable TDE Disruption Zone (R_t > R_s)', padL + 10, padT + plotH - 12, {
      size: 9.8,
      weight: 600,
      color: th.emerald,
      align: 'left',
    });

    // Observed TDE benchmarks
    for (const obs of Array.isArray(this.benchmarks?.tde_benchmarks) ? this.benchmarks.tde_benchmarks : []) {
      if (finitePos(obs.m_star_est_msun) === null || !Number.isFinite(obs.log10_mbh_msun)) continue;
      const x = xMap(obs.m_star_est_msun);
      const y = yMap(obs.log10_mbh_msun);
      ctx.fillStyle = th.cyan;
      ctx.beginPath();
      ctx.arc(x, y, 4.0, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = th.panelBg;
      ctx.lineWidth = 1;
      ctx.stroke();
      drawMathText(ctx, String(obs.name ?? ''), x + 7, y + 3, { size: 9.2, color: th.textSec, align: 'left' });
    }

    // Active TDE point
    if (finitePos(tde.m_star_msun) !== null && Number.isFinite(tde.log10_mbh_msun)) {
      const ax = xMap(tde.m_star_msun);
      const ay = yMap(tde.log10_mbh_msun);
      ctx.fillStyle = th.accent;
      ctx.beginPath();
      ctx.arc(ax, ay, 5.8, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = th.text;
      ctx.lineWidth = 1.6;
      ctx.stroke();
      drawMathText(ctx, 'Active TDE', ax - 8, ay - 9, {
        size: 9.8,
        weight: 700,
        color: th.accent,
        align: 'right',
      });
    }

    ctx.restore();
    ctx.strokeStyle = th.border;
    ctx.strokeRect(padL, padT, plotW, plotH);

    drawMathText(ctx, 'Disrupted Main-Sequence Star Mass M_* [M_sun, log]', padL + plotW / 2, padT + plotH + 32, {
      size: 10.6,
      weight: 600,
      color: th.textSec,
      align: 'center',
    });
    ctx.save();
    ctx.translate(15, padT + plotH / 2);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'SMBH Mass M_BH [M_sun]', 0, 0, { size: 10.6, weight: 600, color: th.textSec, align: 'center' });
    ctx.restore();
  }

  // ============================================================================
  // Tab 3 Canvas 2: TDE t^-5/3 Fallback Luminosity vs Eddington Limit
  // ============================================================================
  private drawTdeFallback(): void {
    const setup = setupHiDpiCanvas(this.tdeFallbackCanvas);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const th = getPlotTheme();
    ctx.fillStyle = th.bg;
    ctx.fillRect(0, 0, w, h);

    const tde = this.lcData?.tde;
    if (!tde || !Array.isArray(tde.fallback_curve) || tde.fallback_curve.length < 2) return;

    const padL = 56;
    const padR = 20;
    const padT = 22;
    const padB = 42;
    const plotW = Math.max(120, w - padL - padR);
    const plotH = Math.max(100, h - padT - padB);

    const curve = tde.fallback_curve.filter((p) => finitePos(p.time_days) !== null);
    const tRange = getFiniteRange(curve.map((p) => p.time_days), true);
    if (!tRange) return;
    const lMinT = Math.log10(tRange[0]);
    const lMaxT = Math.log10(tRange[1]);
    const lEddSafe = Number.isFinite(tde.l_edd_erg_s) ? tde.l_edd_erg_s : 1e38;
    const lFbSafe = Number.isFinite(tde.l_fb_peak_erg_s) ? tde.l_fb_peak_erg_s : 1e39;
    const lEddLog = Math.log10(Math.max(1e38, lEddSafe));
    const peakLog = Math.log10(Math.max(1e39, lFbSafe, lEddSafe));
    const yMax = Math.ceil(peakLog + 0.6);
    const yMin = Math.min(yMax - 3.5, Math.floor(lEddLog - 2.0));

    const xMap = (t: number) => padL + ((Math.log10(Math.max(1.0, t)) - lMinT) / Math.max(1e-6, lMaxT - lMinT)) * plotW;
    const yMap = (ll: number) => padT + ((yMax - ll) / Math.max(0.5, yMax - yMin)) * plotH;

    ctx.fillStyle = th.panelBg;
    ctx.fillRect(padL, padT, plotW, plotH);

    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    for (let ll = Math.ceil(yMin); ll <= Math.floor(yMax); ll += 1) {
      const y = yMap(ll);
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + plotW, y);
      ctx.stroke();
      drawMathText(ctx, `10^${ll}`, padL - 7, y + 3.5, { size: 9.6, color: th.textMuted, align: 'right' });
    }
    for (const xt of [5, 10, 20, 50, 100, 200, 500, 1000]) {
      const lt = Math.log10(xt);
      if (lt < lMinT || lt > lMaxT) continue;
      const x = xMap(xt);
      ctx.beginPath();
      ctx.moveTo(x, padT);
      ctx.lineTo(x, padT + plotH);
      ctx.stroke();
      drawMathText(ctx, `${xt}`, x, padT + plotH + 15, { size: 9.8, color: th.textMuted, align: 'center' });
    }

    ctx.save();
    ctx.beginPath();
    ctx.rect(padL, padT, plotW, plotH);
    ctx.clip();

    // Eddington luminosity line
    const yEdd = yMap(lEddLog);
    ctx.save();
    ctx.setLineDash([6, 4]);
    ctx.strokeStyle = th.rose;
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.moveTo(padL, yEdd);
    ctx.lineTo(padL + plotW, yEdd);
    ctx.stroke();
    ctx.restore();
    drawMathText(ctx, `L_Edd = ${fmtSci(tde.l_edd_erg_s, 2)} erg/s`, padL + 10, yEdd + 13, {
      size: 9.8,
      weight: 600,
      color: th.rose,
      align: 'left',
    });

    // t_fb marker
    if (finitePos(tde.t_fallback_days) !== null) {
      const xFb = xMap(tde.t_fallback_days);
      ctx.save();
      ctx.setLineDash([3, 3]);
      ctx.strokeStyle = th.textMuted;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(xFb, padT);
      ctx.lineTo(xFb, padT + plotH);
      ctx.stroke();
      ctx.restore();
      drawMathText(ctx, `t_fb = ${safeFixed(tde.t_fallback_days, 1)} d`, xFb + 5, padT + 15, {
        size: 9.8,
        weight: 600,
        color: th.textSec,
        align: 'left',
      });
    }

    if (tde.is_direct_capture_kerr) {
      drawMathText(ctx, 'Star Swallowed Whole (M_BH > M_Hills) — Zero Fallback Flare', padL + plotW / 2, padT + plotH / 2, {
        size: 11,
        weight: 700,
        color: th.rose,
        align: 'center',
      });
    } else {
      // Uncapped t^-5/3 fallback luminosity
      ctx.save();
      ctx.setLineDash([5, 3]);
      ctx.strokeStyle = th.cyan;
      ctx.lineWidth = 2.0;
      ctx.beginPath();
      let started = false;
      for (const p of curve) {
        if (!Number.isFinite(p.l_fallback_erg_s) || p.l_fallback_erg_s <= 1e35) continue;
        const x = xMap(p.time_days);
        const y = yMap(Math.log10(p.l_fallback_erg_s));
        if (!started) {
          ctx.moveTo(x, y);
          started = true;
        } else {
          ctx.lineTo(x, y);
        }
      }
      ctx.stroke();
      ctx.restore();

      // Eddington-regulated slim-disk luminosity
      ctx.strokeStyle = th.accent;
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      started = false;
      for (const p of curve) {
        if (!Number.isFinite(p.l_eddington_capped_erg_s) || p.l_eddington_capped_erg_s <= 1e35) continue;
        const x = xMap(p.time_days);
        const y = yMap(Math.log10(p.l_eddington_capped_erg_s));
        if (!started) {
          ctx.moveTo(x, y);
          started = true;
        } else {
          ctx.lineTo(x, y);
        }
      }
      ctx.stroke();

      drawMathText(ctx, 'L_fallback ~ (t/t_fb)^-5/3 (cyan dashed)   Slim-Disk Cap (gold)', padL + 8, padT + plotH - 12, {
        size: 9.5,
        weight: 600,
        color: th.textSec,
        align: 'left',
      });
    }

    ctx.restore();
    ctx.strokeStyle = th.border;
    ctx.strokeRect(padL, padT, plotW, plotH);

    drawMathText(ctx, 'Days Since Disruption t [days, log]', padL + plotW / 2, padT + plotH + 32, {
      size: 10.6,
      weight: 600,
      color: th.textSec,
      align: 'center',
    });
    ctx.save();
    ctx.translate(15, padT + plotH / 2);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'TDE Luminosity L_TDE [erg/s]', 0, 0, {
      size: 10.6,
      weight: 600,
      color: th.textSec,
      align: 'center',
    });
    ctx.restore();
  }

  // ============================================================================
  // Tab 4 Canvas 1: Sedov-Taylor -> Pressure-Driven Snowplow R_SNR(t) & v_s(t)
  // ============================================================================
  private drawSnrRadiusAndVelocity(): void {
    const setup = setupHiDpiCanvas(this.snrRadiusCanvas);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const th = getPlotTheme();
    ctx.fillStyle = th.bg;
    ctx.fillRect(0, 0, w, h);

    const snr = this.snrData;
    if (!snr || !Array.isArray(snr.evolution) || snr.evolution.length < 2) return;

    const padL = 54;
    const padR = 52;
    const padT = 22;
    const padB = 42;
    const plotW = Math.max(120, w - padL - padR);
    const plotH = Math.max(100, h - padT - padB);

    const ev = snr.evolution.filter((p) => finitePos(p.time_yr) !== null);
    const tRange = getFiniteRange(ev.map((p) => p.time_yr), true);
    if (!tRange) return;
    const ltMin = Math.log10(tRange[0]);
    const ltMax = Math.log10(tRange[1]);
    const rRange = getFiniteRange(ev.map((p) => p.radius_pc), true);
    const lrMin = Math.floor(Math.log10(Math.max(0.05, rRange ? rRange[0] : 0.1)));
    const lrMax = Math.max(
      lrMin + 1,
      Math.ceil(Math.log10(Math.max(10.0, rRange ? rRange[1] : 10.0)) + 0.25),
    );

    const xMap = (t: number) => padL + ((Math.log10(Math.max(1.0, t)) - ltMin) / Math.max(1e-6, ltMax - ltMin)) * plotW;
    const yMapR = (r: number) => padT + ((lrMax - Math.log10(Math.max(1e-3, r))) / Math.max(0.5, lrMax - lrMin)) * plotH;
    const yMapV = (v: number) => padT + ((4.3 - Math.log10(Math.max(5.0, v))) / (4.3 - 0.8)) * plotH;

    ctx.fillStyle = th.panelBg;
    ctx.fillRect(padL, padT, plotW, plotH);

    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    for (let lr = lrMin; lr <= lrMax; lr += 1) {
      const y = padT + ((lrMax - lr) / Math.max(0.5, lrMax - lrMin)) * plotH;
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + plotW, y);
      ctx.stroke();
      const label = lr === 0 ? '1' : lr === 1 ? '10' : lr === 2 ? '100' : `10^${lr}`;
      drawMathText(ctx, label, padL - 7, y + 3.5, { size: 9.6, color: th.textMuted, align: 'right' });
    }
    for (const xt of [10, 100, 1e3, 1e4, 1e5, 1e6, 1e7]) {
      const lt = Math.log10(xt);
      if (lt < ltMin || lt > ltMax) continue;
      const x = xMap(xt);
      ctx.beginPath();
      ctx.moveTo(x, padT);
      ctx.lineTo(x, padT + plotH);
      ctx.stroke();
      const lbl = xt >= 1e6 ? `${xt / 1e6} Myr` : xt >= 1e3 ? `${xt / 1e3} kyr` : `${xt} yr`;
      drawMathText(ctx, lbl, x, padT + plotH + 15, { size: 9.4, color: th.textMuted, align: 'center' });
    }

    ctx.save();
    ctx.beginPath();
    ctx.rect(padL, padT, plotW, plotH);
    ctx.clip();

    // Shaded Sedov-Taylor band
    const hasSt = finitePos(snr.t_st_yr) !== null;
    const hasSf = finitePos(snr.t_sf_yr) !== null;
    const hasMerge = finitePos(snr.t_merge_yr) !== null;
    const xSt = hasSt ? xMap(snr.t_st_yr) : null;
    const xSf = hasSf ? xMap(snr.t_sf_yr) : null;
    const xMerge = hasMerge ? xMap(snr.t_merge_yr) : null;
    if (xSt !== null && xSf !== null) {
      ctx.fillStyle = th.isLight ? 'rgba(3, 105, 161, 0.08)' : 'rgba(56, 189, 248, 0.09)';
      ctx.fillRect(xSt, padT, Math.max(0, xSf - xSt), plotH);
    }
    if (xSf !== null && xMerge !== null) {
      ctx.fillStyle = th.isLight ? 'rgba(21, 128, 61, 0.08)' : 'rgba(74, 222, 128, 0.09)';
      ctx.fillRect(xSf, padT, Math.max(0, xMerge - xSf), plotH);
    }

    // Phase markers
    const drawVLine = (x: number, label: string, color: string) => {
      ctx.save();
      ctx.setLineDash([4, 3]);
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.3;
      ctx.beginPath();
      ctx.moveTo(x, padT);
      ctx.lineTo(x, padT + plotH);
      ctx.stroke();
      ctx.restore();
      drawMathText(ctx, label, x + 4, padT + 15, { size: 9.4, weight: 700, color, align: 'left' });
    };
    if (xSt !== null) drawVLine(xSt, 't_ST', th.cyan);
    if (xSf !== null) drawVLine(xSf, 't_sf (cooling)', th.emerald);

    // R_SNR(t)
    ctx.strokeStyle = th.accent;
    ctx.lineWidth = 2.6;
    ctx.beginPath();
    let rStarted = false;
    for (const p of ev) {
      if (finitePos(p.radius_pc) === null) continue;
      const x = xMap(p.time_yr);
      const y = yMapR(p.radius_pc);
      if (!rStarted) {
        ctx.moveTo(x, y);
        rStarted = true;
      } else ctx.lineTo(x, y);
    }
    ctx.stroke();

    // v_s(t) on secondary right axis
    ctx.save();
    ctx.setLineDash([5, 3]);
    ctx.strokeStyle = th.rose;
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    let vStarted = false;
    for (const p of ev) {
      if (finitePos(p.v_shock_kms) === null) continue;
      const x = xMap(p.time_yr);
      const y = yMapV(p.v_shock_kms);
      if (!vStarted) {
        ctx.moveTo(x, y);
        vStarted = true;
      } else ctx.lineTo(x, y);
    }
    ctx.stroke();
    ctx.restore();

    drawMathText(ctx, 'R_SNR (gold, t^2/5 -> t^2/7)   v_shock (rose dashed)', padL + 8, padT + plotH - 11, {
      size: 9.4,
      weight: 600,
      color: th.textSec,
      align: 'left',
    });

    ctx.restore();
    ctx.strokeStyle = th.border;
    ctx.strokeRect(padL, padT, plotW, plotH);

    // Right axis velocity ticks
    for (const vt of [10, 100, 1000, 10000]) {
      const y = yMapV(vt);
      drawMathText(ctx, vt >= 1000 ? `${vt / 1000}k` : `${vt}`, padL + plotW + 6, y + 3.5, {
        size: 9.2,
        color: th.rose,
        align: 'left',
      });
    }

    drawMathText(ctx, 'SNR Age t [yr, log]', padL + plotW / 2, padT + plotH + 32, {
      size: 10.6,
      weight: 600,
      color: th.textSec,
      align: 'center',
    });
    ctx.save();
    ctx.translate(15, padT + plotH / 2);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'Shock Radius R_SNR [pc]', 0, 0, { size: 10.6, weight: 600, color: th.accent, align: 'center' });
    ctx.restore();
    ctx.save();
    ctx.translate(w - 12, padT + plotH / 2);
    ctx.rotate(Math.PI / 2);
    drawMathText(ctx, 'v_shock [km/s]', 0, 0, { size: 10, weight: 600, color: th.rose, align: 'center' });
    ctx.restore();
  }

  // ============================================================================
  // Tab 4 Canvas 2: Kim & Ostriker (2015) Terminal Momentum p_term(n_H, Z)
  // ============================================================================
  private drawSnrMomentumScaling(): void {
    const setup = setupHiDpiCanvas(this.snrMomentumCanvas);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const th = getPlotTheme();
    ctx.fillStyle = th.bg;
    ctx.fillRect(0, 0, w, h);

    const snr = this.snrData;
    if (!snr || !Array.isArray(snr.density_scaling) || snr.density_scaling.length < 2) return;

    const padL = 58;
    const padR = 20;
    const padT = 22;
    const padB = 42;
    const plotW = Math.max(120, w - padL - padR);
    const plotH = Math.max(100, h - padT - padB);

    const pts = snr.density_scaling.filter((p) => finitePos(p.n_h_cm3) !== null);
    if (pts.length < 2) return;
    const xMin = -3.0;
    const xMax = 4.0;
    const yMin = 4.5;
    const yMax = 6.6;

    const xMap = (nh: number) => padL + ((Math.log10(Math.max(1e-3, nh)) - xMin) / (xMax - xMin)) * plotW;
    const yMap = (p: number) => padT + ((yMax - Math.log10(Math.max(1e4, p))) / (yMax - yMin)) * plotH;

    ctx.fillStyle = th.panelBg;
    ctx.fillRect(padL, padT, plotW, plotH);

    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    for (const lp of [4.5, 5.0, 5.5, 6.0, 6.5]) {
      const y = padT + ((yMax - lp) / (yMax - yMin)) * plotH;
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + plotW, y);
      ctx.stroke();
      drawMathText(ctx, `10^${lp.toFixed(1)}`, padL - 7, y + 3.5, { size: 9.5, color: th.textMuted, align: 'right' });
    }
    for (let ln = -3; ln <= 4; ln += 1) {
      const x = padL + ((ln - xMin) / (xMax - xMin)) * plotW;
      ctx.beginPath();
      ctx.moveTo(x, padT);
      ctx.lineTo(x, padT + plotH);
      ctx.stroke();
      drawMathText(ctx, `10^${ln}`, x, padT + plotH + 15, { size: 9.5, color: th.textMuted, align: 'center' });
    }

    ctx.save();
    ctx.beginPath();
    ctx.rect(padL, padT, plotW, plotH);
    ctx.clip();

    // Active snapshot ISM density IQR band if available
    if (
      snr.snapshot_env &&
      finitePos(snr.snapshot_env.p16_nh_cm3) !== null &&
      finitePos(snr.snapshot_env.p84_nh_cm3) !== null
    ) {
      const x16 = xMap(snr.snapshot_env.p16_nh_cm3);
      const x84 = xMap(snr.snapshot_env.p84_nh_cm3);
      ctx.fillStyle = th.isLight ? 'rgba(154, 101, 8, 0.14)' : 'rgba(234, 179, 8, 0.16)';
      ctx.fillRect(Math.min(x16, x84), padT, Math.max(4, Math.abs(x84 - x16)), plotH);
      drawMathText(ctx, 'Snapshot ISM 16-84%', Math.min(padL + plotW - 10, Math.max(x16, x84) + 4), padT + 15, {
        size: 9.3,
        weight: 600,
        color: th.accent,
        align: 'left',
      });
    }

    const drawZCurve = (getter: (d: SnrDensityScalingPoint) => number, col: string, width: number, dash: number[]) => {
      ctx.save();
      ctx.setLineDash(dash);
      ctx.strokeStyle = col;
      ctx.lineWidth = width;
      ctx.beginPath();
      let started = false;
      for (const p of pts) {
        const pv = getter(p);
        if (finitePos(pv) === null) continue;
        const x = xMap(p.n_h_cm3);
        const y = yMap(pv);
        if (!started) {
          ctx.moveTo(x, y);
          started = true;
        } else ctx.lineTo(x, y);
      }
      ctx.stroke();
      ctx.restore();
    };

    drawZCurve((d) => d.p_term_z01_msun_kms, th.cyan, 1.8, [5, 3]);
    drawZCurve((d) => d.p_term_z1_msun_kms, th.emerald, 2.5, []);
    drawZCurve((d) => d.p_term_z2_msun_kms, th.orange, 1.8, [3, 3]);

    // Active SNR point
    if (finitePos(snr.n_h_cm3) !== null && finitePos(snr.p_term_msun_kms) !== null) {
      const ax = xMap(snr.n_h_cm3);
      const ay = yMap(snr.p_term_msun_kms);
      ctx.fillStyle = th.accent;
      ctx.beginPath();
      ctx.arc(ax, ay, 5.8, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = th.text;
      ctx.lineWidth = 1.6;
      ctx.stroke();

      drawMathText(
        ctx,
        `p_term = ${fmtSci(snr.p_term_msun_kms, 2)}`,
        ax > padL + plotW * 0.58 ? ax - 9 : ax + 9,
        ay - 9,
        {
          size: 9.8,
          weight: 700,
          color: th.accent,
          align: ax > padL + plotW * 0.58 ? 'right' : 'left',
        },
      );
    }

    drawMathText(ctx, 'Z = 0.1 Z_sun (cyan)   1.0 Z_sun (green)   2.0 Z_sun (orange)', padL + 8, padT + plotH - 11, {
      size: 9.4,
      weight: 600,
      color: th.textSec,
      align: 'left',
    });

    ctx.restore();
    ctx.strokeStyle = th.border;
    ctx.strokeRect(padL, padT, plotW, plotH);

    drawMathText(ctx, 'Ambient ISM Density n_H [cm^-3, log]', padL + plotW / 2, padT + plotH + 32, {
      size: 10.6,
      weight: 600,
      color: th.textSec,
      align: 'center',
    });
    ctx.save();
    ctx.translate(15, padT + plotH / 2);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'Terminal Momentum p_term [M_sun km/s]', 0, 0, {
      size: 10.6,
      weight: 600,
      color: th.textSec,
      align: 'center',
    });
    ctx.restore();
  }

}
