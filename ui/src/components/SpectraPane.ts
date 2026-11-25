import {
  castSightlineRay,
  formatPhysicalLength,
  getPhysicalRayBounds,
  resolveHostedBaseUrl,
  SCALE_PHYSICS,
  toServerAssetUrl,
  unitToKpcFactor,
  type HostedComponentDetail,
  type HostedSightlineMeta,
} from '../api/client';
import {
  clearPinnedRef,
  cloneIonSpectra,
  formatShortCompareLabel,
  getPinnedRef,
  setPinnedRef,
  subscribePinnedRef,
  type PinnedComparisonRef,
} from '../state/comparison';
import {
  computeKinematics,
  copyTextToClipboard,
  formatLatexTable,
  getIonAtomicLine,
  type LatexKinematicsRow,
} from '../lib/kinematics';
import {
  formatObservatoryWindow,
  formatObservedWavelengthA,
  getObservatoryState,
  isInObservatoryBand,
  OBSERVATORY_PRESETS,
  observedWavelengthA,
  setObservedRedshift,
  setObservatoryPreset,
  subscribeObservatory,
  type ObservatoryPreset,
  type ObservatoryState,
} from '../lib/observatories';
import { store } from '../state/store';
import type {
  CosmicObject,
  IonSpectrum,
  LosProfileSample,
  RadialSightlinePoint,
  SpectralBand,
  SpectraViewMode,
  StudioState,
} from '../types';
import { uisfx } from '../utils/uisfx';
import { AnalysisView } from './AnalysisView';
import { IonZoomModal, type IonVoigtRefitPayload } from './IonZoomModal';

const C_KMS = 299792.458;
const UI_FONT = "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Segoe UI', 'Helvetica Neue', system-ui, sans-serif";

function sanitizeDots(text: string): string {
  return text.replace(/\s*[\u00b7\u2022]\s*/g, ' / ');
}

interface ThemePalette {
  isLight: boolean;
  canvasBg: string;
  cardBg: string;
  cardBgSelected: string;
  surface2: string;
  borderHairline: string;
  borderStrong: string;
  gridLine: string;
  textPrimary: string;
  textSecondary: string;
  textMuted: string;
  gold: string;
  accentText: string;
  accentBorder: string;
  accentSoft: string;
  emerald: string;
  noiseStroke: string;
  intrinsicStroke: string;
  voigtStroke: string;
  bandUV: string;
  bandEUV: string;
  bandXray: string;
  detect5: string;
  detect3: string;
  detectWeak: string;
  curvePalette: Record<SpectralBand, string[]>;
}

interface IonMetrics {
  vCen: number;
  bEff: number;
  nComp: number;
  rActive: number;
  sigmaEwMa: number;
  nSigma: number;
  snrMin5: (r: number) => number;
  snrMin3: (r: number) => number;
}

interface FacilitySpec {
  id: string;
  label: string;
  band: SpectralBand;
  r: number;
  snr: number;
  shape: 'circle' | 'diamond' | 'square' | 'triangle';
  labelDx?: number;
  labelDy?: number;
}

const FACILITIES: FacilitySpec[] = [
  { id: 'xrism', label: 'XRISM', band: 'X-ray', r: 1200, snr: 18, shape: 'square', labelDx: 0, labelDy: -18 },
  { id: 'athena', label: 'Athena X-IFU', band: 'X-ray', r: 2500, snr: 45, shape: 'diamond', labelDx: 0, labelDy: -18 },
  { id: 'lem', label: 'LEM', band: 'X-ray', r: 4000, snr: 28, shape: 'triangle', labelDx: 0, labelDy: 19 },
  { id: 'cos', label: 'COS', band: 'UV', r: 18000, snr: 20, shape: 'circle', labelDx: 0, labelDy: 19 },
  { id: 'magaox', label: 'MagAO-X', band: 'UV', r: 35000, snr: 35, shape: 'triangle', labelDx: -16, labelDy: 20 },
  { id: 'hwo', label: 'HWO', band: 'UV', r: 60000, snr: 55, shape: 'diamond', labelDx: 0, labelDy: -18 },
  { id: 'eelt', label: 'E-ELT', band: 'UV', r: 100000, snr: 85, shape: 'square', labelDx: -6, labelDy: -18 },
];

const IONIZATION_ENERGY_ORDER: ReadonlyArray<string> = [
  'HI',
  'MgII',
  'SiII',
  'CII',
  'SiIII',
  'CIII',
  'SiIV',
  'CIV',
  'NV',
  'OVI',
  'NeVIII',
  'OVII',
  'OVIII',
  'MgX',
  'FeXVII',
  'FeXXV',
];

const IONIZATION_ENERGY_RANK = new Map<string, number>(
  IONIZATION_ENERGY_ORDER.map((ion, idx) => [ion.toLowerCase(), idx]),
);

export type SpectraLayoutMode = 'grid' | 'stack';

export interface SpectraPaneOptions {
  onIonFocusChange?: (ionId: string) => void;
}

interface GridLayout {
  cols: number;
  rows: number;
  pad: { top: number; right: number; bottom: number; left: number };
  cellW: number;
  cellH: number;
}

interface StackLayout {
  cardX: number;
  cardY: number;
  cardW: number;
  cardH: number;
  headerH: number;
  leftGutterW: number;
  rightGutterW: number;
  plotX: number;
  plotW: number;
  stackTop: number;
  stackH: number;
  stripH: number;
  count: number;
}

interface DetectabilityLayout {
  plotX: number;
  plotY: number;
  plotW: number;
  plotH: number;
  rMin: number;
  rMax: number;
  snMin: number;
  snMax: number;
  railX: number;
  railW: number;
  showRail: boolean;
  railRows: Array<{ spec: IonSpectrum; y: number; h: number }>;
}

function formatCompactR(r: number): string {
  if (r >= 1000) {
    const k = r / 1000;
    return Number.isInteger(k) ? `${k}k` : `${k.toFixed(1)}k`;
  }
  return String(r);
}

function logSliderToR(val: number): number {
  const minLog = Math.log10(300);
  const maxLog = Math.log10(150000);
  const r = Math.pow(10, minLog + (val / 1000) * (maxLog - minLog));
  if (r < 1000) return Math.round(r / 50) * 50;
  if (r < 10000) return Math.round(r / 250) * 250;
  return Math.round(r / 1000) * 1000;
}

function rToLogSlider(r: number): number {
  const minLog = Math.log10(300);
  const maxLog = Math.log10(150000);
  const clamped = Math.max(300, Math.min(150000, r));
  return Math.round(((Math.log10(clamped) - minLog) / (maxLog - minLog)) * 1000);
}

function computeIonMetrics(spec: IonSpectrum, state: StudioState): IonMetrics {
  const c = state.spectraControls;
  const rActive =
    spec.band === 'UV' ? c.rUV : spec.band === 'EUV' ? c.rEUV : c.rXray;

  let vCen = 0;
  let bEff = 25;
  const comps = spec.components ?? [];

  if (comps.length > 0) {
    let sumN = 0;
    let sumNv = 0;
    for (const comp of comps) {
      const nVal = Math.pow(10, comp.logN);
      if (!Number.isFinite(nVal) || nVal <= 0) continue;
      sumN += nVal;
      sumNv += nVal * comp.vCenter;
    }
    if (sumN > 0) {
      vCen = sumNv / sumN;
      let sumVar = 0;
      for (const comp of comps) {
        const nVal = Math.pow(10, comp.logN);
        if (!Number.isFinite(nVal) || nVal <= 0) continue;
        const dv = comp.vCenter - vCen;
        sumVar += nVal * (comp.bDoppler * comp.bDoppler + 2 * dv * dv);
      }
      bEff = Math.sqrt(Math.max(9, sumVar / sumN));
    }
  } else if (spec.velocity.length > 1) {
    const profile = spec.intrinsic.length === spec.velocity.length ? spec.intrinsic : spec.voigtFit;
    let sumTau = 0;
    let sumTauV = 0;
    for (let i = 0; i < spec.velocity.length; i++) {
      const f = Math.max(1e-3, Math.min(1, profile[i] ?? 1));
      const tau = Math.max(0, -Math.log(f));
      sumTau += tau;
      sumTauV += tau * spec.velocity[i];
    }
    if (sumTau > 1e-4) {
      vCen = sumTauV / sumTau;
      let sumTauV2 = 0;
      for (let i = 0; i < spec.velocity.length; i++) {
        const f = Math.max(1e-3, Math.min(1, profile[i] ?? 1));
        const tau = Math.max(0, -Math.log(f));
        const dv = spec.velocity[i] - vCen;
        sumTauV2 += tau * dv * dv;
      }
      bEff = Math.sqrt(Math.max(9, 2 * (sumTauV2 / sumTau)));
    }
  }

  bEff = Math.max(4, Math.min(450, bEff));

  const effEwMa = Math.max(0.25, spec.ewMilliA);
  const snrMinFor = (targetSigma: number) => (r: number): number => {
    const rSafe = Math.max(100, r);
    const dLambdaMa = (spec.wavelengthA / rSafe) * 1000;
    const nRes = Math.sqrt(1 + Math.pow((1.665 * bEff * rSafe) / C_KMS, 2));
    return (targetSigma * dLambdaMa * Math.sqrt(nRes)) / effEwMa;
  };

  const dLambdaNow = (spec.wavelengthA / Math.max(100, rActive)) * 1000;
  const nResNow = Math.sqrt(1 + Math.pow((1.665 * bEff * Math.max(100, rActive)) / C_KMS, 2));
  const sigmaEwMa = Math.max(0.05, (dLambdaNow * Math.sqrt(nResNow)) / Math.max(1, c.snr));
  const nSigma = Math.min(99.9, spec.ewMilliA / sigmaEwMa);

  return {
    vCen,
    bEff,
    nComp: Math.max(1, comps.length),
    rActive,
    sigmaEwMa,
    nSigma,
    snrMin5: snrMinFor(5),
    snrMin3: snrMinFor(3),
  };
}

function readThemePalette(isLight: boolean): ThemePalette {
  const cs = getComputedStyle(document.documentElement);
  const css = (name: string, fallback: string) => cs.getPropertyValue(name).trim() || fallback;

  return {
    isLight,
    canvasBg: css('--canvas-bg', isLight ? '#efefec' : '#080809'),
    cardBg: css('--bg-surface', isLight ? '#ffffff' : '#131315'),
    cardBgSelected: isLight ? '#fcfaf2' : '#181611',
    surface2: css('--bg-surface-2', isLight ? '#f0f0ec' : '#1a1a1d'),
    borderHairline: css('--border-hairline', isLight ? 'rgba(24,24,27,0.10)' : 'rgba(255,255,255,0.08)'),
    borderStrong: css('--border-strong', isLight ? 'rgba(24,24,27,0.20)' : 'rgba(255,255,255,0.16)'),
    gridLine: css('--grid-line', isLight ? 'rgba(24,24,27,0.08)' : 'rgba(255,255,255,0.065)'),
    textPrimary: css('--text-primary', isLight ? '#111318' : '#f2f2f3'),
    textSecondary: css('--text-secondary', isLight ? '#2c303a' : '#a1a1aa'),
    textMuted: css('--text-muted', isLight ? '#3f4450' : '#8e8e98'),
    gold: css('--gold', isLight ? '#9a6508' : '#d9a441'),
    accentText: css('--accent-text', isLight ? '#5c3b00' : '#e8c373'),
    accentBorder: css('--accent-border', isLight ? 'rgba(154,101,8,0.52)' : 'rgba(217,164,65,0.48)'),
    accentSoft: css('--accent-soft', isLight ? 'rgba(154,101,8,0.12)' : 'rgba(217,164,65,0.12)'),
    emerald: css('--emerald', isLight ? '#15803d' : '#4ade80'),
    noiseStroke: isLight ? 'rgba(55, 59, 68, 0.54)' : 'rgba(161, 161, 170, 0.38)',
    intrinsicStroke: isLight ? 'rgba(17, 19, 24, 0.80)' : 'rgba(228, 228, 231, 0.72)',
    voigtStroke: css('--gold', isLight ? '#b88420' : '#d9a441'),
    bandUV: isLight ? '#0369a1' : '#38bdf8',
    bandEUV: isLight ? '#6d28d9' : '#c084fc',
    bandXray: isLight ? '#b88420' : '#f59e0b',
    detect5: isLight ? '#0369a1' : '#38bdf8',
    detect3: isLight ? '#b45309' : '#d9a441',
    detectWeak: isLight ? 'rgba(82, 82, 91, 0.34)' : 'rgba(161, 161, 170, 0.32)',
    curvePalette: isLight
      ? {
          UV: ['#0369a1', '#1d4ed8', '#0f766e', '#2563eb', '#0e7490'],
          EUV: ['#6d28d9', '#9333ea'],
          'X-ray': ['#b45309', '#c2410c', '#b91c1c', '#a16207'],
        }
      : {
          UV: ['#38bdf8', '#60a5fa', '#2dd4bf', '#93c5fd', '#22d3ee'],
          EUV: ['#c084fc', '#e879f9'],
          'X-ray': ['#f59e0b', '#fb923c', '#f87171', '#facc15'],
        },
  };
}

const OBS_STYLES_ID = 'cgs-obs-controls-styles';

function ensureObservatoryStyles(): void {
  if (typeof document === 'undefined' || document.getElementById(OBS_STYLES_ID)) return;
  const style = document.createElement('style');
  style.id = OBS_STYLES_ID;
  style.textContent = `
    .spectra-root .v-sep {
      display: inline-block;
      width: 1px;
      height: 12px;
      background: var(--border-strong);
      opacity: 0.72;
      flex-shrink: 0;
      vertical-align: middle;
    }
    .spectra-toolbar {
      padding: 7px 12px;
      gap: 6px;
    }
    .spectra-row-primary {
      display: flex;
      align-items: center;
      justify-content: space-between;
      flex-wrap: nowrap;
      gap: 8px 12px;
      min-height: 28px;
    }
    .spectra-view-tabs {
      padding: 2px;
    }
    .spectra-view-tabs .segmented-btn {
      font-size: 13px;
      font-weight: 500;
      height: 25px;
      padding: 0 11px;
      letter-spacing: -0.005em;
    }
    .spectra-scrubber-group {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      min-width: 0;
      flex-shrink: 0;
    }
    .spectra-root .sightline-scrubber {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      height: 26px;
      padding: 2px 7px 2px 4px;
      border-radius: 7px;
      background: var(--bg-canvas);
      border: 1px solid var(--border-hairline);
    }
    .spectra-root .sightline-scrubber[hidden] {
      display: none !important;
    }
    .spectra-root .sightline-scrubber button {
      min-width: 20px;
      height: 20px;
      padding: 0 4px;
      border-radius: 4px;
      font-size: 12px;
      line-height: 1;
      color: var(--text-secondary);
      display: inline-flex;
      align-items: center;
      justify-content: center;
    }
    .spectra-root .sightline-scrubber button:hover:not(:disabled) {
      background: var(--bg-hover);
      color: var(--text-primary);
    }
    .spectra-root .sightline-scrubber-index {
      font-size: 11.5px;
      font-weight: 500;
      color: var(--text-primary);
      padding: 0 3px;
      white-space: nowrap;
    }
    .spectra-root .sightline-scrubber-b {
      font-size: 11.5px;
      font-weight: 500;
      color: var(--text-secondary);
      padding-left: 2px;
      white-space: nowrap;
    }
    .spectra-root .sightline-b-solo {
      display: inline-flex;
      align-items: center;
      height: 24px;
      padding: 0 8px;
      border-radius: 6px;
      background: var(--bg-canvas);
      border: 1px solid var(--border-hairline);
      font-size: 11.5px;
      font-weight: 500;
      color: var(--text-secondary);
      white-space: nowrap;
    }
    .spectra-root .sightline-b-solo[hidden] {
      display: none !important;
    }
    .spectra-row-context {
      display: flex;
      align-items: center;
      justify-content: space-between;
      flex-wrap: wrap;
      gap: 6px 10px;
      padding-top: 6px;
      border-top: 1px solid var(--border-hairline);
    }
    .spectra-row-context[hidden] {
      display: none !important;
    }
    .spectra-context-left,
    .spectra-context-right {
      display: inline-flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 6px;
      min-width: 0;
    }
    .spectra-telemetry-content {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      font-size: 11.5px;
    }
    .spectra-toolbar .spectra-popover-anchor {
      position: static;
    }
    .spectra-toolbar .spectra-controls-popover {
      left: 12px;
      right: auto;
      top: calc(100% + 6px);
      width: min(364px, calc(100% - 24px));
      transform-origin: top left;
    }
    .spectra-display-checks {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 6px;
    }
    .spectra-layer-check {
      height: 28px;
      padding: 0 8px;
      border-radius: 6px;
      border: 1px solid var(--border-hairline);
      background: var(--bg-canvas);
      color: var(--text-muted);
      font-size: 11.5px;
      font-weight: 500;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
      white-space: nowrap;
      transition: background-color 140ms ease, border-color 140ms ease, color 140ms ease;
    }
    .spectra-layer-check:hover {
      border-color: var(--border-strong);
      color: var(--text-primary);
    }
    .spectra-layer-check.active {
      background: var(--bg-surface-2);
      border-color: var(--border-strong);
      color: var(--text-primary);
    }
    .spectra-layer-check .check-box {
      width: 13px;
      height: 13px;
      border-radius: 3.5px;
      border: 1px solid var(--border-strong);
      background: transparent;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      font-size: 9.5px;
      line-height: 1;
      color: transparent;
      flex-shrink: 0;
      transition: background-color 120ms ease, border-color 120ms ease, color 120ms ease;
    }
    .spectra-layer-check.active .check-box {
      background: var(--gold);
      border-color: var(--gold);
      color: #090a0d;
      font-weight: 700;
    }
    [data-theme='light'] .spectra-layer-check.active {
      background: #ffffff;
      border-color: rgba(17, 19, 24, 0.26);
      color: #111318;
    }
    [data-theme='light'] .spectra-layer-check.active .check-box {
      color: #ffffff;
    }
    .spectra-toolbar .obs-controls-strip {
      display: flex;
      align-items: center;
      justify-content: space-between;
      flex-wrap: wrap;
      gap: 6px 12px;
      padding: 6px 0 0;
      border-top: 1px solid var(--border-hairline);
      border-bottom: none;
      background: transparent;
      backdrop-filter: none;
      -webkit-backdrop-filter: none;
      font-size: 11.5px;
      color: var(--text-secondary);
      flex-shrink: 0;
      width: 100%;
    }
    .spectra-toolbar .obs-controls-strip[hidden] {
      display: none !important;
    }
    .obs-controls-left,
    .obs-controls-right {
      display: inline-flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 8px 10px;
      min-width: 0;
    }
    .obs-field {
      display: inline-flex;
      align-items: center;
      gap: 6px;
    }
    .obs-field-label {
      font-size: 11px;
      font-weight: 600;
      letter-spacing: 0.02em;
      color: var(--text-muted);
      white-space: nowrap;
      text-transform: none;
    }
    .obs-select {
      height: 25px;
      padding: 0 8px;
      border-radius: 6px;
      background: var(--bg-canvas);
      border: 1px solid var(--border-hairline);
      color: var(--text-primary);
      font-size: 11.5px;
      font-weight: 500;
      outline: none;
      cursor: pointer;
      transition: border-color 140ms var(--ease-flow), background-color 140ms ease;
    }
    .obs-select:hover,
    .obs-select:focus-visible {
      border-color: var(--border-strong);
    }
    .obs-redshift-range {
      width: 112px !important;
    }
    .obs-redshift-val {
      font-size: 11.5px;
      font-weight: 600;
      color: var(--accent-text);
      min-width: 58px;
      white-space: nowrap;
    }
    .obs-window-summary {
      font-size: 11px;
      font-weight: 500;
      padding: 2px 8px;
      border-radius: 999px;
      background: var(--bg-surface-2);
      border: 1px solid var(--border-hairline);
      color: var(--text-secondary);
      white-space: nowrap;
    }
    .obs-inband-count {
      font-size: 11px;
      font-weight: 600;
      padding: 2px 8px;
      border-radius: 999px;
      background: rgba(74, 222, 128, 0.12);
      border: 1px solid rgba(74, 222, 128, 0.40);
      color: var(--emerald);
      white-space: nowrap;
    }
    [data-theme='light'] .obs-inband-count {
      background: rgba(21, 128, 61, 0.10);
      border-color: rgba(21, 128, 61, 0.36);
      color: #15803d;
    }
    .obs-inband-count.is-empty {
      background: var(--bg-surface-2);
      border-color: var(--border-hairline);
      color: var(--text-muted);
    }
    .obs-popover-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
    }
    .obs-popover-row .obs-select {
      flex: 1 1 auto;
      min-width: 0;
    }
    .obs-popover-window {
      font-size: 10.5px;
      color: var(--text-muted);
      white-space: nowrap;
      flex-shrink: 0;
    }
    .spectra-footer-caption {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px 12px;
      padding: 3px 12px;
      min-height: 22px;
      border-top: 1px solid var(--border-hairline);
      background: var(--bg-glass);
      font-size: 11px;
      color: var(--text-muted);
      flex-shrink: 0;
      overflow: hidden;
    }
    .spectra-footer-caption[hidden] {
      display: none !important;
    }
    .spectra-footer-left {
      display: flex;
      align-items: center;
      gap: 8px;
      flex: 1 1 auto;
      min-width: 0;
      max-width: 100%;
      overflow: hidden;
    }
    .spectra-footer-provenance {
      font-weight: 500;
      color: var(--text-secondary);
      white-space: nowrap;
      flex: 0 1 auto;
      overflow: hidden;
      text-overflow: ellipsis;
      min-width: 0;
    }
    .spectra-footer-detail {
      display: block;
      flex: 1 1 auto;
      color: var(--text-muted);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      min-width: 0;
    }
    .spectra-footer-detail .v-sep {
      margin: 0 6px;
      vertical-align: -2px;
    }
    .spectra-layout-toggle {
      flex-shrink: 0;
    }
    .spectra-layout-toggle .segmented-btn {
      padding: 0 8px;
      font-size: 11.5px;
    }
    .spectra-hover-readout {
      display: inline-flex;
      align-items: center;
      gap: 7px;
      font-size: 11.5px;
    }
    .detect-ion-rail {
      position: absolute;
      top: 38px;
      right: 10px;
      bottom: 52px;
      width: 244px;
      display: flex;
      flex-direction: column;
      border-radius: 8px;
      background: var(--bg-surface);
      border: 1px solid var(--border-hairline);
      overflow: hidden;
      z-index: 6;
    }
    .detect-ion-rail[hidden] {
      display: none !important;
    }
    .detect-ion-rail-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 7px 10px 6px;
      border-bottom: 1px solid var(--border-hairline);
      font-size: 11.5px;
      font-weight: 600;
      letter-spacing: 0.01em;
      text-transform: none !important;
      color: var(--text-secondary);
      flex-shrink: 0;
    }
    .detect-ion-list {
      flex: 1 1 auto;
      overflow-y: auto;
      padding: 4px 5px;
      display: flex;
      flex-direction: column;
      gap: 2px;
    }
    .obs-ion-row {
      display: flex;
      flex-direction: column;
      gap: 2px;
      padding: 5px 7px;
      border-radius: 6px;
      border: 1px solid transparent;
      cursor: pointer;
      transition: background-color 110ms ease, border-color 110ms ease, opacity 120ms ease;
    }
    .obs-ion-row:hover {
      background: var(--bg-hover);
      opacity: 1;
    }
    .obs-ion-row:focus-visible {
      outline: 1.5px solid var(--gold);
      outline-offset: -1.5px;
      background: var(--bg-hover);
      opacity: 1;
    }
    .obs-ion-row.is-selected {
      background: var(--accent-soft);
      border-color: var(--accent-border);
      opacity: 1;
    }
    .obs-ion-row.is-out {
      opacity: 0.66;
    }
    .obs-ion-row.is-out:hover,
    .obs-ion-row.is-out.is-selected {
      opacity: 1;
    }
    .obs-ion-row-top {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      min-width: 0;
    }
    .obs-ion-name-wrap {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      min-width: 0;
    }
    .obs-ion-dot {
      width: 6.5px;
      height: 6.5px;
      border-radius: 50%;
      flex-shrink: 0;
    }
    .obs-ion-name {
      font-size: 12px;
      font-weight: 600;
      color: var(--text-primary);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .obs-ion-row.is-selected .obs-ion-name {
      color: var(--accent-text);
    }
    .obs-ion-sig {
      font-size: 11.5px;
      font-weight: 600;
      white-space: nowrap;
      flex-shrink: 0;
    }
    .obs-ion-row-bot {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 5px;
      padding-left: 12px;
    }
    .obs-ion-lam {
      font-size: 10.5px;
      color: var(--text-secondary);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .obs-band-badge {
      font-size: 9px;
      font-weight: 700;
      letter-spacing: 0.03em;
      padding: 1px 6px;
      border-radius: 999px;
      white-space: nowrap;
      flex-shrink: 0;
      border: 1px solid transparent;
    }
    .obs-band-badge.is-in {
      background: rgba(74, 222, 128, 0.14);
      border-color: rgba(74, 222, 128, 0.45);
      color: var(--emerald);
    }
    [data-theme='light'] .obs-band-badge.is-in {
      background: rgba(21, 128, 61, 0.11);
      border-color: rgba(21, 128, 61, 0.38);
      color: #15803d;
    }
    .obs-band-badge.is-out {
      background: var(--bg-surface-2);
      border-color: var(--border-hairline);
      color: var(--text-muted);
    }
    @media (max-width: 1180px) {
      .spectra-toolbar {
        padding: 4px 8px;
        gap: 4px;
      }
      .spectra-row-primary {
        gap: 4px 6px;
        min-height: 24px;
      }
      .spectra-view-tabs .segmented-btn {
        font-size: 11.5px;
        height: 22px;
        padding: 0 6px;
      }
      .spectra-root .sightline-scrubber {
        height: 22px;
        padding: 1px 5px 1px 2px;
        gap: 2px;
      }
      .spectra-root .sightline-scrubber button {
        min-width: 16px;
        height: 18px;
        padding: 0 2px;
      }
      .spectra-root .sightline-scrubber-index,
      .spectra-root .sightline-scrubber-b,
      .spectra-root .sightline-b-solo {
        font-size: 10px;
      }
      .spectra-row-context {
        padding-top: 4px;
        gap: 3px 5px;
      }
      .spectra-context-left,
      .spectra-context-right {
        gap: 4px;
      }
      .spectra-row-context .segmented-btn {
        height: 21px;
        padding: 0 6px;
        font-size: 10.5px;
      }
      .spectra-row-context .spectra-telemetry-pill,
      .spectra-row-context .mini-pill-btn {
        height: 21px;
        padding: 0 6px;
        font-size: 10.5px;
      }
      .spectra-toolbar .spectra-controls-popover {
        left: 8px;
        width: min(336px, calc(100% - 16px));
      }
      .spectra-toolbar .obs-controls-strip {
        padding: 5px 0 0;
        gap: 4px 8px;
      }
      .spectra-footer-caption {
        padding: 2px 8px;
        font-size: 10px;
      }
    }
  `;
  document.head.appendChild(style);
}

