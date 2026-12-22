import '../styles/blazar-neutrino-modal.css';
import { API_BASE } from '../api/client';
import { store } from '../state/store';
import { drawMathText, escapeHtml } from '../utils/mathFormat';
import { uisfx } from '../utils/uisfx';
import { iconSvg } from './IconSprite';

import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { setupHiDpiCanvas } from '../utils/canvasHiDpi';
import { downloadTextFile, sanitizeExportFilename } from '../lib/exportUtils';
import { UI_SANS, UI_MONO } from '../utils/typography';
import { getPlotTheme } from '../utils/plotTheme';
import { fmtSci, safeFixed, safeLog10Fixed } from '../utils/safeFormat';
import { bindRovingTablist, syncRovingTablistState } from '../lib/rovingTablist';
import { bindBackdropClickGuard } from '../lib/modalOverlayGuard';
import { renderSkeletonCardStack, renderSkeletonLines } from '../lib/skeletonMarkup';
export type BlazarTabId = 'sed' | 'neutrino' | 'sequence' | 'catalog';
export type BlazarPresetId =
  | 'txs0506_056'
  | 'ngc1068_seyfert'
  | 'mrk421_hbl'
  | '3c279_fsrq'
  | 'pks1424_240';

interface BlazarPresetSpec {
  id: BlazarPresetId;
  name: string;
  short_label: string;
  source_class: string;
  redshift: number;
  declination_deg: number;
  gamma_bulk: number;
  theta_v_deg: number;
  b_field_g: number;
  log10_r_blob_cm: number;
  log10_gamma_b: number;
  electron_p1: number;
  electron_p2: number;
  log10_l_e_erg_s: number;
  log10_l_p_erg_s: number;
  log10_ep_max_ev: number;
  log10_u_ext_cgs: number;
  log10_m_bh_msun: number;
  icecube_significance_sigma: number;
  icecube_obs_note: string;
  reference: string;
  notes: string;
}

interface BlazarSedPoint {
  freq_hz: number;
  energy_ev: number;
  nu_fnu_sync_cgs: number;
  nu_fnu_ssc_cgs: number;
  nu_fnu_ec_cgs: number;
  nu_fnu_hadronic_gamma_cgs: number;
  nu_fnu_total_intrinsic_cgs: number;
  nu_fnu_total_obs_cgs: number;
  nu_fnu_neutrino_all_cgs: number;
  tau_gg_internal: number;
  tau_ebl: number;
}

interface NeutrinoSpectrumPoint {
  energy_gev: number;
  energy_ev: number;
  e2_phi_all_cgs: number;
  e2_phi_numu_cgs: number;
  e2_phi_pgamma_all_cgs: number;
  e2_phi_pp_all_cgs: number;
  a_eff_m2: number;
  dn_dlog10e_per_yr: number;
  diffuse_flux_all_cgs: number;
}

interface DopplerBeamingPoint {
  theta_deg: number;
  delta_d: number;
  flux_boost_rel: number;
  apparent_beta_app: number;
}

interface EblHorizonPoint {
  energy_gev: number;
  tau_at_source_z: number;
  tau_z01: number;
  tau_z034: number;
  tau_z060: number;
  tau_z10: number;
  z_horizon_tau1: number;
  z_horizon_tau3: number;
}

interface SensitivityCurvePoint {
  freq_hz: number;
  energy_gev: number;
  nu_fnu_cgs: number;
}

interface InstrumentSensitivitySeries {
  id: string;
  label: string;
  channel: string;
  points: SensitivityCurvePoint[];
}

interface NeutrinoObsPoint {
  source_id: string;
  label: string;
  energy_gev: number;
  e2_phi_numu_cgs: number;
  e2_phi_err_lo_cgs: number;
  e2_phi_err_hi_cgs: number;
  is_upper_limit: boolean;
  instrument: string;
}

interface BlazarSequencePoint {
  id: string;
  name: string;
  blazar_class: string;
  redshift: number;
  log10_nu_sync_pk_hz: number;
  log10_nu_l_nu_sync_erg_s: number;
  compton_dominance: number;
  icecube_candidate: boolean;
  reference: string;
}

interface BlazarSequenceTrackPoint {
  log10_nu_sync_pk_hz: number;
  log10_l_pk_median_erg_s: number;
  log10_l_pk_lo_erg_s: number;
  log10_l_pk_hi_erg_s: number;
}

interface JetPowerBudget {
  p_b_erg_s: number;
  p_e_erg_s: number;
  p_p_erg_s: number;
  p_rad_erg_s: number;
  p_jet_total_erg_s: number;
  l_edd_erg_s: number;
  eddington_ratio: number;
  magnetization_sigma: number;
  baryonic_loading_xi_p: number;
}

interface BlazarBenchmarkRow {
  preset_id: BlazarPresetId;
  name: string;
  source_class: string;
  redshift: number;
  declination_deg: number;
  d_l_mpc: number;
  delta_d: number;
  log10_nu_sync_pk_hz: number;
  compton_dominance: number;
  tau_gg_int_10gev: number;
  tau_ebl_1tev: number;
  e_nu_peak_tev: number;
  expected_nu_events_per_yr: number;
  log10_p_jet_erg_s: number;
  eddington_ratio: number;
  icecube_sigma: number;
  reference: string;
}

interface BlazarBibtexRef {
  key: string;
  citation: string;
  bibtex: string;
}

interface BlazarBenchmarksBundle {
  presets: BlazarPresetSpec[];
  sequence_catalog: BlazarSequencePoint[];
  sequence_track: BlazarSequenceTrackPoint[];
  neutrino_obs_points: NeutrinoObsPoint[];
  sensitivities: InstrumentSensitivitySeries[];
  bibtex_refs: BlazarBibtexRef[];
}

interface BlazarNeutrinoResult {
  preset_id: BlazarPresetId;
  preset_name: string;
  source_class: string;
  blazar_sequence_class: string;
  redshift: number;
  declination_deg: number;
  d_l_mpc: number;
  gamma_bulk: number;
  beta_bulk: number;
  theta_v_deg: number;
  doppler_delta_d: number;
  b_field_g: number;
  r_blob_cm: number;
  gamma_b: number;
  electron_p1: number;
  electron_p2: number;
  l_e_erg_s: number;
  l_p_erg_s: number;
  baryonic_loading_xi_p: number;
  ep_max_ev: number;
  u_ext_cgs: number;
  m_bh_msun: number;
  nu_sync_pk_hz: number;
  log10_nu_sync_pk_hz: number;
  log10_nu_l_nu_sync_pk_erg_s: number;
  nu_ic_pk_hz: number;
  compton_dominance: number;
  is_gamma_opaque_corona: boolean;
  tau_gg_internal_10gev: number;
  tau_ebl_300gev: number;
  tau_ebl_1tev: number;
  e_nu_peak_tev: number;
  peak_e2_phi_nu_all_cgs: number;
  peak_e2_phi_numu_cgs: number;
  expected_numu_events_per_yr: number;
  expected_numu_events_10yr: number;
  flux_1gev_obs_cgs: number;
  flux_1tev_obs_cgs: number;
  flux_10tev_nu_numu_cgs: number;
  power_budget: JetPowerBudget;
  sed: BlazarSedPoint[];
  neutrino_spectrum: NeutrinoSpectrumPoint[];
  doppler_curve: DopplerBeamingPoint[];
  ebl_horizon: EblHorizonPoint[];
  sensitivities: InstrumentSensitivitySeries[];
  neutrino_obs_points: NeutrinoObsPoint[];
  sequence_catalog: BlazarSequencePoint[];
  sequence_track: BlazarSequenceTrackPoint[];
  benchmark_scorecard: BlazarBenchmarkRow[];
  elapsed_ms: number;
}

export interface BlazarNeutrinoModalOptions {
  onNotify?: (message: string, sub?: string) => void;
  onClose?: () => void;
}

const ANALYSIS_TIMEOUT_MS = 30_000;
const BENCHMARKS_TIMEOUT_MS = 20_000;
const EXPORT_TIMEOUT_MS = 60_000;
const MAX_ERROR_CHARS = 240;

const VALID_PRESET_IDS: ReadonlySet<BlazarPresetId> = new Set([
  'txs0506_056',
  'ngc1068_seyfert',
  'mrk421_hbl',
  '3c279_fsrq',
  'pks1424_240',
]);

const VALID_TAB_IDS: ReadonlySet<BlazarTabId> = new Set([
  'sed',
  'neutrino',
  'sequence',
  'catalog',
]);

const PARAM_BOUNDS = {
  redshift: [0.002, 2.5],
  gammaBulk: [1.0, 40.0],
  thetaV: [0.0, 30.0],
  declination: [-70.0, 70.0],
  bField: [0.05, 50.0],
  logRBlob: [13.2, 17.5],
  logGammaB: [1.5, 5.8],
  logLe: [41.5, 47.0],
  logUExt: [-8.0, 2.0],
  logLp: [42.0, 49.0],
  logEpMax: [13.0, 18.5],
  electronP1: [1.0, 4.0],
  electronP2: [1.5, 6.0],
  logMBh: [4.0, 11.5],
} as const;

const FALLBACK_PRESET_PARAMS: Record<
  BlazarPresetId,
  [number, number, number, number, number, number, number, number, number, number, number, number, number, number]
> = {
  txs0506_056: [0.3365, 5.69, 15.0, 2.2, 0.8, 16.0, 3.6, 2.0, 3.8, 44.35, 46.85, 15.8, -4.2, 8.8],
  ngc1068_seyfert: [0.0038, -0.01, 1.0, 0.0, 30.0, 13.7, 1.65, 2.1, 3.6, 43.2, 44.45, 14.3, 1.5, 7.2],
  mrk421_hbl: [0.031, 38.21, 20.0, 2.0, 0.15, 16.1, 5.15, 1.9, 3.9, 43.3, 44.3, 16.0, -7.2, 8.5],
  '3c279_fsrq': [0.536, -5.79, 18.0, 2.5, 2.0, 16.3, 2.75, 2.0, 3.8, 45.2, 46.8, 16.3, -1.7, 8.9],
  pks1424_240: [0.604, 23.8, 20.0, 2.2, 0.45, 16.2, 4.35, 2.0, 3.9, 44.75, 47.05, 15.6, -4.5, 8.7],
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function finiteOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function clampFinite(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, value));
}

function safeLog10FloorFixed(value: unknown, floor: number, digits = 2, fallback = '\u2014'): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  const lg = Math.log10(Math.max(floor, value));
  return Number.isFinite(lg) ? lg.toFixed(digits) : fallback;
}

function finiteMax<T>(items: readonly T[], selector: (item: T) => number, floor: number): number {
  let max = floor;
  for (const item of items) {
    const v = selector(item);
    if (Number.isFinite(v) && v > max) {
      max = v;
    }
  }
  return max;
}

/** Collapse ASCII control characters (`0x00–0x1f`, `0x7f`) into single spaces. */
function stripControlCharsToSpace(raw: string): string {
  let out = '';
  let inRun = false;
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      if (!inRun) {
        out += ' ';
        inRun = true;
      }
    } else {
      out += raw[i];
      inRun = false;
    }
  }
  return out;
}

function safeErrorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : typeof err === 'string' ? err : String(err);
  const cleaned = stripControlCharsToSpace(raw).trim();
  if (!cleaned) return 'Unexpected error';
  return cleaned.length > MAX_ERROR_CHARS ? `${cleaned.slice(0, MAX_ERROR_CHARS - 3)}...` : cleaned;
}

function normalizePresetId(value: unknown): BlazarPresetId | null {
  if (typeof value !== 'string') return null;
  return VALID_PRESET_IDS.has(value as BlazarPresetId) ? (value as BlazarPresetId) : null;
}

function normalizeTabId(value: unknown): BlazarTabId | null {
  if (typeof value !== 'string') return null;
  return VALID_TAB_IDS.has(value as BlazarTabId) ? (value as BlazarTabId) : null;
}

function normalizeSensitivities(raw: unknown): InstrumentSensitivitySeries[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(isRecord).map((s) => ({
    ...(s as unknown as InstrumentSensitivitySeries),
    points: Array.isArray(s.points)
      ? (s.points.filter(isRecord) as unknown as SensitivityCurvePoint[])
      : [],
  }));
}

function normalizeBenchmarksBundle(raw: unknown): BlazarBenchmarksBundle | null {
  if (!isRecord(raw)) return null;
  return {
    presets: Array.isArray(raw.presets) ? (raw.presets.filter(isRecord) as unknown as BlazarPresetSpec[]) : [],
    sequence_catalog: Array.isArray(raw.sequence_catalog)
      ? (raw.sequence_catalog.filter(isRecord) as unknown as BlazarSequencePoint[])
      : [],
    sequence_track: Array.isArray(raw.sequence_track)
      ? (raw.sequence_track.filter(isRecord) as unknown as BlazarSequenceTrackPoint[])
      : [],
    neutrino_obs_points: Array.isArray(raw.neutrino_obs_points)
      ? (raw.neutrino_obs_points.filter(isRecord) as unknown as NeutrinoObsPoint[])
      : [],
    sensitivities: normalizeSensitivities(raw.sensitivities),
    bibtex_refs: Array.isArray(raw.bibtex_refs)
      ? (raw.bibtex_refs.filter(isRecord) as unknown as BlazarBibtexRef[])
      : [],
  };
}

