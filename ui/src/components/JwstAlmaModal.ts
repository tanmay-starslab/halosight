import '../styles/jwst-alma-modal.css';
import { triggerBlobDownload } from '../lib/exportUtils';
import { API_BASE } from '../api/client';
import { setLabRefusal } from '../lib/labRefusal';
import { store } from '../state/store';
import { uisfx } from '../utils/uisfx';
import { drawMathText, formatMathHtml, escapeHtml } from '../utils/mathFormat';
import { iconSvg } from './IconSprite';

import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { bindBackdropClickGuard } from '../lib/modalOverlayGuard';
import { renderSkeletonCardStack, renderSkeletonLines } from '../lib/skeletonMarkup';
import { sampleRgb, type RgbStop } from '../utils/colorScale';
import { UI_SANS } from '../utils/typography';
export type NebularSourceId = 'demo_nebular_disk' | 'demo_starburst' | 'active';
export type DustLawId = 'calzetti2000' | 'cardelli1989';
export type BptDiagramMode = 'nii' | 'sii' | 'oi' | 'whan';
export type NebularMapLayer = 'ha' | 'ebv' | 'oiii_hb' | 'bpt_class' | 'oh_true';
export type StudioTabMode = 'overview' | 'bpt_map' | 'metallicity' | 'sed';
export type SedYAxisMode = 'nu_fnu' | 'fnu_mjy';

interface BptCurvePoint {
  x: number;
  y: number;
}

interface BptDemarcationCurves {
  kauffmann03_nii: BptCurvePoint[];
  kewley01_nii: BptCurvePoint[];
  schawinski07_nii: BptCurvePoint[];
  kewley01_sii: BptCurvePoint[];
  kewley06_sii: BptCurvePoint[];
  kewley01_oi: BptCurvePoint[];
  kewley06_oi: BptCurvePoint[];
}

interface BptSpaxelPoint {
  x_pix: number;
  y_pix: number;
  r_kpc: number;
  log_nii_ha: number;
  log_sii_ha: number;
  log_oi_ha: number;
  log_oiii_hb: number;
  ew_ha_ang: number;
  ebv: number;
  oh_true: number;
  oh_n2: number;
  oh_o3n2: number;
  ha_sb_log10: number;
  bpt_class: number;
  whan_class: number;
}

interface BptFractions {
  n_detected: number;
  f_sf: number;
  f_composite: number;
  f_seyfert: number;
  f_liner: number;
  f_retired: number;
  f_agn_total: number;
}

interface MetallicityRadialBin {
  r_kpc: number;
  r_over_re: number;
  oh_true: number;
  oh_true_std: number;
  oh_n2: number;
  oh_o3n2: number;
  oh_marino13: number;
  oh_r23: number;
  ebv_median: number;
  n_spaxels: number;
}

interface MetallicityGradientSummary {
  r_eff_kpc: number;
  central_oh_true: number;
  central_oh_o3n2: number;
  slope_true_dex_kpc: number;
  slope_true_dex_re: number;
  slope_n2_dex_kpc: number;
  slope_o3n2_dex_kpc: number;
  slope_r23_dex_kpc: number;
  mean_bias_o3n2_dex: number;
  bins: MetallicityRadialBin[];
}

interface NebularBptResult {
  snapshot_name: string;
  num_cells: number;
  size: number;
  view: string;
  half_extent_kpc: number;
  pixel_scale_kpc: number;
  dust_law: string;
  dust_law_label: string;
  r_v: number;
  redshift: number;
  agn_eddington_ratio: number;
  map_ha: number[];
  map_hb: number[];
  map_oiii: number[];
  map_nii: number[];
  map_sii: number[];
  map_oii: number[];
  map_oi: number[];
  map_ebv: number[];
  map_log_oiii_hb: Array<number | null>;
  map_log_nii_ha: Array<number | null>;
  map_oh_true: Array<number | null>;
  map_oh_o3n2: Array<number | null>;
  map_bpt_class: number[];
  spaxels: BptSpaxelPoint[];
  fractions: BptFractions;
  whan_fractions: BptFractions;
  curves: BptDemarcationCurves;
  metallicity: MetallicityGradientSummary;
  total_l_ha_obs_erg_s: number;
  total_l_ha_int_erg_s: number;
  sfr_ha_msun_yr: number;
  median_ebv_mag: number;
  median_av_mag: number;
  elapsed_ms: number;
}

interface SedFilterPhotometry {
  id: string;
  instrument: string;
  band_name: string;
  lambda_eff_um: number;
  lambda_min_um: number;
  lambda_max_um: number;
  flux_mjy: number;
  flux_jy: number;
  ab_mag: number;
  nu_fnu_cgs: number;
  sensitivity_5sigma_mjy: number;
  snr_5sigma: number;
}

interface SedResult {
  snapshot_name: string;
  redshift: number;
  distance_mpc: number;
  dust_law: string;
  dust_law_label: string;
  av_mag: number;
  t_dust_cold_k: number;
  t_dust_warm_k: number;
  dust_beta: number;
  pah_fraction: number;
  m_star_msun: number;
  m_dust_msun: number;
  sfr_msun_yr: number;
  l_uv_lsun: number;
  l_abs_lsun: number;
  l_ir_lsun: number;
  l_bol_lsun: number;
  energy_balance_rel_err: number;
  irx_log10: number;
  uv_beta_slope: number;
  sfr_ir_msun_yr: number;
  lambda_rest_um: number[];
  lambda_obs_um: number[];
  nu_fnu_total_cgs: number[];
  nu_fnu_stellar_unatt_cgs: number[];
  nu_fnu_stellar_att_cgs: number[];
  nu_fnu_nebular_cgs: number[];
  nu_fnu_warm_pah_cgs: number[];
  nu_fnu_cold_dust_cgs: number[];
  fnu_total_mjy: number[];
  fnu_stellar_att_mjy: number[];
  fnu_dust_mjy: number[];
  filters: SedFilterPhotometry[];
  elapsed_ms: number;
}

interface NebularSedApiResponse {
  source: string;
  bpt: NebularBptResult;
  sed: SedResult;
  provenance: string;
  elapsed_ms: number;
  csv: string;
  apj_latex: string;
}

export interface JwstAlmaModalOptions {
  onNotify?: (message: string, sub?: string) => void;
  onClose?: () => void;
}


const CMAP_INFERNO: readonly RgbStop[] = [
  [5, 4, 18],
  [44, 13, 92],
  [108, 22, 114],
  [168, 44, 96],
  [222, 82, 58],
  [248, 144, 24],
  [252, 206, 54],
  [253, 252, 176],
];

const CMAP_VIRIDIS: readonly RgbStop[] = [
  [20, 14, 52],
  [56, 82, 139],
  [33, 145, 140],
  [94, 201, 98],
  [253, 231, 37],
];

const CMAP_PLASMA: readonly RgbStop[] = [
  [13, 8, 135],
  [84, 2, 163],
  [139, 10, 165],
  [185, 50, 137],
  [219, 92, 104],
  [244, 136, 73],
  [254, 188, 43],
  [240, 249, 33],
];

const CMAP_CIVIDIS: readonly RgbStop[] = [
  [0, 34, 78],
  [56, 78, 110],
  [122, 122, 120],
  [189, 173, 102],
  [253, 231, 55],
];

function bptClassColor(cls: number, isLight: boolean): string {
  switch (cls) {
    case 1:
      return isLight ? '#0284c7' : '#38bdf8'; // Star-Forming
    case 2:
      return isLight ? '#b45309' : '#fbbf24'; // Composite
    case 3:
      return isLight ? '#be123c' : '#fb7185'; // Seyfert / AGN
    case 4:
      return isLight ? '#6d28d9' : '#a78bfa'; // LINER / Shock
    case 5:
      return isLight ? '#64748b' : '#94a3b8'; // Retired
    default:
      return isLight ? '#cbd5e1' : '#334155';
  }
}

function bptClassRgb(cls: number, isLight: boolean): [number, number, number] {
  switch (cls) {
    case 1:
      return isLight ? [2, 132, 199] : [56, 189, 248];
    case 2:
      return isLight ? [180, 83, 9] : [251, 191, 36];
    case 3:
      return isLight ? [190, 18, 60] : [251, 113, 133];
    case 4:
      return isLight ? [109, 40, 217] : [167, 139, 250];
    case 5:
      return isLight ? [100, 116, 139] : [148, 163, 184];
    default:
      return isLight ? [238, 238, 232] : [11, 13, 20];
  }
}

function bptClassName(cls: number): string {
  switch (cls) {
    case 1:
      return 'Star-Forming';
    case 2:
      return 'Composite';
    case 3:
      return 'Seyfert / AGN';
    case 4:
      return 'LINER / Shock';
    case 5:
      return 'Retired';
    default:
      return 'No Emission';
  }
}

const VALID_SOURCES = new Set<NebularSourceId>(['demo_nebular_disk', 'demo_starburst', 'active']);
const VALID_DUST_LAWS = new Set<DustLawId>(['calzetti2000', 'cardelli1989']);
const VALID_TABS = new Set<StudioTabMode>(['overview', 'bpt_map', 'metallicity', 'sed']);
const VALID_BPT_MODES = new Set<BptDiagramMode>(['nii', 'sii', 'oi', 'whan']);
const VALID_MAP_LAYERS = new Set<NebularMapLayer>(['ha', 'ebv', 'oiii_hb', 'bpt_class', 'oh_true']);
const VALID_SED_Y_AXES = new Set<SedYAxisMode>(['nu_fnu', 'fnu_mjy']);
const REDSHIFT_MIN = 0;
const REDSHIFT_MAX = 10;

function clampRedshift(raw: string | number, fallback: number): number {
  const n = typeof raw === 'number' ? raw : Number(raw.trim());
  if (!Number.isFinite(n)) return fallback;
  return Math.max(REDSHIFT_MIN, Math.min(REDSHIFT_MAX, n));
}

function fmtFixed(val: number | null | undefined, digits: number, fallback = '--'): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return fallback;
  return val.toFixed(digits);
}

function fmtSignedFixed(val: number | null | undefined, digits: number, fallback = '--'): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return fallback;
  return `${val >= 0 ? '+' : ''}${val.toFixed(digits)}`;
}

function isValidFullResponse(raw: unknown): raw is NebularSedApiResponse {
  if (!raw || typeof raw !== 'object') return false;
  const r = raw as Partial<NebularSedApiResponse>;
  return Boolean(
    r.bpt &&
      typeof r.bpt === 'object' &&
      Array.isArray(r.bpt.spaxels) &&
      Array.isArray(r.bpt.map_bpt_class) &&
      r.bpt.fractions &&
      typeof r.bpt.fractions === 'object' &&
      r.bpt.whan_fractions &&
      typeof r.bpt.whan_fractions === 'object' &&
      r.bpt.metallicity &&
      typeof r.bpt.metallicity === 'object' &&
      Array.isArray(r.bpt.metallicity.bins) &&
      r.bpt.curves &&
      typeof r.bpt.curves === 'object' &&
      isValidSedResult(r.sed),
  );
}

function isValidSedResult(raw: unknown): raw is SedResult {
  if (!raw || typeof raw !== 'object') return false;
  const s = raw as Partial<SedResult>;
  return Boolean(
    Array.isArray(s.lambda_obs_um) &&
      Array.isArray(s.fnu_total_mjy) &&
      Array.isArray(s.nu_fnu_total_cgs) &&
      Array.isArray(s.filters),
  );
}

function extractHttpError(body: unknown, status: number, statusText: string): string {
  if (body && typeof body === 'object' && 'error' in body) {
    const msg = (body as { error?: unknown }).error;
    if (typeof msg === 'string' && msg.trim()) return msg.trim();
  }
  return statusText || `HTTP ${status}`;
}

function formatFluxMjy(val: number): string {
  if (!Number.isFinite(val) || val <= 0) return '< 1e-6 mJy';
  if (val >= 1000) return `${(val / 1000).toFixed(2)} Jy`;
  if (val >= 1) return `${val.toFixed(2)} mJy`;
  if (val >= 1e-3) return `${(val * 1e3).toFixed(1)} μJy`;
  if (val >= 1e-6) return `${(val * 1e6).toFixed(1)} nJy`;
  return `${val.toExponential(1)} mJy`;
}

export class JwstAlmaModal {
  private _focusTrap: ModalFocusTrap | null = null;
  readonly el: HTMLElement;
  private readonly opts: JwstAlmaModalOptions;

