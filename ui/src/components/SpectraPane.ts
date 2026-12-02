import { consumeEscapeEvent, hasOpenModalOverlay } from '../lib/modalOverlayGuard';
import {
  API_BASE,
  castLocalSimulationSurvey,
  castSightlineRay,
  computeVelocityXcorr,
  fetchHostedCatalog,
  foldAzimuthDeg,
  formatPhysicalLength,
  getPhysicalRayBounds,
  resolveHostedBaseUrl,
  SCALE_PHYSICS,
  toServerAssetUrl,
  unitToKpcFactor,
  type CastLocalSurveyResponse,
  type HostedCatalog,
  type HostedComponentDetail,
  type HostedSightlineEntry,
  type HostedSightlineMeta,
  type VelocityXcorrResult,
} from '../api/client';
import { decimateMinMaxEnvelope } from '../lib/spectralDecimation';
import { escapeLatex } from '../lib/exportUtils';
import {
  createRafScheduler,
  ensureStaticLayer,
  type OffscreenStaticLayer,
  type RafScheduler,
} from '../utils/canvasPerf';
import { safeExp, safeFixed, safePrecision } from '../utils/safeFormat';
import {
  SPECTRA_INTUITION_CARD_IDS,
  getScienceExplainer,
  getScienceExplainerForIon,
  readExplainerCollapsed,
  readShowExplanationsOverride,
  shouldDisplayPhysicalIntuition,
  subscribeShowExplanations,
  toggleShowExplanationsPreference,
  writeExplainerCollapsed,
} from '../lib/scienceExplainer';
import {
  clearPinnedRef,
  cloneIonSpectra,
  formatShortCompareLabel,
  getBlinkSide,
  getCompareMode,
  getPinnedRef,
  setCompareMode,
  setPinnedRef,
  subscribeCompareMode,
  subscribePinnedRef,
  toggleBlinkSide,
  type BlinkFrameSide,
  type ComparisonViewMode,
  type PinnedComparisonRef,
} from '../state/comparison';
import { bindRovingTablist, syncRovingTablistState } from '../lib/rovingTablist';
import { syncSwipePillIndicator } from '../lib/swipePill';
import {
  computeKinematics,
  copyTextToClipboard,
  formatLatexTable,
  getIonAtomicLine,
  snrPerPixel,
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
import { selectionStore, type EvaluateContext } from '../state/selection';
import { velocityBrushStore } from '../state/velocityBrushStore';
import {
  buildLosParcelsFromProfile,
  extractActiveVelocityRange,
  formatSubsetBadgeLabel,
  normalizeVelocityWindow,
  pixelXToVelocity,
  resolveSubsetOverlaySeries,
  resolveSubsetStrokeColor,
  type SubsetFluxOverlaySeries,
} from '../lib/velocityBrush';
import type {
  CosmicObject,
  IonSpectrum,
  LosProfileSample,
  MultiMessengerIntegrals,
  RadialSightlinePoint,
  ScaleId,
  SightlineAnomalyFlag,
  SightlineProvenanceCapsule,
  SpectralBand,
  SpectraViewMode,
  StudioState,
} from '../types';
import { uisfx } from '../utils/uisfx';
import { bandResolvingPower, reconvolveServerSpectrum, serverIonIndex } from '../lib/lsf';
import {
  computeAngularDiameterDistanceMpc,
  computeKpcPerArcsec,
  computeVirialRadiusScale,
  getCosmologyPresetSpec,
  settingsStore,
} from '../state/settingsStore';
import { modelChangeRecasts } from '../lib/castModel';
import { drawMathText, escapeHtml, formatMathHtml, measureMathText } from '../utils/mathFormat';
import {
  inVelocityWindow,
  signedVelocityLabel,
  spacedIonName,
  spectrumIonKey,
  strongestInOrder,
  type SpiceAbsorber,
} from '../lib/spiceAbsorbers';
import type { AnalysisView, CloudyModelId } from './AnalysisView';
import { iconSvg } from './IconSprite';
import { renderControlGlassIcon } from '../icons/renderGlassIcons';
import type { IonVoigtRefitPayload, IonZoomModal } from './IonZoomModal';
import {
  spectrumTableToIonSpectrum,
  type ParsedSpectrumTable,
} from '../lib/fileDropRouter';
import type {
  TngSightlineEntry,
  TngSpectrumPayload,
} from '../lib/tngSpectraClient';

const C_KMS = 299792.458;

export interface ObsArchiveSpectrumPayload {
  target_id: string;
  name: string;
  survey: string;
  archive: string;
  instrument: string;
  resolution_r: number;
  ra_deg?: number | null;
  dec_deg?: number | null;
  z_qso?: number | null;
  z_abs: number;
  featured_line: string;
  rest_wavelength_a: number;
  source_mode: string;
  cache_hit: boolean;
  cache_key: string;
  format_detected: string;
  notice?: string | null;
  citation: string;
  bibcode: string;
  elapsed_ms: number;
  spectrum: {
    ion_id: string;
    label: string;
    band: string;
    wavelength_a: number;
    wavelength_grid_a: number[];
    velocity_kms: number[];
    flux: number[];
    flux_err: number[];
    continuum: number[];
    ew_milli_a: number;
    snr_median: number;
    n_pixels: number;
  };
}
const UI_FONT = "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Segoe UI', 'Helvetica Neue', system-ui, sans-serif";
const UI_SANS = UI_FONT;
const UI_MONO = "ui-monospace, 'SF Mono', Menlo, Consolas, monospace";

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

export interface EmissionScaleConditions {
  scale: ScaleId;
  logNh: number;
  logT: number;
  logZ: number;
  pathKpc: number;
  redshift?: number;
}

const EMISSION_SCALE_CONDITIONS: Record<ScaleId, EmissionScaleConditions> = {
  ISM: { scale: 'ISM', logNh: -0.5, logT: 4.0, logZ: -0.5, pathKpc: 2 },
  CGM: { scale: 'CGM', logNh: -2.5, logT: 5.2, logZ: -0.5, pathKpc: 20 },
  ICM: { scale: 'ICM', logNh: -3.2, logT: 7.0, logZ: -0.5, pathKpc: 200 },
  IGM: { scale: 'IGM', logNh: -4.5, logT: 5.0, logZ: -0.5, pathKpc: 500 },
};

interface EmissionStripLineSpec {
  id: string;
  short: string;
  facility: string;
  limitLogSb: number;
}

const EMISSION_STRIP_LINES: ReadonlyArray<EmissionStripLineSpec> = [
  { id: 'Ha_6563', short: 'Hα', facility: 'MUSE', limitLogSb: -19.5 },
  { id: 'Lya_1216', short: 'Lyα', facility: 'KCWI', limitLogSb: -19.0 },
  { id: 'OIII_5007', short: '[O III]', facility: 'MUSE', limitLogSb: -19.5 },
  { id: 'OVI_1032', short: 'O VI', facility: 'Aspera', limitLogSb: -19.0 },
  { id: 'OVII_21.6', short: 'O VII', facility: 'X-IFU', limitLogSb: -21.5 },
];

interface CloudyEmissionLineResult {
  id: string;
  short: string;
  label: string;
  band: string;
  logEmissivity: number;
  logSb: number;
  referenceFacility?: string;
  facilityLimitLogSb?: number;
  detectable?: boolean;
}

export interface CloudyEmissivitiesResult {
  logNh: number;
  logT: number;
  logZ: number;
  pathKpc: number;
  redshift: number;
  linesById: Map<string, CloudyEmissionLineResult>;
  linesByShort: Map<string, CloudyEmissionLineResult>;
}

export function normalizeEmissionRedshift(z?: number): number {
  if (typeof z !== 'number' || !Number.isFinite(z) || z <= 0) return 0;
  return Math.round(z * 10000) / 10000;
}

export function resolveEmissionRedshift(objectRedshift?: number, obsRedshift?: number): number {
  const zObs = normalizeEmissionRedshift(obsRedshift);
  if (zObs > 0) return zObs;
  return normalizeEmissionRedshift(objectRedshift);
}

/** Exact cosmological (1 + z)^-4 Tolman surface-brightness dimming in dex (Tolman 1930, PNAS 16, 511). */
export function tolmanDimmingDex(z: number): number {
  return 4 * Math.log10(1 + normalizeEmissionRedshift(z));
}

const cloudyEmissivitiesCache = new Map<string, CloudyEmissivitiesResult>();
const cloudyEmissivitiesInFlight = new Map<string, Promise<CloudyEmissivitiesResult | null>>();

export function parseCloudyEmissivitiesPayload(
  raw: unknown,
  cond: EmissionScaleConditions,
): CloudyEmissivitiesResult | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const arr = Array.isArray(obj.lines)
    ? obj.lines
    : Array.isArray(obj.emissivities)
      ? obj.emissivities
      : null;
  if (!arr || arr.length === 0) return null;

  const linesById = new Map<string, CloudyEmissionLineResult>();
  const linesByShort = new Map<string, CloudyEmissionLineResult>();
  for (const item of arr) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const id = typeof rec.id === 'string' ? rec.id.trim() : '';
    const short = typeof rec.short === 'string' && rec.short.trim() ? rec.short.trim() : id;
    const label = typeof rec.label === 'string' && rec.label.trim() ? rec.label.trim() : short;
    const band = typeof rec.band === 'string' ? rec.band.trim() : '';
    const logEmissivity = Number(rec.log_emissivity);
    const logSb = Number(rec.log_sb);
    if (!id || !Number.isFinite(logEmissivity) || !Number.isFinite(logSb)) continue;
    const referenceFacility =
      typeof rec.reference_facility === 'string' && rec.reference_facility.trim()
        ? rec.reference_facility.trim()
        : undefined;
    const facilityLimitNum = Number(rec.facility_limit_log_sb);
    const facilityLimitLogSb = Number.isFinite(facilityLimitNum) ? facilityLimitNum : undefined;
    const detectable = typeof rec.detectable === 'boolean' ? rec.detectable : undefined;
    const parsed: CloudyEmissionLineResult = {
      id,
      short,
      label,
      band,
      logEmissivity,
      logSb,
      referenceFacility,
      facilityLimitLogSb,
      detectable,
    };
    linesById.set(id.toLowerCase(), parsed);
    linesByShort.set(short.toLowerCase(), parsed);
  }
  if (linesById.size === 0) return null;

  const parsedLogZ = Number(obj.log_z_sun ?? obj.log_z);
  const parsedRedshift = Number(obj.redshift ?? obj.z);
  return {
    logNh: Number.isFinite(Number(obj.log_nh)) ? Number(obj.log_nh) : cond.logNh,
    logT: Number.isFinite(Number(obj.log_t)) ? Number(obj.log_t) : cond.logT,
    logZ: Number.isFinite(parsedLogZ) ? parsedLogZ : cond.logZ,
    pathKpc: Number.isFinite(Number(obj.path_kpc)) ? Number(obj.path_kpc) : cond.pathKpc,
    redshift:
      Number.isFinite(parsedRedshift) && parsedRedshift >= 0
        ? parsedRedshift
        : normalizeEmissionRedshift(cond.redshift),
    linesById,
    linesByShort,
  };
}

export function getEmissionConditionsCacheKey(cond: EmissionScaleConditions): string {
  const z = normalizeEmissionRedshift(cond.redshift);
  return `${cond.logNh}|${cond.logT}|${cond.logZ}|${cond.pathKpc}|${z}`;
}

export function buildCloudyEmissivitiesUrl(cond: EmissionScaleConditions): string {
  const z = normalizeEmissionRedshift(cond.redshift);
  const qs = new URLSearchParams({
    log_nh: String(cond.logNh),
    log_t: String(cond.logT),
    log_z: String(cond.logZ),
    path_kpc: String(cond.pathKpc),
    z: String(z),
  });
  return `${API_BASE}/api/cloudy/emissivities?${qs.toString()}`;
}

async function fetchCloudyEmissivitiesCached(
  cond: EmissionScaleConditions,
): Promise<CloudyEmissivitiesResult | null> {
  const key = getEmissionConditionsCacheKey(cond);
  const cached = cloudyEmissivitiesCache.get(key);
  if (cached) return cached;

  const inflight = cloudyEmissivitiesInFlight.get(key);
  if (inflight) return inflight;

  const url = buildCloudyEmissivitiesUrl(cond);
  const task = (async (): Promise<CloudyEmissivitiesResult | null> => {
    try {
      const res = await fetch(url);
      if (!res.ok) return null;
      const json: unknown = await res.json();
      const parsed = parseCloudyEmissivitiesPayload(json, cond);
      if (parsed) {
        cloudyEmissivitiesCache.set(key, parsed);
      }
      return parsed;
    } catch {
      return null;
    } finally {
      cloudyEmissivitiesInFlight.delete(key);
    }
  })();

  cloudyEmissivitiesInFlight.set(key, task);
  return task;
}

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

type SightlineFinderIon =
  | 'HI'
  | 'MgII'
  | 'SiII'
  | 'CII'
  | 'SiIII'
  | 'CIII'
  | 'SiIV'
  | 'CIV'
  | 'NV'
  | 'OVI'
  | 'NeVIII'
  | 'OVII';

type SightlineFinderPreset =
  | 'all'
  | 'strong-ovi'
  | 'lls-dla'
  | 'multiphase'
  | 'outflow'
  | 'disk'
  | 'custom';

type SightlineFinderSort = 'logN-desc' | 'b-asc' | 'phi-desc' | 'ray-id';

interface SightlineFinderRow {
  id: string;
  catalogIndex: number;
  bKpc: number;
  azDeg: number;
  phiDeg: number;
  incDeg: number;
  orientation: string;
  logN: number | null;
  entry: HostedSightlineEntry;
}

const SIGHTLINE_FINDER_IONS: ReadonlyArray<{ id: SightlineFinderIon; label: string }> = [
  { id: 'HI', label: 'H I' },
  { id: 'MgII', label: 'Mg II' },
  { id: 'SiII', label: 'Si II' },
  { id: 'CII', label: 'C II' },
  { id: 'SiIII', label: 'Si III' },
  { id: 'CIII', label: 'C III' },
  { id: 'SiIV', label: 'Si IV' },
  { id: 'CIV', label: 'C IV' },
  { id: 'NV', label: 'N V' },
  { id: 'OVI', label: 'O VI' },
  { id: 'NeVIII', label: 'Ne VIII' },
  { id: 'OVII', label: 'O VII' },
];

const SIGHTLINE_FINDER_ION_LABEL = new Map<SightlineFinderIon, string>(
  SIGHTLINE_FINDER_IONS.map((item) => [item.id, item.label]),
);

function wrapDeg360(deg: number): number {
  if (!Number.isFinite(deg)) return 0;
  return ((deg % 360) + 360) % 360;
}

function deriveEntryAzimuthDeg(entry: HostedSightlineEntry): number {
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
    if (Number.isFinite(parsed)) return wrapDeg360(parsed);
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
      if (cx * cx + cy * cy > 1e-9) {
        return wrapDeg360((Math.atan2(cy, cx) * 180) / Math.PI);
      }
      if (cx * cx + cz * cz > 1e-9) {
        return wrapDeg360((Math.atan2(cz, cx) * 180) / Math.PI);
      }
    }
  }
  return 0;
}

function deriveEntryInclinationDeg(entry: HostedSightlineEntry): number {
  if (typeof entry.inclination_deg === 'number' && Number.isFinite(entry.inclination_deg)) {
    return entry.inclination_deg;
  }
  const o = (entry.orientation ?? '').toLowerCase();
  if (o.startsWith('face')) return 12;
  if (o.startsWith('edge')) return 86;
  return 58;
}

function getEntryIonLogN(entry: HostedSightlineEntry, ion: SightlineFinderIon): number | null {
  const direct = entry.logN?.[ion];
  if (typeof direct === 'number' && Number.isFinite(direct)) return direct;
  const aod = entry.logN_aod?.[ion];
  if (typeof aod === 'number' && Number.isFinite(aod)) return aod;
  return null;
}

function formatFinderImpactB(bKpc: number): string {
  if (!Number.isFinite(bKpc)) return '0.0';
  if (bKpc >= 1000) return `${(bKpc / 1000).toFixed(2)}M`;
  if (bKpc >= 100) return bKpc.toFixed(0);
  if (bKpc >= 10) return bKpc.toFixed(1);
  return bKpc.toFixed(2);
}

function formatFinderLogN(val: number | null): string {
  if (val === null || !Number.isFinite(val)) return '—';
  if (val <= 0) return '< 10.0';
  return val.toFixed(2);
}

function formatCompactRayId(id: string): string {
  if (id.length <= 22) return id;
  return `${id.slice(0, 14)}…${id.slice(-6)}`;
}

export type SpectraLayoutMode = 'grid' | 'stack';

export const SPECTRA_CONTROLS_COLLAPSED_KEY = 'cgs_spectra_controls_collapsed_v1';

export function readSpectraControlsCollapsed(): boolean {
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem(SPECTRA_CONTROLS_COLLAPSED_KEY) === '1';
  } catch {
    return false;
  }
}

export function writeSpectraControlsCollapsed(collapsed: boolean): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(SPECTRA_CONTROLS_COLLAPSED_KEY, collapsed ? '1' : '0');
    }
  } catch {
    // ignore storage restrictions
  }
}

export interface SpectraPaneOptions {
  onIonFocusChange?: (ionId: string) => void;
  onOpenExplainer?: () => void;
  onClearSalsaSightlines?: () => void;
  /** Defer initial `/api/ray` / hosted-catalog fetch until the Spectra pane becomes visible. */
  deferInitialCast?: boolean;
}

interface GridLayout {
  cols: number;
  rows: number;
  pad: { top: number; right: number; bottom: number; left: number };
  cellW: number;
  cellH: number;
}

interface StackStripLayout {
  spec: IonSpectrum;
  idx: number;
  y: number;
  h: number;
  plotY: number;
  plotH: number;
}

interface StackLayout {
  w: number;
  h: number;
  padLeft: number;
  padRight: number;
  padTop: number;
  padBottom: number;
  leftLabelW: number;
  rightMetricW: number;
  plotX: number;
  plotY: number;
  plotW: number;
  plotH: number;
  axisY: number;
  vWin: number;
  strips: StackStripLayout[];
}

interface CaliperKinematicsEntry {
  ewMa: number;
  ewErrMa: number;
  logNAod: number;
  saturated: boolean;
  dv90Kms: number;
  vCentroidKms: number;
}

interface CaliperRatioEntry {
  num: string;
  den: string;
  logRatio: number;
  limit: '' | '>' | '<';
}

const CALIPER_DIAGNOSTIC_PAIRS: ReadonlyArray<readonly [string, string]> = [
  ['OVI', 'CIV'],
  ['CIV', 'SiIV'],
  ['OVI', 'NV'],
  ['CIV', 'SiIII'],
  ['SiIV', 'SiIII'],
  ['SiIII', 'SiII'],
  ['CIV', 'CII'],
  ['CIII', 'CII'],
  ['MgII', 'SiII'],
  ['OVI', 'HI'],
  ['CIV', 'HI'],
  ['MgII', 'HI'],
  ['NeVIII', 'OVI'],
  ['MgX', 'NeVIII'],
  ['OVIII', 'OVII'],
  ['NeIX', 'OVIII'],
  ['FeXVII', 'OVIII'],
  ['FeXXV', 'FeXVII'],
];

interface CaliperDragState {
  pointerId: number;
  startX: number;
  startY: number;
  startVel: number;
  movedPx: number;
  dragging: boolean;
}

const STACK_ION_ORDER: ReadonlyArray<string> = [
  'HI_1216',
  'MgII_2796',
  'SiII_1260',
  'CII_1335',
  'SiIII_1206',
  'CIII_977',
  'SiIV_1394',
  'CIV_1548',
  'NV_1239',
  'OVI_1032',
  'NeVIII_770',
  'MgX_610',
  'MgX_625',
  'OVII_21.6',
  'OVIII_18.97',
  'NeIX_13.45',
  'FeXVII_15.01',
  'FeXXV_1.85',
];

const STACK_SPECIES_ORDER: ReadonlyArray<string> = [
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
  'MgX',
  'OVII',
  'OVIII',
  'NeIX',
  'FeXVII',
  'FeXXV',
];

const STACK_ION_RANK_BY_NORM = new Map<string, number>();
STACK_ION_ORDER.forEach((id, i) => {
  STACK_ION_RANK_BY_NORM.set(id.toLowerCase().replace(/[\s_-]+/g, ''), i);
});

const STACK_SPECIES_RANK = new Map<string, number>();
STACK_SPECIES_ORDER.forEach((sp, i) => {
  STACK_SPECIES_RANK.set(sp.toLowerCase(), i);
});

function getStackIonRank(spec: IonSpectrum): number {
  const normId = (spec.ionId || '').toLowerCase().replace(/[\s_-]+/g, '');
  const exactId = STACK_ION_RANK_BY_NORM.get(normId);
  if (exactId !== undefined) return exactId;
  const normLbl = (spec.label || '').toLowerCase().replace(/[\s_-]+/g, '');
  const exactLbl = STACK_ION_RANK_BY_NORM.get(normLbl);
  if (exactLbl !== undefined) return exactLbl;
  const sp = (spec.label || spec.ionId || '').split(/[\s_]+/)[0]?.toLowerCase() ?? '';
  const spRank = STACK_SPECIES_RANK.get(sp);
  if (spRank !== undefined) return 100 + spRank;
  return 999;
}

function formatSignedVelocity(v: number): string {
  const rounded = Math.round(v);
  if (rounded === 0) return '0';
  return rounded > 0 ? `+${rounded}` : `${rounded}`;
}

function formatCaliperEw(ewMa: number): string {
  if (!Number.isFinite(ewMa) || ewMa <= 0.04) return '0.0';
  if (ewMa >= 100) return String(Math.round(ewMa));
  return ewMa.toFixed(1);
}

function interpolateFluxAtVelocity(
  vel: Float32Array,
  flux: Float32Array,
  vTarget: number,
  ascending: boolean,
): number {
  const n = Math.min(vel.length, flux.length);
  if (n === 0) return 1;
  if (n === 1) return flux[0] ?? 1;
  const getV = (idx: number) => (ascending ? vel[idx] : vel[n - 1 - idx]);
  const getF = (idx: number) => (ascending ? flux[idx] : flux[n - 1 - idx]);

  if (vTarget <= getV(0)) return getF(0);
  if (vTarget >= getV(n - 1)) return getF(n - 1);

  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (getV(mid) <= vTarget) lo = mid;
    else hi = mid;
  }
  const v0 = getV(lo);
  const v1 = getV(hi);
  const span = v1 - v0;
  const frac = span > 1e-9 ? Math.max(0, Math.min(1, (vTarget - v0) / span)) : 0;
  return getF(lo) + frac * (getF(hi) - getF(lo));
}

/** Per-pixel S/N on the spectrum's grid; the S/N control is per resolution element at the band's R. */
function pixelSnrFor(spec: IonSpectrum, snrRes: number): number {
  const c = store.get().spectraControls;
  const R = spec.band === 'UV' ? c.rUV : spec.band === 'EUV' ? c.rEUV : c.rXray;
  const v = spec.velocity;
  const dv = v.length > 1 ? Math.abs(v[1] - v[0]) : 0;
  return snrPerPixel(snrRes, dv, R);
}

function computeWindowedKinematicsForIon(
  spec: IonSpectrum,
  vMinRaw: number,
  vMaxRaw: number,
  snr: number,
): CaliperKinematicsEntry {
  const vLo = Math.min(vMinRaw, vMaxRaw);
  const vHi = Math.max(vMinRaw, vMaxRaw);
  const vel = spec.velocity;
  const n = vel.length;
  if (n < 2 || !(vHi > vLo)) {
    return { ewMa: 0, ewErrMa: 0, logNAod: 0, saturated: false, dv90Kms: 0, vCentroidKms: 0 };
  }

  const fluxSource =
    spec.intrinsic.length === n
      ? spec.intrinsic
      : spec.voigtFit.length === n
        ? spec.voigtFit
        : spec.noisy;
  if (fluxSource.length < 2) {
    return { ewMa: 0, ewErrMa: 0, logNAod: 0, saturated: false, dv90Kms: 0, vCentroidKms: 0 };
  }

  const ascending = vel[n - 1] >= vel[0];
  const domainMin = ascending ? vel[0] : vel[n - 1];
  const domainMax = ascending ? vel[n - 1] : vel[0];
  const clampLo = Math.max(domainMin, vLo);
  const clampHi = Math.min(domainMax, vHi);
  if (!(clampHi > clampLo)) {
    return { ewMa: 0, ewErrMa: 0, logNAod: 0, saturated: false, dv90Kms: 0, vCentroidKms: 0 };
  }

  const vSlice: number[] = [clampLo];
  const fSlice: number[] = [interpolateFluxAtVelocity(vel, fluxSource, clampLo, ascending)];

  for (let i = 0; i < n; i++) {
    const srcIdx = ascending ? i : n - 1 - i;
    const vi = vel[srcIdx];
    if (vi > clampLo && vi < clampHi) {
      vSlice.push(vi);
      fSlice.push(fluxSource[srcIdx]);
    }
  }

  vSlice.push(clampHi);
  fSlice.push(interpolateFluxAtVelocity(vel, fluxSource, clampHi, ascending));

  const atom = getIonAtomicLine(spec.ionId || spec.label, spec.wavelengthA);
  const kin = computeKinematics(vSlice, fSlice, atom.lambda0A, atom.fOsc, pixelSnrFor(spec, snr));
  return {
    ewMa: kin.ewMa,
    ewErrMa: kin.ewErrMa,
    logNAod: kin.logNAod,
    saturated: kin.saturated,
    dv90Kms: kin.dv90Kms,
    vCentroidKms: kin.vCentroidKms,
  };
}

function getCanonicalSpeciesKey(spec: IonSpectrum): string {
  const atom = getIonAtomicLine(spec.ionId || spec.label, spec.wavelengthA);
  const raw = (atom.ion || spec.label.split(/[\s_]+/)[0] || '').replace(/\s+/g, '');
  return raw;
}

function computeCaliperIonRatios(
  specs: ReadonlyArray<IonSpectrum>,
  kinList: ReadonlyArray<CaliperKinematicsEntry | null>,
): CaliperRatioEntry[] {
  const bySpecies = new Map<string, { species: string; kin: CaliperKinematicsEntry; rank: number }>();
  for (let i = 0; i < specs.length; i++) {
    const spec = specs[i];
    const kin = kinList[i];
    if (!kin || !Number.isFinite(kin.logNAod) || kin.logNAod <= 0) continue;
    const species = getCanonicalSpeciesKey(spec);
    if (!species) continue;
    const prev = bySpecies.get(species);
    if (!prev || kin.ewMa > prev.kin.ewMa) {
      bySpecies.set(species, { species, kin, rank: getStackIonRank(spec) });
    }
  }

  const ratios: CaliperRatioEntry[] = [];
  const usedPairs = new Set<string>();
  const makeEntry = (numSp: string, denSp: string): CaliperRatioEntry | null => {
    const a = bySpecies.get(numSp);
    const b = bySpecies.get(denSp);
    if (!a || !b) return null;
    const diff = a.kin.logNAod - b.kin.logNAod;
    if (!Number.isFinite(diff)) return null;
    const limit: '' | '>' | '<' =
      a.kin.saturated && !b.kin.saturated
        ? '>'
        : !a.kin.saturated && b.kin.saturated
          ? '<'
          : '';
    return { num: numSp, den: denSp, logRatio: diff, limit };
  };

  for (const [numSp, denSp] of CALIPER_DIAGNOSTIC_PAIRS) {
    const key = `${numSp}/${denSp}`;
    if (usedPairs.has(key)) continue;
    const entry = makeEntry(numSp, denSp);
    if (entry) {
      usedPairs.add(key);
      ratios.push(entry);
    }
  }

  if (ratios.length === 0 && bySpecies.size >= 2) {
    const detected = Array.from(bySpecies.values()).sort((a, b) => b.rank - a.rank);
    const fallback = makeEntry(detected[0].species, detected[1].species);
    if (fallback) ratios.push(fallback);
  }

  return ratios;
}

function escapeWindowedLatex(text: string): string {
  return escapeLatex(text);
}

function formatWindowedWaveLatex(lambda0A: number): string {
  if (!Number.isFinite(lambda0A) || lambda0A <= 0) return '---';
  if (lambda0A >= 100) return lambda0A.toFixed(2);
  if (lambda0A >= 10) return lambda0A.toFixed(3);
  return lambda0A.toFixed(4);
}

function formatWindowedEwLatex(ewMa: number, ewErrMa: number): string {
  if (!Number.isFinite(ewMa)) return '---';
  const dec = ewMa >= 10 || ewErrMa >= 1 ? 1 : 2;
  const errStr = Number.isFinite(ewErrMa) ? ewErrMa.toFixed(dec) : '0.0';
  return `$${ewMa.toFixed(dec)} \\pm ${errStr}$`;
}

