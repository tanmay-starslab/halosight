import {
  formatPhysicalLength,
  getPhysicalRayBounds,
  unitToKpcFactor,
  type HostedComponentDetail,
  type HostedSightlineMeta,
} from '../api/client';
import { IONS_16 } from '../data/catalog';
import {
  computeKinematics,
  copyTextToClipboard,
  formatLatexTable,
  getIonAtomicLine,
  restWavelengthToVelocity,
  velocityToRestWavelength,
  type KinematicsResult,
} from '../lib/kinematics';
import {
  formatObservedWavelengthA,
  getObservatoryState,
  isInObservatoryBand,
  observedWavelengthA,
  subscribeObservatory,
} from '../lib/observatories';
import { store } from '../state/store';
import type { IonSpectrum, SpectralBand, StudioState, VoigtComponent } from '../types';
import { uisfx } from '../utils/uisfx';

const C_KMS = 299792.458;
const UI_FONT = "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Segoe UI', 'Helvetica Neue', system-ui, sans-serif";

function sanitizeDots(text: string): string {
  return text.replace(/\s*[\u00b7\u2022]\s*/g, ' / ');
}
const FWHM_TO_SIGMA = 1 / 2.35482;
const SIGMA0 = 0.02654008;
const SQPI = Math.sqrt(Math.PI);
const ISQPI = 1 / SQPI;
const LSF_FLOOR = 0.3;
const LSF_HALF = 4;

// Weideman (1994) N=32 Faddeeva rational approximation (matches client.ts & cgs-core)
const WN = 32;
const WL = Math.sqrt(WN / Math.SQRT2);
const WA: Float64Array = (() => {
  const M = 2 * WN;
  const f = new Float64Array(2 * M);
  for (let k = -M + 1; k <= M - 1; k++) {
    const t = WL * Math.tan((k * Math.PI) / M / 2);
    f[k + M] = Math.exp(-t * t) * (WL * WL + t * t);
  }
  f[0] = 0;
  const fs = new Float64Array(2 * M);
  for (let j = 0; j < 2 * M; j++) fs[j] = f[(j + M) % (2 * M)];
  const a = new Float64Array(WN);
  for (let n = 1; n <= WN; n++) {
    let s = 0;
    for (let j = 0; j < 2 * M; j++) s += fs[j] * Math.cos((2 * Math.PI * j * n) / (2 * M));
    a[WN - n] = s / (2 * M);
  }
  return a;
})();

function voigtH(x: number, y: number): number {
  if (Math.abs(x) > 10) {
    const d = x * x + y * y;
    const zr = x / d;
    const zi = -y / d;
    const q2r = zr * zr - zi * zi;
    const q2i = 2 * zr * zi;
    const q4r = q2r * q2r - q2i * q2i;
    const q4i = 2 * q2r * q2i;
    const q6r = q4r * q2r - q4i * q2i;
    const q6i = q4r * q2i + q4i * q2r;
    const q8r = q4r * q4r - q4i * q4i;
    const q8i = 2 * q4r * q4i;
    const sr = 1 + 0.5 * q2r + 0.75 * q4r + 1.875 * q6r + 6.5625 * q8r;
    const si = 0.5 * q2i + 0.75 * q4i + 1.875 * q6i + 6.5625 * q8i;
    const pi = zr * si + zi * sr;
    return -pi * ISQPI;
  }
  const dr = WL + y;
  const di = -x;
  const nr = WL - y;
  const ni = x;
  const den = dr * dr + di * di;
  const Zr = (nr * dr + ni * di) / den;
  const Zi = (ni * dr - nr * di) / den;
  let pr = 0;
  let pi = 0;
  for (let k = 0; k < WN; k++) {
    const tr = pr * Zr - pi * Zi + WA[k];
    const ti = pr * Zi + pi * Zr;
    pr = tr;
    pi = ti;
  }
  const ir = dr / den;
  const ii = -di / den;
  const i2r = ir * ir - ii * ii;
  const i2i = 2 * ir * ii;
  return 2 * (pr * i2r - pi * i2i) + ir * ISQPI;
}

interface AtomicParams {
  lam0A: number;
  fOsc: number;
  gammaS: number;
}

interface DecomposedComponent {
  index: number;
  vCenter: number;
  dv: number | null;
  bDoppler: number;
  db: number | null;
  logN: number;
  dlogN: number | null;
  ewMilliA: number;
  localChi2Red: number;
  isLowerLimit: boolean;
  logNLo: number | null;
  flux: Float32Array;
}

interface ZoomPalette {
  isLight: boolean;
  canvasBg: string;
  panelBg: string;
  borderHairline: string;
  borderStrong: string;
  gridLine: string;
  zeroLine: string;
  textPrimary: string;
  textSecondary: string;
  textMuted: string;
  gold: string;
  accentText: string;
  accentBorder: string;
  accentSoft: string;
  emerald: string;
  obsStepStroke: string;
  obsFillTint: string;
  intrinsicStroke: string;
  modelStroke: string;
  band1Fill: string;
  band1Stroke: string;
  band3Fill: string;
  band3Stroke: string;
  residualStroke: string;
  outlierDot: string;
  zoomBrushFill: string;
  zoomBrushStroke: string;
  caliperFill: string;
  caliperStroke: string;
  caliperHandleFill: string;
  caliperHandleStroke: string;
  caliperLabelBg: string;
  caliperLabelText: string;
  dv90Fill: string;
  dv90Stroke: string;
  dv90Text: string;
  bandColor: Record<SpectralBand, string>;
  compColors: string[];
}

export interface IonVoigtRefitPayload {
  voigtFit: Float32Array;
  components: VoigtComponent[];
  logNTotal: number;
  ewMilliA: number;
  reducedChi2: number;
}

export interface IonZoomContext {
  spec: IonSpectrum;
  hostedMeta: HostedSightlineMeta | null;
  detailComponents: HostedComponentDetail[] | null;
  state: StudioState;
  sourceLabel: string;
  onVoigtRefit?: (ionId: string, updated: IonVoigtRefitPayload) => void;
  /** Optional sibling ion spectra list for zoom-preserving ion blinking. */
  ionList?: ReadonlyArray<IonSpectrum>;
  /** Optional callback triggered when stepping to the previous (-1) or next (+1) ion. */
  onStepIon?: (delta: -1 | 1) => void;
}

interface CanvasLayout {
  w: number;
  h: number;
  plotX: number;
  plotW: number;
  topY: number;
  topH: number;
  botY: number;
  botH: number;
  vMin: number;
  vMax: number;
  fMin: number;
  fMax: number;
  rLim: number;
}

const STYLE_ELEMENT_ID = 'cgs-ion-zoom-styles';

