import '../styles/radio-observatory-modal.css';
import { triggerBlobDownload } from '../lib/exportUtils';
import { API_BASE } from '../api/client';
import { readApiErrorMessage } from '../api/coreClient';
import { setLabRefusal } from '../lib/labRefusal';
import { store } from '../state/store';
import { uisfx } from '../utils/uisfx';
import { drawMathText, formatMathHtml, formatSciUnicode, measureMathText } from '../utils/mathFormat';
import { iconSvg } from './IconSprite';
import { ModalFocusTrap } from '../lib/modalFocusTrap';
import {
  evalStretchValue,
  Observatory2DInspector,
  prepareStretchContext,
  type Map2DDescriptor,
} from './Observatory2DInspector';

import { sampleRgb, type RgbStop } from '../utils/colorScale';
import { prepareHiDpiCanvas } from '../utils/canvasHiDpi';
import { safeFixed, safeLog10Fixed } from '../utils/safeFormat';
import { UI_SANS, UI_MONO } from '../utils/typography';
import { bindBackdropClickGuard, consumeEscapeEvent, hasOpenModalOverlay } from '../lib/modalOverlayGuard';
export type RadioSourceId = 'demo_cgm_disk' | 'demo_icm_halo' | 'active';
export type RadioBandId = 'lofar_150mhz' | 'vla_meerkat_1400mhz' | 'ska_10ghz';
export type RadioLayerId = 'stokes_i' | 'polarized_p' | 'f_pol' | 'spectral_alpha';

const VALID_RADIO_SOURCES: ReadonlySet<RadioSourceId> = new Set([
  'demo_cgm_disk',
  'demo_icm_halo',
  'active',
]);
const VALID_RADIO_BANDS: ReadonlySet<RadioBandId> = new Set([
  'lofar_150mhz',
  'vla_meerkat_1400mhz',
  'ska_10ghz',
]);
const VALID_RADIO_LAYERS: ReadonlySet<RadioLayerId> = new Set([
  'stokes_i',
  'polarized_p',
  'f_pol',
  'spectral_alpha',
]);
const MAX_RADIO_MAP_SIZE = 2048;

function finiteOr(val: unknown, fallback: number): number {
  return typeof val === 'number' && Number.isFinite(val) ? val : fallback;
}

function clampFinite(val: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(val)) return fallback;
  return Math.max(min, Math.min(max, val));
}

function truncateErrorText(err: unknown, maxLen = 180): string {
  const raw = err instanceof Error ? err.message : String(err ?? 'Unknown error');
  let clean = '';
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    clean += code < 0x20 || code === 0x7f ? ' ' : raw[i];
  }
  const collapsed = clean.replace(/\s+/g, ' ').trim() || 'Unknown error';
  return collapsed.length > maxLen ? `${collapsed.slice(0, maxLen - 3)}...` : collapsed;
}

function safeScheduleTimeout(fn: () => void, ms: number): number {
  const sched =
    typeof window !== 'undefined' && typeof window.setTimeout === 'function'
      ? window.setTimeout.bind(window)
      : setTimeout;
  return sched(fn, ms) as unknown as number;
}

function safeClearTimeout(id: number): void {
  const clear =
    typeof window !== 'undefined' && typeof window.clearTimeout === 'function'
      ? window.clearTimeout.bind(window)
      : clearTimeout;
  clear(id);
}

function isValidSynchrotronResponse(val: unknown): val is SynchrotronApiResponse {
  if (!val || typeof val !== 'object') return false;
  const d = val as Record<string, unknown>;
  const size = d.size;
  if (typeof size !== 'number' || !Number.isInteger(size) || size < 1 || size > MAX_RADIO_MAP_SIZE) {
    return false;
  }
  return (
    Array.isArray(d.stokes_i_jy_beam) &&
    Array.isArray(d.polarized_p_jy_beam) &&
    Array.isArray(d.f_pol) &&
    Array.isArray(d.spectral_alpha)
  );
}

function isValidHi21cmResponse(val: unknown): val is Hi21cmApiResponse {
  if (!val || typeof val !== 'object') return false;
  const d = val as Record<string, unknown>;
  return Array.isArray(d.vel_kms) && Array.isArray(d.flux_mjy);
}

interface BFieldQuiver {
  x_norm: number;
  y_norm: number;
  psi_b_rad: number;
  evpa_rad: number;
  p_jy_beam: number;
  f_pol: number;
  i_jy_beam: number;
}

interface SynchrotronApiResponse {
  source: string;
  snapshot_name: string;
  num_cells: number;
  band: RadioBandId;
  band_label: string;
  freq_mhz: number;
  wavelength_m: number;
  cre_model: string;
  p_index: number;
  alpha_theory: number;
  p0_intrinsic: number;
  size: number;
  view: string;
  half_extent_kpc: number;
  pixel_scale_kpc: number;
  distance_mpc: number;
  beam_fwhm_arcsec: number;
  beam_fwhm_kpc: number;
  beam_fwhm_pix: number;
  convolve_beam: boolean;
  has_bfield: boolean;
  redshift: number;
  stokes_i_jy_beam: number[];
  stokes_q_jy_beam: number[];
  stokes_u_jy_beam: number[];
  polarized_p_jy_beam: number[];
  f_pol: number[];
  evpa_rad: number[];
  psi_b_rad: number[];
  brightness_temp_k: number[];
  spectral_alpha: number[];
  stokes_i_mjy_sr: number[];
  peak_i_jy_beam: number;
  peak_p_jy_beam: number;
  peak_tb_k: number;
  total_flux_jy: number;
  mean_fpol: number;
  mean_fpol_150mhz: number;
  mean_fpol_1400mhz: number;
  mean_fpol_10ghz: number;
  depolarization_ratio: number;
  mean_alpha: number;
  max_abs_rm_rad_m2: number;
  quivers: BFieldQuiver[];
  elapsed_ms: number;
  apj_latex: string;
}

interface SparcGalaxyPoint {
  name: string;
  v_flat_kms: number;
  log_mbar: number;
  morph: string;
}

interface BtfrResult {
  m_star_msun: number;
  m_hi_msun: number;
  m_bar_msun: number;
  log_mbar: number;
  v_flat_kms: number;
  log_vflat: number;
  btfr_slope: number;
  btfr_intercept: number;
  btfr_scatter_dex: number;
  expected_log_mbar: number;
  delta_btfr_dex: number;
  has_stars: boolean;
  sparc_points: SparcGalaxyPoint[];
}

interface Hi21cmApiResponse {
  source: string;
  snapshot_name: string;
  distance_mpc: number;
  inclination_deg: number;
  channel_width_kms: number;
  sigma_turb_kms: number;
  vel_kms: number[];
  flux_mjy: number[];
  hi_mass_bin_msun: number[];
  peak_flux_mjy: number;
  w50_kms: number;
  w20_kms: number;
  w50_v_left_kms: number;
  w50_v_right_kms: number;
  w20_v_left_kms: number;
  w20_v_right_kms: number;
  v_sys_kms: number;
  s_int_jy_kms: number;
  m_hi_input_msun: number;
  m_hi_derived_msun: number;
  v_flat_kms: number;
  left_horn_v_kms: number;
  left_horn_flux_mjy: number;
  right_horn_v_kms: number;
  right_horn_flux_mjy: number;
  btfr: BtfrResult;
  elapsed_ms: number;
  csv: string;
}

export interface RadioObservatoryModalOptions {
  onNotify?: (message: string, sub?: string) => void;
  onClose?: () => void;
}


const CMAP_INFERNO: readonly RgbStop[] = [
  [3, 3, 14],
  [40, 12, 84],
  [101, 21, 110],
  [159, 42, 99],
  [212, 72, 66],
  [245, 125, 21],
  [250, 194, 40],
  [252, 255, 164],
];

const CMAP_VIRIDIS: readonly RgbStop[] = [
  [18, 12, 46],
  [59, 82, 139],
  [33, 145, 140],
  [94, 201, 98],
  [253, 231, 37],
];

const CMAP_CIVIDIS: readonly RgbStop[] = [
  [0, 34, 78],
  [56, 78, 110],
  [122, 122, 120],
  [189, 173, 102],
  [253, 231, 55],
];

const CMAP_ALPHA_DIV: readonly RgbStop[] = [
  [26, 68, 152],
  [78, 138, 212],
  [186, 214, 240],
  [244, 242, 232],
  [242, 178, 120],
  [216, 98, 48],
  [144, 30, 18],
];

function formatFluxJy(val: number): string {
  if (!Number.isFinite(val)) return 'N/A';
  const abs = Math.abs(val);
  if (abs === 0) return '0 Jy/bm';
  if (abs >= 0.5) return `${val.toFixed(2)} Jy/bm`;
  if (abs >= 1e-3) return `${(val * 1e3).toFixed(2)} mJy/bm`;
  if (abs >= 1e-6) return `${(val * 1e6).toFixed(1)} μJy/bm`;
  return `${val.toExponential(1)} Jy/bm`;
}

function formatFluxShort(val: number): string {
  if (!Number.isFinite(val)) return '0';
  const abs = Math.abs(val);
  if (abs === 0) return '0';
  if (abs >= 0.5) return val.toFixed(2);
  if (abs >= 1e-3) return (val * 1e3).toFixed(2);
  if (abs >= 1e-6) return (val * 1e6).toFixed(1);
  return val.toExponential(1);
}

