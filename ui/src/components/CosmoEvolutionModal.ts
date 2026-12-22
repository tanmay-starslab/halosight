import '../styles/cosmo-evolution-modal.css';
import { API_BASE } from '../api/client';
import { store } from '../state/store';
import { drawMathText, escapeHtml } from '../utils/mathFormat';
import { uisfx } from '../utils/uisfx';
import { iconSvg } from './IconSprite';

import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { bindBackdropClickGuard } from '../lib/modalOverlayGuard';
import { setupHiDpiCanvas } from '../utils/canvasHiDpi';
import { downloadTextFile } from '../lib/exportUtils';
import { UI_SANS } from '../utils/typography';
import { getPlotTheme, type PlotTheme } from '../utils/plotTheme';
import { bindRovingTablist, syncRovingTablistState } from '../lib/rovingTablist';
import { renderSkeletonCardStack, renderSkeletonLines } from '../lib/skeletonMarkup';
export type CosmoEvoTabId = 'assembly' | 'sfh' | 'accretion' | 'scanner';
export type CosmoEvoPresetId =
  | 'fire2_m12i_mw'
  | 'tng50_mw_subhalo'
  | 'simba_agn_quenched'
  | 'dwarf_fire2_m11'
  | 'cluster_bcg_14';

interface CosmoEvoStep {
  step_idx: number;
  z: number;
  t_univ_gyr: number;
  lookback_gyr: number;
  t_hubble_gyr: number;
  m_vir_msun: number;
  log10_m_vir: number;
  r_vir_kpc: number;
  v_vir_kms: number;
  t_vir_k: number;
  log10_t_vir_k: number;
  mdot_vir_msun_yr: number;
  gamma_acc: number;
  f_cold: number;
  mdot_cold_msun_yr: number;
  mdot_hot_msun_yr: number;
  m_ism_msun: number;
  m_cgm_cool_msun: number;
  m_cgm_hot_msun: number;
  m_star_msun: number;
  m_bh_msun: number;
  m_eject_msun: number;
  log10_m_ism: number;
  log10_m_cgm_cool: number;
  log10_m_cgm_hot: number;
  log10_m_star: number;
  log10_m_bh: number;
  log10_m_eject: number;
  f_ism: number;
  f_cgm_cool: number;
  f_cgm_hot: number;
  f_star: number;
  f_eject: number;
  f_baryon_halo_over_fb: number;
  baryon_closure_ratio: number;
  sfr_msun_yr: number;
  ssfr_gyr_inv: number;
  sfms_speagle14_sfr: number;
  sfms_popesso23_sfr: number;
  delta_log_ssfr_s14: number;
  is_quenched: boolean;
  shmr_fstar: number;
  shmr_behroozi19: number;
  shmr_moster18: number;
  eta_m_eff: number;
  agn_suppression: number;
  f_z_retained: number;
  f_z_stars: number;
  f_z_ism: number;
  f_z_cgm: number;
  f_z_lost: number;
  z_cgm_solar: number;
}

interface ShmrBenchmarkCurvePoint {
  log10_m_vir: number;
  behroozi19_z0: number;
  behroozi19_z2: number;
  moster18_z0: number;
}

interface PresetComparisonRow {
  preset_id: string;
  name: string;
  suite: string;
  log10_m_vir_z0: number;
  log10_m_star_z0: number;
  sfr_z0: number;
  ssfr_z0_gyr_inv: number;
  z_quench: number | null;
  f_cold_z0: number;
  f_baryon_halo_over_fb: number;
  f_cgm_hot_z0: number;
  f_z_retained_z0: number;
  shmr_z0: number;
  log10_m_bh_z0: number;
}

interface Peeples14ReferenceBudget {
  label: string;
  f_z_stars: number;
  f_z_ism_dust: number;
  f_z_cgm: number;
  f_z_lost: number;
  f_z_retained_total: number;
  reference: string;
}

interface CosmoEvoResult {
  preset_id: string;
  preset_name: string;
  suite: string;
  target_log10_m_vir_z0: number;
  actual_log10_m_vir_z0: number;
  eta_m_norm: number;
  agn_feedback_strength: number;
  agn_eject_strength: number;
  log10_m_shock: number;
  burstiness: number;
  cosmic_f_baryon: number;
  recycling_fraction_r: number;
  z_shock_crossing: number | null;
  z_quench: number | null;
  peak_sfr_msun_yr: number;
  z_peak_sfr: number;
  final_m_vir_msun: number;
  final_m_star_msun: number;
  final_sfr_msun_yr: number;
  final_f_cold: number;
  final_f_baryon_halo_over_fb: number;
  final_f_z_retained: number;
  max_baryon_conservation_err: number;
  steps: CosmoEvoStep[];
  shmr_curve: ShmrBenchmarkCurvePoint[];
  peeples14_budget: Peeples14ReferenceBudget;
  preset_comparison: PresetComparisonRow[];
  elapsed_ms: number;
}

interface SnapshotSequenceEntry {
  epoch_order: number;
  snap_num: number;
  filename: string;
  is_dir: boolean;
  size_mb: number;
  format_guess: string;
  approx_z: number;
}

interface SnapshotScanResult {
  directory: string;
  total_scanned: number;
  matched_count: number;
  truncated: boolean;
  detected_suite: string;
  total_size_mb: number;
  entries: SnapshotSequenceEntry[];
}

export interface CosmoEvolutionModalOptions {
  onNotify?: (message: string, sub?: string) => void;
  onClose?: () => void;
}
const VALID_COSMO_EVO_TABS = new Set<CosmoEvoTabId>(['assembly', 'sfh', 'accretion', 'scanner']);

const COSMO_EVO_BOUNDS = {
  mvir: [10.0, 14.5],
  mshock: [11.3, 12.3],
  eta: [0.4, 8.0],
  agn: [0.0, 3.0],
  eject: [0.0, 2.5],
  burst: [0.0, 1.0],
} as const;

function isRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === 'object' && val !== null && !Array.isArray(val);
}

function toFinite(val: unknown, fallback = NaN): number {
  return typeof val === 'number' && Number.isFinite(val) ? val : fallback;
}

function toFiniteOrNull(val: unknown): number | null {
  return typeof val === 'number' && Number.isFinite(val) ? val : null;
}

function clampFinite(val: unknown, min: number, max: number, fallback: number): number {
  if (typeof val !== 'number' || !Number.isFinite(val)) return fallback;
  return Math.max(min, Math.min(max, val));
}

function isCosmoEvoTabId(val: unknown): val is CosmoEvoTabId {
  return typeof val === 'string' && VALID_COSMO_EVO_TABS.has(val as CosmoEvoTabId);
}

function isCosmoEvoPresetId(val: unknown): val is CosmoEvoPresetId {
  return typeof val === 'string' && Object.prototype.hasOwnProperty.call(PRESET_DEFAULTS, val);
}

function fmtFixed(val: unknown, digits = 2, fallback = 'N/A'): string {
  if (typeof val !== 'number' || !Number.isFinite(val)) return fallback;
  return val.toFixed(digits);
}

function fmtPct(val: unknown, digits = 0, fallback = 'N/A'): string {
  if (typeof val !== 'number' || !Number.isFinite(val)) return fallback;
  return `${(val * 100).toFixed(digits)}%`;
}

function formatMassCompact(mMsun: number): string {
  if (!Number.isFinite(mMsun) || mMsun <= 0) return '0';
  const exp = Math.floor(Math.log10(mMsun));
  const mant = mMsun / Math.pow(10, exp);
  return `${mant.toFixed(2)} × 10<sup>${exp}</sup>`;
}

function formatSfr(sfr: number): string {
  if (!Number.isFinite(sfr) || sfr <= 0) return '0.00';
  if (sfr >= 100) return sfr.toFixed(0);
  if (sfr >= 10) return sfr.toFixed(1);
  if (sfr >= 0.1) return sfr.toFixed(2);
  if (sfr >= 0.005) return sfr.toFixed(3);
  return sfr.toExponential(1);
}

function normalizeCosmoEvoResult(raw: unknown, fallbackPreset: CosmoEvoPresetId): CosmoEvoResult | null {
  if (!isRecord(raw) || !Array.isArray(raw.steps)) return null;
  const steps: CosmoEvoStep[] = [];
  for (const item of raw.steps) {
    if (!isRecord(item)) continue;
    const z = toFinite(item.z);
    const t_univ_gyr = toFinite(item.t_univ_gyr);
    if (!Number.isFinite(z) || !Number.isFinite(t_univ_gyr)) continue;
    steps.push({
      step_idx: toFinite(item.step_idx, steps.length),
      z,
      t_univ_gyr,
      lookback_gyr: toFinite(item.lookback_gyr),
      t_hubble_gyr: toFinite(item.t_hubble_gyr),
      m_vir_msun: toFinite(item.m_vir_msun),
      log10_m_vir: toFinite(item.log10_m_vir),
      r_vir_kpc: toFinite(item.r_vir_kpc),
      v_vir_kms: toFinite(item.v_vir_kms),
      t_vir_k: toFinite(item.t_vir_k),
      log10_t_vir_k: toFinite(item.log10_t_vir_k),
      mdot_vir_msun_yr: toFinite(item.mdot_vir_msun_yr),
      gamma_acc: toFinite(item.gamma_acc),
      f_cold: toFinite(item.f_cold),
      mdot_cold_msun_yr: toFinite(item.mdot_cold_msun_yr),
      mdot_hot_msun_yr: toFinite(item.mdot_hot_msun_yr),
      m_ism_msun: toFinite(item.m_ism_msun),
      m_cgm_cool_msun: toFinite(item.m_cgm_cool_msun),
      m_cgm_hot_msun: toFinite(item.m_cgm_hot_msun),
      m_star_msun: toFinite(item.m_star_msun),
      m_bh_msun: toFinite(item.m_bh_msun),
      m_eject_msun: toFinite(item.m_eject_msun),
      log10_m_ism: toFinite(item.log10_m_ism),
      log10_m_cgm_cool: toFinite(item.log10_m_cgm_cool),
      log10_m_cgm_hot: toFinite(item.log10_m_cgm_hot),
      log10_m_star: toFinite(item.log10_m_star),
      log10_m_bh: toFinite(item.log10_m_bh),
      log10_m_eject: toFinite(item.log10_m_eject),
      f_ism: toFinite(item.f_ism),
      f_cgm_cool: toFinite(item.f_cgm_cool),
      f_cgm_hot: toFinite(item.f_cgm_hot),
      f_star: toFinite(item.f_star),
      f_eject: toFinite(item.f_eject),
      f_baryon_halo_over_fb: toFinite(item.f_baryon_halo_over_fb),
      baryon_closure_ratio: toFinite(item.baryon_closure_ratio),
      sfr_msun_yr: toFinite(item.sfr_msun_yr),
      ssfr_gyr_inv: toFinite(item.ssfr_gyr_inv),
      sfms_speagle14_sfr: toFinite(item.sfms_speagle14_sfr),
      sfms_popesso23_sfr: toFinite(item.sfms_popesso23_sfr),
      delta_log_ssfr_s14: toFinite(item.delta_log_ssfr_s14),
      is_quenched: Boolean(item.is_quenched),
      shmr_fstar: toFinite(item.shmr_fstar),
      shmr_behroozi19: toFinite(item.shmr_behroozi19),
      shmr_moster18: toFinite(item.shmr_moster18),
      eta_m_eff: toFinite(item.eta_m_eff),
      agn_suppression: toFinite(item.agn_suppression),
      f_z_retained: toFinite(item.f_z_retained),
      f_z_stars: toFinite(item.f_z_stars),
      f_z_ism: toFinite(item.f_z_ism),
      f_z_cgm: toFinite(item.f_z_cgm),
      f_z_lost: toFinite(item.f_z_lost),
      z_cgm_solar: toFinite(item.z_cgm_solar),
    });
  }
  const shmr_curve: ShmrBenchmarkCurvePoint[] = [];
  if (Array.isArray(raw.shmr_curve)) {
    for (const item of raw.shmr_curve) {
      if (!isRecord(item)) continue;
      const lm = toFinite(item.log10_m_vir);
      if (!Number.isFinite(lm)) continue;
      shmr_curve.push({
        log10_m_vir: lm,
        behroozi19_z0: toFinite(item.behroozi19_z0),
        behroozi19_z2: toFinite(item.behroozi19_z2),
        moster18_z0: toFinite(item.moster18_z0),
      });
    }
  }
  const preset_comparison: PresetComparisonRow[] = [];
  if (Array.isArray(raw.preset_comparison)) {
    for (const item of raw.preset_comparison) {
      if (!isRecord(item)) continue;
      preset_comparison.push({
        preset_id: typeof item.preset_id === 'string' ? item.preset_id : '',
        name: typeof item.name === 'string' ? item.name : 'Unknown',
        suite: typeof item.suite === 'string' ? item.suite : '',
        log10_m_vir_z0: toFinite(item.log10_m_vir_z0),
        log10_m_star_z0: toFinite(item.log10_m_star_z0),
        sfr_z0: toFinite(item.sfr_z0),
        ssfr_z0_gyr_inv: toFinite(item.ssfr_z0_gyr_inv),
        z_quench: toFiniteOrNull(item.z_quench),
        f_cold_z0: toFinite(item.f_cold_z0),
        f_baryon_halo_over_fb: toFinite(item.f_baryon_halo_over_fb),
        f_cgm_hot_z0: toFinite(item.f_cgm_hot_z0),
        f_z_retained_z0: toFinite(item.f_z_retained_z0),
        shmr_z0: toFinite(item.shmr_z0),
        log10_m_bh_z0: toFinite(item.log10_m_bh_z0),
      });
    }
  }
  const rp = isRecord(raw.peeples14_budget) ? raw.peeples14_budget : {};
  const peeples14_budget: Peeples14ReferenceBudget = {
    label: typeof rp.label === 'string' ? rp.label : 'Peeples+14',
    f_z_stars: Math.max(0, toFinite(rp.f_z_stars, 0)),
    f_z_ism_dust: Math.max(0, toFinite(rp.f_z_ism_dust, 0)),
    f_z_cgm: Math.max(0, toFinite(rp.f_z_cgm, 0)),
    f_z_lost: Math.max(0, toFinite(rp.f_z_lost, 0)),
    f_z_retained_total: toFinite(rp.f_z_retained_total, NaN),
    reference: typeof rp.reference === 'string' ? rp.reference : '',
  };
  return {
    preset_id: typeof raw.preset_id === 'string' ? raw.preset_id : fallbackPreset,
    preset_name: typeof raw.preset_name === 'string' ? raw.preset_name : '',
    suite: typeof raw.suite === 'string' ? raw.suite : '',
    target_log10_m_vir_z0: toFinite(raw.target_log10_m_vir_z0),
    actual_log10_m_vir_z0: toFinite(raw.actual_log10_m_vir_z0),
    eta_m_norm: toFinite(raw.eta_m_norm),
    agn_feedback_strength: toFinite(raw.agn_feedback_strength),
    agn_eject_strength: toFinite(raw.agn_eject_strength),
    log10_m_shock: toFinite(raw.log10_m_shock),
    burstiness: toFinite(raw.burstiness),
    cosmic_f_baryon: toFinite(raw.cosmic_f_baryon),
    recycling_fraction_r: toFinite(raw.recycling_fraction_r),
    z_shock_crossing: toFiniteOrNull(raw.z_shock_crossing),
    z_quench: toFiniteOrNull(raw.z_quench),
    peak_sfr_msun_yr: toFinite(raw.peak_sfr_msun_yr),
    z_peak_sfr: toFinite(raw.z_peak_sfr),
    final_m_vir_msun: toFinite(raw.final_m_vir_msun),
    final_m_star_msun: toFinite(raw.final_m_star_msun),
    final_sfr_msun_yr: toFinite(raw.final_sfr_msun_yr),
    final_f_cold: toFinite(raw.final_f_cold),
    final_f_baryon_halo_over_fb: toFinite(raw.final_f_baryon_halo_over_fb),
    final_f_z_retained: toFinite(raw.final_f_z_retained),
    max_baryon_conservation_err: toFinite(raw.max_baryon_conservation_err),
    steps,
    shmr_curve,
    peeples14_budget,
    preset_comparison,
    elapsed_ms: toFinite(raw.elapsed_ms),
  };
}