function ensureZoomStyles(): void {
  if (document.getElementById(STYLE_ELEMENT_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ELEMENT_ID;
  style.textContent = `
    .ion-zoom-backdrop {
      position: fixed;
      inset: 0;
      z-index: 120;
      display: none;
      align-items: center;
      justify-content: center;
      padding: 18px;
      background: var(--modal-scrim);
    }
    .ion-zoom-backdrop.open {
      display: flex;
      animation: modal-scrim-in 170ms var(--ease-flow) both;
    }
    .ion-zoom-card {
      width: min(980px, calc(100vw - 32px));
      height: min(760px, calc(100vh - 32px));
      max-height: calc(100vh - 32px);
      display: flex;
      flex-direction: column;
      border-radius: 15px;
      background: var(--bg-glass-strong);
      backdrop-filter: var(--glass-blur);
      -webkit-backdrop-filter: var(--glass-blur);
      border: 1px solid var(--border-strong);
      box-shadow: var(--shadow-modal);
      overflow: hidden;
      color: var(--text-primary);
    }
    .ion-zoom-backdrop.open .ion-zoom-card {
      animation: modal-glass-in 210ms var(--ease-flow) both;
    }
    .ion-zoom-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 9px 14px;
      border-bottom: 1px solid var(--border-hairline);
      background: var(--bg-glass);
      flex-shrink: 0;
    }
    .ion-zoom-head-left {
      display: flex;
      align-items: center;
      gap: 8px;
      min-width: 0;
      flex-wrap: wrap;
    }
    .ion-zoom-title {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      font-size: 13.5px;
      font-weight: 650;
      letter-spacing: -0.015em;
      color: var(--text-primary);
      white-space: nowrap;
    }
    .ion-zoom-blink-group {
      display: inline-flex;
      align-items: center;
      border-radius: 7px;
      border: 1px solid var(--border-strong);
      background: var(--bg-surface-2);
      overflow: hidden;
      flex-shrink: 0;
    }
    .ion-zoom-blink-btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 22px;
      height: 22px;
      padding: 0;
      border: none;
      background: transparent;
      color: var(--text-primary);
      font-size: 15px;
      font-weight: 600;
      line-height: 1;
      cursor: pointer;
      transition: background-color 120ms ease, color 120ms ease;
    }
    .ion-zoom-blink-btn + .ion-zoom-blink-btn {
      border-left: 1px solid var(--border-hairline);
    }
    .ion-zoom-blink-btn:hover:not(:disabled) {
      background: var(--accent-soft);
      color: var(--accent-text);
    }
    .ion-zoom-blink-btn:focus-visible {
      outline: 2px solid var(--focus-ring);
      outline-offset: -2px;
    }
    .ion-zoom-blink-btn:disabled {
      opacity: 0.34;
      cursor: not-allowed;
    }
    [data-theme='light'] .ion-zoom-blink-group {
      background: rgba(255, 255, 255, 0.92);
      border-color: rgba(17, 19, 24, 0.22);
    }
    [data-theme='light'] .ion-zoom-blink-btn {
      color: #111318;
    }
    [data-theme='light'] .ion-zoom-blink-btn:hover:not(:disabled) {
      background: rgba(154, 101, 8, 0.14);
      color: #5c3b00;
    }
    .ion-zoom-dot {
      width: 8px;
      height: 8px;
      border-radius: 50%;
      flex-shrink: 0;
    }
    .ion-zoom-band-pill {
      font-size: 10px;
      font-weight: 600;
      padding: 1.5px 6px;
      border-radius: 999px;
      background: var(--bg-surface-2);
      border: 1px solid var(--border-hairline);
      color: var(--text-secondary);
    }
    .ion-zoom-obs-pill {
      font-size: 10px;
      font-weight: 600;
      padding: 1.5px 6px;
      border-radius: 999px;
      background: var(--accent-soft);
      border: 1px solid var(--accent-border);
      color: var(--accent-text);
      white-space: nowrap;
    }
    .ion-zoom-obs-pill[hidden],
    .ion-zoom-obs-status[hidden] {
      display: none;
    }
    .ion-zoom-obs-status {
      font-size: 9.5px;
      font-weight: 650;
      letter-spacing: 0.02em;
      padding: 1.5px 6px;
      border-radius: 999px;
      white-space: nowrap;
      border: 1px solid var(--border-hairline);
      background: var(--bg-surface-2);
      color: var(--text-muted);
    }
    .ion-zoom-obs-status.is-in {
      background: rgba(74, 222, 128, 0.13);
      border-color: rgba(74, 222, 128, 0.44);
      color: var(--emerald);
    }
    [data-theme='light'] .ion-zoom-obs-status.is-in {
      background: rgba(21, 128, 61, 0.11);
      border-color: rgba(21, 128, 61, 0.38);
      color: #15803d;
    }
    .ion-zoom-obs-status.is-out {
      opacity: 0.78;
    }
    .ion-zoom-sub {
      font-size: 11px;
      color: var(--text-secondary);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .ion-zoom-actions {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-shrink: 0;
    }
    .ion-zoom-subbar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px 10px;
      flex-wrap: wrap;
      padding: 5px 14px;
      border-bottom: 1px solid var(--border-hairline);
      background: var(--bg-canvas);
      font-size: 10.5px;
      color: var(--text-secondary);
      flex-shrink: 0;
    }
    .ion-zoom-metrics {
      display: flex;
      align-items: center;
      gap: 5px 11px;
      flex-wrap: wrap;
    }
    .ion-zoom-metrics strong {
      color: var(--text-primary);
      font-weight: 600;
    }
    .ion-zoom-toggles {
      display: flex;
      align-items: center;
      gap: 5px;
      flex-wrap: wrap;
    }
    .ion-zoom-toggles .segmented {
      height: 22px;
      padding: 1px;
    }
    .ion-zoom-toggles .segmented-btn {
      height: 18px;
      padding: 0 7px;
      font-size: 10px;
      line-height: 1;
    }
    .ion-zoom-card [data-zoom-measure] {
      border-color: var(--border-strong);
      font-weight: 600;
    }
    .ion-zoom-card [data-zoom-measure].active {
      background: rgba(245, 158, 11, 0.20);
      border-color: rgba(251, 191, 36, 0.72);
      color: #fde68a;
    }
    [data-theme='light'] .ion-zoom-card [data-zoom-measure].active {
      background: rgba(217, 119, 6, 0.16);
      border-color: rgba(180, 83, 9, 0.62);
      color: #78350f;
    }
    .ion-zoom-card .ion-zoom-kinematics-strip {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px 12px;
      padding: 5px 14px;
      border-bottom: 1px solid var(--border-hairline);
      background: var(--bg-glass);
      font-size: 11px;
      line-height: 1.3;
      color: var(--text-secondary);
      flex-shrink: 0;
      overflow-x: auto;
      white-space: nowrap;
      scrollbar-width: none;
    }
    .ion-zoom-kin-items {
      display: inline-flex;
      align-items: center;
      gap: 9px;
      white-space: nowrap;
    }
    .ion-zoom-kin-items strong {
      color: var(--text-primary);
      font-weight: 600;
    }
    .ion-zoom-kin-sep {
      display: inline-block;
      width: 1px;
      height: 11px;
      background: var(--border-strong);
      opacity: 0.65;
      flex-shrink: 0;
    }
    .ion-zoom-kin-range {
      font-size: 10.5px;
      color: var(--text-muted);
      white-space: nowrap;
      flex-shrink: 0;
    }
    .ion-zoom-caliper-bar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px 12px;
      padding: 5px 14px;
      border-bottom: 1px solid rgba(251, 191, 36, 0.34);
      background: rgba(245, 158, 11, 0.10);
      font-size: 11px;
      line-height: 1.3;
      color: var(--text-secondary);
      flex-shrink: 0;
      overflow-x: auto;
      white-space: nowrap;
      scrollbar-width: none;
    }
    .ion-zoom-caliper-bar::-webkit-scrollbar {
      display: none;
    }
    .ion-zoom-caliper-bar[hidden] {
      display: none !important;
    }
    [data-theme='light'] .ion-zoom-caliper-bar {
      background: rgba(254, 243, 199, 0.72);
      border-bottom-color: rgba(180, 83, 9, 0.32);
      color: #451a03;
    }
    .ion-zoom-caliper-metrics {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      white-space: nowrap;
    }
    .ion-zoom-caliper-metrics strong {
      color: #fef3c7;
      font-weight: 650;
    }
    [data-theme='light'] .ion-zoom-caliper-metrics strong {
      color: #78350f;
    }
    .ion-zoom-caliper-tag {
      display: inline-flex;
      align-items: center;
      padding: 1px 6px;
      border-radius: 999px;
      font-size: 9.5px;
      font-weight: 700;
      letter-spacing: 0.02em;
      background: rgba(245, 158, 11, 0.22);
      border: 1px solid rgba(251, 191, 36, 0.56);
      color: #fde68a;
    }
    [data-theme='light'] .ion-zoom-caliper-tag {
      background: rgba(217, 119, 6, 0.16);
      border-color: rgba(180, 83, 9, 0.45);
      color: #78350f;
    }
    .ion-zoom-caliper-actions {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      flex-shrink: 0;
    }
    .ion-zoom-caliper-btn {
      height: 21px;
      padding: 0 8px;
      font-size: 10.5px;
      font-weight: 600;
      white-space: nowrap;
    }
    .ion-zoom-caliper-btn.active {
      background: rgba(74, 222, 128, 0.16);
      border-color: rgba(74, 222, 128, 0.52);
      color: var(--emerald);
    }
    [data-theme='light'] .ion-zoom-caliper-btn.active {
      background: rgba(21, 128, 61, 0.14);
      border-color: rgba(21, 128, 61, 0.48);
      color: #14532d;
    }
    .ion-zoom-status-pill {
      padding: 1.5px 7px;
      border-radius: 999px;
      font-size: 10px;
      font-weight: 600;
      background: var(--accent-soft);
      border: 1px solid var(--accent-border);
      color: var(--accent-text);
      white-space: nowrap;
    }
    .ion-zoom-canvas-wrap {
      position: relative;
      flex: 1 1 380px;
      min-height: 270px;
      background: var(--canvas-bg);
      overflow: hidden;
    }
    .ion-zoom-canvas {
      display: block;
      width: 100%;
      height: 100%;
      cursor: crosshair;
    }
    .ion-zoom-canvas.is-measuring {
      cursor: col-resize;
    }
    .ion-zoom-canvas.is-handle-hover {
      cursor: ew-resize;
    }
    .ion-zoom-card .v-sep {
      display: inline-block;
      width: 1px;
      height: 12px;
      background: var(--border-strong);
      opacity: 0.72;
      flex-shrink: 0;
      vertical-align: middle;
    }
    .ion-zoom-hud {
      position: absolute;
      top: 8px;
      right: 12px;
      display: inline-flex;
      align-items: center;
      gap: 8px;
      padding: 4px 10px;
      border-radius: 8px;
      font-size: 11px;
      background: var(--bg-glass-strong);
      backdrop-filter: var(--glass-blur);
      -webkit-backdrop-filter: var(--glass-blur);
      border: 1px solid var(--border-strong);
      box-shadow: var(--shadow-float);
      color: var(--text-primary);
      pointer-events: none;
      opacity: 0;
      transition: opacity 120ms var(--ease-flow);
      white-space: nowrap;
    }
    .ion-zoom-hud.visible {
      opacity: 1;
    }
    .ion-zoom-reset-btn {
      position: absolute;
      top: 8px;
      left: 76px;
      height: 24px;
      padding: 0 9px;
      border-radius: 6px;
      font-size: 11px;
      font-weight: 600;
      background: var(--bg-glass-strong);
      backdrop-filter: var(--glass-blur);
      -webkit-backdrop-filter: var(--glass-blur);
      border: 1px solid var(--accent-border);
      color: var(--accent-text);
      box-shadow: var(--shadow-float);
    }
    .ion-zoom-reset-btn:hover {
      background: var(--accent-soft);
    }
    .ion-zoom-table-section {
      flex: 0 0 auto;
      max-height: 168px;
      display: flex;
      flex-direction: column;
      border-top: 1px solid var(--border-hairline);
      background: var(--bg-glass);
    }
    .ion-zoom-table-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 6px 15px 4px;
      font-size: 11px;
      font-weight: 600;
      letter-spacing: 0.02em;
      color: var(--text-secondary);
    }
    .ion-zoom-table-head [data-slot="table-meta"] {
      font-weight: 450;
      font-size: 10.5px;
      color: var(--text-muted);
    }
    .ion-zoom-table-scroll {
      overflow-y: auto;
      padding: 0 15px 10px;
    }
    .ion-zoom-table {
      width: 100%;
      border-collapse: collapse;
      font-size: 11px;
    }
    .ion-zoom-table th {
      position: sticky;
      top: 0;
      z-index: 2;
      background: var(--bg-surface-solid);
      text-align: right;
      padding: 5px 8px;
      font-size: 9.5px;
      font-weight: 600;
      letter-spacing: 0.04em;
      color: var(--text-muted);
      border-bottom: 1px solid var(--border-strong);
      white-space: nowrap;
    }
    .ion-zoom-table th:first-child,
    .ion-zoom-table td:first-child {
      text-align: left;
    }
    .ion-zoom-table td {
      text-align: right;
      padding: 4.5px 8px;
      border-bottom: 1px solid var(--border-hairline);
      color: var(--text-primary);
      white-space: nowrap;
    }
    .ion-zoom-table tbody tr {
      transition: background-color 110ms ease;
    }
    .ion-zoom-table tbody tr:hover,
    .ion-zoom-table tbody tr.is-hovered {
      background: var(--accent-soft);
    }
    .ion-zoom-table tfoot td {
      font-weight: 600;
      color: var(--accent-text);
      border-top: 1px solid var(--border-strong);
      border-bottom: none;
      background: var(--bg-hover);
    }
    .ion-comp-swatch {
      display: inline-block;
      width: 16px;
      height: 0;
      border-top: 2px dashed currentColor;
      vertical-align: middle;
      margin-right: 6px;
    }
    .ion-sat-tag {
      display: inline-block;
      margin-left: 4px;
      padding: 0.5px 4px;
      border-radius: 3px;
      font-size: 9px;
      font-weight: 600;
      background: var(--accent-soft);
      border: 1px solid var(--accent-border);
      color: var(--accent-text);
    }
    .ion-zoom-btn-busy {
      opacity: 0.72;
      pointer-events: none;
    }
  `;
  document.head.appendChild(style);
}

function getAtomicParams(spec: IonSpectrum): AtomicParams {
  const exact = IONS_16.find((ion) => ion.id === spec.ionId);
  if (exact) {
    return {
      lam0A: Number.isFinite(spec.wavelengthA) && spec.wavelengthA > 0 ? spec.wavelengthA : exact.wavelengthA,
      fOsc: exact.fOsc,
      gammaS: exact.gamma,
    };
  }
  const ionKey = spec.label.split(/\s+/)[0] || spec.ionId.split('_')[0];
  const byIon = IONS_16.find((ion) => ion.ion.toLowerCase() === ionKey.toLowerCase());
  if (byIon) {
    return {
      lam0A: Number.isFinite(spec.wavelengthA) && spec.wavelengthA > 0 ? spec.wavelengthA : byIon.wavelengthA,
      fOsc: byIon.fOsc,
      gammaS: byIon.gamma,
    };
  }
  return {
    lam0A: Number.isFinite(spec.wavelengthA) && spec.wavelengthA > 0 ? spec.wavelengthA : 1215.67,
    fOsc: 0.25,
    gammaS: 3e8,
  };
}

function readZoomPalette(isLight: boolean): ZoomPalette {
  const cs = getComputedStyle(document.documentElement);
  const css = (name: string, fallback: string) => cs.getPropertyValue(name).trim() || fallback;

  return {
    isLight,
    canvasBg: css('--canvas-bg', isLight ? '#ebebe5' : '#07080b'),
    panelBg: isLight ? '#ffffff' : '#101218',
    borderHairline: css('--border-hairline', isLight ? 'rgba(17,19,24,0.13)' : 'rgba(255,255,255,0.085)'),
    borderStrong: css('--border-strong', isLight ? 'rgba(17,19,24,0.25)' : 'rgba(255,255,255,0.165)'),
    gridLine: css('--grid-line', isLight ? 'rgba(17,19,24,0.085)' : 'rgba(255,255,255,0.065)'),
    zeroLine: isLight ? 'rgba(17,19,24,0.26)' : 'rgba(255,255,255,0.20)',
    textPrimary: css('--text-primary', isLight ? '#111318' : '#f4f5f7'),
    textSecondary: css('--text-secondary', isLight ? '#2c303a' : '#b0b5c0'),
    textMuted: css('--text-muted', isLight ? '#3f4450' : '#7f8696'),
    gold: css('--gold', isLight ? '#9a6508' : '#dca843'),
    accentText: css('--accent-text', isLight ? '#5c3b00' : '#f0cb78'),
    accentBorder: css('--accent-border', isLight ? 'rgba(154,101,8,0.50)' : 'rgba(217,164,65,0.44)'),
    accentSoft: css('--accent-soft', isLight ? 'rgba(154,101,8,0.14)' : 'rgba(217,164,65,0.145)'),
    emerald: css('--emerald', isLight ? '#15803d' : '#4ade80'),
    obsStepStroke: isLight ? 'rgba(24, 28, 38, 0.84)' : 'rgba(226, 232, 240, 0.78)',
    obsFillTint: isLight ? 'rgba(24, 28, 38, 0.045)' : 'rgba(226, 232, 240, 0.04)',
    intrinsicStroke: isLight ? 'rgba(82, 88, 102, 0.50)' : 'rgba(148, 163, 184, 0.44)',
    modelStroke: isLight ? '#b45309' : '#f0b94b',
    band1Fill: isLight ? 'rgba(21, 128, 61, 0.11)' : 'rgba(74, 222, 128, 0.10)',
    band1Stroke: isLight ? 'rgba(21, 128, 61, 0.48)' : 'rgba(74, 222, 128, 0.44)',
    band3Fill: isLight ? 'rgba(180, 83, 9, 0.055)' : 'rgba(245, 158, 11, 0.055)',
    band3Stroke: isLight ? 'rgba(180, 83, 9, 0.42)' : 'rgba(245, 158, 11, 0.38)',
    residualStroke: isLight ? 'rgba(24, 28, 38, 0.80)' : 'rgba(203, 213, 225, 0.78)',
    outlierDot: isLight ? '#dc2626' : '#fb7185',
    zoomBrushFill: isLight ? 'rgba(154, 101, 8, 0.14)' : 'rgba(220, 168, 67, 0.15)',
    zoomBrushStroke: isLight ? 'rgba(154, 101, 8, 0.65)' : 'rgba(220, 168, 67, 0.65)',
    caliperFill: isLight ? 'rgba(217, 119, 6, 0.15)' : 'rgba(245, 158, 11, 0.17)',
    caliperStroke: isLight ? 'rgba(180, 83, 9, 0.92)' : 'rgba(251, 191, 36, 0.94)',
    caliperHandleFill: isLight ? '#b45309' : '#fbbf24',
    caliperHandleStroke: isLight ? '#ffffff' : '#0b0d12',
    caliperLabelBg: isLight ? 'rgba(255, 251, 235, 0.96)' : 'rgba(20, 16, 7, 0.92)',
    caliperLabelText: isLight ? '#78350f' : '#fde68a',
    dv90Fill: isLight ? 'rgba(3, 105, 161, 0.085)' : 'rgba(56, 189, 248, 0.095)',
    dv90Stroke: isLight ? 'rgba(3, 105, 161, 0.60)' : 'rgba(56, 189, 248, 0.62)',
    dv90Text: isLight ? '#0369a1' : '#38bdf8',
    bandColor: isLight
      ? { UV: '#0369a1', EUV: '#6d28d9', 'X-ray': '#b45309' }
      : { UV: '#38bdf8', EUV: '#c084fc', 'X-ray': '#f59e0b' },
    compColors: isLight
      ? ['#0284c7', '#db2777', '#7c3aed', '#0d9488', '#ea580c', '#2563eb', '#65a30d', '#be123c']
      : ['#38bdf8', '#fb7185', '#c084fc', '#2dd4bf', '#fb923c', '#60a5fa', '#a3e635', '#f472b6'],
  };
}

function convolveFineToGrid(
  vOut: Float32Array,
  fineFlux: Float64Array,
  u0: number,
  du: number,
  R: number,
): Float32Array {
  const n = fineFlux.length;
  const m = vOut.length;
  const out = new Float32Array(m);
  if (n === 0) {
    out.fill(1);
    return out;
  }
  const vLast = u0 + (n - 1) * du;
  if (!(R > 0) || !Number.isFinite(R)) {
    for (let k = 0; k < m; k++) {
      const x = vOut[k];
      if (x < u0 || x > vLast) {
        out[k] = 1;
        continue;
      }
      const fIdx = (x - u0) / du;
      const j = Math.max(0, Math.min(n - 2, Math.floor(fIdx)));
      const t = Math.max(0, Math.min(1, fIdx - j));
      out[k] = n === 1 ? fineFlux[0] : fineFlux[j] + (fineFlux[j + 1] - fineFlux[j]) * t;
    }
    return out;
  }

  const sig = (C_KMS / R) * FWHM_TO_SIGMA;
  const s = Math.max(sig, LSF_FLOOR * du);
  const h = Math.max(1, Math.min(500, Math.ceil((LSF_HALF * s) / du)));
  const inv2s2 = 0.5 / (s * s);

  for (let k = 0; k < m; k++) {
    const x = vOut[k];
    if (x < u0 || x > vLast) {
      out[k] = 1;
      continue;
    }
    const jc = Math.floor((x - u0) / du + 0.5);
    let acc = 0;
    let wSum = 0;
    for (let j = jc - h; j <= jc + h; j++) {
      const dv = x - (u0 + j * du);
      const w = Math.exp(-dv * dv * inv2s2);
      const idx = j < 0 ? 0 : j > n - 1 ? n - 1 : j;
      acc += w * fineFlux[idx];
      wSum += w;
    }
    out[k] = wSum > 0 ? acc / wSum : 1;
  }
  return out;
}

function evaluateComponentsOnGrid(
  vGrid: Float32Array,
  atom: AtomicParams,
  comps: VoigtComponent[],
  R: number,
): {
  composite: Float32Array;
  perCompFlux: Float32Array[];
  perCompEwMa: number[];
} {
  const m = vGrid.length;
  if (m === 0) {
    return { composite: new Float32Array(0), perCompFlux: [], perCompEwMa: [] };
  }
  const vStart = vGrid[0];
  const vEnd = vGrid[m - 1];
  const padV = Math.max(65, (C_KMS / Math.max(300, R)) * 3.0);
  const fineMin = vStart - padV;
  const fineMax = vEnd + padV;
  const fineDu = Math.max(0.5, Math.min(1.8, (fineMax - fineMin) / 1800));
  const nFine = Math.max(2, Math.min(4001, Math.ceil((fineMax - fineMin) / fineDu) + 1));
  const actualDu = (fineMax - fineMin) / (nFine - 1);

  const lamCm = atom.lam0A * 1e-8;
  const kTau = (SIGMA0 * atom.fOsc * lamCm) / (SQPI * 1e5);
  const a0 = (atom.gammaS * lamCm) / (4 * Math.PI * 1e5);

  const totalTau = new Float64Array(nFine);
  const perCompFlux: Float32Array[] = [];
  const perCompEwMa: number[] = [];

  for (const c of comps) {
    const compFineFlux = new Float64Array(nFine);
    if (!(c.bDoppler > 0) || !Number.isFinite(c.logN) || !Number.isFinite(c.vCenter)) {
      compFineFlux.fill(1);
      perCompFlux.push(new Float32Array(m).fill(1));
      perCompEwMa.push(0);
      continue;
    }
    const A = kTau * Math.pow(10, Math.max(8, Math.min(22, c.logN)));
    const b = Math.max(2, Math.min(350, c.bDoppler));
    const a = a0 / b;
    const ib = 1 / b;
    const wingC = A * a * ISQPI * ib;
    let ewKmS = 0;

    for (let i = 0; i < nFine; i++) {
      const v = fineMin + i * actualDu;
      const x = (v - c.vCenter) * ib;
      let t = 0;
      if (!(Math.abs(x) > 16 && a < 0.05 && wingC < 1e-8 * x * x)) {
        t = A * voigtH(x, a) * ib;
      }
      totalTau[i] += t;
      const f = Math.exp(-Math.min(80, t));
      compFineFlux[i] = f;
      if (v >= vStart && v <= vEnd) {
        ewKmS += (1 - f) * actualDu;
      }
    }

    perCompFlux.push(convolveFineToGrid(vGrid, compFineFlux, fineMin, actualDu, R));
    perCompEwMa.push(Math.max(0, (ewKmS / C_KMS) * atom.lam0A * 1000));
  }

  const totalFineFlux = new Float64Array(nFine);
  for (let i = 0; i < nFine; i++) {
    totalFineFlux[i] = Math.exp(-Math.min(80, totalTau[i]));
  }
  const composite = convolveFineToGrid(vGrid, totalFineFlux, fineMin, actualDu, R);
  return { composite, perCompFlux, perCompEwMa };
}

/**
 * Fast exact-Faddeeva multi-component Voigt fitter matching `crates/cgs-core/src/voigt.rs`,
 * upgraded with residual-driven component discovery + multi-scale coordinate descent.
 */
function runLiveVoigtFitter(
  vGrid: Float32Array,
  fluxObs: Float32Array,
  sigmaNoise: number,
  atom: AtomicParams,
  R: number,
  maxComponents = 7,
): {
  components: VoigtComponent[];
  modelFlux: Float32Array;
  reducedChi2: number;
} {
  const n = vGrid.length;
  if (n < 5) {
    return { components: [], modelFlux: new Float32Array(fluxObs), reducedChi2: 0 };
  }

  const dv = Math.abs(vGrid[n - 1] - vGrid[0]) / Math.max(1, n - 1);
  const sigLsf = (C_KMS / Math.max(300, R)) * FWHM_TO_SIGMA;
  const fwhmLsf = sigLsf * 2.35482;
  const lamCm = atom.lam0A * 1e-8;
  const kTau = (SIGMA0 * atom.fOsc * lamCm) / (SQPI * 1e5);
  const a0 = (atom.gammaS * lamCm) / (4 * Math.PI * 1e5);
  const sigSafe = Math.max(0.005, sigmaNoise);

  // Precompute discrete Gaussian LSF kernel directly on vGrid for rapid optimization sweeps
  const halfK = sigLsf > 0.25 * dv ? Math.min(80, Math.ceil((3.5 * sigLsf) / Math.max(0.25, dv))) : 0;
  const kernel = new Float64Array(halfK * 2 + 1);
  if (halfK > 0) {
    let kSum = 0;
    const inv2s2 = 0.5 / (sigLsf * sigLsf);
    for (let j = -halfK; j <= halfK; j++) {
      const w = Math.exp(-(j * dv) * (j * dv) * inv2s2);
      kernel[j + halfK] = w;
      kSum += w;
    }
    for (let j = 0; j < kernel.length; j++) kernel[j] /= kSum;
  } else {
    kernel[0] = 1;
  }

  const tauBuf = new Float64Array(n);
  const rawFluxBuf = new Float64Array(n);

  const evalFastChi2 = (comps: VoigtComponent[]): { chi2: number; model: Float32Array } => {
    tauBuf.fill(0);
    for (const c of comps) {
      const b = Math.max(3, Math.min(260, c.bDoppler));
      const A = kTau * Math.pow(10, Math.max(9.0, Math.min(21.5, c.logN)));
      const a = a0 / b;
      const ib = 1 / b;
      const wingC = A * a * ISQPI * ib;
      for (let i = 0; i < n; i++) {
        const x = (vGrid[i] - c.vCenter) * ib;
        if (Math.abs(x) > 15 && a < 0.05 && wingC < 1e-7 * x * x) continue;
        tauBuf[i] += A * voigtH(x, a) * ib;
      }
    }
    for (let i = 0; i < n; i++) {
      rawFluxBuf[i] = Math.exp(-Math.min(80, tauBuf[i]));
    }
    const model = new Float32Array(n);
    if (halfK === 0) {
      for (let i = 0; i < n; i++) model[i] = rawFluxBuf[i];
    } else {
      for (let i = 0; i < n; i++) {
        let acc = 0;
        for (let j = -halfK; j <= halfK; j++) {
          const idx = i + j < 0 ? 0 : i + j >= n ? n - 1 : i + j;
          acc += kernel[j + halfK] * rawFluxBuf[idx];
        }
        model[i] = acc;
      }
    }
    let chi2 = 0;
    for (let i = 0; i < n; i++) {
      const r = (fluxObs[i] - model[i]) / sigSafe;
      chi2 += r * r;
    }
    return { chi2, model };
  };

  // 1. Apparent optical depth peak detection (5-pixel boxcar smoothed)
  const tauRaw = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    tauRaw[i] = -Math.log(Math.max(0.005, Math.min(1.0, fluxObs[i])));
  }
  const tauSmooth = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const i0 = Math.max(0, i - 2);
    const i1 = Math.min(n - 1, i + 2);
    let s = 0;
    for (let j = i0; j <= i1; j++) s += tauRaw[j];
    tauSmooth[i] = s / (i1 - i0 + 1);
  }

  const thresh = Math.max(3.2 * sigSafe, 0.085);
  const peaks: Array<{ idx: number; tau: number }> = [];
  for (let i = 2; i < n - 2; i++) {
    const val = tauSmooth[i];
    if (
      val > thresh &&
      val >= tauSmooth[i - 1] &&
      val >= tauSmooth[i + 1] &&
      val >= tauSmooth[i - 2] &&
      val >= tauSmooth[i + 2]
    ) {
      peaks.push({ idx: i, tau: val });
    }
  }
  peaks.sort((a, b) => b.tau - a.tau);

  // Fallback single weakest trough if line is subtle but present
  if (peaks.length === 0) {
    let bestIdx = -1;
    let bestTau = Math.max(1.8 * sigSafe, 0.04);
    for (let i = 2; i < n - 2; i++) {
      if (tauSmooth[i] > bestTau) {
        bestTau = tauSmooth[i];
        bestIdx = i;
      }
    }
    if (bestIdx >= 0) peaks.push({ idx: bestIdx, tau: bestTau });
  }

  const minSep = Math.max(14, 0.65 * fwhmLsf);
  const comps: VoigtComponent[] = [];
  for (const p of peaks) {
    const vc = vGrid[p.idx];
    if (comps.some((c) => Math.abs(c.vCenter - vc) < minSep)) continue;
    // Estimate local FWHM from half-max crossing
    let left = p.idx;
    while (left > 0 && tauSmooth[left] > p.tau * 0.5) left--;
    let right = p.idx;
    while (right < n - 1 && tauSmooth[right] > p.tau * 0.5) right++;
    const estFwhm = Math.max(dv * 2, (right - left) * dv);
    const bDeconv = Math.sqrt(Math.max(36, (estFwhm * estFwhm - fwhmLsf * fwhmLsf) / (1.665 * 1.665)));
    const bInit = Math.max(8, Math.min(95, bDeconv));
    const nInit = Math.max(1e10, (p.tau * bInit) / Math.max(1e-24, kTau));
    comps.push({
      vCenter: vc,
      bDoppler: bInit,
      logN: Math.max(10.0, Math.min(20.5, Math.log10(nInit))),
    });
    if (comps.length >= Math.min(5, maxComponents)) break;
  }

  if (comps.length === 0) {
    const ones = new Float32Array(n).fill(1);
    let c2 = 0;
    for (let i = 0; i < n; i++) {
      const r = (fluxObs[i] - 1) / sigSafe;
      c2 += r * r;
    }
    return { components: [], modelFlux: ones, reducedChi2: c2 / Math.max(1, n) };
  }

  const refine = (scales: number[]) => {
    let best = evalFastChi2(comps);
    for (const scale of scales) {
      const dn = 0.36 * scale;
      const db = Math.max(1.2, 12.0 * scale);
      const dvStep = Math.max(0.8, Math.max(12.0, fwhmLsf * 0.65) * scale);
      for (let k = 0; k < comps.length; k++) {
        // logN
        for (const dir of [-1, 1]) {
          const orig = comps[k].logN;
          comps[k].logN = Math.max(9.5, Math.min(21.5, orig + dir * dn));
          const trial = evalFastChi2(comps);
          if (trial.chi2 < best.chi2) best = trial;
          else comps[k].logN = orig;
        }
        // bDoppler
        for (const dir of [-1, 1]) {
          const orig = comps[k].bDoppler;
          comps[k].bDoppler = Math.max(3.0, Math.min(240.0, orig + dir * db));
          const trial = evalFastChi2(comps);
          if (trial.chi2 < best.chi2) best = trial;
          else comps[k].bDoppler = orig;
        }
        // vCenter
        for (const dir of [-1, 1]) {
          const orig = comps[k].vCenter;
          comps[k].vCenter = Math.max(vGrid[0], Math.min(vGrid[n - 1], orig + dir * dvStep));
          const trial = evalFastChi2(comps);
          if (trial.chi2 < best.chi2) best = trial;
          else comps[k].vCenter = orig;
        }
      }
    }
    return best;
  };

  let best = refine([1.0, 0.55, 0.28, 0.14, 0.06]);

  // 2. Residual-driven component discovery (up to 2 extra components if significant >3.2σ deficit remains)
  for (let extra = 0; extra < 2 && comps.length < maxComponents; extra++) {
    let worstIdx = -1;
    let worstDeficit = 3.2;
    for (let i = 2; i < n - 2; i++) {
      // 3-pixel averaged positive absorption deficit (model > obs)
      const def =
        ((best.model[i - 1] - fluxObs[i - 1]) +
          (best.model[i] - fluxObs[i]) +
          (best.model[i + 1] - fluxObs[i + 1])) /
        (3 * sigSafe);
      if (def > worstDeficit) {
        const vc = vGrid[i];
        if (!comps.some((c) => Math.abs(c.vCenter - vc) < minSep * 0.8)) {
          worstDeficit = def;
          worstIdx = i;
        }
      }
    }
    if (worstIdx < 0) break;
    const bNew = Math.max(10, Math.min(40, fwhmLsf * 0.75 + 10));
    const tauDef = Math.max(0.08, -Math.log(Math.max(0.02, fluxObs[worstIdx] / Math.max(0.05, best.model[worstIdx]))));
    const nNew = Math.max(1e10, (tauDef * bNew) / Math.max(1e-24, kTau));
    comps.push({
      vCenter: vGrid[worstIdx],
      bDoppler: bNew,
      logN: Math.max(10.0, Math.min(19.5, Math.log10(nNew))),
    });
    const prevChi2 = best.chi2;
    const after = refine([0.65, 0.3, 0.12, 0.04]);
    // Keep only if BIC-like improvement is substantial (delta chi2 > 14)
    if (prevChi2 - after.chi2 > 14) {
      best = after;
    } else {
      comps.pop();
      break;
    }
  }

  // Final fine polish and sort blue-to-red by velocity
  comps.sort((a, b) => a.vCenter - b.vCenter);
  best = refine([0.08, 0.03]);

  // Evaluate final composite on fine oversampled grid for publication-grade fidelity
  const exactEval = evaluateComponentsOnGrid(vGrid, atom, comps, R);
  let exactChi2 = 0;
  for (let i = 0; i < n; i++) {
    const r = (fluxObs[i] - exactEval.composite[i]) / sigSafe;
    exactChi2 += r * r;
  }
  const dof = Math.max(1, n - 3 * comps.length);

  return {
    components: comps,
    modelFlux: exactEval.composite,
    reducedChi2: exactChi2 / dof,
  };
}

