import '../styles/spectra-observatory.css';

let spectraInspectorCssReady = false;
let spectraInspectorCssPromise: Promise<boolean> | null = null;
function ensureSpectraInspectorStyles(): Promise<boolean> {
  if (spectraInspectorCssReady) return Promise.resolve(true);
  if (!spectraInspectorCssPromise) {
    spectraInspectorCssPromise = import('../styles/spectra-inspector-bar.css')
      .then(() => {
        spectraInspectorCssReady = true;
        return true;
      })
      .catch(() => {
        spectraInspectorCssPromise = null;
        return false;
      });
  }
  return spectraInspectorCssPromise;
}
import { consumeEscapeEvent, hasOpenModalOverlay } from '../lib/modalOverlayGuard';
import {
  lockGlobalCursor,
  resolveSpectraCursor,
  setElementCursor,
} from '../lib/cursorState';
import { sanitizeErrorMessage } from './ErrorBoundary';
import { isTrustedViewportKeydownMessage, isTrustedViewportRayMessage } from '../lib/mainLifecycleGuards';
import {
  buildLutClampNotice,
  formatLutOutOfRangeAxes,
  parseCompoundRayDiagnostics,
} from '../lib/lutClampNotice';
import {
  API_BASE,
  castLocalSimulationSurvey,
  cachedLineSpectrum,
  castSightlineRay,
  clearLineSpectrumCache,
  fetchCellAttribution,
  fetchLineCatalog,
  fetchLineSpectra,
  castRayEnds,
  lineCastKey,
  type CastSightlineResult,
  type LineCastParams,
  type CellAttributionParams,
  computeVelocityXcorr,
  defaultRayLengthKpc,
  fetchHostedCatalog,
  formatPhysicalLength,
  getPhysicalRayBounds,
  isProceduralServerSnapshot,
  isServerReachable,
  SpectraUnavailableError,
  HOSTED_CELLS_PROVENANCE,
  rayFromStudioAngles,
  LIVE_RUST_PROVENANCE,
  PROCEDURAL_OBJECT_PROVENANCE,
  resolveHostedBaseUrl,
  resolveHostedLibraryBaseUrl,
  SCALE_PHYSICS,
  toServerAssetUrl,
  unitToKpcFactor,
  type CastLocalSurveyResponse,
  type HostedCatalog,
  type HostedComponentDetail,
  type HostedSightlineEntry,
  type HostedSightlineMeta,
  hostedEntryInclinationDeg,
  hostedSelectionRay,
  type VelocityXcorrResult,
} from '../api/coreClient';
import { decimateMinMaxEnvelope } from '../lib/spectralDecimation';
import type {
  CaliperDragState,
  CaliperKinematicsEntry,
  CaliperRatioEntry,
  DetectabilityLayout,
  IonMetrics,
  StackLayout,
  StackStripLayout,
  ThemePalette,
} from './spectra/spectraSharedTypes';
import type {
  SightlineFinderIon,
  SightlineFinderPreset,
  SightlineFinderRow,
  SightlineFinderSort,
} from './spectra/sightlineFinderTools';
import {
  createRafScheduler,
  ensureStaticLayer,
  type OffscreenStaticLayer,
  type RafScheduler,
} from '../utils/canvasPerf';
import { getCappedDpr } from '../utils/canvasHiDpi';
import { safeExp, safeFixed, safePrecision } from '../utils/safeFormat';
import { resolveEffectiveSplitLayout, workspaceRouter } from '../state/workspaceRouter';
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
import { disconnectSwipePillIndicator, syncSwipePillIndicator } from '../lib/swipePill';
import {
  computeKinematics,
  getIonAtomicLine,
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
import { CellContribution } from './spectra/CellContribution';
import {
  cellDataUnavailableReason,
  pathFraction,
  windowFromComponent,
  type AttributedCell,
  type CellAttribution,
} from '../lib/cellContribution';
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
  RayGeometry,
} from '../types';
import { uisfx } from '../utils/uisfx';
import {
  bandResolvingPower,
  continuumPixelSnr,
  reconvolveServerSpectrum,
  serverIonIndex,
} from '../lib/lsf';
import { copyTextWithFeedback, downloadTextFile } from '../lib/exportUtils';
import {
  fitCacheKey,
  fitQuality,
  fitsToCsv,
  formatFitColumn,
  formatFitComponent,
  requestIonFit,
  weakerLinesOf,
  type FitInput,
  type IonFit,
} from './spectra/sightlineFit';
import {
  computeAngularDiameterDistanceMpc,
  computeKpcPerArcsec,
  computeVirialRadiusScale,
  getCosmologyPresetSpec,
  settingsStore,
} from '../state/settingsStore';
import { modelChangeRecasts } from '../lib/castModel';
import { drawMathText, escapeHtml, formatMathHtml, measureMathText, spaceIonLabel } from '../utils/mathFormat';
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
import { renderCoreControlGlassIcon as renderControlGlassIcon } from '../icons/coreControlIcons';
import { renderShellGlassIcon } from '../icons/shellGlassIcons';
import type { IonZoomModal } from './IonZoomModal';
import type { ParsedSpectrumTable } from '../lib/fileDropRouter';
import type {
  TngSightlineEntry,
  TngSpectrumPayload,
} from '../lib/tngSpectraClient';
import { UI_SANS, UI_MONO } from '../utils/typography';
import { DEFAULT_B_TURB_KMS, IONS_16, queueOpenNote, SPECTRA_LINE_CATALOG } from '../data/catalog';
import {
  getLineCatalog,
  lineProvenanceText,
  libraryTags,
  lineTags,
  turbulenceText,
  withoutGeneratedLines,
  type CatalogLine,
} from '../lib/lineCatalog';
import { LinePicker } from './LinePicker';
import {
  GRID_FIT_MAX_PANELS,
  buildPickerLines,
  canonicalLineId,
  effectiveBandFilter,
  filterBySelection,
  gridCanvasHeight,
  gridColumns,
  sameLineIds,
} from '../lib/lineSelection';
import type { SpectraFileSource } from './spectra/caliperExportTools';
import { absorbsOutsideWindow, columnLabels, columnValue } from './spectra/columnLabel';
import {
  fillInclinations,
  formatHostedImpactKpc,
  libraryRayForCast,
  moveLibraryRay,
  publishesGasCells,
} from '../lib/hostedVizCube';
import { moveRay, type RayAngles, type Vec3 } from '../lib/movedRay';
import { gateControl } from '../lib/controlGate';
import {
  drawnCosLsf,
  effectiveUvLsf,
  coldPhaseWarning,
  estimatorLabel,
  rayLabels,
  scaleHasDisk,
  spectraControlRules,
  spectraLsfLabel,
  type SpectraFacts,
  type UvLsfId,
} from '../lib/mapSpectraRules';
import { dispatchSpectraCast } from './explorerHudModel';
import {
  CUSTOM_RAY_SOURCE,
  customRayEntry,
  customRayOutcome,
  customRayProvenanceLabel,
  customRaySupport,
  isRaySlider,
  NO_HOSTED_CELLS,
  hostedCustomRayMeta,
  type CustomRayCells,
  type CustomRayResult,
  localSurveyOwnsImpact,
  rememberCastLine,
  rememberCustomRay,
  type CustomRayRequest,
} from '../lib/customRays';
import { formatShortcutLabel } from '../lib/shortcutKeys';
import { setInlineParts } from '../lib/inlineParts';
import {
  SpectraHistory,
  createDefaultSpectraSnapshot,
  isEditableShortcutTarget,
  isSpectraViewZoomed,
  matchSpectraHistoryShortcut,
  panVelocityWindow,
  zoomVelocityWindow,
  type SpectraViewSnapshot,
} from '../lib/spectraHistory';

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

function sanitizeDots(text: string): string {
  return text.replace(/\s*[\u00b7\u2022]\s*/g, ' / ');
}

export interface EmissionScaleConditions {
  scale: ScaleId;
  logNh: number;
  logT: number;
  logZ: number;
  pathKpc: number;
  redshift?: number;
  model?: CloudyModelId;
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
  model?: string;
  modelLabel?: string;
  uvbRedshiftClampedToZ0?: boolean;
  uvbWarning?: string;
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
  const parsedModel = typeof obj.model === 'string' && obj.model.trim() ? obj.model.trim() : cond.model;
  const parsedModelLabel =
    typeof obj.model_label === 'string' && obj.model_label.trim() ? obj.model_label.trim() : undefined;
  const uvbRedshiftClampedToZ0 =
    typeof obj.uvb_redshift_clamped_to_z0 === 'boolean' ? obj.uvb_redshift_clamped_to_z0 : undefined;
  const uvbWarning =
    typeof obj.uvb_warning === 'string' && obj.uvb_warning.trim() ? obj.uvb_warning.trim() : undefined;
  return {
    logNh: Number.isFinite(Number(obj.log_nh)) ? Number(obj.log_nh) : cond.logNh,
    logT: Number.isFinite(Number(obj.log_t)) ? Number(obj.log_t) : cond.logT,
    logZ: Number.isFinite(parsedLogZ) ? parsedLogZ : cond.logZ,
    pathKpc: Number.isFinite(Number(obj.path_kpc)) ? Number(obj.path_kpc) : cond.pathKpc,
    redshift:
      Number.isFinite(parsedRedshift) && parsedRedshift >= 0
        ? parsedRedshift
        : normalizeEmissionRedshift(cond.redshift),
    model: parsedModel,
    modelLabel: parsedModelLabel,
    uvbRedshiftClampedToZ0,
    uvbWarning,
    linesById,
    linesByShort,
  };
}

export function getEmissionConditionsCacheKey(cond: EmissionScaleConditions): string {
  const z = normalizeEmissionRedshift(cond.redshift);
  const modelKey = cond.model ?? 'c17-fg11';
  return `${cond.logNh}|${cond.logT}|${cond.logZ}|${cond.pathKpc}|${z}|${modelKey}`;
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
  if (cond.model) {
    qs.set('model', cond.model);
  }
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

const sameSlider = (a: number, b: number): boolean => Math.abs(a - b) < 1e-4;

/** As the store keeps a ray. */
function clampRay(r: RayGeometry): RayGeometry {
  return { impactB: r.impactB, azimuthDeg: wrapDeg360(r.azimuthDeg), inclinationDeg: Math.max(5, Math.min(175, r.inclinationDeg)) };
}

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
  /** Effective LSF label and the frame-toggle reason (null when it applies), for the status bar. */
  onControlStatus?: (s: { lsfLabel: string; frameReason: string | null; zObs: number }) => void;
  /** Optional verifier ensuring `postMessage` events originate from the active 3D viewport iframe. */
  isTrustedViewportMessage?: (ev: MessageEvent) => boolean;
}