function normalizeSnapshotScanResult(raw: unknown): SnapshotScanResult | null {
  if (!isRecord(raw) || !Array.isArray(raw.entries)) return null;
  const entries: SnapshotSequenceEntry[] = [];
  for (const item of raw.entries) {
    if (!isRecord(item)) continue;
    entries.push({
      epoch_order: toFinite(item.epoch_order, entries.length + 1),
      snap_num: toFinite(item.snap_num, NaN),
      filename: typeof item.filename === 'string' ? item.filename : '',
      is_dir: Boolean(item.is_dir),
      size_mb: toFinite(item.size_mb, NaN),
      format_guess: typeof item.format_guess === 'string' ? item.format_guess : 'Unknown',
      approx_z: toFinite(item.approx_z, NaN),
    });
  }
  return {
    directory: typeof raw.directory === 'string' ? raw.directory : '',
    total_scanned: toFinite(raw.total_scanned, entries.length),
    matched_count: toFinite(raw.matched_count, entries.length),
    truncated: Boolean(raw.truncated),
    detected_suite: typeof raw.detected_suite === 'string' ? raw.detected_suite : 'Unknown',
    total_size_mb: toFinite(raw.total_size_mb, NaN),
    entries,
  };
}

interface PresetDefaults {
  log10Mvir: number;
  etaM: number;
  agnFeedback: number;
  agnEject: number;
  log10Mshock: number;
  burstiness: number;
}

const PRESET_DEFAULTS: Record<CosmoEvoPresetId, PresetDefaults> = {
  fire2_m12i_mw: {
    log10Mvir: 12.08,
    etaM: 1.85,
    agnFeedback: 0.10,
    agnEject: 0.05,
    log10Mshock: 11.80,
    burstiness: 0.58,
  },
  tng50_mw_subhalo: {
    log10Mvir: 12.11,
    etaM: 2.10,
    agnFeedback: 0.55,
    agnEject: 0.30,
    log10Mshock: 11.80,
    burstiness: 0.14,
  },
  simba_agn_quenched: {
    log10Mvir: 12.70,
    etaM: 2.00,
    agnFeedback: 1.55,
    agnEject: 1.75,
    log10Mshock: 11.78,
    burstiness: 0.18,
  },
  dwarf_fire2_m11: {
    log10Mvir: 11.00,
    etaM: 3.10,
    agnFeedback: 0.0,
    agnEject: 0.0,
    log10Mshock: 11.80,
    burstiness: 0.72,
  },
  cluster_bcg_14: {
    log10Mvir: 14.00,
    etaM: 0.90,
    agnFeedback: 1.95,
    agnEject: 0.12,
    log10Mshock: 11.80,
    burstiness: 0.15,
  },
};

export class CosmoEvolutionModal {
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
  private _unbindBackdropClick: (() => void) | null = null;
  private listenerAbortCtrl: AbortController | null = null;
  private exportAbortCtrl: AbortController | null = null;
  private rafId: number | null = null;
  private disposed = false;
  readonly el: HTMLElement;
  private openFlag = false;
  private activeTab: CosmoEvoTabId = 'assembly';

  private preset: CosmoEvoPresetId = 'fire2_m12i_mw';
  private log10Mvir = 12.08;
  private etaM = 1.85;
  private agnFeedback = 0.10;
  private agnEject = 0.05;
  private log10Mshock = 11.80;
  private burstiness = 0.58;

  private epochIdx = 89;
  private isPlaying = false;
  private playTimer: number | null = null;

  private showEpochCursor = true;
  private showShockMarker = true;
  private showSfmsBands = true;
  private showShmrBenchmarks = true;

  private data: CosmoEvoResult | null = null;
  private scanResult: SnapshotScanResult | null = null;
  private fetchTimer: number | null = null;
  private reqSeq = 0;

  private statusEl!: HTMLElement;
  private presetSelect!: HTMLSelectElement;
  private epochSlider!: HTMLInputElement;
  private epochReadoutEl!: HTMLElement;
  private playBtn!: HTMLButtonElement;
  private kpiStripEl!: HTMLElement;
  private benchTableBodyEl!: HTMLElement;
  private scanInputEl!: HTMLInputElement;
  private scanStatusEl!: HTMLElement;
  private scanTableBodyEl!: HTMLElement;

  private massCanvas!: HTMLCanvasElement;
  private budgetCanvas!: HTMLCanvasElement;
  private sfhCanvas!: HTMLCanvasElement;
  private shmrCanvas!: HTMLCanvasElement;
  private accretionCanvas!: HTMLCanvasElement;
  private metalsCanvas!: HTMLCanvasElement;

  private abortCtrl: AbortController | null = null;
  private scanAbortCtrl: AbortController | null = null;
  private scanReqSeq = 0;
  private needsRefresh = false;
  private resizeObserver: ResizeObserver | null = null;
  private unsubStore: (() => void) | null = null;

  constructor(private opts: CosmoEvolutionModalOptions = {}) {
    this.el = document.createElement('div');
    this.el.className = 'modal-backdrop cosmo-evo-backdrop';
    this.el.setAttribute('aria-hidden', 'true');
    this.renderShell();
    this.bindEvents();

    this.unsubStore = store.subscribe((_state, changed) => {
      if (this.openFlag && !this.disposed && (changed.has('theme') || changed.has('colorblindSafe'))) {
        this.redrawActiveTab();
      }
    });
  }

  isOpen(): boolean {
    return this.openFlag;
  }

  open(tab?: CosmoEvoTabId): void {
    if (this.disposed) return;
    const prevTab = this.activeTab;
    if (tab && isCosmoEvoTabId(tab)) this.activeTab = tab;
    this.openFlag = true;
    this.el.classList.add('open');
    this.el.setAttribute('aria-hidden', 'false');
    if (this.resizeObserver && this._roTargetEl) this.resizeObserver.observe(this._roTargetEl);
    (this._focusTrap ??= new ModalFocusTrap(this.el, { onEscape: () => this.close() })).activate();
    this._bindRovingTablists();
    this.syncTabButtons();
    uisfx.play('popover-open');
    if (this.needsRefresh || !this.data) {
      this.needsRefresh = false;
      void this.refreshAll();
    } else if (this.activeTab !== prevTab || this.data) {
      this.scheduleRedraw();
    }
  }

  close(opts?: { silent?: boolean }): void {
    if (!this.openFlag) return;
    this.openFlag = false;
    this.stopPlayback();
    this._unbindRovingTablists();
    this.cancelRedraw();
    this.resizeObserver?.disconnect();
    this.cancelPendingRequests(true);
    this.el.classList.remove('open');
    this.el.setAttribute('aria-hidden', 'true');
    this._focusTrap?.deactivate({ restoreFocus: !opts?.silent });
    if (!opts?.silent) uisfx.play('popover-close');
    this.opts.onClose?.();
  }

  dispose(): void {
    this.disposed = true;
    this.openFlag = false;
    this.stopPlayback();
    this._unbindRovingTablists();
    this.cancelRedraw();
    this._focusTrap?.destroy();
    this._focusTrap = null;
    this.cancelPendingRequests(true);
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.listenerAbortCtrl?.abort();
    this.listenerAbortCtrl = null;
    this._unbindBackdropClick?.();
    this._unbindBackdropClick = null;
    this.unsubStore?.();
    this.unsubStore = null;
    this.el?.classList?.remove?.('open');
    this.el?.setAttribute?.('aria-hidden', 'true');
  }

  private scheduleRedraw(): void {
    this.cancelRedraw();
    if (!this.openFlag || this.disposed || typeof requestAnimationFrame !== 'function') return;
    this.rafId = requestAnimationFrame(() => {
      this.rafId = null;
      if (!this.openFlag || this.disposed) return;
      this.redrawActiveTab();
    });
  }

