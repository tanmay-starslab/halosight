import { triggerBlobDownload } from '../lib/exportUtils';
import { API_BASE } from '../api/client';
import { copyTextToClipboard } from '../lib/kinematics';
import { store } from '../state/store';
import { drawMathText, escapeHtml } from '../utils/mathFormat';
import { prepareHiDpiCanvas } from '../utils/canvasHiDpi';
import { uisfx } from '../utils/uisfx';
import { UI_SANS, UI_MONO } from '../utils/typography';

import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { consumeEscapeEvent } from '../lib/modalOverlayGuard';
import { bindRovingTablist, syncRovingTablistState } from '../lib/rovingTablist';
import { LabView } from './LabView';
import { setDetectedOnlyBadge } from '../lib/engineLabel';
import { renderSkeletonCardStack, renderSkeletonLines } from '../lib/skeletonMarkup';
import { triggerToolkitEnvInstall } from '../lib/toolkitRealTools';
import { openPopoutWindow } from '../lib/popoutWindow';
export type MesaWindScheme = 'reimers' | 'blocker' | 'dutch' | 'none';
export type MesaPresetId =
  | 'solar_1msun'
  | 'intermediate_5msun'
  | 'massive_15msun'
  | 'massive_40msun_wr'
  | 'metal_poor_pop2';
export type MesaTabId = 'hr' | 'kippenhahn' | 'core' | 'export' | 'lab';

export interface MesaTrackPoint {
  model_number: number;
  age_yr: number;
  log_age_yr: number;
  phase: string;
  mass_msun: number;
  he_core_mass_msun: number;
  co_core_mass_msun: number;
  log_l_lsun: number;
  log_teff_k: number;
  log_r_rsun: number;
  log_g_cgs: number;
  log_tc_k: number;
  log_rhoc_cgs: number;
  center_h1: number;
  center_he4: number;
  center_c12: number;
  log_mdot_msun_yr: number;
  conv_core_top_msun: number;
  overshoot_top_msun: number;
  conv_env_bot_msun: number;
  h_burn_bot_msun: number;
  h_burn_top_msun: number;
  he_burn_bot_msun: number;
  he_burn_top_msun: number;
  log_eps_nuc_max: number;
}

export interface MesaPhaseMarker {
  id: string;
  label: string;
  step_index: number;
  age_yr: number;
  mass_msun: number;
  log_l_lsun: number;
  log_teff_k: number;
  log_tc_k: number;
  log_rhoc_cgs: number;
}

export interface MesaSummary {
  zams_log_l: number;
  zams_log_teff: number;
  zams_radius_rsun: number;
  ms_lifetime_myr: number;
  total_lifetime_myr: number;
  peak_log_l: number;
  max_radius_rsun: number;
  final_mass_msun: number;
  total_mass_lost_msun: number;
  max_conv_core_frac: number;
  max_log_tc_k: number;
  max_log_rhoc_cgs: number;
  remnant_type: string;
  spectral_type_zams: string;
  feh_dex: number;
}

export interface MesaRunConfig {
  preset?: string | null;
  initial_mass_msun: number;
  metallicity_z: number;
  overshoot_f_ov: number;
  wind_scheme: MesaWindScheme;
  wind_eta: number;
  mixing_length_alpha: number;
  n_steps: number;
  project_name: string;
}

export interface MesaRunResponse {
  toolkit_id: string;
  engine_mode: string;
  engine_label?: string;
  config: MesaRunConfig & { feh_dex: number; initial_y: number; initial_x: number };
  summary: MesaSummary;
  track: MesaTrackPoint[];
  markers: MesaPhaseMarker[];
  inlist_project: string;
  run_mesa_sh: string;
  bibtex: string;
}

export interface MesaHrdTarget {
  label: string;
  log_teff_k: number;
  log_l_lsun: number;
  log_g_cgs?: number | null;
  age_yr?: number | null;
}

export interface MesaUploadResponse {
  kind: 'mesa_history' | 'hrd_targets' | string;
  engine_mode: string;
  engine_label: string;
  upstream_version: string | null;
  filename: string;
  columns: string[];
  track: MesaTrackPoint[];
  markers: MesaPhaseMarker[];
  summary: MesaSummary | null;
  targets: MesaHrdTarget[];
}

export interface MesaBridgeStatus {
  toolkit_id: string;
  native_engine: string;
  native_available: boolean;
  mesa_dir_configured: boolean;
  mesa_version: string | null;
  python_available: boolean;
  py_mesa_reader_available: boolean;
  py_mesa_reader_version: string | null;
  external_bridge_ready: boolean;
  active_mode: string;
  install_hint: string;
  env_group?: string | null;
}

export interface MesaToolkitModalOptions {
  onNotify?: (message: string, sub?: string) => void;
  onClose?: () => void;
}


export const MESA_PRESETS: Record<MesaPresetId, Omit<MesaRunConfig, 'preset'> & { label: string }> = {
  solar_1msun: {
    label: 'Solar 1 M\u2609',
    initial_mass_msun: 1.0,
    metallicity_z: 0.0142,
    overshoot_f_ov: 0.016,
    wind_scheme: 'reimers',
    wind_eta: 0.5,
    mixing_length_alpha: 1.82,
    n_steps: 140,
    project_name: 'solar_1msun_mesa',
  },
  intermediate_5msun: {
    label: 'Intermediate 5 M\u2609',
    initial_mass_msun: 5.0,
    metallicity_z: 0.0142,
    overshoot_f_ov: 0.016,
    wind_scheme: 'blocker',
    wind_eta: 0.2,
    mixing_length_alpha: 1.82,
    n_steps: 140,
    project_name: 'intermediate_5msun_mesa',
  },
  massive_15msun: {
    label: 'Massive 15 M\u2609 RSG',
    initial_mass_msun: 15.0,
    metallicity_z: 0.0142,
    overshoot_f_ov: 0.018,
    wind_scheme: 'dutch',
    wind_eta: 0.8,
    mixing_length_alpha: 1.82,
    n_steps: 140,
    project_name: 'massive_15msun_rsg',
  },
  massive_40msun_wr: {
    label: 'Massive 40 M\u2609 WR',
    initial_mass_msun: 40.0,
    metallicity_z: 0.0142,
    overshoot_f_ov: 0.02,
    wind_scheme: 'dutch',
    wind_eta: 1.0,
    mixing_length_alpha: 1.82,
    n_steps: 140,
    project_name: 'massive_40msun_wr',
  },
  metal_poor_pop2: {
    label: 'Pop II 0.85 M\u2609',
    initial_mass_msun: 0.85,
    metallicity_z: 0.0003,
    overshoot_f_ov: 0.01,
    wind_scheme: 'reimers',
    wind_eta: 0.5,
    mixing_length_alpha: 1.82,
    n_steps: 140,
    project_name: 'metal_poor_pop2_mesa',
  },
};

export function formatMesaFinite(val: number | null | undefined, digits = 2, suffix = ''): string {
  if (typeof val !== 'number' || !Number.isFinite(val)) return 'N/A';
  return `${val.toFixed(digits)}${suffix}`;
}

export function formatMesaLifetime(myr: number | null | undefined): string {
  if (typeof myr !== 'number' || !Number.isFinite(myr) || myr < 0) return 'N/A';
  if (myr >= 1000) return `${(myr / 1000).toFixed(2)} Gyr`;
  return `${myr.toFixed(1)} Myr`;
}

const MESA_WIND_SCHEMES: ReadonlySet<string> = new Set(['reimers', 'blocker', 'dutch', 'none']);
const MESA_TABS: ReadonlySet<string> = new Set(['hr', 'kippenhahn', 'core', 'export', 'lab']);
const DEFAULT_MESA_STEPS = 140;

export const MESA_TRACK_CSV_COLUMNS = [
  'model_number',
  'age_yr',
  'log_age_yr',
  'phase',
  'mass_msun',
  'he_core_mass_msun',
  'co_core_mass_msun',
  'log_l_lsun',
  'log_teff_k',
  'log_r_rsun',
  'log_g_cgs',
  'log_tc_k',
  'log_rhoc_cgs',
  'center_h1',
  'center_he4',
  'center_c12',
  'log_mdot_msun_yr',
  'conv_core_top_msun',
  'overshoot_top_msun',
  'conv_env_bot_msun',
  'h_burn_bot_msun',
  'h_burn_top_msun',
  'he_burn_bot_msun',
  'he_burn_top_msun',
  'log_eps_nuc_max',
] as const;

export function buildMesaTrackCsv(result: MesaRunResponse): string {
  const header = MESA_TRACK_CSV_COLUMNS.join(',');
  const rows = result.track.map((pt) =>
    [
      pt.model_number,
      pt.age_yr,
      pt.log_age_yr,
      pt.phase,
      pt.mass_msun,
      pt.he_core_mass_msun,
      pt.co_core_mass_msun,
      pt.log_l_lsun,
      pt.log_teff_k,
      pt.log_r_rsun,
      pt.log_g_cgs,
      pt.log_tc_k,
      pt.log_rhoc_cgs,
      pt.center_h1,
      pt.center_he4,
      pt.center_c12,
      pt.log_mdot_msun_yr,
      pt.conv_core_top_msun,
      pt.overshoot_top_msun,
      pt.conv_env_bot_msun,
      pt.h_burn_bot_msun,
      pt.h_burn_top_msun,
      pt.he_burn_bot_msun,
      pt.he_burn_top_msun,
      pt.log_eps_nuc_max,
    ].join(','),
  );
  return `${header}\n${rows.join('\n')}\n`;
}

export function buildMesaResultJson(
  result: MesaRunResponse,
  uploadedTargets: MesaHrdTarget[] = [],
): string {
  return JSON.stringify(
    {
      toolkit_id: result.toolkit_id,
      engine_mode: result.engine_mode,
      engine_label: result.engine_label ?? 'Analytical Preview',
      config: result.config,
      summary: result.summary,
      markers: result.markers,
      track: result.track,
      observed_hrd_targets: uploadedTargets,
    },
    null,
    2,
  );
}

