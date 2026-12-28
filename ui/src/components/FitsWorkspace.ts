import { coldPhaseWarning } from '../lib/mapSpectraRules';
import {
  applyMapOptions,
  buildExportBody,
  describeMapHttpError,
  fetchMapsLimits,
  hasCap,
  HSML_PRESETS,
  hsmlPresetOf,
  mapOptionTags,
  type MapCellSet,
  hostedMapLimits,
  histogramCounts,
  LEGACY_MAP_LIMITS,
  loadMaps2DPrefs,
  particleDisabledReason,
  STAR_WEIGHTS,
  starFieldChoices,
  type MapParticle,
  activeViewPreset,
  autoRangeBounds,
  bodyMegapixels,
  formatEstimate,
  localEstimate,
  matchCanvasPixels,
  parseEstimate,
  parseRange,
  shouldUseJob,
  VIEW_PRESETS,
  type AutoRangeMode,
  type MapEstimate,
  MAPS2D_PIX_PRESETS,
  optionApplicability,
  parseAngle,
  parseDepthKpc,
  parseFovWidth,
  parseHsmlFac,
  parseNPix,
  parseShift,
  parseSmoothFwhm,
  pixelMismatchNote,
  requestedPixels,
  saveMaps2DPrefs,
  type MapFovUnit,
  type Maps2DPrefs,
  type MapsLimits,
} from '../lib/maps2dControls';
import { arrowField, contourLevels, contourSegments, VIEW_PLANE_FIELDS, type Arrow } from '../lib/maps2dOverlays';
import '../styles/fits-workspace-tactile.css';
import { sanitizeErrorMessage } from './ErrorBoundary';
import {
  API_BASE,
  fetchHostedCatalog,
  fetchLocalPackfileVolumeCube,
  fetchVolumeCube,
  hostedEntryInclinationDeg,
  hostedSelectionRay,
  isPreferLocalOfflinePacksEnabled,
  selectHostedSightlineEntry,
  formatPhysicalLength,
  getCanonicalUnit,
  getPhysicalRayBounds,
  inFlightTracker,
  unitToKpcFactor,
} from '../api/client';
import type { HostedSightlineEntry } from '../api/client';
import {
  lockGlobalCursor,
  resolve2DMapCursor,
  setElementCursor,
  type CursorToken,
} from '../lib/cursorState';
import { CAST_LINE_EVENT, castLineFor, customRayFor, projectEndpointsTo2DMap } from '../lib/customRays';
import {
  COLORMAP_2D_CATEGORIES,
  clampVminVmax,
  colormap2DCssGradient,
  computeDataRange,
  computeSymmetricMaxRange,
  getColormap2DLut,
  isColormap2DId,
  type Colormap2DId,
} from '../lib/colormaps2d';
import {
  decompressGzipBuffer,
  isGzipBuffer,
  isGzippedFitsFilename,
  MAX_DROPPED_FITS_BYTES,
  MAX_DROPPED_TEXT_BYTES,
  parseSimpleFits2D,
  type ParsedSimpleFits2D,
} from '../lib/fileDropRouter';
import { mapErrorText, type MapRenderBody } from '../lib/mapRequest';
import {
  buildLive2DMapRequest,
  formatIon2DProvenanceTag,
  formatMapUnitUnicode,
  getVolume2DUnit,
  mapQuantityLabel,
  isIon2DField,
  isMap2DAxisId,
  isMap2DFieldId,
  Live2DSyncController,
  MAP_2D_AXES,
  MAP_2D_FIELD_BY_ID,
  MAP_2D_FIELDS,
  map2DFieldToVolumeField,
  projectRayTo2DMap,
  resolveBackendMapIdentity,
  type Map2DAxisId,
  type Map2DFieldId,
  type ProjectedRay2D,
} from '../lib/fitsWorkspaceSync';
import {
  clampSliceIndex,
  computeNestedVolumeSlice2D,
  computeVolumePvSlice,
  computeVolumeSlice2D,
  computeVolumeVelSigma2D,
  formatVolume2DProvenance,
  type Volume2DDisplayMode,
  type Volume2DResult,
} from '../lib/volume2dProjection';
import {
  cancelVolume2DProjection,
  disposeVolume2DProjection,
  projectNestedVolume2DOffThread,
  projectVolume2DOffThread,
} from '../workers/volume2dProjectionClient';
import { disconnectSwipePillIndicator, syncSwipePillIndicator } from '../lib/swipePill';
import { gateControl } from '../lib/controlGate';
import { joinInlineParts, setInlineParts } from '../lib/inlineParts';
import { ionModelNote } from '../lib/ionCubeModel';
import { mapSamplingLabel } from '../lib/loadSampling';
import { FIELDS } from '../data/catalog';
import {
  axisPlaneLabel,
  effectiveMaps2DMode,
  map2DFieldReason,
  maps2DControlRules,
  rayLabels,
  type ControlRules,
} from '../lib/mapSpectraRules';
import {
  fetchHostedGasCube,
  formatHostedImpactKpc,
  hasHostedManifestFields,
  hasHostedVizPack,
  hostedAxisVelocityFields,
  hostedCubeFrame,
  hostedCubeLevelKey,
  listHostedGasLevels,
  peekHostedManifestHasFields,
  projectHostedRayTo2D,
  selectHostedLevelForViewport,
  type HostedGasLevelInfo,
} from '../lib/hostedVizCube';
import { store } from '../state/store';
import type { CosmicObject, FieldId, VolumeCube } from '../types';
import { getCappedDpr, isValidImageDataDimensions } from '../utils/canvasHiDpi';
import { drawMathText, escapeHtml, formatSciUnicode, measureMathText } from '../utils/mathFormat';
import { uisfx } from '../utils/uisfx';
import {
  renderControlGlassIcon,
  type RenderGlassIconName,
} from '../icons/renderGlassIcons';
import {
  evalStretchValue,
  type Map2DDescriptor,
  Observatory2DInspector,
  planck18KpcPerArcsec,
  prepareStretchContext,
  type StretchContext,
} from './Observatory2DInspector';
import { BINARY_ACCEPT, isNumericArray, readPayload } from '../api/binaryPayload';
import {
  downloadLine,
  errorCodeOf,
  hostedErrorInfo,
  HOSTED_CONFIRM_BYTES,
  HOSTED_GAS_ONLY_LIMIT,
  cellWarning,
  NO_SERVER_NOTE,
  parsePreflight,
  parseProvenance,
  previewLabel,
  provenanceLine,
  REFINING_NOTE,
  stageText,
  type HostedPreflight,
  type HostedProvenance,
} from '../lib/hostedCells';

function axisGlassIcon(axis: Map2DAxisId): RenderGlassIconName {
  if (axis === 'xz') return 'map-axis-xz';
  if (axis === 'yz') return 'map-axis-yz';
  return 'map-axis-xy';
}

export interface FitsWorkspaceStatusSnapshot {
  axis: 'XY' | 'XZ' | 'YZ';
  fieldLabel: string;
  liveSync: boolean;
  pvSlitActive: boolean;
  /** Reasons from the 2D Maps rule table (null when the control applies). */
  pvReason?: string | null;
  exportReason?: string | null;
}

export interface FitsCanvasRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface FitsCanvasHudLayout {
  compact: boolean;
  mapRect: FitsCanvasRect;
  provenanceRect: FitsCanvasRect;
  colorbarBarRect: FitsCanvasRect;
  colorbarGroupRect: FitsCanvasRect;
  scalebarRect: FitsCanvasRect;
}

export interface PhysicalScalebarMetrics {
  valueKpc: number;
  label: string;
  barPx: number;
}

/**
 * Compute crisp, mutually non-overlapping canvas zones for the 2D map image,
 * dedicated top-lane provenance badge, right-gutter quantitative colorbar,
 * and bottom-left physical kpc scalebar across desktop (1280x720) and
 * compact (900x600) viewports.
 */
export function computeFitsCanvasHudLayout(
  cssW: number,
  cssH: number,
  aspect = 1,
): FitsCanvasHudLayout {
  const safeW = Math.max(200, Math.floor(cssW));
  const safeH = Math.max(180, Math.floor(cssH));
  const compact = safeW < 680 || safeH < 360;
  const padL = compact ? 8 : 12;
  const padR = compact ? 78 : 96;
  const padT = compact ? 26 : 28;
  const padB = compact ? 8 : 10;

  const availW = Math.max(48, safeW - padL - padR);
  const availH = Math.max(48, safeH - padT - padB);
  const safeAspect = Number.isFinite(aspect) && aspect > 0 ? aspect : 1;

  let rw = availW;
  let rh = rw / safeAspect;
  if (rh > availH) {
    rh = availH;
    rw = rh * safeAspect;
  }

  const mapW = Math.max(1, Math.min(availW, Math.round(rw)));
  const mapH = Math.max(1, Math.min(availH, Math.round(rh)));
  // Center the (map + right colorbar gutter) composite symmetrically across the stage width
  const compositeW = mapW + padR;
  const idealMapX = Math.floor((safeW - compositeW) * 0.5);
  const mapX = Math.max(padL, Math.min(safeW - padR - mapW, idealMapX));
  const mapY = Math.max(padT, Math.floor(padT + (availH - mapH) * 0.5));
  const mapRect: FitsCanvasRect = { x: mapX, y: mapY, w: mapW, h: mapH };

  const provH = compact ? 18 : 20;
  const provGap = 5;
  const provY = Math.max(4, mapY - provH - provGap);
  // Nothing else is drawn in this lane, and the badge must name the cell set and smoothing in full.
  const provW = Math.max(48, Math.min(Math.max(mapW, 48), Math.max(48, safeW - mapX - 4)));
  const provenanceRect: FitsCanvasRect = {
    x: mapX,
    y: provY,
    w: provW,
    h: provH,
  };

  const cbGap = compact ? 10 : 12;
  const cbW = compact ? 10 : 12;
  const cbX = mapX + mapW + cbGap;
  const colorbarBarRect: FitsCanvasRect = { x: cbX, y: mapY, w: cbW, h: mapH };
  const colorbarGroupRect: FitsCanvasRect = {
    x: cbX,
    y: mapY,
    w: Math.max(cbW + 32, Math.min(padR - cbGap - 4, safeW - cbX - 4)),
    h: mapH,
  };

  const sbInset = compact ? 6 : 8;
  const maxSbW = Math.max(0, mapW - sbInset * 2);
  const sbH = Math.min(compact ? 22 : 24, Math.max(0, mapH - sbInset * 2));
  const sbW = Math.min(maxSbW, Math.min(compact ? 116 : 142, Math.floor(mapW * 0.44)));
  const scalebarRect: FitsCanvasRect = {
    x: mapX + sbInset,
    y: Math.max(mapY + sbInset, mapY + mapH - sbH - sbInset),
    w: sbW,
    h: sbH,
  };

  return {
    compact,
    mapRect,
    provenanceRect,
    colorbarBarRect,
    colorbarGroupRect,
    scalebarRect,
  };
}

export interface Map2DViewport {
  /** Zoom factor >= 1.0 (1.0 = full map fits in mapRect). */
  zoom: number;
  /** Pan center in normalized map coordinates [0, 1] (0.5, 0.5 = map center). */
  centerX: number;
  centerY: number;
}

export const DEFAULT_MAP_2D_VIEWPORT: Readonly<Map2DViewport> = Object.freeze({
  zoom: 1,
  centerX: 0.5,
  centerY: 0.5,
});

export function clampMap2DViewport(vp: Map2DViewport, maxZoom = 512): Map2DViewport {
  const safeMax = Number.isFinite(maxZoom) && maxZoom >= 1 ? maxZoom : 512;
  const zoom = Number.isFinite(vp.zoom) ? Math.max(1, Math.min(safeMax, vp.zoom)) : 1;
  const halfSpan = 0.5 / zoom;
  const rawCx = Number.isFinite(vp.centerX) ? vp.centerX : 0.5;
  const rawCy = Number.isFinite(vp.centerY) ? vp.centerY : 0.5;
  const centerX = Math.max(halfSpan, Math.min(1 - halfSpan, rawCx));
  const centerY = Math.max(halfSpan, Math.min(1 - halfSpan, rawCy));
  return { zoom, centerX, centerY };
}

/**
 * Compute the zoomed & panned destination rect for the full base map given the
 * fixed viewport clip rect `mapRect`.
 */
export function computeViewMapRect(
  mapRect: FitsCanvasRect,
  vp?: Map2DViewport | null,
): FitsCanvasRect {
  const zoom = vp && Number.isFinite(vp.zoom) && vp.zoom > 1 ? vp.zoom : 1;
  if (zoom <= 1.0001) return { ...mapRect };
  const cx = vp && Number.isFinite(vp.centerX) ? vp.centerX : 0.5;
  const cy = vp && Number.isFinite(vp.centerY) ? vp.centerY : 0.5;
  const w = mapRect.w * zoom;
  const h = mapRect.h * zoom;
  const x = mapRect.x + mapRect.w * 0.5 - cx * w;
  const y = mapRect.y + mapRect.h * 0.5 - cy * h;
  return { x, y, w, h };
}

function scaledSpanStep(lo: number, hi: number, divisor: number): number {
  const span = hi - lo;
  if (Number.isFinite(span) && span > 0) return span / divisor;
  const halfStep = (hi * 0.5 - lo * 0.5) / divisor;
  return Number.isFinite(halfStep) && halfStep > 0 ? halfStep * 2 : NaN;
}

function lerpRange(lo: number, hi: number, t: number): number {
  const clampedT = Number.isFinite(t) ? Math.max(0, Math.min(1, t)) : 0;
  const span = hi - lo;
  if (Number.isFinite(span) && span > 0) {
    return lo + clampedT * span;
  }
  const halfLo = lo * 0.5;
  const halfSpan = hi * 0.5 - halfLo;
  if (!Number.isFinite(halfSpan) || halfSpan <= 0) return lo;
  const val = (halfLo + clampedT * halfSpan) * 2;
  return Number.isFinite(val) ? Math.max(lo, Math.min(hi, val)) : (clampedT >= 0.5 ? hi : lo);
}

function rangeFraction(v: number, lo: number, hi: number): number {
  const span = hi - lo;
  if (Number.isFinite(span) && span > 0) {
    const frac = (v - lo) / span;
    return Number.isFinite(frac) ? Math.max(0, Math.min(1, frac)) : 0;
  }
  const halfLo = lo * 0.5;
  const halfSpan = hi * 0.5 - halfLo;
  if (!Number.isFinite(halfSpan) || halfSpan <= 0) return 0;
  const frac = (v * 0.5 - halfLo) / halfSpan;
  return Number.isFinite(frac) ? Math.max(0, Math.min(1, frac)) : 0;
}

/**
 * Zoom `vp` by `factor` anchored at canvas CSS pixel `(cursorX, cursorY)` so the map point
 * under the cursor remains stationary.
 */
export function zoomMap2DViewportAt(
  vp: Map2DViewport,
  mapRect: FitsCanvasRect,
  cursorX: number,
  cursorY: number,
  factor: number,
  maxZoom = 512,
): Map2DViewport {
  if (!Number.isFinite(factor) || factor <= 0 || mapRect.w <= 0 || mapRect.h <= 0) {
    return clampMap2DViewport(vp, maxZoom);
  }
  const cur = clampMap2DViewport(vp, maxZoom);
  const view = computeViewMapRect(mapRect, cur);
  const nx = (cursorX - view.x) / Math.max(1e-9, view.w);
  const ny = (cursorY - view.y) / Math.max(1e-9, view.h);
  const nextZoom = Math.max(1, Math.min(Math.max(1, maxZoom), cur.zoom * factor));
  const nextW = mapRect.w * nextZoom;
  const nextH = mapRect.h * nextZoom;
  const nextCenterX = nx + (mapRect.x + mapRect.w * 0.5 - cursorX) / nextW;
  const nextCenterY = ny + (mapRect.y + mapRect.h * 0.5 - cursorY) / nextH;
  return clampMap2DViewport({ zoom: nextZoom, centerX: nextCenterX, centerY: nextCenterY }, maxZoom);
}

/** Pan `vp` by `(dxPx, dyPx)` canvas CSS pixels (dragging right moves the image right -> centerX decreases). */
export function panMap2DViewportBy(
  vp: Map2DViewport,
  mapRect: FitsCanvasRect,
  dxPx: number,
  dyPx: number,
  maxZoom = 512,
): Map2DViewport {
  const cur = clampMap2DViewport(vp, maxZoom);
  if (cur.zoom <= 1.0001 || mapRect.w <= 0 || mapRect.h <= 0) return cur;
  const viewW = mapRect.w * cur.zoom;
  const viewH = mapRect.h * cur.zoom;
  return clampMap2DViewport(
    {
      zoom: cur.zoom,
      centerX: cur.centerX - dxPx / viewW,
      centerY: cur.centerY - dyPx / viewH,
    },
    maxZoom,
  );
}

/**
 * Compute the destination rect of a centered nested level `Lk` (half-extent `fineHalfKpc`)
 * inside the base `L0` map's `viewMapRect` (half-extent `coarseHalfKpc`).
 */
export function computeFootprintRect(
  viewMapRect: FitsCanvasRect,
  fineHalfKpc: number,
  coarseHalfKpc: number,
): FitsCanvasRect {
  const ratio =
    Number.isFinite(fineHalfKpc) && Number.isFinite(coarseHalfKpc) && coarseHalfKpc > 0
      ? Math.max(0, Math.min(1, fineHalfKpc / coarseHalfKpc))
      : 1;
  const w = viewMapRect.w * ratio;
  const h = viewMapRect.h * ratio;
  return {
    x: viewMapRect.x + (viewMapRect.w - w) * 0.5,
    y: viewMapRect.y + (viewMapRect.h - h) * 0.5,
    w,
    h,
  };
}

/**
 * Draw `img` nominally mapped to `destRect`, cropped cleanly to `clipRect` via 9-arg `drawImage`
 * so deep zoom (e.g. 300x for L4) never passes huge off-screen coordinates to the canvas backend.
 */
export function drawImageCroppedToRect(
  ctx: CanvasRenderingContext2D,
  img: HTMLCanvasElement,
  destRect: FitsCanvasRect,
  clipRect: FitsCanvasRect,
): void {
  if (destRect.w <= 0 || destRect.h <= 0 || img.width <= 0 || img.height <= 0) return;
  const ix0 = Math.max(clipRect.x, destRect.x);
  const iy0 = Math.max(clipRect.y, destRect.y);
  const ix1 = Math.min(clipRect.x + clipRect.w, destRect.x + destRect.w);
  const iy1 = Math.min(clipRect.y + clipRect.h, destRect.y + destRect.h);
  if (ix1 <= ix0 || iy1 <= iy0) return;
  const sx = ((ix0 - destRect.x) / destRect.w) * img.width;
  const sy = ((iy0 - destRect.y) / destRect.h) * img.height;
  const sw = ((ix1 - ix0) / destRect.w) * img.width;
  const sh = ((iy1 - iy0) / destRect.h) * img.height;
  ctx.drawImage(img, sx, sy, sw, sh, ix0, iy0, ix1 - ix0, iy1 - iy0);
}

/**
 * Evaluate the normalized LUT lookup coordinate for a linear colorbar position
 * `frac` in [0, 1] spanning `[vLo, vHi]` under the active stretch context.
 */
export function sampleColorbarStretchFraction(
  stretchCtx: StretchContext | null,
  vLo: number,
  vHi: number,
  frac: number,
): number {
  const clampedFrac = Number.isNaN(frac) ? 0 : frac <= 0 ? 0 : frac >= 1 ? 1 : frac;
  if (!stretchCtx || !Number.isFinite(vLo) || !Number.isFinite(vHi) || vHi <= vLo) {
    return clampedFrac;
  }
  const span = vHi - vLo;
  const val = Number.isFinite(span)
    ? vLo + clampedFrac * span
    : vLo * (1 - clampedFrac) + vHi * clampedFrac;
  const out = evalStretchValue(stretchCtx, val);
  return Number.isFinite(out) ? Math.max(0, Math.min(1, out)) : 0;
}

/** Paint a vertical colorbar ramp consistent with `evalStretchValue` and `sampleColorbarStretchFraction`. */
export function paintStretchColorbarRamp(
  ctx: CanvasRenderingContext2D,
  cbX: number,
  cbY: number,
  cbW: number,
  cbH: number,
  cmapName: string,
  vLo: number,
  vHi: number,
  stretchCtx: StretchContext | null,
  inverted = false,
): void {
  const table = getColormap2DLut(cmapName, inverted);
  const denom = Math.max(1, cbH - 1);
  for (let i = 0; i < cbH; i++) {
    const frac = 1 - i / denom;
    const u = sampleColorbarStretchFraction(stretchCtx, vLo, vHi, frac);
    const lutIdx = Math.max(0, Math.min(255, Math.round(u * 255))) * 4;
    ctx.fillStyle = `rgb(${table[lutIdx]},${table[lutIdx + 1]},${table[lutIdx + 2]})`;
    ctx.fillRect(cbX, cbY + i, cbW, 1);
  }
}

/**
 * Compute a clean 1-2-5 physical scalebar length whose exact pixel span
 * fits within `[18, maxBarPx]` without ever distorting the pixel-to-kpc ratio.
 */
export function computeNicePhysicalScalebar(
  halfExtentKpc: number,
  mapWidthPx: number,
  maxBarPx: number,
): PhysicalScalebarMetrics | null {
  const minBarPx = 18;
  if (
    !Number.isFinite(halfExtentKpc) ||
    halfExtentKpc <= 0 ||
    !Number.isFinite(mapWidthPx) ||
    mapWidthPx <= 0 ||
    !Number.isFinite(maxBarPx) ||
    maxBarPx < minBarPx
  ) {
    return null;
  }
  const fovKpc = 2 * halfExtentKpc;
  const targetFrac = Math.min(0.24, maxBarPx / mapWidthPx);
  const targetKpc = fovKpc * targetFrac;
  const baseExp = Math.floor(Math.log10(Math.max(1e-12, targetKpc)));

  let best: { kpc: number; px: number; dist: number } | null = null;
  for (let exp = baseExp - 2; exp <= baseExp + 2; exp++) {
    const decade = Math.pow(10, exp);
    for (const mult of [1, 2, 5]) {
      const kpc = mult * decade;
      const px = (kpc / fovKpc) * mapWidthPx;
      if (px < minBarPx || px > maxBarPx) continue;
      const dist = Math.abs(Math.log(kpc / targetKpc));
      if (
        !best ||
        dist < best.dist - 1e-9 ||
        (Math.abs(dist - best.dist) <= 1e-9 && kpc <= targetKpc && best.kpc > targetKpc)
      ) {
        best = { kpc, px, dist };
      }
    }
  }
  if (!best) return null;

  const niceKpc = best.kpc;
  const barPx = best.px;

  let label: string;
  if (niceKpc >= 1000) {
    const mpc = niceKpc / 1000;
    label = `${mpc >= 10 ? mpc.toFixed(0) : Number(mpc.toFixed(1))} Mpc`;
  } else if (niceKpc >= 1) {
    label = `${niceKpc >= 10 ? niceKpc.toFixed(0) : Number(niceKpc.toFixed(1))} kpc`;
  } else {
    const pc = niceKpc * 1000;
    label = `${pc >= 10 ? pc.toFixed(0) : Number(pc.toFixed(1))} pc`;
  }

  return { valueKpc: niceKpc, label, barPx };
}

export interface FitsWorkspaceOptions {
  onOpenIfuViewer?: (initialPath?: string) => void;
  onNotify?: (message: string, sub?: string) => void;
  onFitsChange?: (fitsPath: string | null) => void;
  /** Opens a hosted example object; offered from the empty state so it is never a dead end. */
  onTryExample?: () => void;
  onStatusChange?: (status: FitsWorkspaceStatusSnapshot) => void;
}

/** Name of the method in the badge on a server map; anything else is a column. */
const METHOD_TAGS: Readonly<Record<string, string>> = {
  slice: 'Slice',
  weighted: 'Density-Weighted',
  maxip: 'Max',
  minip: 'Min',
  maxip_temet: 'Max temet rule',
  minip_temet: 'Min temet rule',
  histo: 'Nearest Bin',
  histo_maxip: 'Nearest Bin Max',
  histo_minip: 'Nearest Bin Min',
  voronoi_slice: 'Voronoi Slice',
};

interface BackendFieldMapResponse {
  projection?: string;
  half_extent_y_kpc?: number;
  snapshot_name?: string;
  field?: string;
  unit?: string;
  log?: boolean;
  width: number;
  height: number;
  half_extent_kpc?: number;
  rvir_kpc?: number;
  /** Null when every loaded cell along the line of sight counts. */
  depth_kpc?: number | null;
  simcode?: string;
  p5?: number;
  p99?: number;
  values: ArrayLike<number | null>;
  model?: string;
  model_label?: string;
  hi_source?: string;
  /** Rule the server followed for star-forming gas on an effective equation of state. */
  cold_phase?: string;
  /** Real-cell maps: what the server drew from (see `lib/hostedCells.ts`). */
  provenance?: unknown;
  /** `kernel`, `halosight`, `temet`, `custom` or `none`, with the factor used. */
  smoothing_preset?: string;
  hsml_fac?: number;
  cell_set_label?: string;
  /** `fast`, `exact_cubic`, `exact_wendland`, `nearest`, or `grid_cells_*` for grid cells drawn as their boxes. */
  deposition?: string;
  /** Why grid cells were drawn with round kernels all the same. */
  deposition_reason?: string;
}

/** A map request the server refused or failed, with text safe to show as is. */
class MapHttpError extends Error {
  constructor(
    message: string,
    /** Button that goes with the message: retry the request, or switch to the Fast kernel. */
    readonly action: 'retry' | 'fast' | null = null,
    /** The server did not answer at all, so it may come back. */
    readonly offline = false,
  ) {
    super(message);
  }
}

/** Error for a refused request; the contract's code decides the words and the button that goes with them. */
function mapHttpErrorOf(status: number, body: unknown, retryAfter?: string | null): MapHttpError {
  const coded = errorCodeOf(body);
  const info = coded ? hostedErrorInfo(coded.code, coded.detail) : null;
  return new MapHttpError(describeMapHttpError(status, body, retryAfter), info?.action ?? null);
}

const sig4 = (n: number): string => String(Number(n.toPrecision(4)));

/** No server behind the request: the connection failed, or something else answered in its place. */
const isNoAnswer = (err: unknown): boolean => err instanceof TypeError || err instanceof SyntaxError;

/** Settings a server map was made with, in words, for its PNG and FITS. */
function serverMapSettings(b: MapRenderBody, r: BackendFieldMapResponse, method: string, half: number, source: string[]): string[] {
  return [
    `Method ${method}`,
    b.method === 'weighted' || b.method === 'slice' ? `Weight ${b.weight}` : '',
    half > 0 ? `Width ${sig4(2 * half)} kpc` : `Projection ${r.projection}`,
    r.depth_kpc ? `Depth ${sig4(r.depth_kpc)} kpc` : 'Depth all loaded cells',
    `Pixels ${r.width} by ${r.height}`,
    r.deposition?.startsWith('grid_cells') ? 'Grid cells as boxes' : b.deposition ? `Kernel ${b.deposition.replace('_', ' ')}` : '',
    b.smooth_fwhm_kpc ? `Smoothed ${sig4(b.smooth_fwhm_kpc)} kpc FWHM` : '',
    b.inclination_deg || b.azimuth_deg ? `Tilt ${b.inclination_deg ?? 0} turn ${b.azimuth_deg ?? 0} deg` : '',
    b.center_shift_kpc ? `Centre moved ${b.center_shift_kpc.join(' ')} kpc` : '',
    ...source,
  ].filter(Boolean);
}

const FITS_WORKSPACE_STYLE_ID = 'cgs-fits-workspace-styles';

export function ensureFitsWorkspaceStyles(): void {
  if (typeof document === 'undefined' || document.getElementById(FITS_WORKSPACE_STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = FITS_WORKSPACE_STYLE_ID;
  style.textContent = `
    .cgs-fits-workspace {
      display: none;
      flex: 1 1 auto;
      width: 100%;
      max-width: none;
      min-width: 0;
      min-height: 0;
      flex-direction: column;
      background: var(--bg-canvas);
      position: relative;
      overflow: hidden;
    }
    .cgs-fits-workspace.active {
      display: flex;
    }
    .cgs-fits-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px 12px;
      padding: 6px 12px;
      background: var(--bg-surface, #212121);
      border-bottom: 1px solid var(--border-hairline);
      box-shadow: none;
      flex-shrink: 0;
      flex-wrap: wrap;
    }
    .cgs-fits-title-group {
      display: flex;
      align-items: center;
      gap: 8px;
      min-width: 0;
      flex: 1 1 220px;
    }
    .cgs-fits-title {
      font-size: 13px;
      font-weight: 600;
      color: var(--text-primary);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .cgs-fits-meta {
      font-size: 11.5px;
      color: var(--text-secondary);
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .cgs-fits-actions {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
      justify-content: flex-end;
    }
    .cgs-fits-select,
    .cgs-fits-sync-pill {
      height: 26px;
      padding: 0 9px;
      border-radius: 6px;
      border: 1px solid var(--border-hairline);
      background: var(--bg-surface-2, #2a2a2a);
      color: var(--text-primary);
      font-family: inherit;
      font-size: 11.5px;
      font-weight: 500;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      gap: 6px;
      white-space: nowrap;
      box-shadow: none;
      transition: background-color 140ms ease, border-color 140ms ease, color 140ms ease;
    }
    .cgs-fits-btn {
      height: 26px;
      padding: 0 8px;
      border-radius: 6px;
      border: 1px solid transparent;
      background: transparent;
      color: var(--text-secondary);
      font-family: inherit;
      font-size: 11.5px;
      font-weight: 500;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      gap: 5px;
      white-space: nowrap;
      box-shadow: none;
      transition: background-color 140ms ease, border-color 140ms ease, color 140ms ease;
    }
    [data-theme='light'] .cgs-fits-select,
    [data-theme='light'] .cgs-fits-sync-pill {
      background: var(--bg-surface, #ffffff);
      border-color: var(--border-strong, rgba(0, 0, 0, 0.16));
      color: var(--text-primary, #171717);
    }
    .cgs-fits-btn:hover {
      background: var(--bg-hover);
      border-color: var(--border-hairline);
      color: var(--text-primary);
    }
    .cgs-fits-select:hover,
    .cgs-fits-sync-pill:hover {
      background: var(--bg-hover);
      border-color: var(--border-strong);
    }
    .cgs-fits-btn:focus-visible,
    .cgs-fits-select:focus-visible,
    .cgs-fits-sync-pill:focus-visible {
      outline: 2px solid var(--focus-ring, rgba(220, 168, 67, 0.78));
      outline-offset: 1px;
    }
    .cgs-fits-sync-dot {
      width: 7px;
      height: 7px;
      border-radius: 50%;
      background: var(--text-muted);
      flex-shrink: 0;
    }
    .cgs-fits-sync-pill.is-synced {
      border-color: rgba(74, 222, 128, 0.42);
      background: rgba(74, 222, 128, 0.12);
      color: var(--text-primary);
    }
    .cgs-fits-sync-pill.is-synced .cgs-fits-sync-dot {
      background: #4ade80;
    }
    [data-theme='light'] .cgs-fits-sync-pill.is-synced {
      border-color: rgba(18, 110, 52, 0.42);
      background: rgba(18, 110, 52, 0.10);
      color: var(--text-primary, #171717);
    }
    [data-theme='light'] .cgs-fits-sync-pill.is-synced .cgs-fits-sync-dot {
      background: #126e34;
    }
    .cgs-fits-sync-pill.is-partial {
      border-color: rgba(245, 158, 11, 0.5);
      background: rgba(245, 158, 11, 0.12);
    }
    .cgs-fits-sync-pill.is-partial .cgs-fits-sync-dot {
      background: #f59e0b;
    }
    [data-theme='light'] .cgs-fits-sync-pill.is-partial .cgs-fits-sync-dot {
      background: #b45309;
    }
    .cgs-fits-sync-pill.is-loading .cgs-fits-sync-dot {
      background: #38bdf8;
    }
    .cgs-fits-action-sep {
      display: inline-block;
      width: 1px;
      height: 15px;
      background: var(--border-hairline);
      flex-shrink: 0;
    }
    .cgs-fits-axis-group {
      display: inline-flex;
      align-items: center;
      gap: 4px;
    }
    .cgs-fits-slice-group {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      height: 26px;
      padding: 0 8px;
      border-radius: 6px;
      border: 1px solid var(--border-hairline);
      background: var(--bg-surface-2, #2a2a2a);
      color: var(--text-secondary);
      font-size: 11px;
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
      box-shadow: none;
    }
    [data-theme='light'] .cgs-fits-slice-group {
      background: var(--bg-card, #f4f4f4);
      border-color: var(--border-subtle, rgba(0, 0, 0, 0.08));
    }
    .cgs-fits-slice-group[hidden] {
      display: none;
    }
    .cgs-fits-slice-label {
      min-width: 68px;
      color: var(--text-secondary);
    }
    .cgs-fits-slice-slider {
      width: 78px;
      height: 24px;
      accent-color: var(--accent, #38bdf8);
      cursor: pointer;
    }
    .cgs-fits-glass-icon {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      flex-shrink: 0;
      line-height: 0;
    }
    .cgs-fits-btn .hs-render-glass-icon,
    .cgs-fits-sync-pill .hs-render-glass-icon {
      flex-shrink: 0;
      display: block;
    }
    .cgs-fits-body {
      flex: 1 1 auto;
      width: 100%;
      max-width: none;
      min-height: 0;
      min-width: 0;
      display: flex;
      flex-direction: column;
      overflow: hidden;
      position: relative;
    }
    .cgs-fits-settings {
      position: relative;
      flex: 0 0 auto;
      display: flex;
      flex-wrap: wrap;
      gap: 8px 14px;
      padding: 6px 10px;
      min-width: 0;
      overflow: auto;
      border-bottom: 1px solid var(--border-subtle);
      font-size: 12px;
    }
    .cgs-fits-set-group { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
    .cgs-fits-set-h { margin: 0; font-size: 11px; font-weight: 600; color: var(--text-muted, inherit); }
    .cgs-fits-set-row { display: flex; flex-wrap: wrap; gap: 4px; }
    .cgs-fits-chip {
      min-height: 24px; min-width: 24px; padding: 2px 8px; border-radius: 6px; font-size: 11px; cursor: pointer;
      border: 1px solid var(--border-subtle); background: transparent; color: inherit;
    }
    .cgs-fits-chip[aria-pressed="true"] { border-color: var(--accent-border); background: var(--accent-soft); color: var(--accent-text); font-weight: 600; }
    .cgs-fits-chip:disabled { opacity: 0.4; cursor: not-allowed; }
    .cgs-fits-set-note[data-slot="est-note"] { min-height: 2.6em; }
    .cgs-fits-set-note { margin: 0; min-height: 1.3em; line-height: 1.3; font-size: 11px; opacity: 0.75; }
    .cgs-fits-check { display: flex; align-items: center; gap: 6px; }
    .cgs-fits-hist { width: 100%; height: 64px; display: block; }
    .cgs-fits-settings [disabled] { opacity: 0.5; }
    details.cgs-fits-set-group { display: block; }
    details.cgs-fits-set-group > :not(summary) { margin-top: 6px; }
    .cgs-fits-body > .obs2d-drawer > .obs2d-card.cgs-fits-values { flex: 0 0 auto; }
    .cgs-fits-set-h { cursor: pointer; list-style-position: inside; }
    .cgs-fits-set-h:focus-visible { outline: 2px solid var(--accent-blue, #38bdf8); outline-offset: 1px; }
    .cgs-fits-set-pair { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 4px; }
    .cgs-fits-set-trio { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 4px; }
    .cgs-fits-set-pair > *, .cgs-fits-set-trio > *, .cgs-fits-settings .cgs-fits-select { width: 100%; min-width: 0; box-sizing: border-box; }
    .cgs-fits-field { display: flex; flex-direction: column; gap: 2px; min-width: 0; font-size: 10.5px; color: var(--text-muted, inherit); }
    .cgs-fits-field[hidden] { display: flex; visibility: hidden; }
    .cgs-fits-field > .cgs-fits-num { width: 100%; box-sizing: border-box; }
    .cgs-fits-status { display: flex; align-items: flex-start; justify-content: space-between; gap: 6px; }
    /* Kept in view at the foot of the settings, so a message never moves the controls above it. */
    .cgs-fits-status.is-on {
      flex-wrap: wrap;
      position: sticky;
      bottom: -6px;
      z-index: 1;
      order: 99;
      margin-top: auto;
      padding: 6px 0;
      background: var(--bg-canvas);
      border-top: 1px solid var(--border-subtle);
    }
    .cgs-fits-status:not(.is-on) {
      position: absolute;
      top: 0;
      left: 0;
      width: 1px;
      height: 1px;
      padding: 0;
      margin: 0;
      overflow: hidden;
      clip: rect(0, 0, 0, 0);
      clip-path: inset(50%);
      white-space: nowrap;
      border: 0;
      pointer-events: none;
    }
    .cgs-fits-status .cgs-fits-set-note { min-height: 0; flex: 1 1 auto; overflow-wrap: anywhere; }
    .cgs-fits-bar { display: none; height: 6px; border-radius: 3px; background: var(--border-subtle); overflow: hidden; width: 100%; box-sizing: border-box; flex-shrink: 0; }
    .cgs-fits-bar.is-on { display: block; }
    .cgs-fits-bar[hidden] { display: none; }
    .cgs-fits-bar > i { display: block; height: 100%; width: 0; background: var(--accent-blue, #38bdf8); }
    .cgs-fits-num[aria-invalid="true"] { outline: 2px solid var(--accent-warn, #e8a33d); }
    .cgs-fits-set-note.is-error { color: var(--accent-warn, #e8a33d); opacity: 1; }
    .cgs-fits-status-actions { display: none; flex: 0 0 auto; margin-left: auto; }
    .cgs-fits-status-actions.is-on { display: grid; }
    .cgs-fits-status-actions[hidden] { display: none; }
    .cgs-fits-status-actions > * { grid-area: 1 / 1; }
    .cgs-fits-status [data-slot="cancel-btn"][hidden],
    .cgs-fits-status [data-slot="hosted-act"][hidden],
    .cgs-fits-status [data-slot="cancel-btn"][aria-hidden="true"],
    .cgs-fits-status [data-slot="hosted-act"][aria-hidden="true"] { display: none; }
    .cgs-fits-canvas-stage.has-cell-note { flex-direction: column; gap: 4px; }
    .cgs-fits-canvas-stage.has-cell-note .cgs-fits-canvas { height: auto; flex: 1 1 0; min-height: 0; }
    .cgs-fits-cell-note { display: none; flex: 0 0 auto; margin: 0; width: 100%; min-height: 2.6em; font-size: 11px; line-height: 1.3; color: var(--text-muted, inherit); overflow-wrap: anywhere; }
    .cgs-fits-canvas-stage.has-cell-note .cgs-fits-cell-note { display: block; }
    .cgs-fits-canvas-stage.has-cell-note .cgs-fits-cell-note[hidden] { display: block !important; visibility: hidden; }
    .cgs-fits-cell-warn { color: var(--accent-warn, #e8a33d); }
    [data-theme='light'] .cgs-fits-cell-warn, [data-theme='light'] .cgs-fits-set-note.is-error { color: #8a5300; }
    .cgs-fits-values-body { display: flex; flex-direction: column; gap: 8px; padding: 6px; min-width: 0; }
    .cgs-fits-readout { min-height: 1.3em; font-family: var(--font-mono); font-size: 10.5px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 70%; }
    .cgs-fits-hist-wrap { position: relative; width: 100%; height: 72px; }
    .cgs-fits-hist-wrap .cgs-fits-hist { position: absolute; inset: 0; width: 100%; height: 100%; }
    .cgs-fits-hist-handle {
      position: absolute; top: 0; bottom: 0; width: 12px; margin-left: -6px; cursor: ew-resize; touch-action: none; z-index: 2;
    }
    .cgs-fits-hist-handle::after {
      content: ''; position: absolute; top: 0; bottom: 0; left: 5px; width: 2px; background: var(--accent-warn, #e8a33d);
    }
    .cgs-fits-hist-handle:focus-visible { outline: 2px solid var(--accent-blue, #38bdf8); outline-offset: 1px; }
    .cgs-fits-hist-handle[aria-disabled="true"] { opacity: 0.35; cursor: default; }
    .cgs-fits-profile { width: 100%; height: 72px; display: block; color: var(--text-secondary, #aaa); }
    .cgs-fits-profile[hidden] { display: none; }
    .cgs-fits-num[aria-invalid="true"] { border-color: var(--accent-warn, #e8a33d); }
    .cgs-fits-body > .obs2d-pv-panel {
      flex-shrink: 0;
      height: clamp(148px, 24vh, 220px);
      min-height: 140px;
      margin: 0 6px 6px;
    }
    .cgs-fits-body > .obs2d-pv-panel.visible {
      height: 168px;
      min-height: 136px;
    }
    @media (max-height: 760px) {
      .cgs-fits-body > .obs2d-pv-panel.visible {
        height: 136px;
        min-height: 112px;
      }
    }
    @media (max-height: 680px) {
      .cgs-fits-body > .obs2d-pv-panel.visible {
        height: 112px;
        min-height: 96px;
      }
    }
    .cgs-fits-body > .obs2d-drawer {
      flex-shrink: 0;
      margin: 0 6px 6px;
    }
    .cgs-fits-canvas-stage {
      flex: 1 1 auto;
      width: 100%;
      max-width: none;
      min-width: 0;
      min-height: 0;
      position: relative;
      display: flex;
      align-items: center;
      justify-content: center;
      background: var(--bg-canvas);
      padding: 4px 6px;
      overflow: hidden;
    }
    .cgs-fits-canvas {
      display: block;
      width: 100%;
      height: 100%;
      border-radius: 8px;
      border: 1px solid var(--border-hairline);
      background: var(--canvas-bg, #171717);
      box-shadow: none;
      touch-action: none;
    }
    [data-theme='light'] .cgs-fits-canvas {
      background: var(--canvas-bg, #f4f4f4);
    }
    .cgs-fits-workspace.is-loading .cgs-fits-canvas {
      opacity: 0.88;
      pointer-events: auto;
      transition: opacity 140ms ease;
    }
    .cgs-fits-cmap-bar {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 6px 10px;
      padding: 5px 12px;
      border-bottom: 1px solid var(--border-subtle);
      background: var(--bg-surface, #212121);
      flex-shrink: 0;
      max-width: 100%;
      box-sizing: border-box;
      font-family: var(--font-sans);
    }
    [data-theme='light'] .cgs-fits-cmap-bar {
      background: var(--bg-surface, #ffffff);
      border-bottom-color: var(--border-subtle);
    }
    .obs2d-more-menu .cgs-fits-cmap-bar,
    [data-theme='light'] .obs2d-more-menu .cgs-fits-cmap-bar {
      padding: 6px 0 0;
      border-bottom: none;
      border-top: 1px solid var(--border-subtle);
      background: transparent;
    }
    .cgs-fits-cmap-group {
      display: inline-flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 5px;
      min-width: 0;
    }
    .cgs-fits-cmap-picker {
      position: relative;
      display: inline-flex;
      align-items: center;
    }
    .cgs-fits-cmap-trigger {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      min-height: 26px;
      min-width: 26px;
      padding: 0 8px;
      border-radius: 6px;
      border: 1px solid var(--border-hairline);
      background: var(--bg-rail, #171717);
      color: var(--text-primary);
      font-size: 11px;
      font-weight: 500;
      cursor: pointer;
      white-space: nowrap;
      transition: background 110ms ease, border-color 110ms ease;
    }
    [data-theme='light'] .cgs-fits-cmap-trigger {
      background: var(--bg-card, #f4f4f4);
      border-color: var(--border-subtle, rgba(0, 0, 0, 0.14));
      color: var(--text-primary);
    }
    .cgs-fits-cmap-trigger:hover {
      background: var(--bg-hover);
      border-color: var(--border-strong, rgba(255, 255, 255, 0.28));
    }
    .cgs-fits-cmap-swatch {
      display: inline-block;
      width: 44px;
      height: 11px;
      border-radius: 3px;
      border: 1px solid rgba(128, 128, 128, 0.35);
      flex-shrink: 0;
    }
    .cgs-fits-cmap-name {
      font-family: var(--font-mono);
      font-size: 10.5px;
    }
    .cgs-fits-cmap-caret {
      font-size: 9px;
      color: var(--text-secondary);
      margin-left: 1px;
    }
    .cgs-fits-cmap-popover {
      position: absolute;
      top: calc(100% + 4px);
      left: 0;
      z-index: 60;
      min-width: 236px;
      max-width: min(320px, calc(100vw - 24px));
      max-height: 320px;
      overflow-y: auto;
      padding: 6px;
      border-radius: 8px;
      border: 1px solid var(--border-subtle);
      background: var(--bg-surface, #1d1d1f);
      box-shadow: 0 10px 28px rgba(0, 0, 0, 0.42);
    }
    [data-theme='light'] .cgs-fits-cmap-popover {
      background: var(--bg-surface, #ffffff);
      border-color: var(--border-subtle, rgba(0, 0, 0, 0.14));
      box-shadow: 0 10px 28px rgba(15, 23, 42, 0.16);
    }
    .cgs-fits-cmap-popover[hidden] {
      display: none;
    }
    .cgs-fits-cmap-cat {
      margin-bottom: 6px;
    }
    .cgs-fits-cmap-cat:last-child {
      margin-bottom: 0;
    }
    .cgs-fits-cmap-cat-label {
      font-size: 9.5px;
      font-weight: 600;
      letter-spacing: 0.04em;
      text-transform: uppercase;
      color: var(--text-secondary);
      padding: 2px 6px 4px;
    }
    .cgs-fits-cmap-opt {
      display: flex;
      align-items: center;
      gap: 8px;
      width: 100%;
      min-height: 26px;
      padding: 3px 6px;
      border: 1px solid transparent;
      border-radius: 5px;
      background: transparent;
      color: var(--text-primary);
      font-size: 11px;
      cursor: pointer;
      text-align: left;
      transition: background 100ms ease, border-color 100ms ease;
    }
    .cgs-fits-cmap-opt:hover {
      background: var(--bg-hover);
    }
    .cgs-fits-cmap-opt[aria-selected='true'] {
      background: var(--bg-active, rgba(56, 189, 248, 0.14));
      border-color: var(--accent-blue, #38bdf8);
    }
    .cgs-fits-cmap-opt .cgs-fits-cmap-swatch {
      width: 64px;
      height: 12px;
    }
    .cgs-fits-cmap-btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      min-height: 26px;
      min-width: 26px;
      padding: 0 8px;
      border-radius: 6px;
      border: 1px solid var(--border-hairline);
      background: var(--bg-rail, #171717);
      color: var(--text-secondary);
      font-size: 10.5px;
      font-weight: 500;
      cursor: pointer;
      white-space: nowrap;
      transition: background 110ms ease, color 110ms ease, border-color 110ms ease;
    }
    [data-theme='light'] .cgs-fits-cmap-btn {
      background: var(--bg-card, #f4f4f4);
      border-color: var(--border-subtle, rgba(0, 0, 0, 0.14));
      color: var(--text-secondary);
    }
    .cgs-fits-cmap-btn:hover {
      color: var(--text-primary);
      background: var(--bg-hover);
    }
    .cgs-fits-cmap-btn[aria-pressed='true'] {
      color: var(--text-primary);
      background: var(--bg-active, rgba(56, 189, 248, 0.16));
      border-color: var(--accent-blue, #38bdf8);
    }
    .cgs-fits-scale-field {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      font-size: 10.5px;
      color: var(--text-secondary);
      white-space: nowrap;
    }
    .cgs-fits-scale-lbl {
      font-family: var(--font-mono);
      font-size: 10.5px;
      font-weight: 600;
      color: var(--text-secondary);
    }
    .cgs-fits-num {
      width: 72px;
      min-height: 24px;
      padding: 1px 5px;
      border-radius: 5px;
      border: 1px solid var(--border-hairline);
      background: var(--bg-rail, #171717);
      color: var(--text-primary);
      font-family: var(--font-mono);
      font-size: 10.5px;
      box-sizing: border-box;
    }
    [data-theme='light'] .cgs-fits-num {
      background: var(--bg-card, #f4f4f4);
      border-color: var(--border-subtle, rgba(0, 0, 0, 0.16));
      color: var(--text-primary);
    }
    .cgs-fits-range {
      width: 68px;
      min-height: 24px;
      accent-color: var(--accent-blue, #38bdf8);
      cursor: pointer;
    }
    .cgs-fits-cmap-trigger:focus-visible,
    .cgs-fits-cmap-opt:focus-visible,
    .cgs-fits-cmap-btn:focus-visible,
    .cgs-fits-num:focus-visible,
    .cgs-fits-range:focus-visible {
      outline: 2px solid var(--accent-blue, #38bdf8);
      outline-offset: 1px;
    }
    .cgs-fits-empty-state {
      position: absolute;
      inset: 16px;
      z-index: 6;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 10px;
      padding: 20px;
      text-align: center;
      pointer-events: auto;
    }
    .cgs-fits-empty-state[hidden] {
      display: none !important;
    }
    .cgs-fits-empty-card {
      max-width: 440px;
      padding: 18px 20px;
      border-radius: 10px;
      border: 1px solid var(--border-strong, rgba(148, 163, 184, 0.28));
      background: var(--bg-surface, #171a21);
      color: var(--text-primary, #f3f4f6);
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 8px;
      box-shadow: 0 10px 28px rgba(0, 0, 0, 0.35);
    }
    .cgs-fits-empty-title {
      margin: 0;
      font-size: 14px;
      font-weight: 600;
      color: var(--text-primary, #f3f4f6);
    }
    .cgs-fits-empty-desc {
      margin: 0;
      font-size: 12.5px;
      line-height: 1.45;
      color: var(--text-secondary, #cbd5e1);
    }
    .cgs-fits-empty-actions {
      display: flex;
      align-items: center;
      justify-content: center;
      flex-wrap: wrap;
      gap: 8px;
      margin-top: 4px;
    }
    .cgs-fits-empty-btn {
      min-height: 28px;
      padding: 0 12px;
      border-radius: 6px;
      border: 1px solid var(--border-strong, rgba(148, 163, 184, 0.35));
      background: var(--bg-surface-2, #1f2430);
      color: var(--text-primary, #f3f4f6);
      font-family: inherit;
      font-size: 12px;
      font-weight: 500;
      cursor: pointer;
    }
    .cgs-fits-empty-btn:hover {
      background: var(--bg-hover, #2a3140);
    }
    .cgs-fits-empty-btn.is-primary {
      background: #1d5fa3;
      border-color: #1d5fa3;
      color: #ffffff;
      font-weight: 600;
    }
    .cgs-fits-empty-btn.is-primary:hover {
      background: #174d85;
    }
    .cgs-fits-empty-btn:focus-visible {
      outline: 2px solid var(--accent, #38bdf8);
      outline-offset: 2px;
    }
    @media (max-width: 1320px) {
      .cgs-fits-header {
        padding: 5px 10px;
        gap: 6px 8px;
      }
      .cgs-fits-select,
      .cgs-fits-btn,
      .cgs-fits-sync-pill {
        height: 25px;
        padding: 0 7px;
        font-size: 11px;
      }
      .cgs-fits-canvas-stage {
        padding: 4px 6px;
      }
      .cgs-fits-body > .obs2d-drawer {
        margin: 0 6px 6px;
      }
    }
    @media (max-width: 960px) {
      .cgs-fits-header {
        padding: 4px 8px;
        gap: 4px 6px;
      }
      .cgs-fits-actions {
        gap: 4px;
      }
      .cgs-fits-select,
      .cgs-fits-btn,
      .cgs-fits-sync-pill {
        height: 24px;
        padding: 0 6px;
        font-size: 10.5px;
      }
      .cgs-fits-canvas-stage {
        padding: 4px 4px;
      }
      .cgs-fits-body > .obs2d-drawer {
        margin: 0 4px 4px;
      }
      .cgs-fits-cmap-bar {
        padding: 4px 8px;
        gap: 4px 6px;
      }
      .cgs-fits-cmap-trigger,
      .cgs-fits-cmap-btn {
        min-height: 24px;
        padding: 0 6px;
        font-size: 10px;
      }
      .cgs-fits-num {
        width: 62px;
      }
      .cgs-fits-range {
        width: 54px;
      }
    }
    /* Phones: the settings scroll in their own share, the map keeps the rest. */
    @media (max-width: 719.98px) {
      .cgs-fits-body > .cgs-fits-settings { max-height: 40%; }
      .cgs-fits-body > .cgs-fits-canvas-stage { min-height: 40%; }
    }
    /* From 720px (a 1024px screen at 125 percent zoom is 819px): dock inspector & PV panel in a collapsible right rail so the
       2D map canvas claims full vertical height and eliminates wasted left/right whitespace. */
    @media (min-width: 720px) {
      .cgs-fits-body {
        display: grid;
        grid-template-columns: clamp(208px, 17vw, 300px) minmax(0, 1fr) clamp(264px, 21vw, 360px);
        grid-template-rows: minmax(0, 1fr) auto;
        gap: 0;
      }
      .cgs-fits-body.is-rail-collapsed,
      .cgs-fits-body:has(> .obs2d-drawer.collapsed):not(:has(> .obs2d-pv-panel.visible)) {
        grid-template-columns: clamp(208px, 17vw, 300px) minmax(0, 1fr);
      }
      .cgs-fits-body > .cgs-fits-settings {
        grid-column: 1;
        grid-row: 1 / -1;
        flex-direction: column;
        flex-wrap: nowrap;
        border-bottom: none;
        border-right: 1px solid var(--border-subtle);
        overflow-y: auto;
        overflow-x: hidden;
        align-content: flex-start;
      }
      .cgs-fits-body > .cgs-fits-canvas-stage {
        grid-column: 2;
        grid-row: 1 / -1;
        padding: 4px 6px;
      }
      .cgs-fits-body > .obs2d-drawer {
        grid-column: 3;
        grid-row: 1;
        display: flex;
        flex-direction: column;
        height: auto;
        min-height: 0;
        margin: 0;
        padding: 6px 8px;
        gap: 8px;
        border-top: none;
        border-left: 1px solid var(--border-subtle);
        overflow-y: auto;
        overflow-x: hidden;
      }
      .cgs-fits-body > .obs2d-drawer.collapsed {
        display: none;
      }
      .cgs-fits-body > .obs2d-drawer > .obs2d-card {
        flex: 1 1 0;
        min-height: 176px;
      }
      .cgs-fits-body > .obs2d-drawer .obs2d-profiler-body {
        grid-template-columns: minmax(0, 1fr);
        grid-template-rows: repeat(2, minmax(0, 1fr));
        gap: 6px;
        padding: 6px;
      }
      .cgs-fits-body > .obs2d-drawer .obs2d-stats-body {
        grid-template-columns: minmax(0, 1fr);
        grid-template-rows: auto minmax(76px, 1fr);
        gap: 6px;
        padding: 6px;
      }
      .cgs-fits-body > .obs2d-pv-panel.visible {
        grid-column: 3;
        grid-row: 2;
        height: clamp(168px, 30vh, 260px);
        min-height: 136px;
        margin: 0;
        border-radius: 0;
        border: none;
        border-top: 1px solid var(--border-subtle);
        border-left: 1px solid var(--border-subtle);
      }
      .cgs-fits-body:has(> .obs2d-drawer.collapsed) > .obs2d-pv-panel.visible {
        grid-row: 1 / -1;
        height: auto;
        min-height: 0;
        border-top: none;
      }
    }
    /* Under 1280px a third column would halve the map: the inspector shares the settings column, the PV
       panel sits under the map. */
    @media (min-width: 720px) and (max-width: 1279.98px) {
      .cgs-fits-body,
      .cgs-fits-body.is-rail-collapsed,
      .cgs-fits-body:has(> .obs2d-drawer.collapsed):not(:has(> .obs2d-pv-panel.visible)) {
        grid-template-columns: 208px minmax(0, 1fr);
        grid-template-rows: minmax(0, 1fr) minmax(0, 1fr);
      }
      /* Room for "Clear (1)" beside the widest active tool, so the row never wraps when a region is drawn. */
      .cgs-fits-workspace .obs2d-toolbar {
        padding: 5px 6px;
      }
      .cgs-fits-body:has(> .obs2d-pv-panel.visible) {
        grid-template-rows: minmax(0, 3fr) minmax(0, 2fr);
      }
      .cgs-fits-body > .cgs-fits-settings {
        grid-row: 1;
      }
      .cgs-fits-body:has(> .obs2d-drawer.collapsed) > .cgs-fits-settings {
        grid-row: 1 / -1;
      }
      .cgs-fits-body > .obs2d-drawer {
        grid-column: 1;
        grid-row: 2;
        border-left: none;
        border-right: 1px solid var(--border-subtle);
        border-top: 1px solid var(--border-subtle);
      }
      .cgs-fits-body > .obs2d-drawer > [data-obs2d-stats-card] {
        order: -1;
      }
      .cgs-fits-body:has(> .obs2d-pv-panel.visible) > .cgs-fits-canvas-stage {
        grid-row: 1;
      }
      .cgs-fits-body > .obs2d-pv-panel.visible,
      .cgs-fits-body:has(> .obs2d-drawer.collapsed) > .obs2d-pv-panel.visible {
        grid-column: 2;
        grid-row: 2;
        height: auto;
        min-height: 0;
        border-left: none;
        border-top: 1px solid var(--border-subtle);
      }
    }
  
    @media (prefers-reduced-motion: reduce) {
      .cgs-fits-select,
      .cgs-fits-btn,
      .cgs-fits-sync-pill,
      .cgs-fits-cmap-trigger,
      .cgs-fits-cmap-opt,
      .cgs-fits-cmap-btn,
      .cgs-fits-workspace.is-loading .cgs-fits-canvas {
        animation: none !important;
        transition: none !important;
      }
    }
`;
  document.head.appendChild(style);
}

export const PV_NONE_STARS = 'No PV diagram for a star map: the server cuts the gas. Set Particles to Gas';
export const PV_NONE_HOSTED = 'No PV diagram for this object: its hosted pack has no cell-level velocities';

export class FitsWorkspace {
  readonly el: HTMLElement;
  private readonly opts: FitsWorkspaceOptions;
  private active = false;
  private readonly syncCtrl: Live2DSyncController;
  private loadedFits: ParsedSimpleFits2D | null = null;
  private currentMap: Map2DDescriptor | null = null;
  private referenceMap: Map2DDescriptor | null = null;
  /** Object, field and axis of what is on the canvas (a map, or the note in its place). */
  private shownKey = '';
  private blinkFrameIdx = 0;
  private inspector: Observatory2DInspector;
  private bodyEl!: HTMLElement;
  private canvasStageEl!: HTMLElement;
  private canvasEl!: HTMLCanvasElement;
  private titleEl!: HTMLElement;
  private metaEl!: HTMLElement;
  private syncBtnEl!: HTMLButtonElement;
  private syncLabelEl!: HTMLElement;
  private axisIconEl!: HTMLElement;
  private axisGroupEl!: HTMLElement;
  private fieldSelectEl!: HTMLSelectElement;
  private ytModeSelectEl!: HTMLSelectElement;
  private sliceOffsetGroupEl!: HTMLElement;
  private sliceOffsetLabelEl!: HTMLElement;
  private sliceOffsetSliderEl!: HTMLInputElement;
  private fileInputEl!: HTMLInputElement;
  private cmapBarEl!: HTMLElement;
  private cmapTriggerEl!: HTMLButtonElement;
  private cmapTriggerSwatchEl!: HTMLElement;
  private cmapTriggerLabelEl!: HTMLElement;
  private cmapPopoverEl!: HTMLElement;
  private cmapInvertBtnEl!: HTMLButtonElement;
  private vminInputEl!: HTMLInputElement;
  private vminSliderEl!: HTMLInputElement;
  private vmaxInputEl!: HTMLInputElement;
  private vmaxSliderEl!: HTMLInputElement;
  private customColormap: Colormap2DId | null = null;
  private cmapInverted = false;
  private customLimits: [number, number] | null = null;
  private sliderBounds: [number, number] = [0, 1];
  private cmapPopoverOpen = false;
  private lastSyncedCmapKey = '';
  private detachCmapDocListeners: (() => void) | null = null;
  private emptyStateEl!: HTMLElement;
  private emptyTitleEl!: HTMLElement;
  private emptyDescEl!: HTMLElement;
  private emptyHostedCellsBtn!: HTMLButtonElement;
  private emptyExampleBtn!: HTMLButtonElement;
  private emptySwitchNhBtn!: HTMLButtonElement;
  private ytMode: Volume2DDisplayMode = 'column';
  private ytModePinnedByUser = false;
  /** Settings-column choices: kept across objects and reloads, never reset by an object change. */
  private prefs: Maps2DPrefs = loadMaps2DPrefs();
  private limits: MapsLimits = LEGACY_MAP_LIMITS;
  /** The real-cell map on screen: which object and what the server said about it; null when the map is anything else. */
  private cellMap: { objId: string; prov: HostedProvenance } | null = null;
  /** Disk frame of the hosted object: its cube and its real cells share it. */
  private hostedRows: { objId: string; rows: NonNullable<ReturnType<typeof hostedCubeFrame.get>> } | null = null;
  /** Virial radius the server used for the shown object [kpc]. */
  private rvirKpc: { objId: string; kpc: number } | null = null;
  /** Cube of the preview now on screen, for its label. */
  private cubePreview: { dim: number; voxelKpc: number } | null = null;
  private hostedBusy = false;
  private hostedStatus = '';
  /** Large download waiting for one click. */
  private hostedAsk: { objId: string; bytes: number } | null = null;
  /** The one button next to the status: Start, Retry or Use Fast. */
  private hostedAct: { label: string; run: () => void } | null = null;
  private hostedApproved = new Set<string>();
  private estimate: MapEstimate | null = null;
  private estimateError = '';
  private estimateTimer: ReturnType<typeof setTimeout> | null = null;
  private estimateAbort: AbortController | null = null;
  /** Estimated progress 0 to 1 of a running map job; null when no job runs. */
  private jobProgress: number | null = null;
  private contourCache: { map: Map2DDescriptor; key: string; lines: number[][] } | null = null;
  private vectorData: { key: string; arrows: Arrow[]; maxMag: number; w: number; h: number; unit: string } | null = null;
  private vectorNote = '';
  private vectorAbort: AbortController | null = null;
  /** Plain text of the last refused or failed map request; empty when the last one worked. */
  private mapError = '';
  /** The last request got no answer from the server; asked again until it does. */
  private offline = false;
  private serverTimer: ReturnType<typeof setTimeout> | null = null;
  private serverCheckMs = 5000;
  /** Projection of the shown server map, `ortho` for everything else. */
  private shownProjection = 'ortho';
  private renderStartedAt = 0;
  private renderSize = '';
  private progressTimer: ReturnType<typeof setInterval> | null = null;
  private valuesEl!: HTMLElement;
  /** Hand-set vmin/vmax per field, kept when the object changes; presets and Reset clear it. */
  private readonly manualLimits = new Map<string, [number, number]>();
  private lastServerNote = '';
  private settingsEl!: HTMLElement;
  private sliceOffsetFrac = 0.5;
  private activeVolumeCube: VolumeCube | null = null;
  private activeWeightCube: VolumeCube | null = null;
  private activeSigmaCube: VolumeCube | null = null;
  private activeVolumeMeta: {
    objId: string;
    field: Map2DFieldId;
    dim: number;
    source: VolumeCube['source'];
  } | null = null;
  private readonly volumeCubeCache = new Map<string, VolumeCube>();
  /** Catalog entry of the store's selected hosted sightline, resolved for the 2D overlay. */
  private hostedRayEntry: { objId: string; sid: string; entry: HostedSightlineEntry | null } | null = null;
  /** Shown instead of a map when the selected object has no map for this field. */
  private noMapText: string | null = null;
  private detachCanvas: (() => void) | null = null;
  private detachViewport: (() => void) | null = null;
  private ro: ResizeObserver | null = null;
  private unsubStore: (() => void) | null = null;
  private fetchAbort: AbortController | null = null;
  private levelsAbort: AbortController | null = null;
  private fetchGen = 0;
  /** Bumped by every volume-cube map request; a projection result is applied only if it is still the latest. */
  private projGen = 0;
  /** Projections running in the worker, and whether a fetch pipeline is running: loading = either. */
  private projInFlight = 0;
  private fetching = false;
  private loading = false;
  private inFlightDone: (() => void) | null = null;
  private loadingHairlineEl: HTMLElement | null = null;
  private computingPillEl: HTMLElement | null = null;
  private needsRefresh = true;
  private rafId: number | null = null;
  private redrawRafId: number | null = null;
  private destroyed = false;
  private readonly listenerAc = new AbortController();
  private exportAbort: AbortController | null = null;
  private readonly exportRevokeTimers = new Set<ReturnType<typeof setTimeout>>();
  private readonly pendingExportUrls = new Set<string>();
  private particleLimitsGen = 0;
  private ds9LoadGen = 0;
  private viewport: Map2DViewport = { ...DEFAULT_MAP_2D_VIEWPORT };
  private hostedLevels: { objId: string; field: Map2DFieldId; levels: HostedGasLevelInfo[] } | null = null;
  private fineOverlay: {
    objId: string;
    field: Map2DFieldId;
    axis: Map2DAxisId;
    mode: Volume2DDisplayMode;
    sliceIndex?: number;
    levelKey: string;
    halfExtentKpc: number;
    coarseHalfKpc: number;
    width: number;
    height: number;
    values: Float64Array;
    yUp: boolean;
    fineCube: VolumeCube;
    fineWeightCube: VolumeCube | null;
  } | null = null;
  private fineRasterCache: {
    overlay: NonNullable<FitsWorkspace['fineOverlay']>;
    key: string;
    canvas: HTMLCanvasElement;
  } | null = null;
  private fineLevelAbort: AbortController | null = null;
  private fineLevelTimer: ReturnType<typeof setTimeout> | null = null;
  private fineGen = 0;
  private rasterCache: {
    map: Map2DDescriptor;
    key: string;
    canvas: HTMLCanvasElement;
    stretchLo: number;
    stretchHi: number;
    stretchCtx: StretchContext;
  } | null = null;
  private frameALimits: { map: Map2DDescriptor; key: string; limits: [number, number] } | null = null;

  constructor(opts: FitsWorkspaceOptions = {}) {
    ensureFitsWorkspaceStyles();
    this.opts = opts;
    this.syncCtrl = new Live2DSyncController(store.get().activeField, 'xy');

    this.el = document.createElement('section');
    this.el.id = 'cgs-ws-panel-fits';
    this.el.className = 'cgs-fits-workspace';
    this.el.setAttribute('role', 'tabpanel');
    this.el.setAttribute('aria-labelledby', 'cgs-ws-tab-fits');
    this.el.setAttribute('aria-label', '2D Maps Workspace');
    this.el.dataset.workspacePanel = 'fits';

    this.inspector = new Observatory2DInspector({
      scopeId: 'ws-fits',
      initialStretch: 'zscale',
      enablePvSlit: true,
      hideExportFitsButton: true,
      isHostOpen: () => this.active,
      getActiveMap: () => this.getDisplayMap(),
      blinkFrameCount: 2,
      onBlinkStep: (frameIdx) => {
        this.blinkFrameIdx = frameIdx;
        this.updateHeaderMeta();
      },
      onRedraw: () => {
        this.redrawCanvas();
        this.syncColorbarStudioUi();
      },
      onToolChange: () => {
        this.syncCanvasCursor();
        this.emitStatusChange();
      },
      onNotify: this.opts.onNotify,
    });

    this.render();
    this.syncToolbarUi();

    window.addEventListener(CAST_LINE_EVENT, this.onCastLine);
    this.unsubStore = store.subscribe((st, changed) => {
      if (this.syncCtrl.isLiveSynced()) {
        let needsFetch = false;
        if (changed.has('activeField')) {
          const res = this.syncCtrl.onStoreFieldChanged(st.activeField);
          // Also refreshes the sync pill when the 3D field has no 2D map (field kept, no fetch).
          this.syncToolbarUi();
          if (res.changed) needsFetch = true;
        }
        if (changed.has('activeObject') || changed.has('activeScale') || changed.has('engineMode')) {
          if (changed.has('activeObject')) {
            this.resetViewport(false);
            this.hostedLevels = null;
          }
          needsFetch = true;
        }
        if (changed.has('cloudyModel') && !this.loadedFits && isIon2DField(this.syncCtrl.getSnapshot().field)) {
          needsFetch = true;
        }
        if (needsFetch) {
          if (this.active) {
            this.refreshFromActiveObject();
          } else {
            this.needsRefresh = true;
          }
          return;
        }
        if (changed.has('ray') && this.active) {
          this.redrawCanvas();
        }
      } else if (changed.has('cloudyModel') && !this.loadedFits && isIon2DField(this.syncCtrl.getSnapshot().field)) {
        if (this.active) {
          this.refreshFromActiveObject();
        } else {
          this.needsRefresh = true;
        }
        return;
      }

      if (changed.has('colorblindSafe') && st.colorblindSafe) {
        this.customColormap = null;
      }
      if (
        this.active &&
        (changed.has('theme') || changed.has('colorblindSafe') || changed.has('transfer'))
      ) {
        this.syncColorbarStudioUi();
        this.redrawCanvas();
        this.inspector.redrawInspectorCanvases();
      }
    });
  }

  private render(): void {
    const snap = this.syncCtrl.getSnapshot();
    const axisPillsHtml = MAP_2D_AXES.map((a) => {
      const shortAxis = a.id.toUpperCase();
      const checked = a.id === snap.axis;
      return `<button
        type="button"
        class="cgs-fits-axis-btn"
        role="radio"
        aria-checked="${checked ? 'true' : 'false'}"
        tabindex="${checked ? '0' : '-1'}"
        data-axis="${a.id}"
        data-tooltip="Project 2D map onto the ${escapeHtml(a.label)} plane"
      >${shortAxis}</button>`;
    }).join('');
    const fieldOptionsHtml = MAP_2D_FIELDS.map(
      (f) =>
        `<option value="${f.id}"${f.id === snap.field ? ' selected' : ''}>${escapeHtml(f.label)}</option>`,
    ).join('');

    this.el.innerHTML = `
      <div class="cgs-fits-header">
        <div class="cgs-fits-title-group">
          <span class="cgs-fits-title" data-slot="fits-title">2D Maps</span>
          <span class="cgs-fits-meta" data-slot="fits-meta">Live 3D Sync</span>
        </div>
        <div class="cgs-fits-actions">
          <button
            type="button"
            class="cgs-fits-sync-pill is-synced"
            data-action="toggle-sync-3d"
            aria-pressed="true"
            data-tooltip="Live 3D Sync: automatically tracks the active 3D object, field, and sightline. Click while viewing a local FITS file to return to live 3D projection."
          >
            <span class="cgs-fits-sync-dot" aria-hidden="true"></span>
            ${renderControlGlassIcon('map-live-sync', 18)}
            <span data-slot="sync-label">3D Sync</span>
          </button>
          <span class="cgs-fits-axis-group">
            <span class="cgs-fits-glass-icon" data-slot="axis-icon">${renderControlGlassIcon(axisGlassIcon(snap.axis), 18)}</span>
            <div
              class="cgs-fits-axis-pills cgs-swipe-pills"
              data-slot="axis-select"
              role="radiogroup"
              aria-label="2D projection axis"
            >
              ${axisPillsHtml}
            </div>
          </span>
          <select
            class="cgs-fits-select"
            data-slot="field-select"
            aria-label="2D projection field"
            data-tooltip="Select physical field or ion column density for 2D projection"
          >
            ${fieldOptionsHtml}
          </select>
          <select
            class="cgs-fits-select"
            data-slot="yt-mode-select"
            aria-label="2D yt projection or slice mode"
            data-tooltip="Choose yt 2D map mode: Column Projection (LOS integral), Density-Weighted Projection, 1-voxel SlicePlot, or Max-Intensity Projection"
          >
            <option value="column">Projection (Column)</option>
            <option value="density_weighted">Density-Weighted</option>
            <option value="slice">Slice (yt)</option>
            <option value="max">Max (MIP)</option>
          </select>
          <span class="cgs-fits-slice-group" data-slot="slice-offset-group" hidden>
            <span class="cgs-fits-slice-label" data-slot="slice-offset-label">Slice 128/256</span>
            <input
              type="range"
              class="cgs-fits-slice-slider"
              data-slot="slice-offset-slider"
              min="0"
              max="100"
              step="1"
              value="50"
              aria-label="Slice depth offset"
              data-tooltip="Scrub 1-voxel yt.SlicePlot depth plane through the 3D simulation volume"
            />
          </span>
          <span class="cgs-fits-action-sep" aria-hidden="true"></span>
          <button
            type="button"
            class="cgs-fits-btn"
            data-action="open-fits-file"
            data-tooltip="Open local 2D FITS image (.fits, .fits.gz) or DS9 region file (.reg)"
          >${renderControlGlassIcon('map-open-fits', 18)}<span>Open</span></button>
          <button
            type="button"
            class="cgs-fits-btn"
            data-action="open-ifu-cube"
            data-tooltip="Launch 3D MUSE and KCWI IFU emission cube viewer"
          >${renderControlGlassIcon('map-ifu-cube', 18)}<span>IFU</span></button>
          <span class="cgs-fits-action-sep" aria-hidden="true"></span>
          <button
            type="button"
            class="cgs-fits-btn"
            data-action="export-fits"
            data-tooltip="Export active 2D map as FITS with WCS headers"
          >${renderControlGlassIcon('export-fits', 18)}<span>FITS</span></button>
          <button
            type="button"
            class="cgs-fits-btn"
            data-action="export-png"
            data-tooltip="Save 2D map canvas as a high-resolution PNG image"
          >${renderControlGlassIcon('export-png', 18)}<span>PNG</span></button>
          <input type="file" data-slot="fits-file-input" accept=".fits,.fit,.fts,.fits.gz,.reg" hidden />
        </div>
      </div>
      <div class="cgs-fits-body" data-slot="fits-body">
        <aside class="cgs-fits-settings" data-slot="maps-settings" aria-label="Map settings">
          <div class="cgs-fits-status" data-slot="status-box">
            <p class="cgs-fits-set-note" data-slot="status-note" role="status" aria-live="polite"></p>
            <div class="cgs-fits-status-actions" data-slot="status-actions" hidden aria-hidden="true">
              <button type="button" class="cgs-fits-chip" data-slot="cancel-btn" hidden aria-hidden="true" tabindex="-1" disabled data-tooltip="Stop this request">Cancel</button>
              <button type="button" class="cgs-fits-chip" data-slot="hosted-act" hidden aria-hidden="true" tabindex="-1" disabled data-tooltip="Real cells of this object">Start</button>
            </div>
            <div class="cgs-fits-bar" data-slot="job-bar" role="progressbar" aria-label="Estimated progress of the map job" aria-valuemin="0" aria-valuemax="100" aria-hidden="true" hidden><i data-slot="job-fill"></i></div>
          </div>
          <details class="cgs-fits-set-group" open>
            <summary class="cgs-fits-set-h">Color scale</summary>
            <div class="cgs-fits-set-pair">
              <label class="cgs-fits-field"><span>vmin</span><input type="text" inputmode="decimal" class="cgs-fits-num" data-slot="set-vmin" aria-label="Colorbar minimum value (vmin)" data-tooltip="Lowest value on the color scale. Enter applies it" /></label>
              <label class="cgs-fits-field"><span>vmax</span><input type="text" inputmode="decimal" class="cgs-fits-num" data-slot="set-vmax" aria-label="Colorbar maximum value (vmax)" data-tooltip="Highest value on the color scale. Enter applies it" /></label>
            </div>
            <p class="cgs-fits-set-note is-error" data-slot="range-note" role="status" aria-live="polite"></p>
            <div class="cgs-fits-set-pair">
              <select class="cgs-fits-select" data-slot="auto-select" aria-label="Auto range" data-tooltip="Auto range from the shown map, in percentiles, or min and max. 15 to 99.5 is the temet default">
                <option value="p1_99">1 to 99</option>
                <option value="minmax">Min max</option>
                <option value="temet">15 to 99.5</option>
              </select>
              <button type="button" class="cgs-fits-chip" data-slot="auto-reset" data-tooltip="Back to the last auto range">Last auto</button>
            </div>
          </details>
          <details class="cgs-fits-set-group" open>
            <summary class="cgs-fits-set-h">Pixels</summary>
            <div class="cgs-fits-set-row" data-slot="pix-presets" role="group" aria-label="Pixels per side">
              ${MAPS2D_PIX_PRESETS.map((n) => `<button type="button" class="cgs-fits-chip" data-pix="${n}" aria-pressed="false">${n}</button>`).join('')}
            </div>
            <label class="cgs-fits-check" data-slot="rect-label" data-tooltip="Different width and height, pixels stay square">
              <input type="checkbox" data-slot="rect-toggle" />
              <span>Rectangular</span>
            </label>
            <div class="cgs-fits-set-pair">
              <label class="cgs-fits-field"><span data-slot="pix-cap">Side</span><input type="number" class="cgs-fits-num" data-slot="pix-input" step="1" min="16" aria-label="Pixels per side" data-tooltip="Pixels per side of the server map" /></label>
              <label class="cgs-fits-field" data-slot="pix-y-field" hidden><span>Height</span><input type="number" class="cgs-fits-num" data-slot="pix-y-input" step="1" min="16" aria-label="Pixels in height" data-tooltip="Pixels in height" /></label>
            </div>
            <button type="button" class="cgs-fits-chip" data-slot="match-canvas" data-tooltip="Pixels that fill this canvas one to one">Match canvas</button>
            <p class="cgs-fits-set-note" data-slot="pix-note" role="status" aria-live="polite"></p>
            <p class="cgs-fits-set-note" data-slot="est-note" role="status" aria-live="polite"></p>
            <label class="cgs-fits-check" data-slot="demo-label" data-tooltip="Draw the server demo halo with every option, instead of this object">
              <input type="checkbox" data-slot="demo-toggle" />
              <span>Server demo halo</span>
            </label>
          </details>
          <details class="cgs-fits-set-group" open>
            <summary class="cgs-fits-set-h">Particles</summary>
            <select class="cgs-fits-select" data-slot="particle-select" aria-label="Particle type" data-tooltip="Which particles the map is made from">
              <option value="gas">Gas</option>
              <option value="star">Stars</option>
              <option value="dm">Dark matter</option>
            </select>
            <select class="cgs-fits-select" data-slot="particle-field-select" aria-label="Star map field" data-tooltip="What the star map shows" hidden></select>
            <p class="cgs-fits-set-note" data-slot="particle-note" role="status" aria-live="polite"></p>
            <select class="cgs-fits-select" data-slot="cell-set-select" aria-label="Cell set" data-tooltip="Which cells are mapped">
              <option value="all">All loaded cells</option>
              <option value="fof">FoF halo</option>
              <option value="subhalo">Bound to subhalo</option>
            </select>
          </details>
          <details class="cgs-fits-set-group" open>
            <summary class="cgs-fits-set-h">Projection</summary>
            <select class="cgs-fits-select" data-slot="projection-select" aria-label="Projection type" data-tooltip="Flat view, or the whole sky seen from the centre">
              <option value="ortho">Orthographic</option>
              <option value="equirectangular">Equirectangular</option>
              <option value="mollweide">Mollweide</option>
              <option value="azimuthal">Azimuthal</option>
            </select>
            <select class="cgs-fits-select" data-slot="method-select" aria-label="Map method" data-tooltip="How cells combine along the line of sight">
              <option value="auto">Follow toolbar</option>
              <option value="column">Column</option>
              <option value="weighted">Weighted</option>
              <option value="slice">Slice</option>
              <option value="maxip">Maximum</option>
              <option value="minip">Minimum</option>
              <option value="maxip_temet">Maximum, temet rule</option>
              <option value="minip_temet">Minimum, temet rule</option>
              <option value="histo">Nearest bin</option>
              <option value="histo_maxip">Nearest bin maximum</option>
              <option value="histo_minip">Nearest bin minimum</option>
              <option value="voronoi_slice">Voronoi slice</option>
            </select>
            <select class="cgs-fits-select" data-slot="weight-select" aria-label="Weight field" data-tooltip="Weight of a weighted or slice map"></select>
            <label class="cgs-fits-field"><span>Depth kpc</span><input type="number" class="cgs-fits-num" data-slot="depth-input" step="any" min="0" aria-label="Depth in kpc" data-tooltip="Depth or slice thickness in kpc, 0 for the default" /></label>
          </details>
          <details class="cgs-fits-set-group" open>
            <summary class="cgs-fits-set-h">Kernel</summary>
            <select class="cgs-fits-select" data-slot="kernel-select" aria-label="Deposition kernel" data-tooltip="Fast, or exact cubic or Wendland kernel integration">
              <option value="fast">Fast</option>
              <option value="exact_cubic">Exact cubic</option>
              <option value="exact_wendland">Exact Wendland</option>
            </select>
            <select class="cgs-fits-select" data-slot="hsml-preset-select" aria-label="Smoothing preset" data-tooltip="Smoothing size: HaloSight uses the simulation kernel where known, else 2 cell radii; temet 2.5 cell radii">
              <option value="halosight">HaloSight smoothing</option>
              <option value="temet">temet smoothing</option>
              <option value="custom" disabled>Custom smoothing</option>
            </select>
            <div class="cgs-fits-set-pair">
              <label class="cgs-fits-field"><span>Size factor</span><input type="number" class="cgs-fits-num" data-slot="hsml-input" step="any" min="0.01" aria-label="Smoothing length factor" data-tooltip="Smoothing length factor, 1 keeps the stored sizes" /></label>
              <label class="cgs-fits-field"><span>Smooth kpc</span><input type="number" class="cgs-fits-num" data-slot="smooth-input" step="any" min="0" aria-label="Gaussian smoothing FWHM in kpc" data-tooltip="Gaussian smoothing FWHM in kpc, 0 for none" /></label>
            </div>
          </details>
          <details class="cgs-fits-set-group" open>
            <summary class="cgs-fits-set-h">Field of view</summary>
            <div class="cgs-fits-set-pair">
              <label class="cgs-fits-field"><span>Width</span><input type="number" class="cgs-fits-num" data-slot="width-input" step="any" aria-label="Field of view width" data-tooltip="Width of the field of view" /></label>
              <select class="cgs-fits-select" data-slot="unit-select" aria-label="Field of view unit" data-tooltip="Unit of the width">
                <option value="rvir">Rvir</option>
                <option value="kpc">kpc</option>
                <option value="pc">pc</option>
                <option value="arcsec">arcsec</option>
                <option value="arcmin">arcmin</option>
              </select>
            </div>
            <p class="cgs-fits-set-note is-error" data-slot="width-note" role="status" aria-live="polite"></p>
            <div class="cgs-fits-set-trio">
              <label class="cgs-fits-field"><span>Right kpc</span><input type="number" class="cgs-fits-num" data-slot="shift-x-input" step="any" aria-label="Shift right in kpc" data-tooltip="Move the centre right, kpc" /></label>
              <label class="cgs-fits-field"><span>Up kpc</span><input type="number" class="cgs-fits-num" data-slot="shift-y-input" step="any" aria-label="Shift up in kpc" data-tooltip="Move the centre up, kpc" /></label>
              <label class="cgs-fits-field"><span>Depth kpc</span><input type="number" class="cgs-fits-num" data-slot="shift-z-input" step="any" aria-label="Shift along the line of sight in kpc" data-tooltip="Move the slice plane or depth window along the line of sight, kpc" /></label>
            </div>
          </details>
          <details class="cgs-fits-set-group" open>
            <summary class="cgs-fits-set-h">View angles</summary>
            <div class="cgs-fits-set-row" data-slot="view-presets" role="group" aria-label="View presets">
              <button type="button" class="cgs-fits-chip" data-view-preset="face" aria-pressed="false" data-tooltip="Face-on, no tilt from the base view">Face-on</button>
              <button type="button" class="cgs-fits-chip" data-view-preset="edge" aria-pressed="false" data-tooltip="Edge-on, tilted 90 degrees from the base view">Edge-on</button>
              <button type="button" class="cgs-fits-chip" data-view-preset="oblique" aria-pressed="false" data-tooltip="Oblique, tilt 60 and turn 45 degrees">Oblique</button>
            </div>
            <div class="cgs-fits-set-pair">
              <label class="cgs-fits-field"><span>Tilt deg</span><input type="number" class="cgs-fits-num" data-slot="incl-input" step="any" aria-label="Inclination in degrees" data-tooltip="Tilt from the base view in degrees, face plus 90 is edge-on" /></label>
              <label class="cgs-fits-field"><span>Turn deg</span><input type="number" class="cgs-fits-num" data-slot="azim-input" step="any" aria-label="Azimuth in degrees" data-tooltip="Turn about the base line of sight in degrees" /></label>
            </div>
          </details>
          <details class="cgs-fits-set-group" open>
            <summary class="cgs-fits-set-h">Overlays</summary>
            <label class="cgs-fits-check" data-tooltip="Show the sightline on the map">
              <input type="checkbox" data-slot="sightline-toggle" />
              <span>Sightline</span>
            </label>
            <label class="cgs-fits-check" data-slot="contour-label" data-tooltip="Iso-lines of the shown map at levels you choose, drawn in the browser. The toolbar Contours tool uses sigma presets from the server">
              <input type="checkbox" data-slot="contour-toggle" />
              <span>Level contours</span>
            </label>
            <div class="cgs-fits-set-pair">
              <label class="cgs-fits-field"><span>Count</span><input type="number" class="cgs-fits-num" data-slot="contour-count" step="1" min="1" max="12" aria-label="Number of contour levels" data-tooltip="Evenly spaced levels between vmin and vmax" /></label>
              <label class="cgs-fits-field"><span>Levels</span><input type="text" class="cgs-fits-num" data-slot="contour-levels" aria-label="Contour levels" data-tooltip="Levels in the colorbar units, separated by commas. Empty uses the count" /></label>
            </div>
            <label class="cgs-fits-check" data-slot="vector-label" data-tooltip="Mass-weighted velocity arrows">
              <input type="checkbox" data-slot="vector-toggle" />
              <span>Velocity vectors</span>
            </label>
          </details>
          <details class="cgs-fits-set-group" open>
            <summary class="cgs-fits-set-h">Export</summary>
            <div class="cgs-fits-set-pair">
              <select class="cgs-fits-select" data-slot="export-format" aria-label="Export format" data-tooltip="File type of the export">
                <option value="png">PNG</option>
                <option value="fits">FITS</option>
                <option value="npy">NPY</option>
              </select>
              <select class="cgs-fits-select" data-slot="export-resample" aria-label="Resampling" data-tooltip="How a PNG is resized to the chosen pixels">
                <option value="nearest">Nearest</option>
                <option value="bilinear">Bilinear</option>
              </select>
            </div>
            <div class="cgs-fits-set-pair">
              <label class="cgs-fits-field"><span>PNG width</span><input type="number" class="cgs-fits-num" data-slot="raster-w-input" step="1" min="16" aria-label="PNG width in pixels" data-tooltip="PNG width in pixels, empty for the data size" /></label>
              <label class="cgs-fits-field"><span>PNG height</span><input type="number" class="cgs-fits-num" data-slot="raster-h-input" step="1" min="16" aria-label="PNG height in pixels" data-tooltip="PNG height in pixels, empty for the data size" /></label>
            </div>
            <button type="button" class="cgs-fits-btn" data-slot="export-save" data-tooltip="Save this map with the settings above">Save</button>
            <p class="cgs-fits-set-note" data-slot="export-note" role="status" aria-live="polite"></p>
          </details>
        </aside>
        <div class="cgs-fits-canvas-stage cgs-stale-surface" data-slot="canvas-stage">
          <div class="cgs-loading-hairline" data-slot="fits-loading-hairline" hidden aria-hidden="true"></div>
          <div class="cgs-computing-pill" data-slot="fits-computing-pill" role="status" aria-live="polite" hidden>
            <span class="cgs-computing-dot" aria-hidden="true"></span>
            <span data-slot="fits-computing-text">Computing…</span>
          </div>
          <canvas class="cgs-fits-canvas" data-slot="fits-canvas" tabindex="0" role="img" aria-label="2D projected field and FITS map canvas"></canvas>
          <p class="cgs-fits-cell-note" data-slot="cell-note" role="status" aria-live="polite" hidden><span data-slot="cell-note-main"></span> <span class="cgs-fits-cell-warn" data-slot="cell-note-warn"></span></p>
          <div class="cgs-fits-empty-state" data-slot="fits-empty-state" role="status" aria-live="polite" hidden>
            <div class="cgs-fits-empty-card">
              <p class="cgs-fits-empty-title" data-slot="fits-empty-title">No 2D map available</p>
              <p class="cgs-fits-empty-desc" data-slot="fits-empty-desc">Load a local FITS image or HDF5 snapshot, or switch to a supported field.</p>
              <div class="cgs-fits-empty-actions">
                <button type="button" class="cgs-fits-empty-btn is-primary" data-action="empty-hosted-cells" hidden>Load real-cell map</button>
                <button type="button" class="cgs-fits-empty-btn is-primary" data-action="empty-example">Try an example</button>
                <button type="button" class="cgs-fits-empty-btn" data-action="empty-open-fits">Open Local FITS</button>
                <button type="button" class="cgs-fits-empty-btn" data-action="empty-switch-nh">Switch to nH</button>
                <button type="button" class="cgs-fits-empty-btn" data-action="empty-retry">Retry</button>
              </div>
            </div>
          </div>
        </div>
      </div>
    `;

    this.titleEl = this.el.querySelector('[data-slot="fits-title"]')!;
    this.metaEl = this.el.querySelector('[data-slot="fits-meta"]')!;
    this.syncBtnEl = this.el.querySelector('[data-action="toggle-sync-3d"]')!;
    this.syncLabelEl = this.el.querySelector('[data-slot="sync-label"]')!;
    this.axisIconEl = this.el.querySelector('[data-slot="axis-icon"]')!;
    this.axisGroupEl = this.el.querySelector('[data-slot="axis-select"]')!;
    this.fieldSelectEl = this.el.querySelector('[data-slot="field-select"]')!;
    this.ytModeSelectEl = this.el.querySelector('[data-slot="yt-mode-select"]')!;
    this.sliceOffsetGroupEl = this.el.querySelector('[data-slot="slice-offset-group"]')!;
    this.loadingHairlineEl = this.el.querySelector('[data-slot="fits-loading-hairline"]');
    this.computingPillEl = this.el.querySelector('[data-slot="fits-computing-pill"]');
    this.sliceOffsetLabelEl = this.el.querySelector('[data-slot="slice-offset-label"]')!;
    this.sliceOffsetSliderEl = this.el.querySelector('[data-slot="slice-offset-slider"]')!;
    this.fileInputEl = this.el.querySelector('[data-slot="fits-file-input"]')!;
    this.bodyEl = this.el.querySelector('[data-slot="fits-body"]')!;
    this.canvasStageEl = this.el.querySelector('[data-slot="canvas-stage"]')!;
    this.settingsEl = this.el.querySelector('[data-slot="maps-settings"]')!;
    this.wireSettingsColumn();
    this.canvasEl = this.el.querySelector('[data-slot="fits-canvas"]')!;
    this.emptyStateEl = this.el.querySelector('[data-slot="fits-empty-state"]')!;
    this.emptyTitleEl = this.el.querySelector('[data-slot="fits-empty-title"]')!;
    this.emptyDescEl = this.el.querySelector('[data-slot="fits-empty-desc"]')!;
    this.emptyHostedCellsBtn = this.el.querySelector<HTMLButtonElement>('[data-action="empty-hosted-cells"]')!;
    this.emptyExampleBtn = this.el.querySelector<HTMLButtonElement>('[data-action="empty-example"]')!;
    this.emptySwitchNhBtn = this.el.querySelector<HTMLButtonElement>('[data-action="empty-switch-nh"]')!;

    const sig = this.listenerAc.signal;
    if (this.emptyExampleBtn) this.emptyExampleBtn.hidden = !this.opts.onTryExample;
    this.emptyHostedCellsBtn.addEventListener('click', () => {
      this.loadHostedCellsFromEmptyState();
    }, { signal: sig });
    this.emptyExampleBtn?.addEventListener('click', () => {
      uisfx.play('select');
      this.opts.onTryExample?.();
    }, { signal: sig });
    this.emptyStateEl.querySelector<HTMLButtonElement>('[data-action="empty-open-fits"]')?.addEventListener('click', () => {
      uisfx.play('select');
      this.fileInputEl.click();
    }, { signal: sig });
    this.emptySwitchNhBtn.addEventListener('click', () => {
      uisfx.play('select');
      const res = this.syncCtrl.setField('nH');
      if (res.returnedFromFits) {
        this.loadedFits = null;
        this.opts.onFitsChange?.(null);
      }
      this.syncToolbarUi();
      this.refreshFromActiveObject();
    }, { signal: sig });
    this.emptyStateEl.querySelector<HTMLButtonElement>('[data-action="empty-retry"]')?.addEventListener('click', () => {
      uisfx.play('select');
      this.refreshFromActiveObject();
    }, { signal: sig });

    const headerEl = this.el.querySelector('.cgs-fits-header')!;
    const bodyEl = this.bodyEl;

    headerEl.insertAdjacentElement('afterend', this.inspector.toolbarEl);
    this.cmapBarEl = this.buildColorbarStudioBar();
    // One toolbar row: the colormap picker sits beside the stretch; invert, limits and
    // quick-scale presets go in the inspector's More menu.
    const mainRow = this.inspector.toolbarMainEl;
    mainRow.insertBefore(this.cmapTriggerEl.closest('.cgs-fits-cmap-picker')!, mainRow.querySelector('[data-obs2d-more]'));
    this.inspector.overflowMenuEl.appendChild(this.cmapBarEl);
    this.syncColorbarStudioUi();
    bodyEl.appendChild(this.inspector.pvPanelEl);
    bodyEl.appendChild(this.inspector.drawerEl);
    this.buildValuesCard(this.inspector.drawerEl);
    this.populateWeightOptions();
    this.syncDrawerDefault();
    this.el.appendChild(this.inspector.ds9OverlayEl);
    this.syncBodyRailState();

    this.detachCanvas = this.inspector.attachCanvas(
      this.canvasEl,
      (w, h) => this.computeMapRect(w, h),
      undefined,
      () => this.canvasEl.focus?.({ preventScroll: true }),
      (w, h) => this.computeViewMapRectForCanvas(w, h),
    );
    this.detachViewport = this.attachViewportGestures();

    this.syncBtnEl.addEventListener('click', () => {
      uisfx.play('select');
      this.toggleLiveSync();
    }, { signal: sig });

    const selectAxis = (nextAxis: string | undefined): void => {
      if (!nextAxis || !isMap2DAxisId(nextAxis)) return;
      uisfx.play('select');
      this.setAxis(nextAxis);
    };

    this.axisGroupEl.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-axis]');
      selectAxis(btn?.dataset.axis);
    }, { signal: sig });

    this.axisGroupEl.addEventListener('keydown', (e) => {
      const radios = Array.from(
        this.axisGroupEl.querySelectorAll<HTMLButtonElement>('[role="radio"][data-axis]'),
      );
      if (radios.length === 0) return;
      const currentIdx = radios.findIndex(
        (b) => b === document.activeElement || b.getAttribute('aria-checked') === 'true',
      );
      const baseIdx = currentIdx >= 0 ? currentIdx : 0;
      let nextIdx = -1;
      if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
        nextIdx = (baseIdx + 1) % radios.length;
      } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
        nextIdx = (baseIdx - 1 + radios.length) % radios.length;
      } else if (e.key === 'Home') {
        nextIdx = 0;
      } else if (e.key === 'End') {
        nextIdx = radios.length - 1;
      }
      if (nextIdx < 0) return;
      e.preventDefault();
      const targetBtn = radios[nextIdx];
      targetBtn.focus();
      selectAxis(targetBtn.dataset.axis);
    }, { signal: sig });

    this.fieldSelectEl.addEventListener('change', () => {
      const nextField = this.fieldSelectEl.value;
      if (!isMap2DFieldId(nextField)) return;
      uisfx.play('select');
      const res = this.syncCtrl.setField(nextField);
      if (res.returnedFromFits) {
        this.loadedFits = null;
        this.opts.onFitsChange?.(null);
      }
      this.syncToolbarUi();
      if (res.shouldFetch) {
        this.refreshFromActiveObject();
      }
    }, { signal: sig });

    this.ytModeSelectEl.addEventListener('change', () => {
      if (this.destroyed) return;
      const nextMode = this.ytModeSelectEl.value;
      if (nextMode !== 'column' && nextMode !== 'density_weighted' && nextMode !== 'slice' && nextMode !== 'max') return;
      uisfx.play('select');
      this.ytMode = effectiveMaps2DMode(nextMode, this.fieldExtensive());
      this.ytModePinnedByUser = true;
      this.syncToolbarUi();
      const st = store.get();
      const snapNow = this.syncCtrl.getSnapshot();
      const hasCachedPrimary =
        this.activeVolumeCube !== null &&
        this.activeVolumeMeta !== null &&
        this.activeVolumeMeta.objId === st.activeObject.id &&
        this.activeVolumeMeta.field === snapNow.field;
      const volFieldNow = map2DFieldToVolumeField(snapNow.field);
      const effectiveWeight =
        nextMode === 'density_weighted'
          ? (volFieldNow === 'nH' ? this.activeVolumeCube : this.activeWeightCube)
          : null;
      const needsWeight = nextMode === 'density_weighted' && effectiveWeight === null;
      const needsSigma = snapNow.field === 'velsigma_los' && this.activeSigmaCube === null;
      if (hasCachedPrimary && !needsWeight && !needsSigma && !this.loadedFits) {
        void this.applyVolumeCubeMap(
          st.activeObject,
          snapNow.field,
          snapNow.axis,
          this.activeVolumeCube!,
          effectiveWeight,
          undefined,
          this.activeSigmaCube,
        ).catch(() => {});
      } else {
        this.refreshFromActiveObject();
      }
    }, { signal: sig });

    this.sliceOffsetSliderEl.addEventListener('input', () => {
      if (this.destroyed) return;
      const pct = Number(this.sliceOffsetSliderEl.value);
      if (!Number.isFinite(pct)) return;
      this.sliceOffsetFrac = Math.max(0, Math.min(1, pct / 100));
      this.updateSliceOffsetLabel();
      if (this.ytMode === 'slice' && this.activeVolumeCube && !this.loadedFits) {
        const st = store.get();
        const snapNow = this.syncCtrl.getSnapshot();
        void this.applyVolumeCubeMap(
          st.activeObject,
          snapNow.field,
          snapNow.axis,
          this.activeVolumeCube,
          this.activeWeightCube,
          undefined,
          this.activeSigmaCube,
        ).catch(() => {});
      }
    }, { signal: sig });

    this.el.querySelector('[data-action="open-fits-file"]')?.addEventListener('click', () => {
      uisfx.play('click');
      this.fileInputEl.click();
    }, { signal: sig });

    this.el.querySelector('[data-action="open-ifu-cube"]')?.addEventListener('click', () => {
      uisfx.play('popover-open');
      this.opts.onOpenIfuViewer?.();
    }, { signal: sig });

    const exportFitsBtn = this.el.querySelector<HTMLButtonElement>('[data-action="export-fits"]');
    exportFitsBtn?.addEventListener('click', () => {
      uisfx.play('click');
      void this.inspector.exportActiveMapFits(exportFitsBtn);
    }, { signal: sig });

    this.el.querySelector('[data-action="export-png"]')?.addEventListener('click', () => {
      uisfx.play('click');
      this.exportCanvasPng();
    }, { signal: sig });

    this.fileInputEl.addEventListener('change', () => {
      const file = this.fileInputEl.files?.[0];
      this.fileInputEl.value = '';
      if (!file) return;
      if (file.name.toLowerCase().endsWith('.reg')) {
        void this.loadDs9RegionsFile(file);
      } else {
        void this.loadFitsFile(file);
      }
    }, { signal: sig });

    if (typeof ResizeObserver !== 'undefined') {
      this.ro = new ResizeObserver(() => {
        this.syncDrawerDefault();
        if (this.active) {
          this.scheduleRedraw();
        }
      });
      this.ro.observe(this.canvasStageEl);
      this.ro.observe(this.canvasEl);
    }
  }

  private syncBodyRailState(): void {
    if (!this.bodyEl || !this.inspector) return;
    const drawerCollapsed = this.inspector.drawerEl?.classList?.contains('collapsed') ?? false;
    const pvVisible = this.inspector.pvPanelEl?.classList?.contains('visible') ?? false;
    this.bodyEl.classList.toggle('is-rail-collapsed', drawerCollapsed && !pvVisible);
  }

  toggleLiveSync(): void {
    const res = this.syncCtrl.toggleSyncWith3D(store.get().activeField);
    if (res.returnedFromFits) {
      this.loadedFits = null;
      this.opts.onFitsChange?.(null);
      this.opts.onNotify?.('Live 3D Sync Restored', 'Returned from local FITS to live 3D projection');
    }
    this.syncToolbarUi();
    if (res.shouldFetch) {
      this.refreshFromActiveObject();
    } else {
      // Pausing Live 3D Sync must cancel any in-flight /api/maps/render request so it cannot overwrite the paused map
      this.fetchAbort?.abort();
      this.fetchAbort = null;
      ++this.fetchGen;
      this.stopLoading();
      if (!this.currentMap && !this.loadedFits && this.emptyStateEl.hidden) this.showStopped();
      if (this.active) {
        this.updateHeaderMeta();
        this.redrawCanvas();
      }
    }
  }

  getStatusSnapshot(): FitsWorkspaceStatusSnapshot {
    const snap = this.syncCtrl.getSnapshot();
    const rules = this.mapRules();
    const axis = snap.axis.toUpperCase() as 'XY' | 'XZ' | 'YZ';
    const fieldLabel = this.activeParticle() === 'star' ? this.shownFieldMeta(snap.field).label : (MAP_2D_FIELD_BY_ID[snap.field]?.label ?? snap.field);
    return {
      axis,
      fieldLabel,
      liveSync: this.syncCtrl.isLiveSynced(),
      pvSlitActive: this.inspector.getTool() === 'slit',
      pvReason: rules.pvSlit,
      exportReason: rules.export,
    };
  }

  setAxis(axis: Map2DAxisId | 'XY' | 'XZ' | 'YZ'): void {
    const normalized = axis.toLowerCase();
    if (!isMap2DAxisId(normalized)) return;
    const res = this.syncCtrl.setAxis(normalized);
    if (res.returnedFromFits) {
      this.loadedFits = null;
      this.opts.onFitsChange?.(null);
    }
    this.syncToolbarUi();
    if (res.shouldFetch) {
      this.refreshFromActiveObject();
    }
  }

  togglePvSlit(): void {
    const nextTool = this.inspector.getTool() === 'slit' ? 'cursor' : 'slit';
    if (nextTool === 'slit' && this.mapRules().pvSlit) return;
    this.inspector.setTool(nextTool);
  }

  private emitStatusChange(): void {
    this.opts.onStatusChange?.(this.getStatusSnapshot());
  }

  private syncToolbarUi(): void {
    if (this.destroyed) return;
    const snap = this.syncCtrl.getSnapshot();
    const obj = store.get().activeObject;
    const isSynced = this.syncCtrl.isLiveSynced();
    const unsynced = isSynced ? snap.unsyncedStoreField : null;
    this.syncBtnEl.classList.toggle('is-synced', isSynced && !unsynced);
    this.syncBtnEl.classList.toggle('is-partial', Boolean(unsynced));
    const unsyncedLabel = unsynced ? (FIELDS.find((f) => f.id === unsynced)?.label ?? unsynced) : '';
    this.syncBtnEl.setAttribute(
      'data-tooltip',
      unsynced
        ? `${unsyncedLabel} has no 2D map; showing ${MAP_2D_FIELD_BY_ID[snap.field]?.label ?? snap.field}`
        : 'Live 3D Sync: automatically tracks the active 3D object, field, and sightline. Click while viewing a local FITS file to return to live 3D projection.',
    );
    this.syncBtnEl.classList.toggle('is-loading', this.loading);
    this.syncBtnEl.setAttribute('aria-pressed', String(isSynced));
    if (snap.loadedFitsPath) {
      this.syncLabelEl.textContent = '3D Sync';
    } else {
      this.syncLabelEl.textContent = isSynced ? '3D Sync' : 'Paused';
    }
    if (this.axisIconEl) {
      const iconName = axisGlassIcon(snap.axis);
      if (this.axisIconEl.dataset.axisIcon !== iconName) {
        this.axisIconEl.dataset.axisIcon = iconName;
        this.axisIconEl.innerHTML = renderControlGlassIcon(iconName, 18);
      }
    }
    let activeAxisBtn: HTMLButtonElement | null = null;
    this.axisGroupEl.querySelectorAll<HTMLButtonElement>('[data-axis]').forEach((btn) => {
      const isSelected = btn.dataset.axis === snap.axis;
      btn.setAttribute('aria-checked', String(isSelected));
      btn.tabIndex = isSelected ? 0 : -1;
      if (isSelected) activeAxisBtn = btn;
      const axisId = btn.dataset.axis;
      if (axisId && isMap2DAxisId(axisId)) {
        btn.setAttribute('data-tooltip', `Project 2D map onto the ${axisPlaneLabel(axisId, obj.scale)}`);
      }
    });
    syncSwipePillIndicator(this.axisGroupEl, activeAxisBtn);
    if (this.fieldSelectEl.value !== snap.field) {
      this.fieldSelectEl.value = snap.field;
    }
    const isLocalSnapshot = Boolean(obj.hdf5Path) || obj.id.startsWith('native-');
    const axisVel = hostedAxisVelocityFields(snap.axis);
    const fieldReasons: string[] = [];
    this.fieldSelectEl.querySelectorAll<HTMLOptionElement>('option').forEach((opt) => {
      if (!isMap2DFieldId(opt.value)) return;
      const hasCube =
        opt.value === 'vel_los'
          ? peekHostedManifestHasFields(obj, ['rho', axisVel.velKey])
          : opt.value === 'velsigma_los'
            ? peekHostedManifestHasFields(obj, ['rho', axisVel.velKey, axisVel.sigKey])
            : map2DFieldToVolumeField(opt.value) !== null;
      const reason = map2DFieldReason(hasCube, isLocalSnapshot);
      gateControl(opt, reason);
      if (reason) fieldReasons.push(opt.textContent ?? opt.value);
    });
    // Disabled options never show a tooltip, so the select names them.
    this.fieldSelectEl.setAttribute(
      'data-tooltip',
      fieldReasons.length > 0
        ? `Select physical field or ion column density for 2D projection. ${fieldReasons.join(', ')}: needs a loaded snapshot`
        : 'Select physical field or ion column density for 2D projection',
    );
    // The toolbar names the star field while stars are shown, so it never reads as a gas map.
    const starOpt = this.fieldSelectEl.querySelector<HTMLOptionElement>('option[data-star]');
    if (this.activeParticle() === 'star') {
      const o = starOpt ?? this.fieldSelectEl.appendChild(Object.assign(document.createElement('option'), { value: '' }));
      o.dataset.star = '1';
      o.textContent = this.shownFieldMeta(snap.field).label;
      this.fieldSelectEl.value = '';
    } else if (starOpt) {
      starOpt.remove();
      this.fieldSelectEl.value = snap.field;
    }
    if (this.activeParticle() === 'star') {
      gateControl(this.fieldSelectEl, 'Star maps take their field from Particles in the settings column');
    } else if (this.fieldSelectEl.dataset.ruleOff !== undefined && this.fieldSelectEl.dataset.starGate === '1') {
      gateControl(this.fieldSelectEl, null);
    }
    this.fieldSelectEl.dataset.starGate = this.activeParticle() === 'star' ? '1' : '0';
    const rules = this.mapRules();
    this.ytMode = effectiveMaps2DMode(this.ytMode, this.fieldExtensive());
    if (this.ytModeSelectEl) {
      if (this.ytModeSelectEl.value !== this.ytMode) {
        this.ytModeSelectEl.value = this.ytMode;
      }
      gateControl(this.ytModeSelectEl, rules.mode);
      gateControl(this.ytModeSelectEl.querySelector<HTMLElement>('option[value="column"]'), rules['mode:column']);
      // Disabled options never show a tooltip, so the select carries the Column reason (no colon: shown in full).
      if (!rules.mode) {
        const base =
          'Choose yt 2D map mode: Column Projection (LOS integral), Density-Weighted Projection, 1-voxel SlicePlot, or Max-Intensity Projection';
        this.ytModeSelectEl.setAttribute(
          'data-tooltip',
          rules['mode:column'] ?? base,
        );
      }
    }
    if (this.sliceOffsetGroupEl) {
      this.sliceOffsetGroupEl.hidden = !(this.ytMode === 'slice' && snap.loadedFitsPath === null);
      gateControl(this.sliceOffsetSliderEl, rules.sliceDepth);
      this.updateSliceOffsetLabel();
    }
    this.el.querySelectorAll<HTMLElement>('[data-action="export-fits"], [data-action="export-png"]').forEach((b) =>
      gateControl(b, rules.export),
    );
    this.inspector.applyControlRules(rules);
    this.emitStatusChange();
  }

  /** `star` only when the server says this snapshot has stars and a server map is shown; else `gas`. */
  private activeParticle(): 'gas' | 'star' {
    if (this.prefs?.particle !== 'star' || this.loadedFits || this.limits.legacy) return 'gas';
    return particleDisabledReason(this.limits, 'star') === null && starFieldChoices(this.limits).length > 0 ? 'star' : 'gas';
  }

  /** Label, unit and kind of the shown field: the star field under Particles, else the toolbar's gas field. */
  private shownFieldMeta(field: Map2DFieldId): { label: string; unit: string; extensive: boolean; signed: boolean } {
    if (this.activeParticle() === 'star') {
      const f = starFieldChoices(this.limits).find((c) => c.id === this.prefs.particleField) ?? starFieldChoices(this.limits)[0];
      if (f) return { label: f.label, unit: '', extensive: f.extensive, signed: false };
    }
    const m = MAP_2D_FIELD_BY_ID[field] ?? MAP_2D_FIELD_BY_ID.nH;
    return { label: m.label, unit: m.unit, extensive: m.extensive, signed: m.signed === true };
  }

  /** Hand-set colour ranges are kept per shown field, so a star map never inherits a gas range. */
  private limitKey(): string {
    return this.activeParticle() === 'star' ? `star:${this.prefs.particleField}` : this.syncCtrl.getSnapshot().field;
  }

  private fieldExtensive(): boolean {
    return this.shownFieldMeta(this.syncCtrl.getSnapshot().field).extensive;
  }

  private mapRules(): ControlRules {
    const snap = this.syncCtrl.getSnapshot();
    const map = this.currentMap;
    return maps2DControlRules({
      hasRealMap: map !== null,
      loadedFits: snap.loadedFitsPath !== null,
      pvSource: map?.pvSource ?? null,
      pvNoneReason: map?.pvNoneReason ?? null,
      fieldExtensive: this.fieldExtensive(),
      hasVolumeCube: this.activeVolumeCube !== null,
      hasReferenceMap: this.referenceMap !== null,
    });
  }

  private updateSliceOffsetLabel(): void {
    if (!this.sliceOffsetLabelEl) return;
    const dim = this.activeVolumeMeta?.dim ?? this.activeVolumeCube?.dim ?? 256;
    const idx = clampSliceIndex(Math.round(this.sliceOffsetFrac * (dim - 1)), dim);
    this.sliceOffsetLabelEl.textContent = `Slice ${idx}/${dim}`;
  }

  setActive(next: boolean): void {
    if (this.active === next) return;
    this.active = next;
    this.el.classList.toggle('active', next);
    if (next) {
      // The first request waits for the server's limits, so it already carries every option.
      const wantsRefresh = (): boolean => {
        const objId = store.get().activeObject.id;
        const hasHostedHold = Boolean(this.mapError) || this.hostedAsk?.objId === objId;
        return (
          this.offline ||
          (this.syncCtrl.isLiveSynced() &&
            (this.needsRefresh ||
              (!this.currentMap && !hasHostedHold) ||
              (this.hostedCellsOn() && this.cellMap?.objId !== objId && !hasHostedHold))) ||
          (!this.currentMap && !this.loadedFits && !hasHostedHold)
        );
      };
      if (this.limitsLoaded) {
        if (wantsRefresh()) this.refreshFromActiveObject();
      } else {
        void this.requestMapLimits().then(() => {
          if (!this.destroyed && this.active && wantsRefresh()) this.refreshFromActiveObject();
        });
      }
      this.inspector.resumeBlink();
      if (this.rafId !== null) {
        cancelAnimationFrame(this.rafId);
      }
      this.rafId = requestAnimationFrame(() => {
        this.rafId = null;
        if (this.destroyed || !this.active) return;
        this.syncToolbarUi();
        this.redrawCanvas();
        this.inspector.redrawInspectorCanvases();
      });
    } else {
      this.inspector.pauseBlink();
      if (this.rafId !== null) {
        cancelAnimationFrame(this.rafId);
        this.rafId = null;
      }
      if (this.loading) {
        this.fetchAbort?.abort();
        this.fetchAbort = null;
        ++this.fetchGen;
        this.stopLoading();
        this.needsRefresh = true;
      }
    }
  }

  /** Apply recorded macro FITS export parameters (kind, output_path, field). */
  applyMacroExportConfig(params: {
    kind?: string;
    outputPath?: string;
    field?: string | null;
  }): void {
    if (typeof params.field === 'string' && params.field.trim()) {
      const f = params.field.trim();
      if (f in MAP_2D_FIELD_BY_ID) {
        this.syncCtrl.setField(f as Map2DFieldId);
        this.needsRefresh = true;
      }
    }
    if (typeof params.kind === 'string' && params.kind.trim()) {
      const k = params.kind.trim().toLowerCase();
      if (k === 'density_weighted' || k === 'column') {
        this.ytModePinnedByUser = true;
        this.ytMode = k as Volume2DDisplayMode;
      }
    }
    if (typeof params.outputPath === 'string' && params.outputPath.trim()) {
      this.el.dataset.macroOutputPath = params.outputPath.trim();
    }
    this.syncToolbarUi();
    if (this.active && this.needsRefresh && !this.loadedFits) {
      this.refreshFromActiveObject();
    }
  }

  isActive(): boolean {
    return this.active;
  }

  getActiveFitsPath(): string | null {
    return this.syncCtrl.getSnapshot().loadedFitsPath;
  }

  isLiveSynced(): boolean {
    return this.syncCtrl.isLiveSynced();
  }

  getProjectionAxis(): Map2DAxisId {
    return this.syncCtrl.getSnapshot().axis;
  }

  getProjectionField(): Map2DFieldId {
    return this.syncCtrl.getSnapshot().field;
  }

  private exportCanvasPng(): void {
    const desc = this.currentMap;
    if (!desc || this.mapRules().export) {
      this.opts.onNotify?.('No 2D map loaded', 'Render a map before exporting PNG');
      return;
    }
    if (
      !isValidImageDataDimensions(desc.width, desc.height) ||
      !desc.values ||
      !Number.isFinite(desc.values.length)
    ) {
      this.opts.onNotify?.('No 2D map loaded', 'Render a map before exporting PNG');
      return;
    }
    try {
      this.redrawCanvas();
      const st = store.get();
      const isLight = st.theme === 'light';
      const scale = 2;
      const baseW = 960;
      const baseH = 760;

      const off = document.createElement('canvas');
      off.width = baseW * scale;
      off.height = baseH * scale;
      const ctx = off.getContext('2d');
      if (!ctx) throw new Error('Could not initialize 2D export context');

      ctx.setTransform(scale, 0, 0, scale, 0, 0);
      const bg = isLight ? '#ffffff' : '#060911';
      const ink = isLight ? '#0f172a' : '#f1f5f9';
      const muted = isLight ? '#475569' : '#94a3b8';
      const axisStroke = isLight ? 'rgba(15, 23, 42, 0.38)' : 'rgba(226, 232, 240, 0.35)';

      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, baseW, baseH);

      // Header
      ctx.fillStyle = ink;
      ctx.font = '600 15px -apple-system, BlinkMacSystemFont, system-ui, sans-serif';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillText(`HaloSight 2D FITS Map: ${desc.label || '2D Map'}`, 24, 16);

      if (desc.settings) {
        ctx.fillStyle = muted;
        ctx.font = '11px -apple-system, BlinkMacSystemFont, system-ui, sans-serif';
        ctx.fillText(desc.settings.join(', '), 24, 36, baseW - 48);
        if (desc.note) ctx.fillText(desc.note, 24, 50, baseW - 48);
      }

      // Plot geometry (leaving margins for coordinate axes and right colorbar)
      const padL = 76;
      const padR = 112;
      const padT = desc.note ? 66 : 52;
      const padB = 64;
      const availW = baseW - padL - padR;
      const availH = baseH - padT - padB;
      const aspect = desc.width / Math.max(1, desc.height);
      let mapW = availW;
      let mapH = mapW / aspect;
      if (mapH > availH) {
        mapH = availH;
        mapW = mapH * aspect;
      }
      const mapX = Math.round(padL + (availW - mapW) * 0.5);
      const mapY = Math.round(padT + (availH - mapH) * 0.5);
      const mapRect = { x: mapX, y: mapY, w: Math.round(mapW), h: Math.round(mapH) };

      if (this.rasterCache && this.rasterCache.map === desc) {
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(this.rasterCache.canvas, mapRect.x, mapRect.y, mapRect.w, mapRect.h);
      }

      this.drawSightlineOverlay(ctx, mapRect);
      this.drawMapExtras(ctx, mapRect, desc);
      this.inspector.drawMapOverlays(ctx, mapRect, desc);

      // Coordinate axis frame and ticks
      ctx.strokeStyle = axisStroke;
      ctx.lineWidth = 1.2;
      ctx.strokeRect(mapRect.x + 0.5, mapRect.y + 0.5, mapRect.w - 1, mapRect.h - 1);

      const hasPhys = typeof desc.halfExtentKpc === 'number' && Number.isFinite(desc.halfExtentKpc) && desc.halfExtentKpc > 0;
      const xMin = hasPhys ? -desc.halfExtentKpc! : 0;
      const xMax = hasPhys ? desc.halfExtentKpc! : desc.width;
      const yMin = hasPhys ? -desc.halfExtentKpc! : 0;
      const yMax = hasPhys ? desc.halfExtentKpc! : desc.height;
      const coordUnit = hasPhys ? 'kpc' : 'px';

      ctx.fillStyle = muted;
      ctx.font = '11px ui-monospace, SFMono-Regular, Menlo, monospace';
      const nTicks = 4;
      for (let i = 0; i <= nTicks; i++) {
        const frac = i / nTicks;
        // X-axis ticks
        const tx = mapRect.x + frac * mapRect.w;
        const xv = xMin + frac * (xMax - xMin);
        ctx.beginPath();
        ctx.moveTo(tx, mapRect.y + mapRect.h);
        ctx.lineTo(tx, mapRect.y + mapRect.h + 5);
        ctx.stroke();
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        ctx.fillText(Math.abs(xv) >= 10 ? xv.toFixed(0) : xv.toFixed(1), tx, mapRect.y + mapRect.h + 8);

        // Y-axis ticks
        const ty = mapRect.y + (1 - frac) * mapRect.h;
        const yv = yMin + frac * (yMax - yMin);
        ctx.beginPath();
        ctx.moveTo(mapRect.x - 5, ty);
        ctx.lineTo(mapRect.x, ty);
        ctx.stroke();
        ctx.textAlign = 'right';
        ctx.textBaseline = 'middle';
        ctx.fillText(Math.abs(yv) >= 10 ? yv.toFixed(0) : yv.toFixed(1), mapRect.x - 8, ty);
      }

      // Axis titles: an XZ map has Z up, not Y. Pixels have no simulation axis.
      const [across, up] = coordUnit !== 'px' && desc.projectionAxis ? desc.projectionAxis.toUpperCase() : 'XY';
      ctx.fillStyle = ink;
      ctx.font = '600 12px -apple-system, BlinkMacSystemFont, system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillText(`${across} (${coordUnit})`, mapRect.x + mapRect.w * 0.5, mapRect.y + mapRect.h + 28);
      ctx.save();
      ctx.translate(22, mapRect.y + mapRect.h * 0.5);
      ctx.rotate(-Math.PI / 2);
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(`${up} (${coordUnit})`, 0, 0);
      ctx.restore();

      // Quantitative colorbar with active colormap + min/max ticks + physical units
      const activeCmap = this.resolveActiveColormap(desc);
      const cmapName = activeCmap.name;
      const cmapInverted = activeCmap.inverted;
      const cbX = mapRect.x + mapRect.w + 18;
      const cbW = 14;
      const cbY = mapRect.y;
      const cbH = mapRect.h;

      let vLo: number;
      let vHi: number;
      let cbStretch: StretchContext | null = null;
      if (
        this.rasterCache &&
        this.rasterCache.map === desc &&
        Number.isFinite(this.rasterCache.stretchLo) &&
        Number.isFinite(this.rasterCache.stretchHi) &&
        this.rasterCache.stretchHi > this.rasterCache.stretchLo
      ) {
        vLo = this.rasterCache.stretchLo;
        vHi = this.rasterCache.stretchHi;
        cbStretch = this.rasterCache.stretchCtx;
      } else {
        let rawLo = Infinity;
        let rawHi = -Infinity;
        for (let i = 0; i < desc.values.length; i++) {
          const v = desc.values[i];
          if (v === null || !Number.isFinite(v)) continue;
          if (v < rawLo) rawLo = v;
          if (v > rawHi) rawHi = v;
        }
        if (!Number.isFinite(rawLo) || !Number.isFinite(rawHi) || rawHi <= rawLo) {
          rawLo = 0;
          rawHi = 1;
        }
        const sctx = prepareStretchContext(
          desc.values,
          rawLo,
          rawHi,
          this.inspector.getStretch(),
          Boolean(desc.diverging),
          false,
          this.inspector.getContrast(),
          this.inspector.getBias(),
        );
        vLo = Number.isFinite(sctx.lo) ? sctx.lo : rawLo;
        vHi = Number.isFinite(sctx.hi) && sctx.hi > vLo ? sctx.hi : rawHi;
        cbStretch = sctx;
      }
      paintStretchColorbarRamp(ctx, cbX, cbY, cbW, cbH, cmapName, vLo, vHi, cbStretch, cmapInverted);
      ctx.strokeStyle = axisStroke;
      ctx.strokeRect(cbX + 0.5, cbY + 0.5, cbW - 1, cbH - 1);
      const fmtCb = (v: number) =>
        !Number.isFinite(v)
          ? '0'
          : Math.abs(v) >= 1e4 || (Math.abs(v) < 1e-2 && v !== 0)
            ? formatSciUnicode(v, 1)
            : v.toFixed(Math.abs(v) >= 100 ? 0 : 1);
      const vMid = Number.isFinite(vLo + vHi) ? (vLo + vHi) * 0.5 : vLo * 0.5 + vHi * 0.5;

      ctx.fillStyle = muted;
      ctx.font = '10.5px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillText(fmtCb(vHi), cbX + cbW + 6, cbY);
      ctx.textBaseline = 'middle';
      ctx.fillText(fmtCb(vMid), cbX + cbW + 6, cbY + cbH * 0.5);
      ctx.textBaseline = 'bottom';
      ctx.fillText(fmtCb(vLo), cbX + cbW + 6, cbY + cbH);

      if (desc.unit) {
        ctx.save();
        ctx.fillStyle = ink;
        ctx.font = '600 11px -apple-system, BlinkMacSystemFont, system-ui, sans-serif';
        ctx.translate(cbX + cbW + 58, cbY + cbH * 0.5);
        ctx.rotate(-Math.PI / 2);
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(desc.unit, 0, 0);
        ctx.restore();
      }

      const dataUrl = off.toDataURL('image/png');
      const slug = (desc.label || '2d_map')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_+|_+$/g, '')
        .slice(0, 64) || '2d_map';
      const filename = `halosight_${slug}_2x.png`;
      const a = document.createElement('a');
      a.href = dataUrl;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      this.opts.onNotify?.('Exported 2x HiDPI 2D Map PNG', filename);
    } catch (err) {
      const msg = sanitizeErrorMessage(err, 'Unable to export PNG.');
      this.opts.onNotify?.('PNG export failed', msg);
    }
  }

  async loadFitsFile(file: File): Promise<boolean> {
    if (this.destroyed) return false;
    const loadGen = (this.fetchGen = (this.fetchGen ?? 0) + 1);
    this.fetchAbort?.abort();
    this.fetchAbort = null;
    if (!file || typeof file.arrayBuffer !== 'function') {
      return false;
    }
    try {
      if (file.size > MAX_DROPPED_FITS_BYTES) {
        const limitMb = Math.round(MAX_DROPPED_FITS_BYTES / (1024 * 1024));
        this.opts.onNotify?.(
          'FITS file too large for quick 2D loader',
          `${file.name} exceeds ${limitMb} MB — open in IFU Cube for streaming`,
        );
        return false;
      }
      let buf = await file.arrayBuffer();
      if (this.destroyed || loadGen !== this.fetchGen) return false;
      if (isGzippedFitsFilename(file.name) || isGzipBuffer(buf)) {
        const decompressed = await decompressGzipBuffer(buf, MAX_DROPPED_FITS_BYTES);
        if (this.destroyed || loadGen !== this.fetchGen) return false;
        if (!decompressed) {
          this.opts.onNotify?.(
            'Unable to decompress FITS file',
            `${file.name} exceeds size limit or uses unsupported compression`,
          );
          return false;
        }
        buf = decompressed;
      }
      const parsed = parseSimpleFits2D(buf, file.name);
      if (this.destroyed || loadGen !== this.fetchGen) return false;
      if (
        !parsed ||
        !isValidImageDataDimensions(parsed.width, parsed.height) ||
        !isNumericArray(parsed.values) ||
        parsed.values.length < parsed.width * parsed.height
      ) {
        this.opts.onNotify?.(
          'FITS file routed to 2D Maps Workspace',
          `${file.name} (multi-extension or unsupported FITS can be opened in IFU Cube)`,
        );
        return false;
      }
      this.stopLoading();
      this.resetViewport(false);
      this.hostedLevels = null;
      this.needsRefresh = false;
      const objectName =
        typeof parsed.objectName === 'string' && parsed.objectName.trim().length > 0
          ? parsed.objectName.trim()
          : file.name || 'FITS';
      const rawBunit = typeof parsed.bunit === 'string' ? parsed.bunit : '';
      this.loadedFits = { ...parsed, objectName, bunit: rawBunit };
      this.syncCtrl.onFitsLoaded(file.name);
      this.syncToolbarUi();
      this.opts.onFitsChange?.(file.name);
      // Do not attach unrelated active 3D object redshift to standalone dropped FITS files
      const fitsRedshift =
        typeof parsed.redshift === 'number' && Number.isFinite(parsed.redshift) && parsed.redshift >= 0
          ? parsed.redshift
          : 0;
      // 0 turns the kpc scale off: a file that states no scale, or an angle without a redshift, has none.
      let halfExtentKpc = 0;
      if (
        typeof parsed.pixScaleKpc === 'number' &&
        Number.isFinite(parsed.pixScaleKpc) &&
        parsed.pixScaleKpc > 0
      ) {
        const nextHalf = Math.max(parsed.width, parsed.height) * 0.5 * parsed.pixScaleKpc;
        if (Number.isFinite(nextHalf) && nextHalf > 0) halfExtentKpc = Math.max(0.1, nextHalf);
      } else if (
        typeof parsed.pixScaleArcsec === 'number' &&
        Number.isFinite(parsed.pixScaleArcsec) &&
        parsed.pixScaleArcsec > 0
      ) {
        const kpcPerArcsec = fitsRedshift > 1e-4 ? planck18KpcPerArcsec(fitsRedshift, 0) : NaN;
        const nextHalf =
          Number.isFinite(kpcPerArcsec) && kpcPerArcsec > 0
            ? Math.max(parsed.width, parsed.height) * 0.5 * parsed.pixScaleArcsec * kpcPerArcsec
            : NaN;
        if (Number.isFinite(nextHalf) && nextHalf > 0) halfExtentKpc = Math.max(0.1, nextHalf);
      }
      const raDeg =
        typeof parsed.raDeg === 'number' && Number.isFinite(parsed.raDeg) ? parsed.raDeg : undefined;
      const decDeg =
        typeof parsed.decDeg === 'number' && Number.isFinite(parsed.decDeg) ? parsed.decDeg : undefined;
      this.setActiveMap({
        width: parsed.width,
        height: parsed.height,
        values: parsed.values,
        yUp: true,
        unit: formatMapUnitUnicode(rawBunit),
        label: objectName,
        halfExtentKpc,
        redshift: fitsRedshift,
        raDeg,
        decDeg,
        pvSource: 'none',
        wcs: parsed.wcs,
      }, '');
      this.syncToolbarUi();
      this.updateHeaderMeta();
      this.inspector.onMapDataUpdated();
      this.redrawCanvas();
      this.opts.onNotify?.('Loaded 2D FITS Image', `${objectName} (${parsed.width} x ${parsed.height})`);
      return true;
    } catch (err) {
      if (this.destroyed || loadGen !== this.fetchGen) return false;
      const msg = sanitizeErrorMessage(err, 'Unable to parse FITS file.');
      this.opts.onNotify?.('Failed to read FITS file', msg);
      return false;
    }
  }

  /** Undo the last 2D aperture or region edit. */
  undoAperture(): boolean {
    return this.inspector.undoRegion();
  }

  /** Redo the last undone 2D aperture or region edit. */
  redoAperture(): boolean {
    return this.inspector.redoRegion();
  }

  /** Delete the currently selected 2D aperture or region. */
  deleteSelectedAperture(): boolean {
    return this.inspector.deleteActiveRegion();
  }

  /** Clear all drawn 2D apertures and regions (undoable). */
  clearApertures(): void {
    this.inspector.clearRegions();
  }

  loadDs9RegionsText(text: string, label: string): boolean {
    if (this.destroyed) return false;
    const imported = this.inspector.importDs9Text(text, { notify: false });
    if (!imported) {
      this.opts.onNotify?.('No valid DS9 regions found', label);
      return false;
    }
    this.opts.onNotify?.('Imported DS9 Regions', label);
    return true;
  }

  async loadDs9RegionsFile(file: File): Promise<boolean> {
    if (this.destroyed) return false;
    const loadGen = (this.ds9LoadGen = (this.ds9LoadGen ?? 0) + 1);
    try {
      if (file.size > MAX_DROPPED_TEXT_BYTES) {
        const limitMb = Math.round(MAX_DROPPED_TEXT_BYTES / (1024 * 1024));
        this.opts.onNotify?.('DS9 region file too large', `${file.name} exceeds ${limitMb} MB limit`);
        return false;
      }
      const text = await file.text();
      if (this.destroyed || loadGen !== this.ds9LoadGen) return false;
      return this.loadDs9RegionsText(text, file.name);
    } catch (err) {
      if (this.destroyed || loadGen !== this.ds9LoadGen) return false;
      const msg = sanitizeErrorMessage(err, 'Unable to parse DS9 region file.');
      this.opts.onNotify?.('Failed to read DS9 region file', msg);
      return false;
    }
  }

  private syncLoading(): void {
    if (this.destroyed) return;
    this.setLoading(this.fetching || this.projInFlight > 0);
  }

  /** Cancel the fetch state and any projection (their results are dropped) and clear the indicator. */
  private stopLoading(): void {
    this.fetching = false;
    this.endProgress();
    ++this.projGen;
    this.cancelFineLevelWork();
    cancelVolume2DProjection();
    this.setLoading(false);
  }

  private cancelFineLevelWork(): void {
    if (this.fineLevelTimer !== null) {
      clearTimeout(this.fineLevelTimer);
      this.fineLevelTimer = null;
    }
    this.fineLevelAbort?.abort();
    this.fineLevelAbort = null;
    ++this.fineGen;
  }

  private clearFineOverlay(redraw = false): void {
    this.cancelFineLevelWork();
    const had = this.fineOverlay !== null;
    this.fineOverlay = null;
    this.fineRasterCache = null;
    if (redraw && had && this.active) {
      this.redrawCanvas();
    }
  }

  private getMaxZoom(): number {
    const levels = this.hostedLevels?.levels;
    if (levels && levels.length >= 2) {
      const coarseHalf = levels[0].halfKpc;
      const finestHalf = levels[levels.length - 1].halfKpc;
      if (coarseHalf > 0 && finestHalf > 0 && finestHalf < coarseHalf) {
        return Math.max(32, Math.min(4096, Math.ceil((coarseHalf / finestHalf) * 4)));
      }
    }
    return 64;
  }

  getViewport(): Readonly<Map2DViewport> {
    return this.viewport;
  }

  resetViewport(redraw = true): void {
    this.viewport = { ...DEFAULT_MAP_2D_VIEWPORT };
    this.clearFineOverlay(false);
    lockGlobalCursor(null);
    this.syncCanvasCursor();
    if (redraw && this.active) {
      this.redrawCanvas();
    }
  }

  private hitTestApertureHandle(
    mx: number,
    my: number,
    viewRect: FitsCanvasRect,
  ): 'move' | 'resize' | null {
    const map = this.getDisplayMap();
    if (!map || map.width <= 0 || map.height <= 0) return null;
    const regions = this.inspector.getRegions();
    if (!regions.length) return null;
    const toCssX = (px: number) => viewRect.x + (px / map.width) * viewRect.w;
    const toCssY = (py: number) =>
      viewRect.y + (map.yUp ? 1 - py / map.height : py / map.height) * viewRect.h;
    const scaleX = viewRect.w / map.width;
    const scaleY = viewRect.h / map.height;

    for (let i = regions.length - 1; i >= 0; i -= 1) {
      const reg = regions[i];
      if (reg.kind === 'circle' || reg.kind === 'annulus') {
        const cx = toCssX(reg.cx);
        const cy = toCssY(reg.cy);
        const r = (reg.kind === 'circle' ? reg.r : reg.r_outer) * Math.min(scaleX, scaleY);
        const dist = Math.hypot(mx - cx, my - cy);
        if (Math.abs(dist - r) <= 7) return 'resize';
        if (dist <= 9) return 'move';
      } else if (reg.kind === 'box' || reg.kind === 'ellipse') {
        const cx = toCssX(reg.cx);
        const cy = toCssY(reg.cy);
        const hw = (reg.kind === 'box' ? reg.width * 0.5 : reg.rx) * scaleX;
        const hh = (reg.kind === 'box' ? reg.height * 0.5 : reg.ry) * scaleY;
        const corners: Array<[number, number]> = [
          [cx - hw, cy - hh],
          [cx + hw, cy - hh],
          [cx + hw, cy + hh],
          [cx - hw, cy + hh],
        ];
        if (corners.some(([kx, ky]) => Math.hypot(mx - kx, my - ky) <= 8)) return 'resize';
        if (Math.hypot(mx - cx, my - cy) <= 9) return 'move';
      }
    }
    return null;
  }

  private syncCanvasCursor(opts?: {
    panning?: boolean;
    mx?: number;
    my?: number;
    mapRect?: FitsCanvasRect;
    viewRect?: FitsCanvasRect;
    ctrlKey?: boolean;
    altKey?: boolean;
  }): CursorToken {
    if (!this.canvasEl) return 'default';
    const tool = this.inspector.getTool();
    const inMapRect =
      opts?.mx !== undefined && opts?.my !== undefined && opts?.mapRect
        ? opts.mx >= opts.mapRect.x &&
          opts.mx <= opts.mapRect.x + opts.mapRect.w &&
          opts.my >= opts.mapRect.y &&
          opts.my <= opts.mapRect.y + opts.mapRect.h
        : true;
    const apertureHandle =
      !opts?.panning &&
      tool === 'cursor' &&
      inMapRect &&
      opts?.mx !== undefined &&
      opts?.my !== undefined &&
      opts?.viewRect
        ? this.hitTestApertureHandle(opts.mx, opts.my, opts.viewRect)
        : null;
    const zoomTool: 'in' | 'out' | null =
      inMapRect && opts?.altKey ? 'out' : inMapRect && opts?.ctrlKey ? 'in' : null;
    const token = resolve2DMapCursor({
      tool,
      panning: Boolean(opts?.panning),
      canPan: this.viewport.zoom > 1.001,
      inMapRect,
      zoomTool,
      apertureHandle,
    });
    setElementCursor(this.canvasEl, token);
    return token;
  }

  private computeViewMapRectForCanvas(w: number, h: number): FitsCanvasRect {
    return computeViewMapRect(this.computeMapRect(w, h), this.viewport);
  }

  private attachViewportGestures(): () => void {
    const canvas = this.canvasEl;
    const touchPts = new Map<number, { x: number; y: number }>();
    let pinchPrevDist = 0;
    let pinchPrevMid: { x: number; y: number } | null = null;
    let mousePanId: number | null = null;
    let mousePanPrev: { x: number; y: number } | null = null;

    const getLocalPos = (ev: MouseEvent | PointerEvent | WheelEvent) => {
      const rect = canvas.getBoundingClientRect();
      return {
        rect,
        x: ev.clientX - rect.left,
        y: ev.clientY - rect.top,
      };
    };

    const inRect = (x: number, y: number, r: FitsCanvasRect) =>
      x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h;

    const updateCursor = (
      mx?: number,
      my?: number,
      mapRect?: FitsCanvasRect,
      ev?: MouseEvent | PointerEvent | WheelEvent,
    ) => {
      const viewRect =
        mapRect && canvas.getBoundingClientRect().width > 0
          ? computeViewMapRect(mapRect, this.viewport)
          : undefined;
      this.syncCanvasCursor({
        panning: mousePanId !== null,
        mx,
        my,
        mapRect,
        viewRect,
        ctrlKey: Boolean(ev?.ctrlKey || ev?.metaKey),
        altKey: Boolean(ev?.altKey),
      });
    };

    const applyViewport = (next: Map2DViewport, debounceMs = 120) => {
      const changed =
        Math.abs(next.zoom - this.viewport.zoom) > 1e-6 ||
        Math.abs(next.centerX - this.viewport.centerX) > 1e-6 ||
        Math.abs(next.centerY - this.viewport.centerY) > 1e-6;
      if (!changed) return;
      this.viewport = next;
      if (next.zoom <= 1.001) {
        this.clearFineOverlay(false);
      } else {
        this.scheduleHostedLevelSync(debounceMs);
      }
      if (this.active) {
        this.scheduleRedraw();
      }
    };

    const onWheel = (ev: WheelEvent) => {
      if (!this.currentMap) return;
      const { rect, x, y } = getLocalPos(ev);
      if (rect.width <= 0 || rect.height <= 0) return;
      const mapRect = this.computeMapRect(rect.width, rect.height);
      if (!inRect(x, y, mapRect)) return;
      ev.preventDefault();
      const rawDy =
        ev.deltaMode === 1 ? ev.deltaY * 16 : ev.deltaMode === 2 ? ev.deltaY * 240 : ev.deltaY;
      const coeff = ev.ctrlKey ? 0.01 : 0.0022;
      const factor = Math.max(0.5, Math.min(2.0, Math.exp(-rawDy * coeff)));
      const next = zoomMap2DViewportAt(this.viewport, mapRect, x, y, factor, this.getMaxZoom());
      applyViewport(next, 120);
      updateCursor(x, y, mapRect, ev);
    };

    const onPointerDown = (ev: PointerEvent) => {
      if (!this.currentMap) return;
      if (ev.defaultPrevented || this.inspector.isInteractingWithRegion()) return;
      const { rect, x, y } = getLocalPos(ev);
      if (rect.width <= 0 || rect.height <= 0) return;
      const mapRect = this.computeMapRect(rect.width, rect.height);
      if (ev.pointerType === 'touch') {
        if (!inRect(x, y, mapRect) && touchPts.size === 0) return;
        touchPts.set(ev.pointerId, { x, y });
        if (touchPts.size === 2) {
          const pts = Array.from(touchPts.values());
          pinchPrevDist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
          pinchPrevMid = { x: (pts[0].x + pts[1].x) * 0.5, y: (pts[0].y + pts[1].y) * 0.5 };
          mousePanId = null;
          mousePanPrev = null;
          ev.preventDefault();
        }
        return;
      }
      const canPan =
        this.viewport.zoom > 1.001 &&
        inRect(x, y, mapRect) &&
        (ev.button === 1 || (ev.button === 0 && this.inspector.getTool() === 'cursor'));
      if (canPan) {
        mousePanId = ev.pointerId;
        mousePanPrev = { x, y };
        canvas.setPointerCapture?.(ev.pointerId);
        lockGlobalCursor('grabbing');
        updateCursor(x, y, mapRect, ev);
        if (ev.button === 1) ev.preventDefault();
      }
    };

    const onPointerMove = (ev: PointerEvent) => {
      const { rect, x, y } = getLocalPos(ev);
      if (rect.width <= 0 || rect.height <= 0) return;
      const mapRect = this.computeMapRect(rect.width, rect.height);
      if (ev.pointerType === 'touch' && touchPts.has(ev.pointerId)) {
        touchPts.set(ev.pointerId, { x, y });
        if (touchPts.size === 2 && pinchPrevMid) {
          ev.preventDefault();
          const pts = Array.from(touchPts.values());
          const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
          const mid = { x: (pts[0].x + pts[1].x) * 0.5, y: (pts[0].y + pts[1].y) * 0.5 };
          let next = this.viewport;
          if (pinchPrevDist > 4 && dist > 4) {
            const factor = Math.max(0.5, Math.min(2.0, dist / pinchPrevDist));
            next = zoomMap2DViewportAt(next, mapRect, mid.x, mid.y, factor, this.getMaxZoom());
          }
          next = panMap2DViewportBy(next, mapRect, mid.x - pinchPrevMid.x, mid.y - pinchPrevMid.y, this.getMaxZoom());
          pinchPrevDist = dist;
          pinchPrevMid = mid;
          applyViewport(next, 140);
        }
        return;
      }
      if (mousePanId === ev.pointerId && mousePanPrev) {
        const dx = x - mousePanPrev.x;
        const dy = y - mousePanPrev.y;
        mousePanPrev = { x, y };
        const next = panMap2DViewportBy(this.viewport, mapRect, dx, dy, this.getMaxZoom());
        applyViewport(next, 120);
        return;
      }
      updateCursor(x, y, mapRect, ev);
      this.updateCursorReadout(x, y, mapRect);
    };

    const endPointer = (ev: PointerEvent) => {
      if (ev.pointerType === 'touch') {
        touchPts.delete(ev.pointerId);
        if (touchPts.size < 2) {
          pinchPrevDist = 0;
          pinchPrevMid = null;
        }
      }
      if (mousePanId === ev.pointerId) {
        mousePanId = null;
        mousePanPrev = null;
        lockGlobalCursor(null);
        const { rect, x, y } = getLocalPos(ev);
        if (rect.width > 0 && rect.height > 0) {
          updateCursor(x, y, this.computeMapRect(rect.width, rect.height), ev);
        } else {
          this.syncCanvasCursor();
        }
      }
    };

    const onDblClick = (ev: MouseEvent) => {
      if (!this.currentMap || this.viewport.zoom <= 1.001) return;
      if (this.inspector.getTool() === 'polygon') return;
      const { rect, x, y } = getLocalPos(ev);
      if (rect.width <= 0 || rect.height <= 0) return;
      const mapRect = this.computeMapRect(rect.width, rect.height);
      if (!inRect(x, y, mapRect)) return;
      ev.preventDefault();
      this.resetViewport(true);
    };

    const onPointerLeave = () => {
      if (this.valuesReadoutEl) this.valuesReadoutEl.textContent = '';
    };

    this.syncCanvasCursor();
    canvas.addEventListener('wheel', onWheel, { passive: false });
    canvas.addEventListener('pointerdown', onPointerDown);
    canvas.addEventListener('pointermove', onPointerMove);
    canvas.addEventListener('pointerleave', onPointerLeave);
    canvas.addEventListener('pointerup', endPointer);
    canvas.addEventListener('pointercancel', endPointer);
    canvas.addEventListener('dblclick', onDblClick);

    return () => {
      lockGlobalCursor(null);
      canvas.removeEventListener('wheel', onWheel);
      canvas.removeEventListener('pointerdown', onPointerDown);
      canvas.removeEventListener('pointermove', onPointerMove);
      canvas.removeEventListener('pointerleave', onPointerLeave);
      canvas.removeEventListener('pointerup', endPointer);
      canvas.removeEventListener('pointercancel', endPointer);
      canvas.removeEventListener('dblclick', onDblClick);
    };
  }

  private scheduleHostedLevelSync(delayMs = 120): void {
    if (this.destroyed || this.loadedFits) return;
    if (this.fineLevelTimer !== null) {
      clearTimeout(this.fineLevelTimer);
      this.fineLevelTimer = null;
    }
    if (delayMs <= 0) {
      void this.syncHostedFineLevel();
      return;
    }
    this.fineLevelTimer = setTimeout(() => {
      this.fineLevelTimer = null;
      void this.syncHostedFineLevel();
    }, delayMs);
  }

  private async getOrFetchHostedLevelCube(
    obj: CosmicObject,
    field: FieldId,
    levelKey: string,
    signal: AbortSignal,
  ): Promise<VolumeCube> {
    const cacheKey = `${obj.id}:${field}:hosted:${levelKey}`;
    const cached = this.volumeCubeCache.get(cacheKey);
    if (cached) {
      this.volumeCubeCache.delete(cacheKey);
      this.volumeCubeCache.set(cacheKey, cached);
      return cached;
    }
    const cube = await fetchHostedGasCube(obj, field, signal, levelKey);
    if (cube.source !== 'synthetic') {
      this.volumeCubeCache.set(cacheKey, cube);
      while (this.volumeCubeCache.size > 8) {
        const oldestKey = this.volumeCubeCache.keys().next().value;
        if (oldestKey === undefined) break;
        this.volumeCubeCache.delete(oldestKey);
      }
    }
    return cube;
  }

  private async syncHostedFineLevel(): Promise<void> {
    if (this.destroyed || this.loadedFits) return;
    const st = store.get();
    const obj = st.activeObject;
    const snap = this.syncCtrl.getSnapshot();
    const field = snap.field;
    const axis = snap.axis;
    const mode = this.ytMode;
    const coarseCube = this.activeVolumeCube;
    if (
      !coarseCube ||
      !hasHostedVizPack(obj) ||
      this.activeVolumeMeta?.objId !== obj.id ||
      this.activeVolumeMeta?.field !== field ||
      !this.currentMap
    ) {
      this.clearFineOverlay(true);
      return;
    }
    const volField = map2DFieldToVolumeField(field);
    if (!volField) {
      this.clearFineOverlay(true);
      return;
    }

    let levels =
      this.hostedLevels && this.hostedLevels.objId === obj.id && this.hostedLevels.field === field
        ? this.hostedLevels.levels
        : null;
    if (!levels) {
      try {
        this.levelsAbort?.abort();
        const ac = new AbortController();
        this.levelsAbort = ac;
        levels = await listHostedGasLevels(obj, volField, ac.signal);
        if (
          this.levelsAbort !== ac ||
          ac.signal.aborted ||
          this.destroyed ||
          this.loadedFits ||
          store.get().activeObject.id !== obj.id ||
          this.syncCtrl.getSnapshot().field !== field
        ) {
          return;
        }
        this.hostedLevels = { objId: obj.id, field, levels };
      } catch {
        return;
      }
    }
    if (levels.length < 2) {
      this.clearFineOverlay(true);
      return;
    }

    const coarseHalfKpc = this.currentMap.halfExtentKpc;
    const visibleHalfKpc = coarseHalfKpc / Math.max(1, this.viewport.zoom);
    const centerOffsetX = (2 * this.viewport.centerX - 1) * coarseHalfKpc;
    const centerOffsetY = (1 - 2 * this.viewport.centerY) * coarseHalfKpc;
    const target = selectHostedLevelForViewport(levels, visibleHalfKpc, centerOffsetX, centerOffsetY);
    if (!target || target.levelKey === hostedCubeLevelKey.get(coarseCube)) {
      this.clearFineOverlay(true);
      return;
    }

    const [cNx, cNy, cNz] = coarseCube.dims ?? [coarseCube.dim, coarseCube.dim, coarseCube.dim];
    const coarseDepth = axis === 'xy' ? cNz : axis === 'xz' ? cNy : cNx;
    const sliceIdx =
      mode === 'slice'
        ? clampSliceIndex(Math.round(this.sliceOffsetFrac * Math.max(0, coarseDepth - 1)), coarseDepth)
        : undefined;

    if (
      this.fineOverlay &&
      this.fineOverlay.objId === obj.id &&
      this.fineOverlay.field === field &&
      this.fineOverlay.axis === axis &&
      this.fineOverlay.mode === mode &&
      this.fineOverlay.levelKey === target.levelKey &&
      this.fineOverlay.sliceIndex === sliceIdx
    ) {
      return;
    }

    const gen = ++this.fineGen;
    this.fineLevelAbort?.abort();
    const ctrl = new AbortController();
    this.fineLevelAbort = ctrl;

    const isWeighted = mode === 'density_weighted';
    const needSeparateWeight = isWeighted && volField !== 'nH';
    let fineCube: VolumeCube;
    let fineWeightCube: VolumeCube | null = null;
    try {
      if (needSeparateWeight) {
        const [fc, fw] = await Promise.all([
          this.getOrFetchHostedLevelCube(obj, volField, target.levelKey, ctrl.signal),
          this.getOrFetchHostedLevelCube(obj, 'nH', target.levelKey, ctrl.signal).catch(() => null),
        ]);
        fineCube = fc;
        fineWeightCube = fw;
      } else {
        fineCube = await this.getOrFetchHostedLevelCube(obj, volField, target.levelKey, ctrl.signal);
        fineWeightCube = isWeighted ? fineCube : null;
      }
    } catch {
      return;
    }
    if (ctrl.signal.aborted || gen !== this.fineGen || this.destroyed || this.loadedFits) return;
    if (isWeighted && !fineWeightCube) return;

    const [fNx, fNy, fNz] = fineCube.dims ?? [fineCube.dim, fineCube.dim, fineCube.dim];
    const kpcScale = unitToKpcFactor(getCanonicalUnit(obj));
    const fineHalfKpc = Math.max(1e-9, fineCube.halfExtent * kpcScale);
    const coarseRange: [number, number] = [coarseCube.minVal, coarseCube.maxVal];
    const fineRange: [number, number] = [fineCube.minVal, fineCube.maxVal];

    let res: Volume2DResult | null;
    if (mode === 'slice') {
      res = computeNestedVolumeSlice2D(
        coarseDepth,
        coarseHalfKpc,
        sliceIdx ?? Math.floor(coarseDepth / 2),
        fineCube.data,
        fNx,
        fNy,
        fNz,
        fineHalfKpc,
        axis,
        fineRange,
      );
      if (!res) {
        // Slice plane lies outside [-fineHalfKpc, +fineHalfKpc]: show L0 cleanly without stale fine overlay.
        this.fineOverlay = null;
        this.fineRasterCache = null;
        if (this.active) this.redrawCanvas();
        return;
      }
    } else {
      const coarseWeightCube = isWeighted
        ? volField === 'nH'
          ? coarseCube
          : this.activeWeightCube
        : null;
      if (isWeighted && !coarseWeightCube) return;

      this.projInFlight++;
      this.syncLoading();
      try {
        res = await projectNestedVolume2DOffThread(
          [
            coarseCube.data,
            cNx,
            cNy,
            cNz,
            coarseHalfKpc,
            coarseRange,
            fineCube.data,
            fNx,
            fNy,
            fNz,
            fineHalfKpc,
            fineRange,
            axis,
            mode,
            coarseWeightCube ? coarseWeightCube.data : null,
            fineWeightCube ? fineWeightCube.data : null,
            {
              coarseWeightPhysicalRange: coarseWeightCube
                ? [coarseWeightCube.minVal, coarseWeightCube.maxVal]
                : coarseRange,
              fineWeightPhysicalRange: fineWeightCube
                ? [fineWeightCube.minVal, fineWeightCube.maxVal]
                : fineRange,
            },
          ],
          ctrl.signal,
        );
      } catch {
        return;
      } finally {
        this.projInFlight--;
        this.syncLoading();
      }
    }

    const snapNow = this.syncCtrl.getSnapshot();
    if (
      ctrl.signal.aborted ||
      gen !== this.fineGen ||
      this.destroyed ||
      this.loadedFits ||
      this.activeVolumeCube !== coarseCube ||
      this.ytMode !== mode ||
      snapNow.field !== field ||
      snapNow.axis !== axis ||
      store.get().activeObject.id !== obj.id
    ) {
      return;
    }

    this.fineOverlay = {
      objId: obj.id,
      field,
      axis,
      mode,
      sliceIndex: sliceIdx,
      levelKey: target.levelKey,
      halfExtentKpc: fineHalfKpc,
      coarseHalfKpc,
      width: res.width,
      height: res.height,
      values: res.values,
      yUp: true,
      fineCube,
      fineWeightCube,
    };
    this.fineRasterCache = null;
    if (this.active) {
      this.redrawCanvas();
    }
  }

  /** Big maps run as a server job: start it, poll its estimated progress, then fetch the map. */
  private async runMapJob(body: MapRenderBody, signal: AbortSignal): Promise<BackendFieldMapResponse> {
    const fail = async (res: Response): Promise<never> => {
      let b: unknown = null;
      try {
        b = await res.json();
      } catch {
        /* no JSON body */
      }
      if (res.status === 404 && !errorCodeOf(b)) throw new MapHttpError('The map job expired');
      throw mapHttpErrorOf(res.status, b, res.headers.get('Retry-After'));
    };
    const made = await fetch(`${API_BASE}/api/maps/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal,
    });
    if (!made.ok) return fail(made);
    const id = String(((await made.json()) as { id?: unknown }).id ?? '');
    if (!id) throw new Error('Invalid map job answer');
    const url = `${API_BASE}/api/maps/jobs/${encodeURIComponent(id)}`;
    this.jobProgress = 0;
    let dropped = false;
    const drop = (): void => {
      if (dropped) return;
      dropped = true;
      void fetch(url, { method: 'DELETE' }).catch(() => {});
    };
    signal.addEventListener('abort', drop, { once: true });
    try {
      for (;;) {
        await new Promise<void>((resolve, reject) => {
          if (signal.aborted) {
            reject(new DOMException('Aborted', 'AbortError'));
            return;
          }
          const onAbort = (): void => {
            clearTimeout(t);
            reject(new DOMException('Aborted', 'AbortError'));
          };
          const t = setTimeout(() => {
            signal.removeEventListener('abort', onAbort);
            resolve();
          }, 400);
          signal.addEventListener('abort', onAbort, { once: true });
        });
        const st = await fetch(`${url}?result=false`, { signal });
        if (!st.ok) return fail(st);
        const j = (await st.json()) as {
          state?: string; progress?: number; error?: unknown; error_status?: number;
          stage?: unknown; stages?: unknown; error_code?: unknown; error_detail?: unknown;
        };
        if (Number.isFinite(j.progress)) this.jobProgress = Math.min(1, Math.max(this.jobProgress ?? 0, Number(j.progress)));
        if (this.hostedBusy) this.hostedStatus = stageText(j.stage, j.stages);
        this.syncSettingsColumn();
        if (j.state === 'failed') {
          const e = j.error && typeof j.error === 'object' ? j.error : { error: String(j.error ?? '') };
          throw mapHttpErrorOf(Number(j.error_status) || 500, typeof j.error_code === 'string' ? { ...e, code: j.error_code, detail: j.error_detail } : e);
        }
        if (j.state === 'cancelled') throw new MapHttpError('Stopped');
        if (j.state === 'done') break;
      }
      const full = await fetch(url, { headers: { Accept: BINARY_ACCEPT }, signal });
      if (!full.ok) return fail(full);
      const payload = await readPayload<{ result?: BackendFieldMapResponse }>(full);
      if (!payload.result) throw new Error('Invalid backend 2D map payload');
      this.mapJobs.set(body, id);
      return payload.result;
    } finally {
      signal.removeEventListener('abort', drop);
      // The map is in hand, or the request is over: free the server's copy either way.
      drop();
      this.jobProgress = null;
    }
  }

  /** Text and elapsed time for a request that takes a while; jobs add an estimated progress. */
  private beginProgress(body: { n_pix: number; n_pix_x?: number; n_pix_y?: number }): void {
    this.endProgress();
    this.mapError = '';
    const w = body.n_pix_x ?? body.n_pix;
    const h = body.n_pix_y ?? body.n_pix;
    this.renderSize = `${w} by ${h}`;
    this.renderStartedAt = Date.now();
    this.progressTimer = setInterval(() => this.syncSettingsColumn(), 500);
    this.syncSettingsColumn();
  }

  private endProgress(): void {
    if (this.progressTimer !== null) clearInterval(this.progressTimer);
    this.progressTimer = null;
    this.renderStartedAt = 0;
    this.hostedBusy = false;
    this.hostedStatus = '';
    this.syncSettingsColumn();
  }

  private cancelRender(): void {
    const hosted = this.hostedBusy;
    this.fetchAbort?.abort();
    this.fetchAbort = null;
    ++this.fetchGen;
    this.fetching = false;
    this.jobProgress = null;
    this.endProgress();
    this.syncLoading();
    this.mapError = 'Stopped';
    // A stopped real-cell download keeps its part on the server; one click picks it up again.
    if (hosted) this.hostedAct = { label: 'Retry', run: () => this.refreshFromActiveObject() };
    if (!this.currentMap) this.showStopped();
    this.syncSettingsColumn();
  }

  private showStopped(): void {
    this.showNoMap(store.get().activeObject, this.shownFieldMeta(this.syncCtrl.getSnapshot().field).label, 'Stopped');
  }

  private setLoading(next: boolean): void {
    this.loading = next;
    this.el.classList.toggle('is-loading', next);
    this.syncBtnEl?.classList.toggle('is-loading', next);
    this.canvasStageEl?.classList.toggle('is-stale-loading', next && this.currentMap !== null);
    if (next) {
      this.canvasStageEl?.setAttribute('aria-busy', 'true');
    } else {
      this.canvasStageEl?.removeAttribute('aria-busy');
    }
    if (this.loadingHairlineEl) this.loadingHairlineEl.hidden = !next;
    if (this.computingPillEl) this.computingPillEl.hidden = !next;
    if (next) {
      if (!this.inFlightDone) {
        this.inFlightDone = inFlightTracker.begin({
          key: 'fits-2d-map',
          label: 'Computing 2D map…',
          workspace: 'fits',
        });
      }
    } else if (this.inFlightDone) {
      const done = this.inFlightDone;
      this.inFlightDone = null;
      done();
    }
  }

  private async getOrFetchVolumeCube(
    obj: CosmicObject,
    field: FieldId,
    signal: AbortSignal,
  ): Promise<VolumeCube> {
    const model = store.get().cloudyModel;
    const hostedPack = hasHostedVizPack(obj);
    const preferLocal = isPreferLocalOfflinePacksEnabled();
    const cacheKey =
      !hasHostedVizPack(obj) && isIon2DField(field)
        ? `${obj.id}:${field}:${model}`
        : hostedPack
          ? `${obj.id}:${field}:${preferLocal ? 'local' : 'hosted'}`
          : `${obj.id}:${field}`;
    const cached = this.volumeCubeCache.get(cacheKey);
    if (cached) {
      // Refresh LRU insertion order
      this.volumeCubeCache.delete(cacheKey);
      this.volumeCubeCache.set(cacheKey, cached);
      return cached;
    }
    // Check local CGSPACK1 archives first when Prefer Local Offline Packs is enabled,
    // falling back to the object's hosted viz pack (tng50-viz/2) or fetchVolumeCube.
    let cube: VolumeCube | null = null;
    if (hostedPack) {
      if (preferLocal) {
        cube = await fetchLocalPackfileVolumeCube({
          engineMode: 'hf-cloud',
          object: obj,
          field,
          center: [0, 0, 0],
          halfExtent: Math.max(1e-9, obj.boxSize * 0.5),
          lodLevel: 4,
          signal,
        });
      }
      if (!cube) {
        cube = await fetchHostedGasCube(obj, field, signal);
      }
    } else {
      cube = await fetchVolumeCube({
        engineMode: 'hf-cloud',
        object: obj,
        field,
        center: [0, 0, 0],
        halfExtent: Math.max(1e-9, obj.boxSize * 0.5),
        lodLevel: 4,
        model,
        signal,
      });
    }
    if (cube.source !== 'synthetic') {
      this.volumeCubeCache.set(cacheKey, cube);
      while (this.volumeCubeCache.size > 8) {
        const oldestKey = this.volumeCubeCache.keys().next().value;
        if (oldestKey === undefined) break;
        this.volumeCubeCache.delete(oldestKey);
      }
    }
    return cube;
  }

  private async getOrFetchHostedFieldCube(
    obj: CosmicObject,
    fieldKey: string,
    signal: AbortSignal,
  ): Promise<VolumeCube> {
    const cacheKey = `${obj.id}:hosted:${fieldKey}`;
    const cached = this.volumeCubeCache.get(cacheKey);
    if (cached) {
      this.volumeCubeCache.delete(cacheKey);
      this.volumeCubeCache.set(cacheKey, cached);
      return cached;
    }
    const cube = await fetchHostedGasCube(obj, fieldKey, signal);
    if (cube.source !== 'synthetic') {
      this.volumeCubeCache.set(cacheKey, cube);
      while (this.volumeCubeCache.size > 8) {
        const oldestKey = this.volumeCubeCache.keys().next().value;
        if (oldestKey === undefined) break;
        this.volumeCubeCache.delete(oldestKey);
      }
    }
    return cube;
  }

  /** Slices run inline (cheap, follows the slider); projections run in a worker (1.5 to 2.2 s at 256^3). */
  private async applyVolumeCubeMap(
    obj: CosmicObject,
    field: Map2DFieldId,
    axis: Map2DAxisId,
    cube: VolumeCube,
    weightCube: VolumeCube | null,
    signal?: AbortSignal,
    sigmaCube: VolumeCube | null = null,
  ): Promise<void> {
    const gen = ++this.projGen;
    const [nx, ny, nz] = cube.dims ?? [cube.dim, cube.dim, cube.dim];
    const dim = Math.max(nx, ny, nz);
    const kpcScale = unitToKpcFactor(getCanonicalUnit(obj));
    // Geometry of the cube itself: a hosted cube spans its level's half_kpc, not the object's boxSize.
    const boxKpc = Math.max(1e-9, 2 * cube.halfExtent * kpcScale);
    const halfExtentKpc = boxKpc * 0.5;
    const maxDim = Math.max(1, nx, ny, nz);
    const voxelKpc = boxKpc / maxDim;
    const physicalRange: [number, number] = [cube.minVal, cube.maxVal];
    const axisDepth = axis === 'xy' ? nz : axis === 'xz' ? ny : nx;
    const sliceIdx = clampSliceIndex(Math.round(this.sliceOffsetFrac * Math.max(0, axisDepth - 1)), axisDepth);
    const axisVel = hostedAxisVelocityFields(axis);
    const isLinearVelocity = field === 'vel_los' || cube.isLinear === true;
    const valueScale = field === 'vel_los' ? axisVel.sign : 1;

    const mode = this.ytMode;
    let res: Volume2DResult;
    if (field === 'velsigma_los' && sigmaCube) {
      if (mode === 'slice') {
        cancelVolume2DProjection();
        res = computeVolumeSlice2D(
          sigmaCube.data,
          nx,
          ny,
          nz,
          axis,
          sliceIdx,
          [sigmaCube.minVal, sigmaCube.maxVal],
        );
      } else if (weightCube) {
        cancelVolume2DProjection();
        res = computeVolumeVelSigma2D(
          cube.data,
          sigmaCube.data,
          weightCube.data,
          nx,
          ny,
          nz,
          axis,
          physicalRange,
          [sigmaCube.minVal, sigmaCube.maxVal],
          [weightCube.minVal, weightCube.maxVal],
          { sliceIndex: sliceIdx },
        );
      } else {
        throw new Error('velsigma_los requires mass density weight cube');
      }
    } else if (mode === 'slice') {
      cancelVolume2DProjection();
      res = computeVolumeSlice2D(cube.data, nx, ny, nz, axis, sliceIdx, physicalRange, valueScale);
    } else {
      this.projInFlight++;
      this.syncLoading();
      try {
        res = await projectVolume2DOffThread(
          [
            cube.data,
            nx,
            ny,
            nz,
            axis,
            mode,
            voxelKpc,
            physicalRange,
            mode === 'density_weighted' && weightCube ? weightCube.data : null,
            {
              sliceIndex: sliceIdx,
              weightPhysicalRange:
                mode === 'density_weighted' && weightCube ? [weightCube.minVal, weightCube.maxVal] : physicalRange,
              isLogField: !isLinearVelocity,
              valueScale,
            },
          ],
          signal,
        );
      } finally {
        this.projInFlight--;
        this.syncLoading();
      }
    }
    // Drop a result the user has already moved past (another field, axis, mode, object or a FITS file).
    const snapNow = this.syncCtrl.getSnapshot();
    if (
      signal?.aborted ||
      gen !== this.projGen ||
      this.destroyed ||
      this.loadedFits ||
      this.ytMode !== mode ||
      snapNow.field !== field ||
      snapNow.axis !== axis ||
      store.get().activeObject.id !== obj.id
    ) {
      return;
    }

    const meta = MAP_2D_FIELD_BY_ID[field] ?? MAP_2D_FIELD_BY_ID.nH;
    const baseProvenance = formatVolume2DProvenance(dim, this.ytMode, cube.source);
    const ionTag = formatIon2DProvenanceTag(
      field,
      cube.ionizationModel,
      cube.hiSource,
      cube.source === 'hf-cloud',
    );
    const provenance = joinInlineParts([baseProvenance, ionTag]);
    const ionNote = ionTag && hasHostedVizPack(obj) ? ionModelNote(cube.ionizationModel ?? 'not recorded') : '';
    const unitLabel = getVolume2DUnit(field, this.ytMode);
    const fieldName = mapQuantityLabel(meta.label, unitLabel);
    const modeTag =
      this.ytMode === 'slice'
        ? `Slice k=${res.sliceIndex}`
        : this.ytMode === 'density_weighted'
          ? 'Density-Weighted'
          : this.ytMode === 'max'
            ? 'Max'
            : 'Column';

    const rows = hostedCubeFrame.get(cube);
    if (rows) this.hostedRows = { objId: obj.id, rows };
    this.activeVolumeCube = cube;
    this.cellMap = null;
    this.cubePreview = { dim, voxelKpc };
    this.activeWeightCube = weightCube;
    this.activeSigmaCube = sigmaCube;
    this.activeVolumeMeta = { objId: obj.id, field, dim, source: cube.source };
    if (
      this.fineOverlay &&
      (this.fineOverlay.objId !== obj.id ||
        this.fineOverlay.field !== field ||
        this.fineOverlay.axis !== axis ||
        this.fineOverlay.mode !== mode ||
        this.fineOverlay.sliceIndex !== (mode === 'slice' ? res.sliceIndex : undefined))
    ) {
      this.clearFineOverlay(false);
    }
    this.syncCtrl.setDataSource('volume-cube');
    const canComputeHostedPv =
      hasHostedVizPack(obj) && peekHostedManifestHasFields(obj, ['rho', axisVel.velKey, axisVel.sigKey]);
    const pvFields: Pick<Map2DDescriptor, 'pvSource' | 'pvNoneReason' | 'computeHostedPv'> = canComputeHostedPv
      ? {
          pvSource: 'hosted-cube',
          computeHostedPv: async (slit, pvSignal) => {
            if (this.destroyed || pvSignal.aborted) {
              throw new DOMException('Aborted', 'AbortError');
            }
            const t0 = performance.now();
            const [rhoC, velC, sigC] = await Promise.all([
              this.getOrFetchHostedFieldCube(obj, 'rho', pvSignal),
              this.getOrFetchHostedFieldCube(obj, axisVel.velKey, pvSignal),
              this.getOrFetchHostedFieldCube(obj, axisVel.sigKey, pvSignal),
            ]);
            if (this.destroyed || pvSignal.aborted) {
              throw new DOMException('Aborted', 'AbortError');
            }
            const [pnx, pny, pnz] = rhoC.dims ?? [rhoC.dim, rhoC.dim, rhoC.dim];
            const pv = computeVolumePvSlice({
              rhoCube: rhoC.data,
              velCube: velC.data,
              sigCube: sigC.data,
              nx: pnx,
              ny: pny,
              nz: pnz,
              axis,
              halfExtentKpc,
              rhoRange: [rhoC.minVal, rhoC.maxVal],
              velRange: [velC.minVal, velC.maxVal],
              sigRange: [sigC.minVal, sigC.maxVal],
              velSign: axisVel.sign,
              slit,
              mapWidth: res.width,
              mapHeight: res.height,
            });
            return {
              cube_name: `${obj.name} (hosted ${axis})`,
              flux_unit: 'Msun / (kpc km/s)',
              pv,
              elapsed_ms: performance.now() - t0,
            };
          },
        }
      : {
          // The server PV slit would cut its own (demo) snapshot, not this object; the pack has no cell velocities.
          pvSource: 'none',
          pvNoneReason: PV_NONE_HOSTED,
        };
    this.setActiveMap({
      width: res.width,
      height: res.height,
      values: res.values,
      yUp: true,
      unit: unitLabel,
      label: `${obj.name}\u2003${fieldName} (${axis.toUpperCase()} ${modeTag})`,
      objectName: obj.name,
      fieldName,
      simcode: obj.suite,
      settings: [`Method ${modeTag}`, `Width ${sig4(boxKpc)} kpc`, `Depth ${sig4(mode === 'slice' ? voxelKpc : boxKpc)} kpc`, `Pixels ${res.width} by ${res.height}`, baseProvenance, ionTag].filter(Boolean),
      halfExtentKpc,
      redshift: obj.redshift,
      diverging: meta.signed,
      projectionAxis: axis,
      volumeMode: this.ytMode,
      sliceIndex: this.ytMode === 'slice' ? res.sliceIndex : undefined,
      volumeProvenance: provenance,
      ...(ionNote ? { note: ionNote } : {}),
      ...pvFields,
    }, this.mapKey(obj, field, axis));
    this.syncToolbarUi();
    this.updateHeaderMeta();
    this.inspector.onMapDataUpdated();
    if (this.active) {
      this.redrawCanvas();
      this.inspector.redrawInspectorCanvases();
    }
    if (hasHostedVizPack(obj)) {
      const volField = map2DFieldToVolumeField(field);
      if (volField) {
        this.levelsAbort?.abort();
        const ac = new AbortController();
        this.levelsAbort = ac;
        void listHostedGasLevels(obj, volField, ac.signal)
          .then((levels) => {
            if (
              this.levelsAbort !== ac ||
              this.destroyed ||
              ac.signal.aborted ||
              this.loadedFits ||
              store.get().activeObject.id !== obj.id ||
              this.syncCtrl.getSnapshot().field !== field
            ) {
              return;
            }
            this.hostedLevels = { objId: obj.id, field, levels };
            if (this.viewport.zoom > 1.001) {
              this.scheduleHostedLevelSync(0);
            }
          })
          .catch(() => {});
      }
    } else {
      this.hostedLevels = null;
      this.clearFineOverlay(false);
    }
  }

  /** What the server knows about this object's cells, without downloading them. */
  private async hostedPreflight(objId: string, signal: AbortSignal): Promise<HostedPreflight> {
    const res = await fetch(`${API_BASE}/api/maps/hosted/preflight?object_id=${encodeURIComponent(objId)}`, { signal });
    if (!res.ok) {
      let b: unknown = null;
      try {
        b = await res.json();
      } catch {
        /* no JSON body */
      }
      throw mapHttpErrorOf(res.status, b, res.headers.get('Retry-After'));
    }
    const pre = parsePreflight(await res.json());
    if (!pre) throw new MapHttpError('The server gave no answer about real cells for this object');
    if (pre.route === 'bricked' || !pre.fitsInMemory) throw new MapHttpError(hostedErrorInfo('bundle_too_large_use_bricked', {})?.text ?? '');
    return pre;
  }

  private refreshFromActiveObject(): void {
    if (this.destroyed || this.loadedFits) return;
    this.needsRefresh = false;
    const st = store.get();
    const obj = st.activeObject;
    const snap = this.syncCtrl.getSnapshot();
    const field = snap.field;
    const axis = snap.axis;
    const meta = this.shownFieldMeta(field);
    const starMap = this.activeParticle() === 'star';
    this.refreshParticleTypes(this.dataKey(obj));

    // A pinned Column falls back to Density-Weighted for intensive fields (a LOS integral of T has no meaning).
    const autoMode: Volume2DDisplayMode = this.ytModePinnedByUser
      ? effectiveMaps2DMode(this.ytMode, meta.extensive)
      : meta.extensive ? 'column' : 'density_weighted';
    if (this.ytMode !== autoMode) {
      this.ytMode = autoMode;
      this.syncToolbarUi();
    }

    // Another object's map never stays up under this object's name. A map of the same object stays, under
    // its own title, until the new one replaces it.
    const wantKey = this.mapKey(obj, field, axis);
    const sameObject = this.shownKey.startsWith(`${this.dataKey(obj)}|`);
    if (!sameObject || (!this.currentMap && this.shownKey !== wantKey)) {
      this.dropMap(obj, meta.label, `Loading ${obj.name}`);
    }

    const gen = ++this.fetchGen;
    this.fetchAbort?.abort();
    const ctrl = new AbortController();
    this.fetchAbort = ctrl;
    this.fetching = true;
    this.syncLoading();

    const isLocalSnapshot = Boolean(obj.hdf5Path) || obj.id.startsWith('native-');
    const volField = starMap ? null : map2DFieldToVolumeField(field);

    const hostedOn = this.hostedCellsOn();
    const hadMapError = Boolean(this.mapError);
    this.mapError = '';
    this.offline = false;
    if (this.serverTimer !== null) clearTimeout(this.serverTimer);
    this.serverTimer = null;
    this.hostedAsk = null;
    this.hostedAct = null;
    if (hostedOn || hadMapError) this.syncSettingsColumn();

    const runBackendMapsRender = async (hostedBody?: MapRenderBody): Promise<void> => {
      if (!hostedBody && !isLocalSnapshot && !this.prefs.serverDemo) {
        // The server draws a catalogue object from its hosted cells or as the chosen demo, nothing else.
        if (starMap && hasHostedVizPack(obj)) this.mapError = HOSTED_GAS_ONLY_LIMIT;
        this.showNoMap(obj, meta.label);
        this.syncSettingsColumn();
        return;
      }
      const reqBody = hostedBody ?? applyMapOptions(
        buildLive2DMapRequest(
          field,
          axis,
          obj.scale,
          this.prefs.nPix,
          this.prefs.fovUnit === 'rvir' ? this.prefs.fovWidth : 2,
          isLocalSnapshot,
          this.ytMode,
          st.cloudyModel,
          this.prefs.deposition,
          this.limits.maxPix,
        ),
        this.prefs,
        this.limits,
        this.ytMode,
      );
      const [reqW, reqH] = requestedPixels(reqBody);
      let pre: HostedPreflight | null = null;
      if (hostedBody) {
        this.mapError = '';
        pre = await this.hostedPreflight(obj.id, ctrl.signal);
        if (this.destroyed || ctrl.signal.aborted || gen !== this.fetchGen) return;
        if (!pre.cached && pre.bytes > HOSTED_CONFIRM_BYTES && !this.hostedApproved.has(obj.id)) {
          this.hostedAsk = { objId: obj.id, bytes: pre.bytes };
          this.hostedAct = { label: 'Start', run: () => { this.hostedApproved.add(obj.id); this.refreshFromActiveObject(); } };
          this.syncSettingsColumn();
          return;
        }
      }
      this.beginProgress(reqBody);
      if (pre) this.hostedBusy = true;
      let resp: BackendFieldMapResponse;
      const jobsOk = hasCap(this.limits, 'async_jobs');
      const asJob = pre
        ? jobsOk && !(pre.cached && !shouldUseJob(bodyMegapixels(reqBody), this.limits))
        : shouldUseJob(bodyMegapixels(reqBody), this.limits);
      let jobInstead = false;
      if (asJob) {
        resp = await this.runMapJob(reqBody, ctrl.signal);
      } else {
        const res = await fetch(`${API_BASE}/api/maps/render`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: BINARY_ACCEPT },
          body: JSON.stringify(reqBody),
          signal: ctrl.signal,
        });
        if (!res.ok) {
          let body: unknown = null;
          try {
            body = await res.json();
          } catch {
            /* no JSON body */
          }
          if (pre && jobsOk && errorCodeOf(body)?.code === 'use_jobs') jobInstead = true;
          else throw mapHttpErrorOf(res.status, body, res.headers.get('Retry-After'));
        }
        resp = jobInstead ? await this.runMapJob(reqBody, ctrl.signal) : await readPayload<BackendFieldMapResponse>(res);
      }
      if (this.destroyed || ctrl.signal.aborted || gen !== this.fetchGen || this.loadedFits) return;
      const hostedProv = hostedBody ? parseProvenance(resp.provenance) : null;
      if (hostedBody && (!hostedProv || hostedProv.objectId !== obj.id)) {
        // Never label a map as real cells unless the server says so, for this object.
        throw new MapHttpError('The server did not send real cells for this object, the preview stays');
      }
      const w = Number(resp.width);
      const h = Number(resp.height);
      if (
        !Number.isInteger(w) ||
        !Number.isInteger(h) ||
        w <= 0 ||
        h <= 0 ||
        w > 16384 ||
        h > 16384 ||
        !isNumericArray(resp.values) ||
        resp.values.length < w * h
      ) {
        throw new Error('Invalid backend 2D map payload');
      }
      const skyMap = typeof resp.projection === 'string' && resp.projection !== 'ortho';
      // A sky map has no kpc scale; 0 turns the scale bar and physical axes off instead of inventing one.
      const halfExtent = skyMap
        ? 0
        : Number.isFinite(resp.half_extent_kpc) && (resp.half_extent_kpc ?? 0) > 0
          ? (resp.half_extent_kpc as number)
          : Math.max(10, obj.boxSize * 0.5);
      this.mapError = '';
      this.shownProjection = typeof resp.projection === 'string' ? resp.projection : 'ortho';
      this.lastServerNote = reqH === null ? '' : pixelMismatchNote(reqW, w, h, reqH);
      const unitLabel = formatMapUnitUnicode(resp.unit || meta.unit);
      const fieldName = mapQuantityLabel(meta.label, unitLabel);
      if (resp.rvir_kpc && resp.rvir_kpc > 0) this.rvirKpc = { objId: obj.id, kpc: resp.rvir_kpc };
      const identity = hostedProv
        ? { displayObjectName: obj.name, dataSource: 'live-backend' as const, snapshotName: null }
        : resolveBackendMapIdentity(obj, resp.snapshot_name, isLocalSnapshot);
      const askedDemo = isLocalSnapshot ? /^demo-/i.test(obj.name) || /^demo-/i.test(obj.hdf5Path ?? '') : this.prefs.serverDemo;
      if (identity.dataSource === 'backend-demo' && !askedDemo) {
        // The server only has its built-in demo snapshot: never show it in place of this object.
        this.showNoMap(obj, meta.label, isLocalSnapshot ? 'The server no longer has this file open. Open it again with File, Open Snapshot' : '');
        return;
      }
      const backendModeTag = METHOD_TAGS[reqBody.method] ?? 'Column';

      const ionTag = starMap ? '' : formatIon2DProvenanceTag(
        field,
        resp.model ?? st.cloudyModel,
        resp.hi_source,
        false,
      );
      const baseBadge = hostedProv
        ? 'Real cells'
        : identity.dataSource === 'live-backend'
          ? 'Live Backend Projection'
          : 'Backend Demo Projection';
      const coldPhase = ionTag ? coldPhaseWarning(resp.cold_phase) : '';
      // the subsampling note, then the smoothing preset and cell set the server reports (nothing for the
      // defaults), so a narrow badge truncates the source and not these
      const tags = [mapSamplingLabel(resp.provenance), coldPhase, ...mapOptionTags(resp)].filter(Boolean);
      const backendProvenance = tags.length > 0 || ionTag ? joinInlineParts([...tags, baseBadge, ionTag]) : hostedProv ? baseBadge : undefined;

      this.activeVolumeCube = null;
      this.activeWeightCube = null;
      this.activeSigmaCube = null;
      this.activeVolumeMeta = null;
      this.syncCtrl.setDataSource(identity.dataSource);
      this.setActiveMap({
        width: w,
        height: h,
        values: resp.values,
        yUp: true,
        unit: unitLabel,
        label: `${identity.displayObjectName}\u2003${fieldName} (${axis.toUpperCase()} ${backendModeTag})`,
        objectName: identity.displayObjectName,
        fieldName,
        simcode: hostedProv ? obj.suite : resp.simcode,
        settings: serverMapSettings(reqBody, resp, backendModeTag, halfExtent, [
          ...tags, hostedProv ? 'Real cells' : identity.dataSource === 'backend-demo' ? 'Demo snapshot' : '', ionTag,
        ]),
        centerKpc: [reqBody.center_shift_kpc?.[0] ?? 0, reqBody.center_shift_kpc?.[1] ?? 0],
        halfExtentKpc: halfExtent,
        redshift: obj.redshift,
        diverging: meta.signed,
        projectionAxis: axis,
        volumeProvenance: backendProvenance,
        // the server's PV slit cuts the gas, so a star map or a real-cell map must not offer one
        ...(hostedProv
          ? { pvSource: 'none' as const, pvNoneReason: PV_NONE_HOSTED }
          : starMap
            ? { pvSource: 'none' as const, pvNoneReason: PV_NONE_STARS }
          : {
              pvSource: 'snapshot' as const,
              pvSnapshot: {
                view: axis,
                field,
                scale: obj.scale,
                demoScale: reqBody.demo_scale,
                halfExtentKpc: halfExtent,
              },
            }),
      }, wantKey);
      this.lastRenderBody = reqBody;
      this.cellMap = hostedProv ? { objId: obj.id, prov: hostedProv } : null;
      this.contourCache = null;
      void this.ensureVectors();
      this.syncToolbarUi();
      this.updateHeaderMeta();
      this.inspector.onMapDataUpdated();
      if (this.active) {
        this.redrawCanvas();
        this.inspector.redrawInspectorCanvases();
      }
    };

    const runCubes = async (allowBackend: boolean): Promise<void> => {
      // Wave 92A / #1496: When viewing any catalog halo without a local HDF5 snapshot loaded,
      // compute crisp yt-grade ProjectionPlot / SlicePlot directly from the real 256^3 volume cube.
      const useCubes = !isLocalSnapshot && !this.prefs.serverDemo && !starMap;
      if (useCubes && hasHostedVizPack(obj) && (field === 'vel_los' || field === 'velsigma_los')) {
        try {
          const axisVel = hostedAxisVelocityFields(axis);
          if (field === 'vel_los') {
            if (await hasHostedManifestFields(obj, ['rho', axisVel.velKey], ctrl.signal)) {
              const [velCube, rhoCube] = await Promise.all([
                this.getOrFetchHostedFieldCube(obj, axisVel.velKey, ctrl.signal),
                this.getOrFetchHostedFieldCube(obj, 'rho', ctrl.signal),
              ]);
              if (ctrl.signal.aborted || gen !== this.fetchGen || this.loadedFits) return;
              if (velCube.source !== 'synthetic' && rhoCube.source !== 'synthetic') {
                await this.applyVolumeCubeMap(obj, field, axis, velCube, rhoCube, ctrl.signal, null);
                return;
              }
            }
          } else if (await hasHostedManifestFields(obj, ['rho', axisVel.velKey, axisVel.sigKey], ctrl.signal)) {
            const [velCube, sigCube, rhoCube] = await Promise.all([
              this.getOrFetchHostedFieldCube(obj, axisVel.velKey, ctrl.signal),
              this.getOrFetchHostedFieldCube(obj, axisVel.sigKey, ctrl.signal),
              this.getOrFetchHostedFieldCube(obj, 'rho', ctrl.signal),
            ]);
            if (ctrl.signal.aborted || gen !== this.fetchGen || this.loadedFits) return;
            if (
              velCube.source !== 'synthetic' &&
              sigCube.source !== 'synthetic' &&
              rhoCube.source !== 'synthetic'
            ) {
              await this.applyVolumeCubeMap(obj, field, axis, velCube, rhoCube, ctrl.signal, sigCube);
              return;
            }
          }
        } catch (err) {
          if (ctrl.signal.aborted || (err instanceof Error && err.name === 'AbortError')) {
            return;
          }
          // Fall through cleanly to /api/maps/render -> honest empty state if cubes unavailable.
        }
      }

      if (useCubes && volField !== null) {
        try {
          const isWeighted = this.ytMode === 'density_weighted';
          const needSeparateWeight = isWeighted && volField !== 'nH';
          const useHostedRhoWeight =
            needSeparateWeight &&
            hasHostedVizPack(obj) &&
            (await hasHostedManifestFields(obj, ['rho'], ctrl.signal));
          const [primaryCube, fetchedWeightCube] = needSeparateWeight
            ? await Promise.all([
                this.getOrFetchVolumeCube(obj, volField, ctrl.signal),
                useHostedRhoWeight
                  ? this.getOrFetchHostedFieldCube(obj, 'rho', ctrl.signal).catch(() => null)
                  : this.getOrFetchVolumeCube(obj, 'nH', ctrl.signal).catch(() => null),
              ])
            : [await this.getOrFetchVolumeCube(obj, volField, ctrl.signal), null];

          if (ctrl.signal.aborted || gen !== this.fetchGen || this.loadedFits) return;

          if (primaryCube.source !== 'synthetic') {
            if (isWeighted) {
              const weightCube = volField === 'nH' ? primaryCube : fetchedWeightCube;
              if (weightCube && weightCube.source !== 'synthetic') {
                await this.applyVolumeCubeMap(obj, field, axis, primaryCube, weightCube, ctrl.signal, null);
                return;
              }
              // Required real weight cube unavailable: do not publish an unweighted mean labeled Density-Weighted.
            } else {
              await this.applyVolumeCubeMap(obj, field, axis, primaryCube, null, ctrl.signal, null);
              return;
            }
          }
        } catch (err) {
          if (ctrl.signal.aborted || (err instanceof Error && err.name === 'AbortError')) {
            return;
          }
          // Fall through cleanly to /api/maps/render if volume cube fetch failed.
        }
      }

      if (allowBackend) await runBackendMapsRender();
    };

    /** Real cells of this hosted object: the 256 cube is the instant preview, the cells replace it. */
    const runHostedCells = async (): Promise<void> => {
      const eff = hostedMapLimits(this.limits);
      const { scale: _scale, demo_scale: _demo, ...rest } = applyMapOptions(
        buildLive2DMapRequest(
          field,
          axis,
          obj.scale,
          this.prefs.nPix,
          this.prefs.fovUnit === 'rvir' ? this.prefs.fovWidth : 2,
          true,
          this.ytMode,
          st.cloudyModel,
          this.prefs.deposition,
          eff.maxPix,
        ),
        this.prefs,
        eff,
        this.ytMode,
      );
      try {
        await runBackendMapsRender({ ...rest, source: 'hosted_cells', object_id: obj.id });
      } catch (err) {
        if (err instanceof MapHttpError || ctrl.signal.aborted || (err instanceof Error && err.name === 'AbortError')) throw err;
        // A failed real-cell request never swaps the preview for a stand-in map.
        const offline = isNoAnswer(err);
        throw new MapHttpError(offline ? mapErrorText(err) : err instanceof Error ? err.message : String(err), offline ? 'retry' : null, offline);
      }
    };

    const runPipeline = async (): Promise<void> => {
      if (!hostedOn) return runCubes(true);
      if (this.cellMap?.objId !== obj.id) await runCubes(false);
      if (ctrl.signal.aborted || gen !== this.fetchGen || this.loadedFits) return;
      await runHostedCells();
    };

    void runPipeline()
      .catch((err: unknown) => {
        if (ctrl.signal.aborted || gen !== this.fetchGen || this.loadedFits) return;
        const info = err instanceof MapHttpError ? err : new MapHttpError(mapErrorText(err), 'retry', isNoAnswer(err));
        this.mapError = info.message;
        this.offline = info.offline;
        this.hostedAct = info.action
          ? { label: info.action === 'fast' ? 'Use Fast' : 'Retry', run: () => (info.action === 'fast' ? this.commitPrefs({ deposition: 'fast' }, true) : this.refreshFromActiveObject()) }
          : null;
        // A map of what was asked for (the preview, or the last settings) stays. Any other map goes.
        if (!this.currentMap || this.shownKey !== wantKey) this.showNoMap(obj, meta.label, info.message);
        this.syncSettingsColumn();
        if (info.offline) this.watchServer();
      })
      .finally(() => {
        if (gen === this.fetchGen) {
          this.fetching = false;
          if (!this.destroyed && !this.currentMap && this.hostedAsk && this.emptyStateEl.hidden) {
            this.showNoMap(obj, meta.label, downloadLine(this.hostedAsk.bytes));
          }
          if (this.destroyed) {
            if (this.progressTimer !== null) {
              clearInterval(this.progressTimer);
              this.progressTimer = null;
            }
          } else {
            this.endProgress();
            this.syncLoading();
          }
        }
      });
  }

  private loadHostedCellsFromEmptyState(): void {
    uisfx.play('select');
    const obj = store.get().activeObject;
    const targetObjId = obj?.id ?? null;
    if (targetObjId) this.hostedApproved.add(targetObjId);
    if (this.prefs.particle !== 'gas' || this.prefs.serverDemo) {
      this.prefs = { ...this.prefs, particle: 'gas', serverDemo: false };
      saveMaps2DPrefs(this.prefs);
      this.syncSettingsColumn();
    }
    if (!this.limitsLoaded) {
      void this.requestMapLimits().then(() => {
        if (
          this.destroyed ||
          !this.active ||
          this.loadedFits ||
          store.get().activeObject.id !== targetObjId
        ) {
          return;
        }
        this.syncSettingsColumn();
        this.refreshFromActiveObject();
      });
      return;
    }
    if (!this.active || this.loadedFits) return;
    this.refreshFromActiveObject();
  }

  /** The server gave no answer: look for it every few seconds while the tab is open, then ask for the map again. */
  private watchServer(): void {
    if (this.serverTimer !== null) clearTimeout(this.serverTimer);
    this.serverTimer = setTimeout(() => {
      this.serverTimer = null;
      if (this.destroyed || !this.active || !this.offline || this.loadedFits) return;
      // JSON, so a static host that answers every path with a page does not count
      void fetch(`${API_BASE}/api/health`)
        .then(async (r) => r.ok && Boolean(await r.json()))
        .catch(() => false)
        .then((up) => {
          if (this.destroyed || !this.active || !this.offline || this.loadedFits) return;
          if (!up) this.watchServer();
          else void this.retryAfterOffline();
        });
    }, this.serverCheckMs);
  }

  /** What the server offers may have been asked while it was away, so ask that again first. */
  private async retryAfterOffline(): Promise<void> {
    this.limitsRequested = null;
    await this.requestMapLimits();
    if (!this.destroyed && this.active && this.offline && !this.loadedFits) this.refreshFromActiveObject();
  }

  private mapKey(obj: CosmicObject, field: Map2DFieldId, axis: Map2DAxisId): string {
    return `${this.dataKey(obj)}|${this.activeParticle() === 'star' ? `star:${this.prefs.particleField}` : field}|${axis}`;
  }

  /** Takes the map off the screen, with its cuts, histogram, region numbers and exports; `text` stands in its place. */
  private dropMap(obj: CosmicObject, fieldLabel: string, text: string): void {
    const snap = this.syncCtrl.getSnapshot();
    this.shownKey = this.mapKey(obj, snap.field, snap.axis);
    if (this.currentMap) this.referenceMap = this.currentMap;
    this.lastRenderBody = null;
    this.cellMap = null;
    this.activeVolumeCube = null;
    this.activeWeightCube = null;
    this.activeSigmaCube = null;
    this.activeVolumeMeta = null;
    this.hostedLevels = null;
    this.resetViewport(false);
    this.currentMap = null;
    this.rasterCache = null;
    this.noMapText = text;
    setInlineParts(this.titleEl, [obj.name, fieldLabel]);
    this.metaEl.textContent = '';
    this.emptyStateEl.hidden = true;
    this.syncToolbarUi();
    this.syncColorbarStudioUi();
    this.inspector.onMapDataUpdated();
    if (this.active) this.redrawCanvas();
  }

  /** No map to show: says so in place of one, with `reason` when the request failed and what to do next. */
  private showNoMap(obj: CosmicObject, fieldLabel: string, reason = ''): void {
    // The card carries the words; the canvas under it stays empty.
    this.dropMap(obj, fieldLabel, ' ');
    if (this.emptyStateEl) {
      const hasHostedPack = Boolean(obj && typeof obj.id === 'string' && hasHostedVizPack(obj));
      const serverCellsKnownOff =
        Boolean(this.limitsLoaded) && (!this.limits?.hostedCells || !hasCap(this.limits, 'hosted_cells'));
      const canOfferHostedCells = hasHostedPack && !serverCellsKnownOff && (!reason || this.hostedAsk !== null);
      this.emptyTitleEl.textContent = `No ${fieldLabel} map for ${obj.name}`;
      this.emptyDescEl.textContent = reason
        ? `${reason}.${this.offline ? ' Trying again until it answers.' : ''}`
        : canOfferHostedCells
        ? 'Load the hosted real-cell gas map for this object, switch to another example, or open a local FITS file.'
        : hasHostedPack
          ? 'Hosted real-cell maps need the HaloSight server or desktop app. Try another example or open a local FITS file.'
          : 'This field needs a local HDF5 snapshot or FITS image. Try a hosted example or open a file.';
      if (this.emptyHostedCellsBtn) {
        this.emptyHostedCellsBtn.hidden = !canOfferHostedCells;
        this.emptyHostedCellsBtn.classList.toggle('is-primary', canOfferHostedCells);
      }
      if (this.emptyExampleBtn) {
        this.emptyExampleBtn.classList.toggle('is-primary', !canOfferHostedCells);
      }
      this.emptySwitchNhBtn.hidden = this.syncCtrl.getSnapshot().field === 'nH';
      this.emptyStateEl.hidden = false;
    }
  }

  /** `key` is the `mapKey` of what the map was made for; a local file has none. */
  private setActiveMap(next: Map2DDescriptor, key: string): void {
    this.shownKey = key;
    this.noMapText = null;
    this.lastRenderBody = null;
    this.cellMap = null;
    if (this.emptyStateEl) {
      this.emptyStateEl.hidden = true;
    }
    if (this.currentMap && this.currentMap.label !== next.label) {
      this.referenceMap = this.currentMap;
    }
    if (!this.currentMap || this.currentMap.label !== next.label) {
      // A hand-set range for this field survives a new object; otherwise the range is automatic.
      this.customLimits = this.manualLimits.get(this.limitKey()) ?? null;
    }
    this.currentMap = next;
  }

  /** The previous map. */
  private getBlinkReferenceMap(): Map2DDescriptor | null {
    return this.referenceMap;
  }

  private getDisplayMap(): Map2DDescriptor | null {
    if (!this.currentMap) return null;
    if (this.blinkFrameIdx === 1 && this.inspector?.isBlinking()) {
      return this.getBlinkReferenceMap() ?? this.currentMap;
    }
    return this.currentMap;
  }

  private getActiveFineOverlay(desc: Map2DDescriptor): NonNullable<FitsWorkspace['fineOverlay']> | null {
    const zoom = this.viewport?.zoom ?? 1;
    if (!this.fineOverlay || desc !== this.currentMap || zoom <= 1.001) return null;
    const snap = this.syncCtrl.getSnapshot();
    if (
      this.fineOverlay.objId !== store.get().activeObject.id ||
      this.fineOverlay.field !== snap.field ||
      this.fineOverlay.axis !== snap.axis ||
      this.fineOverlay.mode !== this.ytMode
    ) {
      return null;
    }
    return this.fineOverlay;
  }

  private getProvenanceBadgeText(desc: Map2DDescriptor): string {
    const snap = this.syncCtrl?.getSnapshot();
    if (!snap) return desc.volumeProvenance ?? '';
    if (snap.dataSource === 'local-fits') {
      return `FITS: ${snap.loadedFitsPath ?? 'local'}`;
    }
    if (snap.dataSource === 'volume-cube') {
      const base =
        desc.volumeProvenance ??
        formatVolume2DProvenance(
          this.activeVolumeMeta?.dim ?? 256,
          this.ytMode,
          this.activeVolumeMeta?.source ?? 'hf-cloud',
        );
      const fine = this.getActiveFineOverlay(desc);
      if (!fine) return base;
      const coarseKey =
        (this.activeVolumeCube ? hostedCubeLevelKey.get(this.activeVolumeCube) : undefined) ?? 'L0';
      const levelTag =
        fine.mode === 'slice'
          ? fine.levelKey
          : `${coarseKey}+${fine.levelKey} (±${formatPhysicalLength(fine.coarseHalfKpc, 'kpc', true)})`;
      return joinInlineParts([base, levelTag]);
    }
    if (snap.dataSource === 'live-backend') return desc.volumeProvenance ?? 'Live Backend Projection';
    if (snap.dataSource === 'backend-demo') return desc.volumeProvenance ?? 'Backend Demo Projection';
    return desc.volumeProvenance ?? '';
  }

  private updateHeaderMeta(): void {
    const desc = this.getDisplayMap();
    if (!desc) return;
    // label keeps 'object | field' for FITS OBJECT and filenames; the header shows them as two items.
    setInlineParts(this.titleEl, String(desc.label || '2D Map').split('\u2003'));
    // Provenance is drawn once, as the canvas badge; the header keeps size and unit.
    const metaParts: string[] = [`${desc.width} × ${desc.height}`];
    if (typeof desc.unit === 'string' && desc.unit.trim().length > 0) {
      metaParts.push(desc.unit);
    }
    if (
      typeof desc.raDeg === 'number' &&
      Number.isFinite(desc.raDeg) &&
      typeof desc.decDeg === 'number' &&
      Number.isFinite(desc.decDeg)
    ) {
      metaParts.push(`RA ${desc.raDeg.toFixed(2)} deg Dec ${desc.decDeg.toFixed(2)} deg`);
    }
    setInlineParts(this.metaEl, metaParts);
  }

  private computeMapRect(w: number, h: number): { x: number; y: number; w: number; h: number } {
    const desc = this.getDisplayMap();
    const aspect = desc ? desc.width / Math.max(1, desc.height) : 1;
    return computeFitsCanvasHudLayout(w, h, aspect).mapRect;
  }

  private drawCanvasProvenanceBadge(
    ctx: CanvasRenderingContext2D,
    layout: FitsCanvasHudLayout,
    provenanceText: string,
    isLight: boolean,
    names: string[] = [],
  ): void {
    if (!(provenanceText || names.length) || typeof ctx.fillText !== 'function' || typeof ctx.measureText !== 'function') return;
    const { provenanceRect, compact } = layout;
    ctx.save();
    ctx.font = `600 ${compact ? 9.5 : 10}px ui-monospace, SFMono-Regular, Menlo, monospace`;
    const padX = compact ? 6 : 8;
    const maxTextW = Math.max(24, provenanceRect.w - padX * 2);
    // The longest name that leaves the provenance whole; the object's own name always.
    const texts = names.map((n) => joinInlineParts([n, provenanceText]));
    let label = texts.find((t) => ctx.measureText(t).width <= maxTextW) ?? texts[texts.length - 1] ?? provenanceText;
    if (ctx.measureText(label).width > maxTextW) {
      while (label.length > 4 && ctx.measureText(`${label}...`).width > maxTextW) {
        label = label.slice(0, -1);
      }
      label = `${label.trimEnd()}...`;
    }
    const measuredW = Math.min(provenanceRect.w, Math.ceil(ctx.measureText(label).width) + padX * 2);
    const bx = provenanceRect.x;
    const by = provenanceRect.y;
    const bh = provenanceRect.h;

    ctx.fillStyle = isLight ? '#ffffff' : '#212121';
    ctx.strokeStyle = isLight ? 'rgba(23, 23, 23, 0.16)' : 'rgba(255, 255, 255, 0.14)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    if (typeof ctx.roundRect === 'function') {
      ctx.roundRect(bx + 0.5, by + 0.5, measuredW - 1, bh - 1, 5);
    } else {
      ctx.rect(bx + 0.5, by + 0.5, measuredW - 1, bh - 1);
    }
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = isLight ? '#171717' : '#ececec';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, bx + padX, by + bh * 0.5 + 0.5, maxTextW);
    ctx.restore();
  }

  private drawCanvasColorbar(
    ctx: CanvasRenderingContext2D,
    layout: FitsCanvasHudLayout,
    cmapName: string,
    vLo: number,
    vHi: number,
    unit: string,
    isLight: boolean,
    stretchCtx: StretchContext | null,
    cmapInverted = false,
  ): void {
    const { colorbarBarRect, colorbarGroupRect, compact } = layout;
    const { x: cbX, y: cbY, w: cbW, h: cbH } = colorbarBarRect;
    if (cbH < 24 || cbW < 6 || typeof ctx.fillText !== 'function') return;

    const [safeLo, safeHi] = clampVminVmax(vLo, vHi, 0, 1);
    ctx.save();
    paintStretchColorbarRamp(ctx, cbX, cbY, cbW, cbH, cmapName, safeLo, safeHi, stretchCtx, cmapInverted);

    ctx.strokeStyle = isLight ? 'rgba(23, 23, 23, 0.28)' : 'rgba(255, 255, 255, 0.24)';
    ctx.lineWidth = 1;
    ctx.strokeRect(cbX + 0.5, cbY + 0.5, cbW - 1, cbH - 1);

    const fmtTick = (v: number): string =>
      !Number.isFinite(v)
        ? '0'
        : Math.abs(v) >= 1e4 || (Math.abs(v) < 1e-2 && v !== 0)
          ? formatSciUnicode(v, 1)
          : v.toFixed(Math.abs(v) >= 100 ? 0 : 1);
    const vMid = Number.isFinite(safeLo + safeHi) ? (safeLo + safeHi) * 0.5 : safeLo * 0.5 + safeHi * 0.5;

    const labelX = cbX + cbW + (compact ? 5 : 6);
    const maxTickW = Math.max(24, colorbarGroupRect.x + colorbarGroupRect.w - labelX - (compact ? 2 : 16));
    ctx.fillStyle = isLight ? '#171717' : '#e2e8f0';
    ctx.font = `600 ${compact ? 9 : 10}px ui-monospace, SFMono-Regular, Menlo, monospace`;
    ctx.textAlign = 'left';

    ctx.textBaseline = 'top';
    ctx.fillText(fmtTick(safeHi), labelX, cbY, maxTickW);
    if (cbH >= 64) {
      ctx.textBaseline = 'middle';
      ctx.fillText(fmtTick(vMid), labelX, cbY + cbH * 0.5, maxTickW);
    }
    ctx.textBaseline = 'bottom';
    ctx.fillText(fmtTick(safeLo), labelX, cbY + cbH, maxTickW);

    if (unit && !compact && cbH >= 90) {
      const unitX = colorbarGroupRect.x + colorbarGroupRect.w - 6;
      ctx.save();
      ctx.fillStyle = isLight ? '#171717' : '#ececec';
      ctx.font = '600 9.5px -apple-system, BlinkMacSystemFont, system-ui, sans-serif';
      ctx.translate(unitX, cbY + cbH * 0.5);
      ctx.rotate(-Math.PI / 2);
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(unit, 0, 0, cbH - 12);
      ctx.restore();
    }
    ctx.restore();
  }

  private drawCanvasScalebar(
    ctx: CanvasRenderingContext2D,
    layout: FitsCanvasHudLayout,
    desc: Map2DDescriptor,
    isLight: boolean,
  ): void {
    if (typeof ctx.fillText !== 'function' || typeof ctx.measureText !== 'function') return;
    const { scalebarRect, mapRect, compact } = layout;
    const padX = 7;
    if (scalebarRect.h < 18 || scalebarRect.w < padX * 2 + 18) return;
    const visibleHalfKpc = desc.halfExtentKpc / Math.max(1, this.viewport?.zoom ?? 1);
    const metrics = computeNicePhysicalScalebar(
      visibleHalfKpc,
      mapRect.w,
      scalebarRect.w - padX * 2,
    );
    if (!metrics) return;

    ctx.save();
    ctx.font = `600 ${compact ? 8.5 : 9.5}px ui-monospace, SFMono-Regular, Menlo, monospace`;
    const contentW = Math.max(metrics.barPx, ctx.measureText(metrics.label).width);
    const boxW = Math.min(scalebarRect.w, Math.ceil(contentW) + padX * 2);
    const boxH = scalebarRect.h;
    const bx = scalebarRect.x;
    const by = scalebarRect.y;

    ctx.fillStyle = isLight ? 'rgba(255, 255, 255, 0.94)' : 'rgba(23, 23, 23, 0.88)';
    ctx.strokeStyle = isLight ? 'rgba(23, 23, 23, 0.24)' : 'rgba(255, 255, 255, 0.22)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    if (typeof ctx.roundRect === 'function') {
      ctx.roundRect(bx + 0.5, by + 0.5, boxW - 1, boxH - 1, 5);
    } else {
      ctx.rect(bx + 0.5, by + 0.5, boxW - 1, boxH - 1);
    }
    ctx.fill();
    ctx.stroke();

    const barPx = metrics.barPx;
    const barX0 = bx + padX;
    const barY = by + boxH - 5.5;
    ctx.strokeStyle = isLight ? '#171717' : '#f2cf80';
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.moveTo(barX0, barY);
    ctx.lineTo(barX0 + barPx, barY);
    ctx.moveTo(barX0, barY - 2.5);
    ctx.lineTo(barX0, barY + 2.5);
    ctx.moveTo(barX0 + barPx, barY - 2.5);
    ctx.lineTo(barX0 + barPx, barY + 2.5);
    ctx.stroke();

    ctx.fillStyle = isLight ? '#171717' : '#ececec';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'bottom';
    ctx.fillText(metrics.label, barX0, barY - 3, boxW - padX * 2);
    ctx.restore();
  }

  private drawNoMap(text: string): void {
    const rawRect = this.canvasEl.getBoundingClientRect();
    const rect = {
      width: Number.isFinite(rawRect.width) ? rawRect.width : 1,
      height: Number.isFinite(rawRect.height) ? rawRect.height : 1,
    };
    const cssW = Math.max(1, Math.floor(rect.width));
    const cssH = Math.max(1, Math.floor(rect.height));
    const dpr = getCappedDpr();
    const targetW = Math.round(cssW * dpr);
    const targetH = Math.round(cssH * dpr);
    if (this.canvasEl.width !== targetW || this.canvasEl.height !== targetH) {
      this.canvasEl.width = targetW;
      this.canvasEl.height = targetH;
    }
    const ctx = this.canvasEl.getContext('2d');
    if (!ctx) return;
    const isLight = store.get().theme === 'light';
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = isLight ? '#f4f5f7' : '#060911';
    ctx.fillRect(0, 0, cssW, cssH);
    if (typeof ctx.fillText !== 'function') return;
    ctx.fillStyle = isLight ? '#4b5563' : '#9ca3af';
    ctx.font = '500 13px ui-sans-serif, system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, cssW / 2, cssH / 2);
  }

  /**
   * Catalog entry of the store's selected hosted sightline; resolves asynchronously, then redraws.
   * With nothing selected yet (2D opened before Spectra cast), select the ray a cast would open with.
   */
  private resolveHostedRayEntry(obj: CosmicObject): HostedSightlineEntry | null {
    if (this.destroyed) return null;
    const sid = store.getSelectedSightlineId();
    if (!sid && store.isCustomRayActive()) return null;
    const r = store.get().ray;
    const key =
      sid ??
      (store.shouldMatchNearestSightline()
        ? `~${r.impactB.toFixed(4)}|${Math.round(r.azimuthDeg)}|${Math.round(r.inclinationDeg)}`
        : '');
    const cur = this.hostedRayEntry;
    if (cur && cur.objId === obj.id && cur.sid === key) return cur.entry;
    const pending = { objId: obj.id, sid: key, entry: null as HostedSightlineEntry | null };
    this.hostedRayEntry = pending;
    void fetchHostedCatalog(obj)
      .then((cat) => {
        if (this.destroyed || this.hostedRayEntry !== pending || !cat) return;
        if (sid) {
          pending.entry = cat.entries.find((e) => e.id === sid) ?? null;
          if (pending.entry && this.active) this.redrawCanvas();
          return;
        }
        const st = store.get();
        if (st.activeObject.id !== obj.id || store.getSelectedSightlineId()) return;
        const picked = selectHostedSightlineEntry(cat, obj, st.ray, null, store.shouldMatchNearestSightline());
        if (!picked) return;
        if (store.shouldMatchNearestSightline()) {
          // Nearest-match mode: draw Spectra's pick for this geometry without pinning a sid (that would end the mode).
          pending.entry = picked.entry;
          if (this.active) this.redrawCanvas();
          return;
        }
        const e = picked.entry;
        // The store change notifies 'ray', which redraws and resolves this sid.
        store.selectSightline(
          e.id,
          hostedSelectionRay(obj, e.b_kpc, Number.isFinite(e.azimuth_deg) ? Number(e.azimuth_deg) : 0, hostedEntryInclinationDeg(e)),
        );
      })
      .catch(() => {});
    return null;
  }

  /** The shown map is tilted or turned from the base view, which the sightline is known in. */
  private viewTilted(): boolean {
    return Boolean(this.lastRenderBody?.inclination_deg || this.lastRenderBody?.azimuth_deg);
  }

  private drawSightlineOverlay(
    ctx: CanvasRenderingContext2D,
    mapRect: { x: number; y: number; w: number; h: number },
    clipRect?: { x: number; y: number; w: number; h: number },
  ): void {
    const clip = clipRect ?? mapRect;
    if (!this.prefs.showSightline || (this.shownProjection !== 'ortho' && this.lastRenderBody !== null)) return;
    if (!this.syncCtrl.isLiveSynced() || !this.currentMap || this.viewTilted()) return;
    // Blink may show the map of another object: this sightline is not on it.
    if (this.getDisplayMap() !== this.currentMap) return;
    const st = store.get();
    const obj = st.activeObject;
    // The map on screen may still be the previous axis while the new one loads.
    const axis = this.currentMap.projectionAxis ?? this.syncCtrl.getSnapshot().axis;
    const bounds = getPhysicalRayBounds(obj);
    const mapHalfExtentKpc = this.currentMap.halfExtentKpc;
    let proj: ProjectedRay2D;
    let bText: string;
    let bProjText: string;
    const sid = store.getSelectedSightlineId();
    const customRay = sid ? customRayFor(obj.id, sid) : castLineFor(obj.id, st.ray);
    if (hasHostedVizPack(obj)) {
      // Catalog object: draw the selected hosted ray (the one in Spectra and 3D View) on its own cube or cells, or nothing.
      const own = this.activeVolumeMeta?.objId === obj.id || this.cellMap?.objId === obj.id;
      const rows = own && this.hostedRows?.objId === obj.id ? this.hostedRows.rows : undefined;
      const entry = customRay ?? (rows ? this.resolveHostedRayEntry(obj) : null);
      if (!rows || !entry?.p0 || !entry.p1) return;
      proj = customRay
        ? projectEndpointsTo2DMap(entry.p0, entry.p1, axis, mapHalfExtentKpc)
        : projectHostedRayTo2D(entry.p0, entry.p1, rows, axis, mapHalfExtentKpc);
      bText = formatHostedImpactKpc(entry.b_kpc, obj);
      bProjText = formatHostedImpactKpc(proj.bProjNorm * mapHalfExtentKpc, obj);
    } else if (customRay?.p0 && customRay.p1) {
      // Two-point or slider ray on local cells: draw its exact segment, not a full-box line through its b.
      proj = projectEndpointsTo2DMap(customRay.p0, customRay.p1, axis, mapHalfExtentKpc);
      bText = formatPhysicalLength(customRay.b_kpc / bounds.toKpc, bounds.unit, true);
      bProjText = formatPhysicalLength((proj.bProjNorm * mapHalfExtentKpc) / bounds.toKpc, bounds.unit, true);
    } else {
      proj = projectRayTo2DMap(st.ray, axis, bounds.halfBox * bounds.toKpc, mapHalfExtentKpc);
      const bPhys = st.ray.impactB * bounds.halfBox;
      bText = formatPhysicalLength(bPhys, bounds.unit, true);
      bProjText =
        proj.bNorm > 1e-4 ? formatPhysicalLength(bPhys * (proj.bProjNorm / proj.bNorm), bounds.unit, true) : bText;
    }

    // Pixels are square, so one scale serves both axes; the object centre moves with a shifted view.
    const halfW = mapRect.w * 0.5;
    const halfH = halfW;
    const [shiftX, shiftY] = this.currentMap.centerKpc ?? [0, 0];
    const cx = mapRect.x + mapRect.w * 0.5 - (shiftX / mapHalfExtentKpc) * halfW;
    const cy = mapRect.y + mapRect.h * 0.5 + (shiftY / mapHalfExtentKpc) * halfW;
    const rx = cx + proj.nx * halfW;
    const ry = cy - proj.ny * halfH;
    const inBounds = rx >= mapRect.x && rx <= mapRect.x + mapRect.w && ry >= mapRect.y && ry <= mapRect.y + mapRect.h;
    // Use the 2D projected impact-parameter distance so the dashed ring always agrees with the reticle
    const ringRadius = Math.hypot(rx - cx, ry - cy);
    const sx = cx + proj.startNx * halfW;
    const sy = cy - proj.startNy * halfH;
    const ex = cx + proj.endNx * halfW;
    const ey = cy - proj.endNy * halfH;

    ctx.save();
    ctx.beginPath();
    ctx.rect(clip.x, clip.y, clip.w, clip.h);
    ctx.clip();

    // Projected 3D ray trajectory line across the active 2D plane
    if (Math.hypot(proj.dirX, proj.dirY) > 1e-4) {
      ctx.save();
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.72)';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(sx, sy);
      ctx.lineTo(ex, ey);
      ctx.stroke();
      ctx.restore();
    }

    // Dashed projected impact-parameter ring passing through the projected closest-approach reticle
    if (ringRadius > 4) {
      ctx.save();
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.55)';
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.arc(cx, cy, ringRadius, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    // Impact-parameter radial guide from halo center to projected closest-approach point
    if (ringRadius > 2) {
      ctx.save();
      ctx.setLineDash([3, 3]);
      ctx.strokeStyle = 'rgba(251, 191, 36, 0.72)';
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(rx, ry);
      ctx.stroke();
      ctx.restore();
    }

    // Halo center tiny cross
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.65)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(cx - 4, cy);
    ctx.lineTo(cx + 4, cy);
    ctx.moveTo(cx, cy - 4);
    ctx.lineTo(cx, cy + 4);
    ctx.stroke();

    // High-contrast sightline crosshair reticle (only when piercing point is within map bounds)
    if (inBounds) {
      ctx.strokeStyle = 'rgba(6, 9, 17, 0.85)';
      ctx.lineWidth = 3.2;
      ctx.beginPath();
      ctx.arc(rx, ry, 6.5, 0, Math.PI * 2);
      ctx.stroke();

      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(rx, ry, 6.5, 0, Math.PI * 2);
      ctx.moveTo(rx - 11, ry);
      ctx.lineTo(rx - 3.5, ry);
      ctx.moveTo(rx + 3.5, ry);
      ctx.lineTo(rx + 11, ry);
      ctx.moveTo(rx, ry - 11);
      ctx.lineTo(rx, ry - 3.5);
      ctx.moveTo(rx, ry + 3.5);
      ctx.lineTo(rx, ry + 11);
      ctx.stroke();
    }

    // Compact physical impact-parameter tag (show projected b when foreshortened on this plane)
    const foreshortened = proj.bNorm > 1e-4 && Math.abs(proj.bProjNorm - proj.bNorm) > 0.02;
    const tagName = rayLabels(store.get().activeObject.scale).mapTag;
    ctx.font = '600 10.5px ui-monospace, SFMono-Regular, Menlo, monospace';
    const reticleVisible =
      inBounds &&
      rx >= clip.x &&
      rx <= clip.x + clip.w &&
      ry >= clip.y &&
      ry <= clip.y + clip.h;
    const layout = layoutSightlineTag({
      tagName,
      bText,
      bProjText,
      foreshortened,
      inBounds: reticleVisible,
      rx,
      ry,
      mapRect: clip,
      measureWidth: (text) => measureMathText(ctx, text).width,
    });
    const { lines, tx, ty, boxW, boxH, padX, lineH } = layout;

    const isLight = st.theme === 'light';
    ctx.fillStyle = isLight ? 'rgba(255, 255, 255, 0.92)' : 'rgba(23, 23, 23, 0.88)';
    ctx.strokeStyle = isLight ? 'rgba(3, 105, 161, 0.72)' : 'rgba(56, 189, 248, 0.65)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(tx, ty, boxW, boxH, 4);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = isLight ? '#171717' : '#ececec';
    ctx.textAlign = 'left';
    if (lines.length === 1) {
      drawMathText(ctx, lines[0], tx + padX, ty + boxH * 0.5, { align: 'left', baseline: 'middle' });
    } else {
      for (let i = 0; i < lines.length; i++) {
        drawMathText(ctx, lines[i], tx + padX, ty + 3 + lineH * (i + 0.5), {
          align: 'left',
          baseline: 'middle',
        });
      }
    }
    ctx.restore();
  }

  private formatScaleInputVal(v: number): string {
    if (!Number.isFinite(v)) return '0';
    if (v === 0) return '0';
    const abs = Math.abs(v);
    if (abs >= 1e4 || abs < 1e-2) return v.toExponential(3);
    if (abs >= 100) return v.toFixed(1);
    return v.toFixed(3);
  }

  private resolveActiveColormap(desc: Map2DDescriptor | null): {
    name: string;
    inverted: boolean;
    displayName: string;
  } {
    const st = store.get();
    const base = this.customColormap
      ? this.customColormap
      : st.colorblindSafe
        ? 'cividis'
        : desc?.diverging
          ? 'coolwarm'
          : st.transfer.colormap || 'inferno';
    return {
      name: base,
      inverted: this.cmapInverted,
      displayName: this.cmapInverted ? `${base}_r` : base,
    };
  }

  /** Programmatic API: set active 2D colormap (zero network round-trip). */
  setColormap2D(id: Colormap2DId, inverted?: boolean): void {
    if (!isColormap2DId(id)) return;
    this.customColormap = id;
    if (typeof inverted === 'boolean') this.cmapInverted = inverted;
    this.syncColorbarStudioUi();
    this.redrawCanvas();
  }

  /** Programmatic API: toggle or set colormap inversion (`_r`) (zero network round-trip). */
  setColormapInverted(inverted: boolean): void {
    this.cmapInverted = Boolean(inverted);
    this.syncColorbarStudioUi();
    this.redrawCanvas();
  }

  /** Programmatic API: read active 2D colormap state. */
  getColormap2D(): { name: string; inverted: boolean; displayName: string } {
    return this.resolveActiveColormap(this.getDisplayMap());
  }

  /** Programmatic API: set explicit `[vmin, vmax]` bounds (zero network round-trip). */
  setVminVmax(vmin: number, vmax: number): void {
    const desc = this.getDisplayMap();
    const raw = desc ? computeDataRange(desc.values) : { min: 0, max: 1, finiteCount: 0 };
    const clamped = clampVminVmax(vmin, vmax, raw.min, raw.max);
    this.customLimits = clamped;
    this.manualLimits.set(this.limitKey(), clamped);
    this.syncColorbarStudioUi();
    this.redrawCanvas();
  }

  /** Programmatic API: read currently active `[vmin, vmax]` limits. */
  getVminVmax(): [number, number] | null {
    if (this.customLimits) return [this.customLimits[0], this.customLimits[1]];
    if (this.rasterCache && Number.isFinite(this.rasterCache.stretchLo) && Number.isFinite(this.rasterCache.stretchHi)) {
      return [this.rasterCache.stretchLo, this.rasterCache.stretchHi];
    }
    const desc = this.getDisplayMap();
    if (!desc) return null;
    const sctx = this.buildStretchContext(desc, null);
    return [sctx.lo, sctx.hi];
  }

  /** Programmatic API: 1-click quick-scale presets (100% client-side, zero fetch). */
  applyQuickScale(preset: 'auto_1_99' | 'minmax' | 'sym_max' | 'reset'): void {
    const desc = this.getDisplayMap();
    this.manualLimits.delete(this.limitKey());
    if (preset === 'reset') {
      this.customLimits = null;
      this.customColormap = null;
      this.cmapInverted = false;
      this.inspector.resetStretchControls('zscale', true);
      this.syncColorbarStudioUi();
      this.redrawCanvas();
      return;
    }
    if (!desc) return;
    if (preset === 'auto_1_99') {
      this.applyAutoRange('p1_99');
      return;
    } else if (preset === 'minmax') {
      this.applyAutoRange('minmax');
      return;
    } else if (preset === 'sym_max') {
      this.customLimits = computeSymmetricMaxRange(desc.values);
    }
    this.syncColorbarStudioUi();
    this.redrawCanvas();
  }

  private commitPrefs(patch: Partial<Maps2DPrefs>, refetch: boolean): void {
    this.prefs = { ...this.prefs, ...patch };
    saveMaps2DPrefs(this.prefs);
    if (refetch) this.scheduleEstimate();
    this.syncSettingsColumn();
    if (refetch && !this.loadedFits && this.syncCtrl.isLiveSynced()) this.refreshFromActiveObject();
    else if (this.active) this.redrawCanvas();
    if (!refetch && ('showVectors' in patch)) void this.ensureVectors();
  }

  /** Size, memory and time of the map the settings would ask for; the server answers when it can. */
  private scheduleEstimate(): void {
    if (this.destroyed) return;
    if (this.estimateTimer !== null) clearTimeout(this.estimateTimer);
    this.estimateTimer = setTimeout(() => {
      if (this.destroyed) return;
      void this.refreshEstimate();
    }, 150);
  }

  private async refreshEstimate(): Promise<void> {
    this.estimateTimer = null;
    if (this.destroyed) return;
    this.estimateAbort?.abort();
    const ac = new AbortController();
    this.estimateAbort = ac;
    const body = this.previewBody();
    const [w, h] = requestedPixels(body);
    const sky = h === null;
    const hh = h ?? (this.prefs.projection === 'azimuthal' ? w : Math.round(w / 2));
    this.estimateError = '';
    if (!hasCap(this.limits, 'size_estimate')) {
      this.estimate = localEstimate(w, hh, this.limits);
      this.syncSettingsColumn();
      return;
    }
    if (this.hostedCellsOn()) {
      // /api/maps/estimate knows only the snapshot cap (2048) and would call a real-cell map at 4096 too large; the hosted route has its own cap and its own errors.
      this.estimate = { ...localEstimate(w, hh, this.limits), timeBasis: 'Size only' };
      this.syncSettingsColumn();
      return;
    }
    try {
      const res = await fetch(`${API_BASE}/api/maps/estimate?n_pix_x=${w}&n_pix_y=${hh}&method=${encodeURIComponent(body.method)}`, { signal: ac.signal });
      let json: unknown = null;
      try {
        json = await res.json();
      } catch {
        /* no JSON body */
      }
      if (ac !== this.estimateAbort || ac.signal.aborted || this.destroyed) return;
      if (res.ok) {
        const e = parseEstimate(json);
        this.estimate = e ?? localEstimate(w, hh, this.limits);
      } else {
        this.estimate = null;
        this.estimateError = describeMapHttpError(res.status, json);
      }
    } catch {
      if (ac !== this.estimateAbort || ac.signal.aborted || this.destroyed) return;
      this.estimate = localEstimate(w, hh, this.limits);
    }
    if (sky && this.estimate) this.estimate = { ...this.estimate, timeBasis: `${this.estimate.timeBasis} Sky map height is the projection's own` };
    this.syncSettingsColumn();
  }

  /** Why velocity arrows cannot be drawn now, or null when they can. */
  private vectorWhy(): string | null {
    const p = this.prefs;
    if (this.loadedFits) return 'A local FITS file has no velocity data';
    if (this.activeParticle() === 'star') return 'Arrows show gas velocities, not stars';
    if (this.activeVolumeCube !== null) return 'Hosted object, fixed cube. Use Server demo halo for arrows';
    if (this.lastRenderBody === null) return 'No server map to draw arrows on';
    if (this.shownProjection !== 'ortho') return 'Arrows need a flat view, not a sky map';
    if (p.inclinationDeg !== 0 || p.azimuthDeg !== 0) return 'Arrows follow the base view, set tilt and turn to 0';
    if (!VIEW_PLANE_FIELDS[this.lastRenderBody.view]) return 'This view has no fixed picture plane';
    return null;
  }

  /** Mass-weighted in-plane velocity on a coarse grid from two small server maps; drawn as arrows. */
  private async ensureVectors(): Promise<void> {
    if (this.destroyed) return;
    this.vectorAbort?.abort();
    const body = this.lastRenderBody;
    if (!this.prefs.showVectors || !body || this.vectorWhy() !== null) {
      this.vectorNote = '';
      this.syncSettingsColumn();
      return;
    }
    const comps = VIEW_PLANE_FIELDS[body.view];
    const nx = body.n_pix_x ?? body.n_pix;
    const ny = body.n_pix_y ?? body.n_pix;
    const k = Math.max(1, Math.min(Math.ceil(Math.max(nx, ny) / 32), Math.floor(Math.min(nx, ny) / 16)));
    const gx = Math.max(this.limits.minPix, Math.round(nx / k));
    const gy = Math.max(this.limits.minPix, Math.round(ny / k));
    const mk = (field: string): MapRenderBody => ({
      ...body,
      field,
      method: 'weighted',
      weight: 'mass',
      n_pix: gx,
      ...(body.n_pix_x && body.n_pix_y ? { n_pix_x: gx, n_pix_y: gy } : {}),
    });
    const { field: _f, method: _m, weight: _w, n_pix: _n, n_pix_x: _x, n_pix_y: _y, ...shared } = body;
    const key = JSON.stringify([shared, gx, gy, comps]);
    if (this.vectorData?.key === key) {
      this.vectorNote = '';
      this.syncSettingsColumn();
      if (this.active) this.redrawCanvas();
      return;
    }
    const ac = new AbortController();
    this.vectorAbort = ac;
    this.vectorNote = 'Computing arrows';
    this.syncSettingsColumn();
    try {
      const get = async (field: string): Promise<BackendFieldMapResponse> => {
        const res = await fetch(`${API_BASE}/api/maps/render`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: BINARY_ACCEPT },
          body: JSON.stringify(mk(field)),
          signal: ac.signal,
        });
        if (!res.ok) {
          let b: unknown = null;
          try {
            b = await res.json();
          } catch {
            /* no JSON body */
          }
          throw new MapHttpError(describeMapHttpError(res.status, b, res.headers.get('Retry-After')));
        }
        return readPayload<BackendFieldMapResponse>(res);
      };
      const [a, b] = await Promise.all([get(comps[0]), get(comps[1])]);
      if (ac !== this.vectorAbort || ac.signal.aborted || this.destroyed || this.lastRenderBody !== body) return;
      const w = Number(a.width);
      const h = Number(a.height);
      if (!(w > 0 && h > 0) || Number(b.width) !== w || Number(b.height) !== h || !isNumericArray(a.values) || !isNumericArray(b.values)) {
        throw new Error('The velocity maps did not match');
      }
      const { arrows, maxMag } = arrowField(a.values, b.values, w, h);
      this.vectorData = { key, arrows, maxMag, w, h, unit: formatMapUnitUnicode(a.unit || 'km/s') };
      this.vectorNote = arrows.length === 0 ? 'No velocity in this field of view' : '';
    } catch (err) {
      if (ac !== this.vectorAbort || ac.signal.aborted || this.destroyed) return;
      this.vectorData = null;
      this.vectorNote = err instanceof MapHttpError ? err.message : 'Velocity maps are not available here';
    }
    this.syncSettingsColumn();
    if (this.active) this.redrawCanvas();
  }

  /** Iso-lines and velocity arrows over the map; `rect` is where the map sits, `clip` where it may draw. */
  private drawMapExtras(
    ctx: CanvasRenderingContext2D,
    rect: { x: number; y: number; w: number; h: number },
    desc: Map2DDescriptor,
    clip: { x: number; y: number; w: number; h: number } = rect,
  ): void {
    const p = this.prefs;
    if (!p.showContours && !p.showVectors) return;
    ctx.save();
    ctx.beginPath();
    ctx.rect(clip.x, clip.y, clip.w, clip.h);
    ctx.clip();
    // Pixel (i, j) of a yUp map sits at its own height from the bottom edge.
    const px = (i: number, w: number): number => rect.x + (i / w) * rect.w;
    const py = (j: number, h: number): number => rect.y + rect.h - (j / h) * rect.h;
    if (p.showContours) {
      const lines = this.contourLines(desc);
      const trace = (): void => {
        ctx.beginPath();
        for (const segs of lines) {
          for (let k = 0; k < segs.length; k += 4) {
            ctx.moveTo(px(segs[k], desc.width), py(segs[k + 1], desc.height));
            ctx.lineTo(px(segs[k + 2], desc.width), py(segs[k + 3], desc.height));
          }
        }
      };
      ctx.lineJoin = 'round';
      trace();
      ctx.strokeStyle = 'rgba(0,0,0,0.45)';
      ctx.lineWidth = 2.6;
      ctx.stroke();
      trace();
      ctx.strokeStyle = 'rgba(255,255,255,0.92)';
      ctx.lineWidth = 1;
      ctx.stroke();
    }
    const vd = p.showVectors && this.vectorWhy() === null ? this.vectorData : null;
    if (vd && vd.arrows.length > 0) {
      const stepX = rect.w / vd.w;
      const stepY = rect.h / vd.h;
      const arrowPath = (): void => {
        ctx.beginPath();
        for (const a of vd.arrows) {
          const x0 = px(a.x, vd.w);
          const y0 = py(a.y, vd.h);
          const x1 = x0 + a.dx * stepX;
          const y1 = y0 - a.dy * stepY;
          ctx.moveTo(x0, y0);
          ctx.lineTo(x1, y1);
          const ang = Math.atan2(y1 - y0, x1 - x0);
          const head = Math.min(5, Math.hypot(x1 - x0, y1 - y0) * 0.4);
          ctx.moveTo(x1, y1);
          ctx.lineTo(x1 - head * Math.cos(ang - 0.45), y1 - head * Math.sin(ang - 0.45));
          ctx.moveTo(x1, y1);
          ctx.lineTo(x1 - head * Math.cos(ang + 0.45), y1 - head * Math.sin(ang + 0.45));
        }
      };
      arrowPath();
      ctx.strokeStyle = 'rgba(0,0,0,0.5)';
      ctx.lineWidth = 2.4;
      ctx.stroke();
      arrowPath();
      ctx.strokeStyle = 'rgba(125,211,252,0.95)';
      ctx.lineWidth = 1;
      ctx.stroke();
      if (typeof ctx.fillText === 'function') {
        ctx.font = '600 10px ui-monospace, SFMono-Regular, Menlo, monospace';
        ctx.fillStyle = 'rgba(255,255,255,0.95)';
        ctx.shadowColor = 'rgba(0,0,0,0.8)';
        ctx.shadowBlur = 3;
        ctx.textAlign = 'right';
        ctx.fillText(`longest arrow ${vd.maxMag.toPrecision(3)} ${vd.unit}`, rect.x + rect.w - 6, rect.y + rect.h - 6);
      }
    }
    ctx.restore();
  }

  /** The iso-lines of the shown map at the chosen levels, kept until the map, range or levels change. */
  private contourLines(desc: Map2DDescriptor): number[][] {
    const range = this.getVminVmax();
    if (!range) return [];
    const levels = contourLevels(this.prefs.contourCount, this.prefs.contourLevels, range[0], range[1]);
    const key = levels.join(',');
    if (this.contourCache && this.contourCache.map === desc && this.contourCache.key === key) return this.contourCache.lines;
    const lines = levels.map((lv) => contourSegments(desc.values, desc.width, desc.height, lv));
    this.contourCache = { map: desc, key, lines };
    return lines;
  }

  /** vmin and vmax from an auto mode; remembered as the one Last auto returns to. */
  private applyAutoRange(mode: AutoRangeMode): void {
    const desc = this.getDisplayMap();
    this.prefs = { ...this.prefs, autoRange: mode };
    saveMaps2DPrefs(this.prefs);
    this.settingsEl.querySelector('[data-slot="range-note"]')!.textContent = '';
    if (desc) {
      this.manualLimits.delete(this.limitKey());
      const [lo, hi] = autoRangeBounds(desc.values, mode, Boolean(desc.diverging));
      this.customLimits = clampVminVmax(lo, hi, 0, 1);
    }
    this.syncColorbarStudioUi();
    this.redrawCanvas();
  }

  /** The request the current settings would send, used to tell which controls have an effect. */
  private previewBody(): MapRenderBody {
    const snap = this.syncCtrl.getSnapshot();
    const obj = store.get().activeObject;
    return applyMapOptions(
      buildLive2DMapRequest(
        snap.field,
        snap.axis,
        obj.scale,
        this.prefs.nPix,
        this.prefs.fovUnit === 'rvir' ? this.prefs.fovWidth : 2,
        Boolean(obj.hdf5Path) || obj.id.startsWith('native-'),
        this.ytMode,
        store.get().cloudyModel,
        this.prefs.deposition,
        this.effLimits().maxPix,
      ),
      this.prefs,
      this.effLimits(),
      this.ytMode,
    );
  }

  private wireSettingsColumn(): void {
    const sig = this.listenerAc.signal;
    const q = <T extends HTMLElement>(slot: string): T => this.settingsEl.querySelector<T>(`[data-slot="${slot}"]`)!;
    this.settingsEl.querySelectorAll<HTMLButtonElement>('[data-pix]').forEach((b) =>
      b.addEventListener('click', () => {
        uisfx.play('select');
        this.commitPrefs({ nPix: Number(b.dataset.pix), ...(this.prefs.rect ? { nPixX: Number(b.dataset.pix), nPixY: Math.max(this.limits.minPix, Math.round(Number(b.dataset.pix) / 2)) } : {}) }, true);
      }, { signal: sig }),
    );
    /** Number box that commits on change; text that does not parse puts the old value back. */
    const numberInput = (
      slot: string,
      parse: (text: string) => number | null,
      key: keyof Maps2DPrefs,
      emptyAs?: number,
    ): void => {
      const el = q<HTMLInputElement>(slot);
      el.addEventListener('change', () => {
        const v = emptyAs !== undefined && el.value.trim() === '' ? emptyAs : parse(el.value);
        if (v === null) {
          el.value = String(this.prefs[key]);
          el.removeAttribute('aria-invalid');
          return;
        }
        // An unchanged value is not a new request.
        if (v !== this.prefs[key]) this.commitPrefs({ [key]: v } as Partial<Maps2DPrefs>, true);
        el.value = emptyAs !== undefined && v === emptyAs ? '' : String(v);
      }, { signal: sig });
    };
    const pix = (t: string): number | null => parseNPix(t, this.effLimits().maxPix);
    q<HTMLInputElement>('pix-input').addEventListener('change', (e) => {
      const el = e.target as HTMLInputElement;
      const n = pix(el.value);
      if (n === null) {
        el.value = String(this.prefs.rect ? this.prefs.nPixX : this.prefs.nPix);
        return;
      }
      this.commitPrefs(this.prefs.rect ? { nPixX: n } : { nPix: n }, true);
      el.value = String(n);
    }, { signal: sig });
    numberInput('pix-y-input', pix, 'nPixY');
    q<HTMLInputElement>('rect-toggle').addEventListener('change', (e) => {
      this.commitPrefs({ rect: (e.target as HTMLInputElement).checked }, true);
    }, { signal: sig });
    q<HTMLSelectElement>('projection-select').addEventListener('change', (e) => {
      const v = (e.target as HTMLSelectElement).value as Maps2DPrefs['projection'];
      this.commitPrefs({ projection: v }, true);
    }, { signal: sig });
    q<HTMLSelectElement>('method-select').addEventListener('change', (e) => {
      this.commitPrefs({ method: (e.target as HTMLSelectElement).value as Maps2DPrefs['method'] }, true);
    }, { signal: sig });
    q<HTMLSelectElement>('weight-select').addEventListener('change', (e) => {
      this.commitPrefs({ weight: (e.target as HTMLSelectElement).value }, true);
    }, { signal: sig });
    numberInput('depth-input', parseDepthKpc, 'depthKpc', 0);
    q<HTMLSelectElement>('kernel-select').addEventListener('change', (e) => {
      const v = (e.target as HTMLSelectElement).value;
      if (v === 'fast' || v === 'exact_cubic' || v === 'exact_wendland') this.commitPrefs({ deposition: v }, true);
    }, { signal: sig });
    numberInput('hsml-input', parseHsmlFac, 'hsmlFac');
    q<HTMLSelectElement>('hsml-preset-select').addEventListener('change', (e) => {
      const fac = HSML_PRESETS.find((h) => h.id === (e.target as HTMLSelectElement).value)?.fac;
      if (fac !== undefined && fac !== this.prefs.hsmlFac) this.commitPrefs({ hsmlFac: fac }, true);
    }, { signal: sig });
    q<HTMLSelectElement>('cell-set-select').addEventListener('change', (e) => {
      const v = (e.target as HTMLSelectElement).value;
      if (v === 'all' || v === 'fof' || v === 'subhalo') this.commitPrefs({ cellSet: v }, true);
    }, { signal: sig });
    numberInput('smooth-input', parseSmoothFwhm, 'smoothFwhmKpc');
    q<HTMLInputElement>('width-input').addEventListener('change', (e) => {
      const el = e.target as HTMLInputElement;
      const w = parseFovWidth(el.value, this.prefs.fovUnit);
      q('width-note').textContent = w === null ? 'Width must be above 0' : '';
      if (w === null) {
        el.value = String(this.prefs.fovWidth);
        return;
      }
      this.commitPrefs({ fovWidth: w }, true);
      el.value = String(w);
    }, { signal: sig });
    q<HTMLSelectElement>('unit-select').addEventListener('change', (e) => {
      const unit = (e.target as HTMLSelectElement).value as MapFovUnit;
      const from = this.kpcPer(this.prefs.fovUnit);
      const to = this.kpcPer(unit);
      const width = from && to ? parseFovWidth(((this.prefs.fovWidth * from) / to).toPrecision(6), unit) : null;
      if (width === null) {
        this.syncSettingsColumn();
        return;
      }
      q('width-note').textContent = '';
      this.commitPrefs({ fovUnit: unit, fovWidth: width }, true);
      q<HTMLInputElement>('width-input').value = String(width);
    }, { signal: sig });
    numberInput('shift-x-input', parseShift, 'shiftX', 0);
    numberInput('shift-y-input', parseShift, 'shiftY', 0);
    numberInput('shift-z-input', parseShift, 'shiftZ', 0);
    const ang = (t: string): number | null => parseAngle(t, this.limits.angleRange);
    numberInput('incl-input', ang, 'inclinationDeg', 0);
    numberInput('azim-input', ang, 'azimuthDeg', 0);
    q<HTMLInputElement>('demo-toggle').addEventListener('change', (e) => {
      this.commitPrefs({ serverDemo: (e.target as HTMLInputElement).checked }, true);
    }, { signal: sig });
    q<HTMLInputElement>('sightline-toggle').addEventListener('change', (e) => {
      this.commitPrefs({ showSightline: (e.target as HTMLInputElement).checked }, false);
    }, { signal: sig });
    q<HTMLSelectElement>('export-format').addEventListener('change', (e) => {
      this.commitPrefs({ exportFormat: (e.target as HTMLSelectElement).value as Maps2DPrefs['exportFormat'] }, false);
    }, { signal: sig });
    q<HTMLSelectElement>('export-resample').addEventListener('change', (e) => {
      this.commitPrefs({ resample: (e.target as HTMLSelectElement).value === 'bilinear' ? 'bilinear' : 'nearest' }, false);
    }, { signal: sig });
    const raster = (t: string): number | null => parseNPix(t, this.effLimits().maxPix);
    const rasterInput = (slot: string, key: 'rasterW' | 'rasterH'): void => {
      const el = q<HTMLInputElement>(slot);
      el.addEventListener('change', () => {
        const v = el.value.trim() === '' ? 0 : raster(el.value);
        if (v === null) {
          el.value = this.prefs[key] > 0 ? String(this.prefs[key]) : '';
          return;
        }
        this.commitPrefs({ [key]: v } as Partial<Maps2DPrefs>, false);
        el.value = v > 0 ? String(v) : '';
      }, { signal: sig });
    };
    rasterInput('raster-w-input', 'rasterW');
    rasterInput('raster-h-input', 'rasterH');
    q<HTMLButtonElement>('match-canvas').addEventListener('click', () => {
      const r = this.canvasEl.getBoundingClientRect();
      const m = computeFitsCanvasHudLayout(r.width, r.height, r.width / Math.max(1, r.height)).mapRect;
      this.commitPrefs(matchCanvasPixels(m.w, m.h, getCappedDpr(), this.effLimits()), true);
    }, { signal: sig });
    this.settingsEl.querySelectorAll<HTMLButtonElement>('[data-view-preset]').forEach((b) =>
      b.addEventListener('click', () => {
        uisfx.play('select');
        const v = VIEW_PRESETS[b.dataset.viewPreset as keyof typeof VIEW_PRESETS];
        if (v) this.commitPrefs(v, true);
      }, { signal: sig }),
    );
    // Color scale: typed bounds recolor from the cached map, no request.
    const lo = q<HTMLInputElement>('set-vmin');
    const hi = q<HTMLInputElement>('set-vmax');
    const commitRange = (): void => {
      const r = parseRange(lo.value, hi.value);
      for (const el of [lo, hi]) {
        if (r) el.removeAttribute('aria-invalid');
        else el.setAttribute('aria-invalid', 'true');
      }
      q('range-note').textContent = r ? '' : 'vmin must be below vmax';
      if (r) this.setVminVmax(r[0], r[1]);
    };
    for (const el of [lo, hi]) {
      el.addEventListener('change', commitRange, { signal: sig });
      // A refused entry stays while the other box is filled in; leaving both brings the active range back.
      el.addEventListener('blur', (ev) => {
        if (ev.relatedTarget === lo || ev.relatedTarget === hi) return;
        lo.removeAttribute('aria-invalid');
        hi.removeAttribute('aria-invalid');
        this.syncColorbarStudioUi();
      }, { signal: sig });
    }
    q<HTMLSelectElement>('auto-select').addEventListener('change', (e) => {
      this.applyAutoRange((e.target as HTMLSelectElement).value as AutoRangeMode);
    }, { signal: sig });
    q<HTMLButtonElement>('auto-reset').addEventListener('click', () => {
      uisfx.play('select');
      this.applyAutoRange(this.prefs.autoRange);
    }, { signal: sig });
    q<HTMLInputElement>('contour-toggle').addEventListener('change', (e) => {
      this.commitPrefs({ showContours: (e.target as HTMLInputElement).checked }, false);
    }, { signal: sig });
    numberInput('contour-count', (t) => (t.trim() === '' || !Number.isFinite(Number(t)) ? null : Math.min(12, Math.max(1, Math.round(Number(t))))), 'contourCount');
    q<HTMLInputElement>('contour-count').addEventListener('change', () => {
      this.contourCache = null;
      if (this.active) this.redrawCanvas();
    }, { signal: sig });
    q<HTMLInputElement>('contour-levels').addEventListener('change', (e) => {
      this.commitPrefs({ contourLevels: (e.target as HTMLInputElement).value.slice(0, 200) }, false);
    }, { signal: sig });
    q<HTMLInputElement>('vector-toggle').addEventListener('change', (e) => {
      this.commitPrefs({ showVectors: (e.target as HTMLInputElement).checked }, false);
    }, { signal: sig });
    q<HTMLSelectElement>('particle-select').addEventListener('change', (e) => {
      const v = (e.target as HTMLSelectElement).value;
      if (v === 'gas' || v === 'star' || v === 'dm') this.commitPrefs({ particle: v }, true);
    }, { signal: sig });
    q<HTMLSelectElement>('particle-field-select').addEventListener('change', (e) => {
      this.commitPrefs({ particleField: (e.target as HTMLSelectElement).value }, true);
    }, { signal: sig });
    q<HTMLButtonElement>('export-save').addEventListener('click', () => void this.exportServerMap(), { signal: sig });
    q<HTMLButtonElement>('cancel-btn').addEventListener('click', () => this.cancelRender(), { signal: sig });
    q<HTMLButtonElement>('hosted-act').addEventListener('click', () => this.hostedAct?.run(), { signal: sig });
  }

  /** One width unit in kpc for this object; null when it has none (no virial radius, no angle at redshift 0). */
  private kpcPer(unit: MapFovUnit): number | null {
    const obj = store.get().activeObject;
    if (unit === 'kpc') return 1;
    if (unit === 'pc') return 1e-3;
    if (unit === 'rvir') {
      const r = this.rvirKpc?.objId === obj.id ? this.rvirKpc.kpc : obj.r200c;
      return r && r > 0 ? r : null;
    }
    return obj.redshift > 1e-4 ? planck18KpcPerArcsec(obj.redshift, 0) * (unit === 'arcmin' ? 60 : 1) : null;
  }

  private particleObjId = '';
  /** A file opened again with another crop keeps its id, not its cell count. */
  private dataKey(obj: CosmicObject): string {
    return `${obj.id} ${obj.cells}`;
  }
  /** What the server's snapshot holds depends on the object, so ask again when the object changes. */
  private refreshParticleTypes(objId: string): void {
    if (objId === this.particleObjId || !this.limitsLoaded || this.limits.legacy) return;
    this.particleObjId = objId;
    const gen = ++this.particleLimitsGen;
    void fetchMapsLimits(API_BASE).then((lim) => {
      if (this.destroyed || gen !== this.particleLimitsGen || this.particleObjId !== objId) return;
      const before = JSON.stringify([this.limits.particleTypes, this.limits.cellSets]);
      this.limits = { ...this.limits, particleTypes: lim.particleTypes, cellSets: lim.cellSets };
      if (JSON.stringify([lim.particleTypes, lim.cellSets]) !== before) {
        this.syncSettingsColumn();
        if ((this.prefs.particle !== 'gas' || this.prefs.cellSet !== 'all') && !this.loadedFits && this.syncCtrl.isLiveSynced()) this.refreshFromActiveObject();
      }
    });
  }

  /** Real cells are on offer: a hosted object, a server that says so, gas, and not the demo halo. */
  private hostedCellsOn(): boolean {
    return (
      !this.loadedFits &&
      this.limits.hostedCells !== null &&
      hasCap(this.limits, 'hosted_cells') &&
      hasHostedVizPack(store.get().activeObject) &&
      !this.prefs.serverDemo &&
      this.activeParticle() === 'gas'
    );
  }

  /** Limits that apply to what is on offer now: real cells allow the hosted pixel cap. */
  private effLimits(): MapsLimits {
    return this.hostedCellsOn() ? hostedMapLimits(this.limits) : this.limits;
  }

  private limitsRequested: Promise<void> | null = null;
  private limitsLoaded = false;
  /** Asked once, when the tab first opens, so a closed tab costs no request. */
  private requestMapLimits(): Promise<void> {
    if (this.limitsRequested) return this.limitsRequested;
    this.limitsRequested = fetchMapsLimits(API_BASE).then((lim) => {
      this.limitsLoaded = true;
      if (this.destroyed) return;
      this.limits = lim;
      this.particleObjId = this.dataKey(store.get().activeObject);
      const cap = Math.max(lim.maxPix, lim.hostedCells?.maxPix ?? 0);
      const clamp = (n: number): number => Math.min(cap, Math.max(lim.minPix, n));
      this.prefs = {
        ...this.prefs,
        nPix: clamp(this.prefs.nPix),
        nPixX: clamp(this.prefs.nPixX),
        nPixY: clamp(this.prefs.nPixY),
        rasterW: this.prefs.rasterW > 0 ? clamp(this.prefs.rasterW) : 0,
        rasterH: this.prefs.rasterH > 0 ? clamp(this.prefs.rasterH) : 0,
      };
      this.scheduleEstimate();
      this.syncSettingsColumn();
    });
    return this.limitsRequested;
  }

  /** Last render the server answered for the shown map; null when the shown map came from elsewhere. */
  private lastRenderBody: MapRenderBody | null = null;
  /** The job that made a map, by its render body: the server still has the last one and saves it as it is. */
  private readonly mapJobs = new WeakMap<MapRenderBody, string>();
  private exporting = false;

  private async exportServerMap(): Promise<void> {
    const body = this.lastRenderBody;
    const note = this.settingsEl.querySelector<HTMLElement>('[data-slot="export-note"]');
    if (this.destroyed || !body || this.exporting) return;
    this.exportAbort?.abort();
    const ac = new AbortController();
    this.exportAbort = ac;
    this.exporting = true;
    this.syncSettingsColumn();
    const say = (t: string): void => {
      if (note && !this.destroyed) note.textContent = t;
    };
    say('Saving');
    try {
      const range = this.getVminVmax();
      const cmap = this.getColormap2D().name;
      const payload = buildExportBody(body, this.prefs, body.source === 'hosted_cells' ? hostedMapLimits(this.limits) : this.limits, range?.[0] ?? null, range?.[1] ?? null, cmap);
      const res = await fetch(`${API_BASE}/api/maps/export`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...payload, job: this.mapJobs.get(body) }),
        signal: ac.signal,
      });
      if (this.destroyed || ac.signal.aborted) return;
      if (!res.ok) {
        let err: unknown = null;
        try {
          err = await res.json();
        } catch {
          /* no JSON body */
        }
        if (this.destroyed || ac.signal.aborted) return;
        say(describeMapHttpError(res.status, err, res.headers.get('Retry-After')));
        return;
      }
      const blob = await res.blob();
      if (this.destroyed || ac.signal.aborted) return;
      const name = /filename="?([^";]+)"?/.exec(res.headers.get('Content-Disposition') ?? '')?.[1] ?? `map.${this.prefs.exportFormat}`;
      if (typeof URL.createObjectURL === 'function') {
        const url = URL.createObjectURL(blob);
        this.pendingExportUrls.add(url);
        const a = document.createElement('a');
        a.href = url;
        a.download = name;
        a.click();
        const timer = setTimeout(() => {
          this.exportRevokeTimers.delete(timer);
          this.pendingExportUrls.delete(url);
          if (typeof URL.revokeObjectURL === 'function') URL.revokeObjectURL(url);
        }, 2000);
        this.exportRevokeTimers.add(timer);
      }
      say(`Saved ${name}`);
    } catch (err) {
      if (this.destroyed || ac.signal.aborted) return;
      say(err instanceof TypeError ? 'Maps need the local server' : err instanceof Error ? err.message : String(err));
    } finally {
      if (this.exportAbort === ac) this.exportAbort = null;
      this.exporting = false;
      if (!this.destroyed) this.syncSettingsColumn();
    }
  }

  private syncSettingsColumn(): void {
    if (!this.settingsEl) return;
    const hostedOn = this.hostedCellsOn();
    const lim = hostedOn ? hostedMapLimits(this.limits) : this.limits;
    const p = this.prefs;
    const fits = Boolean(this.loadedFits);
    const hosted = !fits && this.activeVolumeCube !== null;
    const locked = fits || (hosted && !hostedOn);
    const body = this.previewBody();
    const ap = optionApplicability(body.method, p.projection);
    const sky = p.projection !== 'ortho';
    const q = <T extends HTMLElement>(slot: string): T | null => this.settingsEl.querySelector<T>(`[data-slot="${slot}"]`);
    const lockWhy = fits ? 'Local file, fixed grid' : 'Hosted object, fixed 256 cube. The server has no snapshot of it, so use Server demo halo for every option';
    /** Disables a control and says why in its tooltip; `why` null leaves it enabled. */
    const gate = (slot: string, why: string | null, enabledTip: string): void => {
      const el = q<HTMLInputElement | HTMLSelectElement | HTMLButtonElement>(slot);
      if (!el) return;
      const reason = locked ? lockWhy : why;
      el.disabled = reason !== null;
      el.setAttribute('data-tooltip', reason ?? enabledTip);
    };
    const legacyWhy = (cap: string): string | null => (hasCap(lim, cap) ? null : 'This server is older and lacks this option');
    const val = (slot: string, v: string): void => {
      const el = q<HTMLInputElement | HTMLSelectElement>(slot);
      if (el && document.activeElement !== el) el.value = v;
    };

    this.settingsEl.querySelectorAll<HTMLButtonElement>('[data-pix]').forEach((b) => {
      const n = Number(b.dataset.pix);
      b.setAttribute('aria-pressed', String(n === (p.rect ? p.nPixX : p.nPix)));
      b.disabled = locked || n > lim.maxPix;
    });
    const rect = q<HTMLInputElement>('rect-toggle');
    if (rect) {
      rect.checked = p.rect && hasCap(lim, 'rectangular_pixels');
      const why = locked ? lockWhy : legacyWhy('rectangular_pixels');
      rect.disabled = why !== null;
      rect.parentElement?.setAttribute('data-tooltip', why ?? 'Different width and height, pixels stay square');
    }
    const rectOn = p.rect && hasCap(lim, 'rectangular_pixels');
    const py = q<HTMLInputElement>('pix-y-input');
    const pyf = q<HTMLElement>('pix-y-field');
    if (pyf) pyf.hidden = !rectOn;
    const pcap = q<HTMLElement>('pix-cap');
    if (pcap) pcap.textContent = rectOn ? 'Width' : 'Side';
    gate('pix-input', null, rectOn ? 'Pixels in width' : 'Pixels per side of the server map');
    gate('pix-y-input', null, 'Pixels in height');
    const pi = q<HTMLInputElement>('pix-input');
    if (pi) pi.max = String(lim.maxPix);
    if (py) py.max = String(lim.maxPix);
    val('pix-input', String(rectOn ? p.nPixX : p.nPix));
    val('pix-y-input', String(p.nPixY));

    // Projection and method
    gate('projection-select', legacyWhy('sky_projections'), 'Flat view, or the whole sky seen from the centre');
    q<HTMLSelectElement>('projection-select')?.querySelectorAll('option').forEach((o) => {
      o.disabled = !lim.projections.includes(o.value);
    });
    val('projection-select', p.projection);
    gate(
      'method-select',
      lim.legacy ? 'This server is older and lacks this option' : null,
      p.method.startsWith('histo')
        ? 'Cells binned by centre with no smoothing, pixels finer than the cells stay empty'
        : p.method.endsWith('_temet')
          ? 'Value of the cell with the largest or smallest kernel times mass times value, as temet does'
          : 'How cells combine along the line of sight',
    );
    q<HTMLSelectElement>('method-select')?.querySelectorAll('option').forEach((o) => {
      const v = o.value;
      o.disabled = v !== 'auto' && (!lim.methods.includes(v) || (sky && v !== 'column' && v !== 'weighted'));
    });
    val('method-select', p.method);
    gate('weight-select', ap.weight ? null : 'Only weighted and slice maps use a weight', 'Weight of a weighted or slice map');
    val('weight-select', p.weight);
    const starNow = this.activeParticle() === 'star';
    q<HTMLSelectElement>('weight-select')?.querySelectorAll('option').forEach((o) => {
      o.disabled = starNow && !STAR_WEIGHTS.includes(o.value);
    });
    gate('depth-input', ap.depth ? legacyWhy('depth') : 'A Voronoi slice is one plane, it has no depth', 'Depth or slice thickness in kpc, 0 for the default');
    val('depth-input', p.depthKpc > 0 ? String(p.depthKpc) : '');

    // Kernel
    gate('kernel-select', ap.kernel ? null : 'This method has no kernel', 'Fast, or exact cubic or Wendland kernel integration');
    val('kernel-select', p.deposition);
    gate('hsml-input', ap.hsml ? legacyWhy('hsml_fac') : 'This method has no smoothing length', 'Smoothing length factor, 1 keeps the stored sizes');
    val('hsml-input', String(p.hsmlFac));
    gate('hsml-preset-select', ap.hsml ? legacyWhy('hsml_fac') : 'This method has no smoothing length', 'Smoothing size: HaloSight uses the simulation kernel where known, else 2 cell radii; temet 2.5 cell radii');
    val('hsml-preset-select', hsmlPresetOf(p.hsmlFac));
    gate('smooth-input', ap.smooth ? legacyWhy('smooth_fwhm') : 'Sky maps cannot be smoothed', 'Gaussian smoothing FWHM in kpc, 0 for none');
    val('smooth-input', String(p.smoothFwhmKpc));

    // Field of view
    const fovWhy = ap.fov ? null : 'Sky maps show the whole sky';
    gate('width-input', fovWhy, 'Width of the field of view');
    val('width-input', String(p.fovWidth));
    const rvir = this.kpcPer('rvir');
    gate('unit-select', fovWhy ?? legacyWhy('fov_units'), `Unit of the width.${rvir ? ` 1 Rvir is ${sig4(rvir)} kpc.` : ''} Angles need a redshift above 0`);
    q<HTMLSelectElement>('unit-select')?.querySelectorAll('option').forEach((o) => {
      o.disabled = !lim.fovUnits.includes(o.value) || (o.value !== p.fovUnit && this.kpcPer(o.value as MapFovUnit) === null);
    });
    val('unit-select', p.fovUnit);
    for (const [slot, key, tip] of [
      ['shift-x-input', 'shiftX', 'Move the centre right, kpc'],
      ['shift-y-input', 'shiftY', 'Move the centre up, kpc'],
      ['shift-z-input', 'shiftZ', sky ? 'Move the observer along the line of sight, kpc' : 'Move the slice plane or depth window along the line of sight, kpc'],
    ] as const) {
      gate(slot, legacyWhy('center_shift'), tip);
      val(slot, p[key] !== 0 ? String(p[key]) : '');
    }
    gate('incl-input', legacyWhy('inclination_azimuth'), 'Tilt from the base view in degrees, face plus 90 is edge-on');
    val('incl-input', p.inclinationDeg !== 0 ? String(p.inclinationDeg) : '');
    gate('azim-input', legacyWhy('inclination_azimuth'), 'Turn about the base line of sight in degrees');
    val('azim-input', p.azimuthDeg !== 0 ? String(p.azimuthDeg) : '');

    const dt = q<HTMLInputElement>('demo-toggle');
    if (dt) {
      const obj = store.get().activeObject;
      const own = Boolean(obj.hdf5Path) || obj.id.startsWith('native-');
      dt.checked = p.serverDemo;
      dt.disabled = fits || own;
      dt.parentElement?.setAttribute(
        'data-tooltip',
        fits ? 'A local FITS file is shown' : own ? 'This object is already a local snapshot' : 'Draw the server demo halo with every option, instead of this object',
      );
    }
    // Overlays
    const sl = q<HTMLInputElement>('sightline-toggle');
    if (sl) {
      sl.checked = p.showSightline && !fits;
      sl.disabled = fits;
      sl.parentElement?.setAttribute('data-tooltip', fits ? 'A local FITS file has no sightline' : sky ? 'The sightline is not drawn on a sky map' : this.viewTilted() ? 'The sightline is not drawn on a tilted view' : 'Show the sightline on the map');
    }

    // Particle type: only what the server says the snapshot holds
    const part = q<HTMLSelectElement>('particle-select');
    if (part) {
      const hostedStarWhy = 'Hosted packs include gas cells only; requires a local simulation file with PartType4';
      const why = (id: MapParticle): string | null => {
        if (lim.legacy) return 'This server maps gas only';
        const r = particleDisabledReason(lim, id);
        return id === 'star' && hostedOn && r !== null ? hostedStarWhy : r;
      };
      const tips: string[] = [];
      part.querySelectorAll<HTMLOptionElement>('option').forEach((o) => {
        const r = why(o.value as MapParticle);
        o.disabled = r !== null;
        if (r) tips.push(`${o.textContent}: ${r}`);
      });
      part.value = this.activeParticle();
      gate('particle-select', null, tips.length > 0 ? tips.join('. ') : 'Which particles the map is made from');
      // Cell set: FoF halo and subhalo only where the loaded data carries halo membership
      const sets = q<HTMLSelectElement>('cell-set-select');
      if (sets) {
        const star = this.activeParticle() === 'star';
        const have = hasCap(lim, 'cell_sets') && !star ? lim.cellSets : [];
        sets.querySelectorAll<HTMLOptionElement>('option').forEach((o) => {
          o.disabled = o.value !== 'all' && !have.includes(o.value as MapCellSet);
        });
        sets.value = have.includes(p.cellSet) ? p.cellSet : 'all';
        gate('cell-set-select', null, have.length > 0 ? 'Which cells are mapped' : star ? 'Star maps use every loaded star' : 'FoF halo and subhalo sets are not available for this data');
      }
      const pf = q<HTMLSelectElement>('particle-field-select');
      if (pf) {
        const star = this.activeParticle() === 'star';
        pf.hidden = !star;
        if (star) {
          const choices = starFieldChoices(lim);
          const sig = choices.map((c) => c.id).join(',');
          if (pf.dataset.sig !== sig) {
            pf.innerHTML = choices.map((c) => `<option value="${escapeHtml(c.id)}">${escapeHtml(c.label)}</option>`).join('');
            pf.dataset.sig = sig;
          }
          pf.value = (choices.find((c) => c.id === p.particleField) ?? choices[0])?.id ?? '';
        }
        gate('particle-field-select', null, 'What the star map shows');
      }
      const note = q<HTMLElement>('particle-note');
      if (note) {
        const wanted = p.particle !== 'gas' && this.activeParticle() === 'gas';
        note.textContent = wanted ? `${p.particle === 'star' ? 'Stars' : 'Dark matter'} unavailable: ${why(p.particle) ?? 'locked'}. Showing gas` : '';
      }
    }
    // Pixels: presets, estimate line
    const est = q<HTMLElement>('est-note');
    if (est) {
      est.textContent = locked ? '' : this.estimateError || (this.estimate ? formatEstimate(this.estimate) : '');
      est.setAttribute('data-tooltip', this.estimate?.timeBasis ?? 'Size, memory and time of the map these pixels ask for');
      est.classList.toggle('is-error', Boolean(this.estimateError));
    }
    gate('match-canvas', null, 'Pixels that fill this canvas one to one');
    // View presets
    const vp = activeViewPreset(p);
    this.settingsEl.querySelectorAll<HTMLButtonElement>('[data-view-preset]').forEach((b) => {
      b.setAttribute('aria-pressed', String(b.dataset.viewPreset === vp));
      b.disabled = locked || lim.legacy || !hasCap(lim, 'inclination_azimuth');
    });
    // Color scale and overlays
    const autoSel = q<HTMLSelectElement>('auto-select');
    if (autoSel && document.activeElement !== autoSel) autoSel.value = p.autoRange;
    const ct = q<HTMLInputElement>('contour-toggle');
    if (ct) ct.checked = p.showContours;
    const cc = q<HTMLInputElement>('contour-count');
    if (cc && document.activeElement !== cc) cc.value = String(p.contourCount);
    const cl = q<HTMLInputElement>('contour-levels');
    if (cl) {
      if (document.activeElement !== cl) cl.value = p.contourLevels;
      const r = p.showContours ? this.getVminVmax() : null;
      const shown = r ? contourLevels(p.contourCount, p.contourLevels, r[0], r[1]) : [];
      cl.placeholder = shown.map((v) => Number(v.toPrecision(3))).join(', ');
    }
    const vt = q<HTMLInputElement>('vector-toggle');
    if (vt) {
      const why = this.vectorWhy();
      vt.checked = p.showVectors && why === null;
      vt.disabled = why !== null;
      vt.parentElement?.setAttribute('data-tooltip', why ?? 'Mass-weighted velocity in the picture plane, from two small server maps');
    }

    // Export
    const exportWhy = locked ? `${lockWhy}. Use the FITS and PNG buttons above for this map` : this.lastRenderBody === null ? 'No server map to save yet' : legacyWhy('export');
    const fmt = p.exportFormat;
    gate('export-format', exportWhy, 'File type of the export');
    q<HTMLSelectElement>('export-format')?.querySelectorAll('option').forEach((o) => {
      o.disabled = !lim.exportFormats.includes(o.value);
    });
    val('export-format', fmt);
    gate('export-resample', fmt === 'png' ? exportWhy : 'Only a PNG is resized', 'How a PNG is resized to the chosen pixels');
    val('export-resample', p.resample);
    gate('raster-w-input', fmt === 'png' ? exportWhy : 'Only a PNG is resized', 'PNG width in pixels, empty for the data size');
    gate('raster-h-input', fmt === 'png' ? exportWhy : 'Only a PNG is resized', 'PNG height in pixels, empty for the data size');
    val('raster-w-input', p.rasterW > 0 ? String(p.rasterW) : '');
    val('raster-h-input', p.rasterH > 0 ? String(p.rasterH) : '');
    gate('export-save', exportWhy ?? (this.exporting ? 'Saving' : null), 'Save this map with the settings above');
    const save = q<HTMLButtonElement>('export-save');
    if (save && this.exporting) save.disabled = true;

    // Status line: refusal, progress, why the controls are off, then size notes. Collapse when idle so Color scale sits at the top.
    const secs = this.renderStartedAt ? Math.floor((Date.now() - this.renderStartedAt) / 1000) : 0;
    const obj = store.get().activeObject;
    const ownSnapshot = Boolean(obj.hdf5Path) || obj.id.startsWith('native-');
    const notes = [
      p.serverDemo && !ownSnapshot && !fits ? 'Server demo halo, not this object' : '',
      lim.legacy ? 'Older server: square maps only' : '',
      this.lastServerNote,
      this.vectorNote,
    ].filter(Boolean);
    const hostedRun = [REFINING_NOTE, this.hostedStatus, secs >= 1 ? `${secs} s` : ''].filter(Boolean).join(', ');
    const status = this.mapError
      ? this.mapError
      : this.hostedAsk
        ? downloadLine(this.hostedAsk.bytes)
        : this.renderStartedAt && this.hostedBusy
          ? hostedRun
          : this.renderStartedAt
        ? `Computing ${this.renderSize}${this.jobProgress !== null ? `, estimated ${Math.round(this.jobProgress * 100)} percent` : ''}${secs >= 1 ? `, ${secs} s` : ''}`
        : locked
          ? lockWhy
          : notes.join('. ');
    const st = q<HTMLElement>('status-note');
    if (st) {
      st.textContent = status;
      st.setAttribute('role', this.mapError ? 'alert' : 'status');
      st.setAttribute('aria-live', this.mapError ? 'assertive' : 'polite');
      st.classList.toggle('is-error', Boolean(this.mapError));
    }
    const cancelOn = this.renderStartedAt > 0;
    const cancel = q<HTMLButtonElement>('cancel-btn');
    if (cancel) {
      cancel.hidden = !cancelOn;
      cancel.disabled = !cancelOn;
      cancel.setAttribute('aria-hidden', String(!cancelOn));
      cancel.tabIndex = cancelOn ? 0 : -1;
    }
    const actOn = this.hostedAct !== null && this.renderStartedAt === 0;
    const act = q<HTMLButtonElement>('hosted-act');
    if (act) {
      if (this.hostedAct) act.textContent = this.hostedAct.label;
      act.hidden = !actOn;
      act.setAttribute('aria-hidden', String(!actOn));
      act.tabIndex = actOn ? 0 : -1;
      act.disabled = !actOn;
    }
    const actionsOn = cancelOn || actOn;
    const actions = q<HTMLElement>('status-actions');
    if (actions) {
      actions.classList.toggle('is-on', actionsOn);
      actions.hidden = !actionsOn;
      actions.setAttribute('aria-hidden', String(!actionsOn));
    }
    const statusOn = status.trim().length > 0 || actionsOn;
    const statusBox = q<HTMLElement>('status-box') ?? this.settingsEl.querySelector<HTMLElement>('.cgs-fits-status');
    if (statusBox) {
      // Collapse out of flex flow when idle without hidden/aria-hidden so status-note remains exposed in the accessibility tree.
      statusBox.classList.toggle('is-on', statusOn);
    }
    // The line under the map: what it is drawn from. Its space is kept for every hosted object, so nothing moves.
    this.canvasStageEl.classList.toggle('has-cell-note', hostedOn || (!fits && hasHostedVizPack(obj)));
    const cn = this.el.querySelector<HTMLElement>('[data-slot="cell-note"]');
    if (cn) {
      const cell = this.cellMap && this.cellMap.objId === store.get().activeObject.id ? this.cellMap.prov : null;
      const main = !hostedOn ? '' : cell ? provenanceLine(cell) : this.cubePreview && this.activeVolumeCube ? previewLabel(this.cubePreview.dim, this.cubePreview.voxelKpc) : '';
      const warn = hostedOn && cell ? cellWarning(cell) : (this.currentMap?.note ?? '');
      const m = cn.querySelector<HTMLElement>('[data-slot="cell-note-main"]');
      const w = cn.querySelector<HTMLElement>('[data-slot="cell-note-warn"]');
      if (m) m.textContent = main;
      if (w) w.textContent = warn;
      cn.hidden = main === '' && warn === '';
    }
    const bar = q<HTMLElement>('job-bar');
    if (bar) {
      const on = this.jobProgress !== null;
      bar.classList.toggle('is-on', on);
      bar.hidden = !on;
      bar.setAttribute('aria-hidden', String(!on));
      if (on) bar.setAttribute('aria-valuenow', String(Math.round((this.jobProgress ?? 0) * 100)));
      const fill = bar.firstElementChild as HTMLElement | null;
      if (fill) fill.style.width = `${Math.round((this.jobProgress ?? 0) * 100)}%`;
    }
    const limitsKnownNoCells = this.limitsLoaded && !hostedOn && hasHostedVizPack(obj) && this.limits.hostedCells === null;
    const pn = q<HTMLElement>('pix-note');
    if (pn) {
      const full = (rectOn ? Math.max(p.nPixX, p.nPixY) : p.nPix) >= lim.maxPix;
      pn.textContent = locked ? (hosted && !fits && limitsKnownNoCells ? NO_SERVER_NOTE : '') : full ? `Server limit ${lim.maxPix}` : '';
    }
  }

  /** Weight choices: the three named weights, then every field the server can weight by. */
  private populateWeightOptions(): void {
    const sel = this.settingsEl.querySelector<HTMLSelectElement>('[data-slot="weight-select"]');
    if (!sel) return;
    const named: Array<[string, string]> = [['mass', 'Mass'], ['volume', 'Volume'], ['none', 'None']];
    const fields = MAP_2D_FIELDS.filter((f) => map2DFieldToVolumeField(f.id) !== null).map((f): [string, string] => [f.id, f.label]);
    sel.innerHTML = [...named, ...fields]
      .map(([v, label]) => `<option value="${escapeHtml(v)}">${escapeHtml(label)}</option>`)
      .join('');
  }

  /** The inspector drawer opens by itself from 1280 px wide; a Profiler click still decides after that. */
  private syncDrawerDefault(): void {
    this.inspector?.setDrawerDefaultOpen(typeof window !== 'undefined' && window.innerWidth >= 1280);
  }

  private valuesHistCanvas!: HTMLCanvasElement;
  private valuesProfileCanvas!: HTMLCanvasElement;
  private valuesReadoutEl!: HTMLElement;
  private valuesLoInput!: HTMLInputElement;
  private valuesHiInput!: HTMLInputElement;
  private histRange: [number, number] = [0, 1];

  private buildValuesCard(drawer: HTMLElement): void {
    const card = document.createElement('div');
    card.className = 'obs2d-card cgs-fits-values';
    card.dataset.slot = 'values-card';
    card.innerHTML = `
      <div class="obs2d-card-head">
        <span class="obs2d-card-title">Values</span>
        <span class="obs2d-card-meta cgs-fits-readout" data-slot="cursor-readout" aria-live="off"></span>
      </div>
      <div class="cgs-fits-values-body">
        <div class="cgs-fits-hist-wrap">
          <canvas class="cgs-fits-hist" data-slot="hist-canvas" width="280" height="72" role="img" aria-label="Histogram of map values with the colour range"></canvas>
          <div class="cgs-fits-hist-handle" data-slot="hist-lo" role="slider" tabindex="0" aria-valuemin="0" aria-valuemax="1" aria-valuenow="0" aria-disabled="true" aria-label="Minimum of the colour range" data-tooltip="Drag or use arrow keys for the minimum"></div>
          <div class="cgs-fits-hist-handle" data-slot="hist-hi" role="slider" tabindex="0" aria-valuemin="0" aria-valuemax="1" aria-valuenow="0" aria-disabled="true" aria-label="Maximum of the colour range" data-tooltip="Drag or use arrow keys for the maximum"></div>
        </div>
        <div class="cgs-fits-set-pair">
          <label class="cgs-fits-field"><span>Min</span><input type="number" class="cgs-fits-num" data-slot="range-lo-input" step="any" aria-label="Minimum value" data-tooltip="Minimum of the colour range" /></label>
          <label class="cgs-fits-field"><span>Max</span><input type="number" class="cgs-fits-num" data-slot="range-hi-input" step="any" aria-label="Maximum value" data-tooltip="Maximum of the colour range" /></label>
        </div>
        <canvas class="cgs-fits-profile" data-slot="profile-canvas" width="280" height="72" role="img" aria-label="Radial profile of the map"></canvas>
      </div>`;
    drawer.prepend(card);
    this.valuesEl = card;
    const q = <T extends HTMLElement>(slot: string): T => card.querySelector<T>(`[data-slot="${slot}"]`)!;
    this.valuesHistCanvas = q('hist-canvas');
    this.valuesProfileCanvas = q('profile-canvas');
    this.valuesReadoutEl = q('cursor-readout');
    this.valuesLoInput = q('range-lo-input');
    this.valuesHiInput = q('range-hi-input');

    const commitInputs = (): void => {
      const lo = Number(this.valuesLoInput.value);
      const hi = Number(this.valuesHiInput.value);
      const ok = this.valuesLoInput.value.trim() !== '' && this.valuesHiInput.value.trim() !== '' && Number.isFinite(lo) && Number.isFinite(hi) && lo < hi;
      this.valuesLoInput.toggleAttribute('aria-invalid', !ok);
      this.valuesHiInput.toggleAttribute('aria-invalid', !ok);
      if (!ok) {
        this.valuesLoInput.setAttribute('aria-invalid', 'true');
        this.valuesHiInput.setAttribute('aria-invalid', 'true');
        return;
      }
      this.valuesLoInput.removeAttribute('aria-invalid');
      this.valuesHiInput.removeAttribute('aria-invalid');
      this.setVminVmax(lo, hi);
    };
    const sig = this.listenerAc.signal;
    this.valuesLoInput.addEventListener('change', commitInputs, { signal: sig });
    this.valuesHiInput.addEventListener('change', commitInputs, { signal: sig });
    this.valuesLoInput.addEventListener('blur', () => this.syncColorbarStudioUi(), { signal: sig });
    this.valuesHiInput.addEventListener('blur', () => this.syncColorbarStudioUi(), { signal: sig });

    // Draggable and keyboard-operable range handles on the histogram.
    for (const which of ['lo', 'hi'] as const) {
      const h = q<HTMLElement>(`hist-${which}`);
      const place = (clientX: number): void => {
        const r = this.valuesHistCanvas.getBoundingClientRect();
        if (r.width <= 0) return;
        const t = Math.min(1, Math.max(0, (clientX - r.left) / r.width));
        const [a, b] = this.histRange;
        this.moveRangeHandle(which, lerpRange(a, b, t));
      };
      h.addEventListener('pointerdown', (ev) => {
        ev.preventDefault();
        try {
          h.setPointerCapture?.(ev.pointerId);
        } catch {
          // ignore in mock/headless DOM
        }
        h.dataset.dragging = 'true';
      }, { signal: sig });
      h.addEventListener('pointermove', (ev) => {
        if (h.dataset.dragging === 'true') place(ev.clientX);
      }, { signal: sig });
      const end = (ev: PointerEvent): void => {
        delete h.dataset.dragging;
        try {
          h.releasePointerCapture?.(ev.pointerId);
        } catch {
          // ignore if capture was already released
        }
      };
      h.addEventListener('pointerup', end, { signal: sig });
      h.addEventListener('pointercancel', end, { signal: sig });
      h.addEventListener('keydown', (ev) => {
        const [hLo, hHi] = this.histRange;
        const step = scaledSpanStep(hLo, hHi, 64);
        const cur = this.getVminVmax();
        if (!cur || !Number.isFinite(step) || !(step > 0)) return;
        const v = which === 'lo' ? cur[0] : cur[1];
        let next: number | null = null;
        if (ev.key === 'ArrowLeft' || ev.key === 'ArrowDown') next = Math.max(hLo, v - step * (ev.shiftKey ? 8 : 1));
        else if (ev.key === 'ArrowRight' || ev.key === 'ArrowUp') next = Math.min(hHi, v + step * (ev.shiftKey ? 8 : 1));
        else if (ev.key === 'Home') next = hLo;
        else if (ev.key === 'End') next = hHi;
        if (next === null) return;
        ev.preventDefault();
        this.moveRangeHandle(which, next);
      }, { signal: sig });
    }
  }

  /** Moves one end of the colour range; the other end is kept and the two never meet. */
  private moveRangeHandle(which: 'lo' | 'hi', value: number): void {
    const cur = this.getVminVmax();
    if (!cur || !Number.isFinite(value)) return;
    const [hLo, hHi] = this.histRange;
    const step = scaledSpanStep(hLo, hHi, 256);
    const gap = Number.isFinite(step) && step > 0 ? Math.max(step, 1e-12) : 1e-12;
    if (which === 'lo') this.setVminVmax(Math.min(value, Math.max(cur[0], cur[1] - gap)), cur[1]);
    else this.setVminVmax(cur[0], Math.max(value, Math.min(cur[1], cur[0] + gap)));
  }

  private drawHistogram(desc: Map2DDescriptor, lo: number, hi: number): void {
    const c = this.valuesHistCanvas;
    const ctx = c?.getContext('2d');
    if (!c || !ctx) return;
    const raw = computeDataRange(desc.values);
    const W = c.width;
    const H = c.height;
    ctx.clearRect(0, 0, W, H);
    const hasRange = raw.finiteCount > 0 && Number.isFinite(raw.min) && Number.isFinite(raw.max) && raw.max > raw.min;
    this.histRange = hasRange ? [raw.min, raw.max] : [0, 1];
    const [safeLo, safeHi] = clampVminVmax(lo, hi, this.histRange[0], this.histRange[1]);
    const lo2 = Math.max(this.histRange[0], Math.min(safeLo, this.histRange[1]));
    const hi2 = Math.max(this.histRange[0], Math.min(safeHi, this.histRange[1]));
    this.positionHandles(hasRange, lo2, hi2, safeLo, safeHi);
    if (!hasRange) return;
    const bins = histogramCounts(desc.values, raw.min, raw.max, 64);
    const peak = Math.log1p(Math.max(...bins));
    const css = getComputedStyle(c);
    ctx.fillStyle = css.color || '#888';
    ctx.globalAlpha = 0.55;
    bins.forEach((n, i) => {
      const h = peak > 0 ? (Math.log1p(n) / peak) * (H - 2) : 0;
      ctx.fillRect((i * W) / bins.length, H - h, W / bins.length - 1, h);
    });
    ctx.globalAlpha = 1;
  }

  private positionHandles(hasRange: boolean, lo: number, hi: number, rawLo: number, rawHi: number): void {
    const [a, b] = this.histRange;
    for (const [which, v, real] of [['lo', lo, rawLo], ['hi', hi, rawHi]] as const) {
      const h = this.valuesEl?.querySelector<HTMLElement>(`[data-slot="hist-${which}"]`);
      if (!h) continue;
      h.style.left = `${hasRange ? rangeFraction(v, a, b) * 100 : which === 'lo' ? 0 : 100}%`;
      h.setAttribute('aria-valuemin', String(a));
      h.setAttribute('aria-valuemax', String(b));
      h.setAttribute('aria-valuenow', String(real));
      h.setAttribute('aria-disabled', String(!hasRange));
      h.tabIndex = hasRange ? 0 : -1;
    }
  }

  /** Radial mean about the map centre, drawn small in the inspector; not shown for sky maps. */
  private drawRadialProfile(desc: Map2DDescriptor): void {
    const c = this.valuesProfileCanvas;
    const ctx = c?.getContext('2d');
    if (!c || !ctx) return;
    ctx.clearRect(0, 0, c.width, c.height);
    const sky = this.shownProjection !== 'ortho' && this.lastRenderBody !== null;
    c.hidden = sky;
    if (sky) return;
    const { width: w, height: h, values } = desc;
    if (
      !isValidImageDataDimensions(w, h) ||
      !values ||
      !Number.isFinite(values.length) ||
      values.length < w * h
    ) {
      return;
    }
    const nb = 32;
    const rmax = Math.min(w, h) / 2;
    if (!(rmax > 0)) return;
    const sum = new Float64Array(nb);
    const cnt = new Uint32Array(nb);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const v = values[y * w + x];
        if (v === null || !Number.isFinite(v)) continue;
        const r = Math.hypot(x + 0.5 - w / 2, y + 0.5 - h / 2);
        if (r >= rmax) continue;
        const k = Math.floor((r / rmax) * nb);
        sum[k] += v;
        cnt[k]++;
      }
    }
    let lo = Infinity;
    let hi = -Infinity;
    const mean = Array.from(sum, (t, i) => (cnt[i] > 0 ? t / cnt[i] : NaN));
    for (const m of mean) {
      if (!Number.isFinite(m)) continue;
      lo = Math.min(lo, m);
      hi = Math.max(hi, m);
    }
    if (!Number.isFinite(lo)) return;
    const span = hi > lo ? hi - lo : 1;
    ctx.strokeStyle = getComputedStyle(c).color || '#888';
    ctx.lineWidth = 2;
    ctx.beginPath();
    let pen = false;
    mean.forEach((m, i) => {
      if (!Number.isFinite(m)) {
        pen = false;
        return;
      }
      const x = ((i + 0.5) / nb) * c.width;
      const y = c.height - 4 - ((m - lo) / span) * (c.height - 8);
      if (pen) ctx.lineTo(x, y);
      else ctx.moveTo(x, y);
      pen = true;
    });
    ctx.stroke();
  }

  /** Value under the pointer, in the units of the map; empty when the pointer is off the map. */
  private updateCursorReadout(x: number, y: number, mapRect: FitsCanvasRect): void {
    const desc = this.getDisplayMap();
    if (!desc || !this.valuesReadoutEl) return;
    if (
      !isValidImageDataDimensions(desc.width, desc.height) ||
      !desc.values ||
      !Number.isFinite(desc.values.length)
    ) {
      this.valuesReadoutEl.textContent = '';
      return;
    }
    const v = computeViewMapRect(mapRect, this.viewport);
    const nx = (x - v.x) / Math.max(1e-9, v.w);
    const ny = (y - v.y) / Math.max(1e-9, v.h);
    if (nx < 0 || nx >= 1 || ny < 0 || ny >= 1) {
      this.valuesReadoutEl.textContent = '';
      return;
    }
    const ix = Math.min(desc.width - 1, Math.floor(nx * desc.width));
    const iy = Math.min(desc.height - 1, Math.floor((desc.yUp ? 1 - ny : ny) * desc.height));
    const idx = iy * desc.width + ix;
    const val = idx >= 0 && idx < desc.values.length ? desc.values[idx] : NaN;
    const sky = this.shownProjection !== 'ortho' && this.lastRenderBody !== null;
    const unitStr = typeof desc.unit === 'string' ? desc.unit : '';
    const shown =
      val === null || typeof val !== 'number' || !Number.isFinite(val)
        ? 'no data'
        : `${Number(val).toPrecision(4)} ${unitStr}`.trim();
    const kpc =
      !sky && Number.isFinite(desc.halfExtentKpc) && desc.halfExtentKpc > 0
        ? `, ${((nx - 0.5) * 2 * desc.halfExtentKpc).toFixed(1)} ${(((desc.yUp ? 0.5 - ny : ny - 0.5) * 2 * desc.halfExtentKpc * desc.height) / desc.width).toFixed(1)} kpc`
        : '';
    this.valuesReadoutEl.textContent = `${shown}${kpc}`;
  }

  /** Fields of the inspector card that follow the shown map: range inputs and the radial profile. */
  private syncValuesCard(desc: Map2DDescriptor | null, lo: number, hi: number): void {
    if (!this.valuesEl) return;
    if (!desc) {
      this.valuesLoInput.value = '';
      this.valuesHiInput.value = '';
      this.valuesReadoutEl.textContent = '';
      for (const c of [this.valuesHistCanvas, this.valuesProfileCanvas]) c.getContext('2d')?.clearRect(0, 0, c.width, c.height);
      return;
    }
    if (document.activeElement !== this.valuesLoInput) this.valuesLoInput.value = this.formatScaleInputVal(lo);
    if (document.activeElement !== this.valuesHiInput) this.valuesHiInput.value = this.formatScaleInputVal(hi);
    this.drawRadialProfile(desc);
  }

  private setCmapPopoverOpen(open: boolean): void {
    this.cmapPopoverOpen = open;
    if (this.cmapPopoverEl) this.cmapPopoverEl.hidden = !open;
    if (this.cmapTriggerEl) this.cmapTriggerEl.setAttribute('aria-expanded', open ? 'true' : 'false');
  }

  private buildColorbarStudioBar(): HTMLElement {
    const bar = document.createElement('div');
    bar.className = 'cgs-fits-cmap-bar';
    bar.dataset.slot = 'colorbar-studio';
    bar.setAttribute('role', 'region');
    bar.setAttribute('aria-label', '2D colormap and intensity scale controls');

    const categoriesHtml = COLORMAP_2D_CATEGORIES.map((cat) => {
      const optsHtml = cat.maps
        .map(
          (m) => `
          <button
            type="button"
            class="cgs-fits-cmap-opt"
            role="option"
            aria-selected="false"
            data-cmap-id="${escapeHtml(m.id)}"
            data-tip="Apply ${escapeHtml(m.label)} colormap (${escapeHtml(cat.label)})"
          >
            <span class="cgs-fits-cmap-swatch" data-cmap-swatch="${escapeHtml(m.id)}" style="background:${colormap2DCssGradient(m.id, false)}"></span>
            <span class="cgs-fits-cmap-name">${escapeHtml(m.label)}</span>
          </button>`,
        )
        .join('');
      return `
        <div class="cgs-fits-cmap-cat" role="group" aria-label="${escapeHtml(cat.label)}">
          <div class="cgs-fits-cmap-cat-label">${escapeHtml(cat.label)}</div>
          ${optsHtml}
        </div>`;
    }).join('');

    bar.innerHTML = `
      <div class="cgs-fits-cmap-group">
        <div class="cgs-fits-cmap-picker">
          <button
            type="button"
            class="cgs-fits-cmap-trigger"
            data-action="cmap-trigger"
            aria-haspopup="listbox"
            aria-expanded="false"
            aria-label="Choose 2D colormap"
            data-tip="Select publication-grade 2D colormap"
          >
            <span class="cgs-fits-cmap-swatch" data-slot="cmap-trigger-swatch"></span>
            <span class="cgs-fits-cmap-name" data-slot="cmap-trigger-label">inferno</span>
            <span class="cgs-fits-cmap-caret" aria-hidden="true">&#9662;</span>
          </button>
          <div
            class="cgs-fits-cmap-popover"
            data-slot="cmap-popover"
            role="listbox"
            aria-label="2D Colormap Library"
            hidden
          >
            ${categoriesHtml}
          </div>
        </div>
        <button
          type="button"
          class="cgs-fits-cmap-btn"
          data-action="cmap-invert"
          aria-pressed="false"
          data-tip="Invert active colormap (_r)"
        >Invert (_r)</button>
      </div>

      <div class="cgs-fits-cmap-group">
        <label class="cgs-fits-scale-field" data-tip="Minimum value mapped to bottom of colorbar">
          <span class="cgs-fits-scale-lbl">vmin</span>
          <input
            type="number"
            class="cgs-fits-num"
            data-slot="vmin-input"
            step="any"
            aria-label="Colorbar minimum value (vmin)"
          />
          <input
            type="range"
            class="cgs-fits-range"
            data-slot="vmin-slider"
            min="0"
            max="1000"
            step="1"
            value="0"
            aria-label="Colorbar minimum slider (vmin)"
          />
        </label>

        <label class="cgs-fits-scale-field" data-tip="Maximum value mapped to top of colorbar">
          <span class="cgs-fits-scale-lbl">vmax</span>
          <input
            type="number"
            class="cgs-fits-num"
            data-slot="vmax-input"
            step="any"
            aria-label="Colorbar maximum value (vmax)"
          />
          <input
            type="range"
            class="cgs-fits-range"
            data-slot="vmax-slider"
            min="0"
            max="1000"
            step="1"
            value="1000"
            aria-label="Colorbar maximum slider (vmax)"
          />
        </label>
      </div>

      <div class="cgs-fits-cmap-group">
        <button
          type="button"
          class="cgs-fits-cmap-btn"
          data-action="scale-auto-p1-99"
          data-tip="Auto-scale vmin and vmax to 1st and 99th percentiles"
        >Auto (1–99%)</button>
        <button
          type="button"
          class="cgs-fits-cmap-btn"
          data-action="scale-minmax"
          data-tip="Scale colorbar to full finite data min and max"
        >Min–Max</button>
        <button
          type="button"
          class="cgs-fits-cmap-btn"
          data-action="scale-sym"
          data-tip="Symmetric scale around zero (ideal for velocity and residual maps)"
        >Sym ±max</button>
        <button
          type="button"
          class="cgs-fits-cmap-btn"
          data-action="scale-reset"
          data-tip="Reset colormap, invert, stretch, bias, contrast, and vmin/vmax to defaults"
        >Reset</button>
      </div>
    `;

    this.cmapTriggerEl = bar.querySelector('[data-action="cmap-trigger"]')!;
    this.cmapTriggerSwatchEl = bar.querySelector('[data-slot="cmap-trigger-swatch"]')!;
    this.cmapTriggerLabelEl = bar.querySelector('[data-slot="cmap-trigger-label"]')!;
    this.cmapPopoverEl = bar.querySelector('[data-slot="cmap-popover"]')!;
    this.cmapInvertBtnEl = bar.querySelector('[data-action="cmap-invert"]')!;
    this.vminInputEl = bar.querySelector('[data-slot="vmin-input"]')!;
    this.vminSliderEl = bar.querySelector('[data-slot="vmin-slider"]')!;
    this.vmaxInputEl = bar.querySelector('[data-slot="vmax-input"]')!;
    this.vmaxSliderEl = bar.querySelector('[data-slot="vmax-slider"]')!;

    const sig = this.listenerAc.signal;
    this.cmapTriggerEl.addEventListener('click', (e) => {
      e.stopPropagation();
      uisfx.play('select');
      this.setCmapPopoverOpen(!this.cmapPopoverOpen);
    }, { signal: sig });

    this.cmapPopoverEl.addEventListener('click', (e) => {
      const opt = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-cmap-id]');
      const id = opt?.dataset.cmapId;
      if (!id || !isColormap2DId(id)) return;
      uisfx.play('select');
      this.setCmapPopoverOpen(false);
      this.setColormap2D(id);
    }, { signal: sig });

    this.cmapInvertBtnEl.addEventListener('click', () => {
      uisfx.play('select');
      this.setColormapInverted(!this.cmapInverted);
    }, { signal: sig });

    const onSliderChange = (which: 'vmin' | 'vmax'): void => {
      const [sLo, sHi] = this.sliderBounds;
      let loVal = lerpRange(sLo, sHi, Number(this.vminSliderEl.value) / 1000);
      let hiVal = lerpRange(sLo, sHi, Number(this.vmaxSliderEl.value) / 1000);
      const minGapRaw = scaledSpanStep(sLo, sHi, 500);
      const minGap = Number.isFinite(minGapRaw) && minGapRaw > 0 ? minGapRaw : 1e-38;
      if (which === 'vmin' && loVal >= hiVal) {
        hiVal = Math.min(sHi, loVal + minGap);
        if (loVal >= hiVal) loVal = Math.max(sLo, hiVal - minGap);
      } else if (which === 'vmax' && hiVal <= loVal) {
        loVal = Math.max(sLo, hiVal - minGap);
        if (hiVal <= loVal) hiVal = Math.min(sHi, loVal + minGap);
      }
      this.customLimits = clampVminVmax(loVal, hiVal, sLo, sHi);
      this.manualLimits.set(this.limitKey(), this.customLimits);
      this.vminInputEl.value = this.formatScaleInputVal(this.customLimits[0]);
      this.vmaxInputEl.value = this.formatScaleInputVal(this.customLimits[1]);
      this.redrawCanvas();
    };

    this.vminSliderEl.addEventListener('input', () => onSliderChange('vmin'), { signal: sig });
    this.vmaxSliderEl.addEventListener('input', () => onSliderChange('vmax'), { signal: sig });

    const onNumericCommit = (): boolean => {
      // An empty box is not zero: Number('') would silently set a bound of 0.
      const blank = this.vminInputEl.value.trim() === '' || this.vmaxInputEl.value.trim() === '';
      const loRaw = Number(this.vminInputEl.value);
      const hiRaw = Number(this.vmaxInputEl.value);
      if (blank || !Number.isFinite(loRaw) || !Number.isFinite(hiRaw) || loRaw >= hiRaw) return false;
      this.setVminVmax(loRaw, hiRaw);
      return true;
    };
    // On blur or Enter a refused entry reverts to the active range.
    const onNumericChange = (): void => {
      if (!onNumericCommit()) this.syncColorbarStudioUi();
    };

    this.vminInputEl.addEventListener('change', onNumericChange, { signal: sig });
    this.vmaxInputEl.addEventListener('change', onNumericChange, { signal: sig });

    bar.querySelector('[data-action="scale-auto-p1-99"]')?.addEventListener('click', () => {
      uisfx.play('select');
      this.applyQuickScale('auto_1_99');
    }, { signal: sig });
    bar.querySelector('[data-action="scale-minmax"]')?.addEventListener('click', () => {
      uisfx.play('select');
      this.applyQuickScale('minmax');
    }, { signal: sig });
    bar.querySelector('[data-action="scale-sym"]')?.addEventListener('click', () => {
      uisfx.play('select');
      this.applyQuickScale('sym_max');
    }, { signal: sig });
    bar.querySelector('[data-action="scale-reset"]')?.addEventListener('click', () => {
      uisfx.play('select');
      this.applyQuickScale('reset');
    }, { signal: sig });

    const onDocClick = (e: MouseEvent): void => {
      if (!this.cmapPopoverOpen) return;
      if (!this.cmapPopoverEl.contains(e.target as Node) && !this.cmapTriggerEl.contains(e.target as Node)) {
        this.setCmapPopoverOpen(false);
      }
    };
    const onDocKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && this.cmapPopoverOpen) {
        this.setCmapPopoverOpen(false);
        this.cmapTriggerEl.focus();
      }
    };
    document.addEventListener('click', onDocClick);
    document.addEventListener('keydown', onDocKeyDown);
    this.detachCmapDocListeners = () => {
      document.removeEventListener('click', onDocClick);
      document.removeEventListener('keydown', onDocKeyDown);
    };

    return bar;
  }

  private syncColorbarStudioUi(): void {
    if (!this.cmapTriggerEl) return;
    const desc = this.getDisplayMap();
    const active = this.resolveActiveColormap(desc);

    const cmapSyncKey = `${active.name}|${active.inverted ? 'r' : 'n'}`;
    if (cmapSyncKey !== this.lastSyncedCmapKey) {
      this.lastSyncedCmapKey = cmapSyncKey;
      this.cmapTriggerSwatchEl.style.background = colormap2DCssGradient(active.name, active.inverted);
      this.cmapTriggerLabelEl.textContent = active.displayName;
      this.cmapInvertBtnEl.setAttribute('aria-pressed', active.inverted ? 'true' : 'false');

      this.cmapPopoverEl.querySelectorAll<HTMLButtonElement>('[data-cmap-id]').forEach((opt) => {
        const id = opt.dataset.cmapId || '';
        opt.setAttribute('aria-selected', id === active.name ? 'true' : 'false');
        const sw = opt.querySelector<HTMLElement>('[data-cmap-swatch]');
        if (sw) sw.style.background = colormap2DCssGradient(id, active.inverted);
      });
    }

    this.syncSettingsColumn();
    if (!desc) {
      this.syncValuesCard(null, 0, 0);
      for (const el of [this.vminInputEl, this.vmaxInputEl, this.settingsEl?.querySelector<HTMLInputElement>('[data-slot="set-vmin"]'), this.settingsEl?.querySelector<HTMLInputElement>('[data-slot="set-vmax"]')]) {
        if (el) el.value = '';
      }
      return;
    }
    const raw = computeDataRange(desc.values);
    const activeLo = this.customLimits
      ? this.customLimits[0]
      : this.rasterCache?.map === desc
        ? this.rasterCache.stretchLo
        : raw.min;
    const activeHi = this.customLimits
      ? this.customLimits[1]
      : this.rasterCache?.map === desc
        ? this.rasterCache.stretchHi
        : raw.max;

    const [safeLo, safeHi] = clampVminVmax(activeLo, activeHi, raw.min, raw.max);
    this.drawHistogram(desc, safeLo, safeHi);
    this.syncValuesCard(desc, safeLo, safeHi);
    let sLo = Math.min(raw.min, safeLo);
    let sHi = Math.max(raw.max, safeHi);
    if (desc.diverging) {
      const m = Math.max(Math.abs(sLo), Math.abs(sHi));
      if (m > 0) {
        sLo = Math.min(sLo, -m);
        sHi = Math.max(sHi, m);
      }
    }
    this.sliderBounds = clampVminVmax(sLo, sHi, safeLo, safeHi);
    const rawSpan = this.sliderBounds[1] - this.sliderBounds[0];
    const useHalfSpan = !Number.isFinite(rawSpan) || rawSpan <= 0;
    const halfLo = this.sliderBounds[0] * 0.5;
    const halfSpan = useHalfSpan ? Math.max(this.sliderBounds[1] * 0.5 - halfLo, 1e-38) : rawSpan;
    const toSliderPos = (v: number): number => {
      const frac = useHalfSpan ? (v * 0.5 - halfLo) / halfSpan : (v - this.sliderBounds[0]) / Math.max(rawSpan, 1e-38);
      return Number.isFinite(frac) ? Math.max(0, Math.min(1000, Math.round(frac * 1000))) : 0;
    };

    const loPos = toSliderPos(safeLo);
    const hiPos = toSliderPos(safeHi);
    this.vminSliderEl.value = String(loPos);
    this.vmaxSliderEl.value = String(hiPos);

    if (document.activeElement !== this.vminInputEl) {
      this.vminInputEl.value = this.formatScaleInputVal(safeLo);
    }
    if (document.activeElement !== this.vmaxInputEl) {
      this.vmaxInputEl.value = this.formatScaleInputVal(safeHi);
    }
    const sLoEl = this.settingsEl?.querySelector<HTMLInputElement>('[data-slot="set-vmin"]');
    const sHiEl = this.settingsEl?.querySelector<HTMLInputElement>('[data-slot="set-vmax"]');
    if (sLoEl && document.activeElement !== sLoEl) sLoEl.value = this.formatScaleInputVal(safeLo);
    if (sHiEl && document.activeElement !== sHiEl) sHiEl.value = this.formatScaleInputVal(safeHi);
  }

  private buildStretchContext(
    desc: Map2DDescriptor,
    lockedLimits: readonly [number, number] | null,
  ): StretchContext {
    const { values } = desc;
    let lo = Infinity;
    let hi = -Infinity;
    const len = values && Number.isFinite(values.length) ? values.length : 0;
    for (let i = 0; i < len; i++) {
      const v = values[i];
      if (v === null || typeof v !== 'number' || !Number.isFinite(v)) continue;
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
    if (!Number.isFinite(lo) || !Number.isFinite(hi) || hi <= lo) {
      lo = 0;
      hi = 1;
    }
    const effectiveLocked = lockedLimits ?? this.customLimits;
    return prepareStretchContext(
      len > 0 ? values : [],
      lo,
      hi,
      this.inspector.getStretch(),
      Boolean(desc.diverging),
      false,
      this.inspector.getContrast(),
      this.inspector.getBias(),
      effectiveLocked,
    );
  }

  /** DS9 Frame > Match > Scale Limits: blink frame B reuses frame A's stretch limits. */
  private getBlinkMatchedLimits(desc: Map2DDescriptor): [number, number] | null {
    const frameA = this.currentMap;
    if (!frameA || desc === frameA) return null;
    if (!this.inspector.isBlinking() || !this.inspector.isFrameScaleMatched()) return null;
    const customKey = this.customLimits ? this.customLimits.join(',') : '';
    const key = `${this.inspector.getStretchCacheKey()}|${customKey}`;
    if (this.frameALimits?.map !== frameA || this.frameALimits.key !== key) {
      const sctx = this.buildStretchContext(frameA, null);
      let limits: [number, number] = [sctx.lo, sctx.hi];
      if (sctx.diverging && !sctx.customLimits) {
        const vmax = Math.max(Math.abs(sctx.lo), Math.abs(sctx.hi), 1e-38);
        limits = [-vmax, vmax];
      }
      this.frameALimits = { map: frameA, key, limits };
    }
    return this.frameALimits.limits;
  }

  /** Coalesce rapid pan/zoom/resize redraws into one animation frame per vsync. */
  scheduleRedraw(): void {
    if (this.destroyed) return;
    if (typeof requestAnimationFrame !== 'function') {
      this.redrawCanvas();
      return;
    }
    if (this.redrawRafId !== null) return;
    this.redrawRafId = requestAnimationFrame(() => {
      this.redrawRafId = null;
      if (this.destroyed || !this.active) return;
      this.redrawCanvas();
    });
  }

  redrawCanvas(): void {
    this.syncBodyRailState();
    const desc = this.getDisplayMap();
    if (!desc) {
      if (this.noMapText) this.drawNoMap(this.noMapText);
      return;
    }
    const rawRect = this.canvasEl.getBoundingClientRect();
    const rect = {
      width: Number.isFinite(rawRect.width) ? rawRect.width : 1,
      height: Number.isFinite(rawRect.height) ? rawRect.height : 1,
    };
    const cssW = Math.max(1, Math.floor(rect.width));
    const cssH = Math.max(1, Math.floor(rect.height));
    const dpr = getCappedDpr();
    const targetW = Math.round(cssW * dpr);
    const targetH = Math.round(cssH * dpr);
    if (this.canvasEl.width !== targetW || this.canvasEl.height !== targetH) {
      this.canvasEl.width = targetW;
      this.canvasEl.height = targetH;
    }

    const ctx = this.canvasEl.getContext('2d');
    if (!ctx) return;
    const st = store.get();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.save();
    try {
      const isLight = st.theme === 'light';
      ctx.fillStyle = isLight ? '#f4f5f7' : '#060911';
      ctx.fillRect(0, 0, cssW, cssH);

      const { width, height, values } = desc;
      if (!isValidImageDataDimensions(width, height)) return;
      if (!values || !Number.isFinite(values.length) || values.length < width * height) {
        return;
      }
      const hudLayout = computeFitsCanvasHudLayout(cssW, cssH, width / Math.max(1, height));
      const mapRect = hudLayout.mapRect;

      const activeCmap = this.resolveActiveColormap(desc);
      const cmapName = activeCmap.name;
      const cmapInverted = activeCmap.inverted;
      const locked = this.getBlinkMatchedLimits(desc);
      const effectiveLimits = locked ?? this.customLimits;
      const cacheKey = `${this.inspector.getStretchCacheKey()}|${cmapName}|${cmapInverted ? 'r' : 'n'}|${effectiveLimits ? effectiveLimits.join(',') : ''}`;

      let offscreen: HTMLCanvasElement | null = null;
      if (
        this.rasterCache &&
        this.rasterCache.map === desc &&
        this.rasterCache.key === cacheKey
      ) {
        offscreen = this.rasterCache.canvas;
      } else {
        const sctx = this.buildStretchContext(desc, locked);

        const table = getColormap2DLut(cmapName, cmapInverted);

        const nextCanvas = document.createElement('canvas');
        nextCanvas.width = width;
        nextCanvas.height = height;
        const octx = nextCanvas.getContext('2d');
        if (octx) {
          const img = octx.createImageData(width, height);
          const data = img.data;
          for (let iy = 0; iy < height; iy++) {
            const srcRow = desc.yUp ? height - 1 - iy : iy;
            for (let ix = 0; ix < width; ix++) {
              const val = values[srcRow * width + ix];
              const pxIdx = (iy * width + ix) * 4;
              if (val === null || !Number.isFinite(val)) {
                data[pxIdx] = 12;
                data[pxIdx + 1] = 16;
                data[pxIdx + 2] = 24;
                data[pxIdx + 3] = 255;
              } else {
                const u = evalStretchValue(sctx, val);
                const lutIdx = Math.max(0, Math.min(255, Math.round(u * 255))) * 4;
                data[pxIdx] = table[lutIdx];
                data[pxIdx + 1] = table[lutIdx + 1];
                data[pxIdx + 2] = table[lutIdx + 2];
                data[pxIdx + 3] = 255;
              }
            }
          }
          octx.putImageData(img, 0, 0);
          offscreen = nextCanvas;
          this.rasterCache = {
            map: desc,
            key: cacheKey,
            canvas: nextCanvas,
            stretchLo: sctx.lo,
            stretchHi: sctx.hi,
            stretchCtx: sctx,
          };
        }
      }

      const viewMapRect = computeViewMapRect(mapRect, this.viewport);
      if (offscreen) {
        const fine = this.getActiveFineOverlay(desc);
        const isZoomed = (this.viewport?.zoom ?? 1) > 1.001;
        ctx.save();
        if (
          (isZoomed || fine) &&
          typeof ctx.beginPath === 'function' &&
          typeof ctx.rect === 'function' &&
          typeof ctx.clip === 'function'
        ) {
          ctx.beginPath();
          ctx.rect(mapRect.x, mapRect.y, mapRect.w, mapRect.h);
          ctx.clip();
        }
        ctx.imageSmoothingEnabled = false;
        if (isZoomed) {
          drawImageCroppedToRect(ctx, offscreen, viewMapRect, mapRect);
        } else {
          ctx.drawImage(offscreen, mapRect.x, mapRect.y, mapRect.w, mapRect.h);
        }

        // Composite finer hosted level Lk strictly within its [-h_k, +h_k]^2 footprint over L0,
        // using L0's exact StretchContext so there is zero color seam at the level boundary.
        const baseStretch = this.rasterCache?.map === desc ? this.rasterCache.stretchCtx : null;
        if (
          fine &&
          baseStretch &&
          isValidImageDataDimensions(fine.width, fine.height) &&
          fine.values &&
          Number.isFinite(fine.values.length) &&
          fine.values.length >= fine.width * fine.height
        ) {
          let fineCanvas: HTMLCanvasElement | null = null;
          if (
            this.fineRasterCache &&
            this.fineRasterCache.overlay === fine &&
            this.fineRasterCache.key === cacheKey
          ) {
            fineCanvas = this.fineRasterCache.canvas;
          } else {
            const table = getColormap2DLut(cmapName, cmapInverted);
            const fc = document.createElement('canvas');
            fc.width = fine.width;
            fc.height = fine.height;
            const fctx = fc.getContext('2d');
            if (fctx) {
              const img = fctx.createImageData(fine.width, fine.height);
              const data = img.data;
              for (let iy = 0; iy < fine.height; iy++) {
                const srcRow = fine.yUp ? fine.height - 1 - iy : iy;
                for (let ix = 0; ix < fine.width; ix++) {
                  const val = fine.values[srcRow * fine.width + ix];
                  const pxIdx = (iy * fine.width + ix) * 4;
                  if (!Number.isFinite(val)) {
                    data[pxIdx] = 12;
                    data[pxIdx + 1] = 16;
                    data[pxIdx + 2] = 24;
                    data[pxIdx + 3] = 255;
                  } else {
                    const u = evalStretchValue(baseStretch, val);
                    const lutIdx = Math.max(0, Math.min(255, Math.round(u * 255))) * 4;
                    data[pxIdx] = table[lutIdx];
                    data[pxIdx + 1] = table[lutIdx + 1];
                    data[pxIdx + 2] = table[lutIdx + 2];
                    data[pxIdx + 3] = 255;
                  }
                }
              }
              fctx.putImageData(img, 0, 0);
              fineCanvas = fc;
              this.fineRasterCache = { overlay: fine, key: cacheKey, canvas: fc };
            }
          }
          if (fineCanvas) {
            const footprintRect = computeFootprintRect(viewMapRect, fine.halfExtentKpc, desc.halfExtentKpc);
            drawImageCroppedToRect(ctx, fineCanvas, footprintRect, mapRect);
          }
        }
        ctx.restore();
      }

      ctx.strokeStyle = isLight ? 'rgba(15, 23, 42, 0.28)' : 'rgba(255,255,255,0.18)';
      ctx.lineWidth = 1;
      ctx.strokeRect(mapRect.x + 0.5, mapRect.y + 0.5, mapRect.w - 1, mapRect.h - 1);

      this.drawSightlineOverlay(ctx, viewMapRect, mapRect);
      this.drawMapExtras(ctx, viewMapRect, desc, mapRect);
      this.inspector.drawMapOverlays(ctx, viewMapRect, desc, mapRect);

      const [cbLo, cbHi] =
        this.rasterCache?.map === desc
          ? clampVminVmax(this.rasterCache.stretchLo, this.rasterCache.stretchHi, 0, 1)
          : [0, 1];
      const cbStretch = this.rasterCache?.map === desc ? this.rasterCache.stretchCtx : null;
      this.drawCanvasColorbar(ctx, hudLayout, cmapName, cbLo, cbHi, desc.unit, isLight, cbStretch, cmapInverted);
      this.syncColorbarStudioUi();
      this.drawCanvasScalebar(ctx, hudLayout, desc, isLight);
      const mapTitle = String(desc.label ?? '').replace('\u2003', ' ');
      const names = desc.objectName ? [mapTitle, `${desc.objectName} ${desc.fieldName ?? ''}`.trim(), desc.objectName] : [mapTitle];
      if (this.syncCtrl?.getSnapshot().dataSource === 'backend-demo') names.push('Demo halo');
      this.drawCanvasProvenanceBadge(ctx, hudLayout, this.getProvenanceBadgeText(desc), isLight, names.filter(Boolean));
    } finally {
      ctx.restore();
    }
  }

  /** A moved ray gets its line just after the ray itself changes. */
  private onCastLine = (): void => {
    if (this.active) this.redrawCanvas();
  };

  destroy(): void {
    this.destroyed = true;
    if (this.progressTimer !== null) clearInterval(this.progressTimer);
    this.progressTimer = null;
    if (this.estimateTimer !== null) clearTimeout(this.estimateTimer);
    this.estimateTimer = null;
    if (this.serverTimer !== null) clearTimeout(this.serverTimer);
    this.serverTimer = null;
    for (const timer of this.exportRevokeTimers) {
      clearTimeout(timer);
    }
    this.exportRevokeTimers.clear();
    if (typeof URL.revokeObjectURL === 'function') {
      for (const url of this.pendingExportUrls) {
        URL.revokeObjectURL(url);
      }
    }
    this.pendingExportUrls.clear();
    this.fetchAbort?.abort();
    this.levelsAbort?.abort();
    this.levelsAbort = null;
    this.estimateAbort?.abort();
    this.estimateAbort = null;
    this.vectorAbort?.abort();
    this.vectorAbort = null;
    this.exportAbort?.abort();
    this.exportAbort = null;
    if (this.inFlightDone) {
      const done = this.inFlightDone;
      this.inFlightDone = null;
      done();
    }
    this.cancelFineLevelWork();
    disposeVolume2DProjection();
    this.rasterCache = null;
    this.fineOverlay = null;
    this.fineRasterCache = null;
    this.hostedLevels = null;
    this.hostedRayEntry = null;
    this.frameALimits = null;
    this.contourCache = null;
    this.vectorData = null;
    this.activeVolumeCube = null;
    this.activeWeightCube = null;
    this.activeSigmaCube = null;
    this.activeVolumeMeta = null;
    this.volumeCubeCache.clear();
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.redrawRafId !== null) {
      cancelAnimationFrame(this.redrawRafId);
      this.redrawRafId = null;
    }
    this.fetchGen = (this.fetchGen ?? 0) + 1;
    this.ds9LoadGen = (this.ds9LoadGen ?? 0) + 1;
    this.projGen += 1;
    this.particleLimitsGen += 1;
    this.fetchAbort?.abort();
    this.fetchAbort = null;
    this.listenerAc.abort();
    this.detachCmapDocListeners?.();
    this.detachCmapDocListeners = null;
    this.detachViewport?.();
    this.detachViewport = null;
    this.detachCanvas?.();
    this.detachCanvas = null;
    this.ro?.disconnect();
    this.ro = null;
    disconnectSwipePillIndicator(this.axisGroupEl);
    window.removeEventListener(CAST_LINE_EVENT, this.onCastLine);
    this.unsubStore?.();
    this.unsubStore = null;
    this.inspector.destroy();
  }
}

export interface SightlineTagLayout {
  lines: string[];
  tx: number;
  ty: number;
  boxW: number;
  boxH: number;
  padX: number;
  lineH: number;
}

/**
 * Compute sightline impact-parameter tag text and box geometry strictly inside `mapRect`.
 * Compacts the leading "Sightline " prefix or wraps to two lines on narrow (e.g. 390px phone)
 * maps so the tag is never clipped at the map edge.
 */
export function layoutSightlineTag(params: {
  tagName: string;
  bText: string;
  bProjText: string;
  foreshortened: boolean;
  inBounds: boolean;
  rx: number;
  ry: number;
  mapRect: { x: number; y: number; w: number; h: number };
  measureWidth: (text: string) => number;
}): SightlineTagLayout {
  const { tagName, bText, bProjText, foreshortened, inBounds, rx, ry, mapRect, measureWidth } = params;
  const padX = 6;
  const lineH = 14;
  const margin = 6;
  const maxBoxW = Math.max(40, mapRect.w - margin * 2);
  const maxTextW = Math.max(20, maxBoxW - padX * 2);

  const baseFull = foreshortened
    ? `${tagName} = ${bText} (b_{proj} = ${bProjText})`
    : `${tagName} = ${bText}`;
  const fullTag = inBounds ? baseFull : `${baseFull} (off-map)`;

  const compactPrefix = tagName.replace(/^Sightline\s+/i, '').trim() || 'b';
  const baseCompact = foreshortened
    ? `${compactPrefix} = ${bText} (b_{proj} = ${bProjText})`
    : `${compactPrefix} = ${bText}`;
  const compactTag = inBounds ? baseCompact : `${baseCompact} (off-map)`;

  let lines: string[];
  if (measureWidth(fullTag) <= maxTextW) {
    lines = [fullTag];
  } else if (measureWidth(compactTag) <= maxTextW) {
    lines = [compactTag];
  } else if (foreshortened) {
    lines = [
      `${compactPrefix} = ${bText}`,
      inBounds ? `b_{proj} = ${bProjText}` : `b_{proj} = ${bProjText} (off-map)`,
    ];
  } else if (!inBounds) {
    lines = [`${compactPrefix} = ${bText}`, '(off-map)'];
  } else {
    lines = [compactTag];
  }

  const widest = Math.max(...lines.map((line) => measureWidth(line)));
  const boxW = Math.min(maxBoxW, widest + padX * 2);
  const boxH = lines.length === 1 ? 18 : lines.length * lineH + 6;

  const minX = mapRect.x + margin;
  const maxX = Math.max(minX, mapRect.x + mapRect.w - margin - boxW);
  let tx = inBounds ? rx + 12 : mapRect.x + 8;
  if (tx > maxX) {
    const leftCandidate = rx - boxW - 12;
    tx = inBounds && leftCandidate >= minX && leftCandidate <= maxX ? leftCandidate : maxX;
  }
  if (tx < minX) tx = minX;

  let ty = inBounds ? ry - boxH - 4 : mapRect.y + 8;
  if (ty < mapRect.y + margin) ty = inBounds ? ry + 10 : mapRect.y + 8;
  const bottomReserve = tx < mapRect.x + mapRect.w * 0.52 ? 36 : margin;
  if (ty + boxH > mapRect.y + mapRect.h - bottomReserve) {
    ty = Math.max(mapRect.y + margin, mapRect.y + mapRect.h - boxH - bottomReserve);
  }

  return { lines, tx, ty, boxW, boxH, padX, lineH };
}
