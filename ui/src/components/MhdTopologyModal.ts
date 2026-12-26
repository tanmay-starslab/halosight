import '../styles/mhd-topology-modal.css';
import { triggerBlobDownload } from '../lib/exportUtils';
import { API_BASE } from '../api/client';
import { setLabRefusal } from '../lib/labRefusal';
import { readApiErrorMessage } from '../api/coreClient';
import { store } from '../state/store';
import { uisfx } from '../utils/uisfx';
import { drawMathText, formatMathHtml, measureMathText } from '../utils/mathFormat';
import { iconSvg } from './IconSprite';

import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { bindBackdropClickGuard } from '../lib/modalOverlayGuard';
import { lockGlobalCursor, setElementCursor } from '../lib/cursorState';
import { renderSkeletonCardStack } from '../lib/skeletonMarkup';
import { sampleRgb, type RgbStop } from '../utils/colorScale';
import { UI_SANS, UI_MONO } from '../utils/typography';
export type MhdSourceId = 'demo_turbulent_dynamo' | 'demo_icm_cluster' | 'demo_burn_slab' | 'active';
export type MhdSliceAxis = 'z' | 'y' | 'x';
export type MhdOverlayId = 'b_mag' | 'plasma_beta' | 'alfven_mach' | 'current_density';
export type MhdRmBandId = 'vla_ls' | 'meerkat_l' | 'lofar_hba' | 'ska_mid';
export type MhdPanel4Mode = 'radial' | 'streamlines3d';

interface LicSlicePayload {
  size: number;
  axis: MhdSliceAxis;
  axis_label: string;
  half_extent_kpc: number;
  kernel_length: number;
  lic_texture: number[];
  b_mag_ug: number[];
  plasma_beta: number[];
  alfven_mach: number[];
  current_density: number[];
  rm_map_rad_m2: number[];
  bu_ug: number[];
  bv_ug: number[];
  b_max_ug: number;
  b_rms_ug: number;
  beta_median: number;
  ma_median: number;
  rm_max_abs_rad_m2: number;
}

interface StreamlineVertex {
  x_kpc: number;
  y_kpc: number;
  z_kpc: number;
  b_mag_ug: number;
  plasma_beta: number;
  alfven_mach: number;
  curvature_kpc_inv: number;
}

interface MagneticStreamline {
  id: number;
  vertices: StreamlineVertex[];
  mean_b_ug: number;
  mean_curvature_kpc_inv: number;
  length_kpc: number;
}

interface StreamlinesPayload {
  streamlines: MagneticStreamline[];
  mean_curvature_kpc_inv: number;
  mean_helicity: number;
  rms_current_density: number;
  half_extent_kpc: number;
}

interface TurbulenceBin {
  k_kpc_inv: number;
  k_index: number;
  e_k: number;
  e_k_sol: number;
  e_k_comp: number;
  e_b: number;
  kolmogorov_ref: number;
  burgers_ref: number;
  mode_count: number;
}

interface RadialMhdBin {
  r_kpc: number;
  b_rms_ug: number;
  u_b_erg_cm3: number;
  u_th_erg_cm3: number;
  u_k_erg_cm3: number;
  plasma_beta: number;
  alfven_mach: number;
  eb_ek_ratio: number;
}

interface TurbulencePayload {
  grid_n: number;
  box_size_kpc: number;
  bins: TurbulenceBin[];
  radial_profile: RadialMhdBin[];
  solenoidal_fraction: number;
  compressive_fraction: number;
  total_eb_real: number;
  total_eb_spectral: number;
  eb_ek_ratio: number;
  slope_ek: number;
  slope_eb: number;
  b_rms_ug: number;
  mean_beta: number;
  mean_alfven_mach: number;
  mean_sonic_mach: number;
}

interface RmCleanComponent {
  phi_rad_m2: number;
  amp: number;
  real: number;
  imag: number;
  chi0_deg: number;
}

interface RmSynthesisPayload {
  band: MhdRmBandId;
  band_label: string;
  n_channels: number;
  sightline_nx: number;
  sightline_ny: number;
  sightline_x_kpc: number;
  sightline_y_kpc: number;
  lambda0_sq_m2: number;
  delta_lambda_sq_m2: number;
  delta_phi_theory_rad_m2: number;
  rmsf_fwhm_rad_m2: number;
  max_scale_rad_m2: number;
  max_faraday_depth_rad_m2: number;
  phi_rad_m2: number[];
  dirty_amp: number[];
  clean_amp: number[];
  rmsf_amp: number[];
  clean_components: RmCleanComponent[];
  phi_peak_rad_m2: number;
  peak_amp: number;
  chi0_deg: number;
  faraday_width_rad_m2: number;
  complexity: 'faraday_thin' | 'faraday_thick_burn_slab' | 'multi_component_screen';
  complexity_label: string;
  los_scalar_rm_rad_m2: number;
}

interface MhdAnalyzeResponse {
  source: string;
  snapshot_name: string;
  num_cells: number;
  has_bfield: boolean;
  lic: LicSlicePayload;
  streamlines: StreamlinesPayload;
  turbulence: TurbulencePayload;
  rm_synthesis: RmSynthesisPayload;
  elapsed_ms: number;
  csv: string;
  apj_latex: string;
}

export interface MhdTopologyModalOptions {
  onNotify?: (message: string, sub?: string) => void;
  onClose?: () => void;
}


const CMAP_INFERNO: readonly RgbStop[] = [
  [12, 8, 34],
  [54, 16, 102],
  [118, 28, 122],
  [180, 52, 92],
  [226, 94, 52],
  [248, 152, 24],
  [252, 212, 68],
  [254, 252, 186],
];

const CMAP_VIRIDIS: readonly RgbStop[] = [
  [20, 14, 58],
  [54, 72, 140],
  [33, 134, 144],
  [58, 184, 118],
  [154, 216, 72],
  [252, 232, 54],
];

const CMAP_CIVIDIS: readonly RgbStop[] = [
  [10, 34, 82],
  [48, 76, 114],
  [106, 118, 126],
  [172, 164, 108],
  [234, 206, 76],
  [254, 238, 92],
];

const CMAP_MAGMA: readonly RgbStop[] = [
  [10, 8, 26],
  [52, 18, 98],
  [122, 36, 126],
  [192, 62, 112],
  [240, 112, 92],
  [252, 180, 122],
  [254, 244, 194],
];

function getThemeColors() {
  const isLight = document.documentElement.getAttribute('data-theme') === 'light';
  return isLight
    ? {
        isLight: true,
        bg: '#fbfbf8',
        plotBg: '#f4f4ee',
        grid: 'rgba(20, 26, 36, 0.10)',
        axis: 'rgba(20, 26, 36, 0.42)',
        text: '#141a24',
        textMuted: '#4b5563',
        gold: '#b45309',
        goldFill: 'rgba(180, 83, 9, 0.16)',
        cyan: '#0369a1',
        cyanFill: 'rgba(3, 105, 161, 0.14)',
        emerald: '#047857',
        violet: '#6d28d9',
        rose: '#be123c',
        slate: '#64748b',
        crosshair: '#b45309',
      }
    : {
        isLight: false,
        bg: '#0c1018',
        plotBg: '#090d14',
        grid: 'rgba(226, 232, 240, 0.09)',
        axis: 'rgba(226, 232, 240, 0.34)',
        text: '#eef2f8',
        textMuted: '#94a3b8',
        gold: '#f5b942',
        goldFill: 'rgba(245, 185, 66, 0.18)',
        cyan: '#38bdf8',
        cyanFill: 'rgba(56, 189, 248, 0.15)',
        emerald: '#34d399',
        violet: '#a78bfa',
        rose: '#fb7185',
        slate: '#94a3b8',
        crosshair: '#fbbf24',
      };
}

const VALID_MHD_SOURCES: ReadonlySet<string> = new Set<MhdSourceId>([
  'demo_turbulent_dynamo',
  'demo_icm_cluster',
  'demo_burn_slab',
  'active',
]);
const VALID_MHD_AXES: ReadonlySet<string> = new Set<MhdSliceAxis>(['z', 'y', 'x']);
const VALID_MHD_OVERLAYS: ReadonlySet<string> = new Set<MhdOverlayId>([
  'b_mag',
  'plasma_beta',
  'alfven_mach',
  'current_density',
]);
const VALID_MHD_RM_BANDS: ReadonlySet<string> = new Set<MhdRmBandId>([
  'vla_ls',
  'meerkat_l',
  'lofar_hba',
  'ska_mid',
]);
const VALID_MHD_PANEL4_MODES: ReadonlySet<string> = new Set<MhdPanel4Mode>([
  'radial',
  'streamlines3d',
]);

function formatSci(val: number): string {
  if (!Number.isFinite(val)) return 'N/A';
  const a = Math.abs(val);
  if (a === 0) return '0';
  if (a >= 1e-2 && a < 1e3) return val.toFixed(a >= 100 ? 0 : a >= 10 ? 1 : 2);
  const exp = Math.floor(Math.log10(a));
  const mant = val / Math.pow(10, exp);
  return `${mant.toFixed(1)}e${exp}`;
}

function fmtFinite(val: unknown, digits: number, fallback = 'N/A'): string {
  return typeof val === 'number' && Number.isFinite(val) ? val.toFixed(digits) : fallback;
}

function clampFinite(val: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(val)) return fallback;
  return Math.max(min, Math.min(max, val));
}

function maxFinite(arrays: readonly (readonly number[] | undefined)[], floor: number): number {
  let maxVal = floor;
  for (const arr of arrays) {
    if (!Array.isArray(arr)) continue;
    for (let i = 0; i < arr.length; i += 1) {
      const v = arr[i];
      if (Number.isFinite(v) && v > maxVal) maxVal = v;
    }
  }
  return maxVal;
}

export class MhdTopologyModal {
  private _focusTrap: ModalFocusTrap | null = null;
  readonly el: HTMLElement;
  private readonly opts: MhdTopologyModalOptions;

  private openState = false;
  private source: MhdSourceId = 'demo_turbulent_dynamo';
  private axis: MhdSliceAxis = 'z';
  private overlay: MhdOverlayId = 'b_mag';
  private rmBand: MhdRmBandId = 'vla_ls';
  private panel4Mode: MhdPanel4Mode = 'radial';
  private showLicLines = true;
  private gridSize = 32;

  private sightlineNx = 0.56;
  private sightlineNy = 0.54;
  private hoverNorm: { nx: number; ny: number } | null = null;

  private orbitYaw = 0.62;
  private orbitPitch = 0.42;
  private isDragging3d = false;
  private activePointerId: number | null = null;
  private lastDragX = 0;
  private lastDragY = 0;

  private data: MhdAnalyzeResponse | null = null;
  private rmData: RmSynthesisPayload | null = null;
  private licOffscreen: HTMLCanvasElement | null = null;
  private licCacheKey = '';
  private licBounds: { lo: number; hi: number; unit: string; logScale: boolean } = {
    lo: 0,
    hi: 10,
    unit: 'µG',
    logScale: false,
  };
  private licRect = { x: 46, y: 16, size: 220 };

  private reqSeq = 0;
  private rmSeq = 0;
  private abortCtrl: AbortController | null = null;
  private rmAbortCtrl: AbortController | null = null;
  private needsRefresh = false;
  private needsRmRefresh = false;
  private rafId: number | null = null;
  private unbindBackdropClick: (() => void) | null = null;