export class SpectraPane {
  readonly el: HTMLElement;
  onIonFocusChange?: (ionId: string) => void;
  private canvas!: HTMLCanvasElement;
  private ctx!: CanvasRenderingContext2D;
  private canvasWrap!: HTMLElement;
  private hoverReadout!: HTMLElement;
  private inspectorEl!: HTMLElement;

  private spectra: IonSpectrum[] = [];
  private viewMode: SpectraViewMode = 'spectra';
  private spectraLayoutMode: SpectraLayoutMode = 'grid';
  private analysisView!: AnalysisView;
  private bandFilterGroupEl!: HTMLElement;
  private spectraLayoutGroupEl!: HTMLElement;
  private spectraContextRowEl!: HTMLElement;
  private provenanceFooterEl!: HTMLElement;
  private lastSource: 'rust-local' | 'hf-cloud' | 'synthetic' = 'hf-cloud';
  private lastProvenance = 'THOR / CLOUDY c17.03 (HF SSD)';
  private activeHosted: HostedSightlineMeta | null = null;
  private lastLosProfile: LosProfileSample[] | null = null;
  private sourceBadgeEl!: HTMLElement;
  private provenanceBadgeEl!: HTMLElement;
  private provenanceDetailEl!: HTMLElement;
  private sightlineNavEl!: HTMLElement;
  private sightlineIndexEl!: HTMLElement;
  private sightlineBEl!: HTMLElement;
  private sightlineBSoloEl!: HTMLElement;
  private snapHostedBtn!: HTMLButtonElement;
  private comparePinBtn!: HTMLButtonElement;
  private compareClearBtn!: HTMLButtonElement;
  private compareDotEl!: HTMLElement;
  private comparePillTextEl!: HTMLElement;
  private allBandBtn!: HTMLButtonElement;
  private telemetryPillEl!: HTMLElement;
  private impactLabelEl!: HTMLElement;
  private controlsBtn!: HTMLButtonElement;
  private controlsPopover!: HTMLElement;
  private controlsOpen = false;
  private copyLatexBtn!: HTMLButtonElement;
  private copyLatexTimer: number | null = null;
  private abortCtrl: AbortController | null = null;
  private pinnedRef: PinnedComparisonRef | null = getPinnedRef();
  private unsubComparison!: () => void;
  private unsubObservatory!: () => void;
  private lastAppliedObsPresetId: string = getObservatoryState().presetId;
  private obsControlsEl!: HTMLElement;
  private obsPresetSelect!: HTMLSelectElement;
  private obsRedshiftInput!: HTMLInputElement;
  private obsRedshiftValEl!: HTMLElement;
  private obsWindowEl!: HTMLElement;
  private obsInBandCountEl!: HTMLElement;
  private detectIonRailEl!: HTMLElement;
  private detectIonListEl!: HTMLElement;
  private spectraObsPresetSelect!: HTMLSelectElement;
  private spectraObsRedshiftInput!: HTMLInputElement;
  private spectraObsRedshiftValEl!: HTMLElement;
  private spectraObsWindowEl!: HTMLElement;
  private hoverVel: number | null = null;
  private hoverIonIdx: number | null = null;
  private hoverDetectPt: { x: number; y: number } | null = null;
  private selectedIonId: string | null = null;
  private lastHighlightSig = '';
  private hoverHighlightTimer: number | null = null;
  private lastCastKey = '';
  private lastDetectLayout: DetectabilityLayout | null = null;
  private pendingFrame = 0;
  private onWindowMessageBound: (ev: MessageEvent) => void;
  private onSelectSightlineBound: (ev: Event) => void;
  private onStepSightlineBound: (ev: Event) => void;
  private onWindowClickBound: () => void;
  private onWindowKeyDownBound: (ev: KeyboardEvent) => void;
  private onZoomStepIonBound: (ev: Event) => void;
  private zoomModal: IonZoomModal;
  private zoomIonId: string | null = null;
  private prefetchedUrls = new Set<string>();
  private prefetchTimer: number | null = null;

  // Slider refs
  private rUvInput!: HTMLInputElement;
  private rEuvInput!: HTMLInputElement;
  private rXrayInput!: HTMLInputElement;
  private snrInput!: HTMLInputElement;
  private velInput!: HTMLInputElement;
  private impactInput!: HTMLInputElement;
  private azInput!: HTMLInputElement;
  private incInput!: HTMLInputElement;

  constructor(opts?: SpectraPaneOptions) {
    ensureObservatoryStyles();
    this.onIonFocusChange = opts?.onIonFocusChange;
    this.el = document.createElement('div');
    this.el.className = 'spectra-root';
    this.zoomModal = new IonZoomModal();
    this.analysisView = new AnalysisView({
      onSelectSightline: (pt) => this.handleAnalysisSightlineSelect(pt),
    });
    this.onWindowMessageBound = (ev: MessageEvent) => this.handleWindowMessage(ev);
    this.onSelectSightlineBound = (ev: Event) => this.handleSelectSightlineEvent(ev);
    this.onStepSightlineBound = (ev: Event) => this.handleStepSightlineEvent(ev);
    this.onWindowClickBound = () => {
      if (this.controlsOpen) this.setControlsOpen(false);
    };
    this.onWindowKeyDownBound = (e: KeyboardEvent) => this.handleWindowKeyDown(e);
    this.onZoomStepIonBound = (ev: Event) => {
      const detail = (ev as CustomEvent<{ ionId?: string } | null>).detail;
      const ionId = detail?.ionId;
      if (!ionId) return;
      this.selectedIonId = ionId;
      this.zoomIonId = ionId;
      this.notifyIonFocusChange(ionId);
      this.syncInspector();
      this.syncDetectabilityIonSelection();
      this.syncSelectedHighlight();
      this.draw();
    };
    this.render();
    this.syncControls(store.get());
    this.syncObservatoryUi(getObservatoryState());
    this.syncProvenance(store.get());
    this.syncComparisonUi();
    this.syncAnalysisView(store.get());
    this.lastCastKey = this.buildCastKey(store.get());
    this.unsubComparison = subscribePinnedRef((ref) => {
      this.pinnedRef = ref;
      this.syncComparisonUi();
      this.draw();
    });
    this.unsubObservatory = subscribeObservatory((obsState) => {
      this.syncObservatoryUi(obsState);
      if (obsState.presetId !== this.lastAppliedObsPresetId) {
        this.lastAppliedObsPresetId = obsState.presetId;
        this.applyObservatoryPresetToStore(obsState.preset);
      }
      this.syncInspector();
      this.syncDetectabilityIonRail();
      this.draw();
    });
    window.addEventListener('message', this.onWindowMessageBound);
    window.addEventListener('cgs:select-sightline', this.onSelectSightlineBound);
    window.addEventListener('cgs:step-sightline', this.onStepSightlineBound);
    window.addEventListener('cgs:zoom-step-ion', this.onZoomStepIonBound);
    void this.castRay();

    store.subscribe((state, changed) => {
      this.syncControls(state);
      const nextKey = this.buildCastKey(state);
      const needsCast =
        changed.has('activeObject') ||
        changed.has('engineMode') ||
        nextKey !== this.lastCastKey;

      if (changed.has('activeObject') || changed.has('engineMode')) {
        const isLocal =
          state.engineMode === 'rust-local' ||
          Boolean(state.activeObject.hdf5Path) ||
          state.activeObject.id.startsWith('native-');
        this.lastLosProfile = null;
        if (!isLocal || changed.has('activeObject')) {
          this.analysisView.setLosProfile(null);
        }
      }

      if (changed.has('activeObject')) {
        this.activeHosted = null;
        this.syncProvenance(state);
        this.syncComparisonUi();
      }

      if (needsCast) {
        this.lastCastKey = nextKey;
        this.syncAnalysisView(state);
        this.scheduleCast();
      } else if (changed.has('spectraControls') || changed.has('theme') || changed.has('ray')) {
        this.syncProvenance(state);
        this.syncComparisonUi();
        this.syncInspector();
        this.syncDetectabilityIonRail();
        this.syncAnalysisView(state);
        if (this.hoverVel === null) {
          this.syncSelectedHighlight();
        }
        this.draw();
      }
    });
  }

  getAnalysisView(): AnalysisView {
    return this.analysisView;
  }

  getActiveSpectra(): IonSpectrum[] {
    return this.spectra;
  }

  getSpectraViewMode(): SpectraLayoutMode {
    return this.spectraLayoutMode;
  }

  setSpectraViewMode(mode: SpectraLayoutMode): void {
    const next: SpectraLayoutMode = mode === 'stack' ? 'stack' : 'grid';
    this.spectraLayoutMode = next;
    this.el.querySelectorAll<HTMLButtonElement>('[data-spectra-view]').forEach((btn) => {
      const isActive = btn.dataset.spectraView === next;
      btn.classList.toggle('active', isActive);
      btn.setAttribute('aria-pressed', String(isActive));
    });
    this.hoverIonIdx = null;
    this.hoverVel = null;
    this.hoverReadout?.classList.remove('visible');
    if (this.viewMode === 'spectra') {
      this.draw();
    }
  }

  toggleSpectraViewMode(): SpectraLayoutMode {
    const next: SpectraLayoutMode = this.spectraLayoutMode === 'stack' ? 'grid' : 'stack';
    uisfx.play('select');
    this.setSpectraViewMode(next);
    return next;
  }

  private getIonSpeciesKey(spec: IonSpectrum): string {
    const idPrefix = (spec.ionId || '').split('_')[0].replace(/\s+/g, '');
    if (IONIZATION_ENERGY_RANK.has(idPrefix.toLowerCase())) return idPrefix;
    const lblPrefix = (spec.label || '').replace(/\s+\d+(?:\.\d+)?\s*Å?$/, '').replace(/\s+/g, '');
    if (IONIZATION_ENERGY_RANK.has(lblPrefix.toLowerCase())) return lblPrefix;
    return idPrefix || lblPrefix;
  }

  private getStackOrderedSpectra(visible: IonSpectrum[]): IonSpectrum[] {
    return visible
      .map((spec, origIdx) => ({
        spec,
        origIdx,
        rank: IONIZATION_ENERGY_RANK.get(this.getIonSpeciesKey(spec).toLowerCase()) ?? 999,
      }))
      .sort((a, b) => (a.rank !== b.rank ? a.rank - b.rank : a.origIdx - b.origIdx))
      .map((entry) => entry.spec);
  }

  private notifyIonFocusChange(ionId: string | null): void {
    if (!ionId) return;
    const spec = this.spectra.find((s) => s.ionId === ionId) ?? null;
    const ionKey = spec ? this.getIonSpeciesKey(spec) : ionId.split('_')[0];
    this.analysisView?.setSelectedIon(ionId);
    this.onIonFocusChange?.(ionId);
    window.dispatchEvent(
      new CustomEvent('cgs:ion-selected', {
        detail: {
          ionId,
          ionKey,
          label: spec?.label ?? ionId,
          band: spec?.band ?? null,
        },
      }),
    );
  }

  private handleWindowKeyDown(e: KeyboardEvent): void {
    if (this.zoomModal.isOpen()) return;
    if (e.key === 'Escape') {
      if (this.controlsOpen) {
        this.setControlsOpen(false);
      } else if (this.selectedIonId) {
        this.selectedIonId = null;
        this.syncInspector();
        this.syncDetectabilityIonSelection();
        this.syncSelectedHighlight();
        this.draw();
      }
      return;
    }
  }

  getCurrentSpectrumSnapshot(): PinnedComparisonRef {
    const st = store.get();
    const obj = st.activeObject;
    const bounds = getPhysicalRayBounds(obj);
    const physB = Math.max(0, Math.min(bounds.maxImpact, st.ray.impactB * bounds.halfBox));
    const bKpc =
      this.activeHosted && Number.isFinite(this.activeHosted.bKpc)
        ? this.activeHosted.bKpc
        : physB * bounds.toKpc;
    const rayLabel = this.activeHosted?.sid
      ? this.activeHosted.sid
      : `b=${formatPhysicalLength(physB, bounds.unit, true)}`;

    return {
      id: obj.id,
      label: obj.name,
      suite: obj.suite,
      scale: obj.scale,
      bKpc,
      rayLabel,
      catalog: this.analysisView.getActiveCatalogEntries(),
      spectrum: this.spectra.length > 0 ? cloneIonSpectra(this.spectra) : null,
      pinnedAt: Date.now(),
      unit: bounds.unit,
      object: { ...obj },
    };
  }

  pinCurrentAsReference(): PinnedComparisonRef {
    const snapshot = this.getCurrentSpectrumSnapshot();
    setPinnedRef(snapshot);
    this.analysisView.hydrateCatalogForRef(snapshot, store.get().activeObject);
    return snapshot;
  }

  clearReference(): void {
    clearPinnedRef();
  }

  private findMatchingRefSpectrum(spec: IonSpectrum): IonSpectrum | null {
    const refSpectra = this.pinnedRef?.spectrum;
    if (!refSpectra || refSpectra.length === 0) return null;
    const exact = refSpectra.find((rs) => rs.ionId === spec.ionId);
    if (exact) return exact;
    const ionPrefix = spec.label.split(' ')[0];
    return refSpectra.find((rs) => rs.label.split(' ')[0] === ionPrefix) ?? null;
  }

  private syncComparisonUi(): void {
    if (!this.comparePinBtn || !this.compareClearBtn) return;
    const st = store.get();
    const ref = this.pinnedRef;
    const isLight = st.theme === 'light';
    const isSpectra = this.viewMode === 'spectra';
    const isSameObj = Boolean(ref && ref.id === st.activeObject.id);

    this.comparePinBtn.hidden = !isSpectra;
    this.comparePinBtn.style.display = isSpectra ? 'inline-flex' : 'none';
    this.comparePinBtn.classList.toggle('active', isSameObj);
    this.comparePinBtn.title = ref
      ? `Replace pinned reference (${ref.label}) with current galaxy & sightline`
      : 'Pin current galaxy & sightline as comparison reference';

    if (ref && isSpectra) {
      const shortLbl = formatShortCompareLabel(ref.label, undefined, 13);
      this.comparePillTextEl.textContent = `Ref: ${shortLbl}`;
      this.compareClearBtn.hidden = false;
      this.compareClearBtn.style.display = 'inline-flex';
      this.compareClearBtn.style.borderColor = isLight
        ? 'rgba(3, 105, 161, 0.52)'
        : 'rgba(56, 189, 248, 0.52)';
      this.compareClearBtn.style.background = isLight
        ? 'rgba(3, 105, 161, 0.11)'
        : 'rgba(56, 189, 248, 0.14)';
      this.compareClearBtn.style.color = isLight ? '#0c4a6e' : '#e0f2fe';
      this.compareDotEl.style.background = isLight ? '#0369a1' : '#38bdf8';
      const rayPart = ref.rayLabel ? `, ${ref.rayLabel}` : '';
      this.compareClearBtn.title = `Comparing against ${ref.label} (${ref.scale}${rayPart}) — click to clear`;
    } else {
      this.compareClearBtn.hidden = true;
      this.compareClearBtn.style.display = 'none';
    }
  }

