import type {
  AzimuthalBin,
  AzimuthalProfileResult,
  HostedSightlineMeta,
} from '../../api/client';
import type {
  AnalysisIonKey,
  CloudyModelId,
  CosmicObject,
  IonSpectrum,
  PhaseColorMode,
  PhaseParcelPoint,
  RadialSightlinePoint,
  StudioState,
} from '../../types';

import type { CastRayEnds } from './analysisLosFormat';

export type { CloudyModelId };

export function normalizeCloudyModelId(raw: string | null | undefined): CloudyModelId {
  const v = String(raw ?? '').trim().toLowerCase();
  if (v === 'c23-fg20' || v === 'c23' || v === 'c23.01' || v === 'fg20' || v.includes('c23')) {
    return 'c23-fg20';
  }
  return 'c17-fg11';
}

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

export const ION_OPTION_MAP = new Map<AnalysisIonKey, AnalysisIonOption>(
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

export function normalizeAnalysisIonKey(ionName: string): AnalysisIonKey | null {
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

export type AnalysisSubMode = 'radial-phase' | 'fc-ion' | 'los' | 'azimuthal' | 'profiles' | 'map';
export type AnalysisPhaseColorMode = PhaseColorMode | 'fion';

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
export const DEFAULT_FC_THRESH: Record<AnalysisIonKey, number> = {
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

export const FC_THRESH_BASE_RANGE: Record<AnalysisIonKey, [number, number]> = {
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
  /** The ray `losProfile` was cast on. */
  losRay?: CastRayEnds | null;
}

export interface AnalysisViewCallbacks {
  onSelectSightline: (point: RadialSightlinePoint) => void;
  onHighlightVelocity?: (detail: LosVelocityHighlightDetail) => void;
  onCloudyModelChange?: (model: CloudyModelId) => void;
}

export interface AnalysisPalette {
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

export interface PlotRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface RadialPlotCache {
  rect: PlotRect;
  bMin: number;
  bMax: number;
  yMin: number;
  yMax: number;
  unit: CosmicObject['unit'];
  screenPts: Array<{ pt: RadialSightlinePoint; sx: number; sy: number }>;
}

export interface PhasePlotCache {
  rect: PlotRect;
  xMin: number;
  xMax: number;
  yMin: number;
  yMax: number;
  screenPts: Array<{ parcel: PhaseParcelPoint; sx: number; sy: number }>;
}

export interface CoveringFractionBin {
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

export interface CoveringFractionPlotCache {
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

export interface IonIonPoint {
  pt: RadialSightlinePoint;
  logNX: number;
  logNY: number;
  logRatio: number;
}

export interface IonIonPlotCache {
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

export interface AzimuthalPolarPlotCache {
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

export interface AzimuthalProfilePlotCache {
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

export interface LosStatePlotCache {
  rect: PlotRect;
  sMin: number;
  sMax: number;
  nhMin: number;
  nhMax: number;
  tMin: number;
  tMax: number;
  screenPts: Array<{ sample: LosProfileSample; sx: number; syNh: number; syT: number }>;
}

export interface LosKinPlotCache {
  rect: PlotRect;
  sMin: number;
  sMax: number;
  vMin: number;
  vMax: number;
  screenPts: Array<{ sample: LosProfileSample; sx: number; syV: number }>;
}

export interface RawRayCellSample {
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

// Re-exported from ../../types so StudioState, FitsWorkspace, Viewport3D, and AnalysisView share one type.

export interface CloudyModelSpec {
  id: CloudyModelId;
  selectLabel: string;
  badgeLong: string;
  badgeShort: string;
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

export type CloudyContourPolyline = Array<[number, number]>;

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

export interface CloudyIonRatioBand {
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

export const CANONICAL_CLOUDY_IONS: ReadonlyMap<string, string> = new Map(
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