function chooseNiceStep(span: number, targetTicks: number): number {
  const raw = Math.max(1, span / Math.max(2, targetTicks));
  const candidates = [5, 10, 20, 25, 50, 100, 150, 200, 250, 300, 500, 750, 1000];
  for (const c of candidates) {
    if (c >= raw) return c;
  }
  return Math.ceil(raw / 500) * 500;
}

function chooseNiceWaveStep(span: number, targetTicks: number): { step: number; decimals: number } {
  const safeSpan = Math.max(1e-6, span);
  const raw = safeSpan / Math.max(2, targetTicks);
  const exp = Math.floor(Math.log10(raw));
  const mag = Math.pow(10, exp);
  const norm = raw / mag;
  const mult = norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 2.5 ? 2.5 : norm <= 5 ? 5 : 10;
  const step = mult * mag;
  const baseDec =
    step >= 10
      ? 0
      : Math.max(0, Math.min(4, Math.ceil(-Math.log10(step) - 1e-9) + (mult === 2.5 ? 1 : 0)));
  const decimals = Math.max(step < 5 ? 1 : 0, baseDec);
  return { step, decimals };
}

function drawStepsMid(
  ctx: CanvasRenderingContext2D,
  xs: Float64Array,
  ys: Float64Array,
  count: number,
  clipLeft: number,
  clipRight: number,
): void {
  if (count === 0) return;
  if (count === 1) {
    ctx.beginPath();
    ctx.moveTo(xs[0] - 2, ys[0]);
    ctx.lineTo(xs[0] + 2, ys[0]);
    ctx.stroke();
    return;
  }

  ctx.beginPath();
  let started = false;
  for (let i = 0; i < count; i++) {
    const xPrev = i === 0 ? xs[0] - (xs[1] - xs[0]) * 0.5 : (xs[i - 1] + xs[i]) * 0.5;
    const xNext = i === count - 1 ? xs[i] + (xs[i] - xs[i - 1]) * 0.5 : (xs[i] + xs[i + 1]) * 0.5;
    if (xNext < clipLeft || xPrev > clipRight) continue;
    const y = ys[i];
    if (!started) {
      ctx.moveTo(xPrev, y);
      started = true;
    } else {
      ctx.lineTo(xPrev, y);
    }
    ctx.lineTo(xNext, y);
  }
  if (started) ctx.stroke();
}

function formatSignedVelocity(v: number, decimals: number): string {
  const rounded = Number(v.toFixed(decimals));
  const safe = Object.is(rounded, -0) ? 0 : rounded;
  return `${safe >= 0 ? '+' : ''}${safe.toFixed(decimals)}`;
}

function sampleFluxAtVelocity(
  vArr: ArrayLike<number>,
  fArr: ArrayLike<number>,
  n: number,
  targetV: number,
): number {
  if (n === 0) return 1;
  if (n === 1 || targetV <= vArr[0]) return fArr[0];
  if (targetV >= vArr[n - 1]) return fArr[n - 1];
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (vArr[mid] <= targetV) lo = mid;
    else hi = mid;
  }
  const span = vArr[hi] - vArr[lo];
  const t = span > 0 ? Math.max(0, Math.min(1, (targetV - vArr[lo]) / span)) : 0;
  return fArr[lo] + (fArr[hi] - fArr[lo]) * t;
}

function sliceSpectrumWindow(
  vArr: ArrayLike<number>,
  fArr: ArrayLike<number>,
  vMin: number,
  vMax: number,
): { vSlice: number[]; fSlice: number[] } {
  const n = Math.min(vArr.length, fArr.length);
  if (n < 2) return { vSlice: [], fSlice: [] };
  const isDesc = vArr[n - 1] < vArr[0];
  const vAsc = isDesc ? Array.from({ length: n }, (_, i) => vArr[n - 1 - i]) : vArr;
  const fAsc = isDesc ? Array.from({ length: n }, (_, i) => fArr[n - 1 - i]) : fArr;

  const lo = Math.max(vAsc[0], Math.min(vAsc[n - 1], Math.min(vMin, vMax)));
  const hi = Math.max(vAsc[0], Math.min(vAsc[n - 1], Math.max(vMin, vMax)));
  if (!(hi > lo)) return { vSlice: [], fSlice: [] };

  const vSlice: number[] = [lo];
  const fSlice: number[] = [sampleFluxAtVelocity(vAsc, fAsc, n, lo)];
  for (let i = 0; i < n; i++) {
    const vi = vAsc[i];
    if (vi > lo && vi < hi) {
      vSlice.push(vi);
      fSlice.push(fAsc[i]);
    }
  }
  vSlice.push(hi);
  fSlice.push(sampleFluxAtVelocity(vAsc, fAsc, n, hi));
  return { vSlice, fSlice };
}

export class IonZoomModal {
  readonly el: HTMLElement;
  private cardEl!: HTMLElement;
  private titleDotEl!: HTMLElement;
  private titleLabelEl!: HTMLElement;
  private prevIonBtn!: HTMLButtonElement;
  private nextIonBtn!: HTMLButtonElement;
  private bandPillEl!: HTMLElement;
  private obsWavePillEl!: HTMLElement;
  private obsStatusPillEl!: HTMLElement;
  private subtitleEl!: HTMLElement;
  private metricsEl!: HTMLElement;
  private kinematicsEl!: HTMLElement;
  private caliperBarEl!: HTMLElement;
  private caliperMetricsEl!: HTMLElement;
  private copyCaliperBtn!: HTMLButtonElement;
  private clearCaliperBtn!: HTMLButtonElement;
  private measureBtn!: HTMLButtonElement;
  private statusPillEl!: HTMLElement;
  private refitBtn!: HTMLButtonElement;
  private copyLatexBtn!: HTMLButtonElement;
  private canvasWrap!: HTMLElement;
  private canvas!: HTMLCanvasElement;
  private ctx!: CanvasRenderingContext2D;
  private hudEl!: HTMLElement;
  private resetZoomBtn!: HTMLButtonElement;
  private tableMetaEl!: HTMLElement;
  private tableBodyEl!: HTMLElement;
  private tableFootEl!: HTMLElement;

  private openState = false;
  private context: IonZoomContext | null = null;
  private ionList: IonSpectrum[] = [];
  private activeModelFlux: Float32Array = new Float32Array(0);
  private residualsNorm: Float32Array = new Float32Array(0);
  private decomposed: DecomposedComponent[] = [];
  private activeKinematics: KinematicsResult | null = null;
  private caliperWindow: [number, number] | null = null;
  private caliperKinematics: KinematicsResult | null = null;
  private measureMode = false;
  private preserveViewUntil = 0;
  private globalChi2Red = 0;
  private activeLogNTotal = 0;
  private activeEwMilliA = 0;
  private activeR = 18000;
  private activeSigma = 0.04;
  private fitSourceBadge = 'Catalog Fit';

  private xAxisMode: 'vel' | 'wave' = 'vel';
  private copyResetTimer: number | null = null;
  private caliperCopyResetTimer: number | null = null;

  private showObs = true;
  private showIntrinsic = true;
  private showModel = true;
  private showComponents = true;

  private zoomRange: [number, number] | null = null;
  private hoverVel: number | null = null;
  private hoveredCompIdx: number | null = null;
  private dragStartX: number | null = null;
  private dragCurX: number | null = null;
  private dragMode: 'zoom' | 'caliper' | null = null;
  private dragAnchorVel: number | null = null;
  private lastLayout: CanvasLayout | null = null;
  private lastHighlightSentAt = 0;

  private ro: ResizeObserver | null = null;
  private unsubscribeStore: () => void;
  private unsubscribeObservatory: () => void;
  private onKeyDownBound: (e: KeyboardEvent) => void;

  constructor() {
    ensureZoomStyles();
    this.el = document.createElement('div');
    this.el.className = 'ion-zoom-backdrop';
    this.el.setAttribute('aria-hidden', 'true');
    this.renderShell();
    this.onKeyDownBound = (e: KeyboardEvent) => this.handleKeyDown(e);
    window.addEventListener('keydown', this.onKeyDownBound);

    this.unsubscribeStore = store.subscribe((state, changed) => {
      if (!this.openState) return;
      if (changed.has('theme') && this.context) {
        this.context = { ...this.context, state };
        this.recomputeActiveKinematics();
        this.recomputeCaliperKinematics();
        this.syncHeaderAndTable();
        this.draw();
      }
    });

    this.unsubscribeObservatory = subscribeObservatory(() => {
      if (!this.openState || !this.context) return;
      this.syncHeaderAndTable();
    });
  }

  isOpen(): boolean {
    return this.openState;
  }

  setIonList(ions: ReadonlyArray<IonSpectrum>): void {
    this.ionList = [...ions];
    if (this.openState) {
      this.syncBlinkControls();
    }
  }

  getZoomRange(): [number, number] | null {
    return this.zoomRange ? [this.zoomRange[0], this.zoomRange[1]] : null;
  }

  getMeasureMode(): boolean {
    return this.measureMode;
  }

  setMeasureMode(active: boolean): void {
    this.measureMode = Boolean(active);
    this.measureBtn.classList.toggle('active', this.measureMode);
    this.measureBtn.setAttribute('aria-pressed', String(this.measureMode));
    this.canvas.classList.toggle('is-measuring', this.measureMode);
    if (!this.measureMode) {
      this.canvas.classList.remove('is-handle-hover');
    }
  }

  getCaliperWindow(): [number, number] | null {
    return this.caliperWindow ? [this.caliperWindow[0], this.caliperWindow[1]] : null;
  }

  getCaliperKinematics(): KinematicsResult | null {
    return this.caliperKinematics ? { ...this.caliperKinematics } : null;
  }

  setCaliperWindow(range: [number, number] | null): void {
    if (!range) {
      this.clearCaliper();
      return;
    }
    const a = Number(range[0]);
    const b = Number(range[1]);
    if (!Number.isFinite(a) || !Number.isFinite(b) || Math.abs(b - a) < 1e-6) {
      return;
    }
    this.caliperWindow = a <= b ? [a, b] : [b, a];
    this.recomputeCaliperKinematics();
    this.syncCaliperReadout();
    if (this.openState) {
      this.draw();
    }
  }

  clearCaliper(): void {
    this.caliperWindow = null;
    this.caliperKinematics = null;
    this.canvas.classList.remove('is-handle-hover');
    this.syncCaliperReadout();
    if (this.openState) {
      this.draw();
    }
  }

