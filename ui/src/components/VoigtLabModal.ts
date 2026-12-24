import '../styles/voigt-lab-modal.css';
import { sanitizeExportFilename, triggerBlobDownload } from '../lib/exportUtils';
import { API_BASE } from '../api/client';
import { SPECTRA_LINE_CATALOG } from '../data/catalog';
import { findCatalogLine } from '../lib/lineCatalog';
import { ION_ATOMIC_TABLE, snrPerPixel } from '../lib/kinematics';
import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { isPtyShellTarget } from '../lib/shortcutKeys';
import { store } from '../state/store';
import type { IonSpectrum, StudioState } from '../types';
import {
  createRafScheduler,
  ensureStaticLayer,
  type OffscreenStaticLayer,
  type RafScheduler,
} from '../utils/canvasPerf';
import { drawMathText, escapeHtml, formatMathHtml } from '../utils/mathFormat';
import { uisfx } from '../utils/uisfx';
import { iconSvg } from './IconSprite';
import { UI_SANS } from '../utils/typography';

import {
  bindBackdropClickGuard,
  consumeEscapeEvent,
  hasOpenModalOverlay,
} from '../lib/modalOverlayGuard';
/** Maximum uploaded 1D spectrum size (16 MB) to prevent main-thread stalls / tab OOM. */
export const MAX_VOIGT_UPLOAD_BYTES = 16 * 1024 * 1024;

const MIN_LOG_N = 10.0;
const MAX_LOG_N = 22.5;
const MIN_B_KMS = 0.5;
const MAX_B_KMS = 250.0;
const MAX_ABS_VEL_KMS = 300_000;
const MIN_LINE_TOL_A = 0.2;
const MAX_LINE_TOL_A = 5000;
const MIN_Z = -0.99;
const MAX_Z = 100;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function finiteOr(value: unknown, fallback: number): number {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : fallback;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return fallback;
    const n = Number(trimmed);
    return Number.isFinite(n) ? n : fallback;
  }
  return fallback;
}

function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  const n = finiteOr(value, fallback);
  return Math.max(min, Math.min(max, n));
}

function safeJsonFromResponse(resp: Response): Promise<unknown> {
  if (!resp || typeof resp.json !== 'function') return Promise.resolve(null);
  return resp.json().catch(() => null);
}

const FALLBACK_OVI_ATOMIC = { fOsc: 0.1325, gamma: 4.149e8 } as const;

/**
 * Look up oscillator strength `fOsc` and radiative damping constant `gamma` [s^-1]
 * from the line catalog by `ionId`, falling back to the nearest catalog rest wavelength.
 */
export function resolveIonAtomicConstants(
  ionId: string,
  wavelengthA: number,
): { fOsc: number; gamma: number } {
  const trimmed = typeof ionId === 'string' ? ionId.trim() : '';
  if (trimmed) {
    const exact = SPECTRA_LINE_CATALOG.find((m) => m.id === trimmed);
    if (exact) return { fOsc: exact.fOsc, gamma: exact.gamma };
    const lower = trimmed.toLowerCase();
    const ci = SPECTRA_LINE_CATALOG.find((m) => m.id.toLowerCase() === lower);
    if (ci) return { fOsc: ci.fOsc, gamma: ci.gamma };
    const listed = findCatalogLine(trimmed, wavelengthA);
    if (listed) return { fOsc: listed.fOsc, gamma: listed.gamma };
  }
  // Nearest line in the full atomic table, which also holds doublet partners such as Si IV 1403.
  if (Number.isFinite(wavelengthA) && wavelengthA > 0 && ION_ATOMIC_TABLE.length > 0) {
    let best = ION_ATOMIC_TABLE[0];
    let bestDist = Math.abs(best.lambda0A - wavelengthA);
    for (let i = 1; i < ION_ATOMIC_TABLE.length; i += 1) {
      const dist = Math.abs(ION_ATOMIC_TABLE[i].lambda0A - wavelengthA);
      if (dist < bestDist) {
        best = ION_ATOMIC_TABLE[i];
        bestDist = dist;
      }
    }
    return { fOsc: best.fOsc, gamma: best.gammaS };
  }
  return { fOsc: FALLBACK_OVI_ATOMIC.fOsc, gamma: FALLBACK_OVI_ATOMIC.gamma };
}

/**
 * Chunked O(N) Uint8Array -> base64 encoder avoiding O(N^2) byte-by-byte string concatenation
 * and `Function.prototype.apply` argument stack overflow.
 */
export function encodeBytesToBase64(bytes: Uint8Array): string {
  const CHUNK_SIZE = 0x8000; // 32 KiB
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += CHUNK_SIZE) {
    parts.push(String.fromCharCode(...bytes.subarray(i, Math.min(i + CHUNK_SIZE, bytes.length))));
  }
  return btoa(parts.join(''));
}

export type VoigtLabSourceId = 'demo_cos_ovi' | 'demo_hires_mgii' | 'active_ion' | 'uploaded';

const DEMO_NAME = 'Demo spectrum, not an observation';
/** cgs-core `MAX_VOIGT_COMPONENTS`. */
const MAX_COMPONENTS = 12;
/** A column known to no better than this [dex] is not a measurement (as `LOOSE_DEX` in sightlineFit). */
const LOOSE_DEX = 1;

export interface VoigtLabModalOptions {
  getActiveSpectra?: () => IonSpectrum[];
  /** The line picked in Spectra. */
  getSelectedSpectrum?: () => IonSpectrum | null;
  onNotify?: (message: string, sub?: string) => void;
  onClose?: () => void;
}

interface ContinuumNode {
  x: number;
  y: number;
}

interface ComponentRowState {
  v_center_kms: number;
  v_err_kms: number | null;
  log10_n_cm2: number;
  log_n_err_dex: number | null;
  b_kms: number;
  b_err_kms: number | null;
  fixed: boolean;
}

interface DoubletPartnerData {
  line_id: string;
  label: string;
  lambda_rest_a: number;
  f_osc: number;
  gamma_s: number;
  vel_kms: number[];
  flux_norm: number[];
  flux_err: number[];
}

interface LoadedSpectrumData {
  format: string;
  object_name: string;
  line_id: string;
  label: string;
  lambda_rest_a: number;
  f_osc: number;
  gamma_s: number;
  redshift: number;
  resolving_power: number | null;
  vel_kms: number[];
  wave_obs_a: number[];
  flux_raw: number[];
  flux_norm: number[];
  flux_err: number[];
  flux_err_raw?: number[];
  continuum: number[];
  default_continuum_nodes: ContinuumNode[];
  doublet_partner: DoubletPartnerData | null;
  initial_components: Array<{
    v_center_kms: number;
    log10_n_cm2: number;
    b_kms: number;
    fixed?: boolean;
  }>;
}

interface TransitionFitOutput {
  line_id: string;
  label: string;
  lambda_rest_a: number;
  f_osc: number;
  gamma_s: number;
  vel_kms: number[];
  flux_obs: number[];
  flux_err: number[];
  model_flux: number[];
  residuals_sigma: number[];
  component_fluxes: number[][];
}

interface VoigtFitApiResponse {
  converged: boolean;
  iterations: number;
  n_data: number;
  n_free_params: number;
  dof: number;
  chi2: number;
  chi2_red: number;
  aic: number;
  bic: number;
  log10_n_total: number;
  log10_n_total_err: number;
  resolving_power: number | null;
  elapsed_ms?: number;
  warnings?: string[];
  components: Array<{
    index: number;
    v_center_kms: number;
    v_err_kms: number;
    log10_n_cm2: number;
    log_n_err_dex: number;
    b_kms: number;
    b_err_kms: number;
    fixed_v: boolean;
    fixed_log_n: boolean;
    fixed_b: boolean;
  }>;
  transitions: TransitionFitOutput[];
  apj_latex: string;
  csv: string;
}

interface AodLineProfile {
  line_id: string;
  label: string;
  lambda_rest_a: number;
  f_osc: number;
  vel_kms: number[];
  tau_a: number[];
  na_v: number[];
  na_v_err: number[];
  n_a_total: number;
  n_a_err: number;
  log10_n_a: number;
  log10_n_a_err: number;
  min_flux: number;
  saturated_pixels: number;
}

interface AodApiResponse {
  v_min_kms: number;
  v_max_kms: number;
  strong: AodLineProfile;
  weak: AodLineProfile | null;
  delta_na_v: number[] | null;
  saturation_excess_dex: number | null;
  saturation_sigma: number | null;
  hidden_saturation: boolean;
  diagnostic_label: string;
}

interface CatalogLineEntry {
  id: string;
  ion: string;
  label: string;
  band: string;
  lambda_rest_a: number;
  f_osc: number;
  gamma_s: number;
  mass_amu: number;
  doublet_partner: string | null;
  is_emission: boolean;
}

interface LineIdMatch {
  line: CatalogLineEntry;
  obs_wave_a: number;
  rest_wave_query_a: number;
  delta_lambda_rest_a: number;
  delta_v_kms: number;
  implied_z: number;
}

interface CanvasGeometry {
  w: number;
  h: number;
  plotX: number;
  plotW: number;
  fluxTopY: number;
  fluxTotalH: number;
  fluxPanels: Array<{ y: number; h: number }>;
  resY: number;
  resH: number;
  aodY: number;
  aodH: number;
  vMin: number;
  vMax: number;
}

const COMP_COLORS_DARK = [
  '#38bdf8',
  '#a78bfa',
  '#34d399',
  '#fb7185',
  '#f59e0b',
  '#2dd4bf',
  '#e879f9',
  '#60a5fa',
];

const COMP_COLORS_LIGHT = [
  '#0369a1',
  '#6d28d9',
  '#047857',
  '#be123c',
  '#b45309',
  '#0f766e',
  '#a21caf',
  '#1d4ed8',
];

const COMP_COLORS_CVD = [
  '#0072b2',
  '#d55e00',
  '#009e73',
  '#cc79a7',
  '#e69f00',
  '#56b4e9',
  '#7f3c8d',
  '#332288',
];

const SQRT_PI_E2_OVER_MEC = 0.01497358506;

function getCompColors(): string[] {
  const st = store.get();
  if (st.colorblindSafe) return COMP_COLORS_CVD;
  return st.theme === 'light' ? COMP_COLORS_LIGHT : COMP_COLORS_DARK;
}

export function badgeForegroundForHex(bgHex: string): '#0b0f19' | '#ffffff' {
  if (typeof bgHex !== 'string') return '#0b0f19';
  const clean = bgHex.replace('#', '');
  if (clean.length !== 6) return '#0b0f19';
  const toLinear = (v: number) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) return '#0b0f19';
  const lumBg = 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
  const lumDark = 0.00483; // relative luminance of #0b0f19
  const contrastDark = (Math.max(lumBg, lumDark) + 0.05) / (Math.min(lumBg, lumDark) + 0.05);
  const contrastWhite = 1.05 / (lumBg + 0.05);
  return contrastDark >= contrastWhite ? '#0b0f19' : '#ffffff';
}

function gaussianConvolveSimple(flux: number[], dvKms: number, r: number): number[] {
  const n = flux.length;
  if (n < 3 || !Number.isFinite(dvKms) || dvKms <= 0 || !Number.isFinite(r) || r <= 10) return flux;
  const fwhm = 299792.458 / r;
  const sigmaPix = fwhm / 2.354820045 / dvKms;
  if (!Number.isFinite(sigmaPix) || sigmaPix < 0.2) return flux;
  const radius = Math.max(1, Math.min(Math.floor(n / 2), Math.ceil(3.5 * sigmaPix)));
  const kernel = new Float64Array(2 * radius + 1);
  let ksum = 0;
  for (let k = -radius; k <= radius; k++) {
    const x = k / sigmaPix;
    const w = Math.exp(-0.5 * x * x);
    kernel[k + radius] = w;
    ksum += w;
  }
  if (!Number.isFinite(ksum) || ksum <= 0) return flux;
  const out = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    let acc = 0;
    for (let k = -radius; k <= radius; k++) {
      const idx = Math.max(0, Math.min(n - 1, i + k));
      const val = Number.isFinite(flux[idx]) ? flux[idx] : 1.0;
      acc += val * kernel[k + radius];
    }
    out[i] = acc / ksum;
  }
  return out;
}

/** Fast client-side Gaussian/Voigt core preview while dragging handles before clicking Fit LM. */
function previewModelFlux(
  vel: number[],
  lambdaRestA: number,
  fOsc: number,
  comps: ComponentRowState[],
  r: number | null,
): { total: number[]; perComp: number[][] } {
  const n = vel.length;
  if (n === 0) return { total: [], perComp: [] };
  if (!Number.isFinite(lambdaRestA) || lambdaRestA <= 0 || !Number.isFinite(fOsc) || fOsc <= 0) {
    return {
      total: Array.from({ length: n }, () => 1.0),
      perComp: comps.map(() => Array.from({ length: n }, () => 1.0)),
    };
  }
  const lamCm = lambdaRestA * 1e-8;
  const coeff = SQRT_PI_E2_OVER_MEC * fOsc * lamCm;
  const tauTot = new Float64Array(n);
  const perComp: number[][] = [];
  const rawDv = n >= 2 && Number.isFinite(vel[n - 1]) && Number.isFinite(vel[0])
    ? Math.abs(vel[n - 1] - vel[0]) / (n - 1)
    : 2.0;
  const dv = Number.isFinite(rawDv) && rawDv > 0 ? rawDv : 2.0;
  const safeR = r !== null && Number.isFinite(r) && r > 10 ? r : null;

  for (const c of comps) {
    const b = clampNumber(c?.b_kms, MIN_B_KMS, MAX_B_KMS, 18.0);
    const bCms = b * 1e5;
    const logN = clampNumber(c?.log10_n_cm2, MIN_LOG_N, MAX_LOG_N, 14.0);
    const vCenter = clampNumber(c?.v_center_kms, -MAX_ABS_VEL_KMS, MAX_ABS_VEL_KMS, 0.0);
    const nCol = Math.pow(10, logN);
    const tau0 = (coeff * nCol) / bCms;
    const compFlux = new Array<number>(n);
    for (let i = 0; i < n; i++) {
      const vi = Number.isFinite(vel[i]) ? vel[i] : 0.0;
      const u = (vi - vCenter) / b;
      const t = tau0 * Math.exp(-Math.min(500, u * u));
      tauTot[i] += Number.isFinite(t) ? t : 0;
      compFlux[i] = Math.exp(-Math.min(500, Number.isFinite(t) ? t : 0));
    }
    perComp.push(safeR ? gaussianConvolveSimple(compFlux, dv, safeR) : compFlux);
  }
  const rawTot = new Array<number>(n);
  for (let i = 0; i < n; i++) rawTot[i] = Math.exp(-Math.min(500, tauTot[i]));
  const total = safeR ? gaussianConvolveSimple(rawTot, dv, safeR) : rawTot;
  return { total, perComp };
}

async function copyTextSafe(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fallback below
    }
  }
  if (typeof document === 'undefined' || !document.body) return false;
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', 'true');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = typeof document.execCommand === 'function' ? document.execCommand('copy') : false;
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

/** A fitted component whose column error says the data do not measure it. */
function isLoose(c: { fixed: boolean; log_n_err_dex: number | null }): boolean {
  return !c.fixed && c.log_n_err_dex !== null && !(c.log_n_err_dex > 0 && c.log_n_err_dex <= LOOSE_DEX);
}

export class VoigtLabModal {
  readonly el: HTMLElement;
  private readonly opts: VoigtLabModalOptions;