  private cancelRedraw(): void {
    if (this.rafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.rafId);
    }
    this.rafId = null;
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
    const hadScanPending = this.scanAbortCtrl !== null;
    this.scanAbortCtrl?.abort();
    this.scanAbortCtrl = null;
    this.scanReqSeq += 1;
    if (hadScanPending && this.scanTableBodyEl?.querySelector?.('.cgs-skeleton-stack')) {
      if (this.scanStatusEl) this.scanStatusEl.textContent = 'Scan cancelled';
      this.scanTableBodyEl.innerHTML = `
        <tr>
          <td colspan="7" class="cosmo-evo-empty-cell">
            Scan cancelled. Click Scan Directory to try again.
          </td>
        </tr>
      `;
    }
    this.exportAbortCtrl?.abort();
    this.exportAbortCtrl = null;
    if (hadPending && markDirty) {
      this.needsRefresh = true;
    }
  }

  private renderShell(): void {
    this.el.innerHTML = `
      <div class="cosmo-evo-card" role="dialog" aria-modal="true" aria-label="Cosmological Halo Assembly and Baryon-Cycle Lab" tabindex="-1">
        <header class="cosmo-evo-header">
          <div class="cosmo-evo-header-left">
            <span class="cosmo-evo-header-icon" aria-hidden="true">${iconSvg('history-tree', 14)}</span>
            <h2 class="cosmo-evo-title">Cosmological Halo Assembly &amp; Baryon-Cycle Lab</h2>
            <span class="cosmo-evo-status mono" data-slot="status" role="status" aria-live="polite">Ready</span>
          </div>
          <div class="cosmo-evo-header-controls">
            <label class="cosmo-evo-select-wrap" data-tip-title="Simulation Evolution Preset" data-tip="Switch across 5 calibrated FIRE-2, IllustrisTNG TNG50-1, SIMBA AGN-Jet, Dwarf, and Cluster BCG baryon-cycle tracks.">
              <span class="cosmo-evo-ctrl-label">Preset</span>
              <select class="cosmo-evo-select" data-slot="preset-select" data-cursor="pointer" aria-label="Simulation Evolution Preset">
                <option value="fire2_m12i_mw">FIRE-2 m12i Milky Way (1.2e12)</option>
                <option value="tng50_mw_subhalo">IllustrisTNG TNG50-1 MW (1.3e12)</option>
                <option value="simba_agn_quenched">SIMBA AGN-Jet Quenched (5.0e12)</option>
                <option value="dwarf_fire2_m11">FIRE-2 m11 Dwarf (1.0e11)</option>
                <option value="cluster_bcg_14">Massive Cluster BCG (1.0e14)</option>
              </select>
            </label>
            <button type="button" class="cosmo-evo-btn" data-action="export-csv" data-cursor="pointer" data-tip-title="Export Evolution CSV" data-tip="Download RFC-4180 CSV across all 90 redshift steps from z = 10 to z = 0.">CSV</button>
            <button type="button" class="cosmo-evo-btn" data-action="export-latex" data-cursor="pointer" data-tip-title="Export ApJ LaTeX Table" data-tip="Download AASTeX deluxetable* comparing all 5 simulation baryon-cycle presets.">ApJ TeX</button>
            <button type="button" class="cosmo-evo-btn" data-action="export-bibtex" data-cursor="pointer" data-tip-title="Export ADS BibTeX" data-tip="Download verified ADS BibTeX entries for Fakhouri+10, Dekel &amp; Birnboim 06, Behroozi+19, Speagle+14, Popesso+23, FIRE-2, TNG50, SIMBA, and Tumlinson+17.">BibTeX</button>
            <button type="button" class="cosmo-evo-close-btn" data-action="close" data-cursor="pointer" aria-label="Close Cosmological Halo Assembly and Baryon-Cycle Lab">
              ${iconSvg('close', 14)}
            </button>
          </div>
        </header>

        <nav class="cosmo-evo-tabs" role="tablist" aria-label="Cosmological Assembly Views">
          <button type="button" id="cosmo-evo-tab-assembly" class="cosmo-evo-tab-btn active" role="tab" tabindex="0" aria-selected="true" aria-controls="cosmo-evo-panel-assembly" data-tab="assembly" data-cursor="pointer">
            1. Halo Assembly &amp; Baryon Reservoirs
          </button>
          <button type="button" id="cosmo-evo-tab-sfh" class="cosmo-evo-tab-btn" role="tab" tabindex="-1" aria-selected="false" aria-controls="cosmo-evo-panel-sfh" data-tab="sfh" data-cursor="pointer">
            2. SFH, Main Sequence &amp; Quenching
          </button>
          <button type="button" id="cosmo-evo-tab-accretion" class="cosmo-evo-tab-btn" role="tab" tabindex="-1" aria-selected="false" aria-controls="cosmo-evo-panel-accretion" data-tab="accretion" data-cursor="pointer">
            3. Cold vs. Hot Accretion &amp; Metal Retention
          </button>
          <button type="button" id="cosmo-evo-tab-scanner" class="cosmo-evo-tab-btn" role="tab" tabindex="-1" aria-selected="false" aria-controls="cosmo-evo-panel-scanner" data-tab="scanner" data-cursor="pointer">
            4. Multi-Snapshot Directory Scanner &amp; Benchmarks
          </button>
        </nav>

        <div class="cosmo-evo-scrubber" aria-label="Redshift Time-Slider Epoch Scrubber">
          <div class="cosmo-evo-scrubber-left">
            <button type="button" class="cosmo-evo-play-btn" data-action="toggle-play" data-cursor="pointer" aria-pressed="false" aria-label="Play or pause redshift evolution">
              Play
            </button>
            <button type="button" class="cosmo-evo-step-btn" data-action="step-prev" data-cursor="pointer" aria-label="Previous cosmic epoch">◀</button>
            <button type="button" class="cosmo-evo-step-btn" data-action="step-next" data-cursor="pointer" aria-label="Next cosmic epoch">▶</button>
            <span class="cosmo-evo-scrubber-label">Redshift Time-Slider</span>
          </div>
          <div class="cosmo-evo-scrubber-track">
            <span class="mono cosmo-evo-edge-label"><i>z</i> = 10</span>
            <input type="range" data-slider="epoch" min="0" max="89" step="1" value="89" aria-label="Redshift epoch scrubber from z equals 10 to z equals 0" />
            <span class="mono cosmo-evo-edge-label"><i>z</i> = 0</span>
          </div>
          <div class="cosmo-evo-scrubber-right">
            <button type="button" class="cosmo-evo-epoch-chip mono" data-jump-z="6" data-cursor="pointer">z=6</button>
            <button type="button" class="cosmo-evo-epoch-chip mono" data-jump-z="2" data-cursor="pointer">z=2</button>
            <button type="button" class="cosmo-evo-epoch-chip mono" data-jump-z="1" data-cursor="pointer">z=1</button>
            <button type="button" class="cosmo-evo-epoch-chip mono" data-jump-z="0" data-cursor="pointer">z=0</button>
            <span class="cosmo-evo-epoch-readout mono" data-slot="epoch-readout">z = 0.00\u2003t = 13.79 Gyr</span>
          </div>
        </div>

        <div class="cosmo-evo-body">
          <aside class="cosmo-evo-sidebar" aria-label="Halo Assembly and Feedback Parameters">
            <div class="cosmo-evo-section-head">Halo &amp; Shock Parameters</div>

            <div class="cosmo-evo-slider-row">
              <div class="cosmo-evo-slider-head">
                <span>Halo Mass log<sub>10</sub>(<i>M</i><sub>vir,0</sub> / M<sub>⊙</sub>)</span>
                <span class="mono" data-val="mvir">12.08</span>
              </div>
              <input type="range" data-slider="mvir" min="10.00" max="14.50" step="0.02" value="12.08" aria-label="Log10 z equals 0 virial halo mass" />
            </div>

            <div class="cosmo-evo-slider-row">
              <div class="cosmo-evo-slider-head">
                <span>Shock Mass log<sub>10</sub>(<i>M</i><sub>shock</sub> / M<sub>⊙</sub>)</span>
                <span class="mono" data-val="mshock">11.80</span>
              </div>
              <input type="range" data-slider="mshock" min="11.30" max="12.30" step="0.02" value="11.80" aria-label="Dekel and Birnboim virial shock mass" />
            </div>

            <div class="cosmo-evo-section-head">Feedback &amp; Star Formation</div>

            <div class="cosmo-evo-slider-row">
              <div class="cosmo-evo-slider-head">
                <span>Wind Loading <i>η</i><sub>M</sub> (150 km/s)</span>
                <span class="mono" data-val="eta">1.85</span>
              </div>
              <input type="range" data-slider="eta" min="0.40" max="8.00" step="0.05" value="1.85" aria-label="Stellar wind mass loading normalization" />
            </div>

            <div class="cosmo-evo-slider-row">
              <div class="cosmo-evo-slider-head">
                <span>Preventative AGN Feedback <i>f</i><sub>AGN</sub></span>
                <span class="mono" data-val="agn">0.10</span>
              </div>
              <input type="range" data-slider="agn" min="0.00" max="3.00" step="0.05" value="0.10" aria-label="Preventative AGN kinetic feedback strength" />
            </div>

            <div class="cosmo-evo-slider-row">
              <div class="cosmo-evo-slider-head">
                <span>AGN Jet Ejection Efficiency</span>
                <span class="mono" data-val="eject">0.05</span>
              </div>
              <input type="range" data-slider="eject" min="0.00" max="2.50" step="0.05" value="0.05" aria-label="AGN hot CGM jet ejection strength" />
            </div>

            <div class="cosmo-evo-slider-row">
              <div class="cosmo-evo-slider-head">
                <span>High-<i>z</i> SF Burstiness</span>
                <span class="mono" data-val="burst">0.58</span>
              </div>
              <input type="range" data-slider="burst" min="0.00" max="1.00" step="0.02" value="0.58" aria-label="High redshift star formation burstiness amplitude" />
            </div>

            <div class="cosmo-evo-section-head">Chart Overlays</div>
            <div class="cosmo-evo-toggles">
              <label class="cosmo-evo-check">
                <input type="checkbox" data-toggle="cursor" checked />
                <span>Live Redshift Epoch Cursor</span>
              </label>
              <label class="cosmo-evo-check">
                <input type="checkbox" data-toggle="shock" checked />
                <span>Dekel+06 <i>M</i><sub>shock</sub> Threshold</span>
              </label>
              <label class="cosmo-evo-check">
                <input type="checkbox" data-toggle="sfms" checked />
                <span>Speagle+14 &amp; Popesso+23 SFMS</span>
              </label>
              <label class="cosmo-evo-check">
                <input type="checkbox" data-toggle="shmr" checked />
                <span>Behroozi+19 &amp; Moster+18 SHMR</span>
              </label>
            </div>

            <div class="cosmo-evo-physics-box">
              <div class="cosmo-evo-physics-title">Coupled Baryon-Cycle Physics</div>
              <div class="cosmo-evo-physics-line">Fakhouri+10 DM Growth (<i>z</i> = 10 to 0)</div>
              <div class="cosmo-evo-physics-line">Dekel &amp; Birnboim (2006) Cold Streams</div>
              <div class="cosmo-evo-physics-line"><i>f</i><sub>b</sub> = 0.156\u2003Recycling <i>R</i> = 0.43\u2003<i>y</i><sub>Z</sub> = 0.032</div>
              <div class="cosmo-evo-physics-line">Quench Cut: sSFR &lt; 0.2 / <i>t</i><sub>H</sub>(<i>z</i>)</div>
            </div>
          </aside>

          <main class="cosmo-evo-main">
            <section class="cosmo-evo-kpi-strip" data-slot="kpi-strip" aria-label="Live Cosmic Epoch Metrics"></section>

            <!-- Tab 1: Halo Assembly & Baryon Reservoirs -->
            <section id="cosmo-evo-panel-assembly" class="cosmo-evo-panel active" role="tabpanel" aria-labelledby="cosmo-evo-tab-assembly" data-panel="assembly">
              <div class="cosmo-evo-grid-2">
                <div class="cosmo-evo-canvas-card">
                  <div class="cosmo-evo-card-head">
                    <span class="cosmo-evo-card-title">Multiphase Mass Assembly log<sub>10</sub>(<i>M</i> / M<sub>⊙</sub>) across Cosmic Time</span>
                    <span class="cosmo-evo-badge mono" data-slot="badge-mass">Fakhouri+10</span>
                  </div>
                  <div class="cosmo-evo-canvas-wrap cosmo-evo-tall-wrap">
                    <canvas role="img" class="cosmo-evo-canvas" data-canvas="mass" data-cursor="crosshair" aria-label="Cosmo Evolution mass plot"></canvas>
                  </div>
                </div>

                <div class="cosmo-evo-canvas-card">
                  <div class="cosmo-evo-card-head">
                    <span class="cosmo-evo-card-title">Stacked Halo Baryon Budget vs. Cosmic <i>f</i><sub>b</sub> = 0.156</span>
                    <span class="cosmo-evo-badge mono" data-slot="badge-budget">Exact Closure</span>
                  </div>
                  <div class="cosmo-evo-canvas-wrap cosmo-evo-tall-wrap">
                    <canvas role="img" class="cosmo-evo-canvas" data-canvas="budget" data-cursor="crosshair" aria-label="Cosmo Evolution budget plot"></canvas>
                  </div>
                </div>
              </div>
            </section>

            <!-- Tab 2: SFH, Main Sequence & Quenching -->
            <section id="cosmo-evo-panel-sfh" class="cosmo-evo-panel" role="tabpanel" aria-labelledby="cosmo-evo-tab-sfh" data-panel="sfh">
              <div class="cosmo-evo-grid-2">
                <div class="cosmo-evo-canvas-card">
                  <div class="cosmo-evo-card-head">
                    <span class="cosmo-evo-card-title">Star Formation History SFR(<i>t</i>) vs. Speagle+14 / Popesso+23 SFMS</span>
                    <span class="cosmo-evo-badge mono" data-slot="badge-sfh">Main Sequence</span>
                  </div>
                  <div class="cosmo-evo-canvas-wrap cosmo-evo-tall-wrap">
                    <canvas role="img" class="cosmo-evo-canvas" data-canvas="sfh" data-cursor="crosshair" aria-label="Cosmo Evolution star formation history plot"></canvas>
                  </div>
                </div>

                <div class="cosmo-evo-canvas-card">
                  <div class="cosmo-evo-card-head">
                    <span class="cosmo-evo-card-title">SHMR Trajectory <i>M</i><sub>★</sub> / (<i>f</i><sub>b</sub> <i>M</i><sub>vir</sub>) vs. Behroozi+19 &amp; Moster+18</span>
                    <span class="cosmo-evo-badge mono" data-slot="badge-shmr">UniverseMachine</span>
                  </div>
                  <div class="cosmo-evo-canvas-wrap cosmo-evo-tall-wrap">
                    <canvas role="img" class="cosmo-evo-canvas" data-canvas="shmr" data-cursor="crosshair" aria-label="Cosmo Evolution shmr plot"></canvas>
                  </div>
                </div>
              </div>
            </section>

            <!-- Tab 3: Cold vs. Hot Accretion & Metal Retention -->
            <section id="cosmo-evo-panel-accretion" class="cosmo-evo-panel" role="tabpanel" aria-labelledby="cosmo-evo-tab-accretion" data-panel="accretion">
              <div class="cosmo-evo-grid-2">
                <div class="cosmo-evo-canvas-card">
                  <div class="cosmo-evo-card-head">
                    <span class="cosmo-evo-card-title">Dekel &amp; Birnboim Cold-Stream vs. Hot Virial-Shock Accretion</span>
                    <span class="cosmo-evo-badge mono" data-slot="badge-accretion">Cold vs. Hot</span>
                  </div>
                  <div class="cosmo-evo-canvas-wrap cosmo-evo-tall-wrap">
                    <canvas role="img" class="cosmo-evo-canvas" data-canvas="accretion" data-cursor="crosshair" aria-label="Cosmo Evolution accretion plot"></canvas>
                  </div>
                </div>

                <div class="cosmo-evo-canvas-card">
                  <div class="cosmo-evo-card-head">
                    <span class="cosmo-evo-card-title">Halo Metal Retention <i>f</i><sub>Z</sub>(<i>z</i>) vs. Peeples+14 / Tumlinson+17 Budget</span>
                    <span class="cosmo-evo-badge mono" data-slot="badge-metals">COS-Halos</span>
                  </div>
                  <div class="cosmo-evo-canvas-wrap cosmo-evo-tall-wrap">
                    <canvas role="img" class="cosmo-evo-canvas" data-canvas="metals" data-cursor="crosshair" aria-label="Cosmo Evolution metals plot"></canvas>
                  </div>
                </div>
              </div>
            </section>

            <!-- Tab 4: Multi-Snapshot Directory Scanner & Benchmarks -->
            <section id="cosmo-evo-panel-scanner" class="cosmo-evo-panel" role="tabpanel" aria-labelledby="cosmo-evo-tab-scanner" data-panel="scanner">
              <div class="cosmo-evo-table-card">
                <div class="cosmo-evo-card-head">
                  <span class="cosmo-evo-card-title">Safe Multi-Snapshot HDF5 Directory Auto-Scanner (FIRE-2 / TNG50 / SIMBA / SWIFT)</span>
                  <span class="cosmo-evo-badge mono" data-slot="scan-status" role="status" aria-live="polite">Ready (1-Level Safe Scan)</span>
                </div>
                <div class="cosmo-evo-scan-bar">
                  <input
                    type="text"
                    class="cosmo-evo-scan-input mono"
                    data-slot="scan-input"
                    placeholder="/path/to/simulation/output (detects FIRE-2 snapdir, TNG50 cutout, SIMBA &amp; Gadget HDF5)"
                    aria-label="Local snapshot directory path"
                  />
                  <button type="button" class="cosmo-evo-btn cosmo-evo-btn-primary" data-action="scan-dir" data-cursor="pointer">
                    Scan Directory
                  </button>
                </div>
                <div class="cosmo-evo-table-scroll cosmo-evo-scan-scroll">
                  <table class="cosmo-evo-table">
                    <thead>
                      <tr>
                        <th>Epoch #</th>
                        <th>Snap Index</th>
                        <th>Filename / Directory</th>
                        <th>Entry Type</th>
                        <th>Size (MB)</th>
                        <th>Format Guess</th>
                        <th>Approx. <i>z</i></th>
                      </tr>
                    </thead>
                    <tbody data-slot="scan-table-body">
                      <tr>
                        <td colspan="7" class="cosmo-evo-empty-cell">
                          Enter a local simulation directory above and click Scan Directory to auto-discover ordered snapshot sequences (rejects parent-directory traversal).
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </div>

              <div class="cosmo-evo-table-card">
                <div class="cosmo-evo-card-head">
                  <span class="cosmo-evo-card-title">Multi-Simulation Baryon-Cycle Benchmarks at <i>z</i> = 0 (Click Any Row to Load)</span>
                  <span class="cosmo-evo-badge mono">5 Simulation Presets</span>
                </div>
                <div class="cosmo-evo-table-scroll">
                  <table class="cosmo-evo-table">
                    <thead>
                      <tr>
                        <th>Simulation Preset</th>
                        <th>Suite</th>
                        <th>log <i>M</i><sub>vir</sub></th>
                        <th>log <i>M</i><sub>★</sub></th>
                        <th>SFR<sub>0</sub></th>
                        <th><i>z</i><sub>quench</sub></th>
                        <th><i>f</i><sub>cold,0</sub></th>
                        <th><i>f</i><sub>b,halo</sub>/<i>f</i><sub>b</sub></th>
                        <th><i>f</i><sub>CGM,hot</sub></th>
                        <th><i>f</i><sub>Z,ret</sub></th>
                        <th>SHMR</th>
                      </tr>
                    </thead>
                    <tbody data-slot="bench-table-body"></tbody>
                  </table>
                </div>
              </div>
            </section>
          </main>
        </div>
      </div>
    `;

    this.statusEl = this.el.querySelector('[data-slot="status"]')!;
    this.presetSelect = this.el.querySelector('[data-slot="preset-select"]')!;
    this.epochSlider = this.el.querySelector('[data-slider="epoch"]')!;
    this.epochReadoutEl = this.el.querySelector('[data-slot="epoch-readout"]')!;
    this.playBtn = this.el.querySelector('[data-action="toggle-play"]')!;
    this.kpiStripEl = this.el.querySelector('[data-slot="kpi-strip"]')!;
    this.benchTableBodyEl = this.el.querySelector('[data-slot="bench-table-body"]')!;
    this.scanInputEl = this.el.querySelector('[data-slot="scan-input"]')!;
    this.scanStatusEl = this.el.querySelector('[data-slot="scan-status"]')!;
    this.scanTableBodyEl = this.el.querySelector('[data-slot="scan-table-body"]')!;

    this.massCanvas = this.el.querySelector('[data-canvas="mass"]')!;
    this.budgetCanvas = this.el.querySelector('[data-canvas="budget"]')!;
    this.sfhCanvas = this.el.querySelector('[data-canvas="sfh"]')!;
    this.shmrCanvas = this.el.querySelector('[data-canvas="shmr"]')!;
    this.accretionCanvas = this.el.querySelector('[data-canvas="accretion"]')!;
    this.metalsCanvas = this.el.querySelector('[data-canvas="metals"]')!;
  }

  private bindEvents(): void {
    this.listenerAbortCtrl?.abort();
    const signal = (this.listenerAbortCtrl = new AbortController()).signal;
    this._unbindBackdropClick?.();
    this._unbindBackdropClick = bindBackdropClickGuard(this.el, () => this.close());

    this.el.querySelector('[data-action="close"]')?.addEventListener('click', () => this.close(), { signal });
    this.el
      .querySelector('[data-action="export-csv"]')
      ?.addEventListener('click', () => void this.handleExport('csv'), { signal });
    this.el
      .querySelector('[data-action="export-latex"]')
      ?.addEventListener('click', () => void this.handleExport('latex'), { signal });
    this.el
      .querySelector('[data-action="export-bibtex"]')
      ?.addEventListener('click', () => void this.handleExport('bibtex'), { signal });
    this.el
      .querySelector('[data-action="scan-dir"]')
      ?.addEventListener('click', () => void this.handleScanDir(), { signal });
    this.scanInputEl?.addEventListener(
      'keydown',
      (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          void this.handleScanDir();
        }
      },
      { signal },
    );

    this.el.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((btn) => {
      btn.addEventListener(
        'click',
        () => {
          const next = btn.dataset.tab;
          if (!isCosmoEvoTabId(next) || next === this.activeTab) return;
          this.activeTab = next;
          uisfx.play('select');
          this.syncTabButtons();
          this.scheduleRedraw();
        },
        { signal },
      );
    });

    // Redshift time-slider & Play/Pause controls
    this.epochSlider?.addEventListener(
      'input',
      () => {
        this.setEpochIndex(Number(this.epochSlider.value));
      },
      { signal },
    );
    this.playBtn?.addEventListener(
      'click',
      () => {
        if (this.isPlaying) {
          this.stopPlayback();
        } else {
          this.startPlayback();
        }
      },
      { signal },
    );
    this.el.querySelector('[data-action="step-prev"]')?.addEventListener(
      'click',
      () => {
        this.stopPlayback();
        this.setEpochIndex(Math.max(0, this.epochIdx - 1));
      },
      { signal },
    );
    this.el.querySelector('[data-action="step-next"]')?.addEventListener(
      'click',
      () => {
        this.stopPlayback();
        const maxIdx = this.data && this.data.steps.length > 0 ? this.data.steps.length - 1 : 89;
        this.setEpochIndex(Math.min(maxIdx, this.epochIdx + 1));
      },
      { signal },
    );
    this.el.querySelectorAll<HTMLButtonElement>('[data-jump-z]').forEach((btn) => {
      btn.addEventListener(
        'click',
        () => {
          this.stopPlayback();
          const targetZ = Number(btn.dataset.jumpZ ?? 0);
          this.jumpToRedshift(targetZ);
          uisfx.play('select');
        },
        { signal },
      );
    });

    this.presetSelect?.addEventListener(
      'change',
      () => {
        const id = this.presetSelect.value;
        if (isCosmoEvoPresetId(id)) {
          this.applyPreset(id);
        }
      },
      { signal },
    );

    const bindSlider = (
      key: keyof typeof COSMO_EVO_BOUNDS,
      fallback: number,
      onChange: (v: number) => void,
    ) => {
      const input = this.el.querySelector<HTMLInputElement>(`[data-slider="${key}"]`);
      if (!input) return;
      const [min, max] = COSMO_EVO_BOUNDS[key];
      input.addEventListener(
        'input',
        () => {
          const val = Number(input.value);
          if (!Number.isFinite(val)) return;
          onChange(clampFinite(val, min, max, fallback));
          this.syncSliderReadouts();
          this.scheduleFetch();
        },
        { signal },
      );
    };

    bindSlider('mvir', PRESET_DEFAULTS.fire2_m12i_mw.log10Mvir, (v) => {
      this.log10Mvir = v;
    });
    bindSlider('mshock', PRESET_DEFAULTS.fire2_m12i_mw.log10Mshock, (v) => {
      this.log10Mshock = v;
    });
    bindSlider('eta', PRESET_DEFAULTS.fire2_m12i_mw.etaM, (v) => {
      this.etaM = v;
    });
    bindSlider('agn', PRESET_DEFAULTS.fire2_m12i_mw.agnFeedback, (v) => {
      this.agnFeedback = v;
    });
    bindSlider('eject', PRESET_DEFAULTS.fire2_m12i_mw.agnEject, (v) => {
      this.agnEject = v;
    });
    bindSlider('burst', PRESET_DEFAULTS.fire2_m12i_mw.burstiness, (v) => {
      this.burstiness = v;
    });

    const bindToggle = (key: string, onChange: (c: boolean) => void) => {
      const cb = this.el.querySelector<HTMLInputElement>(`[data-toggle="${key}"]`);
      if (!cb) return;
      cb.addEventListener(
        'change',
        () => {
          onChange(cb.checked);
          uisfx.play(cb.checked ? 'toggle-on' : 'toggle-off');
          this.redrawActiveTab();
        },
        { signal },
      );
    };

    bindToggle('cursor', (c) => {
      this.showEpochCursor = c;
    });
    bindToggle('shock', (c) => {
      this.showShockMarker = c;
    });
    bindToggle('sfms', (c) => {
      this.showSfmsBands = c;
    });
    bindToggle('shmr', (c) => {
      this.showShmrBenchmarks = c;
    });

    const activateBenchRow = (target: EventTarget | null) => {
      const tr = (target as HTMLElement | null)?.closest<HTMLTableRowElement>('tr[data-preset]');
      if (!tr) return;
      const pid = tr.dataset.preset;
      if (isCosmoEvoPresetId(pid)) {
        this.applyPreset(pid);
      }
    };
    this.benchTableBodyEl?.addEventListener(
      'click',
      (e) => {
        activateBenchRow(e.target);
      },
      { signal },
    );
    this.benchTableBodyEl?.addEventListener('keydown', (e: KeyboardEvent) => {
      if (e.key === 'Enter' || e.key === ' ') {
        const tr = (e.target as HTMLElement | null)?.closest<HTMLTableRowElement>('tr[data-preset]');
        if (!tr) return;
        e.preventDefault();
        activateBenchRow(tr);
      }
    }, { signal });

    if (typeof ResizeObserver !== 'undefined') {
      const card = this.el.querySelector('.cosmo-evo-card');
      if (card) {
        this.resizeObserver = new ResizeObserver(() => {
          if (this.openFlag && !this.disposed && this.data) {
            this.redrawActiveTab();
          }
        });
        this._roTargetEl = card;
      }
    }

    this.syncSliderInputs();
  }

  private startPlayback(): void {
    if (this.disposed || !this.openFlag || !this.data || this.data.steps.length === 0) return;
    const maxIdx = this.data.steps.length - 1;
    if (this.epochIdx >= maxIdx) {
      this.epochIdx = 0;
    }
    this.isPlaying = true;
    if (this.playBtn) {
      this.playBtn.textContent = 'Pause';
      this.playBtn.classList.add('playing');
      this.playBtn.setAttribute('aria-pressed', 'true');
    }
    uisfx.play('toggle-on');
    if (this.playTimer !== null) {
      if (typeof window !== 'undefined' && typeof window.clearInterval === 'function') {
        window.clearInterval(this.playTimer);
      } else {
        clearInterval(this.playTimer);
      }
    }
    const setInt =
      typeof window !== 'undefined' && typeof window.setInterval === 'function'
        ? window.setInterval.bind(window)
        : setInterval;
    this.playTimer = setInt(() => {
      if (this.disposed || !this.openFlag || !this.data || this.data.steps.length === 0) {
        this.stopPlayback();
        return;
      }
      const next = this.epochIdx + 1;
      if (next >= this.data.steps.length) {
        this.setEpochIndex(this.data.steps.length - 1);
        this.stopPlayback();
        return;
      }
      this.setEpochIndex(next);
    }, 65) as unknown as number;
  }

  private stopPlayback(): void {
    if (this.playTimer !== null) {
      if (typeof window !== 'undefined' && typeof window.clearInterval === 'function') {
        window.clearInterval(this.playTimer);
      } else {
        clearInterval(this.playTimer);
      }
      this.playTimer = null;
    }
    this.isPlaying = false;
    if (this.playBtn) {
      this.playBtn.textContent = 'Play';
      this.playBtn.classList.remove('playing');
      this.playBtn.setAttribute('aria-pressed', 'false');
    }
  }

  private jumpToRedshift(targetZ: number): void {
    if (this.disposed || !this.data || this.data.steps.length === 0 || !Number.isFinite(targetZ)) return;
    let bestIdx = 0;
    let bestDiff = Infinity;
    this.data.steps.forEach((st, idx) => {
      if (!Number.isFinite(st.z)) return;
      const diff = Math.abs(st.z - targetZ);
      if (diff < bestDiff) {
        bestDiff = diff;
        bestIdx = idx;
      }
    });
    this.setEpochIndex(bestIdx);
  }

  private setEpochIndex(idx: number): void {
    if (this.disposed) return;
    const maxIdx = this.data ? Math.max(0, this.data.steps.length - 1) : 89;
    const safeIdx = Number.isFinite(idx) ? Math.round(idx) : 0;
    this.epochIdx = Math.max(0, Math.min(maxIdx, safeIdx));
    if (this.epochSlider) this.epochSlider.value = String(this.epochIdx);
    this.syncEpochReadout();
    this.renderKpis();
    this.redrawActiveTab();
  }

  private activeStep(): CosmoEvoStep | null {
    if (!this.data || this.data.steps.length === 0) return null;
    const idx = Math.max(0, Math.min(this.data.steps.length - 1, this.epochIdx));
    return this.data.steps[idx] ?? null;
  }

  private syncEpochReadout(): void {
    const st = this.activeStep();
    if (!st || !this.epochReadoutEl) return;
    this.epochReadoutEl.textContent = `z = ${fmtFixed(st.z, 2)}\u2003t = ${fmtFixed(st.t_univ_gyr, 2)} Gyr`;
  }

  private applyPreset(id: CosmoEvoPresetId): void {
    if (this.disposed || !isCosmoEvoPresetId(id)) return;
    const def = PRESET_DEFAULTS[id];
    this.preset = id;
    this.log10Mvir = def.log10Mvir;
    this.etaM = def.etaM;
    this.agnFeedback = def.agnFeedback;
    this.agnEject = def.agnEject;
    this.log10Mshock = def.log10Mshock;
    this.burstiness = def.burstiness;
    if (this.presetSelect) this.presetSelect.value = id;
    this.syncSliderInputs();
    uisfx.play('select');
    this.scheduleFetch();
  }

  private syncSliderInputs(): void {
    const def = PRESET_DEFAULTS.fire2_m12i_mw;
    this.log10Mvir = clampFinite(this.log10Mvir, COSMO_EVO_BOUNDS.mvir[0], COSMO_EVO_BOUNDS.mvir[1], def.log10Mvir);
    this.log10Mshock = clampFinite(this.log10Mshock, COSMO_EVO_BOUNDS.mshock[0], COSMO_EVO_BOUNDS.mshock[1], def.log10Mshock);
    this.etaM = clampFinite(this.etaM, COSMO_EVO_BOUNDS.eta[0], COSMO_EVO_BOUNDS.eta[1], def.etaM);
    this.agnFeedback = clampFinite(this.agnFeedback, COSMO_EVO_BOUNDS.agn[0], COSMO_EVO_BOUNDS.agn[1], def.agnFeedback);
    this.agnEject = clampFinite(this.agnEject, COSMO_EVO_BOUNDS.eject[0], COSMO_EVO_BOUNDS.eject[1], def.agnEject);
    this.burstiness = clampFinite(this.burstiness, COSMO_EVO_BOUNDS.burst[0], COSMO_EVO_BOUNDS.burst[1], def.burstiness);
    const setVal = (key: string, val: number) => {
      const el = this.el.querySelector<HTMLInputElement>(`[data-slider="${key}"]`);
      if (el) el.value = String(val);
    };
    setVal('mvir', this.log10Mvir);
    setVal('mshock', this.log10Mshock);
    setVal('eta', this.etaM);
    setVal('agn', this.agnFeedback);
    setVal('eject', this.agnEject);
    setVal('burst', this.burstiness);
    this.syncSliderReadouts();
  }

  private syncSliderReadouts(): void {
    const setText = (key: string, text: string) => {
      const el = this.el.querySelector<HTMLElement>(`[data-val="${key}"]`);
      if (el) el.textContent = text;
    };
    setText('mvir', fmtFixed(this.log10Mvir, 2));
    setText('mshock', fmtFixed(this.log10Mshock, 2));
    setText('eta', fmtFixed(this.etaM, 2));
    setText('agn', fmtFixed(this.agnFeedback, 2));
    setText('eject', fmtFixed(this.agnEject, 2));
    setText('burst', fmtFixed(this.burstiness, 2));
  }

  private syncTabButtons(): void {
    syncRovingTablistState(Array.from(this.el.querySelectorAll<HTMLButtonElement>('[data-tab]')), (btn) => btn.dataset.tab === this.activeTab);
    this.el.querySelectorAll<HTMLElement>('[data-panel]').forEach((panel) => {
      panel.classList.toggle('active', panel.dataset.panel === this.activeTab);
    });
  }

  private scheduleFetch(): void {
    if (this.disposed) return;
    if (this.fetchTimer !== null) {
      if (typeof window !== 'undefined' && typeof window.clearTimeout === 'function') {
        window.clearTimeout(this.fetchTimer);
      } else {
        clearTimeout(this.fetchTimer);
      }
      this.fetchTimer = null;
    }
    const setTimer =
      typeof window !== 'undefined' && typeof window.setTimeout === 'function'
        ? window.setTimeout.bind(window)
        : setTimeout;
    this.fetchTimer = setTimer(() => {
      this.fetchTimer = null;
      if (this.disposed) return;
      void this.refreshAll();
    }, 80) as unknown as number;
  }

  private buildPayload(): Record<string, unknown> {
    const def = PRESET_DEFAULTS.fire2_m12i_mw;
    return {
      preset: this.preset,
      log10_m_vir_z0: clampFinite(this.log10Mvir, COSMO_EVO_BOUNDS.mvir[0], COSMO_EVO_BOUNDS.mvir[1], def.log10Mvir),
      eta_m_norm: clampFinite(this.etaM, COSMO_EVO_BOUNDS.eta[0], COSMO_EVO_BOUNDS.eta[1], def.etaM),
      agn_feedback_strength: clampFinite(this.agnFeedback, COSMO_EVO_BOUNDS.agn[0], COSMO_EVO_BOUNDS.agn[1], def.agnFeedback),
      agn_eject_strength: clampFinite(this.agnEject, COSMO_EVO_BOUNDS.eject[0], COSMO_EVO_BOUNDS.eject[1], def.agnEject),
      log10_m_shock: clampFinite(this.log10Mshock, COSMO_EVO_BOUNDS.mshock[0], COSMO_EVO_BOUNDS.mshock[1], def.log10Mshock),
      burstiness: clampFinite(this.burstiness, COSMO_EVO_BOUNDS.burst[0], COSMO_EVO_BOUNDS.burst[1], def.burstiness),
    };
  }

  private renderColdSkeletons(): void {
    this.kpiStripEl.innerHTML = `<div style="grid-column:1/-1">${renderSkeletonLines({
      label: 'Loading cosmological halo assembly metrics',
      widths: [58, 86],
      includeTitle: true,
      compact: true,
    })}</div>`;
    this.benchTableBodyEl.innerHTML = `<tr><td colspan="11">${renderSkeletonCardStack({
      label: 'Loading baryon-cycle benchmarks',
      cards: [
        { titleWidth: 46, lineWidths: [84, 62], compact: true },
        { titleWidth: 38, lineWidths: [76, 54], compact: true },
      ],
    })}</td></tr>`;
  }

  private async refreshAll(): Promise<void> {
    if (this.disposed) return;
    this.abortCtrl?.abort();
    const ctrl = new AbortController();
    this.abortCtrl = ctrl;
    this.needsRefresh = false;
    const seq = ++this.reqSeq;
    if (this.statusEl) this.statusEl.textContent = 'Integrating…';
    if (!this.data) {
      this.renderColdSkeletons();
    }
    try {
      const resp = await fetch(`${API_BASE}/api/cosmo-evo/analyze`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: ctrl.signal,
        body: JSON.stringify(this.buildPayload()),
      });
      if (this.disposed || ctrl.signal.aborted || seq !== this.reqSeq) return;
      if (!resp.ok) {
        throw new Error(`Analyze HTTP ${resp.status}`);
      }
      const nextData = normalizeCosmoEvoResult(await resp.json(), this.preset);
      if (this.disposed || ctrl.signal.aborted || seq !== this.reqSeq) return;
      if (!nextData) {
        throw new Error('Invalid cosmological evolution response');
      }
      this.data = nextData;
      const maxIdx = Math.max(0, this.data.steps.length - 1);
      if (this.epochSlider) this.epochSlider.max = String(Math.max(1, maxIdx));
      this.epochIdx = Math.max(0, Math.min(maxIdx, this.epochIdx));
      if (this.epochSlider) this.epochSlider.value = String(this.epochIdx);

      const errPct = Number.isFinite(this.data.max_baryon_conservation_err)
        ? `\u2003\u0394b ${(this.data.max_baryon_conservation_err * 100).toFixed(3)}%`
        : '';
      const ms = Number.isFinite(this.data.elapsed_ms) ? `\u2003${this.data.elapsed_ms.toFixed(1)} ms` : '';
      if (this.statusEl) this.statusEl.textContent = `${this.data.steps.length} epochs${errPct}${ms}`;
      this.syncEpochReadout();
      this.renderKpis();
      this.renderBadges();
      this.renderBenchmarkTable();
      this.redrawActiveTab();
    } catch (err) {
      if (this.disposed || ctrl.signal.aborted || seq !== this.reqSeq) return;
      const errMsg = err instanceof Error ? err.message : String(err);
      if (this.statusEl) this.statusEl.textContent = 'Error';
      if (!this.data) {
        if (this.kpiStripEl) {
          this.kpiStripEl.innerHTML = `<div class="cosmo-evo-kpi" role="alert" style="grid-column:1/-1"><span class="cosmo-evo-kpi-label">Status</span><span class="cosmo-evo-kpi-sub">${escapeHtml(errMsg)}</span></div>`;
        }
        if (this.benchTableBodyEl) {
          this.benchTableBodyEl.innerHTML = `<tr><td colspan="11" class="cosmo-evo-empty-cell cosmo-evo-err-cell">${escapeHtml(errMsg)}</td></tr>`;
        }
      }
      this.opts.onNotify?.('Cosmological Assembly API Error', errMsg);
    } finally {
      if (this.abortCtrl === ctrl) this.abortCtrl = null;
    }
  }

  private async handleScanDir(): Promise<void> {
    if (this.disposed || !this.scanInputEl) return;
    const dir = this.scanInputEl.value.trim();
    if (!dir) {
      if (this.scanStatusEl) this.scanStatusEl.textContent = 'Enter a directory path';
      return;
    }
    this.scanAbortCtrl?.abort();
    const ctrl = new AbortController();
    this.scanAbortCtrl = ctrl;
    const seq = ++this.scanReqSeq;
    if (this.scanStatusEl) this.scanStatusEl.textContent = 'Scanning…';
    if (this.scanTableBodyEl) {
      this.scanTableBodyEl.innerHTML = `<tr><td colspan="7">${renderSkeletonCardStack({
        label: 'Scanning local simulation snapshots',
        cards: [
          { titleWidth: 48, lineWidths: [82, 60], compact: true },
          { titleWidth: 36, lineWidths: [70], compact: true },
        ],
      })}</td></tr>`;
    }
    try {
      const resp = await fetch(`${API_BASE}/api/cosmo-evo/scan-dir`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: ctrl.signal,
        body: JSON.stringify({ directory: dir }),
      });
      if (this.disposed || ctrl.signal.aborted || seq !== this.scanReqSeq) return;
      let rawJson: unknown = null;
      try {
        rawJson = await resp.json();
      } catch {
        rawJson = null;
      }
      if (this.disposed || ctrl.signal.aborted || seq !== this.scanReqSeq) return;
      if (!resp.ok) {
        const serverErr = isRecord(rawJson) && typeof rawJson.error === 'string' ? rawJson.error : '';
        throw new Error(serverErr || `HTTP ${resp.status}`);
      }
      const parsed = normalizeSnapshotScanResult(rawJson);
      if (!parsed) {
        throw new Error('Invalid snapshot scan response');
      }
      this.scanResult = parsed;
      this.renderScanTable();
      uisfx.play('select');
    } catch (err) {
      if (this.disposed || ctrl.signal.aborted || seq !== this.scanReqSeq) return;
      const errMsg = err instanceof Error ? err.message : String(err);
      if (this.scanStatusEl) this.scanStatusEl.textContent = 'Scan rejected / failed';
      if (this.scanTableBodyEl) {
        this.scanTableBodyEl.innerHTML = `
        <tr>
          <td colspan="7" class="cosmo-evo-empty-cell cosmo-evo-err-cell">${escapeHtml(errMsg)}</td>
        </tr>
      `;
      }
    } finally {
      if (this.scanAbortCtrl === ctrl) this.scanAbortCtrl = null;
    }
  }

  private renderScanTable(): void {
    const r = this.scanResult;
    if (!r || !this.scanTableBodyEl) return;
    if (this.scanStatusEl) {
      this.scanStatusEl.textContent = `${fmtFixed(r.matched_count, 0)} snapshots\u2003${r.detected_suite}\u2003${fmtFixed(r.total_size_mb, 2)} MB`;
    }
    if (r.entries.length === 0) {
      this.scanTableBodyEl.innerHTML = `
        <tr>
          <td colspan="7" class="cosmo-evo-empty-cell">
            Scanned ${fmtFixed(r.total_scanned, 0)} entries in directory; no matching HDF5 snapshot sequence found.
          </td>
        </tr>
      `;
      return;
    }
    this.scanTableBodyEl.innerHTML = r.entries
      .map(
        (e) => `
          <tr>
            <td class="mono">#${fmtFixed(e.epoch_order, 0)}</td>
            <td class="mono"><strong>${fmtFixed(e.snap_num, 0)}</strong></td>
            <td class="mono">${escapeHtml(e.filename)}</td>
            <td>${e.is_dir ? 'Multi-file Dir' : 'HDF5 File'}</td>
            <td class="mono">${fmtFixed(e.size_mb, 2)}</td>
            <td><strong>${escapeHtml(e.format_guess)}</strong></td>
            <td class="mono">${fmtFixed(e.approx_z, 2)}</td>
          </tr>
        `,
      )
      .join('');
  }

  private async handleExport(format: 'csv' | 'latex' | 'bibtex'): Promise<void> {
    if (this.disposed) return;
    this.exportAbortCtrl?.abort();
    const ctrl = new AbortController();
    this.exportAbortCtrl = ctrl;
    try {
      const resp = await fetch(`${API_BASE}/api/cosmo-evo/export`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: ctrl.signal,
        body: JSON.stringify({
          format,
          params: this.buildPayload(),
        }),
      });
      if (this.disposed || ctrl.signal.aborted) return;
      if (!resp.ok) throw new Error(`Export HTTP ${resp.status}`);
      const json = (await resp.json()) as unknown;
      if (this.disposed || ctrl.signal.aborted) return;
      if (!isRecord(json) || typeof json.content !== 'string' || json.content.length === 0) {
        throw new Error('Empty or invalid export payload');
      }
      const ext = format === 'latex' ? 'tex' : format === 'bibtex' ? 'bib' : 'csv';
      const filename =
        typeof json.filename === 'string' && json.filename.trim()
          ? json.filename
          : `cosmo_evolution.${ext}`;
      const fmtLabel = typeof json.format === 'string' && json.format.trim() ? json.format : format;
      const mime = format === 'csv' ? 'text/csv;charset=utf-8' : 'text/plain;charset=utf-8';
      downloadTextFile(json.content, filename, mime);
      uisfx.play('click');
      this.opts.onNotify?.(
        `Exported ${filename}`,
        `Cosmological Assembly (${fmtLabel.toUpperCase()})`,
      );
    } catch (err) {
      if (this.disposed || ctrl.signal.aborted) return;
      const errMsg = err instanceof Error ? err.message : String(err);
      this.opts.onNotify?.('Export failed', errMsg);
    } finally {
      if (this.exportAbortCtrl === ctrl) this.exportAbortCtrl = null;
    }
  }

  private renderBadges(): void {
    const d = this.data;
    if (!d) return;
    const setBadge = (slot: string, html: string) => {
      const el = this.el.querySelector<HTMLElement>(`[data-slot="${slot}"]`);
      if (el) el.innerHTML = html;
    };
    const shockStr =
      d.z_shock_crossing !== null && Number.isFinite(d.z_shock_crossing)
        ? `<i>z</i><sub>shock</sub> = ${d.z_shock_crossing.toFixed(2)}`
        : 'Pure Cold Mode';
    const quenchStr =
      d.z_quench !== null && Number.isFinite(d.z_quench)
        ? `Quenched at <i>z</i> = ${d.z_quench.toFixed(2)}`
        : 'Star-Forming to <i>z</i> = 0';
    const lastStep = d.steps.length > 0 ? d.steps[d.steps.length - 1] : null;
    setBadge('badge-mass', `${escapeHtml(d.suite)}\u2003${shockStr}`);
    setBadge('badge-budget', `Retained ${fmtPct(d.final_f_baryon_halo_over_fb, 0)} of <i>f</i><sub>b</sub>`);
    setBadge('badge-sfh', `${quenchStr}\u2003Peak ${formatSfr(d.peak_sfr_msun_yr)} M<sub>⊙</sub>/yr`);
    setBadge('badge-shmr', `SHMR(0) = ${fmtPct(lastStep?.shmr_fstar, 1)}`);
    setBadge('badge-accretion', `<i>f</i><sub>cold</sub>(0) = ${fmtPct(d.final_f_cold, 0)}\u2003log <i>M</i><sub>shock</sub> = ${fmtFixed(d.log10_m_shock, 2)}`);
    setBadge('badge-metals', `<i>f</i><sub>Z</sub>(0) = ${fmtPct(d.final_f_z_retained, 0)} vs. Peeples+14 (72%)`);
  }

  private renderKpis(): void {
    const d = this.data;
    const st = this.activeStep();
    if (!d || !st || !this.kpiStripEl) return;

    const coldClass = Number.isFinite(st.f_cold) && st.f_cold > 0.5 ? 'cosmo-evo-kpi-cool' : 'cosmo-evo-kpi-warm';
    const sfState = st.is_quenched ? 'Quenched' : 'Star-Forming';
    const sfClass = st.is_quenched ? 'cosmo-evo-kpi-warm' : 'cosmo-evo-kpi-good';
    const deltaSsfr = Number.isFinite(st.delta_log_ssfr_s14)
      ? `${st.delta_log_ssfr_s14 >= 0 ? '+' : '\u2212'}${Math.abs(st.delta_log_ssfr_s14).toFixed(2)} dex`
      : 'N/A';

    this.kpiStripEl.innerHTML = `
      <div class="cosmo-evo-kpi cosmo-evo-kpi-accent">
        <span class="cosmo-evo-kpi-label">Active Epoch (<i>z</i>\u2003<i>t</i><sub>univ</sub>)</span>
        <span class="cosmo-evo-kpi-val mono"><i>z</i> = ${fmtFixed(st.z, 2)}</span>
        <span class="cosmo-evo-kpi-sub mono">${fmtFixed(st.t_univ_gyr, 2)} Gyr\u2003LB ${fmtFixed(st.lookback_gyr, 2)} Gyr</span>
      </div>
      <div class="cosmo-evo-kpi">
        <span class="cosmo-evo-kpi-label">Virial Halo Mass <i>M</i><sub>vir</sub></span>
        <span class="cosmo-evo-kpi-val mono">${formatMassCompact(st.m_vir_msun)} M<sub>⊙</sub></span>
        <span class="cosmo-evo-kpi-sub mono"><i>R</i><sub>vir</sub> ${fmtFixed(st.r_vir_kpc, 0)} kpc\u2003<i>V</i><sub>vir</sub> ${fmtFixed(st.v_vir_kms, 0)} km/s</span>
      </div>
      <div class="cosmo-evo-kpi">
        <span class="cosmo-evo-kpi-label">Stellar Mass <i>M</i><sub>★</sub> &amp; SHMR</span>
        <span class="cosmo-evo-kpi-val mono">${formatMassCompact(st.m_star_msun)} M<sub>⊙</sub></span>
        <span class="cosmo-evo-kpi-sub mono">SHMR ${fmtPct(st.shmr_fstar, 1)}\u2003<i>M</i><sub>BH</sub> 10<sup>${fmtFixed(st.log10_m_bh, 1)}</sup></span>
      </div>
      <div class="cosmo-evo-kpi ${sfClass}">
        <span class="cosmo-evo-kpi-label">SFR &amp; SFMS Offset</span>
        <span class="cosmo-evo-kpi-val mono">${formatSfr(st.sfr_msun_yr)} M<sub>⊙</sub>/yr</span>
        <span class="cosmo-evo-kpi-sub mono">${sfState}\u2003ΔsSFR ${deltaSsfr}</span>
      </div>
      <div class="cosmo-evo-kpi ${coldClass}">
        <span class="cosmo-evo-kpi-label">Cold-Stream Fraction <i>f</i><sub>cold</sub></span>
        <span class="cosmo-evo-kpi-val mono">${fmtPct(st.f_cold, 1)}</span>
        <span class="cosmo-evo-kpi-sub mono"><i>T</i><sub>vir</sub> 10<sup>${fmtFixed(st.log10_t_vir_k, 2)}</sup> K\u2003Γ = ${fmtFixed(st.gamma_acc, 2)}</span>
      </div>
      <div class="cosmo-evo-kpi">
        <span class="cosmo-evo-kpi-label">Halo Baryons &amp; Metals</span>
        <span class="cosmo-evo-kpi-val mono">${fmtPct(st.f_baryon_halo_over_fb, 1)} <i>f</i><sub>b</sub></span>
        <span class="cosmo-evo-kpi-sub mono"><i>f</i><sub>Z</sub> ${fmtPct(st.f_z_retained, 0)}\u2003<i>Z</i><sub>CGM</sub> ${fmtFixed(st.z_cgm_solar, 2)} Z<sub>⊙</sub></span>
      </div>
    `;
  }

  private renderBenchmarkTable(): void {
    const d = this.data;
    if (!d || !this.benchTableBodyEl) return;
    this.benchTableBodyEl.innerHTML = d.preset_comparison
      .map((row) => {
        const active = row.preset_id === d.preset_id ? 'cosmo-evo-row-highlight' : '';
        const zqStr = row.z_quench !== null && Number.isFinite(row.z_quench) ? row.z_quench.toFixed(2) : 'SF';
        const zqCls = row.z_quench !== null && Number.isFinite(row.z_quench) ? 'cosmo-evo-sig-warn' : 'cosmo-evo-sig-good';
        return `
          <tr class="cosmo-evo-bench-click ${active}" data-preset="${escapeHtml(row.preset_id)}" data-cursor="pointer" tabindex="0" role="button" aria-pressed="${Boolean(active)}">
            <td><strong>${escapeHtml(row.name)}</strong></td>
            <td>${escapeHtml(row.suite)}</td>
            <td class="mono">${fmtFixed(row.log10_m_vir_z0, 2)}</td>
            <td class="mono"><strong>${fmtFixed(row.log10_m_star_z0, 2)}</strong></td>
            <td class="mono">${formatSfr(row.sfr_z0)}</td>
            <td class="mono ${zqCls}"><strong>${zqStr}</strong></td>
            <td class="mono">${fmtPct(row.f_cold_z0, 0)}</td>
            <td class="mono">${fmtPct(row.f_baryon_halo_over_fb, 0)}</td>
            <td class="mono">${fmtPct(row.f_cgm_hot_z0, 0)}</td>
            <td class="mono">${fmtPct(row.f_z_retained_z0, 0)}</td>
            <td class="mono">${fmtPct(row.shmr_z0, 1)}</td>
          </tr>
        `;
      })
      .join('');
  }

  private redrawActiveTab(): void {
    if (!this.data || this.disposed) return;
    if (this.activeTab === 'assembly') {
      this.drawMassAssemblyCanvas();
      this.drawBaryonBudgetCanvas();
    } else if (this.activeTab === 'sfh') {
      this.drawSfhCanvas();
      this.drawShmrCanvas();
    } else if (this.activeTab === 'accretion') {
      this.drawAccretionCanvas();
      this.drawMetalsCanvas();
    }
  }

  // Helper: Draw top redshift axis ticks corresponding to cosmic time x-axis
  private drawTopRedshiftAxis(
    ctx: CanvasRenderingContext2D,
    steps: CosmoEvoStep[],
    toX: (t: number) => number,
    padT: number,
    t: PlotTheme,
  ): void {
    if (steps.length === 0) return;
    const zTicks = [6, 3, 2, 1, 0.5, 0];
    ctx.strokeStyle = t.border;
    ctx.fillStyle = t.textMuted;
    ctx.font = `500 9.5px ${UI_SANS}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    for (const zt of zTicks) {
      let best: CosmoEvoStep | null = null;
      let bestD = Infinity;
      for (const s of steps) {
        if (!Number.isFinite(s.z) || !Number.isFinite(s.t_univ_gyr)) continue;
        const diff = Math.abs(s.z - zt);
        if (diff < bestD) {
          bestD = diff;
          best = s;
        }
      }
      if (!best) continue;
      const gx = toX(best.t_univ_gyr);
      ctx.beginPath();
      ctx.moveTo(gx, padT);
      ctx.lineTo(gx, padT + 4);
      ctx.stroke();
      ctx.fillText(`z=${zt === 0.5 ? '0.5' : zt}`, gx, padT - 3);
    }
  }

  // Helper: Draw live epoch vertical cursor line
  private drawEpochCursorLine(
    ctx: CanvasRenderingContext2D,
    x: number,
    padT: number,
    ph: number,
    t: PlotTheme,
  ): void {
    if (!this.showEpochCursor) return;
    ctx.save();
    ctx.strokeStyle = t.accent;
    ctx.lineWidth = 1.6;
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    ctx.moveTo(x, padT);
    ctx.lineTo(x, padT + ph);
    ctx.stroke();
    ctx.restore();
  }

  // ==========================================================================
  // Tab 1 Left: Multiphase Halo Mass Assembly log10(M / M_sun) vs Cosmic Time
  // ==========================================================================
  private drawMassAssemblyCanvas(): void {
    const d = this.data;
    const active = this.activeStep();
    if (!d || !active) return;
    const setup = setupHiDpiCanvas(this.massCanvas);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const t = getPlotTheme();

    ctx.fillStyle = t.panelBg;
    ctx.fillRect(0, 0, w, h);

    const pad = { l: 56, r: 22, t: 28, b: 44 };
    const pw = w - pad.l - pad.r;
    const ph = h - pad.t - pad.b;

    const tMin = 0.0;
    const tMax = 14.0;
    const safeActualLogMvir = Number.isFinite(d.actual_log10_m_vir_z0) ? d.actual_log10_m_vir_z0 : 12.4;
    const yMax = Math.max(13, Math.min(18, Math.ceil(Math.max(12.8, safeActualLogMvir + 0.4))));
    const yMin = Math.max(6.5, yMax - 5.8);

    const toX = (tg: number) => pad.l + ((tg - tMin) / (tMax - tMin)) * pw;
    const toY = (lm: number) => pad.t + ((yMax - lm) / (yMax - yMin)) * ph;

    // Grid
    ctx.strokeStyle = t.grid;
    ctx.lineWidth = 1;
    for (let tg = 2; tg <= 12; tg += 2) {
      const gx = toX(tg);
      ctx.beginPath();
      ctx.moveTo(gx, pad.t);
      ctx.lineTo(gx, pad.t + ph);
      ctx.stroke();
    }
    for (let lm = Math.ceil(yMin); lm <= Math.floor(yMax); lm += 1) {
      const gy = toY(lm);
      ctx.beginPath();
      ctx.moveTo(pad.l, gy);
      ctx.lineTo(pad.l + pw, gy);
      ctx.stroke();
    }

    ctx.save();
    ctx.beginPath();
    ctx.rect(pad.l, pad.t, pw, ph);
    ctx.clip();

    // Dekel & Birnboim M_shock horizontal line
    if (this.showShockMarker && Number.isFinite(d.log10_m_shock)) {
      const sy = toY(d.log10_m_shock);
      ctx.save();
      ctx.strokeStyle = t.rose;
      ctx.lineWidth = 1.25;
      ctx.setLineDash([6, 4]);
      ctx.beginPath();
      ctx.moveTo(pad.l, sy);
      ctx.lineTo(pad.l + pw, sy);
      ctx.stroke();
      ctx.restore();
      drawMathText(
        ctx,
        `M_{shock} (Dekel+06) = 10^{${d.log10_m_shock.toFixed(1)}}`,
        pad.l + 8,
        Math.max(pad.t + 16, sy - 6),
        { align: 'left', baseline: 'bottom', size: 10, weight: 600, color: t.rose, family: UI_SANS },
      );
    }

    const series: Array<{
      label: string;
      color: string;
      width: number;
      dash?: number[];
      get: (s: CosmoEvoStep) => number;
    }> = [
      { label: 'M_{vir}', color: t.text, width: 2.5, get: (s) => s.log10_m_vir },
      { label: 'M_{CGM,hot}', color: t.orange, width: 2.1, get: (s) => s.log10_m_cgm_hot },
      { label: 'M_{CGM,cool}', color: t.cyan, width: 2.1, get: (s) => s.log10_m_cgm_cool },
      { label: 'M_{★}', color: t.violet, width: 2.3, get: (s) => s.log10_m_star },
      { label: 'M_{ISM}', color: t.emerald, width: 1.9, get: (s) => s.log10_m_ism },
      { label: 'M_{eject}', color: t.slate, width: 1.6, dash: [4, 3], get: (s) => s.log10_m_eject },
    ];

    for (const ser of series) {
      ctx.save();
      ctx.strokeStyle = ser.color;
      ctx.lineWidth = ser.width;
      if (ser.dash) ctx.setLineDash(ser.dash);
      ctx.beginPath();
      let started = false;
      for (const s of d.steps) {
        const val = ser.get(s);
        if (!Number.isFinite(s.t_univ_gyr) || !Number.isFinite(val)) {
          started = false;
          continue;
        }
        const x = toX(s.t_univ_gyr);
        const y = toY(val);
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

    // Live epoch vertical cursor + highlighted dots
    const cx = toX(active.t_univ_gyr);
    this.drawEpochCursorLine(ctx, cx, pad.t, ph, t);
    if (this.showEpochCursor) {
      for (const ser of series) {
        const val = ser.get(active);
        if (!Number.isFinite(val)) continue;
        const cy = toY(val);
        if (cy >= pad.t && cy <= pad.t + ph) {
          ctx.fillStyle = ser.color;
          ctx.strokeStyle = t.panelBg;
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.arc(cx, cy, 4.0, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        }
      }
    }

    ctx.restore();

    // Axes frame
    ctx.strokeStyle = t.border;
    ctx.lineWidth = 1;
    ctx.strokeRect(pad.l, pad.t, pw, ph);
    this.drawTopRedshiftAxis(ctx, d.steps, toX, pad.t, t);

    // X ticks
    ctx.fillStyle = t.textSec;
    ctx.font = `500 10.5px ${UI_SANS}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (let tg = 0; tg <= 14; tg += 2) {
      ctx.fillText(`${tg}`, toX(tg), pad.t + ph + 6);
    }
    drawMathText(ctx, 'Cosmic Time t [Gyr]', pad.l + pw / 2, h - 12, {
      align: 'center',
      size: 11,
      weight: 600,
      color: t.text,
      family: UI_SANS,
    });

    // Y ticks
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (let lm = Math.ceil(yMin); lm <= Math.floor(yMax); lm += 1) {
      ctx.fillText(`${lm}`, pad.l - 7, toY(lm));
    }
    ctx.save();
    ctx.translate(15, pad.t + ph / 2);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'log₁₀(M / M_{⊙})', 0, 0, {
      align: 'center',
      baseline: 'middle',
      size: 11,
      weight: 600,
      color: t.text,
      family: UI_SANS,
    });
    ctx.restore();

    // Compact legend box (bottom-right)
    const lx = pad.l + pw - 208;
    const ly = pad.t + ph - 66;
    ctx.fillStyle = t.isLight ? 'rgba(255,255,255,0.94)' : 'rgba(13,16,23,0.90)';
    ctx.strokeStyle = t.border;
    ctx.lineWidth = 1;
    ctx.fillRect(lx, ly, 200, 58);
    ctx.strokeRect(lx, ly, 200, 58);
    series.forEach((ser, idx) => {
      const col = idx % 2;
      const row = Math.floor(idx / 2);
      const ix = lx + 10 + col * 98;
      const iy = ly + 13 + row * 17;
      ctx.save();
      ctx.strokeStyle = ser.color;
      ctx.lineWidth = 2.2;
      if (ser.dash) ctx.setLineDash(ser.dash);
      ctx.beginPath();
      ctx.moveTo(ix, iy);
      ctx.lineTo(ix + 15, iy);
      ctx.stroke();
      ctx.restore();
      drawMathText(ctx, ser.label, ix + 20, iy, {
        align: 'left',
        baseline: 'middle',
        size: 10,
        weight: 600,
        color: t.textSec,
        family: UI_SANS,
      });
    });
  }

  // ==========================================================================
  // Tab 1 Right: Stacked Baryon Budget Fractions vs Cosmic f_b
  // ==========================================================================
  private drawBaryonBudgetCanvas(): void {
    const d = this.data;
    const active = this.activeStep();
    if (!d || !active) return;
    const setup = setupHiDpiCanvas(this.budgetCanvas);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const t = getPlotTheme();

    ctx.fillStyle = t.panelBg;
    ctx.fillRect(0, 0, w, h);

    const pad = { l: 56, r: 22, t: 28, b: 44 };
    const pw = w - pad.l - pad.r;
    const ph = h - pad.t - pad.b;

    const toX = (tg: number) => pad.l + (tg / 14.0) * pw;
    const toY = (frac: number) => pad.t + (1.0 - frac / 1.05) * ph;

    ctx.save();
    ctx.beginPath();
    ctx.rect(pad.l, pad.t, pw, ph);
    ctx.clip();

    const layers: Array<{
      label: string;
      color: string;
      fill: string;
      get: (s: CosmoEvoStep) => number;
    }> = [
      {
        label: 'Stars M_{★}',
        color: t.violet,
        fill: t.isLight ? 'rgba(109, 40, 217, 0.52)' : 'rgba(167, 139, 250, 0.55)',
        get: (s) => s.f_star,
      },
      {
        label: 'Cold ISM',
        color: t.emerald,
        fill: t.isLight ? 'rgba(21, 128, 61, 0.50)' : 'rgba(74, 222, 128, 0.52)',
        get: (s) => s.f_ism,
      },
      {
        label: 'Cool CGM',
        color: t.cyan,
        fill: t.isLight ? 'rgba(3, 105, 161, 0.45)' : 'rgba(56, 189, 248, 0.48)',
        get: (s) => s.f_cgm_cool,
      },
      {
        label: 'Hot CGM / ICM',
        color: t.orange,
        fill: t.isLight ? 'rgba(194, 65, 12, 0.44)' : 'rgba(251, 146, 60, 0.48)',
        get: (s) => s.f_cgm_hot,
      },
      {
        label: 'Ejected IGM',
        color: t.slate,
        fill: t.isLight ? 'rgba(71, 85, 105, 0.28)' : 'rgba(148, 163, 184, 0.30)',
        get: (s) => s.f_eject,
      },
    ];

    const cumPrev = new Array<number>(d.steps.length).fill(0);
    for (const layer of layers) {
      const cumNext = d.steps.map((s, i) => {
        const v = layer.get(s);
        return Math.min(1.04, cumPrev[i] + (Number.isFinite(v) ? Math.max(0, v) : 0));
      });
      ctx.fillStyle = layer.fill;
      ctx.beginPath();
      d.steps.forEach((s, i) => {
        const x = toX(s.t_univ_gyr);
        const y = toY(cumNext[i]);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      for (let i = d.steps.length - 1; i >= 0; i--) {
        ctx.lineTo(toX(d.steps[i].t_univ_gyr), toY(cumPrev[i]));
      }
      ctx.closePath();
      ctx.fill();

      ctx.strokeStyle = layer.color;
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      d.steps.forEach((s, i) => {
        const x = toX(s.t_univ_gyr);
        const y = toY(cumNext[i]);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();

      for (let i = 0; i < cumPrev.length; i++) cumPrev[i] = cumNext[i];
    }

    // Cosmic f_b = 1.00 reference line
    const yOne = toY(1.0);
    ctx.save();
    ctx.strokeStyle = t.text;
    ctx.lineWidth = 1.4;
    ctx.setLineDash([5, 4]);
    ctx.beginPath();
    ctx.moveTo(pad.l, yOne);
    ctx.lineTo(pad.l + pw, yOne);
    ctx.stroke();
    ctx.restore();
    drawMathText(ctx, 'Cosmic f_{b} = 0.156 (100% Closure)', pad.l + 8, yOne - 4, {
      align: 'left',
      baseline: 'bottom',
      size: 10,
      weight: 600,
      color: t.text,
      family: UI_SANS,
    });

    // Live epoch cursor
    this.drawEpochCursorLine(ctx, toX(active.t_univ_gyr), pad.t, ph, t);
    ctx.restore();

    // Frame & axes
    ctx.strokeStyle = t.border;
    ctx.lineWidth = 1;
    ctx.strokeRect(pad.l, pad.t, pw, ph);
    this.drawTopRedshiftAxis(ctx, d.steps, toX, pad.t, t);

    ctx.fillStyle = t.textSec;
    ctx.font = `500 10.5px ${UI_SANS}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (let tg = 0; tg <= 14; tg += 2) {
      ctx.fillText(`${tg}`, toX(tg), pad.t + ph + 6);
    }
    drawMathText(ctx, 'Cosmic Time t [Gyr]', pad.l + pw / 2, h - 12, {
      align: 'center',
      size: 11,
      weight: 600,
      color: t.text,
      family: UI_SANS,
    });

    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (let f = 0; f <= 1.001; f += 0.2) {
      ctx.fillText(`${Math.round(f * 100)}%`, pad.l - 7, toY(f));
    }
    ctx.save();
    ctx.translate(15, pad.t + ph / 2);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'Fraction of Cosmic Baryon Budget f_{b} M_{vir}', 0, 0, {
      align: 'center',
      size: 11,
      weight: 600,
      color: t.text,
      family: UI_SANS,
    });
    ctx.restore();

    // Compact legend at top-right inside plot
    const lx = pad.l + pw - 142;
    const ly = pad.t + 16;
    ctx.fillStyle = t.isLight ? 'rgba(255,255,255,0.94)' : 'rgba(13,16,23,0.90)';
    ctx.strokeStyle = t.border;
    ctx.fillRect(lx, ly, 134, 94);
    ctx.strokeRect(lx, ly, 134, 94);
    [...layers].reverse().forEach((layer, idx) => {
      const iy = ly + 13 + idx * 17;
      ctx.fillStyle = layer.fill;
      ctx.strokeStyle = layer.color;
      ctx.lineWidth = 1.2;
      ctx.fillRect(lx + 8, iy - 5, 12, 10);
      ctx.strokeRect(lx + 8, iy - 5, 12, 10);
      drawMathText(ctx, layer.label, lx + 26, iy, {
        align: 'left',
        baseline: 'middle',
        size: 10,
        weight: 600,
        color: t.textSec,
        family: UI_SANS,
      });
    });
  }

  // ==========================================================================
  // Tab 2 Left: Star Formation History SFR(t) vs Speagle+14 / Popesso+23 SFMS
  // ==========================================================================
  private drawSfhCanvas(): void {
    const d = this.data;
    const active = this.activeStep();
    if (!d || !active) return;
    const setup = setupHiDpiCanvas(this.sfhCanvas);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const t = getPlotTheme();

    ctx.fillStyle = t.panelBg;
    ctx.fillRect(0, 0, w, h);

    const pad = { l: 58, r: 22, t: 28, b: 44 };
    const pw = w - pad.l - pad.r;
    const ph = h - pad.t - pad.b;

    const safePeakSfr = Number.isFinite(d.peak_sfr_msun_yr) ? d.peak_sfr_msun_yr : 1.0;
    const maxLogSfr = Math.max(
      1.6,
      Math.min(6.0, Math.ceil(Math.log10(Math.max(1.0, safePeakSfr)) + 0.6)),
    );
    const minLogSfr = maxLogSfr - 4.8;

    const toX = (tg: number) => pad.l + (tg / 14.0) * pw;
    const toY = (lsfr: number) => pad.t + ((maxLogSfr - lsfr) / (maxLogSfr - minLogSfr)) * ph;

    // Grid
    ctx.strokeStyle = t.grid;
    ctx.lineWidth = 1;
    for (let tg = 2; tg <= 12; tg += 2) {
      ctx.beginPath();
      ctx.moveTo(toX(tg), pad.t);
      ctx.lineTo(toX(tg), pad.t + ph);
      ctx.stroke();
    }
    for (let ls = Math.ceil(minLogSfr); ls <= Math.floor(maxLogSfr); ls += 1) {
      ctx.beginPath();
      ctx.moveTo(pad.l, toY(ls));
      ctx.lineTo(pad.l + pw, toY(ls));
      ctx.stroke();
    }

    ctx.save();
    ctx.beginPath();
    ctx.rect(pad.l, pad.t, pw, ph);
    ctx.clip();

    // Speagle+14 SFMS +-0.3 dex band & curve
    if (this.showSfmsBands) {
      const s14Steps = d.steps.filter(
        (s) => Number.isFinite(s.t_univ_gyr) && Number.isFinite(s.sfms_speagle14_sfr),
      );
      if (s14Steps.length > 0) {
        ctx.fillStyle = t.isLight ? 'rgba(3, 105, 161, 0.12)' : 'rgba(56, 189, 248, 0.14)';
        ctx.beginPath();
        s14Steps.forEach((s, i) => {
          const x = toX(s.t_univ_gyr);
          const y = toY(Math.log10(Math.max(1e-5, s.sfms_speagle14_sfr)) + 0.3);
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        });
        for (let i = s14Steps.length - 1; i >= 0; i--) {
          const s = s14Steps[i];
          ctx.lineTo(
            toX(s.t_univ_gyr),
            toY(Math.log10(Math.max(1e-5, s.sfms_speagle14_sfr)) - 0.3),
          );
        }
        ctx.closePath();
        ctx.fill();

        // Speagle+14 median
        ctx.strokeStyle = t.cyan;
        ctx.lineWidth = 1.6;
        ctx.setLineDash([5, 3]);
        ctx.beginPath();
        s14Steps.forEach((s, i) => {
          const x = toX(s.t_univ_gyr);
          const y = toY(Math.log10(Math.max(1e-5, s.sfms_speagle14_sfr)));
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        });
        ctx.stroke();
      }

      // Popesso+23 bent SFMS
      ctx.strokeStyle = t.violet;
      ctx.lineWidth = 1.5;
      ctx.setLineDash([2, 3]);
      ctx.beginPath();
      let p23Started = false;
      for (const s of d.steps) {
        if (!Number.isFinite(s.t_univ_gyr) || !Number.isFinite(s.sfms_popesso23_sfr)) {
          p23Started = false;
          continue;
        }
        const x = toX(s.t_univ_gyr);
        const y = toY(Math.log10(Math.max(1e-5, s.sfms_popesso23_sfr)));
        if (!p23Started) {
          ctx.moveTo(x, y);
          p23Started = true;
        } else {
          ctx.lineTo(x, y);
        }
      }
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Evolving Quenching Threshold SFR_q(t) = 0.2 M_star / t_H(z)
    ctx.strokeStyle = t.rose;
    ctx.lineWidth = 1.35;
    ctx.setLineDash([6, 4]);
    ctx.beginPath();
    let qStarted = false;
    for (const s of d.steps) {
      if (
        !Number.isFinite(s.t_univ_gyr) ||
        !Number.isFinite(s.t_hubble_gyr) ||
        s.t_hubble_gyr <= 0 ||
        !Number.isFinite(s.m_star_msun)
      ) {
        qStarted = false;
        continue;
      }
      const sfrQ = Math.max(1e-5, (0.2 / s.t_hubble_gyr) * s.m_star_msun * 1e-9);
      const x = toX(s.t_univ_gyr);
      const y = toY(Math.log10(sfrQ));
      if (!qStarted) {
        ctx.moveTo(x, y);
        qStarted = true;
      } else {
        ctx.lineTo(x, y);
      }
    }
    ctx.stroke();
    ctx.setLineDash([]);

    // Active Model SFR(t)
    ctx.strokeStyle = t.emerald;
    ctx.lineWidth = 2.6;
    ctx.beginPath();
    let sfrStarted = false;
    for (const s of d.steps) {
      if (!Number.isFinite(s.t_univ_gyr) || !Number.isFinite(s.sfr_msun_yr)) {
        sfrStarted = false;
        continue;
      }
      const x = toX(s.t_univ_gyr);
      const y = toY(Math.log10(Math.max(1e-5, s.sfr_msun_yr)));
      if (!sfrStarted) {
        ctx.moveTo(x, y);
        sfrStarted = true;
      } else {
        ctx.lineTo(x, y);
      }
    }
    ctx.stroke();

    // Quenching vertical marker if galaxy quenches
    if (d.z_quench !== null && Number.isFinite(d.z_quench) && d.steps.length > 0) {
      let qStep: CosmoEvoStep | null = null;
      let bestD = Infinity;
      for (const s of d.steps) {
        if (!Number.isFinite(s.z) || !Number.isFinite(s.t_univ_gyr)) continue;
        const diff = Math.abs(s.z - d.z_quench);
        if (diff < bestD) {
          bestD = diff;
          qStep = s;
        }
      }
      if (qStep) {
        const qx = toX(qStep.t_univ_gyr);
        ctx.strokeStyle = t.rose;
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.moveTo(qx, pad.t);
        ctx.lineTo(qx, pad.t + ph);
        ctx.stroke();
        drawMathText(ctx, `z_{quench} = ${d.z_quench.toFixed(2)}`, Math.min(pad.l + pw - 96, qx + 6), pad.t + 16, {
          align: 'left',
          baseline: 'middle',
          size: 10.5,
          weight: 700,
          color: t.rose,
          family: UI_SANS,
        });
      }
    }

    // Live epoch cursor & dot
    const cx = toX(active.t_univ_gyr);
    this.drawEpochCursorLine(ctx, cx, pad.t, ph, t);
    if (this.showEpochCursor && Number.isFinite(active.sfr_msun_yr)) {
      const cy = toY(Math.log10(Math.max(1e-5, active.sfr_msun_yr)));
      ctx.fillStyle = t.emerald;
      ctx.strokeStyle = t.panelBg;
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.arc(cx, cy, 4.8, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }

    ctx.restore();

    ctx.strokeStyle = t.border;
    ctx.lineWidth = 1;
    ctx.strokeRect(pad.l, pad.t, pw, ph);
    this.drawTopRedshiftAxis(ctx, d.steps, toX, pad.t, t);

    ctx.fillStyle = t.textSec;
    ctx.font = `500 10.5px ${UI_SANS}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (let tg = 0; tg <= 14; tg += 2) {
      ctx.fillText(`${tg}`, toX(tg), pad.t + ph + 6);
    }
    drawMathText(ctx, 'Cosmic Time t [Gyr]', pad.l + pw / 2, h - 12, {
      align: 'center',
      size: 11,
      weight: 600,
      color: t.text,
      family: UI_SANS,
    });

    for (let ls = Math.ceil(minLogSfr); ls <= Math.floor(maxLogSfr); ls += 1) {
      drawMathText(ctx, `10^{${ls}}`, pad.l - 7, toY(ls), {
        align: 'right',
        baseline: 'middle',
        size: 10.5,
        weight: 500,
        color: t.textSec,
        family: UI_SANS,
      });
    }
    ctx.save();
    ctx.translate(15, pad.t + ph / 2);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'Star Formation Rate SFR [M_{⊙} yr^{-1}]', 0, 0, {
      align: 'center',
      baseline: 'middle',
      size: 11,
      weight: 600,
      color: t.text,
      family: UI_SANS,
    });
    ctx.restore();

    // Legend
    const lx = pad.l + 10;
    const ly = pad.t + ph - 76;
    ctx.fillStyle = t.isLight ? 'rgba(255,255,255,0.94)' : 'rgba(13,16,23,0.90)';
    ctx.strokeStyle = t.border;
    ctx.fillRect(lx, ly, 184, 68);
    ctx.strokeRect(lx, ly, 184, 68);
    const items: Array<[string, string, number[]]> = [
      ['Model SFR(t)', t.emerald, []],
      ['Speagle+14 SFMS (±0.3)', t.cyan, [5, 3]],
      ['Popesso+23 Bent SFMS', t.violet, [2, 3]],
      ['Quench 0.2 / t_{H}(z)', t.rose, [6, 4]],
    ];
    items.forEach(([lbl, col, dash], i) => {
      const iy = ly + 13 + i * 15;
      ctx.save();
      ctx.strokeStyle = col;
      ctx.lineWidth = 2.0;
      ctx.setLineDash(dash);
      ctx.beginPath();
      ctx.moveTo(lx + 8, iy);
      ctx.lineTo(lx + 24, iy);
      ctx.stroke();
      ctx.restore();
      drawMathText(ctx, lbl, lx + 30, iy, {
        align: 'left',
        baseline: 'middle',
        size: 10,
        weight: 600,
        color: t.textSec,
        family: UI_SANS,
      });
    });
  }

  // ==========================================================================
  // Tab 2 Right: SHMR Trajectory M_star / (f_b M_vir) vs Behroozi+19 / Moster+18
  // ==========================================================================
  private drawShmrCanvas(): void {
    const d = this.data;
    const active = this.activeStep();
    if (!d || !active) return;
    const setup = setupHiDpiCanvas(this.shmrCanvas);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const t = getPlotTheme();

    ctx.fillStyle = t.panelBg;
    ctx.fillRect(0, 0, w, h);

    const pad = { l: 58, r: 22, t: 28, b: 44 };
    const pw = w - pad.l - pad.r;
    const ph = h - pad.t - pad.b;

    const xMin = 9.6;
    const xMax = 14.5;
    const yMin = -2.4; // log10(SHMR) = 0.004
    const yMax = -0.35; // log10(SHMR) = 0.45

    const toX = (lm: number) => pad.l + ((lm - xMin) / (xMax - xMin)) * pw;
    const toY = (lsh: number) => pad.t + ((yMax - lsh) / (yMax - yMin)) * ph;

    // Grid
    ctx.strokeStyle = t.grid;
    ctx.lineWidth = 1;
    for (let lm = 10; lm <= 14; lm += 1) {
      ctx.beginPath();
      ctx.moveTo(toX(lm), pad.t);
      ctx.lineTo(toX(lm), pad.t + ph);
      ctx.stroke();
    }
    for (const val of [0.01, 0.03, 0.1, 0.2, 0.3]) {
      const gy = toY(Math.log10(val));
      ctx.beginPath();
      ctx.moveTo(pad.l, gy);
      ctx.lineTo(pad.l + pw, gy);
      ctx.stroke();
    }

    ctx.save();
    ctx.beginPath();
    ctx.rect(pad.l, pad.t, pw, ph);
    ctx.clip();

    if (this.showShmrBenchmarks) {
      const b19z0 = d.shmr_curve.filter(
        (p) => Number.isFinite(p.log10_m_vir) && Number.isFinite(p.behroozi19_z0),
      );
      if (b19z0.length > 0) {
        // Behroozi+19 z=0 shaded +-0.18 dex band
        ctx.fillStyle = t.isLight ? 'rgba(29, 78, 216, 0.12)' : 'rgba(96, 165, 250, 0.15)';
        ctx.beginPath();
        b19z0.forEach((p, i) => {
          const x = toX(p.log10_m_vir);
          const y = toY(Math.log10(Math.max(1e-4, p.behroozi19_z0)) + 0.18);
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        });
        for (let i = b19z0.length - 1; i >= 0; i--) {
          const p = b19z0[i];
          ctx.lineTo(toX(p.log10_m_vir), toY(Math.log10(Math.max(1e-4, p.behroozi19_z0)) - 0.18));
        }
        ctx.closePath();
        ctx.fill();

        // Behroozi+19 z=0
        ctx.strokeStyle = t.blue;
        ctx.lineWidth = 2.0;
        ctx.beginPath();
        b19z0.forEach((p, i) => {
          const x = toX(p.log10_m_vir);
          const y = toY(Math.log10(Math.max(1e-4, p.behroozi19_z0)));
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        });
        ctx.stroke();
      }

      // Behroozi+19 z=2
      ctx.strokeStyle = t.cyan;
      ctx.lineWidth = 1.5;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      let b2Started = false;
      for (const p of d.shmr_curve) {
        if (!Number.isFinite(p.log10_m_vir) || !Number.isFinite(p.behroozi19_z2)) {
          b2Started = false;
          continue;
        }
        const x = toX(p.log10_m_vir);
        const y = toY(Math.log10(Math.max(1e-4, p.behroozi19_z2)));
        if (!b2Started) {
          ctx.moveTo(x, y);
          b2Started = true;
        } else {
          ctx.lineTo(x, y);
        }
      }
      ctx.stroke();

      // Moster+18 z=0
      ctx.strokeStyle = t.violet;
      ctx.lineWidth = 1.5;
      ctx.setLineDash([2, 3]);
      ctx.beginPath();
      let m18Started = false;
      for (const p of d.shmr_curve) {
        if (!Number.isFinite(p.log10_m_vir) || !Number.isFinite(p.moster18_z0)) {
          m18Started = false;
          continue;
        }
        const x = toX(p.log10_m_vir);
        const y = toY(Math.log10(Math.max(1e-4, p.moster18_z0)));
        if (!m18Started) {
          ctx.moveTo(x, y);
          m18Started = true;
        } else {
          ctx.lineTo(x, y);
        }
      }
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Active Galaxy Evolutionary Trajectory (z = 10 -> 0)
    ctx.strokeStyle = t.accent;
    ctx.lineWidth = 2.8;
    ctx.beginPath();
    let trackStarted = false;
    for (const s of d.steps) {
      if (!Number.isFinite(s.log10_m_vir) || !Number.isFinite(s.shmr_fstar)) {
        trackStarted = false;
        continue;
      }
      const x = toX(s.log10_m_vir);
      const y = toY(Math.log10(Math.max(1e-4, s.shmr_fstar)));
      if (!trackStarted) {
        ctx.moveTo(x, y);
        trackStarted = true;
      } else {
        ctx.lineTo(x, y);
      }
    }
    ctx.stroke();

    // Mark z=0 endpoint star
    const last = d.steps.length > 0 ? d.steps[d.steps.length - 1] : null;
    if (last && Number.isFinite(last.log10_m_vir) && Number.isFinite(last.shmr_fstar)) {
      ctx.fillStyle = t.rose;
      ctx.strokeStyle = t.panelBg;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(toX(last.log10_m_vir), toY(Math.log10(Math.max(1e-4, last.shmr_fstar))), 5.0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }

    // Active scrubber epoch marker
    if (this.showEpochCursor && Number.isFinite(active.log10_m_vir) && Number.isFinite(active.shmr_fstar)) {
      const ax = toX(active.log10_m_vir);
      const ay = toY(Math.log10(Math.max(1e-4, active.shmr_fstar)));
      ctx.fillStyle = t.accent;
      ctx.strokeStyle = t.panelBg;
      ctx.lineWidth = 2.0;
      ctx.beginPath();
      ctx.arc(ax, ay, 6.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      drawMathText(
        ctx,
        `z = ${active.z.toFixed(2)}`,
        Math.min(pad.l + pw - 54, Math.max(pad.l + 10, ax + 10)),
        Math.max(pad.t + 16, ay - 10),
        { align: 'left', baseline: 'middle', size: 10.5, weight: 700, color: t.accent, family: UI_SANS },
      );
    }

    ctx.restore();

    ctx.strokeStyle = t.border;
    ctx.lineWidth = 1;
    ctx.strokeRect(pad.l, pad.t, pw, ph);

    ctx.fillStyle = t.textSec;
    ctx.font = `500 10.5px ${UI_SANS}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (let lm = 10; lm <= 14; lm += 1) {
      ctx.fillText(`${lm}`, toX(lm), pad.t + ph + 6);
    }
    drawMathText(ctx, 'Halo Virial Mass log₁₀(M_{vir} / M_{⊙})', pad.l + pw / 2, h - 12, {
      align: 'center',
      baseline: 'alphabetic',
      size: 11,
      weight: 600,
      color: t.text,
      family: UI_SANS,
    });

    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (const val of [0.01, 0.03, 0.1, 0.2, 0.3]) {
      ctx.fillText(`${Math.round(val * 100)}%`, pad.l - 7, toY(Math.log10(val)));
    }
    ctx.save();
    ctx.translate(15, pad.t + ph / 2);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'Baryon Conversion M_{★} / (f_{b} M_{vir})', 0, 0, {
      align: 'center',
      baseline: 'middle',
      size: 11,
      weight: 600,
      color: t.text,
      family: UI_SANS,
    });
    ctx.restore();

    // Legend
    const lx = pad.l + 10;
    const ly = pad.t + 10;
    ctx.fillStyle = t.isLight ? 'rgba(255,255,255,0.94)' : 'rgba(13,16,23,0.90)';
    ctx.strokeStyle = t.border;
    ctx.fillRect(lx, ly, 168, 70);
    ctx.strokeRect(lx, ly, 168, 70);
    const items: Array<[string, string, number[]]> = [
      ['Active Halo Track', t.accent, []],
      ['Behroozi+19 (z = 0)', t.blue, []],
      ['Behroozi+19 (z = 2)', t.cyan, [4, 3]],
      ['Moster+18 (z = 0)', t.violet, [2, 3]],
    ];
    items.forEach(([lbl, col, dash], i) => {
      const iy = ly + 13 + i * 15;
      ctx.save();
      ctx.strokeStyle = col;
      ctx.lineWidth = 2.0;
      ctx.setLineDash(dash);
      ctx.beginPath();
      ctx.moveTo(lx + 8, iy);
      ctx.lineTo(lx + 24, iy);
      ctx.stroke();
      ctx.restore();
      drawMathText(ctx, lbl, lx + 30, iy, {
        align: 'left',
        baseline: 'middle',
        size: 10,
        weight: 600,
        color: t.textSec,
        family: UI_SANS,
      });
    });
  }

  // ==========================================================================
  // Tab 3 Left: Dekel & Birnboim Cold-Stream vs Hot Virial-Shock Accretion
  // ==========================================================================
  private drawAccretionCanvas(): void {
    const d = this.data;
    const active = this.activeStep();
    if (!d || !active) return;
    const setup = setupHiDpiCanvas(this.accretionCanvas);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const t = getPlotTheme();

    ctx.fillStyle = t.panelBg;
    ctx.fillRect(0, 0, w, h);

    const pad = { l: 58, r: 52, t: 28, b: 44 };
    const pw = w - pad.l - pad.r;
    const ph = h - pad.t - pad.b;

    let maxRate = 1.0;
    for (const s of d.steps) {
      if (Number.isFinite(s.mdot_cold_msun_yr)) maxRate = Math.max(maxRate, s.mdot_cold_msun_yr);
      if (Number.isFinite(s.mdot_hot_msun_yr)) maxRate = Math.max(maxRate, s.mdot_hot_msun_yr);
    }
    const yMax = Math.max(0.5, Math.min(6.0, Math.ceil(Math.log10(Math.max(1.0, maxRate)) + 0.5)));
    const yMin = yMax - 4.5;

    const toX = (tg: number) => pad.l + (tg / 14.0) * pw;
    const toYRate = (lr: number) => pad.t + ((yMax - lr) / (yMax - yMin)) * ph;
    const toYFrac = (fc: number) => pad.t + (1.0 - fc) * ph;

    // Grid
    ctx.strokeStyle = t.grid;
    ctx.lineWidth = 1;
    for (let tg = 2; tg <= 12; tg += 2) {
      ctx.beginPath();
      ctx.moveTo(toX(tg), pad.t);
      ctx.lineTo(toX(tg), pad.t + ph);
      ctx.stroke();
    }
    for (let lr = Math.ceil(yMin); lr <= Math.floor(yMax); lr += 1) {
      ctx.beginPath();
      ctx.moveTo(pad.l, toYRate(lr));
      ctx.lineTo(pad.l + pw, toYRate(lr));
      ctx.stroke();
    }

    ctx.save();
    ctx.beginPath();
    ctx.rect(pad.l, pad.t, pw, ph);
    ctx.clip();

    // Cold-stream accretion rate
    ctx.strokeStyle = t.cyan;
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    let coldStarted = false;
    for (const s of d.steps) {
      if (!Number.isFinite(s.t_univ_gyr) || !Number.isFinite(s.mdot_cold_msun_yr)) {
        coldStarted = false;
        continue;
      }
      const x = toX(s.t_univ_gyr);
      const y = toYRate(Math.log10(Math.max(1e-4, s.mdot_cold_msun_yr)));
      if (!coldStarted) {
        ctx.moveTo(x, y);
        coldStarted = true;
      } else {
        ctx.lineTo(x, y);
      }
    }
    ctx.stroke();

    // Hot virial-shock accretion rate
    ctx.strokeStyle = t.orange;
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    let hotStarted = false;
    for (const s of d.steps) {
      if (!Number.isFinite(s.t_univ_gyr) || !Number.isFinite(s.mdot_hot_msun_yr)) {
        hotStarted = false;
        continue;
      }
      const x = toX(s.t_univ_gyr);
      const y = toYRate(Math.log10(Math.max(1e-4, s.mdot_hot_msun_yr)));
      if (!hotStarted) {
        ctx.moveTo(x, y);
        hotStarted = true;
      } else {
        ctx.lineTo(x, y);
      }
    }
    ctx.stroke();

    // Secondary-axis cold fraction f_cold(t) dashed curve
    ctx.strokeStyle = t.teal;
    ctx.lineWidth = 1.8;
    ctx.setLineDash([5, 3]);
    ctx.beginPath();
    let fcStarted = false;
    for (const s of d.steps) {
      if (!Number.isFinite(s.t_univ_gyr) || !Number.isFinite(s.f_cold)) {
        fcStarted = false;
        continue;
      }
      const x = toX(s.t_univ_gyr);
      const y = toYFrac(s.f_cold);
      if (!fcStarted) {
        ctx.moveTo(x, y);
        fcStarted = true;
      } else {
        ctx.lineTo(x, y);
      }
    }
    ctx.stroke();
    ctx.setLineDash([]);

    // Shock crossing marker
    if (this.showShockMarker && d.z_shock_crossing !== null && Number.isFinite(d.z_shock_crossing) && d.steps.length > 0) {
      let sStep: CosmoEvoStep | null = null;
      let bestD = Infinity;
      for (const s of d.steps) {
        if (!Number.isFinite(s.z) || !Number.isFinite(s.t_univ_gyr)) continue;
        const diff = Math.abs(s.z - d.z_shock_crossing);
        if (diff < bestD) {
          bestD = diff;
          sStep = s;
        }
      }
      if (sStep) {
        const sx = toX(sStep.t_univ_gyr);
        ctx.strokeStyle = t.rose;
        ctx.lineWidth = 1.4;
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        ctx.moveTo(sx, pad.t);
        ctx.lineTo(sx, pad.t + ph);
        ctx.stroke();
        ctx.setLineDash([]);
        drawMathText(
          ctx,
          `Shock z = ${d.z_shock_crossing.toFixed(2)}`,
          Math.min(pad.l + pw - 86, sx + 6),
          pad.t + 16,
          { align: 'left', baseline: 'middle', size: 10, weight: 700, color: t.rose, family: UI_SANS },
        );
      }
    }

    // Live epoch cursor
    const cx = toX(active.t_univ_gyr);
    this.drawEpochCursorLine(ctx, cx, pad.t, ph, t);
    if (this.showEpochCursor) {
      const dots: Array<[number, string]> = [];
      if (Number.isFinite(active.mdot_cold_msun_yr)) {
        dots.push([toYRate(Math.log10(Math.max(1e-4, active.mdot_cold_msun_yr))), t.cyan]);
      }
      if (Number.isFinite(active.mdot_hot_msun_yr)) {
        dots.push([toYRate(Math.log10(Math.max(1e-4, active.mdot_hot_msun_yr))), t.orange]);
      }
      if (Number.isFinite(active.f_cold)) {
        dots.push([toYFrac(active.f_cold), t.teal]);
      }
      for (const [cy, col] of dots) {
        if (cy >= pad.t && cy <= pad.t + ph) {
          ctx.fillStyle = col;
          ctx.strokeStyle = t.panelBg;
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.arc(cx, cy, 4.2, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        }
      }
    }

    ctx.restore();

    ctx.strokeStyle = t.border;
    ctx.lineWidth = 1;
    ctx.strokeRect(pad.l, pad.t, pw, ph);
    this.drawTopRedshiftAxis(ctx, d.steps, toX, pad.t, t);

    // X ticks
    ctx.fillStyle = t.textSec;
    ctx.font = `500 10.5px ${UI_SANS}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (let tg = 0; tg <= 14; tg += 2) {
      ctx.fillText(`${tg}`, toX(tg), pad.t + ph + 6);
    }
    drawMathText(ctx, 'Cosmic Time t [Gyr]', pad.l + pw / 2, h - 12, {
      align: 'center',
      size: 11,
      weight: 600,
      color: t.text,
      family: UI_SANS,
    });

    // Left Y ticks (Accretion Rate)
    for (let lr = Math.ceil(yMin); lr <= Math.floor(yMax); lr += 1) {
      drawMathText(ctx, `10^{${lr}}`, pad.l - 7, toYRate(lr), {
        align: 'right',
        baseline: 'middle',
        size: 10.5,
        weight: 500,
        color: t.textSec,
        family: UI_SANS,
      });
    }
    ctx.save();
    ctx.translate(15, pad.t + ph / 2);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'Baryon Inflow Rate [M_{⊙} yr^{-1}]', 0, 0, {
      align: 'center',
      baseline: 'middle',
      size: 11,
      weight: 600,
      color: t.text,
      family: UI_SANS,
    });
    ctx.restore();

    // Right Y ticks (f_cold)
    ctx.fillStyle = t.teal;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    for (let fc = 0; fc <= 1.001; fc += 0.25) {
      ctx.fillText(`${Math.round(fc * 100)}%`, pad.l + pw + 6, toYFrac(fc));
    }
    ctx.save();
    ctx.translate(w - 11, pad.t + ph / 2);
    ctx.rotate(Math.PI / 2);
    drawMathText(ctx, 'Cold Fraction f_{cold}', 0, 0, {
      align: 'center',
      baseline: 'middle',
      size: 10.5,
      weight: 600,
      color: t.teal,
      family: UI_SANS,
    });
    ctx.restore();

    // Legend
    const lx = pad.l + 10;
    const ly = pad.t + ph - 60;
    ctx.fillStyle = t.isLight ? 'rgba(255,255,255,0.94)' : 'rgba(13,16,23,0.90)';
    ctx.strokeStyle = t.border;
    ctx.fillRect(lx, ly, 184, 52);
    ctx.strokeRect(lx, ly, 184, 52);
    const leg: Array<[string, string, number[]]> = [
      ['Cold-Stream Inflow', t.cyan, []],
      ['Hot Virial-Shock Inflow', t.orange, []],
      ['Cold Fraction f_{cold} (Right)', t.teal, [5, 3]],
    ];
    leg.forEach(([lbl, col, dash], i) => {
      const iy = ly + 12 + i * 15;
      ctx.save();
      ctx.strokeStyle = col;
      ctx.lineWidth = 2.0;
      ctx.setLineDash(dash);
      ctx.beginPath();
      ctx.moveTo(lx + 8, iy);
      ctx.lineTo(lx + 24, iy);
      ctx.stroke();
      ctx.restore();
      drawMathText(ctx, lbl, lx + 30, iy, {
        align: 'left',
        baseline: 'middle',
        size: 10,
        weight: 600,
        color: t.textSec,
        family: UI_SANS,
      });
    });
  }

  // ==========================================================================
  // Tab 3 Right: Halo Metal Retention f_Z(z) vs Peeples+14 / Tumlinson+17
  // ==========================================================================
  private drawMetalsCanvas(): void {
    const d = this.data;
    const active = this.activeStep();
    if (!d || !active) return;
    const setup = setupHiDpiCanvas(this.metalsCanvas);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const t = getPlotTheme();

    ctx.fillStyle = t.panelBg;
    ctx.fillRect(0, 0, w, h);

    const pad = { l: 56, r: 70, t: 28, b: 44 };
    const pw = w - pad.l - pad.r;
    const ph = h - pad.t - pad.b;

    const toX = (tg: number) => pad.l + (tg / 14.0) * pw;
    const toY = (fz: number) => pad.t + (1.0 - fz / 1.05) * ph;

    // Grid
    ctx.strokeStyle = t.grid;
    ctx.lineWidth = 1;
    for (let tg = 2; tg <= 12; tg += 2) {
      ctx.beginPath();
      ctx.moveTo(toX(tg), pad.t);
      ctx.lineTo(toX(tg), pad.t + ph);
      ctx.stroke();
    }
    for (let f = 0.2; f <= 1.001; f += 0.2) {
      ctx.beginPath();
      ctx.moveTo(pad.l, toY(f));
      ctx.lineTo(pad.l + pw, toY(f));
      ctx.stroke();
    }

    ctx.save();
    ctx.beginPath();
    ctx.rect(pad.l, pad.t, pw, ph);
    ctx.clip();

    // Stacked retained metal bands: Stars, ISM, CGM
    const mLayers: Array<{
      label: string;
      color: string;
      fill: string;
      get: (s: CosmoEvoStep) => number;
    }> = [
      {
        label: 'Locked in Stars',
        color: t.violet,
        fill: t.isLight ? 'rgba(109, 40, 217, 0.45)' : 'rgba(167, 139, 250, 0.48)',
        get: (s) => s.f_z_stars,
      },
      {
        label: 'ISM + Dust',
        color: t.emerald,
        fill: t.isLight ? 'rgba(21, 128, 61, 0.42)' : 'rgba(74, 222, 128, 0.44)',
        get: (s) => s.f_z_ism,
      },
      {
        label: 'Retained CGM',
        color: t.cyan,
        fill: t.isLight ? 'rgba(3, 105, 161, 0.38)' : 'rgba(56, 189, 248, 0.40)',
        get: (s) => s.f_z_cgm,
      },
    ];

    const cumPrev = new Array<number>(d.steps.length).fill(0);
    for (const layer of mLayers) {
      const cumNext = d.steps.map((s, i) => {
        const v = layer.get(s);
        return Math.min(1.0, cumPrev[i] + (Number.isFinite(v) ? Math.max(0, v) : 0));
      });
      ctx.fillStyle = layer.fill;
      ctx.beginPath();
      d.steps.forEach((s, i) => {
        const x = toX(s.t_univ_gyr);
        const y = toY(cumNext[i]);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      for (let i = d.steps.length - 1; i >= 0; i--) {
        ctx.lineTo(toX(d.steps[i].t_univ_gyr), toY(cumPrev[i]));
      }
      ctx.closePath();
      ctx.fill();

      ctx.strokeStyle = layer.color;
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      d.steps.forEach((s, i) => {
        const x = toX(s.t_univ_gyr);
        const y = toY(cumNext[i]);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();
      for (let i = 0; i < cumPrev.length; i++) cumPrev[i] = cumNext[i];
    }

    // Total f_Z(t) bold outline
    ctx.strokeStyle = t.text;
    ctx.lineWidth = 2.3;
    ctx.beginPath();
    let fzStarted = false;
    for (const s of d.steps) {
      if (!Number.isFinite(s.t_univ_gyr) || !Number.isFinite(s.f_z_retained)) {
        fzStarted = false;
        continue;
      }
      const x = toX(s.t_univ_gyr);
      const y = toY(s.f_z_retained);
      if (!fzStarted) {
        ctx.moveTo(x, y);
        fzStarted = true;
      } else {
        ctx.lineTo(x, y);
      }
    }
    ctx.stroke();

    // Peeples+14 total retention reference line (0.72)
    if (Number.isFinite(d.peeples14_budget.f_z_retained_total)) {
      const py = toY(d.peeples14_budget.f_z_retained_total);
      ctx.save();
      ctx.strokeStyle = t.amber;
      ctx.lineWidth = 1.6;
      ctx.setLineDash([6, 4]);
      ctx.beginPath();
      ctx.moveTo(pad.l, py);
      ctx.lineTo(pad.l + pw, py);
      ctx.stroke();
      ctx.restore();
      drawMathText(
        ctx,
        `Peeples+14 L* Retained (${Math.round(d.peeples14_budget.f_z_retained_total * 100)}%)`,
        pad.l + 8,
        py - 4,
        { align: 'left', baseline: 'bottom', size: 10, weight: 700, color: t.amber, family: UI_SANS },
      );
    }

    // Live epoch cursor
    const cx = toX(active.t_univ_gyr);
    this.drawEpochCursorLine(ctx, cx, pad.t, ph, t);
    if (this.showEpochCursor && Number.isFinite(active.f_z_retained)) {
      ctx.fillStyle = t.accent;
      ctx.strokeStyle = t.panelBg;
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.arc(cx, toY(active.f_z_retained), 4.6, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }

    ctx.restore();

    // Right sidebar comparison bar: Peeples+14 L* metal budget
    const barX = pad.l + pw + 16;
    const barW = 28;
    const pb = d.peeples14_budget;
    const pSegs: Array<[number, string, string]> = [
      [pb.f_z_stars, t.isLight ? 'rgba(109, 40, 217, 0.65)' : 'rgba(167, 139, 250, 0.68)', t.violet],
      [pb.f_z_ism_dust, t.isLight ? 'rgba(21, 128, 61, 0.60)' : 'rgba(74, 222, 128, 0.62)', t.emerald],
      [pb.f_z_cgm, t.isLight ? 'rgba(3, 105, 161, 0.55)' : 'rgba(56, 189, 248, 0.58)', t.cyan],
      [pb.f_z_lost, t.isLight ? 'rgba(71, 85, 105, 0.25)' : 'rgba(148, 163, 184, 0.28)', t.slate],
    ];
    let acc = 0;
    for (const [frac, fill, stroke] of pSegs) {
      const yBot = toY(acc);
      const yTop = toY(acc + frac);
      ctx.fillStyle = fill;
      ctx.strokeStyle = stroke;
      ctx.lineWidth = 1;
      ctx.fillRect(barX, yTop, barW, yBot - yTop);
      ctx.strokeRect(barX, yTop, barW, yBot - yTop);
      acc += frac;
    }
    drawMathText(ctx, 'P14', barX + barW / 2, pad.t - 6, {
      align: 'center',
      size: 9.5,
      weight: 700,
      color: t.amber,
      family: UI_SANS,
    });
    drawMathText(ctx, 'L*', barX + barW / 2, pad.t + ph + 14, {
      align: 'center',
      size: 9.5,
      weight: 600,
      color: t.textMuted,
      family: UI_SANS,
    });

    // Frame & axes
    ctx.strokeStyle = t.border;
    ctx.lineWidth = 1;
    ctx.strokeRect(pad.l, pad.t, pw, ph);
    this.drawTopRedshiftAxis(ctx, d.steps, toX, pad.t, t);

    ctx.fillStyle = t.textSec;
    ctx.font = `500 10.5px ${UI_SANS}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (let tg = 0; tg <= 14; tg += 2) {
      ctx.fillText(`${tg}`, toX(tg), pad.t + ph + 6);
    }
    drawMathText(ctx, 'Cosmic Time t [Gyr]', pad.l + pw / 2, h - 12, {
      align: 'center',
      size: 11,
      weight: 600,
      color: t.text,
      family: UI_SANS,
    });

    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (let f = 0; f <= 1.001; f += 0.2) {
      ctx.fillText(`${Math.round(f * 100)}%`, pad.l - 7, toY(f));
    }
    ctx.save();
    ctx.translate(15, pad.t + ph / 2);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'Metal Retention f_{Z} = M_{Z,halo} / M_{Z,prod}', 0, 0, {
      align: 'center',
      size: 11,
      weight: 600,
      color: t.text,
      family: UI_SANS,
    });
    ctx.restore();

    // Legend
    const lx = pad.l + pw - 144;
    const ly = pad.t + 12;
    ctx.fillStyle = t.isLight ? 'rgba(255,255,255,0.94)' : 'rgba(13,16,23,0.90)';
    ctx.strokeStyle = t.border;
    ctx.fillRect(lx, ly, 136, 76);
    ctx.strokeRect(lx, ly, 136, 76);
    const legRows: Array<[string, string, string]> = [
      ['Total Retained f_{Z}', t.text, 'transparent'],
      ['Retained CGM', t.cyan, mLayers[2].fill],
      ['ISM + Dust', t.emerald, mLayers[1].fill],
      ['Locked in Stars', t.violet, mLayers[0].fill],
    ];
    legRows.forEach(([lbl, stroke, fill], idx) => {
      const iy = ly + 13 + idx * 17;
      if (fill === 'transparent') {
        ctx.strokeStyle = stroke;
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        ctx.moveTo(lx + 8, iy);
        ctx.lineTo(lx + 20, iy);
        ctx.stroke();
      } else {
        ctx.fillStyle = fill;
        ctx.strokeStyle = stroke;
        ctx.lineWidth = 1.2;
        ctx.fillRect(lx + 8, iy - 5, 12, 10);
        ctx.strokeRect(lx + 8, iy - 5, 12, 10);
      }
      drawMathText(ctx, lbl, lx + 26, iy, {
        align: 'left',
        baseline: 'middle',
        size: 10,
        weight: 600,
        color: t.textSec,
        family: UI_SANS,
      });
    });
  }

  destroy(): void {
    this.disposed = true;
    this.close({ silent: true });
    this.dispose();
    this.el?.remove?.();
  }
}
