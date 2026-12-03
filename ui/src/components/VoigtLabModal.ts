import { triggerBlobDownload } from '../lib/exportUtils';
import { API_BASE } from '../api/client';
import { IONS_16 } from '../data/catalog';
import { snrPerPixel } from '../lib/kinematics';
import { ModalFocusTrap } from '../lib/modalFocusTrap';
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

import { consumeEscapeEvent } from '../lib/modalOverlayGuard';
/** Maximum uploaded 1D spectrum size (16 MB) to prevent main-thread stalls / tab OOM. */
export const MAX_VOIGT_UPLOAD_BYTES = 16 * 1024 * 1024;

const FALLBACK_OVI_ATOMIC = { fOsc: 0.1325, gamma: 4.149e8 } as const;

/**
 * Look up oscillator strength `fOsc` and radiative damping constant `gamma` [s^-1]
 * from `IONS_16` by `ionId`, falling back to the nearest catalog rest wavelength.
 */
export function resolveIonAtomicConstants(
  ionId: string,
  wavelengthA: number,
): { fOsc: number; gamma: number } {
  const trimmed = ionId.trim();
  if (trimmed) {
    const exact = IONS_16.find((m) => m.id === trimmed);
    if (exact) return { fOsc: exact.fOsc, gamma: exact.gamma };
    const lower = trimmed.toLowerCase();
    const ci = IONS_16.find((m) => m.id.toLowerCase() === lower);
    if (ci) return { fOsc: ci.fOsc, gamma: ci.gamma };
  }
  if (Number.isFinite(wavelengthA) && wavelengthA > 0 && IONS_16.length > 0) {
    let best = IONS_16[0];
    let bestDist = Math.abs(best.wavelengthA - wavelengthA);
    for (let i = 1; i < IONS_16.length; i += 1) {
      const dist = Math.abs(IONS_16[i].wavelengthA - wavelengthA);
      if (dist < bestDist) {
        best = IONS_16[i];
        bestDist = dist;
      }
    }
    return { fOsc: best.fOsc, gamma: best.gamma };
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

export interface VoigtLabModalOptions {
  getActiveSpectra?: () => IonSpectrum[];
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

const STYLE_ID = 'cgs-voigt-lab-styles';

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

function ensureVoigtLabStyles(): void {
  if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `
    .vl-backdrop {
      z-index: var(--z-modal, 200);
    }
    .vl-card {
      width: min(96vw, 1340px);
      height: min(92vh, 840px);
      background: var(--bg-surface-solid);
      border: 1px solid var(--border-strong);
      border-radius: 14px;
      box-shadow: var(--shadow-modal);
      display: flex;
      flex-direction: column;
      overflow: hidden;
      color: var(--text-primary);
      transform: translateY(8px) scale(0.99);
      opacity: 0;
      transition: transform 0.2s var(--ease-flow), opacity 0.2s var(--ease-flow);
    }
    .modal-backdrop.open .vl-card {
      transform: translateY(0) scale(1);
      opacity: 1;
    }
    .vl-header {
      display: flex;
      flex-direction: column;
      gap: 7px;
      padding: 10px 14px;
      border-bottom: 1px solid var(--border-hairline);
      background: var(--bg-chrome);
      flex-shrink: 0;
    }
    .vl-header-top {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      min-height: 26px;
    }
    .vl-title-group {
      display: flex;
      align-items: center;
      gap: 8px;
      min-width: 0;
    }
    .vl-header-icon {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 24px;
      height: 24px;
      border-radius: 7px;
      background: var(--accent-soft);
      border: 1px solid var(--accent-border);
      color: var(--accent-text);
      flex-shrink: 0;
    }
    .vl-title {
      margin: 0;
      font-size: 14px;
      font-weight: 600;
      letter-spacing: -0.01em;
      white-space: nowrap;
    }
    .vl-status-pill {
      font-size: 11px;
      padding: 2px 8px;
      border-radius: 999px;
      background: var(--bg-surface-2);
      border: 1px solid var(--border-hairline);
      color: var(--text-secondary);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      max-width: 320px;
    }
    .vl-status-pill.is-ok {
      border-color: rgba(74, 222, 128, 0.42);
      color: var(--emerald);
    }
    .vl-status-pill.is-warn {
      border-color: var(--accent-border);
      color: var(--accent-text);
    }
    .vl-header-controls {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 6px;
    }
    .vl-select,
    .vl-input {
      height: 27px;
      padding: 0 8px;
      font-size: 11.5px;
      font-family: var(--font-sans);
      color: var(--text-primary);
      background: var(--bg-surface-2);
      border: 1px solid var(--border-strong);
      border-radius: 6px;
      outline: none;
    }
    .vl-select:focus-visible,
    .vl-input:focus-visible {
      border-color: var(--focus-ring);
      box-shadow: 0 0 0 2px var(--focus-ring-soft);
    }
    .vl-btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 5px;
      height: 27px;
      padding: 0 9px;
      font-size: 11.5px;
      font-weight: 500;
      font-family: var(--font-sans);
      color: var(--text-primary);
      background: var(--bg-surface-2);
      border: 1px solid var(--border-strong);
      border-radius: 6px;
      cursor: pointer;
      white-space: nowrap;
      transition: background 0.14s ease, border-color 0.14s ease, color 0.14s ease;
    }
    .vl-btn:hover:not(:disabled) {
      background: var(--bg-active);
    }
    .vl-btn:disabled {
      opacity: 0.45;
      cursor: not-allowed;
    }
    .vl-btn.active {
      background: var(--accent-soft);
      border-color: var(--accent-border);
      color: var(--accent-text);
    }
    .vl-btn-primary {
      background: var(--gold);
      border-color: var(--gold);
      color: #0b0c10;
      font-weight: 600;
    }
    [data-theme='light'] .vl-btn-primary {
      color: #ffffff;
    }
    .vl-btn-primary:hover:not(:disabled) {
      filter: brightness(1.08);
      background: var(--gold);
    }
    .vl-btn-sm {
      height: 23px;
      padding: 0 7px;
      font-size: 11px;
    }
    .vl-body {
      flex: 1;
      min-height: 0;
      display: grid;
      grid-template-columns: minmax(0, 62%) minmax(0, 38%);
      gap: 10px;
      padding: 10px 12px 12px;
      overflow: hidden;
    }
    .vl-left-col {
      display: flex;
      flex-direction: column;
      min-height: 0;
      background: var(--bg-surface);
      border: 1px solid var(--border-hairline);
      border-radius: 10px;
      overflow: hidden;
    }
    .vl-panel-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 7px 10px;
      border-bottom: 1px solid var(--border-hairline);
      background: var(--bg-chrome);
      flex-shrink: 0;
      flex-wrap: wrap;
    }
    .vl-panel-title {
      font-size: 12px;
      font-weight: 600;
      color: var(--text-primary);
    }
    .vl-metrics-strip {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
    }
    .vl-chip {
      font-size: 11px;
      padding: 2px 7px;
      border-radius: 5px;
      background: var(--bg-surface-2);
      border: 1px solid var(--border-hairline);
      color: var(--text-secondary);
      white-space: nowrap;
    }
    .vl-chip-sat {
      background: rgba(239, 68, 68, 0.14);
      border-color: rgba(239, 68, 68, 0.45);
      color: #fca5a5;
      font-weight: 600;
    }
    [data-theme='light'] .vl-chip-sat {
      background: rgba(185, 28, 28, 0.10);
      border-color: rgba(185, 28, 28, 0.45);
      color: #991b1b;
    }
    .vl-chip-thin {
      background: rgba(34, 197, 94, 0.14);
      border-color: rgba(34, 197, 94, 0.42);
      color: #86efac;
      font-weight: 600;
    }
    [data-theme='light'] .vl-chip-thin {
      background: rgba(21, 128, 61, 0.10);
      border-color: rgba(21, 128, 61, 0.42);
      color: #166534;
    }
    .vl-canvas-wrap {
      flex: 1;
      min-height: 0;
      position: relative;
      background: var(--canvas-bg);
    }
    .vl-canvas {
      width: 100%;
      height: 100%;
      display: block;
      cursor: crosshair;
    }
    .vl-canvas.is-dragging {
      cursor: ew-resize;
    }
    .vl-canvas-foot {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 5px 10px;
      border-top: 1px solid var(--border-hairline);
      background: var(--bg-chrome);
      font-size: 11px;
      color: var(--text-muted);
      flex-shrink: 0;
    }
    .vl-right-col {
      display: flex;
      flex-direction: column;
      gap: 8px;
      min-height: 0;
      overflow-y: auto;
      padding-right: 2px;
    }
    .vl-section-card {
      background: var(--bg-surface);
      border: 1px solid var(--border-hairline);
      border-radius: 10px;
      display: flex;
      flex-direction: column;
      flex-shrink: 0;
    }
    .vl-section-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      padding: 7px 10px;
      border-bottom: 1px solid var(--border-hairline);
      background: var(--bg-chrome);
      border-radius: 10px 10px 0 0;
    }
    .vl-section-body {
      padding: 8px 10px;
    }
    .vl-comp-table {
      width: 100%;
      border-collapse: collapse;
      font-size: 11.5px;
    }
    .vl-comp-table th {
      text-align: left;
      font-weight: 600;
      font-size: 10.5px;
      color: var(--text-muted);
      padding: 3px 4px 5px;
      border-bottom: 1px solid var(--border-hairline);
      white-space: nowrap;
    }
    .vl-comp-table td {
      padding: 4px 3px;
      border-bottom: 1px solid var(--border-hairline);
      vertical-align: top;
    }
    .vl-comp-table tr:last-child td {
      border-bottom: none;
    }
    .vl-comp-badge {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 22px;
      height: 20px;
      border-radius: 5px;
      font-size: 10.5px;
      font-weight: 700;
      color: #0b0f19;
    }
    [data-theme='light'] .vl-comp-badge {
      color: #ffffff;
    }
    .vl-num-input {
      width: 68px;
      height: 23px;
      padding: 0 5px;
      font-size: 11.5px;
      font-variant-numeric: tabular-nums;
      color: var(--text-primary);
      background: var(--bg-surface-2);
      border: 1px solid var(--border-strong);
      border-radius: 5px;
      outline: none;
    }
    .vl-num-input:focus-visible {
      border-color: var(--focus-ring);
    }
    .vl-err-sub {
      display: block;
      margin-top: 2px;
      font-size: 10px;
      color: var(--text-muted);
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
    }
    .vl-err-sub.has-fit {
      color: var(--accent-text);
    }
    .vl-del-btn {
      width: 22px;
      height: 22px;
      padding: 0;
      border-radius: 5px;
      border: 1px solid var(--border-hairline);
      background: transparent;
      color: var(--text-muted);
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
    }
    .vl-del-btn:hover {
      background: rgba(239, 68, 68, 0.16);
      color: #f87171;
      border-color: rgba(239, 68, 68, 0.45);
    }
    .vl-summary-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 6px;
      margin-top: 8px;
      padding-top: 8px;
      border-top: 1px solid var(--border-hairline);
    }
    .vl-kpi-box {
      padding: 5px 7px;
      border-radius: 7px;
      background: var(--bg-surface-2);
      border: 1px solid var(--border-hairline);
    }
    .vl-kpi-label {
      font-size: 10px;
      color: var(--text-muted);
      display: block;
    }
    .vl-kpi-val {
      font-size: 12px;
      font-weight: 600;
      color: var(--text-primary);
      font-variant-numeric: tabular-nums;
    }
    .vl-lineid-controls {
      display: grid;
      grid-template-columns: 1fr 78px 72px;
      gap: 6px;
      margin-bottom: 6px;
    }
    .vl-field-label {
      display: flex;
      flex-direction: column;
      gap: 2px;
      font-size: 10px;
      color: var(--text-muted);
    }
    .vl-lineid-table {
      width: 100%;
      border-collapse: collapse;
      font-size: 11px;
    }
    .vl-lineid-table th {
      text-align: left;
      font-size: 10px;
      color: var(--text-muted);
      padding: 2px 4px 4px;
      border-bottom: 1px solid var(--border-hairline);
    }
    .vl-lineid-table td {
      padding: 3px 4px;
      border-bottom: 1px solid var(--border-hairline);
      font-variant-numeric: tabular-nums;
    }
    .vl-lineid-table tr:last-child td {
      border-bottom: none;
    }
    .vl-details {
      background: var(--bg-surface);
      border: 1px solid var(--border-hairline);
      border-radius: 10px;
      flex-shrink: 0;
    }
    .vl-details summary {
      cursor: pointer;
      list-style: none;
      padding: 7px 10px;
      font-size: 12px;
      font-weight: 600;
      color: var(--text-primary);
      background: var(--bg-chrome);
      border-radius: 10px;
      display: flex;
      align-items: center;
      justify-content: space-between;
    }
    .vl-details[open] summary {
      border-bottom: 1px solid var(--border-hairline);
      border-radius: 10px 10px 0 0;
    }
    .vl-details-body {
      padding: 8px 10px;
      display: flex;
      flex-direction: column;
      gap: 7px;
      font-size: 11.5px;
    }
    .vl-cont-row {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 6px;
    }
    @media (max-width: 1080px) {
      .vl-body {
        grid-template-columns: minmax(0, 58%) minmax(0, 42%);
      }
      .vl-num-input {
        width: 58px;
      }
    }
  
    @media (prefers-reduced-motion: reduce) {
      .vl-card,
      .vl-btn {
        animation: none !important;
        transition: none !important;
      }
    }
`;
  document.head.appendChild(style);
}

function getCompColors(): string[] {
  const st = store.get();
  if (st.colorblindSafe) return COMP_COLORS_CVD;
  return st.theme === 'light' ? COMP_COLORS_LIGHT : COMP_COLORS_DARK;
}

export function badgeForegroundForHex(bgHex: string): '#0b0f19' | '#ffffff' {
  const clean = bgHex.replace('#', '');
  if (clean.length !== 6) return '#0b0f19';
  const toLinear = (v: number) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return '#0b0f19';
  const lumBg = 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
  const lumDark = 0.00483; // relative luminance of #0b0f19
  const contrastDark = (Math.max(lumBg, lumDark) + 0.05) / (Math.min(lumBg, lumDark) + 0.05);
  const contrastWhite = 1.05 / (lumBg + 0.05);
  return contrastDark >= contrastWhite ? '#0b0f19' : '#ffffff';
}

function gaussianConvolveSimple(flux: number[], dvKms: number, r: number): number[] {
  const n = flux.length;
  if (n < 3 || dvKms <= 0 || r <= 10) return flux;
  const fwhm = 299792.458 / r;
  const sigmaPix = fwhm / 2.354820045 / dvKms;
  if (sigmaPix < 0.2) return flux;
  const radius = Math.max(1, Math.min(Math.floor(n / 2), Math.ceil(3.5 * sigmaPix)));
  const kernel = new Float64Array(2 * radius + 1);
  let ksum = 0;
  for (let k = -radius; k <= radius; k++) {
    const x = k / sigmaPix;
    const w = Math.exp(-0.5 * x * x);
    kernel[k + radius] = w;
    ksum += w;
  }
  const out = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    let acc = 0;
    for (let k = -radius; k <= radius; k++) {
      const idx = Math.max(0, Math.min(n - 1, i + k));
      acc += flux[idx] * kernel[k + radius];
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
  const lamCm = lambdaRestA * 1e-8;
  const coeff = SQRT_PI_E2_OVER_MEC * fOsc * lamCm;
  const tauTot = new Float64Array(n);
  const perComp: number[][] = [];
  const dv = n >= 2 ? Math.abs(vel[n - 1] - vel[0]) / (n - 1) : 2.0;

  for (const c of comps) {
    const b = Math.max(1.0, Math.min(250.0, c.b_kms));
    const bCms = b * 1e5;
    const nCol = Math.pow(10, Math.max(10.0, Math.min(22.5, c.log10_n_cm2)));
    const tau0 = (coeff * nCol) / bCms;
    const compFlux = new Array<number>(n);
    for (let i = 0; i < n; i++) {
      const u = (vel[i] - c.v_center_kms) / b;
      const t = tau0 * Math.exp(-u * u);
      tauTot[i] += t;
      compFlux[i] = Math.exp(-Math.min(500, t));
    }
    perComp.push(r && r > 10 ? gaussianConvolveSimple(compFlux, dv, r) : compFlux);
  }
  const rawTot = new Array<number>(n);
  for (let i = 0; i < n; i++) rawTot[i] = Math.exp(-Math.min(500, tauTot[i]));
  const total = r && r > 10 ? gaussianConvolveSimple(rawTot, dv, r) : rawTot;
  return { total, perComp };
}

async function copyTextSafe(text: string): Promise<boolean> {
  if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fallback below
    }
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', 'true');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

export class VoigtLabModal {
  readonly el: HTMLElement;
  private readonly opts: VoigtLabModalOptions;

  private openState = false;
  private resolvingPower: number | null = 18000;
  private jointDoublet = true;
  private clickToPlace = false;
  private fitting = false;
  private spectrumReqSeq = 0;
  private spectrumAbortCtrl: AbortController | null = null;
  private aodReqSeq = 0;
  private aodAbortCtrl: AbortController | null = null;
  private lineIdReqSeq = 0;
  private lineIdAbortCtrl: AbortController | null = null;

  private spectrum: LoadedSpectrumData | null = null;
  private components: ComponentRowState[] = [];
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
  private canvasEl!: HTMLCanvasElement;
  private hoverReadoutEl!: HTMLElement;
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
      this.canvasEl.classList.remove('is-dragging');
      this.renderComponentTable();
    }
  };
  private readonly onWindowKeyDown = (e: KeyboardEvent): void => {
    if (!e.defaultPrevented && e.key === 'Escape' && this.openState) {
      consumeEscapeEvent(e);
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      this.close();
    }
  };
  private unsubStore: (() => void) | null = null;

  constructor(opts: VoigtLabModalOptions = {}) {
    ensureVoigtLabStyles();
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
      if (!this.openState) return;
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
              aria-label="Close Voigt and AOD Fitting Lab"
              title="Close (Esc)"
            >${iconSvg('close', 14)}</button>
          </div>

          <div class="vl-header-controls">
            <select class="vl-select" data-slot="vl-source" aria-label="Spectrum source">
              <option value="demo_cos_ovi" selected>Demo: HST/COS O VI Doublet</option>
              <option value="demo_hires_mgii">Demo: Keck/HIRES Mg II Doublet</option>
              <option value="active_ion">Active Sightline Ion</option>
              <option value="uploaded" disabled>Uploaded 1D Spectrum</option>
            </select>

            <button
              type="button"
              class="vl-btn"
              data-vl-upload
              title="Upload observed 1D spectrum (CSV, ASCII, VPFIT, or 1D FITS)"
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

            <select class="vl-select" data-slot="vl-resolving-power" aria-label="Spectrograph resolving power">
              <option value="18000" selected>HST/COS (R 18,000)</option>
              <option value="45000">Keck/HIRES (R 45,000)</option>
              <option value="60000">VLT/UVES (R 60,000)</option>
              <option value="0">Unconvolved (R ∞)</option>
            </select>

            <button
              type="button"
              class="vl-btn active"
              data-vl-joint
              aria-pressed="true"
              title="Simultaneously fit strong and weak doublet transitions with shared parameters"
            >Joint Doublet</button>

            <button
              type="button"
              class="vl-btn"
              data-vl-place-mode
              aria-pressed="false"
              title="Click directly on the flux spectrum to place a new Voigt component"
            >Click to Place</button>

            <button
              type="button"
              class="vl-btn"
              data-vl-add-comp
              title="Add a new Voigt component"
            >+ Add Comp</button>

            <button
              type="button"
              class="vl-btn vl-btn-primary"
              data-vl-fit
              title="Run Damped Levenberg-Marquardt Voigt fit with Jacobian 1-sigma covariance"
            >
              ${iconSvg('refresh', 12)}
              <span>Fit LM</span>
            </button>

            <button
              type="button"
              class="vl-btn"
              data-vl-copy-latex
              title="Copy publication-ready ApJ deluxetable with 1-sigma uncertainties"
            >Copy ApJ LaTeX</button>

            <button
              type="button"
              class="vl-btn"
              data-vl-export-csv
              title="Download fitted Voigt components and model metrics as CSV"
            >Export CSV</button>
          </div>
        </div>

        <div class="vl-body">
          <section class="vl-left-col" aria-label="Interactive Specviz Voigt, Residual, and AOD Plot">
            <div class="vl-panel-head">
              <span class="vl-panel-title" data-slot="vl-canvas-title">O VI 1031.93 + 1037.62 Å</span>
              <div class="vl-metrics-strip mono" data-slot="vl-metrics-strip"></div>
            </div>
            <div class="vl-canvas-wrap">
              <canvas class="vl-canvas" data-slot="vl-canvas"></canvas>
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
                  <button type="button" class="vl-btn vl-btn-sm" data-vl-auto-seed title="Auto-seed components from AOD peaks">Auto-Seed</button>
                  <button type="button" class="vl-btn vl-btn-sm" data-vl-add-comp-side>+ Comp</button>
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
                  <button type="button" class="vl-btn vl-btn-sm" data-line-preset="1215.67">Lyα</button>
                  <button type="button" class="vl-btn vl-btn-sm" data-line-preset="1031.93">O VI</button>
                  <button type="button" class="vl-btn vl-btn-sm" data-line-preset="1548.20">C IV</button>
                  <button type="button" class="vl-btn vl-btn-sm" data-line-preset="2796.35">Mg II</button>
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
              <summary>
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
                  <button type="button" class="vl-btn vl-btn-sm" data-vl-upload-alt>Choose FITS / CSV File</button>
                  <button type="button" class="vl-btn vl-btn-sm" data-vl-apply-spline>Apply Continuum Spline</button>
                  <button type="button" class="vl-btn vl-btn-sm" data-vl-reset-flat>Reset Flat (1.0)</button>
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
    this.canvasEl = this.el.querySelector('[data-slot="vl-canvas"]')!;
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
    this.el.addEventListener('click', (e) => {
      if (e.target === this.el) this.close();
    });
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
      this.resolvingPower = Number.isFinite(val) && val > 10 ? val : null;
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
        const z = Number(this.lineZInputEl.value) || 0;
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
    this.ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        if (canvasWrap && entry.target !== canvasWrap) continue;
        const cr = entry.contentRect;
        if (cr.width > 0 && cr.height > 0) {
          this.wrapCssW = Math.max(320, Math.floor(cr.width));
          this.wrapCssH = Math.max(280, Math.floor(cr.height));
        }
      }
      if (this.openState) this.drawCanvas();
    });
    const dialog = this.el.querySelector<HTMLElement>('[data-voigt-lab-dialog]');
    if (canvasWrap) {
      this.ro.observe(canvasWrap);
    } else if (dialog) {
      this.ro.observe(dialog);
    }
    this.focusTrap = new ModalFocusTrap(dialog ?? this.el);
  }

  isOpen(): boolean {
    return this.openState;
  }

  open(initialSource: VoigtLabSourceId = 'demo_cos_ovi'): void {
    this.openState = true;
    this.el.classList.add('open');
    this.el.setAttribute('aria-hidden', 'false');
    this.focusTrap.activate();
    uisfx.play('popover-open');

    this.sourceSelEl.value = initialSource;

    requestAnimationFrame(() => {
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

  /** Open the Voigt Lab directly from IonZoomModal with the active sightline ion spectrum. */
  openWithIonSpectrum(spec: IonSpectrum, state?: StudioState): void {
    this.openState = true;
    this.el.classList.add('open');
    this.el.setAttribute('aria-hidden', 'false');
    this.focusTrap.activate();
    uisfx.play('popover-open');

    this.sourceSelEl.value = 'active_ion';
    this.ingestIonSpectrum(spec, state);
    requestAnimationFrame(() => {
      void this.runLineIdQuery();
      this.drawCanvas();
    });
  }

  close(opts?: { silent?: boolean }): void {
    this.spectrumAbortCtrl?.abort();
    this.spectrumAbortCtrl = null;
    this.spectrumReqSeq++;
    this.aodAbortCtrl?.abort();
    this.aodAbortCtrl = null;
    this.aodReqSeq++;
    if (this.lineIdTimer !== null) {
      window.clearTimeout(this.lineIdTimer);
      this.lineIdTimer = null;
    }
    this.lineIdAbortCtrl?.abort();
    this.lineIdAbortCtrl = null;
    this.lineIdReqSeq++;
    if (!this.openState) return;
    this.openState = false;
    this.el.classList.remove('open');
    this.el.setAttribute('aria-hidden', 'true');
    this.focusTrap.deactivate({ restoreFocus: !opts?.silent });
    if (!opts?.silent) uisfx.play('popover-close');
    this.opts.onClose?.();
  }

  private setStatus(msg: string, tone: 'idle' | 'ok' | 'warn' = 'idle'): void {
    this.statusEl.textContent = msg;
    this.statusEl.classList.toggle('is-ok', tone === 'ok');
    this.statusEl.classList.toggle('is-warn', tone === 'warn');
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
    this.spectrumAbortCtrl?.abort();
    const ctrl = new AbortController();
    this.spectrumAbortCtrl = ctrl;
    const seq = ++this.spectrumReqSeq;
    const isCurrent = () => seq === this.spectrumReqSeq && !ctrl.signal.aborted;

    this.setStatus('Loading benchmark doublet…', 'warn');
    try {
      const resp = await fetch(`${API_BASE}/api/voigt/parse-spectrum`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ preset }),
        signal: ctrl.signal,
      });
      if (!isCurrent()) return;
      if (!resp.ok) {
        const err = (await resp.json().catch(() => null)) as { error?: string } | null;
        if (!isCurrent()) return;
        throw new Error(err?.error ?? `HTTP ${resp.status}`);
      }
      const data = (await resp.json()) as LoadedSpectrumData;
      if (!isCurrent()) return;
      this.applyLoadedSpectrum(data);
      this.setStatus(`Loaded ${data.object_name}`, 'ok');
    } catch (err) {
      if (!isCurrent()) return;
      const msg = err instanceof Error ? err.message : String(err);
      this.setStatus(`Load error: ${msg}`, 'warn');
    } finally {
      if (this.spectrumAbortCtrl === ctrl) this.spectrumAbortCtrl = null;
    }
  }

  private loadActiveSightlineIon(): void {
    const list = this.opts.getActiveSpectra?.() ?? [];
    if (list.length === 0) {
      this.opts.onNotify?.('No active sightline spectrum', 'Loaded HST/COS O VI demo instead');
      this.sourceSelEl.value = 'demo_cos_ovi';
      void this.loadDemoPreset('demo_cos_ovi');
      return;
    }
    const preferred =
      list.find((s) => s.ionId.includes('OVI') && s.ewMilliA > 15) ??
      list.find((s) => s.ewMilliA > 15) ??
      list[0];
    this.ingestIonSpectrum(preferred, store.get());
  }

  private ingestIonSpectrum(spec: IonSpectrum, state?: StudioState): void {
    const st = state ?? store.get();
    const n = spec.velocity.length;
    const vel = Array.from(spec.velocity);
    const flux = Array.from(spec.noisy.length === n ? spec.noisy : spec.intrinsic);
    const r =
      spec.band === 'X-ray'
        ? st.spectraControls.rXray
        : spec.band === 'EUV'
          ? st.spectraControls.rEUV
          : st.spectraControls.rUV;
    // The S/N control is per resolution element; the fit needs per-pixel errors.
    const dv = n > 1 ? Math.abs(vel[1] - vel[0]) : 0;
    const snr = snrPerPixel(Math.max(5, st.spectraControls.snr || 25), dv, r);
    const err = flux.map((f) => Math.sqrt(Math.max(0.02, f) + 0.0225) / snr);
    const z = st.activeObject.redshift || 0;
    const initComps =
      spec.components.length > 0
        ? spec.components.slice(0, 6).map((c) => ({
            v_center_kms: c.vCenter,
            log10_n_cm2: c.logN,
            b_kms: c.bDoppler,
          }))
        : [{ v_center_kms: 0, log10_n_cm2: Math.max(12.5, spec.logNTotal || 14.0), b_kms: 20 }];

    const atomic = resolveIonAtomicConstants(spec.ionId, spec.wavelengthA);
    const data: LoadedSpectrumData = {
      format: 'sightline',
      object_name: `${st.activeObject.name} (${spec.label})`,
      line_id: spec.ionId,
      label: spec.label,
      lambda_rest_a: spec.wavelengthA,
      f_osc: atomic.fOsc,
      gamma_s: atomic.gamma,
      redshift: z,
      resolving_power: r,
      vel_kms: vel,
      wave_obs_a: vel.map((v) => spec.wavelengthA * (1 + z) * (1 + v / 299792.458)),
      flux_raw: flux,
      flux_norm: flux,
      flux_err: err,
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
    this.setStatus(`Loaded ${spec.label} from active sightline`, 'ok');
  }

  private applyLoadedSpectrum(data: LoadedSpectrumData): void {
    this.spectrum = data;
    this.fitResult = null;
    this.aodResult = null;
    this.continuumNodes = data.default_continuum_nodes.map((nd) => ({ ...nd }));

    if (data.resolving_power && data.resolving_power > 10) {
      this.resolvingPower = data.resolving_power;
      const presetVals = [18000, 45000, 60000];
      const nearest = presetVals.reduce((best, v) =>
        Math.abs(v - data.resolving_power!) < Math.abs(best - data.resolving_power!) ? v : best,
      );
      this.rSelEl.value = String(nearest);
    }

    this.jointDoublet = Boolean(data.doublet_partner);
    this.components = data.initial_components.map((c) => ({
      v_center_kms: c.v_center_kms,
      v_err_kms: null,
      log10_n_cm2: c.log10_n_cm2,
      log_n_err_dex: null,
      b_kms: c.b_kms,
      b_err_kms: null,
      fixed: Boolean(c.fixed),
    }));

    this.uploadLamInputEl.value = data.lambda_rest_a.toFixed(2);
    this.uploadZInputEl.value = data.redshift.toFixed(4);
    this.lineZInputEl.value = data.redshift.toFixed(4);
    this.lineWaveInputEl.value = (data.lambda_rest_a * (1 + data.redshift)).toFixed(2);
    this.contNodesInfoEl.textContent = `${this.continuumNodes.length} PCHIP spline anchor nodes (${data.format})`;

    this.syncHeaderState();
    this.updateCanvasHeader();
    this.renderComponentTable();
    this.renderSummary();
    this.drawCanvas();
    void this.runAod();
  }

  private updateCanvasHeader(): void {
    if (!this.spectrum) return;
    const titleStr =
      this.jointDoublet && this.spectrum.doublet_partner
        ? `${this.spectrum.label} + ${this.spectrum.doublet_partner.label} Å`
        : `${this.spectrum.label} Å`;
    this.canvasTitleEl.innerHTML = formatMathHtml(titleStr);

    const chips: string[] = [];
    if (this.fitResult) {
      chips.push(
        `<span class="vl-chip">${formatMathHtml(`chi^2_nu = ${this.fitResult.chi2_red.toFixed(2)}`)}</span>`,
      );
      chips.push(`<span class="vl-chip">AIC ${this.fitResult.aic.toFixed(1)}</span>`);
      chips.push(`<span class="vl-chip">BIC ${this.fitResult.bic.toFixed(1)}</span>`);
    }
    if (this.aodResult) {
      const cls = this.aodResult.hidden_saturation ? 'vl-chip vl-chip-sat' : 'vl-chip vl-chip-thin';
      chips.push(`<span class="${cls}">${escapeHtml(this.aodResult.diagnostic_label)}</span>`);
    }
    this.metricsStripEl.innerHTML = chips.join('');
  }

  private async runLmFit(): Promise<void> {
    if (!this.spectrum || this.fitting) return;
    if (this.components.length === 0) {
      this.addComponentAt(0);
    }
    this.fitting = true;
    this.fitBtnEl.disabled = true;
    this.setStatus('Running Damped LM Voigt Fit…', 'warn');
    uisfx.play('click');

    const transitions: Array<Record<string, unknown>> = [
      {
        line_id: this.spectrum.line_id,
        label: this.spectrum.label,
        lambda_rest_a: this.spectrum.lambda_rest_a,
        f_osc: this.spectrum.f_osc,
        gamma_s: this.spectrum.gamma_s,
        vel_kms: this.spectrum.vel_kms,
        flux: this.spectrum.flux_norm,
        flux_err: this.spectrum.flux_err,
      },
    ];
    if (this.jointDoublet && this.spectrum.doublet_partner) {
      const p = this.spectrum.doublet_partner;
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
      object_name: this.spectrum.object_name,
      transitions,
      initial_components: this.components.map((c) => ({
        v_center_kms: c.v_center_kms,
        log10_n_cm2: c.log10_n_cm2,
        b_kms: c.b_kms,
        fixed: c.fixed,
      })),
      max_iterations: 80,
    };

    try {
      const resp = await fetch(`${API_BASE}/api/voigt/fit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (!resp.ok) {
        const errJson = (await resp.json().catch(() => ({}))) as { error?: string };
        throw new Error(errJson.error ?? `HTTP ${resp.status}`);
      }
      const fit = (await resp.json()) as VoigtFitApiResponse;
      this.fitResult = fit;
      this.components = fit.components.map((c) => ({
        v_center_kms: c.v_center_kms,
        v_err_kms: c.v_err_kms,
        log10_n_cm2: c.log10_n_cm2,
        log_n_err_dex: c.log_n_err_dex,
        b_kms: c.b_kms,
        b_err_kms: c.b_err_kms,
        fixed: c.fixed_v && c.fixed_log_n && c.fixed_b,
      }));
      const ms = fit.elapsed_ms ? ` (${fit.elapsed_ms.toFixed(1)} ms)` : '';
      this.setStatus(
        `Converged in ${fit.iterations} iters${ms}`,
        fit.converged ? 'ok' : 'warn',
      );
      uisfx.play('select');
      this.updateCanvasHeader();
      this.renderComponentTable();
      this.renderSummary();
      this.drawCanvas();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.setStatus(`Fit failed: ${msg}`, 'warn');
    } finally {
      this.fitting = false;
      this.fitBtnEl.disabled = false;
    }
  }

  private async runAod(): Promise<void> {
    if (!this.spectrum) return;
    this.aodAbortCtrl?.abort();
    const ctrl = new AbortController();
    this.aodAbortCtrl = ctrl;
    const seq = ++this.aodReqSeq;
    const isCurrent = () => seq === this.aodReqSeq && !ctrl.signal.aborted;

    const vMin = this.spectrum.vel_kms[0] ?? -200;
    const vMax = this.spectrum.vel_kms[this.spectrum.vel_kms.length - 1] ?? 200;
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
    try {
      const resp = await fetch(`${API_BASE}/api/voigt/aod`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: ctrl.signal,
      });
      if (!isCurrent()) return;
      if (!resp.ok) {
        const err = (await resp.json().catch(() => null)) as { error?: string } | null;
        if (!isCurrent()) return;
        throw new Error(err?.error ?? `HTTP ${resp.status}`);
      }
      const result = (await resp.json()) as AodApiResponse;
      if (!isCurrent()) return;
      this.aodResult = result;
      this.updateCanvasHeader();
      this.renderSummary();
      this.drawCanvas();
    } catch (err) {
      if (!isCurrent()) return;
      const msg = err instanceof Error ? err.message : String(err);
      this.setStatus(`AOD error: ${msg}`, 'warn');
    } finally {
      if (this.aodAbortCtrl === ctrl) this.aodAbortCtrl = null;
    }
  }

  private scheduleLineIdQuery(): void {
    if (this.lineIdTimer !== null) {
      window.clearTimeout(this.lineIdTimer);
    }
    this.lineIdAbortCtrl?.abort();
    this.lineIdAbortCtrl = null;
    this.lineIdReqSeq++;
    this.lineIdTimer = window.setTimeout(() => {
      this.lineIdTimer = null;
      void this.runLineIdQuery();
    }, 180);
  }

  private async runLineIdQuery(): Promise<void> {
    const obsW = Number(this.lineWaveInputEl.value);
    const z = Number(this.lineZInputEl.value) || 0;
    const tol = Math.max(0.2, Number(this.lineTolInputEl.value) || 8.0);
    this.lineIdAbortCtrl?.abort();
    this.lineIdAbortCtrl = null;
    const seq = ++this.lineIdReqSeq;

    if (!Number.isFinite(obsW) || obsW <= 0) {
      this.lineResultsBodyEl.innerHTML =
        '<tr><td colspan="5" style="color:var(--text-muted)">Enter observed wavelength</td></tr>';
      return;
    }
    const ctrl = new AbortController();
    this.lineIdAbortCtrl = ctrl;
    const isCurrent = () => seq === this.lineIdReqSeq && !ctrl.signal.aborted;
    try {
      const url = `${API_BASE}/api/voigt/line-catalog?obs_wave_a=${encodeURIComponent(obsW)}&z=${encodeURIComponent(z)}&tol_a=${encodeURIComponent(tol)}`;
      const resp = await fetch(url, { signal: ctrl.signal });
      if (!isCurrent()) return;
      if (!resp.ok) {
        const err = (await resp.json().catch(() => null)) as { error?: string } | null;
        if (!isCurrent()) return;
        throw new Error(err?.error ?? `HTTP ${resp.status}`);
      }
      const json = (await resp.json()) as { matches?: LineIdMatch[] };
      if (!isCurrent()) return;
      const matches = (json.matches ?? []).slice(0, 6);
      if (matches.length === 0) {
        this.lineResultsBodyEl.innerHTML =
          '<tr><td colspan="5" style="color:var(--text-muted)">No catalog transition within tolerance</td></tr>';
        return;
      }
      this.lineResultsBodyEl.innerHTML = matches
        .map(
          (m) => `
          <tr>
            <td style="font-weight:600;">${escapeHtml(m.line.label)}</td>
            <td>${m.line.lambda_rest_a.toFixed(2)}</td>
            <td>${m.line.f_osc > 0 ? m.line.f_osc.toFixed(3) : 'em'}</td>
            <td>${m.delta_v_kms >= 0 ? '+' : ''}${m.delta_v_kms.toFixed(0)}</td>
            <td>${m.implied_z.toFixed(4)}</td>
          </tr>
        `,
        )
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
    if (file.size > MAX_VOIGT_UPLOAD_BYTES) {
      const maxMb = (MAX_VOIGT_UPLOAD_BYTES / (1024 * 1024)).toFixed(0);
      const sizeMb = (file.size / (1024 * 1024)).toFixed(1);
      this.setStatus(
        `Upload failed: ${file.name} (${sizeMb} MB) exceeds the ${maxMb} MB 1D spectrum limit`,
        'warn',
      );
      return;
    }
    this.spectrumAbortCtrl?.abort();
    const ctrl = new AbortController();
    this.spectrumAbortCtrl = ctrl;
    const seq = ++this.spectrumReqSeq;
    const isCurrent = () => seq === this.spectrumReqSeq && !ctrl.signal.aborted;

    this.setStatus(`Parsing ${file.name}…`, 'warn');
    const isFits = /\.(fits|fit|fts)$/i.test(file.name);
    const lam = Number(this.uploadLamInputEl.value);
    const z = Number(this.uploadZInputEl.value);
    const payload: Record<string, unknown> = {
      filename: file.name,
      lambda_rest_a: Number.isFinite(lam) && lam > 0 ? lam : undefined,
      redshift: Number.isFinite(z) ? z : undefined,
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
        const err = (await resp.json().catch(() => null)) as { error?: string } | null;
        if (!isCurrent()) return;
        throw new Error(err?.error ?? `HTTP ${resp.status}`);
      }
      const parsed = (await resp.json()) as LoadedSpectrumData;
      if (!isCurrent()) return;
      const opt = this.sourceSelEl.querySelector<HTMLOptionElement>('option[value="uploaded"]');
      if (opt) {
        opt.disabled = false;
        opt.textContent = `Uploaded: ${file.name}`;
      }
      this.sourceSelEl.value = 'uploaded';
      this.applyLoadedSpectrum(parsed);
      this.setStatus(`Uploaded ${file.name} (${parsed.vel_kms.length} px)`, 'ok');
      this.opts.onNotify?.('Loaded 1D spectrum', file.name);
    } catch (err) {
      if (!isCurrent()) return;
      const msg = err instanceof Error ? err.message : String(err);
      this.setStatus(`Upload failed: ${msg}`, 'warn');
    } finally {
      if (this.spectrumAbortCtrl === ctrl) this.spectrumAbortCtrl = null;
    }
  }

  private async applyContinuumSpline(resetFlat: boolean): Promise<void> {
    if (!this.spectrum) return;
    const targetSpectrum = this.spectrum;
    this.spectrumAbortCtrl?.abort();
    const ctrl = new AbortController();
    this.spectrumAbortCtrl = ctrl;
    const seq = ++this.spectrumReqSeq;
    const isCurrent = () =>
      seq === this.spectrumReqSeq && !ctrl.signal.aborted && this.spectrum === targetSpectrum;

    const nodes = resetFlat
      ? [
          { x: targetSpectrum.vel_kms[0] ?? -200, y: 1.0 },
          { x: targetSpectrum.vel_kms[targetSpectrum.vel_kms.length - 1] ?? 200, y: 1.0 },
        ]
      : this.continuumNodes;

    try {
      const resp = await fetch(`${API_BASE}/api/voigt/parse-spectrum`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          vel_kms: targetSpectrum.vel_kms,
          flux_raw: targetSpectrum.flux_raw,
          flux_err: targetSpectrum.flux_err,
          continuum_nodes: nodes,
        }),
        signal: ctrl.signal,
      });
      if (!isCurrent()) return;
      if (!resp.ok) {
        const err = (await resp.json().catch(() => null)) as { error?: string } | null;
        if (!isCurrent()) return;
        throw new Error(err?.error ?? `HTTP ${resp.status}`);
      }
      const norm = (await resp.json()) as {
        continuum: number[];
        flux_norm: number[];
        err_norm: number[];
      };
      if (!isCurrent()) return;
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
      if (this.spectrumAbortCtrl === ctrl) this.spectrumAbortCtrl = null;
    }
  }

  private addComponentAt(velKms: number): void {
    if (this.components.length >= 8) {
      this.opts.onNotify?.('Maximum 8 components reached');
      return;
    }
    let logN = 14.0;
    if (this.spectrum && this.spectrum.vel_kms.length > 0) {
      // Estimate local optical depth near velKms
      let bestIdx = 0;
      let bestDist = Infinity;
      for (let i = 0; i < this.spectrum.vel_kms.length; i++) {
        const d = Math.abs(this.spectrum.vel_kms[i] - velKms);
        if (d < bestDist) {
          bestDist = d;
          bestIdx = i;
        }
      }
      const f = Math.max(0.05, Math.min(0.95, this.spectrum.flux_norm[bestIdx] ?? 0.5));
      const tau = -Math.log(f);
      const lamCm = this.spectrum.lambda_rest_a * 1e-8;
      const nEst = (tau * 18e5) / (SQRT_PI_E2_OVER_MEC * Math.max(1e-4, this.spectrum.f_osc) * lamCm);
      if (Number.isFinite(nEst) && nEst > 1e10) {
        logN = Math.max(11.0, Math.min(20.0, Math.log10(nEst)));
      }
    }
    this.components.push({
      v_center_kms: Number(velKms.toFixed(1)),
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
    const colors = getCompColors();
    this.compCountEl.textContent = `Voigt Components (${this.components.length})`;
    this.compTableBodyEl.innerHTML = this.components
      .map((c, idx) => {
        const color = colors[idx % colors.length];
        const vErrStr =
          c.v_err_kms !== null
            ? c.fixed
              ? 'fixed'
              : `± ${c.v_err_kms.toFixed(2)}`
            : 'unfitted';
        const nErrStr =
          c.log_n_err_dex !== null
            ? c.fixed
              ? 'fixed'
              : `± ${c.log_n_err_dex.toFixed(3)}`
            : 'unfitted';
        const bErrStr =
          c.b_err_kms !== null
            ? c.fixed
              ? 'fixed'
              : `± ${c.b_err_kms.toFixed(2)}`
            : 'unfitted';
        const errCls = c.log_n_err_dex !== null && !c.fixed ? 'vl-err-sub has-fit' : 'vl-err-sub';
        const badgeFg = badgeForegroundForHex(color);
        return `
          <tr data-comp-row="${idx}">
            <td><span class="vl-comp-badge" style="background:${color};color:${badgeFg};">C${idx + 1}</span></td>
            <td>
              <input type="number" step="0.5" class="vl-num-input" data-comp-field="v" data-idx="${idx}" value="${c.v_center_kms.toFixed(1)}" aria-label="Component ${idx + 1} velocity" />
              <span class="${errCls}">${vErrStr}</span>
            </td>
            <td>
              <input type="number" step="0.05" class="vl-num-input" data-comp-field="logn" data-idx="${idx}" value="${c.log10_n_cm2.toFixed(2)}" aria-label="Component ${idx + 1} log N" />
              <span class="${errCls}">${nErrStr}</span>
            </td>
            <td>
              <input type="number" step="0.5" min="1" max="250" class="vl-num-input" data-comp-field="b" data-idx="${idx}" value="${c.b_kms.toFixed(1)}" aria-label="Component ${idx + 1} Doppler b" />
              <span class="${errCls}">${bErrStr}</span>
            </td>
            <td style="text-align:center;padding-top:7px;">
              <input type="checkbox" data-comp-fix="${idx}" ${c.fixed ? 'checked' : ''} aria-label="Fix component ${idx + 1}" />
            </td>
            <td style="padding-top:5px;">
              <button type="button" class="vl-del-btn" data-comp-del="${idx}" title="Remove component ${idx + 1}" aria-label="Remove component ${idx + 1}">${iconSvg('close', 11)}</button>
            </td>
          </tr>
        `;
      })
      .join('');

    this.compTableBodyEl.querySelectorAll<HTMLInputElement>('[data-comp-field]').forEach((inp) => {
      inp.addEventListener('change', () => {
        const idx = Number(inp.dataset.idx);
        const field = inp.dataset.compField;
        const val = Number(inp.value);
        if (!Number.isFinite(val) || !this.components[idx]) return;
        if (field === 'v') this.components[idx].v_center_kms = val;
        if (field === 'logn') this.components[idx].log10_n_cm2 = Math.max(10, Math.min(22.5, val));
        if (field === 'b') this.components[idx].b_kms = Math.max(1, Math.min(250, val));
        this.fitResult = null;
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

  private renderSummary(): void {
    const totLogN = this.fitResult
      ? `${this.fitResult.log10_n_total.toFixed(3)} ± ${this.fitResult.log10_n_total_err.toFixed(3)}`
      : this.components.length > 0
        ? Math.log10(
            this.components.reduce((acc, c) => acc + Math.pow(10, c.log10_n_cm2), 0),
          ).toFixed(2)
        : '--';
    const chiStr = this.fitResult
      ? `${this.fitResult.chi2_red.toFixed(2)} (dof ${this.fitResult.dof})`
      : 'Click Fit LM';
    const aicBic = this.fitResult
      ? `${this.fitResult.aic.toFixed(1)} / ${this.fitResult.bic.toFixed(1)}`
      : '--';
    const aodStr = this.aodResult
      ? `${this.aodResult.strong.log10_n_a.toFixed(2)} ± ${this.aodResult.strong.log10_n_a_err.toFixed(2)}`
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
    `;
  }

  private async copyApjLatex(): Promise<void> {
    if (!this.fitResult) {
      await this.runLmFit();
    }
    if (!this.fitResult) return;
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
          (c, i) => `${i + 1},${c.v_center_kms.toFixed(3)},${c.log10_n_cm2.toFixed(3)},${c.b_kms.toFixed(3)}`,
        ),
      ].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const filename = `voigt_fit_${(this.spectrum?.line_id ?? 'spectrum').toLowerCase()}.csv`;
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
    if (!this.canvasGeom || !this.spectrum) return;
    const rect = this.canvasEl.getBoundingClientRect();
    const px = ev.clientX - rect.left;
    const py = ev.clientY - rect.top;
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
    if (ev) this.onCanvasPointerMove(ev);
  }

  private onCanvasPointerMove(ev: PointerEvent): void {
    if (!this.canvasGeom || !this.spectrum) return;
    const rect = this.canvasEl.getBoundingClientRect();
    const px = ev.clientX - rect.left;
    const g = this.canvasGeom;
    const v = Math.max(g.vMin, Math.min(g.vMax, this.xToVel(px, g)));

    if (this.draggingCompIdx !== null && this.components[this.draggingCompIdx]) {
      this.components[this.draggingCompIdx].v_center_kms = Number(v.toFixed(1));
      this.fitResult = null;
      this.hoverVel = v;
      this.hoverReadoutEl.textContent = `Moving C${this.draggingCompIdx + 1}: v_c = ${v.toFixed(1)} km/s`;
      this.drawCanvas(false);
      return;
    }

    if (px >= g.plotX && px <= g.plotX + g.plotW) {
      this.hoverVel = v;
      const idx = this.nearestVelIndex(this.spectrum.vel_kms, v);
      const fObs = this.spectrum.flux_norm[idx] ?? 1.0;
      const fMod = this.fitResult?.transitions[0]?.model_flux[idx];
      const resSig = this.fitResult?.transitions[0]?.residuals_sigma[idx];
      const naVal = this.aodResult?.strong.na_v[idx];
      const parts = [`v = ${v.toFixed(1)} km/s`, `F = ${fObs.toFixed(3)}`];
      if (fMod !== undefined) parts.push(`Model = ${fMod.toFixed(3)}`);
      if (resSig !== undefined) parts.push(`Res = ${resSig >= 0 ? '+' : ''}${resSig.toFixed(2)}σ`);
      if (naVal !== undefined && naVal > 0) parts.push(`N_a = ${naVal.toExponential(2)}`);
      this.hoverReadoutEl.textContent = parts.join('  |  ');
      this.drawCanvas(true);
    }
  }

  private nearestVelIndex(vel: number[], vq: number): number {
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
    const vMin = vArr[0] ?? -240;
    const vMax = vArr[vArr.length - 1] ?? 240;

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
    const vStep = vSpan > 400 ? 100 : vSpan > 220 ? 50 : 25;
    const xTicks: number[] = [];
    const firstTick = Math.ceil(vMin / vStep) * vStep;
    for (let vt = firstTick; vt <= vMax + 1e-6; vt += vStep) {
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

      const fToY = (f: number) =>
        panel.y + panel.h - ((Math.max(fMin, Math.min(fMax, f)) - fMin) / (fMax - fMin)) * panel.h;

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
          ctx.roundRect(cx - 11, panel.y + 3, 22, 14, 3);
          ctx.fill();
          drawMathText(ctx, `C${ci + 1}`, cx, panel.y + 10, {
            align: 'center',
            baseline: 'middle',
            color: '#ffffff',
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
    const rToY = (r: number) =>
      resY + resH * 0.5 - (Math.max(-rLim, Math.min(rLim, r)) / rLim) * (resH * 0.45);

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
    naMax *= 1.18;
    const naMin = -0.12 * naMax;
    const naScalePow = Math.floor(Math.log10(Math.max(1e9, naMax)));
    const naDiv = Math.pow(10, naScalePow);
    const naToY = (val: number) =>
      aodY + aodH - ((Math.max(naMin, Math.min(naMax, val)) - naMin) / (naMax - naMin)) * aodH;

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
      drawMathText(
        ctx,
        `${s.label}: log N_a = ${s.log10_n_a.toFixed(2)} ± ${s.log10_n_a_err.toFixed(2)}`,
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
        drawMathText(
          ctx,
          `${wk.label}: log N_a = ${wk.log10_n_a.toFixed(2)} ± ${wk.log10_n_a_err.toFixed(2)}`,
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
    this.pointerMoveScheduler.cancel();
    this.pendingPointerEv = null;
    if (this.lineIdTimer !== null) {
      window.clearTimeout(this.lineIdTimer);
      this.lineIdTimer = null;
    }
    this.lineIdAbortCtrl?.abort();
    this.lineIdAbortCtrl = null;
    this.lineIdReqSeq++;
    window.removeEventListener('pointerup', this.onWindowPointerUp);
    window.removeEventListener('keydown', this.onWindowKeyDown);
    this.focusTrap.destroy();
    this.ro?.disconnect();
    this.unsubStore?.();
    this.el.remove();
  }
}
