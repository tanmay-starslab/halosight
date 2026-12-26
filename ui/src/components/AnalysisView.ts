import '../styles/lab-modal-scrollability.css';
import '../styles/modal-table-scroll-margins.css';
import '../styles/analysis-view.css';
import { consumeEscapeEvent, hasOpenModalOverlay } from '../lib/modalOverlayGuard';
import { resolveAnalysisCursor, setElementCursor } from '../lib/cursorState';
import { inFlightTracker } from '../api/requestScheduler';
import {
  COLORMAP_2D_CATEGORIES,
  clampVminVmax,
  colormap2DCssGradient,
  computeDataRange,
  getColormap2DLut,
  isColormap2DId,
  type Colormap2DId,
} from '../lib/colormaps2d';
import {
  AnalysisHistory,
  DEFAULT_ANALYSIS_HISTORY_LIMIT,
  resolveAnalysisHistoryShortcut,
  type AnalysisHistorySnapshot,
} from '../lib/analysisHistory';
import {
  API_BASE,
  computeAzimuthalProfileLocal,
  fetchAzimuthalProfile,
  fetchColumnStats,
  formatPhysicalLength,
  getPhysicalRayBounds,
  resolveHostedLibraryBaseUrl,
  runObsCrossmatch,
  toServerAssetUrl,
  unitToKpcFactor,
  type AzimuthalProfileResult,
  type ColumnStatsResponse,
  type HostedCatalog,
  type HostedSightlineEntry,
  type ObsCrossmatchResult,
  type ObsPoint,
  type ObsSurvey,
  isDemoObject,
} from '../api/client';
import { IONS_16 } from '../data/catalog';
import { coveringCurveKpc } from '../lib/columnStats';
import { triggerBlobDownload } from '../lib/exportUtils';
import { bindRovingTablist, syncRovingTablistState } from '../lib/rovingTablist';
import { getCappedDpr } from '../utils/canvasHiDpi';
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
import type {
  AnalysisIonKey,
  CosmicObject,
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
  formatObsPointTooltip,
  renderScorecardIntoElement,
  type ObsScreenHit,
} from './ObsOverlayPicker';
import { MapPanel } from './MapPanel';
import { RadialProfilesPanel } from './RadialProfilesPanel';
import { UI_SANS, UI_MONO } from '../utils/typography';
import {
  computeTooltipPosition,
  createPlotMappers,
  getPhaseBoundsForScale,
  mapObsXToPhysB as mapObsXToPhysBHelper,
} from './analysis/analysisPlotLayout';
import {
  buildIonIonPointsSeries,
  buildRadialPointsSeries,
  buildRefRadialPoints as buildRefRadialPointsSeries,
  getActiveSpectrumLogN as resolveActiveSpectrumLogN,
} from './analysis/analysisSeriesBuilder';
import {
  findNearestAzBinIndex,
  findNearestFcBinIndex,
  findNearestLosSampleIndex,
  findNearestObsScreenHit,
  findNearestPhasePoint,
  findNearestScreenPoint,
} from './analysis/analysisHitTest';
import {
  ANALYSIS_IONS,
  DEFAULT_FC_THRESH,
  FC_THRESH_BASE_RANGE,
  ION_OPTION_MAP,
  normalizeAnalysisIonKey,
  normalizeCloudyIonKey,
  type AnalysisIonOption,
  type AnalysisPalette,
  type AnalysisPhaseColorMode,
  type AnalysisSubMode,
  type AnalysisViewCallbacks,
  type AnalysisViewUpdate,
  type AzimuthalPolarPlotCache,
  type AzimuthalProfilePlotCache,
  type CloudyIonLocusResponse,
  type CloudyIonLocusSlice,
  type CloudyIonRatioBand,
  type CloudyIonRatioResponse,
  type CloudyModelId,
  type CloudyModelSpec,
  type CoveringFractionBin,
  type CoveringFractionPlotCache,
  type IonIonPlotCache,
  type IonIonPoint,
  type LosKinPlotCache,
  type LosProfileSample,
  type LosStatePlotCache,
  type LosVelocityHighlightDetail,
  type PhasePlotCache,
  type PlotRect,
  type RadialPlotCache,
  type RawRayCellSample,
} from './analysis/analysisTypes';
import {
  clipRatioBandToRect,
  computeCoveringFractionBins as computeCoveringFractionBinsPure,
  computeRunningIqrProfile as computeRunningIqrProfilePure,
  computeRunningProfile as computeRunningProfilePure,
  deriveSightlineAzimuthDeg,
  impactParamColor,
  lruPut,
  metallicityColor,
  niceTicks,
  normalizeLosProfileSamples,
  orientationToIncDeg,
  parseCloudyIonLocus,
  parseCloudyIonRatio,
  sampleCloudyFion,
} from './analysis/analysisStats';
import {
  buildAnalysisExportFilename,
  buildCatalogExportRows,
  formatTickValue,
} from './analysis/analysisExport';
import {
  drawCardFrame as drawAnalysisCardFrame,
  drawDashedRefLineWithLabel,
  drawPlotGridAndFrame,
  drawPlotHint,
  drawVerticalColorbar,
  drawVerticalHoverCrosshair,
  drawXAxisTicksAndLabel,
  drawYAxisTicksAndLabel,
} from './analysis/analysisCanvasPrimitives';
import {
  buildDopplerProfileSignature,
  buildDopplerRayProfilePayload,
  buildLosVelocityHighlight,
  buildPhaseVelocityHighlight,
  computeLosPathBounds,
  computeLosStateAxisRanges,
  computeLosVelocityBounds,
  formatLosClosestApproachTag,
  formatLosHoverTooltip,
  formatLosToolbarMeta,
  type CastRayEnds,
} from './analysis/analysisLosFormat';
import {
  buildRayCastRequestPayload,
  buildRaySampleSignature,
  computeRayCastGeometry,
  getLosTemperatureReferenceBands,
  parseRustRayThermodynamicSamples,
  resolveLosStateHeaderLayout,
} from './analysis/analysis3dThermoProfile';
import {
  computeActiveIonTagRect,
  computeCloudyRatioBadgeLayout,
  computeIonIonAxisBounds,
  computeIonIonDotRadius,
  computeIonRatioGuideLines,
  isRatioLabelCollidingWithBadge,
  resolveActiveCloudyRatioBand,
} from './analysis/analysisIonRatioDiagnostic';
import {
  computeTooltipMaxWidth,
  formatAzimuthalBinTooltip,
  formatAzimuthalPolarTooltip,
  formatCoveringFractionBinTooltip,
  formatIonIonHoverTooltip,
  formatPhaseParcelTooltip,
  formatRadialPointTooltip,
} from './analysis/analysisTooltipFormat';
import { drawPlotNote, renderPhaseDiagram } from './analysis/analysisPhaseDiagram';
import { renderRadialProfile } from './analysis/analysisRadialProfile';
import { renderCoveringFraction } from './analysis/analysisCoveringFraction';
import {
  renderAzimuthalBimodalityProfile,
  renderAzimuthalPolarMap,
} from './analysis/analysisAzimuthal';
import { BINARY_ACCEPT, readPayload } from '../api/binaryPayload';

export {
  ANALYSIS_IONS,
  formatTickValue,
  normalizeCloudyIonKey,
  sampleCloudyFion,
  type AnalysisIonOption,
  type AnalysisSubMode,
  type AnalysisViewCallbacks,
  type AnalysisViewUpdate,
  type CloudyIonLocusResponse,
  type CloudyIonLocusSlice,
  type CloudyIonRatioResponse,
  type CloudyModelId,
  type LosProfileSample,
  type LosVelocityHighlightDetail,
};

const ION_META_BY_ID = new Map(IONS_16.map((ion) => [ion.id, ion]));
// logTpeak belongs to the ion stage, so the hosted Si IV 1403 member shares the 1394 row.
const siIv1394Meta = ION_META_BY_ID.get('SiIV_1394');
if (siIv1394Meta) {
  ION_META_BY_ID.set('SiIV_1403', siIv1394Meta);
}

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
      min-width: 0;
      max-width: 100%;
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
      height: 30px;
      padding: 2px;
      border-radius: 7px;
      flex-shrink: 0;
    }
    .analysis-root .analysis-toolbar .segmented-btn {
      min-width: 24px;
      min-height: 24px;
      height: 24px;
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
      min-width: 24px;
      min-height: 24px;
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
        height: 30px;
      }
      .analysis-root .analysis-toolbar .segmented-btn {
        min-width: 24px;
        min-height: 24px;
        height: 24px;
        padding: 0 3.5px;
        font-size: 9.5px;
      }
      .analysis-root .analysis-field {
        gap: 2.5px;
        font-size: 10px;
      }
      .analysis-root .analysis-select {
        height: 24px;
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
        height: 24px;
        padding: 0 4.5px;
        font-size: 9.5px;
        gap: 2.5px;
      }
      .analysis-root button.obs-picker-btn {
        height: 24px;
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
      .analysis-root .analysis-toolbar-row,
      .analysis-root .analysis-toolbar-row.is-secondary,
      .analysis-root .analysis-toolbar-group {
        flex-wrap: wrap;
      }
      .analysis-root .analysis-toolbar .segmented-btn {
        min-width: 24px;
        min-height: 24px;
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

const CLOUDY_MODEL_SPECS: Record<CloudyModelId, CloudyModelSpec> = {
  'c17-fg11': {
    id: 'c17-fg11',
    selectLabel: 'c17.03 FG11',
    badgeLong: 'CLOUDY c17.03 FG11',
    badgeShort: 'CLOUDY c17.03',
  },
  'c23-fg20': {
    id: 'c23-fg20',
    selectLabel: 'c23.01 FG20',
    badgeLong: 'CLOUDY c23.01 FG20',
    badgeShort: 'CLOUDY c23.01',
  },
};

function normalizeCloudyModelId(raw: string | null | undefined): CloudyModelId {
  const v = String(raw ?? '').trim().toLowerCase();
  if (v === 'c23-fg20' || v === 'c23' || v === 'c23.01' || v === 'fg20' || v.includes('c23')) {
    return 'c23-fg20';
  }
  return 'c17-fg11';
}

// Module-level LRU caches so tab switching and sightline jumping stay instantaneous
const catalogCache = new Map<string, HostedCatalog | null>();
const catalogInFlight = new Map<string, Promise<HostedCatalog | null>>();
const raySamplesCache = new Map<string, PhaseParcelPoint[]>();
const losSamplesCache = new Map<string, LosProfileSample[]>();
const cloudyLocusCache = new Map<string, CloudyIonLocusSlice | null>();
const cloudyLocusInFlight = new Map<string, Promise<CloudyIonLocusSlice | null>>();
const cloudyRatioCache = new Map<string, CloudyIonRatioBand | null>();
const cloudyRatioInFlight = new Map<string, Promise<CloudyIonRatioBand | null>>();

function withCallerAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) {
    return Promise.reject(new DOMException('The operation was aborted.', 'AbortError'));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      reject(new DOMException('The operation was aborted.', 'AbortError'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      },
    );
  });
}

async function fetchCloudyIonLocusCached(
  ionRaw: string,
  zRaw: number,
  modelId: CloudyModelId = 'c23-fg20',
  signal?: AbortSignal,
): Promise<CloudyIonLocusSlice | null> {
  if (signal?.aborted) {
    throw new DOMException('The operation was aborted.', 'AbortError');
  }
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
  if (inflight) return withCallerAbort(inflight, signal);

  const url = `${API_BASE}/api/cloudy/ion-locus?ion=${encodeURIComponent(normIon)}&z=${encodeURIComponent(zKey)}&model=${encodeURIComponent(normModel)}`;
  const task = (async () => {
    try {
      const res = await fetch(url);
      if (!res.ok) {
        if (res.status === 400 || res.status === 404) {
          lruPut(cloudyLocusCache, cacheKey, null, 96);
        }
        return null;
      }
      const json: unknown = await res.json();
      const parsed = parseCloudyIonLocus(json, normIon, zClean, normModel, normalizeCloudyModelId);
      lruPut(cloudyLocusCache, cacheKey, parsed, 96);
      return parsed;
    } catch {
      return null;
    } finally {
      cloudyLocusInFlight.delete(cacheKey);
    }
  })();

  cloudyLocusInFlight.set(cacheKey, task);
  return withCallerAbort(task, signal);
}