interface GridLayout {
  cols: number;
  rows: number;
  pad: { top: number; right: number; bottom: number; left: number };
  cellW: number;
  cellH: number;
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

const STACK_ION_ORDER: ReadonlyArray<string> = [
  'HI_1216',
  'MgII_2796',
  'SiII_1260',
  'CII_1335',
  'SiIII_1206',
  'CIII_977',
  'SiIV_1394',
  'SiIV_1403',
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
  vel: ArrayLike<number>,
  flux: ArrayLike<number>,
  vTarget: number,
  ascending: boolean,
): number {
  const n = Math.min(vel.length, flux.length);
  if (n === 0 || !Number.isFinite(vTarget)) return 1;
  const getV = (idx: number) => (ascending ? vel[idx] : vel[n - 1 - idx]);
  const getF = (idx: number) => {
    const val = ascending ? flux[idx] : flux[n - 1 - idx];
    return Number.isFinite(val) ? val : 1;
  };
  if (n === 1) return getF(0);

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

/** Per-pixel S/N on the spectrum's grid; uses spec.fluxErr when present (e.g. COS LSF FWHM), else R. */
function pixelSnrFor(spec: IonSpectrum, snrRes: number): number {
  const c = store.get().spectraControls;
  const R = spec.band === 'UV' ? c.rUV : spec.band === 'EUV' ? c.rEUV : c.rXray;
  return continuumPixelSnr(spec, snrRes, R);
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

  // Filter non-finite velocities BEFORE detecting descending/non-monotonic order
  const pairs: Array<[number, number]> = [];
  for (let i = 0; i < n; i++) {
    const vi = Number(vel[i]);
    if (!Number.isFinite(vi)) continue;
    const fiRaw = Number(fluxSource[i]);
    pairs.push([vi, Number.isFinite(fiRaw) ? fiRaw : 1.0]);
  }
  const m = pairs.length;
  if (m < 2) {
    return { ewMa: 0, ewErrMa: 0, logNAod: 0, saturated: false, dv90Kms: 0, vCentroidKms: 0 };
  }
  let isAsc = true;
  let isDesc = true;
  for (let i = 1; i < m; i++) {
    if (pairs[i][0] < pairs[i - 1][0]) isAsc = false;
    if (pairs[i][0] > pairs[i - 1][0]) isDesc = false;
  }
  if (!isAsc) {
    if (isDesc) {
      pairs.reverse();
    } else {
      pairs.sort((a, b) => a[0] - b[0]);
    }
  }
  const vAsc = pairs.map((p) => p[0]);
  const fAsc = pairs.map((p) => p[1]);

  const domainMin = vAsc[0];
  const domainMax = vAsc[m - 1];
  const clampLo = Math.max(domainMin, vLo);
  const clampHi = Math.min(domainMax, vHi);
  if (!(clampHi > clampLo)) {
    return { ewMa: 0, ewErrMa: 0, logNAod: 0, saturated: false, dv90Kms: 0, vCentroidKms: 0 };
  }

  const vSlice: number[] = [clampLo];
  const fSlice: number[] = [interpolateFluxAtVelocity(vAsc, fAsc, clampLo, true)];

  for (let i = 0; i < m; i++) {
    const vi = vAsc[i];
    if (vi > clampLo && vi < clampHi) {
      vSlice.push(vi);
      fSlice.push(fAsc[i]);
    }
  }

  vSlice.push(clampHi);
  fSlice.push(interpolateFluxAtVelocity(vAsc, fAsc, clampHi, true));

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

function formatCompactR(r: number): string {
  if (!Number.isFinite(r)) return '—';
  if (r >= 1000) {
    const k = r / 1000;
    return Number.isInteger(k) ? `${k}k` : `${k.toFixed(1)}k`;
  }
  return String(Math.round(r));
}

function logSliderToR(val: number): number {
  const safeVal = Number.isFinite(val) ? Math.max(0, Math.min(1000, val)) : 0;
  const minLog = Math.log10(300);
  const maxLog = Math.log10(150000);
  const r = Math.pow(10, minLog + (safeVal / 1000) * (maxLog - minLog));
  if (r < 1000) return Math.round(r / 50) * 50;
  if (r < 10000) return Math.round(r / 250) * 250;
  return Math.round(r / 1000) * 1000;
}

/** The next round R in a direction: the slider's own steps are finer than the values it rounds to. */
export function stepR(r: number, dir: 1 | -1): number {
  const at = dir > 0 ? r : r - 1;
  const step = at < 1000 ? 50 : at < 10000 ? 250 : 1000;
  const next = dir > 0 ? (Math.floor(r / step) + 1) * step : (Math.ceil(r / step) - 1) * step;
  return Math.max(300, Math.min(150000, next));
}

function rToLogSlider(r: number): number {
  if (!Number.isFinite(r) || r <= 0) return 0;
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

function ensureObservatoryStyles(): void {}

/** Sightline-array b range from the menu inputs; blank or non-positive means the server's halo-scale default. */
export function surveyBRange(
  minRaw: string | undefined,
  maxRaw: string | undefined,
): { b_min_kpc?: number; b_max_kpc?: number } {
  const num = (raw: string | undefined) => {
    const v = Number(raw);
    return raw?.trim() && v > 0 && Number.isFinite(v) ? v : undefined;
  };
  const lo = num(minRaw);
  const hi = num(maxRaw);
  if (lo !== undefined && hi !== undefined && hi < lo) return { b_min_kpc: hi, b_max_kpc: lo };
  return { b_min_kpc: lo, b_max_kpc: hi };
}

export interface SpectraProvenanceInput {
  salsaProv: { badgeText: string; title: string; segments: string[] } | null;
  hasSpectra: boolean;
  retryBarVisible: boolean;
  lastSource: 'rust-local' | 'hf-cloud';
  lastProvenance: string;
  provenanceCapsule: SightlineProvenanceCapsule | null;
  serverSource: string | null;
  serverSynthetic: boolean;
  hostedFallbackReason?: string | null;
  isLocal: boolean;
  isCustomRay: boolean;
  hasLocalSurvey: boolean;
  isHostedActive: boolean;
  activeHosted: HostedSightlineMeta | null;
  localSurveyCount: number;
  spectraCount: number;
  physB: number;
  unit: CosmicObject['unit'];
  /** How the opened file was thinned, '' or absent when it was not. */
  loadSampling?: string;
}

export interface SpectraProvenanceDisplay {
  badgeText: string;
  badgeColor: string;
  badgeTipTitle: string;
  badgeTip: string;
  detailHtml: string;
  detailText: string | null;
  detailTipTitle: string | null;
  detailTip: string | null;
  rayId: string;
}

const HOSTED_CELLS_TIP =
  "The ray is cast through this object's own gas cells, published on Hugging Face. Ion fractions come from the CLOUDY table.";

/**
 * Pure provenance badge + detail chip resolver for the Spectra footer.
 * Distinguishes real loaded simulation snapshots (`Live Rust SALSA + CLOUDY`, emerald)
 * from server procedural/demo snapshots (`Procedural object model`, gold).
 */
export function resolveSpectraProvenanceDisplay(
  input: SpectraProvenanceInput,
): SpectraProvenanceDisplay {
  const {
    salsaProv,
    hasSpectra,
    retryBarVisible,
    lastSource,
    lastProvenance,
    provenanceCapsule,
    serverSource,
    serverSynthetic,
    hostedFallbackReason,
    isLocal,
    isCustomRay,
    hasLocalSurvey,
    isHostedActive,
    activeHosted,
    localSurveyCount,
    spectraCount,
    physB,
    unit,
  } = input;

  const cleanProvenance = sanitizeDots(lastProvenance || '');
  // No engine name until a spectrum has arrived: the fall-through below would name the wrong one.
  const awaitingData = !salsaProv && !hasSpectra;
  const isServerProcedural =
    !salsaProv &&
    !isHostedActive &&
    !awaitingData &&
    lastSource === 'rust-local' &&
    isProceduralServerSnapshot({
      serverSource,
      synthetic: serverSynthetic,
      provenanceCapsule,
    });
  const isHostedCells =
    !salsaProv &&
    !isHostedActive &&
    !awaitingData &&
    lastSource === 'rust-local' &&
    !isServerProcedural &&
    serverSource === 'hosted_option_b';

  const badgeText = salsaProv
    ? salsaProv.badgeText
    : awaitingData
      ? ''
      : isHostedActive
        ? (cleanProvenance || 'THOR / CLOUDY c17.03').replace(' / ', ' + ').replace(/\s*\(stored spectra\)$/, '')
        : isServerProcedural
          ? 'Procedural object model'
          : isHostedCells
            ? HOSTED_CELLS_PROVENANCE
            : LIVE_RUST_PROVENANCE;

  const badgeColor = salsaProv
    ? 'var(--accent-text)'
    : isServerProcedural
      ? 'var(--gold)'
      : isHostedActive
        ? 'var(--text-secondary)'
        : 'var(--emerald)';

  const badgeTipTitle = salsaProv || isServerProcedural || isHostedCells || (isHostedActive && !awaitingData)
    ? badgeText
    : '';
  const badgeTip = salsaProv
    ? salsaProv.title
    : isHostedActive && !awaitingData
      ? cleanProvenance
      : isServerProcedural
        ? (hostedFallbackReason ? `${cleanProvenance || PROCEDURAL_OBJECT_PROVENANCE} — ${hostedFallbackReason}` : (cleanProvenance || PROCEDURAL_OBJECT_PROVENANCE))
        : isHostedCells
          ? HOSTED_CELLS_TIP
          : '';

  const rayId = (isHostedActive || hasLocalSurvey || isHostedCells) && activeHosted && !awaitingData ? activeHosted.sid : '';
  const bTxt = formatPhysicalLength(physB, unit, false);

  if (awaitingData) {
    return {
      badgeText,
      badgeColor,
      badgeTipTitle,
      badgeTip,
      detailHtml: '',
      detailText: retryBarVisible ? 'No spectra' : 'Loading spectra',
      detailTipTitle: null,
      detailTip: null,
      rayId,
    };
  }
  if (salsaProv) {
    return {
      badgeText,
      badgeColor,
      badgeTipTitle,
      badgeTip,
      detailHtml: salsaProv.segments
        .map((seg) => `<span>${escapeHtml(seg)}</span>`)
        .join('<span class="v-sep" aria-hidden="true"></span>'),
      detailText: null,
      detailTipTitle: 'SALSA Spectrum Provenance',
      detailTip: salsaProv.title,
      rayId,
    };
  }
  if (isHostedActive && activeHosted) {
    const compTxt =
      activeHosted.totalComponents > 0
        ? `${activeHosted.totalComponents} components`
        : `${spectraCount} ions`;
    return {
      badgeText,
      badgeColor,
      badgeTipTitle,
      badgeTip,
      detailHtml: `<span>${escapeHtml(compTxt)}</span>`,
      detailText: null,
      detailTipTitle: `Sightline ${activeHosted.sid}`,
      detailTip: `${activeHosted.orientation}, b = ${activeHosted.bKpc.toFixed(2)} kpc, φ = ${Math.round(activeHosted.azimuthDeg)}°, cache: ${activeHosted.cacheStatus}`,
      rayId,
    };
  }
  if (isHostedCells) {
    const label = isCustomRay ? `${HOSTED_CELLS_PROVENANCE}, custom ray` : HOSTED_CELLS_PROVENANCE;
    return {
      badgeText,
      badgeColor,
      badgeTipTitle,
      badgeTip,
      detailHtml: `<span>b = ${escapeHtml(bTxt)}</span>`,
      detailText: null,
      detailTipTitle: label,
      detailTip: HOSTED_CELLS_TIP,
      rayId,
    };
  }
  if (hasLocalSurvey && activeHosted) {
    const rayTxt = `${localSurveyCount} ray${localSurveyCount === 1 ? '' : 's'}`;
    return {
      badgeText,
      badgeColor,
      badgeTipTitle,
      badgeTip,
      detailHtml: `<span>b = ${escapeHtml(bTxt)}</span><span class="v-sep" aria-hidden="true"></span><span>${rayTxt}</span>`,
      detailText: null,
      detailTipTitle: isServerProcedural
        ? `Procedural Sightline ${activeHosted.sid}`
        : `Local SALSA Sightline ${activeHosted.sid}`,
      detailTip: isServerProcedural
        ? `Procedural synthetic snapshot: b = ${activeHosted.bKpc.toFixed(2)} kpc, φ = ${Math.round(activeHosted.azimuthDeg)}°`
        : `b = ${activeHosted.bKpc.toFixed(2)} kpc, φ = ${Math.round(activeHosted.azimuthDeg)}°`,
      rayId,
    };
  }
  if (isLocal) {
    if (isServerProcedural) {
      return {
        badgeText,
        badgeColor,
        badgeTipTitle,
        badgeTip,
        detailHtml: `<span>Procedural snapshot</span><span class="v-sep" aria-hidden="true"></span><span>b = ${escapeHtml(bTxt)}</span>`,
        detailText: null,
        detailTipTitle: 'Procedural Snapshot',
        detailTip: 'Procedural synthetic gas snapshot on server, not real simulation data.',
        rayId,
      };
    }
    return {
      badgeText,
      badgeColor,
      badgeTipTitle,
      badgeTip,
      detailHtml: `<span>Local HDF5</span><span class="v-sep" aria-hidden="true"></span>${input.loadSampling ? `<span>${escapeHtml(input.loadSampling)}</span><span class="v-sep" aria-hidden="true"></span>` : ''}<span>b = ${escapeHtml(bTxt)}</span>`,
      detailText: null,
      detailTipTitle: 'Local HDF5 Synthesis',
      detailTip: 'Live Rust KD-tree SALSA + CLOUDY synthesis.',
      rayId,
    };
  }
  if (isServerProcedural) {
    const chipLabel = isCustomRay ? 'Custom ray (procedural)' : 'Procedural fallback';
    const fallbackNote = hostedFallbackReason ? ` ${hostedFallbackReason}` : '';
    return {
      badgeText,
      badgeColor,
      badgeTipTitle,
      badgeTip,
      detailHtml: `<span>${escapeHtml(chipLabel)}</span><span class="v-sep" aria-hidden="true"></span><span>b = ${escapeHtml(bTxt)}</span>`,
      detailText: null,
      detailTipTitle: isCustomRay ? 'Custom Ray (Procedural Gas)' : 'Procedural Object Fallback',
      detailTip:
        `Procedural object model (not simulation data): Rust server synthesized cells from object_id, scale, and suite.${fallbackNote}`,
      rayId,
    };
  }
  const modeLabel = isCustomRay ? 'Custom ray' : 'Rust fallback';
  return {
    badgeText,
    badgeColor,
    badgeTipTitle,
    badgeTip,
    detailHtml: `<span>${escapeHtml(modeLabel)}</span><span class="v-sep" aria-hidden="true"></span><span>b = ${escapeHtml(bTxt)}</span>`,
    detailText: null,
    detailTipTitle: modeLabel,
    detailTip: 'Live Rust SALSA + CLOUDY synthesis.',
    rayId,
  };
}

/** One line of fixed height, there while the fit still runs: the fitted column beside the gas column. */
function fitColumnRow(fit: IonFit | undefined): string {
  const t = fit && fit.nComp > 0 ? formatFitColumn(fit) : { total: '', gas: '', apart: '', notes: '' };
  const part = (slot: string, text: string, style: string): string =>
    text ? `<span data-slot="${slot}" style="flex-shrink:0;${style}">${escapeHtml(text)}</span>` : '';
  return `
        <div class="mono" data-slot="fit-column" style="display:flex;align-items:center;gap:12px;width:100%;height:16px;overflow:hidden;white-space:nowrap;font-size:9.5px;color:var(--text-secondary);">
          ${part('fit-total', t.total, 'color:var(--text-primary);font-weight:600;')}
          ${part('fit-gas', t.gas, '')}
          ${part('fit-apart', t.apart, 'color:var(--accent-warn, #e8a33d);font-weight:600;')}
          ${t.notes ? `<span data-slot="fit-notes" style="min-width:0;overflow:hidden;text-overflow:ellipsis;" data-tooltip="${escapeHtml(t.notes)}">${escapeHtml(t.notes)}</span>` : ''}
        </div>`;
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
  private analysisViewPromise: Promise<AnalysisView | null> | null = null;
  private selectedCloudyModel: CloudyModelId = 'c23-fg20';
  private pendingAnalysisIonId: string | null = null;
  private pendingAnalysisLocalSurvey: {
    objectId: string;
    catalog: HostedCatalog;
    meta: { nRays: number; elapsedMs: number; model: string };
  } | null = null;
  private pendingAnalysisHydrateRef: { ref: PinnedComparisonRef; obj: CosmicObject } | null = null;
  private tngClientMod: typeof import('../lib/tngSpectraClient') | null = null;
  private velocityStackMod: typeof import('./spectra/velocityStackRenderer') | null = null;
  private velocityStackPromise: Promise<typeof import('./spectra/velocityStackRenderer')> | null = null;
  private detectabilityMod: typeof import('./spectra/detectabilityRenderer') | null = null;
  private detectabilityPromise: Promise<typeof import('./spectra/detectabilityRenderer')> | null = null;
  private caliperExportMod: typeof import('./spectra/caliperExportTools') | null = null;
  private caliperExportPromise: Promise<typeof import('./spectra/caliperExportTools')> | null = null;
  private paneVisible = true;
  private pendingInitialCast = false;
  private bandFilterGroupEl!: HTMLElement;
  private linePickerAnchorEl!: HTMLElement;
  private linePickerBtn!: HTMLButtonElement;
  private linePicker!: LinePicker;
  /** The request for lines generated on the fly that is in flight. */
  private lineRequest: { sig: string; ids: string[]; ctrl: AbortController; done: Promise<void> } | null = null;
  /** `lineCastKey` of the generated lines now in `spectra`. */
  private lineKey = '';
  /** Signature of the last failed request: not sent again until the ray, a setting or the picks change. */
  private lineFailedSig = '';
  /** Panel count the canvas height was last sized for (grid scroll above 16 panels). */
  private gridSizedForPanels = 0;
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
    vMin: number;
    vMax: number;
    ionLabel?: string;
    dragging: boolean;
  } | null = null;
  private suppressNextCanvasClick = false;
  private pendingStackClickTimer: number | null = null;
  private lastSource: 'rust-local' | 'hf-cloud' = 'hf-cloud';
  private serverWatchTimer: number | null = null;
  private castDone: Promise<void> = Promise.resolve();
  /** The stored ray the sliders start from: a moved ray is this one displaced, and back at its values it is this one. */
  private traceAbort: AbortController | null = null;
  private rayBase: {
    objectId: string;
    sid: string;
    ray: RayGeometry;
    /** Its true angles: the sliders stop at 5 degrees inclination, and many rays are face-on. */
    angles: RayAngles;
    p0: Vec3;
    p1: Vec3;
    /** End points in simulation-box axes (hosted library) rather than in those of the gas cells. */
    boxFrame: boolean;
    /** The same ray in the axes of the gas cells, once the disk frame is read. */
    cells?: { p0: Vec3; p1: Vec3 };
    ionModel?: string;
  } | null = null;
  /** What the sliders read for the stored ray: they have coarser steps than its values. */
  private rayRest: Record<keyof RayGeometry, string> | null = null;
  /** "Fitted components": Rust fits by cache key, the fits matching the shown spectra, and request state. */
  private fitCache = new Map<string, IonFit>();
  private fitShown = new Map<string, IonFit>();
  private fitPending = new Set<string>();
  private fitFailed = new Map<string, string>();
  private fitQueue = new Map<string, FitInput>();
  private fitAbort: AbortController | null = null;
  private fitTimer = 0;
  /** Base noise seed the server used for the current spectra. */
  private lastNoiseSeed = 42n;
  /** True when `lastAnomalies` came from `deriveClientAnomalies`, so re-convolution refreshes it. */
  private anomaliesDerived = false;
  private lastProvenance = 'THOR / CLOUDY c17.03 (stored spectra)';
  private activeHosted: HostedSightlineMeta | null = null;
  private pendingHostedSelection: {
    objectId: string;
    target: { sid?: string; index?: number };
    opts?: { dispatchEvent?: boolean };
  } | null = null;
  private lastLosProfile: LosProfileSample[] | null = null;
  private sourceBadgeEl!: HTMLElement;
  private provenanceBadgeEl!: HTMLElement;
  private provenanceDetailEl!: HTMLElement;
  private rayIdBtn!: HTMLButtonElement;
  private loadingEl!: HTMLElement;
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
  private sightlineFinderToolsMod: typeof import('./spectra/sightlineFinderTools') | null = null;
  private sightlineFinderToolsPromise: Promise<typeof import('./spectra/sightlineFinderTools')> | null =
    null;
  private localSurveyWrapEl!: HTMLElement;
  private localSurveyBtn!: HTMLButtonElement;
  private localSurveyLabelEl!: HTMLElement;
  private localSurveyCaretBtn!: HTMLButtonElement;
  private localSurveyMenuEl!: HTMLElement;
  private localSurveyObjectId: string | null = null;
  private localSurveyEntries: HostedSightlineEntry[] = [];
  private localSurveyElapsedMs: number | null = null;
  private localSurveyModel = 'c23-fg20';
  private localSurveyBusy = false;
  private localSurveyMenuOpen = false;
  private localSurveySelectedCount: 36 | 64 | 100 = 64;
  private localSurveyAbort: AbortController | null = null;
  private destroyed = false;
  private resizeRafId: number | null = null;
  private analysisResizeRafId: number | null = null;
  private viewSwipePillRafId: number | null = null;
  private sightlineFinderRafId: number | null = null;
  private viewTablistEl: HTMLElement | null = null;
  private snapHostedBtn!: HTMLButtonElement;
  private comparePinBtn!: HTMLButtonElement;
  private compareClearBtn!: HTMLButtonElement;
  private compareModesEl!: HTMLElement;
  private compareModesSepEl!: HTMLElement;
  private compareDotEl!: HTMLElement;
  private comparePillTextEl!: HTMLElement;
  private anomalyChipEl!: HTMLElement;
  private lutClampNoticeEl!: HTMLElement;
  private lastRayIsCompound = false;
  private retryBarEl!: HTMLElement;
  private retryMsgEl!: HTMLElement;
  private salsaBannerEl!: HTMLElement;
  private salsaBannerCssLoaded = false;
  private localSurveyCssLoaded = false;
  private physicalIntuitionCssLoaded = false;
  private controlsPopoverCssLoaded = false;
  private obsDetectabilityCssLoaded = false;
  private salsaBannerTextEl!: HTMLElement;
  private salsaBannerMetricsEl!: HTMLElement;
  private salsaInfoBtn!: HTMLButtonElement;
  private salsaInfoPopoverEl!: HTMLElement;
  private salsaClearBtn!: HTMLButtonElement;
  private externalSalsaPayload: TngSpectrumPayload | null = null;
  private externalSalsaMode: 'spectra_only' | 'cutout_and_spectra' | null = null;
  private lastControlStatus: { lsfLabel: string; frameReason: string | null; zObs: number } | null = null;
  private onControlStatus?: SpectraPaneOptions['onControlStatus'];
  private isTrustedViewportMessage?: SpectraPaneOptions['isTrustedViewportMessage'];
  private lastProvenanceCapsule: SightlineProvenanceCapsule | null = null;
  private lastServerSource: string | null = null;
  private lastServerSynthetic = false;
  /** Arguments of the last cast on real cells; the cell contribution view repeats them with `attribution`. */
  private lastCastParams: Omit<CellAttributionParams, 'ion' | 'vLoKms' | 'vHiKms' | 'signal'> | null = null;
  private cellView!: CellContribution;
  private cellFootprint: { ionLabel: string; velocity: number[]; profile: number[]; vLos: number } | null = null;
  private cellViewIonLabel = '';
  private unsubCellBrush: (() => void) | null = null;
  private lastHostedFallbackReason: string | null = null;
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
  private castNowBtn!: HTMLButtonElement;
  private copyLatexTimer: number | null = null;
  private abortCtrl: AbortController | null = null;
  private xcorrAbort: AbortController | null = null;
  private castDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  private sfMouseMoveRafId: number | null = null;
  private loadingHairlineEl: HTMLElement | null = null;
  private computingPillEl: HTMLElement | null = null;
  private computingPillTextEl: HTMLElement | null = null;
  private viewHistory = new SpectraHistory();
  private applyingHistory = false;
  private viewVelRange: [number, number] | null = null;
  private panDrag: {
    pointerId: number;
    startX: number;
    plotW: number;
    startMin: number;
    startMax: number;
    dragging: boolean;
  } | null = null;
  private wheelHistoryTimer: ReturnType<typeof setTimeout> | null = null;
  private historyUndoBtn!: HTMLButtonElement;
  private historyRedoBtn!: HTMLButtonElement;
  private historyResetBtn!: HTMLButtonElement;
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
  private unsubWorkspace: (() => void) | null = null;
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
  private prefetchIdleId: number | null = null;

  // Slider refs
  private rUvInput!: HTMLInputElement;
  private uvLsfSelect!: HTMLSelectElement;
  private estimatorSelect!: HTMLSelectElement;
  private rEuvInput!: HTMLInputElement;
  private rXrayInput!: HTMLInputElement;
  private bTurbInput!: HTMLInputElement;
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
    this.onControlStatus = opts?.onControlStatus;
    this.isTrustedViewportMessage = opts?.isTrustedViewportMessage;
    this.el = document.createElement('div');
    this.el.className = 'spectra-root';
    this.el.tabIndex = -1;
    this.onWindowMessageBound = (ev: MessageEvent) => this.handleWindowMessage(ev);
    this.onSelectSightlineBound = (ev: Event) => this.handleSelectSightlineEvent(ev);
    this.onStepSightlineBound = (ev: Event) => this.handleStepSightlineEvent(ev);
    this.onWindowClickBound = () => {
      if (this.destroyed) return;
      if (this.controlsOpen) this.setControlsOpen(false);
      this.linePicker?.close();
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
    this.onWindowKeyDownBound = (e: KeyboardEvent) => {
      if (this.destroyed) return;
      this.handleWindowKeyDown(e);
    };
    this.onZoomStepIonBound = (ev: Event) => {
      if (this.destroyed) return;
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
    this.viewHistory.reset(this.captureViewSnapshot(store.get()));
    this.syncHistoryButtons();
    this.syncPhysicalIntuition(store.get().uiMode);
    this.syncObservatoryUi(getObservatoryState());
    this.syncProvenance(store.get());
    this.syncComparisonUi();
    this.syncSubsetContribBadge();
    this.syncAnalysisView(store.get());
    this.lastCastKey = this.buildCastKey(store.get());
    this.lastLsfKey = this.buildLsfKey(store.get());
    this.unsubCellBrush = velocityBrushStore.subscribe(() => {
      if (this.destroyed) return;
      this.syncCellView();
    });
    this.unsubSelection = selectionStore.subscribe(() => {
      if (this.destroyed) return;
      this.syncSubsetContribBadge();
      this.draw();
    });
    this.unsubComparison = subscribePinnedRef((ref) => {
      if (this.destroyed) return;
      this.pinnedRef = ref;
      this.syncComparisonUi();
      this.draw();
    });
    this.unsubCompareMode = subscribeCompareMode((mode, side) => {
      if (this.destroyed) return;
      this.compareMode = mode;
      this.blinkSide = side;
      this.syncComparisonUi();
      this.draw();
    });
    this.unsubObservatory = subscribeObservatory((obsState) => {
      if (this.destroyed) return;
      this.syncObservatoryUi(obsState);
      if (obsState.presetId !== this.lastAppliedObsPresetId) {
        this.lastAppliedObsPresetId = obsState.presetId;
        this.applyObservatoryPresetToStore(obsState.preset);
      }
      this.syncControls(store.get());
      this.syncInspector();
      this.syncDetectabilityIonRail();
      this.syncEmissionSbStrip(store.get());
      this.draw();
      // The redshift decides where a tabulated COS LSF applies. A new object is cast anyway.
      const st = store.get();
      if (this.lastCastParams?.object.id !== st.activeObject.id) return;
      const lsfKey = this.buildLsfKey(st);
      if (lsfKey !== this.lastLsfKey && this.lastSource === 'rust-local' && this.externalSalsaMode === null) {
        this.lastLsfKey = lsfKey;
        this.scheduleCast(200);
      } else {
        this.syncGeneratedLines();
      }
    });
    this.unsubShowExplanations = subscribeShowExplanations(() => {
      if (this.destroyed) return;
      this.syncPhysicalIntuition(store.get().uiMode);
    });
    const initIonTable = settingsStore.get().ionizationTable;
    if (initIonTable === 'fg20') {
      this.setSelectedCloudyModel('c23-fg20');
    } else if (initIonTable === 'fg11') {
      this.setSelectedCloudyModel('c17-fg11');
    }
    this.unsubSettings = settingsStore.subscribe((settings, changed) => {
      if (this.destroyed) return;
      if (changed.has('lsfMode')) {
        const st = store.get();
        this.syncControls(st);
        this.lastLsfKey = this.buildLsfKey(st);
        const hasTabulatedUvLsf = Boolean(this.castUvLsf(st));
        if (this.lastSource === 'rust-local' && !hasTabulatedUvLsf) {
          this.reconvolveSpectra(st);
          this.syncControls(st);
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
            : settings.ionizationTable === 'fg11'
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
    const initEffectiveLayout = resolveEffectiveSplitLayout(
      workspaceRouter.getActive(),
      initState.layoutMode,
    );
    const layoutVisible = initEffectiveLayout !== '3d' && initState.uiMode !== 'explorer';
    this.paneVisible = workspaceVisible;
    if (!workspaceVisible || !layoutVisible) {
      this.pendingInitialCast = true;
    } else {
      void this.castRay();
    }

    this.traceRay(store.get());

    this.unsubWorkspace = workspaceRouter.subscribe((ws) => {
      if (this.destroyed) return;
      const st = store.get();
      const effectiveLayout = resolveEffectiveSplitLayout(ws, st.layoutMode);
      const isLayoutVisible = effectiveLayout !== '3d' && st.uiMode !== 'explorer';
      if (isLayoutVisible && this.paneVisible && this.pendingInitialCast) {
        this.pendingInitialCast = false;
        void this.castRay();
      }
    });

    this.unsubStore = store.subscribe((state, changed) => {
      if (this.destroyed) return;
      this.syncControls(state);
      if (changed.has('uiMode')) {
        this.syncPhysicalIntuition(state.uiMode);
      }
      if (changed.has('layoutMode') || changed.has('uiMode')) {
        const effectiveLayout = resolveEffectiveSplitLayout(
          workspaceRouter.getActive(),
          state.layoutMode,
        );
        const layoutVisible = effectiveLayout !== '3d' && state.uiMode !== 'explorer';
        if (layoutVisible && this.paneVisible && this.pendingInitialCast) {
          this.pendingInitialCast = false;
          void this.castRay();
        }
      }
      const nextKey = this.buildCastKey(state);
      const nextLsfKey = this.buildLsfKey(state);
      const lsfChanged = nextLsfKey !== this.lastLsfKey;
      this.lastLsfKey = nextLsfKey;
      const hasTabulatedUvLsf = Boolean(this.castUvLsf(state));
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
        // Another file or crop can carry the same object id.
        clearLineSpectrumCache();
        if (Number.isFinite(state.activeObject.redshift)) {
          setObservedRedshift(state.activeObject.redshift);
        }
        if (this.externalSalsaMode === 'spectra_only') {
          this.externalSalsaPayload = null;
          this.externalSalsaMode = null;
          this.syncSalsaBanner();
        }
        this.activeHosted = null;
        if (this.pendingHostedSelection && this.pendingHostedSelection.objectId !== state.activeObject.id) {
          this.pendingHostedSelection = null;
        }
        this.localSurveyAbort?.abort();
        this.localSurveyAbort = null;
        this.localSurveyBusy = false;
        this.localSurveyObjectId = null;
        this.localSurveyEntries = [];
        this.localSurveyElapsedMs = null;
        this.setLocalSurveyMenuOpen(false);
        this.finderCatalogEntries = [];
        this.finderCatalogObjectId = state.activeObject.id;
        this.viewVelRange = null;
        this.clearWheelHistoryTimer();
        this.viewHistory.reset(this.captureViewSnapshot(state));
        this.syncHistoryButtons();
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
        const ofField = this.spectra.filter(
          (spec) => this.getIonSpeciesKey(spec).toLowerCase() === fieldKey,
        );
        const match = ofField[0];
        // A line of this ion is already selected (a click on it set the field): keep that line.
        if (match && !ofField.some((spec) => spec.ionId === this.selectedIonId)) {
          this.setSelectedIonId(match.ionId);
          this.syncSelectedHighlight();
          this.syncInspector();
          this.draw();
        }
      }

      if (changed.has('ray') || changed.has('activeObject')) this.traceRay(state);

      if (changed.has('colorblindSafe')) {
        this.syncInspector();
        this.draw();
      }

      if (changed.has('cloudyModel')) {
        this.syncEmissionSbStrip(state);
      }

      if (reconvolve && !needsCast) {
        this.reconvolveSpectra(state);
        this.syncControls(state); // the label names what the spectra are made with now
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
          this.analysisView?.holdDopplerRay();
          this.syncAnalysisView(state);
          const isScrubOnly =
            !changed.has('activeObject') &&
            !changed.has('engineMode') &&
            (changed.has('ray') || changed.has('spectraControls'));
          this.scheduleCast(isScrubOnly ? 80 : 0);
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
      // A cast brings its own generated lines; picks, the model and the instrument do not cast.
      if (!needsCast && (changed.has('spectraControls') || changed.has('cloudyModel'))) this.syncGeneratedLines();
    });
  }

  setPaneVisible(visible: boolean): void {
    this.paneVisible = visible;
    const st = store.get();
    const effectiveLayout = resolveEffectiveSplitLayout(
      workspaceRouter.getActive(),
      st.layoutMode,
    );
    if (visible && this.pendingInitialCast && effectiveLayout !== '3d' && st.uiMode !== 'explorer') {
      this.pendingInitialCast = false;
      void this.castRay();
    }
  }

  /** Ion model of the spectra on screen, for exported figures. */
  getShownIonModel(): string {
    if (this.externalSalsaMode === 'spectra_only' && this.externalSalsaPayload) return 'CLOUDY c17.03 / FG11';
    if (this.lastSource === 'hf-cloud' && this.activeHosted?.ionModel) return this.activeHosted.ionModel;
    return this.getSelectedCloudyModel() === 'c23-fg20' ? 'CLOUDY c23.01 / FG20' : 'CLOUDY c17.03 / FG11';
  }

  getSelectedCloudyModel(): CloudyModelId {
    return this.analysisView ? this.analysisView.getSelectedCloudyModel() : this.selectedCloudyModel;
  }

  setSelectedCloudyModel(model: CloudyModelId): boolean {
    const changed = this.selectedCloudyModel !== model;
    this.selectedCloudyModel = model;
    if (store.get().cloudyModel !== model) {
      store.patch({ cloudyModel: model });
    }
    if (this.analysisView) {
      return this.analysisView.setSelectedCloudyModel(model);
    }
    return changed;
  }

  selectIonBySpecies(ion: string): boolean {
    const needle = ion.trim().toLowerCase();
    if (!needle) return false;
    const match = this.spectra.find(
      (spec) =>
        spec.ionId.toLowerCase() === needle ||
        this.getIonSpeciesKey(spec).toLowerCase() === needle,
    );
    if (!match) return false;
    this.setSelectedIonId(match.ionId);
    this.syncSelectedHighlight();
    this.syncInspector();
    this.draw();
    return true;
  }

  async ensureAnalysisViewLoaded(): Promise<AnalysisView | null> {
    if (this.destroyed) return null;
    if (this.analysisView) return this.analysisView;
    if (!this.analysisViewPromise) {
      this.analysisViewPromise = import('./AnalysisView')
        .then(({ AnalysisView }) => {
          if (this.destroyed) return null;
          const av = new AnalysisView({
            onSelectSightline: (pt) => this.handleAnalysisSightlineSelect(pt),
            onCloudyModelChange: (model) => {
              this.selectedCloudyModel = model;
              if (store.get().cloudyModel !== model) {
                store.patch({ cloudyModel: model });
              }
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
            av.setLosProfile(this.lastLosProfile, this.getCastEnds());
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

  /** True when `sid` is in the hosted catalog that selectHostedSightline resolves ids against. */
  hasHostedSightline(sid: string): boolean {
    return this.activeHosted?.entryIds.includes(sid) ?? false;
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

  /** The panel picked in the grid, or the first one shown. */
  getSelectedSpectrum(): IonSpectrum | null {
    const visible = this.getVisibleSpectra();
    return visible.find((s) => s.ionId === this.selectedIonId) ?? visible[0] ?? null;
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
    lockGlobalCursor(null);
    setElementCursor(this.canvas, resolveSpectraCursor({}));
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
    this.recordHistorySnapshot();
    if (this.viewMode === 'spectra') {
      if (this.gridSizedForPanels > GRID_FIT_MAX_PANELS || this.getVisibleSpectra().length > GRID_FIT_MAX_PANELS) {
        this.resize();
      } else {
        this.draw();
      }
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
    if (this.linePicker?.isOpen()) {
      if (e.key === 'Escape' && !hasOpenModalOverlay(this.linePicker.el)) {
        consumeEscapeEvent(e);
        this.linePicker.close();
        return;
      }
      // Keys typed in the picker never reach the pane shortcuts.
      if (this.linePicker.el.contains(e.target as Node | null)) return;
    }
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
      } else if (this.panDrag) {
        consumeEscapeEvent(e);
        this.panDrag = null;
        lockGlobalCursor(null);
        setElementCursor(this.canvas, resolveSpectraCursor({ canPan: this.isVelocityZoomed(), inPlot: true }));
        this.draw();
      } else if (this.xcorrPinned) {
        consumeEscapeEvent(e);
        this.xcorrPinned = false;
        this.syncXcorrPopoverVisibility();
      } else if (this.velocityBrushDrag) {
        consumeEscapeEvent(e);
        this.velocityBrushDrag = null;
        lockGlobalCursor(null);
        setElementCursor(this.canvas, resolveSpectraCursor({}));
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
    const historyAction = matchSpectraHistoryShortcut(e);
    if (historyAction && !e.defaultPrevented && this.viewMode === 'spectra') {
      const target = e.target as Node | null;
      const activeEl = document.activeElement as Node | null;
      const paneHasFocus =
        (activeEl !== null && this.el.contains(activeEl)) ||
        (target !== null && this.el.contains(target));
      if (
        paneHasFocus &&
        !isEditableShortcutTarget(e.target) &&
        !isEditableShortcutTarget(document.activeElement) &&
        !hasOpenModalOverlay()
      ) {
        let handled = false;
        if (historyAction === 'undo') {
          handled = this.undoView();
        } else if (historyAction === 'redo') {
          handled = this.redoView();
        } else if (historyAction === 'reset-zoom') {
          handled = this.resetZoomView();
        }
        if (handled) {
          e.preventDefault();
          e.stopPropagation();
        }
        return;
      }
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

  private getVelocityViewRange(velWindow = store.get().spectraControls.velWindow): [number, number] {
    const half = Number.isFinite(velWindow) && velWindow > 0 ? velWindow : 600;
    if (!this.viewVelRange) return [-half, half];
    const [lo, hi] = this.viewVelRange;
    const clampedLo = Math.max(-half, Math.min(half, lo));
    const clampedHi = Math.max(-half, Math.min(half, hi));
    if (clampedHi - clampedLo >= 2 * half - 1.0 || clampedHi <= clampedLo + 1e-6) {
      return [-half, half];
    }
    return [clampedLo, clampedHi];
  }

  private isVelocityZoomed(velWindow = store.get().spectraControls.velWindow): boolean {
    const [velMinKms, velMaxKms] = this.getVelocityViewRange(velWindow);
    return isSpectraViewZoomed({ velMinKms, velMaxKms, velWindowKms: velWindow });
  }

  private captureViewSnapshot(st: StudioState = store.get()): SpectraViewSnapshot {
    const velWindowKms = st.spectraControls.velWindow;
    const [velMinKms, velMaxKms] = this.getVelocityViewRange(velWindowKms);
    return createDefaultSpectraSnapshot(velWindowKms, {
      velMinKms,
      velMaxKms,
      velWindowKms,
      sightlineId: store.getSelectedSightlineId(),
      selectedIonId: this.selectedIonId,
      bandFilter: st.spectraControls.bandFilter,
      layoutMode: this.spectraLayoutMode,
      selectedLineIds: st.spectraControls.selectedLineIds ?? null,
    });
  }

  private clearWheelHistoryTimer(): void {
    if (this.wheelHistoryTimer !== null) {
      clearTimeout(this.wheelHistoryTimer);
      this.wheelHistoryTimer = null;
    }
  }

  private flushPendingWheelHistory(): void {
    if (this.wheelHistoryTimer !== null) {
      this.clearWheelHistoryTimer();
      this.recordHistorySnapshot();
    }
  }

  private scheduleWheelHistoryCommit(): void {
    this.clearWheelHistoryTimer();
    this.wheelHistoryTimer = setTimeout(() => {
      this.wheelHistoryTimer = null;
      if (this.destroyed) return;
      this.recordHistorySnapshot();
    }, 180);
  }

  private recordHistorySnapshot(st: StudioState = store.get()): void {
    if (this.applyingHistory) return;
    this.viewHistory.commit(this.captureViewSnapshot(st));
    this.syncHistoryButtons();
  }

  private syncHistoryButtons(): void {
    const st = store.get();
    const scaleCfg = SCALE_PHYSICS[st.activeObject.scale];
    const zoomed =
      this.isVelocityZoomed(st.spectraControls.velWindow) ||
      Math.abs(st.spectraControls.velWindow - scaleCfg.defaultVelWindow) > 0.5;
    if (this.historyUndoBtn) {
      this.historyUndoBtn.disabled = !this.viewHistory.canUndo;
    }
    if (this.historyRedoBtn) {
      this.historyRedoBtn.disabled = !this.viewHistory.canRedo;
    }
    if (this.historyResetBtn) {
      this.historyResetBtn.disabled = !zoomed;
      this.historyResetBtn.classList.toggle('is-zoomed', zoomed);
    }
  }

  private applyHistorySnapshot(snap: SpectraViewSnapshot): void {
    this.applyingHistory = true;
    try {
      const st = store.get();
      const patch: Partial<StudioState['spectraControls']> = {};
      if (st.spectraControls.velWindow !== snap.velWindowKms) {
        patch.velWindow = snap.velWindowKms;
      }
      if (st.spectraControls.bandFilter !== snap.bandFilter) {
        patch.bandFilter = snap.bandFilter;
      }
      if (!sameLineIds(st.spectraControls.selectedLineIds, snap.selectedLineIds)) {
        patch.selectedLineIds = snap.selectedLineIds ?? null;
      }
      if (Object.keys(patch).length > 0) {
        store.updateSpectraControls(patch);
      }

      this.viewVelRange = isSpectraViewZoomed(snap)
        ? [snap.velMinKms, snap.velMaxKms]
        : null;

      if (this.spectraLayoutMode !== snap.layoutMode) {
        this.setSpectraViewMode(snap.layoutMode);
      }

      if (this.selectedIonId !== snap.selectedIonId) {
        this.setSelectedIonId(snap.selectedIonId);
      }

      const curSid = store.getSelectedSightlineId();
      if (snap.sightlineId && snap.sightlineId !== curSid) {
        this.selectHostedSightline({ sid: snap.sightlineId }, { dispatchEvent: true });
      }

      this.syncHistoryButtons();
      this.syncInspector();
      this.syncDetectabilityIonSelection();
      this.syncSelectedHighlight();
      this.draw();
    } finally {
      this.applyingHistory = false;
    }
  }

  public undoView(): boolean {
    this.flushPendingWheelHistory();
    const prev = this.viewHistory.undo();
    if (!prev) {
      this.syncHistoryButtons();
      return false;
    }
    uisfx.play('click');
    this.applyHistorySnapshot(prev);
    return true;
  }

  public redoView(): boolean {
    this.flushPendingWheelHistory();
    const next = this.viewHistory.redo();
    if (!next) {
      this.syncHistoryButtons();
      return false;
    }
    uisfx.play('click');
    this.applyHistorySnapshot(next);
    return true;
  }

  public resetZoomView(): boolean {
    this.clearWheelHistoryTimer();
    const st = store.get();
    const scaleCfg = SCALE_PHYSICS[st.activeObject.scale];
    const hasSubZoom = this.isVelocityZoomed(st.spectraControls.velWindow);
    const hasCustomVelWindow =
      Math.abs(st.spectraControls.velWindow - scaleCfg.defaultVelWindow) > 0.5;
    if (!hasSubZoom && !hasCustomVelWindow) {
      this.syncHistoryButtons();
      return false;
    }
    uisfx.play('click');
    if (hasSubZoom) {
      this.viewVelRange = null;
    } else if (hasCustomVelWindow) {
      this.viewVelRange = null;
      store.updateSpectraControls({ velWindow: scaleCfg.defaultVelWindow });
    }
    this.recordHistorySnapshot();
    this.draw();
    return true;
  }

  public getViewHistoryState(): {
    canUndo: boolean;
    canRedo: boolean;
    undoCount: number;
    redoCount: number;
    zoomed: boolean;
    velMinKms: number;
    velMaxKms: number;
  } {
    const st = store.get();
    const [velMinKms, velMaxKms] = this.getVelocityViewRange(st.spectraControls.velWindow);
    return {
      canUndo: this.viewHistory.canUndo,
      canRedo: this.viewHistory.canRedo,
      undoCount: this.viewHistory.undoCount,
      redoCount: this.viewHistory.redoCount,
      zoomed: this.isVelocityZoomed(st.spectraControls.velWindow),
      velMinKms,
      velMaxKms,
    };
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
    this.scheduleResize();
  }

  private scheduleResize(): void {
    if (this.destroyed) return;
    if (this.resizeRafId !== null) {
      cancelAnimationFrame(this.resizeRafId);
      this.resizeRafId = null;
    }
    this.resizeRafId = requestAnimationFrame(() => {
      this.resizeRafId = null;
      if (this.destroyed) return;
      this.resize();
      if (this.controlsOpen) this.fitControlsPopover();
    });
  }

  private scheduleAnalysisResize(av: AnalysisView | null): void {
    if (this.destroyed || !av) return;
    if (this.analysisResizeRafId !== null) {
      cancelAnimationFrame(this.analysisResizeRafId);
      this.analysisResizeRafId = null;
    }
    this.analysisResizeRafId = requestAnimationFrame(() => {
      this.analysisResizeRafId = null;
      if (this.destroyed) return;
      av.resize();
    });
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
    if (this.destroyed) return;
    const tng = this.tngClientMod ?? (this.tngClientMod = await import('../lib/tngSpectraClient'));
    if (this.destroyed) return;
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
      this.lastServerSource = null;
      this.lastServerSynthetic = false;
      this.lastCastParams = null;
      this.lastProvenanceCapsule = null;
      this.lastProvenance = sanitizeDots(tng.buildSalsaProvenanceLabel(payload));
      this.viewMode = 'spectra';
      const st = store.get();
      this.syncProvenance(st);
      this.syncControls(st);
      this.syncInspector();
      this.syncSalsaBanner();
      this.draw();
      if (converted.length > 0) {
        this.emitSpectraCast(st.activeObject.id, null, { losProfile: null, hostedImpactKpc: null });
      }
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

  loadImportedSpectrumTable(table: ParsedSpectrumTable, spec: IonSpectrum): IonSpectrum {
    this.abortCtrl?.abort();
    this.externalSalsaPayload = null;
    this.externalSalsaMode = null;
    this.spectra = [spec];
    this.setSelectedIonId(spec.ionId);
    this.lastSource = 'rust-local';
    this.lastServerSource = null;
    this.lastServerSynthetic = false;
    this.lastCastParams = null;
    this.lastProvenanceCapsule = null;
    this.lastProvenance = sanitizeDots(`Imported 1D table: ${table.filename} (${table.rowCount} samples)`);
    this.viewMode = 'spectra';
    const st = store.get();
    this.syncProvenance(st);
    this.syncControls(st);
    this.syncInspector();
    this.syncSalsaBanner();
    this.draw();
    this.emitSpectraCast(st.activeObject.id, null, { losProfile: null, hostedImpactKpc: null });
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
    // The label is all a saved picture shows, so it must say that the spectrum is made up.
    const made = payload.source_mode !== 'live_archive' && payload.source_mode !== 'disk_cache';
    const spec: IonSpectrum = {
      ionId: raw.ion_id || `obs_${payload.target_id}`,
      label: sanitizeDots(`${made ? 'Demo: ' : ''}${raw.label || payload.name}`),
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
    this.lastServerSource = null;
    this.lastServerSynthetic = false;
    this.lastCastParams = null;
    this.lastProvenanceCapsule = null;
    const modeTag =
      payload.source_mode === 'live_archive'
        ? 'Live Archive'
        : payload.source_mode === 'disk_cache'
          ? 'Disk Cache'
          : 'Made-up demo spectrum';
    const resLabel =
      typeof payload.resolution_r === 'number' && Number.isFinite(payload.resolution_r)
        ? String(Math.round(payload.resolution_r))
        : '\u2014';
    this.lastProvenance = sanitizeDots(
      `${payload.name}   ${payload.instrument} R=${resLabel}   z=${safeFixed(payload.z_abs, 4)}   ${modeTag}`,
    );
    this.viewMode = 'spectra';
    const st = store.get();
    this.syncProvenance(st);
    this.syncControls(st);
    this.syncInspector();
    this.syncSalsaBanner();
    this.draw();
    this.emitSpectraCast(st.activeObject.id, null, { losProfile: null, hostedImpactKpc: null });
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
    if (!this.salsaBannerCssLoaded) {
      this.salsaBannerCssLoaded = true;
      void import('../styles/tng-salsa-banner.css').catch(() => {
        this.salsaBannerCssLoaded = false;
      });
    }
    this.salsaBannerEl.hidden = false;
    const rayPart =
      typeof payload.ray_index === 'number' && Number.isFinite(payload.ray_index)
        ? `Ray #${payload.ray_index}`
        : 'Ray';
    const bPart =
      payload.cutout_geometry && Number.isFinite(payload.cutout_geometry.b_kpc)
        ? `b=${payload.cutout_geometry.b_kpc.toFixed(1)} kpc`
        : '';
    setInlineParts(this.salsaBannerTextEl, [`${payload.sim} z=${payload.z_tag}`, payload.instrument, rayPart, bPart]);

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
        setInlineParts(this.salsaBannerMetricsEl, [
          `${summary.ionLabel}: SALSA log N=${summary.logNText} vs CGS=${cgsMatch.logNTotal.toFixed(2)} (d=${sign}${delta.toFixed(2)})`,
          `EW=${summary.ewText}`,
        ]);
        return;
      }
    }
    setInlineParts(this.salsaBannerMetricsEl, [
      `${summary.ionLabel}: log N=${summary.logNText} (${summary.nSource})`,
      `EW=${summary.ewText}`,
      `dv90=${summary.dv90Text}`,
    ]);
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
      bTurbKms: st.spectraControls.bTurbKms,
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
    let started = false;
    for (let i = 0; i < vels.length; i++) {
      if (!Number.isFinite(vels[i]) || !Number.isFinite(flux[i])) {
        started = false;
        continue;
      }
      const px = mapX(vels[i]);
      const py = mapY(flux[i]);
      if (!started) {
        ctx.moveTo(px, py);
        started = true;
      } else {
        ctx.lineTo(px, py);
      }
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

  private isTrustedRayMessage(ev: MessageEvent): boolean {
    if (typeof window === 'undefined' || typeof document === 'undefined') return false;
    const hostOrigin = window.location?.origin ?? '';
    const frames =
      typeof document.querySelectorAll === 'function'
        ? Array.from(
            document.querySelectorAll<HTMLIFrameElement>(
              'iframe.local3d-iframe, iframe.unified3d-iframe',
            ),
          )
        : [];
    for (const frame of frames) {
      const iframeSrc = frame.getAttribute?.('src') ?? frame.src;
      if (isTrustedViewportKeydownMessage(ev, frame.contentWindow, hostOrigin, iframeSrc, API_BASE)) {
        return true;
      }
    }
    return false;
  }

  private handleWindowMessage(ev: MessageEvent): void {
    if (this.destroyed) return;
    const msg = ev.data;
    if (!msg || typeof msg !== 'object' || msg.type !== 'cgs-ray-selected') return;
    if (
      !isTrustedViewportRayMessage(ev, {
        isTrustedViewportMessage: this.isTrustedViewportMessage ?? ((m) => this.isTrustedRayMessage(m)),
        apiBase: API_BASE,
      })
    ) {
      return;
    }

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

    const moved = isRaySlider(msg.moved) ? rayPatch[msg.moved as keyof RayGeometry] : undefined;
    if (moved !== undefined) {
      this.slideRay(msg.moved, moved, '');
    } else if (rawSid === 'custom-ray') {
      store.updateRay({ ...rayPatch, custom: true });
    } else if (rawSid && !rawSid.startsWith('ray-')) {
      store.selectSightline(rawSid, rayPatch);
    } else {
      store.selectSightline(null, rayPatch, { matchNearest: true });
    }
  }

  private handleSelectSightlineEvent(ev: Event): void {
    if (this.destroyed) return;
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
    if (this.destroyed || this.zoomModal?.isOpen()) return;
    const detail = (ev as CustomEvent<{ delta?: number } | null>).detail;
    const rawDelta = Number(detail?.delta);
    if (!Number.isFinite(rawDelta) || rawDelta === 0) return;
    this.stepSightline(rawDelta < 0 ? -1 : 1);
  }

  clearPendingHostedSightline(): void {
    this.pendingHostedSelection = null;
  }

  getActiveHostedSightlineIndex(): number | undefined {
    const sid = store.getSelectedSightlineId();
    if (!sid || !this.activeHosted) return undefined;
    if (this.activeHosted.sid === sid && Number.isFinite(this.activeHosted.sightlineIndex)) {
      return Math.trunc(this.activeHosted.sightlineIndex);
    }
    const idx = this.activeHosted.entryIds.indexOf(sid);
    return idx >= 0 ? idx : undefined;
  }

  private flushPendingHostedSelection(objectId: string): void {
    const pending = this.pendingHostedSelection;
    if (!pending || pending.objectId !== objectId) return;
    if (!this.activeHosted || this.activeHosted.entryIds.length === 0) return;
    this.pendingHostedSelection = null;
    this.selectHostedSightline(pending.target, pending.opts);
  }

  selectHostedSightline(
    target: { sid?: string; index?: number },
    opts?: { dispatchEvent?: boolean },
  ): void {
    if (!this.activeHosted || this.activeHosted.entryIds.length === 0) {
      const hasIndex = typeof target.index === 'number' && Number.isFinite(target.index);
      const hasSid = typeof target.sid === 'string' && target.sid.trim().length > 0;
      if (hasIndex || hasSid) {
        this.pendingHostedSelection = {
          objectId: store.get().activeObject.id,
          target: {
            ...(hasIndex ? { index: Math.trunc(target.index as number) } : {}),
            ...(hasSid ? { sid: (target.sid as string).trim() } : {}),
          },
          opts: opts ? { ...opts } : undefined,
        };
      }
      return;
    }
    this.pendingHostedSelection = null;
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
    this.flushPendingWheelHistory();
    store.selectSightline(nextSid, rayPatch);
    this.recordHistorySnapshot();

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
      losRay: this.getCastEnds(),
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

  private slideRay(key: keyof RayGeometry, value: number, shown: string): void {
    const base = this.rayBase?.objectId === store.get().activeObject.id ? this.rayBase : null;
    if (!base) {
      store.updateRay({ [key]: value, custom: true });
      return;
    }
    const from = store.isCustomRayActive() && !store.getSelectedSightlineId() ? store.get().ray : base.ray;
    const next = { ...from, [key]: shown === this.rayRest?.[key] ? base.ray[key] : value };
    // The store wraps angles and a link rounds them, which can move their last digits.
    const home = (Object.keys(base.ray) as Array<keyof RayGeometry>).every((k) => sameSlider(next[k], base.ray[k]));
    if (home) store.selectSightline(base.sid, base.ray);
    else store.updateRay({ ...next, custom: true });
  }

  /** A moved library ray is a new cast, often with another ion table than the stored spectra: say so where its b is. */
  private newRayText(st: StudioState): string {
    const base = this.rayBase;
    if (!base || base.objectId !== st.activeObject.id || !store.isCustomRayActive()) return '';
    const table = (name: string): string => /FG\d+|HM\d+/.exec(name)?.[0] ?? '';
    const now = table(this.lastSource === 'rust-local' ? this.getShownIonModel() : '');
    const then = table(base.ionModel ?? '');
    return now && then && now !== then ? `New ray, ion table ${now} not ${then}, ` : 'New ray, ';
  }

  /** Remember the drawn stored ray as the start of slider moves. */
  private setRayBase(st: StudioState, hosted: HostedSightlineMeta | null, library: boolean): void {
    const entry = hosted?.entries?.find((e) => e.id === hosted.sid);
    if (!hosted || !entry?.p0 || !entry.p1) return;
    this.rayBase = {
      objectId: st.activeObject.id,
      sid: hosted.sid,
      // The store clamps the inclination to its slider.
      ray: clampRay(hostedSelectionRay(st.activeObject, hosted.bKpc, hosted.azimuthDeg, hosted.inclinationDeg)),
      angles: { bKpc: hosted.bKpc, azimuthDeg: hosted.azimuthDeg, inclinationDeg: hosted.inclinationDeg },
      p0: entry.p0,
      p1: entry.p1,
      boxFrame: library,
      ionModel: library ? hosted.ionModel : undefined,
    };
    this.rayRest = null;
    store.setRayBaseId(library ? hosted.sid : null);
    const base = this.rayBase;
    if (library && publishesGasCells(st.activeObject)) {
      void libraryRayForCast(st.activeObject, base, new AbortController().signal)
        .then((cells) => (base.cells = cells))
        .catch(() => {});
    }
  }

  /** A link, reload or session names the stored ray its moved ray started from. */
  private async restoreRayBase(st: StudioState, signal: AbortSignal): Promise<void> {
    const sid = store.getRayBaseId();
    const obj = st.activeObject;
    if (!sid || (this.rayBase?.objectId === obj.id && this.rayBase.sid === sid) || !publishesGasCells(obj)) return;
    const catalog = await fetchHostedCatalog(obj, signal);
    const entry = catalog?.entries.find((e) => e.id === sid);
    if (!entry?.p0 || !entry.p1) throw new Error('The sightline this ray was moved from is not in this library');
    await fillInclinations(obj, [entry], signal);
    if (signal.aborted) return;
    const inclinationDeg = hostedEntryInclinationDeg(entry);
    const at: RayAngles = { bKpc: entry.b_kpc, azimuthDeg: entry.azimuth_deg ?? 0, inclinationDeg };
    const ray = clampRay(hostedSelectionRay(obj, at.bKpc, at.azimuthDeg, at.inclinationDeg));
    this.rayBase = {
      objectId: obj.id,
      sid,
      ray,
      angles: at,
      p0: entry.p0,
      p1: entry.p1,
      boxFrame: true,
    };
    this.rayRest = this.sliderText(ray, getPhysicalRayBounds(obj).halfBox);
  }

  private sliderText(ray: RayGeometry, halfBox: number): Record<keyof RayGeometry, string> {
    // The slider snaps to its own steps, so its text is read back from it.
    const shown = this.impactInput.value;
    this.impactInput.value = String(Number((ray.impactB * halfBox).toPrecision(4)));
    const impactB = this.impactInput.value;
    this.impactInput.value = shown;
    return { impactB, azimuthDeg: String(Math.round(ray.azimuthDeg)), inclinationDeg: String(Math.round(ray.inclinationDeg)) };
  }

  /** Tell 3D and the 2D map which line the sliders name now; the cast of that same line follows. */
  private traceRay(st: StudioState): void {
    this.traceAbort?.abort();
    if (!store.isCustomRayActive() || store.getSelectedSightlineId()) return;
    this.traceAbort = new AbortController();
    // Without a frame there is no line; the cast says why.
    this.movedRayEnds(st, this.traceAbort.signal).catch(() => {});
  }

  /** End points of the ray the sliders ask for, or null when its angles are all there is (a local file without a survey). */
  private async movedRayEnds(st: StudioState, signal: AbortSignal): Promise<{ p0: Vec3; p1: Vec3 } | null> {
    const obj = st.activeObject;
    await this.restoreRayBase(st, signal);
    const base = this.rayBase?.objectId === obj.id ? this.rayBase : null;
    const bounds = getPhysicalRayBounds(obj);
    const angles = (r: RayGeometry): RayAngles => ({
      bKpc: r.impactB * bounds.halfBox * bounds.toKpc,
      azimuthDeg: r.azimuthDeg,
      inclinationDeg: r.inclinationDeg,
    });
    const to = angles(st.ray);
    if (base) {
      // A slider that was not touched keeps the ray's own value.
      if (sameSlider(st.ray.impactB, base.ray.impactB)) to.bKpc = base.angles.bKpc;
      if (sameSlider(st.ray.azimuthDeg, base.ray.azimuthDeg)) to.azimuthDeg = base.angles.azimuthDeg;
      if (sameSlider(st.ray.inclinationDeg, base.ray.inclinationDeg)) to.inclinationDeg = base.angles.inclinationDeg;
    }
    let cells: { p0: Vec3; p1: Vec3 } | null = null;
    let line: { p0: Vec3; p1: Vec3 };
    if (base && !base.boxFrame) {
      cells = moveRay(base.p0, base.p1, base.angles, to);
      line = cells;
    } else if (resolveHostedLibraryBaseUrl(obj)) {
      const from = base && { p0: base.p0, p1: base.p1, from: base.angles };
      const moved = await moveLibraryRay(obj, from, to, 0.5 * defaultRayLengthKpc(obj), signal);
      cells = moved.cells;
      line = moved.line;
    } else {
      line = rayFromStudioAngles(obj, st.ray);
    }
    if (!signal.aborted) rememberCastLine(obj.id, st.ray, { ...line, b_kpc: to.bKpc });
    return cells;
  }

  stepSightline(delta: -1 | 1): void {
    if (!this.activeHosted || this.activeHosted.entryIds.length <= 1) return;
    if (this.isSightlineFilterActive()) {
      const matches = this.finderMatches;
      if (matches.length === 0) return;
      const curSid = store.getSelectedSightlineId() ?? this.activeHosted.sid;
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
    // Count from the sightline asked for, which may still be loading.
    const asked = this.activeHosted.entryIds.indexOf(store.getSelectedSightlineId() ?? '');
    const nextIdx = ((asked >= 0 ? asked : this.activeHosted.sightlineIndex) + delta + n) % n;
    this.selectHostedSightline({ index: nextIdx }, { dispatchEvent: true });
  }

  private prefetchAdjacentSightlines(object: CosmicObject, hosted: HostedSightlineMeta): void {
    if (hosted.entryIds.length <= 1) return;
    const baseUrl = resolveHostedLibraryBaseUrl(object);
    if (!baseUrl) return;

    if (this.prefetchTimer !== null) {
      window.clearTimeout(this.prefetchTimer);
      this.prefetchTimer = null;
    }
    if (this.prefetchIdleId !== null && typeof window !== 'undefined') {
      const cic = (window as unknown as { cancelIdleCallback?: (id: number) => void }).cancelIdleCallback;
      if (typeof cic === 'function') cic(this.prefetchIdleId);
      this.prefetchIdleId = null;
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
      this.prefetchIdleId = null;
      if (this.destroyed) return;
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
      if (this.destroyed) return;
      const ric = (window as unknown as { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number })
        .requestIdleCallback;
      if (typeof ric === 'function') {
        this.prefetchIdleId = ric(runPrefetch, { timeout: 600 });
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
          if (this.destroyed) {
            inst.destroy();
          } else {
            this.zoomModal = inst;
          }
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
      sourceLabel: spec.line ? lineProvenanceText(spec.line, spec.bTurbKms) : this.lastProvenance,
      provenanceCapsule: this.lastProvenanceCapsule,
      anomalies: this.lastAnomalies,
      requestRefit: this.requestRefit,
    };
    if (this.zoomModal) {
      this.zoomModal.open(payload);
    } else {
      void this.ensureZoomModal()
        .then((modal) => {
          if (this.destroyed) return;
          modal.open(payload);
        })
        .catch((err) => {
          console.warn('Failed to load IonZoomModal', err);
        });
    }
  }

  /** The expanded view's refit: the "Fitted components" fit, so both views state the same limits. */
  private requestRefit = async (spec: IonSpectrum, noisy?: Float32Array): Promise<IonFit> => {
    const inp = this.fitInputFor(spec, store.get());
    if (noisy) inp.spec = { ...spec, noisy };
    const key = fitCacheKey(inp);
    const fit = this.fitCache.get(key) ?? (await requestIonFit(inp));
    this.fitCache.set(key, fit);
    return fit;
  };

  private buildCastKey(st: StudioState): string {
    const c = st.spectraControls;
    const r = st.ray;
    const bTxt = Number.isFinite(r.impactB) ? r.impactB.toFixed(4) : '0.0000';
    const azTxt = Number.isFinite(r.azimuthDeg) ? Math.round(r.azimuthDeg) : 0;
    const incTxt = Number.isFinite(r.inclinationDeg) ? Math.round(r.inclinationDeg) : 0;
    return [
      st.engineMode,
      st.activeObject.id,
      st.activeObject.scale,
      st.activeObject.boxSize,
      store.getSelectedSightlineId() ?? '',
      store.isCustomRayActive() ? 'custom' : 'hosted',
      store.shouldMatchNearestSightline() ? 'nearest' : 'default',
      bTxt,
      azTxt,
      incTxt,
      c.velWindow,
      c.uvLsf ?? '',
      c.bTurbKms ?? DEFAULT_B_TURB_KMS,
      c.estimator ?? '',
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
    const cos = this.castUvLsf(st);
    // The observed redshift decides which lines a tabulated LSF reaches.
    return [c.rUV, c.rEUV, c.rXray, c.snr, cos ? `${cos}@${getObservatoryState().zObs}` : '', settingsStore.get().lsfMode].join('|');
  }

  /** Re-convolve server spectra for the current R and S/N without another raycast. */
  private reconvolveSpectra(st: StudioState, opts?: { emit?: boolean }): void {
    const c = st.spectraControls;
    const bypassLsf = settingsStore.get().lsfMode === 'none';
    this.spectra = this.spectra.map((sp, i) => {
      // A generated line has its own noise seed on the server, which generates it again below.
      if (sp.line) return sp;
      const idx = serverIonIndex(sp.ionId);
      const r = bypassLsf ? 0 : bandResolvingPower(sp.band, c);
      return reconvolveServerSpectrum(sp, idx >= 0 ? idx : i, r, c.snr, this.lastNoiseSeed);
    });
    if (this.anomaliesDerived) this.lastAnomalies = this.deriveClientAnomalies(this.spectra);
    if (opts?.emit !== false) {
      this.emitSpectraCast(st.activeObject.id);
    }
    if (opts?.emit !== false) this.syncGeneratedLines();
  }

  private emitSpectraCast(
    objectId: string,
    error: string | null = null,
    overrides?: { losProfile?: LosProfileSample[] | null; hostedImpactKpc?: number | null },
  ): void {
    const hostedImpactKpc =
      overrides && 'hostedImpactKpc' in overrides
        ? (overrides.hostedImpactKpc ?? null)
        : this.activeHosted && Number.isFinite(this.activeHosted.bKpc)
          ? this.activeHosted.bKpc
          : null;
    const losProfile =
      overrides && 'losProfile' in overrides ? (overrides.losProfile ?? null) : this.lastLosProfile;
    dispatchSpectraCast({
      objectId,
      source: this.lastSource,
      procedural: this.lastServerSynthetic,
      spectra: withoutGeneratedLines(this.spectra),
      losProfile,
      hostedImpactKpc,
      error,
    });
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
              data-tip-title="Synthetic Absorption Spectra"
              data-tip="16-ion Voigt absorption profiles convolved with instrument LSF and photon noise."
              data-tip-physics="τ(v) = N σ₀ f λ₀ H(a, u)  |  Click any ion for high-res zoom"
            >${renderShellGlassIcon('tab-spectra', 14)}<span>Spectra</span></button>
            <button
              type="button"
              class="segmented-btn pane-tab"
              role="tab"
              aria-selected="false"
              tabindex="-1"
              data-view="detectability"
              data-tip-title="Facility Detectability &amp; Sensitivity"
              data-tip="Compare sightline EW significance against HST/COS, HWO, XRISM, Athena X-IFU, and LEM."
              data-tip-physics="S/N_min(R) for 3σ &amp; 5σ detections across redshifted z_obs"
            >${renderControlGlassIcon('spec-lsf', 14)}<span>Detectability</span></button>
            <button
              type="button"
              class="segmented-btn pane-tab"
              role="tab"
              aria-selected="false"
              tabindex="-1"
              data-view="analysis"
              data-tip-title="CGM / ICM Statistical Analysis"
              data-tip="Radial N(ion)(b), T–nₕ phase diagram, covering fractions, LOS profiles, and azimuthal bimodality."
              data-tip-physics="CLOUDY c17.03 / c23.01  |  Wilson 68% CI  |  Obs Crossmatch"
            >${renderControlGlassIcon('spec-voigt', 14)}<span>Analysis</span></button>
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
                data-tip-title="Sightline Array"
                data-tip="Cast an array of sightlines through the loaded snapshot. Impact parameters are stratified over the b range, azimuths follow the golden angle. Covering fraction and azimuthal trends appear in Analysis."
                data-tip-physics="36 / 64 / 100 rays  |  16 ions"
              ><span data-slot="local-survey-label">Array 64</span></button>
              <button
                type="button"
                class="mini-pill-btn local-survey-caret"
                data-action="toggle-local-survey-menu"
                data-slot="local-survey-caret"
                aria-haspopup="menu"
                aria-expanded="false"
                aria-label="Sightline array settings"
                data-tip-title="Array Settings"
                data-tip="Ray count and impact-parameter range."
              >▾</button>
              <div class="local-survey-menu" data-slot="local-survey-menu" role="menu" hidden>
                <button type="button" class="local-survey-opt" role="menuitem" data-survey-rays="36">36 rays <span class="mono">Fast</span></button>
                <button type="button" class="local-survey-opt active" role="menuitem" data-survey-rays="64">64 rays <span class="mono">Standard</span></button>
                <button type="button" class="local-survey-opt" role="menuitem" data-survey-rays="100">100 rays <span class="mono">Dense</span></button>
                <div class="local-survey-brange" role="group" aria-label="Impact parameter range in kpc">
                  <span>b</span>
                  <input type="number" min="0" step="1" inputmode="decimal" placeholder="auto" data-slot="local-survey-bmin" aria-label="Minimum impact parameter (kpc)" />
                  <span>to</span>
                  <input type="number" min="0" step="1" inputmode="decimal" placeholder="auto" data-slot="local-survey-bmax" aria-label="Maximum impact parameter (kpc)" />
                  <span class="mono">kpc</span>
                </div>
              </div>
            </div>
            <button
              type="button"
              class="mini-pill-btn"
              data-action="snap-hosted"
              data-slot="snap-hosted-btn"
              hidden
              data-tip-title="Return to Precomputed Catalog"
              data-tip="Return from custom raycast to the precomputed hosted THOR sightline catalog."
              style="height:24px;font-size:11px;"
            >↩ Catalog</button>
            <button
              type="button"
              class="mini-pill-btn spectra-bar-toggle"
              data-action="toggle-spectra-controls-bar"
              data-slot="spectra-bar-toggle"
              aria-expanded="true"
              aria-controls="spectra-context-row"
              aria-label="Hide spectra controls"
              data-tip-title="Toggle Spectra Controls Bar"
              data-tip="Collapse or expand the secondary filter and instrument bar to maximize spectrum grid height."
              data-tip-shortcut="Shift+C"
            >${renderShellGlassIcon('rail-layers', 14)}<span>Controls</span><span class="spectra-bar-toggle-chevron" data-slot="spectra-bar-toggle-chevron" aria-hidden="true">▴</span></button>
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
              <kbd class="sf-kbd">${formatShortcutLabel('Mod+J')}</kbd>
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

            <div class="line-picker-anchor" data-slot="line-picker-anchor">
              <button
                type="button"
                class="segmented-btn line-picker-btn"
                data-action="toggle-line-picker"
                data-slot="line-picker-btn"
                aria-haspopup="dialog"
                aria-expanded="false"
                data-tooltip="Choose which lines are shown"
              >Lines</button>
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

            <div class="segmented spectra-history-group" role="group" aria-label="Spectrum zoom and view history" data-slot="spectra-history-group">
              <button
                type="button"
                class="segmented-btn spectra-history-btn"
                data-action="spectra-history-undo"
                data-slot="spectra-history-undo"
                aria-label="Undo spectrum view"
                disabled
                data-tip-title="Undo Spectrum View"
                data-tip="Restore previous velocity zoom, pan, or sightline view state."
                data-tip-shortcut="⌘Z"
              >↩</button>
              <button
                type="button"
                class="segmented-btn spectra-history-btn"
                data-action="spectra-history-redo"
                data-slot="spectra-history-redo"
                aria-label="Redo spectrum view"
                disabled
                data-tip-title="Redo Spectrum View"
                data-tip="Re-apply undone velocity zoom, pan, or sightline view state."
                data-tip-shortcut="⇧⌘Z"
              >↪</button>
              <button
                type="button"
                class="segmented-btn spectra-history-btn spectra-reset-zoom-btn"
                data-action="spectra-reset-zoom"
                data-slot="spectra-reset-zoom"
                aria-label="Reset spectrum zoom"
                disabled
                data-tip-title="Reset Spectrum Zoom"
                data-tip="Reset velocity window and pan offset to full sightline range."
                data-tip-shortcut="⌘0"
              >1:1</button>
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
                    <div class="spectra-popover-sub mono" data-slot="source-badge">THOR / CLOUDY c17.03 (stored spectra)</div>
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
                    <button type="button" role="checkbox" aria-checked="false" class="spectra-layer-check" data-toggle="fit" data-testid="spectra-fit-toggle" data-tip-title="Fitted components" data-tip="Automatic Voigt fit of the noisy spectrum by the HaloSight engine: Levenberg–Marquardt with the instrument LSF, components added while the BIC improves. Ink: model; colour: components; ticks: centres (dashed = bound or unconstrained, arrow = saturated lower limit).">
                      <span class="check-box" aria-hidden="true">✓</span>
                      <span>Fitted components</span>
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
                    <select class="obs-select" data-spectra-uv-lsf aria-label="UV line spread function" data-tip-title="UV Line Spread Function" data-tip="Tabulated STScI COS LP4 LSFs with non-Gaussian wings (G130M/1291: 1134–1430 Å, detector gap 1274–1310 Å; G160M/1611: 1420–1782 Å, detector gap 1580–1617 Å). Lines outside the active grating's observed wavelength range fall back to Gaussian R.">
                      <option value="">Gaussian R</option>
                      <option value="cos_g130m_lp4">HST/COS G130M (1134–1430 Å; gap 1274–1310 Å)</option>
                      <option value="cos_g160m_lp4">HST/COS G160M (1420–1782 Å; gap 1580–1617 Å)</option>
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
                      <span class="slider-header"><span>Turbulence</span><span class="slider-val mono" data-val="bTurb">0 km/s</span></span>
                      <input type="range" class="studio-range" min="0" max="30" step="1" data-slider="bTurb" data-tooltip="Width added to every cell. 0 keeps the thermal widths." />
                    </label>
                    <label class="slider-control">
                      <span class="slider-header"><span>Vel Window</span><span class="slider-val mono" data-val="velWindow">±600 km/s</span></span>
                      <input type="range" class="studio-range" min="200" max="1500" step="50" data-slider="velWindow" />
                    </label>
                  </div>
                </div>

                <div class="spectra-popover-section">
                  <div class="field-group-label">Sightline Ray</div>
                  <div class="obs-popover-row">
                    <select class="obs-select" data-spectra-estimator aria-label="Sightline estimator" data-tip-title="Sightline estimator" data-tip="Particle codes: each particle adds the line integral of its smoothing kernel. Grid codes: the path through the box of each cell. Moving-mesh codes: the nearest cell at every point.">
                      <option value="">Estimator: kernel, or cells</option>
                      <option value="nearest_cell">Estimator: nearest cell</option>
                    </select>
                  </div>
                  <div class="spectra-sliders-grid">
                    <label class="slider-control">
                      <span class="slider-header"><span data-slot="impact-label">Impact b (kpc)</span><span class="slider-val mono" data-val="impactB">69.0 kpc</span></span>
                      <input type="range" class="studio-range" min="0" max="226" step="1" data-slider="impactB" />
                    </label>
                    <label class="slider-control">
                      <span class="slider-header"><span data-slot="azimuth-label">Azimuth φ</span><span class="slider-val mono" data-val="azimuth">38°</span></span>
                      <input type="range" class="studio-range" min="0" max="360" step="1" data-slider="azimuth" />
                    </label>
                    <label class="slider-control">
                      <span class="slider-header"><span data-slot="inclination-label">Inclination θ</span><span class="slider-val mono" data-val="inclination">64°</span></span>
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
              data-tip-physics="Ray integral + CLOUDY ion fractions"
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
          <p class="physical-intuition-text physical-intuition-lead" data-slot="intuition-lead">Dips in normalized flux trace intervening halo gas absorbing background quasar light; velocity v = 0 km/s marks the host galaxy systemic frame.</p>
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
          aria-describedby="cgs-spectra-canvas-summary"
        ></canvas>
        <p id="cgs-spectra-canvas-summary" class="sr-only" data-slot="canvas-summary">Synthetic multi-ion absorption spectrum plotting normalized flux against rest-frame velocity.</p>
        <div class="spectra-retry-bar" data-spectra-retry-bar role="alert" hidden>
          <span data-slot="spectra-retry-msg">Unable to refresh sightline spectra.</span>
          <button type="button" class="mini-pill-btn" data-spectra-retry>Retry</button>
          <button type="button" class="mini-pill-btn" data-spectra-retry-dismiss aria-label="Dismiss spectra error">Dismiss</button>
        </div>
        <div class="cgs-loading-hairline" data-slot="spectra-loading-hairline" hidden aria-hidden="true"></div>
        <div class="cgs-computing-pill" data-slot="spectra-computing-pill" role="status" aria-live="polite" hidden>
          <span class="cgs-computing-dot" aria-hidden="true"></span>
          <span data-slot="spectra-computing-text">Computing…</span>
        </div>
        <div class="spectra-loading" data-slot="spectra-loading" role="status">Loading spectra</div>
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
          <canvas class="spectra-xcorr-canvas" data-slot="xcorr-canvas" width="524" height="196" role="img" aria-label="Velocity cross-correlation sparkline" aria-describedby="cgs-spectra-xcorr-summary"></canvas>
          <p id="cgs-spectra-xcorr-summary" class="sr-only">Cross-correlation function ξ(Δv) showing velocity alignment between ion absorption profiles.</p>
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
          <span class="spectra-footer-provenance" data-slot="provenance-badge"></span>
          <span class="v-sep" aria-hidden="true"></span>
          <span class="spectra-footer-detail mono" data-slot="provenance-detail">Loading spectra</span>
          <button type="button" class="spectra-footer-ray-id" data-action="copy-ray-id" data-tip-title="Copy ray ID" hidden>Ray ID</button>
          <span class="spectra-anomaly-chip mono" data-spectra-anomaly-chip hidden></span>
          <span
            class="spectra-lut-clamp-notice mono"
            data-spectra-lut-clamp-notice
            role="status"
            aria-live="polite"
            hidden
          ></span>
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
    this.cellView = new CellContribution({ onHover: (cell, data) => this.onCellHover(cell, data) });
    this.canvasWrap.after(this.cellView.el);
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
        if (this.destroyed) return;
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
    const onCompActivate = (e: Event): void => {
      const chip = (e.target as HTMLElement | null)?.closest<HTMLElement>('[data-cell-v]');
      if (!chip) return;
      if (e instanceof KeyboardEvent) {
        if (e.key !== 'Enter' && e.key !== ' ') return;
        e.preventDefault();
      }
      this.brushComponentWindow(Number(chip.dataset.cellV), Number(chip.dataset.cellB));
    };
    this.inspectorEl.addEventListener('click', onCompActivate);
    this.inspectorEl.addEventListener('keydown', onCompActivate);
    this.sourceBadgeEl = this.el.querySelector('[data-slot="source-badge"]')!;
    this.provenanceFooterEl = this.el.querySelector('[data-slot="provenance-bar"]')!;
    this.provenanceBadgeEl = this.el.querySelector('[data-slot="provenance-badge"]')!;
    this.provenanceDetailEl = this.el.querySelector('[data-slot="provenance-detail"]')!;
    this.rayIdBtn = this.el.querySelector('[data-action="copy-ray-id"]')!;
    this.loadingEl = this.el.querySelector('[data-slot="spectra-loading"]')!;
    this.loadingHairlineEl = this.el.querySelector('[data-slot="spectra-loading-hairline"]');
    this.computingPillEl = this.el.querySelector('[data-slot="spectra-computing-pill"]');
    this.computingPillTextEl = this.el.querySelector('[data-slot="spectra-computing-text"]');
    this.historyUndoBtn = this.el.querySelector<HTMLButtonElement>('[data-slot="spectra-history-undo"]')!;
    this.historyRedoBtn = this.el.querySelector<HTMLButtonElement>('[data-slot="spectra-history-redo"]')!;
    this.historyResetBtn = this.el.querySelector<HTMLButtonElement>('[data-slot="spectra-reset-zoom"]')!;
    this.rayIdBtn.addEventListener('click', () => {
      const id = this.rayIdBtn.dataset.rayId;
      if (id) void copyTextWithFeedback(id, { button: this.rayIdBtn });
    });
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
    this.lutClampNoticeEl = this.el.querySelector('[data-spectra-lut-clamp-notice]')!;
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
    this.el.querySelector<HTMLButtonElement>('[data-spectra-retry-dismiss]')?.addEventListener('click', () => {
      this.retryBarEl.hidden = true;
      uisfx.play('select');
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
          this.hoverReadout.innerHTML = `<span>${escapeHtml(spaceIonLabel(activeSpec.label))}</span><span class="v-sep" aria-hidden="true"></span><span>${vf.vTag} = ${vDisp >= 0 ? '+' : ''}${vDisp.toFixed(0)} km/s</span>`;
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
    this.linePickerAnchorEl = this.el.querySelector('[data-slot="line-picker-anchor"]')!;
    this.linePickerBtn = this.el.querySelector('[data-slot="line-picker-btn"]')!;
    this.linePicker = new LinePicker({
      onChange: (ids) => this.applyLineSelection(ids),
      onCancel: () => this.cancelLineGeneration(),
      onClose: () => {
        const hadFocus = this.linePicker.el.contains(document.activeElement);
        this.linePickerBtn.classList.remove('active');
        this.linePickerBtn.setAttribute('aria-expanded', 'false');
        if (hadFocus) this.linePickerBtn.focus({ preventScroll: true });
      },
    });
    this.linePickerAnchorEl.appendChild(this.linePicker.el);
    this.canvasWrap.addEventListener(
      'scroll',
      () => this.canvasWrap.style.setProperty('--grid-scroll-y', `${this.canvasWrap.scrollTop}px`),
      { passive: true },
    );
    this.linePicker.el.addEventListener('click', (e) => e.stopPropagation());
    this.linePickerBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.setLinePickerOpen(!this.linePicker.isOpen());
    });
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
    this.estimatorSelect = this.el.querySelector('[data-spectra-estimator]')!;
    this.rEuvInput = this.el.querySelector('[data-slider="rEUV"]')!;
    this.rXrayInput = this.el.querySelector('[data-slider="rXray"]')!;
    this.snrInput = this.el.querySelector('[data-slider="snr"]')!;
    this.bTurbInput = this.el.querySelector('[data-slider="bTurb"]')!;
    this.velInput = this.el.querySelector('[data-slider="velWindow"]')!;
    this.castNowBtn = this.el.querySelector('[data-action="cast-now"]')!;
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
      toggleShowExplanationsPreference(uiMode, store.get().experienceMode);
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
    const visible = shouldDisplayPhysicalIntuition(uiMode, showOverride, store.get().experienceMode);
    if (visible && !this.physicalIntuitionCssLoaded) {
      this.physicalIntuitionCssLoaded = true;
      void import('../styles/physical-intuition-strip.css').catch(() => {
        this.physicalIntuitionCssLoaded = false;
      });
    }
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
    // The tabulated COS LSFs belong to HST/COS only; another observatory's R replaces them.
    const uvLsf = preset.id === 'hst-cos' ? store.get().spectraControls.uvLsf : undefined;
    if (preset.studioBand === 'X-ray') {
      store.updateSpectraControls({ rXray: preset.R, snr: preset.snr, uvLsf });
    } else {
      store.updateSpectraControls({ rUV: preset.R, snr: preset.snr, uvLsf });
    }
  }

  /** Last LSF label and frame reason sent to onControlStatus (for surfaces built after the first sync). */
  getControlStatus(): { lsfLabel: string; frameReason: string | null } | null {
    return this.lastControlStatus;
  }

  /** Facts the Spectra control rules depend on (lib/mapSpectraRules.ts). */
  private spectraFacts(st: StudioState, hosted: boolean): SpectraFacts {
    const obs = getObservatoryState();
    const bandObservable: Partial<Record<'UV' | 'EUV' | 'X-ray', boolean>> = {};
    for (const sp of this.spectra) {
      const inBand = isInObservatoryBand(observedWavelengthA(sp.wavelengthA, obs.zObs), obs.preset);
      bandObservable[sp.band] = Boolean(bandObservable[sp.band]) || inBand;
    }
    return {
      presetName: obs.preset.shortName,
      bandObservable,
      lsfMode: settingsStore.get().lsfMode,
      salsaFixed: this.externalSalsaMode === 'spectra_only' && this.externalSalsaPayload !== null,
      hosted,
      generatedLines: this.spectra.some((sp) => sp.line),
      zObs: getObservatoryState().zObs,
      showNoise: st.spectraControls.showNoise,
      uvLinesRestA: this.spectra.filter((sp) => sp.band === 'UV').map((sp) => sp.wavelengthA),
    };
  }

  /** The tabulated UV LSF a live cast applies (hosted spectra never read it). */
  castUvLsf(st: StudioState): UvLsfId | undefined {
    return effectiveUvLsf(st.spectraControls.uvLsf, getObservatoryState().presetId, this.spectraFacts(st, false));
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
    if (!this.detectIonListEl || this.viewMode !== 'detectability') return;
    if (!this.detectabilityMod) {
      void this.ensureDetectabilityRenderer().catch(() => {});
      return;
    }
    this.detectabilityMod.syncDetectabilityIonRailDom({
      detectIonListEl: this.detectIonListEl,
      obsInBandCountEl: this.obsInBandCountEl,
      hoverReadout: this.hoverReadout,
      selectedIonId: this.selectedIonId,
      getVisibleSpectra: () => this.getVisibleSpectra(),
      readThemePalette,
      computeIonMetrics,
      setSelectedIonId: (id) => this.setSelectedIonId(id),
      syncInspector: () => this.syncInspector(),
      syncDetectabilityIonSelection: () => this.syncDetectabilityIonSelection(),
      syncSelectedHighlight: () => this.syncSelectedHighlight(),
      draw: () => this.draw(),
      openIonZoom: (spec) => this.openIonZoom(spec),
    });
  }

  private renderEmissionSbStrip(
    cond: EmissionScaleConditions,
    data: CloudyEmissivitiesResult | null,
  ): void {
    if (!this.emissionSbStripEl) return;
    if (!this.detectabilityMod) {
      void this.ensureDetectabilityRenderer().catch(() => {});
      return;
    }
    this.detectabilityMod.renderEmissionSbStripDom(
      this.emissionSbStripEl,
      EMISSION_STRIP_LINES,
      cond,
      data,
      normalizeEmissionRedshift,
    );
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
    const cond: EmissionScaleConditions = { ...baseCond, redshift, model: st.cloudyModel };
    const cached = cloudyEmissivitiesCache.get(getEmissionConditionsCacheKey(cond)) ?? null;

    this.renderEmissionSbStrip(cond, cached);
    if (cached) return;

    const reqId = ++this.emissionSbReqId;
    void fetchCloudyEmissivitiesCached(cond).then((res) => {
      if (this.destroyed || reqId !== this.emissionSbReqId || this.viewMode !== 'detectability') return;
      this.renderEmissionSbStrip(cond, res);
    });
  }

  private setControlsOpen(open: boolean): void {
    if (this.controlsOpen === open) return;
    if (open) {
      this.ensureControlsPopoverCss();
      this.ensureObsDetectabilityCss();
    }
    if (open && this.sightlineFinderOpen) {
      this.closeSightlineFinder({ silent: true });
    }
    if (open) this.linePicker?.close();
    this.controlsOpen = open;
    this.controlsPopover.classList.toggle('open', open);
    if (open) this.fitControlsPopover(); // a closed panel has no layout to measure
    this.controlsPopover.setAttribute('aria-hidden', String(!open));
    this.controlsBtn.classList.toggle('active', open);
    this.controlsBtn.setAttribute('aria-expanded', String(open));
    uisfx.play(open ? 'popover-open' : 'popover-close');
  }

  /** The toolbar above the panel wraps to more rows on a narrow screen: the panel ends with the page and scrolls inside. */
  private fitControlsPopover(): void {
    const box = this.controlsPopover.offsetParent?.getBoundingClientRect();
    if (!box) return;
    const room = this.el.getBoundingClientRect().bottom - box.top - this.controlsPopover.offsetTop - 8;
    this.controlsPopover.style.setProperty('--popover-room', `${Math.max(160, Math.round(room))}px`);
  }

  private ensureControlsPopoverCss(): void {
    if (this.controlsPopoverCssLoaded) return;
    this.controlsPopoverCssLoaded = true;
    void Promise.all([
      import('../styles/spectra-controls-popover.css'),
      import('../styles/spectra-dock-popover-controls.css'),
    ]).then(() => this.fitControlsPopover()).catch(() => {
      this.controlsPopoverCssLoaded = false;
    });
  }

  private ensureObsDetectabilityCss(): void {
    if (this.obsDetectabilityCssLoaded) return;
    this.obsDetectabilityCssLoaded = true;
    void import('../styles/obs-detectability-controls.css').catch(() => {
      this.obsDetectabilityCssLoaded = false;
    });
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
    this.linePicker?.close();
    this.sightlineFinderOpen = true;
    void this.ensureSightlineFinderTools().catch(() => {});
    this.sightlineFinderPopover.classList.add('open');
    this.sightlineFinderPopover.setAttribute('aria-hidden', 'false');
    this.sightlineIndexEl.classList.add('active');
    this.sightlineIndexEl.setAttribute('aria-expanded', 'true');
    uisfx.play('popover-open');
    this.syncFinderControlsUi();
    this.recomputeSightlineFinder();
    void this.ensureFinderCatalogLoaded();
    if (this.sightlineFinderRafId !== null) {
      cancelAnimationFrame(this.sightlineFinderRafId);
      this.sightlineFinderRafId = null;
    }
    this.sightlineFinderRafId = requestAnimationFrame(() => {
      this.sightlineFinderRafId = null;
      if (!this.destroyed && this.sightlineFinderOpen) {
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
    if (!cat || this.destroyed || store.get().activeObject.id !== obj.id) return;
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

  private ensureSightlineFinderTools(): Promise<typeof import('./spectra/sightlineFinderTools')> {
    if (this.sightlineFinderToolsMod) return Promise.resolve(this.sightlineFinderToolsMod);
    if (!this.sightlineFinderToolsPromise) {
      this.sightlineFinderToolsPromise = import('./spectra/sightlineFinderTools')
        .then((mod) => {
          this.sightlineFinderToolsMod = mod;
          if (this.sightlineFinderOpen || this.isSightlineFilterActive()) {
            this.recomputeSightlineFinder();
          }
          return mod;
        })
        .catch((err) => {
          this.sightlineFinderToolsPromise = null;
          throw err;
        });
    }
    return this.sightlineFinderToolsPromise;
  }

  private buildFinderSummaryTag(): string {
    const ionLabel = SIGHTLINE_FINDER_ION_LABEL.get(this.finderIon) ?? this.finderIon;
    if (this.sightlineFinderToolsMod) {
      return this.sightlineFinderToolsMod.buildFinderSummaryTag(
        {
          ion: this.finderIon,
          minLogN: this.finderMinLogN,
          maxBKpc: this.finderMaxBKpc,
          phiMin: this.finderPhiMin,
          phiMax: this.finderPhiMax,
          requireMgII: this.finderRequireMgII,
          sort: this.finderSort,
        },
        ionLabel,
      );
    }
    return '↑↓ Enter to jump';
  }

  private recomputeSightlineFinder(): void {
    const mod = this.sightlineFinderToolsMod;
    if (!mod) {
      if (this.sightlineFinderOpen || this.isSightlineFilterActive()) {
        void this.ensureSightlineFinderTools().catch(() => {});
      }
      return;
    }

    const entries = this.finderCatalogEntries;
    const total = entries.length;
    const rows = mod.computeSightlineFinderRows(
      entries,
      {
        ion: this.finderIon,
        minLogN: this.finderMinLogN,
        maxBKpc: this.finderMaxBKpc,
        phiMin: this.finderPhiMin,
        phiMax: this.finderPhiMax,
        requireMgII: this.finderRequireMgII,
        sort: this.finderSort,
      },
      deriveEntryAzimuthDeg,
      deriveEntryInclinationDeg,
    );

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
    const mod = this.sightlineFinderToolsMod;
    if (!mod) {
      if (this.sightlineFinderOpen) {
        void this.ensureSightlineFinderTools().catch(() => {});
      }
      return;
    }
    mod.renderSightlineFinderRowsDom(this.sfListEl, {
      catalogCount: this.finderCatalogEntries.length,
      hasHostedBaseUrl: resolveHostedBaseUrl(store.get().activeObject) !== null,
      matches: this.finderMatches,
      activeSid: this.activeHosted?.sid ?? null,
      cursorIndex: this.finderCursorIndex,
      finderIon: this.finderIon,
    });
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
    const cols = gridColumns(count, w);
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
    lockGlobalCursor(null);
    setElementCursor(this.canvas, resolveSpectraCursor({}));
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

    void this.ensureCaliperExportTools().catch(() => {});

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

    void this.ensureVelocityStackRenderer().catch(() => {});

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
    const sigKey = `${pair.refSpec.ionId}|${pair.targetSpec.ionId}|${vArr.length}|${useNoise ? 1 : 0}|${st.spectraControls.velWindow}|${safeFixed(fluxA[midIdx], 4)}|${safeFixed(fluxB[midIdx], 4)}|${safeFixed(pair.refSpec.ewMilliA, 2)}|${safeFixed(pair.targetSpec.ewMilliA, 2)}`;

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
    this.xcorrAbort?.abort();
    const xcorrCtrl = new AbortController();
    this.xcorrAbort = xcorrCtrl;

    void computeVelocityXcorr({
      vel_kms: vArr,
      flux_a: fluxA,
      flux_b: fluxB,
      max_lag_kms: maxLag,
      signal: xcorrCtrl.signal,
    })
      .then((res) => {
        if (xcorrCtrl.signal.aborted || reqId !== this.xcorrReqId || this.destroyed) return;
        this.xcorrResult = res;
        this.applyXcorrReadout(res);
        if (!this.xcorrPopoverEl.hidden) {
          this.drawXcorrSparkline();
        }
      })
      .catch(() => {
        // Ignore aborted cross-correlation requests
      })
      .finally(() => {
        if (this.xcorrAbort === xcorrCtrl) {
          this.xcorrAbort = null;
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

  private ensureCaliperExportTools(): Promise<typeof import('./spectra/caliperExportTools')> {
    if (this.caliperExportMod) return Promise.resolve(this.caliperExportMod);
    if (!this.caliperExportPromise) {
      this.caliperExportPromise = import('./spectra/caliperExportTools')
        .then((mod) => {
          this.caliperExportMod = mod;
          return mod;
        })
        .catch((err) => {
          this.caliperExportPromise = null;
          throw err;
        });
    }
    return this.caliperExportPromise;
  }

  private ensureVelocityStackRenderer(): Promise<typeof import('./spectra/velocityStackRenderer')> {
    if (this.velocityStackMod) return Promise.resolve(this.velocityStackMod);
    if (!this.velocityStackPromise) {
      this.velocityStackPromise = import('./spectra/velocityStackRenderer')
        .then((mod) => {
          this.velocityStackMod = mod;
          if (this.destroyed) return mod;
          if (this.staticLayer) this.staticLayer.key = '';
          if (this.viewMode === 'spectra' && this.spectraLayoutMode === 'stack') {
            this.draw();
          }
          return mod;
        })
        .catch((err) => {
          this.velocityStackPromise = null;
          throw err;
        });
    }
    return this.velocityStackPromise;
  }

  private ensureDetectabilityRenderer(): Promise<typeof import('./spectra/detectabilityRenderer')> {
    if (this.detectabilityMod) return Promise.resolve(this.detectabilityMod);
    if (!this.detectabilityPromise) {
      this.detectabilityPromise = import('./spectra/detectabilityRenderer')
        .then((mod) => {
          this.detectabilityMod = mod;
          if (this.destroyed) return mod;
          if (this.staticLayer) this.staticLayer.key = '';
          if (this.viewMode === 'detectability') {
            this.syncDetectabilityIonRail();
            this.syncEmissionSbStrip();
            this.draw();
          }
          return mod;
        })
        .catch((err) => {
          this.detectabilityPromise = null;
          throw err;
        });
    }
    return this.detectabilityPromise;
  }

  private drawXcorrSparkline(): void {
    const res = this.xcorrResult;
    if (!res || res.lags_kms.length < 2 || !this.xcorrCanvasEl) return;
    const pal = readThemePalette(store.get().theme === 'light');
    if (this.caliperExportMod) {
      this.caliperExportMod.drawXcorrSparklineCanvas(this.xcorrCanvasEl, res, pal);
      return;
    }
    void this.ensureCaliperExportTools()
      .then((mod) => {
        if (!this.destroyed && this.xcorrResult && this.xcorrCanvasEl) {
          mod.drawXcorrSparklineCanvas(
            this.xcorrCanvasEl,
            this.xcorrResult,
            readThemePalette(store.get().theme === 'light'),
          );
        }
      })
      .catch(() => {});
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
      const lw = ctx.measureText((s.line && lineTags(s.line).pop()) || '').width * (10.5 / 12);
      if (lw > maxLabelW) maxLabelW = lw;
    }
    for (const s of ordered) {
      const lw = ctx.measureText(spaceIonLabel(s.label)).width;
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
      if (!wasHidden) this.scheduleResize();
      return;
    }
    const visible = this.getVisibleSpectra();
    const spec = visible.find((s) => s.ionId === this.selectedIonId);
    if (!spec) {
      this.inspectorEl.hidden = true;
      if (!wasHidden) this.scheduleResize();
      return;
    }

    if (!spectraInspectorCssReady) {
      this.inspectorEl.hidden = true;
      void ensureSpectraInspectorStyles().then((ok) => {
        if (ok && !this.destroyed) this.syncInspector();
      });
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
    const ewStr = Number.isFinite(spec.ewMilliA)
      ? spec.ewMilliA >= 10 ? spec.ewMilliA.toFixed(1) : spec.ewMilliA.toFixed(2)
      : '—';
    const vCenStr = Number.isFinite(m.vCen) ? `${m.vCen >= 0 ? '+' : ''}${m.vCen.toFixed(1)}` : '—';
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
          return `<span class="spectra-comp-chip" role="button" tabindex="0" data-cell-v="${c.v}" data-cell-b="${c.b}" data-tip-title="Show contributing cells" style="padding:1px 6px;border-radius:4px;background:var(--bg-surface-2);border:1px solid var(--border-hairline);white-space:nowrap;">v=${vStr}, log N ${nStr}, b=${c.b.toFixed(1)}${tag}</span>`;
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

    let fitHtml = '';
    if (st.spectraControls.showFitComponents) {
      const fit = this.fitShown.get(spec.ionId);
      const isExternalSalsaNoiseless =
        this.externalSalsaMode === 'spectra_only' && this.externalSalsaPayload !== null;
      const fitKey = fitCacheKey(this.fitInputFor(spec, st));
      // SALSA spectra are noiseless flux_lsf with no stated R or noise: nothing honest to fit against.
      const failed = isExternalSalsaNoiseless
        ? 'SALSA spectra carry no noise or resolving power to fit against'
        : this.fitFailed.get(fitKey);
      const retryFitBtn =
        failed && !isExternalSalsaNoiseless
          ? '<button type="button" class="icon-btn-flat" data-action="retry-fit" style="height:24px;padding:0 8px;font-size:10px;">Retry fit</button>'
          : '';
      const body = fit
        ? fit.nComp === 0
          ? '<span>no significant absorption (one component lowers the BIC by less than 6)</span>'
          : fit.components
              .map((c) => `<span class="spectra-fit-chip spectra-comp-chip" role="button" tabindex="0" data-cell-v="${c.v}" data-cell-b="${c.b}" data-tip-title="Show contributing cells" style="padding:1px 6px;border-radius:4px;background:var(--bg-surface-2);border:1px solid var(--border-hairline);white-space:nowrap;">${escapeHtml(formatFitComponent(c))}</span>`)
              .join('')
        : failed
          ? `<span style="color:var(--text-secondary);">fit unavailable: ${escapeHtml(failed)}</span>${retryFitBtn}`
          : '<span style="color:var(--text-muted);">fitting…</span>';
      const head = fit
        ? `Fit: ${fit.nComp} ${fit.nComp === 1 ? 'comp' : 'comps'}, χ²<sub>ν</sub> ${fit.chi2nu.toFixed(2)}`
        : 'Fit:';
      fitHtml = `
        <div class="mono" data-slot="fit-readout" style="display:flex;align-items:center;flex-wrap:wrap;gap:4px 6px;width:100%;min-height:28px;box-sizing:border-box;font-size:9.5px;color:var(--text-secondary);padding-top:3px;border-top:1px solid var(--border-hairline);">
          <span style="color:var(--text-primary);font-weight:600;">${head}</span>
          ${body}
          ${this.fitShown.size > 0 ? '<button type="button" class="icon-btn-flat" data-action="fit-csv" data-tip-title="Export fits" data-tip="CSV of every fitted component on this sightline (v, log N, b with 1σ errors and flags)." style="height:24px;padding:0 8px;font-size:10px;">CSV</button>' : ''}
        </div>
        ${fitColumnRow(fit)}
      `;
    }

    this.inspectorEl.hidden = false;
    this.inspectorEl.innerHTML = `
      <div class="inspector-main">
        <span class="inspector-head">
          <span class="inspector-dot" style="background:${bandCol};"></span>
          <span class="inspector-label">${escapeHtml(spaceIonLabel(spec.label))}</span>
          <span class="mono inspector-band">${escapeHtml(spec.band)}</span>
        </span>
        <span class="inspector-sep" aria-hidden="true"></span>
        <span class="mono inspector-metrics">
          <span>${formatMathHtml('λ')} <strong>${waveStr} Å</strong></span>
          ${obsWaveHtml}
          <span data-slot="column">${spec.gasLogN ? 'True gas ' : ''}${formatMathHtml('log10 N')} <strong>${escapeHtml(columnValue(spec, 2))}</strong> ${formatMathHtml('cm^-2')}</span>
          <span>EW <strong>${ewStr}</strong> mÅ</span>
          <span>${formatMathHtml('b_eff')} <strong>${safeFixed(m.bEff, 1)}</strong> ${formatMathHtml('km s^-1')}</span>
          <span>${formatMathHtml('v_cen')} <strong>${vCenStr}</strong> ${formatMathHtml('km s^-1')}</span>
          <span style="color:${sigColor};font-weight:600;">${safeFixed(m.nSigma, 1)}σ</span>
        </span>
        ${spec.line ? `<span class="inspector-line-source" data-slot="line-source">${escapeHtml(lineProvenanceText(spec.line, spec.bTurbKms))}</span>` : ''}
        ${compsHtml}
        ${fitHtml}
      </div>
      <div style="display:inline-flex;align-items:center;gap:5px;flex-shrink:0;">
        <button
          type="button"
          class="primary-btn"
          data-action="expand-ion"
          data-tip-title="Expand &amp; Voigt Fit"
          data-tip="Open high-res single-ion velocity zoom, Voigt decomposition &amp; O−C residuals (or double-click subplot)."
          style="height:24px;padding:0 9px;font-size:10.5px;gap:4px;"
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

    this.inspectorEl.querySelector('[data-action="fit-csv"]')?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.exportFitsCsv();
    });

    this.inspectorEl.querySelector('[data-action="retry-fit"]')?.addEventListener('click', (e) => {
      e.stopPropagation();
      const currentSt = store.get();
      const key = fitCacheKey(this.fitInputFor(spec, currentSt));
      this.fitFailed.delete(key);
      uisfx.play('select');
      this.draw();
      this.syncInspector();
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
      this.scheduleResize();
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
      const uvLsf = v === 'cos_g130m_lp4' || v === 'cos_g160m_lp4' ? v : undefined;
      store.updateSpectraControls({ uvLsf });
      // A COS kernel implies the HST/COS observatory (its window and R); the preset keeps the chosen kernel.
      if (uvLsf && getObservatoryState().presetId !== 'hst-cos') setObservatoryPreset('hst-cos');
    });
    this.estimatorSelect.addEventListener('change', () => {
      store.updateSpectraControls({ estimator: this.estimatorSelect.value === 'nearest_cell' ? 'nearest_cell' : undefined });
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
    this.bTurbInput.addEventListener('input', () => {
      store.updateSpectraControls({ bTurbKms: Number(this.bTurbInput.value) });
    });
    this.velInput.addEventListener('input', () => {
      this.viewVelRange = null;
      store.updateSpectraControls({ velWindow: Number(this.velInput.value) });
      this.syncHistoryButtons();
    });
    this.velInput.addEventListener('change', () => {
      this.viewVelRange = null;
      this.recordHistorySnapshot();
    });

    this.historyUndoBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.undoView();
    });
    this.historyRedoBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.redoView();
    });
    this.historyResetBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.resetZoomView();
    });
    for (const [input, key] of [[this.rUvInput, 'rUV'], [this.rEuvInput, 'rEUV'], [this.rXrayInput, 'rXray']] as const) {
      input.addEventListener('keydown', (e) => {
        const dir = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }[e.key] as 1 | -1 | undefined;
        if (!dir) return;
        e.preventDefault();
        store.updateSpectraControls({ [key]: stepR(store.get().spectraControls[key], dir) });
        this.syncHistoryButtons();
      });
    }
    this.impactInput.addEventListener('input', () => {
      const bounds = getPhysicalRayBounds(store.get().activeObject);
      const physB = Number(this.impactInput.value);
      const frac = Math.max(0, Math.min(0.92, physB / bounds.halfBox));
      this.slideRay('impactB', frac, this.impactInput.value);
    });
    this.azInput.addEventListener('input', () => {
      this.slideRay('azimuthDeg', Number(this.azInput.value), this.azInput.value);
    });
    this.incInput.addEventListener('input', () => {
      this.slideRay('inclinationDeg', Number(this.incInput.value), this.incInput.value);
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
    let pendingSfHoverIdx: number | null = null;
    this.sfListEl.addEventListener('mousemove', (e) => {
      const target = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>('.sf-row');
      if (!target) return;
      const idx = Number(target.dataset.sfRowIdx);
      if (!Number.isInteger(idx) || idx < 0 || idx === this.finderCursorIndex) return;
      pendingSfHoverIdx = idx;
      if (this.sfMouseMoveRafId !== null) return;
      const applyCursor = (): void => {
        this.sfMouseMoveRafId = null;
        if (this.destroyed || pendingSfHoverIdx === null) return;
        const nextIdx = pendingSfHoverIdx;
        pendingSfHoverIdx = null;
        if (nextIdx === this.finderCursorIndex) return;
        const prevBtn = this.sfListEl.querySelector<HTMLButtonElement>(
          `.sf-row[data-sf-row-idx="${this.finderCursorIndex}"]`,
        );
        const nextBtn = this.sfListEl.querySelector<HTMLButtonElement>(
          `.sf-row[data-sf-row-idx="${nextIdx}"]`,
        );
        this.finderCursorIndex = nextIdx;
        prevBtn?.classList.remove('is-cursor');
        nextBtn?.classList.add('is-cursor');
      };
      if (typeof requestAnimationFrame === 'function') {
        this.sfMouseMoveRafId = requestAnimationFrame(applyCursor);
      } else {
        applyCursor();
      }
    });
    this.snapHostedBtn.addEventListener('click', () => {
      uisfx.play('select');
      const base = this.rayBase;
      if (base?.objectId === store.get().activeObject.id) store.selectSightline(base.sid, base.ray);
      else store.setCustomRayMode(false);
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

    const preloadCaliperExportTools = () => {
      void this.ensureCaliperExportTools().catch(() => {});
    };
    this.caliperLatexBtn.addEventListener('pointerenter', preloadCaliperExportTools, { passive: true });
    this.caliperLatexBtn.addEventListener('focus', preloadCaliperExportTools, { passive: true });
    this.caliperLatexBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      void this.copyCaliperLatexTable();
    });

    this.viewTablistEl = this.el.querySelector<HTMLElement>('[data-slot="spectra-view-tablist"]');
    const syncViewSwipePill = () => {
      if (this.destroyed) return;
      const activeViewBtn = this.viewTablistEl?.querySelector<HTMLButtonElement>(`[data-view="${this.viewMode}"]`);
      syncSwipePillIndicator(this.viewTablistEl, activeViewBtn);
    };
    bindRovingTablist(this.viewTablistEl, '[data-view]');
    if (typeof requestAnimationFrame === 'function') {
      if (this.viewSwipePillRafId !== null) {
        cancelAnimationFrame(this.viewSwipePillRafId);
        this.viewSwipePillRafId = null;
      }
      this.viewSwipePillRafId = requestAnimationFrame(() => {
        this.viewSwipePillRafId = null;
        syncViewSwipePill();
      });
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
        this.linePickerAnchorEl.hidden = !isSpectra;
        if (!isSpectra) this.linePicker.close();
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
        lockGlobalCursor(null);
        setElementCursor(this.canvas, resolveSpectraCursor({}));
        this.cancelPendingStackClick();
        this.syncCaliperBadge();
        this.syncSubsetContribBadge();
        this.syncComparisonUi();
        this.syncInspector();
        if (isDetectability) {
          this.ensureObsDetectabilityCss();
          this.syncObservatoryUi(getObservatoryState());
          this.syncDetectabilityIonRail();
        }
        if (isAnalysis) {
          if (this.analysisView) {
            this.syncAnalysisView(store.get());
            this.scheduleAnalysisResize(this.analysisView);
          } else {
            void this.ensureAnalysisViewLoaded().then((av) => {
              if (!av || this.destroyed) return;
              if (this.viewMode === 'analysis') {
                av.setVisible(true);
                this.syncAnalysisView(store.get());
                this.scheduleAnalysisResize(av);
              }
            });
          }
        } else {
          this.scheduleResize();
        }
      });
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-band]').forEach((btn) => {
      btn.addEventListener('click', () => {
        uisfx.play('select');
        store.updateSpectraControls({ bandFilter: btn.dataset.band as 'ALL' | SpectralBand });
        this.recordHistorySnapshot();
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
    this.el.querySelector('[data-toggle="fit"]')?.addEventListener('click', () => {
      const next = !store.get().spectraControls.showFitComponents;
      uisfx.play(next ? 'toggle-on' : 'toggle-off');
      this.fitAbort?.abort();
      this.fitAbort = null;
      window.clearTimeout(this.fitTimer);
      this.fitTimer = 0;
      this.fitQueue.clear();
      this.fitPending.clear();
      this.fitFailed.clear();
      store.updateSpectraControls({ showFitComponents: next });
      this.syncInspector();
    });
    this.castNowBtn.addEventListener('click', () => {
      uisfx.play('ray');
      void this.castRay();
    });
    this.copyLatexBtn.addEventListener('pointerenter', preloadCaliperExportTools, { passive: true });
    this.copyLatexBtn.addEventListener('focus', preloadCaliperExportTools, { passive: true });
    this.copyLatexBtn.addEventListener('click', () => {
      void this.copyLatexTable();
    });

    // Interactive Shift+Drag velocity brushing (Grid & Stack), drag pan (zoomed Grid), and drag velocity caliper (Stack)
    this.canvas.addEventListener('pointerdown', (e) => {
      this.el.focus({ preventScroll: true });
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
            vMin: -sl.vWin,
            vMax: sl.vWin,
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
        const [vMin, vMax] = this.getVelocityViewRange(vWin);
        const localFrac = Math.max(0, Math.min(1, (x - plotX) / plotW));
        const startVel = vMin + localFrac * (vMax - vMin);
        this.velocityBrushDrag = {
          pointerId: e.pointerId,
          mode: 'grid',
          plotX,
          plotW,
          startX: x,
          startVel,
          curVel: startVel,
          vWin,
          vMin,
          vMax,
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

      if (this.spectraLayoutMode !== 'stack') {
        const vWin = store.get().spectraControls.velWindow;
        if (this.isVelocityZoomed(vWin)) {
          const visible = this.getVisibleSpectra();
          const hit = this.hitTestSpectraCell(x, y, rect.width, rect.height, visible);
          if (hit) {
            const { row, layout } = hit;
            const cellTop = layout.pad.top + row * layout.cellH;
            if (y - cellTop > 24) {
              this.flushPendingWheelHistory();
              const [startMin, startMax] = this.getVelocityViewRange(vWin);
              const plotW = Math.max(1, layout.cellW - 22);
              this.panDrag = {
                pointerId: e.pointerId,
                startX: e.clientX,
                plotW,
                startMin,
                startMax,
                dragging: false,
              };
              try {
                this.canvas.setPointerCapture(e.pointerId);
              } catch {
                // ignore synthetic environments
              }
            }
          }
        }
        return;
      }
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
      lockGlobalCursor(null);
      if (cancelled) {
        this.draw();
        return true;
      }
      if (drag.dragging) {
        this.suppressNextCanvasClick = true;
        const rect = this.canvas.getBoundingClientRect();
        const x = e.clientX - rect.left;
        const localFrac = Math.max(0, Math.min(1, (x - drag.plotX) / Math.max(1, drag.plotW)));
        const endVel = drag.vMin + localFrac * (drag.vMax - drag.vMin);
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

    const finishPanDrag = (e: PointerEvent, cancelled: boolean): boolean => {
      const drag = this.panDrag;
      if (!drag) return false;
      if (drag.pointerId !== 0 && e.pointerId !== 0 && drag.pointerId !== e.pointerId) return false;
      try {
        if (this.canvas.hasPointerCapture(e.pointerId)) {
          this.canvas.releasePointerCapture(e.pointerId);
        }
      } catch {
        // ignore
      }
      this.panDrag = null;
      lockGlobalCursor(null);
      if (cancelled) {
        this.viewVelRange = [drag.startMin, drag.startMax];
        this.syncHistoryButtons();
        this.draw();
        return true;
      }
      if (drag.dragging) {
        this.suppressNextCanvasClick = true;
        const vWin = store.get().spectraControls.velWindow;
        setElementCursor(
          this.canvas,
          resolveSpectraCursor({ canPan: this.isVelocityZoomed(vWin), inPlot: true }),
        );
        this.recordHistorySnapshot();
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
      if (finishPanDrag(e, cancelled)) return;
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
      lockGlobalCursor(null);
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
            if (this.destroyed) return;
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
      this.recordHistorySnapshot();
      this.syncInspector();
      this.syncDetectabilityIonSelection();
      this.syncSelectedHighlight();
      this.draw();
    });

    // Wheel zoom-to-cursor on Grid spectra panels
    this.canvas.addEventListener(
      'wheel',
      (e) => {
        if (this.viewMode !== 'spectra' || this.spectraLayoutMode !== 'grid') return;
        const visible = this.getVisibleSpectra();
        if (visible.length === 0) return;
        const rect = this.canvas.getBoundingClientRect();
        const x = e.clientX - rect.left;
        const y = e.clientY - rect.top;
        const hit = this.hitTestSpectraCell(x, y, rect.width, rect.height, visible);
        if (!hit) return;
        const { col, row, layout } = hit;
        const cellTop = layout.pad.top + row * layout.cellH;
        if (y - cellTop <= 24) return;
        // Above 16 panels the grid scrolls: the wheel scrolls it, Ctrl or ⌘ plus wheel (or a pinch) zooms.
        if (this.canvasWrap.classList.contains('is-grid-scroll') && !e.ctrlKey && !e.metaKey) return;
        e.preventDefault();
        const plotX = layout.pad.left + col * layout.cellW + 11;
        const plotW = Math.max(1, layout.cellW - 22);
        const localFrac = Math.max(0, Math.min(1, (x - plotX) / plotW));
        const vWin = store.get().spectraControls.velWindow;
        const [curMin, curMax] = this.getVelocityViewRange(vWin);
        const anchorVel = curMin + localFrac * (curMax - curMin);
        const zoomFactor = e.deltaY > 0 ? 1.18 : 1 / 1.18;
        const [nextMin, nextMax] = zoomVelocityWindow(curMin, curMax, vWin, anchorVel, zoomFactor);
        this.viewVelRange = isSpectraViewZoomed({
          velMinKms: nextMin,
          velMaxKms: nextMax,
          velWindowKms: vWin,
        })
          ? [nextMin, nextMax]
          : null;
        this.hoverVel = Math.max(nextMin, Math.min(nextMax, anchorVel));
        setElementCursor(
          this.canvas,
          resolveSpectraCursor({ canPan: this.isVelocityZoomed(vWin), inPlot: true }),
        );
        this.syncHistoryButtons();
        this.scheduleWheelHistoryCommit();
        this.draw();
      },
      { passive: false },
    );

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

      // Active pan drag on zoomed Grid spectrum plots
      if (
        this.panDrag &&
        (this.panDrag.pointerId === e.pointerId ||
          this.panDrag.pointerId === 0 ||
          e.pointerId === 0)
      ) {
        const dx = e.clientX - this.panDrag.startX;
        if (!this.panDrag.dragging && Math.abs(dx) >= 3) {
          this.panDrag.dragging = true;
        }
        if (this.panDrag.dragging) {
          const vWin = store.get().spectraControls.velWindow;
          const span = this.panDrag.startMax - this.panDrag.startMin;
          const deltaVel = -(dx / Math.max(1, this.panDrag.plotW)) * span;
          const [nextMin, nextMax] = panVelocityWindow(
            this.panDrag.startMin,
            this.panDrag.startMax,
            vWin,
            deltaVel,
          );
          this.viewVelRange = [nextMin, nextMax];
          setElementCursor(this.canvas, resolveSpectraCursor({ panning: true }));
          lockGlobalCursor('grabbing');
          this.syncHistoryButtons();
          this.draw();
        }
        return;
      }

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
          const localFrac = Math.max(
            0,
            Math.min(1, (x - this.velocityBrushDrag.plotX) / Math.max(1, this.velocityBrushDrag.plotW)),
          );
          const curVel =
            this.velocityBrushDrag.vMin +
            localFrac * (this.velocityBrushDrag.vMax - this.velocityBrushDrag.vMin);
          this.velocityBrushDrag.curVel = curVel;
          this.hoverVel = curVel;
          const vLo = Math.min(this.velocityBrushDrag.startVel, curVel);
          const vHi = Math.max(this.velocityBrushDrag.startVel, curVel);
          setElementCursor(this.canvas, resolveSpectraCursor({ handleActive: true }));
          lockGlobalCursor('col-resize');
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
          setElementCursor(this.canvas, resolveSpectraCursor({ hoveringMarker: Boolean(hit) }));
          if (hit) {
            const m = computeIonMetrics(hit.spec, store.get());
            this.hoverReadout.textContent = `${spaceIonLabel(hit.spec.label)}  ${m.nSigma.toFixed(1)}σ  EW=${hit.spec.ewMilliA.toFixed(1)} mÅ  b=${m.bEff.toFixed(0)} km/s  (click to inspect)`;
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
        setElementCursor(this.canvas, resolveSpectraCursor({ inPlot }));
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
            setElementCursor(this.canvas, resolveSpectraCursor({ handleActive: true }));
            lockGlobalCursor('col-resize');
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
            let nearCaliperEdge = false;
            if (this.caliperRange && sl.plotW > 0 && vWin > 0) {
              const xLo = sl.plotX + ((this.caliperRange[0] + vWin) / (2 * vWin)) * sl.plotW;
              const xHi = sl.plotX + ((this.caliperRange[1] + vWin) / (2 * vWin)) * sl.plotW;
              nearCaliperEdge = Math.abs(x - xLo) <= 7 || Math.abs(x - xHi) <= 7;
            }
            setElementCursor(
              this.canvas,
              resolveSpectraCursor({ handleActive: nearCaliperEdge, inPlot: true }),
            );
            this.hoverVel = hit.vel;
            const pix = Math.max(
              0,
              Math.min(
                spec.velocity.length - 1,
                Math.round(((this.hoverVel + vWin) / (2 * vWin)) * (spec.velocity.length - 1)),
              ),
            );
            const flux = spec.voigtFit[pix] ?? spec.intrinsic[pix] ?? 1;
            let extraTxt = `logN ${columnValue(spec, 2)}`;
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
            this.hoverReadout.textContent = `${spaceIonLabel(spec.label)}  ${vf.vTag} = ${vDispTxt} km/s  F=${flux.toFixed(3)}  ${extraTxt}`;
            this.hoverReadout.classList.add('visible');
            this.scheduleHoverHighlight(spec, this.hoverVel);
          } else {
            setElementCursor(this.canvas, resolveSpectraCursor({ hoveringMarker: true }));
            this.hoverVel = null;
            const m = computeIonMetrics(spec, store.get());
            this.hoverReadout.textContent = `${spaceIonLabel(spec.label)}  logN ${columnValue(spec, 2)}  EW ${spec.ewMilliA.toFixed(1)} mÅ  Click to zoom`;
            this.hoverReadout.classList.add('visible');
            this.dispatchVelocityHighlight(spec, { vKms: m.vCen, pinned: false });
          }
          this.draw(true);
        } else {
          const hadHover = this.hoverVel !== null || this.hoverIonIdx !== null;
          this.hoverVel = null;
          this.hoverIonIdx = null;
          setElementCursor(this.canvas, resolveSpectraCursor({}));
          this.hoverReadout.classList.remove('visible');
          this.syncSelectedHighlight();
          if (hadHover) this.draw(true);
        }
        return;
      }

      const hit = this.hitTestSpectraCell(x, y, rect.width, rect.height, visible);
      if (hit) {
        const { idx, col, row, layout } = hit;
        const cellTop = layout.pad.top + row * layout.cellH;
        const inHeader = y - cellTop <= 24;
        const vWin = store.get().spectraControls.velWindow;
        const [vMin, vMax] = this.getVelocityViewRange(vWin);
        const canPan = this.isVelocityZoomed(vWin);
        setElementCursor(
          this.canvas,
          resolveSpectraCursor({ hoveringMarker: inHeader, canPan, inPlot: !inHeader }),
        );
        const localX = Math.max(
          0,
          Math.min(1, (x - layout.pad.left - col * layout.cellW - 11) / Math.max(1, layout.cellW - 22)),
        );
        this.hoverVel = Math.max(vMin, Math.min(vMax, vMin + localX * (vMax - vMin)));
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
        this.hoverReadout.textContent = `${spaceIonLabel(spec.label)}  ${vf.vTag}=${vDisp >= 0 ? '+' : ''}${vDisp.toFixed(0)} km/s  F=${flux.toFixed(3)}  logN=${spec.logNTotal.toFixed(2)}${deltaTxt}  EW=${spec.ewMilliA.toFixed(0)} mÅ`;
        this.hoverReadout.classList.add('visible');
        this.scheduleHoverHighlight(spec, this.hoverVel);
        this.draw(true);
      } else {
        setElementCursor(this.canvas, resolveSpectraCursor({}));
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
      lockGlobalCursor(null);
      setElementCursor(this.canvas, resolveSpectraCursor({}));
      this.hoverReadout.classList.remove('visible');
      this.syncSelectedHighlight();
      this.draw(true);
    });
  }

  /**
   * One active sightline for every tab: when a cast resolved a hosted ray on its own (opening default or
   * nearest match), make it the store selection so 2D Maps and 3D View draw the ray shown here.
   */
  private adoptHostedAsSelection(hosted: HostedSightlineMeta, castObjectId: string): void {
    const st = store.get();
    // Nearest-match mode follows later geometry-only ray updates; pinning a sid would end it.
    if (st.activeObject.id !== castObjectId || store.isCustomRayActive() || store.shouldMatchNearestSightline()) return;
    const wanted = store.getSelectedSightlineId();
    // Any other sightline of this library is a newer pick whose own cast is on its way.
    if (wanted && hosted.entryIds.includes(wanted)) return;
    if (wanted) queueOpenNote('That sightline is not in this library. Showing its default sightline');
    store.selectSightline(
      hosted.sid,
      hostedSelectionRay(st.activeObject, hosted.bKpc, hosted.azimuthDeg, hosted.inclinationDeg),
    );
  }

  private formatHostedImpact(bKpc: number, state: StudioState, compact = false): string {
    return formatHostedImpactKpc(bKpc, state.activeObject, compact);
  }

  private localSurveyBRange(): { b_min_kpc?: number; b_max_kpc?: number } {
    const read = (slot: string) =>
      this.localSurveyMenuEl?.querySelector<HTMLInputElement>(`[data-slot="${slot}"]`)?.value;
    return surveyBRange(read('local-survey-bmin'), read('local-survey-bmax'));
  }

  private setLocalSurveyMenuOpen(open: boolean): void {
    this.localSurveyMenuOpen = open;
    if (this.localSurveyMenuEl) {
      this.localSurveyMenuEl.hidden = !open;
      if (open && this.localSurveyWrapEl) {
        // Fixed, because .spectra-row-primary scrolls (overflow-x: auto) and clipped the absolute menu.
        const r = this.localSurveyWrapEl.getBoundingClientRect();
        this.localSurveyMenuEl.style.top = `${Math.round(r.bottom + 5)}px`;
        this.localSurveyMenuEl.style.right = `${Math.round(window.innerWidth - r.right)}px`;
      }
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
      if (isLocal && !this.localSurveyCssLoaded) {
        this.localSurveyCssLoaded = true;
        void import('../styles/local-survey-control.css').catch(() => {
          this.localSurveyCssLoaded = false;
        });
      }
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
        this.localSurveyBtn.dataset.tip = `Casting ${this.localSurveySelectedCount} sightlines in parallel…`;
      } else if (hasSurvey && this.localSurveyElapsedMs !== null) {
        const sec = (this.localSurveyElapsedMs / 1000).toFixed(2);
        this.localSurveyBtn.dataset.tip = `Re-cast array (last: ${this.localSurveyEntries.length} rays in ${sec}s, ${this.localSurveyModel})`;
      } else {
        this.localSurveyBtn.dataset.tip = `Cast ${this.localSurveySelectedCount} sightlines in parallel (/api/simulation/cast-survey)`;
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
        this.localSurveyLabelEl.textContent = `Array ${this.localSurveySelectedCount}`;
      }
    }
    if (this.localSurveyMenuEl) {
      this.localSurveyMenuEl.querySelectorAll<HTMLButtonElement>('[data-survey-rays]').forEach((btn) => {
        const n = Number(btn.dataset.surveyRays);
        btn.classList.toggle('active', n === this.localSurveySelectedCount);
      });
    }
  }

  /** `cells`: what the last cast was actually on (from the response); unset before the cast returns. */
  private buildLocalSurveyHostedMeta(
    entry: HostedSightlineEntry,
    idx: number,
    cells?: CustomRayCells | null,
  ): HostedSightlineMeta {
    const entries = this.localSurveyEntries;
    const st = store.get();
    const isLocal =
      st.engineMode === 'rust-local' ||
      Boolean(st.activeObject.hdf5Path) ||
      st.activeObject.id.startsWith('native-');
    const elapsedTxt =
      this.localSurveyElapsedMs !== null
        ? `${(this.localSurveyElapsedMs / 1000).toFixed(2)}s`
        : 'live';
    const customCount = entries.filter((e) => e.source === CUSTOM_RAY_SOURCE).length;
    const hostedCustom =
      !isLocal && entry.source === CUSTOM_RAY_SOURCE ? hostedCustomRayMeta(cells, customCount) : null;
    const provenanceLabel = hostedCustom
      ? hostedCustom.provenanceLabel
      : entry.source === CUSTOM_RAY_SOURCE
        ? customRayProvenanceLabel(customCount)
        : `Local SALSA Survey (${entries.length} rays, ${elapsedTxt})`;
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
      provenanceLabel,
      cacheStatus: hostedCustom ? hostedCustom.cacheStatus : 'LOCAL-SURVEY',
      componentsByIonId: {},
    };
  }

  /**
   * Cast a two-point ray picked in 3D on the active local snapshot's cells. It joins the local sightline list
   * (so Spectra, 3D and 2D all show it) and resolves once the cast for it finishes; success needs a server
   * cast whose provenance names real cells.
   */
  castCustomRay(
    ray: CustomRayRequest,
    onEntries?: (entries: HostedSightlineEntry[], activeId: string) => void,
  ): Promise<CustomRayResult> {
    if (this.destroyed) return Promise.resolve({ ok: false, message: 'Spectra pane destroyed' });
    const obj = store.get().activeObject;
    const support = customRaySupport(obj);
    if (!support.ok) return Promise.resolve({ ok: false, message: support.text });
    const entry = customRayEntry(ray);
    rememberCustomRay(obj.id, entry);
    const prior = this.localSurveyObjectId === obj.id ? this.localSurveyEntries.filter((e) => e.id !== ray.id) : [];
    const entries = [...prior, entry];
    this.localSurveyAbort?.abort();
    this.localSurveyBusy = false;
    this.localSurveyObjectId = obj.id;
    this.localSurveyEntries = entries;
    this.finderCatalogObjectId = obj.id;
    this.finderCatalogEntries = entries;
    this.activeHosted = this.buildLocalSurveyHostedMeta(entry, entries.length - 1);
    this.pendingCustomRay?.resolve({ ok: false, message: 'superseded by a newer ray' });
    const done = new Promise<CustomRayResult>((resolve) => {
      const timer = setTimeout(() => finish({ ok: false, message: 'the cast timed out after 300 s' }), 300_000);
      const finish = (r: CustomRayResult) => {
        clearTimeout(timer);
        if (this.pendingCustomRay?.id === ray.id) this.pendingCustomRay = null;
        resolve(r);
      };
      this.pendingCustomRay = { id: ray.id, objectId: obj.id, resolve: finish };
    });
    try {
      onEntries?.(entries, ray.id);
      this.syncLocalSurveyUi(store.get());
      this.selectHostedSightline({ sid: ray.id }, { dispatchEvent: true });
      this.scheduleCast();
    } catch (err) {
      console.error('custom ray selection failed', err);
      this.pendingCustomRay?.resolve({ ok: false, message: err instanceof Error ? err.message : String(err) });
    }
    return done;
  }

  private pendingCustomRay: {
    id: string;
    objectId: string;
    resolve: (r: CustomRayResult) => void;
  } | null = null;

  /** Settle a waiting custom ray once a cast for its sid (and object) has finished. */
  private settleCustomRay(
    objectId: string,
    sid: string | null,
    res: Parameters<typeof customRayOutcome>[0],
  ): void {
    const p = this.pendingCustomRay;
    if (!p) return;
    if (p.objectId !== objectId) {
      p.resolve({ ok: false, message: 'the active object changed before the ray was cast' });
      return;
    }
    if (sid === p.id) p.resolve(customRayOutcome(res));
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
        ...this.localSurveyBRange(),
        model,
        estimator: store.get().spectraControls.estimator,
        signal: ctrl.signal,
      });
      if (this.destroyed || ctrl.signal.aborted || store.get().activeObject.id !== obj.id) {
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
        this.flushPendingHostedSelection(obj.id);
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
      if (this.destroyed || ctrl.signal.aborted) return null;
      this.localSurveyBusy = false;
      this.syncLocalSurveyUi(store.get());
      const msg = err instanceof Error ? err.message : 'Local survey ray-cast failed';
      window.dispatchEvent(
        new CustomEvent('cgs:local-survey-error', {
          detail: { message: msg },
        }),
      );
      return null;
    } finally {
      if (this.localSurveyAbort === ctrl) {
        this.localSurveyAbort = null;
      }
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
      localSurveyOwnsImpact(this.localSurveyEntries) &&
      this.activeHosted !== null;
    const isHostedActive =
      !isExternalSalsaOnly && !isLocal && this.lastSource === 'hf-cloud' && this.activeHosted !== null;
    const isHostedCellsActive =
      !isExternalSalsaOnly &&
      !isLocal &&
      this.lastSource === 'rust-local' &&
      !this.lastServerSynthetic &&
      this.lastServerSource === 'hosted_option_b';
    const salsaProv =
      isExternalSalsaOnly && this.externalSalsaPayload && this.tngClientMod
        ? this.tngClientMod.buildSalsaSpectraOnlyProvenance(this.externalSalsaPayload)
        : null;
    const useActiveHostedB = (hasLocalSurvey || isHostedCellsActive) && this.activeHosted !== null;
    const display = resolveSpectraProvenanceDisplay({
      salsaProv,
      hasSpectra: this.spectra.length > 0,
      retryBarVisible: this.retryBarEl?.hidden === false,
      lastSource: this.lastSource,
      lastProvenance: this.lastProvenance,
      provenanceCapsule: this.lastProvenanceCapsule,
      serverSource: this.lastServerSource,
      serverSynthetic: this.lastServerSynthetic,
      loadSampling: state.activeObject.loadSampling,
      hostedFallbackReason: this.lastHostedFallbackReason,
      isLocal,
      isCustomRay: store.isCustomRayActive(),
      hasLocalSurvey,
      isHostedActive,
      activeHosted: this.activeHosted,
      localSurveyCount: this.localSurveyEntries.length,
      spectraCount: this.spectra.length,
      physB: useActiveHostedB && this.activeHosted ? this.activeHosted.bKpc : physB,
      unit: useActiveHostedB ? 'kpc' : bounds.unit,
    });
    const badgeText = display.badgeText;

    if (this.provenanceBadgeEl) {
      this.provenanceBadgeEl.textContent = badgeText;
      if (display.badgeTip) {
        this.provenanceBadgeEl.setAttribute('data-tip-title', display.badgeTipTitle);
        this.provenanceBadgeEl.setAttribute('data-tip', display.badgeTip);
      } else {
        this.provenanceBadgeEl.removeAttribute('data-tip-title');
        this.provenanceBadgeEl.removeAttribute('data-tip');
      }
      this.provenanceBadgeEl.style.color = display.badgeColor;
    }

    if (this.provenanceDetailEl) {
      this.rayIdBtn.hidden = !display.rayId;
      this.rayIdBtn.dataset.rayId = display.rayId;
      this.rayIdBtn.setAttribute('data-tip', display.rayId);
      this.rayIdBtn.setAttribute('aria-label', display.rayId ? `Copy ray ID ${display.rayId}` : 'Copy ray ID');
      if (display.detailText !== null) {
        this.provenanceDetailEl.textContent = display.detailText;
        this.provenanceDetailEl.removeAttribute('data-tip-title');
        this.provenanceDetailEl.removeAttribute('data-tip');
      } else {
        // The ion model is on the line itself: tooltip bodies are off by default, and a library ray
        // and a new ray can come from different models. The name stops before its self-shielding terms.
        const ionModel =
          salsaProv
            ? ''
            : this.getShownIonModel().split(' + ')[0] + turbulenceText(this.spectra.find((s) => !s.line)?.bTurbKms);
        const estimator = ionModel ? estimatorLabel(this.spectra[0]?.estimator) : '';
        const coldPhase = ionModel ? this.spectra[0]?.coldPhase : undefined;
        // First, because a narrow split view clips the end of the line.
        this.provenanceDetailEl.innerHTML =
          (ionModel
            ? `<span data-slot="ion-model">${escapeHtml(ionModel)}</span><span class="v-sep" aria-hidden="true"></span>`
            : '') +
          (estimator
            ? `<span data-slot="estimator">${estimator}</span><span class="v-sep" aria-hidden="true"></span>`
            : '') +
          (coldPhaseWarning(coldPhase)
            ? `<span data-slot="cold-phase">${coldPhaseWarning(coldPhase)}</span><span class="v-sep" aria-hidden="true"></span>`
            : '') +
          display.detailHtml;
        if (display.detailTipTitle) {
          this.provenanceDetailEl.setAttribute('data-tip-title', display.detailTipTitle);
        }
        if (display.detailTip) {
          this.provenanceDetailEl.setAttribute('data-tip', display.detailTip);
        }
      }

      const physSettings = settingsStore.get();
      const cosmo = getCosmologyPresetSpec(physSettings.cosmologyPreset);
      // A library ray keeps the ion model it was made with; the selected one is for new rays.
      const libraryModel = isHostedActive ? this.activeHosted?.ionModel : undefined;
      const activeModel =
        libraryModel ?? this.lastProvenanceCapsule?.cloudy_table ?? this.getSelectedCloudyModel();
      const frameTag = physSettings.velocityFrame === 'observed' ? 'obs' : 'rest';
      const zCosmo = getObservatoryState().zObs || state.activeObject.redshift || 0;
      const dAMpc = computeAngularDiameterDistanceMpc(zCosmo, physSettings.cosmologyPreset);
      const kpcPerArcsec = computeKpcPerArcsec(zCosmo, physSettings.cosmologyPreset);
      const rVirScale = computeVirialRadiusScale(physSettings.cosmologyPreset, zCosmo);
      const bKpcVal =
        (isHostedActive || hasLocalSurvey || isHostedCellsActive) && this.activeHosted
          ? this.activeHosted.bKpc
          : physB;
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
      // One item per tooltip line (no separator glyphs).
      const modelLines = libraryModel
        ? `Library: ${libraryModel}, thermal widths\nNew rays: ${this.getSelectedCloudyModel()}${turbulenceText(state.spectraControls.bTurbKms) || ', thermal widths'}`
        : activeModel;
      const physSummary = [modelLines, cosmoParts.join(', '), `${frameTag} frame`].join('\n');
      this.provenanceDetailEl.setAttribute('data-tip', existingTip ? `${existingTip}\n${physSummary}` : physSummary);
    }

    const activeBText =
      (isHostedActive || hasLocalSurvey || isHostedCellsActive) && this.activeHosted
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
          this.sightlineBSoloEl.textContent = `${this.newRayText(state)}b = ${activeBText}`;
        }
      }
    }

    if (this.snapHostedBtn) {
      const fromStored = this.rayBase?.objectId === state.activeObject.id;
      this.snapHostedBtn.hidden = !store.isCustomRayActive() || (isLocal && !fromStored);
    }

    if (this.allBandBtn) {
      const count = this.spectra.length > 0 ? this.getPickedSpectra().length : isLocal ? 16 : 12;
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
    this.syncLinePicker(state);
    const r = state.ray;
    const bounds = getPhysicalRayBounds(state.activeObject);
    const scaleCfg = SCALE_PHYSICS[state.activeObject.scale];
    const physB = Math.max(0, Math.min(bounds.maxImpact, r.impactB * bounds.halfBox));

    this.rUvInput.value = String(rToLogSlider(c.rUV));
    // A two-point or survey ray is kept in `activeHosted` too, but the server cast it.
    const library = this.lastSource === 'hf-cloud' && this.activeHosted !== null;
    const facts = this.spectraFacts(state, library);
    const rules = spectraControlRules(facts);
    const setUvLsf = effectiveUvLsf(c.uvLsf, getObservatoryState().presetId, facts);
    this.uvLsfSelect.value = setUvLsf ?? '';
    const optionReasons: string[] = [];
    this.uvLsfSelect.querySelectorAll<HTMLOptionElement>('option[value]').forEach((opt) => {
      if (!opt.value) return;
      const reason = rules[`uvLsf:${opt.value}`] ?? null;
      gateControl(opt, reason);
      if (reason && !rules.uvLsf) optionReasons.push(`${opt.textContent}: ${reason}`);
    });
    // Disabled options never show a tooltip, so the select title carries their reasons (bodies are opt-in).
    gateControl(this.uvLsfSelect, rules.uvLsf);
    if (!rules.uvLsf) {
      this.uvLsfSelect.setAttribute('data-tip-title', optionReasons.length > 0 ? optionReasons.join('. ') : 'UV Line Spread Function');
    }
    this.estimatorSelect.value = c.estimator ?? '';
    gateControl(this.estimatorSelect, rules.estimator);
    gateControl(this.rUvInput, rules.rUV);
    gateControl(this.rEuvInput, rules.rEUV);
    gateControl(this.rXrayInput, rules.rXray);
    gateControl(this.snrInput, rules.snr);
    gateControl(this.bTurbInput, rules.bTurb);
    gateControl(this.castNowBtn, library ? 'Stored ray. Move a ray slider to cast a new one' : null);
    gateControl(this.obsPresetSelect, rules.preset);
    gateControl(this.spectraObsPresetSelect, rules.preset);
    const labels = rayLabels(state.activeObject.scale);
    const azLabel = this.el.querySelector('[data-slot="azimuth-label"]');
    if (azLabel) azLabel.textContent = labels.azimuth;
    const incLabel = this.el.querySelector('[data-slot="inclination-label"]');
    if (incLabel) incLabel.textContent = labels.inclination;
    // The COS LSF only reaches FUV lines; R (UV) still sets NUV lines and the fits, so it stays visible.
    const lsfRow = this.uvLsfSelect.closest<HTMLElement>('.obs-popover-row');
    if (lsfRow) lsfRow.style.display = c.bandFilter === 'EUV' || c.bandFilter === 'X-ray' ? 'none' : '';
    this.rEuvInput.value = String(rToLogSlider(c.rEUV));
    this.rXrayInput.value = String(rToLogSlider(c.rXray));
    this.snrInput.value = String(c.snr);
    this.bTurbInput.value = String(c.bTurbKms ?? DEFAULT_B_TURB_KMS);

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
    const base = this.rayBase;
    if (
      base &&
      base.objectId === state.activeObject.id &&
      base.sid === store.getSelectedSightlineId() &&
      base.ray.impactB === r.impactB
    ) {
      this.rayRest = { impactB: this.impactInput.value, azimuthDeg: this.azInput.value, inclinationDeg: this.incInput.value };
    }

    if (this.impactLabelEl) {
      this.impactLabelEl.textContent = `${labels.impact} (${bounds.unit})`;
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
    setVal('bTurb', `${c.bTurbKms ?? DEFAULT_B_TURB_KMS} km/s`);
    setVal('velWindow', `±${c.velWindow} km/s`);
    setVal('impactB', bDetailed);
    setVal('azimuth', `${Math.round(r.azimuthDeg)}°`);
    setVal('inclination', `${Math.round(r.inclinationDeg)}°`);

    const salsa = facts.salsaFixed && this.externalSalsaPayload
      ? { instrument: this.externalSalsaPayload.instrument }
      : null;
    const lsfLabel = spectraLsfLabel({
      lsfMode: facts.lsfMode,
      uvLsf: this.spectra.length > 0 ? drawnCosLsf(this.getVisibleSpectra()) : setUvLsf,
      rActive: c.bandFilter === 'EUV' ? c.rEUV : c.bandFilter === 'X-ray' ? c.rXray : c.rUV,
      salsa,
    });
    if (this.telemetryPillEl) {
      this.telemetryPillEl.innerHTML = `<span>${escapeHtml(lsfLabel)}</span><span class="v-sep" aria-hidden="true"></span><span>S/N ${c.snr}</span>`;
    }
    const status = { lsfLabel, frameReason: rules.frame, zObs: getObservatoryState().zObs };
    if (status.lsfLabel !== this.lastControlStatus?.lsfLabel || status.frameReason !== this.lastControlStatus?.frameReason || status.zObs !== this.lastControlStatus?.zObs) {
      this.lastControlStatus = status;
      this.onControlStatus?.(status);
    }

    const pickedSpectra = this.getPickedSpectra();
    const linesPicked = pickedSpectra.length < this.spectra.length;
    const shownBand = this.getShownBand(pickedSpectra);
    this.el.querySelectorAll<HTMLButtonElement>('[data-band]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.band === shownBand);
      // Keep the active filter clickable so the user can always see what it selects.
      const band = btn.dataset.band;
      const reason =
        rules[`band:${band}`] ??
        (!linesPicked || band === 'ALL' || pickedSpectra.some((s) => s.band === band)
          ? null
          : `None of the picked lines is ${band}`);
      gateControl(btn, band === shownBand ? null : reason);
    });
    const frameText = this.el.querySelector('[data-slot="intuition-lead"]');
    if (frameText) {
      frameText.textContent = scaleHasDisk(state.activeObject.scale)
        ? 'Dips in normalized flux trace intervening halo gas absorbing background quasar light; velocity v = 0 km/s marks the host galaxy systemic frame.'
        : 'Dips in normalized flux trace intervening gas absorbing background quasar light.';
    }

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
    syncToggle('fit', Boolean(c.showFitComponents));
  }

  private fitInputFor(spec: IonSpectrum, st: StudioState): FitInput {
    const c = st.spectraControls;
    const lsf = spec.lsf ?? { r: settingsStore.get().lsfMode === 'none' ? 0 : bandResolvingPower(spec.band, c) };
    return {
      spec,
      resolvingPower: lsf.r,
      lsf: lsf.cos ?? null,
      snr: c.snr,
      redshift: getObservatoryState().zObs || st.activeObject.redshift || 0,
      weaker: weakerLinesOf(spec, this.spectra, this.lastSource === 'hf-cloud'),
    };
  }

  /** Match fits to the shown spectra; queue the missing ones and flush the whole queue after 200 ms. */
  private ensureFits(st: StudioState): void {
    this.fitShown.clear();
    if (!st.spectraControls.showFitComponents) return;
    if (this.externalSalsaMode === 'spectra_only' && this.externalSalsaPayload !== null) return;
    for (const spec of this.getVisibleSpectra()) {
      if (spec.noisy.length !== spec.velocity.length || spec.velocity.length < 5) continue;
      const inp = this.fitInputFor(spec, st);
      const key = fitCacheKey(inp);
      const hit = this.fitCache.get(key);
      if (hit) this.fitShown.set(spec.ionId, hit);
      else if (!this.fitPending.has(key) && !this.fitFailed.has(key)) {
        this.fitPending.add(key);
        this.fitQueue.set(key, inp);
      }
    }
    if (this.fitQueue.size === 0 || this.fitTimer || this.destroyed) return;
    this.fitTimer = window.setTimeout(() => {
      this.fitTimer = 0;
      if (this.destroyed) {
        this.fitQueue.clear();
        return;
      }
      const batch = [...this.fitQueue];
      this.fitQueue.clear();
      void this.runFits(batch);
    }, 200);
  }

  private async runFits(batch: Array<[string, FitInput]>): Promise<void> {
    if (this.destroyed) return;
    // One controller per switch-on: turning the switch off aborts every batch in flight.
    const ctl = (this.fitAbort ??= new AbortController());
    const done = await Promise.allSettled(batch.map(([, inp]) => requestIonFit(inp, ctl.signal)));
    batch.forEach(([key], i) => {
      this.fitPending.delete(key);
      const r = done[i];
      if (r.status === 'fulfilled') this.fitCache.set(key, r.value);
      else if (!ctl.signal.aborted && !this.destroyed) {
        const msg = sanitizeErrorMessage(r.reason, 'Voigt fit request failed');
        this.fitFailed.set(key, `${msg}. Fits run in the HaloSight engine (desktop app or local server).`);
      }
    });
    if (this.fitCache.size > 256) this.fitCache = new Map([...this.fitCache].slice(-128));
    if (this.destroyed || ctl.signal.aborted) return;
    this.draw();
    this.syncInspector();
  }

  /** Model in ink, components in the band colours, centre ticks (dashed: bound/unconstrained; arrow: saturated). */
  private drawFitOverlay(
    ctx: CanvasRenderingContext2D,
    spec: IonSpectrum,
    fit: IonFit,
    mapX: (v: number) => number,
    mapY: (f: number) => number,
    clip: [number, number, number, number],
    pal: ThemePalette,
    isSelected: boolean,
  ): void {
    const stroke = (flux: ArrayLike<number>): void => {
      ctx.beginPath();
      let started = false;
      for (let i = 0; i < spec.velocity.length; i++) {
        const v = spec.velocity[i];
        const f = flux[i];
        if (!Number.isFinite(v) || !Number.isFinite(f)) {
          started = false;
          continue;
        }
        const px = mapX(v);
        const py = mapY(f);
        if (!started) {
          ctx.moveTo(px, py);
          started = true;
        } else {
          ctx.lineTo(px, py);
        }
      }
      ctx.stroke();
    };
    ctx.save();
    ctx.beginPath();
    ctx.rect(...clip);
    ctx.clip();
    const cols = pal.curvePalette[spec.band] ?? [pal.gold];
    ctx.lineWidth = 1;
    fit.profiles.forEach((p, i) => {
      if (p.length !== spec.velocity.length) return;
      ctx.strokeStyle = cols[i % cols.length];
      stroke(p);
    });
    ctx.strokeStyle = pal.textPrimary;
    ctx.lineWidth = isSelected ? 1.6 : 1.3;
    stroke(fit.model);
    const yTop = mapY(1.03);
    const yBot = mapY(0.9);
    fit.components.forEach((c, i) => {
      const x = mapX(c.v);
      const q = fitQuality(c);
      ctx.strokeStyle = cols[i % cols.length];
      ctx.lineWidth = 1.5;
      ctx.setLineDash(q === 'bound' || q === 'unconstrained' ? [2, 2] : []);
      ctx.beginPath();
      ctx.moveTo(x, yTop);
      ctx.lineTo(x, yBot);
      ctx.stroke();
      ctx.setLineDash([]);
      if (q === 'sat') {
        ctx.beginPath();
        ctx.moveTo(x - 3, yBot - 3);
        ctx.lineTo(x, yBot + 1);
        ctx.lineTo(x + 3, yBot - 3);
        ctx.stroke();
      }
    });
    ctx.restore();
  }

  private exportFitsCsv(): void {
    const fits = [...this.fitShown.values()];
    if (fits.length === 0) return;
    const st = store.get();
    const c = st.spectraControls;
    const meta = [
      `object: ${st.activeObject.id}`,
      `ray: ${this.activeHosted?.sid ?? (store.isCustomRayActive() ? 'custom ray' : 'local ray')}`,
      `source: ${this.lastSource}`,
      `S/N per resolution element: ${c.snr}`,
      `velocity window: +-${c.velWindow} km/s`,
    ];
    downloadTextFile(fitsToCsv(fits, meta), `halosight_fits_${st.activeObject.id}.csv`, 'text/csv;charset=utf-8');
  }

  private scheduleCast(debounceMs = 0): void {
    if (this.destroyed) return;
    if (this.castDebounceTimer !== null) {
      clearTimeout(this.castDebounceTimer);
      this.castDebounceTimer = null;
    }
    this.clearWheelHistoryTimer();
    if (this.pendingFrame) {
      cancelAnimationFrame(this.pendingFrame);
      this.pendingFrame = 0;
    }
    if (debounceMs > 0) {
      // Immediately abort superseded in-flight request so SSH tunnels never pile up
      this.abortCtrl?.abort();
      this.abortCtrl = null;
      this.castDebounceTimer = setTimeout(() => {
        this.castDebounceTimer = null;
        if (this.destroyed) return;
        void this.castRay();
      }, debounceMs);
      return;
    }
    this.pendingFrame = requestAnimationFrame(() => {
      this.pendingFrame = 0;
      if (this.destroyed) return;
      void this.castRay();
    });
  }

  private setStaleLoadingUi(active: boolean): void {
    const hasPrevious = this.spectra.length > 0;
    if (this.canvasWrap) {
      this.canvasWrap.classList.toggle('is-stale-loading', active && hasPrevious);
      if (active) {
        this.canvasWrap.setAttribute('aria-busy', 'true');
      } else {
        this.canvasWrap.removeAttribute('aria-busy');
      }
    }
    if (this.loadingHairlineEl) this.loadingHairlineEl.hidden = !active;
    if (this.computingPillEl) this.computingPillEl.hidden = !active;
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

  /**
   * Apply provenance and anomaly diagnostics from a `/api/raycast/compound` response so the
   * Spectra pane surfaces compound-ray CLOUDY LUT clamping notices and flags immediately.
   */
  public applyCompoundRayDiagnostics(raw: unknown): void {
    const parsed = parseCompoundRayDiagnostics(raw);
    this.lastProvenanceCapsule = parsed.provenanceCapsule;
    this.lastAnomalies = parsed.anomalies;
    this.anomaliesDerived = false;
    this.lastRayIsCompound = true;
    this.syncAnomalyChip();
  }

  private syncAnomalyChip(): void {
    const cap = this.lastProvenanceCapsule;
    const anomalies = this.lastAnomalies;
    const lutNotice = buildLutClampNotice(cap, anomalies, {
      isCompound: this.lastRayIsCompound,
    });

    if (this.lutClampNoticeEl) {
      if (lutNotice.visible) {
        this.lutClampNoticeEl.hidden = false;
        this.lutClampNoticeEl.classList.toggle('is-warn', lutNotice.severity === 'warning');
        this.lutClampNoticeEl.innerHTML = `${iconSvg('alert', 11)}<span>${escapeHtml(lutNotice.badgeLabel)}</span>`;
        this.lutClampNoticeEl.setAttribute('data-tip-title', lutNotice.tooltipTitle);
        this.lutClampNoticeEl.setAttribute('data-tip', lutNotice.tooltipLines.join('\n'));
      } else {
        this.lutClampNoticeEl.hidden = true;
        this.lutClampNoticeEl.classList.remove('is-warn');
      }
    }

    if (!this.anomalyChipEl) return;
    if (anomalies.length === 0 && !cap) {
      this.anomalyChipEl.hidden = true;
      return;
    }

    const hasWarn =
      lutNotice.severity === 'warning' ||
      anomalies.some((a) => a.severity === 'warning' || a.severity === 'critical');
    this.anomalyChipEl.hidden = false;
    this.anomalyChipEl.classList.toggle('is-warn', hasWarn);
    const label =
      anomalies.length > 0
        ? `${anomalies.length} ${anomalies.length === 1 ? 'Flag' : 'Flags'}`
        : cap && /^synthetic$/i.test(cap.snapshot_format)
          ? 'Procedural'
          : 'Provenance';
    this.anomalyChipEl.innerHTML = `${iconSvg(hasWarn ? 'alert' : 'shield-check', 11)}<span>${escapeHtml(label)}</span>`;
    const tipLines: string[] = [];
    if (cap) {
      const axes = formatLutOutOfRangeAxes(cap.lut_out_of_range);
      const lutDetail = axes.length > 0
        ? `${((cap.lut_out_of_range?.frac_path_any ?? cap.lut_clamped_fraction) * 100).toFixed(1)}% path (${axes.join(', ')})`
        : `${(cap.lut_clamped_fraction * 100).toFixed(1)}%`;
      tipLines.push(
        `Provenance: ${cap.snapshot_format}`,
        cap.cloudy_table,
        `Star-forming gas: ${this.spectra[0]?.coldPhase ?? (cap.eeos_applied ? 'cold phase applied' : 'no cold phase')}`,
        `LUT clamped: ${lutDetail}`,
      );
    }
    for (const a of anomalies) {
      tipLines.push(a.summary);
    }
    this.anomalyChipEl.setAttribute(
      'data-tip-title',
      this.lastRayIsCompound ? 'Compound-Ray Diagnostics' : 'Sightline Diagnostics',
    );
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
      `<span class="spectra-mm-badge" data-tooltip="Absorbers found along the sightline with SALSA SPICE">Absorbers${shown.length < inWindow.length ? ` ${shown.length} of ${inWindow.length}` : ''}</span>` +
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
      `Sightline Integrals (L = ${safeFixed(mm.path_length_kpc, 1)} kpc)`,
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
        sourceLabel: refreshed.line ? lineProvenanceText(refreshed.line, refreshed.bTurbKms) : this.lastProvenance,
        provenanceCapsule: this.lastProvenanceCapsule,
        anomalies: this.lastAnomalies,
        requestRefit: this.requestRefit,
      },
      { preserveView: true },
    );
  }

  /** Show, hide or refresh the cell contribution strip for the brushed velocity window. */
  private syncCellView(): void {
    if (this.destroyed || !this.cellView) return;
    const win = velocityBrushStore.get().velocityWindow;
    const label = velocityBrushStore.get().ionLabel;
    const spec = win ? this.getVisibleSpectra().find((x) => x.label === label) : undefined;
    if (!win || !spec || this.viewMode !== 'spectra') {
      this.cellViewIonLabel = '';
      this.cellView.setState({ kind: 'hidden' });
      return;
    }
    this.cellViewIonLabel = spec.label;
    const st = store.get();
    const params = this.lastCastParams;
    const meta = IONS_16.find((m) => m.id === spec.ionId);
    const sameObject = params !== null && params.object.id === st.activeObject.id;
    const reason = !meta
      ? 'No cell record for this ion'
      : cellDataUnavailableReason({
          source: this.lastSource,
          serverSource: this.lastServerSource,
          serverSynthetic: this.lastServerSynthetic,
          isCompound: this.lastRayIsCompound,
          isLocalSnapshot:
            st.engineMode === 'rust-local' ||
            Boolean(st.activeObject.hdf5Path) ||
            st.activeObject.id.startsWith('native-'),
          hasCastParams: sameObject,
        });
    if (reason || !meta || !params) {
      this.cellView.setState({
        kind: 'unavailable',
        reason: reason ?? 'No gas cells for this ray',
        provenance: this.lastProvenance || 'No spectrum loaded',
      });
      return;
    }
    const key = JSON.stringify([
      params.object.id,
      params.ray,
      params.rayEndpoints ?? null,
      params.model ?? null,
      params.controls.velWindow,
      spec.ionId,
      win,
    ]);
    this.cellView.setState({
      kind: 'ready',
      key,
      ionLabel: spaceIonLabel(spec.label),
      load: (signal) =>
        fetchCellAttribution({ ...params, ion: meta.ion, vLoKms: win[0], vHiKms: win[1], signal }),
    });
  }

  /** A cell was hovered in the strip or table: draw its own footprint and mark it on the 3D ray. */
  private onCellHover(cell: AttributedCell | null, data: CellAttribution | null): void {
    if (this.destroyed) return;
    this.cellFootprint =
      cell && data && cell.profile.length > 0 && cell.profile.length === data.velocityKms.length
        ? { ionLabel: this.cellViewIonLabel, velocity: data.velocityKms, profile: cell.profile, vLos: cell.vLosKms }
        : null;
    this.draw();
    this.lastHighlightSig = '';
    if (cell && data) {
      const spec = this.spectra.find((x) => x.label === this.cellViewIonLabel);
      window.dispatchEvent(
        new CustomEvent('cgs:highlight-velocity', {
          detail: {
            active: true,
            pinned: false,
            v_kms: cell.vLosKms,
            ion: this.cellViewIonLabel,
            band: spec?.band,
            t: pathFraction(cell.sKpc, data.rayLengthKpc),
            velWindow: store.get().spectraControls.velWindow,
          },
        }),
      );
    } else {
      this.syncSelectedHighlight();
    }
  }

  /** Brush the velocity window of a fitted component (centre +/- 2b) so its cells are traced. */
  private brushComponentWindow(v: number, b: number): void {
    const spec = this.spectra.find((x) => x.ionId === this.selectedIonId);
    const w = windowFromComponent(v, b);
    if (!spec || !w) return;
    const vWin = store.get().spectraControls.velWindow;
    const lo = Math.max(-vWin, w[0]);
    const hi = Math.min(vWin, w[1]);
    if (!(hi > lo)) return;
    velocityBrushStore.setVelocityWindow(lo, hi, { ionLabel: spec.label, context: this.buildSelectionEvalContext() });
    uisfx.play('select');
    this.draw();
  }

  /** Settles when the spectra of the current ray are drawn, or failed; starts the first cast if none ran yet. */
  whenDrawn(): Promise<void> {
    return this.pendingInitialCast ? this.castRay() : this.castDone;
  }

  castRay(): Promise<void> {
    this.castDone = this.runCast();
    return this.castDone;
  }

  private async runCast(): Promise<void> {
    this.pendingInitialCast = false;
    this.abortCtrl?.abort();
    const ctrl = new AbortController();
    this.abortCtrl = ctrl;

    this.abortLineRequest();
    this.lineFailedSig = '';
    void fetchLineCatalog().then((catalog) => {
      if (catalog && !this.abortCtrl) this.syncGeneratedLines(false);
    });

    const st = store.get();
    const sentLsfKey = this.buildLsfKey(st);
    const isLocalObj =
      st.engineMode === 'rust-local' ||
      Boolean(st.activeObject.hdf5Path) ||
      st.activeObject.id.startsWith('native-');
    const loadingLabel =
      !isLocalObj && store.isCustomRayActive() ? 'Casting custom ray…' : 'Computing…';
    if (this.computingPillTextEl) {
      this.computingPillTextEl.textContent = loadingLabel;
    }
    // Stale-while-loading zero-flash continuity: keep prior plot visible & interactive with hairline + shimmer pill
    this.setStaleLoadingUi(true);
    if (this.retryBarEl) {
      this.retryBarEl.hidden = true;
    }
    // On a slow link another object's spectra must not wait under the new name; a quick answer needs no flash.
    const otherObject = this.lastCastParams && this.lastCastParams.object.id !== st.activeObject.id;
    const clearTimer = otherObject
      ? window.setTimeout(() => {
          if (!this.destroyed && this.abortCtrl === ctrl) this.clearSpectra();
        }, 250)
      : undefined;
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
          : !selectedSid && store.isCustomRayActive()
            ? await this.movedRayEnds(st, ctrl.signal)
            : null;
      if (this.destroyed || ctrl.signal.aborted) return;
      if (rayEndpoints && !matchedLocalEntry && resolveHostedLibraryBaseUrl(st.activeObject) && !publishesGasCells(st.activeObject)) {
        throw new SpectraUnavailableError(NO_HOSTED_CELLS, false, false);
      }

      const castArgs = {
        engineMode: st.engineMode,
        object: st.activeObject,
        ray: st.ray,
        controls: { ...st.spectraControls, uvLsf: this.castUvLsf(st) },
        rayEndpoints,
        model: this.getSelectedCloudyModel(),
        bypassLsf: settingsStore.get().lsfMode === 'none',
        zObs: getObservatoryState().zObs || st.activeObject.redshift || 0,
      };
      const res = await castSightlineRay({
        ...castArgs,
        sightlineId: selectedSid,
        customRay: store.isCustomRayActive() || Boolean(rayEndpoints),
        matchRayGeometry: store.shouldMatchNearestSightline(),
        signal: ctrl.signal,
      });
      if (this.destroyed || ctrl.signal.aborted) return;
      await this.generateLinesForCast(res, castArgs);
      if (this.destroyed || ctrl.signal.aborted) return;
      if (res.hosted) await this.readInclinations(st.activeObject, res.hosted, ctrl.signal);
      if (this.destroyed || ctrl.signal.aborted) return;
      this.spectra = res.spectra;
      this.lastSource = res.source;
      this.lastServerSource = res.serverSource ?? null;
      this.lastServerSynthetic = Boolean(res.serverSynthetic);
      this.lastCastParams = castArgs;
      this.lastHostedFallbackReason = res.fallbackReason ?? null;
      this.lastNoiseSeed = BigInt(res.noiseSeed ?? 42);
      this.lastProvenance = sanitizeDots(res.provenance);
      this.lastProvenanceCapsule = res.provenanceCapsule ?? null;
      this.lastRayIsCompound = false;
      this.lastMultiMessenger = res.multiMessenger ?? null;
      this.lastAbsorbers = res.absorbers ?? [];
      this.anomaliesDerived = !(Array.isArray(res.anomalies) && res.anomalies.length > 0);
      this.lastAnomalies = this.anomaliesDerived
        ? this.deriveClientAnomalies(res.spectra)
        : (res.anomalies ?? []);
      // R or S/N moved while this cast was in flight: catch up without dropping the result.
      const curSt = store.get();
      if (this.buildLsfKey(curSt) !== sentLsfKey) {
        const hasTabulatedUvLsf = Boolean(this.castUvLsf(curSt));
        if (res.source === 'rust-local' && !hasTabulatedUvLsf) {
          this.reconvolveSpectra(curSt, { emit: false });
        } else {
          this.scheduleCast();
        }
      }
      if (res.hosted) {
        this.activeHosted = res.hosted;
        this.adoptHostedAsSelection(res.hosted, st.activeObject.id);
      } else if (hasLocalSurvey) {
        // A ray moved off a survey ray is none of them.
        const activeIdx = matchedLocalIdx >= 0 || rayEndpoints ? matchedLocalIdx : 0;
        const activeEntry = this.localSurveyEntries[activeIdx];
        this.activeHosted = activeEntry
          ? this.buildLocalSurveyHostedMeta(activeEntry, activeIdx, customRayOutcome(res).cells ?? null)
          : null;
      } else {
        this.activeHosted = null;
      }
      if (res.hosted || matchedLocalEntry) this.setRayBase(st, this.activeHosted, Boolean(res.hosted));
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
      if (this.activeHosted && this.activeHosted.entryIds.length > 0) {
        this.flushPendingHostedSelection(st.activeObject.id);
      }
      this.lastLosProfile =
        res.source === 'rust-local' && Array.isArray(res.losProfile) && res.losProfile.length > 0
          ? res.losProfile
          : null;
      this.analysisView?.setLosProfile(this.lastLosProfile, this.getCastEnds());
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
      this.setStaleLoadingUi(false);
      this.draw();
      this.settleCustomRay(st.activeObject.id, selectedSid, res);
      this.emitSpectraCast(st.activeObject.id, null);
      this.syncCellView();
      this.syncGeneratedLines(false);
    } catch (err) {
      if (this.destroyed || ctrl.signal.aborted) return;
      const unavailable = err instanceof SpectraUnavailableError ? err : null;
      this.settleCustomRay(st.activeObject.id, store.getSelectedSightlineId(), {
        source: null,
        error: err instanceof Error ? err.message : String(err),
        retry: unavailable?.retry,
      });
      this.setStaleLoadingUi(false);
      this.showNoSpectra(
        unavailable?.unreachable
          ? 'Server not reachable. The spectrum loads when it answers again'
          : sanitizeErrorMessage(err, 'Spectrum failed'),
      );
      dispatchSpectraCast({
        objectId: st.activeObject.id,
        source: null,
        spectra: [],
        losProfile: null,
        hostedImpactKpc: null,
        error: err instanceof Error ? err.message : 'Spectrum failed',
      });
      if (unavailable?.unreachable) this.watchForServer();
    } finally {
      if (clearTimer !== undefined) window.clearTimeout(clearTimer);
      if (this.abortCtrl === ctrl) {
        this.abortCtrl = null;
      }
    }
  }

  /** Libraries that state no inclination have it in their end points. Without the disk frame the orientation's stands. */
  private async readInclinations(obj: CosmicObject, hosted: HostedSightlineMeta, signal: AbortSignal): Promise<void> {
    if (!hosted.entries) return;
    try {
      await fillInclinations(obj, hosted.entries, signal);
    } catch {
      return;
    }
    const entry = hosted.entries.find((e) => e.id === hosted.sid);
    if (entry) hosted.inclinationDeg = hostedEntryInclinationDeg(entry);
  }

  /** A cast failed: the spectra of the previous ray must not stand under the new one's name, on screen or in a file. */
  private showNoSpectra(message: string): void {
    this.retryMsgEl.textContent = message.slice(0, 160);
    this.retryBarEl.hidden = false;
    this.clearSpectra();
  }

  private clearSpectra(): void {
    this.spectra = [];
    this.activeHosted = null;
    this.lastCastParams = null;
    this.lastLosProfile = null;
    this.lastMultiMessenger = null;
    this.lastProvenanceCapsule = null;
    this.lastProvenance = '';
    this.lastAbsorbers = [];
    this.lastAnomalies = [];
    this.lastServerSource = null;
    this.lastServerSynthetic = false;
    this.analysisView?.setLosProfile(null);
    if (this.zoomModal?.isOpen()) this.zoomModal.close();
    const st = store.get();
    this.syncControls(st);
    this.syncInspector();
    this.syncDetectabilityIonRail();
    this.syncAnalysisView(st);
    this.syncSelectedHighlight();
    this.syncCellView();
    this.draw();
  }

  /** After a cast found no server: turn the status dot, ask until the server answers, then cast again. */
  private watchForServer(): void {
    store.updateTelemetry({ connected: false });
    if (this.serverWatchTimer !== null) return;
    this.serverWatchTimer = window.setTimeout(async () => {
      const up = await isServerReachable();
      this.serverWatchTimer = null;
      if (this.destroyed) return;
      if (!up) return this.watchForServer();
      store.updateTelemetry({ connected: true });
      if (this.spectra.length === 0 && !this.abortCtrl) void this.castRay();
    }, 4000);
  }

  /** Impact parameter of the stored ray that is drawn; null for a ray from the sliders, whose b is the store's. */
  getDrawnImpactKpc(): number | null {
    return this.activeHosted?.bKpc ?? null;
  }

  /**
   * What a figure may say about the drawn spectra. Loaded spectra are not a ray through the object (`cast` false);
   * R is written per band, and left out for a band without one value (LSF off, tabulated COS LSF).
   */
  getFigureFacts(): { cast: boolean; resolvingPower: string; shown: string } {
    const st = store.get();
    const visible = this.getVisibleSpectra();
    const cast = this.lastCastParams !== null && visible.length > 0;
    const byBand = new Map<SpectralBand, number>();
    for (const spec of cast ? visible : []) {
      const { resolvingPower, lsf } = this.fitInputFor(spec, st);
      byBand.set(spec.band, lsf || byBand.get(spec.band) === 0 ? 0 : resolvingPower);
    }
    const known = [...byBand].filter(([, r]) => r > 0);
    return {
      cast,
      resolvingPower: known.map(([band, r]) => (byBand.size > 1 ? `${Math.round(r)} (${band})` : `${Math.round(r)}`)).join(', '),
      shown:
        this.viewMode === 'detectability' ? 'the detectability plot'
          : cast ? 'Voigt absorption spectra'
            : visible.length === 1 ? `the loaded spectrum ${visible[0].label}` : 'loaded spectra',
    };
  }

  /** End points [kpc, gas cell axes] of the drawn ray, for scripts that cast it again. */
  getCastEnds(): { p0: Vec3; p1: Vec3 } | null {
    if (this.spectra.length === 0 || !this.lastCastParams) return null;
    if (this.lastSource === 'hf-cloud') return this.rayBase?.sid === this.activeHosted?.sid ? (this.rayBase?.cells ?? null) : null;
    return castRayEnds(this.lastCastParams);
  }

  /** Which ray the drawn spectra belong to, for files. */
  private exportSource(): SpectraFileSource {
    const line = this.lastCastParams?.rayEndpoints ?? this.activeHosted?.entries?.find((e) => e.id === this.activeHosted?.sid);
    return {
      sightline: this.activeHosted?.sid ?? null,
      bKpc: this.activeHosted?.bKpc ?? null,
      ends: line?.p0 && line.p1 ? { p0: line.p0, p1: line.p1 } : null,
      provenance: this.lastProvenance,
      ionModel: this.getShownIonModel(),
      zObs: getObservatoryState().zObs,
    };
  }

  /** The state the drawn spectra were cast with; the store may already be on the next ray. */
  private drawnState(): StudioState {
    const st = store.get();
    const cast = this.lastCastParams;
    return cast ? { ...st, activeObject: cast.object, ray: cast.ray } : st;
  }

  private async copyLatexWithUserActivation(
    buildSync: (mod: typeof import('./spectra/caliperExportTools')) => string,
  ): Promise<{ latex: string; copied: boolean }> {
    const cachedMod = this.caliperExportMod;
    if (cachedMod) {
      const latex = buildSync(cachedMod);
      const copied = await cachedMod.copyTextToClipboard(latex);
      return { latex, copied };
    }

    const modPromise = this.ensureCaliperExportTools();
    const latexPromise = modPromise.then((mod) => buildSync(mod));

    // Initiate clipboard write synchronously within the initiating user gesture via
    // Promise-backed ClipboardItem so cold dynamic-import latency cannot expire activation.
    let clipboardItemWritePromise: Promise<boolean> | null = null;
    if (
      typeof navigator !== 'undefined' &&
      navigator.clipboard &&
      typeof navigator.clipboard.write === 'function' &&
      typeof ClipboardItem !== 'undefined'
    ) {
      try {
        const item = new ClipboardItem({
          'text/plain': latexPromise.then((text) => new Blob([text], { type: 'text/plain' })),
        });
        clipboardItemWritePromise = navigator.clipboard
          .write([item])
          .then(() => true)
          .catch(() => false);
      } catch {
        clipboardItemWritePromise = null;
      }
    }

    const [mod, latex] = await Promise.all([modPromise, latexPromise]);
    let copied = false;
    if (clipboardItemWritePromise) {
      copied = await clipboardItemWritePromise;
    }
    if (!copied) {
      copied = await mod.copyTextToClipboard(latex);
    }
    return { latex, copied };
  }

  async copyLatexTable(): Promise<string> {
    const st = this.drawnState();
    const list = this.spectra;
    if (list.length === 0) return '';
    uisfx.play('click');
    const { latex, copied } = await this.copyLatexWithUserActivation((mod) =>
      mod.buildSpectraLatexTable(st, list, this.activeHosted, pixelSnrFor),
    );

    if (!this.destroyed && this.copyLatexBtn) {
      this.copyLatexBtn.textContent = copied ? 'Copied ✓' : 'Copy failed';
      this.copyLatexBtn.classList.toggle('active', copied);
      if (this.copyLatexTimer !== null) window.clearTimeout(this.copyLatexTimer);
      this.copyLatexTimer = window.setTimeout(() => {
        this.copyLatexTimer = null;
        if (this.destroyed || !this.copyLatexBtn) return;
        this.copyLatexBtn.textContent = 'LaTeX';
        this.copyLatexBtn.classList.remove('active');
      }, 1800);
    }

    return latex;
  }

  async copyCaliperLatexTable(): Promise<string> {
    if (!this.caliperRange) return '';
    const st = this.drawnState();
    const ordered = this.getOrderedStackSpectra();
    if (ordered.length === 0) return '';
    const range = this.caliperRange;

    uisfx.play('click');
    const { latex, copied } = await this.copyLatexWithUserActivation((mod) =>
      mod.buildCaliperLatexTable(
        st,
        ordered,
        range,
        this.activeHosted,
        computeWindowedKinematicsForIon,
        computeCaliperIonRatios,
      ),
    );

    if (!this.destroyed && this.caliperLatexBtn) {
      if (copied) {
        const nextCount = Number(this.caliperLatexBtn.dataset.copiedCount || '0') + 1;
        this.caliperLatexBtn.dataset.copiedCount = String(nextCount);
      }
      this.caliperLatexBtn.textContent = copied ? 'Copied ✓' : 'Copy failed';
      this.caliperLatexBtn.classList.toggle('active', copied);
      if (this.caliperLatexTimer !== null) window.clearTimeout(this.caliperLatexTimer);
      this.caliperLatexTimer = window.setTimeout(() => {
        this.caliperLatexTimer = null;
        if (this.destroyed || !this.caliperLatexBtn) return;
        this.caliperLatexBtn.textContent = 'LaTeX';
        this.caliperLatexBtn.classList.remove('active');
      }, 2800);
    }

    return latex;
  }

  exportCsv(): void {
    const visible = this.getVisibleSpectra();
    if (visible.length === 0) return;
    const st = this.drawnState();
    if (this.caliperExportMod) {
      this.caliperExportMod.exportSpectraCsvDownload(st, visible, computeIonMetrics, this.exportSource());
      return;
    }
    void this.ensureCaliperExportTools()
      .then((mod) => {
        if (!this.destroyed) {
          mod.exportSpectraCsvDownload(st, visible, computeIonMetrics, this.exportSource());
        }
      })
      .catch(() => {});
  }

  /** The spectra the line selection keeps (every one when nothing is picked), before the band filter. */
  private getPickedSpectra(): IonSpectrum[] {
    return filterBySelection(this.spectra, store.get().spectraControls.selectedLineIds, SPECTRA_LINE_CATALOG);
  }

  /** The band filter in effect: all bands when the chosen band holds none of the picked lines. */
  private getShownBand(picked: IonSpectrum[] = this.getPickedSpectra()): 'ALL' | SpectralBand {
    return effectiveBandFilter(store.get().spectraControls.bandFilter, picked, picked.length < this.spectra.length);
  }

  private getVisibleSpectra(): IonSpectrum[] {
    if (this.viewMode === 'detectability') return this.spectra;
    const picked = this.getPickedSpectra();
    const filter = this.getShownBand(picked);
    if (filter === 'ALL') return picked;
    return picked.filter((s) => s.band === filter);
  }

  private setLinePickerOpen(open: boolean): void {
    if (open === this.linePicker.isOpen()) return;
    if (!open) {
      this.linePicker.close();
      uisfx.play('popover-close');
      return;
    }
    if (this.controlsOpen) this.setControlsOpen(false);
    if (this.sightlineFinderOpen) this.closeSightlineFinder({ silent: true });
    this.syncLinePicker(store.get());
    this.linePicker.open();
    this.linePickerBtn.classList.add('active');
    this.linePickerBtn.setAttribute('aria-expanded', 'true');
    uisfx.play('popover-open');
  }

  private applyLineSelection(ids: string[] | null): void {
    const st = store.get();
    const band = st.spectraControls.bandFilter;
    const picked = filterBySelection(this.spectra, ids, SPECTRA_LINE_CATALOG);
    // A band with none of the picked lines would leave the pane blank, so the filter returns to all bands.
    const keepBand = effectiveBandFilter(band, picked, picked.length < this.spectra.length) === band;
    store.updateSpectraControls({ selectedLineIds: ids, ...(keepBand ? {} : { bandFilter: 'ALL' as const }) });
    this.recordHistorySnapshot();
  }

  /** The ray and settings a line is generated with, or why this ray cannot have one. */
  private lineCastFor(
    cast: Pick<CastSightlineResult, 'source' | 'serverSource' | 'hosted'>,
    args: typeof this.lastCastParams,
  ): LineCastParams | string {
    if (!args || this.lastRayIsCompound) {
      return 'No ray through gas cells to generate a line on';
    }
    const st = store.get();
    const isLocal =
      args.engineMode === 'rust-local' || Boolean(args.object.hdf5Path) || args.object.id.startsWith('native-');
    if (!isLocal && (!publishesGasCells(args.object) || (cast.source === 'rust-local' && cast.serverSource !== 'hosted_option_b'))) {
      return 'No gas cells are published for this object';
    }
    let rayEndpoints = args.rayEndpoints;
    if (cast.source === 'hf-cloud') {
      // The pane's angles only approximate a library ray; its stored endpoints are the ray itself.
      const entry = cast.hosted?.entries?.find((e) => e.id === cast.hosted?.sid);
      if (!entry?.p0 || !entry.p1) return 'This library sightline has no stored endpoints';
      rayEndpoints = { p0: entry.p0, p1: entry.p1 };
    }
    // Beside library panels a line has their Gaussian R, which is what the LSF label shows.
    const uvLsf = cast.source === 'hf-cloud' ? undefined : this.castUvLsf(st);
    return {
      ...args,
      rayEndpoints,
      boxFrame: cast.source === 'hf-cloud',
      controls: { ...st.spectraControls, uvLsf },
      model: this.getSelectedCloudyModel(),
      bypassLsf: settingsStore.get().lsfMode === 'none',
      // Only a tabulated LSF depends on it (grating coverage); the ion table uses the snapshot's redshift.
      zObs: uvLsf ? getObservatoryState().zObs : undefined,
    };
  }

  private currentLineCast(): LineCastParams | string {
    return this.lineCastFor(
      {
        source: this.lastSource,
        serverSource: this.lastServerSource ?? undefined,
        hosted: this.activeHosted ?? undefined,
      },
      this.externalSalsaMode === 'spectra_only' ? null : this.lastCastParams,
    );
  }

  /** Picked lines the cast did not return and the chosen model can generate. */
  private pickedLinesToGenerate(cast: readonly IonSpectrum[], model: string): CatalogLine[] {
    const picked = new Set(store.get().spectraControls.selectedLineIds ?? []);
    if (picked.size === 0) return [];
    const have = new Set(withoutGeneratedLines(cast).map((s) => canonicalLineId(s.ionId, SPECTRA_LINE_CATALOG)));
    return (getLineCatalog()?.lines ?? []).filter(
      (l) => picked.has(l.id) && !have.has(l.id) && l.availability[model]?.available,
    );
  }

  /** Puts the picked generated lines into `spectra` after the cast's own, and requests the missing ones. */
  private syncGeneratedLines(debounce = true): void {
    if (this.destroyed) return;
    const cast = this.currentLineCast();
    const wanted = typeof cast === 'string' ? [] : this.pickedLinesToGenerate(this.spectra, cast.model);
    const key = typeof cast !== 'string' && wanted.length > 0 ? lineCastKey(cast) : '';
    const drawn = new Map(this.spectra.filter((s) => s.line).map((s) => [s.ionId, s]));
    // A refit panel is newer than the cached one.
    const current = (l: CatalogLine) => (key === this.lineKey && drawn.get(l.id)) || cachedLineSpectrum(key, l.id);
    const lines = wanted.map((l) => ({ l, spec: current(l) }));
    const missing = lines.filter((x) => !x.spec).map((x) => x.l);
    if (missing.length === 0) this.lineKey = key;
    if (missing.length === 0 || typeof cast === 'string') this.abortLineRequest();
    else void this.requestLines(cast, key, missing, debounce ? 80 : 0);
    // After a settings change the old panel stays only while the new one is on its way.
    const next = lines
      .map(({ l, spec }) => spec ?? (this.lineRequest ? drawn.get(l.id) : null))
      .filter((s): s is IonSpectrum => Boolean(s));

    const before = [...drawn.values()];
    if (next.length !== before.length || next.some((s, i) => s !== before[i])) {
      this.spectra = [...withoutGeneratedLines(this.spectra), ...next];
      const st = store.get();
      this.syncControls(st);
      this.syncInspector();
      this.syncDetectabilityIonRail();
      this.refreshZoomModal(st);
      this.draw();
    } else {
      this.syncLinePicker(store.get());
    }
  }

  private requestLines(cast: LineCastParams, key: string, missing: CatalogLine[], delayMs: number): Promise<void> {
    const lines = missing.slice(0, getLineCatalog()?.maxLinesPerRequest ?? 64);
    const sig = `${key}|${lines.map((l) => l.id).join(',')}`;
    if (this.lineRequest?.sig === sig) {
      // The cast that started this request has been drawn and took the pill away.
      this.setStaleLoadingUi(true);
      return this.lineRequest.done;
    }
    this.abortLineRequest();
    if (sig === this.lineFailedSig) return Promise.resolve();
    const names = lines.length === 1 ? spaceIonLabel(lines[0].label) : `${lines.length} lines`;
    const ctrl = new AbortController();
    const run = async (): Promise<void> => {
      try {
        // Sliders change the settings many times a second.
        if (delayMs > 0) await new Promise((resolve) => window.setTimeout(resolve, delayMs));
        if (ctrl.signal.aborted) return;
        const { boxFrame, ...ray } = cast;
        if (boxFrame && ray.rayEndpoints) {
          ray.rayEndpoints = await libraryRayForCast(ray.object, ray.rayEndpoints, ctrl.signal);
        }
        await fetchLineSpectra({ ...ray, castKey: key, lines, signal: ctrl.signal });
      } catch (err) {
        if (this.destroyed || ctrl.signal.aborted) return;
        this.lineFailedSig = sig;
        const reason = sanitizeErrorMessage(err, 'the server gave no reason');
        this.retryMsgEl.textContent = `${names} not generated: ${reason}`.slice(0, 240);
        this.retryBarEl.hidden = false;
      }
      if (this.destroyed || ctrl.signal.aborted) return;
      this.lineRequest = null;
      // A cast in flight takes the lines from the cache itself.
      if (this.abortCtrl) return;
      this.setStaleLoadingUi(false);
      this.syncGeneratedLines(false);
    };
    if (this.computingPillTextEl) this.computingPillTextEl.textContent = `Generating ${names}`;
    this.setStaleLoadingUi(true);
    this.lineRequest = { sig, ids: lines.map((l) => l.id), ctrl, done: Promise.resolve() };
    this.lineRequest.done = run();
    return this.lineRequest.done;
  }

  private abortLineRequest(): void {
    if (!this.lineRequest) return;
    this.lineRequest.ctrl.abort();
    this.lineRequest = null;
    if (!this.abortCtrl) this.setStaleLoadingUi(false);
  }

  /** Cancel in the picker: stop, and unpick what was being generated. */
  private cancelLineGeneration(): void {
    const stop = new Set(this.lineRequest?.ids ?? []);
    this.abortLineRequest();
    const left = (store.get().spectraControls.selectedLineIds ?? []).filter((id) => !stop.has(id));
    this.applyLineSelection(left.length > 0 ? left : null);
  }

  /**
   * Generated lines arrive with the cast they belong to, so the grid does not drop and regain
   * panels on every ray. A first download of the gas cells can take minutes: after this wait the
   * cast is drawn without them and they follow.
   */
  private async generateLinesForCast(res: CastSightlineResult, args: typeof this.lastCastParams): Promise<void> {
    const cast = this.lineCastFor(res, args);
    if (typeof cast === 'string') return;
    const key = lineCastKey(cast);
    const missing = this.pickedLinesToGenerate(res.spectra, cast.model).filter((l) => !cachedLineSpectrum(key, l.id));
    if (missing.length === 0) return;
    await Promise.race([
      this.requestLines(cast, key, missing, 0),
      new Promise((resolve) => window.setTimeout(resolve, 600)),
    ]);
  }

  private syncLinePicker(state: StudioState): void {
    if (!this.linePicker) return;
    const ids = state.spectraControls.selectedLineIds ?? null;
    const catalog = getLineCatalog();
    const cast = catalog ? this.currentLineCast() : '';
    this.linePicker.setLines(
      buildPickerLines(
        withoutGeneratedLines(this.spectra),
        SPECTRA_LINE_CATALOG,
        catalog && {
          catalog,
          model: this.getSelectedCloudyModel(),
          blocked: typeof cast === 'string' ? cast : null,
          fromLibrary: this.lastSource === 'hf-cloud',
        },
      ),
      getObservatoryState().zObs,
    );
    this.linePicker.setSelection(ids);
    const drawnIds = new Set(this.spectra.map((s) => canonicalLineId(s.ionId, SPECTRA_LINE_CATALOG)));
    this.linePicker.setMissing(
      this.lineRequest?.ids ?? (ids ?? []).filter((id) => !drawnIds.has(id)),
      this.lineRequest !== null,
    );
    const picked = this.getPickedSpectra();
    const filtered = ids !== null && picked.length < this.spectra.length;
    const label = filtered ? `${picked.length} ${picked.length === 1 ? 'line' : 'lines'}` : 'Lines';
    if (this.linePickerBtn.textContent !== label) this.linePickerBtn.textContent = label;
    this.linePickerBtn.classList.toggle('is-filtered', filtered);
    // More than 16 grid panels scroll: resize when the panel count crosses or moves above that limit.
    const n = this.getVisibleSpectra().length;
    if (n !== this.gridSizedForPanels && Math.max(n, this.gridSizedForPanels) > GRID_FIT_MAX_PANELS) {
      this.scheduleResize();
    }
  }

  resize(): void {
    if (this.destroyed) return;
    if (!this.canvasWrap || !this.canvas || !this.ctx) return;
    if (this.viewMode === 'analysis') {
      this.analysisView?.resize();
      return;
    }
    const w = this.canvasWrap.clientWidth;
    const paneH = this.canvasWrap.clientHeight;
    if (!Number.isFinite(w) || !Number.isFinite(paneH) || w <= 0 || paneH <= 0) return;
    // Above 16 grid panels the canvas grows past the pane and the pane scrolls.
    const gridPanels =
      this.viewMode === 'spectra' && this.spectraLayoutMode === 'grid' ? this.getVisibleSpectra().length : 0;
    const h = gridCanvasHeight(gridPanels, w, paneH);
    this.gridSizedForPanels = gridPanels;
    this.canvasWrap.classList.toggle('is-grid-scroll', h > paneH);
    this.canvas.style.height = h > paneH ? `${h}px` : '';
    this.canvasWrapCssW = w;
    this.canvasWrapCssH = h;
    const dpr = getCappedDpr();
    const targetW = Math.round(w * dpr);
    const targetH = Math.round(h * dpr);
    if (this.canvas.width !== targetW || this.canvas.height !== targetH) {
      this.canvas.width = targetW;
      this.canvas.height = targetH;
    }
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
    const [vMin, vMax] = this.getVelocityViewRange(vWin);
    const vSpan = Math.max(1e-6, vMax - vMin);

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

      if (this.hoverVel !== null && this.hoverVel >= vMin && this.hoverVel <= vMax) {
        const plotX = x0 + 7;
        const plotY = y0 + 24;
        const plotW = pw - 14;
        const plotH = ph - 30;
        if (plotW <= 4 || plotH <= 4) continue;
        const hx = plotX + ((this.hoverVel - vMin) / vSpan) * plotW;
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
    if (this.destroyed || !this.canvasWrap || !this.canvas || !this.ctx) return;
    // The retry bar carries the message when a cast failed, so the loading text steps aside.
    if (this.loadingEl) this.loadingEl.hidden = this.spectra.length > 0 || this.retryBarEl?.hidden === false;
    this.retryBarEl?.classList.toggle('is-empty', this.spectra.length === 0);
    if (this.viewMode === 'analysis') return;
    if (this.canvasWrapCssW <= 0 || this.canvasWrapCssH <= 0) {
      const mw = this.canvasWrap.clientWidth;
      const mh = this.canvasWrap.clientHeight;
      if (Number.isFinite(mw) && Number.isFinite(mh) && mw > 0 && mh > 0) {
        this.canvasWrapCssW = mw;
        this.canvasWrapCssH = mh;
      }
    }
    const w = this.canvasWrapCssW;
    const h = this.canvasWrapCssH;
    if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return;

    const displayCtx = this.ctx;
    const st = store.get();
    if (!hoverOnly) this.ensureFits(st);
    const pal = readThemePalette(st.theme === 'light');
    const dpr = getCappedDpr();
    const targetW = Math.round(w * dpr);
    const targetH = Math.round(h * dpr);
    if (this.canvas.width !== targetW || this.canvas.height !== targetH) {
      this.canvas.width = targetW;
      this.canvas.height = targetH;
    }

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
    const [vMin, vMax] = this.getVelocityViewRange(vWin);
    const vSpan = Math.max(1e-6, vMax - vMin);
    const isSubZoomed = this.isVelocityZoomed(vWin);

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

      const mapX = (v: number) => plotX + ((v - vMin) / vSpan) * plotW;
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
      if (0 >= vMin && 0 <= vMax) {
        ctx.moveTo(xZero, plotY);
        ctx.lineTo(xZero, plotY + plotH);
      }
      ctx.stroke();

      if (isSubZoomed) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(plotX, plotY, plotW, plotH);
        ctx.clip();
      }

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

      const fp = this.cellFootprint;
      if (fp && fp.ionLabel === spec.label && fp.profile.length === fp.velocity.length && fp.profile.length > 1) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(plotX, plotY, plotW, plotH);
        ctx.clip();
        ctx.beginPath();
        ctx.moveTo(mapX(fp.velocity[0]), mapY(1));
        for (let j = 0; j < fp.profile.length; j++) ctx.lineTo(mapX(fp.velocity[j]), mapY(Math.exp(-fp.profile[j])));
        ctx.lineTo(mapX(fp.velocity[fp.velocity.length - 1]), mapY(1));
        ctx.closePath();
        ctx.fillStyle = pal.gold;
        ctx.globalAlpha = 0.34;
        ctx.fill();
        ctx.globalAlpha = 0.95;
        ctx.strokeStyle = pal.gold;
        ctx.lineWidth = 1.4;
        ctx.stroke();
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(mapX(fp.vLos), plotY);
        ctx.lineTo(mapX(fp.vLos), plotY + plotH);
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
        let diffStarted = false;
        for (let i = 0; i < spec.velocity.length; i++) {
          const v = spec.velocity[i];
          const af = actFlux[i];
          const rf = sampleRef(v);
          if (!Number.isFinite(v) || !Number.isFinite(af) || !Number.isFinite(rf)) {
            diffStarted = false;
            continue;
          }
          const df = af - rf;
          const px = mapX(v);
          const py = mapDiffY(df);
          if (!diffStarted) {
            ctx.moveTo(px, py);
            diffStarted = true;
          } else {
            ctx.lineTo(px, py);
          }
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
        let refStarted = false;
        for (let i = 0; i < refSpec.velocity.length; i++) {
          const rv = refSpec.velocity[i];
          const rf = refFlux[i];
          if (!Number.isFinite(rv) || !Number.isFinite(rf)) {
            refStarted = false;
            continue;
          }
          const px = mapX(rv);
          const py = mapY(rf);
          if (!refStarted) {
            ctx.moveTo(px, py);
            refStarted = true;
          } else {
            ctx.lineTo(px, py);
          }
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
            let overlayStarted = false;
            for (let i = 0; i < refSpec.velocity.length; i++) {
              const rv = refSpec.velocity[i];
              const rf = refFlux[i];
              if (!Number.isFinite(rv) || !Number.isFinite(rf)) {
                overlayStarted = false;
                continue;
              }
              const px = mapX(rv);
              const py = mapY(rf);
              if (!overlayStarted) {
                ctx.moveTo(px, py);
                overlayStarted = true;
              } else {
                ctx.lineTo(px, py);
              }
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
          const count = Math.min(xs.length, ys.length);
          ctx.beginPath();
          let started = false;
          for (let i = 0; i < count; i++) {
            const xv = xs[i];
            const yv = ys[i];
            if (!Number.isFinite(xv) || !Number.isFinite(yv)) {
              started = false;
              continue;
            }
            const px = mapX(xv);
            const py = mapY(yv);
            if (!started) {
              ctx.moveTo(px, py);
              started = true;
            } else {
              ctx.lineTo(px, py);
            }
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

        // 3b) Fitted components: automatic Rust fit of the noisy spectrum
        const shownFit = c.showFitComponents ? this.fitShown.get(spec.ionId) : undefined;
        if (shownFit && shownFit.model.length === spec.velocity.length) {
          this.drawFitOverlay(ctx, spec, shownFit, mapX, mapY, [plotX, plotY, plotW, plotH], pal, isSelected);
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
          if (comp.vCenter < vMin || comp.vCenter > vMax) continue;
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

      if (isSubZoomed) {
        ctx.restore();
      }

      // Synchronized velocity crosshair is drawn in drawSpectraHoverOverlay so static panels stay cached.

      // Ion label + band dot (hollow circle in Colorblind-Safe mode when saturated or out-of-band)
      const obsState = getObservatoryState();
      const lamObs = observedWavelengthA(spec.wavelengthA, obsState.zObs);
      const outOfBand = !isInObservatoryBand(lamObs, obsState.preset);
      if (outOfBand) {
        // Not observable with this instrument at z_obs: dim the profile and say why.
        ctx.save();
        ctx.globalAlpha = 0.6;
        ctx.fillStyle = isSelected ? pal.cardBgSelected : pal.cardBg;
        ctx.fillRect(plotX, plotY, plotW, plotH);
        ctx.globalAlpha = 1;
        ctx.font = `500 11px ${UI_FONT}`;
        ctx.textAlign = 'center';
        const oobText = `outside ${obsState.preset.shortName} at z = ${obsState.zObs.toFixed(2)}`;
        const oobW = Math.min(plotW - 8, ctx.measureText(oobText).width) + 8;
        // Opaque chip so the label never runs into a trough drawn underneath.
        ctx.fillStyle = isSelected ? pal.cardBgSelected : pal.cardBg;
        ctx.fillRect(plotX + (plotW - oobW) / 2, plotY + plotH - 19, oobW, 16);
        ctx.fillStyle = pal.textSecondary;
        ctx.fillText(oobText, plotX + plotW / 2, plotY + plotH - 7, plotW - 8);
        ctx.restore();
      }
      if (!outOfBand && absorbsOutsideWindow(spec)) {
        const text = `absorbs outside ±${Math.round(c.velWindow)} km/s`;
        ctx.save();
        ctx.font = `500 11px ${UI_FONT}`;
        ctx.textAlign = 'center';
        ctx.fillStyle = pal.textSecondary;
        ctx.fillText(text, plotX + plotW / 2, plotY + plotH - 7, plotW - 8);
        ctx.restore();
      }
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

      // Where the panel comes from, once generated lines stand beside the cast's own.
      const tags = spec.line
        ? lineTags(spec.line, spec.bTurbKms)
        : this.lastSource === 'hf-cloud' && visible.some((s) => s.line)
          ? libraryTags(this.activeHosted?.ionModel)
          : [];
      if (tags.length > 0 && plotH >= (outOfBand ? 60 : 44)) {
        ctx.font = `500 10.5px ${UI_FONT}`;
        const tag = tags.find((t) => ctx.measureText(t).width <= plotW - 4);
        if (tag) {
          ctx.fillStyle = pal.textMuted;
          ctx.textAlign = 'left';
          // Above the "outside HST/COS" chip when the panel has one.
          ctx.fillText(tag, plotX + 2, plotY + plotH - (outOfBand ? 22 : 3));
        }
      }

      const rightFontSize = pw >= 165 ? 11.5 : 11;
      ctx.font = `500 ${rightFontSize}px ${UI_FONT}`;
      const rightEdge = x0 + pw - 7;
      // The ion name must fit beside the column: cut, "Ne VIII" reads as another ion.
      const nameW = ctx.measureText(spaceIonLabel(spec.label).replace(/\s+\d+(?:\.\d+)?$/, '')).width * 1.2;
      const forms = columnLabels(spec, 1);
      const rightLabel = forms.find((t) => measureMathText(ctx, t).width + nameW + 30 <= pw) ?? forms[forms.length - 1];
      const rightW = measureMathText(ctx, rightLabel).width;

      ctx.fillStyle = isSelected ? pal.accentText : pal.textSecondary;
      drawMathText(ctx, rightLabel, rightEdge, y0 + 17, { align: 'right', baseline: 'alphabetic' });

      const leftX = x0 + 17;
      const gap = 6;
      const leftFontSize = pw >= 165 ? 12.5 : 12;

      ctx.font = `600 ${leftFontSize}px ${UI_FONT}`;
      let leftLabel = spaceIonLabel(spec.label);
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
        const vLoDisp = Math.round(vMin * vf.scale);
        const vMidDisp = Math.round(0.5 * (vMin + vMax) * vf.scale);
        const vHiDisp = Math.round(vMax * vf.scale);
        const fmtTick = (val: number) => (val < 0 ? `\u2212${Math.abs(val)}` : val > 0 ? `+${val}` : '0');
        ctx.font = `500 11.5px ${UI_FONT}`;
        ctx.fillStyle = pal.textSecondary;
        const tickY = y0 + ph + 17;
        ctx.textAlign = 'left';
        ctx.fillText(fmtTick(vLoDisp), plotX, tickY);
        const midLabel = plotW >= 132 ? `${fmtTick(vMidDisp)} km s^-1` : fmtTick(vMidDisp);
        drawMathText(ctx, midLabel, plotX + plotW * 0.5, tickY, { align: 'center' });
        ctx.textAlign = 'right';
        ctx.fillText(fmtTick(vHiDisp), plotX + plotW, tickY);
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
    if (!this.velocityStackMod) {
      void this.ensureVelocityStackRenderer().catch(() => {});
      return;
    }
    this.velocityStackMod.drawVelocityStackCanvas(
      {
        selectedIonId: this.selectedIonId,
        hoverIonIdx: this.hoverIonIdx,
        hoverVel: this.hoverVel,
        caliperRange: this.caliperRange,
        caliperDrag: this.caliperDrag,
        velocityBrushDrag: this.velocityBrushDrag,
        lastLosProfile: this.lastLosProfile,
        activeHosted: this.activeHosted,
        setLastStackLayout: (layout) => {
          this.lastStackLayout = layout;
        },
        getOrderedStackSpectra: () => this.getOrderedStackSpectra(),
        computeStackLayout: (c2d, ww, hh, ordered, vWin, caliperActive) =>
          this.computeStackLayout(c2d, ww, hh, ordered, vWin, caliperActive),
        getVelocityFrameInfo: () => this.getVelocityFrameInfo(),
        syncCaliperBadge: (ordered, caliperKinByIdx, maxBadgeWidthPx) =>
          this.syncCaliperBadge(ordered, caliperKinByIdx, maxBadgeWidthPx),
        findMatchingRefSpectrum: (spec) => this.findMatchingRefSpectrum(spec),
        drawSubsetFluxOverlay: (
          c2d,
          series,
          mapX,
          mapY,
          yContinuum,
          clipX,
          clipY,
          clipW,
          clipH,
          isLight,
        ) =>
          this.drawSubsetFluxOverlay(
            c2d,
            series,
            mapX,
            mapY,
            yContinuum,
            clipX,
            clipY,
            clipW,
            clipH,
            isLight,
          ),
        computeWindowedKinematicsForIon,
        formatSignedVelocity,
        formatCaliperEw,
      },
      ctx,
      w,
      h,
      pal,
      st,
      omitHover,
    );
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
    if (!this.detectabilityMod) {
      void this.ensureDetectabilityRenderer().catch(() => {});
      return;
    }
    this.detectabilityMod.drawDetectabilityCanvas(
      {
        selectedIonId: this.selectedIonId,
        activeHosted: this.activeHosted,
        detectIonRailEl: this.detectIonRailEl,
        hoverDetectPt: this.hoverDetectPt,
        setLastDetectLayout: (layout) => {
          this.lastDetectLayout = layout;
        },
        formatHostedImpact: (bKpc, state, compact) =>
          this.formatHostedImpact(bKpc, state, compact),
        formatCompactR,
        computeIonMetrics,
      },
      ctx,
      w,
      h,
      visible,
      pal,
      st,
      omitHover,
    );
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.traceAbort?.abort();
    if (this.serverWatchTimer !== null) window.clearTimeout(this.serverWatchTimer);
    this.pointerMoveScheduler?.cancel();
    this.pendingPointerEv = null;
    this.unsubStore?.();
    this.unsubStore = null;
    this.unsubWorkspace?.();
    this.unsubWorkspace = null;
    this.unsubComparison?.();
    this.unsubCompareMode?.();
    this.unsubObservatory?.();
    this.unsubShowExplanations?.();
    this.unsubSettings?.();
    this.unsubSettings = null;
    this.unsubSelection?.();
    this.unsubCellBrush?.();
    this.unsubCellBrush = null;
    this.cellView?.destroy?.();
    if (this.pendingFrame) {
      cancelAnimationFrame(this.pendingFrame);
      this.pendingFrame = 0;
    }
    if (this.resizeRafId !== null) {
      cancelAnimationFrame(this.resizeRafId);
      this.resizeRafId = null;
    }
    if (this.analysisResizeRafId !== null) {
      cancelAnimationFrame(this.analysisResizeRafId);
      this.analysisResizeRafId = null;
    }
    if (this.viewSwipePillRafId !== null) {
      cancelAnimationFrame(this.viewSwipePillRafId);
      this.viewSwipePillRafId = null;
    }
    if (this.sightlineFinderRafId !== null) {
      cancelAnimationFrame(this.sightlineFinderRafId);
      this.sightlineFinderRafId = null;
    }
    if (this.castDebounceTimer !== null) {
      clearTimeout(this.castDebounceTimer);
      this.castDebounceTimer = null;
    }
    this.clearWheelHistoryTimer();
    if (this.sfMouseMoveRafId !== null) {
      cancelAnimationFrame(this.sfMouseMoveRafId);
      this.sfMouseMoveRafId = null;
    }
    if (this.fitTimer) {
      if (typeof window !== 'undefined') window.clearTimeout(this.fitTimer);
      this.fitTimer = 0;
    }
    this.fitAbort?.abort();
    this.fitAbort = null;
    this.fitQueue.clear();
    this.fitPending.clear();
    if (this.pendingCustomRay) {
      const pending = this.pendingCustomRay;
      this.pendingCustomRay = null;
      pending.resolve({ ok: false, message: 'Spectra pane destroyed' });
    }
    disconnectSwipePillIndicator(this.viewTablistEl);
    this.abortCtrl?.abort();
    this.abortCtrl = null;
    this.xcorrAbort?.abort();
    this.xcorrAbort = null;
    this.localSurveyAbort?.abort();
    this.localSurveyAbort = null;
    this.cancelHoverHighlight();
    this.cancelPendingStackClick();
    if (this.prefetchTimer !== null) {
      if (typeof window !== 'undefined') window.clearTimeout(this.prefetchTimer);
      this.prefetchTimer = null;
    }
    if (this.prefetchIdleId !== null && typeof window !== 'undefined') {
      const cic = (window as unknown as { cancelIdleCallback?: (id: number) => void }).cancelIdleCallback;
      if (typeof cic === 'function') cic(this.prefetchIdleId);
      this.prefetchIdleId = null;
    }
    if (this.xcorrHoverTimer !== null) {
      if (typeof window !== 'undefined') window.clearTimeout(this.xcorrHoverTimer);
      this.xcorrHoverTimer = null;
    }
    if (this.copyLatexTimer !== null) {
      if (typeof window !== 'undefined') window.clearTimeout(this.copyLatexTimer);
      this.copyLatexTimer = null;
    }
    if (this.caliperLatexTimer !== null) {
      if (typeof window !== 'undefined') window.clearTimeout(this.caliperLatexTimer);
      this.caliperLatexTimer = null;
    }
    if (typeof window !== 'undefined') {
      window.removeEventListener('message', this.onWindowMessageBound);
      window.removeEventListener('cgs:select-sightline', this.onSelectSightlineBound);
      window.removeEventListener('cgs:step-sightline', this.onStepSightlineBound);
      window.removeEventListener('cgs:zoom-step-ion', this.onZoomStepIonBound);
      window.removeEventListener('click', this.onWindowClickBound);
      window.removeEventListener('keydown', this.onWindowKeyDownBound);
    }
    this.zoomModal?.destroy();
    this.zoomModal = null;
    this.zoomModalPromise = null;
    this.analysisView?.destroy();
    this.analysisView = null;
    this.analysisViewPromise = null;
    this.lineRequest?.ctrl.abort();
    this.linePicker?.destroy();
  }
}