function fluxUnitForPeak(peak: number): { unit: string; scale: number } {
  if (!Number.isFinite(peak)) return { unit: 'Jy/beam', scale: 1 };
  const abs = Math.abs(peak);
  if (abs >= 0.5) return { unit: 'Jy/beam', scale: 1 };
  if (abs >= 1e-3) return { unit: 'mJy/beam', scale: 1e3 };
  if (abs >= 1e-6) return { unit: 'μJy/beam', scale: 1e6 };
  return { unit: 'Jy/beam', scale: 1 };
}

function formatMassMsun(val: number): string {
  if (!Number.isFinite(val) || val <= 0) return '0 M☉';
  const exp = Math.floor(Math.log10(val));
  const mant = val / Math.pow(10, exp);
  if (!Number.isFinite(exp) || !Number.isFinite(mant)) return '0 M☉';
  return `${mant.toFixed(2)}e${exp} M☉`;
}

function formatTempK(val: number): string {
  if (!Number.isFinite(val) || val <= 0) return '0 K';
  if (val >= 1e4) return `${val.toExponential(1)} K`;
  if (val >= 100) return `${val.toFixed(0)} K`;
  if (val >= 1) return `${val.toFixed(1)} K`;
  return `${val.toExponential(1)} K`;
}

function drawStar(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  spikes: number,
  outerR: number,
  innerR: number,
): void {
  let rot = -Math.PI / 2;
  const step = Math.PI / spikes;
  ctx.beginPath();
  for (let i = 0; i < spikes; i++) {
    ctx.lineTo(cx + Math.cos(rot) * outerR, cy + Math.sin(rot) * outerR);
    rot += step;
    ctx.lineTo(cx + Math.cos(rot) * innerR, cy + Math.sin(rot) * innerR);
    rot += step;
  }
  ctx.closePath();
}

export class RadioObservatoryModal {
  private _focusTrap: ModalFocusTrap | null = null;
  readonly el: HTMLElement;
  private readonly opts: RadioObservatoryModalOptions;

  private openState = false;
  private destroyed = false;
  private keydownAttached = false;
  private openRafId: number | null = null;
  private source: RadioSourceId = 'demo_cgm_disk';
  private band: RadioBandId = 'vla_meerkat_1400mhz';
  private layer: RadioLayerId = 'stokes_i';
  private showVectors = true;
  private inclinationDeg = 60;
  private distanceMpc = 20.0;

  private syncData: SynchrotronApiResponse | null = null;
  private hiData: Hi21cmApiResponse | null = null;
  private cachedMapKey = '';
  private cachedMapCanvas: HTMLCanvasElement | null = null;
  private cachedMapBounds: { lo: number; hi: number; unit: string; scale: number } = {
    lo: 0,
    hi: 1,
    unit: 'mJy/beam',
    scale: 1e3,
  };
  private hoverNorm: { nx: number; ny: number } | null = null;

  private syncReqSeq = 0;
  private hiReqSeq = 0;
  private syncAbort: AbortController | null = null;
  private hiAbort: AbortController | null = null;
  private fitsAbort: AbortController | null = null;
  private hiDebounceTimer: number | null = null;
  private downloadingFits = false;
  private unbindBackdropClick: (() => void) | null = null;

  private statusEl!: HTMLElement;
  private fitsBtnEl!: HTMLButtonElement;
  private csvBtnEl!: HTMLButtonElement;
  private vecToggleBtnEl!: HTMLButtonElement;
  private mapCanvasEl!: HTMLCanvasElement;
  private mapReadoutEl!: HTMLElement;
  private radioKpiEl!: HTMLElement;
  private hiCanvasEl!: HTMLCanvasElement;
  private hiIncSliderEl!: HTMLInputElement;
  private hiIncValEl!: HTMLElement;
  private hiKpiEl!: HTMLElement;
  private btfrCanvasEl!: HTMLCanvasElement;
  private btfrBadgeEl!: HTMLElement;

  private ro: ResizeObserver | null = null;
  private readonly onWindowKeyDown = (e: KeyboardEvent): void => {
    if (this.destroyed || !this.openState || e.defaultPrevented || e.key !== 'Escape') return;
    if (e.isComposing || e.keyCode === 229) return;
    if (this.inspector?.ds9OverlayEl?.classList.contains('open')) return;
    if (hasOpenModalOverlay(this.el)) return;
    consumeEscapeEvent(e);
    this.close();
  };
  private unsubStore: (() => void) | null = null;
  private inspector!: Observatory2DInspector;
  private detachCanvas: (() => void) | null = null;

  constructor(opts: RadioObservatoryModalOptions = {}) {
    this.opts = opts;
    this.el = document.createElement('div');
    this.el.id = 'radio-observatory-modal';
    this.el.className = 'modal-backdrop ro-backdrop';
    this.el.setAttribute('data-radio-observatory-modal', '');
    this.el.setAttribute('aria-hidden', 'true');

    this.inspector = new Observatory2DInspector({
      scopeId: 'ro',
      initialStretch: 'asinh',
      enablePvSlit: false,
      isHostOpen: () => !this.destroyed && this.openState,
      getActiveMap: () => this.getActiveMapDescriptor(),
      onRedraw: () => {
        if (this.destroyed || !this.openState) return;
        this.cachedMapKey = '';
        this.drawRadioMap();
      },
      onNotify: this.opts.onNotify,
    });

    this.render();
    this.mountInspector();
    this.bindEvents();

    this.unsubStore = store.subscribe((_state, changed) => {
      if (this.destroyed || !this.openState) return;
      if (changed.has('theme') || changed.has('colorblindSafe')) {
        this.cachedMapKey = '';
        this.drawRadioMap();
        this.drawHiSpectrum();
        this.drawBtfrPlot();
        this.inspector.redrawInspectorCanvases();
      }
    });
  }

  private attachWindowKeyDown(): void {
    if (this.keydownAttached || typeof window === 'undefined' || typeof window.addEventListener !== 'function') {
      return;
    }
    window.addEventListener('keydown', this.onWindowKeyDown);
    this.keydownAttached = true;
  }

