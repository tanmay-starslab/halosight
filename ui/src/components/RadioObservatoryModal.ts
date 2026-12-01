import { API_BASE } from '../api/client';
import { store } from '../state/store';
import { uisfx } from '../utils/uisfx';
import { drawMathText, formatMathHtml, measureMathText } from '../utils/mathFormat';
import { iconSvg } from './IconSprite';
import { ModalFocusTrap } from '../lib/modalFocusTrap';
import {
  evalStretchValue,
  Observatory2DInspector,
  prepareStretchContext,
  type Map2DDescriptor,
} from './Observatory2DInspector';

export type RadioSourceId = 'demo_cgm_disk' | 'demo_icm_halo' | 'active';
export type RadioBandId = 'lofar_150mhz' | 'vla_meerkat_1400mhz' | 'ska_10ghz';
export type RadioLayerId = 'stokes_i' | 'polarized_p' | 'f_pol' | 'spectral_alpha';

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

const UI_SANS =
  "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Segoe UI', 'Helvetica Neue', system-ui, sans-serif";
const UI_MONO = "ui-monospace, 'SF Mono', Menlo, Consolas, monospace";

type RgbStop = readonly [number, number, number];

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

function sampleRgb(stops: readonly RgbStop[], tRaw: number): [number, number, number] {
  const t = Math.max(0, Math.min(1, Number.isFinite(tRaw) ? tRaw : 0));
  const scaled = t * (stops.length - 1);
  const idx = Math.min(stops.length - 2, Math.floor(scaled));
  const frac = scaled - idx;
  const a = stops[idx];
  const b = stops[idx + 1];
  return [
    Math.round(a[0] + (b[0] - a[0]) * frac),
    Math.round(a[1] + (b[1] - a[1]) * frac),
    Math.round(a[2] + (b[2] - a[2]) * frac),
  ];
}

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
  private hiDebounceTimer: number | null = null;
  private downloadingFits = false;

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
    if (e.key === 'Escape' && this.openState) {
      if (this.inspector.ds9OverlayEl.classList.contains('open')) return;
      e.preventDefault();
      e.stopPropagation();
      this.close();
    }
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
      isHostOpen: () => this.openState,
      getActiveMap: () => this.getActiveMapDescriptor(),
      onRedraw: () => {
        this.cachedMapKey = '';
        this.drawRadioMap();
      },
      onNotify: this.opts.onNotify,
    });

    this.render();
    this.mountInspector();
    this.bindEvents();

    this.unsubStore = store.subscribe((_state, changed) => {
      if (!this.openState) return;
      if (changed.has('theme') || changed.has('colorblindSafe')) {
        this.cachedMapKey = '';
        this.drawRadioMap();
        this.drawHiSpectrum();
        this.drawBtfrPlot();
        this.inspector.redrawInspectorCanvases();
      }
    });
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
    if (!d) return null;
    const values =
      this.layer === 'stokes_i'
        ? d.stokes_i_jy_beam
        : this.layer === 'polarized_p'
          ? d.polarized_p_jy_beam
          : this.layer === 'f_pol'
            ? d.f_pol
            : d.spectral_alpha;
    return {
      width: d.size,
      height: d.size,
      values,
      yUp: false,
      unit: this.cachedMapBounds.unit,
      label: `${d.band_label} ${this.layer}`,
      halfExtentKpc: d.half_extent_kpc,
      redshift: d.redshift,
      distanceMpc: d.distance_mpc,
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
            <span class="ro-status mono" data-slot="ro-status">Ready</span>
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
              title="Toggle sky-plane magnetic field EVPA quiver vectors"
            >B-Vectors</button>

            <button
              type="button"
              class="ro-action-btn"
              data-ro-download-fits
              title="Download active 2D radio Stokes map as FITS with WCS headers"
            >
              ${iconSvg('download', 13)}
              <span>Download FITS</span>
            </button>

            <button
              type="button"
              class="ro-action-btn ro-action-secondary"
              data-ro-export-csv
              title="Export HI 21 cm global spectrum and BTFR summary as CSV"
            >
              <span>Export CSV</span>
            </button>

            <button
              type="button"
              class="icon-btn"
              data-ro-close
              aria-label="Close Radio and HI 21 cm Observatory"
              title="Close (Esc)"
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
              <canvas class="ro-map-canvas" data-slot="ro-map-canvas"></canvas>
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
                    aria-label="Disk inclination angle in degrees"
                  />
                  <span class="ro-inc-val mono" data-slot="ro-inc-val">60°</span>
                </label>
              </div>
              <div class="ro-chart-wrap">
                <canvas class="ro-chart-canvas" data-slot="ro-hi-canvas"></canvas>
              </div>
              <div class="ro-hi-kpi mono" data-slot="ro-hi-kpi"></div>
            </div>

            <div class="ro-btfr-card">
              <div class="ro-panel-head">
                <span class="ro-panel-title">Baryonic Tully-Fisher Relation (SPARC Lelli+19)</span>
                <span class="ro-btfr-badge mono" data-slot="ro-btfr-badge">Δ_BTFR --</span>
              </div>
              <div class="ro-chart-wrap">
                <canvas class="ro-chart-canvas" data-slot="ro-btfr-canvas"></canvas>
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
    this.el.addEventListener('click', (e) => {
      if (e.target === this.el) {
        this.close();
      }
    });

    this.el.querySelector('[data-ro-close]')?.addEventListener('click', () => {
      this.close();
    });

    const sourceSel = this.el.querySelector<HTMLSelectElement>('[data-slot="ro-source"]');
    sourceSel?.addEventListener('change', () => {
      uisfx.play('select');
      this.source = sourceSel.value as RadioSourceId;
      void this.refreshAll();
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-ro-band]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next = btn.dataset.roBand as RadioBandId;
        if (next === this.band) return;
        uisfx.play('select');
        this.band = next;
        this.syncHeaderControls();
        void this.fetchSynchrotron();
      });
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-ro-layer]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next = btn.dataset.roLayer as RadioLayerId;
        if (next === this.layer) return;
        uisfx.play('click');
        this.layer = next;
        this.cachedMapKey = '';
        this.syncHeaderControls();
        this.drawRadioMap();
        this.updateMapReadout();
        this.inspector.onMapDataUpdated();
      });
    });

    this.vecToggleBtnEl.addEventListener('click', () => {
      this.showVectors = !this.showVectors;
      uisfx.play(this.showVectors ? 'toggle-on' : 'toggle-off');
      this.syncHeaderControls();
      this.drawRadioMap();
    });

    this.fitsBtnEl.addEventListener('click', () => {
      void this.downloadFits();
    });

    this.csvBtnEl.addEventListener('click', () => {
      this.exportCsv();
    });

    this.hiIncSliderEl.addEventListener('input', () => {
      this.inclinationDeg = Number(this.hiIncSliderEl.value);
      this.hiIncValEl.textContent = `${this.inclinationDeg}°`;
      if (this.hiDebounceTimer !== null) {
        window.clearTimeout(this.hiDebounceTimer);
      }
      this.hiDebounceTimer = window.setTimeout(() => {
        this.hiDebounceTimer = null;
        void this.fetchHi21cm();
      }, 40);
    });

    this.mapCanvasEl.addEventListener('pointermove', (ev) => {
      const norm = this.pointerToMapNorm(ev);
      this.hoverNorm = norm;
      this.updateMapReadout();
    });

    this.mapCanvasEl.addEventListener('pointerleave', () => {
      this.hoverNorm = null;
      this.updateMapReadout();
    });

    this.detachCanvas = this.inspector.attachCanvas(this.mapCanvasEl, (w, h) => {
      const m = this.getMapRect(w, h);
      return { x: m.x, y: m.y, w: m.size, h: m.size };
    });

    window.addEventListener('keydown', this.onWindowKeyDown);

    this.ro = new ResizeObserver(() => {
      if (!this.openState) return;
      this.drawRadioMap();
      this.drawHiSpectrum();
      this.drawBtfrPlot();
      this.inspector.redrawInspectorCanvases();
    });
    const dialog = this.el.querySelector<HTMLElement>('[data-radio-observatory-dialog]');
    if (dialog) this.ro.observe(dialog);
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
    this.vecToggleBtnEl.classList.toggle('active', this.showVectors);
    this.vecToggleBtnEl.setAttribute('aria-pressed', String(this.showVectors));
  }

  isOpen(): boolean {
    return this.openState;
  }

  open(initialSource?: RadioSourceId): void {
    (this._focusTrap ??= new ModalFocusTrap(this.el)).activate();
    if (initialSource) {
      this.source = initialSource;
      const sel = this.el.querySelector<HTMLSelectElement>('[data-slot="ro-source"]');
      if (sel) sel.value = initialSource;
    }
    this.openState = true;
    this.el.classList.add('open');
    this.el.setAttribute('aria-hidden', 'false');
    uisfx.play('popover-open');
    this.syncHeaderControls();
    requestAnimationFrame(() => {
      void this.refreshAll();
    });
  }

  close(opts?: { silent?: boolean }): void {
    this._focusTrap?.deactivate({ restoreFocus: !opts?.silent });
    if (!this.openState) return;
    this.openState = false;
    this.el.classList.remove('open');
    this.el.setAttribute('aria-hidden', 'true');
    if (!opts?.silent) uisfx.play('popover-close');
    this.opts.onClose?.();
  }

  private async refreshAll(): Promise<void> {
    await Promise.all([this.fetchSynchrotron(), this.fetchHi21cm()]);
  }

  private async fetchSynchrotron(): Promise<void> {
    const seq = ++this.syncReqSeq;
    this.syncAbort?.abort();
    const controller = new AbortController();
    this.syncAbort = controller;
    this.statusEl.textContent = 'Integrating Stokes I/Q/U...';

    try {
      const res = await fetch(`${API_BASE}/api/radio/synchrotron`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          source: this.source,
          band: this.band,
          size: 128,
          distance_mpc: this.distanceMpc,
          convolve_beam: true,
          enable_aging: true,
          quiver_grid: 16,
        }),
      });
      if (!res.ok) {
        const text = await res.text();
        throw new Error(`HTTP ${res.status}: ${text}`);
      }
      const data = (await res.json()) as SynchrotronApiResponse;
      if (seq !== this.syncReqSeq) return;
      this.syncData = data;
      this.cachedMapKey = '';
      this.statusEl.textContent = `${data.band_label} / ${data.size}² / ${data.elapsed_ms.toFixed(1)} ms`;
      this.drawRadioMap();
      this.renderRadioKpis();
      this.updateMapReadout();
      this.inspector.onMapDataUpdated();
    } catch (err) {
      if (controller.signal.aborted || seq !== this.syncReqSeq) return;
      const msg = err instanceof Error ? err.message : String(err);
      this.statusEl.textContent = `Radio error: ${msg}`;
    }
  }

  private async fetchHi21cm(): Promise<void> {
    const seq = ++this.hiReqSeq;
    this.hiAbort?.abort();
    const controller = new AbortController();
    this.hiAbort = controller;

    try {
      const res = await fetch(`${API_BASE}/api/radio/hi21cm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          source: this.source,
          distance_mpc: this.distanceMpc,
          inclination_deg: this.inclinationDeg,
          channel_width_kms: 5.0,
        }),
      });
      if (!res.ok) {
        const text = await res.text();
        throw new Error(`HTTP ${res.status}: ${text}`);
      }
      const data = (await res.json()) as Hi21cmApiResponse;
      if (seq !== this.hiReqSeq) return;
      this.hiData = data;
      this.drawHiSpectrum();
      this.renderHiKpis();
      this.drawBtfrPlot();
    } catch (err) {
      if (controller.signal.aborted || seq !== this.hiReqSeq) return;
      const msg = err instanceof Error ? err.message : String(err);
      this.hiKpiEl.textContent = `HI 21 cm error: ${msg}`;
    }
  }

  private async downloadFits(): Promise<void> {
    if (this.downloadingFits) return;
    this.downloadingFits = true;
    this.fitsBtnEl.disabled = true;
    try {
      const res = await fetch(`${API_BASE}/api/radio/fits`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          source: this.source,
          band: this.band,
          layer: this.layer,
          size: 128,
          distance_mpc: this.distanceMpc,
          convolve_beam: true,
          enable_aging: true,
        }),
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const blob = await res.blob();
      const filename = `cgs_radio_${this.band}_${this.layer}.fits`;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      uisfx.play('select');
      this.opts.onNotify?.('Downloaded 2D Radio FITS', filename);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.opts.onNotify?.('Radio FITS export failed', msg);
    } finally {
      this.downloadingFits = false;
      this.fitsBtnEl.disabled = false;
    }
  }

  private exportCsv(): void {
    if (!this.hiData?.csv) {
      this.opts.onNotify?.('HI 21 cm data not ready yet');
      return;
    }
    const blob = new Blob([this.hiData.csv], { type: 'text/csv;charset=utf-8' });
    const filename = `cgs_hi21cm_${this.source}_i${this.inclinationDeg}.csv`;
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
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
    const rect = this.mapCanvasEl.getBoundingClientRect();
    const px = ev.clientX - rect.left;
    const py = ev.clientY - rect.top;
    const m = this.getMapRect(rect.width, rect.height);
    if (px < m.x || px > m.x + m.size || py < m.y || py > m.y + m.size) return null;
    return {
      nx: (px - m.x) / m.size,
      ny: (py - m.y) / m.size,
    };
  }

  private buildOffscreenMap(data: SynchrotronApiResponse, cvd: boolean): void {
    const key = `${data.band}|${data.source}|${this.layer}|${cvd}|${this.inspector.getStretchCacheKey()}|${data.elapsed_ms}`;
    if (this.cachedMapKey === key && this.cachedMapCanvas) return;

    const n = data.size;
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

    if (this.layer === 'stokes_i') {
      arr = data.stokes_i_jy_beam;
      stops = cvd ? CMAP_CIVIDIS : CMAP_INFERNO;
      hi = Math.max(data.peak_i_jy_beam, 1e-12);
      lo = 0;
      const u = fluxUnitForPeak(hi);
      unit = u.unit;
      scale = u.scale;
    } else if (this.layer === 'polarized_p') {
      arr = data.polarized_p_jy_beam;
      stops = cvd ? CMAP_CIVIDIS : CMAP_INFERNO;
      hi = Math.max(data.peak_p_jy_beam, 1e-12);
      lo = 0;
      const u = fluxUnitForPeak(hi);
      unit = u.unit;
      scale = u.scale;
    } else if (this.layer === 'f_pol') {
      arr = data.f_pol;
      stops = cvd ? CMAP_CIVIDIS : CMAP_VIRIDIS;
      lo = 0;
      hi = Math.max(data.p0_intrinsic, 0.72);
      unit = 'P / I';
      scale = 1;
    } else {
      arr = data.spectral_alpha;
      stops = CMAP_ALPHA_DIV;
      lo = -1.45;
      hi = -0.35;
      unit = 'α(150->1.4G)';
      scale = 1;
    }

    const iMaskFloor = data.peak_i_jy_beam * 1e-4;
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
    for (let i = 0; i < n * n; i++) {
      const v = arr[i] ?? 0;
      let t: number;
      if (this.layer === 'stokes_i' || this.layer === 'polarized_p') {
        t = evalStretchValue(sctx, v);
      } else if (this.layer === 'f_pol') {
        t = data.stokes_i_jy_beam[i] > iMaskFloor ? evalStretchValue(sctx, v) : 0;
      } else {
        t = data.stokes_i_jy_beam[i] > iMaskFloor ? evalStretchValue(sctx, v) : 0.5;
      }
      const [r, g, b] = sampleRgb(stops, t);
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
    const canvas = this.mapCanvasEl;
    const rect = canvas.getBoundingClientRect();
    if (rect.width < 10 || rect.height < 10) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(rect.width * dpr);
    canvas.height = Math.round(rect.height * dpr);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.scale(dpr, dpr);

    const W = rect.width;
    const H = rect.height;
    const isLight = store.get().theme === 'light';
    const cvd = store.get().colorblindSafe;

    ctx.fillStyle = isLight ? '#f4f4ef' : '#08090e';
    ctx.fillRect(0, 0, W, H);

    const data = this.syncData;
    if (!data) {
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
    if (this.showVectors && data.quivers.length > 0 && data.peak_p_jy_beam > 0) {
      const cellSpacing = m.size / 16;
      const maxHalfLen = cellSpacing * 0.44;
      const pRef = Math.max(data.peak_p_jy_beam, 1e-20);

      ctx.save();
      ctx.beginPath();
      ctx.rect(m.x + 1, m.y + 1, m.size - 2, m.size - 2);
      ctx.clip();
      ctx.lineCap = 'round';

      for (const q of data.quivers) {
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
    const beamPxRaw = (data.beam_fwhm_pix / data.size) * m.size;
    const beamR = Math.max(5.5, Math.min(15, beamPxRaw * 0.6));
    const bx = m.x + 12 + beamR;
    const by = m.y + m.size - 12 - beamR;
    const badgeW = beamR * 2 + 78;
    const badgeH = beamR * 2 + 10;
    ctx.fillStyle = 'rgba(8, 10, 16, 0.76)';
    ctx.beginPath();
    ctx.roundRect(m.x + 6, by - beamR - 5, badgeW, badgeH, 6);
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
    ctx.fillText(`Beam ${data.beam_fwhm_arcsec.toFixed(1)}"`, bx + beamR + 6, by - 4);
    ctx.fillStyle = '#b6c0d4';
    ctx.font = `9px ${UI_MONO}`;
    ctx.fillText(`${data.beam_fwhm_kpc.toFixed(2)} kpc`, bx + beamR + 6, by + 6);

    const activeDesc = this.getActiveMapDescriptor();
    if (activeDesc) {
      this.inspector.drawMapOverlays(ctx, { x: m.x, y: m.y, w: m.size, h: m.size }, activeDesc);
    }

    // Axis ticks in kpc (left & bottom)
    const half = data.half_extent_kpc;
    const axisColor = isLight ? '#383e4a' : '#9aa3b8';
    ctx.fillStyle = axisColor;
    ctx.font = `10px ${UI_MONO}`;
    const tickFracs = [0, 0.5, 1];
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (const f of tickFracs) {
      const tx = m.x + f * m.size;
      const val = (-half + f * 2 * half).toFixed(0);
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
      const val = (half - f * 2 * half).toFixed(0);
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
    if (this.layer === 'f_pol') return `${(val * 100).toFixed(0)}%`;
    if (this.layer === 'spectral_alpha') return val.toFixed(2);
    const v = val * scale;
    if (Math.abs(v) < 1e-9) return '0';
    if (Math.abs(v) >= 100) return v.toFixed(0);
    if (Math.abs(v) >= 10) return v.toFixed(1);
    return v.toFixed(2);
  }

  private updateMapReadout(): void {
    const data = this.syncData;
    if (!data) return;
    if (!this.hoverNorm) {
      this.mapReadoutEl.innerHTML = formatMathHtml(
        `Band ${data.freq_mhz >= 1000 ? `${(data.freq_mhz / 1000).toFixed(1)} GHz` : `${data.freq_mhz.toFixed(0)} MHz`} / λ = ${(data.wavelength_m * 100).toFixed(1)} cm / Peak ${formatFluxJy(data.peak_i_jy_beam)}`,
      );
      return;
    }
    const ix = Math.max(0, Math.min(data.size - 1, Math.floor(this.hoverNorm.nx * data.size)));
    const iy = Math.max(0, Math.min(data.size - 1, Math.floor(this.hoverNorm.ny * data.size)));
    const idx = iy * data.size + ix;
    const xKpc = (this.hoverNorm.nx * 2 - 1) * data.half_extent_kpc;
    const yKpc = (1 - this.hoverNorm.ny * 2) * data.half_extent_kpc;
    const iVal = data.stokes_i_jy_beam[idx] ?? 0;
    const fVal = (data.f_pol[idx] ?? 0) * 100;
    const aVal = data.spectral_alpha[idx] ?? data.alpha_theory;
    this.mapReadoutEl.innerHTML = formatMathHtml(
      `(${xKpc.toFixed(1)}, ${yKpc.toFixed(1)}) kpc / I ${formatFluxShort(iVal)} / f_pol ${fVal.toFixed(1)}% / α ${aVal.toFixed(2)}`,
    );
  }

  private renderRadioKpis(): void {
    const d = this.syncData;
    if (!d) return;
    const fpolPct = (d.mean_fpol * 100).toFixed(1);
    const f150Pct = (d.mean_fpol_150mhz * 100).toFixed(1);
    const f10gPct = (d.mean_fpol_10ghz * 100).toFixed(1);
    const depol = d.depolarization_ratio.toFixed(2);
    this.radioKpiEl.innerHTML = `
      <div class="ro-kpi-card">
        <div class="ro-kpi-label">${formatMathHtml('Peak I / T_B')}</div>
        <div class="ro-kpi-val mono">${formatFluxJy(d.peak_i_jy_beam)}</div>
        <div class="ro-kpi-sub mono">${formatMathHtml(`T_B ${formatTempK(d.peak_tb_k)}`)}</div>
      </div>
      <div class="ro-kpi-card" data-slot="ro-fpol-card">
        <div class="ro-kpi-label">${formatMathHtml('<f_pol> Active Band')}</div>
        <div class="ro-kpi-val mono" data-slot="ro-fpol-val">${fpolPct}%</div>
        <div class="ro-kpi-sub mono">${formatMathHtml(`p_0 = ${(d.p0_intrinsic * 100).toFixed(1)}%`)}</div>
      </div>
      <div class="ro-kpi-card">
        <div class="ro-kpi-label">${formatMathHtml('f_pol(150) / f_pol(10G)')}</div>
        <div class="ro-kpi-val mono" data-slot="ro-depol-val">${depol}</div>
        <div class="ro-kpi-sub mono">150M ${f150Pct}% vs 10G ${f10gPct}%</div>
      </div>
      <div class="ro-kpi-card">
        <div class="ro-kpi-label">${formatMathHtml('Spectral α / Max |RM|')}</div>
        <div class="ro-kpi-val mono">${d.mean_alpha.toFixed(2)}</div>
        <div class="ro-kpi-sub mono">${formatMathHtml(`|RM| ${d.max_abs_rm_rad_m2.toFixed(0)} rad/m^2`)}</div>
      </div>
    `;
  }

  private drawHiSpectrum(): void {
    const canvas = this.hiCanvasEl;
    const rect = canvas.getBoundingClientRect();
    if (rect.width < 10 || rect.height < 10) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(rect.width * dpr);
    canvas.height = Math.round(rect.height * dpr);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.scale(dpr, dpr);

    const W = rect.width;
    const H = rect.height;
    const isLight = store.get().theme === 'light';
    const cvd = store.get().colorblindSafe;

    ctx.fillStyle = isLight ? '#fafaf6' : '#0a0c13';
    ctx.fillRect(0, 0, W, H);

    const d = this.hiData;
    if (!d || d.vel_kms.length < 2) {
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

    const vMin = d.vel_kms[0];
    const vMax = d.vel_kms[d.vel_kms.length - 1];
    const vSpan = Math.max(vMax - vMin, 1);
    const yMax = Math.max(d.peak_flux_mjy * 1.18, 1e-6);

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
    const xSys = xOf(d.v_sys_kms);
    ctx.save();
    ctx.setLineDash([3, 3]);
    ctx.strokeStyle = isLight ? 'rgba(17, 19, 24, 0.28)' : 'rgba(255, 255, 255, 0.25)';
    ctx.beginPath();
    ctx.moveTo(xSys, padT);
    ctx.lineTo(xSys, padT + ph);
    ctx.stroke();
    ctx.restore();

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
    ctx.moveTo(xOf(d.vel_kms[0]), padT + ph);
    for (let i = 0; i < d.vel_kms.length; i++) {
      ctx.lineTo(xOf(d.vel_kms[i]), yOf(d.flux_mjy[i]));
    }
    ctx.lineTo(xOf(d.vel_kms[d.vel_kms.length - 1]), padT + ph);
    ctx.closePath();
    ctx.fillStyle = grad;
    ctx.fill();

    ctx.beginPath();
    for (let i = 0; i < d.vel_kms.length; i++) {
      const x = xOf(d.vel_kms[i]);
      const y = yOf(d.flux_mjy[i]);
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
      label: string,
      color: string,
    ) => {
      if (vR <= vL) return;
      const x1 = xOf(vL);
      const x2 = xOf(vR);
      const y = yOf(d.peak_flux_mjy * levelFrac);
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
      const tw = measureMathText(ctx, label).width;
      ctx.fillStyle = isLight ? 'rgba(250, 250, 246, 0.90)' : 'rgba(10, 12, 19, 0.86)';
      ctx.fillRect(midX - tw * 0.5 - 4, y - 7, tw + 8, 14);
      ctx.fillStyle = color;
      drawMathText(ctx, label, midX, y, { align: 'center', baseline: 'middle' });
    };

    const w50Color = cvd ? '#e69f00' : isLight ? '#b06a00' : '#f4c152';
    const w20Color = cvd ? '#d55e00' : isLight ? '#b83c24' : '#f28268';
    drawCaliper(d.w50_v_left_kms, d.w50_v_right_kms, 0.5, `W₅₀ ${d.w50_kms.toFixed(0)} km s⁻¹`, w50Color);
    drawCaliper(d.w20_v_left_kms, d.w20_v_right_kms, 0.2, `W₂₀ ${d.w20_kms.toFixed(0)} km s⁻¹`, w20Color);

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
        fVal < 1e-9 ? '0' : fVal >= 10 ? fVal.toFixed(0) : fVal >= 0.1 ? fVal.toFixed(1) : fVal.toExponential(0);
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
    if (!d) return;
    const logMhi = d.m_hi_derived_msun > 0 ? Math.log10(d.m_hi_derived_msun).toFixed(2) : '--';
    this.hiKpiEl.innerHTML = `
      <span class="ro-chip">${formatMathHtml('W_50')} <strong>${formatMathHtml(`${d.w50_kms.toFixed(1)} km/s`)}</strong></span>
      <span class="ro-chip">${formatMathHtml('W_20')} <strong>${formatMathHtml(`${d.w20_kms.toFixed(1)} km/s`)}</strong></span>
      <span class="ro-chip">${formatMathHtml('V_flat')} <strong>${formatMathHtml(`${d.v_flat_kms.toFixed(1)} km/s`)}</strong></span>
      <span class="ro-chip">${formatMathHtml('log M_HI')} <strong>${logMhi}</strong></span>
      <span class="ro-chip">${formatMathHtml('S_int')} <strong>${formatMathHtml(`${d.s_int_jy_kms.toFixed(1)} Jy km/s`)}</strong></span>
    `;
  }

  private drawBtfrPlot(): void {
    const canvas = this.btfrCanvasEl;
    const rect = canvas.getBoundingClientRect();
    if (rect.width < 10 || rect.height < 10) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(rect.width * dpr);
    canvas.height = Math.round(rect.height * dpr);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.scale(dpr, dpr);

    const W = rect.width;
    const H = rect.height;
    const isLight = store.get().theme === 'light';
    const cvd = store.get().colorblindSafe;

    ctx.fillStyle = isLight ? '#fafaf6' : '#0a0c13';
    ctx.fillRect(0, 0, W, H);

    const d = this.hiData;
    if (!d) return;
    const btfr = d.btfr;

    // Update residual badge
    const absDelta = Math.abs(btfr.delta_btfr_dex);
    const sign = btfr.delta_btfr_dex >= 0 ? '+' : '';
    const hasPoint = btfr.m_bar_msun > 0 && btfr.v_flat_kms > 5;
    this.btfrBadgeEl.innerHTML = formatMathHtml(
      hasPoint ? `Δ_BTFR ${sign}${btfr.delta_btfr_dex.toFixed(2)} dex` : 'Δ_BTFR N/A',
    );
    this.btfrBadgeEl.classList.remove('good', 'warn', 'alert');
    if (hasPoint) {
      if (absDelta <= btfr.btfr_scatter_dex * 1.25) this.btfrBadgeEl.classList.add('good');
      else if (absDelta <= btfr.btfr_scatter_dex * 2.5) this.btfrBadgeEl.classList.add('warn');
      else this.btfrBadgeEl.classList.add('alert');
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

    // SPARC 1-sigma shaded band
    const yPred = (lv: number) => btfr.btfr_slope * lv + btfr.btfr_intercept;
    const sig = btfr.btfr_scatter_dex;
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

    // SPARC best-fit line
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

    // 40 SPARC reference galaxy points
    ctx.fillStyle = isLight ? 'rgba(60, 74, 102, 0.52)' : 'rgba(176, 196, 232, 0.56)';
    for (const pt of btfr.sparc_points) {
      if (pt.v_flat_kms <= 1) continue;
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
      const gyExp = yOf(btfr.expected_log_mbar);
      ctx.strokeStyle = 'rgba(245, 194, 72, 0.75)';
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      ctx.moveTo(gx, gy);
      ctx.lineTo(gx, gyExp);
      ctx.stroke();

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
    drawMathText(ctx, `SPARC (N=40)  σ=${btfr.btfr_scatter_dex.toFixed(2)} dex`, padL + 12, padT + 14, {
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
    this._focusTrap?.destroy();
    this._focusTrap = null;
    window.removeEventListener('keydown', this.onWindowKeyDown);
    this.detachCanvas?.();
    this.inspector.destroy();
    this.syncAbort?.abort();
    this.hiAbort?.abort();
    if (this.hiDebounceTimer !== null) {
      window.clearTimeout(this.hiDebounceTimer);
    }
    this.ro?.disconnect();
    this.unsubStore?.();
  }
}