  stepIon(delta: -1 | 1): boolean {
    if (!this.openState || !this.context) return false;
    const list = this.ionList;
    const hasList = list.length > 1;
    const onStep = this.context.onStepIon;
    if (!hasList && !onStep) return false;

    this.preserveViewUntil = performance.now() + 300;
    uisfx.play('select');

    if (hasList) {
      const curIdx = list.findIndex((s) => s.ionId === this.context!.spec.ionId);
      const baseIdx = curIdx >= 0 ? curIdx : 0;
      const nextIdx = (baseIdx + delta + list.length) % list.length;
      const nextSpec = list[nextIdx];
      const nextDetails = this.context.hostedMeta?.componentsByIonId[nextSpec.ionId] ?? null;

      this.context = {
        ...this.context,
        spec: nextSpec,
        detailComponents: nextDetails,
      };
      this.hoveredCompIdx = null;
      this.fitSourceBadge =
        nextDetails && nextDetails.length > 0
          ? 'Catalog Voigt Fit'
          : nextSpec.components.length > 0
            ? 'Voigt Model'
            : 'LSF Profile';

      this.rebuildDecompositionFromContext();
      this.syncHeaderAndTable();
      if (this.hoverVel !== null) {
        this.updateHoverHud(this.hoverVel);
      }
      this.draw();

      window.dispatchEvent(
        new CustomEvent('cgs:zoom-step-ion', {
          detail: { delta, ionId: nextSpec.ionId, label: nextSpec.label },
        }),
      );
      onStep?.(delta);
      return true;
    }

    onStep?.(delta);
    return true;
  }

  private renderShell(): void {
    this.el.innerHTML = `
      <div
        class="ion-zoom-card"
        data-slot="card"
        role="dialog"
        aria-modal="true"
        aria-label="High-Resolution Single-Ion Velocity Zoom and Voigt Decomposition"
      >
        <div class="ion-zoom-head">
          <div class="ion-zoom-head-left">
            <span class="ion-zoom-title">
              <span class="ion-zoom-dot" data-slot="dot"></span>
              <span data-slot="title-label">Ion Profile</span>
              <span class="ion-zoom-blink-group" role="group" aria-label="Blink between sibling ions">
                <button
                  type="button"
                  class="ion-zoom-blink-btn"
                  data-zoom-prev-ion
                  title="Previous ion (ArrowLeft) — preserves zoom & caliper"
                  aria-label="Previous ion"
                  disabled
                >‹</button>
                <button
                  type="button"
                  class="ion-zoom-blink-btn"
                  data-zoom-next-ion
                  title="Next ion (ArrowRight) — preserves zoom & caliper"
                  aria-label="Next ion"
                  disabled
                >›</button>
              </span>
              <span class="mono ion-zoom-band-pill" data-slot="band-pill">UV</span>
              <span class="mono ion-zoom-obs-pill" data-zoom-obs-wavelength hidden></span>
              <span class="mono ion-zoom-obs-status" data-zoom-obs-status></span>
            </span>
            <span class="mono ion-zoom-sub" data-slot="subtitle"></span>
          </div>
          <div class="ion-zoom-actions">
            <button
              type="button"
              class="primary-btn"
              data-action="refit-voigt"
              title="Run fresh multi-component Faddeeva Voigt refit on noisy observation"
              style="height:26px;padding:0 10px;font-size:11px;"
            >
              <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M13.5 8a5.5 5.5 0 1 1-1.35-3.6"/>
                <path d="M13.5 2.5v2.9h-2.9"/>
              </svg>
              <span>Refit Voigt</span>
            </button>
            <button
              type="button"
              class="mini-pill-btn"
              data-zoom-copy-latex
              title="Copy publication-ready LaTeX kinematics table row for this ion"
              style="height:26px;padding:0 9px;font-size:11px;"
            >Copy LaTeX</button>
            <button
              type="button"
              class="mini-pill-btn"
              data-action="export-png"
              title="Export 2x Retina publication-grade PNG"
              style="height:26px;padding:0 9px;font-size:11px;"
            >Export PNG</button>
            <button
              type="button"
              class="mini-pill-btn"
              data-action="export-csv"
              title="Export velocity, flux, Voigt model & O−C residual CSV"
              style="height:26px;padding:0 9px;font-size:11px;"
            >Export CSV</button>
            <button
              type="button"
              class="icon-btn"
              data-action="close"
              title="Close (Esc)"
              aria-label="Close ion zoom modal"
            >×</button>
          </div>
        </div>

        <div class="ion-zoom-subbar">
          <div class="mono ion-zoom-metrics" data-slot="metrics"></div>
          <div class="ion-zoom-toggles">
            <span class="mono ion-zoom-status-pill" data-slot="status-pill">Catalog Fit</span>
            <button
              type="button"
              class="toggle-chip"
              data-zoom-measure
              aria-pressed="false"
              title="Drag across flux plot to measure EW/AOD velocity window (or hold Shift+Drag anytime)"
            >Measure</button>
            <div class="segmented" role="group" aria-label="X-axis coordinate">
              <button type="button" class="segmented-btn active" data-zoom-xaxis="vel" aria-pressed="true">v [km/s]</button>
              <button type="button" class="segmented-btn" data-zoom-xaxis="wave" aria-pressed="false">λ<sub>rest</sub> [Å]</button>
            </div>
            <button type="button" class="toggle-chip active" data-layer="obs" title="Toggle observed steps-mid histogram">Obs</button>
            <button type="button" class="toggle-chip active" data-layer="intrinsic" title="Toggle unconvolved intrinsic profile">Intrinsic</button>
            <button type="button" class="toggle-chip active" data-layer="model" title="Toggle composite Voigt model">Voigt</button>
            <button type="button" class="toggle-chip active" data-layer="components" title="Toggle dashed individual components">Comps</button>
          </div>
        </div>

        <div class="ion-zoom-kinematics-strip mono" data-zoom-kinematics></div>

        <div class="ion-zoom-caliper-bar mono" data-zoom-caliper-readout hidden>
          <div class="ion-zoom-caliper-metrics" data-slot="caliper-metrics"></div>
          <div class="ion-zoom-caliper-actions">
            <button
              type="button"
              class="mini-pill-btn ion-zoom-caliper-btn"
              data-zoom-copy-caliper
              title="Copy caliper window EW and AOD measurement row"
            >Copy Row</button>
            <button
              type="button"
              class="mini-pill-btn ion-zoom-caliper-btn"
              data-zoom-clear-caliper
              title="Clear velocity caliper window"
            >Clear ×</button>
          </div>
        </div>

        <div class="ion-zoom-canvas-wrap" data-slot="canvas-wrap">
          <canvas class="ion-zoom-canvas" data-slot="canvas"></canvas>
          <button type="button" class="ion-zoom-reset-btn mono" data-action="reset-zoom" hidden>↺ Reset Zoom</button>
          <div class="ion-zoom-hud mono" data-slot="hud"></div>
        </div>

        <div class="ion-zoom-table-section">
          <div class="ion-zoom-table-head">
            <span>Voigt Component Decomposition</span>
            <span class="mono" data-slot="table-meta">Drag to zoom, Shift+Drag to measure EW/AOD, double-click to reset</span>
          </div>
          <div class="ion-zoom-table-scroll">
            <table class="ion-zoom-table mono">
              <thead>
                <tr>
                  <th>#</th>
                  <th>v<sub>cen</sub> [km/s]</th>
                  <th>b [km/s]</th>
                  <th>log<sub>10</sub> N [cm<sup>−2</sup>]</th>
                  <th>EW [mÅ]</th>
                  <th>χ²<sub>red</sub></th>
                </tr>
              </thead>
              <tbody data-slot="table-body"></tbody>
              <tfoot data-slot="table-foot"></tfoot>
            </table>
          </div>
        </div>
      </div>
    `;

    this.cardEl = this.el.querySelector('[data-slot="card"]')!;
    this.titleDotEl = this.el.querySelector('[data-slot="dot"]')!;
    this.titleLabelEl = this.el.querySelector('[data-slot="title-label"]')!;
    this.prevIonBtn = this.el.querySelector('[data-zoom-prev-ion]')!;
    this.nextIonBtn = this.el.querySelector('[data-zoom-next-ion]')!;
    this.bandPillEl = this.el.querySelector('[data-slot="band-pill"]')!;
    this.obsWavePillEl = this.el.querySelector('[data-zoom-obs-wavelength]')!;
    this.obsStatusPillEl = this.el.querySelector('[data-zoom-obs-status]')!;
    this.subtitleEl = this.el.querySelector('[data-slot="subtitle"]')!;
    this.metricsEl = this.el.querySelector('[data-slot="metrics"]')!;
    this.kinematicsEl = this.el.querySelector('[data-zoom-kinematics]')!;
    this.caliperBarEl = this.el.querySelector('[data-zoom-caliper-readout]')!;
    this.caliperMetricsEl = this.el.querySelector('[data-slot="caliper-metrics"]')!;
    this.copyCaliperBtn = this.el.querySelector('[data-zoom-copy-caliper]')!;
    this.clearCaliperBtn = this.el.querySelector('[data-zoom-clear-caliper]')!;
    this.measureBtn = this.el.querySelector('[data-zoom-measure]')!;
    this.statusPillEl = this.el.querySelector('[data-slot="status-pill"]')!;
    this.refitBtn = this.el.querySelector('[data-action="refit-voigt"]')!;
    this.copyLatexBtn = this.el.querySelector('[data-zoom-copy-latex]')!;
    this.canvasWrap = this.el.querySelector('[data-slot="canvas-wrap"]')!;
    this.canvas = this.el.querySelector('[data-slot="canvas"]')!;
    this.ctx = this.canvas.getContext('2d')!;
    this.hudEl = this.el.querySelector('[data-slot="hud"]')!;
    this.resetZoomBtn = this.el.querySelector('[data-action="reset-zoom"]')!;
    this.tableMetaEl = this.el.querySelector('[data-slot="table-meta"]')!;
    this.tableBodyEl = this.el.querySelector('[data-slot="table-body"]')!;
    this.tableFootEl = this.el.querySelector('[data-slot="table-foot"]')!;

    this.bindEvents();
  }

