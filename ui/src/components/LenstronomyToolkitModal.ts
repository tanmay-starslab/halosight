import '../styles/lenstronomy-toolkit-modal.css';
import { API_BASE } from '../api/client';
import { store } from '../state/store';
import { isValidImageDataDimensions } from '../utils/canvasHiDpi';
import { escapeHtml } from '../utils/mathFormat';
import { uisfx } from '../utils/uisfx';
import { iconSvg } from './IconSprite';

import { downloadTextFile } from '../lib/exportUtils';
import { UI_SANS } from '../utils/typography';
import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { consumeEscapeEvent } from '../lib/modalOverlayGuard';
import { LabView } from './LabView';
import { renderSkeletonCardStack, renderSkeletonLines } from '../lib/skeletonMarkup';
export type LenstronomyPresetId =
  | 'rxj1131_quad'
  | 'he0435_cross'
  | 'slacs_einstein_ring'
  | 'wfi2033_subhalo'
  | 'b1608_double';

export type LenstronomyTabId = 'image' | 'maps' | 'cosmography' | 'export' | 'lab';

interface LensingCosmologySummary {
  z_lens: number;
  z_source: number;
  h0_kms_mpc: number;
  omega_m: number;
  d_l_mpc: number;
  d_s_mpc: number;
  d_ls_mpc: number;
  d_dt_mpc: number;
  sigma_crit_msun_kpc2: number;
  r_einstein_kpc: number;
  m_einstein_msun: number;
  sigma_v_kms: number;
  subhalo_rs_arcsec: number;
  subhalo_kappa_s: number;
}

interface LensedImageSolution {
  label: string;
  x_arcsec: number;
  y_arcsec: number;
  radius_arcsec: number;
  kappa: number;
  gamma: number;
  magnification: number;
  abs_magnification: number;
  flux_ratio_vs_first: number;
  parity: string;
  fermat_potential_arcsec2: number;
  delta_fermat_arcsec2: number;
  time_delay_days: number;
  residual_arcsec: number;
}

interface CurvePoint2D {
  x: number;
  y: number;
}

interface H0DelayPoint {
  h0_kms_mpc: number;
  d_dt_mpc: number;
  max_delay_days: number;
  second_delay_days: number;
}

interface LenstronomySummary {
  image_configuration: string;
  num_images: number;
  total_magnification: number;
  max_time_delay_days: number;
  max_fermat_diff_arcsec2: number;
  e1_ellipticity: number;
  e2_ellipticity: number;
  gamma1_ext: number;
  gamma2_ext: number;
  peak_convergence: number;
  source_flux_magnification: number;
}

export interface ObservedLensImage {
  label: string;
  x_arcsec: number;
  y_arcsec: number;
  flux_ratio?: number;
  time_delay_days?: number;
}

export interface ObservedLensCutout {
  name?: string | null;
  grid_size: number;
  fov_half_arcsec?: number | null;
  pixels: number[];
}

export interface ObservedLensComparison {
  n_observed_images: number;
  matched_images: number;
  astrometric_rms_arcsec: number | null;
  time_delay_rms_days: number | null;
  cutout_rms_residual: number | null;
  cutout_chi2_reduced: number | null;
  source_name: string | null;
}

export interface LenstronomyResponse {
  preset_id: string | null;
  preset_label: string;
  engine_mode?: string;
  engine_used?: string;
  engine_label?: string;
  upstream_version?: string | null;
  fallback_reason?: string | null;
  grid_size: number;
  fov_half_arcsec: number;
  pixel_scale_arcsec: number;
  cosmology: LensingCosmologySummary;
  summary: LenstronomySummary;
  images: LensedImageSolution[];
  tangential_critical: CurvePoint2D[];
  radial_critical: CurvePoint2D[];
  tangential_caustic: CurvePoint2D[];
  radial_caustic: CurvePoint2D[];
  h0_delay_curve: H0DelayPoint[];
  lensed_image: number[];
  convergence_map: number[];
  magnification_map: number[];
  fermat_potential_map: number[];
  deflection_mag_map: number[];
  observed_comparison?: ObservedLensComparison | null;
  run_lenstronomy_py: string;
  bibtex: string;
}

interface LenstronomyEngineStatus {
  toolkit: string;
  native_engine: string;
  native_available: boolean;
  external_engine: string;
  external_available: boolean;
  python_available: boolean;
  external_version: string | null;
  export_format: string;
  mode: string;
  message: string;
}

export interface LenstronomyToolkitModalOptions {
  onNotify?: (message: string, sub?: string) => void;
  onClose?: () => void;
}

export interface LenstronomyOpenOptions {
  presetId?: string | null;
}

export interface LenstronomyParams {
  preset: LenstronomyPresetId | null;
  zLens: number;
  zSource: number;
  h0KmsMpc: number;
  omegaM: number;
  thetaE: number;
  axisRatioQ: number;
  lensPaDeg: number;
  gammaExt: number;
  gammaExtPaDeg: number;
  subhaloEnabled: boolean;
  subhaloLog10M200: number;
  subhaloC200: number;
  subhaloX: number;
  subhaloY: number;
  sourceX: number;
  sourceY: number;
  sourceReff: number;
  sourceSersicN: number;
  sourceAxisRatio: number;
  sourcePaDeg: number;
  fovHalfArcsec: number;
}

export const LENSTRONOMY_PRESETS: Record<LenstronomyPresetId, LenstronomyParams> = {
  rxj1131_quad: {
    preset: 'rxj1131_quad',
    zLens: 0.295,
    zSource: 0.654,
    h0KmsMpc: 73.3,
    omegaM: 0.30,
    thetaE: 1.63,
    axisRatioQ: 0.78,
    lensPaDeg: -32,
    gammaExt: 0.089,
    gammaExtPaDeg: 24,
    subhaloEnabled: false,
    subhaloLog10M200: 9.2,
    subhaloC200: 18.0,
    subhaloX: 1.15,
    subhaloY: 0.75,
    sourceX: 0.14,
    sourceY: -0.06,
    sourceReff: 0.22,
    sourceSersicN: 1.5,
    sourceAxisRatio: 0.75,
    sourcePaDeg: 20.0,
    fovHalfArcsec: 3.6,
  },
  he0435_cross: {
    preset: 'he0435_cross',
    zLens: 0.454,
    zSource: 1.693,
    h0KmsMpc: 71.7,
    omegaM: 0.30,
    thetaE: 1.22,
    axisRatioQ: 0.85,
    lensPaDeg: -12,
    gammaExt: 0.045,
    gammaExtPaDeg: 38,
    subhaloEnabled: false,
    subhaloLog10M200: 8.8,
    subhaloC200: 20.0,
    subhaloX: -0.95,
    subhaloY: 0.65,
    sourceX: 0.03,
    sourceY: 0.02,
    sourceReff: 0.16,
    sourceSersicN: 2.0,
    sourceAxisRatio: 0.85,
    sourcePaDeg: 0.0,
    fovHalfArcsec: 2.8,
  },
  slacs_einstein_ring: {
    preset: 'slacs_einstein_ring',
    zLens: 0.222,
    zSource: 0.609,
    h0KmsMpc: 67.4,
    omegaM: 0.315,
    thetaE: 1.4,
    axisRatioQ: 0.92,
    lensPaDeg: 15,
    gammaExt: 0.025,
    gammaExtPaDeg: -40,
    subhaloEnabled: false,
    subhaloLog10M200: 9.0,
    subhaloC200: 16.0,
    subhaloX: 1.25,
    subhaloY: 0.4,
    sourceX: 0.015,
    sourceY: 0.01,
    sourceReff: 0.28,
    sourceSersicN: 1.2,
    sourceAxisRatio: 0.80,
    sourcePaDeg: 35.0,
    fovHalfArcsec: 3.2,
  },
  wfi2033_subhalo: {
    preset: 'wfi2033_subhalo',
    zLens: 0.658,
    zSource: 1.662,
    h0KmsMpc: 71.6,
    omegaM: 0.30,
    thetaE: 1.12,
    axisRatioQ: 0.8,
    lensPaDeg: 28,
    gammaExt: 0.105,
    gammaExtPaDeg: -18,
    subhaloEnabled: true,
    subhaloLog10M200: 9.7,
    subhaloC200: 18.0,
    subhaloX: 0.95,
    subhaloY: 0.45,
    sourceX: 0.09,
    sourceY: 0.04,
    sourceReff: 0.18,
    sourceSersicN: 1.8,
    sourceAxisRatio: 0.78,
    sourcePaDeg: -15.0,
    fovHalfArcsec: 2.8,
  },
  b1608_double: {
    preset: 'b1608_double',
    zLens: 0.63,
    zSource: 1.394,
    h0KmsMpc: 71.0,
    omegaM: 0.30,
    thetaE: 1.05,
    axisRatioQ: 0.74,
    lensPaDeg: 50,
    gammaExt: 0.06,
    gammaExtPaDeg: -25,
    subhaloEnabled: false,
    subhaloLog10M200: 9.0,
    subhaloC200: 18.0,
    subhaloX: -0.8,
    subhaloY: -0.6,
    sourceX: 0.36,
    sourceY: 0.18,
    sourceReff: 0.2,
    sourceSersicN: 1.5,
    sourceAxisRatio: 0.70,
    sourcePaDeg: 10.0,
    fovHalfArcsec: 2.8,
  },
};

export function buildLenstronomyRunPayload(
  params: LenstronomyParams,
  gridSize = 64,
  extras?: {
    observedImages?: ObservedLensImage[] | null;
    observedCutout?: ObservedLensCutout | null;
  },
) {
  return {
    preset: params.preset,
    z_lens: params.zLens,
    z_source: params.zSource,
    h0_kms_mpc: params.h0KmsMpc,
    omega_m: params.omegaM,
    theta_e_arcsec: params.thetaE,
    axis_ratio_q: params.axisRatioQ,
    lens_pa_deg: params.lensPaDeg,
    gamma_ext: params.gammaExt,
    gamma_ext_pa_deg: params.gammaExtPaDeg,
    subhalo_enabled: params.subhaloEnabled,
    subhalo_log10_m200: params.subhaloLog10M200,
    subhalo_c200: params.subhaloC200,
    subhalo_x_arcsec: params.subhaloX,
    subhalo_y_arcsec: params.subhaloY,
    source_x_arcsec: params.sourceX,
    source_y_arcsec: params.sourceY,
    source_r_eff_arcsec: params.sourceReff,
    source_sersic_n: params.sourceSersicN,
    source_axis_ratio: params.sourceAxisRatio,
    source_pa_deg: params.sourcePaDeg,
    fov_half_arcsec: params.fovHalfArcsec,
    grid_size: gridSize,
    ...(extras?.observedImages?.length ? { observed_images: extras.observedImages } : {}),
    ...(extras?.observedCutout ? { observed_cutout: extras.observedCutout } : {}),
  };
}

