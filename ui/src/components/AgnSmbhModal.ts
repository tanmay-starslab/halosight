import '../styles/agn-smbh-modal.css';
import { API_BASE } from '../api/client';
import { store } from '../state/store';
import { uisfx } from '../utils/uisfx';
import { drawMathText, escapeHtml, formatMathHtml } from '../utils/mathFormat';
import { iconSvg } from './IconSprite';

import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { bindBackdropClickGuard } from '../lib/modalOverlayGuard';
import { downloadTextFile } from '../lib/exportUtils';
import { UI_SANS, UI_MONO } from '../utils/typography';
import { getPlotTheme } from '../utils/plotTheme';
import { bindRovingTablist, syncRovingTablistState } from '../lib/rovingTablist';
import { renderSkeletonCardStack } from '../lib/skeletonMarkup';
export type AgnTabId = 'sed' | 'reverberation' | 'scaling' | 'feedback';
export type BlrGeometryId = 'thin_shell' | 'keplerian_disk' | 'biconical_outflow';
export type AgnPresetId =
  | 'ngc5548'
  | '3c273'
  | 'm87'
  | 'sgra'
  | 'jwst_lrd'
  | 'type2_qso'
  | 'active';

interface AgnBandPhotometry {
  id: string;
  label: string;
  observatory: string;
  lambda_um: number;
  nu_hz: number;
  nu_lnu_obs_erg_s: number;
  nu_lnu_int_erg_s: number;
}

interface SpinEfficiencyPoint {
  spin_a: number;
  r_isco_rg: number;
  eta: number;
}

interface AgnSedResult {
  label: string;
  log_m_bh: number;
  m_bh_msun: number;
  eddington_ratio: number;
  spin_a: number;
  inclination_deg: number;
  torus_covering_factor: number;
  radio_loudness: number;
  agn_type: string;
  r_isco_rg: number;
  r_g_cm: number;
  eta_radiative: number;
  l_edd_erg_s: number;
  l_bol_erg_s: number;
  mdot_acc_msun_yr: number;
  mdot_edd_msun_yr: number;
  t_disk_max_k: number;
  r_sub_pc: number;
  a_v_mag: number;
  log_nh_obsc_cm2: number;
  l_5100_erg_s: number;
  l_2500_erg_s: number;
  l_2_10_kev_int_erg_s: number;
  l_2_10_kev_obs_erg_s: number;
  l_ir_torus_erg_s: number;
  alpha_ox: number;
  gamma_xray: number;
  kappa_x_bol: number;
  lambda_um: number[];
  nu_hz: number[];
  energy_ev: number[];
  nu_lnu_total_obs: number[];
  nu_lnu_total_int: number[];
  nu_lnu_disk_obs: number[];
  nu_lnu_disk_int: number[];
  nu_lnu_torus: number[];
  nu_lnu_corona_obs: number[];
  nu_lnu_corona_int: number[];
  nu_lnu_radio_jet: number[];
  bands: AgnBandPhotometry[];
  spin_curve: SpinEfficiencyPoint[];
  elapsed_ms: number;
}

interface TransferFunctionPoint {
  tau_days: number;
  psi: number;
}

interface IccfPoint {
  lag_days: number;
  r_iccf: number;
  r_line_interp: number;
  r_cont_interp: number;
}

interface BentzAnchorPoint {
  name: string;
  log_l5100: number;
  r_blr_days: number;
  r_blr_err_days: number;
  log_m_bh: number;
  reference: string;
}

interface ReverberationResult {
  geometry: BlrGeometryId;
  geometry_label: string;
  line_species: string;
  log_m_bh_true: number;
  log_l5100: number;
  tau_true_days: number;
  tau_bentz13_days: number;
  tau_peak_days: number;
  tau_cent_days: number;
  tau_cent_err_days: number;
  r_max_iccf: number;
  lag_recovery_rel_err: number;
  virial_factor_f: number;
  delta_v_sigma_kms: number;
  fwhm_kms: number;
  log_m_bh_virial: number;
  log_m_bh_virial_err: number;
  drw_tau_days: number;
  drw_sigma_frac: number;
  time_days: number[];
  continuum_flux: number[];
  continuum_err: number[];
  line_flux: number[];
  line_err: number[];
  model_time_days: number[];
  model_continuum: number[];
  model_line: number[];
  transfer_fn: TransferFunctionPoint[];
  iccf: IccfPoint[];
  bentz_curve_log_l5100: number[];
  bentz_curve_r_days: number[];
  rm_anchors: BentzAnchorPoint[];
  elapsed_ms: number;
}

interface ScalingTrackPoint {
  x: number;
  y: number;
  y_lo: number;
  y_hi: number;
}

interface FeedbackRegimePoint {
  log_m_bh: number;
  log_m_star: number;
  chi_kin_weinberger: number;
  p_jet_erg_s: number;
  p_rad_erg_s: number;
  l_cool_erg_s: number;
  e_agn_over_e_bind: number;
}

interface AgnScalingResult {
  target_label: string;
  from_active_snapshot: boolean;
  log_m_bh: number;
  log_m_star: number;
  log_m_halo: number;
  sigma_star_kms: number;
  spin_a: number;
  eddington_ratio: number;
  m_bh_over_m_star: number;
  delta_m_sigma_dex: number;
  delta_m_mstar_reines_dex: number;
  delta_m_mstar_kh13_dex: number;
  is_overmassive_jwst_regime: boolean;
  ambient_ne_cm3: number;
  ambient_temp_k: number;
  sound_speed_kms: number;
  r_bondi_pc: number;
  mdot_bondi_msun_yr: number;
  mdot_edd_msun_yr: number;
  lambda_bondi: number;
  chi_kin_threshold: number;
  feedback_mode: string;
  feedback_mode_label: string;
  eta_radiative: number;
  eta_kinetic_bz: number;
  l_bol_erg_s: number;
  p_rad_feedback_erg_s: number;
  p_jet_erg_s: number;
  l_cool_erg_s: number;
  p_jet_over_l_cool: number;
  t_cool_gyr: number;
  cooling_balance_status: string;
  e_agn_cum_erg: number;
  e_bind_gas_erg: number;
  e_agn_over_e_bind: number;
  quenching_status: string;
  kh13_m_sigma_track: ScalingTrackPoint[];
  reines15_m_mstar_track: ScalingTrackPoint[];
  kh13_m_bulge_track: ScalingTrackPoint[];
  jwst_highz_m_mstar_track: ScalingTrackPoint[];
  feedback_track: FeedbackRegimePoint[];
  elapsed_ms: number;
}

interface AgnBenchmarkObject {
  id: string;
  name: string;
  category: string;
  category_label: string;
  redshift: number;
  log_m_bh: number;
  log_m_bh_err: number;
  log_m_star: number;
  sigma_star_kms: number;
  eddington_ratio: number;
  spin_a: number;
  inclination_deg: number;
  radio_loudness: number;
  tau_blr_days: number | null;
  log_l5100: number | null;
  p_jet_erg_s: number | null;
  l_cool_erg_s: number | null;
  reference: string;
  notes: string;
}

interface AgnBenchmarksBundle {
  objects: AgnBenchmarkObject[];
  rm_anchors: BentzAnchorPoint[];
  references: Array<{ key: string; citation: string; year: number; bibtex: string }>;
}

export interface AgnSmbhModalOptions {
  onNotify?: (message: string, sub?: string) => void;
  onClose?: () => void;
}

interface PresetConfig {
  id: AgnPresetId;
  label: string;
  logMBh: number;
  logLambdaEdd: number;
  spinA: number;
  inclinationDeg: number;
  radioLoud: boolean;
  sigmaKms: number;
  logMStar: number;
  logMHalo: number;
  ambientNe: number;
  logTempK: number;
  useActive: boolean;
}

const PRESETS: readonly PresetConfig[] = [
  {
    id: 'ngc5548',
    label: 'NGC 5548 (Seyfert 1 RM Anchor)',
    logMBh: 7.72,
    logLambdaEdd: -1.45,
    spinA: 0.70,
    inclinationDeg: 30,
    radioLoud: false,
    sigmaKms: 195,
    logMStar: 10.70,
    logMHalo: 12.40,
    ambientNe: 0.04,
    logTempK: 6.9,
    useActive: false,
  },
  {
    id: '3c273',
    label: '3C 273 (GRAVITY QSO)',
    logMBh: 8.48,
    logLambdaEdd: -0.45,
    spinA: 0.90,
    inclinationDeg: 14,
    radioLoud: true,
    sigmaKms: 210,
    logMStar: 11.30,
    logMHalo: 13.30,
    ambientNe: 0.06,
    logTempK: 7.2,
    useActive: false,
  },
  {
    id: 'm87',
    label: 'M87* (EHT Radio-Loud BCG)',
    logMBh: 9.81,
    logLambdaEdd: -4.70,
    spinA: 0.90,
    inclinationDeg: 17,
    radioLoud: true,
    sigmaKms: 320,
    logMStar: 11.78,
    logMHalo: 14.30,
    ambientNe: 0.14,
    logTempK: 7.35,
    useActive: false,
  },
  {
    id: 'sgra',
    label: 'Sgr A* (EHT Quiescent RIAF)',
    logMBh: 6.63,
    logLambdaEdd: -5.00,
    spinA: 0.50,
    inclinationDeg: 30,
    radioLoud: false,
    sigmaKms: 105,
    logMStar: 10.78,
    logMHalo: 12.05,
    ambientNe: 0.015,
    logTempK: 6.7,
    useActive: false,
  },
  {
    id: 'jwst_lrd',
    label: 'JWST Little Red Dot (z = 7.0)',
    logMBh: 7.42,
    logLambdaEdd: -0.60,
    spinA: 0.72,
    inclinationDeg: 58,
    radioLoud: false,
    sigmaKms: 88,
    logMStar: 9.10,
    logMHalo: 11.40,
    ambientNe: 0.12,
    logTempK: 6.3,
    useActive: false,
  },
  {
    id: 'type2_qso',
    label: 'Type 2 Obscured Quasar (i = 78 deg)',
    logMBh: 8.85,
    logLambdaEdd: -0.75,
    spinA: 0.85,
    inclinationDeg: 78,
    radioLoud: false,
    sigmaKms: 245,
    logMStar: 11.15,
    logMHalo: 13.10,
    ambientNe: 0.07,
    logTempK: 7.1,
    useActive: false,
  },
  {
    id: 'active',
    label: 'Active Loaded Snapshot Halo',
    logMBh: 8.30,
    logLambdaEdd: -1.60,
    spinA: 0.70,
    inclinationDeg: 32,
    radioLoud: false,
    sigmaKms: 195,
    logMStar: 10.85,
    logMHalo: 12.60,
    ambientNe: 0.06,
    logTempK: 7.0,
    useActive: true,
  },
];

const VALID_AGN_TABS = new Set<AgnTabId>(['sed', 'reverberation', 'scaling', 'feedback']);
const VALID_BLR_GEOMS = new Set<BlrGeometryId>([
  'thin_shell',
  'keplerian_disk',
  'biconical_outflow',
]);

function clampFinite(val: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(val)) return fallback;
  return Math.min(max, Math.max(min, val));
}

function safeFixed(val: number, digits = 2, fallback = '--'): string {
  return Number.isFinite(val) ? val.toFixed(digits) : fallback;
}

function safeMax(values: readonly number[], floor = 0): number {
  let max = floor;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (Number.isFinite(v) && v > max) max = v;
  }
  return max;
}

function isAbortError(err: unknown): boolean {
  return Boolean(
    err && typeof err === 'object' && (err as { name?: unknown }).name === 'AbortError',
  );
}

function formatSafeError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err ?? 'Unknown error');
  const cleaned = raw.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
  if (!cleaned) return 'Unknown error';
  return cleaned.length > 160 ? `${cleaned.slice(0, 157)}...` : cleaned;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return Boolean(v && typeof v === 'object' && !Array.isArray(v));
}

function isValidSedResult(v: unknown): v is AgnSedResult {
  return (
    isRecord(v) &&
    Array.isArray(v.lambda_um) &&
    Array.isArray(v.energy_ev) &&
    Array.isArray(v.nu_lnu_total_obs) &&
    Array.isArray(v.nu_lnu_disk_obs) &&
    Array.isArray(v.nu_lnu_disk_int) &&
    Array.isArray(v.nu_lnu_torus) &&
    Array.isArray(v.nu_lnu_corona_obs) &&
    Array.isArray(v.nu_lnu_radio_jet) &&
    Array.isArray(v.bands) &&
    Array.isArray(v.spin_curve)
  );
}

function isValidReverbResult(v: unknown): v is ReverberationResult {
  return (
    isRecord(v) &&
    Array.isArray(v.time_days) &&
    Array.isArray(v.continuum_flux) &&
    Array.isArray(v.line_flux) &&
    Array.isArray(v.model_time_days) &&
    Array.isArray(v.model_continuum) &&
    Array.isArray(v.model_line) &&
    Array.isArray(v.transfer_fn) &&
    Array.isArray(v.iccf) &&
    Array.isArray(v.bentz_curve_log_l5100) &&
    Array.isArray(v.bentz_curve_r_days) &&
    Array.isArray(v.rm_anchors)
  );
}

function isValidScalingResult(v: unknown): v is AgnScalingResult {
  return (
    isRecord(v) &&
    Array.isArray(v.kh13_m_sigma_track) &&
    Array.isArray(v.reines15_m_mstar_track) &&
    Array.isArray(v.kh13_m_bulge_track) &&
    Array.isArray(v.jwst_highz_m_mstar_track) &&
    Array.isArray(v.feedback_track)
  );
}

function isValidBenchmarks(v: unknown): v is AgnBenchmarksBundle {
  return isRecord(v) && Array.isArray(v.objects) && Array.isArray(v.rm_anchors);
}

function fmtSci(val: number, digits = 2): string {
  if (!Number.isFinite(val) || val <= 0) return '0';
  const exp = Math.floor(Math.log10(val));
  const mant = val / 10 ** exp;
  return `${mant.toFixed(digits)}e${exp}`;
}

function fmtLog10(val: number, digits = 2): string {
  if (!Number.isFinite(val) || val <= 0) return '--';
  return Math.log10(val).toFixed(digits);
}

function fmtSigned(val: number, digits = 2): string {
  if (!Number.isFinite(val)) return '0.00';
  return `${val >= 0 ? '+' : '\u2212'}${Math.abs(val).toFixed(digits)}`;
}

