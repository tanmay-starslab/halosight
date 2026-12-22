import '../styles/stellar-evo-modal.css';
import { API_BASE } from '../api/client';
import { store } from '../state/store';
import { drawMathText, escapeHtml } from '../utils/mathFormat';
import { safeFixed } from '../utils/safeFormat';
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
export type StellarEvoTabId = 'cmd' | 'tracks' | 'seismo' | 'benchmarks';
export type GaiaClusterPresetId = 'm67' | 'pleiades' | 'hyades' | '47_tuc' | 'ngc6791';
export type SeismicTargetId = 'solar' | 'subgiant' | 'rgb' | 'red_clump';

type EvolutionaryPhaseId =
  | 'zams'
  | 'main_sequence'
  | 'turnoff'
  | 'subgiant'
  | 'rgb'
  | 'red_clump'
  | 'agb'
  | 'white_dwarf'
  | 'supergiant'
  | 'core_collapse';

interface StellarStatePoint {
  initial_mass_msun: number;
  current_mass_msun: number;
  age_gyr: number;
  phase: EvolutionaryPhaseId;
  phase_label: string;
  log10_teff: number;
  teff_k: number;
  log10_lum: number;
  lum_lsun: number;
  radius_rsun: number;
  log_g: number;
  m_bol: number;
  bc_g: number;
  m_g_intrinsic: number;
  bp_rp_intrinsic: number;
  m_g_obs: number;
  bp_rp_obs: number;
  m_g_binary: number;
  delta_nu_uhz: number;
  nu_max_uhz: number;
  delta_pi1_s: number;
  has_mixed_modes: boolean;
}

interface EvolutionaryTrack {
  initial_mass_msun: number;
  feh: number;
  tau_ms_gyr: number;
  total_lifetime_gyr: number;
  final_remnant: string;
  zams_teff_k: number;
  zams_lum_lsun: number;
  zams_radius_rsun: number;
  points: StellarStatePoint[];
}

interface GaiaMemberStar {
  bp_rp_obs: number;
  m_g_obs: number;
  population: string;
}

interface SeismicGiantBenchmark {
  delta_nu_uhz: number;
  delta_pi1_s: number;
  nu_max_uhz: number;
  mass_msun: number;
  state: string;
  source: string;
}

interface SeismicPsdPoint {
  freq_uhz: number;
  psd_total: number;
  psd_background: number;
  psd_modes: number;
}

interface SeismicModePeak {
  freq_uhz: number;
  degree_l: number;
  radial_order_n: number;
  amplitude: number;
}

interface AsteroseismologyResult {
  target_mode: SeismicTargetId;
  target_mode_label: string;
  star: StellarStatePoint;
  seismic_mass_msun: number;
  seismic_radius_rsun: number;
  acoustic_cutoff_uhz: number;
  small_sep_d02_uhz: number;
  envelope_fwhm_uhz: number;
  evolution_class: string;
  psd: SeismicPsdPoint[];
  mode_peaks: SeismicModePeak[];
  rgb_locus: Array<[number, number]>;
  rc_locus: Array<[number, number]>;
}

interface MassLifetimePoint {
  mass_msun: number;
  tau_ms_gyr: number;
  zams_teff_k: number;
  zams_lum_lsun: number;
  zams_radius_rsun: number;
}

interface ClusterComparisonRow {
  preset_id: string;
  name: string;
  cluster_type: string;
  age_gyr: number;
  feh: number;
  ebv: number;
  distance_pc: number;
  turnoff_mass_msun: number;
  turnoff_m_g: number;
  turnoff_bp_rp: number;
  rgb_tip_log_lum: number;
  rc_delta_nu_uhz: number;
  rc_nu_max_uhz: number;
  rc_delta_pi1_s: number;
  rgb_delta_pi1_s: number;
  cmd_rms_mag: number;
}

interface StellarEvoResult {
  preset_id: string;
  preset_name: string;
  cluster_type: string;
  age_gyr: number;
  feh: number;
  z_metal: number;
  ebv: number;
  a_g_mag: number;
  e_bp_rp_mag: number;
  binary_fraction: number;
  target_mass_msun: number;
  turnoff_mass_msun: number;
  turnoff_teff_k: number;
  turnoff_m_g_obs: number;
  turnoff_bp_rp_obs: number;
  rgb_tip_log_lum: number;
  rgb_tip_teff_k: number;
  red_clump_m_g_obs: number;
  red_clump_bp_rp_obs: number;
  wd_brightest_m_g_obs: number;
  cmd_rms_mag: number;
  solar_check_teff_k: number;
  solar_check_lum_lsun: number;
  solar_check_radius_rsun: number;
  solar_check_delta_nu_uhz: number;
  solar_check_nu_max_uhz: number;
  isochrone: StellarStatePoint[];
  gaia_members: GaiaMemberStar[];
  tracks: EvolutionaryTrack[];
  target_track: EvolutionaryTrack;
  mass_lifetime_curve: MassLifetimePoint[];
  asteroseismology: AsteroseismologyResult;
  cluster_comparison: ClusterComparisonRow[];
  elapsed_ms: number;
}

interface StellarEvoBenchmarksBundle {
  presets: Array<{
    id: string;
    name: string;
    cluster_type: string;
    age_gyr: number;
    feh: number;
    ebv: number;
    distance_pc: number;
    default_seismic_target: SeismicTargetId;
    default_target_mass_msun: number;
    tagline: string;
    reference: string;
  }>;
  seismic_giants: SeismicGiantBenchmark[];
  cluster_comparison: ClusterComparisonRow[];
}

export interface StellarEvoModalOptions {
  onNotify?: (message: string, sub?: string) => void;
  onClose?: () => void;
}
function phaseColor(phase: EvolutionaryPhaseId, t: PlotTheme): string {
  switch (phase) {
    case 'zams':
    case 'main_sequence':
      return t.cyan;
    case 'turnoff':
      return t.accent;
    case 'subgiant':
      return t.amber;
    case 'rgb':
      return t.orange;
    case 'red_clump':
      return t.rose;
    case 'agb':
      return t.violet;
    case 'white_dwarf':
      return t.teal;
    case 'supergiant':
    case 'core_collapse':
      return t.rose;
    default:
      return t.textMuted;
  }
}

function safeRound(val: unknown, fallback = '\u2014'): string {
  return typeof val === 'number' && Number.isFinite(val) ? String(Math.round(val)) : fallback;
}

function clampFinite(raw: unknown, min: number, max: number): number | null {
  const n = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(n)) return null;
  return Math.max(min, Math.min(max, n));
}

function formatAgeLabel(ageGyr: number): string {
  if (!Number.isFinite(ageGyr) || ageGyr <= 0) return '\u2014';
  if (ageGyr < 0.5) {
    return `${Math.round(ageGyr * 1000)} Myr`;
  }
  return `${ageGyr.toFixed(2)} Gyr`;
}

function formatSigned(val: number, digits = 2): string {
  if (!Number.isFinite(val)) return '\u2014';
  if (val > 0) return `+${val.toFixed(digits)}`;
  if (val < 0) return `\u2212${Math.abs(val).toFixed(digits)}`;
  return `0.${'0'.repeat(digits)}`;
}

const VALID_TABS: ReadonlySet<StellarEvoTabId> = new Set(['cmd', 'tracks', 'seismo', 'benchmarks']);
const VALID_SEISMIC_TARGETS: ReadonlySet<SeismicTargetId> = new Set([
  'solar',
  'subgiant',
  'rgb',
  'red_clump',
]);
const VALID_EXPORT_FORMATS: ReadonlySet<string> = new Set(['csv', 'latex', 'bibtex']);

function isClusterPresetId(id: string): id is GaiaClusterPresetId {
  return Object.prototype.hasOwnProperty.call(CLUSTER_DEFAULTS, id);
}

function isFinitePoint(x: unknown, y: unknown): boolean {
  return typeof x === 'number' && Number.isFinite(x) && typeof y === 'number' && Number.isFinite(y);
}

interface ClusterPresetDefaults {
  ageGyr: number;
  feh: number;
  ebv: number;
  targetMass: number;
  seismicTarget: SeismicTargetId;
}

const CLUSTER_DEFAULTS: Record<GaiaClusterPresetId, ClusterPresetDefaults> = {
  m67: {
    ageGyr: 4.0,
    feh: 0.0,
    ebv: 0.04,
    targetMass: 1.36,
    seismicTarget: 'red_clump',
  },
  pleiades: {
    ageGyr: 0.115,
    feh: 0.03,
    ebv: 0.045,
    targetMass: 1.0,
    seismicTarget: 'solar',
  },
  hyades: {
    ageGyr: 0.65,
    feh: 0.15,
    ebv: 0.0,
    targetMass: 2.4,
    seismicTarget: 'red_clump',
  },
  '47_tuc': {
    ageGyr: 11.8,
    feh: -0.75,
    ebv: 0.04,
    targetMass: 0.9,
    seismicTarget: 'rgb',
  },
  ngc6791: {
    ageGyr: 8.3,
    feh: 0.35,
    ebv: 0.14,
    targetMass: 1.15,
    seismicTarget: 'red_clump',
  },
};

export class StellarEvoModal {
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
  private activeTab: StellarEvoTabId = 'cmd';

  private preset: GaiaClusterPresetId = 'm67';
  private ageGyr = 4.0;
  private feh = 0.0;
  private ebv = 0.04;
  private targetMass = 1.36;
  private seismicTarget: SeismicTargetId = 'red_clump';

  private showGaiaMembers = true;
  private showBinarySeq = true;
  private showRadiusLines = true;

  private data: StellarEvoResult | null = null;
  private benchmarks: StellarEvoBenchmarksBundle | null = null;
  private fetchTimer: number | null = null;
  private redrawRafId: number | null = null;
  private reqSeq = 0;

  private statusEl: HTMLElement | null = null;
  private mainEl: HTMLElement | null = null;
  private presetSelect: HTMLSelectElement | null = null;
  private seismicSelect: HTMLSelectElement | null = null;
  private kpiStripEl: HTMLElement | null = null;
  private clusterTableBodyEl: HTMLElement | null = null;
  private budgetTableBodyEl: HTMLElement | null = null;

  private cmdCanvas: HTMLCanvasElement | null = null;
  private hrdCanvas: HTMLCanvasElement | null = null;
  private tracksCanvas: HTMLCanvasElement | null = null;
  private evolutionCanvas: HTMLCanvasElement | null = null;
  private lifetimeCanvas: HTMLCanvasElement | null = null;
  private dpiCanvas: HTMLCanvasElement | null = null;
  private psdCanvas: HTMLCanvasElement | null = null;

  private resizeObserver: ResizeObserver | null = null;
  private abortCtrl: AbortController | null = null;
  private exportAbortCtrl: AbortController | null = null;
  private listenerAbort: AbortController | null = null;
  private backdropClickCleanup: (() => void) | null = null;
  private needsRefresh = false;
  private unsubStore: (() => void) | null = null;

  constructor(private opts: StellarEvoModalOptions = {}) {
    this.el = document.createElement('div');
    this.el.className = 'modal-backdrop stevo-backdrop';
    this.el.setAttribute('aria-hidden', 'true');
    this.renderShell();
    this.bindEvents();

    this.unsubStore = store.subscribe((_state, changed) => {
      if (this.destroyed || !this.openFlag) return;
      if (changed?.has('theme') || changed?.has('colorblindSafe')) {
        this.scheduleRedraw();
      }
    });
  }

  isOpen(): boolean {
    return this.openFlag;
  }

  open(tab?: StellarEvoTabId): void {
    if (this.destroyed) return;
    if (tab && VALID_TABS.has(tab)) this.activeTab = tab;
    this.openFlag = true;
    this.el.classList.add('open');
    this.el.setAttribute('aria-hidden', 'false');
    (this._focusTrap ??= new ModalFocusTrap(this.el, { onEscape: () => this.close() })).activate();
    uisfx.play('popover-open');
    this.attachResizeObserver();
    this.syncTabButtons();
    if (this.needsRefresh || !this.data || !this.benchmarks) {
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
    if (!this.openFlag) return;
    this.openFlag = false;
    this.cancelPendingRequests(true);
    this.cancelScheduledRedraw();
    this.detachResizeObserver();
    this.el.classList.remove('open');
    this.el.setAttribute('aria-hidden', 'true');
    if (!opts?.silent) uisfx.play('popover-close');
    this.opts?.onClose?.();
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this._unbindRovingTablists();
    this.openFlag = false;
    this._focusTrap?.destroy();
    this._focusTrap = null;
    this.cancelPendingRequests(true);
    this.cancelScheduledRedraw();
    this.detachResizeObserver();
    this.backdropClickCleanup?.();
    this.backdropClickCleanup = null;
    this.listenerAbort?.abort();
    this.listenerAbort = null;
    this.unsubStore?.();
    this.unsubStore = null;
    this.el?.classList?.remove('open');
    this.el?.setAttribute?.('aria-hidden', 'true');
  }

  dispose(): void {
    this.destroy();
  }

  private cancelPendingRequests(markDirty = false): void {
    const hadPending =
      (this.fetchTimer !== null && this.fetchTimer !== undefined) || Boolean(this.abortCtrl);
    if (this.fetchTimer !== null && this.fetchTimer !== undefined) {
      if (typeof window !== 'undefined' && typeof window.clearTimeout === 'function') {
        window.clearTimeout(this.fetchTimer);
      } else {
        clearTimeout(this.fetchTimer);
      }
      this.fetchTimer = null;
    }
    this.abortCtrl?.abort();
    this.abortCtrl = null;
    this.exportAbortCtrl?.abort();
    this.exportAbortCtrl = null;
    this.reqSeq = (Number.isFinite(this.reqSeq) ? this.reqSeq : 0) + 1;
    this.mainEl?.setAttribute('aria-busy', 'false');
    if (hadPending && markDirty) {
      this.needsRefresh = true;
    }
  }

  private cancelScheduledRedraw(): void {
    if (this.redrawRafId === null || this.redrawRafId === undefined) return;
    if (typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.redrawRafId);
    }
    this.redrawRafId = null;
  }