  private openState = false;
  private destroyed = false;
  private source: NebularSourceId = 'demo_nebular_disk';
  private dustLaw: DustLawId = 'calzetti2000';
  private bptMode: BptDiagramMode = 'nii';
  private mapLayer: NebularMapLayer = 'ha';
  private tabMode: StudioTabMode = 'overview';
  private sedYAxis: SedYAxisMode = 'nu_fnu';
  private redshift = 0.0;

  private data: NebularSedApiResponse | null = null;
  private linkedSpaxel: BptSpaxelPoint | null = null;
  private hoverFilter: SedFilterPhotometry | null = null;
  private hoverRadBin: MetallicityRadialBin | null = null;

  private cachedMapKey = '';
  private cachedMapCanvas: HTMLCanvasElement | null = null;
  private cachedMapRange: { lo: number; hi: number; label: string } = {
    lo: -18,
    hi: -14,
    label: 'log SB(Hα)',
  };

  private reqSeq = 0;
  private sedReqSeq = 0;
  private fitsReqSeq = 0;
  private abortCtrl: AbortController | null = null;
  private sedAbortCtrl: AbortController | null = null;
  private fitsAbortCtrl: AbortController | null = null;
  private zDebounceTimer: number | null = null;
  private redrawRafId: number | null = null;
  private pendingSedRefresh = false;
  private downloadingFits = false;
  private unbindBackdropClick: (() => void) | null = null;

  private statusEl!: HTMLElement;
  private bodyGridEl!: HTMLElement;
  private kpiStripEl!: HTMLElement;
  private bptLoadingEl!: HTMLElement;
  private bptCanvasEl!: HTMLCanvasElement;
  private bptReadoutEl!: HTMLElement;
  private bptLegendEl!: HTMLElement;
  private mapCanvasEl!: HTMLCanvasElement;
  private mapReadoutEl!: HTMLElement;
  private metalCanvasEl!: HTMLCanvasElement;
  private metalReadoutEl!: HTMLElement;
  private sedCanvasEl!: HTMLCanvasElement;
  private sedReadoutEl!: HTMLElement;
  private zSliderEl!: HTMLInputElement;
  private zValEl!: HTMLElement;
  private photTableWrapEl!: HTMLElement;
  private photTableBodyEl!: HTMLElement;

  private ro: ResizeObserver | null = null;
  private unsubStore: (() => void) | null = null;

  // Plot geometry caches for crisp hit-testing
  private bptPlotBox = { x: 48, y: 18, w: 200, h: 160, xMin: -1.5, xMax: 0.6, yMin: -1.2, yMax: 1.4 };
  private mapPlotBox = { x: 10, y: 10, w: 160, h: 160 };
  private metalPlotBox = { x: 48, y: 18, w: 200, h: 160, rMax: 16.0 };
  private sedPlotBox = { x: 52, y: 18, w: 200, h: 160, logLMin: -1.0, logLMax: 3.6, logYMin: -16, logYMax: -9 };

  constructor(opts: JwstAlmaModalOptions = {}) {
    this.opts = opts;
    this.el = document.createElement('div');
    this.el.id = 'jwst-alma-modal';
    this.el.className = 'modal-backdrop ja-backdrop';
    this.el.setAttribute('data-jwst-alma-modal', '');
    this.el.setAttribute('aria-hidden', 'true');

    this.render();
    this.bindEvents();

    this.unsubStore = store.subscribe((_state, changed) => {
      if (this.destroyed || !this.openState) return;
      if (changed.has('theme') || changed.has('colorblindSafe')) {
        this.cachedMapKey = '';
        this.updateBptLegend();
        this.redrawAll();
      }
    });
  }

  private render(): void {
    this.el.innerHTML = `
      <div
        class="ja-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="cgs-jwst-alma-title"
        tabindex="-1"
        data-jwst-alma-dialog
      >
        <div class="ja-header">
          <div class="ja-header-left">
            <span class="ja-header-icon">${iconSvg('jwst-prism', 15)}</span>
            <h2 id="cgs-jwst-alma-title" class="ja-title">JWST &amp; ALMA Nebular / SED Observatory</h2>
            <span class="ja-status mono" data-slot="ja-status" role="status" aria-live="polite">Ready</span>
          </div>

          <div class="ja-header-controls">
            <select class="ja-select" data-slot="ja-source" data-cursor="pointer" aria-label="Target galaxy source">
              <option value="demo_nebular_disk" selected>Demo Spiral + AGN</option>
              <option value="demo_starburst">Demo ULIRG</option>
              <option value="active">Active Snap</option>
            </select>

            <div class="ja-seg-group" role="group" aria-label="Dust attenuation law">
              <button type="button" class="ja-seg-btn active" data-ja-dust="calzetti2000" data-cursor="pointer" aria-pressed="true" data-tooltip="Calzetti et al. (2000) starburst attenuation curve (R_V = 4.05)">Calzetti</button>
              <button type="button" class="ja-seg-btn" data-ja-dust="cardelli1989" data-cursor="pointer" aria-pressed="false" data-tooltip="Cardelli, Clayton &amp; Mathis (1989) extinction curve (R_V = 3.10)">CCM89</button>
            </div>

            <div class="ja-seg-group" role="group" aria-label="Observatory workspace view">
              <button type="button" class="ja-seg-btn active" data-ja-tab="overview" data-cursor="pointer" aria-pressed="true">4-Panel</button>
              <button type="button" class="ja-seg-btn" data-ja-tab="bpt_map" data-cursor="pointer" aria-pressed="false">BPT + Map</button>
              <button type="button" class="ja-seg-btn" data-ja-tab="metallicity" data-cursor="pointer" aria-pressed="false">${formatMathHtml('$\\nabla_R Z$')}</button>
              <button type="button" class="ja-seg-btn" data-ja-tab="sed" data-cursor="pointer" aria-pressed="false">SED Table</button>
            </div>

            <button type="button" class="ja-action-btn" data-ja-fits data-cursor="pointer" data-tooltip="Download active 2D nebular/dust map as FITS/WCS">
              ${iconSvg('download', 12)}
              <span>FITS</span>
            </button>
            <button type="button" class="ja-action-btn ja-action-secondary" data-ja-csv data-cursor="pointer" data-tooltip="Export radial metallicity gradient and JWST/ALMA photometry as CSV">
              <span>CSV</span>
            </button>
            <button type="button" class="ja-action-btn ja-action-secondary" data-ja-latex data-cursor="pointer" data-tooltip="Copy ApJ LaTeX deluxetable summary to clipboard">
              <span>LaTeX</span>
            </button>
            <button type="button" class="icon-btn" data-ja-close data-cursor="pointer" aria-label="Close JWST and ALMA Nebular Observatory" data-tooltip="Close (Esc)">
              ${iconSvg('close', 14)}
            </button>
          </div>
        </div>

        <div class="ja-kpi-strip" data-slot="ja-kpi-strip">
          <div style="grid-column: 1 / -1;">
            ${renderSkeletonCardStack({
              label: 'Loading JWST and ALMA nebular KPIs',
              cards: [{ titleWidth: 38, lineWidths: [76], compact: true }],
            })}
          </div>
        </div>

        <div class="ja-grid mode-overview" data-slot="ja-grid">
          <!-- Panel 1: BPT / WHAN Diagram -->
          <section class="ja-panel" data-ja-panel="bpt" aria-label="BPT and WHAN Emission-Line Diagnostic Diagram">
            <div class="ja-panel-head">
              <div class="ja-panel-head-left">
                <span class="ja-panel-title">${formatMathHtml('BPT / WHAN Ionization Diagnostics')}</span>
                <div class="ja-mini-seg" role="group" aria-label="BPT diagnostic axis">
                  <button type="button" class="ja-mini-btn active" data-ja-bpt="nii" data-cursor="pointer" aria-pressed="true">[N II]</button>
                  <button type="button" class="ja-mini-btn" data-ja-bpt="sii" data-cursor="pointer" aria-pressed="false">[S II]</button>
                  <button type="button" class="ja-mini-btn" data-ja-bpt="oi" data-cursor="pointer" aria-pressed="false">[O I]</button>
                  <button type="button" class="ja-mini-btn" data-ja-bpt="whan" data-cursor="pointer" aria-pressed="false">WHAN</button>
                </div>
              </div>
              <span class="ja-panel-readout mono" data-slot="ja-bpt-readout">Hover spaxel to link 2D map</span>
            </div>
            <div class="ja-canvas-wrap">
              <canvas role="img" class="ja-canvas" data-slot="ja-bpt-canvas" data-cursor="crosshair" aria-label="Jwst Alma ja BPT diagnostic diagram plot"></canvas>
              <div data-slot="ja-bpt-loading" style="position:absolute;inset:0;display:flex;align-items:center;justify-content:center;padding:16px;pointer-events:none;">
                ${renderSkeletonCardStack({
                  label: 'Loading BPT nebular spaxels',
                  cards: [{ titleWidth: 46, lineWidths: [82, 64] }],
                })}
              </div>
            </div>
            <div class="ja-panel-foot" data-slot="ja-bpt-legend"></div>
          </section>

          <!-- Panel 2: 2D Spatially Resolved Emission / Dust / BPT Map -->
          <section class="ja-panel" data-ja-panel="map" aria-label="2D Spatially Resolved Nebular and Dust Map">
            <div class="ja-panel-head">
              <div class="ja-panel-head-left">
                <span class="ja-panel-title">2D IFU Map</span>
                <div class="ja-mini-seg" role="group" aria-label="2D nebular map layer">
                  <button type="button" class="ja-mini-btn active" data-ja-layer="ha" data-cursor="pointer" aria-pressed="true">${formatMathHtml('Hα')}</button>
                  <button type="button" class="ja-mini-btn" data-ja-layer="ebv" data-cursor="pointer" aria-pressed="false">${formatMathHtml('E(B-V)')}</button>
                  <button type="button" class="ja-mini-btn" data-ja-layer="oiii_hb" data-cursor="pointer" aria-pressed="false">${formatMathHtml('[O III]/Hβ')}</button>
                  <button type="button" class="ja-mini-btn" data-ja-layer="bpt_class" data-cursor="pointer" aria-pressed="false">BPT</button>
                  <button type="button" class="ja-mini-btn" data-ja-layer="oh_true" data-cursor="pointer" aria-pressed="false">O/H</button>
                </div>
              </div>
              <span class="ja-panel-readout mono" data-slot="ja-map-readout">Hover spaxel to inspect</span>
            </div>
            <div class="ja-canvas-wrap">
              <canvas role="img" class="ja-canvas" data-slot="ja-map-canvas" data-cursor="crosshair" aria-label="Jwst Alma ja 2D spatial map plot"></canvas>
            </div>
          </section>

          <!-- Panel 3: Radial Metallicity Gradient -->
          <section class="ja-panel" data-ja-panel="metallicity" aria-label="Radial Gas-Phase Metallicity Gradient">
            <div class="ja-panel-head">
              <div class="ja-panel-head-left">
                <span class="ja-panel-title">${formatMathHtml('Gas-Phase Metallicity Gradient 12 + log(O/H)(R)')}</span>
              </div>
              <span class="ja-panel-readout mono" data-slot="ja-metal-readout">True vs PP04 N2 / O3N2 / R23</span>
            </div>
            <div class="ja-canvas-wrap">
              <canvas role="img" class="ja-canvas" data-slot="ja-metal-canvas" data-cursor="crosshair" aria-label="Jwst Alma ja metal plot"></canvas>
            </div>
          </section>

          <!-- Panel 4: Panchromatic UV-Submm Broadband SED -->
          <section class="ja-panel" data-ja-panel="sed" aria-label="Panchromatic UV to Submm Broadband SED">
            <div class="ja-panel-head">
              <div class="ja-panel-head-left">
                <span class="ja-panel-title">UV–Submm SED (JWST &amp; ALMA)</span>
                <div class="ja-mini-seg" role="group" aria-label="SED vertical axis units">
                  <button type="button" class="ja-mini-btn active" data-ja-sedy="nu_fnu" data-cursor="pointer" aria-pressed="true">${formatMathHtml('$\\nu F_\\nu$')}</button>
                  <button type="button" class="ja-mini-btn" data-ja-sedy="fnu_mjy" data-cursor="pointer" aria-pressed="false">${formatMathHtml('$F_\\nu$ [mJy]')}</button>
                </div>
              </div>
              <div class="ja-sed-controls">
                <label class="ja-z-control" data-tooltip="Shift galaxy SED from z = 0 to z = 10 across JWST NIRCam/MIRI and ALMA bands">
                  <span class="ja-z-label">${formatMathHtml('z')}</span>
                  <input
                    type="range"
                    class="ja-z-slider"
                    data-slot="ja-z-slider"
                    data-cursor="pointer"
                    min="0"
                    max="10"
                    step="0.1"
                    value="0.0"
                    aria-valuemin="0"
                    aria-valuemax="10"
                    aria-valuenow="0.0"
                    aria-label="Observed redshift z from 0 to 10"
                  />
                  <span class="ja-z-val mono" data-slot="ja-z-val">0.0</span>
                </label>
                <span class="ja-panel-readout mono" data-slot="ja-sed-readout">Hover band</span>
              </div>
            </div>
            <div class="ja-canvas-wrap">
              <canvas role="img" class="ja-canvas" data-slot="ja-sed-canvas" data-cursor="crosshair" aria-label="Jwst Alma ja SED plot"></canvas>
            </div>
          </section>

          <!-- Photometry Table (visible in SED Table tab) -->
          <section class="ja-panel ja-phot-panel" data-slot="ja-phot-wrap" hidden aria-label="JWST and ALMA Filter Photometry Table">
            <div class="ja-panel-head">
              <span class="ja-panel-title">JWST NIRCam / MIRI, Herschel &amp; ALMA Synthetic Photometry</span>
              <span class="ja-panel-readout mono">1 hr 5σ point-source SNR</span>
            </div>
            <div class="ja-table-scroll">
              <table class="ja-phot-table">
                <thead>
                  <tr>
                    <th>Instrument</th>
                    <th>Band</th>
                    <th>${formatMathHtml('$\\lambda_{\\mathrm{eff}}$ [μm]')}</th>
                    <th>${formatMathHtml('$F_\\nu$')}</th>
                    <th>AB mag</th>
                    <th>5σ SNR</th>
                  </tr>
                </thead>
                <tbody data-slot="ja-phot-tbody">
                  <tr>
                    <td colspan="6">
                      ${renderSkeletonLines({
                        label: 'Loading JWST and ALMA synthetic photometry',
                        widths: [68, 84, 56],
                      })}
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </section>
        </div>
      </div>
    `;

    this.statusEl = this.el.querySelector('[data-slot="ja-status"]')!;
    this.bodyGridEl = this.el.querySelector('[data-slot="ja-grid"]')!;
    this.kpiStripEl = this.el.querySelector('[data-slot="ja-kpi-strip"]')!;
    this.bptLoadingEl = this.el.querySelector('[data-slot="ja-bpt-loading"]')!;
    this.bptCanvasEl = this.el.querySelector('[data-slot="ja-bpt-canvas"]')!;
    this.bptReadoutEl = this.el.querySelector('[data-slot="ja-bpt-readout"]')!;
    this.bptLegendEl = this.el.querySelector('[data-slot="ja-bpt-legend"]')!;
    this.mapCanvasEl = this.el.querySelector('[data-slot="ja-map-canvas"]')!;
    this.mapReadoutEl = this.el.querySelector('[data-slot="ja-map-readout"]')!;
    this.metalCanvasEl = this.el.querySelector('[data-slot="ja-metal-canvas"]')!;
    this.metalReadoutEl = this.el.querySelector('[data-slot="ja-metal-readout"]')!;
    this.sedCanvasEl = this.el.querySelector('[data-slot="ja-sed-canvas"]')!;
    this.sedReadoutEl = this.el.querySelector('[data-slot="ja-sed-readout"]')!;
    this.zSliderEl = this.el.querySelector('[data-slot="ja-z-slider"]')!;
    this.zValEl = this.el.querySelector('[data-slot="ja-z-val"]')!;
    this.photTableWrapEl = this.el.querySelector('[data-slot="ja-phot-wrap"]')!;
    this.photTableBodyEl = this.el.querySelector('[data-slot="ja-phot-tbody"]')!;
  }