function normalizeBlazarResult(raw: unknown): BlazarNeutrinoResult | null {
  if (!isRecord(raw) || !isRecord(raw.power_budget)) return null;
  const pb = raw.power_budget;
  return {
    ...(raw as unknown as BlazarNeutrinoResult),
    preset_id: normalizePresetId(raw.preset_id) ?? 'txs0506_056',
    preset_name: typeof raw.preset_name === 'string' ? raw.preset_name : '',
    source_class: typeof raw.source_class === 'string' ? raw.source_class : '',
    blazar_sequence_class:
      typeof raw.blazar_sequence_class === 'string' ? raw.blazar_sequence_class : 'Unknown',
    redshift: finiteOr(raw.redshift, NaN),
    declination_deg: finiteOr(raw.declination_deg, NaN),
    d_l_mpc: finiteOr(raw.d_l_mpc, NaN),
    gamma_bulk: finiteOr(raw.gamma_bulk, NaN),
    beta_bulk: finiteOr(raw.beta_bulk, NaN),
    theta_v_deg: finiteOr(raw.theta_v_deg, NaN),
    doppler_delta_d: finiteOr(raw.doppler_delta_d, NaN),
    b_field_g: finiteOr(raw.b_field_g, NaN),
    r_blob_cm: finiteOr(raw.r_blob_cm, NaN),
    gamma_b: finiteOr(raw.gamma_b, NaN),
    electron_p1: finiteOr(raw.electron_p1, NaN),
    electron_p2: finiteOr(raw.electron_p2, NaN),
    l_e_erg_s: finiteOr(raw.l_e_erg_s, NaN),
    l_p_erg_s: finiteOr(raw.l_p_erg_s, NaN),
    baryonic_loading_xi_p: finiteOr(raw.baryonic_loading_xi_p, NaN),
    ep_max_ev: finiteOr(raw.ep_max_ev, NaN),
    u_ext_cgs: finiteOr(raw.u_ext_cgs, NaN),
    m_bh_msun: finiteOr(raw.m_bh_msun, NaN),
    nu_sync_pk_hz: finiteOr(raw.nu_sync_pk_hz, NaN),
    log10_nu_sync_pk_hz: finiteOr(raw.log10_nu_sync_pk_hz, NaN),
    log10_nu_l_nu_sync_pk_erg_s: finiteOr(raw.log10_nu_l_nu_sync_pk_erg_s, NaN),
    nu_ic_pk_hz: finiteOr(raw.nu_ic_pk_hz, NaN),
    compton_dominance: finiteOr(raw.compton_dominance, NaN),
    is_gamma_opaque_corona: Boolean(raw.is_gamma_opaque_corona),
    tau_gg_internal_10gev: finiteOr(raw.tau_gg_internal_10gev, NaN),
    tau_ebl_300gev: finiteOr(raw.tau_ebl_300gev, NaN),
    tau_ebl_1tev: finiteOr(raw.tau_ebl_1tev, NaN),
    e_nu_peak_tev: finiteOr(raw.e_nu_peak_tev, NaN),
    peak_e2_phi_nu_all_cgs: finiteOr(raw.peak_e2_phi_nu_all_cgs, NaN),
    peak_e2_phi_numu_cgs: finiteOr(raw.peak_e2_phi_numu_cgs, NaN),
    expected_numu_events_per_yr: finiteOr(raw.expected_numu_events_per_yr, NaN),
    expected_numu_events_10yr: finiteOr(raw.expected_numu_events_10yr, NaN),
    flux_1gev_obs_cgs: finiteOr(raw.flux_1gev_obs_cgs, NaN),
    flux_1tev_obs_cgs: finiteOr(raw.flux_1tev_obs_cgs, NaN),
    flux_10tev_nu_numu_cgs: finiteOr(raw.flux_10tev_nu_numu_cgs, NaN),
    elapsed_ms: finiteOr(raw.elapsed_ms, 0),
    power_budget: {
      p_b_erg_s: finiteOr(pb.p_b_erg_s, NaN),
      p_e_erg_s: finiteOr(pb.p_e_erg_s, NaN),
      p_p_erg_s: finiteOr(pb.p_p_erg_s, NaN),
      p_rad_erg_s: finiteOr(pb.p_rad_erg_s, NaN),
      p_jet_total_erg_s: finiteOr(pb.p_jet_total_erg_s, NaN),
      l_edd_erg_s: finiteOr(pb.l_edd_erg_s, NaN),
      eddington_ratio: finiteOr(pb.eddington_ratio, NaN),
      magnetization_sigma: finiteOr(pb.magnetization_sigma, NaN),
      baryonic_loading_xi_p: finiteOr(pb.baryonic_loading_xi_p, NaN),
    },
    sed: Array.isArray(raw.sed) ? (raw.sed.filter(isRecord) as unknown as BlazarSedPoint[]) : [],
    neutrino_spectrum: Array.isArray(raw.neutrino_spectrum)
      ? (raw.neutrino_spectrum.filter(isRecord) as unknown as NeutrinoSpectrumPoint[])
      : [],
    doppler_curve: Array.isArray(raw.doppler_curve)
      ? (raw.doppler_curve.filter(isRecord) as unknown as DopplerBeamingPoint[])
      : [],
    ebl_horizon: Array.isArray(raw.ebl_horizon)
      ? (raw.ebl_horizon.filter(isRecord) as unknown as EblHorizonPoint[])
      : [],
    sensitivities: normalizeSensitivities(raw.sensitivities),
    neutrino_obs_points: Array.isArray(raw.neutrino_obs_points)
      ? (raw.neutrino_obs_points.filter(isRecord) as unknown as NeutrinoObsPoint[])
      : [],
    sequence_catalog: Array.isArray(raw.sequence_catalog)
      ? (raw.sequence_catalog.filter(isRecord) as unknown as BlazarSequencePoint[])
      : [],
    sequence_track: Array.isArray(raw.sequence_track)
      ? (raw.sequence_track.filter(isRecord) as unknown as BlazarSequenceTrackPoint[])
      : [],
    benchmark_scorecard: Array.isArray(raw.benchmark_scorecard)
      ? (raw.benchmark_scorecard.filter(isRecord) as unknown as BlazarBenchmarkRow[])
      : [],
  };
}

function fmtSuperExp(exp: number): string {
  if (!Number.isFinite(exp)) return '\u2014';
  const map: Record<string, string> = {
    '-': '\u207b',
    '0': '\u2070',
    '1': '\u00b9',
    '2': '\u00b2',
    '3': '\u00b3',
    '4': '\u2074',
    '5': '\u2075',
    '6': '\u2076',
    '7': '\u2077',
    '8': '\u2078',
    '9': '\u2079',
  };
  return `10${String(Math.round(exp))
    .split('')
    .map((c) => map[c] ?? c)
    .join('')}`;
}

function fmtEnergyTev(tev: number): string {
  if (!Number.isFinite(tev) || tev <= 0) return '0 TeV';
  if (tev >= 1000) return `${(tev / 1000).toFixed(2)} PeV`;
  if (tev >= 1.0) return `${tev.toFixed(1)} TeV`;
  return `${(tev * 1000).toFixed(0)} GeV`;
}

export class BlazarNeutrinoModal {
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
  private destroyed = false;
  private activeTab: BlazarTabId = 'sed';

  private preset: BlazarPresetId = 'txs0506_056';
  private redshift = 0.3365;
  private declinationDeg = 5.69;
  private gammaBulk = 15.0;
  private thetaVDeg = 2.2;
  private bFieldG = 0.8;
  private log10RBlob = 16.0;
  private log10GammaB = 3.6;
  private electronP1 = 2.0;
  private electronP2 = 3.8;
  private log10Le = 44.35;
  private log10Lp = 46.85;
  private log10EpMax = 15.8;
  private log10UExt = -4.2;
  private log10MBh = 8.8;

  private showSensitivities = true;
  private showEblIntrinsic = true;
  private showIcecubeObs = true;
  private showDiffuseFlux = true;

  private data: BlazarNeutrinoResult | null = null;
  private benchmarks: BlazarBenchmarksBundle | null = null;
  private fetchTimer: number | null = null;
  private reqSeq = 0;

  private statusEl!: HTMLElement;
  private presetSelect!: HTMLSelectElement;
  private kpiStripEl!: HTMLElement;

  private sedCanvas!: HTMLCanvasElement;
  private dopplerCanvas!: HTMLCanvasElement;
  private nuSpecCanvas!: HTMLCanvasElement;
  private aeffCanvas!: HTMLCanvasElement;
  private seqCanvas!: HTMLCanvasElement;
  private eblCanvas!: HTMLCanvasElement;

  private catalogBodyEl!: HTMLElement;
  private budgetCardEl!: HTMLElement;
  private refsCardEl!: HTMLElement;

  private resizeObserver: ResizeObserver | null = null;
  private abortCtrl: AbortController | null = null;
  private benchAbortCtrl: AbortController | null = null;
  private exportAbortCtrl: AbortController | null = null;
  private analysisTimer: ReturnType<typeof setTimeout> | null = null;
  private benchTimer: ReturnType<typeof setTimeout> | null = null;
  private exportTimer: ReturnType<typeof setTimeout> | null = null;
  private tabRafId: number | null = null;
  private unbindBackdrop: (() => void) | null = null;
  private unsubStore: (() => void) | null = null;

  constructor(private opts: BlazarNeutrinoModalOptions = {}) {
    this.el = document.createElement('div');
    this.el.className = 'modal-backdrop blz-backdrop';
    this.el.setAttribute('aria-hidden', 'true');
    this.render();
    this.bindEvents();

    this.unsubStore = store.subscribe((_state, changed) => {
      if (!this.destroyed && this.openFlag && changed.has('theme')) {
        this.renderActiveTabVisuals();
      }
    });
  }

  isOpen(): boolean {
    return this.openFlag;
  }

  open(): void {
    if (this.destroyed || this.openFlag) return;
    this.openFlag = true;
    this.el.classList.add('open');
    this.el.setAttribute('aria-hidden', 'false');
    (this._focusTrap ??= new ModalFocusTrap(this.el, {
      onEscape: () => this.close(),
    })).activate();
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
    this.cancelScheduledTabRender();
    this.cancelPendingRequests();
    if (!this.openFlag) return;
    this.openFlag = false;
    this._focusTrap?.deactivate({ restoreFocus: !opts?.silent });
    this.el.classList.remove('open');
    this.el.setAttribute('aria-hidden', 'true');
    if (!opts?.silent) uisfx.play('popover-close');
    this.detachResizeObserver();
    this.opts.onClose?.();
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this._unbindRovingTablists();
    this.unbindBackdrop?.();
    this.unbindBackdrop = null;
    this.openFlag = false;
    this.el.classList.remove('open');
    this.el.setAttribute('aria-hidden', 'true');
    this._focusTrap?.destroy();
    this._focusTrap = null;
    this.cancelScheduledTabRender();
    this.cancelPendingRequests();
    this.detachResizeObserver();
    this.unsubStore?.();
    this.unsubStore = null;
  }

  dispose(): void {
    this.destroy();
  }

  private cancelScheduledTabRender(): void {
    if (this.tabRafId !== null) {
      if (typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(this.tabRafId);
      }
      this.tabRafId = null;
    }
  }

  private clearTimerHandle(timer: ReturnType<typeof setTimeout> | null): null {
    if (timer !== null) {
      clearTimeout(timer);
    }
    return null;
  }

  private cancelPendingRequests(): void {
    if (this.fetchTimer !== null) {
      window.clearTimeout(this.fetchTimer);
      this.fetchTimer = null;
    }
    this.analysisTimer = this.clearTimerHandle(this.analysisTimer);
    this.benchTimer = this.clearTimerHandle(this.benchTimer);
    this.exportTimer = this.clearTimerHandle(this.exportTimer);
    this.abortCtrl?.abort();
    this.abortCtrl = null;
    this.benchAbortCtrl?.abort();
    this.benchAbortCtrl = null;
    this.exportAbortCtrl?.abort();
    this.exportAbortCtrl = null;
    this.reqSeq += 1;
  }