  private statusEl!: HTMLElement;
  private kpiEl!: HTMLElement;
  private licCanvasEl!: HTMLCanvasElement;
  private licReadoutEl!: HTMLElement;
  private rmCanvasEl!: HTMLCanvasElement;
  private rmBadgeEl!: HTMLElement;
  private turbCanvasEl!: HTMLCanvasElement;
  private turbMetaEl!: HTMLElement;
  private radialCanvasEl!: HTMLCanvasElement;
  private radialTitleEl!: HTMLElement;
  private csvBtnEl!: HTMLButtonElement;
  private latexBtnEl!: HTMLButtonElement;

  private ro: ResizeObserver | null = null;
  private themeMo: MutationObserver | null = null;
  private unsubStore: (() => void) | null = null;

  constructor(opts: MhdTopologyModalOptions = {}) {
    this.opts = opts;
    this.el = document.createElement('div');
    this.el.id = 'mhd-topology-modal';
    this.el.className = 'modal-backdrop mhd-backdrop';
    this.el.setAttribute('data-mhd-topology-modal', '');
    this.el.setAttribute('aria-hidden', 'true');

    this.render();
    this.bindEvents();

    this.unsubStore = store.subscribe((_state, changed) => {
      if (!this.openState) return;
      if (changed.has('theme') || changed.has('colorblindSafe')) {
        this.licCacheKey = '';
        this.redrawAll();
      }
    });

    if (typeof MutationObserver !== 'undefined') {
      this.themeMo = new MutationObserver(() => {
        if (!this.openState) return;
        this.licCacheKey = '';
        this.redrawAll();
      });
      this.themeMo.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ['data-theme'],
      });
    }
  }

  private render(): void {
    this.el.innerHTML = `
      <div class="mhd-card" role="dialog" aria-modal="true" aria-labelledby="mhd-modal-title" tabindex="-1">
        <div class="mhd-header">
          <div class="mhd-header-left">
            <span class="mhd-header-icon">${iconSvg('mhd-field', 17)}</span>
            <div class="mhd-title-block">
              <h2 id="mhd-modal-title" class="mhd-title">3D MHD Topology, LIC &amp; Faraday RM Synthesis</h2>
              <span class="mhd-status" data-mhd-status role="status" aria-live="polite">Ready</span>
            </div>
          </div>
          <div class="mhd-header-controls">
            <select class="mhd-select" data-mhd-source data-cursor="pointer" aria-label="MHD simulation source">
              <option value="demo_turbulent_dynamo" selected>Demo Dynamo Disk</option>
              <option value="demo_icm_cluster">Demo ICM Cluster</option>
              <option value="demo_burn_slab">Demo Burn Slab</option>
              <option value="active">Active Snapshot</option>
            </select>
            <select class="mhd-select" data-mhd-band data-cursor="pointer" aria-label="Radio polarimetry band">
              <option value="vla_ls" selected>VLA L+S (1.0-4.0 GHz)</option>
              <option value="meerkat_l">MeerKAT L (0.86-1.71 GHz)</option>
              <option value="lofar_hba">LOFAR HBA (120-168 MHz)</option>
              <option value="ska_mid">SKA-Mid (0.35-1.76 GHz)</option>
            </select>
            <div class="mhd-seg-group" role="group" aria-label="LIC slice plane">
              <button type="button" class="mhd-seg-btn active" data-mhd-axis="z" data-cursor="pointer" aria-pressed="true">XY</button>
              <button type="button" class="mhd-seg-btn" data-mhd-axis="y" data-cursor="pointer" aria-pressed="false">XZ</button>
              <button type="button" class="mhd-seg-btn" data-mhd-axis="x" data-cursor="pointer" aria-pressed="false">YZ</button>
            </div>
            <button type="button" class="mhd-action-btn" data-mhd-csv data-cursor="pointer" data-tooltip="Export turbulence spectra, radial profile, and RM synthesis CSV">CSV</button>
            <button type="button" class="mhd-action-btn mhd-action-secondary" data-mhd-latex data-cursor="pointer" data-tooltip="Copy ApJ deluxetable LaTeX summary">ApJ LaTeX</button>
            <button type="button" class="modal-close" data-mhd-close data-cursor="pointer" aria-label="Close MHD studio">${iconSvg('close', 14)}</button>
          </div>
        </div>

        <div class="mhd-kpi-strip" data-mhd-kpis><div style="grid-column:1/-1;">${renderSkeletonCardStack({ label: 'Computing 3D MHD topology metrics', cards: [{ titleWidth: 46, lineWidths: [72], compact: true }, { titleWidth: 52, lineWidths: [68], compact: true }] })}</div></div>

        <div class="mhd-grid">
          <section class="mhd-panel">
            <div class="mhd-panel-head">
              <div class="mhd-panel-title-row">
                <span class="mhd-panel-title">${formatMathHtml('B-Field LIC Drapery Map')}</span>
                <div class="mhd-seg-group mhd-seg-compact" role="group" aria-label="LIC scalar overlay">
                  <button type="button" class="mhd-seg-btn active" data-mhd-overlay="b_mag" data-cursor="pointer" aria-pressed="true">${formatMathHtml('|B|')}</button>
                  <button type="button" class="mhd-seg-btn" data-mhd-overlay="plasma_beta" data-cursor="pointer" aria-pressed="false">${formatMathHtml('β')}</button>
                  <button type="button" class="mhd-seg-btn" data-mhd-overlay="alfven_mach" data-cursor="pointer" aria-pressed="false">${formatMathHtml('$M_A$')}</button>
                  <button type="button" class="mhd-seg-btn" data-mhd-overlay="current_density" data-cursor="pointer" aria-pressed="false">${formatMathHtml('$|J|$')}</button>
                </div>
                <button type="button" class="mhd-toggle-btn active" data-mhd-lines-toggle data-cursor="pointer" aria-pressed="true" data-tooltip="Toggle projected 3D RK4 magnetic field lines">RK4 Lines</button>
              </div>
              <span class="mhd-panel-readout" data-mhd-lic-readout>Click map to probe sightline RM</span>
            </div>
            <div class="mhd-canvas-wrap">
              <canvas role="img" class="mhd-canvas mhd-lic-canvas" data-mhd-lic-canvas data-cursor="crosshair" aria-label="2D magnetic field LIC drapery map with clickable Faraday RM sightline"></canvas>
              <div data-mhd-skeleton="lic" style="position:absolute;inset:12px;display:flex;align-items:center;pointer-events:none;">${renderSkeletonCardStack({ label: 'Computing 2D LIC magnetic drapery map', cards: [{ titleWidth: 48, lineWidths: [82, 68], compact: true }] })}</div>
            </div>
          </section>

          <section class="mhd-panel">
            <div class="mhd-panel-head">
              <div class="mhd-panel-title-row">
                <span class="mhd-panel-title">${formatMathHtml('Faraday Depth Spectrum $|F(\\phi)|$, RM-CLEAN & RMTF')}</span>
              </div>
              <span class="mhd-badge" data-mhd-rm-badge aria-live="polite">Faraday-Thin</span>
            </div>
            <div class="mhd-canvas-wrap">
              <canvas role="img" class="mhd-canvas" data-mhd-rm-canvas data-cursor="crosshair" aria-label="Faraday depth spectrum, RM-CLEAN components, and RMTF plot"></canvas>
              <div data-mhd-skeleton="rm" style="position:absolute;inset:12px;display:flex;align-items:center;pointer-events:none;">${renderSkeletonCardStack({ label: 'Computing Faraday depth spectrum', cards: [{ titleWidth: 52, lineWidths: [80, 62], compact: true }] })}</div>
            </div>
          </section>

          <section class="mhd-panel">
            <div class="mhd-panel-head">
              <div class="mhd-panel-title-row">
                <span class="mhd-panel-title">${formatMathHtml('MHD Turbulence Power Spectra $E_K(k)$ vs. $E_B(k)$')}</span>
              </div>
              <span class="mhd-panel-readout" data-mhd-turb-meta>${formatMathHtml('Kolmogorov $k^{-5/3}$, Burgers $k^{-2}$')}</span>
            </div>
            <div class="mhd-canvas-wrap">
              <canvas role="img" class="mhd-canvas" data-mhd-turb-canvas data-cursor="crosshair" aria-label="MHD kinetic and magnetic turbulence power spectra plot"></canvas>
              <div data-mhd-skeleton="turb" style="position:absolute;inset:12px;display:flex;align-items:center;pointer-events:none;">${renderSkeletonCardStack({ label: 'Computing 3D FFT MHD power spectra', cards: [{ titleWidth: 50, lineWidths: [84, 66], compact: true }] })}</div>
            </div>
          </section>

          <section class="mhd-panel">
            <div class="mhd-panel-head">
              <div class="mhd-panel-title-row">
                <span class="mhd-panel-title" data-mhd-radial-title>${formatMathHtml('Radial Magnetic Energy & Plasma-$\\beta$ Profile')}</span>
              </div>
              <div class="mhd-seg-group mhd-seg-compact" role="group" aria-label="Panel 4 mode">
                <button type="button" class="mhd-seg-btn active" data-mhd-p4="radial" data-cursor="pointer" aria-pressed="true">${formatMathHtml('Radial $u_B$ & $\\beta$')}</button>
                <button type="button" class="mhd-seg-btn" data-mhd-p4="streamlines3d" data-cursor="pointer" aria-pressed="false">3D RK4 Lines</button>
              </div>
            </div>
            <div class="mhd-canvas-wrap">
              <canvas role="img" class="mhd-canvas" data-mhd-radial-canvas data-cursor="crosshair" aria-label="Radial magnetic energy density and plasma beta profile"></canvas>
              <div data-mhd-skeleton="radial" style="position:absolute;inset:12px;display:flex;align-items:center;pointer-events:none;">${renderSkeletonCardStack({ label: 'Computing radial magnetic energy profile', cards: [{ titleWidth: 46, lineWidths: [78, 64], compact: true }] })}</div>
            </div>
          </section>
        </div>
      </div>
    `;

    this.statusEl = this.el.querySelector('[data-mhd-status]')!;
    this.kpiEl = this.el.querySelector('[data-mhd-kpis]')!;
    this.licCanvasEl = this.el.querySelector('[data-mhd-lic-canvas]')!;
    this.licReadoutEl = this.el.querySelector('[data-mhd-lic-readout]')!;
    this.rmCanvasEl = this.el.querySelector('[data-mhd-rm-canvas]')!;
    this.rmBadgeEl = this.el.querySelector('[data-mhd-rm-badge]')!;
    this.turbCanvasEl = this.el.querySelector('[data-mhd-turb-canvas]')!;
    this.turbMetaEl = this.el.querySelector('[data-mhd-turb-meta]')!;
    this.radialCanvasEl = this.el.querySelector('[data-mhd-radial-canvas]')!;
    this.radialTitleEl = this.el.querySelector('[data-mhd-radial-title]')!;
    this.csvBtnEl = this.el.querySelector('[data-mhd-csv]')!;
    this.latexBtnEl = this.el.querySelector('[data-mhd-latex]')!;
  }

  private bindEvents(): void {
    this.unbindBackdropClick = bindBackdropClickGuard(this.el, () => this.close());

    this.el.querySelector('[data-mhd-close]')?.addEventListener('click', () => this.close());

    const srcSelect = this.el.querySelector<HTMLSelectElement>('[data-mhd-source]');
    srcSelect?.addEventListener('change', () => {
      if (!VALID_MHD_SOURCES.has(srcSelect.value)) return;
      this.source = srcSelect.value as MhdSourceId;
      uisfx.play('click');
      void this.fetchAll();
    });

    const bandSelect = this.el.querySelector<HTMLSelectElement>('[data-mhd-band]');
    bandSelect?.addEventListener('change', () => {
      if (!VALID_MHD_RM_BANDS.has(bandSelect.value)) return;
      this.rmBand = bandSelect.value as MhdRmBandId;
      uisfx.play('click');
      void this.fetchRmOnly();
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-mhd-axis]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const raw = btn.dataset.mhdAxis ?? '';
        if (!VALID_MHD_AXES.has(raw)) return;
        const ax = raw as MhdSliceAxis;
        if (ax === this.axis) return;
        this.axis = ax;
        this.el.querySelectorAll('[data-mhd-axis]').forEach((b) => {
          const active = b === btn;
          b.classList.toggle('active', active);
          b.setAttribute('aria-pressed', String(active));
        });
        uisfx.play('click');
        void this.fetchAll();
      });
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-mhd-overlay]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const raw = btn.dataset.mhdOverlay ?? '';
        if (!VALID_MHD_OVERLAYS.has(raw)) return;
        const ov = raw as MhdOverlayId;
        if (ov === this.overlay) return;
        this.overlay = ov;
        this.el.querySelectorAll('[data-mhd-overlay]').forEach((b) => {
          const active = b === btn;
          b.classList.toggle('active', active);
          b.setAttribute('aria-pressed', String(active));
        });
        this.licCacheKey = '';
        uisfx.play('click');
        this.drawLicPanel();
      });
    });

    const linesBtn = this.el.querySelector<HTMLButtonElement>('[data-mhd-lines-toggle]');
    linesBtn?.addEventListener('click', () => {
      this.showLicLines = !this.showLicLines;
      linesBtn.classList.toggle('active', this.showLicLines);
      linesBtn.setAttribute('aria-pressed', String(this.showLicLines));
      uisfx.play('click');
      this.drawLicPanel();
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-mhd-p4]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const raw = btn.dataset.mhdP4 ?? '';
        if (!VALID_MHD_PANEL4_MODES.has(raw)) return;
        const mode = raw as MhdPanel4Mode;
        if (mode === this.panel4Mode) return;
        this.panel4Mode = mode;
        this.el.querySelectorAll('[data-mhd-p4]').forEach((b) => {
          const active = b === btn;
          b.classList.toggle('active', active);
          b.setAttribute('aria-pressed', String(active));
        });
        this.syncPanel4Presentation();
        uisfx.play('click');
        this.drawPanel4();
      });
    });

    this.csvBtnEl.addEventListener('click', () => this.downloadCsv());
    this.latexBtnEl.addEventListener('click', () => void this.copyApjLatex());

    // Click & hover interaction on LIC drapery map to probe sightline Faraday RM Synthesis.
    const mapNormFromEvent = (ev: MouseEvent): { nx: number; ny: number } | null => {
      if (!this.licCanvasEl || !Number.isFinite(ev.clientX) || !Number.isFinite(ev.clientY)) return null;
      const rect = this.licCanvasEl.getBoundingClientRect();
      if (!Number.isFinite(rect.width) || !Number.isFinite(rect.height) || rect.width <= 0 || rect.height <= 0) {
        return null;
      }
      const x = ev.clientX - rect.left;
      const y = ev.clientY - rect.top;
      const { x: ox, y: oy, size } = this.licRect;
      if (!Number.isFinite(size) || size <= 0 || x < ox || y < oy || x > ox + size || y > oy + size) return null;
      return {
        nx: clampFinite((x - ox) / size, 0.02, 0.98, 0.5),
        ny: clampFinite(1.0 - (y - oy) / size, 0.02, 0.98, 0.5),
      };
    };

    this.licCanvasEl.addEventListener('mousemove', (ev) => {
      const norm = mapNormFromEvent(ev);
      this.hoverNorm = norm;
      this.updateLicReadout();
      this.drawLicPanel();
    });

    this.licCanvasEl.addEventListener('mouseleave', () => {
      this.hoverNorm = null;
      this.updateLicReadout();
      this.drawLicPanel();
    });

    this.licCanvasEl.addEventListener('click', (ev) => {
      const norm = mapNormFromEvent(ev);
      if (!norm) return;
      this.sightlineNx = norm.nx;
      this.sightlineNy = norm.ny;
      uisfx.play('select');
      this.updateLicReadout();
      this.drawLicPanel();
      void this.fetchRmOnly();
    });

    // Interactive orbit drag for 3D RK4 Streamlines view in Panel 4.
    this.radialCanvasEl.addEventListener('pointerdown', (ev) => {
      if (this.panel4Mode !== 'streamlines3d') return;
      if (typeof ev.button === 'number' && ev.button !== 0) return;
      if (!Number.isFinite(ev.clientX) || !Number.isFinite(ev.clientY)) return;
      this.isDragging3d = true;
      this.activePointerId = typeof ev.pointerId === 'number' ? ev.pointerId : null;
      this.lastDragX = ev.clientX;
      this.lastDragY = ev.clientY;
      setElementCursor(this.radialCanvasEl, 'grabbing');
      lockGlobalCursor('grabbing');
      if (typeof ev.pointerId === 'number' && typeof this.radialCanvasEl.setPointerCapture === 'function') {
        try {
          this.radialCanvasEl.setPointerCapture(ev.pointerId);
        } catch {
          // ignore synthetic pointer events without active capture target
        }
      }
    });
    this.radialCanvasEl.addEventListener('pointermove', (ev) => {
      if (!this.isDragging3d || this.panel4Mode !== 'streamlines3d') return;
      if (this.activePointerId !== null && typeof ev.pointerId === 'number' && ev.pointerId !== this.activePointerId) {
        return;
      }
      if (!Number.isFinite(ev.clientX) || !Number.isFinite(ev.clientY)) return;
      const dx = ev.clientX - this.lastDragX;
      const dy = ev.clientY - this.lastDragY;
      this.lastDragX = ev.clientX;
      this.lastDragY = ev.clientY;
      this.orbitYaw = Number.isFinite(this.orbitYaw + dx * 0.01) ? this.orbitYaw + dx * 0.01 : 0.62;
      this.orbitPitch = clampFinite(this.orbitPitch + dy * 0.01, -1.25, 1.25, 0.42);
      this.drawPanel4();
    });
    const endDrag = () => this.releaseOrbitDrag();
    this.radialCanvasEl.addEventListener('pointerup', endDrag);
    this.radialCanvasEl.addEventListener('pointercancel', endDrag);
    this.radialCanvasEl.addEventListener('lostpointercapture', endDrag);

    if (typeof ResizeObserver !== 'undefined') {
      this.ro = new ResizeObserver(() => {
        if (this.openState) this.redrawAll();
      });
    }
  }

  private syncPanel4Presentation(): void {
    const is3d = this.panel4Mode === 'streamlines3d';
    if (this.radialTitleEl) {
      this.radialTitleEl.innerHTML = is3d
        ? formatMathHtml('3D RK4 Magnetic Streamlines & Curvature $\\kappa_B$')
        : formatMathHtml('Radial Magnetic Energy & Plasma-$\\beta$ Profile');
    }
    if (this.radialCanvasEl) {
      this.radialCanvasEl.setAttribute(
        'aria-label',
        is3d
          ? '3D RK4 magnetic field streamlines and curvature plot'
          : 'Radial magnetic energy density and plasma beta profile',
      );
      setElementCursor(this.radialCanvasEl, is3d ? 'grab' : 'crosshair');
    }
  }

  private releaseOrbitDrag(): void {
    const pid = this.activePointerId;
    this.activePointerId = null;
    if (!this.isDragging3d) return;
    this.isDragging3d = false;
    if (
      pid !== null &&
      this.radialCanvasEl &&
      typeof this.radialCanvasEl.hasPointerCapture === 'function' &&
      typeof this.radialCanvasEl.releasePointerCapture === 'function'
    ) {
      try {
        if (this.radialCanvasEl.hasPointerCapture(pid)) {
          this.radialCanvasEl.releasePointerCapture(pid);
        }
      } catch {
        // ignore release failures on detached elements
      }
    }
    lockGlobalCursor(null);
    if (this.radialCanvasEl) {
      setElementCursor(this.radialCanvasEl, this.panel4Mode === 'streamlines3d' ? 'grab' : 'crosshair');
    }
  }

  private cancelScheduledRedraw(): void {
    if (this.rafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.rafId);
    }
    this.rafId = null;
  }

  private scheduleRedraw(): void {
    this.cancelScheduledRedraw();
    if (typeof requestAnimationFrame === 'function') {
      this.rafId = requestAnimationFrame(() => {
        this.rafId = null;
        if (this.openState) this.redrawAll();
      });
    } else {
      if (this.openState) this.redrawAll();
    }
  }

  private cancelPendingRequests(markDirty = false): void {
    const hadMain = this.abortCtrl !== null;
    const hadRm = this.rmAbortCtrl !== null;
    this.reqSeq += 1;
    this.rmSeq += 1;
    this.abortCtrl?.abort();
    this.abortCtrl = null;
    this.rmAbortCtrl?.abort();
    this.rmAbortCtrl = null;
    if (markDirty) {
      if (hadMain) this.needsRefresh = true;
      if (hadRm) this.needsRmRefresh = true;
    }
  }

  isOpen(): boolean {
    return this.openState;
  }

  open(): void {
    this.el.classList.add('open');
    this.el.setAttribute('aria-hidden', 'false');
    const card = this.el.querySelector<HTMLElement>('.mhd-card');
    if (this.ro && card) this.ro.observe(card);
    (this._focusTrap ??= new ModalFocusTrap(this.el, { onEscape: () => this.close() })).activate();
    if (this.openState) return;
    this.openState = true;
    uisfx.play('popover-open');
    card?.focus({ preventScroll: true });

    if (!this.data || this.needsRefresh) {
      this.needsRefresh = false;
      this.needsRmRefresh = false;
      void this.fetchAll();
    } else if (this.needsRmRefresh) {
      this.needsRmRefresh = false;
      this.scheduleRedraw();
      void this.fetchRmOnly();
    } else {
      this.scheduleRedraw();
    }
  }

  /** Apply recorded macro parameters (field, grid_size, compute_rm) and recompute. */
  applyMacroParams(params: {
    field?: string;
    gridSize?: number;
    computeRm?: boolean;
  }): void {
    if (!params || typeof params !== 'object') return;
    if (typeof params.field === 'string' && params.field.trim()) {
      const f = params.field.trim().toLowerCase();
      const mapped: MhdOverlayId =
        f === 'plasma_beta' || f === 'beta'
          ? 'plasma_beta'
          : f === 'alfven_mach' || f === 'mach'
            ? 'alfven_mach'
            : f === 'current_density' || f === 'j'
              ? 'current_density'
              : 'b_mag';
      this.overlay = mapped;
      this.licCacheKey = '';
      this.el.querySelectorAll<HTMLButtonElement>('[data-mhd-overlay]').forEach((b) => {
        const active = b.dataset.mhdOverlay === mapped;
        b.classList.toggle('active', active);
        b.setAttribute('aria-pressed', String(active));
      });
    }
    if (typeof params.gridSize === 'number' && Number.isFinite(params.gridSize) && params.gridSize > 0) {
      this.gridSize = Math.max(16, Math.min(128, Math.round(params.gridSize)));
    }
    if (params.computeRm) {
      this.panel4Mode = 'radial';
      this.el.querySelectorAll<HTMLButtonElement>('[data-mhd-p4]').forEach((b) => {
        const active = b.dataset.mhdP4 === 'radial';
        b.classList.toggle('active', active);
        b.setAttribute('aria-pressed', String(active));
      });
      this.syncPanel4Presentation();
    }
    if (this.openState) {
      void this.fetchAll();
      if (params.computeRm) {
        void this.fetchRmOnly();
      }
    } else {
      this.needsRefresh = true;
      if (params.computeRm) this.needsRmRefresh = true;
    }
  }

  close(opts?: { silent?: boolean }): void {
    this._focusTrap?.deactivate({ restoreFocus: !opts?.silent });
    this.releaseOrbitDrag();
    this.cancelScheduledRedraw();
    this.cancelPendingRequests(true);
    this.ro?.disconnect();
    this.el.classList.remove('open');
    this.el.setAttribute('aria-hidden', 'true');
    if (!this.openState) return;
    this.openState = false;
    if (!opts?.silent) {
      uisfx.play('click');
      this.opts.onClose?.();
    }
  }

  dispose(): void {
    this.openState = false;
    this.releaseOrbitDrag();
    this.cancelScheduledRedraw();
    this.cancelPendingRequests(true);
    this._focusTrap?.destroy();
    this._focusTrap = null;
    this.unbindBackdropClick?.();
    this.unbindBackdropClick = null;
    this.ro?.disconnect();
    this.ro = null;
    this.themeMo?.disconnect();
    this.themeMo = null;
    this.unsubStore?.();
    this.unsubStore = null;
  }

  private setCanvasSkeletonsVisible(visible: boolean): void {
    this.el?.querySelectorAll<HTMLElement>('[data-mhd-skeleton]').forEach((el) => {
      el.hidden = !visible;
      el.style.display = visible ? 'flex' : 'none';
    });
  }

  private async fetchAll(): Promise<void> {
    this.abortCtrl?.abort();
    const ctrl = new AbortController();
    this.abortCtrl = ctrl;
    const seq = ++this.reqSeq;
    this.statusEl.textContent = 'Computing 3D MHD LIC, FFT & RM Synthesis...';
    if (!this.data) {
      this.kpiEl.innerHTML = `<div style="grid-column:1/-1;">${renderSkeletonCardStack({
        label: 'Computing 3D MHD topology metrics',
        cards: [
          { titleWidth: 46, lineWidths: [72], compact: true },
          { titleWidth: 52, lineWidths: [68], compact: true },
        ],
      })}</div>`;
      this.setCanvasSkeletonsVisible(true);
    }

    try {
      const resp = await fetch(`${API_BASE}/api/mhd/analyze`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: ctrl.signal,
        body: JSON.stringify({
          source: this.source,
          axis: this.axis,
          lic_size: 128,
          lic_kernel_len: 14,
          grid_n: this.gridSize,
          num_streamlines: 28,
          rm_band: this.rmBand,
          sightline_nx: clampFinite(this.sightlineNx, 0.02, 0.98, 0.56),
          sightline_ny: clampFinite(this.sightlineNy, 0.02, 0.98, 0.54),
        }),
      });
      if (!resp.ok) throw new Error(await readApiErrorMessage(resp));
      const json = (await resp.json()) as MhdAnalyzeResponse;
      if (seq !== this.reqSeq || ctrl.signal.aborted) return;
      if (!json || typeof json !== 'object') {
        throw new Error('Malformed MHD response');
      }
      this.data = json;
      this.rmData = json.rm_synthesis ?? null;
      setLabRefusal(this.el, '.mhd-kpi-strip, .mhd-grid', null);
      this.licCacheKey = '';
      this.setCanvasSkeletonsVisible(false);
      const gridN =
        json.turbulence && Number.isFinite(json.turbulence.grid_n) ? json.turbulence.grid_n : this.gridSize;
      const elapsed = fmtFinite(json.elapsed_ms, 0, '0');
      const snapName = typeof json.snapshot_name === 'string' && json.snapshot_name ? json.snapshot_name : this.source;
      if (this.statusEl) {
        this.statusEl.textContent = `${snapName}, ${gridN}³ MHD grid, ${elapsed} ms`;
      }
      this.renderKpis();
      this.updateLicReadout();
      this.scheduleRedraw();
    } catch (err) {
      if (ctrl.signal.aborted || seq !== this.reqSeq) return;
      if (err instanceof Error && err.name === 'AbortError') return;
      this.setCanvasSkeletonsVisible(false);
      if (!this.data && this.kpiEl) {
        this.kpiEl.innerHTML = '';
      }
      const msg = err instanceof Error ? err.message : String(err || 'Unknown error');
      if (this.statusEl) {
        this.statusEl.textContent = `Analysis failed: ${msg}`;
      }
      this.data = null;
      this.rmData = null;
      setLabRefusal(this.el, '.mhd-kpi-strip, .mhd-grid', msg);
    } finally {
      if (this.abortCtrl === ctrl) this.abortCtrl = null;
    }
  }

  private async fetchRmOnly(): Promise<void> {
    this.rmAbortCtrl?.abort();
    const ctrl = new AbortController();
    this.rmAbortCtrl = ctrl;
    const seq = ++this.rmSeq;
    if (this.rmBadgeEl) {
      this.rmBadgeEl.textContent = 'Synthesizing...';
    }

    try {
      const resp = await fetch(`${API_BASE}/api/mhd/rm-synthesis`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: ctrl.signal,
        body: JSON.stringify({
          source: this.source,
          axis: this.axis,
          rm_band: this.rmBand,
          grid_n: this.gridSize,
          sightline_nx: clampFinite(this.sightlineNx, 0.02, 0.98, 0.56),
          sightline_ny: clampFinite(this.sightlineNy, 0.02, 0.98, 0.54),
        }),
      });
      if (!resp.ok) throw new Error(await readApiErrorMessage(resp));
      const json = (await resp.json()) as RmSynthesisPayload & { source: string };
      if (seq !== this.rmSeq || ctrl.signal.aborted) return;
      if (!json || typeof json !== 'object') {
        throw new Error('Malformed RM response');
      }
      this.rmData = json;
      if (this.data) {
        this.data.rm_synthesis = json;
      }
      this.renderKpis();
      this.drawRmPanel();
    } catch (err) {
      if (ctrl.signal.aborted || seq !== this.rmSeq) return;
      if (err instanceof Error && err.name === 'AbortError') return;
      if (this.rmBadgeEl) {
        this.rmBadgeEl.textContent = 'RM error';
        this.rmBadgeEl.dataset.complexity = '';
      }
    } finally {
      if (this.rmAbortCtrl === ctrl) this.rmAbortCtrl = null;
    }
  }

  private renderKpis(): void {
    const d = this.data;
    const rm = this.rmData ?? d?.rm_synthesis;
    if (!d || !rm || !d.turbulence || !d.lic) {
      if (this.kpiEl) this.kpiEl.innerHTML = '';
      return;
    }
    const t = d.turbulence;
    const meanBeta = Number.isFinite(t.mean_beta) ? t.mean_beta : NaN;
    const betaRegime = !Number.isFinite(meanBeta)
      ? 'Unknown Beta'
      : meanBeta < 1.0
        ? 'Magnetic-Dominated'
        : meanBeta < 15.0
          ? 'Trans-Beta ISM/CGM'
          : 'High-Beta ICM';
    const phiVal = Number.isFinite(rm.phi_peak_rad_m2) ? rm.phi_peak_rad_m2 : NaN;
    const phiSign = Number.isFinite(phiVal) && phiVal >= 0 ? '+' : '';
    const chiVal = Number.isFinite(rm.chi0_deg) ? rm.chi0_deg : NaN;
    const chiSign = Number.isFinite(chiVal) && chiVal >= 0 ? '+' : '';
    const solPct = Number.isFinite(t.solenoidal_fraction) ? `${(t.solenoidal_fraction * 100).toFixed(1)}%` : 'N/A';
    const compPct = Number.isFinite(t.compressive_fraction) ? `${(t.compressive_fraction * 100).toFixed(1)}%` : 'N/A';

    const cards = [
      {
        label: '$B_{\\rm rms}$',
        value: `${fmtFinite(t.b_rms_ug, 2)} µG`,
        sub: `Peak ${fmtFinite(d.lic.b_max_ug, 1)} µG`,
      },
      {
        label: 'Plasma ⟨β⟩',
        value: Number.isFinite(meanBeta) ? (meanBeta >= 100 ? meanBeta.toFixed(0) : meanBeta.toFixed(2)) : 'N/A',
        sub: betaRegime,
      },
      {
        label: 'Alfvén $M_A$',
        value: fmtFinite(t.mean_alfven_mach, 2),
        sub: `Sonic $M_s = ${fmtFinite(t.mean_sonic_mach, 2)}$`,
      },
      {
        label: '$\\phi_{\\rm peak}$',
        value: Number.isFinite(phiVal) ? `${phiSign}${phiVal.toFixed(1)} rad m^-2` : 'N/A',
        sub: `$\\chi_0 = ${Number.isFinite(chiVal) ? `${chiSign}${chiVal.toFixed(1)}°` : 'N/A'}$, $\\delta\\phi = ${fmtFinite(rm.rmsf_fwhm_rad_m2, 1)}$`,
      },
      {
        label: '$E_B / E_K$',
        value: fmtFinite(t.eb_ek_ratio, 3),
        sub: `$\\alpha_B = ${fmtFinite(t.slope_eb, 2)}$, $\\alpha_K = ${fmtFinite(t.slope_ek, 2)}$`,
      },
      {
        label: 'Helmholtz $f_{\\rm sol}$',
        value: solPct,
        sub: `Compressive ${compPct}`,
      },
    ];

    if (this.kpiEl) {
      this.kpiEl.innerHTML = cards
        .map(
          (c) => `
          <div class="mhd-kpi-card">
            <span class="mhd-kpi-label">${formatMathHtml(c.label)}</span>
            <span class="mhd-kpi-val">${formatMathHtml(c.value)}</span>
            <span class="mhd-kpi-sub">${formatMathHtml(c.sub)}</span>
          </div>
        `,
        )
        .join('');
    }

    if (this.rmBadgeEl) {
      this.rmBadgeEl.textContent = typeof rm.complexity_label === 'string' && rm.complexity_label ? rm.complexity_label : 'Faraday';
      this.rmBadgeEl.dataset.complexity = typeof rm.complexity === 'string' ? rm.complexity : '';
    }
    if (this.turbMetaEl) {
      this.turbMetaEl.innerHTML = formatMathHtml(
        `$\\alpha_K = ${fmtFinite(t.slope_ek, 2)}$, $\\alpha_B = ${fmtFinite(t.slope_eb, 2)}$, $k^{-5/3}$ & $k^{-2}$`,
      );
    }
  }

  private updateLicReadout(): void {
    const lic = this.data?.lic;
    if (!lic || !this.licReadoutEl) return;
    const n = lic.size;
    if (!Number.isInteger(n) || n <= 0 || !Number.isFinite(lic.half_extent_kpc)) return;
    const pt = this.hoverNorm ?? { nx: this.sightlineNx, ny: this.sightlineNy };
    const nx = clampFinite(pt.nx, 0, 1, 0.5);
    const ny = clampFinite(pt.ny, 0, 1, 0.5);
    const px = Math.min(n - 1, Math.max(0, Math.round(nx * (n - 1))));
    const py = Math.min(n - 1, Math.max(0, Math.round(ny * (n - 1))));
    const idx = py * n + px;
    const xKpc = -lic.half_extent_kpc + nx * 2 * lic.half_extent_kpc;
    const yKpc = -lic.half_extent_kpc + ny * 2 * lic.half_extent_kpc;
    const b = Array.isArray(lic.b_mag_ug) ? lic.b_mag_ug[idx] : NaN;
    const beta = Array.isArray(lic.plasma_beta) ? lic.plasma_beta[idx] : NaN;
    const ma = Array.isArray(lic.alfven_mach) ? lic.alfven_mach[idx] : NaN;
    const rm = Array.isArray(lic.rm_map_rad_m2) ? lic.rm_map_rad_m2[idx] : NaN;
    const prefix = this.hoverNorm ? 'Cursor' : 'Sightline';
    const betaStr = Number.isFinite(beta) ? (beta >= 100 ? beta.toFixed(0) : beta.toFixed(1)) : 'N/A';
    const rmStr = Number.isFinite(rm) ? `${rm >= 0 ? '+' : ''}${rm.toFixed(0)} rad m^-2` : 'N/A';
    this.licReadoutEl.innerHTML = formatMathHtml(
      `${prefix} (${fmtFinite(xKpc, 1)}, ${fmtFinite(yKpc, 1)}) kpc, $|B|=${fmtFinite(b, 1)}$ µG, $\\beta=${betaStr}$, $M_A=${fmtFinite(ma, 2)}$, RM ${rmStr}`,
    );
  }

  private redrawAll(): void {
    this.drawLicPanel();
    this.drawRmPanel();
    this.drawTurbulencePanel();
    this.drawPanel4();
  }

  private sizeCanvas(canvas: HTMLCanvasElement): { ctx: CanvasRenderingContext2D; w: number; h: number } | null {
    if (!canvas) return null;
    const wrap = canvas.parentElement;
    if (!wrap) return null;
    const rect = wrap.getBoundingClientRect();
    const rawW = Number.isFinite(rect.width) ? rect.width : 120;
    const rawH = Number.isFinite(rect.height) ? rect.height : 120;
    const w = Math.max(120, Math.floor(rawW));
    const h = Math.max(120, Math.floor(rawH));
    const rawDpr = typeof window !== 'undefined' ? window.devicePixelRatio : 1;
    const dpr = clampFinite(rawDpr || 1, 1, 2, 1);
    if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
      canvas.width = Math.floor(w * dpr);
      canvas.height = Math.floor(h * dpr);
      canvas.style.width = `${w}px`;
      canvas.style.height = `${h}px`;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { ctx, w, h };
  }

  private buildLicOffscreen(): boolean {
    const lic = this.data?.lic;
    if (!lic || !Number.isInteger(lic.size) || lic.size <= 0 || lic.size > 2048) {
      this.licOffscreen = null;
      return false;
    }
    const key = `${this.source}|${this.axis}|${this.overlay}|${lic.size}`;
    if (this.licCacheKey === key && this.licOffscreen) return true;

    const n = lic.size;
    let arr: number[];
    let cmap: readonly RgbStop[];
    let logScale = false;
    let unit = 'µG';

    if (this.overlay === 'plasma_beta') {
      arr = lic.plasma_beta;
      cmap = CMAP_VIRIDIS;
      logScale = true;
      unit = 'log10 β';
    } else if (this.overlay === 'alfven_mach') {
      arr = lic.alfven_mach;
      cmap = CMAP_CIVIDIS;
      logScale = true;
      unit = 'log10 M_A';
    } else if (this.overlay === 'current_density') {
      arr = lic.current_density;
      cmap = CMAP_MAGMA;
      logScale = true;
      unit = 'log10 |J|';
    } else {
      arr = lic.b_mag_ug;
      cmap = CMAP_INFERNO;
      logScale = false;
      unit = 'µG';
    }

    if (!Array.isArray(arr) || arr.length === 0) {
      this.licOffscreen = null;
      return false;
    }

    const vals = arr.map((v) => {
      if (!Number.isFinite(v)) return NaN;
      return logScale ? Math.log10(Math.max(v, 1e-4)) : Math.max(0, v);
    });
    const sorted = vals.filter(Number.isFinite).sort((a, b) => a - b);
    const lo = sorted.length > 0 ? sorted[Math.floor(sorted.length * 0.03)] : 0;
    const hi = sorted.length > 0 ? sorted[Math.floor(sorted.length * 0.985)] : lo + 1;
    const span = Math.max(hi - lo, 1e-6);
    this.licBounds = { lo, hi, unit, logScale };

    const off = document.createElement('canvas');
    off.width = n;
    off.height = n;
    const octx = off.getContext('2d');
    if (!octx) {
      this.licOffscreen = null;
      return false;
    }
    const img = octx.createImageData(n, n);
    const px = img.data;
    const tex = Array.isArray(lic.lic_texture) ? lic.lic_texture : [];

    for (let y = 0; y < n; y++) {
      // Flip y so +y points upward on screen.
      const srcY = n - 1 - y;
      for (let x = 0; x < n; x++) {
        const sIdx = srcY * n + x;
        const vRaw = vals[sIdx];
        const tVal = Number.isFinite(vRaw) ? clampFinite((vRaw - lo) / span, 0, 1, 0) : 0;
        const [r, g, b] = sampleRgb(cmap, tVal);
        const texRaw = tex[sIdx];
        const licV = Number.isFinite(texRaw) ? clampFinite(texRaw, 0, 1, 0.5) : 0.5;
        // High-contrast LIC filament modulation preserving vivid colormap readability.
        const mod = 0.42 + 0.88 * licV;
        const spec = licV > 0.78 ? (licV - 0.78) * 110 : 0;
        const dIdx = (y * n + x) * 4;
        px[dIdx] = Math.min(255, Math.max(0, Math.round(r * mod + spec)));
        px[dIdx + 1] = Math.min(255, Math.max(0, Math.round(g * mod + spec * 0.92)));
        px[dIdx + 2] = Math.min(255, Math.max(0, Math.round(b * mod + spec * 0.75)));
        px[dIdx + 3] = 255;
      }
    }
    octx.putImageData(img, 0, 0);
    this.licOffscreen = off;
    this.licCacheKey = key;
    return true;
  }

  private drawLicPanel(): void {
    const sized = this.sizeCanvas(this.licCanvasEl);
    if (!sized) return;
    const { ctx, w, h } = sized;
    const th = getThemeColors();

    ctx.fillStyle = th.bg;
    ctx.fillRect(0, 0, w, h);

    if (!this.data?.lic) {
      return;
    }

    if (!this.buildLicOffscreen() || !this.licOffscreen) {
      ctx.fillStyle = th.textMuted;
      ctx.font = `12px ${UI_SANS}`;
      ctx.textAlign = 'center';
      ctx.fillText('No valid 2D LIC slice data available', w / 2, h / 2);
      return;
    }
    const lic = this.data.lic;
    const ext = Number.isFinite(lic.half_extent_kpc) && lic.half_extent_kpc > 0 ? lic.half_extent_kpc : 1;
    const padL = 48;
    const padR = 68;
    const padT = 12;
    const padB = 34;
    const availW = Math.max(80, w - padL - padR);
    const availH = Math.max(80, h - padT - padB);
    const mapSize = Math.floor(Math.min(availW, availH));
    const ox = Math.floor(padL + (availW - mapSize) / 2);
    const oy = Math.floor(padT + (availH - mapSize) / 2);
    this.licRect = { x: ox, y: oy, size: mapSize };

    // Draw LIC image smoothly.
    ctx.save();
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(this.licOffscreen, ox, oy, mapSize, mapSize);

    // Optional projected 3D RK4 magnetic field lines on top of LIC drapery.
    const streamlines = this.data.streamlines?.streamlines;
    if (this.showLicLines && Array.isArray(streamlines) && streamlines.length > 0 && ext > 0) {
      ctx.beginPath();
      ctx.rect(ox, oy, mapSize, mapSize);
      ctx.clip();
      ctx.lineWidth = 1.05;
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.34)';
      for (const line of streamlines.slice(0, 18)) {
        if (!Array.isArray(line.vertices) || line.vertices.length < 3) continue;
        ctx.beginPath();
        let started = false;
        for (let i = 0; i < line.vertices.length; i++) {
          const v = line.vertices[i];
          const [u, wv] =
            this.axis === 'z'
              ? [v.x_kpc, v.y_kpc]
              : this.axis === 'y'
                ? [v.x_kpc, v.z_kpc]
                : [v.y_kpc, v.z_kpc];
          if (!Number.isFinite(u) || !Number.isFinite(wv)) {
            started = false;
            continue;
          }
          const sx = ox + ((u + ext) / (2 * ext)) * mapSize;
          const sy = oy + (1.0 - (wv + ext) / (2 * ext)) * mapSize;
          if (!started) {
            ctx.moveTo(sx, sy);
            started = true;
          } else {
            ctx.lineTo(sx, sy);
          }
        }
        ctx.stroke();
      }
    }
    ctx.restore();

    // Border & coordinate ticks.
    ctx.strokeStyle = th.axis;
    ctx.lineWidth = 1;
    ctx.strokeRect(ox + 0.5, oy + 0.5, mapSize - 1, mapSize - 1);

    ctx.fillStyle = th.textMuted;
    ctx.font = `10px ${UI_MONO}`;
    const tickFracs = [0, 0.5, 1];
    for (const f of tickFracs) {
      const val = -ext + f * 2 * ext;
      const tx = ox + f * mapSize;
      const ty = oy + (1 - f) * mapSize;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillText(val.toFixed(0), tx, oy + mapSize + 5);
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.fillText(val.toFixed(0), ox - 6, ty);
    }

    const [axX, axY] =
      this.axis === 'z'
        ? ['x [kpc]', 'y [kpc]']
        : this.axis === 'y'
          ? ['x [kpc]', 'z [kpc]']
          : ['y [kpc]', 'z [kpc]'];
    drawMathText(ctx, axX, ox + mapSize / 2, oy + mapSize + 24, {
      align: 'center',
      baseline: 'alphabetic',
      color: th.text,
      size: 10.5,
    });
    ctx.save();
    ctx.translate(13, oy + mapSize / 2);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, axY, 0, 0, {
      align: 'center',
      baseline: 'alphabetic',
      color: th.text,
      size: 10.5,
    });
    ctx.restore();

    // Active clickable sightline crosshair marker.
    const cx = ox + clampFinite(this.sightlineNx, 0, 1, 0.56) * mapSize;
    const cy = oy + (1 - clampFinite(this.sightlineNy, 0, 1, 0.54)) * mapSize;
    ctx.save();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2.6;
    ctx.beginPath();
    ctx.arc(cx, cy, 6.5, 0, Math.PI * 2);
    ctx.stroke();
    ctx.strokeStyle = th.crosshair;
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.arc(cx, cy, 6.5, 0, Math.PI * 2);
    ctx.moveTo(cx - 11, cy);
    ctx.lineTo(cx - 4, cy);
    ctx.moveTo(cx + 4, cy);
    ctx.lineTo(cx + 11, cy);
    ctx.moveTo(cx, cy - 11);
    ctx.lineTo(cx, cy - 4);
    ctx.moveTo(cx, cy + 4);
    ctx.lineTo(cx, cy + 11);
    ctx.stroke();
    ctx.restore();

    // Vertical colorbar on right side of LIC map.
    const cbX = ox + mapSize + 12;
    const cbW = 10;
    const cmap =
      this.overlay === 'plasma_beta'
        ? CMAP_VIRIDIS
        : this.overlay === 'alfven_mach'
          ? CMAP_CIVIDIS
          : this.overlay === 'current_density'
            ? CMAP_MAGMA
            : CMAP_INFERNO;
    for (let j = 0; j < mapSize; j++) {
      const t = 1 - j / Math.max(1, mapSize - 1);
      const [r, g, b] = sampleRgb(cmap, t);
      ctx.fillStyle = `rgb(${r},${g},${b})`;
      ctx.fillRect(cbX, oy + j, cbW, 1.5);
    }
    ctx.strokeStyle = th.axis;
    ctx.strokeRect(cbX + 0.5, oy + 0.5, cbW - 1, mapSize - 1);

    ctx.fillStyle = th.textMuted;
    ctx.font = `9.5px ${UI_MONO}`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(fmtFinite(this.licBounds.hi, 1), cbX + cbW + 4, oy + 5);
    ctx.fillText(
      fmtFinite((this.licBounds.lo + this.licBounds.hi) * 0.5, 1),
      cbX + cbW + 4,
      oy + mapSize * 0.5,
    );
    ctx.fillText(fmtFinite(this.licBounds.lo, 1), cbX + cbW + 4, oy + mapSize - 5);
    drawMathText(ctx, this.licBounds.unit, cbX + cbW + 4, oy + mapSize + 12, {
      align: 'left',
      baseline: 'top',
      color: th.text,
      size: 9.5,
    });
  }

  private drawRmPanel(): void {
    const sized = this.sizeCanvas(this.rmCanvasEl);
    if (!sized) return;
    const { ctx, w, h } = sized;
    const th = getThemeColors();

    ctx.fillStyle = th.bg;
    ctx.fillRect(0, 0, w, h);

    const rm = this.rmData ?? this.data?.rm_synthesis;
    if (!rm || !Array.isArray(rm.phi_rad_m2) || rm.phi_rad_m2.length < 2) {
      if (!this.data) return;
      ctx.fillStyle = th.textMuted;
      ctx.font = `12px ${UI_SANS}`;
      ctx.textAlign = 'center';
      ctx.fillText('No Faraday depth spectrum available', w / 2, h / 2);
      return;
    }

    const padL = 50;
    const padR = 16;
    const padT = 24;
    const padB = 34;
    const pw = Math.max(80, w - padL - padR);
    const ph = Math.max(60, h - padT - padB);

    ctx.fillStyle = th.plotBg;
    ctx.fillRect(padL, padT, pw, ph);

    const phiMin = rm.phi_rad_m2[0];
    const phiMax = rm.phi_rad_m2[rm.phi_rad_m2.length - 1];
    if (!Number.isFinite(phiMin) || !Number.isFinite(phiMax) || phiMax <= phiMin) {
      ctx.fillStyle = th.textMuted;
      ctx.font = `12px ${UI_SANS}`;
      ctx.textAlign = 'center';
      ctx.fillText('Invalid Faraday depth axis bounds', w / 2, h / 2);
      return;
    }
    const maxY = maxFinite([rm.dirty_amp, rm.clean_amp], 1e-6) * 1.15;

    const xOf = (phi: number) => padL + ((phi - phiMin) / Math.max(1e-6, phiMax - phiMin)) * pw;
    const yOf = (amp: number) => padT + ph - (Math.max(0, Number.isFinite(amp) ? amp : 0) / maxY) * ph;

    // Gridlines.
    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    for (let i = 0; i <= 4; i++) {
      const y = padT + (ph * i) / 4;
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + pw, y);
      ctx.stroke();
    }
    for (let i = 0; i <= 4; i++) {
      const x = padL + (pw * i) / 4;
      ctx.beginPath();
      ctx.moveTo(x, padT);
      ctx.lineTo(x, padT + ph);
      ctx.stroke();
    }

    const rmsfAmp = Array.isArray(rm.rmsf_amp) ? rm.rmsf_amp : [];
    const dirtyAmp = Array.isArray(rm.dirty_amp) ? rm.dirty_amp : [];
    const cleanAmp = Array.isArray(rm.clean_amp) ? rm.clean_amp : [];
    const cleanComponents = Array.isArray(rm.clean_components) ? rm.clean_components : [];

    // Subtle RMTF |R(phi)| scaled to 42% of peak height for resolution reference.
    const rmsfScale = maxY * 0.42;
    ctx.save();
    ctx.strokeStyle = th.violet;
    ctx.globalAlpha = 0.55;
    ctx.lineWidth = 1.15;
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    let started = false;
    for (let i = 0; i < rm.phi_rad_m2.length; i++) {
      const phi = rm.phi_rad_m2[i];
      const rv = rmsfAmp[i];
      if (!Number.isFinite(phi) || !Number.isFinite(rv)) {
        started = false;
        continue;
      }
      const x = xOf(phi);
      const y = yOf(rv * rmsfScale);
      if (!started) {
        ctx.moveTo(x, y);
        started = true;
      } else {
        ctx.lineTo(x, y);
      }
    }
    ctx.stroke();
    ctx.restore();

    // Dirty spectrum |F_tilde(phi)|.
    ctx.save();
    ctx.strokeStyle = th.cyan;
    ctx.globalAlpha = 0.72;
    ctx.lineWidth = 1.2;
    ctx.setLineDash([5, 3]);
    ctx.beginPath();
    started = false;
    for (let i = 0; i < rm.phi_rad_m2.length; i++) {
      const phi = rm.phi_rad_m2[i];
      const dv = dirtyAmp[i];
      if (!Number.isFinite(phi) || !Number.isFinite(dv)) {
        started = false;
        continue;
      }
      const x = xOf(phi);
      const y = yOf(dv);
      if (!started) {
        ctx.moveTo(x, y);
        started = true;
      } else {
        ctx.lineTo(x, y);
      }
    }
    ctx.stroke();
    ctx.restore();

    // RM-CLEAN restored spectrum |F_clean(phi)| filled area + bold stroke.
    ctx.save();
    ctx.beginPath();
    let cleanStarted = false;
    let firstCleanPhi = phiMin;
    let lastCleanPhi = phiMax;
    for (let i = 0; i < rm.phi_rad_m2.length; i++) {
      const phi = rm.phi_rad_m2[i];
      const cv = cleanAmp[i];
      if (!Number.isFinite(phi) || !Number.isFinite(cv)) continue;
      if (!cleanStarted) {
        firstCleanPhi = phi;
        ctx.moveTo(xOf(firstCleanPhi), yOf(0));
        cleanStarted = true;
      }
      lastCleanPhi = phi;
      ctx.lineTo(xOf(phi), yOf(cv));
    }
    if (cleanStarted) {
      ctx.lineTo(xOf(lastCleanPhi), yOf(0));
      ctx.closePath();
      ctx.fillStyle = th.goldFill;
      ctx.fill();
    }

    ctx.strokeStyle = th.gold;
    ctx.lineWidth = 2.0;
    ctx.beginPath();
    started = false;
    for (let i = 0; i < rm.phi_rad_m2.length; i++) {
      const phi = rm.phi_rad_m2[i];
      const cv = cleanAmp[i];
      if (!Number.isFinite(phi) || !Number.isFinite(cv)) {
        started = false;
        continue;
      }
      const x = xOf(phi);
      const y = yOf(cv);
      if (!started) {
        ctx.moveTo(x, y);
        started = true;
      } else {
        ctx.lineTo(x, y);
      }
    }
    ctx.stroke();
    ctx.restore();

    // RM-CLEAN delta components as vertical stems.
    ctx.save();
    ctx.strokeStyle = th.emerald;
    ctx.fillStyle = th.emerald;
    ctx.lineWidth = 1.4;
    for (const c of cleanComponents.slice(0, 24)) {
      if (!Number.isFinite(c.phi_rad_m2) || !Number.isFinite(c.amp)) continue;
      const cx = xOf(c.phi_rad_m2);
      const cy = yOf(c.amp);
      if (cx < padL || cx > padL + pw) continue;
      ctx.beginPath();
      ctx.moveTo(cx, yOf(0));
      ctx.lineTo(cx, cy);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(cx, cy, 2.2, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();

    // Peak phi vertical indicator & annotation.
    if (Number.isFinite(rm.phi_peak_rad_m2)) {
      const pxPeak = xOf(rm.phi_peak_rad_m2);
      if (pxPeak >= padL && pxPeak <= padL + pw) {
        ctx.save();
        ctx.strokeStyle = th.rose;
        ctx.lineWidth = 1.1;
        ctx.setLineDash([2, 2]);
        ctx.beginPath();
        ctx.moveTo(pxPeak, padT);
        ctx.lineTo(pxPeak, padT + ph);
        ctx.stroke();
        ctx.restore();
      }
    }

    // Frame & ticks.
    ctx.strokeStyle = th.axis;
    ctx.lineWidth = 1;
    ctx.strokeRect(padL + 0.5, padT + 0.5, pw - 1, ph - 1);

    ctx.fillStyle = th.textMuted;
    ctx.font = `10px ${UI_MONO}`;
    for (let i = 0; i <= 4; i++) {
      const pv = phiMin + ((phiMax - phiMin) * i) / 4;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillText(pv.toFixed(0), padL + (pw * i) / 4, padT + ph + 5);

      const yv = (maxY * (4 - i)) / 4;
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.fillText(yv.toFixed(2), padL - 6, padT + (ph * i) / 4);
    }

    drawMathText(ctx, 'Faraday Depth φ [rad m^{-2}]', padL + pw / 2, h - 6, {
      align: 'center',
      baseline: 'alphabetic',
      color: th.text,
      size: 10.5,
    });
    ctx.save();
    ctx.translate(13, padT + ph / 2);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, '|F(φ)| [norm.]', 0, 0, {
      align: 'center',
      baseline: 'alphabetic',
      color: th.text,
      size: 10.5,
    });
    ctx.restore();

    // Top compact legend strip inside header space.
    const items: Array<{ label: string; color: string; dash?: number[] }> = [
      { label: '|F_{clean}(φ)|', color: th.gold },
      { label: '|F_{dirty}(φ)|', color: th.cyan, dash: [4, 2] },
      { label: 'CLEAN comps', color: th.emerald },
      { label: '|R(φ)| RMTF', color: th.violet, dash: [2, 2] },
    ];
    let lx = padL + 4;
    const ly = 11;
    for (const it of items) {
      ctx.save();
      ctx.strokeStyle = it.color;
      ctx.lineWidth = 2;
      if (it.dash) ctx.setLineDash(it.dash);
      ctx.beginPath();
      ctx.moveTo(lx, ly);
      ctx.lineTo(lx + 12, ly);
      ctx.stroke();
      ctx.restore();
      const tw = measureMathText(ctx, it.label, { size: 9.5 }).width;
      drawMathText(ctx, it.label, lx + 15, ly, {
        align: 'left',
        baseline: 'middle',
        color: th.textMuted,
        size: 9.5,
      });
      lx += 24 + tw;
    }

    // Compact summary callout in top-right corner of plot.
    const peakStr = Number.isFinite(rm.phi_peak_rad_m2)
      ? `${rm.phi_peak_rad_m2 >= 0 ? '+' : ''}${rm.phi_peak_rad_m2.toFixed(1)}`
      : 'N/A';
    const infoText = `φ_{peak}=${peakStr}, δφ=${fmtFinite(rm.rmsf_fwhm_rad_m2, 1)} rad m^{-2}`;
    drawMathText(ctx, infoText, padL + pw - 6, padT + 12, {
      align: 'right',
      baseline: 'middle',
      color: th.text,
      size: 10,
    });
  }

  private drawTurbulencePanel(): void {
    const sized = this.sizeCanvas(this.turbCanvasEl);
    if (!sized) return;
    const { ctx, w, h } = sized;
    const th = getThemeColors();

    ctx.fillStyle = th.bg;
    ctx.fillRect(0, 0, w, h);

    const turb = this.data?.turbulence;
    if (!turb) {
      return;
    }
    if (!Array.isArray(turb.bins) || turb.bins.length < 2) {
      ctx.fillStyle = th.textMuted;
      ctx.font = `12px ${UI_SANS}`;
      ctx.textAlign = 'center';
      ctx.fillText('No 3D FFT MHD power spectrum bins available', w / 2, h / 2);
      return;
    }

    const padL = 66;
    const padR = 16;
    const padT = 24;
    const padB = 34;
    const pw = Math.max(80, w - padL - padR);
    const ph = Math.max(60, h - padT - padB);

    ctx.fillStyle = th.plotBg;
    ctx.fillRect(padL, padT, pw, ph);

    const bins = turb.bins;
    // Normalize E_K and E_B to their peak so both spectra & k^-5/3, k^-2 compare directly.
    const ekPeak = maxFinite([bins.map((b) => b.e_k)], 1e-12);
    const ebPeak = maxFinite([bins.map((b) => b.e_b)], 1e-12);
    const ratio = Number.isFinite(turb.eb_ek_ratio) ? turb.eb_ek_ratio : 0.5;
    const ebScale = (ekPeak * clampFinite(ratio, 0.08, 1.2, 0.5)) / ebPeak;

    const logKs = bins.map((b) =>
      Number.isFinite(b.k_kpc_inv) ? Math.log10(Math.max(b.k_kpc_inv, 1e-6)) : NaN,
    );
    let lkMin = Infinity;
    let lkMax = -Infinity;
    for (const lk of logKs) {
      if (!Number.isFinite(lk)) continue;
      if (lk < lkMin) lkMin = lk;
      if (lk > lkMax) lkMax = lk;
    }

    let lyDataMin = Infinity;
    let lyDataMax = -Infinity;
    let hasPositive = false;
    const trackLog = (raw: number) => {
      if (!Number.isFinite(raw) || raw <= 0) return;
      const lv = Math.log10(raw);
      if (!Number.isFinite(lv)) return;
      hasPositive = true;
      if (lv < lyDataMin) lyDataMin = lv;
      if (lv > lyDataMax) lyDataMax = lv;
    };
    for (const b of bins) {
      trackLog(b.e_k / ekPeak);
      trackLog(b.e_k_sol / ekPeak);
      trackLog(b.e_k_comp / ekPeak);
      trackLog((b.e_b * ebScale) / ekPeak);
    }
    if (!hasPositive || !Number.isFinite(lkMin) || !Number.isFinite(lkMax)) {
      ctx.fillStyle = th.textMuted;
      ctx.font = `12px ${UI_SANS}`;
      ctx.textAlign = 'center';
      ctx.fillText('No positive MHD spectral energy in current volume', w / 2, h / 2);
      return;
    }
    const lyMax = Math.max(0.25, Math.ceil(lyDataMax * 2) / 2);
    const lyMin = Math.min(lyMax - 0.5, Math.max(-4.5, Math.floor(lyDataMin * 2) / 2 - 0.25));

    const xOf = (lk: number) => padL + ((lk - lkMin) / Math.max(1e-6, lkMax - lkMin)) * pw;
    const yOf = (ly: number) => padT + ph - ((ly - lyMin) / Math.max(1e-6, lyMax - lyMin)) * ph;

    // Gridlines.
    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    for (let i = 0; i <= 4; i++) {
      const y = padT + (ph * i) / 4;
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + pw, y);
      ctx.stroke();
      const x = padL + (pw * i) / 4;
      ctx.beginPath();
      ctx.moveTo(x, padT);
      ctx.lineTo(x, padT + ph);
      ctx.stroke();
    }

    ctx.save();
    ctx.beginPath();
    ctx.rect(padL, padT, pw, ph);
    ctx.clip();

    const drawSeries = (vals: number[], color: string, width: number, dash?: number[]) => {
      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      if (dash) ctx.setLineDash(dash);
      ctx.beginPath();
      let started = false;
      for (let i = 0; i < bins.length; i++) {
        const v = vals[i];
        const lk = logKs[i];
        if (!Number.isFinite(v) || v <= 0 || !Number.isFinite(lk)) {
          started = false;
          continue;
        }
        const x = xOf(lk);
        const y = yOf(Math.log10(v));
        if (!Number.isFinite(x) || !Number.isFinite(y)) {
          started = false;
          continue;
        }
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

    // Reference slopes: Kolmogorov k^-5/3 and Burgers k^-2.
    drawSeries(bins.map((b) => b.kolmogorov_ref / ekPeak), th.slate, 1.2, [5, 4]);
    drawSeries(bins.map((b) => b.burgers_ref / ekPeak), th.rose, 1.15, [2, 3]);

    // Compressive & solenoidal kinetic energy + total E_K(k) + magnetic E_B(k).
    drawSeries(bins.map((b) => b.e_k_comp / ekPeak), th.violet, 1.3, [3, 2]);
    drawSeries(bins.map((b) => b.e_k_sol / ekPeak), th.emerald, 1.45);
    drawSeries(bins.map((b) => b.e_k / ekPeak), th.cyan, 2.0);
    drawSeries(bins.map((b) => (b.e_b * ebScale) / ekPeak), th.gold, 2.2);

    ctx.restore();

    // Frame & ticks.
    ctx.strokeStyle = th.axis;
    ctx.lineWidth = 1;
    ctx.strokeRect(padL + 0.5, padT + 0.5, pw - 1, ph - 1);

    ctx.fillStyle = th.textMuted;
    ctx.font = `10px ${UI_MONO}`;
    for (let i = 0; i <= 4; i++) {
      const lkv = lkMin + ((lkMax - lkMin) * i) / 4;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillText(Math.pow(10, lkv).toFixed(2), padL + (pw * i) / 4, padT + ph + 5);

      const lyv = lyMax - ((lyMax - lyMin) * i) / 4;
      drawMathText(ctx, `10^{${lyv.toFixed(1)}}`, padL - 6, padT + (ph * i) / 4, {
        align: 'right',
        baseline: 'middle',
        color: th.textMuted,
        size: 9.5,
      });
    }

    drawMathText(ctx, 'Wavenumber k [kpc^{-1}]', padL + pw / 2, h - 6, {
      align: 'center',
      baseline: 'alphabetic',
      color: th.text,
      size: 10.5,
    });
    ctx.save();
    ctx.translate(13, padT + ph / 2);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'Normalized Power E(k)', 0, 0, {
      align: 'center',
      baseline: 'alphabetic',
      color: th.text,
      size: 10.5,
    });
    ctx.restore();

    // Legend bar.
    const items: Array<{ label: string; color: string; dash?: number[] }> = [
      { label: 'E_{K}(k)', color: th.cyan },
      { label: 'E_{B}(k)', color: th.gold },
      { label: 'E_{sol}', color: th.emerald },
      { label: 'E_{comp}', color: th.violet, dash: [3, 2] },
      { label: 'k^{-5/3}', color: th.slate, dash: [4, 3] },
      { label: 'k^{-2}', color: th.rose, dash: [2, 2] },
    ];
    let lx = padL + 2;
    const ly = 11;
    for (const it of items) {
      ctx.save();
      ctx.strokeStyle = it.color;
      ctx.lineWidth = 2;
      if (it.dash) ctx.setLineDash(it.dash);
      ctx.beginPath();
      ctx.moveTo(lx, ly);
      ctx.lineTo(lx + 10, ly);
      ctx.stroke();
      ctx.restore();
      const tw = measureMathText(ctx, it.label, { size: 9.5 }).width;
      drawMathText(ctx, it.label, lx + 13, ly, {
        align: 'left',
        baseline: 'middle',
        color: th.textMuted,
        size: 9.5,
      });
      lx += 20 + tw;
    }
  }

  private drawPanel4(): void {
    if (this.panel4Mode === 'streamlines3d') {
      this.drawStreamlines3dPanel();
    } else {
      this.drawRadialProfilePanel();
    }
  }

  private drawRadialProfilePanel(): void {
    const sized = this.sizeCanvas(this.radialCanvasEl);
    if (!sized) return;
    const { ctx, w, h } = sized;
    const th = getThemeColors();

    ctx.fillStyle = th.bg;
    ctx.fillRect(0, 0, w, h);

    const prof = this.data?.turbulence?.radial_profile;
    if (!Array.isArray(prof) || prof.length < 2) {
      if (!this.data) return;
      ctx.fillStyle = th.textMuted;
      ctx.font = `12px ${UI_SANS}`;
      ctx.textAlign = 'center';
      ctx.fillText('No radial magnetic energy profile available', w / 2, h / 2);
      return;
    }

    const padL = 66;
    const padR = 54;
    const padT = 24;
    const padB = 34;
    const pw = Math.max(80, w - padL - padR);
    const ph = Math.max(60, h - padT - padB);

    ctx.fillStyle = th.plotBg;
    ctx.fillRect(padL, padT, pw, ph);

    const rMin = 0;
    let rMax = 1;
    let luMinData = Infinity;
    let luMaxData = -Infinity;
    let lbMinData = Infinity;
    let lbMaxData = -Infinity;
    for (const p of prof) {
      if (Number.isFinite(p.r_kpc) && p.r_kpc * 1.05 > rMax) rMax = p.r_kpc * 1.05;
      if (Number.isFinite(p.u_b_erg_cm3)) {
        const lu = Math.log10(Math.max(p.u_b_erg_cm3, 1e-18));
        if (lu < luMinData) luMinData = lu;
        if (lu > luMaxData) luMaxData = lu;
      }
      if (Number.isFinite(p.u_th_erg_cm3)) {
        const lu = Math.log10(Math.max(p.u_th_erg_cm3, 1e-18));
        if (lu < luMinData) luMinData = lu;
        if (lu > luMaxData) luMaxData = lu;
      }
      if (Number.isFinite(p.plasma_beta)) {
        const lb = Math.log10(Math.max(p.plasma_beta, 1e-2));
        if (lb < lbMinData) lbMinData = lb;
        if (lb > lbMaxData) lbMaxData = lb;
      }
    }
    if (!Number.isFinite(luMinData) || !Number.isFinite(luMaxData)) {
      luMinData = -14;
      luMaxData = -10;
    }
    if (!Number.isFinite(lbMinData) || !Number.isFinite(lbMaxData)) {
      lbMinData = -0.5;
      lbMaxData = 1.5;
    }

    const luMax = Math.ceil(luMaxData) + 0.3;
    const luMin = Math.floor(luMinData) - 0.3;

    const lbMax = Math.max(1.5, Math.ceil(lbMaxData * 2) / 2 + 0.3);
    const lbMin = Math.min(-0.5, Math.floor(lbMinData * 2) / 2 - 0.3);

    const xOf = (r: number) => padL + ((r - rMin) / Math.max(1e-6, rMax - rMin)) * pw;
    const yU = (lu: number) => padT + ph - ((lu - luMin) / Math.max(1e-6, luMax - luMin)) * ph;
    const yB = (lb: number) => padT + ph - ((lb - lbMin) / Math.max(1e-6, lbMax - lbMin)) * ph;

    // Gridlines.
    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    for (let i = 0; i <= 4; i++) {
      const y = padT + (ph * i) / 4;
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + pw, y);
      ctx.stroke();
      const x = padL + (pw * i) / 4;
      ctx.beginPath();
      ctx.moveTo(x, padT);
      ctx.lineTo(x, padT + ph);
      ctx.stroke();
    }

    ctx.save();
    ctx.beginPath();
    ctx.rect(padL, padT, pw, ph);
    ctx.clip();

    // Beta = 1 equipartition line (right axis).
    const yEq = yB(0);
    if (yEq >= padT && yEq <= padT + ph) {
      ctx.strokeStyle = th.emerald;
      ctx.globalAlpha = 0.5;
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(padL, yEq);
      ctx.lineTo(padL + pw, yEq);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.globalAlpha = 1;
    }

    // u_th(r) thermal energy density (cyan).
    ctx.strokeStyle = th.cyan;
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    let started = false;
    for (const p of prof) {
      if (!Number.isFinite(p.r_kpc) || !Number.isFinite(p.u_th_erg_cm3)) {
        started = false;
        continue;
      }
      const x = xOf(p.r_kpc);
      const y = yU(Math.log10(Math.max(p.u_th_erg_cm3, 1e-18)));
      if (!started) {
        ctx.moveTo(x, y);
        started = true;
      } else {
        ctx.lineTo(x, y);
      }
    }
    ctx.stroke();

    // u_B(r) magnetic energy density (gold).
    ctx.beginPath();
    started = false;
    for (const p of prof) {
      if (!Number.isFinite(p.r_kpc) || !Number.isFinite(p.u_b_erg_cm3)) {
        started = false;
        continue;
      }
      const x = xOf(p.r_kpc);
      const y = yU(Math.log10(Math.max(p.u_b_erg_cm3, 1e-18)));
      if (!started) {
        ctx.moveTo(x, y);
        started = true;
      } else {
        ctx.lineTo(x, y);
      }
    }
    ctx.strokeStyle = th.gold;
    ctx.lineWidth = 2.2;
    ctx.stroke();

    // Plasma beta(r) on right axis (rose dashed).
    ctx.strokeStyle = th.rose;
    ctx.lineWidth = 1.85;
    ctx.setLineDash([5, 3]);
    ctx.beginPath();
    started = false;
    for (const p of prof) {
      if (!Number.isFinite(p.r_kpc) || !Number.isFinite(p.plasma_beta)) {
        started = false;
        continue;
      }
      const x = xOf(p.r_kpc);
      const y = yB(Math.log10(Math.max(p.plasma_beta, 1e-2)));
      if (!started) {
        ctx.moveTo(x, y);
        started = true;
      } else {
        ctx.lineTo(x, y);
      }
    }
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();

    // Border & ticks.
    ctx.strokeStyle = th.axis;
    ctx.lineWidth = 1;
    ctx.strokeRect(padL + 0.5, padT + 0.5, pw - 1, ph - 1);

    ctx.font = `10px ${UI_MONO}`;
    for (let i = 0; i <= 4; i++) {
      const rv = rMin + ((rMax - rMin) * i) / 4;
      ctx.fillStyle = th.textMuted;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillText(rv.toFixed(0), padL + (pw * i) / 4, padT + ph + 5);

      const luv = luMax - ((luMax - luMin) * i) / 4;
      drawMathText(ctx, `10^{${luv.toFixed(1)}}`, padL - 6, padT + (ph * i) / 4, {
        align: 'right',
        baseline: 'middle',
        color: th.textMuted,
        size: 9.5,
      });

      const lbv = lbMax - ((lbMax - lbMin) * i) / 4;
      drawMathText(ctx, `10^{${lbv.toFixed(1)}}`, padL + pw + 5, padT + (ph * i) / 4, {
        align: 'left',
        baseline: 'middle',
        color: th.rose,
        size: 9.5,
      });
    }

    drawMathText(ctx, 'Radius r [kpc]', padL + pw / 2, h - 6, {
      align: 'center',
      baseline: 'alphabetic',
      color: th.text,
      size: 10.5,
    });
    ctx.save();
    ctx.translate(13, padT + ph / 2);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'u_{B}, u_{th} [erg cm^{-3}]', 0, 0, {
      align: 'center',
      baseline: 'alphabetic',
      color: th.text,
      size: 10,
    });
    ctx.restore();
    ctx.save();
    ctx.translate(w - 9, padT + ph / 2);
    ctx.rotate(Math.PI / 2);
    drawMathText(ctx, 'Plasma β(r)', 0, 0, {
      align: 'center',
      baseline: 'alphabetic',
      color: th.rose,
      size: 10,
    });
    ctx.restore();

    // Compact legend.
    const items: Array<{ label: string; color: string; dash?: number[] }> = [
      { label: 'u_{B}(r)', color: th.gold },
      { label: 'u_{th}(r)', color: th.cyan },
      { label: 'β(r) (right)', color: th.rose, dash: [4, 2] },
      { label: 'β=1', color: th.emerald, dash: [2, 2] },
    ];
    let lx = padL + 4;
    const ly = 11;
    for (const it of items) {
      ctx.save();
      ctx.strokeStyle = it.color;
      ctx.lineWidth = 2;
      if (it.dash) ctx.setLineDash(it.dash);
      ctx.beginPath();
      ctx.moveTo(lx, ly);
      ctx.lineTo(lx + 10, ly);
      ctx.stroke();
      ctx.restore();
      const tw = measureMathText(ctx, it.label, { size: 9.5 }).width;
      drawMathText(ctx, it.label, lx + 13, ly, {
        align: 'left',
        baseline: 'middle',
        color: th.textMuted,
        size: 9.5,
      });
      lx += 20 + tw;
    }
  }

  private drawStreamlines3dPanel(): void {
    const sized = this.sizeCanvas(this.radialCanvasEl);
    if (!sized) return;
    const { ctx, w, h } = sized;
    const th = getThemeColors();

    ctx.fillStyle = th.plotBg;
    ctx.fillRect(0, 0, w, h);

    const st = this.data?.streamlines;
    if (!st || !Array.isArray(st.streamlines) || st.streamlines.length === 0) {
      ctx.fillStyle = th.textMuted;
      ctx.font = `12px ${UI_SANS}`;
      ctx.textAlign = 'center';
      ctx.fillText('No 3D RK4 streamlines available', w / 2, h / 2);
      return;
    }

    const half = Number.isFinite(st.half_extent_kpc) && st.half_extent_kpc > 0 ? st.half_extent_kpc : 1;
    const scale = Math.min(w, h) * 0.36;
    const cx = w * 0.5;
    const cy = h * 0.52;
    const yaw = Number.isFinite(this.orbitYaw) ? this.orbitYaw : 0.62;
    const pitch = clampFinite(this.orbitPitch, -1.25, 1.25, 0.42);
    const cyaw = Math.cos(yaw);
    const syaw = Math.sin(yaw);
    const cp = Math.cos(pitch);
    const sp = Math.sin(pitch);

    const project = (x: number, y: number, z: number): [number, number, number] => {
      const nx = x / half;
      const ny = y / half;
      const nz = z / half;
      const rx = nx * cyaw - ny * syaw;
      const ry = nx * syaw + ny * cyaw;
      const rz = nz;
      const py = ry * cp - rz * sp;
      const pz = ry * sp + rz * cp;
      const denom = 2.6 - pz * 0.55;
      const persp = Number.isFinite(denom) && Math.abs(denom) > 0.1 ? 2.6 / denom : 1;
      return [cx + rx * scale * persp, cy - py * scale * persp, pz];
    };

    // Wireframe cube bounding box.
    const corners: [number, number, number][] = [
      [-half, -half, -half],
      [half, -half, -half],
      [half, half, -half],
      [-half, half, -half],
      [-half, -half, half],
      [half, -half, half],
      [half, half, half],
      [-half, half, half],
    ];
    const edges = [
      [0, 1], [1, 2], [2, 3], [3, 0],
      [4, 5], [5, 6], [6, 7], [7, 4],
      [0, 4], [1, 5], [2, 6], [3, 7],
    ];
    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    for (const [a, b] of edges) {
      const pa = project(...corners[a]);
      const pb = project(...corners[b]);
      ctx.beginPath();
      ctx.moveTo(pa[0], pa[1]);
      ctx.lineTo(pb[0], pb[1]);
      ctx.stroke();
    }

    const rawBMax = this.data?.lic?.b_max_ug;
    const bMax = typeof rawBMax === 'number' && Number.isFinite(rawBMax) && rawBMax > 0 ? rawBMax : 10;
    for (const line of st.streamlines) {
      if (!Array.isArray(line.vertices) || line.vertices.length < 2) continue;
      for (let i = 1; i < line.vertices.length; i++) {
        const v0 = line.vertices[i - 1];
        const v1 = line.vertices[i];
        if (
          !Number.isFinite(v0.x_kpc) || !Number.isFinite(v0.y_kpc) || !Number.isFinite(v0.z_kpc) ||
          !Number.isFinite(v1.x_kpc) || !Number.isFinite(v1.y_kpc) || !Number.isFinite(v1.z_kpc)
        ) {
          continue;
        }
        const p0 = project(v0.x_kpc, v0.y_kpc, v0.z_kpc);
        const p1 = project(v1.x_kpc, v1.y_kpc, v1.z_kpc);
        if (!Number.isFinite(p0[0]) || !Number.isFinite(p0[1]) || !Number.isFinite(p1[0]) || !Number.isFinite(p1[1])) {
          continue;
        }
        const bMag = Number.isFinite(v1.b_mag_ug) ? v1.b_mag_ug : 0;
        const t = clampFinite(bMag / bMax, 0, 1, 0);
        const [r, g, b] = sampleRgb(CMAP_INFERNO, Math.pow(t, 0.55));
        ctx.strokeStyle = `rgba(${r},${g},${b},0.86)`;
        ctx.lineWidth = 1.45;
        ctx.beginPath();
        ctx.moveTo(p0[0], p0[1]);
        ctx.lineTo(p1[0], p1[1]);
        ctx.stroke();
      }
    }

    drawMathText(
      ctx,
      `Drag to orbit, ${st.streamlines.length} RK4 field lines, ⟨κ_{B}⟩=${fmtFinite(st.mean_curvature_kpc_inv, 2)} kpc^{-1}, ⟨h_{c}⟩=${formatSci(st.mean_helicity)}`,
      w / 2,
      14,
      { align: 'center', baseline: 'middle', color: th.textMuted, size: 10 },
    );
  }

  private downloadCsv(): void {
    if (!this.data?.csv || typeof this.data.csv !== 'string') return;
    const blob = new Blob([this.data.csv], { type: 'text/csv;charset=utf-8' });
    const filename = `halosight_mhd_${this.source}_${this.rmBand}.csv`;
    triggerBlobDownload(blob, filename);
    uisfx.play('select');
    this.opts.onNotify?.('Exported MHD & RM Synthesis CSV', filename);
  }

  private async copyApjLatex(): Promise<void> {
    if (!this.data?.apj_latex || typeof this.data.apj_latex !== 'string') return;
    try {
      if (typeof navigator === 'undefined' || !navigator.clipboard || typeof navigator.clipboard.writeText !== 'function') {
        throw new Error('Clipboard unavailable');
      }
      await navigator.clipboard.writeText(this.data.apj_latex);
      uisfx.play('select');
      this.opts.onNotify?.('Copied ApJ LaTeX table', 'Ready to paste into manuscript');
    } catch {
      const blob = new Blob([this.data.apj_latex], { type: 'text/plain;charset=utf-8' });
      const filename = `halosight_mhd_${this.source}.tex`;
      triggerBlobDownload(blob, filename);
      this.opts.onNotify?.('Downloaded ApJ LaTeX table', filename);
    }
  }

  destroy(): void {
    this.close({ silent: true });
    this.dispose();
    this.el.remove();
  }
}