export function parseObservedLensTableText(text: string, filename = 'observed.csv'): ObservedLensImage[] {
  const trimmed = text.trim();
  if (!trimmed) {
    throw new Error(`Uploaded file '${filename}' is empty.`);
  }
  if (filename.toLowerCase().endsWith('.json') || trimmed.startsWith('{') || trimmed.startsWith('[')) {
    const parsed = JSON.parse(trimmed) as { images?: Record<string, unknown>[] } | Record<string, unknown>[];
    const rows = Array.isArray(parsed) ? parsed : Array.isArray(parsed.images) ? parsed.images : [];
    const out: ObservedLensImage[] = [];
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      const x = Number(r.x_arcsec ?? r.x ?? r.ra);
      const y = Number(r.y_arcsec ?? r.y ?? r.dec);
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      const item: ObservedLensImage = {
        label: typeof r.label === 'string' && r.label.trim() ? r.label.trim() : String.fromCharCode(65 + (out.length % 26)),
        x_arcsec: x,
        y_arcsec: y,
      };
      if (r.flux_ratio !== undefined && Number.isFinite(Number(r.flux_ratio))) {
        item.flux_ratio = Number(r.flux_ratio);
      }
      if (r.time_delay_days !== undefined && Number.isFinite(Number(r.time_delay_days))) {
        item.time_delay_days = Number(r.time_delay_days);
      }
      out.push(item);
    }
    if (out.length === 0) throw new Error('No valid observed image positions found in JSON.');
    return out;
  }

  const lines = trimmed.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.length > 0 && !l.startsWith('#'));
  const out: ObservedLensImage[] = [];
  for (let i = 0; i < lines.length; i++) {
    const cols = lines[i].includes(',') ? lines[i].split(',').map((c) => c.trim()) : lines[i].split(/\s+/);
    if (cols.length < 2) continue;
    let label = String.fromCharCode(65 + (out.length % 26));
    let x = Number(cols[0]);
    let y = Number(cols[1]);
    let rest = cols.slice(2);
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      if (cols.length >= 3) {
        const x1 = Number(cols[1]);
        const y1 = Number(cols[2]);
        if (Number.isFinite(x1) && Number.isFinite(y1)) {
          label = cols[0];
          x = x1;
          y = y1;
          rest = cols.slice(3);
        } else {
          continue;
        }
      } else {
        continue;
      }
    }
    const item: ObservedLensImage = { label, x_arcsec: x, y_arcsec: y };
    if (rest.length >= 1 && Number.isFinite(Number(rest[0]))) item.flux_ratio = Number(rest[0]);
    if (rest.length >= 2 && Number.isFinite(Number(rest[1]))) item.time_delay_days = Number(rest[1]);
    out.push(item);
  }
  if (out.length === 0) {
    throw new Error(`No valid (x_arcsec, y_arcsec) rows parsed from '${filename}'.`);
  }
  return out;
}

export function serializeLenstronomyCsv(data: LenstronomyResponse): string {
  const header = [
    `# lenstronomy Strong Lensing Export (${data.preset_label})`,
    `# engine_mode=${data.engine_mode ?? 'analytical_preview'}, engine_used=${data.engine_used ?? 'builtin_rust'}, z_l=${data.cosmology.z_lens}, z_s=${data.cosmology.z_source}, H0=${data.cosmology.h0_kms_mpc}`,
    'label,x_arcsec,y_arcsec,radius_arcsec,kappa,gamma,magnification,flux_ratio_vs_first,parity,delta_fermat_arcsec2,time_delay_days,residual_arcsec',
  ];
  const rows = data.images.map((im) =>
    [
      im.label,
      im.x_arcsec.toFixed(5),
      im.y_arcsec.toFixed(5),
      im.radius_arcsec.toFixed(5),
      im.kappa.toFixed(5),
      im.gamma.toFixed(5),
      im.magnification.toFixed(4),
      im.flux_ratio_vs_first.toFixed(4),
      im.parity,
      im.delta_fermat_arcsec2.toFixed(5),
      im.time_delay_days.toFixed(3),
      im.residual_arcsec.toExponential(2),
    ].join(','),
  );
  return [...header, ...rows].join('\n') + '\n';
}

export function serializeLenstronomyLatex(data: LenstronomyResponse): string {
  const rows = data.images
    .map(
      (im) =>
        `${im.label} & (${im.x_arcsec.toFixed(3)}, ${im.y_arcsec.toFixed(3)}) & ${im.kappa.toFixed(3)} & ${im.magnification.toFixed(2)} & ${im.parity} & ${im.time_delay_days.toFixed(2)} \\\\`,
    )
    .join('\n');
  return [
    '\\begin{deluxetable}{cccccc}',
    `\\tablecaption{Solved Multiple Images for ${data.preset_label} ($z_l=${data.cosmology.z_lens.toFixed(3)}$, $z_s=${data.cosmology.z_source.toFixed(3)}$, $H_0=${data.cosmology.h0_kms_mpc.toFixed(1)}$)}`,
    '\\tablehead{\\colhead{Image} & \\colhead{Position (arcsec)} & \\colhead{$\\kappa$} & \\colhead{$\\mu$} & \\colhead{Parity} & \\colhead{$\\Delta t$ (d)}}',
    '\\startdata',
    rows,
    '\\enddata',
    '\\end{deluxetable}',
    '',
  ].join('\n');
}

export function serializeLenstronomyJson(data: LenstronomyResponse): string {
  return JSON.stringify(
    {
      preset_id: data.preset_id,
      preset_label: data.preset_label,
      engine_mode: data.engine_mode ?? 'analytical_preview',
      engine_used: data.engine_used ?? 'builtin_rust',
      upstream_version: data.upstream_version ?? null,
      cosmology: data.cosmology,
      summary: data.summary,
      images: data.images,
      observed_comparison: data.observed_comparison ?? null,
    },
    null,
    2,
  );
}

export function normalizeLenstronomyPresetId(raw: string | null | undefined): LenstronomyPresetId | null {
  if (!raw) return null;
  const key = raw.trim().toLowerCase();
  if (key in LENSTRONOMY_PRESETS) return key as LenstronomyPresetId;
  if (key === 'rxj1131' || key === 'h0licow') return 'rxj1131_quad';
  if (key === 'he0435' || key === 'einstein_cross') return 'he0435_cross';
  if (key === 'slacs' || key === 'einstein_ring') return 'slacs_einstein_ring';
  if (key === 'wfi2033' || key === 'subhalo') return 'wfi2033_subhalo';
  if (key === 'b1608' || key === 'double') return 'b1608_double';
  return null;
}

export function fmtFinite(val: number, digits = 2, suffix = ''): string {
  if (!Number.isFinite(val)) return '--';
  return `${val.toFixed(digits)}${suffix}`;
}

export function fmtDelayDays(val: number): string {
  if (!Number.isFinite(val) || val < 0) return '--';
  if (val >= 100) return `${val.toFixed(1)} d`;
  return `${val.toFixed(2)} d`;
}

export function fmtMassSci(val: number): string {
  if (!Number.isFinite(val) || val <= 0) return '--';
  const exp = Math.floor(Math.log10(val));
  const mant = val / Math.pow(10, exp);
  return `${mant.toFixed(2)} × 10<sup>${exp}</sup> M<sub>☉</sub>`;
}


const TAB_ORDER: readonly LenstronomyTabId[] = ['image', 'maps', 'cosmography', 'export', 'lab'];

function infernoColor(t: number): [number, number, number] {
  const v = Math.max(0, Math.min(1, t));
  // Smooth perceptually uniform inferno-like ramp
  const r = Math.round(255 * Math.min(1, Math.pow(v, 0.55) * 1.15));
  const g = Math.round(255 * Math.max(0, Math.min(1, (v - 0.18) * 1.18)));
  const b = Math.round(255 * Math.max(0, Math.min(1, Math.sin(v * Math.PI * 0.92) * 0.65 + (v > 0.78 ? (v - 0.78) * 3.5 : 0))));
  return [r, g, b];
}

function viridisColor(t: number): [number, number, number] {
  const v = Math.max(0, Math.min(1, t));
  const r = Math.round(255 * Math.max(0, Math.min(1, 0.27 - 0.2 * v + 0.92 * v * v)));
  const g = Math.round(255 * Math.max(0, Math.min(1, 0.02 + 0.88 * v)));
  const b = Math.round(255 * Math.max(0, Math.min(1, 0.33 + 0.35 * Math.sin(v * Math.PI) - 0.2 * v)));
  return [r, g, b];
}

function divergingColor(signedNorm: number): [number, number, number] {
  const v = Math.max(-1, Math.min(1, signedNorm));
  if (v >= 0) {
    return [
      Math.round(30 + 215 * v),
      Math.round(36 + 125 * v * (1 - 0.35 * v)),
      Math.round(48 + 30 * (1 - v)),
    ];
  }
  const a = -v;
  return [
    Math.round(30 + 35 * (1 - a)),
    Math.round(36 + 150 * a),
    Math.round(48 + 195 * a),
  ];
}

export class LenstronomyToolkitModal {
  readonly el: HTMLElement;
  private focusTrap: ModalFocusTrap | null = null;
  private openFlag = false;
  private activeTab: LenstronomyTabId = 'image';
  private labView: LabView | null = null;
  private params: LenstronomyParams = { ...LENSTRONOMY_PRESETS.rxj1131_quad };
  private frameSetByUser = false;
  private data: LenstronomyResponse | null = null;
  private fetchTimer: number | null = null;
  private reqSeq = 0;
  private runAbort: AbortController | null = null;
  private statusAbort: AbortController | null = null;
  private previousFocus: HTMLElement | null = null;