function formatWindowedLatexTable(
  meta: {
    haloLabel: string;
    suite: string;
    bKpc: number;
    vMin: number;
    vMax: number;
  },
  rows: ReadonlyArray<{
    ion: string;
    lambda0A: number;
    ewMa: number;
    ewErrMa: number;
    logNAod: number;
    saturated: boolean;
  }>,
  ratios: ReadonlyArray<CaliperRatioEntry>,
): string {
  const haloEsc = escapeWindowedLatex(meta.haloLabel || 'Sightline');
  const suiteEsc = escapeWindowedLatex(meta.suite || 'Simulation');
  const bStr = Number.isFinite(meta.bKpc)
    ? meta.bKpc < 1
      ? meta.bKpc.toFixed(2)
      : meta.bKpc < 100
        ? meta.bKpc.toFixed(1)
        : Math.round(meta.bKpc).toString()
    : '0.0';
  const s1 = formatSignedVelocity(Math.min(meta.vMin, meta.vMax));
  const s2 = formatSignedVelocity(Math.max(meta.vMin, meta.vMax));
  const vRangeLatex = `$[${s1}, ${s2}]$`;

  const bodyLines = rows.map((row) => {
    const ionEsc = escapeWindowedLatex(row.ion);
    const lamStr = formatWindowedWaveLatex(row.lambda0A);
    const ewStr = formatWindowedEwLatex(row.ewMa, row.ewErrMa);
    const logNAodStr =
      Number.isFinite(row.logNAod) && row.logNAod > 0
        ? row.saturated
          ? `$>${row.logNAod.toFixed(2)}$`
          : `$${row.logNAod.toFixed(2)}$`
        : '---';

    return `    ${ionEsc} & ${lamStr} & ${vRangeLatex} & ${ewStr} & ${logNAodStr} \\\\`;
  });

  const lines: string[] = [
    '% Generated by HaloSight — Windowed Velocity Caliper Kinematics',
    `% Integration window: v in [${s1}, ${s2}] km/s`,
  ];
  if (ratios.length > 0) {
    const ratioSummary = ratios
      .slice(0, 4)
      .map((r) => `${r.num}/${r.den} = ${r.limit}${r.logRatio >= 0 ? '+' : ''}${r.logRatio.toFixed(2)}`)
      .join(', ');
    lines.push(`% Per-cloud AOD ratios (dex): ${ratioSummary}`);
  }
  lines.push(
    '\\begin{table}[htbp]',
    '  \\centering',
    `  \\caption{Windowed absorption-line kinematics for ${haloEsc} (${suiteEsc}) at impact parameter $b = ${bStr}\\,\\mathrm{kpc}$ integrated over $v \\in [${s1}, ${s2}]\\,\\mathrm{km\\,s^{-1}}$.}`,
    '  \\begin{tabular}{lrcrr}',
    '    \\hline\\hline',
    '    Ion & $\\lambda_0$ [\\AA] & $v_{\\mathrm{range}}$ [km\\,s$^{-1}$] & $W_r$ [m\\AA] & $\\log N_{\\mathrm{AOD}}$ [cm$^{-2}$] \\\\',
    '    \\hline',
    ...bodyLines,
    '    \\hline',
    '  \\end{tabular}',
    '\\end{table}',
  );

  return lines.join('\n');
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

/* draw() runs on every pointermove; getComputedStyle there forces a style recalc after the hover DOM writes, so the
   palette is read once per theme, colour-blind and root-attribute state */
let paletteCache: { key: string; pal: ThemePalette } | null = null;
function readThemePalette(isLight: boolean): ThemePalette {
  const de = document.documentElement;
  const cvd = store.get().colorblindSafe;
  const key = `${isLight}|${cvd}|${de.getAttribute('data-theme')}|${de.className}|${de.getAttribute('style')}`;
  if (paletteCache?.key !== key) paletteCache = { key, pal: computeThemePalette(isLight, cvd) };
  return paletteCache.pal;
}

function computeThemePalette(isLight: boolean, cvd: boolean): ThemePalette {
  const domIsLight =
    typeof document !== 'undefined' &&
    document.documentElement.getAttribute('data-theme') === 'light';
  const cs = domIsLight === isLight ? getComputedStyle(document.documentElement) : null;
  const css = (name: string, fallback: string) => (cs ? cs.getPropertyValue(name).trim() : '') || fallback;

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
    gold: cvd ? (isLight ? '#0072B2' : '#E69F00') : css('--gold', isLight ? '#9a6508' : '#d9a441'),
    accentText: cvd ? (isLight ? '#005688' : '#F0B94B') : css('--accent-text', isLight ? '#5c3b00' : '#e8c373'),
    accentBorder: cvd
      ? isLight
        ? 'rgba(0,114,178,0.52)'
        : 'rgba(230,159,0,0.52)'
      : css('--accent-border', isLight ? 'rgba(154,101,8,0.52)' : 'rgba(217,164,65,0.48)'),
    accentSoft: cvd
      ? isLight
        ? 'rgba(0,114,178,0.12)'
        : 'rgba(230,159,0,0.14)'
      : css('--accent-soft', isLight ? 'rgba(154,101,8,0.12)' : 'rgba(217,164,65,0.12)'),
    emerald: cvd ? '#009E73' : css('--emerald', isLight ? '#15803d' : '#4ade80'),
    noiseStroke: isLight ? 'rgba(55, 59, 68, 0.54)' : 'rgba(161, 161, 170, 0.38)',
    intrinsicStroke: isLight ? 'rgba(17, 19, 24, 0.80)' : 'rgba(228, 228, 231, 0.72)',
    voigtStroke: cvd ? (isLight ? '#0072B2' : '#E69F00') : css('--gold', isLight ? '#b88420' : '#d9a441'),
    bandUV: cvd ? '#0072B2' : isLight ? '#0369a1' : '#38bdf8',
    bandEUV: cvd ? '#CC79A7' : isLight ? '#6d28d9' : '#c084fc',
    bandXray: cvd ? '#E69F00' : isLight ? '#b88420' : '#f59e0b',
    detect5: cvd ? '#0072B2' : isLight ? '#0369a1' : '#38bdf8',
    detect3: cvd ? '#E69F00' : isLight ? '#b45309' : '#d9a441',
    detectWeak: isLight ? 'rgba(82, 82, 91, 0.34)' : 'rgba(161, 161, 170, 0.32)',
    curvePalette: cvd
      ? {
          UV: ['#0072B2', '#56B4E9', '#009E73', '#0072B2', '#56B4E9'],
          EUV: ['#CC79A7', '#009E73'],
          'X-ray': ['#E69F00', '#D55E00', '#F0E442', '#CC79A7'],
        }
      : isLight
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
      flex-wrap: wrap;
      gap: 4px 12px;
      min-height: 28px;
      min-width: 0;
      overflow-x: auto;
      scrollbar-width: none;
    }
    .spectra-row-primary::-webkit-scrollbar {
      display: none;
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
      flex-shrink: 1;
      max-width: 100%;
    }
    .spectra-root .sightline-scrubber {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      min-height: 28px;
      height: 28px;
      padding: 2px 7px 2px 4px;
      border-radius: 7px;
      background: var(--bg-canvas);
      border: 1px solid var(--border-hairline);
    }
    .spectra-root .sightline-scrubber[hidden] {
      display: none !important;
    }
    .spectra-root .sightline-scrubber button {
      min-width: 24px;
      min-height: 24px;
      height: 24px;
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
    .spectra-toolbar {
      padding: 6px 10px;
      gap: 5px;
    }
    .spectra-row-context {
      display: flex;
      align-items: center;
      justify-content: space-between;
      flex-wrap: nowrap;
      gap: 4px 5px;
      padding-top: 5px;
      padding-bottom: 2px;
      border-top: 1px solid var(--border-hairline);
      overflow-x: auto;
      scrollbar-width: none;
    }
    .spectra-bar-toggle {
      height: 24px;
      padding: 0 7px;
      font-size: 11px;
      gap: 4px;
      white-space: nowrap;
    }
    .spectra-bar-toggle[hidden] {
      display: none !important;
    }
    .spectra-bar-toggle-chevron {
      font-size: 9.5px;
      line-height: 1;
      opacity: 0.78;
    }
    .spectra-bar-toggle.is-collapsed {
      border-color: var(--accent-border);
      color: var(--accent-text);
    }
    .spectra-row-context.has-compare-ref {
      flex-wrap: wrap;
      overflow-x: visible;
      row-gap: 4px;
    }
    .spectra-row-context::-webkit-scrollbar {
      display: none;
    }
    .spectra-row-context[hidden] {
      display: none !important;
    }
    .spectra-context-left,
    .spectra-context-right {
      display: inline-flex;
      align-items: center;
      flex-wrap: nowrap;
      gap: 4px;
      min-width: 0;
      flex-shrink: 1;
    }
    .spectra-row-context.has-compare-ref .spectra-context-left,
    .spectra-row-context.has-compare-ref .spectra-context-right {
      flex-wrap: wrap;
      flex-shrink: 1;
    }
    .spectra-row-context .mini-pill-btn {
      min-height: 24px;
      height: 24px;
      padding: 0 6px;
      font-size: 11px;
      gap: 3px;
    }
    .spectra-row-context .segmented-btn {
      min-height: 24px;
      height: 24px;
      padding: 0 5.5px;
      font-size: 11px;
    }
    .spectra-row-context .spectra-telemetry-pill {
      min-height: 24px;
      height: 24px;
      padding: 0 6px;
      font-size: 11px;
    }
    .spectra-telemetry-content {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      font-size: 11px;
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
    .spectra-mm-strip {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 2px 12px;
      min-height: 22px;
      height: 22px;
      border-top: 1px solid var(--border-hairline);
      background: var(--bg-surface);
      font-size: 11px;
      line-height: 1;
      color: var(--text-secondary);
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
      overflow: hidden;
      flex-shrink: 0;
    }
    .spectra-abs-strip .spectra-mm-items {
      overflow-x: auto;
      scrollbar-width: none;
    }
    .spectra-abs-chip {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      flex-shrink: 0;
      padding: 1px 6px;
      border: 1px solid var(--border-hairline);
      border-radius: 4px;
      background: transparent;
      color: inherit;
      font: inherit;
      cursor: pointer;
    }
    .spectra-abs-chip:hover,
    .spectra-abs-chip:focus-visible {
      border-color: var(--gold);
    }
    .spectra-mm-strip[hidden] {
      display: none !important;
    }
    .spectra-mm-badge {
      display: inline-flex;
      align-items: center;
      padding: 1px 5px;
      border-radius: 4px;
      background: var(--accent-soft, rgba(217, 164, 65, 0.14));
      border: 1px solid var(--accent-border, rgba(217, 164, 65, 0.36));
      color: var(--gold);
      font-family: ${UI_SANS};
      font-size: 10px;
      font-weight: 600;
      letter-spacing: 0.03em;
      flex-shrink: 0;
    }
    [data-theme="light"] .spectra-mm-badge {
      color: #8c6212;
      background: rgba(184, 132, 32, 0.13);
      border-color: rgba(184, 132, 32, 0.38);
    }
    .spectra-mm-items {
      display: inline-flex;
      align-items: center;
      gap: 7px;
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .spectra-mm-item {
      display: inline-flex;
      align-items: baseline;
      gap: 4px;
      white-space: nowrap;
      flex-shrink: 0;
    }
    .spectra-mm-k {
      color: var(--text-muted);
      font-weight: 500;
    }
    .spectra-mm-k sub {
      font-size: 0.78em;
      line-height: 0;
      vertical-align: -0.2em;
    }
    .spectra-mm-v {
      color: var(--text-primary);
      font-weight: 600;
    }
    .spectra-mm-v.is-muted {
      color: var(--text-muted);
      font-weight: 400;
    }
    .spectra-mm-strip .v-sep {
      height: 10px;
      flex-shrink: 0;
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
    .detect-emission-sb-strip {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px 10px;
      padding: 4px 12px;
      min-height: 28px;
      border-top: 1px solid var(--border-hairline);
      background: var(--bg-chrome);
      color: var(--text-secondary);
      font-family: var(--font-sans);
      font-size: 11px;
      line-height: 1.25;
      flex-shrink: 0;
      overflow: hidden;
    }
    .detect-emission-sb-strip[hidden] {
      display: none !important;
    }
    .emission-sb-meta {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      min-width: 0;
      flex: 0 1 auto;
      overflow: hidden;
      white-space: nowrap;
    }
    .emission-sb-title {
      font-size: 11px;
      font-weight: 600;
      letter-spacing: -0.005em;
      color: var(--text-primary);
      white-space: nowrap;
      flex-shrink: 0;
    }
    .emission-sb-unit {
      font-size: 10.5px;
      font-weight: 500;
      color: var(--text-secondary);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      min-width: 0;
    }
    .emission-sb-chips {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      flex-wrap: nowrap;
      flex-shrink: 0;
    }
    .emission-sb-chip {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      height: 20px;
      padding: 0 6px;
      border-radius: 5px;
      background: var(--bg-surface-2);
      border: 1px solid var(--border-hairline);
      color: var(--text-secondary);
      font-size: 10.5px;
      white-space: nowrap;
      flex-shrink: 0;
      transition: border-color 140ms ease, background-color 140ms ease;
    }
    .emission-sb-line {
      font-weight: 600;
      color: var(--text-primary);
    }
    .emission-sb-val {
      font-weight: 500;
      color: var(--text-secondary);
    }
    .emission-sb-chip.is-detectable {
      background: rgba(74, 222, 128, 0.12);
      border-color: rgba(74, 222, 128, 0.42);
      color: #86efac;
    }
    .emission-sb-chip.is-detectable .emission-sb-line {
      color: #f4f5f7;
    }
    .emission-sb-chip.is-detectable .emission-sb-val {
      color: #86efac;
      font-weight: 600;
    }
    [data-theme='light'] .detect-emission-sb-strip {
      background: #fafaf7;
      border-top-color: rgba(17, 19, 24, 0.14);
      color: #2c313c;
    }
    [data-theme='light'] .emission-sb-title {
      color: #111318;
    }
    [data-theme='light'] .emission-sb-unit {
      color: #363c48;
    }
    [data-theme='light'] .emission-sb-chip {
      background: #f0f0ea;
      border-color: rgba(17, 19, 24, 0.18);
      color: #2c313c;
    }
    [data-theme='light'] .emission-sb-line {
      color: #111318;
    }
    [data-theme='light'] .emission-sb-val {
      color: #2c313c;
    }
    [data-theme='light'] .emission-sb-chip.is-detectable {
      background: rgba(21, 128, 61, 0.10);
      border-color: rgba(21, 128, 61, 0.42);
      color: #14532d;
    }
    [data-theme='light'] .emission-sb-chip.is-detectable .emission-sb-line {
      color: #111318;
    }
    [data-theme='light'] .emission-sb-chip.is-detectable .emission-sb-val {
      color: #14532d;
      font-weight: 600;
    }
    .spectra-view-toggle {
      flex-shrink: 0;
    }
    .spectra-caliper-badge {
      position: absolute;
      top: 6px;
      left: 8px;
      height: 24px;
      max-width: calc(100% - 122px);
      padding: 0 3px 0 8px;
      border-radius: 7px;
      display: inline-flex;
      align-items: center;
      gap: 5px;
      font-size: 11px;
      font-weight: 600;
      background: rgba(20, 18, 13, 0.94);
      backdrop-filter: var(--glass-blur);
      -webkit-backdrop-filter: var(--glass-blur);
      border: 1px solid rgba(220, 168, 67, 0.56);
      box-shadow: var(--shadow-float);
      color: #f5dfa8;
      white-space: nowrap;
      overflow: hidden;
      z-index: 8;
    }
    .spectra-caliper-badge[hidden] {
      display: none !important;
    }
    [data-theme='light'] .spectra-caliper-badge {
      background: rgba(255, 253, 247, 0.96);
      border-color: rgba(154, 101, 8, 0.52);
      color: #5c3b00;
      box-shadow: 0 6px 18px rgba(15, 18, 26, 0.12), inset 0 1px 0 rgba(255, 255, 255, 0.96);
    }
    .spectra-toolbar .spectra-subset-strip {
      display: flex;
      align-items: center;
      justify-content: flex-end;
      width: 100%;
      padding: 5px 0 0;
      border-top: 1px solid var(--border-hairline);
      flex-shrink: 0;
    }
    .spectra-toolbar .spectra-subset-strip[hidden] {
      display: none !important;
    }
    .spectra-subset-badge {
      position: static;
      height: 22px;
      max-width: 100%;
      padding: 0 5px 0 8px;
      border-radius: 6px;
      display: inline-flex;
      align-items: center;
      gap: 6px;
      font-size: 11px;
      font-weight: 600;
      background: rgba(14, 17, 25, 0.92);
      border: 1px solid rgba(56, 189, 248, 0.52);
      color: #e0f2fe;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .spectra-subset-badge[hidden] {
      display: none !important;
    }
    [data-theme='light'] .spectra-subset-badge {
      background: rgba(248, 252, 255, 0.96);
      border-color: rgba(2, 132, 199, 0.50);
      color: #0c4a6e;
    }
    .spectra-subset-swatch {
      width: 7px;
      height: 7px;
      border-radius: 50%;
      flex-shrink: 0;
    }
    .spectra-subset-clear {
      width: 16px;
      height: 16px;
      border-radius: 50%;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      color: inherit;
      opacity: 0.78;
      font-size: 12px;
      font-weight: 700;
      flex-shrink: 0;
    }
    .spectra-subset-clear:hover {
      opacity: 1;
      background: var(--bg-active);
    }
    .spectra-caliper-dot {
      width: 6px;
      height: 6px;
      border-radius: 50%;
      background: var(--gold);
      flex-shrink: 0;
    }
    .spectra-caliper-text {
      letter-spacing: -0.01em;
      flex-shrink: 0;
    }
    .spectra-caliper-ratios {
      display: inline-flex;
      align-items: center;
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      padding-left: 6px;
      border-left: 1px solid rgba(220, 168, 67, 0.34);
      font-size: 10.5px;
      font-weight: 500;
      letter-spacing: -0.015em;
      color: #dce3ef;
    }
    .spectra-caliper-ratios[hidden] {
      display: none !important;
    }
    .spectra-caliper-ratio-item {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      flex-shrink: 0;
    }
    .spectra-caliper-ratio-item + .spectra-caliper-ratio-item {
      margin-left: 7px;
    }
    .spectra-caliper-ratio-key {
      color: #b8c2d4;
      font-weight: 500;
    }
    .spectra-caliper-ratio-val {
      color: #f8e7bc;
      font-weight: 600;
    }
    [data-theme='light'] .spectra-caliper-ratios {
      border-left-color: rgba(154, 101, 8, 0.34);
      color: #2c303a;
    }
    [data-theme='light'] .spectra-caliper-ratio-key {
      color: #4b5160;
    }
    [data-theme='light'] .spectra-caliper-ratio-val {
      color: #5c3b00;
      font-weight: 700;
    }
    .spectra-caliper-clear,
    .spectra-caliper-latex {
      height: 18px;
      padding: 0 6px;
      border-radius: 5px;
      font-family: ${UI_SANS};
      font-size: 10.5px;
      font-weight: 600;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      flex-shrink: 0;
      white-space: nowrap;
      cursor: pointer;
      transition: background-color 140ms ease, color 140ms ease, border-color 140ms ease;
    }
    .spectra-caliper-clear {
      background: rgba(220, 168, 67, 0.16);
      border: 1px solid rgba(220, 168, 67, 0.44);
      color: #f8e7bc;
    }
    .spectra-caliper-clear:hover {
      background: var(--gold);
      border-color: var(--gold);
      color: #090a0d;
    }
    .spectra-caliper-latex {
      background: rgba(255, 255, 255, 0.08);
      border: 1px solid rgba(220, 168, 67, 0.36);
      color: #f4f5f7;
    }
    .spectra-caliper-latex:hover {
      background: rgba(220, 168, 67, 0.24);
      border-color: rgba(220, 168, 67, 0.68);
      color: #fff4d6;
    }
    .spectra-caliper-latex.active {
      background: rgba(74, 222, 128, 0.18);
      border-color: rgba(74, 222, 128, 0.54);
      color: var(--emerald);
    }
    .spectra-caliper-clear:focus-visible,
    .spectra-caliper-latex:focus-visible {
      outline: 2px solid var(--focus-ring);
      outline-offset: 1px;
    }
    [data-theme='light'] .spectra-caliper-clear {
      background: rgba(154, 101, 8, 0.12);
      border-color: rgba(154, 101, 8, 0.44);
      color: #5c3b00;
    }
    [data-theme='light'] .spectra-caliper-clear:hover {
      background: #9a6508;
      border-color: #9a6508;
      color: #ffffff;
    }
    [data-theme='light'] .spectra-caliper-latex {
      background: rgba(17, 19, 24, 0.05);
      border-color: rgba(154, 101, 8, 0.38);
      color: #2c303a;
    }
    [data-theme='light'] .spectra-caliper-latex:hover {
      background: rgba(154, 101, 8, 0.14);
      border-color: rgba(154, 101, 8, 0.62);
      color: #472d00;
    }
    [data-theme='light'] .spectra-caliper-latex.active {
      background: rgba(21, 128, 61, 0.14);
      border-color: rgba(21, 128, 61, 0.50);
      color: #14532d;
    }
    .spectra-hover-readout.caliper-offset {
      top: 36px;
    }
    .spectra-canvas-wrap.is-stale-loading > canvas {
      opacity: 0.55;
      transition: opacity 150ms ease;
    }
    .spectra-canvas:focus-visible {
      outline: 2px solid var(--gold);
      outline-offset: -2px;
    }
    .spectra-compare-modes {
      display: inline-flex;
      align-items: center;
      min-height: 26px;
      height: auto;
      padding: 1px;
      border-radius: 6px;
      background: var(--bg-canvas);
      border: 1px solid var(--border-hairline);
      flex-shrink: 0;
    }
    .spectra-compare-modes[hidden] {
      display: none !important;
    }
    .spectra-compare-mode-btn {
      min-height: 24px;
      height: 24px;
      padding: 0 6px;
      border: 0;
      border-radius: 4px;
      background: transparent;
      color: var(--text-secondary);
      font-size: 11px;
      font-weight: 500;
      cursor: pointer;
      white-space: nowrap;
      line-height: 1;
      display: inline-flex;
      align-items: center;
      gap: 3px;
    }
    .spectra-compare-mode-btn:hover {
      color: var(--text-primary);
      background: var(--bg-hover);
    }
    .spectra-compare-mode-btn.active {
      background: var(--accent-soft);
      color: var(--accent-text);
    }
    .spectra-anomaly-chip {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      height: 20px;
      padding: 0 7px;
      border-radius: 999px;
      font-size: 10.5px;
      font-weight: 600;
      border: 1px solid var(--border-hairline);
      background: var(--bg-surface-2);
      color: var(--text-secondary);
      white-space: nowrap;
      flex-shrink: 0;
    }
    .spectra-anomaly-chip.is-warn {
      border-color: rgba(217, 164, 65, 0.48);
      background: rgba(217, 164, 65, 0.13);
      color: var(--accent-text);
    }
    [data-theme='light'] .spectra-anomaly-chip.is-warn {
      border-color: rgba(154, 101, 8, 0.42);
      background: rgba(154, 101, 8, 0.10);
      color: #78350f;
    }
    .spectra-anomaly-chip[hidden] {
      display: none !important;
    }
    .spectra-retry-bar {
      position: absolute;
      left: 12px;
      bottom: 12px;
      z-index: 12;
      display: inline-flex;
      align-items: center;
      gap: 8px;
      padding: 5px 10px;
      border-radius: 8px;
      background: var(--bg-surface);
      border: 1px solid var(--border-strong);
      color: var(--text-primary);
      font-size: 11.5px;
      box-shadow: 0 6px 18px rgba(0, 0, 0, 0.25);
    }
    .spectra-retry-bar[hidden] {
      display: none !important;
    }
    @media (max-width: 1360px) {
      .spectra-toolbar {
        padding: 3px 8px !important;
        gap: 3px !important;
      }
      .spectra-row-primary {
        gap: 4px 5px;
        min-height: 26px;
      }
      .spectra-view-tabs {
        padding: 1px;
      }
      .spectra-view-tabs .segmented-btn,
      .studio-shell .spectra-view-tabs .segmented-btn {
        font-size: 11px;
        min-height: 24px;
        height: 24px;
        padding: 0 5px;
      }
      .spectra-scrubber-group {
        gap: 4px;
      }
      .spectra-bar-toggle,
      .studio-shell .spectra-bar-toggle {
        padding: 0 6px;
        gap: 3px;
      }
      .spectra-root .sightline-scrubber {
        min-height: 26px;
        height: 26px;
        padding: 1px 4px 1px 2px;
        gap: 2px;
      }
      .spectra-root .sightline-scrubber button {
        min-width: 24px;
        min-height: 24px;
        height: 24px;
        padding: 0 3px;
        font-size: 11px;
      }
      .spectra-root .sightline-scrubber-index,
      .spectra-root .sightline-scrubber-b,
      .spectra-root .sightline-b-solo {
        font-size: 11px;
        padding: 0 2px;
      }
      .spectra-row-context {
        padding-top: 3px !important;
        gap: 3px 4px;
        justify-content: flex-start;
      }
      .spectra-row-context .segmented {
        padding: 1px;
      }
      .spectra-row-context .segmented-btn {
        min-height: 24px;
        height: 24px;
        padding: 0 5px;
        font-size: 11px;
      }
      .spectra-row-context .mini-pill-btn,
      .spectra-row-context .spectra-telemetry-pill {
        min-height: 24px;
        height: 24px;
        padding: 0 5px;
        font-size: 11px;
      }
      .spectra-context-left,
      .spectra-context-right {
        display: contents;
      }
      .spectra-telemetry-content {
        font-size: 11px;
        gap: 3px;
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
        font-size: 11px;
      }
    }
  
    @media (prefers-reduced-motion: reduce) {
      .spectra-layer-check,
      .spectra-layer-check .check-box,
      .obs-select,
      .obs-ion-row,
      .emission-sb-chip,
      .spectra-caliper-clear,
      .spectra-caliper-latex,
      .spectra-canvas-wrap.is-stale-loading > canvas {
        animation: none !important;
        transition: none !important;
      }
    }
`;
  document.head.appendChild(style);
}

export class SpectraPane {
  readonly el: HTMLElement;
  onIonFocusChange?: (ionId: string) => void;
  onOpenExplainer?: () => void;
  onClearSalsaSightlines?: () => void;
  private canvas!: HTMLCanvasElement;
  private ctx!: CanvasRenderingContext2D;
  private canvasWrap!: HTMLElement;
  private hoverReadout!: HTMLElement;
  private inspectorEl!: HTMLElement;

  private spectra: IonSpectrum[] = [];
  private viewMode: SpectraViewMode = 'spectra';
  private spectraLayoutMode: SpectraLayoutMode = 'grid';
  private analysisView: AnalysisView | null = null;
  private analysisViewPromise: Promise<AnalysisView> | null = null;
  private selectedCloudyModel: CloudyModelId = 'c17-fg11';
  private pendingAnalysisIonId: string | null = null;
  private pendingAnalysisLocalSurvey: {
    objectId: string;
    catalog: HostedCatalog;
    meta: { nRays: number; elapsedMs: number; model: string };
  } | null = null;
  private pendingAnalysisHydrateRef: { ref: PinnedComparisonRef; obj: CosmicObject } | null = null;
  private tngClientMod: typeof import('../lib/tngSpectraClient') | null = null;
  private paneVisible = true;
  private pendingInitialCast = false;
  private bandFilterGroupEl!: HTMLElement;
  private spectraLayoutGroupEl!: HTMLElement;
  private spectraToolbarEl!: HTMLElement;
  private spectraContextRowEl!: HTMLElement;
  private spectraBarToggleBtn!: HTMLButtonElement;
  private spectraBarToggleChevronEl!: HTMLElement;
  private controlsBarCollapsed = false;
  private provenanceFooterEl!: HTMLElement;
  private caliperReadoutEl!: HTMLElement;
  private caliperTextEl!: HTMLElement;
  private caliperRatiosEl!: HTMLElement;
  private caliperClearBtn!: HTMLButtonElement;
  private caliperLatexBtn!: HTMLButtonElement;
  private caliperLatexTimer: number | null = null;
  private caliperRange: [number, number] | null = null;
  private caliperDrag: CaliperDragState | null = null;
  private xcorrStripEl!: HTMLElement;
  private xcorrTriggerBtn!: HTMLButtonElement;
  private xcorrPairEl!: HTMLElement;
  private xcorrDvEl!: HTMLElement;
  private xcorrREl!: HTMLElement;
  private xcorrRefGroupEl!: HTMLElement;
  private xcorrPopoverEl!: HTMLElement;
  private xcorrCanvasEl!: HTMLCanvasElement;
  private xcorrPopoverTitleEl!: HTMLElement;
  private xcorrPopoverStatusEl!: HTMLElement;
  private xcorrPopoverMetaEl!: HTMLElement;
  private xcorrRefSpecies = 'HI';
  private xcorrPairLabel = 'OVI vs HI';
  private xcorrResult: VelocityXcorrResult | null = null;
  private xcorrLastKey = '';
  private xcorrReqId = 0;
  private xcorrPinned = false;
  private xcorrHovered = false;
  private xcorrHoverTimer: number | null = null;
  private lastStackLayout: StackLayout | null = null;
  private velocityBrushDrag: {
    pointerId: number;
    mode: 'grid' | 'stack';
    plotX: number;
    plotW: number;
    startX: number;
    startVel: number;
    curVel: number;
    vWin: number;
    ionLabel?: string;
    dragging: boolean;
  } | null = null;
  private suppressNextCanvasClick = false;
  private pendingStackClickTimer: number | null = null;
  private lastSource: 'rust-local' | 'hf-cloud' | 'synthetic' = 'hf-cloud';
  /** Base noise seed the server used for the current spectra. */
  private lastNoiseSeed = 42n;
  /** True when `lastAnomalies` came from `deriveClientAnomalies`, so re-convolution refreshes it. */
  private anomaliesDerived = false;
  private lastProvenance = 'THOR / CLOUDY c17.03 (HF SSD)';
  private activeHosted: HostedSightlineMeta | null = null;
  private lastLosProfile: LosProfileSample[] | null = null;
  private sourceBadgeEl!: HTMLElement;
  private provenanceBadgeEl!: HTMLElement;
  private provenanceDetailEl!: HTMLElement;
  private sightlineNavEl!: HTMLElement;
  private sightlineIndexEl!: HTMLButtonElement;
  private sightlineBEl!: HTMLElement;
  private sightlineBSoloEl!: HTMLElement;
  private sfPrevBtn!: HTMLButtonElement;
  private sfNextBtn!: HTMLButtonElement;
  private sightlineFinderPopover!: HTMLElement;
  private sightlineFinderOpen = false;
  private sfIonSelect!: HTMLSelectElement;
  private sfMinLogNInput!: HTMLInputElement;
  private sfMinLogNRange!: HTMLInputElement;
  private sfMaxBInput!: HTMLInputElement;
  private sfSortSelect!: HTMLSelectElement;
  private sfCountEl!: HTMLElement;
  private sfActiveSummaryEl!: HTMLElement;
  private sfIonColHeadEl!: HTMLElement;
  private sfListEl!: HTMLElement;
  private sfResetBtn!: HTMLButtonElement;
  private finderCatalogEntries: HostedSightlineEntry[] = [];
  private finderCatalogObjectId: string | null = null;
  private finderPreset: SightlineFinderPreset = 'all';
  private finderIon: SightlineFinderIon = 'OVI';
  private finderMinLogN: number | null = null;
  private finderMaxBKpc: number | null = null;
  private finderPhiMin: number | null = null;
  private finderPhiMax: number | null = null;
  private finderRequireMgII: number | null = null;
  private finderSort: SightlineFinderSort = 'ray-id';
  private finderMatches: SightlineFinderRow[] = [];
  private finderCursorIndex = 0;
  private localSurveyWrapEl!: HTMLElement;
  private localSurveyBtn!: HTMLButtonElement;
  private localSurveyLabelEl!: HTMLElement;
  private localSurveyCaretBtn!: HTMLButtonElement;
  private localSurveyMenuEl!: HTMLElement;
  private localSurveyObjectId: string | null = null;
  private localSurveyEntries: HostedSightlineEntry[] = [];
  private localSurveyElapsedMs: number | null = null;
  private localSurveyModel = 'c17-fg11';
  private localSurveyBusy = false;
  private localSurveyMenuOpen = false;
  private localSurveySelectedCount: 36 | 64 | 100 = 64;
  private localSurveyAbort: AbortController | null = null;
  private snapHostedBtn!: HTMLButtonElement;
  private comparePinBtn!: HTMLButtonElement;
  private compareClearBtn!: HTMLButtonElement;
  private compareModesEl!: HTMLElement;
  private compareModesSepEl!: HTMLElement;
  private compareDotEl!: HTMLElement;
  private comparePillTextEl!: HTMLElement;
  private anomalyChipEl!: HTMLElement;
  private retryBarEl!: HTMLElement;
  private retryMsgEl!: HTMLElement;
  private salsaBannerEl!: HTMLElement;
  private salsaBannerTextEl!: HTMLElement;
  private salsaBannerMetricsEl!: HTMLElement;
  private salsaInfoBtn!: HTMLButtonElement;
  private salsaInfoPopoverEl!: HTMLElement;
  private salsaClearBtn!: HTMLButtonElement;
  private externalSalsaPayload: TngSpectrumPayload | null = null;
  private externalSalsaMode: 'spectra_only' | 'cutout_and_spectra' | null = null;
  private lastProvenanceCapsule: SightlineProvenanceCapsule | null = null;
  private lastAnomalies: SightlineAnomalyFlag[] = [];
  private lastMultiMessenger: MultiMessengerIntegrals | null = null;
  private lastAbsorbers: SpiceAbsorber[] = [];
  private absorberStripEl!: HTMLElement;
  private multiMessengerStripEl!: HTMLElement;
  private compareMode: ComparisonViewMode = getCompareMode();
  private blinkSide: BlinkFrameSide = getBlinkSide();
  private unsubCompareMode!: () => void;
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
  private unsubShowExplanations!: () => void;
  private unsubSettings: (() => void) | null = null;
  private intuitionStripEl!: HTMLElement;
  private intuitionBodyEl!: HTMLElement;
  private intuitionToggleBtn!: HTMLButtonElement;
  private intuitionObservableEl!: HTMLElement;
  private intuitionRegimeEl!: HTMLElement;
  private intuitionTextEl!: HTMLElement;
  private intuitionPillsEl!: HTMLElement;
  private showExplanationsBtn: HTMLButtonElement | null = null;
  private intuitionCollapsed = false;
  private manualIntuitionCardId: string | null = null;
  private unsubSelection!: () => void;
  private subsetContribStripEl!: HTMLElement;
  private subsetContribBadgeEl!: HTMLElement;
  private lastAppliedObsPresetId: string = getObservatoryState().presetId;
  private obsControlsEl!: HTMLElement;
  private obsPresetSelect!: HTMLSelectElement;
  private obsRedshiftInput!: HTMLInputElement;
  private obsRedshiftValEl!: HTMLElement;
  private obsWindowEl!: HTMLElement;
  private obsInBandCountEl!: HTMLElement;
  private detectIonRailEl!: HTMLElement;
  private detectIonListEl!: HTMLElement;
  private emissionSbStripEl!: HTMLElement;
  private emissionSbReqId = 0;
  private spectraObsPresetSelect!: HTMLSelectElement;
  private spectraObsRedshiftInput!: HTMLInputElement;
  private spectraObsRedshiftValEl!: HTMLElement;
  private spectraObsWindowEl!: HTMLElement;
  private hoverVel: number | null = null;
  private hoverIonIdx: number | null = null;
  private hoverDetectPt: { x: number; y: number } | null = null;
  private pendingPointerEv: PointerEvent | null = null;
  private pointerMoveScheduler!: RafScheduler;
  private canvasWrapCssW = 0;
  private canvasWrapCssH = 0;
  private staticLayer: OffscreenStaticLayer | null = null;
  private staticSceneVersion = 0;
  private selectedIonId: string | null = null;
  private lastHighlightSig = '';
  private hoverHighlightTimer: number | null = null;
  private lastCastKey = '';
  private lastLsfKey = '';
  private lastDetectLayout: DetectabilityLayout | null = null;
  private pendingFrame = 0;
  private unsubStore: (() => void) | null = null;
  private onWindowMessageBound: (ev: MessageEvent) => void;
  private onSelectSightlineBound: (ev: Event) => void;
  private onStepSightlineBound: (ev: Event) => void;
  private onWindowClickBound: () => void;
  private onWindowKeyDownBound: (ev: KeyboardEvent) => void;
  private onZoomStepIonBound: (ev: Event) => void;
  private zoomModal: IonZoomModal | null = null;
  private zoomModalPromise: Promise<IonZoomModal> | null = null;
  private zoomIonId: string | null = null;
  private prefetchedUrls = new Set<string>();
  private prefetchTimer: number | null = null;

  // Slider refs
  private rUvInput!: HTMLInputElement;
  private uvLsfSelect!: HTMLSelectElement;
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
    this.onOpenExplainer = opts?.onOpenExplainer;
    this.onClearSalsaSightlines = opts?.onClearSalsaSightlines;
    this.el = document.createElement('div');
    this.el.className = 'spectra-root';
    this.onWindowMessageBound = (ev: MessageEvent) => this.handleWindowMessage(ev);
    this.onSelectSightlineBound = (ev: Event) => this.handleSelectSightlineEvent(ev);
    this.onStepSightlineBound = (ev: Event) => this.handleStepSightlineEvent(ev);
    this.onWindowClickBound = () => {
      if (this.controlsOpen) this.setControlsOpen(false);
      if (this.sightlineFinderOpen) this.closeSightlineFinder({ silent: true });
      if (this.xcorrPinned) {
        this.xcorrPinned = false;
        this.syncXcorrPopoverVisibility();
      }
      if (this.salsaInfoPopoverEl && !this.salsaInfoPopoverEl.hidden) {
        this.salsaInfoPopoverEl.hidden = true;
        this.salsaInfoBtn?.setAttribute('aria-expanded', 'false');
      }
      if (this.localSurveyMenuOpen) {
        this.setLocalSurveyMenuOpen(false);
      }
    };
    this.onWindowKeyDownBound = (e: KeyboardEvent) => this.handleWindowKeyDown(e);
    this.onZoomStepIonBound = (ev: Event) => {
      const detail = (ev as CustomEvent<{ ionId?: string } | null>).detail;
      const ionId = detail?.ionId;
      if (!ionId) return;
      this.zoomIonId = ionId;
      this.setSelectedIonId(ionId);
      this.syncInspector();
      this.syncDetectabilityIonSelection();
      this.syncSelectedHighlight();
      this.draw();
    };
    this.intuitionCollapsed = readExplainerCollapsed('spectra');
    this.render();
    this.syncControls(store.get());
    this.syncPhysicalIntuition(store.get().uiMode);
    this.syncObservatoryUi(getObservatoryState());
    this.syncProvenance(store.get());
    this.syncComparisonUi();
    this.syncSubsetContribBadge();
    this.syncAnalysisView(store.get());
    this.lastCastKey = this.buildCastKey(store.get());
    this.lastLsfKey = this.buildLsfKey(store.get());
    this.unsubSelection = selectionStore.subscribe(() => {
      this.syncSubsetContribBadge();
      this.draw();
    });
    this.unsubComparison = subscribePinnedRef((ref) => {
      this.pinnedRef = ref;
      this.syncComparisonUi();
      this.draw();
    });
    this.unsubCompareMode = subscribeCompareMode((mode, side) => {
      this.compareMode = mode;
      this.blinkSide = side;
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
      this.syncEmissionSbStrip(store.get());
      this.draw();
    });
    this.unsubShowExplanations = subscribeShowExplanations(() => {
      this.syncPhysicalIntuition(store.get().uiMode);
    });
    const initIonTable = settingsStore.get().ionizationTable;
    if (initIonTable === 'fg20') {
      this.setSelectedCloudyModel('c23-fg20');
    } else if (initIonTable === 'hm12') {
      this.setSelectedCloudyModel('c17-fg11');
    }
    this.unsubSettings = settingsStore.subscribe((settings, changed) => {
      if (changed.has('lsfMode')) {
        const st = store.get();
        this.lastLsfKey = this.buildLsfKey(st);
        const hasTabulatedUvLsf =
          Boolean(st.spectraControls.uvLsf) && settings.lsfMode !== 'none';
        if (this.lastSource === 'rust-local' && !hasTabulatedUvLsf) {
          this.reconvolveSpectra(st);
          this.syncInspector();
          this.draw();
        } else {
          void this.castRay();
        }
      }
      if (changed.has('velocityFrame')) {
        this.syncInspector();
        this.syncCaliperBadge();
        this.syncProvenance(store.get());
        this.draw();
      }
      if (changed.has('ionizationTable')) {
        const mapped =
          settings.ionizationTable === 'fg20'
            ? 'c23-fg20'
            : settings.ionizationTable === 'hm12'
              ? 'c17-fg11'
              : null;
        if (mapped && this.setSelectedCloudyModel(mapped)) {
          void this.castRay();
        }
        this.syncProvenance(store.get());
      } else if (changed.has('cosmologyPreset')) {
        this.syncProvenance(store.get());
      }
    });
    window.addEventListener('message', this.onWindowMessageBound);
    window.addEventListener('cgs:select-sightline', this.onSelectSightlineBound);
    window.addEventListener('cgs:step-sightline', this.onStepSightlineBound);
    window.addEventListener('cgs:zoom-step-ion', this.onZoomStepIonBound);
    const initState = store.get();
    const workspaceVisible = !opts?.deferInitialCast;
    const layoutVisible = initState.layoutMode !== '3d' && initState.uiMode !== 'explorer';
    this.paneVisible = workspaceVisible;
    if (!workspaceVisible || !layoutVisible) {
      this.pendingInitialCast = true;
    } else {
      void this.castRay();
    }

    this.unsubStore = store.subscribe((state, changed) => {
      this.syncControls(state);
      if (changed.has('uiMode')) {
        this.syncPhysicalIntuition(state.uiMode);
      }
      if (changed.has('layoutMode') || changed.has('uiMode')) {
        const layoutVisible = state.layoutMode !== '3d' && state.uiMode !== 'explorer';
        if (layoutVisible && this.paneVisible && this.pendingInitialCast) {
          this.pendingInitialCast = false;
          void this.castRay();
        }
      }
      const nextKey = this.buildCastKey(state);
      const nextLsfKey = this.buildLsfKey(state);
      const lsfChanged = nextLsfKey !== this.lastLsfKey;
      this.lastLsfKey = nextLsfKey;
      const hasTabulatedUvLsf =
        Boolean(state.spectraControls.uvLsf) && settingsStore.get().lsfMode !== 'none';
      // Server spectra carry flux_true, so R and S/N changes skip the raycast only when Gaussian/bypass LSF is active.
      // When tabulated COS UV LSF is selected, re-cast on the server so tabulated LSF wings are preserved.
      const reconvolve = lsfChanged && this.lastSource === 'rust-local' && !hasTabulatedUvLsf;
      const needsCast =
        changed.has('activeObject') ||
        changed.has('engineMode') ||
        nextKey !== this.lastCastKey ||
        (lsfChanged && !reconvolve);

      if (changed.has('activeObject') || changed.has('engineMode')) {
        const isLocal =
          state.engineMode === 'rust-local' ||
          Boolean(state.activeObject.hdf5Path) ||
          state.activeObject.id.startsWith('native-');
        this.lastLosProfile = null;
        if (!isLocal || changed.has('activeObject')) {
          this.analysisView?.setLosProfile(null);
        }
      }

      if (changed.has('activeObject')) {
        if (Number.isFinite(state.activeObject.redshift)) {
          setObservedRedshift(state.activeObject.redshift);
        }
        if (this.externalSalsaMode === 'spectra_only') {
          this.externalSalsaPayload = null;
          this.externalSalsaMode = null;
          this.syncSalsaBanner();
        }
        this.activeHosted = null;
        this.localSurveyAbort?.abort();
        this.localSurveyAbort = null;
        this.localSurveyBusy = false;
        this.localSurveyObjectId = null;
        this.localSurveyEntries = [];
        this.localSurveyElapsedMs = null;
        this.setLocalSurveyMenuOpen(false);
        this.finderCatalogEntries = [];
        this.finderCatalogObjectId = state.activeObject.id;
        this.resetSightlineFinderFilter({ silent: true });
        if (this.sightlineFinderOpen) {
          this.closeSightlineFinder({ silent: true });
        }
        this.syncProvenance(state);
        this.syncComparisonUi();
        this.syncEmissionSbStrip(state);
      }

      if (changed.has('activeField')) {
        const fieldKey = state.activeField.toLowerCase();
        const match = this.spectra.find(
          (spec) => this.getIonSpeciesKey(spec).toLowerCase() === fieldKey,
        );
        if (match && this.selectedIonId !== match.ionId) {
          this.setSelectedIonId(match.ionId);
          this.syncSelectedHighlight();
          this.syncInspector();
          this.draw();
        }
      }

      if (changed.has('colorblindSafe')) {
        this.syncInspector();
        this.draw();
      }

      if (reconvolve && !needsCast) {
        this.reconvolveSpectra(state);
        this.refreshZoomModal(state);
      }

      if (needsCast) {
        if (this.externalSalsaMode === 'spectra_only' && !changed.has('activeObject') && !changed.has('ray')) {
          this.lastCastKey = nextKey;
          this.clampCaliperToWindow(state.spectraControls.velWindow);
          this.syncProvenance(state);
          this.syncInspector();
          this.draw();
        } else {
          if (this.externalSalsaMode === 'spectra_only' && changed.has('ray')) {
            this.externalSalsaPayload = null;
            this.externalSalsaMode = null;
            this.syncSalsaBanner();
          }
          this.lastCastKey = nextKey;
          this.clampCaliperToWindow(state.spectraControls.velWindow);
          this.syncAnalysisView(state);
          this.scheduleCast();
        }
      } else if (changed.has('spectraControls') || changed.has('theme') || changed.has('ray')) {
        this.clampCaliperToWindow(state.spectraControls.velWindow);
        this.syncProvenance(state);
        this.syncComparisonUi();
        this.syncInspector();
        this.syncDetectabilityIonRail();
        if (changed.has('theme')) {
          this.syncEmissionSbStrip(state);
        }
        this.syncAnalysisView(state);
        if (this.hoverVel === null) {
          this.syncSelectedHighlight();
        }
        this.draw();
      }
    });
  }

  setPaneVisible(visible: boolean): void {
    this.paneVisible = visible;
    const st = store.get();
    if (visible && this.pendingInitialCast && st.layoutMode !== '3d' && st.uiMode !== 'explorer') {
      this.pendingInitialCast = false;
      void this.castRay();
    }
  }

  getSelectedCloudyModel(): CloudyModelId {
    return this.analysisView ? this.analysisView.getSelectedCloudyModel() : this.selectedCloudyModel;
  }

  setSelectedCloudyModel(model: CloudyModelId): boolean {
    const changed = this.selectedCloudyModel !== model;
    this.selectedCloudyModel = model;
    if (this.analysisView) {
      return this.analysisView.setSelectedCloudyModel(model);
    }
    return changed;
  }

  async ensureAnalysisViewLoaded(): Promise<AnalysisView> {
    if (this.analysisView) return this.analysisView;
    if (!this.analysisViewPromise) {
      this.analysisViewPromise = import('./AnalysisView')
        .then(({ AnalysisView }) => {
          const av = new AnalysisView({
            onSelectSightline: (pt) => this.handleAnalysisSightlineSelect(pt),
            onCloudyModelChange: (model) => {
              this.selectedCloudyModel = model;
              if (modelChangeRecasts(this.lastSource)) this.scheduleCast();
            },
          });
          av.setSelectedCloudyModel(this.selectedCloudyModel);
          av.el.style.position = 'absolute';
          av.el.style.inset = '0';
          av.setVisible(this.viewMode === 'analysis');
          this.canvasWrap.appendChild(av.el);
          if (this.pendingAnalysisIonId) {
            av.setSelectedIon(this.pendingAnalysisIonId);
            this.pendingAnalysisIonId = null;
          }
          if (this.pendingAnalysisLocalSurvey) {
            av.setLocalSurveyCatalog(
              this.pendingAnalysisLocalSurvey.objectId,
              this.pendingAnalysisLocalSurvey.catalog,
              this.pendingAnalysisLocalSurvey.meta,
            );
            this.pendingAnalysisLocalSurvey = null;
          }
          if (this.pendingAnalysisHydrateRef) {
            av.hydrateCatalogForRef(
              this.pendingAnalysisHydrateRef.ref,
              this.pendingAnalysisHydrateRef.obj,
            );
            this.pendingAnalysisHydrateRef = null;
          }
          if (this.lastLosProfile) {
            av.setLosProfile(this.lastLosProfile);
          }
          this.analysisView = av;
          this.syncAnalysisView(store.get());
          return av;
        })
        .catch((err) => {
          this.analysisViewPromise = null;
          throw err;
        });
    }
    return this.analysisViewPromise;
  }

  getAnalysisView(): AnalysisView | null {
    return this.analysisView;
  }

  setAnalysisSelectedIon(ionId: string): void {
    if (this.analysisView) {
      this.analysisView.setSelectedIon(ionId);
    } else {
      this.pendingAnalysisIonId = ionId;
    }
  }

  getActiveAnalysisCatalogEntries(): HostedSightlineEntry[] {
    if (this.analysisView) {
      return this.analysisView.getActiveCatalogEntries();
    }
    return this.finderCatalogEntries;
  }

  renderAnalysisExportCanvas(themeOverride?: 'dark' | 'light'): HTMLCanvasElement | null {
    return this.analysisView ? this.analysisView.renderExportCanvas(themeOverride) : null;
  }

  getAnalysisCatalogExportRows(): Array<Record<string, string | number>> {
    return this.analysisView ? this.analysisView.getCatalogExportRows() : [];
  }

  hydrateAnalysisCatalogForRef(ref: PinnedComparisonRef, obj: CosmicObject): void {
    if (this.analysisView) {
      this.analysisView.hydrateCatalogForRef(ref, obj);
    } else {
      this.pendingAnalysisHydrateRef = { ref, obj };
    }
  }

  pinAnalysisReference(): PinnedComparisonRef | null {
    return this.analysisView ? this.analysisView.pinCurrentAsReference() : null;
  }

  setAnalysisLosProfile(profile: LosProfileSample[] | null): void {
    this.lastLosProfile = profile;
    this.analysisView?.setLosProfile(profile);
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
    this.caliperDrag = null;
    this.suppressNextCanvasClick = false;
    this.cancelPendingStackClick();
    syncRovingTablistState(
      Array.from(this.el.querySelectorAll<HTMLButtonElement>('[data-spectra-view]')),
      (btn) => btn.dataset.spectraView === next,
    );
    this.hoverIonIdx = null;
    this.hoverVel = null;
    this.hoverReadout?.classList.remove('visible');
    this.syncCaliperBadge();
    this.syncSelectedHighlight();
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

  private setSelectedIonId(ionId: string | null): void {
    this.selectedIonId = ionId;
    this.notifyIonFocusChange(ionId);
  }

  private notifyIonFocusChange(ionId: string | null): void {
    this.manualIntuitionCardId = null;
    this.syncPhysicalIntuition(store.get().uiMode);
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
    if (this.zoomModal?.isOpen()) return;
    if (e.key === 'Escape' && e.defaultPrevented) return;
    if (e.key === 'Escape' && this.salsaInfoPopoverEl && !this.salsaInfoPopoverEl.hidden) {
      if (hasOpenModalOverlay(this.salsaInfoPopoverEl)) return;
      consumeEscapeEvent(e);
      this.salsaInfoPopoverEl.hidden = true;
      this.salsaInfoBtn?.setAttribute('aria-expanded', 'false');
      this.salsaInfoBtn?.focus();
      return;
    }
    if (this.sightlineFinderOpen) {
      if (e.key === 'Escape') {
        if (hasOpenModalOverlay(this.sightlineFinderPopover)) return;
        consumeEscapeEvent(e);
        this.closeSightlineFinder();
        return;
      }
      const activeEl = document.activeElement as HTMLElement | null;
      const inSelect = activeEl?.tagName === 'SELECT';
      const inNumber =
        activeEl?.tagName === 'INPUT' &&
        ((activeEl as HTMLInputElement).type === 'number' ||
          (activeEl as HTMLInputElement).type === 'range');
      if (!inSelect && !inNumber && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
        if (this.finderMatches.length > 0) {
          e.preventDefault();
          e.stopPropagation();
          const delta = e.key === 'ArrowDown' ? 1 : -1;
          this.finderCursorIndex =
            (this.finderCursorIndex + delta + this.finderMatches.length) % this.finderMatches.length;
          this.syncFinderCursorRow();
        }
        return;
      }
      if (e.key === 'Enter' && !inSelect) {
        const insideFinder =
          !activeEl ||
          activeEl === document.body ||
          this.sightlineFinderPopover.contains(activeEl) ||
          activeEl === this.sightlineIndexEl;
        const onButton =
          activeEl?.tagName === 'BUTTON' &&
          !activeEl.classList.contains('sf-row') &&
          activeEl !== this.sightlineIndexEl;
        if (insideFinder && !onButton && this.finderMatches.length > 0) {
          const row = this.finderMatches[this.finderCursorIndex] ?? this.finderMatches[0];
          if (row) {
            e.preventDefault();
            e.stopPropagation();
            this.selectFinderRow(row);
          }
        }
        return;
      }
      return;
    }
    if (e.key === 'Escape') {
      if (e.defaultPrevented || hasOpenModalOverlay()) return;
      if (this.controlsOpen) {
        consumeEscapeEvent(e);
        this.setControlsOpen(false);
      } else if (this.xcorrPinned) {
        consumeEscapeEvent(e);
        this.xcorrPinned = false;
        this.syncXcorrPopoverVisibility();
      } else if (this.velocityBrushDrag) {
        consumeEscapeEvent(e);
        this.velocityBrushDrag = null;
        this.draw();
      } else if (this.viewMode === 'spectra' && this.spectraLayoutMode === 'stack' && this.caliperRange) {
        consumeEscapeEvent(e);
        this.clearCaliper();
      } else if (selectionStore.hasActiveSubsets() || velocityBrushStore.get().active) {
        consumeEscapeEvent(e);
        velocityBrushStore.clear();
        this.syncSelectedHighlight();
        this.draw();
      } else if (this.selectedIonId) {
        consumeEscapeEvent(e);
        this.setSelectedIonId(null);
        this.syncInspector();
        this.syncDetectabilityIonSelection();
        this.syncSelectedHighlight();
        this.draw();
      }
      return;
    }
    if (
      e.shiftKey &&
      !e.ctrlKey &&
      !e.metaKey &&
      !e.altKey &&
      (e.key === 'C' || e.key === 'c') &&
      this.viewMode === 'spectra'
    ) {
      const target = e.target as HTMLElement | null;
      const inEditable =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable);
      const isVisibleElement = (el: HTMLElement): boolean => {
        if (!el.isConnected || el.hidden) return false;
        if (el.closest('[hidden]')) return false;
        if (el.getAttribute('aria-hidden') === 'true' || el.closest('[aria-hidden="true"]')) {
          return false;
        }
        const style = window.getComputedStyle(el);
        if (style.display === 'none' || style.visibility === 'hidden') return false;
        return el.getClientRects().length > 0;
      };
      const hasOpenModalBackdrop = Array.from(
        document.querySelectorAll<HTMLElement>(
          '.modal-backdrop.open, .vo-backdrop.open, .ion-zoom-backdrop.open, .palette-backdrop.open',
        ),
      ).some(isVisibleElement);
      const hasOpenAriaModal = Array.from(
        document.querySelectorAll<HTMLElement>('[role="dialog"][aria-modal="true"]'),
      ).some(isVisibleElement);
      const modalOpen =
        hasOpenModalBackdrop || hasOpenAriaModal || Boolean(target?.closest('[role="dialog"]'));
      const isVisible = isVisibleElement(this.el);
      if (!inEditable && !modalOpen && isVisible) {
        e.preventDefault();
        this.toggleControlsBar();
      }
      return;
    }
  }

  public setControlsBarCollapsed(collapsed: boolean, persist = true): void {
    this.controlsBarCollapsed = Boolean(collapsed);
    if (persist) {
      writeSpectraControlsCollapsed(this.controlsBarCollapsed);
    }
    if (this.controlsBarCollapsed && this.controlsOpen) {
      this.setControlsOpen(false);
    }
    this.syncControlsBarVisibility();
    requestAnimationFrame(() => this.resize());
  }

  public toggleControlsBar(): boolean {
    const next = !this.controlsBarCollapsed;
    uisfx.play('click');
    this.setControlsBarCollapsed(next, true);
    return next;
  }

  private syncControlsBarVisibility(): void {
    const isSpectra = this.viewMode === 'spectra';
    if (this.spectraContextRowEl) {
      this.spectraContextRowEl.hidden = !isSpectra || this.controlsBarCollapsed;
    }
    if (this.spectraToolbarEl) {
      this.spectraToolbarEl.dataset.controlsCollapsed = String(this.controlsBarCollapsed);
    }
    if (this.spectraBarToggleBtn) {
      this.spectraBarToggleBtn.hidden = !isSpectra;
      this.spectraBarToggleBtn.setAttribute('aria-expanded', String(!this.controlsBarCollapsed));
      this.spectraBarToggleBtn.setAttribute(
        'aria-label',
        this.controlsBarCollapsed ? 'Show spectra controls' : 'Hide spectra controls',
      );
      this.spectraBarToggleBtn.classList.toggle('is-collapsed', this.controlsBarCollapsed);
    }
    if (this.spectraBarToggleChevronEl) {
      this.spectraBarToggleChevronEl.textContent = this.controlsBarCollapsed ? '▾' : '▴';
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
      catalog: this.getActiveAnalysisCatalogEntries(),
      spectrum: this.spectra.length > 0 ? cloneIonSpectra(this.spectra) : null,
      pinnedAt: Date.now(),
      unit: bounds.unit,
      object: { ...obj },
    };
  }

  pinCurrentAsReference(): PinnedComparisonRef {
    const snapshot = this.getCurrentSpectrumSnapshot();
    setPinnedRef(snapshot);
    this.hydrateAnalysisCatalogForRef(snapshot, store.get().activeObject);
    return snapshot;
  }

  clearReference(): void {
    clearPinnedRef();
    if (this.externalSalsaMode === 'cutout_and_spectra') {
      this.externalSalsaPayload = null;
      this.externalSalsaMode = null;
      this.syncSalsaBanner();
    }
  }

  /**
   * Load an official IllustrisTNG SALSA synthetic spectrum into SpectraPane.
   * - `spectra_only`: renders the SALSA spectrum standalone without requiring a 3D cutout.
   * - `cutout_and_spectra`: pins the SALSA spectrum as comparison reference against CGS Voigt synthesis
   *   and registers any matched sightlines for 3D + spectral inspection.
   */
  async loadExternalSalsaSpectrum(
    payload: TngSpectrumPayload,
    opts?: {
      mode?: 'spectra_only' | 'cutout_and_spectra';
      sightlines?: TngSightlineEntry[];
    },
  ): Promise<void> {
    const tng = this.tngClientMod ?? (this.tngClientMod = await import('../lib/tngSpectraClient'));
    const mode = opts?.mode ?? 'spectra_only';
    const sightlines = opts?.sightlines ?? [];
    const converted = tng.salsaPayloadToIonSpectra(payload);
    this.externalSalsaPayload = payload;
    this.externalSalsaMode = mode;

    if (mode === 'spectra_only') {
      this.abortCtrl?.abort();
      if (converted.length > 0) {
        this.spectra = converted;
        this.setSelectedIonId(converted[0].ionId);
      }
      this.lastSource = 'rust-local';
      this.lastProvenance = sanitizeDots(tng.buildSalsaProvenanceLabel(payload));
      this.viewMode = 'spectra';
      const st = store.get();
      this.syncProvenance(st);
      this.syncControls(st);
      this.syncInspector();
      this.syncSalsaBanner();
      this.draw();
      return;
    }

    // cutout_and_spectra: pin SALSA spectrum as comparison reference against live CGS Voigt synthesis
    const pinned = tng.salsaPayloadToPinnedRef(payload, sightlines);
    setPinnedRef(pinned);
    setCompareMode('overlay');
    if (sightlines.length > 0) {
      const entries = tng.salsaSightlinesToHostedEntries(sightlines, {
        sim: payload.sim,
        config: payload.config,
        instrument: payload.instrument,
        ion: payload.ion,
      });
      this.localSurveyObjectId = store.get().activeObject.id;
      this.localSurveyEntries = entries;
      if (entries[0]) {
        const bounds = getPhysicalRayBounds(store.get().activeObject);
        const normB = Math.max(0, Math.min(0.95, entries[0].b_kpc / Math.max(1e-3, bounds.halfBox)));
        store.selectSightline(entries[0].id, {
          impactB: normB,
          azimuthDeg: entries[0].azimuth_deg ?? 0,
        });
      }
    }
    this.syncSalsaBanner();
    this.syncComparisonUi();
    this.draw();
  }

  clearExternalSalsaSpectrum(): void {
    const prevMode = this.externalSalsaMode;
    this.externalSalsaPayload = null;
    this.externalSalsaMode = null;
    this.syncSalsaBanner();
    if (prevMode === 'cutout_and_spectra') {
      clearPinnedRef();
      this.localSurveyEntries = [];
      this.localSurveyObjectId = null;
      this.onClearSalsaSightlines?.();
      this.syncProvenance(store.get());
    } else if (prevMode === 'spectra_only') {
      void this.castRay();
    }
  }

  loadImportedSpectrumTable(table: ParsedSpectrumTable): IonSpectrum {
    const spec = spectrumTableToIonSpectrum(table);
    this.abortCtrl?.abort();
    this.externalSalsaPayload = null;
    this.externalSalsaMode = null;
    this.spectra = [spec];
    this.setSelectedIonId(spec.ionId);
    this.lastSource = 'rust-local';
    this.lastProvenance = sanitizeDots(`Imported 1D table: ${table.filename} (${table.rowCount} samples)`);
    this.viewMode = 'spectra';
    const st = store.get();
    this.syncProvenance(st);
    this.syncControls(st);
    this.syncInspector();
    this.syncSalsaBanner();
    this.draw();
    return spec;
  }

  loadObservedArchiveSpectrum(payload: ObsArchiveSpectrumPayload): IonSpectrum {
    const raw = payload.spectrum;
    const n = Math.min(raw.velocity_kms.length, raw.flux.length);
    const velocity = new Float32Array(n);
    const flux = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      velocity[i] = Number.isFinite(raw.velocity_kms[i]) ? raw.velocity_kms[i] : 0;
      flux[i] = Number.isFinite(raw.flux[i]) ? raw.flux[i] : 1;
    }
    const band: SpectralBand =
      raw.band === 'EUV' || raw.band === 'X-ray' ? raw.band : 'UV';
    const spec: IonSpectrum = {
      ionId: raw.ion_id || `obs_${payload.target_id}`,
      label: sanitizeDots(raw.label || payload.name),
      band,
      wavelengthA: Number.isFinite(raw.wavelength_a) && raw.wavelength_a > 0 ? raw.wavelength_a : 1215.67,
      velocity,
      intrinsic: flux,
      noisy: new Float32Array(flux),
      voigtFit: new Float32Array(flux),
      logNTotal: 0,
      ewMilliA: Number.isFinite(raw.ew_milli_a) ? raw.ew_milli_a : 0,
      components: [],
    };
    this.abortCtrl?.abort();
    this.externalSalsaPayload = null;
    this.externalSalsaMode = null;
    this.spectra = [spec];
    this.setSelectedIonId(spec.ionId);
    this.lastSource = 'rust-local';
    const modeTag =
      payload.source_mode === 'live_archive'
        ? 'Live Archive'
        : payload.source_mode === 'disk_cache'
          ? 'Disk Cache'
          : 'Curated Archive';
    const resLabel =
      typeof payload.resolution_r === 'number' && Number.isFinite(payload.resolution_r)
        ? String(Math.round(payload.resolution_r))
        : '\u2014';
    this.lastProvenance = sanitizeDots(
      `${payload.name} | ${payload.instrument} R=${resLabel} | z=${safeFixed(payload.z_abs, 4)} | ${modeTag}`,
    );
    this.viewMode = 'spectra';
    const st = store.get();
    this.syncProvenance(st);
    this.syncControls(st);
    this.syncInspector();
    this.syncSalsaBanner();
    this.draw();
    return spec;
  }

  private syncSalsaBanner(): void {
    if (!this.salsaBannerEl) return;
    const payload = this.externalSalsaPayload;
    if (!payload) {
      this.salsaBannerEl.hidden = true;
      this.salsaInfoPopoverEl.hidden = true;
      this.salsaInfoBtn.setAttribute('aria-expanded', 'false');
      return;
    }
    this.salsaBannerEl.hidden = false;
    const rayPart =
      typeof payload.ray_index === 'number' && Number.isFinite(payload.ray_index)
        ? `Ray #${payload.ray_index}`
        : 'Ray';
    const bPart =
      payload.cutout_geometry && Number.isFinite(payload.cutout_geometry.b_kpc)
        ? ` | b=${payload.cutout_geometry.b_kpc.toFixed(1)} kpc`
        : '';
    this.salsaBannerTextEl.textContent = `${payload.sim} z=${payload.z_tag} | ${payload.instrument} | ${rayPart}${bPart}`;

    const firstLine = payload.lines[0];
    if (!firstLine) {
      this.salsaBannerMetricsEl.textContent = '';
      return;
    }
    const tng = this.tngClientMod;
    if (!tng) {
      this.salsaBannerMetricsEl.textContent = '';
      return;
    }
    const summary = tng.formatSalsaLineSummary(firstLine);
    if (this.externalSalsaMode === 'cutout_and_spectra') {
      const cgsMatch = tng.findMatchingCgsSpectrum(this.spectra, firstLine);
      if (cgsMatch && Number.isFinite(cgsMatch.logNTotal) && Number.isFinite(firstLine.log10_n_cm2)) {
        const delta = cgsMatch.logNTotal - firstLine.log10_n_cm2;
        const sign = delta >= 0 ? '+' : '';
        this.salsaBannerMetricsEl.textContent = `${summary.ionLabel}: SALSA log N=${summary.logNText} vs CGS=${cgsMatch.logNTotal.toFixed(2)} (d=${sign}${delta.toFixed(2)}) | EW=${summary.ewText}`;
        return;
      }
    }
    this.salsaBannerMetricsEl.textContent = `${summary.ionLabel}: log N=${summary.logNText} (${summary.nSource}) | EW=${summary.ewText} | dv90=${summary.dv90Text}`;
  }

  private buildSelectionEvalContext(): EvaluateContext {
    const st = store.get();
    const obj = st.activeObject;
    const toKpc = unitToKpcFactor(obj.unit);
    const boxSizeKpc = Number.isFinite(obj.boxSize) && obj.boxSize > 0 ? obj.boxSize * toKpc : 400;
    return {
      objectId: obj.id,
      scale: obj.scale,
      suite: obj.suite,
      boxSizeKpc,
      losParcels: buildLosParcelsFromProfile(this.lastLosProfile, boxSizeKpc),
      velWindowKms: st.spectraControls.velWindow,
      profilePixels: 201,
    };
  }

  private drawSubsetFluxOverlay(
    ctx: CanvasRenderingContext2D,
    overlay: SubsetFluxOverlaySeries,
    mapX: (v: number) => number,
    mapY: (f: number) => number,
    y1: number,
    plotX: number,
    plotY: number,
    plotW: number,
    plotH: number,
    isLight: boolean,
  ): void {
    const vels = overlay.velocity_kms;
    const flux = overlay.flux_subset;
    if (vels.length < 2 || flux.length !== vels.length) return;

    ctx.save();
    ctx.beginPath();
    ctx.rect(plotX, plotY, plotW, plotH);
    ctx.clip();

    // Shaded subset optical-depth contribution under continuum F = 1.0
    const strokeCol = resolveSubsetStrokeColor(overlay.color, isLight);
    ctx.fillStyle = strokeCol;
    ctx.globalAlpha = isLight ? 0.18 : 0.24;
    ctx.beginPath();
    ctx.moveTo(mapX(vels[0]), y1);
    for (let i = 0; i < vels.length; i++) {
      ctx.lineTo(mapX(vels[i]), mapY(Math.min(1.0, flux[i])));
    }
    ctx.lineTo(mapX(vels[vels.length - 1]), y1);
    ctx.closePath();
    ctx.fill();

    // Crisp subset-isolated flux curve F_subset(v) = exp(-tau_subset(v))
    ctx.globalAlpha = isLight ? 0.96 : 0.96;
    ctx.strokeStyle = strokeCol;
    ctx.lineWidth = isLight ? 1.85 : 1.7;
    ctx.beginPath();
    for (let i = 0; i < vels.length; i++) {
      const px = mapX(vels[i]);
      const py = mapY(flux[i]);
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.stroke();
    ctx.restore();
  }

  private syncSubsetContribBadge(): void {
    if (!this.subsetContribBadgeEl) return;
    const st = selectionStore.get();
    const enabled = st.subsets.filter((s) => s.enabled);
    if (enabled.length === 0 || this.viewMode === 'analysis') {
      if (this.subsetContribStripEl) this.subsetContribStripEl.hidden = true;
      this.subsetContribBadgeEl.hidden = true;
      this.subsetContribBadgeEl.innerHTML = '';
      return;
    }

    const activeSub = enabled[enabled.length - 1];
    const brushState = velocityBrushStore.get();
    const hasExplicitLos =
      Boolean(this.lastLosProfile && this.lastLosProfile.length > 0) &&
      !st.evaluation?.los_is_reference;
    const labelTxt = formatSubsetBadgeLabel({
      activeSubsetName: activeSub.name,
      brushIonLabel: brushState.ionLabel,
      velocityWindow: brushState.velocityWindow,
      selectedIonId: this.selectedIonId,
      ionContributions: st.evaluation?.ion_contributions ?? [],
      massFraction: st.evaluation ? st.evaluation.combined.mass_fraction : null,
      hasExplicitLos,
    });

    const badgeCol = resolveSubsetStrokeColor(activeSub.color, store.get().theme === 'light');
    if (this.subsetContribStripEl) this.subsetContribStripEl.hidden = false;
    this.subsetContribBadgeEl.hidden = false;
    this.subsetContribBadgeEl.style.borderColor = badgeCol;
    const swatchEl = document.createElement('span');
    swatchEl.className = 'spectra-subset-swatch';
    swatchEl.style.backgroundColor = badgeCol;
    swatchEl.setAttribute('aria-hidden', 'true');

    const labelEl = document.createElement('span');
    labelEl.textContent = labelTxt;

    const clearBtn = document.createElement('button');
    clearBtn.type = 'button';
    clearBtn.className = 'spectra-subset-clear';
    clearBtn.setAttribute('data-subset-badge-clear', '');
    clearBtn.setAttribute('aria-label', 'Clear brushed subset');
    clearBtn.setAttribute('data-tip-title', 'Clear Brushed Subset');
    clearBtn.setAttribute('data-tip', 'Clear the active brushed velocity subset.');
    clearBtn.setAttribute('data-tip-shortcut', 'Esc');
    clearBtn.textContent = '×';

    this.subsetContribBadgeEl.replaceChildren(swatchEl, labelEl, clearBtn);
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
    this.comparePinBtn.setAttribute(
      'data-tip',
      ref
        ? `Replace pinned reference (${ref.label}) with current galaxy & sightline`
        : 'Pin current galaxy & sightline as comparison reference',
    );

    const hasActiveCompare = Boolean(ref && isSpectra);
    this.spectraContextRowEl?.classList.toggle('has-compare-ref', hasActiveCompare);

    if (hasActiveCompare && ref) {
      const shortLbl = formatShortCompareLabel(ref.label, undefined, 10);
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
      this.compareClearBtn.setAttribute(
        'data-tip',
        `Comparing against ${ref.label} (${ref.scale}${rayPart}) — click to clear`,
      );

      if (this.compareModesEl) {
        this.compareModesEl.hidden = false;
        this.compareModesSepEl.hidden = false;
        this.compareModesEl.querySelectorAll<HTMLButtonElement>('[data-compare-mode]').forEach((btn) => {
          const m = btn.dataset.compareMode as ComparisonViewMode;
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
    if (this.zoomModal?.isOpen()) return;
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

    const st = store.get();
    const entry =
      (nextIdx >= 0 ? this.finderCatalogEntries[nextIdx] : undefined) ??
      this.finderCatalogEntries.find((e) => e.id === nextSid) ??
      null;
    let rayPatch: Partial<StudioState['ray']> | undefined;
    let targetBKpc = this.activeHosted.bKpc;
    let targetAzDeg = this.activeHosted.azimuthDeg;
    let targetIncDeg = this.activeHosted.inclinationDeg;

    if (entry) {
      const bounds = getPhysicalRayBounds(st.activeObject);
      const bKpc = Number.isFinite(entry.b_kpc) ? entry.b_kpc : 0;
      const bPhys = bKpc / Math.max(1e-9, bounds.toKpc);
      const impactB = Math.max(0, Math.min(0.95, bPhys / Math.max(1e-6, bounds.halfBox)));
      targetBKpc = bKpc;
      targetAzDeg = deriveEntryAzimuthDeg(entry);
      targetIncDeg = deriveEntryInclinationDeg(entry);
      rayPatch = {
        impactB,
        azimuthDeg: targetAzDeg,
        inclinationDeg: targetIncDeg,
      };
    }

    uisfx.play('select');
    store.selectSightline(nextSid, rayPatch);

    if (opts?.dispatchEvent !== false) {
      window.dispatchEvent(
        new CustomEvent('cgs:select-sightline', {
          detail: {
            sid: nextSid,
            sightlineId: nextSid,
            index: nextIdx >= 0 ? nextIdx : this.activeHosted.sightlineIndex,
            catalogSize: n,
            objectId: st.activeObject.id,
            bKpc: targetBKpc,
            impactB: rayPatch?.impactB,
            azimuthDeg: targetAzDeg,
            inclinationDeg: targetIncDeg,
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
    const isLocalSurveyEntry =
      !isHostedObject &&
      this.localSurveyObjectId === st.activeObject.id &&
      this.localSurveyEntries.some((e) => e.id === pt.id);
    const isHostedEntry =
      isHostedObject &&
      pt.orientation !== 'custom' &&
      pt.orientation !== 'multi-ray' &&
      pt.orientation !== 'active' &&
      pt.id !== 'custom-ray' &&
      pt.id !== 'active-ray' &&
      !pt.id.startsWith('sample_');

    uisfx.play('select');
    if (isLocalSurveyEntry) {
      this.selectHostedSightline({ sid: pt.id }, { dispatchEvent: true });
    } else if (isHostedEntry) {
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
    if (this.isSightlineFilterActive()) {
      const matches = this.finderMatches;
      if (matches.length === 0) return;
      const curSid = this.activeHosted.sid;
      const pos = matches.findIndex((m) => m.id === curSid);
      let nextPos: number;
      if (pos >= 0) {
        nextPos = (pos + delta + matches.length) % matches.length;
      } else {
        nextPos = delta > 0 ? 0 : matches.length - 1;
      }
      const nextRow = matches[nextPos];
      if (nextRow) {
        this.finderCursorIndex = nextPos;
        this.selectHostedSightline({ sid: nextRow.id }, { dispatchEvent: true });
      }
      return;
    }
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

    let adjSids: string[] = [];
    if (this.isSightlineFilterActive() && this.finderMatches.length > 0) {
      const m = this.finderMatches;
      const pos = m.findIndex((row) => row.id === hosted.sid);
      const nextSid = m[pos >= 0 ? (pos + 1) % m.length : 0]?.id;
      const prevSid = m[pos >= 0 ? (pos - 1 + m.length) % m.length : m.length - 1]?.id;
      adjSids = Array.from(
        new Set([nextSid, prevSid].filter((sid): sid is string => Boolean(sid && sid !== hosted.sid))),
      );
    } else {
      const n = hosted.entryIds.length;
      const adjIndices = [
        (hosted.sightlineIndex + 1) % n,
        (hosted.sightlineIndex - 1 + n) % n,
      ];
      adjSids = Array.from(
        new Set(
          adjIndices
            .map((idx) => hosted.entryIds[idx])
            .filter((sid): sid is string => Boolean(sid && sid !== hosted.sid)),
        ),
      );
    }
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

  private ensureZoomModal(): Promise<IonZoomModal> {
    if (this.zoomModal) return Promise.resolve(this.zoomModal);
    if (!this.zoomModalPromise) {
      this.zoomModalPromise = import('./IonZoomModal')
        .then((mod) => {
          const inst = new mod.IonZoomModal();
          this.zoomModal = inst;
          return inst;
        })
        .catch((err) => {
          this.zoomModalPromise = null;
          throw err;
        });
    }
    return this.zoomModalPromise;
  }

  openActiveIonZoom(): boolean {
    const visible = this.getVisibleSpectra();
    const target =
      (this.selectedIonId ? visible.find((s) => s.ionId === this.selectedIonId) : undefined) ??
      visible[0] ??
      this.spectra[0] ??
      null;
    if (!target) return false;
    this.openIonZoom(target);
    return true;
  }

  openIonZoom(spec: IonSpectrum): void {
    this.zoomIonId = spec.ionId;
    this.setSelectedIonId(spec.ionId);
    this.syncInspector();
    this.syncDetectabilityIonSelection();
    this.syncSelectedHighlight();
    this.draw();

    const st = store.get();
    const payload = {
      spec,
      ionList: this.getZoomIonList(),
      hostedMeta: this.activeHosted,
      detailComponents: this.activeHosted?.componentsByIonId[spec.ionId] ?? null,
      state: st,
      sourceLabel: this.lastProvenance,
      provenanceCapsule: this.lastProvenanceCapsule,
      anomalies: this.lastAnomalies,
      onVoigtRefit: (ionId: string, updated: IonVoigtRefitPayload) =>
        this.applyLiveVoigtRefit(ionId, updated),
    };
    if (this.zoomModal) {
      this.zoomModal.open(payload);
    } else {
      void this.ensureZoomModal()
        .then((modal) => {
          modal.open(payload);
        })
        .catch((err) => {
          console.warn('Failed to load IonZoomModal', err);
        });
    }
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
      c.velWindow,
      c.uvLsf ?? '',
    ].join('|');
  }

  /** Active velocity frame scaling (1 + z in observed frame, 1 in rest frame). */
  private getVelocityFrameInfo(): {
    isObsFrame: boolean;
    zFrame: number;
    scale: number;
    vTag: string;
  } {
    const isObsFrame = settingsStore.get().velocityFrame === 'observed';
    const obsZ = getObservatoryState().zObs;
    const objZ = store.get().activeObject.redshift;
    const zFrame = isObsFrame
      ? (Number.isFinite(obsZ) ? obsZ : Number.isFinite(objZ) ? objZ : 0)
      : 0;
    const scale = isObsFrame ? 1 + zFrame : 1;
    return {
      isObsFrame,
      zFrame,
      scale,
      vTag: isObsFrame ? 'v_obs' : 'v',
    };
  }

  /** R and S/N only change the LSF and noise, which `reconvolveSpectra` redoes from flux_true (when Gaussian). */
  private buildLsfKey(st: StudioState): string {
    const c = st.spectraControls;
    return [c.rUV, c.rEUV, c.rXray, c.snr, c.uvLsf ?? '', settingsStore.get().lsfMode].join('|');
  }

  /** Re-convolve server spectra for the current R and S/N without another raycast. */
  private reconvolveSpectra(st: StudioState): void {
    const c = st.spectraControls;
    const bypassLsf = settingsStore.get().lsfMode === 'none';
    this.spectra = this.spectra.map((sp, i) => {
      const idx = serverIonIndex(sp.ionId);
      const r = bypassLsf ? 0 : bandResolvingPower(sp.band, c);
      return reconvolveServerSpectrum(sp, idx >= 0 ? idx : i, r, c.snr, this.lastNoiseSeed);
    });
    if (this.anomaliesDerived) this.lastAnomalies = this.deriveClientAnomalies(this.spectra);
  }

  private render(): void {
    const obsOptionsHtml = OBSERVATORY_PRESETS.map(
      (p) => `<option value="${p.id}">${p.name}</option>`,
    ).join('');
    const finderIonOptionsHtml = SIGHTLINE_FINDER_IONS.map(
      (ion) => `<option value="${ion.id}"${ion.id === 'OVI' ? ' selected' : ''}>${ion.label}</option>`,
    ).join('');
    const intuitionPillsHtml = SPECTRA_INTUITION_CARD_IDS.map((id) => {
      const card = getScienceExplainer(id);
      if (!card) return '';
      return `
        <button
          type="button"
          class="physical-intuition-pill"
          data-intuition-id="${escapeHtml(card.id)}"
          aria-pressed="false"
        >${escapeHtml(card.observable)}</button>
      `;
    }).join('');

    this.el.innerHTML = `
      <div class="spectra-toolbar">
        <div class="spectra-row-primary">
          <div class="segmented spectra-view-tabs cgs-swipe-pills" role="tablist" aria-label="Spectra view mode" data-slot="spectra-view-tablist">
            <button
              type="button"
              class="segmented-btn pane-tab active"
              role="tab"
              aria-selected="true"
              tabindex="0"
              data-view="spectra"
              data-tooltip="16-ion Voigt absorption profiles convolved with instrument LSF and photon noise"
              data-tip-title="Synthetic Absorption Spectra"
              data-tip="16-ion Voigt absorption profiles convolved with instrument LSF and photon noise."
              data-tip-physics="τ(v) = N σ₀ f λ₀ H(a, u)  |  Click any ion for high-res zoom"
            >${iconSvg('explainer', 12)}<span>Spectra</span></button>
            <button
              type="button"
              class="segmented-btn pane-tab"
              role="tab"
              aria-selected="false"
              tabindex="-1"
              data-view="detectability"
              data-tooltip="Compare sightline EW significance against HST/COS, HWO, XRISM, Athena X-IFU, and LEM"
              data-tip-title="Facility Detectability &amp; Sensitivity"
              data-tip="Compare sightline EW significance against HST/COS, HWO, XRISM, Athena X-IFU, and LEM."
              data-tip-physics="S/N_min(R) for 3σ &amp; 5σ detections across redshifted z_obs"
            >${iconSvg('scatter', 12)}<span>Detectability</span></button>
            <button
              type="button"
              class="segmented-btn pane-tab"
              role="tab"
              aria-selected="false"
              tabindex="-1"
              data-view="analysis"
              data-tooltip="Radial N(ion)(b), T–nₕ phase diagram, covering fractions, LOS profiles, and azimuthal bimodality"
              data-tip-title="CGM / ICM Statistical Analysis"
              data-tip="Radial N(ion)(b), T–nₕ phase diagram, covering fractions, LOS profiles, and azimuthal bimodality."
              data-tip-physics="CLOUDY c17.03 / FG20 approx.  |  Wilson 68% CI  |  Obs Crossmatch"
            >${iconSvg('compare', 12)}<span>Analysis</span></button>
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
                data-tip-title="Previous Sightline"
                data-tip-shortcut="["
                aria-label="Previous hosted sightline"
              >←</button>
              <button
                type="button"
                class="sightline-scrubber-index sightline-finder-trigger mono"
                data-slot="sightline-index"
                data-action="toggle-sightline-finder"
                aria-haspopup="dialog"
                aria-expanded="false"
                data-tip-title="Smart Sightline Finder"
                data-tip="Query and rank sightlines by Strong O VI, LLS/DLA, Multiphase, Outflow, or Disk geometry."
                data-tip-physics="Filter by ion log N [cm⁻²], impact b [kpc], &amp; azimuth Φ"
                data-tip-shortcut="⌘J"
              >Ray 1 / 1</button>
              <button
                type="button"
                data-action="next-sightline"
                data-tip-title="Next Sightline"
                data-tip-shortcut="]"
                aria-label="Next hosted sightline"
              >→</button>
              <span class="v-sep" aria-hidden="true"></span>
              <span
                class="sightline-scrubber-b mono"
                data-slot="sightline-b"
              >b = 69 kpc</span>
            </span>
            <span class="sightline-b-solo mono" data-slot="sightline-b-solo" hidden>b = 69 kpc</span>
            <div class="local-survey-wrap" data-slot="local-survey-wrap" hidden>
              <button
                type="button"
                class="mini-pill-btn local-survey-btn"
                data-action="cast-local-survey"
                data-slot="local-survey-btn"
                data-tip-title="Cast Local SALSA Sightline Survey"
                data-tip="Trace Rayon-parallel exact Voronoi rays across the loaded HDF5 snapshot for radial &amp; azimuthal statistics."
                data-tip-physics="36 / 64 / 100 exact SALSA Voronoi rays  |  16 ions"
              ><span data-slot="local-survey-label">Survey 64</span></button>
              <button
                type="button"
                class="mini-pill-btn local-survey-caret"
                data-action="toggle-local-survey-menu"
                data-slot="local-survey-caret"
                aria-haspopup="menu"
                aria-expanded="false"
                aria-label="Choose local survey ray count"
                data-tip-title="Survey Ray Count"
                data-tip="Choose 36 (Fast), 64 (Standard), or 100 (Dense) sightline rays."
              >▾</button>
              <div class="local-survey-menu" data-slot="local-survey-menu" role="menu" hidden>
                <button type="button" class="local-survey-opt" role="menuitem" data-survey-rays="36">36 rays <span class="mono">Fast</span></button>
                <button type="button" class="local-survey-opt active" role="menuitem" data-survey-rays="64">64 rays <span class="mono">Standard</span></button>
                <button type="button" class="local-survey-opt" role="menuitem" data-survey-rays="100">100 rays <span class="mono">Dense</span></button>
              </div>
            </div>
            <button
              type="button"
              class="mini-pill-btn"
              data-action="snap-hosted"
              data-slot="snap-hosted-btn"
              hidden
              data-tip-title="Return to Hosted Spectrum"
              data-tip="Return to real hosted THOR sightline spectrum."
              style="height:24px;font-size:11px;"
            >↩ Hosted</button>
            <button
              type="button"
              class="mini-pill-btn spectra-bar-toggle"
              data-action="toggle-spectra-controls-bar"
              data-slot="spectra-bar-toggle"
              aria-expanded="true"
              aria-controls="spectra-context-row"
              aria-label="Hide spectra controls"
              data-tooltip="Collapse or expand the secondary filter and instrument bar to maximize spectrum grid height"
              data-tip-title="Toggle Spectra Controls Bar"
              data-tip="Collapse or expand the secondary filter and instrument bar to maximize spectrum grid height."
              data-tip-shortcut="Shift+C"
            >${iconSvg('sliders', 12)}<span>Controls</span><span class="spectra-bar-toggle-chevron" data-slot="spectra-bar-toggle-chevron" aria-hidden="true">▴</span></button>
          </div>
        </div>

        <div
          class="sightline-finder-popover"
          data-slot="sightline-finder-popover"
          role="dialog"
          aria-label="Smart Sightline Finder"
          aria-hidden="true"
          tabindex="-1"
        >
          <div class="sf-header">
            <div class="sf-title-group">
              <span class="sf-title">Smart Sightline Finder</span>
              <kbd class="sf-kbd">⌘J</kbd>
            </div>
            <div class="sf-header-actions">
              <button
                type="button"
                class="mini-pill-btn sf-reset-btn"
                data-action="finder-reset"
                data-slot="sf-reset-btn"
                data-tip-title="Reset Sightline Filter"
                data-tip="Reset filter and restore all sightlines."
                hidden
              >Reset</button>
              <button
                type="button"
                class="icon-btn-flat"
                data-action="close-finder"
                data-tip-title="Close Sightline Finder"
                data-tip-shortcut="Esc"
                aria-label="Close Smart Sightline Finder"
              >×</button>
            </div>
          </div>

          <div class="sf-presets" role="group" aria-label="Scientific sightline presets">
            <button type="button" class="sf-preset-chip active" data-sf-preset="all">All</button>
            <button type="button" class="sf-preset-chip" data-sf-preset="strong-ovi" data-tip-title="Strong O VI" data-tip="log N(O VI) ≥ 14.5 cm⁻²">Strong O VI</button>
            <button type="button" class="sf-preset-chip" data-sf-preset="lls-dla" data-tip-title="LLS / DLA" data-tip="log N(H I) ≥ 17.2 cm⁻²">LLS / DLA</button>
            <button type="button" class="sf-preset-chip" data-sf-preset="multiphase" data-tip-title="Multiphase Sightlines" data-tip="log N(Mg II) ≥ 12.5 and log N(O VI) ≥ 14.0">Multiphase</button>
            <button type="button" class="sf-preset-chip" data-sf-preset="outflow" data-tip-title="Outflow Cone" data-tip="Folded minor-axis cone Φ ≥ 60°">Outflow (Φ ≥ 60°)</button>
            <button type="button" class="sf-preset-chip" data-sf-preset="disk" data-tip-title="Disk Plane" data-tip="Folded major-axis plane Φ ≤ 30°">Disk (Φ ≤ 30°)</button>
          </div>

          <div class="sf-controls">
            <label class="sf-field">
              <span class="sf-field-label">Ion</span>
              <select class="sf-select" data-slot="sf-ion" aria-label="Filter ion">
                ${finderIonOptionsHtml}
              </select>
            </label>

            <label class="sf-field">
              <span class="sf-field-label">min log N</span>
              <div class="sf-logn-wrap">
                <input
                  type="number"
                  class="sf-input mono"
                  data-slot="sf-min-logn"
                  min="8"
                  max="23"
                  step="0.1"
                  placeholder="Any"
                  aria-label="Minimum log column density"
                />
                <input
                  type="range"
                  class="sf-range"
                  data-slot="sf-min-logn-range"
                  min="10"
                  max="21"
                  step="0.1"
                  value="10"
                  aria-label="Minimum log column density slider"
                />
              </div>
            </label>

            <label class="sf-field">
              <span class="sf-field-label">max b [kpc]</span>
              <input
                type="number"
                class="sf-input mono"
                data-slot="sf-max-b"
                min="0"
                step="5"
                placeholder="Any"
                aria-label="Maximum impact parameter in kpc"
              />
            </label>

            <label class="sf-field">
              <span class="sf-field-label">Sort</span>
              <select class="sf-select" data-slot="sf-sort" aria-label="Sort matching sightlines">
                <option value="logN-desc">log N (high → low)</option>
                <option value="b-asc">b (inner → outer)</option>
                <option value="phi-desc">Φ (outflow → disk)</option>
                <option value="ray-id" selected>Ray ID</option>
              </select>
            </label>
          </div>

          <div class="sf-summary">
            <span class="sf-count mono" data-slot="sf-count">0 matching / 0 total</span>
            <span class="sf-active-summary mono" data-slot="sf-active-summary">↑↓ Enter to jump</span>
          </div>

          <div class="sf-table-wrap">
            <div class="sf-list-head mono" aria-hidden="true">
              <span>Ray ID</span>
              <span class="sf-col-num">b [kpc]</span>
              <span class="sf-col-num">Φ [deg]</span>
              <span class="sf-col-num" data-slot="sf-ion-col">log N (O VI)</span>
            </div>
            <div class="sf-list" data-slot="sf-list" role="listbox" aria-label="Matching sightlines"></div>
          </div>
        </div>

        <div class="spectra-row-context" id="spectra-context-row" data-slot="spectra-context-row">
          <div class="spectra-context-left">
            <div class="segmented" role="group" aria-label="Spectral band filter" data-slot="band-filter-group">
              <button
                class="segmented-btn"
                data-band="ALL"
                data-slot="all-band-btn"
                data-tip-title="All Spectral Bands"
                data-tip="Show all 12–16 ion transitions spanning cool UV, warm-hot EUV, and hot X-ray regimes."
              >All 12</button>
              <button
                class="segmented-btn"
                data-band="UV"
                data-tip-title="Rest-Frame UV Ions"
                data-tip="Filter to cool &amp; warm FUV/NUV absorption lines (H I, Mg II, Si II–IV, C II–IV, N V, O VI)."
                data-tip-physics="λ₀ ≈ 977–2796 Å  |  T ~ 10⁴–10⁵.⁵ K"
              >UV</button>
              <button
                class="segmented-btn"
                data-band="EUV"
                data-tip-title="Extreme-UV Transition Ions"
                data-tip="Filter to warm-hot EUV coronal transitions such as Ne VIII 770 Å and Mg X 610 Å."
                data-tip-physics="λ₀ ≈ 610–780 Å  |  T ~ 10⁵.⁸–10⁶.¹ K"
              >EUV</button>
              <button
                class="segmented-btn"
                data-band="X-ray"
                data-tip-title="Soft X-Ray Hot Halo Ions"
                data-tip="Filter to hot CGM/ICM resonant X-ray lines (O VII 21.6 Å, O VIII 18.97 Å, Fe XVII 15.01 Å)."
                data-tip-physics="λ₀ ≈ 1.85–21.6 Å  |  T ~ 10⁶.³–10⁷.⁵ K"
              >X-ray</button>
            </div>

            <div class="segmented spectra-layout-toggle" role="tablist" aria-label="Spectra layout mode" data-slot="spectra-layout-group">
              <button
                type="button"
                class="segmented-btn active"
                role="tab"
                aria-selected="true"
                tabindex="0"
                data-spectra-view="grid"
                data-tip-title="Multi-Ion Spectra Grid"
                data-tip="Display each ion transition in its own velocity panel with Voigt components and column density."
                data-tip-shortcut="V"
              >Grid</button>
              <button
                type="button"
                class="segmented-btn"
                role="tab"
                aria-selected="false"
                tabindex="-1"
                data-spectra-view="stack"
                data-tip-title="Aligned Velocity Stack &amp; Caliper"
                data-tip="Stack ions by ionization energy on a shared velocity axis. Drag to measure windowed EW &amp; ion ratios."
                data-tip-physics="Ordered low → high IP  |  Interactive [v(min), v(max)] caliper"
                data-tip-shortcut="V"
              >Stack</button>
            </div>

            <div class="spectra-popover-anchor">
              <button
                type="button"
                class="spectra-telemetry-pill"
                data-action="toggle-controls"
                aria-expanded="false"
                data-tip-title="Instrument LSF, S/N &amp; Ray Controls"
                data-tip="Adjust resolving power R (UV/EUV/X-ray), signal-to-noise S/N, velocity window, and sightline geometry."
                data-tip-physics="Δv_LSF = c / R  |  Gaussian photon noise 1/(S/N) per resolution element"
              >
                ${renderControlGlassIcon('spec-lsf', 18)}
                <span class="mono spectra-telemetry-content" data-slot="telemetry-pill"><span>R 18k</span><span class="v-sep" aria-hidden="true"></span><span>S/N 25</span></span>
                <span class="spectra-pill-caret" aria-hidden="true">▾</span>
              </button>

              <div class="spectra-controls-popover" data-slot="controls-popover" aria-hidden="true">
                <div class="spectra-popover-head">
                  <div>
                    <div class="spectra-popover-title">Instrument &amp; Display</div>
                    <div class="spectra-popover-sub mono" data-slot="source-badge">THOR / CLOUDY c17.03 (HF SSD)</div>
                  </div>
                  <button type="button" class="icon-btn-flat" data-action="close-controls" data-tip-title="Close Controls" data-tip-shortcut="Esc" aria-label="Close controls">×</button>
                </div>

                <div class="spectra-popover-section">
                  <div class="field-group-label">Spectrum Layers</div>
                  <div class="spectra-display-checks" role="group" aria-label="Spectrum display layers">
                    <button type="button" role="checkbox" aria-checked="true" class="spectra-layer-check" data-toggle="intrinsic" data-tip-title="Intrinsic Profile" data-tip="Toggle the intrinsic unconvolved absorption profile.">
                      <span class="check-box" aria-hidden="true">✓</span>
                      <span class="swatch swatch-intrinsic"></span>
                      <span>Intrinsic</span>
                    </button>
                    <button type="button" role="checkbox" aria-checked="true" class="spectra-layer-check" data-toggle="noise" data-tip-title="Photon Noise" data-tip="Toggle simulated Gaussian photon noise.">
                      <span class="check-box" aria-hidden="true">✓</span>
                      <span class="swatch swatch-noise"></span>
                      <span>Noise</span>
                    </button>
                    <button type="button" role="checkbox" aria-checked="true" class="spectra-layer-check" data-toggle="voigt" data-tip-title="Voigt Fit" data-tip="Toggle LSF-convolved Voigt profile fit.">
                      <span class="check-box" aria-hidden="true">✓</span>
                      ${renderControlGlassIcon('spec-voigt', 18)}
                      <span>Voigt</span>
                    </button>
                    <button type="button" role="checkbox" aria-checked="false" class="spectra-layer-check" data-action="toggle-explanations" data-tip-title="Physical Intuition" data-tip="Toggle Physical Intuition explanation cards.">
                      <span class="check-box" aria-hidden="true">✓</span>
                      <span>Show Explanations</span>
                    </button>
                  </div>
                </div>

                <div class="spectra-popover-section">
                  <div class="field-group-label" style="display:inline-flex;align-items:center;gap:5px;">${renderControlGlassIcon('spec-frame-rest', 18)}<span>Observatory &amp; Redshift</span></div>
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
                  <div class="obs-popover-row">
                    <select class="obs-select" data-spectra-uv-lsf aria-label="UV line spread function" data-tip-title="UV Line Spread Function" data-tip="Tabulated STScI COS LSFs (lifetime position 4) with non-Gaussian wings, applied to lines at 900–2150 Å.">
                      <option value="">Gaussian R</option>
                      <option value="cos_g130m_lp4">HST/COS G130M</option>
                      <option value="cos_g160m_lp4">HST/COS G160M</option>
                    </select>
                  </div>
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
                      <span class="slider-header"><span>S/N per res. elem.</span><span class="slider-val mono" data-val="snr">25</span></span>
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
              data-tip-title="Pin Reference Sightline"
              data-tip="Pin the current galaxy &amp; sightline to overlay, subtract (Δ Diff), or blink against another halo."
              data-tip-shortcut="P"
            >
              ${iconSvg('pin', 11)}
              <span>Pin Ref</span>
            </button>
            <button
              type="button"
              class="mini-pill-btn mono"
              data-spectra-compare-clear
              hidden
              data-tip-title="Clear Comparison Reference"
              data-tip="Remove the pinned reference overlay from Spectra and Analysis."
              data-tip-shortcut="P"
              style="display:none;max-width:138px;"
            >
              <span data-slot="spectra-compare-dot" aria-hidden="true" style="width:6px;height:6px;border-radius:50%;flex-shrink:0;"></span>
              <span data-slot="spectra-compare-pill-text" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">Ref: —</span>
              <span aria-hidden="true" style="opacity:0.85;font-weight:700;">×</span>
            </button>
            <span class="v-sep" data-spectra-compare-sep aria-hidden="true" hidden></span>
            <div
              class="spectra-compare-modes"
              data-spectra-compare-modes
              role="group"
              aria-label="Comparison display mode"
              hidden
            >
              <button type="button" class="spectra-compare-mode-btn active" data-compare-mode="overlay" aria-pressed="true" data-tip-title="Overlay Comparison" data-tip="Draw active and reference spectra together on identical velocity axes.">Overlay</button>
              <span class="v-sep" aria-hidden="true"></span>
              <button type="button" class="spectra-compare-mode-btn" data-compare-mode="diff" aria-pressed="false" data-tip-title="Differential Flux (Δ Diff)" data-tip="Plot residual F_active − F_ref with ±3σ photon-noise envelope." data-tip-physics="ΔF(v) = F_active(v) − F_ref(v)">Δ Diff</button>
              <span class="v-sep" aria-hidden="true"></span>
              <button type="button" class="spectra-compare-mode-btn" data-compare-mode="blink" aria-pressed="false" data-tip-title="Blink Comparison" data-tip="Rapidly alternate between Active and Reference spectra." data-tip-shortcut="B">Blink</button>
            </div>
            <button
              type="button"
              class="mini-pill-btn"
              data-spectra-copy-latex
              data-tip-title="Copy LaTeX Kinematics Table"
              data-tip="Copy an ApJ/MNRAS-ready 12-ion table with rest equivalent width, Δv₉₀, and apparent optical depth log N."
              data-tip-physics="W_r [mÅ]  |  Δv₉₀ [km/s]  |  log N_AOD [cm⁻²]"
            >LaTeX</button>
            <button
              class="mini-pill-btn"
              data-action="cast-now"
              data-tip-title="Cast Sightline Ray"
              data-tip="Re-integrate the 16-ion Voigt absorption spectrum along the active 3D sightline."
              data-tip-physics="SALSA Voronoi ray-trace + CLOUDY ion fractions"
              data-tip-shortcut="Space"
            >${renderControlGlassIcon('map-sightline', 18)}<span>Cast</span></button>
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

        <div class="spectra-subset-strip" data-slot="subset-contrib-strip" hidden>
          <div
            class="spectra-subset-badge mono"
            data-slot="subset-contrib-badge"
            hidden
            role="status"
            aria-live="polite"
          ></div>
        </div>
      </div>

      <div class="spectra-salsa-banner" data-slot="spectra-salsa-banner" hidden role="status" aria-live="polite">
        <div class="spectra-salsa-left">
          <span class="spectra-salsa-tag">IllustrisTNG SALSA</span>
          <span class="spectra-salsa-text mono" data-slot="spectra-salsa-text"></span>
          <div class="tng-info-wrap">
            <button
              type="button"
              class="tng-info-btn"
              data-action="spectra-salsa-info"
              aria-label="SALSA spectrum provenance details"
              aria-expanded="false"
            >i</button>
            <div class="tng-info-popover spectra-salsa-popover" data-slot="spectra-salsa-popover" hidden>
              Pre-computed IllustrisTNG SALSA synthetic absorption spectrum (Nelson et al. 2026). Wavelengths converted to rest-frame velocity; equivalent widths converted to rest-frame Angstroms.
            </div>
          </div>
        </div>
        <div class="spectra-salsa-right">
          <span class="spectra-salsa-metrics mono" data-slot="spectra-salsa-metrics"></span>
          <button
            type="button"
            class="mini-pill-btn spectra-salsa-clear"
            data-action="spectra-salsa-clear"
            data-tip-title="Clear SALSA Spectrum"
            data-tip="Clear SALSA spectrum and return to live CGS synthesis."
          >Clear</button>
        </div>
      </div>

      <div class="beginner-callout spectra-beginner-callout" data-beginner-callout="spectra-intuition" role="note" aria-label="Beginner scientific intuition">
        <span class="beginner-callout-badge">Intuition</span>
        <span class="beginner-callout-text">Dips in normalized flux trace intervening halo gas absorbing background quasar light; velocity v = 0 km/s marks the host galaxy systemic frame.</span>
      </div>

      <section
        class="physical-intuition-strip physical-intuition-strip--compact"
        data-slot="physical-intuition-strip"
        aria-label="Physical Intuition"
        hidden
      >
        <button
          type="button"
          class="physical-intuition-head"
          data-action="toggle-intuition-collapse"
          aria-expanded="true"
          aria-controls="spectra-intuition-body"
        >
          <span class="physical-intuition-kicker">Physical Intuition</span>
          <span class="physical-intuition-observable" data-slot="intuition-observable">Voigt b-parameter &amp; log N</span>
          <span class="physical-intuition-regime" data-slot="intuition-regime">Absorption line fitting</span>
          <span class="physical-intuition-chevron" aria-hidden="true"></span>
        </button>
        <div id="spectra-intuition-body" class="physical-intuition-body" data-slot="intuition-body">
          <p class="physical-intuition-text" data-slot="intuition-text"></p>
          <div class="physical-intuition-pills" data-slot="intuition-pills" role="group" aria-label="Spectra observables">
            ${intuitionPillsHtml}
          </div>
        </div>
      </section>

      <div class="spectra-canvas-wrap" data-slot="canvas-wrap">
        <canvas
          class="spectra-canvas"
          data-slot="canvas"
          tabindex="0"
          role="application"
          aria-label="Absorption spectra velocity canvas. Use Left and Right arrow keys to probe velocity, Shift plus Arrows for fine steps, Enter to inspect ion."
        ></canvas>
        <div class="spectra-retry-bar" data-spectra-retry-bar role="alert" hidden>
          <span data-slot="spectra-retry-msg">Unable to refresh sightline spectra.</span>
          <button type="button" class="mini-pill-btn" data-spectra-retry>Retry</button>
        </div>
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
        <div
          class="spectra-caliper-badge mono"
          data-caliper-readout
          hidden
          role="status"
          aria-live="polite"
        >
          <span class="spectra-caliper-dot" aria-hidden="true"></span>
          <span class="spectra-caliper-text" data-slot="caliper-text">Caliper [-120, +120] km/s</span>
          <span
            class="spectra-caliper-ratios mono"
            data-caliper-ratios
            hidden
          ></span>
          <button
            type="button"
            class="spectra-caliper-clear"
            data-action="clear-caliper"
            data-caliper-clear
            data-tip-title="Clear Velocity Caliper"
            data-tip="Clear velocity integration caliper (or double-click canvas)."
            data-tip-shortcut="Esc"
          >Clear</button>
          <button
            type="button"
            class="spectra-caliper-latex"
            data-caliper-latex
            data-tip-title="Copy Caliper LaTeX Table"
            data-tip="Copy windowed [v_min, v_max] 12-ion LaTeX table."
          >LaTeX</button>
        </div>
        <div
          class="spectra-xcorr-strip mono"
          data-xcorr-strip
          hidden
          role="region"
          aria-label="Multi-ion velocity cross-correlation"
        >
          <button
            type="button"
            class="spectra-xcorr-trigger"
            data-xcorr-trigger
            aria-expanded="false"
            data-tip-title="Velocity Cross-Correlation"
            data-tip="Inspect ξ(Δv) velocity cross-correlation curve."
          >
            <span class="spectra-xcorr-kicker">xcorr:</span>
            <span class="spectra-xcorr-pair" data-slot="xcorr-pair">OVI vs HI</span>
            <span class="spectra-xcorr-dv" data-slot="xcorr-dv">Δv 0 km/s</span>
            <span class="spectra-xcorr-r" data-slot="xcorr-r">r --</span>
          </button>
          <span class="spectra-xcorr-sep" aria-hidden="true"></span>
          <div class="spectra-xcorr-ref-group" data-slot="xcorr-ref-group" role="group" aria-label="Cross-correlation reference ion">
            <button type="button" class="spectra-xcorr-ref-btn active" data-xcorr-ref="HI" aria-pressed="true" data-tip-title="Reference Ion: HI" data-tip="Set H I as the cross-correlation reference ion.">HI</button>
            <button type="button" class="spectra-xcorr-ref-btn" data-xcorr-ref="MgII" aria-pressed="false" data-tip-title="Reference Ion: MgII" data-tip="Set Mg II as the cross-correlation reference ion.">MgII</button>
            <button type="button" class="spectra-xcorr-ref-btn" data-xcorr-ref="SiII" aria-pressed="false" data-tip-title="Reference Ion: SiII" data-tip="Set Si II as the cross-correlation reference ion.">SiII</button>
            <button type="button" class="spectra-xcorr-ref-btn" data-xcorr-ref="CIV" aria-pressed="false" data-tip-title="Reference Ion: CIV" data-tip="Set C IV as the cross-correlation reference ion.">CIV</button>
            <button type="button" class="spectra-xcorr-ref-btn" data-xcorr-ref="OVI" aria-pressed="false" data-tip-title="Reference Ion: OVI" data-tip="Set O VI as the cross-correlation reference ion.">OVI</button>
          </div>
        </div>
        <div
          class="spectra-xcorr-popover"
          data-xcorr-popover
          hidden
          role="dialog"
          aria-label="Velocity cross-correlation sparkline"
        >
          <div class="spectra-xcorr-popover-head">
            <span class="spectra-xcorr-popover-title" data-slot="xcorr-pop-title">ξ(Δv) OVI vs HI</span>
            <span class="spectra-xcorr-status" data-slot="xcorr-pop-status">Aligned</span>
          </div>
          <canvas class="spectra-xcorr-canvas" data-slot="xcorr-canvas" width="524" height="196"></canvas>
          <div class="spectra-xcorr-popover-meta" data-slot="xcorr-pop-meta"></div>
        </div>
        <div class="glass-pill spectra-hover-readout mono" data-slot="hover-readout"></div>
      </div>

      <div
        class="spectra-inspector-bar"
        data-slot="ion-inspector"
        role="region"
        aria-label="Selected ion Voigt inspection"
        hidden
      ></div>

      <div
        class="detect-emission-sb-strip"
        data-emission-sb-strip
        data-emission-loaded="false"
        role="region"
        aria-label="CLOUDY c17.03 Emission Surface Brightness"
        hidden
      ></div>

      <div
        class="spectra-mm-strip mono"
        data-multimessenger-strip
        data-tip-title="Multi-Messenger LOS Integrals (FRB &amp; SZ)"
        data-tip="Line-of-sight Dispersion Measure, Faraday Rotation Measure, thermal SZ Compton-y, and kinetic SZ ΔT."
        data-tip-physics="DM = ∫ nₑ dl  |  RM ∝ ∫ nₑ B∥ dl  |  y = (σT / mₑ c²) ∫ Pₑ dl"
        data-tip-placement="top"
        role="region"
        aria-label="Multi-Messenger LOS Integrals (FRB DM, Faraday RM, tSZ, kSZ)"
        hidden
      ></div>

      <div
        class="spectra-mm-strip spectra-abs-strip mono"
        data-absorber-strip
        data-tip-title="SPICE absorbers"
        data-tip="SALSA SPICE: 80% column cuts, 10 km/s merge. Click a chip to mark its velocity."
        data-tip-placement="top"
        role="region"
        aria-label="SPICE absorbers along the sightline"
        hidden
      ></div>

      <div class="spectra-footer-caption" data-provenance data-slot="provenance-bar">
        <div class="spectra-footer-left">
          <span class="spectra-footer-provenance" data-slot="provenance-badge">THOR / CLOUDY c17.03 (HF SSD)</span>
          <span class="v-sep" aria-hidden="true"></span>
          <span class="spectra-footer-detail mono" data-slot="provenance-detail">Loading hosted sightline…</span>
          <span class="spectra-anomaly-chip mono" data-spectra-anomaly-chip hidden></span>
        </div>
        <button
          type="button"
          class="spectra-explainer-link"
          data-action="open-explainer"
          data-tip-title="How Was This Spectrum Made?"
          data-tip="Interactive 5-case radiative-transfer walkthrough covering ISM, CGM, ICM, IGM, and SALSA Voronoi sightlines."
          data-tip-physics="Voronoi Ray → CLOUDY f(ion) → Voigt τ(v) → LSF Convolution"
          data-tip-placement="top"
          aria-label="How Was This Spectrum Made?"
        >
          <span>How it's made</span>
        </button>
      </div>
    `;

    this.canvasWrap = this.el.querySelector('[data-slot="canvas-wrap"]')!;
    this.canvas = this.el.querySelector('[data-slot="canvas"]')!;
    this.ctx = this.canvas.getContext('2d')!;
    this.hoverReadout = this.el.querySelector('[data-slot="hover-readout"]')!;
    this.caliperReadoutEl = this.el.querySelector('[data-caliper-readout]')!;
    this.caliperTextEl = this.el.querySelector('[data-slot="caliper-text"]')!;
    this.caliperRatiosEl = this.el.querySelector('[data-caliper-ratios]')!;
    this.caliperClearBtn = this.el.querySelector('[data-action="clear-caliper"]')!;
    this.caliperLatexBtn = this.el.querySelector('[data-caliper-latex]')!;
    this.subsetContribStripEl = this.el.querySelector('[data-slot="subset-contrib-strip"]')!;
    this.subsetContribBadgeEl = this.el.querySelector('[data-slot="subset-contrib-badge"]')!;
    this.subsetContribBadgeEl.addEventListener('click', (e) => {
      const clearBtn = (e.target as HTMLElement | null)?.closest('[data-subset-badge-clear]');
      if (clearBtn) {
        e.stopPropagation();
        uisfx.play('click');
        velocityBrushStore.clear();
        this.syncSelectedHighlight();
        this.draw();
      }
    });
    this.xcorrStripEl = this.el.querySelector('[data-xcorr-strip]')!;
    this.xcorrTriggerBtn = this.el.querySelector('[data-xcorr-trigger]')!;
    this.xcorrPairEl = this.el.querySelector('[data-slot="xcorr-pair"]')!;
    this.xcorrDvEl = this.el.querySelector('[data-slot="xcorr-dv"]')!;
    this.xcorrREl = this.el.querySelector('[data-slot="xcorr-r"]')!;
    this.xcorrRefGroupEl = this.el.querySelector('[data-slot="xcorr-ref-group"]')!;
    this.xcorrPopoverEl = this.el.querySelector('[data-xcorr-popover]')!;
    this.xcorrCanvasEl = this.el.querySelector('[data-slot="xcorr-canvas"]')!;
    this.xcorrPopoverTitleEl = this.el.querySelector('[data-slot="xcorr-pop-title"]')!;
    this.xcorrPopoverStatusEl = this.el.querySelector('[data-slot="xcorr-pop-status"]')!;
    this.xcorrPopoverMetaEl = this.el.querySelector('[data-slot="xcorr-pop-meta"]')!;

    this.xcorrStripEl.addEventListener('click', (e) => e.stopPropagation());
    this.xcorrPopoverEl.addEventListener('click', (e) => e.stopPropagation());

    const scheduleHoverClose = () => {
      if (this.xcorrHoverTimer !== null) window.clearTimeout(this.xcorrHoverTimer);
      this.xcorrHoverTimer = window.setTimeout(() => {
        this.xcorrHoverTimer = null;
        this.xcorrHovered = false;
        this.syncXcorrPopoverVisibility();
      }, 140);
    };
    const openHover = () => {
      if (this.xcorrHoverTimer !== null) {
        window.clearTimeout(this.xcorrHoverTimer);
        this.xcorrHoverTimer = null;
      }
      this.xcorrHovered = true;
      this.syncXcorrPopoverVisibility();
    };

    this.xcorrTriggerBtn.addEventListener('mouseenter', openHover);
    this.xcorrTriggerBtn.addEventListener('mouseleave', scheduleHoverClose);
    this.xcorrPopoverEl.addEventListener('mouseenter', openHover);
    this.xcorrPopoverEl.addEventListener('mouseleave', scheduleHoverClose);
    this.xcorrTriggerBtn.addEventListener('click', () => {
      uisfx.play('click');
      this.xcorrPinned = !this.xcorrPinned;
      this.syncXcorrPopoverVisibility();
    });

    this.xcorrRefGroupEl.querySelectorAll<HTMLButtonElement>('[data-xcorr-ref]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const sp = btn.dataset.xcorrRef;
        if (!sp || sp === this.xcorrRefSpecies) return;
        uisfx.play('select');
        this.xcorrRefSpecies = sp;
        this.xcorrLastKey = '';
        this.syncXcorrStrip();
      });
    });

    this.inspectorEl = this.el.querySelector('[data-slot="ion-inspector"]')!;
    this.sourceBadgeEl = this.el.querySelector('[data-slot="source-badge"]')!;
    this.provenanceFooterEl = this.el.querySelector('[data-slot="provenance-bar"]')!;
    this.provenanceBadgeEl = this.el.querySelector('[data-slot="provenance-badge"]')!;
    this.provenanceDetailEl = this.el.querySelector('[data-slot="provenance-detail"]')!;
    this.sightlineNavEl = this.el.querySelector('[data-slot="sightline-nav"]')!;
    this.sightlineIndexEl = this.el.querySelector<HTMLButtonElement>('[data-slot="sightline-index"]')!;
    this.sightlineBEl = this.el.querySelector('[data-slot="sightline-b"]')!;
    this.sightlineBSoloEl = this.el.querySelector('[data-slot="sightline-b-solo"]')!;
    this.sfPrevBtn = this.el.querySelector<HTMLButtonElement>('[data-action="prev-sightline"]')!;
    this.sfNextBtn = this.el.querySelector<HTMLButtonElement>('[data-action="next-sightline"]')!;
    this.sightlineFinderPopover = this.el.querySelector<HTMLElement>('[data-slot="sightline-finder-popover"]')!;
    this.sfIonSelect = this.el.querySelector<HTMLSelectElement>('[data-slot="sf-ion"]')!;
    this.sfMinLogNInput = this.el.querySelector<HTMLInputElement>('[data-slot="sf-min-logn"]')!;
    this.sfMinLogNRange = this.el.querySelector<HTMLInputElement>('[data-slot="sf-min-logn-range"]')!;
    this.sfMaxBInput = this.el.querySelector<HTMLInputElement>('[data-slot="sf-max-b"]')!;
    this.sfSortSelect = this.el.querySelector<HTMLSelectElement>('[data-slot="sf-sort"]')!;
    this.sfCountEl = this.el.querySelector<HTMLElement>('[data-slot="sf-count"]')!;
    this.sfActiveSummaryEl = this.el.querySelector<HTMLElement>('[data-slot="sf-active-summary"]')!;
    this.sfIonColHeadEl = this.el.querySelector<HTMLElement>('[data-slot="sf-ion-col"]')!;
    this.sfListEl = this.el.querySelector<HTMLElement>('[data-slot="sf-list"]')!;
    this.sfResetBtn = this.el.querySelector<HTMLButtonElement>('[data-slot="sf-reset-btn"]')!;
    this.localSurveyWrapEl = this.el.querySelector<HTMLElement>('[data-slot="local-survey-wrap"]')!;
    this.localSurveyBtn = this.el.querySelector<HTMLButtonElement>('[data-slot="local-survey-btn"]')!;
    this.localSurveyLabelEl = this.el.querySelector<HTMLElement>('[data-slot="local-survey-label"]')!;
    this.localSurveyCaretBtn = this.el.querySelector<HTMLButtonElement>('[data-slot="local-survey-caret"]')!;
    this.localSurveyMenuEl = this.el.querySelector<HTMLElement>('[data-slot="local-survey-menu"]')!;
    this.snapHostedBtn = this.el.querySelector('[data-slot="snap-hosted-btn"]')!;
    this.comparePinBtn = this.el.querySelector('[data-spectra-compare-pin]')!;
    this.compareClearBtn = this.el.querySelector('[data-spectra-compare-clear]')!;
    this.compareModesEl = this.el.querySelector('[data-spectra-compare-modes]')!;
    this.compareModesSepEl = this.el.querySelector('[data-spectra-compare-sep]')!;
    this.compareDotEl = this.el.querySelector('[data-slot="spectra-compare-dot"]')!;
    this.comparePillTextEl = this.el.querySelector('[data-slot="spectra-compare-pill-text"]')!;
    this.anomalyChipEl = this.el.querySelector('[data-spectra-anomaly-chip]')!;
    this.multiMessengerStripEl = this.el.querySelector('[data-multimessenger-strip]')!;
    this.absorberStripEl = this.el.querySelector('[data-absorber-strip]')!;
    // The chip row hides its scrollbar, so map a vertical mouse wheel to horizontal scroll.
    this.absorberStripEl.addEventListener(
      'wheel',
      (e) => {
        const row = (e.target as HTMLElement).closest<HTMLElement>('.spectra-mm-items');
        if (!row || Math.abs(e.deltaX) >= Math.abs(e.deltaY)) return;
        const before = row.scrollLeft;
        row.scrollLeft += e.deltaY;
        // At either end the page keeps the wheel, so the strip never traps vertical scroll.
        if (row.scrollLeft !== before) e.preventDefault();
      },
      { passive: false },
    );
    this.absorberStripEl.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-abs-idx]');
      const a = btn ? this.lastAbsorbers[Number(btn.dataset.absIdx)] : undefined;
      if (!a) return;
      const spec = this.spectra.find((s) => spectrumIonKey(s.ionId) === a.ion);
      window.dispatchEvent(
        new CustomEvent('cgs:highlight-velocity', {
          detail: {
            v_kms: a.vLosKms,
            ion: spec?.label ?? spacedIonName(a.ion),
            logN: a.logN,
            band: spec?.band,
            velWindow: store.get().spectraControls.velWindow,
            active: true,
          },
        }),
      );
    });
    this.retryBarEl = this.el.querySelector('[data-spectra-retry-bar]')!;
    this.retryMsgEl = this.el.querySelector('[data-slot="spectra-retry-msg"]')!;
    this.salsaBannerEl = this.el.querySelector('[data-slot="spectra-salsa-banner"]')!;
    this.salsaBannerTextEl = this.el.querySelector('[data-slot="spectra-salsa-text"]')!;
    this.salsaBannerMetricsEl = this.el.querySelector('[data-slot="spectra-salsa-metrics"]')!;
    this.salsaInfoBtn = this.el.querySelector('[data-action="spectra-salsa-info"]')!;
    this.salsaInfoPopoverEl = this.el.querySelector('[data-slot="spectra-salsa-popover"]')!;
    this.salsaClearBtn = this.el.querySelector('[data-action="spectra-salsa-clear"]')!;

    this.salsaInfoBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      uisfx.play('click');
      const nextHidden = !this.salsaInfoPopoverEl.hidden;
      this.salsaInfoPopoverEl.hidden = nextHidden;
      this.salsaInfoBtn.setAttribute('aria-expanded', String(!nextHidden));
    });

    this.salsaInfoPopoverEl.addEventListener('click', (e) => {
      e.stopPropagation();
    });

    this.salsaClearBtn.addEventListener('click', () => {
      uisfx.play('click');
      this.clearExternalSalsaSpectrum();
    });

    this.compareModesEl.querySelectorAll<HTMLButtonElement>('[data-compare-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode = btn.dataset.compareMode as ComparisonViewMode;
        if (mode === 'blink' && this.compareMode === 'blink') {
          toggleBlinkSide();
          uisfx.play('click');
        } else {
          setCompareMode(mode);
          uisfx.play('select');
        }
      });
    });

    this.el.querySelector<HTMLButtonElement>('[data-spectra-retry]')?.addEventListener('click', () => {
      this.retryBarEl.hidden = true;
      uisfx.play('ray');
      void this.castRay();
    });

    // Keyboard velocity-cursor probing when spectra canvas is focused (ArrowLeft/Right, Shift+Arrows, Enter)
    this.canvas.addEventListener('keydown', (e) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (this.viewMode !== 'spectra') return;
      const vWin = store.get().spectraControls.velWindow;
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault();
        e.stopPropagation();
        const step = e.shiftKey ? 5 : 20;
        const delta = e.key === 'ArrowLeft' ? -step : step;
        const nextVel = Math.max(-vWin, Math.min(vWin, (this.hoverVel ?? 0) + delta));
        this.hoverVel = nextVel;
        const visible = this.getVisibleSpectra();
        const activeIdx = this.selectedIonId
          ? Math.max(0, visible.findIndex((s) => s.ionId === this.selectedIonId))
          : 0;
        const activeSpec = visible[activeIdx] ?? null;
        this.hoverIonIdx = activeSpec ? activeIdx : null;
        if (activeSpec) {
          const vf = this.getVelocityFrameInfo();
          const vDisp = nextVel * vf.scale;
          this.hoverReadout.innerHTML = `<span>${escapeHtml(activeSpec.label)}</span><span class="v-sep" aria-hidden="true"></span><span>${vf.vTag} = ${vDisp >= 0 ? '+' : ''}${vDisp.toFixed(0)} km/s</span>`;
          this.hoverReadout.classList.add('visible');
          window.dispatchEvent(
            new CustomEvent('cgs:highlight-velocity', {
              detail: {
                v_kms: nextVel,
                ion: activeSpec.label,
                logN: activeSpec.logNTotal,
                ew_mA: activeSpec.ewMilliA,
                band: activeSpec.band,
                velWindow: vWin,
                active: true,
              },
            }),
          );
        }
        this.draw();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        const visible = this.getVisibleSpectra();
        const targetSpec =
          (this.selectedIonId ? visible.find((s) => s.ionId === this.selectedIonId) : null) ??
          visible[this.hoverIonIdx ?? 0] ??
          visible[0];
        if (targetSpec) {
          this.openIonZoom(targetSpec);
        }
      }
    });
    this.allBandBtn = this.el.querySelector('[data-slot="all-band-btn"]')!;
    this.bandFilterGroupEl = this.el.querySelector('[data-slot="band-filter-group"]')!;
    this.spectraLayoutGroupEl = this.el.querySelector('[data-slot="spectra-layout-group"]')!;
    this.spectraToolbarEl = this.el.querySelector('.spectra-toolbar')!;
    this.spectraContextRowEl = this.el.querySelector('[data-slot="spectra-context-row"]')!;
    this.spectraBarToggleBtn = this.el.querySelector('[data-slot="spectra-bar-toggle"]')!;
    this.spectraBarToggleChevronEl = this.el.querySelector('[data-slot="spectra-bar-toggle-chevron"]')!;
    this.controlsBarCollapsed = readSpectraControlsCollapsed();
    this.spectraBarToggleBtn.addEventListener('click', () => {
      this.toggleControlsBar();
    });
    this.syncControlsBarVisibility();
    this.telemetryPillEl = this.el.querySelector('[data-slot="telemetry-pill"]')!;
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
    this.emissionSbStripEl = this.el.querySelector('[data-emission-sb-strip]')!;
    this.spectraObsPresetSelect = this.el.querySelector('[data-spectra-obs-preset]')!;
    this.spectraObsRedshiftInput = this.el.querySelector('[data-spectra-obs-redshift]')!;
    this.spectraObsRedshiftValEl = this.el.querySelector('[data-spectra-obs-redshift-val]')!;
    this.spectraObsWindowEl = this.el.querySelector('[data-spectra-obs-window]')!;

    this.rUvInput = this.el.querySelector('[data-slider="rUV"]')!;
    this.uvLsfSelect = this.el.querySelector('[data-spectra-uv-lsf]')!;
    this.rEuvInput = this.el.querySelector('[data-slider="rEUV"]')!;
    this.rXrayInput = this.el.querySelector('[data-slider="rXray"]')!;
    this.snrInput = this.el.querySelector('[data-slider="snr"]')!;
    this.velInput = this.el.querySelector('[data-slider="velWindow"]')!;
    this.impactInput = this.el.querySelector('[data-slider="impactB"]')!;
    this.azInput = this.el.querySelector('[data-slider="azimuth"]')!;
    this.incInput = this.el.querySelector('[data-slider="inclination"]')!;

    this.intuitionStripEl = this.el.querySelector<HTMLElement>('[data-slot="physical-intuition-strip"]')!;
    this.intuitionBodyEl = this.el.querySelector<HTMLElement>('[data-slot="intuition-body"]')!;
    this.intuitionToggleBtn = this.el.querySelector<HTMLButtonElement>('[data-action="toggle-intuition-collapse"]')!;
    this.intuitionObservableEl = this.el.querySelector<HTMLElement>('[data-slot="intuition-observable"]')!;
    this.intuitionRegimeEl = this.el.querySelector<HTMLElement>('[data-slot="intuition-regime"]')!;
    this.intuitionTextEl = this.el.querySelector<HTMLElement>('[data-slot="intuition-text"]')!;
    this.intuitionPillsEl = this.el.querySelector<HTMLElement>('[data-slot="intuition-pills"]')!;
    this.showExplanationsBtn = this.el.querySelector<HTMLButtonElement>('[data-action="toggle-explanations"]');

    this.showExplanationsBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      uisfx.play('select');
      const uiMode = store.get().uiMode;
      toggleShowExplanationsPreference(uiMode);
      this.syncPhysicalIntuition(uiMode);
    });

    this.intuitionToggleBtn.addEventListener('click', () => {
      uisfx.play('click');
      this.intuitionCollapsed = !this.intuitionCollapsed;
      writeExplainerCollapsed('spectra', this.intuitionCollapsed);
      this.syncPhysicalIntuition(store.get().uiMode);
    });

    this.intuitionPillsEl.addEventListener('click', (e) => {
      const pill = (e.target as HTMLElement).closest<HTMLButtonElement>('.physical-intuition-pill');
      if (!pill) return;
      const nextId = pill.dataset.intuitionId ?? null;
      if (!nextId) return;
      uisfx.play('select');
      this.manualIntuitionCardId = nextId;
      this.syncPhysicalIntuition(store.get().uiMode);
    });

    this.bindEvents();
  }

  private syncPhysicalIntuition(uiMode: 'explorer' | 'research'): void {
    if (!this.intuitionStripEl) return;
    const showOverride = readShowExplanationsOverride();
    const visible = shouldDisplayPhysicalIntuition(uiMode, showOverride);
    this.intuitionStripEl.hidden = !visible;
    this.intuitionStripEl.classList.toggle('collapsed', this.intuitionCollapsed);
    this.intuitionBodyEl.hidden = this.intuitionCollapsed;
    this.intuitionToggleBtn.setAttribute('aria-expanded', String(!this.intuitionCollapsed));

    if (this.showExplanationsBtn) {
      this.showExplanationsBtn.setAttribute('aria-checked', String(visible));
    }

    const activeSpec = this.selectedIonId
      ? this.spectra.find((s) => s.ionId === this.selectedIonId) ?? null
      : null;
    const ionLookup = activeSpec ? this.getIonSpeciesKey(activeSpec) : this.selectedIonId;
    const card =
      (this.manualIntuitionCardId ? getScienceExplainer(this.manualIntuitionCardId) : null) ??
      getScienceExplainerForIon(ionLookup);

    this.intuitionObservableEl.textContent = card.observable;
    this.intuitionRegimeEl.textContent = card.regime;
    this.intuitionTextEl.textContent = card.intuition;

    const pills = this.intuitionPillsEl.querySelectorAll<HTMLButtonElement>('.physical-intuition-pill');
    for (const pill of pills) {
      const active = pill.dataset.intuitionId === card.id;
      pill.classList.toggle('active', active);
      pill.setAttribute('aria-pressed', String(active));
    }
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
            data-tip-title="${spec.label}"
            data-tip="λ_obs = ${lamObsStr} Å (${badgeText} for ${obsState.preset.name}), ${m.nSigma.toFixed(1)}σ — click to focus, double-click to zoom"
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
        this.setSelectedIonId(this.selectedIonId === spec.ionId ? null : spec.ionId);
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

  private renderEmissionSbStrip(
    cond: EmissionScaleConditions,
    data: CloudyEmissivitiesResult | null,
  ): void {
    if (!this.emissionSbStripEl) return;
    const z = normalizeEmissionRedshift(data?.redshift ?? cond.redshift);
    this.emissionSbStripEl.dataset.emissionScale = cond.scale;
    this.emissionSbStripEl.dataset.emissionRedshift = String(z);
    this.emissionSbStripEl.dataset.emissionLoaded = data ? 'true' : 'false';

    const chipsHtml = EMISSION_STRIP_LINES.map((spec) => {
      const entry =
        data?.linesById.get(spec.id.toLowerCase()) ??
        data?.linesByShort.get(spec.short.toLowerCase()) ??
        null;
      const logSb = entry ? entry.logSb : Number.NaN;
      const isFiniteVal = Number.isFinite(logSb);
      const isNegligible = Boolean(entry && entry.logEmissivity <= -59.5);
      const facility = entry?.referenceFacility || spec.facility;
      const limitLogSb = entry?.facilityLimitLogSb ?? spec.limitLogSb;
      const isDetectable =
        isFiniteVal &&
        !isNegligible &&
        (entry?.detectable !== undefined ? entry.detectable : logSb >= limitLogSb);
      const valText = !isFiniteVal ? '—' : isNegligible ? '< -30' : logSb.toFixed(1);
      const titleVal = !isFiniteVal
        ? 'loading'
        : isNegligible
          ? '< -30 (negligible)'
          : `${logSb.toFixed(2)} erg s⁻¹ cm⁻² arcsec⁻²`;
      const statusText = isDetectable
        ? `above ${facility} limit (${limitLogSb.toFixed(1)})`
        : `${facility} limit ${limitLogSb.toFixed(1)}`;
      const lineLabel = entry?.label || spec.short;
      const tooltip = `${lineLabel} (CLOUDY c17.03, ${cond.scale}: log nH=${cond.logNh}, log T=${cond.logT}, log Z=${cond.logZ}, L=${cond.pathKpc} kpc, z=${z.toFixed(2)}) | log₁₀ SB = ${titleVal} | ${statusText}`;

      return `
        <span
          class="emission-sb-chip${isDetectable ? ' is-detectable' : ''}"
          role="listitem"
          data-emission-chip="${spec.id}"
          data-emission-facility="${facility.replace(/"/g, '&quot;')}"
          data-detectable="${isDetectable ? 'true' : 'false'}"
          data-log-sb="${isFiniteVal ? logSb.toFixed(2) : ''}"
          data-tip-title="${escapeHtml(lineLabel)}"
          data-tip="${tooltip.replace(/"/g, '&quot;')}"
        >
          <span class="emission-sb-line">${spec.short}</span>
          <span class="emission-sb-val mono">${valText}</span>
        </span>
      `;
    }).join('');

    const metaTitle = `CLOUDY c17.03 uniform slab surface brightness with (1+z)⁻⁴ Tolman dimming (log₁₀ erg s⁻¹ cm⁻² arcsec⁻², ${cond.scale}: log nH=${cond.logNh}, log T=${cond.logT}, log Z=${cond.logZ}, L=${cond.pathKpc} kpc, z=${z.toFixed(2)})`;
    this.emissionSbStripEl.innerHTML = `
      <div class="emission-sb-meta">
        <span class="emission-sb-title" data-tip-title="CLOUDY Surface Brightness" data-tip="${metaTitle}">CLOUDY SB</span>
        <span class="v-sep" aria-hidden="true"></span>
        <span class="emission-sb-unit mono" data-tip-title="CLOUDY Surface Brightness" data-tip="${metaTitle}">log₁₀ erg s⁻¹ cm⁻² arcsec⁻²</span>
      </div>
      <div class="emission-sb-chips" role="list" aria-label="CLOUDY c17.03 emission line surface brightness">${chipsHtml}</div>
    `;
  }

  private syncEmissionSbStrip(state?: StudioState): void {
    if (!this.emissionSbStripEl) return;
    if (this.viewMode !== 'detectability') {
      this.emissionSbStripEl.hidden = true;
      return;
    }

    this.emissionSbStripEl.hidden = false;
    const st = state ?? store.get();
    const scale: ScaleId = st.activeObject?.scale ?? 'CGM';
    const baseCond = EMISSION_SCALE_CONDITIONS[scale] ?? EMISSION_SCALE_CONDITIONS.CGM;
    const redshift = resolveEmissionRedshift(st.activeObject?.redshift, getObservatoryState().zObs);
    const cond: EmissionScaleConditions = { ...baseCond, redshift };
    const cached = cloudyEmissivitiesCache.get(getEmissionConditionsCacheKey(cond)) ?? null;

    this.renderEmissionSbStrip(cond, cached);
    if (cached) return;

    const reqId = ++this.emissionSbReqId;
    void fetchCloudyEmissivitiesCached(cond).then((res) => {
      if (reqId !== this.emissionSbReqId || this.viewMode !== 'detectability') return;
      this.renderEmissionSbStrip(cond, res);
    });
  }

  private setControlsOpen(open: boolean): void {
    if (this.controlsOpen === open) return;
    if (open && this.sightlineFinderOpen) {
      this.closeSightlineFinder({ silent: true });
    }
    this.controlsOpen = open;
    this.controlsPopover.classList.toggle('open', open);
    this.controlsPopover.setAttribute('aria-hidden', String(!open));
    this.controlsBtn.classList.toggle('active', open);
    this.controlsBtn.setAttribute('aria-expanded', String(open));
    uisfx.play(open ? 'popover-open' : 'popover-close');
  }

  isSightlineFinderOpen(): boolean {
    return this.sightlineFinderOpen;
  }

  isIonZoomOpen(): boolean {
    return this.zoomModal?.isOpen() ?? false;
  }

  closeIonZoom(): void {
    this.zoomModal?.close();
  }

  getIonZoomElement(): HTMLElement | undefined {
    return this.zoomModal?.el;
  }

  isSightlineFilterActive(): boolean {
    return (
      this.finderPreset !== 'all' ||
      this.finderMinLogN !== null ||
      this.finderMaxBKpc !== null ||
      this.finderPhiMin !== null ||
      this.finderPhiMax !== null ||
      this.finderRequireMgII !== null
    );
  }

  openSightlineFinder(): void {
    if (this.sightlineFinderOpen) return;
    if (this.controlsOpen) this.setControlsOpen(false);
    this.sightlineFinderOpen = true;
    this.sightlineFinderPopover.classList.add('open');
    this.sightlineFinderPopover.setAttribute('aria-hidden', 'false');
    this.sightlineIndexEl.classList.add('active');
    this.sightlineIndexEl.setAttribute('aria-expanded', 'true');
    uisfx.play('popover-open');
    this.syncFinderControlsUi();
    this.recomputeSightlineFinder();
    void this.ensureFinderCatalogLoaded();
    requestAnimationFrame(() => {
      if (this.sightlineFinderOpen) {
        this.sightlineFinderPopover.focus({ preventScroll: true });
      }
    });
  }

  closeSightlineFinder(opts: { silent?: boolean } = {}): void {
    if (!this.sightlineFinderOpen) return;
    this.sightlineFinderOpen = false;
    this.sightlineFinderPopover.classList.remove('open');
    this.sightlineFinderPopover.setAttribute('aria-hidden', 'true');
    this.sightlineIndexEl.classList.remove('active');
    this.sightlineIndexEl.setAttribute('aria-expanded', 'false');
    if (!opts.silent) {
      uisfx.play('popover-close');
    }
  }

  toggleSightlineFinder(): void {
    if (this.sightlineFinderOpen) {
      this.closeSightlineFinder();
    } else {
      this.openSightlineFinder();
    }
  }

  private async ensureFinderCatalogLoaded(): Promise<void> {
    const st = store.get();
    const obj = st.activeObject;
    if (this.finderCatalogObjectId === obj.id && this.finderCatalogEntries.length > 0) {
      return;
    }
    let cat: Awaited<ReturnType<typeof fetchHostedCatalog>> = null;
    try {
      cat = await fetchHostedCatalog(obj);
    } catch {
      return;
    }
    if (!cat || store.get().activeObject.id !== obj.id) return;
    this.finderCatalogObjectId = obj.id;
    this.finderCatalogEntries = cat.entries;
    this.recomputeSightlineFinder();
    this.syncProvenance(store.get());
  }

  private applyFinderPreset(preset: SightlineFinderPreset): void {
    uisfx.play('select');
    if (preset === 'all') {
      this.resetSightlineFinderFilter({ silent: true });
      return;
    }
    this.finderPreset = preset;
    this.finderMaxBKpc = null;
    this.finderPhiMin = null;
    this.finderPhiMax = null;
    this.finderRequireMgII = null;

    if (preset === 'strong-ovi') {
      this.finderIon = 'OVI';
      this.finderMinLogN = 14.5;
      this.finderSort = 'logN-desc';
    } else if (preset === 'lls-dla') {
      this.finderIon = 'HI';
      this.finderMinLogN = 17.2;
      this.finderSort = 'logN-desc';
    } else if (preset === 'multiphase') {
      this.finderIon = 'OVI';
      this.finderMinLogN = 14.0;
      this.finderRequireMgII = 12.5;
      this.finderSort = 'logN-desc';
    } else if (preset === 'outflow') {
      this.finderMinLogN = null;
      this.finderPhiMin = 60;
      this.finderSort = 'phi-desc';
    } else if (preset === 'disk') {
      this.finderMinLogN = null;
      this.finderPhiMax = 30;
      this.finderSort = 'b-asc';
    }

    this.finderCursorIndex = 0;
    this.syncFinderControlsUi();
    this.recomputeSightlineFinder();
    this.syncProvenance(store.get());
  }

  private resetSightlineFinderFilter(opts: { silent?: boolean } = {}): void {
    if (!opts.silent) uisfx.play('click');
    this.finderPreset = 'all';
    this.finderMinLogN = null;
    this.finderMaxBKpc = null;
    this.finderPhiMin = null;
    this.finderPhiMax = null;
    this.finderRequireMgII = null;
    this.finderSort = 'ray-id';
    this.finderCursorIndex = 0;
    this.syncFinderControlsUi();
    this.recomputeSightlineFinder();
    this.syncProvenance(store.get());
  }

  private syncFinderControlsUi(): void {
    if (!this.sightlineFinderPopover) return;
    this.sightlineFinderPopover.querySelectorAll<HTMLButtonElement>('[data-sf-preset]').forEach((btn) => {
      const isMatch = btn.dataset.sfPreset === this.finderPreset;
      btn.classList.toggle('active', isMatch);
      btn.setAttribute('aria-pressed', String(isMatch));
    });
    if (this.sfIonSelect && this.sfIonSelect.value !== this.finderIon) {
      this.sfIonSelect.value = this.finderIon;
    }
    if (this.sfMinLogNInput) {
      const targetStr = this.finderMinLogN !== null ? this.finderMinLogN.toFixed(1) : '';
      if (document.activeElement !== this.sfMinLogNInput && this.sfMinLogNInput.value !== targetStr) {
        this.sfMinLogNInput.value = targetStr;
      }
    }
    if (this.sfMinLogNRange) {
      const sliderVal =
        this.finderMinLogN !== null ? Math.max(10, Math.min(21, this.finderMinLogN)) : 10;
      this.sfMinLogNRange.value = sliderVal.toFixed(1);
    }
    if (this.sfMaxBInput) {
      const targetB = this.finderMaxBKpc !== null ? String(this.finderMaxBKpc) : '';
      if (document.activeElement !== this.sfMaxBInput && this.sfMaxBInput.value !== targetB) {
        this.sfMaxBInput.value = targetB;
      }
    }
    if (this.sfSortSelect && this.sfSortSelect.value !== this.finderSort) {
      this.sfSortSelect.value = this.finderSort;
    }
    if (this.sfIonColHeadEl) {
      const ionLabel = SIGHTLINE_FINDER_ION_LABEL.get(this.finderIon) ?? this.finderIon;
      this.sfIonColHeadEl.textContent = `log N (${ionLabel})`;
    }
    if (this.sfResetBtn) {
      this.sfResetBtn.hidden = !this.isSightlineFilterActive();
    }
  }

  private buildFinderSummaryTag(): string {
    const parts: string[] = [];
    const ionLabel = SIGHTLINE_FINDER_ION_LABEL.get(this.finderIon) ?? this.finderIon;
    if (this.finderRequireMgII !== null) {
      parts.push(`Mg II ≥ ${this.finderRequireMgII.toFixed(1)}`);
    }
    if (this.finderMinLogN !== null) {
      parts.push(`${ionLabel} ≥ ${this.finderMinLogN.toFixed(1)}`);
    }
    if (this.finderPhiMin !== null) {
      parts.push(`Φ ≥ ${this.finderPhiMin}°`);
    }
    if (this.finderPhiMax !== null) {
      parts.push(`Φ ≤ ${this.finderPhiMax}°`);
    }
    if (this.finderMaxBKpc !== null) {
      parts.push(`b ≤ ${this.finderMaxBKpc} kpc`);
    }
    return parts.length > 0 ? parts.join(' & ') : '↑↓ Enter to jump';
  }

  private recomputeSightlineFinder(): void {
    const entries = this.finderCatalogEntries;
    const total = entries.length;
    const rows: SightlineFinderRow[] = [];

    for (let i = 0; i < total; i++) {
      const entry = entries[i];
      const bKpc = Number.isFinite(entry.b_kpc) ? entry.b_kpc : 0;
      const azDeg = deriveEntryAzimuthDeg(entry);
      const phiDeg = foldAzimuthDeg(azDeg);
      const logN = getEntryIonLogN(entry, this.finderIon);

      if (this.finderRequireMgII !== null) {
        const mgLogN = getEntryIonLogN(entry, 'MgII');
        if (mgLogN === null || mgLogN < this.finderRequireMgII) continue;
      }
      if (this.finderMinLogN !== null) {
        if (logN === null || logN < this.finderMinLogN) continue;
      }
      if (this.finderMaxBKpc !== null && bKpc > this.finderMaxBKpc) {
        continue;
      }
      if (this.finderPhiMin !== null && phiDeg < this.finderPhiMin) {
        continue;
      }
      if (this.finderPhiMax !== null && phiDeg > this.finderPhiMax) {
        continue;
      }

      rows.push({
        id: entry.id,
        catalogIndex: i,
        bKpc,
        azDeg,
        phiDeg,
        incDeg: deriveEntryInclinationDeg(entry),
        orientation: entry.orientation || 'random',
        logN,
        entry,
      });
    }

    if (this.finderSort === 'logN-desc') {
      rows.sort((a, b) => {
        const av = a.logN ?? -Infinity;
        const bv = b.logN ?? -Infinity;
        if (bv !== av) return bv - av;
        return a.bKpc - b.bKpc;
      });
    } else if (this.finderSort === 'b-asc') {
      rows.sort((a, b) => (a.bKpc !== b.bKpc ? a.bKpc - b.bKpc : a.catalogIndex - b.catalogIndex));
    } else if (this.finderSort === 'phi-desc') {
      rows.sort((a, b) => (b.phiDeg !== a.phiDeg ? b.phiDeg - a.phiDeg : (b.logN ?? -Infinity) - (a.logN ?? -Infinity)));
    } else {
      rows.sort((a, b) => a.catalogIndex - b.catalogIndex);
    }

    this.finderMatches = rows;
    if (rows.length === 0) {
      this.finderCursorIndex = 0;
    } else if (this.finderCursorIndex >= rows.length) {
      this.finderCursorIndex = 0;
    }

    if (this.sfCountEl) {
      this.sfCountEl.textContent = `${rows.length} matching / ${total} total`;
    }
    if (this.sfActiveSummaryEl) {
      this.sfActiveSummaryEl.textContent = this.buildFinderSummaryTag();
    }

    if (this.sightlineFinderOpen) {
      this.renderSightlineFinderRows();
    }
  }

  private renderSightlineFinderRows(): void {
    if (!this.sfListEl) return;
    this.sfListEl.innerHTML = '';

    if (this.finderCatalogEntries.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'sf-empty';
      empty.textContent =
        resolveHostedBaseUrl(store.get().activeObject) === null
          ? 'Click Survey in the toolbar to cast 36–100 local SALSA rays.'
          : 'Loading sightline catalog…';
      this.sfListEl.appendChild(empty);
      return;
    }

    if (this.finderMatches.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'sf-empty';
      empty.innerHTML = `<span>No sightlines match the current criteria.</span>`;
      this.sfListEl.appendChild(empty);
      return;
    }

    const activeSid = this.activeHosted?.sid ?? null;
    const frag = document.createDocumentFragment();
    for (let i = 0; i < this.finderMatches.length; i++) {
      const row = this.finderMatches[i];
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'sf-row mono';
      btn.setAttribute('role', 'option');
      btn.dataset.sfSid = row.id;
      btn.dataset.sfRowIdx = String(i);
      const isActive = activeSid !== null && row.id === activeSid;
      const isCursor = i === this.finderCursorIndex;
      if (isActive) btn.classList.add('is-active');
      if (isCursor) btn.classList.add('is-cursor');
      btn.setAttribute('aria-selected', String(isActive));
      btn.setAttribute('data-tip-title', `${row.id} (Ray #${row.catalogIndex + 1})`);
      btn.setAttribute(
        'data-tip',
        `b = ${row.bKpc.toFixed(1)} kpc, Φ = ${Math.round(row.phiDeg)}°, log N = ${formatFinderLogN(row.logN)}`,
      );

      const strongClass =
        row.logN !== null &&
        ((this.finderIon === 'HI' && row.logN >= 17.2) ||
          (this.finderIon === 'OVI' && row.logN >= 14.5) ||
          (this.finderIon !== 'HI' && this.finderIon !== 'OVI' && row.logN >= 14.0))
          ? ' is-strong'
          : '';

      btn.innerHTML = `
        <span class="sf-cell-id"><span class="sf-active-bar" aria-hidden="true"></span><span class="sf-id-text">${escapeHtml(formatCompactRayId(row.id))}</span></span>
        <span class="sf-col-num">${formatFinderImpactB(row.bKpc)}</span>
        <span class="sf-col-num">${Math.round(row.phiDeg)}°</span>
        <span class="sf-col-num sf-cell-logn${strongClass}">${formatFinderLogN(row.logN)}</span>
      `;
      frag.appendChild(btn);
    }
    this.sfListEl.appendChild(frag);
  }

  private syncFinderCursorRow(): void {
    const rows = this.sfListEl.querySelectorAll<HTMLButtonElement>('.sf-row');
    rows.forEach((el, i) => {
      const match = i === this.finderCursorIndex;
      el.classList.toggle('is-cursor', match);
      if (match) {
        el.scrollIntoView({ block: 'nearest' });
      }
    });
  }

  private selectFinderRow(row: SightlineFinderRow): void {
    const idx = this.finderMatches.findIndex((r) => r.id === row.id);
    if (idx >= 0) this.finderCursorIndex = idx;
    this.selectHostedSightline({ sid: row.id }, { dispatchEvent: true });
    this.syncFinderCursorRow();
  }

  private computeGridLayout(w: number, h: number, count: number): GridLayout {
    const cols = count <= 4 ? 1 : count <= 8 ? 2 : w < 460 ? 2 : w < 680 ? 3 : 4;
    const rows = Math.max(1, Math.ceil(count / cols));
    const pad = { top: 10, right: 12, bottom: 28, left: 40 };
    const cellW = (w - pad.left - pad.right) / cols;
    const cellH = (h - pad.top - pad.bottom) / rows;
    return { cols, rows, pad, cellW, cellH };
  }

  setSpectraLayout(layout: 'grid' | 'stack'): void {
    const next: SpectraLayoutMode = layout === 'stack' ? 'stack' : 'grid';
    if (next !== this.spectraLayoutMode) uisfx.play('select');
    this.setSpectraViewMode(next);
  }

  private cancelPendingStackClick(): void {
    if (this.pendingStackClickTimer !== null) {
      window.clearTimeout(this.pendingStackClickTimer);
      this.pendingStackClickTimer = null;
    }
  }

  private clampCaliperToWindow(vWin: number): void {
    if (!this.caliperRange) return;
    const vLo = Math.max(-vWin, Math.min(vWin, this.caliperRange[0]));
    const vHi = Math.max(-vWin, Math.min(vWin, this.caliperRange[1]));
    if (vHi - vLo < 2) {
      this.caliperRange = null;
    } else {
      this.caliperRange = [vLo, vHi];
    }
    this.syncCaliperBadge();
  }

  clearCaliper(): void {
    const hadCaliper = this.caliperRange !== null || this.caliperDrag !== null;
    this.caliperRange = null;
    this.caliperDrag = null;
    this.cancelPendingStackClick();
    if (this.caliperLatexTimer !== null) {
      window.clearTimeout(this.caliperLatexTimer);
      this.caliperLatexTimer = null;
    }
    if (this.caliperLatexBtn) {
      this.caliperLatexBtn.textContent = 'LaTeX';
      this.caliperLatexBtn.classList.remove('active');
    }
    this.syncCaliperBadge();
    if (hadCaliper) {
      uisfx.play('click');
      this.draw();
    }
  }

  private syncCaliperBadge(
    preOrdered?: ReadonlyArray<IonSpectrum>,
    preKin?: ReadonlyArray<CaliperKinematicsEntry | null>,
    maxBadgeWidthPx?: number,
  ): void {
    if (!this.caliperReadoutEl || !this.caliperTextEl || !this.caliperClearBtn) return;
    const visible =
      this.viewMode === 'spectra' &&
      this.spectraLayoutMode === 'stack' &&
      this.caliperRange !== null;
    this.caliperReadoutEl.hidden = !visible;
    this.hoverReadout.classList.toggle('caliper-offset', visible);
    if (!visible || !this.caliperRange) {
      if (this.caliperRatiosEl) {
        this.caliperRatiosEl.hidden = true;
        this.caliperRatiosEl.textContent = '';
      }
      this.syncXcorrStrip(preOrdered);
      return;
    }

    const [v1, v2] = this.caliperRange;
    const vLo = Math.min(v1, v2);
    const vHi = Math.max(v1, v2);
    const vf = this.getVelocityFrameInfo();
    const s1 = formatSignedVelocity(vLo * vf.scale);
    const s2 = formatSignedVelocity(vHi * vf.scale);

    const wrapW = this.lastStackLayout?.w ?? this.canvasWrap?.clientWidth ?? 640;
    const availW =
      typeof maxBadgeWidthPx === 'number' && Number.isFinite(maxBadgeWidthPx)
        ? Math.max(180, Math.floor(maxBadgeWidthPx))
        : Math.max(180, Math.floor(wrapW - 122));
    this.caliperReadoutEl.style.maxWidth = `${availW}px`;

    const ordered = preOrdered ?? this.getOrderedStackSpectra();
    const snr = store.get().spectraControls.snr;
    const kinList =
      preKin ??
      ordered.map((spec) => computeWindowedKinematicsForIon(spec, vLo, vHi, snr));
    const ratios = computeCaliperIonRatios(ordered, kinList);

    const compactBounds = availW < 475;
    this.caliperTextEl.textContent = compactBounds
      ? `[${s1}, ${s2}] km/s`
      : `Caliper [${s1}, ${s2}] km/s`;
    this.caliperClearBtn.setAttribute('aria-label', `Clear caliper [${s1}, ${s2}] km/s`);

    if (this.caliperLatexBtn) {
      const ionCount = ordered.length || this.spectra.length || 12;
      const latexTitle = `Copy windowed [${s1}, ${s2}] km/s ${ionCount}-ion LaTeX table`;
      this.caliperLatexBtn.setAttribute('data-tip-title', 'Copy Caliper LaTeX Table');
      this.caliperLatexBtn.setAttribute('data-tip', latexTitle);
      this.caliperLatexBtn.setAttribute('aria-label', latexTitle);
    }

    if (this.caliperRatiosEl) {
      if (ratios.length === 0) {
        this.caliperRatiosEl.hidden = true;
        this.caliperRatiosEl.textContent = '';
        this.caliperRatiosEl.removeAttribute('data-tip-title');
        this.caliperRatiosEl.removeAttribute('data-tip');
      } else {
        const maxPairs = availW >= 400 ? 2 : 1;
        const shown = ratios.slice(0, maxPairs);
        const htmlParts = shown.map((r) => {
          const limitHtml = r.limit === '>' ? '&gt;' : r.limit === '<' ? '&lt;' : '';
          const valStr = `${limitHtml}${r.logRatio >= 0 ? '+' : ''}${r.logRatio.toFixed(2)}`;
          return `<span class="spectra-caliper-ratio-item"><span class="spectra-caliper-ratio-key">${r.num}/${r.den}</span> <span class="spectra-caliper-ratio-val">${valStr}</span></span>`;
        });
        this.caliperRatiosEl.innerHTML = htmlParts.join('  ');
        this.caliperRatiosEl.hidden = false;

        const tooltipParts = ratios
          .slice(0, 6)
          .map(
            (r) =>
              `${r.num}/${r.den} = ${r.limit}${r.logRatio >= 0 ? '+' : ''}${r.logRatio.toFixed(2)} dex`,
          );
        this.caliperRatiosEl.setAttribute('data-tip-title', `Per-Cloud AOD Ratios [${s1}, ${s2}] km/s`);
        this.caliperRatiosEl.setAttribute('data-tip', `log₁₀(N_A / N_B): ${tooltipParts.join(', ')}`);
      }
    }
    this.syncXcorrStrip(ordered);
  }

  private resolveXcorrPair(ordered: ReadonlyArray<IonSpectrum>): {
    refSpec: IonSpectrum;
    refLabel: string;
    targetSpec: IonSpectrum;
    targetLabel: string;
  } | null {
    if (ordered.length < 2) return null;

    const findBySpecies = (sp: string): IonSpectrum | undefined =>
      ordered.find((s) => this.getIonSpeciesKey(s).toLowerCase() === sp.toLowerCase());

    const refSpec =
      findBySpecies(this.xcorrRefSpecies) ??
      findBySpecies('HI') ??
      ordered[0];
    const refLabel = this.getIonSpeciesKey(refSpec);

    let targetSpec: IonSpectrum | undefined;
    if (this.selectedIonId) {
      const sel = ordered.find((s) => s.ionId === this.selectedIonId);
      if (sel && sel.ionId !== refSpec.ionId) {
        targetSpec = sel;
      }
    }
    if (!targetSpec) {
      const preferredOrder = ['OVI', 'CIV', 'MgII', 'SiII', 'HI'];
      for (const sp of preferredOrder) {
        if (sp.toLowerCase() === refLabel.toLowerCase()) continue;
        const cand = findBySpecies(sp);
        if (cand && cand.ionId !== refSpec.ionId) {
          targetSpec = cand;
          break;
        }
      }
    }
    if (!targetSpec) {
      targetSpec = ordered.find((s) => s.ionId !== refSpec.ionId);
    }
    if (!targetSpec) return null;

    return {
      refSpec,
      refLabel,
      targetSpec,
      targetLabel: this.getIonSpeciesKey(targetSpec),
    };
  }

  private syncXcorrStrip(preOrdered?: ReadonlyArray<IonSpectrum>): void {
    if (!this.xcorrStripEl) return;
    const ordered = preOrdered ?? this.getOrderedStackSpectra();
    const pair = this.resolveXcorrPair(ordered);
    const show =
      this.viewMode === 'spectra' &&
      this.spectraLayoutMode === 'stack' &&
      this.caliperRange === null &&
      pair !== null;

    this.xcorrStripEl.hidden = !show;
    if (!show || !pair) {
      this.xcorrPinned = false;
      this.xcorrHovered = false;
      this.syncXcorrPopoverVisibility();
      return;
    }

    const activeRefLower = pair.refLabel.toLowerCase();
    const availableSpecies = new Set(ordered.map((s) => this.getIonSpeciesKey(s).toLowerCase()));
    this.xcorrRefGroupEl.querySelectorAll<HTMLButtonElement>('[data-xcorr-ref]').forEach((btn) => {
      const sp = (btn.dataset.xcorrRef ?? '').toLowerCase();
      const exists = availableSpecies.has(sp);
      btn.hidden = !exists;
      const active = sp === activeRefLower;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    });

    const pairText = `${pair.targetLabel} vs ${pair.refLabel}`;
    this.xcorrPairLabel = pairText;
    this.xcorrPairEl.textContent = pairText;
    this.xcorrPopoverTitleEl.innerHTML = formatMathHtml(`ξ(Δv) ${pairText}`);

    const st = store.get();
    const useNoise = st.spectraControls.showNoise;
    const fluxA = useNoise && pair.refSpec.noisy.length === pair.refSpec.velocity.length
      ? pair.refSpec.noisy
      : pair.refSpec.intrinsic;
    const fluxB = useNoise && pair.targetSpec.noisy.length === pair.targetSpec.velocity.length
      ? pair.targetSpec.noisy
      : pair.targetSpec.intrinsic;
    const vArr = pair.refSpec.velocity;
    const midIdx = Math.floor(vArr.length * 0.5);
    const sigKey = `${pair.refSpec.ionId}|${pair.targetSpec.ionId}|${vArr.length}|${useNoise ? 1 : 0}|${st.spectraControls.velWindow}|${(fluxA[midIdx] ?? 0).toFixed(4)}|${(fluxB[midIdx] ?? 0).toFixed(4)}|${pair.refSpec.ewMilliA.toFixed(2)}|${pair.targetSpec.ewMilliA.toFixed(2)}`;

    if (sigKey === this.xcorrLastKey && this.xcorrResult) {
      this.applyXcorrReadout(this.xcorrResult);
      if (!this.xcorrPopoverEl.hidden) {
        this.drawXcorrSparkline();
      }
      return;
    }
    this.xcorrLastKey = sigKey;
    const reqId = ++this.xcorrReqId;
    const maxLag = Math.min(240, Math.max(80, st.spectraControls.velWindow * 0.45));

    void computeVelocityXcorr({
      vel_kms: vArr,
      flux_a: fluxA,
      flux_b: fluxB,
      max_lag_kms: maxLag,
    }).then((res) => {
      if (reqId !== this.xcorrReqId) return;
      this.xcorrResult = res;
      this.applyXcorrReadout(res);
      if (!this.xcorrPopoverEl.hidden) {
        this.drawXcorrSparkline();
      }
    });
  }

  private applyXcorrReadout(res: VelocityXcorrResult): void {
    const dvFinite = typeof res.dv_peak_kms === 'number' && Number.isFinite(res.dv_peak_kms);
    const dvRounded = dvFinite ? Math.round(res.dv_peak_kms) : null;
    const dvStr =
      dvRounded === null ? '\u2014' : dvRounded === 0 ? '0' : dvRounded > 0 ? `+${dvRounded}` : `${dvRounded}`;
    this.xcorrDvEl.textContent = `Δv ${dvStr} km/s`;
    this.xcorrDvEl.classList.toggle('is-aligned', res.aligned);
    this.xcorrREl.textContent = `r ${safeFixed(res.r_max, 2)}`;
    const dvTip = dvFinite ? `${res.dv_peak_kms >= 0 ? '+' : ''}${res.dv_peak_kms.toFixed(1)}` : '\u2014';
    this.xcorrTriggerBtn.setAttribute('data-tip-title', `Velocity Cross-Correlation (${this.xcorrPairLabel})`);
    this.xcorrTriggerBtn.setAttribute(
      'data-tip',
      `Δv = ${dvTip} km/s, r_max = ${safeFixed(res.r_max, 3)}, FWHM = ${safeFixed(res.fwhm_kms, 1)} km/s`,
    );

    this.xcorrPopoverStatusEl.textContent = res.aligned ? 'Aligned' : 'Offset';
    this.xcorrPopoverStatusEl.classList.toggle('is-aligned', res.aligned);
    const dvPrec = `${dvTip} km/s`;
    this.xcorrPopoverMetaEl.innerHTML = `<span>Δv ${dvPrec}</span><span>r ${safeFixed(res.r_max, 2)}</span><span>FWHM ${safeFixed(res.fwhm_kms, 0)} km/s</span>`;
  }

  private syncXcorrPopoverVisibility(): void {
    if (!this.xcorrPopoverEl || !this.xcorrTriggerBtn) return;
    const open =
      !this.xcorrStripEl.hidden &&
      (this.xcorrPinned || this.xcorrHovered) &&
      this.xcorrResult !== null;
    this.xcorrPopoverEl.hidden = !open;
    this.xcorrTriggerBtn.setAttribute('aria-expanded', String(open));
    if (open) {
      this.drawXcorrSparkline();
    }
  }

  private drawXcorrSparkline(): void {
    const res = this.xcorrResult;
    if (!res || res.lags_kms.length < 2 || !this.xcorrCanvasEl) return;
    const ctx = this.xcorrCanvasEl.getContext('2d');
    if (!ctx) return;

    const w = 262;
    const h = 98;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (this.xcorrCanvasEl.width !== Math.round(w * dpr) || this.xcorrCanvasEl.height !== Math.round(h * dpr)) {
      this.xcorrCanvasEl.width = Math.round(w * dpr);
      this.xcorrCanvasEl.height = Math.round(h * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const pal = readThemePalette(store.get().theme === 'light');
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = pal.cardBg;
    ctx.beginPath();
    ctx.roundRect(0, 0, w, h, 5);
    ctx.fill();
    ctx.strokeStyle = pal.borderHairline;
    ctx.lineWidth = 1;
    ctx.stroke();

    const padL = 26;
    const padR = 8;
    const padT = 8;
    const padB = 18;
    const pw = w - padL - padR;
    const ph = h - padT - padB;

    const lagMin = res.lags_kms[0];
    const lagMax = res.lags_kms[res.lags_kms.length - 1];
    const lagSpan = Math.max(1, lagMax - lagMin);

    let yMin = 0;
    let yMax = 1;
    for (const v of res.xi) {
      if (v < yMin) yMin = v;
      if (v > yMax) yMax = v;
    }
    yMin = Math.max(-1, Math.min(-0.1, Math.floor(yMin * 5) / 5));
    yMax = Math.min(1.05, Math.max(0.5, Math.ceil(yMax * 10) / 10));
    const ySpan = Math.max(0.2, yMax - yMin);

    const mapX = (lag: number) => padL + ((lag - lagMin) / lagSpan) * pw;
    const mapY = (val: number) => padT + (1 - (val - yMin) / ySpan) * ph;

    // Horizontal zero baseline
    const yZero = Math.round(mapY(0)) + 0.5;
    ctx.strokeStyle = pal.gridLine;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(padL, yZero);
    ctx.lineTo(padL + pw, yZero);
    ctx.stroke();

    // Vertical Δv = 0 reference line
    const xZero = Math.round(mapX(0)) + 0.5;
    ctx.strokeStyle = pal.isLight ? 'rgba(17, 19, 24, 0.28)' : 'rgba(244, 245, 247, 0.24)';
    ctx.setLineDash([2.5, 2.5]);
    ctx.beginPath();
    ctx.moveTo(xZero, padT);
    ctx.lineTo(xZero, padT + ph);
    ctx.stroke();
    ctx.setLineDash([]);

    // Filled area under positive ξ(Δv)
    ctx.beginPath();
    ctx.moveTo(mapX(res.lags_kms[0]), mapY(0));
    for (let i = 0; i < res.lags_kms.length; i++) {
      ctx.lineTo(mapX(res.lags_kms[i]), mapY(res.xi[i]));
    }
    ctx.lineTo(mapX(res.lags_kms[res.lags_kms.length - 1]), mapY(0));
    ctx.closePath();
    ctx.fillStyle = res.aligned
      ? pal.isLight
        ? 'rgba(21, 128, 61, 0.14)'
        : 'rgba(74, 222, 128, 0.14)'
      : pal.isLight
        ? 'rgba(154, 101, 8, 0.14)'
        : 'rgba(220, 168, 67, 0.16)';
    ctx.fill();

    // Crisp ξ(Δv) curve
    ctx.beginPath();
    for (let i = 0; i < res.lags_kms.length; i++) {
      const px = mapX(res.lags_kms[i]);
      const py = mapY(res.xi[i]);
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.strokeStyle = res.aligned ? (pal.isLight ? '#15803d' : '#4ade80') : pal.gold;
    ctx.lineWidth = 1.65;
    ctx.stroke();

    // Peak marker drop-line and dot
    const pxPeak = mapX(res.dv_peak_kms);
    const pyPeak = mapY(res.r_max);
    ctx.strokeStyle = pal.gold;
    ctx.lineWidth = 1;
    ctx.setLineDash([2, 2]);
    ctx.beginPath();
    ctx.moveTo(pxPeak, pyPeak);
    ctx.lineTo(pxPeak, padT + ph);
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.fillStyle = pal.gold;
    ctx.strokeStyle = pal.cardBg;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(pxPeak, pyPeak, 3.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // Axis tick labels
    ctx.font = `500 9.5px ${UI_MONO}`;
    ctx.fillStyle = pal.textMuted;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    ctx.fillText('1.0', padL - 4, mapY(Math.min(1, yMax)));
    ctx.fillText('0', padL - 4, yZero);

    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillText(`${Math.round(lagMin)}`, padL + 8, padT + ph + 4);
    ctx.fillText('0', xZero, padT + ph + 4);
    ctx.fillText(`+${Math.round(lagMax)}`, padL + pw - 10, padT + ph + 4);
  }

  private getOrderedStackSpectra(): IonSpectrum[] {
    const visible = this.getVisibleSpectra();
    return visible
      .map((spec, idx) => ({ spec, idx, rank: getStackIonRank(spec) }))
      .sort((a, b) => (a.rank !== b.rank ? a.rank - b.rank : a.idx - b.idx))
      .map((item) => item.spec);
  }

  private computeStackLayout(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    ordered: IonSpectrum[],
    vWin: number,
    _caliperActive: boolean,
  ): StackLayout {
    const padLeft = 8;
    const padRight = 8;
    // Consistent top lane hosts either the subtle stack header or the floating [data-caliper-readout] badge with zero layout shift
    const padTop = 32;
    const padBottom = 34;

    // Measure left ion label width at 12px semibold so full ion + rest wavelength never clips
    ctx.font = `600 12px ${UI_SANS}`;
    let maxLabelW = 0;
    for (const s of ordered) {
      const lw = ctx.measureText(s.label).width;
      if (lw > maxLabelW) maxLabelW = lw;
    }
    const leftLabelW = Math.max(84, Math.min(116, Math.ceil(maxLabelW) + 22));

    // Consistent right column width prevents any horizontal jump when dragging or clearing the caliper
    const rightMetricW = w >= 560 ? 140 : w >= 460 ? 124 : 106;

    const plotX = padLeft + leftLabelW;
    const plotY = padTop;
    const plotW = Math.max(100, w - plotX - rightMetricW - padRight);
    const plotH = Math.max(80, h - padTop - padBottom);
    const count = Math.max(1, ordered.length);
    const stripGap = plotH / count < 34 ? 1 : 2;
    const stripH = Math.max(16, (plotH - stripGap * (count - 1)) / count);

    const strips: StackStripLayout[] = ordered.map((spec, idx) => {
      const y = plotY + idx * (stripH + stripGap);
      const innerPadY = stripH >= 36 ? 3 : 2;
      const sPlotY = y + innerPadY;
      const sPlotH = Math.max(10, stripH - innerPadY * 2);
      return {
        spec,
        idx,
        y,
        h: stripH,
        plotY: sPlotY,
        plotH: sPlotH,
      };
    });

    const lastStrip = strips[strips.length - 1];
    const axisY = lastStrip ? lastStrip.y + lastStrip.h : plotY + plotH;

    return {
      w,
      h,
      padLeft,
      padRight,
      padTop,
      padBottom,
      leftLabelW,
      rightMetricW,
      plotX,
      plotY,
      plotW,
      plotH: Math.max(20, axisY - plotY),
      axisY,
      vWin,
      strips,
    };
  }

  private stackXToVel(x: number, layout: StackLayout): number {
    const frac = Math.max(0, Math.min(1, (x - layout.plotX) / Math.max(1, layout.plotW)));
    return (frac * 2 - 1) * layout.vWin;
  }

  private hitTestStackStrip(
    x: number,
    y: number,
    layout: StackLayout,
  ): { strip: StackStripLayout; inPlot: boolean; vel: number } | null {
    if (x < layout.padLeft || x > layout.w - layout.padRight) return null;
    for (const strip of layout.strips) {
      if (y >= strip.y && y <= strip.y + strip.h + 2) {
        const inPlot = x >= layout.plotX && x <= layout.plotX + layout.plotW;
        const vel = this.stackXToVel(x, layout);
        return { strip, inPlot, vel };
      }
    }
    return null;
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
    this.syncSubsetContribBadge();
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
          <span class="inspector-label">${escapeHtml(spec.label)}</span>
          <span class="mono inspector-band">${escapeHtml(spec.band)}</span>
        </span>
        <span class="inspector-sep" aria-hidden="true"></span>
        <span class="mono inspector-metrics">
          <span>${formatMathHtml('λ')} <strong>${waveStr} Å</strong></span>
          ${obsWaveHtml}
          <span>${formatMathHtml('log10 N')} <strong>${spec.logNTotal.toFixed(2)}</strong> ${formatMathHtml('cm^-2')}</span>
          <span>EW <strong>${ewStr}</strong> mÅ</span>
          <span>${formatMathHtml('b_eff')} <strong>${m.bEff.toFixed(1)}</strong> ${formatMathHtml('km s^-1')}</span>
          <span>${formatMathHtml('v_cen')} <strong>${vCenStr}</strong> ${formatMathHtml('km s^-1')}</span>
          <span style="color:${sigColor};font-weight:600;">${m.nSigma.toFixed(1)}σ</span>
        </span>
        ${compsHtml}
      </div>
      <div style="display:inline-flex;align-items:center;gap:5px;flex-shrink:0;">
        <button
          type="button"
          class="primary-btn"
          data-action="expand-ion"
          data-tip-title="Expand &amp; Voigt Fit"
          data-tip="Open high-res single-ion velocity zoom, Voigt decomposition &amp; O−C residuals (or double-click subplot)."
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
          data-tip-title="Dismiss Ion Inspection"
          data-tip-shortcut="Esc"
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
      this.setSelectedIonId(null);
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

    this.el.querySelector<HTMLButtonElement>('[data-action="open-explainer"]')?.addEventListener('click', () => {
      this.onOpenExplainer?.();
    });

    this.rUvInput.addEventListener('input', () => {
      store.updateSpectraControls({ rUV: logSliderToR(Number(this.rUvInput.value)) });
    });
    this.uvLsfSelect.addEventListener('change', () => {
      const v = this.uvLsfSelect.value;
      store.updateSpectraControls({ uvLsf: v === 'cos_g130m_lp4' || v === 'cos_g160m_lp4' ? v : undefined });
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

    this.el.querySelector('[data-action="prev-sightline"]')?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.stepSightline(-1);
    });
    this.el.querySelector('[data-action="next-sightline"]')?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.stepSightline(1);
    });
    this.sightlineIndexEl.addEventListener('click', (e) => {
      e.stopPropagation();
      this.toggleSightlineFinder();
    });
    this.localSurveyBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.setLocalSurveyMenuOpen(false);
      void this.castLocalSurvey(this.localSurveySelectedCount);
    });
    this.localSurveyCaretBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      uisfx.play('click');
      this.setLocalSurveyMenuOpen(!this.localSurveyMenuOpen);
    });
    this.localSurveyMenuEl.addEventListener('click', (e) => e.stopPropagation());
    this.localSurveyMenuEl.querySelectorAll<HTMLButtonElement>('[data-survey-rays]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const raw = Number(btn.dataset.surveyRays);
        const count: 36 | 64 | 100 = raw === 36 ? 36 : raw === 100 ? 100 : 64;
        this.localSurveySelectedCount = count;
        this.setLocalSurveyMenuOpen(false);
        this.syncLocalSurveyUi(store.get());
        void this.castLocalSurvey(count);
      });
    });
    this.sightlineFinderPopover.addEventListener('click', (e) => e.stopPropagation());
    this.el.querySelector('[data-action="close-finder"]')?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.closeSightlineFinder();
    });
    this.sfResetBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.resetSightlineFinderFilter();
    });
    this.sightlineFinderPopover
      .querySelectorAll<HTMLButtonElement>('[data-sf-preset]')
      .forEach((btn) => {
        btn.addEventListener('click', () => {
          const preset = btn.dataset.sfPreset as SightlineFinderPreset;
          this.applyFinderPreset(preset);
        });
      });
    this.sfIonSelect.addEventListener('change', () => {
      uisfx.play('click');
      this.finderIon = this.sfIonSelect.value as SightlineFinderIon;
      if (this.finderPreset === 'strong-ovi' && this.finderIon !== 'OVI') {
        this.finderPreset = 'custom';
      } else if (this.finderPreset === 'lls-dla' && this.finderIon !== 'HI') {
        this.finderPreset = 'custom';
      } else if (this.finderPreset === 'multiphase' && this.finderIon !== 'OVI') {
        this.finderRequireMgII = null;
        this.finderPreset = 'custom';
      }
      this.finderCursorIndex = 0;
      this.syncFinderControlsUi();
      this.recomputeSightlineFinder();
      this.syncProvenance(store.get());
    });
    const handleMinLogNChange = (rawVal: string) => {
      const trimmed = rawVal.trim();
      if (!trimmed) {
        this.finderMinLogN = null;
      } else {
        const parsed = Number(trimmed);
        this.finderMinLogN = Number.isFinite(parsed) ? parsed : null;
      }
      if (
        this.finderPreset === 'strong-ovi' &&
        (this.finderIon !== 'OVI' || this.finderMinLogN !== 14.5)
      ) {
        this.finderPreset = 'custom';
      } else if (
        this.finderPreset === 'lls-dla' &&
        (this.finderIon !== 'HI' || this.finderMinLogN !== 17.2)
      ) {
        this.finderPreset = 'custom';
      } else if (
        this.finderPreset === 'all' &&
        this.finderMinLogN !== null
      ) {
        this.finderPreset = 'custom';
      } else if (
        this.finderPreset === 'custom' &&
        this.finderMinLogN === null &&
        this.finderMaxBKpc === null &&
        this.finderPhiMin === null &&
        this.finderPhiMax === null &&
        this.finderRequireMgII === null
      ) {
        this.finderPreset = 'all';
      }
      this.finderCursorIndex = 0;
      this.syncFinderControlsUi();
      this.recomputeSightlineFinder();
      this.syncProvenance(store.get());
    };
    this.sfMinLogNInput.addEventListener('input', () => {
      handleMinLogNChange(this.sfMinLogNInput.value);
    });
    this.sfMinLogNRange.addEventListener('input', () => {
      const v = Number(this.sfMinLogNRange.value);
      this.sfMinLogNInput.value = Number.isFinite(v) ? v.toFixed(1) : '';
      handleMinLogNChange(this.sfMinLogNInput.value);
    });
    this.sfMaxBInput.addEventListener('input', () => {
      const trimmed = this.sfMaxBInput.value.trim();
      if (!trimmed) {
        this.finderMaxBKpc = null;
      } else {
        const parsed = Number(trimmed);
        this.finderMaxBKpc = Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
      }
      if (this.finderPreset === 'all' && this.finderMaxBKpc !== null) {
        this.finderPreset = 'custom';
      } else if (
        this.finderPreset === 'custom' &&
        this.finderMinLogN === null &&
        this.finderMaxBKpc === null &&
        this.finderPhiMin === null &&
        this.finderPhiMax === null &&
        this.finderRequireMgII === null
      ) {
        this.finderPreset = 'all';
      }
      this.finderCursorIndex = 0;
      this.syncFinderControlsUi();
      this.recomputeSightlineFinder();
      this.syncProvenance(store.get());
    });
    this.sfSortSelect.addEventListener('change', () => {
      uisfx.play('click');
      this.finderSort = this.sfSortSelect.value as SightlineFinderSort;
      this.finderCursorIndex = 0;
      this.recomputeSightlineFinder();
      this.syncProvenance(store.get());
    });
    this.sfListEl.addEventListener('click', (e) => {
      const target = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>('.sf-row');
      if (!target) return;
      const sid = target.dataset.sfSid;
      const row = this.finderMatches.find((r) => r.id === sid);
      if (row) {
        this.selectFinderRow(row);
      }
    });
    this.sfListEl.addEventListener('mousemove', (e) => {
      const target = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>('.sf-row');
      if (!target) return;
      const idx = Number(target.dataset.sfRowIdx);
      if (Number.isInteger(idx) && idx >= 0 && idx !== this.finderCursorIndex) {
        this.finderCursorIndex = idx;
        this.sfListEl.querySelectorAll<HTMLButtonElement>('.sf-row').forEach((el, i) => {
          el.classList.toggle('is-cursor', i === idx);
        });
      }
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

    bindRovingTablist(
      this.el.querySelector<HTMLElement>('[data-slot="spectra-layout-group"]'),
      '[data-spectra-view]',
    );
    this.el.querySelectorAll<HTMLButtonElement>('[data-spectra-view]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextLayout = btn.dataset.spectraView === 'stack' ? 'stack' : 'grid';
        this.setSpectraLayout(nextLayout);
      });
    });

    this.caliperClearBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.clearCaliper();
    });

    this.caliperLatexBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      void this.copyCaliperLatexTable();
    });

    const viewTablistEl = this.el.querySelector<HTMLElement>('[data-slot="spectra-view-tablist"]');
    const syncViewSwipePill = () => {
      const activeViewBtn = viewTablistEl?.querySelector<HTMLButtonElement>(`[data-view="${this.viewMode}"]`);
      syncSwipePillIndicator(viewTablistEl, activeViewBtn);
    };
    bindRovingTablist(viewTablistEl, '[data-view]');
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(syncViewSwipePill);
    } else {
      syncViewSwipePill();
    }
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
        syncRovingTablistState(
          Array.from(this.el.querySelectorAll<HTMLButtonElement>('[data-view]')),
          (b) => b.dataset.view === this.viewMode,
        );
        syncViewSwipePill();
        const isAnalysis = this.viewMode === 'analysis';
        const isDetectability = this.viewMode === 'detectability';
        const isSpectra = this.viewMode === 'spectra';
        if (!isSpectra && this.controlsOpen) {
          this.setControlsOpen(false);
        }
        this.syncControlsBarVisibility();
        this.bandFilterGroupEl.hidden = !isSpectra;
        if (this.spectraLayoutGroupEl) {
          this.spectraLayoutGroupEl.hidden = !isSpectra;
        }
        this.obsControlsEl.hidden = !isDetectability;
        this.detectIonRailEl.hidden = !isDetectability;
        this.syncEmissionSbStrip(store.get());
        this.syncMultiMessengerStrip();
        this.syncAbsorberStrip();
        this.provenanceFooterEl.hidden = isAnalysis;
        this.canvas.hidden = isAnalysis;
        this.hoverReadout.hidden = isAnalysis;
        this.analysisView?.setVisible(isAnalysis);
        this.caliperDrag = null;
        this.cancelPendingStackClick();
        this.syncCaliperBadge();
        this.syncSubsetContribBadge();
        this.syncComparisonUi();
        this.syncInspector();
        if (isDetectability) {
          this.syncObservatoryUi(getObservatoryState());
          this.syncDetectabilityIonRail();
        }
        if (isAnalysis) {
          if (this.analysisView) {
            this.syncAnalysisView(store.get());
            requestAnimationFrame(() => this.analysisView?.resize());
          } else {
            void this.ensureAnalysisViewLoaded().then((av) => {
              if (this.viewMode === 'analysis') {
                av.setVisible(true);
                this.syncAnalysisView(store.get());
                requestAnimationFrame(() => av.resize());
              }
            });
          }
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

    // Interactive Shift+Drag velocity brushing (Grid & Stack) and drag velocity caliper (Stack)
    this.canvas.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || this.viewMode !== 'spectra') return;
      const rect = this.canvas.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;

      // Shift+Drag on any ion spectrum panel brushes [v_min, v_max] into selectionStore -> 3D + Analysis
      if (e.shiftKey) {
        if (this.spectraLayoutMode === 'stack') {
          const sl = this.lastStackLayout;
          if (!sl || sl.strips.length === 0) return;
          if (y < sl.plotY || y > sl.axisY + 4) return;
          if (x < sl.plotX - 4 || x > sl.plotX + sl.plotW + 4) return;
          const hit = this.hitTestStackStrip(x, y, sl);
          const startVel = pixelXToVelocity(x, sl.plotX, sl.plotW, sl.vWin);
          this.velocityBrushDrag = {
            pointerId: e.pointerId,
            mode: 'stack',
            plotX: sl.plotX,
            plotW: sl.plotW,
            startX: x,
            startVel,
            curVel: startVel,
            vWin: sl.vWin,
            ionLabel: hit?.strip.spec.label,
            dragging: false,
          };
          e.preventDefault();
          try {
            this.canvas.setPointerCapture(e.pointerId);
          } catch {
            // ignore synthetic environments
          }
          return;
        }
        const visible = this.getVisibleSpectra();
        const hit = this.hitTestSpectraCell(x, y, rect.width, rect.height, visible);
        if (!hit) return;
        const { col, layout, idx } = hit;
        const plotX = layout.pad.left + col * layout.cellW + 11;
        const plotW = Math.max(1, layout.cellW - 22);
        const vWin = store.get().spectraControls.velWindow;
        const startVel = pixelXToVelocity(x, plotX, plotW, vWin);
        this.velocityBrushDrag = {
          pointerId: e.pointerId,
          mode: 'grid',
          plotX,
          plotW,
          startX: x,
          startVel,
          curVel: startVel,
          vWin,
          ionLabel: visible[idx]?.label,
          dragging: false,
        };
        e.preventDefault();
        try {
          this.canvas.setPointerCapture(e.pointerId);
        } catch {
          // ignore synthetic environments
        }
        return;
      }

      if (this.spectraLayoutMode !== 'stack') return;
      const sl = this.lastStackLayout;
      if (!sl || sl.strips.length === 0) return;
      if (y < sl.plotY || y > sl.axisY + 4) return;
      if (x < sl.plotX - 4 || x > sl.plotX + sl.plotW + 4) return;

      const startVel = this.stackXToVel(x, sl);
      this.caliperDrag = {
        pointerId: e.pointerId,
        startX: x,
        startY: y,
        startVel,
        movedPx: 0,
        dragging: false,
      };
      try {
        this.canvas.setPointerCapture(e.pointerId);
      } catch {
        // ignore pointer capture failures in synthetic environments
      }
    });

    const finishVelocityBrushDrag = (e: PointerEvent, cancelled: boolean): boolean => {
      const drag = this.velocityBrushDrag;
      if (!drag) return false;
      if (drag.pointerId !== 0 && e.pointerId !== 0 && drag.pointerId !== e.pointerId) return false;
      try {
        if (this.canvas.hasPointerCapture(e.pointerId)) {
          this.canvas.releasePointerCapture(e.pointerId);
        }
      } catch {
        // ignore
      }
      this.velocityBrushDrag = null;
      if (cancelled) {
        this.draw();
        return true;
      }
      if (drag.dragging) {
        this.suppressNextCanvasClick = true;
        const rect = this.canvas.getBoundingClientRect();
        const x = e.clientX - rect.left;
        const endVel = pixelXToVelocity(x, drag.plotX, drag.plotW, drag.vWin);
        const win = normalizeVelocityWindow(drag.startVel, endVel, drag.vWin, 2);
        if (win) {
          velocityBrushStore.setVelocityWindow(win[0], win[1], {
            ionLabel: drag.ionLabel,
            context: this.buildSelectionEvalContext(),
          });
          const visible = this.getVisibleSpectra();
          const matchedSpec =
            visible.find((s) => s.label === drag.ionLabel) ?? visible[0] ?? null;
          if (matchedSpec) {
            this.dispatchVelocityHighlight(matchedSpec, {
              vKms: 0.5 * (win[0] + win[1]),
              pinned: true,
            });
          }
          uisfx.play('select');
        }
        this.hoverReadout.classList.remove('visible');
        this.draw();
      }
      return true;
    };

    const finishCaliperDrag = (e: PointerEvent, cancelled: boolean) => {
      if (cancelled) {
        this.pointerMoveScheduler?.cancel();
        this.pendingPointerEv = null;
      } else {
        this.pointerMoveScheduler?.flush();
      }
      if (finishVelocityBrushDrag(e, cancelled)) return;
      const drag = this.caliperDrag;
      if (!drag) return;
      if (drag.pointerId !== 0 && e.pointerId !== 0 && drag.pointerId !== e.pointerId) return;
      try {
        if (this.canvas.hasPointerCapture(e.pointerId)) {
          this.canvas.releasePointerCapture(e.pointerId);
        }
      } catch {
        // ignore
      }
      this.caliperDrag = null;
      if (cancelled) {
        this.draw();
        return;
      }
      if (drag.dragging) {
        this.suppressNextCanvasClick = true;
        const sl = this.lastStackLayout;
        if (sl) {
          const rect = this.canvas.getBoundingClientRect();
          const x = e.clientX - rect.left;
          const endVel = this.stackXToVel(x, sl);
          const vLo = Math.min(drag.startVel, endVel);
          const vHi = Math.max(drag.startVel, endVel);
          if (vHi - vLo >= 2) {
            this.caliperRange = [vLo, vHi];
            uisfx.play('select');
          }
        }
        this.syncCaliperBadge();
        this.hoverReadout.classList.remove('visible');
        this.draw();
      }
    };

    this.canvas.addEventListener('pointerup', (e) => finishCaliperDrag(e, false));
    this.canvas.addEventListener('pointercancel', (e) => finishCaliperDrag(e, true));

    // Click-to-inspect ion subplot (Grid & Detectability) or open IonZoomModal (Stack single-click)
    this.canvas.addEventListener('click', (e) => {
      if (this.suppressNextCanvasClick) {
        this.suppressNextCanvasClick = false;
        return;
      }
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
            this.setSelectedIonId(this.selectedIonId === hit.spec.ionId ? null : hit.spec.ionId);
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
        const sl = this.lastStackLayout;
        if (!sl) return;
        const hit = this.hitTestStackStrip(x, y, sl);
        if (!hit) return;
        const spec = hit.strip.spec;
        if (this.caliperRange !== null) {
          // Allow double-click to clear an active caliper without opening IonZoomModal
          this.cancelPendingStackClick();
          if (e.detail >= 2) return;
          this.pendingStackClickTimer = window.setTimeout(() => {
            this.pendingStackClickTimer = null;
            this.openIonZoom(spec);
          }, 220);
        } else {
          this.openIonZoom(spec);
        }
        return;
      }

      const hit = this.hitTestSpectraCell(x, y, rect.width, rect.height, visible);
      if (!hit) return;
      const spec = visible[hit.idx];
      uisfx.play('select');
      this.setSelectedIonId(this.selectedIonId === spec.ionId ? null : spec.ionId);
      this.syncInspector();
      this.syncDetectabilityIonSelection();
      this.syncSelectedHighlight();
      this.draw();
    });

    // Double-click any ion subplot (or clear active caliper in Stack mode)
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
        this.cancelPendingStackClick();
        if (this.caliperRange !== null) {
          e.preventDefault();
          this.clearCaliper();
          return;
        }
        const sl = this.lastStackLayout;
        if (!sl) return;
        const hit = this.hitTestStackStrip(x, y, sl);
        if (!hit) return;
        e.preventDefault();
        this.openIonZoom(hit.strip.spec);
        return;
      }

      const hit = this.hitTestSpectraCell(x, y, rect.width, rect.height, visible);
      if (!hit) return;
      e.preventDefault();
      this.openIonZoom(visible[hit.idx]);
    });

    // Crosshair hover interaction (rAF-coalesced to avoid per-event reflow & redraw)
    const processPointerMove = (e: PointerEvent) => {
      const rect = this.canvas.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      const visible = this.getVisibleSpectra();
      if (visible.length === 0) return;

      // Active Shift+Drag bidirectional velocity brush
      if (
        this.velocityBrushDrag &&
        (this.velocityBrushDrag.pointerId === e.pointerId ||
          this.velocityBrushDrag.pointerId === 0 ||
          e.pointerId === 0)
      ) {
        if (Math.abs(x - this.velocityBrushDrag.startX) >= 4) {
          this.velocityBrushDrag.dragging = true;
        }
        if (this.velocityBrushDrag.dragging) {
          const curVel = pixelXToVelocity(
            x,
            this.velocityBrushDrag.plotX,
            this.velocityBrushDrag.plotW,
            this.velocityBrushDrag.vWin,
          );
          this.velocityBrushDrag.curVel = curVel;
          this.hoverVel = curVel;
          const vLo = Math.min(this.velocityBrushDrag.startVel, curVel);
          const vHi = Math.max(this.velocityBrushDrag.startVel, curVel);
          this.canvas.style.cursor = 'col-resize';
          const vf = this.getVelocityFrameInfo();
          this.hoverReadout.textContent = `Brush ${vf.vTag} [${formatSignedVelocity(vLo * vf.scale)}, ${formatSignedVelocity(vHi * vf.scale)}] km/s`;
          this.hoverReadout.classList.add('visible');
          this.draw(false);
          return;
        }
      }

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
          this.draw(true);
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
          this.draw(true);
        } else {
          const hadPt = this.hoverDetectPt !== null;
          this.hoverDetectPt = null;
          this.hoverReadout.classList.remove('visible');
          if (hadPt) this.draw(true);
        }
        return;
      }

      if (this.spectraLayoutMode === 'stack') {
        const sl = this.lastStackLayout;
        if (!sl || sl.strips.length === 0) return;

        // Active horizontal drag caliper update
        if (
          this.caliperDrag &&
          (this.caliperDrag.pointerId === e.pointerId || this.caliperDrag.pointerId === 0 || e.pointerId === 0)
        ) {
          const dx = Math.abs(x - this.caliperDrag.startX);
          const dist = Math.hypot(x - this.caliperDrag.startX, y - this.caliperDrag.startY);
          this.caliperDrag.movedPx = Math.max(this.caliperDrag.movedPx, dist);
          if (dx >= 5 || this.caliperDrag.movedPx >= 5) {
            this.caliperDrag.dragging = true;
          }
          if (this.caliperDrag.dragging) {
            const curVel = this.stackXToVel(x, sl);
            const vLo = Math.min(this.caliperDrag.startVel, curVel);
            const vHi = Math.max(this.caliperDrag.startVel, curVel);
            this.caliperRange = [vLo, vHi];
            this.hoverVel = curVel;
            const stripHit = this.hitTestStackStrip(x, y, sl);
            const activeSpec = stripHit?.strip.spec ?? sl.strips[0].spec;
            this.hoverIonIdx = stripHit?.strip.idx ?? 0;
            this.canvas.style.cursor = 'ew-resize';
            this.syncCaliperBadge();
            this.hoverReadout.classList.remove('visible');
            this.scheduleHoverHighlight(activeSpec, (vLo + vHi) * 0.5);
            this.draw(false);
            return;
          }
        }

        const hit = this.hitTestStackStrip(x, y, sl);
        if (hit) {
          const spec = hit.strip.spec;
          const vWin = sl.vWin;
          this.hoverIonIdx = hit.strip.idx;
          if (hit.inPlot) {
            this.canvas.style.cursor = 'crosshair';
            this.hoverVel = hit.vel;
            const pix = Math.max(
              0,
              Math.min(
                spec.velocity.length - 1,
                Math.round(((this.hoverVel + vWin) / (2 * vWin)) * (spec.velocity.length - 1)),
              ),
            );
            const flux = spec.voigtFit[pix] ?? spec.intrinsic[pix] ?? 1;
            let extraTxt = `logN ${spec.logNTotal.toFixed(2)}`;
            if (this.caliperRange) {
              const kin = computeWindowedKinematicsForIon(
                spec,
                this.caliperRange[0],
                this.caliperRange[1],
                store.get().spectraControls.snr,
              );
              const nPart =
                kin.logNAod > 0 ? `${kin.saturated ? '>' : ''}${kin.logNAod.toFixed(2)}` : '—';
              extraTxt = `W ${formatCaliperEw(kin.ewMa)} mÅ  N ${nPart}`;
            }
            const vf = this.getVelocityFrameInfo();
            const vDisp = this.hoverVel * vf.scale;
            const vDispTxt = formatSignedVelocity(vDisp);
            this.hoverReadout.textContent = `${spec.label}  ${vf.vTag} = ${vDispTxt} km/s  F=${flux.toFixed(3)}  ${extraTxt}`;
            this.hoverReadout.classList.add('visible');
            this.scheduleHoverHighlight(spec, this.hoverVel);
          } else {
            this.canvas.style.cursor = 'pointer';
            this.hoverVel = null;
            const m = computeIonMetrics(spec, store.get());
            this.hoverReadout.textContent = `${spec.label}  logN ${spec.logNTotal.toFixed(2)}  EW ${spec.ewMilliA.toFixed(1)} mÅ  Click to zoom`;
            this.hoverReadout.classList.add('visible');
            this.dispatchVelocityHighlight(spec, { vKms: m.vCen, pinned: false });
          }
          this.draw(true);
        } else {
          const hadHover = this.hoverVel !== null || this.hoverIonIdx !== null;
          this.hoverVel = null;
          this.hoverIonIdx = null;
          this.canvas.style.cursor = 'default';
          this.hoverReadout.classList.remove('visible');
          this.syncSelectedHighlight();
          if (hadHover) this.draw(true);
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
        const vf = this.getVelocityFrameInfo();
        const vDisp = this.hoverVel * vf.scale;
        this.hoverReadout.textContent = `${spec.label}  ${vf.vTag}=${vDisp >= 0 ? '+' : ''}${vDisp.toFixed(0)} km/s  F=${flux.toFixed(3)}  logN=${spec.logNTotal.toFixed(2)}${deltaTxt}  EW=${spec.ewMilliA.toFixed(0)} mÅ`;
        this.hoverReadout.classList.add('visible');
        this.scheduleHoverHighlight(spec, this.hoverVel);
        this.draw(true);
      } else {
        this.canvas.style.cursor = 'default';
        this.syncSelectedHighlight();
      }
    };

    this.pointerMoveScheduler = createRafScheduler(() => {
      const ev = this.pendingPointerEv;
      this.pendingPointerEv = null;
      if (ev) processPointerMove(ev);
    });

    this.canvas.addEventListener('pointermove', (e) => {
      this.pendingPointerEv = e;
      this.pointerMoveScheduler.schedule();
    });

    this.canvas.addEventListener('pointerleave', () => {
      this.pointerMoveScheduler?.cancel();
      this.pendingPointerEv = null;
      if (this.caliperDrag?.dragging) return;
      this.hoverVel = null;
      this.hoverIonIdx = null;
      this.hoverDetectPt = null;
      this.canvas.style.cursor = 'default';
      this.hoverReadout.classList.remove('visible');
      this.syncSelectedHighlight();
      this.draw(true);
    });
  }

  private formatHostedImpact(bKpc: number, state: StudioState, compact = false): string {
    const bounds = getPhysicalRayBounds(state.activeObject);
    const toKpc = unitToKpcFactor(bounds.unit);
    const bInUnit = toKpc > 0 ? bKpc / toKpc : bKpc;
    return formatPhysicalLength(bInUnit, bounds.unit, compact);
  }

  private setLocalSurveyMenuOpen(open: boolean): void {
    this.localSurveyMenuOpen = open;
    if (this.localSurveyMenuEl) {
      this.localSurveyMenuEl.hidden = !open;
    }
    if (this.localSurveyCaretBtn) {
      this.localSurveyCaretBtn.setAttribute('aria-expanded', String(open));
    }
  }

  private syncLocalSurveyUi(state: StudioState): void {
    const isLocal =
      state.engineMode === 'rust-local' ||
      Boolean(state.activeObject.hdf5Path) ||
      state.activeObject.id.startsWith('native-');
    if (this.localSurveyWrapEl) {
      this.localSurveyWrapEl.hidden = !isLocal;
    }
    if (!isLocal) {
      this.setLocalSurveyMenuOpen(false);
      return;
    }
    const hasSurvey =
      this.localSurveyObjectId === state.activeObject.id && this.localSurveyEntries.length > 0;
    if (this.localSurveyBtn) {
      this.localSurveyBtn.disabled = this.localSurveyBusy;
      this.localSurveyBtn.classList.toggle('is-busy', this.localSurveyBusy);
      if (this.localSurveyBusy) {
        this.localSurveyBtn.dataset.tip = `Casting ${this.localSurveySelectedCount} SALSA Voronoi rays in parallel…`;
      } else if (hasSurvey && this.localSurveyElapsedMs !== null) {
        const sec = (this.localSurveyElapsedMs / 1000).toFixed(2);
        this.localSurveyBtn.dataset.tip = `Re-cast survey (last: ${this.localSurveyEntries.length} rays in ${sec}s, ${this.localSurveyModel})`;
      } else {
        this.localSurveyBtn.dataset.tip = `Cast ${this.localSurveySelectedCount} exact SALSA rays in parallel (/api/simulation/cast-survey)`;
      }
    }
    if (this.localSurveyCaretBtn) {
      this.localSurveyCaretBtn.disabled = this.localSurveyBusy;
    }
    if (this.localSurveyLabelEl) {
      if (this.localSurveyBusy) {
        this.localSurveyLabelEl.textContent = 'Casting…';
      } else if (hasSurvey && this.localSurveyElapsedMs !== null) {
        const ms = this.localSurveyElapsedMs;
        const timeStr = ms < 1000 ? `${Math.round(ms)}ms` : `${(ms / 1000).toFixed(1)}s`;
        this.localSurveyLabelEl.textContent = `${this.localSurveyEntries.length} (${timeStr})`;
      } else {
        this.localSurveyLabelEl.textContent = `Survey ${this.localSurveySelectedCount}`;
      }
    }
    if (this.localSurveyMenuEl) {
      this.localSurveyMenuEl.querySelectorAll<HTMLButtonElement>('[data-survey-rays]').forEach((btn) => {
        const n = Number(btn.dataset.surveyRays);
        btn.classList.toggle('active', n === this.localSurveySelectedCount);
      });
    }
  }

  private buildLocalSurveyHostedMeta(entry: HostedSightlineEntry, idx: number): HostedSightlineMeta {
    const entries = this.localSurveyEntries;
    const elapsedTxt =
      this.localSurveyElapsedMs !== null
        ? `${(this.localSurveyElapsedMs / 1000).toFixed(2)}s`
        : 'live';
    return {
      sid: entry.id,
      bKpc: Number.isFinite(entry.b_kpc) ? entry.b_kpc : 0,
      azimuthDeg: deriveEntryAzimuthDeg(entry),
      inclinationDeg: deriveEntryInclinationDeg(entry),
      orientation: entry.orientation || 'edge-on',
      vSys: Number(entry.v_sys) || 0,
      totalComponents: 0,
      catalogSize: entries.length,
      sightlineIndex: Math.max(0, idx),
      entryIds: entries.map((e) => e.id),
      entries,
      provenanceLabel: `Local SALSA Survey (${entries.length} rays, ${elapsedTxt})`,
      cacheStatus: 'LOCAL-SURVEY',
      componentsByIonId: {},
    };
  }

  async castLocalSurvey(nRays?: number): Promise<CastLocalSurveyResponse | null> {
    const st = store.get();
    const obj = st.activeObject;
    const isLocal =
      st.engineMode === 'rust-local' ||
      Boolean(obj.hdf5Path) ||
      obj.id.startsWith('native-');
    if (!isLocal) return null;

    const targetRays =
      typeof nRays === 'number' && Number.isFinite(nRays)
        ? Math.max(8, Math.min(256, Math.round(nRays)))
        : this.localSurveySelectedCount;
    if (targetRays === 36 || targetRays === 64 || targetRays === 100) {
      this.localSurveySelectedCount = targetRays;
    }

    this.localSurveyAbort?.abort();
    const ctrl = new AbortController();
    this.localSurveyAbort = ctrl;
    this.localSurveyBusy = true;
    uisfx.play('ray');
    this.syncLocalSurveyUi(st);

    try {
      const model = this.getSelectedCloudyModel();
      const res = await castLocalSimulationSurvey({
        n_rays: targetRays,
        model,
        signal: ctrl.signal,
      });
      if (ctrl.signal.aborted || store.get().activeObject.id !== obj.id) {
        return null;
      }

      this.localSurveyBusy = false;
      this.localSurveyObjectId = obj.id;
      this.localSurveyEntries = res.entries;
      this.localSurveyElapsedMs = res.elapsed_ms;
      this.localSurveyModel = res.model;

      const localCatalog: HostedCatalog = {
        version: 2,
        ions: res.ions,
        galaxy: res.galaxy,
        entries: res.entries,
      };
      const localSurveyMeta = {
        nRays: res.n_rays,
        elapsedMs: res.elapsed_ms,
        model: res.model,
      };
      if (this.analysisView) {
        this.analysisView.setLocalSurveyCatalog(obj.id, localCatalog, localSurveyMeta);
      } else {
        this.pendingAnalysisLocalSurvey = {
          objectId: obj.id,
          catalog: localCatalog,
          meta: localSurveyMeta,
        };
      }

      this.finderCatalogObjectId = obj.id;
      this.finderCatalogEntries = res.entries;
      this.resetSightlineFinderFilter({ silent: true });

      const firstEntry = res.entries[0] ?? null;
      if (firstEntry) {
        this.activeHosted = this.buildLocalSurveyHostedMeta(firstEntry, 0);
      }

      window.dispatchEvent(
        new CustomEvent('cgs:local-survey-ready', {
          detail: {
            objectId: obj.id,
            entries: res.entries,
            nRays: res.n_rays,
            elapsedMs: res.elapsed_ms,
            model: res.model,
            bMinKpc: res.b_min_kpc,
            bMaxKpc: res.b_max_kpc,
          },
        }),
      );

      this.syncLocalSurveyUi(store.get());
      this.syncProvenance(store.get());
      if (firstEntry) {
        this.selectHostedSightline({ sid: firstEntry.id }, { dispatchEvent: true });
      }
      this.syncAnalysisView(store.get());
      return res;
    } catch (err) {
      if (ctrl.signal.aborted) return null;
      this.localSurveyBusy = false;
      this.syncLocalSurveyUi(store.get());
      const msg = err instanceof Error ? err.message : 'Local survey ray-cast failed';
      window.dispatchEvent(
        new CustomEvent('cgs:local-survey-error', {
          detail: { message: msg },
        }),
      );
      return null;
    }
  }

  private syncProvenance(state: StudioState): void {
    this.syncLocalSurveyUi(state);
    const isLocal =
      state.engineMode === 'rust-local' ||
      Boolean(state.activeObject.hdf5Path) ||
      state.activeObject.id.startsWith('native-');
    const bounds = getPhysicalRayBounds(state.activeObject);
    const physB = Math.max(0, Math.min(bounds.maxImpact, state.ray.impactB * bounds.halfBox));
    const isExternalSalsaOnly =
      this.externalSalsaMode === 'spectra_only' && this.externalSalsaPayload !== null;
    const hasLocalSurvey =
      !isExternalSalsaOnly &&
      isLocal &&
      this.localSurveyObjectId === state.activeObject.id &&
      this.localSurveyEntries.length > 1 &&
      this.activeHosted !== null;
    const isHostedActive =
      !isExternalSalsaOnly && !isLocal && this.lastSource === 'hf-cloud' && this.activeHosted !== null;
    const isSynthetic = !isExternalSalsaOnly && this.lastSource === 'synthetic';

    const cleanProvenance = sanitizeDots(this.lastProvenance || '');
    const salsaProv =
      isExternalSalsaOnly && this.externalSalsaPayload && this.tngClientMod
        ? this.tngClientMod.buildSalsaSpectraOnlyProvenance(this.externalSalsaPayload)
        : null;
    const badgeText = salsaProv
      ? salsaProv.badgeText
      : isSynthetic
        ? 'Offline preview'
        : isHostedActive
          ? cleanProvenance || 'THOR / CLOUDY c17.03 (HF SSD)'
          : 'Live Rust SALSA + CLOUDY';

    if (this.provenanceBadgeEl) {
      this.provenanceBadgeEl.textContent = badgeText;
      const badgeTip = salsaProv
        ? salsaProv.title
        : isSynthetic
          ? cleanProvenance
          : '';
      if (badgeTip) {
        this.provenanceBadgeEl.setAttribute('data-tip-title', badgeText);
        this.provenanceBadgeEl.setAttribute('data-tip', badgeTip);
      } else {
        this.provenanceBadgeEl.removeAttribute('data-tip-title');
        this.provenanceBadgeEl.removeAttribute('data-tip');
      }
      this.provenanceBadgeEl.style.color = salsaProv
        ? 'var(--accent-text)'
        : isSynthetic
          ? 'var(--gold)'
          : isHostedActive
            ? 'var(--text-secondary)'
            : 'var(--emerald)';
    }

    if (this.provenanceDetailEl) {
      if (salsaProv) {
        this.provenanceDetailEl.innerHTML = salsaProv.segments
          .map((seg) => `<span>${escapeHtml(seg)}</span>`)
          .join('<span class="v-sep" aria-hidden="true"></span>');
        this.provenanceDetailEl.setAttribute('data-tip-title', 'SALSA Spectrum Provenance');
        this.provenanceDetailEl.setAttribute('data-tip', salsaProv.title);
      } else if (isSynthetic) {
        const bTxt = formatPhysicalLength(physB, bounds.unit, false);
        this.provenanceDetailEl.innerHTML = `<span>JS synthesizer</span><span class="v-sep" aria-hidden="true"></span><span>b = ${escapeHtml(bTxt)}</span>`;
        this.provenanceDetailEl.setAttribute('data-tip-title', 'Offline Preview');
        this.provenanceDetailEl.setAttribute('data-tip', 'No server reached: procedural spectra, not simulation data.');
      } else if (isHostedActive && this.activeHosted) {
        const bTxt = this.formatHostedImpact(this.activeHosted.bKpc, state, false);
        const compTxt =
          this.activeHosted.totalComponents > 0
            ? `${this.activeHosted.totalComponents} comps`
            : `${this.spectra.length} ions`;
        this.provenanceDetailEl.innerHTML = `<span>${escapeHtml(this.activeHosted.sid)}</span><span class="v-sep" aria-hidden="true"></span><span>b = ${escapeHtml(bTxt)}</span><span class="v-sep" aria-hidden="true"></span><span>${escapeHtml(compTxt)}</span>`;
        this.provenanceDetailEl.setAttribute('data-tip-title', `Sightline ${this.activeHosted.sid}`);
        this.provenanceDetailEl.setAttribute(
          'data-tip',
          `${this.activeHosted.orientation}, b = ${this.activeHosted.bKpc.toFixed(2)} kpc, φ = ${Math.round(this.activeHosted.azimuthDeg)}°, cache: ${this.activeHosted.cacheStatus}`,
        );
      } else if (hasLocalSurvey && this.activeHosted) {
        const bTxt = this.formatHostedImpact(this.activeHosted.bKpc, state, false);
        this.provenanceDetailEl.innerHTML = `<span>${escapeHtml(this.activeHosted.sid)}</span><span class="v-sep" aria-hidden="true"></span><span>b = ${escapeHtml(bTxt)}</span><span class="v-sep" aria-hidden="true"></span><span>${this.localSurveyEntries.length} rays</span>`;
        this.provenanceDetailEl.setAttribute('data-tip-title', `Local SALSA Sightline ${this.activeHosted.sid}`);
        this.provenanceDetailEl.setAttribute(
          'data-tip',
          `b = ${this.activeHosted.bKpc.toFixed(2)} kpc, φ = ${Math.round(this.activeHosted.azimuthDeg)}°`,
        );
      } else if (isLocal) {
        const bTxt = formatPhysicalLength(physB, bounds.unit, false);
        this.provenanceDetailEl.innerHTML = `<span>Local HDF5</span><span class="v-sep" aria-hidden="true"></span><span>b = ${escapeHtml(bTxt)}</span>`;
        this.provenanceDetailEl.setAttribute('data-tip-title', 'Local HDF5 Synthesis');
        this.provenanceDetailEl.setAttribute('data-tip', 'Live Rust KD-tree SALSA + CLOUDY c17.03 synthesis.');
      } else {
        const modeLabel = store.isCustomRayActive() ? 'Custom ray' : 'Rust fallback';
        const bTxt = formatPhysicalLength(physB, bounds.unit, false);
        this.provenanceDetailEl.innerHTML = `<span>${escapeHtml(modeLabel)}</span><span class="v-sep" aria-hidden="true"></span><span>b = ${escapeHtml(bTxt)}</span>`;
        this.provenanceDetailEl.setAttribute('data-tip-title', modeLabel);
        this.provenanceDetailEl.setAttribute('data-tip', 'Live Rust SALSA + CLOUDY synthesis.');
      }

      const physSettings = settingsStore.get();
      const cosmo = getCosmologyPresetSpec(physSettings.cosmologyPreset);
      const activeModel =
        this.lastProvenanceCapsule?.cloudy_table ?? this.getSelectedCloudyModel();
      const frameTag = physSettings.velocityFrame === 'observed' ? 'obs' : 'rest';
      const zCosmo = getObservatoryState().zObs || state.activeObject.redshift || 0;
      const dAMpc = computeAngularDiameterDistanceMpc(zCosmo, physSettings.cosmologyPreset);
      const kpcPerArcsec = computeKpcPerArcsec(zCosmo, physSettings.cosmologyPreset);
      const rVirScale = computeVirialRadiusScale(physSettings.cosmologyPreset, zCosmo);
      const bKpcVal = (isHostedActive || hasLocalSurvey) && this.activeHosted ? this.activeHosted.bKpc : physB;
      const thetaArcsec = kpcPerArcsec > 0 ? bKpcVal / kpcPerArcsec : 0;
      this.provenanceDetailEl.dataset.ionizationModel = activeModel;
      this.provenanceDetailEl.dataset.cosmologyPreset = physSettings.cosmologyPreset;
      this.provenanceDetailEl.dataset.velocityFrame = physSettings.velocityFrame;
      this.provenanceDetailEl.dataset.rVirScale = rVirScale.toFixed(4);
      const cosmoParts = [
        `${cosmo.label} (H0=${cosmo.H0})`,
        dAMpc > 0 ? `D_A=${dAMpc.toFixed(1)} Mpc, θ_b=${thetaArcsec.toFixed(1)}″` : `R_vir×${rVirScale.toFixed(3)}`,
      ];
      const existingTip = this.provenanceDetailEl.getAttribute('data-tip') ?? '';
      const physSummary = `${activeModel} | ${cosmoParts.join(', ')} | ${frameTag} frame`;
      this.provenanceDetailEl.setAttribute(
        'data-tip',
        existingTip ? `${existingTip} (${physSummary})` : physSummary,
      );
    }

    const activeBText =
      (isHostedActive || hasLocalSurvey) && this.activeHosted
        ? this.formatHostedImpact(this.activeHosted.bKpc, state, false)
        : formatPhysicalLength(physB, bounds.unit, false);

    this.syncAnomalyChip();
    this.syncMultiMessengerStrip();
    this.syncAbsorberStrip();

    if (this.sightlineNavEl && this.sightlineIndexEl) {
      if ((isHostedActive || hasLocalSurvey) && this.activeHosted && this.activeHosted.catalogSize > 1) {
        this.sightlineNavEl.hidden = false;
        const filtered = this.isSightlineFilterActive();
        this.sightlineNavEl.classList.toggle('is-filtered', filtered);
        if (filtered) {
          const matchCount = this.finderMatches.length;
          const posInMatches = this.finderMatches.findIndex((m) => m.id === this.activeHosted?.sid);
          const posLabel = posInMatches >= 0 ? String(posInMatches + 1) : matchCount > 0 ? '–' : '0';
          this.sightlineIndexEl.innerHTML = `Ray ${posLabel} / ${matchCount} <span class="sightline-filtered-tag">(filtered)</span>`;
          this.sightlineIndexEl.dataset.tip = `${matchCount} matching of ${this.activeHosted.catalogSize} total rays`;
          if (this.sfPrevBtn) {
            this.sfPrevBtn.disabled = matchCount === 0;
            this.sfPrevBtn.dataset.tipTitle = 'Previous matching sightline';
          }
          if (this.sfNextBtn) {
            this.sfNextBtn.disabled = matchCount === 0;
            this.sfNextBtn.dataset.tipTitle = 'Next matching sightline';
          }
        } else {
          this.sightlineIndexEl.textContent = `Ray ${this.activeHosted.sightlineIndex + 1} / ${this.activeHosted.catalogSize}`;
          this.sightlineIndexEl.dataset.tip = 'Query and rank sightlines by Strong O VI, LLS/DLA, Multiphase, Outflow, or Disk geometry.';
          if (this.sfPrevBtn) {
            this.sfPrevBtn.disabled = false;
            this.sfPrevBtn.dataset.tipTitle = 'Previous Sightline';
          }
          if (this.sfNextBtn) {
            this.sfNextBtn.disabled = false;
            this.sfNextBtn.dataset.tipTitle = 'Next Sightline';
          }
        }
        if (this.sightlineBEl) {
          this.sightlineBEl.textContent = `b = ${activeBText}`;
        }
        if (this.sightlineBSoloEl) {
          this.sightlineBSoloEl.hidden = true;
        }
      } else {
        this.sightlineNavEl.hidden = true;
        this.sightlineNavEl.classList.remove('is-filtered');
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
      this.copyLatexBtn.setAttribute('data-tip', `Copy ${count}-ion LaTeX kinematics table`);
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
    this.uvLsfSelect.value = c.uvLsf ?? '';
    // The COS LSF only reaches FUV lines; R (UV) still sets NUV lines and the fits, so it stays visible.
    const lsfRow = this.uvLsfSelect.closest<HTMLElement>('.obs-popover-row');
    if (lsfRow) lsfRow.style.display = c.bandFilter === 'EUV' || c.bandFilter === 'X-ray' ? 'none' : '';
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
      const cosLsf = c.uvLsf && (c.bandFilter === 'ALL' || c.bandFilter === 'UV');
      const rText = cosLsf ? (c.uvLsf === 'cos_g160m_lp4' ? 'COS G160M' : 'COS G130M') : `R ${formatCompactR(rActive)}`;
      this.telemetryPillEl.innerHTML = `<span>${rText}</span><span class="v-sep" aria-hidden="true"></span><span>S/N ${c.snr}</span>`;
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

  private deriveClientAnomalies(spectra: IonSpectrum[]): SightlineAnomalyFlag[] {
    const flags: SightlineAnomalyFlag[] = [];
    let worstSatIon: string | null = null;
    let worstSatDepth = 0;
    let hvcIon: string | null = null;
    let hvcVel = 0;
    let lowSum = 0;
    let lowW = 0;
    let highSum = 0;
    let highW = 0;

    for (const sp of spectra) {
      const flux = sp.intrinsic.length > 0 ? sp.intrinsic : sp.voigtFit;
      let minF = 1.0;
      for (let i = 0; i < flux.length; i++) {
        if (flux[i] < minF) minF = flux[i];
      }
      if (minF <= 0.08 && 1 - minF > worstSatDepth) {
        worstSatDepth = 1 - minF;
        worstSatIon = sp.label;
      }
      const m = computeIonMetrics(sp, store.get());
      const detected = sp.ewMilliA >= 15 || sp.logNTotal >= 12.6;
      if (detected && Number.isFinite(m.vCen)) {
        if (Math.abs(m.vCen) >= 100 && Math.abs(m.vCen) > Math.abs(hvcVel)) {
          hvcVel = m.vCen;
          hvcIon = sp.label;
        }
        const key = (sp.ionId || sp.label).toUpperCase();
        const w = Math.max(1, sp.ewMilliA);
        if (/^(HI|OI|MGII|FEII|SIII|CII)/.test(key)) {
          lowSum += m.vCen * w;
          lowW += w;
        } else if (/^(CIV|NV|OVI|NEVIII|OVII|OVIII)/.test(key)) {
          highSum += m.vCen * w;
          highW += w;
        }
      }
    }

    if (worstSatIon) {
      flags.push({
        kind: 'HiddenSaturation',
        severity: 'warning',
        ion: worstSatIon,
        summary: `Hidden saturation in ${worstSatIon} (AOD column density is a lower limit)`,
      });
    }
    if (lowW > 0 && highW > 0) {
      const offset = Math.abs(highSum / highW - lowSum / lowW);
      if (offset >= 40) {
        flags.push({
          kind: 'MultiphaseKinematicOffset',
          severity: 'info',
          ion: 'Low/High',
          metric_value: offset,
          summary: `Multiphase velocity offset of ${offset.toFixed(0)} km/s between low and high ions`,
        });
      }
    }
    if (hvcIon) {
      flags.push({
        kind: 'HighVelocityCloud',
        severity: 'info',
        ion: hvcIon,
        metric_value: hvcVel,
        summary: `High-velocity component in ${hvcIon} at v = ${hvcVel >= 0 ? '+' : ''}${hvcVel.toFixed(0)} km/s`,
      });
    }
    return flags;
  }

  private syncAnomalyChip(): void {
    if (!this.anomalyChipEl) return;
    const cap = this.lastProvenanceCapsule;
    const anomalies = this.lastAnomalies;
    const parts: string[] = [];
    if (cap) {
      const starsTag = cap.stars_source === 'parttype4' ? 'PartType4' : 'Gas-Proxy';
      parts.push(starsTag);
      if (cap.eeos_applied) parts.push('eEOS');
      if (cap.lut_clamped_fraction > 0.05) {
        parts.push(`LUT ${(cap.lut_clamped_fraction * 100).toFixed(0)}%`);
      }
    }
    if (anomalies.length === 0 && parts.length === 0) {
      this.anomalyChipEl.hidden = true;
      return;
    }

    const hasWarn = anomalies.some((a) => a.severity === 'warning' || a.severity === 'critical');
    this.anomalyChipEl.hidden = false;
    this.anomalyChipEl.classList.toggle('is-warn', hasWarn);
    const label =
      anomalies.length > 0
        ? `${anomalies.length} ${anomalies.length === 1 ? 'Flag' : 'Flags'}`
        : parts[0] || 'Provenance';
    this.anomalyChipEl.innerHTML = `${iconSvg(hasWarn ? 'alert' : 'shield-check', 11)}<span>${escapeHtml(label)}</span>`;
    const tipLines: string[] = [];
    if (cap) {
      tipLines.push(
        `Provenance: ${cap.cloudy_table} | Stars: ${cap.stars_source} | eEOS: ${cap.eeos_applied ? 'applied' : 'off'} | LUT clamped: ${(cap.lut_clamped_fraction * 100).toFixed(1)}%`,
      );
    }
    for (const a of anomalies) {
      tipLines.push(`[${a.kind}] ${a.summary}`);
    }
    this.anomalyChipEl.setAttribute('data-tip-title', 'Sightline Diagnostics');
    this.anomalyChipEl.setAttribute('data-tip', tipLines.join('\n'));
  }

  private formatSciCompact(val: number): string {
    if (!Number.isFinite(val)) return '—';
    const a = Math.abs(val);
    if (a === 0) return '0';
    if (a >= 1e-2 && a < 1e4) return val.toFixed(a >= 100 ? 1 : a >= 10 ? 2 : 3);
    const exp = Math.floor(Math.log10(a));
    const mant = val / Math.pow(10, exp);
    return `${mant.toFixed(2)}e${exp}`;
  }

  private syncAbsorberStrip(): void {
    if (!this.absorberStripEl) return;
    const visible = new Set(this.getVisibleSpectra().map((s) => spectrumIonKey(s.ionId)));
    const velWindow = store.get().spectraControls.velWindow;
    const inWindow = this.lastAbsorbers
      .map((a, i) => ({ a, i }))
      .filter(({ a }) => visible.has(a.ion) && inVelocityWindow(a, velWindow));
    // Cap the strip at the 60 strongest; the badge then shows shown/total.
    const shown = strongestInOrder(inWindow, 60);
    const chips = shown.map(({ a, i }) => {
      const v = signedVelocityLabel(a.vLosKms);
      const name = spacedIonName(a.ion);
      const tip =
        `s ${a.sStartKpc.toFixed(1)} to ${a.sEndKpc.toFixed(1)} kpc, \u03c3_v ${a.sigmaVKms.toFixed(1)} km/s, ` +
        `log T ${a.logT.toFixed(2)}, log nₕ ${a.logNH.toFixed(2)}, log Z ${a.logZ.toFixed(2)}`;
      const label = `${name} absorber, log N ${a.logN.toFixed(1)}, v ${v} km/s; ${tip}`;
      return (
        `<button type="button" class="spectra-abs-chip" data-abs-idx="${i}" data-tip-title="${escapeHtml(name)} Absorber (log N ${a.logN.toFixed(1)}, v ${v} km/s)" data-tip="${escapeHtml(tip)}" aria-label="${escapeHtml(label)}">` +
        `<span class="spectra-mm-k">${escapeHtml(name)}</span>` +
        `<span class="spectra-mm-v">${a.logN.toFixed(1)}</span>` +
        `<span class="spectra-mm-k">${v}</span></button>`
      );
    });
    if (chips.length === 0 || this.viewMode === 'analysis') {
      this.absorberStripEl.hidden = true;
      return;
    }
    this.absorberStripEl.innerHTML =
      `<span class="spectra-mm-badge">SPICE${shown.length < inWindow.length ? ` ${shown.length}/${inWindow.length}` : ''}</span>` +
      `<div class="spectra-mm-items">${chips.join('')}</div>`;
    this.absorberStripEl.hidden = false;
  }

  private syncMultiMessengerStrip(): void {
    if (!this.multiMessengerStripEl) return;
    const mm = this.lastMultiMessenger;
    if (!mm || this.viewMode === 'analysis') {
      this.multiMessengerStripEl.hidden = true;
      return;
    }
    const dmOk = typeof mm.dm_pc_cm3 === 'number' && Number.isFinite(mm.dm_pc_cm3);
    const dmTxt = !dmOk
      ? '\u2014'
      : mm.dm_pc_cm3 >= 100
        ? `${mm.dm_pc_cm3.toFixed(1)} pc cm⁻³`
        : mm.dm_pc_cm3 >= 1
          ? `${mm.dm_pc_cm3.toFixed(2)} pc cm⁻³`
          : `${this.formatSciCompact(mm.dm_pc_cm3)} pc cm⁻³`;
    const rmOk = typeof mm.rm_rad_m2 === 'number' && Number.isFinite(mm.rm_rad_m2);
    const rmSign = rmOk && mm.rm_rad_m2 >= 0 ? '+' : '';
    const rmTxt = !mm.has_bfield
      ? '— (no B)'
      : !rmOk
        ? '\u2014'
        : `${rmSign}${Math.abs(mm.rm_rad_m2) >= 100 ? mm.rm_rad_m2.toFixed(1) : mm.rm_rad_m2.toFixed(2)} rad m⁻²`;
    const yTxt = this.formatSciCompact(mm.compton_y);
    const kszOk = typeof mm.ksz_dt_uk === 'number' && Number.isFinite(mm.ksz_dt_uk);
    const kszSign = kszOk && mm.ksz_dt_uk >= 0 ? '+' : '';
    const kszTxt = !kszOk
      ? '\u2014'
      : Math.abs(mm.ksz_dt_uk) >= 1e-2 || mm.ksz_dt_uk === 0
        ? `${kszSign}${mm.ksz_dt_uk.toFixed(2)} μK`
        : `${kszSign}${this.formatSciCompact(mm.ksz_dt_uk)} μK`;

    this.multiMessengerStripEl.innerHTML =
      `<span class="spectra-mm-badge">FRB / SZ</span>` +
      `<div class="spectra-mm-items">` +
      `<span class="spectra-mm-item"><span class="spectra-mm-k">DM</span><span class="spectra-mm-v">${formatMathHtml(dmTxt)}</span></span>` +
      `<span class="v-sep" aria-hidden="true"></span>` +
      `<span class="spectra-mm-item"><span class="spectra-mm-k">RM</span><span class="spectra-mm-v${mm.has_bfield ? '' : ' is-muted'}">${formatMathHtml(rmTxt)}</span></span>` +
      `<span class="v-sep" aria-hidden="true"></span>` +
      `<span class="spectra-mm-item"><span class="spectra-mm-k">${formatMathHtml('y')}</span><span class="spectra-mm-v">${formatMathHtml(yTxt)}</span></span>` +
      `<span class="v-sep" aria-hidden="true"></span>` +
      `<span class="spectra-mm-item"><span class="spectra-mm-k">${formatMathHtml('Delta T_kSZ')}</span><span class="spectra-mm-v">${formatMathHtml(kszTxt)}</span></span>` +
      `</div>`;
    this.multiMessengerStripEl.setAttribute(
      'data-tip-title',
      `Exact SALSA Voronoi Integrals (L = ${safeFixed(mm.path_length_kpc, 1)} kpc)`,
    );
    this.multiMessengerStripEl.setAttribute(
      'data-tip',
      `FRB DM = ∫ nₑ / (1+z) dl = ${safePrecision(mm.dm_pc_cm3, 5)} pc cm⁻³\n` +
        `Faraday RM = 0.8119 ∫ nₑ (B∥ / (1+z)²) dl = ${mm.has_bfield ? `${safePrecision(mm.rm_rad_m2, 5)} rad m⁻²` : 'unavailable (no B-field in snapshot)'}\n` +
        `tSZ Compton-y = (σT / mₑ c²) ∫ nₑ kB T dl = ${safeExp(mm.compton_y, 3)}\n` +
        `kSZ ΔT = −(σT / c) T(CMB) ∫ nₑ vₗₒₛ dl = ${safePrecision(mm.ksz_dt_uk, 4)} μK (b(kSZ) = ${safeExp(mm.ksz_b, 3)})`,
    );
    this.multiMessengerStripEl.hidden = false;
  }

  private refreshZoomModal(state: StudioState): void {
    if (!this.zoomModal?.isOpen() || !this.zoomIonId) return;
    const refreshed = this.spectra.find((s) => s.ionId === this.zoomIonId);
    if (!refreshed) return;
    this.zoomModal.update(
      {
        spec: refreshed,
        ionList: this.getZoomIonList(),
        hostedMeta: this.activeHosted,
        detailComponents: this.activeHosted?.componentsByIonId[refreshed.ionId] ?? null,
        state,
        sourceLabel: this.lastProvenance,
        provenanceCapsule: this.lastProvenanceCapsule,
        anomalies: this.lastAnomalies,
        onVoigtRefit: (ionId, updated) => this.applyLiveVoigtRefit(ionId, updated),
      },
      { preserveView: true },
    );
  }

  async castRay(): Promise<void> {
    this.pendingInitialCast = false;
    this.abortCtrl?.abort();
    const ctrl = new AbortController();
    this.abortCtrl = ctrl;

    const st = store.get();
    const sentLsfKey = this.buildLsfKey(st);
    // Stale-while-loading zero-flash continuity: dim prior plot instead of clearing canvas
    if (this.spectra.length > 0 && this.canvasWrap) {
      this.canvasWrap.classList.add('is-stale-loading');
      this.canvasWrap.setAttribute('aria-busy', 'true');
    }
    if (this.retryBarEl) {
      this.retryBarEl.hidden = true;
    }
    try {
      const selectedSid = store.getSelectedSightlineId();
      const hasLocalSurvey =
        this.localSurveyObjectId === st.activeObject.id && this.localSurveyEntries.length > 0;
      const matchedLocalIdx =
        hasLocalSurvey && selectedSid
          ? this.localSurveyEntries.findIndex((e) => e.id === selectedSid)
          : -1;
      const matchedLocalEntry =
        matchedLocalIdx >= 0 ? this.localSurveyEntries[matchedLocalIdx] : null;
      const rayEndpoints =
        matchedLocalEntry &&
        Array.isArray(matchedLocalEntry.p0) &&
        Array.isArray(matchedLocalEntry.p1) &&
        matchedLocalEntry.p0.length === 3 &&
        matchedLocalEntry.p1.length === 3
          ? { p0: matchedLocalEntry.p0, p1: matchedLocalEntry.p1 }
          : null;

      const res = await castSightlineRay({
        engineMode: st.engineMode,
        object: st.activeObject,
        ray: st.ray,
        controls: st.spectraControls,
        sightlineId: selectedSid,
        customRay: store.isCustomRayActive(),
        matchRayGeometry: store.shouldMatchNearestSightline(),
        rayEndpoints,
        model: this.getSelectedCloudyModel(),
        bypassLsf: settingsStore.get().lsfMode === 'none',
        signal: ctrl.signal,
      });
      if (ctrl.signal.aborted) return;
      this.spectra = res.spectra;
      this.lastSource = res.source;
      this.lastNoiseSeed = BigInt(res.noiseSeed ?? 42);
      this.lastProvenance = sanitizeDots(res.provenance);
      if (res.error && this.retryBarEl && this.retryMsgEl) {
        this.retryMsgEl.textContent = `Server unavailable: ${res.error}`.slice(0, 90);
        this.retryBarEl.hidden = false;
      }
      this.lastProvenanceCapsule = res.provenanceCapsule ?? null;
      this.lastMultiMessenger = res.multiMessenger ?? null;
      this.lastAbsorbers = res.absorbers ?? [];
      this.anomaliesDerived = !(Array.isArray(res.anomalies) && res.anomalies.length > 0);
      this.lastAnomalies = this.anomaliesDerived
        ? this.deriveClientAnomalies(res.spectra)
        : (res.anomalies ?? []);
      // R or S/N moved while this cast was in flight: catch up without dropping the result.
      const curSt = store.get();
      if (this.buildLsfKey(curSt) !== sentLsfKey) {
        const hasTabulatedUvLsf =
          Boolean(curSt.spectraControls.uvLsf) && settingsStore.get().lsfMode !== 'none';
        if (res.source === 'rust-local' && !hasTabulatedUvLsf) {
          this.reconvolveSpectra(curSt);
        } else {
          this.scheduleCast();
        }
      }
      if (res.hosted) {
        this.activeHosted = res.hosted;
      } else if (hasLocalSurvey) {
        const activeIdx = matchedLocalIdx >= 0 ? matchedLocalIdx : 0;
        const activeEntry = this.localSurveyEntries[activeIdx];
        this.activeHosted = activeEntry
          ? this.buildLocalSurveyHostedMeta(activeEntry, activeIdx)
          : null;
      } else {
        this.activeHosted = null;
      }
      if (res.hosted?.entries && res.hosted.entries.length > 0) {
        const objId = store.get().activeObject.id;
        if (this.finderCatalogObjectId !== objId || this.finderCatalogEntries.length !== res.hosted.entries.length) {
          this.finderCatalogObjectId = objId;
          this.finderCatalogEntries = res.hosted.entries;
        }
        this.recomputeSightlineFinder();
      } else if (this.sightlineFinderOpen) {
        this.renderSightlineFinderRows();
      }
      this.lastLosProfile =
        res.source === 'rust-local' && Array.isArray(res.losProfile) && res.losProfile.length > 0
          ? res.losProfile
          : null;
      this.analysisView?.setLosProfile(this.lastLosProfile);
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
      this.refreshZoomModal(latestState);
      this.syncSalsaBanner();
      this.canvasWrap?.classList.remove('is-stale-loading');
      this.canvasWrap?.removeAttribute('aria-busy');
      this.draw();
    } catch (err) {
      if (ctrl.signal.aborted) return;
      this.canvasWrap?.classList.remove('is-stale-loading');
      this.canvasWrap?.removeAttribute('aria-busy');
      if (this.retryBarEl && this.retryMsgEl) {
        const msg = err instanceof Error ? err.message : 'Sightline synthesis failed';
        this.retryMsgEl.textContent = msg.slice(0, 90);
        this.retryBarEl.hidden = false;
      }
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
        pixelSnrFor(spec, st.spectraControls.snr),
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

  async copyCaliperLatexTable(): Promise<string> {
    if (!this.caliperRange) return '';
    const st = store.get();
    const ordered = this.getOrderedStackSpectra();
    if (ordered.length === 0) return '';

    const vLo = Math.min(this.caliperRange[0], this.caliperRange[1]);
    const vHi = Math.max(this.caliperRange[0], this.caliperRange[1]);
    const snr = st.spectraControls.snr;
    const bounds = getPhysicalRayBounds(st.activeObject);
    const physB = Math.max(0, Math.min(bounds.maxImpact, st.ray.impactB * bounds.halfBox));
    const bKpc =
      this.activeHosted && Number.isFinite(this.activeHosted.bKpc)
        ? this.activeHosted.bKpc
        : physB * bounds.toKpc;

    const kinList = ordered.map((spec) => computeWindowedKinematicsForIon(spec, vLo, vHi, snr));
    const ratios = computeCaliperIonRatios(ordered, kinList);
    const rows = ordered.map((spec, idx) => {
      const atom = getIonAtomicLine(spec.ionId || spec.label, spec.wavelengthA);
      const kin = kinList[idx];
      return {
        ion: spec.label,
        lambda0A: atom.lambda0A,
        ewMa: kin.ewMa,
        ewErrMa: kin.ewErrMa,
        logNAod: kin.logNAod,
        saturated: kin.saturated,
      };
    });

    const latex = formatWindowedLatexTable(
      {
        haloLabel: st.activeObject.name,
        suite: st.activeObject.suite,
        bKpc,
        vMin: vLo,
        vMax: vHi,
      },
      rows,
      ratios,
    );

    uisfx.play('click');
    await copyTextToClipboard(latex);

    if (this.caliperLatexBtn) {
      const nextCount = Number(this.caliperLatexBtn.dataset.copiedCount || '0') + 1;
      this.caliperLatexBtn.dataset.copiedCount = String(nextCount);
      this.caliperLatexBtn.textContent = 'Copied ✓';
      this.caliperLatexBtn.classList.add('active');
      if (this.caliperLatexTimer !== null) window.clearTimeout(this.caliperLatexTimer);
      this.caliperLatexTimer = window.setTimeout(() => {
        this.caliperLatexTimer = null;
        this.caliperLatexBtn.textContent = 'LaTeX';
        this.caliperLatexBtn.classList.remove('active');
      }, 2800);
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
    a.download = `halosight_spectra_${safeId}.csv`;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  private getVisibleSpectra(): IonSpectrum[] {
    if (this.viewMode === 'detectability') return this.spectra;
    const filter = store.get().spectraControls.bandFilter;
    if (filter === 'ALL') return this.spectra;
    return this.spectra.filter((s) => s.band === filter);
  }

  resize(): void {
    if (this.viewMode === 'analysis') {
      this.analysisView?.resize();
      return;
    }
    const w = this.canvasWrap.clientWidth;
    const h = this.canvasWrap.clientHeight;
    if (w <= 0 || h <= 0) return;
    this.canvasWrapCssW = w;
    this.canvasWrapCssH = h;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.canvas.width = Math.round(w * dpr);
    this.canvas.height = Math.round(h * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.draw();
  }

  private drawSpectraHoverOverlay(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    visible: IonSpectrum[],
    pal: ThemePalette,
    st: StudioState,
  ): void {
    if (this.viewMode === 'detectability') {
      const dl = this.lastDetectLayout;
      if (!dl || !this.hoverDetectPt) return;
      ctx.save();
      ctx.beginPath();
      ctx.rect(dl.plotX, dl.plotY, dl.plotW, dl.plotH);
      ctx.clip();
      ctx.strokeStyle = pal.borderStrong;
      ctx.lineWidth = 1;
      ctx.setLineDash([2, 2]);
      ctx.beginPath();
      ctx.moveTo(this.hoverDetectPt.x, dl.plotY);
      ctx.lineTo(this.hoverDetectPt.x, dl.plotY + dl.plotH);
      ctx.moveTo(dl.plotX, this.hoverDetectPt.y);
      ctx.lineTo(dl.plotX + dl.plotW, this.hoverDetectPt.y);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();
      return;
    }

    if (this.spectraLayoutMode === 'stack') {
      const sl = this.lastStackLayout;
      if (!sl || this.hoverVel === null) return;
      const { plotX, plotY, plotW, axisY, vWin } = sl;
      const mapX = (v: number) => plotX + ((v + vWin) / (2 * vWin)) * plotW;
      const hx = Math.max(plotX + 1, Math.min(plotX + plotW - 1, mapX(this.hoverVel)));
      const vf = this.getVelocityFrameInfo();
      ctx.save();
      ctx.strokeStyle = pal.gold;
      ctx.globalAlpha = 0.92;
      ctx.lineWidth = 1.35;
      ctx.beginPath();
      ctx.moveTo(hx, plotY);
      ctx.lineTo(hx, axisY);
      ctx.stroke();

      const vPillTxt = `${vf.vTag} = ${formatSignedVelocity(this.hoverVel * vf.scale)} km/s`;
      ctx.font = `600 10.5px ${UI_MONO}`;
      const pillW = Math.ceil(ctx.measureText(vPillTxt).width) + 10;
      const pillH = 17;
      const pillX = Math.max(plotX + 2, Math.min(plotX + plotW - pillW - 2, hx - pillW / 2));
      const pillY = axisY + 3;

      ctx.globalAlpha = 1;
      ctx.fillStyle = pal.isLight ? '#fffdf7' : '#18150f';
      ctx.strokeStyle = pal.gold;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(pillX, pillY, pillW, pillH, 4);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = pal.accentText;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(vPillTxt, pillX + pillW / 2, pillY + pillH / 2 + 0.5);
      ctx.restore();
      return;
    }

    // Grid mode: hovered card border + synchronized velocity crosshair across all panels
    if (this.hoverVel === null && this.hoverIonIdx === null) return;
    const { cols, pad, cellW, cellH } = this.computeGridLayout(w, h, visible.length);
    const vWin = st.spectraControls.velWindow;

    ctx.save();
    for (let idx = 0; idx < visible.length; idx++) {
      const spec = visible[idx];
      const col = idx % cols;
      const row = Math.floor(idx / cols);
      const x0 = pad.left + col * cellW + 4;
      const y0 = pad.top + row * cellH + 4;
      const pw = cellW - 8;
      const ph = cellH - 8;
      if (pw < 20 || ph < 20) continue;

      if (this.hoverIonIdx === idx && this.selectedIonId !== spec.ionId) {
        ctx.strokeStyle = pal.accentBorder;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.roundRect(x0, y0, pw, ph, 6);
        ctx.stroke();
      }

      if (this.hoverVel !== null) {
        const plotX = x0 + 7;
        const plotY = y0 + 24;
        const plotW = pw - 14;
        const plotH = ph - 30;
        if (plotW <= 4 || plotH <= 4) continue;
        const hx = plotX + ((this.hoverVel + vWin) / (2 * vWin)) * plotW;
        ctx.strokeStyle = pal.accentBorder;
        ctx.lineWidth = 1;
        ctx.setLineDash([2, 2]);
        ctx.beginPath();
        ctx.moveTo(hx, plotY);
        ctx.lineTo(hx, plotY + plotH);
        ctx.stroke();
        ctx.setLineDash([]);
      }
    }
    ctx.restore();
  }

  draw(hoverOnly = false): void {
    if (this.viewMode === 'analysis') return;
    if (this.canvasWrapCssW <= 0 || this.canvasWrapCssH <= 0) {
      const mw = this.canvasWrap.clientWidth;
      const mh = this.canvasWrap.clientHeight;
      if (mw > 0 && mh > 0) {
        this.canvasWrapCssW = mw;
        this.canvasWrapCssH = mh;
      }
    }
    const w = this.canvasWrapCssW;
    const h = this.canvasWrapCssH;
    if (w <= 0 || h <= 0) return;

    const displayCtx = this.ctx;
    const st = store.get();
    const pal = readThemePalette(st.theme === 'light');
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    const visible = this.getVisibleSpectra();
    if (visible.length === 0) {
      displayCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
      displayCtx.clearRect(0, 0, w, h);
      displayCtx.fillStyle = pal.canvasBg;
      displayCtx.fillRect(0, 0, w, h);
      return;
    }

    if (!hoverOnly) {
      this.staticSceneVersion++;
    }
    const staticKey = `${this.staticSceneVersion}|${this.viewMode}|${this.spectraLayoutMode}|${w}x${h}@${dpr}|${st.theme}|${st.colorblindSafe ? 1 : 0}`;
    if (hoverOnly && this.staticLayer && this.staticLayer.key === staticKey) {
      displayCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
      displayCtx.clearRect(0, 0, w, h);
      displayCtx.drawImage(this.staticLayer.canvas, 0, 0, w, h);
      this.drawSpectraHoverOverlay(displayCtx, w, h, visible, pal, st);
      return;
    }

    const layer = ensureStaticLayer(this.staticLayer, w, h, dpr);
    this.staticLayer = layer;
    const ctx = layer ? layer.ctx : displayCtx;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = pal.canvasBg;
    ctx.fillRect(0, 0, w, h);
    ctx.textBaseline = 'alphabetic';
    ctx.textAlign = 'left';

    const finishLayer = () => {
      if (layer) {
        layer.key = staticKey;
        displayCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
        displayCtx.clearRect(0, 0, w, h);
        displayCtx.drawImage(layer.canvas, 0, 0, w, h);
      }
      this.drawSpectraHoverOverlay(displayCtx, w, h, visible, pal, st);
    };

    this.renderStaticSpectraToContext(ctx, w, h, pal, st, visible);
    finishLayer();
  }

  /**
   * Renders the spectra panel onto a 2x HiDPI offscreen canvas in an explicit
   * publication theme ('light' | 'dark') without mutating live UI state.
   */
  renderExportCanvas(themeOverride?: 'light' | 'dark'): HTMLCanvasElement | null {
    const visible = this.getVisibleSpectra();
    if (visible.length === 0) return null;
    const baseW = Math.max(680, this.canvasWrapCssW || this.canvasWrap.clientWidth || 680);
    const baseH = Math.max(520, this.canvasWrapCssH || this.canvasWrap.clientHeight || 520);
    const scale = 2;
    const off = document.createElement('canvas');
    off.width = Math.round(baseW * scale);
    off.height = Math.round(baseH * scale);
    const ctx = off.getContext('2d');
    if (!ctx) return null;

    const st = store.get();
    const isLight = themeOverride !== undefined ? themeOverride === 'light' : st.theme === 'light';
    const pal = readThemePalette(isLight);
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    ctx.clearRect(0, 0, baseW, baseH);
    ctx.fillStyle = pal.canvasBg;
    ctx.fillRect(0, 0, baseW, baseH);
    ctx.textBaseline = 'alphabetic';
    ctx.textAlign = 'left';
    const prevStackLayout = this.lastStackLayout;
    const prevDetectLayout = this.lastDetectLayout;
    try {
      this.renderStaticSpectraToContext(ctx, baseW, baseH, pal, st, visible);
    } finally {
      this.lastStackLayout = prevStackLayout;
      this.lastDetectLayout = prevDetectLayout;
    }
    return off;
  }

  private renderStaticSpectraToContext(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    pal: ThemePalette,
    st: StudioState,
    visible: IonSpectrum[],
  ): void {
    const c = st.spectraControls;

    if (this.viewMode === 'detectability') {
      ctx.save();
      this.drawDetectability(ctx, w, h, visible, pal, st, true);
      ctx.restore();
      return;
    }

    if (this.spectraLayoutMode === 'stack') {
      ctx.save();
      this.drawVelocityStack(ctx, w, h, pal, st, true);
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

      // Panel card background (hovered border is drawn in drawSpectraHoverOverlay)
      ctx.fillStyle = isSelected ? pal.cardBgSelected : pal.cardBg;
      ctx.strokeStyle = isSelected ? pal.gold : pal.borderHairline;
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

      // Active GlueViz bidirectional velocity-window brush band [v_min, v_max]
      const selState = selectionStore.get();
      const liveBrushWin: [number, number] | null = this.velocityBrushDrag?.dragging
        ? [
            Math.min(this.velocityBrushDrag.startVel, this.velocityBrushDrag.curVel),
            Math.max(this.velocityBrushDrag.startVel, this.velocityBrushDrag.curVel),
          ]
        : null;
      const activeVelBrush = liveBrushWin
        ? {
            vMin: liveBrushWin[0],
            vMax: liveBrushWin[1],
            color:
              selState.subsets.filter((s) => s.enabled).slice(-1)[0]?.color ?? '#38bdf8',
          }
        : extractActiveVelocityRange(selState.subsets);
      if (activeVelBrush) {
        const bx0 = Math.max(plotX, Math.min(plotX + plotW, mapX(activeVelBrush.vMin)));
        const bx1 = Math.max(plotX, Math.min(plotX + plotW, mapX(activeVelBrush.vMax)));
        const bw = Math.max(1, bx1 - bx0);
        const bandCol = resolveSubsetStrokeColor(activeVelBrush.color, pal.isLight);
        ctx.save();
        ctx.fillStyle = bandCol;
        ctx.globalAlpha = pal.isLight ? 0.12 : 0.14;
        ctx.fillRect(bx0, plotY, bw, plotH);
        ctx.globalAlpha = pal.isLight ? 0.72 : 0.76;
        ctx.strokeStyle = bandCol;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(bx0, plotY);
        ctx.lineTo(bx0, plotY + plotH);
        ctx.moveTo(bx1, plotY);
        ctx.lineTo(bx1, plotY + plotH);
        ctx.stroke();
        ctx.restore();
      }

      // 0) Pinned reference comparison: Overlay | Δ Diff (F_active - F_ref + ±3σ envelope) | Blink
      const refSpec = this.findMatchingRefSpectrum(spec);
      const cmpMode = refSpec ? this.compareMode : 'overlay';

      if (cmpMode === 'diff' && refSpec && refSpec.velocity.length > 1) {
        const actFlux =
          spec.voigtFit.length === spec.velocity.length
            ? spec.voigtFit
            : spec.intrinsic.length === spec.velocity.length
              ? spec.intrinsic
              : spec.noisy;
        const refFlux =
          refSpec.voigtFit.length === refSpec.velocity.length
            ? refSpec.voigtFit
            : refSpec.intrinsic.length === refSpec.velocity.length
              ? refSpec.intrinsic
              : refSpec.noisy;
        const diffLim = 0.85;
        const mapDiffY = (df: number) =>
          plotY + (1 - (Math.max(-diffLim, Math.min(diffLim, df)) + diffLim) / (2 * diffLim)) * plotH;
        const yZeroDiff = mapDiffY(0);
        // Per resolution element on purpose: the difference is between noise-free models, so the
        // envelope marks a 3 sigma difference resolvable per resel, not the per-pixel scatter.
        const sigma3 = Math.min(0.45, (3.0 * Math.SQRT2) / Math.max(2, c.snr));

        ctx.save();
        ctx.beginPath();
        ctx.rect(plotX, plotY, plotW, plotH);
        ctx.clip();

        // ±3σ differential noise envelope
        ctx.fillStyle = pal.isLight ? 'rgba(154, 101, 8, 0.11)' : 'rgba(217, 164, 65, 0.12)';
        ctx.fillRect(
          plotX,
          mapDiffY(sigma3),
          plotW,
          Math.max(1, mapDiffY(-sigma3) - mapDiffY(sigma3)),
        );

        // Zero-difference reference baseline
        ctx.strokeStyle = pal.borderStrong;
        ctx.lineWidth = 1;
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(plotX, yZeroDiff);
        ctx.lineTo(plotX + plotW, yZeroDiff);
        ctx.stroke();
        ctx.setLineDash([]);

        // Interpolate refFlux onto spec.velocity grid and plot ΔF = F_active - F_ref
        const sampleRef = (v: number): number => {
          const rv = refSpec.velocity;
          if (v <= rv[0]) return refFlux[0];
          const last = rv.length - 1;
          if (v >= rv[last]) return refFlux[last];
          let lo = 0;
          let hi = last;
          while (hi - lo > 1) {
            const mid = (lo + hi) >> 1;
            if (rv[mid] <= v) lo = mid;
            else hi = mid;
          }
          const span = Math.max(1e-9, rv[hi] - rv[lo]);
          const t = (v - rv[lo]) / span;
          return refFlux[lo] + t * (refFlux[hi] - refFlux[lo]);
        };

        ctx.strokeStyle = pal.voigtStroke;
        ctx.lineWidth = isSelected ? 1.85 : 1.5;
        ctx.beginPath();
        for (let i = 0; i < spec.velocity.length; i++) {
          const df = actFlux[i] - sampleRef(spec.velocity[i]);
          const px = mapX(spec.velocity[i]);
          const py = mapDiffY(df);
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.stroke();

        // Live ΔEW readout in bottom-left corner of diff subplot
        if (Number.isFinite(spec.ewMilliA) && Number.isFinite(refSpec.ewMilliA)) {
          const dEw = spec.ewMilliA - refSpec.ewMilliA;
          ctx.font = `600 10px ${UI_MONO}`;
          ctx.fillStyle = pal.accentText;
          ctx.textAlign = 'left';
          ctx.textBaseline = 'bottom';
          ctx.fillText(`ΔEW ${dEw >= 0 ? '+' : ''}${dEw.toFixed(0)} mÅ`, plotX + 4, plotY + plotH - 2);
        }
        ctx.restore();
      } else if (cmpMode === 'blink' && refSpec && this.blinkSide === 'ref') {
        const refFlux =
          refSpec.voigtFit.length === refSpec.velocity.length
            ? refSpec.voigtFit
            : refSpec.intrinsic.length === refSpec.velocity.length
              ? refSpec.intrinsic
              : refSpec.noisy;
        ctx.save();
        ctx.beginPath();
        ctx.rect(plotX, plotY, plotW, plotH);
        ctx.clip();
        ctx.strokeStyle = pal.isLight ? '#0072B2' : '#56B4E9';
        ctx.lineWidth = 1.75;
        ctx.beginPath();
        for (let i = 0; i < refSpec.velocity.length; i++) {
          const px = mapX(refSpec.velocity[i]);
          const py = mapY(refFlux[i]);
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.stroke();
        ctx.font = `600 9.5px ${UI_MONO}`;
        ctx.fillStyle = pal.isLight ? '#0072B2' : '#56B4E9';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'bottom';
        ctx.fillText('REF', plotX + 4, plotY + plotH - 2);
        ctx.restore();
      } else {
        if (cmpMode === 'overlay' && refSpec && refSpec.velocity.length > 1) {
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
            ctx.strokeStyle = st.colorblindSafe
              ? '#009E73'
              : pal.isLight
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

        const decBuckets = Math.max(64, Math.floor(plotW));
        const strokeSeries = (velArr: ArrayLike<number>, fluxArr: ArrayLike<number>) => {
          const env =
            velArr.length > decBuckets * 2
              ? decimateMinMaxEnvelope(velArr, fluxArr, decBuckets)
              : null;
          const xs = env ? env.x : velArr;
          const ys = env ? env.y : fluxArr;
          ctx.beginPath();
          for (let i = 0; i < xs.length; i++) {
            const px = mapX(xs[i]);
            const py = mapY(ys[i]);
            if (i === 0) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
          }
          ctx.stroke();
        };

        // 1) Noisy spectrum
        if (c.showNoise && spec.noisy.length > 1) {
          ctx.strokeStyle = pal.noiseStroke;
          ctx.lineWidth = 1;
          strokeSeries(spec.velocity, spec.noisy);
        }

        // 2) Intrinsic unconvolved profile
        if (c.showIntrinsic && spec.intrinsic.length > 1) {
          ctx.strokeStyle = pal.intrinsicStroke;
          ctx.lineWidth = 1.1;
          strokeSeries(spec.velocity, spec.intrinsic);
        }

        // 3) Voigt Fit (LSF-convolved)
        if (c.showVoigtFit && spec.voigtFit.length > 1) {
          ctx.strokeStyle = pal.voigtStroke;
          ctx.lineWidth = isSelected ? 1.85 : 1.5;
          strokeSeries(spec.velocity, spec.voigtFit);
        }

        // 4) GlueViz subset-isolated flux overlay F_subset(v) = exp(-tau_subset(v))
        const losIsRef =
          !this.lastLosProfile ||
          this.lastLosProfile.length === 0 ||
          Boolean(selState.evaluation?.los_is_reference);
        const subsetOverlay = resolveSubsetOverlaySeries(
          spec,
          selState.subsets,
          selState.evaluation?.subset_ion_profiles,
          liveBrushWin,
          losIsRef,
        );
        if (subsetOverlay) {
          this.drawSubsetFluxOverlay(
            ctx,
            subsetOverlay,
            mapX,
            mapY,
            y1,
            plotX,
            plotY,
            plotW,
            plotH,
            pal.isLight,
          );
        }
        if (cmpMode === 'blink') {
          ctx.font = `600 9.5px ${UI_MONO}`;
          ctx.fillStyle = pal.accentText;
          ctx.textAlign = 'left';
          ctx.textBaseline = 'bottom';
          ctx.fillText('ACTIVE', plotX + 4, plotY + plotH - 2);
        }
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

      // Synchronized velocity crosshair is drawn in drawSpectraHoverOverlay so static panels stay cached.

      // Ion label + band dot (hollow circle in Colorblind-Safe mode when saturated or out-of-band)
      const obsState = getObservatoryState();
      const lamObs = observedWavelengthA(spec.wavelengthA, obsState.zObs);
      const outOfBand = !isInObservatoryBand(lamObs, obsState.preset);
      let isSaturated = false;
      const checkFlux = spec.intrinsic.length > 0 ? spec.intrinsic : spec.voigtFit;
      for (let fi = 0; fi < checkFlux.length; fi++) {
        if (checkFlux[fi] <= 0.08) {
          isSaturated = true;
          break;
        }
      }
      const bDotColor = bandColor(spec.band);
      ctx.beginPath();
      ctx.arc(x0 + 10, y0 + 13, 3.2, 0, Math.PI * 2);
      if (st.colorblindSafe && (isSaturated || outOfBand)) {
        ctx.fillStyle = isSelected ? pal.cardBgSelected : pal.cardBg;
        ctx.fill();
        ctx.strokeStyle = bDotColor;
        ctx.lineWidth = 1.6;
        ctx.stroke();
      } else {
        ctx.fillStyle = bDotColor;
        ctx.fill();
      }

      const rightFontSize = pw >= 165 ? 11.5 : 11;
      ctx.font = `500 ${rightFontSize}px ${UI_FONT}`;
      const fullLogN = `log₁₀ N ${spec.logNTotal.toFixed(1)}`;
      const shortLogN = `N ${spec.logNTotal.toFixed(1)}`;
      const useFullLogN = pw >= 148;
      const rightLabel = useFullLogN ? fullLogN : shortLogN;
      const rightW = measureMathText(ctx, rightLabel).width;
      const rightEdge = x0 + pw - 7;

      ctx.fillStyle = isSelected ? pal.accentText : pal.textSecondary;
      drawMathText(ctx, rightLabel, rightEdge, y0 + 17, { align: 'right', baseline: 'alphabetic' });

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
      let actualLeftFontSize = leftFontSize;
      ctx.font = `600 ${actualLeftFontSize}px ${UI_FONT}`;
      if (ctx.measureText(leftLabel).width > maxLeftW) {
        actualLeftFontSize = Math.max(10.5, leftFontSize - 1);
        ctx.font = `600 ${actualLeftFontSize}px ${UI_FONT}`;
        if (ctx.measureText(leftLabel).width > maxLeftW) {
          leftLabel = compactLeftLabel;
        }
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
        const vf = this.getVelocityFrameInfo();
        const vWinDisp = Math.round(vWin * vf.scale);
        ctx.font = `500 11.5px ${UI_FONT}`;
        ctx.fillStyle = pal.textSecondary;
        const tickY = y0 + ph + 17;
        ctx.textAlign = 'left';
        ctx.fillText(`\u2212${vWinDisp}`, plotX, tickY);
        drawMathText(ctx, plotW >= 132 ? '0 km s^-1' : '0', xZero, tickY, { align: 'center' });
        ctx.textAlign = 'right';
        ctx.fillText(`+${vWinDisp}`, plotX + plotW, tickY);
      }
    }
  }

  private drawVelocityStack(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    pal: ThemePalette,
    st: StudioState,
    omitHover = false,
  ): void {
    const ordered = this.getOrderedStackSpectra();
    if (ordered.length === 0) {
      this.lastStackLayout = null;
      return;
    }

    const c = st.spectraControls;
    const vWin = c.velWindow;
    const caliperActive = this.caliperRange !== null;
    const layout = this.computeStackLayout(ctx, w, h, ordered, vWin, caliperActive);
    this.lastStackLayout = layout;

    const { plotX, plotY, plotW, plotH, axisY, strips } = layout;
    const mapX = (v: number) => plotX + ((v + vWin) / (2 * vWin)) * plotW;
    const bandColor = (band: SpectralBand): string =>
      band === 'UV' ? pal.bandUV : band === 'EUV' ? pal.bandEUV : pal.bandXray;

    // Crisp top column headers inside the reserved 32px header lane (zero layout jump when caliper or xcorr activates)
    ctx.save();
    ctx.textBaseline = 'middle';
    const headerMidY = 17;
    const xcorrVisible = !caliperActive && ordered.length >= 2;
    if (!caliperActive && !xcorrVisible) {
      ctx.font = `600 10.5px ${UI_SANS}`;
      ctx.fillStyle = pal.textMuted;
      ctx.textAlign = 'left';
      ctx.fillText('TRANSITION', layout.padLeft + 14, headerMidY);

      const hintTxt =
        plotW >= 240 ? 'Drag horizontally to measure [v1, v2]' : 'Drag to integrate [v1, v2]';
      ctx.font = `500 10.5px ${UI_SANS}`;
      ctx.fillStyle = pal.textMuted;
      ctx.textAlign = 'center';
      ctx.fillText(hintTxt, plotX + plotW * 0.5, headerMidY);
    }
    ctx.font = `600 10.5px ${UI_SANS}`;
    const rightHdrText = caliperActive ? 'W_{r}  log₁₀ N_{AOD}' : 'log₁₀ N [cm⁻²]';
    const rightHdrWidth = Math.ceil(measureMathText(ctx, rightHdrText).width);
    ctx.fillStyle = caliperActive ? pal.accentText : pal.textMuted;
    drawMathText(ctx, rightHdrText, w - layout.padRight - 2, headerMidY, { align: 'right', baseline: 'middle' });
    ctx.restore();

    // Unified publication-grade stack frame behind the aligned velocity panels
    ctx.fillStyle = pal.cardBg;
    ctx.strokeStyle = pal.borderHairline;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(plotX, plotY, plotW, plotH, 6);
    ctx.fill();
    ctx.stroke();

    // Alternating subtle strip backgrounds & hover/selection row highlights across full width
    for (const strip of strips) {
      const isSelected = this.selectedIonId === strip.spec.ionId;
      const isHovered = this.hoverIonIdx === strip.idx;
      if (isSelected) {
        ctx.fillStyle = pal.cardBgSelected;
        ctx.fillRect(layout.padLeft, strip.y, w - layout.padLeft - layout.padRight, strip.h);
        ctx.fillStyle = pal.gold;
        ctx.fillRect(layout.padLeft, strip.y + 2, 2.5, Math.max(4, strip.h - 4));
      } else if (isHovered) {
        ctx.fillStyle = pal.isLight ? 'rgba(154, 101, 8, 0.065)' : 'rgba(220, 168, 67, 0.065)';
        ctx.fillRect(layout.padLeft, strip.y, w - layout.padLeft - layout.padRight, strip.h);
      } else if (strip.idx % 2 === 1) {
        ctx.fillStyle = pal.isLight ? 'rgba(17, 19, 24, 0.022)' : 'rgba(255, 255, 255, 0.016)';
        ctx.fillRect(layout.padLeft, strip.y, w - layout.padLeft - layout.padRight, strip.h);
      }
    }

    // Determine clean major velocity tick positions in the active velocity frame
    const vf = this.getVelocityFrameInfo();
    const vWinDisp = vWin * vf.scale;
    const tickStep = vWinDisp <= 250 ? 100 : vWinDisp <= 650 ? 200 : vWinDisp <= 1050 ? 250 : 500;
    const rawTicks: Array<{ velRest: number; labelVal: number }> = [];
    for (let vd = -Math.floor(vWinDisp / tickStep) * tickStep; vd <= vWinDisp; vd += tickStep) {
      rawTicks.push({ velRest: vd / vf.scale, labelVal: vd });
    }
    if (!rawTicks.some((t) => t.labelVal === 0)) rawTicks.push({ velRest: 0, labelVal: 0 });

    // Continuous vertical major gridlines running across ALL strips
    ctx.save();
    ctx.strokeStyle = pal.gridLine;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (const tk of rawTicks) {
      if (tk.labelVal === 0) continue;
      const gx = Math.round(mapX(tk.velRest)) + 0.5;
      if (gx <= plotX + 2 || gx >= plotX + plotW - 2) continue;
      ctx.moveTo(gx, plotY + 1);
      ctx.lineTo(gx, axisY - 1);
    }
    ctx.stroke();

    // Continuous vertical v = 0 km/s systemic velocity line across ALL strips
    const xZero = Math.round(mapX(0)) + 0.5;
    ctx.strokeStyle = pal.isLight ? 'rgba(17, 19, 24, 0.30)' : 'rgba(244, 245, 247, 0.24)';
    ctx.lineWidth = 1.15;
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(xZero, plotY + 1);
    ctx.lineTo(xZero, axisY - 1);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();

    // Active GlueViz bidirectional velocity-window brush band [v_min, v_max] across all stacked strips
    const selStateStack = selectionStore.get();
    const liveBrushWinStack: [number, number] | null = this.velocityBrushDrag?.dragging
      ? [
          Math.min(this.velocityBrushDrag.startVel, this.velocityBrushDrag.curVel),
          Math.max(this.velocityBrushDrag.startVel, this.velocityBrushDrag.curVel),
        ]
      : null;
    const activeVelBrushStack = liveBrushWinStack
      ? {
          vMin: liveBrushWinStack[0],
          vMax: liveBrushWinStack[1],
          color:
            selStateStack.subsets.filter((s) => s.enabled).slice(-1)[0]?.color ?? '#38bdf8',
        }
      : extractActiveVelocityRange(selStateStack.subsets);
    if (activeVelBrushStack) {
      const bx0 = Math.max(plotX + 1, Math.min(plotX + plotW - 1, mapX(activeVelBrushStack.vMin)));
      const bx1 = Math.max(plotX + 1, Math.min(plotX + plotW - 1, mapX(activeVelBrushStack.vMax)));
      const bw = Math.max(1, bx1 - bx0);
      const bandColStack = resolveSubsetStrokeColor(activeVelBrushStack.color, pal.isLight);
      ctx.save();
      ctx.fillStyle = bandColStack;
      ctx.globalAlpha = pal.isLight ? 0.12 : 0.14;
      ctx.fillRect(bx0, plotY + 1, bw, plotH - 2);
      ctx.globalAlpha = pal.isLight ? 0.76 : 0.8;
      ctx.strokeStyle = bandColStack;
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      ctx.moveTo(bx0, plotY);
      ctx.lineTo(bx0, axisY);
      ctx.moveTo(bx1, plotY);
      ctx.lineTo(bx1, axisY);
      ctx.stroke();
      ctx.restore();
    }

    // Interactive Drag Caliper shaded integration window [v_min, v_max] across ALL strips simultaneously
    if (this.caliperRange) {
      const vLo = Math.min(this.caliperRange[0], this.caliperRange[1]);
      const vHi = Math.max(this.caliperRange[0], this.caliperRange[1]);
      const cx0 = Math.max(plotX + 1, Math.min(plotX + plotW - 1, mapX(vLo)));
      const cx1 = Math.max(plotX + 1, Math.min(plotX + plotW - 1, mapX(vHi)));
      const cw = Math.max(1, cx1 - cx0);

      ctx.save();
      ctx.fillStyle = this.caliperDrag?.dragging
        ? pal.isLight
          ? 'rgba(154, 101, 8, 0.18)'
          : 'rgba(220, 168, 67, 0.19)'
        : pal.isLight
          ? 'rgba(154, 101, 8, 0.13)'
          : 'rgba(220, 168, 67, 0.14)';
      ctx.fillRect(cx0, plotY + 1, cw, plotH - 2);

      // Crisp caliper jaw boundaries & bracket serifs
      ctx.strokeStyle = pal.gold;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(cx0, plotY);
      ctx.lineTo(cx0, axisY);
      ctx.moveTo(cx1, plotY);
      ctx.lineTo(cx1, axisY);
      const serif = Math.min(6, cw * 0.4);
      ctx.moveTo(cx0, plotY + 1);
      ctx.lineTo(cx0 + serif, plotY + 1);
      ctx.moveTo(cx1, plotY + 1);
      ctx.lineTo(cx1 - serif, plotY + 1);
      ctx.moveTo(cx0, axisY - 1);
      ctx.lineTo(cx0 + serif, axisY - 1);
      ctx.moveTo(cx1, axisY - 1);
      ctx.lineTo(cx1 - serif, axisY - 1);
      ctx.stroke();
      ctx.restore();
    }

    // Precompute windowed kinematics for every stacked ion when caliper is active
    const caliperKinByIdx: Array<CaliperKinematicsEntry | null> = this.caliperRange
      ? strips.map((s) =>
          computeWindowedKinematicsForIon(
            s.spec,
            this.caliperRange![0],
            this.caliperRange![1],
            c.snr,
          ),
        )
      : strips.map(() => null);

    // Sync caliper badge, per-cloud ratios, and horizontal clearance from right W_r / log N_AOD header
    const maxBadgeWidthPx = Math.max(180, Math.floor(w - rightHdrWidth - layout.padRight - 24));
    this.syncCaliperBadge(ordered, caliperKinByIdx, maxBadgeWidthPx);

    // Choose consistent right-hand font size so inline caliper readout never clips
    let rightFontPx = caliperActive ? (w >= 540 ? 11.5 : w >= 450 ? 10.5 : 9.5) : 11.5;
    if (caliperActive) {
      const maxRightAvail = layout.rightMetricW - 6;
      for (const candidatePx of [11.5, 11, 10.5, 10, 9.5]) {
        ctx.font = `500 ${candidatePx}px ${UI_MONO}`;
        let widest = 0;
        for (let i = 0; i < strips.length; i++) {
          const kin = caliperKinByIdx[i];
          if (!kin) continue;
          const nStr = kin.logNAod > 0 ? `${kin.saturated ? '>' : ''}${kin.logNAod.toFixed(2)}` : '—';
          const txt = `W ${formatCaliperEw(kin.ewMa)} mÅ  N ${nStr}`;
          const tw = ctx.measureText(txt).width;
          if (tw > widest) widest = tw;
        }
        rightFontPx = candidatePx;
        if (widest <= maxRightAvail) break;
      }
    }

    // Render each stacked ion strip
    for (let i = 0; i < strips.length; i++) {
      const strip = strips[i];
      const spec = strip.spec;
      const isSelected = this.selectedIonId === spec.ionId;
      const isHovered = this.hoverIonIdx === strip.idx;
      const bCol = bandColor(spec.band);

      const mapY = (f: number) =>
        strip.plotY + (1 - Math.max(-0.08, Math.min(1.18, f)) / 1.18) * strip.plotH;
      const y1 = mapY(1.0);
      const y0Line = mapY(0.0);

      // Hairline divider between stacked strips
      if (i > 0) {
        ctx.strokeStyle = pal.borderHairline;
        ctx.lineWidth = 1;
        ctx.beginPath();
        const divY = Math.round(strip.y - 0.5) + 0.5;
        ctx.moveTo(plotX + 1, divY);
        ctx.lineTo(plotX + plotW - 1, divY);
        ctx.stroke();
      }

      // Clipped spectral traces inside strip plot area
      ctx.save();
      ctx.beginPath();
      ctx.rect(plotX + 1, strip.y, plotW - 2, strip.h);
      ctx.clip();

      // Continuum (F=1.0) & zero-flux (F=0.0) subtle reference hairlines
      ctx.strokeStyle = pal.gridLine;
      ctx.lineWidth = 0.9;
      ctx.beginPath();
      ctx.moveTo(plotX + 1, y1);
      ctx.lineTo(plotX + plotW - 1, y1);
      ctx.moveTo(plotX + 1, y0Line);
      ctx.lineTo(plotX + plotW - 1, y0Line);
      ctx.stroke();

      // Subtle absorption shading under F=1.0 for immediate visual legibility across the stack
      const fillSource =
        c.showVoigtFit && spec.voigtFit.length > 1
          ? spec.voigtFit
          : c.showIntrinsic && spec.intrinsic.length > 1
            ? spec.intrinsic
            : null;
      if (fillSource && spec.velocity.length > 1) {
        ctx.save();
        ctx.fillStyle = bCol;
        ctx.globalAlpha = pal.isLight ? 0.08 : 0.095;
        ctx.beginPath();
        ctx.moveTo(mapX(spec.velocity[0]), y1);
        for (let k = 0; k < spec.velocity.length; k++) {
          ctx.lineTo(mapX(spec.velocity[k]), mapY(Math.min(1.0, fillSource[k])));
        }
        ctx.lineTo(mapX(spec.velocity[spec.velocity.length - 1]), y1);
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      }

      // 0) Pinned reference sightline overlay (dashed teal)
      const refSpec = this.findMatchingRefSpectrum(spec);
      if (refSpec && refSpec.velocity.length > 1) {
        const refFlux =
          refSpec.intrinsic.length === refSpec.velocity.length
            ? refSpec.intrinsic
            : refSpec.voigtFit.length === refSpec.velocity.length
              ? refSpec.voigtFit
              : null;
        if (refFlux) {
          ctx.strokeStyle = pal.isLight ? 'rgba(3, 105, 161, 0.68)' : 'rgba(56, 189, 248, 0.72)';
          ctx.lineWidth = 1.15;
          ctx.setLineDash([4, 3]);
          ctx.beginPath();
          for (let k = 0; k < refSpec.velocity.length; k++) {
            const px = mapX(refSpec.velocity[k]);
            const py = mapY(refFlux[k]);
            if (k === 0) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
          }
          ctx.stroke();
          ctx.setLineDash([]);
        }
      }

      // 1) Noisy spectrum
      if (c.showNoise && spec.noisy.length > 1) {
        ctx.strokeStyle = pal.noiseStroke;
        ctx.lineWidth = 1;
        ctx.beginPath();
        for (let k = 0; k < spec.velocity.length; k++) {
          const px = mapX(spec.velocity[k]);
          const py = mapY(spec.noisy[k]);
          if (k === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.stroke();
      }

      // 2) Intrinsic unconvolved profile
      if (c.showIntrinsic && spec.intrinsic.length > 1) {
        ctx.strokeStyle = pal.intrinsicStroke;
        ctx.lineWidth = 1.15;
        ctx.beginPath();
        for (let k = 0; k < spec.velocity.length; k++) {
          const px = mapX(spec.velocity[k]);
          const py = mapY(spec.intrinsic[k]);
          if (k === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.stroke();
      }

      // 3) Voigt fit (LSF-convolved)
      if (c.showVoigtFit && spec.voigtFit.length > 1) {
        ctx.strokeStyle = pal.voigtStroke;
        ctx.lineWidth = isSelected || isHovered ? 1.9 : 1.5;
        ctx.beginPath();
        for (let k = 0; k < spec.velocity.length; k++) {
          const px = mapX(spec.velocity[k]);
          const py = mapY(spec.voigtFit[k]);
          if (k === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.stroke();
      }

      // 3b) GlueViz subset-isolated flux overlay F_subset(v) = exp(-tau_subset(v))
      const stackLosIsRef =
        !this.lastLosProfile ||
        this.lastLosProfile.length === 0 ||
        Boolean(selStateStack.evaluation?.los_is_reference);
      const stackSubsetOverlay = resolveSubsetOverlaySeries(
        spec,
        selStateStack.subsets,
        selStateStack.evaluation?.subset_ion_profiles,
        liveBrushWinStack,
        stackLosIsRef,
      );
      if (stackSubsetOverlay) {
        this.drawSubsetFluxOverlay(
          ctx,
          stackSubsetOverlay,
          mapX,
          mapY,
          y1,
          plotX + 1,
          strip.y,
          plotW - 2,
          strip.h,
          pal.isLight,
        );
      }

      // 4) Voigt component velocity ticks at top of strip
      if (spec.components.length > 0 && (isSelected || this.activeHosted !== null)) {
        const yTickTop = mapY(1.15);
        const yTickBot = mapY(1.03);
        const detailComps = this.activeHosted?.componentsByIonId[spec.ionId];
        ctx.save();
        ctx.strokeStyle = pal.gold;
        ctx.globalAlpha = isSelected || isHovered ? 1.0 : 0.65;
        ctx.lineWidth = isSelected || isHovered ? 1.35 : 1.05;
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

      // Subtle normalized 1 / 0 y-scale ticks on the left inside edge of first & bottom strips (or all when spacious)
      if (strip.plotH >= 32 || i === 0 || i === strips.length - 1) {
        ctx.font = `500 9px ${UI_MONO}`;
        ctx.fillStyle = pal.textMuted;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText('1', plotX + 4, Math.max(strip.y + 6, y1));
        ctx.fillText('0', plotX + 4, Math.min(strip.y + strip.h - 5, y0Line));
      }

      ctx.restore();

      // Left-aligned band dot + crisp 12px semibold ion name + rest wavelength
      const midY = strip.y + strip.h * 0.5;
      const dotX = layout.padLeft + 7;
      ctx.fillStyle = bCol;
      ctx.beginPath();
      ctx.arc(dotX, midY, 2.7, 0, Math.PI * 2);
      ctx.fill();

      ctx.save();
      ctx.beginPath();
      ctx.rect(dotX + 6, strip.y, Math.max(20, plotX - (dotX + 10)), strip.h);
      ctx.clip();
      ctx.font = `600 12px ${UI_SANS}`;
      ctx.fillStyle = isSelected ? pal.accentText : pal.textPrimary;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(spec.label, dotX + 7, midY + 0.5);
      ctx.restore();

      // Right-aligned tabular log N (11.5px) OR inline windowed caliper readout (W ... mÅ  N ...)
      const rightEdge = w - layout.padRight - 2;
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';

      const kin = caliperKinByIdx[i];
      if (kin) {
        const ewStr = formatCaliperEw(kin.ewMa);
        const nStr =
          kin.logNAod > 0 ? `${kin.saturated ? '>' : ''}${kin.logNAod.toFixed(2)}` : '—';
        const readout = `W ${ewStr} mÅ  N ${nStr}`;
        ctx.font = `600 ${rightFontPx}px ${UI_MONO}`;
        ctx.fillStyle = kin.ewMa > 0.2 || kin.logNAod > 0 ? pal.accentText : pal.textMuted;
        ctx.fillText(readout, rightEdge, midY + 0.5);
      } else {
        const useFullLogN = layout.rightMetricW >= 78;
        const logNLabel = useFullLogN
          ? `log_{10} N ${spec.logNTotal.toFixed(2)}`
          : `N ${spec.logNTotal.toFixed(2)}`;
        ctx.font = `500 11px ${UI_SANS}`;
        ctx.fillStyle = isSelected ? pal.accentText : pal.textSecondary;
        drawMathText(ctx, logNLabel, rightEdge, midY + 0.5, { align: 'right', baseline: 'middle' });
      }
    }

    // Re-stroke outer frame spine cleanly on top of strip dividers
    ctx.strokeStyle = pal.borderHairline;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(plotX, plotY, plotW, plotH, 6);
    ctx.stroke();

    // Synchronized vertical gold velocity crosshair across ALL stacked ions simultaneously
    if (!omitHover && this.hoverVel !== null) {
      const hx = Math.max(plotX + 1, Math.min(plotX + plotW - 1, mapX(this.hoverVel)));
      ctx.save();
      ctx.strokeStyle = pal.gold;
      ctx.globalAlpha = 0.92;
      ctx.lineWidth = 1.35;
      ctx.beginPath();
      ctx.moveTo(hx, plotY);
      ctx.lineTo(hx, axisY);
      ctx.stroke();

      // Live v = +XX km/s pill anchored cleanly at the bottom axis
      const vPillTxt = `${vf.vTag} = ${formatSignedVelocity(this.hoverVel * vf.scale)} km/s`;
      ctx.font = `600 10.5px ${UI_MONO}`;
      const pillW = Math.ceil(ctx.measureText(vPillTxt).width) + 10;
      const pillH = 17;
      const pillX = Math.max(plotX + 2, Math.min(plotX + plotW - pillW - 2, hx - pillW / 2));
      const pillY = axisY + 3;

      ctx.globalAlpha = 1;
      ctx.fillStyle = pal.isLight ? '#fffdf7' : '#18150f';
      ctx.strokeStyle = pal.gold;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(pillX, pillY, pillW, pillH, 4);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = pal.accentText;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(vPillTxt, pillX + pillW / 2, pillY + pillH / 2 + 0.5);
      ctx.restore();
    }

    // Shared aligned bottom v [km/s] x-axis ticks & title
    ctx.save();
    ctx.strokeStyle = pal.borderStrong;
    ctx.lineWidth = 1;
    ctx.font = `500 11px ${UI_MONO}`;
    ctx.fillStyle = pal.textSecondary;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';

    // Filter ticks so adjacent labels never collide on narrow viewports
    const minLabelGapPx = 46;
    let lastDrawnX = -Infinity;
    for (const tk of rawTicks) {
      const tx = mapX(tk.velRest);
      if (tx < plotX + 4 || tx > plotX + plotW - 4) continue;

      ctx.beginPath();
      ctx.moveTo(tx, axisY);
      ctx.lineTo(tx, axisY + 4);
      ctx.stroke();

      // Hide static tick text directly underneath live hover velocity pill to avoid overlap
      const blockedByHoverPill =
        this.hoverVel !== null && Math.abs(tx - mapX(this.hoverVel)) < 46;
      if (!blockedByHoverPill && tx - lastDrawnX >= minLabelGapPx) {
        const lbl = tk.labelVal === 0 ? '0' : tk.labelVal > 0 ? `+${tk.labelVal}` : `${tk.labelVal}`;
        ctx.fillText(lbl, tx, axisY + 16);
        lastDrawnX = tx;
      }
    }

    ctx.font = `500 11.5px ${UI_SANS}`;
    ctx.fillStyle = pal.textMuted;
    drawMathText(
      ctx,
      vf.isObsFrame ? 'v_obs [km s^-1]' : 'v [km s^-1]',
      plotX + plotW / 2,
      axisY + 30,
      { align: 'center' },
    );
    ctx.restore();
  }

  private drawDetectability(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    visible: IonSpectrum[],
    pal: ThemePalette,
    st: StudioState,
    omitHover = false,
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
    if (!omitHover && this.hoverDetectPt) {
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
    ctx.font = `500 12px ${UI_SANS}`;
    ctx.fillStyle = pal.textSecondary;
    drawMathText(ctx, 'Resolving Power  R = λ / Δλ', plotX + plotW / 2, plotY + plotH + 39, { align: 'center' });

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
    this.pointerMoveScheduler?.cancel();
    this.pendingPointerEv = null;
    this.unsubStore?.();
    this.unsubStore = null;
    this.unsubComparison();
    this.unsubCompareMode();
    this.unsubObservatory();
    this.unsubShowExplanations();
    this.unsubSettings?.();
    this.unsubSettings = null;
    this.unsubSelection();
    if (this.pendingFrame) {
      cancelAnimationFrame(this.pendingFrame);
      this.pendingFrame = 0;
    }
    this.abortCtrl?.abort();
    this.cancelHoverHighlight();
    this.cancelPendingStackClick();
    if (this.prefetchTimer !== null) {
      window.clearTimeout(this.prefetchTimer);
      this.prefetchTimer = null;
    }
    if (this.copyLatexTimer !== null) {
      window.clearTimeout(this.copyLatexTimer);
      this.copyLatexTimer = null;
    }
    if (this.caliperLatexTimer !== null) {
      window.clearTimeout(this.caliperLatexTimer);
      this.caliperLatexTimer = null;
    }
    window.removeEventListener('message', this.onWindowMessageBound);
    window.removeEventListener('cgs:select-sightline', this.onSelectSightlineBound);
    window.removeEventListener('cgs:step-sightline', this.onStepSightlineBound);
    window.removeEventListener('cgs:zoom-step-ion', this.onZoomStepIonBound);
    window.removeEventListener('click', this.onWindowClickBound);
    window.removeEventListener('keydown', this.onWindowKeyDownBound);
    this.analysisView?.destroy();
  }
}