  private handleWindowMessage(ev: MessageEvent): void {
    const msg = ev.data;
    if (!msg || typeof msg !== 'object' || msg.type !== 'cgs-ray-selected') return;

    const rawSid =
      typeof msg.sid === 'string' && msg.sid.trim().length > 0
        ? msg.sid.trim()
        : typeof msg.rayId === 'string' && msg.rayId.trim().length > 0
          ? msg.rayId.trim()
          : null;

    const rayPatch: Partial<StudioState['ray']> = {};
    const impactB = Number(msg.impactB);
    const azimuthDeg = Number(msg.azimuthDeg);
    const inclinationDeg = Number(msg.inclinationDeg);
    if (Number.isFinite(impactB)) rayPatch.impactB = impactB;
    if (Number.isFinite(azimuthDeg)) rayPatch.azimuthDeg = azimuthDeg;
    if (Number.isFinite(inclinationDeg)) rayPatch.inclinationDeg = inclinationDeg;

    if (rawSid === 'custom-ray') {
      store.updateRay({ ...rayPatch, custom: true });
    } else if (rawSid && !rawSid.startsWith('ray-')) {
      store.selectSightline(rawSid, rayPatch);
    } else {
      store.selectSightline(null, rayPatch, { matchNearest: true });
    }
  }

  private handleSelectSightlineEvent(ev: Event): void {
    const detail = (ev as CustomEvent<Record<string, unknown> | null>).detail;
    if (!detail || typeof detail !== 'object') return;
    if (detail.source === 'spectra-scrubber') return;

    const rawSid =
      typeof detail.sid === 'string' && detail.sid.trim().length > 0
        ? detail.sid.trim()
        : typeof detail.sightlineId === 'string' && detail.sightlineId.trim().length > 0
          ? detail.sightlineId.trim()
          : null;

    const rawIdx = typeof detail.index === 'number' && Number.isInteger(detail.index) ? detail.index : null;
    let targetSid = rawSid;
    if (!targetSid && rawIdx !== null && this.activeHosted && this.activeHosted.entryIds.length > 0) {
      const n = this.activeHosted.entryIds.length;
      const wrapped = ((rawIdx % n) + n) % n;
      targetSid = this.activeHosted.entryIds[wrapped] ?? null;
    }
    if (!targetSid) return;

    const rayPatch: Partial<StudioState['ray']> = {};
    const impactB = Number(detail.impactB);
    const azimuthDeg = Number(detail.azimuthDeg);
    const inclinationDeg = Number(detail.inclinationDeg);
    if (Number.isFinite(impactB)) rayPatch.impactB = impactB;
    if (Number.isFinite(azimuthDeg)) rayPatch.azimuthDeg = azimuthDeg;
    if (Number.isFinite(inclinationDeg)) rayPatch.inclinationDeg = inclinationDeg;

    store.selectSightline(targetSid, Object.keys(rayPatch).length > 0 ? rayPatch : undefined);
  }

  private handleStepSightlineEvent(ev: Event): void {
    if (this.zoomModal.isOpen()) return;
    const detail = (ev as CustomEvent<{ delta?: number } | null>).detail;
    const rawDelta = Number(detail?.delta);
    if (!Number.isFinite(rawDelta) || rawDelta === 0) return;
    this.stepSightline(rawDelta < 0 ? -1 : 1);
  }

  selectHostedSightline(
    target: { sid?: string; index?: number },
    opts?: { dispatchEvent?: boolean },
  ): void {
    if (!this.activeHosted || this.activeHosted.entryIds.length === 0) return;
    const ids = this.activeHosted.entryIds;
    const n = ids.length;
    let nextIdx = -1;
    let nextSid: string | null = null;

    if (typeof target.index === 'number' && Number.isFinite(target.index)) {
      nextIdx = ((Math.trunc(target.index) % n) + n) % n;
      nextSid = ids[nextIdx] ?? null;
    } else if (typeof target.sid === 'string' && target.sid.trim().length > 0) {
      nextSid = target.sid.trim();
      nextIdx = ids.indexOf(nextSid);
    }
    if (!nextSid) return;

    uisfx.play('select');
    store.selectSightline(nextSid);

    if (opts?.dispatchEvent !== false) {
      const st = store.get();
      window.dispatchEvent(
        new CustomEvent('cgs:select-sightline', {
          detail: {
            sid: nextSid,
            sightlineId: nextSid,
            index: nextIdx >= 0 ? nextIdx : this.activeHosted.sightlineIndex,
            catalogSize: n,
            objectId: st.activeObject.id,
            bKpc: this.activeHosted.bKpc,
            azimuthDeg: this.activeHosted.azimuthDeg,
            inclinationDeg: this.activeHosted.inclinationDeg,
            source: 'spectra-scrubber',
          },
        }),
      );
    }
  }

  private syncAnalysisView(state: StudioState): void {
    if (!this.analysisView) return;
    this.analysisView.update({
      state,
      spectra: this.spectra,
      activeHosted: this.activeHosted,
      lastSource: this.lastSource,
      lastProvenance: this.lastProvenance,
      losProfile: this.lastLosProfile,
    });
  }

  private handleAnalysisSightlineSelect(pt: RadialSightlinePoint): void {
    const st = store.get();
    const bounds = getPhysicalRayBounds(st.activeObject);
    const impactB = Math.max(0, Math.min(0.95, pt.bPhys / Math.max(1e-6, bounds.halfBox)));
    const rayPatch: Partial<StudioState['ray']> = {
      impactB,
      azimuthDeg: pt.azimuthDeg,
      inclinationDeg: pt.inclinationDeg,
    };

    const isHostedObject = resolveHostedBaseUrl(st.activeObject) !== null;
    const isHostedEntry =
      isHostedObject &&
      pt.orientation !== 'custom' &&
      pt.orientation !== 'multi-ray' &&
      pt.orientation !== 'active' &&
      pt.id !== 'custom-ray' &&
      pt.id !== 'active-ray' &&
      !pt.id.startsWith('sample_');

    uisfx.play('select');
    if (isHostedEntry) {
      store.selectSightline(pt.id, rayPatch);
      window.dispatchEvent(
        new CustomEvent('cgs:select-sightline', {
          detail: {
            sid: pt.id,
            sightlineId: pt.id,
            index: pt.index,
            catalogSize: this.activeHosted?.entryIds.length ?? 0,
            objectId: st.activeObject.id,
            bKpc: pt.bKpc,
            impactB,
            azimuthDeg: pt.azimuthDeg,
            inclinationDeg: pt.inclinationDeg,
            source: 'spectra-scrubber',
          },
        }),
      );
    } else {
      store.updateRay({ ...rayPatch, custom: true });
    }
  }

  stepSightline(delta: -1 | 1): void {
    if (!this.activeHosted || this.activeHosted.entryIds.length <= 1) return;
    const n = this.activeHosted.entryIds.length;
    const nextIdx = (this.activeHosted.sightlineIndex + delta + n) % n;
    this.selectHostedSightline({ index: nextIdx }, { dispatchEvent: true });
  }

  private prefetchAdjacentSightlines(object: CosmicObject, hosted: HostedSightlineMeta): void {
    if (hosted.entryIds.length <= 1) return;
    const baseUrl = resolveHostedBaseUrl(object);
    if (!baseUrl) return;

    if (this.prefetchTimer !== null) {
      window.clearTimeout(this.prefetchTimer);
      this.prefetchTimer = null;
    }

    const n = hosted.entryIds.length;
    const adjIndices = [
      (hosted.sightlineIndex + 1) % n,
      (hosted.sightlineIndex - 1 + n) % n,
    ];
    const adjSids = Array.from(
      new Set(
        adjIndices
          .map((idx) => hosted.entryIds[idx])
          .filter((sid): sid is string => Boolean(sid && sid !== hosted.sid)),
      ),
    );
    if (adjSids.length === 0) return;

    const runPrefetch = () => {
      for (const sid of adjSids) {
        const urls = [toServerAssetUrl(`${baseUrl}s/${encodeURIComponent(sid)}.bin`)];
        if (baseUrl.startsWith('/portals/cgm/')) {
          urls.push(toServerAssetUrl(`${baseUrl}c/${encodeURIComponent(sid)}.json`));
        }
        for (const url of urls) {
          if (this.prefetchedUrls.has(url)) continue;
          this.prefetchedUrls.add(url);
          if (this.prefetchedUrls.size > 160) {
            const oldest = this.prefetchedUrls.values().next().value;
            if (oldest !== undefined) this.prefetchedUrls.delete(oldest);
          }
          void fetch(url, { priority: 'low' } as RequestInit).catch(() => {
            this.prefetchedUrls.delete(url);
          });
        }
      }
    };

    this.prefetchTimer = window.setTimeout(() => {
      this.prefetchTimer = null;
      const ric = (window as unknown as { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number })
        .requestIdleCallback;
      if (typeof ric === 'function') {
        ric(runPrefetch, { timeout: 600 });
      } else {
        runPrefetch();
      }
    }, 110);
  }

  private getZoomIonList(): IonSpectrum[] {
    const visible = this.getVisibleSpectra();
    const ordered =
      this.spectraLayoutMode === 'stack' ? this.getStackOrderedSpectra(visible) : visible;
    return ordered.length > 0 ? ordered : this.spectra;
  }

  openIonZoom(spec: IonSpectrum): void {
    this.selectedIonId = spec.ionId;
    this.zoomIonId = spec.ionId;
    this.notifyIonFocusChange(spec.ionId);
    this.syncInspector();
    this.syncDetectabilityIonSelection();
    this.syncSelectedHighlight();
    this.draw();

    const st = store.get();
    this.zoomModal.open({
      spec,
      ionList: this.getZoomIonList(),
      hostedMeta: this.activeHosted,
      detailComponents: this.activeHosted?.componentsByIonId[spec.ionId] ?? null,
      state: st,
      sourceLabel: this.lastProvenance,
      onVoigtRefit: (ionId, updated) => this.applyLiveVoigtRefit(ionId, updated),
    });
  }

  private applyLiveVoigtRefit(ionId: string, updated: IonVoigtRefitPayload): void {
    const idx = this.spectra.findIndex((s) => s.ionId === ionId);
    if (idx < 0) return;
    const prev = this.spectra[idx];
    this.spectra[idx] = {
      ...prev,
      voigtFit: new Float32Array(updated.voigtFit),
      components: updated.components.map((c) => ({ ...c })),
      logNTotal: updated.logNTotal,
      ewMilliA: updated.ewMilliA,
    };

    if (this.activeHosted) {
      const nextCompsByIon: Record<string, HostedComponentDetail[]> = {
        ...this.activeHosted.componentsByIonId,
        [ionId]: updated.components.map((c) => ({
          v: c.vCenter,
          dv: null,
          logN: c.logN,
          dlogN: null,
          b: c.bDoppler,
          db: null,
          region: 0,
          flag: 0,
          ew: null,
          isLowerLimit: false,
          logNLo: null,
        })),
      };
      let totalComponents = 0;
      for (const list of Object.values(nextCompsByIon)) totalComponents += list.length;
      this.activeHosted = {
        ...this.activeHosted,
        componentsByIonId: nextCompsByIon,
        totalComponents,
      };
    }

    this.syncProvenance(store.get());
    this.syncInspector();
    this.syncDetectabilityIonRail();
    this.syncAnalysisView(store.get());
    this.syncSelectedHighlight();
    this.draw();
  }

  private buildCastKey(st: StudioState): string {
    const c = st.spectraControls;
    const r = st.ray;
    return [
      st.engineMode,
      st.activeObject.id,
      st.activeObject.scale,
      st.activeObject.boxSize,
      store.getSelectedSightlineId() ?? '',
      store.isCustomRayActive() ? 'custom' : 'hosted',
      store.shouldMatchNearestSightline() ? 'nearest' : 'default',
      r.impactB.toFixed(4),
      Math.round(r.azimuthDeg),
      Math.round(r.inclinationDeg),
      c.rUV,
      c.rEUV,
      c.rXray,
      c.snr,
      c.velWindow,
    ].join('|');
  }

  private render(): void {
    const obsOptionsHtml = OBSERVATORY_PRESETS.map(
      (p) => `<option value="${p.id}">${p.name}</option>`,
    ).join('');

    this.el.innerHTML = `
      <div class="spectra-toolbar">
        <div class="spectra-row-primary">
          <div class="segmented spectra-view-tabs" role="group" aria-label="Spectra view mode">
            <button class="segmented-btn pane-tab active" data-view="spectra">Spectra</button>
            <button class="segmented-btn pane-tab" data-view="detectability">Detectability</button>
            <button class="segmented-btn pane-tab" data-view="analysis">Analysis</button>
          </div>

          <div class="spectra-scrubber-group">
            <span
              class="sightline-scrubber"
              data-slot="sightline-nav"
              hidden
              role="group"
              aria-label="Hosted sightline scrubber"
            >
              <button
                type="button"
                data-action="prev-sightline"
                title="Previous hosted sightline (←)"
                aria-label="Previous hosted sightline"
              >←</button>
              <span
                class="sightline-scrubber-index mono"
                data-slot="sightline-index"
              >Ray 1 / 1</span>
              <button
                type="button"
                data-action="next-sightline"
                title="Next hosted sightline (→)"
                aria-label="Next hosted sightline"
              >→</button>
              <span class="v-sep" aria-hidden="true"></span>
              <span
                class="sightline-scrubber-b mono"
                data-slot="sightline-b"
              >b = 69 kpc</span>
            </span>
            <span class="sightline-b-solo mono" data-slot="sightline-b-solo" hidden>b = 69 kpc</span>
            <button
              type="button"
              class="mini-pill-btn"
              data-action="snap-hosted"
              data-slot="snap-hosted-btn"
              hidden
              title="Return to real hosted THOR sightline spectrum"
              style="height:24px;font-size:11px;"
            >↩ Hosted</button>
          </div>
        </div>

        <div class="spectra-row-context" data-slot="spectra-context-row">
          <div class="spectra-context-left">
            <div class="segmented" role="group" aria-label="Spectral band filter" data-slot="band-filter-group">
              <button class="segmented-btn" data-band="ALL" data-slot="all-band-btn">All 12</button>
              <button class="segmented-btn" data-band="UV">UV</button>
              <button class="segmented-btn" data-band="EUV">EUV</button>
              <button class="segmented-btn" data-band="X-ray">X-ray</button>
            </div>

            <div class="segmented spectra-layout-toggle" role="group" aria-label="Spectra layout mode" data-slot="spectra-layout-group">
              <button type="button" class="segmented-btn active" data-spectra-view="grid" aria-pressed="true" title="Multi-panel grid view (V)">Grid</button>
              <button type="button" class="segmented-btn" data-spectra-view="stack" aria-pressed="false" title="Aligned multi-ion velocity stack (V)">Stack</button>
            </div>

            <div class="spectra-popover-anchor">
              <button
                type="button"
                class="spectra-telemetry-pill"
                data-action="toggle-controls"
                aria-expanded="false"
                title="Instrument, Display Layers &amp; Sightline Ray Controls"
              >
                <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true">
                  <path d="M2 4h12M2 8h12M2 12h12"/>
                  <circle cx="5.5" cy="4" r="1.4" fill="currentColor"/>
                  <circle cx="10.5" cy="8" r="1.4" fill="currentColor"/>
                  <circle cx="6.5" cy="12" r="1.4" fill="currentColor"/>
                </svg>
                <span class="mono spectra-telemetry-content" data-slot="telemetry-pill"><span>R 18k</span><span class="v-sep" aria-hidden="true"></span><span>S/N 25</span></span>
                <span class="spectra-pill-caret" aria-hidden="true">▾</span>
              </button>

              <div class="spectra-controls-popover" data-slot="controls-popover" aria-hidden="true">
                <div class="spectra-popover-head">
                  <div>
                    <div class="spectra-popover-title">Instrument &amp; Display</div>
                    <div class="spectra-popover-sub mono" data-slot="source-badge">THOR / CLOUDY c17.03 (HF SSD)</div>
                  </div>
                  <button type="button" class="icon-btn-flat" data-action="close-controls" title="Close (Esc)" aria-label="Close controls">×</button>
                </div>

                <div class="spectra-popover-section">
                  <div class="field-group-label">Spectrum Layers</div>
                  <div class="spectra-display-checks" role="group" aria-label="Spectrum display layers">
                    <button type="button" role="checkbox" aria-checked="true" class="spectra-layer-check" data-toggle="intrinsic" title="Intrinsic unconvolved profile">
                      <span class="check-box" aria-hidden="true">✓</span>
                      <span class="swatch swatch-intrinsic"></span>
                      <span>Intrinsic</span>
                    </button>
                    <button type="button" role="checkbox" aria-checked="true" class="spectra-layer-check" data-toggle="noise" title="Simulated Gaussian photon noise">
                      <span class="check-box" aria-hidden="true">✓</span>
                      <span class="swatch swatch-noise"></span>
                      <span>Noise</span>
                    </button>
                    <button type="button" role="checkbox" aria-checked="true" class="spectra-layer-check" data-toggle="voigt" title="LSF-convolved Voigt fit">
                      <span class="check-box" aria-hidden="true">✓</span>
                      <span class="swatch swatch-voigt"></span>
                      <span>Voigt</span>
                    </button>
                  </div>
                </div>

                <div class="spectra-popover-section">
                  <div class="field-group-label">Observatory &amp; Redshift</div>
                  <div class="obs-popover-row">
                    <select class="obs-select" data-spectra-obs-preset aria-label="Observatory preset">
                      ${obsOptionsHtml}
                    </select>
                    <span class="mono obs-popover-window" data-spectra-obs-window>1135–1795 Å</span>
                  </div>
                  <label class="slider-control">
                    <span class="slider-header">
                      <span>Observed Redshift z<sub>obs</sub></span>
                      <span class="slider-val mono" data-spectra-obs-redshift-val>z = 0.00</span>
                    </span>
                    <input
                      type="range"
                      class="studio-range"
                      min="0"
                      max="3.5"
                      step="0.05"
                      value="0"
                      data-spectra-obs-redshift
                      aria-label="Observed redshift z_obs"
                    />
                  </label>
                </div>

                <div class="spectra-popover-section">
                  <div class="field-group-label">Spectrograph</div>
                  <div class="spectra-sliders-grid">
                    <label class="slider-control">
                      <span class="slider-header"><span>R (UV)</span><span class="slider-val mono" data-val="rUV">18,000</span></span>
                      <input type="range" class="studio-range" min="0" max="1000" data-slider="rUV" />
                    </label>
                    <label class="slider-control">
                      <span class="slider-header"><span>R (EUV)</span><span class="slider-val mono" data-val="rEUV">6,000</span></span>
                      <input type="range" class="studio-range" min="0" max="1000" data-slider="rEUV" />
                    </label>
                    <label class="slider-control">
                      <span class="slider-header"><span>R (X-ray)</span><span class="slider-val mono" data-val="rXray">2,500</span></span>
                      <input type="range" class="studio-range" min="0" max="1000" data-slider="rXray" />
                    </label>
                    <label class="slider-control">
                      <span class="slider-header"><span>S/N</span><span class="slider-val mono" data-val="snr">25</span></span>
                      <input type="range" class="studio-range" min="2" max="100" step="1" data-slider="snr" />
                    </label>
                    <label class="slider-control">
                      <span class="slider-header"><span>Vel Window</span><span class="slider-val mono" data-val="velWindow">±600 km/s</span></span>
                      <input type="range" class="studio-range" min="200" max="1500" step="50" data-slider="velWindow" />
                    </label>
                  </div>
                </div>

                <div class="spectra-popover-section">
                  <div class="field-group-label">Sightline Ray</div>
                  <div class="spectra-sliders-grid">
                    <label class="slider-control">
                      <span class="slider-header"><span data-slot="impact-label">Impact b (kpc)</span><span class="slider-val mono" data-val="impactB">69.0 kpc</span></span>
                      <input type="range" class="studio-range" min="0" max="226" step="1" data-slider="impactB" />
                    </label>
                    <label class="slider-control">
                      <span class="slider-header"><span>Azimuth φ</span><span class="slider-val mono" data-val="azimuth">38°</span></span>
                      <input type="range" class="studio-range" min="0" max="360" step="1" data-slider="azimuth" />
                    </label>
                    <label class="slider-control">
                      <span class="slider-header"><span>Inclination θ</span><span class="slider-val mono" data-val="inclination">64°</span></span>
                      <input type="range" class="studio-range" min="5" max="175" step="1" data-slider="inclination" />
                    </label>
                  </div>
                </div>
              </div>
            </div>
          </div>

          <div class="spectra-context-right">
            <button
              type="button"
              class="mini-pill-btn"
              data-spectra-compare-pin
              title="Pin current galaxy &amp; sightline as comparison reference"
            >
              <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M9.5 2.5L13.5 6.5L10 10L9 13.5L6.5 11L2.5 13.5L5 9.5L2.5 7L6 6L9.5 2.5Z"/>
              </svg>
              <span>Pin Ref</span>
            </button>
            <button
              type="button"
              class="mini-pill-btn mono"
              data-spectra-compare-clear
              hidden
              title="Clear pinned comparison reference"
              style="display:none;max-width:154px;"
            >
              <span data-slot="spectra-compare-dot" aria-hidden="true" style="width:6px;height:6px;border-radius:50%;flex-shrink:0;"></span>
              <span data-slot="spectra-compare-pill-text" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">Ref: —</span>
              <span aria-hidden="true" style="opacity:0.85;font-weight:700;">×</span>
            </button>
            <button
              type="button"
              class="mini-pill-btn"
              data-spectra-copy-latex
              title="Copy 12-ion LaTeX kinematics table"
            >LaTeX</button>
            <button class="mini-pill-btn" data-action="cast-now" title="Cast sightline ray (Space)">↻ Cast</button>
          </div>
        </div>

        <div class="obs-controls-strip" data-obs-controls hidden>
          <div class="obs-controls-left">
            <label class="obs-field">
              <span class="obs-field-label">Observatory</span>
              <select class="obs-select" data-obs-preset aria-label="Observatory preset">
                ${obsOptionsHtml}
              </select>
            </label>
            <label class="obs-field">
              <span class="obs-field-label">Redshift</span>
              <input
                type="range"
                class="studio-range obs-redshift-range"
                min="0"
                max="3.5"
                step="0.05"
                value="0"
                data-obs-redshift
                aria-label="Observed redshift z_obs"
              />
              <span class="mono obs-redshift-val" data-obs-redshift-val>z = 0.00</span>
            </label>
          </div>
          <div class="obs-controls-right">
            <span class="mono obs-window-summary" data-obs-window>1135–1795 Å</span>
            <span class="mono obs-inband-count" data-obs-inband-count>—</span>
          </div>
        </div>
      </div>

      <div class="spectra-canvas-wrap" data-slot="canvas-wrap">
        <canvas class="spectra-canvas" data-slot="canvas"></canvas>
        <aside
          class="detect-ion-rail"
          data-obs-ion-rail
          hidden
          aria-label="Ion detectability and observatory band coverage"
        >
          <div class="detect-ion-rail-head">
            <span>Ion Band &amp; Nσ</span>
            <span class="mono" data-obs-rail-sub>λ<sub>obs</sub></span>
          </div>
          <div class="detect-ion-list" data-obs-ion-list></div>
        </aside>
        <div class="glass-pill spectra-hover-readout mono" data-slot="hover-readout"></div>
      </div>

      <div
        class="spectra-inspector-bar"
        data-slot="ion-inspector"
        role="region"
        aria-label="Selected ion Voigt inspection"
        hidden
      ></div>

      <div class="spectra-footer-caption" data-provenance data-slot="provenance-bar">
        <div class="spectra-footer-left">
          <span class="spectra-footer-provenance" data-slot="provenance-badge">THOR / CLOUDY c17.03 (HF SSD)</span>
          <span class="v-sep" aria-hidden="true"></span>
          <span class="spectra-footer-detail mono" data-slot="provenance-detail">Loading hosted sightline…</span>
        </div>
      </div>
    `;

    this.canvasWrap = this.el.querySelector('[data-slot="canvas-wrap"]')!;
    this.canvas = this.el.querySelector('[data-slot="canvas"]')!;
    this.ctx = this.canvas.getContext('2d')!;
    this.hoverReadout = this.el.querySelector('[data-slot="hover-readout"]')!;
    this.inspectorEl = this.el.querySelector('[data-slot="ion-inspector"]')!;
    this.sourceBadgeEl = this.el.querySelector('[data-slot="source-badge"]')!;
    this.provenanceFooterEl = this.el.querySelector('[data-slot="provenance-bar"]')!;
    this.provenanceBadgeEl = this.el.querySelector('[data-slot="provenance-badge"]')!;
    this.provenanceDetailEl = this.el.querySelector('[data-slot="provenance-detail"]')!;
    this.sightlineNavEl = this.el.querySelector('[data-slot="sightline-nav"]')!;
    this.sightlineIndexEl = this.el.querySelector('[data-slot="sightline-index"]')!;
    this.sightlineBEl = this.el.querySelector('[data-slot="sightline-b"]')!;
    this.sightlineBSoloEl = this.el.querySelector('[data-slot="sightline-b-solo"]')!;
    this.snapHostedBtn = this.el.querySelector('[data-slot="snap-hosted-btn"]')!;
    this.comparePinBtn = this.el.querySelector('[data-spectra-compare-pin]')!;
    this.compareClearBtn = this.el.querySelector('[data-spectra-compare-clear]')!;
    this.compareDotEl = this.el.querySelector('[data-slot="spectra-compare-dot"]')!;
    this.comparePillTextEl = this.el.querySelector('[data-slot="spectra-compare-pill-text"]')!;
    this.allBandBtn = this.el.querySelector('[data-slot="all-band-btn"]')!;
    this.bandFilterGroupEl = this.el.querySelector('[data-slot="band-filter-group"]')!;
    this.spectraLayoutGroupEl = this.el.querySelector('[data-slot="spectra-layout-group"]')!;
    this.spectraContextRowEl = this.el.querySelector('[data-slot="spectra-context-row"]')!;
    this.telemetryPillEl = this.el.querySelector('[data-slot="telemetry-pill"]')!;
    this.analysisView.el.style.position = 'absolute';
    this.analysisView.el.style.inset = '0';
    this.analysisView.setVisible(false);
    this.canvasWrap.appendChild(this.analysisView.el);
    this.impactLabelEl = this.el.querySelector('[data-slot="impact-label"]')!;
    this.controlsBtn = this.el.querySelector('[data-action="toggle-controls"]')!;
    this.controlsPopover = this.el.querySelector('[data-slot="controls-popover"]')!;
    this.copyLatexBtn = this.el.querySelector('[data-spectra-copy-latex]')!;

    this.obsControlsEl = this.el.querySelector('[data-obs-controls]')!;
    this.obsPresetSelect = this.el.querySelector('[data-obs-preset]')!;
    this.obsRedshiftInput = this.el.querySelector('[data-obs-redshift]')!;
    this.obsRedshiftValEl = this.el.querySelector('[data-obs-redshift-val]')!;
    this.obsWindowEl = this.el.querySelector('[data-obs-window]')!;
    this.obsInBandCountEl = this.el.querySelector('[data-obs-inband-count]')!;
    this.detectIonRailEl = this.el.querySelector('[data-obs-ion-rail]')!;
    this.detectIonListEl = this.el.querySelector('[data-obs-ion-list]')!;
    this.spectraObsPresetSelect = this.el.querySelector('[data-spectra-obs-preset]')!;
    this.spectraObsRedshiftInput = this.el.querySelector('[data-spectra-obs-redshift]')!;
    this.spectraObsRedshiftValEl = this.el.querySelector('[data-spectra-obs-redshift-val]')!;
    this.spectraObsWindowEl = this.el.querySelector('[data-spectra-obs-window]')!;

    this.rUvInput = this.el.querySelector('[data-slider="rUV"]')!;
    this.rEuvInput = this.el.querySelector('[data-slider="rEUV"]')!;
    this.rXrayInput = this.el.querySelector('[data-slider="rXray"]')!;
    this.snrInput = this.el.querySelector('[data-slider="snr"]')!;
    this.velInput = this.el.querySelector('[data-slider="velWindow"]')!;
    this.impactInput = this.el.querySelector('[data-slider="impactB"]')!;
    this.azInput = this.el.querySelector('[data-slider="azimuth"]')!;
    this.incInput = this.el.querySelector('[data-slider="inclination"]')!;

    this.bindEvents();
  }

