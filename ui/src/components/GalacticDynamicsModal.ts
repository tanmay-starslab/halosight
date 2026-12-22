import '../styles/galactic-dynamics-modal.css';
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
export type GalDynTabId = 'orbit' | 'gaia' | 'rotation' | 'catalog';

const GAL_DYN_TAB_IDS = new Set<GalDynTabId>(['orbit', 'gaia', 'rotation', 'catalog']);

function finiteOr(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function clampFinite(v: unknown, min: number, max: number, fallback: number): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return fallback;
  return Math.max(min, Math.min(max, v));
}

function safeFixed(v: unknown, digits: number, fallback = '--'): string {
  return typeof v === 'number' && Number.isFinite(v) ? v.toFixed(digits) : fallback;
}

function safeExp(v: unknown, digits: number, fallback = '--'): string {
  return typeof v === 'number' && Number.isFinite(v) ? v.toExponential(digits) : fallback;
}

function isAbortError(err: unknown): boolean {
  return Boolean(
    err &&
      typeof err === 'object' &&
      'name' in err &&
      (err as { name?: unknown }).name === 'AbortError',
  );
}

function formatErrorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err ?? 'Unknown error');
  let clean = '';
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    clean += code <= 0x1f || code === 0x7f ? ' ' : raw[i];
  }
  const trimmed = clean.trim() || 'Unknown error';
  return trimmed.length > 240 ? `${trimmed.slice(0, 237)}...` : trimmed;
}
export type GalDynPresetId =
  | 'gd1_stream'
  | 'palomar5_stream'
  | 'sgr_dwarf'
  | 'gse_sausage'
  | 'solar_orbit';

interface MilkyWayPotential {
  m_disk_msun: number;
  a_disk_kpc: number;
  b_disk_kpc: number;
  m_bulge_msun: number;
  a_bulge_kpc: number;
  m_vir_halo_msun: number;
  r_s_halo_kpc: number;
  q_z_halo: number;
}

interface OrbitDiagnostics {
  r_peri_kpc: number;
  r_apo_kpc: number;
  eccentricity: number;
  z_max_kpc: number;
  t_radial_gyr: number;
  t_azimuthal_gyr: number;
  energy_kms2: number;
  lz_kpc_kms: number;
  j_r_kpc_kms: number;
  j_z_kpc_kms: number;
  v_r0_kms: number;
  v_phi0_kms: number;
  v_z0_kms: number;
  v_perp0_kms: number;
  is_retrograde: boolean;
  is_bound: boolean;
  max_rel_energy_err: number;
  max_abs_lz_err: number;
  vc_solar_kms: number;
  v_esc_solar_kms: number;
  tidal_radius_now_kpc: number;
  n_integration_steps: number;
  dt_gyr: number;
}

interface OrbitPoint {
  t_gyr: number;
  x_kpc: number;
  y_kpc: number;
  z_kpc: number;
  r_cyl_kpc: number;
  r_sph_kpc: number;
  vx_kms: number;
  vy_kms: number;
  vz_kms: number;
  energy_kms2: number;
  lz_kpc_kms: number;
  rel_energy_err: number;
}

interface TidalStreamParticle {
  x_kpc: number;
  y_kpc: number;
  z_kpc: number;
  r_cyl_kpc: number;
  vx_kms: number;
  vy_kms: number;
  vz_kms: number;
  arm: string;
  strip_age_gyr: number;
  gal_l_deg: number;
  gal_b_deg: number;
  dist_sun_kpc: number;
}

interface RotationCurveSample {
  r_kpc: number;
  v_total_kms: number;
  v_disk_kms: number;
  v_bulge_kms: number;
  v_halo_kms: number;
}

interface EilersObsPoint {
  r_kpc: number;
  v_circ_kms: number;
  v_err_kms: number;
}

interface LindbladBoundaryPoint {
  lz_kpc_kms: number;
  energy_kms2: number;
  r_circ_kpc: number;
}

interface GaiaHaloBenchmark {
  id: string;
  name: string;
  category: string;
  preset_id: string | null;
  x0_kpc: number;
  y0_kpc: number;
  z0_kpc: number;
  vx0_kms: number;
  vy0_kms: number;
  vz0_kms: number;
  r_peri_kpc: number;
  r_apo_kpc: number;
  eccentricity: number;
  z_max_kpc: number;
  energy_kms2: number;
  lz_kpc_kms: number;
  v_phi_kms: number;
  v_perp_kms: number;
  m_prog_msun: number;
  reference: string;
}

interface GalacticDynamicsResult {
  preset_id: string;
  preset_name: string;
  population: string;
  potential: MilkyWayPotential;
  t_gyr: number;
  m_prog_msun: number;
  initial_pos_kpc: [number, number, number];
  initial_vel_kms: [number, number, number];
  diagnostics: OrbitDiagnostics;
  orbit_points: OrbitPoint[];
  stream_particles: TidalStreamParticle[];
  rotation_curve: RotationCurveSample[];
  eilers19_obs: EilersObsPoint[];
  lindblad_boundary: LindbladBoundaryPoint[];
  gaia_benchmarks: GaiaHaloBenchmark[];
  elapsed_ms: number;
}