  private showCritCurves = true;
  private showCaustics = true;
  private showImageLabels = true;
  private observedImages: ObservedLensImage[] | null = null;
  private observedCutout: ObservedLensCutout | null = null;

  private canvas!: HTMLCanvasElement;
  private statusEl!: HTMLElement;
  private engineEl!: HTMLElement;
  private kpiEl!: HTMLElement;
  private imagesBodyEl!: HTMLElement;
  private scriptEl!: HTMLPreElement;
  private bibtexEl!: HTMLPreElement;
  private presetSelectEl!: HTMLSelectElement;
  private tabButtons: HTMLButtonElement[] = [];
  private tabPanels = new Map<LenstronomyTabId, HTMLElement>();

  private readonly onKeyDownBound: (e: KeyboardEvent) => void;
  private readonly onResizeBound: () => void;
  private readonly opts: LenstronomyToolkitModalOptions;

  constructor(opts: LenstronomyToolkitModalOptions = {}) {
    this.opts = opts;
    this.el = document.createElement('div');
    this.el.className = 'modal-backdrop lenstronomy-backdrop';
    this.el.hidden = true;
    this.el.setAttribute('aria-hidden', 'true');

    this.onKeyDownBound = (e: KeyboardEvent) => this.handleKeyDown(e);
    this.onResizeBound = () => {
      if (this.openFlag && this.activeTab !== 'lab') this.renderActiveCanvas();
    };

    this.buildDom();
    this.bindEvents();
  }