  private render(): void {
    this.el.innerHTML = `
      <div class="blz-card" role="dialog" aria-modal="true" aria-labelledby="blz-title">
        <div class="blz-header">
          <div class="blz-header-left">
            <span class="blz-header-icon">${iconSvg('shockwave', 14)}</span>
            <h2 id="blz-title" class="blz-title">Multi-Messenger Blazar &amp; IceCube Neutrino Lab</h2>
            <span class="blz-status mono" data-slot="status" role="status" aria-live="polite">Ready</span>
          </div>
          <div class="blz-header-controls">
            <div class="blz-select-wrap">
              <label class="blz-ctrl-label" for="blz-preset-select">Target</label>
              <select id="blz-preset-select" class="blz-select" data-slot="preset-select" data-cursor="pointer">
                <option value="txs0506_056">TXS 0506+056 (IceCube-170922A Blazar)</option>
                <option value="ngc1068_seyfert">NGC 1068 (Obscured Seyfert II Corona)</option>
                <option value="mrk421_hbl">Markarian 421 (TeV HBL Blazar)</option>
                <option value="3c279_fsrq">3C 279 (Luminous EC FSRQ)</option>
                <option value="pks1424_240">PKS 1424+240 (IceCube Hot Spot BL Lac)</option>
              </select>
            </div>
            <button class="blz-btn" type="button" data-action="export-csv" data-cursor="pointer" data-tooltip="Download broadband photon and neutrino SED as RFC-4180 CSV">CSV</button>
            <button class="blz-btn" type="button" data-action="export-latex" data-cursor="pointer" data-tooltip="Download ApJ deluxetable* LaTeX multi-messenger benchmark table">ApJ LaTeX</button>
            <button class="blz-btn" type="button" data-action="export-bibtex" data-cursor="pointer" data-tooltip="Download ADS BibTeX references">BibTeX</button>
            <button class="blz-btn" type="button" data-action="reset" data-cursor="pointer" data-tooltip="Reset sliders to active source preset">Reset</button>
            <button class="blz-close-btn" type="button" data-action="close" data-cursor="pointer" aria-label="Close Blazar Neutrino Lab">
              ${iconSvg('close', 14)}
            </button>
          </div>
        </div>

        <div class="blz-tabs" role="tablist" aria-label="Multi-Messenger Blazar Neutrino Views">
          <button id="blz-tab-sed" class="blz-tab-btn active" type="button" role="tab" tabindex="0" aria-selected="true" aria-controls="blz-panel-sed" data-tab="sed" data-cursor="pointer">
            1. Multi-Messenger Photon + Neutrino SED
          </button>
          <button id="blz-tab-neutrino" class="blz-tab-btn" type="button" role="tab" tabindex="-1" aria-selected="false" aria-controls="blz-panel-neutrino" data-tab="neutrino" data-cursor="pointer">
            2. IceCube Neutrino Spectrum &amp; Event Rate
          </button>
          <button id="blz-tab-sequence" class="blz-tab-btn" type="button" role="tab" tabindex="-1" aria-selected="false" aria-controls="blz-panel-sequence" data-tab="sequence" data-cursor="pointer">
            3. Blazar Sequence &amp; EBL Horizon
          </button>
          <button id="blz-tab-catalog" class="blz-tab-btn" type="button" role="tab" tabindex="-1" aria-selected="false" aria-controls="blz-panel-catalog" data-tab="catalog" data-cursor="pointer">
            4. Multi-Messenger Catalog &amp; Power Budget
          </button>
        </div>

        <div class="blz-body">
          <aside class="blz-sidebar">
            <div class="blz-section-head">Relativistic Jet / Corona Kinematics</div>

            <div class="blz-slider-row">
              <div class="blz-slider-head">
                <span>Redshift z</span>
                <span class="mono" data-val="redshift">0.3365</span>
              </div>
              <input type="range" min="0.002" max="2.5" step="0.002" value="0.3365" data-param="redshift" data-cursor="pointer" aria-label="Cosmological Redshift" />
            </div>

            <div class="blz-slider-row">
              <div class="blz-slider-head">
                <span>Bulk Lorentz &#915;</span>
                <span class="mono" data-val="gammaBulk">15.0</span>
              </div>
              <input type="range" min="1.0" max="40.0" step="0.5" value="15.0" data-param="gammaBulk" data-cursor="pointer" aria-label="Bulk Lorentz Factor" />
            </div>

            <div class="blz-slider-row">
              <div class="blz-slider-head">
                <span>Viewing Angle &#952;<sub>v</sub></span>
                <span class="mono" data-val="thetaV">2.2&#176;</span>
              </div>
              <input type="range" min="0.0" max="30.0" step="0.1" value="2.2" data-param="thetaV" data-cursor="pointer" aria-label="Jet Viewing Angle" />
            </div>

            <div class="blz-slider-row">
              <div class="blz-slider-head">
                <span>Declination &#948; (IceCube)</span>
                <span class="mono" data-val="declination">+5.7&#176;</span>
              </div>
              <input type="range" min="-70.0" max="70.0" step="0.5" value="5.69" data-param="declination" data-cursor="pointer" aria-label="Source Declination" />
            </div>

            <div class="blz-section-head">Magnetic &amp; Leptonic Zone</div>

            <div class="blz-slider-row">
              <div class="blz-slider-head">
                <span>Magnetic Field B</span>
                <span class="mono" data-val="bField">0.80 G</span>
              </div>
              <input type="range" min="0.05" max="50.0" step="0.05" value="0.80" data-param="bField" data-cursor="pointer" aria-label="Magnetic Field Strength" />
            </div>

            <div class="blz-slider-row">
              <div class="blz-slider-head">
                <span>log<sub>10</sub> R<sub>blob</sub></span>
                <span class="mono" data-val="logRBlob">16.00 cm</span>
              </div>
              <input type="range" min="13.2" max="17.5" step="0.05" value="16.0" data-param="logRBlob" data-cursor="pointer" aria-label="Emitting Blob Radius" />
            </div>

            <div class="blz-slider-row">
              <div class="blz-slider-head">
                <span>Electron Break log<sub>10</sub> &#947;<sub>b</sub></span>
                <span class="mono" data-val="logGammaB">3.60</span>
              </div>
              <input type="range" min="1.5" max="5.8" step="0.05" value="3.6" data-param="logGammaB" data-cursor="pointer" aria-label="Electron Break Lorentz Factor" />
            </div>

            <div class="blz-slider-row">
              <div class="blz-slider-head">
                <span>log<sub>10</sub> L<sub>e</sub> (Electrons)</span>
                <span class="mono" data-val="logLe">44.35 erg/s</span>
              </div>
              <input type="range" min="41.5" max="47.0" step="0.05" value="44.35" data-param="logLe" data-cursor="pointer" aria-label="Electron Luminosity" />
            </div>

            <div class="blz-slider-row">
              <div class="blz-slider-head">
                <span>External Field log<sub>10</sub> u<sub>ext</sub></span>
                <span class="mono" data-val="logUExt">-4.20</span>
              </div>
              <input type="range" min="-8.0" max="2.0" step="0.1" value="-4.2" data-param="logUExt" data-cursor="pointer" aria-label="External Photon Energy Density" />
            </div>

            <div class="blz-section-head">Hadronic Protons &amp; Neutrinos</div>

            <div class="blz-slider-row">
              <div class="blz-slider-head">
                <span>log<sub>10</sub> L<sub>p</sub> (Protons)</span>
                <span class="mono" data-val="logLp">46.85 erg/s</span>
              </div>
              <input type="range" min="42.0" max="49.0" step="0.05" value="46.85" data-param="logLp" data-cursor="pointer" aria-label="Proton Luminosity" />
            </div>

            <div class="blz-slider-row">
              <div class="blz-slider-head">
                <span>log<sub>10</sub> (E<sub>p,max</sub> / eV)</span>
                <span class="mono" data-val="logEpMax">15.80</span>
              </div>
              <input type="range" min="13.0" max="18.5" step="0.05" value="15.8" data-param="logEpMax" data-cursor="pointer" aria-label="Maximum Proton Energy" />
            </div>

            <div class="blz-toggles">
              <label class="blz-check" data-cursor="pointer">
                <input type="checkbox" checked data-toggle="sensitivities" data-cursor="pointer" />
                <span>Fermi-LAT / CTA / IceCube Limits</span>
              </label>
              <label class="blz-check" data-cursor="pointer">
                <input type="checkbox" checked data-toggle="eblIntrinsic" data-cursor="pointer" />
                <span>Intrinsic (Unattenuated) VHE</span>
              </label>
              <label class="blz-check" data-cursor="pointer">
                <input type="checkbox" checked data-toggle="icecubeObs" data-cursor="pointer" />
                <span>IceCube TXS 0506 / NGC 1068 Data</span>
              </label>
              <label class="blz-check" data-cursor="pointer">
                <input type="checkbox" checked data-toggle="diffuseFlux" data-cursor="pointer" />
                <span>IceCube Diffuse Benchmark</span>
              </label>
            </div>

            <div class="blz-physics-box">
              <div class="blz-physics-title">Lepto-Hadronic Multi-Messenger Engine</div>
              <div class="blz-physics-line">Synchrotron + SSA + SSC (KN) + EC + &#960;<sup>0</sup> Cascade</div>
              <div class="blz-physics-line">p&#947; &amp; pp Neutrinos (&#957;<sub>&#956;</sub> = 1/3 vacuum oscillation)</div>
              <div class="blz-physics-line">Dom&#237;nguez+11 EBL &amp; Internal &#964;<sub>&#947;&#947;</sub> Opacity</div>
            </div>
          </aside>

          <main class="blz-main">
            <div class="blz-kpi-strip" data-slot="kpi-strip"></div>

            <!-- Tab 1: Multi-Messenger Photon + Neutrino SED -->
            <section id="blz-panel-sed" class="blz-panel active" role="tabpanel" aria-labelledby="blz-tab-sed" aria-hidden="false" data-panel="sed">
              <div class="blz-grid-2">
                <div class="blz-canvas-card">
                  <div class="blz-card-head">
                    <span class="blz-card-title">Unified 20-Decade Photon + Neutrino SED (&#957;F<sub>&#957;</sub> &amp; E<sub>&#957;</sub><sup>2</sup>&#934;<sub>&#957;</sub>)</span>
                    <span class="blz-badge mono" data-badge="sed-badge">Lepto-Hadronic</span>
                  </div>
                  <div class="blz-canvas-wrap blz-tall-wrap">
                    <canvas role="img" class="blz-canvas" data-canvas="sed" data-cursor="crosshair" aria-label="Blazar Neutrino SED plot"></canvas>
                  </div>
                </div>
                <div class="blz-canvas-card">
                  <div class="blz-card-head">
                    <span class="blz-card-title">Relativistic Doppler Beaming &#948;<sub>D</sub>(&#952;<sub>v</sub>) &amp; Jet Power Budget</span>
                    <span class="blz-badge mono" data-badge="doppler-badge">&#948;D = 22.5</span>
                  </div>
                  <div class="blz-canvas-wrap blz-tall-wrap">
                    <canvas role="img" class="blz-canvas" data-canvas="doppler" data-cursor="crosshair" aria-label="Blazar Neutrino doppler plot"></canvas>
                  </div>
                </div>
              </div>
            </section>

            <!-- Tab 2: IceCube Neutrino Spectrum & Event Rate -->
            <section id="blz-panel-neutrino" class="blz-panel" role="tabpanel" aria-labelledby="blz-tab-neutrino" aria-hidden="true" hidden data-panel="neutrino">
              <div class="blz-grid-2">
                <div class="blz-canvas-card">
                  <div class="blz-card-head">
                    <span class="blz-card-title">Hadronic Neutrino Spectrum E<sub>&#957;</sub><sup>2</sup>&#934;<sub>&#957;</sub> (100 GeV to 100 PeV)</span>
                    <span class="blz-badge mono" data-badge="nu-badge">p&#947; + pp</span>
                  </div>
                  <div class="blz-canvas-wrap blz-tall-wrap">
                    <canvas role="img" class="blz-canvas" data-canvas="nuSpec" data-cursor="crosshair" aria-label="Blazar Neutrino nuSpec plot"></canvas>
                  </div>
                </div>
                <div class="blz-canvas-card">
                  <div class="blz-card-head">
                    <span class="blz-card-title">IceCube Effective Area A<sub>eff</sub>(E<sub>&#957;</sub>, &#948;) &amp; Differential Rate dN<sub>&#957;</sub>/dlog E</span>
                    <span class="blz-badge mono" data-badge="aeff-badge">IC86 Point Source</span>
                  </div>
                  <div class="blz-canvas-wrap blz-tall-wrap">
                    <canvas role="img" class="blz-canvas" data-canvas="aeff" data-cursor="crosshair" aria-label="Blazar Neutrino aeff plot"></canvas>
                  </div>
                </div>
              </div>
            </section>

            <!-- Tab 3: Blazar Sequence & EBL Horizon -->
            <section id="blz-panel-sequence" class="blz-panel" role="tabpanel" aria-labelledby="blz-tab-sequence" aria-hidden="true" hidden data-panel="sequence">
              <div class="blz-grid-2">
                <div class="blz-canvas-card">
                  <div class="blz-card-head">
                    <span class="blz-card-title">Ghisellini+17 Blazar Sequence (&#957;<sub>sync,pk</sub> vs &#957;L<sub>&#957;,pk</sub>)</span>
                    <span class="blz-badge mono" data-badge="seq-badge">FSRQ / LBL / IBL / HBL</span>
                  </div>
                  <div class="blz-canvas-wrap blz-tall-wrap">
                    <canvas role="img" class="blz-canvas" data-canvas="seq" data-cursor="crosshair" aria-label="Blazar Neutrino seq plot"></canvas>
                  </div>
                </div>
                <div class="blz-canvas-card">
                  <div class="blz-card-head">
                    <span class="blz-card-title">Dom&#237;nguez+11 EBL &#947;&#947; Optical Depth &#964;<sub>EBL</sub>(E, z) &amp; Cosmic Horizon</span>
                    <span class="blz-badge mono" data-badge="ebl-badge">&#964;(1 TeV) = 3.4</span>
                  </div>
                  <div class="blz-canvas-wrap blz-tall-wrap">
                    <canvas role="img" class="blz-canvas" data-canvas="ebl" data-cursor="crosshair" aria-label="Blazar Neutrino ebl plot"></canvas>
                  </div>
                </div>
              </div>
            </section>

            <!-- Tab 4: Multi-Messenger Catalog & Power Budget -->
            <section id="blz-panel-catalog" class="blz-panel" role="tabpanel" aria-labelledby="blz-tab-catalog" aria-hidden="true" hidden data-panel="catalog">
              <div class="blz-table-card">
                <div class="blz-card-head">
                  <span class="blz-card-title">Landmark Multi-Messenger Blazar &amp; Seyfert Neutrino Scorecard (IceCube / Fermi-LAT / MAGIC / CTA)</span>
                  <span class="blz-badge mono">Click any row to load source</span>
                </div>
                <div class="blz-table-scroll">
                  <table class="blz-table">
                    <thead>
                      <tr>
                        <th>Source</th>
                        <th>Class</th>
                        <th>z</th>
                        <th>&#948; (deg)</th>
                        <th>d<sub>L</sub> (Mpc)</th>
                        <th>&#948;<sub>D</sub></th>
                        <th>log &#957;<sub>sync</sub></th>
                        <th>CD</th>
                        <th>&#964;<sub>&#947;&#947;,int</sub></th>
                        <th>&#964;<sub>EBL</sub>(1 TeV)</th>
                        <th>E<sub>&#957;,pk</sub></th>
                        <th>N<sub>&#957;</sub> / yr</th>
                        <th>IceCube &#963;</th>
                        <th>log P<sub>jet</sub></th>
                      </tr>
                    </thead>
                    <tbody data-slot="catalog-tbody"></tbody>
                  </table>
                </div>
              </div>
              <div class="blz-grid-2">
                <div class="blz-diag-card" data-slot="budget-card"></div>
                <div class="blz-diag-card" data-slot="refs-card"></div>
              </div>
            </section>
          </main>
        </div>
      </div>
    `;

    this.statusEl = this.el.querySelector('[data-slot="status"]')!;
    this.presetSelect = this.el.querySelector('[data-slot="preset-select"]')!;
    this.kpiStripEl = this.el.querySelector('[data-slot="kpi-strip"]')!;
    this.catalogBodyEl = this.el.querySelector('[data-slot="catalog-tbody"]')!;
    this.budgetCardEl = this.el.querySelector('[data-slot="budget-card"]')!;
    this.refsCardEl = this.el.querySelector('[data-slot="refs-card"]')!;

    this.sedCanvas = this.el.querySelector('[data-canvas="sed"]')!;
    this.dopplerCanvas = this.el.querySelector('[data-canvas="doppler"]')!;
    this.nuSpecCanvas = this.el.querySelector('[data-canvas="nuSpec"]')!;
    this.aeffCanvas = this.el.querySelector('[data-canvas="aeff"]')!;
    this.seqCanvas = this.el.querySelector('[data-canvas="seq"]')!;
    this.eblCanvas = this.el.querySelector('[data-canvas="ebl"]')!;
    this.renderColdSkeletons();
  }

  private renderColdSkeletons(): void {
    if (!this.data) {
      if (this.kpiStripEl) {
        this.kpiStripEl.innerHTML = `<div style="grid-column:1 / -1">${renderSkeletonCardStack({
          label: 'Loading multi-messenger blazar and neutrino telemetry',
          cards: [{ titleWidth: 42, lineWidths: [76, 54], compact: true }],
        })}</div>`;
      }
      if (this.catalogBodyEl) {
        this.catalogBodyEl.innerHTML = `<tr><td colspan="14">${renderSkeletonCardStack({
          label: 'Loading multi-messenger blazar catalog',
          cards: [
            { titleWidth: 46, lineWidths: [82], compact: true },
            { titleWidth: 38, lineWidths: [74], compact: true },
          ],
        })}</td></tr>`;
      }
      if (this.budgetCardEl) {
        this.budgetCardEl.innerHTML = renderSkeletonLines({
          label: 'Computing blazar jet power budget',
          widths: [56, 84, 72, 60],
          includeTitle: true,
        });
      }
    }
    if (!this.benchmarks && this.benchAbortCtrl !== null) {
      if (this.refsCardEl) {
        this.refsCardEl.innerHTML = renderSkeletonLines({
          label: 'Loading blazar and IceCube literature references',
          widths: [60, 88, 76, 64],
          includeTitle: true,
        });
      }
    }
  }