export interface GalacticDynamicsModalOptions {
  onNotify?: (message: string, sub?: string) => void;
  onClose?: () => void;
}
function isPlainObject(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function filterObjectArray<T>(val: unknown): T[] {
  return Array.isArray(val) ? val.filter((item): item is T => isPlainObject(item)) : [];
}

function safeCeilAxisBound(val: number, scale: number, step: number, minVal: number): number {
  const maxSafe = Number.MAX_VALUE / (scale * 4);
  const clamped = Number.isFinite(val) ? Math.min(Math.max(0, val), maxSafe) : minVal;
  const stepped = Math.ceil((clamped * scale) / step) * step;
  return Number.isFinite(stepped) ? Math.max(minVal, stepped) : minVal;
}

function formatSciCompact(v: number): string {
  if (!Number.isFinite(v) || v === 0) return '0';
  const exp = Math.floor(Math.log10(Math.abs(v)));
  if (!Number.isFinite(exp)) return '0';
  const mant = v / Math.pow(10, exp);
  if (!Number.isFinite(mant)) return '0';
  return `${mant.toFixed(1)} × 10<sup>${exp}</sup>`;
}

function formatSigned(v: number, digits = 0): string {
  if (!Number.isFinite(v)) return '0';
  const abs = Math.abs(v);
  const rounded = abs.toFixed(digits);
  const isZero = /^0(?:\.0+)?$/.test(rounded);
  const sign = v < 0 && !isZero ? '\u2212' : '+';
  return `${sign}${rounded}`;
}

interface PresetDefaults {
  x0: number;
  y0: number;
  z0: number;
  vx0: number;
  vy0: number;
  vz0: number;
  tGyr: number;
  log10Mprog: number;
}

const PRESET_DEFAULTS: Record<GalDynPresetId, PresetDefaults> = {
  gd1_stream: {
    x0: 14.2,
    y0: 0.0,
    z0: 5.5,
    vx0: 45.0,
    vy0: -215.0,
    vz0: 105.0,
    tGyr: 3.0,
    log10Mprog: 4.3,
  },
  palomar5_stream: {
    x0: 8.2,
    y0: 0.2,
    z0: 16.5,
    vx0: -48.0,
    vy0: 175.0,
    vz0: -22.0,
    tGyr: 3.0,
    log10Mprog: 4.7,
  },
  sgr_dwarf: {
    x0: -17.5,
    y0: 2.5,
    z0: -6.5,
    vx0: 215.0,
    vy0: -38.0,
    vz0: 205.0,
    tGyr: 3.5,
    log10Mprog: 8.5,
  },
  gse_sausage: {
    x0: 9.0,
    y0: 0.0,
    z0: 2.5,
    vx0: 275.0,
    vy0: 18.0,
    vz0: 72.0,
    tGyr: 3.0,
    log10Mprog: 9.0,
  },
  solar_orbit: {
    x0: 8.2,
    y0: 0.0,
    z0: 0.0208,
    vx0: -11.1,
    vy0: 243.9,
    vz0: 7.25,
    tGyr: 1.5,
    log10Mprog: 4.0,
  },
};

function categoryColor(cat: string, t: PlotTheme): string {
  if (cat === 'Thin Disk') return t.emerald;
  if (cat === 'Thick Disk') return t.teal;
  if (cat === 'Globular Cluster') return t.violet;
  if (cat === 'Cold Stream') return t.cyan;
  return t.orange;
}

export class GalacticDynamicsModal {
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
  private _unsubBackdropGuard: (() => void) | null = null;
  private _roTargetEl: Element | null = null;
  private _pendingRafIds = new Set<number>();
  readonly el: HTMLElement;
  private openFlag = false;
  private activeTab: GalDynTabId = 'orbit';

  private preset: GalDynPresetId = 'gd1_stream';
  private activeBenchmarkId = 'gd1';
  private activeLabel = 'GD-1 Retrograde Cold Stream';
  private haloQz = 1.0;
  private mVir1e12 = 1.0;
  private mDisk1e10 = 6.8;
  private tGyr = 3.0;
  private log10Mprog = 4.3;

  private x0 = 14.2;
  private y0 = 0.0;
  private z0 = 5.5;
  private vx0 = 45.0;
  private vy0 = -215.0;
  private vz0 = 105.0;

  private showStream = true;
  private showSolarCircle = true;
  private showBenchmarks = true;

  private data: GalacticDynamicsResult | null = null;
  private fetchTimer: number | null = null;
  private pendingRefresh = false;
  private reqSeq = 0;

  private statusEl: HTMLElement | null = null;
  private presetSelect: HTMLSelectElement | null = null;
  private kpiStripEl: HTMLElement | null = null;
  private benchTableBodyEl: HTMLElement | null = null;

  private xyCanvas: HTMLCanvasElement | null = null;
  private rzCanvas: HTMLCanvasElement | null = null;
  private lindbladCanvas: HTMLCanvasElement | null = null;
  private toomreCanvas: HTMLCanvasElement | null = null;
  private rotCanvas: HTMLCanvasElement | null = null;
  private actionsCanvas: HTMLCanvasElement | null = null;
  private energyCanvas: HTMLCanvasElement | null = null;

  private resizeObserver: ResizeObserver | null = null;

  constructor(private opts: GalacticDynamicsModalOptions = {}) {
    this.el = document.createElement('div');
    this.el.className = 'modal-backdrop gal-dyn-backdrop';
    this.el.setAttribute('aria-hidden', 'true');
    this.renderShell();
    this.bindEvents();

    this._unsubStore = store.subscribe((_state, changed) => {
      if (!this.destroyed && this.openFlag && (changed.has('theme') || changed.has('colorblindSafe'))) {
        this.redrawActiveTab();
      }
    });
  }

  private _scheduleRaf(fn: () => void): void {
    if (this.destroyed) return;
    if (typeof requestAnimationFrame !== 'function') {
      fn();
      return;
    }
    let id = 0;
    id = requestAnimationFrame(() => {
      this._pendingRafIds.delete(id);
      if (this.destroyed) return;
      fn();
    });
    this._pendingRafIds.add(id);
  }

  private _cancelPendingRafs(): void {
    if (typeof cancelAnimationFrame === 'function') {
      for (const id of this._pendingRafIds) {
        cancelAnimationFrame(id);
      }
    }
    this._pendingRafIds.clear();
  }

  isOpen(): boolean {
    return this.openFlag;
  }

  open(tab?: GalDynTabId): void {
    if (this.destroyed) return;
    if (tab && GAL_DYN_TAB_IDS.has(tab)) this.activeTab = tab;
    this.openFlag = true;
    this.el.classList.add('open');
    this.el.setAttribute('aria-hidden', 'false');
    if (this.resizeObserver && this._roTargetEl) this.resizeObserver.observe(this._roTargetEl);
    (this._focusTrap ??= new ModalFocusTrap(this.el, { onEscape: () => this.close() })).activate();
    uisfx.play('popover-open');
    this.syncTabButtons();
    if (this.pendingRefresh || !this.data) {
      this.pendingRefresh = false;
      void this.refreshAll();
    } else {
      this._scheduleRaf(() => {
        if (this.openFlag) this.redrawActiveTab();
      });
    }
    this._bindRovingTablists();
  }

  private destroyed = false;
  private integrateAbortController: AbortController | null = null;
  private exportAbortController: AbortController | null = null;

  private abortPendingRequests(): void {
    this.reqSeq += 1;
    this.integrateAbortController?.abort();
    this.integrateAbortController = null;
    this.exportAbortController?.abort();
    this.exportAbortController = null;
  }

  close(opts?: { silent?: boolean }): void {
    this._unbindRovingTablists();
    this._cancelPendingRafs();
    if (this.integrateAbortController !== null) {
      this.pendingRefresh = true;
    }
    this.abortPendingRequests();
    if (this.fetchTimer !== null) {
      window.clearTimeout(this.fetchTimer);
      this.fetchTimer = null;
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
      <div class="gal-dyn-card" role="dialog" aria-modal="true" aria-label="Galactic Dynamics, 3D Orbits and Gaia DR3 Streams" tabindex="-1">
        <header class="gal-dyn-header">
          <div class="gal-dyn-header-left">
            <span class="gal-dyn-header-icon" aria-hidden="true">${iconSvg('morph-web', 14)}</span>
            <h2 class="gal-dyn-title">Galactic Dynamics, 3D Orbits &amp; Gaia DR3 Streams</h2>
            <span class="gal-dyn-status mono" data-slot="status" role="status" aria-live="polite">Ready</span>
          </div>
          <div class="gal-dyn-header-controls">
            <label class="gal-dyn-select-wrap" data-tip-title="Gaia DR3 Progenitor Preset" data-tip="Switch across 5 calibrated Milky Way streams, globular clusters, mergers, and the Solar orbit.">
              <span class="gal-dyn-ctrl-label">Preset</span>
              <select class="gal-dyn-select" data-slot="preset-select" data-cursor="pointer" aria-label="Gaia DR3 Progenitor Preset">
                <option value="gd1_stream">GD-1 Retrograde Cold Stream</option>
                <option value="palomar5_stream">Palomar 5 Globular Cluster Stream</option>
                <option value="sgr_dwarf">Sagittarius Dwarf Polar Stream</option>
                <option value="gse_sausage">Gaia-Enceladus / Sausage Debris</option>
                <option value="solar_orbit">Sun Thin-Disk Epicyclic Orbit</option>
              </select>
            </label>
            <button type="button" class="gal-dyn-btn" data-action="export-csv" data-cursor="pointer" data-tip-title="Export Orbit CSV" data-tip="Download RFC-4180 CSV with 6D Galactocentric orbit trajectory and energy diagnostics.">CSV</button>
            <button type="button" class="gal-dyn-btn" data-action="export-latex" data-cursor="pointer" data-tip-title="Export ApJ LaTeX Table" data-tip="Download AASTeX deluxetable* summarizing orbital elements and 12 Gaia DR3 halo benchmarks.">ApJ TeX</button>
            <button type="button" class="gal-dyn-btn" data-action="export-bibtex" data-cursor="pointer" data-tip-title="Export ADS BibTeX" data-tip="Download verified ADS BibTeX entries for Bovy 2015, McMillan 2017, Miyamoto-Nagai 1975, Hernquist 1990, NFW 1996, Yoshida 1990, Fardal+15, Helmi+18, Price-Whelan &amp; Bonaca 2018, Eilers+19, and Gaia DR3.">BibTeX</button>
            <button type="button" class="gal-dyn-close-btn" data-action="close" data-cursor="pointer" aria-label="Close Galactic Dynamics">
              ${iconSvg('close', 14)}
            </button>
          </div>
        </header>

        <nav class="gal-dyn-tabs" role="tablist" aria-label="Galactic Dynamics Views">
          <button type="button" class="gal-dyn-tab-btn active" role="tab" id="gal-dyn-tab-orbit" tabindex="0" aria-selected="true" aria-controls="gal-dyn-panel-orbit" data-tab="orbit" data-cursor="pointer">
            1. 3D Galactocentric Orbit &amp; Tidal Stream
          </button>
          <button type="button" class="gal-dyn-tab-btn" role="tab" id="gal-dyn-tab-gaia" tabindex="-1" aria-selected="false" aria-controls="gal-dyn-panel-gaia" data-tab="gaia" data-cursor="pointer">
            2. Gaia DR3 (<i>E</i>, <i>L</i><sub>z</sub>) &amp; Toomre Plane
          </button>
          <button type="button" class="gal-dyn-tab-btn" role="tab" id="gal-dyn-tab-rotation" tabindex="-1" aria-selected="false" aria-controls="gal-dyn-panel-rotation" data-tab="rotation" data-cursor="pointer">
            3. Rotation Curve <i>v</i><sub>c</sub>(<i>R</i>) &amp; Action-Angles
          </button>
          <button type="button" class="gal-dyn-tab-btn" role="tab" id="gal-dyn-tab-catalog" tabindex="-1" aria-selected="false" aria-controls="gal-dyn-panel-catalog" data-tab="catalog" data-cursor="pointer">
            4. Halo Catalog &amp; Symplectic Diagnostics
          </button>
        </nav>

        <div class="gal-dyn-body">
          <aside class="gal-dyn-sidebar" aria-label="Milky Way Potential and Orbit Parameters">
            <div class="gal-dyn-section-head">Milky Way 3-Component Potential</div>

            <div class="gal-dyn-slider-row">
              <div class="gal-dyn-slider-head">
                <span>Halo Flattening <i>q</i><sub>z</sub></span>
                <span class="mono" data-val="qz">1.00</span>
              </div>
              <input type="range" data-slider="qz" min="0.60" max="1.40" step="0.02" value="1.00" aria-label="Dark matter halo vertical flattening qz" />
            </div>

            <div class="gal-dyn-slider-row">
              <div class="gal-dyn-slider-head">
                <span>Halo Mass <i>M</i><sub>vir</sub> (10<sup>12</sup> M<sub>⊙</sub>)</span>
                <span class="mono" data-val="mvir">1.00</span>
              </div>
              <input type="range" data-slider="mvir" min="0.60" max="1.80" step="0.05" value="1.00" aria-label="NFW halo virial mass" />
            </div>

            <div class="gal-dyn-slider-row">
              <div class="gal-dyn-slider-head">
                <span>Disk Mass <i>M</i><sub>d</sub> (10<sup>10</sup> M<sub>⊙</sub>)</span>
                <span class="mono" data-val="mdisk">6.80</span>
              </div>
              <input type="range" data-slider="mdisk" min="4.00" max="10.00" step="0.20" value="6.80" aria-label="Miyamoto-Nagai disk mass" />
            </div>

            <div class="gal-dyn-section-head">Orbit &amp; Tidal Stream Spray</div>

            <div class="gal-dyn-slider-row">
              <div class="gal-dyn-slider-head">
                <span>Integration Time <i>T</i> (Gyr)</span>
                <span class="mono" data-val="tgyr">3.00</span>
              </div>
              <input type="range" data-slider="tgyr" min="0.50" max="5.00" step="0.10" value="3.00" aria-label="Orbit integration duration in Gyr" />
            </div>

            <div class="gal-dyn-slider-row">
              <div class="gal-dyn-slider-head">
                <span>Progenitor log<sub>10</sub>(<i>M</i><sub>prog</sub> / M<sub>⊙</sub>)</span>
                <span class="mono" data-val="mprog">4.30</span>
              </div>
              <input type="range" data-slider="mprog" min="3.50" max="9.50" step="0.10" value="4.30" aria-label="Progenitor cluster or dwarf mass" />
            </div>

            <div class="gal-dyn-slider-row">
              <div class="gal-dyn-slider-head">
                <span>Azimuthal Speed <i>v</i><sub>y0</sub> (km/s)</span>
                <span class="mono" data-val="vy0">-215</span>
              </div>
              <input type="range" data-slider="vy0" min="-320" max="320" step="5" value="-215" aria-label="Initial azimuthal velocity vy0" />
            </div>

            <div class="gal-dyn-slider-row">
              <div class="gal-dyn-slider-head">
                <span>Vertical Speed <i>v</i><sub>z0</sub> (km/s)</span>
                <span class="mono" data-val="vz0">+105</span>
              </div>
              <input type="range" data-slider="vz0" min="-250" max="250" step="5" value="105" aria-label="Initial vertical velocity vz0" />
            </div>

            <div class="gal-dyn-section-head">Chart Overlays</div>
            <div class="gal-dyn-toggles">
              <label class="gal-dyn-check" data-cursor="pointer">
                <input type="checkbox" data-toggle="stream" checked />
                <span>Leading &amp; Trailing Tidal Stream Stars</span>
              </label>
              <label class="gal-dyn-check" data-cursor="pointer">
                <input type="checkbox" data-toggle="solar" checked />
                <span>Solar Circle (<i>R</i><sub>0</sub> = 8.2 kpc) &amp; Disk</span>
              </label>
              <label class="gal-dyn-check" data-cursor="pointer">
                <input type="checkbox" data-toggle="benchmarks" checked />
                <span>12 Gaia DR3 Benchmarks &amp; Eilers+19</span>
              </label>
            </div>

            <div class="gal-dyn-physics-box">
              <div class="gal-dyn-physics-title">Symplectic Galactic Engine</div>
              <div class="gal-dyn-physics-line">4th-Order Yoshida (1990) Integrator</div>
              <div class="gal-dyn-physics-line">Miyamoto-Nagai Disk + Hernquist Bulge</div>
              <div class="gal-dyn-physics-line">Flattened NFW Halo (<i>r</i><sub>s</sub> = 16 kpc)</div>
              <div class="gal-dyn-physics-line">Fardal+15 L<sub>1</sub> / L<sub>2</sub> Particle Spray</div>
            </div>
          </aside>

          <main class="gal-dyn-main">
            <section class="gal-dyn-kpi-strip" data-slot="kpi-strip" aria-label="Orbital Integrals and Action-Angle Metrics">${this.buildKpiSkeletonHtml()}</section>

            <!-- Tab 1: 3D Galactocentric Orbit & Tidal Stream -->
            <section class="gal-dyn-panel active" role="tabpanel" id="gal-dyn-panel-orbit" aria-labelledby="gal-dyn-tab-orbit" data-panel="orbit">
              <div class="gal-dyn-grid-2">
                <div class="gal-dyn-canvas-card">
                  <div class="gal-dyn-card-head">
                    <span class="gal-dyn-card-title">Face-On Galactocentric Plane (<i>X</i>, <i>Y</i>) &amp; Tidal Stream</span>
                    <span class="gal-dyn-badge mono" data-slot="badge-xy">Fardal+15 Spray</span>
                  </div>
                  <div class="gal-dyn-canvas-wrap gal-dyn-tall-wrap">
                    <canvas role="img" class="gal-dyn-canvas" data-canvas="xy" data-cursor="crosshair" aria-label="Galactic Dynamics xy plot"></canvas>
                  </div>
                </div>

                <div class="gal-dyn-canvas-card">
                  <div class="gal-dyn-card-head">
                    <span class="gal-dyn-card-title">Meridional Cross-Section (<i>R</i>, <i>Z</i>) &amp; Disk Plane</span>
                    <span class="gal-dyn-badge mono" data-slot="badge-rz">Rosette Envelope</span>
                  </div>
                  <div class="gal-dyn-canvas-wrap gal-dyn-tall-wrap">
                    <canvas role="img" class="gal-dyn-canvas" data-canvas="rz" data-cursor="crosshair" aria-label="Galactic Dynamics rz plot"></canvas>
                  </div>
                </div>
              </div>
            </section>

            <!-- Tab 2: Gaia DR3 (E, Lz) & Toomre Plane -->
            <section class="gal-dyn-panel" role="tabpanel" id="gal-dyn-panel-gaia" aria-labelledby="gal-dyn-tab-gaia" data-panel="gaia">
              <div class="gal-dyn-grid-2">
                <div class="gal-dyn-canvas-card">
                  <div class="gal-dyn-card-head">
                    <span class="gal-dyn-card-title">Gaia DR3 Lindblad Integral Plane (<i>E</i> vs. <i>L</i><sub>z</sub>)</span>
                    <span class="gal-dyn-badge mono" data-slot="badge-lindblad">12 Benchmarks</span>
                  </div>
                  <div class="gal-dyn-canvas-wrap gal-dyn-tall-wrap">
                    <canvas role="img" class="gal-dyn-canvas" data-canvas="lindblad" data-cursor="crosshair" aria-label="Galactic Dynamics lindblad plot"></canvas>
                  </div>
                </div>

                <div class="gal-dyn-canvas-card">
                  <div class="gal-dyn-card-head">
                    <span class="gal-dyn-card-title">Toomre Kinematic Diagram (<i>V</i> vs. &#8730;(<i>U</i><sup>2</sup> + <i>W</i><sup>2</sup>))</span>
                    <span class="gal-dyn-badge mono" data-slot="badge-toomre">Disk vs. Halo</span>
                  </div>
                  <div class="gal-dyn-canvas-wrap gal-dyn-tall-wrap">
                    <canvas role="img" class="gal-dyn-canvas" data-canvas="toomre" data-cursor="crosshair" aria-label="Galactic Dynamics toomre plot"></canvas>
                  </div>
                </div>
              </div>
            </section>

            <!-- Tab 3: Rotation Curve v_c(R) & Action-Angles -->
            <section class="gal-dyn-panel" role="tabpanel" id="gal-dyn-panel-rotation" aria-labelledby="gal-dyn-tab-rotation" data-panel="rotation">
              <div class="gal-dyn-grid-2">
                <div class="gal-dyn-canvas-card">
                  <div class="gal-dyn-card-head">
                    <span class="gal-dyn-card-title">Milky Way Rotation Curve <i>v</i><sub>c</sub>(<i>R</i>) vs. Eilers+19</span>
                    <span class="gal-dyn-badge mono" data-slot="badge-rot">MWPotential</span>
                  </div>
                  <div class="gal-dyn-canvas-wrap gal-dyn-tall-wrap">
                    <canvas role="img" class="gal-dyn-canvas" data-canvas="rot" data-cursor="crosshair" aria-label="Galactic Dynamics rot plot"></canvas>
                  </div>
                </div>

                <div class="gal-dyn-canvas-card">
                  <div class="gal-dyn-card-head">
                    <span class="gal-dyn-card-title">Radial <i>R</i>(<i>t</i>), Vertical <i>Z</i>(<i>t</i>) &amp; Actions (<i>J</i><sub>R</sub>, <i>L</i><sub>z</sub>, <i>J</i><sub>z</sub>)</span>
                    <span class="gal-dyn-badge mono" data-slot="badge-actions">Loop Integrals</span>
                  </div>
                  <div class="gal-dyn-canvas-wrap gal-dyn-tall-wrap">
                    <canvas role="img" class="gal-dyn-canvas" data-canvas="actions" data-cursor="crosshair" aria-label="Galactic Dynamics actions plot"></canvas>
                  </div>
                </div>
              </div>
            </section>

            <!-- Tab 4: Halo Catalog & Symplectic Diagnostics -->
            <section class="gal-dyn-panel" role="tabpanel" id="gal-dyn-panel-catalog" aria-labelledby="gal-dyn-tab-catalog" data-panel="catalog">
              <div class="gal-dyn-canvas-card">
                <div class="gal-dyn-card-head">
                  <span class="gal-dyn-card-title">4th-Order Yoshida Symplectic Energy Conservation log<sub>10</sub>|&#916;<i>E</i> / <i>E</i><sub>0</sub>|</span>
                  <span class="gal-dyn-badge mono" data-slot="badge-energy">Symplectic Verified</span>
                </div>
                <div class="gal-dyn-canvas-wrap gal-dyn-energy-wrap">
                  <canvas role="img" class="gal-dyn-canvas" data-canvas="energy" data-cursor="crosshair" aria-label="Galactic Dynamics energy plot"></canvas>
                </div>
              </div>

              <div class="gal-dyn-table-card">
                <div class="gal-dyn-card-head">
                  <span class="gal-dyn-card-title">Gaia DR3 Halo Streams, Globular Clusters &amp; Merger Debris (Click Any Row to Integrate)</span>
                  <span class="gal-dyn-badge mono">12 Real Benchmarks</span>
                </div>
                <div class="gal-dyn-table-scroll">
                  <table class="gal-dyn-table">
                    <thead>
                      <tr>
                        <th>Object / Substructure</th>
                        <th>Population</th>
                        <th><i>R</i><sub>peri</sub> (kpc)</th>
                        <th><i>R</i><sub>apo</sub> (kpc)</th>
                        <th>Ecc. <i>e</i></th>
                        <th><i>Z</i><sub>max</sub> (kpc)</th>
                        <th><i>E</i> (10<sup>5</sup>)</th>
                        <th><i>L</i><sub>z</sub> (kpc km/s)</th>
                        <th><i>V</i> (km/s)</th>
                        <th><i>v</i><sub>&#8869;</sub> (km/s)</th>
                      </tr>
                    </thead>
                    <tbody data-slot="bench-table-body">${this.buildBenchmarkSkeletonRowHtml()}</tbody>
                  </table>
                </div>
              </div>
            </section>
          </main>
        </div>
      </div>
    `;

    this.statusEl = this.el.querySelector('[data-slot="status"]');
    this.presetSelect = this.el.querySelector('[data-slot="preset-select"]');
    this.kpiStripEl = this.el.querySelector('[data-slot="kpi-strip"]');
    this.benchTableBodyEl = this.el.querySelector('[data-slot="bench-table-body"]');

    this.xyCanvas = this.el.querySelector('[data-canvas="xy"]');
    this.rzCanvas = this.el.querySelector('[data-canvas="rz"]');
    this.lindbladCanvas = this.el.querySelector('[data-canvas="lindblad"]');
    this.toomreCanvas = this.el.querySelector('[data-canvas="toomre"]');
    this.rotCanvas = this.el.querySelector('[data-canvas="rot"]');
    this.actionsCanvas = this.el.querySelector('[data-canvas="actions"]');
    this.energyCanvas = this.el.querySelector('[data-canvas="energy"]');
  }

  private bindEvents(): void {
    this._unsubBackdropGuard?.();
    this._unsubBackdropGuard = bindBackdropClickGuard(this.el, () => {
      if (!this.destroyed) this.close();
    });

    this.el.querySelector('[data-action="close"]')?.addEventListener('click', () => this.close());
    this.el
      .querySelector('[data-action="export-csv"]')
      ?.addEventListener('click', () => {
        if (!this.destroyed) void this.handleExport('csv');
      });
    this.el
      .querySelector('[data-action="export-latex"]')
      ?.addEventListener('click', () => {
        if (!this.destroyed) void this.handleExport('latex');
      });
    this.el
      .querySelector('[data-action="export-bibtex"]')
      ?.addEventListener('click', () => {
        if (!this.destroyed) void this.handleExport('bibtex');
      });

    this.el.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (this.destroyed) return;
        const next = btn.dataset.tab as GalDynTabId | undefined;
        if (!next || !GAL_DYN_TAB_IDS.has(next) || next === this.activeTab) return;
        this.activeTab = next;
        uisfx.play('select');
        this.syncTabButtons();
        this._scheduleRaf(() => {
          if (this.openFlag) this.redrawActiveTab();
        });
      });
    });

    this.presetSelect?.addEventListener('change', () => {
      if (this.destroyed || !this.presetSelect) return;
      const id = this.presetSelect.value as GalDynPresetId;
      this.applyPreset(id);
    });

    const bindSlider = (key: string, min: number, max: number, onChange: (v: number) => void) => {
      const input = this.el.querySelector<HTMLInputElement>(`[data-slider="${key}"]`);
      if (!input) return;
      input.addEventListener('input', () => {
        if (this.destroyed) return;
        const raw = Number.parseFloat(input.value);
        if (!Number.isFinite(raw)) return;
        const clamped = clampFinite(raw, min, max, min);
        if (clamped !== raw) input.value = String(clamped);
        onChange(clamped);
        this.syncSliderReadouts();
        this.scheduleFetch();
      });
    };

    bindSlider('qz', 0.6, 1.4, (v) => {
      this.haloQz = v;
    });
    bindSlider('mvir', 0.6, 1.8, (v) => {
      this.mVir1e12 = v;
    });
    bindSlider('mdisk', 4.0, 10.0, (v) => {
      this.mDisk1e10 = v;
    });
    bindSlider('tgyr', 0.5, 5.0, (v) => {
      this.tGyr = v;
    });
    bindSlider('mprog', 3.5, 9.5, (v) => {
      this.log10Mprog = v;
    });
    bindSlider('vy0', -320, 320, (v) => {
      this.vy0 = v;
      this.activeBenchmarkId = '';
    });
    bindSlider('vz0', -250, 250, (v) => {
      this.vz0 = v;
      this.activeBenchmarkId = '';
    });

    const bindToggle = (key: string, onChange: (c: boolean) => void) => {
      const cb = this.el.querySelector<HTMLInputElement>(`[data-toggle="${key}"]`);
      if (!cb) return;
      cb.addEventListener('change', () => {
        if (this.destroyed) return;
        onChange(cb.checked);
        uisfx.play(cb.checked ? 'toggle-on' : 'toggle-off');
        this.redrawActiveTab();
      });
    };

    bindToggle('stream', (c) => {
      this.showStream = c;
    });
    bindToggle('solar', (c) => {
      this.showSolarCircle = c;
    });
    bindToggle('benchmarks', (c) => {
      this.showBenchmarks = c;
    });

    this.benchTableBodyEl?.addEventListener('click', (e) => {
      if (this.destroyed || !this.data || !Array.isArray(this.data.gaia_benchmarks)) return;
      const target = e.target instanceof Element ? e.target : null;
      const tr = target?.closest<HTMLTableRowElement>('tr[data-bench-id]');
      if (!tr) return;
      const bid = tr.dataset.benchId;
      const bm = this.data.gaia_benchmarks.find((b) => isPlainObject(b) && b.id === bid);
      if (!bm) return;
      this.applyBenchmark(bm);
    });

    if (typeof ResizeObserver !== 'undefined') {
      const card = this.el.querySelector('.gal-dyn-card');
      if (card) {
        this.resizeObserver = new ResizeObserver(() => {
          if (!this.destroyed && this.openFlag && this.data) {
            this.redrawActiveTab();
          }
        });
        this._roTargetEl = card;
      }
    }

    this.syncSliderInputs();
  }

  private applyPreset(id: GalDynPresetId): void {
    if (this.destroyed || !Object.prototype.hasOwnProperty.call(PRESET_DEFAULTS, id)) return;
    const def = PRESET_DEFAULTS[id];
    this.preset = id;
    this.x0 = def.x0;
    this.y0 = def.y0;
    this.z0 = def.z0;
    this.vx0 = def.vx0;
    this.vy0 = def.vy0;
    this.vz0 = def.vz0;
    this.tGyr = def.tGyr;
    this.log10Mprog = def.log10Mprog;
    this.activeBenchmarkId =
      id === 'gd1_stream'
        ? 'gd1'
        : id === 'palomar5_stream'
          ? 'palomar_5'
          : id === 'sgr_dwarf'
            ? 'sgr'
            : id === 'gse_sausage'
              ? 'gse'
              : 'sun';
    const sel = this.presetSelect;
    this.activeLabel = sel?.options?.[sel.selectedIndex]?.text ?? id;
    if (sel) sel.value = id;
    this.syncSliderInputs();
    uisfx.play('select');
    this.scheduleFetch();
  }

  private applyBenchmark(bm: GaiaHaloBenchmark): void {
    if (this.destroyed || !bm) return;
    if (bm.preset_id && Object.prototype.hasOwnProperty.call(PRESET_DEFAULTS, bm.preset_id)) {
      this.preset = bm.preset_id as GalDynPresetId;
      if (this.presetSelect) this.presetSelect.value = this.preset;
    }
    this.activeBenchmarkId = bm.id;
    this.activeLabel = bm.name;
    this.x0 = finiteOr(bm.x0_kpc, this.x0);
    this.y0 = finiteOr(bm.y0_kpc, this.y0);
    this.z0 = finiteOr(bm.z0_kpc, this.z0);
    this.vx0 = finiteOr(bm.vx0_kms, this.vx0);
    this.vy0 = finiteOr(bm.vy0_kms, this.vy0);
    this.vz0 = finiteOr(bm.vz0_kms, this.vz0);
    const mProg = finiteOr(bm.m_prog_msun, 1e4);
    this.log10Mprog = clampFinite(Math.log10(Math.max(1e3, mProg)), 3.5, 9.5, 4.3);
    this.syncSliderInputs();
    uisfx.play('select');
    this.scheduleFetch();
  }

  private syncSliderInputs(): void {
    const setVal = (key: string, val: number) => {
      const el = this.el.querySelector<HTMLInputElement>(`[data-slider="${key}"]`);
      if (el) el.value = String(val);
    };
    setVal('qz', this.haloQz);
    setVal('mvir', this.mVir1e12);
    setVal('mdisk', this.mDisk1e10);
    setVal('tgyr', this.tGyr);
    setVal('mprog', this.log10Mprog);
    setVal('vy0', Math.max(-320, Math.min(320, this.vy0)));
    setVal('vz0', Math.max(-250, Math.min(250, this.vz0)));
    this.syncSliderReadouts();
  }

  private syncSliderReadouts(): void {
    const setText = (key: string, text: string) => {
      const el = this.el.querySelector<HTMLElement>(`[data-val="${key}"]`);
      if (el) el.textContent = text;
    };
    setText('qz', this.haloQz.toFixed(2));
    setText('mvir', this.mVir1e12.toFixed(2));
    setText('mdisk', this.mDisk1e10.toFixed(2));
    setText('tgyr', this.tGyr.toFixed(2));
    setText('mprog', this.log10Mprog.toFixed(2));
    setText('vy0', formatSigned(this.vy0, 0));
    setText('vz0', formatSigned(this.vz0, 0));
  }

  private syncTabButtons(): void {
    syncRovingTablistState(Array.from(this.el.querySelectorAll<HTMLButtonElement>('[data-tab]')), (btn) => btn.dataset.tab === this.activeTab);
    this.el.querySelectorAll<HTMLElement>('[data-panel]').forEach((panel) => {
      panel.classList.toggle('active', panel.dataset.panel === this.activeTab);
    });
  }

  private scheduleFetch(): void {
    if (this.destroyed) return;
    if (this.fetchTimer !== null) {
      window.clearTimeout(this.fetchTimer);
    }
    this.fetchTimer = window.setTimeout(() => {
      this.fetchTimer = null;
      if (this.destroyed) return;
      void this.refreshAll();
    }, 80);
  }

  private buildPayload(): Record<string, unknown> {
    const logM = clampFinite(this.log10Mprog, 3.5, 9.5, 4.3);
    return {
      preset: this.preset,
      x0_kpc: finiteOr(this.x0, 14.2),
      y0_kpc: finiteOr(this.y0, 0.0),
      z0_kpc: finiteOr(this.z0, 5.5),
      vx0_kms: finiteOr(this.vx0, 45.0),
      vy0_kms: finiteOr(this.vy0, -215.0),
      vz0_kms: finiteOr(this.vz0, 105.0),
      t_gyr: clampFinite(this.tGyr, 0.5, 5.0, 3.0),
      halo_qz: clampFinite(this.haloQz, 0.6, 1.4, 1.0),
      m_vir_1e12: clampFinite(this.mVir1e12, 0.6, 1.8, 1.0),
      m_disk_1e10: clampFinite(this.mDisk1e10, 4.0, 10.0, 6.8),
      m_prog_msun: Math.pow(10, logM),
      n_stream_pairs: 72,
    };
  }

  private buildKpiSkeletonHtml(): string {
    return renderSkeletonCardStack({
      label: 'Loading orbital integrals and action-angle metrics',
      cards: [
        { titleWidth: 52, lineWidths: [74, 48], compact: true },
        { titleWidth: 48, lineWidths: [68, 44], compact: true },
        { titleWidth: 56, lineWidths: [72, 46], compact: true },
      ],
    });
  }

  private buildBenchmarkSkeletonRowHtml(): string {
    return `<tr><td colspan="10">${renderSkeletonLines({
      label: 'Loading Gaia DR3 halo benchmarks',
      widths: [72, 88, 64],
    })}</td></tr>`;
  }

  private async refreshAll(): Promise<void> {
    if (this.destroyed) return;
    this.pendingRefresh = false;
    this.integrateAbortController?.abort();
    const controller = new AbortController();
    this.integrateAbortController = controller;
    const seq = ++this.reqSeq;
    if (this.statusEl) this.statusEl.textContent = 'Integrating…';
    if (!this.data) {
      if (this.kpiStripEl) this.kpiStripEl.innerHTML = this.buildKpiSkeletonHtml();
      if (this.benchTableBodyEl) this.benchTableBodyEl.innerHTML = this.buildBenchmarkSkeletonRowHtml();
    }
    try {
      const resp = await fetch(`${API_BASE}/api/galactic-dynamics/integrate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(this.buildPayload()),
        signal: controller.signal,
      });
      if (this.destroyed || controller.signal.aborted || seq !== this.reqSeq) return;
      if (!resp.ok) throw new Error(`Integrate HTTP ${resp.status}`);
      const raw = (await resp.json()) as Partial<GalacticDynamicsResult> | null;
      if (this.destroyed || controller.signal.aborted || seq !== this.reqSeq) return;
      if (!isPlainObject(raw) || !isPlainObject(raw.diagnostics)) {
        throw new Error('Invalid galactic dynamics response payload');
      }
      const res = {
        ...raw,
        stream_particles: filterObjectArray<TidalStreamParticle>(raw.stream_particles),
        orbit_points: filterObjectArray<OrbitPoint>(raw.orbit_points),
        rotation_curve: filterObjectArray<RotationCurveSample>(raw.rotation_curve),
        eilers19_obs: filterObjectArray<EilersObsPoint>(raw.eilers19_obs),
        lindblad_boundary: filterObjectArray<LindbladBoundaryPoint>(raw.lindblad_boundary),
        gaia_benchmarks: filterObjectArray<GaiaHaloBenchmark>(raw.gaia_benchmarks),
      } as GalacticDynamicsResult;
      this.data = res;

      const d = this.data.diagnostics;
      const errStr = safeExp(d.max_rel_energy_err, 1, '0.0e+0');
      const elapsedStr = safeFixed(this.data.elapsed_ms, 1, '0.0');
      if (this.statusEl) {
        this.statusEl.textContent = `|ΔE/E| ${errStr} | ${this.data.stream_particles.length} stars | ${elapsedStr} ms`;
      }
      this.renderKpis();
      this.renderBadges();
      this.renderBenchmarkTable();
      this.redrawActiveTab();
    } catch (err) {
      if (this.destroyed || controller.signal.aborted || isAbortError(err) || seq !== this.reqSeq) return;
      if (!this.data) {
        if (this.kpiStripEl) this.kpiStripEl.innerHTML = '';
        if (this.benchTableBodyEl) this.benchTableBodyEl.innerHTML = '';
      }
      if (this.statusEl) this.statusEl.textContent = 'Error';
      this.opts.onNotify?.('Galactic Dynamics API Error', formatErrorMessage(err));
    } finally {
      if (this.integrateAbortController === controller) {
        this.integrateAbortController = null;
      }
    }
  }

  private async handleExport(format: 'csv' | 'latex' | 'bibtex'): Promise<void> {
    if (this.destroyed) return;
    this.exportAbortController?.abort();
    const controller = new AbortController();
    this.exportAbortController = controller;
    try {
      const resp = await fetch(`${API_BASE}/api/galactic-dynamics/export`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          format,
          params: this.buildPayload(),
        }),
        signal: controller.signal,
      });
      if (this.destroyed || controller.signal.aborted) return;
      if (!resp.ok) throw new Error(`Export HTTP ${resp.status}`);
      const json = (await resp.json()) as { filename?: unknown; content?: unknown; format?: unknown } | null;
      if (this.destroyed || controller.signal.aborted) return;
      if (
        !isPlainObject(json) ||
        typeof json.content !== 'string' ||
        json.content.length === 0 ||
        typeof json.filename !== 'string'
      ) {
        throw new Error('Invalid export response payload');
      }
      const mime = format === 'csv' ? 'text/csv;charset=utf-8' : 'text/plain;charset=utf-8';
      downloadTextFile(json.content, json.filename, mime);
      uisfx.play('click');
      const fmtLabel = typeof json.format === 'string' ? json.format.toUpperCase() : format.toUpperCase();
      this.opts.onNotify?.(`Exported ${json.filename}`, `Galactic Dynamics (${fmtLabel})`);
    } catch (err) {
      if (this.destroyed || controller.signal.aborted || isAbortError(err)) return;
      this.opts.onNotify?.('Export failed', formatErrorMessage(err));
    } finally {
      if (this.exportAbortController === controller) {
        this.exportAbortController = null;
      }
    }
  }

  private renderBadges(): void {
    const d = this.data;
    if (!d?.diagnostics) return;
    const diag = d.diagnostics;
    const streamCount = Array.isArray(d.stream_particles) ? d.stream_particles.length : 0;
    const setBadge = (slot: string, html: string) => {
      const el = this.el.querySelector<HTMLElement>(`[data-slot="${slot}"]`);
      if (el) el.innerHTML = html;
    };
    const sense = diag.is_retrograde ? 'Retrograde' : 'Prograde';
    setBadge('badge-xy', `${sense}\u2003${streamCount} stream stars`);
    setBadge(
      'badge-rz',
      `<i>q</i><sub>z</sub> = ${safeFixed(d.potential?.q_z_halo, 2)}\u2003<i>Z</i><sub>max</sub> = ${safeFixed(diag.z_max_kpc, 1)} kpc`,
    );
    setBadge(
      'badge-lindblad',
      `<i>E</i> = ${Number.isFinite(diag.energy_kms2) ? (diag.energy_kms2 * 1e-5).toFixed(2) : '--'} × 10<sup>5</sup>\u2003<i>L</i><sub>z</sub> = ${safeFixed(diag.lz_kpc_kms, 0)}`,
    );
    setBadge(
      'badge-toomre',
      `<i>V</i> = ${safeFixed(diag.v_phi0_kms, 0)}\u2003<i>v</i><sub>&#8869;</sub> = ${safeFixed(diag.v_perp0_kms, 0)} km/s`,
    );
    setBadge(
      'badge-rot',
      `<i>v</i><sub>c</sub>(8.2) = ${safeFixed(diag.vc_solar_kms, 1)} km/s\u2003<i>v</i><sub>esc</sub> = ${safeFixed(diag.v_esc_solar_kms, 0)}`,
    );
    setBadge(
      'badge-actions',
      `<i>J</i><sub>R</sub> = ${safeFixed(diag.j_r_kpc_kms, 0)}\u2003<i>J</i><sub>z</sub> = ${safeFixed(diag.j_z_kpc_kms, 0)} kpc km/s`,
    );
    setBadge(
      'badge-energy',
      `max |&#916;<i>E</i>/<i>E</i>| = ${safeExp(diag.max_rel_energy_err, 1)}\u2003|&#916;<i>L</i><sub>z</sub>| = ${safeExp(diag.max_abs_lz_err, 1)}`,
    );
  }

  private renderKpis(): void {
    const d = this.data;
    if (!d?.diagnostics || !this.kpiStripEl) return;
    const diag = d.diagnostics;
    const senseClass = diag.is_retrograde ? 'gal-dyn-kpi-cool' : 'gal-dyn-kpi-good';
    const senseLabel = diag.is_retrograde ? 'Retrograde' : 'Prograde';
    const eccClass = Number.isFinite(diag.eccentricity) && diag.eccentricity > 0.7 ? 'gal-dyn-kpi-warm' : '';

    this.kpiStripEl.innerHTML = `
      <div class="gal-dyn-kpi gal-dyn-kpi-accent">
        <span class="gal-dyn-kpi-label">Pericenter / Apocenter</span>
        <span class="gal-dyn-kpi-val mono">${safeFixed(diag.r_peri_kpc, 1)} / ${safeFixed(diag.r_apo_kpc, 1)} kpc</span>
        <span class="gal-dyn-kpi-sub mono"><i>r</i><sub>t</sub> = ${safeFixed(diag.tidal_radius_now_kpc, 2)} kpc</span>
      </div>
      <div class="gal-dyn-kpi ${eccClass}">
        <span class="gal-dyn-kpi-label">Eccentricity <i>e</i> &amp; <i>Z</i><sub>max</sub></span>
        <span class="gal-dyn-kpi-val mono"><i>e</i> = ${safeFixed(diag.eccentricity, 3)}</span>
        <span class="gal-dyn-kpi-sub mono"><i>Z</i><sub>max</sub> = ${safeFixed(diag.z_max_kpc, 2)} kpc</span>
      </div>
      <div class="gal-dyn-kpi">
        <span class="gal-dyn-kpi-label">Total Energy <i>E</i></span>
        <span class="gal-dyn-kpi-val mono">${Number.isFinite(diag.energy_kms2) ? (diag.energy_kms2 * 1e-5).toFixed(3) : '--'} × 10<sup>5</sup></span>
        <span class="gal-dyn-kpi-sub mono">km<sup>2</sup>/s<sup>2</sup>\u2003${diag.is_bound ? 'Bound' : 'Unbound'}</span>
      </div>
      <div class="gal-dyn-kpi ${senseClass}">
        <span class="gal-dyn-kpi-label">Angular Momentum <i>L</i><sub>z</sub></span>
        <span class="gal-dyn-kpi-val mono">${formatSigned(diag.lz_kpc_kms, 0)}</span>
        <span class="gal-dyn-kpi-sub mono">kpc km/s\u2003${senseLabel}</span>
      </div>
      <div class="gal-dyn-kpi">
        <span class="gal-dyn-kpi-label">Actions (<i>J</i><sub>R</sub>, <i>J</i><sub>z</sub>)</span>
        <span class="gal-dyn-kpi-val mono">${safeFixed(diag.j_r_kpc_kms, 0)} / ${safeFixed(diag.j_z_kpc_kms, 0)}</span>
        <span class="gal-dyn-kpi-sub mono"><i>T</i><sub>R</sub> ${safeFixed(diag.t_radial_gyr, 2)}\u2003<i>T</i><sub>&#966;</sub> ${safeFixed(diag.t_azimuthal_gyr, 2)} Gyr</span>
      </div>
      <div class="gal-dyn-kpi gal-dyn-kpi-good">
        <span class="gal-dyn-kpi-label">Symplectic |&#916;<i>E</i> / <i>E</i>|</span>
        <span class="gal-dyn-kpi-val mono">${formatSciCompact(diag.max_rel_energy_err)}</span>
        <span class="gal-dyn-kpi-sub mono"><i>v</i><sub>c</sub>(8.2) = ${safeFixed(diag.vc_solar_kms, 1)} km/s</span>
      </div>
    `;
  }

  private renderBenchmarkTable(): void {
    const d = this.data;
    if (!d || !this.benchTableBodyEl) return;
    const benchmarks = filterObjectArray<GaiaHaloBenchmark>(d.gaia_benchmarks);
    this.benchTableBodyEl.innerHTML = benchmarks
      .map((b) => {
        const isSelected = b.id === this.activeBenchmarkId;
        const rowClass = isSelected
          ? 'gal-dyn-bench-click gal-dyn-row-highlight'
          : 'gal-dyn-bench-click';
        const lzClass = Number.isFinite(b.lz_kpc_kms) && b.lz_kpc_kms < 0 ? 'gal-dyn-sig-cool' : 'gal-dyn-sig-good';
        return `
          <tr class="${rowClass}" data-bench-id="${escapeHtml(b.id)}" data-cursor="pointer">
            <td><strong>${escapeHtml(b.name ?? '')}</strong></td>
            <td>${escapeHtml(b.category ?? '')}</td>
            <td class="mono">${safeFixed(b.r_peri_kpc, 2)}</td>
            <td class="mono">${safeFixed(b.r_apo_kpc, 2)}</td>
            <td class="mono">${safeFixed(b.eccentricity, 3)}</td>
            <td class="mono">${safeFixed(b.z_max_kpc, 2)}</td>
            <td class="mono">${Number.isFinite(b.energy_kms2) ? (b.energy_kms2 * 1e-5).toFixed(3) : '--'}</td>
            <td class="mono ${lzClass}"><strong>${formatSigned(b.lz_kpc_kms, 0)}</strong></td>
            <td class="mono">${formatSigned(b.v_phi_kms, 0)}</td>
            <td class="mono">${safeFixed(b.v_perp_kms, 0)}</td>
          </tr>
        `;
      })
      .join('');
  }

  private redrawActiveTab(): void {
    if (this.destroyed || !this.data) return;
    if (this.activeTab === 'orbit') {
      this.drawFaceOnXY();
      this.drawMeridionalRZ();
    } else if (this.activeTab === 'gaia') {
      this.drawLindbladELz();
      this.drawToomrePlane();
    } else if (this.activeTab === 'rotation') {
      this.drawRotationCurve();
      this.drawRadialVerticalActions();
    } else if (this.activeTab === 'catalog') {
      this.drawEnergyConservation();
    }
  }

  private drawFaceOnXY(): void {
    const d = this.data;
    if (!d || !this.xyCanvas) return;
    const setup = setupHiDpiCanvas(this.xyCanvas);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const t = getPlotTheme();

    ctx.fillStyle = t.panelBg;
    ctx.fillRect(0, 0, w, h);

    const pad = { l: 56, r: 22, t: 24, b: 44 };
    const pw = w - pad.l - pad.r;
    const ph = h - pad.t - pad.b;
    if (pw <= 0 || ph <= 0) return;

    const orbitPts = filterObjectArray<OrbitPoint>(d.orbit_points);
    const streamPts = filterObjectArray<TidalStreamParticle>(d.stream_particles);

    // Equal-aspect square coordinate bounds centered on (0, 0)
    let maxCoord = 12.0;
    for (const pt of orbitPts) {
      if (Number.isFinite(pt.x_kpc) && Number.isFinite(pt.y_kpc)) {
        maxCoord = Math.max(maxCoord, Math.abs(pt.x_kpc), Math.abs(pt.y_kpc));
      }
    }
    if (this.showStream) {
      for (const sp of streamPts) {
        if (Number.isFinite(sp.x_kpc) && Number.isFinite(sp.y_kpc)) {
          maxCoord = Math.max(maxCoord, Math.abs(sp.x_kpc), Math.abs(sp.y_kpc));
        }
      }
    }
    const lim = safeCeilAxisBound(maxCoord, 1.14, 5, 5);
    const side = Math.min(pw, ph);
    if (side <= 0) return;
    const ox = pad.l + (pw - side) * 0.5;
    const oy = pad.t + (ph - side) * 0.5;
    const mapX = (x: number) => ox + (0.5 + (x / lim) * 0.5) * side;
    const mapY = (y: number) => oy + (0.5 - (y / lim) * 0.5) * side;

    // Grid and axes
    ctx.strokeStyle = t.grid;
    ctx.lineWidth = 1;
    const nTicks = 4;
    ctx.font = `500 10.5px ${UI_SANS}`;
    ctx.fillStyle = t.textMuted;
    for (let i = 0; i <= nTicks; i++) {
      const val = -lim + (2 * lim * i) / nTicks;
      const gx = mapX(val);
      const gy = mapY(val);
      ctx.beginPath();
      ctx.moveTo(gx, oy);
      ctx.lineTo(gx, oy + side);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(ox, gy);
      ctx.lineTo(ox + side, gy);
      ctx.stroke();

      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillText(val.toFixed(0), gx, oy + side + 6);
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.fillText(val.toFixed(0), ox - 6, gy);
    }

    // Plot frame
    ctx.strokeStyle = t.border;
    ctx.strokeRect(ox, oy, side, side);

    // Axis labels
    drawMathText(ctx, 'X (kpc)', ox + side * 0.5, oy + side + 28, {
      color: t.textSec,
      align: 'center',
      size: 11.5,
    });
    ctx.save();
    ctx.translate(ox - 38, oy + side * 0.5);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'Y (kpc)', 0, 0, { color: t.textSec, align: 'center', size: 11.5 });
    ctx.restore();

    ctx.save();
    ctx.beginPath();
    ctx.rect(ox, oy, side, side);
    ctx.clip();

    // Solar circle & Galactic center
    if (this.showSolarCircle) {
      const rSunPx = (8.2 / (2 * lim)) * side;
      ctx.save();
      ctx.setLineDash([5, 4]);
      ctx.strokeStyle = t.isLight ? 'rgba(154,101,8,0.45)' : 'rgba(234,179,8,0.36)';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.arc(mapX(0), mapY(0), rSunPx, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();

      // Sun marker at (+8.2, 0)
      const sx = mapX(8.2);
      const sy = mapY(0);
      ctx.fillStyle = t.accent;
      ctx.beginPath();
      ctx.arc(sx, sy, 3.6, 0, Math.PI * 2);
      ctx.fill();
      ctx.font = `600 9.5px ${UI_SANS}`;
      ctx.fillStyle = t.accent;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillText('Sun (8.2 kpc)', sx, sy + 6);
    }

    // Galactic Center cross
    const cx0 = mapX(0);
    const cy0 = mapY(0);
    ctx.strokeStyle = t.textMuted;
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(cx0 - 5, cy0);
    ctx.lineTo(cx0 + 5, cy0);
    ctx.moveTo(cx0, cy0 - 5);
    ctx.lineTo(cx0, cy0 + 5);
    ctx.stroke();

    // Orbit trajectory with subtle fading along time
    if (orbitPts.length > 1) {
      ctx.lineWidth = 1.75;
      for (let i = 1; i < orbitPts.length; i++) {
        const prev = orbitPts[i - 1];
        const curr = orbitPts[i];
        if (
          !Number.isFinite(prev.x_kpc) ||
          !Number.isFinite(prev.y_kpc) ||
          !Number.isFinite(curr.x_kpc) ||
          !Number.isFinite(curr.y_kpc)
        ) {
          continue;
        }
        const frac = i / (orbitPts.length - 1);
        const alpha = 0.25 + 0.65 * (1 - frac * 0.5);
        ctx.strokeStyle = t.isLight
          ? `rgba(29, 78, 216, ${alpha.toFixed(2)})`
          : `rgba(148, 163, 184, ${alpha.toFixed(2)})`;
        ctx.beginPath();
        ctx.moveTo(mapX(prev.x_kpc), mapY(prev.y_kpc));
        ctx.lineTo(mapX(curr.x_kpc), mapY(curr.y_kpc));
        ctx.stroke();
      }
    }

    // Leading & Trailing tidal stream stars
    if (this.showStream) {
      for (const sp of streamPts) {
        if (!Number.isFinite(sp.x_kpc) || !Number.isFinite(sp.y_kpc)) continue;
        const px = mapX(sp.x_kpc);
        const py = mapY(sp.y_kpc);
        const isLead = sp.arm === 'leading';
        ctx.fillStyle = isLead ? t.cyan : t.rose;
        ctx.globalAlpha = 0.86;
        ctx.beginPath();
        ctx.arc(px, py, 2.7, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1.0;
    }

    // Progenitor marker at t = 0
    if (
      Array.isArray(d.initial_pos_kpc) &&
      Number.isFinite(d.initial_pos_kpc[0]) &&
      Number.isFinite(d.initial_pos_kpc[1])
    ) {
      const p0x = mapX(d.initial_pos_kpc[0]);
      const p0y = mapY(d.initial_pos_kpc[1]);
      ctx.fillStyle = t.accent;
      ctx.strokeStyle = t.isLight ? '#111318' : '#ffffff';
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.arc(p0x, p0y, 5.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }

    ctx.restore();

    // Compact legend top-right
    const lx = ox + side - 122;
    const ly = oy + 10;
    ctx.fillStyle = t.isLight ? 'rgba(255,255,255,0.88)' : 'rgba(13,16,23,0.82)';
    ctx.strokeStyle = t.border;
    ctx.lineWidth = 1;
    ctx.fillRect(lx, ly, 114, 58);
    ctx.strokeRect(lx, ly, 114, 58);

    const legendItems: Array<[string, string]> = [
      ['Progenitor (t=0)', t.accent],
      ['Leading Arm (L1)', t.cyan],
      ['Trailing Arm (L2)', t.rose],
    ];
    ctx.font = `500 9.8px ${UI_SANS}`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    legendItems.forEach(([label, col], idx) => {
      const yRow = ly + 12 + idx * 17;
      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.arc(lx + 11, yRow, 3.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = t.textSec;
      ctx.fillText(label, lx + 20, yRow);
    });
  }

  private drawMeridionalRZ(): void {
    const d = this.data;
    if (!d || !this.rzCanvas) return;
    const setup = setupHiDpiCanvas(this.rzCanvas);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const t = getPlotTheme();

    ctx.fillStyle = t.panelBg;
    ctx.fillRect(0, 0, w, h);

    const pad = { l: 58, r: 24, t: 24, b: 44 };
    const pw = w - pad.l - pad.r;
    const ph = h - pad.t - pad.b;
    if (pw <= 0 || ph <= 0) return;

    const orbitPts = filterObjectArray<OrbitPoint>(d.orbit_points);
    const streamPts = filterObjectArray<TidalStreamParticle>(d.stream_particles);

    let maxR = 12.0;
    let maxZ = 4.0;
    for (const pt of orbitPts) {
      if (Number.isFinite(pt.r_cyl_kpc)) maxR = Math.max(maxR, pt.r_cyl_kpc);
      if (Number.isFinite(pt.z_kpc)) maxZ = Math.max(maxZ, Math.abs(pt.z_kpc));
    }
    if (this.showStream) {
      for (const sp of streamPts) {
        if (Number.isFinite(sp.r_cyl_kpc)) maxR = Math.max(maxR, sp.r_cyl_kpc);
        if (Number.isFinite(sp.z_kpc)) maxZ = Math.max(maxZ, Math.abs(sp.z_kpc));
      }
    }
    const rMax = safeCeilAxisBound(maxR, 1.14, 5, 5);
    const zLim = safeCeilAxisBound(maxZ, 1.25, 2, 2.0);

    const mapR = (r: number) => pad.l + (r / rMax) * pw;
    const mapZ = (z: number) => pad.t + (0.5 - (z / zLim) * 0.5) * ph;

    // Grid
    ctx.strokeStyle = t.grid;
    ctx.lineWidth = 1;
    ctx.font = `500 10.5px ${UI_SANS}`;
    ctx.fillStyle = t.textMuted;
    for (let i = 0; i <= 4; i++) {
      const rv = (rMax * i) / 4;
      const gx = mapR(rv);
      ctx.beginPath();
      ctx.moveTo(gx, pad.t);
      ctx.lineTo(gx, pad.t + ph);
      ctx.stroke();
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillText(rv.toFixed(0), gx, pad.t + ph + 6);

      const zv = -zLim + (2 * zLim * i) / 4;
      const gy = mapZ(zv);
      ctx.beginPath();
      ctx.moveTo(pad.l, gy);
      ctx.lineTo(pad.l + pw, gy);
      ctx.stroke();
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.fillText(zv.toFixed(0), pad.l - 6, gy);
    }

    ctx.strokeStyle = t.border;
    ctx.strokeRect(pad.l, pad.t, pw, ph);

    drawMathText(ctx, 'R (kpc)', pad.l + pw * 0.5, pad.t + ph + 28, {
      color: t.textSec,
      align: 'center',
      size: 11.5,
    });
    ctx.save();
    ctx.translate(16, pad.t + ph * 0.5);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'Z (kpc)', 0, 0, { color: t.textSec, align: 'center', size: 11.5 });
    ctx.restore();

    ctx.save();
    ctx.beginPath();
    ctx.rect(pad.l, pad.t, pw, ph);
    ctx.clip();

    // Galactic disk midplane slab
    if (this.showSolarCircle) {
      const diskH = Math.max(4, mapZ(-0.35) - mapZ(0.35));
      const diskW = mapR(Math.min(15.0, rMax)) - pad.l;
      ctx.fillStyle = t.isLight ? 'rgba(154, 101, 8, 0.14)' : 'rgba(234, 179, 8, 0.15)';
      ctx.fillRect(pad.l, mapZ(0) - diskH * 0.5, diskW, diskH);

      ctx.strokeStyle = t.isLight ? 'rgba(154,101,8,0.45)' : 'rgba(234,179,8,0.42)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(pad.l, mapZ(0));
      ctx.lineTo(pad.l + pw, mapZ(0));
      ctx.stroke();

      // Sun marker
      ctx.fillStyle = t.accent;
      ctx.beginPath();
      ctx.arc(mapR(8.2), mapZ(0.02), 3.4, 0, Math.PI * 2);
      ctx.fill();
    }

    // R_peri, R_apo, Z_max envelope guides
    const diag = d.diagnostics;
    const rPeri = finiteOr(diag?.r_peri_kpc, 0);
    const rApo = finiteOr(diag?.r_apo_kpc, rMax);
    ctx.save();
    ctx.setLineDash([4, 4]);
    ctx.strokeStyle = t.isLight ? 'rgba(109, 40, 217, 0.45)' : 'rgba(167, 139, 250, 0.45)';
    ctx.lineWidth = 1.1;
    const xPeri = mapR(rPeri);
    const xApo = mapR(rApo);
    ctx.beginPath();
    ctx.moveTo(xPeri, pad.t);
    ctx.lineTo(xPeri, pad.t + ph);
    ctx.moveTo(xApo, pad.t);
    ctx.lineTo(xApo, pad.t + ph);
    ctx.stroke();
    ctx.restore();

    // Orbit rosette in (R, Z)
    if (orbitPts.length > 1) {
      ctx.strokeStyle = t.isLight ? 'rgba(29, 78, 216, 0.72)' : 'rgba(96, 165, 250, 0.72)';
      ctx.lineWidth = 1.45;
      ctx.beginPath();
      let started = false;
      for (const pt of orbitPts) {
        if (!Number.isFinite(pt.r_cyl_kpc) || !Number.isFinite(pt.z_kpc)) continue;
        const px = mapR(pt.r_cyl_kpc);
        const py = mapZ(pt.z_kpc);
        if (!started) {
          ctx.moveTo(px, py);
          started = true;
        } else {
          ctx.lineTo(px, py);
        }
      }
      ctx.stroke();
    }

    // Stream particles in (R, Z)
    if (this.showStream) {
      for (const sp of streamPts) {
        if (!Number.isFinite(sp.r_cyl_kpc) || !Number.isFinite(sp.z_kpc)) continue;
        ctx.fillStyle = sp.arm === 'leading' ? t.cyan : t.rose;
        ctx.globalAlpha = 0.85;
        ctx.beginPath();
        ctx.arc(mapR(sp.r_cyl_kpc), mapZ(sp.z_kpc), 2.5, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1.0;
    }

    // Progenitor marker
    if (
      Array.isArray(d.initial_pos_kpc) &&
      Number.isFinite(d.initial_pos_kpc[0]) &&
      Number.isFinite(d.initial_pos_kpc[1]) &&
      Number.isFinite(d.initial_pos_kpc[2])
    ) {
      const r0 = Math.hypot(d.initial_pos_kpc[0], d.initial_pos_kpc[1]);
      ctx.fillStyle = t.accent;
      ctx.strokeStyle = t.isLight ? '#111318' : '#ffffff';
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.arc(mapR(r0), mapZ(d.initial_pos_kpc[2]), 5.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }

    // Envelope labels
    ctx.font = `600 9.5px ${UI_SANS}`;
    ctx.fillStyle = t.violet;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    drawMathText(ctx, `R_{peri} = ${rPeri.toFixed(1)} kpc`, Math.min(pad.l + pw - 96, xPeri + 4), pad.t + 6, {
      color: t.violet,
      size: 10,
      align: 'left',
      baseline: 'top',
    });
    drawMathText(ctx, `R_{apo} = ${rApo.toFixed(1)} kpc`, Math.max(pad.l + 4, Math.min(pad.l + pw - 96, xApo - 88)), pad.t + 20, {
      color: t.violet,
      size: 10,
      align: 'left',
      baseline: 'top',
    });

    ctx.restore();
  }

  private drawLindbladELz(): void {
    const d = this.data;
    if (!d || !this.lindbladCanvas) return;
    const setup = setupHiDpiCanvas(this.lindbladCanvas);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const t = getPlotTheme();

    ctx.fillStyle = t.panelBg;
    ctx.fillRect(0, 0, w, h);

    const pad = { l: 64, r: 22, t: 24, b: 46 };
    const pw = w - pad.l - pad.r;
    const ph = h - pad.t - pad.b;
    if (pw <= 0 || ph <= 0) return;

    const lzMin = -4200;
    const lzMax = 4200;
    const eMin = -2.45; // in 10^5 (km/s)^2
    const eMax = -0.35;

    const mapX = (lz: number) => pad.l + ((lz - lzMin) / (lzMax - lzMin)) * pw;
    const mapY = (e5: number) => pad.t + ((eMax - e5) / (eMax - eMin)) * ph;

    // Grid
    ctx.strokeStyle = t.grid;
    ctx.lineWidth = 1;
    ctx.font = `500 10.5px ${UI_SANS}`;
    ctx.fillStyle = t.textMuted;
    for (const lzTick of [-4000, -2000, 0, 2000, 4000]) {
      const gx = mapX(lzTick);
      ctx.beginPath();
      ctx.moveTo(gx, pad.t);
      ctx.lineTo(gx, pad.t + ph);
      ctx.stroke();
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillText(lzTick === 0 ? '0' : `${(lzTick / 1000).toFixed(0)}k`, gx, pad.t + ph + 6);
    }
    for (let eTick = -2.4; eTick <= -0.39; eTick += 0.4) {
      const gy = mapY(eTick);
      ctx.beginPath();
      ctx.moveTo(pad.l, gy);
      ctx.lineTo(pad.l + pw, gy);
      ctx.stroke();
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.fillText(eTick.toFixed(1), pad.l - 6, gy);
    }

    ctx.strokeStyle = t.border;
    ctx.strokeRect(pad.l, pad.t, pw, ph);

    drawMathText(ctx, 'L_z (kpc km s^{-1})', pad.l + pw * 0.5, pad.t + ph + 30, {
      color: t.textSec,
      align: 'center',
      size: 11.5,
    });
    ctx.save();
    ctx.translate(16, pad.t + ph * 0.5);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'E (10^5 km^2 s^{-2})', 0, 0, {
      color: t.textSec,
      align: 'center',
      size: 11.5,
    });
    ctx.restore();

    ctx.save();
    ctx.beginPath();
    ctx.rect(pad.l, pad.t, pw, ph);
    ctx.clip();

    // Forbidden region below E_circ(L_z)
    const bnd = filterObjectArray<LindbladBoundaryPoint>(d.lindblad_boundary).filter(
      (pt) => Number.isFinite(pt.lz_kpc_kms) && Number.isFinite(pt.energy_kms2),
    );
    if (bnd.length > 2) {
      ctx.fillStyle = t.isLight ? 'rgba(17, 19, 24, 0.06)' : 'rgba(255, 255, 255, 0.045)';
      ctx.beginPath();
      ctx.moveTo(mapX(bnd[0].lz_kpc_kms), pad.t + ph);
      for (const pt of bnd) {
        ctx.lineTo(mapX(pt.lz_kpc_kms), mapY(pt.energy_kms2 * 1e-5));
      }
      ctx.lineTo(mapX(bnd[bnd.length - 1].lz_kpc_kms), pad.t + ph);
      ctx.closePath();
      ctx.fill();

      ctx.strokeStyle = t.slate;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      bnd.forEach((pt, idx) => {
        const px = mapX(pt.lz_kpc_kms);
        const py = mapY(pt.energy_kms2 * 1e-5);
        if (idx === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.stroke();
    }

    // L_z = 0 retrograde / prograde divider
    ctx.save();
    ctx.setLineDash([4, 4]);
    ctx.strokeStyle = t.border;
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(mapX(0), pad.t);
    ctx.lineTo(mapX(0), pad.t + ph);
    ctx.stroke();
    ctx.restore();

    ctx.font = `600 10px ${UI_SANS}`;
    ctx.fillStyle = t.textMuted;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText('RETROGRADE (Lz < 0)', pad.l + 8, pad.t + 7);
    ctx.textAlign = 'right';
    ctx.fillText('PROGRADE (Lz > 0)', pad.l + pw - 8, pad.t + 7);

    // 12 Gaia DR3 benchmarks
    if (this.showBenchmarks) {
      const placedLabels: Array<{ x: number; y: number }> = [];
      for (const b of filterObjectArray<GaiaHaloBenchmark>(d.gaia_benchmarks)) {
        if (!Number.isFinite(b.lz_kpc_kms) || !Number.isFinite(b.energy_kms2)) continue;
        const px = mapX(b.lz_kpc_kms);
        const py = mapY(b.energy_kms2 * 1e-5);
        const col = categoryColor(b.category, t);
        ctx.fillStyle = col;
        ctx.strokeStyle = t.panelBg;
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.arc(px, py, 4.4, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();

        // Short clean label with collision offset
        const shortName = String(b.name ?? '')
          .replace(' (Thin Disk)', '')
          .replace(' (Solar Nbh)', '')
          .replace(' (NGC 5139)', '')
          .replace(' (NGC 104)', '')
          .replace(' (NGC 6341)', '')
          .replace(' Cold Stream', '')
          .replace(' Stream', '')
          .replace(' Merger', '')
          .replace(' Dwarf', '');
        let ly = py - 8;
        let placeLeft = px > pad.l + pw - 75;
        if (b.id === 'm92') {
          placeLeft = true;
          ly = py - 4;
        } else if (b.id === '47_tuc') {
          ly = py + 9;
        } else if (b.id === 'omega_cen') {
          placeLeft = true;
          ly = py + 2;
        }
        for (const prev of placedLabels) {
          if (Math.abs(prev.x - px) < 76 && Math.abs(prev.y - ly) < 13) {
            ly += 14;
          }
        }
        placedLabels.push({ x: px, y: ly });
        ctx.font = `500 9.4px ${UI_SANS}`;
        ctx.fillStyle = t.textSec;
        ctx.textAlign = placeLeft ? 'right' : 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(shortName, px + (placeLeft ? -7 : 7), ly);
      }
    }

    // Active target star
    if (Number.isFinite(d.diagnostics?.lz_kpc_kms) && Number.isFinite(d.diagnostics?.energy_kms2)) {
      const tx = mapX(d.diagnostics.lz_kpc_kms);
      const ty = mapY(d.diagnostics.energy_kms2 * 1e-5);
      ctx.strokeStyle = t.accent;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(tx, ty, 8.5, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = t.accent;
      ctx.beginPath();
      ctx.arc(tx, ty, 4.5, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.restore();
  }

  private drawToomrePlane(): void {
    const d = this.data;
    if (!d || !this.toomreCanvas) return;
    const setup = setupHiDpiCanvas(this.toomreCanvas);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const t = getPlotTheme();

    ctx.fillStyle = t.panelBg;
    ctx.fillRect(0, 0, w, h);

    const pad = { l: 60, r: 22, t: 24, b: 46 };
    const pw = w - pad.l - pad.r;
    const ph = h - pad.t - pad.b;
    if (pw <= 0 || ph <= 0) return;

    const vMin = -340;
    const vMax = 340;
    const vpMax = 380;

    const mapX = (v: number) => pad.l + ((v - vMin) / (vMax - vMin)) * pw;
    const mapY = (vp: number) => pad.t + ((vpMax - vp) / vpMax) * ph;

    // Grid
    ctx.strokeStyle = t.grid;
    ctx.lineWidth = 1;
    ctx.font = `500 10.5px ${UI_SANS}`;
    ctx.fillStyle = t.textMuted;
    for (const vTick of [-300, -200, -100, 0, 100, 200, 300]) {
      const gx = mapX(vTick);
      ctx.beginPath();
      ctx.moveTo(gx, pad.t);
      ctx.lineTo(gx, pad.t + ph);
      ctx.stroke();
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillText(String(vTick), gx, pad.t + ph + 6);
    }
    for (let yTick = 0; yTick <= 350; yTick += 50) {
      const gy = mapY(yTick);
      ctx.beginPath();
      ctx.moveTo(pad.l, gy);
      ctx.lineTo(pad.l + pw, gy);
      ctx.stroke();
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(yTick), pad.l - 6, gy);
    }

    ctx.strokeStyle = t.border;
    ctx.strokeRect(pad.l, pad.t, pw, ph);

    drawMathText(ctx, 'V = v_\u03c6 (km s^{-1})', pad.l + pw * 0.5, pad.t + ph + 30, {
      color: t.textSec,
      align: 'center',
      size: 11.5,
    });
    ctx.save();
    ctx.translate(16, pad.t + ph * 0.5);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'sqrt(U^2 + W^2) (km s^{-1})', 0, 0, {
      color: t.textSec,
      align: 'center',
      size: 11.5,
    });
    ctx.restore();

    ctx.save();
    ctx.beginPath();
    ctx.rect(pad.l, pad.t, pw, ph);
    ctx.clip();

    // Constant total-velocity semicircles around LSR (V = vc_solar, v_perp = 0)
    const vLsr = finiteOr(d.diagnostics?.vc_solar_kms, 230);
    const drawToomreArc = (radiusKms: number, stroke: string, label: string) => {
      ctx.save();
      ctx.setLineDash([5, 4]);
      ctx.strokeStyle = stroke;
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      const steps = 64;
      for (let i = 0; i <= steps; i++) {
        const theta = (Math.PI * i) / steps;
        const vx = vLsr + radiusKms * Math.cos(theta);
        const vy = radiusKms * Math.sin(theta);
        const px = mapX(vx);
        const py = mapY(vy);
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.stroke();
      ctx.restore();
      ctx.font = `600 9.5px ${UI_SANS}`;
      ctx.fillStyle = stroke;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'bottom';
      ctx.fillText(label, mapX(vLsr - radiusKms * 0.08), mapY(radiusKms * 0.99) - 4);
    };

    drawToomreArc(70, t.emerald, 'Thin Disk (< 70 km/s)');
    drawToomreArc(180, t.teal, 'Thick Disk (< 180 km/s)');

    // V = 0 retrograde line
    ctx.save();
    ctx.setLineDash([3, 4]);
    ctx.strokeStyle = t.border;
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(mapX(0), pad.t);
    ctx.lineTo(mapX(0), pad.t + ph);
    ctx.stroke();
    ctx.restore();

    ctx.font = `600 10px ${UI_SANS}`;
    ctx.fillStyle = t.textMuted;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText('HALO (RETROGRADE)', pad.l + 8, pad.t + 7);
    ctx.textAlign = 'right';
    ctx.fillText('HALO (PROGRADE)', pad.l + pw - 8, pad.t + 7);

    // 12 Gaia DR3 benchmarks
    if (this.showBenchmarks) {
      const placed: Array<{ x: number; y: number }> = [];
      for (const b of filterObjectArray<GaiaHaloBenchmark>(d.gaia_benchmarks)) {
        if (!Number.isFinite(b.v_phi_kms) || !Number.isFinite(b.v_perp_kms)) continue;
        const px = mapX(b.v_phi_kms);
        const py = mapY(b.v_perp_kms);
        const col = categoryColor(b.category, t);
        ctx.fillStyle = col;
        ctx.strokeStyle = t.panelBg;
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.arc(px, py, 4.4, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();

        const shortName = String(b.name ?? '')
          .replace(' (Thin Disk)', '')
          .replace(' (Solar Nbh)', '')
          .replace(' (NGC 5139)', '')
          .replace(' (NGC 104)', '')
          .replace(' (NGC 6341)', '')
          .replace(' Cold Stream', '')
          .replace(' Stream', '')
          .replace(' Merger', '')
          .replace(' Dwarf', '');
        let ly = py - 8;
        let placeLeft = px > pad.l + pw - 75;
        if (b.id === 'thick_disk') {
          placeLeft = true;
          ly = py + 2;
        }
        for (const prev of placed) {
          if (Math.abs(prev.x - px) < 65 && Math.abs(prev.y - ly) < 13) {
            ly += 14;
          }
        }
        placed.push({ x: px, y: ly });
        ctx.font = `500 9.4px ${UI_SANS}`;
        ctx.fillStyle = t.textSec;
        ctx.textAlign = placeLeft ? 'right' : 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(shortName, px + (placeLeft ? -7 : 7), ly);
      }
    }

    // Active target star
    if (Number.isFinite(d.diagnostics?.v_phi0_kms) && Number.isFinite(d.diagnostics?.v_perp0_kms)) {
      const tx = mapX(d.diagnostics.v_phi0_kms);
      const ty = mapY(d.diagnostics.v_perp0_kms);
      ctx.strokeStyle = t.accent;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(tx, ty, 8.5, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = t.accent;
      ctx.beginPath();
      ctx.arc(tx, ty, 4.5, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.restore();
  }

  private drawRotationCurve(): void {
    const d = this.data;
    if (!d || !this.rotCanvas) return;
    const setup = setupHiDpiCanvas(this.rotCanvas);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const t = getPlotTheme();

    ctx.fillStyle = t.panelBg;
    ctx.fillRect(0, 0, w, h);

    const pad = { l: 58, r: 22, t: 24, b: 46 };
    const pw = w - pad.l - pad.r;
    const ph = h - pad.t - pad.b;
    if (pw <= 0 || ph <= 0) return;

    const rMax = 35.0;
    const vMax = 300.0;
    const mapX = (r: number) => pad.l + (r / rMax) * pw;
    const mapY = (v: number) => pad.t + ((vMax - v) / vMax) * ph;

    // Grid
    ctx.strokeStyle = t.grid;
    ctx.lineWidth = 1;
    ctx.font = `500 10.5px ${UI_SANS}`;
    ctx.fillStyle = t.textMuted;
    for (let rt = 0; rt <= 35; rt += 5) {
      const gx = mapX(rt);
      ctx.beginPath();
      ctx.moveTo(gx, pad.t);
      ctx.lineTo(gx, pad.t + ph);
      ctx.stroke();
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillText(String(rt), gx, pad.t + ph + 6);
    }
    for (let vt = 0; vt <= 300; vt += 50) {
      const gy = mapY(vt);
      ctx.beginPath();
      ctx.moveTo(pad.l, gy);
      ctx.lineTo(pad.l + pw, gy);
      ctx.stroke();
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(vt), pad.l - 6, gy);
    }

    ctx.strokeStyle = t.border;
    ctx.strokeRect(pad.l, pad.t, pw, ph);

    drawMathText(ctx, 'Galactocentric Radius R (kpc)', pad.l + pw * 0.5, pad.t + ph + 30, {
      color: t.textSec,
      align: 'center',
      size: 11.5,
    });
    ctx.save();
    ctx.translate(16, pad.t + ph * 0.5);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'Circular Velocity v_c (km s^{-1})', 0, 0, {
      color: t.textSec,
      align: 'center',
      size: 11.5,
    });
    ctx.restore();

    ctx.save();
    ctx.beginPath();
    ctx.rect(pad.l, pad.t, pw, ph);
    ctx.clip();

    // Solar circle vertical guide
    if (this.showSolarCircle) {
      const xSun = mapX(8.2);
      ctx.save();
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = t.isLight ? 'rgba(154,101,8,0.5)' : 'rgba(234,179,8,0.45)';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(xSun, pad.t);
      ctx.lineTo(xSun, pad.t + ph);
      ctx.stroke();
      ctx.restore();
      drawMathText(ctx, `R_0 = 8.2 kpc`, xSun + 5, pad.t + 8, {
        color: t.accent,
        size: 10,
        align: 'left',
        baseline: 'top',
      });
    }

    const rotCurve = filterObjectArray<RotationCurveSample>(d.rotation_curve);
    const drawCurve = (
      selector: (s: RotationCurveSample) => number,
      color: string,
      width: number,
      dash: number[],
    ) => {
      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.setLineDash(dash);
      ctx.beginPath();
      let started = false;
      for (const s of rotCurve) {
        const v = selector(s);
        if (!Number.isFinite(s.r_kpc) || !Number.isFinite(v)) continue;
        const px = mapX(s.r_kpc);
        const py = mapY(v);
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

    drawCurve((s) => s.v_bulge_kms, t.violet, 1.5, [2, 3]);
    drawCurve((s) => s.v_disk_kms, t.emerald, 1.7, [6, 4]);
    drawCurve((s) => s.v_halo_kms, t.cyan, 1.8, [8, 4]);
    drawCurve((s) => s.v_total_kms, t.accent, 2.6, []);

    // Eilers+19 Milky Way rotation curve data points with error bars
    if (this.showBenchmarks) {
      ctx.strokeStyle = t.rose;
      ctx.fillStyle = t.rose;
      ctx.lineWidth = 1.3;
      for (const obs of filterObjectArray<EilersObsPoint>(d.eilers19_obs)) {
        if (
          !Number.isFinite(obs.r_kpc) ||
          !Number.isFinite(obs.v_circ_kms) ||
          !Number.isFinite(obs.v_err_kms)
        ) {
          continue;
        }
        const px = mapX(obs.r_kpc);
        const py = mapY(obs.v_circ_kms);
        const yHi = mapY(obs.v_circ_kms + obs.v_err_kms);
        const yLo = mapY(obs.v_circ_kms - obs.v_err_kms);
        ctx.beginPath();
        ctx.moveTo(px, yHi);
        ctx.lineTo(px, yLo);
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(px, py, 3.0, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    ctx.restore();

    // Legend box top-right
    const lx = pad.l + pw - 144;
    const ly = pad.t + 8;
    ctx.fillStyle = t.isLight ? 'rgba(255,255,255,0.9)' : 'rgba(13,16,23,0.84)';
    ctx.strokeStyle = t.border;
    ctx.lineWidth = 1;
    ctx.fillRect(lx, ly, 136, 92);
    ctx.strokeRect(lx, ly, 136, 92);

    const items: Array<[string, string]> = [
      ['Total v_c(R)', t.accent],
      ['NFW Halo', t.cyan],
      ['Miyamoto-Nagai Disk', t.emerald],
      ['Hernquist Bulge', t.violet],
      ['Eilers+19 Gaia DR2', t.rose],
    ];
    items.forEach(([label, col], idx) => {
      const yRow = ly + 12 + idx * 17;
      ctx.strokeStyle = col;
      ctx.fillStyle = col;
      ctx.lineWidth = idx === 0 ? 2.4 : 1.7;
      if (idx === 4) {
        ctx.beginPath();
        ctx.arc(lx + 12, yRow, 3, 0, Math.PI * 2);
        ctx.fill();
      } else {
        ctx.beginPath();
        ctx.moveTo(lx + 7, yRow);
        ctx.lineTo(lx + 19, yRow);
        ctx.stroke();
      }
      drawMathText(ctx, label, lx + 24, yRow, {
        color: t.textSec,
        size: 9.8,
        align: 'left',
        baseline: 'middle',
      });
    });
  }

  private drawRadialVerticalActions(): void {
    const d = this.data;
    if (!d || !this.actionsCanvas) return;
    const setup = setupHiDpiCanvas(this.actionsCanvas);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const t = getPlotTheme();

    ctx.fillStyle = t.panelBg;
    ctx.fillRect(0, 0, w, h);

    const padL = 56;
    const padR = 20;
    const padT = 20;
    const padB = 42;
    const gap = 26;
    const availH = h - padT - padB - gap;
    const hTop = Math.floor(availH * 0.52);
    const hBot = availH - hTop;
    const pw = w - padL - padR;
    if (pw <= 0 || hTop <= 0 || hBot <= 0) return;

    const orbitPts = filterObjectArray<OrbitPoint>(d.orbit_points);
    const tMax = Math.max(0.5, finiteOr(d.t_gyr, 3.0));
    const mapT = (tg: number) => padL + (tg / tMax) * pw;

    // Upper panel: R(t)
    const rMinVal = Math.max(0, Math.min(finiteOr(d.diagnostics?.r_peri_kpc, 0), Number.MAX_VALUE / 4) * 0.85);
    const rMaxVal = Math.max(
      rMinVal + 2.0,
      Math.min(finiteOr(d.diagnostics?.r_apo_kpc, 12), Number.MAX_VALUE / 4) * 1.12,
    );
    const mapR = (r: number) => padT + ((rMaxVal - r) / (rMaxVal - rMinVal)) * hTop;

    ctx.strokeStyle = t.grid;
    ctx.lineWidth = 1;
    ctx.font = `500 10px ${UI_SANS}`;
    ctx.fillStyle = t.textMuted;
    for (let i = 0; i <= 3; i++) {
      const rv = rMinVal + ((rMaxVal - rMinVal) * i) / 3;
      const gy = mapR(rv);
      ctx.beginPath();
      ctx.moveTo(padL, gy);
      ctx.lineTo(padL + pw, gy);
      ctx.stroke();
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.fillText(rv.toFixed(1), padL - 6, gy);
    }
    ctx.strokeStyle = t.border;
    ctx.strokeRect(padL, padT, pw, hTop);

    ctx.save();
    ctx.beginPath();
    ctx.rect(padL, padT, pw, hTop);
    ctx.clip();
    ctx.strokeStyle = t.cyan;
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    let startedR = false;
    for (const pt of orbitPts) {
      if (!Number.isFinite(pt.t_gyr) || !Number.isFinite(pt.r_sph_kpc)) continue;
      const px = mapT(pt.t_gyr);
      const py = mapR(pt.r_sph_kpc);
      if (!startedR) {
        ctx.moveTo(px, py);
        startedR = true;
      } else {
        ctx.lineTo(px, py);
      }
    }
    ctx.stroke();
    ctx.restore();

    ctx.save();
    ctx.translate(16, padT + hTop * 0.5);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'r(t) (kpc)', 0, 0, { color: t.cyan, align: 'center', size: 11 });
    ctx.restore();

    drawMathText(
      ctx,
      `T_R = ${safeFixed(d.diagnostics?.t_radial_gyr, 2)} Gyr\u2003J_R = ${safeFixed(d.diagnostics?.j_r_kpc_kms, 0)} kpc km s^{-1}`,
      padL + pw - 6,
      padT + 6,
      { color: t.textSec, align: 'right', baseline: 'top', size: 10 },
    );

    // Lower panel: Z(t)
    const top2 = padT + hTop + gap;
    const zLim = Math.max(
      0.5,
      Math.min(finiteOr(d.diagnostics?.z_max_kpc, 5), Number.MAX_VALUE / 4) * 1.25,
    );
    const mapZ = (z: number) => top2 + (0.5 - (z / zLim) * 0.5) * hBot;

    ctx.strokeStyle = t.grid;
    ctx.lineWidth = 1;
    for (let i = 0; i <= 4; i++) {
      const tv = (tMax * i) / 4;
      const gx = mapT(tv);
      ctx.beginPath();
      ctx.moveTo(gx, padT);
      ctx.lineTo(gx, padT + hTop);
      ctx.moveTo(gx, top2);
      ctx.lineTo(gx, top2 + hBot);
      ctx.stroke();
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillStyle = t.textMuted;
      ctx.fillText(tv.toFixed(2), gx, top2 + hBot + 5);
    }
    for (const zt of [-zLim, 0, zLim]) {
      const gy = mapZ(zt);
      ctx.beginPath();
      ctx.moveTo(padL, gy);
      ctx.lineTo(padL + pw, gy);
      ctx.stroke();
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = t.textMuted;
      ctx.fillText(zt.toFixed(1), padL - 6, gy);
    }
    ctx.strokeStyle = t.border;
    ctx.strokeRect(padL, top2, pw, hBot);

    ctx.save();
    ctx.beginPath();
    ctx.rect(padL, top2, pw, hBot);
    ctx.clip();
    ctx.strokeStyle = t.amber;
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    let startedZ = false;
    for (const pt of orbitPts) {
      if (!Number.isFinite(pt.t_gyr) || !Number.isFinite(pt.z_kpc)) continue;
      const px = mapT(pt.t_gyr);
      const py = mapZ(pt.z_kpc);
      if (!startedZ) {
        ctx.moveTo(px, py);
        startedZ = true;
      } else {
        ctx.lineTo(px, py);
      }
    }
    ctx.stroke();
    ctx.restore();

    ctx.save();
    ctx.translate(16, top2 + hBot * 0.5);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'Z(t) (kpc)', 0, 0, { color: t.amber, align: 'center', size: 11 });
    ctx.restore();

    drawMathText(
      ctx,
      `T_\u03c6 = ${safeFixed(d.diagnostics?.t_azimuthal_gyr, 2)} Gyr\u2003J_z = ${safeFixed(d.diagnostics?.j_z_kpc_kms, 0)} kpc km s^{-1}`,
      padL + pw - 6,
      top2 + 6,
      { color: t.textSec, align: 'right', baseline: 'top', size: 10 },
    );

    drawMathText(ctx, 'Time t (Gyr)', padL + pw * 0.5, top2 + hBot + 26, {
      color: t.textSec,
      align: 'center',
      size: 11.5,
    });
  }

  private drawEnergyConservation(): void {
    const d = this.data;
    if (!d || !this.energyCanvas) return;
    const setup = setupHiDpiCanvas(this.energyCanvas);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const t = getPlotTheme();

    ctx.fillStyle = t.panelBg;
    ctx.fillRect(0, 0, w, h);

    const pad = { l: 64, r: 22, t: 18, b: 36 };
    const pw = w - pad.l - pad.r;
    const ph = h - pad.t - pad.b;
    if (pw <= 0 || ph <= 0) return;

    const tMax = Math.max(0.5, finiteOr(d.t_gyr, 3.0));
    const logMin = -15.0;
    const logMax = -4.0;
    const mapX = (tg: number) => pad.l + (tg / tMax) * pw;
    const mapY = (lg: number) =>
      pad.t + ((logMax - Math.max(logMin, Math.min(logMax, lg))) / (logMax - logMin)) * ph;

    ctx.strokeStyle = t.grid;
    ctx.lineWidth = 1;
    ctx.font = `500 10px ${UI_SANS}`;
    ctx.fillStyle = t.textMuted;
    for (const lg of [-14, -12, -10, -8, -6]) {
      const gy = mapY(lg);
      ctx.beginPath();
      ctx.moveTo(pad.l, gy);
      ctx.lineTo(pad.l + pw, gy);
      ctx.stroke();
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.fillText(`1e${lg}`, pad.l - 6, gy);
    }
    for (let i = 0; i <= 4; i++) {
      const tv = (tMax * i) / 4;
      const gx = mapX(tv);
      ctx.beginPath();
      ctx.moveTo(gx, pad.t);
      ctx.lineTo(gx, pad.t + ph);
      ctx.stroke();
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillText(`${tv.toFixed(1)} Gyr`, gx, pad.t + ph + 5);
    }

    ctx.strokeStyle = t.border;
    ctx.strokeRect(pad.l, pad.t, pw, ph);

    // Tolerance reference line at 1e-6
    const yTol = mapY(-6.0);
    ctx.save();
    ctx.setLineDash([5, 4]);
    ctx.strokeStyle = t.amber;
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(pad.l, yTol);
    ctx.lineTo(pad.l + pw, yTol);
    ctx.stroke();
    ctx.restore();
    ctx.font = `600 9.5px ${UI_SANS}`;
    ctx.fillStyle = t.amber;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'bottom';
    ctx.fillText('Symplectic Bound (1e-6)', pad.l + pw - 6, yTol - 3);

    // Energy drift curve
    const orbitPts = filterObjectArray<OrbitPoint>(d.orbit_points);
    ctx.strokeStyle = t.emerald;
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    let startedE = false;
    for (const pt of orbitPts) {
      if (!Number.isFinite(pt.t_gyr) || !Number.isFinite(pt.rel_energy_err)) continue;
      const lg = Math.log10(Math.max(1e-15, pt.rel_energy_err));
      const px = mapX(pt.t_gyr);
      const py = mapY(lg);
      if (!startedE) {
        ctx.moveTo(px, py);
        startedE = true;
      } else {
        ctx.lineTo(px, py);
      }
    }
    ctx.stroke();

    ctx.save();
    ctx.translate(15, pad.t + ph * 0.5);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, '|Delta E / E_0|', 0, 0, { color: t.textSec, align: 'center', size: 10.5 });
    ctx.restore();

    const nSteps = Number.isFinite(d.diagnostics?.n_integration_steps)
      ? d.diagnostics.n_integration_steps
      : 0;
    const dtMyr = Number.isFinite(d.diagnostics?.dt_gyr)
      ? (d.diagnostics.dt_gyr * 1000).toFixed(2)
      : '--';
    drawMathText(
      ctx,
      `${this.activeLabel}   N = ${nSteps} steps (dt = ${dtMyr} Myr)`,
      pad.l + 8,
      pad.t + 6,
      { color: t.textSec, align: 'left', baseline: 'top', size: 10 },
    );
  }

  destroy(): void {
    this.destroyed = true;
    this._cancelPendingRafs();
    this._unbindRovingTablists();
    this.close({ silent: true });
    this.abortPendingRequests();
    this._unsubBackdropGuard?.();
    this._unsubBackdropGuard = null;
    this._focusTrap?.destroy();
    this._focusTrap = null;
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this._roTargetEl = null;
    this._unsubStore?.();
    this._unsubStore = null;
    this.data = null;
    this.el.remove();
  }
}
