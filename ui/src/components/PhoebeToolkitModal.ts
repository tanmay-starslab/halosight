import { triggerBlobDownload } from '../lib/exportUtils';
import { API_BASE } from '../api/client';
import { observeElementResize, prepareHiDpiCanvas } from '../utils/canvasHiDpi';
import { escapeHtml } from '../utils/mathFormat';
import { UI_SANS, UI_MONO } from '../utils/typography';

import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { consumeEscapeEvent } from '../lib/modalOverlayGuard';
import { bindRovingTablist, syncRovingTablistState } from '../lib/rovingTablist';
import { LabView } from './LabView';
import { triggerToolkitEnvInstall } from '../lib/toolkitRealTools';
import { renderSkeletonCardStack } from '../lib/skeletonMarkup';
import { openPopoutWindow } from '../lib/popoutWindow';
export type PhoebeMorphology = 'detached' | 'semi_detached' | 'contact';
export type PhoebePassband = 'johnson_v' | 'johnson_b' | 'tess' | 'kepler' | 'sloan_g' | 'sloan_r';
export type PhoebeEngineMode = 'auto' | 'upstream' | 'preview';
export type PhoebePresetId =
  | 'detached_kepler'
  | 'semi_detached_algol'
  | 'contact_wuma'
  | 'eccentric_eb';
export type PhoebeTabId = 'lc_rv' | 'roche' | 'script' | 'bibtex' | 'lab';

export interface ObservedLcPoint {
  phase: number;
  flux: number;
  err: number;
}

export interface ObservedRvPoint {
  phase: number;
  rv1_kms?: number | null;
  rv2_kms?: number | null;
  err_kms: number;
}

export interface ObservedLcResidual {
  phase: number;
  obs_flux: number;
  model_flux: number;
  residual: number;
  err: number;
}

export interface ObservedRvResidual {
  phase: number;
  obs_rv1_kms: number | null;
  model_rv1_kms: number;
  residual1_kms: number | null;
  obs_rv2_kms: number | null;
  model_rv2_kms: number;
  residual2_kms: number | null;
  err_kms: number;
}

export interface PhoebeObservedComparison {
  dataset_name: string;
  n_lc_points: number;
  n_rv_points: number;
  lc_rms: number | null;
  lc_reduced_chi2: number | null;
  rv_rms_kms: number | null;
  rv_reduced_chi2: number | null;
  lc_residuals: ObservedLcResidual[];
  rv_residuals: ObservedRvResidual[];
}

export interface ParsedObservedPhoebeData {
  dataset_name: string;
  observed_lc: ObservedLcPoint[];
  observed_rv: ObservedRvPoint[];
  warnings: string[];
}

export interface PhoebeRunConfig {
  preset?: string | null;
  engine_mode?: PhoebeEngineMode;
  target_name: string;
  morphology: PhoebeMorphology;
  passband: PhoebePassband;
  period_days: number;
  m1_msun: number;
  mass_ratio_q: number;
  r1_rsun: number;
  r2_rsun: number;
  fillout_factor: number;
  teff1_k: number;
  teff2_k: number;
  inclination_deg: number;
  eccentricity: number;
  omega_deg: number;
  gamma_kms: number;
  ld1_u1: number;
  ld1_u2: number;
  ld2_u1: number;
  ld2_u2: number;
  albedo1: number;
  albedo2: number;
  third_light: number;
  include_ellipsoidal: boolean;
  include_reflection: boolean;
  include_beaming: boolean;
  n_phases: number;
  lc_noise_ppm: number;
  rv_noise_kms: number;
  seed: number;
  observed_lc?: ObservedLcPoint[] | null;
  observed_rv?: ObservedRvPoint[] | null;
  observed_dataset_name?: string | null;
}

interface PhoebeLightCurvePoint {
  phase: number;
  flux_norm: number;
  flux_eclipse_only: number;
  delta_ellipsoidal: number;
  delta_reflection: number;
  delta_beaming: number;
  delta_mag: number;
  obs_flux: number;
  obs_err: number;
  sky_sep_rsun: number;
}

interface PhoebeRvPoint {
  phase: number;
  rv1_kms: number;
  rv2_kms: number;
  obs_rv1_kms: number;
  obs_rv2_kms: number;
  rv_err_kms: number;
}

interface RocheContourPoint {
  x: number;
  y: number;
}

interface PhoebeRocheGeometry {
  morphology: PhoebeMorphology;
  x_l1: number;
  x_l2: number;
  omega_l1: number;
  omega_l2: number;
  omega1: number;
  omega2: number;
  r_lobe1_a: number;
  r_lobe2_a: number;
  r1_eff_rsun: number;
  r2_eff_rsun: number;
  r1_over_rl1: number;
  r2_over_rl2: number;
  fillout_factor: number;
  primary_contour: RocheContourPoint[];
  secondary_contour: RocheContourPoint[];
  lobe1_contour: RocheContourPoint[];
  lobe2_contour: RocheContourPoint[];
}

interface PhoebeDerivedMetrics {
  semi_major_axis_rsun: number;
  semi_major_axis_au: number;
  m1_msun: number;
  m2_msun: number;
  total_mass_msun: number;
  k1_kms: number;
  k2_kms: number;
  mass_function_msun: number;
  m1_sin3i_msun: number;
  m2_sin3i_msun: number;
  l1_lsun: number;
  l2_lsun: number;
  flux_ratio_j: number;
  primary_eclipse_depth: number;
  secondary_eclipse_depth: number;
  primary_eclipse_mag: number;
  secondary_eclipse_mag: number;
  secondary_eclipse_phase: number;
  ellipsoidal_amp_ppm: number;
  reflection_amp_ppm: number;
  beaming_amp_ppm: number;
  is_eclipsing: boolean;
  is_total_eclipse: boolean;
  lc_reduced_chi2: number;
  rv_reduced_chi2: number;
}

export interface PhoebeRunResponse {
  toolkit_id: string;
  engine_mode: string;
  engine_used: string;
  engine_label: string;
  upstream_version: string | null;
  fallback_reason: string | null;
  env_group: string | null;
  config: PhoebeRunConfig;
  roche: PhoebeRocheGeometry;
  derived: PhoebeDerivedMetrics;
  light_curve: PhoebeLightCurvePoint[];
  rv_curve: PhoebeRvPoint[];
  observed_comparison: PhoebeObservedComparison | null;
  run_phoebe_py: string;
  bibtex: string;
}

interface PhoebeBridgeStatus {
  toolkit_id: string;
  native_engine: string;
  native_available: boolean;
  external_available: boolean;
  phoebe_available: boolean;
  phoebe_version: string | null;
  scipy_available: boolean;
  emcee_available: boolean;
  env_group: string | null;
  mode: string;
  message: string;
  install_command: string;
  probe_cached: boolean;
}

export interface PhoebePresetSpec {
  id: PhoebePresetId;
  label: string;
  config: PhoebeRunConfig;
}

export const PHOEBE_PRESETS: Record<PhoebePresetId, PhoebePresetSpec> = {
  detached_kepler: {
    id: 'detached_kepler',
    label: 'Detached MS (Kepler)',
    config: {
      preset: 'detached_kepler',
      target_name: 'Kepler_Detached_EB',
      morphology: 'detached',
      passband: 'kepler',
      period_days: 4.2,
      m1_msun: 1.35,
      mass_ratio_q: 0.78,
      r1_rsun: 1.45,
      r2_rsun: 1.08,
      fillout_factor: 0.0,
      teff1_k: 6500,
      teff2_k: 5650,
      inclination_deg: 88.5,
      eccentricity: 0.0,
      omega_deg: 90.0,
      gamma_kms: -8.5,
      ld1_u1: 0.34,
      ld1_u2: 0.28,
      ld2_u1: 0.44,
      ld2_u2: 0.23,
      albedo1: 0.5,
      albedo2: 0.5,
      third_light: 0.0,
      include_ellipsoidal: true,
      include_reflection: true,
      include_beaming: true,
      n_phases: 201,
      lc_noise_ppm: 1000,
      rv_noise_kms: 1.5,
      seed: 1010,
    },
  },
  semi_detached_algol: {
    id: 'semi_detached_algol',
    label: 'Semi-Detached (Algol)',
    config: {
      preset: 'semi_detached_algol',
      target_name: 'Algol_Beta_Per',
      morphology: 'semi_detached',
      passband: 'johnson_v',
      period_days: 2.8673,
      m1_msun: 3.17,
      mass_ratio_q: 0.22,
      r1_rsun: 2.73,
      r2_rsun: 3.48,
      fillout_factor: 0.0,
      teff1_k: 13000,
      teff2_k: 4500,
      inclination_deg: 81.4,
      eccentricity: 0.0,
      omega_deg: 90.0,
      gamma_kms: 4.0,
      ld1_u1: 0.28,
      ld1_u2: 0.24,
      ld2_u1: 0.62,
      ld2_u2: 0.16,
      albedo1: 1.0,
      albedo2: 0.5,
      third_light: 0.06,
      include_ellipsoidal: true,
      include_reflection: true,
      include_beaming: true,
      n_phases: 201,
      lc_noise_ppm: 1800,
      rv_noise_kms: 2.5,
      seed: 2024,
    },
  },
  contact_wuma: {
    id: 'contact_wuma',
    label: 'Overcontact (W UMa)',
    config: {
      preset: 'contact_wuma',
      target_name: 'W_UMa_Contact',
      morphology: 'contact',
      passband: 'tess',
      period_days: 0.3336,
      m1_msun: 1.19,
      mass_ratio_q: 0.48,
      r1_rsun: 1.08,
      r2_rsun: 0.78,
      fillout_factor: 0.25,
      teff1_k: 6100,
      teff2_k: 5950,
      inclination_deg: 84.0,
      eccentricity: 0.0,
      omega_deg: 90.0,
      gamma_kms: -12.0,
      ld1_u1: 0.36,
      ld1_u2: 0.26,
      ld2_u1: 0.38,
      ld2_u2: 0.25,
      albedo1: 0.5,
      albedo2: 0.5,
      third_light: 0.0,
      include_ellipsoidal: true,
      include_reflection: true,
      include_beaming: true,
      n_phases: 201,
      lc_noise_ppm: 2500,
      rv_noise_kms: 4.0,
      seed: 3030,
    },
  },
  eccentric_eb: {
    id: 'eccentric_eb',
    label: 'Eccentric EB (DI Her)',
    config: {
      preset: 'eccentric_eb',
      target_name: 'DI_Her_Eccentric',
      morphology: 'detached',
      passband: 'kepler',
      period_days: 10.55,
      m1_msun: 2.2,
      mass_ratio_q: 0.85,
      r1_rsun: 1.95,
      r2_rsun: 1.7,
      fillout_factor: 0.0,
      teff1_k: 8800,
      teff2_k: 7900,
      inclination_deg: 88.8,
      eccentricity: 0.38,
      omega_deg: 35.0,
      gamma_kms: 15.0,
      ld1_u1: 0.25,
      ld1_u2: 0.28,
      ld2_u1: 0.29,
      ld2_u2: 0.27,
      albedo1: 1.0,
      albedo2: 1.0,
      third_light: 0.0,
      include_ellipsoidal: true,
      include_reflection: true,
      include_beaming: true,
      n_phases: 241,
      lc_noise_ppm: 1200,
      rv_noise_kms: 1.8,
      seed: 4040,
    },
  },
};