function prepCanvas(canvas: HTMLCanvasElement): { ctx: CanvasRenderingContext2D; w: number; h: number } | null {
  if (!canvas || typeof canvas.getBoundingClientRect !== 'function') return null;
  const rect = canvas.getBoundingClientRect();
  const rw = Number.isFinite(rect.width) ? rect.width : 0;
  const rh = Number.isFinite(rect.height) ? rect.height : 0;
  const w = Math.max(120, Math.floor(rw));
  const h = Math.max(100, Math.floor(rh));
  const rawDpr = typeof window !== 'undefined' && Number.isFinite(window.devicePixelRatio) && window.devicePixelRatio > 0
    ? window.devicePixelRatio
    : 1;
  const dpr = Math.min(rawDpr, 2);
  const pw = Math.round(w * dpr);
  const ph = Math.round(h * dpr);
  if (canvas.width !== pw || canvas.height !== ph) {
    canvas.width = pw;
    canvas.height = ph;
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { ctx, w, h };
}

export class AgnSmbhModal {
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
  private _unsubBackdropGuard: (() => void) | null = null;
  private _roTargetEl: Element | null = null;
  readonly el: HTMLElement;
  private readonly opts: AgnSmbhModalOptions;
  private openState = false;
  private disposed = false;
  private activeTab: AgnTabId = 'sed';
  private activePreset: AgnPresetId = 'ngc5548';

  // Physical parameters (shared across tabs)
  private logMBh = 7.72;
  private logLambdaEdd = -1.45;
  private spinA = 0.70;
  private inclinationDeg = 30;
  private radioLoud = false;
  private blrGeometry: BlrGeometryId = 'keplerian_disk';
  private lineSpecies: 'Hbeta' | 'CIV' = 'Hbeta';
  private drwSeed = 52001;
  private sigmaKms = 195;
  private logMStar = 10.70;
  private logMHalo = 12.40;
  private ambientNe = 0.04;
  private logTempK = 6.9;
  private useActiveSnapshot = false;

  // Cached backend responses
  private sedData: AgnSedResult | null = null;
  private reverbData: ReverberationResult | null = null;
  private scalingData: AgnScalingResult | null = null;
  private benchmarks: AgnBenchmarksBundle | null = null;

  // Interactive hover state
  private sedHoverLogLam: number | null = null;
  private sedPlotBox = { x: 64, y: 36, w: 400, h: 260, logLamMin: -5.0, logLamMax: 5.48 };

  private debounceTimer: number | null = null;
  private reqSeq = 0;
  private abortCtrl: AbortController | null = null;
  private exportAbortCtrl: AbortController | null = null;
  private openRafId: number | null = null;
  private tabRafId: number | null = null;
  private themeRafId: number | null = null;
  private resizeObs: ResizeObserver | null = null;
  private unsubStore: (() => void) | null = null;

  // DOM slots
  private statusEl!: HTMLElement;
  private kpiStripEl!: HTMLElement;
  private presetSelectEl!: HTMLSelectElement;
  private controlsBarEl!: HTMLElement;
  private tabPanels = new Map<AgnTabId, HTMLElement>();

  // Canvases
  private sedMainCanvas!: HTMLCanvasElement;
  private sedReadoutEl!: HTMLElement;
  private spinCanvas!: HTMLCanvasElement;
  private geomCanvas!: HTMLCanvasElement;

  private lcCanvas!: HTMLCanvasElement;
  private iccfCanvas!: HTMLCanvasElement;
  private bentzCanvas!: HTMLCanvasElement;
  private reverbReadoutEl!: HTMLElement;

  private mSigmaCanvas!: HTMLCanvasElement;
  private mStarCanvas!: HTMLCanvasElement;
  private scalingReadoutEl!: HTMLElement;

  private powerCanvas!: HTMLCanvasElement;
  private quenchCanvas!: HTMLCanvasElement;
  private feedbackReadoutEl!: HTMLElement;

  constructor(opts: AgnSmbhModalOptions = {}) {
    this.opts = opts;
    this.el = document.createElement('div');
    this.el.className = 'modal-backdrop agn-backdrop';
    this.el.setAttribute('aria-hidden', 'true');
    this.render();
    this.bindEvents();

    this.unsubStore = store.subscribe((_state, changed) => {
      if (this.openState && !this.disposed && (changed.has('theme') || changed.has('colorblindSafe'))) {
        if (this.themeRafId !== null && typeof cancelAnimationFrame === 'function') {
          cancelAnimationFrame(this.themeRafId);
        }
        if (typeof requestAnimationFrame === 'function') {
          this.themeRafId = requestAnimationFrame(() => {
            this.themeRafId = null;
            if (this.openState && !this.disposed) this.drawActiveTab();
          });
        } else {
          this.drawActiveTab();
        }
      }
    });
  }

  isOpen(): boolean {
    return this.openState;
  }

  open(): void {
    if (this.disposed || this.openState) return;
    this.openState = true;
    this.el.classList.add('open');
    this.el.setAttribute('aria-hidden', 'false');
    if (this.resizeObs && this._roTargetEl) this.resizeObs.observe(this._roTargetEl);
    (this._focusTrap ??= new ModalFocusTrap(this.el, { onEscape: () => this.close() })).activate();
    uisfx.play('popover-open');
    this.syncControlsUi();
    void this.fetchAll();
    if (this.openRafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.openRafId);
    }
    if (typeof requestAnimationFrame === 'function') {
      this.openRafId = requestAnimationFrame(() => {
        this.openRafId = null;
        if (!this.openState || this.disposed) return;
        this.drawActiveTab();
        const card = this.el.querySelector<HTMLElement>('.agn-card');
        card?.focus({ preventScroll: true });
      });
    } else {
      this.drawActiveTab();
    }
    this._bindRovingTablists();
  }

  close(opts?: { silent?: boolean }): void {
    this._unbindRovingTablists();
    this.cancelRafs();
    this.resizeObs?.disconnect();
    this.cancelPendingRequests();
    const wasOpen = this.openState;
    this.openState = false;
    this.el?.classList?.remove('open');
    this.el?.setAttribute?.('aria-hidden', 'true');
    this._focusTrap?.deactivate({ restoreFocus: !opts?.silent });
    if (!wasOpen) return;
    if (!opts?.silent) uisfx.play('popover-close');
    this.opts?.onClose?.();
  }

  dispose(): void {
    this.disposed = true;
    this.openState = false;
    this._unbindRovingTablists();
    this.cancelRafs();
    this.cancelPendingRequests();
    this._focusTrap?.destroy();
    this._focusTrap = null;
    this._unsubBackdropGuard?.();
    this._unsubBackdropGuard = null;
    this.resizeObs?.disconnect();
    this.resizeObs = null;
    this.unsubStore?.();
    this.unsubStore = null;
    this.el?.classList?.remove('open');
    this.el?.setAttribute?.('aria-hidden', 'true');
  }

  private cancelRafs(): void {
    if (typeof cancelAnimationFrame === 'function') {
      if (this.openRafId !== null) cancelAnimationFrame(this.openRafId);
      if (this.tabRafId !== null) cancelAnimationFrame(this.tabRafId);
      if (this.themeRafId !== null) cancelAnimationFrame(this.themeRafId);
    }
    this.openRafId = null;
    this.tabRafId = null;
    this.themeRafId = null;
  }

  private isInactive(): boolean {
    return Boolean(this.disposed) || this.openState === false;
  }

  private cancelPendingRequests(): void {
    if (this.debounceTimer !== null && typeof window !== 'undefined' && typeof window.clearTimeout === 'function') {
      window.clearTimeout(this.debounceTimer);
    }
    this.debounceTimer = null;
    this.abortCtrl?.abort();
    this.abortCtrl = null;
    this.exportAbortCtrl?.abort();
    this.exportAbortCtrl = null;
    this.reqSeq += 1;
  }

  private render(): void {
    this.el.innerHTML = `
      <div class="agn-card" role="dialog" aria-modal="true" aria-label="AGN Accretion Disk, Reverberation Mapping and SMBH Scaling" tabindex="-1">
        <div class="agn-header">
          <div class="agn-header-left">
            <span class="agn-header-icon">${iconSvg('morph-web', 14)}</span>
            <h2 class="agn-title">${formatMathHtml('AGN Accretion Disk, Reverberation & SMBH Scaling')}</h2>
            <span class="agn-status mono" data-slot="status" role="status" aria-live="polite">Ready</span>
          </div>
          <div class="agn-header-controls">
            <select class="agn-select" data-slot="preset-select" data-cursor="pointer" aria-label="AGN Benchmark Preset">
              ${PRESETS.map((p) => `<option value="${p.id}">${escapeHtml(p.label)}</option>`).join('')}
            </select>
            <button type="button" class="agn-btn" data-action="export-csv" data-cursor="pointer" data-tooltip="Download SED, ICCF & SMBH Scaling CSV">
              ${iconSvg('download', 12)}
              <span>CSV</span>
            </button>
            <button type="button" class="agn-btn" data-action="export-latex" data-cursor="pointer" data-tooltip="Download ApJ deluxetable* LaTeX">
              ${iconSvg('file', 12)}
              <span>ApJ LaTeX</span>
            </button>
            <button type="button" class="agn-close-btn" data-action="close" data-cursor="pointer" aria-label="Close AGN and SMBH">
              ${iconSvg('close', 14)}
            </button>
          </div>
        </div>

        <div class="agn-tabs" role="tablist" aria-label="AGN Observatory Tabs">
          <button type="button" id="agn-tab-sed" class="agn-tab active" role="tab" tabindex="0" aria-selected="true" aria-controls="agn-panel-sed" data-tab="sed" data-cursor="pointer">
            ${formatMathHtml('1. Accretion Disk + Clumpy Torus SED ($\\nu L_\\nu$)')}
          </button>
          <button type="button" id="agn-tab-reverberation" class="agn-tab" role="tab" tabindex="-1" aria-selected="false" aria-controls="agn-panel-reverberation" data-tab="reverberation" data-cursor="pointer">
            ${formatMathHtml('2. BLR Reverberation & ICCF Lag')}
          </button>
          <button type="button" id="agn-tab-scaling" class="agn-tab" role="tab" tabindex="-1" aria-selected="false" aria-controls="agn-panel-scaling" data-tab="scaling" data-cursor="pointer">
            ${formatMathHtml('3. $M_{\\rm BH}$–$\\sigma_*$ & $M_{\\rm BH}$–$M_\\star$ (JWST LRDs)')}
          </button>
          <button type="button" id="agn-tab-feedback" class="agn-tab" role="tab" tabindex="-1" aria-selected="false" aria-controls="agn-panel-feedback" data-tab="feedback" data-cursor="pointer">
            ${formatMathHtml('4. Bondi Accretion, Jet Power & Quenching')}
          </button>
        </div>

        <div class="agn-kpi-strip" data-slot="kpi-strip"></div>

        <div class="agn-controls-bar" data-slot="controls-bar"></div>

        <div class="agn-body">
          <section id="agn-panel-sed" class="agn-tab-panel active" role="tabpanel" aria-labelledby="agn-tab-sed" aria-hidden="false" data-panel="sed">
            <div class="agn-sed-grid">
              <div class="agn-panel">
                <div class="agn-panel-head">
                  <span class="agn-panel-title">${formatMathHtml('Broadband Multi-Component SED ($\\nu L_\\nu$ : Radio to Hard X-Ray)')}</span>
                  <span class="agn-panel-readout mono" data-slot="sed-readout">Hover spectrum to inspect bands</span>
                </div>
                <div class="agn-canvas-wrap">
                  <canvas role="img" class="agn-canvas agn-interactive-canvas" data-canvas="sed-main" data-cursor="crosshair" aria-label="Agn Smbh SED diagnostic plot"></canvas>
                </div>
              </div>
              <div class="agn-sed-side">
                <div class="agn-panel">
                  <div class="agn-panel-head">
                    <span class="agn-panel-title">${formatMathHtml('Kerr Spin $\\eta(a_*)$ & $r_{\\rm ISCO}(a_*)$')}</span>
                  </div>
                  <div class="agn-canvas-wrap">
                    <canvas role="img" class="agn-canvas" data-canvas="spin-curve" data-cursor="crosshair" aria-label="Agn Smbh spin curve plot"></canvas>
                  </div>
                </div>
                <div class="agn-panel">
                  <div class="agn-panel-head">
                    <span class="agn-panel-title">AGN Unification &amp; Sightline Geometry</span>
                  </div>
                  <div class="agn-canvas-wrap">
                    <canvas role="img" class="agn-canvas" data-canvas="torus-geom" data-cursor="crosshair" aria-label="Agn Smbh torus geom plot"></canvas>
                  </div>
                </div>
              </div>
            </div>
          </section>

          <section id="agn-panel-reverberation" class="agn-tab-panel" role="tabpanel" aria-labelledby="agn-tab-reverberation" aria-hidden="true" data-panel="reverberation">
            <div class="agn-reverb-grid">
              <div class="agn-reverb-left">
                <div class="agn-panel">
                  <div class="agn-panel-head">
                    <span class="agn-panel-title">${formatMathHtml('DRW Continuum $L_{5100}(t)$ & Convolved Broad-Line Echo')}</span>
                    <span class="agn-panel-readout mono" data-slot="reverb-readout">Syncing ICCF…</span>
                  </div>
                  <div class="agn-canvas-wrap">
                    <canvas role="img" class="agn-canvas" data-canvas="reverb-lc" data-cursor="crosshair" aria-label="Agn Smbh reverb light curve plot"></canvas>
                  </div>
                </div>
                <div class="agn-panel">
                  <div class="agn-panel-head">
                    <span class="agn-panel-title">${formatMathHtml('Transfer Function $\\Psi(\\tau)$ & Interpolated Cross-Correlation $\\mathrm{ICCF}(\\tau)$')}</span>
                  </div>
                  <div class="agn-canvas-wrap">
                    <canvas role="img" class="agn-canvas" data-canvas="reverb-iccf" data-cursor="crosshair" aria-label="Agn Smbh reverb iccf plot"></canvas>
                  </div>
                </div>
              </div>
              <div class="agn-panel">
                <div class="agn-panel-head">
                  <span class="agn-panel-title">${formatMathHtml('Bentz+13 $R_{\\rm BLR}$–$L_{5100}$ & Virial $M_{\\rm BH}$')}</span>
                </div>
                <div class="agn-canvas-wrap">
                  <canvas role="img" class="agn-canvas" data-canvas="reverb-bentz" data-cursor="crosshair" aria-label="Agn Smbh reverb bentz plot"></canvas>
                </div>
              </div>
            </div>
          </section>

          <section id="agn-panel-scaling" class="agn-tab-panel" role="tabpanel" aria-labelledby="agn-tab-scaling" aria-hidden="true" data-panel="scaling">
            <div class="agn-dual-grid">
              <div class="agn-panel">
                <div class="agn-panel-head">
                  <span class="agn-panel-title">${formatMathHtml('$M_{\\rm BH}$–$\\sigma_*$ (Kormendy & Ho 2013 + EHT / GRAVITY)')}</span>
                  <span class="agn-panel-readout mono" data-slot="scaling-readout">Syncing scaling…</span>
                </div>
                <div class="agn-canvas-wrap">
                  <canvas role="img" class="agn-canvas" data-canvas="m-sigma" data-cursor="crosshair" aria-label="Agn Smbh m sigma plot"></canvas>
                </div>
              </div>
              <div class="agn-panel">
                <div class="agn-panel-head">
                  <span class="agn-panel-title">${formatMathHtml('$M_{\\rm BH}$–$M_\\star$ (Reines+15 Local vs JWST High-$z$ Overmassive BHs)')}</span>
                </div>
                <div class="agn-canvas-wrap">
                  <canvas role="img" class="agn-canvas" data-canvas="m-star" data-cursor="crosshair" aria-label="Agn Smbh m star plot"></canvas>
                </div>
              </div>
            </div>
          </section>

          <section id="agn-panel-feedback" class="agn-tab-panel" role="tabpanel" aria-labelledby="agn-tab-feedback" aria-hidden="true" data-panel="feedback">
            <div class="agn-dual-grid">
              <div class="agn-panel">
                <div class="agn-panel-head">
                  <span class="agn-panel-title">${formatMathHtml('Kinetic-Jet Power $P_{\\rm jet}$ vs Core Cooling $L_{\\rm cool}$ (Weinberger+17)')}</span>
                  <span class="agn-panel-readout mono" data-slot="feedback-readout" role="status" aria-live="polite">Syncing feedback…</span>
                </div>
                <div class="agn-canvas-wrap">
                  <canvas role="img" class="agn-canvas" data-canvas="fb-power" data-cursor="crosshair" aria-label="Agn Smbh fb power plot"></canvas>
                </div>
              </div>
              <div class="agn-panel">
                <div class="agn-panel-head">
                  <span class="agn-panel-title">${formatMathHtml('Quenching Energy Balance ($E_{\\rm AGN} / E_{\\rm bind}$) & Bondi Accretion')}</span>
                </div>
                <div class="agn-canvas-wrap">
                  <canvas role="img" class="agn-canvas" data-canvas="fb-quench" data-cursor="crosshair" aria-label="Agn Smbh fb quench plot"></canvas>
                </div>
              </div>
            </div>
          </section>
        </div>
      </div>
    `;

    this.statusEl = this.el.querySelector('[data-slot="status"]')!;
    this.kpiStripEl = this.el.querySelector('[data-slot="kpi-strip"]')!;
    this.presetSelectEl = this.el.querySelector('[data-slot="preset-select"]')!;
    this.controlsBarEl = this.el.querySelector('[data-slot="controls-bar"]')!;

    this.el.querySelectorAll<HTMLElement>('[data-panel]').forEach((p) => {
      this.tabPanels.set(p.dataset.panel as AgnTabId, p);
    });

    this.sedMainCanvas = this.el.querySelector('[data-canvas="sed-main"]')!;
    this.sedReadoutEl = this.el.querySelector('[data-slot="sed-readout"]')!;
    this.spinCanvas = this.el.querySelector('[data-canvas="spin-curve"]')!;
    this.geomCanvas = this.el.querySelector('[data-canvas="torus-geom"]')!;

    this.lcCanvas = this.el.querySelector('[data-canvas="reverb-lc"]')!;
    this.iccfCanvas = this.el.querySelector('[data-canvas="reverb-iccf"]')!;
    this.bentzCanvas = this.el.querySelector('[data-canvas="reverb-bentz"]')!;
    this.reverbReadoutEl = this.el.querySelector('[data-slot="reverb-readout"]')!;

    this.mSigmaCanvas = this.el.querySelector('[data-canvas="m-sigma"]')!;
    this.mStarCanvas = this.el.querySelector('[data-canvas="m-star"]')!;
    this.scalingReadoutEl = this.el.querySelector('[data-slot="scaling-readout"]')!;

    this.powerCanvas = this.el.querySelector('[data-canvas="fb-power"]')!;
    this.quenchCanvas = this.el.querySelector('[data-canvas="fb-quench"]')!;
    this.feedbackReadoutEl = this.el.querySelector('[data-slot="feedback-readout"]')!;

    this.renderControlsBar();
    this.renderColdSkeletons();
  }

  private renderColdSkeletons(): void {
    if (!this.kpiStripEl) return;
    if (!this.sedData || !this.reverbData || !this.scalingData) {
      this.kpiStripEl.setAttribute('aria-busy', 'true');
      this.kpiStripEl.innerHTML = `<div style="grid-column:1 / -1">${renderSkeletonCardStack({
        label: 'Loading AGN accretion, reverberation, and SMBH scaling telemetry',
        cards: [{ titleWidth: 42, lineWidths: [78, 56], compact: true }],
      })}</div>`;
    }
  }

  private bindEvents(): void {
    this._unsubBackdropGuard?.();
    this._unsubBackdropGuard = bindBackdropClickGuard(this.el, () => this.close());

    this.el.querySelector('[data-action="close"]')?.addEventListener('click', () => this.close());
    this.el.querySelector('[data-action="export-csv"]')?.addEventListener('click', () => {
      void this.handleExport('csv');
    });
    this.el.querySelector('[data-action="export-latex"]')?.addEventListener('click', () => {
      void this.handleExport('latex');
    });

    this.presetSelectEl?.addEventListener('change', () => {
      const id = this.presetSelectEl.value as AgnPresetId;
      this.applyPreset(id);
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next = btn.dataset.tab as AgnTabId;
        if (!VALID_AGN_TABS.has(next) || !this.tabPanels.has(next) || next === this.activeTab) {
          return;
        }
        uisfx.play('select');
        this.activeTab = next;
        syncRovingTablistState(
          Array.from(this.el.querySelectorAll<HTMLButtonElement>('[data-tab]')),
          (b) => b.dataset.tab === next,
        );
        for (const [id, panel] of this.tabPanels) {
          const active = id === next;
          panel.classList.toggle('active', active);
          panel.setAttribute('aria-hidden', String(!active));
        }
        this.renderControlsBar();
        if (this.tabRafId !== null && typeof cancelAnimationFrame === 'function') {
          cancelAnimationFrame(this.tabRafId);
        }
        if (typeof requestAnimationFrame === 'function') {
          this.tabRafId = requestAnimationFrame(() => {
            this.tabRafId = null;
            if (this.openState && !this.disposed) this.drawActiveTab();
          });
        } else {
          this.drawActiveTab();
        }
      });
    });

    // Interactive SED hover crosshair
    this.sedMainCanvas?.addEventListener('mousemove', (e) => {
      if (!this.openState || this.disposed || !this.sedData) return;
      const rect = this.sedMainCanvas.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const box = this.sedPlotBox;
      if (Number.isFinite(mx) && box.w > 0 && mx >= box.x && mx <= box.x + box.w) {
        const frac = (mx - box.x) / box.w;
        // Left is long wavelength (radio, logLamMax), right is short wavelength (X-ray, logLamMin)
        const nextLogLam = box.logLamMax + frac * (box.logLamMin - box.logLamMax);
        this.sedHoverLogLam = Number.isFinite(nextLogLam) ? nextLogLam : null;
      } else {
        this.sedHoverLogLam = null;
      }
      this.drawSedMain();
    });
    this.sedMainCanvas?.addEventListener('mouseleave', () => {
      if (!this.openState || this.disposed) return;
      this.sedHoverLogLam = null;
      this.drawSedMain();
    });

    if (typeof ResizeObserver !== 'undefined') {
      const card = this.el.querySelector('.agn-card');
      if (card) {
        this.resizeObs = new ResizeObserver(() => {
          if (this.openState && !this.disposed) this.drawActiveTab();
        });
        this._roTargetEl = card;
      }
    }
  }

  private applyPreset(id: AgnPresetId): void {
    const p = PRESETS.find((x) => x.id === id);
    if (!p) {
      if (this.presetSelectEl) this.presetSelectEl.value = this.activePreset;
      return;
    }
    this.activePreset = p.id;
    this.logMBh = p.logMBh;
    this.logLambdaEdd = p.logLambdaEdd;
    this.spinA = p.spinA;
    this.inclinationDeg = p.inclinationDeg;
    this.radioLoud = p.radioLoud;
    this.sigmaKms = p.sigmaKms;
    this.logMStar = p.logMStar;
    this.logMHalo = p.logMHalo;
    this.ambientNe = p.ambientNe;
    this.logTempK = p.logTempK;
    this.useActiveSnapshot = p.useActive;
    uisfx.play('select');
    this.renderControlsBar();
    void this.fetchAll();
  }

  private syncControlsUi(): void {
    if (this.presetSelectEl) this.presetSelectEl.value = this.activePreset;
    this.renderControlsBar();
  }

  private scheduleRefresh(): void {
    if (this.isInactive()) return;
    if (this.debounceTimer !== null && typeof window !== 'undefined' && typeof window.clearTimeout === 'function') {
      window.clearTimeout(this.debounceTimer);
    }
    if (typeof window !== 'undefined' && typeof window.setTimeout === 'function') {
      this.debounceTimer = window.setTimeout(() => {
        this.debounceTimer = null;
        if (this.isInactive()) return;
        void this.fetchAll();
      }, 90);
    }
  }

  private renderControlsBar(): void {
    if (!this.controlsBarEl) return;
    const lambdaEdd = 10 ** this.logLambdaEdd;
    const lambdaStr =
      lambdaEdd >= 0.01 ? lambdaEdd.toFixed(2) : `10^{${this.logLambdaEdd.toFixed(1)}}`;

    if (this.activeTab === 'sed') {
      this.controlsBarEl.innerHTML = `
        <label class="agn-slider-field">
          <span class="agn-slider-label">${formatMathHtml('$\\log M_{\\rm BH}/M_\\odot$')} <strong class="mono" data-val="mbh">${this.logMBh.toFixed(2)}</strong></span>
          <input type="range" min="5.5" max="10.5" step="0.05" value="${this.logMBh}" data-ctrl="mbh" data-cursor="pointer" aria-label="Log black hole mass in solar masses" />
        </label>
        <label class="agn-slider-field">
          <span class="agn-slider-label">${formatMathHtml('$\\log \\lambda_{\\rm Edd}$')} <strong class="mono" data-val="edd">${this.logLambdaEdd.toFixed(2)}</strong></span>
          <input type="range" min="-5.0" max="0.5" step="0.05" value="${this.logLambdaEdd}" data-ctrl="edd" data-cursor="pointer" aria-label="Log Eddington ratio" />
        </label>
        <label class="agn-slider-field">
          <span class="agn-slider-label">${formatMathHtml('Kerr Spin $a_*$')} <strong class="mono" data-val="spin">${this.spinA.toFixed(3)}</strong></span>
          <input type="range" min="-0.998" max="0.998" step="0.02" value="${this.spinA}" data-ctrl="spin" data-cursor="pointer" aria-label="Kerr dimensionless spin parameter" />
        </label>
        <label class="agn-slider-field">
          <span class="agn-slider-label">${formatMathHtml('Inclination $i$')} <strong class="mono" data-val="inc">${Math.round(this.inclinationDeg)}&deg;</strong></span>
          <input type="range" min="0" max="90" step="1" value="${this.inclinationDeg}" data-ctrl="inc" data-cursor="pointer" aria-label="Observer inclination angle in degrees" />
        </label>
        <div class="agn-seg-group" role="group" aria-label="Radio Loudness">
          <button type="button" class="agn-seg-btn ${!this.radioLoud ? 'active' : ''}" aria-pressed="${String(!this.radioLoud)}" data-radio="quiet" data-cursor="pointer">Radio-Quiet</button>
          <button type="button" class="agn-seg-btn ${this.radioLoud ? 'active' : ''}" aria-pressed="${String(this.radioLoud)}" data-radio="loud" data-cursor="pointer">Radio-Loud Jet</button>
        </div>
      `;
    } else if (this.activeTab === 'reverberation') {
      this.controlsBarEl.innerHTML = `
        <div class="agn-seg-group" role="group" aria-label="BLR Transfer Geometry">
          <button type="button" class="agn-seg-btn ${this.blrGeometry === 'thin_shell' ? 'active' : ''}" aria-pressed="${String(this.blrGeometry === 'thin_shell')}" data-geom="thin_shell" data-cursor="pointer">Thin Shell</button>
          <button type="button" class="agn-seg-btn ${this.blrGeometry === 'keplerian_disk' ? 'active' : ''}" aria-pressed="${String(this.blrGeometry === 'keplerian_disk')}" data-geom="keplerian_disk" data-cursor="pointer">Keplerian Disk</button>
          <button type="button" class="agn-seg-btn ${this.blrGeometry === 'biconical_outflow' ? 'active' : ''}" aria-pressed="${String(this.blrGeometry === 'biconical_outflow')}" data-geom="biconical_outflow" data-cursor="pointer">Biconical Outflow</button>
        </div>
        <div class="agn-seg-group" role="group" aria-label="Broad Emission Line">
          <button type="button" class="agn-seg-btn ${this.lineSpecies === 'Hbeta' ? 'active' : ''}" aria-pressed="${String(this.lineSpecies === 'Hbeta')}" data-line="Hbeta" data-cursor="pointer">${formatMathHtml('H$\\beta$ 4861 Å')}</button>
          <button type="button" class="agn-seg-btn ${this.lineSpecies === 'CIV' ? 'active' : ''}" aria-pressed="${String(this.lineSpecies === 'CIV')}" data-line="CIV" data-cursor="pointer">${formatMathHtml('C IV 1549 Å')}</button>
        </div>
        <label class="agn-slider-field">
          <span class="agn-slider-label">${formatMathHtml('$\\log M_{\\rm BH}$')} <strong class="mono" data-val="mbh">${this.logMBh.toFixed(2)}</strong></span>
          <input type="range" min="5.5" max="10.0" step="0.05" value="${this.logMBh}" data-ctrl="mbh" data-cursor="pointer" aria-label="Log black hole mass in solar masses" />
        </label>
        <label class="agn-slider-field">
          <span class="agn-slider-label">${formatMathHtml('Inclination $i$')} <strong class="mono" data-val="inc">${Math.round(this.inclinationDeg)}&deg;</strong></span>
          <input type="range" min="10" max="80" step="1" value="${this.inclinationDeg}" data-ctrl="inc" data-cursor="pointer" aria-label="Inclination angle in degrees" />
        </label>
        <button type="button" class="agn-btn" data-action="reseed-drw" data-cursor="pointer">
          ${iconSvg('refresh', 12)}
          <span>New DRW Realization</span>
        </button>
      `;
    } else if (this.activeTab === 'scaling') {
      this.controlsBarEl.innerHTML = `
        <label class="agn-slider-field">
          <span class="agn-slider-label">${formatMathHtml('$\\log M_{\\rm BH}/M_\\odot$')} <strong class="mono" data-val="mbh">${this.logMBh.toFixed(2)}</strong></span>
          <input type="range" min="5.5" max="10.6" step="0.05" value="${this.logMBh}" data-ctrl="mbh" data-cursor="pointer" aria-label="Log black hole mass in solar masses" />
        </label>
        <label class="agn-slider-field">
          <span class="agn-slider-label">${formatMathHtml('Host $\\sigma_*$')} <strong class="mono" data-val="sigma">${Math.round(this.sigmaKms)} km/s</strong></span>
          <input type="range" min="50" max="380" step="5" value="${this.sigmaKms}" data-ctrl="sigma" data-cursor="pointer" aria-label="Host stellar velocity dispersion in km per second" />
        </label>
        <label class="agn-slider-field">
          <span class="agn-slider-label">${formatMathHtml('Host $\\log M_\\star/M_\\odot$')} <strong class="mono" data-val="mstar">${this.logMStar.toFixed(2)}</strong></span>
          <input type="range" min="8.0" max="12.2" step="0.05" value="${this.logMStar}" data-ctrl="mstar" data-cursor="pointer" aria-label="Log host stellar mass in solar masses" />
        </label>
        <span class="agn-inline-note mono">${formatMathHtml(`Active $\\lambda_{\\rm Edd} = ${lambdaStr}$`)}</span>
      `;
    } else {
      this.controlsBarEl.innerHTML = `
        <label class="agn-slider-field">
          <span class="agn-slider-label">${formatMathHtml('Core $n_e$')} <strong class="mono" data-val="ne">${this.ambientNe.toFixed(3)} cm<sup>-3</sup></strong></span>
          <input type="range" min="0.002" max="0.40" step="0.002" value="${this.ambientNe}" data-ctrl="ne" data-cursor="pointer" aria-label="Ambient core electron density per cubic centimeter" />
        </label>
        <label class="agn-slider-field">
          <span class="agn-slider-label">${formatMathHtml('$\\log(T_{\\rm gas}/\\mathrm{K})$')} <strong class="mono" data-val="temp">${this.logTempK.toFixed(2)}</strong></span>
          <input type="range" min="6.0" max="8.0" step="0.05" value="${this.logTempK}" data-ctrl="temp" data-cursor="pointer" aria-label="Log ambient gas temperature in Kelvin" />
        </label>
        <label class="agn-slider-field">
          <span class="agn-slider-label">${formatMathHtml('Halo $\\log M_{200c}/M_\\odot$')} <strong class="mono" data-val="mhalo">${this.logMHalo.toFixed(2)}</strong></span>
          <input type="range" min="11.2" max="15.2" step="0.05" value="${this.logMHalo}" data-ctrl="mhalo" data-cursor="pointer" aria-label="Log halo mass in solar masses" />
        </label>
        <label class="agn-slider-field">
          <span class="agn-slider-label">${formatMathHtml('Kerr Spin $a_*$')} <strong class="mono" data-val="spin">${this.spinA.toFixed(2)}</strong></span>
          <input type="range" min="-0.998" max="0.998" step="0.02" value="${this.spinA}" data-ctrl="spin" data-cursor="pointer" aria-label="Kerr dimensionless spin parameter" />
        </label>
      `;
    }

    this.bindControlsBarEvents();
  }

  private bindControlsBarEvents(): void {
    const bindSlider = (
      ctrl: string,
      valKey: string,
      bounds: [number, number],
      getFallback: () => number,
      onUpdate: (v: number) => string,
    ) => {
      const input = this.controlsBarEl.querySelector<HTMLInputElement>(`[data-ctrl="${ctrl}"]`);
      const valEl = this.controlsBarEl.querySelector<HTMLElement>(`[data-val="${valKey}"]`);
      input?.addEventListener('input', () => {
        const minAttr = Number(input.min);
        const maxAttr = Number(input.max);
        const lo = Number.isFinite(minAttr) && minAttr >= bounds[0] ? minAttr : bounds[0];
        const hi = Number.isFinite(maxAttr) && maxAttr <= bounds[1] && maxAttr > lo ? maxAttr : bounds[1];
        const rawStr = input.value.trim();
        const parsed = rawStr === '' ? Number.NaN : Number(rawStr);
        const v = clampFinite(parsed, lo, hi, clampFinite(getFallback(), lo, hi, bounds[0]));
        if (String(v) !== rawStr && (!Number.isFinite(parsed) || parsed < lo || parsed > hi)) {
          input.value = String(v);
        }
        const txt = onUpdate(v);
        if (valEl) valEl.innerHTML = txt;
        this.useActiveSnapshot = false;
        this.scheduleRefresh();
      });
    };

    bindSlider('mbh', 'mbh', [5.5, 10.6], () => this.logMBh, (v) => {
      this.logMBh = v;
      return v.toFixed(2);
    });
    bindSlider('edd', 'edd', [-5.0, 0.5], () => this.logLambdaEdd, (v) => {
      this.logLambdaEdd = v;
      return v.toFixed(2);
    });
    bindSlider('spin', 'spin', [-0.998, 0.998], () => this.spinA, (v) => {
      this.spinA = v;
      return v.toFixed(3);
    });
    bindSlider('inc', 'inc', [0, 90], () => this.inclinationDeg, (v) => {
      this.inclinationDeg = v;
      return `${Math.round(v)}&deg;`;
    });
    bindSlider('sigma', 'sigma', [50, 380], () => this.sigmaKms, (v) => {
      this.sigmaKms = v;
      return `${Math.round(v)} km/s`;
    });
    bindSlider('mstar', 'mstar', [8.0, 12.2], () => this.logMStar, (v) => {
      this.logMStar = v;
      return v.toFixed(2);
    });
    bindSlider('ne', 'ne', [0.002, 0.40], () => this.ambientNe, (v) => {
      this.ambientNe = v;
      return `${v.toFixed(3)} cm<sup>-3</sup>`;
    });
    bindSlider('temp', 'temp', [6.0, 8.0], () => this.logTempK, (v) => {
      this.logTempK = v;
      return v.toFixed(2);
    });
    bindSlider('mhalo', 'mhalo', [11.2, 15.2], () => this.logMHalo, (v) => {
      this.logMHalo = v;
      return v.toFixed(2);
    });

    this.controlsBarEl.querySelectorAll<HTMLButtonElement>('[data-radio]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode = btn.dataset.radio;
        if (mode !== 'loud' && mode !== 'quiet') return;
        uisfx.play('select');
        this.radioLoud = mode === 'loud';
        this.renderControlsBar();
        void this.fetchAll();
      });
    });

    this.controlsBarEl.querySelectorAll<HTMLButtonElement>('[data-geom]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const geom = btn.dataset.geom as BlrGeometryId;
        if (!VALID_BLR_GEOMS.has(geom)) return;
        uisfx.play('select');
        this.blrGeometry = geom;
        this.renderControlsBar();
        void this.fetchReverberationOnly();
      });
    });

    this.controlsBarEl.querySelectorAll<HTMLButtonElement>('[data-line]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const line = btn.dataset.line;
        if (line !== 'CIV' && line !== 'Hbeta') return;
        uisfx.play('select');
        this.lineSpecies = line;
        this.renderControlsBar();
        void this.fetchReverberationOnly();
      });
    });

    this.controlsBarEl.querySelector('[data-action="reseed-drw"]')?.addEventListener('click', () => {
      uisfx.play('click');
      this.drwSeed = ((this.drwSeed * 1664525 + 1013904223) >>> 0) % 900000 + 10000;
      void this.fetchReverberationOnly();
    });
  }

  private buildSedPayload() {
    const preset = PRESETS.find((p) => p.id === this.activePreset);
    const logMBh = clampFinite(this.logMBh, 5.5, 10.6, 7.72);
    const logLambdaEdd = clampFinite(this.logLambdaEdd, -5.0, 0.5, -1.45);
    return {
      log_m_bh: logMBh,
      eddington_ratio: 10 ** logLambdaEdd,
      spin_a: clampFinite(this.spinA, -0.998, 0.998, 0.7),
      inclination_deg: clampFinite(this.inclinationDeg, 0, 90, 30),
      torus_covering_factor: 0.42,
      radio_loudness: this.radioLoud ? 1800.0 : 1.4,
      preset_label: preset?.label ?? 'Custom AGN Model',
    };
  }

  private buildReverbPayload(l5100Override?: number) {
    const logMBh = clampFinite(this.logMBh, 5.5, 10.6, 7.72);
    const logLambdaEdd = clampFinite(this.logLambdaEdd, -5.0, 0.5, -1.45);
    const sedL5100 = this.sedData?.l_5100_erg_s;
    const rawOverride =
      typeof l5100Override === 'number' && Number.isFinite(l5100Override)
        ? l5100Override
        : undefined;
    const l5100 =
      rawOverride ??
      (typeof sedL5100 === 'number' && Number.isFinite(sedL5100) && sedL5100 > 0
        ? Math.log10(sedL5100)
        : logMBh + logLambdaEdd + 37.3);
    return {
      log_m_bh: logMBh,
      log_l5100: clampFinite(l5100, 41.5, 46.2, 43.55),
      geometry: VALID_BLR_GEOMS.has(this.blrGeometry) ? this.blrGeometry : 'keplerian_disk',
      line_species: this.lineSpecies === 'CIV' ? 'CIV' : 'Hbeta',
      virial_factor_f: 4.31,
      inclination_deg: clampFinite(this.inclinationDeg, 10, 80, 30),
      n_epochs: 120,
      noise_frac: 0.015,
      seed: Number.isFinite(this.drwSeed) ? Math.abs(Math.trunc(this.drwSeed)) : 52001,
    };
  }

  private buildScalingPayload() {
    const preset = PRESETS.find((p) => p.id === this.activePreset);
    const logLambdaEdd = clampFinite(this.logLambdaEdd, -5.0, 0.5, -1.45);
    const logTempK = clampFinite(this.logTempK, 6.0, 8.0, 6.9);
    return {
      log_m_bh: clampFinite(this.logMBh, 5.5, 10.6, 7.72),
      log_m_star: clampFinite(this.logMStar, 8.0, 12.2, 10.7),
      log_m_halo: clampFinite(this.logMHalo, 11.2, 15.2, 12.4),
      sigma_star_kms: clampFinite(this.sigmaKms, 50, 380, 195),
      spin_a: clampFinite(this.spinA, -0.998, 0.998, 0.7),
      eddington_ratio: 10 ** logLambdaEdd,
      ambient_ne_cm3: clampFinite(this.ambientNe, 0.002, 0.40, 0.04),
      ambient_temp_k: 10 ** logTempK,
      v_rel_kms: 45.0,
      use_active_snapshot: this.useActiveSnapshot,
      target_label: preset?.label ?? 'Active AGN Model',
    };
  }

  private async fetchAll(): Promise<void> {
    if (this.isInactive()) return;
    this.abortCtrl?.abort();
    const ctrl = new AbortController();
    this.abortCtrl = ctrl;
    const seq = ++this.reqSeq;
    if (this.statusEl) this.statusEl.textContent = 'Computing...';
    this.renderColdSkeletons();
    try {
      const benchPromise = this.benchmarks
        ? Promise.resolve(this.benchmarks)
        : fetch(`${API_BASE}/api/agn/benchmarks`, { signal: ctrl.signal }).then((r) => {
            if (!r.ok) throw new Error(`Benchmarks HTTP ${r.status}`);
            return r.json();
          });

      const sedPromise = fetch(`${API_BASE}/api/agn/sed`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: ctrl.signal,
        body: JSON.stringify(this.buildSedPayload()),
      }).then((r) => {
        if (!r.ok) throw new Error(`SED HTTP ${r.status}`);
        return r.json();
      });

      const scalingPromise = fetch(`${API_BASE}/api/agn/scaling`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: ctrl.signal,
        body: JSON.stringify(this.buildScalingPayload()),
      }).then((r) => {
        if (!r.ok) throw new Error(`Scaling HTTP ${r.status}`);
        return r.json();
      });

      const [bench, sed, scaling] = await Promise.all([benchPromise, sedPromise, scalingPromise]);
      if (ctrl.signal.aborted || seq !== this.reqSeq || this.isInactive()) return;
      if (!isValidBenchmarks(bench) || !isValidSedResult(sed) || !isValidScalingResult(scaling)) {
        throw new Error('Malformed AGN response payload');
      }
      this.benchmarks = bench;
      this.sedData = sed;
      this.scalingData = scaling;

      // Feed disk L_5100 into reverberation mapping for physical self-consistency
      const logL5100 =
        Number.isFinite(sed.l_5100_erg_s) && sed.l_5100_erg_s > 0
          ? Math.log10(sed.l_5100_erg_s)
          : 43.55;
      const revResp = await fetch(`${API_BASE}/api/agn/reverberation`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: ctrl.signal,
        body: JSON.stringify(this.buildReverbPayload(logL5100)),
      });
      if (ctrl.signal.aborted || seq !== this.reqSeq || this.isInactive()) return;
      if (!revResp.ok) throw new Error(`Reverberation HTTP ${revResp.status}`);
      const rev = await revResp.json();
      if (ctrl.signal.aborted || seq !== this.reqSeq || this.isInactive()) return;
      if (!isValidReverbResult(rev)) {
        throw new Error('Malformed reverberation response payload');
      }
      this.reverbData = rev;

      const sedMs = Number.isFinite(sed.elapsed_ms) ? sed.elapsed_ms : 0;
      const revMs = Number.isFinite(rev.elapsed_ms) ? rev.elapsed_ms : 0;
      const scMs = Number.isFinite(scaling.elapsed_ms) ? scaling.elapsed_ms : 0;
      const totalMs = (sedMs + revMs + scMs).toFixed(1);
      if (this.statusEl) this.statusEl.textContent = `Rust OK\u2003${totalMs} ms`;
      this.renderKpiStrip();
      this.drawActiveTab();
    } catch (err) {
      if (ctrl.signal.aborted || isAbortError(err) || seq !== this.reqSeq || this.isInactive()) {
        return;
      }
      if (this.kpiStripEl && (!this.sedData || !this.reverbData || !this.scalingData)) {
        this.kpiStripEl.setAttribute('aria-busy', 'false');
        this.kpiStripEl.innerHTML = '';
      }
      if (this.statusEl) this.statusEl.textContent = `Error: ${formatSafeError(err)}`;
    } finally {
      if (this.abortCtrl === ctrl) this.abortCtrl = null;
    }
  }

  private async fetchReverberationOnly(): Promise<void> {
    if (this.isInactive()) return;
    this.abortCtrl?.abort();
    const ctrl = new AbortController();
    this.abortCtrl = ctrl;
    const seq = ++this.reqSeq;
    if (this.statusEl) this.statusEl.textContent = 'Running ICCF...';
    try {
      const resp = await fetch(`${API_BASE}/api/agn/reverberation`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: ctrl.signal,
        body: JSON.stringify(this.buildReverbPayload()),
      });
      if (ctrl.signal.aborted || seq !== this.reqSeq || this.isInactive()) return;
      if (!resp.ok) throw new Error(`Reverberation HTTP ${resp.status}`);
      const rev = await resp.json();
      if (ctrl.signal.aborted || seq !== this.reqSeq || this.isInactive()) return;
      if (!isValidReverbResult(rev)) {
        throw new Error('Malformed reverberation response payload');
      }
      this.reverbData = rev;
      const revMs = Number.isFinite(rev.elapsed_ms) ? rev.elapsed_ms : 0;
      if (this.statusEl) this.statusEl.textContent = `ICCF OK\u2003${revMs.toFixed(1)} ms`;
      this.renderKpiStrip();
      this.drawActiveTab();
    } catch (err) {
      if (ctrl.signal.aborted || isAbortError(err) || seq !== this.reqSeq || this.isInactive()) {
        return;
      }
      if (this.kpiStripEl && (!this.sedData || !this.reverbData || !this.scalingData)) {
        this.kpiStripEl.setAttribute('aria-busy', 'false');
        this.kpiStripEl.innerHTML = '';
      }
      if (this.statusEl) this.statusEl.textContent = `Error: ${formatSafeError(err)}`;
    } finally {
      if (this.abortCtrl === ctrl) this.abortCtrl = null;
    }
  }

  private async handleExport(format: 'csv' | 'latex'): Promise<void> {
    if (this.isInactive()) return;
    this.exportAbortCtrl?.abort();
    const ctrl = new AbortController();
    this.exportAbortCtrl = ctrl;
    try {
      const resp = await fetch(`${API_BASE}/api/agn/export`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: ctrl.signal,
        body: JSON.stringify({
          format,
          scope: 'combined',
          sed: this.buildSedPayload(),
          reverberation: this.buildReverbPayload(),
          scaling: this.buildScalingPayload(),
        }),
      });
      if (ctrl.signal.aborted || this.isInactive()) return;
      if (!resp.ok) throw new Error(`Export HTTP ${resp.status}`);
      const payload = (await resp.json()) as unknown;
      if (ctrl.signal.aborted || this.isInactive()) return;
      if (
        !isRecord(payload) ||
        typeof payload.filename !== 'string' ||
        payload.filename.trim().length === 0 ||
        typeof payload.content !== 'string' ||
        payload.content.length === 0
      ) {
        throw new Error('Malformed export response payload');
      }
      downloadTextFile(
        payload.content,
        payload.filename,
        format === 'csv' ? 'text/csv;charset=utf-8' : 'application/x-tex;charset=utf-8',
      );
      uisfx.play('select');
      this.opts?.onNotify?.(
        format === 'csv' ? 'Exported AGN / SMBH CSV' : 'Exported ApJ deluxetable* LaTeX',
        payload.filename,
      );
    } catch (err) {
      if (ctrl.signal.aborted || isAbortError(err) || this.isInactive()) return;
      this.opts?.onNotify?.('AGN export failed', formatSafeError(err));
    } finally {
      if (this.exportAbortCtrl === ctrl) this.exportAbortCtrl = null;
    }
  }

  private renderKpiStrip(): void {
    const s = this.sedData;
    const r = this.reverbData;
    const sc = this.scalingData;
    if (!s || !r || !sc || !this.kpiStripEl) return;

    this.kpiStripEl.setAttribute('aria-busy', 'false');
    const lagPct = Number.isFinite(r.lag_recovery_rel_err)
      ? (r.lag_recovery_rel_err * 100).toFixed(1)
      : '--';
    const agnType = typeof s.agn_type === 'string' ? s.agn_type : 'AGN';
    const typeShort = agnType.startsWith('Type 1 ')
      ? 'Type 1'
      : agnType.startsWith('Type 2')
        ? 'Type 2'
        : 'Type 1.8';
    const eddText =
      Number.isFinite(s.eddington_ratio) && s.eddington_ratio >= 0.01
        ? s.eddington_ratio.toFixed(2)
        : fmtSci(s.eddington_ratio, 1);

    this.kpiStripEl.innerHTML = `
      <div class="agn-kpi-card">
        <span class="agn-kpi-label">${formatMathHtml('Eddington $L_{\\rm Edd}$ / $L_{\\rm bol}$')}</span>
        <span class="agn-kpi-value mono">${fmtSci(s.l_edd_erg_s, 2)}\u2003${fmtSci(s.l_bol_erg_s, 2)}</span>
        <span class="agn-kpi-sub">${formatMathHtml(`erg s$^{-1}$\u2003$\\lambda_{\\rm Edd} = ${eddText}$`)}</span>
      </div>
      <div class="agn-kpi-card">
        <span class="agn-kpi-label">${formatMathHtml('Kerr $\\eta(a_*)$ & $r_{\\rm ISCO}$')}</span>
        <span class="agn-kpi-value mono">${safeFixed(s.eta_radiative, 4)}\u2003${safeFixed(s.r_isco_rg, 2)} r<sub>g</sub></span>
        <span class="agn-kpi-sub">${formatMathHtml(`$a_* = ${safeFixed(s.spin_a, 3)}$\u2003$T_{\\max} = ${fmtSci(s.t_disk_max_k, 1)}$ K`)}</span>
      </div>
      <div class="agn-kpi-card">
        <span class="agn-kpi-label">${formatMathHtml('Corona $\\alpha_{\\rm OX}$ & Torus')}</span>
        <span class="agn-kpi-value mono">${safeFixed(s.alpha_ox, 2)}\u2003${escapeHtml(typeShort)}</span>
        <span class="agn-kpi-sub">${formatMathHtml(`$A_V = ${safeFixed(s.a_v_mag, 1)}$ mag\u2003$\\log L_X = ${fmtLog10(s.l_2_10_kev_int_erg_s)}$`)}</span>
      </div>
      <div class="agn-kpi-card">
        <span class="agn-kpi-label">${formatMathHtml('ICCF $\\tau_{\\rm cent}$ & Virial $M_{\\rm BH}$')}</span>
        <span class="agn-kpi-value mono">${safeFixed(r.tau_cent_days, 1)} d (${lagPct}% err)</span>
        <span class="agn-kpi-sub">${formatMathHtml(`$\\log M_{\\rm BH,vir} = ${safeFixed(r.log_m_bh_virial, 2)} \\pm ${safeFixed(r.log_m_bh_virial_err, 2)}$`)}</span>
      </div>
      <div class="agn-kpi-card">
        <span class="agn-kpi-label">${formatMathHtml('$P_{\\rm jet}/L_{\\rm cool}$ & $E_{\\rm AGN}/E_{\\rm bind}$')}</span>
        <span class="agn-kpi-value mono">${safeFixed(sc.p_jet_over_l_cool, 2)}\u2003${safeFixed(sc.e_agn_over_e_bind, 2)}</span>
        <span class="agn-kpi-sub">${escapeHtml(String(sc.feedback_mode_label ?? ''))}</span>
      </div>
    `;
  }

  private drawActiveTab(): void {
    if (!this.openState) return;
    if (this.activeTab === 'sed') {
      this.drawSedMain();
      this.drawSpinCurve();
      this.drawTorusGeometry();
    } else if (this.activeTab === 'reverberation') {
      this.drawReverbLightCurves();
      this.drawReverbIccf();
      this.drawBentzRelation();
    } else if (this.activeTab === 'scaling') {
      this.drawMSigma();
      this.drawMMStar();
    } else {
      this.drawFeedbackPower();
      this.drawQuenchingBalance();
    }
  }

  // -------------------------------------------------------------------------
  // Tab 1 Canvases: Broadband SED, Kerr Spin Curve, Unification Schematic
  // -------------------------------------------------------------------------

  private drawSedMain(): void {
    const prep = prepCanvas(this.sedMainCanvas);
    if (!prep || !this.sedData) return;
    const { ctx, w, h } = prep;
    const s = this.sedData;
    const th = getPlotTheme();

    ctx.fillStyle = th.bg;
    ctx.fillRect(0, 0, w, h);

    const padL = 62;
    const padR = 18;
    const padT = 36;
    const padB = 46;
    const pw = Math.max(80, w - padL - padR);
    const ph = Math.max(80, h - padT - padB);

    const logLamMax = 5.48; // 30 cm radio (left)
    const logLamMin = -5.0; // 124 keV X-ray (right)
    this.sedPlotBox = { x: padL, y: padT, w: pw, h: ph, logLamMin, logLamMax };

    // Determine Y range dynamically around L_bol
    const safeLbol = Number.isFinite(s.l_bol_erg_s) && s.l_bol_erg_s > 1e38 ? s.l_bol_erg_s : 1e38;
    const peakLog = Math.max(38, Math.ceil(Math.log10(safeLbol) + 0.6));
    const yMax = peakLog;
    const yMin = peakLog - 7.0;

    const xOfLogLam = (ll: number) =>
      padL + ((logLamMax - ll) / (logLamMax - logLamMin)) * pw;
    const yOfLogL = (lv: number) =>
      padT + ((yMax - lv) / (yMax - yMin)) * ph;

    // Observatory shaded vertical passbands
    const passbands: Array<{ name: string; l0: number; l1: number; fill: string }> = [
      { name: 'Radio', l0: 5.48, l1: 4.0, fill: th.isLight ? 'rgba(190,18,60,0.06)' : 'rgba(251,113,133,0.08)' },
      { name: 'ALMA', l0: 3.55, l1: 2.55, fill: th.isLight ? 'rgba(194,65,12,0.07)' : 'rgba(251,146,60,0.09)' },
      { name: 'MIRI', l0: 1.45, l1: 0.70, fill: th.isLight ? 'rgba(4,120,87,0.08)' : 'rgba(52,211,153,0.10)' },
      { name: 'NIRCam', l0: 0.70, l1: -0.15, fill: th.isLight ? 'rgba(3,105,161,0.07)' : 'rgba(56,189,248,0.09)' },
      { name: 'Opt/UV', l0: -0.15, l1: -1.0, fill: th.isLight ? 'rgba(29,78,216,0.07)' : 'rgba(96,165,250,0.09)' },
      { name: '2-10 keV', l0: -3.21, l1: -3.91, fill: th.isLight ? 'rgba(109,40,217,0.08)' : 'rgba(192,132,252,0.11)' },
    ];
    for (const pb of passbands) {
      const x0 = xOfLogLam(pb.l0);
      const x1 = xOfLogLam(pb.l1);
      ctx.fillStyle = pb.fill;
      ctx.fillRect(x0, padT, x1 - x0, ph);
      ctx.fillStyle = th.muted;
      ctx.font = `600 9.5px ${UI_SANS}`;
      ctx.textAlign = 'center';
      ctx.fillText(pb.name, 0.5 * (x0 + x1), padT - 9);
    }

    // Grid lines
    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    for (let yl = Math.ceil(yMin); yl <= Math.floor(yMax); yl += 1) {
      const py = yOfLogL(yl);
      ctx.beginPath();
      ctx.moveTo(padL, py);
      ctx.lineTo(padL + pw, py);
      ctx.stroke();
      ctx.fillStyle = th.muted;
      ctx.font = `10.5px ${UI_MONO}`;
      ctx.textAlign = 'right';
      ctx.fillText(yl.toFixed(0), padL - 7, py + 3.5);
    }

    const xTicks: Array<[number, string]> = [
      [5, '10 cm'],
      [3, '1 mm'],
      [1, '10 um'],
      [0, '1 um'],
      [-1, '0.1 um'],
      [-3, '1.2 keV'],
      [-4, '12 keV'],
    ];
    for (const [ll, lbl] of xTicks) {
      const px = xOfLogLam(ll);
      ctx.strokeStyle = th.grid;
      ctx.beginPath();
      ctx.moveTo(px, padT);
      ctx.lineTo(px, padT + ph);
      ctx.stroke();
      ctx.fillStyle = th.muted;
      ctx.font = `10.5px ${UI_MONO}`;
      ctx.textAlign = 'center';
      ctx.fillText(lbl, px, padT + ph + 16);
    }

    // Plot curves helper
    const drawCurve = (vals: number[], color: string, width: number, dash: number[] = []) => {
      ctx.save();
      ctx.beginPath();
      ctx.rect(padL, padT, pw, ph);
      ctx.clip();
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.setLineDash(dash);
      ctx.beginPath();
      let started = false;
      for (let i = 0; i < s.lambda_um.length; i++) {
        const v = vals[i];
        const lam = s.lambda_um[i];
        if (!Number.isFinite(v) || v <= 0 || !Number.isFinite(lam) || lam <= 0) {
          started = false;
          continue;
        }
        const lv = Math.log10(v);
        if (lv < yMin - 1.5) {
          started = false;
          continue;
        }
        const px = xOfLogLam(Math.log10(lam));
        const py = yOfLogL(lv);
        if (!started) {
          ctx.moveTo(px, py);
          started = true;
        } else {
          ctx.lineTo(px, py);
        }
      }
      ctx.stroke();
      ctx.restore();
    };

    // Components
    drawCurve(s.nu_lnu_radio_jet, th.coral, 1.4, [4, 3]);
    drawCurve(s.nu_lnu_torus, th.emerald, 1.9);
    drawCurve(s.nu_lnu_disk_int, th.blue, 1.35, [5, 4]);
    drawCurve(s.nu_lnu_corona_obs, th.violet, 1.7);
    drawCurve(s.nu_lnu_total_obs, th.gold, 2.5);

    // Observatory band markers
    for (const b of s.bands) {
      if (
        !Number.isFinite(b.nu_lnu_obs_erg_s) ||
        b.nu_lnu_obs_erg_s <= 0 ||
        !Number.isFinite(b.lambda_um) ||
        b.lambda_um <= 0
      ) {
        continue;
      }
      const lv = Math.log10(b.nu_lnu_obs_erg_s);
      if (lv < yMin || lv > yMax) continue;
      const px = xOfLogLam(Math.log10(b.lambda_um));
      const py = yOfLogL(lv);
      ctx.fillStyle = th.gold;
      ctx.strokeStyle = th.bg;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.arc(px, py, 3.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }

    // Hover crosshair & readout
    if (this.sedHoverLogLam !== null && s.lambda_um.length > 0) {
      let bestI = -1;
      let bestD = Infinity;
      for (let i = 0; i < s.lambda_um.length; i++) {
        const lamVal = s.lambda_um[i];
        if (!Number.isFinite(lamVal) || lamVal <= 0) continue;
        const d = Math.abs(Math.log10(lamVal) - this.sedHoverLogLam);
        if (d < bestD) {
          bestD = d;
          bestI = i;
        }
      }
      if (bestI >= 0) {
        const lam = s.lambda_um[bestI];
        const px = xOfLogLam(Math.log10(lam));
        ctx.strokeStyle = th.axis;
        ctx.lineWidth = 1;
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(px, padT);
        ctx.lineTo(px, padT + ph);
        ctx.stroke();
        ctx.setLineDash([]);

        const eEv = Number.isFinite(s.energy_ev[bestI]) ? s.energy_ev[bestI] : 0;
        const lamLbl =
          lam >= 1000
            ? `${(lam / 1000).toFixed(2)} mm`
            : lam >= 0.05
              ? `${lam.toFixed(2)} um`
              : `${(eEv / 1000).toFixed(2)} keV`;
        this.sedReadoutEl.innerHTML = formatMathHtml(
          `$\\lambda$=${lamLbl}\u2003$\\log(\\nu L_\\nu)$=${fmtLog10(s.nu_lnu_total_obs[bestI])}\u2003Disk=${fmtLog10(s.nu_lnu_disk_obs[bestI])}\u2003Torus=${fmtLog10(s.nu_lnu_torus[bestI])}`,
        );
      }
    } else if (this.sedReadoutEl) {
      this.sedReadoutEl.innerHTML = formatMathHtml(
        `${String(s.agn_type ?? 'AGN')}\u2003$A_V$=${safeFixed(s.a_v_mag, 1)} mag\u2003$\\alpha_{\\rm OX}$=${safeFixed(s.alpha_ox, 2)}`,
      );
    }

    // Axes frame
    ctx.strokeStyle = th.axis;
    ctx.lineWidth = 1.1;
    ctx.strokeRect(padL, padT, pw, ph);

    // Axis titles with drawMathText (clean Unicode + sub/sup tokens, zero literal $)
    drawMathText(ctx, 'Rest Wavelength λ [cm / mm / μm] → Energy [keV]', padL + pw * 0.5, h - 10, {
      align: 'center',
      size: 11,
      color: th.text,
    });
    ctx.save();
    ctx.translate(15, padT + ph * 0.5);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'log_10(ν L_ν [erg s^-1])', 0, 0, {
      align: 'center',
      size: 11,
      color: th.text,
    });
    ctx.restore();

    // Compact legend box (bottom-left inside plot)
    const legItems: Array<[string, string, number[]]> = [
      ['Total Observed', th.gold, []],
      ['Intrinsic SS73 Disk', th.blue, [4, 3]],
      ['Clumpy Torus IR', th.emerald, []],
      ['X-Ray Corona', th.violet, []],
      ['Radio / Sub-mm Jet', th.coral, [4, 3]],
    ];
    const lx = padL + 10;
    const ly = padT + ph - legItems.length * 15 - 8;
    ctx.fillStyle = th.isLight ? 'rgba(255,255,255,0.90)' : 'rgba(12,16,24,0.84)';
    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    ctx.fillRect(lx - 4, ly - 5, 134, legItems.length * 15 + 8);
    ctx.strokeRect(lx - 4, ly - 5, 134, legItems.length * 15 + 8);
    legItems.forEach(([name, col, dash], idx) => {
      const y = ly + idx * 15 + 6;
      ctx.save();
      ctx.strokeStyle = col;
      ctx.lineWidth = idx === 0 ? 2.4 : 1.7;
      ctx.setLineDash(dash);
      ctx.beginPath();
      ctx.moveTo(lx + 2, y);
      ctx.lineTo(lx + 20, y);
      ctx.stroke();
      ctx.restore();
      ctx.fillStyle = th.text;
      ctx.font = `500 10px ${UI_SANS}`;
      ctx.textAlign = 'left';
      ctx.fillText(name, lx + 26, y + 3.5);
    });
  }

  private drawSpinCurve(): void {
    const prep = prepCanvas(this.spinCanvas);
    if (!prep || !this.sedData) return;
    const { ctx, w, h } = prep;
    const s = this.sedData;
    const th = getPlotTheme();

    ctx.fillStyle = th.bg;
    ctx.fillRect(0, 0, w, h);

    const padL = 44;
    const padR = 40;
    const padT = 18;
    const padB = 34;
    const pw = Math.max(60, w - padL - padR);
    const ph = Math.max(50, h - padT - padB);

    const xOfA = (a: number) => padL + ((a + 1.0) / 2.0) * pw;
    const yOfEta = (e: number) => padT + ((0.44 - e) / 0.44) * ph;
    const yOfIsco = (r: number) => padT + ((9.5 - r) / 9.5) * ph;

    // Grid
    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    for (const e of [0.1, 0.2, 0.3, 0.4]) {
      const py = yOfEta(e);
      ctx.beginPath();
      ctx.moveTo(padL, py);
      ctx.lineTo(padL + pw, py);
      ctx.stroke();
      ctx.fillStyle = th.gold;
      ctx.font = `10px ${UI_MONO}`;
      ctx.textAlign = 'right';
      ctx.fillText(e.toFixed(1), padL - 5, py + 3);
    }
    for (const r of [2, 6, 9]) {
      const py = yOfIsco(r);
      ctx.fillStyle = th.cyan;
      ctx.font = `10px ${UI_MONO}`;
      ctx.textAlign = 'left';
      ctx.fillText(`${r}rg`, padL + pw + 4, py + 3);
    }
    for (const a of [-1, 0, 1]) {
      const px = xOfA(a);
      ctx.beginPath();
      ctx.moveTo(px, padT);
      ctx.lineTo(px, padT + ph);
      ctx.stroke();
      ctx.fillStyle = th.muted;
      ctx.font = `10px ${UI_MONO}`;
      ctx.textAlign = 'center';
      ctx.fillText(a === 0 ? '0' : a > 0 ? '+1' : '-1', px, padT + ph + 13);
    }

    // r_ISCO curve (cyan dashed)
    ctx.save();
    ctx.strokeStyle = th.cyan;
    ctx.lineWidth = 1.6;
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    let iscoStarted = false;
    s.spin_curve.forEach((pt) => {
      if (!Number.isFinite(pt.spin_a) || !Number.isFinite(pt.r_isco_rg)) {
        iscoStarted = false;
        return;
      }
      const px = xOfA(pt.spin_a);
      const py = yOfIsco(pt.r_isco_rg);
      if (!iscoStarted) {
        ctx.moveTo(px, py);
        iscoStarted = true;
      } else {
        ctx.lineTo(px, py);
      }
    });
    ctx.stroke();
    ctx.restore();

    // eta(a*) curve (gold solid)
    ctx.strokeStyle = th.gold;
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    let etaStarted = false;
    s.spin_curve.forEach((pt) => {
      if (!Number.isFinite(pt.spin_a) || !Number.isFinite(pt.eta)) {
        etaStarted = false;
        return;
      }
      const px = xOfA(pt.spin_a);
      const py = yOfEta(pt.eta);
      if (!etaStarted) {
        ctx.moveTo(px, py);
        etaStarted = true;
      } else {
        ctx.lineTo(px, py);
      }
    });
    ctx.stroke();

    // Active spin marker
    if (Number.isFinite(s.spin_a) && Number.isFinite(s.eta_radiative) && Number.isFinite(s.r_isco_rg)) {
      const ax = xOfA(s.spin_a);
      const ay = yOfEta(s.eta_radiative);
      ctx.fillStyle = th.gold;
      ctx.strokeStyle = th.bg;
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.arc(ax, ay, 4.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      const ry = yOfIsco(s.r_isco_rg);
      ctx.fillStyle = th.cyan;
      ctx.beginPath();
      ctx.arc(ax, ry, 3.8, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }

    ctx.strokeStyle = th.axis;
    ctx.lineWidth = 1;
    ctx.strokeRect(padL, padT, pw, ph);

    drawMathText(ctx, 'Kerr Spin a_*', padL + pw * 0.5, h - 6, {
      align: 'center',
      size: 10.5,
      color: th.text,
    });
    drawMathText(ctx, 'η(a_*)', padL + 10, padT + ph - 22, {
      align: 'left',
      size: 10.5,
      color: th.gold,
    });
    drawMathText(ctx, 'r_{ISCO} [r_g]', padL + pw - 8, padT + 14, {
      align: 'right',
      size: 10.5,
      color: th.cyan,
    });
  }

  private drawTorusGeometry(): void {
    const prep = prepCanvas(this.geomCanvas);
    if (!prep || !this.sedData) return;
    const { ctx, w, h } = prep;
    const s = this.sedData;
    const th = getPlotTheme();

    ctx.fillStyle = th.bg;
    ctx.fillRect(0, 0, w, h);

    const cx = w * 0.44;
    const cy = h * 0.54;
    const scale = Math.min(w, h) * 0.34;

    // Bipolar relativistic jet (vertical axis)
    const jetGrad = ctx.createLinearGradient(cx, cy - scale * 1.15, cx, cy + scale * 1.15);
    jetGrad.addColorStop(0, this.radioLoud ? 'rgba(251, 113, 133, 0.55)' : 'rgba(96, 165, 250, 0.18)');
    jetGrad.addColorStop(0.5, 'rgba(251, 191, 36, 0.08)');
    jetGrad.addColorStop(1, this.radioLoud ? 'rgba(251, 113, 133, 0.55)' : 'rgba(96, 165, 250, 0.18)');
    ctx.fillStyle = jetGrad;
    ctx.beginPath();
    ctx.moveTo(cx - 2, cy);
    ctx.lineTo(cx - scale * 0.16, cy - scale * 1.12);
    ctx.lineTo(cx + scale * 0.16, cy - scale * 1.12);
    ctx.closePath();
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(cx - 2, cy);
    ctx.lineTo(cx - scale * 0.16, cy + scale * 1.12);
    ctx.lineTo(cx + scale * 0.16, cy + scale * 1.12);
    ctx.closePath();
    ctx.fill();

    // Clumpy Dusty Torus cross-section (left & right wedge lobes)
    const torusColor = th.isLight ? 'rgba(4, 120, 87, 0.24)' : 'rgba(52, 211, 153, 0.24)';
    const torusStroke = th.emerald;
    for (const side of [-1, 1]) {
      ctx.fillStyle = torusColor;
      ctx.strokeStyle = torusStroke;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.ellipse(cx + side * scale * 0.72, cy, scale * 0.34, scale * 0.42, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      // Clumpy dust clouds inside torus
      const offsets: Array<[number, number, number]> = [
        [0.58, -0.18, 4.2],
        [0.78, -0.10, 5.0],
        [0.64, 0.14, 4.5],
        [0.85, 0.18, 3.8],
        [0.72, 0.0, 4.0],
      ];
      ctx.fillStyle = th.emerald;
      for (const [ox, oy, rad] of offsets) {
        ctx.beginPath();
        ctx.arc(cx + side * scale * ox, cy + scale * oy, rad * 0.75, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Thin Shakura-Sunyaev accretion disk
    ctx.fillStyle = th.blue;
    ctx.fillRect(cx - scale * 0.36, cy - 2.5, scale * 0.72, 5);

    // BLR clouds around inner disk
    ctx.fillStyle = th.amber;
    for (const [bx, by] of [
      [-0.24, -0.10],
      [0.24, -0.10],
      [-0.26, 0.10],
      [0.26, 0.10],
    ]) {
      ctx.beginPath();
      ctx.arc(cx + scale * bx, cy + scale * by, 2.4, 0, Math.PI * 2);
      ctx.fill();
    }

    // Central SMBH shadow + photon ring
    ctx.fillStyle = '#000000';
    ctx.strokeStyle = th.gold;
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.arc(cx, cy, 6.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // Observer sightline vector at inclination i (measured from pole / jet axis)
    const incDeg = clampFinite(s.inclination_deg, 0, 90, 30);
    const rad = (incDeg * Math.PI) / 180;
    const len = scale * 1.18;
    const ox = cx + Math.sin(rad) * len;
    const oy = cy - Math.cos(rad) * len;
    ctx.strokeStyle = th.gold;
    ctx.lineWidth = 2.0;
    ctx.setLineDash([5, 3]);
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(ox, oy);
    ctx.stroke();
    ctx.setLineDash([]);

    // Observer eye dot
    ctx.fillStyle = th.gold;
    ctx.beginPath();
    ctx.arc(ox, oy, 4, 0, Math.PI * 2);
    ctx.fill();

    // Clean labels on right side
    ctx.fillStyle = th.text;
    ctx.font = `600 10.5px ${UI_SANS}`;
    ctx.textAlign = 'left';
    const tx = Math.max(w * 0.68, cx + scale * 1.02);
    ctx.fillText(`i = ${Math.round(incDeg)} deg`, 10, 18);
    ctx.fillStyle = incDeg >= 62 ? th.coral : th.emerald;
    ctx.fillText(String(s.agn_type ?? 'AGN'), 10, 33);
    const rSubText = Number.isFinite(s.r_sub_pc)
      ? s.r_sub_pc < 0.1
        ? s.r_sub_pc.toFixed(3)
        : s.r_sub_pc.toFixed(2)
      : '--';
    drawMathText(
      ctx,
      `R_{sub} = ${rSubText} pc`,
      10,
      h - 10,
      { align: 'left', size: 10, color: th.muted, family: UI_MONO },
    );
    if (tx < w - 55) {
      ctx.fillStyle = th.muted;
      ctx.font = `9.5px ${UI_SANS}`;
      ctx.fillText('Torus', w - 44, cy + 3);
      ctx.fillStyle = th.gold;
      ctx.fillText('LOS', Math.min(w - 30, ox + 5), Math.max(14, oy + 3));
    }
  }

  // -------------------------------------------------------------------------
  // Tab 2 Canvases: DRW + Line Echo, Transfer Function + ICCF, Bentz+13
  // -------------------------------------------------------------------------

  private drawReverbLightCurves(): void {
    const prep = prepCanvas(this.lcCanvas);
    if (!prep || !this.reverbData) return;
    const { ctx, w, h } = prep;
    const r = this.reverbData;
    const th = getPlotTheme();

    ctx.fillStyle = th.bg;
    ctx.fillRect(0, 0, w, h);

    const padL = 52;
    const padR = 16;
    const padT = 18;
    const padB = 34;
    const pw = Math.max(80, w - padL - padR);
    const ph = Math.max(60, h - padT - padB);

    const rawTMax = r.model_time_days[r.model_time_days.length - 1];
    const tMax = Number.isFinite(rawTMax) && rawTMax > 0 ? rawTMax : 200;
    // Vertically offset continuum (+0.45) and line (-0.45) around normalized flux = 1.0
    const offsetC = 0.42;
    const offsetL = -0.42;
    const yMin = 0.10;
    const yMax = 1.95;

    const xOfT = (t: number) => padL + (t / tMax) * pw;
    const yOfF = (f: number) => padT + ((yMax - f) / (yMax - yMin)) * ph;

    // Grid
    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    for (let k = 0; k <= 4; k++) {
      const t = (k / 4) * tMax;
      const px = xOfT(t);
      ctx.beginPath();
      ctx.moveTo(px, padT);
      ctx.lineTo(px, padT + ph);
      ctx.stroke();
      ctx.fillStyle = th.muted;
      ctx.font = `10px ${UI_MONO}`;
      ctx.textAlign = 'center';
      ctx.fillText(`${Math.round(t)} d`, px, padT + ph + 14);
    }

    // Smooth model curves
    ctx.strokeStyle = th.blue;
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    let cStarted = false;
    r.model_time_days.forEach((t, i) => {
      const f = r.model_continuum[i];
      if (!Number.isFinite(t) || !Number.isFinite(f)) {
        cStarted = false;
        return;
      }
      const px = xOfT(t);
      const py = yOfF(f + offsetC);
      if (!cStarted) {
        ctx.moveTo(px, py);
        cStarted = true;
      } else {
        ctx.lineTo(px, py);
      }
    });
    ctx.stroke();

    ctx.strokeStyle = th.amber;
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    let lStarted = false;
    r.model_time_days.forEach((t, i) => {
      const f = r.model_line[i];
      if (!Number.isFinite(t) || !Number.isFinite(f)) {
        lStarted = false;
        return;
      }
      const px = xOfT(t);
      const py = yOfF(f + offsetL);
      if (!lStarted) {
        ctx.moveTo(px, py);
        lStarted = true;
      } else {
        ctx.lineTo(px, py);
      }
    });
    ctx.stroke();

    // Observed cadence points (subsampled slightly if very dense for crispness)
    const step = Math.max(1, Math.floor(r.time_days.length / 80));
    for (let i = 0; i < r.time_days.length; i += step) {
      const t = r.time_days[i];
      const fc = r.continuum_flux[i];
      const fl = r.line_flux[i];
      if (!Number.isFinite(t)) continue;
      const px = xOfT(t);
      if (Number.isFinite(fc)) {
        ctx.fillStyle = th.blue;
        ctx.beginPath();
        ctx.arc(px, yOfF(fc + offsetC), 2.1, 0, Math.PI * 2);
        ctx.fill();
      }
      if (Number.isFinite(fl)) {
        ctx.fillStyle = th.amber;
        ctx.beginPath();
        ctx.arc(px, yOfF(fl + offsetL), 2.1, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    ctx.strokeStyle = th.axis;
    ctx.lineWidth = 1;
    ctx.strokeRect(padL, padT, pw, ph);

    // Inline labels
    drawMathText(ctx, 'Continuum L_{5100} (DRW, offset +0.42)', padL + 8, padT + 14, {
      align: 'left',
      size: 10,
      weight: 600,
      color: th.blue,
    });
    ctx.fillStyle = th.amber;
    ctx.font = `600 10px ${UI_SANS}`;
    ctx.textAlign = 'left';
    ctx.fillText(`${r.line_species} Echo (convolved, offset −0.42)`, padL + 8, padT + ph - 8);

    drawMathText(ctx, 'Monitoring Time t [rest days]', padL + pw * 0.5, h - 6, {
      align: 'center',
      size: 10.5,
      color: th.text,
    });

    if (this.reverbReadoutEl) {
      this.reverbReadoutEl.innerHTML = formatMathHtml(
        `$\\tau_{\\rm true}$=${safeFixed(r.tau_true_days, 1)} d\u2003$\\tau_{\\rm cent}$=${safeFixed(r.tau_cent_days, 1)} $\\pm$ ${safeFixed(r.tau_cent_err_days, 1)} d\u2003$r_{\\max}$=${safeFixed(r.r_max_iccf, 3)}`,
      );
    }
  }

  private drawReverbIccf(): void {
    const prep = prepCanvas(this.iccfCanvas);
    if (!prep || !this.reverbData) return;
    const { ctx, w, h } = prep;
    const r = this.reverbData;
    const th = getPlotTheme();

    ctx.fillStyle = th.bg;
    ctx.fillRect(0, 0, w, h);

    const padL = 52;
    const padR = 16;
    const padT = 18;
    const padB = 34;
    const pw = Math.max(80, w - padL - padR);
    const ph = Math.max(60, h - padT - padB);

    const rawLagMin = r.iccf[0]?.lag_days;
    const rawLagMax = r.iccf[r.iccf.length - 1]?.lag_days;
    const lagMin = typeof rawLagMin === 'number' && Number.isFinite(rawLagMin) ? rawLagMin : -10;
    const lagMax =
      typeof rawLagMax === 'number' && Number.isFinite(rawLagMax) && rawLagMax > lagMin
        ? rawLagMax
        : lagMin + 70;
    const yMin = -0.25;
    const yMax = 1.08;

    const xOfLag = (lag: number) => padL + ((lag - lagMin) / Math.max(1e-6, lagMax - lagMin)) * pw;
    const yOfR = (rv: number) => padT + ((yMax - rv) / (yMax - yMin)) * ph;

    // Grid
    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    for (const rv of [0.0, 0.4, 0.8, 1.0]) {
      const py = yOfR(rv);
      ctx.beginPath();
      ctx.moveTo(padL, py);
      ctx.lineTo(padL + pw, py);
      ctx.stroke();
      ctx.fillStyle = th.muted;
      ctx.font = `10px ${UI_MONO}`;
      ctx.textAlign = 'right';
      ctx.fillText(rv.toFixed(1), padL - 6, py + 3);
    }
    for (let k = 0; k <= 5; k++) {
      const lag = lagMin + (k / 5) * (lagMax - lagMin);
      const px = xOfLag(lag);
      ctx.beginPath();
      ctx.moveTo(px, padT);
      ctx.lineTo(px, padT + ph);
      ctx.stroke();
      ctx.fillStyle = th.muted;
      ctx.font = `10px ${UI_MONO}`;
      ctx.textAlign = 'center';
      ctx.fillText(`${lag.toFixed(0)}`, px, padT + ph + 14);
    }

    // Transfer function Psi(tau) normalized to height 0.72
    const maxPsi = safeMax(
      r.transfer_fn.map((p) => p.psi),
      1e-9,
    );
    ctx.save();
    ctx.beginPath();
    ctx.rect(padL, padT, pw, ph);
    ctx.clip();
    ctx.fillStyle = th.isLight ? 'rgba(4, 120, 87, 0.16)' : 'rgba(52, 211, 153, 0.18)';
    ctx.strokeStyle = th.emerald;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    const y0 = yOfR(0);
    let psiStarted = false;
    let lastPsiTau: number | null = null;
    r.transfer_fn.forEach((p) => {
      if (!Number.isFinite(p.tau_days) || !Number.isFinite(p.psi)) return;
      const px = xOfLag(p.tau_days);
      const py = yOfR((p.psi / maxPsi) * 0.72);
      if (!psiStarted) {
        ctx.moveTo(px, y0);
        ctx.lineTo(px, py);
        psiStarted = true;
      } else {
        ctx.lineTo(px, py);
      }
      lastPsiTau = p.tau_days;
    });
    if (lastPsiTau !== null) {
      ctx.lineTo(xOfLag(lastPsiTau), y0);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }

    // Recovered centroid +/- 1 sigma shaded band
    if (Number.isFinite(r.tau_cent_days) && Number.isFinite(r.tau_cent_err_days)) {
      const xLo = xOfLag(r.tau_cent_days - r.tau_cent_err_days);
      const xHi = xOfLag(r.tau_cent_days + r.tau_cent_err_days);
      ctx.fillStyle = th.isLight ? 'rgba(180, 83, 9, 0.16)' : 'rgba(251, 191, 36, 0.18)';
      ctx.fillRect(xLo, padT, Math.max(2, xHi - xLo), ph);
    }

    // 0.8 * r_max threshold horizontal dashed line
    if (Number.isFinite(r.r_max_iccf)) {
      const yThresh = yOfR(0.8 * r.r_max_iccf);
      ctx.strokeStyle = th.muted;
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.moveTo(padL, yThresh);
      ctx.lineTo(padL + pw, yThresh);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // ICCF(tau) curve
    ctx.strokeStyle = th.cyan;
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    let iccfStarted = false;
    r.iccf.forEach((p) => {
      if (!Number.isFinite(p.lag_days) || !Number.isFinite(p.r_iccf)) {
        iccfStarted = false;
        return;
      }
      const px = xOfLag(p.lag_days);
      const py = yOfR(p.r_iccf);
      if (!iccfStarted) {
        ctx.moveTo(px, py);
        iccfStarted = true;
      } else {
        ctx.lineTo(px, py);
      }
    });
    ctx.stroke();

    // Vertical lines: injected tau_true (dashed coral) & recovered tau_cent (solid gold)
    if (Number.isFinite(r.tau_true_days)) {
      const xTrue = xOfLag(r.tau_true_days);
      ctx.strokeStyle = th.coral;
      ctx.lineWidth = 1.6;
      ctx.setLineDash([5, 3]);
      ctx.beginPath();
      ctx.moveTo(xTrue, padT);
      ctx.lineTo(xTrue, padT + ph);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    if (Number.isFinite(r.tau_cent_days)) {
      const xCent = xOfLag(r.tau_cent_days);
      ctx.strokeStyle = th.gold;
      ctx.lineWidth = 2.0;
      ctx.beginPath();
      ctx.moveTo(xCent, padT);
      ctx.lineTo(xCent, padT + ph);
      ctx.stroke();
    }
    ctx.restore();

    ctx.strokeStyle = th.axis;
    ctx.lineWidth = 1;
    ctx.strokeRect(padL, padT, pw, ph);

    // Legend top-right
    drawMathText(ctx, `ICCF(τ)\u2003r_{max} = ${safeFixed(r.r_max_iccf, 2)}`, padL + pw - 8, padT + 14, {
      align: 'right',
      size: 9.5,
      weight: 600,
      color: th.cyan,
    });
    drawMathText(ctx, `Ψ(τ): ${String(r.geometry_label ?? '')}`, padL + pw - 8, padT + 27, {
      align: 'right',
      size: 9.5,
      weight: 600,
      color: th.emerald,
    });
    drawMathText(
      ctx,
      `τ_{cent} = ${safeFixed(r.tau_cent_days, 1)} d (true ${safeFixed(r.tau_true_days, 1)} d)`,
      padL + pw - 8,
      padT + 40,
      { align: 'right', size: 9.5, weight: 600, color: th.gold },
    );

    drawMathText(ctx, 'Time Lag τ [days]', padL + pw * 0.5, h - 6, {
      align: 'center',
      size: 10.5,
      color: th.text,
    });
  }

  private drawBentzRelation(): void {
    const prep = prepCanvas(this.bentzCanvas);
    if (!prep || !this.reverbData) return;
    const { ctx, w, h } = prep;
    const r = this.reverbData;
    const th = getPlotTheme();

    ctx.fillStyle = th.bg;
    ctx.fillRect(0, 0, w, h);

    const padL = 54;
    const padR = 16;
    const padT = 22;
    const padB = 42;
    const pw = Math.max(80, w - padL - padR);
    const ph = Math.max(80, h - padT - padB);

    const xMin = 41.4;
    const xMax = 46.5;
    const yMin = 0.0; // log10(R_BLR / days) = 0 -> 1 day
    const yMax = 2.7; // 500 days

    const xOfL = (ll: number) => padL + ((ll - xMin) / (xMax - xMin)) * pw;
    const yOfR = (lr: number) => padT + ((yMax - lr) / (yMax - yMin)) * ph;

    // Grid
    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    for (let x = 42; x <= 46; x++) {
      const px = xOfL(x);
      ctx.beginPath();
      ctx.moveTo(px, padT);
      ctx.lineTo(px, padT + ph);
      ctx.stroke();
      ctx.fillStyle = th.muted;
      ctx.font = `10px ${UI_MONO}`;
      ctx.textAlign = 'center';
      ctx.fillText(x.toFixed(0), px, padT + ph + 15);
    }
    for (const yr of [0.0, 0.5, 1.0, 1.5, 2.0, 2.5]) {
      const py = yOfR(yr);
      ctx.beginPath();
      ctx.moveTo(padL, py);
      ctx.lineTo(padL + pw, py);
      ctx.stroke();
      ctx.fillStyle = th.muted;
      ctx.font = `10px ${UI_MONO}`;
      ctx.textAlign = 'right';
      ctx.fillText(yr.toFixed(1), padL - 6, py + 3);
    }

    // Bentz+13 +/- 0.19 dex scatter ribbon
    ctx.save();
    ctx.beginPath();
    ctx.rect(padL, padT, pw, ph);
    ctx.clip();
    const validBentz: Array<{ ll: number; logR: number }> = [];
    for (let i = 0; i < r.bentz_curve_log_l5100.length; i++) {
      const ll = r.bentz_curve_log_l5100[i];
      const rd = r.bentz_curve_r_days[i];
      if (!Number.isFinite(ll) || !Number.isFinite(rd) || rd <= 0) continue;
      validBentz.push({ ll, logR: Math.log10(rd) });
    }
    if (validBentz.length > 0) {
      ctx.fillStyle = th.isLight ? 'rgba(29, 78, 216, 0.12)' : 'rgba(96, 165, 250, 0.15)';
      ctx.beginPath();
      validBentz.forEach((pt, i) => {
        const px = xOfL(pt.ll);
        const py = yOfR(pt.logR + 0.19);
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      for (let i = validBentz.length - 1; i >= 0; i--) {
        ctx.lineTo(xOfL(validBentz[i].ll), yOfR(validBentz[i].logR - 0.19));
      }
      ctx.closePath();
      ctx.fill();

      // Bentz+13 line
      ctx.strokeStyle = th.blue;
      ctx.lineWidth = 2.0;
      ctx.beginPath();
      validBentz.forEach((pt, i) => {
        const px = xOfL(pt.ll);
        const py = yOfR(pt.logR);
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.stroke();
    }

    // Curated RM anchors
    for (const a of r.rm_anchors) {
      if (!Number.isFinite(a.log_l5100) || !Number.isFinite(a.r_blr_days) || a.r_blr_days <= 0) {
        continue;
      }
      const px = xOfL(a.log_l5100);
      const py = yOfR(Math.log10(a.r_blr_days));
      ctx.fillStyle = th.emerald;
      ctx.strokeStyle = th.bg;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.arc(px, py, 4.0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = th.muted;
      ctx.font = `500 9.5px ${UI_SANS}`;
      ctx.textAlign = a.log_l5100 > 45.2 ? 'right' : 'left';
      ctx.fillText(String(a.name ?? ''), px + (a.log_l5100 > 45.2 ? -7 : 7), py + 3);
    }

    // Active simulated AGN recovered lag marker (diamond)
    if (Number.isFinite(r.log_l5100) && Number.isFinite(r.tau_cent_days)) {
      const sx = xOfL(r.log_l5100);
      const sy = yOfR(Math.log10(Math.max(0.5, r.tau_cent_days)));
      ctx.fillStyle = th.gold;
      ctx.strokeStyle = th.bg;
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.moveTo(sx, sy - 7);
      ctx.lineTo(sx + 7, sy);
      ctx.lineTo(sx, sy + 7);
      ctx.lineTo(sx - 7, sy);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }
    ctx.restore();

    ctx.strokeStyle = th.axis;
    ctx.lineWidth = 1;
    ctx.strokeRect(padL, padT, pw, ph);

    // Virial mass callout card inside bottom-right
    const cardW = Math.min(200, pw - 16);
    const cardH = 56;
    const cx0 = padL + pw - cardW - 8;
    const cy0 = padT + ph - cardH - 8;
    ctx.fillStyle = th.isLight ? 'rgba(255,255,255,0.92)' : 'rgba(12,16,24,0.88)';
    ctx.strokeStyle = th.grid;
    ctx.fillRect(cx0, cy0, cardW, cardH);
    ctx.strokeRect(cx0, cy0, cardW, cardH);
    ctx.fillStyle = th.gold;
    ctx.font = `600 10px ${UI_SANS}`;
    ctx.textAlign = 'left';
    ctx.fillText('Virial Mass Recovery', cx0 + 8, cy0 + 15);
    drawMathText(
      ctx,
      `log M_{vir} = ${safeFixed(r.log_m_bh_virial, 2)} (true ${safeFixed(r.log_m_bh_true, 2)})`,
      cx0 + 8,
      cy0 + 31,
      { align: 'left', size: 10, color: th.text, family: UI_MONO },
    );
    ctx.fillStyle = th.muted;
    ctx.font = `10px ${UI_MONO}`;
    ctx.textAlign = 'left';
    const fwhmText = Number.isFinite(r.fwhm_kms) ? String(Math.round(r.fwhm_kms)) : '--';
    ctx.fillText(`FWHM = ${fwhmText} km s⁻¹\u2003f = ${safeFixed(r.virial_factor_f, 2)}`, cx0 + 8, cy0 + 46);

    drawMathText(ctx, 'log_10(L_{5100} [erg s^-1])', padL + pw * 0.5, h - 8, {
      align: 'center',
      size: 11,
      color: th.text,
    });
    ctx.save();
    ctx.translate(15, padT + ph * 0.5);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'log_10(R_{BLR} [lt-days])', 0, 0, {
      align: 'center',
      size: 11,
      color: th.text,
    });
    ctx.restore();
  }

  // -------------------------------------------------------------------------
  // Tab 3 Canvases: M_BH - sigma_* and M_BH - M_* (with JWST Overmassive BHs)
  // -------------------------------------------------------------------------

  private drawMSigma(): void {
    const prep = prepCanvas(this.mSigmaCanvas);
    if (!prep || !this.scalingData || !this.benchmarks) return;
    const { ctx, w, h } = prep;
    const sc = this.scalingData;
    const th = getPlotTheme();

    ctx.fillStyle = th.bg;
    ctx.fillRect(0, 0, w, h);

    const padL = 56;
    const padR = 16;
    const padT = 22;
    const padB = 42;
    const pw = Math.max(80, w - padL - padR);
    const ph = Math.max(80, h - padT - padB);

    const xMin = 1.72; // log10(52 km/s)
    const xMax = 2.62; // log10(417 km/s)
    const yMin = 5.5;
    const yMax = 11.0;

    const xOfSig = (sig: number) =>
      padL + ((Math.log10(Math.max(20, sig)) - xMin) / (xMax - xMin)) * pw;
    const yOfM = (lm: number) => padT + ((yMax - lm) / (yMax - yMin)) * ph;

    // Grid
    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    for (const sig of [60, 100, 150, 200, 300, 400]) {
      const px = xOfSig(sig);
      ctx.beginPath();
      ctx.moveTo(px, padT);
      ctx.lineTo(px, padT + ph);
      ctx.stroke();
      ctx.fillStyle = th.muted;
      ctx.font = `10px ${UI_MONO}`;
      ctx.textAlign = 'center';
      ctx.fillText(String(sig), px, padT + ph + 15);
    }
    for (let y = 6; y <= 10; y++) {
      const py = yOfM(y);
      ctx.beginPath();
      ctx.moveTo(padL, py);
      ctx.lineTo(padL + pw, py);
      ctx.stroke();
      ctx.fillStyle = th.muted;
      ctx.font = `10px ${UI_MONO}`;
      ctx.textAlign = 'right';
      ctx.fillText(String(y), padL - 7, py + 3.5);
    }

    ctx.save();
    ctx.beginPath();
    ctx.rect(padL, padT, pw, ph);
    ctx.clip();

    // KH13 +/- 0.29 dex band
    ctx.fillStyle = th.isLight ? 'rgba(29, 78, 216, 0.11)' : 'rgba(96, 165, 250, 0.14)';
    ctx.beginPath();
    sc.kh13_m_sigma_track.forEach((p, i) => {
      const px = xOfSig(p.x);
      const py = yOfM(p.y_hi);
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    for (let i = sc.kh13_m_sigma_track.length - 1; i >= 0; i--) {
      ctx.lineTo(xOfSig(sc.kh13_m_sigma_track[i].x), yOfM(sc.kh13_m_sigma_track[i].y_lo));
    }
    ctx.closePath();
    ctx.fill();

    ctx.strokeStyle = th.blue;
    ctx.lineWidth = 2.0;
    ctx.beginPath();
    sc.kh13_m_sigma_track.forEach((p, i) => {
      const px = xOfSig(p.x);
      const py = yOfM(p.y);
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.stroke();

    // Benchmark objects
    const labelWhitelist = new Set([
      'eht_m87',
      'eht_sgra',
      'gravity_3c273',
      'rm_ngc5548',
      'jwst_uhz1',
      'jwst_gnz11',
      'kh13_holm15a',
    ]);
    for (const obj of this.benchmarks.objects) {
      if (!Number.isFinite(obj.sigma_star_kms) || !Number.isFinite(obj.log_m_bh)) continue;
      const px = xOfSig(obj.sigma_star_kms);
      const py = yOfM(obj.log_m_bh);
      const color =
        obj.category === 'jwst_highz'
          ? th.coral
          : obj.category === 'eht_gravity'
            ? th.violet
            : obj.category === 'rm_local'
              ? th.emerald
              : th.cyan;
      ctx.fillStyle = color;
      ctx.strokeStyle = th.bg;
      ctx.lineWidth = 1.3;
      ctx.beginPath();
      ctx.arc(px, py, obj.category === 'eht_gravity' ? 5.0 : 4.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      if (labelWhitelist.has(obj.id)) {
        ctx.fillStyle = th.text;
        ctx.font = `500 9.5px ${UI_SANS}`;
        const alignRight = obj.sigma_star_kms > 270;
        ctx.textAlign = alignRight ? 'right' : 'left';
        ctx.fillText(obj.name.replace(' (EHT)', '').replace(' (GRAVITY)', ''), px + (alignRight ? -7 : 7), py + 3);
      }
    }

    // Active model diamond
    if (Number.isFinite(sc.sigma_star_kms) && Number.isFinite(sc.log_m_bh)) {
      const ax = xOfSig(sc.sigma_star_kms);
      const ay = yOfM(sc.log_m_bh);
      ctx.fillStyle = th.gold;
      ctx.strokeStyle = th.bg;
      ctx.lineWidth = 2.0;
      ctx.beginPath();
      ctx.moveTo(ax, ay - 7.5);
      ctx.lineTo(ax + 7.5, ay);
      ctx.lineTo(ax, ay + 7.5);
      ctx.lineTo(ax - 7.5, ay);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }
    ctx.restore();

    ctx.strokeStyle = th.axis;
    ctx.lineWidth = 1;
    ctx.strokeRect(padL, padT, pw, ph);

    if (this.scalingReadoutEl) {
      this.scalingReadoutEl.textContent = `dM_sigma=${fmtSigned(sc.delta_m_sigma_dex)} dex\u2003dM_M*=${fmtSigned(sc.delta_m_mstar_reines_dex)} dex`;
    }

    drawMathText(ctx, 'Host Velocity Dispersion σ_* [km s^-1]', padL + pw * 0.5, h - 8, {
      align: 'center',
      size: 11,
      color: th.text,
    });
    ctx.save();
    ctx.translate(15, padT + ph * 0.5);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'log_10(M_{BH} / M_⊙)', 0, 0, {
      align: 'center',
      size: 11,
      color: th.text,
    });
    ctx.restore();
  }

  private drawMMStar(): void {
    const prep = prepCanvas(this.mStarCanvas);
    if (!prep || !this.scalingData || !this.benchmarks) return;
    const { ctx, w, h } = prep;
    const sc = this.scalingData;
    const th = getPlotTheme();

    ctx.fillStyle = th.bg;
    ctx.fillRect(0, 0, w, h);

    const padL = 56;
    const padR = 16;
    const padT = 22;
    const padB = 42;
    const pw = Math.max(80, w - padL - padR);
    const ph = Math.max(80, h - padT - padB);

    const xMin = 7.9;
    const xMax = 12.35;
    const yMin = 5.5;
    const yMax = 11.0;

    const xOfMs = (lm: number) => padL + ((lm - xMin) / (xMax - xMin)) * pw;
    const yOfMb = (lm: number) => padT + ((yMax - lm) / (yMax - yMin)) * ph;

    // Grid
    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    for (let x = 8; x <= 12; x++) {
      const px = xOfMs(x);
      ctx.beginPath();
      ctx.moveTo(px, padT);
      ctx.lineTo(px, padT + ph);
      ctx.stroke();
      ctx.fillStyle = th.muted;
      ctx.font = `10px ${UI_MONO}`;
      ctx.textAlign = 'center';
      ctx.fillText(String(x), px, padT + ph + 15);
    }
    for (let y = 6; y <= 10; y++) {
      const py = yOfMb(y);
      ctx.beginPath();
      ctx.moveTo(padL, py);
      ctx.lineTo(padL + pw, py);
      ctx.stroke();
      ctx.fillStyle = th.muted;
      ctx.font = `10px ${UI_MONO}`;
      ctx.textAlign = 'right';
      ctx.fillText(String(y), padL - 7, py + 3.5);
    }

    ctx.save();
    ctx.beginPath();
    ctx.rect(padL, padT, pw, ph);
    ctx.clip();

    // JWST High-z Overmassive band (coral)
    ctx.fillStyle = th.isLight ? 'rgba(190, 18, 60, 0.10)' : 'rgba(251, 113, 133, 0.14)';
    ctx.beginPath();
    sc.jwst_highz_m_mstar_track.forEach((p, i) => {
      const px = xOfMs(p.x);
      const py = yOfMb(p.y_hi);
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    for (let i = sc.jwst_highz_m_mstar_track.length - 1; i >= 0; i--) {
      ctx.lineTo(xOfMs(sc.jwst_highz_m_mstar_track[i].x), yOfMb(sc.jwst_highz_m_mstar_track[i].y_lo));
    }
    ctx.closePath();
    ctx.fill();

    // Reines & Volonteri (2015) local AGN band (emerald)
    ctx.fillStyle = th.isLight ? 'rgba(4, 120, 87, 0.10)' : 'rgba(52, 211, 153, 0.13)';
    ctx.beginPath();
    sc.reines15_m_mstar_track.forEach((p, i) => {
      const px = xOfMs(p.x);
      const py = yOfMb(p.y_hi);
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    for (let i = sc.reines15_m_mstar_track.length - 1; i >= 0; i--) {
      ctx.lineTo(xOfMs(sc.reines15_m_mstar_track[i].x), yOfMb(sc.reines15_m_mstar_track[i].y_lo));
    }
    ctx.closePath();
    ctx.fill();

    // Lines: JWST Pacucci+23, KH13 Bulges, Reines+15 Local
    const strokeTrack = (track: ScalingTrackPoint[], col: string, dash: number[] = []) => {
      ctx.save();
      ctx.strokeStyle = col;
      ctx.lineWidth = 1.9;
      ctx.setLineDash(dash);
      ctx.beginPath();
      track.forEach((p, i) => {
        const px = xOfMs(p.x);
        const py = yOfMb(p.y);
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.stroke();
      ctx.restore();
    };
    strokeTrack(sc.jwst_highz_m_mstar_track, th.coral, [5, 3]);
    strokeTrack(sc.kh13_m_bulge_track, th.blue, []);
    strokeTrack(sc.reines15_m_mstar_track, th.emerald, [3, 3]);

    // Objects
    const labeled = new Set([
      'jwst_uhz1',
      'jwst_gnz11',
      'jwst_ceers1019',
      'jwst_lrd_a2744',
      'eht_m87',
      'eht_sgra',
      'gravity_3c273',
    ]);
    for (const obj of this.benchmarks.objects) {
      if (!Number.isFinite(obj.log_m_star) || !Number.isFinite(obj.log_m_bh)) continue;
      const px = xOfMs(obj.log_m_star);
      const py = yOfMb(obj.log_m_bh);
      const col =
        obj.category === 'jwst_highz'
          ? th.coral
          : obj.category === 'eht_gravity'
            ? th.violet
            : obj.category === 'rm_local'
              ? th.emerald
              : th.cyan;
      ctx.fillStyle = col;
      ctx.strokeStyle = th.bg;
      ctx.lineWidth = 1.3;
      ctx.beginPath();
      ctx.arc(px, py, obj.category === 'jwst_highz' ? 4.8 : 4.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      if (labeled.has(obj.id)) {
        ctx.fillStyle = th.text;
        ctx.font = `500 9.5px ${UI_SANS}`;
        const alignRight = obj.log_m_star > 11.4;
        ctx.textAlign = alignRight ? 'right' : 'left';
        const shortName = obj.name.split(' (')[0];
        ctx.fillText(shortName, px + (alignRight ? -7 : 7), py + (obj.id === 'jwst_ceers1019' ? 11 : -4));
      }
    }

    // Active target diamond
    if (Number.isFinite(sc.log_m_star) && Number.isFinite(sc.log_m_bh)) {
      const ax = xOfMs(sc.log_m_star);
      const ay = yOfMb(sc.log_m_bh);
      ctx.fillStyle = th.gold;
      ctx.strokeStyle = th.bg;
      ctx.lineWidth = 2.0;
      ctx.beginPath();
      ctx.moveTo(ax, ay - 7.5);
      ctx.lineTo(ax + 7.5, ay);
      ctx.lineTo(ax, ay + 7.5);
      ctx.lineTo(ax - 7.5, ay);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }
    ctx.restore();

    ctx.strokeStyle = th.axis;
    ctx.lineWidth = 1;
    ctx.strokeRect(padL, padT, pw, ph);

    // Legend top-left
    const lx = padL + 8;
    const ly = padT + 8;
    ctx.fillStyle = th.isLight ? 'rgba(255,255,255,0.90)' : 'rgba(12,16,24,0.84)';
    ctx.strokeStyle = th.grid;
    ctx.fillRect(lx, ly, 168, 56);
    ctx.strokeRect(lx, ly, 168, 56);
    const items: Array<[string, string]> = [
      ['JWST High-z / LRDs (Pacucci+23)', th.coral],
      ['Local Bulges (KH13)', th.blue],
      ['Local AGN (Reines+15)', th.emerald],
    ];
    items.forEach(([txt, col], idx) => {
      ctx.fillStyle = col;
      ctx.fillRect(lx + 7, ly + 11 + idx * 15, 12, 2.5);
      ctx.fillStyle = th.text;
      ctx.font = `500 9.5px ${UI_SANS}`;
      ctx.textAlign = 'left';
      ctx.fillText(txt, lx + 24, ly + 15 + idx * 15);
    });

    drawMathText(ctx, 'Host Stellar Mass log_10(M_* / M_⊙)', padL + pw * 0.5, h - 8, {
      align: 'center',
      size: 11,
      color: th.text,
    });
    ctx.save();
    ctx.translate(15, padT + ph * 0.5);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'log_10(M_{BH} / M_⊙)', 0, 0, {
      align: 'center',
      size: 11,
      color: th.text,
    });
    ctx.restore();
  }

  // -------------------------------------------------------------------------
  // Tab 4 Canvases: Kinetic-Jet vs Cooling Balance & E_AGN / E_bind Quenching
  // -------------------------------------------------------------------------

  private drawFeedbackPower(): void {
    const prep = prepCanvas(this.powerCanvas);
    if (!prep || !this.scalingData) return;
    const { ctx, w, h } = prep;
    const sc = this.scalingData;
    const th = getPlotTheme();

    ctx.fillStyle = th.bg;
    ctx.fillRect(0, 0, w, h);

    const padL = 58;
    const padR = 16;
    const padT = 22;
    const padB = 42;
    const pw = Math.max(80, w - padL - padR);
    const ph = Math.max(80, h - padT - padB);

    const xMin = 6.0;
    const xMax = 10.2;
    const yMin = 39.5;
    const yMax = 46.5;

    const xOfM = (lm: number) => padL + ((lm - xMin) / (xMax - xMin)) * pw;
    const yOfP = (lp: number) => padT + ((yMax - lp) / (yMax - yMin)) * ph;

    // Grid
    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    for (let x = 6; x <= 10; x++) {
      const px = xOfM(x);
      ctx.beginPath();
      ctx.moveTo(px, padT);
      ctx.lineTo(px, padT + ph);
      ctx.stroke();
      ctx.fillStyle = th.muted;
      ctx.font = `10px ${UI_MONO}`;
      ctx.textAlign = 'center';
      ctx.fillText(String(x), px, padT + ph + 15);
    }
    for (let y = 40; y <= 46; y++) {
      const py = yOfP(y);
      ctx.beginPath();
      ctx.moveTo(padL, py);
      ctx.lineTo(padL + pw, py);
      ctx.stroke();
      ctx.fillStyle = th.muted;
      ctx.font = `10px ${UI_MONO}`;
      ctx.textAlign = 'right';
      ctx.fillText(String(y), padL - 7, py + 3.5);
    }

    ctx.save();
    ctx.beginPath();
    ctx.rect(padL, padT, pw, ph);
    ctx.clip();

    // Weinberger+17 Kinetic-Mode onset zone (M_BH > 10^8 Msun)
    const xKin = xOfM(8.0);
    ctx.fillStyle = th.isLight ? 'rgba(109, 40, 217, 0.06)' : 'rgba(192, 132, 252, 0.08)';
    ctx.fillRect(xKin, padT, padL + pw - xKin, ph);
    ctx.strokeStyle = th.violet;
    ctx.lineWidth = 1.2;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(xKin, padT);
    ctx.lineTo(xKin, padT + ph);
    ctx.stroke();
    ctx.setLineDash([]);

    const strokeSeq = (getY: (p: FeedbackRegimePoint) => number, col: string, dash: number[] = []) => {
      ctx.save();
      ctx.strokeStyle = col;
      ctx.lineWidth = 2.0;
      ctx.setLineDash(dash);
      ctx.beginPath();
      let started = false;
      sc.feedback_track.forEach((pt) => {
        const yVal = getY(pt);
        if (!Number.isFinite(pt.log_m_bh) || !Number.isFinite(yVal)) {
          started = false;
          return;
        }
        const px = xOfM(pt.log_m_bh);
        const py = yOfP(Math.log10(Math.max(1e38, yVal)));
        if (!started) {
          ctx.moveTo(px, py);
          started = true;
        } else {
          ctx.lineTo(px, py);
        }
      });
      ctx.stroke();
      ctx.restore();
    };

    strokeSeq((p) => p.p_jet_erg_s, th.coral, []);
    strokeSeq((p) => p.l_cool_erg_s, th.cyan, [5, 3]);
    strokeSeq((p) => p.p_rad_erg_s, th.blue, [2, 3]);

    // Active P_jet and L_cool markers
    if (
      Number.isFinite(sc.log_m_bh) &&
      Number.isFinite(sc.p_jet_erg_s) &&
      Number.isFinite(sc.l_cool_erg_s)
    ) {
      const ax = xOfM(sc.log_m_bh);
      const pyJet = yOfP(Math.log10(Math.max(1e38, sc.p_jet_erg_s)));
      const pyCool = yOfP(Math.log10(Math.max(1e38, sc.l_cool_erg_s)));

      ctx.strokeStyle = th.gold;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(ax, pyJet);
      ctx.lineTo(ax, pyCool);
      ctx.stroke();

      ctx.fillStyle = th.coral;
      ctx.strokeStyle = th.bg;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(ax, pyJet, 5.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = th.cyan;
      ctx.beginPath();
      ctx.rect(ax - 4.5, pyCool - 4.5, 9, 9);
      ctx.fill();
      ctx.stroke();
    }
    ctx.restore();

    ctx.strokeStyle = th.axis;
    ctx.lineWidth = 1;
    ctx.strokeRect(padL, padT, pw, ph);

    // Legend
    const lx = padL + 8;
    const ly = padT + 8;
    ctx.fillStyle = th.isLight ? 'rgba(255,255,255,0.90)' : 'rgba(12,16,24,0.84)';
    ctx.strokeStyle = th.grid;
    ctx.fillRect(lx, ly, 165, 56);
    ctx.strokeRect(lx, ly, 165, 56);
    const items: Array<[string, string]> = [
      ['Kinetic Jet P_jet (BZ spin)', th.coral],
      ['Core Cooling L_cool', th.cyan],
      ['Radiative Thermal P_rad', th.blue],
    ];
    items.forEach(([txt, col], idx) => {
      ctx.fillStyle = col;
      ctx.fillRect(lx + 7, ly + 11 + idx * 15, 12, 2.5);
      ctx.fillStyle = th.text;
      ctx.font = `500 9.5px ${UI_SANS}`;
      ctx.textAlign = 'left';
      ctx.fillText(txt, lx + 24, ly + 15 + idx * 15);
    });

    if (this.feedbackReadoutEl) {
      this.feedbackReadoutEl.textContent = `Mdot_Bondi=${fmtSci(sc.mdot_bondi_msun_yr, 2)} Msun/yr\u2003R_Bondi=${safeFixed(sc.r_bondi_pc, 1)} pc\u2003${String(sc.cooling_balance_status ?? '')}`;
    }

    drawMathText(ctx, 'log_10(M_{BH} / M_⊙)', padL + pw * 0.5, h - 8, {
      align: 'center',
      size: 11,
      color: th.text,
    });
    ctx.save();
    ctx.translate(15, padT + ph * 0.5);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'log_10(Power [erg s^-1])', 0, 0, {
      align: 'center',
      size: 11,
      color: th.text,
    });
    ctx.restore();
  }

  private drawQuenchingBalance(): void {
    const prep = prepCanvas(this.quenchCanvas);
    if (!prep || !this.scalingData) return;
    const { ctx, w, h } = prep;
    const sc = this.scalingData;
    const th = getPlotTheme();

    ctx.fillStyle = th.bg;
    ctx.fillRect(0, 0, w, h);

    const padL = 58;
    const padR = 16;
    const padT = 22;
    const padB = 42;
    const pw = Math.max(80, w - padL - padR);
    const ph = Math.max(80, h - padT - padB);

    const xMin = 8.8;
    const xMax = 12.25;
    const yMin = -2.2; // log10(E_AGN / E_bind)
    const yMax = 2.4;

    const xOfMs = (lm: number) => padL + ((lm - xMin) / (xMax - xMin)) * pw;
    const yOfRatio = (lr: number) => padT + ((yMax - lr) / (yMax - yMin)) * ph;

    // Shaded Quenched (above 0) vs Star-Forming (below 0) zones
    const yZero = yOfRatio(0);
    ctx.fillStyle = th.isLight ? 'rgba(190, 18, 60, 0.06)' : 'rgba(251, 113, 133, 0.08)';
    ctx.fillRect(padL, padT, pw, yZero - padT);
    ctx.fillStyle = th.isLight ? 'rgba(4, 120, 87, 0.06)' : 'rgba(52, 211, 153, 0.08)';
    ctx.fillRect(padL, yZero, pw, padT + ph - yZero);

    // Grid
    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    for (let x = 9; x <= 12; x++) {
      const px = xOfMs(x);
      ctx.beginPath();
      ctx.moveTo(px, padT);
      ctx.lineTo(px, padT + ph);
      ctx.stroke();
      ctx.fillStyle = th.muted;
      ctx.font = `10px ${UI_MONO}`;
      ctx.textAlign = 'center';
      ctx.fillText(String(x), px, padT + ph + 15);
    }
    for (const y of [-2, -1, 0, 1, 2]) {
      const py = yOfRatio(y);
      ctx.beginPath();
      ctx.moveTo(padL, py);
      ctx.lineTo(padL + pw, py);
      ctx.stroke();
      ctx.fillStyle = th.muted;
      ctx.font = `10px ${UI_MONO}`;
      ctx.textAlign = 'right';
      ctx.fillText(y === 0 ? '0' : `${y > 0 ? '+' : '-'}${Math.abs(y)}`, padL - 7, py + 3.5);
    }

    // Quenching threshold E_AGN / E_bind = 1
    ctx.strokeStyle = th.coral;
    ctx.lineWidth = 1.6;
    ctx.setLineDash([6, 4]);
    ctx.beginPath();
    ctx.moveTo(padL, yZero);
    ctx.lineTo(padL + pw, yZero);
    ctx.stroke();
    ctx.setLineDash([]);

    // Mass-sequence track
    ctx.save();
    ctx.beginPath();
    ctx.rect(padL, padT, pw, ph);
    ctx.clip();
    ctx.strokeStyle = th.emerald;
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    let qStarted = false;
    sc.feedback_track.forEach((pt) => {
      if (!Number.isFinite(pt.log_m_star) || !Number.isFinite(pt.e_agn_over_e_bind)) {
        qStarted = false;
        return;
      }
      const px = xOfMs(pt.log_m_star);
      const py = yOfRatio(Math.log10(Math.max(1e-4, pt.e_agn_over_e_bind)));
      if (!qStarted) {
        ctx.moveTo(px, py);
        qStarted = true;
      } else {
        ctx.lineTo(px, py);
      }
    });
    ctx.stroke();

    // Active galaxy marker
    if (Number.isFinite(sc.log_m_star) && Number.isFinite(sc.e_agn_over_e_bind)) {
      const ax = xOfMs(sc.log_m_star);
      const ay = yOfRatio(Math.log10(Math.max(1e-4, sc.e_agn_over_e_bind)));
      ctx.fillStyle = th.gold;
      ctx.strokeStyle = th.bg;
      ctx.lineWidth = 2.0;
      ctx.beginPath();
      ctx.moveTo(ax, ay - 7.5);
      ctx.lineTo(ax + 7.5, ay);
      ctx.lineTo(ax, ay + 7.5);
      ctx.lineTo(ax - 7.5, ay);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }
    ctx.restore();

    ctx.strokeStyle = th.axis;
    ctx.lineWidth = 1;
    ctx.strokeRect(padL, padT, pw, ph);

    // Zone labels & Bondi diagnostics summary card
    drawMathText(ctx, 'Quenched Regime (E_{AGN} > E_{bind})', padL + 8, padT + 15, {
      align: 'left',
      size: 10,
      weight: 600,
      color: th.coral,
    });
    ctx.font = `600 10px ${UI_SANS}`;
    ctx.textAlign = 'left';
    ctx.fillStyle = th.emerald;
    ctx.fillText('Star-Forming Bound Halo', padL + 8, padT + ph - 10);

    const cardW = Math.min(254, pw - 16);
    const cardH = 68;
    const cx0 = padL + pw - cardW - 8;
    const cy0 = padT + ph - cardH - 8;
    ctx.fillStyle = th.isLight ? 'rgba(255,255,255,0.92)' : 'rgba(12,16,24,0.88)';
    ctx.strokeStyle = th.grid;
    ctx.fillRect(cx0, cy0, cardW, cardH);
    ctx.strokeRect(cx0, cy0, cardW, cardH);
    ctx.fillStyle = th.gold;
    ctx.font = `600 10px ${UI_SANS}`;
    ctx.fillText(String(sc.quenching_status ?? ''), cx0 + 8, cy0 + 15);
    drawMathText(
      ctx,
      `E_{AGN}/E_{bind}=${safeFixed(sc.e_agn_over_e_bind, 2)}\u2003t_{cool}=${safeFixed(sc.t_cool_gyr, 2)} Gyr`,
      cx0 + 8,
      cy0 + 32,
      { align: 'left', size: 10, color: th.text, family: UI_MONO },
    );
    drawMathText(
      ctx,
      `c_{s}=${Number.isFinite(sc.sound_speed_kms) ? Math.round(sc.sound_speed_kms) : '--'} km s^{-1}\u2003χ_{kin}=${fmtSci(sc.chi_kin_threshold, 1)}`,
      cx0 + 8,
      cy0 + 47,
      { align: 'left', size: 10, color: th.muted, family: UI_MONO },
    );
    drawMathText(
      ctx,
      `η_{BZ}=${safeFixed(sc.eta_kinetic_bz, 3)}\u2003λ_{B}=${fmtSci(sc.lambda_bondi, 1)}`,
      cx0 + 8,
      cy0 + 61,
      { align: 'left', size: 10, color: th.muted, family: UI_MONO },
    );

    drawMathText(ctx, 'Host Stellar Mass log_10(M_* / M_⊙)', padL + pw * 0.5, h - 8, {
      align: 'center',
      size: 11,
      color: th.text,
    });
    ctx.save();
    ctx.translate(15, padT + ph * 0.5);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'log_10(E_{AGN} / E_{bind})', 0, 0, {
      align: 'center',
      size: 11,
      color: th.text,
    });
    ctx.restore();
  }

  destroy(): void {
    this.close({ silent: true });
    this.dispose();
    this.el?.remove?.();
  }
}