async function fetchCloudyIonRatioCached(
  ionNumRaw: string,
  ionDenRaw: string,
  zRaw: number,
  modelId: CloudyModelId = 'c23-fg20',
  signal?: AbortSignal,
): Promise<CloudyIonRatioBand | null> {
  if (signal?.aborted) {
    throw new DOMException('The operation was aborted.', 'AbortError');
  }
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
  if (inflight) return withCallerAbort(inflight, signal);

  const url = `${API_BASE}/api/cloudy/ion-ratio?ion_num=${encodeURIComponent(normNum)}&ion_den=${encodeURIComponent(normDen)}&z=${encodeURIComponent(zKey)}&model=${encodeURIComponent(normModel)}`;
  const task = (async () => {
    try {
      const res = await fetch(url);
      if (!res.ok) {
        if (res.status === 400 || res.status === 404) {
          lruPut(cloudyRatioCache, cacheKey, null, 192);
        }
        return null;
      }
      const json: unknown = await res.json();
      const parsed = parseCloudyIonRatio(json, normNum, normDen, zClean, normModel, normalizeCloudyModelId);
      lruPut(cloudyRatioCache, cacheKey, parsed, 192);
      return parsed;
    } catch {
      return null;
    } finally {
      cloudyRatioInFlight.delete(cacheKey);
    }
  })();

  cloudyRatioInFlight.set(cacheKey, task);
  return withCallerAbort(task, signal);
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

async function fetchCatalogCached(
  baseUrl: string,
  signal?: AbortSignal,
): Promise<HostedCatalog | null> {
  if (signal?.aborted) {
    throw new DOMException('The operation was aborted.', 'AbortError');
  }
  if (catalogCache.has(baseUrl)) {
    const hit = catalogCache.get(baseUrl) ?? null;
    lruPut(catalogCache, baseUrl, hit, 24);
    return hit;
  }
  const inflight = catalogInFlight.get(baseUrl);
  if (inflight) return withCallerAbort(inflight, signal);

  const url = toServerAssetUrl(`${baseUrl}catalog.json`);
  const task = (async () => {
    try {
      const res = await fetch(url);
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
    } catch {
      return null;
    } finally {
      catalogInFlight.delete(baseUrl);
    }
  })();

  catalogInFlight.set(baseUrl, task);
  return withCallerAbort(task, signal);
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
function samplePhaseLutColor(
  lut: Uint8Array<ArrayBuffer>,
  value: number,
  vmin: number,
  vmax: number,
): string {
  const span = vmax - vmin;
  const rawT = span > 0 && Number.isFinite(value) ? (value - vmin) / span : 0.5;
  const t = rawT < 0 ? 0 : rawT > 1 ? 1 : rawT;
  const idx = Math.round(t * 255) * 4;
  return `rgb(${lut[idx]}, ${lut[idx + 1]}, ${lut[idx + 2]})`;
}

function isEditableEventTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as Partial<HTMLElement>;
  const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (el.isContentEditable) return true;
  return false;
}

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
  private phaseStyleGroupEl!: HTMLElement;
  private phaseCmapSelect!: HTMLSelectElement;
  private phaseCmapSwatchEl!: HTMLElement;
  private phaseCmapInvertBtn!: HTMLButtonElement;
  private phaseVminInput!: HTMLInputElement;
  private phaseVmaxInput!: HTMLInputElement;
  private phaseRangeAutoBtn!: HTMLButtonElement;
  private undoBtn!: HTMLButtonElement;
  private redoBtn!: HTMLButtonElement;
  private loadingHairlineEl: HTMLElement | null = null;
  private computingPillEl: HTMLElement | null = null;
  private computingTextEl: HTMLElement | null = null;
  private activeLoadingJobs = new Map<string, { label: string; done: () => void }>();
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
  private radialCtx: CanvasRenderingContext2D | null = null;
  private phaseCanvas!: HTMLCanvasElement;
  private phaseCtx: CanvasRenderingContext2D | null = null;
  private tooltipEl!: HTMLElement;
  private resizeObserver: ResizeObserver;
  private unsubComparison: (() => void) | null = null;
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
  private phaseStyleScheduler!: RafScheduler;

  private callbacks: AnalysisViewCallbacks;
  private analysisMode: AnalysisSubMode = 'radial-phase';
  private selectedIon: AnalysisIonKey = 'OVI';
  private selectedIonX: AnalysisIonKey = 'HI';
  private fcThresholds = new Map<AnalysisIonKey, number>(
    Object.entries(DEFAULT_FC_THRESH) as Array<[AnalysisIonKey, number]>,
  );
  private fcThreshold: number = DEFAULT_FC_THRESH.OVI;
  private phaseColorMode: AnalysisPhaseColorMode = 'metallicity';
  private phaseColormap: Colormap2DId = 'viridis';
  private phaseColormapInverted = false;
  private phaseVmin: number | null = null;
  private phaseVmax: number | null = null;
  private history!: AnalysisHistory;
  private isApplyingHistory = false;
  private showCloudyContours = true;
  private showCloudyRatio = true;
  private selectedCloudyModel: CloudyModelId = 'c23-fg20';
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
  private unsubCompareMode: (() => void) | null = null;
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
  private ionIonPoints: IonIonPoint[] = [];
  private phaseParcels: PhaseParcelPoint[] = [];
  private phaseFromRustSamples = false;
  private phaseFromLos = false;
  private losSamples: LosProfileSample[] = [];
  /** The ray `losSamples` were cast on. */
  private losRay: CastRayEnds | null = null;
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
  private onHistoryKeyDownBound: (e: KeyboardEvent) => void;
  private destroyed = false;
  private resizeRafId: number | null = null;
  private profilesResizeRafId: number | null = null;

  constructor(callbacks: AnalysisViewCallbacks) {
    ensureAnalysisStyles();
    this.callbacks = callbacks;
    this.el = document.createElement('div');
    this.el.className = 'analysis-root';
    this.el.tabIndex = -1;

    this.history = new AnalysisHistory(
      this.captureHistorySnapshot(),
      DEFAULT_ANALYSIS_HISTORY_LIMIT,
    );

    this.onBrushKeyDownBound = (e: KeyboardEvent) => {
      if (this.destroyed || !this.isVisible || e.key !== 'Escape' || e.defaultPrevented || hasOpenModalOverlay()) return;
      const st = selectionStore.get();
      if (st.subsets.length > 0) {
        consumeEscapeEvent(e);
        selectionStore.clearAll();
      } else if (st.activeTool !== 'pointer') {
        consumeEscapeEvent(e);
        selectionStore.setTool('pointer');
      }
    };

    this.onHistoryKeyDownBound = (e: KeyboardEvent) => {
      const action = resolveAnalysisHistoryShortcut(e, {
        isVisible: this.isVisible && !this.destroyed,
        hasFocusInsidePane: this.hasAnalysisFocus(),
        isTextInputTarget: isEditableEventTarget(e.target),
        hasOpenModalOverlay: hasOpenModalOverlay(),
      });
      if (!action) return;
      if (action === 'undo' && this.undoAnalysisState()) {
        e.preventDefault();
        e.stopPropagation();
        uisfx.play('click');
      } else if (action === 'redo' && this.redoAnalysisState()) {
        e.preventDefault();
        e.stopPropagation();
        uisfx.play('click');
      }
    };

    this.render();
    this.bindEvents();
    this.syncComparisonUi();
    this.syncCloudyToggleUi();
    this.syncPhaseStyleUi();
    this.syncHistoryUi();

    this.unsubComparison = subscribePinnedRef((ref) => {
      if (this.destroyed) return;
      this.pinnedRef = ref;
      this.syncComparisonUi();
      if (this.isVisible) {
        this.draw();
      }
    });
    this.unsubCompareMode = subscribeCompareMode((mode, side) => {
      if (this.destroyed) return;
      this.compareMode = mode;
      this.blinkSide = side;
      this.syncComparisonUi();
      if (this.isVisible) {
        this.draw();
      }
    });
    this.unsubSelection = selectionStore.subscribe(() => {
      if (this.destroyed) return;
      if (this.isVisible) {
        this.draw();
      }
    });
    window.addEventListener('keydown', this.onBrushKeyDownBound);
    window.addEventListener('keydown', this.onHistoryKeyDownBound);

    this.resizeObserver = new ResizeObserver(() => {
      if (!this.destroyed && this.isVisible) this.resize();
    });
    this.resizeObserver.observe(this.gridEl);
  }

  private buildSelectionEvalContext(): EvaluateContext {
    const obj = this.lastUpdate?.state?.activeObject ?? store.get()?.activeObject;
    if (!obj) {
      return {
        objectId: '',
        scale: 'CGM',
        suite: '',
        boxSizeKpc: 400,
      };
    }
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
    const obj = u?.state?.activeObject;
    if (!u || !obj) return null;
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
    this.syncHistoryAfterExternalChange();
    if (this.isVisible) {
      this.draw();
    }
    return true;
  }

  private emitPhaseVelocityHighlight(parcel: PhaseParcelPoint): void {
    const { sig, eventDetail } = buildPhaseVelocityHighlight(parcel, this.selectedIon);
    if (this.lastPhaseHighlightSig === sig) return;
    this.lastPhaseHighlightSig = sig;
    window.dispatchEvent(
      new CustomEvent('cgs:highlight-velocity', {
        detail: eventDetail,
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
    this.syncMapPanel();
    this.ensureCloudyLocusLoaded();
    this.ensureCloudyRatioLoaded();
    this.ensureMapFcLoaded();
    this.syncHistoryAfterExternalChange();
    this.draw();
    return true;
  }

  private syncHistoryAfterExternalChange(): void {
    if (this.isApplyingHistory || !this.history) return;
    const snap = this.captureHistorySnapshot();
    if (!this.history.canUndo && !this.history.canRedo) {
      this.history.reset(snap);
    } else {
      this.history.commit(snap);
    }
    this.syncHistoryUi();
  }

  private hasAnalysisFocus(): boolean {
    if (typeof document === 'undefined') return false;
    const active = document.activeElement;
    if (!active) return false;
    return active === this.el || this.el.contains(active);
  }

  private captureHistorySnapshot(): AnalysisHistorySnapshot {
    return {
      analysisMode: this.analysisMode,
      selectedIon: this.selectedIon,
      selectedIonX: this.selectedIonX,
      fcThreshold: this.fcThreshold,
      phaseColorMode: this.phaseColorMode,
      phaseColormap: this.phaseColormap,
      phaseColormapInverted: this.phaseColormapInverted,
      phaseVmin: this.phaseVmin,
      phaseVmax: this.phaseVmax,
      showCloudyContours: this.showCloudyContours,
      showCloudyRatio: this.showCloudyRatio,
      selectedCloudyModel: this.selectedCloudyModel,
      showMapFc: this.showMapFc,
    };
  }

  private recordHistory(): void {
    if (this.isApplyingHistory || !this.history) return;
    this.history.commit(this.captureHistorySnapshot());
    this.syncHistoryUi();
  }

  private syncHistoryUi(): void {
    if (!this.undoBtn || !this.redoBtn || !this.history) return;
    this.undoBtn.disabled = !this.history.canUndo;
    this.redoBtn.disabled = !this.history.canRedo;
    setElementCursor(this.undoBtn, this.history.canUndo ? 'pointer' : 'not-allowed');
    setElementCursor(this.redoBtn, this.history.canRedo ? 'pointer' : 'not-allowed');
  }

  undoAnalysisState(): boolean {
    if (!this.history) return false;
    const snap = this.history.undo();
    if (!snap) return false;
    this.applyHistorySnapshot(snap);
    return true;
  }

  redoAnalysisState(): boolean {
    if (!this.history) return false;
    const snap = this.history.redo();
    if (!snap) return false;
    this.applyHistorySnapshot(snap);
    return true;
  }

  private applyHistorySnapshot(snap: AnalysisHistorySnapshot): void {
    this.isApplyingHistory = true;
    try {
      const modeChanged = this.analysisMode !== snap.analysisMode;
      const ionChanged = this.selectedIon !== snap.selectedIon;
      const ionXChanged = this.selectedIonX !== snap.selectedIonX;
      const modelChanged = this.selectedCloudyModel !== snap.selectedCloudyModel;
      const threshChanged = Math.abs(this.fcThreshold - snap.fcThreshold) > 1e-6;

      this.analysisMode = snap.analysisMode;
      this.selectedIon = snap.selectedIon;
      this.selectedIonX = snap.selectedIonX;
      this.fcThreshold = snap.fcThreshold;
      this.fcThresholds.set(this.selectedIon, this.fcThreshold);
      this.phaseColorMode = snap.phaseColorMode;
      this.phaseColormap = isColormap2DId(snap.phaseColormap) ? snap.phaseColormap : 'viridis';
      this.phaseColormapInverted = Boolean(snap.phaseColormapInverted);
      this.phaseVmin = snap.phaseVmin;
      this.phaseVmax = snap.phaseVmax;
      this.showCloudyContours = Boolean(snap.showCloudyContours);
      this.showCloudyRatio = Boolean(snap.showCloudyRatio);
      this.selectedCloudyModel = normalizeCloudyModelId(snap.selectedCloudyModel);
      this.showMapFc = Boolean(snap.showMapFc);

      if (this.ionSelect) this.ionSelect.value = this.selectedIon;
      if (this.ionXSelect) this.ionXSelect.value = this.selectedIonX;
      if (this.cloudyModelSelect) this.cloudyModelSelect.value = this.selectedCloudyModel;
      if (this.mapFcToggleBtn) {
        this.mapFcToggleBtn.classList.toggle('active', this.showMapFc);
        this.mapFcToggleBtn.setAttribute('aria-pressed', this.showMapFc ? 'true' : 'false');
      }
      this.el.querySelectorAll<HTMLButtonElement>('[data-phase-color]').forEach((b) => {
        b.classList.toggle('active', b.dataset.phaseColor === this.phaseColorMode);
      });

      this.hoveredRadialIdx = null;
      this.hoveredPhaseIdx = null;
      this.hoveredFcBinIdx = null;
      this.hoveredIonIonIdx = null;
      this.hoveredLosIdx = null;
      this.hoveredAzPolarIdx = null;
      this.hoveredAzBinIdx = null;
      this.hideTooltip();

      this.syncCloudyToggleUi();
      this.syncPhaseStyleUi();
      this.syncToolbarForMode();
      this.syncThresholdSliderBounds();
      this.syncHistoryUi();

      if (ionChanged) {
        this.rebuildRadialPoints();
      } else if (ionXChanged) {
        this.rebuildIonIonPoints();
      }
      if (modelChanged) {
        this.syncMapPanel();
        this.callbacks.onCloudyModelChange?.(this.selectedCloudyModel);
      }
      if (ionChanged || modelChanged || this.phaseColorMode === 'fion' || this.showCloudyContours) {
        this.ensureCloudyLocusLoaded();
      }
      if (ionChanged || ionXChanged || modelChanged || this.showCloudyRatio) {
        this.ensureCloudyRatioLoaded();
      }
      if (ionChanged || modelChanged || threshChanged || this.showMapFc) {
        this.ensureMapFcLoaded();
      }
      if (this.analysisMode === 'azimuthal' && (modeChanged || ionChanged || threshChanged)) {
        this.refreshAzimuthalProfile();
      } else if (this.analysisMode === 'los' && modeChanged) {
        this.rebuildLosProfile();
      }
      if (modeChanged) {
        this.scheduleResize();
      } else if (this.isVisible) {
        this.draw();
      }
    } finally {
      this.isApplyingHistory = false;
    }
  }

  private getPhaseDefaultRange(): [number, number] {
    if (this.phaseColorMode === 'fion') {
      const fIonMax = Math.max(0.25, this.activeCloudySlice?.fMax ?? 0.25);
      return [0, fIonMax];
    }
    return [-2.5, 0.3];
  }

  private getEffectivePhaseColorRange(): [number, number] {
    const [defLo, defHi] = this.getPhaseDefaultRange();
    const lo = this.phaseVmin !== null && Number.isFinite(this.phaseVmin) ? this.phaseVmin : defLo;
    const hi = this.phaseVmax !== null && Number.isFinite(this.phaseVmax) ? this.phaseVmax : defHi;
    return clampVminVmax(lo, hi, defLo, defHi);
  }

  private syncPhaseStyleUi(): void {
    const showContinuous =
      this.analysisMode === 'radial-phase' &&
      (this.phaseColorMode === 'metallicity' || this.phaseColorMode === 'fion');
    if (this.phaseStyleGroupEl) {
      this.phaseStyleGroupEl.hidden = !showContinuous;
      this.phaseStyleGroupEl.style.display = showContinuous ? 'inline-flex' : 'none';
    }
    if (this.phaseCmapSelect && this.phaseCmapSelect.value !== this.phaseColormap) {
      this.phaseCmapSelect.value = this.phaseColormap;
    }
    if (this.phaseCmapSwatchEl) {
      this.phaseCmapSwatchEl.style.background = colormap2DCssGradient(
        this.phaseColormap,
        this.phaseColormapInverted,
      );
    }
    if (this.phaseCmapInvertBtn) {
      this.phaseCmapInvertBtn.classList.toggle('active', this.phaseColormapInverted);
      this.phaseCmapInvertBtn.setAttribute('aria-pressed', this.phaseColormapInverted ? 'true' : 'false');
    }
    const [defLo, defHi] = this.getPhaseDefaultRange();
    if (this.phaseVminInput) {
      this.phaseVminInput.placeholder = defLo.toFixed(1);
      const nextVal = this.phaseVmin !== null ? String(this.phaseVmin) : '';
      if (this.phaseVminInput.value !== nextVal) {
        this.phaseVminInput.value = nextVal;
      }
    }
    if (this.phaseVmaxInput) {
      this.phaseVmaxInput.placeholder = defHi.toFixed(1);
      const nextVal = this.phaseVmax !== null ? String(this.phaseVmax) : '';
      if (this.phaseVmaxInput.value !== nextVal) {
        this.phaseVmaxInput.value = nextVal;
      }
    }
  }

  private autoRangePhaseColorbar(): void {
    const values: number[] = [];
    if (this.phaseColorMode === 'fion') {
      for (const p of this.phaseParcels) {
        const f = sampleCloudyFion(this.activeCloudySlice, p.logNh, p.logT);
        if (f !== null) values.push(f);
      }
    } else if (this.phaseColorMode === 'metallicity') {
      for (const p of this.phaseParcels) {
        values.push(p.logZ);
      }
    }
    const dataRange = computeDataRange(values);
    const span = dataRange.max - dataRange.min;
    if (dataRange.finiteCount > 0 && span > 1e-12) {
      const decimals = Math.max(2, Math.min(6, Math.ceil(-Math.log10(span)) + 1));
      const factor = Math.pow(10, decimals);
      let nextLo = Math.floor(dataRange.min * factor) / factor;
      let nextHi = Math.ceil(dataRange.max * factor) / factor;
      if (!(nextHi > nextLo)) {
        nextLo = dataRange.min;
        nextHi = dataRange.max;
      }
      const tol = Math.max(span * 1e-3, 1e-9);
      const alreadyAutoData =
        this.phaseVmin !== null &&
        this.phaseVmax !== null &&
        Math.abs(this.phaseVmin - nextLo) <= tol &&
        Math.abs(this.phaseVmax - nextHi) <= tol;
      if (alreadyAutoData) {
        this.phaseVmin = null;
        this.phaseVmax = null;
      } else {
        this.phaseVmin = nextLo;
        this.phaseVmax = nextHi;
      }
    } else {
      this.phaseVmin = null;
      this.phaseVmax = null;
    }
    this.syncPhaseStyleUi();
    this.recordHistory();
    this.phaseStyleScheduler.schedule();
  }

  private beginAnalysisLoading(key: string, label: string): () => void {
    const existing = this.activeLoadingJobs.get(key);
    if (existing) {
      existing.done();
      this.activeLoadingJobs.delete(key);
    }
    const doneTracker = inFlightTracker.begin({
      key: `analysis:${key}`,
      label,
      workspace: 'studio',
    });
    const entry = { label, done: doneTracker };
    this.activeLoadingJobs.set(key, entry);
    this.syncStaleLoadingUi();

    let released = false;
    return () => {
      if (released) return;
      released = true;
      doneTracker();
      if (this.activeLoadingJobs.get(key) === entry) {
        this.activeLoadingJobs.delete(key);
      }
      this.syncStaleLoadingUi();
    };
  }

  private syncStaleLoadingUi(): void {
    const active = !this.destroyed && this.activeLoadingJobs.size > 0;
    let latestLabel = 'Updating analysis…';
    for (const job of this.activeLoadingJobs.values()) {
      latestLabel = job.label;
    }
    if (this.loadingHairlineEl) {
      this.loadingHairlineEl.hidden = !active;
    }
    if (this.computingPillEl) {
      this.computingPillEl.hidden = !active;
    }
    if (this.computingTextEl && active) {
      this.computingTextEl.textContent = latestLabel;
    }
    if (this.gridEl) {
      this.gridEl.classList.toggle('is-stale-loading', active);
      if (active) {
        this.gridEl.setAttribute('aria-busy', 'true');
      } else {
        this.gridEl.removeAttribute('aria-busy');
      }
      this.gridEl.querySelectorAll<HTMLElement>('.analysis-panel').forEach((panel) => {
        panel.classList.toggle('is-stale-loading', active);
      });
    }
  }

  private clearAllLoadingJobs(): void {
    for (const job of this.activeLoadingJobs.values()) {
      job.done();
    }
    this.activeLoadingJobs.clear();
    this.syncStaleLoadingUi();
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
    if (this.destroyed) return;
    this.localSurveyObjectId = catalog ? objectId : null;
    this.localSurveyCatalog = catalog;
    this.localSurveyMeta = catalog && meta ? meta : null;
    if (this.lastUpdate?.state?.activeObject?.id === objectId) {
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
    const baseUrl = obj ? resolveHostedLibraryBaseUrl(obj) : null;
    const catalog = this.activeCatalog ?? (baseUrl ? catalogCache.get(baseUrl) ?? null : null);
    const activeSid = this.optimisticSid ?? u?.activeHosted?.sid ?? null;
    return buildCatalogExportRows({
      catalog,
      radialPoints: this.radialPoints,
      selectedIon: this.selectedIon,
      activeObject: obj,
      activeSid,
      activeHosted: u?.activeHosted ?? null,
      ray: u?.state.ray ?? null,
      spectra: u?.spectra ?? [],
    });
  }

  hydrateCatalogForRef(ref: PinnedComparisonRef, object: CosmicObject): void {
    if (this.destroyed || ref.catalog.length > 0) return;
    const baseUrl = resolveHostedLibraryBaseUrl(object);
    if (!baseUrl) return;
    const expectedTs = ref.pinnedAt;
    void fetchCatalogCached(baseUrl)
      .then((cat) => {
        if (this.destroyed || !cat || !Array.isArray(cat.entries) || cat.entries.length === 0) return;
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

  private dopplerHeld = false;

  /** A new cast begins: the profile at hand is another ray's, so the 3D view draws none until setLosProfile brings the new one. */
  holdDopplerRay(): void {
    this.dopplerHeld = true;
    this.emitDopplerRayProfile();
  }

  /** Send the traced profile of the current ray to the 3D view, or null once there is none. */
  private emitDopplerRayProfile(): void {
    const profile =
      this.dopplerHeld || !this.losFromSalsa
        ? null
        : buildDopplerRayProfilePayload(this.losSamples, this.losRay, this.lastUpdate?.activeHosted?.sid ?? null, true);
    const sig = profile ? buildDopplerProfileSignature(profile) : '';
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
    ray: CastRayEnds | null = null,
  ): void {
    if (this.destroyed) return;
    this.dopplerHeld = false;
    const normalized = normalizeLosProfileSamples(samples);
    if (normalized.length > 0) {
      this.externalLosSamples = normalized;
      this.externalLosRaySig = this.lastUpdate ? this.buildRaySig(this.lastUpdate) : null;
      this.losSamples = normalized;
      this.losRay = ray;
      this.losFromSalsa = true;
      this.takePhaseFromLos();
    } else {
      this.externalLosSamples = null;
      this.takePhaseFromLos();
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
    if (this.destroyed) return;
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
        this.scheduleProfilesResize();
      } else {
        this.ensureDataLoaded();
        this.rebuildPlotsData();
        this.scheduleResize();
      }
    } else {
      this.hoveredLosIdx = null;
      this.clearLosVelocityHighlight();
      this.clearPhaseVelocityHighlight();
      this.hideTooltip();
    }
  }

  update(payload: AnalysisViewUpdate): void {
    if (this.destroyed || !payload?.state?.activeObject) return;
    const prevObjId = this.lastUpdate?.state?.activeObject?.id ?? null;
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
      this.hoveredAzPolarIdx = null;
      this.hoveredAzBinIdx = null;
      this.hoveredObsPoint = null;
      this.clearLosVelocityHighlight();
      this.clearPhaseVelocityHighlight();
      this.hideTooltip();
      this.catalogAbort?.abort();
      this.catalogAbort = null;
      this.samplesAbort?.abort();
      this.samplesAbort = null;
      this.azimuthalAbort?.abort();
      this.azimuthalAbort = null;
      this.mapFcAbort?.abort();
      this.mapFcAbort = null;
      if (this.mapFcTimer !== null) {
        clearTimeout(this.mapFcTimer);
        this.mapFcTimer = null;
      }
      this.obsCrossmatchAbort?.abort();
      this.obsCrossmatchAbort = null;
      this.activeCatalog = null;
      this.activeCatalogBaseUrl = null;
      this.phaseFromRustSamples = false;
      this.phaseParcels = [];
      this.azimuthalResult = null;
      this.azimuthalResultKey = null;
      this.mapFcStats = null;
      this.mapFcStatsKey = '';
      this.mapFcRequestKey = '';
      this.activeObsCrossmatch = null;
      this.obsCrossmatchKey = null;
      this.obsRadialHits = [];
      this.obsFcHits = [];
      this.obsAzHits = [];
      if (payload.losProfile === undefined) {
        this.externalLosSamples = null;
        this.externalLosRaySig = null;
        this.losFromSalsa = false;
      }
    } else if (nextRayKey !== prevRayKey) {
      this.hoveredLosIdx = null;
      this.clearLosVelocityHighlight();
      this.clearPhaseVelocityHighlight();
    }

    // Consume the traced LOS profile if supplied in update payload
    if (payload.losProfile !== undefined) {
      const normalized = normalizeLosProfileSamples(payload.losProfile);
      if (normalized.length > 0) {
        this.externalLosSamples = normalized;
        this.externalLosRaySig = nextRayKey;
        this.losSamples = normalized;
        this.losRay = payload.losRay ?? null;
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
      gas: isDemoObject(u.state.activeObject)
        ? 'demo'
        : u.state.activeObject.hdf5Path || u.state.activeObject.id.startsWith('native-')
          ? 'file'
          : 'hosted',
      lastSource: u.lastSource,
      theme: u.state.theme,
      model: this.selectedCloudyModel,
    });
  }

  private syncCanvasBackingStore(
    canvas: HTMLCanvasElement,
    ctx: CanvasRenderingContext2D | null,
    cssW: number,
    cssH: number,
    dpr: number,
  ): void {
    if (!ctx) return;
    const targetW = Math.round(cssW * dpr);
    const targetH = Math.round(cssH * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  resize(): void {
    if (this.destroyed || !this.isVisible) return;
    if (this.analysisMode === 'map') {
      this.mapPanel.resize();
      return;
    }
    if (this.analysisMode === 'profiles') {
      this.profilesPanel.resize();
      return;
    }
    const dpr = getCappedDpr();
    const rw = this.radialCanvas.clientWidth;
    const rh = this.radialCanvas.clientHeight;
    if (rw > 0 && rh > 0) {
      this.radialCssW = rw;
      this.radialCssH = rh;
      this.syncCanvasBackingStore(this.radialCanvas, this.radialCtx, rw, rh, dpr);
    }
    const pw = this.phaseCanvas.clientWidth;
    const ph = this.phaseCanvas.clientHeight;
    if (pw > 0 && ph > 0) {
      this.phaseCssW = pw;
      this.phaseCssH = ph;
      this.syncCanvasBackingStore(this.phaseCanvas, this.phaseCtx, pw, ph, dpr);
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
    return buildRaySampleSignature(u);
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
    const cmapOptionsHtml = COLORMAP_2D_CATEGORIES.map(
      (group) =>
        `<optgroup label="${group.label}">${group.maps
          .map(
            (m) =>
              `<option value="${m.id}"${m.id === this.phaseColormap ? ' selected' : ''}>${m.label}</option>`,
          )
          .join('')}</optgroup>`,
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
            <div class="analysis-history-group" role="group" aria-label="Analysis view history">
              <button
                type="button"
                class="analysis-chip analysis-history-btn"
                data-analysis-undo
                data-cursor="not-allowed"
                disabled
                aria-label="Undo Analysis View Change"
                data-tip-title="Undo View Change"
                data-tip="Revert the last Analysis tab, ion, colormap, range, or filter change."
                data-tip-shortcut="Ctrl/⌘+Z"
              ><span aria-hidden="true">↩</span></button>
              <button
                type="button"
                class="analysis-chip analysis-history-btn"
                data-analysis-redo
                data-cursor="not-allowed"
                disabled
                aria-label="Redo Analysis View Change"
                data-tip-title="Redo View Change"
                data-tip="Re-apply the last undone Analysis view change."
                data-tip-shortcut="Ctrl/⌘+Shift+Z"
              ><span aria-hidden="true">↪</span></button>
            </div>
            <button
              type="button"
              class="analysis-chip"
              data-compare-pin
              data-cursor="pointer"
              aria-label="Pin Ref"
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
              data-cursor="pointer"
              aria-pressed="true"
              data-tip-title="CLOUDY Ionization Contours"
              data-tip="Overlay 5%, 25%, and 50% peak f(ion) contours from the active CLOUDY photo+collisional ionization grid."
              data-tip-physics="CIE (T-driven) &amp; PIE (nₕ-driven) ionization loci"
            >
              <span data-slot="cloudy-contour-dot" aria-hidden="true" style="width:6.5px;height:6.5px;border-radius:50%;flex-shrink:0;"></span>
              <span>${formatMathHtml('CLOUDY f_ion')}</span>
            </button>

            <div
              class="analysis-toolbar-group analysis-phase-style-group"
              data-slot="phase-style-group"
              role="group"
              aria-label="Phase diagram colormap and range"
            >
              <span
                class="analysis-cmap-swatch"
                data-slot="phase-cmap-swatch"
                aria-hidden="true"
              ></span>
              <select
                data-slot="phase-cmap-select"
                data-cursor="pointer"
                aria-label="Phase diagram colormap"
                class="analysis-select analysis-cmap-select mono"
                data-tip-title="Phase Diagram Colormap"
                data-tip="Switch 2D T–nH phase colormap client-side at 60 fps (perceptual, astronomy, or diverging)."
              >${cmapOptionsHtml}</select>
              <button
                type="button"
                class="analysis-chip analysis-cmap-invert-btn mono"
                data-phase-cmap-invert
                data-cursor="pointer"
                aria-pressed="false"
                aria-label="Invert phase colormap"
                data-tip-title="Invert Colormap (_r)"
                data-tip="Reverse the active phase-diagram colormap direction."
              >_r</button>
              <label
                class="analysis-field analysis-range-field"
                data-tip-title="Colorbar Minimum (vmin)"
                data-tip="Lower bound of the phase-diagram color scale (client-side)."
              >
                <span class="mono">min</span>
                <input
                  type="number"
                  step="0.1"
                  class="analysis-range-input mono"
                  data-slot="phase-vmin"
                  aria-label="Phase color scale minimum (vmin)"
                  placeholder="-2.5"
                />
              </label>
              <label
                class="analysis-field analysis-range-field"
                data-tip-title="Colorbar Maximum (vmax)"
                data-tip="Upper bound of the phase-diagram color scale (client-side)."
              >
                <span class="mono">max</span>
                <input
                  type="number"
                  step="0.1"
                  class="analysis-range-input mono"
                  data-slot="phase-vmax"
                  aria-label="Phase color scale maximum (vmax)"
                  placeholder="0.3"
                />
              </label>
              <button
                type="button"
                class="analysis-chip analysis-range-auto-btn mono"
                data-phase-range-auto
                data-cursor="pointer"
                aria-label="Auto-range phase colorbar"
                data-tip-title="Auto-Range vmin / vmax"
                data-tip="Fit vmin and vmax to the active sightline parcel data range (click again to reset to physical defaults)."
              >Auto</button>
            </div>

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
                data-tip="Toggle CLOUDY CIE &amp; PIE theoretical ratio bands on Ion–Ion diagnostic."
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
              data-tip="Switch between CLOUDY c17.03 (FG11 UVB, TNG/THOR baseline) and CLOUDY c23.01 (FG20 UVB)."
              data-tip-physics="Faucher-Giguère 2011 vs 2020 UV Background"
            >
              <option value="c17-fg11"${this.selectedCloudyModel === 'c17-fg11' ? ' selected' : ''}>c17.03 FG11</option>
              <option value="c23-fg20"${this.selectedCloudyModel === 'c23-fg20' ? ' selected' : ''}>c23.01 FG20</option>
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

      <div class="analysis-grid cgs-stale-surface" data-slot="analysis-grid">
        <div class="cgs-loading-hairline" data-slot="analysis-loading-hairline" hidden aria-hidden="true"></div>
        <div class="cgs-computing-pill" data-slot="analysis-computing-pill" role="status" aria-live="polite" hidden>
          <span class="cgs-computing-dot" aria-hidden="true"></span>
          <span data-slot="analysis-computing-text">Updating analysis…</span>
        </div>
        <section class="analysis-panel" data-panel="radial" style="position:relative;">
          <canvas
            class="analysis-canvas"
            data-slot="radial-canvas"
            data-panel="radial"
            data-chart="radial-profile"
            data-cursor="crosshair"
            role="img"
            aria-label="Radial N_ion(b) Profile"
            aria-describedby="cgs-analysis-radial-summary"
          ></canvas>
          <p id="cgs-analysis-radial-summary" class="sr-only" data-slot="radial-summary">Radial column density profile chart across impact parameter b.</p>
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
            data-cursor="crosshair"
            role="img"
            aria-label="Sightline T-n_H Phase Diagram"
            aria-describedby="cgs-analysis-phase-summary"
          ></canvas>
          <p id="cgs-analysis-phase-summary" class="sr-only" data-slot="phase-summary">Temperature versus hydrogen number density phase diagram chart.</p>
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
    this.phaseStyleGroupEl = this.el.querySelector('[data-slot="phase-style-group"]')!;
    this.phaseCmapSelect = this.el.querySelector('[data-slot="phase-cmap-select"]')!;
    this.phaseCmapSwatchEl = this.el.querySelector('[data-slot="phase-cmap-swatch"]')!;
    this.phaseCmapInvertBtn = this.el.querySelector('[data-phase-cmap-invert]')!;
    this.phaseVminInput = this.el.querySelector('[data-slot="phase-vmin"]')!;
    this.phaseVmaxInput = this.el.querySelector('[data-slot="phase-vmax"]')!;
    this.phaseRangeAutoBtn = this.el.querySelector('[data-phase-range-auto]')!;
    this.undoBtn = this.el.querySelector('[data-analysis-undo]')!;
    this.redoBtn = this.el.querySelector('[data-analysis-redo]')!;
    this.loadingHairlineEl = this.el.querySelector('[data-slot="analysis-loading-hairline"]');
    this.computingPillEl = this.el.querySelector('[data-slot="analysis-computing-pill"]');
    this.computingTextEl = this.el.querySelector('[data-slot="analysis-computing-text"]');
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
    this.radialCtx = this.radialCanvas.getContext('2d');
    this.phaseCanvas = this.el.querySelector('[data-slot="phase-canvas"]')!;
    this.phaseCtx = this.phaseCanvas.getContext('2d');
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
    this.syncPhaseStyleUi();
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
    const radialSummaryEl = this.el.querySelector<HTMLElement>('[data-slot="radial-summary"]');
    if (radialSummaryEl) {
      const nPts = this.radialPoints.length;
      radialSummaryEl.textContent = isAz
        ? `2D polar sky-projection map for ${this.selectedIon} across ${nPts} sightlines.`
        : isLos
          ? `1D line-of-sight gas density and temperature profile along path length s.`
          : isFc
            ? `Radial covering fraction f_c(b) above threshold for ${this.selectedIon} across ${nPts} sightlines.`
            : `Radial column density profile N(b) for ${this.selectedIon} across ${nPts} sightlines.`;
    }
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
    const phaseSummaryEl = this.el.querySelector<HTMLElement>('[data-slot="phase-summary"]');
    if (phaseSummaryEl) {
      const nPts = this.radialPoints.length;
      phaseSummaryEl.textContent = isAz
        ? `Azimuthal column density and covering fraction bimodality profile for ${this.selectedIon}.`
        : isLos
          ? `1D line-of-sight velocity and metallicity profile along path length s.`
          : isFc
            ? `Ion-to-ion column density correlation diagnostic across ${nPts} sightlines.`
            : `Gas temperature versus hydrogen density phase diagram for active sightline.`;
    }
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
    this.el.addEventListener('pointerdown', (e) => {
      if (!isEditableEventTarget(e.target) && !this.hasAnalysisFocus()) {
        this.el.focus({ preventScroll: true });
      }
    });

    this.undoBtn.addEventListener('click', () => {
      if (this.undoAnalysisState()) {
        uisfx.play('click');
      }
    });

    this.redoBtn.addEventListener('click', () => {
      if (this.redoAnalysisState()) {
        uisfx.play('click');
      }
    });

    this.phaseStyleScheduler = createRafScheduler(() => {
      if (!this.destroyed && this.isVisible && this.analysisMode === 'radial-phase') {
        this.draw('phase');
      }
    });

    this.phaseCmapSelect.addEventListener('change', () => {
      const next = this.phaseCmapSelect.value;
      if (!isColormap2DId(next) || next === this.phaseColormap) return;
      uisfx.play('select');
      this.phaseColormap = next;
      this.syncPhaseStyleUi();
      this.recordHistory();
      this.phaseStyleScheduler.schedule();
    });

    this.phaseCmapInvertBtn.addEventListener('click', () => {
      uisfx.play('select');
      this.phaseColormapInverted = !this.phaseColormapInverted;
      this.syncPhaseStyleUi();
      this.recordHistory();
      this.phaseStyleScheduler.schedule();
    });

    const parseRangeInput = (raw: string): number | null => {
      const trimmed = raw.trim();
      if (!trimmed) return null;
      const num = Number(trimmed);
      return Number.isFinite(num) ? num : null;
    };

    this.phaseVminInput.addEventListener('input', () => {
      this.phaseVmin = parseRangeInput(this.phaseVminInput.value);
      this.phaseStyleScheduler.schedule();
    });
    this.phaseVminInput.addEventListener('change', () => {
      this.phaseVmin = parseRangeInput(this.phaseVminInput.value);
      this.recordHistory();
      this.phaseStyleScheduler.schedule();
    });

    this.phaseVmaxInput.addEventListener('input', () => {
      this.phaseVmax = parseRangeInput(this.phaseVmaxInput.value);
      this.phaseStyleScheduler.schedule();
    });
    this.phaseVmaxInput.addEventListener('change', () => {
      this.phaseVmax = parseRangeInput(this.phaseVmaxInput.value);
      this.recordHistory();
      this.phaseStyleScheduler.schedule();
    });

    this.phaseRangeAutoBtn.addEventListener('click', () => {
      uisfx.play('click');
      this.autoRangePhaseColorbar();
    });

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
        setElementCursor(this.radialCanvas, resolveAnalysisCursor({}));
        setElementCursor(this.phaseCanvas, resolveAnalysisCursor({}));
        this.hideTooltip();
        this.syncToolbarForMode();
        this.syncThresholdSliderBounds();
        this.recordHistory();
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
          this.scheduleProfilesResize();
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
        this.scheduleResize();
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
        this.recordHistory();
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
        this.recordHistory();
        this.draw();
      }
    });

    this.fcSliderScheduler = createRafScheduler(() => {
      if (this.destroyed) return;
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
    this.fcThreshSlider.addEventListener('change', () => {
      this.recordHistory();
    });

    this.mapFcToggleBtn.addEventListener('click', () => {
      uisfx.play('select');
      this.showMapFc = !this.showMapFc;
      // Re-enabling retries a request that failed or was dropped.
      if (this.showMapFc && this.mapFcStatsKey !== this.currentMapFcKey()) this.mapFcRequestKey = '';
      this.mapFcToggleBtn.classList.toggle('active', this.showMapFc);
      this.mapFcToggleBtn.setAttribute('aria-pressed', this.showMapFc ? 'true' : 'false');
      this.ensureMapFcLoaded();
      this.recordHistory();
      this.draw();
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-phase-color]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const rawMode = btn.dataset.phaseColor;
        const mode: AnalysisPhaseColorMode =
          rawMode === 'phase' ? 'phase' : rawMode === 'fion' ? 'fion' : 'metallicity';
        const changed = mode !== this.phaseColorMode;
        if (changed) {
          uisfx.play('select');
          // Reset custom vmin/vmax when switching between physical units (logZ vs f_ion)
          this.phaseVmin = null;
          this.phaseVmax = null;
        }
        this.phaseColorMode = mode;
        this.el.querySelectorAll<HTMLButtonElement>('[data-phase-color]').forEach((b) => {
          b.classList.toggle('active', b.dataset.phaseColor === mode);
        });
        this.syncPhaseStyleUi();
        if (mode === 'fion') {
          this.ensureCloudyLocusLoaded();
        }
        if (changed) {
          this.recordHistory();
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
      this.recordHistory();
      this.draw();
    });

    this.cloudyRatioToggleBtn.addEventListener('click', () => {
      uisfx.play('select');
      this.showCloudyRatio = !this.showCloudyRatio;
      this.syncCloudyToggleUi();
      if (this.showCloudyRatio) {
        this.ensureCloudyRatioLoaded();
      }
      this.recordHistory();
      this.draw();
    });

    this.cloudyModelSelect.addEventListener('change', () => {
      const nextModel = normalizeCloudyModelId(this.cloudyModelSelect.value);
      if (nextModel === this.selectedCloudyModel) return;
      uisfx.play('select');
      this.selectedCloudyModel = nextModel;
      this.syncCloudyToggleUi();
      this.syncMapPanel();
      this.ensureCloudyLocusLoaded();
      this.ensureCloudyRatioLoaded();
      this.ensureMapFcLoaded();
      this.recordHistory();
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
      if (this.destroyed || !e) return;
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
      if (this.destroyed) return;
      this.pendingRadialMoveEv = e;
      this.radialMoveScheduler.schedule();
    });
    this.radialCanvas.addEventListener('pointerleave', () => {
      if (this.destroyed) return;
      this.radialMoveScheduler.cancel();
      this.pendingRadialMoveEv = null;
      const hadHover =
        this.hoveredRadialIdx !== null ||
        this.hoveredFcBinIdx !== null ||
        this.hoveredLosIdx !== null ||
        this.hoveredAzPolarIdx !== null ||
        this.hoveredObsPoint !== null;
      this.hoveredRadialIdx = null;
      this.hoveredFcBinIdx = null;
      this.hoveredAzPolarIdx = null;
      this.hoveredObsPoint = null;
      const wasLos = this.hoveredLosIdx !== null;
      if (wasLos) {
        this.hoveredLosIdx = null;
        this.clearLosVelocityHighlight();
      }
      setElementCursor(this.radialCanvas, resolveAnalysisCursor({}));
      if (hadHover) {
        this.hideTooltip();
        this.draw(wasLos ? 'both' : 'radial');
      }
    });
    this.radialCanvas.addEventListener('click', (e) => {
      if (this.destroyed) return;
      if (this.analysisMode === 'azimuthal') {
        this.handleAzPolarClick(e);
      } else if (this.analysisMode === 'radial-phase') {
        this.handleRadialClick(e);
      }
    });

    this.phaseMoveScheduler = createRafScheduler(() => {
      const e = this.pendingPhaseMoveEv;
      this.pendingPhaseMoveEv = null;
      if (this.destroyed || !e) return;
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
      if (this.destroyed) return;
      this.pendingPhaseMoveEv = e;
      this.phaseMoveScheduler.schedule();
    });
    this.phaseCanvas.addEventListener('pointerleave', () => {
      if (this.destroyed) return;
      this.phaseMoveScheduler.cancel();
      this.pendingPhaseMoveEv = null;
      const hadHover =
        this.hoveredPhaseIdx !== null ||
        this.hoveredIonIonIdx !== null ||
        this.hoveredLosIdx !== null ||
        this.hoveredAzBinIdx !== null ||
        this.hoveredObsPoint !== null;
      this.hoveredPhaseIdx = null;
      this.hoveredIonIonIdx = null;
      this.hoveredAzBinIdx = null;
      this.hoveredObsPoint = null;
      const wasLos = this.hoveredLosIdx !== null;
      if (wasLos) {
        this.hoveredLosIdx = null;
        this.clearLosVelocityHighlight();
      }
      this.clearPhaseVelocityHighlight();
      setElementCursor(this.phaseCanvas, resolveAnalysisCursor({}));
      if (hadHover) {
        this.hideTooltip();
        this.draw(wasLos ? 'both' : 'phase');
      }
    });
    this.phaseCanvas.addEventListener('mouseleave', () => {
      if (this.destroyed) return;
      this.clearPhaseVelocityHighlight();
    });
    this.phaseCanvas.addEventListener('click', (e) => {
      if (this.destroyed) return;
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
    if (this.destroyed || !this.lastUpdate) return;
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
    const doneLoading = this.beginAnalysisLoading('cloudy-locus', 'Updating CLOUDY locus…');

    void fetchCloudyIonLocusCached(normIon, z, modelId, ctrl.signal)
      .then((slice) => {
        if (this.destroyed || ctrl.signal.aborted) return;
        if (this.activeCloudySliceKey !== reqKey) return;
        this.activeCloudySlice = slice;
        this.syncPhaseStyleUi();
        if (this.isVisible && this.needsCloudyLocus()) {
          this.draw();
        }
      })
      .catch(() => {
        // aborted or offline — fail silently without blocking phase diagram
      })
      .finally(() => {
        doneLoading();
      });
  }

  private ensureCloudyRatioLoaded(): void {
    if (this.destroyed || !this.showCloudyRatio || !this.lastUpdate) return;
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
    const doneLoading = this.beginAnalysisLoading('cloudy-ratio', 'Updating CLOUDY ratios…');

    void fetchCloudyIonRatioCached(normNum, normDen, z, modelId, ctrl.signal)
      .then((ratio) => {
        if (this.destroyed || ctrl.signal.aborted) return;
        if (this.activeCloudyRatioKey !== reqKey) return;
        this.activeCloudyRatio = ratio;
        if (this.isVisible && this.analysisMode === 'fc-ion' && this.showCloudyRatio) {
          this.draw();
        }
      })
      .catch(() => {
        // aborted or offline — fail silently without blocking Ion–Ion diagnostic
      })
      .finally(() => {
        doneLoading();
      });
  }

  private ensureDataLoaded(rayChanged = false): void {
    if (this.destroyed) return;
    const u = this.lastUpdate;
    if (!u) return;

    const obj = u.state.activeObject;
    const baseUrl = resolveHostedLibraryBaseUrl(obj);
    if (baseUrl && baseUrl !== this.activeCatalogBaseUrl) {
      this.activeCatalogBaseUrl = baseUrl;
      this.catalogAbort?.abort();
      const ctrl = new AbortController();
      this.catalogAbort = ctrl;
      const doneLoading = this.beginAnalysisLoading('catalog', 'Updating sightline catalog…');
      if (this.analysisRetryBarEl) this.analysisRetryBarEl.hidden = true;
      void fetchCatalogCached(baseUrl, ctrl.signal)
        .then((cat) => {
          if (this.destroyed || ctrl.signal.aborted) return;
          if (this.lastUpdate?.state?.activeObject?.id !== obj.id) return;
          this.activeCatalog = cat;
          this.rebuildRadialPoints();
          this.ensureCloudyLocusLoaded();
          this.ensureCloudyRatioLoaded();
          this.refreshObsCrossmatch();
          this.draw();
        })
        .catch(() => {
          if (this.destroyed || ctrl.signal.aborted) return;
          if (this.analysisRetryBarEl && this.analysisRetryMsgEl) {
            this.analysisRetryMsgEl.textContent = 'Catalog fetch failed — click Retry.';
            this.analysisRetryBarEl.hidden = false;
          }
        })
        .finally(() => {
          doneLoading();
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
    if (isLocal && (rayChanged || !this.phaseFromRustSamples || this.phaseFromLos || (!this.losFromSalsa && !this.externalLosSamples))) {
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
    return `${objId}|${this.selectedIon}|${this.selectedCloudyModel}|${this.fcThreshold.toFixed(1)}`;
  }

  /** Debounced fetch of pixel f_c(R) from the server's full-precision ion column map. */
  private ensureMapFcLoaded(): void {
    if (this.destroyed) return;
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
      if (this.destroyed) return;
      this.mapFcAbort?.abort();
      const ctrl = new AbortController();
      this.mapFcAbort = ctrl;
      const doneLoading = this.beginAnalysisLoading('map-fc', 'Computing column map f_c…');
      fetchColumnStats({
        ion: this.selectedIon,
        thresholds: [this.fcThreshold],
        model: this.selectedCloudyModel,
        signal: ctrl.signal,
      })
        .then((res) => {
          if (this.destroyed || ctrl.signal.aborted || this.mapFcRequestKey !== key) return;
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
        })
        .finally(() => {
          doneLoading();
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
    if (this.destroyed) return;
    const sig = this.buildRaySig(u);
    const geometry = computeRayCastGeometry({
      update: u,
      optimisticSid: this.optimisticSid,
      localSurveyCatalog: this.localSurveyCatalog,
      localSurveyObjectId: this.localSurveyObjectId,
    });
    const { originKpc: o, rayDir: d, rayLengthKpc: len } = geometry;
    const losRay: CastRayEnds = { p0: o, p1: [o[0] + d[0] * len, o[1] + d[1] * len, o[2] + d[2] * len] };
    const cachedPhase = raySamplesCache.get(sig);
    const cachedLos = losSamplesCache.get(sig);
    if (cachedPhase && cachedLos) {
      this.phaseParcels = cachedPhase;
      this.phaseFromRustSamples = true;
      if (!this.externalLosSamples) {
        this.losSamples = cachedLos;
        this.losRay = losRay;
        this.losFromSalsa = true;
      }
      this.syncLosToolbarMeta();
      this.draw();
      return;
    }

    this.samplesAbort?.abort();
    const ctrl = new AbortController();
    this.samplesAbort = ctrl;
    const doneLoading = this.beginAnalysisLoading('ray-samples', 'Sampling Voronoi sightline…');

    const requestPayload = buildRayCastRequestPayload(
      geometry,
      this.selectedCloudyModel,
      u.state.spectraControls,
    );

    try {
      const res = await fetch(`${API_BASE}/api/ray/cast`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: BINARY_ACCEPT },
        body: JSON.stringify(requestPayload),
        signal: ctrl.signal,
      });
      if (!res.ok || this.destroyed || ctrl.signal.aborted) return;
      const json = (await readPayload(res)) as {
        samples?: RawRayCellSample[];
        los_profile?: Array<{
          s_kpc: number;
          log_nh: number;
          log_t: number;
          log_z: number;
          v_los_kms: number;
        }>;
      };
      if (this.destroyed || ctrl.signal.aborted) return;

      const { phaseParcels: parsedPhase, losSamples: finalLos } =
        parseRustRayThermodynamicSamples(json.samples, geometry.halfLenKpc, json.los_profile);

      if ((parsedPhase.length > 0 || finalLos.length > 0) && !this.destroyed && !ctrl.signal.aborted) {
        if (parsedPhase.length > 0) {
          lruPut(raySamplesCache, sig, parsedPhase, 24);
          this.phaseParcels = parsedPhase;
          this.phaseFromRustSamples = true;
          this.phaseFromLos = false;
        }
        if (finalLos.length > 0) {
          lruPut(losSamplesCache, sig, finalLos, 24);
          if (!this.externalLosSamples) {
            this.losSamples = finalLos;
            this.losRay = losRay;
            this.losFromSalsa = true;
          }
        }
        this.syncLosToolbarMeta();
        this.emitDopplerRayProfile();
        this.draw();
      }
    } catch {
      // the plots stay empty and say so
    } finally {
      doneLoading();
    }
  }

  /** A hosted cast sends its gas only as the profile; a local file's cells replace it when they arrive. */
  private takePhaseFromLos(): void {
    if (this.phaseFromRustSamples && !this.phaseFromLos) return;
    this.phaseParcels = parseRustRayThermodynamicSamples(this.externalLosSamples ?? [], 0, undefined).phaseParcels;
    this.phaseFromLos = this.phaseParcels.length > 0;
    this.phaseFromRustSamples = this.phaseFromLos;
  }

  private rebuildPlotsData(): void {
    this.rebuildRadialPoints();
    this.takePhaseFromLos();
    this.rebuildLosProfile();
    this.syncLosToolbarMeta();
  }

  private syncLosToolbarMeta(): void {
    if (!this.losSourceBadgeEl || !this.losSourceTextEl || !this.losRayMetaEl) return;
    const meta = formatLosToolbarMeta({
      update: this.lastUpdate,
      losFromSalsa: this.losFromSalsa,
      analysisMode: this.analysisMode,
      losSampleCount: this.losSamples.length,
      radialPointCount: this.radialPoints.length,
      hasActiveCatalog: Boolean(this.activeCatalog && this.activeCatalog.entries.length > 0),
      localSurveyMeta: this.localSurveyMeta,
      localSurveyObjectId: this.localSurveyObjectId,
    });
    this.losSourceBadgeEl.classList.toggle('is-salsa', meta.isSalsa);
    this.losSourceTextEl.textContent = meta.sourceText;
    this.losRayMetaEl.textContent = meta.rayMetaText;
    if (meta.rayMetaTipTitle !== null && meta.rayMetaTip !== null) {
      this.losRayMetaEl.dataset.tipTitle = meta.rayMetaTipTitle;
      this.losRayMetaEl.dataset.tip = meta.rayMetaTip;
    } else {
      delete this.losRayMetaEl.dataset.tipTitle;
      delete this.losRayMetaEl.dataset.tip;
    }
    if (this.countPillEl && meta.countPillText !== null) {
      this.countPillEl.textContent = meta.countPillText;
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
    this.losSamples = [];
    this.losFromSalsa = false;
  }

  private getActiveSpectrumLogN(ionKey: AnalysisIonKey): number | null {
    const u = this.lastUpdate;
    if (!u) return null;
    const opt = ION_OPTION_MAP.get(ionKey);
    return resolveActiveSpectrumLogN(u.spectra, ionKey, opt?.ionId);
  }

  private rebuildRadialPoints(): void {
    const u = this.lastUpdate;
    if (!u) {
      this.radialPoints = [];
      return;
    }

    const { activeObject: obj, ray } = u.state;
    const ionKey = this.selectedIon;
    const ionOpt = ION_OPTION_MAP.get(ionKey);
    if (!ionOpt) {
      this.radialPoints = [];
      return;
    }
    const activeSid = this.optimisticSid ?? u.activeHosted?.sid ?? null;

    const built = buildRadialPointsSeries({
      activeObject: obj,
      ray,
      ionKey,
      activeSid,
      activeCatalog: this.activeCatalog,
      activeSpectrumLogN: this.getActiveSpectrumLogN(ionKey),
      deriveAzimuthDeg: deriveSightlineAzimuthDeg,
      orientationToIncDeg,
    });

    this.radialPoints = built.points;
    if (this.analysisMode !== 'los') {
      if (built.fromCatalog) {
        if (this.localSurveyMeta && this.localSurveyObjectId === obj.id) {
          const ms = this.localSurveyMeta.elapsedMs;
          const timeStr = ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(2)}s`;
          this.countPillEl.textContent = `${this.localSurveyMeta.nRays} rays (${timeStr})`;
        } else {
          this.countPillEl.textContent = `${built.points.length} sightlines`;
        }
      } else {
        this.countPillEl.textContent = 'This ray only';
      }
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
    if (this.destroyed) return;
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
    const doneLoading = this.beginAnalysisLoading('azimuthal', 'Verifying azimuthal profile…');
    void fetchAzimuthalProfile({
      az_deg: azDeg,
      log_n: logN,
      threshold: thresh,
      n_bins: 6,
      signal: ctrl.signal,
    })
      .then((res) => {
        if (this.destroyed || ctrl.signal.aborted || this.azimuthalResultKey !== key) return;
        this.azimuthalResult = res;
        if (this.isVisible && this.analysisMode === 'azimuthal') {
          this.draw();
        }
      })
      .catch(() => {
        // Offline or aborted; synchronous local mirror already rendered cleanly
      })
      .finally(() => {
        doneLoading();
      });
  }

  private rebuildIonIonPoints(): void {
    const u = this.lastUpdate;
    if (!u) {
      this.ionIonPoints = [];
      return;
    }

    const ionX = this.selectedIonX;
    const ionY = this.selectedIon;
    const ionOptX = ION_OPTION_MAP.get(ionX);
    const ionOptY = ION_OPTION_MAP.get(ionY);
    if (!ionOptX || !ionOptY) {
      this.ionIonPoints = [];
      return;
    }
    this.ionIonPoints = buildIonIonPointsSeries({
      activeObject: u.state.activeObject,
      ray: u.state.ray,
      ionX,
      ionY,
      activeSid: this.optimisticSid ?? u.activeHosted?.sid ?? null,
      activeCatalog: this.activeCatalog,
      radialPoints: this.radialPoints,
      activeSpectrumLogNX: this.getActiveSpectrumLogN(ionX),
      activeSpectrumLogNY: this.getActiveSpectrumLogN(ionY),
      deriveAzimuthDeg: deriveSightlineAzimuthDeg,
      orientationToIncDeg,
    });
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
    return computeCoveringFractionBinsPure(pts, thresh);
  }

  private buildRefRadialPoints(
    ref: PinnedComparisonRef,
    ionKey: AnalysisIonKey,
    targetUnit: CosmicObject['unit'],
  ): RadialSightlinePoint[] {
    return buildRefRadialPointsSeries(
      ref,
      ionKey,
      targetUnit,
      orientationToIncDeg,
    );
  }

  private computeRunningIqrProfile(
    pts: RadialSightlinePoint[],
  ): Array<{ b: number; p25: number; med: number; p75: number }> {
    return computeRunningIqrProfilePure(pts);
  }

  private computeRunningProfile(
    pts: RadialSightlinePoint[],
  ): Array<{ b: number; p16: number; med: number; p84: number }> {
    return computeRunningProfilePure(pts);
  }

  private getPhaseBounds(scale: ScaleId): { xMin: number; xMax: number; yMin: number; yMax: number } {
    return getPhaseBoundsForScale(scale);
  }

  private draw(target: 'both' | 'radial' | 'phase' = 'both'): void {
    if (this.destroyed) return;
    const u = this.lastUpdate;
    if (!u || !this.isVisible || this.analysisMode === 'map') return;

    const st = u.state;
    const pal = readAnalysisPalette(st.theme === 'light');
    const isFc = this.analysisMode === 'fc-ion';
    const isLos = this.analysisMode === 'los';
    const isAz = this.analysisMode === 'azimuthal';

    const dpr = getCappedDpr();

    if (target === 'both' || target === 'radial') {
      if (this.radialCssW <= 0 || this.radialCssH <= 0) {
        this.radialCssW = this.radialCanvas.clientWidth;
        this.radialCssH = this.radialCanvas.clientHeight;
      }
      const rw = this.radialCssW;
      const rh = this.radialCssH;
      const rCtx = this.radialCtx;
      if (rCtx && rw > 0 && rh > 0) {
        this.syncCanvasBackingStore(this.radialCanvas, rCtx, rw, rh, dpr);
        rCtx.save();
        rCtx.clearRect(0, 0, rw, rh);
        rCtx.fillStyle = pal.cardBg;
        rCtx.fillRect(0, 0, rw, rh);
        rCtx.textBaseline = 'alphabetic';
        rCtx.textAlign = 'left';
        if (isAz) {
          this.azPolarCache = this.drawAzimuthalPolarMap(
            rCtx,
            { x: 0, y: 0, w: rw, h: rh },
            pal,
            st,
            false,
            false,
          );
        } else if (isLos) {
          this.losStateCache = this.drawLosPhysicalState(
            rCtx,
            { x: 0, y: 0, w: rw, h: rh },
            pal,
            st,
            false,
            false,
          );
        } else if (isFc) {
          this.fcCache = this.drawCoveringFraction(
            rCtx,
            { x: 0, y: 0, w: rw, h: rh },
            pal,
            st,
            false,
            false,
          );
        } else {
          this.radialCache = this.drawRadialProfile(
            rCtx,
            { x: 0, y: 0, w: rw, h: rh },
            pal,
            st,
            false,
            false,
          );
        }
        rCtx.restore();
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
      const pCtx = this.phaseCtx;
      if (pCtx && pw > 0 && ph > 0) {
        this.syncCanvasBackingStore(this.phaseCanvas, pCtx, pw, ph, dpr);
        pCtx.save();
        pCtx.clearRect(0, 0, pw, ph);
        pCtx.fillStyle = pal.cardBg;
        pCtx.fillRect(0, 0, pw, ph);
        pCtx.textBaseline = 'alphabetic';
        pCtx.textAlign = 'left';
        if (isAz) {
          this.azProfileCache = this.drawAzimuthalBimodalityProfile(
            pCtx,
            { x: 0, y: 0, w: pw, h: ph },
            pal,
            st,
            false,
            false,
          );
        } else if (isLos) {
          this.losKinCache = this.drawLosKinematics(
            pCtx,
            { x: 0, y: 0, w: pw, h: ph },
            pal,
            st,
            false,
            false,
          );
        } else if (isFc) {
          this.ionIonCache = this.drawIonIonDiagnostic(
            pCtx,
            { x: 0, y: 0, w: pw, h: ph },
            pal,
            st,
            false,
            false,
          );
        } else {
          this.phaseCache = this.drawPhaseDiagram(
            pCtx,
            { x: 0, y: 0, w: pw, h: ph },
            pal,
            st,
            false,
            false,
          );
        }
        pCtx.restore();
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
      const ionOpt = ION_OPTION_MAP.get(this.selectedIon) ?? ANALYSIS_IONS[0];
      const ionXOpt = ION_OPTION_MAP.get(this.selectedIonX) ?? ANALYSIS_IONS[0];
      const activePt = this.radialPoints.find((p) => p.isActive);
      const bounds = getPhysicalRayBounds(st.activeObject);
      const bPhys = Math.max(0, Math.min(bounds.maxImpact, st.ray.impactB * bounds.halfBox));
      const losSrcLabel = this.losFromSalsa
        ? 'Simulation LOS Trace'
        : 'Multiphase Sightline Profile';
      const activeTxt = isLos
        ? `   ${u.activeHosted?.sid ? `${u.activeHosted.sid} ` : ''}(b = ${formatPhysicalLength(bPhys, bounds.unit, true)})`
        : activePt && Number.isFinite(activePt.logN)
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
    const { cache, obsRadialHits } = renderRadialProfile({
      ctx,
      card,
      pal,
      st,
      isExport,
      drawCardFrame,
      selectedIon: this.selectedIon,
      radialPoints: this.radialPoints,
      hoveredRadialIdx: this.hoveredRadialIdx,
      activeCatalog: this.activeCatalog,
      pinnedRef: this.pinnedRef,
      compareMode: this.compareMode,
      blinkSide: this.blinkSide,
      activeObsSurvey: this.activeObsSurvey,
      activeObsSubSample: this.activeObsSubSample,
      obsPts: this.getActiveObsPoints('radial'),
      hoveredObsPoint: this.hoveredObsPoint,
      buildRefRadialPoints: (ref, ion, unit) => this.buildRefRadialPoints(ref, ion, unit),
      computeRunningProfile: (pts) => this.computeRunningProfile(pts),
      computeRunningIqrProfile: (pts) => this.computeRunningIqrProfile(pts),
      mapObsXToPhysB: (xv, xAlt, survey, obj, unit) =>
        this.mapObsXToPhysB(xv, xAlt, survey, obj, unit),
    });
    if (!isExport && obsRadialHits !== null) {
      this.obsRadialHits = obsRadialHits;
    }
    return cache;
  }

  private drawPhaseDiagram(
    ctx: CanvasRenderingContext2D,
    card: PlotRect,
    pal: AnalysisPalette,
    st: StudioState,
    isExport: boolean,
    drawCardFrame = true,
  ): PhasePlotCache {
    const isContinuous =
      this.phaseColorMode === 'metallicity' || this.phaseColorMode === 'fion';
    const { cache, cloudyBadge } = renderPhaseDiagram({
      ctx,
      card,
      pal,
      st,
      isExport,
      drawCardFrame,
      bounds: this.getPhaseBounds(st.activeObject.scale),
      selectedIon: this.selectedIon,
      phaseColorMode: this.phaseColorMode,
      phaseFromRustSamples: this.phaseFromRustSamples,
      // For continuous modes, render parcels & colorbar client-side with the selected
      // publication colormap LUT and interactive vmin/vmax bounds at 60 fps.
      phaseParcels: isContinuous ? [] : this.phaseParcels,
      hoveredPhaseIdx: this.hoveredPhaseIdx,
      showCloudyContours: this.showCloudyContours,
      activeCloudySlice: this.activeCloudySlice,
      activeCloudySliceKey: this.activeCloudySliceKey,
      selectedCloudyModel: this.selectedCloudyModel,
      cloudyModelSpecs: CLOUDY_MODEL_SPECS,
    });

    if (isContinuous) {
      const plot = cache.rect;
      const { mapX, mapY } = createPlotMappers(plot, cache.xMin, cache.xMax, cache.yMin, cache.yMax);
      const lut = getColormap2DLut(this.phaseColormap, this.phaseColormapInverted, 256);
      const [vmin, vmax] = this.getEffectivePhaseColorRange();
      const activeLocus = this.activeCloudySlice;
      const fIonKey = activeLocus?.ion ?? normalizeCloudyIonKey(this.selectedIon);

      const parcelValue = (parcel: PhaseParcelPoint): number =>
        this.phaseColorMode === 'fion'
          ? (sampleCloudyFion(activeLocus, parcel.logNh, parcel.logT) ?? 0)
          : parcel.logZ;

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

      ctx.save();
      ctx.beginPath();
      ctx.rect(plot.x + 1, plot.y + 1, plot.w - 2, plot.h - 2);
      ctx.clip();

      const screenPts: PhasePlotCache['screenPts'] = [];
      for (let i = 0; i < this.phaseParcels.length; i++) {
        const parcel = this.phaseParcels[i];
        const sx = mapX(parcel.logNh);
        const sy = mapY(parcel.logT);
        screenPts.push({ parcel, sx, sy });
        if (parcel.isComponent) continue;

        const isHov = !isExport && this.hoveredPhaseIdx === i;
        const isMatched = !hasPhaseSubset || Boolean(phaseMatchMask?.[i]);
        const col = samplePhaseLutColor(lut, parcelValue(parcel), vmin, vmax);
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
                ? 0.80
                : 0.86
              : pal.isLight
                ? 0.76
                : 0.82;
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

      for (let i = 0; i < screenPts.length; i++) {
        const { parcel, sx, sy } = screenPts[i];
        if (!parcel.isComponent) continue;
        const isHov = !isExport && this.hoveredPhaseIdx === i;
        const isMatched = !hasPhaseSubset || Boolean(phaseMatchMask?.[i]);
        const col = samplePhaseLutColor(lut, parcelValue(parcel), vmin, vmax);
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
      ctx.restore();

      cache.screenPts = screenPts;

      // Repaint the vertical colorbar with the active publication colormap LUT & [vmin, vmax] ticks
      if (card.w >= 320) {
        const cbX = plot.x + plot.w + 9;
        const cbW = 8;
        const clearX = plot.x + plot.w + 2;
        const clearW = Math.max(0, card.x + card.w - clearX - 2);
        if (clearW > 0) {
          ctx.save();
          ctx.fillStyle = pal.cardBg;
          ctx.fillRect(clearX, plot.y - 2, clearW, plot.h + 4);
          ctx.restore();
        }
        const rangeSpan = Math.abs(vmax - vmin);
        const fmtBound = (v: number): string => {
          if (this.phaseColorMode === 'fion') {
            if (rangeSpan < 0.005) return v.toExponential(1);
            if (rangeSpan < 0.05) return v.toFixed(3);
            return v.toFixed(2);
          }
          const digits = rangeSpan < 0.2 ? 2 : 1;
          return `${v > 0 ? '+' : ''}${v.toFixed(digits)}`;
        };
        const vmid = 0.5 * (vmin + vmax);
        if (this.phaseColorMode === 'fion') {
          const cbY = plot.y + 18;
          const cbH = Math.max(24, plot.h - 22);
          const labels = [
            { text: fmtBound(vmax), y: cbY + 5 },
            ...(cbH >= 44 ? [{ text: fmtBound(vmid), y: cbY + cbH * 0.5 }] : []),
            { text: fmtBound(vmin), y: cbY + cbH - 5 },
          ];
          drawVerticalColorbar(ctx, {
            x: cbX,
            y: cbY,
            w: cbW,
            h: cbH,
            mode: 'gradient',
            steps: 12,
            colorAt: (frac) => samplePhaseLutColor(lut, frac, 0, 1),
            borderColor: pal.borderHairline,
            title: {
              text: `f(${fIonKey})`,
              x: cbX,
              y: plot.y + 2,
              maxWidth: Math.max(36, card.x + card.w - cbX - 4),
              color: pal.textSecondary,
            },
            labels,
            labelFont: `500 11px ${UI_MONO}`,
            labelColor: pal.textMuted,
          });
        } else {
          const cbY = plot.y + 4;
          const cbH = Math.max(24, plot.h - 8);
          drawVerticalColorbar(ctx, {
            x: cbX,
            y: cbY,
            w: cbW,
            h: cbH,
            mode: 'gradient',
            steps: 12,
            colorAt: (frac) => samplePhaseLutColor(lut, frac, 0, 1),
            borderColor: pal.borderHairline,
            labels: [
              { text: fmtBound(vmax), y: cbY + 5 },
              { text: fmtBound(vmid), y: cbY + cbH * 0.5 },
              { text: fmtBound(vmin), y: cbY + cbH - 5 },
            ],
            labelFont: `500 11.5px ${UI_MONO}`,
            labelColor: pal.textMuted,
          });
        }
      }
    }

    if (!isExport && cloudyBadge) {
      this.phaseCanvas.dataset.activeCloudyModel = cloudyBadge.modelId;
      this.phaseCanvas.dataset.cloudyBadgeLabel = cloudyBadge.label;
    }
    if (!isExport) {
      this.phaseCanvas.dataset.phaseColormap = this.phaseColormapInverted
        ? `${this.phaseColormap}_r`
        : this.phaseColormap;
    }
    return cache;
  }

  private drawCoveringFraction(
    ctx: CanvasRenderingContext2D,
    card: PlotRect,
    pal: AnalysisPalette,
    st: StudioState,
    isExport: boolean,
    drawCardFrame = true,
  ): CoveringFractionPlotCache {
    const { cache, obsFcHits } = renderCoveringFraction({
      ctx,
      card,
      pal,
      st,
      isExport,
      drawCardFrame,
      selectedIon: this.selectedIon,
      fcThreshold: this.fcThreshold,
      radialPoints: this.radialPoints,
      hoveredFcBinIdx: this.hoveredFcBinIdx,
      activeCatalog: this.activeCatalog,
      pinnedRef: this.pinnedRef,
      compareMode: this.compareMode,
      blinkSide: this.blinkSide,
      activeObsSurvey: this.activeObsSurvey,
      obsFcPts: this.activeObsSurvey ? this.getActiveObsPoints('fc') : [],
      hoveredObsPoint: this.hoveredObsPoint,
      mapFcCurve: this.getMapFcCurve(),
      buildRefRadialPoints: (ref, ion, unit) => this.buildRefRadialPoints(ref, ion, unit),
      computeCoveringFractionBins: (pts, thresh) => this.computeCoveringFractionBins(pts, thresh),
      mapObsXToPhysB: (xv, xAlt, survey, obj, unit) =>
        this.mapObsXToPhysB(xv, xAlt, survey, obj, unit),
    });
    if (!isExport && obsFcHits !== null) {
      this.obsFcHits = obsFcHits;
    }
    return cache;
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
    const ionXOpt = ION_OPTION_MAP.get(this.selectedIonX) ?? ANALYSIS_IONS[0];
    const ionYOpt = ION_OPTION_MAP.get(this.selectedIon) ?? ANALYSIS_IONS[0];

    if (drawCardFrame) {
      drawAnalysisCardFrame(ctx, card, pal);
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
    const { xMin, xMax, yMin, yMax, bMin, bMax } = computeIonIonAxisBounds(
      this.ionIonPoints,
      bounds.maxImpact,
    );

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

    drawPlotGridAndFrame(ctx, plot, pal, xTicks, yTicks, mapX, mapY);

    // Clipped plot interior
    ctx.save();
    ctx.beginPath();
    ctx.rect(plot.x + 1, plot.y + 1, plot.w - 2, plot.h - 2);
    ctx.clip();

    // Diagonal constant-ratio guide lines: y = x + offset (prioritizing 0.1×, 1×, 10× + visible decades)
    const guideSegments = computeIonRatioGuideLines(xMin, xMax, yMin, yMax, plot, mapX, mapY);
    const ratioLabels: Array<{ text: string; x: number; y: number; isPrimary: boolean }> = [];
    ctx.save();
    for (const seg of guideSegments) {
      ctx.strokeStyle = seg.isUnity
        ? pal.borderStrong
        : seg.isPrimary
          ? pal.contourStroke
          : pal.isobarStroke;
      ctx.lineWidth = seg.isUnity ? 1.25 : seg.isPrimary ? 0.95 : 0.8;
      ctx.setLineDash(seg.isUnity ? [5, 4] : [3, 4]);
      ctx.beginPath();
      ctx.moveTo(mapX(seg.xStart), mapY(seg.yStart));
      ctx.lineTo(mapX(seg.xEnd), mapY(seg.yEnd));
      ctx.stroke();

      if (seg.label) {
        ratioLabels.push(seg.label);
      }
    }
    ctx.setLineDash([]);
    ctx.restore();

    // CLOUDY c17.03 theoretical CIE (amber/coral) and PIE (teal/cyan) diagonal ratio bands behind scatter
    const cloudyRatio = resolveActiveCloudyRatioBand(
      this.showCloudyRatio,
      this.selectedIon,
      this.selectedIonX,
      this.activeCloudyRatio,
    );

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
    const dotRadius = computeIonIonDotRadius(this.ionIonPoints.length);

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
      ctx.font = `600 11.5px ${UI_MONO}`;
      activeTagRect = computeActiveIonTagRect(
        sx,
        sy,
        item.logRatio,
        plot,
        (tag) => ctx.measureText(tag).width,
      ).rect;
    }

    const cloudyBadgeLayout = cloudyRatio
      ? computeCloudyRatioBadgeLayout({
          cloudyRatio,
          selectedCloudyModel: this.selectedCloudyModel,
          plot,
          screenPts,
          activeTagRect,
          showFcThreshLine,
          fcThreshY,
          isExport,
          measureHeaderWidth: (text) => {
            ctx.font = `600 11px ${UI_MONO}`;
            return ctx.measureText(text).width;
          },
          measureRow2TextWidth: (text) => {
            ctx.font = `600 11.5px ${UI_MONO}`;
            return ctx.measureText(text).width;
          },
        })
      : null;

    if (cloudyBadgeLayout && !isExport) {
      this.phaseCanvas.dataset.activeCloudyModel = cloudyBadgeLayout.modelSpec.id;
      this.phaseCanvas.dataset.cloudyBadgeLabel = cloudyBadgeLayout.headerText;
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
        if (cloudyBadgeLayout && isRatioLabelCollidingWithBadge(lbl, cloudyBadgeLayout.rect)) {
          continue;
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

      const safeLogRatio = Number.isFinite(item.logRatio) ? item.logRatio : 0;
      const sign = safeLogRatio >= 0 ? '+' : '';
      const tag = `log Y/X ${sign}${safeLogRatio.toFixed(2)}`;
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
      drawVerticalColorbar(ctx, {
        x: cbX,
        y: cbY,
        w: cbW,
        h: cbH,
        mode: 'gradient',
        steps: 8,
        colorAt: (frac) => impactParamColor(frac, pal.isLight),
        borderColor: pal.borderHairline,
        labels: [
          { text: formatTickValue(bMax), y: cbY + 5 },
          { text: formatTickValue(bMax * 0.5), y: cbY + cbH * 0.5 },
          { text: '0', y: cbY + cbH - 5 },
        ],
        labelFont: `500 11.5px ${UI_MONO}`,
        labelColor: pal.textMuted,
      });
    }

    // X-axis & Y-axis ticks & titles
    drawXAxisTicksAndLabel(ctx, plot, pal, xTicks, mapX, `log₁₀ N(${ionXOpt.key})  [cm⁻²]`, {
      useMathLabel: false,
    });
    drawYAxisTicksAndLabel(ctx, plot, card, pal, yTicks, mapY, `log₁₀ N(${ionYOpt.key})  [cm⁻²]`, {
      useMathLabel: false,
    });

    return { rect: plot, xMin, xMax, yMin, yMax, bMin, bMax, unit: bounds.unit, screenPts };
  }

  private getLosPathBounds(): { sMin: number; sMax: number } {
    return computeLosPathBounds(this.losSamples, this.lastUpdate?.state.activeObject ?? null);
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
      drawAnalysisCardFrame(ctx, card, pal);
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
    const { nhMin, nhMax, tMin, tMax } = computeLosStateAxisRanges(this.losSamples);

    const mapX = (s: number) => plot.x + ((s - sMin) / Math.max(1e-9, sMax - sMin)) * plot.w;
    const mapNh = (v: number) => plot.y + (1 - (v - nhMin) / Math.max(1e-9, nhMax - nhMin)) * plot.h;
    const mapT = (v: number) => plot.y + (1 - (v - tMin) / Math.max(1e-9, tMax - tMin)) * plot.h;

    // Header title + non-overlapping dual-curve inline legend
    const rightEdge = card.x + card.w - 12;

    ctx.font = `500 11.5px ${UI_MONO}`;
    const nhLeg = '━ log₁₀ n_H';
    const tLeg = '━ log₁₀ T';
    const wNhLeg = measureMathText(ctx, nhLeg).width;
    const wTLeg = measureMathText(ctx, tLeg).width;
    const legendW = wNhLeg + 12 + wTLeg;

    const { chosenTitle, showLegend } = resolveLosStateHeaderLayout({
      losFromSalsa: this.losFromSalsa,
      plotX: plot.x,
      rightEdge,
      legendW,
      measureTitleWidth: (title) => {
        ctx.font = `600 13.5px ${UI_SANS}`;
        return ctx.measureText(title).width;
      },
    });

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

    drawPlotGridAndFrame(ctx, plot, pal, xTicks, nhTicks, mapX, mapNh);

    // Clipped plot interior
    ctx.save();
    ctx.beginPath();
    ctx.rect(plot.x + 1, plot.y + 1, plot.w - 2, plot.h - 2);
    ctx.clip();

    // Subtle horizontal temperature reference bands: T = 10^4 K (Cool) and 10^5.5 K (Warm-Hot)
    const tempBands = getLosTemperatureReferenceBands(pal);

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
        drawDashedRefLineWithLabel(ctx, {
          orientation: 'horizontal',
          coord: yMid,
          plot,
          strokeStyle: band.stroke,
          lineWidth: 0.9,
          dash: [4, 4],
          label: {
            text: band.label,
            x: plot.x + plot.w - 6,
            y: yMid - 2,
            align: 'right',
            baseline: 'bottom',
            textColor: band.text,
            haloColor: pal.cardBg,
            haloWidth: 2.6,
            font: `600 10.5px ${UI_MONO}`,
          },
        });
      }
    }

    // Vertical s = 0 closest-approach dashed marker
    if (sMin < 0 && sMax > 0) {
      const sx0 = Math.round(mapX(0)) + 0.5;
      const bTag = formatLosClosestApproachTag(
        st.activeObject,
        st.ray.impactB,
        this.lastUpdate?.activeHosted?.bKpc,
      );
      const flipLeft = sx0 + 130 > plot.x + plot.w;
      drawDashedRefLineWithLabel(ctx, {
        orientation: 'vertical',
        coord: sx0,
        plot,
        strokeStyle: pal.losRefLine,
        lineWidth: 1.1,
        dash: [4, 3],
        label: {
          text: bTag,
          x: sx0 + (flipLeft ? -6 : 6),
          y: plot.y + 5,
          align: flipLeft ? 'right' : 'left',
          baseline: 'top',
          textColor: pal.losRefText,
          haloColor: pal.cardBg,
          haloWidth: 3,
          font: `600 11px ${UI_MONO}`,
        },
      });
    }

    const screenPts: LosStatePlotCache['screenPts'] = [];
    if (this.losSamples.length === 0) drawPlotNote(ctx, plot, pal);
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
      drawVerticalHoverCrosshair(ctx, {
        x: h.sx,
        plot,
        lineColor: pal.losCrosshair,
        cardBg: pal.cardBg,
        dots: [
          { y: h.syNh, fill: pal.losNhLine },
          { y: h.syT, fill: pal.losTLine },
        ],
      });
    }

    ctx.restore(); // end LOS state clip

    // X-axis, Left Y-axis (log10 n_H), and Right Y-axis (log10 T)
    drawXAxisTicksAndLabel(ctx, plot, pal, xTicks, mapX, 'Path Length  s  [kpc]', {
      useMathLabel: false,
    });
    drawYAxisTicksAndLabel(ctx, plot, card, pal, nhTicks, mapNh, 'log₁₀ n_{H}  [cm⁻³]', {
      side: 'left',
      tickFont: `600 11.5px ${UI_MONO}`,
      tickColor: pal.losNhText,
      labelFont: `600 12px ${UI_SANS}`,
      labelColor: pal.losNhText,
      labelSize: 12,
      labelWeight: 600,
      titleX: card.x + 15,
    });
    drawYAxisTicksAndLabel(ctx, plot, card, pal, tTicks, mapT, 'log₁₀ T  [K]', {
      side: 'right',
      useMathLabel: false,
      tickFont: `600 11.5px ${UI_MONO}`,
      tickColor: pal.losTText,
      labelFont: `600 12px ${UI_SANS}`,
      labelColor: pal.losTText,
      titleX: card.x + card.w - 14,
    });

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
      drawAnalysisCardFrame(ctx, card, pal);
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
    const { vMin, vMax } = computeLosVelocityBounds(this.losSamples, st.spectraControls.velWindow);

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

    drawPlotGridAndFrame(ctx, plot, pal, xTicks, yTicks, mapX, mapV);

    // Clipped plot interior
    ctx.save();
    ctx.beginPath();
    ctx.rect(plot.x + 1, plot.y + 1, plot.w - 2, plot.h - 2);
    ctx.clip();

    // Horizontal v = 0 km/s systemic reference line
    const yZero = Math.round(mapV(0)) + 0.5;
    if (yZero > plot.y + 3 && yZero < plot.y + plot.h - 3) {
      drawDashedRefLineWithLabel(ctx, {
        orientation: 'horizontal',
        coord: yZero,
        plot,
        strokeStyle: pal.losRefLine,
        lineWidth: 1.15,
        dash: [5, 4],
        label: {
          text: 'v = 0 km/s',
          x: plot.x + plot.w - 6,
          y: yZero - 3,
          align: 'right',
          baseline: 'bottom',
          textColor: pal.losRefText,
          haloColor: pal.cardBg,
          haloWidth: 2.6,
          font: `600 10.5px ${UI_MONO}`,
        },
      });
    }

    // Vertical s = 0 closest-approach dashed marker (aligned with top canvas)
    if (sMin < 0 && sMax > 0) {
      drawDashedRefLineWithLabel(ctx, {
        orientation: 'vertical',
        coord: Math.round(mapX(0)) + 0.5,
        plot,
        strokeStyle: pal.losRefLine,
        lineWidth: 1.1,
        dash: [4, 3],
      });
    }

    const screenPts: LosKinPlotCache['screenPts'] = [];
    if (this.losSamples.length === 0) drawPlotNote(ctx, plot, pal);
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
      drawVerticalHoverCrosshair(ctx, {
        x: h.sx,
        plot,
        lineColor: pal.losCrosshair,
        cardBg: pal.cardBg,
        dots: [
          {
            y: h.syV,
            fill: metallicityColor(h.sample.log_z, pal.isLight),
            outerRingColor: pal.goldBright,
            outerRingRadius: 7.2,
          },
        ],
      });
    }

    // Subtle interactive hint when uncluttered
    drawPlotHint(ctx, plot, pal, 'Hover along sightline to pulse matching 3D gas parcel', { isExport });

    ctx.restore(); // end kinematics clip

    // Metallicity Colorbar in the right gutter
    const cbX = plot.x + plot.w + 10;
    const cbW = 8;
    const cbY = plot.y + 4;
    const cbH = Math.max(24, plot.h - 8);
    drawVerticalColorbar(ctx, {
      x: cbX,
      y: cbY,
      w: cbW,
      h: cbH,
      mode: 'gradient',
      steps: 8,
      colorAt: (frac) => metallicityColor(-2.5 + frac * 2.8, pal.isLight),
      borderColor: pal.borderHairline,
      labels: [
        { text: '+0.3', y: cbY + 5 },
        { text: '-1.1', y: cbY + cbH * 0.5 },
        { text: '-2.5', y: cbY + cbH - 5 },
      ],
      labelFont: `500 11px ${UI_MONO}`,
      labelColor: pal.textMuted,
    });

    // X-axis & Left Y-axis ticks & titles
    drawXAxisTicksAndLabel(ctx, plot, pal, xTicks, mapX, 'Path Length  s  [kpc]');
    drawYAxisTicksAndLabel(ctx, plot, card, pal, yTicks, mapV, 'v_los  [km s⁻¹]', {
      titleX: card.x + 15,
    });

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
    return renderAzimuthalPolarMap({
      ctx,
      card,
      pal,
      st,
      isExport,
      drawCardFrame,
      selectedIon: this.selectedIon,
      radialPoints: this.radialPoints,
      hoveredAzPolarIdx: this.hoveredAzPolarIdx,
    });
  }

  private drawAzimuthalBimodalityProfile(
    ctx: CanvasRenderingContext2D,
    card: PlotRect,
    pal: AnalysisPalette,
    st: StudioState,
    isExport: boolean,
    drawCardFrame = true,
  ): AzimuthalProfilePlotCache {
    const { cache, obsAzHits } = renderAzimuthalBimodalityProfile({
      ctx,
      card,
      pal,
      st,
      isExport,
      drawCardFrame,
      selectedIon: this.selectedIon,
      fcThreshold: this.fcThreshold,
      radialPoints: this.radialPoints,
      srcPts: this.getAzimuthalSourcePoints(),
      result: this.getOrComputeAzimuthalProfile(),
      hoveredAzBinIdx: this.hoveredAzBinIdx,
      activeObsSurvey: this.activeObsSurvey,
      obsAzPts: this.activeObsSurvey ? this.getActiveObsPoints('azimuthal') : [],
      hoveredObsPoint: this.hoveredObsPoint,
    });
    if (!isExport && obsAzHits !== null) {
      this.obsAzHits = obsAzHits;
    }
    return cache;
  }

  private findNearestAzPolar(x: number, y: number, maxRadius = 16): number | null {
    if (!this.azPolarCache) return null;
    return findNearestScreenPoint(this.azPolarCache.screenPts, x, y, maxRadius);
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
      setElementCursor(this.radialCanvas, resolveAnalysisCursor({ hoveringClickable: true }));

      this.showTooltip(
        this.radialCanvas,
        hit.sx,
        hit.sy,
        formatAzimuthalPolarTooltip({
          pt,
          phiDeg: hit.phiDeg,
          unit: this.azPolarCache.unit,
          selectedIon: this.selectedIon,
        }),
        this.azPolarCache.card,
      );
      if (changed) this.draw();
      return;
    }

    if (this.hoveredAzPolarIdx !== null) {
      this.hoveredAzPolarIdx = null;
      this.hideTooltip();
      this.draw();
    }
    const azCard = this.azPolarCache?.card;
    const inAzPlot = Boolean(
      azCard && x >= azCard.x && x <= azCard.x + azCard.w && y >= azCard.y && y <= azCard.y + azCard.h,
    );
    setElementCursor(this.radialCanvas, resolveAnalysisCursor({ inPlot: inAzPlot }));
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
      this.showTooltip(
        this.radialCanvas,
        hit.sx,
        hit.sy,
        formatAzimuthalPolarTooltip({
          pt,
          phiDeg: hit.phiDeg,
          unit: this.azPolarCache.unit,
          selectedIon: this.selectedIon,
          isClickConfirmation: true,
        }),
        this.azPolarCache.card,
      );
    }
    this.draw();
    this.callbacks.onSelectSightline(pt);
  }

  private findNearestAzBin(x: number, y: number): number | null {
    const cache = this.azProfileCache;
    if (!cache) return null;
    return findNearestAzBinIndex(cache.bins, cache.topRect, cache.botRect, x, y);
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
      setElementCursor(this.phaseCanvas, resolveAnalysisCursor({ hoveringInfo: true }));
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
      setElementCursor(this.phaseCanvas, resolveAnalysisCursor({ inPlot: true }));

      const anchorY = hit.syMed ?? hit.syFc;
      this.showTooltip(
        this.phaseCanvas,
        hit.sxMid,
        anchorY,
        formatAzimuthalBinTooltip(b),
        this.azProfileCache.card,
      );
      if (changed) this.draw();
      return;
    }

    if (this.hoveredAzBinIdx !== null || this.hoveredObsPoint !== null) {
      this.hoveredAzBinIdx = null;
      this.hoveredObsPoint = null;
      setElementCursor(this.phaseCanvas, resolveAnalysisCursor({}));
      this.hideTooltip();
      this.draw();
    }
  }

  private findNearestRadial(x: number, y: number, maxRadius = 14): number | null {
    const rc = this.radialCache;
    if (!rc) return null;
    return findNearestScreenPoint(rc.screenPts, x, y, maxRadius, rc.rect, 10);
  }

  private findNearestPhase(x: number, y: number, maxRadius = 12): number | null {
    const pc = this.phaseCache;
    if (!pc) return null;
    return findNearestPhasePoint(pc.screenPts, x, y, maxRadius, pc.rect);
  }

  private findNearestFcBin(x: number, y: number): number | null {
    const fc = this.fcCache;
    if (!fc) return null;
    return findNearestFcBinIndex(fc.bins, fc.rect, x, y);
  }

  private findNearestIonIon(x: number, y: number, maxRadius = 16): number | null {
    const ic = this.ionIonCache;
    if (!ic) return null;
    return findNearestScreenPoint(ic.screenPts, x, y, maxRadius, ic.rect, 10);
  }

  private findNearestLosIndex(canvasEl: HTMLCanvasElement, x: number, y: number): number | null {
    const isTop = canvasEl === this.radialCanvas;
    const cache = isTop ? this.losStateCache : this.losKinCache;
    if (!cache) return null;
    return findNearestLosSampleIndex(cache.screenPts, cache.rect, x, y);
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
      setElementCursor(canvasEl, resolveAnalysisCursor({ inPlot: true }));

      const isTop = canvasEl === this.radialCanvas;
      const sx = isTop
        ? (this.losStateCache?.screenPts[idx]?.sx ?? x)
        : (this.losKinCache?.screenPts[idx]?.sx ?? x);
      const sy = isTop
        ? (this.losStateCache?.screenPts[idx]?.syNh ?? y)
        : (this.losKinCache?.screenPts[idx]?.syV ?? y);

      const losPlotRect = isTop ? this.losStateCache?.rect : this.losKinCache?.rect;

      this.showTooltip(
        canvasEl,
        sx,
        sy,
        formatLosHoverTooltip(sample),
        losPlotRect,
      );
      this.emitLosVelocityHighlight(sample);
      if (changed) this.draw();
      return;
    }

    if (this.hoveredLosIdx !== null) {
      this.hoveredLosIdx = null;
      setElementCursor(canvasEl, resolveAnalysisCursor({}));
      this.hideTooltip();
      this.clearLosVelocityHighlight();
      this.draw();
    }
  }

  private emitLosVelocityHighlight(sample: LosProfileSample): void {
    const velWindow = this.lastUpdate?.state.spectraControls.velWindow ?? 500;
    const { sig, detail, eventDetail } = buildLosVelocityHighlight(
      sample,
      this.getLosPathBounds(),
      velWindow,
    );
    if (sig === this.lastLosHighlightSig) return;
    this.lastLosHighlightSig = sig;

    this.callbacks.onHighlightVelocity?.(detail);
    window.dispatchEvent(
      new CustomEvent('cgs:highlight-velocity', {
        detail: eventDetail,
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
      setElementCursor(this.radialCanvas, resolveAnalysisCursor({ hoveringInfo: true }));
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
      setElementCursor(this.radialCanvas, resolveAnalysisCursor({ inPlot: true }));

      this.showTooltip(
        this.radialCanvas,
        hit.sxMid,
        hit.syFc,
        formatCoveringFractionBinTooltip({
          binIndex: bIdx,
          bin,
          unit: this.fcCache.unit,
          fcThreshold: this.fcThreshold,
        }),
      );
      if (changed) this.draw();
      return;
    }

    if (this.hoveredFcBinIdx !== null || this.hoveredObsPoint !== null) {
      this.hoveredFcBinIdx = null;
      this.hoveredObsPoint = null;
      setElementCursor(this.radialCanvas, resolveAnalysisCursor({}));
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
      const changed = this.hoveredIonIonIdx !== idx || this.hoveredFcBinIdx !== null;
      this.hoveredIonIonIdx = idx;
      this.hoveredFcBinIdx = null;
      setElementCursor(this.phaseCanvas, resolveAnalysisCursor({ hoveringClickable: true }));

      this.showTooltip(
        this.phaseCanvas,
        hit.sx,
        hit.sy,
        formatIonIonHoverTooltip({
          item: hit.item,
          unit: this.ionIonCache.unit,
          selectedIonX: this.selectedIonX,
          selectedIonY: this.selectedIon,
          showCloudyRatio: this.showCloudyRatio,
          activeCloudyRatio: this.activeCloudyRatio,
        }),
      );
      if (changed) this.draw();
      return;
    }

    if (this.hoveredIonIonIdx !== null) {
      this.hoveredIonIonIdx = null;
      this.hideTooltip();
      this.draw();
    }
    const iiRect = this.ionIonCache?.rect;
    const inIonIonPlot = Boolean(
      iiRect && x >= iiRect.x && x <= iiRect.x + iiRect.w && y >= iiRect.y && y <= iiRect.y + iiRect.h,
    );
    setElementCursor(this.phaseCanvas, resolveAnalysisCursor({ inPlot: inIonIonPlot }));
  }

  private handleIonIonClick(e: MouseEvent): void {
    const rect = this.phaseCanvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;

    const idx = this.findNearestIonIon(x, y, 22);
    if (idx === null || !this.ionIonCache) return;

    const hit = this.ionIonCache.screenPts[idx];
    const { pt } = hit.item;
    this.optimisticSid = pt.id;
    for (const p of this.radialPoints) {
      p.isActive = p.id === pt.id;
    }
    for (const item of this.ionIonPoints) {
      item.pt.isActive = item.pt.id === pt.id;
    }
    if (this.tooltipEl.classList.contains('visible')) {
      this.showTooltip(
        this.phaseCanvas,
        hit.sx,
        hit.sy,
        formatIonIonHoverTooltip({
          item: hit.item,
          unit: this.ionIonCache.unit,
          selectedIonX: this.selectedIonX,
          selectedIonY: this.selectedIon,
          isClickConfirmation: true,
        }),
      );
    }
    this.draw();
    this.callbacks.onSelectSightline(pt);
  }

  private getActiveObsPoints(kind: 'radial' | 'fc' | 'azimuthal'): ObsPoint[] {
    const survey = this.activeObsSurvey;
    if (!survey || !Array.isArray(survey.points)) return [];
    const ionKey = normalizeCloudyIonKey(this.selectedIon).toLowerCase();
    const wantSub = this.activeObsSubSample ? this.activeObsSubSample.toLowerCase() : null;
    const surveyIons = Array.isArray(survey.ions) ? survey.ions : [];
    const xUnitLow = typeof survey.x_unit === 'string' ? survey.x_unit.toLowerCase() : '';

    return survey.points.filter((pt) => {
      if (!pt || typeof pt !== 'object') return false;
      const ptIon = pt.ion ? pt.ion.toLowerCase() : null;
      const ionOk = !ptIon || ptIon === ionKey || (survey.is_custom && surveyIons.length <= 1);
      if (!ionOk) return false;

      const sub = (pt.sub_sample ?? '').toLowerCase();
      if (kind === 'fc') {
        return survey.domain === 'cgm_covering' || sub === 'fc';
      }
      if (kind === 'azimuthal') {
        return sub === 'azimuthal' || (survey.is_custom && xUnitLow === 'deg');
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
    return mapObsXToPhysBHelper(x, xAlt, survey, obj, unit, this.activeCatalog?.galaxy?.R200c_kpc);
  }

  private refreshObsCrossmatch(): void {
    if (this.destroyed) return;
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
    const xUnitLow = typeof survey.x_unit === 'string' ? survey.x_unit.toLowerCase() : '';
    const xIsRvir =
      xUnitLow.includes('r_vir') || xUnitLow.includes('r200') || xUnitLow.includes('rvir');

    let simX: number[] = [];
    let simY: number[] = [];
    let subSample: string | null = this.activeObsSubSample;
    let unitSuffix = 'dex';

    if (this.analysisMode === 'radial-phase') {
      const pts = this.radialPoints;
      for (const p of pts) {
        if (!Number.isFinite(p.bPhys) || !Number.isFinite(p.logN)) continue;
        const bKpc = p.bPhys * toKpc;
        simX.push(xIsRvir && r200Kpc > 0 ? bKpc / r200Kpc : bKpc);
        simY.push(p.logN);
      }
    } else if (this.analysisMode === 'fc-ion') {
      const { bins } = this.computeCoveringFractionBins(this.radialPoints, this.fcThreshold);
      for (const b of bins) {
        if (!Number.isFinite(b.bMid) || !Number.isFinite(b.fc)) continue;
        const bKpc = b.bMid * toKpc;
        simX.push(xIsRvir && r200Kpc > 0 ? bKpc / r200Kpc : bKpc);
        simY.push(b.fc);
      }
      if (survey.domain !== 'cgm_covering') subSample = 'fc';
      unitSuffix = '';
    } else if (this.analysisMode === 'azimuthal') {
      const azRes = this.getOrComputeAzimuthalProfile();
      for (const b of azRes.bins) {
        if (b.n_rays > 0 && b.median_log_n !== null && Number.isFinite(b.median_log_n)) {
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

    const surveyIons = Array.isArray(survey.ions) ? survey.ions : [];
    const ionArg =
      survey.is_custom && surveyIons.length === 0 ? null : normalizeCloudyIonKey(this.selectedIon);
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
        if (this.destroyed || ctrl.signal.aborted || this.obsCrossmatchKey !== reqKey) return;
        this.activeObsCrossmatch = res;
        renderScorecardIntoElement(this.obsScorecardEl, res, unitSuffix);
      })
      .catch(() => {
        if (this.destroyed || ctrl.signal.aborted) return;
        renderScorecardIntoElement(this.obsScorecardEl, null);
      });
  }

  private findNearestObsHit(
    hits: ObsScreenHit[],
    mx: number,
    my: number,
    maxDistPx: number,
  ): ObsScreenHit | null {
    return findNearestObsScreenHit(hits, mx, my, maxDistPx);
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
      setElementCursor(this.radialCanvas, resolveAnalysisCursor({ hoveringInfo: true }));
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
      setElementCursor(this.radialCanvas, resolveAnalysisCursor({ hoveringClickable: true }));

      this.showTooltip(
        this.radialCanvas,
        hit.sx,
        hit.sy,
        formatRadialPointTooltip({
          pt,
          unit: this.radialCache.unit,
          selectedIon: this.selectedIon,
        }),
      );
      if (changed) this.draw(hadOtherHover ? 'both' : 'radial');
      return;
    }

    if (this.hoveredRadialIdx !== null || this.hoveredObsPoint !== null) {
      this.hoveredRadialIdx = null;
      this.hoveredObsPoint = null;
      this.hideTooltip();
      this.draw('radial');
    }
    const rRect = this.radialCache?.rect;
    const inRadialPlot = Boolean(
      rRect && x >= rRect.x && x <= rRect.x + rRect.w && y >= rRect.y && y <= rRect.y + rRect.h,
    );
    setElementCursor(this.radialCanvas, resolveAnalysisCursor({ inPlot: inRadialPlot }));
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
      setElementCursor(this.phaseCanvas, resolveAnalysisCursor({ inPlot: true }));
      this.emitPhaseVelocityHighlight(parcel);

      this.showTooltip(
        this.phaseCanvas,
        hit.sx,
        hit.sy,
        formatPhaseParcelTooltip({
          parcel,
          phaseColorMode: this.phaseColorMode,
          activeCloudySlice: this.activeCloudySlice,
        }),
        this.phaseCache.rect,
      );
      if (changed) this.draw(hadOtherHover ? 'both' : 'phase');
      return;
    }

    if (this.hoveredPhaseIdx !== null) {
      this.hoveredPhaseIdx = null;
      this.clearPhaseVelocityHighlight();
      this.hideTooltip();
      this.draw('phase');
    }
    const pRect = this.phaseCache?.rect;
    const inPhasePlot = Boolean(
      pRect && x >= pRect.x && x <= pRect.x + pRect.w && y >= pRect.y && y <= pRect.y + pRect.h,
    );
    setElementCursor(this.phaseCanvas, resolveAnalysisCursor({ inPlot: inPhasePlot }));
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
      this.showTooltip(
        this.radialCanvas,
        hit.sx,
        hit.sy,
        formatRadialPointTooltip({
          pt,
          unit: this.radialCache.unit,
          selectedIon: this.selectedIon,
          isClickConfirmation: true,
        }),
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

    const maxWVal = computeTooltipMaxWidth(clampRect);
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

    const { tipX, tipY } = computeTooltipPosition(
      gx,
      gy,
      tipW,
      tipH,
      wrapW,
      wrapH,
      offsetX,
      offsetY,
      clampRect,
    );

    this.tooltipEl.style.left = `${tipX}px`;
    this.tooltipEl.style.top = `${tipY}px`;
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
    if (this.destroyed) return;
    const u = this.lastUpdate;
    if (!u) return;
    const off = this.renderExportCanvas();
    if (!off) return;

    const filename = buildAnalysisExportFilename(
      this.analysisMode,
      u.state.activeObject.id,
      this.selectedIon,
      this.selectedIonX,
    );

    off.toBlob((blob) => {
      if (this.destroyed || !blob) return;
      triggerBlobDownload(blob, filename);
    }, 'image/png');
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
    });
  }

  private scheduleProfilesResize(): void {
    if (this.destroyed) return;
    if (this.profilesResizeRafId !== null) {
      cancelAnimationFrame(this.profilesResizeRafId);
      this.profilesResizeRafId = null;
    }
    this.profilesResizeRafId = requestAnimationFrame(() => {
      this.profilesResizeRafId = null;
      if (this.destroyed) return;
      this.profilesPanel.resize();
    });
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    if (this.resizeRafId !== null) {
      cancelAnimationFrame(this.resizeRafId);
      this.resizeRafId = null;
    }
    if (this.profilesResizeRafId !== null) {
      cancelAnimationFrame(this.profilesResizeRafId);
      this.profilesResizeRafId = null;
    }
    this.radialMoveScheduler?.cancel();
    this.phaseMoveScheduler?.cancel();
    this.fcSliderScheduler?.cancel();
    this.phaseStyleScheduler?.cancel();
    this.pendingRadialMoveEv = null;
    this.pendingPhaseMoveEv = null;
    this.clearAllLoadingJobs();
    this.clearLosVelocityHighlight();
    this.clearPhaseVelocityHighlight();
    this.unsubComparison?.();
    this.unsubComparison = null;
    this.unsubCompareMode?.();
    this.unsubCompareMode = null;
    this.unsubSelection?.();
    this.unsubSelection = null;
    window.removeEventListener('keydown', this.onBrushKeyDownBound);
    window.removeEventListener('keydown', this.onHistoryKeyDownBound);
    this.phaseBrushOverlay?.dispose();
    this.radialBrushOverlay?.dispose();
    this.subsetTray?.dispose();
    this.obsPicker?.dispose();
    this.catalogAbort?.abort();
    this.catalogAbort = null;
    this.samplesAbort?.abort();
    this.samplesAbort = null;
    this.cloudyAbort?.abort();
    this.cloudyAbort = null;
    this.cloudyRatioAbort?.abort();
    this.cloudyRatioAbort = null;
    this.mapFcAbort?.abort();
    this.mapFcAbort = null;
    if (this.mapFcTimer !== null) {
      clearTimeout(this.mapFcTimer);
      this.mapFcTimer = null;
    }
    this.obsCrossmatchAbort?.abort();
    this.obsCrossmatchAbort = null;
    this.azimuthalAbort?.abort();
    this.azimuthalAbort = null;
    this.mapPanel.destroy();
    this.profilesPanel.destroy();
    this.resizeObserver.disconnect();
  }
}