export function formatFiniteKpi(val: number | null | undefined, digits = 2, suffix = ''): string {
  if (typeof val !== 'number' || !Number.isFinite(val)) return 'N/A';
  return `${val.toFixed(digits)}${suffix}`;
}

export function resolvePhoebePresetId(raw: string | null | undefined): PhoebePresetId | null {
  if (!raw) return null;
  const key = raw.trim().toLowerCase();
  if (key in PHOEBE_PRESETS) return key as PhoebePresetId;
  if (key === 'algol') return 'semi_detached_algol';
  if (key === 'wuma') return 'contact_wuma';
  if (key === 'eccentric') return 'eccentric_eb';
  if (key === 'detached') return 'detached_kepler';
  return null;
}

const POPOUT_NUMERIC_KEYS: Array<keyof PhoebeRunConfig> = [
  'period_days',
  'm1_msun',
  'mass_ratio_q',
  'r1_rsun',
  'r2_rsun',
  'fillout_factor',
  'teff1_k',
  'teff2_k',
  'inclination_deg',
  'eccentricity',
  'omega_deg',
  'gamma_kms',
  'third_light',
];

const POPOUT_BOOL_KEYS: Array<keyof PhoebeRunConfig> = [
  'include_ellipsoidal',
  'include_reflection',
  'include_beaming',
];

export function serializePhoebePopoutConfig(config: PhoebeRunConfig): string {
  const out: Record<string, unknown> = {
    morphology: config.morphology,
    passband: config.passband,
    engine_mode: config.engine_mode ?? 'auto',
    target_name: config.target_name,
  };
  for (const k of POPOUT_NUMERIC_KEYS) {
    out[k] = config[k];
  }
  for (const k of POPOUT_BOOL_KEYS) {
    out[k] = config[k];
  }
  return JSON.stringify(out);
}

export function parsePhoebePopoutConfig(raw: string | null | undefined): Partial<PhoebeRunConfig> | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') return null;
    const out: Partial<PhoebeRunConfig> = {};
    if (
      parsed.morphology === 'detached' ||
      parsed.morphology === 'semi_detached' ||
      parsed.morphology === 'contact'
    ) {
      out.morphology = parsed.morphology;
    }
    if (
      parsed.passband === 'johnson_v' ||
      parsed.passband === 'johnson_b' ||
      parsed.passband === 'tess' ||
      parsed.passband === 'kepler' ||
      parsed.passband === 'sloan_g' ||
      parsed.passband === 'sloan_r'
    ) {
      out.passband = parsed.passband;
    }
    if (
      parsed.engine_mode === 'auto' ||
      parsed.engine_mode === 'upstream' ||
      parsed.engine_mode === 'preview'
    ) {
      out.engine_mode = parsed.engine_mode;
    }
    if (typeof parsed.target_name === 'string' && parsed.target_name.trim()) {
      out.target_name = parsed.target_name.trim().slice(0, 64);
    }
    for (const k of POPOUT_NUMERIC_KEYS) {
      const v = parsed[k];
      if (typeof v === 'number' && Number.isFinite(v)) {
        (out as Record<string, unknown>)[k] = v;
      }
    }
    for (const k of POPOUT_BOOL_KEYS) {
      const v = parsed[k];
      if (typeof v === 'boolean') {
        (out as Record<string, unknown>)[k] = v;
      }
    }
    return Object.keys(out).length > 0 ? out : null;
  } catch {
    return null;
  }
}

export function buildPhoebeLcRvCsv(data: PhoebeRunResponse): string {
  const header =
    'phase,flux_norm,flux_eclipse_only,delta_ellipsoidal,delta_reflection,delta_beaming,delta_mag,rv1_kms,rv2_kms,sky_sep_rsun';
  const rows = data.light_curve.map((lc, i) => {
    const rv = data.rv_curve[i];
    return [
      lc.phase.toFixed(6),
      lc.flux_norm.toFixed(6),
      lc.flux_eclipse_only.toFixed(6),
      lc.delta_ellipsoidal.toFixed(6),
      lc.delta_reflection.toFixed(6),
      lc.delta_beaming.toFixed(6),
      lc.delta_mag.toFixed(6),
      rv ? rv.rv1_kms.toFixed(4) : '',
      rv ? rv.rv2_kms.toFixed(4) : '',
      lc.sky_sep_rsun.toFixed(5),
    ].join(',');
  });
  return [header, ...rows].join('\n') + '\n';
}

export function buildPhoebeRocheCsv(data: PhoebeRunResponse): string {
  const header = 'contour,x_a,y_a';
  const rows: string[] = [];
  const pushSeries = (name: string, pts: RocheContourPoint[]) => {
    for (const pt of pts) {
      rows.push(`${name},${pt.x.toFixed(6)},${pt.y.toFixed(6)}`);
    }
  };
  pushSeries('primary', data.roche.primary_contour);
  pushSeries('secondary', data.roche.secondary_contour);
  pushSeries('lobe1', data.roche.lobe1_contour);
  pushSeries('lobe2', data.roche.lobe2_contour);
  return [header, ...rows].join('\n') + '\n';
}

export interface PhoebeToolkitModalCallbacks {
  onNotify?: (message: string, sub?: string) => void;
}

export interface PhoebeOpenOptions {
  presetId?: string | null;
  preset?: string | null;
  popout?: boolean;
}

export class PhoebeToolkitModal {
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
  private readonly callbacks: PhoebeToolkitModalCallbacks;
  private overlay: HTMLDivElement | null = null;
  private activePreset: PhoebePresetId = 'detached_kepler';
  private activeTab: PhoebeTabId = 'lc_rv';
  private labView: LabView | null = null;
  private config: PhoebeRunConfig = { ...PHOEBE_PRESETS.detached_kepler.config };
  private lastResult: PhoebeRunResponse | null = null;
  private lastError: string | null = null;
  private bridgeStatus: PhoebeBridgeStatus | null = null;
  private runAbortController: AbortController | null = null;
  private bridgeAbortController: AbortController | null = null;
  private installAbortController: AbortController | null = null;
  private runRequestGen = 0;
  private debounceTimer: number | null = null;
  private isOpen = false;
  private previouslyFocused: HTMLElement | null = null;
  private onKeyDownBound: ((e: KeyboardEvent) => void) | null = null;
  private resizeObserver: ResizeObserver | null = null;

  constructor(callbacks: PhoebeToolkitModalCallbacks = {}) {
    this.callbacks = callbacks;
    this.el = document.createElement('div');
    this.el.className = 'modal-overlay phoebe-toolkit-overlay';
    this.el.hidden = true;
    this.el.setAttribute('role', 'dialog');
    this.el.setAttribute('aria-modal', 'true');
    this.el.setAttribute('aria-labelledby', 'phoebe-modal-title');
    this.el.setAttribute('aria-hidden', 'true');
  }