  private bindEvents(): void {
    this.el.addEventListener('click', (e) => {
      if (e.target === this.el) {
        this.close();
      }
    });
    this.cardEl.addEventListener('click', (e) => e.stopPropagation());

    this.el.querySelector('[data-action="close"]')?.addEventListener('click', () => {
      this.close();
    });

    this.prevIonBtn.addEventListener('click', () => {
      this.stepIon(-1);
    });

    this.nextIonBtn.addEventListener('click', () => {
      this.stepIon(1);
    });

    this.refitBtn.addEventListener('click', () => {
      this.triggerVoigtRefit();
    });

    this.copyLatexBtn.addEventListener('click', () => {
      void this.copyLatexRow();
    });

    this.measureBtn.addEventListener('click', () => {
      this.setMeasureMode(!this.measureMode);
      uisfx.play(this.measureMode ? 'toggle-on' : 'toggle-off');
    });

    this.copyCaliperBtn.addEventListener('click', () => {
      void this.copyCaliperRow();
    });

    this.clearCaliperBtn.addEventListener('click', () => {
      uisfx.play('click');
      this.clearCaliper();
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-zoom-xaxis]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode = btn.dataset.zoomXaxis === 'wave' ? 'wave' : 'vel';
        if (this.xAxisMode === mode) return;
        this.xAxisMode = mode;
        this.el.querySelectorAll<HTMLButtonElement>('[data-zoom-xaxis]').forEach((b) => {
          const active = b.dataset.zoomXaxis === mode;
          b.classList.toggle('active', active);
          b.setAttribute('aria-pressed', String(active));
        });
        uisfx.play('select');
        if (this.hoverVel !== null) {
          this.updateHoverHud(this.hoverVel);
        }
        this.draw();
      });
    });

    this.el.querySelector('[data-action="export-png"]')?.addEventListener('click', () => {
      uisfx.play('click');
      this.exportPng();
    });

    this.el.querySelector('[data-action="export-csv"]')?.addEventListener('click', () => {
      uisfx.play('click');
      this.exportCsv();
    });

    this.resetZoomBtn.addEventListener('click', () => {
      uisfx.play('click');
      this.zoomRange = null;
      this.resetZoomBtn.hidden = true;
      this.draw();
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-layer]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const layer = btn.dataset.layer;
        let next = true;
        if (layer === 'obs') {
          this.showObs = !this.showObs;
          next = this.showObs;
        } else if (layer === 'intrinsic') {
          this.showIntrinsic = !this.showIntrinsic;
          next = this.showIntrinsic;
        } else if (layer === 'model') {
          this.showModel = !this.showModel;
          next = this.showModel;
        } else if (layer === 'components') {
          this.showComponents = !this.showComponents;
          next = this.showComponents;
        }
        btn.classList.toggle('active', next);
        uisfx.play(next ? 'toggle-on' : 'toggle-off');
        this.draw();
      });
    });

    const pixelToVel = (l: CanvasLayout, px: number): number => {
      const clamped = Math.max(l.plotX, Math.min(l.plotX + l.plotW, px));
      return l.vMin + ((clamped - l.plotX) / Math.max(1, l.plotW)) * (l.vMax - l.vMin);
    };

    const velToPixel = (l: CanvasLayout, vel: number): number =>
      l.plotX + ((vel - l.vMin) / Math.max(1e-6, l.vMax - l.vMin)) * l.plotW;

    // Interactive velocity crosshair, drag-zoom, and Shift+Drag / Measure caliper
    this.canvas.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || !this.lastLayout) return;
      const rect = this.canvas.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      const l = this.lastLayout;
      if (x >= l.plotX && x <= l.plotX + l.plotW && y >= l.topY && y <= l.botY + l.botH) {
        const useCaliper = e.shiftKey || this.measureMode;
        this.dragMode = useCaliper ? 'caliper' : 'zoom';
        this.dragStartX = x;
        this.dragCurX = x;
        if (useCaliper) {
          let anchor = pixelToVel(l, x);
          if (this.caliperWindow) {
            const cx0 = velToPixel(l, this.caliperWindow[0]);
            const cx1 = velToPixel(l, this.caliperWindow[1]);
            const d0 = Math.abs(x - cx0);
            const d1 = Math.abs(x - cx1);
            if (Math.min(d0, d1) <= 8) {
              anchor = d0 <= d1 ? this.caliperWindow[1] : this.caliperWindow[0];
              this.dragStartX = d0 <= d1 ? cx1 : cx0;
            }
          }
          this.dragAnchorVel = anchor;
        } else {
          this.dragAnchorVel = null;
        }
        try {
          this.canvas.setPointerCapture(e.pointerId);
        } catch {
          // ignore synthetic pointer events without active capture
        }
      }
    });

    this.canvas.addEventListener('pointermove', (e) => {
      if (!this.lastLayout || !this.context) return;
      const rect = this.canvas.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      const l = this.lastLayout;

      if (this.dragStartX !== null) {
        this.dragCurX = Math.max(l.plotX, Math.min(l.plotX + l.plotW, x));
        if (this.dragMode === 'caliper' && this.dragAnchorVel !== null) {
          const curVel = pixelToVel(l, this.dragCurX);
          const v0 = Math.min(this.dragAnchorVel, curVel);
          const v1 = Math.max(this.dragAnchorVel, curVel);
          if (Math.abs(this.dragCurX - this.dragStartX) >= 4 && v1 - v0 >= 1) {
            this.caliperWindow = [v0, v1];
            this.recomputeCaliperKinematics();
            this.syncCaliperReadout();
          }
        }
      }

      const inPlot =
        x >= l.plotX && x <= l.plotX + l.plotW && y >= l.topY && y <= l.botY + l.botH;
      if (inPlot) {
        const frac = (x - l.plotX) / Math.max(1, l.plotW);
        this.hoverVel = l.vMin + frac * (l.vMax - l.vMin);
        this.updateHoverHud(this.hoverVel);
        if (this.dragStartX === null) {
          this.dispatchVelocityHighlight(this.hoverVel);
        }

        const nearHandle =
          this.caliperWindow !== null &&
          (this.measureMode || e.shiftKey) &&
          Math.min(
            Math.abs(x - velToPixel(l, this.caliperWindow[0])),
            Math.abs(x - velToPixel(l, this.caliperWindow[1])),
          ) <= 8;
        this.canvas.classList.toggle('is-handle-hover', nearHandle);
      } else if (this.dragStartX === null) {
        this.hoverVel = null;
        this.hudEl.classList.remove('visible');
        this.canvas.classList.remove('is-handle-hover');
      }
      this.draw();
    });

    const finishDrag = (e?: PointerEvent) => {
      if (this.dragStartX === null || this.dragCurX === null || !this.lastLayout) {
        this.dragStartX = null;
        this.dragCurX = null;
        this.dragMode = null;
        this.dragAnchorVel = null;
        return;
      }
      const l = this.lastLayout;
      const mode = this.dragMode;
      const anchorVel = this.dragAnchorVel;
      const x0 = Math.min(this.dragStartX, this.dragCurX);
      const x1 = Math.max(this.dragStartX, this.dragCurX);
      const curX = this.dragCurX;
      this.dragStartX = null;
      this.dragCurX = null;
      this.dragMode = null;
      this.dragAnchorVel = null;
      if (e && this.canvas.hasPointerCapture(e.pointerId)) {
        try {
          this.canvas.releasePointerCapture(e.pointerId);
        } catch {
          // ignore
        }
      }
      if (mode === 'caliper') {
        const curVel = pixelToVel(l, curX);
        const v0 = anchorVel !== null ? Math.min(anchorVel, curVel) : pixelToVel(l, x0);
        const v1 = anchorVel !== null ? Math.max(anchorVel, curVel) : pixelToVel(l, x1);
        if (x1 - x0 >= 6 && v1 - v0 >= 2) {
          this.caliperWindow = [v0, v1];
          this.recomputeCaliperKinematics();
          this.syncCaliperReadout();
          uisfx.play('select');
        }
      } else if (x1 - x0 >= 14) {
        const v0 = pixelToVel(l, x0);
        const v1 = pixelToVel(l, x1);
        if (v1 - v0 >= 16) {
          this.zoomRange = [v0, v1];
          this.resetZoomBtn.hidden = false;
          uisfx.play('select');
        }
      }
      this.draw();
    };

    this.canvas.addEventListener('pointerup', (e) => finishDrag(e));
    this.canvas.addEventListener('pointercancel', () => finishDrag());

    this.canvas.addEventListener('pointerleave', () => {
      if (this.dragStartX !== null) return;
      this.hoverVel = null;
      this.hudEl.classList.remove('visible');
      this.canvas.classList.remove('is-handle-hover');
      this.draw();
    });

    this.canvas.addEventListener('dblclick', () => {
      if (this.zoomRange !== null) {
        this.zoomRange = null;
        this.resetZoomBtn.hidden = true;
        uisfx.play('click');
        this.draw();
      }
    });

    this.canvas.addEventListener(
      'wheel',
      (e) => {
        if (!this.lastLayout || !this.context) return;
        e.preventDefault();
        const rect = this.canvas.getBoundingClientRect();
        const x = e.clientX - rect.left;
        const l = this.lastLayout;
        if (x < l.plotX || x > l.plotX + l.plotW) return;
        const vWin = this.getFullVelocityBounds();
        const fullSpan = vWin[1] - vWin[0];
        const frac = (x - l.plotX) / Math.max(1, l.plotW);
        const pivot = l.vMin + frac * (l.vMax - l.vMin);
        const zoomFactor = e.deltaY > 0 ? 1.24 : 0.80;
        const nextSpan = Math.max(40, Math.min(fullSpan, (l.vMax - l.vMin) * zoomFactor));
        if (nextSpan >= fullSpan * 0.985) {
          this.zoomRange = null;
          this.resetZoomBtn.hidden = true;
        } else {
          let nextMin = pivot - frac * nextSpan;
          let nextMax = nextMin + nextSpan;
          if (nextMin < vWin[0]) {
            nextMin = vWin[0];
            nextMax = nextMin + nextSpan;
          }
          if (nextMax > vWin[1]) {
            nextMax = vWin[1];
            nextMin = nextMax - nextSpan;
          }
          this.zoomRange = [nextMin, nextMax];
          this.resetZoomBtn.hidden = false;
        }
        this.draw();
      },
      { passive: false },
    );

    this.ro = new ResizeObserver(() => {
      if (this.openState) this.resizeCanvas();
    });
    this.ro.observe(this.canvasWrap);
  }

  private canStepIon(): boolean {
    if (!this.context) return false;
    return this.ionList.length > 1 || Boolean(this.context.onStepIon);
  }

  private handleKeyDown(e: KeyboardEvent): void {
    if (!this.openState) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopImmediatePropagation();
      this.close();
      return;
    }
    if (
      !e.metaKey &&
      !e.ctrlKey &&
      !e.altKey &&
      (e.key === 'ArrowLeft' || e.key === 'ArrowRight')
    ) {
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable) {
        return;
      }
      if (this.canStepIon()) {
        e.preventDefault();
        e.stopImmediatePropagation();
        this.stepIon(e.key === 'ArrowLeft' ? -1 : 1);
      }
    }
  }

  open(ctx: IonZoomContext, opts?: { preserveView?: boolean }): void {
    if (!this.el.isConnected) {
      document.body.appendChild(this.el);
    }
    if (ctx.ionList) {
      this.ionList = [...ctx.ionList];
    }
    const shouldPreserve =
      this.openState &&
      (Boolean(opts?.preserveView) || performance.now() <= this.preserveViewUntil);
    this.preserveViewUntil = 0;

    this.context = ctx;
    if (!shouldPreserve) {
      this.zoomRange = null;
      this.caliperWindow = null;
      this.caliperKinematics = null;
    }
    this.resetZoomBtn.hidden = this.zoomRange === null;
    this.hoverVel = null;
    this.hoveredCompIdx = null;
    this.hudEl.classList.remove('visible');
    this.fitSourceBadge =
      ctx.detailComponents && ctx.detailComponents.length > 0
        ? 'Catalog Voigt Fit'
        : ctx.spec.components.length > 0
          ? 'Voigt Model'
          : 'LSF Profile';

    this.rebuildDecompositionFromContext();
    this.syncHeaderAndTable();

    const wasOpen = this.openState;
    this.openState = true;
    this.el.classList.add('open');
    this.el.setAttribute('aria-hidden', 'false');
    if (!wasOpen) {
      uisfx.play('popover-open');
    }

    // Synchronously redraw immediately so switching theme or ion never flashes stale canvas pixels
    this.resizeCanvas();
    requestAnimationFrame(() => {
      if (!this.openState) return;
      this.resizeCanvas();
    });
  }

  update(ctx: IonZoomContext, opts?: { preserveView?: boolean }): void {
    if (!this.openState) return;
    if (ctx.ionList) {
      this.ionList = [...ctx.ionList];
    }
    const sameIon = this.context?.spec.ionId === ctx.spec.ionId;
    const shouldPreserve =
      sameIon || Boolean(opts?.preserveView) || performance.now() <= this.preserveViewUntil;
    this.preserveViewUntil = 0;

    this.context = ctx;
    if (!shouldPreserve) {
      this.zoomRange = null;
      this.caliperWindow = null;
      this.caliperKinematics = null;
    }
    this.resetZoomBtn.hidden = this.zoomRange === null;
    this.fitSourceBadge =
      ctx.detailComponents && ctx.detailComponents.length > 0
        ? 'Catalog Voigt Fit'
        : ctx.spec.components.length > 0
          ? 'Voigt Model'
          : 'LSF Profile';
    this.rebuildDecompositionFromContext();
    this.syncHeaderAndTable();
    this.draw();
  }

  close(): void {
    if (!this.openState) return;
    this.openState = false;
    this.el.classList.remove('open');
    this.el.setAttribute('aria-hidden', 'true');
    this.hoverVel = null;
    this.hoveredCompIdx = null;
    this.dragStartX = null;
    this.dragCurX = null;
    this.dragMode = null;
    this.dragAnchorVel = null;
    this.setMeasureMode(false);
    this.hudEl.classList.remove('visible');
    this.canvas.classList.remove('is-handle-hover');
    uisfx.play('popover-close');
  }

  dispose(): void {
    window.removeEventListener('keydown', this.onKeyDownBound);
    this.unsubscribeStore();
    this.unsubscribeObservatory();
    if (this.copyResetTimer !== null) {
      window.clearTimeout(this.copyResetTimer);
      this.copyResetTimer = null;
    }
    if (this.caliperCopyResetTimer !== null) {
      window.clearTimeout(this.caliperCopyResetTimer);
      this.caliperCopyResetTimer = null;
    }
    this.ro?.disconnect();
    this.ro = null;
    this.el.remove();
  }

  private getFullVelocityBounds(): [number, number] {
    if (!this.context) return [-600, 600];
    const v = this.context.spec.velocity;
    if (v.length >= 2) {
      return [v[0], v[v.length - 1]];
    }
    const w = this.context.state.spectraControls.velWindow;
    return [-w, w];
  }

  private rebuildDecompositionFromContext(): void {
    if (!this.context) return;
    const { spec, detailComponents, state } = this.context;
    const c = state.spectraControls;
    this.activeR = spec.band === 'UV' ? c.rUV : spec.band === 'EUV' ? c.rEUV : c.rXray;
    this.activeSigma = 1 / Math.max(2, c.snr);

    const atom = getAtomicParams(spec);
    const comps: VoigtComponent[] =
      detailComponents && detailComponents.length > 0
        ? detailComponents.map((d) => ({
            vCenter: d.v,
            bDoppler: d.b,
            logN: d.isLowerLimit && d.logNLo !== null ? Math.min(d.logN, d.logNLo) : d.logN,
          }))
        : spec.components;

    const evaluated = evaluateComponentsOnGrid(spec.velocity, atom, comps, this.activeR);
    this.activeModelFlux =
      spec.voigtFit.length === spec.velocity.length
        ? new Float32Array(spec.voigtFit)
        : evaluated.composite;

    this.computeResidualsAndTable(comps, detailComponents, evaluated.perCompFlux, evaluated.perCompEwMa);
    this.activeLogNTotal = spec.logNTotal;
    this.activeEwMilliA = spec.ewMilliA;
    this.recomputeActiveKinematics();
    this.recomputeCaliperKinematics();
  }

  private getActiveFluxSource(spec: IonSpectrum): ArrayLike<number> {
    const n = spec.velocity.length;
    return spec.intrinsic.length === n
      ? spec.intrinsic
      : this.activeModelFlux.length === n
        ? this.activeModelFlux
        : spec.voigtFit.length === n
          ? spec.voigtFit
          : spec.noisy;
  }

  private recomputeActiveKinematics(): void {
    if (!this.context) {
      this.activeKinematics = null;
      return;
    }
    const { spec, state } = this.context;
    const atom = getAtomicParams(spec);
    const atomLine = getIonAtomicLine(spec.ionId || spec.label, atom.lam0A);
    const fluxSource = this.getActiveFluxSource(spec);
    this.activeKinematics = computeKinematics(
      spec.velocity,
      fluxSource,
      atomLine.lambda0A,
      atomLine.fOsc,
      state.spectraControls.snr,
    );
  }

  private recomputeCaliperKinematics(): void {
    if (!this.context || !this.caliperWindow) {
      this.caliperKinematics = null;
      return;
    }
    const { spec, state } = this.context;
    const atom = getAtomicParams(spec);
    const atomLine = getIonAtomicLine(spec.ionId || spec.label, atom.lam0A);
    const fluxSource = this.getActiveFluxSource(spec);
    const [vMin, vMax] = this.caliperWindow;
    const { vSlice, fSlice } = sliceSpectrumWindow(spec.velocity, fluxSource, vMin, vMax);
    this.caliperKinematics = computeKinematics(
      vSlice,
      fSlice,
      atomLine.lambda0A,
      atomLine.fOsc,
      state.spectraControls.snr,
    );
  }

  private syncCaliperReadout(): void {
    if (!this.context || !this.caliperWindow) {
      this.caliperBarEl.hidden = true;
      this.caliperMetricsEl.textContent = '';
      return;
    }
    if (!this.caliperKinematics) {
      this.recomputeCaliperKinematics();
    }
    const kin = this.caliperKinematics;
    const [v1, v2] = this.caliperWindow;
    const dec = v2 - v1 >= 30 ? 0 : 1;
    const v1Str = formatSignedVelocity(v1, dec);
    const v2Str = formatSignedVelocity(v2, dec);

    const ewDec = kin && (kin.ewMa >= 10 || kin.ewErrMa >= 1) ? 1 : 2;
    const ewFmt = kin ? `${kin.ewMa.toFixed(ewDec)} ± ${kin.ewErrMa.toFixed(ewDec)}` : '0.00 ± 0.00';
    const aodOp = kin?.saturated ? '&gt; ' : '= ';
    const aodVal = kin && kin.logNAod > 0 ? kin.logNAod.toFixed(2) : '—';
    const satTag = kin?.saturated ? '<span class="ion-sat-tag">SAT</span>' : '';
    const dv90Fmt = kin && kin.dv90Kms > 0 ? kin.dv90Kms.toFixed(1) : '0.0';

    this.caliperMetricsEl.innerHTML = `
      <span class="ion-zoom-caliper-tag">CALIPER</span>
      <span>Window <strong>[${v1Str}, ${v2Str}]</strong> km/s</span>
      <span class="ion-zoom-kin-sep" aria-hidden="true"></span>
      <span>W<sub>r</sub> = <strong>${ewFmt}</strong> mÅ</span>
      <span class="ion-zoom-kin-sep" aria-hidden="true"></span>
      <span>log N<sub>AOD</sub> ${aodOp}<strong>${aodVal}</strong>${satTag}</span>
      <span class="ion-zoom-kin-sep" aria-hidden="true"></span>
      <span>Δv₉₀ = <strong>${dv90Fmt}</strong> km/s</span>
    `;
    this.caliperBarEl.hidden = false;
  }

  private async copyCaliperRow(): Promise<void> {
    if (!this.context || !this.caliperWindow) return;
    if (!this.caliperKinematics) this.recomputeCaliperKinematics();
    const kin = this.caliperKinematics;
    if (!kin) return;

    const { spec } = this.context;
    const [v1, v2] = this.caliperWindow;
    const dec = v2 - v1 >= 30 ? 0 : 1;
    const v1Str = formatSignedVelocity(v1, dec);
    const v2Str = formatSignedVelocity(v2, dec);
    const ewDec = kin.ewMa >= 10 || kin.ewErrMa >= 1 ? 1 : 2;
    const ewFmt = `${kin.ewMa.toFixed(ewDec)} ± ${kin.ewErrMa.toFixed(ewDec)}`;
    const aodOp = kin.saturated ? '>' : '=';
    const aodVal = kin.logNAod > 0 ? kin.logNAod.toFixed(2) : '—';
    const dv90Fmt = kin.dv90Kms > 0 ? kin.dv90Kms.toFixed(1) : '0.0';

    const row = `${spec.label} | Window [${v1Str}, ${v2Str}] km/s | W_r = ${ewFmt} mÅ | log N_AOD ${aodOp} ${aodVal} | Δv₉₀ = ${dv90Fmt} km/s`;
    uisfx.play('click');
    await copyTextToClipboard(row);

    this.copyCaliperBtn.textContent = 'Copied ✓';
    this.copyCaliperBtn.classList.add('active');
    if (this.caliperCopyResetTimer !== null) {
      window.clearTimeout(this.caliperCopyResetTimer);
    }
    this.caliperCopyResetTimer = window.setTimeout(() => {
      this.caliperCopyResetTimer = null;
      this.copyCaliperBtn.textContent = 'Copy Row';
      this.copyCaliperBtn.classList.remove('active');
    }, 1800);
  }

  private syncBlinkControls(): void {
    const canStep = this.canStepIon();
    this.prevIonBtn.disabled = !canStep;
    this.nextIonBtn.disabled = !canStep;
    this.prevIonBtn.setAttribute('aria-disabled', String(!canStep));
    this.nextIonBtn.setAttribute('aria-disabled', String(!canStep));

    if (this.context && this.ionList.length > 1) {
      const idx = this.ionList.findIndex((s) => s.ionId === this.context!.spec.ionId);
      if (idx >= 0) {
        const prev = this.ionList[(idx - 1 + this.ionList.length) % this.ionList.length];
        const next = this.ionList[(idx + 1) % this.ionList.length];
        this.prevIonBtn.title = `Previous ion: ${prev.label} (←) — preserves zoom & caliper`;
        this.nextIonBtn.title = `Next ion: ${next.label} (→) — preserves zoom & caliper`;
        return;
      }
    }
    this.prevIonBtn.title = canStep
      ? 'Previous ion (←) — preserves zoom & caliper'
      : 'No sibling ions available';
    this.nextIonBtn.title = canStep
      ? 'Next ion (→) — preserves zoom & caliper'
      : 'No sibling ions available';
  }

  private async copyLatexRow(): Promise<void> {
    if (!this.context) return;
    const { spec, state, hostedMeta } = this.context;
    const atom = getAtomicParams(spec);
    const atomLine = getIonAtomicLine(spec.ionId || spec.label, atom.lam0A);
    if (!this.activeKinematics) this.recomputeActiveKinematics();
    const kin = this.activeKinematics;
    if (!kin) return;

    const bounds = getPhysicalRayBounds(state.activeObject);
    const physB = Math.max(0, Math.min(bounds.maxImpact, state.ray.impactB * bounds.halfBox));
    const bKpc =
      hostedMeta && Number.isFinite(hostedMeta.bKpc) ? hostedMeta.bKpc : physB * bounds.toKpc;

    const latex = formatLatexTable(
      {
        haloLabel: state.activeObject.name,
        suite: state.activeObject.suite,
        bKpc,
      },
      [
        {
          ion: spec.label,
          lambda0A: atomLine.lambda0A,
          logN: this.activeLogNTotal,
          ewMa: kin.ewMa,
          ewErrMa: kin.ewErrMa,
          dv90Kms: kin.dv90Kms,
          vCentroidKms: kin.vCentroidKms,
          logNAod: kin.logNAod,
          saturated: kin.saturated,
        },
      ],
    );

    uisfx.play('click');
    await copyTextToClipboard(latex);

    this.copyLatexBtn.textContent = 'Copied ✓';
    this.copyLatexBtn.classList.add('active');
    if (this.copyResetTimer !== null) window.clearTimeout(this.copyResetTimer);
    this.copyResetTimer = window.setTimeout(() => {
      this.copyResetTimer = null;
      this.copyLatexBtn.textContent = 'Copy LaTeX';
      this.copyLatexBtn.classList.remove('active');
    }, 1800);
  }

  private computeResidualsAndTable(
    comps: VoigtComponent[],
    details: HostedComponentDetail[] | null,
    perCompFlux: Float32Array[],
    perCompEwMa: number[],
  ): void {
    if (!this.context) return;
    const { spec } = this.context;
    const n = spec.velocity.length;
    const sig = Math.max(0.005, this.activeSigma);
    const res = new Float32Array(n);
    let chi2 = 0;

    for (let i = 0; i < n; i++) {
      const fObs = spec.noisy.length === n ? spec.noisy[i] : spec.intrinsic[i] ?? 1;
      const fMod = this.activeModelFlux[i] ?? 1;
      const r = (fObs - fMod) / sig;
      res[i] = r;
      chi2 += r * r;
    }

    this.residualsNorm = res;
    const dof = Math.max(1, n - 3 * comps.length);
    this.globalChi2Red = chi2 / dof;

    const sigLsf = (C_KMS / Math.max(300, this.activeR)) * FWHM_TO_SIGMA;
    this.decomposed = comps.map((comp, idx) => {
      const det = details?.[idx] ?? null;
      const halfWin = Math.max(24, 2.5 * Math.hypot(comp.bDoppler, sigLsf));
      let locChi2 = 0;
      let locN = 0;
      for (let i = 0; i < n; i++) {
        if (Math.abs(spec.velocity[i] - comp.vCenter) <= halfWin) {
          locChi2 += res[i] * res[i];
          locN++;
        }
      }
      const locChi2Red = locN > 0 ? locChi2 / Math.max(1, locN - 3) : this.globalChi2Red;
      const ewVal =
        det && det.ew !== null && Number.isFinite(det.ew) && det.ew > 0
          ? det.ew
          : perCompEwMa[idx] ?? 0;
      return {
        index: idx + 1,
        vCenter: comp.vCenter,
        dv: det?.dv ?? null,
        bDoppler: comp.bDoppler,
        db: det?.db ?? null,
        logN: det ? det.logN : comp.logN,
        dlogN: det?.dlogN ?? null,
        ewMilliA: ewVal,
        localChi2Red: locChi2Red,
        isLowerLimit: Boolean(det?.isLowerLimit),
        logNLo: det?.logNLo ?? null,
        flux: perCompFlux[idx] ?? new Float32Array(n).fill(1),
      };
    });
  }

  private triggerVoigtRefit(): void {
    if (!this.context) return;
    uisfx.play('ray');
    this.refitBtn.classList.add('ion-zoom-btn-busy');
    const origHtml = this.refitBtn.innerHTML;
    this.refitBtn.innerHTML = '<span>Refitting…</span>';

    requestAnimationFrame(() => {
      try {
        if (!this.context) return;
        const t0 = performance.now();
        const { spec, state } = this.context;
        const atom = getAtomicParams(spec);
        const obs = spec.noisy.length === spec.velocity.length ? spec.noisy : spec.intrinsic;
        const fit = runLiveVoigtFitter(spec.velocity, obs, this.activeSigma, atom, this.activeR, 7);
        const elapsedMs = performance.now() - t0;

        const evaluated = evaluateComponentsOnGrid(spec.velocity, atom, fit.components, this.activeR);
        this.activeModelFlux = fit.modelFlux;
        this.computeResidualsAndTable(fit.components, null, evaluated.perCompFlux, evaluated.perCompEwMa);

        // Compute total log10 N and total EW from refitted composite
        let sumN = 0;
        for (const c of fit.components) {
          if (Number.isFinite(c.logN) && c.logN > 0) sumN += Math.pow(10, c.logN);
        }
        this.activeLogNTotal = sumN > 0 ? Math.log10(sumN) : spec.logNTotal;

        let ewKmS = 0;
        const v = spec.velocity;
        if (v.length > 1) {
          const dv = Math.abs(v[v.length - 1] - v[0]) / (v.length - 1);
          for (let i = 0; i < v.length; i++) {
            ewKmS += (1 - Math.max(0, Math.min(1, this.activeModelFlux[i]))) * dv;
          }
        }
        this.activeEwMilliA = Math.max(0, (ewKmS / C_KMS) * atom.lam0A * 1000);
        this.fitSourceBadge = `Live Refit (${fit.components.length}c, ${elapsedMs.toFixed(1)} ms)`;

        this.context.onVoigtRefit?.(spec.ionId, {
          voigtFit: new Float32Array(this.activeModelFlux),
          components: fit.components,
          logNTotal: this.activeLogNTotal,
          ewMilliA: this.activeEwMilliA,
          reducedChi2: this.globalChi2Red,
        });

        // Update local context copy so subsequent reads stay consistent
        this.context = {
          ...this.context,
          detailComponents: null,
          spec: {
            ...spec,
            voigtFit: new Float32Array(this.activeModelFlux),
            components: fit.components,
            logNTotal: this.activeLogNTotal,
            ewMilliA: this.activeEwMilliA,
          },
          state,
        };

        this.recomputeActiveKinematics();
        this.recomputeCaliperKinematics();
        this.syncHeaderAndTable();
        this.draw();
      } finally {
        this.refitBtn.classList.remove('ion-zoom-btn-busy');
        this.refitBtn.innerHTML = origHtml;
      }
    });
  }

  private formatImpactForContext(): string {
    if (!this.context) return '';
    const { state, hostedMeta } = this.context;
    const bounds = getPhysicalRayBounds(state.activeObject);
    if (hostedMeta) {
      const toKpc = unitToKpcFactor(bounds.unit);
      const bInUnit = toKpc > 0 ? hostedMeta.bKpc / toKpc : hostedMeta.bKpc;
      return `${hostedMeta.sid}, b = ${formatPhysicalLength(bInUnit, bounds.unit, false)}`;
    }
    const physB = Math.max(0, Math.min(bounds.maxImpact, state.ray.impactB * bounds.halfBox));
    return `b = ${formatPhysicalLength(physB, bounds.unit, false)}`;
  }

  private syncHeaderAndTable(): void {
    if (!this.context) return;
    const { spec, state, sourceLabel } = this.context;
    const pal = readZoomPalette(store.get().theme === 'light');
    const bandCol = pal.bandColor[spec.band];
    const waveStr = spec.wavelengthA >= 100 ? spec.wavelengthA.toFixed(2) : spec.wavelengthA.toFixed(3);
    const ewStr = this.activeEwMilliA >= 10 ? this.activeEwMilliA.toFixed(1) : this.activeEwMilliA.toFixed(2);

    this.titleDotEl.style.background = bandCol;
    this.titleLabelEl.textContent = spec.label;
    this.syncBlinkControls();
    this.bandPillEl.textContent = `${spec.band} / λ ${waveStr} Å`;

    const obsState = getObservatoryState();
    const lamObsA = observedWavelengthA(spec.wavelengthA, obsState.zObs);
    const inBand = isInObservatoryBand(lamObsA, obsState.preset);
    if (obsState.zObs > 0.001) {
      this.obsWavePillEl.hidden = false;
      this.obsWavePillEl.textContent = `λ_obs ${formatObservedWavelengthA(lamObsA)} Å (z = ${obsState.zObs.toFixed(2)})`;
    } else {
      this.obsWavePillEl.hidden = true;
      this.obsWavePillEl.textContent = '';
    }
    this.obsStatusPillEl.hidden = false;
    this.obsStatusPillEl.textContent = `${obsState.preset.shortName}: ${inBand ? 'IN BAND' : 'OUT OF BAND'}`;
    this.obsStatusPillEl.setAttribute('data-obs-in-band', String(inBand));
    this.obsStatusPillEl.classList.toggle('is-in', inBand);
    this.obsStatusPillEl.classList.toggle('is-out', !inBand);
    this.obsStatusPillEl.title = `${obsState.preset.name} (${obsState.preset.lambdaMinA}–${obsState.preset.lambdaMaxA} Å): λ_obs = ${formatObservedWavelengthA(lamObsA)} Å`;

    this.subtitleEl.textContent = `${state.activeObject.name} / ${this.formatImpactForContext()} / ${sanitizeDots(sourceLabel)}`;
    this.statusPillEl.textContent = sanitizeDots(this.fitSourceBadge);

    const chiCol =
      this.globalChi2Red <= 1.6 ? pal.emerald : this.globalChi2Red <= 3.0 ? pal.gold : pal.outlierDot;
    this.metricsEl.innerHTML = `
      <span>R <strong>${this.activeR.toLocaleString()}</strong></span>
      <span>S/N <strong>${state.spectraControls.snr}</strong></span>
      <span>log₁₀ N <strong>${this.activeLogNTotal.toFixed(2)}</strong> cm⁻²</span>
      <span>EW <strong>${ewStr}</strong> mÅ</span>
      <span>χ²<sub>red</sub> <strong style="color:${chiCol};">${this.globalChi2Red.toFixed(2)}</strong></span>
      <span>Comps <strong>${this.decomposed.length}</strong></span>
    `;

    const kin = this.activeKinematics;
    if (kin) {
      const ewDec = kin.ewMa >= 10 || kin.ewErrMa >= 1 ? 1 : 2;
      const ewFmt = `${kin.ewMa.toFixed(ewDec)} ± ${kin.ewErrMa.toFixed(ewDec)}`;
      const dv90Fmt = kin.dv90Kms > 0 ? kin.dv90Kms.toFixed(1) : '0.0';
      const vcFmt = `${kin.vCentroidKms >= 0 ? '+' : ''}${kin.vCentroidKms.toFixed(1)}`;
      const aodOp = kin.saturated ? '&gt; ' : '= ';
      const aodVal = kin.logNAod > 0 ? kin.logNAod.toFixed(2) : '—';
      const satTag = kin.saturated ? '<span class="ion-sat-tag">SAT</span>' : '';
      const rangeTxt =
        kin.dv90Kms > 0
          ? `[v₀₅, v₉₅] = [${kin.v05Kms >= 0 ? '+' : ''}${kin.v05Kms.toFixed(0)}, ${kin.v95Kms >= 0 ? '+' : ''}${kin.v95Kms.toFixed(0)}] km/s`
          : 'Continuum only';

      this.kinematicsEl.innerHTML = `
        <span class="ion-zoom-kin-items">
          <span>W<sub>r</sub> = <strong>${ewFmt}</strong> mÅ</span>
          <span class="ion-zoom-kin-sep" aria-hidden="true"></span>
          <span>Δv<sub>90</sub> = <strong style="color:${pal.dv90Text};">${dv90Fmt}</strong> km/s</span>
          <span class="ion-zoom-kin-sep" aria-hidden="true"></span>
          <span>v̄ = <strong>${vcFmt}</strong> km/s</span>
          <span class="ion-zoom-kin-sep" aria-hidden="true"></span>
          <span>log N<sub>AOD</sub> ${aodOp}<strong>${aodVal}</strong>${satTag}</span>
        </span>
        <span class="ion-zoom-kin-range">${rangeTxt}</span>
      `;
    } else {
      this.kinematicsEl.textContent = '';
    }

    this.syncCaliperReadout();

    this.tableMetaEl.textContent =
      this.decomposed.length > 0
        ? `${this.decomposed.length} ${this.decomposed.length === 1 ? 'component' : 'components'} — drag to zoom, Shift+Drag to measure EW/AOD, ←/→ to blink ions`
        : 'Drag to zoom, Shift+Drag to measure EW/AOD, double-click to reset';

    if (this.decomposed.length === 0) {
      this.tableBodyEl.innerHTML = `
        <tr>
          <td colspan="6" style="text-align:center;color:var(--text-muted);padding:12px 8px;">
            No Voigt components in catalog for ${spec.label} — click <strong>Refit Voigt</strong> above to run automatic multi-component decomposition.
          </td>
        </tr>
      `;
      this.tableFootEl.innerHTML = `
        <tr>
          <td>Total (0)</td>
          <td>—</td>
          <td>—</td>
          <td>${this.activeLogNTotal.toFixed(2)}</td>
          <td>${ewStr}</td>
          <td style="color:${chiCol};">${this.globalChi2Red.toFixed(2)}</td>
        </tr>
      `;
      return;
    }

    this.tableBodyEl.innerHTML = this.decomposed
      .map((comp, idx) => {
        const col = pal.compColors[idx % pal.compColors.length];
        const vStr = `${comp.vCenter >= 0 ? '+' : ''}${comp.vCenter.toFixed(1)}${comp.dv !== null ? ` ± ${comp.dv.toFixed(1)}` : ''}`;
        const bStr = `${comp.bDoppler.toFixed(1)}${comp.db !== null ? ` ± ${comp.db.toFixed(1)}` : ''}`;
        const logNStr = comp.isLowerLimit
          ? `&gt;${(comp.logNLo !== null ? Math.min(comp.logN, comp.logNLo) : comp.logN).toFixed(2)}<span class="ion-sat-tag">SAT</span>`
          : `${comp.logN.toFixed(2)}${comp.dlogN !== null ? ` ± ${comp.dlogN.toFixed(2)}` : ''}`;
        const cEw = comp.ewMilliA >= 10 ? comp.ewMilliA.toFixed(1) : comp.ewMilliA.toFixed(2);
        const cChiCol =
          comp.localChi2Red <= 1.6 ? pal.emerald : comp.localChi2Red <= 3.0 ? pal.gold : pal.outlierDot;
        return `
          <tr data-comp-idx="${idx}">
            <td><span class="ion-comp-swatch" style="color:${col};"></span>#${comp.index}</td>
            <td>${vStr}</td>
            <td>${bStr}</td>
            <td>${logNStr}</td>
            <td>${cEw}</td>
            <td style="color:${cChiCol};">${comp.localChi2Red.toFixed(2)}</td>
          </tr>
        `;
      })
      .join('');

    // Weighted summary footer
    let sumN = 0;
    let sumNv = 0;
    for (const c of this.decomposed) {
      const nVal = Math.pow(10, c.isLowerLimit && c.logNLo !== null ? Math.min(c.logN, c.logNLo) : c.logN);
      if (Number.isFinite(nVal) && nVal > 0) {
        sumN += nVal;
        sumNv += nVal * c.vCenter;
      }
    }
    const vMean = sumN > 0 ? sumNv / sumN : 0;
    let sumVar = 0;
    for (const c of this.decomposed) {
      const nVal = Math.pow(10, c.isLowerLimit && c.logNLo !== null ? Math.min(c.logN, c.logNLo) : c.logN);
      if (Number.isFinite(nVal) && nVal > 0) {
        const dv = c.vCenter - vMean;
        sumVar += nVal * (c.bDoppler * c.bDoppler + 2 * dv * dv);
      }
    }
    const bEff = sumN > 0 ? Math.sqrt(Math.max(4, sumVar / sumN)) : 0;

    this.tableFootEl.innerHTML = `
      <tr>
        <td>Total (${this.decomposed.length})</td>
        <td>${vMean >= 0 ? '+' : ''}${vMean.toFixed(1)}</td>
        <td>${bEff.toFixed(1)} (b<sub>eff</sub>)</td>
        <td>${this.activeLogNTotal.toFixed(2)}</td>
        <td>${ewStr}</td>
        <td style="color:${chiCol};">${this.globalChi2Red.toFixed(2)}</td>
      </tr>
    `;

    this.tableBodyEl.querySelectorAll<HTMLTableRowElement>('tr[data-comp-idx]').forEach((tr) => {
      const idx = Number(tr.dataset.compIdx);
      tr.addEventListener('pointerenter', () => {
        this.hoveredCompIdx = idx;
        tr.classList.add('is-hovered');
        this.draw();
      });
      tr.addEventListener('pointerleave', () => {
        if (this.hoveredCompIdx === idx) this.hoveredCompIdx = null;
        tr.classList.remove('is-hovered');
        this.draw();
      });
    });
  }

  private updateHoverHud(vKms: number): void {
    if (!this.context) return;
    const { spec } = this.context;
    const v = spec.velocity;
    const n = v.length;
    if (n === 0) return;

    const frac = (vKms - v[0]) / Math.max(1e-6, v[n - 1] - v[0]);
    const idx = Math.max(0, Math.min(n - 1, Math.round(frac * (n - 1))));
    const fObs = spec.noisy.length === n ? spec.noisy[idx] : spec.intrinsic[idx] ?? 1;
    const fMod = this.activeModelFlux[idx] ?? 1;
    const tau = Math.max(0, -Math.log(Math.max(1e-4, Math.min(1, fMod))));
    const res = this.residualsNorm[idx] ?? 0;

    if (this.xAxisMode === 'wave') {
      const atom = getAtomicParams(spec);
      const lam = velocityToRestWavelength(vKms, atom.lam0A);
      const lamDec = atom.lam0A >= 100 ? 3 : 4;
      this.hudEl.innerHTML = `<span>λ<sub>rest</sub> = ${lam.toFixed(lamDec)} Å (v = ${vKms >= 0 ? '+' : ''}${vKms.toFixed(1)} km/s)</span><span class="v-sep" aria-hidden="true"></span><span>F = ${fObs.toFixed(3)} (mod ${fMod.toFixed(3)})</span><span class="v-sep" aria-hidden="true"></span><span>τ = ${tau.toFixed(3)}</span><span class="v-sep" aria-hidden="true"></span><span>O−C = ${res >= 0 ? '+' : ''}${res.toFixed(2)}σ</span>`;
    } else {
      this.hudEl.innerHTML = `<span>v = ${vKms >= 0 ? '+' : ''}${vKms.toFixed(1)} km/s</span><span class="v-sep" aria-hidden="true"></span><span>F = ${fObs.toFixed(3)} (mod ${fMod.toFixed(3)})</span><span class="v-sep" aria-hidden="true"></span><span>τ = ${tau.toFixed(3)}</span><span class="v-sep" aria-hidden="true"></span><span>O−C = ${res >= 0 ? '+' : ''}${res.toFixed(2)}σ</span>`;
    }
    this.hudEl.classList.add('visible');
  }

  private dispatchVelocityHighlight(vKms: number): void {
    if (!this.context) return;
    const now = performance.now();
    if (now - this.lastHighlightSentAt < 60) return;
    this.lastHighlightSentAt = now;
    const { spec, state } = this.context;
    window.dispatchEvent(
      new CustomEvent('cgs:highlight-velocity', {
        detail: {
          active: true,
          pinned: false,
          v_kms: Number(vKms.toFixed(2)),
          ion: spec.label,
          logN: this.activeLogNTotal,
          ew_mA: this.activeEwMilliA,
          band: spec.band,
          velWindow: state.spectraControls.velWindow,
        },
      }),
    );
  }

  private resizeCanvas(): void {
    const w = this.canvasWrap.clientWidth;
    const h = this.canvasWrap.clientHeight;
    if (w <= 0 || h <= 0) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.canvas.width = Math.round(w * dpr);
    this.canvas.height = Math.round(h * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.draw();
  }

  private draw(): void {
    if (!this.context) return;
    const w = this.canvasWrap.clientWidth;
    const h = this.canvasWrap.clientHeight;
    if (w <= 0 || h <= 0) return;
    this.lastLayout = this.renderFigure(this.ctx, w, h, { forExport: false });
  }

  private renderFigure(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    opts: { forExport: boolean },
  ): CanvasLayout {
    const context = this.context!;
    const { spec, state } = context;
    const pal = readZoomPalette(store.get().theme === 'light');
    const [fullMin, fullMax] = this.getFullVelocityBounds();
    const vMin = this.zoomRange ? this.zoomRange[0] : fullMin;
    const vMax = this.zoomRange ? this.zoomRange[1] : fullMax;

    const isWaveAxis = this.xAxisMode === 'wave';
    const atom = getAtomicParams(spec);
    const lam0A = atom.lam0A;
    const topHeaderH = opts.forExport ? 44 : 0;
    const footerH = opts.forExport ? 26 : 0;
    const pad = { top: 16 + topHeaderH, right: 22, bottom: 48 + footerH, left: 68 };
    const panelGap = isWaveAxis ? 26 : 12;
    const usableH = Math.max(120, h - pad.top - pad.bottom - panelGap);
    const topH = Math.round(usableH * 0.7);
    const botH = usableH - topH;
    const plotX = pad.left;
    const plotW = Math.max(120, w - pad.left - pad.right);
    const topY = pad.top;
    const botY = topY + topH + panelGap;

    const fMin = -0.08;
    const fMax = 1.26;

    // Determine symmetric residual range comfortably framing ±1σ and ±3σ
    let maxAbsRes = 3.2;
    const v = spec.velocity;
    const n = v.length;
    for (let i = 0; i < n; i++) {
      if (v[i] < vMin || v[i] > vMax) continue;
      const a = Math.abs(this.residualsNorm[i] ?? 0);
      if (Number.isFinite(a) && a > maxAbsRes) maxAbsRes = a;
    }
    const rLim = Math.max(4.0, Math.min(8.5, Math.ceil(maxAbsRes * 1.12)));

    const mapX = (vel: number) => plotX + ((vel - vMin) / Math.max(1e-6, vMax - vMin)) * plotW;
    const mapF = (flux: number) => topY + (1 - (flux - fMin) / (fMax - fMin)) * topH;
    const mapR = (res: number) => botY + (1 - (res + rLim) / (2 * rLim)) * botH;

    // Clear full canvas
    ctx.save();
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = pal.canvasBg;
    ctx.fillRect(0, 0, w, h);

    // Optional publication header/footer when exporting 2x Retina PNG
    if (opts.forExport) {
      const waveStr = spec.wavelengthA >= 100 ? spec.wavelengthA.toFixed(2) : spec.wavelengthA.toFixed(3);
      ctx.fillStyle = pal.bandColor[spec.band];
      ctx.beginPath();
      ctx.arc(plotX + 5, 24, 4, 0, Math.PI * 2);
      ctx.fill();

      ctx.font = `600 14px ${UI_FONT}`;
      ctx.fillStyle = pal.textPrimary;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(`${spec.label}  (λ ${waveStr} Å, ${spec.band})`, plotX + 16, 24);

      ctx.font = `500 12px ${UI_FONT}`;
      ctx.fillStyle = pal.textSecondary;
      ctx.textAlign = 'right';
      ctx.fillText(
        `${state.activeObject.name}  |  ${this.formatImpactForContext()}  |  R = ${this.activeR.toLocaleString()}, S/N = ${state.spectraControls.snr}`,
        plotX + plotW,
        24,
      );

      ctx.font = `500 11.5px ${UI_FONT}`;
      ctx.fillStyle = pal.textMuted;
      ctx.textAlign = 'left';
      const kinSummary = this.activeKinematics
        ? `  |  dv90 = ${this.activeKinematics.dv90Kms.toFixed(1)} km/s  |  log N_AOD ${this.activeKinematics.saturated ? '>' : '='} ${this.activeKinematics.logNAod.toFixed(2)}`
        : '';
      ctx.fillText(
        `log10 N = ${this.activeLogNTotal.toFixed(2)} cm^-2  |  EW = ${this.activeEwMilliA.toFixed(1)} mA${kinSummary}  |  chi2_red = ${this.globalChi2Red.toFixed(2)}`,
        plotX,
        h - 12,
      );
      ctx.textAlign = 'right';
      ctx.fillText(`Cosmic Gas Studio / ${sanitizeDots(context.sourceLabel)}`, plotX + plotW, h - 12);
    }

    // X-axis tick positions (shared by both flux and residual panels)
    const xTicks: Array<{ vel: number; label: string }> = [];
    if (isWaveAxis) {
      const lamMin = velocityToRestWavelength(vMin, lam0A);
      const lamMax = velocityToRestWavelength(vMax, lam0A);
      const { step, decimals } = chooseNiceWaveStep(
        lamMax - lamMin,
        Math.max(4, Math.floor(plotW / 140)),
      );
      const firstLam = Math.ceil(lamMin / step) * step;
      for (let lam = firstLam; lam <= lamMax + step * 1e-6; lam += step) {
        const rounded = Math.round(lam / step) * step;
        const vel = restWavelengthToVelocity(rounded, lam0A);
        xTicks.push({ vel, label: `${rounded.toFixed(decimals)} Å` });
      }
    } else {
      const tickStep = chooseNiceStep(vMax - vMin, Math.max(4, Math.floor(plotW / 110)));
      const firstTick = Math.ceil(vMin / tickStep) * tickStep;
      for (let tv = firstTick; tv <= vMax + 1e-6; tv += tickStep) {
        const rounded = Math.round(tv * 100) / 100;
        xTicks.push({ vel: rounded, label: rounded > 0 ? `+${rounded}` : String(rounded) });
      }
    }

    // ==================== TOP PANEL (70%): NORMALIZED FLUX ====================
    ctx.fillStyle = pal.panelBg;
    ctx.strokeStyle = pal.borderHairline;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(plotX, topY, plotW, topH, 8);
    ctx.fill();
    ctx.stroke();

    ctx.save();
    ctx.beginPath();
    ctx.roundRect(plotX + 1, topY + 1, plotW - 2, topH - 2, 7);
    ctx.clip();

    // Grid lines (flux & velocity/wavelength)
    const fTicks = [0.0, 0.25, 0.5, 0.75, 1.0];
    ctx.strokeStyle = pal.gridLine;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (const ft of fTicks) {
      const gy = Math.round(mapF(ft)) + 0.5;
      ctx.moveTo(plotX, gy);
      ctx.lineTo(plotX + plotW, gy);
    }
    for (const tk of xTicks) {
      const gx = Math.round(mapX(tk.vel)) + 0.5;
      ctx.moveTo(gx, topY);
      ctx.lineTo(gx, topY + topH);
    }
    ctx.stroke();

    // Prochaska & Wolfe (1997) Δv_90 [v05, v95] shaded interval + vertical dashed markers
    if (this.activeKinematics && this.activeKinematics.dv90Kms > 0.5) {
      const x05 = mapX(this.activeKinematics.v05Kms);
      const x95 = mapX(this.activeKinematics.v95Kms);
      const rx0 = Math.max(plotX, Math.min(x05, x95));
      const rx1 = Math.min(plotX + plotW, Math.max(x05, x95));
      if (rx1 > rx0) {
        ctx.save();
        ctx.fillStyle = pal.dv90Fill;
        ctx.fillRect(rx0, topY, rx1 - rx0, topH);

        ctx.strokeStyle = pal.dv90Stroke;
        ctx.lineWidth = 1.2;
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        if (x05 >= plotX && x05 <= plotX + plotW) {
          const mx = Math.round(x05) + 0.5;
          ctx.moveTo(mx, topY);
          ctx.lineTo(mx, topY + topH);
        }
        if (x95 >= plotX && x95 <= plotX + plotW) {
          const mx = Math.round(x95) + 0.5;
          ctx.moveTo(mx, topY);
          ctx.lineTo(mx, topY + topH);
        }
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.restore();
      }
    }

    // Emphasized Continuum (F=1.0), Zero flux (F=0.0), and Systemic v=0 reference lines
    ctx.strokeStyle = pal.zeroLine;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    const yCont = Math.round(mapF(1.0)) + 0.5;
    ctx.moveTo(plotX, yCont);
    ctx.lineTo(plotX + plotW, yCont);
    if (vMin <= 0 && vMax >= 0) {
      const xZero = Math.round(mapX(0)) + 0.5;
      ctx.moveTo(xZero, topY);
      ctx.lineTo(xZero, topY + topH);
    }
    ctx.stroke();
    ctx.setLineDash([]);

    // Precompute screen X coordinates
    const xs = new Float64Array(n);
    for (let i = 0; i < n; i++) xs[i] = mapX(v[i]);

    // 1) Subtle ±1σ noise envelope around Voigt model
    if (this.showModel && this.activeModelFlux.length === n) {
      ctx.beginPath();
      let started = false;
      for (let i = 0; i < n; i++) {
        if (v[i] < vMin - 20 || v[i] > vMax + 20) continue;
        const py = mapF(Math.min(fMax, this.activeModelFlux[i] + this.activeSigma));
        if (!started) {
          ctx.moveTo(xs[i], py);
          started = true;
        } else {
          ctx.lineTo(xs[i], py);
        }
      }
      for (let i = n - 1; i >= 0; i--) {
        if (v[i] < vMin - 20 || v[i] > vMax + 20) continue;
        const py = mapF(Math.max(fMin, this.activeModelFlux[i] - this.activeSigma));
        ctx.lineTo(xs[i], py);
      }
      if (started) {
        ctx.closePath();
        ctx.fillStyle = pal.obsFillTint;
        ctx.fill();
      }
    }

    // 2) Intrinsic unconvolved profile (subtle reference line)
    if (this.showIntrinsic && spec.intrinsic.length === n) {
      ctx.strokeStyle = pal.intrinsicStroke;
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      let started = false;
      for (let i = 0; i < n; i++) {
        if (v[i] < vMin - 20 || v[i] > vMax + 20) continue;
        const py = mapF(spec.intrinsic[i]);
        if (!started) {
          ctx.moveTo(xs[i], py);
          started = true;
        } else {
          ctx.lineTo(xs[i], py);
        }
      }
      if (started) ctx.stroke();
    }

    // 3) Noisy observation rendered as true `steps-mid` histogram
    if (this.showObs && spec.noisy.length === n) {
      const ysObs = new Float64Array(n);
      for (let i = 0; i < n; i++) ysObs[i] = mapF(spec.noisy[i]);
      ctx.strokeStyle = pal.obsStepStroke;
      ctx.lineWidth = 1.25;
      drawStepsMid(ctx, xs, ysObs, n, plotX - 4, plotX + plotW + 4);
    }

    // 4) Individual dashed Voigt component decompositions + numbered ticks
    if (this.showComponents && this.decomposed.length > 0) {
      const tickLabels: Array<{ x: number; text: string; color: string; bold: boolean; yBase: number }> = [];
      for (let ci = 0; ci < this.decomposed.length; ci++) {
        const comp = this.decomposed[ci];
        const col = pal.compColors[ci % pal.compColors.length];
        const isHi = this.hoveredCompIdx === ci;
        const isDim = this.hoveredCompIdx !== null && !isHi;

        ctx.save();
        ctx.strokeStyle = col;
        ctx.globalAlpha = isDim ? 0.25 : isHi ? 1.0 : 0.84;
        ctx.lineWidth = isHi ? 2.25 : 1.4;
        ctx.setLineDash(isHi ? [7, 3] : [5, 3.5]);
        ctx.beginPath();
        let started = false;
        for (let i = 0; i < n; i++) {
          if (v[i] < vMin - 20 || v[i] > vMax + 20) continue;
          const py = mapF(comp.flux[i]);
          if (!started) {
            ctx.moveTo(xs[i], py);
            started = true;
          } else {
            ctx.lineTo(xs[i], py);
          }
        }
        if (started) ctx.stroke();
        ctx.setLineDash([]);

        // Numbered component centroid tick above F = 1.0
        if (comp.vCenter >= vMin && comp.vCenter <= vMax) {
          const cx = mapX(comp.vCenter);
          const yTickBot = mapF(1.03);
          const yTickTop = mapF(1.115);
          ctx.lineWidth = isHi ? 2.0 : 1.35;
          ctx.beginPath();
          if (comp.isLowerLimit) ctx.setLineDash([2, 2]);
          ctx.moveTo(cx, yTickBot);
          ctx.lineTo(cx, yTickTop);
          ctx.stroke();
          ctx.setLineDash([]);

          tickLabels.push({
            x: cx,
            text: String(comp.index),
            color: col,
            bold: isHi,
            yBase: yTickTop - 3,
          });
        }
        ctx.restore();
      }

      // De-overlap adjacent component tick labels horizontally so close doublets stay legible
      if (tickLabels.length > 0) {
        tickLabels.sort((a, b) => a.x - b.x);
        const minGap = 15;
        for (let i = 1; i < tickLabels.length; i++) {
          if (tickLabels[i].x - tickLabels[i - 1].x < minGap) {
            const mid = (tickLabels[i].x + tickLabels[i - 1].x) * 0.5;
            tickLabels[i - 1].x = mid - minGap * 0.5;
            tickLabels[i].x = mid + minGap * 0.5;
          }
        }
        ctx.save();
        ctx.textAlign = 'center';
        ctx.textBaseline = 'bottom';
        for (const lbl of tickLabels) {
          const lx = Math.max(plotX + 10, Math.min(plotX + plotW - 10, lbl.x));
          ctx.font = `${lbl.bold ? '700' : '600'} 12px ${UI_FONT}`;
          ctx.fillStyle = lbl.color;
          ctx.fillText(lbl.text, lx, lbl.yBase);
        }
        ctx.restore();
      }
    }

    // 5) Composite Voigt model curve (bold publication gold)
    if (this.showModel && this.activeModelFlux.length === n) {
      ctx.strokeStyle = pal.modelStroke;
      ctx.lineWidth = 2.25;
      ctx.lineJoin = 'round';
      ctx.beginPath();
      let started = false;
      for (let i = 0; i < n; i++) {
        if (v[i] < vMin - 20 || v[i] > vMax + 20) continue;
        const py = mapF(this.activeModelFlux[i]);
        if (!started) {
          ctx.moveTo(xs[i], py);
          started = true;
        } else {
          ctx.lineTo(xs[i], py);
        }
      }
      if (started) ctx.stroke();
    }

    // Translucent amber/gold EW/AOD caliper region + vertical edge handles on top panel
    if (this.caliperWindow) {
      const cx0 = mapX(this.caliperWindow[0]);
      const cx1 = mapX(this.caliperWindow[1]);
      const rx0 = Math.max(plotX, Math.min(cx0, cx1));
      const rx1 = Math.min(plotX + plotW, Math.max(cx0, cx1));
      if (rx1 > rx0) {
        ctx.save();
        ctx.fillStyle = pal.caliperFill;
        ctx.fillRect(rx0, topY, rx1 - rx0, topH);

        ctx.strokeStyle = pal.caliperStroke;
        ctx.lineWidth = 1.75;
        const drawHandle = (hx: number) => {
          if (hx < plotX - 1 || hx > plotX + plotW + 1) return;
          const sx = Math.round(hx) + 0.5;
          ctx.beginPath();
          ctx.moveTo(sx, topY);
          ctx.lineTo(sx, topY + topH);
          ctx.stroke();

          const hw = 6;
          const hh = 24;
          const hy = topY + Math.round(topH * 0.44 - hh * 0.5);
          ctx.fillStyle = pal.caliperHandleFill;
          ctx.strokeStyle = pal.caliperHandleStroke;
          ctx.lineWidth = 1.25;
          ctx.beginPath();
          ctx.roundRect(sx - hw * 0.5, hy, hw, hh, 3);
          ctx.fill();
          ctx.stroke();
          ctx.strokeStyle = pal.caliperStroke;
          ctx.lineWidth = 1.75;
        };
        drawHandle(cx0);
        drawHandle(cx1);

        // Compact amber range pill near top of caliper region when wide enough
        const dec = this.caliperWindow[1] - this.caliperWindow[0] >= 30 ? 0 : 1;
        const lbl = `[${formatSignedVelocity(this.caliperWindow[0], dec)}, ${formatSignedVelocity(this.caliperWindow[1], dec)}] km/s`;
        ctx.font = `600 10.5px ${UI_FONT}`;
        const pillW = Math.ceil(ctx.measureText(lbl).width) + 12;
        const pillH = 18;
        if (rx1 - rx0 >= 44) {
          const px = Math.max(
            plotX + 6,
            Math.min(plotX + plotW - pillW - 6, (rx0 + rx1) * 0.5 - pillW * 0.5),
          );
          const py = this.hoverVel !== null && !opts.forExport ? topY + 34 : topY + 7;
          ctx.fillStyle = pal.caliperLabelBg;
          ctx.strokeStyle = pal.caliperStroke;
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.roundRect(px, py, pillW, pillH, 5);
          ctx.fill();
          ctx.stroke();
          ctx.fillStyle = pal.caliperLabelText;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(lbl, px + pillW * 0.5, py + pillH * 0.5 + 0.5);
        }
        ctx.restore();
      }
    }

    // Drag-zoom selection overlay on top panel
    if (
      !opts.forExport &&
      this.dragMode === 'zoom' &&
      this.dragStartX !== null &&
      this.dragCurX !== null
    ) {
      const bx0 = Math.min(this.dragStartX, this.dragCurX);
      const bx1 = Math.max(this.dragStartX, this.dragCurX);
      ctx.fillStyle = pal.zoomBrushFill;
      ctx.fillRect(bx0, topY, bx1 - bx0, topH);
      ctx.strokeStyle = pal.zoomBrushStroke;
      ctx.lineWidth = 1;
      ctx.strokeRect(bx0 + 0.5, topY, Math.max(1, bx1 - bx0 - 1), topH);
    }

    // Crosshair on top panel
    if (!opts.forExport && this.hoverVel !== null && this.hoverVel >= vMin && this.hoverVel <= vMax) {
      const hx = mapX(this.hoverVel);
      const frac = (this.hoverVel - v[0]) / Math.max(1e-6, v[n - 1] - v[0]);
      const pix = Math.max(0, Math.min(n - 1, Math.round(frac * (n - 1))));
      const fMod = this.activeModelFlux[pix] ?? 1;
      const hy = mapF(fMod);

      ctx.strokeStyle = pal.accentBorder;
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(hx, topY);
      ctx.lineTo(hx, topY + topH);
      ctx.moveTo(plotX, hy);
      ctx.lineTo(plotX + plotW, hy);
      ctx.stroke();
      ctx.setLineDash([]);

      ctx.fillStyle = pal.modelStroke;
      ctx.strokeStyle = pal.panelBg;
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.arc(hx, hy, 4.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }

    // Subtle inline legend inside top-left of top panel
    ctx.save();
    const legItems: Array<{ label: string; color: string; dashed?: boolean; thick?: boolean }> = [];
    if (this.showObs) legItems.push({ label: 'Obs (steps-mid)', color: pal.obsStepStroke });
    if (this.showModel) legItems.push({ label: 'Composite Voigt', color: pal.modelStroke, thick: true });
    if (this.showComponents && this.decomposed.length > 0) {
      legItems.push({
        label: `Components (${this.decomposed.length})`,
        color: pal.compColors[0],
        dashed: true,
      });
    }
    if (this.showIntrinsic) legItems.push({ label: 'Intrinsic', color: pal.intrinsicStroke });
    if (this.activeKinematics && this.activeKinematics.dv90Kms > 0.5) {
      legItems.push({ label: 'Δv₉₀', color: pal.dv90Stroke, dashed: true });
    }

    if (legItems.length > 0) {
      ctx.font = `500 12px ${UI_FONT}`;
      const padX = 10;
      const itemGap = 13;
      const swatchSpan = 19;
      let totalW = padX * 2;
      for (let i = 0; i < legItems.length; i++) {
        totalW += swatchSpan + ctx.measureText(legItems[i].label).width;
        if (i < legItems.length - 1) totalW += itemGap;
      }
      const boxW = Math.min(plotW - 16, Math.ceil(totalW));
      const boxH = 22;
      const lx = plotX + 8;
      const ly = topY + topH - boxH - 6;
      ctx.fillStyle = pal.isLight ? 'rgba(255,255,255,0.90)' : 'rgba(12,14,20,0.86)';
      ctx.strokeStyle = pal.borderHairline;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(lx, ly, boxW, boxH, 6);
      ctx.fill();
      ctx.stroke();

      // Companion Δv_90 badge on bottom-right, aligned with legend so it never collides with top component ticks
      if (this.activeKinematics && this.activeKinematics.dv90Kms > 0.5) {
        const dvTag = `Δv₉₀ = ${this.activeKinematics.dv90Kms.toFixed(0)} km/s`;
        ctx.font = `600 12px ${UI_FONT}`;
        const dvW = Math.ceil(ctx.measureText(dvTag).width) + 16;
        const dvX = plotX + plotW - dvW - 8;
        if (dvX > lx + boxW + 8) {
          ctx.fillStyle = pal.isLight ? 'rgba(255,255,255,0.94)' : 'rgba(12,14,20,0.90)';
          ctx.strokeStyle = pal.dv90Stroke;
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.roundRect(dvX, ly, dvW, boxH, 6);
          ctx.fill();
          ctx.stroke();

          ctx.fillStyle = pal.dv90Text;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(dvTag, dvX + dvW * 0.5, ly + boxH * 0.5 + 0.5);
        }
        ctx.font = `500 12px ${UI_FONT}`;
      }

      let cx = lx + padX;
      const cy = ly + boxH * 0.5;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      for (const item of legItems) {
        const tw = ctx.measureText(item.label).width;
        if (cx + swatchSpan + tw > lx + boxW - padX + 1) break;
        ctx.strokeStyle = item.color;
        ctx.lineWidth = item.thick ? 2.2 : 1.5;
        ctx.setLineDash(item.dashed ? [4, 2.5] : []);
        ctx.beginPath();
        ctx.moveTo(cx, cy);
        ctx.lineTo(cx + 14, cy);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = pal.textSecondary;
        ctx.fillText(item.label, cx + swatchSpan, cy + 0.5);
        cx += swatchSpan + tw + itemGap;
      }
    }
    ctx.restore();

    ctx.restore(); // end top panel clip

    // ==================== BOTTOM PANEL (30%): O - C RESIDUALS ====================
    ctx.fillStyle = pal.panelBg;
    ctx.strokeStyle = pal.borderHairline;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(plotX, botY, plotW, botH, 8);
    ctx.fill();
    ctx.stroke();

    ctx.save();
    ctx.beginPath();
    ctx.roundRect(plotX + 1, botY + 1, plotW - 2, botH - 2, 7);
    ctx.clip();

    // ±3σ outer band
    const yP3 = mapR(3);
    const yM3 = mapR(-3);
    ctx.fillStyle = pal.band3Fill;
    ctx.fillRect(plotX, yP3, plotW, yM3 - yP3);

    // ±1σ inner band
    const yP1 = mapR(1);
    const yM1 = mapR(-1);
    ctx.fillStyle = pal.band1Fill;
    ctx.fillRect(plotX, yP1, plotW, yM1 - yP1);

    // Vertical velocity/wavelength grid lines
    ctx.strokeStyle = pal.gridLine;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (const tk of xTicks) {
      const gx = Math.round(mapX(tk.vel)) + 0.5;
      ctx.moveTo(gx, botY);
      ctx.lineTo(gx, botY + botH);
    }
    ctx.stroke();

    // ±3σ dotted lines
    ctx.strokeStyle = pal.band3Stroke;
    ctx.lineWidth = 1;
    ctx.setLineDash([2, 3]);
    ctx.beginPath();
    ctx.moveTo(plotX, yP3);
    ctx.lineTo(plotX + plotW, yP3);
    ctx.moveTo(plotX, yM3);
    ctx.lineTo(plotX + plotW, yM3);
    ctx.stroke();

    // ±1σ dashed lines
    ctx.strokeStyle = pal.band1Stroke;
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    ctx.moveTo(plotX, yP1);
    ctx.lineTo(plotX + plotW, yP1);
    ctx.moveTo(plotX, yM1);
    ctx.lineTo(plotX + plotW, yM1);
    ctx.stroke();
    ctx.setLineDash([]);

    // Zero residual baseline & v=0 line
    ctx.strokeStyle = pal.zeroLine;
    ctx.lineWidth = 1;
    const yZeroR = Math.round(mapR(0)) + 0.5;
    ctx.beginPath();
    ctx.moveTo(plotX, yZeroR);
    ctx.lineTo(plotX + plotW, yZeroR);
    if (vMin <= 0 && vMax >= 0) {
      const xZero = Math.round(mapX(0)) + 0.5;
      ctx.moveTo(xZero, botY);
      ctx.lineTo(xZero, botY + botH);
    }
    ctx.stroke();

    // Normalized residual steps-mid curve + >3σ outlier dots
    if (this.residualsNorm.length === n) {
      const ysRes = new Float64Array(n);
      for (let i = 0; i < n; i++) {
        ysRes[i] = mapR(Math.max(-rLim, Math.min(rLim, this.residualsNorm[i])));
      }
      ctx.strokeStyle = pal.residualStroke;
      ctx.lineWidth = 1.15;
      drawStepsMid(ctx, xs, ysRes, n, plotX - 4, plotX + plotW + 4);

      ctx.fillStyle = pal.outlierDot;
      for (let i = 0; i < n; i++) {
        if (v[i] < vMin || v[i] > vMax) continue;
        if (Math.abs(this.residualsNorm[i]) > 3.0) {
          ctx.beginPath();
          ctx.arc(xs[i], ysRes[i], 2.4, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }

    // Inline right-edge ±1σ / ±3σ tags (de-overlapped vertically on compact modal heights)
    ctx.font = `600 11.5px ${UI_FONT}`;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = pal.band3Stroke;
    ctx.fillText('+3σ', plotX + plotW - 7, yP3 + 8);
    ctx.fillText('−3σ', plotX + plotW - 7, yM3 - 8);
    if (yP1 - yP3 >= 18) {
      ctx.fillStyle = pal.band1Stroke;
      ctx.fillText('+1σ', plotX + plotW - 7, yP1 + 7);
      ctx.fillText('−1σ', plotX + plotW - 7, yM1 - 7);
    }

    // Translucent amber/gold EW/AOD caliper region + vertical edge handles on residual panel
    if (this.caliperWindow) {
      const cx0 = mapX(this.caliperWindow[0]);
      const cx1 = mapX(this.caliperWindow[1]);
      const rx0 = Math.max(plotX, Math.min(cx0, cx1));
      const rx1 = Math.min(plotX + plotW, Math.max(cx0, cx1));
      if (rx1 > rx0) {
        ctx.save();
        ctx.fillStyle = pal.caliperFill;
        ctx.fillRect(rx0, botY, rx1 - rx0, botH);

        ctx.strokeStyle = pal.caliperStroke;
        ctx.lineWidth = 1.75;
        const drawBotHandle = (hx: number) => {
          if (hx < plotX - 1 || hx > plotX + plotW + 1) return;
          const sx = Math.round(hx) + 0.5;
          ctx.beginPath();
          ctx.moveTo(sx, botY);
          ctx.lineTo(sx, botY + botH);
          ctx.stroke();

          const hw = 5;
          const hh = Math.min(16, Math.max(10, Math.round(botH * 0.28)));
          const hy = botY + Math.round((botH - hh) * 0.5);
          ctx.fillStyle = pal.caliperHandleFill;
          ctx.strokeStyle = pal.caliperHandleStroke;
          ctx.lineWidth = 1.1;
          ctx.beginPath();
          ctx.roundRect(sx - hw * 0.5, hy, hw, hh, 2.5);
          ctx.fill();
          ctx.stroke();
          ctx.strokeStyle = pal.caliperStroke;
          ctx.lineWidth = 1.75;
        };
        drawBotHandle(cx0);
        drawBotHandle(cx1);
        ctx.restore();
      }
    }

    // Drag-zoom selection overlay on bottom panel
    if (
      !opts.forExport &&
      this.dragMode === 'zoom' &&
      this.dragStartX !== null &&
      this.dragCurX !== null
    ) {
      const bx0 = Math.min(this.dragStartX, this.dragCurX);
      const bx1 = Math.max(this.dragStartX, this.dragCurX);
      ctx.fillStyle = pal.zoomBrushFill;
      ctx.fillRect(bx0, botY, bx1 - bx0, botH);
      ctx.strokeStyle = pal.zoomBrushStroke;
      ctx.lineWidth = 1;
      ctx.strokeRect(bx0 + 0.5, botY, Math.max(1, bx1 - bx0 - 1), botH);
    }

    // Synced hover crosshair on bottom panel
    if (!opts.forExport && this.hoverVel !== null && this.hoverVel >= vMin && this.hoverVel <= vMax) {
      const hx = mapX(this.hoverVel);
      const frac = (this.hoverVel - v[0]) / Math.max(1e-6, v[n - 1] - v[0]);
      const pix = Math.max(0, Math.min(n - 1, Math.round(frac * (n - 1))));
      const rVal = Math.max(-rLim, Math.min(rLim, this.residualsNorm[pix] ?? 0));
      const hy = mapR(rVal);

      ctx.strokeStyle = pal.accentBorder;
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(hx, botY);
      ctx.lineTo(hx, botY + botH);
      ctx.stroke();
      ctx.setLineDash([]);

      ctx.fillStyle = Math.abs(rVal) > 3 ? pal.outlierDot : pal.gold;
      ctx.strokeStyle = pal.panelBg;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(hx, hy, 3.6, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }

    ctx.restore(); // end bottom panel clip

    // ==================== AXES, TICKS & LABELS ====================
    ctx.font = `500 12px ${UI_FONT}`;
    ctx.fillStyle = pal.textSecondary;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (const ft of fTicks) {
      ctx.fillText(ft.toFixed(2), plotX - 9, mapF(ft));
    }

    // Top Y-axis label
    ctx.save();
    ctx.translate(18, topY + topH / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.font = `600 13px ${UI_FONT}`;
    ctx.fillStyle = pal.textPrimary;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('Normalized Flux', 0, 0);
    ctx.restore();

    // Bottom Y-axis ticks & label
    ctx.font = `500 12px ${UI_FONT}`;
    ctx.fillStyle = pal.textSecondary;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    ctx.fillText('+3', plotX - 9, yP3);
    ctx.fillText('0', plotX - 9, yZeroR);
    ctx.fillText('−3', plotX - 9, yM3);

    ctx.save();
    ctx.translate(18, botY + botH / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.font = `600 12.5px ${UI_FONT}`;
    ctx.fillStyle = pal.textPrimary;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('(O − C) / σ', 0, 0);
    ctx.restore();

    // X-axis ticks & title (velocity or rest-frame wavelength on both flux and residual panels)
    ctx.font = `500 12px ${UI_FONT}`;
    ctx.fillStyle = pal.textSecondary;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    const edgeMargin = isWaveAxis ? 38 : 14;
    const minTickGap = isWaveAxis ? 68 : 38;
    let lastTickX = -Infinity;
    for (const tk of xTicks) {
      const tx = mapX(tk.vel);
      if (tx < plotX + edgeMargin || tx > plotX + plotW - edgeMargin) continue;
      if (tx - lastTickX < minTickGap) continue;
      lastTickX = tx;
      if (isWaveAxis) {
        ctx.fillText(tk.label, tx, topY + topH + 5);
      }
      ctx.fillText(tk.label, tx, botY + botH + 7);
    }

    ctx.font = `600 13px ${UI_FONT}`;
    ctx.fillStyle = pal.textPrimary;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillText(
      isWaveAxis ? 'Rest Wavelength λ_rest [Å]' : 'Velocity [km/s]',
      plotX + plotW / 2,
      botY + botH + 26,
    );

    ctx.restore();

    return { w, h, plotX, plotW, topY, topH, botY, botH, vMin, vMax, fMin, fMax, rLim };
  }

  private exportPng(): void {
    if (!this.context) return;
    const logicalW = 960;
    const logicalH = 580;
    const dpr = 2; // 2x Retina publication export (1920x1160 px)
    const offscreen = document.createElement('canvas');
    offscreen.width = logicalW * dpr;
    offscreen.height = logicalH * dpr;
    const offCtx = offscreen.getContext('2d');
    if (!offCtx) return;

    offCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.renderFigure(offCtx, logicalW, logicalH, { forExport: true });

    const safeObj = this.context.state.activeObject.id.replace(/[^a-zA-Z0-9_-]/g, '_');
    const safeIon = this.context.spec.ionId.replace(/[^a-zA-Z0-9_-]/g, '_');
    const url = offscreen.toDataURL('image/png');
    const a = document.createElement('a');
    a.href = url;
    a.download = `cosmic-gas-studio_${safeObj}_${safeIon}_voigt_2x.png`;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  }

  private exportCsv(): void {
    if (!this.context) return;
    const { spec, state } = this.context;
    const n = spec.velocity.length;
    if (n === 0) return;

    const compHeaders = this.decomposed.map((c) => `comp_${c.index}_flux`);
    const header = [
      'velocity_kms',
      'flux_intrinsic',
      'flux_observed',
      'flux_voigt_model',
      'flux_sigma',
      'residual_o_minus_c',
      'residual_norm_sigma',
      'tau_model',
      ...compHeaders,
    ].join(',');

    const rows: string[] = [header];
    const sig = Math.max(0.005, this.activeSigma);
    for (let i = 0; i < n; i++) {
      const vel = spec.velocity[i];
      const fInt = spec.intrinsic[i] ?? 1;
      const fObs = spec.noisy[i] ?? fInt;
      const fMod = this.activeModelFlux[i] ?? 1;
      const diff = fObs - fMod;
      const rNorm = this.residualsNorm[i] ?? diff / sig;
      const tau = Math.max(0, -Math.log(Math.max(1e-4, Math.min(1, fMod))));
      const compVals = this.decomposed.map((c) => (c.flux[i] ?? 1).toFixed(5));
      rows.push(
        [
          vel.toFixed(3),
          fInt.toFixed(5),
          fObs.toFixed(5),
          fMod.toFixed(5),
          sig.toFixed(5),
          diff.toFixed(5),
          rNorm.toFixed(4),
          tau.toFixed(5),
          ...compVals,
        ].join(','),
      );
    }

    const blob = new Blob([rows.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const safeObj = state.activeObject.id.replace(/[^a-zA-Z0-9_-]/g, '_');
    const safeIon = spec.ionId.replace(/[^a-zA-Z0-9_-]/g, '_');
    a.href = url;
    a.download = `cosmic-gas-studio_${safeObj}_${safeIon}_voigt.csv`;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}