  private openState = false;
  private destroyed = false;
  private resolvingPower: number | null = 18000;
  /** The Spectra panel now in the lab: opening the lab on it again keeps the components and the fit. */
  private sourceSpec: IonSpectrum | null = null;
  private isDemo = false;
  private jointDoublet = true;
  private clickToPlace = false;
  private fitting = false;
  private fitReqSeq = 0;
  private fitAbortCtrl: AbortController | null = null;
  private spectrumReqSeq = 0;
  private spectrumAbortCtrl: AbortController | null = null;
  private aodReqSeq = 0;
  private aodAbortCtrl: AbortController | null = null;
  private lineIdReqSeq = 0;
  private lineIdAbortCtrl: AbortController | null = null;
  private openRafId: number | null = null;
  private cleanupFns: Array<() => void> = [];

  private spectrum: LoadedSpectrumData | null = null;
  private components: ComponentRowState[] = [];
  private pendingMacroParams: {
    ion?: string;
    components?: number;
    vMinKms?: number;
    vMaxKms?: number;
    resolvingPower?: number;
    tiedKinematics?: boolean;
  } | null = null;
  private fitResult: VoigtFitApiResponse | null = null;
  private aodResult: AodApiResponse | null = null;
  private continuumNodes: ContinuumNode[] = [];

  private canvasGeom: CanvasGeometry | null = null;
  private draggingCompIdx: number | null = null;
  private hoverVel: number | null = null;
  private lineIdTimer: number | null = null;
  private pendingPointerEv: PointerEvent | null = null;
  private readonly pointerMoveScheduler: RafScheduler;
  private wrapCssW = 0;
  private wrapCssH = 0;
  private staticLayer: OffscreenStaticLayer | null = null;
  private staticSceneVersion = 0;
  private staticCrosshairY0 = 0;
  private staticCrosshairY1 = 0;

  private statusEl!: HTMLElement;
  private sourceSelEl!: HTMLSelectElement;
  private rSelEl!: HTMLSelectElement;
  private jointBtnEl!: HTMLButtonElement;
  private placeBtnEl!: HTMLButtonElement;
  private fitBtnEl!: HTMLButtonElement;
  private latexBtnEl!: HTMLButtonElement;
  private csvBtnEl!: HTMLButtonElement;
  private fileInputEl!: HTMLInputElement;
  private canvasTitleEl!: HTMLElement;
  private metricsStripEl!: HTMLElement;
  private canvasWrapEl!: HTMLElement;
  private canvasEl!: HTMLCanvasElement;
  private loadingHairlineEl!: HTMLElement;
  private computingPillEl!: HTMLElement;
  private computingTextEl!: HTMLElement;
  private coldSkeletonEl!: HTMLElement;
  private hoverReadoutEl!: HTMLElement;
  private activeAsyncTasks = new Map<string, string>();
  private compTableBodyEl!: HTMLElement;
  private compCountEl!: HTMLElement;
  private summaryGridEl!: HTMLElement;
  private lineWaveInputEl!: HTMLInputElement;
  private lineZInputEl!: HTMLInputElement;
  private lineTolInputEl!: HTMLInputElement;
  private lineResultsBodyEl!: HTMLElement;
  private uploadLamInputEl!: HTMLInputElement;
  private uploadZInputEl!: HTMLInputElement;
  private contNodesInfoEl!: HTMLElement;

  private ro: ResizeObserver | null = null;
  private focusTrap!: ModalFocusTrap;
  private readonly onWindowPointerUp = (): void => {
    if (this.draggingCompIdx !== null) {
      this.pointerMoveScheduler.flush();
      this.draggingCompIdx = null;
      this.canvasEl?.classList?.remove('is-dragging');
      this.canvasEl?.setAttribute?.('data-cursor', 'crosshair');
      this.renderComponentTable();
    }
  };
  private readonly onWindowPointerCancel = (): void => {
    this.onWindowPointerUp();
  };
  private readonly onWindowKeyDown = (e: KeyboardEvent): void => {
    if (this.destroyed || !this.openState || e.defaultPrevented) return;
    if (e.key !== 'Escape') return;
    if (e.isComposing || e.keyCode === 229 || isPtyShellTarget(e.target)) return;
    if (hasOpenModalOverlay(this.el)) return;
    consumeEscapeEvent(e);
    this.close();
  };
  private unsubStore: (() => void) | null = null;

  constructor(opts: VoigtLabModalOptions = {}) {
    this.opts = opts;
    this.pointerMoveScheduler = createRafScheduler(() => this.flushPointerMove());
    this.el = document.createElement('div');
    this.el.id = 'voigt-lab-modal';
    this.el.className = 'modal-backdrop vl-backdrop';
    this.el.setAttribute('data-voigt-lab-modal', '');
    this.el.setAttribute('aria-hidden', 'true');

    this.render();
    this.bindEvents();

    this.unsubStore = store.subscribe((_state, changed) => {
      if (this.destroyed || !this.openState) return;
      if (changed.has('theme') || changed.has('colorblindSafe')) {
        this.renderComponentTable();
        this.drawCanvas();
      }
    });
  }

  private render(): void {
    this.el.innerHTML = `
      <div
        class="vl-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="cgs-voigt-lab-title"
        tabindex="-1"
        data-voigt-lab-dialog
      >
        <div class="vl-header">
          <div class="vl-header-top">
            <div class="vl-title-group">
              <span class="vl-header-icon">${iconSvg('sliders', 14)}</span>
              <h2 id="cgs-voigt-lab-title" class="vl-title">Voigt &amp; AOD Fitting Lab</h2>
              <span class="vl-status-pill mono" data-slot="vl-status" role="status" aria-live="polite">Ready</span>
            </div>
            <button
              type="button"
              class="icon-btn"
              data-vl-close
              data-cursor="pointer"
              aria-label="Close Voigt and AOD Fitting Lab"
              data-tooltip="Close (Esc)"
            >${iconSvg('close', 14)}</button>
          </div>

          <div class="vl-header-controls">
            <select class="vl-select" data-slot="vl-source" data-cursor="pointer" aria-label="Spectrum source">
              <option value="active_ion" selected>Active Sightline Ion</option>
              <option value="demo_cos_ovi">Demo: HST/COS O VI Doublet</option>
              <option value="demo_hires_mgii">Demo: Keck/HIRES Mg II Doublet</option>
              <option value="uploaded" disabled>Uploaded 1D Spectrum</option>
            </select>

            <button
              type="button"
              class="vl-btn"
              data-vl-upload
              data-cursor="pointer"
              data-tooltip="Upload observed 1D spectrum (CSV, ASCII, VPFIT, or 1D FITS)"
            >
              ${iconSvg('folder', 12)}
              <span>Upload 1D</span>
            </button>
            <input
              type="file"
              data-slot="vl-file-input"
              accept=".csv,.tsv,.dat,.txt,.asc,.fits,.fit,.fts"
              hidden
            />

            <select class="vl-select" data-slot="vl-resolving-power" data-cursor="pointer" aria-label="Spectrograph resolving power">
              <option value="18000" selected>HST/COS (R 18,000)</option>
              <option value="45000">Keck/HIRES (R 45,000)</option>
              <option value="60000">VLT/UVES (R 60,000)</option>
              <option value="0">Unconvolved (R ∞)</option>
            </select>

            <button
              type="button"
              class="vl-btn active"
              data-vl-joint
              data-cursor="pointer"
              aria-pressed="true"
              data-tooltip="Simultaneously fit strong and weak doublet transitions with shared parameters"
            >Joint Doublet</button>

            <button
              type="button"
              class="vl-btn"
              data-vl-place-mode
              data-cursor="pointer"
              aria-pressed="false"
              data-tooltip="Click directly on the flux spectrum to place a new Voigt component"
            >Click to Place</button>

            <button
              type="button"
              class="vl-btn"
              data-vl-add-comp
              data-cursor="pointer"
              data-tooltip="Add a new Voigt component"
            >+ Add Comp</button>

            <button
              type="button"
              class="vl-btn vl-btn-primary"
              data-vl-fit
              data-cursor="pointer"
              data-tooltip="Run Damped Levenberg-Marquardt Voigt fit with Jacobian 1-sigma covariance"
            >
              ${iconSvg('refresh', 12)}
              <span>Fit LM</span>
            </button>

            <button
              type="button"
              class="vl-btn"
              data-vl-copy-latex
              data-cursor="pointer"
              data-tooltip="Copy publication-ready ApJ deluxetable with 1-sigma uncertainties"
            >Copy ApJ LaTeX</button>

            <button
              type="button"
              class="vl-btn"
              data-vl-export-csv
              data-cursor="pointer"
              data-tooltip="Download fitted Voigt components and model metrics as CSV"
            >Export CSV</button>
          </div>
        </div>

        <div class="vl-body">
          <section class="vl-left-col" aria-label="Interactive Specviz Voigt, Residual, and AOD Plot">
            <div class="vl-panel-head">
              <span class="vl-panel-title" data-slot="vl-canvas-title">O VI 1031.93 + 1037.62 Å</span>
              <div class="vl-metrics-strip mono" data-slot="vl-metrics-strip"></div>
            </div>
            <div class="vl-canvas-wrap cgs-stale-surface" data-slot="vl-canvas-wrap">
              <div class="cgs-loading-hairline" data-slot="vl-loading-hairline" hidden></div>
              <div
                class="cgs-computing-pill"
                data-slot="vl-computing-pill"
                role="status"
                aria-live="polite"
                hidden
              >
                <span class="cgs-computing-dot" aria-hidden="true"></span>
                <span data-slot="vl-computing-text">Computing…</span>
              </div>
              <div
                class="vl-cold-skeleton"
                data-slot="vl-cold-skeleton"
                role="status"
                aria-busy="false"
                aria-label="Loading Voigt spectrum"
                style="position:absolute;inset:0;z-index:15;padding:18px;pointer-events:none;background:var(--canvas-bg);"
                hidden
              >
                <div class="cgs-skeleton-stack">
                  <div class="cgs-skeleton-card">
                    <div class="cgs-skeleton-line cgs-skeleton-line--title" style="width:44%"></div>
                    <div class="cgs-skeleton-line" style="width:96%;height:140px"></div>
                    <div class="cgs-skeleton-line cgs-skeleton-line--sm" style="width:68%"></div>
                  </div>
                  <div class="cgs-skeleton-card">
                    <div class="cgs-skeleton-line cgs-skeleton-line--title" style="width:32%"></div>
                    <div class="cgs-skeleton-line" style="width:92%;height:68px"></div>
                  </div>
                </div>
              </div>
              <canvas role="img" class="vl-canvas" data-slot="vl-canvas" data-cursor="crosshair" aria-label="Interactive Voigt profile, residual, and apparent optical depth plot"></canvas>
            </div>
            <div class="vl-canvas-foot mono">
              <span data-slot="vl-hover-readout">Drag component ticks C1, C2 horizontally or enable Click to Place</span>
              <span>Savage &amp; Sembach (1991) AOD + Weideman FP64 Voigt</span>
            </div>
          </section>

          <aside class="vl-right-col" aria-label="Voigt Component Table, Line-ID Matcher, and Continuum Inspector">
            <div class="vl-section-card">
              <div class="vl-section-head">
                <span class="vl-panel-title" data-slot="vl-comp-count">Voigt Components (0)</span>
                <div style="display:flex;gap:5px;">
                  <button type="button" class="vl-btn vl-btn-sm" data-vl-auto-seed data-cursor="pointer" data-tooltip="Auto-seed components from AOD peaks">Auto-Seed</button>
                  <button type="button" class="vl-btn vl-btn-sm" data-vl-add-comp-side data-cursor="pointer" aria-label="Add Voigt component">+ Comp</button>
                </div>
              </div>
              <div class="vl-section-body">
                <table class="vl-comp-table">
                  <thead>
                    <tr>
                      <th>#</th>
                      <th>${formatMathHtml('$v_c$ [km/s]')}</th>
                      <th>${formatMathHtml('$\\log N$ [cm^-2]')}</th>
                      <th>${formatMathHtml('$b$ [km/s]')}</th>
                      <th>Fix</th>
                      <th></th>
                    </tr>
                  </thead>
                  <tbody data-slot="vl-comp-tbody"></tbody>
                </table>
                <div class="vl-summary-grid mono" data-slot="vl-summary-grid"></div>
              </div>
            </div>

            <div class="vl-section-card">
              <div class="vl-section-head">
                <span class="vl-panel-title">Offline Rest-Wavelength Line-ID Matcher</span>
                <div style="display:flex;gap:4px;">
                  <button type="button" class="vl-btn vl-btn-sm" data-line-preset="1215.67" data-cursor="pointer">Lyα</button>
                  <button type="button" class="vl-btn vl-btn-sm" data-line-preset="1031.93" data-cursor="pointer">O VI</button>
                  <button type="button" class="vl-btn vl-btn-sm" data-line-preset="1548.20" data-cursor="pointer">C IV</button>
                  <button type="button" class="vl-btn vl-btn-sm" data-line-preset="2796.35" data-cursor="pointer">Mg II</button>
                </div>
              </div>
              <div class="vl-section-body">
                <div class="vl-lineid-controls">
                  <label class="vl-field-label">
                    <span>${formatMathHtml('λ_obs [Å]')}</span>
                    <input type="number" step="0.01" class="vl-input" data-slot="vl-line-wave" value="1253.27" />
                  </label>
                  <label class="vl-field-label">
                    <span>${formatMathHtml('z')}</span>
                    <input type="number" step="0.001" class="vl-input" data-slot="vl-line-z" value="0.2145" />
                  </label>
                  <label class="vl-field-label">
                    <span>${formatMathHtml('±Δλ [Å]')}</span>
                    <input type="number" step="0.5" min="0.1" class="vl-input" data-slot="vl-line-tol" value="8.0" />
                  </label>
                </div>
                <table class="vl-lineid-table">
                  <thead>
                    <tr>
                      <th>Transition</th>
                      <th>${formatMathHtml('$\\lambda_{\\rm rest}$ [Å]')}</th>
                      <th>${formatMathHtml('$f$')}</th>
                      <th>${formatMathHtml('$\\Delta v$ [km/s]')}</th>
                      <th>${formatMathHtml('$z_{\\rm imp}$')}</th>
                    </tr>
                  </thead>
                  <tbody data-slot="vl-lineid-tbody"></tbody>
                </table>
              </div>
            </div>

            <details class="vl-details">
              <summary data-cursor="pointer">
                <span>Observed 1D Upload &amp; Continuum Spline</span>
                <span class="mono" style="font-size:10.5px;color:var(--text-muted);">CSV / ASCII / FITS</span>
              </summary>
              <div class="vl-details-body">
                <div class="vl-cont-row">
                  <label class="vl-field-label">
                    <span>${formatMathHtml('Rest λ_rest [Å]')}</span>
                    <input type="number" step="0.01" class="vl-input" data-slot="vl-upload-lam" value="1031.93" />
                  </label>
                  <label class="vl-field-label">
                    <span>${formatMathHtml('Absorber z')}</span>
                    <input type="number" step="0.001" class="vl-input" data-slot="vl-upload-z" value="0.2145" />
                  </label>
                </div>
                <div class="mono" style="font-size:10.5px;color:var(--text-muted);" data-slot="vl-cont-info">
                  5 PCHIP spline anchor nodes active (monotone cubic continuum)
                </div>
                <div style="display:flex;gap:6px;flex-wrap:wrap;">
                  <button type="button" class="vl-btn vl-btn-sm" data-vl-upload-alt data-cursor="pointer">Choose FITS / CSV File</button>
                  <button type="button" class="vl-btn vl-btn-sm" data-vl-apply-spline data-cursor="pointer">Apply Continuum Spline</button>
                  <button type="button" class="vl-btn vl-btn-sm" data-vl-reset-flat data-cursor="pointer">Reset Flat (1.0)</button>
                </div>
              </div>
            </details>
          </aside>
        </div>
      </div>
    `;

    this.statusEl = this.el.querySelector('[data-slot="vl-status"]')!;
    this.sourceSelEl = this.el.querySelector('[data-slot="vl-source"]')!;
    this.rSelEl = this.el.querySelector('[data-slot="vl-resolving-power"]')!;
    this.jointBtnEl = this.el.querySelector('[data-vl-joint]')!;
    this.placeBtnEl = this.el.querySelector('[data-vl-place-mode]')!;
    this.fitBtnEl = this.el.querySelector('[data-vl-fit]')!;
    this.latexBtnEl = this.el.querySelector('[data-vl-copy-latex]')!;
    this.csvBtnEl = this.el.querySelector('[data-vl-export-csv]')!;
    this.fileInputEl = this.el.querySelector('[data-slot="vl-file-input"]')!;
    this.canvasTitleEl = this.el.querySelector('[data-slot="vl-canvas-title"]')!;
    this.metricsStripEl = this.el.querySelector('[data-slot="vl-metrics-strip"]')!;
    this.canvasWrapEl = this.el.querySelector('[data-slot="vl-canvas-wrap"]')!;
    this.canvasEl = this.el.querySelector('[data-slot="vl-canvas"]')!;
    this.loadingHairlineEl = this.el.querySelector('[data-slot="vl-loading-hairline"]')!;
    this.computingPillEl = this.el.querySelector('[data-slot="vl-computing-pill"]')!;
    this.computingTextEl = this.el.querySelector('[data-slot="vl-computing-text"]')!;
    this.coldSkeletonEl = this.el.querySelector('[data-slot="vl-cold-skeleton"]')!;
    this.hoverReadoutEl = this.el.querySelector('[data-slot="vl-hover-readout"]')!;
    this.compTableBodyEl = this.el.querySelector('[data-slot="vl-comp-tbody"]')!;
    this.compCountEl = this.el.querySelector('[data-slot="vl-comp-count"]')!;
    this.summaryGridEl = this.el.querySelector('[data-slot="vl-summary-grid"]')!;
    this.lineWaveInputEl = this.el.querySelector('[data-slot="vl-line-wave"]')!;
    this.lineZInputEl = this.el.querySelector('[data-slot="vl-line-z"]')!;
    this.lineTolInputEl = this.el.querySelector('[data-slot="vl-line-tol"]')!;
    this.lineResultsBodyEl = this.el.querySelector('[data-slot="vl-lineid-tbody"]')!;
    this.uploadLamInputEl = this.el.querySelector('[data-slot="vl-upload-lam"]')!;
    this.uploadZInputEl = this.el.querySelector('[data-slot="vl-upload-z"]')!;
    this.contNodesInfoEl = this.el.querySelector('[data-slot="vl-cont-info"]')!;
  }