  private applyObservatoryPresetToStore(preset: ObservatoryPreset): void {
    if (preset.studioBand === 'X-ray') {
      store.updateSpectraControls({ rXray: preset.R, snr: preset.snr });
    } else {
      store.updateSpectraControls({ rUV: preset.R, snr: preset.snr });
    }
  }

  private syncObservatoryUi(obsState: ObservatoryState): void {
    const zText = `z = ${obsState.zObs.toFixed(2)}`;
    const zVal = String(obsState.zObs);

    if (this.obsPresetSelect && this.obsPresetSelect.value !== obsState.presetId) {
      this.obsPresetSelect.value = obsState.presetId;
    }
    if (this.spectraObsPresetSelect && this.spectraObsPresetSelect.value !== obsState.presetId) {
      this.spectraObsPresetSelect.value = obsState.presetId;
    }
    if (this.obsRedshiftInput) {
      this.obsRedshiftInput.value = zVal;
      this.obsRedshiftInput.setAttribute('aria-valuetext', zText);
    }
    if (this.spectraObsRedshiftInput) {
      this.spectraObsRedshiftInput.value = zVal;
      this.spectraObsRedshiftInput.setAttribute('aria-valuetext', zText);
    }
    if (this.obsRedshiftValEl) {
      this.obsRedshiftValEl.textContent = zText;
    }
    if (this.spectraObsRedshiftValEl) {
      this.spectraObsRedshiftValEl.textContent = zText;
    }
    if (this.obsWindowEl) {
      this.obsWindowEl.textContent = formatObservatoryWindow(obsState.preset, false);
    }
    if (this.spectraObsWindowEl) {
      this.spectraObsWindowEl.textContent = formatObservatoryWindow(obsState.preset, false);
    }
  }

  private syncDetectabilityIonSelection(): void {
    if (!this.detectIonListEl) return;
    this.detectIonListEl.querySelectorAll<HTMLElement>('[data-obs-ion-row]').forEach((row) => {
      const isSel = row.dataset.ionId === this.selectedIonId;
      row.classList.toggle('is-selected', isSel);
      row.setAttribute('aria-pressed', String(isSel));
    });
  }