  private detachWindowKeyDown(): void {
    if (!this.keydownAttached) return;
    this.keydownAttached = false;
    if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      window.removeEventListener('keydown', this.onWindowKeyDown);
    }
  }

  private cancelPendingWork(): void {
    if (this.openRafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.openRafId);
    }
    this.openRafId = null;
    if (this.hiDebounceTimer !== null) {
      safeClearTimeout(this.hiDebounceTimer);
      this.hiDebounceTimer = null;
    }
    this.syncReqSeq += 1;
    this.hiReqSeq += 1;
    this.syncAbort?.abort();
    this.syncAbort = null;
    this.hiAbort?.abort();
    this.hiAbort = null;
    this.fitsAbort?.abort();
    this.fitsAbort = null;
    this.downloadingFits = false;
    if (this.fitsBtnEl) this.fitsBtnEl.disabled = false;
  }

  private mountInspector(): void {
    const card = this.el.querySelector<HTMLElement>('.ro-card');
    const header = this.el.querySelector<HTMLElement>('.ro-header');
    const mapWrap = this.el.querySelector<HTMLElement>('.ro-map-wrap');
    if (card) {
      card.style.position = 'relative';
      if (header) {
        header.insertAdjacentElement('afterend', this.inspector.toolbarEl);
      }
      card.appendChild(this.inspector.ds9OverlayEl);
    }
    if (mapWrap) {
      mapWrap.insertAdjacentElement('afterend', this.inspector.drawerEl);
    }
  }

  private getActiveMapDescriptor(): Map2DDescriptor | null {
    const d = this.syncData;
    if (!d || !Number.isInteger(d.size) || d.size < 1 || d.size > MAX_RADIO_MAP_SIZE) return null;
    const values =
      this.layer === 'stokes_i'
        ? d.stokes_i_jy_beam
        : this.layer === 'polarized_p'
          ? d.polarized_p_jy_beam
          : this.layer === 'f_pol'
            ? d.f_pol
            : d.spectral_alpha;
    if (!Array.isArray(values)) return null;
    const bandLabel = typeof d.band_label === 'string' && d.band_label.length > 0 ? d.band_label : this.band;
    return {
      width: d.size,
      height: d.size,
      values,
      yUp: false,
      unit: this.cachedMapBounds.unit,
      label: `${bandLabel} ${this.layer}`,
      halfExtentKpc: finiteOr(d.half_extent_kpc, 1),
      redshift: finiteOr(d.redshift, 0),
      distanceMpc: finiteOr(d.distance_mpc, this.distanceMpc),
      diverging: this.layer === 'spectral_alpha',
    };
  }

  private render(): void {
    this.el.innerHTML = `
      <div
        class="ro-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="cgs-radio-obs-title"
        tabindex="-1"
        data-radio-observatory-dialog
      >
        <div class="ro-header">
          <div class="ro-header-left">
            <span class="ro-header-icon">${iconSvg('radio-dish', 15)}</span>
            <h2 id="cgs-radio-obs-title" class="ro-title">Radio &amp; HI 21 cm Observatory</h2>
            <span class="ro-status mono" data-slot="ro-status" role="status" aria-live="polite">Ready</span>
          </div>

          <div class="ro-header-controls">
            <select class="ro-select" data-slot="ro-source" aria-label="Radio target source">
              <option value="demo_cgm_disk" selected>Demo Disk</option>
              <option value="demo_icm_halo">Demo Cluster</option>
              <option value="active">Active Snapshot</option>
            </select>

            <div class="ro-seg-group" role="group" aria-label="Radio observatory frequency band">
              <button type="button" class="ro-seg-btn" data-ro-band="lofar_150mhz" aria-pressed="false">150 MHz LOFAR</button>
              <button type="button" class="ro-seg-btn active" data-ro-band="vla_meerkat_1400mhz" aria-pressed="true">1.4 GHz VLA/MeerKAT</button>
              <button type="button" class="ro-seg-btn" data-ro-band="ska_10ghz" aria-pressed="false">10 GHz SKA</button>
            </div>

            <div class="ro-seg-group" role="group" aria-label="Radio Stokes map layer">
              <button type="button" class="ro-seg-btn active" data-ro-layer="stokes_i" aria-pressed="true">Total I</button>
              <button type="button" class="ro-seg-btn" data-ro-layer="polarized_p" aria-pressed="false">Polarized P</button>
              <button type="button" class="ro-seg-btn" data-ro-layer="f_pol" aria-pressed="false">f_pol (P/I)</button>
              <button type="button" class="ro-seg-btn" data-ro-layer="spectral_alpha" aria-pressed="false">Spectral α</button>
            </div>

            <button
              type="button"
              class="ro-toggle-btn active"
              data-ro-toggle-vectors
              aria-pressed="true"
              data-tooltip="Toggle sky-plane magnetic field EVPA quiver vectors"
            >B-Vectors</button>

            <button
              type="button"
              class="ro-action-btn"
              data-ro-download-fits
              data-tooltip="Download active 2D radio Stokes map as FITS with WCS headers"
            >
              ${iconSvg('download', 13)}
              <span>Download FITS</span>
            </button>

            <button
              type="button"
              class="ro-action-btn ro-action-secondary"
              data-ro-export-csv
              data-tooltip="Export HI 21 cm global spectrum and BTFR summary as CSV"
            >
              <span>Export CSV</span>
            </button>

            <button
              type="button"
              class="icon-btn"
              data-ro-close
              aria-label="Close Radio and HI 21 cm Observatory"
              data-tooltip="Close (Esc)"
            >${iconSvg('close', 14)}</button>
          </div>
        </div>

        <div class="ro-body">
          <section class="ro-left-col" aria-label="2D Radio Synchrotron Continuum and Polarimetry Map">
            <div class="ro-panel-head">
              <span class="ro-panel-title" data-slot="ro-map-title">Synchrotron Continuum &amp; Stokes Polarimetry (128²)</span>
              <span class="ro-panel-readout mono" data-slot="ro-map-readout">Hover map to inspect I, P, f_pol, α</span>
            </div>
            <div class="ro-map-wrap">
              <canvas role="img" class="ro-map-canvas" data-slot="ro-map-canvas" aria-label="Radio Observatory ro 2D spatial map plot"></canvas>
            </div>
            <div class="ro-kpi-strip" data-slot="ro-radio-kpi"></div>
          </section>

          <section class="ro-right-col" aria-label="HI 21 cm Velocity Profile and Baryonic Tully-Fisher Relation">
            <div class="ro-hi-card">
              <div class="ro-panel-head">
                <span class="ro-panel-title">HI 21 cm Double-Horned Spectrum S_ν(v)</span>
                <label class="ro-inc-control">
                  <span class="ro-inc-label">Inclination i</span>
                  <input
                    type="range"
                    class="ro-inc-slider"
                    data-slot="ro-inc-slider"
                    min="15"
                    max="90"
                    step="1"
                    value="60"
                    aria-valuetext="60 degrees"
                    aria-label="Disk inclination angle in degrees"
                  />
                  <span class="ro-inc-val mono" data-slot="ro-inc-val">60°</span>
                </label>
              </div>
              <div class="ro-chart-wrap">
                <canvas role="img" class="ro-chart-canvas" data-slot="ro-hi-canvas" aria-label="Radio Observatory ro hi plot"></canvas>
              </div>
              <div class="ro-hi-kpi mono" data-slot="ro-hi-kpi" role="status" aria-live="polite"></div>
            </div>

            <div class="ro-btfr-card">
              <div class="ro-panel-head">
                <span class="ro-panel-title">Baryonic Tully-Fisher Relation (SPARC Lelli+19)</span>
                <span class="ro-btfr-badge mono" data-slot="ro-btfr-badge">Δ_BTFR --</span>
              </div>
              <div class="ro-chart-wrap">
                <canvas role="img" class="ro-chart-canvas" data-slot="ro-btfr-canvas" aria-label="Radio Observatory ro btfr plot"></canvas>
              </div>
            </div>
          </section>
        </div>
      </div>
    `;

    this.statusEl = this.el.querySelector('[data-slot="ro-status"]')!;
    this.fitsBtnEl = this.el.querySelector('[data-ro-download-fits]')!;
    this.csvBtnEl = this.el.querySelector('[data-ro-export-csv]')!;
    this.vecToggleBtnEl = this.el.querySelector('[data-ro-toggle-vectors]')!;
    this.mapCanvasEl = this.el.querySelector('[data-slot="ro-map-canvas"]')!;
    this.mapReadoutEl = this.el.querySelector('[data-slot="ro-map-readout"]')!;
    this.radioKpiEl = this.el.querySelector('[data-slot="ro-radio-kpi"]')!;
    this.hiCanvasEl = this.el.querySelector('[data-slot="ro-hi-canvas"]')!;
    this.hiIncSliderEl = this.el.querySelector('[data-slot="ro-inc-slider"]')!;
    this.hiIncValEl = this.el.querySelector('[data-slot="ro-inc-val"]')!;
    this.hiKpiEl = this.el.querySelector('[data-slot="ro-hi-kpi"]')!;
    this.btfrCanvasEl = this.el.querySelector('[data-slot="ro-btfr-canvas"]')!;
    this.btfrBadgeEl = this.el.querySelector('[data-slot="ro-btfr-badge"]')!;
  }

  private bindEvents(): void {
    this.unbindBackdropClick = bindBackdropClickGuard(this.el, () => {
      if (!this.destroyed) this.close();
    });

    this.el.querySelector('[data-ro-close]')?.addEventListener('click', () => {
      if (!this.destroyed) this.close();
    });

    const sourceSel = this.el.querySelector<HTMLSelectElement>('[data-slot="ro-source"]');
    sourceSel?.addEventListener('change', () => {
      if (this.destroyed) return;
      const next = sourceSel.value as RadioSourceId;
      if (!VALID_RADIO_SOURCES.has(next)) {
        sourceSel.value = this.source;
        return;
      }
      uisfx.play('select');
      this.source = next;
      void this.refreshAll();
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-ro-band]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (this.destroyed) return;
        const next = btn.dataset.roBand as RadioBandId | undefined;
        if (!next || !VALID_RADIO_BANDS.has(next) || next === this.band) return;
        uisfx.play('select');
        this.band = next;
        this.syncHeaderControls();
        void this.fetchSynchrotron();
      });
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-ro-layer]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (this.destroyed) return;
        const next = btn.dataset.roLayer as RadioLayerId | undefined;
        if (!next || !VALID_RADIO_LAYERS.has(next) || next === this.layer) return;
        uisfx.play('click');
        this.layer = next;
        this.cachedMapKey = '';
        this.syncHeaderControls();
        this.drawRadioMap();
        this.updateMapReadout();
        this.inspector.onMapDataUpdated();
      });
    });

    this.vecToggleBtnEl?.addEventListener('click', () => {
      if (this.destroyed) return;
      this.showVectors = !this.showVectors;
      uisfx.play(this.showVectors ? 'toggle-on' : 'toggle-off');
      this.syncHeaderControls();
      this.drawRadioMap();
    });

    this.fitsBtnEl?.addEventListener('click', () => {
      if (this.destroyed) return;
      void this.downloadFits();
    });

    this.csvBtnEl?.addEventListener('click', () => {
      if (this.destroyed) return;
      this.exportCsv();
    });

    this.hiIncSliderEl?.addEventListener('input', () => {
      if (this.destroyed) return;
      const clamped = Math.round(clampFinite(Number(this.hiIncSliderEl.value), 15, 90, this.inclinationDeg));
      this.inclinationDeg = clamped;
      this.hiIncSliderEl.value = String(clamped);
      this.hiIncSliderEl.setAttribute('aria-valuetext', `${clamped} degrees`);
      if (this.hiIncValEl) this.hiIncValEl.textContent = `${clamped}°`;
      if (this.hiDebounceTimer !== null) {
        safeClearTimeout(this.hiDebounceTimer);
      }
      this.hiDebounceTimer = safeScheduleTimeout(() => {
        this.hiDebounceTimer = null;
        if (this.destroyed || !this.openState) return;
        void this.fetchHi21cm();
      }, 40);
    });

    this.mapCanvasEl?.addEventListener('pointermove', (ev) => {
      if (this.destroyed) return;
      const norm = this.pointerToMapNorm(ev);
      this.hoverNorm = norm;
      this.updateMapReadout();
    });

    this.mapCanvasEl?.addEventListener('pointerleave', () => {
      if (this.destroyed) return;
      this.hoverNorm = null;
      this.updateMapReadout();
    });

    if (this.mapCanvasEl) {
      this.detachCanvas = this.inspector.attachCanvas(this.mapCanvasEl, (w, h) => {
        const m = this.getMapRect(w, h);
        return { x: m.x, y: m.y, w: m.size, h: m.size };
      });
    }

    if (typeof ResizeObserver !== 'undefined') {
      this.ro = new ResizeObserver(() => {
        if (this.destroyed || !this.openState) return;
        this.drawRadioMap();
        this.drawHiSpectrum();
        this.drawBtfrPlot();
        this.inspector.redrawInspectorCanvases();
      });
      const dialog = this.el.querySelector<HTMLElement>('[data-radio-observatory-dialog]');
      if (dialog) this.ro.observe(dialog);
    }
  }

  private syncHeaderControls(): void {
    this.el.querySelectorAll<HTMLButtonElement>('[data-ro-band]').forEach((btn) => {
      const active = btn.dataset.roBand === this.band;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    });
    this.el.querySelectorAll<HTMLButtonElement>('[data-ro-layer]').forEach((btn) => {
      const active = btn.dataset.roLayer === this.layer;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    });
    this.vecToggleBtnEl?.classList.toggle('active', this.showVectors);
    this.vecToggleBtnEl?.setAttribute('aria-pressed', String(this.showVectors));
  }

  isOpen(): boolean {
    return this.openState;
  }

  open(initialSource?: RadioSourceId): void {
    if (this.destroyed) return;
    if (initialSource && VALID_RADIO_SOURCES.has(initialSource)) {
      this.source = initialSource;
      const sel = this.el.querySelector<HTMLSelectElement>('[data-slot="ro-source"]');
      if (sel) sel.value = initialSource;
    }
    this.openState = true;
    this.el.classList.add('open');
    this.el.setAttribute('aria-hidden', 'false');
    (this._focusTrap ??= new ModalFocusTrap(this.el)).activate();
    this.attachWindowKeyDown();
    uisfx.play('popover-open');
    this.syncHeaderControls();
    if (this.openRafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.openRafId);
      this.openRafId = null;
    }
    if (typeof requestAnimationFrame === 'function') {
      this.openRafId = requestAnimationFrame(() => {
        this.openRafId = null;
        if (this.destroyed || !this.openState) return;
        void this.refreshAll();
      });
    } else {
      void this.refreshAll();
    }
  }

  close(opts?: { silent?: boolean }): void {
    this.cancelPendingWork();
    this.detachWindowKeyDown();
    this.hoverNorm = null;
    this._focusTrap?.deactivate({ restoreFocus: !opts?.silent });
    if (!this.openState) return;
    this.openState = false;
    this.el.classList.remove('open');
    this.el.setAttribute('aria-hidden', 'true');
    if (!opts?.silent) uisfx.play('popover-close');
    this.opts.onClose?.();
  }

  private async refreshAll(): Promise<void> {
    if (this.destroyed) return;
    await Promise.all([this.fetchSynchrotron(), this.fetchHi21cm()]);
  }

  private async fetchSynchrotron(): Promise<void> {
    if (this.destroyed) return;
    const seq = ++this.syncReqSeq;
    this.syncAbort?.abort();
    const controller = new AbortController();
    this.syncAbort = controller;
    if (this.statusEl) this.statusEl.textContent = 'Integrating Stokes I/Q/U...';

    try {
      const distanceMpc = Number.isFinite(this.distanceMpc) && this.distanceMpc > 0 ? this.distanceMpc : 20.0;
      const res = await fetch(`${API_BASE}/api/radio/synchrotron`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          source: this.source,
          band: this.band,
          size: 128,
          distance_mpc: distanceMpc,
          convolve_beam: true,
          enable_aging: true,
          quiver_grid: 16,
        }),
      });
      if (!res.ok) {
        throw new Error(await readApiErrorMessage(res));
      }
      const raw: unknown = await res.json();
      if (this.destroyed || controller.signal.aborted || seq !== this.syncReqSeq) return;
      if (!isValidSynchrotronResponse(raw)) {
        throw new Error('Invalid synchrotron response payload');
      }
      const data = raw;
      this.syncData = data;
      setLabRefusal(this.el, '.ro-left-col', null);
      this.cachedMapKey = '';
      const label = typeof data.band_label === 'string' && data.band_label.length > 0 ? data.band_label : this.band;
      if (this.statusEl) {
        this.statusEl.textContent = `${label} / ${data.size}² / ${safeFixed(data.elapsed_ms, 1, '0.0')} ms`;
      }
      this.drawRadioMap();
      this.renderRadioKpis();
      this.updateMapReadout();
      this.inspector.onMapDataUpdated();
    } catch (err) {
      if (this.destroyed || controller.signal.aborted || seq !== this.syncReqSeq) return;
      this.syncData = null;
      setLabRefusal(this.el, '.ro-left-col', truncateErrorText(err));
      if (this.statusEl) this.statusEl.textContent = `Radio error: ${truncateErrorText(err)}`;
    } finally {
      if (this.syncAbort === controller) this.syncAbort = null;
    }
  }

  private async fetchHi21cm(): Promise<void> {
    if (this.destroyed) return;
    const seq = ++this.hiReqSeq;
    this.hiAbort?.abort();
    const controller = new AbortController();
    this.hiAbort = controller;

    try {
      const distanceMpc = Number.isFinite(this.distanceMpc) && this.distanceMpc > 0 ? this.distanceMpc : 20.0;
      const incDeg = clampFinite(this.inclinationDeg, 15, 90, 60);
      const res = await fetch(`${API_BASE}/api/radio/hi21cm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          source: this.source,
          distance_mpc: distanceMpc,
          inclination_deg: incDeg,
          channel_width_kms: 5.0,
        }),
      });
      if (!res.ok) {
        throw new Error(await readApiErrorMessage(res));
      }
      const raw: unknown = await res.json();
      if (this.destroyed || controller.signal.aborted || seq !== this.hiReqSeq) return;
      if (!isValidHi21cmResponse(raw)) {
        throw new Error('Invalid HI 21 cm response payload');
      }
      this.hiData = raw;
      setLabRefusal(this.el, '.ro-right-col', null);
      this.drawHiSpectrum();
      this.renderHiKpis();
      this.drawBtfrPlot();
    } catch (err) {
      if (this.destroyed || controller.signal.aborted || seq !== this.hiReqSeq) return;
      this.hiData = null;
      setLabRefusal(this.el, '.ro-right-col', truncateErrorText(err));
      if (this.hiKpiEl) this.hiKpiEl.textContent = `HI 21 cm error: ${truncateErrorText(err)}`;
    } finally {
      if (this.hiAbort === controller) this.hiAbort = null;
    }
  }

  private async downloadFits(): Promise<void> {
    if (this.destroyed || this.downloadingFits) return;
    this.downloadingFits = true;
    if (this.fitsBtnEl) this.fitsBtnEl.disabled = true;
    const controller = new AbortController();
    this.fitsAbort = controller;
    try {
      const distanceMpc = Number.isFinite(this.distanceMpc) && this.distanceMpc > 0 ? this.distanceMpc : 20.0;
      const res = await fetch(`${API_BASE}/api/radio/fits`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          source: this.source,
          band: this.band,
          layer: this.layer,
          size: 128,
          distance_mpc: distanceMpc,
          convolve_beam: true,
          enable_aging: true,
        }),
      });
      if (this.destroyed || controller.signal.aborted) return;
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const blob = await res.blob();
      if (this.destroyed || controller.signal.aborted) return;
      const filename = `halosight_radio_${this.band}_${this.layer}.fits`;
      triggerBlobDownload(blob, filename);
      uisfx.play('select');
      this.opts.onNotify?.('Downloaded 2D Radio FITS', filename);
    } catch (err) {
      if (this.destroyed || controller.signal.aborted) return;
      this.opts.onNotify?.('Radio FITS export failed', truncateErrorText(err));
    } finally {
      if (this.fitsAbort === controller) this.fitsAbort = null;
      this.downloadingFits = false;
      if (this.fitsBtnEl) this.fitsBtnEl.disabled = false;
    }
  }

  private exportCsv(): void {
    if (this.destroyed) return;
    if (typeof this.hiData?.csv !== 'string' || this.hiData.csv.length === 0) {
      this.opts.onNotify?.('HI 21 cm data not ready yet');
      return;
    }
    const blob = new Blob([this.hiData.csv], { type: 'text/csv;charset=utf-8' });
    const incDeg = Math.round(clampFinite(this.inclinationDeg, 15, 90, 60));
    const filename = `halosight_hi21cm_${this.source}_i${incDeg}.csv`;
    triggerBlobDownload(blob, filename);
    uisfx.play('select');
    this.opts.onNotify?.('Exported HI 21 cm & BTFR CSV', filename);
  }

  private getMapRect(width: number, height: number): { x: number; y: number; size: number } {
    const padLeft = 42;
    const padRight = 78;
    const padTop = 10;
    const padBottom = 30;
    const availW = Math.max(40, width - padLeft - padRight);
    const availH = Math.max(40, height - padTop - padBottom);
    const sq = Math.min(availW, availH);
    const x = padLeft + Math.floor((availW - sq) * 0.5);
    const y = padTop + Math.floor((availH - sq) * 0.5);
    return { x, y, size: sq };
  }

  private pointerToMapNorm(ev: PointerEvent): { nx: number; ny: number } | null {
    if (!this.mapCanvasEl || !Number.isFinite(ev.clientX) || !Number.isFinite(ev.clientY)) return null;
    const rect = this.mapCanvasEl.getBoundingClientRect();
    if (!Number.isFinite(rect.width) || !Number.isFinite(rect.height) || rect.width <= 0 || rect.height <= 0) {
      return null;
    }
    const px = ev.clientX - rect.left;
    const py = ev.clientY - rect.top;
    const m = this.getMapRect(rect.width, rect.height);
    if (m.size <= 0 || px < m.x || px > m.x + m.size || py < m.y || py > m.y + m.size) return null;
    return {
      nx: clampFinite((px - m.x) / m.size, 0, 1, 0),
      ny: clampFinite((py - m.y) / m.size, 0, 1, 0),
    };
  }

  private buildOffscreenMap(data: SynchrotronApiResponse, cvd: boolean): void {
    const n = data.size;
    if (!Number.isInteger(n) || n < 1 || n > MAX_RADIO_MAP_SIZE) {
      this.cachedMapKey = '';
      this.cachedMapCanvas = null;
      return;
    }
    const elapsedKey = Number.isFinite(data.elapsed_ms) ? data.elapsed_ms : '';
    const key = `${data.band}|${data.source}|${this.layer}|${cvd}|${this.inspector.getStretchCacheKey()}|${elapsedKey}`;
    if (this.cachedMapKey === key && this.cachedMapCanvas) return;

    const off = document.createElement('canvas');
    off.width = n;
    off.height = n;
    const octx = off.getContext('2d');
    if (!octx) return;

    const img = octx.createImageData(n, n);
    const px = img.data;

    let arr: number[];
    let stops: readonly RgbStop[];
    let lo = 0;
    let hi = 1;
    let unit = 'mJy/beam';
    let scale = 1e3;

    const peakI = Math.max(finiteOr(data.peak_i_jy_beam, 0), 0);
    const peakP = Math.max(finiteOr(data.peak_p_jy_beam, 0), 0);

    if (this.layer === 'stokes_i') {
      arr = Array.isArray(data.stokes_i_jy_beam) ? data.stokes_i_jy_beam : [];
      stops = cvd ? CMAP_CIVIDIS : CMAP_INFERNO;
      hi = Math.max(peakI, 1e-12);
      lo = 0;
      const u = fluxUnitForPeak(hi);
      unit = u.unit;
      scale = u.scale;
    } else if (this.layer === 'polarized_p') {
      arr = Array.isArray(data.polarized_p_jy_beam) ? data.polarized_p_jy_beam : [];
      stops = cvd ? CMAP_CIVIDIS : CMAP_INFERNO;
      hi = Math.max(peakP, 1e-12);
      lo = 0;
      const u = fluxUnitForPeak(hi);
      unit = u.unit;
      scale = u.scale;
    } else if (this.layer === 'f_pol') {
      arr = Array.isArray(data.f_pol) ? data.f_pol : [];
      stops = cvd ? CMAP_CIVIDIS : CMAP_VIRIDIS;
      lo = 0;
      hi = Math.max(finiteOr(data.p0_intrinsic, 0.72), 0.72);
      unit = 'P / I';
      scale = 1;
    } else {
      arr = Array.isArray(data.spectral_alpha) ? data.spectral_alpha : [];
      stops = CMAP_ALPHA_DIV;
      lo = -1.45;
      hi = -0.35;
      unit = 'α(150->1.4G)';
      scale = 1;
    }

    const stokesIArr = Array.isArray(data.stokes_i_jy_beam) ? data.stokes_i_jy_beam : [];
    const iMaskFloor = peakI * 1e-4;
    const isDiv = this.layer === 'spectral_alpha';
    const isHdr = this.layer === 'stokes_i' || this.layer === 'polarized_p';
    const sctx = prepareStretchContext(
      arr,
      lo,
      hi,
      this.inspector.getStretch(),
      isDiv,
      isHdr,
      this.inspector.getContrast(),
      this.inspector.getBias(),
    );
    const total = n * n;
    for (let i = 0; i < total; i++) {
      const v = finiteOr(arr[i], 0);
      const stokesI = finiteOr(stokesIArr[i], 0);
      let t: number;
      if (this.layer === 'stokes_i' || this.layer === 'polarized_p') {
        t = evalStretchValue(sctx, v);
      } else if (this.layer === 'f_pol') {
        t = stokesI > iMaskFloor ? evalStretchValue(sctx, v) : 0;
      } else {
        t = stokesI > iMaskFloor ? evalStretchValue(sctx, v) : 0.5;
      }
      const [r, g, b] = sampleRgb(stops, clampFinite(t, 0, 1, 0));
      const o = i * 4;
      px[o] = r;
      px[o + 1] = g;
      px[o + 2] = b;
      px[o + 3] = 255;
    }
    octx.putImageData(img, 0, 0);

    this.cachedMapKey = key;
    this.cachedMapCanvas = off;
    this.cachedMapBounds = { lo, hi, unit, scale };
  }

  private drawRadioMap(): void {
    const setup = prepareHiDpiCanvas(this.mapCanvasEl, { minSize: 10 });
    if (!setup) return;
    const { ctx, w: W, h: H } = setup;
    const isLight = store.get().theme === 'light';
    const cvd = store.get().colorblindSafe;

    ctx.fillStyle = isLight ? '#f4f4ef' : '#08090e';
    ctx.fillRect(0, 0, W, H);

    const data = this.syncData;
    if (!data || !Number.isInteger(data.size) || data.size < 1 || data.size > MAX_RADIO_MAP_SIZE) {
      ctx.fillStyle = isLight ? '#555b66' : '#8b93a6';
      ctx.font = `12px ${UI_SANS}`;
      ctx.textAlign = 'center';
      ctx.fillText('Synthesizing radio synchrotron continuum...', W * 0.5, H * 0.5);
      return;
    }

    this.buildOffscreenMap(data, cvd);
    const m = this.getMapRect(W, H);

    // Draw rasterized 2D Stokes map
    if (this.cachedMapCanvas) {
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(this.cachedMapCanvas, m.x, m.y, m.size, m.size);
    }

    // Subtle map frame
    ctx.strokeStyle = isLight ? 'rgba(17, 19, 24, 0.28)' : 'rgba(255, 255, 255, 0.18)';
    ctx.lineWidth = 1;
    ctx.strokeRect(m.x + 0.5, m.y + 0.5, m.size - 1, m.size - 1);

    // Sky-plane B_perp EVPA quiver vectors (headless radio-polarimetry bars scaled by P)
    const quivers = Array.isArray(data.quivers) ? data.quivers : [];
    const peakP = finiteOr(data.peak_p_jy_beam, 0);
    if (this.showVectors && quivers.length > 0 && peakP > 0) {
      const cellSpacing = m.size / 16;
      const maxHalfLen = cellSpacing * 0.44;
      const pRef = Math.max(peakP, 1e-20);

      ctx.save();
      ctx.beginPath();
      ctx.rect(m.x + 1, m.y + 1, m.size - 2, m.size - 2);
      ctx.clip();
      ctx.lineCap = 'round';

      for (const q of quivers) {
        if (
          !q ||
          !Number.isFinite(q.p_jy_beam) ||
          !Number.isFinite(q.x_norm) ||
          !Number.isFinite(q.y_norm) ||
          !Number.isFinite(q.psi_b_rad)
        ) {
          continue;
        }
        const relP = Math.sqrt(Math.max(0, Math.min(1, q.p_jy_beam / pRef)));
        if (relP < 0.08) continue;
        const halfLen = Math.max(3.2, maxHalfLen * (0.28 + 0.72 * relP));
        const cx = m.x + q.x_norm * m.size;
        const cy = m.y + q.y_norm * m.size;
        // Sky +up is canvas -y, so dy = -sin(psi_b)
        const dx = Math.cos(q.psi_b_rad) * halfLen;
        const dy = -Math.sin(q.psi_b_rad) * halfLen;

        // High-contrast dark halo + luminous cyan/gold vector stroke
        ctx.strokeStyle = 'rgba(6, 8, 14, 0.82)';
        ctx.lineWidth = 3.0;
        ctx.beginPath();
        ctx.moveTo(cx - dx, cy - dy);
        ctx.lineTo(cx + dx, cy + dy);
        ctx.stroke();

        ctx.strokeStyle = cvd ? '#7ee8fa' : '#e6f7ff';
        ctx.lineWidth = 1.45;
        ctx.beginPath();
        ctx.moveTo(cx - dx, cy - dy);
        ctx.lineTo(cx + dx, cy + dy);
        ctx.stroke();
      }
      ctx.restore();
    }

    // Crisp synthesized-beam ellipse indicator in bottom-left corner of map
    const beamPixRaw = (Math.max(0, finiteOr(data.beam_fwhm_pix, 0)) / data.size) * m.size;
    const beamR = Math.max(5.5, Math.min(15, beamPixRaw * 0.6));
    const bx = m.x + 12 + beamR;
    const by = m.y + m.size - 12 - beamR;
    const badgeW = beamR * 2 + 78;
    const badgeH = beamR * 2 + 10;
    ctx.fillStyle = 'rgba(8, 10, 16, 0.76)';
    ctx.beginPath();
    if (typeof ctx.roundRect === 'function') {
      ctx.roundRect(m.x + 6, by - beamR - 5, badgeW, badgeH, 6);
    } else {
      ctx.rect(m.x + 6, by - beamR - 5, badgeW, badgeH);
    }
    ctx.fill();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.22)';
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.fillStyle = 'rgba(245, 210, 120, 0.35)';
    ctx.strokeStyle = '#f5d278';
    ctx.lineWidth = 1.3;
    ctx.beginPath();
    ctx.ellipse(bx, by, beamR, beamR * 0.82, -0.35, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = '#eef2fa';
    ctx.font = `600 9.5px ${UI_MONO}`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(`Beam ${safeFixed(data.beam_fwhm_arcsec, 1, '--')}"`, bx + beamR + 6, by - 4);
    ctx.fillStyle = '#b6c0d4';
    ctx.font = `9px ${UI_MONO}`;
    ctx.fillText(`${safeFixed(data.beam_fwhm_kpc, 2, '--')} kpc`, bx + beamR + 6, by + 6);

    const activeDesc = this.getActiveMapDescriptor();
    if (activeDesc) {
      this.inspector.drawMapOverlays(ctx, { x: m.x, y: m.y, w: m.size, h: m.size }, activeDesc);
    }

    // Axis ticks in kpc (left & bottom)
    const half = finiteOr(data.half_extent_kpc, 0);
    const axisColor = isLight ? '#383e4a' : '#9aa3b8';
    ctx.fillStyle = axisColor;
    ctx.font = `10px ${UI_MONO}`;
    const tickFracs = [0, 0.5, 1];
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (const f of tickFracs) {
      const tx = m.x + f * m.size;
      const val = (half * (f * 2 - 1)).toFixed(0);
      ctx.fillText(`${val}`, tx, m.y + m.size + 4);
    }
    ctx.fillStyle = isLight ? '#4b5260' : '#aeb7ca';
    ctx.font = `500 10px ${UI_SANS}`;
    ctx.fillText('Δx [kpc]', m.x + m.size * 0.5, m.y + m.size + 16);

    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    ctx.font = `10px ${UI_MONO}`;
    for (const f of tickFracs) {
      const ty = m.y + f * m.size;
      const val = (half * (1 - f * 2)).toFixed(0);
      ctx.fillText(`${val}`, m.x - 5, ty);
    }

    // Vertical colorbar on right edge
    const cbX = m.x + m.size + 10;
    const cbW = 12;
    const cbY = m.y;
    const cbH = m.size;
    const stops =
      this.layer === 'spectral_alpha'
        ? CMAP_ALPHA_DIV
        : this.layer === 'f_pol'
          ? cvd
            ? CMAP_CIVIDIS
            : CMAP_VIRIDIS
          : cvd
            ? CMAP_CIVIDIS
            : CMAP_INFERNO;

    const grad = ctx.createLinearGradient(0, cbY + cbH, 0, cbY);
    stops.forEach((rgb, idx) => {
      grad.addColorStop(idx / (stops.length - 1), `rgb(${rgb[0]},${rgb[1]},${rgb[2]})`);
    });
    ctx.fillStyle = grad;
    ctx.fillRect(cbX, cbY, cbW, cbH);
    ctx.strokeStyle = isLight ? 'rgba(17, 19, 24, 0.25)' : 'rgba(255, 255, 255, 0.2)';
    ctx.strokeRect(cbX + 0.5, cbY + 0.5, cbW - 1, cbH - 1);

    const { lo, hi, unit, scale } = this.cachedMapBounds;
    const midVal = (lo + hi) * 0.5;
    ctx.fillStyle = axisColor;
    ctx.font = `9.5px ${UI_MONO}`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText(this.formatColorbarTick(hi, scale), cbX + cbW + 4, cbY);
    ctx.textBaseline = 'middle';
    ctx.fillText(this.formatColorbarTick(midVal, scale), cbX + cbW + 4, cbY + cbH * 0.5);
    ctx.textBaseline = 'bottom';
    ctx.fillText(this.formatColorbarTick(lo, scale), cbX + cbW + 4, cbY + cbH);

    // Colorbar unit label rotated with clean right margin
    ctx.save();
    ctx.translate(cbX + cbW + 46, cbY + cbH * 0.5);
    ctx.rotate(-Math.PI / 2);
    ctx.font = `600 9.5px ${UI_SANS}`;
    ctx.fillStyle = isLight ? '#383e4a' : '#bcc5d8';
    drawMathText(ctx, unit, 0, 0, { align: 'center', baseline: 'middle' });
    ctx.restore();
  }

  private formatColorbarTick(val: number, scale: number): string {
    if (!Number.isFinite(val) || !Number.isFinite(scale)) return '--';
    if (this.layer === 'f_pol') {
      const pct = val * 100;
      return Number.isFinite(pct) ? `${pct.toFixed(0)}%` : '--';
    }
    if (this.layer === 'spectral_alpha') return val.toFixed(2);
    const v = val * scale;
    if (!Number.isFinite(v)) return '--';
    if (Math.abs(v) < 1e-9) return '0';
    if (Math.abs(v) >= 100) return v.toFixed(0);
    if (Math.abs(v) >= 10) return v.toFixed(1);
    return v.toFixed(2);
  }

  private updateMapReadout(): void {
    const data = this.syncData;
    if (!data || !this.mapReadoutEl) return;
    if (!this.hoverNorm) {
      const freqText = Number.isFinite(data.freq_mhz)
        ? data.freq_mhz >= 1000
          ? `${(data.freq_mhz / 1000).toFixed(1)} GHz`
          : `${data.freq_mhz.toFixed(0)} MHz`
        : 'N/A';
      const lamCm = Number.isFinite(data.wavelength_m) ? data.wavelength_m * 100 : Number.NaN;
      const lamText = Number.isFinite(lamCm) ? `${lamCm.toFixed(1)} cm` : 'N/A';
      this.mapReadoutEl.innerHTML = formatMathHtml(
        `Band ${freqText} / λ = ${lamText} / Peak ${formatFluxJy(data.peak_i_jy_beam)}`,
      );
      return;
    }
    const size = Number.isInteger(data.size) && data.size > 0 ? data.size : 1;
    const nx = clampFinite(this.hoverNorm.nx, 0, 1, 0);
    const ny = clampFinite(this.hoverNorm.ny, 0, 1, 0);
    const ix = Math.max(0, Math.min(size - 1, Math.floor(nx * size)));
    const iy = Math.max(0, Math.min(size - 1, Math.floor(ny * size)));
    const idx = iy * size + ix;
    const half = finiteOr(data.half_extent_kpc, 0);
    const xKpc = (nx * 2 - 1) * half;
    const yKpc = (1 - ny * 2) * half;
    const iVal = Array.isArray(data.stokes_i_jy_beam) ? finiteOr(data.stokes_i_jy_beam[idx], 0) : 0;
    const fValRaw = Array.isArray(data.f_pol) ? finiteOr(data.f_pol[idx], 0) * 100 : 0;
    const fValStr = Number.isFinite(fValRaw) ? `${fValRaw.toFixed(1)}%` : '--';
    const aFallback = finiteOr(data.alpha_theory, 0);
    const aVal = Array.isArray(data.spectral_alpha) ? finiteOr(data.spectral_alpha[idx], aFallback) : aFallback;
    this.mapReadoutEl.innerHTML = formatMathHtml(
      `(${xKpc.toFixed(1)}, ${yKpc.toFixed(1)}) kpc / I ${formatFluxShort(iVal)} / f_pol ${fValStr} / α ${aVal.toFixed(2)}`,
    );
  }

  private renderRadioKpis(): void {
    const d = this.syncData;
    if (!d || !this.radioKpiEl) return;
    const pct = (v: unknown) => {
      if (typeof v !== 'number' || !Number.isFinite(v)) return '—';
      const p = v * 100;
      return Number.isFinite(p) ? `${p.toFixed(1)}%` : '—';
    };
    const fpolPct = pct(d.mean_fpol);
    const f150Pct = pct(d.mean_fpol_150mhz);
    const f10gPct = pct(d.mean_fpol_10ghz);
    const p0Pct = pct(d.p0_intrinsic);
    const depol = safeFixed(d.depolarization_ratio, 2);
    const meanAlpha = safeFixed(d.mean_alpha, 2);
    const maxRm = safeFixed(d.max_abs_rm_rad_m2, 0);
    this.radioKpiEl.innerHTML = `
      <div class="ro-kpi-card">
        <div class="ro-kpi-label">${formatMathHtml('Peak I / T_B')}</div>
        <div class="ro-kpi-val mono">${formatFluxJy(d.peak_i_jy_beam)}</div>
        <div class="ro-kpi-sub mono">${formatMathHtml(`T_B ${formatTempK(d.peak_tb_k)}`)}</div>
      </div>
      <div class="ro-kpi-card" data-slot="ro-fpol-card">
        <div class="ro-kpi-label">${formatMathHtml('<f_pol> Active Band')}</div>
        <div class="ro-kpi-val mono" data-slot="ro-fpol-val">${fpolPct}</div>
        <div class="ro-kpi-sub mono">${formatMathHtml(`p_0 = ${p0Pct}`)}</div>
      </div>
      <div class="ro-kpi-card">
        <div class="ro-kpi-label">${formatMathHtml('f_pol(150) / f_pol(10G)')}</div>
        <div class="ro-kpi-val mono" data-slot="ro-depol-val">${depol}</div>
        <div class="ro-kpi-sub mono">150M ${f150Pct} vs 10G ${f10gPct}</div>
      </div>
      <div class="ro-kpi-card">
        <div class="ro-kpi-label">${formatMathHtml('Spectral α / Max |RM|')}</div>
        <div class="ro-kpi-val mono">${meanAlpha}</div>
        <div class="ro-kpi-sub mono">${formatMathHtml(`|RM| ${maxRm} rad/m^2`)}</div>
      </div>
    `;
  }

  private drawHiSpectrum(): void {
    const setup = prepareHiDpiCanvas(this.hiCanvasEl, { minSize: 10 });
    if (!setup) return;
    const { ctx, w: W, h: H } = setup;
    const isLight = store.get().theme === 'light';
    const cvd = store.get().colorblindSafe;

    ctx.fillStyle = isLight ? '#fafaf6' : '#0a0c13';
    ctx.fillRect(0, 0, W, H);

    const d = this.hiData;
    const velArr = Array.isArray(d?.vel_kms) ? d.vel_kms : [];
    const fluxArr = Array.isArray(d?.flux_mjy) ? d.flux_mjy : [];
    const nRaw = Math.min(velArr.length, fluxArr.length);
    const pts: Array<{ v: number; f: number }> = [];
    for (let i = 0; i < nRaw; i++) {
      const v = velArr[i];
      const f = fluxArr[i];
      if (Number.isFinite(v) && Number.isFinite(f)) {
        pts.push({ v, f });
      }
    }
    if (!d || pts.length < 2) {
      ctx.fillStyle = isLight ? '#555b66' : '#8b93a6';
      ctx.font = `11.5px ${UI_SANS}`;
      ctx.textAlign = 'center';
      ctx.fillText('Computing HI 21 cm global profile...', W * 0.5, H * 0.5);
      return;
    }

    const padL = 46;
    const padR = 14;
    const padT = 16;
    const padB = 28;
    const pw = Math.max(20, W - padL - padR);
    const ph = Math.max(20, H - padT - padB);

    let vMin = pts[0].v;
    let vMax = pts[0].v;
    let maxFluxSample = 0;
    for (const pt of pts) {
      if (pt.v < vMin) vMin = pt.v;
      if (pt.v > vMax) vMax = pt.v;
      if (pt.f > maxFluxSample) maxFluxSample = pt.f;
    }
    const vSpan = Math.max(vMax - vMin, 1);
    const peakFlux = Number.isFinite(d.peak_flux_mjy) && d.peak_flux_mjy > 0 ? d.peak_flux_mjy : maxFluxSample;
    const yMax = Math.max(peakFlux * 1.18, 1e-6);

    const xOf = (v: number) => padL + ((v - vMin) / vSpan) * pw;
    const yOf = (f: number) => padT + ph - (Math.max(0, f) / yMax) * ph;

    // Grid lines
    ctx.strokeStyle = isLight ? 'rgba(17, 19, 24, 0.08)' : 'rgba(255, 255, 255, 0.07)';
    ctx.lineWidth = 1;
    for (let k = 0; k <= 4; k++) {
      const gy = padT + (k / 4) * ph;
      ctx.beginPath();
      ctx.moveTo(padL, gy);
      ctx.lineTo(padL + pw, gy);
      ctx.stroke();
    }

    // Systemic velocity vertical dashed guide
    if (Number.isFinite(d.v_sys_kms)) {
      const xSys = xOf(d.v_sys_kms);
      ctx.save();
      ctx.setLineDash([3, 3]);
      ctx.strokeStyle = isLight ? 'rgba(17, 19, 24, 0.28)' : 'rgba(255, 255, 255, 0.25)';
      ctx.beginPath();
      ctx.moveTo(xSys, padT);
      ctx.lineTo(xSys, padT + ph);
      ctx.stroke();
      ctx.restore();
    }

    // Filled double-horned profile
    const lineColor = cvd ? '#0072b2' : isLight ? '#1868b8' : '#58b8ff';
    const fillTop = cvd
      ? 'rgba(0, 114, 178, 0.30)'
      : isLight
        ? 'rgba(24, 104, 184, 0.22)'
        : 'rgba(88, 184, 255, 0.28)';
    const fillBot = cvd
      ? 'rgba(0, 114, 178, 0.02)'
      : isLight
        ? 'rgba(24, 104, 184, 0.02)'
        : 'rgba(88, 184, 255, 0.02)';

    const grad = ctx.createLinearGradient(0, padT, 0, padT + ph);
    grad.addColorStop(0, fillTop);
    grad.addColorStop(1, fillBot);

    ctx.beginPath();
    ctx.moveTo(xOf(pts[0].v), padT + ph);
    for (const pt of pts) {
      ctx.lineTo(xOf(pt.v), yOf(pt.f));
    }
    ctx.lineTo(xOf(pts[pts.length - 1].v), padT + ph);
    ctx.closePath();
    ctx.fillStyle = grad;
    ctx.fill();

    ctx.beginPath();
    for (let i = 0; i < pts.length; i++) {
      const x = xOf(pts[i].v);
      const y = yOf(pts[i].f);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = lineColor;
    ctx.lineWidth = 1.9;
    ctx.stroke();

    // W50 and W20 caliper bars
    const drawCaliper = (
      vL: number,
      vR: number,
      levelFrac: number,
      widthKms: number,
      labelPrefix: string,
      color: string,
    ) => {
      if (!Number.isFinite(vL) || !Number.isFinite(vR) || !Number.isFinite(widthKms) || vR <= vL) return;
      const label = `${labelPrefix} ${widthKms.toFixed(0)} km s⁻¹`;
      const x1 = xOf(vL);
      const x2 = xOf(vR);
      const y = yOf(peakFlux * levelFrac);
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(x1, y);
      ctx.lineTo(x2, y);
      ctx.moveTo(x1, y - 4);
      ctx.lineTo(x1, y + 4);
      ctx.moveTo(x2, y - 4);
      ctx.lineTo(x2, y + 4);
      ctx.stroke();

      const midX = (x1 + x2) * 0.5;
      ctx.font = `600 9.5px ${UI_SANS}`;
      const tw = finiteOr(measureMathText(ctx, label).width, 0);
      ctx.fillStyle = isLight ? 'rgba(250, 250, 246, 0.90)' : 'rgba(10, 12, 19, 0.86)';
      ctx.fillRect(midX - tw * 0.5 - 4, y - 7, tw + 8, 14);
      ctx.fillStyle = color;
      drawMathText(ctx, label, midX, y, { align: 'center', baseline: 'middle' });
    };

    const w50Color = cvd ? '#e69f00' : isLight ? '#b06a00' : '#f4c152';
    const w20Color = cvd ? '#d55e00' : isLight ? '#b83c24' : '#f28268';
    drawCaliper(d.w50_v_left_kms, d.w50_v_right_kms, 0.5, d.w50_kms, 'W₅₀', w50Color);
    drawCaliper(d.w20_v_left_kms, d.w20_v_right_kms, 0.2, d.w20_kms, 'W₂₀', w20Color);

    // Axes & labels
    const axisStroke = isLight ? 'rgba(17, 19, 24, 0.28)' : 'rgba(255, 255, 255, 0.22)';
    const textColor = isLight ? '#383e4a' : '#9aa3b8';
    ctx.strokeStyle = axisStroke;
    ctx.lineWidth = 1;
    ctx.strokeRect(padL + 0.5, padT + 0.5, pw - 1, ph - 1);

    ctx.fillStyle = textColor;
    ctx.font = `9.5px ${UI_MONO}`;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (let k = 0; k <= 2; k++) {
      const fVal = yMax * (1 - k * 0.5);
      const gy = padT + k * 0.5 * ph;
      const lbl =
        fVal < 1e-9 ? '0' : fVal >= 10 ? fVal.toFixed(0) : fVal >= 0.1 ? fVal.toFixed(1) : formatSciUnicode(fVal, 0);
      ctx.fillText(lbl, padL - 5, gy);
    }

    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    const vTicks = [-300, -150, 0, 150, 300].filter((v) => v >= vMin && v <= vMax);
    const ticksToDraw = vTicks.length >= 3 ? vTicks : [vMin, (vMin + vMax) * 0.5, vMax];
    for (const tv of ticksToDraw) {
      ctx.fillText(`${tv.toFixed(0)}`, xOf(tv), padT + ph + 4);
    }

    ctx.font = `500 9.5px ${UI_SANS}`;
    drawMathText(ctx, 'LOS Velocity v [km s^-1]', padL + pw * 0.5, padT + ph + 16, {
      align: 'center',
      baseline: 'top',
    });

    ctx.save();
    ctx.translate(12, padT + ph * 0.5);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'S_ν [mJy]', 0, 0, { align: 'center', baseline: 'middle' });
    ctx.restore();
  }

  private renderHiKpis(): void {
    const d = this.hiData;
    if (!d || !this.hiKpiEl) return;
    const logMhi = safeLog10Fixed(d.m_hi_derived_msun, 2, '--');
    const w50 = safeFixed(d.w50_kms, 1, '--');
    const w20 = safeFixed(d.w20_kms, 1, '--');
    const vFlat = safeFixed(d.v_flat_kms, 1, '--');
    const sInt = safeFixed(d.s_int_jy_kms, 1, '--');
    this.hiKpiEl.innerHTML = `
      <span class="ro-chip">${formatMathHtml('W_50')} <strong>${formatMathHtml(`${w50} km/s`)}</strong></span>
      <span class="ro-chip">${formatMathHtml('W_20')} <strong>${formatMathHtml(`${w20} km/s`)}</strong></span>
      <span class="ro-chip">${formatMathHtml('V_flat')} <strong>${formatMathHtml(`${vFlat} km/s`)}</strong></span>
      <span class="ro-chip">${formatMathHtml('log M_HI')} <strong>${logMhi}</strong></span>
      <span class="ro-chip">${formatMathHtml('S_int')} <strong>${formatMathHtml(`${sInt} Jy km/s`)}</strong></span>
    `;
  }

  private drawBtfrPlot(): void {
    const setup = prepareHiDpiCanvas(this.btfrCanvasEl, { minSize: 10 });
    if (!setup) return;
    const { ctx, w: W, h: H } = setup;
    const isLight = store.get().theme === 'light';
    const cvd = store.get().colorblindSafe;

    ctx.fillStyle = isLight ? '#fafaf6' : '#0a0c13';
    ctx.fillRect(0, 0, W, H);

    const d = this.hiData;
    const btfr = d?.btfr;
    if (!d || !btfr || typeof btfr !== 'object') {
      if (this.btfrBadgeEl) {
        this.btfrBadgeEl.innerHTML = formatMathHtml('Δ_BTFR N/A');
        this.btfrBadgeEl.classList.remove('good', 'warn', 'alert');
      }
      return;
    }

    // Update residual badge
    const deltaFinite = Number.isFinite(btfr.delta_btfr_dex);
    const absDelta = deltaFinite ? Math.abs(btfr.delta_btfr_dex) : Number.NaN;
    const sign = deltaFinite && btfr.delta_btfr_dex >= 0 ? '+' : '';
    const sig = finiteOr(btfr.btfr_scatter_dex, 0);
    const slope = finiteOr(btfr.btfr_slope, 0);
    const intercept = finiteOr(btfr.btfr_intercept, 0);
    const hasPoint =
      Number.isFinite(btfr.m_bar_msun) &&
      btfr.m_bar_msun > 0 &&
      Number.isFinite(btfr.v_flat_kms) &&
      btfr.v_flat_kms > 5 &&
      Number.isFinite(btfr.log_vflat) &&
      Number.isFinite(btfr.log_mbar) &&
      deltaFinite;
    if (this.btfrBadgeEl) {
      this.btfrBadgeEl.innerHTML = formatMathHtml(
        hasPoint ? `Δ_BTFR ${sign}${btfr.delta_btfr_dex.toFixed(2)} dex` : 'Δ_BTFR N/A',
      );
      this.btfrBadgeEl.classList.remove('good', 'warn', 'alert');
      if (hasPoint && sig > 0) {
        if (absDelta <= sig * 1.25) this.btfrBadgeEl.classList.add('good');
        else if (absDelta <= sig * 2.5) this.btfrBadgeEl.classList.add('warn');
        else this.btfrBadgeEl.classList.add('alert');
      }
    }

    const padL = 46;
    const padR = 14;
    const padT = 14;
    const padB = 28;
    const pw = Math.max(20, W - padL - padR);
    const ph = Math.max(20, H - padT - padB);

    const xMin = 1.35; // log10(V_flat) ~ 22 km/s
    const xMax = 2.65; // log10(V_flat) ~ 447 km/s
    const yMin = 7.2;
    const yMax = 12.1;

    const xOf = (lv: number) => padL + ((lv - xMin) / (xMax - xMin)) * pw;
    const yOf = (lm: number) => padT + ph - ((lm - yMin) / (yMax - yMin)) * ph;

    // Grid
    ctx.strokeStyle = isLight ? 'rgba(17, 19, 24, 0.08)' : 'rgba(255, 255, 255, 0.07)';
    ctx.lineWidth = 1;
    for (const ym of [8, 9, 10, 11, 12]) {
      const gy = yOf(ym);
      ctx.beginPath();
      ctx.moveTo(padL, gy);
      ctx.lineTo(padL + pw, gy);
      ctx.stroke();
    }
    for (const xv of [1.5, 1.8, 2.1, 2.4]) {
      const gx = xOf(xv);
      ctx.beginPath();
      ctx.moveTo(gx, padT);
      ctx.lineTo(gx, padT + ph);
      ctx.stroke();
    }

    // Clip plot interior
    ctx.save();
    ctx.beginPath();
    ctx.rect(padL, padT, pw, ph);
    ctx.clip();

    // SPARC 1-sigma shaded band & best-fit line (only when finite model params exist)
    if (Number.isFinite(btfr.btfr_slope) && Number.isFinite(btfr.btfr_intercept)) {
      const yPred = (lv: number) => slope * lv + intercept;
      if (sig > 0) {
        ctx.beginPath();
        ctx.moveTo(xOf(xMin), yOf(yPred(xMin) + sig));
        ctx.lineTo(xOf(xMax), yOf(yPred(xMax) + sig));
        ctx.lineTo(xOf(xMax), yOf(yPred(xMax) - sig));
        ctx.lineTo(xOf(xMin), yOf(yPred(xMin) - sig));
        ctx.closePath();
        ctx.fillStyle = cvd
          ? 'rgba(0, 158, 115, 0.16)'
          : isLight
            ? 'rgba(56, 112, 196, 0.14)'
            : 'rgba(116, 172, 255, 0.15)';
        ctx.fill();
      }

      ctx.strokeStyle = cvd
        ? '#009e73'
        : isLight
          ? 'rgba(32, 86, 170, 0.8)'
          : 'rgba(136, 186, 255, 0.78)';
      ctx.lineWidth = 1.6;
      ctx.setLineDash([5, 3]);
      ctx.beginPath();
      ctx.moveTo(xOf(xMin), yOf(yPred(xMin)));
      ctx.lineTo(xOf(xMax), yOf(yPred(xMax)));
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // 40 SPARC reference galaxy points
    const sparcPoints = Array.isArray(btfr.sparc_points) ? btfr.sparc_points : [];
    ctx.fillStyle = isLight ? 'rgba(60, 74, 102, 0.52)' : 'rgba(176, 196, 232, 0.56)';
    for (const pt of sparcPoints) {
      if (!pt || !Number.isFinite(pt.v_flat_kms) || pt.v_flat_kms <= 1 || !Number.isFinite(pt.log_mbar)) {
        continue;
      }
      const px = xOf(Math.log10(pt.v_flat_kms));
      const py = yOf(pt.log_mbar);
      ctx.beginPath();
      ctx.arc(px, py, 2.7, 0, Math.PI * 2);
      ctx.fill();
    }

    // Active galaxy gold star pin
    if (hasPoint) {
      const gx = xOf(btfr.log_vflat);
      const gy = yOf(btfr.log_mbar);
      // Drop line to SPARC expected value
      if (Number.isFinite(btfr.expected_log_mbar)) {
        const gyExp = yOf(btfr.expected_log_mbar);
        ctx.strokeStyle = 'rgba(245, 194, 72, 0.75)';
        ctx.lineWidth = 1.25;
        ctx.beginPath();
        ctx.moveTo(gx, gy);
        ctx.lineTo(gx, gyExp);
        ctx.stroke();
      }

      drawStar(ctx, gx, gy, 5, 8.0, 3.6);
      ctx.fillStyle = '#f5c248';
      ctx.fill();
      ctx.strokeStyle = isLight ? '#2a1d00' : '#120d00';
      ctx.lineWidth = 1.2;
      ctx.stroke();
    }
    ctx.restore();

    // Frame & axes
    const axisStroke = isLight ? 'rgba(17, 19, 24, 0.28)' : 'rgba(255, 255, 255, 0.22)';
    const textColor = isLight ? '#383e4a' : '#9aa3b8';
    ctx.strokeStyle = axisStroke;
    ctx.lineWidth = 1;
    ctx.strokeRect(padL + 0.5, padT + 0.5, pw - 1, ph - 1);

    ctx.fillStyle = textColor;
    ctx.font = `9.5px ${UI_MONO}`;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (const ym of [8, 9, 10, 11, 12]) {
      ctx.fillText(`${ym}`, padL - 5, yOf(ym));
    }

    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (const xv of [1.5, 1.8, 2.1, 2.4]) {
      ctx.fillText(xv.toFixed(1), xOf(xv), padT + ph + 4);
    }

    ctx.font = `500 9.5px ${UI_SANS}`;
    drawMathText(ctx, 'log_10(V_flat / km s^-1)', padL + pw * 0.5, padT + ph + 16, {
      align: 'center',
      baseline: 'top',
    });

    ctx.save();
    ctx.translate(12, padT + ph * 0.5);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'log_10(M_bar / M☉)', 0, 0, { align: 'center', baseline: 'middle' });
    ctx.restore();

    // Compact in-plot legend (top-left)
    ctx.fillStyle = isLight ? 'rgba(250, 250, 246, 0.86)' : 'rgba(10, 12, 19, 0.78)';
    ctx.fillRect(padL + 6, padT + 5, 168, 30);
    ctx.font = `500 9.5px ${UI_SANS}`;
    ctx.fillStyle = isLight ? '#383e4a' : '#c6d0e4';
    drawMathText(ctx, `SPARC (N=${sparcPoints.length})  σ=${safeFixed(btfr.btfr_scatter_dex, 2, '--')} dex`, padL + 12, padT + 14, {
      align: 'left',
      baseline: 'middle',
    });
    ctx.fillStyle = isLight ? '#996400' : '#f5c248';
    drawMathText(ctx, `★ M_bar ${formatMassMsun(btfr.m_bar_msun)}`, padL + 12, padT + 27, {
      align: 'left',
      baseline: 'middle',
    });
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.openState = false;
    this.el.classList.remove('open');
    this.el.setAttribute('aria-hidden', 'true');
    this.cancelPendingWork();
    this.detachWindowKeyDown();
    this.unbindBackdropClick?.();
    this.unbindBackdropClick = null;
    this._focusTrap?.destroy();
    this._focusTrap = null;
    this.detachCanvas?.();
    this.detachCanvas = null;
    this.inspector.destroy();
    this.ro?.disconnect();
    this.ro = null;
    this.unsubStore?.();
    this.unsubStore = null;
    this.cachedMapCanvas = null;
    this.cachedMapKey = '';
  }
}