  private bindEvents(): void {
    this.cleanupFns.push(bindBackdropClickGuard(this.el, () => this.close()));
    this.el.querySelector('[data-vl-close]')?.addEventListener('click', () => this.close());

    this.sourceSelEl.addEventListener('change', () => {
      uisfx.play('select');
      const val = this.sourceSelEl.value as VoigtLabSourceId;
      if (val === 'demo_cos_ovi' || val === 'demo_hires_mgii') {
        void this.loadDemoPreset(val);
      } else if (val === 'active_ion') {
        this.loadActiveSightlineIon();
      }
    });

    this.rSelEl.addEventListener('change', () => {
      uisfx.play('select');
      const val = Number(this.rSelEl.value);
      this.resolvingPower = Number.isFinite(val) && val > 10 && val <= 1e8 ? val : null;
      this.fitResult = null;
      this.drawCanvas();
    });

    this.jointBtnEl.addEventListener('click', () => {
      if (!this.spectrum?.doublet_partner) return;
      this.jointDoublet = !this.jointDoublet;
      uisfx.play(this.jointDoublet ? 'toggle-on' : 'toggle-off');
      this.syncHeaderState();
      this.fitResult = null;
      void this.runAod();
      this.drawCanvas();
    });

    this.placeBtnEl.addEventListener('click', () => {
      this.clickToPlace = !this.clickToPlace;
      uisfx.play(this.clickToPlace ? 'toggle-on' : 'toggle-off');
      this.syncHeaderState();
      this.setStatus(
        this.clickToPlace ? 'Click flux plot to place component' : 'Ready',
        this.clickToPlace ? 'warn' : 'idle',
      );
    });

    const addHandler = () => {
      uisfx.play('click');
      this.addComponentAt(0.0);
    };
    this.el.querySelector('[data-vl-add-comp]')?.addEventListener('click', addHandler);
    this.el.querySelector('[data-vl-add-comp-side]')?.addEventListener('click', addHandler);

    this.el.querySelector('[data-vl-auto-seed]')?.addEventListener('click', () => {
      if (!this.spectrum) return;
      uisfx.play('select');
      this.components = this.spectrum.initial_components.map((c) => ({
        v_center_kms: c.v_center_kms,
        v_err_kms: null,
        log10_n_cm2: c.log10_n_cm2,
        log_n_err_dex: null,
        b_kms: c.b_kms,
        b_err_kms: null,
        fixed: Boolean(c.fixed),
      }));
      this.fitResult = null;
      this.renderComponentTable();
      this.renderSummary();
      this.drawCanvas();
    });

    this.fitBtnEl.addEventListener('click', () => {
      void this.runLmFit();
    });

    this.latexBtnEl.addEventListener('click', () => {
      void this.copyApjLatex();
    });

    this.csvBtnEl.addEventListener('click', () => {
      this.exportCsv();
    });

    const triggerUpload = () => this.fileInputEl.click();
    this.el.querySelector('[data-vl-upload]')?.addEventListener('click', triggerUpload);
    this.el.querySelector('[data-vl-upload-alt]')?.addEventListener('click', triggerUpload);
    this.fileInputEl.addEventListener('change', () => {
      const file = this.fileInputEl.files?.[0];
      if (file) void this.handleUploadedFile(file);
      this.fileInputEl.value = '';
    });

    this.el.querySelector('[data-vl-apply-spline]')?.addEventListener('click', () => {
      void this.applyContinuumSpline(false);
    });
    this.el.querySelector('[data-vl-reset-flat]')?.addEventListener('click', () => {
      void this.applyContinuumSpline(true);
    });

    // Line-ID inputs & presets (debounced + AbortController guarded)
    const queryLineId = () => this.scheduleLineIdQuery();
    this.lineWaveInputEl.addEventListener('input', queryLineId);
    this.lineZInputEl.addEventListener('input', queryLineId);
    this.lineTolInputEl.addEventListener('input', queryLineId);
    this.el.querySelectorAll<HTMLButtonElement>('[data-line-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        uisfx.play('click');
        const rest = Number(btn.dataset.linePreset);
        const z = clampNumber(this.lineZInputEl.value, MIN_Z, MAX_Z, 0);
        if (Number.isFinite(rest) && rest > 0) {
          this.lineWaveInputEl.value = (rest * (1 + z)).toFixed(2);
          if (this.lineIdTimer !== null) {
            window.clearTimeout(this.lineIdTimer);
            this.lineIdTimer = null;
          }
          void this.runLineIdQuery();
        }
      });
    });

    // Canvas pointer interactions (drag component tick, click-to-place, hover readout)
    this.canvasEl.addEventListener('pointerdown', (ev) => this.onCanvasPointerDown(ev));
    this.canvasEl.addEventListener('pointermove', (ev) => {
      this.pendingPointerEv = ev;
      this.pointerMoveScheduler.schedule();
    });
    window.addEventListener('pointerup', this.onWindowPointerUp);
    window.addEventListener('pointercancel', this.onWindowPointerCancel);
    window.addEventListener('blur', this.onWindowPointerCancel);
    this.canvasEl.addEventListener('pointerleave', () => {
      this.pointerMoveScheduler.cancel();
      this.pendingPointerEv = null;
      this.hoverVel = null;
      this.hoverReadoutEl.textContent =
        'Drag component ticks horizontally or enable Click to Place';
      this.drawCanvas(true);
    });

    window.addEventListener('keydown', this.onWindowKeyDown);

    const canvasWrap = this.canvasEl.parentElement;
    if (typeof ResizeObserver !== 'undefined') {
      this.ro = new ResizeObserver((entries) => {
        for (const entry of entries) {
          if (canvasWrap && entry.target !== canvasWrap) continue;
          const cr = entry.contentRect;
          if (cr.width > 0 && cr.height > 0) {
            this.wrapCssW = Math.max(320, Math.floor(cr.width));
            this.wrapCssH = Math.max(280, Math.floor(cr.height));
          }
        }
        if (this.openState && !this.destroyed) this.drawCanvas();
      });
      const dialog = this.el.querySelector<HTMLElement>('[data-voigt-lab-dialog]');
      if (canvasWrap) {
        this.ro.observe(canvasWrap);
      } else if (dialog) {
        this.ro.observe(dialog);
      }
    }
    const dialog = this.el.querySelector<HTMLElement>('[data-voigt-lab-dialog]');
    this.focusTrap = new ModalFocusTrap(dialog ?? this.el, {
      onEscape: () => {
        if (!hasOpenModalOverlay(this.el)) this.close();
      },
    });
  }

  isOpen(): boolean {
    return this.openState;
  }

  private cancelOpenRaf(): void {
    if (this.openRafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.openRafId);
    }
    this.openRafId = null;
  }

  private abortFit(): void {
    this.fitAbortCtrl?.abort();
    this.fitAbortCtrl = null;
    this.fitReqSeq = (this.fitReqSeq ?? 0) + 1;
    this.fitting = false;
    if (this.fitBtnEl) this.fitBtnEl.disabled = false;
    this.endAsyncTask?.('fit');
  }

  private abortAod(): void {
    this.aodAbortCtrl?.abort();
    this.aodAbortCtrl = null;
    this.aodReqSeq = (this.aodReqSeq ?? 0) + 1;
    this.endAsyncTask?.('aod');
  }

  open(initialSource: VoigtLabSourceId = 'active_ion'): void {
    if (this.destroyed) return;
    this.openState = true;
    this.el.classList.add('open');
    this.el.setAttribute('aria-hidden', 'false');
    this.focusTrap?.activate();
    uisfx.play('popover-open');

    if (this.sourceSelEl) this.sourceSelEl.value = initialSource;

    this.cancelOpenRaf();
    this.openRafId = requestAnimationFrame(() => {
      this.openRafId = null;
      if (this.destroyed || !this.openState) return;
      if (initialSource === 'active_ion') {
        this.loadActiveSightlineIon();
      } else if (initialSource === 'demo_hires_mgii') {
        void this.loadDemoPreset('demo_hires_mgii');
      } else {
        void this.loadDemoPreset('demo_cos_ovi');
      }
      void this.runLineIdQuery();
    });
  }

  /** Apply recorded macro parameters, open the Voigt Lab, and configure fitting controls. */
  openWithMacroParams(params: {
    ion: string;
    components: number;
    vMinKms: number;
    vMaxKms: number;
    resolvingPower: number;
    tiedKinematics: boolean;
  }): void {
    if (this.destroyed) return;
    this.pendingMacroParams = { ...params };
    const cleanIon = typeof params.ion === 'string' ? params.ion.trim().toLowerCase() : '';
    const activeSpecs = this.opts.getActiveSpectra?.() ?? [];
    const matchingActive = activeSpecs.find(
      (s) => s.ionId.toLowerCase() === cleanIon || s.label.toLowerCase().includes(cleanIon),
    );
    if (matchingActive) this.openWithIonSpectrum(matchingActive);
    else this.open('active_ion');
  }

  /** Open the Voigt Lab directly from IonZoomModal with the active sightline ion spectrum. */
  openWithIonSpectrum(spec: IonSpectrum, state?: StudioState): void {
    if (this.destroyed) return;
    this.openState = true;
    this.el.classList.add('open');
    this.el.setAttribute('aria-hidden', 'false');
    this.focusTrap?.activate();
    uisfx.play('popover-open');

    if (this.sourceSelEl) this.sourceSelEl.value = 'active_ion';
    if (spec !== this.sourceSpec) {
      this.abortFit();
      this.abortAod();
      this.ingestIonSpectrum(spec, state);
    }
    this.cancelOpenRaf();
    this.openRafId = requestAnimationFrame(() => {
      this.openRafId = null;
      if (this.destroyed || !this.openState) return;
      void this.runLineIdQuery();
      this.drawCanvas();
    });
  }

  close(opts?: { silent?: boolean }): void {
    this.cancelOpenRaf();
    this.pointerMoveScheduler?.cancel();
    this.pendingPointerEv = null;
    if (this.draggingCompIdx !== null) {
      this.draggingCompIdx = null;
      this.canvasEl?.classList?.remove('is-dragging');
      this.canvasEl?.setAttribute?.('data-cursor', 'crosshair');
    }
    this.abortFit();
    this.abortAod();
    this.spectrumAbortCtrl?.abort();
    this.spectrumAbortCtrl = null;
    this.spectrumReqSeq = (this.spectrumReqSeq ?? 0) + 1;
    if (this.lineIdTimer !== null) {
      window.clearTimeout(this.lineIdTimer);
      this.lineIdTimer = null;
    }
    this.lineIdAbortCtrl?.abort();
    this.lineIdAbortCtrl = null;
    this.lineIdReqSeq = (this.lineIdReqSeq ?? 0) + 1;
    this.activeAsyncTasks?.clear();
    this.syncLoadingUi();
    if (!this.openState) return;
    this.openState = false;
    this.el?.classList?.remove('open');
    this.el?.setAttribute?.('aria-hidden', 'true');
    this.focusTrap?.deactivate({ restoreFocus: !opts?.silent });
    if (!opts?.silent) uisfx.play('popover-close');
    this.opts?.onClose?.();
  }

  private setStatus(msg: string, tone: 'idle' | 'ok' | 'warn' = 'idle'): void {
    if (!this.statusEl) return;
    this.statusEl.textContent = msg;
    this.statusEl.classList.toggle('is-ok', tone === 'ok');
    this.statusEl.classList.toggle('is-warn', tone === 'warn');
  }

  private beginAsyncTask(key: string, label: string): void {
    if (!this.activeAsyncTasks) this.activeAsyncTasks = new Map<string, string>();
    this.activeAsyncTasks.set(key, label);
    this.syncLoadingUi();
  }

  private endAsyncTask(key: string): void {
    this.activeAsyncTasks?.delete(key);
    this.syncLoadingUi();
  }

  private syncLoadingUi(): void {
    const tasks = this.activeAsyncTasks;
    const busy = Boolean(tasks && tasks.size > 0);
    const labels = tasks ? Array.from(tasks.values()) : [];
    const activeLabel = labels.length > 0 ? labels[labels.length - 1] : '';
    if (this.loadingHairlineEl) this.loadingHairlineEl.hidden = !busy;
    if (this.computingPillEl) this.computingPillEl.hidden = !busy;
    if (activeLabel && this.computingTextEl) {
      this.computingTextEl.textContent = activeLabel;
    }
    const showColdSkeleton = busy && this.spectrum === null;
    if (this.coldSkeletonEl) {
      this.coldSkeletonEl.hidden = !showColdSkeleton;
      this.coldSkeletonEl.setAttribute('aria-busy', showColdSkeleton ? 'true' : 'false');
    }
    if (this.canvasWrapEl) {
      this.canvasWrapEl.classList.toggle('is-stale-loading', busy && this.spectrum !== null);
    }
  }

  private syncHeaderState(): void {
    const hasDoublet = Boolean(this.spectrum?.doublet_partner);
    this.jointBtnEl.disabled = !hasDoublet;
    const jointActive = hasDoublet && this.jointDoublet;
    this.jointBtnEl.classList.toggle('active', jointActive);
    this.jointBtnEl.setAttribute('aria-pressed', String(jointActive));

    this.placeBtnEl.classList.toggle('active', this.clickToPlace);
    this.placeBtnEl.setAttribute('aria-pressed', String(this.clickToPlace));
  }

  private async loadDemoPreset(preset: 'demo_cos_ovi' | 'demo_hires_mgii'): Promise<void> {
    if (this.destroyed) return;
    this.abortFit();
    this.abortAod();
    this.spectrumAbortCtrl?.abort();
    const ctrl = new AbortController();
    this.spectrumAbortCtrl = ctrl;
    const seq = (this.spectrumReqSeq ?? 0) + 1;
    this.spectrumReqSeq = seq;
    const isCurrent = () => !this.destroyed && seq === this.spectrumReqSeq && !ctrl.signal.aborted;

    this.setStatus('Loading benchmark doublet…', 'warn');
    this.beginAsyncTask('spectrum', 'Loading benchmark doublet…');
    try {
      const resp = await fetch(`${API_BASE}/api/voigt/parse-spectrum`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ preset }),
        signal: ctrl.signal,
      });
      if (!isCurrent()) return;
      if (!resp.ok) {
        const err = (await safeJsonFromResponse(resp)) as { error?: string } | null;
        if (!isCurrent()) return;
        throw new Error(err?.error ?? `HTTP ${resp.status}`);
      }
      const raw = await safeJsonFromResponse(resp);
      if (!isCurrent()) return;
      if (!isPlainRecord(raw) || (!Array.isArray(raw.vel_kms) && typeof raw.object_name !== 'string')) {
        throw new Error('Malformed spectrum response payload');
      }
      // The demos are computed profiles that carry a real quasar's name.
      const data = { ...(raw as unknown as LoadedSpectrumData), object_name: DEMO_NAME };
      this.applyLoadedSpectrum(data);
      this.setStatus(`Loaded ${data.object_name}`, 'ok');
    } catch (err) {
      if (!isCurrent()) return;
      const msg = err instanceof Error ? err.message : String(err);
      this.setStatus(`Load error: ${msg}`, 'warn');
    } finally {
      if (this.spectrumAbortCtrl === ctrl) {
        this.spectrumAbortCtrl = null;
        this.endAsyncTask('spectrum');
      }
    }
  }

  private loadActiveSightlineIon(): void {
    if (this.destroyed) return;
    this.abortFit();
    this.abortAod();
    this.spectrumAbortCtrl?.abort();
    this.spectrumAbortCtrl = null;
    this.spectrumReqSeq = (this.spectrumReqSeq ?? 0) + 1;
    this.endAsyncTask('spectrum');
    const list = this.opts.getActiveSpectra?.() ?? [];
    const picked = this.opts.getSelectedSpectrum?.() ?? list.find((s) => s.ewMilliA > 15) ?? list[0];
    if (!picked) {
      this.clearSpectrum();
      this.setStatus('No sightline spectrum. Open one in Spectra, upload a file or choose a demo', 'warn');
      return;
    }
    this.ingestIonSpectrum(picked, store.get());
  }

  private clearSpectrum(): void {
    this.sourceSpec = null;
    this.spectrum = null;
    this.fitResult = null;
    this.aodResult = null;
    this.components = [];
    if (this.canvasTitleEl) this.canvasTitleEl.textContent = '';
    if (this.metricsStripEl) this.metricsStripEl.textContent = '';
    this.renderComponentTable();
    this.renderSummary();
    this.drawCanvas();
  }

  private ingestIonSpectrum(spec: IonSpectrum, state?: StudioState): void {
    const st = state ?? store.get();
    const velRaw = spec.velocity ? Array.from(spec.velocity) : [];
    const n = velRaw.length;
    const vel = velRaw.map((v) => finiteOr(v, 0));
    const fluxSrc =
      spec.noisy && spec.noisy.length === n
        ? Array.from(spec.noisy)
        : spec.intrinsic
          ? Array.from(spec.intrinsic)
          : [];
    const flux = fluxSrc.map((f) => finiteOr(f, 1.0));
    const rRaw =
      spec.band === 'X-ray'
        ? st.spectraControls.rXray
        : spec.band === 'EUV'
          ? st.spectraControls.rEUV
          : st.spectraControls.rUV;
    const r = Number.isFinite(rRaw) && rRaw > 10 ? rRaw : 18000;
    // The S/N control is per resolution element; the fit needs per-pixel errors.
    const dv = n > 1 ? Math.abs(vel[1] - vel[0]) : 0;
    const snrInput = finiteOr(st.spectraControls.snr, 25);
    const snr = Math.max(1e-3, finiteOr(snrPerPixel(Math.max(5, snrInput), dv, r), 25));
    const err = flux.map((f) => Math.sqrt((Math.max(0.02, Number.isFinite(f) ? f : 1.0) + 0.0225) / 1.0225) / snr);
    const z = clampNumber(st.activeObject?.redshift, MIN_Z, MAX_Z, 0);
    const comps = Array.isArray(spec.components) ? spec.components : [];
    const initComps =
      comps.length > 0
        ? comps.slice(0, MAX_COMPONENTS).map((c) => ({
            v_center_kms: clampNumber(c.vCenter, -MAX_ABS_VEL_KMS, MAX_ABS_VEL_KMS, 0),
            log10_n_cm2: clampNumber(c.logN, MIN_LOG_N, MAX_LOG_N, 14.0),
            b_kms: clampNumber(c.bDoppler, MIN_B_KMS, MAX_B_KMS, 20.0),
          }))
        : [
            {
              v_center_kms: 0,
              log10_n_cm2: clampNumber(Math.max(12.5, finiteOr(spec.logNTotal, 14.0)), MIN_LOG_N, MAX_LOG_N, 14.0),
              b_kms: 20,
            },
          ];

    const atomic = resolveIonAtomicConstants(spec.ionId, spec.wavelengthA);
    const waveA = Number.isFinite(spec.wavelengthA) && spec.wavelengthA > 0 ? spec.wavelengthA : 1031.93;
    const data: LoadedSpectrumData = {
      format: 'sightline',
      object_name: st.activeObject.name,
      line_id: spec.ionId,
      label: spec.label,
      lambda_rest_a: waveA,
      f_osc: atomic.fOsc,
      gamma_s: atomic.gamma,
      redshift: z,
      resolving_power: r,
      vel_kms: vel,
      wave_obs_a: vel.map((v) => waveA * (1 + z) * (1 + v / 299792.458)),
      flux_raw: flux,
      flux_norm: flux,
      flux_err: err,
      flux_err_raw: err.slice(),
      continuum: new Array<number>(n).fill(1.0),
      default_continuum_nodes: [
        { x: vel[0] ?? -300, y: 1.0 },
        { x: 0, y: 1.0 },
        { x: vel[n - 1] ?? 300, y: 1.0 },
      ],
      doublet_partner: null,
      initial_components: initComps,
    };
    this.applyLoadedSpectrum(data);
    this.sourceSpec = spec;
    this.setStatus(
      comps.length > MAX_COMPONENTS
        ? `Loaded ${spec.label} with ${MAX_COMPONENTS} of its ${comps.length} components`
        : `Loaded ${spec.label} from active sightline`,
      comps.length > MAX_COMPONENTS ? 'warn' : 'ok',
    );
  }

  private applyLoadedSpectrum(data: LoadedSpectrumData): void {
    this.sourceSpec = null;
    this.isDemo = data.object_name === DEMO_NAME;
    const safeVel = Array.isArray(data.vel_kms) ? data.vel_kms : [];
    const safeFluxRaw = Array.isArray(data.flux_raw) ? data.flux_raw : [];
    const safeFluxNorm = Array.isArray(data.flux_norm) ? data.flux_norm : safeFluxRaw;
    const safeFluxErr = Array.isArray(data.flux_err) ? data.flux_err : [];
    const safeContinuum = Array.isArray(data.continuum) ? data.continuum : [];
    const safeNodes = Array.isArray(data.default_continuum_nodes) ? data.default_continuum_nodes : [];
    const safeInitComps = Array.isArray(data.initial_components) ? data.initial_components : [];
    const normalized: LoadedSpectrumData = {
      ...data,
      lambda_rest_a: Number.isFinite(data.lambda_rest_a) && data.lambda_rest_a > 0 ? data.lambda_rest_a : 1031.93,
      f_osc: Number.isFinite(data.f_osc) && data.f_osc > 0 ? data.f_osc : FALLBACK_OVI_ATOMIC.fOsc,
      gamma_s: Number.isFinite(data.gamma_s) && data.gamma_s > 0 ? data.gamma_s : FALLBACK_OVI_ATOMIC.gamma,
      redshift: clampNumber(data.redshift, MIN_Z, MAX_Z, 0),
      vel_kms: safeVel,
      flux_raw: safeFluxRaw,
      flux_norm: safeFluxNorm,
      flux_err: safeFluxErr,
      continuum: safeContinuum,
      default_continuum_nodes: safeNodes,
      initial_components: safeInitComps,
    };
    if (!normalized.flux_err_raw || normalized.flux_err_raw.length !== normalized.flux_err.length) {
      normalized.flux_err_raw = normalized.flux_err.map((e, i) => {
        if (!Number.isFinite(e) || e >= 5e5) return e;
        const c = normalized.continuum[i];
        return Number.isFinite(c) && c > 0 ? e * c : e;
      });
    }
    this.spectrum = normalized;
    this.fitResult = null;
    this.aodResult = null;
    this.continuumNodes = safeNodes
      .filter((nd) => nd && Number.isFinite(nd.x) && Number.isFinite(nd.y))
      .map((nd) => ({ x: nd.x, y: nd.y }));

    if (typeof normalized.resolving_power === 'number' && Number.isFinite(normalized.resolving_power) && normalized.resolving_power > 10) {
      this.resolvingPower = normalized.resolving_power;
      this.showResolvingPower(this.resolvingPower);
    }

    this.jointDoublet = Boolean(normalized.doublet_partner);
    this.components = safeInitComps.map((c) => ({
      v_center_kms: clampNumber(c?.v_center_kms, -MAX_ABS_VEL_KMS, MAX_ABS_VEL_KMS, 0),
      v_err_kms: null,
      log10_n_cm2: clampNumber(c?.log10_n_cm2, MIN_LOG_N, MAX_LOG_N, 14.0),
      log_n_err_dex: null,
      b_kms: clampNumber(c?.b_kms, MIN_B_KMS, MAX_B_KMS, 18.0),
      b_err_kms: null,
      fixed: Boolean(c?.fixed),
    }));

    if (this.pendingMacroParams) {
      const mp = this.pendingMacroParams;
      this.pendingMacroParams = null;
      if (typeof mp.resolvingPower === 'number' && Number.isFinite(mp.resolvingPower) && mp.resolvingPower > 10) {
        this.resolvingPower = mp.resolvingPower;
        this.showResolvingPower(this.resolvingPower);
      }
      if (typeof mp.tiedKinematics === 'boolean') {
        this.jointDoublet = mp.tiedKinematics;
      }
      const targetCount =
        typeof mp.components === 'number' && Number.isFinite(mp.components)
          ? Math.max(1, Math.min(8, Math.round(mp.components)))
          : this.components.length;
      const vLo =
        typeof mp.vMinKms === 'number' && Number.isFinite(mp.vMinKms) ? mp.vMinKms : -200;
      const vHi =
        typeof mp.vMaxKms === 'number' && Number.isFinite(mp.vMaxKms) ? mp.vMaxKms : 200;
      const lo = Math.min(vLo, vHi);
      const hi = Math.max(vLo, vHi);
      if (this.components.length > targetCount) {
        this.components = this.components.slice(0, targetCount);
      } else {
        while (this.components.length < targetCount) {
          const frac = targetCount === 1 ? 0.5 : this.components.length / (targetCount - 1);
          const v = Number((lo + (hi - lo) * frac * 0.5).toFixed(1));
          this.components.push({
            v_center_kms: clampNumber(v, -MAX_ABS_VEL_KMS, MAX_ABS_VEL_KMS, 0),
            v_err_kms: null,
            log10_n_cm2: 13.8,
            log_n_err_dex: null,
            b_kms: 20,
            b_err_kms: null,
            fixed: false,
          });
        }
      }
    }

    if (this.uploadLamInputEl) this.uploadLamInputEl.value = normalized.lambda_rest_a.toFixed(2);
    if (this.uploadZInputEl) this.uploadZInputEl.value = normalized.redshift.toFixed(4);
    if (this.lineZInputEl) this.lineZInputEl.value = normalized.redshift.toFixed(4);
    if (this.lineWaveInputEl) this.lineWaveInputEl.value = (normalized.lambda_rest_a * (1 + normalized.redshift)).toFixed(2);
    if (this.contNodesInfoEl) this.contNodesInfoEl.textContent = `${this.continuumNodes.length} PCHIP spline anchor nodes (${normalized.format})`;

    this.syncHeaderState();
    this.updateCanvasHeader();
    this.renderComponentTable();
    this.renderSummary();
    this.drawCanvas();
    void this.runAod();
  }

  /** The menu names the resolution the fit uses; one that no preset has gets its own entry. */
  private showResolvingPower(r: number): void {
    if (!this.rSelEl) return;
    const own = this.rSelEl.querySelector('option[data-own]');
    own?.remove();
    const value = String(r);
    if (![...this.rSelEl.options].some((o) => o.value === value)) {
      const opt = document.createElement('option');
      opt.value = value;
      opt.dataset.own = '';
      opt.textContent = `Spectrum (R ${Math.round(r).toLocaleString('en-US')})`;
      this.rSelEl.prepend(opt);
    }
    this.rSelEl.value = value;
  }

  private updateCanvasHeader(): void {
    if (!this.spectrum) return;
    const titleStr =
      this.jointDoublet && this.spectrum.doublet_partner
        ? `${this.spectrum.label} + ${this.spectrum.doublet_partner.label} Å`
        : `${this.spectrum.label} Å`;
    if (this.canvasTitleEl) this.canvasTitleEl.innerHTML = `${this.isDemo ? 'Demo ' : ''}${formatMathHtml(titleStr)}`;

    const chips: string[] = [];
    if (this.fitResult) {
      if (Number.isFinite(this.fitResult.chi2_red)) {
        chips.push(
          `<span class="vl-chip">${formatMathHtml(`chi^2_nu = ${this.fitResult.chi2_red.toFixed(2)}`)}</span>`,
        );
      }
      if (Number.isFinite(this.fitResult.aic)) {
        chips.push(`<span class="vl-chip">AIC ${this.fitResult.aic.toFixed(1)}</span>`);
      }
      if (Number.isFinite(this.fitResult.bic)) {
        chips.push(`<span class="vl-chip">BIC ${this.fitResult.bic.toFixed(1)}</span>`);
      }
    }
    if (this.aodResult) {
      const cls = this.aodResult.hidden_saturation ? 'vl-chip vl-chip-sat' : 'vl-chip vl-chip-thin';
      chips.push(`<span class="${cls}">${escapeHtml(this.aodResult.diagnostic_label)}</span>`);
    }
    if (this.metricsStripEl) this.metricsStripEl.innerHTML = chips.join('');
  }

  private async runLmFit(): Promise<void> {
    if (this.destroyed || !this.spectrum || this.fitting) return;
    if (this.components.length === 0) {
      this.addComponentAt(0);
    }
    this.fitAbortCtrl?.abort();
    const ctrl = new AbortController();
    this.fitAbortCtrl = ctrl;
    const seq = (this.fitReqSeq ?? 0) + 1;
    this.fitReqSeq = seq;
    const targetSpectrum = this.spectrum;
    const isCurrent = () =>
      !this.destroyed &&
      seq === this.fitReqSeq &&
      !ctrl.signal.aborted &&
      this.spectrum === targetSpectrum;

    this.fitting = true;
    if (this.fitBtnEl) this.fitBtnEl.disabled = true;
    this.setStatus('Running Damped LM Voigt Fit…', 'warn');
    this.beginAsyncTask('fit', 'Refitting Voigt profile…');
    uisfx.play('click');

    const transitions: Array<Record<string, unknown>> = [
      {
        line_id: targetSpectrum.line_id,
        label: targetSpectrum.label,
        lambda_rest_a: targetSpectrum.lambda_rest_a,
        f_osc: targetSpectrum.f_osc,
        gamma_s: targetSpectrum.gamma_s,
        vel_kms: targetSpectrum.vel_kms,
        flux: targetSpectrum.flux_norm,
        flux_err: targetSpectrum.flux_err,
      },
    ];
    if (this.jointDoublet && targetSpectrum.doublet_partner) {
      const p = targetSpectrum.doublet_partner;
      transitions.push({
        line_id: p.line_id,
        label: p.label,
        lambda_rest_a: p.lambda_rest_a,
        f_osc: p.f_osc,
        gamma_s: p.gamma_s,
        vel_kms: p.vel_kms,
        flux: p.flux_norm,
        flux_err: p.flux_err,
      });
    }

    const payload = {
      resolving_power: this.resolvingPower,
      redshift: targetSpectrum.redshift,
      object_name: targetSpectrum.object_name,
      transitions,
      initial_components: this.components.map((c) => ({
        v_center_kms: clampNumber(c.v_center_kms, -MAX_ABS_VEL_KMS, MAX_ABS_VEL_KMS, 0),
        log10_n_cm2: clampNumber(c.log10_n_cm2, MIN_LOG_N, MAX_LOG_N, 14.0),
        b_kms: clampNumber(c.b_kms, MIN_B_KMS, MAX_B_KMS, 18.0),
        fixed: Boolean(c.fixed),
      })),
      max_iterations: 80,
    };

    try {
      const resp = await fetch(`${API_BASE}/api/voigt/fit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: ctrl.signal,
      });
      if (!isCurrent()) return;
      if (!resp.ok) {
        const errJson = (await safeJsonFromResponse(resp)) as { error?: string } | null;
        if (!isCurrent()) return;
        throw new Error(errJson?.error ?? `HTTP ${resp.status}`);
      }
      const rawFit = await safeJsonFromResponse(resp);
      if (!isCurrent()) return;
      if (
        !isPlainRecord(rawFit) ||
        !Array.isArray(rawFit.components) ||
        !Array.isArray(rawFit.transitions) ||
        !rawFit.components.every((c) => isPlainRecord(c)) ||
        !rawFit.transitions.every(
          (tr) =>
            isPlainRecord(tr) &&
            Array.isArray(tr.vel_kms) &&
            Array.isArray(tr.flux_obs) &&
            Array.isArray(tr.flux_err) &&
            Array.isArray(tr.model_flux) &&
            Array.isArray(tr.residuals_sigma) &&
            Array.isArray(tr.component_fluxes) &&
            tr.component_fluxes.every((cf) => Array.isArray(cf)),
        )
      ) {
        throw new Error('Malformed Voigt fit response');
      }
      const fit = rawFit as unknown as VoigtFitApiResponse;
      const nextComponents = fit.components.map((c) => ({
        v_center_kms: clampNumber(c.v_center_kms, -MAX_ABS_VEL_KMS, MAX_ABS_VEL_KMS, 0),
        v_err_kms: typeof c.v_err_kms === 'number' && Number.isFinite(c.v_err_kms) ? c.v_err_kms : null,
        log10_n_cm2: clampNumber(c.log10_n_cm2, MIN_LOG_N, MAX_LOG_N, 14.0),
        log_n_err_dex:
          typeof c.log_n_err_dex === 'number' && Number.isFinite(c.log_n_err_dex) ? c.log_n_err_dex : null,
        b_kms: clampNumber(c.b_kms, MIN_B_KMS, MAX_B_KMS, 18.0),
        b_err_kms: typeof c.b_err_kms === 'number' && Number.isFinite(c.b_err_kms) ? c.b_err_kms : null,
        fixed: Boolean(c.fixed_v && c.fixed_log_n && c.fixed_b),
      }));
      this.fitResult = fit;
      this.components = nextComponents;
      const ms =
        typeof fit.elapsed_ms === 'number' && Number.isFinite(fit.elapsed_ms)
          ? ` (${fit.elapsed_ms.toFixed(1)} ms)`
          : '';
      const problem = this.fitProblem();
      this.setStatus(problem ?? `Converged in ${fit.iterations} iters${ms}`, problem ? 'warn' : 'ok');
      uisfx.play('select');
      this.updateCanvasHeader();
      this.renderComponentTable();
      this.renderSummary();
      this.drawCanvas();
    } catch (err) {
      if (!isCurrent()) return;
      const msg = err instanceof Error ? err.message : String(err);
      this.setStatus(`Fit failed: ${msg}`, 'warn');
    } finally {
      if (this.fitAbortCtrl === ctrl) {
        this.fitAbortCtrl = null;
        this.fitting = false;
        if (this.fitBtnEl) this.fitBtnEl.disabled = false;
        this.endAsyncTask('fit');
      }
    }
  }

  private async runAod(): Promise<void> {
    if (this.destroyed || !this.spectrum) return;
    const targetSpectrum = this.spectrum;
    this.aodAbortCtrl?.abort();
    const ctrl = new AbortController();
    this.aodAbortCtrl = ctrl;
    const seq = (this.aodReqSeq ?? 0) + 1;
    this.aodReqSeq = seq;
    const isCurrent = () =>
      !this.destroyed &&
      seq === this.aodReqSeq &&
      !ctrl.signal.aborted &&
      this.spectrum === targetSpectrum;

    const vMin = finiteOr(this.spectrum.vel_kms[0], -200);
    const vMax = finiteOr(this.spectrum.vel_kms[this.spectrum.vel_kms.length - 1], 200);
    const body: Record<string, unknown> = {
      strong: {
        line_id: this.spectrum.line_id,
        label: this.spectrum.label,
        lambda_rest_a: this.spectrum.lambda_rest_a,
        f_osc: this.spectrum.f_osc,
        vel_kms: this.spectrum.vel_kms,
        flux: this.spectrum.flux_norm,
        flux_err: this.spectrum.flux_err,
      },
      v_min_kms: Math.max(vMin, -150),
      v_max_kms: Math.min(vMax, 150),
    };
    if (this.jointDoublet && this.spectrum.doublet_partner) {
      const p = this.spectrum.doublet_partner;
      body.weak = {
        line_id: p.line_id,
        label: p.label,
        lambda_rest_a: p.lambda_rest_a,
        f_osc: p.f_osc,
        vel_kms: p.vel_kms,
        flux: p.flux_norm,
        flux_err: p.flux_err,
      };
    }
    this.beginAsyncTask('aod', 'Computing AOD optical depth…');
    try {
      const resp = await fetch(`${API_BASE}/api/voigt/aod`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: ctrl.signal,
      });
      if (!isCurrent()) return;
      if (!resp.ok) {
        const err = (await safeJsonFromResponse(resp)) as { error?: string } | null;
        if (!isCurrent()) return;
        throw new Error(err?.error ?? `HTTP ${resp.status}`);
      }
      const raw = await safeJsonFromResponse(resp);
      if (!isCurrent()) return;
      const isValidAodLine = (line: unknown): line is AodLineProfile =>
        isPlainRecord(line) && Array.isArray(line.na_v) && Array.isArray(line.vel_kms);
      if (
        !isPlainRecord(raw) ||
        !isValidAodLine(raw.strong) ||
        (raw.weak != null && !isValidAodLine(raw.weak))
      ) {
        throw new Error('Malformed AOD response');
      }
      this.aodResult = raw as unknown as AodApiResponse;
      this.updateCanvasHeader();
      this.renderSummary();
      this.drawCanvas();
    } catch (err) {
      if (!isCurrent()) return;
      const msg = err instanceof Error ? err.message : String(err);
      this.setStatus(`AOD error: ${msg}`, 'warn');
    } finally {
      if (this.aodAbortCtrl === ctrl) {
        this.aodAbortCtrl = null;
        this.endAsyncTask('aod');
      }
    }
  }

  private scheduleLineIdQuery(): void {
    if (this.destroyed) return;
    if (this.lineIdTimer !== null) {
      window.clearTimeout(this.lineIdTimer);
    }
    this.lineIdAbortCtrl?.abort();
    this.lineIdAbortCtrl = null;
    this.lineIdReqSeq = (this.lineIdReqSeq ?? 0) + 1;
    this.lineIdTimer = window.setTimeout(() => {
      this.lineIdTimer = null;
      if (this.destroyed) return;
      void this.runLineIdQuery();
    }, 180);
  }

  private async runLineIdQuery(): Promise<void> {
    if (this.destroyed || !this.lineWaveInputEl || !this.lineResultsBodyEl) return;
    const obsW = finiteOr(this.lineWaveInputEl.value, Number.NaN);
    const z = clampNumber(this.lineZInputEl?.value, MIN_Z, MAX_Z, 0);
    const rawTol = finiteOr(this.lineTolInputEl?.value, 8.0);
    const tol = rawTol > 0 ? clampNumber(rawTol, MIN_LINE_TOL_A, MAX_LINE_TOL_A, 8.0) : 8.0;
    this.lineIdAbortCtrl?.abort();
    this.lineIdAbortCtrl = null;
    const seq = (this.lineIdReqSeq ?? 0) + 1;
    this.lineIdReqSeq = seq;

    if (!Number.isFinite(obsW) || obsW <= 0 || obsW > 1e9) {
      this.lineResultsBodyEl.innerHTML =
        '<tr><td colspan="5" style="color:var(--text-muted)">Enter observed wavelength</td></tr>';
      return;
    }
    const ctrl = new AbortController();
    this.lineIdAbortCtrl = ctrl;
    const isCurrent = () => !this.destroyed && seq === this.lineIdReqSeq && !ctrl.signal.aborted;
    if (this.lineResultsBodyEl?.children && this.lineResultsBodyEl.children.length === 0) {
      this.lineResultsBodyEl.innerHTML = [74, 58, 66]
        .map(
          (w) => `
          <tr role="status" aria-busy="true" aria-label="Loading rest-wavelength line matches">
            <td><div class="cgs-skeleton-line cgs-skeleton-line--title" style="width:${w}%"></div></td>
            <td><div class="cgs-skeleton-line" style="width:68%"></div></td>
            <td><div class="cgs-skeleton-line" style="width:52%"></div></td>
            <td><div class="cgs-skeleton-line" style="width:60%"></div></td>
            <td><div class="cgs-skeleton-line" style="width:64%"></div></td>
          </tr>`,
        )
        .join('');
    }
    try {
      const url = `${API_BASE}/api/voigt/line-catalog?obs_wave_a=${encodeURIComponent(obsW)}&z=${encodeURIComponent(z)}&tol_a=${encodeURIComponent(tol)}`;
      const resp = await fetch(url, { signal: ctrl.signal });
      if (!isCurrent()) return;
      if (!resp.ok) {
        const err = (await safeJsonFromResponse(resp)) as { error?: string } | null;
        if (!isCurrent()) return;
        throw new Error(err?.error ?? `HTTP ${resp.status}`);
      }
      const rawJson = await safeJsonFromResponse(resp);
      if (!isCurrent()) return;
      const json = isPlainRecord(rawJson) ? rawJson : {};
      const rawMatches = Array.isArray(json.matches) ? json.matches : [];
      const matches = (rawMatches as LineIdMatch[])
        .filter((m) => isPlainRecord(m) && isPlainRecord(m.line))
        .slice(0, 6);
      if (matches.length === 0) {
        this.lineResultsBodyEl.innerHTML =
          '<tr><td colspan="5" style="color:var(--text-muted)">No catalog transition within tolerance</td></tr>';
        return;
      }
      this.lineResultsBodyEl.innerHTML = matches
        .map((m) => {
          const lamRest = Number.isFinite(m.line.lambda_rest_a) ? m.line.lambda_rest_a.toFixed(2) : '--';
          const fStr =
            Number.isFinite(m.line.f_osc) && m.line.f_osc > 0 ? m.line.f_osc.toFixed(3) : 'em';
          const dvStr = Number.isFinite(m.delta_v_kms)
            ? `${m.delta_v_kms >= 0 ? '+' : ''}${m.delta_v_kms.toFixed(0)}`
            : '--';
          const zImpStr = Number.isFinite(m.implied_z) ? m.implied_z.toFixed(4) : '--';
          return `
          <tr>
            <td style="font-weight:600;">${escapeHtml(m.line.label)}</td>
            <td>${lamRest}</td>
            <td>${fStr}</td>
            <td>${dvStr}</td>
            <td>${zImpStr}</td>
          </tr>
        `;
        })
        .join('');
    } catch (err) {
      if (!isCurrent()) return;
      const msg = err instanceof Error ? err.message : String(err);
      this.lineResultsBodyEl.innerHTML = `<tr><td colspan="5" style="color:var(--red,#ef4444);">Line ID error: ${escapeHtml(msg)}</td></tr>`;
    } finally {
      if (this.lineIdAbortCtrl === ctrl) this.lineIdAbortCtrl = null;
    }
  }

  private async handleUploadedFile(file: File): Promise<void> {
    if (this.destroyed || !file) return;
    if (file.size > MAX_VOIGT_UPLOAD_BYTES) {
      const maxMb = (MAX_VOIGT_UPLOAD_BYTES / (1024 * 1024)).toFixed(0);
      const sizeMb = (file.size / (1024 * 1024)).toFixed(1);
      this.setStatus(
        `Upload failed: ${file.name} (${sizeMb} MB) exceeds the ${maxMb} MB 1D spectrum limit`,
        'warn',
      );
      return;
    }
    this.abortFit();
    this.abortAod();
    this.spectrumAbortCtrl?.abort();
    const ctrl = new AbortController();
    this.spectrumAbortCtrl = ctrl;
    const seq = (this.spectrumReqSeq ?? 0) + 1;
    this.spectrumReqSeq = seq;
    const isCurrent = () => !this.destroyed && seq === this.spectrumReqSeq && !ctrl.signal.aborted;

    this.setStatus(`Parsing ${file.name}…`, 'warn');
    this.beginAsyncTask('spectrum', `Parsing ${file.name}…`);
    const isFits = /\.(fits|fit|fts)$/i.test(file.name);
    const lam = finiteOr(this.uploadLamInputEl?.value, Number.NaN);
    const z = finiteOr(this.uploadZInputEl?.value, Number.NaN);
    const payload: Record<string, unknown> = {
      filename: file.name,
      lambda_rest_a: Number.isFinite(lam) && lam > 0 && lam < 1e9 ? lam : undefined,
      redshift: Number.isFinite(z) && z >= MIN_Z && z <= MAX_Z ? z : undefined,
    };

    try {
      if (isFits) {
        const buf = await file.arrayBuffer();
        if (!isCurrent()) return;
        const bytes = new Uint8Array(buf);
        payload.fits_base64 = encodeBytesToBase64(bytes);
      } else {
        const text = await file.text();
        if (!isCurrent()) return;
        payload.text = text;
      }

      const resp = await fetch(`${API_BASE}/api/voigt/parse-spectrum`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: ctrl.signal,
      });
      if (!isCurrent()) return;
      if (!resp.ok) {
        const err = (await safeJsonFromResponse(resp)) as { error?: string } | null;
        if (!isCurrent()) return;
        throw new Error(err?.error ?? `HTTP ${resp.status}`);
      }
      const rawParsed = await safeJsonFromResponse(resp);
      if (!isCurrent()) return;
      if (!isPlainRecord(rawParsed) || !Array.isArray(rawParsed.vel_kms)) {
        throw new Error('Malformed parsed spectrum response');
      }
      const parsed = rawParsed as unknown as LoadedSpectrumData;
      const opt = this.sourceSelEl?.querySelector<HTMLOptionElement>('option[value="uploaded"]');
      if (opt) {
        opt.disabled = false;
        opt.textContent = `Uploaded: ${file.name}`;
      }
      if (this.sourceSelEl) this.sourceSelEl.value = 'uploaded';
      this.applyLoadedSpectrum(parsed);
      this.setStatus(`Uploaded ${file.name} (${parsed.vel_kms.length} px)`, 'ok');
      this.opts.onNotify?.('Loaded 1D spectrum', file.name);
    } catch (err) {
      if (!isCurrent()) return;
      const msg = err instanceof Error ? err.message : String(err);
      this.setStatus(`Upload failed: ${msg}`, 'warn');
    } finally {
      if (this.spectrumAbortCtrl === ctrl) {
        this.spectrumAbortCtrl = null;
        this.endAsyncTask('spectrum');
      }
    }
  }

  private async applyContinuumSpline(resetFlat: boolean): Promise<void> {
    if (this.destroyed || !this.spectrum) return;
    const targetSpectrum = this.spectrum;
    this.abortFit();
    this.spectrumAbortCtrl?.abort();
    const ctrl = new AbortController();
    this.spectrumAbortCtrl = ctrl;
    const seq = (this.spectrumReqSeq ?? 0) + 1;
    this.spectrumReqSeq = seq;
    const isCurrent = () =>
      !this.destroyed &&
      seq === this.spectrumReqSeq &&
      !ctrl.signal.aborted &&
      this.spectrum === targetSpectrum;

    const nodes = resetFlat
      ? [
          { x: finiteOr(targetSpectrum.vel_kms[0], -200), y: 1.0 },
          { x: finiteOr(targetSpectrum.vel_kms[targetSpectrum.vel_kms.length - 1], 200), y: 1.0 },
        ]
      : this.continuumNodes;

    this.beginAsyncTask(
      'spectrum',
      resetFlat ? 'Resetting flat continuum…' : 'Applying continuum spline…',
    );
    try {
      const resp = await fetch(`${API_BASE}/api/voigt/parse-spectrum`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          vel_kms: targetSpectrum.vel_kms,
          flux_raw: targetSpectrum.flux_raw,
          flux_err: targetSpectrum.flux_err_raw ?? targetSpectrum.flux_err,
          continuum_nodes: nodes,
        }),
        signal: ctrl.signal,
      });
      if (!isCurrent()) return;
      if (!resp.ok) {
        const err = (await safeJsonFromResponse(resp)) as { error?: string } | null;
        if (!isCurrent()) return;
        throw new Error(err?.error ?? `HTTP ${resp.status}`);
      }
      const rawNorm = await safeJsonFromResponse(resp);
      if (!isCurrent()) return;
      if (
        !isPlainRecord(rawNorm) ||
        !Array.isArray(rawNorm.continuum) ||
        !Array.isArray(rawNorm.flux_norm) ||
        !Array.isArray(rawNorm.err_norm)
      ) {
        throw new Error('Malformed continuum response');
      }
      const norm = rawNorm as unknown as {
        continuum: number[];
        flux_norm: number[];
        err_norm: number[];
      };
      targetSpectrum.continuum = norm.continuum;
      targetSpectrum.flux_norm = norm.flux_norm;
      targetSpectrum.flux_err = norm.err_norm;
      this.fitResult = null;
      this.setStatus(resetFlat ? 'Reset flat continuum (1.0)' : 'Applied PCHIP continuum spline', 'ok');
      void this.runAod();
      this.drawCanvas();
    } catch (err) {
      if (!isCurrent()) return;
      const msg = err instanceof Error ? err.message : String(err);
      this.setStatus(`Continuum update failed: ${msg}`, 'warn');
    } finally {
      if (this.spectrumAbortCtrl === ctrl) {
        this.spectrumAbortCtrl = null;
        this.endAsyncTask('spectrum');
      }
    }
  }

  private addComponentAt(velKms: number): void {
    if (this.components.length >= MAX_COMPONENTS) {
      this.opts.onNotify?.(`Maximum ${MAX_COMPONENTS} components reached`);
      return;
    }
    const safeVel = clampNumber(velKms, -MAX_ABS_VEL_KMS, MAX_ABS_VEL_KMS, 0);
    let logN = 14.0;
    if (this.spectrum && this.spectrum.vel_kms.length > 0) {
      // Estimate local optical depth near velKms
      let bestIdx = 0;
      let bestDist = Infinity;
      for (let i = 0; i < this.spectrum.vel_kms.length; i++) {
        const vi = this.spectrum.vel_kms[i];
        if (!Number.isFinite(vi)) continue;
        const d = Math.abs(vi - safeVel);
        if (d < bestDist) {
          bestDist = d;
          bestIdx = i;
        }
      }
      const rawF = this.spectrum.flux_norm[bestIdx];
      const f = Math.max(0.05, Math.min(0.95, Number.isFinite(rawF) ? rawF : 0.5));
      const tau = -Math.log(f);
      const lamCm = this.spectrum.lambda_rest_a * 1e-8;
      const nEst = (tau * 18e5) / (SQRT_PI_E2_OVER_MEC * Math.max(1e-4, this.spectrum.f_osc) * lamCm);
      if (Number.isFinite(nEst) && nEst > 1e10) {
        logN = Math.max(11.0, Math.min(20.0, Math.log10(nEst)));
      }
    }
    this.components.push({
      v_center_kms: Number(safeVel.toFixed(1)),
      v_err_kms: null,
      log10_n_cm2: Number(logN.toFixed(2)),
      log_n_err_dex: null,
      b_kms: 18.0,
      b_err_kms: null,
      fixed: false,
    });
    this.fitResult = null;
    this.renderComponentTable();
    this.renderSummary();
    this.drawCanvas();
  }

  private renderComponentTable(): void {
    if (!this.compTableBodyEl) return;
    const colors = getCompColors();
    if (this.compCountEl) this.compCountEl.textContent = `Voigt Components (${this.components.length})`;
    this.compTableBodyEl.innerHTML = this.components
      .map((c, idx) => {
        const color = colors[idx % colors.length];
        const vCenter = finiteOr(c.v_center_kms, 0);
        const logN = clampNumber(c.log10_n_cm2, MIN_LOG_N, MAX_LOG_N, 14.0);
        const bKms = clampNumber(c.b_kms, MIN_B_KMS, MAX_B_KMS, 18.0);
        const loose = isLoose(c);
        const vErrStr =
          c.v_err_kms !== null && Number.isFinite(c.v_err_kms)
            ? c.fixed
              ? 'fixed'
              : loose
                ? ''
                : `± ${c.v_err_kms.toFixed(2)}`
            : 'unfitted';
        const nErrStr =
          c.log_n_err_dex !== null && Number.isFinite(c.log_n_err_dex)
            ? c.fixed
              ? 'fixed'
              : loose
                ? 'not constrained'
                : `± ${c.log_n_err_dex.toFixed(3)}`
            : 'unfitted';
        const bErrStr =
          c.b_err_kms !== null && Number.isFinite(c.b_err_kms)
            ? c.fixed
              ? 'fixed'
              : loose
                ? ''
                : `± ${c.b_err_kms.toFixed(2)}`
            : 'unfitted';
        const errCls = c.log_n_err_dex !== null && !c.fixed ? 'vl-err-sub has-fit' : 'vl-err-sub';
        const badgeFg = badgeForegroundForHex(color);
        return `
          <tr data-comp-row="${idx}">
            <td><span class="vl-comp-badge" style="background:${color};color:${badgeFg};">C${idx + 1}</span></td>
            <td>
              <input type="number" step="0.5" min="${-MAX_ABS_VEL_KMS}" max="${MAX_ABS_VEL_KMS}" class="vl-num-input" data-comp-field="v" data-idx="${idx}" value="${vCenter.toFixed(1)}" aria-label="Component ${idx + 1} velocity" />
              <span class="${errCls}">${vErrStr}</span>
            </td>
            <td>
              <input type="number" step="0.05" min="${MIN_LOG_N}" max="${MAX_LOG_N}" class="vl-num-input" data-comp-field="logn" data-idx="${idx}" value="${logN.toFixed(2)}" aria-label="Component ${idx + 1} log N" />
              <span class="${errCls}">${nErrStr}</span>
            </td>
            <td>
              <input type="number" step="0.5" min="${MIN_B_KMS}" max="${MAX_B_KMS}" class="vl-num-input" data-comp-field="b" data-idx="${idx}" value="${bKms.toFixed(1)}" aria-label="Component ${idx + 1} Doppler b" />
              <span class="${errCls}">${bErrStr}</span>
            </td>
            <td style="text-align:center;padding-top:7px;">
              <input type="checkbox" data-comp-fix="${idx}" ${c.fixed ? 'checked' : ''} aria-label="Fix component ${idx + 1}" />
            </td>
            <td style="padding-top:5px;">
              <button type="button" class="vl-del-btn" data-comp-del="${idx}" data-cursor="pointer" data-tooltip="Remove component ${idx + 1}" aria-label="Remove component ${idx + 1}">${iconSvg('close', 11)}</button>
            </td>
          </tr>
        `;
      })
      .join('');

    this.compTableBodyEl.querySelectorAll<HTMLInputElement>('[data-comp-field]').forEach((inp) => {
      inp.addEventListener('change', () => {
        const idx = Number(inp.dataset.idx);
        const field = inp.dataset.compField;
        const comp = this.components[idx];
        if (!comp) return;
        const trimmedVal = inp.value.trim();
        const val = trimmedVal === '' ? Number.NaN : Number(trimmedVal);
        if (!Number.isFinite(val)) {
          if (field === 'v') inp.value = comp.v_center_kms.toFixed(1);
          if (field === 'logn') inp.value = comp.log10_n_cm2.toFixed(2);
          if (field === 'b') inp.value = comp.b_kms.toFixed(1);
          return;
        }
        if (field === 'v') {
          comp.v_center_kms = Math.max(-MAX_ABS_VEL_KMS, Math.min(MAX_ABS_VEL_KMS, val));
          inp.value = comp.v_center_kms.toFixed(1);
        }
        if (field === 'logn') {
          comp.log10_n_cm2 = Math.max(MIN_LOG_N, Math.min(MAX_LOG_N, val));
          inp.value = comp.log10_n_cm2.toFixed(2);
        }
        if (field === 'b') {
          comp.b_kms = Math.max(MIN_B_KMS, Math.min(MAX_B_KMS, val));
          inp.value = comp.b_kms.toFixed(1);
        }
        this.fitResult = null;
        this.renderSummary();
        this.drawCanvas();
      });
    });

    this.compTableBodyEl.querySelectorAll<HTMLInputElement>('[data-comp-fix]').forEach((chk) => {
      chk.addEventListener('change', () => {
        const idx = Number(chk.dataset.compFix);
        if (this.components[idx]) {
          this.components[idx].fixed = chk.checked;
        }
      });
    });

    this.compTableBodyEl.querySelectorAll<HTMLButtonElement>('[data-comp-del]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.compDel);
        if (this.components.length <= 1) return;
        uisfx.play('click');
        this.components.splice(idx, 1);
        this.fitResult = null;
        this.renderComponentTable();
        this.renderSummary();
        this.drawCanvas();
      });
    });
  }

  /** Why the last fit is not a result, in one sentence; null when it is one. */
  private fitProblem(): string | null {
    const fit = this.fitResult;
    if (!fit) return null;
    if (!fit.converged) return `Did not converge after ${fit.iterations} iters`;
    const loose = this.components.flatMap((c, i) => (isLoose(c) ? [`C${i + 1}`] : []));
    if (loose.length > 0) return `Not constrained by the data: ${loose.join(', ')}. Remove or fix and fit again`;
    if (!(fit.log10_n_total_err <= LOOSE_DEX)) return 'Total log N is not constrained by the data';
    return null;
  }

  private renderSummary(): void {
    if (!this.summaryGridEl) return;
    const sumN = this.components.reduce(
      (acc, c) => acc + Math.pow(10, clampNumber(c?.log10_n_cm2, MIN_LOG_N, MAX_LOG_N, 14.0)),
      0,
    );
    const totLogN =
      this.fitResult &&
      Number.isFinite(this.fitResult.log10_n_total) &&
      Number.isFinite(this.fitResult.log10_n_total_err)
        ? this.fitProblem()
          ? 'not constrained'
          : `${this.fitResult.log10_n_total.toFixed(3)} ± ${this.fitResult.log10_n_total_err.toFixed(3)}`
        : this.components.length > 0 && Number.isFinite(sumN) && sumN > 0
          ? Math.log10(sumN).toFixed(2)
          : '--';
    const chiStr =
      this.fitResult && Number.isFinite(this.fitResult.chi2_red)
        ? `${this.fitResult.chi2_red.toFixed(2)} (dof ${this.fitResult.dof})`
        : 'Click Fit LM';
    const aicBic =
      this.fitResult && Number.isFinite(this.fitResult.aic) && Number.isFinite(this.fitResult.bic)
        ? `${this.fitResult.aic.toFixed(1)} / ${this.fitResult.bic.toFixed(1)}`
        : '--';
    const aodStr =
      this.aodResult &&
      Number.isFinite(this.aodResult.strong?.log10_n_a) &&
      Number.isFinite(this.aodResult.strong?.log10_n_a_err)
        ? this.aodResult.strong.saturated_pixels > 0 || this.aodResult.hidden_saturation
          ? `&gt; ${this.aodResult.strong.log10_n_a.toFixed(2)} saturated`
          : `${this.aodResult.strong.log10_n_a.toFixed(2)} ± ${this.aodResult.strong.log10_n_a_err.toFixed(2)}`
        : '--';

    this.summaryGridEl.innerHTML = `
      <div class="vl-kpi-box">
        <span class="vl-kpi-label">${formatMathHtml('Total log N [cm^-2]')}</span>
        <span class="vl-kpi-val">${totLogN}</span>
      </div>
      <div class="vl-kpi-box">
        <span class="vl-kpi-label">${formatMathHtml('chi^2_nu (Goodness of Fit)')}</span>
        <span class="vl-kpi-val">${chiStr}</span>
      </div>
      <div class="vl-kpi-box">
        <span class="vl-kpi-label">AIC / BIC Selection</span>
        <span class="vl-kpi-val">${aicBic}</span>
      </div>
      <div class="vl-kpi-box">
        <span class="vl-kpi-label">${formatMathHtml('AOD $\\log N_a$ (Strong)')}</span>
        <span class="vl-kpi-val">${aodStr}</span>
      </div>
      <div data-slot="fit-warnings" role="status" style="grid-column:1/-1;min-height:30px;font-size:11px;line-height:15px;color:var(--text-secondary);">${(this.fitResult?.warnings ?? []).map((w) => `<div>${escapeHtml(w)}</div>`).join('')}</div>
    `;
  }

  private async copyApjLatex(): Promise<void> {
    if (this.destroyed) return;
    if (!this.fitResult) {
      await this.runLmFit();
      if (this.destroyed) return;
    }
    if (!this.fitResult || typeof this.fitResult.apj_latex !== 'string' || !this.fitResult.apj_latex) {
      this.setStatus('No ApJ LaTeX table available', 'warn');
      return;
    }
    const problem = this.fitProblem();
    if (problem) {
      this.setStatus(`LaTeX not copied. ${problem}`, 'warn');
      return;
    }
    const ok = await copyTextSafe(this.fitResult.apj_latex);
    uisfx.play('select');
    this.opts.onNotify?.(
      ok ? 'Copied ApJ LaTeX deluxetable' : 'LaTeX table generated',
      `${this.fitResult.components.length} components`,
    );
  }

  private exportCsv(): void {
    const csv =
      this.fitResult?.csv ??
      [
        'component,v_center_kms,log10_n_cm2,b_kms',
        ...this.components.map(
          (c, i) =>
            `${i + 1},${finiteOr(c.v_center_kms, 0).toFixed(3)},${finiteOr(c.log10_n_cm2, 14).toFixed(3)},${finiteOr(c.b_kms, 18).toFixed(3)}`,
        ),
      ].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const rawId = (this.spectrum?.line_id ?? 'spectrum').toLowerCase().replace(/[^a-z0-9_-]+/g, '-');
    const filename = sanitizeExportFilename(`voigt_fit_${this.isDemo ? 'demo_' : ''}${rawId || 'spectrum'}.csv`, 'voigt_fit.csv');
    triggerBlobDownload(blob, filename);
    uisfx.play('select');
    this.opts.onNotify?.('Exported Voigt fit CSV', filename);
  }

  private velToX(v: number, g: CanvasGeometry): number {
    return g.plotX + ((v - g.vMin) / Math.max(1e-6, g.vMax - g.vMin)) * g.plotW;
  }

  private xToVel(x: number, g: CanvasGeometry): number {
    return g.vMin + ((x - g.plotX) / Math.max(1, g.plotW)) * (g.vMax - g.vMin);
  }

  private onCanvasPointerDown(ev: PointerEvent): void {
    if (this.destroyed || !this.canvasGeom || !this.spectrum || !this.canvasEl) return;
    if (typeof ev.button === 'number' && ev.button !== 0) return;
    const rect = this.canvasEl.getBoundingClientRect();
    const px = ev.clientX - rect.left;
    const py = ev.clientY - rect.top;
    if (!Number.isFinite(px) || !Number.isFinite(py)) return;
    const g = this.canvasGeom;
    if (px < g.plotX || px > g.plotX + g.plotW) return;

    // Check if clicking near an existing component tick handle in the flux region
    if (py >= g.fluxTopY - 8 && py <= g.fluxTopY + g.fluxTotalH + 8) {
      let hitIdx: number | null = null;
      let hitDist = 11;
      for (let i = 0; i < this.components.length; i++) {
        const cx = this.velToX(this.components[i].v_center_kms, g);
        const dist = Math.abs(px - cx);
        if (dist < hitDist) {
          hitDist = dist;
          hitIdx = i;
        }
      }
      if (hitIdx !== null && !ev.shiftKey) {
        this.draggingCompIdx = hitIdx;
        this.canvasEl.classList.add('is-dragging');
        this.canvasEl.setAttribute('data-cursor', 'ew-resize');
        return;
      }

      if (this.clickToPlace || ev.shiftKey) {
        const v = this.xToVel(px, g);
        uisfx.play('select');
        this.addComponentAt(v);
      }
    }
  }

  private flushPointerMove(): void {
    const ev = this.pendingPointerEv;
    this.pendingPointerEv = null;
    if (ev && !this.destroyed) this.onCanvasPointerMove(ev);
  }

  private onCanvasPointerMove(ev: PointerEvent): void {
    if (this.destroyed || !this.canvasGeom || !this.spectrum || !this.canvasEl) return;
    const rect = this.canvasEl.getBoundingClientRect();
    const px = ev.clientX - rect.left;
    if (!Number.isFinite(px)) return;
    const g = this.canvasGeom;
    const v = Math.max(g.vMin, Math.min(g.vMax, this.xToVel(px, g)));
    if (!Number.isFinite(v)) return;

    if (this.draggingCompIdx !== null && this.components[this.draggingCompIdx]) {
      this.components[this.draggingCompIdx].v_center_kms = Number(v.toFixed(1));
      this.fitResult = null;
      this.hoverVel = v;
      if (this.hoverReadoutEl) {
        this.hoverReadoutEl.textContent = `Moving C${this.draggingCompIdx + 1}: v_c = ${v.toFixed(1)} km/s`;
      }
      this.drawCanvas(false);
      return;
    }

    if (px >= g.plotX && px <= g.plotX + g.plotW) {
      this.hoverVel = v;
      const idx = this.nearestVelIndex(this.spectrum.vel_kms, v);
      const fObs = this.spectrum.flux_norm[idx];
      const fMod = this.fitResult?.transitions?.[0]?.model_flux?.[idx];
      const resSig = this.fitResult?.transitions?.[0]?.residuals_sigma?.[idx];
      const naVal = this.aodResult?.strong?.na_v?.[idx];
      const parts = [`v = ${v.toFixed(1)} km/s`];
      if (typeof fObs === 'number' && Number.isFinite(fObs)) parts.push(`F = ${fObs.toFixed(3)}`);
      if (typeof fMod === 'number' && Number.isFinite(fMod)) parts.push(`Model = ${fMod.toFixed(3)}`);
      if (typeof resSig === 'number' && Number.isFinite(resSig)) {
        parts.push(`Res = ${resSig >= 0 ? '+' : ''}${resSig.toFixed(2)}σ`);
      }
      if (typeof naVal === 'number' && Number.isFinite(naVal) && naVal > 0) {
        parts.push(`N_a = ${naVal.toExponential(2)}`);
      }
      if (this.hoverReadoutEl) this.hoverReadoutEl.textContent = parts.join('; ');
      this.drawCanvas(true);
    }
  }

  private nearestVelIndex(vel: number[], vq: number): number {
    if (vel.length === 0) return 0;
    let lo = 0;
    let hi = vel.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (vel[mid] < vq) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  private drawCanvas(hoverOnly = false): void {
    const canvas = this.canvasEl;
    const wrap = canvas.parentElement;
    if (!wrap) return;
    if (this.wrapCssW <= 0 || this.wrapCssH <= 0) {
      const mw = wrap.clientWidth;
      const mh = wrap.clientHeight;
      if (mw > 0 && mh > 0) {
        this.wrapCssW = Math.max(320, Math.floor(mw));
        this.wrapCssH = Math.max(280, Math.floor(mh));
      }
    }
    const w = this.wrapCssW > 0 ? this.wrapCssW : Math.max(320, Math.floor(wrap.clientWidth));
    const h = this.wrapCssH > 0 ? this.wrapCssH : Math.max(280, Math.floor(wrap.clientHeight));
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }

    const displayCtx = canvas.getContext('2d');
    if (!displayCtx) return;
    displayCtx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const isLight = store.get().theme === 'light';
    const isCvd = store.get().colorblindSafe;
    const pal = {
      bg: isLight ? '#f7f7f2' : '#08090d',
      panelBg: isLight ? '#ffffff' : '#0d0f15',
      border: isLight ? 'rgba(17, 19, 24, 0.16)' : 'rgba(255, 255, 255, 0.12)',
      grid: isLight ? 'rgba(17, 19, 24, 0.08)' : 'rgba(255, 255, 255, 0.07)',
      text: isLight ? '#111318' : '#f1f3f8',
      muted: isLight ? '#4b515e' : '#96a0b5',
      obsStroke: isLight ? '#1f2937' : '#e2e8f0',
      errFill: isLight ? 'rgba(30, 41, 59, 0.10)' : 'rgba(226, 232, 240, 0.11)',
      modelStroke: isLight ? '#b45309' : '#f5c056',
      resBand1: isLight ? 'rgba(21, 128, 61, 0.10)' : 'rgba(74, 222, 128, 0.10)',
      resBand3: isLight ? 'rgba(185, 28, 28, 0.25)' : 'rgba(248, 113, 113, 0.30)',
      aodStrong: isCvd ? '#d55e00' : isLight ? '#c2410c' : '#fb923c',
      aodWeak: isCvd ? '#0072b2' : isLight ? '#0284c7' : '#38bdf8',
      satShade: isCvd ? 'rgba(213, 94, 0, 0.22)' : 'rgba(239, 68, 68, 0.22)',
      crosshair: isLight ? 'rgba(154, 101, 8, 0.45)' : 'rgba(220, 168, 67, 0.45)',
    };

    const drawCrosshairOverlay = (geom: CanvasGeometry, y0: number, y1: number) => {
      if (this.hoverVel !== null && this.hoverVel >= geom.vMin && this.hoverVel <= geom.vMax) {
        const hx = Math.round(this.velToX(this.hoverVel, geom)) + 0.5;
        displayCtx.save();
        displayCtx.strokeStyle = pal.crosshair;
        displayCtx.lineWidth = 1;
        displayCtx.setLineDash([3, 3]);
        displayCtx.beginPath();
        displayCtx.moveTo(hx, y0);
        displayCtx.lineTo(hx, y1);
        displayCtx.stroke();
        displayCtx.restore();
      }
    };

    if (!hoverOnly) {
      this.staticSceneVersion++;
    }
    const staticKey = `${this.staticSceneVersion}|${w}x${h}@${dpr}|${isLight ? 1 : 0}|${isCvd ? 1 : 0}`;
    if (
      hoverOnly &&
      this.spectrum &&
      this.canvasGeom &&
      this.staticLayer &&
      this.staticLayer.key === staticKey
    ) {
      displayCtx.clearRect(0, 0, w, h);
      displayCtx.drawImage(this.staticLayer.canvas, 0, 0, w, h);
      drawCrosshairOverlay(this.canvasGeom, this.staticCrosshairY0, this.staticCrosshairY1);
      return;
    }

    const layer = ensureStaticLayer(this.staticLayer, w, h, dpr);
    this.staticLayer = layer;
    const ctx = layer ? layer.ctx : displayCtx;
    if (layer) {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }

    ctx.fillStyle = pal.bg;
    ctx.fillRect(0, 0, w, h);

    if (!this.spectrum) {
      drawMathText(ctx, 'Loading spectrum…', w * 0.5, h * 0.5, {
        align: 'center',
        baseline: 'middle',
        color: pal.muted,
        size: 13,
        family: UI_SANS,
      });
      if (layer) {
        layer.key = '';
        displayCtx.clearRect(0, 0, w, h);
        displayCtx.drawImage(layer.canvas, 0, 0, w, h);
      }
      return;
    }

    const padL = 56;
    const padR = 16;
    const padT = 14;
    const padB = 34;
    const plotX = padL;
    const plotW = Math.max(120, w - padL - padR);
    const availH = Math.max(200, h - padT - padB);

    const hasDual = Boolean(this.jointDoublet && this.spectrum.doublet_partner);
    const gap = 8;
    const fluxTotalH = Math.round(availH * 0.50);
    const resH = Math.round(availH * 0.20);
    const aodH = Math.max(60, availH - fluxTotalH - resH - gap * 2);

    const fluxTopY = padT;
    const fluxPanels = hasDual
      ? [
          { y: fluxTopY, h: Math.floor((fluxTotalH - 5) / 2) },
          {
            y: fluxTopY + Math.floor((fluxTotalH - 5) / 2) + 5,
            h: fluxTotalH - Math.floor((fluxTotalH - 5) / 2) - 5,
          },
        ]
      : [{ y: fluxTopY, h: fluxTotalH }];

    const resY = fluxTopY + fluxTotalH + gap;
    const aodY = resY + resH + gap;

    const vArr = this.spectrum.vel_kms;
    const rawVMin = finiteOr(vArr[0], -240);
    const rawVMax = finiteOr(vArr[vArr.length - 1], 240);
    const vMin = rawVMax > rawVMin ? rawVMin : -240;
    const vMax = rawVMax > rawVMin ? rawVMax : 240;

    const geom: CanvasGeometry = {
      w,
      h,
      plotX,
      plotW,
      fluxTopY,
      fluxTotalH,
      fluxPanels,
      resY,
      resH,
      aodY,
      aodH,
      vMin,
      vMax,
    };
    this.canvasGeom = geom;

    const compColors = getCompColors();

    // Compute X ticks (nice velocity steps)
    const vSpan = vMax - vMin;
    const baseStep = vSpan > 400 ? 100 : vSpan > 220 ? 50 : 25;
    const vStep = Math.max(baseStep, Math.ceil(vSpan / 40));
    const xTicks: number[] = [];
    const firstTick = Math.ceil(vMin / vStep) * vStep;
    for (let vt = firstTick; vt <= vMax + 1e-6 && xTicks.length < 50; vt += vStep) {
      xTicks.push(vt);
    }

    const drawGridAndBox = (py: number, ph: number) => {
      ctx.fillStyle = pal.panelBg;
      ctx.fillRect(plotX, py, plotW, ph);
      ctx.strokeStyle = pal.grid;
      ctx.lineWidth = 1;
      for (const vt of xTicks) {
        const tx = Math.round(this.velToX(vt, geom)) + 0.5;
        ctx.beginPath();
        ctx.moveTo(tx, py);
        ctx.lineTo(tx, py + ph);
        ctx.stroke();
      }
      ctx.strokeStyle = pal.border;
      ctx.strokeRect(plotX + 0.5, py + 0.5, plotW - 1, ph - 1);
    };

    // ==================== ROW 1: Normalized Flux & Joint Voigt Model ====================
    const trList: Array<{
      label: string;
      vel: number[];
      flux: number[];
      err: number[];
      model: number[];
      perComp: number[][];
    }> = [];

    if (this.fitResult && this.fitResult.transitions.length > 0) {
      for (let ti = 0; ti < (hasDual ? Math.min(2, this.fitResult.transitions.length) : 1); ti++) {
        const tr = this.fitResult.transitions[ti];
        trList.push({
          label: tr.label,
          vel: tr.vel_kms,
          flux: tr.flux_obs,
          err: tr.flux_err,
          model: tr.model_flux,
          perComp: tr.component_fluxes,
        });
      }
    } else {
      const prev1 = previewModelFlux(
        this.spectrum.vel_kms,
        this.spectrum.lambda_rest_a,
        this.spectrum.f_osc,
        this.components,
        this.resolvingPower,
      );
      trList.push({
        label: this.spectrum.label,
        vel: this.spectrum.vel_kms,
        flux: this.spectrum.flux_norm,
        err: this.spectrum.flux_err,
        model: prev1.total,
        perComp: prev1.perComp,
      });
      if (hasDual && this.spectrum.doublet_partner) {
        const p = this.spectrum.doublet_partner;
        const prev2 = previewModelFlux(
          p.vel_kms,
          p.lambda_rest_a,
          p.f_osc,
          this.components,
          this.resolvingPower,
        );
        trList.push({
          label: p.label,
          vel: p.vel_kms,
          flux: p.flux_norm,
          err: p.flux_err,
          model: prev2.total,
          perComp: prev2.perComp,
        });
      }
    }

    const fMin = -0.06;
    const fMax = 1.18;
    for (let pi = 0; pi < fluxPanels.length; pi++) {
      const panel = fluxPanels[pi];
      const tr = trList[pi];
      if (!tr) continue;
      drawGridAndBox(panel.y, panel.h);

      const fToY = (f: number) => {
        const safe = finiteOr(f, 1.0);
        return panel.y + panel.h - ((Math.max(fMin, Math.min(fMax, safe)) - fMin) / (fMax - fMin)) * panel.h;
      };

      // Continuum = 1.0 and zero = 0.0 guides
      ctx.save();
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = pal.border;
      ctx.lineWidth = 1;
      for (const yRef of [0.0, 1.0]) {
        const yy = Math.round(fToY(yRef)) + 0.5;
        ctx.beginPath();
        ctx.moveTo(plotX, yy);
        ctx.lineTo(plotX + plotW, yy);
        ctx.stroke();
      }
      ctx.restore();

      // Y-axis ticks (0.0, 0.5, 1.0)
      for (const yTick of [0.0, 0.5, 1.0]) {
        const yy = fToY(yTick);
        drawMathText(ctx, yTick.toFixed(1), plotX - 6, yy, {
          align: 'right',
          baseline: 'middle',
          color: pal.muted,
          size: 10,
          family: UI_SANS,
        });
      }

      // Clip to plot box
      ctx.save();
      ctx.beginPath();
      ctx.rect(plotX + 1, panel.y + 1, plotW - 2, panel.h - 2);
      ctx.clip();

      // 1-sigma error envelope around observed flux
      if (tr.vel.length >= 2) {
        ctx.fillStyle = pal.errFill;
        ctx.beginPath();
        for (let i = 0; i < tr.vel.length; i++) {
          const x = this.velToX(tr.vel[i], geom);
          const y = fToY(tr.flux[i] + tr.err[i]);
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        for (let i = tr.vel.length - 1; i >= 0; i--) {
          const x = this.velToX(tr.vel[i], geom);
          const y = fToY(tr.flux[i] - tr.err[i]);
          ctx.lineTo(x, y);
        }
        ctx.closePath();
        ctx.fill();

        // Observed step-histogram flux
        ctx.strokeStyle = pal.obsStroke;
        ctx.lineWidth = 1.15;
        ctx.beginPath();
        for (let i = 0; i < tr.vel.length; i++) {
          const x = this.velToX(tr.vel[i], geom);
          const y = fToY(tr.flux[i]);
          if (i === 0) {
            ctx.moveTo(x, y);
          } else {
            const xMid = 0.5 * (this.velToX(tr.vel[i - 1], geom) + x);
            ctx.lineTo(xMid, fToY(tr.flux[i - 1]));
            ctx.lineTo(xMid, y);
            ctx.lineTo(x, y);
          }
        }
        ctx.stroke();

        // Individual color-coded dashed Voigt components
        ctx.save();
        ctx.setLineDash([4, 3]);
        ctx.lineWidth = 1.25;
        for (let ci = 0; ci < tr.perComp.length; ci++) {
          const cf = tr.perComp[ci];
          ctx.strokeStyle = compColors[ci % compColors.length];
          ctx.beginPath();
          for (let i = 0; i < tr.vel.length; i++) {
            const x = this.velToX(tr.vel[i], geom);
            const y = fToY(cf[i]);
            if (i === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
          }
          ctx.stroke();
        }
        ctx.restore();

        // Total LM Voigt model curve (gold)
        ctx.strokeStyle = pal.modelStroke;
        ctx.lineWidth = 2.0;
        ctx.beginPath();
        for (let i = 0; i < tr.vel.length; i++) {
          const x = this.velToX(tr.vel[i], geom);
          const y = fToY(tr.model[i]);
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.stroke();
      }

      // Draggable component centroid tick lines + Ck badges
      for (let ci = 0; ci < this.components.length; ci++) {
        const cx = this.velToX(this.components[ci].v_center_kms, geom);
        const col = compColors[ci % compColors.length];
        ctx.save();
        ctx.strokeStyle = col;
        ctx.globalAlpha = 0.55;
        ctx.lineWidth = 1;
        ctx.setLineDash([2, 3]);
        ctx.beginPath();
        ctx.moveTo(cx, panel.y + 16);
        ctx.lineTo(cx, panel.y + panel.h);
        ctx.stroke();
        ctx.restore();

        if (pi === 0) {
          ctx.fillStyle = col;
          ctx.beginPath();
          if (typeof ctx.roundRect === 'function') {
            ctx.roundRect(cx - 11, panel.y + 3, 22, 14, 3);
          } else {
            ctx.rect(cx - 11, panel.y + 3, 22, 14);
          }
          ctx.fill();
          drawMathText(ctx, `C${ci + 1}`, cx, panel.y + 10, {
            align: 'center',
            baseline: 'middle',
            color: badgeForegroundForHex(col),
            size: 9.5,
            weight: 700,
            family: UI_SANS,
          });
        }
      }

      // In-panel transition label
      drawMathText(ctx, `${tr.label} Å`, plotX + 8, panel.y + panel.h - 10, {
        align: 'left',
        baseline: 'middle',
        color: pal.text,
        size: 10.5,
        weight: 600,
        family: UI_SANS,
      });

      ctx.restore();
    }

    // Y-axis title for Row 1
    ctx.save();
    ctx.translate(14, fluxTopY + fluxTotalH * 0.5);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'Norm. Flux', 0, 0, {
      align: 'center',
      baseline: 'middle',
      color: pal.muted,
      size: 10.5,
      family: UI_SANS,
    });
    ctx.restore();

    // ==================== ROW 2: Normalized Residuals (F - M) / sigma ====================
    drawGridAndBox(resY, resH);
    const rLim = 4.2;
    const rToY = (r: number) => {
      const safe = finiteOr(r, 0);
      return resY + resH * 0.5 - (Math.max(-rLim, Math.min(rLim, safe)) / rLim) * (resH * 0.45);
    };

    ctx.save();
    ctx.beginPath();
    ctx.rect(plotX + 1, resY + 1, plotW - 2, resH - 2);
    ctx.clip();

    // +-1 sigma shaded band
    ctx.fillStyle = pal.resBand1;
    ctx.fillRect(plotX, rToY(1.0), plotW, rToY(-1.0) - rToY(1.0));

    // Zero & +-3 sigma lines
    ctx.strokeStyle = pal.border;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(plotX, Math.round(rToY(0)) + 0.5);
    ctx.lineTo(plotX + plotW, Math.round(rToY(0)) + 0.5);
    ctx.stroke();

    ctx.save();
    ctx.setLineDash([3, 3]);
    ctx.strokeStyle = pal.resBand3;
    for (const s3 of [-3, 3]) {
      const yy = Math.round(rToY(s3)) + 0.5;
      ctx.beginPath();
      ctx.moveTo(plotX, yy);
      ctx.lineTo(plotX + plotW, yy);
      ctx.stroke();
    }
    ctx.restore();

    // Plot residuals (from LM fit or live preview)
    const primaryTr = trList[0];
    if (primaryTr && primaryTr.vel.length >= 2) {
      const resArr =
        this.fitResult?.transitions[0]?.residuals_sigma ??
        primaryTr.flux.map((f, i) => (f - primaryTr.model[i]) / Math.max(0.005, primaryTr.err[i]));
      ctx.strokeStyle = pal.obsStroke;
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      for (let i = 0; i < primaryTr.vel.length; i++) {
        const x = this.velToX(primaryTr.vel[i], geom);
        const y = rToY(resArr[i]);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();

      // Highlight |r| > 3 sigma outliers
      for (let i = 0; i < primaryTr.vel.length; i++) {
        if (Math.abs(resArr[i]) > 3.0) {
          ctx.fillStyle = '#ef4444';
          ctx.beginPath();
          ctx.arc(this.velToX(primaryTr.vel[i], geom), rToY(resArr[i]), 2.2, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
    if (hasDual && this.fitResult?.transitions[1]) {
      const weakTr = this.fitResult.transitions[1];
      ctx.strokeStyle = pal.aodWeak;
      ctx.globalAlpha = 0.65;
      ctx.lineWidth = 1.0;
      ctx.beginPath();
      for (let i = 0; i < weakTr.vel_kms.length; i++) {
        const x = this.velToX(weakTr.vel_kms[i], geom);
        const y = rToY(weakTr.residuals_sigma[i]);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
      ctx.globalAlpha = 1.0;
    }

    drawMathText(ctx, '(F − M)/σ', plotX + 8, resY + 11, {
      align: 'left',
      baseline: 'middle',
      color: pal.muted,
      size: 10,
      family: UI_SANS,
    });
    ctx.restore();

    for (const rt of [-3, 0, 3]) {
      drawMathText(ctx, rt > 0 ? `+${rt}` : String(rt), plotX - 6, rToY(rt), {
        align: 'right',
        baseline: 'middle',
        color: pal.muted,
        size: 9.5,
        family: UI_SANS,
      });
    }

    // ==================== ROW 3: Savage & Sembach (1991) AOD N_a(v) ====================
    drawGridAndBox(aodY, aodH);

    let naMax = 1e11;
    if (this.aodResult) {
      for (const v of this.aodResult.strong.na_v) {
        if (Number.isFinite(v) && v > naMax) naMax = v;
      }
      if (this.aodResult.weak) {
        for (const v of this.aodResult.weak.na_v) {
          if (Number.isFinite(v) && v > naMax) naMax = v;
        }
      }
    }
    naMax = Number.isFinite(naMax) && naMax > 0 ? naMax * 1.18 : 1.18e11;
    const naMin = -0.12 * naMax;
    const naScalePow = Math.floor(Math.log10(Math.max(1e9, naMax)));
    const naDiv = Math.pow(10, naScalePow);
    const naToY = (val: number) => {
      const safe = finiteOr(val, 0);
      return aodY + aodH - ((Math.max(naMin, Math.min(naMax, safe)) - naMin) / (naMax - naMin)) * aodH;
    };

    ctx.save();
    ctx.beginPath();
    ctx.rect(plotX + 1, aodY + 1, plotW - 2, aodH - 2);
    ctx.clip();

    // Zero baseline
    ctx.strokeStyle = pal.border;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(plotX, Math.round(naToY(0)) + 0.5);
    ctx.lineTo(plotX + plotW, Math.round(naToY(0)) + 0.5);
    ctx.stroke();

    if (this.aodResult) {
      const s = this.aodResult.strong;
      const wk = this.aodResult.weak;

      // Shaded saturation mismatch region where N_a,weak > N_a,strong
      if (wk && s.vel_kms.length === wk.vel_kms.length) {
        ctx.fillStyle = pal.satShade;
        for (let i = 0; i < s.vel_kms.length - 1; i++) {
          if (wk.na_v[i] > s.na_v[i] && wk.na_v[i] > 0.08 * naMax) {
            const x0 = this.velToX(s.vel_kms[i], geom);
            const x1 = this.velToX(s.vel_kms[i + 1], geom);
            ctx.beginPath();
            ctx.moveTo(x0, naToY(s.na_v[i]));
            ctx.lineTo(x1, naToY(s.na_v[i + 1]));
            ctx.lineTo(x1, naToY(wk.na_v[i + 1]));
            ctx.lineTo(x0, naToY(wk.na_v[i]));
            ctx.closePath();
            ctx.fill();
          }
        }
      }

      // Strong transition N_a(v)
      ctx.strokeStyle = pal.aodStrong;
      ctx.lineWidth = 1.75;
      ctx.beginPath();
      for (let i = 0; i < s.vel_kms.length; i++) {
        const x = this.velToX(s.vel_kms[i], geom);
        const y = naToY(s.na_v[i]);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();

      // Weak doublet transition N_a(v)
      if (wk) {
        ctx.strokeStyle = pal.aodWeak;
        ctx.lineWidth = 1.75;
        ctx.beginPath();
        for (let i = 0; i < wk.vel_kms.length; i++) {
          const x = this.velToX(wk.vel_kms[i], geom);
          const y = naToY(wk.na_v[i]);
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.stroke();
      }

      // Legend inside AOD panel
      const sLogN = Number.isFinite(s.log10_n_a) ? s.log10_n_a.toFixed(2) : '--';
      const sLogNErr = Number.isFinite(s.log10_n_a_err) ? s.log10_n_a_err.toFixed(2) : '--';
      drawMathText(
        ctx,
        `${s.label}: log N_a = ${sLogN} ± ${sLogNErr}`,
        plotX + 8,
        aodY + 12,
        {
          align: 'left',
          baseline: 'middle',
          color: pal.aodStrong,
          size: 10,
          weight: 600,
          family: UI_SANS,
        },
      );
      if (wk) {
        const wLogN = Number.isFinite(wk.log10_n_a) ? wk.log10_n_a.toFixed(2) : '--';
        const wLogNErr = Number.isFinite(wk.log10_n_a_err) ? wk.log10_n_a_err.toFixed(2) : '--';
        drawMathText(
          ctx,
          `${wk.label}: log N_a = ${wLogN} ± ${wLogNErr}`,
          plotX + 8,
          aodY + 25,
          {
            align: 'left',
            baseline: 'middle',
            color: pal.aodWeak,
            size: 10,
            weight: 600,
            family: UI_SANS,
          },
        );
      }
    }
    ctx.restore();

    // AOD Y-axis ticks & label
    for (const frac of [0, 0.5, 0.85]) {
      const val = frac * naMax;
      drawMathText(ctx, (val / naDiv).toFixed(1), plotX - 6, naToY(val), {
        align: 'right',
        baseline: 'middle',
        color: pal.muted,
        size: 9.5,
        family: UI_SANS,
      });
    }
    ctx.save();
    ctx.translate(14, aodY + aodH * 0.5);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, `N_a(v) [10^{${naScalePow}}]`, 0, 0, {
      align: 'center',
      baseline: 'middle',
      color: pal.muted,
      size: 10,
      family: UI_SANS,
    });
    ctx.restore();

    // Shared X-axis tick labels & axis title at bottom of Row 3
    for (const vt of xTicks) {
      const tx = this.velToX(vt, geom);
      drawMathText(ctx, `${vt >= 0 && vt !== 0 ? '+' : ''}${vt}`, tx, aodY + aodH + 11, {
        align: 'center',
        baseline: 'middle',
        color: pal.muted,
        size: 10,
        family: UI_SANS,
      });
    }
    drawMathText(ctx, 'Velocity v [km/s]', plotX + plotW * 0.5, h - 10, {
      align: 'center',
      baseline: 'middle',
      color: pal.text,
      size: 11,
      weight: 600,
      family: UI_SANS,
    });

    if (layer) {
      layer.key = staticKey;
      this.staticCrosshairY0 = fluxTopY;
      this.staticCrosshairY1 = aodY + aodH;
      displayCtx.clearRect(0, 0, w, h);
      displayCtx.drawImage(layer.canvas, 0, 0, w, h);
    }

    // Synchronized vertical hover crosshair spanning all 3 stacked panels
    drawCrosshairOverlay(geom, fluxTopY, aodY + aodH);
  }

  destroy(): void {
    this.destroyed = true;
    this.close({ silent: true });
    if (Array.isArray(this.cleanupFns)) {
      while (this.cleanupFns.length > 0) {
        const fn = this.cleanupFns.pop();
        try {
          fn?.();
        } catch {
          // Ignore cleanup errors during destroy
        }
      }
    }
    if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      window.removeEventListener('pointerup', this.onWindowPointerUp);
      window.removeEventListener('pointercancel', this.onWindowPointerCancel);
      window.removeEventListener('blur', this.onWindowPointerCancel);
      window.removeEventListener('keydown', this.onWindowKeyDown);
    }
    this.focusTrap?.destroy();
    this.ro?.disconnect();
    this.ro = null;
    this.unsubStore?.();
    this.unsubStore = null;
    this.staticLayer = null;
    this.pendingMacroParams = null;
    this.el?.remove?.();
  }
}
