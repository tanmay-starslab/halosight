import {
  API_BASE,
  computeAzimuthalProfileLocal,
  fetchAzimuthalProfile,
  fetchColumnStats,
  foldAzimuthDeg,
  formatPhysicalLength,
  getPhysicalRayBounds,
  resolveHostedBaseUrl,
  runObsCrossmatch,
  toServerAssetUrl,
  unitToKpcFactor,
  type AzimuthalBin,
  type AzimuthalProfileResult,
  type ColumnStatsResponse,
  type HostedCatalog,
  type HostedSightlineEntry,
  type HostedSightlineMeta,
  type ObsCrossmatchResult,
  type ObsPoint,
  type ObsSurvey,
} from '../api/client';
import { IONS_16 } from '../data/catalog';
import { coveringCurveKpc } from '../lib/columnStats';
import { bindRovingTablist, syncRovingTablistState } from '../lib/rovingTablist';
import { lut } from '../engine/colormaps';
import {
  createCachedThemePalette,
  createRafScheduler,
  type RafScheduler,
} from '../utils/canvasPerf';
import {
  clearPinnedRef,
  cloneIonSpectra,
  formatShortCompareLabel,
  getBlinkSide,
  getCompareMode,
  getPinnedRef,
  patchPinnedRef,
  setCompareMode,
  setPinnedRef,
  subscribeCompareMode,
  subscribePinnedRef,
  toggleBlinkSide,
  type BlinkFrameSide,
  type ComparisonViewMode,
  type PinnedComparisonRef,
} from '../state/comparison';
import { store } from '../state/store';
import {
  evaluateSubsetsOnPoints,
  selectionStore,
  type EvaluateContext,
  type LosParcelPayload,
} from '../state/selection';
import { BrushOverlay, SubsetPillTray } from './BrushOverlay';
import { safeFixed } from '../utils/safeFormat';
import type {
  AnalysisIonKey,
  CosmicObject,
  IonSpectrum,
  PhaseColorMode,
  PhaseParcelPoint,
  RadialSightlinePoint,
  ScaleId,
  StudioState,
} from '../types';
import { uisfx } from '../utils/uisfx';
import { drawMathText, formatMathHtml, measureMathText } from '../utils/mathFormat';
import { iconSvg } from './IconSprite';
import {
  ObsOverlayPicker,
  drawObsEnvelopeBand,
  drawObsPoints,
  formatObsPointTooltip,
  getObsDrawPalette,
  renderScorecardIntoElement,
  type ObsScreenHit,
} from './ObsOverlayPicker';
import { MapPanel } from './MapPanel';
import { RadialProfilesPanel } from './RadialProfilesPanel';

export interface AnalysisIonOption {
  key: AnalysisIonKey;
  label: string;
  ionId: string;
  logTpeak: number;
  atomicMass: number;
}

export const ANALYSIS_IONS: AnalysisIonOption[] = [
  { key: 'HI', label: 'HI 1216', ionId: 'HI_1216', logTpeak: 4.1, atomicMass: 1.008 },
  { key: 'MgII', label: 'MgII 2796', ionId: 'MgII_2796', logTpeak: 4.2, atomicMass: 24.305 },
  { key: 'SiII', label: 'SiII 1260', ionId: 'SiII_1260', logTpeak: 4.25, atomicMass: 28.085 },
  { key: 'SiIII', label: 'SiIII 1206', ionId: 'SiIII_1206', logTpeak: 4.55, atomicMass: 28.085 },
  { key: 'CIV', label: 'CIV 1548', ionId: 'CIV_1548', logTpeak: 5.05, atomicMass: 12.011 },
  { key: 'OVI', label: 'OVI 1032', ionId: 'OVI_1032', logTpeak: 5.45, atomicMass: 15.999 },
  { key: 'NeVIII', label: 'NeVIII 770', ionId: 'NeVIII_770', logTpeak: 5.8, atomicMass: 20.18 },
  { key: 'OVII', label: 'OVII 21.6', ionId: 'OVII_21.6', logTpeak: 6.3, atomicMass: 15.999 },
  { key: 'OVIII', label: 'OVIII 18.97', ionId: 'OVIII_18.97', logTpeak: 6.5, atomicMass: 15.999 },
  { key: 'FeXVII', label: 'FeXVII 15.01', ionId: 'FeXVII_15.01', logTpeak: 6.75, atomicMass: 55.845 },
];

const ION_OPTION_MAP = new Map<AnalysisIonKey, AnalysisIonOption>(
  ANALYSIS_IONS.map((opt) => [opt.key, opt]),
);

const ION_LOOKUP_NORMALIZED = new Map<string, AnalysisIonKey>();
for (const opt of ANALYSIS_IONS) {
  ION_LOOKUP_NORMALIZED.set(opt.key.toLowerCase(), opt.key);
  ION_LOOKUP_NORMALIZED.set(opt.ionId.toLowerCase(), opt.key);
  ION_LOOKUP_NORMALIZED.set(opt.label.toLowerCase(), opt.key);
  ION_LOOKUP_NORMALIZED.set(opt.label.replace(/\s+/g, '').toLowerCase(), opt.key);
}
ION_LOOKUP_NORMALIZED.set('lya', 'HI');
ION_LOOKUP_NORMALIZED.set('lyalpha', 'HI');
ION_LOOKUP_NORMALIZED.set('lyα', 'HI');

function normalizeAnalysisIonKey(ionName: string): AnalysisIonKey | null {
  const raw = String(ionName ?? '').trim();
  if (!raw) return null;

  const exact = ION_LOOKUP_NORMALIZED.get(raw.toLowerCase());
  if (exact) return exact;

  // Strip wavelength suffixes & separators (e.g. 'CIV 1548', 'C IV 1548 Å', 'Fe XVII 15.01', 'OVI_1032')
  const withoutWave = raw
    .replace(/[_/\-\s]+\d+(?:\.\d+)?(?:\s*[ÅAa])?$/, '')
    .replace(/\s+/g, '')
    .toLowerCase();
  const byStem = ION_LOOKUP_NORMALIZED.get(withoutWave);
  if (byStem) return byStem;

  // Try first whitespace/underscore token (e.g. 'CIV 1548' -> 'CIV')
  const firstToken = raw.split(/[\s_]+/)[0]?.toLowerCase() ?? '';
  return ION_LOOKUP_NORMALIZED.get(firstToken) ?? null;
}

const ION_META_BY_ID = new Map(IONS_16.map((ion) => [ion.id, ion]));

const UI_SANS = '"SF Pro Text", -apple-system, BlinkMacSystemFont, "Segoe UI Variable", "Segoe UI", "Helvetica Neue", "Liberation Sans", "Noto Sans", system-ui, sans-serif';
const UI_MONO = 'ui-monospace, "SF Mono", Menlo, monospace';
const ANALYSIS_STYLES_ID = 'cgs-analysis-wave10-styles';

function ensureAnalysisStyles(): void {
  if (typeof document === 'undefined' || document.getElementById(ANALYSIS_STYLES_ID)) return;
  const style = document.createElement('style');
  style.id = ANALYSIS_STYLES_ID;
  style.textContent = `
    .analysis-root .analysis-toolbar {
      display: flex;
      flex-direction: column;
      align-items: stretch;
      gap: 4px;
      padding: 4px 10px;
      font-family: ${UI_SANS};
      font-size: 12.5px;
    }
    .analysis-root .analysis-toolbar-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      flex-wrap: nowrap;
      gap: 4px 6px;
      min-width: 0;
    }
    .analysis-root .analysis-toolbar-row.is-secondary {
      padding-top: 4px;
      border-top: 1px solid var(--border-hairline);
    }
    .analysis-root .analysis-toolbar-group {
      display: inline-flex;
      align-items: center;
      flex-wrap: nowrap;
      gap: 5px;
      min-width: 0;
    }
    .analysis-root .analysis-toolbar .segmented {
      height: 25px;
      padding: 2px;
      border-radius: 7px;
      flex-shrink: 0;
    }
    .analysis-root .analysis-toolbar .segmented-btn {
      height: 19px;
      padding: 0 6.5px;
      font-size: 11.5px;
      font-weight: 500;
      border-radius: 5px;
      white-space: nowrap;
    }
    .analysis-root .analysis-field {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      color: var(--text-secondary);
      font-size: 11.5px;
      font-weight: 500;
      white-space: nowrap;
      flex-shrink: 0;
    }
    .analysis-root .analysis-select {
      height: 24px;
      max-width: 102px;
      padding: 0 5px;
      font-size: 11.5px;
      border-radius: 6px;
    }
    .analysis-root .analysis-cloudy-model {
      max-width: 122px;
      padding: 0 20px 0 6px;
      flex-shrink: 0;
    }
    .analysis-root .analysis-chip {
      height: 24px;
      padding: 0 7px;
      font-size: 11.5px;
      border-radius: 7px;
      gap: 4px;
      flex-shrink: 0;
    }
    .analysis-root .analysis-toolbar-meta {
      font-size: 12px;
      color: var(--text-secondary);
      white-space: nowrap;
      flex-shrink: 0;
    }
    .analysis-root .analysis-los-badge {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      height: 24px;
      padding: 0 8px;
      border-radius: 6px;
      font-size: 11.5px;
      font-weight: 600;
      letter-spacing: 0.01em;
      white-space: nowrap;
      flex-shrink: 0;
      border: 1px solid var(--border-strong);
      background: var(--bg-surface-2);
      color: var(--text-primary);
    }
    .analysis-root .analysis-los-badge.is-salsa {
      border-color: var(--accent-border);
      background: var(--accent-soft);
      color: var(--accent-text);
    }
    .analysis-root [data-slot="los-controls"] {
      min-width: 0;
      flex: 1 1 auto;
      overflow: hidden;
    }
    .analysis-root [data-slot="los-ray-meta"] {
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      flex-shrink: 1;
    }
    .analysis-root [data-slot="ray-count"] {
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      flex-shrink: 1;
    }
    .analysis-root .analysis-tooltip {
      font-family: ${UI_MONO};
      font-size: 11.5px;
      max-width: 320px;
      white-space: pre-line;
    }
    @container (max-width: 660px) {
      .analysis-root .analysis-toolbar {
        padding: 4px 6px;
        gap: 4px;
      }
      .analysis-root .analysis-toolbar-row {
        gap: 3px 4px;
        overflow: hidden;
      }
      .analysis-root .analysis-toolbar-group {
        gap: 3px;
      }
      .analysis-root .analysis-toolbar .segmented {
        height: 22px;
      }
      .analysis-root .analysis-toolbar .segmented-btn {
        height: 16px;
        padding: 0 3.5px;
        font-size: 9.5px;
      }
      .analysis-root .analysis-field {
        gap: 2.5px;
        font-size: 10px;
      }
      .analysis-root .analysis-select {
        height: 22px;
        max-width: 68px;
        padding: 0 3px;
        font-size: 10px;
      }
      .analysis-root .analysis-cloudy-model {
        max-width: 74px;
        padding: 0 12px 0 3.5px;
        font-size: 9.5px;
      }
      .analysis-root .analysis-chip {
        height: 22px;
        padding: 0 4.5px;
        font-size: 9.5px;
        gap: 2.5px;
      }
      .analysis-root button.obs-picker-btn {
        height: 22px;
        padding: 0 5px;
        font-size: 10px;
        box-sizing: border-box;
      }
      .analysis-root [data-slot="fc-thresh-slider"] {
        width: 46px !important;
      }
      .analysis-root [data-slot="fc-thresh-val"] {
        min-width: 24px !important;
        font-size: 10.5px;
      }
      .analysis-root [data-slot="ray-count"] {
        font-size: 10.5px;
      }
    }
    @media (max-width: 1180px) {
      .analysis-root .analysis-toolbar {
        padding: 4px 8px;
        gap: 4px;
      }
      .analysis-root .analysis-toolbar-row {
        gap: 4px 5px;
      }
      .analysis-root .analysis-toolbar .segmented-btn,
      .analysis-root .analysis-chip,
      .analysis-root .analysis-select {
        font-size: 11px;
        padding: 0 5.5px;
      }
    }
    @container (max-width: 580px) {
      .analysis-root [data-slot="ray-count"] {
        display: none;
      }
    }
    @container (max-width: 500px) {
      .analysis-root .analysis-toolbar {
        padding: 4px 5px;
      }
      .analysis-root .analysis-toolbar-row {
        gap: 2px 3px;
      }
      .analysis-root .analysis-toolbar-group {
        gap: 2.5px;
      }
      .analysis-root .analysis-toolbar .segmented-btn {
        padding: 0 3px;
        font-size: 9.5px;
        letter-spacing: -0.02em;
      }
      .analysis-root .analysis-chip {
        padding: 0 3.5px;
        font-size: 9.5px;
        gap: 2px;
      }
      .analysis-root button.obs-picker-btn {
        padding: 0 4px;
        font-size: 9.5px;
      }
      .analysis-root .analysis-cloudy-model {
        max-width: 68px;
        font-size: 9.5px;
      }
      .analysis-root [data-compare-pin] span {
        display: none;
      }
    }
    @container (max-width: 440px) {
      .analysis-root .analysis-toolbar .segmented-btn {
        padding: 0 2px;
        font-size: 8.5px;
        letter-spacing: -0.03em;
      }
      .analysis-root .analysis-select {
        max-width: 52px;
        font-size: 9px;
        padding: 0 2px;
      }
      .analysis-root .analysis-chip,
      .analysis-root button.obs-picker-btn {
        padding: 0 3px;
        font-size: 8.5px;
        gap: 2px;
      }
      .analysis-root .analysis-cloudy-model {
        display: none !important;
      }
      .analysis-root [data-action="export-png"] span {
        display: none;
      }
    }
  `;
  document.head.appendChild(style);
}

export type AnalysisSubMode = 'radial-phase' | 'fc-ion' | 'los' | 'azimuthal' | 'profiles' | 'map';
type AnalysisPhaseColorMode = PhaseColorMode | 'fion';

export interface LosProfileSample {
  s_kpc: number;
  log_nh: number;
  log_t: number;
  log_z: number;
  v_los_kms: number;
  dl_kpc?: number;
  ionTag?: string;
  isCloudPeak?: boolean;
}

export interface LosVelocityHighlightDetail {
  active: boolean;
  clear?: boolean;
  v_kms?: number;
  s_kpc?: number;
  t?: number;
  ion?: string | null;
  log_nh?: number;
  log_t?: number;
  log_z?: number;
}

/** Physically sensible default log10(N_thresh / cm^-2) detection thresholds per ion. */
const DEFAULT_FC_THRESH: Record<AnalysisIonKey, number> = {
  HI: 14.5,
  MgII: 12.5,
  SiII: 12.8,
  SiIII: 13.0,
  CIV: 13.5,
  OVI: 13.5,
  NeVIII: 13.5,
  OVII: 15.0,
  OVIII: 14.8,
  FeXVII: 14.5,
};

const FC_THRESH_BASE_RANGE: Record<AnalysisIonKey, [number, number]> = {
  HI: [12.0, 20.5],
  MgII: [11.0, 16.5],
  SiII: [11.0, 16.5],
  SiIII: [11.0, 16.5],
  CIV: [11.0, 16.5],
  OVI: [11.0, 16.5],
  NeVIII: [11.0, 16.5],
  OVII: [12.0, 17.5],
  OVIII: [12.0, 17.5],
  FeXVII: [11.5, 17.0],
};

export interface AnalysisViewUpdate {
  state: StudioState;
  spectra: IonSpectrum[];
  activeHosted: HostedSightlineMeta | null;
  lastSource: 'rust-local' | 'hf-cloud' | 'synthetic';
  lastProvenance: string;
  losProfile?: Array<{
    s_kpc: number;
    log_nh: number;
    log_t: number;
    log_z: number;
    v_los_kms: number;
  }> | null;
}

export interface AnalysisViewCallbacks {
  onSelectSightline: (point: RadialSightlinePoint) => void;
  onHighlightVelocity?: (detail: LosVelocityHighlightDetail) => void;
  onCloudyModelChange?: (model: CloudyModelId) => void;
}

interface AnalysisPalette {
  isLight: boolean;
  canvasBg: string;
  cardBg: string;
  surface2: string;
  borderHairline: string;
  borderStrong: string;
  gridLine: string;
  textPrimary: string;
  textSecondary: string;
  textMuted: string;
  gold: string;
  goldBright: string;
  goldGlow: string;
  accentText: string;
  accentBorder: string;
  accentSoft: string;
  dotFill: string;
  dotStroke: string;
  dotHover: string;
  medianStroke: string;
  bandFill: string;
  bandStroke: string;
  contourStroke: string;
  contourFill: string;
  contourLabel: string;
  isobarStroke: string;
  phaseCold: string;
  phaseWarm: string;
  phaseHot: string;
  r200Stroke: string;
  compareLine: string;
  compareBandFill: string;
  compareBandStroke: string;
  compareText: string;
  activeCompareLine: string;
  activeCompareBandFill: string;
  activeCompareBandStroke: string;
  activeCompareText: string;
  losNhLine: string;
  losNhFill: string;
  losNhText: string;
  losTLine: string;
  losTText: string;
  losCoolBandFill: string;
  losCoolBandStroke: string;
  losCoolBandText: string;
  losWarmBandFill: string;
  losWarmBandStroke: string;
  losWarmBandText: string;
  losRefLine: string;
  losRefText: string;
  losCrosshair: string;
}

interface PlotRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface RadialPlotCache {
  rect: PlotRect;
  bMin: number;
  bMax: number;
  yMin: number;
  yMax: number;
  unit: CosmicObject['unit'];
  screenPts: Array<{ pt: RadialSightlinePoint; sx: number; sy: number }>;
}

interface PhasePlotCache {
  rect: PlotRect;
  xMin: number;
  xMax: number;
  yMin: number;
  yMax: number;
  screenPts: Array<{ parcel: PhaseParcelPoint; sx: number; sy: number }>;
}

interface CoveringFractionBin {
  binIndex: number;
  bLo: number;
  bHi: number;
  bMid: number;
  bMedian: number;
  k: number;
  n: number;
  fc: number;
  lo: number;
  hi: number;
}

interface CoveringFractionPlotCache {
  rect: PlotRect;
  bMin: number;
  bMax: number;
  unit: CosmicObject['unit'];
  bins: Array<{
    bin: CoveringFractionBin;
    sxLo: number;
    sxHi: number;
    sxMid: number;
    syFc: number;
    syLo: number;
    syHi: number;
  }>;
  overallK: number;
  overallN: number;
  overallFc: number;
  overallLo: number;
  overallHi: number;
}

interface IonIonPoint {
  pt: RadialSightlinePoint;
  logNX: number;
  logNY: number;
  logRatio: number;
  isEstimatedX: boolean;
  isEstimatedY: boolean;
}

interface IonIonPlotCache {
  rect: PlotRect;
  xMin: number;
  xMax: number;
  yMin: number;
  yMax: number;
  bMin: number;
  bMax: number;
  unit: CosmicObject['unit'];
  screenPts: Array<{ item: IonIonPoint; sx: number; sy: number }>;
}

interface AzimuthalPolarPlotCache {
  card: PlotRect;
  cx: number;
  cy: number;
  radiusPx: number;
  bMax: number;
  unit: CosmicObject['unit'];
  screenPts: Array<{
    pt: RadialSightlinePoint;
    sx: number;
    sy: number;
    phiDeg: number;
  }>;
}

interface AzimuthalProfilePlotCache {
  card: PlotRect;
  topRect: PlotRect;
  botRect: PlotRect;
  result: AzimuthalProfileResult;
  bins: Array<{
    bin: AzimuthalBin;
    sxLo: number;
    sxHi: number;
    sxMid: number;
    syMed: number | null;
    syFc: number;
  }>;
}

interface LosStatePlotCache {
  rect: PlotRect;
  sMin: number;
  sMax: number;
  nhMin: number;
  nhMax: number;
  tMin: number;
  tMax: number;
  screenPts: Array<{ sample: LosProfileSample; sx: number; syNh: number; syT: number }>;
}

interface LosKinPlotCache {
  rect: PlotRect;
  sMin: number;
  sMax: number;
  vMin: number;
  vMax: number;
  screenPts: Array<{ sample: LosProfileSample; sx: number; syV: number }>;
}

interface RawRayCellSample {
  s_kpc?: number;
  dl_kpc?: number;
  v_los_kms?: number;
  nh_cm3?: number;
  temp_k?: number;
  z_zsun?: number;
  log_nh?: number;
  log_t?: number;
  log_z?: number;
}

export type CloudyModelId = 'c17-fg11' | 'c23-fg20';

interface CloudyModelSpec {
  id: CloudyModelId;
  selectLabel: string;
  badgeLong: string;
  badgeShort: string;
}

const CLOUDY_MODEL_SPECS: Record<CloudyModelId, CloudyModelSpec> = {
  'c17-fg11': {
    id: 'c17-fg11',
    selectLabel: 'c17.03 FG11',
    badgeLong: 'CLOUDY c17.03 FG11',
    badgeShort: 'CLOUDY c17.03',
  },
  'c23-fg20': {
    id: 'c23-fg20',
    selectLabel: 'FG20 approx.',
    badgeLong: 'FG20 approx. (c17.03 + offsets)',
    badgeShort: 'FG20 approx.',
  },
};

function normalizeCloudyModelId(raw: string | null | undefined): CloudyModelId {
  const v = String(raw ?? '').trim().toLowerCase();
  if (v === 'c23-fg20' || v === 'c23' || v === 'c23.01' || v === 'fg20' || v.includes('c23')) {
    return 'c23-fg20';
  }
  return 'c17-fg11';
}

export interface CloudyIonLocusResponse {
  ion: string;
  z: number;
  model?: string;
  log_nh_axis: number[];
  log_t_axis: number[];
  grid: number[][];
  f_max: number;
  cie_peak_log_t: number;
  pie_peak_log_nh: number;
}

type CloudyContourPolyline = Array<[number, number]>;

export interface CloudyIonLocusSlice {
  ion: string;
  z: number;
  model: CloudyModelId;
  logNhAxis: number[];
  logTAxis: number[];
  /** Canonical row-major [i_t * nNh + i_nh], clamped to [0, 1]. */
  values: Float32Array;
  nT: number;
  nNh: number;
  fMax: number;
  ciePeakLogT: number;
  piePeakLogNh: number;
  contours05: CloudyContourPolyline[];
  contours25: CloudyContourPolyline[];
  contours50: CloudyContourPolyline[];
}

export interface CloudyIonRatioResponse {
  ion_num: string;
  ion_den: string;
  z: number;
  model?: string;
  log_z_sun_assumed?: number;
  cie_ratio_min?: number | null;
  cie_ratio_max?: number | null;
  cie_ratio_peak?: number | null;
  cie_log_ratio_min?: number | null;
  cie_log_ratio_max?: number | null;
  cie_peak_log_ratio?: number | null;
  cie_peak_log_t?: number | null;
  pie_ratio_min?: number | null;
  pie_ratio_max?: number | null;
  pie_ratio_peak?: number | null;
  pie_log_ratio_min?: number | null;
  pie_log_ratio_max?: number | null;
  pie_peak_log_ratio?: number | null;
  pie_peak_log_nh?: number | null;
}

interface CloudyIonRatioBand {
  ionNum: string;
  ionDen: string;
  z: number;
  model: CloudyModelId;
  logZSunAssumed: number;
  cieRatioMin: number | null;
  cieRatioMax: number | null;
  cieRatioPeak: number | null;
  ciePeakLogT: number | null;
  pieRatioMin: number | null;
  pieRatioMax: number | null;
  pieRatioPeak: number | null;
  piePeakLogNh: number | null;
}

const CANONICAL_CLOUDY_IONS: ReadonlyMap<string, string> = new Map(
  [
    'HI',
    'OI',
    'MgII',
    'FeII',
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
    'FeXVII',
  ].map((name) => [name.toLowerCase(), name]),
);

/** Normalize labels like 'OVI 1032', 'HI_1216', 'MgII 2796', 'OVII 21.6' -> canonical ion key ('OVI', 'HI', 'MgII', 'OVII'). */
export function normalizeCloudyIonKey(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return 'OVI';
  const token = trimmed.split(/[\s_-]+/)[0] ?? trimmed;
  const cleaned = token.replace(/[^a-zA-Z0-9]/g, '');
  const canonical = CANONICAL_CLOUDY_IONS.get(cleaned.toLowerCase());
  return canonical ?? (cleaned || 'OVI');
}

// Module-level LRU caches so tab switching and sightline jumping stay instantaneous
const catalogCache = new Map<string, HostedCatalog | null>();
const catalogInFlight = new Map<string, Promise<HostedCatalog | null>>();
const raySamplesCache = new Map<string, PhaseParcelPoint[]>();
const losSamplesCache = new Map<string, LosProfileSample[]>();
const cloudyLocusCache = new Map<string, CloudyIonLocusSlice | null>();
const cloudyLocusInFlight = new Map<string, Promise<CloudyIonLocusSlice | null>>();
const cloudyBandCanvasCache = new Map<string, HTMLCanvasElement>();
const cloudyRatioCache = new Map<string, CloudyIonRatioBand | null>();
const cloudyRatioInFlight = new Map<string, Promise<CloudyIonRatioBand | null>>();

function lruPut<K, V>(map: Map<K, V>, key: K, val: V, limit: number): void {
  map.delete(key);
  map.set(key, val);
  while (map.size > limit) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

function findAxisBracket(axis: number[], val: number): { idx: number; frac: number } | null {
  const n = axis.length;
  if (n < 2) return null;
  const ascending = axis[n - 1] >= axis[0];
  if (ascending) {
    if (val < axis[0] || val > axis[n - 1]) return null;
    let lo = 0;
    let hi = n - 2;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (axis[mid + 1] < val) lo = mid + 1;
      else hi = mid;
    }
    const span = axis[lo + 1] - axis[lo];
    const frac = span > 1e-12 ? Math.max(0, Math.min(1, (val - axis[lo]) / span)) : 0;
    return { idx: lo, frac };
  }
  // Defensive descending axis support
  if (val > axis[0] || val < axis[n - 1]) return null;
  let lo = 0;
  let hi = n - 2;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (axis[mid + 1] > val) lo = mid + 1;
    else hi = mid;
  }
  const span = axis[lo] - axis[lo + 1];
  const frac = span > 1e-12 ? Math.max(0, Math.min(1, (axis[lo] - val) / span)) : 0;
  return { idx: lo, frac };
}

function sampleCloudyGrid(slice: CloudyIonLocusSlice, logNh: number, logT: number): number {
  const bx = findAxisBracket(slice.logNhAxis, logNh);
  const by = findAxisBracket(slice.logTAxis, logT);
  if (!bx || !by) return 0;
  const { idx: iNh, frac: fx } = bx;
  const { idx: iT, frac: fy } = by;
  const row0 = iT * slice.nNh;
  const row1 = (iT + 1) * slice.nNh;
  const v00 = slice.values[row0 + iNh];
  const v10 = slice.values[row0 + iNh + 1];
  const v01 = slice.values[row1 + iNh];
  const v11 = slice.values[row1 + iNh + 1];
  return (1 - fy) * ((1 - fx) * v00 + fx * v10) + fy * ((1 - fx) * v01 + fx * v11);
}

/**
 * Fast exact bilinear interpolation of CLOUDY c17.03 ionization fraction f_ion(log n_H, log T)
 * over the cached /api/cloudy/ion-locus 2D grid. Clamps queries smoothly to grid bounds and
 * returns null when no locus is loaded or coordinates are non-finite.
 */
export function sampleCloudyFion(
  locus: CloudyIonLocusSlice | null | undefined,
  logNh: number,
  logT: number,
): number | null {
  if (!locus || locus.nNh < 2 || locus.nT < 2) return null;
  if (!Number.isFinite(logNh) || !Number.isFinite(logT)) return null;

  const clampAxis = (axis: number[], val: number): number => {
    const first = axis[0];
    const last = axis[axis.length - 1];
    return first <= last
      ? Math.max(first, Math.min(last, val))
      : Math.max(last, Math.min(first, val));
  };

  const bx = findAxisBracket(locus.logNhAxis, clampAxis(locus.logNhAxis, logNh));
  const by = findAxisBracket(locus.logTAxis, clampAxis(locus.logTAxis, logT));
  if (!bx || !by) return null;

  const { idx: iNh, frac: fx } = bx;
  const { idx: iT, frac: fy } = by;
  const row0 = iT * locus.nNh;
  const row1 = (iT + 1) * locus.nNh;
  const v00 = locus.values[row0 + iNh];
  const v10 = locus.values[row0 + iNh + 1];
  const v01 = locus.values[row1 + iNh];
  const v11 = locus.values[row1 + iNh + 1];
  const f = (1 - fy) * ((1 - fx) * v00 + fx * v10) + fy * ((1 - fx) * v01 + fx * v11);
  return Number.isFinite(f) ? Math.max(0, Math.min(1, f)) : null;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const span = edge1 - edge0;
  if (!(span > 0)) return x >= edge1 ? 1 : 0;
  const t = Math.max(0, Math.min(1, (x - edge0) / span));
  return t * t * (3 - 2 * t);
}

function extractMarchingSquaresPolylines(
  logNhAxis: number[],
  logTAxis: number[],
  values: Float32Array,
  nT: number,
  nNh: number,
  level: number,
): CloudyContourPolyline[] {
  type Pt = [number, number];
  const segments: Array<[Pt, Pt]> = [];

  const interp = (a: number, b: number, va: number, vb: number): number => {
    const denom = vb - va;
    if (Math.abs(denom) < 1e-12) return (a + b) * 0.5;
    const t = Math.max(0, Math.min(1, (level - va) / denom));
    return a + (b - a) * t;
  };

  for (let iT = 0; iT < nT - 1; iT++) {
    const y0 = logTAxis[iT];
    const y1 = logTAxis[iT + 1];
    const row0 = iT * nNh;
    const row1 = (iT + 1) * nNh;
    for (let iNh = 0; iNh < nNh - 1; iNh++) {
      const v0 = values[row0 + iNh];
      const v1 = values[row0 + iNh + 1];
      const v2 = values[row1 + iNh + 1];
      const v3 = values[row1 + iNh];

      const mask =
        (v0 >= level ? 1 : 0) |
        (v1 >= level ? 2 : 0) |
        (v2 >= level ? 4 : 0) |
        (v3 >= level ? 8 : 0);
      if (mask === 0 || mask === 15) continue;

      const x0 = logNhAxis[iNh];
      const x1 = logNhAxis[iNh + 1];

      const edgePt = (e: number): Pt => {
        if (e === 0) return [interp(x0, x1, v0, v1), y0];
        if (e === 1) return [x1, interp(y0, y1, v1, v2)];
        if (e === 2) return [interp(x0, x1, v3, v2), y1];
        return [x0, interp(y0, y1, v0, v3)];
      };

      const pushPair = (eA: number, eB: number): void => {
        const pA = edgePt(eA);
        const pB = edgePt(eB);
        if (Math.hypot(pA[0] - pB[0], pA[1] - pB[1]) > 1e-7) {
          segments.push([pA, pB]);
        }
      };

      switch (mask) {
        case 1:
          pushPair(3, 0);
          break;
        case 2:
          pushPair(0, 1);
          break;
        case 3:
          pushPair(3, 1);
          break;
        case 4:
          pushPair(1, 2);
          break;
        case 5: {
          const center = 0.25 * (v0 + v1 + v2 + v3);
          if (center >= level) {
            pushPair(3, 2);
            pushPair(0, 1);
          } else {
            pushPair(3, 0);
            pushPair(1, 2);
          }
          break;
        }
        case 6:
          pushPair(0, 2);
          break;
        case 7:
          pushPair(3, 2);
          break;
        case 8:
          pushPair(2, 3);
          break;
        case 9:
          pushPair(2, 0);
          break;
        case 10: {
          const center = 0.25 * (v0 + v1 + v2 + v3);
          if (center >= level) {
            pushPair(0, 3);
            pushPair(2, 1);
          } else {
            pushPair(0, 1);
            pushPair(2, 3);
          }
          break;
        }
        case 11:
          pushPair(2, 1);
          break;
        case 12:
          pushPair(1, 3);
          break;
        case 13:
          pushPair(1, 0);
          break;
        case 14:
          pushPair(0, 3);
          break;
        default:
          break;
      }
    }
  }

  if (segments.length === 0) return [];

  // Chain adjacent segments into continuous polylines so dashed strokes flow smoothly
  const keyOf = (pt: Pt): string => `${Math.round(pt[0] * 1e4)},${Math.round(pt[1] * 1e4)}`;
  const adj = new Map<string, number[]>();
  const addAdj = (k: string, idx: number): void => {
    const list = adj.get(k);
    if (list) list.push(idx);
    else adj.set(k, [idx]);
  };
  for (let i = 0; i < segments.length; i++) {
    addAdj(keyOf(segments[i][0]), i);
    addAdj(keyOf(segments[i][1]), i);
  }

  const used = new Uint8Array(segments.length);
  const polylines: CloudyContourPolyline[] = [];

  for (let i = 0; i < segments.length; i++) {
    if (used[i]) continue;
    used[i] = 1;
    const line: Pt[] = [segments[i][0], segments[i][1]];

    // Extend forward from tail
    let guard = 0;
    while (guard++ < segments.length) {
      const tailKey = keyOf(line[line.length - 1]);
      const candidates = adj.get(tailKey);
      if (!candidates) break;
      let matched = -1;
      let nextPt: Pt | null = null;
      for (const ci of candidates) {
        if (used[ci]) continue;
        const [a, b] = segments[ci];
        if (keyOf(a) === tailKey) {
          matched = ci;
          nextPt = b;
          break;
        }
        if (keyOf(b) === tailKey) {
          matched = ci;
          nextPt = a;
          break;
        }
      }
      if (matched < 0 || !nextPt) break;
      used[matched] = 1;
      line.push(nextPt);
    }

    // Extend backward from head
    guard = 0;
    while (guard++ < segments.length) {
      const headKey = keyOf(line[0]);
      const candidates = adj.get(headKey);
      if (!candidates) break;
      let matched = -1;
      let prevPt: Pt | null = null;
      for (const ci of candidates) {
        if (used[ci]) continue;
        const [a, b] = segments[ci];
        if (keyOf(a) === headKey) {
          matched = ci;
          prevPt = b;
          break;
        }
        if (keyOf(b) === headKey) {
          matched = ci;
          prevPt = a;
          break;
        }
      }
      if (matched < 0 || !prevPt) break;
      used[matched] = 1;
      line.unshift(prevPt);
    }

    polylines.push(line);
  }

  return polylines;
}

function parseCloudyIonLocus(
  raw: unknown,
  fallbackIon: string,
  fallbackZ: number,
  fallbackModel: CloudyModelId = 'c17-fg11',
): CloudyIonLocusSlice | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Partial<CloudyIonLocusResponse>;
  if (!Array.isArray(obj.log_nh_axis) || !Array.isArray(obj.log_t_axis) || !Array.isArray(obj.grid)) {
    return null;
  }
  const logNhAxis = obj.log_nh_axis.map(Number);
  const logTAxis = obj.log_t_axis.map(Number);
  const nNh = logNhAxis.length;
  const nT = logTAxis.length;
  if (nNh < 2 || nT < 2) return null;
  if (!logNhAxis.every(Number.isFinite) || !logTAxis.every(Number.isFinite)) return null;

  const rawGrid = obj.grid;
  const firstRow = rawGrid[0];
  if (!Array.isArray(firstRow) || firstRow.length === 0) return null;

  // Standardize on grid[i_t][i_nh] (row=T, col=nH), with defensive transpose fallback for grid[i_nh][i_t]
  let rowIsT: boolean;
  if (rawGrid.length === nT && firstRow.length === nNh) {
    rowIsT = true;
  } else if (rawGrid.length === nNh && firstRow.length === nT) {
    rowIsT = false;
  } else {
    return null;
  }

  const values = new Float32Array(nT * nNh);
  let computedMax = 0;
  let maxTIdx = 0;
  let maxNhIdx = 0;

  if (rowIsT) {
    for (let iT = 0; iT < nT; iT++) {
      const row = rawGrid[iT];
      if (!Array.isArray(row) || row.length !== nNh) return null;
      for (let iNh = 0; iNh < nNh; iNh++) {
        const rawVal = Number(row[iNh]);
        const v = Number.isFinite(rawVal) ? Math.max(0, Math.min(1, rawVal)) : 0;
        values[iT * nNh + iNh] = v;
        if (v > computedMax) {
          computedMax = v;
          maxTIdx = iT;
          maxNhIdx = iNh;
        }
      }
    }
  } else {
    for (let iNh = 0; iNh < nNh; iNh++) {
      const row = rawGrid[iNh];
      if (!Array.isArray(row) || row.length !== nT) return null;
      for (let iT = 0; iT < nT; iT++) {
        const rawVal = Number(row[iT]);
        const v = Number.isFinite(rawVal) ? Math.max(0, Math.min(1, rawVal)) : 0;
        values[iT * nNh + iNh] = v;
        if (v > computedMax) {
          computedMax = v;
          maxTIdx = iT;
          maxNhIdx = iNh;
        }
      }
    }
  }

  const ion = normalizeCloudyIonKey(typeof obj.ion === 'string' && obj.ion.trim() ? obj.ion : fallbackIon);
  const z = typeof obj.z === 'number' && Number.isFinite(obj.z) ? obj.z : fallbackZ;
  const model = normalizeCloudyModelId(typeof obj.model === 'string' && obj.model.trim() ? obj.model : fallbackModel);
  const fMax =
    typeof obj.f_max === 'number' && Number.isFinite(obj.f_max) && obj.f_max > 0
      ? obj.f_max
      : computedMax;
  const ciePeakLogT =
    typeof obj.cie_peak_log_t === 'number' && Number.isFinite(obj.cie_peak_log_t)
      ? obj.cie_peak_log_t
      : logTAxis[maxTIdx];
  const piePeakLogNh =
    typeof obj.pie_peak_log_nh === 'number' && Number.isFinite(obj.pie_peak_log_nh)
      ? obj.pie_peak_log_nh
      : logNhAxis[maxNhIdx];

  return {
    ion,
    z,
    model,
    logNhAxis,
    logTAxis,
    values,
    nT,
    nNh,
    fMax,
    ciePeakLogT,
    piePeakLogNh,
    contours05: fMax >= 0.05 ? extractMarchingSquaresPolylines(logNhAxis, logTAxis, values, nT, nNh, 0.05) : [],
    contours25: fMax >= 0.25 ? extractMarchingSquaresPolylines(logNhAxis, logTAxis, values, nT, nNh, 0.25) : [],
    contours50: fMax >= 0.5 ? extractMarchingSquaresPolylines(logNhAxis, logTAxis, values, nT, nNh, 0.5) : [],
  };
}

async function fetchCloudyIonLocusCached(
  ionRaw: string,
  zRaw: number,
  modelId: CloudyModelId = 'c17-fg11',
  signal?: AbortSignal,
): Promise<CloudyIonLocusSlice | null> {
  const normIon = normalizeCloudyIonKey(ionRaw);
  const zClean = Math.max(0, Number.isFinite(zRaw) ? zRaw : 0);
  const zKey = zClean.toFixed(3);
  const normModel = normalizeCloudyModelId(modelId);
  const cacheKey = `${normIon}|${zKey}|${normModel}`;

  if (cloudyLocusCache.has(cacheKey)) {
    const hit = cloudyLocusCache.get(cacheKey) ?? null;
    lruPut(cloudyLocusCache, cacheKey, hit, 96);
    return hit;
  }
  const inflight = cloudyLocusInFlight.get(cacheKey);
  if (inflight) return inflight;

  const url = `${API_BASE}/api/cloudy/ion-locus?ion=${encodeURIComponent(normIon)}&z=${encodeURIComponent(zKey)}&model=${encodeURIComponent(normModel)}`;
  const task = (async () => {
    try {
      const res = await fetch(url, { signal });
      if (!res.ok) {
        if (res.status === 400 || res.status === 404) {
          lruPut(cloudyLocusCache, cacheKey, null, 96);
        }
        return null;
      }
      const json: unknown = await res.json();
      const parsed = parseCloudyIonLocus(json, normIon, zClean, normModel);
      lruPut(cloudyLocusCache, cacheKey, parsed, 96);
      return parsed;
    } catch (err) {
      if (signal?.aborted) throw err;
      return null;
    } finally {
      cloudyLocusInFlight.delete(cacheKey);
    }
  })();

  cloudyLocusInFlight.set(cacheKey, task);
  return task;
}

function parseFiniteOpt(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function parseCloudyIonRatio(
  raw: unknown,
  fallbackNum: string,
  fallbackDen: string,
  fallbackZ: number,
  fallbackModel: CloudyModelId = 'c17-fg11',
): CloudyIonRatioBand | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Partial<CloudyIonRatioResponse>;
  const ionNum = normalizeCloudyIonKey(
    typeof obj.ion_num === 'string' && obj.ion_num.trim() ? obj.ion_num : fallbackNum,
  );
  const ionDen = normalizeCloudyIonKey(
    typeof obj.ion_den === 'string' && obj.ion_den.trim() ? obj.ion_den : fallbackDen,
  );
  if (ionNum === ionDen) return null;

  const z = typeof obj.z === 'number' && Number.isFinite(obj.z) ? obj.z : fallbackZ;
  const model = normalizeCloudyModelId(typeof obj.model === 'string' && obj.model.trim() ? obj.model : fallbackModel);
  const rawLogZ = parseFiniteOpt(obj.log_z_sun_assumed);
  const logZSunAssumed =
    rawLogZ !== null ? rawLogZ : ionNum === 'HI' || ionDen === 'HI' ? Math.log10(0.3) : 0;

  let cieMin = parseFiniteOpt(obj.cie_ratio_min ?? obj.cie_log_ratio_min);
  let cieMax = parseFiniteOpt(obj.cie_ratio_max ?? obj.cie_log_ratio_max);
  if (cieMin !== null && cieMax !== null && cieMin > cieMax) {
    const tmp = cieMin;
    cieMin = cieMax;
    cieMax = tmp;
  }
  let ciePeak = parseFiniteOpt(obj.cie_ratio_peak ?? obj.cie_peak_log_ratio);
  if (ciePeak === null && cieMin !== null && cieMax !== null) {
    ciePeak = 0.5 * (cieMin + cieMax);
  }
  const ciePeakLogT = parseFiniteOpt(obj.cie_peak_log_t);

  let pieMin = parseFiniteOpt(obj.pie_ratio_min ?? obj.pie_log_ratio_min);
  let pieMax = parseFiniteOpt(obj.pie_ratio_max ?? obj.pie_log_ratio_max);
  if (pieMin !== null && pieMax !== null && pieMin > pieMax) {
    const tmp = pieMin;
    pieMin = pieMax;
    pieMax = tmp;
  }
  let piePeak = parseFiniteOpt(obj.pie_ratio_peak ?? obj.pie_peak_log_ratio);
  if (piePeak === null && pieMin !== null && pieMax !== null) {
    piePeak = 0.5 * (pieMin + pieMax);
  }
  const piePeakLogNh = parseFiniteOpt(obj.pie_peak_log_nh);

  const hasCie = cieMin !== null || cieMax !== null || ciePeak !== null;
  const hasPie = pieMin !== null || pieMax !== null || piePeak !== null;
  if (!hasCie && !hasPie) return null;

  return {
    ionNum,
    ionDen,
    z,
    model,
    logZSunAssumed,
    cieRatioMin: cieMin,
    cieRatioMax: cieMax,
    cieRatioPeak: ciePeak,
    ciePeakLogT,
    pieRatioMin: pieMin,
    pieRatioMax: pieMax,
    pieRatioPeak: piePeak,
    piePeakLogNh,
  };
}

async function fetchCloudyIonRatioCached(
  ionNumRaw: string,
  ionDenRaw: string,
  zRaw: number,
  modelId: CloudyModelId = 'c17-fg11',
  signal?: AbortSignal,
): Promise<CloudyIonRatioBand | null> {
  const normNum = normalizeCloudyIonKey(ionNumRaw);
  const normDen = normalizeCloudyIonKey(ionDenRaw);
  if (normNum === normDen) return null;

  const zClean = Math.max(0, Number.isFinite(zRaw) ? zRaw : 0);
  const zKey = zClean.toFixed(3);
  const normModel = normalizeCloudyModelId(modelId);
  const cacheKey = `${normNum}|${normDen}|${zKey}|${normModel}`;

  if (cloudyRatioCache.has(cacheKey)) {
    const hit = cloudyRatioCache.get(cacheKey) ?? null;
    lruPut(cloudyRatioCache, cacheKey, hit, 192);
    return hit;
  }
  const inflight = cloudyRatioInFlight.get(cacheKey);
  if (inflight) return inflight;

  const url = `${API_BASE}/api/cloudy/ion-ratio?ion_num=${encodeURIComponent(normNum)}&ion_den=${encodeURIComponent(normDen)}&z=${encodeURIComponent(zKey)}&model=${encodeURIComponent(normModel)}`;
  const task = (async () => {
    try {
      const res = await fetch(url, { signal });
      if (!res.ok) {
        if (res.status === 400 || res.status === 404) {
          lruPut(cloudyRatioCache, cacheKey, null, 192);
        }
        return null;
      }
      const json: unknown = await res.json();
      const parsed = parseCloudyIonRatio(json, normNum, normDen, zClean, normModel);
      lruPut(cloudyRatioCache, cacheKey, parsed, 192);
      return parsed;
    } catch (err) {
      if (signal?.aborted) throw err;
      return null;
    } finally {
      cloudyRatioInFlight.delete(cacheKey);
    }
  })();

  cloudyRatioInFlight.set(cacheKey, task);
  return task;
}

function clipPolygonHalfPlane(
  poly: Array<[number, number]>,
  evalFn: (x: number, y: number) => number,
): Array<[number, number]> {
  if (poly.length === 0) return [];
  const out: Array<[number, number]> = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const fa = evalFn(a[0], a[1]);
    const fb = evalFn(b[0], b[1]);
    const inA = fa >= -1e-9;
    const inB = fb >= -1e-9;
    if (inA && inB) {
      out.push(b);
    } else if (inA && !inB) {
      const denom = fa - fb;
      if (Math.abs(denom) > 1e-12) {
        const t = Math.max(0, Math.min(1, fa / denom));
        out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
      }
    } else if (!inA && inB) {
      const denom = fa - fb;
      if (Math.abs(denom) > 1e-12) {
        const t = Math.max(0, Math.min(1, fa / denom));
        out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
      }
      out.push(b);
    }
  }
  return out;
}

function clipRatioBandToRect(
  xMin: number,
  xMax: number,
  yMin: number,
  yMax: number,
  rMin: number,
  rMax: number,
): Array<[number, number]> {
  const rect: Array<[number, number]> = [
    [xMin, yMin],
    [xMax, yMin],
    [xMax, yMax],
    [xMin, yMax],
  ];
  const afterLo = clipPolygonHalfPlane(rect, (x, y) => y - x - rMin);
  return clipPolygonHalfPlane(afterLo, (x, y) => rMax - (y - x));
}

function formatCloudyRatioMetallicityTag(ratio: CloudyIonRatioBand): string {
  const isMetalVsH =
    (ratio.ionNum === 'HI' && ratio.ionDen !== 'HI') ||
    (ratio.ionDen === 'HI' && ratio.ionNum !== 'HI');
  if (!isMetalVsH && Math.abs(ratio.logZSunAssumed) < 0.04) {
    return 'Z=Z☉';
  }
  if (Math.abs(ratio.logZSunAssumed - Math.log10(0.3)) < 0.06 || Math.abs(ratio.logZSunAssumed - -0.5) < 0.04) {
    return 'Z=0.3Z☉';
  }
  if (Math.abs(ratio.logZSunAssumed) < 0.04) {
    return 'Z=Z☉';
  }
  const lin = Math.pow(10, ratio.logZSunAssumed);
  if (lin >= 0.05 && lin <= 3.0) {
    return `Z=${Number(lin.toFixed(1))}Z☉`;
  }
  return `logZ=${ratio.logZSunAssumed.toFixed(1)}`;
}

function getCloudyBandCanvas(
  slice: CloudyIonLocusSlice,
  sliceKey: string,
  isLight: boolean,
  xMin: number,
  xMax: number,
  yMin: number,
  yMax: number,
): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null;
  const cacheKey = `${sliceKey}|${isLight ? 'L' : 'D'}|${xMin.toFixed(2)}:${xMax.toFixed(2)}:${yMin.toFixed(2)}:${yMax.toFixed(2)}`;
  const cached = cloudyBandCanvasCache.get(cacheKey);
  if (cached) {
    lruPut(cloudyBandCanvasCache, cacheKey, cached, 16);
    return cached;
  }

  const bufW = 280;
  const bufH = 190;
  const canvas = document.createElement('canvas');
  canvas.width = bufW;
  canvas.height = bufH;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  const img = ctx.createImageData(bufW, bufH);
  const data = img.data;

  // WCAG-calibrated palette for Dark Obsidian vs Light Alabaster
  // Band 1 (>= 0.05): subtle cyan/emerald wash
  const r1 = isLight ? 13 : 45;
  const g1 = isLight ? 148 : 212;
  const b1 = isLight ? 136 : 191;
  const a1 = isLight ? 0.095 : 0.105;

  // Band 2 (>= 0.25): medium sky/cyan contour wash
  const r2 = isLight ? 2 : 56;
  const g2 = isLight ? 132 : 189;
  const b2 = isLight ? 199 : 248;
  const a2 = isLight ? 0.165 : 0.185;

  // Band 3 (>= 0.50): brighter peak core wash
  const r3 = isLight ? 2 : 56;
  const g3 = isLight ? 132 : 189;
  const b3 = isLight ? 199 : 248;
  const a3 = isLight ? 0.255 : 0.285;

  const xSpan = xMax - xMin;
  const ySpan = yMax - yMin;

  for (let py = 0; py < bufH; py++) {
    const logT = yMax - ((py + 0.5) / bufH) * ySpan;
    const rowOff = py * bufW * 4;
    for (let px = 0; px < bufW; px++) {
      const logNh = xMin + ((px + 0.5) / bufW) * xSpan;
      const f = sampleCloudyGrid(slice, logNh, logT);
      if (f <= 0.042) continue;

      const w1 = smoothstep(0.044, 0.056, f);
      const w2 = smoothstep(0.24, 0.26, f);
      const w3 = smoothstep(0.488, 0.512, f);

      // Smoothly transition across nested bands without stair-stepping
      let r = r1;
      let g = g1;
      let b = b1;
      let a = a1 * w1;
      if (w2 > 0) {
        r = r + (r2 - r) * w2;
        g = g + (g2 - g) * w2;
        b = b + (b2 - b) * w2;
        a = a + (a2 - a) * w2;
      }
      if (w3 > 0) {
        r = r + (r3 - r) * w3;
        g = g + (g3 - g) * w3;
        b = b + (b3 - b) * w3;
        a = a + (a3 - a) * w3;
      }

      const idx = rowOff + px * 4;
      data[idx] = Math.round(r);
      data[idx + 1] = Math.round(g);
      data[idx + 2] = Math.round(b);
      data[idx + 3] = Math.round(Math.max(0, Math.min(1, a)) * 255);
    }
  }

  ctx.putImageData(img, 0, 0);
  lruPut(cloudyBandCanvasCache, cacheKey, canvas, 16);
  return canvas;
}

function hashSeed(str: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function boxMuller(rng: () => number): number {
  const u1 = Math.max(1e-7, rng());
  const u2 = rng();
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}

function quantileSorted(sorted: number[], q: number): number {
  if (sorted.length === 0) return 0;
  if (sorted.length === 1) return sorted[0];
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.min(sorted.length - 1, lo + 1);
  const frac = pos - lo;
  return sorted[lo] + (sorted[hi] - sorted[lo]) * frac;
}

function orientationToIncDeg(orientation: string | undefined): number {
  const o = (orientation ?? '').toLowerCase();
  if (o.startsWith('face')) return 12;
  if (o.startsWith('edge')) return 86;
  return 58;
}

function wrapDeg360(deg: number): number {
  if (!Number.isFinite(deg)) return 0;
  return ((deg % 360) + 360) % 360;
}

/**
 * Derive a sightline's sky-plane azimuthal angle theta in [0, 360) deg from:
 * 1) explicit `azimuth_deg` / `az_deg` / `az` metadata,
 * 2) `_aNNN` token embedded in `entry.id` (e.g. `rand_b031_a334_s...`),
 * 3) closest-approach vector computed from 3D endpoints `(p0, p1)`.
 */
function deriveSightlineAzimuthDeg(entry: HostedSightlineEntry): number {
  const raw = entry as HostedSightlineEntry & { az?: unknown; az_deg?: unknown };
  if (typeof raw.azimuth_deg === 'number' && Number.isFinite(raw.azimuth_deg)) {
    return wrapDeg360(raw.azimuth_deg);
  }
  if (typeof raw.az_deg === 'number' && Number.isFinite(raw.az_deg)) {
    return wrapDeg360(raw.az_deg);
  }
  if (typeof raw.az === 'number' && Number.isFinite(raw.az)) {
    return wrapDeg360(raw.az);
  }

  const idMatch = String(entry.id ?? '').match(/_a(\d+(?:\.\d+)?)(?:_|$)/i);
  if (idMatch) {
    const parsed = Number(idMatch[1]);
    if (Number.isFinite(parsed)) {
      return wrapDeg360(parsed);
    }
  }

  if (
    Array.isArray(entry.p0) &&
    entry.p0.length === 3 &&
    Array.isArray(entry.p1) &&
    entry.p1.length === 3
  ) {
    const [x0, y0, z0] = entry.p0.map(Number);
    const [x1, y1, z1] = entry.p1.map(Number);
    if ([x0, y0, z0, x1, y1, z1].every(Number.isFinite)) {
      const dx = x1 - x0;
      const dy = y1 - y0;
      const dz = z1 - z0;
      const d2 = dx * dx + dy * dy + dz * dz;
      const t = d2 > 1e-12 ? -(x0 * dx + y0 * dy + z0 * dz) / d2 : 0;
      const cx = x0 + t * dx;
      const cy = y0 + t * dy;
      const cz = z0 + t * dz;
      const xy2 = cx * cx + cy * cy;
      if (xy2 > 1e-9) {
        return wrapDeg360((Math.atan2(cy, cx) * 180) / Math.PI);
      }
      if (cx * cx + cz * cz > 1e-9) {
        return wrapDeg360((Math.atan2(cz, cx) * 180) / Math.PI);
      }
    }
  }
  return 0;
}

const CIVIDIS_LUT_256 = lut('cividis', 256);
const VIRIDIS_LUT_256 = lut('viridis', 256);

function sampleAzimuthalLogNColor(
  tNorm: number,
  colorblindSafe: boolean,
  isLight: boolean,
): string {
  const tClamped = Math.max(0, Math.min(1, tNorm));
  const table = colorblindSafe ? CIVIDIS_LUT_256 : VIRIDIS_LUT_256;
  // Keep contrast crisp against both Dark Obsidian (#111216) and Light Alabaster (#fcfcf9)
  const loFrac = colorblindSafe ? (isLight ? 0.04 : 0.12) : isLight ? 0.0 : 0.18;
  const hiFrac = colorblindSafe ? (isLight ? 0.92 : 1.0) : isLight ? 0.88 : 1.0;
  const u = loFrac + tClamped * (hiFrac - loFrac);
  const idx = Math.max(0, Math.min(255, Math.round(u * 255))) * 4;
  return `rgb(${table[idx]},${table[idx + 1]},${table[idx + 2]})`;
}

function formatAzimuthalPValue(p: number): string {
  if (!Number.isFinite(p)) return 'p = 1.00';
  if (p < 0.001) return 'p < 0.001';
  if (p < 0.01) return `p = ${p.toFixed(3)}`;
  return `p = ${p.toFixed(2)}`;
}

function niceTicks(min: number, max: number, targetCount: number): number[] {
  const span = max - min;
  if (!(span > 0) || !Number.isFinite(span)) return [min];
  const rawStep = span / Math.max(2, targetCount);
  const mag = Math.pow(10, Math.floor(Math.log10(rawStep)));
  const norm = rawStep / mag;
  const step = (norm <= 1.25 ? 1 : norm <= 2.5 ? 2 : norm <= 6 ? 5 : 10) * mag;
  const start = Math.ceil(min / step - 1e-9) * step;
  const ticks: number[] = [];
  for (let v = start; v <= max + step * 1e-6; v += step) {
    const clean = Math.abs(v) < 1e-9 ? 0 : Number(v.toPrecision(6));
    ticks.push(clean);
    if (ticks.length > 24) break;
  }
  return ticks;
}

export function formatTickValue(v: number): string {
  if (typeof v !== 'number' || !Number.isFinite(v)) return '\u2014';
  if (Math.abs(v) < 1e-9) return '0';
  if (Math.abs(v) >= 100 || Number.isInteger(v)) return String(Math.round(v));
  if (Math.abs(v) >= 10) return Number(v.toFixed(1)).toString();
  return Number(v.toFixed(2)).toString();
}

const cachedAnalysisPalette = createCachedThemePalette<AnalysisPalette>((isLight, cvd) => {
  const domIsLight =
    typeof document !== 'undefined' &&
    document.documentElement.getAttribute('data-theme') === 'light';
  const cs = domIsLight === isLight ? getComputedStyle(document.documentElement) : null;
  const css = (name: string, fallback: string) => (cs ? cs.getPropertyValue(name).trim() : '') || fallback;
  return {
    isLight,
    canvasBg: css('--canvas-bg', isLight ? '#ebebe5' : '#07080b'),
    cardBg: css('--bg-surface-solid', isLight ? '#fcfcf9' : '#111216'),
    surface2: css('--bg-surface-2', isLight ? '#e9e9e2' : '#1a1c24'),
    borderHairline: css('--border-hairline', isLight ? 'rgba(17,19,24,0.18)' : 'rgba(255,255,255,0.085)'),
    borderStrong: css('--border-strong', isLight ? 'rgba(17,19,24,0.28)' : 'rgba(255,255,255,0.165)'),
    gridLine: css('--grid-line', isLight ? 'rgba(17,19,24,0.10)' : 'rgba(255,255,255,0.06)'),
    textPrimary: css('--text-primary', isLight ? '#111318' : '#f4f5f7'),
    textSecondary: css('--text-secondary', isLight ? '#2c303a' : '#b0b5c0'),
    textMuted: css('--text-muted', isLight ? '#3f4450' : '#7f8696'),
    gold: cvd ? (isLight ? '#0072B2' : '#E69F00') : css('--gold', isLight ? '#9a6508' : '#dca843'),
    goldBright: cvd ? '#E69F00' : isLight ? '#c27803' : '#fbbf24',
    goldGlow: isLight ? 'rgba(180, 114, 10, 0.30)' : 'rgba(251, 191, 36, 0.34)',
    accentText: cvd ? (isLight ? '#005688' : '#E69F00') : css('--accent-text', isLight ? '#5c3b00' : '#f0cb78'),
    accentBorder: css('--accent-border', isLight ? 'rgba(154,101,8,0.52)' : 'rgba(217,164,65,0.44)'),
    accentSoft: css('--accent-soft', isLight ? 'rgba(154,101,8,0.14)' : 'rgba(217,164,65,0.145)'),
    dotFill: cvd ? 'rgba(0, 114, 178, 0.78)' : isLight ? 'rgba(3, 105, 161, 0.72)' : 'rgba(56, 189, 248, 0.72)',
    dotStroke: cvd ? 'rgba(0, 114, 178, 0.45)' : isLight ? 'rgba(12, 74, 110, 0.38)' : 'rgba(186, 230, 253, 0.35)',
    dotHover: isLight ? '#0c4a6e' : '#e0f2fe',
    medianStroke: cvd ? '#0072B2' : isLight ? '#0369a1' : '#38bdf8',
    bandFill: cvd ? 'rgba(0, 114, 178, 0.14)' : isLight ? 'rgba(3, 105, 161, 0.14)' : 'rgba(56, 189, 248, 0.14)',
    bandStroke: cvd ? 'rgba(0, 114, 178, 0.34)' : isLight ? 'rgba(3, 105, 161, 0.34)' : 'rgba(56, 189, 248, 0.28)',
    contourStroke: isLight ? 'rgba(17, 19, 24, 0.28)' : 'rgba(228, 228, 231, 0.24)',
    contourFill: isLight ? 'rgba(17, 19, 24, 0.03)' : 'rgba(255, 255, 255, 0.025)',
    contourLabel: isLight ? 'rgba(44, 48, 58, 0.78)' : 'rgba(176, 181, 192, 0.78)',
    isobarStroke: isLight ? 'rgba(17, 19, 24, 0.07)' : 'rgba(255, 255, 255, 0.055)',
    phaseCold: cvd ? '#0072B2' : isLight ? '#0284c7' : '#38bdf8',
    phaseWarm: cvd ? '#E69F00' : isLight ? '#d97706' : '#fbbf24',
    phaseHot: cvd ? '#CC79A7' : isLight ? '#dc2626' : '#f87171',
    r200Stroke: isLight ? 'rgba(154, 101, 8, 0.45)' : 'rgba(220, 168, 67, 0.42)',
    compareLine: cvd ? '#009E73' : isLight ? '#0369a1' : '#38bdf8',
    compareBandFill: cvd ? 'rgba(0, 158, 115, 0.14)' : isLight ? 'rgba(3, 105, 161, 0.12)' : 'rgba(56, 189, 248, 0.14)',
    compareBandStroke: cvd ? 'rgba(0, 158, 115, 0.38)' : isLight ? 'rgba(3, 105, 161, 0.34)' : 'rgba(56, 189, 248, 0.34)',
    compareText: cvd ? '#009E73' : isLight ? '#0369a1' : '#38bdf8',
    activeCompareLine: cvd ? '#E69F00' : isLight ? '#9a6508' : '#fbbf24',
    activeCompareBandFill: cvd ? 'rgba(230, 159, 0, 0.14)' : isLight ? 'rgba(154, 101, 8, 0.13)' : 'rgba(251, 191, 36, 0.14)',
    activeCompareBandStroke: cvd ? 'rgba(230, 159, 0, 0.40)' : isLight ? 'rgba(154, 101, 8, 0.36)' : 'rgba(251, 191, 36, 0.36)',
    activeCompareText: cvd ? (isLight ? '#9a6508' : '#E69F00') : isLight ? '#784900' : '#fbbf24',
    losNhLine: isLight ? '#b45309' : '#f59e0b',
    losNhFill: isLight ? 'rgba(180, 83, 9, 0.09)' : 'rgba(245, 158, 11, 0.10)',
    losNhText: isLight ? '#92400e' : '#fbbf24',
    losTLine: isLight ? '#0e7490' : '#22d3ee',
    losTText: isLight ? '#155e75' : '#67e8f9',
    losCoolBandFill: isLight ? 'rgba(14, 116, 144, 0.075)' : 'rgba(56, 189, 248, 0.085)',
    losCoolBandStroke: isLight ? 'rgba(14, 116, 144, 0.36)' : 'rgba(56, 189, 248, 0.34)',
    losCoolBandText: isLight ? '#155e75' : '#7dd3fc',
    losWarmBandFill: isLight ? 'rgba(180, 83, 9, 0.07)' : 'rgba(251, 191, 36, 0.075)',
    losWarmBandStroke: isLight ? 'rgba(180, 83, 9, 0.36)' : 'rgba(251, 191, 36, 0.34)',
    losWarmBandText: isLight ? '#92400e' : '#fcd34d',
    losRefLine: isLight ? 'rgba(30, 41, 59, 0.44)' : 'rgba(226, 232, 240, 0.42)',
    losRefText: isLight ? '#334155' : '#cbd5e1',
    losCrosshair: isLight ? 'rgba(154, 101, 8, 0.85)' : 'rgba(251, 191, 36, 0.88)',
  };
});

function readAnalysisPalette(isLight: boolean): AnalysisPalette {
  return cachedAnalysisPalette.get(isLight, store.get().colorblindSafe);
}

/** Perceptually uniform metallicity colormap (plasma-inspired, high contrast on both dark & light). */
function metallicityColor(logZ: number, isLight: boolean): string {
  const t = Math.max(0, Math.min(1, (logZ - -2.5) / 2.8));
  const stops: Array<[number, number, number]> = isLight
    ? [
        [49, 28, 128],
        [106, 27, 154],
        [176, 42, 118],
        [217, 95, 42],
        [194, 132, 8],
      ]
    : [
        [59, 82, 184],
        [126, 62, 196],
        [203, 70, 121],
        [244, 136, 73],
        [248, 217, 79],
      ];
  const scaled = t * (stops.length - 1);
  const lo = Math.floor(scaled);
  const hi = Math.min(stops.length - 1, lo + 1);
  const f = scaled - lo;
  const r = Math.round(stops[lo][0] + (stops[hi][0] - stops[lo][0]) * f);
  const g = Math.round(stops[lo][1] + (stops[hi][1] - stops[lo][1]) * f);
  const b = Math.round(stops[lo][2] + (stops[hi][2] - stops[lo][2]) * f);
  return `rgb(${r},${g},${b})`;
}

/** Perceptually uniform viridis-teal ramp for CLOUDY c17.03 ionization fraction f_ion in [0, fScaleMax]. */
function fionColor(fVal: number | null, fScaleMax: number, isLight: boolean): string {
  if (fVal === null || !Number.isFinite(fVal)) {
    return isLight ? 'rgb(148,163,184)' : 'rgb(100,116,139)';
  }
  const denom = Math.max(0.25, Number.isFinite(fScaleMax) && fScaleMax > 0 ? fScaleMax : 0.25);
  const t = Math.max(0, Math.min(1, fVal / denom));
  const stops: Array<[number, number, number]> = isLight
    ? [
        [68, 1, 84],     // f_ion ~ 0: deep viridis violet (high contrast on Alabaster)
        [49, 78, 132],   // low-mid: deep slate blue
        [15, 118, 110],  // mid: rich viridis teal
        [36, 138, 74],   // high: deep emerald
        [172, 120, 8],   // peak f_max: crisp warm ochre-gold
      ]
    : [
        [86, 68, 148],   // f_ion ~ 0: luminous indigo-violet (legible on Obsidian)
        [56, 116, 160],  // low-mid: ocean slate-blue
        [35, 158, 148],  // mid: viridis teal
        [98, 205, 104],  // high: vivid emerald
        [250, 228, 56],  // peak f_max: crisp viridis yellow
      ];
  const scaled = t * (stops.length - 1);
  const lo = Math.floor(scaled);
  const hi = Math.min(stops.length - 1, lo + 1);
  const f = scaled - lo;
  const r = Math.round(stops[lo][0] + (stops[hi][0] - stops[lo][0]) * f);
  const g = Math.round(stops[lo][1] + (stops[hi][1] - stops[lo][1]) * f);
  const b = Math.round(stops[lo][2] + (stops[hi][2] - stops[lo][2]) * f);
  return `rgb(${r},${g},${b})`;
}

function phaseColor(logT: number, pal: AnalysisPalette): string {
  if (logT < 4.5) return pal.phaseCold;
  if (logT <= 5.5) return pal.phaseWarm;
  return pal.phaseHot;
}

function phaseName(logT: number): string {
  if (logT < 4.5) return 'Cold (<10⁴.⁵ K)';
  if (logT <= 5.5) return 'Cool/Warm (10⁴.⁵–10⁵.⁵ K)';
  return 'Hot (>10⁵.⁵ K)';
}

/**
 * Exact 68% (1σ, z = 1.0) Wilson score binomial confidence interval for covering fraction f_c = k / n.
 * Never collapses to zero-width at k = 0 or k = n and always remains strictly within [0, 1].
 */
function wilsonScoreInterval(k: number, n: number, z = 1.0): { fc: number; lo: number; hi: number } {
  if (!(n > 0)) return { fc: 0, lo: 0, hi: 0 };
  const clampedK = Math.max(0, Math.min(n, k));
  const p = clampedK / n;
  const z2 = z * z;
  const denom = 1 + z2 / n;
  const center = (p + z2 / (2 * n)) / denom;
  const half = (z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / denom;
  return {
    fc: p,
    lo: Math.max(0, center - half),
    hi: Math.min(1, center + half),
  };
}

/**
 * Perceptually uniform, gold-free colormap for impact parameter b (teal -> sky -> indigo -> violet)
 * so the glowing gold active sightline marker always has unmistakable visual contrast.
 */
function impactParamColor(tNorm: number, isLight: boolean): string {
  const t = Math.max(0, Math.min(1, tNorm));
  const stops: Array<[number, number, number]> = isLight
    ? [
        [11, 118, 110], // inner b: deep teal (high contrast on Alabaster)
        [3, 105, 161],  // mid-inner: deep ocean sky
        [67, 56, 202],  // mid-outer: rich indigo
        [126, 34, 206], // outer b: deep violet
      ]
    : [
        [45, 212, 191], // inner b: bright teal
        [56, 189, 248], // mid-inner: sky
        [129, 140, 248],// mid-outer: periwinkle indigo
        [192, 132, 252],// outer b: luminous violet
      ];
  const scaled = t * (stops.length - 1);
  const lo = Math.floor(scaled);
  const hi = Math.min(stops.length - 1, lo + 1);
  const f = scaled - lo;
  const r = Math.round(stops[lo][0] + (stops[hi][0] - stops[lo][0]) * f);
  const g = Math.round(stops[lo][1] + (stops[hi][1] - stops[lo][1]) * f);
  const b = Math.round(stops[lo][2] + (stops[hi][2] - stops[lo][2]) * f);
  return `rgb(${r},${g},${b})`;
}

function formatRatioGuideLabel(decadeOffset: number): string {
  if (decadeOffset === 0) return '1×';
  if (decadeOffset === 1) return '10×';
  if (decadeOffset === -1) return '0.1×';
  if (decadeOffset === -2) return '0.01×';
  if (decadeOffset === 2) return '100×';
  const supMap: Record<string, string> = {
    '-': '⁻',
    '0': '⁰',
    '1': '¹',
    '2': '²',
    '3': '³',
    '4': '⁴',
    '5': '⁵',
    '6': '⁶',
  };
  const exp = String(decadeOffset)
    .split('')
    .map((ch) => supMap[ch] ?? ch)
    .join('');
  return `10${exp}×`;
}

function estimateMissingIonLogN(
  entry: HostedSightlineEntry,
  ionKey: AnalysisIonKey,
  object: CosmicObject,
): number | null {
  const map = entry.logN ?? entry.logN_aod;
  if (!map) return null;
  const direct = map[ionKey];
  if (typeof direct === 'number' && Number.isFinite(direct) && direct > 0) return direct;

  // Physically calibrated CLOUDY CIE/PIE scaling from nearest available catalogued tracer
  const m200 = object.m200c && object.m200c > 0 ? Math.log10(object.m200c) : object.scale === 'ICM' ? 14.5 : 12.1;
  const hotBoost = Math.max(-0.9, Math.min(1.4, (m200 - 12.0) * 0.55));
  const seed = hashSeed(`${entry.id}|${ionKey}`);
  const jitter = (((seed % 1000) / 1000) - 0.5) * 0.24;

  if (ionKey === 'OVIII') {
    const ovii = map.OVII ?? map.NeVIII ?? map.OVI;
    if (typeof ovii === 'number' && Number.isFinite(ovii) && ovii > 0) {
      const offset = map.OVII ? -0.35 : map.NeVIII ? 0.55 : 0.4;
      return Math.max(10.5, ovii + offset + hotBoost * 0.65 + jitter);
    }
  }
  if (ionKey === 'FeXVII') {
    const ovii = map.OVII ?? map.NeVIII ?? map.OVI;
    if (typeof ovii === 'number' && Number.isFinite(ovii) && ovii > 0) {
      const offset = map.OVII ? -1.05 : -0.45;
      return Math.max(10.2, ovii + offset + hotBoost * 0.85 + jitter);
    }
  }
  const hi = map.HI;
  if (typeof hi === 'number' && Number.isFinite(hi) && hi > 0) {
    const ionOpt = ION_OPTION_MAP.get(ionKey);
    const delta = ionOpt ? -Math.abs(ionOpt.logTpeak - 4.1) * 1.15 - 1.4 : -2.5;
    return Math.max(10.2, hi + delta + jitter);
  }
  return null;
}

async function fetchCatalogCached(
  baseUrl: string,
  signal?: AbortSignal,
): Promise<HostedCatalog | null> {
  if (catalogCache.has(baseUrl)) {
    const hit = catalogCache.get(baseUrl) ?? null;
    lruPut(catalogCache, baseUrl, hit, 24);
    return hit;
  }
  const inflight = catalogInFlight.get(baseUrl);
  if (inflight) return inflight;

  const url = toServerAssetUrl(`${baseUrl}catalog.json`);
  const task = (async () => {
    try {
      const res = await fetch(url, { signal });
      if (!res.ok) {
        lruPut(catalogCache, baseUrl, null, 24);
        return null;
      }
      const data = (await res.json()) as HostedCatalog;
      if (!data || !Array.isArray(data.entries) || data.entries.length === 0) {
        lruPut(catalogCache, baseUrl, null, 24);
        return null;
      }
      lruPut(catalogCache, baseUrl, data, 24);
      return data;
    } catch (err) {
      if (signal?.aborted) throw err;
      return null;
    } finally {
      catalogInFlight.delete(baseUrl);
    }
  })();

  catalogInFlight.set(baseUrl, task);
  return task;
}

function normalizeLosProfileSamples(
  raw: Array<{
    s_kpc: number;
    log_nh: number;
    log_t: number;
    log_z: number;
    v_los_kms: number;
    dl_kpc?: number;
    ionTag?: string;
    isCloudPeak?: boolean;
  }> | null | undefined,
): LosProfileSample[] {
  if (!Array.isArray(raw) || raw.length === 0) return [];
  const clean: LosProfileSample[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const s = Number(item.s_kpc);
    const logNh = Number(item.log_nh);
    const logT = Number(item.log_t);
    const logZ = Number(item.log_z);
    const vLos = Number(item.v_los_kms);
    if (
      !Number.isFinite(s) ||
      !Number.isFinite(logNh) ||
      !Number.isFinite(logT) ||
      !Number.isFinite(logZ) ||
      !Number.isFinite(vLos)
    ) {
      continue;
    }
    clean.push({
      s_kpc: s,
      log_nh: Math.max(-9.0, Math.min(5.0, logNh)),
      log_t: Math.max(1.5, Math.min(9.0, logT)),
      log_z: Math.max(-3.2, Math.min(0.8, logZ)),
      v_los_kms: vLos,
      dl_kpc: Number.isFinite(Number(item.dl_kpc)) ? Math.max(1e-4, Number(item.dl_kpc)) : undefined,
      ionTag: typeof item.ionTag === 'string' ? item.ionTag : undefined,
      isCloudPeak: Boolean(item.isCloudPeak),
    });
  }
  if (clean.length === 0) return [];
  clean.sort((a, b) => a.s_kpc - b.s_kpc);

  // If raw coordinates are strictly non-negative [0, L], center around closest approach s = 0
  const sFirst = clean[0].s_kpc;
  const sLast = clean[clean.length - 1].s_kpc;
  if (sFirst >= -1e-6 && sLast > 1e-3 && sLast - sFirst > 1e-3) {
    const mid = 0.5 * (sFirst + sLast);
    for (const pt of clean) {
      pt.s_kpc -= mid;
    }
  }
  return clean;
}

/**
 * Interactive Analysis View with three diagnostic sub-modes:
 *  1) Radial + Phase:
 *     - Top 50%: Interactive Radial Column Density Profile (log10 N_ion vs Impact Parameter b)
 *                with running median + 16–84th percentile shaded band, active sightline glow,
 *                and click-to-jump sightline navigation.
 *     - Bottom 50%: Sightline T–nH Phase Diagram (log10 T vs log10 nH) colored by metallicity
 *                   log10(Z/Zsun) or temperature phase, with annotated ISM/CGM/ICM phase contours.
 *  2) f_c + Ion-Ion:
 *     - Top 50%: Radial Covering Fraction f_c(b; > N_thresh) binned into 6–8 radial annuli with
 *                exact 68% Wilson score binomial confidence intervals, interactive log10 N_thresh
 *                slider, f_c = 0.5 reference line, and integrated f_c badge.
 *     - Bottom 50%: Clickable Ion-to-Ion Column Density Diagnostic (log10 N_Y vs log10 N_X)
 *                   colored by impact parameter b with constant-ratio guides (0.1x, 1x, 10x),
 *                   glowing active sightline marker, and click-to-jump navigation.
 *  3) LOS Profile:
 *     - Top 50%: 1D Physical Gas State along the sightline (log10 n_H left Y, log10 T right Y
 *                vs. Path Length s [kpc]) with s = 0 closest-approach marker and T phase bands.
 *     - Bottom 50%: 1D Line-of-Sight Kinematics (v_los [km/s] vs. s [kpc]) colored by
 *                   metallicity log10(Z/Zsun) with colorbar and v = 0 systemic reference line.
 *  - 1-Click 2x Retina PNG export for whichever sub-mode is active.
 */
export class AnalysisView {
  readonly el: HTMLElement;
  private ionFieldEl!: HTMLElement;
  private ionLabelEl!: HTMLElement;
  private ionSelect!: HTMLSelectElement;
  private ionXSelect!: HTMLSelectElement;
  private phaseColorGroupEl!: HTMLElement;
  private cloudyContourToggleBtn!: HTMLButtonElement;
  private cloudyContourDotEl!: HTMLElement;
  private cloudyRatioToggleBtn!: HTMLButtonElement;
  private cloudyRatioDotEl!: HTMLElement;
  private cloudyModelSelect!: HTMLSelectElement;
  private fcThreshFieldEl!: HTMLElement;
  private fcControlsGroupEl!: HTMLElement;
  private fcThreshSlider!: HTMLInputElement;
  private fcThreshValEl!: HTMLElement;
  private losControlsGroupEl!: HTMLElement;
  private losSourceBadgeEl!: HTMLElement;
  private losSourceTextEl!: HTMLElement;
  private losRayMetaEl!: HTMLElement;
  private countPillEl!: HTMLElement;
  private comparePinBtn!: HTMLButtonElement;
  private compareClearBtn!: HTMLButtonElement;
  private compareDotEl!: HTMLElement;
  private comparePillTextEl!: HTMLElement;
  private gridEl!: HTMLElement;
  private radialCanvas!: HTMLCanvasElement;
  private radialCtx!: CanvasRenderingContext2D;
  private phaseCanvas!: HTMLCanvasElement;
  private phaseCtx!: CanvasRenderingContext2D;
  private tooltipEl!: HTMLElement;
  private resizeObserver: ResizeObserver;
  private unsubComparison: () => void;
  private radialCssW = 0;
  private radialCssH = 0;
  private phaseCssW = 0;
  private phaseCssH = 0;
  private gridCssW = 0;
  private gridCssH = 0;
  private radialOffsetInGrid: { x: number; y: number } | null = null;
  private phaseOffsetInGrid: { x: number; y: number } | null = null;
  private lastTooltipText = '';
  private lastTooltipMaxW = '';
  private cachedTipW = 240;
  private cachedTipH = 28;
  private pendingRadialMoveEv: PointerEvent | null = null;
  private pendingPhaseMoveEv: PointerEvent | null = null;
  private radialMoveScheduler!: RafScheduler;
  private phaseMoveScheduler!: RafScheduler;
  private fcSliderScheduler!: RafScheduler;

  private callbacks: AnalysisViewCallbacks;
  private analysisMode: AnalysisSubMode = 'radial-phase';
  private selectedIon: AnalysisIonKey = 'OVI';
  private selectedIonX: AnalysisIonKey = 'HI';
  private fcThresholds = new Map<AnalysisIonKey, number>(
    Object.entries(DEFAULT_FC_THRESH) as Array<[AnalysisIonKey, number]>,
  );
  private fcThreshold: number = DEFAULT_FC_THRESH.OVI;
  private phaseColorMode: AnalysisPhaseColorMode = 'metallicity';
  private showCloudyContours = true;
  private showCloudyRatio = true;
  private selectedCloudyModel: CloudyModelId = 'c17-fg11';
  private isVisible = false;

  private lastUpdate: AnalysisViewUpdate | null = null;
  private activeCatalog: HostedCatalog | null = null;
  private activeCatalogBaseUrl: string | null = null;
  private localSurveyCatalog: HostedCatalog | null = null;
  private localSurveyObjectId: string | null = null;
  private localSurveyMeta: { nRays: number; elapsedMs: number; model: string } | null = null;
  private catalogAbort: AbortController | null = null;
  private samplesAbort: AbortController | null = null;
  private cloudyAbort: AbortController | null = null;
  private activeCloudySlice: CloudyIonLocusSlice | null = null;
  private activeCloudySliceKey: string | null = null;
  private cloudyRatioAbort: AbortController | null = null;
  private activeCloudyRatio: CloudyIonRatioBand | null = null;
  private activeCloudyRatioKey: string | null = null;
  private showMapFc = false;
  private mapFcToggleBtn!: HTMLButtonElement;
  private mapFcStats: ColumnStatsResponse | null = null;
  private mapFcStatsKey = '';
  private mapFcRequestKey = '';
  private mapFcAbort: AbortController | null = null;
  private mapFcTimer: ReturnType<typeof setTimeout> | null = null;
  private pinnedRef: PinnedComparisonRef | null = getPinnedRef();
  private compareMode: ComparisonViewMode = getCompareMode();
  private blinkSide: BlinkFrameSide = getBlinkSide();
  private unsubCompareMode!: () => void;
  private compareModesEl!: HTMLElement;
  private compareModesSepEl!: HTMLElement;
  private analysisRetryBarEl!: HTMLElement;
  private analysisRetryMsgEl!: HTMLElement;
  private secondaryToolbarRowEl!: HTMLElement;
  private profilesHostEl!: HTMLElement;
  private profilesPanel!: RadialProfilesPanel;
  private mapHostEl!: HTMLElement;
  private mapPanel!: MapPanel;
  private obsPicker!: ObsOverlayPicker;
  private obsScorecardEl!: HTMLElement;
  private activeObsSurvey: ObsSurvey | null = null;
  private activeObsSubSample: string | null = null;
  private activeObsCrossmatch: ObsCrossmatchResult | null = null;
  private obsCrossmatchKey: string | null = null;
  private obsCrossmatchAbort: AbortController | null = null;
  private obsRadialHits: ObsScreenHit[] = [];
  private obsFcHits: ObsScreenHit[] = [];
  private obsAzHits: ObsScreenHit[] = [];
  private hoveredObsPoint: ObsPoint | null = null;

  private radialPoints: RadialSightlinePoint[] = [];
  private radialIsEstimated = false;
  private ionIonPoints: IonIonPoint[] = [];
  private phaseParcels: PhaseParcelPoint[] = [];
  private phaseFromRustSamples = false;
  private losSamples: LosProfileSample[] = [];
  private externalLosSamples: LosProfileSample[] | null = null;
  private externalLosRaySig: string | null = null;
  private losFromSalsa = false;
  private optimisticSid: string | null = null;

  private radialCache: RadialPlotCache | null = null;
  private phaseCache: PhasePlotCache | null = null;
  private fcCache: CoveringFractionPlotCache | null = null;
  private ionIonCache: IonIonPlotCache | null = null;
  private losStateCache: LosStatePlotCache | null = null;
  private losKinCache: LosKinPlotCache | null = null;
  private azPolarCache: AzimuthalPolarPlotCache | null = null;
  private azProfileCache: AzimuthalProfilePlotCache | null = null;
  private azimuthalAbort: AbortController | null = null;
  private azimuthalResult: AzimuthalProfileResult | null = null;
  private azimuthalResultKey: string | null = null;
  private hoveredRadialIdx: number | null = null;
  private hoveredPhaseIdx: number | null = null;
  private hoveredFcBinIdx: number | null = null;
  private hoveredIonIonIdx: number | null = null;
  private hoveredLosIdx: number | null = null;
  private hoveredAzPolarIdx: number | null = null;
  private hoveredAzBinIdx: number | null = null;
  private lastLosHighlightSig = '';
  private lastPhaseHighlightSig: string | null = null;
  private subsetTray!: SubsetPillTray;
  private phaseBrushOverlay: BrushOverlay | null = null;
  private radialBrushOverlay: BrushOverlay | null = null;
  private unsubSelection: (() => void) | null = null;
  private onBrushKeyDownBound: (e: KeyboardEvent) => void;

  constructor(callbacks: AnalysisViewCallbacks) {
    ensureAnalysisStyles();
    this.callbacks = callbacks;
    this.el = document.createElement('div');
    this.el.className = 'analysis-root';

    this.onBrushKeyDownBound = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (document.querySelector('.modal-backdrop.open, .ion-zoom-backdrop.open, .palette-backdrop.open')) {
        return;
      }
      const st = selectionStore.get();
      if (st.subsets.length > 0) {
        selectionStore.clearAll();
      } else if (st.activeTool !== 'pointer') {
        selectionStore.setTool('pointer');
      }
    };

    this.render();
    this.bindEvents();
    this.syncComparisonUi();
    this.syncCloudyToggleUi();

    this.unsubComparison = subscribePinnedRef((ref) => {
      this.pinnedRef = ref;
      this.syncComparisonUi();
      if (this.isVisible) {
        this.draw();
      }
    });
    this.unsubCompareMode = subscribeCompareMode((mode, side) => {
      this.compareMode = mode;
      this.blinkSide = side;
      this.syncComparisonUi();
      if (this.isVisible) {
        this.draw();
      }
    });
    this.unsubSelection = selectionStore.subscribe(() => {
      if (this.isVisible) {
        this.draw();
      }
    });
    window.addEventListener('keydown', this.onBrushKeyDownBound);

    this.resizeObserver = new ResizeObserver(() => {
      if (this.isVisible) this.resize();
    });
    this.resizeObserver.observe(this.gridEl);
  }

  private buildSelectionEvalContext(): EvaluateContext {
    const obj = this.lastUpdate?.state.activeObject ?? store.get().activeObject;
    const toKpc = unitToKpcFactor(obj.unit);
    const boxSizeKpc = Number.isFinite(obj.boxSize) && obj.boxSize > 0 ? obj.boxSize * toKpc : 400;
    const losParcels: LosParcelPayload[] = this.phaseParcels.slice(0, 256).map((p) => ({
      log_nh: p.logNh,
      log_t: p.logT,
      log_z: p.logZ,
      dl_kpc: Math.max(0.5, (p.weight || 0.2) * (boxSizeKpc / Math.max(24, this.phaseParcels.length))),
      v_los_kms: p.vLosKms ?? 0,
      v_r_kms: p.vLosKms ?? 0,
      b_mag_ug: 0.5,
      radius_kpc: boxSizeKpc * 0.25,
    }));
    return {
      objectId: obj.id,
      scale: obj.scale,
      suite: obj.suite,
      boxSizeKpc,
      losParcels: losParcels.length > 0 ? losParcels : undefined,
    };
  }

  pinCurrentAsReference(): PinnedComparisonRef | null {
    const u = this.lastUpdate;
    if (!u) return null;

    const obj = u.state.activeObject;
    const bounds = getPhysicalRayBounds(obj);
    const physB = Math.max(0, Math.min(bounds.maxImpact, u.state.ray.impactB * bounds.halfBox));
    const bKpc =
      u.activeHosted && Number.isFinite(u.activeHosted.bKpc)
        ? u.activeHosted.bKpc
        : physB * bounds.toKpc;
    const rayLabel = u.activeHosted?.sid
      ? u.activeHosted.sid
      : `b=${formatPhysicalLength(physB, bounds.unit, true)}`;

    const catalogEntries = this.activeCatalog ? [...this.activeCatalog.entries] : [];
    const fallbackRadial =
      catalogEntries.length === 0 && this.radialPoints.length > 0
        ? {
            ion: this.selectedIon,
            points: this.radialPoints.map((p) => ({ ...p })),
          }
        : undefined;

    const ref: PinnedComparisonRef = {
      id: obj.id,
      label: obj.name,
      suite: obj.suite,
      scale: obj.scale,
      bKpc,
      rayLabel,
      catalog: catalogEntries,
      spectrum: u.spectra.length > 0 ? cloneIonSpectra(u.spectra) : null,
      pinnedAt: Date.now(),
      unit: bounds.unit,
      object: { ...obj },
      fallbackRadial,
    };

    setPinnedRef(ref);
    if (catalogEntries.length === 0) {
      this.hydrateCatalogForRef(ref, obj);
    }
    return ref;
  }

  clearReference(): void {
    clearPinnedRef();
  }

  /**
   * Sync the active analysis ion from external views (e.g. Spectra selection or Ion Zoom).
   * Gracefully normalizes strings like 'CIV 1548', 'CIV_1548', 'C IV', or 'CIV'.
   */
  setSelectedIon(ionName: string): boolean {
    const next = normalizeAnalysisIonKey(ionName);
    if (!next || !ION_OPTION_MAP.has(next)) return false;

    if (this.selectedIon === next) {
      if (this.ionSelect && this.ionSelect.value !== next) {
        this.ionSelect.value = next;
      }
      return true;
    }

    this.selectedIon = next;
    this.fcThreshold = this.fcThresholds.get(next) ?? DEFAULT_FC_THRESH[next];
    if (this.ionSelect) {
      this.ionSelect.value = next;
    }
    this.hoveredRadialIdx = null;
    this.hoveredFcBinIdx = null;
    this.hoveredIonIonIdx = null;
    this.hideTooltip();
    this.rebuildRadialPoints();
    this.ensureCloudyLocusLoaded();
    this.ensureCloudyRatioLoaded();
    if (this.isVisible) {
      this.draw();
    }
    return true;
  }

  private emitPhaseVelocityHighlight(parcel: PhaseParcelPoint): void {
    const vLosKms = Number.isFinite(parcel.vLosKms) ? Number(parcel.vLosKms.toFixed(2)) : 0;
    const sig = `${vLosKms}|${this.selectedIon}|${parcel.logT.toFixed(2)}|${parcel.logNh.toFixed(2)}`;
    if (this.lastPhaseHighlightSig === sig) return;
    this.lastPhaseHighlightSig = sig;
    window.dispatchEvent(
      new CustomEvent('cgs:highlight-velocity', {
        detail: {
          vLosKms,
          v_kms: vLosKms,
          active: true,
          ion: this.selectedIon,
          source: 'phase-diagram',
          logT: Number(parcel.logT.toFixed(2)),
          logNh: Number(parcel.logNh.toFixed(2)),
          logZ: Number(parcel.logZ.toFixed(2)),
        },
      }),
    );
  }

  private clearPhaseVelocityHighlight(): void {
    if (this.lastPhaseHighlightSig === null) return;
    this.lastPhaseHighlightSig = null;
    window.dispatchEvent(
      new CustomEvent('cgs:highlight-velocity', {
        detail: {
          vLosKms: null,
          v_kms: null,
          active: false,
          clear: true,
          source: 'phase-diagram',
        },
      }),
    );
  }

  getActiveCatalogEntries(): HostedSightlineEntry[] {
    return this.activeCatalog ? [...this.activeCatalog.entries] : [];
  }

  getSelectedCloudyModel(): CloudyModelId {
    return this.selectedCloudyModel;
  }

  setSelectedCloudyModel(model: CloudyModelId): boolean {
    const nextModel = normalizeCloudyModelId(model);
    if (nextModel === this.selectedCloudyModel) return false;
    this.selectedCloudyModel = nextModel;
    if (this.cloudyModelSelect) {
      this.cloudyModelSelect.value = nextModel;
    }
    this.syncCloudyToggleUi();
    this.ensureCloudyLocusLoaded();
    this.ensureCloudyRatioLoaded();
    this.draw();
    return true;
  }

  /**
   * Inject a Rayon-parallel local simulation sightline survey catalog into AnalysisView,
   * immediately populating Radial & Phase, Covering & Ratios, Azimuthal, and Halo Ensemble export.
   */
  setLocalSurveyCatalog(
    objectId: string,
    catalog: HostedCatalog | null,
    meta?: { nRays: number; elapsedMs: number; model: string } | null,
  ): void {
    this.localSurveyObjectId = catalog ? objectId : null;
    this.localSurveyCatalog = catalog;
    this.localSurveyMeta = catalog && meta ? meta : null;
    if (this.lastUpdate && this.lastUpdate.state.activeObject.id === objectId) {
      this.activeCatalog = catalog;
      this.activeCatalogBaseUrl = null;
      this.azimuthalResultKey = null;
      this.azimuthalResult = null;
      this.rebuildRadialPoints();
      if (this.analysisMode === 'azimuthal') {
        this.refreshAzimuthalProfile();
      } else if (this.analysisMode === 'fc-ion') {
        this.rebuildIonIonPoints();
        this.ensureCloudyRatioLoaded();
      }
      this.draw();
    }
  }

  /**
   * Expose the active halo's full sightline catalog as flat CSV-ready rows
   * (used by ExportModal's Export Catalog CSV action).
   */
  getCatalogExportRows(): Array<Record<string, string | number>> {
    const u = this.lastUpdate;
    const obj = u?.state.activeObject ?? null;
    const baseUrl = obj ? resolveHostedBaseUrl(obj) : null;
    const catalog = this.activeCatalog ?? (baseUrl ? catalogCache.get(baseUrl) ?? null : null);
    const activeSid = this.optimisticSid ?? u?.activeHosted?.sid ?? null;

    const rawZ =
      catalog?.galaxy?.redshift ??
      obj?.redshift ??
      0;
    const zVal = Number.isFinite(rawZ) ? Number(rawZ.toFixed(4)) : 0;
    const r200Kpc =
      (catalog?.galaxy?.R200c_kpc && catalog.galaxy.R200c_kpc > 0 ? catalog.galaxy.R200c_kpc : null) ??
      (obj?.r200c && obj.r200c > 0 ? obj.r200c : null);

    if (catalog && catalog.entries.length > 0) {
      const ionSet = new Set<string>();
      const canonicalKeys = ANALYSIS_IONS.map((opt) => opt.key);
      for (const key of canonicalKeys) {
        if (
          catalog.ions?.includes(key) ||
          catalog.entries.some(
            (e) =>
              (typeof e.logN?.[key] === 'number' && Number.isFinite(e.logN[key])) ||
              (typeof e.logN_aod?.[key] === 'number' && Number.isFinite(e.logN_aod[key])),
          )
        ) {
          ionSet.add(key);
        }
      }
      for (const e of catalog.entries) {
        if (e.logN) {
          for (const k of Object.keys(e.logN)) ionSet.add(k);
        }
        if (e.logN_aod) {
          for (const k of Object.keys(e.logN_aod)) ionSet.add(k);
        }
      }
      const ionKeys = Array.from(ionSet);
      const hasWkms = new Set<string>();
      const hasNcomp = new Set<string>();
      for (const ion of ionKeys) {
        if (catalog.entries.some((e) => typeof e.W_kms?.[ion] === 'number' && Number.isFinite(e.W_kms[ion]))) {
          hasWkms.add(ion);
        }
        if (
          catalog.entries.some(
            (e) =>
              (typeof e.ions?.[ion]?.n_comp === 'number' && Number.isFinite(e.ions[ion].n_comp)) ||
              (typeof e.n_fit?.[ion] === 'number' && Number.isFinite(e.n_fit[ion])),
          )
        ) {
          hasNcomp.add(ion);
        }
      }

      return catalog.entries.map((entry): Record<string, string | number> => {
        const bKpc = Number.isFinite(entry.b_kpc) ? Math.max(0, entry.b_kpc) : 0;
        const az = deriveSightlineAzimuthDeg(entry);
        const inc =
          typeof entry.inclination_deg === 'number' && Number.isFinite(entry.inclination_deg)
            ? entry.inclination_deg
            : orientationToIncDeg(entry.orientation);

        const row: Record<string, string | number> = {
          sightline_id: entry.id,
          object: obj?.name ?? '',
          scale: obj?.scale ?? '',
          suite: obj?.suite ?? catalog.galaxy?.sim ?? '',
          redshift: zVal,
          b_kpc: Number(bKpc.toFixed(3)),
          b_over_r200: r200Kpc ? Number((bKpc / r200Kpc).toFixed(4)) : '',
          azimuth_deg: Number(az.toFixed(2)),
          inclination_deg: Number(inc.toFixed(2)),
          orientation: entry.orientation || 'random',
          v_sys_kms:
            typeof entry.v_sys === 'number' && Number.isFinite(entry.v_sys)
              ? Number(entry.v_sys.toFixed(2))
              : '',
          showcase: entry.showcase || entry.star ? 1 : 0,
          is_active: activeSid !== null && entry.id === activeSid ? 1 : 0,
        };

        for (const ion of ionKeys) {
          const direct = entry.logN?.[ion] ?? entry.logN_aod?.[ion];
          row[`logN_${ion}`] =
            typeof direct === 'number' && Number.isFinite(direct) && direct > 0
              ? Number(direct.toFixed(4))
              : '';
          if (hasWkms.has(ion)) {
            const wVal = entry.W_kms?.[ion];
            row[`W_kms_${ion}`] =
              typeof wVal === 'number' && Number.isFinite(wVal) ? Number(wVal.toFixed(2)) : '';
          }
          if (hasNcomp.has(ion)) {
            const nc = entry.ions?.[ion]?.n_comp ?? entry.n_fit?.[ion];
            row[`n_comp_${ion}`] = typeof nc === 'number' && Number.isFinite(nc) ? nc : '';
          }
        }
        return row;
      });
    }

    if (this.radialPoints.length > 0 && obj) {
      return this.radialPoints.map((pt): Record<string, string | number> => ({
        sightline_id: pt.id,
        object: obj.name,
        scale: obj.scale,
        suite: obj.suite,
        redshift: zVal,
        b_kpc: Number(pt.bKpc.toFixed(3)),
        b_over_r200: r200Kpc ? Number((pt.bKpc / r200Kpc).toFixed(4)) : '',
        azimuth_deg: Number(pt.azimuthDeg.toFixed(2)),
        inclination_deg: Number(pt.inclinationDeg.toFixed(2)),
        orientation: pt.orientation,
        showcase: pt.isStarred ? 1 : 0,
        is_active: pt.isActive ? 1 : 0,
        [`logN_${this.selectedIon}`]: Number(pt.logN.toFixed(4)),
        [`n_comp_${this.selectedIon}`]: pt.nComp,
      }));
    }

    if (u && obj) {
      const bounds = getPhysicalRayBounds(obj);
      const bPhys = Math.max(0, Math.min(bounds.maxImpact, u.state.ray.impactB * bounds.halfBox));
      const bKpc =
        u.activeHosted && Number.isFinite(u.activeHosted.bKpc)
          ? u.activeHosted.bKpc
          : bPhys * bounds.toKpc;
      const row: Record<string, string | number> = {
        sightline_id: u.activeHosted?.sid ?? 'active-ray',
        object: obj.name,
        scale: obj.scale,
        suite: obj.suite,
        redshift: zVal,
        b_kpc: Number(bKpc.toFixed(3)),
        b_over_r200: r200Kpc ? Number((bKpc / r200Kpc).toFixed(4)) : '',
        azimuth_deg: Number(u.state.ray.azimuthDeg.toFixed(2)),
        inclination_deg: Number(u.state.ray.inclinationDeg.toFixed(2)),
        orientation: u.activeHosted?.orientation ?? 'custom',
        showcase: 0,
        is_active: 1,
      };
      for (const spec of u.spectra) {
        const ionKey = normalizeCloudyIonKey(spec.label || spec.ionId);
        row[`logN_${ionKey}`] =
          Number.isFinite(spec.logNTotal) && spec.logNTotal > 0
            ? Number(spec.logNTotal.toFixed(4))
            : '';
      }
      return [row];
    }

    return [];
  }

  hydrateCatalogForRef(ref: PinnedComparisonRef, object: CosmicObject): void {
    if (ref.catalog.length > 0) return;
    const baseUrl = resolveHostedBaseUrl(object);
    if (!baseUrl) return;
    const expectedTs = ref.pinnedAt;
    void fetchCatalogCached(baseUrl)
      .then((cat) => {
        if (!cat || cat.entries.length === 0) return;
        patchPinnedRef(expectedTs, { catalog: [...cat.entries] });
      })
      .catch(() => {
        // ignore offline / aborted catalog fetch
      });
  }

  private syncComparisonUi(): void {
    if (!this.comparePinBtn || !this.compareClearBtn) return;
    const ref = this.pinnedRef;
    const isLight = this.lastUpdate?.state.theme === 'light';
    const isSameObj = Boolean(ref && this.lastUpdate && ref.id === this.lastUpdate.state.activeObject.id);

    this.comparePinBtn.classList.toggle('active', isSameObj);
    this.comparePinBtn.dataset.tip = ref
      ? `Replace pinned reference (${ref.label}) with current galaxy & sightline`
      : 'Pin current galaxy & sightline as comparison reference';

    if (ref) {
      const shortLbl = formatShortCompareLabel(ref.label, undefined, 14);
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
      this.compareClearBtn.dataset.tip = `Comparing against ${ref.label} (${ref.scale}${rayPart}) — click to clear`;
      if (this.compareModesEl) {
        this.compareModesEl.hidden = false;
        this.compareModesSepEl.hidden = false;
        this.compareModesEl.querySelectorAll<HTMLButtonElement>('[data-analysis-compare-mode]').forEach((btn) => {
          const m = btn.dataset.analysisCompareMode as ComparisonViewMode;
          const isAct = m === this.compareMode;
          btn.classList.toggle('active', isAct);
          btn.setAttribute('aria-pressed', String(isAct));
          if (m === 'blink') {
            btn.textContent = isAct ? `Blink (${this.blinkSide === 'active' ? 'A' : 'R'})` : 'Blink';
          }
        });
      }
    } else {
      this.compareClearBtn.hidden = true;
      this.compareClearBtn.style.display = 'none';
      if (this.compareModesEl) {
        this.compareModesEl.hidden = true;
        this.compareModesSepEl.hidden = true;
      }
    }
  }

  private syncCloudyToggleUi(): void {
    const isLight = this.lastUpdate?.state.theme === 'light';
    const modelSpec = CLOUDY_MODEL_SPECS[this.selectedCloudyModel];
    this.el.dataset.activeCloudyModel = modelSpec.id;
    if (this.cloudyModelSelect && this.cloudyModelSelect.value !== modelSpec.id) {
      this.cloudyModelSelect.value = modelSpec.id;
    }
    if (this.cloudyContourToggleBtn && this.cloudyContourDotEl) {
      const on = this.showCloudyContours;
      this.cloudyContourToggleBtn.dataset.tip = `Toggle exact ${modelSpec.badgeLong} ionization fraction (f_ion) contours on T–nH phase diagram`;
      this.cloudyContourToggleBtn.classList.toggle('active', on);
      this.cloudyContourToggleBtn.setAttribute('aria-pressed', on ? 'true' : 'false');
      if (on) {
        this.cloudyContourToggleBtn.style.borderColor = isLight
          ? 'rgba(2, 132, 199, 0.52)'
          : 'rgba(56, 189, 248, 0.52)';
        this.cloudyContourToggleBtn.style.background = isLight
          ? 'rgba(2, 132, 199, 0.11)'
          : 'rgba(56, 189, 248, 0.14)';
        this.cloudyContourToggleBtn.style.color = isLight ? '#075985' : '#bae6fd';
        this.cloudyContourDotEl.style.background = isLight ? '#0284c7' : '#38bdf8';
        this.cloudyContourDotEl.style.opacity = '1';
      } else {
        this.cloudyContourToggleBtn.style.borderColor = '';
        this.cloudyContourToggleBtn.style.background = '';
        this.cloudyContourToggleBtn.style.color = '';
        this.cloudyContourDotEl.style.background = 'var(--text-muted)';
        this.cloudyContourDotEl.style.opacity = '0.45';
      }
    }
    if (this.cloudyRatioToggleBtn && this.cloudyRatioDotEl) {
      const ratioOn = this.showCloudyRatio;
      this.cloudyRatioToggleBtn.dataset.tipTitle = 'CLOUDY Ratio Bands';
      this.cloudyRatioToggleBtn.dataset.tip = `Toggle ${modelSpec.badgeLong} CIE & PIE theoretical ratio bands on Ion–Ion diagnostic.`;
      this.cloudyRatioToggleBtn.classList.toggle('active', ratioOn);
      this.cloudyRatioToggleBtn.setAttribute('aria-pressed', ratioOn ? 'true' : 'false');
      if (ratioOn) {
        this.cloudyRatioToggleBtn.style.borderColor = isLight
          ? 'rgba(15, 118, 110, 0.52)'
          : 'rgba(45, 212, 191, 0.52)';
        this.cloudyRatioToggleBtn.style.background = isLight
          ? 'rgba(15, 118, 110, 0.11)'
          : 'rgba(45, 212, 191, 0.13)';
        this.cloudyRatioToggleBtn.style.color = isLight ? '#115e59' : '#ccfbf1';
        this.cloudyRatioDotEl.style.background = isLight
          ? 'linear-gradient(135deg, #c2410c 50%, #0f766e 50%)'
          : 'linear-gradient(135deg, #fb923c 50%, #2dd4bf 50%)';
        this.cloudyRatioDotEl.style.opacity = '1';
      } else {
        this.cloudyRatioToggleBtn.style.borderColor = '';
        this.cloudyRatioToggleBtn.style.background = '';
        this.cloudyRatioToggleBtn.style.color = '';
        this.cloudyRatioDotEl.style.background = 'var(--text-muted)';
        this.cloudyRatioDotEl.style.opacity = '0.45';
      }
    }
  }

  /**
   * Inject real Rust SALSA Voronoi 1D line-of-sight profile samples directly
   * from an active raycast response (or pass null/empty to revert to derived multiphase profile).
   */
  private lastDopplerEmitSig = '';

  private buildDopplerRayProfile(): {
    parcels: Array<{ s_frac: number; v_los_kms: number; log_nh: number; log_t?: number; weight: number }>;
    sightlineId: string | null;
    source: string;
    vMaxKms: number;
  } | null {
    const src = this.losSamples;
    if (!src || src.length < 2) return null;
    const sMin = src[0].s_kpc;
    const sMax = src[src.length - 1].s_kpc;
    const sSpan = Math.max(1e-6, sMax - sMin);

    let maxLogNh = -99;
    for (let i = 0; i < src.length; i++) {
      if (Number.isFinite(src[i].log_nh) && src[i].log_nh > maxLogNh) {
        maxLogNh = src[i].log_nh;
      }
    }
    const floorLogNh = Math.max(-7.0, maxLogNh - 3.2);
    const denom = Math.max(0.45, maxLogNh - floorLogNh);

    const maxPoints = 128;
    const step = src.length > maxPoints ? Math.ceil(src.length / maxPoints) : 1;
    const parcels: Array<{ s_frac: number; v_los_kms: number; log_nh: number; log_t?: number; weight: number }> = [];

    for (let i = 0; i < src.length; i += step) {
      let pick = src[i];
      if (step > 1) {
        const end = Math.min(src.length, i + step);
        for (let j = i + 1; j < end; j++) {
          if (src[j].isCloudPeak || src[j].log_nh > pick.log_nh) {
            pick = src[j];
          }
        }
      }
      const safeNum = (v: unknown, digits: number, fallback = 0): number =>
        typeof v === 'number' && Number.isFinite(v) ? Number(v.toFixed(digits)) : fallback;
      const rawSFrac = Number.isFinite(pick.s_kpc) ? (pick.s_kpc - sMin) / sSpan : 0;
      const sFrac = Number.isFinite(rawSFrac) ? Math.max(0, Math.min(1, rawSFrac)) : 0;
      const rawRelNh = Number.isFinite(pick.log_nh) ? (pick.log_nh - floorLogNh) / denom : 0;
      const relNh = Number.isFinite(rawRelNh) ? Math.max(0, Math.min(1, rawRelNh)) : 0;
      const weight = Math.max(0, Math.min(1, Math.pow(relNh, 1.35) + (pick.isCloudPeak ? 0.14 : 0)));
      parcels.push({
        s_frac: safeNum(sFrac, 4),
        v_los_kms: safeNum(pick.v_los_kms, 2),
        log_nh: safeNum(pick.log_nh, 3),
        ...(Number.isFinite(pick.log_t) ? { log_t: Number(pick.log_t.toFixed(3)) } : {}),
        weight: safeNum(weight, 4),
      });
    }

    const last = src[src.length - 1];
    if (parcels.length > 0 && parcels[parcels.length - 1].s_frac < 0.995) {
      const safeNum = (v: unknown, digits: number, fallback = 0): number =>
        typeof v === 'number' && Number.isFinite(v) ? Number(v.toFixed(digits)) : fallback;
      const rawRelNh = Number.isFinite(last.log_nh) ? (last.log_nh - floorLogNh) / denom : 0;
      const relNh = Number.isFinite(rawRelNh) ? Math.max(0, Math.min(1, rawRelNh)) : 0;
      const weight = Math.max(0, Math.min(1, Math.pow(relNh, 1.35) + (last.isCloudPeak ? 0.14 : 0)));
      parcels.push({
        s_frac: 1,
        v_los_kms: safeNum(last.v_los_kms, 2),
        log_nh: safeNum(last.log_nh, 3),
        ...(Number.isFinite(last.log_t) ? { log_t: Number(last.log_t.toFixed(3)) } : {}),
        weight: safeNum(weight, 4),
      });
    }

    return {
      parcels,
      sightlineId: this.lastUpdate?.activeHosted?.sid ?? null,
      source: this.losFromSalsa ? 'salsa-los' : 'hosted-los',
      vMaxKms: 250,
    };
  }

  private emitDopplerRayProfile(): void {
    const profile = this.buildDopplerRayProfile();
    if (!profile || profile.parcels.length < 2) return;
    const p = profile.parcels;
    const mid = p[p.length >> 1];
    const sig = `${profile.sightlineId ?? 'custom'}|${profile.source}|${p.length}|${p[0].v_los_kms}|${mid.v_los_kms}|${p[p.length - 1].v_los_kms}`;
    if (sig === this.lastDopplerEmitSig) return;
    this.lastDopplerEmitSig = sig;
    window.dispatchEvent(new CustomEvent('cgs:los-profile-updated', { detail: profile }));
  }

  setLosProfile(
    samples: Array<{
      s_kpc: number;
      log_nh: number;
      log_t: number;
      log_z: number;
      v_los_kms: number;
    }> | null,
  ): void {
    const normalized = normalizeLosProfileSamples(samples);
    if (normalized.length > 0) {
      this.externalLosSamples = normalized;
      this.externalLosRaySig = this.lastUpdate ? this.buildRaySig(this.lastUpdate) : null;
      this.losSamples = normalized;
      this.losFromSalsa = true;
    } else {
      this.externalLosSamples = null;
      this.externalLosRaySig = null;
      this.losFromSalsa = false;
      this.rebuildLosProfile();
    }
    this.hoveredLosIdx = null;
    this.clearLosVelocityHighlight();
    this.syncLosToolbarMeta();
    this.emitDopplerRayProfile();
    if (this.isVisible && this.analysisMode === 'los') {
      this.draw();
    }
  }

  setVisible(visible: boolean): void {
    this.isVisible = visible;
    this.el.hidden = !visible;
    this.profilesPanel.setVisible(visible && this.analysisMode === 'profiles');
    this.syncMapPanel();
    this.mapPanel.setVisible(visible && this.analysisMode === 'map');
    if (visible) {
      if (this.analysisMode === 'map') {
        // MapPanel fetches and draws itself
      } else if (this.analysisMode === 'profiles') {
        if (this.lastUpdate) {
          this.profilesPanel.update({
            object: this.lastUpdate.state.activeObject,
            engineMode: this.lastUpdate.state.engineMode,
            theme: this.lastUpdate.state.theme,
            lastSource: this.lastUpdate.lastSource,
          });
        }
        requestAnimationFrame(() => this.profilesPanel.resize());
      } else {
        this.ensureDataLoaded();
        this.rebuildPlotsData();
        requestAnimationFrame(() => this.resize());
      }
    } else {
      this.hoveredLosIdx = null;
      this.clearLosVelocityHighlight();
      this.clearPhaseVelocityHighlight();
      this.hideTooltip();
    }
  }

  update(payload: AnalysisViewUpdate): void {
    const prevObjId = this.lastUpdate?.state.activeObject.id ?? null;
    const prevRayKey = this.lastUpdate ? this.buildRaySig(this.lastUpdate) : '';
    this.lastUpdate = payload;
    const nextRayKey = this.buildRaySig(payload);

    // Clear optimistic highlight once hosted sightline syncs
    if (this.optimisticSid && payload.activeHosted?.sid === this.optimisticSid) {
      this.optimisticSid = null;
    }

    if (prevObjId !== payload.state.activeObject.id) {
      this.optimisticSid = null;
      this.hoveredRadialIdx = null;
      this.hoveredPhaseIdx = null;
      this.hoveredFcBinIdx = null;
      this.hoveredIonIonIdx = null;
      this.hoveredLosIdx = null;
      this.clearLosVelocityHighlight();
      this.clearPhaseVelocityHighlight();
      this.hideTooltip();
      this.activeCatalog = null;
      this.activeCatalogBaseUrl = null;
    } else if (nextRayKey !== prevRayKey) {
      this.hoveredLosIdx = null;
      this.clearLosVelocityHighlight();
      this.clearPhaseVelocityHighlight();
    }

    // Consume real SALSA Voronoi LOS profile if supplied in update payload
    if (payload.losProfile !== undefined) {
      const normalized = normalizeLosProfileSamples(payload.losProfile);
      if (normalized.length > 0) {
        this.externalLosSamples = normalized;
        this.externalLosRaySig = nextRayKey;
        this.losSamples = normalized;
        this.losFromSalsa = true;
      } else {
        this.externalLosSamples = null;
        this.externalLosRaySig = null;
        this.losFromSalsa = false;
      }
    } else if (nextRayKey !== prevRayKey) {
      if (this.externalLosRaySig !== nextRayKey) {
        this.externalLosSamples = null;
        this.externalLosRaySig = null;
      }
      this.losFromSalsa = false;
    }

    this.syncComparisonUi();
    this.syncCloudyToggleUi();
    this.profilesPanel.update({
      object: payload.state.activeObject,
      engineMode: payload.state.engineMode,
      theme: payload.state.theme,
      lastSource: payload.lastSource,
    });
    this.syncMapPanel();
    if (this.isVisible) {
      if (this.analysisMode === 'map') {
        // MapPanel refreshes from syncMapPanel()
      } else if (this.analysisMode === 'profiles') {
        this.profilesPanel.draw();
      } else {
        this.ensureDataLoaded(nextRayKey !== prevRayKey);
        this.rebuildPlotsData();
        this.draw();
      }
    } else {
      this.rebuildLosProfile();
    }
    this.emitDopplerRayProfile();
  }

  private syncMapPanel(): void {
    const u = this.lastUpdate;
    if (!u) return;
    this.mapPanel.update({
      objectId: u.state.activeObject.id,
      scale: u.state.activeObject.scale,
      lastSource: u.lastSource,
      theme: u.state.theme,
    });
  }

  resize(): void {
    if (!this.isVisible) return;
    if (this.analysisMode === 'map') {
      this.mapPanel.resize();
      return;
    }
    if (this.analysisMode === 'profiles') {
      this.profilesPanel.resize();
      return;
    }
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const rw = this.radialCanvas.clientWidth;
    const rh = this.radialCanvas.clientHeight;
    if (rw > 0 && rh > 0) {
      this.radialCssW = rw;
      this.radialCssH = rh;
      this.radialCanvas.width = Math.round(rw * dpr);
      this.radialCanvas.height = Math.round(rh * dpr);
      this.radialCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    const pw = this.phaseCanvas.clientWidth;
    const ph = this.phaseCanvas.clientHeight;
    if (pw > 0 && ph > 0) {
      this.phaseCssW = pw;
      this.phaseCssH = ph;
      this.phaseCanvas.width = Math.round(pw * dpr);
      this.phaseCanvas.height = Math.round(ph * dpr);
      this.phaseCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    this.gridCssW = this.gridEl.clientWidth;
    this.gridCssH = this.gridEl.clientHeight;
    this.radialOffsetInGrid = null;
    this.phaseOffsetInGrid = null;
    if ((rw > 0 && rh > 0) || (pw > 0 && ph > 0)) {
      this.draw();
    }
  }

  private buildRaySig(u: AnalysisViewUpdate): string {
    const r = u.state.ray;
    return [
      u.state.engineMode,
      u.state.activeObject.id,
      u.activeHosted?.sid ?? '',
      r.impactB.toFixed(4),
      Math.round(r.azimuthDeg),
      Math.round(r.inclinationDeg),
    ].join('|');
  }

  private render(): void {
    const optionsHtml = ANALYSIS_IONS.map(
      (ion) =>
        `<option value="${ion.key}"${ion.key === this.selectedIon ? ' selected' : ''}>${ion.label}</option>`,
    ).join('');
    const optionsXHtml = ANALYSIS_IONS.map(
      (ion) =>
        `<option value="${ion.key}"${ion.key === this.selectedIonX ? ' selected' : ''}>${ion.label}</option>`,
    ).join('');
    const [initMin, initMax] = FC_THRESH_BASE_RANGE[this.selectedIon];

    this.el.innerHTML = `
      <div class="analysis-toolbar" data-slot="analysis-bar">
        <div class="analysis-toolbar-row is-primary">
          <div class="analysis-toolbar-group">
            <div class="segmented" role="tablist" aria-label="Analysis diagnostic mode" data-slot="analysis-mode-tablist">
              <button
                type="button"
                class="segmented-btn active"
                role="tab"
                aria-selected="true"
                tabindex="0"
                data-analysis-mode="radial-phase"
                data-tip-title="Radial Column &amp; T–nₕ Phase"
                data-tip="Plot radial ion column density N_ion(b) alongside the sightline temperature-density phase diagram."
                data-tip-physics="log N(b) [cm⁻²]  |  T [K] vs nₕ [cm⁻³] + CLOUDY f(ion)"
              >Radial &amp; Phase</button>
              <button
                type="button"
                class="segmented-btn"
                role="tab"
                aria-selected="false"
                tabindex="-1"
                data-analysis-mode="fc-ion"
                data-tip-title="Covering Fraction &amp; Ion Ratios"
                data-tip="Compute radial covering fraction fc(&gt;N(thresh)) with Wilson 68% CI and ion-to-ion CIE/PIE diagnostics."
                data-tip-physics="fc(b) = k / n  |  log(N(Y) / N(X)) vs CLOUDY CIE &amp; PIE"
              >Covering &amp; Ratios</button>
              <button
                type="button"
                class="segmented-btn"
                role="tab"
                aria-selected="false"
                tabindex="-1"
                data-analysis-mode="los"
                data-tip-title="1D Line-of-Sight Gas Profile"
                data-tip="Inspect density, temperature, metallicity, and Doppler velocity along the 3D ray path s [kpc]."
                data-tip-physics="nₕ(s), T(s), Z(s), vₗₒₛ(s)  |  Linked to 3D ray parcel"
              >LOS Profile</button>
              <button
                type="button"
                class="segmented-btn"
                role="tab"
                aria-selected="false"
                tabindex="-1"
                data-analysis-mode="azimuthal"
                data-tip-title="Azimuthal CGM Bimodality"
                data-tip="Compare major-axis disk inflows (Φ ≤ 30°) against minor-axis biconical outflows (Φ ≥ 60°)."
                data-tip-physics="Folded galaxy-plane azimuth Φ ∈ [0°, 90°]"
              >Azimuthal</button>
              <button
                type="button"
                class="segmented-btn"
                role="tab"
                aria-selected="false"
                tabindex="-1"
                data-analysis-mode="profiles"
                data-tip-title="3D Thermodynamic Radial Profiles"
                data-tip="Spherical/sector profiles of electron density, T(sl), entropy K(r), precipitation t(cool)/t(ff), and mass flux."
                data-tip-physics="K = kB T nₑ⁻²/³ [keV cm²]  |  Voit+15 t(cool) / t(ff)"
              >Profiles</button>
              <button
                type="button"
                class="segmented-btn"
                role="tab"
                aria-selected="false"
                tabindex="-1"
                data-analysis-mode="map"
                data-tip-title="Field Maps"
                data-tip="Project, slice or max/min-project any gas field from any view."
              >Map</button>
            </div>
          </div>

          <div class="analysis-toolbar-group" style="flex-shrink:1;min-width:0;">
            <button
              type="button"
              class="analysis-chip"
              data-compare-pin
              data-tip-title="Pin Analysis Reference"
              data-tip="Pin the current halo's radial profile and covering fraction to compare across galaxies or suites."
              data-tip-shortcut="P"
            >
              ${iconSvg('pin', 12)}
              <span>Pin Ref</span>
            </button>
            <button
              type="button"
              class="analysis-chip active mono"
              data-compare-clear
              hidden
              style="display:none;max-width:94px;"
              data-tip-title="Clear Pinned Reference"
              data-tip="Remove the reference galaxy overlay from Analysis plots."
              data-tip-shortcut="P"
            >
              <span data-slot="compare-dot" aria-hidden="true" style="width:6px;height:6px;border-radius:50%;flex-shrink:0;"></span>
              <span data-slot="compare-pill-text" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">Ref: —</span>
              <span aria-hidden="true" style="opacity:0.85;font-weight:700;margin-left:1px;">×</span>
            </button>
            <button
              type="button"
              class="analysis-chip"
              data-action="export-png"
              aria-label="Export PNG"
              data-tip-title="Export Analysis Figure (PNG)"
              data-tip="Download the active 2-panel Analysis figure as a crisp 2× Retina PNG."
            >
              ${iconSvg('download', 12)}
              <span>PNG</span>
            </button>
          </div>
        </div>

        <div class="analysis-toolbar-row is-secondary">
          <div class="analysis-toolbar-group">
            <span class="v-sep" data-analysis-compare-sep aria-hidden="true" hidden></span>
            <div
              class="spectra-compare-modes"
              data-analysis-compare-modes
              role="group"
              aria-label="Analysis comparison display mode"
              hidden
            >
              <button type="button" class="spectra-compare-mode-btn active" data-analysis-compare-mode="overlay" aria-pressed="true" data-tip-title="Overlay Comparison" data-tip="Overlay active and reference curves on identical axes.">Overlay</button>
              <span class="v-sep" aria-hidden="true"></span>
              <button type="button" class="spectra-compare-mode-btn" data-analysis-compare-mode="diff" aria-pressed="false" data-tip-title="Differential Profile" data-tip="Show differential profile (Δlog N(b) / Δf_c(b)).">Δ Diff</button>
              <span class="v-sep" aria-hidden="true"></span>
              <button type="button" class="spectra-compare-mode-btn" data-analysis-compare-mode="blink" aria-pressed="false" data-tip-title="Blink Comparison" data-tip="Alternate between active and reference profiles.">Blink</button>
            </div>
            <label class="analysis-field" data-slot="ion-field" data-tip-title="Primary Analysis Ion" data-tip="Select the primary ion for phase, radial, and covering-fraction diagnostics.">
              <span data-slot="ion-label" hidden>Ion</span>
              <select
                data-slot="ion-select"
                aria-label="Primary analysis ion"
                class="analysis-select mono"
              >${optionsHtml}</select>
            </label>
            <div
              class="segmented"
              role="group"
              aria-label="Phase diagram coloring"
              data-slot="phase-color-group"
            >
              <button
                type="button"
                class="segmented-btn active"
                data-phase-color="metallicity"
                data-tip-title="Color by Gas Metallicity Z"
                data-tip="Shade T–nₕ phase parcels by solar-normalized metallicity to distinguish enriched outflows from pristine inflows."
                data-tip-physics="log₁₀(Z / Z_☉)"
              >${formatMathHtml('Metallicity Z')}</button>
              <button
                type="button"
                class="segmented-btn"
                data-phase-color="phase"
                data-tip-title="Color by Temperature Phase"
                data-tip="Group sightline gas parcels into Cold (T < 10⁴.⁵ K), Warm (10⁴.⁵–10⁵.⁵ K), and Hot (> 10⁵.⁵ K) regimes."
                data-tip-physics="Cold / Warm-Hot / Virial Hot Phases"
              >Temp Phase</button>
              <button
                type="button"
                class="segmented-btn"
                data-phase-color="fion"
                data-tip-title="Color by CLOUDY f(ion)"
                data-tip="Shade parcels by the exact CLOUDY equilibrium ionization fraction for the selected ion."
                data-tip-physics="f(ion)(nₕ, T, z) ∈ [0, 1]"
              >${formatMathHtml('f_ion')}</button>
            </div>
            <button
              type="button"
              class="analysis-chip active mono"
              data-cloudy-contour-toggle
              aria-pressed="true"
              data-tip-title="CLOUDY Ionization Contours"
              data-tip="Overlay 5%, 25%, and 50% peak f(ion) contours from the active CLOUDY photo+collisional ionization grid."
              data-tip-physics="CIE (T-driven) &amp; PIE (nₕ-driven) ionization loci"
            >
              <span data-slot="cloudy-contour-dot" aria-hidden="true" style="width:6.5px;height:6.5px;border-radius:50%;flex-shrink:0;"></span>
              <span>${formatMathHtml('CLOUDY f_ion')}</span>
            </button>

            <label
              class="analysis-field"
              data-slot="fc-thresh-field"
              hidden
              style="display:none;"
              data-tip-title="Detection Threshold"
              data-tip="Column density detection threshold log₁₀(N_thresh / cm⁻²)."
            >
              <span class="mono" style="white-space:nowrap;">${formatMathHtml('log10 N_th')}</span>
              <input
                type="range"
                class="studio-range"
                data-slot="fc-thresh-slider"
                aria-label="Covering fraction log10 N threshold"
                min="${initMin.toFixed(1)}"
                max="${initMax.toFixed(1)}"
                step="0.1"
                value="${this.fcThreshold.toFixed(1)}"
                style="width:66px;flex-shrink:0;"
              />
              <span
                class="mono"
                data-slot="fc-thresh-val"
                style="min-width:28px;color:var(--accent-text);font-weight:600;text-align:right;"
              >${this.fcThreshold.toFixed(1)}</span>
            </label>

            <div
              class="analysis-toolbar-group"
              data-slot="fc-controls"
              hidden
              style="display:none;"
            >
              <label
                class="analysis-field"
                data-tip-title="Ion–Ion X-Axis Ion"
                data-tip="X-axis ion for the Ion-to-Ion column density ratio diagnostic."
              >
                <span>X</span>
                <select
                  data-slot="ion-x-select"
                  aria-label="Ion-Ion X-axis ion"
                  class="analysis-select mono"
                >${optionsXHtml}</select>
              </label>

              <button
                type="button"
                class="analysis-chip active mono"
                data-cloudy-ratio-toggle
                aria-pressed="true"
                data-tip-title="CLOUDY Ratio Bands"
                data-tip="Toggle CLOUDY c17.03 FG11 CIE &amp; PIE theoretical ratio bands on Ion–Ion diagnostic."
              >
                <span data-slot="cloudy-ratio-dot" aria-hidden="true" style="width:6.5px;height:6.5px;border-radius:50%;flex-shrink:0;"></span>
                <span>CLOUDY Ratio</span>
              </button>

              <button
                type="button"
                class="analysis-chip mono"
                data-fc-map-toggle
                aria-pressed="false"
                aria-label="Covering fraction from the full-precision ion column map"
                data-tip-title="Column Map fc"
                data-tip="Dotted curve: f_c(R) from every pixel of a full-precision ion column map of the loaded snapshot, one sightline per pixel."
                data-tip-physics="Needs a snapshot loaded in the local server"
              >
                <span>Map</span>
              </button>
            </div>

            <select
              data-cloudy-model
              aria-label="CLOUDY ionization grid model"
              class="analysis-select analysis-cloudy-model mono"
              data-tip-title="CLOUDY Ionization Grid &amp; UVB"
              data-tip="Switch between CLOUDY c17.03 (FG11 UVB, TNG/THOR baseline) and FG20 approx. (c17.03 table + hand-set offsets)."
              data-tip-physics="Faucher-Giguère 2011 vs 2020 UV Background"
            >
              <option value="c17-fg11"${this.selectedCloudyModel === 'c17-fg11' ? ' selected' : ''}>c17.03 FG11</option>
              <option value="c23-fg20"${this.selectedCloudyModel === 'c23-fg20' ? ' selected' : ''}>FG20 approx.</option>
            </select>
            <span data-slot="obs-picker-slot" style="display:inline-flex;align-items:center;flex-shrink:0;"></span>

            <div
              class="analysis-toolbar-group"
              data-slot="los-controls"
              hidden
              style="display:none;"
            >
              <span
                class="analysis-los-badge mono"
                data-slot="los-source-badge"
                data-tip-title="LOS Profile Provenance"
                data-tip="1D Line-of-Sight profile provenance."
              >
                <span data-slot="los-source-text">Multiphase Sightline Profile</span>
              </span>
              <span
                class="analysis-toolbar-meta mono"
                data-slot="los-ray-meta"
              ></span>
            </div>
          </div>

          <span
            class="analysis-toolbar-meta mono"
            data-slot="ray-count"
          >Loading catalog…</span>
        </div>
      </div>

      <div class="analysis-grid" data-slot="analysis-grid">
        <section class="analysis-panel" data-panel="radial" style="position:relative;">
          <canvas
            class="analysis-canvas"
            data-slot="radial-canvas"
            data-panel="radial"
            data-chart="radial-profile"
            aria-label="Radial N_ion(b) Profile"
          ></canvas>
          <div
            class="obs-scorecard-pill"
            data-slot="obs-scorecard"
            hidden
            style="position:absolute;right:18px;top:36px;z-index:12;"
          ></div>
        </section>
        <section class="analysis-panel" data-panel="phase" style="position:relative;">
          <canvas
            class="analysis-canvas"
            data-slot="phase-canvas"
            data-panel="phase"
            data-chart="phase-diagram"
            aria-label="Sightline T-n_H Phase Diagram"
          ></canvas>
        </section>
        <div
          data-slot="analysis-tooltip"
          class="analysis-tooltip mono"
          aria-hidden="true"
        ></div>
        <div class="spectra-retry-bar" data-analysis-retry-bar role="alert" hidden>
          <span data-slot="analysis-retry-msg">Unable to refresh analysis catalog.</span>
          <button type="button" class="mini-pill-btn" data-analysis-retry>Retry</button>
        </div>
      </div>
      <div class="radial-profiles-host" data-slot="profiles-host" hidden style="display:none;flex:1;min-width:0;min-height:0;flex-direction:column;"></div>
      <div data-slot="map-host" hidden style="display:none;flex:1;min-width:0;min-height:0;flex-direction:column;"></div>
    `;

    this.ionFieldEl = this.el.querySelector('[data-slot="ion-field"]')!;
    this.ionLabelEl = this.el.querySelector('[data-slot="ion-label"]')!;
    this.ionSelect = this.el.querySelector('[data-slot="ion-select"]')!;
    this.ionXSelect = this.el.querySelector('[data-slot="ion-x-select"]')!;
    this.phaseColorGroupEl = this.el.querySelector('[data-slot="phase-color-group"]')!;
    this.cloudyContourToggleBtn = this.el.querySelector('[data-cloudy-contour-toggle]')!;
    this.cloudyContourDotEl = this.el.querySelector('[data-slot="cloudy-contour-dot"]')!;
    this.cloudyRatioToggleBtn = this.el.querySelector('[data-cloudy-ratio-toggle]')!;
    this.cloudyRatioDotEl = this.el.querySelector('[data-slot="cloudy-ratio-dot"]')!;
    this.mapFcToggleBtn = this.el.querySelector('[data-fc-map-toggle]')!;
    this.cloudyModelSelect = this.el.querySelector('[data-cloudy-model]')!;
    this.fcThreshFieldEl = this.el.querySelector('[data-slot="fc-thresh-field"]')!;
    this.fcControlsGroupEl = this.el.querySelector('[data-slot="fc-controls"]')!;
    this.fcThreshSlider = this.el.querySelector('[data-slot="fc-thresh-slider"]')!;
    this.fcThreshValEl = this.el.querySelector('[data-slot="fc-thresh-val"]')!;
    this.losControlsGroupEl = this.el.querySelector('[data-slot="los-controls"]')!;
    this.losSourceBadgeEl = this.el.querySelector('[data-slot="los-source-badge"]')!;
    this.losSourceTextEl = this.el.querySelector('[data-slot="los-source-text"]')!;
    this.losRayMetaEl = this.el.querySelector('[data-slot="los-ray-meta"]')!;
    this.countPillEl = this.el.querySelector('[data-slot="ray-count"]')!;
    this.comparePinBtn = this.el.querySelector('[data-compare-pin]')!;
    this.compareClearBtn = this.el.querySelector('[data-compare-clear]')!;
    this.compareModesEl = this.el.querySelector('[data-analysis-compare-modes]')!;
    this.compareModesSepEl = this.el.querySelector('[data-analysis-compare-sep]')!;
    this.analysisRetryBarEl = this.el.querySelector('[data-analysis-retry-bar]')!;
    this.analysisRetryMsgEl = this.el.querySelector('[data-slot="analysis-retry-msg"]')!;
    this.compareModesEl
      .querySelectorAll<HTMLButtonElement>('[data-analysis-compare-mode]')
      .forEach((btn) => {
        btn.addEventListener('click', () => {
          const mode = btn.dataset.analysisCompareMode as ComparisonViewMode;
          if (mode === 'blink' && this.compareMode === 'blink') {
            toggleBlinkSide();
            uisfx.play('click');
          } else {
            setCompareMode(mode);
            uisfx.play('select');
          }
        });
      });
    this.el.querySelector<HTMLButtonElement>('[data-analysis-retry]')?.addEventListener('click', () => {
      this.analysisRetryBarEl.hidden = true;
      this.activeCatalogBaseUrl = null;
      uisfx.play('click');
      this.ensureDataLoaded(true);
    });
    this.compareDotEl = this.el.querySelector('[data-slot="compare-dot"]')!;
    this.comparePillTextEl = this.el.querySelector('[data-slot="compare-pill-text"]')!;
    this.gridEl = this.el.querySelector('[data-slot="analysis-grid"]')!;
    this.radialCanvas = this.el.querySelector('[data-slot="radial-canvas"]')!;
    this.radialCtx = this.radialCanvas.getContext('2d')!;
    this.phaseCanvas = this.el.querySelector('[data-slot="phase-canvas"]')!;
    this.phaseCtx = this.phaseCanvas.getContext('2d')!;
    this.tooltipEl = this.el.querySelector('[data-slot="analysis-tooltip"]')!;
    this.secondaryToolbarRowEl = this.el.querySelector('.analysis-toolbar-row.is-secondary')!;
    this.profilesHostEl = this.el.querySelector('[data-slot="profiles-host"]')!;
    this.profilesPanel = new RadialProfilesPanel();
    this.profilesHostEl.appendChild(this.profilesPanel.el);
    this.mapHostEl = this.el.querySelector('[data-slot="map-host"]')!;
    this.mapPanel = new MapPanel();
    this.mapHostEl.appendChild(this.mapPanel.el);
    this.obsScorecardEl = this.el.querySelector('[data-slot="obs-scorecard"]')!;
    this.obsPicker = new ObsOverlayPicker({
      label: 'Obs Overlay',
      domains: ['cgm_radial', 'cgm_covering'],
      defaultUploadDomain: 'cgm_radial',
      showSubsamplePills: true,
      onChange: (sel) => {
        this.activeObsSurvey = sel.survey;
        this.activeObsSubSample = sel.subSample;
        this.activeObsCrossmatch = null;
        this.obsCrossmatchKey = null;
        this.hoveredObsPoint = null;
        if (!sel.survey) {
          this.obsCrossmatchAbort?.abort();
          renderScorecardIntoElement(this.obsScorecardEl, null);
        } else {
          this.refreshObsCrossmatch();
        }
        this.draw();
      },
    });
    this.el.querySelector('[data-slot="obs-picker-slot"]')?.appendChild(this.obsPicker.btnEl);

    // Wave 39A: GlueViz Linked Brush & Subset Pill Tray + Interactive Phase & Radial Overlays
    this.subsetTray = new SubsetPillTray({
      onExportCsv: () => {
        void selectionStore.exportSubset('csv', this.buildSelectionEvalContext());
      },
    });
    const analysisBar = this.el.querySelector('[data-slot="analysis-bar"]');
    analysisBar?.insertAdjacentElement('afterend', this.subsetTray.el);

    const phasePanelEl = this.el.querySelector<HTMLElement>('section[data-panel="phase"]');
    if (phasePanelEl) {
      this.phaseBrushOverlay = new BrushOverlay({
        hostEl: phasePanelEl,
        xField: 'log10_nh',
        yField: 'log10_t',
        xLabel: 'log nH',
        yLabel: 'log T',
        getGeometry: () =>
          this.analysisMode === 'radial-phase' && this.phaseCache
            ? {
                rect: this.phaseCache.rect,
                xMin: this.phaseCache.xMin,
                xMax: this.phaseCache.xMax,
                yMin: this.phaseCache.yMin,
                yMax: this.phaseCache.yMax,
              }
            : null,
        onCommitBox: (xMin, xMax, yMin, yMax) => {
          selectionStore.addPredicateBrush(
            {
              kind: 'box2d',
              x_field: 'log10_nh',
              y_field: 'log10_t',
              x_min: xMin,
              x_max: xMax,
              y_min: yMin,
              y_max: yMax,
            },
            { origin: 'phase', context: this.buildSelectionEvalContext() },
          );
        },
        onCommitLasso: (vertices) => {
          selectionStore.addPredicateBrush(
            {
              kind: 'polygon2d',
              x_field: 'log10_nh',
              y_field: 'log10_t',
              vertices,
            },
            { origin: 'phase', context: this.buildSelectionEvalContext() },
          );
        },
      });
    }

    const radialPanelEl = this.el.querySelector<HTMLElement>('section[data-panel="radial"]');
    if (radialPanelEl) {
      this.radialBrushOverlay = new BrushOverlay({
        hostEl: radialPanelEl,
        xField: 'radius_kpc',
        yField: 'log10_nh',
        xLabel: 'b',
        yLabel: 'log N',
        getGeometry: () =>
          this.analysisMode === 'radial-phase' && this.radialCache
            ? {
                rect: this.radialCache.rect,
                xMin: this.radialCache.bMin,
                xMax: this.radialCache.bMax,
                yMin: this.radialCache.yMin,
                yMax: this.radialCache.yMax,
              }
            : null,
        onCommitBox: (xMin, xMax, _yMin, _yMax) => {
          const obj = this.lastUpdate?.state.activeObject ?? store.get().activeObject;
          const toKpc = unitToKpcFactor(obj.unit);
          selectionStore.addPredicateBrush(
            {
              kind: 'range1d',
              field: 'radius_kpc',
              min: xMin * toKpc,
              max: xMax * toKpc,
            },
            { origin: 'radial', context: this.buildSelectionEvalContext() },
          );
        },
        onCommitLasso: (vertices) => {
          const obj = this.lastUpdate?.state.activeObject ?? store.get().activeObject;
          const toKpc = unitToKpcFactor(obj.unit);
          let bLo = Infinity;
          let bHi = -Infinity;
          for (const [vx] of vertices) {
            if (vx < bLo) bLo = vx;
            if (vx > bHi) bHi = vx;
          }
          if (Number.isFinite(bLo) && Number.isFinite(bHi)) {
            selectionStore.addPredicateBrush(
              {
                kind: 'range1d',
                field: 'radius_kpc',
                min: bLo * toKpc,
                max: bHi * toKpc,
              },
              { origin: 'radial', context: this.buildSelectionEvalContext() },
            );
          }
        },
      });
    }
  }

  private syncToolbarForMode(): void {
    const isFc = this.analysisMode === 'fc-ion';
    const isLos = this.analysisMode === 'los';
    const isAz = this.analysisMode === 'azimuthal';
    const isProfiles = this.analysisMode === 'profiles';
    const isRadial = this.analysisMode === 'radial-phase';

    const isMap = this.analysisMode === 'map';
    const isPanel = isProfiles || isMap;

    this.gridEl.dataset.mode = this.analysisMode;
    this.gridEl.hidden = isPanel;
    this.gridEl.style.display = isPanel ? 'none' : '';
    this.secondaryToolbarRowEl.hidden = isPanel;
    this.secondaryToolbarRowEl.style.display = isPanel ? 'none' : '';
    this.profilesHostEl.hidden = !isProfiles;
    this.profilesHostEl.style.display = isProfiles ? 'flex' : 'none';
    this.profilesPanel.setVisible(this.isVisible && isProfiles);
    this.mapHostEl.hidden = !isMap;
    this.mapHostEl.style.display = isMap ? 'flex' : 'none';
    this.mapPanel.setVisible(this.isVisible && isMap);

    syncRovingTablistState(
      Array.from(this.el.querySelectorAll<HTMLButtonElement>('[data-analysis-mode]')),
      (b) => b.dataset.analysisMode === this.analysisMode,
    );
    this.ionFieldEl.hidden = isLos;
    this.ionFieldEl.style.display = isLos ? 'none' : 'inline-flex';
    this.ionLabelEl.textContent = isFc ? 'Y' : '';
    this.ionLabelEl.hidden = !isFc;

    this.fcThreshFieldEl.hidden = !(isFc || isAz);
    this.fcThreshFieldEl.style.display = isFc || isAz ? 'inline-flex' : 'none';
    this.fcControlsGroupEl.hidden = !isFc;
    this.fcControlsGroupEl.style.display = isFc ? 'inline-flex' : 'none';
    this.phaseColorGroupEl.hidden = !isRadial;
    this.phaseColorGroupEl.style.display = isRadial ? 'inline-flex' : 'none';
    this.cloudyContourToggleBtn.hidden = !isRadial;
    this.cloudyContourToggleBtn.style.display = isRadial ? 'inline-flex' : 'none';
    if (this.subsetTray) {
      this.subsetTray.el.hidden = !isRadial;
    }
    this.cloudyModelSelect.hidden = isLos || isAz;
    this.cloudyModelSelect.style.display = isLos || isAz ? 'none' : 'inline-block';
    this.losControlsGroupEl.hidden = !isLos;
    this.losControlsGroupEl.style.display = isLos ? 'inline-flex' : 'none';
    const showObs = isRadial || isFc || isAz;
    this.obsPicker.btnEl.hidden = !showObs;
    this.obsPicker.btnEl.style.display = showObs ? 'inline-flex' : 'none';
    if (!showObs || !this.activeObsSurvey) {
      this.obsScorecardEl.hidden = true;
    } else {
      this.refreshObsCrossmatch();
    }

    this.radialCanvas.dataset.chart = isAz
      ? 'azimuthal-polar-map'
      : isLos
        ? 'los-physical-state'
        : isFc
          ? 'covering-fraction'
          : 'radial-profile';
    this.radialCanvas.setAttribute(
      'aria-label',
      isAz
        ? '2D Polar Sky-Projection Map (b cos theta, b sin theta)'
        : isLos
          ? '1D Sightline Gas State (log n_H and log T vs. Path Length s)'
          : isFc
            ? 'Radial Covering Fraction f_c(b; > N_thresh)'
            : 'Radial N_ion(b) Profile',
    );
    this.phaseCanvas.dataset.chart = isAz
      ? 'azimuthal-profile'
      : isLos
        ? 'los-kinematics'
        : isFc
          ? 'ion-ion-diagnostic'
          : 'phase-diagram';
    this.phaseCanvas.setAttribute(
      'aria-label',
      isAz
        ? 'Azimuthal Bimodality Profile log N(Phi) and Covering Fraction f_c(Phi)'
        : isLos
          ? '1D Sightline Kinematics (v_los vs. Path Length s colored by Metallicity)'
          : isFc
            ? 'Ion-to-Ion Column Density Diagnostic'
            : 'Sightline T-n_H Phase Diagram',
    );
    this.syncLosToolbarMeta();
  }

  private syncThresholdSliderBounds(): void {
    const [baseMin, baseMax] = FC_THRESH_BASE_RANGE[this.selectedIon];
    let minVal = baseMin;
    let maxVal = baseMax;
    if (this.radialPoints.length > 0) {
      let dataLo = Infinity;
      let dataHi = -Infinity;
      for (const pt of this.radialPoints) {
        if (pt.logN < dataLo) dataLo = pt.logN;
        if (pt.logN > dataHi) dataHi = pt.logN;
      }
      if (Number.isFinite(dataLo) && Number.isFinite(dataHi)) {
        minVal = Math.min(minVal, Math.floor((dataLo - 0.3) * 2) / 2);
        maxVal = Math.max(maxVal, Math.ceil((dataHi + 0.3) * 2) / 2);
      }
    }
    this.fcThreshold = Math.max(minVal, Math.min(maxVal, Number(this.fcThreshold.toFixed(1))));
    this.fcThreshSlider.min = minVal.toFixed(1);
    this.fcThreshSlider.max = maxVal.toFixed(1);
    this.fcThreshSlider.value = this.fcThreshold.toFixed(1);
    this.fcThreshValEl.textContent = this.fcThreshold.toFixed(1);
  }

  private bindEvents(): void {
    bindRovingTablist(
      this.el.querySelector<HTMLElement>('[data-slot="analysis-mode-tablist"]'),
      '[data-analysis-mode]',
    );
    this.el.querySelectorAll<HTMLButtonElement>('[data-analysis-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const rawMode = btn.dataset.analysisMode;
        const mode: AnalysisSubMode =
          rawMode === 'map'
            ? 'map'
            : rawMode === 'profiles'
            ? 'profiles'
            : rawMode === 'azimuthal'
              ? 'azimuthal'
              : rawMode === 'fc-ion'
                ? 'fc-ion'
                : rawMode === 'los'
                  ? 'los'
                  : 'radial-phase';
        if (mode === this.analysisMode) return;
        uisfx.play('select');
        this.analysisMode = mode;
        this.hoveredRadialIdx = null;
        this.hoveredPhaseIdx = null;
        this.hoveredFcBinIdx = null;
        this.hoveredIonIonIdx = null;
        this.hoveredLosIdx = null;
        this.hoveredAzPolarIdx = null;
        this.hoveredAzBinIdx = null;
        this.clearLosVelocityHighlight();
        this.clearPhaseVelocityHighlight();
        this.radialCanvas.style.cursor = 'default';
        this.phaseCanvas.style.cursor = 'default';
        this.hideTooltip();
        this.syncToolbarForMode();
        this.syncThresholdSliderBounds();
        if (mode === 'map') return;
        if (mode === 'profiles') {
          if (this.lastUpdate) {
            this.profilesPanel.update({
              object: this.lastUpdate.state.activeObject,
              engineMode: this.lastUpdate.state.engineMode,
              theme: this.lastUpdate.state.theme,
              lastSource: this.lastUpdate.lastSource,
            });
          }
          requestAnimationFrame(() => this.profilesPanel.resize());
          return;
        }
        if (mode === 'azimuthal') {
          this.refreshAzimuthalProfile();
        } else if (mode === 'fc-ion') {
          this.rebuildIonIonPoints();
          this.ensureCloudyRatioLoaded();
        } else if (mode === 'los') {
          this.rebuildLosProfile();
        } else {
          this.ensureCloudyLocusLoaded();
        }
        requestAnimationFrame(() => this.resize());
      });
    });

    this.ionSelect.addEventListener('change', () => {
      const next = this.ionSelect.value as AnalysisIonKey;
      if (ION_OPTION_MAP.has(next)) {
        uisfx.play('select');
        this.selectedIon = next;
        this.fcThreshold = this.fcThresholds.get(next) ?? DEFAULT_FC_THRESH[next];
        this.hoveredRadialIdx = null;
        this.hoveredFcBinIdx = null;
        this.hoveredIonIonIdx = null;
        this.hoveredAzPolarIdx = null;
        this.hoveredAzBinIdx = null;
        this.hideTooltip();
        this.rebuildRadialPoints();
        if (this.analysisMode === 'azimuthal') {
          this.refreshAzimuthalProfile();
        }
        this.ensureCloudyLocusLoaded();
        this.ensureCloudyRatioLoaded();
        this.ensureMapFcLoaded();
        this.refreshObsCrossmatch();
        this.draw();
      }
    });

    this.ionXSelect.addEventListener('change', () => {
      const next = this.ionXSelect.value as AnalysisIonKey;
      if (ION_OPTION_MAP.has(next)) {
        uisfx.play('select');
        this.selectedIonX = next;
        this.hoveredIonIonIdx = null;
        this.hideTooltip();
        this.rebuildIonIonPoints();
        this.ensureCloudyRatioLoaded();
        this.draw();
      }
    });

    this.fcSliderScheduler = createRafScheduler(() => {
      if (this.analysisMode === 'azimuthal') {
        this.refreshAzimuthalProfile();
      }
      this.ensureMapFcLoaded();
      this.refreshObsCrossmatch();
      this.draw();
    });

    this.fcThreshSlider.addEventListener('input', () => {
      const val = Number(this.fcThreshSlider.value);
      if (!Number.isFinite(val)) return;
      this.fcThreshold = val;
      this.fcThresholds.set(this.selectedIon, val);
      this.fcThreshValEl.textContent = val.toFixed(1);
      this.hoveredFcBinIdx = null;
      this.hoveredAzBinIdx = null;
      this.hideTooltip();
      this.fcSliderScheduler.schedule();
    });

    this.mapFcToggleBtn.addEventListener('click', () => {
      uisfx.play('select');
      this.showMapFc = !this.showMapFc;
      // Re-enabling retries a request that failed or was dropped.
      if (this.showMapFc && this.mapFcStatsKey !== this.currentMapFcKey()) this.mapFcRequestKey = '';
      this.mapFcToggleBtn.classList.toggle('active', this.showMapFc);
      this.mapFcToggleBtn.setAttribute('aria-pressed', this.showMapFc ? 'true' : 'false');
      this.ensureMapFcLoaded();
      this.draw();
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-phase-color]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const rawMode = btn.dataset.phaseColor;
        const mode: AnalysisPhaseColorMode =
          rawMode === 'phase' ? 'phase' : rawMode === 'fion' ? 'fion' : 'metallicity';
        if (mode !== this.phaseColorMode) uisfx.play('select');
        this.phaseColorMode = mode;
        this.el.querySelectorAll<HTMLButtonElement>('[data-phase-color]').forEach((b) => {
          b.classList.toggle('active', b.dataset.phaseColor === mode);
        });
        if (mode === 'fion') {
          this.ensureCloudyLocusLoaded();
        }
        this.draw();
      });
    });

    this.cloudyContourToggleBtn.addEventListener('click', () => {
      uisfx.play('select');
      this.showCloudyContours = !this.showCloudyContours;
      this.syncCloudyToggleUi();
      if (this.showCloudyContours) {
        this.ensureCloudyLocusLoaded();
      }
      this.draw();
    });

    this.cloudyRatioToggleBtn.addEventListener('click', () => {
      uisfx.play('select');
      this.showCloudyRatio = !this.showCloudyRatio;
      this.syncCloudyToggleUi();
      if (this.showCloudyRatio) {
        this.ensureCloudyRatioLoaded();
      }
      this.draw();
    });

    this.cloudyModelSelect.addEventListener('change', () => {
      const nextModel = normalizeCloudyModelId(this.cloudyModelSelect.value);
      if (nextModel === this.selectedCloudyModel) return;
      uisfx.play('select');
      this.selectedCloudyModel = nextModel;
      this.syncCloudyToggleUi();
      this.ensureCloudyLocusLoaded();
      this.ensureCloudyRatioLoaded();
      this.draw();
      this.callbacks.onCloudyModelChange?.(nextModel);
    });

    this.comparePinBtn.addEventListener('click', () => {
      uisfx.play('select');
      this.pinCurrentAsReference();
    });

    this.compareClearBtn.addEventListener('click', () => {
      uisfx.play('click');
      this.clearReference();
    });

    this.el.querySelector('[data-action="export-png"]')?.addEventListener('click', () => {
      uisfx.play('click');
      this.exportPng2x();
    });

    this.radialMoveScheduler = createRafScheduler(() => {
      const e = this.pendingRadialMoveEv;
      this.pendingRadialMoveEv = null;
      if (!e) return;
      if (this.analysisMode === 'azimuthal') {
        this.handleAzPolarPointerMove(e);
      } else if (this.analysisMode === 'los') {
        this.handleLosPointerMove(e, this.radialCanvas);
      } else if (this.analysisMode === 'fc-ion') {
        this.handleFcPointerMove(e);
      } else {
        this.handleRadialPointerMove(e);
      }
    });

    this.radialCanvas.addEventListener('pointermove', (e) => {
      this.pendingRadialMoveEv = e;
      this.radialMoveScheduler.schedule();
    });
    this.radialCanvas.addEventListener('pointerleave', () => {
      this.radialMoveScheduler.cancel();
      this.pendingRadialMoveEv = null;
      const hadHover =
        this.hoveredRadialIdx !== null ||
        this.hoveredFcBinIdx !== null ||
        this.hoveredLosIdx !== null ||
        this.hoveredAzPolarIdx !== null;
      this.hoveredRadialIdx = null;
      this.hoveredFcBinIdx = null;
      this.hoveredAzPolarIdx = null;
      const wasLos = this.hoveredLosIdx !== null;
      if (wasLos) {
        this.hoveredLosIdx = null;
        this.clearLosVelocityHighlight();
      }
      this.radialCanvas.style.cursor = 'default';
      if (hadHover) {
        this.hideTooltip();
        this.draw(wasLos ? 'both' : 'radial');
      }
    });
    this.radialCanvas.addEventListener('click', (e) => {
      if (this.analysisMode === 'azimuthal') {
        this.handleAzPolarClick(e);
      } else if (this.analysisMode === 'radial-phase') {
        this.handleRadialClick(e);
      }
    });

    this.phaseMoveScheduler = createRafScheduler(() => {
      const e = this.pendingPhaseMoveEv;
      this.pendingPhaseMoveEv = null;
      if (!e) return;
      if (this.analysisMode === 'azimuthal') {
        this.handleAzProfilePointerMove(e);
      } else if (this.analysisMode === 'los') {
        this.handleLosPointerMove(e, this.phaseCanvas);
      } else if (this.analysisMode === 'fc-ion') {
        this.handleIonIonPointerMove(e);
      } else {
        this.handlePhasePointerMove(e);
      }
    });

    this.phaseCanvas.addEventListener('pointermove', (e) => {
      this.pendingPhaseMoveEv = e;
      this.phaseMoveScheduler.schedule();
    });
    this.phaseCanvas.addEventListener('pointerleave', () => {
      this.phaseMoveScheduler.cancel();
      this.pendingPhaseMoveEv = null;
      const hadHover =
        this.hoveredPhaseIdx !== null ||
        this.hoveredIonIonIdx !== null ||
        this.hoveredLosIdx !== null ||
        this.hoveredAzBinIdx !== null;
      this.hoveredPhaseIdx = null;
      this.hoveredIonIonIdx = null;
      this.hoveredAzBinIdx = null;
      const wasLos = this.hoveredLosIdx !== null;
      if (wasLos) {
        this.hoveredLosIdx = null;
        this.clearLosVelocityHighlight();
      }
      this.clearPhaseVelocityHighlight();
      this.phaseCanvas.style.cursor = 'default';
      if (hadHover) {
        this.hideTooltip();
        this.draw(wasLos ? 'both' : 'phase');
      }
    });
    this.phaseCanvas.addEventListener('mouseleave', () => {
      this.clearPhaseVelocityHighlight();
    });
    this.phaseCanvas.addEventListener('click', (e) => {
      if (this.analysisMode === 'fc-ion') {
        this.handleIonIonClick(e);
      }
    });
  }

  private getActiveRedshift(): number {
    const catZ = this.activeCatalog?.galaxy?.redshift;
    if (typeof catZ === 'number' && Number.isFinite(catZ) && catZ >= 0) return catZ;
    const objZ = this.lastUpdate?.state.activeObject.redshift;
    if (typeof objZ === 'number' && Number.isFinite(objZ) && objZ >= 0) return objZ;
    return 0;
  }

  private needsCloudyLocus(): boolean {
    return this.showCloudyContours || this.phaseColorMode === 'fion';
  }

  private ensureCloudyLocusLoaded(): void {
    if (!this.lastUpdate) return;
    const normIon = normalizeCloudyIonKey(this.selectedIon);
    const z = this.getActiveRedshift();
    const zKey = Math.max(0, Number.isFinite(z) ? z : 0).toFixed(3);
    const modelId = this.selectedCloudyModel;
    const reqKey = `${normIon}|${zKey}|${modelId}`;

    if (cloudyLocusCache.has(reqKey)) {
      this.activeCloudySlice = cloudyLocusCache.get(reqKey) ?? null;
      this.activeCloudySliceKey = reqKey;
      return;
    }

    if (!this.needsCloudyLocus()) {
      if (this.activeCloudySliceKey !== reqKey) {
        this.activeCloudySlice = null;
        this.activeCloudySliceKey = null;
      }
      return;
    }

    if (this.activeCloudySliceKey === reqKey && cloudyLocusInFlight.has(reqKey)) {
      return;
    }

    this.activeCloudySlice = null;
    this.activeCloudySliceKey = reqKey;
    this.cloudyAbort?.abort();
    const ctrl = new AbortController();
    this.cloudyAbort = ctrl;

    void fetchCloudyIonLocusCached(normIon, z, modelId, ctrl.signal)
      .then((slice) => {
        if (ctrl.signal.aborted) return;
        if (this.activeCloudySliceKey !== reqKey) return;
        this.activeCloudySlice = slice;
        if (this.isVisible && this.needsCloudyLocus()) {
          this.draw();
        }
      })
      .catch(() => {
        // aborted or offline — fail silently without blocking phase diagram
      });
  }

  private ensureCloudyRatioLoaded(): void {
    if (!this.showCloudyRatio || !this.lastUpdate) return;
    const normNum = normalizeCloudyIonKey(this.selectedIon);
    const normDen = normalizeCloudyIonKey(this.selectedIonX);
    if (normNum === normDen) {
      this.cloudyRatioAbort?.abort();
      this.activeCloudyRatio = null;
      this.activeCloudyRatioKey = null;
      return;
    }
    const z = this.getActiveRedshift();
    const zKey = Math.max(0, Number.isFinite(z) ? z : 0).toFixed(3);
    const modelId = this.selectedCloudyModel;
    const reqKey = `${normNum}|${normDen}|${zKey}|${modelId}`;

    if (cloudyRatioCache.has(reqKey)) {
      this.activeCloudyRatio = cloudyRatioCache.get(reqKey) ?? null;
      this.activeCloudyRatioKey = reqKey;
      return;
    }

    if (this.activeCloudyRatioKey === reqKey && cloudyRatioInFlight.has(reqKey)) {
      return;
    }

    this.activeCloudyRatio = null;
    this.activeCloudyRatioKey = reqKey;
    this.cloudyRatioAbort?.abort();
    const ctrl = new AbortController();
    this.cloudyRatioAbort = ctrl;

    void fetchCloudyIonRatioCached(normNum, normDen, z, modelId, ctrl.signal)
      .then((ratio) => {
        if (ctrl.signal.aborted) return;
        if (this.activeCloudyRatioKey !== reqKey) return;
        this.activeCloudyRatio = ratio;
        if (this.isVisible && this.analysisMode === 'fc-ion' && this.showCloudyRatio) {
          this.draw();
        }
      })
      .catch(() => {
        // aborted or offline — fail silently without blocking Ion–Ion diagnostic
      });
  }

  private ensureDataLoaded(rayChanged = false): void {
    const u = this.lastUpdate;
    if (!u) return;

    const obj = u.state.activeObject;
    const baseUrl = resolveHostedBaseUrl(obj);
    if (baseUrl && baseUrl !== this.activeCatalogBaseUrl) {
      this.activeCatalogBaseUrl = baseUrl;
      this.catalogAbort?.abort();
      const ctrl = new AbortController();
      this.catalogAbort = ctrl;
      if (this.radialPoints.length > 0) {
        this.gridEl.style.opacity = '0.55';
        this.gridEl.setAttribute('aria-busy', 'true');
      }
      if (this.analysisRetryBarEl) this.analysisRetryBarEl.hidden = true;
      void fetchCatalogCached(baseUrl, ctrl.signal)
        .then((cat) => {
          if (ctrl.signal.aborted) return;
          if (this.lastUpdate?.state.activeObject.id !== obj.id) return;
          this.activeCatalog = cat;
          this.gridEl.style.opacity = '';
          this.gridEl.removeAttribute('aria-busy');
          this.rebuildRadialPoints();
          this.ensureCloudyLocusLoaded();
          this.ensureCloudyRatioLoaded();
          this.refreshObsCrossmatch();
          this.draw();
        })
        .catch(() => {
          if (ctrl.signal.aborted) return;
          this.gridEl.style.opacity = '';
          this.gridEl.removeAttribute('aria-busy');
          if (this.analysisRetryBarEl && this.analysisRetryMsgEl) {
            this.analysisRetryMsgEl.textContent = 'Catalog fetch failed — click Retry.';
            this.analysisRetryBarEl.hidden = false;
          }
        });
    } else if (!baseUrl) {
      if (this.localSurveyCatalog && this.localSurveyObjectId === obj.id) {
        this.activeCatalog = this.localSurveyCatalog;
        this.activeCatalogBaseUrl = null;
      } else {
        this.activeCatalog = null;
        this.activeCatalogBaseUrl = null;
        this.localSurveyCatalog = null;
        this.localSurveyObjectId = null;
        this.localSurveyMeta = null;
      }
    }

    // Fetch/cache exact CLOUDY c17.03 ionization locus & ion-ratio bands for active ions & redshift
    this.ensureCloudyLocusLoaded();
    if (this.analysisMode === 'fc-ion') {
      this.ensureCloudyRatioLoaded();
    }
    this.ensureMapFcLoaded();

    // For local HDF5 snapshots with live Rust server, fetch real Voronoi cell samples (nH, T, Z, v_los, s)
    const isLocal =
      u.state.engineMode === 'rust-local' ||
      Boolean(obj.hdf5Path) ||
      obj.id.startsWith('native-');
    if (isLocal && (rayChanged || !this.phaseFromRustSamples || (!this.losFromSalsa && !this.externalLosSamples))) {
      void this.fetchRustRaySamples(u);
    } else if (!isLocal) {
      this.phaseFromRustSamples = false;
      if (!this.externalLosSamples) {
        this.losFromSalsa = false;
      }
    }
  }

  private currentMapFcKey(): string {
    const objId = this.lastUpdate?.state.activeObject.id ?? '';
    return `${objId}|${this.selectedIon}|${this.fcThreshold.toFixed(1)}`;
  }

  /** Debounced fetch of pixel f_c(R) from the server's full-precision ion column map. */
  private ensureMapFcLoaded(): void {
    const u = this.lastUpdate;
    const obj = u?.state.activeObject;
    const isLocal =
      !!u &&
      !!obj &&
      (u.state.engineMode === 'rust-local' || Boolean(obj.hdf5Path) || obj.id.startsWith('native-'));
    this.mapFcToggleBtn.disabled = !isLocal;
    const key = this.currentMapFcKey();
    if (!this.showMapFc || !isLocal || key === this.mapFcRequestKey) return;
    this.mapFcRequestKey = key;
    if (this.mapFcTimer) clearTimeout(this.mapFcTimer);
    this.mapFcTimer = setTimeout(() => {
      this.mapFcTimer = null;
      this.mapFcAbort?.abort();
      const ctrl = new AbortController();
      this.mapFcAbort = ctrl;
      fetchColumnStats({ ion: this.selectedIon, thresholds: [this.fcThreshold], signal: ctrl.signal })
        .then((res) => {
          if (ctrl.signal.aborted || this.mapFcRequestKey !== key) return;
          // Only the loaded snapshot belongs on this object's plot, never a demo halo.
          if (res.source !== 'active') {
            this.mapFcStats = null;
            return;
          }
          this.mapFcStats = res;
          this.mapFcStatsKey = key;
          this.draw();
        })
        .catch(() => {
          // Keep the request key so a failing server is not polled on every update.
          if (!ctrl.signal.aborted) this.mapFcStats = null;
        });
    }, 250);
  }

  /** Map f_c(R) points in kpc, only when they match the active object, ion and threshold. */
  private getMapFcCurve(): Array<{ rKpc: number; fc: number | null }> | null {
    const s = this.mapFcStats;
    if (!this.showMapFc || !s || this.mapFcStatsKey !== this.currentMapFcKey()) return null;
    return coveringCurveKpc(s);
  }

  private async fetchRustRaySamples(u: AnalysisViewUpdate): Promise<void> {
    const sig = this.buildRaySig(u);
    const cachedPhase = raySamplesCache.get(sig);
    const cachedLos = losSamplesCache.get(sig);
    if (cachedPhase && cachedLos) {
      this.phaseParcels = cachedPhase;
      this.phaseFromRustSamples = true;
      if (!this.externalLosSamples) {
        this.losSamples = cachedLos;
        this.losFromSalsa = true;
      }
      this.syncLosToolbarMeta();
      this.draw();
      return;
    }

    this.samplesAbort?.abort();
    const ctrl = new AbortController();
    this.samplesAbort = ctrl;

    const { activeObject: obj, ray } = u.state;
    const phi = (ray.azimuthDeg * Math.PI) / 180;
    const theta = (ray.inclinationDeg * Math.PI) / 180;
    const dx = Math.sin(theta) * Math.cos(phi);
    const dy = Math.cos(theta);
    const dz = Math.sin(theta) * Math.sin(phi);
    const rx = Math.abs(dy) > 0.9 ? 1 : 0;
    const ry = Math.abs(dy) > 0.9 ? 0 : 1;
    let px = -dz * ry;
    let py = dz * rx;
    let pz = dx * ry - dy * rx;
    const plen = Math.hypot(px, py, pz) || 1;
    px /= plen;
    py /= plen;
    pz /= plen;

    const bounds = getPhysicalRayBounds(obj);
    const halfBoxKpc = bounds.halfBox * bounds.toKpc;
    const bKpc = Math.max(0, Math.min(0.95, ray.impactB)) * halfBoxKpc;
    const halfLenKpc = halfBoxKpc * 1.1;
    let originKpc: [number, number, number] = [
      px * bKpc - dx * halfLenKpc,
      py * bKpc - dy * halfLenKpc,
      pz * bKpc - dz * halfLenKpc,
    ];
    let rayDir: [number, number, number] = [dx, dy, dz];
    let rayLengthKpc = halfLenKpc * 2;
    const activeSid = this.optimisticSid ?? u.activeHosted?.sid ?? null;
    if (activeSid && this.localSurveyCatalog && this.localSurveyObjectId === obj.id) {
      const surveyMatch = this.localSurveyCatalog.entries.find((e) => e.id === activeSid);
      if (
        surveyMatch &&
        Array.isArray(surveyMatch.p0) &&
        Array.isArray(surveyMatch.p1) &&
        surveyMatch.p0.length === 3 &&
        surveyMatch.p1.length === 3
      ) {
        const vx = surveyMatch.p1[0] - surveyMatch.p0[0];
        const vy = surveyMatch.p1[1] - surveyMatch.p0[1];
        const vz = surveyMatch.p1[2] - surveyMatch.p0[2];
        const vlen = Math.hypot(vx, vy, vz);
        if (Number.isFinite(vlen) && vlen > 1e-6) {
          originKpc = [surveyMatch.p0[0], surveyMatch.p0[1], surveyMatch.p0[2]];
          rayDir = [vx / vlen, vy / vlen, vz / vlen];
          rayLengthKpc = vlen;
        }
      }
    }

    try {
      const res = await fetch(`${API_BASE}/api/ray/cast`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ray: {
            origin_kpc: originKpc,
            direction: rayDir,
            length_kpc: rayLengthKpc,
            num_samples: 256,
          },
          model: this.selectedCloudyModel,
          synthesis: {
            v_min_kms: -u.state.spectraControls.velWindow,
            v_max_kms: u.state.spectraControls.velWindow,
            num_pixels: 61,
            b_turb_kms: 5.0,
            resolving_power: u.state.spectraControls.rUV,
            snr: u.state.spectraControls.snr,
            noise_seed: 42,
            run_voigt_fit: false,
          },
          include_samples: true,
        }),
        signal: ctrl.signal,
      });
      if (!res.ok || ctrl.signal.aborted) return;
      const json = (await res.json()) as {
        samples?: RawRayCellSample[];
        los_profile?: Array<{
          s_kpc: number;
          log_nh: number;
          log_t: number;
          log_z: number;
          v_los_kms: number;
        }>;
      };

      const parsedPhase: PhaseParcelPoint[] = [];
      const parsedLosFromSamples: LosProfileSample[] = [];
      if (Array.isArray(json.samples) && json.samples.length > 0) {
        const totalN = json.samples.length;
        for (let idx = 0; idx < totalN; idx++) {
          const s = json.samples[idx];
          const nh = Number(s.nh_cm3);
          const temp = Number(s.temp_k);
          const hasLinear = nh > 0 && temp > 0 && Number.isFinite(nh) && Number.isFinite(temp);
          const logNh = hasLinear
            ? Math.log10(nh)
            : Number.isFinite(Number(s.log_nh))
              ? Number(s.log_nh)
              : NaN;
          const logT = hasLinear
            ? Math.log10(temp)
            : Number.isFinite(Number(s.log_t))
              ? Number(s.log_t)
              : NaN;
          if (!Number.isFinite(logNh) || !Number.isFinite(logT)) continue;

          const zRaw = Number(s.z_zsun);
          const logZ =
            Number.isFinite(Number(s.log_z))
              ? Math.max(-3.0, Math.min(0.8, Number(s.log_z)))
              : Number.isFinite(zRaw) && zRaw > 0
                ? Math.max(-3.0, Math.min(0.8, Math.log10(zRaw)))
                : -1.0;
          const dlKpc = Number.isFinite(Number(s.dl_kpc)) ? Math.max(1e-4, Number(s.dl_kpc)) : 0.5;
          const vLosKms = Number.isFinite(Number(s.v_los_kms)) ? Number(s.v_los_kms) : 0;
          const rawS = Number(s.s_kpc);
          const sCentered = Number.isFinite(rawS)
            ? rawS - halfLenKpc
            : -halfLenKpc + (idx / Math.max(1, totalN - 1)) * (halfLenKpc * 2);

          parsedPhase.push({
            logNh,
            logT,
            logZ,
            dlKpc,
            vLosKms,
            weight: Math.min(1, Math.max(0.15, Math.log10(dlKpc + 1) * 0.7)),
          });
          parsedLosFromSamples.push({
            s_kpc: sCentered,
            log_nh: logNh,
            log_t: logT,
            log_z: logZ,
            v_los_kms: vLosKms,
            dl_kpc: dlKpc,
          });
        }
      }

      const explicitLos = normalizeLosProfileSamples(json.los_profile);
      const finalLos =
        explicitLos.length > 0
          ? explicitLos
          : parsedLosFromSamples.sort((a, b) => a.s_kpc - b.s_kpc);

      if ((parsedPhase.length > 0 || finalLos.length > 0) && !ctrl.signal.aborted) {
        if (parsedPhase.length > 0) {
          lruPut(raySamplesCache, sig, parsedPhase, 24);
          this.phaseParcels = parsedPhase;
          this.phaseFromRustSamples = true;
        }
        if (finalLos.length > 0) {
          lruPut(losSamplesCache, sig, finalLos, 24);
          if (!this.externalLosSamples) {
            this.losSamples = finalLos;
            this.losFromSalsa = true;
          }
        }
        this.syncLosToolbarMeta();
        this.emitDopplerRayProfile();
        this.draw();
      }
    } catch {
      // fallback to synthesized multiphase locus from Voigt spectra
    }
  }

  private rebuildPlotsData(): void {
    this.rebuildRadialPoints();
    if (!this.phaseFromRustSamples) {
      this.rebuildSynthesizedPhaseParcels();
    }
    this.rebuildLosProfile();
    this.syncLosToolbarMeta();
  }

  private syncLosToolbarMeta(): void {
    if (!this.losSourceBadgeEl || !this.losSourceTextEl || !this.losRayMetaEl) return;
    const u = this.lastUpdate;
    const isSalsa = this.losFromSalsa;
    this.losSourceBadgeEl.classList.toggle('is-salsa', isSalsa);
    this.losSourceTextEl.textContent = isSalsa
      ? 'SALSA Voronoi LOS Trace'
      : 'Multiphase Sightline Profile';

    if (u) {
      const obj = u.state.activeObject;
      const bounds = getPhysicalRayBounds(obj);
      const bPhys = Math.max(0, Math.min(bounds.maxImpact, u.state.ray.impactB * bounds.halfBox));
      const bKpc =
        u.activeHosted && Number.isFinite(u.activeHosted.bKpc)
          ? u.activeHosted.bKpc
          : bPhys * bounds.toKpc;
      const bLabel =
        bounds.unit === 'kpc'
          ? `b = ${bKpc >= 100 ? Math.round(bKpc) : bKpc.toFixed(1)} kpc`
          : `b = ${formatPhysicalLength(bPhys, bounds.unit, true)}`;
      this.losRayMetaEl.textContent = bLabel;
      this.losRayMetaEl.dataset.tipTitle = u.activeHosted?.sid
        ? `Sightline ${u.activeHosted.sid}`
        : 'Active Sightline';
      this.losRayMetaEl.dataset.tip = bLabel;
    } else {
      this.losRayMetaEl.textContent = '';
      delete this.losRayMetaEl.dataset.tipTitle;
      delete this.losRayMetaEl.dataset.tip;
    }

    if (this.analysisMode === 'los' && this.countPillEl) {
      const n = this.losSamples.length;
      this.countPillEl.textContent = isSalsa
        ? `${n} Voronoi cells`
        : `${n} LOS samples`;
    } else if (this.analysisMode !== 'los' && this.countPillEl && this.radialPoints.length > 0) {
      if (this.activeCatalog && this.activeCatalog.entries.length > 0) {
        if (this.localSurveyMeta && u && this.localSurveyObjectId === u.state.activeObject.id) {
          const ms = this.localSurveyMeta.elapsedMs;
          const timeStr = ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(2)}s`;
          this.countPillEl.textContent = `${this.localSurveyMeta.nRays} SALSA rays (${timeStr})`;
        } else {
          const suffix = this.radialIsEstimated ? ' (CLOUDY est.)' : '';
          this.countPillEl.textContent = `${this.radialPoints.length} sightlines${suffix}`;
        }
      } else {
        const nMulti = Math.max(0, this.radialPoints.length - 1);
        this.countPillEl.textContent = `${nMulti} multi-ray samples`;
      }
    }
  }

  private rebuildLosProfile(): void {
    if (this.externalLosSamples && this.externalLosSamples.length > 0) {
      this.losSamples = this.externalLosSamples;
      this.losFromSalsa = true;
      return;
    }
    if (this.losFromSalsa && this.losSamples.length > 0) {
      return;
    }
    this.rebuildSynthesizedLosProfile();
  }

  private rebuildSynthesizedLosProfile(): void {
    const u = this.lastUpdate;
    if (!u) {
      this.losSamples = [];
      return;
    }

    const { activeObject: obj, ray } = u.state;
    const bounds = getPhysicalRayBounds(obj);
    const toKpc = unitToKpcFactor(bounds.unit);
    const halfBoxKpc = Math.max(0.01, bounds.halfBox * toKpc);
    const bKpc =
      u.activeHosted && Number.isFinite(u.activeHosted.bKpc)
        ? Math.max(0, u.activeHosted.bKpc)
        : Math.max(0, ray.impactB * halfBoxKpc);
    const r200Kpc =
      (this.activeCatalog?.galaxy?.R200c_kpc && this.activeCatalog.galaxy.R200c_kpc > 0
        ? this.activeCatalog.galaxy.R200c_kpc
        : null) ??
      (obj.r200c && obj.r200c > 0 ? obj.r200c : halfBoxKpc);
    const rRayKpc = Math.max(halfBoxKpc * 1.05, bKpc * 1.35, 0.02);
    const bNorm = Math.max(0.02, Math.min(2.0, bKpc / Math.max(1e-4, r200Kpc)));

    const seedStr = `${obj.id}|${u.activeHosted?.sid ?? 'custom'}|${bKpc.toFixed(2)}|${Math.round(ray.azimuthDeg)}|${Math.round(ray.inclinationDeg)}|los-v1`;
    const rng = mulberry32(hashSeed(seedStr));

    // Scale-dependent ambient virial halo parameters (beta-model density + virial T + metallicity gradient)
    const baseLogP =
      obj.scale === 'ISM'
        ? 3.85 - 0.65 * bNorm
        : obj.scale === 'ICM'
          ? 4.45 - 1.35 * Math.min(1.4, bNorm)
          : obj.scale === 'IGM'
            ? 0.45 - 0.45 * Math.min(1.4, bNorm)
            : 2.35 - 1.25 * Math.min(1.4, bNorm);

    const baseLogTvir =
      obj.scale === 'ISM'
        ? 5.35
        : obj.scale === 'ICM'
          ? 7.55
          : obj.scale === 'IGM'
            ? 5.65
            : obj.m200c && obj.m200c > 0
              ? Math.max(5.55, Math.min(7.25, 6.08 + 0.64 * (Math.log10(obj.m200c) - 12.0)))
              : 6.12;

    const vScale =
      obj.scale === 'ICM' ? 420 : obj.scale === 'ISM' ? 28 : obj.scale === 'IGM' ? 120 : 145;
    const radVelAmp = (rng() > 0.45 ? -1 : 1) * (0.28 + rng() * 0.34) * vScale;
    const rotShearAmp = (rng() - 0.5) * 0.45 * vScale;
    const turbPhase1 = rng() * Math.PI * 2;
    const turbPhase2 = rng() * Math.PI * 2;
    const turbPhase3 = rng() * Math.PI * 2;

    // Collect distinct multiphase cloud structures from the active sightline's real Voigt components
    interface CloudStruct {
      sCenter: number;
      sigmaS: number;
      targetLogNh: number;
      targetLogT: number;
      targetLogZ: number;
      vCenter: number;
      weight: number;
      ionTag: string;
    }

    const rawClouds: Array<{
      vCenter: number;
      logN: number;
      bDoppler: number;
      logTpeak: number;
      ionShort: string;
      priority: number;
    }> = [];

    for (const spec of u.spectra) {
      if (!(spec.logNTotal > 10.8) && spec.components.length === 0) continue;
      const meta = ION_META_BY_ID.get(spec.ionId);
      const logTpeak = meta?.logTpeak ?? 5.0;
      const ionShort = spec.label.split(' ')[0];
      const comps =
        spec.components.length > 0
          ? spec.components.slice(0, 5)
          : [{ vCenter: 0, logN: spec.logNTotal, bDoppler: 24 }];
      for (const comp of comps) {
        if (!(comp.logN > 10.6)) continue;
        // Favor lower-T dense clouds slightly for crisp multiphase contrast alongside warm-hot OVI/CIV
        const priority = comp.logN + (logTpeak <= 4.5 ? 1.5 : logTpeak <= 5.6 ? 0.9 : 0.2);
        rawClouds.push({
          vCenter: comp.vCenter,
          logN: comp.logN,
          bDoppler: comp.bDoppler,
          logTpeak,
          ionShort,
          priority,
        });
      }
    }

    rawClouds.sort((a, b) => b.priority - a.priority);

    // Deduplicate overlapping co-spatial velocity components across ions so each physical cloud is crisp
    const clouds: CloudStruct[] = [];
    for (const rc of rawClouds) {
      if (clouds.length >= 9) break;
      const isDup = clouds.some(
        (existing) =>
          Math.abs(existing.vCenter - rc.vCenter) < 18 &&
          Math.abs(existing.targetLogT - rc.logTpeak) < 0.45,
      );
      if (isDup) continue;

      const cRng = mulberry32(
        hashSeed(`${seedStr}|${rc.ionShort}|${rc.vCenter.toFixed(1)}|${rc.logN.toFixed(2)}`),
      );
      // Map cloud along sightline biased toward inner halo (near s = 0) and correlated with v_los
      const vFrac = Math.max(-0.78, Math.min(0.78, rc.vCenter / Math.max(80, vScale * 1.45)));
      const radialSpread = 0.22 + cRng() * 0.52;
      const sFrac = Math.max(
        -0.84,
        Math.min(0.84, vFrac * 0.55 + (cRng() * 2 - 1) * radialSpread * 0.65),
      );
      const sCenter = sFrac * rRayKpc;

      const isCool = rc.logTpeak <= 4.55;
      const isWarm = rc.logTpeak > 4.55 && rc.logTpeak <= 5.65;
      const sigmaFrac = isCool
        ? 0.026 + cRng() * 0.022
        : isWarm
          ? 0.048 + cRng() * 0.036
          : 0.085 + cRng() * 0.055;
      const sigmaS = sigmaFrac * rRayKpc;

      const bFactor = Math.max(
        -0.22,
        Math.min(0.28, Math.log10(Math.max(8, rc.bDoppler) / 26) * 0.4),
      );
      const targetLogT = Math.max(3.75, Math.min(7.8, rc.logTpeak + bFactor));
      const r3dCloud = Math.hypot(bKpc, sCenter);
      const xCloud = Math.max(0.08, r3dCloud / Math.max(1e-4, r200Kpc));
      const localLogP = baseLogP - 0.85 * Math.log10(Math.max(0.18, xCloud / Math.max(0.12, bNorm)));
      const colBoost = Math.max(-0.25, Math.min(0.85, (rc.logN - 13.8) * 0.16));
      const targetLogNh = Math.max(
        -6.2,
        Math.min(1.8, localLogP - targetLogT + colBoost + (isCool ? 0.35 : 0.1)),
      );
      const metalBoost = rc.ionShort === 'HI' ? -0.15 : 0.32;
      const targetLogZ = Math.max(
        -2.4,
        Math.min(0.32, -0.35 - 0.5 * Math.min(1.5, xCloud) + metalBoost + (cRng() - 0.5) * 0.25),
      );

      clouds.push({
        sCenter,
        sigmaS,
        targetLogNh,
        targetLogT,
        targetLogZ,
        vCenter: rc.vCenter,
        weight: Math.max(0.55, Math.min(0.98, 0.62 + (rc.logN - 12.0) * 0.07)),
        ionTag: `${rc.ionShort} (logN ${rc.logN.toFixed(1)})`,
      });
    }

    const nPts = 220;
    const samples: LosProfileSample[] = [];
    for (let i = 0; i < nPts; i++) {
      const uFrac = i / (nPts - 1);
      const sNorm = uFrac * 2 - 1; // [-1, +1]
      const sKpc = sNorm * rRayKpc;
      const r3d = Math.hypot(bKpc, sKpc);
      const xR = Math.max(0.05, r3d / Math.max(1e-4, r200Kpc));

      // Smooth radial ambient halo baseline
      const coreTerm = Math.log10(1 + (xR / 0.22) * (xR / 0.22));
      const nhScaleZero =
        obj.scale === 'ISM'
          ? -0.85
          : obj.scale === 'ICM'
            ? -2.35
            : obj.scale === 'IGM'
              ? -4.85
              : -3.15;
      const nhSlope = obj.scale === 'ICM' ? 1.15 : obj.scale === 'ISM' ? 0.95 : 1.35;
      const turb =
        0.11 * Math.sin(sNorm * 7.5 + turbPhase1) +
        0.065 * Math.sin(sNorm * 16.3 + turbPhase2) +
        0.035 * Math.cos(sNorm * 29.1 + turbPhase3);

      let logNh = nhScaleZero - nhSlope * coreTerm + turb * 1.15;
      let logT = baseLogTvir - 0.28 * Math.log10(Math.max(0.18, xR)) - turb * 0.55;
      let logZ = -0.42 - 0.78 * Math.min(1.65, xR) + turb * 0.65;

      // Coherent background radial + shear kinematics
      const radProj = sKpc / Math.max(1e-4, r3d);
      let vLos =
        radVelAmp * radProj * Math.min(1.0, 0.35 + 0.65 * Math.exp(-xR * 0.35)) +
        rotShearAmp * Math.exp(-xR * 0.9) +
        (0.16 * vScale) * Math.sin(sNorm * 5.2 + turbPhase2) +
        (0.08 * vScale) * Math.cos(sNorm * 12.8 + turbPhase3);

      // Blend multiphase absorber cloud profiles smoothly into the ambient halo
      let bestCloudW = 0;
      let bestCloudTag: string | undefined;
      for (const cl of clouds) {
        const ds = (sKpc - cl.sCenter) / Math.max(1e-4, cl.sigmaS);
        if (Math.abs(ds) > 4.2) continue;
        const g = Math.exp(-0.5 * ds * ds);
        const blend = Math.max(0, Math.min(0.96, g * cl.weight));
        logNh = logNh + (cl.targetLogNh - logNh) * blend;
        logT = logT + (cl.targetLogT - logT) * blend;
        logZ = logZ + (cl.targetLogZ - logZ) * (blend * 0.88);
        vLos = vLos + (cl.vCenter - vLos) * Math.min(0.95, g * 0.92);
        if (g > 0.88 && blend > bestCloudW) {
          bestCloudW = blend;
          bestCloudTag = cl.ionTag;
        }
      }

      samples.push({
        s_kpc: sKpc,
        log_nh: Math.max(-7.4, Math.min(2.6, logNh)),
        log_t: Math.max(3.4, Math.min(8.4, logT)),
        log_z: Math.max(-2.6, Math.min(0.35, logZ)),
        v_los_kms: vLos,
        dl_kpc: (rRayKpc * 2) / nPts,
        ionTag: bestCloudTag,
        isCloudPeak: bestCloudW > 0.55,
      });
    }

    this.losSamples = samples;
    this.losFromSalsa = false;
  }

  private getActiveSpectrumLogN(ionKey: AnalysisIonKey): number | null {
    const u = this.lastUpdate;
    if (!u) return null;
    const opt = ION_OPTION_MAP.get(ionKey);
    const match = u.spectra.find(
      (s) =>
        (opt && s.ionId === opt.ionId) ||
        s.ionId.startsWith(`${ionKey}_`) ||
        s.label.split(' ')[0] === ionKey,
    );
    if (match && Number.isFinite(match.logNTotal) && match.logNTotal > 0) {
      return match.logNTotal;
    }
    return null;
  }

  private rebuildRadialPoints(): void {
    const u = this.lastUpdate;
    if (!u) {
      this.radialPoints = [];
      return;
    }

    const { activeObject: obj, ray } = u.state;
    const bounds = getPhysicalRayBounds(obj);
    const toKpc = unitToKpcFactor(bounds.unit);
    const ionKey = this.selectedIon;
    const activeSid = this.optimisticSid ?? u.activeHosted?.sid ?? null;

    if (this.activeCatalog && this.activeCatalog.entries.length > 0) {
      const pts: RadialSightlinePoint[] = [];
      let estimatedCount = 0;

      for (let i = 0; i < this.activeCatalog.entries.length; i++) {
        const entry = this.activeCatalog.entries[i];
        const bKpc = Number.isFinite(entry.b_kpc) ? Math.max(0, entry.b_kpc) : 0;
        const bPhys = toKpc > 0 ? bKpc / toKpc : bKpc;
        const directLogN = entry.logN?.[ionKey] ?? entry.logN_aod?.[ionKey];
        let logN: number | null =
          typeof directLogN === 'number' && Number.isFinite(directLogN) && directLogN > 0
            ? directLogN
            : null;
        let isEstimated = false;
        if (logN === null) {
          logN = estimateMissingIonLogN(entry, ionKey, obj);
          isEstimated = logN !== null;
        }
        if (logN === null || !Number.isFinite(logN)) continue;
        if (isEstimated) estimatedCount++;

        const az = deriveSightlineAzimuthDeg(entry);
        const inc =
          typeof entry.inclination_deg === 'number' && Number.isFinite(entry.inclination_deg)
            ? entry.inclination_deg
            : orientationToIncDeg(entry.orientation);
        const nComp =
          entry.ions?.[ionKey]?.n_comp ??
          entry.n_fit?.[ionKey] ??
          0;

        pts.push({
          id: entry.id,
          index: i,
          bPhys,
          bKpc,
          logN,
          azimuthDeg: az,
          inclinationDeg: inc,
          orientation: entry.orientation || 'random',
          isActive: activeSid !== null && entry.id === activeSid,
          isStarred: Boolean(entry.star || entry.showcase),
          isEstimated,
          nComp: Number.isFinite(nComp) ? nComp : 0,
        });
      }

      // If custom ray is active on a hosted object, append the active custom ray dot too
      if (!pts.some((p) => p.isActive)) {
        const activeLogN = this.getActiveSpectrumLogN(ionKey);
        if (activeLogN !== null) {
          const bPhys = Math.max(0, Math.min(bounds.maxImpact, ray.impactB * bounds.halfBox));
          pts.push({
            id: 'custom-ray',
            index: -1,
            bPhys,
            bKpc: bPhys * toKpc,
            logN: activeLogN,
            azimuthDeg: ray.azimuthDeg,
            inclinationDeg: ray.inclinationDeg,
            orientation: 'custom',
            isActive: true,
            isStarred: false,
            isEstimated: false,
            nComp: 0,
          });
        }
      }

      this.radialPoints = pts;
      this.radialIsEstimated = estimatedCount > pts.length * 0.5;
      if (this.analysisMode !== 'los') {
        if (this.localSurveyMeta && this.localSurveyObjectId === obj.id) {
          const ms = this.localSurveyMeta.elapsedMs;
          const timeStr = ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(2)}s`;
          this.countPillEl.textContent = `${this.localSurveyMeta.nRays} SALSA rays (${timeStr})`;
        } else {
          const suffix = this.radialIsEstimated ? ' (CLOUDY est.)' : '';
          this.countPillEl.textContent = `${pts.length} sightlines${suffix}`;
        }
      }
      this.syncThresholdSliderBounds();
      this.rebuildIonIonPoints();
      this.azimuthalResultKey = null;
      if (this.analysisMode === 'azimuthal') {
        this.refreshAzimuthalProfile();
      }
      return;
    }

    // Local HDF5 or offline fallback: physically calibrated multi-ray radial sample
    const rng = mulberry32(hashSeed(`${obj.id}|${ionKey}|radial-v1`));
    const opt = ION_OPTION_MAP.get(ionKey)!;
    const activePhysB = Math.max(0, Math.min(bounds.maxImpact, ray.impactB * bounds.halfBox));
    const activeSpecLogN = this.getActiveSpectrumLogN(ionKey);

    // Physical radial decline slope by ionization stage & cosmic scale
    const baseLogN0 =
      ionKey === 'HI'
        ? 18.8
        : ionKey === 'MgII' || ionKey === 'SiII'
          ? 14.9
          : ionKey === 'SiIII'
            ? 14.5
            : ionKey === 'CIV'
              ? 14.6
              : ionKey === 'OVI'
                ? 14.9
                : ionKey === 'NeVIII'
                  ? 14.2
                  : ionKey === 'OVII'
                    ? 16.0
                    : ionKey === 'OVIII'
                      ? 15.7
                      : 15.1;
    const scaleOffset =
      obj.scale === 'ISM' ? 0.65 : obj.scale === 'ICM' ? (opt.logTpeak >= 6.0 ? 0.95 : -0.75) : obj.scale === 'IGM' ? -0.85 : 0;
    const slope =
      ionKey === 'HI' ? 3.8 : opt.logTpeak < 4.7 ? 2.6 : opt.logTpeak < 5.7 ? 1.55 : 1.05;

    // Anchor profile level smoothly to the active ray's real spectrum if available
    const activeFrac = Math.max(0.02, Math.min(0.92, activePhysB / Math.max(1e-6, bounds.halfBox)));
    const rawAtActive = baseLogN0 + scaleOffset - slope * Math.pow(activeFrac, 0.85);
    const anchorShift = activeSpecLogN !== null ? (activeSpecLogN - rawAtActive) * 0.65 : 0;

    const nSample = 64;
    const pts: RadialSightlinePoint[] = [];
    for (let i = 0; i < nSample; i++) {
      const frac = 0.03 + (i / (nSample - 1)) * 0.87 + (rng() - 0.5) * 0.014;
      const clampedFrac = Math.max(0.02, Math.min(0.92, frac));
      const bPhys = clampedFrac * bounds.halfBox;
      const scatter = boxMuller(rng) * (ionKey === 'HI' ? 0.72 : opt.logTpeak < 4.7 ? 0.52 : 0.34);
      const logN = Math.max(
        10.4,
        baseLogN0 + scaleOffset + anchorShift - slope * Math.pow(clampedFrac, 0.85) + scatter,
      );
      const az = Math.round(rng() * 360);
      const inc = Math.round(12 + rng() * 156);
      pts.push({
        id: `sample_${String(i + 1).padStart(2, '0')}`,
        index: i,
        bPhys,
        bKpc: bPhys * toKpc,
        logN,
        azimuthDeg: az,
        inclinationDeg: inc,
        orientation: 'multi-ray',
        isActive: false,
        isStarred: false,
        isEstimated: false,
        nComp: Math.max(1, Math.round(1 + (1 - clampedFrac) * 4)),
      });
    }

    // Active ray marker
    const activeLogN =
      activeSpecLogN ??
      Math.max(10.5, baseLogN0 + scaleOffset + anchorShift - slope * Math.pow(activeFrac, 0.85));
    pts.push({
      id: 'active-ray',
      index: nSample,
      bPhys: activePhysB,
      bKpc: activePhysB * toKpc,
      logN: activeLogN,
      azimuthDeg: ray.azimuthDeg,
      inclinationDeg: ray.inclinationDeg,
      orientation: 'active',
      isActive: true,
      isStarred: true,
      isEstimated: false,
      nComp: 0,
    });

    this.radialPoints = pts;
    this.radialIsEstimated = false;
    if (this.analysisMode !== 'los') {
      this.countPillEl.textContent = `${nSample} multi-ray samples`;
    }
    this.syncThresholdSliderBounds();
    this.rebuildIonIonPoints();
    this.azimuthalResultKey = null;
    if (this.analysisMode === 'azimuthal') {
      this.refreshAzimuthalProfile();
    }
  }

  private getAzimuthalSourcePoints(): RadialSightlinePoint[] {
    const catalogOnly = this.radialPoints.filter((p) => p.id !== 'custom-ray');
    return catalogOnly.length > 0 ? catalogOnly : this.radialPoints;
  }

  private getOrComputeAzimuthalProfile(): AzimuthalProfileResult {
    const src = this.getAzimuthalSourcePoints();
    const azDeg = src.map((p) => p.azimuthDeg);
    const logN = src.map((p) => p.logN);
    const key = `${this.lastUpdate?.state.activeObject.id ?? ''}|${this.selectedIon}|${this.fcThreshold.toFixed(2)}|${src.length}`;
    if (this.azimuthalResult && this.azimuthalResultKey === key) {
      return this.azimuthalResult;
    }
    const local = computeAzimuthalProfileLocal(azDeg, logN, this.fcThreshold, 6);
    this.azimuthalResult = local;
    this.azimuthalResultKey = key;
    return local;
  }

  private refreshAzimuthalProfile(): void {
    const src = this.getAzimuthalSourcePoints();
    const azDeg = src.map((p) => p.azimuthDeg);
    const logN = src.map((p) => p.logN);
    const thresh = this.fcThreshold;
    const key = `${this.lastUpdate?.state.activeObject.id ?? ''}|${this.selectedIon}|${thresh.toFixed(2)}|${src.length}`;

    // Immediate zero-flicker local computation
    this.azimuthalResult = computeAzimuthalProfileLocal(azDeg, logN, thresh, 6);
    this.azimuthalResultKey = key;

    // Async authoritative Rust verification via POST /api/kinematics/azimuthal
    if (src.length === 0) return;
    this.azimuthalAbort?.abort();
    const ctrl = new AbortController();
    this.azimuthalAbort = ctrl;
    void fetchAzimuthalProfile({
      az_deg: azDeg,
      log_n: logN,
      threshold: thresh,
      n_bins: 6,
      signal: ctrl.signal,
    })
      .then((res) => {
        if (ctrl.signal.aborted || this.azimuthalResultKey !== key) return;
        this.azimuthalResult = res;
        if (this.isVisible && this.analysisMode === 'azimuthal') {
          this.draw();
        }
      })
      .catch(() => {
        // Offline or aborted; synchronous local mirror already rendered cleanly
      });
  }

  private getFallbackIonParams(ionKey: AnalysisIonKey, scale: ScaleId): { baseLogN0: number; scaleOffset: number; slope: number; sigma: number } {
    const opt = ION_OPTION_MAP.get(ionKey)!;
    const baseLogN0 =
      ionKey === 'HI'
        ? 18.8
        : ionKey === 'MgII' || ionKey === 'SiII'
          ? 14.9
          : ionKey === 'SiIII'
            ? 14.5
            : ionKey === 'CIV'
              ? 14.6
              : ionKey === 'OVI'
                ? 14.9
                : ionKey === 'NeVIII'
                  ? 14.2
                  : ionKey === 'OVII'
                    ? 16.0
                    : ionKey === 'OVIII'
                      ? 15.7
                      : 15.1;
    const scaleOffset =
      scale === 'ISM' ? 0.65 : scale === 'ICM' ? (opt.logTpeak >= 6.0 ? 0.95 : -0.75) : scale === 'IGM' ? -0.85 : 0;
    const slope =
      ionKey === 'HI' ? 3.8 : opt.logTpeak < 4.7 ? 2.6 : opt.logTpeak < 5.7 ? 1.55 : 1.05;
    const sigma = ionKey === 'HI' ? 0.72 : opt.logTpeak < 4.7 ? 0.52 : 0.34;
    return { baseLogN0, scaleOffset, slope, sigma };
  }

  private rebuildIonIonPoints(): void {
    const u = this.lastUpdate;
    if (!u) {
      this.ionIonPoints = [];
      return;
    }

    const { activeObject: obj, ray } = u.state;
    const bounds = getPhysicalRayBounds(obj);
    const toKpc = unitToKpcFactor(bounds.unit);
    const ionX = this.selectedIonX;
    const ionY = this.selectedIon;
    const activeSid = this.optimisticSid ?? u.activeHosted?.sid ?? null;

    if (this.activeCatalog && this.activeCatalog.entries.length > 0) {
      const out: IonIonPoint[] = [];
      for (let i = 0; i < this.activeCatalog.entries.length; i++) {
        const entry = this.activeCatalog.entries[i];
        const bKpc = Number.isFinite(entry.b_kpc) ? Math.max(0, entry.b_kpc) : 0;
        const bPhys = toKpc > 0 ? bKpc / toKpc : bKpc;

        const directY = entry.logN?.[ionY] ?? entry.logN_aod?.[ionY];
        let logNY: number | null =
          typeof directY === 'number' && Number.isFinite(directY) && directY > 0 ? directY : null;
        let isEstimatedY = false;
        if (logNY === null) {
          logNY = estimateMissingIonLogN(entry, ionY, obj);
          isEstimatedY = logNY !== null;
        }

        const directX = entry.logN?.[ionX] ?? entry.logN_aod?.[ionX];
        let logNX: number | null =
          typeof directX === 'number' && Number.isFinite(directX) && directX > 0 ? directX : null;
        let isEstimatedX = false;
        if (logNX === null) {
          logNX = estimateMissingIonLogN(entry, ionX, obj);
          isEstimatedX = logNX !== null;
        }

        if (logNX === null || logNY === null || !Number.isFinite(logNX) || !Number.isFinite(logNY)) continue;

        const az = deriveSightlineAzimuthDeg(entry);
        const inc =
          typeof entry.inclination_deg === 'number' && Number.isFinite(entry.inclination_deg)
            ? entry.inclination_deg
            : orientationToIncDeg(entry.orientation);
        const nComp = entry.ions?.[ionY]?.n_comp ?? entry.n_fit?.[ionY] ?? 0;

        const pt: RadialSightlinePoint = {
          id: entry.id,
          index: i,
          bPhys,
          bKpc,
          logN: logNY,
          azimuthDeg: az,
          inclinationDeg: inc,
          orientation: entry.orientation || 'random',
          isActive: activeSid !== null && entry.id === activeSid,
          isStarred: Boolean(entry.star || entry.showcase),
          isEstimated: isEstimatedY,
          nComp: Number.isFinite(nComp) ? nComp : 0,
        };

        out.push({
          pt,
          logNX,
          logNY,
          logRatio: logNY - logNX,
          isEstimatedX,
          isEstimatedY,
        });
      }

      // Append active custom ray when not matched to a hosted catalog sightline
      if (!out.some((item) => item.pt.isActive)) {
        const activeLogNY = this.getActiveSpectrumLogN(ionY);
        const activeLogNX = this.getActiveSpectrumLogN(ionX);
        if (activeLogNY !== null && activeLogNX !== null) {
          const bPhys = Math.max(0, Math.min(bounds.maxImpact, ray.impactB * bounds.halfBox));
          const pt: RadialSightlinePoint = {
            id: 'custom-ray',
            index: -1,
            bPhys,
            bKpc: bPhys * toKpc,
            logN: activeLogNY,
            azimuthDeg: ray.azimuthDeg,
            inclinationDeg: ray.inclinationDeg,
            orientation: 'custom',
            isActive: true,
            isStarred: false,
            isEstimated: false,
            nComp: 0,
          };
          out.push({
            pt,
            logNX: activeLogNX,
            logNY: activeLogNY,
            logRatio: activeLogNY - activeLogNX,
            isEstimatedX: false,
            isEstimatedY: false,
          });
        }
      }

      this.ionIonPoints = out;
      return;
    }

    // Fallback multi-ray pairing: compute sightline-consistent logNX paired to each point in radialPoints
    const px = this.getFallbackIonParams(ionX, obj.scale);
    const py = this.getFallbackIonParams(ionY, obj.scale);
    const activePhysB = Math.max(0, Math.min(bounds.maxImpact, ray.impactB * bounds.halfBox));
    const activeFrac = Math.max(0.02, Math.min(0.92, activePhysB / Math.max(1e-6, bounds.halfBox)));
    const activeSpecX = this.getActiveSpectrumLogN(ionX);
    const rawXAtActive = px.baseLogN0 + px.scaleOffset - px.slope * Math.pow(activeFrac, 0.85);
    const anchorShiftX = activeSpecX !== null ? (activeSpecX - rawXAtActive) * 0.65 : 0;

    const out: IonIonPoint[] = [];
    for (const pt of this.radialPoints) {
      let logNX: number;
      if (ionX === ionY) {
        logNX = pt.logN;
      } else if (pt.isActive && activeSpecX !== null) {
        logNX = activeSpecX;
      } else {
        const clampedFrac = Math.max(0.02, Math.min(0.92, pt.bPhys / Math.max(1e-6, bounds.halfBox)));
        const trendY = py.baseLogN0 + py.scaleOffset - py.slope * Math.pow(clampedFrac, 0.85);
        const trendX = px.baseLogN0 + px.scaleOffset + anchorShiftX - px.slope * Math.pow(clampedFrac, 0.85);
        // Mild physical correlation between co-spatial column-density fluctuations along the same ray
        const residY = (pt.logN - trendY) / Math.max(0.15, py.sigma);
        const rng = mulberry32(hashSeed(`${obj.id}|${pt.id}|${ionX}|ion-pair-v1`));
        const indep = boxMuller(rng);
        const optX = ION_OPTION_MAP.get(ionX)!;
        const optY = ION_OPTION_MAP.get(ionY)!;
        const rho = Math.max(0.18, 0.78 - Math.abs(optX.logTpeak - optY.logTpeak) * 0.25);
        const zX = rho * Math.max(-2.5, Math.min(2.5, residY)) + Math.sqrt(1 - rho * rho) * indep;
        logNX = Math.max(10.4, trendX + zX * px.sigma);
      }

      out.push({
        pt,
        logNX,
        logNY: pt.logN,
        logRatio: pt.logN - logNX,
        isEstimatedX: false,
        isEstimatedY: pt.isEstimated,
      });
    }
    this.ionIonPoints = out;
  }

  private computeCoveringFractionBins(
    pts: RadialSightlinePoint[],
    thresh: number,
  ): {
    bins: CoveringFractionBin[];
    overallK: number;
    overallN: number;
    overallFc: number;
    overallLo: number;
    overallHi: number;
  } {
    const catalogOnly = pts.filter((p) => p.id !== 'custom-ray');
    const source = catalogOnly.length > 0 ? catalogOnly : pts;
    const overallN = source.length;
    if (overallN === 0) {
      return { bins: [], overallK: 0, overallN: 0, overallFc: 0, overallLo: 0, overallHi: 0 };
    }

    let overallK = 0;
    for (const p of source) {
      if (p.logN > thresh) overallK++;
    }
    const overall = wilsonScoreInterval(overallK, overallN, 1.0);

    const sorted = [...source].sort((a, b) => a.bPhys - b.bPhys);
    const bDataMin = sorted[0].bPhys;
    const bDataMax = sorted[sorted.length - 1].bPhys;
    if (!(bDataMax > bDataMin)) {
      const w = wilsonScoreInterval(overallK, overallN, 1.0);
      return {
        bins: [
          {
            binIndex: 0,
            bLo: Math.max(0, bDataMin * 0.9),
            bHi: bDataMax * 1.1 || 1,
            bMid: bDataMin,
            bMedian: bDataMin,
            k: overallK,
            n: overallN,
            fc: w.fc,
            lo: w.lo,
            hi: w.hi,
          },
        ],
        overallK,
        overallN,
        overallFc: overall.fc,
        overallLo: overall.lo,
        overallHi: overall.hi,
      };
    }

    // 6–8 radial annuli for catalogued sightlines
    const nBins = overallN >= 56 ? 8 : overallN >= 36 ? 7 : Math.max(1, Math.min(6, overallN));
    const bStart = bDataMin < bDataMax * 0.14 ? 0 : bDataMin;
    const span = bDataMax - bStart;

    const buildFromEdges = (edges: number[]): { bins: CoveringFractionBin[]; emptyCount: number } => {
      const out: CoveringFractionBin[] = [];
      let emptyCount = 0;
      for (let i = 0; i < edges.length - 1; i++) {
        const bLo = edges[i];
        const bHi = edges[i + 1];
        const isLast = i === edges.length - 2;
        const slice = sorted.filter((p) =>
          isLast ? p.bPhys >= bLo && p.bPhys <= bHi + 1e-9 : p.bPhys >= bLo && p.bPhys < bHi,
        );
        if (slice.length === 0) {
          emptyCount++;
          continue;
        }
        let k = 0;
        for (const p of slice) {
          if (p.logN > thresh) k++;
        }
        const w = wilsonScoreInterval(k, slice.length, 1.0);
        const bVals = slice.map((p) => p.bPhys);
        out.push({
          binIndex: out.length,
          bLo,
          bHi,
          bMid: (bLo + bHi) * 0.5,
          bMedian: quantileSorted(bVals, 0.5),
          k,
          n: slice.length,
          fc: w.fc,
          lo: w.lo,
          hi: w.hi,
        });
      }
      return { bins: out, emptyCount };
    };

    // Equal-width geometric radial annuli first; fall back to quantile annuli only if heavily sparse
    const equalEdges: number[] = [];
    for (let i = 0; i <= nBins; i++) {
      equalEdges.push(bStart + (span * i) / nBins);
    }
    const equalAttempt = buildFromEdges(equalEdges);
    if (equalAttempt.emptyCount <= 1 && equalAttempt.bins.length >= Math.min(4, nBins)) {
      return {
        bins: equalAttempt.bins,
        overallK,
        overallN,
        overallFc: overall.fc,
        overallLo: overall.lo,
        overallHi: overall.hi,
      };
    }

    const qEdges: number[] = [bStart];
    for (let i = 1; i < nBins; i++) {
      const idx = Math.floor((i * sorted.length) / nBins);
      const edge = sorted[Math.min(sorted.length - 1, idx)].bPhys;
      if (edge > qEdges[qEdges.length - 1] + 1e-6) {
        qEdges.push(edge);
      }
    }
    qEdges.push(bDataMax);
    const quantileAttempt = buildFromEdges(qEdges);
    return {
      bins: quantileAttempt.bins,
      overallK,
      overallN,
      overallFc: overall.fc,
      overallLo: overall.lo,
      overallHi: overall.hi,
    };
  }

  private rebuildSynthesizedPhaseParcels(): void {
    const u = this.lastUpdate;
    if (!u) {
      this.phaseParcels = [];
      return;
    }

    const { activeObject: obj, ray } = u.state;
    const bounds = getPhysicalRayBounds(obj);
    const toKpc = unitToKpcFactor(bounds.unit);
    const bKpc =
      u.activeHosted && Number.isFinite(u.activeHosted.bKpc)
        ? u.activeHosted.bKpc
        : ray.impactB * bounds.halfBox * toKpc;
    const r200Kpc =
      (this.activeCatalog?.galaxy?.R200c_kpc && this.activeCatalog.galaxy.R200c_kpc > 0
        ? this.activeCatalog.galaxy.R200c_kpc
        : null) ??
      (obj.r200c && obj.r200c > 0 ? obj.r200c : bounds.halfBox * toKpc);
    const bNorm = Math.max(0.02, Math.min(2.0, bKpc / Math.max(1e-4, r200Kpc)));

    const rng = mulberry32(
      hashSeed(`${obj.id}|${u.activeHosted?.sid ?? 'custom'}|${bNorm.toFixed(3)}|${Math.round(ray.azimuthDeg)}`),
    );

    const parcels: PhaseParcelPoint[] = [];

    // Scale-characteristic ambient thermal pressure log10(P / k_B [K cm^-3])
    const baseLogP =
      obj.scale === 'ISM'
        ? 3.85 - 0.65 * bNorm
        : obj.scale === 'ICM'
          ? 4.45 - 1.35 * Math.min(1.4, bNorm)
          : obj.scale === 'IGM'
            ? 0.45 - 0.45 * Math.min(1.4, bNorm)
            : 2.35 - 1.25 * Math.min(1.4, bNorm);

    const baseLogTvir =
      obj.scale === 'ISM'
        ? 5.6
        : obj.scale === 'ICM'
          ? 7.55
          : obj.scale === 'IGM'
            ? 5.75
            : obj.m200c && obj.m200c > 0
              ? Math.max(5.5, Math.min(7.3, 6.05 + 0.66 * (Math.log10(obj.m200c) - 12.0)))
              : 6.15;

    // 1) Multiphase parcels anchored directly to the active sightline's Voigt components
    for (const spec of u.spectra) {
      if (!(spec.logNTotal > 10.6) && spec.components.length === 0) continue;
      const meta = ION_META_BY_ID.get(spec.ionId);
      const logTpeak = meta?.logTpeak ?? 5.0;
      const ionShort = spec.label.split(' ')[0];
      const comps =
        spec.components.length > 0
          ? spec.components.slice(0, 6)
          : [{ vCenter: 0, logN: spec.logNTotal, bDoppler: 25 }];

      for (const comp of comps) {
        if (!(comp.logN > 10.5)) continue;
        // Infer parcel temperature from ion ionization peak nudged by Doppler width
        const bFactor = Math.max(-0.25, Math.min(0.32, Math.log10(Math.max(8, comp.bDoppler) / 26) * 0.45));
        const compLogT = Math.max(3.6, Math.min(8.2, logTpeak + bFactor + boxMuller(rng) * 0.1));
        // Isobaric density with column-density boost for dense cool clouds
        const colBoost = Math.max(-0.35, Math.min(0.85, (comp.logN - 14.0) * 0.16));
        const compLogNh = Math.max(
          -6.8,
          Math.min(2.2, baseLogP - compLogT + colBoost + boxMuller(rng) * 0.18),
        );
        const compLogZ = Math.max(
          -2.5,
          Math.min(0.35, -0.35 - 0.55 * Math.min(1.5, bNorm) + (compLogNh + 3.5) * 0.18 + boxMuller(rng) * 0.22),
        );

        // Anchor marker for the Voigt component itself
        parcels.push({
          logNh: compLogNh,
          logT: compLogT,
          logZ: compLogZ,
          dlKpc: Math.max(0.2, Math.min(18, Math.pow(10, (comp.logN - 13.5) * 0.25))),
          vLosKms: comp.vCenter,
          weight: Math.min(1, Math.max(0.35, (comp.logN - 11.0) / 7.5)),
          ionTag: `${ionShort} (logN ${comp.logN.toFixed(1)})`,
          isComponent: true,
        });

        // Surrounding sightline gas cells contributing to this absorber cloud
        const cloudCells = Math.min(10, Math.max(3, Math.round((comp.logN - 11.2) * 1.1)));
        for (let k = 0; k < cloudCells; k++) {
          const dT = boxMuller(rng) * 0.18;
          const dNh = -dT * 0.65 + boxMuller(rng) * 0.26;
          parcels.push({
            logNh: Math.max(-7.0, Math.min(2.5, compLogNh + dNh)),
            logT: Math.max(3.4, Math.min(8.3, compLogT + dT)),
            logZ: Math.max(-2.6, Math.min(0.4, compLogZ + boxMuller(rng) * 0.2)),
            dlKpc: 0.4 + rng() * 2.8,
            vLosKms: comp.vCenter + boxMuller(rng) * Math.max(8, comp.bDoppler * 0.6),
            weight: 0.25 + rng() * 0.4,
            ionTag: ionShort,
          });
        }
      }
    }

    // 2) Diffuse volume-filling halo / ICM / IGM / disk background gas along the sightline chord
    const nAmbient = 90;
    for (let i = 0; i < nAmbient; i++) {
      const sFrac = rng() * 2 - 1; // [-1, 1] along sightline
      const r3d = Math.hypot(bNorm, sFrac * 1.15);
      const localLogP = baseLogP - 0.85 * Math.log10(Math.max(0.15, r3d / Math.max(0.12, bNorm)));

      let logT: number;
      let logNh: number;
      if (obj.scale === 'ISM' && r3d < 0.65 && rng() < 0.45) {
        // Dense cold/warm ISM + eEOS polytrope
        logNh = -0.6 + rng() * 3.2;
        logT = logNh > -0.2 ? 3.8 + 0.34 * (logNh + 0.2) + boxMuller(rng) * 0.16 : 3.7 + boxMuller(rng) * 0.35;
      } else if (obj.scale === 'CGM' && bNorm < 0.18 && rng() < 0.22) {
        // Inner star-forming eEOS disk intersection at small impact parameter
        logNh = -0.85 + rng() * 1.75;
        logT = 4.0 + 0.36 * (logNh + 0.85) + boxMuller(rng) * 0.14;
      } else if (rng() < 0.32 && obj.scale !== 'ICM') {
        // Photoionized cool-warm locus (~10^4 - 10^4.6 K)
        logT = 4.15 + boxMuller(rng) * 0.24;
        logNh = localLogP - logT + boxMuller(rng) * 0.42;
      } else {
        // Volume-filling virial / WHIM / ICM hot phase
        logT = baseLogTvir - 0.32 * Math.log10(Math.max(0.25, r3d)) + boxMuller(rng) * 0.34;
        logNh = localLogP - logT + boxMuller(rng) * 0.36;
      }

      const logZ = Math.max(
        -2.6,
        Math.min(0.35, -0.65 - 0.65 * Math.min(1.6, r3d) + (logNh + 4.0) * 0.14 + boxMuller(rng) * 0.28),
      );
      parcels.push({
        logNh: Math.max(-7.2, Math.min(3.8, logNh)),
        logT: Math.max(2.2, Math.min(8.5, logT)),
        logZ,
        dlKpc: 1.0 + rng() * 9.0,
        vLosKms: sFrac * (obj.scale === 'ICM' ? 520 : obj.scale === 'ISM' ? 35 : 165) + boxMuller(rng) * 30,
        weight: 0.22 + rng() * 0.35,
      });
    }

    this.phaseParcels = parcels;
  }

  private buildRefRadialPoints(
    ref: PinnedComparisonRef,
    ionKey: AnalysisIonKey,
    targetUnit: CosmicObject['unit'],
  ): RadialSightlinePoint[] {
    const toKpc = unitToKpcFactor(targetUnit);
    if (ref.catalog.length > 0) {
      const refObj: CosmicObject = ref.object ?? {
        id: ref.id,
        name: ref.label,
        scale: ref.scale,
        suite: ref.suite,
        redshift: 0,
        massLabel: '',
        boxSize: 320,
        unit: ref.unit ?? targetUnit,
        cells: 0,
      };
      const pts: RadialSightlinePoint[] = [];
      for (let i = 0; i < ref.catalog.length; i++) {
        const entry = ref.catalog[i];
        const bKpc = Number.isFinite(entry.b_kpc) ? Math.max(0, entry.b_kpc) : 0;
        const bPhys = toKpc > 0 ? bKpc / toKpc : bKpc;
        const directLogN = entry.logN?.[ionKey] ?? entry.logN_aod?.[ionKey];
        let logN: number | null =
          typeof directLogN === 'number' && Number.isFinite(directLogN) && directLogN > 0
            ? directLogN
            : null;
        let isEstimated = false;
        if (logN === null) {
          logN = estimateMissingIonLogN(entry, ionKey, refObj);
          isEstimated = logN !== null;
        }
        if (logN === null || !Number.isFinite(logN)) continue;

        pts.push({
          id: entry.id,
          index: i,
          bPhys,
          bKpc,
          logN,
          azimuthDeg: Number.isFinite(entry.azimuth_deg) ? Number(entry.azimuth_deg) : 0,
          inclinationDeg:
            typeof entry.inclination_deg === 'number' && Number.isFinite(entry.inclination_deg)
              ? entry.inclination_deg
              : orientationToIncDeg(entry.orientation),
          orientation: entry.orientation || 'random',
          isActive: false,
          isStarred: Boolean(entry.star || entry.showcase),
          isEstimated,
          nComp: entry.ions?.[ionKey]?.n_comp ?? entry.n_fit?.[ionKey] ?? 0,
        });
      }
      return pts;
    }

    if (ref.fallbackRadial && ref.fallbackRadial.ion === ionKey && ref.fallbackRadial.points.length > 0) {
      return ref.fallbackRadial.points
        .filter((p) => p.id !== 'custom-ray' && p.id !== 'active-ray')
        .map((p) => ({
          ...p,
          bPhys: toKpc > 0 ? p.bKpc / toKpc : p.bKpc,
          isActive: false,
        }));
    }

    return [];
  }

  private computeRunningIqrProfile(
    pts: RadialSightlinePoint[],
  ): Array<{ b: number; p25: number; med: number; p75: number }> {
    if (pts.length < 4) return [];
    const sorted = [...pts].sort((a, b) => a.bPhys - b.bPhys);
    const bMin = sorted[0].bPhys;
    const bMax = sorted[sorted.length - 1].bPhys;
    if (!(bMax > bMin)) return [];

    const nBins = Math.max(5, Math.min(10, Math.floor(sorted.length / 7)));
    const out: Array<{ b: number; p25: number; med: number; p75: number }> = [];
    for (let i = 0; i < nBins; i++) {
      const i0 = Math.floor((i * sorted.length) / nBins);
      const i1 = Math.max(i0 + 1, Math.floor(((i + 1) * sorted.length) / nBins));
      const slice = sorted.slice(i0, i1);
      if (slice.length === 0) continue;
      const bVals = slice.map((p) => p.bPhys).sort((a, b) => a - b);
      const nVals = slice.map((p) => p.logN).sort((a, b) => a - b);
      out.push({
        b: quantileSorted(bVals, 0.5),
        p25: quantileSorted(nVals, 0.25),
        med: quantileSorted(nVals, 0.5),
        p75: quantileSorted(nVals, 0.75),
      });
    }
    return out;
  }

  private computeRunningProfile(
    pts: RadialSightlinePoint[],
  ): Array<{ b: number; p16: number; med: number; p84: number }> {
    if (pts.length < 4) return [];
    const sorted = [...pts].sort((a, b) => a.bPhys - b.bPhys);
    const bMin = sorted[0].bPhys;
    const bMax = sorted[sorted.length - 1].bPhys;
    if (!(bMax > bMin)) return [];

    // Adaptive quantile bins (equal-count sliding windows for smooth, statistically robust bands)
    const nBins = Math.max(5, Math.min(10, Math.floor(sorted.length / 7)));
    const out: Array<{ b: number; p16: number; med: number; p84: number }> = [];
    for (let i = 0; i < nBins; i++) {
      const i0 = Math.floor((i * sorted.length) / nBins);
      const i1 = Math.max(i0 + 1, Math.floor(((i + 1) * sorted.length) / nBins));
      const slice = sorted.slice(i0, i1);
      if (slice.length === 0) continue;
      const bVals = slice.map((p) => p.bPhys).sort((a, b) => a - b);
      const nVals = slice.map((p) => p.logN).sort((a, b) => a - b);
      out.push({
        b: quantileSorted(bVals, 0.5),
        p16: quantileSorted(nVals, 0.16),
        med: quantileSorted(nVals, 0.5),
        p84: quantileSorted(nVals, 0.84),
      });
    }
    return out;
  }

  private getPhaseBounds(scale: ScaleId): { xMin: number; xMax: number; yMin: number; yMax: number } {
    if (scale === 'ISM') return { xMin: -3.2, xMax: 4.2, yMin: 2.0, yMax: 7.4 };
    if (scale === 'ICM') return { xMin: -6.4, xMax: 0.6, yMin: 3.8, yMax: 8.6 };
    if (scale === 'IGM') return { xMin: -7.2, xMax: -0.6, yMin: 3.2, yMax: 7.8 };
    return { xMin: -6.4, xMax: 1.2, yMin: 3.4, yMax: 7.8 };
  }

  private draw(target: 'both' | 'radial' | 'phase' = 'both'): void {
    const u = this.lastUpdate;
    if (!u || !this.isVisible || this.analysisMode === 'map') return;

    const st = u.state;
    const pal = readAnalysisPalette(st.theme === 'light');
    const isFc = this.analysisMode === 'fc-ion';
    const isLos = this.analysisMode === 'los';
    const isAz = this.analysisMode === 'azimuthal';

    if (target === 'both' || target === 'radial') {
      if (this.radialCssW <= 0 || this.radialCssH <= 0) {
        this.radialCssW = this.radialCanvas.clientWidth;
        this.radialCssH = this.radialCanvas.clientHeight;
      }
      const rw = this.radialCssW;
      const rh = this.radialCssH;
      if (rw > 0 && rh > 0) {
        this.radialCtx.save();
        this.radialCtx.clearRect(0, 0, rw, rh);
        this.radialCtx.fillStyle = pal.cardBg;
        this.radialCtx.fillRect(0, 0, rw, rh);
        this.radialCtx.textBaseline = 'alphabetic';
        this.radialCtx.textAlign = 'left';
        if (isAz) {
          this.azPolarCache = this.drawAzimuthalPolarMap(
            this.radialCtx,
            { x: 0, y: 0, w: rw, h: rh },
            pal,
            st,
            false,
            false,
          );
        } else if (isLos) {
          this.losStateCache = this.drawLosPhysicalState(
            this.radialCtx,
            { x: 0, y: 0, w: rw, h: rh },
            pal,
            st,
            false,
            false,
          );
        } else if (isFc) {
          this.fcCache = this.drawCoveringFraction(
            this.radialCtx,
            { x: 0, y: 0, w: rw, h: rh },
            pal,
            st,
            false,
            false,
          );
        } else {
          this.radialCache = this.drawRadialProfile(
            this.radialCtx,
            { x: 0, y: 0, w: rw, h: rh },
            pal,
            st,
            false,
            false,
          );
        }
        this.radialCtx.restore();
      }
      this.radialBrushOverlay?.redrawPersisted();
    }

    if (target === 'both' || target === 'phase') {
      if (this.phaseCssW <= 0 || this.phaseCssH <= 0) {
        this.phaseCssW = this.phaseCanvas.clientWidth;
        this.phaseCssH = this.phaseCanvas.clientHeight;
      }
      const pw = this.phaseCssW;
      const ph = this.phaseCssH;
      if (pw > 0 && ph > 0) {
        this.phaseCtx.save();
        this.phaseCtx.clearRect(0, 0, pw, ph);
        this.phaseCtx.fillStyle = pal.cardBg;
        this.phaseCtx.fillRect(0, 0, pw, ph);
        this.phaseCtx.textBaseline = 'alphabetic';
        this.phaseCtx.textAlign = 'left';
        if (isAz) {
          this.azProfileCache = this.drawAzimuthalBimodalityProfile(
            this.phaseCtx,
            { x: 0, y: 0, w: pw, h: ph },
            pal,
            st,
            false,
            false,
          );
        } else if (isLos) {
          this.losKinCache = this.drawLosKinematics(
            this.phaseCtx,
            { x: 0, y: 0, w: pw, h: ph },
            pal,
            st,
            false,
            false,
          );
        } else if (isFc) {
          this.ionIonCache = this.drawIonIonDiagnostic(
            this.phaseCtx,
            { x: 0, y: 0, w: pw, h: ph },
            pal,
            st,
            false,
            false,
          );
        } else {
          this.phaseCache = this.drawPhaseDiagram(
            this.phaseCtx,
            { x: 0, y: 0, w: pw, h: ph },
            pal,
            st,
            false,
            false,
          );
        }
        this.phaseCtx.restore();
      }
      this.phaseBrushOverlay?.redrawPersisted();
    }
  }

  private renderToContext(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    isExport: boolean,
    themeOverride?: 'light' | 'dark',
  ): void {
    const u = this.lastUpdate;
    if (!u) return;

    const st = u.state;
    const isLight = themeOverride !== undefined ? themeOverride === 'light' : st.theme === 'light';
    const pal = readAnalysisPalette(isLight);
    const isFc = this.analysisMode === 'fc-ion';
    const isLos = this.analysisMode === 'los';
    const isAz = this.analysisMode === 'azimuthal';

    ctx.save();
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = pal.canvasBg;
    ctx.fillRect(0, 0, w, h);
    ctx.textBaseline = 'alphabetic';
    ctx.textAlign = 'left';

    const headerH = isExport ? 30 : 0;
    if (isExport) {
      const ionOpt = ION_OPTION_MAP.get(this.selectedIon)!;
      const ionXOpt = ION_OPTION_MAP.get(this.selectedIonX)!;
      const activePt = this.radialPoints.find((p) => p.isActive);
      const bounds = getPhysicalRayBounds(st.activeObject);
      const bPhys = Math.max(0, Math.min(bounds.maxImpact, st.ray.impactB * bounds.halfBox));
      const losSrcLabel = this.losFromSalsa
        ? 'SALSA Voronoi LOS Trace'
        : 'Multiphase Sightline Profile';
      const activeTxt = isLos
        ? `   ${u.activeHosted?.sid ? `${u.activeHosted.sid} ` : ''}(b = ${formatPhysicalLength(bPhys, bounds.unit, true)})`
        : activePt
          ? `   Active: ${activePt.id} (b = ${formatPhysicalLength(activePt.bPhys, bounds.unit, true)}, logN = ${activePt.logN.toFixed(2)})`
          : '';
      const modeTxt = isAz
        ? `Azimuthal Bimodality (${ionOpt.key}, N_th = ${this.fcThreshold.toFixed(1)})`
        : isLos
          ? `1D LOS Profile (${losSrcLabel})`
          : isFc
            ? `f_c(${ionOpt.key} > ${this.fcThreshold.toFixed(1)}) & ${ionOpt.key}/${ionXOpt.key}`
            : ionOpt.label;
      const refTxt = !isLos && !isAz && this.pinnedRef
        ? `   vs Ref: ${formatShortCompareLabel(this.pinnedRef.label, this.pinnedRef.rayLabel, 18)}`
        : '';
      const cleanProv = (u.lastProvenance || '').replace(/\s*[\u00b7\u2022]\s*/g, ' / ');
      ctx.fillStyle = pal.cardBg;
      ctx.fillRect(0, 0, w, headerH);
      ctx.strokeStyle = pal.borderHairline;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, headerH - 0.5);
      ctx.lineTo(w, headerH - 0.5);
      ctx.stroke();

      ctx.font = `600 13px ${UI_SANS}`;
      ctx.fillStyle = pal.textPrimary;
      ctx.textBaseline = 'middle';
      ctx.fillText(
        `HaloSight — ${st.activeObject.name} (${st.activeObject.scale})  ${modeTxt}${refTxt}${activeTxt}`,
        12,
        headerH / 2,
      );
      ctx.textAlign = 'right';
      ctx.font = `500 11.5px ${UI_MONO}`;
      ctx.fillStyle = pal.textMuted;
      ctx.fillText(cleanProv, w - 12, headerH / 2);
      ctx.textAlign = 'left';
      ctx.textBaseline = 'alphabetic';
    }

    const availH = Math.max(160, h - headerH);
    const padOuter = 8;
    const gapBetween = 8;
    const useSideBySide = isAz && w >= 760;

    let firstCard: PlotRect;
    let secondCard: PlotRect;
    if (useSideBySide) {
      const cardW = Math.floor((w - padOuter * 2 - gapBetween) * 0.5);
      const cardH = Math.max(120, availH - padOuter * 2);
      firstCard = {
        x: padOuter,
        y: headerH + padOuter,
        w: Math.max(120, cardW),
        h: cardH,
      };
      secondCard = {
        x: firstCard.x + firstCard.w + gapBetween,
        y: headerH + padOuter,
        w: Math.max(120, w - padOuter * 2 - gapBetween - firstCard.w),
        h: cardH,
      };
    } else {
      const topCardH = Math.floor((availH - padOuter * 2 - gapBetween) * 0.5);
      const botCardH = Math.max(80, availH - padOuter * 2 - gapBetween - topCardH);
      firstCard = {
        x: padOuter,
        y: headerH + padOuter,
        w: Math.max(120, w - padOuter * 2),
        h: Math.max(80, topCardH),
      };
      secondCard = {
        x: padOuter,
        y: firstCard.y + firstCard.h + gapBetween,
        w: Math.max(120, w - padOuter * 2),
        h: botCardH,
      };
    }

    if (isAz) {
      const polarLayout = this.drawAzimuthalPolarMap(ctx, firstCard, pal, st, isExport, true);
      const profLayout = this.drawAzimuthalBimodalityProfile(ctx, secondCard, pal, st, isExport, true);
      if (!isExport) {
        this.azPolarCache = polarLayout;
        this.azProfileCache = profLayout;
      }
    } else if (isLos) {
      const stateLayout = this.drawLosPhysicalState(ctx, firstCard, pal, st, isExport, true);
      const kinLayout = this.drawLosKinematics(ctx, secondCard, pal, st, isExport, true);
      if (!isExport) {
        this.losStateCache = stateLayout;
        this.losKinCache = kinLayout;
      }
    } else if (isFc) {
      const fcLayout = this.drawCoveringFraction(ctx, firstCard, pal, st, isExport, true);
      const ionIonLayout = this.drawIonIonDiagnostic(ctx, secondCard, pal, st, isExport, true);
      if (!isExport) {
        this.fcCache = fcLayout;
        this.ionIonCache = ionIonLayout;
      }
    } else {
      const radialLayout = this.drawRadialProfile(ctx, firstCard, pal, st, isExport, true);
      const phaseLayout = this.drawPhaseDiagram(ctx, secondCard, pal, st, isExport, true);
      if (!isExport) {
        this.radialCache = radialLayout;
        this.phaseCache = phaseLayout;
      }
    }

    ctx.restore();
  }

  private drawRadialProfile(
    ctx: CanvasRenderingContext2D,
    card: PlotRect,
    pal: AnalysisPalette,
    st: StudioState,
    isExport: boolean,
    drawCardFrame = true,
  ): RadialPlotCache {
    const obj = st.activeObject;
    const bounds = getPhysicalRayBounds(obj);
    const toKpc = unitToKpcFactor(bounds.unit);
    const ionOpt = ION_OPTION_MAP.get(this.selectedIon)!;

    // Card frame
    if (drawCardFrame) {
      ctx.fillStyle = pal.cardBg;
      ctx.strokeStyle = pal.borderHairline;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(card.x, card.y, card.w, card.h, 8);
      ctx.fill();
      ctx.stroke();
    }

    const plot: PlotRect = {
      x: card.x + 60,
      y: card.y + 30,
      w: Math.max(60, card.w - 74),
      h: Math.max(40, card.h - 68),
    };

    // Compute optional pinned reference radial median + IQR profile
    const ref = this.pinnedRef;
    const refPts = ref ? this.buildRefRadialPoints(ref, this.selectedIon, bounds.unit) : [];
    const refProfile = refPts.length >= 4 ? this.computeRunningIqrProfile(refPts) : [];
    const hasRefOverlay = ref !== null && refProfile.length >= 2;

    // Determine data ranges
    let dataBMax = bounds.maxImpact;
    let dataYMin = Infinity;
    let dataYMax = -Infinity;
    for (const p of this.radialPoints) {
      if (p.bPhys > dataBMax) dataBMax = p.bPhys;
      if (p.logN < dataYMin) dataYMin = p.logN;
      if (p.logN > dataYMax) dataYMax = p.logN;
    }
    if (hasRefOverlay && ref) {
      let refBMax = 0;
      for (const rp of refProfile) {
        if (rp.b > refBMax) refBMax = rp.b;
        if (rp.p25 < dataYMin) dataYMin = rp.p25;
        if (rp.p75 > dataYMax) dataYMax = rp.p75;
      }
      if ((ref.scale === obj.scale || refBMax <= bounds.maxImpact * 4) && refBMax > dataBMax) {
        dataBMax = refBMax;
      }
    }
    const bMin = 0;
    const bMax = Math.max(1e-3, dataBMax * 1.05);

    const obsPts = this.getActiveObsPoints('radial');
    if (obsPts.length > 0 && this.activeObsSurvey) {
      for (const op of obsPts) {
        if (Number.isFinite(op.y)) {
          if (op.y - op.y_err_lo < dataYMin) dataYMin = op.y - op.y_err_lo;
          if (op.y + op.y_err_hi > dataYMax) dataYMax = op.y + op.y_err_hi;
        }
      }
    }

    if (!Number.isFinite(dataYMin) || !Number.isFinite(dataYMax)) {
      dataYMin = 12.0;
      dataYMax = 16.0;
    }
    let yMin = Math.floor((dataYMin - 0.45) * 2) / 2;
    let yMax = Math.ceil((dataYMax + 0.55) * 2) / 2;
    if (yMax - yMin < 2.8) {
      const mid = (yMin + yMax) * 0.5;
      yMin = Math.floor((mid - 1.5) * 2) / 2;
      yMax = Math.ceil((mid + 1.5) * 2) / 2;
    }

    const mapX = (b: number) => plot.x + ((b - bMin) / Math.max(1e-9, bMax - bMin)) * plot.w;
    const mapY = (logN: number) => plot.y + (1 - (logN - yMin) / Math.max(1e-9, yMax - yMin)) * plot.h;

    // Header title + non-overlapping compact top-right legend
    const fullTitleStr = `Radial Column Density — log₁₀ N(${this.selectedIon}) vs. b`;
    const midTitleStr = `Radial — log₁₀ N(${this.selectedIon}) vs. b`;
    const shortTitleStr = `log₁₀ N(${this.selectedIon}) vs. b`;
    const rightEdge = card.x + card.w - 12;

    if (hasRefOverlay && ref) {
      const actName14 = formatShortCompareLabel(obj.name, undefined, 13);
      const refName14 = formatShortCompareLabel(ref.label, undefined, 13);
      const actName8 = formatShortCompareLabel(obj.name, undefined, 8);
      const refName8 = formatShortCompareLabel(ref.label, undefined, 8);
      const legendVariants: Array<{ act: string; refLbl: string }> = [
        { act: `━ Active: ${actName14}`, refLbl: `┅ Ref: ${refName14}` },
        { act: `━ Active: ${actName8}`, refLbl: `┅ Ref: ${refName8}` },
        { act: '━ Active', refLbl: '┅ Ref' },
      ];
      const titleVariants = [fullTitleStr, midTitleStr, shortTitleStr];

      let chosenTitle = shortTitleStr;
      let chosenLegend: { act: string; refLbl: string } | null = null;
      const legendGap = 12;

      outer: for (const tCandidate of titleVariants) {
        ctx.font = `600 13.5px ${UI_SANS}`;
        const tw = ctx.measureText(tCandidate).width;
        const availW = rightEdge - (plot.x + tw + 12);
        ctx.font = `500 11.5px ${UI_MONO}`;
        for (const lv of legendVariants) {
          const totalW = ctx.measureText(lv.act).width + legendGap + ctx.measureText(lv.refLbl).width;
          if (totalW <= availW) {
            chosenTitle = tCandidate;
            chosenLegend = lv;
            break outer;
          }
        }
      }

      ctx.font = `600 13.5px ${UI_SANS}`;
      ctx.fillStyle = pal.textPrimary;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'alphabetic';
      ctx.fillText(chosenTitle, plot.x, card.y + 19);

      if (chosenLegend) {
        ctx.font = `500 11.5px ${UI_MONO}`;
        ctx.textAlign = 'right';
        ctx.fillStyle = pal.compareText;
        ctx.fillText(chosenLegend.refLbl, rightEdge, card.y + 18.5);
        const wRef = ctx.measureText(chosenLegend.refLbl).width;
        ctx.fillStyle = pal.activeCompareText;
        ctx.fillText(chosenLegend.act, rightEdge - wRef - legendGap, card.y + 18.5);
        ctx.textAlign = 'left';
      }
    } else {
      ctx.font = `600 13.5px ${UI_SANS}`;
      const titleW = ctx.measureText(fullTitleStr).width;
      const useTitle = plot.x + titleW + 10 < rightEdge ? fullTitleStr : midTitleStr;
      ctx.fillStyle = pal.textPrimary;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'alphabetic';
      ctx.fillText(useTitle, plot.x, card.y + 19);

      // Compact right legend inside card header
      ctx.font = `500 11.5px ${UI_MONO}`;
      const actLbl = '● Active Ray';
      const medLbl = '━ Median (16–84%)';
      const wActive = ctx.measureText(actLbl).width;
      const wMed = ctx.measureText(medLbl).width;
      const usedTitleW = (() => {
        ctx.font = `600 13.5px ${UI_SANS}`;
        return ctx.measureText(useTitle).width;
      })();
      if (plot.x + usedTitleW + 16 + wActive + 12 + wMed <= rightEdge) {
        ctx.font = `500 11.5px ${UI_MONO}`;
        ctx.textAlign = 'right';
        ctx.fillStyle = pal.accentText;
        ctx.fillText(actLbl, rightEdge, card.y + 18.5);
        ctx.fillStyle = pal.medianStroke;
        ctx.fillText(medLbl, rightEdge - wActive - 12, card.y + 18.5);
        ctx.textAlign = 'left';
      }
    }

    // Plot interior background & gridlines
    const xTicks = niceTicks(bMin, bMax, Math.min(7, Math.max(4, Math.floor(plot.w / 70))));
    const yTicks = niceTicks(yMin, yMax, Math.min(6, Math.max(3, Math.floor(plot.h / 34))));

    ctx.strokeStyle = pal.gridLine;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (const xt of xTicks) {
      const gx = Math.round(mapX(xt)) + 0.5;
      if (gx >= plot.x && gx <= plot.x + plot.w) {
        ctx.moveTo(gx, plot.y);
        ctx.lineTo(gx, plot.y + plot.h);
      }
    }
    for (const yt of yTicks) {
      const gy = Math.round(mapY(yt)) + 0.5;
      if (gy >= plot.y && gy <= plot.y + plot.h) {
        ctx.moveTo(plot.x, gy);
        ctx.lineTo(plot.x + plot.w, gy);
      }
    }
    ctx.stroke();

    // Plot frame hairline
    ctx.strokeStyle = pal.borderHairline;
    ctx.strokeRect(plot.x + 0.5, plot.y + 0.5, plot.w - 1, plot.h - 1);

    // Clipped plot content
    ctx.save();
    ctx.beginPath();
    ctx.rect(plot.x + 1, plot.y + 1, plot.w - 2, plot.h - 2);
    ctx.clip();

    // Subtle R_200c vertical reference marker when within range
    const r200Kpc =
      this.activeCatalog?.galaxy?.R200c_kpc ??
      (obj.r200c && obj.r200c > 0 ? obj.r200c : null);
    if (r200Kpc && toKpc > 0) {
      const r200Phys = r200Kpc / toKpc;
      if (r200Phys > bMin + (bMax - bMin) * 0.08 && r200Phys < bMax * 0.96) {
        const rx = mapX(r200Phys);
        ctx.save();
        ctx.strokeStyle = pal.r200Stroke;
        ctx.lineWidth = 1;
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        ctx.moveTo(rx, plot.y);
        ctx.lineTo(rx, plot.y + plot.h);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.font = `600 11.5px ${UI_MONO}`;
        ctx.fillStyle = pal.accentText;
        ctx.textAlign = rx > plot.x + plot.w - 48 ? 'right' : 'left';
        ctx.fillText('R₂₀₀c', rx + (rx > plot.x + plot.w - 48 ? -5 : 5), plot.y + 14);
        ctx.restore();
      }
    }

    // Pinned reference binned radial median + IQR band (Overlay | Δ Diff | Blink)
    const cmpMode = hasRefOverlay ? this.compareMode : 'overlay';
    const profile = this.computeRunningProfile(this.radialPoints);

    if (cmpMode === 'diff' && hasRefOverlay && profile.length >= 2) {
      // Plot Δlog10 N(b) = log10 N_active(b) - log10 N_ref(b) centered on 0.0
      const interpRef = (bVal: number): number => {
        if (bVal <= refProfile[0].b) return refProfile[0].med;
        const last = refProfile.length - 1;
        if (bVal >= refProfile[last].b) return refProfile[last].med;
        for (let k = 0; k < last; k++) {
          if (bVal >= refProfile[k].b && bVal <= refProfile[k + 1].b) {
            const span = Math.max(1e-9, refProfile[k + 1].b - refProfile[k].b);
            const t = (bVal - refProfile[k].b) / span;
            return refProfile[k].med + t * (refProfile[k + 1].med - refProfile[k].med);
          }
        }
        return refProfile[last].med;
      };
      const diffs = profile.map((p) => ({ b: p.b, d: p.med - interpRef(p.b) }));
      const maxAbs = Math.max(
        0.5,
        ...diffs.map((pt) => Math.abs(pt.d)),
      );
      const mapDiffY = (d: number) =>
        plot.y + (1 - (Math.max(-maxAbs, Math.min(maxAbs, d)) + maxAbs) / (2 * maxAbs)) * plot.h;

      // Clear standard grid interior & draw Δ = 0 baseline
      ctx.save();
      ctx.fillStyle = pal.cardBg;
      ctx.fillRect(plot.x + 1, plot.y + 1, plot.w - 2, plot.h - 2);
      const yZero = mapDiffY(0);
      ctx.strokeStyle = pal.borderStrong;
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.moveTo(plot.x, yZero);
      ctx.lineTo(plot.x + plot.w, yZero);
      ctx.stroke();
      ctx.setLineDash([]);

      // Filled Δlog N(b) area vs 0
      ctx.beginPath();
      ctx.moveTo(mapX(diffs[0].b), yZero);
      for (const pt of diffs) ctx.lineTo(mapX(pt.b), mapDiffY(pt.d));
      ctx.lineTo(mapX(diffs[diffs.length - 1].b), yZero);
      ctx.closePath();
      ctx.fillStyle = pal.activeCompareBandFill;
      ctx.fill();

      // Δlog N(b) line
      ctx.strokeStyle = pal.activeCompareLine;
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      for (let i = 0; i < diffs.length; i++) {
        const sx = mapX(diffs[i].b);
        const sy = mapDiffY(diffs[i].d);
        if (i === 0) ctx.moveTo(sx, sy);
        else ctx.lineTo(sx, sy);
      }
      ctx.stroke();

      // Compact Δ-scale badge inside plot
      ctx.font = `600 11px ${UI_MONO}`;
      ctx.fillStyle = pal.activeCompareText;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillText(`Δlog₁₀ N(b) = Active − Ref  [±${maxAbs.toFixed(2)} dex]`, plot.x + 8, plot.y + 6);
      ctx.restore();
    } else {
      const showRefCurve =
        hasRefOverlay && (cmpMode === 'overlay' || (cmpMode === 'blink' && this.blinkSide === 'ref'));
      const showActCurve =
        !hasRefOverlay || cmpMode === 'overlay' || (cmpMode === 'blink' && this.blinkSide === 'active');

      if (showRefCurve) {
        ctx.save();
        ctx.beginPath();
        for (let i = 0; i < refProfile.length; i++) {
          const sx = mapX(refProfile[i].b);
          const sy = mapY(refProfile[i].p75);
          if (i === 0) ctx.moveTo(sx, sy);
          else ctx.lineTo(sx, sy);
        }
        for (let i = refProfile.length - 1; i >= 0; i--) {
          ctx.lineTo(mapX(refProfile[i].b), mapY(refProfile[i].p25));
        }
        ctx.closePath();
        ctx.fillStyle = pal.compareBandFill;
        ctx.fill();

        // Subtle IQR edges
        ctx.strokeStyle = pal.compareBandStroke;
        ctx.lineWidth = 0.85;
        ctx.setLineDash([2, 3]);
        ctx.beginPath();
        for (let i = 0; i < refProfile.length; i++) {
          const sx = mapX(refProfile[i].b);
          const sy = mapY(refProfile[i].p75);
          if (i === 0) ctx.moveTo(sx, sy);
          else ctx.lineTo(sx, sy);
        }
        ctx.stroke();
        ctx.beginPath();
        for (let i = 0; i < refProfile.length; i++) {
          const sx = mapX(refProfile[i].b);
          const sy = mapY(refProfile[i].p25);
          if (i === 0) ctx.moveTo(sx, sy);
          else ctx.lineTo(sx, sy);
        }
        ctx.stroke();

        // Crisp dashed reference median curve
        ctx.strokeStyle = pal.compareLine;
        ctx.lineWidth = 2.0;
        ctx.setLineDash(cmpMode === 'blink' ? [] : [6, 4]);
        ctx.beginPath();
        for (let i = 0; i < refProfile.length; i++) {
          const sx = mapX(refProfile[i].b);
          const sy = mapY(refProfile[i].med);
          if (i === 0) ctx.moveTo(sx, sy);
          else ctx.lineTo(sx, sy);
        }
        ctx.stroke();
        ctx.setLineDash([]);
        if (cmpMode === 'blink') {
          ctx.font = `600 10.5px ${UI_MONO}`;
          ctx.fillStyle = pal.compareText;
          ctx.textAlign = 'left';
          ctx.textBaseline = 'top';
          ctx.fillText('BLINK: REF', plot.x + 8, plot.y + 6);
        }
        ctx.restore();
      }

      // Running median + 16-84th percentile shaded band (gold when comparing against a pinned ref)
      if (showActCurve && profile.length >= 2) {
        ctx.beginPath();
        for (let i = 0; i < profile.length; i++) {
          const sx = mapX(profile[i].b);
          const sy = mapY(profile[i].p84);
          if (i === 0) ctx.moveTo(sx, sy);
          else ctx.lineTo(sx, sy);
        }
        for (let i = profile.length - 1; i >= 0; i--) {
          ctx.lineTo(mapX(profile[i].b), mapY(profile[i].p16));
        }
        ctx.closePath();
        ctx.fillStyle = hasRefOverlay ? pal.activeCompareBandFill : pal.bandFill;
        ctx.fill();

        ctx.strokeStyle = hasRefOverlay ? pal.activeCompareBandStroke : pal.bandStroke;
        ctx.lineWidth = 0.9;
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        for (let i = 0; i < profile.length; i++) {
          const sx = mapX(profile[i].b);
          const sy = mapY(profile[i].p84);
          if (i === 0) ctx.moveTo(sx, sy);
          else ctx.lineTo(sx, sy);
        }
        ctx.stroke();
        ctx.beginPath();
        for (let i = 0; i < profile.length; i++) {
          const sx = mapX(profile[i].b);
          const sy = mapY(profile[i].p16);
          if (i === 0) ctx.moveTo(sx, sy);
          else ctx.lineTo(sx, sy);
        }
        ctx.stroke();
        ctx.setLineDash([]);

        ctx.strokeStyle = hasRefOverlay ? pal.activeCompareLine : pal.medianStroke;
        ctx.lineWidth = hasRefOverlay ? 2.2 : 2;
        ctx.beginPath();
        for (let i = 0; i < profile.length; i++) {
          const sx = mapX(profile[i].b);
          const sy = mapY(profile[i].med);
          if (i === 0) ctx.moveTo(sx, sy);
          else ctx.lineTo(sx, sy);
        }
        ctx.stroke();
        if (cmpMode === 'blink') {
          ctx.font = `600 10.5px ${UI_MONO}`;
          ctx.fillStyle = pal.activeCompareText;
          ctx.textAlign = 'left';
          ctx.textBaseline = 'top';
          ctx.fillText('BLINK: ACTIVE', plot.x + 8, plot.y + 6);
        }
      }
    }

    // Plot all catalogued sightline dots
    const screenPts: Array<{ pt: RadialSightlinePoint; sx: number; sy: number }> = [];
    let activeScreen: { pt: RadialSightlinePoint; sx: number; sy: number } | null = null;
    const dotRadius = this.radialPoints.length > 220 ? 2.6 : this.radialPoints.length > 90 ? 3.2 : 3.8;

    if (cmpMode !== 'diff' && !(cmpMode === 'blink' && this.blinkSide === 'ref')) {
      const selSt = selectionStore.get();
      const hasSubset = !isExport && selSt.subsets.some((s) => s.enabled);
      const activeSubsetColor =
        selSt.subsets.filter((s) => s.enabled).slice(-1)[0]?.color ?? '#38bdf8';
      const hasRadialPred =
        hasSubset &&
        selSt.subsets.some(
          (s) =>
            s.enabled &&
            s.predicates.some(
              (p) =>
                (p.kind === 'range1d' && p.field === 'radius_kpc') ||
                (p.kind === 'box2d' && p.x_field === 'radius_kpc'),
            ),
        );
      const radialMatchMask = hasRadialPred
        ? evaluateSubsetsOnPoints(selSt.subsets, this.radialPoints, (pt) => ({
            radius_kpc: pt.bKpc,
          }))
        : null;
      const evalBbox = selSt.evaluation?.combined.bbox_kpc ?? null;
      const maxRFromBbox = evalBbox
        ? Math.hypot(
            Math.max(Math.abs(evalBbox[0]), Math.abs(evalBbox[3])),
            Math.max(Math.abs(evalBbox[1]), Math.abs(evalBbox[4])),
          )
        : null;

      for (let i = 0; i < this.radialPoints.length; i++) {
        const pt = this.radialPoints[i];
        const sx = mapX(pt.bPhys);
        const sy = mapY(pt.logN);
        screenPts.push({ pt, sx, sy });
        if (pt.isActive) {
          activeScreen = { pt, sx, sy };
          continue;
        }

        const isHov = !isExport && this.hoveredRadialIdx === i;
        const isMatched = !hasSubset
          ? true
          : radialMatchMask
            ? radialMatchMask[i]
            : maxRFromBbox !== null
              ? pt.bKpc <= maxRFromBbox * 1.05
              : true;

        ctx.save();
        if (hasSubset && !isMatched && !isHov) {
          ctx.globalAlpha = 0.22;
        }
        ctx.beginPath();
        ctx.arc(
          sx,
          sy,
          isHov ? dotRadius + 2.2 : hasSubset && isMatched ? dotRadius + 0.8 : dotRadius,
          0,
          Math.PI * 2,
        );
        if (hasSubset && isMatched) {
          ctx.fillStyle = isHov ? pal.dotHover : activeSubsetColor;
          ctx.fill();
          ctx.strokeStyle = isHov ? pal.gold : pal.cardBg;
          ctx.lineWidth = isHov ? 1.6 : 1.0;
          ctx.stroke();
        } else if (st.colorblindSafe && pt.isEstimated) {
          ctx.fillStyle = pal.cardBg;
          ctx.fill();
          ctx.strokeStyle = isHov ? pal.gold : pal.medianStroke;
          ctx.lineWidth = 1.5;
          ctx.stroke();
        } else {
          ctx.fillStyle = isHov ? pal.dotHover : pal.dotFill;
          ctx.fill();
          ctx.strokeStyle = isHov ? pal.gold : pal.dotStroke;
          ctx.lineWidth = isHov ? 1.6 : 0.8;
          ctx.stroke();
        }
        ctx.restore();
      }
    }

    // Observational survey real-data overlay (error bars, limit arrows, 1-sigma band)
    const activeSurvey = this.activeObsSurvey;
    if (activeSurvey && cmpMode !== 'diff') {
      const obsPal = getObsDrawPalette(pal.isLight, Boolean(st.colorblindSafe));
      const obsIonKey = normalizeCloudyIonKey(this.selectedIon).toLowerCase();
      for (const band of activeSurvey.bands) {
        if (band.quantity.toLowerCase() !== obsIonKey) continue;
        if (
          this.activeObsSubSample &&
          band.sub_sample.toLowerCase() !== this.activeObsSubSample.toLowerCase()
        ) {
          continue;
        }
        drawObsEnvelopeBand(ctx, band, mapX, mapY, obsPal, {
          isSecondary: band.sub_sample.toLowerCase() === 'passive',
          xTransform: (xv) => this.mapObsXToPhysB(xv, null, activeSurvey, obj, bounds.unit),
        });
      }
      if (obsPts.length > 0) {
        const hits = drawObsPoints(ctx, obsPts, activeSurvey, mapX, mapY, obsPal, {
          xTransform: (p) => this.mapObsXToPhysB(p.x, p.x_alt ?? null, activeSurvey, obj, bounds.unit),
          hoveredPt: isExport ? null : this.hoveredObsPoint,
        });
        if (!isExport) {
          this.obsRadialHits = hits;
        }
      } else if (!isExport) {
        this.obsRadialHits = [];
      }
    } else if (!isExport) {
      this.obsRadialHits = [];
    }

    // Hover crosshair drop-lines
    if (!isExport && this.hoveredRadialIdx !== null && screenPts[this.hoveredRadialIdx]) {
      const h = screenPts[this.hoveredRadialIdx];
      ctx.save();
      ctx.strokeStyle = pal.borderStrong;
      ctx.lineWidth = 1;
      ctx.setLineDash([2, 2]);
      ctx.beginPath();
      ctx.moveTo(h.sx, plot.y);
      ctx.lineTo(h.sx, plot.y + plot.h);
      ctx.moveTo(plot.x, h.sy);
      ctx.lineTo(plot.x + plot.w, h.sy);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();
    }

    // Glowing gold highlight on the active sightline
    if (activeScreen) {
      const { sx, sy, pt } = activeScreen;
      // Subtle guide crosshairs to axes
      ctx.save();
      ctx.strokeStyle = pal.accentBorder;
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(sx, sy);
      ctx.lineTo(sx, plot.y + plot.h);
      ctx.moveTo(plot.x, sy);
      ctx.lineTo(sx, sy);
      ctx.stroke();
      ctx.setLineDash([]);

      // Radial gold glow halo
      const grad = ctx.createRadialGradient(sx, sy, 2, sx, sy, 15);
      grad.addColorStop(0, pal.goldGlow);
      grad.addColorStop(1, 'rgba(251, 191, 36, 0)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(sx, sy, 15, 0, Math.PI * 2);
      ctx.fill();

      // Outer ring + crisp gold core
      ctx.strokeStyle = pal.goldBright;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(sx, sy, 7.2, 0, Math.PI * 2);
      ctx.stroke();

      ctx.fillStyle = pal.goldBright;
      ctx.strokeStyle = pal.cardBg;
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.arc(sx, sy, 4.6, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      // Compact active callout tag
      const tag = `logN ${pt.logN.toFixed(2)}`;
      ctx.font = `600 11.5px ${UI_MONO}`;
      const tw = ctx.measureText(tag).width + 10;
      const tx = sx + 11 + tw > plot.x + plot.w - 2 ? sx - tw - 10 : sx + 10;
      const ty = Math.max(plot.y + 4, Math.min(plot.y + plot.h - 22, sy - 9.5));
      ctx.fillStyle = pal.isLight ? 'rgba(252,250,242,0.94)' : 'rgba(20,18,13,0.92)';
      ctx.strokeStyle = pal.gold;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(tx, ty, tw, 19, 4);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = pal.accentText;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(tag, tx + 5, ty + 10);
      ctx.restore();
    }

    // Subtle "Click any dot to jump sightline" hint in bottom-left of plot if uncluttered
    if (!isExport && plot.w >= 260 && plot.h >= 95) {
      ctx.font = `500 11.5px ${UI_SANS}`;
      ctx.fillStyle = pal.textMuted;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'bottom';
      ctx.fillText('Click any sightline dot to jump 3D ray & spectra', plot.x + 8, plot.y + plot.h - 6);
    }

    ctx.restore(); // end radial clip

    // X-axis ticks & title
    ctx.textBaseline = 'alphabetic';
    ctx.font = `500 11.5px ${UI_MONO}`;
    ctx.fillStyle = pal.textMuted;
    ctx.textAlign = 'center';
    for (const xt of xTicks) {
      const gx = mapX(xt);
      if (gx < plot.x - 2 || gx > plot.x + plot.w + 2) continue;
      ctx.fillText(formatTickValue(xt), gx, plot.y + plot.h + 15);
    }
    ctx.font = `500 12px ${UI_SANS}`;
    ctx.fillStyle = pal.textSecondary;
    drawMathText(ctx, `Impact Parameter  b  [${bounds.unit}]`, plot.x + plot.w / 2, plot.y + plot.h + 32, { align: 'center' });

    // Y-axis ticks & rotated title
    ctx.font = `500 11.5px ${UI_MONO}`;
    ctx.fillStyle = pal.textMuted;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (const yt of yTicks) {
      const gy = mapY(yt);
      if (gy < plot.y - 2 || gy > plot.y + plot.h + 2) continue;
      ctx.fillText(formatTickValue(yt), plot.x - 7, gy);
    }
    ctx.save();
    ctx.translate(card.x + 16, plot.y + plot.h / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.font = `500 12px ${UI_SANS}`;
    ctx.fillStyle = pal.textSecondary;
    drawMathText(ctx, `log_10 N(${ionOpt.key}) [cm^-2]`, 0, 0, { align: 'center', baseline: 'middle' });
    ctx.restore();

    return { rect: plot, bMin, bMax, yMin, yMax, unit: bounds.unit, screenPts };
  }

  private drawPhaseDiagram(
    ctx: CanvasRenderingContext2D,
    card: PlotRect,
    pal: AnalysisPalette,
    st: StudioState,
    isExport: boolean,
    drawCardFrame = true,
  ): PhasePlotCache {
    const obj = st.activeObject;
    const { xMin, xMax, yMin, yMax } = this.getPhaseBounds(obj.scale);

    // Card frame
    if (drawCardFrame) {
      ctx.fillStyle = pal.cardBg;
      ctx.strokeStyle = pal.borderHairline;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(card.x, card.y, card.w, card.h, 8);
      ctx.fill();
      ctx.stroke();
    }

    const activeLocus = this.activeCloudySlice;
    const fIonKey = activeLocus?.ion ?? normalizeCloudyIonKey(this.selectedIon);
    const fIonMax = Math.max(0.25, activeLocus?.fMax ?? 0.25);

    const showColorbar =
      (this.phaseColorMode === 'metallicity' || this.phaseColorMode === 'fion') && card.w >= 320;
    const cbWidth = showColorbar ? (this.phaseColorMode === 'fion' ? 60 : 52) : 0;

    const plot: PlotRect = {
      x: card.x + 60,
      y: card.y + 30,
      w: Math.max(60, card.w - 74 - cbWidth),
      h: Math.max(40, card.h - 68),
    };

    const mapX = (logNh: number) => plot.x + ((logNh - xMin) / (xMax - xMin)) * plot.w;
    const mapY = (logT: number) => plot.y + (1 - (logT - yMin) / (yMax - yMin)) * plot.h;

    // Header title + phase/source legend
    ctx.font = `600 13.5px ${UI_SANS}`;
    ctx.fillStyle = pal.textPrimary;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    const srcTag = this.phaseFromRustSamples ? 'Voronoi Cells' : 'Multiphase Locus';
    const phaseTitle = `Sightline T–nH Phase Diagram — ${srcTag}`;
    ctx.fillText(phaseTitle, plot.x, card.y + 19);
    const phaseTitleW = ctx.measureText(phaseTitle).width;
    const phaseRightEdge = card.x + card.w - 12;

    if (this.phaseColorMode === 'phase') {
      ctx.font = `500 11.5px ${UI_MONO}`;
      const hotLbl = '● Hot >5.5';
      const warmLbl = '● Warm 4.5–5.5';
      const coldLbl = '● Cold <4.5';
      const wHot = ctx.measureText(hotLbl).width;
      const wWarm = ctx.measureText(warmLbl).width;
      const wCold = ctx.measureText(coldLbl).width;
      if (plot.x + phaseTitleW + 16 + wHot + wWarm + wCold + 24 <= phaseRightEdge) {
        ctx.textAlign = 'right';
        ctx.fillStyle = pal.phaseHot;
        ctx.fillText(hotLbl, phaseRightEdge, card.y + 18.5);
        ctx.fillStyle = pal.phaseWarm;
        ctx.fillText(warmLbl, phaseRightEdge - wHot - 12, card.y + 18.5);
        ctx.fillStyle = pal.phaseCold;
        ctx.fillText(coldLbl, phaseRightEdge - wHot - wWarm - 24, card.y + 18.5);
        ctx.textAlign = 'left';
      }
    } else if (this.phaseColorMode === 'metallicity') {
      ctx.font = `500 11.5px ${UI_MONO}`;
      const legTxt = '◆ Voigt comps  log₁₀(Z/Z☉)';
      if (plot.x + phaseTitleW + 16 + ctx.measureText(legTxt).width <= phaseRightEdge) {
        ctx.fillStyle = pal.textMuted;
        ctx.textAlign = 'right';
        ctx.fillText(legTxt, phaseRightEdge, card.y + 18.5);
        ctx.textAlign = 'left';
      }
    } else if (this.phaseColorMode === 'fion') {
      ctx.font = `500 11.5px ${UI_MONO}`;
      const legTxt = `◆ Voigt comps  CLOUDY f(${fIonKey})`;
      if (plot.x + phaseTitleW + 16 + ctx.measureText(legTxt).width <= phaseRightEdge) {
        ctx.fillStyle = pal.textMuted;
        ctx.textAlign = 'right';
        ctx.fillText(legTxt, phaseRightEdge, card.y + 18.5);
        ctx.textAlign = 'left';
      }
    }

    // Gridlines
    const xTicks = niceTicks(xMin, xMax, Math.min(7, Math.max(4, Math.floor(plot.w / 68))));
    const yTicks = niceTicks(yMin, yMax, Math.min(6, Math.max(3, Math.floor(plot.h / 34))));

    ctx.strokeStyle = pal.gridLine;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (const xt of xTicks) {
      const gx = Math.round(mapX(xt)) + 0.5;
      if (gx >= plot.x && gx <= plot.x + plot.w) {
        ctx.moveTo(gx, plot.y);
        ctx.lineTo(gx, plot.y + plot.h);
      }
    }
    for (const yt of yTicks) {
      const gy = Math.round(mapY(yt)) + 0.5;
      if (gy >= plot.y && gy <= plot.y + plot.h) {
        ctx.moveTo(plot.x, gy);
        ctx.lineTo(plot.x + plot.w, gy);
      }
    }
    ctx.stroke();

    ctx.strokeStyle = pal.borderHairline;
    ctx.strokeRect(plot.x + 0.5, plot.y + 0.5, plot.w - 1, plot.h - 1);

    // Clipped phase-diagram content
    ctx.save();
    ctx.beginPath();
    ctx.rect(plot.x + 1, plot.y + 1, plot.w - 2, plot.h - 2);
    ctx.clip();

    // Subtle constant thermal-pressure isobars (log10(P/k_B) = log nH + log T)
    ctx.save();
    ctx.strokeStyle = pal.isobarStroke;
    ctx.lineWidth = 0.9;
    ctx.setLineDash([2, 4]);
    for (const logP of [-1, 1, 3, 5]) {
      const yAtLeft = logP - xMin;
      const yAtRight = logP - xMax;
      ctx.beginPath();
      ctx.moveTo(mapX(xMin), mapY(yAtLeft));
      ctx.lineTo(mapX(xMax), mapY(yAtRight));
      ctx.stroke();
    }
    ctx.setLineDash([]);
    ctx.restore();

    // Annotated ISM / CGM / ICM Phase Contours
    const contours: Array<{
      label: string;
      cx: number;
      cy: number;
      rx: number;
      ry: number;
      rotDeg?: number;
    }> = [
      { label: 'Cool Cloud', cx: -2.0, cy: 4.15, rx: 1.35, ry: 0.42, rotDeg: -4 },
      { label: 'Warm–Hot CGM', cx: -4.1, cy: 5.25, rx: 1.3, ry: 0.55, rotDeg: -10 },
      { label: 'Virial / ICM', cx: -3.7, cy: 6.75, rx: 1.65, ry: 0.85, rotDeg: 6 },
      { label: 'eEOS Disk', cx: 0.35, cy: 4.45, rx: 1.15, ry: 0.42, rotDeg: -16 },
    ];

    const contourLabels: Array<{ text: string; x: number; y: number }> = [];
    ctx.save();
    for (const reg of contours) {
      const cxPx = mapX(reg.cx);
      const cyPx = mapY(reg.cy);
      const rxPx = (reg.rx / (xMax - xMin)) * plot.w;
      const ryPx = (reg.ry / (yMax - yMin)) * plot.h;
      if (cxPx + rxPx < plot.x || cxPx - rxPx > plot.x + plot.w) continue;
      if (cyPx + ryPx < plot.y || cyPx - ryPx > plot.y + plot.h) continue;

      ctx.save();
      ctx.translate(cxPx, cyPx);
      if (reg.rotDeg) ctx.rotate((reg.rotDeg * Math.PI) / 180);
      ctx.fillStyle = pal.contourFill;
      ctx.strokeStyle = pal.contourStroke;
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.ellipse(0, 0, Math.max(8, rxPx), Math.max(6, ryPx), 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();

      // Subtle phase label inside/near contour (painted over parcels with crisp halo)
      const lblX = Math.max(plot.x + 28, Math.min(plot.x + plot.w - 30, cxPx));
      const lblY = Math.max(plot.y + 12, Math.min(plot.y + plot.h - 8, cyPx - ryPx * 0.45));
      contourLabels.push({ text: reg.label, x: lblX, y: lblY });
    }
    ctx.restore();

    // Exact CLOUDY c17.03 Ionization Fraction Contours (f_ion >= 0.05, 0.25, 0.50) behind gas cells
    const cloudySlice = this.showCloudyContours ? this.activeCloudySlice : null;
    if (cloudySlice && this.activeCloudySliceKey) {
      const bandCanvas = getCloudyBandCanvas(
        cloudySlice,
        this.activeCloudySliceKey,
        pal.isLight,
        xMin,
        xMax,
        yMin,
        yMax,
      );
      if (bandCanvas) {
        ctx.save();
        ctx.imageSmoothingEnabled = true;
        ctx.drawImage(bandCanvas, plot.x, plot.y, plot.w, plot.h);
        ctx.restore();
      }

      const strokePolylines = (
        lines: CloudyContourPolyline[],
        strokeStyle: string,
        lineWidth: number,
        dash: number[],
      ): void => {
        if (lines.length === 0) return;
        ctx.save();
        ctx.strokeStyle = strokeStyle;
        ctx.lineWidth = lineWidth;
        ctx.lineJoin = 'round';
        ctx.lineCap = 'round';
        ctx.setLineDash(dash);
        ctx.beginPath();
        for (const poly of lines) {
          if (poly.length < 2) continue;
          ctx.moveTo(mapX(poly[0][0]), mapY(poly[0][1]));
          for (let k = 1; k < poly.length; k++) {
            ctx.lineTo(mapX(poly[k][0]), mapY(poly[k][1]));
          }
        }
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.restore();
      };

      // f_ion = 0.05 outer boundary (subtle cyan/emerald hairline)
      strokePolylines(
        cloudySlice.contours05,
        pal.isLight ? 'rgba(2, 132, 199, 0.44)' : 'rgba(56, 189, 248, 0.38)',
        0.9,
        [],
      );
      // f_ion = 0.25 medium contour (dashed boundary)
      strokePolylines(
        cloudySlice.contours25,
        pal.isLight ? 'rgba(2, 132, 199, 0.80)' : 'rgba(56, 189, 248, 0.74)',
        1.25,
        [5, 3.5],
      );
      // f_ion = 0.50 peak core boundary (brighter solid curve)
      strokePolylines(
        cloudySlice.contours50,
        pal.isLight ? 'rgba(3, 105, 161, 0.94)' : 'rgba(125, 211, 252, 0.92)',
        1.6,
        [],
      );
    }

    // Temperature phase divider lines when in T-phase mode (log T = 4.5, 5.5)
    if (this.phaseColorMode === 'phase') {
      ctx.save();
      ctx.strokeStyle = pal.borderStrong;
      ctx.lineWidth = 0.8;
      ctx.setLineDash([3, 4]);
      for (const tSplit of [4.5, 5.5]) {
        const sy = mapY(tSplit);
        if (sy > plot.y + 4 && sy < plot.y + plot.h - 4) {
          ctx.beginPath();
          ctx.moveTo(plot.x, sy);
          ctx.lineTo(plot.x + plot.w, sy);
          ctx.stroke();
        }
      }
      ctx.setLineDash([]);
      ctx.restore();
    }

    // Plot gas parcels (ambient first, Voigt component anchors on top)
    const parcelFillColor = (parcel: PhaseParcelPoint): string => {
      if (this.phaseColorMode === 'metallicity') {
        return metallicityColor(parcel.logZ, pal.isLight);
      }
      if (this.phaseColorMode === 'fion') {
        const fVal = sampleCloudyFion(activeLocus, parcel.logNh, parcel.logT);
        return fionColor(fVal, fIonMax, pal.isLight);
      }
      return phaseColor(parcel.logT, pal);
    };

    const selState = selectionStore.get();
    const hasPhaseSubset = !isExport && selState.subsets.some((s) => s.enabled);
    const activePhaseSubsetColor =
      selState.subsets.filter((s) => s.enabled).slice(-1)[0]?.color ?? '#38bdf8';
    const phaseMatchMask = hasPhaseSubset
      ? evaluateSubsetsOnPoints(selState.subsets, this.phaseParcels, (parcel) => ({
          log10_nh: parcel.logNh,
          log10_t: parcel.logT,
          log10_z: parcel.logZ,
          vlos_kms: parcel.vLosKms ?? 0,
        }))
      : null;

    const screenPts: Array<{ parcel: PhaseParcelPoint; sx: number; sy: number }> = [];
    for (let i = 0; i < this.phaseParcels.length; i++) {
      const parcel = this.phaseParcels[i];
      const sx = mapX(parcel.logNh);
      const sy = mapY(parcel.logT);
      screenPts.push({ parcel, sx, sy });
      if (parcel.isComponent) continue;

      const isHov = !isExport && this.hoveredPhaseIdx === i;
      const isMatched = !hasPhaseSubset || Boolean(phaseMatchMask?.[i]);
      const col = parcelFillColor(parcel);
      const rad =
        2.2 + parcel.weight * 2.2 + (isHov ? 2.2 : hasPhaseSubset && isMatched ? 1.1 : 0);

      ctx.save();
      ctx.globalAlpha = isHov
        ? 1.0
        : hasPhaseSubset
          ? isMatched
            ? 0.96
            : 0.16
          : this.phaseColorMode === 'fion'
            ? pal.isLight
              ? 0.78
              : 0.84
            : pal.isLight
              ? 0.72
              : 0.78;
      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.arc(sx, sy, rad, 0, Math.PI * 2);
      ctx.fill();
      if (isHov) {
        ctx.strokeStyle = pal.textPrimary;
        ctx.lineWidth = 1.4;
        ctx.stroke();
      } else if (hasPhaseSubset && isMatched) {
        ctx.strokeStyle = activePhaseSubsetColor;
        ctx.lineWidth = 1.25;
        ctx.stroke();
      }
      ctx.restore();
    }

    // Draw Voigt component anchor diamonds on top
    for (let i = 0; i < screenPts.length; i++) {
      const { parcel, sx, sy } = screenPts[i];
      if (!parcel.isComponent) continue;
      const isHov = !isExport && this.hoveredPhaseIdx === i;
      const isMatched = !hasPhaseSubset || Boolean(phaseMatchMask?.[i]);
      const col = parcelFillColor(parcel);
      const r = isHov ? 6.2 : hasPhaseSubset && isMatched ? 5.2 : 4.4;

      ctx.save();
      if (hasPhaseSubset && !isMatched && !isHov) {
        ctx.globalAlpha = 0.2;
      }
      ctx.fillStyle = col;
      ctx.strokeStyle = isHov
        ? pal.goldBright
        : hasPhaseSubset && isMatched
          ? activePhaseSubsetColor
          : pal.cardBg;
      ctx.lineWidth = isHov ? 1.8 : hasPhaseSubset && isMatched ? 1.7 : 1.3;
      ctx.beginPath();
      ctx.moveTo(sx, sy - r);
      ctx.lineTo(sx + r, sy);
      ctx.lineTo(sx, sy + r);
      ctx.lineTo(sx - r, sy);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }

    // Draw contour labels on top with subtle halo so they stay legible over dense parcel clusters
    if (contourLabels.length > 0) {
      ctx.save();
      ctx.font = `600 11.5px ${UI_SANS}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.lineJoin = 'round';
      ctx.lineWidth = 3;
      ctx.strokeStyle = pal.cardBg;
      ctx.fillStyle = pal.contourLabel;
      for (const lbl of contourLabels) {
        ctx.strokeText(lbl.text, lbl.x, lbl.y);
        ctx.fillText(lbl.text, lbl.x, lbl.y);
      }
      ctx.restore();
    }

    // Non-overlapping top-left CLOUDY micro-tag & compact contour key
    if (cloudySlice && plot.w >= 170 && plot.h >= 70) {
      ctx.save();
      const modelSpec = CLOUDY_MODEL_SPECS[cloudySlice.model ?? this.selectedCloudyModel];
      const fullTag = `${modelSpec.badgeLong} ${cloudySlice.ion}  f_max=${cloudySlice.fMax.toFixed(2)}  CIE logT=${cloudySlice.ciePeakLogT.toFixed(2)}`;
      const midTag = `${modelSpec.badgeShort} ${cloudySlice.ion}  f_max=${cloudySlice.fMax.toFixed(2)}  CIE logT=${cloudySlice.ciePeakLogT.toFixed(1)}`;
      const shortTag = `${modelSpec.badgeShort} ${cloudySlice.ion}  f=${cloudySlice.fMax.toFixed(2)}`;
      ctx.font = `600 11.5px ${UI_MONO}`;
      const maxBadgeW = plot.w - 14;
      const tagText =
        ctx.measureText(fullTag).width + 20 <= maxBadgeW
          ? fullTag
          : ctx.measureText(midTag).width + 20 <= maxBadgeW
            ? midTag
            : shortTag;
      if (!isExport) {
        this.phaseCanvas.dataset.activeCloudyModel = modelSpec.id;
        this.phaseCanvas.dataset.cloudyBadgeLabel = tagText;
      }
      const bw = Math.min(maxBadgeW, ctx.measureText(tagText).width + 20);
      const bh = 20;
      const bx = plot.x + 6;
      const by = plot.y + 6;

      ctx.fillStyle = pal.isLight ? 'rgba(248, 251, 253, 0.93)' : 'rgba(13, 18, 28, 0.88)';
      ctx.strokeStyle = pal.isLight ? 'rgba(2, 132, 199, 0.48)' : 'rgba(56, 189, 248, 0.45)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(bx, by, bw, bh, 4);
      ctx.fill();
      ctx.stroke();

      // Subtle cyan/sky indicator dot
      ctx.fillStyle = pal.isLight ? '#0284c7' : '#38bdf8';
      ctx.beginPath();
      ctx.arc(bx + 8, by + bh * 0.5, 2.5, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = pal.isLight ? '#075985' : '#bae6fd';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(tagText, bx + 15, by + bh * 0.5 + 0.5);

      // Compact bottom-left contour level key (f_ion >= 0.05 / 0.25 / 0.50)
      if (plot.w >= 260 && plot.h >= 104) {
        const keyText = 'f_ion: ≥0.05   ┄0.25   ━0.50';
        ctx.font = `500 11.5px ${UI_MONO}`;
        const kw = ctx.measureText(keyText).width + 12;
        const kh = 19;
        const kx = plot.x + 6;
        const ky = plot.y + plot.h - kh - 6;
        ctx.fillStyle = pal.isLight ? 'rgba(248, 251, 253, 0.88)' : 'rgba(13, 18, 28, 0.82)';
        ctx.strokeStyle = pal.isLight ? 'rgba(2, 132, 199, 0.30)' : 'rgba(56, 189, 248, 0.30)';
        ctx.lineWidth = 0.8;
        ctx.beginPath();
        ctx.roundRect(kx, ky, kw, kh, 4);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = pal.isLight ? '#0369a1' : '#7dd3fc';
        ctx.fillText(keyText, kx + 6, ky + kh * 0.5 + 0.5);
      }
      ctx.restore();
    }

    ctx.restore(); // end phase clip

    // Metallicity or CLOUDY f_ion Colorbar on right edge of phase plot
    if (showColorbar) {
      const cbX = plot.x + plot.w + 9;
      const cbW = 8;
      if (this.phaseColorMode === 'fion') {
        const cbTitle = `f(${fIonKey})`;
        ctx.font = `600 10.5px ${UI_MONO}`;
        ctx.fillStyle = pal.textSecondary;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'top';
        ctx.fillText(cbTitle, cbX, plot.y + 2, Math.max(36, card.x + card.w - cbX - 4));

        const cbY = plot.y + 18;
        const cbH = Math.max(24, plot.h - 22);
        const grad = ctx.createLinearGradient(0, cbY + cbH, 0, cbY);
        for (let i = 0; i <= 10; i++) {
          const frac = i / 10;
          grad.addColorStop(frac, fionColor(frac * fIonMax, fIonMax, pal.isLight));
        }
        ctx.fillStyle = grad;
        ctx.strokeStyle = pal.borderHairline;
        ctx.lineWidth = 0.8;
        ctx.beginPath();
        ctx.roundRect(cbX, cbY, cbW, cbH, 3);
        ctx.fill();
        ctx.stroke();

        ctx.font = `500 11px ${UI_MONO}`;
        ctx.fillStyle = pal.textMuted;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(fIonMax.toFixed(2), cbX + cbW + 4, cbY + 5);
        if (cbH >= 44) {
          ctx.fillText((fIonMax * 0.5).toFixed(2), cbX + cbW + 4, cbY + cbH * 0.5);
        }
        ctx.fillText('0.00', cbX + cbW + 4, cbY + cbH - 5);
      } else {
        const cbY = plot.y + 4;
        const cbH = Math.max(24, plot.h - 8);
        const grad = ctx.createLinearGradient(0, cbY + cbH, 0, cbY);
        for (let i = 0; i <= 8; i++) {
          const frac = i / 8;
          grad.addColorStop(frac, metallicityColor(-2.5 + frac * 2.8, pal.isLight));
        }
        ctx.fillStyle = grad;
        ctx.strokeStyle = pal.borderHairline;
        ctx.lineWidth = 0.8;
        ctx.beginPath();
        ctx.roundRect(cbX, cbY, cbW, cbH, 3);
        ctx.fill();
        ctx.stroke();

        ctx.font = `500 11.5px ${UI_MONO}`;
        ctx.fillStyle = pal.textMuted;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText('+0.3', cbX + cbW + 4, cbY + 5);
        ctx.fillText('-1.1', cbX + cbW + 4, cbY + cbH * 0.5);
        ctx.fillText('-2.5', cbX + cbW + 4, cbY + cbH - 5);
      }
    }

    // X-axis ticks & title
    ctx.textBaseline = 'alphabetic';
    ctx.font = `500 11.5px ${UI_MONO}`;
    ctx.fillStyle = pal.textMuted;
    ctx.textAlign = 'center';
    for (const xt of xTicks) {
      const gx = mapX(xt);
      if (gx < plot.x - 2 || gx > plot.x + plot.w + 2) continue;
      ctx.fillText(formatTickValue(xt), gx, plot.y + plot.h + 15);
    }
    ctx.font = `500 12px ${UI_SANS}`;
    ctx.fillStyle = pal.textSecondary;
    drawMathText(ctx, 'Hydrogen Density  log_10 n_H  [cm^-3]', plot.x + plot.w / 2, plot.y + plot.h + 32, { align: 'center' });

    // Y-axis ticks & rotated title
    ctx.font = `500 11.5px ${UI_MONO}`;
    ctx.fillStyle = pal.textMuted;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (const yt of yTicks) {
      const gy = mapY(yt);
      if (gy < plot.y - 2 || gy > plot.y + plot.h + 2) continue;
      ctx.fillText(formatTickValue(yt), plot.x - 7, gy);
    }
    ctx.save();
    ctx.translate(card.x + 16, plot.y + plot.h / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.font = `500 12px ${UI_SANS}`;
    ctx.fillStyle = pal.textSecondary;
    drawMathText(ctx, 'Temperature  log_10 T  [K]', 0, 0, { align: 'center', baseline: 'middle' });
    ctx.restore();

    return { rect: plot, xMin, xMax, yMin, yMax, screenPts };
  }

  private drawCoveringFraction(
    ctx: CanvasRenderingContext2D,
    card: PlotRect,
    pal: AnalysisPalette,
    st: StudioState,
    isExport: boolean,
    drawCardFrame = true,
  ): CoveringFractionPlotCache {
    const obj = st.activeObject;
    const bounds = getPhysicalRayBounds(obj);
    const toKpc = unitToKpcFactor(bounds.unit);
    const ionOpt = ION_OPTION_MAP.get(this.selectedIon)!;

    if (drawCardFrame) {
      ctx.fillStyle = pal.cardBg;
      ctx.strokeStyle = pal.borderHairline;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(card.x, card.y, card.w, card.h, 8);
      ctx.fill();
      ctx.stroke();
    }

    const plot: PlotRect = {
      x: card.x + 60,
      y: card.y + 32,
      w: Math.max(60, card.w - 74),
      h: Math.max(40, card.h - 70),
    };

    // Compute optional pinned reference covering fraction with the exact same N_th slider and ionY
    const ref = this.pinnedRef;
    const refPts = ref ? this.buildRefRadialPoints(ref, this.selectedIon, bounds.unit) : [];
    const refFcData = refPts.length > 0 ? this.computeCoveringFractionBins(refPts, this.fcThreshold) : null;
    const hasRefOverlay = ref !== null && refFcData !== null && refFcData.bins.length >= 1;

    let dataBMax = bounds.maxImpact;
    for (const p of this.radialPoints) {
      if (p.bPhys > dataBMax) dataBMax = p.bPhys;
    }
    if (hasRefOverlay && ref && refFcData) {
      let refBMax = 0;
      for (const b of refFcData.bins) {
        if (b.bHi > refBMax) refBMax = b.bHi;
      }
      if ((ref.scale === obj.scale || refBMax <= bounds.maxImpact * 4) && refBMax > dataBMax) {
        dataBMax = refBMax;
      }
    }
    const bMin = 0;
    const bMax = Math.max(1e-3, dataBMax * 1.05);

    const { bins, overallK, overallN, overallFc, overallLo, overallHi } =
      this.computeCoveringFractionBins(this.radialPoints, this.fcThreshold);

    // Slight vertical margin inside plot so markers at f_c = 0.0 and 1.0 are never clipped in half
    const yPad = Math.max(6, Math.min(10, plot.h * 0.055));
    const mapX = (b: number) => plot.x + ((b - bMin) / Math.max(1e-9, bMax - bMin)) * plot.w;
    const mapY = (fc: number) => plot.y + yPad + (1 - Math.max(0, Math.min(1, fc))) * (plot.h - yPad * 2);

    // Header title + top-right legend / overall f_c pill (zero overlap guaranteed)
    const titleStr = `Radial Covering Fraction — f_c(${ionOpt.key} > 10^${this.fcThreshold.toFixed(1)} cm⁻²)`;
    const compactTitleStr = `Covering Fraction — f_c(${ionOpt.key} > ${this.fcThreshold.toFixed(1)})`;
    const miniTitleStr = `f_c(${ionOpt.key} > ${this.fcThreshold.toFixed(1)})`;

    if (hasRefOverlay && ref && refFcData) {
      const rightEdge = card.x + card.w - 10;
      const refShort = formatShortCompareLabel(ref.label, undefined, 10);
      const legendPairs: Array<{ act: string; refLbl: string }> = [
        { act: `━ Active ${overallFc.toFixed(2)}`, refLbl: `┅ Ref ${refShort} ${refFcData.overallFc.toFixed(2)}` },
        { act: `━ Active ${overallFc.toFixed(2)}`, refLbl: `┅ Ref ${refFcData.overallFc.toFixed(2)}` },
        { act: '━ Active', refLbl: '┅ Ref' },
      ];
      const titleCandidates = [titleStr, compactTitleStr, miniTitleStr];
      const sepGap = 12;

      let chosenTitle = miniTitleStr;
      let chosenPair: { act: string; refLbl: string } | null = null;
      outerFc: for (const tc of titleCandidates) {
        ctx.font = `600 13.5px ${UI_SANS}`;
        const tw = measureMathText(ctx, tc).width;
        const availW = rightEdge - (plot.x + tw + 12);
        ctx.font = `500 11.5px ${UI_MONO}`;
        for (const lp of legendPairs) {
          const pillW = ctx.measureText(lp.act).width + sepGap + ctx.measureText(lp.refLbl).width + 16;
          if (pillW <= availW) {
            chosenTitle = tc;
            chosenPair = lp;
            break outerFc;
          }
        }
      }

      ctx.font = `600 13.5px ${UI_SANS}`;
      drawMathText(ctx, chosenTitle, plot.x, card.y + 20, {
        align: 'left',
        baseline: 'alphabetic',
        color: pal.textPrimary,
      });

      if (chosenPair) {
        ctx.save();
        ctx.font = `500 11.5px ${UI_MONO}`;
        const wAct = ctx.measureText(chosenPair.act).width;
        const wRef = ctx.measureText(chosenPair.refLbl).width;
        const bw = wAct + sepGap + wRef + 16;
        const bh = 20;
        const bx = rightEdge - bw;
        const by = card.y + 5;
        ctx.fillStyle = pal.isLight ? 'rgba(244, 244, 238, 0.94)' : 'rgba(22, 24, 30, 0.92)';
        ctx.strokeStyle = pal.borderStrong;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.roundRect(bx, by, bw, bh, 5);
        ctx.fill();
        ctx.stroke();

        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = pal.activeCompareText;
        ctx.fillText(chosenPair.act, bx + 8, by + bh * 0.5 + 0.5);
        ctx.fillStyle = pal.compareText;
        ctx.fillText(chosenPair.refLbl, bx + 8 + wAct + sepGap, by + bh * 0.5 + 0.5);
        ctx.restore();
      }
    } else {
      const rightEdge = card.x + card.w - 10;
      const plusErr = Math.max(0, overallHi - overallFc);
      const minusErr = Math.max(0, overallFc - overallLo);
      const fullBadge = `Overall f_c = ${overallFc.toFixed(2)} (+${plusErr.toFixed(2)}/−${minusErr.toFixed(2)})  (${overallK}/${overallN})`;
      const shortBadge = `f_c = ${overallFc.toFixed(2)}  (${overallK}/${overallN})`;

      let chosenTitle = miniTitleStr;
      let chosenBadge: string | null = overallN > 0 ? shortBadge : null;
      const titleCandidates = [titleStr, compactTitleStr, miniTitleStr];
      const badgeCandidates = overallN > 0 ? [fullBadge, shortBadge] : [];
      if (overallN > 0) {
        outerSingle: for (const tc of titleCandidates) {
          ctx.font = `600 13.5px ${UI_SANS}`;
          const tw = measureMathText(ctx, tc).width;
          const availW = rightEdge - (plot.x + tw + 12);
          ctx.font = `500 11.5px ${UI_MONO}`;
          for (const bc of badgeCandidates) {
            if (measureMathText(ctx, bc).width + 16 <= availW) {
              chosenTitle = tc;
              chosenBadge = bc;
              break outerSingle;
            }
          }
        }
      } else {
        chosenTitle = card.w >= 460 ? titleStr : compactTitleStr;
      }

      ctx.font = `600 13.5px ${UI_SANS}`;
      drawMathText(ctx, chosenTitle, plot.x, card.y + 20, {
        align: 'left',
        baseline: 'alphabetic',
        color: pal.textPrimary,
      });

      // Integrated overall f_c pill badge in top-right header
      if (chosenBadge) {
        ctx.save();
        ctx.font = `500 11.5px ${UI_MONO}`;
        const bw = measureMathText(ctx, chosenBadge).width + 14;
        const bh = 20;
        const bx = rightEdge - bw;
        const by = card.y + 5;
        ctx.fillStyle = pal.accentSoft;
        ctx.strokeStyle = pal.accentBorder;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.roundRect(bx, by, bw, bh, 5);
        ctx.fill();
        ctx.stroke();
        drawMathText(ctx, chosenBadge, bx + bw * 0.5, by + bh * 0.5 + 0.5, {
          align: 'center',
          baseline: 'middle',
          color: pal.accentText,
        });
        ctx.restore();
      }
    }

    // Gridlines
    const xTicks = niceTicks(bMin, bMax, Math.min(7, Math.max(4, Math.floor(plot.w / 70))));
    const yTicks = [0, 0.25, 0.5, 0.75, 1.0];

    ctx.strokeStyle = pal.gridLine;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (const xt of xTicks) {
      const gx = Math.round(mapX(xt)) + 0.5;
      if (gx >= plot.x && gx <= plot.x + plot.w) {
        ctx.moveTo(gx, plot.y);
        ctx.lineTo(gx, plot.y + plot.h);
      }
    }
    for (const yt of yTicks) {
      const gy = Math.round(mapY(yt)) + 0.5;
      if (gy >= plot.y && gy <= plot.y + plot.h) {
        ctx.moveTo(plot.x, gy);
        ctx.lineTo(plot.x + plot.w, gy);
      }
    }
    ctx.stroke();

    // Plot frame hairline
    ctx.strokeStyle = pal.borderHairline;
    ctx.strokeRect(plot.x + 0.5, plot.y + 0.5, plot.w - 1, plot.h - 1);

    // Clipped plot interior
    ctx.save();
    ctx.beginPath();
    ctx.rect(plot.x + 1, plot.y + 1, plot.w - 2, plot.h - 2);
    ctx.clip();

    // Subtle f_c = 0.5 reference line
    const yHalf = Math.round(mapY(0.5)) + 0.5;
    ctx.save();
    ctx.strokeStyle = pal.borderStrong;
    ctx.lineWidth = 1;
    ctx.setLineDash([5, 4]);
    ctx.beginPath();
    ctx.moveTo(plot.x, yHalf);
    ctx.lineTo(plot.x + plot.w, yHalf);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.font = `600 11.5px ${UI_SANS}`;
    ctx.fillStyle = pal.textMuted;
    drawMathText(ctx, 'f_c = 0.5', plot.x + plot.w - 6, yHalf - 4, { align: 'right', baseline: 'bottom' });
    ctx.restore();

    // Subtle R_200c vertical reference marker when within range
    const r200Kpc =
      this.activeCatalog?.galaxy?.R200c_kpc ??
      (obj.r200c && obj.r200c > 0 ? obj.r200c : null);
    if (r200Kpc && toKpc > 0) {
      const r200Phys = r200Kpc / toKpc;
      if (r200Phys > bMin + (bMax - bMin) * 0.08 && r200Phys < bMax * 0.96) {
        const rx = mapX(r200Phys);
        ctx.save();
        ctx.strokeStyle = pal.r200Stroke;
        ctx.lineWidth = 1;
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        ctx.moveTo(rx, plot.y);
        ctx.lineTo(rx, plot.y + plot.h);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.font = `600 11.5px ${UI_SANS}`;
        ctx.fillStyle = pal.accentText;
        drawMathText(
          ctx,
          'R_200c',
          rx + (rx > plot.x + plot.w - 48 ? -5 : 5),
          plot.y + 14,
          { align: rx > plot.x + plot.w - 48 ? 'right' : 'left', baseline: 'alphabetic' },
        );
        ctx.restore();
      }
    }

    // Pixel f_c(R) from the full-precision ion column map (one sightline per map pixel)
    const mapFc = toKpc > 0 ? this.getMapFcCurve() : null;
    if (mapFc) {
      ctx.save();
      ctx.strokeStyle = pal.accentText;
      ctx.lineWidth = 2;
      ctx.lineCap = 'round';
      ctx.setLineDash([0.5, 4]);
      ctx.beginPath();
      let penDown = false;
      let firstPt: { x: number; y: number } | null = null;
      for (const p of mapFc) {
        if (p.fc === null) {
          penDown = false;
          continue;
        }
        const x = mapX(p.rKpc / toKpc);
        const y = mapY(p.fc);
        if (penDown) ctx.lineTo(x, y);
        else ctx.moveTo(x, y);
        penDown = true;
        firstPt ??= { x, y };
      }
      ctx.stroke();
      // Name the curve so it is not read as the dashed pinned-reference overlay.
      if (firstPt) {
        ctx.setLineDash([]);
        ctx.font = `500 11px ${UI_SANS}`;
        ctx.fillStyle = pal.accentText;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'bottom';
        ctx.fillText('Map pixels', firstPt.x + 6, Math.max(firstPt.y - 4, 12));
      }
      ctx.restore();
    }

    // Active sightline vertical impact-parameter marker (diamond drawn on bottom spine after clip)
    const activePt = this.radialPoints.find((p) => p.isActive);
    if (activePt) {
      const ax = mapX(activePt.bPhys);
      ctx.save();
      ctx.strokeStyle = pal.accentBorder;
      ctx.lineWidth = 1;
      ctx.setLineDash([2, 3]);
      ctx.beginPath();
      ctx.moveTo(ax, plot.y);
      ctx.lineTo(ax, plot.y + plot.h);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();
    }

    const screenBins: CoveringFractionPlotCache['bins'] = [];
    for (const bin of bins) {
      screenBins.push({
        bin,
        sxLo: mapX(bin.bLo),
        sxHi: mapX(bin.bHi),
        sxMid: mapX(bin.bMid),
        syFc: mapY(bin.fc),
        syLo: mapY(bin.lo),
        syHi: mapY(bin.hi),
      });
    }

    // Highlight hovered annulus strip
    if (!isExport && this.hoveredFcBinIdx !== null && screenBins[this.hoveredFcBinIdx]) {
      const hb = screenBins[this.hoveredFcBinIdx];
      ctx.save();
      ctx.fillStyle = pal.isLight ? 'rgba(154, 101, 8, 0.08)' : 'rgba(251, 191, 36, 0.08)';
      ctx.fillRect(hb.sxLo, plot.y, Math.max(2, hb.sxHi - hb.sxLo), plot.h);
      ctx.restore();
    }

    // Pinned reference covering fraction step/line overlay (crisp dashed teal underneath active curve)
    if (hasRefOverlay && refFcData) {
      const refScreenBins = refFcData.bins.map((bin) => ({
        sxLo: mapX(bin.bLo),
        sxHi: mapX(bin.bHi),
        sxMid: mapX(bin.bMid),
        syFc: mapY(bin.fc),
        syLo: mapY(bin.lo),
        syHi: mapY(bin.hi),
      }));
      const fcCmpMode = hasRefOverlay ? this.compareMode : 'overlay';
      if (fcCmpMode === 'diff' && refScreenBins.length >= 1 && screenBins.length >= 1) {
        // Draw Δf_c(b) = f_c,active(b) - f_c,ref(b) over [-1, +1]
        const mapDiffFcY = (dfc: number) =>
          plot.y + yPad + (1 - (Math.max(-1, Math.min(1, dfc)) + 1) * 0.5) * (plot.h - yPad * 2);
        const yZeroFc = mapDiffFcY(0);
        const interpRefFc = (bMid: number): number => {
          const rbs = refFcData!.bins;
          let best = rbs[0];
          let bestDist = Math.abs(bMid - rbs[0].bMid);
          for (const rb of rbs) {
            const d = Math.abs(bMid - rb.bMid);
            if (d < bestDist) {
              bestDist = d;
              best = rb;
            }
          }
          return best.fc;
        };
        ctx.save();
        ctx.fillStyle = pal.cardBg;
        ctx.fillRect(plot.x + 1, plot.y + 1, plot.w - 2, plot.h - 2);
        ctx.strokeStyle = pal.borderStrong;
        ctx.lineWidth = 1;
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        ctx.moveTo(plot.x, yZeroFc);
        ctx.lineTo(plot.x + plot.w, yZeroFc);
        ctx.stroke();
        ctx.setLineDash([]);

        ctx.strokeStyle = pal.activeCompareLine;
        ctx.lineWidth = 2.1;
        ctx.beginPath();
        for (let i = 0; i < screenBins.length; i++) {
          const sb = screenBins[i];
          const dfc = sb.bin.fc - interpRefFc(sb.bin.bMid);
          const sy = mapDiffFcY(dfc);
          if (i === 0) ctx.moveTo(sb.sxLo, sy);
          else ctx.lineTo(sb.sxLo, sy);
          ctx.lineTo(sb.sxHi, sy);
        }
        ctx.stroke();
        ctx.font = `600 11px ${UI_MONO}`;
        ctx.fillStyle = pal.activeCompareText;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'top';
        drawMathText(ctx, 'Δf_{c}(b) = Active − Ref  [−1.0 .. +1.0]', plot.x + 8, plot.y + 6, { align: 'left', baseline: 'top', color: pal.activeCompareText });
        ctx.restore();
      } else if (refScreenBins.length >= 1 && (fcCmpMode === 'overlay' || (fcCmpMode === 'blink' && this.blinkSide === 'ref'))) {
        ctx.save();
        // Subtle reference 68% Wilson envelope
        ctx.beginPath();
        ctx.moveTo(refScreenBins[0].sxLo, refScreenBins[0].syHi);
        for (const rsb of refScreenBins) ctx.lineTo(rsb.sxMid, rsb.syHi);
        ctx.lineTo(refScreenBins[refScreenBins.length - 1].sxHi, refScreenBins[refScreenBins.length - 1].syHi);
        ctx.lineTo(refScreenBins[refScreenBins.length - 1].sxHi, refScreenBins[refScreenBins.length - 1].syLo);
        for (let i = refScreenBins.length - 1; i >= 0; i--) {
          ctx.lineTo(refScreenBins[i].sxMid, refScreenBins[i].syLo);
        }
        ctx.lineTo(refScreenBins[0].sxLo, refScreenBins[0].syLo);
        ctx.closePath();
        ctx.fillStyle = pal.compareBandFill;
        ctx.fill();

        // Crisp dashed reference step curve
        ctx.strokeStyle = pal.compareLine;
        ctx.lineWidth = 2.0;
        ctx.lineJoin = 'round';
        ctx.setLineDash(fcCmpMode === 'blink' ? [] : [6, 4]);
        ctx.beginPath();
        for (let i = 0; i < refScreenBins.length; i++) {
          const rsb = refScreenBins[i];
          if (i === 0) ctx.moveTo(rsb.sxLo, rsb.syFc);
          else ctx.lineTo(rsb.sxLo, rsb.syFc);
          ctx.lineTo(rsb.sxHi, rsb.syFc);
        }
        ctx.stroke();
        ctx.setLineDash([]);

        // Ringed reference bin markers
        for (const rsb of refScreenBins) {
          ctx.beginPath();
          ctx.arc(rsb.sxMid, rsb.syFc, 2.8, 0, Math.PI * 2);
          ctx.fillStyle = pal.cardBg;
          ctx.fill();
          ctx.strokeStyle = pal.compareLine;
          ctx.lineWidth = 1.5;
          ctx.stroke();
        }
        ctx.restore();
      }
    }

    const activeFcStroke = hasRefOverlay ? pal.activeCompareLine : pal.medianStroke;
    const activeFcBandFill = hasRefOverlay ? pal.activeCompareBandFill : pal.bandFill;
    const activeFcBandStroke = hasRefOverlay ? pal.activeCompareBandStroke : pal.bandStroke;
    const hideActiveFc = hasRefOverlay && (this.compareMode === 'diff' || (this.compareMode === 'blink' && this.blinkSide === 'ref'));

    if (!hideActiveFc && screenBins.length >= 1) {
      // Shaded 68% Wilson confidence envelope spanning radial annuli
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(screenBins[0].sxLo, screenBins[0].syHi);
      for (let i = 0; i < screenBins.length; i++) {
        ctx.lineTo(screenBins[i].sxMid, screenBins[i].syHi);
      }
      ctx.lineTo(screenBins[screenBins.length - 1].sxHi, screenBins[screenBins.length - 1].syHi);
      ctx.lineTo(screenBins[screenBins.length - 1].sxHi, screenBins[screenBins.length - 1].syLo);
      for (let i = screenBins.length - 1; i >= 0; i--) {
        ctx.lineTo(screenBins[i].sxMid, screenBins[i].syLo);
      }
      ctx.lineTo(screenBins[0].sxLo, screenBins[0].syLo);
      ctx.closePath();
      ctx.fillStyle = activeFcBandFill;
      ctx.fill();

      // Subtle dashed 68% Wilson envelope boundaries
      ctx.strokeStyle = activeFcBandStroke;
      ctx.lineWidth = 0.9;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(screenBins[0].sxLo, screenBins[0].syHi);
      for (const sb of screenBins) ctx.lineTo(sb.sxMid, sb.syHi);
      ctx.lineTo(screenBins[screenBins.length - 1].sxHi, screenBins[screenBins.length - 1].syHi);
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(screenBins[0].sxLo, screenBins[0].syLo);
      for (const sb of screenBins) ctx.lineTo(sb.sxMid, sb.syLo);
      ctx.lineTo(screenBins[screenBins.length - 1].sxHi, screenBins[screenBins.length - 1].syLo);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();

      // Step profile across radial annuli
      ctx.save();
      ctx.strokeStyle = activeFcStroke;
      ctx.lineWidth = hasRefOverlay ? 2.1 : 1.9;
      ctx.lineJoin = 'round';
      ctx.beginPath();
      for (let i = 0; i < screenBins.length; i++) {
        const sb = screenBins[i];
        if (i === 0) {
          ctx.moveTo(sb.sxLo, sb.syFc);
        } else {
          ctx.lineTo(sb.sxLo, sb.syFc);
        }
        ctx.lineTo(sb.sxHi, sb.syFc);
      }
      ctx.stroke();
      ctx.restore();

      // Connected bin-center markers + exact 68% Wilson vertical error bars
      for (let i = 0; i < screenBins.length; i++) {
        const sb = screenBins[i];
        const isHov = !isExport && this.hoveredFcBinIdx === i;

        // Vertical Wilson error bar + horizontal caps
        ctx.save();
        ctx.strokeStyle = isHov ? pal.goldBright : activeFcStroke;
        ctx.lineWidth = isHov ? 2.0 : 1.35;
        ctx.beginPath();
        ctx.moveTo(sb.sxMid, sb.syHi);
        ctx.lineTo(sb.sxMid, sb.syLo);
        ctx.moveTo(sb.sxMid - 3.5, sb.syHi);
        ctx.lineTo(sb.sxMid + 3.5, sb.syHi);
        ctx.moveTo(sb.sxMid - 3.5, sb.syLo);
        ctx.lineTo(sb.sxMid + 3.5, sb.syLo);
        ctx.stroke();

        // Bin marker
        ctx.beginPath();
        ctx.arc(sb.sxMid, sb.syFc, isHov ? 5.2 : 3.8, 0, Math.PI * 2);
        ctx.fillStyle = isHov ? pal.goldBright : activeFcStroke;
        ctx.fill();
        ctx.strokeStyle = pal.cardBg;
        ctx.lineWidth = 1.4;
        ctx.stroke();

        // Subtle k/n sample count label above/below marker on sufficiently wide plots
        if (plot.w >= 380 && sb.sxHi - sb.sxLo >= 40) {
          ctx.font = `500 11.5px ${UI_MONO}`;
          ctx.fillStyle = isHov ? pal.accentText : pal.textMuted;
          ctx.textAlign = 'center';
          const putBelow = sb.syHi < plot.y + 18;
          ctx.textBaseline = putBelow ? 'top' : 'bottom';
          const ly = putBelow ? Math.min(plot.y + plot.h - 16, sb.syLo + 5) : Math.max(plot.y + 15, sb.syHi - 4);
          ctx.fillText(`${sb.bin.k}/${sb.bin.n}`, sb.sxMid, ly);
        }
        ctx.restore();
      }
    }

    // Subtle footer hint inside plot
    if (this.activeObsSurvey) {
      const obsFcPts = this.getActiveObsPoints('fc');
      const obsPal = getObsDrawPalette(pal.isLight, Boolean(st.colorblindSafe));
      if (obsFcPts.length > 0) {
        const hits = drawObsPoints(ctx, obsFcPts, this.activeObsSurvey, mapX, mapY, obsPal, {
          xTransform: (p) => this.mapObsXToPhysB(p.x, p.x_alt ?? null, this.activeObsSurvey!, obj, bounds.unit),
          hoveredPt: isExport ? null : this.hoveredObsPoint,
        });
        if (!isExport) this.obsFcHits = hits;
      } else if (!isExport) {
        this.obsFcHits = [];
      }
    } else if (!isExport) {
      this.obsFcHits = [];
    }

    // The map curve runs along f_c = 0 at large R, so the caption would sit under it.
    if (!isExport && !mapFc && plot.w >= 280 && plot.h >= 95) {
      ctx.font = `500 11.5px ${UI_SANS}`;
      ctx.fillStyle = pal.textMuted;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'bottom';
      ctx.fillText('68% Wilson binomial CI — adjust threshold slider above', plot.x + 8, plot.y + plot.h - 5);
    }

    ctx.restore(); // end covering fraction clip

    // Active sightline diamond indicator centered on the bottom axis spine (never overlaps interior text)
    if (activePt) {
      const ax = mapX(activePt.bPhys);
      if (ax >= plot.x && ax <= plot.x + plot.w) {
        const detected = activePt.logN > this.fcThreshold;
        const dy = plot.y + plot.h;
        ctx.save();
        ctx.fillStyle = detected ? pal.goldBright : pal.cardBg;
        ctx.strokeStyle = pal.goldBright;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(ax, dy - 4);
        ctx.lineTo(ax + 4, dy);
        ctx.lineTo(ax, dy + 4);
        ctx.lineTo(ax - 4, dy);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        ctx.restore();
      }
    }

    // X-axis ticks & title
    ctx.textBaseline = 'alphabetic';
    ctx.font = `500 11.5px ${UI_MONO}`;
    ctx.fillStyle = pal.textMuted;
    ctx.textAlign = 'center';
    for (const xt of xTicks) {
      const gx = mapX(xt);
      if (gx < plot.x - 2 || gx > plot.x + plot.w + 2) continue;
      ctx.fillText(formatTickValue(xt), gx, plot.y + plot.h + 15);
    }
    ctx.font = `500 12px ${UI_SANS}`;
    ctx.fillStyle = pal.textSecondary;
    drawMathText(ctx, `Impact Parameter  b  [${bounds.unit}]`, plot.x + plot.w / 2, plot.y + plot.h + 32, { align: 'center' });

    // Y-axis ticks & rotated title
    ctx.font = `500 11.5px ${UI_MONO}`;
    ctx.fillStyle = pal.textMuted;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (const yt of yTicks) {
      const gy = mapY(yt);
      ctx.fillText(yt.toFixed(2), plot.x - 7, gy);
    }
    ctx.save();
    ctx.translate(card.x + 16, plot.y + plot.h / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.font = `500 12px ${UI_SANS}`;
    ctx.fillStyle = pal.textSecondary;
    drawMathText(ctx, 'Covering Fraction  f_c', 0, 0, { align: 'center', baseline: 'middle' });
    ctx.restore();

    return {
      rect: plot,
      bMin,
      bMax,
      unit: bounds.unit,
      bins: screenBins,
      overallK,
      overallN,
      overallFc,
      overallLo,
      overallHi,
    };
  }

  private drawIonIonDiagnostic(
    ctx: CanvasRenderingContext2D,
    card: PlotRect,
    pal: AnalysisPalette,
    st: StudioState,
    isExport: boolean,
    drawCardFrame = true,
  ): IonIonPlotCache {
    const obj = st.activeObject;
    const bounds = getPhysicalRayBounds(obj);
    const ionXOpt = ION_OPTION_MAP.get(this.selectedIonX)!;
    const ionYOpt = ION_OPTION_MAP.get(this.selectedIon)!;

    if (drawCardFrame) {
      ctx.fillStyle = pal.cardBg;
      ctx.strokeStyle = pal.borderHairline;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(card.x, card.y, card.w, card.h, 8);
      ctx.fill();
      ctx.stroke();
    }

    const showColorbar = card.w >= 320;
    const cbWidth = showColorbar ? 52 : 0;

    const plot: PlotRect = {
      x: card.x + 60,
      y: card.y + 30,
      w: Math.max(60, card.w - 74 - cbWidth),
      h: Math.max(40, card.h - 68),
    };

    // Determine data ranges
    let dataXMin = Infinity;
    let dataXMax = -Infinity;
    let dataYMin = Infinity;
    let dataYMax = -Infinity;
    let dataBMax = bounds.maxImpact;
    for (const item of this.ionIonPoints) {
      if (item.logNX < dataXMin) dataXMin = item.logNX;
      if (item.logNX > dataXMax) dataXMax = item.logNX;
      if (item.logNY < dataYMin) dataYMin = item.logNY;
      if (item.logNY > dataYMax) dataYMax = item.logNY;
      if (item.pt.bPhys > dataBMax) dataBMax = item.pt.bPhys;
    }
    if (!Number.isFinite(dataXMin) || !Number.isFinite(dataXMax)) {
      dataXMin = 12.0;
      dataXMax = 18.0;
    }
    if (!Number.isFinite(dataYMin) || !Number.isFinite(dataYMax)) {
      dataYMin = 12.0;
      dataYMax = 16.0;
    }
    let xMin = Math.floor((dataXMin - 0.45) * 2) / 2;
    let xMax = Math.ceil((dataXMax + 0.45) * 2) / 2;
    if (xMax - xMin < 2.5) {
      const mid = (xMin + xMax) * 0.5;
      xMin = Math.floor((mid - 1.35) * 2) / 2;
      xMax = Math.ceil((mid + 1.35) * 2) / 2;
    }
    let yMin = Math.floor((dataYMin - 0.45) * 2) / 2;
    let yMax = Math.ceil((dataYMax + 0.55) * 2) / 2;
    if (yMax - yMin < 2.5) {
      const mid = (yMin + yMax) * 0.5;
      yMin = Math.floor((mid - 1.35) * 2) / 2;
      yMax = Math.ceil((mid + 1.35) * 2) / 2;
    }
    const bMin = 0;
    const bMax = Math.max(1e-3, dataBMax);

    const mapX = (v: number) => plot.x + ((v - xMin) / Math.max(1e-9, xMax - xMin)) * plot.w;
    const mapY = (v: number) => plot.y + (1 - (v - yMin) / Math.max(1e-9, yMax - yMin)) * plot.h;

    // Header title + compact inline legend
    ctx.font = `600 13.5px ${UI_SANS}`;
    ctx.fillStyle = pal.textPrimary;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    const ionTitle = `Ion–Ion Diagnostic — log₁₀ N(${ionYOpt.key}) vs. log₁₀ N(${ionXOpt.key})`;
    ctx.fillText(ionTitle, plot.x, card.y + 19);
    const ionTitleW = ctx.measureText(ionTitle).width;

    const ionRightEdge = card.x + card.w - 12;
    ctx.font = `500 11.5px ${UI_MONO}`;
    const actLbl = '● Active Ray';
    const bLbl = `Colored by b [${bounds.unit}]`;
    const wAct = ctx.measureText(actLbl).width;
    const wB = ctx.measureText(bLbl).width;
    if (plot.x + ionTitleW + 16 + wAct + 12 + wB <= ionRightEdge) {
      ctx.textAlign = 'right';
      ctx.fillStyle = pal.accentText;
      ctx.fillText(actLbl, ionRightEdge, card.y + 18.5);
      ctx.fillStyle = pal.textMuted;
      ctx.fillText(bLbl, ionRightEdge - wAct - 12, card.y + 18.5);
      ctx.textAlign = 'left';
    }

    // Gridlines
    const xTicks = niceTicks(xMin, xMax, Math.min(7, Math.max(4, Math.floor(plot.w / 68))));
    const yTicks = niceTicks(yMin, yMax, Math.min(6, Math.max(3, Math.floor(plot.h / 34))));

    ctx.strokeStyle = pal.gridLine;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (const xt of xTicks) {
      const gx = Math.round(mapX(xt)) + 0.5;
      if (gx >= plot.x && gx <= plot.x + plot.w) {
        ctx.moveTo(gx, plot.y);
        ctx.lineTo(gx, plot.y + plot.h);
      }
    }
    for (const yt of yTicks) {
      const gy = Math.round(mapY(yt)) + 0.5;
      if (gy >= plot.y && gy <= plot.y + plot.h) {
        ctx.moveTo(plot.x, gy);
        ctx.lineTo(plot.x + plot.w, gy);
      }
    }
    ctx.stroke();

    ctx.strokeStyle = pal.borderHairline;
    ctx.strokeRect(plot.x + 0.5, plot.y + 0.5, plot.w - 1, plot.h - 1);

    // Clipped plot interior
    ctx.save();
    ctx.beginPath();
    ctx.rect(plot.x + 1, plot.y + 1, plot.w - 2, plot.h - 2);
    ctx.clip();

    // Diagonal constant-ratio guide lines: y = x + offset (prioritizing 0.1×, 1×, 10× + visible decades)
    const minOffset = Math.ceil(yMin - xMax);
    const maxOffset = Math.floor(yMax - xMin);
    const decadeOffsets: number[] = [];
    for (let d = Math.max(-6, minOffset); d <= Math.min(4, maxOffset); d++) {
      decadeOffsets.push(d);
    }

    const ratioLabels: Array<{ text: string; x: number; y: number; isPrimary: boolean }> = [];
    ctx.save();
    for (const d of decadeOffsets) {
      // Intersect y = x + d with [xMin, xMax] x [yMin, yMax]
      const xStart = Math.max(xMin, yMin - d);
      const xEnd = Math.min(xMax, yMax - d);
      if (!(xEnd > xStart + 0.05)) continue;
      const yStart = xStart + d;
      const yEnd = xEnd + d;

      const isUnity = d === 0;
      const isPrimary = d === -1 || d === 0 || d === 1;
      ctx.strokeStyle = isUnity
        ? pal.borderStrong
        : isPrimary
          ? pal.contourStroke
          : pal.isobarStroke;
      ctx.lineWidth = isUnity ? 1.25 : isPrimary ? 0.95 : 0.8;
      ctx.setLineDash(isUnity ? [5, 4] : [3, 4]);
      ctx.beginPath();
      ctx.moveTo(mapX(xStart), mapY(yStart));
      ctx.lineTo(mapX(xEnd), mapY(yEnd));
      ctx.stroke();

      // Position label cleanly near upper-right end of the visible segment
      const frac = 0.84;
      const lx = mapX(xStart + (xEnd - xStart) * frac);
      const ly = mapY(yStart + (yEnd - yStart) * frac);
      if (
        lx > plot.x + 18 &&
        lx < plot.x + plot.w - 18 &&
        ly > plot.y + 12 &&
        ly < plot.y + plot.h - 14
      ) {
        ratioLabels.push({ text: formatRatioGuideLabel(d), x: lx, y: ly, isPrimary });
      }
    }
    ctx.setLineDash([]);
    ctx.restore();

    // CLOUDY c17.03 theoretical CIE (amber/coral) and PIE (teal/cyan) diagonal ratio bands behind scatter
    const cloudyRatio =
      this.showCloudyRatio &&
      this.selectedIon !== this.selectedIonX &&
      this.activeCloudyRatio &&
      this.activeCloudyRatio.ionNum === normalizeCloudyIonKey(this.selectedIon) &&
      this.activeCloudyRatio.ionDen === normalizeCloudyIonKey(this.selectedIonX)
        ? this.activeCloudyRatio
        : null;

    if (cloudyRatio) {
      const cieFill = pal.isLight ? 'rgba(217, 70, 23, 0.11)' : 'rgba(251, 146, 60, 0.145)';
      const cieEdge = pal.isLight ? 'rgba(194, 65, 12, 0.44)' : 'rgba(251, 146, 60, 0.44)';
      const ciePeakStroke = pal.isLight ? '#c2410c' : '#fb923c';

      const pieFill = pal.isLight ? 'rgba(13, 148, 136, 0.105)' : 'rgba(45, 212, 191, 0.135)';
      const pieEdge = pal.isLight ? 'rgba(15, 118, 110, 0.44)' : 'rgba(45, 212, 191, 0.42)';
      const piePeakStroke = pal.isLight ? '#0f766e' : '#2dd4bf';

      const paintRatioBand = (
        rMin: number | null,
        rMax: number | null,
        rPeak: number | null,
        fill: string,
        edge: string,
        peakStroke: string,
        peakDash: number[],
      ): void => {
        if (rMin !== null && rMax !== null && rMax > rMin + 1e-4) {
          const poly = clipRatioBandToRect(xMin, xMax, yMin, yMax, rMin, rMax);
          if (poly.length >= 3) {
            ctx.save();
            ctx.fillStyle = fill;
            ctx.beginPath();
            ctx.moveTo(mapX(poly[0][0]), mapY(poly[0][1]));
            for (let k = 1; k < poly.length; k++) {
              ctx.lineTo(mapX(poly[k][0]), mapY(poly[k][1]));
            }
            ctx.closePath();
            ctx.fill();
            ctx.restore();

            for (const boundR of [rMin, rMax]) {
              const bx0 = Math.max(xMin, yMin - boundR);
              const bx1 = Math.min(xMax, yMax - boundR);
              if (bx1 > bx0 + 0.02) {
                ctx.save();
                ctx.strokeStyle = edge;
                ctx.lineWidth = 0.9;
                ctx.beginPath();
                ctx.moveTo(mapX(bx0), mapY(bx0 + boundR));
                ctx.lineTo(mapX(bx1), mapY(bx1 + boundR));
                ctx.stroke();
                ctx.restore();
              }
            }
          }
        }
        if (rPeak !== null) {
          const px0 = Math.max(xMin, yMin - rPeak);
          const px1 = Math.min(xMax, yMax - rPeak);
          if (px1 > px0 + 0.02) {
            ctx.save();
            ctx.strokeStyle = peakStroke;
            ctx.lineWidth = 1.65;
            ctx.setLineDash(peakDash);
            ctx.beginPath();
            ctx.moveTo(mapX(px0), mapY(px0 + rPeak));
            ctx.lineTo(mapX(px1), mapY(px1 + rPeak));
            ctx.stroke();
            ctx.setLineDash([]);
            ctx.restore();
          }
        }
      };

      // Draw PIE (cool teal) then CIE (warm amber/coral) so both bands stay visually crisp
      paintRatioBand(
        cloudyRatio.pieRatioMin,
        cloudyRatio.pieRatioMax,
        cloudyRatio.pieRatioPeak,
        pieFill,
        pieEdge,
        piePeakStroke,
        [2.5, 3],
      );
      paintRatioBand(
        cloudyRatio.cieRatioMin,
        cloudyRatio.cieRatioMax,
        cloudyRatio.cieRatioPeak,
        cieFill,
        cieEdge,
        ciePeakStroke,
        [6, 3.5],
      );
    }

    // Subtle horizontal N_thresh tie-in guide line linking to top covering-fraction slider
    const showFcThreshLine = this.fcThreshold > yMin + 0.08 && this.fcThreshold < yMax - 0.08;
    const fcThreshY = showFcThreshLine ? Math.round(mapY(this.fcThreshold)) + 0.5 : 0;
    if (showFcThreshLine) {
      ctx.save();
      ctx.strokeStyle = pal.accentBorder;
      ctx.lineWidth = 0.95;
      ctx.setLineDash([2, 4]);
      ctx.beginPath();
      ctx.moveTo(plot.x, fcThreshY);
      ctx.lineTo(plot.x + plot.w, fcThreshY);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();
    }

    // Plot all sightline points colored by impact parameter b
    const screenPts: IonIonPlotCache['screenPts'] = [];
    let activeScreen: { item: IonIonPoint; sx: number; sy: number } | null = null;
    const dotRadius = this.ionIonPoints.length > 220 ? 2.7 : this.ionIonPoints.length > 90 ? 3.3 : 3.9;

    for (let i = 0; i < this.ionIonPoints.length; i++) {
      const item = this.ionIonPoints[i];
      const sx = mapX(item.logNX);
      const sy = mapY(item.logNY);
      screenPts.push({ item, sx, sy });
      if (item.pt.isActive) {
        activeScreen = { item, sx, sy };
        continue;
      }

      const isHov = !isExport && this.hoveredIonIonIdx === i;
      const bNorm = (item.pt.bPhys - bMin) / Math.max(1e-6, bMax - bMin);
      const col = impactParamColor(bNorm, pal.isLight);

      ctx.save();
      ctx.globalAlpha = isHov ? 1.0 : pal.isLight ? 0.82 : 0.86;
      ctx.beginPath();
      ctx.arc(sx, sy, isHov ? dotRadius + 2.2 : dotRadius, 0, Math.PI * 2);
      ctx.fillStyle = col;
      ctx.fill();
      ctx.strokeStyle = isHov ? pal.goldBright : pal.cardBg;
      ctx.lineWidth = isHov ? 1.7 : 0.8;
      ctx.stroke();
      ctx.restore();
    }

    // Pre-compute non-overlapping CLOUDY c17.03 CIE/PIE legend badge placement (top-left vs bottom-right)
    let activeTagRect: PlotRect | null = null;
    if (activeScreen) {
      const { sx, sy, item } = activeScreen;
      const sign = item.logRatio >= 0 ? '+' : '';
      const tag = `log Y/X ${sign}${item.logRatio.toFixed(2)}`;
      ctx.font = `600 11.5px ${UI_MONO}`;
      const tw = ctx.measureText(tag).width + 10;
      const tx = sx + 11 + tw > plot.x + plot.w - 2 ? sx - tw - 10 : sx + 10;
      const ty = Math.max(plot.y + 4, Math.min(plot.y + plot.h - 22, sy - 9.5));
      activeTagRect = { x: tx, y: ty, w: tw, h: 19 };
    }

    let cloudyBadgeLayout: {
      rect: PlotRect;
      compactSingleRow: boolean;
      headerText: string;
      cieText: string | null;
      pieText: string | null;
    } | null = null;

    if (cloudyRatio && plot.w >= 175 && plot.h >= 74) {
      const fmtPeak = (v: number | null): string | null => {
        if (v === null) return null;
        return `${v >= 0 ? '+' : ''}${v.toFixed(2)}`;
      };
      const ciePeakStr = fmtPeak(cloudyRatio.cieRatioPeak);
      const piePeakStr = fmtPeak(cloudyRatio.pieRatioPeak);
      const cieFullText = ciePeakStr !== null ? `CIE log(Y/X) = ${ciePeakStr}` : null;
      const pieFullText =
        piePeakStr !== null
          ? cieFullText !== null
            ? `PIE = ${piePeakStr}`
            : `PIE log(Y/X) = ${piePeakStr}`
          : null;
      const cieCompactText = ciePeakStr !== null ? `CIE = ${ciePeakStr}` : null;
      const pieCompactText = piePeakStr !== null ? `PIE = ${piePeakStr}` : null;

      if (cieCompactText !== null || pieCompactText !== null) {
        const modelSpec = CLOUDY_MODEL_SPECS[cloudyRatio.model ?? this.selectedCloudyModel];
        const zTag = formatCloudyRatioMetallicityTag(cloudyRatio);
        const fullHeader = `${modelSpec.badgeLong}  ${zTag}`;
        const shortHeader = modelSpec.badgeShort;
        const compactSingleRow = plot.h < 108;

        ctx.font = `600 11px ${UI_MONO}`;
        const headerW = ctx.measureText(fullHeader).width;
        const shortHeaderW = ctx.measureText(shortHeader).width;
        ctx.font = `600 11.5px ${UI_MONO}`;
        const swatchW = 16;
        const row2Gap = cieCompactText && pieCompactText ? 10 : 0;
        const measureRow2 = (cTxt: string | null, pTxt: string | null): number =>
          (cTxt ? swatchW + ctx.measureText(cTxt).width : 0) +
          (cTxt && pTxt ? row2Gap : 0) +
          (pTxt ? swatchW + ctx.measureText(pTxt).width : 0);

        const row2FullW = measureRow2(cieFullText, pieFullText);
        const row2CompactW = measureRow2(cieCompactText, pieCompactText);

        const maxAllowedW = plot.w - 14;
        let headerText = fullHeader;
        let cieText = cieFullText;
        let pieText = pieFullText;
        let bw: number;
        let bh: number;

        if (compactSingleRow) {
          const singleFullW = shortHeaderW + 10 + row2FullW + 14;
          const singleCompactW = shortHeaderW + 10 + row2CompactW + 14;
          if (singleFullW <= maxAllowedW) {
            bw = Math.max(120, singleFullW);
          } else {
            cieText = cieCompactText;
            pieText = pieCompactText;
            bw = Math.min(maxAllowedW, Math.max(120, singleCompactW));
          }
          bh = 22;
          headerText = shortHeader;
        } else {
          const desiredFullW = Math.max(headerW, row2FullW) + 16;
          if (desiredFullW <= maxAllowedW) {
            bw = desiredFullW;
          } else {
            cieText = cieCompactText;
            pieText = pieCompactText;
            const desiredCompactW = Math.max(headerW, row2CompactW) + 16;
            if (desiredCompactW <= maxAllowedW) {
              bw = desiredCompactW;
            } else {
              headerText = shortHeader;
              bw = Math.min(maxAllowedW, Math.max(shortHeaderW, row2CompactW) + 16);
            }
          }
          bh = 36;
        }

        const rectsOverlap = (a: PlotRect, b: PlotRect, pad = 2): boolean =>
          a.x - pad < b.x + b.w &&
          a.x + a.w + pad > b.x &&
          a.y - pad < b.y + b.h &&
          a.y + a.h + pad > b.y;

        const nThRect: PlotRect | null = showFcThreshLine
          ? { x: plot.x + plot.w - 78, y: fcThreshY - 20, w: 76, h: 20 }
          : null;
        const hintRect: PlotRect | null =
          !isExport && plot.w >= 260 && plot.h >= 95
            ? { x: plot.x + 6, y: plot.y + plot.h - 22, w: 280, h: 20 }
            : null;

        const scoreCorner = (cand: PlotRect, preferBonus: number): number => {
          let score = preferBonus;
          for (const sp of screenPts) {
            if (
              sp.sx >= cand.x - 5 &&
              sp.sx <= cand.x + cand.w + 5 &&
              sp.sy >= cand.y - 5 &&
              sp.sy <= cand.y + cand.h + 5
            ) {
              score += sp.item.pt.isActive ? 250 : 12;
            }
          }
          if (activeTagRect && rectsOverlap(cand, activeTagRect, 4)) score += 600;
          if (nThRect && rectsOverlap(cand, nThRect, 4)) score += 900;
          if (hintRect && rectsOverlap(cand, hintRect, 4)) score += 500;
          return score;
        };

        const topLeftRect: PlotRect = { x: plot.x + 6, y: plot.y + 6, w: bw, h: bh };
        const botRightRect: PlotRect = {
          x: Math.max(plot.x + 6, plot.x + plot.w - bw - 6),
          y: Math.max(plot.y + 6, plot.y + plot.h - bh - 6),
          w: bw,
          h: bh,
        };

        const tlScore = scoreCorner(topLeftRect, -1);
        const brScore = scoreCorner(botRightRect, 0);
        const chosenRect = brScore < tlScore ? botRightRect : topLeftRect;

        cloudyBadgeLayout = {
          rect: chosenRect,
          compactSingleRow,
          headerText,
          cieText,
          pieText,
        };
        if (!isExport) {
          this.phaseCanvas.dataset.activeCloudyModel = modelSpec.id;
          this.phaseCanvas.dataset.cloudyBadgeLabel = headerText;
        }
      }
    }

    // Paint ratio labels with card-background halo so they stay crisp over scatter points
    // Skip any decade guide label that would collide with the CLOUDY ratio legend badge
    if (ratioLabels.length > 0) {
      ctx.save();
      ctx.font = `600 11.5px ${UI_MONO}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.lineJoin = 'round';
      ctx.lineWidth = 3;
      ctx.strokeStyle = pal.cardBg;
      for (const lbl of ratioLabels) {
        if (cloudyBadgeLayout) {
          const r = cloudyBadgeLayout.rect;
          if (
            lbl.x >= r.x - 16 &&
            lbl.x <= r.x + r.w + 16 &&
            lbl.y >= r.y - 9 &&
            lbl.y <= r.y + r.h + 9
          ) {
            continue;
          }
        }
        ctx.fillStyle = lbl.isPrimary ? pal.contourLabel : pal.textMuted;
        ctx.strokeText(lbl.text, lbl.x, lbl.y);
        ctx.fillText(lbl.text, lbl.x, lbl.y);
      }
      ctx.restore();
    }

    // Paint N_th label over scatter with a crisp card-background halo on the right side
    if (showFcThreshLine) {
      ctx.save();
      ctx.font = `600 11.5px ${UI_MONO}`;
      ctx.textAlign = 'right';
      ctx.textBaseline = 'bottom';
      ctx.lineJoin = 'round';
      ctx.lineWidth = 3;
      ctx.strokeStyle = pal.cardBg;
      ctx.fillStyle = pal.accentText;
      const lbl = `N_th ${this.fcThreshold.toFixed(1)}`;
      ctx.strokeText(lbl, plot.x + plot.w - 6, fcThreshY - 3);
      ctx.fillText(lbl, plot.x + plot.w - 6, fcThreshY - 3);
      ctx.restore();
    }

    // Hover crosshair drop-lines
    if (!isExport && this.hoveredIonIonIdx !== null && screenPts[this.hoveredIonIonIdx]) {
      const h = screenPts[this.hoveredIonIonIdx];
      ctx.save();
      ctx.strokeStyle = pal.borderStrong;
      ctx.lineWidth = 1;
      ctx.setLineDash([2, 2]);
      ctx.beginPath();
      ctx.moveTo(h.sx, plot.y);
      ctx.lineTo(h.sx, plot.y + plot.h);
      ctx.moveTo(plot.x, h.sy);
      ctx.lineTo(plot.x + plot.w, h.sy);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();
    }

    // Glowing gold highlight on the active sightline
    if (activeScreen) {
      const { sx, sy, item } = activeScreen;
      ctx.save();
      ctx.strokeStyle = pal.accentBorder;
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(sx, sy);
      ctx.lineTo(sx, plot.y + plot.h);
      ctx.moveTo(plot.x, sy);
      ctx.lineTo(sx, sy);
      ctx.stroke();
      ctx.setLineDash([]);

      const grad = ctx.createRadialGradient(sx, sy, 2, sx, sy, 15);
      grad.addColorStop(0, pal.goldGlow);
      grad.addColorStop(1, 'rgba(251, 191, 36, 0)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(sx, sy, 15, 0, Math.PI * 2);
      ctx.fill();

      ctx.strokeStyle = pal.goldBright;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(sx, sy, 7.2, 0, Math.PI * 2);
      ctx.stroke();

      ctx.fillStyle = pal.goldBright;
      ctx.strokeStyle = pal.cardBg;
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.arc(sx, sy, 4.6, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      const sign = item.logRatio >= 0 ? '+' : '';
      const tag = `log Y/X ${sign}${item.logRatio.toFixed(2)}`;
      ctx.font = `600 11.5px ${UI_MONO}`;
      const tw = ctx.measureText(tag).width + 10;
      const tx = sx + 11 + tw > plot.x + plot.w - 2 ? sx - tw - 10 : sx + 10;
      const ty = Math.max(plot.y + 4, Math.min(plot.y + plot.h - 22, sy - 9.5));
      ctx.fillStyle = pal.isLight ? 'rgba(252,250,242,0.94)' : 'rgba(20,18,13,0.92)';
      ctx.strokeStyle = pal.gold;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(tx, ty, tw, 19, 4);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = pal.accentText;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(tag, tx + 5, ty + 10);
      ctx.restore();
    }

    // Subtle click-to-jump hint
    if (!isExport && plot.w >= 260 && plot.h >= 95) {
      ctx.font = `500 11.5px ${UI_SANS}`;
      ctx.fillStyle = pal.textMuted;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'bottom';
      ctx.fillText('Click any sightline dot to jump 3D ray & spectra', plot.x + 8, plot.y + plot.h - 6);
    }

    // Paint non-overlapping CLOUDY c17.03 CIE & PIE legend badge with full Dark/Light WCAG contrast parity
    if (cloudyBadgeLayout) {
      const { rect: br, compactSingleRow, headerText, cieText, pieText } = cloudyBadgeLayout;
      const cieFillSw = pal.isLight ? 'rgba(217, 70, 23, 0.24)' : 'rgba(251, 146, 60, 0.28)';
      const cieStrokeSw = pal.isLight ? '#c2410c' : '#fb923c';
      const cieTextCol = pal.isLight ? '#9a3412' : '#fdba74';
      const pieFillSw = pal.isLight ? 'rgba(13, 148, 136, 0.24)' : 'rgba(45, 212, 191, 0.26)';
      const pieStrokeSw = pal.isLight ? '#0f766e' : '#2dd4bf';
      const pieTextCol = pal.isLight ? '#115e59' : '#5eead4';

      ctx.save();
      ctx.fillStyle = pal.isLight ? 'rgba(252, 252, 249, 0.95)' : 'rgba(13, 18, 28, 0.92)';
      ctx.strokeStyle = pal.isLight ? 'rgba(17, 19, 24, 0.24)' : 'rgba(148, 163, 184, 0.36)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(br.x, br.y, br.w, br.h, 5);
      ctx.fill();
      ctx.stroke();

      const drawSwatchItem = (
        xStart: number,
        yMid: number,
        label: string,
        fillCol: string,
        lineCol: string,
        textCol: string,
        dash: number[],
      ): number => {
        ctx.fillStyle = fillCol;
        ctx.fillRect(xStart, yMid - 4.5, 11, 9);
        ctx.save();
        ctx.strokeStyle = lineCol;
        ctx.lineWidth = 1.6;
        ctx.setLineDash(dash);
        ctx.beginPath();
        ctx.moveTo(xStart, yMid);
        ctx.lineTo(xStart + 11, yMid);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.restore();

        ctx.font = `600 11.5px ${UI_MONO}`;
        ctx.fillStyle = textCol;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(label, xStart + 15, yMid + 0.5);
        return xStart + 15 + ctx.measureText(label).width;
      };

      if (compactSingleRow) {
        const yMid = br.y + br.h * 0.5;
        let curX = br.x + 7;
        ctx.font = `600 11px ${UI_MONO}`;
        ctx.fillStyle = pal.isLight ? '#1e293b' : '#e2e8f0';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(headerText, curX, yMid + 0.5);
        curX += ctx.measureText(headerText).width + 9;
        if (cieText && curX + 40 < br.x + br.w) {
          curX = drawSwatchItem(curX, yMid, cieText, cieFillSw, cieStrokeSw, cieTextCol, [4, 2]) + 9;
        }
        if (pieText && curX + 40 < br.x + br.w) {
          drawSwatchItem(curX, yMid, pieText, pieFillSw, pieStrokeSw, pieTextCol, [2, 2]);
        }
      } else {
        ctx.font = `600 11px ${UI_MONO}`;
        ctx.fillStyle = pal.isLight ? '#1e293b' : '#e2e8f0';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(headerText, br.x + 8, br.y + 10.5);

        let curX = br.x + 8;
        const yRow2 = br.y + 25.5;
        if (cieText) {
          curX = drawSwatchItem(curX, yRow2, cieText, cieFillSw, cieStrokeSw, cieTextCol, [4, 2]) + 10;
        }
        if (pieText) {
          drawSwatchItem(curX, yRow2, pieText, pieFillSw, pieStrokeSw, pieTextCol, [2, 2]);
        }
      }
      ctx.restore();
    }

    ctx.restore(); // end ion-ion clip

    // Impact parameter b colorbar on right edge
    if (showColorbar) {
      const cbX = plot.x + plot.w + 9;
      const cbW = 8;
      const cbY = plot.y + 4;
      const cbH = Math.max(24, plot.h - 8);
      const grad = ctx.createLinearGradient(0, cbY + cbH, 0, cbY);
      for (let i = 0; i <= 8; i++) {
        const frac = i / 8;
        grad.addColorStop(frac, impactParamColor(frac, pal.isLight));
      }
      ctx.fillStyle = grad;
      ctx.strokeStyle = pal.borderHairline;
      ctx.lineWidth = 0.8;
      ctx.beginPath();
      ctx.roundRect(cbX, cbY, cbW, cbH, 3);
      ctx.fill();
      ctx.stroke();

      ctx.font = `500 11.5px ${UI_MONO}`;
      ctx.fillStyle = pal.textMuted;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(formatTickValue(bMax), cbX + cbW + 4, cbY + 5);
      ctx.fillText(formatTickValue(bMax * 0.5), cbX + cbW + 4, cbY + cbH * 0.5);
      ctx.fillText('0', cbX + cbW + 4, cbY + cbH - 5);
    }

    // X-axis ticks & title
    ctx.textBaseline = 'alphabetic';
    ctx.font = `500 11.5px ${UI_MONO}`;
    ctx.fillStyle = pal.textMuted;
    ctx.textAlign = 'center';
    for (const xt of xTicks) {
      const gx = mapX(xt);
      if (gx < plot.x - 2 || gx > plot.x + plot.w + 2) continue;
      ctx.fillText(formatTickValue(xt), gx, plot.y + plot.h + 15);
    }
    ctx.font = `500 12px ${UI_SANS}`;
    ctx.fillStyle = pal.textSecondary;
    ctx.fillText(`log₁₀ N(${ionXOpt.key})  [cm⁻²]`, plot.x + plot.w / 2, plot.y + plot.h + 32);

    // Y-axis ticks & rotated title
    ctx.font = `500 11.5px ${UI_MONO}`;
    ctx.fillStyle = pal.textMuted;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (const yt of yTicks) {
      const gy = mapY(yt);
      if (gy < plot.y - 2 || gy > plot.y + plot.h + 2) continue;
      ctx.fillText(formatTickValue(yt), plot.x - 7, gy);
    }
    ctx.save();
    ctx.translate(card.x + 16, plot.y + plot.h / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.font = `500 12px ${UI_SANS}`;
    ctx.fillStyle = pal.textSecondary;
    ctx.textAlign = 'center';
    ctx.fillText(`log₁₀ N(${ionYOpt.key})  [cm⁻²]`, 0, 0);
    ctx.restore();

    return { rect: plot, xMin, xMax, yMin, yMax, bMin, bMax, unit: bounds.unit, screenPts };
  }

  private getLosPathBounds(): { sMin: number; sMax: number } {
    if (this.losSamples.length >= 2) {
      let lo = Infinity;
      let hi = -Infinity;
      for (const s of this.losSamples) {
        if (s.s_kpc < lo) lo = s.s_kpc;
        if (s.s_kpc > hi) hi = s.s_kpc;
      }
      if (Number.isFinite(lo) && Number.isFinite(hi) && hi > lo + 1e-6) {
        return { sMin: lo, sMax: hi };
      }
    }
    const obj = this.lastUpdate?.state.activeObject;
    if (obj) {
      const bounds = getPhysicalRayBounds(obj);
      const halfKpc = Math.max(0.05, bounds.halfBox * bounds.toKpc * 1.05);
      return { sMin: -halfKpc, sMax: halfKpc };
    }
    return { sMin: -200, sMax: 200 };
  }

  private drawLosPhysicalState(
    ctx: CanvasRenderingContext2D,
    card: PlotRect,
    pal: AnalysisPalette,
    st: StudioState,
    isExport: boolean,
    drawCardFrame = true,
  ): LosStatePlotCache {
    if (drawCardFrame) {
      ctx.fillStyle = pal.cardBg;
      ctx.strokeStyle = pal.borderHairline;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(card.x, card.y, card.w, card.h, 8);
      ctx.fill();
      ctx.stroke();
    }

    // Shared horizontal plot geometry with bottom kinematics panel so s=0 & hover crosshair align pixel-for-pixel
    const plot: PlotRect = {
      x: card.x + 60,
      y: card.y + 30,
      w: Math.max(60, card.w - 122),
      h: Math.max(40, card.h - 68),
    };

    const { sMin, sMax } = this.getLosPathBounds();

    // Auto-scale log10 n_H and log10 T cleanly with physical margins
    let dataNhMin = Infinity;
    let dataNhMax = -Infinity;
    let dataTMin = Infinity;
    let dataTMax = -Infinity;
    for (const pt of this.losSamples) {
      if (pt.log_nh < dataNhMin) dataNhMin = pt.log_nh;
      if (pt.log_nh > dataNhMax) dataNhMax = pt.log_nh;
      if (pt.log_t < dataTMin) dataTMin = pt.log_t;
      if (pt.log_t > dataTMax) dataTMax = pt.log_t;
    }
    if (!Number.isFinite(dataNhMin) || !Number.isFinite(dataNhMax)) {
      dataNhMin = -5.5;
      dataNhMax = -1.5;
    }
    if (!Number.isFinite(dataTMin) || !Number.isFinite(dataTMax)) {
      dataTMin = 3.8;
      dataTMax = 6.8;
    }

    let nhMin = Math.floor((dataNhMin - 0.35) * 2) / 2;
    let nhMax = Math.ceil((dataNhMax + 0.45) * 2) / 2;
    if (nhMax - nhMin < 2.2) {
      const mid = (nhMin + nhMax) * 0.5;
      nhMin = Math.floor((mid - 1.2) * 2) / 2;
      nhMax = Math.ceil((mid + 1.2) * 2) / 2;
    }

    // Keep 10^4 K and 10^5.5 K reference bands visible when physically relevant
    let tMin = Math.min(3.75, Math.floor((dataTMin - 0.25) * 2) / 2);
    let tMax = Math.max(6.2, Math.ceil((dataTMax + 0.35) * 2) / 2);
    if (tMax - tMin < 2.4) {
      const mid = (tMin + tMax) * 0.5;
      tMin = Math.floor((mid - 1.3) * 2) / 2;
      tMax = Math.ceil((mid + 1.3) * 2) / 2;
    }

    const mapX = (s: number) => plot.x + ((s - sMin) / Math.max(1e-9, sMax - sMin)) * plot.w;
    const mapNh = (v: number) => plot.y + (1 - (v - nhMin) / Math.max(1e-9, nhMax - nhMin)) * plot.h;
    const mapT = (v: number) => plot.y + (1 - (v - tMin) / Math.max(1e-9, tMax - tMin)) * plot.h;

    // Header title + non-overlapping dual-curve inline legend
    const srcLabel = this.losFromSalsa ? 'SALSA Voronoi LOS Trace' : 'Multiphase Sightline Profile';
    const fullTitle = `1D Gas State — ${srcLabel}`;
    const midTitle = `1D Gas State — ${this.losFromSalsa ? 'SALSA Trace' : 'Multiphase Profile'}`;
    const shortTitle = '1D Sightline Gas State';
    const rightEdge = card.x + card.w - 12;

    ctx.font = `500 11.5px ${UI_MONO}`;
    const nhLeg = '━ log₁₀ n_H';
    const tLeg = '━ log₁₀ T';
    const wNhLeg = measureMathText(ctx, nhLeg).width;
    const wTLeg = measureMathText(ctx, tLeg).width;
    const legendW = wNhLeg + 12 + wTLeg;

    let chosenTitle = shortTitle;
    let showLegend = false;
    for (const cand of [fullTitle, midTitle, shortTitle]) {
      ctx.font = `600 13.5px ${UI_SANS}`;
      const tw = ctx.measureText(cand).width;
      if (plot.x + tw + 14 + legendW <= rightEdge) {
        chosenTitle = cand;
        showLegend = true;
        break;
      }
    }
    if (!showLegend) {
      ctx.font = `600 13.5px ${UI_SANS}`;
      chosenTitle =
        plot.x + ctx.measureText(midTitle).width + 8 <= rightEdge ? midTitle : shortTitle;
    }

    ctx.font = `600 13.5px ${UI_SANS}`;
    ctx.fillStyle = pal.textPrimary;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.fillText(chosenTitle, plot.x, card.y + 19);

    if (showLegend) {
      ctx.font = `600 11.5px ${UI_MONO}`;
      drawMathText(ctx, tLeg, rightEdge, card.y + 18.5, {
        align: 'right',
        baseline: 'alphabetic',
        color: pal.losTText,
      });
      drawMathText(ctx, nhLeg, rightEdge - wTLeg - 12, card.y + 18.5, {
        align: 'right',
        baseline: 'alphabetic',
        color: pal.losNhText,
      });
      ctx.textAlign = 'left';
    }

    // Gridlines (X + left n_H ticks)
    const xTicks = niceTicks(sMin, sMax, Math.min(7, Math.max(4, Math.floor(plot.w / 76))));
    const nhTicks = niceTicks(nhMin, nhMax, Math.min(6, Math.max(3, Math.floor(plot.h / 34))));
    const tTicks = niceTicks(tMin, tMax, Math.min(6, Math.max(3, Math.floor(plot.h / 34))));

    ctx.strokeStyle = pal.gridLine;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (const xt of xTicks) {
      const gx = Math.round(mapX(xt)) + 0.5;
      if (gx >= plot.x && gx <= plot.x + plot.w) {
        ctx.moveTo(gx, plot.y);
        ctx.lineTo(gx, plot.y + plot.h);
      }
    }
    for (const yt of nhTicks) {
      const gy = Math.round(mapNh(yt)) + 0.5;
      if (gy >= plot.y && gy <= plot.y + plot.h) {
        ctx.moveTo(plot.x, gy);
        ctx.lineTo(plot.x + plot.w, gy);
      }
    }
    ctx.stroke();

    ctx.strokeStyle = pal.borderHairline;
    ctx.strokeRect(plot.x + 0.5, plot.y + 0.5, plot.w - 1, plot.h - 1);

    // Clipped plot interior
    ctx.save();
    ctx.beginPath();
    ctx.rect(plot.x + 1, plot.y + 1, plot.w - 2, plot.h - 2);
    ctx.clip();

    // Subtle horizontal temperature reference bands: T = 10^4 K (Cool) and 10^5.5 K (Warm-Hot)
    const tempBands: Array<{
      lo: number;
      hi: number;
      mid: number;
      label: string;
      fill: string;
      stroke: string;
      text: string;
    }> = [
      {
        lo: 3.85,
        hi: 4.22,
        mid: 4.0,
        label: '10⁴ K Cool',
        fill: pal.losCoolBandFill,
        stroke: pal.losCoolBandStroke,
        text: pal.losCoolBandText,
      },
      {
        lo: 5.32,
        hi: 5.68,
        mid: 5.5,
        label: '10⁵.⁵ K Warm–Hot',
        fill: pal.losWarmBandFill,
        stroke: pal.losWarmBandStroke,
        text: pal.losWarmBandText,
      },
    ];

    for (const band of tempBands) {
      if (band.hi < tMin || band.lo > tMax) continue;
      const yTop = Math.max(plot.y, mapT(band.hi));
      const yBot = Math.min(plot.y + plot.h, mapT(band.lo));
      if (yBot > yTop + 1) {
        ctx.fillStyle = band.fill;
        ctx.fillRect(plot.x, yTop, plot.w, yBot - yTop);
      }
      const yMid = Math.round(mapT(band.mid)) + 0.5;
      if (yMid > plot.y + 4 && yMid < plot.y + plot.h - 4) {
        ctx.save();
        ctx.strokeStyle = band.stroke;
        ctx.lineWidth = 0.9;
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.moveTo(plot.x, yMid);
        ctx.lineTo(plot.x + plot.w, yMid);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.font = `600 10.5px ${UI_MONO}`;
        ctx.textAlign = 'right';
        ctx.textBaseline = 'bottom';
        ctx.lineJoin = 'round';
        ctx.lineWidth = 2.6;
        ctx.strokeStyle = pal.cardBg;
        ctx.fillStyle = band.text;
        ctx.strokeText(band.label, plot.x + plot.w - 6, yMid - 2);
        ctx.fillText(band.label, plot.x + plot.w - 6, yMid - 2);
        ctx.restore();
      }
    }

    // Vertical s = 0 closest-approach dashed marker
    if (sMin < 0 && sMax > 0) {
      const sx0 = Math.round(mapX(0)) + 0.5;
      ctx.save();
      ctx.strokeStyle = pal.losRefLine;
      ctx.lineWidth = 1.1;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.moveTo(sx0, plot.y);
      ctx.lineTo(sx0, plot.y + plot.h);
      ctx.stroke();
      ctx.setLineDash([]);

      const bounds = getPhysicalRayBounds(st.activeObject);
      const hostedBKpc = this.lastUpdate?.activeHosted?.bKpc;
      const bPhys =
        typeof hostedBKpc === 'number' && Number.isFinite(hostedBKpc) && bounds.toKpc > 0
          ? hostedBKpc / bounds.toKpc
          : Math.max(0, Math.min(bounds.maxImpact, st.ray.impactB * bounds.halfBox));
      const bTag = `s = 0 (b = ${formatPhysicalLength(bPhys, bounds.unit, true)})`;
      ctx.font = `600 11px ${UI_MONO}`;
      ctx.textAlign = sx0 + 130 > plot.x + plot.w ? 'right' : 'left';
      ctx.textBaseline = 'top';
      ctx.lineJoin = 'round';
      ctx.lineWidth = 3;
      ctx.strokeStyle = pal.cardBg;
      ctx.fillStyle = pal.losRefText;
      const tx = sx0 + (sx0 + 130 > plot.x + plot.w ? -6 : 6);
      ctx.strokeText(bTag, tx, plot.y + 5);
      ctx.fillText(bTag, tx, plot.y + 5);
      ctx.restore();
    }

    const screenPts: LosStatePlotCache['screenPts'] = [];
    for (const sample of this.losSamples) {
      screenPts.push({
        sample,
        sx: mapX(sample.s_kpc),
        syNh: mapNh(sample.log_nh),
        syT: mapT(sample.log_t),
      });
    }

    if (screenPts.length >= 2) {
      // Subtle translucent area fill beneath log10 n_H curve
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(screenPts[0].sx, plot.y + plot.h);
      for (const pt of screenPts) {
        ctx.lineTo(pt.sx, pt.syNh);
      }
      ctx.lineTo(screenPts[screenPts.length - 1].sx, plot.y + plot.h);
      ctx.closePath();
      ctx.fillStyle = pal.losNhFill;
      ctx.fill();
      ctx.restore();

      // Solid amber/gold log10 n_H curve
      ctx.save();
      ctx.strokeStyle = pal.losNhLine;
      ctx.lineWidth = 2.0;
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.beginPath();
      for (let i = 0; i < screenPts.length; i++) {
        const pt = screenPts[i];
        if (i === 0) ctx.moveTo(pt.sx, pt.syNh);
        else ctx.lineTo(pt.sx, pt.syNh);
      }
      ctx.stroke();
      ctx.restore();

      // Crisp cyan/teal log10 T curve
      ctx.save();
      ctx.strokeStyle = pal.losTLine;
      ctx.lineWidth = 2.0;
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.beginPath();
      for (let i = 0; i < screenPts.length; i++) {
        const pt = screenPts[i];
        if (i === 0) ctx.moveTo(pt.sx, pt.syT);
        else ctx.lineTo(pt.sx, pt.syT);
      }
      ctx.stroke();
      ctx.restore();
    }

    // Synchronized vertical hover crosshair + dual curve readout dots
    if (!isExport && this.hoveredLosIdx !== null && screenPts[this.hoveredLosIdx]) {
      const h = screenPts[this.hoveredLosIdx];
      ctx.save();
      ctx.strokeStyle = pal.losCrosshair;
      ctx.lineWidth = 1.25;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(h.sx, plot.y);
      ctx.lineTo(h.sx, plot.y + plot.h);
      ctx.stroke();
      ctx.setLineDash([]);

      // Highlight dot on log n_H curve
      ctx.fillStyle = pal.losNhLine;
      ctx.strokeStyle = pal.cardBg;
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.arc(h.sx, h.syNh, 4.6, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      // Highlight dot on log T curve
      ctx.fillStyle = pal.losTLine;
      ctx.strokeStyle = pal.cardBg;
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.arc(h.sx, h.syT, 4.6, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }

    ctx.restore(); // end LOS state clip

    // X-axis ticks & title
    ctx.textBaseline = 'alphabetic';
    ctx.font = `500 11.5px ${UI_MONO}`;
    ctx.fillStyle = pal.textMuted;
    ctx.textAlign = 'center';
    for (const xt of xTicks) {
      const gx = mapX(xt);
      if (gx < plot.x - 2 || gx > plot.x + plot.w + 2) continue;
      ctx.fillText(formatTickValue(xt), gx, plot.y + plot.h + 15);
    }
    ctx.font = `500 12px ${UI_SANS}`;
    ctx.fillStyle = pal.textSecondary;
    ctx.fillText('Path Length  s  [kpc]', plot.x + plot.w / 2, plot.y + plot.h + 32);

    // Left Y-axis ticks & rotated title (log10 n_H in amber/gold)
    ctx.font = `600 11.5px ${UI_MONO}`;
    ctx.fillStyle = pal.losNhText;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (const yt of nhTicks) {
      const gy = mapNh(yt);
      if (gy < plot.y - 2 || gy > plot.y + plot.h + 2) continue;
      ctx.fillText(formatTickValue(yt), plot.x - 7, gy);
    }
    ctx.save();
    ctx.translate(card.x + 15, plot.y + plot.h / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.font = `600 12px ${UI_SANS}`;
    ctx.fillStyle = pal.losNhText;
    ctx.textAlign = 'center';
    drawMathText(ctx, 'log₁₀ n_{H}  [cm⁻³]', 0, 0, { align: 'center', color: pal.losNhText, size: 12, weight: 600 });
    ctx.restore();

    // Right Y-axis ticks & rotated title (log10 T in cyan/teal)
    ctx.font = `600 11.5px ${UI_MONO}`;
    ctx.fillStyle = pal.losTText;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    for (const yt of tTicks) {
      const gy = mapT(yt);
      if (gy < plot.y - 2 || gy > plot.y + plot.h + 2) continue;
      ctx.fillText(formatTickValue(yt), plot.x + plot.w + 7, gy);
    }
    ctx.save();
    ctx.translate(card.x + card.w - 14, plot.y + plot.h / 2);
    ctx.rotate(Math.PI / 2);
    ctx.font = `600 12px ${UI_SANS}`;
    ctx.fillStyle = pal.losTText;
    ctx.textAlign = 'center';
    ctx.fillText('log₁₀ T  [K]', 0, 0);
    ctx.restore();

    return { rect: plot, sMin, sMax, nhMin, nhMax, tMin, tMax, screenPts };
  }

  private drawLosKinematics(
    ctx: CanvasRenderingContext2D,
    card: PlotRect,
    pal: AnalysisPalette,
    st: StudioState,
    isExport: boolean,
    drawCardFrame = true,
  ): LosKinPlotCache {
    if (drawCardFrame) {
      ctx.fillStyle = pal.cardBg;
      ctx.strokeStyle = pal.borderHairline;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(card.x, card.y, card.w, card.h, 8);
      ctx.fill();
      ctx.stroke();
    }

    // Exact same horizontal plot bounds as drawLosPhysicalState so crosshairs align pixel-for-pixel
    const plot: PlotRect = {
      x: card.x + 60,
      y: card.y + 30,
      w: Math.max(60, card.w - 122),
      h: Math.max(40, card.h - 68),
    };

    const { sMin, sMax } = this.getLosPathBounds();

    // Symmetric velocity bounds around v = 0 km/s
    let maxAbsV = 0;
    for (const pt of this.losSamples) {
      const av = Math.abs(pt.v_los_kms);
      if (av > maxAbsV) maxAbsV = av;
    }
    const minWindow = Math.min(220, Math.max(80, st.spectraControls.velWindow * 0.45));
    const rawVLim = Math.max(minWindow, maxAbsV * 1.18);
    const vStep = rawVLim > 400 ? 100 : rawVLim > 180 ? 50 : 25;
    const vLim = Math.ceil(rawVLim / vStep) * vStep;
    const vMin = -vLim;
    const vMax = vLim;

    const mapX = (s: number) => plot.x + ((s - sMin) / Math.max(1e-9, sMax - sMin)) * plot.w;
    const mapV = (v: number) => plot.y + (1 - (v - vMin) / Math.max(1e-9, vMax - vMin)) * plot.h;

    // Header title + colorbar caption
    const fullTitle = '1D Sightline Kinematics — v_los(s) Colored by Metallicity';
    const compactTitle = '1D Kinematics — v_los(s) by log₁₀(Z/Z☉)';
    const rightEdge = card.x + card.w - 12;

    ctx.font = `600 13.5px ${UI_SANS}`;
    const useTitle =
      plot.x + ctx.measureText(fullTitle).width + 90 <= rightEdge ? fullTitle : compactTitle;
    ctx.fillStyle = pal.textPrimary;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.fillText(useTitle, plot.x, card.y + 19);

    ctx.font = `500 11.5px ${UI_MONO}`;
    const cbCaption = 'log₁₀(Z/Z☉)';
    if (plot.x + ctx.measureText(useTitle).width + 20 + ctx.measureText(cbCaption).width <= rightEdge) {
      ctx.fillStyle = pal.textMuted;
      ctx.textAlign = 'right';
      ctx.fillText(cbCaption, rightEdge, card.y + 18.5);
      ctx.textAlign = 'left';
    }

    // Gridlines
    const xTicks = niceTicks(sMin, sMax, Math.min(7, Math.max(4, Math.floor(plot.w / 76))));
    const yTicks = niceTicks(vMin, vMax, Math.min(6, Math.max(3, Math.floor(plot.h / 34))));

    ctx.strokeStyle = pal.gridLine;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (const xt of xTicks) {
      const gx = Math.round(mapX(xt)) + 0.5;
      if (gx >= plot.x && gx <= plot.x + plot.w) {
        ctx.moveTo(gx, plot.y);
        ctx.lineTo(gx, plot.y + plot.h);
      }
    }
    for (const yt of yTicks) {
      const gy = Math.round(mapV(yt)) + 0.5;
      if (gy >= plot.y && gy <= plot.y + plot.h) {
        ctx.moveTo(plot.x, gy);
        ctx.lineTo(plot.x + plot.w, gy);
      }
    }
    ctx.stroke();

    ctx.strokeStyle = pal.borderHairline;
    ctx.strokeRect(plot.x + 0.5, plot.y + 0.5, plot.w - 1, plot.h - 1);

    // Clipped plot interior
    ctx.save();
    ctx.beginPath();
    ctx.rect(plot.x + 1, plot.y + 1, plot.w - 2, plot.h - 2);
    ctx.clip();

    // Horizontal v = 0 km/s systemic reference line
    const yZero = Math.round(mapV(0)) + 0.5;
    if (yZero > plot.y + 3 && yZero < plot.y + plot.h - 3) {
      ctx.save();
      ctx.strokeStyle = pal.losRefLine;
      ctx.lineWidth = 1.15;
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      ctx.moveTo(plot.x, yZero);
      ctx.lineTo(plot.x + plot.w, yZero);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.font = `600 10.5px ${UI_MONO}`;
      ctx.textAlign = 'right';
      ctx.textBaseline = 'bottom';
      ctx.lineJoin = 'round';
      ctx.lineWidth = 2.6;
      ctx.strokeStyle = pal.cardBg;
      ctx.fillStyle = pal.losRefText;
      ctx.strokeText('v = 0 km/s', plot.x + plot.w - 6, yZero - 3);
      ctx.fillText('v = 0 km/s', plot.x + plot.w - 6, yZero - 3);
      ctx.restore();
    }

    // Vertical s = 0 closest-approach dashed marker (aligned with top canvas)
    if (sMin < 0 && sMax > 0) {
      const sx0 = Math.round(mapX(0)) + 0.5;
      ctx.save();
      ctx.strokeStyle = pal.losRefLine;
      ctx.lineWidth = 1.1;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.moveTo(sx0, plot.y);
      ctx.lineTo(sx0, plot.y + plot.h);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();
    }

    const screenPts: LosKinPlotCache['screenPts'] = [];
    for (const sample of this.losSamples) {
      screenPts.push({
        sample,
        sx: mapX(sample.s_kpc),
        syV: mapV(sample.v_los_kms),
      });
    }

    // Draw metallicity-colored curve segment-by-segment
    if (screenPts.length >= 2) {
      ctx.save();
      ctx.lineWidth = 2.3;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      for (let i = 0; i < screenPts.length - 1; i++) {
        const a = screenPts[i];
        const b = screenPts[i + 1];
        const avgZ = 0.5 * (a.sample.log_z + b.sample.log_z);
        ctx.strokeStyle = metallicityColor(avgZ, pal.isLight);
        ctx.beginPath();
        ctx.moveTo(a.sx, a.syV);
        ctx.lineTo(b.sx, b.syV);
        ctx.stroke();
      }
      ctx.restore();

      // Subtle sample markers along the curve so metallicity variations pop cleanly
      const stride = Math.max(1, Math.floor(screenPts.length / 56));
      for (let i = 0; i < screenPts.length; i++) {
        const pt = screenPts[i];
        const isPeak = Boolean(pt.sample.isCloudPeak);
        if (!isPeak && i % stride !== 0) continue;
        const col = metallicityColor(pt.sample.log_z, pal.isLight);
        ctx.save();
        ctx.fillStyle = col;
        ctx.strokeStyle = pal.cardBg;
        ctx.lineWidth = isPeak ? 1.35 : 0.85;
        ctx.beginPath();
        ctx.arc(pt.sx, pt.syV, isPeak ? 3.5 : 2.3, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.restore();
      }
    }

    // Synchronized vertical hover crosshair + glowing metallicity parcel marker
    if (!isExport && this.hoveredLosIdx !== null && screenPts[this.hoveredLosIdx]) {
      const h = screenPts[this.hoveredLosIdx];
      const col = metallicityColor(h.sample.log_z, pal.isLight);
      ctx.save();
      ctx.strokeStyle = pal.losCrosshair;
      ctx.lineWidth = 1.25;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(h.sx, plot.y);
      ctx.lineTo(h.sx, plot.y + plot.h);
      ctx.stroke();
      ctx.setLineDash([]);

      // Outer highlight ring
      ctx.strokeStyle = pal.goldBright;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(h.sx, h.syV, 7.2, 0, Math.PI * 2);
      ctx.stroke();

      ctx.fillStyle = col;
      ctx.strokeStyle = pal.cardBg;
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.arc(h.sx, h.syV, 4.6, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }

    // Subtle interactive hint when uncluttered
    if (!isExport && plot.w >= 260 && plot.h >= 95) {
      ctx.font = `500 11.5px ${UI_SANS}`;
      ctx.fillStyle = pal.textMuted;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'bottom';
      ctx.fillText('Hover along sightline to pulse matching 3D gas parcel', plot.x + 8, plot.y + plot.h - 6);
    }

    ctx.restore(); // end kinematics clip

    // Metallicity Colorbar in the right gutter
    const cbX = plot.x + plot.w + 10;
    const cbW = 8;
    const cbY = plot.y + 4;
    const cbH = Math.max(24, plot.h - 8);
    const grad = ctx.createLinearGradient(0, cbY + cbH, 0, cbY);
    for (let i = 0; i <= 8; i++) {
      const frac = i / 8;
      grad.addColorStop(frac, metallicityColor(-2.5 + frac * 2.8, pal.isLight));
    }
    ctx.fillStyle = grad;
    ctx.strokeStyle = pal.borderHairline;
    ctx.lineWidth = 0.8;
    ctx.beginPath();
    ctx.roundRect(cbX, cbY, cbW, cbH, 3);
    ctx.fill();
    ctx.stroke();

    ctx.font = `500 11px ${UI_MONO}`;
    ctx.fillStyle = pal.textMuted;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText('+0.3', cbX + cbW + 4, cbY + 5);
    ctx.fillText('-1.1', cbX + cbW + 4, cbY + cbH * 0.5);
    ctx.fillText('-2.5', cbX + cbW + 4, cbY + cbH - 5);

    // X-axis ticks & title
    ctx.textBaseline = 'alphabetic';
    ctx.font = `500 11.5px ${UI_MONO}`;
    ctx.fillStyle = pal.textMuted;
    ctx.textAlign = 'center';
    for (const xt of xTicks) {
      const gx = mapX(xt);
      if (gx < plot.x - 2 || gx > plot.x + plot.w + 2) continue;
      ctx.fillText(formatTickValue(xt), gx, plot.y + plot.h + 15);
    }
    ctx.font = `500 12px ${UI_SANS}`;
    ctx.fillStyle = pal.textSecondary;
    drawMathText(ctx, 'Path Length  s  [kpc]', plot.x + plot.w / 2, plot.y + plot.h + 32, { align: 'center' });

    // Left Y-axis ticks & rotated title
    ctx.font = `500 11.5px ${UI_MONO}`;
    ctx.fillStyle = pal.textMuted;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (const yt of yTicks) {
      const gy = mapV(yt);
      if (gy < plot.y - 2 || gy > plot.y + plot.h + 2) continue;
      ctx.fillText(formatTickValue(yt), plot.x - 7, gy);
    }
    ctx.save();
    ctx.translate(card.x + 15, plot.y + plot.h / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.font = `500 12px ${UI_SANS}`;
    ctx.fillStyle = pal.textSecondary;
    drawMathText(ctx, 'v_los  [km s^-1]', 0, 0, { align: 'center', baseline: 'middle' });
    ctx.restore();

    return { rect: plot, sMin, sMax, vMin, vMax, screenPts };
  }

  private drawAzimuthalPolarMap(
    ctx: CanvasRenderingContext2D,
    card: PlotRect,
    pal: AnalysisPalette,
    st: StudioState,
    isExport: boolean,
    drawCardFrame = true,
  ): AzimuthalPolarPlotCache {
    const obj = st.activeObject;
    const bounds = getPhysicalRayBounds(obj);
    const ionOpt = ION_OPTION_MAP.get(this.selectedIon)!;
    const pts = this.radialPoints;
    const cvd = Boolean(st.colorblindSafe);

    if (drawCardFrame) {
      ctx.fillStyle = pal.cardBg;
      ctx.strokeStyle = pal.borderHairline;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(card.x, card.y, card.w, card.h, 8);
      ctx.fill();
      ctx.stroke();
    }

    // Header title (adaptive width so never collides with colorbar or edges)
    const fullTitle = `Polar Sky Map — ${ionOpt.key} (b cos θ, b sin θ)`;
    const shortTitle = `Polar Sky Map — ${ionOpt.key}`;
    ctx.font = `600 13px ${UI_SANS}`;
    const chosenTitle = ctx.measureText(fullTitle).width + 24 <= card.w ? fullTitle : shortTitle;
    ctx.fillStyle = pal.textPrimary;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.fillText(chosenTitle, card.x + 12, card.y + 20);

    // Compute dynamic log N color range (5th-95th percentile clamped nicely)
    const validLogN = pts.map((p) => p.logN).filter(Number.isFinite).sort((a, b) => a - b);
    let cMin = 12.0;
    let cMax = 15.5;
    if (validLogN.length >= 2) {
      cMin = Math.floor(quantileSorted(validLogN, 0.04) * 2) / 2;
      cMax = Math.ceil(quantileSorted(validLogN, 0.96) * 2) / 2;
      if (cMax - cMin < 0.8) {
        const mid = 0.5 * (cMin + cMax);
        cMin = mid - 0.5;
        cMax = mid + 0.5;
      }
    } else if (validLogN.length === 1) {
      cMin = validLogN[0] - 0.5;
      cMax = validLogN[0] + 0.5;
    }

    // Determine outer physical radius and concentric rings
    let dataBMax = 0;
    for (const p of pts) {
      if (Number.isFinite(p.bPhys) && p.bPhys > dataBMax) dataBMax = p.bPhys;
    }
    const refMax = Math.max(dataBMax, bounds.maxImpact * 0.95);
    let ringValues: number[];
    let bMax: number;
    if (bounds.unit === 'kpc' && refMax >= 120 && refMax <= 265) {
      bMax = refMax <= 205 ? 200 : Math.ceil(refMax / 50) * 50;
      ringValues = bMax >= 250 ? [50, 100, 150, 200, 250] : [50, 100, 150, 200];
    } else {
      const safeRef = Math.max(1e-3, refMax);
      const rawTicks = niceTicks(0, safeRef * 1.04, 4).filter((v) => v > 0);
      ringValues = rawTicks.length > 0 ? rawTicks.slice(0, 5) : [safeRef * 0.25, safeRef * 0.5, safeRef * 0.75, safeRef];
      bMax = Math.max(safeRef * 1.03, ringValues[ringValues.length - 1] ?? safeRef);
    }

    // Layout polar circle + right vertical colorbar cleanly with zero overlap
    const cbarW = 10;
    const cbarAreaW = card.w >= 260 ? 50 : 38;
    const padTop = 40;
    const padBot = 28;
    const padLeft = 36;
    const padRight = cbarAreaW + 46;
    const availW = Math.max(70, card.w - padLeft - padRight);
    const availH = Math.max(70, card.h - padTop - padBot);
    const radiusPx = Math.max(32, Math.min(availW, availH) * 0.5);
    const cx = card.x + padLeft + availW * 0.5;
    const cy = card.y + padTop + availH * 0.5;

    // Zone colors (Major-axis disk vs Minor-axis bipolar outflow; CVD-safe Okabe-Ito aligned)
    const majorWedgeFill = cvd
      ? pal.isLight
        ? 'rgba(0, 114, 178, 0.11)'
        : 'rgba(0, 114, 178, 0.16)'
      : pal.isLight
        ? 'rgba(3, 105, 161, 0.09)'
        : 'rgba(56, 189, 248, 0.11)';
    const minorWedgeFill = cvd
      ? pal.isLight
        ? 'rgba(230, 159, 0, 0.14)'
        : 'rgba(230, 159, 0, 0.17)'
      : pal.isLight
        ? 'rgba(180, 83, 9, 0.11)'
        : 'rgba(245, 158, 11, 0.13)';
    const majorAxisStroke = cvd
      ? pal.isLight
        ? 'rgba(0, 114, 178, 0.58)'
        : 'rgba(86, 180, 233, 0.55)'
      : pal.isLight
        ? 'rgba(3, 105, 161, 0.55)'
        : 'rgba(56, 189, 248, 0.50)';
    const minorAxisStroke = cvd
      ? pal.isLight
        ? 'rgba(180, 110, 0, 0.65)'
        : 'rgba(230, 159, 0, 0.62)'
      : pal.isLight
        ? 'rgba(180, 83, 9, 0.58)'
        : 'rgba(251, 191, 36, 0.54)';

    // Base disk background
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, radiusPx, 0, Math.PI * 2);
    ctx.fillStyle = pal.isLight ? 'rgba(241, 241, 235, 0.65)' : 'rgba(18, 20, 27, 0.72)';
    ctx.fill();
    ctx.clip();

    const DEG = Math.PI / 180;
    const fillWedge = (degLo: number, degHi: number, fillStyle: string) => {
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.arc(cx, cy, radiusPx, -degHi * DEG, -degLo * DEG, false);
      ctx.closePath();
      ctx.fillStyle = fillStyle;
      ctx.fill();
    };

    // Shaded +/-30 deg major-axis disk plane wedges (0 deg & 180 deg)
    fillWedge(-30, 30, majorWedgeFill);
    fillWedge(150, 210, majorWedgeFill);

    // Shaded +/-30 deg minor-axis bipolar outflow cones (90 deg & 270 deg)
    fillWedge(60, 120, minorWedgeFill);
    fillWedge(240, 300, minorWedgeFill);

    // Subtle 30° / 60° wedge boundary spokes
    ctx.strokeStyle = pal.gridLine;
    ctx.lineWidth = 1;
    ctx.setLineDash([2, 3]);
    for (const ang of [30, 60, 120, 150]) {
      const rRad = ang * DEG;
      ctx.beginPath();
      ctx.moveTo(cx - Math.cos(rRad) * radiusPx, cy + Math.sin(rRad) * radiusPx);
      ctx.lineTo(cx + Math.cos(rRad) * radiusPx, cy - Math.sin(rRad) * radiusPx);
      ctx.stroke();
    }
    ctx.setLineDash([]);

    // Concentric impact-parameter circles
    for (const rv of ringValues) {
      const rPx = (rv / bMax) * radiusPx;
      if (rPx <= 4 || rPx > radiusPx + 1) continue;
      ctx.beginPath();
      ctx.arc(cx, cy, rPx, 0, Math.PI * 2);
      ctx.strokeStyle = pal.isLight ? 'rgba(17, 19, 24, 0.14)' : 'rgba(255, 255, 255, 0.12)';
      ctx.lineWidth = 1;
      ctx.stroke();
    }

    // Major-axis horizontal reference (0 deg / 180 deg Disk Plane)
    ctx.beginPath();
    ctx.moveTo(cx - radiusPx, cy);
    ctx.lineTo(cx + radiusPx, cy);
    ctx.strokeStyle = majorAxisStroke;
    ctx.lineWidth = 1.25;
    ctx.setLineDash([5, 3]);
    ctx.stroke();

    // Minor-axis vertical reference (90 deg / 270 deg Bipolar Outflow)
    ctx.beginPath();
    ctx.moveTo(cx, cy - radiusPx);
    ctx.lineTo(cx, cy + radiusPx);
    ctx.strokeStyle = minorAxisStroke;
    ctx.lineWidth = 1.25;
    ctx.setLineDash([5, 3]);
    ctx.stroke();
    ctx.setLineDash([]);

    // Subtle central edge-on disk ellipse icon aligned horizontally along major axis
    ctx.save();
    ctx.beginPath();
    ctx.ellipse(cx, cy, Math.max(6, radiusPx * 0.085), Math.max(2.4, radiusPx * 0.026), 0, 0, Math.PI * 2);
    ctx.fillStyle = pal.isLight ? 'rgba(17, 19, 24, 0.22)' : 'rgba(244, 245, 247, 0.28)';
    ctx.fill();
    ctx.strokeStyle = pal.textSecondary;
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.restore();

    ctx.restore(); // end circle clip

    // Outer circle hairline
    ctx.beginPath();
    ctx.arc(cx, cy, radiusPx, 0, Math.PI * 2);
    ctx.strokeStyle = pal.borderStrong;
    ctx.lineWidth = 1.1;
    ctx.stroke();

    // Cardinal axis annotations outside circle
    ctx.font = `600 10.5px ${UI_SANS}`;
    ctx.fillStyle = pal.isLight ? '#7c3f00' : '#fbbf24';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    ctx.fillText('90° Outflow', cx, cy - radiusPx - 5);

    ctx.fillStyle = pal.textMuted;
    ctx.textBaseline = 'top';
    ctx.fillText('270°', cx, cy + radiusPx + 5);

    ctx.fillStyle = cvd
      ? pal.isLight
        ? '#005688'
        : '#56B4E9'
      : pal.isLight
        ? '#0369a1'
        : '#38bdf8';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    if (card.w >= 300) {
      ctx.fillText('0°', cx + radiusPx + 6, cy - 6);
      ctx.fillText('Disk', cx + radiusPx + 6, cy + 6);
    } else {
      ctx.fillText('0°', cx + radiusPx + 5, cy);
    }

    ctx.fillStyle = pal.textMuted;
    ctx.textAlign = 'right';
    ctx.fillText('180°', cx - radiusPx - 5, cy);

    // Plot sightlines at full 0°-360° polar coordinates (b cos theta, b sin theta)
    const screenPts: AzimuthalPolarPlotCache['screenPts'] = [];
    const spanLogN = Math.max(1e-6, cMax - cMin);
    const dotRadius = pts.length > 350 ? 2.8 : pts.length > 120 ? 3.4 : 4.2;

    let activeEntry: { pt: RadialSightlinePoint; sx: number; sy: number; phiDeg: number } | null = null;
    let hoveredEntry: { pt: RadialSightlinePoint; sx: number; sy: number; phiDeg: number } | null = null;

    for (let i = 0; i < pts.length; i++) {
      const pt = pts[i];
      const rad = (pt.azimuthDeg * Math.PI) / 180;
      const rNorm = Math.min(1.0, Math.max(0, pt.bPhys / Math.max(1e-9, bMax)));
      const sx = cx + rNorm * radiusPx * Math.cos(rad);
      const sy = cy - rNorm * radiusPx * Math.sin(rad);
      const phiDeg = foldAzimuthDeg(pt.azimuthDeg);
      const rec = { pt, sx, sy, phiDeg };
      screenPts.push(rec);

      if (pt.isActive) {
        activeEntry = rec;
        continue;
      }
      if (!isExport && this.hoveredAzPolarIdx === i) {
        hoveredEntry = rec;
        continue;
      }

      const tNorm = (pt.logN - cMin) / spanLogN;
      ctx.beginPath();
      ctx.arc(sx, sy, dotRadius, 0, Math.PI * 2);
      ctx.fillStyle = sampleAzimuthalLogNColor(tNorm, cvd, pal.isLight);
      ctx.fill();
      ctx.strokeStyle = pal.isLight ? 'rgba(17, 19, 24, 0.28)' : 'rgba(8, 10, 14, 0.55)';
      ctx.lineWidth = 0.75;
      ctx.stroke();
    }

    // Radial ring tick labels along the 45° diagonal (drawn over scatter with crisp halo)
    ctx.font = `600 9.5px ${UI_MONO}`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    const diagCos = Math.SQRT1_2;
    const diagSin = Math.SQRT1_2;
    for (let idx = 0; idx < ringValues.length; idx++) {
      const rv = ringValues[idx];
      const rPx = (rv / bMax) * radiusPx;
      if (rPx < 18 || rPx > radiusPx + 1) continue;
      if (radiusPx < 78 && idx % 2 === 0 && idx < ringValues.length - 1) continue;
      const lbl = idx === ringValues.length - 1 ? `${formatTickValue(rv)} ${bounds.unit}` : formatTickValue(rv);
      const lx = cx + rPx * diagCos + 3;
      const ly = cy - rPx * diagSin - 3;
      ctx.save();
      ctx.strokeStyle = pal.cardBg;
      ctx.lineWidth = 3.2;
      ctx.lineJoin = 'round';
      ctx.strokeText(lbl, lx, ly);
      ctx.fillStyle = pal.textSecondary;
      ctx.fillText(lbl, lx, ly);
      ctx.restore();
    }

    // Hovered sightline highlight
    if (hoveredEntry) {
      const tNorm = (hoveredEntry.pt.logN - cMin) / spanLogN;
      ctx.beginPath();
      ctx.arc(hoveredEntry.sx, hoveredEntry.sy, dotRadius + 2.4, 0, Math.PI * 2);
      ctx.fillStyle = sampleAzimuthalLogNColor(tNorm, cvd, pal.isLight);
      ctx.fill();
      ctx.strokeStyle = pal.textPrimary;
      ctx.lineWidth = 1.8;
      ctx.stroke();
    }

    // Active sightline bold glowing gold ring
    if (activeEntry) {
      const tNorm = (activeEntry.pt.logN - cMin) / spanLogN;
      ctx.save();
      ctx.beginPath();
      ctx.arc(activeEntry.sx, activeEntry.sy, dotRadius + 5.5, 0, Math.PI * 2);
      ctx.fillStyle = pal.goldGlow;
      ctx.fill();

      ctx.beginPath();
      ctx.arc(activeEntry.sx, activeEntry.sy, dotRadius + 2.5, 0, Math.PI * 2);
      ctx.fillStyle = sampleAzimuthalLogNColor(tNorm, cvd, pal.isLight);
      ctx.fill();
      ctx.strokeStyle = pal.goldBright;
      ctx.lineWidth = 2.4;
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(activeEntry.sx, activeEntry.sy, dotRadius + 4.1, 0, Math.PI * 2);
      ctx.strokeStyle = pal.isLight ? '#111318' : '#ffffff';
      ctx.lineWidth = 0.9;
      ctx.stroke();
      ctx.restore();
    }

    // Compact vertical log N colorbar on right edge
    const cbarH = Math.max(64, Math.min(165, radiusPx * 1.45));
    const cbarX = card.x + card.w - cbarAreaW + 6;
    const cbarY = cy - cbarH * 0.5;
    const steps = 40;
    for (let s = 0; s < steps; s++) {
      const t = 1 - s / (steps - 1);
      const y0 = cbarY + (s / steps) * cbarH;
      const segH = cbarH / steps + 0.8;
      ctx.fillStyle = sampleAzimuthalLogNColor(t, cvd, pal.isLight);
      ctx.fillRect(cbarX, y0, cbarW, segH);
    }
    ctx.strokeStyle = pal.borderStrong;
    ctx.lineWidth = 1;
    ctx.strokeRect(cbarX + 0.5, cbarY + 0.5, cbarW - 1, cbarH - 1);

    ctx.font = `600 9.5px ${UI_MONO}`;
    ctx.fillStyle = pal.textSecondary;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    ctx.fillText('log N', cbarX + cbarW * 0.5, cbarY - 4);

    ctx.font = `500 9.5px ${UI_MONO}`;
    ctx.fillStyle = pal.textMuted;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText(cMax.toFixed(1), cbarX + cbarW + 4, cbarY);
    ctx.textBaseline = 'middle';
    ctx.fillText(((cMin + cMax) * 0.5).toFixed(1), cbarX + cbarW + 4, cbarY + cbarH * 0.5);
    ctx.textBaseline = 'bottom';
    ctx.fillText(cMin.toFixed(1), cbarX + cbarW + 4, cbarY + cbarH);

    // Subtle CVD badge if colorblindSafe is active
    if (cvd && card.w >= 260) {
      ctx.font = `600 9.5px ${UI_MONO}`;
      ctx.fillStyle = pal.textMuted;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'bottom';
      ctx.fillText('cividis (CVD)', card.x + 12, card.y + card.h - 7);
    }

    return {
      card,
      cx,
      cy,
      radiusPx,
      bMax,
      unit: bounds.unit,
      screenPts,
    };
  }

  private drawAzimuthalBimodalityProfile(
    ctx: CanvasRenderingContext2D,
    card: PlotRect,
    pal: AnalysisPalette,
    st: StudioState,
    isExport: boolean,
    drawCardFrame = true,
  ): AzimuthalProfilePlotCache {
    const ionOpt = ION_OPTION_MAP.get(this.selectedIon)!;
    const cvd = Boolean(st.colorblindSafe);
    const result = this.getOrComputeAzimuthalProfile();
    const srcPts = this.getAzimuthalSourcePoints();

    if (drawCardFrame) {
      ctx.fillStyle = pal.cardBg;
      ctx.strokeStyle = pal.borderHairline;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(card.x, card.y, card.w, card.h, 8);
      ctx.fill();
      ctx.stroke();
    }

    const leftMargin = 52;
    const rightMargin = 14;
    const topHeaderH = 30;
    const bottomAxisH = 34;
    const tierGap = 9;
    const plotW = Math.max(60, card.w - leftMargin - rightMargin);
    const totalPlotH = Math.max(76, card.h - topHeaderH - bottomAxisH - tierGap);
    const topH = Math.max(42, Math.floor(totalPlotH * 0.55));
    const botH = Math.max(34, totalPlotH - topH);

    const topRect: PlotRect = {
      x: card.x + leftMargin,
      y: card.y + topHeaderH,
      w: plotW,
      h: topH,
    };
    const botRect: PlotRect = {
      x: card.x + leftMargin,
      y: topRect.y + topRect.h + tierGap,
      w: plotW,
      h: botH,
    };

    // Header title + adaptive Minor-Major statistical readout pill (ZERO middle dots!)
    const fullTitle = `Azimuthal Profile — ${ionOpt.key}`;
    const shortTitle = `Azimuthal (${ionOpt.key})`;
    const rightEdge = card.x + card.w - 10;

    const hasStat = result.delta_log_n !== null && result.major_n_rays > 0 && result.minor_n_rays > 0;
    const delta = result.delta_log_n ?? 0;
    const deltaSign = delta >= 0 ? '+' : '';
    const zStr = Math.abs(result.mann_whitney_z).toFixed(1);
    const pStr = formatAzimuthalPValue(result.p_value);
    const fullPill = hasStat
      ? `Minor - Major: ${deltaSign}${delta.toFixed(2)} dex  z = ${zStr}  ${pStr}`
      : `Major (0-30°): ${result.major_n_rays}  Minor (60-90°): ${result.minor_n_rays}`;
    const compactPill = hasStat
      ? `Δ ${deltaSign}${delta.toFixed(2)} dex  z = ${zStr}  ${pStr}`
      : `N = ${result.total_rays}`;
    const miniPill = hasStat ? `Δ ${deltaSign}${delta.toFixed(2)}  ${pStr}` : `N = ${result.total_rays}`;

    let chosenTitle = shortTitle;
    let chosenPill: string | null = miniPill;
    outerHeader: for (const tc of [fullTitle, shortTitle]) {
      ctx.font = `600 13px ${UI_SANS}`;
      const tw = ctx.measureText(tc).width;
      const availW = rightEdge - (card.x + 12 + tw + 10);
      ctx.font = `600 10.5px ${UI_MONO}`;
      for (const pc of [fullPill, compactPill, miniPill]) {
        if (ctx.measureText(pc).width + 14 <= availW) {
          chosenTitle = tc;
          chosenPill = pc;
          break outerHeader;
        }
      }
    }

    ctx.font = `600 13px ${UI_SANS}`;
    ctx.fillStyle = pal.textPrimary;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.fillText(chosenTitle, card.x + 12, card.y + 19);

    if (chosenPill) {
      const isSignificant = hasStat && result.p_value < 0.05;
      ctx.save();
      ctx.font = `600 10.5px ${UI_MONO}`;
      const bw = Math.min(rightEdge - (card.x + 12), ctx.measureText(chosenPill).width + 12);
      const bh = 19;
      const bx = rightEdge - bw;
      const by = card.y + 5;
      ctx.fillStyle = isSignificant
        ? pal.accentSoft
        : pal.isLight
          ? 'rgba(17, 19, 24, 0.055)'
          : 'rgba(255, 255, 255, 0.065)';
      ctx.strokeStyle = isSignificant ? pal.accentBorder : pal.borderStrong;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(bx, by, bw, bh, 5);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = isSignificant ? pal.accentText : pal.textPrimary;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(chosenPill, bx + bw * 0.5, by + bh * 0.5 + 0.5);
      ctx.restore();
    }

    // X mapping shared across both tiers: Phi in [0, 90] deg
    const mapX = (phi: number) => topRect.x + (Math.max(0, Math.min(90, phi)) / 90) * topRect.w;

    // Y range for top tier: log10 N
    let yLo = Infinity;
    let yHi = -Infinity;
    for (const p of srcPts) {
      if (Number.isFinite(p.logN)) {
        if (p.logN < yLo) yLo = p.logN;
        if (p.logN > yHi) yHi = p.logN;
      }
    }
    if (!Number.isFinite(yLo) || !Number.isFinite(yHi)) {
      yLo = this.fcThreshold - 1.2;
      yHi = this.fcThreshold + 1.2;
    } else {
      yLo = Math.min(yLo, this.fcThreshold - 0.3);
      yHi = Math.max(yHi, this.fcThreshold + 0.3);
      const pad = Math.max(0.35, (yHi - yLo) * 0.14);
      yLo = Math.floor((yLo - pad) * 2) / 2;
      yHi = Math.ceil((yHi + pad) * 2) / 2;
    }
    if (yHi - yLo < 1.0) {
      const mid = 0.5 * (yLo + yHi);
      yLo = mid - 0.6;
      yHi = mid + 0.6;
    }

    const mapYTop = (ln: number) =>
      topRect.y + (1 - (ln - yLo) / Math.max(1e-9, yHi - yLo)) * topRect.h;

    const fcPad = Math.max(5, Math.min(8, botRect.h * 0.08));
    const mapYBot = (fc: number) =>
      botRect.y + fcPad + (1 - Math.max(0, Math.min(1, fc))) * (botRect.h - fcPad * 2);

    const majorZoneFill = cvd
      ? pal.isLight
        ? 'rgba(0, 114, 178, 0.09)'
        : 'rgba(0, 114, 178, 0.13)'
      : pal.isLight
        ? 'rgba(3, 105, 161, 0.075)'
        : 'rgba(56, 189, 248, 0.09)';
    const minorZoneFill = cvd
      ? pal.isLight
        ? 'rgba(230, 159, 0, 0.11)'
        : 'rgba(230, 159, 0, 0.13)'
      : pal.isLight
        ? 'rgba(180, 83, 9, 0.085)'
        : 'rgba(245, 158, 11, 0.105)';

    const drawZones = (rect: PlotRect) => {
      const x0 = mapX(0);
      const x30 = mapX(30);
      const x60 = mapX(60);
      const x90 = mapX(90);
      ctx.fillStyle = majorZoneFill;
      ctx.fillRect(x0, rect.y, x30 - x0, rect.h);
      ctx.fillStyle = minorZoneFill;
      ctx.fillRect(x60, rect.y, x90 - x60, rect.h);
    };

    drawZones(topRect);
    drawZones(botRect);

    // Hovered azimuthal bin vertical highlight across both tiers
    if (!isExport && this.hoveredAzBinIdx !== null && result.bins[this.hoveredAzBinIdx]) {
      const hb = result.bins[this.hoveredAzBinIdx];
      const hx0 = mapX(hb.phi_lo);
      const hx1 = mapX(hb.phi_hi);
      ctx.fillStyle = pal.isLight ? 'rgba(17, 19, 24, 0.065)' : 'rgba(255, 255, 255, 0.07)';
      ctx.fillRect(hx0, topRect.y, hx1 - hx0, topRect.h);
      ctx.fillRect(hx0, botRect.y, hx1 - hx0, botRect.h);
    }

    // Gridlines for both tiers
    const xTicks = [0, 15, 30, 45, 60, 75, 90];
    const yTopTicks = niceTicks(yLo, yHi, Math.max(3, Math.min(5, Math.floor(topRect.h / 28))));
    const yBotTicks = [0, 0.5, 1.0];

    ctx.strokeStyle = pal.gridLine;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (const xt of xTicks) {
      const gx = Math.round(mapX(xt)) + 0.5;
      ctx.moveTo(gx, topRect.y);
      ctx.lineTo(gx, topRect.y + topRect.h);
      ctx.moveTo(gx, botRect.y);
      ctx.lineTo(gx, botRect.y + botRect.h);
    }
    for (const yt of yTopTicks) {
      const gy = Math.round(mapYTop(yt)) + 0.5;
      if (gy >= topRect.y && gy <= topRect.y + topRect.h) {
        ctx.moveTo(topRect.x, gy);
        ctx.lineTo(topRect.x + topRect.w, gy);
      }
    }
    for (const yt of yBotTicks) {
      const gy = Math.round(mapYBot(yt)) + 0.5;
      ctx.moveTo(botRect.x, gy);
      ctx.lineTo(botRect.x + botRect.w, gy);
    }
    ctx.stroke();

    // Subtle zone labels inside top tier
    ctx.font = `600 9.5px ${UI_SANS}`;
    ctx.textBaseline = 'top';
    ctx.textAlign = 'center';
    ctx.fillStyle = cvd
      ? pal.isLight
        ? '#005688'
        : '#56B4E9'
      : pal.isLight
        ? '#0369a1'
        : '#7dd3fc';
    ctx.fillText('Major (Disk)', mapX(15), topRect.y + 4);
    ctx.fillStyle = cvd
      ? pal.isLight
        ? '#8c5a00'
        : '#E69F00'
      : pal.isLight
        ? '#92400e'
        : '#fcd34d';
    ctx.fillText('Minor (Outflow)', mapX(75), topRect.y + 4);

    // --- TOP TIER: log N(Phi) scatter + threshold + shaded IQR + median ---
    ctx.save();
    ctx.beginPath();
    ctx.rect(topRect.x + 1, topRect.y + 1, topRect.w - 2, topRect.h - 2);
    ctx.clip();

    // Individual sightlines (faint background dots)
    const activePt = this.radialPoints.find((p) => p.isActive) ?? null;
    ctx.fillStyle = pal.isLight ? 'rgba(30, 41, 59, 0.22)' : 'rgba(203, 213, 225, 0.22)';
    for (const p of srcPts) {
      if (p.isActive) continue;
      const sx = mapX(foldAzimuthDeg(p.azimuthDeg));
      const sy = mapYTop(p.logN);
      ctx.beginPath();
      ctx.arc(sx, sy, 2.0, 0, Math.PI * 2);
      ctx.fill();
    }

    // Detection threshold dashed line
    const yThresh = Math.round(mapYTop(this.fcThreshold)) + 0.5;
    if (yThresh >= topRect.y && yThresh <= topRect.y + topRect.h) {
      ctx.strokeStyle = pal.isLight ? 'rgba(154, 101, 8, 0.55)' : 'rgba(251, 191, 36, 0.50)';
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.moveTo(topRect.x, yThresh);
      ctx.lineTo(topRect.x + topRect.w, yThresh);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.font = `600 9.5px ${UI_MONO}`;
      ctx.fillStyle = pal.accentText;
      ctx.textAlign = 'right';
      ctx.textBaseline = 'bottom';
      drawMathText(ctx, `N_{th} ${this.fcThreshold.toFixed(1)}`, topRect.x + topRect.w - 5, yThresh - 2, { align: 'right', baseline: 'bottom', color: pal.accentText });
    }

    const validBins = result.bins.filter(
      (b) =>
        b.n_rays > 0 &&
        b.median_log_n !== null &&
        b.p25_log_n !== null &&
        b.p75_log_n !== null,
    );

    // Shaded IQR [p25, p75] band
    if (validBins.length >= 2) {
      ctx.beginPath();
      validBins.forEach((b, idx) => {
        const sx = mapX(0.5 * (b.phi_lo + b.phi_hi));
        const sy = mapYTop(b.p75_log_n!);
        if (idx === 0) ctx.moveTo(sx, sy);
        else ctx.lineTo(sx, sy);
      });
      for (let idx = validBins.length - 1; idx >= 0; idx--) {
        const b = validBins[idx];
        ctx.lineTo(mapX(0.5 * (b.phi_lo + b.phi_hi)), mapYTop(b.p25_log_n!));
      }
      ctx.closePath();
      ctx.fillStyle = pal.bandFill;
      ctx.fill();
      ctx.strokeStyle = pal.bandStroke;
      ctx.lineWidth = 1;
      ctx.stroke();
    }

    // Median log N(Phi) curve + nodes
    const medColor = pal.medianStroke;
    if (validBins.length >= 2) {
      ctx.beginPath();
      validBins.forEach((b, idx) => {
        const sx = mapX(0.5 * (b.phi_lo + b.phi_hi));
        const sy = mapYTop(b.median_log_n!);
        if (idx === 0) ctx.moveTo(sx, sy);
        else ctx.lineTo(sx, sy);
      });
      ctx.strokeStyle = medColor;
      ctx.lineWidth = 2.2;
      ctx.stroke();
    }

    for (let i = 0; i < result.bins.length; i++) {
      const b = result.bins[i];
      if (b.n_rays === 0 || b.median_log_n === null) continue;
      const sx = mapX(0.5 * (b.phi_lo + b.phi_hi));
      const sy = mapYTop(b.median_log_n);
      const isHov = !isExport && this.hoveredAzBinIdx === i;
      ctx.beginPath();
      ctx.arc(sx, sy, isHov ? 4.8 : 3.6, 0, Math.PI * 2);
      ctx.fillStyle = medColor;
      ctx.fill();
      ctx.strokeStyle = pal.cardBg;
      ctx.lineWidth = 1.4;
      ctx.stroke();
    }

    // Active sightline gold dot on top tier
    if (this.activeObsSurvey) {
      const obsAzPts = this.getActiveObsPoints('azimuthal');
      const obsPal = getObsDrawPalette(pal.isLight, Boolean(st.colorblindSafe));
      if (obsAzPts.length > 0) {
        const hits = drawObsPoints(ctx, obsAzPts, this.activeObsSurvey, mapX, mapYTop, obsPal, {
          xTransform: (p) => Math.max(0, Math.min(90, p.x)),
          hoveredPt: isExport ? null : this.hoveredObsPoint,
        });
        if (!isExport) this.obsAzHits = hits;
      } else if (!isExport) {
        this.obsAzHits = [];
      }
    } else if (!isExport) {
      this.obsAzHits = [];
    }

    if (activePt && Number.isFinite(activePt.logN)) {
      const ax = mapX(foldAzimuthDeg(activePt.azimuthDeg));
      const ay = mapYTop(activePt.logN);
      ctx.beginPath();
      ctx.arc(ax, ay, 5.2, 0, Math.PI * 2);
      ctx.fillStyle = pal.goldGlow;
      ctx.fill();
      ctx.beginPath();
      ctx.arc(ax, ay, 3.2, 0, Math.PI * 2);
      ctx.fillStyle = pal.goldBright;
      ctx.fill();
      ctx.strokeStyle = pal.isLight ? '#111318' : '#ffffff';
      ctx.lineWidth = 1;
      ctx.stroke();
    }

    ctx.restore(); // end top tier clip

    // --- BOTTOM TIER: Covering fraction f_c(Phi) with 68% Wilson CI ---
    ctx.save();
    ctx.beginPath();
    ctx.rect(botRect.x + 1, botRect.y + 1, botRect.w - 2, botRect.h - 2);
    ctx.clip();

    // f_c = 0.5 dashed reference
    const yFcHalf = Math.round(mapYBot(0.5)) + 0.5;
    ctx.strokeStyle = pal.borderStrong;
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(botRect.x, yFcHalf);
    ctx.lineTo(botRect.x + botRect.w, yFcHalf);
    ctx.stroke();
    ctx.setLineDash([]);

    const fcColor = cvd
      ? pal.isLight
        ? '#B46900'
        : '#E69F00'
      : pal.isLight
        ? '#b45309'
        : '#f59e0b';
    const fcFill = cvd
      ? pal.isLight
        ? 'rgba(230, 159, 0, 0.14)'
        : 'rgba(230, 159, 0, 0.15)'
      : pal.isLight
        ? 'rgba(180, 83, 9, 0.12)'
        : 'rgba(245, 158, 11, 0.14)';

    const nonEmptyBins = result.bins.filter((b) => b.n_rays > 0);
    if (nonEmptyBins.length >= 2) {
      ctx.beginPath();
      nonEmptyBins.forEach((b, idx) => {
        const sx = mapX(0.5 * (b.phi_lo + b.phi_hi));
        const sy = mapYBot(b.fc_hi68);
        if (idx === 0) ctx.moveTo(sx, sy);
        else ctx.lineTo(sx, sy);
      });
      for (let idx = nonEmptyBins.length - 1; idx >= 0; idx--) {
        const b = nonEmptyBins[idx];
        ctx.lineTo(mapX(0.5 * (b.phi_lo + b.phi_hi)), mapYBot(b.fc_lo68));
      }
      ctx.closePath();
      ctx.fillStyle = fcFill;
      ctx.fill();

      ctx.beginPath();
      nonEmptyBins.forEach((b, idx) => {
        const sx = mapX(0.5 * (b.phi_lo + b.phi_hi));
        const sy = mapYBot(b.fc);
        if (idx === 0) ctx.moveTo(sx, sy);
        else ctx.lineTo(sx, sy);
      });
      ctx.strokeStyle = fcColor;
      ctx.lineWidth = 2.0;
      ctx.stroke();
    }

    const binCaches: AzimuthalProfilePlotCache['bins'] = [];
    for (let i = 0; i < result.bins.length; i++) {
      const b = result.bins[i];
      const sxLo = mapX(b.phi_lo);
      const sxHi = mapX(b.phi_hi);
      const sxMid = mapX(0.5 * (b.phi_lo + b.phi_hi));
      const syMed = b.median_log_n !== null ? mapYTop(b.median_log_n) : null;
      const syFc = mapYBot(b.fc);
      binCaches.push({ bin: b, sxLo, sxHi, sxMid, syMed, syFc });

      if (b.n_rays === 0) continue;
      const syLo = mapYBot(b.fc_lo68);
      const syHi = mapYBot(b.fc_hi68);
      const isHov = !isExport && this.hoveredAzBinIdx === i;

      // 68% Wilson CI vertical bar + caps
      ctx.strokeStyle = fcColor;
      ctx.lineWidth = isHov ? 2.0 : 1.5;
      ctx.beginPath();
      ctx.moveTo(sxMid, syLo);
      ctx.lineTo(sxMid, syHi);
      ctx.moveTo(sxMid - 3.5, syLo);
      ctx.lineTo(sxMid + 3.5, syLo);
      ctx.moveTo(sxMid - 3.5, syHi);
      ctx.lineTo(sxMid + 3.5, syHi);
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(sxMid, syFc, isHov ? 4.8 : 3.6, 0, Math.PI * 2);
      ctx.fillStyle = fcColor;
      ctx.fill();
      ctx.strokeStyle = pal.cardBg;
      ctx.lineWidth = 1.4;
      ctx.stroke();
    }

    ctx.restore(); // end bottom tier clip

    // Plot frames
    ctx.strokeStyle = pal.borderHairline;
    ctx.lineWidth = 1;
    ctx.strokeRect(topRect.x + 0.5, topRect.y + 0.5, topRect.w - 1, topRect.h - 1);
    ctx.strokeRect(botRect.x + 0.5, botRect.y + 0.5, botRect.w - 1, botRect.h - 1);

    // Y-axis tick labels (top tier: log10 N)
    ctx.font = `500 10px ${UI_MONO}`;
    ctx.fillStyle = pal.textMuted;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (const yt of yTopTicks) {
      const gy = mapYTop(yt);
      if (gy >= topRect.y + 5 && gy <= topRect.y + topRect.h - 5) {
        ctx.fillText(yt.toFixed(1), topRect.x - 6, gy);
      }
    }

    // Y-axis tick labels (bottom tier: f_c)
    for (const yt of yBotTicks) {
      const gy = mapYBot(yt);
      ctx.fillText(yt.toFixed(1), botRect.x - 6, gy);
    }

    // Rotated Y-axis titles
    ctx.save();
    ctx.font = `600 10.5px ${UI_SANS}`;
    ctx.fillStyle = pal.textSecondary;
    ctx.translate(card.x + 14, topRect.y + topRect.h * 0.5);
    ctx.rotate(-Math.PI * 0.5);
    drawMathText(ctx, 'log_10 N', 0, 0, { align: 'center', baseline: 'middle' });
    ctx.restore();

    ctx.save();
    ctx.font = `600 10.5px ${UI_SANS}`;
    ctx.fillStyle = pal.textSecondary;
    ctx.translate(card.x + 14, botRect.y + botRect.h * 0.5);
    ctx.rotate(-Math.PI * 0.5);
    drawMathText(ctx, 'f_c (68% CI)', 0, 0, { align: 'center', baseline: 'middle' });
    ctx.restore();

    // Shared bottom X-axis ticks and label
    ctx.font = `500 10px ${UI_MONO}`;
    ctx.fillStyle = pal.textMuted;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (const xt of xTicks) {
      const gx = mapX(xt);
      ctx.fillText(`${xt}°`, gx, botRect.y + botRect.h + 4);
    }

    ctx.font = `600 10.5px ${UI_SANS}`;
    ctx.fillStyle = pal.textSecondary;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    const xAxisLbl =
      plotW >= 320
        ? 'Folded Azimuth Φ [deg]  (0° Major / Disk — 90° Minor / Outflow)'
        : 'Folded Azimuth Φ [deg]  (0° Disk — 90° Outflow)';
    ctx.fillText(xAxisLbl, botRect.x + botRect.w * 0.5, card.y + card.h - 3);

    return {
      card,
      topRect,
      botRect,
      result,
      bins: binCaches,
    };
  }

  private findNearestAzPolar(x: number, y: number, maxRadius = 16): number | null {
    if (!this.azPolarCache) return null;
    let bestIdx: number | null = null;
    let bestD2 = maxRadius * maxRadius;
    for (let i = 0; i < this.azPolarCache.screenPts.length; i++) {
      const p = this.azPolarCache.screenPts[i];
      const dx = p.sx - x;
      const dy = p.sy - y;
      const d2 = dx * dx + dy * dy;
      if (d2 <= bestD2) {
        bestD2 = d2;
        bestIdx = i;
      }
    }
    return bestIdx;
  }

  private handleAzPolarPointerMove(e: PointerEvent): void {
    const rect = this.radialCanvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;

    const idx = this.findNearestAzPolar(x, y, 16);
    if (idx !== null && this.azPolarCache) {
      const hit = this.azPolarCache.screenPts[idx];
      const pt = hit.pt;
      const changed = this.hoveredAzPolarIdx !== idx;
      this.hoveredAzPolarIdx = idx;
      this.radialCanvas.style.cursor = 'pointer';

      const bStr = formatPhysicalLength(pt.bPhys, this.azPolarCache.unit, false);
      const rayLabel = pt.index >= 0 ? `Ray #${pt.index + 1}` : 'Custom Ray';
      const zoneTag = hit.phiDeg <= 30 ? 'Major (Disk)' : hit.phiDeg >= 60 ? 'Minor (Outflow)' : 'Intermediate';
      const activeTag = pt.isActive ? '  |  ACTIVE' : '  |  Click to jump';
      this.showTooltip(
        this.radialCanvas,
        hit.sx,
        hit.sy,
        `${rayLabel} (${pt.id})  |  b = ${bStr}\nΦ = ${hit.phiDeg.toFixed(1)}° (θ = ${Math.round(pt.azimuthDeg)}°, ${zoneTag})  |  log₁₀ N(${this.selectedIon}) = ${pt.logN.toFixed(2)}${activeTag}`,
        this.azPolarCache.card,
      );
      if (changed) this.draw();
      return;
    }

    if (this.hoveredAzPolarIdx !== null) {
      this.hoveredAzPolarIdx = null;
      this.radialCanvas.style.cursor = 'default';
      this.hideTooltip();
      this.draw();
    }
  }

  private handleAzPolarClick(e: MouseEvent): void {
    const rect = this.radialCanvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;

    const idx = this.findNearestAzPolar(x, y, 22);
    if (idx === null || !this.azPolarCache) return;

    const hit = this.azPolarCache.screenPts[idx];
    const pt = hit.pt;
    this.optimisticSid = pt.id;
    for (const p of this.radialPoints) {
      p.isActive = p.id === pt.id;
    }
    for (const item of this.ionIonPoints) {
      item.pt.isActive = item.pt.id === pt.id;
    }
    if (this.tooltipEl.classList.contains('visible')) {
      const bStr = formatPhysicalLength(pt.bPhys, this.azPolarCache.unit, false);
      const rayLabel = pt.index >= 0 ? `Ray #${pt.index + 1}` : 'Custom Ray';
      this.showTooltip(
        this.radialCanvas,
        hit.sx,
        hit.sy,
        `${rayLabel} (${pt.id})  |  b = ${bStr}\nΦ = ${hit.phiDeg.toFixed(1)}° (θ = ${Math.round(pt.azimuthDeg)}°)  |  log₁₀ N(${this.selectedIon}) = ${pt.logN.toFixed(2)}  |  ACTIVE`,
        this.azPolarCache.card,
      );
    }
    this.draw();
    this.callbacks.onSelectSightline(pt);
  }

  private findNearestAzBin(x: number, y: number): number | null {
    const cache = this.azProfileCache;
    if (!cache) return null;
    const inTop =
      x >= cache.topRect.x &&
      x <= cache.topRect.x + cache.topRect.w &&
      y >= cache.topRect.y &&
      y <= cache.topRect.y + cache.topRect.h;
    const inBot =
      x >= cache.botRect.x &&
      x <= cache.botRect.x + cache.botRect.w &&
      y >= cache.botRect.y &&
      y <= cache.botRect.y + cache.botRect.h;
    if (!inTop && !inBot) return null;

    for (let i = 0; i < cache.bins.length; i++) {
      const b = cache.bins[i];
      if (x >= b.sxLo && x <= b.sxHi + 0.5) return i;
    }
    return null;
  }

  private handleAzProfilePointerMove(e: PointerEvent): void {
    const rect = this.phaseCanvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;

    const obsHit = this.findNearestObsHit(this.obsAzHits, x, y, 12);
    if (obsHit && this.azProfileCache) {
      const changed = this.hoveredObsPoint !== obsHit.pt || this.hoveredAzBinIdx !== null;
      this.hoveredObsPoint = obsHit.pt;
      this.hoveredAzBinIdx = null;
      this.phaseCanvas.style.cursor = 'help';
      this.showTooltip(
        this.phaseCanvas,
        obsHit.sx,
        obsHit.sy,
        formatObsPointTooltip(obsHit),
        this.azProfileCache.card,
      );
      if (changed) this.draw();
      return;
    }

    const bIdx = this.findNearestAzBin(x, y);
    if (bIdx !== null && this.azProfileCache) {
      const hit = this.azProfileCache.bins[bIdx];
      const b = hit.bin;
      const changed = this.hoveredAzBinIdx !== bIdx || this.hoveredObsPoint !== null;
      this.hoveredObsPoint = null;
      this.hoveredAzBinIdx = bIdx;
      this.phaseCanvas.style.cursor = 'crosshair';

      const medTxt =
        b.median_log_n !== null && b.p25_log_n !== null && b.p75_log_n !== null
          ? `Med log N = ${b.median_log_n.toFixed(2)} [${b.p25_log_n.toFixed(2)}, ${b.p75_log_n.toFixed(2)}]`
          : 'No sightlines in bin';
      const plusErr = Math.max(0, b.fc_hi68 - b.fc).toFixed(2);
      const minusErr = Math.max(0, b.fc - b.fc_lo68).toFixed(2);
      const fcTxt =
        b.n_rays > 0
          ? `f_c = ${b.fc.toFixed(2)} (+${plusErr}/−${minusErr})  (${b.n_detected}/${b.n_rays})`
          : 'f_c = —';
      const anchorY = hit.syMed ?? hit.syFc;
      this.showTooltip(
        this.phaseCanvas,
        hit.sxMid,
        anchorY,
        `Φ ∈ [${Math.round(b.phi_lo)}°, ${Math.round(b.phi_hi)}°]  |  ${b.n_rays} rays\n${medTxt}  |  ${fcTxt}`,
        this.azProfileCache.card,
      );
      if (changed) this.draw();
      return;
    }

    if (this.hoveredAzBinIdx !== null) {
      this.hoveredAzBinIdx = null;
      this.phaseCanvas.style.cursor = 'default';
      this.hideTooltip();
      this.draw();
    }
  }

  private findNearestRadial(x: number, y: number, maxRadius = 14): number | null {
    const rc = this.radialCache;
    if (!rc) return null;
    if (
      x < rc.rect.x - 10 ||
      x > rc.rect.x + rc.rect.w + 10 ||
      y < rc.rect.y - 10 ||
      y > rc.rect.y + rc.rect.h + 10
    ) {
      return null;
    }
    let bestIdx: number | null = null;
    let bestD2 = maxRadius * maxRadius;
    for (let i = 0; i < rc.screenPts.length; i++) {
      const sp = rc.screenPts[i];
      const dx = sp.sx - x;
      const dy = sp.sy - y;
      const d2 = dx * dx + dy * dy;
      if (d2 <= bestD2) {
        bestD2 = d2;
        bestIdx = i;
      }
    }
    return bestIdx;
  }

  private findNearestPhase(x: number, y: number, maxRadius = 12): number | null {
    const pc = this.phaseCache;
    if (!pc) return null;
    if (
      x < pc.rect.x - 6 ||
      x > pc.rect.x + pc.rect.w + 6 ||
      y < pc.rect.y - 6 ||
      y > pc.rect.y + pc.rect.h + 6
    ) {
      return null;
    }
    let bestIdx: number | null = null;
    let bestD2 = maxRadius * maxRadius;
    // Prefer Voigt component anchors when overlapping
    for (let i = 0; i < pc.screenPts.length; i++) {
      const sp = pc.screenPts[i];
      const dx = sp.sx - x;
      const dy = sp.sy - y;
      const d2 = dx * dx + dy * dy;
      const bias = sp.parcel.isComponent ? 0.65 : 1.0;
      if (d2 * bias <= bestD2) {
        bestD2 = d2 * bias;
        bestIdx = i;
      }
    }
    return bestIdx;
  }

  private findNearestFcBin(x: number, y: number): number | null {
    const fc = this.fcCache;
    if (!fc) return null;
    if (
      x < fc.rect.x - 6 ||
      x > fc.rect.x + fc.rect.w + 6 ||
      y < fc.rect.y - 6 ||
      y > fc.rect.y + fc.rect.h + 6
    ) {
      return null;
    }
    for (let i = 0; i < fc.bins.length; i++) {
      const b = fc.bins[i];
      if (x >= b.sxLo - 2 && x <= b.sxHi + 2) {
        return i;
      }
    }
    let bestIdx: number | null = null;
    let bestDist = 24;
    for (let i = 0; i < fc.bins.length; i++) {
      const d = Math.abs(fc.bins[i].sxMid - x);
      if (d < bestDist) {
        bestDist = d;
        bestIdx = i;
      }
    }
    return bestIdx;
  }

  private findNearestIonIon(x: number, y: number, maxRadius = 16): number | null {
    const ic = this.ionIonCache;
    if (!ic) return null;
    if (
      x < ic.rect.x - 10 ||
      x > ic.rect.x + ic.rect.w + 10 ||
      y < ic.rect.y - 10 ||
      y > ic.rect.y + ic.rect.h + 10
    ) {
      return null;
    }
    let bestIdx: number | null = null;
    let bestD2 = maxRadius * maxRadius;
    for (let i = 0; i < ic.screenPts.length; i++) {
      const sp = ic.screenPts[i];
      const dx = sp.sx - x;
      const dy = sp.sy - y;
      const d2 = dx * dx + dy * dy;
      if (d2 <= bestD2) {
        bestD2 = d2;
        bestIdx = i;
      }
    }
    return bestIdx;
  }

  private findNearestLosIndex(canvasEl: HTMLCanvasElement, x: number, y: number): number | null {
    const isTop = canvasEl === this.radialCanvas;
    const cache = isTop ? this.losStateCache : this.losKinCache;
    if (!cache || cache.screenPts.length === 0) return null;
    const r = cache.rect;
    if (x < r.x - 6 || x > r.x + r.w + 6 || y < r.y - 6 || y > r.y + r.h + 6) {
      return null;
    }
    let bestIdx = 0;
    let bestDx = Infinity;
    for (let i = 0; i < cache.screenPts.length; i++) {
      const dx = Math.abs(cache.screenPts[i].sx - x);
      if (dx < bestDx) {
        bestDx = dx;
        bestIdx = i;
      }
    }
    return bestIdx;
  }

  private handleLosPointerMove(e: PointerEvent, canvasEl: HTMLCanvasElement): void {
    const rect = canvasEl.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;

    const idx = this.findNearestLosIndex(canvasEl, x, y);
    if (idx !== null && this.losSamples[idx]) {
      const sample = this.losSamples[idx];
      const changed = this.hoveredLosIdx !== idx;
      this.hoveredLosIdx = idx;
      canvasEl.style.cursor = 'crosshair';

      const isTop = canvasEl === this.radialCanvas;
      const sx = isTop
        ? (this.losStateCache?.screenPts[idx]?.sx ?? x)
        : (this.losKinCache?.screenPts[idx]?.sx ?? x);
      const sy = isTop
        ? (this.losStateCache?.screenPts[idx]?.syNh ?? y)
        : (this.losKinCache?.screenPts[idx]?.syV ?? y);

      const sOk = typeof sample.s_kpc === 'number' && Number.isFinite(sample.s_kpc);
      const sSign = sOk && sample.s_kpc >= 0 ? '+' : '';
      const sFmt = !sOk
        ? '\u2014'
        : Math.abs(sample.s_kpc) < 1 && Math.abs(sample.s_kpc) > 0
          ? sample.s_kpc.toFixed(2)
          : sample.s_kpc.toFixed(1);
      const zOk = typeof sample.log_z === 'number' && Number.isFinite(sample.log_z);
      const zSign = zOk && sample.log_z >= 0 ? '+' : '';
      const vOk = typeof sample.v_los_kms === 'number' && Number.isFinite(sample.v_los_kms);
      const vSign = vOk && sample.v_los_kms > 0 ? '+' : '';
      const vFmt = vOk ? `${vSign}${Math.round(sample.v_los_kms)}` : '\u2014';
      const cloudTag = sample.ionTag ? ` [${sample.ionTag}]` : '';
      const losPlotRect = isTop ? this.losStateCache?.rect : this.losKinCache?.rect;

      this.showTooltip(
        canvasEl,
        sx,
        sy,
        `s=${sSign}${sFmt} kpc  v=${vFmt} km/s${cloudTag}\nlog nH=${safeFixed(sample.log_nh, 2)}  log T=${safeFixed(sample.log_t, 2)}  log Z=${zSign}${safeFixed(sample.log_z, 2)}`,
        losPlotRect,
      );
      this.emitLosVelocityHighlight(sample);
      if (changed) this.draw();
      return;
    }

    if (this.hoveredLosIdx !== null) {
      this.hoveredLosIdx = null;
      canvasEl.style.cursor = 'default';
      this.hideTooltip();
      this.clearLosVelocityHighlight();
      this.draw();
    }
  }

  private emitLosVelocityHighlight(sample: LosProfileSample): void {
    const safeNum = (v: unknown, digits: number, fallback = 0): number =>
      typeof v === 'number' && Number.isFinite(v) ? Number(v.toFixed(digits)) : fallback;
    const { sMin, sMax } = this.getLosPathBounds();
    const sVal = typeof sample.s_kpc === 'number' && Number.isFinite(sample.s_kpc) ? sample.s_kpc : 0;
    const rawT = (sVal - sMin) / Math.max(1e-9, sMax - sMin);
    const tNorm = Number.isFinite(rawT) ? Math.max(0, Math.min(1, rawT)) : 0;
    const velWindow = this.lastUpdate?.state.spectraControls.velWindow ?? 500;
    const vRounded = safeNum(sample.v_los_kms, 2);
    const sig = `${safeFixed(sample.s_kpc, 2)}|${safeFixed(vRounded, 1)}|${safeFixed(tNorm, 3)}|${velWindow}`;
    if (sig === this.lastLosHighlightSig) return;
    this.lastLosHighlightSig = sig;

    const detail: LosVelocityHighlightDetail = {
      active: true,
      v_kms: vRounded,
      s_kpc: safeNum(sample.s_kpc, 3),
      t: safeNum(tNorm, 4),
      ion:
        sample.ionTag ??
        `LOS s=${typeof sample.s_kpc === 'number' && Number.isFinite(sample.s_kpc) ? `${sample.s_kpc >= 0 ? '+' : ''}${sample.s_kpc.toFixed(1)}` : '\u2014'} kpc`,
      log_nh: safeNum(sample.log_nh, 3),
      log_t: safeNum(sample.log_t, 3),
      log_z: safeNum(sample.log_z, 3),
    };

    this.callbacks.onHighlightVelocity?.(detail);
    window.dispatchEvent(
      new CustomEvent('cgs:highlight-velocity', {
        detail: {
          ...detail,
          s: detail.t,
          velWindow,
        },
      }),
    );
  }

  private clearLosVelocityHighlight(): void {
    if (this.lastLosHighlightSig === '' || this.lastLosHighlightSig === 'clear') return;
    this.lastLosHighlightSig = 'clear';
    const detail: LosVelocityHighlightDetail = { active: false, clear: true };
    this.callbacks.onHighlightVelocity?.(detail);
    window.dispatchEvent(
      new CustomEvent('cgs:highlight-velocity', {
        detail,
      }),
    );
  }

  private handleFcPointerMove(e: PointerEvent): void {
    const rect = this.radialCanvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;

    const obsHit = this.findNearestObsHit(this.obsFcHits, x, y, 12);
    if (obsHit && this.fcCache) {
      const changed = this.hoveredObsPoint !== obsHit.pt || this.hoveredFcBinIdx !== null;
      this.hoveredObsPoint = obsHit.pt;
      this.hoveredFcBinIdx = null;
      this.radialCanvas.style.cursor = 'help';
      this.showTooltip(
        this.radialCanvas,
        obsHit.sx,
        obsHit.sy,
        formatObsPointTooltip(obsHit),
        this.fcCache.rect,
      );
      if (changed) this.draw();
      return;
    }

    const bIdx = this.findNearestFcBin(x, y);
    if (bIdx !== null && this.fcCache && this.fcCache.bins[bIdx]) {
      const hit = this.fcCache.bins[bIdx];
      const bin = hit.bin;
      const changed =
        this.hoveredFcBinIdx !== bIdx ||
        this.hoveredIonIonIdx !== null ||
        this.hoveredObsPoint !== null;
      this.hoveredObsPoint = null;
      this.hoveredFcBinIdx = bIdx;
      this.hoveredIonIonIdx = null;
      this.radialCanvas.style.cursor = 'crosshair';

      const bLoStr = formatPhysicalLength(bin.bLo, this.fcCache.unit, true);
      const bHiStr = formatPhysicalLength(bin.bHi, this.fcCache.unit, false);
      const plusErr = Math.max(0, bin.hi - bin.fc);
      const minusErr = Math.max(0, bin.fc - bin.lo);
      this.showTooltip(
        this.radialCanvas,
        hit.sxMid,
        hit.syFc,
        `Annulus #${bIdx + 1}  |  b = ${bLoStr}–${bHiStr}  |  f_c = ${bin.fc.toFixed(2)} (+${plusErr.toFixed(2)}/−${minusErr.toFixed(2)})  (${bin.k}/${bin.n} > 10^${this.fcThreshold.toFixed(1)})`,
      );
      if (changed) this.draw();
      return;
    }

    if (this.hoveredFcBinIdx !== null) {
      this.hoveredFcBinIdx = null;
      this.radialCanvas.style.cursor = 'default';
      this.hideTooltip();
      this.draw();
    }
  }

  private handleIonIonPointerMove(e: PointerEvent): void {
    const rect = this.phaseCanvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;

    const idx = this.findNearestIonIon(x, y, 16);
    if (idx !== null && this.ionIonCache) {
      const hit = this.ionIonCache.screenPts[idx];
      const { pt, logNX, logNY, logRatio } = hit.item;
      const changed = this.hoveredIonIonIdx !== idx || this.hoveredFcBinIdx !== null;
      this.hoveredIonIonIdx = idx;
      this.hoveredFcBinIdx = null;
      this.phaseCanvas.style.cursor = 'pointer';

      const bStr = formatPhysicalLength(pt.bPhys, this.ionIonCache.unit, false);
      const rayLabel = pt.index >= 0 ? `Ray #${pt.index + 1}` : 'Custom Ray';
      const sign = logRatio >= 0 ? '+' : '';
      let cloudyTag = '';
      if (this.showCloudyRatio && this.activeCloudyRatio) {
        const cr = this.activeCloudyRatio;
        const inCie =
          cr.cieRatioMin !== null &&
          cr.cieRatioMax !== null &&
          logRatio >= cr.cieRatioMin &&
          logRatio <= cr.cieRatioMax;
        const inPie =
          cr.pieRatioMin !== null &&
          cr.pieRatioMax !== null &&
          logRatio >= cr.pieRatioMin &&
          logRatio <= cr.pieRatioMax;
        if (inCie && inPie) cloudyTag = '  |  CLOUDY CIE/PIE';
        else if (inCie) cloudyTag = '  |  CLOUDY CIE';
        else if (inPie) cloudyTag = '  |  CLOUDY PIE';
      }
      const activeTag = pt.isActive ? '  |  ACTIVE' : '  |  Click to jump';
      this.showTooltip(
        this.phaseCanvas,
        hit.sx,
        hit.sy,
        `${rayLabel} (${pt.id})  |  b = ${bStr}  |  log N(${this.selectedIonX}) = ${logNX.toFixed(2)}  |  log N(${this.selectedIon}) = ${logNY.toFixed(2)}  |  log(Y/X) = ${sign}${logRatio.toFixed(2)}${cloudyTag}${activeTag}`,
      );
      if (changed) this.draw();
      return;
    }

    if (this.hoveredIonIonIdx !== null) {
      this.hoveredIonIonIdx = null;
      this.phaseCanvas.style.cursor = 'default';
      this.hideTooltip();
      this.draw();
    }
  }

  private handleIonIonClick(e: MouseEvent): void {
    const rect = this.phaseCanvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;

    const idx = this.findNearestIonIon(x, y, 22);
    if (idx === null || !this.ionIonCache) return;

    const hit = this.ionIonCache.screenPts[idx];
    const { pt, logNX, logNY, logRatio } = hit.item;
    this.optimisticSid = pt.id;
    for (const p of this.radialPoints) {
      p.isActive = p.id === pt.id;
    }
    for (const item of this.ionIonPoints) {
      item.pt.isActive = item.pt.id === pt.id;
    }
    if (this.tooltipEl.classList.contains('visible')) {
      const bStr = formatPhysicalLength(pt.bPhys, this.ionIonCache.unit, false);
      const rayLabel = pt.index >= 0 ? `Ray #${pt.index + 1}` : 'Custom Ray';
      const sign = logRatio >= 0 ? '+' : '';
      this.showTooltip(
        this.phaseCanvas,
        hit.sx,
        hit.sy,
        `${rayLabel} (${pt.id})  |  b = ${bStr}  |  log N(${this.selectedIonX}) = ${logNX.toFixed(2)}  |  log N(${this.selectedIon}) = ${logNY.toFixed(2)}  |  log(Y/X) = ${sign}${logRatio.toFixed(2)}  |  ACTIVE`,
      );
    }
    this.draw();
    this.callbacks.onSelectSightline(pt);
  }

  private getActiveObsPoints(kind: 'radial' | 'fc' | 'azimuthal'): ObsPoint[] {
    const survey = this.activeObsSurvey;
    if (!survey) return [];
    const ionKey = normalizeCloudyIonKey(this.selectedIon).toLowerCase();
    const wantSub = this.activeObsSubSample ? this.activeObsSubSample.toLowerCase() : null;

    return survey.points.filter((pt) => {
      const ptIon = pt.ion ? pt.ion.toLowerCase() : null;
      const ionOk = !ptIon || ptIon === ionKey || (survey.is_custom && survey.ions.length <= 1);
      if (!ionOk) return false;

      const sub = (pt.sub_sample ?? '').toLowerCase();
      if (kind === 'fc') {
        return survey.domain === 'cgm_covering' || sub === 'fc';
      }
      if (kind === 'azimuthal') {
        return sub === 'azimuthal' || (survey.is_custom && survey.x_unit.toLowerCase() === 'deg');
      }
      if (sub === 'fc' || sub === 'azimuthal') return false;
      if (wantSub && sub !== wantSub) return false;
      return true;
    });
  }

  private mapObsXToPhysB(
    x: number,
    xAlt: number | null,
    survey: ObsSurvey,
    obj: CosmicObject,
    unit: CosmicObject['unit'],
  ): number {
    const toKpc = unitToKpcFactor(unit);
    const r200Kpc =
      this.activeCatalog?.galaxy?.R200c_kpc ??
      (obj.r200c && obj.r200c > 0 ? obj.r200c : null);
    const xUnitLow = survey.x_unit.toLowerCase();
    if (xUnitLow.includes('r_vir') || xUnitLow.includes('r200') || xUnitLow.includes('rvir')) {
      if (r200Kpc && toKpc > 0) {
        return (x * r200Kpc) / toKpc;
      }
      if (xAlt !== null && Number.isFinite(xAlt) && toKpc > 0) {
        return xAlt / toKpc;
      }
      const bounds = getPhysicalRayBounds(obj);
      return x * bounds.maxImpact;
    }
    if (xUnitLow === 'kpc' && toKpc > 0) {
      return x / toKpc;
    }
    return x;
  }

  private refreshObsCrossmatch(): void {
    const survey = this.activeObsSurvey;
    const u = this.lastUpdate;
    if (
      !survey ||
      !u ||
      (this.analysisMode !== 'radial-phase' &&
        this.analysisMode !== 'fc-ion' &&
        this.analysisMode !== 'azimuthal')
    ) {
      renderScorecardIntoElement(this.obsScorecardEl, null);
      return;
    }

    const obj = u.state.activeObject;
    const bounds = getPhysicalRayBounds(obj);
    const toKpc = unitToKpcFactor(bounds.unit);
    const r200Kpc =
      this.activeCatalog?.galaxy?.R200c_kpc ??
      (obj.r200c && obj.r200c > 0 ? obj.r200c : bounds.maxImpact * toKpc);
    const xUnitLow = survey.x_unit.toLowerCase();
    const xIsRvir =
      xUnitLow.includes('r_vir') || xUnitLow.includes('r200') || xUnitLow.includes('rvir');

    let simX: number[] = [];
    let simY: number[] = [];
    let subSample: string | null = this.activeObsSubSample;
    let unitSuffix = 'dex';

    if (this.analysisMode === 'radial-phase') {
      const pts = this.radialPoints;
      for (const p of pts) {
        const bKpc = p.bPhys * toKpc;
        simX.push(xIsRvir && r200Kpc > 0 ? bKpc / r200Kpc : bKpc);
        simY.push(p.logN);
      }
    } else if (this.analysisMode === 'fc-ion') {
      const { bins } = this.computeCoveringFractionBins(this.radialPoints, this.fcThreshold);
      for (const b of bins) {
        const bKpc = b.bMid * toKpc;
        simX.push(xIsRvir && r200Kpc > 0 ? bKpc / r200Kpc : bKpc);
        simY.push(b.fc);
      }
      if (survey.domain !== 'cgm_covering') subSample = 'fc';
      unitSuffix = '';
    } else if (this.analysisMode === 'azimuthal') {
      const azRes = this.getOrComputeAzimuthalProfile();
      for (const b of azRes.bins) {
        if (b.n_rays > 0 && b.median_log_n !== null) {
          simX.push(0.5 * (b.phi_lo + b.phi_hi));
          simY.push(b.median_log_n);
        }
      }
      subSample = 'azimuthal';
    }

    const modeKind =
      this.analysisMode === 'fc-ion'
        ? 'fc'
        : this.analysisMode === 'azimuthal'
          ? 'azimuthal'
          : 'radial';
    const matchingObs = this.getActiveObsPoints(modeKind);
    if (simX.length < 2 || matchingObs.length === 0) {
      this.activeObsCrossmatch = null;
      this.obsCrossmatchKey = null;
      renderScorecardIntoElement(this.obsScorecardEl, null);
      return;
    }

    const ionArg =
      survey.is_custom && survey.ions.length === 0 ? null : normalizeCloudyIonKey(this.selectedIon);
    const reqKey = `${survey.id}|${this.analysisMode}|${ionArg ?? ''}|${subSample ?? ''}|${obj.id}|${this.fcThreshold.toFixed(1)}|${simX.length}`;
    if (this.obsCrossmatchKey === reqKey && this.activeObsCrossmatch) {
      renderScorecardIntoElement(this.obsScorecardEl, this.activeObsCrossmatch, unitSuffix);
      return;
    }
    this.obsCrossmatchKey = reqKey;
    this.obsCrossmatchAbort?.abort();
    const ctrl = new AbortController();
    this.obsCrossmatchAbort = ctrl;

    void runObsCrossmatch(
      {
        survey_id: survey.id,
        ion: ionArg,
        sub_sample: subSample,
        use_log_y: false,
        sim_x: simX,
        sim_y: simY,
      },
      ctrl.signal,
    )
      .then((res) => {
        if (ctrl.signal.aborted || this.obsCrossmatchKey !== reqKey) return;
        this.activeObsCrossmatch = res;
        renderScorecardIntoElement(this.obsScorecardEl, res, unitSuffix);
      })
      .catch(() => {
        if (ctrl.signal.aborted) return;
        renderScorecardIntoElement(this.obsScorecardEl, null);
      });
  }

  private findNearestObsHit(
    hits: ObsScreenHit[],
    mx: number,
    my: number,
    maxDistPx: number,
  ): ObsScreenHit | null {
    let best: ObsScreenHit | null = null;
    let bestD2 = maxDistPx * maxDistPx;
    for (const h of hits) {
      const dx = h.sx - mx;
      const dy = h.sy - my;
      const d2 = dx * dx + dy * dy;
      if (d2 < bestD2) {
        bestD2 = d2;
        best = h;
      }
    }
    return best;
  }

  private handleRadialPointerMove(e: PointerEvent): void {
    const rect = this.radialCanvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;

    // Check observational benchmark points first so hover citation tooltips work cleanly
    const obsHit = this.findNearestObsHit(this.obsRadialHits, x, y, 12);
    if (obsHit && this.radialCache) {
      const changed = this.hoveredObsPoint !== obsHit.pt || this.hoveredRadialIdx !== null;
      this.hoveredObsPoint = obsHit.pt;
      this.hoveredRadialIdx = null;
      this.radialCanvas.style.cursor = 'help';
      this.showTooltip(
        this.radialCanvas,
        obsHit.sx,
        obsHit.sy,
        formatObsPointTooltip(obsHit),
        this.radialCache.rect,
      );
      if (changed) this.draw();
      return;
    }

    const rIdx = this.findNearestRadial(x, y, 16);
    if (rIdx !== null && this.radialCache) {
      const hit = this.radialCache.screenPts[rIdx];
      const pt = hit.pt;
      const hadOtherHover = this.hoveredPhaseIdx !== null;
      const changed =
        this.hoveredRadialIdx !== rIdx ||
        hadOtherHover ||
        this.hoveredObsPoint !== null;
      this.hoveredObsPoint = null;
      this.hoveredRadialIdx = rIdx;
      this.hoveredPhaseIdx = null;
      this.clearPhaseVelocityHighlight();
      this.radialCanvas.style.cursor = 'pointer';

      const bStr = formatPhysicalLength(pt.bPhys, this.radialCache.unit, false);
      const rayLabel = pt.index >= 0 ? `Ray #${pt.index + 1}` : 'Custom Ray';
      const activeTag = pt.isActive ? '  |  ACTIVE' : '  |  Click to jump';
      this.showTooltip(
        this.radialCanvas,
        hit.sx,
        hit.sy,
        `${rayLabel} (${pt.id})  |  b = ${bStr}  |  log₁₀ N(${this.selectedIon}) = ${pt.logN.toFixed(2)}${activeTag}`,
      );
      if (changed) this.draw(hadOtherHover ? 'both' : 'radial');
      return;
    }

    if (this.hoveredRadialIdx !== null || this.hoveredObsPoint !== null) {
      this.hoveredRadialIdx = null;
      this.hoveredObsPoint = null;
      this.radialCanvas.style.cursor = 'default';
      this.hideTooltip();
      this.draw('radial');
    }
  }

  private handlePhasePointerMove(e: PointerEvent): void {
    const rect = this.phaseCanvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;

    const pIdx = this.findNearestPhase(x, y, 12);
    if (pIdx !== null && this.phaseCache) {
      const hit = this.phaseCache.screenPts[pIdx];
      const parcel = hit.parcel;
      const hadOtherHover = this.hoveredRadialIdx !== null;
      const changed = this.hoveredPhaseIdx !== pIdx || hadOtherHover;
      this.hoveredRadialIdx = null;
      this.hoveredPhaseIdx = pIdx;
      this.phaseCanvas.style.cursor = 'crosshair';
      this.emitPhaseVelocityHighlight(parcel);

      const logP = parcel.logNh + parcel.logT;
      const tag = parcel.ionTag ? `${parcel.ionTag}  |  ` : '';
      const modeDetail =
        this.phaseColorMode === 'phase'
          ? phaseName(parcel.logT)
          : `log Z/Z☉ = ${parcel.logZ >= 0 ? '+' : ''}${parcel.logZ.toFixed(2)}`;
      let cloudyDetail = '';
      if (this.activeCloudySlice) {
        const fVal = sampleCloudyFion(this.activeCloudySlice, parcel.logNh, parcel.logT);
        if (fVal !== null) {
          cloudyDetail = `  |  f(${this.activeCloudySlice.ion}) = ${fVal.toFixed(2)}`;
        }
      }
      const vSign = parcel.vLosKms >= 0 ? '+' : '';
      const line1 = `${tag}log nH = ${parcel.logNh.toFixed(2)}  |  log T = ${parcel.logT.toFixed(2)}${cloudyDetail}`;
      const line2 = `${modeDetail}  |  log P/k = ${logP.toFixed(1)}  |  v_LOS = ${vSign}${Math.round(parcel.vLosKms)} km/s`;
      this.showTooltip(
        this.phaseCanvas,
        hit.sx,
        hit.sy,
        `${line1}\n${line2}`,
        this.phaseCache.rect,
      );
      if (changed) this.draw(hadOtherHover ? 'both' : 'phase');
      return;
    }

    if (this.hoveredPhaseIdx !== null) {
      this.hoveredPhaseIdx = null;
      this.phaseCanvas.style.cursor = 'default';
      this.clearPhaseVelocityHighlight();
      this.hideTooltip();
      this.draw('phase');
    }
  }

  private handleRadialClick(e: MouseEvent): void {
    const rect = this.radialCanvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;

    const rIdx = this.findNearestRadial(x, y, 22);
    if (rIdx === null || !this.radialCache) return;

    const hit = this.radialCache.screenPts[rIdx];
    const pt = hit.pt;
    this.optimisticSid = pt.id;
    for (const p of this.radialPoints) {
      p.isActive = p.id === pt.id;
    }
    for (const item of this.ionIonPoints) {
      item.pt.isActive = item.pt.id === pt.id;
    }
    if (this.tooltipEl.classList.contains('visible')) {
      const bStr = formatPhysicalLength(pt.bPhys, this.radialCache.unit, false);
      const rayLabel = pt.index >= 0 ? `Ray #${pt.index + 1}` : 'Custom Ray';
      this.showTooltip(
        this.radialCanvas,
        hit.sx,
        hit.sy,
        `${rayLabel} (${pt.id})  |  b = ${bStr}  |  log₁₀ N(${this.selectedIon}) = ${pt.logN.toFixed(2)}  |  ACTIVE`,
      );
    }
    this.draw();
    this.callbacks.onSelectSightline(pt);
  }

  private showTooltip(
    canvasEl: HTMLCanvasElement,
    sx: number,
    sy: number,
    text: string,
    clampRect?: PlotRect,
  ): void {
    const isRadial = canvasEl === this.radialCanvas;
    let offset = isRadial ? this.radialOffsetInGrid : this.phaseOffsetInGrid;
    if (!offset || this.gridCssW <= 0 || this.gridCssH <= 0) {
      const gridRect = this.gridEl.getBoundingClientRect();
      const canvasRect = canvasEl.getBoundingClientRect();
      offset = { x: canvasRect.left - gridRect.left, y: canvasRect.top - gridRect.top };
      if (isRadial) this.radialOffsetInGrid = offset;
      else this.phaseOffsetInGrid = offset;
      if (gridRect.width > 0 && gridRect.height > 0) {
        this.gridCssW = gridRect.width;
        this.gridCssH = gridRect.height;
      }
    }
    const offsetX = offset.x;
    const offsetY = offset.y;
    const gx = offsetX + sx;
    const gy = offsetY + sy;

    const maxWVal = clampRect ? `${Math.min(320, Math.max(140, Math.floor(clampRect.w - 16)))}px` : '';
    const contentChanged =
      text !== this.lastTooltipText ||
      maxWVal !== this.lastTooltipMaxW ||
      !this.tooltipEl.classList.contains('visible');

    if (contentChanged) {
      if (maxWVal !== this.lastTooltipMaxW) {
        this.tooltipEl.style.maxWidth = maxWVal;
        this.lastTooltipMaxW = maxWVal;
      }
      if (text !== this.lastTooltipText) {
        this.tooltipEl.textContent = text;
        this.lastTooltipText = text;
      }
      this.tooltipEl.classList.add('visible');
      this.tooltipEl.setAttribute('aria-hidden', 'false');
      this.cachedTipW = this.tooltipEl.offsetWidth || 240;
      this.cachedTipH = this.tooltipEl.offsetHeight || 28;
    }

    const wrapW = this.gridCssW > 0 ? this.gridCssW : this.gridEl.clientWidth;
    const wrapH = this.gridCssH > 0 ? this.gridCssH : this.gridEl.clientHeight;
    const tipW = this.cachedTipW;
    const tipH = this.cachedTipH;

    let tipX: number;
    let tipY: number;
    if (clampRect) {
      const plotLeft = offsetX + clampRect.x;
      const plotRight = plotLeft + clampRect.w;
      const plotTop = offsetY + clampRect.y;
      const plotBottom = plotTop + clampRect.h;
      const preferredX = gx + 12 + tipW <= plotRight - 8 ? gx + 12 : gx - tipW - 12;
      const minX = plotLeft + 8;
      const maxX = Math.max(minX, plotRight - tipW - 8);
      tipX = Math.max(minX, Math.min(maxX, preferredX));

      const preferredY = gy - tipH - 10 >= plotTop + 4 ? gy - tipH - 10 : gy + 12;
      const minY = Math.max(6, plotTop + 4);
      const maxY = Math.max(minY, Math.min(wrapH - tipH - 8, plotBottom - tipH - 4));
      tipY = Math.max(minY, Math.min(maxY, preferredY));
    } else {
      tipX = Math.max(8, Math.min(wrapW - tipW - 8, gx + 12));
      tipY = gy - tipH - 10 >= 6 ? gy - tipH - 10 : Math.min(wrapH - tipH - 8, gy + 14);
    }

    this.tooltipEl.style.left = `${Math.round(tipX)}px`;
    this.tooltipEl.style.top = `${Math.round(tipY)}px`;
  }

  private hideTooltip(): void {
    this.lastTooltipText = '';
    this.tooltipEl.classList.remove('visible');
    this.tooltipEl.setAttribute('aria-hidden', 'true');
  }

  /**
   * Renders the active analysis mode onto a 2x HiDPI offscreen canvas using an optional
   * explicit publication theme ('light' | 'dark') without mutating live UI state or
   * applying destructive color-inversion filters.
   */
  renderExportCanvas(themeOverride?: 'light' | 'dark'): HTMLCanvasElement | null {
    const u = this.lastUpdate;
    if (!u) return null;

    const baseW = Math.max(760, this.gridEl.clientWidth || 760);
    const baseH = Math.max(700, this.gridEl.clientHeight || 700);
    const scale = 2;

    const off = document.createElement('canvas');
    off.width = Math.round(baseW * scale);
    off.height = Math.round(baseH * scale);
    const offCtx = off.getContext('2d');
    if (!offCtx) return null;

    offCtx.setTransform(scale, 0, 0, scale, 0, 0);
    if (this.analysisMode === 'map') {
      this.mapPanel.renderExportToCanvas(offCtx, baseW, baseH, themeOverride);
    } else if (this.analysisMode === 'profiles') {
      this.profilesPanel.renderExportToCanvas(offCtx, baseW, baseH, themeOverride);
    } else {
      this.renderToContext(offCtx, baseW, baseH, true, themeOverride);
    }
    return off;
  }

  exportPng2x(): void {
    const u = this.lastUpdate;
    if (!u) return;
    const off = this.renderExportCanvas();
    if (!off) return;

    const safeObj = u.state.activeObject.id.replace(/[^a-zA-Z0-9_-]/g, '_');
    const filename =
      this.analysisMode === 'map'
        ? `halosight_map_${safeObj}_2x.png`
        : this.analysisMode === 'profiles'
        ? `halosight_radial_profiles_${safeObj}_2x.png`
        : this.analysisMode === 'azimuthal'
          ? `halosight_azimuthal_${safeObj}_${this.selectedIon}_2x.png`
          : this.analysisMode === 'los'
            ? `halosight_los_profile_${safeObj}_2x.png`
            : this.analysisMode === 'fc-ion'
              ? `halosight_fc_ion_${safeObj}_${this.selectedIon}_vs_${this.selectedIonX}_2x.png`
              : `halosight_analysis_${safeObj}_${this.selectedIon}_2x.png`;

    off.toBlob((blob) => {
      if (!blob) return;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    }, 'image/png');
  }

  destroy(): void {
    this.radialMoveScheduler?.cancel();
    this.phaseMoveScheduler?.cancel();
    this.fcSliderScheduler?.cancel();
    this.pendingRadialMoveEv = null;
    this.pendingPhaseMoveEv = null;
    this.clearLosVelocityHighlight();
    this.clearPhaseVelocityHighlight();
    this.unsubComparison();
    this.unsubCompareMode();
    this.unsubSelection?.();
    this.unsubSelection = null;
    window.removeEventListener('keydown', this.onBrushKeyDownBound);
    this.phaseBrushOverlay?.dispose();
    this.radialBrushOverlay?.dispose();
    this.subsetTray?.dispose();
    this.catalogAbort?.abort();
    this.samplesAbort?.abort();
    this.cloudyAbort?.abort();
    this.cloudyRatioAbort?.abort();
    this.mapFcAbort?.abort();
    if (this.mapFcTimer) clearTimeout(this.mapFcTimer);
    this.azimuthalAbort?.abort();
    this.mapPanel.destroy();
    this.profilesPanel.destroy();
    this.resizeObserver.disconnect();
  }
}