  private scheduleRedraw(): void {
    if (this.destroyed || !this.openFlag) return;
    if (typeof requestAnimationFrame !== 'function') {
      this.redrawActiveTab();
      return;
    }
    this.cancelScheduledRedraw();
    this.redrawRafId = requestAnimationFrame(() => {
      this.redrawRafId = null;
      if (this.destroyed || !this.openFlag) return;
      this.redrawActiveTab();
    });
  }

  private attachResizeObserver(): void {
    if (this.resizeObserver || typeof ResizeObserver === 'undefined') return;
    const card = this.el?.querySelector?.('.stevo-card');
    if (!card) return;
    this.resizeObserver = new ResizeObserver(() => {
      if (!this.destroyed && this.openFlag && this.data) {
        this.scheduleRedraw();
      }
    });
    this.resizeObserver.observe(card);
  }

  private detachResizeObserver(): void {
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
  }

  private renderShell(): void {
    this.el.innerHTML = `
      <div class="stevo-card" role="dialog" aria-modal="true" aria-label="Stellar Evolution, Gaia DR3 CMD and Asteroseismology" tabindex="-1">
        <header class="stevo-header">
          <div class="stevo-header-left">
            <span class="stevo-header-icon" aria-hidden="true">${iconSvg('star', 14)}</span>
            <h2 class="stevo-title">Stellar Evolution, Gaia DR3 CMD &amp; Asteroseismology</h2>
            <span class="stevo-status mono" data-slot="status" role="status" aria-live="polite">Ready</span>
          </div>
          <div class="stevo-header-controls">
            <label class="stevo-select-wrap" data-tip-title="Gaia DR3 Cluster Benchmark" data-tip="Switch across 5 calibrated Gaia DR3 open &amp; globular clusters: M67, Pleiades, Hyades, 47 Tucanae, and NGC 6791.">
              <span class="stevo-ctrl-label">Cluster</span>
              <select class="stevo-select" data-slot="preset-select" aria-label="Gaia DR3 Cluster Preset">
                <option value="m67">M67 (4.0 Gyr, Solar)</option>
                <option value="pleiades">Pleiades M45 (115 Myr)</option>
                <option value="hyades">Hyades (650 Myr, +0.15)</option>
                <option value="47_tuc">47 Tucanae (11.8 Gyr, −0.75)</option>
                <option value="ngc6791">NGC 6791 (8.3 Gyr, +0.35)</option>
              </select>
            </label>
            <label class="stevo-select-wrap" data-tip-title="Asteroseismic Target Phase" data-tip="Choose the evolutionary state synthesized in the Kepler/TESS oscillation power spectrum and Bedding+11 classifier.">
              <span class="stevo-ctrl-label">Seismic</span>
              <select class="stevo-select" data-slot="seismic-select" aria-label="Asteroseismic Target Phase">
                <option value="red_clump">Red Clump (He-Core)</option>
                <option value="rgb">Red Giant (H-Shell)</option>
                <option value="subgiant">Subgiant Branch</option>
                <option value="solar">Main Sequence / Solar</option>
              </select>
            </label>
            <button type="button" class="stevo-btn" data-action="export-csv" data-cursor="pointer" data-tip-title="Export Isochrone CSV" data-tip="Download RFC-4180 CSV of the single-age isochrone with Gaia DR3 photometry and Kepler/TESS asteroseismic parameters.">CSV</button>
            <button type="button" class="stevo-btn" data-action="export-latex" data-cursor="pointer" data-tip-title="Export ApJ LaTeX Table" data-tip="Download AASTeX deluxetable* summarizing all 5 Gaia DR3 cluster benchmarks and active asteroseismic diagnostics.">ApJ TeX</button>
            <button type="button" class="stevo-btn" data-action="export-bibtex" data-cursor="pointer" data-tip-title="Export ADS BibTeX" data-tip="Download 9 verified ADS BibTeX references (Hurley+00, Dotter 2016, Choi+16, Gaia DR2/DR3, Kjeldsen &amp; Bedding 1995, Bedding+11, Mosser+14, Chaplin &amp; Miglio 2013).">BibTeX</button>
            <button type="button" class="stevo-close-btn" data-action="close" data-cursor="pointer" aria-label="Close Stellar Evolution and Asteroseismology">
              ${iconSvg('close', 14)}
            </button>
          </div>
        </header>

        <nav class="stevo-tabs" role="tablist" aria-label="Stellar Evolution and Asteroseismology Views">
          <button type="button" id="stevo-tab-cmd" class="stevo-tab-btn active" role="tab" tabindex="0" aria-selected="true" aria-controls="stevo-panel-cmd" data-tab="cmd" data-cursor="pointer">
            1. Gaia DR3 CMD &amp; Isochrone Fit
          </button>
          <button type="button" id="stevo-tab-tracks" class="stevo-tab-btn" role="tab" tabindex="-1" aria-selected="false" aria-controls="stevo-panel-tracks" data-tab="tracks" data-cursor="pointer">
            2. Multi-Mass Evolutionary Tracks
          </button>
          <button type="button" id="stevo-tab-seismo" class="stevo-tab-btn" role="tab" tabindex="-1" aria-selected="false" aria-controls="stevo-panel-seismo" data-tab="seismo" data-cursor="pointer">
            3. Kepler / TESS Asteroseismology
          </button>
          <button type="button" id="stevo-tab-benchmarks" class="stevo-tab-btn" role="tab" tabindex="-1" aria-selected="false" aria-controls="stevo-panel-benchmarks" data-tab="benchmarks" data-cursor="pointer">
            4. Cluster Benchmarks &amp; Stellar Budget
          </button>
        </nav>

        <div class="stevo-body">
          <aside class="stevo-sidebar" aria-label="Isochrone and Stellar Physics Controls">
            <div class="stevo-section-head">Isochrone Parameters</div>

            <div class="stevo-slider-row">
              <div class="stevo-slider-head">
                <span>Cluster Age log<sub>10</sub>(<i>t</i> / Gyr)</span>
                <span class="mono" data-val="age">4.00 Gyr</span>
              </div>
              <input type="range" data-slider="age" min="-2.00" max="1.13" step="0.01" value="0.60" aria-label="Log10 cluster age in Gyr" />
            </div>

            <div class="stevo-slider-row">
              <div class="stevo-slider-head">
                <span>Metallicity [Fe/H]</span>
                <span class="mono" data-val="feh">0.00 dex</span>
              </div>
              <input type="range" data-slider="feh" min="-2.50" max="0.50" step="0.05" value="0.00" aria-label="Metallicity Fe over H in dex" />
            </div>

            <div class="stevo-slider-row">
              <div class="stevo-slider-head">
                <span>Reddening <i>E</i>(<i>B</i> − <i>V</i>)</span>
                <span class="mono" data-val="ebv">0.040 mag</span>
              </div>
              <input type="range" data-slider="ebv" min="0.00" max="0.60" step="0.005" value="0.040" aria-label="Foreground reddening E(B-V)" />
            </div>

            <div class="stevo-section-head">Track &amp; Seismic Target</div>

            <div class="stevo-slider-row">
              <div class="stevo-slider-head">
                <span>Target Mass <i>M</i><sub>init</sub></span>
                <span class="mono" data-val="mass">1.36 M<sub>⊙</sub></span>
              </div>
              <input type="range" data-slider="mass" min="0.50" max="15.0" step="0.05" value="1.36" aria-label="Target initial stellar mass in solar masses" />
            </div>

            <div class="stevo-section-head">Plot Overlays</div>
            <div class="stevo-toggles">
              <label class="stevo-check">
                <input type="checkbox" data-toggle="gaia" checked />
                <span>Gaia DR3 Cluster Members</span>
              </label>
              <label class="stevo-check">
                <input type="checkbox" data-toggle="binary" checked />
                <span>Equal-Mass Binary (−0.753 mag)</span>
              </label>
              <label class="stevo-check">
                <input type="checkbox" data-toggle="radii" checked />
                <span>Constant-Radius Lines (HRD)</span>
              </label>
            </div>

            <div class="stevo-physics-box">
              <div class="stevo-physics-title">Calibrated Scaling Laws</div>
              <div class="stevo-physics-line"><i>A</i><sub>G</sub> = 2.74 <i>E</i>(<i>B</i>−<i>V</i>), <i>E</i>(BP−RP) = 1.34 <i>E</i>(<i>B</i>−<i>V</i>)</div>
              <div class="stevo-physics-line">Δ<i>ν</i> = 135.1 (<i>M</i>/<i>M</i><sub>⊙</sub>)<sup>1/2</sup>(<i>R</i>/<i>R</i><sub>⊙</sub>)<sup>−3/2</sup> μHz</div>
              <div class="stevo-physics-line"><i>ν</i><sub>max</sub> = 3090 (<i>M</i>/<i>M</i><sub>⊙</sub>)(<i>R</i>/<i>R</i><sub>⊙</sub>)<sup>−2</sup>(<i>T</i><sub>eff</sub>/<i>T</i><sub>⊙</sub>)<sup>−1/2</sup> μHz</div>
              <div class="stevo-physics-line">RGB Δ<i>Π</i><sub>1</sub> ≈ 50–95 s, RC Δ<i>Π</i><sub>1</sub> ≈ 240–340 s</div>
            </div>
          </aside>

          <main class="stevo-main">
            <section class="stevo-kpi-strip" data-slot="kpi-strip" aria-label="Stellar Evolution and Asteroseismology Metrics"></section>

            <!-- Tab 1: Gaia DR3 CMD & Theoretical HR Diagram -->
            <section id="stevo-panel-cmd" class="stevo-panel active" role="tabpanel" aria-labelledby="stevo-tab-cmd" aria-hidden="false" data-panel="cmd">
              <div class="stevo-grid-2">
                <div class="stevo-canvas-card">
                  <div class="stevo-card-head">
                    <span class="stevo-card-title">Gaia DR3 CMD: <i>M</i><sub>G</sub> vs. (<i>G</i><sub>BP</sub> − <i>G</i><sub>RP</sub>)</span>
                    <span class="stevo-badge mono" data-slot="badge-cmd">M67, 4.00 Gyr</span>
                  </div>
                  <div class="stevo-canvas-wrap stevo-tall-wrap">
                    <canvas role="img" class="stevo-canvas" data-canvas="cmd" data-cursor="crosshair" aria-label="Stellar Evo color-magnitude diagram plot"></canvas>
                  </div>
                </div>

                <div class="stevo-canvas-card">
                  <div class="stevo-card-head">
                    <span class="stevo-card-title">Theoretical HR Diagram log<sub>10</sub>(<i>L</i>/<i>L</i><sub>⊙</sub>) vs. log<sub>10</sub>(<i>T</i><sub>eff</sub>/K)</span>
                    <span class="stevo-badge mono" data-slot="badge-hrd">MIST / Hurley+00</span>
                  </div>
                  <div class="stevo-canvas-wrap stevo-tall-wrap">
                    <canvas role="img" class="stevo-canvas" data-canvas="hrd" data-cursor="crosshair" aria-label="Stellar Evo hrd plot"></canvas>
                  </div>
                </div>
              </div>
            </section>

            <!-- Tab 2: Multi-Mass Evolutionary Tracks -->
            <section id="stevo-panel-tracks" class="stevo-panel" role="tabpanel" aria-labelledby="stevo-tab-tracks" aria-hidden="true" data-panel="tracks">
              <div class="stevo-grid-2">
                <div class="stevo-canvas-card">
                  <div class="stevo-card-head">
                    <span class="stevo-card-title">Multi-Mass Evolutionary Tracks (0.5 to 15 M<sub>⊙</sub>)</span>
                    <span class="stevo-badge mono" data-slot="badge-tracks">ZAMS / TO / RGB / RC / WD</span>
                  </div>
                  <div class="stevo-canvas-wrap stevo-tall-wrap">
                    <canvas role="img" class="stevo-canvas" data-canvas="tracks" data-cursor="crosshair" aria-label="Stellar Evo tracks plot"></canvas>
                  </div>
                </div>

                <div class="stevo-stack-col">
                  <div class="stevo-canvas-card">
                    <div class="stevo-card-head">
                      <span class="stevo-card-title">Target Star Radius <i>R</i>(<i>t</i>) &amp; Temperature <i>T</i><sub>eff</sub>(<i>t</i>)</span>
                      <span class="stevo-badge mono" data-slot="badge-evo">1.36 M<sub>⊙</sub></span>
                    </div>
                    <div class="stevo-canvas-wrap stevo-half-wrap">
                      <canvas role="img" class="stevo-canvas" data-canvas="evolution" data-cursor="crosshair" aria-label="Stellar Evo evolution plot"></canvas>
                    </div>
                  </div>

                  <div class="stevo-canvas-card">
                    <div class="stevo-card-head">
                      <span class="stevo-card-title">Main-Sequence Lifetime <i>τ</i><sub>MS</sub>(<i>M</i>) Scaling</span>
                      <span class="stevo-badge mono" data-slot="badge-life">0.15–60 M<sub>⊙</sub></span>
                    </div>
                    <div class="stevo-canvas-wrap stevo-half-wrap">
                      <canvas role="img" class="stevo-canvas" data-canvas="lifetime" data-cursor="crosshair" aria-label="Stellar Evo lifetime plot"></canvas>
                    </div>
                  </div>
                </div>
              </div>
            </section>

            <!-- Tab 3: Kepler / TESS Asteroseismology -->
            <section id="stevo-panel-seismo" class="stevo-panel" role="tabpanel" aria-labelledby="stevo-tab-seismo" aria-hidden="true" data-panel="seismo">
              <div class="stevo-grid-2">
                <div class="stevo-canvas-card">
                  <div class="stevo-card-head">
                    <span class="stevo-card-title">Bedding+11 Gravity-Mode Classifier Δ<i>Π</i><sub>1</sub> vs. Δ<i>ν</i></span>
                    <span class="stevo-badge mono" data-slot="badge-dpi">RGB vs. Red Clump</span>
                  </div>
                  <div class="stevo-canvas-wrap stevo-tall-wrap">
                    <canvas role="img" class="stevo-canvas" data-canvas="dpi" data-cursor="crosshair" aria-label="Stellar Evo dpi plot"></canvas>
                  </div>
                </div>

                <div class="stevo-canvas-card">
                  <div class="stevo-card-head">
                    <span class="stevo-card-title">Synthetic Kepler / TESS Oscillation Power Spectrum (<i>l</i> = 0, 1, 2)</span>
                    <span class="stevo-badge mono" data-slot="badge-psd">Lorentzian + Harvey</span>
                  </div>
                  <div class="stevo-canvas-wrap stevo-tall-wrap">
                    <canvas role="img" class="stevo-canvas" data-canvas="psd" data-cursor="crosshair" aria-label="Stellar Evo power spectral density plot"></canvas>
                  </div>
                </div>
              </div>
            </section>

            <!-- Tab 4: Cluster Benchmarks & Stellar Budget -->
            <section id="stevo-panel-benchmarks" class="stevo-panel" role="tabpanel" aria-labelledby="stevo-tab-benchmarks" aria-hidden="true" data-panel="benchmarks">
              <div class="stevo-table-card">
                <div class="stevo-card-head">
                  <span class="stevo-card-title">Curated Gaia DR3 Open &amp; Globular Cluster Benchmarks (Click Row to Load)</span>
                  <span class="stevo-badge mono">5 Clusters</span>
                </div>
                <div class="stevo-table-scroll">
                  <table class="stevo-table">
                    <thead>
                      <tr>
                        <th>Cluster</th>
                        <th>Type</th>
                        <th>Age</th>
                        <th>[Fe/H]</th>
                        <th><i>E</i>(<i>B</i>−<i>V</i>)</th>
                        <th><i>M</i><sub>TO</sub> (<i>M</i><sub>⊙</sub>)</th>
                        <th><i>M</i><sub>G,TO</sub></th>
                        <th>RGB Tip log <i>L</i></th>
                        <th>RC Δ<i>ν</i> (μHz)</th>
                        <th>RC Δ<i>Π</i><sub>1</sub> (s)</th>
                        <th>RGB Δ<i>Π</i><sub>1</sub> (s)</th>
                        <th>CMD RMS</th>
                      </tr>
                    </thead>
                    <tbody data-slot="cluster-table-body"></tbody>
                  </table>
                </div>
              </div>

              <div class="stevo-table-card">
                <div class="stevo-card-head">
                  <span class="stevo-card-title">Target Star Asteroseismic Mass, Radius &amp; Solar Calibration Budget</span>
                  <span class="stevo-badge mono" data-slot="badge-budget">Kjeldsen &amp; Bedding 95</span>
                </div>
                <div class="stevo-table-scroll">
                  <table class="stevo-table">
                    <thead>
                      <tr>
                        <th>Diagnostic Quantity</th>
                        <th>Active Target Star</th>
                        <th>Solar Anchor (1 M<sub>⊙</sub>, 4.6 Gyr)</th>
                        <th>Physical Interpretation</th>
                      </tr>
                    </thead>
                    <tbody data-slot="budget-table-body"></tbody>
                  </table>
                </div>
              </div>
            </section>
          </main>
        </div>
      </div>
    `;

    this.statusEl = this.el.querySelector('[data-slot="status"]');
    this.mainEl = this.el.querySelector('.stevo-main');
    this.presetSelect = this.el.querySelector('[data-slot="preset-select"]');
    this.seismicSelect = this.el.querySelector('[data-slot="seismic-select"]');
    this.kpiStripEl = this.el.querySelector('[data-slot="kpi-strip"]');
    this.clusterTableBodyEl = this.el.querySelector('[data-slot="cluster-table-body"]');
    this.budgetTableBodyEl = this.el.querySelector('[data-slot="budget-table-body"]');

    this.cmdCanvas = this.el.querySelector('[data-canvas="cmd"]');
    this.hrdCanvas = this.el.querySelector('[data-canvas="hrd"]');
    this.tracksCanvas = this.el.querySelector('[data-canvas="tracks"]');
    this.evolutionCanvas = this.el.querySelector('[data-canvas="evolution"]');
    this.lifetimeCanvas = this.el.querySelector('[data-canvas="lifetime"]');
    this.dpiCanvas = this.el.querySelector('[data-canvas="dpi"]');
    this.psdCanvas = this.el.querySelector('[data-canvas="psd"]');
    this.renderColdSkeletons();
  }