  private bindEvents(): void {
    this.unbindBackdrop?.();
    this.unbindBackdrop = bindBackdropClickGuard(this.el, () => {
      if (!this.destroyed) this.close();
    });

    this.el.querySelector('[data-action="close"]')?.addEventListener('click', () => {
      if (!this.destroyed) this.close();
    });

    this.el.querySelector('[data-action="reset"]')?.addEventListener('click', () => {
      if (this.destroyed) return;
      uisfx.play('click');
      this.applyPresetDefaults(this.preset);
      void this.fetchAnalysis();
    });

    this.el.querySelector('[data-action="export-csv"]')?.addEventListener('click', () => {
      if (!this.destroyed) void this.runExport('csv');
    });
    this.el.querySelector('[data-action="export-latex"]')?.addEventListener('click', () => {
      if (!this.destroyed) void this.runExport('latex');
    });
    this.el.querySelector('[data-action="export-bibtex"]')?.addEventListener('click', () => {
      if (!this.destroyed) void this.runExport('bibtex');
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (this.destroyed) return;
        const tab = normalizeTabId(btn.dataset.tab);
        if (!tab || tab === this.activeTab) return;
        uisfx.play('click');
        this.setActiveTab(tab);
      });
    });

    this.presetSelect?.addEventListener('change', () => {
      if (this.destroyed || !this.presetSelect) return;
      const next = normalizePresetId(this.presetSelect.value);
      if (!next) {
        this.presetSelect.value = this.preset;
        return;
      }
      this.preset = next;
      uisfx.play('click');
      this.applyPresetDefaults(this.preset);
      void this.fetchAnalysis();
    });

    const bindSlider = (
      param: keyof typeof PARAM_BOUNDS,
      getCurrent: () => number,
      onValue: (val: number) => void,
    ) => {
      const input = this.el.querySelector<HTMLInputElement>(`input[data-param="${param}"]`);
      if (!input) return;
      const [min, max] = PARAM_BOUNDS[param];
      input.addEventListener('input', () => {
        if (this.destroyed) return;
        const parsed = parseFloat(input.value);
        if (!Number.isFinite(parsed)) {
          input.value = String(getCurrent());
          return;
        }
        const clamped = Math.max(min, Math.min(max, parsed));
        if (clamped !== parsed) {
          input.value = String(clamped);
        }
        onValue(clamped);
        this.syncSliderReadouts();
        this.scheduleFetch();
      });
    };

    bindSlider('redshift', () => this.redshift, (v) => {
      this.redshift = v;
    });
    bindSlider('gammaBulk', () => this.gammaBulk, (v) => {
      this.gammaBulk = v;
    });
    bindSlider('thetaV', () => this.thetaVDeg, (v) => {
      this.thetaVDeg = v;
    });
    bindSlider('declination', () => this.declinationDeg, (v) => {
      this.declinationDeg = v;
    });
    bindSlider('bField', () => this.bFieldG, (v) => {
      this.bFieldG = v;
    });
    bindSlider('logRBlob', () => this.log10RBlob, (v) => {
      this.log10RBlob = v;
    });
    bindSlider('logGammaB', () => this.log10GammaB, (v) => {
      this.log10GammaB = v;
    });
    bindSlider('logLe', () => this.log10Le, (v) => {
      this.log10Le = v;
    });
    bindSlider('logUExt', () => this.log10UExt, (v) => {
      this.log10UExt = v;
    });
    bindSlider('logLp', () => this.log10Lp, (v) => {
      this.log10Lp = v;
    });
    bindSlider('logEpMax', () => this.log10EpMax, (v) => {
      this.log10EpMax = v;
    });

    const bindToggle = (name: string, setter: (v: boolean) => void) => {
      const input = this.el.querySelector<HTMLInputElement>(`input[data-toggle="${name}"]`);
      if (!input) return;
      input.addEventListener('change', () => {
        if (this.destroyed) return;
        setter(Boolean(input.checked));
        this.renderActiveTabVisuals();
      });
    };

    bindToggle('sensitivities', (v) => {
      this.showSensitivities = v;
    });
    bindToggle('eblIntrinsic', (v) => {
      this.showEblIntrinsic = v;
    });
    bindToggle('icecubeObs', (v) => {
      this.showIcecubeObs = v;
    });
    bindToggle('diffuseFlux', (v) => {
      this.showDiffuseFlux = v;
    });
  }

  private applyPresetDefaults(id: BlazarPresetId): void {
    const validId = normalizePresetId(id);
    if (!validId) return;
    const f = FALLBACK_PRESET_PARAMS[validId];
    const spec = this.benchmarks?.presets.find((p) => p.id === validId);
    if (spec) {
      this.redshift = clampFinite(spec.redshift, ...PARAM_BOUNDS.redshift, f[0]);
      this.declinationDeg = clampFinite(spec.declination_deg, ...PARAM_BOUNDS.declination, f[1]);
      this.gammaBulk = clampFinite(spec.gamma_bulk, ...PARAM_BOUNDS.gammaBulk, f[2]);
      this.thetaVDeg = clampFinite(spec.theta_v_deg, ...PARAM_BOUNDS.thetaV, f[3]);
      this.bFieldG = clampFinite(spec.b_field_g, ...PARAM_BOUNDS.bField, f[4]);
      this.log10RBlob = clampFinite(spec.log10_r_blob_cm, ...PARAM_BOUNDS.logRBlob, f[5]);
      this.log10GammaB = clampFinite(spec.log10_gamma_b, ...PARAM_BOUNDS.logGammaB, f[6]);
      this.electronP1 = clampFinite(spec.electron_p1, ...PARAM_BOUNDS.electronP1, f[7]);
      this.electronP2 = clampFinite(spec.electron_p2, ...PARAM_BOUNDS.electronP2, f[8]);
      this.log10Le = clampFinite(spec.log10_l_e_erg_s, ...PARAM_BOUNDS.logLe, f[9]);
      this.log10Lp = clampFinite(spec.log10_l_p_erg_s, ...PARAM_BOUNDS.logLp, f[10]);
      this.log10EpMax = clampFinite(spec.log10_ep_max_ev, ...PARAM_BOUNDS.logEpMax, f[11]);
      this.log10UExt = clampFinite(spec.log10_u_ext_cgs, ...PARAM_BOUNDS.logUExt, f[12]);
      this.log10MBh = clampFinite(spec.log10_m_bh_msun, ...PARAM_BOUNDS.logMBh, f[13]);
      this.syncControlsToState();
      return;
    }

    [
      this.redshift,
      this.declinationDeg,
      this.gammaBulk,
      this.thetaVDeg,
      this.bFieldG,
      this.log10RBlob,
      this.log10GammaB,
      this.electronP1,
      this.electronP2,
      this.log10Le,
      this.log10Lp,
      this.log10EpMax,
      this.log10UExt,
      this.log10MBh,
    ] = f;
    this.syncControlsToState();
  }

  private syncControlsToState(): void {
    if (this.presetSelect) {
      this.presetSelect.value = this.preset;
    }
    const setSlider = (param: string, val: number) => {
      const inp = this.el.querySelector<HTMLInputElement>(`input[data-param="${param}"]`);
      if (inp && Number.isFinite(val)) inp.value = String(val);
    };
    setSlider('redshift', this.redshift);
    setSlider('gammaBulk', this.gammaBulk);
    setSlider('thetaV', this.thetaVDeg);
    setSlider('declination', this.declinationDeg);
    setSlider('bField', this.bFieldG);
    setSlider('logRBlob', this.log10RBlob);
    setSlider('logGammaB', this.log10GammaB);
    setSlider('logLe', this.log10Le);
    setSlider('logUExt', this.log10UExt);
    setSlider('logLp', this.log10Lp);
    setSlider('logEpMax', this.log10EpMax);
    this.syncSliderReadouts();
  }

  private syncSliderReadouts(): void {
    const setVal = (key: string, html: string) => {
      const el = this.el.querySelector(`[data-val="${key}"]`);
      if (el) el.innerHTML = html;
    };
    const zDigits = Number.isFinite(this.redshift) && this.redshift < 0.05 ? 4 : 3;
    setVal('redshift', safeFixed(this.redshift, zDigits));
    setVal('gammaBulk', safeFixed(this.gammaBulk, 1));
    setVal('thetaV', `${safeFixed(this.thetaVDeg, 1)}&#176;`);
    if (Number.isFinite(this.declinationDeg)) {
      const decVal = Math.abs(this.declinationDeg) < 0.05 ? 0.0 : this.declinationDeg;
      const decSign = decVal > 0 ? '+' : '';
      setVal('declination', `${decSign}${decVal.toFixed(1)}&#176;`);
    } else {
      setVal('declination', '\u2014');
    }
    setVal('bField', `${safeFixed(this.bFieldG, 2)} G`);
    setVal('logRBlob', `${safeFixed(this.log10RBlob, 2)} cm`);
    setVal('logGammaB', safeFixed(this.log10GammaB, 2));
    setVal('logLe', `${safeFixed(this.log10Le, 2)} erg/s`);
    setVal('logUExt', safeFixed(this.log10UExt, 2));
    setVal('logLp', `${safeFixed(this.log10Lp, 2)} erg/s`);
    setVal('logEpMax', safeFixed(this.log10EpMax, 2));
  }

  private setActiveTab(tab: BlazarTabId): void {
    const validTab = normalizeTabId(tab);
    if (!validTab || this.destroyed) return;
    this.activeTab = validTab;
    syncRovingTablistState(
      Array.from(this.el.querySelectorAll<HTMLButtonElement>('[data-tab]')),
      (btn) => btn.dataset.tab === validTab,
    );
    this.el.querySelectorAll<HTMLElement>('[data-panel]').forEach((panel) => {
      const active = panel.dataset.panel === validTab;
      panel.classList.toggle('active', active);
      panel.setAttribute('aria-hidden', active ? 'false' : 'true');
      panel.hidden = !active;
    });
    this.cancelScheduledTabRender();
    if (typeof requestAnimationFrame === 'function') {
      this.tabRafId = requestAnimationFrame(() => {
        this.tabRafId = null;
        if (this.destroyed || !this.openFlag) return;
        this.renderActiveTabVisuals();
      });
    } else if (this.openFlag) {
      this.renderActiveTabVisuals();
    }
  }

  private attachResizeObserver(): void {
    if (this.resizeObserver || typeof ResizeObserver === 'undefined') return;
    this.resizeObserver = new ResizeObserver(() => {
      if (!this.destroyed && this.openFlag && this.data) {
        this.renderActiveTabVisuals();
      }
    });
    const main = this.el.querySelector('.blz-main');
    if (main) this.resizeObserver.observe(main);
  }

  private detachResizeObserver(): void {
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
  }

  private scheduleFetch(): void {
    if (this.destroyed) return;
    if (this.fetchTimer !== null) {
      window.clearTimeout(this.fetchTimer);
    }
    this.fetchTimer = window.setTimeout(() => {
      this.fetchTimer = null;
      if (this.destroyed || !this.openFlag) return;
      void this.fetchAnalysis();
    }, 90);
  }

  private buildApiPayload(): Record<string, unknown> {
    return {
      preset: this.preset,
      redshift: this.redshift,
      declination_deg: this.declinationDeg,
      gamma_bulk: this.gammaBulk,
      theta_v_deg: this.thetaVDeg,
      b_field_g: this.bFieldG,
      log10_r_blob_cm: this.log10RBlob,
      log10_gamma_b: this.log10GammaB,
      electron_p1: this.electronP1,
      electron_p2: this.electronP2,
      log10_l_e_erg_s: this.log10Le,
      log10_l_p_erg_s: this.log10Lp,
      log10_ep_max_ev: this.log10EpMax,
      log10_u_ext_cgs: this.log10UExt,
      log10_m_bh_msun: this.log10MBh,
    };
  }

  private async loadBenchmarks(): Promise<void> {
    if (this.destroyed) return;
    this.benchAbortCtrl?.abort();
    this.benchTimer = this.clearTimerHandle(this.benchTimer);
    const ctrl = new AbortController();
    this.benchAbortCtrl = ctrl;
    const timer = setTimeout(() => ctrl.abort(), BENCHMARKS_TIMEOUT_MS);
    this.benchTimer = timer;
    this.renderColdSkeletons();
    try {
      const res = await fetch(`${API_BASE}/api/blazar-neutrino/benchmarks`, { signal: ctrl.signal });
      if (!res.ok) {
        if (!this.destroyed && !this.benchmarks && this.refsCardEl) this.refsCardEl.innerHTML = '';
        return;
      }
      const raw = await res.json();
      if (this.destroyed || ctrl.signal.aborted) return;
      const bench = normalizeBenchmarksBundle(raw);
      if (!bench) {
        if (!this.benchmarks && this.refsCardEl) this.refsCardEl.innerHTML = '';
        return;
      }
      this.benchmarks = bench;
      this.renderCatalogTab();
    } catch {
      if (!this.destroyed && !ctrl.signal.aborted && !this.benchmarks && this.refsCardEl) {
        this.refsCardEl.innerHTML = '';
      }
    } finally {
      if (this.benchTimer === timer) this.benchTimer = this.clearTimerHandle(timer);
      if (this.benchAbortCtrl === ctrl) this.benchAbortCtrl = null;
    }
  }

  private async fetchAnalysis(): Promise<void> {
    if (this.destroyed) return;
    this.abortCtrl?.abort();
    this.analysisTimer = this.clearTimerHandle(this.analysisTimer);
    const ctrl = new AbortController();
    this.abortCtrl = ctrl;
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      ctrl.abort();
    }, ANALYSIS_TIMEOUT_MS);
    this.analysisTimer = timer;
    const seq = ++this.reqSeq;
    if (this.statusEl) this.statusEl.textContent = 'Computing SED...';
    this.renderColdSkeletons();
    try {
      const res = await fetch(`${API_BASE}/api/blazar-neutrino/analyze`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: ctrl.signal,
        body: JSON.stringify(this.buildApiPayload()),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const raw = await res.json();
      if (this.destroyed || ctrl.signal.aborted || seq !== this.reqSeq) return;
      const json = normalizeBlazarResult(raw);
      if (!json) {
        throw new Error('Malformed analysis response');
      }
      this.data = json;
      if (this.statusEl) {
        this.statusEl.textContent = `Ready\u2003${safeFixed(json.elapsed_ms, 1, '0.0')} ms`;
      }
      this.renderKpis();
      this.renderCatalogTab();
      this.renderActiveTabVisuals();
    } catch (err) {
      if (this.destroyed || seq !== this.reqSeq) return;
      if (ctrl.signal.aborted && !timedOut) return;
      if ((err as { name?: string })?.name === 'AbortError' && !timedOut) return;
      if (!this.data) {
        if (this.kpiStripEl) this.kpiStripEl.innerHTML = '';
        if (this.catalogBodyEl) this.catalogBodyEl.innerHTML = '';
        if (this.budgetCardEl) this.budgetCardEl.innerHTML = '';
      }
      if (this.statusEl) {
        this.statusEl.textContent = timedOut
          ? 'Error: Analysis request timed out'
          : `Error: ${safeErrorMessage(err)}`;
      }
    } finally {
      if (this.analysisTimer === timer) this.analysisTimer = this.clearTimerHandle(timer);
      if (this.abortCtrl === ctrl) this.abortCtrl = null;
    }
  }

  private async runExport(format: 'csv' | 'latex' | 'bibtex'): Promise<void> {
    if (this.destroyed) return;
    this.exportAbortCtrl?.abort();
    this.exportTimer = this.clearTimerHandle(this.exportTimer);
    const ctrl = new AbortController();
    this.exportAbortCtrl = ctrl;
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      ctrl.abort();
    }, EXPORT_TIMEOUT_MS);
    this.exportTimer = timer;
    try {
      const res = await fetch(`${API_BASE}/api/blazar-neutrino/export`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: ctrl.signal,
        body: JSON.stringify({ format, params: this.buildApiPayload() }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const raw = await res.json();
      if (this.destroyed || ctrl.signal.aborted) return;
      if (!isRecord(raw) || typeof raw.filename !== 'string' || typeof raw.content !== 'string') {
        throw new Error('Malformed export response');
      }
      const ext = format === 'latex' ? 'tex' : format === 'bibtex' ? 'bib' : 'csv';
      const filename = sanitizeExportFilename(raw.filename, `blazar-neutrino.${ext}`);
      const mime =
        format === 'csv'
          ? 'text/csv;charset=utf-8'
          : format === 'latex'
            ? 'application/x-tex;charset=utf-8'
            : 'application/x-bibtex;charset=utf-8';
      downloadTextFile(raw.content, filename, mime);
      uisfx.play('select');
      this.opts.onNotify?.(`Exported ${filename}`, 'Blazar & IceCube Neutrino Lab');
    } catch (err) {
      if (this.destroyed) return;
      if (ctrl.signal.aborted && !timedOut) return;
      if ((err as { name?: string })?.name === 'AbortError' && !timedOut) return;
      const msg = timedOut ? 'Export request timed out' : safeErrorMessage(err);
      this.opts.onNotify?.('Blazar neutrino export failed', msg);
    } finally {
      if (this.exportTimer === timer) this.exportTimer = this.clearTimerHandle(timer);
      if (this.exportAbortCtrl === ctrl) this.exportAbortCtrl = null;
    }
  }

  private renderKpis(): void {
    const d = this.data;
    if (!d || !this.kpiStripEl) return;

    const badgeSed = this.el.querySelector('[data-badge="sed-badge"]');
    if (badgeSed) {
      badgeSed.textContent = d.is_gamma_opaque_corona
        ? 'Gamma-Opaque Corona'
        : `${d.blazar_sequence_class}\u2003CD = ${safeFixed(d.compton_dominance, 2)}`;
    }
    const badgeDop = this.el.querySelector('[data-badge="doppler-badge"]');
    if (badgeDop) {
      badgeDop.textContent = `\u03b4D = ${safeFixed(d.doppler_delta_d, 2)}\u2003\u0393 = ${safeFixed(d.gamma_bulk, 1)}`;
    }
    const badgeNu = this.el.querySelector('[data-badge="nu-badge"]');
    if (badgeNu) {
      badgeNu.textContent = `Epk = ${fmtEnergyTev(d.e_nu_peak_tev)}\u2003\u03bep = ${fmtSci(d.baryonic_loading_xi_p, 1)}`;
    }
    const badgeAeff = this.el.querySelector('[data-badge="aeff-badge"]');
    if (badgeAeff) {
      const decStr = Number.isFinite(d.declination_deg)
        ? (() => {
            const decClean = Math.abs(d.declination_deg) < 0.05 ? 0.0 : d.declination_deg;
            return `${decClean > 0 ? '+' : ''}${decClean.toFixed(1)}\u00b0`;
          })()
        : '\u2014';
      badgeAeff.textContent = `${safeFixed(d.expected_numu_events_per_yr, 2)} ev/yr\u2003\u03b4 = ${decStr}`;
    }
    const badgeSeq = this.el.querySelector('[data-badge="seq-badge"]');
    if (badgeSeq) {
      badgeSeq.textContent = `${d.blazar_sequence_class}\u2003log \u03bdsync = ${safeFixed(d.log10_nu_sync_pk_hz, 2)}`;
    }
    const badgeEbl = this.el.querySelector('[data-badge="ebl-badge"]');
    if (badgeEbl) {
      const zDigits = Number.isFinite(d.redshift) && d.redshift < 0.05 ? 4 : 3;
      badgeEbl.textContent = `\u03c4EBL(1 TeV) = ${safeFixed(d.tau_ebl_1tev, 2)}\u2003z = ${safeFixed(d.redshift, zDigits)}`;
    }

    const rateVal = Number.isFinite(d.expected_numu_events_per_yr) ? d.expected_numu_events_per_yr : 0;
    const rateClass =
      rateVal >= 0.5 ? 'blz-kpi-good' : rateVal >= 0.1 ? 'blz-kpi-accent' : '';
    const opClass = d.is_gamma_opaque_corona ? 'blz-kpi-warn' : '';
    const rateStr = Number.isFinite(d.expected_numu_events_per_yr)
      ? d.expected_numu_events_per_yr < 10
        ? d.expected_numu_events_per_yr.toFixed(3)
        : d.expected_numu_events_per_yr.toFixed(1)
      : '\u2014';
    const tauIntStr = Number.isFinite(d.tau_gg_internal_10gev)
      ? d.tau_gg_internal_10gev < 100
        ? d.tau_gg_internal_10gev.toFixed(2)
        : '>100'
      : '\u2014';
    const distStr = Number.isFinite(d.d_l_mpc)
      ? d.d_l_mpc < 1000
        ? `${d.d_l_mpc.toFixed(1)} Mpc`
        : `${(d.d_l_mpc / 1000).toFixed(2)} Gpc`
      : '\u2014';

    this.kpiStripEl.innerHTML = `
      <div class="blz-kpi blz-kpi-accent">
        <div class="blz-kpi-label">Doppler Factor &#948;<sub>D</sub></div>
        <div class="blz-kpi-val mono">${safeFixed(d.doppler_delta_d, 2)}</div>
        <div class="blz-kpi-sub">&#915; = ${safeFixed(d.gamma_bulk, 1)}\u2003&#952;<sub>v</sub> = ${safeFixed(d.theta_v_deg, 1)}&#176;</div>
      </div>
      <div class="blz-kpi ${rateClass}">
        <div class="blz-kpi-label">IceCube Rate N<sub>&#957;&#956;</sub> / yr</div>
        <div class="blz-kpi-val mono">${rateStr} yr<sup>-1</sup></div>
        <div class="blz-kpi-sub">10 yr: ${safeFixed(d.expected_numu_events_10yr, 1)}\u2003Peak ${fmtEnergyTev(d.e_nu_peak_tev)}</div>
      </div>
      <div class="blz-kpi">
        <div class="blz-kpi-label">Synchrotron Peak &#957;<sub>sync</sub></div>
        <div class="blz-kpi-val mono">10<sup>${safeFixed(d.log10_nu_sync_pk_hz, 2)}</sup> Hz</div>
        <div class="blz-kpi-sub">Class: ${escapeHtml(d.blazar_sequence_class)}</div>
      </div>
      <div class="blz-kpi ${opClass}">
        <div class="blz-kpi-label">Compton Dom. &amp; &#964;<sub>&#947;&#947;</sub></div>
        <div class="blz-kpi-val mono">CD = ${safeFixed(d.compton_dominance, 2)}</div>
        <div class="blz-kpi-sub">&#964;<sub>int</sub>(10 GeV) = ${tauIntStr}</div>
      </div>
      <div class="blz-kpi">
        <div class="blz-kpi-label">EBL Depth &#964;<sub>EBL</sub>(1 TeV)</div>
        <div class="blz-kpi-val mono">${safeFixed(d.tau_ebl_1tev, 2)}</div>
        <div class="blz-kpi-sub">d<sub>L</sub> = ${distStr}</div>
      </div>
      <div class="blz-kpi">
        <div class="blz-kpi-label">Jet Power P<sub>jet</sub> / L<sub>Edd</sub></div>
        <div class="blz-kpi-val mono">${fmtSci(d.power_budget.eddington_ratio, 2)}</div>
        <div class="blz-kpi-sub">P<sub>jet</sub> = 10<sup>${safeLog10FloorFixed(d.power_budget.p_jet_total_erg_s, 1e30, 2)}</sup> erg/s</div>
      </div>
    `;
  }

  private renderActiveTabVisuals(): void {
    if (!this.data) return;
    if (this.activeTab === 'sed') {
      this.drawUnifiedSed();
      this.drawDopplerAndPower();
    } else if (this.activeTab === 'neutrino') {
      this.drawNeutrinoSpectrum();
      this.drawEffectiveAreaAndRate();
    } else if (this.activeTab === 'sequence') {
      this.drawBlazarSequence();
      this.drawEblHorizon();
    }
  }

  // -------------------------------------------------------------------------
  // Tab 1 Left: Unified 20-Decade Photon + Neutrino SED
  // -------------------------------------------------------------------------
  private drawUnifiedSed(): void {
    const setup = setupHiDpiCanvas(this.sedCanvas);
    if (!setup || !this.data) return;
    const { ctx, w, h } = setup;
    const th = getPlotTheme();
    const d = this.data;

    ctx.fillStyle = th.panelBg;
    ctx.fillRect(0, 0, w, h);

    const padL = 62;
    const padR = 24;
    const padT = 36;
    const padB = 46;
    const pw = Math.max(40, w - padL - padR);
    const ph = Math.max(40, h - padT - padB);

    const logNuMin = 9.0;
    const logNuMax = 30.0;
    const logYMin = -15.5;
    const logYMax = -8.5;

    const xOf = (logNu: number) => padL + ((logNu - logNuMin) / (logNuMax - logNuMin)) * pw;
    const yOf = (logF: number) => padT + ((logYMax - logF) / (logYMax - logYMin)) * ph;

    // Grid
    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    for (let ln = 10; ln <= 30; ln += 2) {
      const x = xOf(ln);
      ctx.beginPath();
      ctx.moveTo(x, padT);
      ctx.lineTo(x, padT + ph);
      ctx.stroke();
    }
    for (let ly = -15; ly <= -9; ly += 1) {
      const y = yOf(ly);
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + pw, y);
      ctx.stroke();
    }

    // Top energy landmarks (Radio, Opt, keV, GeV, TeV, PeV)
    const landmarks: Array<[number, string]> = [
      [9.5, 'Radio'],
      [14.7, 'Opt'],
      [17.38, '1 keV'],
      [23.38, '1 GeV'],
      [26.38, '1 TeV'],
      [29.38, '1 PeV'],
    ];
    ctx.font = `10px ${UI_MONO}`;
    ctx.fillStyle = th.textMuted;
    ctx.textAlign = 'center';
    for (const [ln, lbl] of landmarks) {
      const x = xOf(ln);
      if (x >= padL + 10 && x <= padL + pw - 10) {
        ctx.fillText(lbl, x, padT - 10);
        ctx.strokeStyle = th.border;
        ctx.beginPath();
        ctx.moveTo(x, padT - 4);
        ctx.lineTo(x, padT);
        ctx.stroke();
      }
    }

    ctx.save();
    ctx.beginPath();
    ctx.rect(padL, padT, pw, ph);
    ctx.clip();

    // Sensitivity overlays (Fermi-LAT, CTA, IceCube)
    if (this.showSensitivities) {
      const sensColors: Record<string, string> = {
        fermi_lat: th.amber,
        cta_50h: th.rose,
        icecube_10yr: th.teal,
      };
      for (const s of d.sensitivities) {
        if (!Array.isArray(s.points) || s.points.length === 0) continue;
        const col = sensColors[s.id] ?? th.slate;
        ctx.strokeStyle = col;
        ctx.lineWidth = 1.4;
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        let started = false;
        for (const p of s.points) {
          if (!isRecord(p) || !Number.isFinite(p.freq_hz) || !Number.isFinite(p.nu_fnu_cgs)) continue;
          const x = xOf(Math.log10(Math.max(1, p.freq_hz)));
          const y = yOf(Math.log10(Math.max(1e-30, p.nu_fnu_cgs)));
          if (!started) {
            ctx.moveTo(x, y);
            started = true;
          } else {
            ctx.lineTo(x, y);
          }
        }
        ctx.stroke();
        ctx.setLineDash([]);
        if (started) {
          const midPt = s.points[Math.floor(s.points.length / 2)];
          if (isRecord(midPt) && Number.isFinite(midPt.freq_hz) && Number.isFinite(midPt.nu_fnu_cgs)) {
            ctx.fillStyle = col;
            ctx.font = `600 9.5px ${UI_SANS}`;
            ctx.textAlign = 'center';
            const mx = xOf(Math.log10(Math.max(1, midPt.freq_hz)));
            const my = yOf(Math.log10(Math.max(1e-30, midPt.nu_fnu_cgs)));
            const yOff = s.id === 'fermi_lat' ? 14 : s.id === 'cta_50h' ? 14 : -8;
            ctx.fillText(
              typeof s.label === 'string' ? s.label : '',
              Math.max(padL + 36, Math.min(padL + pw - 40, mx)),
              Math.max(padT + 14, Math.min(padT + ph - 6, my + yOff)),
            );
          }
        }
      }
    }

    const drawSedLine = (
      getter: (pt: BlazarSedPoint) => number,
      color: string,
      width: number,
      dash: number[] = [],
    ) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.setLineDash(dash);
      ctx.beginPath();
      let started = false;
      for (const pt of d.sed) {
        const v = getter(pt);
        if (!Number.isFinite(v) || v <= 1e-20 || !Number.isFinite(pt.freq_hz) || pt.freq_hz <= 0) {
          started = false;
          continue;
        }
        const lv = Math.log10(v);
        if (lv < logYMin - 1.5) {
          started = false;
          continue;
        }
        const x = xOf(Math.log10(pt.freq_hz));
        const y = yOf(lv);
        if (!started) {
          ctx.moveTo(x, y);
          started = true;
        } else {
          ctx.lineTo(x, y);
        }
      }
      ctx.stroke();
      ctx.setLineDash([]);
    };

    // Individual components
    drawSedLine((p) => p.nu_fnu_sync_cgs, th.cyan, 1.6);
    drawSedLine((p) => p.nu_fnu_ssc_cgs, th.violet, 1.5);
    drawSedLine((p) => p.nu_fnu_ec_cgs, th.orange, 1.5);
    drawSedLine((p) => p.nu_fnu_hadronic_gamma_cgs, th.rose, 1.4, [3, 3]);

    // Intrinsic (before EBL) total photon SED
    if (this.showEblIntrinsic) {
      drawSedLine((p) => p.nu_fnu_total_intrinsic_cgs, th.textMuted, 1.4, [5, 4]);
    }
    // Observed Total Photon SED (with internal + EBL attenuation)
    drawSedLine((p) => p.nu_fnu_total_obs_cgs, th.text, 2.4);

    // Unified All-Flavor Neutrino Curve (mapped to h*nu = E_nu, extending across 100 GeV - 100 PeV)
    ctx.strokeStyle = th.emerald;
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    let nuStarted = false;
    for (const pt of d.neutrino_spectrum) {
      if (
        !Number.isFinite(pt.e2_phi_all_cgs) ||
        pt.e2_phi_all_cgs <= 1e-20 ||
        !Number.isFinite(pt.energy_gev) ||
        pt.energy_gev <= 0
      ) {
        nuStarted = false;
        continue;
      }
      const lv = Math.log10(pt.e2_phi_all_cgs);
      if (lv < logYMin - 1.5) {
        nuStarted = false;
        continue;
      }
      const freqHz = (pt.energy_gev * 1.602176634e-3) / 6.62607015e-27;
      if (!Number.isFinite(freqHz) || freqHz <= 0) {
        nuStarted = false;
        continue;
      }
      const x = xOf(Math.log10(freqHz));
      const y = yOf(lv);
      if (!nuStarted) {
        ctx.moveTo(x, y);
        nuStarted = true;
      } else {
        ctx.lineTo(x, y);
      }
    }
    ctx.stroke();

    ctx.restore();

    // Axes border
    ctx.strokeStyle = th.border;
    ctx.lineWidth = 1.2;
    ctx.strokeRect(padL, padT, pw, ph);

    // Tick labels
    ctx.fillStyle = th.textSec;
    ctx.font = `10.5px ${UI_MONO}`;
    ctx.textAlign = 'center';
    for (let ln = 10; ln <= 30; ln += 4) {
      ctx.fillText(fmtSuperExp(ln), xOf(ln), padT + ph + 16);
    }
    ctx.textAlign = 'right';
    for (let ly = -15; ly <= -9; ly += 1) {
      ctx.fillText(fmtSuperExp(ly), padL - 7, yOf(ly) + 3.5);
    }

    // Axis titles
    ctx.fillStyle = th.text;
    ctx.font = `600 11px ${UI_SANS}`;
    ctx.textAlign = 'center';
    ctx.fillText('Frequency \u03bd (Hz)  [h\u03bd = E\u03b3, E\u03bd]', padL + pw / 2, h - 8);
    ctx.save();
    ctx.translate(15, padT + ph / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.fillText('\u03bdF\u03bd  or  E\u03bd\u00b2\u03a6\u03bd (erg cm\u207b\u00b2 s\u207b\u00b9)', 0, 0);
    ctx.restore();

    // Legend
    const legItems: Array<[string, string, number[]]> = [
      ['Total Photon (Obs)', th.text, []],
      ['All-Flavor \u03bd (p\u03b3+pp)', th.emerald, []],
      ['Synchrotron', th.cyan, []],
      ['SSC', th.violet, []],
      ['EC / Corona', th.orange, []],
      ['Hadronic \u03c0\u2070 \u03b3', th.rose, [3, 3]],
    ];
    let lx = padL + 10;
    let ly = padT + 14;
    ctx.font = `500 10px ${UI_SANS}`;
    ctx.textAlign = 'left';
    for (const [label, col, dash] of legItems) {
      ctx.strokeStyle = col;
      ctx.lineWidth = 2.0;
      ctx.setLineDash(dash);
      ctx.beginPath();
      ctx.moveTo(lx, ly - 3);
      ctx.lineTo(lx + 15, ly - 3);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = th.textSec;
      ctx.fillText(label, lx + 19, ly);
      ly += 14;
    }
  }

  // -------------------------------------------------------------------------
  // Tab 1 Right: Doppler Beaming delta_D(theta_v) + Jet Power Budget
  // -------------------------------------------------------------------------
  private drawDopplerAndPower(): void {
    const setup = setupHiDpiCanvas(this.dopplerCanvas);
    if (!setup || !this.data) return;
    const { ctx, w, h } = setup;
    const th = getPlotTheme();
    const d = this.data;

    ctx.fillStyle = th.panelBg;
    ctx.fillRect(0, 0, w, h);

    // Split vertically: top 56% Doppler delta_D(theta_v), bottom 44% Jet Power Budget bars
    const splitY = Math.floor(h * 0.54);

    // --- TOP SUBPLOT: Doppler factor delta_D(theta_v) ---
    const padL = 56;
    const padR = 54;
    const padT = 26;
    const padB1 = 34;
    const pw = Math.max(40, w - padL - padR);
    const ph1 = Math.max(50, splitY - padT - padB1);

    const thMax = 30.0;
    const maxDelta = finiteMax(d.doppler_curve, (p) => p.delta_d, 2.0) * 1.12;
    const maxBetaApp = finiteMax(d.doppler_curve, (p) => p.apparent_beta_app, 1.0) * 1.15;

    const xOf = (deg: number) => padL + (deg / thMax) * pw;
    const yDelta = (v: number) => padT + ((maxDelta - v) / maxDelta) * ph1;
    const yBeta = (v: number) => padT + ((maxBetaApp - v) / maxBetaApp) * ph1;

    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    for (let t = 0; t <= 30; t += 5) {
      const x = xOf(t);
      ctx.beginPath();
      ctx.moveTo(x, padT);
      ctx.lineTo(x, padT + ph1);
      ctx.stroke();
    }
    for (let k = 0; k <= 4; k++) {
      const y = padT + (k / 4) * ph1;
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + pw, y);
      ctx.stroke();
    }

    // Doppler curve delta_D(theta)
    ctx.strokeStyle = th.cyan;
    ctx.lineWidth = 2.3;
    ctx.beginPath();
    let dopStarted = false;
    for (const p of d.doppler_curve) {
      if (!Number.isFinite(p.theta_deg) || !Number.isFinite(p.delta_d)) {
        dopStarted = false;
        continue;
      }
      const x = xOf(p.theta_deg);
      const y = yDelta(p.delta_d);
      if (!dopStarted) {
        ctx.moveTo(x, y);
        dopStarted = true;
      } else {
        ctx.lineTo(x, y);
      }
    }
    ctx.stroke();

    // Apparent superluminal speed beta_app(theta)
    ctx.strokeStyle = th.amber;
    ctx.lineWidth = 1.7;
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    let betaStarted = false;
    for (const p of d.doppler_curve) {
      if (!Number.isFinite(p.theta_deg) || !Number.isFinite(p.apparent_beta_app)) {
        betaStarted = false;
        continue;
      }
      const x = xOf(p.theta_deg);
      const y = yBeta(p.apparent_beta_app);
      if (!betaStarted) {
        ctx.moveTo(x, y);
        betaStarted = true;
      } else {
        ctx.lineTo(x, y);
      }
    }
    ctx.stroke();
    ctx.setLineDash([]);

    // Active viewing angle marker
    if (Number.isFinite(d.theta_v_deg) && Number.isFinite(d.doppler_delta_d)) {
      const curX = xOf(Math.max(0, Math.min(thMax, d.theta_v_deg)));
      const curY = yDelta(d.doppler_delta_d);
      ctx.strokeStyle = th.rose;
      ctx.lineWidth = 1.3;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(curX, padT);
      ctx.lineTo(curX, padT + ph1);
      ctx.stroke();
      ctx.setLineDash([]);

      ctx.fillStyle = th.rose;
      ctx.beginPath();
      ctx.arc(curX, curY, 4.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = th.text;
      ctx.font = `600 10px ${UI_MONO}`;
      ctx.textAlign = curX > padL + pw * 0.65 ? 'right' : 'left';
      const labelOffset = curX > padL + pw * 0.65 ? -8 : 8;
      ctx.fillText(
        `\u03b8v=${d.theta_v_deg.toFixed(1)}\u00b0, \u03b4D=${d.doppler_delta_d.toFixed(1)}`,
        curX + labelOffset,
        Math.max(padT + 14, curY - 4),
      );
    }

    ctx.strokeStyle = th.border;
    ctx.lineWidth = 1.2;
    ctx.strokeRect(padL, padT, pw, ph1);

    // Top subplot labels
    ctx.fillStyle = th.textSec;
    ctx.font = `10px ${UI_MONO}`;
    ctx.textAlign = 'center';
    for (let t = 0; t <= 30; t += 5) {
      ctx.fillText(`${t}\u00b0`, xOf(t), padT + ph1 + 13);
    }
    ctx.fillStyle = th.cyan;
    ctx.textAlign = 'right';
    for (let k = 0; k <= 4; k++) {
      const v = maxDelta * (1 - k / 4);
      ctx.fillText(v.toFixed(v < 10 ? 1 : 0), padL - 6, padT + (k / 4) * ph1 + 3.5);
    }
    ctx.fillStyle = th.amber;
    ctx.textAlign = 'left';
    for (let k = 0; k <= 4; k++) {
      const v = maxBetaApp * (1 - k / 4);
      ctx.fillText(`${v.toFixed(0)}c`, padL + pw + 6, padT + (k / 4) * ph1 + 3.5);
    }

    ctx.fillStyle = th.text;
    ctx.font = `600 10.5px ${UI_SANS}`;
    ctx.textAlign = 'center';
    ctx.fillText('Viewing Angle \u03b8v (deg)  [Cyan: \u03b4D, Gold dashed: \u03b2app]', padL + pw / 2, splitY - 6);

    // --- BOTTOM SUBPLOT: Jet Power Budget vs Eddington Luminosity ---
    const bTop = splitY + 18;
    const bBot = h - 26;
    const bH = Math.max(60, bBot - bTop);
    const bL = 96;
    const bR = 24;
    const bW = Math.max(60, w - bL - bR);

    ctx.fillStyle = th.text;
    ctx.font = `600 11px ${UI_SANS}`;
    ctx.textAlign = 'left';
    drawMathText(ctx, 'Jet & Coronal Power Budget (log_{10} erg s^{-1})', bL, bTop - 4);

    const pb = d.power_budget;
    const bars: Array<[string, number, string]> = [
      ['Protons (Pp)', pb.p_p_erg_s, th.emerald],
      ['Electrons (Pe)', pb.p_e_erg_s, th.cyan],
      ['Magnetic (PB)', pb.p_b_erg_s, th.violet],
      ['Radiative (Prad)', pb.p_rad_erg_s, th.orange],
      ['Total Jet (Pjet)', pb.p_jet_total_erg_s, th.rose],
      ['Eddington (LEdd)', pb.l_edd_erg_s, th.amber],
    ];

    const logPMin = 41.0;
    const logPMax = 49.5;
    const xPow = (val: number) => {
      if (!Number.isFinite(val)) return bL;
      const lv = Math.log10(Math.max(1e38, val));
      const frac = Math.max(0, Math.min(1, (lv - logPMin) / (logPMax - logPMin)));
      return bL + frac * bW;
    };

    // Background grid for power bars
    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    for (let lp = 42; lp <= 49; lp += 1) {
      const x = bL + ((lp - logPMin) / (logPMax - logPMin)) * bW;
      ctx.beginPath();
      ctx.moveTo(x, bTop + 4);
      ctx.lineTo(x, bBot);
      ctx.stroke();
      ctx.fillStyle = th.textMuted;
      ctx.font = `9.5px ${UI_MONO}`;
      ctx.textAlign = 'center';
      ctx.fillText(`10^${lp}`.replace('10^', ''), x, bBot + 13);
    }
    ctx.fillStyle = th.textMuted;
    ctx.font = `9.5px ${UI_SANS}`;
    ctx.textAlign = 'center';
    drawMathText(ctx, 'log_{10}(Power / erg s^{-1})', bL + bW / 2, h - 3);

    const rowH = bH / bars.length;
    bars.forEach(([lbl, val, col], idx) => {
      const yMid = bTop + 4 + (idx + 0.5) * rowH;
      const barH = Math.max(10, rowH * 0.56);
      const xEnd = xPow(val);
      ctx.fillStyle = col;
      ctx.globalAlpha = 0.85;
      ctx.fillRect(bL, yMid - barH / 2, Math.max(3, xEnd - bL), barH);
      ctx.globalAlpha = 1.0;

      ctx.fillStyle = th.textSec;
      ctx.font = `500 10px ${UI_SANS}`;
      ctx.textAlign = 'right';
      ctx.fillText(lbl, bL - 7, yMid + 3.5);

      ctx.fillStyle = th.text;
      ctx.font = `600 9.5px ${UI_MONO}`;
      ctx.textAlign = 'left';
      ctx.fillText(safeLog10FloorFixed(val, 1e30, 2), Math.min(bL + bW - 28, xEnd + 5), yMid + 3.5);
    });
  }

  // -------------------------------------------------------------------------
  // Tab 2 Left: IceCube Neutrino Spectrum vs Measurements & Diffuse Flux
  // -------------------------------------------------------------------------
  private drawNeutrinoSpectrum(): void {
    const setup = setupHiDpiCanvas(this.nuSpecCanvas);
    if (!setup || !this.data) return;
    const { ctx, w, h } = setup;
    const th = getPlotTheme();
    const d = this.data;

    ctx.fillStyle = th.panelBg;
    ctx.fillRect(0, 0, w, h);

    const padL = 62;
    const padR = 32;
    const padT = 28;
    const padB = 46;
    const pw = Math.max(40, w - padL - padR);
    const ph = Math.max(40, h - padT - padB);

    const logEMin = 2.0; // 100 GeV
    const logEMax = 8.0; // 100 PeV
    const logYMin = -14.5;
    const logYMax = -9.0;

    const xOf = (logE: number) => padL + ((logE - logEMin) / (logEMax - logEMin)) * pw;
    const yOf = (logF: number) => padT + ((logYMax - logF) / (logYMax - logYMin)) * ph;

    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    for (let le = 2; le <= 8; le += 1) {
      const x = xOf(le);
      ctx.beginPath();
      ctx.moveTo(x, padT);
      ctx.lineTo(x, padT + ph);
      ctx.stroke();
    }
    for (let ly = -14; ly <= -9; ly += 1) {
      const y = yOf(ly);
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + pw, y);
      ctx.stroke();
    }

    ctx.save();
    ctx.beginPath();
    ctx.rect(padL, padT, pw, ph);
    ctx.clip();

    const drawNuLine = (
      getter: (pt: NeutrinoSpectrumPoint) => number,
      color: string,
      width: number,
      dash: number[] = [],
    ) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.setLineDash(dash);
      ctx.beginPath();
      let started = false;
      for (const pt of d.neutrino_spectrum) {
        const v = getter(pt);
        if (!Number.isFinite(v) || v <= 1e-20 || !Number.isFinite(pt.energy_gev) || pt.energy_gev <= 0) {
          started = false;
          continue;
        }
        const lv = Math.log10(v);
        if (lv < logYMin - 1.5) {
          started = false;
          continue;
        }
        const x = xOf(Math.log10(pt.energy_gev));
        const y = yOf(lv);
        if (!started) {
          ctx.moveTo(x, y);
          started = true;
        } else {
          ctx.lineTo(x, y);
        }
      }
      ctx.stroke();
      ctx.setLineDash([]);
    };

    // Diffuse benchmark
    if (this.showDiffuseFlux) {
      drawNuLine((p) => p.diffuse_flux_all_cgs, th.slate, 1.5, [5, 4]);
    }

    // IceCube 10-yr point-source sensitivity
    const icSens = d.sensitivities.find((s) => s.id === 'icecube_10yr');
    if (icSens && Array.isArray(icSens.points) && this.showSensitivities) {
      ctx.strokeStyle = th.teal;
      ctx.lineWidth = 1.5;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      let icStarted = false;
      for (const p of icSens.points) {
        if (
          !isRecord(p) ||
          !Number.isFinite(p.energy_gev) ||
          p.energy_gev <= 0 ||
          !Number.isFinite(p.nu_fnu_cgs)
        ) {
          icStarted = false;
          continue;
        }
        const x = xOf(Math.log10(p.energy_gev));
        const y = yOf(Math.log10(Math.max(1e-25, p.nu_fnu_cgs / 3.0)));
        if (!icStarted) {
          ctx.moveTo(x, y);
          icStarted = true;
        } else {
          ctx.lineTo(x, y);
        }
      }
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Model curves: p-gamma, pp, all-flavor, muon-neutrino (1/3)
    drawNuLine((p) => p.e2_phi_pgamma_all_cgs, th.orange, 1.5, [3, 3]);
    drawNuLine((p) => p.e2_phi_pp_all_cgs, th.violet, 1.5, [2, 3]);
    drawNuLine((p) => p.e2_phi_all_cgs, th.emerald, 2.4);
    drawNuLine((p) => p.e2_phi_numu_cgs, th.cyan, 2.2);

    // Observational IceCube points (TXS 0506+056, NGC 1068, PKS 1424+240)
    if (this.showIcecubeObs) {
      for (const obs of d.neutrino_obs_points) {
        if (
          !Number.isFinite(obs.energy_gev) ||
          obs.energy_gev <= 0 ||
          !Number.isFinite(obs.e2_phi_numu_cgs) ||
          !Number.isFinite(obs.e2_phi_err_lo_cgs) ||
          !Number.isFinite(obs.e2_phi_err_hi_cgs)
        ) {
          continue;
        }
        const isActive = obs.source_id === d.preset_id;
        const col =
          obs.source_id === 'ngc1068_seyfert'
            ? th.rose
            : obs.source_id === 'txs0506_056'
              ? th.accent
              : th.violet;
        const x = xOf(Math.log10(obs.energy_gev));
        const y = yOf(Math.log10(Math.max(1e-25, obs.e2_phi_numu_cgs)));
        const yLo = yOf(Math.log10(Math.max(1e-25, obs.e2_phi_numu_cgs - obs.e2_phi_err_lo_cgs)));
        const yHi = yOf(Math.log10(Math.max(1e-25, obs.e2_phi_numu_cgs + obs.e2_phi_err_hi_cgs)));

        ctx.globalAlpha = isActive ? 1.0 : 0.42;
        ctx.strokeStyle = col;
        ctx.lineWidth = isActive ? 1.7 : 1.1;
        ctx.beginPath();
        ctx.moveTo(x, yLo);
        ctx.lineTo(x, yHi);
        ctx.stroke();

        ctx.fillStyle = col;
        ctx.beginPath();
        ctx.arc(x, y, isActive ? 4.5 : 3.2, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = 1.0;
      }
    }

    ctx.restore();

    ctx.strokeStyle = th.border;
    ctx.lineWidth = 1.2;
    ctx.strokeRect(padL, padT, pw, ph);

    // X-axis tick labels
    const eLabels: Record<number, string> = {
      2: '100 GeV',
      3: '1 TeV',
      4: '10 TeV',
      5: '100 TeV',
      6: '1 PeV',
      7: '10 PeV',
      8: '100 PeV',
    };
    ctx.fillStyle = th.textSec;
    ctx.font = `10px ${UI_MONO}`;
    ctx.textAlign = 'center';
    for (let le = 2; le <= 8; le += 1) {
      ctx.fillText(eLabels[le], xOf(le), padT + ph + 16);
    }
    ctx.textAlign = 'right';
    for (let ly = -14; ly <= -9; ly += 1) {
      ctx.fillText(fmtSuperExp(ly), padL - 7, yOf(ly) + 3.5);
    }

    ctx.fillStyle = th.text;
    ctx.font = `600 11px ${UI_SANS}`;
    ctx.textAlign = 'center';
    ctx.fillText('Neutrino Energy E\u03bd', padL + pw / 2, h - 8);
    ctx.save();
    ctx.translate(15, padT + ph / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.fillText('E\u03bd\u00b2 \u03a6\u03bd (erg cm\u207b\u00b2 s\u207b\u00b9)', 0, 0);
    ctx.restore();

    // Legend
    const leg: Array<[string, string, number[]]> = [
      ['All-Flavor (\u03bde+\u03bd\u03bc+\u03bd\u03c4)', th.emerald, []],
      ['Muon \u03bd\u03bc (1/3 oscill.)', th.cyan, []],
      ['p\u03b3 Channel', th.orange, [3, 3]],
      ['pp Corona Channel', th.violet, [2, 3]],
      ['IceCube 10-yr \u03bd\u03bc Limit', th.teal, [4, 3]],
      ['Diffuse Benchmark', th.slate, [5, 4]],
    ];
    let ly = padT + 14;
    ctx.font = `500 10px ${UI_SANS}`;
    ctx.textAlign = 'left';
    for (const [label, col, dash] of leg) {
      ctx.strokeStyle = col;
      ctx.lineWidth = 2.0;
      ctx.setLineDash(dash);
      ctx.beginPath();
      ctx.moveTo(padL + 10, ly - 3);
      ctx.lineTo(padL + 26, ly - 3);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = th.textSec;
      ctx.fillText(label, padL + 30, ly);
      ly += 14;
    }
  }

  // -------------------------------------------------------------------------
  // Tab 2 Right: IceCube Effective Area A_eff(E_nu) & dN_nu/dlog10(E)
  // -------------------------------------------------------------------------
  private drawEffectiveAreaAndRate(): void {
    const setup = setupHiDpiCanvas(this.aeffCanvas);
    if (!setup || !this.data) return;
    const { ctx, w, h } = setup;
    const th = getPlotTheme();
    const d = this.data;

    ctx.fillStyle = th.panelBg;
    ctx.fillRect(0, 0, w, h);

    const splitY = Math.floor(h * 0.50);
    const padL = 62;
    const padR = 32;
    const pw = Math.max(40, w - padL - padR);
    const logEMin = 2.0;
    const logEMax = 8.0;
    const xOf = (logE: number) => padL + ((logE - logEMin) / (logEMax - logEMin)) * pw;

    // --- TOP: Effective Area log10(A_eff / m^2) ---
    const tTop = 26;
    const tBot = splitY - 24;
    const tH = Math.max(50, tBot - tTop);
    const logAMin = -2.5;
    const logAMax = 3.2;
    const yA = (logA: number) => tTop + ((logAMax - logA) / (logAMax - logAMin)) * tH;

    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    for (let le = 2; le <= 8; le += 1) {
      const x = xOf(le);
      ctx.beginPath();
      ctx.moveTo(x, tTop);
      ctx.lineTo(x, tBot);
      ctx.stroke();
    }
    for (let la = -2; la <= 3; la += 1) {
      const y = yA(la);
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + pw, y);
      ctx.stroke();
    }

    ctx.save();
    ctx.beginPath();
    ctx.rect(padL, tTop, pw, tH);
    ctx.clip();
    ctx.strokeStyle = th.teal;
    ctx.lineWidth = 2.3;
    ctx.beginPath();
    let started = false;
    for (const pt of d.neutrino_spectrum) {
      if (
        !Number.isFinite(pt.a_eff_m2) ||
        pt.a_eff_m2 <= 1e-6 ||
        !Number.isFinite(pt.energy_gev) ||
        pt.energy_gev <= 0
      ) {
        started = false;
        continue;
      }
      const x = xOf(Math.log10(pt.energy_gev));
      const y = yA(Math.log10(pt.a_eff_m2));
      if (!started) {
        ctx.moveTo(x, y);
        started = true;
      } else {
        ctx.lineTo(x, y);
      }
    }
    ctx.stroke();
    ctx.restore();

    ctx.strokeStyle = th.border;
    ctx.lineWidth = 1.2;
    ctx.strokeRect(padL, tTop, pw, tH);

    ctx.fillStyle = th.textSec;
    ctx.font = `10px ${UI_MONO}`;
    ctx.textAlign = 'right';
    for (let la = -2; la <= 3; la += 1) {
      ctx.fillText(fmtSuperExp(la), padL - 7, yA(la) + 3.5);
    }
    ctx.fillStyle = th.text;
    ctx.font = `600 10.5px ${UI_SANS}`;
    ctx.textAlign = 'left';
    const decStr = Number.isFinite(d.declination_deg)
      ? (() => {
          const decClean = Math.abs(d.declination_deg) < 0.05 ? 0.0 : d.declination_deg;
          return `${decClean > 0 ? '+' : ''}${decClean.toFixed(1)}\u00b0`;
        })()
      : '\u2014';
    ctx.fillText(
      `IceCube IC86 Effective Area Aeff (m\u00b2) at \u03b4 = ${decStr}`,
      padL + 6,
      tTop - 8,
    );

    // --- BOTTOM: Differential Detection Rate dN_numu / dlog10(E) ---
    const bTop = splitY + 14;
    const bBot = h - 44;
    const bH = Math.max(50, bBot - bTop);
    const maxRate = finiteMax(d.neutrino_spectrum, (p) => p.dn_dlog10e_per_yr, 1e-4) * 1.18;
    const yR = (v: number) => bTop + ((maxRate - v) / maxRate) * bH;

    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    for (let le = 2; le <= 8; le += 1) {
      const x = xOf(le);
      ctx.beginPath();
      ctx.moveTo(x, bTop);
      ctx.lineTo(x, bBot);
      ctx.stroke();
    }
    for (let k = 0; k <= 4; k++) {
      const y = bTop + (k / 4) * bH;
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + pw, y);
      ctx.stroke();
    }

    ctx.save();
    ctx.beginPath();
    ctx.rect(padL, bTop, pw, bH);
    ctx.clip();

    const validRatePts = d.neutrino_spectrum.filter(
      (pt) =>
        Number.isFinite(pt.energy_gev) &&
        pt.energy_gev > 0 &&
        Number.isFinite(pt.dn_dlog10e_per_yr),
    );
    if (validRatePts.length > 0) {
      // Shaded area under detection rate curve
      ctx.fillStyle = th.isLight ? 'rgba(21, 128, 61, 0.18)' : 'rgba(74, 222, 128, 0.18)';
      ctx.beginPath();
      ctx.moveTo(xOf(Math.log10(validRatePts[0].energy_gev)), bBot);
      for (const pt of validRatePts) {
        ctx.lineTo(xOf(Math.log10(pt.energy_gev)), yR(pt.dn_dlog10e_per_yr));
      }
      ctx.lineTo(xOf(Math.log10(validRatePts[validRatePts.length - 1].energy_gev)), bBot);
      ctx.closePath();
      ctx.fill();

      ctx.strokeStyle = th.emerald;
      ctx.lineWidth = 2.3;
      ctx.beginPath();
      validRatePts.forEach((pt, idx) => {
        const x = xOf(Math.log10(pt.energy_gev));
        const y = yR(pt.dn_dlog10e_per_yr);
        if (idx === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();
    }
    ctx.restore();

    ctx.strokeStyle = th.border;
    ctx.lineWidth = 1.2;
    ctx.strokeRect(padL, bTop, pw, bH);

    // Rate tick labels
    ctx.fillStyle = th.textSec;
    ctx.font = `10px ${UI_MONO}`;
    ctx.textAlign = 'right';
    for (let k = 0; k <= 4; k++) {
      const v = maxRate * (1 - k / 4);
      ctx.fillText(fmtSci(v, 2), padL - 7, bTop + (k / 4) * bH + 3.5);
    }

    const eLabels: Record<number, string> = {
      2: '100 GeV',
      3: '1 TeV',
      4: '10 TeV',
      5: '100 TeV',
      6: '1 PeV',
      7: '10 PeV',
      8: '100 PeV',
    };
    ctx.textAlign = 'center';
    for (let le = 2; le <= 8; le += 1) {
      ctx.fillText(eLabels[le], xOf(le), bBot + 16);
    }

    ctx.fillStyle = th.text;
    ctx.font = `600 10.5px ${UI_SANS}`;
    ctx.textAlign = 'left';
    ctx.fillText(
      `Differential Rate dN\u03bd\u03bc / dlog10(E)  [Integral = ${safeFixed(d.expected_numu_events_per_yr, 3)} yr\u207b\u00b9]`,
      padL + 6,
      bTop - 4,
    );
    ctx.textAlign = 'center';
    ctx.fillText('Neutrino Energy E\u03bd', padL + pw / 2, h - 8);
  }

  // -------------------------------------------------------------------------
  // Tab 3 Left: Ghisellini+17 Blazar Sequence
  // -------------------------------------------------------------------------
  private drawBlazarSequence(): void {
    const setup = setupHiDpiCanvas(this.seqCanvas);
    if (!setup || !this.data) return;
    const { ctx, w, h } = setup;
    const th = getPlotTheme();
    const d = this.data;

    ctx.fillStyle = th.panelBg;
    ctx.fillRect(0, 0, w, h);

    const padL = 62;
    const padR = 20;
    const padT = 30;
    const padB = 46;
    const pw = Math.max(40, w - padL - padR);
    const ph = Math.max(40, h - padT - padB);

    const logNuMin = 11.5;
    const logNuMax = 18.8;
    const logLMin = 42.5;
    const logLMax = 48.2;

    const xOf = (logNu: number) => padL + ((logNu - logNuMin) / (logNuMax - logNuMin)) * pw;
    const yOf = (logL: number) => padT + ((logLMax - logL) / (logLMax - logLMin)) * ph;

    // Zone shading for FSRQ/LBL (<14), IBL (14-15.5), HBL (>15.5)
    const zones: Array<[number, number, string, string]> = [
      [11.5, 13.5, 'FSRQ', th.isLight ? 'rgba(194,65,12,0.06)' : 'rgba(251,146,60,0.06)'],
      [13.5, 14.3, 'LBL', th.isLight ? 'rgba(180,83,9,0.06)' : 'rgba(245,158,11,0.06)'],
      [14.3, 15.8, 'IBL', th.isLight ? 'rgba(109,40,217,0.06)' : 'rgba(167,139,250,0.06)'],
      [15.8, 18.8, 'HBL', th.isLight ? 'rgba(3,105,161,0.06)' : 'rgba(56,189,248,0.06)'],
    ];
    for (const [x0, x1, lbl, fill] of zones) {
      const px0 = xOf(x0);
      const px1 = xOf(x1);
      ctx.fillStyle = fill;
      ctx.fillRect(px0, padT, px1 - px0, ph);
      ctx.fillStyle = th.textMuted;
      ctx.font = `700 10px ${UI_SANS}`;
      ctx.textAlign = 'center';
      ctx.fillText(lbl, (px0 + px1) / 2, padT + 14);
    }

    // Grid
    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    for (let ln = 12; ln <= 18; ln += 1) {
      const x = xOf(ln);
      ctx.beginPath();
      ctx.moveTo(x, padT);
      ctx.lineTo(x, padT + ph);
      ctx.stroke();
    }
    for (let ll = 43; ll <= 48; ll += 1) {
      const y = yOf(ll);
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + pw, y);
      ctx.stroke();
    }

    ctx.save();
    ctx.beginPath();
    ctx.rect(padL, padT, pw, ph);
    ctx.clip();

    // Ghisellini+17 scatter band + median locus
    const validTrack = d.sequence_track.filter(
      (pt) =>
        Number.isFinite(pt.log10_nu_sync_pk_hz) &&
        Number.isFinite(pt.log10_l_pk_hi_erg_s) &&
        Number.isFinite(pt.log10_l_pk_lo_erg_s) &&
        Number.isFinite(pt.log10_l_pk_median_erg_s),
    );
    if (validTrack.length > 1) {
      ctx.fillStyle = th.isLight ? 'rgba(154, 101, 8, 0.11)' : 'rgba(234, 179, 8, 0.12)';
      ctx.beginPath();
      validTrack.forEach((pt, idx) => {
        const x = xOf(pt.log10_nu_sync_pk_hz);
        const y = yOf(pt.log10_l_pk_hi_erg_s);
        if (idx === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      for (let i = validTrack.length - 1; i >= 0; i--) {
        const pt = validTrack[i];
        ctx.lineTo(xOf(pt.log10_nu_sync_pk_hz), yOf(pt.log10_l_pk_lo_erg_s));
      }
      ctx.closePath();
      ctx.fill();

      ctx.strokeStyle = th.accent;
      ctx.lineWidth = 1.8;
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      validTrack.forEach((pt, idx) => {
        const x = xOf(pt.log10_nu_sync_pk_hz);
        const y = yOf(pt.log10_l_pk_median_erg_s);
        if (idx === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Catalog points
    const clsColor: Record<string, string> = {
      FSRQ: th.orange,
      LBL: th.amber,
      IBL: th.violet,
      HBL: th.cyan,
    };
    for (const pt of d.sequence_catalog) {
      if (!Number.isFinite(pt.log10_nu_sync_pk_hz) || !Number.isFinite(pt.log10_nu_l_nu_sync_erg_s)) {
        continue;
      }
      const x = xOf(pt.log10_nu_sync_pk_hz);
      const y = yOf(pt.log10_nu_l_nu_sync_erg_s);
      const col = clsColor[pt.blazar_class] ?? th.slate;
      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.arc(x, y, pt.icecube_candidate ? 5.2 : 4.0, 0, Math.PI * 2);
      ctx.fill();
      if (pt.icecube_candidate) {
        ctx.strokeStyle = th.emerald;
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.arc(x, y, 8.0, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.fillStyle = th.textSec;
      ctx.font = `500 9.5px ${UI_SANS}`;
      ctx.textAlign = 'left';
      ctx.fillText(typeof pt.name === 'string' ? pt.name : '', x + 7, y + 3);
    }

    // Active model star marker (clamped cleanly inside plot box)
    if (Number.isFinite(d.log10_nu_sync_pk_hz) && Number.isFinite(d.log10_nu_l_nu_sync_pk_erg_s)) {
      const mx = xOf(Math.max(logNuMin + 0.15, Math.min(logNuMax - 0.15, d.log10_nu_sync_pk_hz)));
      const my = yOf(
        Math.max(logLMin + 0.2, Math.min(logLMax - 0.2, d.log10_nu_l_nu_sync_pk_erg_s)),
      );
      ctx.fillStyle = th.rose;
      ctx.strokeStyle = th.panelBg;
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.arc(mx, my, 6.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = th.rose;
      ctx.font = `700 10px ${UI_SANS}`;
      ctx.textAlign = mx > padL + pw * 0.65 ? 'right' : 'left';
      ctx.fillText(
        `Active Model (${d.blazar_sequence_class})`,
        mx + (mx > padL + pw * 0.65 ? -10 : 10),
        my - 8,
      );
    }

    ctx.restore();

    ctx.strokeStyle = th.border;
    ctx.lineWidth = 1.2;
    ctx.strokeRect(padL, padT, pw, ph);

    ctx.fillStyle = th.textSec;
    ctx.font = `10px ${UI_MONO}`;
    ctx.textAlign = 'center';
    for (let ln = 12; ln <= 18; ln += 1) {
      ctx.fillText(fmtSuperExp(ln), xOf(ln), padT + ph + 16);
    }
    ctx.textAlign = 'right';
    for (let ll = 43; ll <= 48; ll += 1) {
      ctx.fillText(fmtSuperExp(ll), padL - 7, yOf(ll) + 3.5);
    }

    ctx.fillStyle = th.text;
    ctx.font = `600 11px ${UI_SANS}`;
    ctx.textAlign = 'center';
    ctx.fillText('Synchrotron Peak Frequency \u03bdsync,pk (Hz)', padL + pw / 2, h - 8);
    ctx.save();
    ctx.translate(15, padT + ph / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.fillText('Peak Luminosity \u03bdL\u03bd,pk (erg s\u207b\u00b9)', 0, 0);
    ctx.restore();
  }

  // -------------------------------------------------------------------------
  // Tab 3 Right: Dominguez+11 EBL Optical Depth & Cosmic Gamma-Ray Horizon
  // -------------------------------------------------------------------------
  private drawEblHorizon(): void {
    const setup = setupHiDpiCanvas(this.eblCanvas);
    if (!setup || !this.data) return;
    const { ctx, w, h } = setup;
    const th = getPlotTheme();
    const d = this.data;

    ctx.fillStyle = th.panelBg;
    ctx.fillRect(0, 0, w, h);

    const padL = 58;
    const padR = 20;
    const padT = 30;
    const padB = 46;
    const pw = Math.max(40, w - padL - padR);
    const ph = Math.max(40, h - padT - padB);

    const logEMin = 1.0; // 10 GeV
    const logEMax = 5.0; // 100 TeV
    const logTauMin = -2.0;
    const logTauMax = 2.5;

    const xOf = (logE: number) => padL + ((logE - logEMin) / (logEMax - logEMin)) * pw;
    const yOf = (logT: number) => padT + ((logTauMax - logT) / (logTauMax - logTauMin)) * ph;

    // Grid
    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    for (let le = 1; le <= 5; le += 1) {
      const x = xOf(le);
      ctx.beginPath();
      ctx.moveTo(x, padT);
      ctx.lineTo(x, padT + ph);
      ctx.stroke();
    }
    for (let lt = -2; lt <= 2; lt += 1) {
      const y = yOf(lt);
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + pw, y);
      ctx.stroke();
    }

    ctx.save();
    ctx.beginPath();
    ctx.rect(padL, padT, pw, ph);
    ctx.clip();

    // Opaque horizon region (tau > 1)
    const yTau1 = yOf(0.0);
    ctx.fillStyle = th.isLight ? 'rgba(190, 18, 60, 0.08)' : 'rgba(251, 113, 133, 0.10)';
    ctx.fillRect(padL, padT, pw, yTau1 - padT);

    ctx.strokeStyle = th.rose;
    ctx.lineWidth = 1.4;
    ctx.setLineDash([5, 3]);
    ctx.beginPath();
    ctx.moveTo(padL, yTau1);
    ctx.lineTo(padL + pw, yTau1);
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.fillStyle = th.rose;
    ctx.font = `600 9.8px ${UI_SANS}`;
    ctx.textAlign = 'left';
    ctx.fillText('EBL Cosmic Horizon (\u03c4EBL = 1, e\u207b\u00b9 attenuation)', padL + 8, yTau1 - 6);

    const drawTauCurve = (
      getter: (pt: EblHorizonPoint) => number,
      color: string,
      width: number,
      dash: number[] = [],
    ) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.setLineDash(dash);
      ctx.beginPath();
      let started = false;
      for (const pt of d.ebl_horizon) {
        const tau = getter(pt);
        if (!Number.isFinite(tau) || tau <= 1e-4 || !Number.isFinite(pt.energy_gev) || pt.energy_gev <= 0) {
          started = false;
          continue;
        }
        const lt = Math.log10(tau);
        if (lt < logTauMin - 0.5 || lt > logTauMax + 0.5) {
          started = false;
          continue;
        }
        const x = xOf(Math.log10(pt.energy_gev));
        const y = yOf(lt);
        if (!started) {
          ctx.moveTo(x, y);
          started = true;
        } else {
          ctx.lineTo(x, y);
        }
      }
      ctx.stroke();
      ctx.setLineDash([]);
    };

    drawTauCurve((p) => p.tau_z01, th.cyan, 1.5, [3, 3]);
    drawTauCurve((p) => p.tau_z034, th.accent, 1.6, [4, 3]);
    drawTauCurve((p) => p.tau_z060, th.violet, 1.6, [4, 3]);
    drawTauCurve((p) => p.tau_z10, th.orange, 1.5, [3, 3]);
    drawTauCurve((p) => p.tau_at_source_z, th.emerald, 2.7);

    // Mark 1 TeV on active source curve
    if (Number.isFinite(d.tau_ebl_1tev) && d.tau_ebl_1tev > 1e-3) {
      const mx = xOf(3.0);
      const my = yOf(Math.log10(d.tau_ebl_1tev));
      if (my >= padT && my <= padT + ph) {
        ctx.fillStyle = th.emerald;
        ctx.beginPath();
        ctx.arc(mx, my, 4.8, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = th.text;
        ctx.font = `600 10px ${UI_MONO}`;
        ctx.textAlign = 'left';
        ctx.fillText(`\u03c4(1 TeV)=${d.tau_ebl_1tev.toFixed(2)}`, mx + 7, my + 4);
      }
    }

    ctx.restore();

    ctx.strokeStyle = th.border;
    ctx.lineWidth = 1.2;
    ctx.strokeRect(padL, padT, pw, ph);

    const eLabels: Record<number, string> = {
      1: '10 GeV',
      2: '100 GeV',
      3: '1 TeV',
      4: '10 TeV',
      5: '100 TeV',
    };
    ctx.fillStyle = th.textSec;
    ctx.font = `10px ${UI_MONO}`;
    ctx.textAlign = 'center';
    for (let le = 1; le <= 5; le += 1) {
      ctx.fillText(eLabels[le], xOf(le), padT + ph + 16);
    }
    ctx.textAlign = 'right';
    for (let lt = -2; lt <= 2; lt += 1) {
      ctx.fillText(fmtSuperExp(lt), padL - 7, yOf(lt) + 3.5);
    }

    ctx.fillStyle = th.text;
    ctx.font = `600 11px ${UI_SANS}`;
    ctx.textAlign = 'center';
    ctx.fillText('Gamma-Ray Energy E\u03b3', padL + pw / 2, h - 8);
    ctx.save();
    ctx.translate(15, padT + ph / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.fillText('EBL Optical Depth \u03c4EBL(E, z)', 0, 0);
    ctx.restore();

    const zStr = safeFixed(d.redshift, Number.isFinite(d.redshift) && d.redshift < 0.05 ? 4 : 3);
    const leg: Array<[string, string, number[]]> = [
      [`Active Source (z = ${zStr})`, th.emerald, []],
      ['z = 0.10 (Nearby)', th.cyan, [3, 3]],
      ['z = 0.34 (TXS 0506)', th.accent, [4, 3]],
      ['z = 0.60 (PKS 1424)', th.violet, [4, 3]],
      ['z = 1.00 (High-z)', th.orange, [3, 3]],
    ];
    let ly = padT + ph - 76;
    ctx.font = `500 10px ${UI_SANS}`;
    ctx.textAlign = 'left';
    for (const [label, col, dash] of leg) {
      ctx.strokeStyle = col;
      ctx.lineWidth = 2.0;
      ctx.setLineDash(dash);
      ctx.beginPath();
      ctx.moveTo(padL + 10, ly - 3);
      ctx.lineTo(padL + 26, ly - 3);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = th.textSec;
      ctx.fillText(label, padL + 30, ly);
      ly += 14;
    }
  }

  // -------------------------------------------------------------------------
  // Tab 4: Multi-Messenger Catalog Table, Power Budget & Literature Refs
  // -------------------------------------------------------------------------
  private renderCatalogTab(): void {
    const d = this.data;
    if (d && this.catalogBodyEl) {
      this.catalogBodyEl.innerHTML = d.benchmark_scorecard
        .map((row) => {
          const active = row.preset_id === d.preset_id;
          const sigVal = Number.isFinite(row.icecube_sigma) ? row.icecube_sigma : 0;
          const sigClass = sigVal >= 3.0 ? 'blz-pill-high' : 'blz-pill-low';
          const decStr = Number.isFinite(row.declination_deg)
            ? `${row.declination_deg >= 0 ? '+' : ''}${row.declination_deg.toFixed(1)}&#176;`
            : '\u2014';
          const zDigits = Number.isFinite(row.redshift) && row.redshift < 0.05 ? 4 : 3;
          const distStr = Number.isFinite(row.d_l_mpc)
            ? row.d_l_mpc < 1000
              ? row.d_l_mpc.toFixed(1)
              : `${(row.d_l_mpc / 1000).toFixed(2)} G`
            : '\u2014';
          const tauIntStr = Number.isFinite(row.tau_gg_int_10gev)
            ? row.tau_gg_int_10gev < 100
              ? row.tau_gg_int_10gev.toFixed(2)
              : '>100'
            : '\u2014';
          return `
            <tr class="blz-row-click ${active ? 'blz-row-highlight' : ''}" data-load-preset="${escapeHtml(typeof row.preset_id === 'string' ? row.preset_id : '')}" data-cursor="pointer" tabindex="0" role="button" aria-pressed="${active}">
              <td><strong>${escapeHtml(typeof row.name === 'string' ? row.name : '')}</strong></td>
              <td>${escapeHtml(typeof row.source_class === 'string' ? row.source_class : '')}</td>
              <td class="mono">${safeFixed(row.redshift, zDigits)}</td>
              <td class="mono">${decStr}</td>
              <td class="mono">${distStr}</td>
              <td class="mono">${safeFixed(row.delta_d, 1)}</td>
              <td class="mono">${safeFixed(row.log10_nu_sync_pk_hz, 2)}</td>
              <td class="mono">${safeFixed(row.compton_dominance, 2)}</td>
              <td class="mono">${tauIntStr}</td>
              <td class="mono">${safeFixed(row.tau_ebl_1tev, 2)}</td>
              <td class="mono">${fmtEnergyTev(row.e_nu_peak_tev)}</td>
              <td class="mono">${safeFixed(row.expected_nu_events_per_yr, 3)}</td>
              <td><span class="blz-sig-pill ${sigClass}">${safeFixed(row.icecube_sigma, 1)}&#963;</span></td>
              <td class="mono">${safeFixed(row.log10_p_jet_erg_s, 2)}</td>
            </tr>
          `;
        })
        .join('');

      this.catalogBodyEl.querySelectorAll<HTMLTableRowElement>('[data-load-preset]').forEach((tr) => {
        const activate = () => {
          if (this.destroyed) return;
          const id = normalizePresetId(tr.dataset.loadPreset);
          if (!id) return;
          this.preset = id;
          uisfx.play('click');
          this.applyPresetDefaults(id);
          void this.fetchAnalysis();
        };
        tr.addEventListener('click', activate);
        tr.addEventListener('keydown', (e: KeyboardEvent) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            activate();
          }
        });
      });
    }

    if (d && this.budgetCardEl) {
      const pb = d.power_budget;
      this.budgetCardEl.innerHTML = `
        <div class="blz-diag-head">
          <span class="blz-diag-title">Active Source Power Budget &amp; Multi-Messenger Diagnostics</span>
          <span class="blz-badge mono">${escapeHtml(d.blazar_sequence_class)}</span>
        </div>
        <div class="blz-diag-grid">
          <div class="blz-diag-stat">
            <span class="blz-diag-k">Magnetic Poynting Power P<sub>B</sub></span>
            <span class="blz-diag-v mono">10<sup>${safeLog10FloorFixed(pb.p_b_erg_s, 1e30, 2)}</sup> erg/s</span>
          </div>
          <div class="blz-diag-stat">
            <span class="blz-diag-k">Relativistic Electron Power P<sub>e</sub></span>
            <span class="blz-diag-v mono">10<sup>${safeLog10FloorFixed(pb.p_e_erg_s, 1e30, 2)}</sup> erg/s</span>
          </div>
          <div class="blz-diag-stat">
            <span class="blz-diag-k">Relativistic Proton Power P<sub>p</sub></span>
            <span class="blz-diag-v mono">10<sup>${safeLog10FloorFixed(pb.p_p_erg_s, 1e30, 2)}</sup> erg/s</span>
          </div>
          <div class="blz-diag-stat">
            <span class="blz-diag-k">Baryonic Loading &#958;<sub>p</sub> = L<sub>p</sub> / L<sub>e</sub></span>
            <span class="blz-diag-v mono">${fmtSci(pb.baryonic_loading_xi_p, 2)}</span>
          </div>
          <div class="blz-diag-stat">
            <span class="blz-diag-k">Eddington Ratio P<sub>jet</sub> / L<sub>Edd</sub></span>
            <span class="blz-diag-v mono">${fmtSci(pb.eddington_ratio, 2)} (M<sub>BH</sub> = 10<sup>${safeLog10Fixed(d.m_bh_msun, 1)}</sup> M<sub>&#9737;</sub>)</span>
          </div>
          <div class="blz-diag-stat">
            <span class="blz-diag-k">1 GeV / 1 TeV Observed &#957;F<sub>&#957;</sub></span>
            <span class="blz-diag-v mono">${fmtSci(d.flux_1gev_obs_cgs, 2)} / ${fmtSci(d.flux_1tev_obs_cgs, 2)}</span>
          </div>
          <div class="blz-diag-stat">
            <span class="blz-diag-k">Peak All-Flavor / &#957;<sub>&#956;</sub> Flux</span>
            <span class="blz-diag-v mono">${fmtSci(d.peak_e2_phi_nu_all_cgs, 2)} / ${fmtSci(d.peak_e2_phi_numu_cgs, 2)}</span>
          </div>
          <div class="blz-diag-stat">
            <span class="blz-diag-k">Opacity Regime</span>
            <span class="blz-diag-v mono">${d.is_gamma_opaque_corona ? 'Gamma-Opaque Corona' : 'Optically Thin Blazar Jet'}</span>
          </div>
        </div>
      `;
    }

    if (!this.refsCardEl) return;
    const refs = this.benchmarks?.bibtex_refs ?? [];
    if (!this.benchmarks && this.benchAbortCtrl !== null && refs.length === 0) {
      this.refsCardEl.innerHTML = renderSkeletonLines({
        label: 'Loading blazar and IceCube literature references',
        widths: [60, 88, 76, 64],
        includeTitle: true,
      });
      return;
    }
    this.refsCardEl.innerHTML = `
      <div class="blz-diag-head">
        <span class="blz-diag-title">Multi-Messenger Blazar &amp; IceCube Literature</span>
      </div>
      <div class="blz-refs-list">
        ${refs
          .map(
            (r) => `
          <div class="blz-ref-item">
            <strong>[${escapeHtml(typeof r.key === 'string' ? r.key : '')}]</strong> ${escapeHtml(typeof r.citation === 'string' ? r.citation : '')}
          </div>
        `,
          )
          .join('')}
      </div>
    `;
  }

}