  public open(opts: PhoebeOpenOptions = {}): void {
    const requested = resolvePhoebePresetId(opts.presetId ?? opts.preset);
    if (requested) {
      this.activePreset = requested;
      this.config = { ...PHOEBE_PRESETS[requested].config };
    }
    if (typeof window !== 'undefined' && typeof window.location?.search === 'string') {
      try {
        const params = new URLSearchParams(window.location.search);
        const restored = parsePhoebePopoutConfig(params.get('phoebe_cfg'));
        if (restored) {
          this.config = { ...this.config, ...restored, preset: null };
        }
      } catch {
        // Ignore malformed URL query strings
      }
    }

    if (!this.overlay) {
      this.buildDom();
    }
    if (!this.overlay) return;
    if (!this.resizeObserver) {
      this.resizeObserver = observeElementResize(
        this.overlay.querySelector('.phoebe-main') ?? this.overlay,
        () => {
          if (!this.isOpen || !this.lastResult || this.activeTab === 'lab') return;
          if (this.activeTab === 'lc_rv') {
            this.drawLightCurveAndRv(this.lastResult);
          } else if (this.activeTab === 'roche') {
            this.drawRocheGeometry(this.lastResult);
          }
        },
      );
    }

    this.previouslyFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    this.isOpen = true;
    this.overlay.hidden = false;
    (this.focusTrap ??= new ModalFocusTrap(this.el)).activate();
    this.overlay.classList.add('open');
    this.overlay.setAttribute('aria-hidden', 'false');
    if (opts.popout) {
      this.overlay.classList.add('phoebe-popout-mode');
    } else {
      this.overlay.classList.remove('phoebe-popout-mode');
    }

    this.syncControlsFromConfig();
    this.attachKeyHandler();
    const dialog = this.overlay.querySelector<HTMLElement>('.phoebe-modal-dialog, .phoebe-dialog, .modal-card') ?? this.overlay;
    if (!dialog.hasAttribute('tabindex')) dialog.setAttribute('tabindex', '-1');
    const firstFocusable = dialog.querySelector<HTMLElement>(
      'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    );
    (firstFocusable ?? dialog).focus();
    void this.fetchBridgeStatus();
    void this.runModel();
      this._bindRovingTablists();
    if (this.activeTab === 'lab') {
      this.selectTab('lab');
    }
  }

  public isModalOpen(): boolean {
    return this.isOpen;
  }

  public close(opts?: { silent?: boolean }): void {
    this._unbindRovingTablists();
    this.disposeLabView();
    this.focusTrap?.deactivate({ restoreFocus: !opts?.silent });
    if (!this.isOpen) return;
    this.isOpen = false;
    this.clearPendingTimersAndRequests();
    this.detachKeyHandler();
    if (this.overlay) {
      this.overlay.hidden = true;
      this.overlay.classList.remove('open');
      this.overlay.setAttribute('aria-hidden', 'true');
    }
    if (!opts?.silent && this.previouslyFocused && document.contains(this.previouslyFocused)) {
      this.previouslyFocused.focus();
    }
    this.previouslyFocused = null;
  }

  public destroy(): void {
    this._unbindRovingTablists();
    this.disposeLabView();
    this.focusTrap?.destroy();
    this.close();
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    if (this.overlay) {
      this.overlay.remove();
      this.overlay = null;
    }
  }

  private clearPendingTimersAndRequests(): void {
    if (this.debounceTimer !== null) {
      window.clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    this.runAbortController?.abort();
    this.runAbortController = null;
    this.bridgeAbortController?.abort();
    this.bridgeAbortController = null;
    this.installAbortController?.abort();
    this.installAbortController = null;
  }

  private attachKeyHandler(): void {
    if (this.onKeyDownBound) return;
    this.onKeyDownBound = (e: KeyboardEvent) => {
      if (!e.defaultPrevented && e.key === 'Escape' && this.isOpen) {
        consumeEscapeEvent(e);
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        this.close();
      }
    };
    window.addEventListener('keydown', this.onKeyDownBound);
  }

  private detachKeyHandler(): void {
    if (!this.onKeyDownBound) return;
    window.removeEventListener('keydown', this.onKeyDownBound);
    this.onKeyDownBound = null;
  }

  private scheduleRunModel(delayMs = 140): void {
    if (this.debounceTimer !== null) {
      window.clearTimeout(this.debounceTimer);
    }
    this.debounceTimer = window.setTimeout(() => {
      this.debounceTimer = null;
      void this.runModel();
    }, delayMs);
  }

  private buildDom(): void {
    const overlay = this.el;

    if (typeof document !== 'undefined' && typeof document.getElementById === 'function' && document.head && !document.getElementById('cgs-phoebe-toolkit-styles')) {
      const style = document.createElement('style');
      style.id = 'cgs-phoebe-toolkit-styles';
      style.textContent = `
        .phoebe-body {
          display: grid;
          grid-template-columns: 320px 1fr;
          gap: 16px;
          padding: 14px 18px;
          overflow: auto;
          flex: 1;
        }
        .phoebe-controls {
          display: flex;
          flex-direction: column;
          gap: 10px;
          padding-right: 6px;
        }
        .phoebe-body.phoebe-body-lab {
          grid-template-columns: 1fr;
        }
        .phoebe-body.phoebe-body-lab .phoebe-controls {
          display: none;
        }
        @media (max-width: 960px) {
          .phoebe-body {
            grid-template-columns: 1fr;
          }
        }
        .phoebe-modal-card button,
        .phoebe-preset-btn,
        .phoebe-modal-card [role="tab"] {
          min-height: 24px;
          min-width: 24px;
        }
        @media (prefers-reduced-motion: reduce) {
          .phoebe-modal-card button,
          .phoebe-preset-btn {
            transition: none !important;
            animation: none !important;
          }
        }
      `;
      document.head.appendChild(style);
    }

    const presetButtons = (Object.values(PHOEBE_PRESETS) as PhoebePresetSpec[])
      .map(
        (p) =>
          `<button type="button" class="phoebe-preset-btn" data-preset="${escapeHtml(p.id)}" data-cursor="pointer" aria-pressed="${
            p.id === this.activePreset ? 'true' : 'false'
          }">${escapeHtml(p.label)}</button>`,
      )
      .join('');

    overlay.innerHTML = `
      <div class="modal-card phoebe-modal-card" style="width:min(1180px,96vw);max-height:92vh;display:flex;flex-direction:column;overflow:hidden;">
        <header class="modal-header" style="display:flex;align-items:center;justify-content:space-between;gap:12px;padding:14px 18px;border-bottom:1px solid var(--border-subtle,rgba(255,255,255,0.12));">
          <div>
            <h2 id="phoebe-modal-title" style="margin:0;font-size:1.08rem;">PHOEBE Eclipsing Binary</h2>
            <p style="margin:2px 0 0;font-size:0.78rem;opacity:0.78;">Roche-potential binary geometry, quadratic limb-darkened light curves, and Keplerian RVs</p>
          </div>
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <span id="phoebe-bridge-badge" aria-live="polite" style="font-size:0.74rem;padding:4px 8px;border-radius:999px;border:1px solid rgba(148,163,184,0.35);">Analytical Preview (Native Rust)</span>
            <button type="button" id="phoebe-install-env-btn" class="btn-secondary" data-cursor="pointer" hidden aria-label="Install upstream PHOEBE via managed uv environment" style="min-height:24px;font-size:0.74rem;padding:4px 8px;">Install PHOEBE (uv)</button>
            <button type="button" id="phoebe-popout-btn" class="btn-secondary" data-cursor="pointer" aria-label="Open PHOEBE Studio in a new tab" style="font-size:0.76rem;padding:5px 10px;">Pop Out</button>
            <button type="button" id="phoebe-close-btn" class="modal-close-btn" data-cursor="pointer" aria-label="Close PHOEBE">&times;</button>
          </div>
        </header>

        <div class="phoebe-preset-bar" role="group" aria-label="Binary system presets" style="display:flex;flex-wrap:wrap;gap:6px;padding:10px 18px;border-bottom:1px solid var(--border-subtle,rgba(255,255,255,0.08));">
          ${presetButtons}
        </div>

        <div class="phoebe-body">
          <aside class="phoebe-controls" aria-label="Binary parameters">
            <div class="phoebe-field">
              <label for="phoebe-engine-mode">Execution Engine</label>
              <select id="phoebe-engine-mode" data-cursor="pointer" style="width:100%;">
                <option value="auto">Auto (Upstream PHOEBE -&gt; Native Preview)</option>
                <option value="upstream">Upstream PHOEBE (Python)</option>
                <option value="preview">Analytical Preview (Native Rust)</option>
              </select>
            </div>
            <div class="phoebe-field">
              <label for="phoebe-morphology">Roche Morphology</label>
              <select id="phoebe-morphology" data-cursor="pointer" style="width:100%;">
                <option value="detached">Detached</option>
                <option value="semi_detached">Semi-Detached (Algol)</option>
                <option value="contact">Contact (W UMa)</option>
              </select>
            </div>
            <div class="phoebe-field">
              <label for="phoebe-passband">Photometric Passband</label>
              <select id="phoebe-passband" data-cursor="pointer" style="width:100%;">
                <option value="kepler">Kepler (640 nm)</option>
                <option value="tess">TESS (786 nm)</option>
                <option value="johnson_v">Johnson V (550 nm)</option>
                <option value="johnson_b">Johnson B (445 nm)</option>
                <option value="sloan_g">SDSS g (477 nm)</option>
                <option value="sloan_r">SDSS r (623 nm)</option>
              </select>
            </div>

            <div class="phoebe-slider-row">
              <label for="phoebe-period">Period P (days) <span id="phoebe-period-val">4.20</span></label>
              <input id="phoebe-period" type="range" min="0.25" max="25" step="0.05" value="4.20" data-cursor="pointer" />
            </div>
            <div class="phoebe-slider-row">
              <label for="phoebe-m1">Primary Mass M<sub>1</sub> (M<sub>&#9737;</sub>) <span id="phoebe-m1-val">1.35</span></label>
              <input id="phoebe-m1" type="range" min="0.3" max="12" step="0.05" value="1.35" data-cursor="pointer" />
            </div>
            <div class="phoebe-slider-row">
              <label for="phoebe-q">Mass Ratio q = M<sub>2</sub>/M<sub>1</sub> <span id="phoebe-q-val">0.78</span></label>
              <input id="phoebe-q" type="range" min="0.1" max="1.5" step="0.02" value="0.78" data-cursor="pointer" />
            </div>
            <div class="phoebe-slider-row">
              <label for="phoebe-r1">Primary Radius R<sub>1</sub> (R<sub>&#9737;</sub>) <span id="phoebe-r1-val">1.45</span></label>
              <input id="phoebe-r1" type="range" min="0.3" max="6.0" step="0.05" value="1.45" data-cursor="pointer" />
            </div>
            <div class="phoebe-slider-row">
              <label for="phoebe-r2">Secondary Radius R<sub>2</sub> (R<sub>&#9737;</sub>) <span id="phoebe-r2-val">1.08</span></label>
              <input id="phoebe-r2" type="range" min="0.25" max="6.0" step="0.05" value="1.08" data-cursor="pointer" />
            </div>
            <div class="phoebe-slider-row">
              <label for="phoebe-fillout">Contact Fillout Factor f <span id="phoebe-fillout-val">0.25</span></label>
              <input id="phoebe-fillout" type="range" min="0" max="0.90" step="0.05" value="0.25" data-cursor="pointer" />
            </div>
            <div class="phoebe-slider-row">
              <label for="phoebe-t1">Primary T<sub>eff,1</sub> (K) <span id="phoebe-t1-val">6500</span></label>
              <input id="phoebe-t1" type="range" min="3200" max="20000" step="100" value="6500" data-cursor="pointer" />
            </div>
            <div class="phoebe-slider-row">
              <label for="phoebe-t2">Secondary T<sub>eff,2</sub> (K) <span id="phoebe-t2-val">5650</span></label>
              <input id="phoebe-t2" type="range" min="3000" max="16000" step="100" value="5650" data-cursor="pointer" />
            </div>
            <div class="phoebe-slider-row">
              <label for="phoebe-incl">Inclination i (deg) <span id="phoebe-incl-val">88.5</span></label>
              <input id="phoebe-incl" type="range" min="45" max="90" step="0.1" value="88.5" data-cursor="pointer" />
            </div>
            <div class="phoebe-slider-row">
              <label for="phoebe-ecc">Eccentricity e <span id="phoebe-ecc-val">0.00</span></label>
              <input id="phoebe-ecc" type="range" min="0" max="0.7" step="0.01" value="0.00" data-cursor="pointer" />
            </div>
            <div class="phoebe-slider-row">
              <label for="phoebe-omega">Periastron &omega; (deg) <span id="phoebe-omega-val">90</span></label>
              <input id="phoebe-omega" type="range" min="0" max="355" step="5" value="90" data-cursor="pointer" />
            </div>
            <div class="phoebe-slider-row">
              <label for="phoebe-l3">Third Light l<sub>3</sub> <span id="phoebe-l3-val">0.00</span></label>
              <input id="phoebe-l3" type="range" min="0" max="0.6" step="0.02" value="0.00" data-cursor="pointer" />
            </div>

            <fieldset style="border:1px solid rgba(148,163,184,0.22);border-radius:8px;padding:8px 10px;">
              <legend style="font-size:0.75rem;padding:0 4px;">Proximity Effects</legend>
              <label data-cursor="pointer" style="display:flex;align-items:center;gap:6px;font-size:0.78rem;margin-bottom:4px;">
                <input id="phoebe-ellipsoidal" type="checkbox" checked data-cursor="pointer" /> Ellipsoidal tidal distortion
              </label>
              <label data-cursor="pointer" style="display:flex;align-items:center;gap:6px;font-size:0.78rem;margin-bottom:4px;">
                <input id="phoebe-reflection" type="checkbox" checked data-cursor="pointer" /> Irradiation and reflection
              </label>
              <label data-cursor="pointer" style="display:flex;align-items:center;gap:6px;font-size:0.78rem;">
                <input id="phoebe-beaming" type="checkbox" checked data-cursor="pointer" /> Relativistic Doppler beaming
              </label>
            </fieldset>

            <fieldset style="border:1px solid rgba(148,163,184,0.22);border-radius:8px;padding:8px 10px;display:flex;flex-direction:column;gap:6px;">
              <legend style="font-size:0.75rem;padding:0 4px;">Observed LC / RV Data</legend>
              <input id="phoebe-obs-file" type="file" accept=".csv,.tsv,.dat,.txt,.json" data-cursor="pointer" aria-label="Upload observed LC or RV CSV/JSON file" style="font-size:0.74rem;width:100%;" />
              <textarea id="phoebe-obs-paste" rows="3" placeholder="phase,flux,err,rv1,rv2,rv_err" aria-label="Paste observed LC or RV CSV/JSON data" style="width:100%;font-size:0.72rem;font-family:var(--font-mono,monospace);background:var(--bg-elevated,var(--bg-subtle));color:var(--text-primary);border:1px solid var(--border-hairline);border-radius:6px;padding:4px 6px;"></textarea>
              <div style="display:flex;gap:6px;">
                <button type="button" id="phoebe-obs-apply-btn" class="btn-secondary" data-cursor="pointer" style="font-size:0.72rem;padding:4px 8px;flex:1;">Load Pasted</button>
                <button type="button" id="phoebe-obs-clear-btn" class="btn-secondary" data-cursor="pointer" style="font-size:0.72rem;padding:4px 8px;">Clear</button>
              </div>
              <div id="phoebe-obs-summary" aria-live="polite" style="font-size:0.72rem;opacity:0.82;">No observed dataset loaded (mock noise only).</div>
            </fieldset>
          </aside>

          <section style="display:flex;flex-direction:column;gap:12px;min-width:0;">
            <div id="phoebe-kpi-grid" aria-live="polite" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:8px;"></div>

            <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;border-bottom:1px solid rgba(148,163,184,0.2);padding-bottom:6px;">
              <div role="tablist" aria-label="PHOEBE analysis views" style="display:flex;flex-wrap:wrap;gap:6px;">
                <button type="button" role="tab" tabindex="0" id="phoebe-tab-lc_rv" data-tab="lc_rv" data-cursor="pointer" aria-selected="true" aria-controls="phoebe-panel-lc_rv">Light Curve &amp; RVs</button>
                <button type="button" role="tab" tabindex="-1" id="phoebe-tab-roche" data-tab="roche" data-cursor="pointer" aria-selected="false" aria-controls="phoebe-panel-roche">Roche Geometry</button>
                <button type="button" role="tab" tabindex="-1" id="phoebe-tab-script" data-tab="script" data-cursor="pointer" aria-selected="false" aria-controls="phoebe-panel-script">run_phoebe.py</button>
                <button type="button" role="tab" tabindex="-1" id="phoebe-tab-bibtex" data-tab="bibtex" data-cursor="pointer" aria-selected="false" aria-controls="phoebe-panel-bibtex">BibTeX</button>
                <button type="button" role="tab" tabindex="-1" id="phoebe-tab-lab" data-tab="lab" data-cursor="pointer" aria-selected="false" aria-controls="phoebe-panel-lab" data-tooltip="Runs PHOEBE 2 on your light curve, radial velocities, or binary parameters">Your data</button>
              </div>
              <div data-phoebe-exports style="display:flex;gap:6px;flex-wrap:wrap;">
                <button type="button" id="phoebe-export-lc-rv-csv" class="btn-secondary" data-cursor="pointer" style="min-height:24px;font-size:0.72rem;padding:4px 8px;">Export LC/RV CSV</button>
                <button type="button" id="phoebe-export-roche-csv" class="btn-secondary" data-cursor="pointer" style="min-height:24px;font-size:0.72rem;padding:4px 8px;">Export Roche CSV</button>
                <button type="button" id="phoebe-export-json" class="btn-secondary" data-cursor="pointer" style="min-height:24px;font-size:0.72rem;padding:4px 8px;">Export JSON</button>
              </div>
            </div>

            <div id="phoebe-status-line" aria-live="polite" style="font-size:0.78rem;min-height:18px;opacity:0.82;"></div>

            <div id="phoebe-panel-lc_rv" role="tabpanel" aria-labelledby="phoebe-tab-lc_rv">
              <canvas role="img" id="phoebe-lc-rv-canvas" width="760" height="460" data-cursor="crosshair" aria-label="Phase-folded eclipsing binary light curve and radial velocity curves" style="width:100%;height:auto;border-radius:10px;background:#0b1120;border:1px solid rgba(148,163,184,0.2);"></canvas>
            </div>

            <div id="phoebe-panel-roche" role="tabpanel" aria-labelledby="phoebe-tab-roche" hidden>
              <canvas role="img" id="phoebe-roche-canvas" width="760" height="420" data-cursor="crosshair" aria-label="Equatorial Roche-potential binary cross-section" style="width:100%;height:auto;border-radius:10px;background:#0b1120;border:1px solid rgba(148,163,184,0.2);"></canvas>
            </div>

            <div id="phoebe-panel-script" role="tabpanel" aria-labelledby="phoebe-tab-script" hidden>
              <div style="display:flex;gap:8px;margin-bottom:8px;">
                <button type="button" id="phoebe-copy-script" class="btn-secondary" data-cursor="pointer">Copy Script</button>
                <button type="button" id="phoebe-download-script" class="btn-secondary" data-cursor="pointer">Download run_phoebe.py</button>
              </div>
              <pre id="phoebe-script-pre" style="margin:0;padding:12px;max-height:380px;overflow:auto;background:var(--bg-elevated, var(--bg-subtle));color:var(--text-primary);border:1px solid var(--border-hairline);border-radius:8px;font-size:0.78rem;line-height:1.45;"></pre>
            </div>

            <div id="phoebe-panel-bibtex" role="tabpanel" aria-labelledby="phoebe-tab-bibtex" hidden>
              <div style="display:flex;gap:8px;margin-bottom:8px;">
                <button type="button" id="phoebe-copy-bibtex" class="btn-secondary" data-cursor="pointer">Copy BibTeX</button>
              </div>
              <pre id="phoebe-bibtex-pre" style="margin:0;padding:12px;max-height:380px;overflow:auto;background:var(--bg-elevated, var(--bg-subtle));color:var(--text-primary);border:1px solid var(--border-hairline);border-radius:8px;font-size:0.78rem;line-height:1.45;"></pre>
            </div>

            <div id="phoebe-panel-lab" role="tabpanel" aria-labelledby="phoebe-tab-lab" hidden></div>
          </section>
        </div>
      </div>
    `;

    document.body.appendChild(overlay);
    this.overlay = overlay;
    this.bindEvents();
  }

  private bindEvents(): void {
    if (!this.overlay) return;

    this.overlay.addEventListener('click', (e) => {
      if (e.target === this.overlay) {
        this.close();
      }
    });

    this.overlay.querySelector('#phoebe-close-btn')?.addEventListener('click', () => {
      this.close();
    });

    this.overlay.querySelector('#phoebe-install-env-btn')?.addEventListener('click', () => {
      void this.installManagedEnv();
    });

    this.overlay.querySelector('#phoebe-popout-btn')?.addEventListener('click', () => {
      const url = new URL(window.location.href);
      url.searchParams.set('toolkit', 'phoebe');
      url.searchParams.set('preset', this.activePreset);
      url.searchParams.set('phoebe_cfg', serializePhoebePopoutConfig(this.config));
      openPopoutWindow(url.toString());
    });

    // Presets
    this.overlay.querySelectorAll<HTMLButtonElement>('.phoebe-preset-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const pid = resolvePhoebePresetId(btn.dataset.preset);
        if (!pid) return;
        const prevObsLc = this.config.observed_lc;
        const prevObsRv = this.config.observed_rv;
        const prevObsName = this.config.observed_dataset_name;
        const prevEngine = this.config.engine_mode ?? 'auto';
        this.activePreset = pid;
        this.config = {
          ...PHOEBE_PRESETS[pid].config,
          engine_mode: prevEngine,
          observed_lc: prevObsLc,
          observed_rv: prevObsRv,
          observed_dataset_name: prevObsName,
        };
        this.syncControlsFromConfig();
        void this.runModel();
      });
    });