  private renderColdSkeletons(): void {
    if (this.kpiStripEl) {
      this.kpiStripEl.innerHTML = `<div style="grid-column:1/-1;">${renderSkeletonCardStack({
        label: 'Loading stellar evolution and asteroseismology metrics',
        cards: [
          { titleWidth: 52, lineWidths: [78], compact: true },
          { titleWidth: 46, lineWidths: [70], compact: true },
        ],
      })}</div>`;
    }
    if (this.clusterTableBodyEl) {
      this.clusterTableBodyEl.innerHTML = `<tr><td colspan="12">${renderSkeletonLines({
        label: 'Loading Gaia DR3 cluster benchmarks',
        widths: [64, 86, 54],
        includeTitle: true,
      })}</td></tr>`;
    }
    if (this.budgetTableBodyEl) {
      this.budgetTableBodyEl.innerHTML = `<tr><td colspan="4">${renderSkeletonLines({
        label: 'Loading asteroseismic calibration budget',
        widths: [58, 82, 48],
        includeTitle: true,
      })}</td></tr>`;
    }
  }

  private renderColdError(message: string): void {
    const safeMsg = escapeHtml(message);
    if (this.kpiStripEl) {
      this.kpiStripEl.innerHTML = `<div class="stevo-kpi" style="grid-column:1/-1;" role="alert"><span class="stevo-kpi-label">Stellar Evolution API Error</span><span class="stevo-kpi-sub">${safeMsg}</span></div>`;
    }
    if (this.clusterTableBodyEl) {
      this.clusterTableBodyEl.innerHTML = `<tr><td colspan="12" style="text-align:center;color:var(--text-muted);padding:12px;">Unable to load Gaia DR3 cluster benchmarks: ${safeMsg}</td></tr>`;
    }
    if (this.budgetTableBodyEl) {
      this.budgetTableBodyEl.innerHTML = `<tr><td colspan="4" style="text-align:center;color:var(--text-muted);padding:12px;">Unable to load asteroseismic calibration budget: ${safeMsg}</td></tr>`;
    }
  }

  private bindEvents(): void {
    this.listenerAbort?.abort();
    this.listenerAbort = new AbortController();
    const { signal } = this.listenerAbort;

    this.backdropClickCleanup?.();
    this.backdropClickCleanup = bindBackdropClickGuard(this.el, () => {
      if (!this.destroyed) this.close();
    });

    this.el
      .querySelector('[data-action="close"]')
      ?.addEventListener('click', () => this.close(), { signal });
    this.el
      .querySelector('[data-action="export-csv"]')
      ?.addEventListener('click', () => void this.handleExport('csv'), { signal });
    this.el
      .querySelector('[data-action="export-latex"]')
      ?.addEventListener('click', () => void this.handleExport('latex'), { signal });
    this.el
      .querySelector('[data-action="export-bibtex"]')
      ?.addEventListener('click', () => void this.handleExport('bibtex'), { signal });

    this.el.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((btn) => {
      btn.addEventListener(
        'click',
        () => {
          if (this.destroyed) return;
          const next = btn.dataset.tab as StellarEvoTabId | undefined;
          if (!next || !VALID_TABS.has(next) || next === this.activeTab) return;
          this.activeTab = next;
          uisfx.play('select');
          this.syncTabButtons();
          this.scheduleRedraw();
        },
        { signal },
      );
    });

    this.presetSelect?.addEventListener(
      'change',
      () => {
        if (this.destroyed || !this.presetSelect) return;
        const id = this.presetSelect.value;
        if (isClusterPresetId(id)) {
          this.applyClusterPreset(id);
        }
      },
      { signal },
    );

    this.seismicSelect?.addEventListener(
      'change',
      () => {
        if (this.destroyed || !this.seismicSelect) return;
        const next = this.seismicSelect.value as SeismicTargetId;
        if (!VALID_SEISMIC_TARGETS.has(next)) return;
        this.seismicTarget = next;
        uisfx.play('select');
        this.scheduleFetch();
      },
      { signal },
    );

    const bindSlider = (
      key: string,
      min: number,
      max: number,
      onChange: (val: number) => void,
    ) => {
      const input = this.el.querySelector<HTMLInputElement>(`[data-slider="${key}"]`);
      if (!input) return;
      input.addEventListener(
        'input',
        () => {
          if (this.destroyed) return;
          const clamped = clampFinite(input.value, min, max);
          if (clamped === null) return;
          onChange(clamped);
          this.syncSliderReadouts();
          this.scheduleFetch();
        },
        { signal },
      );
    };

    bindSlider('age', -2.0, 1.13, (logAge) => {
      this.ageGyr = Math.max(0.01, Math.min(13.5, Math.pow(10, logAge)));
    });
    bindSlider('feh', -2.5, 0.5, (v) => {
      this.feh = v;
    });
    bindSlider('ebv', 0.0, 0.6, (v) => {
      this.ebv = v;
    });
    bindSlider('mass', 0.5, 15.0, (v) => {
      this.targetMass = v;
    });

    const bindToggle = (key: string, onChange: (checked: boolean) => void) => {
      const cb = this.el.querySelector<HTMLInputElement>(`[data-toggle="${key}"]`);
      if (!cb) return;
      cb.addEventListener(
        'change',
        () => {
          if (this.destroyed) return;
          onChange(cb.checked);
          uisfx.play(cb.checked ? 'toggle-on' : 'toggle-off');
          this.scheduleRedraw();
        },
        { signal },
      );
    };

    bindToggle('gaia', (c) => {
      this.showGaiaMembers = c;
    });
    bindToggle('binary', (c) => {
      this.showBinarySeq = c;
    });
    bindToggle('radii', (c) => {
      this.showRadiusLines = c;
    });

    const activateClusterRow = (target: EventTarget | null) => {
      if (this.destroyed) return;
      const tr = (target as HTMLElement | null)?.closest?.<HTMLTableRowElement>('tr[data-preset]');
      if (!tr) return;
      const pid = tr.dataset.preset;
      if (pid && isClusterPresetId(pid)) {
        this.applyClusterPreset(pid);
      }
    };
    this.clusterTableBodyEl?.addEventListener(
      'click',
      (e) => {
        activateClusterRow(e.target);
      },
      { signal },
    );
    this.clusterTableBodyEl?.addEventListener('keydown', (e: KeyboardEvent) => {
      if (e.key === 'Enter' || e.key === ' ') {
        const tr = (e.target as HTMLElement | null)?.closest?.<HTMLTableRowElement>('tr[data-preset]');
        if (!tr) return;
        e.preventDefault();
        activateClusterRow(tr);
      }
    }, { signal });

    this.syncSliderInputs();
  }

  private applyClusterPreset(id: GaiaClusterPresetId): void {
    if (!isClusterPresetId(id)) return;
    const def = CLUSTER_DEFAULTS[id];
    this.preset = id;
    this.ageGyr = def.ageGyr;
    this.feh = def.feh;
    this.ebv = def.ebv;
    this.targetMass = def.targetMass;
    this.seismicTarget = def.seismicTarget;
    if (this.presetSelect) this.presetSelect.value = id;
    if (this.seismicSelect) this.seismicSelect.value = def.seismicTarget;
    this.syncSliderInputs();
    uisfx.play('select');
    this.scheduleFetch();
  }

  private syncSliderInputs(): void {
    const setVal = (key: string, val: number) => {
      if (!Number.isFinite(val)) return;
      const el = this.el.querySelector<HTMLInputElement>(`[data-slider="${key}"]`);
      if (el) el.value = String(val);
    };
    const safeAge = Number.isFinite(this.ageGyr) ? Math.max(0.01, Math.min(13.5, this.ageGyr)) : 4.0;
    setVal('age', Math.log10(safeAge));
    setVal('feh', this.feh);
    setVal('ebv', this.ebv);
    setVal('mass', this.targetMass);
    this.syncSliderReadouts();
  }

  private syncSliderReadouts(): void {
    const setHtml = (key: string, html: string) => {
      const el = this.el.querySelector<HTMLElement>(`[data-val="${key}"]`);
      if (el) el.innerHTML = html;
    };
    setHtml('age', formatAgeLabel(this.ageGyr));
    setHtml('feh', `${formatSigned(this.feh, 2)} dex`);
    setHtml('ebv', `${safeFixed(this.ebv, 3)} mag`);
    setHtml('mass', `${safeFixed(this.targetMass, 2)} M<sub>⊙</sub>`);
  }

  private syncTabButtons(): void {
    syncRovingTablistState(
      Array.from(this.el.querySelectorAll<HTMLButtonElement>('[data-tab]')),
      (btn) => btn.dataset.tab === this.activeTab,
    );
    this.el.querySelectorAll<HTMLElement>('[data-panel]').forEach((panel) => {
      const active = panel.dataset.panel === this.activeTab;
      panel.classList.toggle('active', active);
      panel.setAttribute('aria-hidden', String(!active));
    });
  }

  private scheduleFetch(): void {
    if (this.destroyed) return;
    if (this.fetchTimer !== null && this.fetchTimer !== undefined) {
      if (typeof window !== 'undefined' && typeof window.clearTimeout === 'function') {
        window.clearTimeout(this.fetchTimer);
      } else {
        clearTimeout(this.fetchTimer);
      }
      this.fetchTimer = null;
    }
    const schedule =
      typeof window !== 'undefined' && typeof window.setTimeout === 'function'
        ? window.setTimeout.bind(window)
        : setTimeout;
    this.fetchTimer = schedule(() => {
      this.fetchTimer = null;
      if (this.destroyed) return;
      void this.refreshAll(false);
    }, 85) as unknown as number;
  }

  private buildPayload(): Record<string, unknown> {
    return {
      preset: this.preset,
      age_gyr: Number.isFinite(this.ageGyr) ? Math.max(0.01, Math.min(13.5, this.ageGyr)) : 4.0,
      feh: Number.isFinite(this.feh) ? Math.max(-2.5, Math.min(0.5, this.feh)) : 0.0,
      ebv: Number.isFinite(this.ebv) ? Math.max(0.0, Math.min(0.6, this.ebv)) : 0.04,
      target_mass_msun: Number.isFinite(this.targetMass)
        ? Math.max(0.5, Math.min(15.0, this.targetMass))
        : 1.36,
      seismic_target: VALID_SEISMIC_TARGETS.has(this.seismicTarget)
        ? this.seismicTarget
        : 'red_clump',
    };
  }