  private bindEvents(): void {
    this.unbindBackdropClick = bindBackdropClickGuard(this.el, () => this.close());

    this.el.querySelector('[data-ja-close]')?.addEventListener('click', () => this.close());

    const srcSel = this.el.querySelector<HTMLSelectElement>('[data-slot="ja-source"]');
    srcSel?.addEventListener('change', () => {
      const next = srcSel.value as NebularSourceId;
      if (!VALID_SOURCES.has(next)) return;
      uisfx.play('select');
      this.source = next;
      void this.fetchFullAnalysis();
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-ja-dust]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next = btn.dataset.jaDust as DustLawId | undefined;
        if (!next || !VALID_DUST_LAWS.has(next) || next === this.dustLaw) return;
        uisfx.play('select');
        this.dustLaw = next;
        this.syncControls();
        void this.fetchFullAnalysis();
      });
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-ja-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next = btn.dataset.jaTab as StudioTabMode | undefined;
        if (!next || !VALID_TABS.has(next) || next === this.tabMode) return;
        uisfx.play('click');
        this.tabMode = next;
        this.applyTabLayout();
        this.scheduleRedraw();
      });
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-ja-bpt]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next = btn.dataset.jaBpt as BptDiagramMode | undefined;
        if (!next || !VALID_BPT_MODES.has(next) || next === this.bptMode) return;
        uisfx.play('click');
        this.bptMode = next;
        this.syncControls();
        this.drawBptDiagram();
        this.updateBptLegend();
      });
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-ja-layer]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next = btn.dataset.jaLayer as NebularMapLayer | undefined;
        if (!next || !VALID_MAP_LAYERS.has(next) || next === this.mapLayer) return;
        uisfx.play('click');
        this.mapLayer = next;
        this.cachedMapKey = '';
        this.syncControls();
        this.drawMap();
      });
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-ja-sedy]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next = btn.dataset.jaSedy as SedYAxisMode | undefined;
        if (!next || !VALID_SED_Y_AXES.has(next) || next === this.sedYAxis) return;
        uisfx.play('click');
        this.sedYAxis = next;
        this.syncControls();
        this.drawSedPlot();
      });
    });

    this.zSliderEl.addEventListener('input', () => {
      const clamped = clampRedshift(this.zSliderEl.value, this.redshift);
      this.redshift = clamped;
      const formatted = clamped.toFixed(1);
      if (!this.zSliderEl.value.trim() || Number(this.zSliderEl.value) !== clamped) {
        this.zSliderEl.value = formatted;
      }
      this.zSliderEl.setAttribute('aria-valuenow', formatted);
      this.zValEl.textContent = formatted;
      if (this.zDebounceTimer !== null) window.clearTimeout(this.zDebounceTimer);
      this.zDebounceTimer = window.setTimeout(() => {
        this.zDebounceTimer = null;
        if (this.destroyed || !this.openState) return;
        void this.fetchSedOnly();
      }, 90);
    });

    this.el.querySelector('[data-ja-fits]')?.addEventListener('click', () => {
      void this.downloadFits();
    });

    this.el.querySelector('[data-ja-csv]')?.addEventListener('click', () => {
      this.exportCsv();
    });

    this.el.querySelector('[data-ja-latex]')?.addEventListener('click', () => {
      void this.copyLatex();
    });

    // Bidirectional 60 FPS spaxel hover linking: BPT <-> 2D Map
    this.bptCanvasEl.addEventListener('mousemove', (e) => this.handleBptHover(e));
    this.bptCanvasEl.addEventListener('mouseleave', () => {
      if (this.linkedSpaxel) {
        this.linkedSpaxel = null;
        this.drawBptDiagram();
        this.drawMap();
        this.updateLinkedReadouts();
      }
    });

    this.mapCanvasEl.addEventListener('mousemove', (e) => this.handleMapHover(e));
    this.mapCanvasEl.addEventListener('mouseleave', () => {
      if (this.linkedSpaxel) {
        this.linkedSpaxel = null;
        this.drawBptDiagram();
        this.drawMap();
        this.updateLinkedReadouts();
      }
    });

    this.metalCanvasEl.addEventListener('mousemove', (e) => this.handleMetalHover(e));
    this.metalCanvasEl.addEventListener('mouseleave', () => {
      if (this.hoverRadBin) {
        this.hoverRadBin = null;
        this.drawMetallicityPlot();
        this.updateMetalReadout();
      }
    });

    this.sedCanvasEl.addEventListener('mousemove', (e) => this.handleSedHover(e));
    this.sedCanvasEl.addEventListener('mouseleave', () => {
      if (this.hoverFilter) {
        this.hoverFilter = null;
        this.drawSedPlot();
        this.updateSedReadout();
      }
    });

    if (typeof ResizeObserver !== 'undefined') {
      this.ro = new ResizeObserver(() => {
        if (!this.destroyed && this.openState) this.redrawAll();
      });
      this.ro.observe(this.bodyGridEl);
    }
  }

  private scheduleRedraw(): void {
    if (this.destroyed || !this.openState) return;
    if (this.redrawRafId !== null) return;
    if (typeof requestAnimationFrame !== 'function') {
      this.redrawAll();
      return;
    }
    this.redrawRafId = requestAnimationFrame(() => {
      this.redrawRafId = null;
      if (this.destroyed || !this.openState) return;
      this.redrawAll();
    });
  }

  private cancelScheduledRedraw(): void {
    if (this.redrawRafId !== null) {
      if (typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(this.redrawRafId);
      }
      this.redrawRafId = null;
    }
  }

  isOpen(): boolean {
    return this.openState;
  }

  open(): void {
    if (this.destroyed) return;
    (this._focusTrap ??= new ModalFocusTrap(this.el, { onEscape: () => this.close() })).activate();
    if (this.openState) return;
    this.openState = true;
    this.el.classList.add('open');
    this.el.setAttribute('aria-hidden', 'false');
    uisfx.play('popover-open');
    this.syncControls();
    this.applyTabLayout();
    const dialog = this.el.querySelector<HTMLElement>('[data-jwst-alma-dialog]');
    dialog?.focus({ preventScroll: true });

    if (!this.data) {
      this.pendingSedRefresh = false;
      void this.fetchFullAnalysis();
    } else if (this.pendingSedRefresh) {
      this.pendingSedRefresh = false;
      void this.fetchSedOnly();
    } else {
      this.scheduleRedraw();
    }
  }

  close(opts?: { silent?: boolean }): void {
    this.cancelScheduledRedraw();
    if (this.zDebounceTimer !== null) {
      window.clearTimeout(this.zDebounceTimer);
      this.zDebounceTimer = null;
      this.pendingSedRefresh = true;
    }
    if (this.sedAbortCtrl) {
      this.pendingSedRefresh = true;
    }
    this.reqSeq += 1;
    this.sedReqSeq += 1;
    this.fitsReqSeq += 1;
    this.abortCtrl?.abort();
    this.abortCtrl = null;
    this.sedAbortCtrl?.abort();
    this.sedAbortCtrl = null;
    this.fitsAbortCtrl?.abort();
    this.fitsAbortCtrl = null;
    this.downloadingFits = false;
    this._focusTrap?.deactivate({ restoreFocus: !opts?.silent });
    if (!this.openState) return;
    this.openState = false;
    this.el.classList.remove('open');
    this.el.setAttribute('aria-hidden', 'true');
    if (!opts?.silent) {
      uisfx.play('popover-close');
      this.opts.onClose?.();
    }
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.close({ silent: true });
    this.pendingSedRefresh = false;
    this._focusTrap?.destroy();
    this._focusTrap = null;
    this.unbindBackdropClick?.();
    this.unbindBackdropClick = null;
    this.ro?.disconnect();
    this.ro = null;
    this.unsubStore?.();
    this.unsubStore = null;
    this.data = null;
    this.linkedSpaxel = null;
    this.hoverFilter = null;
    this.hoverRadBin = null;
    this.cachedMapCanvas = null;
    this.cachedMapKey = '';
    this.el.remove();
  }

  private syncControls(): void {
    this.el.querySelectorAll<HTMLButtonElement>('[data-ja-dust]').forEach((b) => {
      const on = b.dataset.jaDust === this.dustLaw;
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', String(on));
    });
    this.el.querySelectorAll<HTMLButtonElement>('[data-ja-tab]').forEach((b) => {
      const on = b.dataset.jaTab === this.tabMode;
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', String(on));
    });
    this.el.querySelectorAll<HTMLButtonElement>('[data-ja-bpt]').forEach((b) => {
      const on = b.dataset.jaBpt === this.bptMode;
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', String(on));
    });
    this.el.querySelectorAll<HTMLButtonElement>('[data-ja-layer]').forEach((b) => {
      const on = b.dataset.jaLayer === this.mapLayer;
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', String(on));
    });
    this.el.querySelectorAll<HTMLButtonElement>('[data-ja-sedy]').forEach((b) => {
      const on = b.dataset.jaSedy === this.sedYAxis;
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', String(on));
    });
  }

  private applyTabLayout(): void {
    this.syncControls();
    if (!this.bodyGridEl) return;
    this.bodyGridEl.classList.remove('mode-overview', 'mode-bpt-map', 'mode-metallicity', 'mode-sed');
    const bptP = this.el.querySelector<HTMLElement>('[data-ja-panel="bpt"]');
    const mapP = this.el.querySelector<HTMLElement>('[data-ja-panel="map"]');
    const metP = this.el.querySelector<HTMLElement>('[data-ja-panel="metallicity"]');
    const sedP = this.el.querySelector<HTMLElement>('[data-ja-panel="sed"]');

    if (this.tabMode === 'overview') {
      this.bodyGridEl.classList.add('mode-overview');
      if (bptP) bptP.hidden = false;
      if (mapP) mapP.hidden = false;
      if (metP) metP.hidden = false;
      if (sedP) sedP.hidden = false;
      if (this.photTableWrapEl) this.photTableWrapEl.hidden = true;
    } else if (this.tabMode === 'bpt_map') {
      this.bodyGridEl.classList.add('mode-bpt-map');
      if (bptP) bptP.hidden = false;
      if (mapP) mapP.hidden = false;
      if (metP) metP.hidden = true;
      if (sedP) sedP.hidden = true;
      if (this.photTableWrapEl) this.photTableWrapEl.hidden = true;
    } else if (this.tabMode === 'metallicity') {
      this.bodyGridEl.classList.add('mode-metallicity');
      if (bptP) bptP.hidden = true;
      if (mapP) mapP.hidden = false;
      if (metP) metP.hidden = false;
      if (sedP) sedP.hidden = true;
      if (this.photTableWrapEl) this.photTableWrapEl.hidden = true;
    } else {
      this.bodyGridEl.classList.add('mode-sed');
      if (bptP) bptP.hidden = true;
      if (mapP) mapP.hidden = true;
      if (metP) metP.hidden = true;
      if (sedP) sedP.hidden = false;
      if (this.photTableWrapEl) this.photTableWrapEl.hidden = false;
    }
  }

  private setColdLoadingSkeletons(active: boolean): void {
    if (this.bptLoadingEl) {
      this.bptLoadingEl.hidden = !active;
      if (this.bptLoadingEl.style) {
        this.bptLoadingEl.style.display = active ? 'flex' : 'none';
      }
    }
    if (!this.data) {
      if (this.kpiStripEl) {
        this.kpiStripEl.innerHTML = active
          ? `<div style="grid-column: 1 / -1;">${renderSkeletonCardStack({
              label: 'Loading JWST and ALMA nebular KPIs',
              cards: [{ titleWidth: 38, lineWidths: [76], compact: true }],
            })}</div>`
          : '';
      }
      if (this.photTableBodyEl) {
        this.photTableBodyEl.innerHTML = active
          ? `<tr><td colspan="6">${renderSkeletonLines({
              label: 'Loading JWST and ALMA synthetic photometry',
              widths: [68, 84, 56],
            })}</td></tr>`
          : '';
      }
    }
  }

  private async fetchFullAnalysis(): Promise<void> {
    if (this.destroyed || !this.openState) return;
    this.pendingSedRefresh = false;
    this.abortCtrl?.abort();
    const ctrl = new AbortController();
    this.abortCtrl = ctrl;
    const seq = ++this.reqSeq;
    this.statusEl.textContent = 'Synthesizing…';
    if (!this.data) {
      this.setColdLoadingSkeletons(true);
    }

    try {
      const resp = await fetch(`${API_BASE}/api/nebular-sed/analyze`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          source: this.source,
          dust_law: this.dustLaw,
          redshift: clampRedshift(this.redshift, 0),
          size: 96,
        }),
        signal: ctrl.signal,
      });
      if (seq !== this.reqSeq || this.destroyed || !this.openState || ctrl.signal.aborted) return;
      if (!resp.ok) {
        const err = await resp.json().catch(() => null);
        throw new Error(extractHttpError(err, resp.status, resp.statusText));
      }
      const json: unknown = await resp.json();
      if (seq !== this.reqSeq || this.destroyed || !this.openState || ctrl.signal.aborted) return;
      if (!isValidFullResponse(json)) {
        throw new Error('Invalid nebular SED analysis payload');
      }
      this.data = json;
      this.setColdLoadingSkeletons(false);
      setLabRefusal(this.el, '.ja-kpi-strip, .ja-grid', null);
      this.cachedMapKey = '';
      this.linkedSpaxel = null;
      const nDet = Number.isFinite(json.bpt.fractions.n_detected) ? json.bpt.fractions.n_detected : 0;
      const elapsed = fmtFixed(json.elapsed_ms, 0, '?');
      this.statusEl.textContent = `${nDet} spaxels, ${elapsed} ms`;
      this.renderKpis();
      this.updateBptLegend();
      this.renderPhotometryTable();
      this.redrawAll();
    } catch (e) {
      if (ctrl.signal.aborted || (e instanceof Error && e.name === 'AbortError')) return;
      if (seq !== this.reqSeq || this.destroyed || !this.openState) return;
      this.setColdLoadingSkeletons(false);
      const msg = e instanceof Error ? e.message : String(e);
      this.data = null;
      setLabRefusal(this.el, '.ja-kpi-strip, .ja-grid', msg);
      this.statusEl.textContent = `Error: ${msg}`;
    } finally {
      if (this.abortCtrl === ctrl) {
        this.abortCtrl = null;
      }
    }
  }

  private async fetchSedOnly(): Promise<void> {
    if (this.destroyed || !this.openState) return;
    this.pendingSedRefresh = false;
    if (!this.data) {
      await this.fetchFullAnalysis();
      return;
    }
    this.sedAbortCtrl?.abort();
    const ctrl = new AbortController();
    this.sedAbortCtrl = ctrl;
    const seq = ++this.sedReqSeq;

    try {
      const resp = await fetch(`${API_BASE}/api/nebular/sed`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          source: this.source,
          dust_law: this.dustLaw,
          redshift: clampRedshift(this.redshift, 0),
        }),
        signal: ctrl.signal,
      });
      if (seq !== this.sedReqSeq || this.destroyed || !this.openState || ctrl.signal.aborted) return;
      if (!resp.ok) {
        const err = await resp.json().catch(() => null);
        if (seq !== this.sedReqSeq || this.destroyed || !this.openState || ctrl.signal.aborted) return;
        this.statusEl.textContent = `Error: ${extractHttpError(err, resp.status, resp.statusText)}`;
        return;
      }
      const sed: unknown = await resp.json();
      if (seq !== this.sedReqSeq || this.destroyed || !this.openState || ctrl.signal.aborted || !this.data) return;
      if (!isValidSedResult(sed)) {
        this.statusEl.textContent = 'Error: Invalid SED payload';
        return;
      }
      this.data.sed = sed;
      this.renderKpis();
      this.renderPhotometryTable();
      this.drawSedPlot();
      this.updateSedReadout();
    } catch (e) {
      if (ctrl.signal.aborted || (e instanceof Error && e.name === 'AbortError')) return;
      if (seq !== this.sedReqSeq || this.destroyed || !this.openState) return;
      const msg = e instanceof Error ? e.message : String(e);
      this.statusEl.textContent = `Error: ${msg}`;
    } finally {
      if (this.sedAbortCtrl === ctrl) {
        this.sedAbortCtrl = null;
      }
    }
  }

  private renderKpis(): void {
    if (!this.data) return;
    const { bpt, sed } = this.data;
    const frac = bpt.fractions;
    const met = bpt.metallicity;
    const filters = Array.isArray(sed.filters) ? sed.filters : [];
    const jwstF444 = filters.find((f) => f?.id === 'jwst_f444w');
    const almaB6 = filters.find((f) => f?.id === 'alma_b6');

    const pct = (v: number | null | undefined) =>
      v !== null && v !== undefined && Number.isFinite(v) ? `${(v * 100).toFixed(0)}%` : '--';
    const lIrLog =
      Number.isFinite(sed.l_ir_lsun) && sed.l_ir_lsun > 0
        ? Math.log10(Math.max(1, sed.l_ir_lsun)).toFixed(2)
        : null;

    const cards = [
      {
        label: formatMathHtml('$\\mathrm{SFR}_{\\mathrm{H}\\alpha}$ / $\\mathrm{SFR}_{\\mathrm{IR}}$'),
        val: `${fmtFixed(bpt.sfr_ha_msun_yr, 1)} / ${fmtFixed(sed.sfr_ir_msun_yr, 1)} M☉/yr`,
      },
      {
        label: formatMathHtml('Balmer $E(B-V)$ / $A_V$'),
        val: `${fmtFixed(bpt.median_ebv_mag, 2)} / ${fmtFixed(bpt.median_av_mag, 2)} mag`,
      },
      {
        label: 'BPT SF / Comp / AGN',
        val: `${pct(frac.f_sf)} / ${pct(frac.f_composite)} / ${pct(frac.f_agn_total)}`,
      },
      {
        label: formatMathHtml('$\\nabla_R Z$ (True / O3N2)'),
        val: `${fmtSignedFixed(met.slope_true_dex_kpc, 3)} / ${fmtSignedFixed(met.slope_o3n2_dex_kpc, 3)} dex/kpc`,
      },
      {
        label: formatMathHtml('$L_{\\mathrm{IR}}$ & IRX / $\\beta_{\\mathrm{UV}}$'),
        val: `${lIrLog ? formatMathHtml(`$10^{${lIrLog}}\\,L_\\odot$`) : '--'}, ${fmtSignedFixed(sed.irx_log10, 2)} / ${fmtFixed(sed.uv_beta_slope, 2)}`,
      },
      {
        label: 'JWST F444W / ALMA B6',
        val: `${jwstF444 && Number.isFinite(jwstF444.ab_mag) ? `${jwstF444.ab_mag.toFixed(1)} AB` : '--'}, ${almaB6 ? escapeHtml(formatFluxMjy(almaB6.flux_mjy)) : '--'}`,
      },
    ];

    this.kpiStripEl.innerHTML = cards
      .map(
        (c) => `
          <div class="ja-kpi-card">
            <span class="ja-kpi-label">${c.label}</span>
            <strong class="ja-kpi-val mono">${c.val}</strong>
          </div>
        `,
      )
      .join('');
  }

  private updateBptLegend(): void {
    if (!this.data) return;
    const isLight = store.get().theme === 'light';
    const f = this.bptMode === 'whan' ? this.data.bpt.whan_fractions : this.data.bpt.fractions;
    const items: Array<[number, string, number]> = [
      [1, 'SF', f.f_sf],
      [2, 'Composite', f.f_composite],
      [3, 'Seyfert', f.f_seyfert],
      [4, 'LINER', f.f_liner],
      [5, 'Retired', f.f_retired],
    ];
    this.bptLegendEl.innerHTML = items
      .filter(([, , val], idx) => idx < 4 || (Number.isFinite(val) && val > 0.005))
      .map(
        ([cls, label, val]) => `
          <span class="ja-legend-pill">
            <span class="ja-swatch" style="background:${bptClassColor(cls, isLight)}"></span>
            <span>${label}</span>
            <strong class="mono">${Number.isFinite(val) ? `${(val * 100).toFixed(0)}%` : '--'}</strong>
          </span>
        `,
      )
      .join('');
  }

  private renderPhotometryTable(): void {
    if (!this.data) return;
    const rows = Array.isArray(this.data.sed.filters) ? this.data.sed.filters : [];
    this.photTableBodyEl.innerHTML = rows
      .filter((f): f is SedFilterPhotometry => Boolean(f && typeof f === 'object'))
      .map((f) => {
        const inst = typeof f.instrument === 'string' ? f.instrument : '';
        const band = typeof f.band_name === 'string' ? f.band_name : '';
        const snr = Number.isFinite(f.snr_5sigma) ? f.snr_5sigma : NaN;
        const snrStr = !Number.isFinite(snr)
          ? '--'
          : snr >= 1000
            ? `${(snr / 1000).toFixed(1)}k`
            : snr >= 1
              ? snr.toFixed(1)
              : '< 1';
        const snrCls = Number.isFinite(snr) && snr >= 5 ? 'ja-snr-hi' : Number.isFinite(snr) && snr >= 1 ? 'ja-snr-mid' : 'ja-snr-lo';
        const lamStr = !Number.isFinite(f.lambda_eff_um)
          ? '--'
          : f.lambda_eff_um < 10
            ? f.lambda_eff_um.toFixed(2)
            : f.lambda_eff_um.toFixed(0);
        const abStr = !Number.isFinite(f.ab_mag) ? '--' : f.ab_mag < 90 ? f.ab_mag.toFixed(2) : '> 45';
        return `
          <tr>
            <td>${escapeHtml(inst)}</td>
            <td class="mono">${escapeHtml(band)}</td>
            <td class="mono">${lamStr}</td>
            <td class="mono">${escapeHtml(formatFluxMjy(f.flux_mjy))}</td>
            <td class="mono">${abStr}</td>
            <td class="mono ${snrCls}">${escapeHtml(snrStr)}</td>
          </tr>
        `;
      })
      .join('');
  }

  private redrawAll(): void {
    this.drawBptDiagram();
    this.drawMap();
    this.drawMetallicityPlot();
    this.drawSedPlot();
  }

  private setupCanvas(canvas: HTMLCanvasElement): { ctx: CanvasRenderingContext2D; w: number; h: number } | null {
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    if (!Number.isFinite(rect.width) || !Number.isFinite(rect.height) || rect.width < 12 || rect.height < 12) return null;
    const dpr = Math.min(Math.max(window.devicePixelRatio || 1, 1), 2);
    const pw = Math.round(rect.width * dpr);
    const ph = Math.round(rect.height * dpr);
    if (canvas.width !== pw || canvas.height !== ph) {
      canvas.width = pw;
      canvas.height = ph;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { ctx, w: rect.width, h: rect.height };
  }

  private drawBptDiagram(): void {
    const prep = this.setupCanvas(this.bptCanvasEl);
    if (!prep) return;
    const { ctx, w, h } = prep;
    const isLight = store.get().theme === 'light';

    ctx.fillStyle = isLight ? '#fafaf6' : '#08090e';
    ctx.fillRect(0, 0, w, h);

    if (!this.data) {
      return;
    }

    const { bpt } = this.data;
    const padL = 46;
    const padR = 14;
    const padT = 14;
    const padB = 34;
    const pw = Math.max(40, w - padL - padR);
    const ph = Math.max(40, h - padT - padB);

    let xMin = -1.45;
    let xMax = 0.55;
    let yMin = -1.15;
    let yMax = 1.35;
    let xLabel = 'log([N II]/Hα)';
    let yLabel = 'log([O III]/Hβ)';

    if (this.bptMode === 'sii') {
      xMin = -1.35;
      xMax = 0.45;
      xLabel = 'log([S II]/Hα)';
    } else if (this.bptMode === 'oi') {
      xMin = -2.35;
      xMax = -0.10;
      xLabel = 'log([O I]/Hα)';
    } else if (this.bptMode === 'whan') {
      xMin = -1.45;
      xMax = 0.55;
      yMin = -0.2;
      yMax = 2.8;
      xLabel = 'log([N II]/Hα)';
      yLabel = 'log EW(Hα) [Å]';
    }

    this.bptPlotBox = { x: padL, y: padT, w: pw, h: ph, xMin, xMax, yMin, yMax };

    const toX = (xv: number) => padL + ((xv - xMin) / (xMax - xMin)) * pw;
    const toY = (yv: number) => padT + (1 - (yv - yMin) / (yMax - yMin)) * ph;

    // Gridlines
    ctx.strokeStyle = isLight ? 'rgba(17,19,24,0.09)' : 'rgba(255,255,255,0.08)';
    ctx.lineWidth = 1;
    const xStep = this.bptMode === 'oi' ? 0.5 : 0.4;
    for (let xv = Math.ceil(xMin / xStep) * xStep; xv <= xMax + 1e-6; xv += xStep) {
      const gx = toX(xv);
      ctx.beginPath();
      ctx.moveTo(gx, padT);
      ctx.lineTo(gx, padT + ph);
      ctx.stroke();
    }
    const yStep = 0.5;
    for (let yv = Math.ceil(yMin / yStep) * yStep; yv <= yMax + 1e-6; yv += yStep) {
      const gy = toY(yv);
      ctx.beginPath();
      ctx.moveTo(padL, gy);
      ctx.lineTo(padL + pw, gy);
      ctx.stroke();
    }

    // Clip to plot area for spaxels and curves
    ctx.save();
    ctx.beginPath();
    ctx.rect(padL, padT, pw, ph);
    ctx.clip();

    // Spaxel points
    for (const sp of bpt.spaxels) {
      if (!sp || typeof sp !== 'object') continue;
      const xv =
        this.bptMode === 'sii'
          ? sp.log_sii_ha
          : this.bptMode === 'oi'
            ? sp.log_oi_ha
            : sp.log_nii_ha;
      const yv =
        this.bptMode === 'whan'
          ? Number.isFinite(sp.ew_ha_ang)
            ? Math.log10(Math.max(0.1, sp.ew_ha_ang))
            : NaN
          : sp.log_oiii_hb;
      if (!Number.isFinite(xv) || !Number.isFinite(yv)) continue;
      const px = toX(xv);
      const py = toY(yv);
      const cls = this.bptMode === 'whan' ? sp.whan_class : sp.bpt_class;
      ctx.fillStyle = bptClassColor(cls, isLight);
      ctx.globalAlpha = 0.72;
      ctx.beginPath();
      ctx.arc(px, py, 2.2, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1.0;

    // Exact Demarcation Curves
    const drawCurve = (pts: BptCurvePoint[], color: string, dash: number[], width = 1.7) => {
      if (!Array.isArray(pts) || pts.length < 2) return;
      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.setLineDash(dash);
      ctx.beginPath();
      let started = false;
      for (const p of pts) {
        if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) {
          started = false;
          continue;
        }
        const px = toX(p.x);
        const py = toY(p.y);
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

    const goldCol = isLight ? '#9a6508' : '#f2cf80';
    const sfCol = isLight ? '#047857' : '#34d399';
    const agnSplitCol = isLight ? '#6d28d9' : '#c084fc';

    if (this.bptMode === 'nii') {
      drawCurve(bpt.curves?.kauffmann03_nii ?? [], sfCol, [5, 3], 1.6);
      drawCurve(bpt.curves?.kewley01_nii ?? [], goldCol, [], 1.8);
      drawCurve(bpt.curves?.schawinski07_nii ?? [], agnSplitCol, [2, 3], 1.5);
    } else if (this.bptMode === 'sii') {
      drawCurve(bpt.curves?.kewley01_sii ?? [], goldCol, [], 1.8);
      drawCurve(bpt.curves?.kewley06_sii ?? [], agnSplitCol, [3, 3], 1.6);
    } else if (this.bptMode === 'oi') {
      drawCurve(bpt.curves?.kewley01_oi ?? [], goldCol, [], 1.8);
      drawCurve(bpt.curves?.kewley06_oi ?? [], agnSplitCol, [3, 3], 1.6);
    } else {
      // Cid Fernandes+11 WHAN boundaries
      drawCurve(
        [
          { x: xMin, y: Math.log10(3.0) },
          { x: xMax, y: Math.log10(3.0) },
        ],
        isLight ? '#475569' : '#94a3b8',
        [4, 3],
        1.5,
      );
      drawCurve(
        [
          { x: -0.4, y: Math.log10(3.0) },
          { x: -0.4, y: yMax },
        ],
        sfCol,
        [],
        1.7,
      );
      drawCurve(
        [
          { x: -0.4, y: Math.log10(6.0) },
          { x: xMax, y: Math.log10(6.0) },
        ],
        goldCol,
        [3, 3],
        1.6,
      );
    }

    // Region annotations inside plot
    ctx.font = `600 9.5px ${UI_SANS}`;
    ctx.fillStyle = isLight ? 'rgba(17,19,24,0.68)' : 'rgba(244,245,247,0.72)';
    if (this.bptMode === 'nii') {
      ctx.textAlign = 'left';
      ctx.fillText('SF (Ka03)', padL + 8, padT + ph - 10);
      ctx.textAlign = 'right';
      ctx.fillText('Seyfert', padL + pw - 8, padT + 16);
      ctx.fillText('LINER', padL + pw - 8, padT + ph - 24);
      ctx.textAlign = 'center';
      ctx.fillText('Comp', toX(-0.08), padT + ph - 10);
    } else if (this.bptMode === 'whan') {
      ctx.textAlign = 'left';
      ctx.fillText('SF', padL + 8, padT + 16);
      ctx.fillText('Retired (< 3 Å)', padL + 8, toY(Math.log10(1.4)));
      ctx.textAlign = 'right';
      ctx.fillText('sAGN (> 6 Å)', padL + pw - 8, padT + 16);
      ctx.fillText('wAGN', padL + pw - 8, toY(Math.log10(4.2)));
    } else {
      ctx.textAlign = 'left';
      ctx.fillText('H II / SF (Ke01)', padL + 8, padT + ph - 10);
      ctx.textAlign = 'right';
      ctx.fillText('Seyfert', padL + pw - 8, padT + 16);
      ctx.fillText('LINER', padL + pw - 8, padT + ph - 18);
    }

    // Highlight linked spaxel ring
    if (this.linkedSpaxel) {
      const sp = this.linkedSpaxel;
      const xv =
        this.bptMode === 'sii'
          ? sp.log_sii_ha
          : this.bptMode === 'oi'
            ? sp.log_oi_ha
            : sp.log_nii_ha;
      const yv =
        this.bptMode === 'whan'
          ? Number.isFinite(sp.ew_ha_ang)
            ? Math.log10(Math.max(0.1, sp.ew_ha_ang))
            : NaN
          : sp.log_oiii_hb;
      if (Number.isFinite(xv) && Number.isFinite(yv)) {
        const lx = toX(xv);
        const ly = toY(yv);
        ctx.strokeStyle = isLight ? '#111318' : '#ffffff';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(lx, ly, 6.5, 0, Math.PI * 2);
        ctx.stroke();
        ctx.fillStyle = goldCol;
        ctx.beginPath();
        ctx.arc(lx, ly, 3.0, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.restore();

    // Frame & Ticks
    ctx.strokeStyle = isLight ? 'rgba(17,19,24,0.28)' : 'rgba(255,255,255,0.24)';
    ctx.lineWidth = 1;
    ctx.strokeRect(padL, padT, pw, ph);

    const tickCol = isLight ? '#2c313c' : '#c0c6d2';
    ctx.fillStyle = tickCol;
    ctx.font = `10px ${UI_SANS}`;
    ctx.textAlign = 'center';
    for (let xv = Math.ceil(xMin / xStep) * xStep; xv <= xMax + 1e-6; xv += xStep) {
      ctx.fillText(xv.toFixed(1), toX(xv), padT + ph + 13);
    }
    ctx.textAlign = 'right';
    for (let yv = Math.ceil(yMin / yStep) * yStep; yv <= yMax + 1e-6; yv += yStep) {
      ctx.fillText(yv.toFixed(1), padL - 5, toY(yv) + 3.5);
    }

    drawMathText(ctx, xLabel, padL + pw / 2, h - 5, {
      size: 10.5,
      color: isLight ? '#111318' : '#e4e7ee',
      align: 'center',
    });
    ctx.save();
    ctx.translate(12, padT + ph / 2);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, yLabel, 0, 0, {
      size: 10.5,
      color: isLight ? '#111318' : '#e4e7ee',
      align: 'center',
    });
    ctx.restore();
  }

  private buildCachedMapCanvas(): void {
    if (!this.data) return;
    const { bpt } = this.data;
    const isLight = store.get().theme === 'light';
    const cvd = store.get().colorblindSafe;
    const key = `${bpt.snapshot_name}|${bpt.size}|${this.mapLayer}|${isLight}|${cvd}|${bpt.dust_law}`;
    if (key === this.cachedMapKey && this.cachedMapCanvas) return;

    const sz = bpt.size;
    if (!Number.isInteger(sz) || sz <= 0 || sz > 2048) return;
    const off = document.createElement('canvas');
    off.width = sz;
    off.height = sz;
    const octx = off.getContext('2d');
    if (!octx) return;
    const img = octx.createImageData(sz, sz);

    let lo = 0;
    let hi = 1;
    let label = 'log SB(Hα)';

    if (this.mapLayer === 'ha') {
      const vals = (Array.isArray(bpt.map_ha) ? bpt.map_ha : [])
        .filter((v) => Number.isFinite(v) && v > 0)
        .map((v) => Math.log10(v));
      vals.sort((a, b) => a - b);
      lo = vals.length ? vals[Math.floor(vals.length * 0.05)] : -18;
      hi = vals.length ? vals[Math.floor(vals.length * 0.99)] : -14;
      if (!Number.isFinite(lo) || !Number.isFinite(hi) || hi - lo < 0.5) hi = (Number.isFinite(lo) ? lo : -18) + 2.0;
      label = 'log SB(Hα)';
    } else if (this.mapLayer === 'ebv') {
      const vals = (Array.isArray(bpt.map_ebv) ? bpt.map_ebv : []).filter((v) => Number.isFinite(v) && v > 0);
      vals.sort((a, b) => a - b);
      lo = 0.0;
      hi = vals.length ? Math.max(0.4, vals[Math.floor(vals.length * 0.98)]) : 1.0;
      label = 'E(B-V) [mag]';
    } else if (this.mapLayer === 'oiii_hb') {
      lo = -1.0;
      hi = 1.1;
      label = 'log([O III]/Hβ)';
    } else if (this.mapLayer === 'oh_true') {
      lo = 8.15;
      hi = 9.0;
      label = '12 + log(O/H)';
    } else {
      lo = 1;
      hi = 5;
      label = 'BPT Class';
    }

    const bgRgb: [number, number, number] = isLight ? [238, 238, 232] : [9, 11, 17];
    const cmap = cvd
      ? CMAP_CIVIDIS
      : this.mapLayer === 'ebv'
        ? CMAP_PLASMA
        : this.mapLayer === 'oh_true' || this.mapLayer === 'oiii_hb'
          ? CMAP_VIRIDIS
          : CMAP_INFERNO;

    for (let y = 0; y < sz; y++) {
      // Flip Y so north/positive-y is up
      const srcY = sz - 1 - y;
      for (let x = 0; x < sz; x++) {
        const idx = srcY * sz + x;
        const p = (y * sz + x) * 4;
        const cls = bpt.map_bpt_class?.[idx] ?? 0;
        let rgb: [number, number, number] = bgRgb;

        if (cls > 0) {
          if (this.mapLayer === 'bpt_class') {
            rgb = bptClassRgb(cls, isLight);
          } else {
            let val: number | null = 0;
            if (this.mapLayer === 'ha') {
              const ha = bpt.map_ha?.[idx];
              val = ha !== undefined && Number.isFinite(ha) && ha > 0 ? Math.log10(ha) : lo;
            } else if (this.mapLayer === 'ebv') {
              val = bpt.map_ebv?.[idx] ?? null;
            } else if (this.mapLayer === 'oiii_hb') {
              val = bpt.map_log_oiii_hb?.[idx] ?? null;
            } else {
              val = bpt.map_oh_true?.[idx] ?? null;
            }
            if (val !== null && Number.isFinite(val)) {
              const t = (val - lo) / Math.max(1e-6, hi - lo);
              rgb = sampleRgb(cmap, t);
            }
          }
        }
        img.data[p] = rgb[0];
        img.data[p + 1] = rgb[1];
        img.data[p + 2] = rgb[2];
        img.data[p + 3] = 255;
      }
    }
    octx.putImageData(img, 0, 0);
    this.cachedMapCanvas = off;
    this.cachedMapKey = key;
    this.cachedMapRange = { lo, hi, label };
  }

  private drawMap(): void {
    const prep = this.setupCanvas(this.mapCanvasEl);
    if (!prep) return;
    const { ctx, w, h } = prep;
    const isLight = store.get().theme === 'light';

    ctx.fillStyle = isLight ? '#fafaf6' : '#08090e';
    ctx.fillRect(0, 0, w, h);

    if (!this.data) return;
    this.buildCachedMapCanvas();
    if (!this.cachedMapCanvas) return;

    const { bpt } = this.data;
    const cbW = 54;
    const pad = 12;
    const side = Math.max(40, Math.min(w - cbW - pad * 2, h - pad * 2));
    const mx = Math.round((w - cbW - side) * 0.5);
    const my = Math.round((h - side) * 0.5);
    this.mapPlotBox = { x: mx, y: my, w: side, h: side };

    ctx.imageSmoothingEnabled = this.mapLayer !== 'bpt_class';
    ctx.drawImage(this.cachedMapCanvas, mx, my, side, side);

    // Subtle border
    ctx.strokeStyle = isLight ? 'rgba(17,19,24,0.28)' : 'rgba(255,255,255,0.24)';
    ctx.lineWidth = 1;
    ctx.strokeRect(mx, my, side, side);

    // Physical kpc scalebar
    if (Number.isFinite(bpt.half_extent_kpc) && bpt.half_extent_kpc > 0) {
      const scaleKpc = bpt.half_extent_kpc >= 14 ? 5 : 2;
      const barPx = (scaleKpc / (2 * bpt.half_extent_kpc)) * side;
      const bx = mx + 10;
      const by = my + side - 12;
      ctx.fillStyle = isLight ? 'rgba(250,250,246,0.82)' : 'rgba(8,9,14,0.72)';
      ctx.fillRect(bx - 4, by - 14, Math.max(barPx + 8, 42), 19);
      ctx.strokeStyle = isLight ? '#111318' : '#f4f5f7';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(bx, by);
      ctx.lineTo(bx + barPx, by);
      ctx.stroke();
      ctx.fillStyle = isLight ? '#111318' : '#f4f5f7';
      ctx.font = `600 9.5px ${UI_SANS}`;
      ctx.textAlign = 'left';
      ctx.fillText(`${scaleKpc} kpc`, bx, by - 4);
    }

    // Central SMBH crosshair
    const cx = mx + side * 0.5;
    const cy = my + side * 0.5;
    ctx.strokeStyle = isLight ? 'rgba(17,19,24,0.55)' : 'rgba(242,207,128,0.65)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(cx - 5, cy);
    ctx.lineTo(cx + 5, cy);
    ctx.moveTo(cx, cy - 5);
    ctx.lineTo(cx, cy + 5);
    ctx.stroke();

    // Linked spaxel crosshair from BPT or map hover
    if (this.linkedSpaxel && Number.isFinite(bpt.size) && bpt.size > 0) {
      const sp = this.linkedSpaxel;
      if (Number.isFinite(sp.x_pix) && Number.isFinite(sp.y_pix)) {
        const sx = mx + ((sp.x_pix + 0.5) / bpt.size) * side;
        const sy = my + ((bpt.size - 0.5 - sp.y_pix) / bpt.size) * side;
        ctx.strokeStyle = isLight ? '#111318' : '#ffffff';
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.arc(sx, sy, 6, 0, Math.PI * 2);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(sx - 10, sy);
        ctx.lineTo(sx + 10, sy);
        ctx.moveTo(sx, sy - 10);
        ctx.lineTo(sx, sy + 10);
        ctx.stroke();
      }
    }

    // Colorbar on right
    const barX = mx + side + 10;
    const barW = 10;
    const barY = my + 10;
    const barH = Math.max(30, side - 20);
    const cvd = store.get().colorblindSafe;

    if (this.mapLayer === 'bpt_class') {
      const classes = [
        [1, 'SF'],
        [2, 'Comp'],
        [3, 'Seyf'],
        [4, 'LINER'],
      ] as const;
      const stepH = barH / classes.length;
      classes.forEach(([c, lbl], i) => {
        ctx.fillStyle = bptClassColor(c, isLight);
        ctx.fillRect(barX, barY + i * stepH + 2, barW, stepH - 4);
        ctx.fillStyle = isLight ? '#2c313c' : '#c0c6d2';
        ctx.font = `9.5px ${UI_SANS}`;
        ctx.textAlign = 'left';
        ctx.fillText(lbl, barX + barW + 4, barY + (i + 0.5) * stepH + 3);
      });
    } else {
      const cmap = cvd
        ? CMAP_CIVIDIS
        : this.mapLayer === 'ebv'
          ? CMAP_PLASMA
          : this.mapLayer === 'oh_true' || this.mapLayer === 'oiii_hb'
            ? CMAP_VIRIDIS
            : CMAP_INFERNO;
      for (let i = 0; i < barH; i++) {
        const t = 1 - i / Math.max(1, barH - 1);
        const [r, g, b] = sampleRgb(cmap, t);
        ctx.fillStyle = `rgb(${r},${g},${b})`;
        ctx.fillRect(barX, barY + i, barW, 1.5);
      }
      ctx.strokeStyle = isLight ? 'rgba(17,19,24,0.28)' : 'rgba(255,255,255,0.25)';
      ctx.strokeRect(barX, barY, barW, barH);
      ctx.fillStyle = isLight ? '#2c313c' : '#c0c6d2';
      ctx.font = `9.5px ${UI_SANS}`;
      ctx.textAlign = 'left';
      ctx.fillText(fmtFixed(this.cachedMapRange.hi, 1), barX + barW + 4, barY + 8);
      ctx.fillText(
        fmtFixed((this.cachedMapRange.lo + this.cachedMapRange.hi) * 0.5, 1),
        barX + barW + 4,
        barY + barH * 0.5 + 3,
      );
      ctx.fillText(fmtFixed(this.cachedMapRange.lo, 1), barX + barW + 4, barY + barH);
    }
  }

  private drawMetallicityPlot(): void {
    const prep = this.setupCanvas(this.metalCanvasEl);
    if (!prep) return;
    const { ctx, w, h } = prep;
    const isLight = store.get().theme === 'light';

    ctx.fillStyle = isLight ? '#fafaf6' : '#08090e';
    ctx.fillRect(0, 0, w, h);

    if (!this.data || this.data.bpt.metallicity.bins.length === 0) return;
    const met = this.data.bpt.metallicity;
    const bins = met.bins;

    const padL = 48;
    const padR = 16;
    const padT = 18;
    const padB = 34;
    const pw = Math.max(40, w - padL - padR);
    const ph = Math.max(40, h - padT - padB);

    const lastBin = bins[bins.length - 1];
    const lastR = lastBin ? lastBin.r_kpc : NaN;
    const rMax = Math.max(2.0, Number.isFinite(lastR) ? lastR * 1.06 : 16.0);
    let yMin = 8.05;
    let yMax = 9.08;
    for (const b of bins) {
      if (!b || typeof b !== 'object') continue;
      const candidates = [
        b.oh_true - b.oh_true_std,
        b.oh_true + b.oh_true_std,
        b.oh_n2,
        b.oh_o3n2,
        b.oh_r23,
      ].filter((v) => Number.isFinite(v));
      if (candidates.length === 0) continue;
      const lo = Math.min(...candidates);
      const hi = Math.max(...candidates);
      if (lo < yMin) yMin = Math.floor(lo * 10) / 10 - 0.05;
      if (hi > yMax) yMax = Math.ceil(hi * 10) / 10 + 0.05;
    }
    if (yMax - yMin < 0.05) yMax = yMin + 1.0;

    this.metalPlotBox = { x: padL, y: padT, w: pw, h: ph, rMax };

    const toX = (r: number) => padL + (r / rMax) * pw;
    const toY = (oh: number) => padT + (1 - (oh - yMin) / (yMax - yMin)) * ph;

    // Grid
    ctx.strokeStyle = isLight ? 'rgba(17,19,24,0.09)' : 'rgba(255,255,255,0.08)';
    ctx.lineWidth = 1;
    const rStep = rMax > 12 ? 4 : 2;
    for (let rv = 0; rv <= rMax + 1e-6; rv += rStep) {
      const gx = toX(rv);
      ctx.beginPath();
      ctx.moveTo(gx, padT);
      ctx.lineTo(gx, padT + ph);
      ctx.stroke();
    }
    for (let yv = Math.ceil(yMin * 5) / 5; yv <= yMax + 1e-6; yv += 0.2) {
      const gy = toY(yv);
      ctx.beginPath();
      ctx.moveTo(padL, gy);
      ctx.lineTo(padL + pw, gy);
      ctx.stroke();
    }

    // Solar reference line 8.69
    const ySolar = toY(8.69);
    if (ySolar >= padT && ySolar <= padT + ph) {
      ctx.save();
      ctx.strokeStyle = isLight ? 'rgba(17,19,24,0.28)' : 'rgba(255,255,255,0.28)';
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(padL, ySolar);
      ctx.lineTo(padL + pw, ySolar);
      ctx.stroke();
      ctx.fillStyle = isLight ? '#4b515e' : '#9299a8';
      ctx.font = `9px ${UI_SANS}`;
      ctx.textAlign = 'right';
      ctx.fillText('Solar (8.69)', padL + pw - 4, ySolar - 3);
      ctx.restore();
    }

    // ±1σ shaded band around True O/H
    const bandBins = bins.filter(
      (b) => b && typeof b === 'object' && Number.isFinite(b.r_kpc) && Number.isFinite(b.oh_true) && Number.isFinite(b.oh_true_std),
    );
    if (bandBins.length >= 2) {
      ctx.save();
      ctx.beginPath();
      bandBins.forEach((b, i) => {
        const px = toX(b.r_kpc);
        const py = toY(b.oh_true + b.oh_true_std);
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      for (let i = bandBins.length - 1; i >= 0; i--) {
        const b = bandBins[i];
        ctx.lineTo(toX(b.r_kpc), toY(b.oh_true - b.oh_true_std));
      }
      ctx.closePath();
      ctx.fillStyle = isLight ? 'rgba(2,132,199,0.14)' : 'rgba(56,189,248,0.16)';
      ctx.fill();
      ctx.restore();
    }

    const drawSeries = (getter: (b: MetallicityRadialBin) => number, color: string, dash: number[], width: number) => {
      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.setLineDash(dash);
      ctx.beginPath();
      let started = false;
      for (const b of bins) {
        if (!b || typeof b !== 'object') continue;
        const yVal = getter(b);
        if (!Number.isFinite(b.r_kpc) || !Number.isFinite(yVal)) {
          started = false;
          continue;
        }
        const px = toX(b.r_kpc);
        const py = toY(yVal);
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

    const colTrue = isLight ? '#0284c7' : '#38bdf8';
    const colO3N2 = isLight ? '#b45309' : '#fbbf24';
    const colN2 = isLight ? '#be123c' : '#fb7185';
    const colR23 = isLight ? '#6d28d9' : '#a78bfa';

    drawSeries((b) => b.oh_r23, colR23, [6, 3, 2, 3], 1.4);
    drawSeries((b) => b.oh_n2, colN2, [2, 3], 1.6);
    drawSeries((b) => b.oh_o3n2, colO3N2, [5, 3], 1.8);
    drawSeries((b) => b.oh_true, colTrue, [], 2.2);

    // Points on True series
    ctx.fillStyle = colTrue;
    for (const b of bins) {
      if (!b || typeof b !== 'object' || !Number.isFinite(b.r_kpc) || !Number.isFinite(b.oh_true)) continue;
      ctx.beginPath();
      ctx.arc(toX(b.r_kpc), toY(b.oh_true), 2.8, 0, Math.PI * 2);
      ctx.fill();
    }

    // Hover marker
    if (this.hoverRadBin && Number.isFinite(this.hoverRadBin.r_kpc)) {
      const hx = toX(this.hoverRadBin.r_kpc);
      ctx.strokeStyle = isLight ? 'rgba(17,19,24,0.35)' : 'rgba(255,255,255,0.45)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(hx, padT);
      ctx.lineTo(hx, padT + ph);
      ctx.stroke();
    }

    // Compact legend & slope badge
    const legItems: Array<[string, string]> = [
      ['True', colTrue],
      ['O3N2', colO3N2],
      ['N2', colN2],
      ['R23', colR23],
    ];
    let lx = padL + 8;
    const ly = padT + 12;
    ctx.font = `600 9.5px ${UI_SANS}`;
    for (const [name, col] of legItems) {
      ctx.fillStyle = col;
      ctx.fillRect(lx, ly - 6, 10, 3);
      ctx.fillStyle = isLight ? '#2c313c' : '#d2d7e2';
      ctx.textAlign = 'left';
      ctx.fillText(name, lx + 13, ly - 1);
      lx += 13 + ctx.measureText(name).width + 10;
    }

    drawMathText(
      ctx,
      `∇_R Z = ${fmtFixed(met.slope_true_dex_kpc, 3)} dex kpc^-1 (${fmtFixed(met.slope_true_dex_re, 2)} dex R_e^-1)`,
      padL + pw - 6,
      padT + ph - 8,
      {
        size: 9.5,
        color: isLight ? '#111318' : '#e4e7ee',
        align: 'right',
      },
    );

    // Axes & ticks
    ctx.strokeStyle = isLight ? 'rgba(17,19,24,0.28)' : 'rgba(255,255,255,0.24)';
    ctx.lineWidth = 1;
    ctx.strokeRect(padL, padT, pw, ph);

    ctx.fillStyle = isLight ? '#2c313c' : '#c0c6d2';
    ctx.font = `10px ${UI_SANS}`;
    ctx.textAlign = 'center';
    for (let rv = 0; rv <= rMax + 1e-6; rv += rStep) {
      ctx.fillText(rv.toFixed(0), toX(rv), padT + ph + 13);
    }
    ctx.textAlign = 'right';
    for (let yv = Math.ceil(yMin * 5) / 5; yv <= yMax + 1e-6; yv += 0.2) {
      ctx.fillText(yv.toFixed(1), padL - 5, toY(yv) + 3.5);
    }

    drawMathText(ctx, 'Galactocentric Radius R [kpc]', padL + pw / 2, h - 5, {
      size: 10.5,
      color: isLight ? '#111318' : '#e4e7ee',
      align: 'center',
    });
    ctx.save();
    ctx.translate(12, padT + ph / 2);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, '12 + log(O/H)', 0, 0, {
      size: 10.5,
      color: isLight ? '#111318' : '#e4e7ee',
      align: 'center',
    });
    ctx.restore();
  }

  private drawSedPlot(): void {
    const prep = this.setupCanvas(this.sedCanvasEl);
    if (!prep) return;
    const { ctx, w, h } = prep;
    const isLight = store.get().theme === 'light';

    ctx.fillStyle = isLight ? '#fafaf6' : '#08090e';
    ctx.fillRect(0, 0, w, h);

    if (!this.data) return;
    const { sed } = this.data;

    const padL = 62;
    const padR = 14;
    const padT = 18;
    const padB = 34;
    const pw = Math.max(40, w - padL - padR);
    const ph = Math.max(40, h - padT - padB);

    const logLMin = -1.0; // 0.1 um
    const logLMax = 3.65; // ~4500 um

    const isFnu = this.sedYAxis === 'fnu_mjy';
    const lamObs = Array.isArray(sed.lambda_obs_um) ? sed.lambda_obs_um : [];
    const totArr = isFnu
      ? (Array.isArray(sed.fnu_total_mjy) ? sed.fnu_total_mjy : [])
      : (Array.isArray(sed.nu_fnu_total_cgs) ? sed.nu_fnu_total_cgs : []);
    let peakLog = -30;
    const nTot = Math.min(lamObs.length, totArr.length);
    for (let i = 0; i < nTot; i++) {
      const lam = lamObs[i];
      const val = totArr[i];
      if (Number.isFinite(lam) && lam >= 0.1 && lam <= 4500 && Number.isFinite(val) && val > 0) {
        const lv = Math.log10(val);
        if (lv > peakLog) peakLog = lv;
      }
    }
    if (!Number.isFinite(peakLog) || peakLog < -28) peakLog = isFnu ? 1 : -11;
    const logYMax = Math.ceil(peakLog) + 0.45;
    const logYMin = logYMax - 5.2;

    this.sedPlotBox = { x: padL, y: padT, w: pw, h: ph, logLMin, logLMax, logYMin, logYMax };

    const toX = (lamUm: number) =>
      padL + ((Math.log10(Math.max(0.05, lamUm)) - logLMin) / (logLMax - logLMin)) * pw;
    const toY = (val: number) =>
      padT + (1 - (Math.log10(Math.max(1e-35, val)) - logYMin) / (logYMax - logYMin)) * ph;

    ctx.save();
    ctx.beginPath();
    ctx.rect(padL, padT, pw, ph);
    ctx.clip();

    // Shaded observatory passband zones: JWST NIRCam, JWST MIRI, ALMA Bands 8-3
    const zones: Array<[number, number, string, string]> = [
      [1.0, 5.0, 'NIRCam', isLight ? 'rgba(2,132,199,0.10)' : 'rgba(56,189,248,0.10)'],
      [6.5, 25.0, 'MIRI', isLight ? 'rgba(180,83,9,0.10)' : 'rgba(251,191,36,0.10)'],
      [600.0, 3500.0, 'ALMA B8–B3', isLight ? 'rgba(190,18,60,0.10)' : 'rgba(251,113,133,0.10)'],
    ];
    for (const [l0, l1, label, bg] of zones) {
      const x0 = toX(l0);
      const x1 = toX(l1);
      ctx.fillStyle = bg;
      ctx.fillRect(x0, padT, x1 - x0, ph);
      ctx.fillStyle = isLight ? 'rgba(17,19,24,0.62)' : 'rgba(244,245,247,0.66)';
      ctx.font = `600 9px ${UI_SANS}`;
      ctx.textAlign = 'center';
      ctx.fillText(label, (x0 + x1) * 0.5, padT + ph - 6);
    }

    // Gridlines (decades in wavelength)
    ctx.strokeStyle = isLight ? 'rgba(17,19,24,0.09)' : 'rgba(255,255,255,0.08)';
    ctx.lineWidth = 1;
    for (const dec of [-1, 0, 1, 2, 3]) {
      const gx = toX(Math.pow(10, dec));
      ctx.beginPath();
      ctx.moveTo(gx, padT);
      ctx.lineTo(gx, padT + ph);
      ctx.stroke();
    }
    for (let dy = Math.ceil(logYMin); dy <= Math.floor(logYMax); dy++) {
      const gy = padT + (1 - (dy - logYMin) / (logYMax - logYMin)) * ph;
      ctx.beginPath();
      ctx.moveTo(padL, gy);
      ctx.lineTo(padL + pw, gy);
      ctx.stroke();
    }

    // Draw SED component curves
    const drawSedCurve = (arr: number[] | undefined, color: string, dash: number[], width: number) => {
      if (!Array.isArray(arr)) return;
      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.setLineDash(dash);
      ctx.beginPath();
      let started = false;
      const nPts = Math.min(lamObs.length, arr.length);
      for (let i = 0; i < nPts; i++) {
        const lam = lamObs[i];
        const val = arr[i];
        if (!Number.isFinite(lam) || lam <= 0 || !Number.isFinite(val) || val <= Math.pow(10, logYMin - 0.5)) {
          started = false;
          continue;
        }
        const px = toX(lam);
        const py = toY(val);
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

    if (isFnu) {
      drawSedCurve(sed.fnu_stellar_att_mjy, isLight ? '#0284c7' : '#38bdf8', [4, 3], 1.4);
      drawSedCurve(sed.fnu_dust_mjy, isLight ? '#be123c' : '#fb7185', [5, 3], 1.5);
      drawSedCurve(sed.fnu_total_mjy, isLight ? '#111318' : '#f4f5f7', [], 2.0);
    } else {
      drawSedCurve(sed.nu_fnu_stellar_unatt_cgs, isLight ? 'rgba(79,70,229,0.55)' : 'rgba(129,140,248,0.55)', [3, 3], 1.2);
      drawSedCurve(sed.nu_fnu_stellar_att_cgs, isLight ? '#0284c7' : '#38bdf8', [], 1.4);
      drawSedCurve(sed.nu_fnu_warm_pah_cgs, isLight ? '#b45309' : '#fbbf24', [], 1.3);
      drawSedCurve(sed.nu_fnu_cold_dust_cgs, isLight ? '#be123c' : '#fb7185', [], 1.4);
      drawSedCurve(sed.nu_fnu_total_cgs, isLight ? '#111318' : '#f4f5f7', [], 2.0);
    }

    // Plot synthetic filter photometry markers (JWST NIRCam, MIRI, ALMA)
    for (const f of Array.isArray(sed.filters) ? sed.filters : []) {
      if (!f || typeof f !== 'object') continue;
      const yVal = isFnu ? f.flux_mjy : f.nu_fnu_cgs;
      if (!Number.isFinite(yVal) || !Number.isFinite(f.lambda_eff_um) || f.lambda_eff_um <= 0 || yVal <= Math.pow(10, logYMin)) continue;
      const fx = toX(f.lambda_eff_um);
      const fy = toY(yVal);
      const isHighlight = this.hoverFilter?.id === f.id;
      const inst = typeof f.instrument === 'string' ? f.instrument : '';
      const col = inst.includes('NIRCam')
        ? isLight
          ? '#0284c7'
          : '#38bdf8'
        : inst.includes('MIRI')
          ? isLight
            ? '#b45309'
            : '#fbbf24'
          : inst === 'ALMA'
            ? isLight
              ? '#be123c'
              : '#fb7185'
            : isLight
              ? '#475569'
              : '#94a3b8';

      ctx.fillStyle = col;
      ctx.strokeStyle = isLight ? '#ffffff' : '#08090e';
      ctx.lineWidth = isHighlight ? 2 : 1;
      ctx.beginPath();
      ctx.arc(fx, fy, isHighlight ? 5.2 : 3.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
    ctx.restore();

    // Compact legend at top-left inside SED plot (clear of UV curve)
    const sedLeg: Array<[string, string]> = isFnu
      ? [
          ['Total', isLight ? '#111318' : '#f4f5f7'],
          ['Stellar', isLight ? '#0284c7' : '#38bdf8'],
          ['Dust', isLight ? '#be123c' : '#fb7185'],
        ]
      : [
          ['Total', isLight ? '#111318' : '#f4f5f7'],
          ['Stellar', isLight ? '#0284c7' : '#38bdf8'],
          ['PAH', isLight ? '#b45309' : '#fbbf24'],
          ['Cold MBB', isLight ? '#be123c' : '#fb7185'],
        ];
    let sx = padL + 8;
    const sy = padT + 14;
    ctx.font = `600 9px ${UI_SANS}`;
    for (const [lbl, col] of sedLeg) {
      ctx.fillStyle = col;
      ctx.fillRect(sx, sy - 5, 9, 2.5);
      ctx.fillStyle = isLight ? '#2c313c' : '#d2d7e2';
      ctx.textAlign = 'left';
      ctx.fillText(lbl, sx + 12, sy);
      sx += 12 + ctx.measureText(lbl).width + 9;
    }

    // Frame & Ticks
    ctx.strokeStyle = isLight ? 'rgba(17,19,24,0.28)' : 'rgba(255,255,255,0.24)';
    ctx.lineWidth = 1;
    ctx.strokeRect(padL, padT, pw, ph);

    ctx.fillStyle = isLight ? '#2c313c' : '#c0c6d2';
    ctx.font = `10px ${UI_SANS}`;
    ctx.textAlign = 'center';
    for (const [lam, txt] of [
      [0.1, '0.1'],
      [1.0, '1'],
      [10.0, '10'],
      [100.0, '100'],
      [1000.0, '1 mm'],
    ] as const) {
      ctx.fillText(txt, toX(lam), padT + ph + 13);
    }
    const supMap: Record<string, string> = {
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
    const toPow10 = (e: number) =>
      `10${String(e)
        .split('')
        .map((c) => supMap[c] ?? c)
        .join('')}`;
    ctx.textAlign = 'right';
    for (let dy = Math.ceil(logYMin); dy <= Math.floor(logYMax); dy++) {
      const gy = padT + (1 - (dy - logYMin) / (logYMax - logYMin)) * ph;
      ctx.fillText(toPow10(dy), padL - 6, gy + 3.5);
    }

    const dLStr = !Number.isFinite(sed.distance_mpc)
      ? '--'
      : sed.distance_mpc >= 1000
        ? `${(sed.distance_mpc / 1000).toFixed(1)} Gpc`
        : `${sed.distance_mpc.toFixed(0)} Mpc`;
    drawMathText(
      ctx,
      `Observed Wavelength λ_obs [μm] (z = ${fmtFixed(sed.redshift, 1)}, D_L = ${dLStr})`,
      padL + pw / 2,
      h - 5,
      {
        size: 10,
        color: isLight ? '#111318' : '#e4e7ee',
        align: 'center',
      },
    );
    ctx.save();
    ctx.translate(12, padT + ph / 2);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, isFnu ? 'F_ν [mJy]' : 'νF_ν [erg s^-1 cm^-2]', 0, 0, {
      size: 10,
      color: isLight ? '#111318' : '#e4e7ee',
      align: 'center',
    });
    ctx.restore();
  }

  private handleBptHover(e: MouseEvent): void {
    if (!this.data?.bpt) return;
    const rect = this.bptCanvasEl.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    const b = this.bptPlotBox;
    if (b.w <= 0 || b.h <= 0 || mx < b.x || mx > b.x + b.w || my < b.y || my > b.y + b.h) return;

    let best: BptSpaxelPoint | null = null;
    let bestD2 = 16 * 16;
    for (const sp of this.data.bpt.spaxels) {
      const xv =
        this.bptMode === 'sii'
          ? sp.log_sii_ha
          : this.bptMode === 'oi'
            ? sp.log_oi_ha
            : sp.log_nii_ha;
      const yv =
        this.bptMode === 'whan'
          ? Number.isFinite(sp.ew_ha_ang)
            ? Math.log10(Math.max(0.1, sp.ew_ha_ang))
            : NaN
          : sp.log_oiii_hb;
      if (!Number.isFinite(xv) || !Number.isFinite(yv)) continue;
      const px = b.x + ((xv - b.xMin) / (b.xMax - b.xMin)) * b.w;
      const py = b.y + (1 - (yv - b.yMin) / (b.yMax - b.yMin)) * b.h;
      const d2 = (px - mx) * (px - mx) + (py - my) * (py - my);
      if (d2 < bestD2) {
        bestD2 = d2;
        best = sp;
      }
    }
    if (best !== this.linkedSpaxel) {
      this.linkedSpaxel = best;
      this.drawBptDiagram();
      this.drawMap();
      this.updateLinkedReadouts();
    }
  }

  private handleMapHover(e: MouseEvent): void {
    if (!this.data?.bpt) return;
    const rect = this.mapCanvasEl.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    const box = this.mapPlotBox;
    const sz = this.data.bpt.size;
    if (box.w <= 0 || box.h <= 0 || !Number.isFinite(sz) || sz <= 0 || mx < box.x || mx > box.x + box.w || my < box.y || my > box.y + box.h) return;

    const ix = Math.max(0, Math.min(sz - 1, Math.floor(((mx - box.x) / box.w) * sz)));
    const iy = Math.max(0, Math.min(sz - 1, sz - 1 - Math.floor(((my - box.y) / box.h) * sz)));

    // Find closest detected spaxel to (ix, iy)
    let best: BptSpaxelPoint | null = null;
    let bestD2 = 9;
    for (const sp of this.data.bpt.spaxels) {
      if (!Number.isFinite(sp.x_pix) || !Number.isFinite(sp.y_pix)) continue;
      const d2 = (sp.x_pix - ix) * (sp.x_pix - ix) + (sp.y_pix - iy) * (sp.y_pix - iy);
      if (d2 < bestD2) {
        bestD2 = d2;
        best = sp;
      }
    }
    if (best !== this.linkedSpaxel) {
      this.linkedSpaxel = best;
      this.drawBptDiagram();
      this.drawMap();
      this.updateLinkedReadouts();
    }
  }

  private updateLinkedReadouts(): void {
    if (!this.linkedSpaxel) {
      this.bptReadoutEl.textContent = 'Hover spaxel to link 2D map';
      this.mapReadoutEl.textContent = 'Hover spaxel to inspect';
      return;
    }
    const sp = this.linkedSpaxel;
    this.bptReadoutEl.textContent = `${bptClassName(sp.bpt_class)}, N2=${fmtFixed(sp.log_nii_ha, 2)} O3=${fmtFixed(sp.log_oiii_hb, 2)}`;
    this.mapReadoutEl.textContent = `R=${fmtFixed(sp.r_kpc, 1)} kpc, E(B-V)=${fmtFixed(sp.ebv, 2)}, O/H=${fmtFixed(sp.oh_true, 2)}`;
  }

  private handleMetalHover(e: MouseEvent): void {
    if (!this.data?.bpt?.metallicity) return;
    const rect = this.metalCanvasEl.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const b = this.metalPlotBox;
    if (b.w <= 0 || b.rMax <= 0 || mx < b.x || mx > b.x + b.w) return;
    const r = ((mx - b.x) / b.w) * b.rMax;
    let best: MetallicityRadialBin | null = null;
    let bestD = Infinity;
    for (const bin of this.data.bpt.metallicity.bins) {
      if (!Number.isFinite(bin.r_kpc)) continue;
      const d = Math.abs(bin.r_kpc - r);
      if (d < bestD) {
        bestD = d;
        best = bin;
      }
    }
    if (best !== this.hoverRadBin) {
      this.hoverRadBin = best;
      this.drawMetallicityPlot();
      this.updateMetalReadout();
    }
  }

  private updateMetalReadout(): void {
    if (!this.hoverRadBin) {
      this.metalReadoutEl.textContent = 'True vs PP04 N2 / O3N2 / R23';
      return;
    }
    const b = this.hoverRadBin;
    this.metalReadoutEl.textContent = `R=${fmtFixed(b.r_kpc, 1)} kpc, True ${fmtFixed(b.oh_true, 2)}, O3N2 ${fmtFixed(b.oh_o3n2, 2)}, N2 ${fmtFixed(b.oh_n2, 2)}`;
  }

  private handleSedHover(e: MouseEvent): void {
    if (!this.data?.sed) return;
    const rect = this.sedCanvasEl.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    const b = this.sedPlotBox;
    if (b.w <= 0 || b.h <= 0 || mx < b.x || mx > b.x + b.w || my < b.y || my > b.y + b.h) return;

    const isFnu = this.sedYAxis === 'fnu_mjy';
    let best: SedFilterPhotometry | null = null;
    let bestD2 = 24 * 24;
    for (const f of Array.isArray(this.data.sed.filters) ? this.data.sed.filters : []) {
      if (!f || typeof f !== 'object') continue;
      const yVal = isFnu ? f.flux_mjy : f.nu_fnu_cgs;
      if (!Number.isFinite(yVal) || !Number.isFinite(f.lambda_eff_um) || f.lambda_eff_um <= 0 || yVal <= Math.pow(10, b.logYMin)) continue;
      const fx = b.x + ((Math.log10(f.lambda_eff_um) - b.logLMin) / (b.logLMax - b.logLMin)) * b.w;
      const fy = b.y + (1 - (Math.log10(yVal) - b.logYMin) / (b.logYMax - b.logYMin)) * b.h;
      const d2 = (fx - mx) * (fx - mx) + (fy - my) * (fy - my);
      if (d2 < bestD2) {
        bestD2 = d2;
        best = f;
      }
    }
    if (best !== this.hoverFilter) {
      this.hoverFilter = best;
      this.drawSedPlot();
      this.updateSedReadout();
    }
  }

  private updateSedReadout(): void {
    if (!this.hoverFilter) {
      this.sedReadoutEl.textContent = 'Hover band';
      return;
    }
    const f = this.hoverFilter;
    const inst = typeof f.instrument === 'string' ? f.instrument : '';
    const band = typeof f.band_name === 'string' ? f.band_name : '';
    this.sedReadoutEl.textContent = `${inst} ${band}: ${formatFluxMjy(f.flux_mjy)} (${fmtFixed(f.ab_mag, 1)} AB)`;
  }

  private async downloadFits(): Promise<void> {
    if (this.destroyed || !this.openState || this.downloadingFits) return;
    this.downloadingFits = true;
    const ctrl = new AbortController();
    this.fitsAbortCtrl = ctrl;
    const seq = ++this.fitsReqSeq;
    const layerMap: Record<NebularMapLayer, string> = {
      ha: 'ha',
      ebv: 'ebv',
      oiii_hb: 'oiii',
      bpt_class: 'bpt_class',
      oh_true: 'oh_true',
    };
    const layer = layerMap[this.mapLayer];
    const source = this.source;
    try {
      const resp = await fetch(`${API_BASE}/api/nebular/fits`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          source,
          layer,
          dust_law: this.dustLaw,
          redshift: clampRedshift(this.redshift, 0),
          size: 96,
        }),
        signal: ctrl.signal,
      });
      if (seq !== this.fitsReqSeq || this.destroyed || !this.openState || ctrl.signal.aborted) return;
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const blob = await resp.blob();
      if (seq !== this.fitsReqSeq || this.destroyed || !this.openState || ctrl.signal.aborted) return;
      const filename = `halosight_nebular_${source}_${layer}.fits`;
      triggerBlobDownload(blob, filename);
      this.opts.onNotify?.('Downloaded 2D Nebular FITS', filename);
    } catch (e) {
      if (ctrl.signal.aborted || (e instanceof Error && e.name === 'AbortError')) return;
      if (seq !== this.fitsReqSeq || this.destroyed || !this.openState) return;
      const msg = e instanceof Error ? e.message : String(e);
      this.opts.onNotify?.('FITS export failed', msg);
    } finally {
      if (this.fitsAbortCtrl === ctrl) {
        this.fitsAbortCtrl = null;
        this.downloadingFits = false;
      }
    }
  }

  private exportCsv(): void {
    if (this.destroyed || !this.data?.csv || typeof this.data.csv !== 'string') return;
    const blob = new Blob([this.data.csv], { type: 'text/csv;charset=utf-8' });
    const filename = `halosight_jwst_alma_${this.source}_z${clampRedshift(this.redshift, 0).toFixed(1)}.csv`;
    triggerBlobDownload(blob, filename);
    this.opts.onNotify?.('Exported Metallicity & Photometry CSV', filename);
  }

  private async copyLatex(): Promise<void> {
    if (this.destroyed || !this.data?.apj_latex || typeof this.data.apj_latex !== 'string') return;
    try {
      if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) {
        throw new Error('Clipboard unavailable');
      }
      await navigator.clipboard.writeText(this.data.apj_latex);
      if (!this.destroyed) {
        this.opts.onNotify?.('Copied ApJ LaTeX Table', 'Ready to paste into AASTeX manuscript');
      }
    } catch {
      if (!this.destroyed) {
        this.opts.onNotify?.('LaTeX Ready', 'Clipboard unavailable in headless context');
      }
    }
  }
}