export function buildMesaPopoutUrl(
  baseHref: string,
  config: MesaRunConfig,
  activeTab: MesaTabId = 'hr',
): string {
  const url = new URL(baseHref);
  url.searchParams.delete('toolkit');
  url.searchParams.set('lab', 'mesa');
  url.searchParams.set('popout', '1');
  for (const key of ['preset', 'mass', 'z', 'fov', 'wind', 'eta', 'alpha', 'steps', 'project', 'tab']) {
    url.searchParams.delete(key);
  }
  if (config.preset && config.preset in MESA_PRESETS) {
    url.searchParams.set('preset', config.preset);
    const basePreset = MESA_PRESETS[config.preset as MesaPresetId];
    if (config.project_name && config.project_name !== basePreset.project_name) {
      url.searchParams.set('project', config.project_name);
    }
    if (Number.isFinite(config.n_steps) && config.n_steps !== basePreset.n_steps) {
      url.searchParams.set('steps', String(Math.round(config.n_steps)));
    }
  } else {
    url.searchParams.set('mass', String(config.initial_mass_msun));
    url.searchParams.set('z', String(config.metallicity_z));
    url.searchParams.set('fov', String(config.overshoot_f_ov));
    url.searchParams.set('wind', config.wind_scheme);
    url.searchParams.set('eta', String(config.wind_eta));
    url.searchParams.set('alpha', String(config.mixing_length_alpha));
    if (Number.isFinite(config.n_steps) && config.n_steps !== DEFAULT_MESA_STEPS) {
      url.searchParams.set('steps', String(Math.round(config.n_steps)));
    }
    if (config.project_name) {
      url.searchParams.set('project', config.project_name);
    }
  }
  if (activeTab !== 'hr') {
    url.searchParams.set('tab', activeTab);
  }
  return url.toString();
}

export function parseMesaUrlConfig(search: string): (Partial<MesaRunConfig> & { tab?: MesaTabId }) | null {
  const params = new URLSearchParams(search);
  const out: Partial<MesaRunConfig> & { tab?: MesaTabId } = {};
  let hasAny = false;
  let hasCustomOverride = false;

  const rawPreset = params.get('preset')?.trim() ?? '';
  if (rawPreset && rawPreset in MESA_PRESETS) {
    out.preset = rawPreset;
    hasAny = true;
  }

  const readFinite = (key: string, min: number, max: number): number | null => {
    const raw = params.get(key);
    if (raw === null || raw.trim() === '') return null;
    const v = Number.parseFloat(raw);
    if (!Number.isFinite(v)) return null;
    return Math.min(max, Math.max(min, v));
  };

  const mass = readFinite('mass', 0.5, 60.0);
  if (mass !== null) {
    out.initial_mass_msun = mass;
    hasAny = true;
    hasCustomOverride = true;
  }
  const z = readFinite('z', 0.0001, 0.04);
  if (z !== null) {
    out.metallicity_z = z;
    hasAny = true;
    hasCustomOverride = true;
  }
  const fov = readFinite('fov', 0.0, 0.05);
  if (fov !== null) {
    out.overshoot_f_ov = fov;
    hasAny = true;
    hasCustomOverride = true;
  }
  const rawWind = params.get('wind')?.trim().toLowerCase() ?? '';
  if (rawWind && MESA_WIND_SCHEMES.has(rawWind)) {
    out.wind_scheme = rawWind as MesaWindScheme;
    hasAny = true;
    hasCustomOverride = true;
  }
  const eta = readFinite('eta', 0.0, 3.0);
  if (eta !== null) {
    out.wind_eta = eta;
    hasAny = true;
    hasCustomOverride = true;
  }
  const alpha = readFinite('alpha', 1.0, 2.5);
  if (alpha !== null) {
    out.mixing_length_alpha = alpha;
    hasAny = true;
    hasCustomOverride = true;
  }
  const steps = readFinite('steps', 48, 240);
  if (steps !== null) {
    out.n_steps = Math.round(steps);
    hasAny = true;
  }
  const project = params.get('project')?.trim() ?? '';
  if (project) {
    out.project_name = project.slice(0, 48);
    hasAny = true;
  }
  const rawTab = params.get('tab')?.trim().toLowerCase() ?? '';
  if (rawTab && MESA_TABS.has(rawTab)) {
    out.tab = rawTab as MesaTabId;
    hasAny = true;
  }

  if (!hasAny) return null;
  if (hasCustomOverride) {
    out.preset = null;
  }
  return out;
}

export class MesaToolkitModal {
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
  private readonly opts: MesaToolkitModalOptions;
  private domInitialized = false;
  private openState = false;
  private popoutMode = false;
  private activeTab: MesaTabId = 'hr';
  private labView: LabView | null = null;
  private errorMsg: string | null = null;
  private result: MesaRunResponse | null = null;
  private bridgeStatus: MesaBridgeStatus | null = null;
  private bridgeProbed = false;
  private uploadedHistory: MesaUploadResponse | null = null;
  private uploadedTargets: MesaHrdTarget[] = [];
  private inspectingUpload = false;
  private unsubTheme: (() => void) | null = null;
  private runTimer: number | null = null;
  private runAbortController: AbortController | null = null;
  private statusAbortController: AbortController | null = null;
  private uploadAbortController: AbortController | null = null;
  private installAbortController: AbortController | null = null;
  private runRequestGen = 0;
  private resizeObserver: ResizeObserver | null = null;

  private config: MesaRunConfig = {
    preset: 'solar_1msun',
    ...MESA_PRESETS.solar_1msun,
  };

  private hrCanvas: HTMLCanvasElement | null = null;
  private kippCanvas: HTMLCanvasElement | null = null;
  private coreCanvas: HTMLCanvasElement | null = null;
  private kpiStripEl: HTMLElement | null = null;
  private markersTableEl: HTMLElement | null = null;
  private inlistPreEl: HTMLElement | null = null;
  private scriptPreEl: HTMLElement | null = null;
  private bibtexPreEl: HTMLElement | null = null;
  private statusEl: HTMLElement | null = null;
  private bridgeBadgeEl: HTMLElement | null = null;
  private installEnvBtn: HTMLButtonElement | null = null;
  private uploadSummaryEl: HTMLElement | null = null;
  private uploadClearBtn: HTMLButtonElement | null = null;
  private uploadInspectBtn: HTMLButtonElement | null = null;
  private previouslyFocused: HTMLElement | null = null;
  private readonly handleKeyDown = (e: KeyboardEvent): void => {
    if (!e.defaultPrevented && this.openState && e.key === 'Escape' && !this.popoutMode) {
      consumeEscapeEvent(e);
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      this.close();
    }
  };

  constructor(opts: MesaToolkitModalOptions = {}) {
    this.opts = opts;
    this.el = document.createElement('div');
    this.el.className = 'modal-overlay mesa-modal-overlay';
    this.el.hidden = true;
    this.el.setAttribute('role', 'dialog');
    this.el.setAttribute('aria-modal', 'true');
    this.el.setAttribute('aria-hidden', 'true');
    this.el.setAttribute('aria-label', 'MESA 1D Stellar Evolution and Kippenhahn');
    document.body.appendChild(this.el);
  }

  public isOpen(): boolean {
    return this.openState;
  }