  private syncDetectabilityIonRail(): void {
    if (!this.detectIonListEl) return;
    const activeEl = document.activeElement as HTMLElement | null;
    const focusedIonId =
      activeEl && this.detectIonListEl.contains(activeEl)
        ? activeEl.closest<HTMLElement>('[data-obs-ion-row]')?.dataset.obsIonRow ?? null
        : null;
    const prevScrollTop = this.detectIonListEl.scrollTop;

    const obsState = getObservatoryState();
    const visible = this.getVisibleSpectra();
    const st = store.get();
    const pal = readThemePalette(st.theme === 'light');

    let inBandCount = 0;
    const rowsHtml = visible
      .map((spec) => {
        const m = computeIonMetrics(spec, st);
        const lamObsA = observedWavelengthA(spec.wavelengthA, obsState.zObs);
        const inBand = isInObservatoryBand(lamObsA, obsState.preset);
        if (inBand) inBandCount++;

        const isSel = this.selectedIonId === spec.ionId;
        const dotCol = m.nSigma >= 5 ? pal.detect5 : m.nSigma >= 3 ? pal.detect3 : pal.detectWeak;
        const sigCol = m.nSigma >= 5 ? pal.detect5 : m.nSigma >= 3 ? pal.detect3 : pal.textMuted;
        const sigStr = m.nSigma >= 20 ? `${Math.round(m.nSigma)}σ` : `${m.nSigma.toFixed(1)}σ`;
        const lamObsStr = formatObservedWavelengthA(lamObsA);
        const lamRestStr = formatObservedWavelengthA(spec.wavelengthA);
        const lamDetail =
          obsState.zObs > 0.001
            ? `λ<sub>obs</sub> <span data-obs-lambda>${lamObsStr} Å</span> (λ<sub>0</sub> ${lamRestStr})`
            : `λ<sub>obs</sub> <span data-obs-lambda>${lamObsStr} Å</span>`;
        const badgeClass = inBand ? 'is-in' : 'is-out';
        const badgeText = inBand ? 'IN BAND' : 'OUT OF BAND';

        return `
          <div
            class="obs-ion-row ${inBand ? 'is-in' : 'is-out'}${isSel ? ' is-selected' : ''}"
            data-obs-ion-row="${spec.ionId}"
            data-obs-in-band="${inBand ? 'true' : 'false'}"
            data-ion-id="${spec.ionId}"
            role="button"
            tabindex="0"
            aria-pressed="${isSel ? 'true' : 'false'}"
            title="${spec.label}: λ_obs = ${lamObsStr} Å (${badgeText} for ${obsState.preset.name}), ${m.nSigma.toFixed(1)}σ — click to focus, double-click to zoom"
          >
            <div class="obs-ion-row-top">
              <span class="obs-ion-name-wrap">
                <span class="obs-ion-dot" style="background:${dotCol};"></span>
                <span class="obs-ion-name">${spec.label}</span>
              </span>
              <span class="mono obs-ion-sig" style="color:${sigCol};">${sigStr}</span>
            </div>
            <div class="obs-ion-row-bot">
              <span class="mono obs-ion-lam">${lamDetail}</span>
              <span class="mono obs-band-badge ${badgeClass}" data-obs-band-badge>${badgeText}</span>
            </div>
          </div>
        `;
      })
      .join('');

    this.detectIonListEl.innerHTML = rowsHtml;

    if (this.obsInBandCountEl) {
      this.obsInBandCountEl.textContent = `${inBandCount}/${visible.length} in band`;
      this.obsInBandCountEl.classList.toggle('is-empty', inBandCount === 0);
    }

    let restoredRow: HTMLElement | null = null;
    this.detectIonListEl.querySelectorAll<HTMLElement>('[data-obs-ion-row]').forEach((row) => {
      const ionId = row.dataset.ionId;
      if (!ionId) return;
      if (focusedIonId && row.dataset.obsIonRow === focusedIonId) {
        restoredRow = row;
      }
      row.addEventListener('click', () => {
        const spec = this.getVisibleSpectra().find((s) => s.ionId === ionId);
        if (!spec) return;
        uisfx.play('select');
        this.selectedIonId = this.selectedIonId === spec.ionId ? null : spec.ionId;
        this.notifyIonFocusChange(this.selectedIonId);
        this.syncInspector();
        this.syncDetectabilityIonSelection();
        this.syncSelectedHighlight();
        this.draw();
        row.focus({ preventScroll: true });
      });
      row.addEventListener('dblclick', (e) => {
        const spec = this.getVisibleSpectra().find((s) => s.ionId === ionId);
        if (!spec) return;
        e.preventDefault();
        this.openIonZoom(spec);
      });
      row.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          row.click();
        }
      });
      row.addEventListener('pointerenter', () => {
        const spec = this.getVisibleSpectra().find((s) => s.ionId === ionId);
        if (!spec) return;
        const m = computeIonMetrics(spec, store.get());
        const obs = getObservatoryState();
        const lamObs = observedWavelengthA(spec.wavelengthA, obs.zObs);
        const inB = isInObservatoryBand(lamObs, obs.preset);
        this.hoverReadout.textContent = `${spec.label}  λ_obs=${formatObservedWavelengthA(lamObs)} Å  [${inB ? 'IN BAND' : 'OUT OF BAND'}]  ${m.nSigma.toFixed(1)}σ  EW=${spec.ewMilliA.toFixed(1)} mÅ`;
        this.hoverReadout.classList.add('visible');
      });
      row.addEventListener('pointerleave', () => {
        this.hoverReadout.classList.remove('visible');
      });
    });

    this.detectIonListEl.scrollTop = prevScrollTop;
    if (restoredRow) {
      (restoredRow as HTMLElement).focus({ preventScroll: true });
    }
  }

  private setControlsOpen(open: boolean): void {
    if (this.controlsOpen === open) return;
    this.controlsOpen = open;
    this.controlsPopover.classList.toggle('open', open);
    this.controlsPopover.setAttribute('aria-hidden', String(!open));
    this.controlsBtn.classList.toggle('active', open);
    this.controlsBtn.setAttribute('aria-expanded', String(open));
    uisfx.play(open ? 'popover-open' : 'popover-close');
  }

  private computeGridLayout(w: number, h: number, count: number): GridLayout {
    const cols = count <= 4 ? 1 : count <= 8 ? 2 : w < 460 ? 2 : w < 680 ? 3 : 4;
    const rows = Math.max(1, Math.ceil(count / cols));
    const pad = { top: 10, right: 12, bottom: 28, left: 40 };
    const cellW = (w - pad.left - pad.right) / cols;
    const cellH = (h - pad.top - pad.bottom) / rows;
    return { cols, rows, pad, cellW, cellH };
  }

  private computeStackLayout(w: number, h: number, count: number): StackLayout {
    const cardX = 10;
    const cardY = 8;
    const bottomAxisH = 36;
    const cardW = Math.max(180, w - 20);
    const cardH = Math.max(60, h - cardY - bottomAxisH);
    const headerH = cardH >= 190 ? 20 : 0;
    const leftGutterW = cardW >= 500 ? 96 : cardW >= 390 ? 84 : 68;
    const rightGutterW = cardW >= 500 ? 82 : cardW >= 390 ? 70 : 54;
    const plotX = cardX + leftGutterW;
    const plotW = Math.max(80, cardW - leftGutterW - rightGutterW);
    const stackTop = cardY + headerH;
    const stackH = Math.max(30, cardH - headerH);
    const stripH = stackH / Math.max(1, count);
    return {
      cardX,
      cardY,
      cardW,
      cardH,
      headerH,
      leftGutterW,
      rightGutterW,
      plotX,
      plotW,
      stackTop,
      stackH,
      stripH,
      count,
    };
  }

  private hitTestStackRow(
    x: number,
    y: number,
    rectW: number,
    rectH: number,
    ordered: IonSpectrum[],
  ): { idx: number; layout: StackLayout; inPlot: boolean } | null {
    if (ordered.length === 0) return null;
    const layout = this.computeStackLayout(rectW, rectH, ordered.length);
    if (
      x < layout.cardX ||
      x > layout.cardX + layout.cardW ||
      y < layout.stackTop ||
      y > layout.stackTop + layout.stackH
    ) {
      return null;
    }
    const idx = Math.floor((y - layout.stackTop) / layout.stripH);
    if (idx < 0 || idx >= ordered.length) return null;
    const inPlot = x >= layout.plotX && x <= layout.plotX + layout.plotW;
    return { idx, layout, inPlot };
  }

  private hitTestSpectraCell(
    x: number,
    y: number,
    rectW: number,
    rectH: number,
    visible: IonSpectrum[],
  ): { idx: number; col: number; row: number; layout: GridLayout } | null {
    if (visible.length === 0) return null;
    const layout = this.computeGridLayout(rectW, rectH, visible.length);
    const { cols, rows, pad, cellW, cellH } = layout;
    const col = Math.floor((x - pad.left) / cellW);
    const row = Math.floor((y - pad.top) / cellH);
    const idx = row * cols + col;
    if (col >= 0 && col < cols && row >= 0 && row < rows && idx >= 0 && idx < visible.length) {
      return { idx, col, row, layout };
    }
    return null;
  }

  private dispatchVelocityHighlight(
    spec: IonSpectrum | null,
    opts?: { vKms?: number; pinned?: boolean },
  ): void {
    if (!spec) {
      if (this.lastHighlightSig === 'clear') return;
      this.lastHighlightSig = 'clear';
      window.dispatchEvent(
        new CustomEvent('cgs:highlight-velocity', {
          detail: { active: false, clear: true },
        }),
      );
      return;
    }

    const st = store.get();
    const m = computeIonMetrics(spec, st);
    const vKms =
      opts?.vKms !== undefined && Number.isFinite(opts.vKms) ? opts.vKms : m.vCen;
    const pinned = Boolean(opts?.pinned);
    const velWindow = st.spectraControls.velWindow;
    const sig = `${spec.ionId}|${vKms.toFixed(1)}|${spec.logNTotal.toFixed(2)}|${spec.ewMilliA.toFixed(1)}|${pinned ? 1 : 0}|${velWindow}`;
    if (sig === this.lastHighlightSig) return;
    this.lastHighlightSig = sig;

    window.dispatchEvent(
      new CustomEvent('cgs:highlight-velocity', {
        detail: {
          active: true,
          pinned,
          v_kms: Number(vKms.toFixed(2)),
          ion: spec.label,
          logN: spec.logNTotal,
          ew_mA: spec.ewMilliA,
          band: spec.band,
          velWindow,
        },
      }),
    );
  }

  private cancelHoverHighlight(): void {
    if (this.hoverHighlightTimer !== null) {
      window.clearTimeout(this.hoverHighlightTimer);
      this.hoverHighlightTimer = null;
    }
  }

  private scheduleHoverHighlight(spec: IonSpectrum, vKms: number): void {
    this.cancelHoverHighlight();
    this.hoverHighlightTimer = window.setTimeout(() => {
      this.hoverHighlightTimer = null;
      if (this.hoverVel === null) return;
      this.dispatchVelocityHighlight(spec, { vKms, pinned: false });
    }, 90);
  }

  private syncSelectedHighlight(): void {
    this.cancelHoverHighlight();
    if (!this.selectedIonId) {
      this.dispatchVelocityHighlight(null);
      return;
    }
    const spec = this.getVisibleSpectra().find((s) => s.ionId === this.selectedIonId) ?? null;
    this.dispatchVelocityHighlight(spec, { pinned: true });
  }

  private syncInspector(): void {
    const wasHidden = this.inspectorEl.hidden;
    if (this.viewMode === 'analysis' || !this.selectedIonId) {
      this.inspectorEl.hidden = true;
      if (!wasHidden) requestAnimationFrame(() => this.resize());
      return;
    }
    const visible = this.getVisibleSpectra();
    const spec = visible.find((s) => s.ionId === this.selectedIonId);
    if (!spec) {
      this.inspectorEl.hidden = true;
      if (!wasHidden) requestAnimationFrame(() => this.resize());
      return;
    }

    const st = store.get();
    const pal = readThemePalette(st.theme === 'light');
    const m = computeIonMetrics(spec, st);
    const obsState = getObservatoryState();
    const lamObsA = observedWavelengthA(spec.wavelengthA, obsState.zObs);
    const inBand = isInObservatoryBand(lamObsA, obsState.preset);
    const bandCol =
      spec.band === 'UV' ? pal.bandUV : spec.band === 'EUV' ? pal.bandEUV : pal.bandXray;
    const waveStr = spec.wavelengthA >= 100 ? spec.wavelengthA.toFixed(2) : spec.wavelengthA.toFixed(3);
    const obsWaveHtml =
      obsState.zObs > 0.001
        ? `<span>λ<sub>obs</sub> <strong>${formatObservedWavelengthA(lamObsA)} Å</strong> <span style="opacity:0.78;">(z=${obsState.zObs.toFixed(2)}, ${inBand ? 'IN BAND' : 'OUT'})</span></span>`
        : '';
    const ewStr = spec.ewMilliA >= 10 ? spec.ewMilliA.toFixed(1) : spec.ewMilliA.toFixed(2);
    const vCenStr = `${m.vCen >= 0 ? '+' : ''}${m.vCen.toFixed(1)}`;
    const sigColor = m.nSigma >= 5 ? pal.detect5 : m.nSigma >= 3 ? pal.detect3 : pal.textMuted;

    const detailComps: HostedComponentDetail[] | undefined =
      this.activeHosted?.componentsByIonId[spec.ionId];
    const compList = detailComps && detailComps.length > 0
      ? detailComps
      : spec.components.map((c) => ({
          v: c.vCenter,
          dv: null,
          logN: c.logN,
          dlogN: null,
          b: c.bDoppler,
          db: null,
          region: 0,
          flag: 0,
          ew: null,
          isLowerLimit: false,
          logNLo: null,
        }));

    let compsHtml = '';
    if (compList.length > 0) {
      const shown = compList.slice(0, 6);
      const chips = shown
        .map((c) => {
          const vStr = `${c.v >= 0 ? '+' : ''}${c.v.toFixed(1)}`;
          const nStr = c.isLowerLimit
            ? `>${(c.logNLo !== null ? Math.min(c.logN, c.logNLo) : c.logN).toFixed(2)}`
            : c.logN.toFixed(2);
          const tag = c.isLowerLimit ? ' <span style="opacity:0.75;">[SAT]</span>' : '';
          return `<span style="padding:1px 6px;border-radius:4px;background:var(--bg-surface-2);border:1px solid var(--border-hairline);white-space:nowrap;">v=${vStr}, log N ${nStr}, b=${c.b.toFixed(1)}${tag}</span>`;
        })
        .join('');
      const extra =
        compList.length > shown.length
          ? `<span style="color:var(--text-muted);">+${compList.length - shown.length} more</span>`
          : '';
      compsHtml = `
        <div class="mono" style="display:flex;align-items:center;flex-wrap:wrap;gap:4px 6px;width:100%;font-size:9.5px;color:var(--text-secondary);padding-top:3px;border-top:1px solid var(--border-hairline);">
          <span style="color:var(--accent-text);font-weight:600;">${compList.length} Voigt ${compList.length === 1 ? 'comp' : 'comps'}:</span>
          ${chips}${extra}
        </div>
      `;
    }

    this.inspectorEl.hidden = false;
    this.inspectorEl.innerHTML = `
      <div class="inspector-main">
        <span class="inspector-head">
          <span class="inspector-dot" style="background:${bandCol};"></span>
          <span class="inspector-label">${spec.label}</span>
          <span class="mono inspector-band">${spec.band}</span>
        </span>
        <span class="inspector-sep" aria-hidden="true"></span>
        <span class="mono inspector-metrics">
          <span>λ <strong>${waveStr} Å</strong></span>
          ${obsWaveHtml}
          <span>log₁₀ N <strong>${spec.logNTotal.toFixed(2)}</strong> cm⁻²</span>
          <span>EW <strong>${ewStr}</strong> mÅ</span>
          <span>b<sub>eff</sub> <strong>${m.bEff.toFixed(1)}</strong> km/s</span>
          <span>v<sub>cen</sub> <strong>${vCenStr}</strong> km/s</span>
          <span style="color:${sigColor};font-weight:600;">${m.nSigma.toFixed(1)}σ</span>
        </span>
        ${compsHtml}
      </div>
      <div style="display:inline-flex;align-items:center;gap:5px;flex-shrink:0;">
        <button
          type="button"
          class="primary-btn"
          data-action="expand-ion"
          title="Open high-res single-ion velocity zoom, Voigt decomposition &amp; O−C residuals (or double-click subplot)"
          style="height:22px;padding:0 9px;font-size:10.5px;gap:4px;"
        >
          <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M10 2h4v4M6 14H2v-4M14 2L9.5 6.5M2 14l4.5-4.5"/>
          </svg>
          <span>Expand / Fit</span>
        </button>
        <button
          type="button"
          class="inspector-close-btn"
          data-action="close-inspector"
          title="Dismiss ion inspection (Esc)"
          aria-label="Close ion inspection"
        >×</button>
      </div>
    `;

    this.inspectorEl.querySelector('[data-action="expand-ion"]')?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.openIonZoom(spec);
    });

    this.inspectorEl.querySelector('[data-action="close-inspector"]')?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.selectedIonId = null;
      this.syncInspector();
      this.syncDetectabilityIonSelection();
      this.syncSelectedHighlight();
      this.draw();
    });

    if (wasHidden) {
      requestAnimationFrame(() => this.resize());
    }
  }

  private bindEvents(): void {
    const handlePresetSelect = (presetId: string) => {
      uisfx.play('select');
      const prevId = getObservatoryState().presetId;
      const next = setObservatoryPreset(presetId);
      if (prevId === next.presetId) {
        this.applyObservatoryPresetToStore(next.preset);
      }
    };

    this.obsPresetSelect.addEventListener('change', () => {
      handlePresetSelect(this.obsPresetSelect.value);
    });
    this.spectraObsPresetSelect.addEventListener('change', () => {
      handlePresetSelect(this.spectraObsPresetSelect.value);
    });

    this.obsRedshiftInput.addEventListener('input', () => {
      setObservedRedshift(Number(this.obsRedshiftInput.value));
    });
    this.spectraObsRedshiftInput.addEventListener('input', () => {
      setObservedRedshift(Number(this.spectraObsRedshiftInput.value));
    });

    this.rUvInput.addEventListener('input', () => {
      store.updateSpectraControls({ rUV: logSliderToR(Number(this.rUvInput.value)) });
    });
    this.rEuvInput.addEventListener('input', () => {
      store.updateSpectraControls({ rEUV: logSliderToR(Number(this.rEuvInput.value)) });
    });
    this.rXrayInput.addEventListener('input', () => {
      store.updateSpectraControls({ rXray: logSliderToR(Number(this.rXrayInput.value)) });
    });
    this.snrInput.addEventListener('input', () => {
      store.updateSpectraControls({ snr: Number(this.snrInput.value) });
    });
    this.velInput.addEventListener('input', () => {
      store.updateSpectraControls({ velWindow: Number(this.velInput.value) });
    });
    this.impactInput.addEventListener('input', () => {
      const bounds = getPhysicalRayBounds(store.get().activeObject);
      const physB = Number(this.impactInput.value);
      const frac = Math.max(0, Math.min(0.92, physB / bounds.halfBox));
      store.updateRay({ impactB: frac, custom: true });
    });
    this.azInput.addEventListener('input', () => {
      store.updateRay({ azimuthDeg: Number(this.azInput.value), custom: true });
    });
    this.incInput.addEventListener('input', () => {
      store.updateRay({ inclinationDeg: Number(this.incInput.value), custom: true });
    });

    this.el.querySelector('[data-action="prev-sightline"]')?.addEventListener('click', () => {
      this.stepSightline(-1);
    });
    this.el.querySelector('[data-action="next-sightline"]')?.addEventListener('click', () => {
      this.stepSightline(1);
    });
    this.snapHostedBtn.addEventListener('click', () => {
      uisfx.play('select');
      store.setCustomRayMode(false);
    });
    this.comparePinBtn.addEventListener('click', () => {
      uisfx.play('select');
      this.pinCurrentAsReference();
    });
    this.compareClearBtn.addEventListener('click', () => {
      uisfx.play('click');
      this.clearReference();
    });

    this.controlsBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.setControlsOpen(!this.controlsOpen);
    });
    this.el.querySelector('[data-action="close-controls"]')?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.setControlsOpen(false);
    });
    this.controlsPopover.addEventListener('click', (e) => e.stopPropagation());
    window.addEventListener('click', this.onWindowClickBound);
    window.addEventListener('keydown', this.onWindowKeyDownBound);

    this.el.querySelectorAll<HTMLButtonElement>('[data-view]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const rawView = btn.dataset.view;
        const nextMode: SpectraViewMode =
          rawView === 'detectability'
            ? 'detectability'
            : rawView === 'analysis'
              ? 'analysis'
              : 'spectra';
        if (nextMode !== this.viewMode) uisfx.play('select');
        this.viewMode = nextMode;
        this.hoverVel = null;
        this.hoverIonIdx = null;
        this.hoverDetectPt = null;
        this.hoverReadout.classList.remove('visible');
        this.el.querySelectorAll<HTMLButtonElement>('[data-view]').forEach((b) => {
          b.classList.toggle('active', b.dataset.view === this.viewMode);
        });
        const isAnalysis = this.viewMode === 'analysis';
        const isDetectability = this.viewMode === 'detectability';
        const isSpectra = this.viewMode === 'spectra';
        if (!isSpectra && this.controlsOpen) {
          this.setControlsOpen(false);
        }
        this.spectraContextRowEl.hidden = !isSpectra;
        this.bandFilterGroupEl.hidden = !isSpectra;
        if (this.spectraLayoutGroupEl) {
          this.spectraLayoutGroupEl.hidden = !isSpectra;
        }
        this.obsControlsEl.hidden = !isDetectability;
        this.detectIonRailEl.hidden = !isDetectability;
        this.provenanceFooterEl.hidden = isAnalysis;
        this.canvas.hidden = isAnalysis;
        this.hoverReadout.hidden = isAnalysis;
        this.analysisView.setVisible(isAnalysis);
        this.syncComparisonUi();
        this.syncInspector();
        if (isDetectability) {
          this.syncObservatoryUi(getObservatoryState());
          this.syncDetectabilityIonRail();
        }
        if (isAnalysis) {
          this.syncAnalysisView(store.get());
          requestAnimationFrame(() => this.analysisView.resize());
        } else {
          requestAnimationFrame(() => this.resize());
        }
      });
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-band]').forEach((btn) => {
      btn.addEventListener('click', () => {
        uisfx.play('select');
        store.updateSpectraControls({ bandFilter: btn.dataset.band as 'ALL' | SpectralBand });
      });
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-spectra-view]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next: SpectraLayoutMode = btn.dataset.spectraView === 'stack' ? 'stack' : 'grid';
        if (next !== this.spectraLayoutMode) uisfx.play('select');
        this.setSpectraViewMode(next);
      });
    });

    this.el.querySelector('[data-toggle="intrinsic"]')?.addEventListener('click', () => {
      const next = !store.get().spectraControls.showIntrinsic;
      uisfx.play(next ? 'toggle-on' : 'toggle-off');
      store.updateSpectraControls({ showIntrinsic: next });
    });
    this.el.querySelector('[data-toggle="noise"]')?.addEventListener('click', () => {
      const next = !store.get().spectraControls.showNoise;
      uisfx.play(next ? 'toggle-on' : 'toggle-off');
      store.updateSpectraControls({ showNoise: next });
    });
    this.el.querySelector('[data-toggle="voigt"]')?.addEventListener('click', () => {
      const next = !store.get().spectraControls.showVoigtFit;
      uisfx.play(next ? 'toggle-on' : 'toggle-off');
      store.updateSpectraControls({ showVoigtFit: next });
    });
    this.el.querySelector('[data-action="cast-now"]')?.addEventListener('click', () => {
      uisfx.play('ray');
      void this.castRay();
    });
    this.copyLatexBtn.addEventListener('click', () => {
      void this.copyLatexTable();
    });

    // Click-to-inspect ion subplot (Grid) or click-to-zoom ion strip (Stack) & Detectability ion rail
    this.canvas.addEventListener('click', (e) => {
      const rect = this.canvas.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      const visible = this.getVisibleSpectra();
      if (visible.length === 0) return;

      if (this.viewMode === 'detectability') {
        const dl = this.lastDetectLayout;
        if (dl && dl.showRail && x >= dl.railX) {
          const hit = dl.railRows.find((r) => y >= r.y && y <= r.y + r.h);
          if (hit) {
            uisfx.play('select');
            this.selectedIonId = this.selectedIonId === hit.spec.ionId ? null : hit.spec.ionId;
            this.notifyIonFocusChange(this.selectedIonId);
            this.syncInspector();
            this.syncDetectabilityIonSelection();
            this.syncSelectedHighlight();
            this.draw();
            return;
          }
        }
        return;
      }

      if (this.spectraLayoutMode === 'stack') {
        const ordered = this.getStackOrderedSpectra(visible);
        const hit = this.hitTestStackRow(x, y, rect.width, rect.height, ordered);
        if (!hit) return;
        const spec = ordered[hit.idx];
        uisfx.play('select');
        this.openIonZoom(spec);
        return;
      }

      const hit = this.hitTestSpectraCell(x, y, rect.width, rect.height, visible);
      if (!hit) return;
      const spec = visible[hit.idx];
      uisfx.play('select');
      this.selectedIonId = this.selectedIonId === spec.ionId ? null : spec.ionId;
      this.notifyIonFocusChange(this.selectedIonId);
      this.syncInspector();
      this.syncDetectabilityIonSelection();
      this.syncSelectedHighlight();
      this.draw();
    });

    // Double-click any ion subplot (or Detectability ion rail row) to open high-res Voigt zoom modal
    this.canvas.addEventListener('dblclick', (e) => {
      const rect = this.canvas.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      const visible = this.getVisibleSpectra();
      if (visible.length === 0) return;

      if (this.viewMode === 'detectability') {
        const dl = this.lastDetectLayout;
        if (dl && dl.showRail && x >= dl.railX) {
          const hit = dl.railRows.find((r) => y >= r.y && y <= r.y + r.h);
          if (hit) {
            e.preventDefault();
            this.openIonZoom(hit.spec);
          }
        }
        return;
      }

      if (this.spectraLayoutMode === 'stack') {
        const ordered = this.getStackOrderedSpectra(visible);
        const hit = this.hitTestStackRow(x, y, rect.width, rect.height, ordered);
        if (!hit) return;
        e.preventDefault();
        if (!this.zoomModal.isOpen()) {
          this.openIonZoom(ordered[hit.idx]);
        }
        return;
      }

      const hit = this.hitTestSpectraCell(x, y, rect.width, rect.height, visible);
      if (!hit) return;
      e.preventDefault();
      this.openIonZoom(visible[hit.idx]);
    });

    // Crosshair hover interaction
    this.canvas.addEventListener('pointermove', (e) => {
      const rect = this.canvas.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      const visible = this.getVisibleSpectra();
      if (visible.length === 0) return;

      if (this.viewMode === 'detectability') {
        const dl = this.lastDetectLayout;
        if (!dl) return;
        if (dl.showRail && x >= dl.railX) {
          const hit = dl.railRows.find((r) => y >= r.y && y <= r.y + r.h);
          this.canvas.style.cursor = hit ? 'pointer' : 'default';
          if (hit) {
            const m = computeIonMetrics(hit.spec, store.get());
            this.hoverReadout.textContent = `${hit.spec.label}  ${m.nSigma.toFixed(1)}σ  EW=${hit.spec.ewMilliA.toFixed(1)} mÅ  b=${m.bEff.toFixed(0)} km/s  (click to inspect)`;
            this.hoverReadout.classList.add('visible');
          } else {
            this.hoverReadout.classList.remove('visible');
          }
          this.hoverDetectPt = null;
          this.draw();
          return;
        }
        const inPlot =
          x >= dl.plotX && x <= dl.plotX + dl.plotW && y >= dl.plotY && y <= dl.plotY + dl.plotH;
        this.canvas.style.cursor = inPlot ? 'crosshair' : 'default';
        if (inPlot) {
          this.hoverDetectPt = { x, y };
          const logR =
            Math.log10(dl.rMin) + ((x - dl.plotX) / dl.plotW) * (Math.log10(dl.rMax) - Math.log10(dl.rMin));
          const logSn =
            Math.log10(dl.snMax) - ((y - dl.plotY) / dl.plotH) * (Math.log10(dl.snMax) - Math.log10(dl.snMin));
          const rVal = Math.pow(10, logR);
          const snVal = Math.pow(10, logSn);
          const st = store.get();
          const detectedCount = visible.filter((s) => snVal >= computeIonMetrics(s, st).snrMin5(rVal)).length;
          this.hoverReadout.innerHTML = `<span>R = ${formatCompactR(Math.round(rVal))}</span><span class="v-sep" aria-hidden="true"></span><span>S/N = ${snVal >= 10 ? snVal.toFixed(0) : snVal.toFixed(1)}</span><span class="v-sep" aria-hidden="true"></span><span>${detectedCount}/${visible.length} ions ≥ 5σ</span>`;
          this.hoverReadout.classList.add('visible');
          this.draw();
        } else {
          this.hoverDetectPt = null;
          this.hoverReadout.classList.remove('visible');
          this.draw();
        }
        return;
      }

      if (this.spectraLayoutMode === 'stack') {
        const ordered = this.getStackOrderedSpectra(visible);
        const hit = this.hitTestStackRow(x, y, rect.width, rect.height, ordered);
        if (hit) {
          this.canvas.style.cursor = 'pointer';
          const { idx, layout, inPlot } = hit;
          const vWin = store.get().spectraControls.velWindow;
          const spec = ordered[idx];
          this.hoverIonIdx = idx;

          if (inPlot) {
            const localX = (x - layout.plotX) / Math.max(1, layout.plotW);
            this.hoverVel = Math.max(-vWin, Math.min(vWin, (localX * 2 - 1) * vWin));
            const pix = Math.max(
              0,
              Math.min(
                spec.velocity.length - 1,
                Math.round(((this.hoverVel + vWin) / (2 * vWin)) * (spec.velocity.length - 1)),
              ),
            );
            const flux = spec.voigtFit[pix] ?? 1;
            const refMatch = this.findMatchingRefSpectrum(spec);
            const deltaTxt =
              refMatch && Number.isFinite(spec.logNTotal) && Number.isFinite(refMatch.logNTotal)
                ? `  ΔlogN=${spec.logNTotal - refMatch.logNTotal >= 0 ? '+' : ''}${(spec.logNTotal - refMatch.logNTotal).toFixed(2)}`
                : '';
            this.hoverReadout.textContent = `${spec.label}  v=${this.hoverVel >= 0 ? '+' : ''}${this.hoverVel.toFixed(0)} km/s  F=${flux.toFixed(3)}  logN=${spec.logNTotal.toFixed(2)}${deltaTxt}  EW=${spec.ewMilliA.toFixed(0)} mÅ`;
            this.hoverReadout.classList.add('visible');
            this.scheduleHoverHighlight(spec, this.hoverVel);
          } else {
            this.hoverVel = null;
            this.hoverReadout.textContent = `${spec.label}  logN=${spec.logNTotal.toFixed(2)}  EW=${spec.ewMilliA.toFixed(0)} mÅ  (click to zoom)`;
            this.hoverReadout.classList.add('visible');
            this.syncSelectedHighlight();
          }
          this.draw();
        } else {
          const hadHover = this.hoverVel !== null || this.hoverIonIdx !== null;
          this.hoverVel = null;
          this.hoverIonIdx = null;
          this.canvas.style.cursor = 'default';
          this.hoverReadout.classList.remove('visible');
          this.syncSelectedHighlight();
          if (hadHover) this.draw();
        }
        return;
      }

      const hit = this.hitTestSpectraCell(x, y, rect.width, rect.height, visible);
      if (hit) {
        this.canvas.style.cursor = 'pointer';
        const { idx, col, layout } = hit;
        const localX = (x - layout.pad.left - col * layout.cellW - 8) / Math.max(1, layout.cellW - 16);
        const vWin = store.get().spectraControls.velWindow;
        this.hoverVel = Math.max(-vWin, Math.min(vWin, (localX * 2 - 1) * vWin));
        this.hoverIonIdx = idx;

        const spec = visible[idx];
        const pix = Math.max(
          0,
          Math.min(
            spec.velocity.length - 1,
            Math.round(((this.hoverVel + vWin) / (2 * vWin)) * (spec.velocity.length - 1)),
          ),
        );
        const flux = spec.voigtFit[pix] ?? 1;
        const refMatch = this.findMatchingRefSpectrum(spec);
        const deltaTxt =
          refMatch && Number.isFinite(spec.logNTotal) && Number.isFinite(refMatch.logNTotal)
            ? `  ΔlogN=${spec.logNTotal - refMatch.logNTotal >= 0 ? '+' : ''}${(spec.logNTotal - refMatch.logNTotal).toFixed(2)}`
            : '';
        this.hoverReadout.textContent = `${spec.label}  v=${this.hoverVel >= 0 ? '+' : ''}${this.hoverVel.toFixed(0)} km/s  F=${flux.toFixed(3)}  logN=${spec.logNTotal.toFixed(2)}${deltaTxt}  EW=${spec.ewMilliA.toFixed(0)} mÅ`;
        this.hoverReadout.classList.add('visible');
        this.scheduleHoverHighlight(spec, this.hoverVel);
        this.draw();
      } else {
        this.canvas.style.cursor = 'default';
        this.syncSelectedHighlight();
      }
    });

    this.canvas.addEventListener('pointerleave', () => {
      this.hoverVel = null;
      this.hoverIonIdx = null;
      this.hoverDetectPt = null;
      this.canvas.style.cursor = 'default';
      this.hoverReadout.classList.remove('visible');
      this.syncSelectedHighlight();
      this.draw();
    });
  }

  private formatHostedImpact(bKpc: number, state: StudioState, compact = false): string {
    const bounds = getPhysicalRayBounds(state.activeObject);
    const toKpc = unitToKpcFactor(bounds.unit);
    const bInUnit = toKpc > 0 ? bKpc / toKpc : bKpc;
    return formatPhysicalLength(bInUnit, bounds.unit, compact);
  }

  private syncProvenance(state: StudioState): void {
    const isLocal =
      state.engineMode === 'rust-local' ||
      Boolean(state.activeObject.hdf5Path) ||
      state.activeObject.id.startsWith('native-');
    const bounds = getPhysicalRayBounds(state.activeObject);
    const physB = Math.max(0, Math.min(bounds.maxImpact, state.ray.impactB * bounds.halfBox));
    const isHostedActive = !isLocal && this.lastSource === 'hf-cloud' && this.activeHosted !== null;

    const cleanProvenance = sanitizeDots(this.lastProvenance || '');
    const badgeText = isHostedActive
      ? cleanProvenance || 'THOR / CLOUDY c17.03 (HF SSD)'
      : 'Live Rust SALSA + CLOUDY';

    if (this.provenanceBadgeEl) {
      this.provenanceBadgeEl.textContent = badgeText;
      this.provenanceBadgeEl.style.color = isHostedActive ? 'var(--text-secondary)' : 'var(--emerald)';
    }

    if (this.provenanceDetailEl) {
      if (isHostedActive && this.activeHosted) {
        const bTxt = this.formatHostedImpact(this.activeHosted.bKpc, state, false);
        const compTxt =
          this.activeHosted.totalComponents > 0
            ? `${this.activeHosted.totalComponents} comps`
            : `${this.spectra.length} ions`;
        this.provenanceDetailEl.innerHTML = `<span>${this.activeHosted.sid}</span><span class="v-sep" aria-hidden="true"></span><span>b = ${bTxt}</span><span class="v-sep" aria-hidden="true"></span><span>${compTxt}</span>`;
        this.provenanceDetailEl.title = `Sightline ${this.activeHosted.sid} (${this.activeHosted.orientation}, b = ${this.activeHosted.bKpc.toFixed(2)} kpc, φ = ${Math.round(this.activeHosted.azimuthDeg)}°, cache: ${this.activeHosted.cacheStatus})`;
      } else if (isLocal) {
        const bTxt = formatPhysicalLength(physB, bounds.unit, false);
        this.provenanceDetailEl.innerHTML = `<span>Local HDF5</span><span class="v-sep" aria-hidden="true"></span><span>b = ${bTxt}</span>`;
        this.provenanceDetailEl.title = 'Live Rust KD-tree SALSA + CLOUDY c17.03 synthesis';
      } else {
        const modeLabel = store.isCustomRayActive() ? 'Custom ray' : 'Rust fallback';
        const bTxt = formatPhysicalLength(physB, bounds.unit, false);
        this.provenanceDetailEl.innerHTML = `<span>${modeLabel}</span><span class="v-sep" aria-hidden="true"></span><span>b = ${bTxt}</span>`;
        this.provenanceDetailEl.title = 'Live Rust SALSA + CLOUDY synthesis';
      }
    }

    const activeBText =
      isHostedActive && this.activeHosted
        ? this.formatHostedImpact(this.activeHosted.bKpc, state, false)
        : formatPhysicalLength(physB, bounds.unit, false);

    if (this.sightlineNavEl && this.sightlineIndexEl) {
      if (isHostedActive && this.activeHosted && this.activeHosted.catalogSize > 1) {
        this.sightlineNavEl.hidden = false;
        this.sightlineIndexEl.textContent = `Ray ${this.activeHosted.sightlineIndex + 1} / ${this.activeHosted.catalogSize}`;
        if (this.sightlineBEl) {
          this.sightlineBEl.textContent = `b = ${activeBText}`;
        }
        if (this.sightlineBSoloEl) {
          this.sightlineBSoloEl.hidden = true;
        }
      } else {
        this.sightlineNavEl.hidden = true;
        if (this.sightlineBSoloEl) {
          this.sightlineBSoloEl.hidden = false;
          this.sightlineBSoloEl.textContent = `b = ${activeBText}`;
        }
      }
    }

    if (this.snapHostedBtn) {
      this.snapHostedBtn.hidden = isLocal || !store.isCustomRayActive();
    }

    if (this.allBandBtn) {
      const count = this.spectra.length > 0 ? this.spectra.length : isLocal ? 16 : 12;
      this.allBandBtn.textContent = `All ${count}`;
    }

    if (this.copyLatexBtn) {
      const count = this.spectra.length > 0 ? this.spectra.length : isLocal ? 16 : 12;
      this.copyLatexBtn.title = `Copy ${count}-ion LaTeX kinematics table`;
    }

    if (this.sourceBadgeEl) {
      this.sourceBadgeEl.textContent = isHostedActive && this.activeHosted
        ? `${badgeText} / ${this.activeHosted.sid}`
        : `${badgeText} / ${state.activeObject.scale} (${bounds.unit})`;
    }
  }

  private syncControls(state: StudioState): void {
    const c = state.spectraControls;
    const r = state.ray;
    const bounds = getPhysicalRayBounds(state.activeObject);
    const scaleCfg = SCALE_PHYSICS[state.activeObject.scale];
    const physB = Math.max(0, Math.min(bounds.maxImpact, r.impactB * bounds.halfBox));

    this.rUvInput.value = String(rToLogSlider(c.rUV));
    this.rEuvInput.value = String(rToLogSlider(c.rEUV));
    this.rXrayInput.value = String(rToLogSlider(c.rXray));
    this.snrInput.value = String(c.snr);

    // Scale-aware velocity window range
    this.velInput.min = String(scaleCfg.minVelWindow);
    this.velInput.max = String(scaleCfg.maxVelWindow);
    this.velInput.step = String(scaleCfg.velStep);
    this.velInput.value = String(Math.max(scaleCfg.minVelWindow, Math.min(scaleCfg.maxVelWindow, c.velWindow)));

    // Scale-aware physical Impact b slider range & step
    this.impactInput.min = '0';
    this.impactInput.max = String(Number(bounds.maxImpact.toPrecision(4)));
    this.impactInput.step = String(bounds.step);
    this.impactInput.value = String(Number(physB.toPrecision(4)));
    this.impactInput.setAttribute('aria-valuetext', formatPhysicalLength(physB, bounds.unit, false));

    this.azInput.value = String(Math.round(r.azimuthDeg));
    this.incInput.value = String(Math.round(r.inclinationDeg));

    if (this.impactLabelEl) {
      this.impactLabelEl.textContent = `Impact b (${bounds.unit})`;
    }

    const setVal = (key: string, txt: string) => {
      const node = this.el.querySelector(`[data-val="${key}"]`);
      if (node) node.textContent = txt;
    };

    const bDetailed = formatPhysicalLength(physB, bounds.unit, false);
    setVal('rUV', c.rUV.toLocaleString());
    setVal('rEUV', c.rEUV.toLocaleString());
    setVal('rXray', c.rXray.toLocaleString());
    setVal('snr', String(c.snr));
    setVal('velWindow', `±${c.velWindow} km/s`);
    setVal('impactB', bDetailed);
    setVal('azimuth', `${Math.round(r.azimuthDeg)}°`);
    setVal('inclination', `${Math.round(r.inclinationDeg)}°`);

    if (this.telemetryPillEl) {
      const rActive =
        c.bandFilter === 'EUV' ? c.rEUV : c.bandFilter === 'X-ray' ? c.rXray : c.rUV;
      this.telemetryPillEl.innerHTML = `<span>R ${formatCompactR(rActive)}</span><span class="v-sep" aria-hidden="true"></span><span>S/N ${c.snr}</span>`;
    }

    this.el.querySelectorAll<HTMLButtonElement>('[data-band]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.band === c.bandFilter);
    });

    this.syncProvenance(state);

    const syncToggle = (key: string, active: boolean) => {
      const el = this.el.querySelector(`[data-toggle="${key}"]`);
      if (!el) return;
      el.classList.toggle('active', active);
      el.setAttribute('aria-checked', String(active));
    };
    syncToggle('intrinsic', c.showIntrinsic);
    syncToggle('noise', c.showNoise);
    syncToggle('voigt', c.showVoigtFit);
  }

  private scheduleCast(): void {
    if (this.pendingFrame) cancelAnimationFrame(this.pendingFrame);
    this.pendingFrame = requestAnimationFrame(() => {
      this.pendingFrame = 0;
      void this.castRay();
    });
  }

  async castRay(): Promise<void> {
    this.abortCtrl?.abort();
    const ctrl = new AbortController();
    this.abortCtrl = ctrl;

    const st = store.get();
    try {
      const res = await castSightlineRay({
        engineMode: st.engineMode,
        object: st.activeObject,
        ray: st.ray,
        controls: st.spectraControls,
        sightlineId: store.getSelectedSightlineId(),
        customRay: store.isCustomRayActive(),
        matchRayGeometry: store.shouldMatchNearestSightline(),
        signal: ctrl.signal,
      });
      if (ctrl.signal.aborted) return;
      this.spectra = res.spectra;
      this.lastSource = res.source;
      this.lastProvenance = sanitizeDots(res.provenance);
      this.activeHosted = res.hosted ?? null;
      this.lastLosProfile =
        res.source === 'rust-local' && Array.isArray(res.losProfile) && res.losProfile.length > 0
          ? res.losProfile
          : null;
      this.analysisView.setLosProfile(this.lastLosProfile);
      store.updateTelemetry({ rayLatencyMs: res.latencyMs });
      const latestState = store.get();
      this.syncControls(latestState);
      this.syncInspector();
      this.syncDetectabilityIonRail();
      this.syncAnalysisView(latestState);
      if (this.hoverVel === null) {
        this.syncSelectedHighlight();
      }
      if (this.activeHosted) {
        this.prefetchAdjacentSightlines(latestState.activeObject, this.activeHosted);
      }
      if (this.zoomModal.isOpen() && this.zoomIonId) {
        const refreshed = this.spectra.find((s) => s.ionId === this.zoomIonId);
        if (refreshed) {
          this.zoomModal.update(
            {
              spec: refreshed,
              ionList: this.getZoomIonList(),
              hostedMeta: this.activeHosted,
              detailComponents: this.activeHosted?.componentsByIonId[refreshed.ionId] ?? null,
              state: latestState,
              sourceLabel: this.lastProvenance,
              onVoigtRefit: (ionId, updated) => this.applyLiveVoigtRefit(ionId, updated),
            },
            { preserveView: true },
          );
        }
      }
      this.draw();
    } catch {
      // aborted
    }
  }

  async copyLatexTable(): Promise<string> {
    const st = store.get();
    const list = this.spectra;
    const bounds = getPhysicalRayBounds(st.activeObject);
    const physB = Math.max(0, Math.min(bounds.maxImpact, st.ray.impactB * bounds.halfBox));
    const bKpc =
      this.activeHosted && Number.isFinite(this.activeHosted.bKpc)
        ? this.activeHosted.bKpc
        : physB * bounds.toKpc;

    const rows: LatexKinematicsRow[] = list.map((spec) => {
      const atom = getIonAtomicLine(spec.ionId || spec.label, spec.wavelengthA);
      const n = spec.velocity.length;
      const fluxSource =
        spec.intrinsic.length === n
          ? spec.intrinsic
          : spec.voigtFit.length === n
            ? spec.voigtFit
            : spec.noisy;
      const kin = computeKinematics(
        spec.velocity,
        fluxSource,
        atom.lambda0A,
        atom.fOsc,
        st.spectraControls.snr,
      );
      return {
        ion: spec.label,
        lambda0A: atom.lambda0A,
        logN: spec.logNTotal,
        ewMa: kin.ewMa,
        ewErrMa: kin.ewErrMa,
        dv90Kms: kin.dv90Kms,
        vCentroidKms: kin.vCentroidKms,
        logNAod: kin.logNAod,
        saturated: kin.saturated,
      };
    });

    const latex = formatLatexTable(
      {
        haloLabel: st.activeObject.name,
        suite: st.activeObject.suite,
        bKpc,
      },
      rows,
    );

    uisfx.play('click');
    await copyTextToClipboard(latex);

    if (this.copyLatexBtn) {
      this.copyLatexBtn.textContent = 'Copied ✓';
      this.copyLatexBtn.classList.add('active');
      if (this.copyLatexTimer !== null) window.clearTimeout(this.copyLatexTimer);
      this.copyLatexTimer = window.setTimeout(() => {
        this.copyLatexTimer = null;
        this.copyLatexBtn.textContent = 'LaTeX';
        this.copyLatexBtn.classList.remove('active');
      }, 1800);
    }

    return latex;
  }

  exportCsv(): void {
    const visible = this.getVisibleSpectra();
    if (visible.length === 0) return;
    const st = store.get();
    const rows: string[] = [
      'ion_id,label,band,wavelength_A,velocity_kms,flux_intrinsic,flux_noisy,flux_voigt_fit,logN_total,ew_mA,b_eff_kms,v_cen_kms',
    ];
    for (const s of visible) {
      if (!s.velocity || s.velocity.length === 0) continue;
      const m = computeIonMetrics(s, st);
      const safeLabel = `"${s.label.replace(/"/g, '""')}"`;
      const logN = Number.isFinite(s.logNTotal) ? s.logNTotal.toFixed(3) : '0.000';
      const ew = Number.isFinite(s.ewMilliA) ? s.ewMilliA.toFixed(2) : '0.00';
      const bEff = Number.isFinite(m.bEff) ? m.bEff.toFixed(2) : '0.00';
      const vCen = Number.isFinite(m.vCen) ? m.vCen.toFixed(2) : '0.00';
      const wave = Number.isFinite(s.wavelengthA) ? s.wavelengthA.toFixed(3) : '0.000';
      for (let i = 0; i < s.velocity.length; i++) {
        const v = Number.isFinite(s.velocity[i]) ? s.velocity[i].toFixed(2) : '0.00';
        const fInt = Number.isFinite(s.intrinsic[i]) ? s.intrinsic[i].toFixed(5) : '1.00000';
        const fNoisy = Number.isFinite(s.noisy[i]) ? s.noisy[i].toFixed(5) : '1.00000';
        const fVoigt = Number.isFinite(s.voigtFit[i]) ? s.voigtFit[i].toFixed(5) : '1.00000';
        rows.push(
          `${s.ionId},${safeLabel},${s.band},${wave},${v},${fInt},${fNoisy},${fVoigt},${logN},${ew},${bEff},${vCen}`,
        );
      }
    }
    const blob = new Blob([rows.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const safeId = st.activeObject.id.replace(/[^a-zA-Z0-9_-]/g, '_');
    a.href = url;
    a.download = `cosmic-gas-studio_spectra_${safeId}.csv`;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  private getVisibleSpectra(): IonSpectrum[] {
    const filter = store.get().spectraControls.bandFilter;
    if (filter === 'ALL') return this.spectra;
    return this.spectra.filter((s) => s.band === filter);
  }

  resize(): void {
    if (this.viewMode === 'analysis') {
      this.analysisView.resize();
      return;
    }
    const w = this.canvasWrap.clientWidth;
    const h = this.canvasWrap.clientHeight;
    if (w <= 0 || h <= 0) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.canvas.width = Math.round(w * dpr);
    this.canvas.height = Math.round(h * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.draw();
  }

  draw(): void {
    if (this.viewMode === 'analysis') return;
    const w = this.canvasWrap.clientWidth;
    const h = this.canvasWrap.clientHeight;
    if (w <= 0 || h <= 0) return;

    const ctx = this.ctx;
    const st = store.get();
    const pal = readThemePalette(st.theme === 'light');
    const c = st.spectraControls;

    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = pal.canvasBg;
    ctx.fillRect(0, 0, w, h);
    ctx.textBaseline = 'alphabetic';
    ctx.textAlign = 'left';

    const visible = this.getVisibleSpectra();
    if (visible.length === 0) return;

    if (this.viewMode === 'detectability') {
      ctx.save();
      this.drawDetectability(ctx, w, h, visible, pal, st);
      ctx.restore();
      return;
    }

    if (this.spectraLayoutMode === 'stack') {
      ctx.save();
      this.drawVelocityStack(ctx, w, h, this.getStackOrderedSpectra(visible), pal, st);
      ctx.restore();
      return;
    }

    const { cols, rows, pad, cellW, cellH } = this.computeGridLayout(w, h, visible.length);
    const vWin = c.velWindow;

    const bandColor = (band: SpectralBand): string =>
      band === 'UV' ? pal.bandUV : band === 'EUV' ? pal.bandEUV : pal.bandXray;

    for (let idx = 0; idx < visible.length; idx++) {
      const spec = visible[idx];
      const col = idx % cols;
      const row = Math.floor(idx / cols);

      const x0 = pad.left + col * cellW + 4;
      const y0 = pad.top + row * cellH + 4;
      const pw = cellW - 8;
      const ph = cellH - 8;
      if (pw < 20 || ph < 20) continue;

      const isSelected = this.selectedIonId === spec.ionId;
      const isHovered = this.hoverIonIdx === idx;

      // Panel card background
      ctx.fillStyle = isSelected ? pal.cardBgSelected : pal.cardBg;
      ctx.strokeStyle = isSelected
        ? pal.gold
        : isHovered
          ? pal.accentBorder
          : pal.borderHairline;
      ctx.lineWidth = isSelected ? 1.6 : 1;
      ctx.beginPath();
      ctx.roundRect(x0, y0, pw, ph, 6);
      ctx.fill();
      ctx.stroke();

      // Subtle top accent highlight on selected card
      if (isSelected) {
        ctx.save();
        ctx.beginPath();
        ctx.roundRect(x0 + 1, y0 + 1, pw - 2, ph - 2, 5);
        ctx.clip();
        ctx.fillStyle = pal.gold;
        ctx.fillRect(x0 + 1, y0 + 1, pw - 2, 2);
        ctx.restore();
      }

      const plotX = x0 + 7;
      const plotY = y0 + 24;
      const plotW = pw - 14;
      const plotH = ph - 30;
      if (plotW <= 4 || plotH <= 4) continue;

      const mapX = (v: number) => plotX + ((v + vWin) / (2 * vWin)) * plotW;
      const mapY = (f: number) => plotY + (1 - Math.max(-0.08, Math.min(1.18, f)) / 1.18) * plotH;

      // Continuum (F=1.0) & Zero-velocity (v=0) reference lines
      ctx.strokeStyle = pal.gridLine;
      ctx.lineWidth = 1;
      ctx.beginPath();
      const y1 = mapY(1.0);
      const y0Line = mapY(0.0);
      const xZero = mapX(0);
      ctx.moveTo(plotX, y1);
      ctx.lineTo(plotX + plotW, y1);
      ctx.moveTo(plotX, y0Line);
      ctx.lineTo(plotX + plotW, y0Line);
      ctx.moveTo(xZero, plotY);
      ctx.lineTo(xZero, plotY + plotH);
      ctx.stroke();

      // 0) Pinned reference sightline normalized flux overlay (subtle dashed teal underneath active traces)
      const refSpec = this.findMatchingRefSpectrum(spec);
      if (refSpec && refSpec.velocity.length > 1) {
        const refFlux =
          refSpec.intrinsic.length === refSpec.velocity.length
            ? refSpec.intrinsic
            : refSpec.voigtFit.length === refSpec.velocity.length
              ? refSpec.voigtFit
              : null;
        if (refFlux) {
          ctx.save();
          ctx.beginPath();
          ctx.rect(plotX, plotY, plotW, plotH);
          ctx.clip();
          ctx.strokeStyle = pal.isLight
            ? 'rgba(3, 105, 161, 0.68)'
            : 'rgba(56, 189, 248, 0.72)';
          ctx.lineWidth = 1.2;
          ctx.setLineDash([4, 3]);
          ctx.beginPath();
          for (let i = 0; i < refSpec.velocity.length; i++) {
            const px = mapX(refSpec.velocity[i]);
            const py = mapY(refFlux[i]);
            if (i === 0) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
          }
          ctx.stroke();
          ctx.setLineDash([]);
          ctx.restore();
        }
      }

      // 1) Noisy spectrum
      if (c.showNoise && spec.noisy.length > 1) {
        ctx.strokeStyle = pal.noiseStroke;
        ctx.lineWidth = 1;
        ctx.beginPath();
        for (let i = 0; i < spec.velocity.length; i++) {
          const px = mapX(spec.velocity[i]);
          const py = mapY(spec.noisy[i]);
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.stroke();
      }

      // 2) Intrinsic unconvolved profile
      if (c.showIntrinsic && spec.intrinsic.length > 1) {
        ctx.strokeStyle = pal.intrinsicStroke;
        ctx.lineWidth = 1.1;
        ctx.beginPath();
        for (let i = 0; i < spec.velocity.length; i++) {
          const px = mapX(spec.velocity[i]);
          const py = mapY(spec.intrinsic[i]);
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.stroke();
      }

      // 3) Voigt Fit (LSF-convolved)
      if (c.showVoigtFit && spec.voigtFit.length > 1) {
        ctx.strokeStyle = pal.voigtStroke;
        ctx.lineWidth = isSelected ? 1.85 : 1.5;
        ctx.beginPath();
        for (let i = 0; i < spec.velocity.length; i++) {
          const px = mapX(spec.velocity[i]);
          const py = mapY(spec.voigtFit[i]);
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.stroke();
      }

      // Voigt component velocity ticks (subtle on all real-component panels, bold on inspected subplot)
      if (spec.components.length > 0 && (isSelected || this.activeHosted !== null)) {
        const yTickTop = mapY(1.13);
        const yTickBot = mapY(1.03);
        const detailComps = this.activeHosted?.componentsByIonId[spec.ionId];
        ctx.save();
        ctx.strokeStyle = pal.gold;
        ctx.globalAlpha = isSelected ? 1.0 : 0.58;
        ctx.lineWidth = isSelected ? 1.35 : 1.0;
        for (let ci = 0; ci < spec.components.length; ci++) {
          const comp = spec.components[ci];
          if (comp.vCenter < -vWin || comp.vCenter > vWin) continue;
          const cx = mapX(comp.vCenter);
          const isLim = Boolean(detailComps?.[ci]?.isLowerLimit);
          ctx.beginPath();
          if (isLim) ctx.setLineDash([2, 1.5]);
          else ctx.setLineDash([]);
          ctx.moveTo(cx, yTickTop);
          ctx.lineTo(cx, yTickBot);
          ctx.stroke();
        }
        ctx.setLineDash([]);
        ctx.restore();
      }

      // Synchronized velocity crosshair across all panels
      if (this.hoverVel !== null) {
        const hx = mapX(this.hoverVel);
        ctx.strokeStyle = pal.accentBorder;
        ctx.lineWidth = 1;
        ctx.setLineDash([2, 2]);
        ctx.beginPath();
        ctx.moveTo(hx, plotY);
        ctx.lineTo(hx, plotY + plotH);
        ctx.stroke();
        ctx.setLineDash([]);
      }

      // Ion label + band dot + non-overlapping log N readout (enlarged humanist sans-serif)
      ctx.fillStyle = bandColor(spec.band);
      ctx.beginPath();
      ctx.arc(x0 + 10, y0 + 13, 3, 0, Math.PI * 2);
      ctx.fill();

      const rightFontSize = pw >= 165 ? 12 : 11.5;
      ctx.font = `500 ${rightFontSize}px ${UI_FONT}`;
      const fullLogN = `log N ${spec.logNTotal.toFixed(1)}`;
      const shortLogN = `N ${spec.logNTotal.toFixed(1)}`;
      const useFullLogN = pw >= 148;
      const rightLabel = useFullLogN ? fullLogN : shortLogN;
      const rightW = ctx.measureText(rightLabel).width;
      const rightEdge = x0 + pw - 7;

      ctx.fillStyle = isSelected ? pal.accentText : pal.textSecondary;
      ctx.textAlign = 'right';
      ctx.textBaseline = 'alphabetic';
      ctx.fillText(rightLabel, rightEdge, y0 + 17);

      const leftX = x0 + 17;
      const gap = 6;
      const leftFontSize = pw >= 165 ? 12.5 : 12;

      ctx.font = `600 ${leftFontSize}px ${UI_FONT}`;
      let leftLabel = spec.label;
      const compactLeftLabel = leftLabel.replace(/\s+\d+(?:\.\d+)?$/, '');
      const compactLeftW = ctx.measureText(compactLeftLabel).width;

      // Render non-overlapping ΔlogN delta when a matching reference spectrum is pinned and space permits
      let reservedRightW = rightW + gap;
      if (refSpec && Number.isFinite(spec.logNTotal) && Number.isFinite(refSpec.logNTotal)) {
        const dLogN = spec.logNTotal - refSpec.logNTotal;
        const deltaLabel = `Δ${dLogN >= 0 ? '+' : ''}${dLogN.toFixed(2)}`;
        ctx.font = `600 11.5px ${UI_FONT}`;
        const deltaW = ctx.measureText(deltaLabel).width;
        const deltaRightGap = 6;
        const deltaLeftGap = 6;
        if (leftX + compactLeftW + deltaLeftGap + deltaW + deltaRightGap + rightW <= rightEdge) {
          ctx.fillStyle = pal.isLight ? '#0369a1' : '#38bdf8';
          ctx.textAlign = 'right';
          ctx.fillText(deltaLabel, rightEdge - rightW - deltaRightGap, y0 + 17);
          reservedRightW = rightW + deltaRightGap + deltaW + deltaLeftGap;
        }
      }

      const maxLeftW = Math.max(24, rightEdge - leftX - reservedRightW);
      ctx.font = `600 ${leftFontSize}px ${UI_FONT}`;
      if (ctx.measureText(leftLabel).width > maxLeftW) {
        const strippedDec = leftLabel.replace(/\.\d+$/, '');
        leftLabel = ctx.measureText(strippedDec).width <= maxLeftW ? strippedDec : compactLeftLabel;
      }
      ctx.save();
      ctx.beginPath();
      ctx.rect(leftX, y0 + 2, maxLeftW, 20);
      ctx.clip();
      ctx.fillStyle = pal.textPrimary;
      ctx.textAlign = 'left';
      ctx.fillText(leftLabel, leftX, y0 + 17);
      ctx.restore();

      // Leftmost column flux ticks
      if (col === 0) {
        ctx.font = `500 12px ${UI_FONT}`;
        ctx.fillStyle = pal.textSecondary;
        ctx.textAlign = 'right';
        ctx.fillText('1.0', x0 - 6, y1 + 4);
        ctx.fillText('0.0', x0 - 6, y0Line + 4);
      }

      // Bottom row velocity ticks (de-overlapped for narrow cells)
      if (row === rows - 1) {
        ctx.font = `500 12px ${UI_FONT}`;
        ctx.fillStyle = pal.textSecondary;
        const tickY = y0 + ph + 17;
        ctx.textAlign = 'left';
        ctx.fillText(`-${vWin}`, plotX, tickY);
        ctx.textAlign = 'center';
        ctx.fillText(plotW >= 132 ? '0 km/s' : '0', xZero, tickY);
        ctx.textAlign = 'right';
        ctx.fillText(`+${vWin}`, plotX + plotW, tickY);
      }
    }
  }

  private drawVelocityStack(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    ordered: IonSpectrum[],
    pal: ThemePalette,
    st: StudioState,
  ): void {
    const c = st.spectraControls;
    const vWin = c.velWindow;
    const layout = this.computeStackLayout(w, h, ordered.length);
    const {
      cardX,
      cardY,
      cardW,
      cardH,
      headerH,
      leftGutterW,
      rightGutterW,
      plotX,
      plotW,
      stackTop,
      stackH,
      stripH,
    } = layout;

    const mapX = (v: number) => plotX + ((v + vWin) / (2 * vWin)) * plotW;
    const bandColor = (band: SpectralBand): string =>
      band === 'UV' ? pal.bandUV : band === 'EUV' ? pal.bandEUV : pal.bandXray;

    // Outer aligned stack card
    ctx.fillStyle = pal.cardBg;
    ctx.strokeStyle = pal.borderHairline;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(cardX, cardY, cardW, cardH, 7);
    ctx.fill();
    ctx.stroke();

    // Clip all interior stack elements cleanly to card frame
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(cardX + 0.5, cardY + 0.5, cardW - 1, cardH - 1, 6.5);
    ctx.clip();

    // Compact column header bar
    if (headerH > 0) {
      ctx.fillStyle = pal.surface2;
      ctx.fillRect(cardX, cardY, cardW, headerH);
      ctx.strokeStyle = pal.borderHairline;
      ctx.lineWidth = 1;
      ctx.beginPath();
      const hdrY = Math.round(stackTop) - 0.5;
      ctx.moveTo(cardX, hdrY);
      ctx.lineTo(cardX + cardW, hdrY);
      ctx.stroke();

      ctx.font = `600 10px ${UI_FONT}`;
      ctx.fillStyle = pal.textMuted;
      ctx.textBaseline = 'middle';
      const hdrMidY = cardY + headerH * 0.5 + 0.5;
      ctx.textAlign = 'left';
      ctx.fillText(leftGutterW >= 88 ? 'Ion (low → high)' : 'Ion', cardX + 9, hdrMidY);
      ctx.textAlign = 'center';
      ctx.fillText(plotW >= 200 ? 'Aligned Velocity Stack (click strip to zoom)' : 'Velocity Stack', plotX + plotW * 0.5, hdrMidY);
      ctx.textAlign = 'right';
      ctx.fillText('log N', cardX + cardW - 9, hdrMidY);
    }

    // Continuous vertical gutter hairlines
    ctx.strokeStyle = pal.borderHairline;
    ctx.lineWidth = 1;
    ctx.beginPath();
    const leftSepX = Math.round(plotX) - 0.5;
    const rightSepX = Math.round(plotX + plotW) + 0.5;
    ctx.moveTo(leftSepX, stackTop);
    ctx.lineTo(leftSepX, stackTop + stackH);
    ctx.moveTo(rightSepX, stackTop);
    ctx.lineTo(rightSepX, stackTop + stackH);
    ctx.stroke();

    // Shared velocity grid ticks across every strip
    const halfV = Math.round(vWin * 0.5);
    const vTicks = plotW >= 260 ? [-vWin, -halfV, 0, halfV, vWin] : [-vWin, 0, vWin];

    ctx.strokeStyle = pal.gridLine;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (const vt of vTicks) {
      if (vt === -vWin || vt === vWin || vt === 0) continue;
      const gx = Math.round(mapX(vt)) + 0.5;
      ctx.moveTo(gx, stackTop);
      ctx.lineTo(gx, stackTop + stackH);
    }
    ctx.stroke();

    // Shared continuous v = 0 reference line
    ctx.save();
    const xZero = Math.round(mapX(0)) + 0.5;
    ctx.strokeStyle = pal.borderStrong;
    ctx.globalAlpha = pal.isLight ? 0.52 : 0.44;
    ctx.lineWidth = 1;
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(xZero, stackTop);
    ctx.lineTo(xZero, stackTop + stackH);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();

    const lblFontSize = stripH >= 36 ? 11.5 : stripH >= 27 ? 10.5 : 9.5;
    const badgeFontSize = stripH >= 36 ? 10.5 : stripH >= 27 ? 10 : 9;
    const badgeH = Math.max(14, Math.min(18, stripH - 6));

    // Render each aligned ion strip ordered by ionization energy
    for (let idx = 0; idx < ordered.length; idx++) {
      const spec = ordered[idx];
      const y0 = stackTop + idx * stripH;
      const yMid = y0 + stripH * 0.5;
      const isSelected = this.selectedIonId === spec.ionId;
      const isHovered = this.hoverIonIdx === idx;

      if (isSelected) {
        ctx.fillStyle = pal.cardBgSelected;
        ctx.fillRect(cardX, y0, cardW, stripH);
        ctx.fillStyle = pal.gold;
        ctx.fillRect(cardX, y0, 2.5, stripH);
      } else if (isHovered) {
        ctx.save();
        ctx.fillStyle = pal.accentSoft;
        ctx.globalAlpha = 0.65;
        ctx.fillRect(cardX, y0, cardW, stripH);
        ctx.restore();
      }

      // Crisp hairline strip separator
      if (idx > 0) {
        ctx.strokeStyle = pal.borderHairline;
        ctx.lineWidth = 1;
        ctx.beginPath();
        const sepY = Math.round(y0) + 0.5;
        ctx.moveTo(cardX, sepY);
        ctx.lineTo(cardX + cardW, sepY);
        ctx.stroke();
      }

      const vPad = Math.max(2, Math.min(4.5, stripH * 0.12));
      const pyTop = y0 + vPad;
      const pyH = Math.max(6, stripH - vPad * 2);
      const mapY = (f: number) => pyTop + (1 - Math.max(-0.08, Math.min(1.16, f)) / 1.16) * pyH;

      // Subtle continuum (F = 1.0) & zero-flux (F = 0.0) hairlines inside plot region
      ctx.save();
      ctx.strokeStyle = pal.gridLine;
      ctx.globalAlpha = 0.72;
      ctx.lineWidth = 1;
      ctx.beginPath();
      const y1Line = Math.round(mapY(1.0)) + 0.5;
      ctx.moveTo(plotX, y1Line);
      ctx.lineTo(plotX + plotW, y1Line);
      ctx.stroke();
      ctx.restore();

      // Clipped spectral traces inside strip plot area
      ctx.save();
      ctx.beginPath();
      ctx.rect(plotX, y0 + 1, plotW, Math.max(2, stripH - 2));
      ctx.clip();

      // 0) Pinned reference sightline overlay
      const refSpec = this.findMatchingRefSpectrum(spec);
      if (refSpec && refSpec.velocity.length > 1) {
        const refFlux =
          refSpec.intrinsic.length === refSpec.velocity.length
            ? refSpec.intrinsic
            : refSpec.voigtFit.length === refSpec.velocity.length
              ? refSpec.voigtFit
              : null;
        if (refFlux) {
          ctx.strokeStyle = pal.isLight
            ? 'rgba(3, 105, 161, 0.68)'
            : 'rgba(56, 189, 248, 0.72)';
          ctx.lineWidth = 1.15;
          ctx.setLineDash([4, 3]);
          ctx.beginPath();
          for (let i = 0; i < refSpec.velocity.length; i++) {
            const px = mapX(refSpec.velocity[i]);
            const py = mapY(refFlux[i]);
            if (i === 0) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
          }
          ctx.stroke();
          ctx.setLineDash([]);
        }
      }

      // 1) Noisy spectrum
      if (c.showNoise && spec.noisy.length > 1) {
        ctx.strokeStyle = pal.noiseStroke;
        ctx.lineWidth = 0.95;
        ctx.beginPath();
        for (let i = 0; i < spec.velocity.length; i++) {
          const px = mapX(spec.velocity[i]);
          const py = mapY(spec.noisy[i]);
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.stroke();
      }

      // 2) Intrinsic profile
      if (c.showIntrinsic && spec.intrinsic.length > 1) {
        ctx.strokeStyle = pal.intrinsicStroke;
        ctx.lineWidth = 1.05;
        ctx.beginPath();
        for (let i = 0; i < spec.velocity.length; i++) {
          const px = mapX(spec.velocity[i]);
          const py = mapY(spec.intrinsic[i]);
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.stroke();
      }

      // 3) Voigt fit
      if (c.showVoigtFit && spec.voigtFit.length > 1) {
        ctx.strokeStyle = pal.voigtStroke;
        ctx.lineWidth = isSelected || isHovered ? 1.85 : 1.45;
        ctx.beginPath();
        for (let i = 0; i < spec.velocity.length; i++) {
          const px = mapX(spec.velocity[i]);
          const py = mapY(spec.voigtFit[i]);
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.stroke();
      }

      // Subtle Voigt component velocity ticks along top of strip
      if (spec.components.length > 0 && (isSelected || isHovered || this.activeHosted !== null)) {
        const yTickTop = y0 + 2;
        const yTickBot = Math.min(mapY(1.02), y0 + Math.max(5, stripH * 0.18));
        const detailComps = this.activeHosted?.componentsByIonId[spec.ionId];
        ctx.strokeStyle = pal.gold;
        ctx.globalAlpha = isSelected || isHovered ? 0.95 : 0.48;
        ctx.lineWidth = isSelected ? 1.25 : 0.95;
        for (let ci = 0; ci < spec.components.length; ci++) {
          const comp = spec.components[ci];
          if (comp.vCenter < -vWin || comp.vCenter > vWin) continue;
          const cx = mapX(comp.vCenter);
          const isLim = Boolean(detailComps?.[ci]?.isLowerLimit);
          ctx.beginPath();
          if (isLim) ctx.setLineDash([2, 1.5]);
          else ctx.setLineDash([]);
          ctx.moveTo(cx, yTickTop);
          ctx.lineTo(cx, yTickBot);
          ctx.stroke();
        }
        ctx.setLineDash([]);
        ctx.globalAlpha = 1;
      }
      ctx.restore();

      // Left-aligned ion label + band dot
      ctx.fillStyle = bandColor(spec.band);
      ctx.beginPath();
      ctx.arc(cardX + 10, yMid, 2.8, 0, Math.PI * 2);
      ctx.fill();

      const labelX = cardX + 17;
      const maxLblW = Math.max(26, leftGutterW - 22);
      ctx.font = `600 ${lblFontSize}px ${UI_FONT}`;
      let leftText = spec.label;
      if (ctx.measureText(leftText).width > maxLblW) {
        const strippedDec = leftText.replace(/\.\d+$/, '');
        const speciesOnly = leftText.replace(/\s+\d+(?:\.\d+)?$/, '');
        leftText = ctx.measureText(strippedDec).width <= maxLblW ? strippedDec : speciesOnly;
      }
      ctx.save();
      ctx.beginPath();
      ctx.rect(labelX, y0 + 1, maxLblW, stripH - 2);
      ctx.clip();
      ctx.fillStyle = isSelected ? pal.accentText : pal.textPrimary;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(leftText, labelX, yMid + 0.5);
      ctx.restore();

      // Right-aligned log N badge
      ctx.font = `500 ${badgeFontSize}px ${UI_FONT}`;
      const fullBadge = `log N ${spec.logNTotal.toFixed(1)}`;
      const medBadge = `N ${spec.logNTotal.toFixed(1)}`;
      const shortBadge = spec.logNTotal.toFixed(1);
      const availBadgeW = Math.max(24, rightGutterW - 12);
      let badgeTxt = fullBadge;
      if (ctx.measureText(badgeTxt).width + 10 > availBadgeW) {
        badgeTxt = ctx.measureText(medBadge).width + 10 <= availBadgeW ? medBadge : shortBadge;
      }
      const badgeW = Math.min(availBadgeW, ctx.measureText(badgeTxt).width + 10);
      const badgeX = cardX + cardW - 6 - badgeW;
      const badgeY = yMid - badgeH * 0.5;

      ctx.fillStyle = isSelected ? pal.accentSoft : pal.surface2;
      ctx.strokeStyle = isSelected ? pal.accentBorder : pal.borderHairline;
      ctx.lineWidth = 0.85;
      ctx.beginPath();
      ctx.roundRect(badgeX, badgeY, badgeW, badgeH, 4);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = isSelected ? pal.accentText : pal.textSecondary;
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.fillText(badgeTxt, badgeX + badgeW - 5, yMid + 0.5);
    }

    // ONE continuous full-height gold vertical crosshair spanning every ion simultaneously
    if (this.hoverVel !== null) {
      const hx = mapX(this.hoverVel);
      ctx.save();
      ctx.strokeStyle = pal.gold;
      ctx.globalAlpha = pal.isLight ? 0.16 : 0.2;
      ctx.lineWidth = 5;
      ctx.beginPath();
      ctx.moveTo(hx, stackTop);
      ctx.lineTo(hx, stackTop + stackH);
      ctx.stroke();

      ctx.globalAlpha = 0.96;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(hx, stackTop);
      ctx.lineTo(hx, stackTop + stackH);
      ctx.stroke();

      // Highlight trace intersections at hoverVel on every strip
      for (let idx = 0; idx < ordered.length; idx++) {
        const spec = ordered[idx];
        if (spec.velocity.length < 2) continue;
        const y0 = stackTop + idx * stripH;
        const vPad = Math.max(2, Math.min(4.5, stripH * 0.12));
        const pyTop = y0 + vPad;
        const pyH = Math.max(6, stripH - vPad * 2);
        const mapY = (f: number) => pyTop + (1 - Math.max(-0.08, Math.min(1.16, f)) / 1.16) * pyH;
        const pix = Math.max(
          0,
          Math.min(
            spec.velocity.length - 1,
            Math.round(((this.hoverVel + vWin) / (2 * vWin)) * (spec.velocity.length - 1)),
          ),
        );
        const trace =
          c.showVoigtFit && spec.voigtFit.length === spec.velocity.length
            ? spec.voigtFit
            : spec.intrinsic.length === spec.velocity.length
              ? spec.intrinsic
              : spec.noisy;
        const py = mapY(trace[pix] ?? 1);
        const isRowHovered = this.hoverIonIdx === idx;
        ctx.fillStyle = pal.gold;
        ctx.globalAlpha = isRowHovered ? 1 : 0.72;
        ctx.beginPath();
        ctx.arc(hx, py, isRowHovered ? 3.2 : 2, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }

    ctx.restore(); // end card clip

    // ONE continuous shared velocity x-axis along the bottom
    const axisY = cardY + cardH;
    ctx.strokeStyle = pal.borderStrong;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (const vt of vTicks) {
      const tx = Math.round(mapX(vt)) + 0.5;
      ctx.moveTo(tx, axisY);
      ctx.lineTo(tx, axisY + 4);
    }
    ctx.stroke();

    ctx.font = `500 11px ${UI_FONT}`;
    ctx.fillStyle = pal.textSecondary;
    ctx.textBaseline = 'alphabetic';
    const tickLabelY = axisY + 15;
    for (const vt of vTicks) {
      const tx = mapX(vt);
      const lbl = vt > 0 ? `+${vt}` : String(vt);
      ctx.textAlign = vt === -vWin ? 'left' : vt === vWin ? 'right' : 'center';
      ctx.fillText(lbl, tx, tickLabelY);
    }

    ctx.font = `600 11px ${UI_FONT}`;
    ctx.fillStyle = pal.textMuted;
    ctx.textAlign = 'center';
    ctx.fillText('Velocity (km/s)', plotX + plotW * 0.5, axisY + 30);

    // Live velocity pill on the shared x-axis when hovering
    if (this.hoverVel !== null) {
      const hx = mapX(this.hoverVel);
      const vTxt = `${this.hoverVel >= 0 ? '+' : ''}${Math.round(this.hoverVel)} km/s`;
      ctx.font = `600 10.5px ${UI_FONT}`;
      const pillW = ctx.measureText(vTxt).width + 12;
      const pillH = 17;
      const pillX = Math.max(plotX, Math.min(plotX + plotW - pillW, hx - pillW * 0.5));
      const pillY = axisY + 2;

      ctx.fillStyle = pal.isLight ? '#fcfaf2' : '#1b170e';
      ctx.strokeStyle = pal.gold;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(pillX, pillY, pillW, pillH, 4);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = pal.accentText;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(vTxt, pillX + pillW * 0.5, pillY + pillH * 0.5 + 0.5);
    }
  }

  private drawDetectability(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    visible: IonSpectrum[],
    pal: ThemePalette,
    st: StudioState,
  ): void {
    const c = st.spectraControls;
    const obsState = getObservatoryState();
    const showDomRail = w >= 420;
    const railW = showDomRail
      ? w >= 760
        ? 244
        : w >= 580
          ? 216
          : Math.max(176, Math.round(w * 0.36))
      : 0;
    const railGap = showDomRail ? 10 : 0;
    if (this.detectIonRailEl) {
      if (showDomRail) {
        this.detectIonRailEl.style.width = `${railW}px`;
      }
      this.detectIonRailEl.style.display = showDomRail ? '' : 'none';
    }

    const pad = { top: 38, right: showDomRail ? railW + railGap + 12 : 78, bottom: 52, left: 64 };
    const plotX = pad.left;
    const plotY = pad.top;
    const plotW = Math.max(120, w - pad.left - pad.right);
    const plotH = Math.max(110, h - pad.top - pad.bottom);

    const rMin = 200;
    const rMax = 200000;
    const snMin = 2;
    const snMax = 200;

    const logRMin = Math.log10(rMin);
    const logRMax = Math.log10(rMax);
    const logSnMin = Math.log10(snMin);
    const logSnMax = Math.log10(snMax);

    const mapX = (r: number) =>
      plotX + ((Math.log10(Math.max(rMin, Math.min(rMax, r))) - logRMin) / (logRMax - logRMin)) * plotW;
    const mapY = (sn: number) =>
      plotY + (1 - (Math.log10(Math.max(snMin, Math.min(snMax, sn))) - logSnMin) / (logSnMax - logSnMin)) * plotH;

    // Plot card background
    ctx.fillStyle = pal.cardBg;
    ctx.strokeStyle = pal.borderHairline;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(plotX, plotY, plotW, plotH, 8);
    ctx.fill();
    ctx.stroke();

    // Header title (humanist sans-serif, zero dots, clipped cleanly to plot width)
    const bounds = getPhysicalRayBounds(st.activeObject);
    const physB = st.ray.impactB * bounds.halfBox;
    const bHeader =
      this.activeHosted !== null
        ? `${this.activeHosted.sid} (b = ${this.formatHostedImpact(this.activeHosted.bKpc, st, true)})`
        : `b = ${formatPhysicalLength(physB, bounds.unit, true)}`;
    const titleSize = w >= 540 ? 13.5 : 12.5;
    ctx.font = `600 ${titleSize}px ${UI_FONT}`;
    ctx.fillStyle = pal.textPrimary;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    const fullTitle = `5σ Detectability — ${obsState.preset.shortName} (z = ${obsState.zObs.toFixed(2)})  |  ${st.activeObject.name}, ${bHeader}`;
    const midTitle = `5σ Detectability — ${obsState.preset.shortName} (z = ${obsState.zObs.toFixed(2)})  |  ${st.activeObject.name}`;
    const shortTitle = `5σ Detectability — ${obsState.preset.shortName} (z = ${obsState.zObs.toFixed(2)})`;
    const maxTitleW = Math.max(120, w - plotX - 16);
    const titleText =
      ctx.measureText(fullTitle).width <= maxTitleW
        ? fullTitle
        : ctx.measureText(midTitle).width <= maxTitleW
          ? midTitle
          : shortTitle;
    ctx.save();
    ctx.beginPath();
    ctx.rect(plotX, 0, maxTitleW, pad.top);
    ctx.clip();
    ctx.fillText(titleText, plotX, 24);
    ctx.restore();

    // Log grid lines (R and S/N)
    const rTicks = [300, 1000, 3000, 10000, 30000, 100000];
    const snTicks = [2, 5, 10, 20, 50, 100, 200];

    ctx.strokeStyle = pal.gridLine;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (const rt of rTicks) {
      const gx = Math.round(mapX(rt)) + 0.5;
      ctx.moveTo(gx, plotY);
      ctx.lineTo(gx, plotY + plotH);
    }
    for (const snt of snTicks) {
      const gy = Math.round(mapY(snt)) + 0.5;
      ctx.moveTo(plotX, gy);
      ctx.lineTo(plotX + plotW, gy);
    }
    ctx.stroke();

    // Subtle band regime separators on X-axis (X-ray < 6k, UV/Optical >= 6k)
    const xSplit = mapX(6000);
    ctx.save();
    ctx.strokeStyle = pal.borderHairline;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(xSplit, plotY);
    ctx.lineTo(xSplit, plotY + plotH);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.font = `600 11.5px ${UI_FONT}`;
    ctx.fillStyle = pal.textMuted;
    const leftSpace = xSplit - plotX - 16;
    const rightSpace = plotX + plotW - xSplit - 16;
    const leftRegime =
      ctx.measureText('X-ray Microcalorimeters').width <= leftSpace
        ? 'X-ray Microcalorimeters'
        : 'X-ray';
    const rightRegime =
      ctx.measureText('UV / Optical Spectrographs').width <= rightSpace
        ? 'UV / Optical Spectrographs'
        : 'UV / Optical';
    ctx.textAlign = 'right';
    ctx.fillText(leftRegime, xSplit - 9, plotY + plotH - 10);
    ctx.textAlign = 'left';
    ctx.fillText(rightRegime, xSplit + 9, plotY + plotH - 10);
    ctx.restore();

    // Select ions to trace on S/N vs. R diagram
    const flagshipIds = new Set([
      'HI_1216',
      'CIV_1548',
      'OVI_1032',
      'NeVIII_770',
      'OVII_21.6',
      'OVIII_18.97',
      'FeXVII_15.01',
    ]);
    let curveSpecs =
      c.bandFilter === 'ALL'
        ? visible.filter((s) => flagshipIds.has(s.ionId) || s.ionId === this.selectedIonId)
        : visible;
    if (curveSpecs.length === 0) curveSpecs = visible.slice(0, 6);

    const bandCounters: Record<SpectralBand, number> = { UV: 0, EUV: 0, 'X-ray': 0 };
    const curveEntries = curveSpecs.map((spec) => {
      const metrics = computeIonMetrics(spec, st);
      const palList = pal.curvePalette[spec.band];
      const color = palList[bandCounters[spec.band] % palList.length];
      bandCounters[spec.band]++;
      const isFocused = this.selectedIonId === spec.ionId;
      const lamObsA = observedWavelengthA(spec.wavelengthA, obsState.zObs);
      const inBand = isInObservatoryBand(lamObsA, obsState.preset);
      return { spec, metrics, color, isFocused, inBand };
    });

    // Determine primary focused curve for detectable-region shading
    const focusedEntry =
      curveEntries.find((e) => e.isFocused) ??
      curveEntries.find((e) => e.inBand) ??
      curveEntries.find((e) => e.spec.ionId === 'OVI_1032') ??
      curveEntries[0];

    ctx.save();
    ctx.beginPath();
    ctx.roundRect(plotX + 1, plotY + 1, plotW - 2, plotH - 2, 7);
    ctx.clip();

    const nSamples = 110;
    const sampleRs: number[] = [];
    for (let i = 0; i <= nSamples; i++) {
      sampleRs.push(Math.pow(10, logRMin + (i / nSamples) * (logRMax - logRMin)));
    }

    // Translucent "Detectable >= 5 sigma" fill above focused curve
    if (focusedEntry) {
      ctx.beginPath();
      let started = false;
      for (const rVal of sampleRs) {
        const px = mapX(rVal);
        const py = mapY(focusedEntry.metrics.snrMin5(rVal));
        if (!started) {
          ctx.moveTo(px, py);
          started = true;
        } else {
          ctx.lineTo(px, py);
        }
      }
      ctx.lineTo(plotX + plotW, plotY);
      ctx.lineTo(plotX, plotY);
      ctx.closePath();
      ctx.fillStyle = pal.isLight ? 'rgba(3, 105, 161, 0.055)' : 'rgba(56, 189, 248, 0.065)';
      ctx.fill();

      // Subtle 3-sigma companion dashed curve for focused ion
      ctx.strokeStyle = focusedEntry.color;
      ctx.globalAlpha = pal.isLight ? 0.50 : 0.45;
      ctx.lineWidth = 1.1;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      for (let i = 0; i < sampleRs.length; i++) {
        const px = mapX(sampleRs[i]);
        const py = mapY(focusedEntry.metrics.snrMin3(sampleRs[i]));
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.globalAlpha = 1;
    }

    // Draw all 5-sigma curves (solid for IN BAND under active observatory + z_obs, dashed/muted for OUT OF BAND)
    const curveLabels: Array<{ text: string; color: string; y: number; bold: boolean }> = [];
    for (const entry of curveEntries) {
      const { spec, metrics, color, isFocused, inBand } = entry;
      const dimmed = (this.selectedIonId !== null && !isFocused) || (!isFocused && !inBand);
      ctx.strokeStyle = color;
      ctx.lineWidth = isFocused ? 2.4 : inBand ? 1.65 : 1.2;
      ctx.globalAlpha = isFocused ? 1 : dimmed ? 0.34 : 0.95;
      ctx.setLineDash(inBand || isFocused ? [] : [5, 4]);
      ctx.beginPath();
      let labelY = plotY + plotH * 0.5;
      for (let i = 0; i < sampleRs.length; i++) {
        const rVal = sampleRs[i];
        const snVal = metrics.snrMin5(rVal);
        const px = mapX(rVal);
        const py = mapY(snVal);
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
        if (i === sampleRs.length - 1) labelY = py;
      }
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.globalAlpha = 1;

      curveLabels.push({
        text: spec.label.split(' ')[0],
        color,
        y: Math.max(plotY + 12, Math.min(plotY + plotH - 22, labelY)),
        bold: isFocused || inBand,
      });
    }

    // Pre-compute current studio spectrograph operating point so facility labels never cover the gold crosshair dot
    const rCurrent =
      c.bandFilter === 'EUV'
        ? c.rEUV
        : c.bandFilter === 'X-ray'
          ? c.rXray
          : obsState.preset.studioBand === 'X-ray' && c.bandFilter === 'ALL'
            ? c.rXray
            : c.rUV;
    const ux = mapX(rCurrent);
    const uy = mapY(c.snr);

    // Draw all 7 observatory markers with de-overlapped humanist pill labels
    const placedPills: Array<{ x0: number; y0: number; x1: number; y1: number }> = [];
    const pillOverlaps = (x0: number, y0: number, x1: number, y1: number) =>
      placedPills.some((r) => x0 < r.x1 + 4 && x1 > r.x0 - 4 && y0 < r.y1 + 3 && y1 > r.y0 - 3);
    const overlapsOperatingDot = (x0: number, y0: number, x1: number, y1: number) =>
      x0 < ux + 12 && x1 > ux - 12 && y0 < uy + 12 && y1 > uy - 12;

    const facFontSize = plotW >= 340 ? 12 : 11.5;
    for (const fac of FACILITIES) {
      const fx = mapX(fac.r);
      const fy = mapY(fac.snr);
      const bandActive = c.bandFilter === 'ALL' || c.bandFilter === fac.band;
      const facCol = fac.band === 'X-ray' ? pal.bandXray : pal.bandUV;
      const alpha = bandActive ? 1 : 0.35;

      ctx.save();
      ctx.globalAlpha = alpha;

      // Subtle capability box halo
      ctx.fillStyle = pal.isLight ? 'rgba(24,24,27,0.04)' : 'rgba(255,255,255,0.04)';
      ctx.beginPath();
      ctx.arc(fx, fy, 11, 0, Math.PI * 2);
      ctx.fill();

      // Marker shape
      ctx.fillStyle = facCol;
      ctx.strokeStyle = pal.cardBg;
      ctx.lineWidth = 1.6;
      const s = 4.8;
      ctx.beginPath();
      if (fac.shape === 'circle') {
        ctx.arc(fx, fy, s, 0, Math.PI * 2);
      } else if (fac.shape === 'diamond') {
        ctx.moveTo(fx, fy - s - 1);
        ctx.lineTo(fx + s + 1, fy);
        ctx.lineTo(fx, fy + s + 1);
        ctx.lineTo(fx - s - 1, fy);
        ctx.closePath();
      } else if (fac.shape === 'square') {
        ctx.rect(fx - s + 0.5, fy - s + 0.5, (s - 0.5) * 2, (s - 0.5) * 2);
      } else {
        ctx.moveTo(fx, fy - s - 1);
        ctx.lineTo(fx + s + 0.8, fy + s);
        ctx.lineTo(fx - s - 0.8, fy + s);
        ctx.closePath();
      }
      ctx.fill();
      ctx.stroke();

      // High-contrast pill label for facility name with collision avoidance (pills + operating crosshair dot)
      ctx.font = `600 ${facFontSize}px ${UI_FONT}`;
      const tw = ctx.measureText(fac.label).width;
      const pillW = tw + 12;
      const pillH = 20;
      const clampLx = (cx: number) =>
        Math.max(plotX + pillW / 2 + 6, Math.min(plotX + plotW - pillW / 2 - 6, cx));
      const clampLy = (cy: number) =>
        Math.max(plotY + pillH / 2 + 6, Math.min(plotY + plotH - pillH / 2 - 26, cy));
      const baseDx = fac.labelDx ?? 0;
      const baseDy = fac.labelDy ?? -18;
      const candidateOffsets: Array<[number, number]> = [
        [baseDx, baseDy],
        [baseDx - 16, baseDy + (baseDy >= 0 ? 4 : -4)],
        [baseDx, -baseDy],
        [baseDx, baseDy + 24],
        [baseDx, baseDy - 24],
        [baseDx - 24, baseDy + 20],
        [baseDx + 24, baseDy + 20],
        [baseDx, -baseDy - 23],
        [baseDx, -baseDy + 23],
      ];
      let lx = clampLx(fx + baseDx);
      let ly = clampLy(fy + baseDy);
      for (const [dx, dy] of candidateOffsets) {
        const tryX = clampLx(fx + dx);
        const tryY = clampLy(fy + dy);
        const bx0 = tryX - pillW / 2;
        const by0 = tryY - pillH / 2;
        const bx1 = tryX + pillW / 2;
        const by1 = tryY + pillH / 2;
        if (!pillOverlaps(bx0, by0, bx1, by1) && !overlapsOperatingDot(bx0, by0, bx1, by1)) {
          lx = tryX;
          ly = tryY;
          break;
        }
      }
      placedPills.push({ x0: lx - pillW / 2, y0: ly - pillH / 2, x1: lx + pillW / 2, y1: ly + pillH / 2 });

      ctx.fillStyle = pal.isLight ? 'rgba(255, 255, 255, 0.94)' : 'rgba(19, 19, 21, 0.90)';
      ctx.strokeStyle = bandActive ? facCol : pal.borderHairline;
      ctx.lineWidth = 0.9;
      ctx.beginPath();
      ctx.roundRect(lx - pillW / 2, ly - pillH / 2, pillW, pillH, 5);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = pal.textPrimary;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(fac.label, lx, ly + 0.5);
      ctx.restore();
    }

    // Current studio spectrograph operating point (live gold crosshair)
    ctx.save();
    ctx.strokeStyle = pal.gold;
    ctx.lineWidth = 1.2;
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(ux, plotY);
    ctx.lineTo(ux, plotY + plotH);
    ctx.moveTo(plotX, uy);
    ctx.lineTo(plotX + plotW, uy);
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.fillStyle = pal.gold;
    ctx.strokeStyle = pal.cardBg;
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.arc(ux, uy, 5.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    ctx.font = `600 12px ${UI_FONT}`;
    const curTxt = `${obsState.preset.shortName} (${formatCompactR(rCurrent)}, S/N ${c.snr})`;
    const curW = ctx.measureText(curTxt).width + 14;
    const curH = 22;
    const clampCurX = (x: number) => Math.max(plotX + 6, Math.min(plotX + plotW - curW - 6, x));
    const clampCurY = (y: number) => Math.max(plotY + 8, Math.min(plotY + plotH - curH - 28, y));
    const rightX = ux + 10 + curW <= plotX + plotW - 6 ? ux + 10 : clampCurX(ux - curW - 10);
    const leftX = clampCurX(ux - curW - 10);
    const curCandidates: Array<[number, number]> = [
      [rightX, clampCurY(uy - curH / 2)],
      [leftX, clampCurY(uy - curH / 2)],
      [leftX, clampCurY(uy - curH - 12)],
      [leftX, clampCurY(uy + 12)],
      [rightX, clampCurY(uy - curH - 12)],
      [rightX, clampCurY(uy + 12)],
      [clampCurX(ux - curW / 2), clampCurY(uy - curH - 26)],
      [clampCurX(ux - curW / 2), clampCurY(uy + 26)],
      [plotX + 8, plotY + 8],
    ];
    let curX = curCandidates[0][0];
    let curY = curCandidates[0][1];
    for (const [tryX, tryY] of curCandidates) {
      if (!pillOverlaps(tryX, tryY, tryX + curW, tryY + curH)) {
        curX = tryX;
        curY = tryY;
        break;
      }
    }
    ctx.fillStyle = pal.isLight ? 'rgba(252,250,242,0.96)' : 'rgba(20,18,13,0.93)';
    ctx.strokeStyle = pal.gold;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(curX, curY, curW, curH, 5);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = pal.accentText;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(curTxt, curX + 7, curY + curH / 2 + 0.5);
    ctx.restore();

    // Hover crosshair inside S/N vs. R plot
    if (this.hoverDetectPt) {
      ctx.save();
      ctx.strokeStyle = pal.borderStrong;
      ctx.lineWidth = 1;
      ctx.setLineDash([2, 2]);
      ctx.beginPath();
      ctx.moveTo(this.hoverDetectPt.x, plotY);
      ctx.lineTo(this.hoverDetectPt.x, plotY + plotH);
      ctx.moveTo(plotX, this.hoverDetectPt.y);
      ctx.lineTo(plotX + plotW, this.hoverDetectPt.y);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();
    }

    ctx.restore(); // end plot clip

    // De-overlapped curve end-tags on right margin when DOM rail is hidden
    if (!showDomRail) {
      curveLabels.sort((a, b) => a.y - b.y);
      const minGap = 16;
      for (let i = 1; i < curveLabels.length; i++) {
        if (curveLabels[i].y - curveLabels[i - 1].y < minGap) {
          curveLabels[i].y = curveLabels[i - 1].y + minGap;
        }
      }
      const maxBottom = plotY + plotH - 8;
      for (let i = curveLabels.length - 1; i >= 0; i--) {
        const limit = i === curveLabels.length - 1 ? maxBottom : curveLabels[i + 1].y - minGap;
        if (curveLabels[i].y > limit) curveLabels[i].y = limit;
      }
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'left';
      for (const lbl of curveLabels) {
        if (lbl.y < plotY + 6 || lbl.y > plotY + plotH) continue;
        ctx.font = `${lbl.bold ? '700' : '600'} 12px ${UI_FONT}`;
        ctx.fillStyle = lbl.color;
        ctx.fillText(lbl.text, plotX + plotW + 7, lbl.y);
      }
    }

    // X-axis ticks & title (humanist sans-serif, enlarged)
    ctx.textBaseline = 'alphabetic';
    ctx.font = `500 12px ${UI_FONT}`;
    ctx.fillStyle = pal.textSecondary;
    ctx.textAlign = 'center';
    for (const rt of rTicks) {
      ctx.fillText(formatCompactR(rt), mapX(rt), plotY + plotH + 18);
    }
    ctx.font = `600 12.5px ${UI_FONT}`;
    ctx.fillStyle = pal.textPrimary;
    ctx.fillText('Resolving Power  R = λ / Δλ', plotX + plotW / 2, plotY + plotH + 39);

    // Y-axis ticks & title (humanist sans-serif, enlarged)
    ctx.font = `500 12px ${UI_FONT}`;
    ctx.fillStyle = pal.textSecondary;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (const snt of snTicks) {
      ctx.fillText(String(snt), plotX - 9, mapY(snt));
    }
    ctx.save();
    ctx.translate(18, plotY + plotH / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.font = `600 12.5px ${UI_FONT}`;
    ctx.fillStyle = pal.textPrimary;
    ctx.textAlign = 'center';
    ctx.fillText('Min S/N per res. elem. (5σ)', 0, 0);
    ctx.restore();

    const railX = plotX + plotW + railGap;
    this.lastDetectLayout = {
      plotX,
      plotY,
      plotW,
      plotH,
      rMin,
      rMax,
      snMin,
      snMax,
      railX,
      railW,
      showRail: false,
      railRows: [],
    };
  }

  destroy(): void {
    this.unsubComparison();
    this.unsubObservatory();
    this.abortCtrl?.abort();
    this.cancelHoverHighlight();
    if (this.prefetchTimer !== null) {
      window.clearTimeout(this.prefetchTimer);
      this.prefetchTimer = null;
    }
    window.removeEventListener('message', this.onWindowMessageBound);
    window.removeEventListener('cgs:select-sightline', this.onSelectSightlineBound);
    window.removeEventListener('cgs:step-sightline', this.onStepSightlineBound);
    window.removeEventListener('cgs:zoom-step-ion', this.onZoomStepIonBound);
    window.removeEventListener('click', this.onWindowClickBound);
    window.removeEventListener('keydown', this.onWindowKeyDownBound);
    this.analysisView.destroy();
  }
}