  private buildDom(): void {
    if (typeof document !== 'undefined' && typeof document.getElementById === 'function' && document.head && !document.getElementById('cgs-lenstronomy-responsive-styles')) {
      const style = document.createElement('style');
      style.id = 'cgs-lenstronomy-responsive-styles';
      style.textContent = `
        .lenstronomy-close,
        .lenstronomy-btn,
        .lenstronomy-tablist [role="tab"] {
          min-height: 24px;
          min-width: 24px;
        }
        .lenstronomy-field select {
          min-height: 24px;
        }
        [data-theme="light"] .lenstronomy-modal {
          background: #ffffff;
          color: #0f172a;
          border-color: rgba(15, 23, 42, 0.16);
        }
        [data-theme="light"] .lenstronomy-kpi,
        [data-theme="light"] .lenstronomy-code {
          background: #f8fafc;
          color: #0f172a;
          border-color: rgba(15, 23, 42, 0.14);
        }
        [data-theme="light"] .lenstronomy-field select,
        [data-theme="light"] .lenstronomy-btn,
        [data-theme="light"] .lenstronomy-tablist [role="tab"] {
          background: #ffffff;
          color: #0f172a;
          border-color: rgba(15, 23, 42, 0.22);
        }
        @media (prefers-reduced-motion: reduce) {
          .lenstronomy-close,
          .lenstronomy-btn,
          .lenstronomy-tablist [role="tab"] {
            transition: none;
            animation: none;
          }
        }
        @media (max-width: 900px) {
          .lenstronomy-body { grid-template-columns: 1fr !important; overflow-y: auto; }
          .lenstronomy-controls { max-height: 320px; border-right: none !important; border-bottom: 1px solid var(--border-hairline, rgba(148, 163, 184, 0.2)); }
          .lenstronomy-kpi-strip { grid-template-columns: repeat(2, minmax(0, 1fr)) !important; }
        }
      `;
      document.head.appendChild(style);
    }
    this.el.innerHTML = `
      <div class="studio-modal lenstronomy-modal" role="dialog" aria-modal="true" aria-label="lenstronomy Strong Gravitational Lensing">
        <header class="lenstronomy-header">
          <div class="lenstronomy-title-block">
            <span class="lenstronomy-kicker">Strong Gravitational Lensing</span>
            <h2>lenstronomy Gravitational Lensing</h2>
          </div>
          <div class="lenstronomy-header-meta">
            <span class="lenstronomy-engine-pill" data-role="engine">Analytical Preview</span>
            <span class="lenstronomy-status" data-role="status" role="status" aria-live="polite">Ready</span>
            <button type="button" class="lenstronomy-close" data-cursor="pointer" data-action="close" aria-label="Close lenstronomy studio">
              ${iconSvg('close')}
            </button>
          </div>
        </header>

        <div class="lenstronomy-body">
          <aside class="lenstronomy-controls" aria-label="Lens and Source Parameters">
            <div class="lenstronomy-field">
              <label for="lens-preset">Benchmark Lens System</label>
              <select id="lens-preset" data-cursor="pointer" data-role="preset">
                <option value="rxj1131_quad">RXJ1131-1231 (H0LiCOW Quad)</option>
                <option value="he0435_cross">HE 0435-1223 (Einstein Cross)</option>
                <option value="slacs_einstein_ring">SLACS J0946+1006 (Einstein Ring)</option>
                <option value="wfi2033_subhalo">WFI 2033-4723 (NFW Subhalo Quad)</option>
                <option value="b1608_double">B1608+656 (Fold / Double)</option>
                <option value="custom">Custom Configuration</option>
              </select>
            </div>

            <div class="lenstronomy-slider-group">
              <div class="lenstronomy-slider">
                <div class="lenstronomy-slider-head">
                  <label for="lens-theta-e">Einstein Radius <em>&theta;</em><sub>E</sub> (&Prime;)</label>
                  <span data-val="thetaE">1.63&Prime;</span>
                </div>
                <input id="lens-theta-e" type="range" min="0.30" max="3.50" step="0.02" value="1.63" data-cursor="pointer" data-param="thetaE" />
              </div>

              <div class="lenstronomy-slider">
                <div class="lenstronomy-slider-head">
                  <label for="lens-q">Axis Ratio <em>q</em> = <em>b</em>/<em>a</em></label>
                  <span data-val="axisRatioQ">0.78</span>
                </div>
                <input id="lens-q" type="range" min="0.35" max="1.00" step="0.01" value="0.78" data-cursor="pointer" data-param="axisRatioQ" />
              </div>

              <div class="lenstronomy-slider">
                <div class="lenstronomy-slider-head">
                  <label for="lens-pa">Lens PA <em>&phi;</em><sub>L</sub> (&deg;)</label>
                  <span data-val="lensPaDeg">-32&deg;</span>
                </div>
                <input id="lens-pa" type="range" min="-90" max="90" step="2" value="-32" data-cursor="pointer" data-param="lensPaDeg" />
              </div>

              <div class="lenstronomy-slider">
                <div class="lenstronomy-slider-head">
                  <label for="lens-gamma">External Shear <em>&gamma;</em><sub>ext</sub></label>
                  <span data-val="gammaExt">0.089</span>
                </div>
                <input id="lens-gamma" type="range" min="0.000" max="0.250" step="0.005" value="0.089" data-cursor="pointer" data-param="gammaExt" />
              </div>

              <div class="lenstronomy-slider">
                <div class="lenstronomy-slider-head">
                  <label for="lens-bx">Source <em>&beta;</em><sub>x</sub> (&Prime;)</label>
                  <span data-val="sourceX">0.14&Prime;</span>
                </div>
                <input id="lens-bx" type="range" min="-0.80" max="0.80" step="0.01" value="0.14" data-cursor="pointer" data-param="sourceX" />
              </div>

              <div class="lenstronomy-slider">
                <div class="lenstronomy-slider-head">
                  <label for="lens-by">Source <em>&beta;</em><sub>y</sub> (&Prime;)</label>
                  <span data-val="sourceY">-0.06&Prime;</span>
                </div>
                <input id="lens-by" type="range" min="-0.80" max="0.80" step="0.01" value="-0.06" data-cursor="pointer" data-param="sourceY" />
              </div>

              <div class="lenstronomy-slider">
                <div class="lenstronomy-slider-head">
                  <label for="lens-reff">Source <em>R</em><sub>eff</sub> (&Prime;)</label>
                  <span data-val="sourceReff">0.22&Prime;</span>
                </div>
                <input id="lens-reff" type="range" min="0.06" max="0.60" step="0.02" value="0.22" data-cursor="pointer" data-param="sourceReff" />
              </div>

              <div class="lenstronomy-slider">
                <div class="lenstronomy-slider-head">
                  <label for="lens-h0">Hubble Constant <em>H</em><sub>0</sub></label>
                  <span data-val="h0KmsMpc">73.3</span>
                </div>
                <input id="lens-h0" type="range" min="55.0" max="85.0" step="0.5" value="73.3" data-cursor="pointer" data-param="h0KmsMpc" />
              </div>

              <div class="lenstronomy-slider">
                <div class="lenstronomy-slider-head">
                  <label for="lens-zl">Lens Redshift <em>z</em><sub>l</sub></label>
                  <span data-val="zLens">0.295</span>
                </div>
                <input id="lens-zl" type="range" min="0.08" max="1.20" step="0.01" value="0.295" data-cursor="pointer" data-param="zLens" />
              </div>

              <div class="lenstronomy-slider">
                <div class="lenstronomy-slider-head">
                  <label for="lens-zs">Source Redshift <em>z</em><sub>s</sub></label>
                  <span data-val="zSource">0.654</span>
                </div>
                <input id="lens-zs" type="range" min="0.30" max="3.50" step="0.02" value="0.654" data-cursor="pointer" data-param="zSource" />
              </div>
            </div>

            <div class="lenstronomy-subhalo-box">
              <label class="lenstronomy-check">
                <input type="checkbox" data-cursor="pointer" data-param-bool="subhaloEnabled" />
                NFW Dark-Matter Subhalo Perturber
              </label>
              <div data-subhalo-control>
                <div class="lenstronomy-slider">
                  <div class="lenstronomy-slider-head">
                    <label for="lens-sub-m">log<sub>10</sub>(<em>M</em><sub>200</sub> / M<sub>☉</sub>)</label>
                    <span data-val="subhaloLog10M200">9.20</span>
                  </div>
                  <input id="lens-sub-m" type="range" min="7.5" max="11.0" step="0.1" value="9.2" data-cursor="pointer" data-param="subhaloLog10M200" />
                </div>
                <div class="lenstronomy-slider">
                  <div class="lenstronomy-slider-head">
                    <label for="lens-sub-c">Subhalo <em>c</em><sub>200</sub></label>
                    <span data-val="subhaloC200">18.0</span>
                  </div>
                  <input id="lens-sub-c" type="range" min="4" max="40" step="1" value="18" data-cursor="pointer" data-param="subhaloC200" />
                </div>
                <div class="lenstronomy-slider">
                  <div class="lenstronomy-slider-head">
                    <label for="lens-sub-x">Subhalo <em>x</em> (&Prime;)</label>
                    <span data-val="subhaloX">1.15&Prime;</span>
                  </div>
                  <input id="lens-sub-x" type="range" min="-3.0" max="3.0" step="0.05" value="1.15" data-cursor="pointer" data-param="subhaloX" />
                </div>
                <div class="lenstronomy-slider">
                  <div class="lenstronomy-slider-head">
                    <label for="lens-sub-y">Subhalo <em>y</em> (&Prime;)</label>
                    <span data-val="subhaloY">0.75&Prime;</span>
                  </div>
                  <input id="lens-sub-y" type="range" min="-3.0" max="3.0" step="0.05" value="0.75" data-cursor="pointer" data-param="subhaloY" />
                </div>
              </div>
            </div>

            <details class="lenstronomy-advanced">
              <summary data-cursor="pointer">Advanced Shear, FOV &amp; Source</summary>
              <div class="lenstronomy-slider-group">
                <div class="lenstronomy-slider">
                  <div class="lenstronomy-slider-head">
                    <label for="lens-gamma-pa">Shear PA <em>&phi;</em><sub>ext</sub> (&deg;)</label>
                    <span data-val="gammaExtPaDeg">24&deg;</span>
                  </div>
                  <input id="lens-gamma-pa" type="range" min="-90" max="90" step="2" value="24" data-cursor="pointer" data-param="gammaExtPaDeg" />
                </div>
                <div class="lenstronomy-slider">
                  <div class="lenstronomy-slider-head">
                    <label for="lens-fov">FOV Half-Width (&Prime;)</label>
                    <span data-val="fovHalfArcsec">3.6&Prime;</span>
                  </div>
                  <input id="lens-fov" type="range" min="1.2" max="8.0" step="0.2" value="3.6" data-cursor="pointer" data-param="fovHalfArcsec" />
                </div>
                <div class="lenstronomy-slider">
                  <div class="lenstronomy-slider-head">
                    <label for="lens-om">Matter Density &Omega;<sub>m</sub></label>
                    <span data-val="omegaM">0.30</span>
                  </div>
                  <input id="lens-om" type="range" min="0.15" max="0.50" step="0.01" value="0.30" data-cursor="pointer" data-param="omegaM" />
                </div>
                <div class="lenstronomy-slider">
                  <div class="lenstronomy-slider-head">
                    <label for="lens-sersic-n">Source Sersic <em>n</em></label>
                    <span data-val="sourceSersicN">1.5</span>
                  </div>
                  <input id="lens-sersic-n" type="range" min="0.5" max="4.0" step="0.1" value="1.5" data-cursor="pointer" data-param="sourceSersicN" />
                </div>
                <div class="lenstronomy-slider">
                  <div class="lenstronomy-slider-head">
                    <label for="lens-src-q">Source Axis Ratio <em>q</em><sub>s</sub></label>
                    <span data-val="sourceAxisRatio">0.75</span>
                  </div>
                  <input id="lens-src-q" type="range" min="0.30" max="1.00" step="0.02" value="0.75" data-cursor="pointer" data-param="sourceAxisRatio" />
                </div>
                <div class="lenstronomy-slider">
                  <div class="lenstronomy-slider-head">
                    <label for="lens-src-pa">Source PA (&deg;)</label>
                    <span data-val="sourcePaDeg">20&deg;</span>
                  </div>
                  <input id="lens-src-pa" type="range" min="-90" max="90" step="5" value="20" data-cursor="pointer" data-param="sourcePaDeg" />
                </div>
              </div>
            </details>

            <div class="lenstronomy-field lenstronomy-upload-box">
              <label for="lens-obs-upload">Observed Data (.fits, .hdf5, .h5, .csv, .dat, .json)</label>
              <div style="display:flex;gap:6px;align-items:center;">
                <input id="lens-obs-upload" type="file" accept=".fits,.fit,.hdf5,.h5,.csv,.dat,.txt,.json" data-cursor="pointer" data-role="obs-upload" style="max-width:170px;" />
                <button type="button" class="lenstronomy-btn" data-cursor="pointer" data-action="clear-obs" hidden>Clear</button>
              </div>
              <small data-role="obs-summary" style="opacity:0.8;"></small>
            </div>

            <div class="lenstronomy-overlays" aria-label="Overlay Controls">
              <label><input type="checkbox" data-cursor="pointer" data-overlay="crit" checked /> Critical Curves</label>
              <label><input type="checkbox" data-cursor="pointer" data-overlay="caustic" checked /> Caustics</label>
              <label><input type="checkbox" data-cursor="pointer" data-overlay="labels" checked /> Image Markers</label>
            </div>
          </aside>

          <main class="lenstronomy-stage">
            <div class="lenstronomy-kpi-strip" data-role="kpi"></div>

            <div class="lenstronomy-tablist" role="tablist" aria-label="lenstronomy Diagnostic Views">
              <button type="button" role="tab" id="lens-tab-image" aria-selected="true" aria-controls="lens-panel-image" tabindex="0" data-cursor="pointer" data-tab="image">Lensed Image</button>
              <button type="button" role="tab" id="lens-tab-maps" aria-selected="false" aria-controls="lens-panel-maps" tabindex="-1" data-cursor="pointer" data-tab="maps">Convergence &amp; Magnification</button>
              <button type="button" role="tab" id="lens-tab-cosmography" aria-selected="false" aria-controls="lens-panel-cosmography" tabindex="-1" data-cursor="pointer" data-tab="cosmography">Fermat &amp; H0 Cosmography</button>
              <button type="button" role="tab" id="lens-tab-export" aria-selected="false" aria-controls="lens-panel-export" tabindex="-1" data-cursor="pointer" data-tab="export">Python &amp; BibTeX</button>
              <button type="button" role="tab" id="lens-tab-lab" aria-selected="false" aria-controls="lens-panel-lab" tabindex="-1" data-cursor="pointer" data-tab="lab" data-tooltip="Runs lenstronomy on your multiple-image astrometry or lens parameters">Your data</button>
            </div>

            <div class="lenstronomy-canvas-wrap" data-role="canvas-wrap">
              <canvas role="img" class="lenstronomy-canvas" data-cursor="crosshair" aria-label="Strong Gravitational Lensing Visualization"></canvas>
            </div>

            <section id="lens-panel-image" role="tabpanel" aria-labelledby="lens-tab-image" data-panel="image" class="lenstronomy-panel">
              <h3>Solved Multiple Images &amp; Fermat Time Delays</h3>
              <div class="lenstronomy-table-wrap">
                <table class="lenstronomy-table">
                  <thead>
                    <tr>
                      <th>Image</th>
                      <th>Position (&Prime;)</th>
                      <th>&kappa;</th>
                      <th>&mu;</th>
                      <th>Flux Ratio</th>
                      <th>Parity</th>
                      <th>&Delta;&tau; (&Prime;&sup2;)</th>
                      <th>&Delta;t (days)</th>
                    </tr>
                  </thead>
                  <tbody data-role="images-body"></tbody>
                </table>
              </div>
            </section>

            <section id="lens-panel-maps" role="tabpanel" aria-labelledby="lens-tab-maps" data-panel="maps" class="lenstronomy-panel" hidden>
              <p class="lenstronomy-caption">
                Left panel shows projected surface mass convergence &kappa;(x, y) with tangential critical contours. Right panel displays signed magnification &mu;(x, y) separating positive-parity minima from negative-parity saddle points.
              </p>
            </section>

            <section id="lens-panel-cosmography" role="tabpanel" aria-labelledby="lens-tab-cosmography" data-panel="cosmography" class="lenstronomy-panel" hidden>
              <p class="lenstronomy-caption">
                Left panel maps the excess Fermat potential &tau;(x, y) with stationary image points. Right panel plots the maximum arrival time delay &Delta;t versus Hubble constant H<sub>0</sub> against Planck 67.4 and SH0ES 73.3 benchmarks.
              </p>
            </section>

            <section id="lens-panel-export" role="tabpanel" aria-labelledby="lens-tab-export" data-panel="export" class="lenstronomy-panel" hidden>
              <div class="lenstronomy-export-bar">
                <button type="button" class="lenstronomy-btn" data-cursor="pointer" data-action="copy-py">Copy run_lenstronomy.py</button>
                <button type="button" class="lenstronomy-btn" data-cursor="pointer" data-action="download-py">Download run_lenstronomy.py</button>
                <button type="button" class="lenstronomy-btn" data-cursor="pointer" data-action="download-csv">Download CSV</button>
                <button type="button" class="lenstronomy-btn" data-cursor="pointer" data-action="download-json">Download JSON</button>
                <button type="button" class="lenstronomy-btn" data-cursor="pointer" data-action="download-tex">Download LaTeX</button>
                <button type="button" class="lenstronomy-btn" data-cursor="pointer" data-action="download-png">Download PNG</button>
                <button type="button" class="lenstronomy-btn" data-cursor="pointer" data-action="copy-bib">Copy BibTeX</button>
              </div>
              <pre class="lenstronomy-code" data-role="script"></pre>
              <pre class="lenstronomy-code lenstronomy-bib" data-role="bibtex"></pre>
            </section>

            <section id="lens-panel-lab" role="tabpanel" aria-labelledby="lens-tab-lab" data-panel="lab" class="lenstronomy-panel" hidden></section>
          </main>
        </div>
      </div>
    `;

    this.canvas = this.el.querySelector('canvas.lenstronomy-canvas') as HTMLCanvasElement;
    this.statusEl = this.el.querySelector('[data-role="status"]') as HTMLElement;
    this.engineEl = this.el.querySelector('[data-role="engine"]') as HTMLElement;
    this.kpiEl = this.el.querySelector('[data-role="kpi"]') as HTMLElement;
    this.imagesBodyEl = this.el.querySelector('[data-role="images-body"]') as HTMLElement;
    this.scriptEl = this.el.querySelector('[data-role="script"]') as HTMLPreElement;
    this.bibtexEl = this.el.querySelector('[data-role="bibtex"]') as HTMLPreElement;
    this.presetSelectEl = this.el.querySelector('[data-role="preset"]') as HTMLSelectElement;
    this.tabButtons = Array.from(this.el.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
    for (const id of TAB_ORDER) {
      const panel = this.el.querySelector<HTMLElement>(`[data-panel="${id}"]`);
      if (panel) this.tabPanels.set(id, panel);
    }
    this.renderColdSkeletons();
  }

  private renderColdSkeletons(): void {
    this.kpiEl.innerHTML = `<div style="grid-column: 1 / -1;">${renderSkeletonCardStack({
      label: 'Loading lenstronomy strong-lensing KPIs and cosmology summary',
      cards: [
        { titleWidth: 42, lineWidths: [78, 58], compact: true },
        { titleWidth: 38, lineWidths: [72, 54], compact: true },
      ],
    })}</div>`;
    this.imagesBodyEl.innerHTML = `<tr><td colspan="8">${renderSkeletonLines({
      label: 'Loading lenstronomy multiple-image positions and Fermat time delays',
      widths: [58, 86, 74, 64],
      includeTitle: true,
      compact: true,
    })}</td></tr>`;
    this.scriptEl.innerHTML = renderSkeletonLines({
      label: 'Loading lenstronomy Python reproduction script',
      widths: [54, 84, 72, 62],
      includeTitle: true,
      compact: true,
    });
    this.bibtexEl.innerHTML = renderSkeletonLines({
      label: 'Loading lenstronomy BibTeX citation',
      widths: [48, 78, 66],
      includeTitle: false,
      compact: true,
    });
  }

  private clearColdSkeletons(): void {
    this.kpiEl.innerHTML = '';
    this.imagesBodyEl.innerHTML = '<tr><td colspan="8">lenstronomy multiple-image table unavailable.</td></tr>';
    this.scriptEl.textContent = 'lenstronomy script unavailable.';
    this.bibtexEl.textContent = 'lenstronomy BibTeX unavailable.';
  }

  private bindEvents(): void {
    this.el.addEventListener('click', (e) => {
      if (e.target === this.el) {
        this.close();
      }
    });

    this.el.querySelector('[data-action="close"]')?.addEventListener('click', () => this.close());

    this.presetSelectEl.addEventListener('change', () => {
      const val = this.presetSelectEl.value;
      const presetId = normalizeLenstronomyPresetId(val);
      if (presetId) {
        this.params = { ...LENSTRONOMY_PRESETS[presetId] };
        this.frameSetByUser = false;
        this.syncControlsFromParams();
        this.scheduleSolve(0);
      } else {
        this.params.preset = null;
        this.scheduleSolve(0);
      }
    });

    this.el.querySelectorAll<HTMLInputElement>('input[data-param]').forEach((input) => {
      input.addEventListener('input', () => {
        const key = input.dataset.param as keyof LenstronomyParams;
        const num = Number(input.value);
        if (!Number.isFinite(num)) return;
        (this.params as unknown as Record<string, unknown>)[key] = num;
        if (key === 'fovHalfArcsec') this.frameSetByUser = true;
        // Keep zSource strictly > zLens and sync slider DOM so UI always matches solver payload
        if (key === 'zLens' && this.params.zSource <= this.params.zLens + 0.05) {
          this.params.zSource = Math.min(3.5, Number((this.params.zLens + 0.06).toFixed(3)));
          const zsInput = this.el.querySelector<HTMLInputElement>('input[data-param="zSource"]');
          if (zsInput) zsInput.value = String(this.params.zSource);
        } else if (key === 'zSource' && this.params.zSource <= this.params.zLens + 0.05) {
          this.params.zSource = Math.min(3.5, Number((this.params.zLens + 0.06).toFixed(3)));
          input.value = String(this.params.zSource);
        }
        // Clear preset to null on manual parameter edit
        this.params.preset = null;
        this.presetSelectEl.value = 'custom';
        this.syncReadouts();
        this.scheduleSolve(110);
      });
    });

    const obsUploadInput = this.el.querySelector<HTMLInputElement>('[data-role="obs-upload"]');
    const clearObsBtn = this.el.querySelector<HTMLButtonElement>('[data-action="clear-obs"]');
    const obsSummaryEl = this.el.querySelector<HTMLElement>('[data-role="obs-summary"]');

    obsUploadInput?.addEventListener('change', () => {
      const file = obsUploadInput.files?.[0];
      if (!file) return;
      const lower = file.name.toLowerCase();
      const isBinary = lower.endsWith('.fits') || lower.endsWith('.fit') || lower.endsWith('.hdf5') || lower.endsWith('.h5');
      if (isBinary) {
        void file
          .arrayBuffer()
          .then(async (buf) => {
            const bytes = new Uint8Array(buf);
            let bin = '';
            for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
            const res = await fetch(`${API_BASE}/api/toolkits/lenstronomy/upload`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                filename: file.name,
                content_base64: btoa(bin),
                grid_size: 64,
              }),
            });
            if (!res.ok) {
              throw new Error((await res.text()).slice(0, 160));
            }
            const parsed = (await res.json()) as {
              observed_cutout?: ObservedLensCutout | null;
              observed_images?: ObservedLensImage[];
            };
            this.observedCutout = parsed.observed_cutout ?? null;
            this.observedImages = parsed.observed_images?.length ? parsed.observed_images : null;
            if (this.observedCutout?.fov_half_arcsec && Number.isFinite(this.observedCutout.fov_half_arcsec)) {
              this.params.fovHalfArcsec = Math.max(1.2, Math.min(8.0, this.observedCutout.fov_half_arcsec));
              this.syncControlsFromParams();
            }
            if (clearObsBtn) clearObsBtn.hidden = false;
            if (obsSummaryEl) obsSummaryEl.textContent = `Loaded cutout: ${file.name}`;
            this.scheduleSolve(0);
          })
          .catch((err) => {
            this.opts.onNotify?.('Observed data upload failed', String(err).slice(0, 140));
          })
          .finally(() => {
            obsUploadInput.value = '';
          });
      } else {
        void file
          .text()
          .then((text) => {
            const imgs = parseObservedLensTableText(text, file.name);
            this.observedImages = imgs;
            this.observedCutout = null;
            if (clearObsBtn) clearObsBtn.hidden = false;
            if (obsSummaryEl) obsSummaryEl.textContent = `Loaded ${imgs.length} observed images (${file.name})`;
            this.scheduleSolve(0);
          })
          .catch((err) => {
            this.opts.onNotify?.('Observed table parse failed', String(err).slice(0, 140));
          })
          .finally(() => {
            obsUploadInput.value = '';
          });
      }
    });

    clearObsBtn?.addEventListener('click', () => {
      this.observedImages = null;
      this.observedCutout = null;
      if (clearObsBtn) clearObsBtn.hidden = true;
      if (obsSummaryEl) obsSummaryEl.textContent = '';
      this.scheduleSolve(0);
    });

    this.el.querySelectorAll<HTMLInputElement>('input[data-param-bool]').forEach((input) => {
      input.addEventListener('change', () => {
        const key = input.dataset.paramBool as keyof LenstronomyParams;
        (this.params as unknown as Record<string, unknown>)[key] = input.checked;
        this.params.preset = null;
        this.presetSelectEl.value = 'custom';
        this.syncSubhaloVisibility();
        this.scheduleSolve(0);
      });
    });

    this.el.querySelectorAll<HTMLInputElement>('input[data-overlay]').forEach((input) => {
      input.addEventListener('change', () => {
        const key = input.dataset.overlay;
        if (key === 'crit') this.showCritCurves = input.checked;
        if (key === 'caustic') this.showCaustics = input.checked;
        if (key === 'labels') this.showImageLabels = input.checked;
        this.renderActiveCanvas();
      });
    });

    for (const btn of this.tabButtons) {
      btn.addEventListener('click', () => {
        const tab = btn.dataset.tab as LenstronomyTabId | undefined;
        if (tab) this.selectTab(tab, false);
      });
      btn.addEventListener('keydown', (e) => this.handleTabKeyDown(e));
    }

    this.el.querySelector('[data-action="copy-py"]')?.addEventListener('click', () => {
      if (!this.data) return;
      const label = this.data.preset_label;
      const write = navigator.clipboard?.writeText(this.data.run_lenstronomy_py);
      if (write) {
        void write
          .then(() => {
            this.opts.onNotify?.('Copied run_lenstronomy.py', label);
          })
          .catch(() => {
            this.opts.onNotify?.('Clipboard permission denied', 'Copy manually from the Python script pane');
          });
      } else {
        this.opts.onNotify?.('Clipboard unavailable', 'Copy manually from the Python script pane');
      }
    });

    this.el.querySelector('[data-action="download-py"]')?.addEventListener('click', () => {
      if (!this.data) return;
      downloadTextFile(this.data.run_lenstronomy_py, 'run_lenstronomy.py');
      this.opts.onNotify?.('Downloaded run_lenstronomy.py', this.data.preset_label);
    });

    this.el.querySelector('[data-action="download-csv"]')?.addEventListener('click', () => {
      if (!this.data) return;
      downloadTextFile(serializeLenstronomyCsv(this.data), 'lenstronomy_images.csv', 'text/csv');
      this.opts.onNotify?.('Downloaded lenstronomy_images.csv', this.data.preset_label);
    });

    this.el.querySelector('[data-action="download-json"]')?.addEventListener('click', () => {
      if (!this.data) return;
      downloadTextFile(serializeLenstronomyJson(this.data), 'lenstronomy_result.json', 'application/json');
      this.opts.onNotify?.('Downloaded lenstronomy_result.json', this.data.preset_label);
    });

    this.el.querySelector('[data-action="download-tex"]')?.addEventListener('click', () => {
      if (!this.data) return;
      downloadTextFile(serializeLenstronomyLatex(this.data), 'lenstronomy_table.tex', 'text/plain');
      this.opts.onNotify?.('Downloaded lenstronomy_table.tex', this.data.preset_label);
    });

    this.el.querySelector('[data-action="download-png"]')?.addEventListener('click', () => {
      if (!this.data || !this.canvas) return;
      const url = this.canvas.toDataURL('image/png');
      const a = document.createElement('a');
      a.href = url;
      a.download = `lenstronomy_${this.activeTab}.png`;
      a.click();
      this.opts.onNotify?.('Downloaded PNG figure', this.data.preset_label);
    });

    this.el.querySelector('[data-action="copy-bib"]')?.addEventListener('click', () => {
      if (!this.data) return;
      const write = navigator.clipboard?.writeText(this.data.bibtex);
      if (write) {
        void write
          .then(() => {
            this.opts.onNotify?.('Copied lenstronomy BibTeX', 'Birrer & Amara (2018)');
          })
          .catch(() => {
            this.opts.onNotify?.('Clipboard permission denied', 'Copy manually from the BibTeX pane');
          });
      } else {
        this.opts.onNotify?.('Clipboard unavailable', 'Copy manually from the BibTeX pane');
      }
    });
  }

  private handleTabKeyDown(e: KeyboardEvent): void {
    const idx = TAB_ORDER.indexOf(this.activeTab);
    if (idx < 0) return;
    let nextIdx = idx;
    if (e.key === 'ArrowRight') {
      nextIdx = (idx + 1) % TAB_ORDER.length;
    } else if (e.key === 'ArrowLeft') {
      nextIdx = (idx - 1 + TAB_ORDER.length) % TAB_ORDER.length;
    } else if (e.key === 'Home') {
      nextIdx = 0;
    } else if (e.key === 'End') {
      nextIdx = TAB_ORDER.length - 1;
    } else {
      return;
    }
    e.preventDefault();
    this.selectTab(TAB_ORDER[nextIdx], true);
  }

  private ensureLabViewMounted(): void {
    const host = this.el.querySelector<HTMLElement>('#lens-panel-lab');
    if (!host) return;
    if (!this.labView) {
      this.labView = new LabView('lenstronomy', {
        onNotify: this.opts.onNotify,
        onOpenBuiltin: () => this.selectTab('image', false),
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

  private selectTab(tab: LenstronomyTabId, moveFocus: boolean): void {
    this.activeTab = tab;
    const isLab = tab === 'lab';
    this.el.querySelector('.lenstronomy-body')?.classList.toggle('lenstronomy-body-lab', isLab);
    const enginePill = this.el.querySelector<HTMLElement>('[data-role="engine"]');
    if (enginePill) enginePill.hidden = isLab;
    for (const btn of this.tabButtons) {
      const isSelected = btn.dataset.tab === tab;
      btn.setAttribute('aria-selected', isSelected ? 'true' : 'false');
      btn.tabIndex = isSelected ? 0 : -1;
      if (isSelected && moveFocus) {
        btn.focus();
      }
    }
    for (const [id, panel] of this.tabPanels.entries()) {
      panel.hidden = id !== tab;
    }
    const canvasWrap = this.el.querySelector<HTMLElement>('[data-role="canvas-wrap"]');
    if (canvasWrap) {
      canvasWrap.hidden = tab === 'export' || isLab;
    }
    if (isLab) {
      this.ensureLabViewMounted();
      return;
    }
    if (tab !== 'export') {
      this.renderActiveCanvas();
    }
  }

  private getFocusableElements(): HTMLElement[] {
    const dialog = this.el.querySelector<HTMLElement>('[role="dialog"]');
    if (!dialog) return [];
    const selector =
      'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
    return Array.from(dialog.querySelectorAll<HTMLElement>(selector)).filter(
      (el) => !el.hidden && el.offsetParent !== null,
    );
  }

  private handleKeyDown(e: KeyboardEvent): void {
    if (!this.openFlag) return;
    if (!e.defaultPrevented && e.key === 'Escape') {
      consumeEscapeEvent(e);
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      this.close();
      return;
    }
    if (e.key === 'Tab') {
      const focusables = this.getFocusableElements();
      if (focusables.length === 0) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement as HTMLElement | null;
      if (e.shiftKey) {
        if (!active || active === first || !this.el.contains(active)) {
          e.preventDefault();
          last.focus();
        }
      } else if (!active || active === last || !this.el.contains(active)) {
        e.preventDefault();
        first.focus();
      }
    }
  }

  private syncControlsFromParams(): void {
    this.presetSelectEl.value = this.params.preset ?? 'custom';
    this.el.querySelectorAll<HTMLInputElement>('input[data-param]').forEach((input) => {
      const key = input.dataset.param as keyof LenstronomyParams;
      const val = this.params[key];
      if (typeof val === 'number' && Number.isFinite(val)) {
        input.value = String(val);
      }
    });
    const subCheck = this.el.querySelector<HTMLInputElement>('input[data-param-bool="subhaloEnabled"]');
    if (subCheck) subCheck.checked = this.params.subhaloEnabled;
    this.syncSubhaloVisibility();
    this.syncReadouts();
  }

  private syncSubhaloVisibility(): void {
    const ctrl = this.el.querySelector<HTMLElement>('[data-subhalo-control]');
    if (ctrl) ctrl.hidden = !this.params.subhaloEnabled;
  }

  private syncReadouts(): void {
    const setVal = (key: string, text: string) => {
      const el = this.el.querySelector<HTMLElement>(`[data-val="${key}"]`);
      if (el) el.textContent = text;
    };
    setVal('thetaE', `${fmtFinite(this.params.thetaE, 2)}"`);
    setVal('axisRatioQ', fmtFinite(this.params.axisRatioQ, 2));
    setVal('lensPaDeg', `${fmtFinite(this.params.lensPaDeg, 0)}°`);
    setVal('gammaExt', fmtFinite(this.params.gammaExt, 3));
    setVal('gammaExtPaDeg', `${fmtFinite(this.params.gammaExtPaDeg, 0)}°`);
    setVal('sourceX', `${fmtFinite(this.params.sourceX, 2)}"`);
    setVal('sourceY', `${fmtFinite(this.params.sourceY, 2)}"`);
    setVal('sourceReff', `${fmtFinite(this.params.sourceReff, 2)}"`);
    setVal('sourceSersicN', fmtFinite(this.params.sourceSersicN, 1));
    setVal('sourceAxisRatio', fmtFinite(this.params.sourceAxisRatio, 2));
    setVal('sourcePaDeg', `${fmtFinite(this.params.sourcePaDeg, 0)}°`);
    setVal('fovHalfArcsec', `${fmtFinite(this.params.fovHalfArcsec, 1)}"`);
    setVal('h0KmsMpc', fmtFinite(this.params.h0KmsMpc, 1));
    setVal('omegaM', fmtFinite(this.params.omegaM, 2));
    setVal('zLens', fmtFinite(this.params.zLens, 3));
    setVal('zSource', fmtFinite(this.params.zSource, 3));
    setVal('subhaloLog10M200', fmtFinite(this.params.subhaloLog10M200, 2));
    setVal('subhaloC200', fmtFinite(this.params.subhaloC200, 1));
    setVal('subhaloX', `${fmtFinite(this.params.subhaloX, 2)}"`);
    setVal('subhaloY', `${fmtFinite(this.params.subhaloY, 2)}"`);
  }

  isOpen(): boolean {
    return this.openFlag;
  }

  open(opts?: LenstronomyOpenOptions): void {
    const requestedPreset = normalizeLenstronomyPresetId(opts?.presetId);
    if (requestedPreset) {
      this.params = { ...LENSTRONOMY_PRESETS[requestedPreset] };
    }
    if (!this.openFlag) {
      this.previousFocus =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
    }
    this.openFlag = true;
    this.el.hidden = false;
    (this.focusTrap ??= new ModalFocusTrap(this.el)).activate();
    this.el.classList.add('open');
    this.el.setAttribute('aria-hidden', 'false');
    window.addEventListener('keydown', this.onKeyDownBound);
    window.addEventListener('resize', this.onResizeBound);
    this.syncControlsFromParams();
    this.selectTab(this.activeTab, false);
    uisfx.play('popover-open');

    // WCAG 2.2 AA: move focus into the dialog on open
    requestAnimationFrame(() => {
      if (!this.openFlag) return;
      const focusables = this.getFocusableElements();
      focusables[0]?.focus();
    });

    void this.fetchEngineStatus();
    this.scheduleSolve(0);
  }

  close(opts?: { silent?: boolean }): void {
    this.disposeLabView();
    this.focusTrap?.deactivate({ restoreFocus: !opts?.silent });
    if (!this.openFlag) return;
    this.openFlag = false;
    this.el.hidden = true;
    this.el.classList.remove('open');
    this.el.setAttribute('aria-hidden', 'true');
    this.cancelPendingWork();
    window.removeEventListener('keydown', this.onKeyDownBound);
    window.removeEventListener('resize', this.onResizeBound);
    if (!opts?.silent) uisfx.play('popover-close');
    if (this.previousFocus && document.contains(this.previousFocus)) {
      this.previousFocus.focus();
    }
    this.previousFocus = null;
    this.opts.onClose?.();
  }

  destroy(): void {
    this.disposeLabView();
    this.focusTrap?.destroy();
    this.close();
    this.el.remove();
  }

  private cancelPendingWork(): void {
    if (this.fetchTimer !== null) {
      window.clearTimeout(this.fetchTimer);
      this.fetchTimer = null;
    }
    this.runAbort?.abort();
    this.runAbort = null;
    this.statusAbort?.abort();
    this.statusAbort = null;
  }

  private scheduleSolve(delayMs: number): void {
    if (this.fetchTimer !== null) {
      window.clearTimeout(this.fetchTimer);
      this.fetchTimer = null;
    }
    if (delayMs <= 0) {
      void this.runSolve();
      return;
    }
    this.fetchTimer = window.setTimeout(() => {
      this.fetchTimer = null;
      void this.runSolve();
    }, delayMs);
  }

  private async fetchEngineStatus(): Promise<void> {
    this.statusAbort?.abort();
    const controller = new AbortController();
    this.statusAbort = controller;
    try {
      const res = await fetch(`${API_BASE}/api/toolkits/lenstronomy/status`, {
        signal: controller.signal,
      });
      if (!res.ok) return;
      const status = (await res.json()) as LenstronomyEngineStatus;
      if (this.statusAbort !== controller || !this.openFlag) return;
      if (status.external_available && status.external_version) {
        this.engineEl.textContent = `lenstronomy ${status.external_version} (Upstream)`;
        this.engineEl.dataset.tooltip = status.message;
      } else {
        this.engineEl.textContent = 'Analytical Preview';
        this.engineEl.dataset.tooltip = status.message;
      }
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') return;
    }
  }

  private async runSolve(): Promise<void> {
    if (!this.openFlag) return;
    const seq = ++this.reqSeq;
    this.runAbort?.abort();
    const controller = new AbortController();
    this.runAbort = controller;
    this.statusEl.textContent = 'Solving lens equation...';
    if (!this.data) {
      this.renderColdSkeletons();
    }

    const payload = buildLenstronomyRunPayload(this.params, 64, {
      observedImages: this.observedImages,
      observedCutout: this.observedCutout,
    });

    try {
      const res = await fetch(`${API_BASE}/api/toolkits/lenstronomy/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      if (seq !== this.reqSeq || !this.openFlag) return;
      if (!res.ok) {
        const errText = await res.text();
        if (!this.data) {
          this.clearColdSkeletons();
        }
        this.statusEl.textContent = `Solver error (${res.status})`;
        this.opts.onNotify?.('lenstronomy solver error', errText.slice(0, 120));
        return;
      }
      const data = (await res.json()) as LenstronomyResponse;
      if (seq !== this.reqSeq || !this.openFlag) return;
      this.data = data;
      // An image outside the frame would be drawn beside the picture: widen the frame and solve once more.
      const reach = Math.max(0, ...data.images.flatMap((i) => [Math.abs(i.x_arcsec), Math.abs(i.y_arcsec)]));
      const fov = Math.min(8, Math.ceil(reach * 1.1 * 5) / 5);
      if (!this.frameSetByUser && !this.observedCutout && fov > this.params.fovHalfArcsec) {
        this.params.fovHalfArcsec = fov;
        this.syncControlsFromParams();
        this.scheduleSolve(0);
        return;
      }
      if (data.engine_mode === 'upstream') {
        this.engineEl.textContent = data.upstream_version
          ? `lenstronomy ${data.upstream_version} (Upstream)`
          : 'lenstronomy (Upstream)';
        this.engineEl.dataset.tooltip = 'Executed real upstream lenstronomy in managed Python environment.';
      } else {
        this.engineEl.textContent = 'Analytical Preview';
        this.engineEl.dataset.tooltip =
          data.fallback_reason ||
          'Analytical Preview (Built-in Rust SIE + Shear + NFW); install the managed dyn env for upstream lenstronomy.';
      }
      const obsSuffix = data.observed_comparison?.astrometric_rms_arcsec != null
        ? `, Obs RMS ${data.observed_comparison.astrometric_rms_arcsec.toFixed(3)}"`
        : data.observed_comparison?.cutout_rms_residual != null
          ? `, Cutout RMS ${data.observed_comparison.cutout_rms_residual.toFixed(3)}`
          : '';
      this.statusEl.textContent = `${data.summary.image_configuration} (${data.summary.num_images} images)${obsSuffix}`;
      this.renderKpis(data);
      this.renderImagesTable(data);
      this.scriptEl.textContent = data.run_lenstronomy_py;
      this.bibtexEl.textContent = data.bibtex;
      this.renderActiveCanvas();
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') return;
      if (seq !== this.reqSeq) return;
      if (!this.data) {
        this.clearColdSkeletons();
      }
      this.statusEl.textContent = 'Connection error';
    }
  }

  private renderKpis(data: LenstronomyResponse): void {
    const c = data.cosmology;
    const s = data.summary;
    this.kpiEl.innerHTML = `
      <div class="lenstronomy-kpi">
        <span class="lenstronomy-kpi-label">Configuration</span>
        <strong>${escapeHtml(s.image_configuration)}</strong>
      </div>
      <div class="lenstronomy-kpi">
        <span class="lenstronomy-kpi-label">Total |&mu;|</span>
        <strong>${fmtFinite(s.total_magnification, 2, 'x')}</strong>
      </div>
      <div class="lenstronomy-kpi">
        <span class="lenstronomy-kpi-label">Max &Delta;t</span>
        <strong>${fmtDelayDays(s.max_time_delay_days)}</strong>
      </div>
      <div class="lenstronomy-kpi">
        <span class="lenstronomy-kpi-label">D<sub>&Delta;t</sub></span>
        <strong>${fmtFinite(c.d_dt_mpc, 0, ' Mpc')}</strong>
      </div>
      <div class="lenstronomy-kpi">
        <span class="lenstronomy-kpi-label">Einstein Mass</span>
        <strong>${fmtMassSci(c.m_einstein_msun)}</strong>
      </div>
      <div class="lenstronomy-kpi">
        <span class="lenstronomy-kpi-label">&sigma;<sub>v</sub></span>
        <strong>${fmtFinite(c.sigma_v_kms, 0, ' km/s')}</strong>
      </div>
    `;
  }

  private renderImagesTable(data: LenstronomyResponse): void {
    if (data.images.length === 0) {
      this.imagesBodyEl.innerHTML = '<tr><td colspan="8">No multiple images solved in window.</td></tr>';
      return;
    }
    this.imagesBodyEl.innerHTML = data.images
      .map(
        (img) => `
          <tr>
            <td><strong>${escapeHtml(img.label)}</strong></td>
            <td>(${fmtFinite(img.x_arcsec, 3)}, ${fmtFinite(img.y_arcsec, 3)})</td>
            <td>${fmtFinite(img.kappa, 3)}</td>
            <td>${fmtFinite(img.magnification, 2)}</td>
            <td>${fmtFinite(img.flux_ratio_vs_first, 2)}</td>
            <td>${escapeHtml(img.parity)}</td>
            <td>${fmtFinite(img.delta_fermat_arcsec2, 3)}</td>
            <td>${fmtDelayDays(img.time_delay_days)}</td>
          </tr>
        `,
      )
      .join('');
  }

  private renderActiveCanvas(): void {
    if (!this.data || this.activeTab === 'export' || this.activeTab === 'lab') return;
    const rect = this.canvas.getBoundingClientRect();
    const cssW = Math.max(320, Math.floor(rect.width || 680));
    const cssH = Math.max(260, Math.floor(rect.height || 340));
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (this.canvas.width !== Math.round(cssW * dpr) || this.canvas.height !== Math.round(cssH * dpr)) {
      this.canvas.width = Math.round(cssW * dpr);
      this.canvas.height = Math.round(cssH * dpr);
    }
    const ctx = this.canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.save();
    try {
      const isLight = store.get().theme === 'light';
      const bg = isLight ? '#fcfcf9' : '#0b0d13';
      const text = isLight ? '#111318' : '#f1f5f9';
      const muted = isLight ? '#4b5563' : '#94a3b8';
      const border = isLight ? 'rgba(17,19,24,0.22)' : 'rgba(255,255,255,0.18)';

      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, cssW, cssH);

      if (this.activeTab === 'image') {
        this.drawLensedImagePanel(ctx, 0, 0, cssW, cssH, text, muted, border);
      } else if (this.activeTab === 'maps') {
        const half = Math.floor(cssW / 2);
        this.drawHeatmapPanel(ctx, 0, 0, half, cssH, this.data.convergence_map, 'Convergence kappa(x, y)', 'viridis', text, border, true);
        this.drawHeatmapPanel(ctx, half, 0, cssW - half, cssH, this.data.magnification_map, 'Signed Magnification mu(x, y)', 'diverging', text, border, true);
      } else if (this.activeTab === 'cosmography') {
        const half = Math.floor(cssW / 2);
        this.drawHeatmapPanel(ctx, 0, 0, half, cssH, this.data.fermat_potential_map, 'Excess Fermat Potential tau(x, y)', 'inferno', text, border, false);
        this.drawH0CurvePanel(ctx, half, 0, cssW - half, cssH, text, muted, border);
      }
    } finally {
      ctx.restore();
    }
  }

  private drawRasterField(
    ctx: CanvasRenderingContext2D,
    px: number,
    py: number,
    size: number,
    field: number[],
    n: number,
    palette: 'inferno' | 'viridis' | 'diverging',
  ): void {
    if (!isValidImageDataDimensions(n, n)) return;
    const off = document.createElement('canvas');
    off.width = n;
    off.height = n;
    const octx = off.getContext('2d');
    if (!octx) return;
    const imgData = octx.createImageData(n, n);
    const buf = imgData.data;

    let minV = Infinity;
    let maxV = -Infinity;
    for (let i = 0; i < field.length; i++) {
      const v = field[i];
      if (!Number.isFinite(v)) continue;
      if (v < minV) minV = v;
      if (v > maxV) maxV = v;
    }
    if (!Number.isFinite(minV) || !Number.isFinite(maxV) || maxV <= minV) {
      minV = 0;
      maxV = 1;
    }

    for (let iy = 0; iy < n; iy++) {
      // Flip y so +y is up on sky
      const srcY = n - 1 - iy;
      for (let ix = 0; ix < n; ix++) {
        const v = field[srcY * n + ix] ?? 0;
        let rgb: [number, number, number];
        if (palette === 'diverging') {
          const norm = Math.asinh(v * 0.25) / Math.asinh(8.0);
          rgb = divergingColor(norm);
        } else {
          const norm = Math.sqrt(Math.max(0, (v - minV) / (maxV - minV)));
          rgb = palette === 'inferno' ? infernoColor(norm) : viridisColor(norm);
        }
        const outIdx = (iy * n + ix) * 4;
        buf[outIdx] = rgb[0];
        buf[outIdx + 1] = rgb[1];
        buf[outIdx + 2] = rgb[2];
        buf[outIdx + 3] = 255;
      }
    }
    octx.putImageData(imgData, 0, 0);
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(off, px, py, size, size);
  }

  private drawLensedImagePanel(
    ctx: CanvasRenderingContext2D,
    x0: number,
    y0: number,
    w: number,
    h: number,
    text: string,
    muted: string,
    border: string,
  ): void {
    const data = this.data!;
    const pad = 34;
    const size = Math.max(120, Math.min(w - pad * 2, h - pad * 2));
    const px = x0 + Math.floor((w - size) / 2);
    const py = y0 + Math.floor((h - size) / 2) + 6;
    const fov = data.fov_half_arcsec;

    const toPx = (ax: number, ay: number): [number, number] => [
      px + ((ax + fov) / (2 * fov)) * size,
      py + ((fov - ay) / (2 * fov)) * size,
    ];

    this.drawRasterField(ctx, px, py, size, data.lensed_image, data.grid_size, 'inferno');

    ctx.strokeStyle = border;
    ctx.lineWidth = 1;
    ctx.strokeRect(px, py, size, size);
    ctx.save();
    ctx.beginPath();
    ctx.rect(px, py, size, size);
    ctx.clip();

    if (this.showCritCurves) {
      this.drawPointCloud(ctx, data.tangential_critical, toPx, '#38bdf8', 1.6);
      this.drawPointCloud(ctx, data.radial_critical, toPx, '#a78bfa', 1.4);
    }
    if (this.showCaustics) {
      this.drawPointCloud(ctx, data.tangential_caustic, toPx, '#facc15', 1.7);
      this.drawPointCloud(ctx, data.radial_caustic, toPx, '#fb923c', 1.3);
    }

    // Source position crosshair
    const [sx, sy] = toPx(this.params.sourceX, this.params.sourceY);
    ctx.strokeStyle = '#fde047';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(sx - 5, sy);
    ctx.lineTo(sx + 5, sy);
    ctx.moveTo(sx, sy - 5);
    ctx.lineTo(sx, sy + 5);
    ctx.stroke();

    // Optional NFW subhalo ring
    if (this.params.subhaloEnabled) {
      const [hx, hy] = toPx(this.params.subhaloX, this.params.subhaloY);
      ctx.strokeStyle = '#34d399';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(hx, hy, 7, 0, Math.PI * 2);
      ctx.stroke();
    }

    // Uploaded observed image positions (green diamonds)
    if (this.observedImages && this.observedImages.length > 0) {
      ctx.strokeStyle = '#4ade80';
      ctx.lineWidth = 1.6;
      for (const obs of this.observedImages) {
        const [ox, oy] = toPx(obs.x_arcsec, obs.y_arcsec);
        ctx.beginPath();
        ctx.moveTo(ox, oy - 5);
        ctx.lineTo(ox + 5, oy);
        ctx.lineTo(ox, oy + 5);
        ctx.lineTo(ox - 5, oy);
        ctx.closePath();
        ctx.stroke();
      }
    }

    // Solved point-source images A, B, C, D with theme-contrast-safe halo + fill
    if (this.showImageLabels) {
      const isLight = store.get().theme === 'light';
      const labelFill = isLight ? '#0f172a' : '#ffffff';
      const labelHalo = isLight ? 'rgba(255,255,255,0.92)' : 'rgba(9,11,16,0.90)';
      ctx.font = `600 11px ${UI_SANS}`;
      for (const img of data.images) {
        const [ix, iy] = toPx(img.x_arcsec, img.y_arcsec);
        ctx.fillStyle = img.parity === 'minimum' ? '#22d3ee' : '#f472b6';
        ctx.beginPath();
        ctx.arc(ix, iy, 4, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = '#090b10';
        ctx.lineWidth = 1.2;
        ctx.stroke();
        ctx.strokeStyle = labelHalo;
        ctx.lineWidth = 3;
        ctx.strokeText(img.label, ix + 6, iy - 5);
        ctx.fillStyle = labelFill;
        ctx.fillText(img.label, ix + 6, iy - 5);
      }
    }
    ctx.restore();

    ctx.fillStyle = text;
    ctx.font = `600 12px ${UI_SANS}`;
    ctx.fillText(`Ray-Traced Lensed Sersic Image (FOV \u00b1${fov.toFixed(1)}")`, px, py - 10);

    ctx.fillStyle = muted;
    ctx.font = `11px ${UI_SANS}`;
    ctx.fillText('Cyan: Critical Curves   Gold: Caustics   Dots: Solved Images', px, py + size + 16);
  }

  private drawHeatmapPanel(
    ctx: CanvasRenderingContext2D,
    x0: number,
    y0: number,
    w: number,
    h: number,
    field: number[],
    title: string,
    palette: 'inferno' | 'viridis' | 'diverging',
    text: string,
    border: string,
    overlayCrit: boolean,
  ): void {
    const data = this.data!;
    const pad = 28;
    const size = Math.max(110, Math.min(w - pad * 2, h - pad * 2));
    const px = x0 + Math.floor((w - size) / 2);
    const py = y0 + Math.floor((h - size) / 2) + 8;
    const fov = data.fov_half_arcsec;

    this.drawRasterField(ctx, px, py, size, field, data.grid_size, palette);
    ctx.strokeStyle = border;
    ctx.lineWidth = 1;
    ctx.strokeRect(px, py, size, size);

    const toPx = (ax: number, ay: number): [number, number] => [
      px + ((ax + fov) / (2 * fov)) * size,
      py + ((fov - ay) / (2 * fov)) * size,
    ];

    if (overlayCrit && this.showCritCurves) {
      this.drawPointCloud(ctx, data.tangential_critical, toPx, '#ffffff', 1.3);
    } else if (!overlayCrit && this.showImageLabels) {
      for (const img of data.images) {
        const [ix, iy] = toPx(img.x_arcsec, img.y_arcsec);
        ctx.fillStyle = '#38bdf8';
        ctx.beginPath();
        ctx.arc(ix, iy, 3.5, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    ctx.fillStyle = text;
    ctx.font = `600 12px ${UI_SANS}`;
    ctx.fillText(title, px, py - 10);

    // Draw vertical colorbar with min/max ticks to the right of the heatmap
    const cbW = 8;
    const cbX = px + size + 8;
    if (cbX + cbW + 34 <= x0 + w) {
      let minV = Infinity;
      let maxV = -Infinity;
      for (let i = 0; i < field.length; i++) {
        const v = field[i];
        if (Number.isFinite(v)) {
          if (v < minV) minV = v;
          if (v > maxV) maxV = v;
        }
      }
      if (!Number.isFinite(minV) || !Number.isFinite(maxV) || maxV <= minV) {
        minV = 0;
        maxV = 1;
      }
      const steps = 40;
      const segH = size / steps;
      for (let i = 0; i < steps; i++) {
        const frac = 1 - i / (steps - 1);
        const rgb =
          palette === 'diverging'
            ? divergingColor(frac * 2 - 1)
            : palette === 'inferno'
              ? infernoColor(frac)
              : viridisColor(frac);
        ctx.fillStyle = `rgb(${rgb[0]},${rgb[1]},${rgb[2]})`;
        ctx.fillRect(cbX, py + i * segH, cbW, segH + 1);
      }
      ctx.strokeStyle = border;
      ctx.lineWidth = 0.8;
      ctx.strokeRect(cbX, py, cbW, size);
      ctx.fillStyle = text;
      ctx.font = `10px ${UI_SANS}`;
      ctx.fillText(maxV.toFixed(1), cbX + cbW + 3, py + 9);
      ctx.fillText(minV.toFixed(1), cbX + cbW + 3, py + size);
    }
  }

  private drawH0CurvePanel(
    ctx: CanvasRenderingContext2D,
    x0: number,
    y0: number,
    w: number,
    h: number,
    text: string,
    muted: string,
    border: string,
  ): void {
    const curve = this.data!.h0_delay_curve;
    const padL = 46;
    const padR = 18;
    const padT = 34;
    const padB = 34;
    const pw = Math.max(100, w - padL - padR);
    const ph = Math.max(100, h - padT - padB);
    const px = x0 + padL;
    const py = y0 + padT;

    ctx.strokeStyle = border;
    ctx.lineWidth = 1;
    ctx.strokeRect(px, py, pw, ph);

    const hMin = 55;
    const hMax = 85;
    const maxDt = Math.max(1, ...curve.map((pt) => pt.max_delay_days)) * 1.12;
    const toX = (h0: number) => px + ((h0 - hMin) / (hMax - hMin)) * pw;
    const toY = (dt: number) => py + ph - (Math.max(0, dt) / maxDt) * ph;

    // Reference vertical lines for Planck (67.4) and SH0ES (73.3)
    const drawRef = (h0: number, color: string, label: string) => {
      const rx = toX(h0);
      ctx.save();
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(rx, py);
      ctx.lineTo(rx, py + ph);
      ctx.stroke();
      ctx.restore();
      ctx.fillStyle = color;
      ctx.font = `10px ${UI_SANS}`;
      ctx.fillText(label, rx + 3, py + 12);
    };
    drawRef(67.4, '#60a5fa', 'Planck 67.4');
    drawRef(73.3, '#f59e0b', 'SH0ES 73.3');

    // Plot max time-delay curve
    ctx.strokeStyle = '#34d399';
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    curve.forEach((pt, idx) => {
      const cx = toX(pt.h0_kms_mpc);
      const cy = toY(pt.max_delay_days);
      if (idx === 0) ctx.moveTo(cx, cy);
      else ctx.lineTo(cx, cy);
    });
    ctx.stroke();

    // Active H_0 marker
    const curX = toX(this.params.h0KmsMpc);
    const curY = toY(this.data!.summary.max_time_delay_days);
    ctx.fillStyle = '#f43f5e';
    ctx.beginPath();
    ctx.arc(curX, curY, 4.5, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = text;
    ctx.font = `600 12px ${UI_SANS}`;
    ctx.fillText('Time-Delay Cosmography: \u0394t vs H\u2080', px, py - 10);

    ctx.fillStyle = muted;
    ctx.font = `10px ${UI_SANS}`;
    ctx.fillText('H\u2080 [km s\u207b\u00b9 Mpc\u207b\u00b9]', px + pw / 2 - 34, py + ph + 22);
    ctx.fillText(`${maxDt.toFixed(0)} d`, x0 + 6, py + 10);
    ctx.fillText('0 d', x0 + 18, py + ph);
  }

  private drawPointCloud(
    ctx: CanvasRenderingContext2D,
    pts: CurvePoint2D[],
    toPx: (ax: number, ay: number) => [number, number],
    color: string,
    radius: number,
  ): void {
    ctx.fillStyle = color;
    for (let i = 0; i < pts.length; i++) {
      const [cx, cy] = toPx(pts[i].x, pts[i].y);
      ctx.fillRect(cx - radius * 0.5, cy - radius * 0.5, radius, radius);
    }
  }
}