    // Tabs
    this.overlay.querySelectorAll<HTMLButtonElement>('[role="tab"]').forEach((tabBtn) => {
      tabBtn.addEventListener('click', () => {
        const tab = tabBtn.dataset.tab as PhoebeTabId | undefined;
        if (!tab) return;
        this.selectTab(tab);
      });
    });

    // Select & checkbox controls
    this.overlay.querySelector<HTMLSelectElement>('#phoebe-engine-mode')?.addEventListener('change', (e) => {
      this.config.engine_mode = (e.target as HTMLSelectElement).value as PhoebeEngineMode;
      void this.runModel();
    });
    this.overlay.querySelector<HTMLSelectElement>('#phoebe-morphology')?.addEventListener('change', (e) => {
      const morph = (e.target as HTMLSelectElement).value as PhoebeMorphology;
      this.config.morphology = morph;
      if (morph === 'contact') {
        this.config.eccentricity = 0.0;
        if (this.config.fillout_factor <= 0) {
          this.config.fillout_factor = 0.25;
        }
      }
      this.config.preset = null;
      this.syncControlsFromConfig();
      void this.runModel();
    });
    this.overlay.querySelector<HTMLSelectElement>('#phoebe-passband')?.addEventListener('change', (e) => {
      this.config.passband = (e.target as HTMLSelectElement).value as PhoebePassband;
      this.config.preset = null;
      void this.runModel();
    });