  public open(options?: { popout?: boolean; presetId?: string | null; preset?: string | null }): void {
    (this.focusTrap ??= new ModalFocusTrap(this.el)).activate();
    this.popoutMode = Boolean(options?.popout);
    const urlConfig =
      typeof window !== 'undefined' ? parseMesaUrlConfig(window.location.search) : null;
    const requestedPreset = options?.presetId ?? options?.preset ?? (urlConfig?.preset ?? null);
    let configChanged = false;
    if (requestedPreset && requestedPreset in MESA_PRESETS) {
      this.applyPreset(requestedPreset as MesaPresetId, false);
      configChanged = true;
    }
    if (urlConfig) {
      if (urlConfig.initial_mass_msun !== undefined) {
        this.config.initial_mass_msun = urlConfig.initial_mass_msun;
        configChanged = true;
      }
      if (urlConfig.metallicity_z !== undefined) {
        this.config.metallicity_z = urlConfig.metallicity_z;
        configChanged = true;
      }
      if (urlConfig.overshoot_f_ov !== undefined) {
        this.config.overshoot_f_ov = urlConfig.overshoot_f_ov;
        configChanged = true;
      }
      if (urlConfig.wind_scheme !== undefined) {
        this.config.wind_scheme = urlConfig.wind_scheme;
        configChanged = true;
      }
      if (urlConfig.wind_eta !== undefined) {
        this.config.wind_eta = urlConfig.wind_eta;
        configChanged = true;
      }
      if (urlConfig.mixing_length_alpha !== undefined) {
        this.config.mixing_length_alpha = urlConfig.mixing_length_alpha;
        configChanged = true;
      }
      if (urlConfig.n_steps !== undefined) {
        this.config.n_steps = urlConfig.n_steps;
        configChanged = true;
      }
      if (urlConfig.project_name !== undefined) {
        this.config.project_name = urlConfig.project_name;
        configChanged = true;
      }
      if (urlConfig.preset === null) {
        this.config.preset = null;
        configChanged = true;
      }
      if (urlConfig.tab !== undefined) {
        this.activeTab = urlConfig.tab;
      }
    }
    this.ensureDom();
    if (configChanged) {
      this.syncInputsFromConfig();
    }
    this.previouslyFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    this.el.hidden = false;
    this.el.classList.add('open');
    this.el.setAttribute('aria-hidden', 'false');
    this.el.classList.toggle('toolkit-popout-overlay', this.popoutMode);
    // After the overlay is visible: hidden tabs are skipped, which left no tab selected.
    this.setActiveTab(this.activeTab);
    this.openState = true;
    document.addEventListener('keydown', this.handleKeyDown);
    const dialog = this.el.querySelector<HTMLElement>('.mesa-modal-card, .modal-card') ?? this.el;
    if (!dialog.hasAttribute('tabindex')) dialog.setAttribute('tabindex', '-1');
    const firstFocusable = dialog.querySelector<HTMLElement>(
      'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    );
    (firstFocusable ?? dialog).focus();
    uisfx.play('popover-open');
    if (!this.bridgeProbed) {
      this.bridgeProbed = true;
      void this.probeBridgeStatus();
    }
    void this.runModel();
      this._bindRovingTablists();
  }

  public close(opts?: { silent?: boolean }): void {
    this._unbindRovingTablists();
    this.focusTrap?.deactivate({ restoreFocus: !opts?.silent });
    this.disposeLabView();
    if (!this.openState) return;
    this.openState = false;
    this.el.hidden = true;
    this.el.classList.remove('open');
    this.el.setAttribute('aria-hidden', 'true');
    document.removeEventListener('keydown', this.handleKeyDown);
    if (this.runTimer !== null) {
      window.clearTimeout(this.runTimer);
      this.runTimer = null;
    }
    this.runRequestGen += 1;
    this.runAbortController?.abort();
    this.runAbortController = null;
    this.statusAbortController?.abort();
    this.statusAbortController = null;
    this.uploadAbortController?.abort();
    this.uploadAbortController = null;
    this.installAbortController?.abort();
    this.installAbortController = null;
    if (this.previouslyFocused && document.contains(this.previouslyFocused)) {
      this.previouslyFocused.focus();
    }
    this.previouslyFocused = null;
    uisfx.play('popover-close');
    this.opts.onClose?.();
  }

  public destroy(): void {
    this._unbindRovingTablists();
    this.focusTrap?.destroy();
    this.disposeLabView();
    this.close();
    document.removeEventListener('keydown', this.handleKeyDown);
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.unsubTheme?.();
    this.unsubTheme = null;
    this.el.remove();
  }

  private ensureLabViewMounted(): void {
    const host = this.el.querySelector<HTMLElement>('#mesa-panel-lab');
    if (!host) return;
    if (!this.labView) {
      this.labView = new LabView('mesa', {
        onNotify: this.opts.onNotify,
        onOpenBuiltin: () => this.setActiveTab('hr'),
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

  private async probeBridgeStatus(): Promise<void> {
    this.statusAbortController?.abort();
    const controller = new AbortController();
    this.statusAbortController = controller;
    try {
      const resp = await fetch(`${API_BASE}/api/toolkits/mesa/status`, {
        signal: controller.signal,
      });
      if (!resp.ok) return;
      this.bridgeStatus = (await resp.json()) as MesaBridgeStatus;
      this.updateBridgeBadge();
    } catch {
      // Non-fatal: keep default native engine badge
    } finally {
      if (this.statusAbortController === controller) {
        this.statusAbortController = null;
      }
    }
  }

  private updateBridgeBadge(): void {
    if (this.installEnvBtn) {
      this.installEnvBtn.hidden = Boolean(this.bridgeStatus?.py_mesa_reader_available);
    }
    if (!this.bridgeBadgeEl) return;
    if (this.inspectingUpload && this.uploadedHistory) {
      this.bridgeBadgeEl.textContent = this.uploadedHistory.engine_label;
      this.bridgeBadgeEl.dataset.tooltip =
        this.uploadedHistory.engine_mode === 'upstream_mesa_reader'
          ? 'Viewing uploaded MESA history.data parsed by real upstream py_mesa_reader'
          : 'Viewing uploaded MESA history.data parsed by built-in parser (install dyn env for py_mesa_reader)';
      return;
    }
    if (this.bridgeStatus?.py_mesa_reader_available) {
      const ver = this.bridgeStatus.py_mesa_reader_version
        ? ` ${this.bridgeStatus.py_mesa_reader_version}`
        : '';
      this.bridgeBadgeEl.textContent = `Analytical Preview, py_mesa_reader${ver} ready`;
      this.bridgeBadgeEl.dataset.tooltip =
        'Parametric tracks use the built-in Analytical Preview; uploaded MESA history.data files are parsed with upstream py_mesa_reader';
    } else if (this.bridgeStatus?.mesa_dir_configured) {
      const ver = this.bridgeStatus.mesa_version ? ` ${this.bridgeStatus.mesa_version}` : '';
      setDetectedOnlyBadge(this.bridgeBadgeEl, `MESA${ver}`);
    } else {
      this.bridgeBadgeEl.textContent = 'Analytical Preview (Export inlist_project or upload history.data)';
      this.bridgeBadgeEl.dataset.tooltip =
        'Built-in parametric stellar evolution preview; install the managed dyn env for upstream py_mesa_reader history.data parsing';
    }
  }

  private async installManagedEnv(): Promise<void> {
    this.installAbortController?.abort();
    const controller = new AbortController();
    this.installAbortController = controller;
    if (this.installEnvBtn) this.installEnvBtn.disabled = true;
    const envGroup = this.bridgeStatus?.env_group ?? 'dyn';
    try {
      const res = await triggerToolkitEnvInstall({
        envGroup,
        apiBase: API_BASE,
        signal: controller.signal,
        onProgress: (txt) => {
          this.updateStatusLine(`Installing ${envGroup}: ${txt}`);
        },
      });
      if (res.cancelled || !this.openState) return;
      if (res.ok) {
        this.opts.onNotify?.(
          'Managed env ready',
          `Installed HaloSight '${envGroup}' environment with py_mesa_reader`,
        );
        this.bridgeProbed = false;
        await this.probeBridgeStatus();
      } else {
        const msg = res.error ?? `Failed to install managed '${envGroup}' environment`;
        this.updateStatusLine(`Install error: ${msg}`);
        this.opts.onNotify?.('Install failed', msg);
      }
    } finally {
      if (this.installEnvBtn) this.installEnvBtn.disabled = false;
      if (this.installAbortController === controller) {
        this.installAbortController = null;
      }
    }
  }

  private applyPreset(presetId: MesaPresetId, triggerRun = true): void {
    const p = MESA_PRESETS[presetId];
    if (!p) return;
    this.config = {
      preset: presetId,
      initial_mass_msun: p.initial_mass_msun,
      metallicity_z: p.metallicity_z,
      overshoot_f_ov: p.overshoot_f_ov,
      wind_scheme: p.wind_scheme,
      wind_eta: p.wind_eta,
      mixing_length_alpha: p.mixing_length_alpha,
      n_steps: p.n_steps,
      project_name: p.project_name,
    };
    if (this.domInitialized) {
      this.syncInputsFromConfig();
    }
    if (triggerRun) {
      void this.runModel();
    }
  }

  private scheduleRun(): void {
    if (this.runTimer !== null) {
      window.clearTimeout(this.runTimer);
    }
    this.runTimer = window.setTimeout(() => {
      this.runTimer = null;
      void this.runModel();
    }, 150);
  }

  private async runModel(): Promise<void> {
    const gen = ++this.runRequestGen;
    this.runAbortController?.abort();
    const controller = new AbortController();
    this.runAbortController = controller;
    this.errorMsg = null;
    this.updateStatusLine('Computing 1D stellar evolution track and Kippenhahn zones...');
    if (!this.result) {
      this.renderColdSkeletons();
    }

    try {
      const resp = await fetch(`${API_BASE}/api/toolkits/mesa/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          preset: this.config.preset,
          initial_mass_msun: this.config.initial_mass_msun,
          metallicity_z: this.config.metallicity_z,
          overshoot_f_ov: this.config.overshoot_f_ov,
          wind_scheme: this.config.wind_scheme,
          wind_eta: this.config.wind_eta,
          mixing_length_alpha: this.config.mixing_length_alpha,
          n_steps: this.config.n_steps,
          project_name: this.config.project_name,
        }),
        signal: controller.signal,
      });

      if (gen !== this.runRequestGen) return;
      if (!resp.ok) {
        const errText = await resp.text();
        throw new Error(`HTTP ${resp.status}: ${errText}`);
      }
      const data = (await resp.json()) as MesaRunResponse;
      if (gen !== this.runRequestGen) return;
      this.result = data;
      if (data.config?.project_name && data.config.project_name !== this.config.project_name) {
        this.config.project_name = data.config.project_name;
        const projInput = this.el.querySelector<HTMLInputElement>('#mesa-project-input');
        if (projInput && document.activeElement !== projInput) {
          projInput.value = data.config.project_name;
        }
      }
      const modeTag =
        data.engine_mode === 'upstream_mesa_reader'
          ? `Upstream py_mesa_reader (${data.track.length} models)`
          : `Analytical Preview (${data.track.length} steps)`;
      this.updateStatusLine(
        `${modeTag}, ${data.summary.remnant_type}, ZAMS ${data.summary.spectral_type_zams}-type`,
      );
      this.updateBridgeBadge();
      this.renderOutputs();
    } catch (err) {
      if (gen !== this.runRequestGen) return;
      if (err instanceof DOMException && err.name === 'AbortError') return;
      this.result = null;
      this.errorMsg = err instanceof Error ? err.message : String(err);
      this.clearColdSkeletons(this.errorMsg);
      this.updateStatusLine(`Error: ${this.errorMsg}`);
    } finally {
      if (this.runAbortController === controller) {
        this.runAbortController = null;
      }
    }
  }

  private renderColdSkeletons(): void {
    if (this.kpiStripEl) {
      this.kpiStripEl.innerHTML = `<div style="grid-column: 1 / -1;">${renderSkeletonCardStack({
        label: 'Loading MESA stellar evolution summary KPIs',
        cards: [
          { titleWidth: 44, lineWidths: [76, 58], compact: true },
          { titleWidth: 38, lineWidths: [72, 52], compact: true },
        ],
      })}</div>`;
    }
    if (this.markersTableEl) {
      this.markersTableEl.innerHTML = renderSkeletonLines({
        label: 'Loading MESA evolutionary phase milestones',
        widths: [56, 86, 74, 66],
        includeTitle: true,
        compact: true,
      });
    }
    if (this.inlistPreEl) {
      this.inlistPreEl.innerHTML = renderSkeletonLines({
        label: 'Loading MESA inlist_project Fortran namelist',
        widths: [54, 84, 72, 64],
        includeTitle: true,
        compact: true,
      });
    }
    if (this.scriptPreEl) {
      this.scriptPreEl.innerHTML = renderSkeletonLines({
        label: 'Loading MESA run_mesa.sh launcher script',
        widths: [50, 80, 68],
        includeTitle: false,
        compact: true,
      });
    }
    if (this.bibtexPreEl) {
      this.bibtexPreEl.innerHTML = renderSkeletonLines({
        label: 'Loading MESA BibTeX citations',
        widths: [46, 76, 62],
        includeTitle: false,
        compact: true,
      });
    }
  }

  private clearColdSkeletons(errorMessage?: string): void {
    this.clearOutputs(errorMessage);
    if (errorMessage) {
      if (this.inlistPreEl) this.inlistPreEl.textContent = 'MESA inlist_project unavailable.';
      if (this.scriptPreEl) this.scriptPreEl.textContent = 'MESA run_mesa.sh unavailable.';
      if (this.bibtexPreEl) this.bibtexPreEl.textContent = 'MESA BibTeX unavailable.';
    }
  }

  private clearOutputs(errorMessage?: string): void {
    if (this.kpiStripEl) this.kpiStripEl.innerHTML = '';
    if (this.markersTableEl) {
      this.markersTableEl.innerHTML = errorMessage
        ? `<div style="padding:10px;border-radius:8px;color:#fca5a5;font-size:0.8rem;">${escapeHtml(errorMessage)}</div>`
        : '';
    }
    if (this.inlistPreEl) this.inlistPreEl.textContent = '';
    if (this.scriptPreEl) this.scriptPreEl.textContent = '';
    if (this.bibtexPreEl) this.bibtexPreEl.textContent = '';
    this.setExportButtonsEnabled(false);

    for (const canvas of [this.hrCanvas, this.kippCanvas, this.coreCanvas]) {
      const setup = this.getCanvasContext(canvas);
      if (!setup) continue;
      const { ctx, w, h, isLight } = setup;
      ctx.fillStyle = isLight ? '#64748b' : '#94a3b8';
      ctx.font = `500 13px ${UI_SANS}`;
      ctx.textAlign = 'center';
      ctx.fillText(
        errorMessage ? 'Model computation failed (see status bar)' : 'No track data available',
        w / 2,
        h / 2,
      );
    }
  }

  private setExportButtonsEnabled(enabled: boolean): void {
    this.el
      .querySelectorAll<HTMLButtonElement>('[data-mesa-copy], [data-mesa-download]')
      .forEach((btn) => {
        btn.disabled = !enabled;
      });
  }

  private getDisplayTrackAndSummary(): {
    track: MesaTrackPoint[];
    markers: MesaPhaseMarker[];
    summary: MesaSummary;
    initialMass: number;
  } | null {
    if (this.inspectingUpload && this.uploadedHistory && this.uploadedHistory.summary) {
      const track = this.uploadedHistory.track;
      const initialMass = track.length > 0 ? track[0].mass_msun : 1.0;
      return {
        track,
        markers: this.uploadedHistory.markers,
        summary: this.uploadedHistory.summary,
        initialMass,
      };
    }
    if (!this.result) return null;
    return {
      track: this.result.track,
      markers: this.result.markers,
      summary: this.result.summary,
      initialMass: this.result.config.initial_mass_msun,
    };
  }

  private async handleFileUpload(file: File): Promise<void> {
    this.uploadAbortController?.abort();
    const controller = new AbortController();
    this.uploadAbortController = controller;
    try {
      const content = await file.text();
      if (controller.signal.aborted) return;
      const resp = await fetch(`${API_BASE}/api/toolkits/mesa/upload`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ filename: file.name, content }),
        signal: controller.signal,
      });
      if (!resp.ok) {
        const errText = await resp.text();
        throw new Error(`Upload failed (${resp.status}): ${errText}`);
      }
      const parsed = (await resp.json()) as MesaUploadResponse;
      if (controller.signal.aborted) return;
      if (parsed.kind === 'mesa_history') {
        this.uploadedHistory = parsed;
        this.inspectingUpload = false;
        this.opts.onNotify?.(
          'Loaded MESA history.data',
          `${parsed.track.length} models (${parsed.engine_label})`,
        );
      } else {
        this.uploadedTargets = parsed.targets ?? [];
        this.opts.onNotify?.(
          'Loaded HRD targets',
          `${this.uploadedTargets.length} stars from ${parsed.filename}`,
        );
      }
      this.updateUploadSummary();
      this.updateBridgeBadge();
      this.renderOutputs();
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      const msg = err instanceof Error ? err.message : String(err);
      this.updateStatusLine(msg);
      this.opts.onNotify?.('Upload error', msg);
    } finally {
      if (this.uploadAbortController === controller) {
        this.uploadAbortController = null;
      }
    }
  }

  private updateUploadSummary(): void {
    const parts: string[] = [];
    if (this.uploadedHistory) {
      parts.push(
        `${this.uploadedHistory.filename}: ${this.uploadedHistory.track.length} models (${this.uploadedHistory.engine_label})`,
      );
    }
    if (this.uploadedTargets.length > 0) {
      parts.push(`${this.uploadedTargets.length} HRD targets overlaid`);
    }
    if (this.uploadSummaryEl) {
      this.uploadSummaryEl.textContent =
        parts.length > 0 ? parts.join(', ') : 'No uploaded history.data or HRD CSV';
    }
    if (this.uploadClearBtn) {
      this.uploadClearBtn.hidden = parts.length === 0;
    }
    if (this.uploadInspectBtn) {
      this.uploadInspectBtn.hidden = !this.uploadedHistory;
      this.uploadInspectBtn.textContent = this.inspectingUpload
        ? 'Show Analytical Preview'
        : 'Inspect Uploaded Track';
    }
  }

  private updateStatusLine(text: string): void {
    if (this.statusEl) {
      this.statusEl.textContent = text;
    }
  }

  private ensureDom(): void {
    if (this.domInitialized) return;
    this.domInitialized = true;

    if (typeof document !== 'undefined' && typeof document.getElementById === 'function' && document.head && !document.getElementById('cgs-mesa-toolkit-styles')) {
      const style = document.createElement('style');
      style.id = 'cgs-mesa-toolkit-styles';
      style.textContent = `
        .mesa-body {
          display: grid;
          grid-template-columns: 310px 1fr;
          flex: 1;
          min-height: 0;
          overflow: hidden;
        }
        .mesa-body.mesa-body-lab {
          grid-template-columns: 1fr;
        }
        .mesa-body.mesa-body-lab .mesa-sidebar,
        .mesa-body.mesa-body-lab .mesa-kpi-strip {
          display: none;
        }
        .mesa-kpi-strip {
          display: grid;
          grid-template-columns: repeat(6, minmax(0, 1fr));
          gap: 8px;
        }
        .mesa-preset-btn,
        .mesa-tabs [role="tab"],
        .mesa-modal-card .btn-secondary {
          min-height: 24px;
          min-width: 24px;
        }
        .mesa-modal-card .btn-secondary {
          padding: 3px 10px;
          border: 1px solid var(--border, rgba(148, 163, 184, 0.35));
          border-radius: 6px;
          background: transparent;
          color: inherit;
          font-size: 12px;
          cursor: pointer;
        }
        .mesa-modal-card .btn-secondary:hover:not(:disabled) {
          border-color: var(--accent, #38bdf8);
        }
        #mesa-wind-select,
        #mesa-project-input {
          min-height: 24px;
        }
        [data-theme="light"] .mesa-modal-card {
          background: #ffffff;
          color: #0f172a;
          border-color: rgba(15, 23, 42, 0.16);
        }
        [data-theme="light"] .mesa-inlist-pre,
        [data-theme="light"] .mesa-script-pre,
        [data-theme="light"] .mesa-bibtex-pre {
          background: #f8fafc;
          color: #0f172a;
          border: 1px solid rgba(15, 23, 42, 0.14);
        }
        @media (prefers-reduced-motion: reduce) {
          .mesa-preset-btn,
          .mesa-tabs [role="tab"],
          .mesa-modal-card .btn-secondary {
            transition: none;
            animation: none;
          }
        }
        @media (max-width: 1120px) {
          .mesa-kpi-strip {
            grid-template-columns: repeat(3, minmax(0, 1fr));
          }
        }
        @media (max-width: 960px) {
          .mesa-body {
            grid-template-columns: 1fr;
            overflow-y: auto;
          }
          .mesa-sidebar {
            border-right: none !important;
            border-bottom: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.2));
            max-height: 320px;
          }
        }
      `;
      document.head.appendChild(style);
    }

    const presetButtons = (Object.keys(MESA_PRESETS) as MesaPresetId[])
      .map(
        (id) =>
          `<button type="button" class="mesa-preset-btn" data-cursor="pointer" data-mesa-preset="${id}">${escapeHtml(MESA_PRESETS[id].label)}</button>`,
      )
      .join('');

    this.el.innerHTML = `
      <div class="modal-card mesa-modal-card" style="width:min(1260px,96vw);height:min(860px,92vh);display:flex;flex-direction:column;overflow:hidden;">
        <header class="modal-header" style="display:flex;align-items:center;justify-content:space-between;gap:12px;padding:14px 18px;border-bottom:1px solid var(--border-subtle,rgba(148,163,184,0.22));">
          <div style="display:flex;flex-direction:column;gap:3px;min-width:0;">
            <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
              <h2 style="margin:0;font-size:1.08rem;font-weight:650;">MESA 1D Stellar Evolution &amp; Kippenhahn</h2>
              <span class="mesa-bridge-badge" style="font-size:0.74rem;padding:2px 8px;border-radius:999px;border:1px solid var(--border-subtle,rgba(148,163,184,0.3));opacity:0.9;">Analytical Preview</span>
              <button type="button" id="mesa-install-env-btn" class="btn-secondary" data-cursor="pointer" hidden style="font-size:0.74rem;padding:2px 8px;">Install py_mesa_reader (dyn)</button>
            </div>
            <div class="mesa-status-line" aria-live="polite" style="font-size:0.78rem;opacity:0.78;">Ready (Paxton et al. 2011, 2019)</div>
          </div>
          <div style="display:flex;align-items:center;gap:8px;flex-shrink:0;">
            <button type="button" class="btn-secondary mesa-popout-btn" data-cursor="pointer" aria-label="Open MESA Studio in standalone window">Pop Out</button>
            <button type="button" class="btn-secondary mesa-close-btn" data-cursor="pointer" aria-label="Close MESA">Close</button>
          </div>
        </header>

        <div class="mesa-body">
          <aside class="mesa-sidebar" style="padding:14px 16px;border-right:1px solid var(--border-subtle,rgba(148,163,184,0.2));overflow-y:auto;display:flex;flex-direction:column;gap:12px;">
            <div>
              <div style="font-size:0.75rem;font-weight:600;text-transform:uppercase;letter-spacing:0.05em;opacity:0.7;margin-bottom:6px;">Stellar Presets</div>
              <div class="mesa-preset-grid" style="display:grid;grid-template-columns:1fr 1fr;gap:6px;">
                ${presetButtons}
              </div>
            </div>

            <div class="mesa-control">
              <label for="mesa-mass-input" style="display:flex;justify-content:space-between;font-size:0.8rem;margin-bottom:4px;">
                <span>Initial Mass (M<sub>&#9737;</sub>)</span>
                <span data-mesa-val="mass">1.00</span>
              </label>
              <input id="mesa-mass-input" type="range" min="0.5" max="60" step="0.1" value="1.0" data-cursor="pointer" style="width:100%;" />
            </div>

            <div class="mesa-control">
              <label for="mesa-z-input" style="display:flex;justify-content:space-between;font-size:0.8rem;margin-bottom:4px;">
                <span>Metallicity Z</span>
                <span data-mesa-val="z">0.0142</span>
              </label>
              <input id="mesa-z-input" type="range" min="0.0001" max="0.04" step="0.0001" value="0.0142" data-cursor="pointer" style="width:100%;" />
            </div>

            <div class="mesa-control">
              <label for="mesa-fov-input" style="display:flex;justify-content:space-between;font-size:0.8rem;margin-bottom:4px;">
                <span>Overshooting f<sub>ov</sub></span>
                <span data-mesa-val="fov">0.016</span>
              </label>
              <input id="mesa-fov-input" type="range" min="0" max="0.05" step="0.001" value="0.016" data-cursor="pointer" style="width:100%;" />
            </div>

            <div class="mesa-control">
              <label for="mesa-wind-select" style="display:block;font-size:0.8rem;margin-bottom:4px;">Mass-Loss Wind Scheme</label>
              <select id="mesa-wind-select" data-cursor="pointer" style="width:100%;padding:6px 8px;border-radius:6px;">
                <option value="reimers">Reimers (1975)</option>
                <option value="blocker">Blocker (1995) AGB</option>
                <option value="dutch">Dutch (Vink+01 / de Jager+88)</option>
                <option value="none">None (Constant Mass)</option>
              </select>
            </div>

            <div class="mesa-control">
              <label for="mesa-eta-input" style="display:flex;justify-content:space-between;font-size:0.8rem;margin-bottom:4px;">
                <span>Wind Scaling &eta;</span>
                <span data-mesa-val="eta">0.50</span>
              </label>
              <input id="mesa-eta-input" type="range" min="0" max="3" step="0.05" value="0.5" data-cursor="pointer" style="width:100%;" />
            </div>

            <div class="mesa-control">
              <label for="mesa-alpha-input" style="display:flex;justify-content:space-between;font-size:0.8rem;margin-bottom:4px;">
                <span>Mixing Length &alpha;<sub>MLT</sub></span>
                <span data-mesa-val="alpha">1.82</span>
              </label>
              <input id="mesa-alpha-input" type="range" min="1.0" max="2.5" step="0.02" value="1.82" data-cursor="pointer" style="width:100%;" />
            </div>

            <div class="mesa-control">
              <label for="mesa-steps-input" style="display:flex;justify-content:space-between;font-size:0.8rem;margin-bottom:4px;">
                <span>Track Steps</span>
                <span data-mesa-val="steps">140</span>
              </label>
              <input id="mesa-steps-input" type="range" min="48" max="240" step="4" value="140" data-cursor="pointer" style="width:100%;" />
            </div>

            <div class="mesa-control">
              <label for="mesa-project-input" style="display:block;font-size:0.8rem;margin-bottom:4px;">Project Identifier</label>
              <input id="mesa-project-input" type="text" maxlength="48" value="solar_1msun_mesa" style="width:100%;padding:6px 8px;border-radius:6px;box-sizing:border-box;" />
            </div>

            <div class="mesa-control" style="border-top:1px solid var(--border-subtle,rgba(148,163,184,0.2));padding-top:10px;">
              <label for="mesa-upload-input" style="display:block;font-size:0.78rem;font-weight:600;margin-bottom:4px;">Upload MESA history.data or HRD CSV</label>
              <input id="mesa-upload-input" type="file" accept=".data,.dat,.csv,.tsv,.txt" data-cursor="pointer" style="width:100%;font-size:0.74rem;" />
              <div id="mesa-upload-summary" class="mesa-upload-summary" style="font-size:0.72rem;opacity:0.78;margin-top:4px;word-break:break-word;">No uploaded history.data or HRD CSV</div>
              <div style="display:flex;gap:6px;margin-top:6px;flex-wrap:wrap;">
                <button type="button" id="mesa-upload-inspect" class="btn-secondary" data-cursor="pointer" hidden style="font-size:0.74rem;padding:4px 8px;">Inspect Uploaded Track</button>
                <button type="button" id="mesa-upload-clear" class="btn-secondary" data-cursor="pointer" hidden style="font-size:0.74rem;padding:4px 8px;">Clear Upload</button>
              </div>
            </div>
          </aside>

          <main class="mesa-main" style="display:flex;flex-direction:column;min-width:0;min-height:0;overflow:hidden;padding:12px 16px;gap:10px;">
            <div class="mesa-kpi-strip"></div>

            <div class="mesa-tabs" role="tablist" aria-label="MESA Studio views" style="display:flex;gap:6px;border-bottom:1px solid var(--border-subtle,rgba(148,163,184,0.2));padding-bottom:8px;">
              <button type="button" role="tab" tabindex="0" id="mesa-tab-hr" aria-controls="mesa-panel-hr" aria-selected="true" data-cursor="pointer" data-mesa-tab="hr" class="btn-secondary">HR Diagram</button>
              <button type="button" role="tab" tabindex="-1" id="mesa-tab-kippenhahn" aria-controls="mesa-panel-kippenhahn" aria-selected="false" data-cursor="pointer" data-mesa-tab="kippenhahn" class="btn-secondary">Kippenhahn Zones</button>
              <button type="button" role="tab" tabindex="-1" id="mesa-tab-core" aria-controls="mesa-panel-core" aria-selected="false" data-cursor="pointer" data-mesa-tab="core" class="btn-secondary">Core T<sub>c</sub> vs &rho;<sub>c</sub></button>
              <button type="button" role="tab" tabindex="-1" id="mesa-tab-export" aria-controls="mesa-panel-export" aria-selected="false" data-cursor="pointer" data-mesa-tab="export" class="btn-secondary">inlist &amp; Scripts</button>
              <button type="button" role="tab" tabindex="-1" id="mesa-tab-lab" aria-controls="mesa-panel-lab" aria-selected="false" data-cursor="pointer" data-mesa-tab="lab" class="btn-secondary" data-tooltip="Runs mesa_reader itself on your history or profile file">Your data</button>
            </div>

            <div style="flex:1;min-height:0;overflow-y:auto;display:flex;flex-direction:column;gap:10px;">
              <section id="mesa-panel-hr" role="tabpanel" aria-labelledby="mesa-tab-hr" data-mesa-panel="hr" style="display:flex;flex-direction:column;gap:10px;flex:1;min-height:0;">
                <canvas role="img" class="mesa-hr-canvas" data-cursor="crosshair" width="840" height="400" style="width:100%;height:390px;border-radius:8px;display:block;" aria-label="Mesa diagnostic plot"></canvas>
                <div class="mesa-markers-table" style="overflow-x:auto;"></div>
              </section>

              <section id="mesa-panel-kippenhahn" role="tabpanel" aria-labelledby="mesa-tab-kippenhahn" data-mesa-panel="kippenhahn" hidden style="display:flex;flex-direction:column;gap:8px;flex:1;min-height:0;">
                <canvas role="img" class="mesa-kipp-canvas" data-cursor="crosshair" width="840" height="440" style="width:100%;height:440px;border-radius:8px;display:block;" aria-label="Mesa diagnostic plot"></canvas>
              </section>

              <section id="mesa-panel-core" role="tabpanel" aria-labelledby="mesa-tab-core" data-mesa-panel="core" hidden style="display:flex;flex-direction:column;gap:8px;flex:1;min-height:0;">
                <canvas role="img" class="mesa-core-canvas" data-cursor="crosshair" width="840" height="440" style="width:100%;height:440px;border-radius:8px;display:block;" aria-label="Mesa diagnostic plot"></canvas>
              </section>

              <section id="mesa-panel-export" role="tabpanel" aria-labelledby="mesa-tab-export" data-mesa-panel="export" hidden style="display:flex;flex-direction:column;gap:12px;">
                <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;padding:8px 10px;border-radius:8px;border:1px solid var(--border-subtle,rgba(148,163,184,0.22));">
                  <strong style="font-size:0.85rem;">Track &amp; Kippenhahn Data Export</strong>
                  <div style="display:flex;gap:6px;flex-wrap:wrap;">
                    <button type="button" class="btn-secondary" data-cursor="pointer" data-mesa-download="csv">Download Track CSV</button>
                    <button type="button" class="btn-secondary" data-cursor="pointer" data-mesa-download="json">Download Full JSON</button>
                  </div>
                </div>

                <div>
                  <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">
                    <strong style="font-size:0.85rem;">inlist_project (MESA Fortran Namelist)</strong>
                    <div style="display:flex;gap:6px;">
                      <button type="button" class="btn-secondary" data-cursor="pointer" data-mesa-copy="inlist">Copy</button>
                      <button type="button" class="btn-secondary" data-cursor="pointer" data-mesa-download="inlist">Download</button>
                    </div>
                  </div>
                  <pre class="mesa-inlist-pre" style="margin:0;padding:10px;border-radius:8px;overflow:auto;max-height:220px;font-family:${UI_MONO};font-size:0.76rem;"></pre>
                </div>

                <div>
                  <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">
                    <strong style="font-size:0.85rem;">run_mesa.sh (MESA + py_mesa_reader Launcher)</strong>
                    <div style="display:flex;gap:6px;">
                      <button type="button" class="btn-secondary" data-cursor="pointer" data-mesa-copy="script">Copy</button>
                      <button type="button" class="btn-secondary" data-cursor="pointer" data-mesa-download="script">Download</button>
                    </div>
                  </div>
                  <pre class="mesa-script-pre" style="margin:0;padding:10px;border-radius:8px;overflow:auto;max-height:180px;font-family:${UI_MONO};font-size:0.76rem;"></pre>
                </div>

                <div>
                  <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">
                    <strong style="font-size:0.85rem;">BibTeX Citations (Paxton et al. 2011, 2019)</strong>
                    <button type="button" class="btn-secondary" data-cursor="pointer" data-mesa-copy="bibtex">Copy BibTeX</button>
                  </div>
                  <pre class="mesa-bibtex-pre" style="margin:0;padding:10px;border-radius:8px;overflow:auto;max-height:160px;font-family:${UI_MONO};font-size:0.74rem;"></pre>
                </div>
              </section>

              <section id="mesa-panel-lab" role="tabpanel" aria-labelledby="mesa-tab-lab" data-mesa-panel="lab" hidden style="display:none;flex-direction:column;gap:10px;flex:1;min-height:0;"></section>
            </div>
          </main>
        </div>
      </div>
    `;

    this.hrCanvas = this.el.querySelector('.mesa-hr-canvas');
    this.kippCanvas = this.el.querySelector('.mesa-kipp-canvas');
    this.coreCanvas = this.el.querySelector('.mesa-core-canvas');
    this.kpiStripEl = this.el.querySelector('.mesa-kpi-strip');
    this.markersTableEl = this.el.querySelector('.mesa-markers-table');
    this.inlistPreEl = this.el.querySelector('.mesa-inlist-pre');
    this.scriptPreEl = this.el.querySelector('.mesa-script-pre');
    this.bibtexPreEl = this.el.querySelector('.mesa-bibtex-pre');
    this.statusEl = this.el.querySelector('.mesa-status-line');
    this.bridgeBadgeEl = this.el.querySelector('.mesa-bridge-badge');
    this.installEnvBtn = this.el.querySelector('#mesa-install-env-btn');
    this.uploadSummaryEl = this.el.querySelector('#mesa-upload-summary');
    this.uploadClearBtn = this.el.querySelector('#mesa-upload-clear');
    this.uploadInspectBtn = this.el.querySelector('#mesa-upload-inspect');

    this.bindEvents();
    this.syncInputsFromConfig();
    this.setActiveTab(this.activeTab);
    this.renderColdSkeletons();

    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => {
        if (this.openState && this.result) {
          this.renderCanvases();
        }
      });
      this.resizeObserver.observe(this.el);
    }

    this.unsubTheme = store.subscribe(() => {
      if (this.openState && this.result) {
        this.renderCanvases();
      }
    });
  }

  private bindEvents(): void {
    this.el.querySelector('.mesa-close-btn')?.addEventListener('click', () => this.close());

    this.el.addEventListener('click', (ev) => {
      if (ev.target === this.el && !this.popoutMode) {
        this.close();
      }
    });

    this.el.querySelector('.mesa-popout-btn')?.addEventListener('click', () => {
      const popoutUrl = buildMesaPopoutUrl(window.location.href, this.config, this.activeTab);
      openPopoutWindow(popoutUrl);
    });

    this.installEnvBtn?.addEventListener('click', () => {
      void this.installManagedEnv();
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-mesa-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.mesaPreset as MesaPresetId | undefined;
        if (id && id in MESA_PRESETS) {
          this.applyPreset(id, true);
        }
      });
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-mesa-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tab = btn.dataset.mesaTab as MesaTabId | undefined;
        if (tab) this.setActiveTab(tab);
      });
    });

    const bindRange = (
      selector: string,
      valKey: string,
      digits: number,
      assign: (v: number) => void,
    ) => {
      const input = this.el.querySelector<HTMLInputElement>(selector);
      const valEl = this.el.querySelector<HTMLElement>(`[data-mesa-val="${valKey}"]`);
      if (!input) return;
      input.addEventListener('input', () => {
        const v = Number.parseFloat(input.value);
        if (!Number.isFinite(v)) return;
        assign(v);
        if (valEl) valEl.textContent = v.toFixed(digits);
        this.updatePresetButtonState();
        this.scheduleRun();
      });
    };

    bindRange('#mesa-mass-input', 'mass', 2, (v) => {
      this.config.initial_mass_msun = v;
      this.config.preset = null;
    });
    bindRange('#mesa-z-input', 'z', 4, (v) => {
      this.config.metallicity_z = v;
      this.config.preset = null;
    });
    bindRange('#mesa-fov-input', 'fov', 3, (v) => {
      this.config.overshoot_f_ov = v;
      this.config.preset = null;
    });
    bindRange('#mesa-eta-input', 'eta', 2, (v) => {
      this.config.wind_eta = v;
      this.config.preset = null;
    });
    bindRange('#mesa-alpha-input', 'alpha', 2, (v) => {
      this.config.mixing_length_alpha = v;
      this.config.preset = null;
    });
    bindRange('#mesa-steps-input', 'steps', 0, (v) => {
      this.config.n_steps = Math.round(v);
    });

    const windSel = this.el.querySelector<HTMLSelectElement>('#mesa-wind-select');
    windSel?.addEventListener('change', () => {
      this.config.wind_scheme = windSel.value as MesaWindScheme;
      this.config.preset = null;
      this.updatePresetButtonState();
      this.scheduleRun();
    });

    const projInput = this.el.querySelector<HTMLInputElement>('#mesa-project-input');
    projInput?.addEventListener('input', () => {
      this.config.project_name = projInput.value;
      this.scheduleRun();
    });
    projInput?.addEventListener('blur', () => {
      if (this.result?.config?.project_name) {
        this.config.project_name = this.result.config.project_name;
        projInput.value = this.result.config.project_name;
      }
    });

    const uploadInput = this.el.querySelector<HTMLInputElement>('#mesa-upload-input');
    uploadInput?.addEventListener('change', () => {
      const file = uploadInput.files?.[0];
      if (file) {
        void this.handleFileUpload(file);
      }
    });

    this.uploadInspectBtn?.addEventListener('click', () => {
      if (!this.uploadedHistory) return;
      this.inspectingUpload = !this.inspectingUpload;
      this.updateUploadSummary();
      this.updateBridgeBadge();
      this.renderOutputs();
    });

    this.uploadClearBtn?.addEventListener('click', () => {
      this.uploadedHistory = null;
      this.uploadedTargets = [];
      this.inspectingUpload = false;
      if (uploadInput) uploadInput.value = '';
      this.updateUploadSummary();
      this.updateBridgeBadge();
      this.renderOutputs();
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-mesa-copy]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const kind = btn.dataset.mesaCopy;
        const text =
          kind === 'inlist'
            ? this.result?.inlist_project
            : kind === 'script'
              ? this.result?.run_mesa_sh
              : this.result?.bibtex;
        if (!text) return;
        void copyTextToClipboard(text).then((ok) => {
          this.opts.onNotify?.(
            ok ? 'Copied to clipboard' : 'Copy unavailable',
            ok ? (kind ?? 'MESA export') : 'Clipboard access denied',
          );
        });
      });
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-mesa-download]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const kind = btn.dataset.mesaDownload;
        if (!this.result) return;
        const baseName = this.result.config.project_name || 'mesa_track';
        let text: string | undefined;
        let filename: string;
        let mime = 'text/plain;charset=utf-8';
        if (kind === 'csv') {
          const activeResult =
            this.inspectingUpload && this.uploadedHistory && this.uploadedHistory.summary
              ? {
                  ...this.result,
                  engine_mode: this.uploadedHistory.engine_mode,
                  engine_label: this.uploadedHistory.engine_label,
                  summary: this.uploadedHistory.summary,
                  track: this.uploadedHistory.track,
                  markers: this.uploadedHistory.markers,
                }
              : this.result;
          text = buildMesaTrackCsv(activeResult);
          filename = `${baseName}_track.csv`;
          mime = 'text/csv;charset=utf-8';
        } else if (kind === 'json') {
          const activeResult =
            this.inspectingUpload && this.uploadedHistory && this.uploadedHistory.summary
              ? {
                  ...this.result,
                  engine_mode: this.uploadedHistory.engine_mode,
                  engine_label: this.uploadedHistory.engine_label,
                  summary: this.uploadedHistory.summary,
                  track: this.uploadedHistory.track,
                  markers: this.uploadedHistory.markers,
                }
              : this.result;
          text = buildMesaResultJson(activeResult, this.uploadedTargets);
          filename = `${baseName}_mesa.json`;
          mime = 'application/json;charset=utf-8';
        } else if (kind === 'inlist') {
          text = this.result.inlist_project;
          filename = 'inlist_project';
        } else {
          text = this.result.run_mesa_sh;
          filename = 'run_mesa.sh';
        }
        if (!text) return;
        const blob = new Blob([text], { type: mime });
        triggerBlobDownload(blob, filename);
        this.opts.onNotify?.('Downloaded', filename);
      });
    });
  }

  private syncInputsFromConfig(): void {
    const setVal = (sel: string, val: string) => {
      const el = this.el.querySelector<HTMLInputElement | HTMLSelectElement>(sel);
      if (el) el.value = val;
    };
    const setText = (key: string, txt: string) => {
      const el = this.el.querySelector<HTMLElement>(`[data-mesa-val="${key}"]`);
      if (el) el.textContent = txt;
    };
    setVal('#mesa-mass-input', String(this.config.initial_mass_msun));
    setText('mass', this.config.initial_mass_msun.toFixed(2));
    setVal('#mesa-z-input', String(this.config.metallicity_z));
    setText('z', this.config.metallicity_z.toFixed(4));
    setVal('#mesa-fov-input', String(this.config.overshoot_f_ov));
    setText('fov', this.config.overshoot_f_ov.toFixed(3));
    setVal('#mesa-wind-select', this.config.wind_scheme);
    setVal('#mesa-eta-input', String(this.config.wind_eta));
    setText('eta', this.config.wind_eta.toFixed(2));
    setVal('#mesa-alpha-input', String(this.config.mixing_length_alpha));
    setText('alpha', this.config.mixing_length_alpha.toFixed(2));
    setVal('#mesa-steps-input', String(this.config.n_steps));
    setText('steps', String(Math.round(this.config.n_steps)));
    setVal('#mesa-project-input', this.config.project_name);

    this.updatePresetButtonState();
  }

  private updatePresetButtonState(): void {
    this.el.querySelectorAll<HTMLButtonElement>('[data-mesa-preset]').forEach((btn) => {
      const active = this.config.preset !== null && btn.dataset.mesaPreset === this.config.preset;
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
  }

  private setActiveTab(tab: MesaTabId): void {
    this.activeTab = tab;
    syncRovingTablistState(Array.from(this.el.querySelectorAll<HTMLButtonElement>('[data-mesa-tab]')), (btn) => btn.dataset.mesaTab === tab);
    const isLab = tab === 'lab';
    this.el.querySelector('.mesa-body')?.classList.toggle('mesa-body-lab', isLab);
    if (this.bridgeBadgeEl) this.bridgeBadgeEl.hidden = isLab;
    this.el.querySelectorAll<HTMLElement>('[data-mesa-panel]').forEach((panel) => {
      const visible = panel.dataset.mesaPanel === tab;
      panel.hidden = !visible;
      panel.style.display = visible ? 'flex' : 'none';
    });
    if (isLab) {
      this.ensureLabViewMounted();
      return;
    }
    if (this.result) {
      this.renderCanvases();
    }
  }

  private renderOutputs(): void {
    const view = this.getDisplayTrackAndSummary();
    if (!view) {
      this.clearOutputs();
      return;
    }
    this.setExportButtonsEnabled(this.result !== null);
    const { summary, markers } = view;
    const inlist_project = this.result?.inlist_project ?? '';
    const run_mesa_sh = this.result?.run_mesa_sh ?? '';
    const bibtex = this.result?.bibtex ?? '';

    if (this.kpiStripEl) {
      const kpis: Array<{ labelHtml: string; value: string }> = [
        { labelHtml: 'ZAMS Type', value: `${summary.spectral_type_zams} ([Fe/H] ${formatMesaFinite(summary.feh_dex, 2)})` },
        { labelHtml: 'MS Lifetime', value: formatMesaLifetime(summary.ms_lifetime_myr) },
        { labelHtml: 'Peak log<sub>10</sub> L/L<sub>\u2609</sub>', value: formatMesaFinite(summary.peak_log_l, 2) },
        { labelHtml: 'Final Mass', value: formatMesaFinite(summary.final_mass_msun, 2, ' M\u2609') },
        { labelHtml: 'Max Conv Core', value: formatMesaFinite(summary.max_conv_core_frac * 100, 1, '%') },
        { labelHtml: 'Peak log<sub>10</sub> T<sub>c</sub>', value: formatMesaFinite(summary.max_log_tc_k, 2, ' K') },
      ];
      this.kpiStripEl.innerHTML = kpis
        .map(
          (k) => `
          <div style="padding:8px 10px;border-radius:8px;border:1px solid var(--border-subtle,rgba(148,163,184,0.22));background:var(--surface-elevated,rgba(15,23,42,0.35));">
            <div style="font-size:0.7rem;opacity:0.72;margin-bottom:2px;">${k.labelHtml}</div>
            <div style="font-size:0.86rem;font-weight:650;font-family:${UI_MONO};">${escapeHtml(k.value)}</div>
          </div>`,
        )
        .join('');
    }

    if (this.markersTableEl) {
      const rows = markers
        .map(
          (m) => `
          <tr>
            <td style="padding:5px 8px;font-weight:600;">${escapeHtml(m.label)}</td>
            <td style="padding:5px 8px;font-family:${UI_MONO};">${escapeHtml(formatMesaLifetime(m.age_yr / 1e6))}</td>
            <td style="padding:5px 8px;font-family:${UI_MONO};">${escapeHtml(formatMesaFinite(m.mass_msun, 2))}</td>
            <td style="padding:5px 8px;font-family:${UI_MONO};">${escapeHtml(formatMesaFinite(m.log_l_lsun, 2))}</td>
            <td style="padding:5px 8px;font-family:${UI_MONO};">${escapeHtml(formatMesaFinite(m.log_teff_k, 3))}</td>
            <td style="padding:5px 8px;font-family:${UI_MONO};">${escapeHtml(formatMesaFinite(m.log_tc_k, 2))}</td>
          </tr>`,
        )
        .join('');
      this.markersTableEl.innerHTML = `
        <table style="width:100%;border-collapse:collapse;font-size:0.78rem;">
          <thead>
            <tr style="border-bottom:1px solid var(--border-subtle,rgba(148,163,184,0.25));text-align:left;">
              <th style="padding:5px 8px;">Phase Milestone</th>
              <th style="padding:5px 8px;">Age</th>
              <th style="padding:5px 8px;">Mass (M<sub>&#9737;</sub>)</th>
              <th style="padding:5px 8px;">log<sub>10</sub>(L/L<sub>&#9737;</sub>)</th>
              <th style="padding:5px 8px;">log<sub>10</sub>(T<sub>eff</sub>/K)</th>
              <th style="padding:5px 8px;">log<sub>10</sub>(T<sub>c</sub>/K)</th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      `;
    }

    if (this.inlistPreEl) this.inlistPreEl.textContent = inlist_project;
    if (this.scriptPreEl) this.scriptPreEl.textContent = run_mesa_sh;
    if (this.bibtexPreEl) this.bibtexPreEl.textContent = bibtex;

    this.renderCanvases();
  }

  private renderCanvases(): void {
    if (!this.result || this.activeTab === 'lab') return;
    if (this.activeTab === 'hr') this.drawHrDiagram();
    if (this.activeTab === 'kippenhahn') this.drawKippenhahnDiagram();
    if (this.activeTab === 'core') this.drawCoreTrack();
  }

  private getCanvasContext(canvas: HTMLCanvasElement | null): {
    ctx: CanvasRenderingContext2D;
    w: number;
    h: number;
    isLight: boolean;
  } | null {
    const setup = prepareHiDpiCanvas(canvas, { minSize: 16, minW: 320, minH: 220 });
    if (!setup) return null;
    const { ctx, w, h } = setup;
    const isLight = store.get().theme === 'light';
    ctx.fillStyle = isLight ? '#f8fafc' : '#0b1220';
    ctx.fillRect(0, 0, w, h);
    return { ctx, w, h, isLight };
  }

  private drawHrDiagram(): void {
    const view = this.getDisplayTrackAndSummary();
    if (!view) return;
    const setup = this.getCanvasContext(this.hrCanvas);
    if (!setup) return;
    const { ctx, w, h, isLight } = setup;
    const { track, markers } = view;
    if (track.length === 0) {
      ctx.fillStyle = isLight ? '#64748b' : '#94a3b8';
      ctx.font = `500 13px ${UI_SANS}`;
      ctx.textAlign = 'center';
      ctx.fillText('No track models to display', w / 2, h / 2);
      return;
    }

    const pad = { l: 64, r: 24, t: 28, b: 44 };
    const pw = w - pad.l - pad.r;
    const ph = h - pad.t - pad.b;

    const overlayHistory = !this.inspectingUpload ? this.uploadedHistory : null;
    let minT = Infinity;
    let maxT = -Infinity;
    let minL = Infinity;
    let maxL = -Infinity;
    const includePoint = (logT: number, logL: number) => {
      if (!Number.isFinite(logT) || !Number.isFinite(logL)) return;
      if (logT < minT) minT = logT;
      if (logT > maxT) maxT = logT;
      if (logL < minL) minL = logL;
      if (logL > maxL) maxL = logL;
    };
    for (const pt of track) includePoint(pt.log_teff_k, pt.log_l_lsun);
    if (overlayHistory) {
      for (const pt of overlayHistory.track) includePoint(pt.log_teff_k, pt.log_l_lsun);
    }
    for (const tgt of this.uploadedTargets) includePoint(tgt.log_teff_k, tgt.log_l_lsun);
    const tLo = Math.floor((minT - 0.12) * 10) / 10;
    const tHi = Math.ceil((maxT + 0.12) * 10) / 10;
    const lLo = Math.floor((minL - 0.35) * 2) / 2;
    const lHi = Math.ceil((maxL + 0.35) * 2) / 2;

    // Reversed Teff axis (hotter to the left, astronomical convention)
    const xOf = (logT: number) => pad.l + ((tHi - logT) / Math.max(tHi - tLo, 0.2)) * pw;
    const yOf = (logL: number) => pad.t + ((lHi - logL) / Math.max(lHi - lLo, 0.5)) * ph;

    // Grid & axes
    ctx.strokeStyle = isLight ? 'rgba(15,23,42,0.12)' : 'rgba(148,163,184,0.16)';
    ctx.lineWidth = 1;
    ctx.font = `11px ${UI_MONO}`;
    ctx.fillStyle = isLight ? '#334155' : '#cbd5e1';

    for (let i = 0; i <= 5; i++) {
      const tv = tHi - (i / 5) * (tHi - tLo);
      const x = xOf(tv);
      ctx.beginPath();
      ctx.moveTo(x, pad.t);
      ctx.lineTo(x, pad.t + ph);
      ctx.stroke();
      ctx.textAlign = 'center';
      ctx.fillText(tv.toFixed(2), x, pad.t + ph + 16);
    }

    for (let i = 0; i <= 5; i++) {
      const lv = lLo + (i / 5) * (lHi - lLo);
      const y = yOf(lv);
      ctx.beginPath();
      ctx.moveTo(pad.l, y);
      ctx.lineTo(pad.l + pw, y);
      ctx.stroke();
      ctx.textAlign = 'right';
      ctx.fillText(lv.toFixed(1), pad.l - 8, y + 4);
    }

    // Track curve colored by evolutionary phase
    const phaseColor = (phase: string): string => {
      switch (phase) {
        case 'zams':
        case 'main_sequence':
          return '#38bdf8';
        case 'subgiant':
          return '#a78bfa';
        case 'rgb':
        case 'supergiant':
          return '#fb923c';
        case 'core_he_burn':
          return '#facc15';
        case 'agb':
          return '#f43f5e';
        case 'wolf_rayet':
          return '#22d3ee';
        case 'white_dwarf':
          return '#e2e8f0';
        default:
          return '#ef4444';
      }
    };

    ctx.lineWidth = 2.6;
    for (let i = 1; i < track.length; i++) {
      const a = track[i - 1];
      const b = track[i];
      ctx.strokeStyle = phaseColor(b.phase);
      ctx.beginPath();
      ctx.moveTo(xOf(a.log_teff_k), yOf(a.log_l_lsun));
      ctx.lineTo(xOf(b.log_teff_k), yOf(b.log_l_lsun));
      ctx.stroke();
    }

    // Overlay uploaded MESA history.data track if present
    if (overlayHistory && overlayHistory.track.length > 1) {
      ctx.save();
      ctx.strokeStyle = '#e879f9';
      ctx.lineWidth = 2.0;
      ctx.setLineDash([6, 4]);
      ctx.beginPath();
      overlayHistory.track.forEach((pt, idx) => {
        const x = xOf(pt.log_teff_k);
        const y = yOf(pt.log_l_lsun);
        if (idx === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();
      ctx.restore();
    }

    // Overlay uploaded observed HRD targets (CSV/TSV) as diamond markers
    if (this.uploadedTargets.length > 0) {
      ctx.save();
      ctx.font = `600 10px ${UI_SANS}`;
      for (const tgt of this.uploadedTargets) {
        const x = xOf(tgt.log_teff_k);
        const y = yOf(tgt.log_l_lsun);
        ctx.fillStyle = '#34d399';
        ctx.strokeStyle = isLight ? '#064e3b' : '#ecfdf5';
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.moveTo(x, y - 5);
        ctx.lineTo(x + 5, y);
        ctx.lineTo(x, y + 5);
        ctx.lineTo(x - 5, y);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        if (this.uploadedTargets.length <= 24) {
          ctx.fillStyle = isLight ? '#065f46' : '#a7f3d0';
          ctx.textAlign = 'left';
          ctx.fillText(tgt.label, Math.min(x + 7, w - 75), Math.max(y - 4, pad.t + 10));
        }
      }
      ctx.restore();
    }

    // Phase markers
    ctx.font = `600 11px ${UI_SANS}`;
    for (const m of markers) {
      const x = xOf(m.log_teff_k);
      const y = yOf(m.log_l_lsun);
      ctx.fillStyle = isLight ? '#0f172a' : '#f8fafc';
      ctx.beginPath();
      ctx.arc(x, y, 4.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = 1.5;
      ctx.stroke();
      ctx.textAlign = 'left';
      ctx.fillText(m.label, Math.min(x + 7, w - 85), Math.max(y - 6, pad.t + 12));
    }

    // Axis labels (no raw LaTeX)
    ctx.fillStyle = isLight ? '#0f172a' : '#e2e8f0';
    ctx.font = `600 12px ${UI_SANS}`;
    ctx.textAlign = 'center';
    ctx.fillText('Hertzsprung-Russell Diagram', pad.l + pw / 2, 18);
    drawMathText(ctx, 'log_{10}(T_{eff} / K)  [hotter left]', pad.l + pw / 2, h - 8, {
      color: isLight ? '#0f172a' : '#e2e8f0',
      align: 'center',
    });
    ctx.save();
    ctx.translate(16, pad.t + ph / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.fillText('log\u2081\u2080(L / L\u2609)', 0, 0);
    ctx.restore();
  }

  private drawKippenhahnDiagram(): void {
    const view = this.getDisplayTrackAndSummary();
    if (!view) return;
    const setup = this.getCanvasContext(this.kippCanvas);
    if (!setup) return;
    const { ctx, w, h, isLight } = setup;
    const { track, initialMass } = view;
    if (track.length === 0) {
      ctx.fillStyle = isLight ? '#64748b' : '#94a3b8';
      ctx.font = `500 13px ${UI_SANS}`;
      ctx.textAlign = 'center';
      ctx.fillText('No Kippenhahn track models to display', w / 2, h / 2);
      return;
    }

    const pad = { l: 64, r: 24, t: 48, b: 44 };
    const pw = w - pad.l - pad.r;
    const ph = h - pad.t - pad.b;
    const mMax = Math.max(initialMass * 1.04, 0.6);

    const xOf = (idx: number) => pad.l + (idx / Math.max(track.length - 1, 1)) * pw;
    const yOf = (m: number) => pad.t + (1 - m / mMax) * ph;

    // Fill total stellar mass envelope
    ctx.fillStyle = isLight ? 'rgba(148,163,184,0.18)' : 'rgba(51,65,85,0.45)';
    ctx.beginPath();
    ctx.moveTo(xOf(0), yOf(0));
    for (let i = 0; i < track.length; i++) {
      ctx.lineTo(xOf(i), yOf(track[i].mass_msun));
    }
    ctx.lineTo(xOf(track.length - 1), yOf(0));
    ctx.closePath();
    ctx.fill();

    // Helper to shade a zone between bot(i) and top(i)
    const shadeBand = (
      botFn: (pt: MesaTrackPoint) => number,
      topFn: (pt: MesaTrackPoint) => number,
      fill: string,
    ) => {
      ctx.fillStyle = fill;
      for (let i = 0; i < track.length - 1; i++) {
        const a = track[i];
        const b = track[i + 1];
        const aTop = topFn(a);
        const aBot = botFn(a);
        const bTop = topFn(b);
        const bBot = botFn(b);
        if (aTop - aBot <= 1e-4 && bTop - bBot <= 1e-4) continue;
        ctx.beginPath();
        ctx.moveTo(xOf(i), yOf(aBot));
        ctx.lineTo(xOf(i), yOf(aTop));
        ctx.lineTo(xOf(i + 1), yOf(bTop));
        ctx.lineTo(xOf(i + 1), yOf(bBot));
        ctx.closePath();
        ctx.fill();
      }
    };

    // Convective core (blue), overshoot layer (cyan), convective envelope (amber), H-burn (green), He-burn (red)
    shadeBand(() => 0, (p) => p.overshoot_top_msun, 'rgba(34,211,238,0.35)');
    shadeBand(() => 0, (p) => p.conv_core_top_msun, 'rgba(56,189,248,0.65)');
    shadeBand((p) => p.conv_env_bot_msun, (p) => p.mass_msun, 'rgba(251,146,60,0.45)');
    shadeBand((p) => p.h_burn_bot_msun, (p) => p.h_burn_top_msun, 'rgba(74,222,128,0.55)');
    shadeBand((p) => p.he_burn_bot_msun, (p) => p.he_burn_top_msun, 'rgba(244,63,94,0.65)');

    // He core boundary dashed line & total mass solid line
    ctx.strokeStyle = isLight ? '#0f172a' : '#f8fafc';
    ctx.lineWidth = 2.0;
    ctx.beginPath();
    track.forEach((pt, i) => {
      if (i === 0) ctx.moveTo(xOf(i), yOf(pt.mass_msun));
      else ctx.lineTo(xOf(i), yOf(pt.mass_msun));
    });
    ctx.stroke();

    ctx.setLineDash([5, 4]);
    ctx.strokeStyle = '#facc15';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    track.forEach((pt, i) => {
      if (i === 0) ctx.moveTo(xOf(i), yOf(pt.he_core_mass_msun));
      else ctx.lineTo(xOf(i), yOf(pt.he_core_mass_msun));
    });
    ctx.stroke();
    ctx.setLineDash([]);

    // Axes & ticks
    ctx.strokeStyle = isLight ? 'rgba(15,23,42,0.14)' : 'rgba(148,163,184,0.18)';
    ctx.lineWidth = 1;
    ctx.font = `11px ${UI_MONO}`;
    ctx.fillStyle = isLight ? '#334155' : '#cbd5e1';
    for (let i = 0; i <= 4; i++) {
      const mv = (i / 4) * mMax;
      const y = yOf(mv);
      ctx.beginPath();
      ctx.moveTo(pad.l, y);
      ctx.lineTo(pad.l + pw, y);
      ctx.stroke();
      ctx.textAlign = 'right';
      ctx.fillText(mv.toFixed(1), pad.l - 8, y + 4);
    }

    for (let i = 0; i <= 4; i++) {
      const idx = Math.round((i / 4) * (track.length - 1));
      const x = xOf(idx);
      ctx.textAlign = 'center';
      ctx.fillText(`#${track[idx].model_number}`, x, pad.t + ph + 16);
    }

    // Legend & title
    ctx.fillStyle = isLight ? '#0f172a' : '#e2e8f0';
    ctx.font = `600 12px ${UI_SANS}`;
    ctx.textAlign = 'center';
    ctx.fillText('Kippenhahn Interior Structure Diagram', pad.l + pw / 2, 16);

    const legendItems: Array<{ label: string; color: string; dashed?: boolean }> = [
      { label: 'Conv. Core', color: 'rgba(56,189,248,0.85)' },
      { label: 'Overshoot', color: 'rgba(34,211,238,0.65)' },
      { label: 'Conv. Env', color: 'rgba(251,146,60,0.75)' },
      { label: 'H-Burn', color: 'rgba(74,222,128,0.75)' },
      { label: 'He-Burn', color: 'rgba(244,63,94,0.85)' },
      { label: 'He Core', color: '#facc15', dashed: true },
    ];
    ctx.font = `500 10px ${UI_SANS}`;
    ctx.textAlign = 'left';
    let lx = pad.l;
    const ly = 33;
    for (const item of legendItems) {
      if (item.dashed) {
        ctx.save();
        ctx.strokeStyle = item.color;
        ctx.lineWidth = 2;
        ctx.setLineDash([4, 2]);
        ctx.beginPath();
        ctx.moveTo(lx, ly - 3);
        ctx.lineTo(lx + 12, ly - 3);
        ctx.stroke();
        ctx.restore();
      } else {
        ctx.fillStyle = item.color;
        ctx.fillRect(lx, ly - 8, 10, 8);
      }
      ctx.fillStyle = isLight ? '#334155' : '#cbd5e1';
      ctx.fillText(item.label, lx + 15, ly);
      lx += ctx.measureText(item.label).width + 26;
      if (lx > w - pad.r - 40) break;
    }

    ctx.fillStyle = isLight ? '#0f172a' : '#e2e8f0';
    ctx.font = `600 12px ${UI_SANS}`;
    ctx.textAlign = 'center';
    ctx.fillText('Evolutionary Model Number (ZAMS to Terminal Phase)', pad.l + pw / 2, h - 8);
    ctx.save();
    ctx.translate(16, pad.t + ph / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.fillText('Mass Coordinate m (M\u2609)', 0, 0);
    ctx.restore();
  }

  private drawCoreTrack(): void {
    const view = this.getDisplayTrackAndSummary();
    if (!view) return;
    const setup = this.getCanvasContext(this.coreCanvas);
    if (!setup) return;
    const { ctx, w, h, isLight } = setup;
    const { track, markers } = view;
    if (track.length === 0) {
      ctx.fillStyle = isLight ? '#64748b' : '#94a3b8';
      ctx.font = `500 13px ${UI_SANS}`;
      ctx.textAlign = 'center';
      ctx.fillText('No core trajectory models to display', w / 2, h / 2);
      return;
    }

    const pad = { l: 64, r: 24, t: 28, b: 44 };
    const pw = w - pad.l - pad.r;
    const ph = h - pad.t - pad.b;

    const rLo = 0.0;
    const rHi = 10.0;
    const tLo = 6.8;
    const tHi = 10.0;

    const xOf = (logRho: number) => pad.l + ((logRho - rLo) / (rHi - rLo)) * pw;
    const yOf = (logT: number) => pad.t + ((tHi - logT) / (tHi - tLo)) * ph;

    // Grid
    ctx.strokeStyle = isLight ? 'rgba(15,23,42,0.12)' : 'rgba(148,163,184,0.16)';
    ctx.lineWidth = 1;
    ctx.font = `11px ${UI_MONO}`;
    ctx.fillStyle = isLight ? '#334155' : '#cbd5e1';

    for (let r = 0; r <= 10; r += 2) {
      const x = xOf(r);
      ctx.beginPath();
      ctx.moveTo(x, pad.t);
      ctx.lineTo(x, pad.t + ph);
      ctx.stroke();
      ctx.textAlign = 'center';
      ctx.fillText(String(r), x, pad.t + ph + 16);
    }
    for (let t = 7.0; t <= 10.0; t += 0.5) {
      const y = yOf(t);
      ctx.beginPath();
      ctx.moveTo(pad.l, y);
      ctx.lineTo(pad.l + pw, y);
      ctx.stroke();
      ctx.textAlign = 'right';
      ctx.fillText(t.toFixed(1), pad.l - 8, y + 4);
    }

    // Ignition reference lines (H, He, C)
    const igLines: Array<{ logT: number; label: string; color: string }> = [
      { logT: 7.2, label: 'H ignition', color: 'rgba(74,222,128,0.45)' },
      { logT: 8.05, label: 'He ignition', color: 'rgba(250,204,21,0.45)' },
      { logT: 8.8, label: 'C ignition', color: 'rgba(244,63,94,0.45)' },
    ];
    ctx.setLineDash([4, 4]);
    for (const line of igLines) {
      const y = yOf(line.logT);
      ctx.strokeStyle = line.color;
      ctx.beginPath();
      ctx.moveTo(pad.l, y);
      ctx.lineTo(pad.l + pw, y);
      ctx.stroke();
      ctx.fillStyle = isLight ? '#334155' : '#94a3b8';
      ctx.textAlign = 'right';
      ctx.fillText(line.label, pad.l + pw - 6, y - 4);
    }
    ctx.setLineDash([]);

    // Core (Tc, rhoc) evolutionary path
    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 2.6;
    ctx.beginPath();
    track.forEach((pt, i) => {
      const x = xOf(pt.log_rhoc_cgs);
      const y = yOf(pt.log_tc_k);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    // Overlay uploaded MESA history.data core trajectory if present
    const overlayHistory = !this.inspectingUpload ? this.uploadedHistory : null;
    if (overlayHistory && overlayHistory.track.length > 1) {
      ctx.save();
      ctx.strokeStyle = '#e879f9';
      ctx.lineWidth = 2.0;
      ctx.setLineDash([6, 4]);
      ctx.beginPath();
      overlayHistory.track.forEach((pt, idx) => {
        const x = xOf(pt.log_rhoc_cgs);
        const y = yOf(pt.log_tc_k);
        if (idx === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();
      ctx.restore();
    }

    ctx.font = `600 11px ${UI_SANS}`;
    for (const m of markers) {
      const x = xOf(m.log_rhoc_cgs);
      const y = yOf(m.log_tc_k);
      ctx.fillStyle = isLight ? '#0f172a' : '#f8fafc';
      ctx.beginPath();
      ctx.arc(x, y, 4, 0, Math.PI * 2);
      ctx.fill();
      ctx.textAlign = 'left';
      ctx.fillText(m.label, Math.min(x + 6, w - 80), Math.max(y - 6, pad.t + 12));
    }

    ctx.fillStyle = isLight ? '#0f172a' : '#e2e8f0';
    ctx.font = `600 12px ${UI_SANS}`;
    ctx.textAlign = 'center';
    ctx.fillText('Central Temperature vs Central Density Track', pad.l + pw / 2, 18);
    drawMathText(ctx, 'log_{10}(\u03c1_{c} / g cm^{-3})', pad.l + pw / 2, h - 8, {
      color: isLight ? '#0f172a' : '#e2e8f0',
      align: 'center',
    });
    ctx.save();
    ctx.translate(16, pad.t + ph / 2);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'log_{10}(T_{c} / K)', 0, 0, {
      color: isLight ? '#0f172a' : '#e2e8f0',
      align: 'center',
    });
    ctx.restore();
  }
}