  private async refreshAll(loadBenchmarks: boolean): Promise<void> {
    if (this.destroyed) return;
    this.abortCtrl?.abort();
    const ctrl = new AbortController();
    this.abortCtrl = ctrl;
    const seq = (Number.isFinite(this.reqSeq) ? this.reqSeq : 0) + 1;
    this.reqSeq = seq;
    if (this.statusEl) this.statusEl.textContent = 'Computing…';
    this.mainEl?.setAttribute('aria-busy', 'true');
    if (!this.data) {
      this.renderColdSkeletons();
    }
    try {
      const promises: Promise<Response>[] = [
        fetch(`${API_BASE}/api/stellar-evo/analyze`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: ctrl.signal,
          body: JSON.stringify(this.buildPayload()),
        }),
      ];
      if (loadBenchmarks || !this.benchmarks) {
        promises.push(fetch(`${API_BASE}/api/stellar-evo/benchmarks`, { signal: ctrl.signal }));
      }
      const resps = await Promise.all(promises);
      if (ctrl.signal.aborted || seq !== this.reqSeq || this.destroyed) return;
      if (!resps[0].ok) {
        throw new Error(`Analyze HTTP ${resps[0].status}`);
      }
      const data = (await resps[0].json()) as StellarEvoResult;
      if (ctrl.signal.aborted || seq !== this.reqSeq || this.destroyed) return;
      if (!data || typeof data !== 'object' || !Array.isArray(data.isochrone)) {
        throw new Error('Invalid stellar evolution response payload');
      }
      let benchmarks: StellarEvoBenchmarksBundle | undefined;
      if (resps[1] && resps[1].ok) {
        try {
          const parsed = (await resps[1].json()) as StellarEvoBenchmarksBundle;
          if (parsed && typeof parsed === 'object' && Array.isArray(parsed.seismic_giants)) {
            benchmarks = parsed;
          }
        } catch {
          // Non-fatal: keep existing benchmark bundle if auxiliary JSON parse fails
        }
      }
      if (ctrl.signal.aborted || seq !== this.reqSeq || this.destroyed) return;
      this.data = data;
      if (benchmarks) this.benchmarks = benchmarks;
      if (this.statusEl) {
        this.statusEl.textContent = `${this.data.isochrone.length} pts, ${safeFixed(this.data.elapsed_ms, 1)} ms`;
      }
      this.renderKpis();
      this.renderBadges();
      this.renderBenchmarkTables();
      this.redrawActiveTab();
    } catch (err) {
      if (
        ctrl.signal.aborted ||
        (err as { name?: string })?.name === 'AbortError' ||
        seq !== this.reqSeq ||
        this.destroyed
      ) {
        return;
      }
      if (this.statusEl) this.statusEl.textContent = 'Error';
      const msg = err instanceof Error ? err.message : String(err);
      if (!this.data) {
        this.renderColdError(msg);
      }
      this.opts?.onNotify?.('Stellar Evolution API Error', msg);
    } finally {
      if (this.abortCtrl === ctrl) {
        this.abortCtrl = null;
        this.mainEl?.setAttribute('aria-busy', 'false');
      }
    }
  }

  private async handleExport(format: 'csv' | 'latex' | 'bibtex'): Promise<void> {
    if (this.destroyed || !VALID_EXPORT_FORMATS.has(format)) return;
    this.exportAbortCtrl?.abort();
    const ctrl = new AbortController();
    this.exportAbortCtrl = ctrl;
    try {
      const resp = await fetch(`${API_BASE}/api/stellar-evo/export`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: ctrl.signal,
        body: JSON.stringify({
          format,
          params: this.buildPayload(),
        }),
      });
      if (ctrl.signal.aborted || this.destroyed) return;
      if (!resp.ok) throw new Error(`Export HTTP ${resp.status}`);
      const json = (await resp.json()) as { filename?: unknown; content?: unknown; format?: unknown };
      if (ctrl.signal.aborted || this.destroyed) return;
      if (
        !json ||
        typeof json !== 'object' ||
        typeof json.content !== 'string' ||
        json.content.length === 0 ||
        typeof json.filename !== 'string' ||
        json.filename.length === 0
      ) {
        throw new Error('Invalid export payload');
      }
      const fmtLabel =
        typeof json.format === 'string' && json.format.trim().length > 0
          ? json.format.toUpperCase()
          : format.toUpperCase();
      const mime =
        format === 'csv'
          ? 'text/csv;charset=utf-8'
          : 'text/plain;charset=utf-8';
      downloadTextFile(json.content, json.filename, mime);
      uisfx.play('click');
      if (this.openFlag && !this.destroyed) {
        this.opts?.onNotify?.(`Exported ${json.filename}`, `Stellar Evolution (${fmtLabel})`);
      }
    } catch (err) {
      if (
        ctrl.signal.aborted ||
        (err as { name?: string })?.name === 'AbortError' ||
        this.destroyed ||
        !this.openFlag
      ) {
        return;
      }
      this.opts?.onNotify?.('Export failed', err instanceof Error ? err.message : String(err));
    } finally {
      if (this.exportAbortCtrl === ctrl) {
        this.exportAbortCtrl = null;
      }
    }
  }

  private renderBadges(): void {
    const d = this.data;
    if (!d) return;
    const setBadge = (slot: string, html: string) => {
      const el = this.el?.querySelector<HTMLElement>(`[data-slot="${slot}"]`);
      if (el) el.innerHTML = html;
    };
    setBadge('badge-cmd', `${escapeHtml(d.preset_name ?? '')}, ${formatAgeLabel(d.age_gyr)}`);
    setBadge('badge-hrd', `[Fe/H] = ${formatSigned(d.feh, 2)}, Z = ${safeFixed(d.z_metal, 4)}`);
    setBadge('badge-tracks', `[Fe/H] = ${formatSigned(d.feh, 2)}, 0.5–15 M<sub>⊙</sub>`);
    setBadge(
      'badge-evo',
      `${safeFixed(d.target_mass_msun, 2)} M<sub>⊙</sub>, <i>τ</i><sub>MS</sub> = ${formatAgeLabel(d.target_track?.tau_ms_gyr)}`,
    );
    setBadge('badge-life', `1 M<sub>⊙</sub>: 10.0 Gyr, 8 M<sub>⊙</sub>: 32 Myr`);
    const st = d.asteroseismology?.star;
    if (!st) return;
    setBadge(
      'badge-dpi',
      st.has_mixed_modes
        ? `Δ<i>Π</i><sub>1</sub> = ${safeFixed(st.delta_pi1_s, 0)} s, Δ<i>ν</i> = ${safeFixed(st.delta_nu_uhz, 2)} μHz`
        : `Solar / MS Pure p-Mode`,
    );
    setBadge(
      'badge-psd',
      `<i>ν</i><sub>max</sub> = ${safeFixed(st.nu_max_uhz, 1)} μHz, Δ<i>ν</i> = ${safeFixed(st.delta_nu_uhz, 2)} μHz`,
    );
  }

  private renderKpis(): void {
    const d = this.data;
    if (!d || !this.kpiStripEl) return;
    const st = d.asteroseismology?.star;
    const hasMixed = Boolean(st?.has_mixed_modes);
    const dpiVal = st?.delta_pi1_s;
    const dpiStr = hasMixed ? `${safeFixed(dpiVal, 1)} s` : 'Pure p-Mode';
    const dpiSub = hasMixed
      ? Number.isFinite(dpiVal) && dpiVal > 200
        ? 'He-Core Red Clump'
        : 'H-Shell RGB / SGB'
      : 'No g-Mode Coupling';
    const dpiClass = hasMixed && Number.isFinite(dpiVal) && dpiVal > 200 ? 'stevo-kpi-good' : 'stevo-kpi-accent';

    this.kpiStripEl.innerHTML = `
      <div class="stevo-kpi stevo-kpi-accent">
        <span class="stevo-kpi-label">Turnoff Mass <i>M</i><sub>TO</sub></span>
        <span class="stevo-kpi-val mono">${safeFixed(d.turnoff_mass_msun, 2)} M<sub>⊙</sub></span>
        <span class="stevo-kpi-sub mono">${safeRound(d.turnoff_teff_k)} K, <i>M</i><sub>G</sub> ${safeFixed(d.turnoff_m_g_obs, 2)}</span>
      </div>
      <div class="stevo-kpi">
        <span class="stevo-kpi-label">Isochrone Age &amp; [Fe/H]</span>
        <span class="stevo-kpi-val mono">${formatAgeLabel(d.age_gyr)}</span>
        <span class="stevo-kpi-sub mono">[Fe/H] ${formatSigned(d.feh, 2)}, <i>A</i><sub>G</sub> ${safeFixed(d.a_g_mag, 2)}</span>
      </div>
      <div class="stevo-kpi">
        <span class="stevo-kpi-label">RGB Tip &amp; Red Clump</span>
        <span class="stevo-kpi-val mono">log <i>L</i> ${safeFixed(d.rgb_tip_log_lum, 2)}</span>
        <span class="stevo-kpi-sub mono">RC <i>M</i><sub>G</sub> ${safeFixed(d.red_clump_m_g_obs, 2)}, RMS ${safeFixed(d.cmd_rms_mag, 2)}</span>
      </div>
      <div class="stevo-kpi">
        <span class="stevo-kpi-label">Seismic Large Sep. Δ<i>ν</i></span>
        <span class="stevo-kpi-val mono">${safeFixed(st?.delta_nu_uhz, 2)} μHz</span>
        <span class="stevo-kpi-sub mono"><i>δν</i><sub>02</sub> = ${safeFixed(d.asteroseismology?.small_sep_d02_uhz, 2)} μHz</span>
      </div>
      <div class="stevo-kpi">
        <span class="stevo-kpi-label">Peak Power Freq. <i>ν</i><sub>max</sub></span>
        <span class="stevo-kpi-val mono">${safeFixed(st?.nu_max_uhz, 1)} μHz</span>
        <span class="stevo-kpi-sub mono"><i>R</i> = ${safeFixed(st?.radius_rsun, 2)} R<sub>⊙</sub>, log <i>g</i> ${safeFixed(st?.log_g, 2)}</span>
      </div>
      <div class="stevo-kpi ${dpiClass}">
        <span class="stevo-kpi-label">Period Spacing Δ<i>Π</i><sub>1</sub></span>
        <span class="stevo-kpi-val mono">${dpiStr}</span>
        <span class="stevo-kpi-sub">${dpiSub}</span>
      </div>
    `;
  }

  private renderBenchmarkTables(): void {
    const d = this.data;
    if (!d) return;
    if (this.clusterTableBodyEl) {
      const comparison = Array.isArray(d.cluster_comparison) ? d.cluster_comparison : [];
      this.clusterTableBodyEl.innerHTML = comparison
        .map((row) => {
          const active = row.preset_id === d.preset_id ? 'stevo-row-highlight' : '';
          return `
          <tr class="stevo-bench-click ${active}" data-preset="${escapeHtml(row.preset_id)}" data-cursor="pointer" tabindex="0" role="button" aria-pressed="${Boolean(active)}">
            <td><strong>${escapeHtml(row.name ?? '')}</strong></td>
            <td>${escapeHtml(row.cluster_type ?? '')}</td>
            <td class="mono">${formatAgeLabel(row.age_gyr)}</td>
            <td class="mono">${formatSigned(row.feh, 2)}</td>
            <td class="mono">${safeFixed(row.ebv, 3)}</td>
            <td class="mono"><strong>${safeFixed(row.turnoff_mass_msun, 2)}</strong></td>
            <td class="mono">${safeFixed(row.turnoff_m_g, 2)}</td>
            <td class="mono">${safeFixed(row.rgb_tip_log_lum, 2)}</td>
            <td class="mono">${safeFixed(row.rc_delta_nu_uhz, 2)}</td>
            <td class="mono stevo-sig-good"><strong>${safeFixed(row.rc_delta_pi1_s, 0)}</strong></td>
            <td class="mono stevo-sig-warn"><strong>${safeFixed(row.rgb_delta_pi1_s, 0)}</strong></td>
            <td class="mono">${safeFixed(row.cmd_rms_mag, 3)}</td>
          </tr>
        `;
        })
        .join('');
    }

    if (!this.budgetTableBodyEl) return;
    const seismo = d.asteroseismology;
    const st = seismo?.star;
    if (!seismo || !st) {
      this.budgetTableBodyEl.innerHTML = '';
      return;
    }
    const rows: Array<[string, string, string, string]> = [
      [
        'Evolutionary Phase',
        `<strong>${escapeHtml(st.phase_label ?? '')}</strong>`,
        'Main Sequence (G2V)',
        escapeHtml(seismo.evolution_class ?? ''),
      ],
      [
        'Mass <i>M</i> / Seismic <i>M</i><sub>seis</sub>',
        `${safeFixed(st.current_mass_msun, 3)} M<sub>⊙</sub> (seis: ${safeFixed(seismo.seismic_mass_msun, 3)} M<sub>⊙</sub>)`,
        '1.000 M<sub>⊙</sub>',
        'Kjeldsen &amp; Bedding (1995) direct vs. inverse scaling',
      ],
      [
        'Radius <i>R</i> / Seismic <i>R</i><sub>seis</sub>',
        `${safeFixed(st.radius_rsun, 3)} R<sub>⊙</sub> (seis: ${safeFixed(seismo.seismic_radius_rsun, 3)} R<sub>⊙</sub>)`,
        `${safeFixed(d.solar_check_radius_rsun, 3)} R<sub>⊙</sub>`,
        'Exact acoustic density radius scaling',
      ],
      [
        'Effective Temperature <i>T</i><sub>eff</sub>',
        `${safeRound(st.teff_k)} K (log <i>g</i> = ${safeFixed(st.log_g, 2)})`,
        `${safeRound(d.solar_check_teff_k)} K (log <i>g</i> = 4.44)`,
        'IAU 2015 solar anchor: 5772 K at 4.6 Gyr',
      ],
      [
        'Large Separation Δ<i>ν</i>',
        `<strong>${safeFixed(st.delta_nu_uhz, 2)} μHz</strong> (<i>δν</i><sub>02</sub> = ${safeFixed(seismo.small_sep_d02_uhz, 2)} μHz)`,
        `${safeFixed(d.solar_check_delta_nu_uhz, 2)} μHz`,
        'Probes mean stellar density ⟨<i>ρ</i>⟩<sup>1/2</sup>',
      ],
      [
        'Max Power Frequency <i>ν</i><sub>max</sub>',
        `<strong>${safeFixed(st.nu_max_uhz, 1)} μHz</strong> (<i>ν</i><sub>ac</sub> = ${safeFixed(seismo.acoustic_cutoff_uhz, 1)} μHz)`,
        `${safeFixed(d.solar_check_nu_max_uhz, 1)} μHz`,
        'Probes surface gravity <i>g</i> <i>T</i><sub>eff</sub><sup>−1/2</sup>',
      ],
      [
        'Gravity Period Spacing Δ<i>Π</i><sub>1</sub>',
        st.has_mixed_modes ? `<strong>${safeFixed(st.delta_pi1_s, 1)} s</strong>` : 'N/A (Pure p-mode)',
        'N/A (Pure p-mode)',
        'Bedding+11: RGB 50–95 s cleanly separated from RC 240–340 s',
      ],
      [
        'Gaia DR3 Photometry (<i>M</i><sub>G</sub>, BP−RP)',
        `<i>M</i><sub>G</sub> = ${safeFixed(st.m_g_obs, 2)}, BP−RP = ${safeFixed(st.bp_rp_obs, 2)}`,
        '<i>M</i><sub>G</sub> = 4.67, BP−RP = 0.82',
        `Extinction <i>A</i><sub>G</sub> = ${safeFixed(d.a_g_mag, 3)}, <i>E</i>(BP−RP) = ${safeFixed(d.e_bp_rp_mag, 3)}`,
      ],
    ];

    this.budgetTableBodyEl.innerHTML = rows
      .map(
        ([q, v1, v2, note]) => `
          <tr>
            <td><strong>${q}</strong></td>
            <td class="mono">${v1}</td>
            <td class="mono">${v2}</td>
            <td>${note}</td>
          </tr>
        `,
      )
      .join('');
  }

  private redrawActiveTab(): void {
    if (this.destroyed || !this.data) return;
    if (this.activeTab === 'cmd') {
      this.drawCmdCanvas();
      this.drawHrdCanvas();
    } else if (this.activeTab === 'tracks') {
      this.drawTracksCanvas();
      this.drawEvolutionCanvas();
      this.drawLifetimeCanvas();
    } else if (this.activeTab === 'seismo') {
      this.drawDeltaPiCanvas();
      this.drawPsdCanvas();
    }
  }

  // ==========================================================================
  // Tab 1 Left: Gaia DR3 Color-Magnitude Diagram M_G vs (G_BP - G_RP)
  // ==========================================================================
  private drawCmdCanvas(): void {
    const d = this.data;
    if (!d || !this.cmdCanvas) return;
    const setup = setupHiDpiCanvas(this.cmdCanvas);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const t = getPlotTheme();

    ctx.fillStyle = t.panelBg;
    ctx.fillRect(0, 0, w, h);

    const pad = { l: 56, r: 22, t: 22, b: 44 };
    const pw = w - pad.l - pad.r;
    const ph = h - pad.t - pad.b;
    if (pw <= 0 || ph <= 0) return;

    const xMin = -0.6;
    const xMax = 3.6;
    // Brighter stars at top (inverted M_G axis: -4.5 at top to +15.0 at bottom)
    const yBright = -4.5;
    const yFaint = 15.0;

    const toX = (c: number) => pad.l + ((c - xMin) / (xMax - xMin)) * pw;
    const toY = (mg: number) => pad.t + ((mg - yBright) / (yFaint - yBright)) * ph;

    // Grid
    ctx.strokeStyle = t.grid;
    ctx.lineWidth = 1;
    for (let c = 0.0; c <= 3.5; c += 0.5) {
      const gx = toX(c);
      ctx.beginPath();
      ctx.moveTo(gx, pad.t);
      ctx.lineTo(gx, pad.t + ph);
      ctx.stroke();
    }
    for (let mg = -4; mg <= 14; mg += 2) {
      const gy = toY(mg);
      ctx.beginPath();
      ctx.moveTo(pad.l, gy);
      ctx.lineTo(pad.l + pw, gy);
      ctx.stroke();
    }

    // Clip plot region
    ctx.save();
    ctx.beginPath();
    ctx.rect(pad.l, pad.t, pw, ph);
    ctx.clip();

    // 1. Digitized Gaia DR3 cluster members
    if (this.showGaiaMembers && Array.isArray(d.gaia_members)) {
      for (const star of d.gaia_members) {
        if (!star || !isFinitePoint(star.bp_rp_obs, star.m_g_obs)) continue;
        const sx = toX(star.bp_rp_obs);
        const sy = toY(star.m_g_obs);
        if (sx < pad.l - 4 || sx > pad.l + pw + 4 || sy < pad.t - 4 || sy > pad.t + ph + 4) {
          continue;
        }
        ctx.beginPath();
        if (star.population === 'RC') {
          ctx.fillStyle = t.isLight ? 'rgba(190, 18, 60, 0.72)' : 'rgba(251, 113, 133, 0.78)';
          ctx.arc(sx, sy, 3.2, 0, Math.PI * 2);
        } else if (star.population === 'BSS') {
          ctx.fillStyle = t.isLight ? 'rgba(29, 78, 216, 0.80)' : 'rgba(96, 165, 250, 0.90)';
          ctx.arc(sx, sy, 3.3, 0, Math.PI * 2);
        } else if (star.population === 'WD') {
          ctx.fillStyle = t.isLight ? 'rgba(15, 118, 110, 0.78)' : 'rgba(45, 212, 191, 0.85)';
          ctx.arc(sx, sy, 2.8, 0, Math.PI * 2);
        } else if (star.population === 'Binary') {
          ctx.fillStyle = t.isLight ? 'rgba(180, 83, 9, 0.55)' : 'rgba(245, 158, 11, 0.60)';
          ctx.arc(sx, sy, 2.4, 0, Math.PI * 2);
        } else {
          ctx.fillStyle = t.isLight ? 'rgba(30, 41, 59, 0.42)' : 'rgba(226, 232, 240, 0.46)';
          ctx.arc(sx, sy, 2.3, 0, Math.PI * 2);
        }
        ctx.fill();
      }
    }

    // 2. Equal-mass binary sequence (-0.753 mag) along Main Sequence
    const isoPts = Array.isArray(d.isochrone) ? d.isochrone : [];
    if (this.showBinarySeq) {
      const msPts = isoPts.filter(
        (p) =>
          p &&
          isFinitePoint(p.bp_rp_obs, p.m_g_binary) &&
          (p.phase === 'zams' || p.phase === 'main_sequence' || p.phase === 'turnoff'),
      );
      if (msPts.length > 2) {
        ctx.save();
        ctx.strokeStyle = t.amber;
        ctx.lineWidth = 1.5;
        ctx.setLineDash([5, 4]);
        ctx.beginPath();
        msPts.forEach((p, idx) => {
          const x = toX(p.bp_rp_obs);
          const y = toY(p.m_g_binary);
          if (idx === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        });
        ctx.stroke();
        ctx.restore();
      }
    }

    // 3. Phase-colored single-age isochrone (split WD cooling sequence from stellar branch)
    const drawPhaseSegments = (pts: StellarStatePoint[], width: number) => {
      for (let i = 1; i < pts.length; i++) {
        const a = pts[i - 1];
        const b = pts[i];
        if (!a || !b) continue;
        if (!isFinitePoint(a.bp_rp_obs, a.m_g_obs) || !isFinitePoint(b.bp_rp_obs, b.m_g_obs)) {
          continue;
        }
        // Do not connect AGB tip directly across to WD sequence
        if (a.phase !== 'white_dwarf' && b.phase === 'white_dwarf') continue;
        // Soft jump between RGB tip and Red Clump (He flash)
        const isFlashJump = a.phase === 'rgb' && b.phase === 'red_clump';
        ctx.save();
        ctx.strokeStyle = phaseColor(b.phase, t);
        ctx.lineWidth = isFlashJump ? 1.1 : width;
        if (isFlashJump) ctx.setLineDash([3, 4]);
        ctx.beginPath();
        ctx.moveTo(toX(a.bp_rp_obs), toY(a.m_g_obs));
        ctx.lineTo(toX(b.bp_rp_obs), toY(b.m_g_obs));
        ctx.stroke();
        ctx.restore();
      }
    };
    drawPhaseSegments(isoPts, 2.5);

    // 4. Turnoff marker
    if (isFinitePoint(d.turnoff_bp_rp_obs, d.turnoff_m_g_obs)) {
      const tx = toX(d.turnoff_bp_rp_obs);
      const ty = toY(d.turnoff_m_g_obs);
      ctx.fillStyle = t.accent;
      ctx.strokeStyle = t.panelBg;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(tx, ty, 5.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      drawMathText(
        ctx,
        `TO (${safeFixed(d.turnoff_mass_msun, 2)} M_{⊙})`,
        Math.max(pad.l + 96, tx - 10),
        Math.max(pad.t + 16, ty + 14),
        { align: 'right', size: 10.5, weight: 600, color: t.accent, family: UI_SANS },
      );
    }

    // 5. Reddening vector arrow in top-right (scaled to E(B-V)=0.30 reference or active E(B-V))
    const refEbv = Math.max(0.25, Number.isFinite(d.ebv) ? d.ebv : 0.0);
    const rx0 = toX(2.45);
    const ry0 = toY(-2.3);
    const rx1 = toX(2.45 + 1.34 * refEbv);
    const ry1 = toY(-2.3 + 2.74 * refEbv);
    ctx.strokeStyle = t.rose;
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.moveTo(rx0, ry0);
    ctx.lineTo(rx1, ry1);
    ctx.stroke();
    // Arrowhead
    const ang = Math.atan2(ry1 - ry0, rx1 - rx0);
    ctx.fillStyle = t.rose;
    ctx.beginPath();
    ctx.moveTo(rx1, ry1);
    ctx.lineTo(rx1 - 7 * Math.cos(ang - 0.4), ry1 - 7 * Math.sin(ang - 0.4));
    ctx.lineTo(rx1 - 7 * Math.cos(ang + 0.4), ry1 - 7 * Math.sin(ang + 0.4));
    ctx.closePath();
    ctx.fill();
    drawMathText(
      ctx,
      `A_{G} / E(BP−RP) = 2.04`,
      rx0 - 6,
      ry0 - 10,
      { size: 9.8, weight: 600, color: t.rose, family: UI_SANS },
    );

    ctx.restore();

    // Axes border
    ctx.strokeStyle = t.border;
    ctx.lineWidth = 1.1;
    ctx.strokeRect(pad.l, pad.t, pw, ph);

    // Tick labels
    ctx.fillStyle = t.textMuted;
    ctx.font = `10.5px ${UI_SANS}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (let c = -0.5; c <= 3.5; c += 0.5) {
      const gx = toX(c);
      if (gx < pad.l - 2 || gx > pad.l + pw + 2) continue;
      ctx.fillText(c.toFixed(1), gx, pad.t + ph + 6);
    }
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (let mg = -4; mg <= 14; mg += 2) {
      ctx.fillText(String(mg), pad.l - 7, toY(mg));
    }

    // Axis titles
    drawMathText(ctx, 'G_{BP} − G_{RP}  (mag)', pad.l + pw * 0.5, h - 10, {
      align: 'center',
      baseline: 'bottom',
      size: 11.5,
      weight: 600,
      color: t.textSec,
      family: UI_SANS,
    });
    ctx.save();
    ctx.translate(15, pad.t + ph * 0.5);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'M_{G}  (mag, brighter up)', 0, 0, {
      align: 'center',
      baseline: 'middle',
      size: 11.5,
      weight: 600,
      color: t.textSec,
      family: UI_SANS,
    });
    ctx.restore();

    // Compact legend box (bottom-left inside plot)
    const legItems: Array<[string, string, boolean]> = [
      ['Main Sequence', t.cyan, false],
      ['Subgiant / RGB', t.orange, false],
      ['Red Clump / HB', t.rose, false],
      ['White Dwarfs', t.teal, false],
      ['Equal-Mass Binary', t.amber, true],
    ];
    const lx = pad.l + 10;
    const ly = pad.t + ph - 92;
    ctx.fillStyle = t.isLight ? 'rgba(255,255,255,0.88)' : 'rgba(9,11,16,0.84)';
    ctx.strokeStyle = t.border;
    ctx.lineWidth = 1;
    ctx.fillRect(lx, ly, 134, 84);
    ctx.strokeRect(lx, ly, 134, 84);
    legItems.forEach(([lbl, col, dashed], idx) => {
      const y = ly + 12 + idx * 15;
      ctx.save();
      ctx.strokeStyle = col;
      ctx.lineWidth = 2.2;
      if (dashed) ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.moveTo(lx + 8, y);
      ctx.lineTo(lx + 24, y);
      ctx.stroke();
      ctx.restore();
      ctx.fillStyle = t.textSec;
      ctx.font = `10px ${UI_SANS}`;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(lbl, lx + 30, y);
    });
  }

  // ==========================================================================
  // Tab 1 Right: Theoretical HR Diagram log(L/Lsun) vs log(Teff/K)
  // ==========================================================================
  private drawHrdCanvas(): void {
    const d = this.data;
    if (!d || !this.hrdCanvas) return;
    const setup = setupHiDpiCanvas(this.hrdCanvas);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const t = getPlotTheme();

    ctx.fillStyle = t.panelBg;
    ctx.fillRect(0, 0, w, h);

    const pad = { l: 56, r: 22, t: 22, b: 44 };
    const pw = w - pad.l - pad.r;
    const ph = h - pad.t - pad.b;
    if (pw <= 0 || ph <= 0) return;

    // Hotter to the left (log10 Teff from 4.65 down to 3.45)
    const ltHot = 4.65;
    const ltCool = 3.45;
    const llMin = -4.2;
    const llMax = 5.5;

    const toX = (lt: number) => pad.l + ((ltHot - lt) / (ltHot - ltCool)) * pw;
    const toY = (ll: number) => pad.t + ((llMax - ll) / (llMax - llMin)) * ph;

    // Grid
    ctx.strokeStyle = t.grid;
    ctx.lineWidth = 1;
    for (let lt = 3.5; lt <= 4.6; lt += 0.2) {
      const gx = toX(lt);
      ctx.beginPath();
      ctx.moveTo(gx, pad.t);
      ctx.lineTo(gx, pad.t + ph);
      ctx.stroke();
    }
    for (let ll = -4; ll <= 5; ll += 1) {
      const gy = toY(ll);
      ctx.beginPath();
      ctx.moveTo(pad.l, gy);
      ctx.lineTo(pad.l + pw, gy);
      ctx.stroke();
    }

    ctx.save();
    ctx.beginPath();
    ctx.rect(pad.l, pad.t, pw, ph);
    ctx.clip();

    // 1. Constant-radius iso-lines: log L = 2 log R + 4 (log Teff - log Teff_sun)
    if (this.showRadiusLines) {
      const logTsun = Math.log10(5772.0);
      const radii = [0.01, 0.1, 1.0, 10.0, 100.0];
      ctx.save();
      ctx.strokeStyle = t.isLight ? 'rgba(71, 85, 105, 0.26)' : 'rgba(148, 163, 184, 0.24)';
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 4]);
      for (const r of radii) {
        const logR = Math.log10(r);
        const yHot = 2 * logR + 4 * (ltHot - logTsun);
        const yCool = 2 * logR + 4 * (ltCool - logTsun);
        ctx.beginPath();
        ctx.moveTo(toX(ltHot), toY(yHot));
        ctx.lineTo(toX(ltCool), toY(yCool));
        ctx.stroke();

        // Label along line inside plot
        const labelLt = r < 0.05 ? 4.30 : r < 0.5 ? 4.10 : r <= 1.5 ? 3.92 : r <= 15 ? 3.72 : 3.58;
        const labelLl = 2 * logR + 4 * (labelLt - logTsun);
        if (labelLl > llMin + 0.3 && labelLl < llMax - 0.3) {
          drawMathText(ctx, `${r} R_{⊙}`, toX(labelLt), toY(labelLl) - 7, {
            size: 9.2,
            color: t.textMuted,
            family: UI_SANS,
          });
        }
      }
      ctx.restore();
    }

    // 2. Faint background evolutionary tracks
    for (const tr of Array.isArray(d.tracks) ? d.tracks : []) {
      if (!tr || !Array.isArray(tr.points)) continue;
      ctx.strokeStyle = t.isLight ? 'rgba(71, 85, 105, 0.24)' : 'rgba(148, 163, 184, 0.22)';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      let started = false;
      for (let i = 0; i < tr.points.length; i++) {
        const p = tr.points[i];
        if (!p || p.phase === 'white_dwarf') {
          if (p?.phase === 'white_dwarf') break;
          continue;
        }
        if (!isFinitePoint(p.log10_teff, p.log10_lum)) continue;
        const x = toX(p.log10_teff);
        const y = toY(p.log10_lum);
        if (!started) {
          ctx.moveTo(x, y);
          started = true;
        } else {
          ctx.lineTo(x, y);
        }
      }
      ctx.stroke();
    }

    // 3. Active single-age isochrone colored by evolutionary phase
    const isoPts = Array.isArray(d.isochrone) ? d.isochrone : [];
    for (let i = 1; i < isoPts.length; i++) {
      const a = isoPts[i - 1];
      const b = isoPts[i];
      if (!a || !b) continue;
      if (!isFinitePoint(a.log10_teff, a.log10_lum) || !isFinitePoint(b.log10_teff, b.log10_lum)) {
        continue;
      }
      if (a.phase !== 'white_dwarf' && b.phase === 'white_dwarf') continue;
      const isJump = a.phase === 'rgb' && b.phase === 'red_clump';
      ctx.save();
      ctx.strokeStyle = phaseColor(b.phase, t);
      ctx.lineWidth = isJump ? 1.1 : 2.6;
      if (isJump) ctx.setLineDash([3, 4]);
      ctx.beginPath();
      ctx.moveTo(toX(a.log10_teff), toY(a.log10_lum));
      ctx.lineTo(toX(b.log10_teff), toY(b.log10_lum));
      ctx.stroke();
      ctx.restore();
    }

    // 4. Solar anchor (1 Lsun, 5772 K)
    const sx = toX(Math.log10(5772.0));
    const sy = toY(0.0);
    ctx.fillStyle = t.accent;
    ctx.strokeStyle = t.panelBg;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(sx, sy, 5, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    drawMathText(ctx, 'Sun (4.6 Gyr)', sx + 8, sy + 2, {
      size: 10,
      weight: 600,
      color: t.accent,
      family: UI_SANS,
    });

    // 5. Active seismic target star position
    const st = d.asteroseismology?.star;
    if (st && isFinitePoint(st.log10_teff, st.log10_lum)) {
      const ax = toX(st.log10_teff);
      const ay = toY(st.log10_lum);
      ctx.fillStyle = t.rose;
      ctx.strokeStyle = t.panelBg;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(ax, ay, 5.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      drawMathText(ctx, `Target (${st.phase_label ?? ''})`, ax - 10, ay - 6, {
        align: 'right',
        size: 10,
        weight: 600,
        color: t.rose,
        family: UI_SANS,
      });
    }

    ctx.restore();

    ctx.strokeStyle = t.border;
    ctx.lineWidth = 1.1;
    ctx.strokeRect(pad.l, pad.t, pw, ph);

    // Tick labels
    ctx.fillStyle = t.textMuted;
    ctx.font = `10.5px ${UI_SANS}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (let lt = 4.6; lt >= 3.5; lt -= 0.2) {
      ctx.fillText(lt.toFixed(1), toX(lt), pad.t + ph + 6);
    }
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (let ll = -4; ll <= 5; ll += 1) {
      ctx.fillText(ll === 0 ? '0' : String(ll), pad.l - 7, toY(ll));
    }

    drawMathText(ctx, 'log10(T_{eff} / K)   (hotter left)', pad.l + pw * 0.5, h - 10, {
      align: 'center',
      baseline: 'bottom',
      size: 11.5,
      weight: 600,
      color: t.textSec,
      family: UI_SANS,
    });
    ctx.save();
    ctx.translate(15, pad.t + ph * 0.5);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'log10(L / L_{⊙})', 0, 0, {
      align: 'center',
      baseline: 'middle',
      size: 11.5,
      weight: 600,
      color: t.textSec,
      family: UI_SANS,
    });
    ctx.restore();
  }

  // ==========================================================================
  // Tab 2 Left: Multi-Mass Evolutionary Tracks (0.5, 1.0, 1.5, 2.5, 5.0, 15 Msun)
  // ==========================================================================
  private drawTracksCanvas(): void {
    const d = this.data;
    if (!d || !this.tracksCanvas) return;
    const setup = setupHiDpiCanvas(this.tracksCanvas);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const t = getPlotTheme();

    ctx.fillStyle = t.panelBg;
    ctx.fillRect(0, 0, w, h);

    const pad = { l: 56, r: 22, t: 22, b: 44 };
    const pw = w - pad.l - pad.r;
    const ph = h - pad.t - pad.b;
    if (pw <= 0 || ph <= 0) return;

    const ltHot = 4.60;
    const ltCool = 3.45;
    const llMin = -3.8;
    const llMax = 5.4;

    const toX = (lt: number) => pad.l + ((ltHot - lt) / (ltHot - ltCool)) * pw;
    const toY = (ll: number) => pad.t + ((llMax - ll) / (llMax - llMin)) * ph;

    // Grid
    ctx.strokeStyle = t.grid;
    ctx.lineWidth = 1;
    for (let lt = 3.6; lt <= 4.6; lt += 0.2) {
      const gx = toX(lt);
      ctx.beginPath();
      ctx.moveTo(gx, pad.t);
      ctx.lineTo(gx, pad.t + ph);
      ctx.stroke();
    }
    for (let ll = -3; ll <= 5; ll += 1) {
      const gy = toY(ll);
      ctx.beginPath();
      ctx.moveTo(pad.l, gy);
      ctx.lineTo(pad.l + pw, gy);
      ctx.stroke();
    }

    ctx.save();
    ctx.beginPath();
    ctx.rect(pad.l, pad.t, pw, ph);
    ctx.clip();

    const tracks = Array.isArray(d.tracks) ? d.tracks : [];
    const palette = [t.teal, t.cyan, t.emerald, t.accent, t.orange, t.rose];

    // Draw ZAMS curve connecting all track starts
    ctx.save();
    ctx.strokeStyle = t.isLight ? 'rgba(17, 19, 24, 0.35)' : 'rgba(255, 255, 255, 0.28)';
    ctx.lineWidth = 1.4;
    ctx.setLineDash([5, 4]);
    ctx.beginPath();
    let zamsStarted = false;
    tracks.forEach((tr) => {
      const p0 = tr?.points?.[0];
      if (!p0 || !isFinitePoint(p0.log10_teff, p0.log10_lum)) return;
      const x = toX(p0.log10_teff);
      const y = toY(p0.log10_lum);
      if (!zamsStarted) {
        ctx.moveTo(x, y);
        zamsStarted = true;
      } else {
        ctx.lineTo(x, y);
      }
    });
    ctx.stroke();
    ctx.restore();

    // Draw each canonical mass track with phase markers
    tracks.forEach((tr, idx) => {
      if (!tr || !Array.isArray(tr.points)) return;
      const col = palette[idx % palette.length];
      ctx.strokeStyle = col;
      ctx.lineWidth = 2.0;

      for (let i = 1; i < tr.points.length; i++) {
        const a = tr.points[i - 1];
        const b = tr.points[i];
        if (!a || !b) continue;
        if (!isFinitePoint(a.log10_teff, a.log10_lum) || !isFinitePoint(b.log10_teff, b.log10_lum)) {
          continue;
        }
        if (a.phase !== 'white_dwarf' && b.phase === 'white_dwarf') continue;
        const isJump = a.phase === 'rgb' && b.phase === 'red_clump';
        ctx.save();
        ctx.strokeStyle = col;
        ctx.lineWidth = isJump ? 1.0 : 2.1;
        if (isJump) ctx.setLineDash([2, 4]);
        ctx.beginPath();
        ctx.moveTo(toX(a.log10_teff), toY(a.log10_lum));
        ctx.lineTo(toX(b.log10_teff), toY(b.log10_lum));
        ctx.stroke();
        ctx.restore();
      }

      // Label initial mass near ZAMS
      const p0 = tr.points[0];
      if (p0 && isFinitePoint(p0.log10_teff, p0.log10_lum)) {
        ctx.fillStyle = col;
        ctx.beginPath();
        ctx.arc(toX(p0.log10_teff), toY(p0.log10_lum), 3.4, 0, Math.PI * 2);
        ctx.fill();
        drawMathText(
          ctx,
          `${safeFixed(tr.initial_mass_msun, 1)} M_{⊙}`,
          toX(p0.log10_teff) - 6,
          toY(p0.log10_lum) + 12,
          { align: 'right', size: 10, weight: 600, color: col, family: UI_SANS },
        );
      }

      // Mark Red Clump midpoint & WD start
      const rcPt = tr.points.find((p) => p && p.phase === 'red_clump');
      if (rcPt && isFinitePoint(rcPt.log10_teff, rcPt.log10_lum)) {
        ctx.fillStyle = t.rose;
        ctx.beginPath();
        ctx.arc(toX(rcPt.log10_teff), toY(rcPt.log10_lum), 3.0, 0, Math.PI * 2);
        ctx.fill();
      }
      const wdPt = tr.points.find((p) => p && p.phase === 'white_dwarf');
      if (wdPt && isFinitePoint(wdPt.log10_teff, wdPt.log10_lum)) {
        ctx.fillStyle = t.teal;
        ctx.beginPath();
        ctx.arc(toX(wdPt.log10_teff), toY(wdPt.log10_lum), 2.8, 0, Math.PI * 2);
        ctx.fill();
      }
    });

    // Highlight active target track with bold white/accent glow
    const targetPts = Array.isArray(d.target_track?.points) ? d.target_track.points : [];
    ctx.save();
    ctx.strokeStyle = t.text;
    ctx.lineWidth = 2.6;
    ctx.setLineDash([6, 3]);
    for (let i = 1; i < targetPts.length; i++) {
      const a = targetPts[i - 1];
      const b = targetPts[i];
      if (!a || !b) continue;
      if (!isFinitePoint(a.log10_teff, a.log10_lum) || !isFinitePoint(b.log10_teff, b.log10_lum)) {
        continue;
      }
      if (a.phase !== 'white_dwarf' && b.phase === 'white_dwarf') continue;
      ctx.beginPath();
      ctx.moveTo(toX(a.log10_teff), toY(a.log10_lum));
      ctx.lineTo(toX(b.log10_teff), toY(b.log10_lum));
      ctx.stroke();
    }
    ctx.restore();

    // Region annotations
    drawMathText(ctx, 'ZAMS', toX(4.12), toY(-0.9), { size: 10, weight: 600, color: t.textMuted, family: UI_SANS });
    drawMathText(ctx, 'RGB / AGB', pad.l + pw - 10, toY(4.45), { align: 'right', size: 10, weight: 600, color: t.orange, family: UI_SANS });
    drawMathText(ctx, 'WD Cooling Track', toX(4.32), toY(-2.95), { size: 10, weight: 600, color: t.teal, family: UI_SANS });

    ctx.restore();

    ctx.strokeStyle = t.border;
    ctx.lineWidth = 1.1;
    ctx.strokeRect(pad.l, pad.t, pw, ph);

    ctx.fillStyle = t.textMuted;
    ctx.font = `10.5px ${UI_SANS}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (let lt = 4.6; lt >= 3.5; lt -= 0.2) {
      ctx.fillText(lt.toFixed(1), toX(lt), pad.t + ph + 6);
    }
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (let ll = -3; ll <= 5; ll += 1) {
      ctx.fillText(String(ll), pad.l - 7, toY(ll));
    }

    drawMathText(ctx, 'log10(T_{eff} / K)', pad.l + pw * 0.5, h - 10, {
      align: 'center',
      baseline: 'bottom',
      size: 11.5,
      weight: 600,
      color: t.textSec,
      family: UI_SANS,
    });
    ctx.save();
    ctx.translate(15, pad.t + ph * 0.5);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'log10(L / L_{⊙})', 0, 0, {
      align: 'center',
      baseline: 'middle',
      size: 11.5,
      weight: 600,
      color: t.textSec,
      family: UI_SANS,
    });
    ctx.restore();
  }

  // ==========================================================================
  // Tab 2 Top-Right: Target Star Radius R(t) & Teff(t) across evolutionary steps
  // ==========================================================================
  private drawEvolutionCanvas(): void {
    const d = this.data;
    if (!d || !this.evolutionCanvas) return;
    const setup = setupHiDpiCanvas(this.evolutionCanvas);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const t = getPlotTheme();

    ctx.fillStyle = t.panelBg;
    ctx.fillRect(0, 0, w, h);

    const pad = { l: 54, r: 54, t: 18, b: 36 };
    const pw = w - pad.l - pad.r;
    const ph = h - pad.t - pad.b;
    if (pw <= 0 || ph <= 0) return;

    const rawPts = Array.isArray(d.target_track?.points) ? d.target_track.points : [];
    const pts = rawPts.filter(
      (p) =>
        p &&
        p.phase !== 'white_dwarf' &&
        Number.isFinite(p.radius_rsun) &&
        Number.isFinite(p.log10_teff),
    );
    if (pts.length < 2) return;

    const logRMin = -0.6;
    const logRMax = 2.6;
    const ltMin = 3.45;
    const ltMax = 4.55;

    const toX = (idx: number) => pad.l + (idx / (pts.length - 1)) * pw;
    const toYR = (r: number) =>
      pad.t + ((logRMax - Math.log10(Math.max(0.05, r))) / (logRMax - logRMin)) * ph;
    const toYT = (lt: number) => pad.t + ((ltMax - lt) / (ltMax - ltMin)) * ph;

    // Grid
    ctx.strokeStyle = t.grid;
    ctx.lineWidth = 1;
    for (let lr = 0; lr <= 2; lr += 1) {
      const gy = pad.t + ((logRMax - lr) / (logRMax - logRMin)) * ph;
      ctx.beginPath();
      ctx.moveTo(pad.l, gy);
      ctx.lineTo(pad.l + pw, gy);
      ctx.stroke();
    }

    ctx.save();
    ctx.beginPath();
    ctx.rect(pad.l, pad.t, pw, ph);
    ctx.clip();

    // Radius curve (cyan)
    ctx.strokeStyle = t.cyan;
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    pts.forEach((p, i) => {
      const x = toX(i);
      const y = toYR(p.radius_rsun);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    // Teff curve (orange, right axis)
    ctx.strokeStyle = t.orange;
    ctx.lineWidth = 2.0;
    ctx.beginPath();
    pts.forEach((p, i) => {
      const x = toX(i);
      const y = toYT(p.log10_teff);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    // Phase markers along bottom
    const milestones: Array<[EvolutionaryPhaseId, string]> = [
      ['main_sequence', 'MS'],
      ['subgiant', 'SGB'],
      ['rgb', 'RGB'],
      ['red_clump', 'RC'],
      ['agb', 'AGB'],
    ];
    for (const [phId, lbl] of milestones) {
      const idx = pts.findIndex((p) => p.phase === phId);
      if (idx > 0) {
        const mx = toX(idx);
        ctx.strokeStyle = t.grid;
        ctx.beginPath();
        ctx.moveTo(mx, pad.t);
        ctx.lineTo(mx, pad.t + ph);
        ctx.stroke();
        ctx.fillStyle = t.textMuted;
        ctx.font = `9.5px ${UI_SANS}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        ctx.fillText(lbl, mx, pad.t + 3);
      }
    }

    ctx.restore();

    ctx.strokeStyle = t.border;
    ctx.lineWidth = 1.1;
    ctx.strokeRect(pad.l, pad.t, pw, ph);

    // Left axis labels: log10(R/Rsun)
    ctx.fillStyle = t.cyan;
    ctx.font = `10px ${UI_SANS}`;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    const rSup = ['10⁰', '10¹', '10²'];
    for (const lr of [0, 1, 2]) {
      const gy = pad.t + ((logRMax - lr) / (logRMax - logRMin)) * ph;
      ctx.fillText(rSup[lr], pad.l - 6, gy);
    }

    // Right axis labels: log10(Teff)
    ctx.fillStyle = t.orange;
    ctx.textAlign = 'left';
    for (const lt of [3.6, 3.9, 4.2, 4.5]) {
      ctx.fillText(lt.toFixed(1), pad.l + pw + 6, toYT(lt));
    }

    drawMathText(ctx, 'R / R_{⊙} (cyan)   log10 T_{eff} (orange)   vs. Evolutionary Phase', pad.l + pw * 0.5, h - 8, {
      align: 'center',
      baseline: 'bottom',
      size: 10.5,
      weight: 600,
      color: t.textSec,
      family: UI_SANS,
    });
  }

  // ==========================================================================
  // Tab 2 Bottom-Right: Main-Sequence Lifetime tau_MS(M) Scaling
  // ==========================================================================
  private drawLifetimeCanvas(): void {
    const d = this.data;
    if (!d || !this.lifetimeCanvas) return;
    const setup = setupHiDpiCanvas(this.lifetimeCanvas);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const t = getPlotTheme();

    ctx.fillStyle = t.panelBg;
    ctx.fillRect(0, 0, w, h);

    const pad = { l: 54, r: 22, t: 18, b: 36 };
    const pw = w - pad.l - pad.r;
    const ph = h - pad.t - pad.b;
    if (pw <= 0 || ph <= 0) return;

    const lmMin = Math.log10(0.15);
    const lmMax = Math.log10(60.0);
    const ltMin = -2.6; // ~2.5 Myr
    const ltMax = 3.2;  // ~1600 Gyr

    const toX = (m: number) => pad.l + ((Math.log10(Math.max(1e-3, m)) - lmMin) / (lmMax - lmMin)) * pw;
    const toY = (tau: number) => pad.t + ((ltMax - Math.log10(Math.max(1e-3, tau))) / (ltMax - ltMin)) * ph;

    // Grid
    ctx.strokeStyle = t.grid;
    ctx.lineWidth = 1;
    for (const m of [0.2, 0.5, 1, 2, 5, 10, 20, 50]) {
      const gx = toX(m);
      ctx.beginPath();
      ctx.moveTo(gx, pad.t);
      ctx.lineTo(gx, pad.t + ph);
      ctx.stroke();
    }
    for (let lt = -2; lt <= 3; lt += 1) {
      const gy = pad.t + ((ltMax - lt) / (ltMax - ltMin)) * ph;
      ctx.beginPath();
      ctx.moveTo(pad.l, gy);
      ctx.lineTo(pad.l + pw, gy);
      ctx.stroke();
    }

    ctx.save();
    ctx.beginPath();
    ctx.rect(pad.l, pad.t, pw, ph);
    ctx.clip();

    // Hubble time reference line (13.8 Gyr)
    const yHub = toY(13.8);
    ctx.save();
    ctx.strokeStyle = t.rose;
    ctx.lineWidth = 1.2;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(pad.l, yHub);
    ctx.lineTo(pad.l + pw, yHub);
    ctx.stroke();
    ctx.restore();
    drawMathText(ctx, 'Universe Age (13.8 Gyr)', pad.l + pw - 8, yHub - 6, {
      align: 'right',
      size: 9.5,
      color: t.rose,
      family: UI_SANS,
    });

    // Active cluster age line
    if (Number.isFinite(d.age_gyr) && d.age_gyr > 0) {
      const yAge = toY(d.age_gyr);
      ctx.save();
      ctx.strokeStyle = t.accent;
      ctx.lineWidth = 1.3;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(pad.l, yAge);
      ctx.lineTo(pad.l + pw, yAge);
      ctx.stroke();
      ctx.restore();
    }

    // tau_MS(M) curve
    ctx.strokeStyle = t.emerald;
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    let lifeStarted = false;
    for (const pt of Array.isArray(d.mass_lifetime_curve) ? d.mass_lifetime_curve : []) {
      if (!pt || !isFinitePoint(pt.mass_msun, pt.tau_ms_gyr) || pt.mass_msun <= 0 || pt.tau_ms_gyr <= 0) {
        continue;
      }
      const x = toX(pt.mass_msun);
      const y = toY(pt.tau_ms_gyr);
      if (!lifeStarted) {
        ctx.moveTo(x, y);
        lifeStarted = true;
      } else {
        ctx.lineTo(x, y);
      }
    }
    ctx.stroke();

    // Turnoff intersection dot
    if (
      isFinitePoint(d.turnoff_mass_msun, d.age_gyr) &&
      d.turnoff_mass_msun > 0 &&
      d.age_gyr > 0
    ) {
      const tox = toX(d.turnoff_mass_msun);
      const toy = toY(d.age_gyr);
      ctx.fillStyle = t.accent;
      ctx.strokeStyle = t.panelBg;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.arc(tox, toy, 4.8, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      drawMathText(
        ctx,
        `M_{TO} = ${safeFixed(d.turnoff_mass_msun, 2)} M_{⊙}`,
        Math.min(pad.l + pw - 90, tox + 7),
        toy - 7,
        { size: 9.8, weight: 600, color: t.accent, family: UI_SANS },
      );
    }

    ctx.restore();

    ctx.strokeStyle = t.border;
    ctx.lineWidth = 1.1;
    ctx.strokeRect(pad.l, pad.t, pw, ph);

    ctx.fillStyle = t.textMuted;
    ctx.font = `10px ${UI_SANS}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (const m of [0.2, 0.5, 1, 2, 5, 10, 20, 50]) {
      ctx.fillText(String(m), toX(m), pad.t + ph + 5);
    }
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    const yTicks: Array<[number, string]> = [
      [-2, '10 Myr'],
      [-1, '100 Myr'],
      [0, '1 Gyr'],
      [1, '10 Gyr'],
      [2, '100 Gyr'],
    ];
    for (const [lt, lbl] of yTicks) {
      const gy = pad.t + ((ltMax - lt) / (ltMax - ltMin)) * ph;
      ctx.fillText(lbl, pad.l - 6, gy);
    }

    drawMathText(ctx, 'Initial Mass M (M_{⊙})   vs.   τ_{MS}(M)', pad.l + pw * 0.5, h - 7, {
      align: 'center',
      baseline: 'bottom',
      size: 10.5,
      weight: 600,
      color: t.textSec,
      family: UI_SANS,
    });
  }

  // ==========================================================================
  // Tab 3 Left: Bedding+11 / Mosser+14 Delta_Pi_1 vs Delta_nu Classifier
  // ==========================================================================
  private drawDeltaPiCanvas(): void {
    const d = this.data;
    if (!d || !this.dpiCanvas || !d.asteroseismology?.star) return;
    const setup = setupHiDpiCanvas(this.dpiCanvas);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const t = getPlotTheme();

    ctx.fillStyle = t.panelBg;
    ctx.fillRect(0, 0, w, h);

    const pad = { l: 58, r: 22, t: 22, b: 44 };
    const pw = w - pad.l - pad.r;
    const ph = h - pad.t - pad.b;
    if (pw <= 0 || ph <= 0) return;

    const xMin = 0.0;
    const xMax = 20.0; // Delta_nu (uHz)
    const yMin = 20.0;
    const yMax = 380.0; // Delta_Pi_1 (s)

    const toX = (dnu: number) => pad.l + ((dnu - xMin) / (xMax - xMin)) * pw;
    const toY = (dpi: number) => pad.t + ((yMax - dpi) / (yMax - yMin)) * ph;

    // Grid
    ctx.strokeStyle = t.grid;
    ctx.lineWidth = 1;
    for (let x = 2; x <= 18; x += 2) {
      const gx = toX(x);
      ctx.beginPath();
      ctx.moveTo(gx, pad.t);
      ctx.lineTo(gx, pad.t + ph);
      ctx.stroke();
    }
    for (let y = 50; y <= 350; y += 50) {
      const gy = toY(y);
      ctx.beginPath();
      ctx.moveTo(pad.l, gy);
      ctx.lineTo(pad.l + pw, gy);
      ctx.stroke();
    }

    ctx.save();
    ctx.beginPath();
    ctx.rect(pad.l, pad.t, pw, ph);
    ctx.clip();

    // Shaded Red Clump & RGB regimes
    ctx.fillStyle = t.isLight ? 'rgba(190, 18, 60, 0.08)' : 'rgba(251, 113, 133, 0.10)';
    ctx.fillRect(pad.l, toY(350), pw, toY(210) - toY(350));
    ctx.fillStyle = t.isLight ? 'rgba(194, 65, 12, 0.08)' : 'rgba(251, 146, 60, 0.10)';
    ctx.fillRect(pad.l, toY(110), pw, toY(45) - toY(110));

    // Separator line at Delta_Pi_1 = 160 s
    ctx.save();
    ctx.strokeStyle = t.textMuted;
    ctx.lineWidth = 1.2;
    ctx.setLineDash([5, 5]);
    ctx.beginPath();
    ctx.moveTo(pad.l, toY(160));
    ctx.lineTo(pad.l + pw, toY(160));
    ctx.stroke();
    ctx.restore();

    drawMathText(ctx, 'He-Core Burning Red Clump (ΔΠ_{1} > 200 s)', pad.l + pw - 10, toY(362), {
      align: 'right',
      size: 10.5,
      weight: 600,
      color: t.rose,
      family: UI_SANS,
    });
    drawMathText(ctx, 'H-Shell Burning RGB (ΔΠ_{1} < 110 s)', pad.l + pw - 10, toY(118), {
      align: 'right',
      size: 10.5,
      weight: 600,
      color: t.orange,
      family: UI_SANS,
    });

    // Kepler Bedding+11 / Mosser+14 benchmark giants
    const giants = Array.isArray(this.benchmarks?.seismic_giants)
      ? this.benchmarks.seismic_giants
      : [];
    for (const g of giants) {
      if (!g || !isFinitePoint(g.delta_nu_uhz, g.delta_pi1_s)) continue;
      const gx = toX(g.delta_nu_uhz);
      const gy = toY(g.delta_pi1_s);
      ctx.beginPath();
      if (g.state === 'RC') {
        ctx.fillStyle = t.isLight ? 'rgba(190, 18, 60, 0.65)' : 'rgba(251, 113, 133, 0.72)';
        ctx.arc(gx, gy, 3.5, 0, Math.PI * 2);
      } else if (g.state === '2RC') {
        ctx.fillStyle = t.isLight ? 'rgba(109, 40, 217, 0.68)' : 'rgba(167, 139, 250, 0.78)';
        ctx.arc(gx, gy, 3.4, 0, Math.PI * 2);
      } else {
        ctx.fillStyle = t.isLight ? 'rgba(194, 65, 12, 0.65)' : 'rgba(251, 146, 60, 0.72)';
        ctx.arc(gx, gy, 3.2, 0, Math.PI * 2);
      }
      ctx.fill();
    }

    // Model RGB & RC loci
    const drawLocus = (pts: Array<[number, number]> | undefined, color: string) => {
      if (!Array.isArray(pts) || pts.length < 2) return;
      ctx.strokeStyle = color;
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      let started = false;
      for (const pair of pts) {
        if (!Array.isArray(pair) || !isFinitePoint(pair[0], pair[1])) continue;
        const x = toX(pair[0]);
        const y = toY(pair[1]);
        if (!started) {
          ctx.moveTo(x, y);
          started = true;
        } else {
          ctx.lineTo(x, y);
        }
      }
      ctx.stroke();
    };
    drawLocus(d.asteroseismology.rgb_locus, t.orange);
    drawLocus(d.asteroseismology.rc_locus, t.rose);

    // Active target star highlight (if giant / subgiant inside window)
    const st = d.asteroseismology.star;
    if (
      st.has_mixed_modes &&
      isFinitePoint(st.delta_nu_uhz, st.delta_pi1_s) &&
      st.delta_nu_uhz <= xMax &&
      st.delta_pi1_s >= yMin
    ) {
      const sx = toX(st.delta_nu_uhz);
      const sy = toY(st.delta_pi1_s);
      ctx.fillStyle = t.accent;
      ctx.strokeStyle = t.panelBg;
      ctx.lineWidth = 2.0;
      ctx.beginPath();
      ctx.arc(sx, sy, 6.8, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      drawMathText(
        ctx,
        `Active Target (${safeFixed(st.delta_pi1_s, 0)} s)`,
        Math.min(pad.l + pw - 115, sx + 10),
        Math.max(pad.t + 20, sy - 8),
        { size: 10.8, weight: 700, color: t.accent, family: UI_SANS },
      );
    } else {
      drawMathText(
        ctx,
        `Active target (${st.phase_label ?? ''}): Δν = ${safeFixed(st.delta_nu_uhz, 1)} μHz (pure acoustic MS regime)`,
        pad.l + 12,
        toY(182),
        { size: 10.2, weight: 600, color: t.cyan, family: UI_SANS },
      );
    }

    ctx.restore();

    ctx.strokeStyle = t.border;
    ctx.lineWidth = 1.1;
    ctx.strokeRect(pad.l, pad.t, pw, ph);

    ctx.fillStyle = t.textMuted;
    ctx.font = `10.5px ${UI_SANS}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (let x = 0; x <= 20; x += 2) {
      ctx.fillText(String(x), toX(x), pad.t + ph + 6);
    }
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (let y = 50; y <= 350; y += 50) {
      ctx.fillText(String(y), pad.l - 7, toY(y));
    }

    drawMathText(ctx, 'Large Frequency Separation Δν (μHz)', pad.l + pw * 0.5, h - 10, {
      align: 'center',
      baseline: 'bottom',
      size: 11.5,
      weight: 600,
      color: t.textSec,
      family: UI_SANS,
    });
    ctx.save();
    ctx.translate(15, pad.t + ph * 0.5);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'Gravity-Mode Period Spacing ΔΠ_{1} (s)', 0, 0, {
      align: 'center',
      baseline: 'middle',
      size: 11.5,
      weight: 600,
      color: t.textSec,
      family: UI_SANS,
    });
    ctx.restore();
  }

  // ==========================================================================
  // Tab 3 Right: Synthetic Kepler/TESS Oscillation Power Spectral Density (PSD)
  // ==========================================================================
  private drawPsdCanvas(): void {
    const d = this.data;
    if (!d || !this.psdCanvas || !d.asteroseismology?.star) return;
    const setup = setupHiDpiCanvas(this.psdCanvas);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const t = getPlotTheme();

    ctx.fillStyle = t.panelBg;
    ctx.fillRect(0, 0, w, h);

    const pad = { l: 58, r: 22, t: 24, b: 44 };
    const pw = w - pad.l - pad.r;
    const ph = h - pad.t - pad.b;
    if (pw <= 0 || ph <= 0) return;

    const rawPsd = Array.isArray(d.asteroseismology.psd) ? d.asteroseismology.psd : [];
    const psd = rawPsd.filter(
      (pt) =>
        pt &&
        Number.isFinite(pt.freq_uhz) &&
        Number.isFinite(pt.psd_total) &&
        Number.isFinite(pt.psd_background),
    );
    if (psd.length < 4) return;
    const st = d.asteroseismology.star;

    const fMin = psd[0].freq_uhz;
    const fMax = psd[psd.length - 1].freq_uhz;
    if (!Number.isFinite(fMin) || !Number.isFinite(fMax) || fMax <= fMin) return;
    let minLogP = Infinity;
    let maxLogP = -Infinity;
    for (const pt of psd) {
      const lp = Math.log10(Math.max(1e-6, pt.psd_total));
      const lb = Math.log10(Math.max(1e-6, pt.psd_background));
      if (Number.isFinite(lb) && lb < minLogP) minLogP = lb;
      if (Number.isFinite(lp) && lp > maxLogP) maxLogP = lp;
    }
    if (!Number.isFinite(minLogP) || !Number.isFinite(maxLogP)) return;
    const yMin = Math.max(-10, Math.floor((minLogP - 0.25) * 2) / 2);
    const yMax = Math.min(20, Math.ceil((maxLogP + 0.45) * 2) / 2);
    if (yMax <= yMin) return;

    const toX = (f: number) => pad.l + ((f - fMin) / Math.max(1e-6, fMax - fMin)) * pw;
    const toY = (p: number) =>
      pad.t + ((yMax - Math.log10(Math.max(1e-6, p))) / Math.max(0.5, yMax - yMin)) * ph;

    // Grid
    ctx.strokeStyle = t.grid;
    ctx.lineWidth = 1;
    const nXTicks = 6;
    for (let i = 0; i <= nXTicks; i++) {
      const f = fMin + ((fMax - fMin) * i) / nXTicks;
      const gx = toX(f);
      ctx.beginPath();
      ctx.moveTo(gx, pad.t);
      ctx.lineTo(gx, pad.t + ph);
      ctx.stroke();
    }
    for (let y = Math.ceil(yMin); y <= Math.floor(yMax); y += 1) {
      const gy = pad.t + ((yMax - y) / (yMax - yMin)) * ph;
      ctx.beginPath();
      ctx.moveTo(pad.l, gy);
      ctx.lineTo(pad.l + pw, gy);
      ctx.stroke();
    }

    ctx.save();
    ctx.beginPath();
    ctx.rect(pad.l, pad.t, pw, ph);
    ctx.clip();

    // nu_max vertical marker
    if (Number.isFinite(st.nu_max_uhz)) {
      const xNuMax = toX(st.nu_max_uhz);
      ctx.save();
      ctx.strokeStyle = t.accent;
      ctx.lineWidth = 1.4;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(xNuMax, pad.t);
      ctx.lineTo(xNuMax, pad.t + ph);
      ctx.stroke();
      ctx.restore();
      drawMathText(ctx, `ν_{max} = ${safeFixed(st.nu_max_uhz, 1)} μHz`, xNuMax + 6, pad.t + 14, {
        size: 10.2,
        weight: 600,
        color: t.accent,
        family: UI_SANS,
      });
    }

    // Filled area under total PSD
    ctx.fillStyle = t.isLight ? 'rgba(3, 105, 161, 0.10)' : 'rgba(56, 189, 248, 0.12)';
    ctx.beginPath();
    ctx.moveTo(toX(psd[0].freq_uhz), pad.t + ph);
    for (const pt of psd) {
      ctx.lineTo(toX(pt.freq_uhz), toY(pt.psd_total));
    }
    ctx.lineTo(toX(psd[psd.length - 1].freq_uhz), pad.t + ph);
    ctx.closePath();
    ctx.fill();

    // Harvey granulation background (dashed)
    ctx.save();
    ctx.strokeStyle = t.textMuted;
    ctx.lineWidth = 1.4;
    ctx.setLineDash([5, 4]);
    ctx.beginPath();
    psd.forEach((pt, idx) => {
      const x = toX(pt.freq_uhz);
      const y = toY(pt.psd_background);
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();
    ctx.restore();

    // Total PSD comb
    ctx.strokeStyle = t.cyan;
    ctx.lineWidth = 1.7;
    ctx.beginPath();
    psd.forEach((pt, idx) => {
      const x = toX(pt.freq_uhz);
      const y = toY(pt.psd_total);
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    // Color-coded mode degree ticks at top of peaks (l = 0, 1, 2)
    const modePeaks = Array.isArray(d.asteroseismology.mode_peaks)
      ? d.asteroseismology.mode_peaks
      : [];
    const peakRefAmp =
      Number.isFinite(modePeaks[0]?.amplitude) && modePeaks[0].amplitude > 0
        ? modePeaks[0].amplitude
        : 1;
    for (const pk of modePeaks) {
      if (!pk || !isFinitePoint(pk.freq_uhz, pk.amplitude)) continue;
      if (pk.amplitude < 0.04 * peakRefAmp) {
        continue;
      }
      const px = toX(pk.freq_uhz);
      const col = pk.degree_l === 0 ? t.emerald : pk.degree_l === 1 ? t.rose : t.amber;
      // Find nearest PSD total for exact y anchor
      const frac = ((pk.freq_uhz - fMin) / Math.max(1e-6, fMax - fMin)) * (psd.length - 1);
      const idx = Math.max(0, Math.min(psd.length - 1, Math.round(frac)));
      const py = toY(psd[idx].psd_total);
      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.arc(px, py, pk.degree_l === 0 ? 3.2 : 2.5, 0, Math.PI * 2);
      ctx.fill();
    }

    // Delta_nu spacing bracket near central radial orders (offset right of nu_max for clean separation)
    const l0Peaks = modePeaks
      .filter((p) => p && p.degree_l === 0 && Number.isFinite(p.freq_uhz))
      .sort((a, b) => a.freq_uhz - b.freq_uhz);
    const rightIdx =
      Number.isFinite(st.nu_max_uhz) && Number.isFinite(st.delta_nu_uhz)
        ? l0Peaks.findIndex((p) => p.freq_uhz > st.nu_max_uhz + 0.15 * st.delta_nu_uhz)
        : -1;
    if (rightIdx >= 0 && rightIdx + 1 < l0Peaks.length) {
      const pA = l0Peaks[rightIdx];
      const pB = l0Peaks[rightIdx + 1];
      const x1 = toX(pA.freq_uhz);
      const x2 = toX(pB.freq_uhz);
      const by = pad.t + 54;
      ctx.strokeStyle = t.emerald;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(x1, by + 5);
      ctx.lineTo(x1, by);
      ctx.lineTo(x2, by);
      ctx.lineTo(x2, by + 5);
      ctx.stroke();
      drawMathText(ctx, `Δν = ${safeFixed(st.delta_nu_uhz, 2)} μHz`, 0.5 * (x1 + x2), by - 5, {
        align: 'center',
        baseline: 'bottom',
        size: 9.8,
        weight: 600,
        color: t.emerald,
        family: UI_SANS,
      });
    }

    ctx.restore();

    ctx.strokeStyle = t.border;
    ctx.lineWidth = 1.1;
    ctx.strokeRect(pad.l, pad.t, pw, ph);

    // Tick labels
    ctx.fillStyle = t.textMuted;
    ctx.font = `10.5px ${UI_SANS}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (let i = 0; i <= nXTicks; i++) {
      const f = fMin + ((fMax - fMin) * i) / nXTicks;
      const lbl = fMax > 500 ? Math.round(f).toString() : f.toFixed(1);
      ctx.fillText(lbl, toX(f), pad.t + ph + 6);
    }
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    const supDigits = (n: number): string => {
      const map: Record<string, string> = {
        '-': '⁻',
        '0': '⁰',
        '1': '¹',
        '2': '²',
        '3': '³',
        '4': '⁴',
        '5': '⁵',
        '6': '⁶',
        '7': '⁷',
        '8': '⁸',
        '9': '⁹',
      };
      return String(n)
        .split('')
        .map((c) => map[c] ?? c)
        .join('');
    };
    for (let y = Math.ceil(yMin); y <= Math.floor(yMax); y += 1) {
      const gy = pad.t + ((yMax - y) / (yMax - yMin)) * ph;
      ctx.fillText(`10${supDigits(y)}`, pad.l - 7, gy);
    }

    drawMathText(ctx, 'Oscillation Frequency ν (μHz)', pad.l + pw * 0.5, h - 10, {
      align: 'center',
      baseline: 'bottom',
      size: 11.5,
      weight: 600,
      color: t.textSec,
      family: UI_SANS,
    });
    ctx.save();
    ctx.translate(15, pad.t + ph * 0.5);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'Power Spectral Density (ppm^{2} μHz^{-1})', 0, 0, {
      align: 'center',
      baseline: 'middle',
      size: 11,
      weight: 600,
      color: t.textSec,
      family: UI_SANS,
    });
    ctx.restore();

    // Compact legend (top-left)
    const lx = pad.l + 10;
    const ly = pad.t + 8;
    ctx.fillStyle = t.isLight ? 'rgba(255,255,255,0.88)' : 'rgba(9,11,16,0.84)';
    ctx.strokeStyle = t.border;
    ctx.lineWidth = 1;
    ctx.fillRect(lx, ly, 134, 68);
    ctx.strokeRect(lx, ly, 134, 68);
    const items: Array<[string, string]> = [
      ['l = 0 (Radial)', t.emerald],
      ['l = 1 (Dipole / Mixed)', t.rose],
      ['l = 2 (Quadrupole)', t.amber],
      ['Harvey Granulation', t.textMuted],
    ];
    items.forEach(([lbl, col], idx) => {
      const y = ly + 11 + idx * 15;
      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.arc(lx + 11, y, 3.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = t.textSec;
      ctx.font = `9.8px ${UI_SANS}`;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(lbl, lx + 20, y);
    });
  }

}