    const checkboxes: Array<[string, 'include_ellipsoidal' | 'include_reflection' | 'include_beaming']> = [
      ['#phoebe-ellipsoidal', 'include_ellipsoidal'],
      ['#phoebe-reflection', 'include_reflection'],
      ['#phoebe-beaming', 'include_beaming'],
    ];
    for (const [sel, key] of checkboxes) {
      this.overlay.querySelector<HTMLInputElement>(sel)?.addEventListener('change', (e) => {
        this.config[key] = (e.target as HTMLInputElement).checked;
        this.config.preset = null;
        void this.runModel();
      });
    }

    // Debounced range sliders
    const sliders: Array<{
      id: string;
      valId: string;
      key: keyof PhoebeRunConfig;
      digits: number;
    }> = [
      { id: '#phoebe-period', valId: '#phoebe-period-val', key: 'period_days', digits: 2 },
      { id: '#phoebe-m1', valId: '#phoebe-m1-val', key: 'm1_msun', digits: 2 },
      { id: '#phoebe-q', valId: '#phoebe-q-val', key: 'mass_ratio_q', digits: 2 },
      { id: '#phoebe-r1', valId: '#phoebe-r1-val', key: 'r1_rsun', digits: 2 },
      { id: '#phoebe-r2', valId: '#phoebe-r2-val', key: 'r2_rsun', digits: 2 },
      { id: '#phoebe-fillout', valId: '#phoebe-fillout-val', key: 'fillout_factor', digits: 2 },
      { id: '#phoebe-t1', valId: '#phoebe-t1-val', key: 'teff1_k', digits: 0 },
      { id: '#phoebe-t2', valId: '#phoebe-t2-val', key: 'teff2_k', digits: 0 },
      { id: '#phoebe-incl', valId: '#phoebe-incl-val', key: 'inclination_deg', digits: 1 },
      { id: '#phoebe-ecc', valId: '#phoebe-ecc-val', key: 'eccentricity', digits: 2 },
      { id: '#phoebe-omega', valId: '#phoebe-omega-val', key: 'omega_deg', digits: 0 },
      { id: '#phoebe-l3', valId: '#phoebe-l3-val', key: 'third_light', digits: 2 },
    ];

    for (const s of sliders) {
      const input = this.overlay.querySelector<HTMLInputElement>(s.id);
      const valEl = this.overlay.querySelector<HTMLElement>(s.valId);
      input?.addEventListener('input', () => {
        const num = Number(input.value);
        if (!Number.isFinite(num)) return;
        (this.config as unknown as Record<string, unknown>)[s.key] = num;
        this.config.preset = null;
        if (valEl) valEl.textContent = num.toFixed(s.digits);
        this.scheduleRunModel(140);
      });
    }

    // Observed LC/RV upload & paste handlers
    this.overlay.querySelector<HTMLInputElement>('#phoebe-obs-file')?.addEventListener('change', (e) => {
      const input = e.target as HTMLInputElement;
      const file = input.files?.[0];
      if (!file) return;
      void file.text().then((content) => this.uploadObservedTable(file.name, content));
    });

    this.overlay.querySelector('#phoebe-obs-apply-btn')?.addEventListener('click', () => {
      const ta = this.overlay?.querySelector<HTMLTextAreaElement>('#phoebe-obs-paste');
      const content = ta?.value?.trim() ?? '';
      if (!content) return;
      void this.uploadObservedTable('pasted_observations.csv', content);
    });

    this.overlay.querySelector('#phoebe-obs-clear-btn')?.addEventListener('click', () => {
      this.config.observed_lc = null;
      this.config.observed_rv = null;
      this.config.observed_dataset_name = null;
      const fileEl = this.overlay?.querySelector<HTMLInputElement>('#phoebe-obs-file');
      if (fileEl) fileEl.value = '';
      const pasteEl = this.overlay?.querySelector<HTMLTextAreaElement>('#phoebe-obs-paste');
      if (pasteEl) pasteEl.value = '';
      const sumEl = this.overlay?.querySelector<HTMLElement>('#phoebe-obs-summary');
      if (sumEl) sumEl.textContent = 'No observed dataset loaded (mock noise only).';
      void this.runModel();
    });

    // Export buttons
    this.overlay.querySelector('#phoebe-export-lc-rv-csv')?.addEventListener('click', () => {
      if (!this.lastResult) return;
      const csv = buildPhoebeLcRvCsv(this.lastResult);
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
      triggerBlobDownload(blob, `${this.lastResult.config.target_name}_lc_rv.csv`);
    });

    this.overlay.querySelector('#phoebe-export-roche-csv')?.addEventListener('click', () => {
      if (!this.lastResult) return;
      const csv = buildPhoebeRocheCsv(this.lastResult);
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
      triggerBlobDownload(blob, `${this.lastResult.config.target_name}_roche.csv`);
    });

    this.overlay.querySelector('#phoebe-export-json')?.addEventListener('click', () => {
      if (!this.lastResult) return;
      const blob = new Blob([JSON.stringify(this.lastResult, null, 2)], {
        type: 'application/json;charset=utf-8',
      });
      triggerBlobDownload(blob, `${this.lastResult.config.target_name}_phoebe.json`);
    });

    this.overlay.querySelector('#phoebe-copy-script')?.addEventListener('click', () => {
      if (!this.lastResult) return;
      const write = navigator.clipboard?.writeText(this.lastResult.run_phoebe_py);
      if (write) {
        void write
          .then(() => {
            this.callbacks.onNotify?.('Copied run_phoebe.py to clipboard');
          })
          .catch(() => {
            this.callbacks.onNotify?.('Clipboard permission denied', 'Copy manually from the script pane');
          });
      } else {
        this.callbacks.onNotify?.('Clipboard unavailable', 'Copy manually from the script pane');
      }
    });

    this.overlay.querySelector('#phoebe-download-script')?.addEventListener('click', () => {
      if (!this.lastResult) return;
      const blob = new Blob([this.lastResult.run_phoebe_py], { type: 'text/x-python' });
      triggerBlobDownload(blob, 'run_phoebe.py');
    });

    this.overlay.querySelector('#phoebe-copy-bibtex')?.addEventListener('click', () => {
      if (!this.lastResult) return;
      const write = navigator.clipboard?.writeText(this.lastResult.bibtex);
      if (write) {
        void write
          .then(() => {
            this.callbacks.onNotify?.('Copied PHOEBE BibTeX citations');
          })
          .catch(() => {
            this.callbacks.onNotify?.('Clipboard permission denied', 'Copy manually from the BibTeX pane');
          });
      } else {
        this.callbacks.onNotify?.('Clipboard unavailable', 'Copy manually from the BibTeX pane');
      }
    });
  }

  private ensureLabViewMounted(): void {
    const host = this.overlay?.querySelector<HTMLElement>('#phoebe-panel-lab');
    if (!host) return;
    if (!this.labView) {
      this.labView = new LabView('phoebe', {
        onNotify: this.callbacks.onNotify,
        onOpenBuiltin: () => this.selectTab('lc_rv'),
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

  private selectTab(tab: PhoebeTabId): void {
    this.activeTab = tab;
    if (!this.overlay) return;
    const isLab = tab === 'lab';
    const tabs: PhoebeTabId[] = ['lc_rv', 'roche', 'script', 'bibtex', 'lab'];
    const tabBtns: HTMLButtonElement[] = [];
    for (const t of tabs) {
      const btn = this.overlay.querySelector<HTMLButtonElement>(`#phoebe-tab-${t}`);
      const panel = this.overlay.querySelector<HTMLElement>(`#phoebe-panel-${t}`);
      if (btn) tabBtns.push(btn);
      if (panel) panel.hidden = t !== tab;
    }
    syncRovingTablistState(tabBtns, (b) => b.id === `phoebe-tab-${tab}`);
    this.overlay.querySelector('.phoebe-body')?.classList.toggle('phoebe-body-lab', isLab);
    const controls = this.overlay.querySelector<HTMLElement>('.phoebe-controls');
    if (controls) controls.hidden = isLab;
    const presetBar = this.overlay.querySelector<HTMLElement>('.phoebe-preset-bar');
    if (presetBar) {
      presetBar.hidden = isLab;
      presetBar.style.display = isLab ? 'none' : 'flex';
    }
    const kpiGrid = this.overlay.querySelector<HTMLElement>('#phoebe-kpi-grid');
    if (kpiGrid) {
      kpiGrid.hidden = isLab;
      kpiGrid.style.display = isLab ? 'none' : 'grid';
    }
    const exportsWrap = this.overlay.querySelector<HTMLElement>('[data-phoebe-exports]');
    if (exportsWrap) {
      exportsWrap.hidden = isLab;
      exportsWrap.style.display = isLab ? 'none' : 'flex';
    }
    const statusLine = this.overlay.querySelector<HTMLElement>('#phoebe-status-line');
    if (statusLine) statusLine.hidden = isLab;
    const badge = this.overlay.querySelector<HTMLElement>('#phoebe-bridge-badge');
    if (badge) badge.hidden = isLab;

    if (isLab) {
      this.ensureLabViewMounted();
      return;
    }
    if (this.lastResult) {
      if (tab === 'lc_rv') this.drawLightCurveAndRv(this.lastResult);
      if (tab === 'roche') this.drawRocheGeometry(this.lastResult);
    }
  }

  private syncControlsFromConfig(): void {
    if (!this.overlay) return;
    const setVal = (sel: string, val: string) => {
      const el = this.overlay?.querySelector<HTMLInputElement | HTMLSelectElement>(sel);
      if (el) el.value = val;
    };
    const setTxt = (sel: string, txt: string) => {
      const el = this.overlay?.querySelector<HTMLElement>(sel);
      if (el) el.textContent = txt;
    };

    const setDisabled = (sel: string, disabled: boolean) => {
      const el = this.overlay?.querySelector<HTMLInputElement | HTMLSelectElement>(sel);
      if (el) el.disabled = disabled;
    };

    setVal('#phoebe-engine-mode', this.config.engine_mode ?? 'auto');
    setVal('#phoebe-morphology', this.config.morphology);
    setVal('#phoebe-passband', this.config.passband);
    setVal('#phoebe-period', String(this.config.period_days));
    setTxt('#phoebe-period-val', this.config.period_days.toFixed(2));
    setVal('#phoebe-m1', String(this.config.m1_msun));
    setTxt('#phoebe-m1-val', this.config.m1_msun.toFixed(2));
    setVal('#phoebe-q', String(this.config.mass_ratio_q));
    setTxt('#phoebe-q-val', this.config.mass_ratio_q.toFixed(2));
    setVal('#phoebe-r1', String(this.config.r1_rsun));
    setTxt('#phoebe-r1-val', this.config.r1_rsun.toFixed(2));
    setVal('#phoebe-r2', String(this.config.r2_rsun));
    setTxt('#phoebe-r2-val', this.config.r2_rsun.toFixed(2));
    setVal('#phoebe-fillout', String(this.config.fillout_factor));
    setTxt('#phoebe-fillout-val', this.config.fillout_factor.toFixed(2));
    setVal('#phoebe-t1', String(this.config.teff1_k));
    setTxt('#phoebe-t1-val', this.config.teff1_k.toFixed(0));
    setVal('#phoebe-t2', String(this.config.teff2_k));
    setTxt('#phoebe-t2-val', this.config.teff2_k.toFixed(0));
    setVal('#phoebe-incl', String(this.config.inclination_deg));
    setTxt('#phoebe-incl-val', this.config.inclination_deg.toFixed(1));
    setVal('#phoebe-ecc', String(this.config.eccentricity));
    setTxt('#phoebe-ecc-val', this.config.eccentricity.toFixed(2));
    setVal('#phoebe-omega', String(this.config.omega_deg));
    setTxt('#phoebe-omega-val', this.config.omega_deg.toFixed(0));
    setVal('#phoebe-l3', String(this.config.third_light));
    setTxt('#phoebe-l3-val', this.config.third_light.toFixed(2));

    // Disable morphology-constrained controls so UI never desyncs from backend physics
    const isSemiDetached = this.config.morphology === 'semi_detached';
    const isContact = this.config.morphology === 'contact';
    setDisabled('#phoebe-r1', isContact);
    setDisabled('#phoebe-r2', isSemiDetached || isContact);
    setDisabled('#phoebe-fillout', !isContact);
    setDisabled('#phoebe-ecc', isContact);
    setDisabled('#phoebe-omega', isContact);

    const setChk = (sel: string, v: boolean) => {
      const el = this.overlay?.querySelector<HTMLInputElement>(sel);
      if (el) el.checked = v;
    };
    setChk('#phoebe-ellipsoidal', this.config.include_ellipsoidal);
    setChk('#phoebe-reflection', this.config.include_reflection);
    setChk('#phoebe-beaming', this.config.include_beaming);

    this.overlay.querySelectorAll<HTMLButtonElement>('.phoebe-preset-btn').forEach((btn) => {
      btn.setAttribute('aria-pressed', btn.dataset.preset === this.activePreset ? 'true' : 'false');
    });
  }

  private async fetchBridgeStatus(refresh = false): Promise<void> {
    this.bridgeAbortController?.abort();
    const controller = new AbortController();
    this.bridgeAbortController = controller;
    try {
      const qs = refresh ? '?refresh=true' : '';
      const resp = await fetch(`${API_BASE}/api/toolkits/phoebe/status${qs}`, {
        signal: controller.signal,
      });
      if (!resp.ok) return;
      const status = (await resp.json()) as PhoebeBridgeStatus;
      this.bridgeStatus = status;
      const badge = this.overlay?.querySelector<HTMLElement>('#phoebe-bridge-badge');
      const installBtn = this.overlay?.querySelector<HTMLButtonElement>('#phoebe-install-env-btn');
      if (badge) {
        if (status.phoebe_available) {
          const ver = status.phoebe_version ? ` ${status.phoebe_version}` : '';
          badge.textContent = `Upstream PHOEBE${ver} Ready`;
          badge.dataset.tooltip = status.message;
        } else {
          badge.textContent = 'Analytical Preview (Native Rust)';
          badge.dataset.tooltip =
            status.message || 'Upstream PHOEBE not installed; use Install PHOEBE (uv) for real upstream execution.';
        }
      }
      if (installBtn) {
        installBtn.hidden = status.phoebe_available;
      }
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') return;
    }
  }

  private async installManagedEnv(): Promise<void> {
    this.installAbortController?.abort();
    const controller = new AbortController();
    this.installAbortController = controller;
    const installBtn = this.overlay?.querySelector<HTMLButtonElement>('#phoebe-install-env-btn');
    const statusLine = this.overlay?.querySelector<HTMLElement>('#phoebe-status-line');
    if (installBtn) installBtn.disabled = true;
    try {
      const res = await triggerToolkitEnvInstall({
        envGroup: this.bridgeStatus?.env_group ?? 'dyn',
        apiBase: API_BASE,
        signal: controller.signal,
        onProgress: (msg) => {
          if (statusLine) statusLine.textContent = msg;
        },
      });
      if (res.cancelled || !this.isOpen) return;
      if (res.ok) {
        this.callbacks.onNotify?.(
          'Managed env ready',
          "Installed HaloSight 'dyn' environment with upstream PHOEBE",
        );
        await this.fetchBridgeStatus(true);
        void this.runModel();
      } else if (statusLine) {
        statusLine.textContent = `Install failed: ${res.error ?? "Could not install managed 'dyn' environment"}`;
      }
    } finally {
      if (installBtn) installBtn.disabled = false;
    }
  }

  private async uploadObservedTable(filename: string, content: string): Promise<void> {
    const sumEl = this.overlay?.querySelector<HTMLElement>('#phoebe-obs-summary');
    if (sumEl) sumEl.textContent = `Parsing ${filename}...`;
    try {
      const resp = await fetch(`${API_BASE}/api/toolkits/phoebe/upload`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          filename,
          content,
          period_days: this.config.period_days,
        }),
      });
      if (!resp.ok) {
        const errBody = await resp.json().catch(() => ({ error: resp.statusText }));
        if (sumEl) sumEl.textContent = `Upload error: ${errBody.error ?? resp.statusText}`;
        return;
      }
      const parsed = (await resp.json()) as ParsedObservedPhoebeData;
      this.config.observed_lc = parsed.observed_lc.length > 0 ? parsed.observed_lc : null;
      this.config.observed_rv = parsed.observed_rv.length > 0 ? parsed.observed_rv : null;
      this.config.observed_dataset_name = parsed.dataset_name;
      if (sumEl) {
        sumEl.textContent = `Loaded ${parsed.dataset_name}: ${parsed.observed_lc.length} LC pts, ${parsed.observed_rv.length} RV pts.`;
      }
      void this.runModel();
    } catch (err) {
      if (sumEl) {
        sumEl.textContent = `Upload failed: ${(err as Error)?.message ?? 'network error'}`;
      }
    }
  }

  private renderColdSkeletons(): void {
    if (!this.overlay || this.lastError) return;
    const kpiGrid = this.overlay.querySelector<HTMLElement>('#phoebe-kpi-grid');
    if (kpiGrid) {
      kpiGrid.innerHTML = `<div style="grid-column:1 / -1">${renderSkeletonCardStack({
        label: 'Synthesizing PHOEBE binary light curve and Roche metrics',
        cards: [
          { titleWidth: 44, lineWidths: [76, 54], compact: true },
          { titleWidth: 38, lineWidths: [70, 50], compact: true },
        ],
      })}</div>`;
    }
  }

  private clearColdSkeletonsOnError(): void {
    if (!this.overlay) return;
    const kpiGrid = this.overlay.querySelector<HTMLElement>('#phoebe-kpi-grid');
    if (kpiGrid && kpiGrid.querySelector('.cgs-skeleton-stack')) {
      kpiGrid.innerHTML = '';
    }
  }

  private clearResultsOnError(errorMessage: string): void {
    this.lastResult = null;
    this.lastError = errorMessage;
    this.clearColdSkeletonsOnError();
    if (!this.overlay) return;
    const kpiGrid = this.overlay.querySelector<HTMLElement>('#phoebe-kpi-grid');
    if (kpiGrid) {
      kpiGrid.innerHTML = `<div style="grid-column:1/-1;padding:8px 10px;border-radius:8px;background:rgba(239,68,68,0.12);border:1px solid rgba(239,68,68,0.35);font-size:0.8rem;">${escapeHtml(errorMessage)}</div>`;
    }
    const scriptPre = this.overlay.querySelector<HTMLElement>('#phoebe-script-pre');
    if (scriptPre) scriptPre.textContent = '';
    const bibtexPre = this.overlay.querySelector<HTMLElement>('#phoebe-bibtex-pre');
    if (bibtexPre) bibtexPre.textContent = '';

    for (const sel of ['#phoebe-lc-rv-canvas', '#phoebe-roche-canvas']) {
      const canvas = this.overlay.querySelector<HTMLCanvasElement>(sel);
      const setup = prepareHiDpiCanvas(canvas, { minSize: 16 });
      if (!setup) continue;
      const { ctx, w, h } = setup;
      ctx.clearRect(0, 0, w, h);
      ctx.fillStyle = '#0b1120';
      ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = '#fca5a5';
      ctx.font = `13px ${UI_SANS}`;
      ctx.fillText(errorMessage.slice(0, 120), 20, Math.max(36, h * 0.45));
    }
  }

  private async runModel(): Promise<void> {
    this.runAbortController?.abort();
    const controller = new AbortController();
    this.runAbortController = controller;
    const reqGen = ++this.runRequestGen;

    this.lastError = null;
    if (!this.lastResult) {
      this.renderColdSkeletons();
    }

    const statusLine = this.overlay?.querySelector<HTMLElement>('#phoebe-status-line');
    if (statusLine) statusLine.textContent = 'Synthesizing light curve, radial velocities, and Roche geometry...';

    try {
      const resp = await fetch(`${API_BASE}/api/toolkits/phoebe/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(this.config),
        signal: controller.signal,
      });
      if (reqGen !== this.runRequestGen) return;

      if (!resp.ok) {
        const errBody = await resp.json().catch(() => ({ error: resp.statusText }));
        const msg = `Error: ${errBody.error ?? resp.statusText}`;
        if (statusLine) statusLine.textContent = msg;
        this.clearResultsOnError(msg);
        return;
      }

      const data = (await resp.json()) as PhoebeRunResponse;
      if (reqGen !== this.runRequestGen) return;

      this.lastResult = data;
      // Sync backend-enforced config & Roche-clamped radii back into UI controls
      this.config.morphology = data.config.morphology;
      this.config.eccentricity = data.config.eccentricity;
      this.config.omega_deg = data.config.omega_deg;
      this.config.r1_rsun = data.roche.r1_eff_rsun;
      this.config.r2_rsun = data.roche.r2_eff_rsun;
      if (data.config.morphology === 'contact') {
        this.config.fillout_factor = data.roche.fillout_factor;
      }
      this.syncControlsFromConfig();

      const badge = this.overlay?.querySelector<HTMLElement>('#phoebe-bridge-badge');
      if (badge) {
        badge.textContent = data.engine_label || (
          data.engine_used === 'upstream_phoebe'
            ? `Upstream PHOEBE ${data.upstream_version ?? ''}`.trim()
            : 'Analytical Preview (Native Rust)'
        );
      }

      this.renderResults(data);
      if (statusLine) {
        const eclipseTag = data.derived.is_total_eclipse
          ? 'Total/Annular Eclipse'
          : data.derived.is_eclipsing
            ? 'Partial Eclipse'
            : 'Non-Eclipsing Ellipsoidal';
        const fallbackNote = data.fallback_reason ? `, Fallback: ${data.fallback_reason}` : '';
        statusLine.textContent = `${data.config.target_name}, ${eclipseTag}, Engine: ${data.engine_label}${fallbackNote}`;
      }
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') return;
      if (reqGen !== this.runRequestGen) return;
      const msg = `Solver request failed: ${(err as Error)?.message ?? 'network error'}`;
      if (statusLine) statusLine.textContent = msg;
      this.clearResultsOnError(msg);
    }
  }

  private renderResults(data: PhoebeRunResponse): void {
    if (!this.overlay) return;
    const d = data.derived;
    const kpiGrid = this.overlay.querySelector<HTMLElement>('#phoebe-kpi-grid');
    if (kpiGrid) {
      const kpis: Array<[string, string]> = [
        ['Semi-Major Axis a', `${formatFiniteKpi(d.semi_major_axis_rsun, 2)} R\u2609`],
        ['K\u2081 / K\u2082', `${formatFiniteKpi(d.k1_kms, 1)} / ${formatFiniteKpi(d.k2_kms, 1)} km/s`],
        ['Primary Depth', `${formatFiniteKpi(d.primary_eclipse_depth * 100, 1)}% (${formatFiniteKpi(d.primary_eclipse_mag, 2)} mag)`],
        ['Secondary Depth', `${formatFiniteKpi(d.secondary_eclipse_depth * 100, 1)}% (\u03c6=${formatFiniteKpi(d.secondary_eclipse_phase, 3)})`],
        ['Mass Function f(M\u2082)', `${formatFiniteKpi(d.mass_function_msun, 3)} M\u2609`],
        ['Ellipsoidal Amp', `${formatFiniteKpi(d.ellipsoidal_amp_ppm, 0)} ppm`],
      ];
      if (data.observed_comparison) {
        const cmp = data.observed_comparison;
        if (cmp.lc_reduced_chi2 !== null) {
          kpis.push(['Obs LC chi2_nu', `${formatFiniteKpi(cmp.lc_reduced_chi2, 2)} (n=${cmp.n_lc_points})`]);
        }
        if (cmp.rv_reduced_chi2 !== null) {
          kpis.push(['Obs RV chi2_nu', `${formatFiniteKpi(cmp.rv_reduced_chi2, 2)} (n=${cmp.n_rv_points})`]);
        }
        const sumEl = this.overlay.querySelector<HTMLElement>('#phoebe-obs-summary');
        if (sumEl) {
          const parts = [`Dataset ${cmp.dataset_name}:`];
          if (cmp.n_lc_points > 0) {
            parts.push(`LC n=${cmp.n_lc_points}, chi2_nu=${formatFiniteKpi(cmp.lc_reduced_chi2, 2)}`);
          }
          if (cmp.n_rv_points > 0) {
            parts.push(`RV n=${cmp.n_rv_points}, chi2_nu=${formatFiniteKpi(cmp.rv_reduced_chi2, 2)}`);
          }
          sumEl.textContent = parts.join(' ');
        }
      }
      kpiGrid.innerHTML = kpis
        .map(
          ([label, value]) => `
            <div style="padding:8px 10px;border-radius:8px;background:var(--bg-elevated, var(--bg-subtle));border:1px solid var(--border-hairline);">
              <div style="font-size:0.70rem;opacity:0.74;">${escapeHtml(label)}</div>
              <div style="font-size:0.88rem;font-weight:600;margin-top:2px;">${escapeHtml(value)}</div>
            </div>
          `,
        )
        .join('');
    }

    const scriptPre = this.overlay.querySelector<HTMLElement>('#phoebe-script-pre');
    if (scriptPre) scriptPre.textContent = data.run_phoebe_py;

    const bibtexPre = this.overlay.querySelector<HTMLElement>('#phoebe-bibtex-pre');
    if (bibtexPre) bibtexPre.textContent = data.bibtex;

    if (this.activeTab === 'lc_rv') {
      this.drawLightCurveAndRv(data);
    } else if (this.activeTab === 'roche') {
      this.drawRocheGeometry(data);
    }
  }

  private drawLightCurveAndRv(data: PhoebeRunResponse): void {
    const canvas = this.overlay?.querySelector<HTMLCanvasElement>('#phoebe-lc-rv-canvas');
    const setup = prepareHiDpiCanvas(canvas, { minSize: 16 });
    if (!setup) return;
    const { ctx, w, h } = setup;
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = '#0b1120';
    ctx.fillRect(0, 0, w, h);

    const padL = 62;
    const padR = 24;
    const topH = 210;
    const gap = 36;
    const botY = 26 + topH + gap;
    const botH = h - botY - 36;
    const plotW = w - padL - padR;

    const xOfPhase = (phase: number) => padL + ((phase + 0.5) / 1.0) * plotW;

    // --- Top Panel: Normalized Light Curve ---
    const obsLc = data.observed_comparison?.lc_residuals ?? [];
    const fluxes = [
      ...data.light_curve.map((p) => p.flux_norm),
      ...obsLc.map((p) => p.obs_flux),
    ];
    const fMin = Math.max(0, Math.min(...fluxes) - 0.05);
    const fMax = Math.max(...fluxes, 1.02) + 0.04;
    const yOfFlux = (f: number) => 26 + topH - ((f - fMin) / Math.max(fMax - fMin, 1e-4)) * topH;

    ctx.strokeStyle = 'rgba(148,163,184,0.22)';
    ctx.lineWidth = 1;
    ctx.strokeRect(padL, 26, plotW, topH);

    // Uploaded observed LC scatter with error bars, or all synthetic mock points
    if (obsLc.length > 0) {
      ctx.strokeStyle = 'rgba(251,191,36,0.55)';
      ctx.fillStyle = '#fbbf24';
      ctx.lineWidth = 1.1;
      for (let i = 0; i < obsLc.length; i += 1) {
        const pt = obsLc[i];
        const x = xOfPhase(pt.phase);
        const y = yOfFlux(pt.obs_flux);
        const yHi = yOfFlux(pt.obs_flux + pt.err);
        const yLo = yOfFlux(pt.obs_flux - pt.err);
        ctx.beginPath();
        ctx.moveTo(x, yHi);
        ctx.lineTo(x, yLo);
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(x, y, 2.4, 0, Math.PI * 2);
        ctx.fill();
      }
    } else {
      ctx.fillStyle = 'rgba(148,163,184,0.42)';
      for (let i = 0; i < data.light_curve.length; i += 1) {
        const pt = data.light_curve[i];
        ctx.beginPath();
        ctx.arc(xOfPhase(pt.phase), yOfFlux(pt.obs_flux), 1.8, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Eclipse-only dashed curve
    ctx.strokeStyle = 'rgba(250,204,21,0.55)';
    ctx.setLineDash([4, 4]);
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    data.light_curve.forEach((pt, idx) => {
      const x = xOfPhase(pt.phase);
      const y = yOfFlux(pt.flux_eclipse_only);
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();
    ctx.setLineDash([]);

    // Full PHOEBE light curve
    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    data.light_curve.forEach((pt, idx) => {
      const x = xOfPhase(pt.phase);
      const y = yOfFlux(pt.flux_norm);
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    ctx.fillStyle = '#e2e8f0';
    ctx.font = `12px ${UI_SANS}`;
    ctx.fillText('Normalized Flux (Full Model vs Eclipse-Only)', padL + 8, 18);
    ctx.fillStyle = '#94a3b8';
    ctx.font = `11px ${UI_MONO}`;
    ctx.fillText(fMax.toFixed(2), 14, 34);
    ctx.fillText(fMin.toFixed(2), 14, 26 + topH);

    // --- Bottom Panel: Radial Velocity Curves ---
    const obsRv = data.observed_comparison?.rv_residuals ?? [];
    const obsRvVals: number[] = [];
    for (const p of obsRv) {
      if (p.obs_rv1_kms !== null) obsRvVals.push(p.obs_rv1_kms);
      if (p.obs_rv2_kms !== null) obsRvVals.push(p.obs_rv2_kms);
    }
    const allRvs = [...data.rv_curve.flatMap((p) => [p.rv1_kms, p.rv2_kms]), ...obsRvVals];
    const rvMin = Math.min(...allRvs) - 15;
    const rvMax = Math.max(...allRvs) + 15;
    const yOfRv = (rv: number) => botY + botH - ((rv - rvMin) / Math.max(rvMax - rvMin, 1.0)) * botH;

    ctx.strokeStyle = 'rgba(148,163,184,0.22)';
    ctx.strokeRect(padL, botY, plotW, botH);

    // Systemic velocity line
    const yGamma = yOfRv(data.config.gamma_kms);
    ctx.strokeStyle = 'rgba(148,163,184,0.4)';
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(padL, yGamma);
    ctx.lineTo(padL + plotW, yGamma);
    ctx.stroke();
    ctx.setLineDash([]);

    // Primary RV curve
    ctx.strokeStyle = '#60a5fa';
    ctx.lineWidth = 2.0;
    ctx.beginPath();
    data.rv_curve.forEach((pt, idx) => {
      const x = xOfPhase(pt.phase);
      const y = yOfRv(pt.rv1_kms);
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    // Secondary RV curve
    ctx.strokeStyle = '#f97316';
    ctx.lineWidth = 2.0;
    ctx.beginPath();
    data.rv_curve.forEach((pt, idx) => {
      const x = xOfPhase(pt.phase);
      const y = yOfRv(pt.rv2_kms);
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    // Uploaded observed RV points
    if (obsRv.length > 0) {
      for (let i = 0; i < obsRv.length; i += 1) {
        const pt = obsRv[i];
        const x = xOfPhase(pt.phase);
        if (pt.obs_rv1_kms !== null) {
          ctx.fillStyle = '#93c5fd';
          ctx.beginPath();
          ctx.arc(x, yOfRv(pt.obs_rv1_kms), 2.8, 0, Math.PI * 2);
          ctx.fill();
        }
        if (pt.obs_rv2_kms !== null) {
          ctx.fillStyle = '#fdba74';
          ctx.beginPath();
          ctx.arc(x, yOfRv(pt.obs_rv2_kms), 2.8, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }

    ctx.fillStyle = '#e2e8f0';
    ctx.font = `12px ${UI_SANS}`;
    ctx.fillText('Radial Velocity (km/s): Primary (blue) and Secondary (orange)', padL + 8, botY - 8);
    ctx.fillStyle = '#94a3b8';
    ctx.font = `11px ${UI_MONO}`;
    ctx.fillText(`${rvMax.toFixed(0)}`, 14, botY + 10);
    ctx.fillText(`${rvMin.toFixed(0)}`, 14, botY + botH);

    // Phase axis ticks
    for (const ph of [-0.5, -0.25, 0.0, 0.25, 0.5]) {
      const x = xOfPhase(ph);
      ctx.fillText(ph.toFixed(2), x - 14, h - 14);
    }
    ctx.fillText('Orbital Phase', padL + plotW / 2 - 36, h - 2);
  }

  private drawRocheGeometry(data: PhoebeRunResponse): void {
    const canvas = this.overlay?.querySelector<HTMLCanvasElement>('#phoebe-roche-canvas');
    const setup = prepareHiDpiCanvas(canvas, { minSize: 16 });
    if (!setup) return;
    const { ctx, w, h } = setup;
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = '#0b1120';
    ctx.fillRect(0, 0, w, h);

    const roche = data.roche;
    const scale = Math.min(w / 2.9, h / 1.9);
    const cx = w * 0.42;
    const cy = h * 0.52;
    const px = (x: number) => cx + x * scale;
    const py = (y: number) => cy - y * scale;

    const drawLoop = (pts: RocheContourPoint[], stroke: string, fill?: string, dashed = false) => {
      if (pts.length < 2) return;
      ctx.save();
      ctx.beginPath();
      pts.forEach((p, idx) => {
        if (idx === 0) ctx.moveTo(px(p.x), py(p.y));
        else ctx.lineTo(px(p.x), py(p.y));
      });
      ctx.closePath();
      if (fill) {
        ctx.fillStyle = fill;
        ctx.fill();
      }
      if (dashed) ctx.setLineDash([4, 4]);
      ctx.strokeStyle = stroke;
      ctx.lineWidth = dashed ? 1.3 : 2.0;
      ctx.stroke();
      ctx.restore();
    };

    // Critical L1 Roche lobes
    drawLoop(roche.lobe1_contour, 'rgba(148,163,184,0.5)', undefined, true);
    drawLoop(roche.lobe2_contour, 'rgba(148,163,184,0.5)', undefined, true);

    // Primary and secondary stellar equipotentials
    drawLoop(roche.primary_contour, '#60a5fa', 'rgba(96,165,250,0.32)', false);
    drawLoop(roche.secondary_contour, '#f97316', 'rgba(249,115,22,0.32)', false);

    // Lagrange points L1 and L2
    ctx.fillStyle = '#facc15';
    ctx.beginPath();
    ctx.arc(px(roche.x_l1), py(0), 4, 0, Math.PI * 2);
    ctx.fill();
    ctx.font = `11px ${UI_MONO}`;
    ctx.fillText(`L1 (${roche.x_l1.toFixed(3)}a)`, px(roche.x_l1) - 24, py(0) - 10);

    ctx.fillStyle = '#e2e8f0';
    ctx.font = `12px ${UI_SANS}`;
    ctx.fillText(
      `Equatorial Roche Cross-Section (${roche.morphology}), R1/RL1=${roche.r1_over_rl1.toFixed(2)}, R2/RL2=${roche.r2_over_rl2.toFixed(2)}`,
      18,
      24,
    );
  }
}
