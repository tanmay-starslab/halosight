import '../styles/observatory-2d-inspector.css';
import { cutMapPixels, mapPixelRequest } from '../api/binaryPayload';
import { API_BASE } from '../api/client';
import { lut } from '../engine/colormaps';
import { directFitsSkyFields, formatMapUnitAscii } from '../lib/fitsWorkspaceSync';
import { noteLines } from '../lib/ionCubeModel';
import { setElementCursor, type CursorToken } from '../lib/cursorState';
import { copyTextToClipboard } from '../lib/kinematics';
import { renderSkeletonLines } from '../lib/skeletonMarkup';
import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { consumeEscapeEvent, hasOpenModalOverlay, isEditableKeyTarget } from '../lib/modalOverlayGuard';
import { isTerminalShortcutTarget } from '../lib/shortcutKeys';
import {
  ApertureHistory,
  cloneRegion,
  cloneRegions,
  rescaleRegion,
  hitTestApertureRegions,
  matchApertureShortcut,
  regionPixelWindow,
  resizeRegion,
  translateRegion,
  type ApertureHitMode,
  type ApertureSnapshot,
  type Region2D,
  type Region2DMeta,
} from '../lib/apertureHistory';
import {
  FrameBlinkController,
  MAX_DS9_INPUT_CHARS,
  parseDs9RegionFile,
  serializeDs9RegionFile,
  type Ds9LengthUnit,
  type Ds9RegionFrame,
  type Ds9RegionItem,
} from '../lib/ds9Regions';
import {
  buildTangentWcs,
  computeAperturePhotometry,
  computeLocalSkyJacobian,
  computeWcsCompassVectors,
  computeWcsGridLines,
  computeZScale,
  exportDs9Regions,
  formatDecSexagesimal,
  formatRaSexagesimal,
  invert2x2,
  pixelToSky,
  skyToPixel,
  transformBox2x2,
  transformEllipse2x2,
  wcsPixelScaleArcsec,
  type AperturePhotometryResult,
  type Ds9CoordFrame,
  type Ds9Region,
  type WcsParams,
  type WcsProjection,
} from '../lib/fitsObservatoryMath';
import { decimateMinMaxEnvelope } from '../lib/spectralDecimation';
import { store } from '../state/store';
import { isValidImageDataDimensions } from '../utils/canvasHiDpi';
import {
  createRafScheduler,
  ensureRasterBuffer,
  getCachedRgbLut256,
  type RafScheduler,
  type ReusableRasterBuffer,
} from '../utils/canvasPerf';
import { uisfx } from '../utils/uisfx';
import { UI_SANS, UI_MONO } from '../utils/typography';
import { gateControl } from '../lib/controlGate';
import { joinInlineParts, setInlineParts } from '../lib/inlineParts';

export type ContourAutoMode = 'sigma' | 'linear' | 'log';

export interface IsoContourLevelPayload {
  level: number;
  polylines: Array<Array<[number, number]>>;
  closed: boolean[];
  segment_count: number;
}

export interface ContoursResponsePayload {
  status: string;
  width: number;
  height: number;
  mode: string;
  smooth_sigma_px: number;
  levels: IsoContourLevelPayload[];
  total_polylines: number;
  total_points: number;
  elapsed_ms: number;
}

export type InspectorStretchMode =
  | 'linear'
  | 'log'
  | 'sqrt'
  | 'asinh'
  | 'symlog'
  | 'zscale'
  | 'hist_eq';

export type InspectorToolMode =
  | 'cursor'
  | 'circle'
  | 'annulus'
  | 'box'
  | 'polygon'
  | 'slit';

export type { Region2D, Region2DMeta } from '../lib/apertureHistory';

export interface RadialProfilePoint {
  r_px: number;
  mean: number;
  median: number;
  std: number;
  count: number;
}

export interface RegionStatsPayload {
  pixel_count: number;
  finite_count: number;
  sum: number;
  mean: number;
  median: number;
  std_dev: number;
  mad_rms: number;
  min: number;
  max: number;
  peak_xy: [number, number];
  min_xy: [number, number];
  snr: number;
  histogram_64: number[];
  hist_edges: [number, number];
  radial_profile: RadialProfilePoint[];
}

export interface PvSlicePayload {
  n_pos: number;
  n_vel: number;
  offset_px: number[];
  offset_kpc: number[];
  offset_arcsec: number[];
  velocity_kms: number[];
  values: number[];
  v_centroid_kms: Array<number | null>;
  vmin: number;
  vmax: number;
  slit_length_px: number;
  slit_length_kpc: number;
  slit_pa_deg: number;
  width_px: number;
}

/** Same limit as `MAX_CONTOUR_PIXELS` in `crates/cgs-server/src/regions_api.rs`. */
const MAX_CONTOUR_PIXELS = 1024 * 1024;

/** The server's own words for a failed request, else its status. */
async function responseError(res: Response): Promise<string> {
  const body = (await res.json().catch(() => null)) as { error?: unknown } | null;
  return typeof body?.error === 'string' && body.error ? body.error : `HTTP ${res.status}`;
}

export interface MapRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Map2DDescriptor {
  width: number;
  height: number;
  values: ArrayLike<number | null>;
  /** True when data index `iy * width + ix` has `iy = 0` at the bottom of the canvas (North up). */
  yUp: boolean;
  unit: string;
  label: string;
  halfExtentKpc: number;
  redshift: number;
  distanceMpc?: number;
  raDeg?: number;
  decDeg?: number;
  /** Optional explicit FITS WCS header parameters (TAN / SIN / CAR). */
  wcs?: WcsParams;
  diverging?: boolean;
  chMin?: number;
  chMax?: number;
  /** Object, field and settings the map was made with; they go into its files. `label` is used when absent. */
  objectName?: string;
  fieldName?: string;
  settings?: string[];
  /** Simulation code or suite, for the FITS header. */
  simcode?: string;
  /** Where the map centre lies from the object centre, right and up in kpc (default 0, 0). */
  centerKpc?: [number, number];
  /** Optional 2D projection axis ('xy' | 'xz' | 'yz') for snapshot-derived 2D maps. */
  projectionAxis?: 'xy' | 'xz' | 'yz';
  /** Optional `yt`-style volume render mode when derived from a 3D simulation volume cube. */
  volumeMode?: 'column' | 'density_weighted' | 'slice' | 'max';
  /** Optional slice voxel index along the LOS axis when `volumeMode === 'slice'`. */
  sliceIndex?: number;
  /** Optional honest provenance label (e.g. `Volume 256^3 Projection`, `Volume 256^3 Slice`). */
  volumeProvenance?: string;
  /** What the reader must know about the numbers, on its own line of the figure and in the FITS header. */
  note?: string;
  /** Optional PV extraction source: 'ifu' (default), 'snapshot' (3D GasSnapshot), 'hosted-cube' (hosted viz pack), or 'none' (no velocity data). */
  pvSource?: 'ifu' | 'snapshot' | 'hosted-cube' | 'none';
  /** Shown instead of the FITS message when `pvSource === 'none'`. */
  pvNoneReason?: string;
  /** Optional client-side PV extractor for hosted viz packs carrying `rho`, `v_los`, and `sigma_v` cubes. */
  computeHostedPv?: (
    slit: { x0: number; y0: number; x1: number; y1: number; width_px: number },
    signal: AbortSignal,
  ) => Promise<{
    cube_name: string;
    flux_unit: string;
    pv: PvSlicePayload;
    elapsed_ms: number;
  }>;
  /** Optional backend query metadata for snapshot-derived PV extraction parity with /api/maps/render. */
  pvSnapshot?: {
    view: 'xy' | 'xz' | 'yz';
    field: string;
    scale?: string;
    demoScale?: string;
    halfExtentKpc: number;
  };
}

export const isLogUnit = (unit: string | undefined): boolean => /^log/i.test(unit ?? '');

/** Flux, sky and S/N make sense on an image in linear units, not on a simulated map. */
const hasPhotometry = (map: Map2DDescriptor): boolean => !map.projectionAxis && !isLogUnit(map.unit);

interface MapGrid {
  w: number;
  h: number;
  pxPerKpc: number;
  cx: number;
  cy: number;
}

/** Null for a map with no kpc scale (a sky map, or an image that states none). */
function gridOf(map: Map2DDescriptor): MapGrid | null {
  if (!(map.width > 0 && map.height > 0 && map.halfExtentKpc > 0) || !Number.isFinite(map.halfExtentKpc)) return null;
  const [cx, cy] = map.centerKpc ?? [0, 0];
  return { w: map.width, h: map.height, pxPerKpc: map.width / (2 * map.halfExtentKpc), cx, cy };
}

/** How a region moves from one grid to the other, or null when they are the same. */
function gridChange(a: MapGrid, b: MapGrid): ((r: Region2D) => Region2D) | null {
  if (a.w === b.w && a.h === b.h && a.pxPerKpc === b.pxPerKpc && a.cx === b.cx && a.cy === b.cy) return null;
  const s = b.pxPerKpc / a.pxPerKpc;
  const ox = b.w / 2 - (s * a.w) / 2 + (a.cx - b.cx) * b.pxPerKpc;
  const oy = b.h / 2 - (s * a.h) / 2 + (a.cy - b.cy) * b.pxPerKpc;
  return (r) => rescaleRegion(r, s, ox, oy);
}

export interface StretchContext {
  mode: InspectorStretchMode;
  lo: number;
  hi: number;
  diverging: boolean;
  highDynamicRange: boolean;
  contrast: number;
  bias: number;
  histCdf: Float64Array | null;
  /** True when explicit `[lo, hi]` bounds were locked by user `vmin`/`vmax` or DS9 frame match. */
  customLimits?: boolean;
}

export interface Observatory2DInspectorOptions {
  /** Unique prefix for DOM data attributes (e.g. "mm", "ro", "ifu"). */
  scopeId: string;
  /** Initial stretch mode (default "asinh"). */
  initialStretch?: InspectorStretchMode;
  /** Enable Position-Velocity (PV) slit extraction against 3D IFU cube or 3D snapshot. */
  enablePvSlit?: boolean;
  /** Hide the toolbar Export FITS button when the host header already renders one. */
  hideExportFitsButton?: boolean;
  /** Returns true when the host modal is open (used for keyboard `F` freeze). */
  isHostOpen: () => boolean;
  /** Returns the currently active 2D map payload for X/Y profiling, region stats, and WCS. */
  getActiveMap: () => Map2DDescriptor | null;
  /** Called whenever stretch, contrast, bias, WCS grid, regions, or cursor overlay changes. */
  onRedraw: () => void;
  /** Called when the active toolbar tool changes (e.g. cursor, circle, slit). */
  onToolChange?: (tool: InspectorToolMode) => void;
  /** Called when a PV diagram is extracted or cleared (primarily used by IfuViewerModal). */
  onPvChange?: (pv: PvSlicePayload | null, cubeName?: string, fluxUnit?: string) => void;
  /** Optional toast/notification callback. */
  onNotify?: (message: string, sub?: string) => void;
  /** Optional callback invoked on each DS9 Frame Blink tick with the active frame index. */
  onBlinkStep?: (frameIndex: number) => void;
  /** Number of frames to cycle in DS9 Frame Blink mode (default 2). */
  blinkFrameCount?: number;
}


// Exact Planck 2018 flat-LCDM constants matching crates/cgs-core/src/regions.rs
const C_KMS = 299792.458;
const ARCSEC_PER_RAD = 206264.80624709636;
const PLANCK18_H0 = 67.66;
const PLANCK18_OM = 0.3111;
const PLANCK18_OL = 0.6889;

const GL16_NODES = [
  -0.9894009349916499, -0.9445750230732326, -0.8656312023878318, -0.755404408355003,
  -0.6178762444026438, -0.4580167776572274, -0.2816035507792589, -0.09501250983763744,
  0.09501250983763744, 0.2816035507792589, 0.4580167776572274, 0.6178762444026438,
  0.755404408355003, 0.8656312023878318, 0.9445750230732326, 0.9894009349916499,
];
const GL16_WEIGHTS = [
  0.027152459411754095, 0.06225352393864789, 0.09515851168249279, 0.12462897125553387,
  0.14959598881657673, 0.16915651939500254, 0.18260341504492359, 0.1894506104550685,
  0.1894506104550685, 0.18260341504492359, 0.16915651939500254, 0.14959598881657673,
  0.12462897125553387, 0.09515851168249279, 0.06225352393864789, 0.027152459411754095,
];

export function planck18AngularDiameterDistanceMpc(z: number): number {
  if (!Number.isFinite(z) || z <= 0) return 0;
  const half = 0.5 * z;
  let acc = 0;
  for (let i = 0; i < 16; i++) {
    const zp = half * (GL16_NODES[i] + 1);
    const opz = 1 + zp;
    const ez = Math.sqrt(PLANCK18_OM * opz * opz * opz + PLANCK18_OL);
    if (!Number.isFinite(ez) || ez <= 0) return 0;
    acc += GL16_WEIGHTS[i] / ez;
  }
  const dist = ((C_KMS / PLANCK18_H0) * half * acc) / (1 + z);
  return Number.isFinite(dist) && dist > 0 ? dist : 0;
}

export function planck18KpcPerArcsec(z: number, fallbackDistanceMpc = 20): number {
  if (Number.isFinite(z) && z > 1e-4) {
    const dMpc = planck18AngularDiameterDistanceMpc(z);
    if (dMpc > 0) return (dMpc * 1000) / ARCSEC_PER_RAD;
  }
  const dMpc = Number.isFinite(fallbackDistanceMpc) && fallbackDistanceMpc > 0 ? fallbackDistanceMpc : 20;
  return (dMpc * 1000) / ARCSEC_PER_RAD;
}

function fmtCompact(val: number, digits = 2): string {
  if (!Number.isFinite(val)) return 'N/A';
  const abs = Math.abs(val);
  if (abs === 0) return '0';
  if (abs >= 1e4 || abs < 1e-2) return val.toExponential(Math.max(1, digits - 1));
  if (abs >= 100) return val.toFixed(1);
  if (abs >= 10) return val.toFixed(2);
  return val.toFixed(digits);
}

function formatAngularSpan(arcsec: number): string {
  if (!Number.isFinite(arcsec)) return 'N/A';
  const abs = Math.abs(arcsec);
  if (abs >= 3600) return `${(arcsec / 3600).toFixed(2)}°`;
  if (abs >= 120) return `${(arcsec / 60).toFixed(1)}'`;
  if (abs >= 10) return `${arcsec.toFixed(0)}"`;
  return `${arcsec.toFixed(1)}"`;
}

/** Fast client-side IRAF/DS9 ZScale bounds estimator over finite pixel values. */
export function computeClientZScale(
  values: ArrayLike<number | null>,
  fallbackLo: number,
  fallbackHi: number,
): [number, number] {
  if (values.length < 16) return [fallbackLo, fallbackHi];
  const res = computeZScale(values, { contrast: 0.25, nSamples: 1000 });
  if (res.nSamples < 16 || !(res.z2 > res.z1 + 1e-30)) {
    return [fallbackLo, fallbackHi];
  }
  return [res.z1, res.z2];
}

function normalizeUnit(val: number, lo: number, hi: number): number {
  const rawSpan = hi - lo;
  const u = Number.isFinite(rawSpan)
    ? (val - lo) / rawSpan
    : (val * 0.5 - lo * 0.5) / (hi * 0.5 - lo * 0.5);
  if (!Number.isFinite(u)) return val >= hi ? 1 : 0;
  return u <= 0 ? 0 : u >= 1 ? 1 : u;
}

/** Build a reusable 60 FPS stretch context for rasterizing a 2D map array. */
export function prepareStretchContext(
  values: ArrayLike<number | null>,
  baseLo: number,
  baseHi: number,
  mode: InspectorStretchMode,
  diverging: boolean,
  highDynamicRange: boolean,
  contrast: number,
  bias: number,
  lockedLimits?: readonly [number, number] | null,
): StretchContext {
  let lo = baseLo;
  let hi = baseHi;
  const locked =
    lockedLimits != null &&
    Number.isFinite(lockedLimits[0]) &&
    Number.isFinite(lockedLimits[1]) &&
    lockedLimits[1] > lockedLimits[0];
  if (locked) {
    // DS9 Frame > Match > Scale and Limits: reuse the reference frame's limits verbatim.
    lo = lockedLimits[0];
    hi = lockedLimits[1];
  } else {
    if (!Number.isFinite(lo) && !Number.isFinite(hi)) {
      lo = 0;
      hi = 1;
    } else if (!Number.isFinite(lo)) {
      const eps = Math.max(Math.abs(hi) * 1e-6, 1);
      const nextLo = hi - eps;
      if (Number.isFinite(nextLo) && nextLo < hi) {
        lo = nextLo;
      } else {
        lo = 0;
        hi = 1;
      }
    } else if (!Number.isFinite(hi)) {
      const eps = Math.max(Math.abs(lo) * 1e-6, 1);
      const nextHi = lo + eps;
      if (Number.isFinite(nextHi) && nextHi > lo) {
        hi = nextHi;
      } else {
        lo = 0;
        hi = 1;
      }
    } else if (lo > hi) {
      const tmp = lo;
      lo = hi;
      hi = tmp;
    }
    if (mode === 'zscale' && !diverging) {
      const [z1, z2] = computeClientZScale(values, lo, hi);
      if (Number.isFinite(z1) && Number.isFinite(z2)) {
        lo = Math.min(z1, z2);
        hi = Math.max(z1, z2);
      }
    }
  }

  let histCdf: Float64Array | null = null;
  if (mode === 'hist_eq') {
    const NBINS = 512;
    const counts = new Uint32Array(NBINS);
    let total = 0;
    if (hi > lo) {
      for (let i = 0; i < values.length; i++) {
        const v = values[i];
        if (v === null || !Number.isFinite(v)) continue;
        const u = normalizeUnit(v, lo, hi);
        const b = Math.min(NBINS - 1, Math.floor(u * NBINS));
        counts[b]++;
        total++;
      }
    }
    histCdf = new Float64Array(NBINS);
    if (total > 0) {
      let acc = 0;
      let minC = -1;
      for (let b = 0; b < NBINS; b++) {
        acc += counts[b];
        if (counts[b] > 0 && minC < 0) minC = acc;
        histCdf[b] = acc;
      }
      const denom = Math.max(1, total - Math.max(0, minC));
      const baseC = Math.max(0, minC);
      for (let b = 0; b < NBINS; b++) {
        histCdf[b] = Math.max(0, Math.min(1, (histCdf[b] - baseC) / denom));
      }
    }
  }

  return {
    mode,
    lo,
    hi,
    diverging,
    highDynamicRange,
    contrast: Number.isFinite(contrast) ? contrast : 1.0,
    bias: Number.isFinite(bias) ? bias : 0.5,
    histCdf,
    customLimits: locked,
  };
}

/** Evaluate a single pixel value through the active stretch curve + DS9 contrast/bias transfer. */
export function evalStretchValue(ctx: StretchContext, val: number): number {
  const fallback = ctx.diverging ? 0.5 : 0;
  if (!Number.isFinite(val) || !Number.isFinite(ctx.lo) || !Number.isFinite(ctx.hi)) {
    return fallback;
  }

  const lo = ctx.lo <= ctx.hi ? ctx.lo : ctx.hi;
  const hi = ctx.lo <= ctx.hi ? ctx.hi : ctx.lo;
  let base = fallback;

  if (ctx.mode === 'hist_eq' && ctx.histCdf && ctx.histCdf.length > 0) {
    if (!(hi > lo)) {
      base = fallback;
    } else {
      const u = normalizeUnit(val, lo, hi);
      const b = Math.min(ctx.histCdf.length - 1, Math.floor(u * ctx.histCdf.length));
      const cdfVal = ctx.histCdf[b];
      base = Number.isFinite(cdfVal) ? cdfVal : 0;
    }
  } else if (ctx.mode === 'symlog') {
    const symLo = ctx.diverging && !ctx.customLimits ? -Math.max(Math.abs(lo), Math.abs(hi)) : lo;
    const symHi = ctx.diverging && !ctx.customLimits ? Math.max(Math.abs(lo), Math.abs(hi)) : hi;
    const scale = Math.max(Math.abs(symLo), Math.abs(symHi));
    if (!(symHi > symLo) || !(scale > 0)) {
      base = ctx.diverging ? 0.5 : 0;
    } else {
      const linthresh = Math.max(scale * 0.03, Number.MIN_VALUE);
      const symlogFn = (x: number): number => Math.sign(x) * Math.log10(1 + Math.abs(x) / linthresh);
      const clamped = Math.max(symLo, Math.min(symHi, val));
      const fLo = symlogFn(symLo);
      const fHi = symlogFn(symHi);
      const fSpan = fHi - fLo;
      base = fSpan > 0 ? (symlogFn(clamped) - fLo) / Math.max(1e-12, fSpan) : (ctx.diverging ? 0.5 : 0);
    }
  } else if (ctx.diverging) {
    let u: number;
    if (ctx.customLimits) {
      u = !(hi > lo) ? 0 : normalizeUnit(val, lo, hi) * 2 - 1;
    } else {
      const vmax = Math.max(Math.abs(lo), Math.abs(hi));
      u = !(vmax > 0) ? 0 : Math.max(-1, Math.min(1, val / vmax));
    }
    if (ctx.mode === 'asinh') {
      const s = 0.14;
      base = 0.5 + 0.5 * (Math.asinh(u / s) / Math.asinh(1 / s));
    } else if (ctx.mode === 'log') {
      const s = 0.04;
      base = 0.5 + 0.5 * Math.sign(u) * (Math.log10(1 + Math.abs(u) / s) / Math.log10(1 + 1 / s));
    } else if (ctx.mode === 'sqrt') {
      base = 0.5 + 0.5 * Math.sign(u) * Math.sqrt(Math.abs(u));
    } else {
      base = 0.5 + 0.5 * u;
    }
  } else if (!(hi > lo)) {
    base = 0;
  } else {
    const u = normalizeUnit(val, lo, hi);
    if (ctx.mode === 'log') {
      if (ctx.highDynamicRange && hi > 0) {
        const posHi = Math.max(hi, 1e-38);
        const posLo = Math.max(lo > 0 ? lo : posHi * 1e-4, posHi * 1e-5);
        if (!(posHi > posLo)) {
          base = 0;
        } else {
          const clamped = Math.max(posLo, Math.min(posHi, val));
          base =
            (Math.log10(clamped) - Math.log10(posLo)) /
            Math.max(1e-9, Math.log10(posHi) - Math.log10(posLo));
        }
      } else {
        base = Math.log10(1 + 1000 * u) / Math.log10(1001);
      }
    } else if (ctx.mode === 'sqrt') {
      base = Math.sqrt(u);
    } else if (ctx.mode === 'asinh') {
      const s = ctx.highDynamicRange ? 0.004 : 0.08;
      base = Math.asinh(u / s) / Math.asinh(1 / s);
    } else {
      base = u;
    }
  }

  // DS9 Contrast & Bias transfer function
  const safeBase = Number.isFinite(base) ? Math.max(0, Math.min(1, base)) : fallback;
  const safeBias = Number.isFinite(ctx.bias) ? ctx.bias : 0.5;
  const safeContrast = Number.isFinite(ctx.contrast) ? ctx.contrast : 1.0;
  const t = (safeBase - safeBias) * safeContrast + 0.5;
  return Number.isFinite(t) ? Math.max(0, Math.min(1, t)) : fallback;
}

/**
 * Reusable CARTA & DS9-Grade 2D Observatory Inspector mounted across
 * MultiMessengerModal, RadioObservatoryModal, and IfuViewerModal.
 */
export class Observatory2DInspector {
  readonly toolbarEl: HTMLElement;
  readonly drawerEl: HTMLElement;
  readonly pvPanelEl: HTMLElement;
  readonly ds9OverlayEl: HTMLElement;

  private readonly opts: Observatory2DInspectorOptions;

  private tool: InspectorToolMode = 'cursor';
  private stretch: InspectorStretchMode;
  private contrast = 1.0;
  private bias = 0.5;
  private showWcsGrid = false;
  private wcsProjection: WcsProjection = 'TAN';
  private wcsProjectionOverride: WcsProjection | null = null;
  private lastExplicitWcs: WcsParams | null = null;
  private ds9CoordFrame: Ds9RegionFrame = 'image';
  private blinkCtrl: FrameBlinkController;
  private blinkPausedByDeactivation = false;
  private showContours = false;
  private contourMode: ContourAutoMode = 'sigma';
  private contourLevels: IsoContourLevelPayload[] = [];
  private contourMapShape: [number, number] = [0, 0];
  private contourReqSeq = 0;
  private contourAbort: AbortController | null = null;
  // Drawer stays hidden until it has data (a region or a frozen cut); null = no explicit user choice.
  private drawerCollapsed = true;
  private drawerUserOpen: boolean | null = null;
  private drawerDefaultOpen = false;
  private moreMenuEl!: HTMLElement;
  private moreTriggerEl!: HTMLButtonElement;
  private moreOutsideHandler: ((e: PointerEvent) => void) | null = null;

  private regions: Region2D[] = [];
  private activeRegionIdx = -1;
  private draftRegion: Region2D | null = null;
  private polyDraftVerts: Array<[number, number]> = [];
  private apertureHistory = new ApertureHistory();
  private interactingWithRegion = false;
  private attachedCanvasEl: HTMLCanvasElement | null = null;
  private cancelActivePointerEdit: (() => void) | null = null;

  private hoverPix: { ix: number; iy: number; nx: number; ny: number } | null = null;
  private frozen = false;
  private frozenPix: { ix: number; iy: number; nx: number; ny: number } | null = null;
  private frozenXProfile: number[] | null = null;
  private frozenYProfile: number[] | null = null;

  private lastStats: RegionStatsPayload | null = null;
  private noContoursReason = '';
  private lastPhotometry: AperturePhotometryResult | null = null;
  private lastPv: PvSlicePayload | null = null;
  private lastPvCubeName = '';
  private lastPvUnit = '';

  private statsReqSeq = 0;
  private pvReqSeq = 0;
  private statsAbort: AbortController | null = null;
  private pvAbort: AbortController | null = null;
  private exportFitsAbort: AbortController | null = null;
  private drawerRafId: number | null = null;
  private pvRafId: number | null = null;
  private readonly revokeTimers = new Set<ReturnType<typeof setTimeout>>();
  private readonly pendingObjectUrls = new Set<string>();
  private destroyed = false;
  private ruleReasons: Record<string, string | null> = {};

  private stretchSelectEl!: HTMLSelectElement;
  private contrastInputEl!: HTMLInputElement;
  private contrastValEl!: HTMLElement;
  private biasInputEl!: HTMLInputElement;
  private biasValEl!: HTMLElement;
  private wcsBtnEl!: HTMLButtonElement;
  private wcsProjSelectEl!: HTMLSelectElement;
  private contoursBtnEl!: HTMLButtonElement;
  private contourModeSelectEl!: HTMLSelectElement;
  private freezeBtnEl!: HTMLButtonElement;
  private blinkBtnEl!: HTMLButtonElement;
  private blinkRateSelectEl!: HTMLSelectElement;
  private blinkMatchBtnEl!: HTMLButtonElement;
  private undoBtnEl?: HTMLButtonElement;
  private redoBtnEl?: HTMLButtonElement;
  private clearBtnEl?: HTMLButtonElement;
  private clearCountEl?: HTMLElement;
  private matchFrameScale = true;
  private ds9FileInputEl!: HTMLInputElement;
  private profMetaEl!: HTMLElement;
  private xSparkCanvas!: HTMLCanvasElement;
  private ySparkCanvas!: HTMLCanvasElement;
  private statsMetaEl!: HTMLElement;
  private statsKpiEl!: HTMLElement;
  private histCanvas!: HTMLCanvasElement;
  private pvCanvas!: HTMLCanvasElement;
  private pvMetaEl!: HTMLElement;
  private pvSkeletonEl?: HTMLElement;
  private ds9Textarea!: HTMLTextAreaElement;
  private ds9StatusEl!: HTMLElement;
  private ds9FrameSelectEl!: HTMLSelectElement;
  private ds9ReturnFocusEl: HTMLElement | null = null;

  private keydownHandler: (e: KeyboardEvent) => void;
  private unsubStore: (() => void) | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private readonly redrawScheduler: RafScheduler;
  private readonly sparkSizeCache = new WeakMap<HTMLCanvasElement, { w: number; h: number }>();
  private xProfBuf: number[] = [];
  private yProfBuf: number[] = [];
  private pvRasterBuf: ReusableRasterBuffer | null = null;
  private pvRasterValuesRef: readonly number[] | Float32Array | null = null;
  private pvRasterVelRef: readonly number[] | null = null;
  private pvRasterCmapRef: string | null = null;
  private readonly pvCmapLutCache = new WeakMap<object, Map<number, Uint8ClampedArray>>();
  private readonly pvCmapKeyMap = new Map<string, object>();

  constructor(opts: Observatory2DInspectorOptions) {
    this.opts = opts;
    this.redrawScheduler = createRafScheduler(() => {
      if (this.destroyed) return;
      this.opts.onRedraw();
      if (this.lastPv) this.drawPvDiagram();
    });
    this.stretch = opts.initialStretch ?? 'asinh';
    this.blinkCtrl = new FrameBlinkController({
      intervalMs: 800,
      frameCount: opts.blinkFrameCount ?? 2,
      onStep: (frameIdx) => {
        if (this.destroyed || !this.opts.isHostOpen()) {
          this.setBlink(false);
          return;
        }
        this.syncBlinkUi();
        this.opts.onBlinkStep?.(frameIdx);
        this.opts.onRedraw();
      },
    });
    const initialWcs = opts.getActiveMap()?.wcs;
    if (initialWcs) {
      this.wcsProjection = initialWcs.projection;
      this.lastExplicitWcs = initialWcs;
    }

    this.toolbarEl = this.buildToolbar();
    this.drawerEl = this.buildDrawer();
    this.pvPanelEl = this.buildPvPanel();
    this.ds9OverlayEl = this.buildDs9Overlay();

    this.bindToolbarEvents();
    this.syncBlinkUi();
    this.syncRegionHistoryUi();

    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver((entries) => {
        for (const entry of entries) {
          if (entry.target === this.xSparkCanvas || entry.target === this.ySparkCanvas) {
            const cr = entry.contentRect;
            if (cr.width >= 16 && cr.height >= 16) {
              this.sparkSizeCache.set(entry.target as HTMLCanvasElement, {
                w: Math.floor(cr.width),
                h: Math.floor(cr.height),
              });
            }
          }
        }
        if (this.destroyed || !this.opts.isHostOpen()) return;
        this.redrawProfiler();
        this.drawHistogram(this.lastStats);
        this.drawPvDiagram();
      });
      this.resizeObserver.observe(this.xSparkCanvas);
      this.resizeObserver.observe(this.ySparkCanvas);
      this.resizeObserver.observe(this.histCanvas);
      this.resizeObserver.observe(this.pvCanvas);
    }

    this.keydownHandler = (e: KeyboardEvent) => {
      if (this.destroyed || !this.opts.isHostOpen() || e.defaultPrevented) return;
      const hostBackdrop = this.ds9OverlayEl.closest<HTMLElement>(
        '.modal-backdrop, .vo-backdrop, .ion-zoom-backdrop, .palette-backdrop',
      );
      const hostDialog = this.ds9OverlayEl.closest<HTMLElement>('[role="dialog"]');
      const ownOverlayScope = hostBackdrop ?? hostDialog ?? this.ds9OverlayEl;
      if (e.key === 'Escape' && this.ds9OverlayEl.classList.contains('open')) {
        if (hasOpenModalOverlay(ownOverlayScope)) return;
        consumeEscapeEvent(e);
        this.closeDs9Dialog();
        return;
      }
      const target = e.target as HTMLElement | null;
      if (
        (target &&
          (target.tagName === 'INPUT' ||
            target.tagName === 'TEXTAREA' ||
            target.tagName === 'SELECT' ||
            target.isContentEditable)) ||
        isEditableKeyTarget(target) ||
        isTerminalShortcutTarget(target)
      ) {
        return;
      }
      const targetDialog = target?.closest<HTMLElement>('[role="dialog"]') ?? null;
      if (
        this.ds9OverlayEl.classList.contains('open') ||
        hasOpenModalOverlay(ownOverlayScope) ||
        Boolean(targetDialog && targetDialog !== hostDialog)
      ) {
        return;
      }
      const apertureAction = matchApertureShortcut(e);
      if (apertureAction === 'undo') {
        if (this.canUndoRegions()) {
          e.preventDefault();
          this.undoRegion();
          return;
        }
      } else if (apertureAction === 'redo') {
        if (this.canRedoRegions()) {
          e.preventDefault();
          this.redoRegion();
          return;
        }
      } else if (apertureAction === 'delete') {
        if (this.isCanvasFocusedForShortcut(target) && this.activeRegionIdx >= 0 && this.regions[this.activeRegionIdx]) {
          e.preventDefault();
          this.deleteActiveRegion();
          return;
        }
      }
      if (e.key === 'f' || e.key === 'F') {
        if (!e.ctrlKey && !e.metaKey && !e.altKey) {
          e.preventDefault();
          this.toggleFreeze();
        }
      } else if (
        e.key === 'Enter' &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        this.tool === 'polygon' &&
        this.polyDraftVerts.length >= 3
      ) {
        e.preventDefault();
        this.commitPolygonDraft();
      }
    };
    window.addEventListener('keydown', this.keydownHandler);

    this.unsubStore = store.subscribe((_st, changed) => {
      if (this.destroyed || !this.opts.isHostOpen()) return;
      if (changed.has('theme') || changed.has('colorblindSafe') || changed.has('transfer')) {
        this.redrawInspectorCanvases();
      }
    });
  }

  getTool(): InspectorToolMode {
    return this.tool;
  }

  getStretch(): InspectorStretchMode {
    return this.stretch;
  }

  getContrast(): number {
    return this.contrast;
  }

  getBias(): number {
    return this.bias;
  }

  isWcsGridVisible(): boolean {
    return this.showWcsGrid;
  }

  isContoursVisible(): boolean {
    return this.showContours;
  }

  getContourMode(): ContourAutoMode {
    return this.contourMode;
  }

  setContours(enabled: boolean, mode?: ContourAutoMode): void {
    this.showContours = enabled;
    this.noContoursReason = '';
    if (mode) {
      this.contourMode = mode;
      this.contourModeSelectEl.value = mode;
    }
    this.syncToolbarButtons();
    if (enabled) {
      void this.fetchContours();
    } else {
      this.contourAbort?.abort();
      this.contourLevels = [];
      this.opts.onRedraw();
    }
  }

  isFrozen(): boolean {
    return this.frozen;
  }

  isBlinking(): boolean {
    return this.blinkCtrl?.isActive() ?? false;
  }

  getBlinkFrameIndex(): number {
    return this.blinkCtrl?.getFrameIndex() ?? 0;
  }

  setBlink(enabled: boolean): void {
    if (!this.blinkCtrl) return;
    this.blinkPausedByDeactivation = false;
    if (enabled) {
      this.blinkCtrl.start();
    } else {
      const wasActive = this.blinkCtrl.isActive();
      this.blinkCtrl.stop();
      if (wasActive) {
        this.opts.onBlinkStep?.(0);
      }
    }
    this.syncBlinkUi();
    this.opts.onRedraw();
  }

  pauseBlink(): void {
    if (!this.blinkCtrl || !this.blinkCtrl.isActive()) return;
    this.blinkPausedByDeactivation = true;
    this.blinkCtrl.stop();
    this.opts.onBlinkStep?.(0);
    this.syncBlinkUi();
  }

  resumeBlink(): void {
    if (!this.blinkPausedByDeactivation) return;
    this.blinkPausedByDeactivation = false;
    if (!this.blinkCtrl || this.blinkCtrl.isDisposed()) return;
    this.blinkCtrl.start();
    this.syncBlinkUi();
    this.opts.onRedraw();
  }

  toggleBlink(): boolean {
    if (!this.blinkCtrl) return false;
    if (this.ruleReasons.blink && !this.blinkCtrl.isActive()) return false;
    const next = !this.blinkCtrl.isActive();
    uisfx.play(next ? 'toggle-on' : 'toggle-off');
    this.setBlink(next);
    return this.blinkCtrl.isActive();
  }

  setBlinkIntervalMs(ms: number): void {
    if (!Number.isFinite(ms) || ms <= 0) return;
    this.blinkCtrl?.setIntervalMs(ms);
    if (this.blinkRateSelectEl && this.blinkCtrl) {
      this.blinkRateSelectEl.value = String(this.blinkCtrl.getIntervalMs());
    }
  }

  private syncBlinkUi(): void {
    const hasBlinkSource = Boolean(this.opts?.onBlinkStep);
    const active = this.blinkCtrl?.isActive() ?? false;
    const frameIdx = this.blinkCtrl?.getFrameIndex() ?? 0;
    const frameLetter = String.fromCharCode(65 + (frameIdx % 26));
    if (this.blinkBtnEl) {
      this.blinkBtnEl.style.display = hasBlinkSource ? '' : 'none';
      this.blinkBtnEl.classList.toggle('blinking', active);
      this.blinkBtnEl.setAttribute('aria-pressed', String(active));
      this.blinkBtnEl.textContent = active ? `Blink ${frameLetter}` : 'Blink';
    }
    if (this.blinkRateSelectEl) {
      this.blinkRateSelectEl.style.display = hasBlinkSource && active ? '' : 'none';
    }
    if (this.blinkMatchBtnEl) {
      this.blinkMatchBtnEl.style.display = hasBlinkSource && active ? '' : 'none';
      this.blinkMatchBtnEl.setAttribute('aria-pressed', String(this.matchFrameScale));
      this.blinkMatchBtnEl.classList.toggle('active', this.matchFrameScale);
    }
  }

  /** DS9 Frame Match: whether blink frames share frame A's scale limits. */
  isFrameScaleMatched(): boolean {
    return this.matchFrameScale;
  }

  setFrameScaleMatched(enabled: boolean, silent = false): void {
    const next = Boolean(enabled);
    if (next === this.matchFrameScale) return;
    this.matchFrameScale = next;
    this.syncBlinkUi();
    if (!silent) this.opts.onRedraw();
  }

  getRegions(): readonly Region2D[] {
    return this.regions;
  }

  getLastPv(): PvSlicePayload | null {
    return this.lastPv;
  }

  getStretchCacheKey(): string {
    return `${this.stretch}|${this.contrast.toFixed(2)}|${this.bias.toFixed(2)}`;
  }

  setStretch(mode: InspectorStretchMode, silent = false): void {
    this.stretch = mode;
    this.stretchSelectEl.value = mode;
    if (!silent) this.opts.onRedraw();
  }

  /** Reset stretch mode, contrast (1.0), and bias (0.5) to defaults. */
  resetStretchControls(mode: InspectorStretchMode = this.opts.initialStretch ?? 'asinh', silent = false): void {
    this.stretch = mode;
    this.contrast = 1.0;
    this.bias = 0.5;
    if (this.stretchSelectEl) this.stretchSelectEl.value = mode;
    if (this.contrastInputEl) this.contrastInputEl.value = '1.0';
    if (this.contrastValEl) this.contrastValEl.textContent = '1.00';
    if (this.biasInputEl) this.biasInputEl.value = '0.50';
    if (this.biasValEl) this.biasValEl.textContent = '0.50';
    if (!silent) this.opts.onRedraw();
  }

  /**
   * Gate tools from the 2D Maps rule table (lib/mapSpectraRules.ts): region tools, PV slit, contours, Blink and
   * FITS export need a real map. An active tool that no longer applies falls back to the cursor.
   */
  applyControlRules(rules: Record<string, string | null>): void {
    this.ruleReasons = rules;
    this.toolbarEl.querySelectorAll<HTMLButtonElement>('[data-obs2d-tool]').forEach((btn) => {
      const tool = btn.dataset.obs2dTool;
      if (tool !== 'cursor') gateControl(btn, tool === 'slit' ? rules.pvSlit : rules.regionTools);
    });
    gateControl(this.contoursBtnEl, rules.regionTools);
    gateControl(this.freezeBtnEl, rules.regionTools);
    gateControl(this.blinkBtnEl, rules.blink);
    gateControl(this.toolbarEl.querySelector<HTMLElement>('[data-obs2d-export-fits]'), rules.export);
    if (this.toolReason(this.tool)) this.setTool('cursor');
    if (rules.blink && this.blinkCtrl?.isActive()) this.setBlink(false);
  }

  private toolReason(tool: InspectorToolMode): string | null {
    if (tool === 'cursor') return null;
    return (tool === 'slit' ? this.ruleReasons.pvSlit : this.ruleReasons.regionTools) ?? null;
  }

  setTool(next: InspectorToolMode): void {
    if (this.tool === next || this.toolReason(next)) return;
    this.tool = next;
    this.draftRegion = null;
    this.polyDraftVerts = [];
    this.syncToolbarButtons();
    this.opts.onToolChange?.(next);
    this.opts.onRedraw();
  }

  setWcsGrid(enabled: boolean): void {
    this.showWcsGrid = enabled;
    this.syncToolbarButtons();
    this.opts.onRedraw();
  }

  getWcsProjection(): WcsProjection {
    if (this.wcsProjectionOverride) return this.wcsProjectionOverride;
    const activeWcs = this.opts.getActiveMap()?.wcs;
    return activeWcs ? activeWcs.projection : this.wcsProjection;
  }

  setWcsProjection(proj: WcsProjection): void {
    this.wcsProjection = proj;
    this.wcsProjectionOverride = proj;
    if (this.wcsProjSelectEl) this.wcsProjSelectEl.value = proj;
    this.redrawProfiler();
    this.opts.onRedraw();
  }

  getLastPhotometry(): AperturePhotometryResult | null {
    return this.lastPhotometry;
  }

  /** Null for a map with no sky position: a simulated map has none, and none is made up for it. */
  resolveMapWcs(map: Map2DDescriptor): WcsParams | null {
    if (map.wcs) {
      const projection = this.wcsProjectionOverride ?? map.wcs.projection;
      return { ...map.wcs, projection };
    }
    const { raDeg, decDeg } = map;
    if (typeof raDeg !== 'number' || !Number.isFinite(raDeg) || typeof decDeg !== 'number' || !Number.isFinite(decDeg)) return null;
    const halfKpc =
      Number.isFinite(map.halfExtentKpc) && map.halfExtentKpc > 0 ? Math.max(1e-3, map.halfExtentKpc) : 1;
    const kpcPerArcsec = planck18KpcPerArcsec(map.redshift, map.distanceMpc ?? 20);
    const halfArcsec = halfKpc / Math.max(1e-6, kpcPerArcsec);
    return buildTangentWcs({
      width: Number.isFinite(map.width) && map.width > 0 ? map.width : 1,
      height: Number.isFinite(map.height) && map.height > 0 ? map.height : 1,
      raDeg,
      decDeg,
      halfExtentArcsec: halfArcsec,
      projection: this.wcsProjectionOverride ?? this.wcsProjection,
    });
  }

  private clearRegionStats(metaText?: string | string[]): void {
    this.statsReqSeq++;
    this.statsAbort?.abort();
    this.statsAbort = null;
    this.lastStats = null;
    if (metaText !== undefined && this.statsMetaEl) {
      setInlineParts(this.statsMetaEl, typeof metaText === 'string' ? [metaText] : metaText);
    }
  }

  private computeActivePhotometry(map: Map2DDescriptor | null, region: Region2D | null): AperturePhotometryResult | null {
    if (!map || !hasPhotometry(map) || !region || !Number.isFinite(map.width) || !Number.isFinite(map.height) || map.width <= 0 || map.height <= 0) {
      return null;
    }
    if (region.kind === 'circle') {
      if (!Number.isFinite(region.cx) || !Number.isFinite(region.cy) || !Number.isFinite(region.r) || region.r <= 0) {
        return null;
      }
      return computeAperturePhotometry(map.values, map.width, map.height, {
        cx: region.cx - 0.5,
        cy: region.cy - 0.5,
        r: region.r,
      });
    }
    if (region.kind === 'annulus') {
      if (
        !Number.isFinite(region.cx) ||
        !Number.isFinite(region.cy) ||
        !Number.isFinite(region.r_inner) ||
        !Number.isFinite(region.r_outer) ||
        region.r_inner < 0 ||
        region.r_outer <= region.r_inner
      ) {
        return null;
      }
      return computeAperturePhotometry(
        map.values,
        map.width,
        map.height,
        {
          cx: region.cx - 0.5,
          cy: region.cy - 0.5,
          r: region.r_inner,
        },
        {
          rInner: region.r_inner,
          rOuter: region.r_outer,
        },
      );
    }
    return null;
  }

  toggleFreeze(): void {
    if (this.frozen) {
      this.frozen = false;
      this.frozenPix = null;
      this.frozenXProfile = null;
      this.frozenYProfile = null;
      uisfx.play('toggle-off');
    } else {
      // The F shortcut must refuse what the disabled Freeze button refuses (no real map).
      const map = this.ruleReasons.regionTools ? null : this.opts.getActiveMap();
      if (map) {
        const target = this.hoverPix ?? {
          ix: Math.floor(map.width * 0.5),
          iy: Math.floor(map.height * 0.5),
          nx: 0.5,
          ny: 0.5,
        };
        this.frozenPix = { ...target };
        const { xProf, yProf } = this.sampleCrossSections(map, target.ix, target.iy);
        this.frozenXProfile = xProf.slice();
        this.frozenYProfile = yProf.slice();
      }
      this.frozen = true;
      uisfx.play('toggle-on');
    }
    this.syncToolbarButtons();
    this.syncDrawerAuto();
    this.redrawProfiler();
    this.opts.onRedraw();
  }

  private ensureHistory(): ApertureHistory {
    if (!this.apertureHistory) {
      this.apertureHistory = new ApertureHistory();
    }
    return this.apertureHistory;
  }

  private isCanvasFocusedForShortcut(target: HTMLElement | null): boolean {
    const activeEl = typeof document !== 'undefined' ? (document.activeElement as HTMLElement | null) : null;
    if (this.attachedCanvasEl) {
      if (target === this.attachedCanvasEl || activeEl === this.attachedCanvasEl) {
        return true;
      }
      const stage = this.attachedCanvasEl.closest<HTMLElement>('.cgs-fits-workspace, [data-slot="canvas-stage"]');
      if (stage && ((target && stage.contains(target)) || (activeEl && stage.contains(activeEl)))) {
        return true;
      }
    }
    if (this.toolbarEl && ((target && this.toolbarEl.contains(target)) || (activeEl && this.toolbarEl.contains(activeEl)))) {
      return true;
    }
    return false;
  }

  private syncRegionHistoryUi(): void {
    const hist = this.ensureHistory();
    const canUndo = hist.canUndo;
    const canRedo = hist.canRedo;
    const count = this.regions.length;
    if (this.undoBtnEl) {
      this.undoBtnEl.disabled = !canUndo;
      this.undoBtnEl.setAttribute('aria-disabled', String(!canUndo));
      setElementCursor(this.undoBtnEl, canUndo ? 'pointer' : 'not-allowed');
    }
    if (this.redoBtnEl) {
      this.redoBtnEl.disabled = !canRedo;
      this.redoBtnEl.setAttribute('aria-disabled', String(!canRedo));
      setElementCursor(this.redoBtnEl, canRedo ? 'pointer' : 'not-allowed');
    }
    if (this.clearBtnEl) {
      this.clearBtnEl.disabled = count === 0;
      this.clearBtnEl.setAttribute('aria-disabled', String(count === 0));
      setElementCursor(this.clearBtnEl, count > 0 ? 'pointer' : 'not-allowed');
      this.clearBtnEl.setAttribute('aria-label', count > 0 ? `Clear ${count} drawn 2D regions` : 'Clear drawn 2D regions');
    }
    if (this.clearCountEl) {
      this.clearCountEl.textContent = count > 0 ? `(${count})` : '';
    }
    this.syncDrawerAuto();
  }

  private applyHistorySnapshot(snap: ApertureSnapshot): void {
    this.cancelActivePointerEdit?.();
    this.regions = cloneRegions(snap.regions);
    this.activeRegionIdx = snap.activeIndex;
    this.draftRegion = null;
    this.polyDraftVerts = [];
    const activeMap = this.opts.getActiveMap();
    const active = this.activeRegionIdx >= 0 ? this.regions[this.activeRegionIdx] ?? null : null;
    if (active) {
      this.lastPhotometry = this.computeActivePhotometry(activeMap, active);
      if (active.kind === 'ellipse') {
        this.clearRegionStats(['ELLIPSE', 'Region stats unavailable']);
      } else {
        this.clearRegionStats();
      }
      this.renderStatsPanel();
      if (active.kind !== 'ellipse') {
        void this.fetchRegionStats(active);
      }
      if (active.kind === 'slit' && this.opts.enablePvSlit) {
        void this.fetchPvSlice(active);
      } else if (this.hasActiveOrPendingPv()) {
        this.clearPvState({ hidePanel: true });
      }
    } else {
      this.clearRegionStats('Select Circle / Box / Annulus / Poly');
      this.lastPhotometry = null;
      if (this.hasActiveOrPendingPv()) {
        this.clearPvState({ hidePanel: true });
      }
      this.renderStatsPanel();
    }
    this.syncRegionHistoryUi();
    this.opts.onRedraw();
  }

  getActiveRegionIndex(): number {
    return this.activeRegionIdx;
  }

  setActiveRegionIndex(idx: number): void {
    const nextIdx = idx >= 0 && idx < this.regions.length ? idx : -1;
    if (nextIdx === this.activeRegionIdx) return;
    this.activeRegionIdx = nextIdx;
    const active = nextIdx >= 0 ? this.regions[nextIdx] : null;
    this.lastPhotometry = this.computeActivePhotometry(this.opts.getActiveMap(), active);
    this.renderStatsPanel();
    this.opts.onRedraw();
  }

  canUndoRegions(): boolean {
    return this.ensureHistory().canUndo;
  }

  canRedoRegions(): boolean {
    return this.ensureHistory().canRedo;
  }

  isInteractingWithRegion(): boolean {
    return this.interactingWithRegion;
  }

  undoRegion(): boolean {
    const snap = this.ensureHistory().undo();
    if (!snap) return false;
    uisfx.play('click');
    this.applyHistorySnapshot(snap);
    return true;
  }

  redoRegion(): boolean {
    const snap = this.ensureHistory().redo();
    if (!snap) return false;
    uisfx.play('click');
    this.applyHistorySnapshot(snap);
    return true;
  }

  deleteActiveRegion(): boolean {
    if (this.activeRegionIdx < 0 || this.activeRegionIdx >= this.regions.length) {
      return false;
    }
    const snap = this.ensureHistory().deleteAt(this.activeRegionIdx);
    if (!snap) return false;
    uisfx.play('click');
    this.applyHistorySnapshot(snap);
    return true;
  }

  /** Programmatically add a region (useful for DS9 import, demos, or QA automation). */
  addRegion(region: Region2D): void {
    this.regions.push(region);
    this.activeRegionIdx = this.regions.length - 1;
    this.ensureHistory().commit(this.regions, this.activeRegionIdx);
    this.lastPhotometry = this.computeActivePhotometry(this.opts.getActiveMap(), region);
    if (region.kind === 'ellipse') {
      this.clearRegionStats(['ELLIPSE', 'Region stats unavailable']);
    } else {
      this.clearRegionStats();
    }
    this.syncRegionHistoryUi();
    this.renderStatsPanel();
    this.opts.onRedraw();
    if (region.kind !== 'ellipse') {
      void this.fetchRegionStats(region);
    }
    if (region.kind === 'slit' && this.opts.enablePvSlit) {
      void this.fetchPvSlice(region);
    }
  }

  private clearPvCanvas(): void {
    const canvas = this.pvCanvas;
    if (canvas && typeof canvas.getContext === 'function') {
      const ctx = canvas.getContext('2d');
      if (ctx && typeof ctx.clearRect === 'function') {
        ctx.setTransform?.(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, canvas.width || 0, canvas.height || 0);
      }
    }
    if (this.pvRasterBuf) {
      this.pvRasterBuf.cacheKey = '';
    }
    this.pvRasterValuesRef = null;
    this.pvRasterVelRef = null;
  }

  private hasActiveOrPendingPv(): boolean {
    return Boolean(
      this.lastPv !== null ||
        this.pvAbort !== null ||
        this.pvRafId != null ||
        this.pvPanelEl?.classList?.contains('visible'),
    );
  }

  private clearPvState(opts?: { hidePanel?: boolean; metaText?: string }): void {
    this.pvReqSeq = (this.pvReqSeq ?? 0) + 1;
    this.pvAbort?.abort();
    this.pvAbort = null;
    if (this.pvRafId != null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.pvRafId);
    }
    this.pvRafId = null;
    this.lastPv = null;
    this.lastPvCubeName = '';
    this.lastPvUnit = '';
    this.setPvSkeletonVisible(false);
    this.clearPvCanvas();
    if (opts?.hidePanel !== false) {
      this.pvPanelEl?.classList?.remove('visible');
    }
    if (opts?.metaText !== undefined && this.pvMetaEl) {
      this.pvMetaEl.textContent = opts.metaText;
    }
    this.opts?.onPvChange?.(null);
  }

  clearRegions(): void {
    this.cancelActivePointerEdit?.();
    const hadRegions = this.regions.length > 0;
    this.regions = [];
    this.activeRegionIdx = -1;
    this.draftRegion = null;
    this.polyDraftVerts = [];
    if (hadRegions) {
      this.ensureHistory().commit([], -1);
    }
    this.clearRegionStats('Select Circle / Box / Annulus / Poly');
    this.lastPhotometry = null;
    this.clearPvState({ hidePanel: true });
    this.syncRegionHistoryUi();
    this.renderStatsPanel();
    this.opts.onRedraw();
  }

  /** Pixel grid the regions are stored on. */
  private regionGrid: MapGrid | null = null;

  /** Moves the regions, and their undo history, onto a new map's pixels: they keep their place and size in kpc. */
  private moveRegionsTo(map: Map2DDescriptor | null): void {
    const next = map && gridOf(map);
    if (!next) return;
    const to = this.regionGrid && gridChange(this.regionGrid, next);
    this.regionGrid = next;
    if (!to) return;
    this.cancelActivePointerEdit?.();
    this.regions = this.regions.map(to);
    this.apertureHistory?.mapRegions(to);
  }

  /** Notify inspector when the underlying map changes (e.g., new band/source/slab). */
  onMapDataUpdated(): void {
    const activeMap = this.opts.getActiveMap();
    this.moveRegionsTo(activeMap);
    if (activeMap) gateControl(this.wcsBtnEl, this.resolveMapWcs(activeMap) ? null : 'This map has no sky position');
    if (activeMap?.wcs && activeMap.wcs !== this.lastExplicitWcs) {
      this.lastExplicitWcs = activeMap.wcs;
      this.wcsProjectionOverride = null;
      this.wcsProjection = activeMap.wcs.projection;
      if (this.wcsProjSelectEl) this.wcsProjSelectEl.value = this.wcsProjection;
    } else if (!activeMap?.wcs) {
      this.lastExplicitWcs = null;
    }
    this.redrawProfiler();
    if (this.showContours) {
      void this.fetchContours();
    }
    if (this.activeRegionIdx >= 0 && this.regions[this.activeRegionIdx]) {
      const active = this.regions[this.activeRegionIdx];
      this.lastPhotometry = this.computeActivePhotometry(activeMap, active);
      if (active.kind === 'ellipse') {
        this.clearRegionStats(['ELLIPSE', 'Region stats unavailable']);
      } else {
        this.clearRegionStats();
      }
      this.renderStatsPanel();
      if (active.kind !== 'ellipse') {
        void this.fetchRegionStats(active);
      }
      if (active.kind === 'slit' && this.opts.enablePvSlit) {
        void this.fetchPvSlice(active);
      } else if (this.hasActiveOrPendingPv()) {
        this.clearPvState({ hidePanel: true });
      }
    } else {
      this.clearRegionStats('Select Circle / Box / Annulus / Poly');
      this.lastPhotometry = null;
      if (this.hasActiveOrPendingPv()) {
        this.clearPvState({ hidePanel: true });
      }
      this.renderStatsPanel();
    }
  }

  redrawInspectorCanvases(): void {
    this.redrawProfiler();
    this.renderStatsPanel();
    if (this.lastPv) {
      this.drawPvDiagram();
    }
  }

  /** Update live cursor hover position from normalized `[0, 1]` canvas coordinates. */
  setHoverNorm(norm: { nx: number; ny: number } | null): void {
    if (this.destroyed) return;
    const map = this.opts.getActiveMap();
    if (
      !norm ||
      !map ||
      !Number.isFinite(norm.nx) ||
      !Number.isFinite(norm.ny) ||
      !Number.isFinite(map.width) ||
      !Number.isFinite(map.height) ||
      map.width <= 0 ||
      map.height <= 0
    ) {
      this.hoverPix = null;
      this.redrawProfiler();
      return;
    }
    const nx = Math.max(0, Math.min(1, norm.nx));
    const ny = Math.max(0, Math.min(1, norm.ny));
    const ix = Math.max(0, Math.min(map.width - 1, Math.floor(nx * map.width)));
    const iy = map.yUp
      ? Math.max(0, Math.min(map.height - 1, Math.floor((1 - ny) * map.height)))
      : Math.max(0, Math.min(map.height - 1, Math.floor(ny * map.height)));
    this.hoverPix = { ix, iy, nx, ny };
    this.redrawProfiler();
  }

  /**
   * Attach pointer handlers to a 2D map canvas so users can hover-profile at 60 FPS
   * and draw Circle / Annulus / Box / Polygon / PV Slit regions directly on the map.
   */
  attachCanvas(
    canvas: HTMLCanvasElement,
    getMapRect: (cssW: number, cssH: number) => MapRect,
    onCursorClick?: (norm: { nx: number; ny: number }) => void,
    onCanvasFocus?: () => void,
    getViewMapRect?: (cssW: number, cssH: number) => MapRect,
  ): () => void {
    let dragging = false;
    let startPix: [number, number] | null = null;
    let editDrag: {
      index: number;
      mode: ApertureHitMode;
      startPix: [number, number];
      originRegion: Region2D;
      moved: boolean;
    } | null = null;
    this.attachedCanvasEl = canvas;
    let inspectorCursorOverride: CursorToken | null = null;
    let hostCursorBeforeOverride: CursorToken | null = null;
    const applyInspectorCursor = (token: CursorToken) => {
      if (inspectorCursorOverride === null) {
        hostCursorBeforeOverride = (canvas.dataset.cursor as CursorToken | undefined) ?? null;
      }
      inspectorCursorOverride = token;
      setElementCursor(canvas, token);
    };
    const clearInspectorCursor = () => {
      if (inspectorCursorOverride === null) return;
      if (canvas.dataset.cursor === inspectorCursorOverride) {
        setElementCursor(canvas, hostCursorBeforeOverride);
      }
      inspectorCursorOverride = null;
      hostCursorBeforeOverride = null;
    };
    if (!canvas.dataset.cursor) {
      setElementCursor(canvas, 'crosshair');
    }

    const toNormAndPix = (
      ev: MouseEvent,
      clampToBounds = false,
    ): { nx: number; ny: number; px: number; py: number; hitTolPx: number } | null => {
      const map = this.opts.getActiveMap();
      if (!map || !Number.isFinite(map.width) || !Number.isFinite(map.height) || map.width <= 0 || map.height <= 0) {
        return null;
      }
      const rect = canvas.getBoundingClientRect();
      if (!Number.isFinite(rect.width) || !Number.isFinite(rect.height) || rect.width <= 0 || rect.height <= 0) {
        return null;
      }
      const mx = ev.clientX - rect.left;
      const my = ev.clientY - rect.top;
      if (!Number.isFinite(mx) || !Number.isFinite(my)) return null;
      const clip = getMapRect(rect.width, rect.height);
      if (!Number.isFinite(clip.w) || !Number.isFinite(clip.h) || clip.w <= 0 || clip.h <= 0) return null;
      if (!clampToBounds && (mx < clip.x || mx > clip.x + clip.w || my < clip.y || my > clip.y + clip.h)) return null;
      const view = getViewMapRect ? getViewMapRect(rect.width, rect.height) : clip;
      if (!Number.isFinite(view.w) || !Number.isFinite(view.h) || view.w <= 0 || view.h <= 0) return null;
      const nx = Math.max(0, Math.min(1, (mx - view.x) / Math.max(1e-9, view.w)));
      const ny = Math.max(0, Math.min(1, (my - view.y) / Math.max(1e-9, view.h)));
      const px = nx * map.width;
      const py = map.yUp ? (1 - ny) * map.height : ny * map.height;
      const hitTolPx = Math.max(2.0, (8 / Math.max(1e-6, view.w)) * map.width);
      return { nx, ny, px, py, hitTolPx };
    };

    const safeSetPointerCapture = (pointerId: number): void => {
      try {
        canvas.setPointerCapture?.(pointerId);
      } catch {
        // ignore detached/synthetic pointer capture errors
      }
    };
    const safeReleasePointerCapture = (pointerId: number): void => {
      try {
        if (canvas.hasPointerCapture?.(pointerId)) {
          canvas.releasePointerCapture?.(pointerId);
        }
      } catch {
        // ignore detached/synthetic pointer release errors
      }
    };

    const applyEditDragPosition = (
      drag: NonNullable<typeof editDrag>,
      px: number,
      py: number,
      map: Map2DDescriptor,
    ): Region2D => {
      const bounds = { width: map.width, height: map.height };
      const next =
        drag.mode === 'move'
          ? translateRegion(drag.originRegion, px - drag.startPix[0], py - drag.startPix[1], bounds)
          : resizeRegion(drag.originRegion, drag.mode, px, py, bounds);
      if (drag.index >= 0 && drag.index < this.regions.length) {
        this.regions[drag.index] = next;
      }
      return next;
    };

    const onPointerDown = (ev: PointerEvent) => {
      if (this.destroyed || ev.button !== 0) return;
      onCanvasFocus?.();
      const pt = toNormAndPix(ev, false);
      if (!pt) return;

      if (this.tool === 'cursor') {
        const hit = hitTestApertureRegions(this.regions, pt.px, pt.py, pt.hitTolPx, this.activeRegionIdx);
        if (hit && this.regions[hit.index]) {
          ev.preventDefault();
          this.activeRegionIdx = hit.index;
          editDrag = {
            index: hit.index,
            mode: hit.mode,
            startPix: [pt.px, pt.py],
            originRegion: cloneRegion(this.regions[hit.index]),
            moved: false,
          };
          this.interactingWithRegion = true;
          safeSetPointerCapture(ev.pointerId);
          applyInspectorCursor(hit.mode === 'move' ? 'grabbing' : 'ew-resize');
          const map = this.opts.getActiveMap();
          this.lastPhotometry = this.computeActivePhotometry(map, this.regions[hit.index]);
          this.opts.onRedraw();
          return;
        }
        onCursorClick?.({ nx: pt.nx, ny: pt.ny });
        return;
      }

      ev.preventDefault();
      if (this.tool === 'polygon') {
        if (this.polyDraftVerts.length >= 3) {
          const [fx, fy] = this.polyDraftVerts[0];
          if (Math.hypot(pt.px - fx, pt.py - fy) < 4.5) {
            this.commitPolygonDraft();
            return;
          }
        }
        this.polyDraftVerts.push([pt.px, pt.py]);
        this.draftRegion = { kind: 'polygon', vertices: [...this.polyDraftVerts] };
        uisfx.play('click');
        this.opts.onRedraw();
        return;
      }

      dragging = true;
      this.interactingWithRegion = true;
      startPix = [pt.px, pt.py];
      safeSetPointerCapture(ev.pointerId);
      this.draftRegion = this.buildDragRegion(startPix, [pt.px, pt.py]);
      this.opts.onRedraw();
    };

    let pendingMoveEv: PointerEvent | null = null;
    const moveScheduler = createRafScheduler(() => {
      if (this.destroyed) return;
      const ev = pendingMoveEv;
      pendingMoveEv = null;
      if (!ev) return;
      const pt = toNormAndPix(ev, dragging || editDrag !== null);
      if (pt) {
        this.setHoverNorm({ nx: pt.nx, ny: pt.ny });
      }
      if (editDrag && pt) {
        const map = this.opts.getActiveMap();
        if (map) {
          const updated = applyEditDragPosition(editDrag, pt.px, pt.py, map);
          editDrag.moved = true;
          this.lastPhotometry = this.computeActivePhotometry(map, updated);
          this.opts.onRedraw();
        }
      } else if (dragging && startPix && pt) {
        this.draftRegion = this.buildDragRegion(startPix, [pt.px, pt.py]);
        this.opts.onRedraw();
      } else if (this.tool === 'polygon' && this.polyDraftVerts.length > 0 && pt) {
        this.draftRegion = { kind: 'polygon', vertices: [...this.polyDraftVerts, [pt.px, pt.py]] };
        this.opts.onRedraw();
      } else if (this.tool === 'cursor' && pt && this.regions.length > 0) {
        const hoverHit = hitTestApertureRegions(this.regions, pt.px, pt.py, pt.hitTolPx, this.activeRegionIdx);
        if (hoverHit) {
          applyInspectorCursor(hoverHit.mode === 'move' ? 'grab' : 'ew-resize');
        } else {
          clearInspectorCursor();
        }
      } else if (this.tool !== 'cursor' && pt) {
        applyInspectorCursor('crosshair');
      } else {
        clearInspectorCursor();
      }
    });

    const onPointerMove = (ev: PointerEvent) => {
      pendingMoveEv = ev;
      moveScheduler.schedule();
    };

    const cancelEditSession = () => {
      moveScheduler.cancel();
      pendingMoveEv = null;
      editDrag = null;
      dragging = false;
      startPix = null;
      this.interactingWithRegion = false;
      clearInspectorCursor();
    };
    this.cancelActivePointerEdit = cancelEditSession;

    const finishDrag = (ev: PointerEvent) => {
      moveScheduler.cancel();
      pendingMoveEv = null;
      safeReleasePointerCapture(ev.pointerId);
      if (this.destroyed) {
        editDrag = null;
        dragging = false;
        startPix = null;
        this.interactingWithRegion = false;
        clearInspectorCursor();
        return;
      }
      if (editDrag) {
        const drag = editDrag;
        editDrag = null;
        this.interactingWithRegion = false;
        clearInspectorCursor();
        const map = this.opts.getActiveMap();
        const pt = toNormAndPix(ev, true);
        if (ev.type === 'pointerup' && pt && map) {
          const pointerDelta = Math.hypot(pt.px - drag.startPix[0], pt.py - drag.startPix[1]);
          if (drag.moved || pointerDelta >= 0.5) {
            applyEditDragPosition(drag, pt.px, pt.py, map);
          }
        } else if (ev.type === 'pointercancel' && drag.index >= 0 && drag.index < this.regions.length) {
          this.regions[drag.index] = drag.originRegion;
        }
        const active = this.regions[drag.index] ?? null;
        if (ev.type === 'pointerup') {
          const committed = this.ensureHistory().commit(this.regions, this.activeRegionIdx);
          if (committed) {
            uisfx.play('select');
          }
        }
        this.lastPhotometry = this.computeActivePhotometry(map, active);
        if (active && active.kind === 'ellipse') {
          this.clearRegionStats(['ELLIPSE', 'Region stats unavailable']);
        } else {
          this.clearRegionStats();
        }
        this.syncRegionHistoryUi();
        this.renderStatsPanel();
        this.opts.onRedraw();
        if (active && active.kind !== 'ellipse') {
          void this.fetchRegionStats(active);
        }
        if (active && active.kind === 'slit' && this.opts.enablePvSlit) {
          void this.fetchPvSlice(active);
        } else if (this.hasActiveOrPendingPv()) {
          this.clearPvState({ hidePanel: true });
        }
        return;
      }
      if (!dragging || !startPix) return;
      dragging = false;
      this.interactingWithRegion = false;
      const pt = toNormAndPix(ev, true);
      const endPix: [number, number] = pt ? [pt.px, pt.py] : startPix;
      const dist = Math.hypot(endPix[0] - startPix[0], endPix[1] - startPix[1]);
      const finalReg =
        dist >= 2.0 ? this.buildDragRegion(startPix, endPix) : this.buildDefaultClickRegion(startPix);
      startPix = null;
      this.draftRegion = null;
      if (finalReg) {
        uisfx.play('select');
        this.addRegion(finalReg);
      } else {
        this.opts.onRedraw();
      }
    };

    const onPointerLeave = () => {
      moveScheduler.cancel();
      pendingMoveEv = null;
      if (!dragging && !editDrag) {
        this.hoverPix = null;
        this.redrawProfiler();
      }
    };

    const onDblClick = (ev: MouseEvent) => {
      if (this.tool === 'polygon' && this.polyDraftVerts.length >= 3) {
        ev.preventDefault();
        this.commitPolygonDraft();
      }
    };

    canvas.addEventListener('pointerdown', onPointerDown);
    canvas.addEventListener('pointermove', onPointerMove);
    canvas.addEventListener('pointerup', finishDrag);
    canvas.addEventListener('pointercancel', finishDrag);
    canvas.addEventListener('pointerleave', onPointerLeave);
    canvas.addEventListener('dblclick', onDblClick);

    return () => {
      cancelEditSession();
      if (this.cancelActivePointerEdit === cancelEditSession) {
        this.cancelActivePointerEdit = null;
      }
      if (this.attachedCanvasEl === canvas) {
        this.attachedCanvasEl = null;
      }
      canvas.removeEventListener('pointerdown', onPointerDown);
      canvas.removeEventListener('pointermove', onPointerMove);
      canvas.removeEventListener('pointerup', finishDrag);
      canvas.removeEventListener('pointercancel', finishDrag);
      canvas.removeEventListener('pointerleave', onPointerLeave);
      canvas.removeEventListener('dblclick', onDblClick);
    };
  }

  /** Draw WCS coordinate grid, Planck18 scalebar, N/E compass, frozen/live cursor, and regions onto any map canvas. */
  drawMapOverlays(
    ctx: CanvasRenderingContext2D,
    mapRect: MapRect,
    map: Map2DDescriptor,
    clipRect?: MapRect,
  ): void {
    const { x, y, w, h } = mapRect;
    if (
      !Number.isFinite(x) ||
      !Number.isFinite(y) ||
      !Number.isFinite(w) ||
      !Number.isFinite(h) ||
      w <= 0 ||
      h <= 0 ||
      !Number.isFinite(map.width) ||
      !Number.isFinite(map.height) ||
      map.width <= 0 ||
      map.height <= 0
    ) {
      return;
    }
    const clip = clipRect ?? mapRect;
    if (
      !Number.isFinite(clip.x) ||
      !Number.isFinite(clip.y) ||
      !Number.isFinite(clip.w) ||
      !Number.isFinite(clip.h) ||
      clip.w <= 0 ||
      clip.h <= 0
    ) {
      return;
    }
    const isLight = store.get().theme === 'light';

    ctx.save();
    ctx.beginPath();
    ctx.rect(clip.x, clip.y, clip.w, clip.h);
    ctx.clip();

    const isBlinking = this.blinkCtrl?.isActive() ?? false;
    const blinkFrame = this.blinkCtrl?.getFrameIndex() ?? 0;

    if (this.showWcsGrid) {
      this.drawWcsGridOverlay(ctx, mapRect, map);
    }

    if (this.showContours && this.contourLevels.length > 0) {
      this.drawContourOverlay(ctx, mapRect, map, isLight);
    }

    // Frozen reference crosshair in gold
    if (this.frozen && this.frozenPix) {
      const fx = x + this.frozenPix.nx * w;
      const fy = y + this.frozenPix.ny * h;
      ctx.save();
      ctx.strokeStyle = 'rgba(245, 184, 65, 0.85)';
      ctx.setLineDash([4, 3]);
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      ctx.moveTo(clip.x, fy);
      ctx.lineTo(clip.x + clip.w, fy);
      ctx.moveTo(fx, clip.y);
      ctx.lineTo(fx, clip.y + clip.h);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = '#f5b841';
      ctx.font = `700 9px ${UI_MONO}`;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'bottom';
      ctx.fillText('F', fx + 3, fy - 2);
      ctx.restore();
    }

    // Draw saved regions + draft region
    const toCanvas = (px: number, py: number): [number, number] => {
      const cx = x + (px / Math.max(1, map.width)) * w;
      const cy = map.yUp
        ? y + (1 - py / Math.max(1, map.height)) * h
        : y + (py / Math.max(1, map.height)) * h;
      return [cx, cy];
    };
    const scaleX = w / Math.max(1, map.width);
    const scaleY = h / Math.max(1, map.height);

    const grid = gridOf(map);
    const toShown = grid && this.regionGrid ? gridChange(this.regionGrid, grid) : null;
    this.regions.forEach((stored, idx) => {
      const reg = toShown ? toShown(stored) : stored;
      const isActive = idx === this.activeRegionIdx;
      const strokeColor = reg.exclude ? '#f87171' : isActive ? '#34d399' : '#60a5fa';
      this.strokeRegion(ctx, reg, toCanvas, scaleX, scaleY, strokeColor, Boolean(reg.exclude), isLight);
      if (isActive && (reg.kind === 'circle' || reg.kind === 'annulus')) {
        const phot = (toShown ? null : this.lastPhotometry) ?? this.computeActivePhotometry(map, reg);
        if (phot) {
          this.drawAperturePhotometryOverlay(ctx, clip, reg, phot, toCanvas, scaleX, scaleY, isLight);
        }
      }
    });
    if (this.draftRegion) {
      this.strokeRegion(ctx, this.draftRegion, toCanvas, scaleX, scaleY, '#f5b841', true, isLight);
    }

    if (isBlinking) {
      const frameLetter = String.fromCharCode(65 + (blinkFrame % 26));
      const badgeLabel = `BLINK FRAME ${frameLetter}`;
      ctx.save();
      ctx.font = `600 9px ${UI_MONO}`;
      const tw = ctx.measureText(badgeLabel).width;
      const bw = tw + 12;
      const bh = 16;
      const bx = clip.x + clip.w - bw - 8;
      const by = clip.y + (this.showWcsGrid ? 20 : 8);
      ctx.fillStyle = isLight ? 'rgba(255, 255, 255, 0.94)' : 'rgba(23, 23, 23, 0.88)';
      ctx.beginPath();
      ctx.roundRect(bx, by, bw, bh, 4);
      ctx.fill();
      ctx.strokeStyle = blinkFrame === 0 ? '#38bdf8' : '#f5b841';
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.fillStyle = isLight ? '#171717' : '#ececec';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(badgeLabel, bx + 6, by + bh * 0.5 + 0.5);
      ctx.restore();
    }

    ctx.restore();
  }

  private drawAperturePhotometryOverlay(
    ctx: CanvasRenderingContext2D,
    mapRect: MapRect,
    reg: Extract<Region2D, { kind: 'circle' | 'annulus' }>,
    phot: AperturePhotometryResult,
    toCanvas: (px: number, py: number) => [number, number],
    scaleX: number,
    scaleY: number,
    isLight: boolean,
  ): void {
    if (
      !Number.isFinite(reg.cx) ||
      !Number.isFinite(reg.cy) ||
      !Number.isFinite(phot.skyInnerRadiusPx) ||
      !Number.isFinite(phot.skyOuterRadiusPx)
    ) {
      return;
    }
    const [cx, cy] = toCanvas(reg.cx, reg.cy);
    if (!Number.isFinite(cx) || !Number.isFinite(cy)) return;
    ctx.save();

    // For circular apertures, show subtle dashed sky-background annulus bounds
    if (reg.kind === 'circle') {
      ctx.strokeStyle = isLight ? 'rgba(3, 105, 161, 0.55)' : 'rgba(56, 189, 248, 0.45)';
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.ellipse(cx, cy, phot.skyInnerRadiusPx * scaleX, phot.skyInnerRadiusPx * scaleY, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.ellipse(cx, cy, phot.skyOuterRadiusPx * scaleX, phot.skyOuterRadiusPx * scaleY, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    const snrStr = Number.isFinite(phot.snr) ? `${phot.snr.toFixed(1)}σ` : '∞';
    const label = joinInlineParts([`Net ${fmtCompact(phot.netFlux, 2)}`, `Sky ${fmtCompact(phot.skyMedian, 2)}`, `SNR ${snrStr}`]);
    ctx.font = `600 8.5px ${UI_MONO}`;
    const tw = ctx.measureText(label).width;
    const padX = 5;
    const boxW = tw + padX * 2;
    const boxH = 15;
    const rOuterPx = (reg.kind === 'annulus' ? reg.r_outer : phot.skyOuterRadiusPx) * scaleY;
    const bottomReserve = this.showWcsGrid ? 36 : 4;
    const topReserve = this.showWcsGrid ? 18 : 4;
    const bx = Math.max(mapRect.x + 4, Math.min(mapRect.x + mapRect.w - boxW - 4, cx - boxW * 0.5));
    let by = cy + rOuterPx + 5;
    if (by + boxH > mapRect.y + mapRect.h - bottomReserve) {
      by = Math.max(mapRect.y + topReserve, cy - rOuterPx - boxH - 5);
    }

    ctx.fillStyle = isLight ? 'rgba(255, 255, 255, 0.94)' : 'rgba(23, 23, 23, 0.88)';
    ctx.beginPath();
    ctx.roundRect(bx, by, boxW, boxH, 4);
    ctx.fill();
    ctx.strokeStyle = isLight ? 'rgba(5, 150, 105, 0.6)' : 'rgba(52, 211, 153, 0.65)';
    ctx.lineWidth = 0.9;
    ctx.stroke();

    ctx.fillStyle = isLight ? '#171717' : '#ececec';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, bx + padX, by + boxH * 0.5 + 0.5);
    ctx.restore();
  }

  private drawWcsGridOverlay(
    ctx: CanvasRenderingContext2D,
    mapRect: MapRect,
    map: Map2DDescriptor,
  ): void {
    const { x, y, w, h } = mapRect;
    const isLight = store.get().theme === 'light';
    const halfKpc =
      Number.isFinite(map.halfExtentKpc) && map.halfExtentKpc > 0 ? Math.max(1e-3, map.halfExtentKpc) : 1;
    const kpcPerArcsec = planck18KpcPerArcsec(map.redshift, map.distanceMpc ?? 20);
    const wcs = this.resolveMapWcs(map);
    if (!wcs) return;
    const gridLines = computeWcsGridLines(wcs, map.width, map.height, 4);

    const toCanvas = (px0: number, py0: number): [number, number] => {
      const cx = x + ((px0 + 0.5) / Math.max(1, map.width)) * w;
      const cy = map.yUp
        ? y + (1 - (py0 + 0.5) / Math.max(1, map.height)) * h
        : y + ((py0 + 0.5) / Math.max(1, map.height)) * h;
      return [cx, cy];
    };

    ctx.save();
    ctx.strokeStyle = 'rgba(226, 232, 240, 0.36)';
    ctx.setLineDash([2, 3]);
    ctx.lineWidth = 0.9;

    const raBadges: Array<{ x: number; label: string }> = [];
    const decBadges: Array<{ y: number; label: string }> = [];

    for (const line of gridLines) {
      if (line.points.length < 2) continue;
      ctx.beginPath();
      let started = false;
      for (const [px0, py0] of line.points) {
        const [cx, cy] = toCanvas(px0, py0);
        if (!started) {
          ctx.moveTo(cx, cy);
          started = true;
        } else {
          ctx.lineTo(cx, cy);
        }
      }
      ctx.stroke();

      // Anchor label near the top edge for iso-RA and near the left edge for iso-Dec
      const midPt = line.points[Math.floor(line.points.length * 0.5)];
      const [mcx, mcy] = toCanvas(midPt[0], midPt[1]);
      if (line.axis === 'ra' && mcx >= x + 36 && mcx <= x + w - 42) {
        raBadges.push({ x: mcx, label: line.label });
      } else if (line.axis === 'dec' && mcy >= y + 20 && mcy <= y + h - 36) {
        decBadges.push({ y: mcy, label: line.label });
      }
    }
    ctx.setLineDash([]);

    // Sexagesimal RA / Dec tick badges inside top & left borders
    ctx.font = `600 8.5px ${UI_MONO}`;
    const drawBadgeText = (txt: string, tx: number, ty: number, align: CanvasTextAlign, base: CanvasTextBaseline) => {
      const m = ctx.measureText(txt);
      const padX = 2.5;
      const bx = align === 'center' ? tx - m.width * 0.5 - padX : align === 'right' ? tx - m.width - padX : tx - padX;
      const by = base === 'top' ? ty : base === 'middle' ? ty - 5.5 : ty - 11;
      ctx.fillStyle = isLight ? 'rgba(255, 255, 255, 0.92)' : 'rgba(23, 23, 23, 0.86)';
      ctx.fillRect(bx, by, m.width + padX * 2, 11);
      ctx.fillStyle = isLight ? '#171717' : '#ececec';
      ctx.textAlign = align;
      ctx.textBaseline = base;
      ctx.fillText(txt, tx, ty);
    };

    raBadges.sort((a, b) => a.x - b.x);
    let lastRaX = -Infinity;
    for (const b of raBadges) {
      if (b.x - lastRaX < 68) continue;
      drawBadgeText(b.label, b.x, y + 3, 'center', 'top');
      lastRaX = b.x;
    }

    decBadges.sort((a, b) => a.y - b.y);
    let lastDecY = -Infinity;
    for (const b of decBadges) {
      if (b.y - lastDecY < 20) continue;
      drawBadgeText(b.label, x + 3, b.y, 'left', 'middle');
      lastDecY = b.y;
    }

    // Crisp N / E astronomical compass derived from full WCS Jacobian in top-right corner
    const arm = 12;
    const compX = x + w - arm - 14;
    const compY = y + arm + 16;
    const compass = computeWcsCompassVectors(
      wcs,
      (map.width - 1) * 0.5,
      (map.height - 1) * 0.5,
      map.yUp,
    );
    const [nxU, nyU] = compass.north;
    const [exU, eyU] = compass.east;

    ctx.fillStyle = isLight ? 'rgba(255, 255, 255, 0.92)' : 'rgba(23, 23, 23, 0.86)';
    ctx.beginPath();
    ctx.roundRect(compX - arm - 10, compY - arm - 10, 2 * arm + 20, 2 * arm + 20, 4);
    ctx.fill();

    ctx.strokeStyle = isLight ? '#171717' : '#ececec';
    ctx.lineWidth = 1.3;
    ctx.beginPath();
    // North vector from WCS Jacobian
    ctx.moveTo(compX, compY);
    ctx.lineTo(compX + nxU * arm, compY + nyU * arm);
    // East vector from WCS Jacobian
    ctx.moveTo(compX, compY);
    ctx.lineTo(compX + exU * arm, compY + eyU * arm);
    ctx.stroke();

    ctx.fillStyle = isLight ? '#855505' : '#f2cf80';
    ctx.font = `700 8.5px ${UI_MONO}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('N', compX + nxU * (arm + 5.5), compY + nyU * (arm + 5.5));
    ctx.fillText('E', compX + exU * (arm + 5.5), compY + eyU * (arm + 5.5));

    // Dual physical + angular Planck18 scalebar in bottom-right corner (never collides with bottom-left kpc scalebar)
    const fovKpc = 2 * halfKpc;
    const targetKpc = fovKpc * 0.25;
    const mag = Math.pow(10, Math.floor(Math.log10(Math.max(1e-3, targetKpc))));
    const normStep = targetKpc / mag;
    const niceStep = normStep >= 5 ? 5 * mag : normStep >= 2 ? 2 * mag : mag;
    const maxWcsBoxW = Math.max(64, Math.floor(w * 0.42));
    const barPx = Math.max(24, Math.min(maxWcsBoxW - 12, (niceStep / fovKpc) * w));
    const barArcsec = niceStep / Math.max(1e-6, kpcPerArcsec);
    const label = joinInlineParts([`${niceStep >= 1 ? niceStep.toFixed(0) : niceStep.toFixed(1)} kpc`, formatAngularSpan(barArcsec)]);
    const zTag = map.redshift > 1e-4 ? `z=${map.redshift.toFixed(2)}` : `D=${(map.distanceMpc ?? 20).toFixed(0)}Mpc`;

    ctx.font = `600 8.5px ${UI_MONO}`;
    const txtW = Math.max(barPx, ctx.measureText(label).width, ctx.measureText(zTag).width);
    const boxW = Math.min(maxWcsBoxW, txtW + 10);
    const boxH = 26;
    const bx = x + w - boxW - 6;
    const by = y + h - boxH - 6;
    ctx.fillStyle = isLight ? 'rgba(255, 255, 255, 0.94)' : 'rgba(23, 23, 23, 0.88)';
    ctx.beginPath();
    ctx.roundRect(bx, by, boxW, boxH, 4);
    ctx.fill();
    ctx.strokeStyle = isLight ? 'rgba(23, 23, 23, 0.24)' : 'rgba(242, 207, 128, 0.45)';
    ctx.lineWidth = 0.8;
    ctx.stroke();

    const clampedBarPx = Math.min(barPx, Math.max(18, boxW - 10));
    const barX0 = bx + boxW - 5 - clampedBarPx;
    const barY = by + boxH - 5;
    ctx.strokeStyle = isLight ? '#855505' : '#f2cf80';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(barX0, barY);
    ctx.lineTo(barX0 + clampedBarPx, barY);
    ctx.moveTo(barX0, barY - 2.5);
    ctx.lineTo(barX0, barY + 2.5);
    ctx.moveTo(barX0 + clampedBarPx, barY - 2.5);
    ctx.lineTo(barX0 + clampedBarPx, barY + 2.5);
    ctx.stroke();

    ctx.fillStyle = isLight ? '#171717' : '#ececec';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'bottom';
    ctx.fillText(label, bx + boxW - 5, barY - 3, boxW - 10);
    ctx.fillStyle = isLight ? '#4b4b4b' : '#b4b4b4';
    ctx.font = `500 7.5px ${UI_MONO}`;
    ctx.textBaseline = 'top';
    ctx.fillText(`Planck18 ${zTag}`, bx + boxW - 5, by + 2, boxW - 10);

    ctx.restore();
  }

  private drawContourOverlay(
    ctx: CanvasRenderingContext2D,
    mapRect: MapRect,
    map: Map2DDescriptor,
    isLight: boolean,
  ): void {
    const { x, y, w, h } = mapRect;
    const [cw, ch] = this.contourMapShape;
    const gridW = Math.max(1, cw || map.width);
    const gridH = Math.max(1, ch || map.height);

    const toCanvas = (px: number, py: number): [number, number] => {
      const cx = x + (px / gridW) * w;
      const cy = map.yUp ? y + (1 - py / gridH) * h : y + (py / gridH) * h;
      return [cx, cy];
    };

    const haloColor = isLight ? 'rgba(255, 255, 255, 0.82)' : 'rgba(23, 23, 23, 0.82)';
    const paletteDark = ['#38bdf8', '#f8fafc', '#fde047', '#fb923c', '#f472b6'];
    const paletteLight = ['#0369a1', '#0f172a', '#b45309', '#be123c', '#6d28d9'];
    const palette = isLight ? paletteLight : paletteDark;

    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    this.contourLevels.forEach((lv, lvIdx) => {
      if (lv.polylines.length === 0) return;
      const strokeColor = palette[lvIdx % palette.length];
      const baseWidth = 1.15 + Math.min(0.65, lvIdx * 0.14);

      const traceAll = () => {
        ctx.beginPath();
        for (let pIdx = 0; pIdx < lv.polylines.length; pIdx++) {
          const poly = lv.polylines[pIdx];
          if (!Array.isArray(poly) || poly.length < 2) continue;
          let started = false;
          for (let i = 0; i < poly.length; i++) {
            const pt = poly[i];
            if (!Array.isArray(pt) || pt.length < 2 || !Number.isFinite(pt[0]) || !Number.isFinite(pt[1])) {
              started = false;
              continue;
            }
            const [px, py] = toCanvas(pt[0], pt[1]);
            if (!Number.isFinite(px) || !Number.isFinite(py)) {
              started = false;
              continue;
            }
            if (!started) {
              ctx.moveTo(px, py);
              started = true;
            } else {
              ctx.lineTo(px, py);
            }
          }
          if (started && lv.closed?.[pIdx]) {
            ctx.closePath();
          }
        }
      };

      // High-contrast halo underneath for legibility across both dark and light colormaps
      ctx.strokeStyle = haloColor;
      ctx.lineWidth = baseWidth + 1.6;
      traceAll();
      ctx.stroke();

      ctx.strokeStyle = strokeColor;
      ctx.lineWidth = baseWidth;
      traceAll();
      ctx.stroke();
    });

    // Compact top-left contour level legend pill (WCAG 2.2 AA contrast, zero dot separators)
    const activeCount = this.contourLevels.filter((lv) => lv.polylines.length > 0).length;
    if (activeCount > 0) {
      const modeLabel =
        this.contourMode === 'sigma' ? '3/5/10σ' : this.contourMode === 'log' ? 'Log' : 'Linear';
      const txt = `Contours ${modeLabel} (${activeCount})`;
      ctx.font = `600 9px ${UI_MONO}`;
      const tw = ctx.measureText(txt).width;
      const bx = x + 6;
      const by = y + (this.showWcsGrid ? 18 : 6);
      ctx.fillStyle = isLight ? 'rgba(255, 255, 255, 0.94)' : 'rgba(23, 23, 23, 0.88)';
      ctx.beginPath();
      ctx.roundRect(bx, by, tw + 12, 16, 4);
      ctx.fill();
      ctx.strokeStyle = isLight ? 'rgba(23, 23, 23, 0.24)' : 'rgba(255, 255, 255, 0.24)';
      ctx.lineWidth = 0.8;
      ctx.stroke();
      ctx.fillStyle = isLight ? '#171717' : '#ececec';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(txt, bx + 6, by + 8.5);
    }

    ctx.restore();
  }

  private strokeRegion(
    ctx: CanvasRenderingContext2D,
    reg: Region2D,
    toCanvas: (px: number, py: number) => [number, number],
    scaleX: number,
    scaleY: number,
    color: string,
    dashed: boolean,
    _isLight: boolean,
  ): void {
    ctx.save();
    ctx.strokeStyle = color;
    ctx.fillStyle = `${color}22`;
    ctx.lineWidth = dashed ? 1.5 : 1.8;
    if (dashed) ctx.setLineDash([4, 3]);

    if (reg.kind === 'circle') {
      if (!Number.isFinite(reg.cx) || !Number.isFinite(reg.cy) || !Number.isFinite(reg.r) || reg.r <= 0) {
        ctx.restore();
        return;
      }
      const [cx, cy] = toCanvas(reg.cx, reg.cy);
      const rx = Math.max(2, reg.r * scaleX);
      const ry = Math.max(2, reg.r * scaleY);
      ctx.beginPath();
      ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      this.drawCenterCross(ctx, cx, cy, color);
    } else if (reg.kind === 'annulus') {
      if (
        !Number.isFinite(reg.cx) ||
        !Number.isFinite(reg.cy) ||
        !Number.isFinite(reg.r_inner) ||
        !Number.isFinite(reg.r_outer) ||
        reg.r_outer <= 0
      ) {
        ctx.restore();
        return;
      }
      const [cx, cy] = toCanvas(reg.cx, reg.cy);
      const rinX = Math.max(1, Math.max(0, reg.r_inner) * scaleX);
      const rinY = Math.max(1, Math.max(0, reg.r_inner) * scaleY);
      const routX = Math.max(2, reg.r_outer * scaleX);
      const routY = Math.max(2, reg.r_outer * scaleY);
      ctx.beginPath();
      ctx.ellipse(cx, cy, routX, routY, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.ellipse(cx, cy, rinX, rinY, 0, 0, Math.PI * 2);
      ctx.stroke();
      this.drawCenterCross(ctx, cx, cy, color);
    } else if (reg.kind === 'box') {
      if (
        !Number.isFinite(reg.cx) ||
        !Number.isFinite(reg.cy) ||
        !Number.isFinite(reg.width) ||
        !Number.isFinite(reg.height) ||
        !Number.isFinite(reg.angle_deg)
      ) {
        ctx.restore();
        return;
      }
      const [cx, cy] = toCanvas(reg.cx, reg.cy);
      const bw = Math.max(3, reg.width * scaleX);
      const bh = Math.max(3, reg.height * scaleY);
      ctx.translate(cx, cy);
      ctx.rotate((-reg.angle_deg * Math.PI) / 180);
      ctx.fillRect(-bw * 0.5, -bh * 0.5, bw, bh);
      ctx.strokeRect(-bw * 0.5, -bh * 0.5, bw, bh);
    } else if (reg.kind === 'ellipse') {
      if (
        !Number.isFinite(reg.cx) ||
        !Number.isFinite(reg.cy) ||
        !Number.isFinite(reg.rx) ||
        !Number.isFinite(reg.ry) ||
        !Number.isFinite(reg.angle_deg) ||
        reg.rx <= 0 ||
        reg.ry <= 0
      ) {
        ctx.restore();
        return;
      }
      const [cx, cy] = toCanvas(reg.cx, reg.cy);
      const rx = Math.max(2, reg.rx * scaleX);
      const ry = Math.max(2, reg.ry * scaleY);
      ctx.beginPath();
      ctx.ellipse(cx, cy, rx, ry, (-reg.angle_deg * Math.PI) / 180, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      this.drawCenterCross(ctx, cx, cy, color);
    } else if (reg.kind === 'polygon') {
      if (Array.isArray(reg.vertices) && reg.vertices.length >= 2) {
        const validVerts = reg.vertices.filter(
          (v): v is [number, number] => Array.isArray(v) && v.length >= 2 && Number.isFinite(v[0]) && Number.isFinite(v[1]),
        );
        if (validVerts.length >= 2) {
          ctx.beginPath();
          validVerts.forEach(([vx, vy], i) => {
            const [cx, cy] = toCanvas(vx, vy);
            if (i === 0) ctx.moveTo(cx, cy);
            else ctx.lineTo(cx, cy);
          });
          if (!dashed && validVerts.length >= 3) {
            ctx.closePath();
            ctx.fill();
          }
          ctx.stroke();
          ctx.setLineDash([]);
          ctx.fillStyle = color;
          for (const [vx, vy] of validVerts) {
            const [cx, cy] = toCanvas(vx, vy);
            ctx.beginPath();
            ctx.arc(cx, cy, 2.5, 0, Math.PI * 2);
            ctx.fill();
          }
        }
      }
    } else if (reg.kind === 'slit') {
      if (
        !Number.isFinite(reg.x0) ||
        !Number.isFinite(reg.y0) ||
        !Number.isFinite(reg.x1) ||
        !Number.isFinite(reg.y1) ||
        !Number.isFinite(reg.width_px)
      ) {
        ctx.restore();
        return;
      }
      const [x0, y0] = toCanvas(reg.x0, reg.y0);
      const [x1, y1] = toCanvas(reg.x1, reg.y1);
      const dx = x1 - x0;
      const dy = y1 - y0;
      const len = Math.hypot(dx, dy);
      if (len > 1) {
        const nx = (-dy / len) * (reg.width_px * 0.5 * ((scaleX + scaleY) * 0.5));
        const ny = (dx / len) * (reg.width_px * 0.5 * ((scaleX + scaleY) * 0.5));
        // Semi-transparent slit width ribbon
        ctx.beginPath();
        ctx.moveTo(x0 + nx, y0 + ny);
        ctx.lineTo(x1 + nx, y1 + ny);
        ctx.lineTo(x1 - nx, y1 - ny);
        ctx.lineTo(x0 - nx, y0 - ny);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();

        // Crisp centerline + direction arrow
        ctx.setLineDash([]);
        ctx.strokeStyle = '#fef08a';
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.moveTo(x0, y0);
        ctx.lineTo(x1, y1);
        ctx.stroke();

        const ang = Math.atan2(dy, dx);
        const head = 7;
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x1 - head * Math.cos(ang - 0.45), y1 - head * Math.sin(ang - 0.45));
        ctx.moveTo(x1, y1);
        ctx.lineTo(x1 - head * Math.cos(ang + 0.45), y1 - head * Math.sin(ang + 0.45));
        ctx.stroke();

        ctx.fillStyle = 'rgba(23, 23, 23, 0.86)';
        ctx.fillRect(x1 + 3, y1 - 11, 20, 11);
        ctx.fillStyle = '#fef08a';
        ctx.font = `700 8.5px ${UI_MONO}`;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText('PV', x1 + 5, y1 - 5.5);
      }
    }
    ctx.restore();
  }

  private drawCenterCross(ctx: CanvasRenderingContext2D, cx: number, cy: number, color: string): void {
    ctx.save();
    ctx.setLineDash([]);
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.1;
    ctx.beginPath();
    ctx.moveTo(cx - 3.5, cy);
    ctx.lineTo(cx + 3.5, cy);
    ctx.moveTo(cx, cy - 3.5);
    ctx.lineTo(cx, cy + 3.5);
    ctx.stroke();
    ctx.restore();
  }

  private buildDragRegion(start: [number, number], end: [number, number]): Region2D | null {
    const [x0, y0] = start;
    const [x1, y1] = end;
    if (!Number.isFinite(x0) || !Number.isFinite(y0) || !Number.isFinite(x1) || !Number.isFinite(y1)) {
      return null;
    }
    const dist = Math.hypot(x1 - x0, y1 - y0);
    if (this.tool === 'circle') {
      return { kind: 'circle', cx: x0, cy: y0, r: Math.max(2, dist) };
    }
    if (this.tool === 'annulus') {
      const rOut = Math.max(4, dist);
      return { kind: 'annulus', cx: x0, cy: y0, r_inner: rOut * 0.5, r_outer: rOut };
    }
    if (this.tool === 'box') {
      return {
        kind: 'box',
        cx: 0.5 * (x0 + x1),
        cy: 0.5 * (y0 + y1),
        width: Math.max(3, Math.abs(x1 - x0)),
        height: Math.max(3, Math.abs(y1 - y0)),
        angle_deg: 0,
      };
    }
    if (this.tool === 'slit') {
      return { kind: 'slit', x0, y0, x1, y1, width_px: 3.0 };
    }
    return null;
  }

  private buildDefaultClickRegion(pt: [number, number]): Region2D | null {
    const map = this.opts.getActiveMap();
    const mapW = map && Number.isFinite(map.width) && map.width > 0 ? map.width : 64;
    const mapH = map && Number.isFinite(map.height) && map.height > 0 ? map.height : 64;
    const r = Math.max(6, Math.round(mapW * 0.14));
    const [cx, cy] = pt;
    if (!Number.isFinite(cx) || !Number.isFinite(cy)) return null;
    if (this.tool === 'circle') return { kind: 'circle', cx, cy, r };
    if (this.tool === 'annulus') return { kind: 'annulus', cx, cy, r_inner: r * 0.55, r_outer: r };
    if (this.tool === 'box') return { kind: 'box', cx, cy, width: r * 1.8, height: r * 1.4, angle_deg: 0 };
    if (this.tool === 'slit') {
      const half = Math.max(12, Math.round(mapW * 0.34));
      let x0 = Math.max(0, Math.min(mapW, cx - half));
      let x1 = Math.max(0, Math.min(mapW, cx + half));
      const y = Math.max(0, Math.min(mapH, cy));
      if (Math.abs(x1 - x0) < 2) {
        x0 = Math.max(0, Math.min(mapW - 4, x0));
        x1 = Math.min(mapW, x0 + 4);
      }
      return { kind: 'slit', x0, y0: y, x1, y1: y, width_px: 3.0 };
    }
    return null;
  }

  private commitPolygonDraft(): void {
    if (this.polyDraftVerts.length < 3) return;
    const reg: Region2D = { kind: 'polygon', vertices: [...this.polyDraftVerts] };
    this.polyDraftVerts = [];
    this.draftRegion = null;
    uisfx.play('select');
    this.addRegion(reg);
  }

  private buildToolbar(): HTMLElement {
    const s = this.opts.scopeId;
    const slitLabel = this.opts.enablePvSlit ? 'PV Slit' : 'Slit';
    const bar = document.createElement('div');
    bar.className = 'obs2d-toolbar';
    bar.dataset.obs2dToolbar = s;
    bar.innerHTML = `
      <div class="obs2d-group" data-obs2d-main>
        <div class="obs2d-seg" role="group" aria-label="2D region drawing tool">
          <button type="button" class="obs2d-btn active" data-obs2d-tool="cursor" data-cursor="pointer" data-tip-title="Cursor" data-tip="Inspect pixels and pick regions without drawing." aria-pressed="true">Cursor</button>
          <button type="button" class="obs2d-btn" data-obs2d-tool="circle" data-cursor="pointer" data-tip-title="Circle Region" data-tip="Drag to draw a circular aperture." aria-pressed="false">Circle</button>
          <button type="button" class="obs2d-btn" data-obs2d-tool="annulus" data-cursor="pointer" data-tip-title="Annulus Region" data-tip="Drag to draw an annular aperture." aria-pressed="false">Annulus</button>
          <button type="button" class="obs2d-btn" data-obs2d-tool="box" data-cursor="pointer" data-tip-title="Box Region" data-tip="Drag to draw a rectangular aperture." aria-pressed="false">Box</button>
          <button type="button" class="obs2d-btn" data-obs2d-tool="polygon" data-cursor="pointer" data-tip-title="Polygon Region" data-tip="Click to add vertices, double-click to close the aperture." aria-pressed="false">Polygon</button>
          <button type="button" class="obs2d-btn" data-obs2d-tool="slit" data-cursor="pointer" data-tip-title="${slitLabel}" data-tip="Drag a slit for a position-velocity cut." aria-pressed="false">${slitLabel}</button>
        </div>

        <button type="button" class="obs2d-chip-btn" data-obs2d-undo data-cursor="not-allowed" disabled aria-disabled="true" data-tip-title="Undo Aperture" data-tip="Undo the last aperture or region edit." data-tip-shortcut="Mod+Z">Undo</button>
        <button type="button" class="obs2d-chip-btn" data-obs2d-redo data-cursor="not-allowed" disabled aria-disabled="true" data-tip-title="Redo Aperture" data-tip="Redo the last undone aperture or region edit." data-tip-shortcut="Mod+Shift+Z">Redo</button>
        <button type="button" class="obs2d-chip-btn" data-obs2d-clear data-cursor="not-allowed" disabled aria-disabled="true" data-tip-title="Clear Regions" data-tip="Clear all drawn 2D apertures and regions."><span data-obs2d-clear-label>Clear</span><span class="obs2d-clear-count" data-obs2d-clear-count aria-hidden="true"></span></button>
        <select class="obs2d-select" data-obs2d-stretch data-cursor="pointer" aria-label="2D intensity stretch transfer curve">
          <option value="linear">Linear</option>
          <option value="log">Log</option>
          <option value="sqrt">Sqrt</option>
          <option value="asinh">Asinh</option>
          <option value="symlog">Symlog</option>
          <option value="zscale">ZScale</option>
          <option value="hist_eq">Hist-Eq</option>
        </select>
        <div class="obs2d-more" data-obs2d-more>
          <button type="button" class="obs2d-chip-btn" data-obs2d-more-trigger data-cursor="pointer" aria-haspopup="true" aria-expanded="false" aria-controls="obs2d-more-menu-${s}" data-tooltip="Overlays, blink, DS9 regions, export, stretch and profiler">More</button>
          <div class="obs2d-more-menu" id="obs2d-more-menu-${s}" data-obs2d-more-menu role="group" aria-label="More 2D map tools" hidden>
            <div class="obs2d-more-row">
            <button type="button" class="obs2d-chip-btn" data-obs2d-wcs data-cursor="pointer" aria-pressed="false" data-tip-title="WCS Grid" data-tip="Toggle WCS RA/Dec sky grid, kpc/arcsec scalebar, and N/E compass.">WCS Grid</button>
            <select class="obs2d-select" data-obs2d-wcs-proj data-cursor="pointer" aria-label="WCS sky projection" style="display:none">
              <option value="TAN">TAN</option>
              <option value="SIN">SIN</option>
              <option value="CAR">CAR</option>
            </select>
            <button type="button" class="obs2d-chip-btn" data-obs2d-contours data-cursor="pointer" aria-pressed="false" data-tip-title="Iso-Contours" data-tip="Toggle Marching-Squares iso-contour overlay.">Contours</button>
            <select class="obs2d-select" data-obs2d-contour-mode data-cursor="pointer" aria-label="Iso-contour level preset" style="display:none">
              <option value="sigma">3/5/10σ</option>
              <option value="linear">Linear</option>
              <option value="log">Log</option>
            </select>
            </div>
            <div class="obs2d-more-row">
            <button type="button" class="obs2d-chip-btn" data-obs2d-freeze data-cursor="pointer" aria-pressed="false" data-tip-title="Freeze Cursor Profile" data-tip="Freeze X/Y cursor profile as gold reference." data-tip-shortcut="F">Freeze (F)</button>
            <button type="button" class="obs2d-chip-btn" data-obs2d-blink data-cursor="pointer" aria-pressed="false" data-tooltip="Toggle DS9 frame blink between current and reference frames">Blink</button>
            <select class="obs2d-select" data-obs2d-blink-rate data-cursor="pointer" aria-label="DS9 frame blink cadence" data-tooltip="DS9 frame blink interval" style="display:none">
              <option value="500">500 ms</option>
              <option value="800" selected>800 ms</option>
              <option value="1500">1.5 s</option>
              <option value="2500">2.5 s</option>
            </select>
            <button type="button" class="obs2d-chip-btn" data-obs2d-blink-match data-cursor="pointer" aria-pressed="true" aria-label="Match scale limits across blink frames" data-tooltip="DS9 frame match: show every blink frame with frame A scale limits" style="display:none">Match</button>
            </div>
            <div class="obs2d-more-row">
            <button type="button" class="obs2d-chip-btn" data-obs2d-ds9 data-cursor="pointer" data-tip-title="DS9 Regions" data-tip="Import or Export SAOImage DS9 v4.1 .reg region files.">DS9 .reg</button>
            ${this.opts.hideExportFitsButton ? '' : '<button type="button" class="obs2d-chip-btn" data-obs2d-export-fits data-cursor="pointer" data-tip-title="Export FITS (WCS)" data-tip="Download active 2D map as standards-compliant FITS 4.0 with physical kpc WCS headers (DS9 / CARTA / Astropy).">Export FITS (WCS)</button>'}
            <button type="button" class="obs2d-chip-btn" data-obs2d-toggle-drawer data-cursor="pointer" aria-pressed="false" data-tip-title="Cursor Profiler" data-tip="Show or hide CARTA X/Y cursor profiler and region stats drawer.">Profiler</button>
            </div>
            <div class="obs2d-more-row">
            <label class="obs2d-slider-wrap" data-tip-title="DS9 Contrast" data-tip="Transfer slope (double-click to reset).">
              <span>Contrast</span>
              <input type="range" class="obs2d-slider" data-obs2d-contrast data-cursor="pointer" min="0.2" max="4.0" step="0.05" value="1.0" aria-label="Stretch contrast" />
              <span class="mono" data-obs2d-contrast-val>1.00</span>
            </label>
            <label class="obs2d-slider-wrap" data-tip-title="DS9 Bias" data-tip="Midpoint shift (double-click to reset).">
              <span>Bias</span>
              <input type="range" class="obs2d-slider" data-obs2d-bias data-cursor="pointer" min="0.05" max="0.95" step="0.02" value="0.50" aria-label="Stretch bias" />
              <span class="mono" data-obs2d-bias-val>0.50</span>
            </label>
            </div>
          </div>
        </div>
      </div>
    `;

    this.stretchSelectEl = bar.querySelector('[data-obs2d-stretch]')!;
    this.stretchSelectEl.value = this.stretch;
    this.contrastInputEl = bar.querySelector('[data-obs2d-contrast]')!;
    this.contrastValEl = bar.querySelector('[data-obs2d-contrast-val]')!;
    this.biasInputEl = bar.querySelector('[data-obs2d-bias]')!;
    this.biasValEl = bar.querySelector('[data-obs2d-bias-val]')!;
    this.wcsBtnEl = bar.querySelector('[data-obs2d-wcs]')!;
    this.wcsProjSelectEl = bar.querySelector('[data-obs2d-wcs-proj]')!;
    this.wcsProjSelectEl.value = this.wcsProjection;
    this.contoursBtnEl = bar.querySelector('[data-obs2d-contours]')!;
    this.contourModeSelectEl = bar.querySelector('[data-obs2d-contour-mode]')!;
    this.contourModeSelectEl.value = this.contourMode;
    this.freezeBtnEl = bar.querySelector('[data-obs2d-freeze]')!;
    this.blinkBtnEl = bar.querySelector('[data-obs2d-blink]')!;
    this.blinkRateSelectEl = bar.querySelector('[data-obs2d-blink-rate]')!;
    this.blinkMatchBtnEl = bar.querySelector('[data-obs2d-blink-match]')!;
    this.undoBtnEl = bar.querySelector<HTMLButtonElement>('[data-obs2d-undo]') ?? undefined;
    this.redoBtnEl = bar.querySelector<HTMLButtonElement>('[data-obs2d-redo]') ?? undefined;
    this.clearBtnEl = bar.querySelector<HTMLButtonElement>('[data-obs2d-clear]') ?? undefined;
    this.clearCountEl = bar.querySelector<HTMLElement>('[data-obs2d-clear-count]') ?? undefined;
    this.moreMenuEl = bar.querySelector<HTMLElement>('[data-obs2d-more-menu]')!;
    this.moreTriggerEl = bar.querySelector<HTMLButtonElement>('[data-obs2d-more-trigger]')!;
    return bar;
  }

  private buildDrawer(): HTMLElement {
    const s = this.opts.scopeId;
    const drawer = document.createElement('div');
    drawer.className = 'obs2d-drawer collapsed';
    drawer.dataset.obs2dDrawer = s;
    drawer.innerHTML = `
      <div class="obs2d-card">
        <div class="obs2d-card-head">
          <span class="obs2d-card-title">CARTA X/Y Cursor Profiler</span>
          <span class="obs2d-card-meta cgs-parts" data-obs2d-prof-meta><span>Hover map</span><span>Press F to freeze</span></span>
        </div>
        <div class="obs2d-profiler-body">
          <canvas role="img" class="obs2d-spark-canvas" width="200" height="72" data-obs2d-x-spark data-cursor="crosshair" aria-label="Horizontal X cross-section intensity profile"></canvas>
          <canvas role="img" class="obs2d-spark-canvas" width="200" height="72" data-obs2d-y-spark data-cursor="crosshair" aria-label="Vertical Y cross-section intensity profile"></canvas>
        </div>
      </div>

      <div class="obs2d-card" data-obs2d-stats-card hidden>
        <div class="obs2d-card-head">
          <span class="obs2d-card-title">Region Stats &amp; 64-Bin Histogram</span>
          <span class="obs2d-card-meta" data-obs2d-stats-meta>Select Circle / Box / Annulus / Poly</span>
        </div>
        <div class="obs2d-stats-body">
          <div class="obs2d-kpi-grid" data-obs2d-stats-kpi>
            <div class="obs2d-kpi-item"><span class="obs2d-kpi-lbl">Pixels</span><span class="obs2d-kpi-val">--</span></div>
            <div class="obs2d-kpi-item"><span class="obs2d-kpi-lbl">Sum</span><span class="obs2d-kpi-val">--</span></div>
            <div class="obs2d-kpi-item"><span class="obs2d-kpi-lbl">Mean</span><span class="obs2d-kpi-val">--</span></div>
            <div class="obs2d-kpi-item"><span class="obs2d-kpi-lbl">Median</span><span class="obs2d-kpi-val">--</span></div>
            <div class="obs2d-kpi-item"><span class="obs2d-kpi-lbl">MAD RMS</span><span class="obs2d-kpi-val">--</span></div>
            <div class="obs2d-kpi-item"><span class="obs2d-kpi-lbl">Peak / SNR</span><span class="obs2d-kpi-val">--</span></div>
          </div>
          <canvas role="img" class="obs2d-hist-canvas" width="200" height="72" data-obs2d-hist data-cursor="crosshair" aria-label="Region 64-bin intensity histogram"></canvas>
        </div>
      </div>
    `;

    this.profMetaEl = drawer.querySelector('[data-obs2d-prof-meta]')!;
    this.xSparkCanvas = drawer.querySelector('[data-obs2d-x-spark]')!;
    this.ySparkCanvas = drawer.querySelector('[data-obs2d-y-spark]')!;
    this.statsMetaEl = drawer.querySelector('[data-obs2d-stats-meta]')!;
    this.statsKpiEl = drawer.querySelector('[data-obs2d-stats-kpi]')!;
    this.histCanvas = drawer.querySelector('[data-obs2d-hist]')!;
    return drawer;
  }

  private buildPvPanel(): HTMLElement {
    const panel = document.createElement('div');
    panel.className = 'obs2d-pv-panel';
    panel.dataset.obs2dPvPanel = this.opts.scopeId;
    panel.innerHTML = `
      <div class="obs2d-card-head">
        <span class="obs2d-card-title">Position-Velocity (PV) Diagram</span>
        <div style="display:inline-flex;align-items:center;gap:6px;min-width:0;">
          <span class="obs2d-card-meta" data-obs2d-pv-meta>Draw PV Slit across rotating disk</span>
          <button type="button" class="obs2d-btn" data-obs2d-pv-close data-cursor="pointer" data-tip-title="Close PV Diagram" data-tip="Hide the position-velocity diagram panel.">Close</button>
        </div>
      </div>
      <div class="obs2d-pv-canvas-wrap" style="position:relative;">
        <canvas role="img" class="obs2d-pv-canvas" data-obs2d-pv-canvas data-cursor="crosshair" aria-label="Position-Velocity slit diagram"></canvas>
        <div class="obs2d-pv-skeleton" data-obs2d-pv-skeleton hidden style="display:none;position:absolute;inset:0;align-items:center;justify-content:center;padding:8px;background:var(--canvas-bg,var(--bg-chrome));z-index:2;"></div>
      </div>
    `;
    this.pvCanvas = panel.querySelector('[data-obs2d-pv-canvas]')!;
    this.pvMetaEl = panel.querySelector('[data-obs2d-pv-meta]')!;
    this.pvSkeletonEl = panel.querySelector<HTMLElement>('[data-obs2d-pv-skeleton]') ?? undefined;
    panel.querySelector('[data-obs2d-pv-close]')?.addEventListener('click', () => {
      this.clearPvState({ hidePanel: true });
    });
    return panel;
  }

  private buildDs9Overlay(): HTMLElement {
    const ov = document.createElement('div');
    ov.className = 'obs2d-ds9-overlay';
    ov.dataset.obs2dDs9Overlay = this.opts.scopeId;
    ov.innerHTML = `
      <div class="obs2d-ds9-dialog" role="dialog" aria-modal="true" aria-label="DS9 Region File Import and Export">
        <div class="obs2d-card-head" style="padding:8px 12px;">
          <span class="obs2d-card-title" style="font-size:12px;">DS9 v4.1 Region File (.reg) Import / Export</span>
          <button type="button" class="obs2d-btn" data-obs2d-ds9-close data-cursor="pointer">Close</button>
        </div>
        <textarea class="obs2d-ds9-textarea" data-obs2d-ds9-text spellcheck="false" aria-label="DS9 region file text"></textarea>
        <div class="obs2d-ds9-footer">
          <div class="obs2d-group">
            <select class="obs2d-select" data-obs2d-ds9-frame data-cursor="pointer" aria-label="DS9 coordinate frame">
              <option value="image">image</option>
              <option value="physical">physical</option>
              <option value="fk5">fk5</option>
              <option value="icrs">icrs</option>
            </select>
            <span class="obs2d-card-meta" data-obs2d-ds9-status>DS9 v4.1</span>
          </div>
          <div class="obs2d-group">
            <input type="file" accept=".reg,.txt,text/plain" data-obs2d-ds9-file style="display:none" aria-label="Load DS9 region file from disk" />
            <button type="button" class="obs2d-chip-btn" data-obs2d-ds9-upload data-cursor="pointer" data-tooltip="Load a DS9 .reg file from disk">Load .reg</button>
            <button type="button" class="obs2d-chip-btn" data-obs2d-ds9-copy data-cursor="pointer" data-tooltip="Copy DS9 .reg text to clipboard">Copy</button>
            <button type="button" class="obs2d-chip-btn" data-obs2d-ds9-download data-cursor="pointer" data-tooltip="Download DS9 v4.1 .reg file">Download .reg</button>
            <button type="button" class="obs2d-chip-btn active" data-obs2d-ds9-import data-cursor="pointer" data-tooltip="Parse and apply DS9 .reg regions onto the 2D map">Import .reg</button>
          </div>
        </div>
      </div>
    `;
    this.ds9Textarea = ov.querySelector('[data-obs2d-ds9-text]')!;
    this.ds9StatusEl = ov.querySelector('[data-obs2d-ds9-status]')!;
    this.ds9FrameSelectEl = ov.querySelector('[data-obs2d-ds9-frame]')!;
    this.ds9FileInputEl = ov.querySelector('[data-obs2d-ds9-file]')!;
    this.ds9FrameSelectEl.value = this.ds9CoordFrame;
    this.ds9FrameSelectEl.addEventListener('change', () => {
      this.ds9CoordFrame = this.ds9FrameSelectEl.value as Ds9RegionFrame;
      this.refreshDs9ExportText();
    });
    ov.querySelector('[data-obs2d-ds9-upload]')?.addEventListener('click', () => {
      this.ds9FileInputEl.value = '';
      this.ds9FileInputEl.click();
    });
    this.ds9FileInputEl.addEventListener('change', () => {
      const file = this.ds9FileInputEl.files?.[0];
      if (!file) return;
      if (file.size > MAX_DS9_INPUT_CHARS) {
        this.ds9StatusEl.textContent = `File exceeds ${MAX_DS9_INPUT_CHARS} byte DS9 region limit`;
        return;
      }
      if (typeof file.text !== 'function') {
        this.ds9StatusEl.textContent = 'Failed to read DS9 .reg file';
        return;
      }
      void file
        .text()
        .then((content) => {
          if (this.destroyed || this.blinkCtrl?.isDisposed()) return;
          this.importDs9Text(content);
        })
        .catch(() => {
          if (this.destroyed || this.blinkCtrl?.isDisposed()) return;
          this.ds9StatusEl.textContent = 'Failed to read DS9 .reg file';
        });
    });

    ov.addEventListener('click', (e) => {
      if (e.target === ov) this.closeDs9Dialog();
    });
    ov.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && ov.classList.contains('open')) {
        consumeEscapeEvent(e);
        this.closeDs9Dialog();
      }
    });
    ov.querySelector('[data-obs2d-ds9-close]')?.addEventListener('click', () => this.closeDs9Dialog());
    ov.querySelector('[data-obs2d-ds9-copy]')?.addEventListener('click', () => {
      void copyTextToClipboard(this.ds9Textarea.value).then((ok) => {
        if (this.destroyed) return;
        if (ok) {
          this.ds9StatusEl.textContent = 'Copied DS9 .reg to clipboard';
          this.opts.onNotify?.('Copied DS9 .reg', `${this.regions.length} regions`);
        } else {
          this.ds9StatusEl.textContent = 'Clipboard unavailable — copy from text box above';
          this.opts.onNotify?.('Copy unavailable', 'Clipboard access denied');
        }
      });
    });
    ov.querySelector('[data-obs2d-ds9-download]')?.addEventListener('click', () => {
      if (this.destroyed || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
        this.ds9StatusEl.textContent = 'Download unavailable in this environment';
        return;
      }
      let url: string | null = null;
      try {
        const blob = new Blob([this.ds9Textarea.value], { type: 'text/plain;charset=utf-8' });
        url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `halosight_${this.opts.scopeId}_regions.reg`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        this.scheduleObjectUrlRevoke(url, 3000);
        this.ds9StatusEl.textContent = 'Downloaded .reg file';
      } catch {
        if (url) {
          try {
            URL.revokeObjectURL(url);
          } catch {
            // ignore revoke errors
          }
        }
        this.ds9StatusEl.textContent = 'Failed to download .reg file';
      }
    });
    ov.querySelector('[data-obs2d-ds9-import]')?.addEventListener('click', () => {
      void this.importDs9FromTextarea();
    });
    return ov;
  }

  private bindToolbarEvents(): void {
    this.toolbarEl.querySelectorAll<HTMLButtonElement>('[data-obs2d-tool]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next = btn.dataset.obs2dTool as InspectorToolMode;
        uisfx.play('select');
        this.setTool(next);
      });
    });

    this.wcsBtnEl.addEventListener('click', () => {
      this.showWcsGrid = !this.showWcsGrid;
      uisfx.play(this.showWcsGrid ? 'toggle-on' : 'toggle-off');
      this.syncToolbarButtons();
      this.opts.onRedraw();
    });

    this.wcsProjSelectEl.addEventListener('change', () => {
      this.setWcsProjection(this.wcsProjSelectEl.value as WcsProjection);
      uisfx.play('select');
    });

    this.contoursBtnEl.addEventListener('click', () => {
      const next = !this.showContours;
      uisfx.play(next ? 'toggle-on' : 'toggle-off');
      this.setContours(next);
    });

    this.contourModeSelectEl.addEventListener('change', () => {
      this.contourMode = this.contourModeSelectEl.value as ContourAutoMode;
      uisfx.play('select');
      if (this.showContours) {
        void this.fetchContours();
      }
    });

    this.freezeBtnEl.addEventListener('click', () => {
      this.toggleFreeze();
    });

    this.blinkBtnEl.addEventListener('click', () => {
      this.toggleBlink();
    });

    this.blinkMatchBtnEl.addEventListener('click', () => {
      this.setFrameScaleMatched(!this.matchFrameScale);
      uisfx.play(this.matchFrameScale ? 'toggle-on' : 'toggle-off');
    });

    this.blinkRateSelectEl.addEventListener('change', () => {
      const nextMs = Number(this.blinkRateSelectEl.value);
      if (Number.isFinite(nextMs)) {
        this.setBlinkIntervalMs(nextMs);
      }
      uisfx.play('select');
    });

    this.toolbarEl.querySelector('[data-obs2d-ds9]')?.addEventListener('click', () => {
      uisfx.play('click');
      void this.openDs9Dialog();
    });

    const exportFitsBtn = this.toolbarEl.querySelector<HTMLButtonElement>('[data-obs2d-export-fits]');
    exportFitsBtn?.addEventListener('click', () => {
      uisfx.play('select');
      void this.exportActiveMapFits(exportFitsBtn);
    });

    this.undoBtnEl?.addEventListener('click', () => {
      this.undoRegion();
    });

    this.redoBtnEl?.addEventListener('click', () => {
      this.redoRegion();
    });

    this.toolbarEl.querySelector('[data-obs2d-clear]')?.addEventListener('click', () => {
      if (this.regions.length === 0) return;
      uisfx.play('click');
      this.clearRegions();
    });

    this.stretchSelectEl.addEventListener('change', () => {
      this.stretch = this.stretchSelectEl.value as InspectorStretchMode;
      uisfx.play('select');
      this.opts.onRedraw();
      if (this.lastPv) this.drawPvDiagram();
    });

    this.contrastInputEl.addEventListener('input', () => {
      const next = Number(this.contrastInputEl.value);
      if (!Number.isFinite(next)) return;
      this.contrast = Math.max(0.2, Math.min(4.0, next));
      this.contrastValEl.textContent = this.contrast.toFixed(2);
      this.redrawScheduler.schedule();
    });
    this.contrastInputEl.addEventListener('dblclick', () => {
      this.contrast = 1.0;
      this.contrastInputEl.value = '1.0';
      this.contrastValEl.textContent = '1.00';
      this.opts.onRedraw();
      if (this.lastPv) this.drawPvDiagram();
    });

    this.biasInputEl.addEventListener('input', () => {
      const next = Number(this.biasInputEl.value);
      if (!Number.isFinite(next)) return;
      this.bias = Math.max(0.05, Math.min(0.95, next));
      this.biasValEl.textContent = this.bias.toFixed(2);
      this.redrawScheduler.schedule();
    });
    this.biasInputEl.addEventListener('dblclick', () => {
      this.bias = 0.5;
      this.biasInputEl.value = '0.50';
      this.biasValEl.textContent = '0.50';
      this.opts.onRedraw();
      if (this.lastPv) this.drawPvDiagram();
    });

    const drawerToggle = this.toolbarEl.querySelector<HTMLButtonElement>('[data-obs2d-toggle-drawer]');
    drawerToggle?.addEventListener('click', () => {
      // An explicit Profiler choice always wins over the data-driven default.
      this.drawerUserOpen = this.drawerCollapsed;
      uisfx.play('click');
      this.setDrawerCollapsed(!this.drawerUserOpen, true);
    });

    this.moreTriggerEl.addEventListener('click', (e) => {
      e.stopPropagation();
      this.setMoreMenuOpen(Boolean(this.moreMenuEl.hidden));
    });
    // Escape closes from the trigger or from inside the menu.
    this.moreTriggerEl.parentElement?.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape' || this.moreMenuEl.hidden) return;
      e.stopPropagation();
      this.setMoreMenuOpen(false);
      this.moreTriggerEl.focus();
    });
  }

  /** Overflow menu for rarely used controls; hosts may append their own rare controls. */
  get overflowMenuEl(): HTMLElement {
    return this.moreMenuEl;
  }

  /** The always-visible toolbar row; hosts may append frequently used controls. */
  get toolbarMainEl(): HTMLElement {
    return this.toolbarEl.querySelector<HTMLElement>('[data-obs2d-main]')!;
  }

  private scheduleObjectUrlRevoke(url: string, delayMs: number): void {
    this.pendingObjectUrls.add(url);
    const timer = setTimeout(() => {
      this.revokeTimers.delete(timer);
      this.pendingObjectUrls.delete(url);
      try {
        URL.revokeObjectURL(url);
      } catch {
        // ignore revoke failures
      }
    }, delayMs);
    this.revokeTimers.add(timer);
  }

  private setMoreMenuOpen(open: boolean): void {
    if (open && this.destroyed) return;
    if (!this.moreMenuEl || !this.moreTriggerEl || open === !this.moreMenuEl.hidden) return;
    this.moreMenuEl.hidden = !open;
    this.moreTriggerEl.setAttribute('aria-expanded', String(open));
    this.moreTriggerEl.classList.toggle('active', open);
    if (this.moreOutsideHandler && typeof document !== 'undefined') {
      document.removeEventListener('pointerdown', this.moreOutsideHandler, true);
      this.moreOutsideHandler = null;
    }
    if (open && typeof document !== 'undefined') {
      this.moreOutsideHandler = (e: PointerEvent) => {
        const t = e.target as Node | null;
        if (t && (this.moreMenuEl.contains(t) || this.moreTriggerEl.contains(t))) return;
        this.setMoreMenuOpen(false);
      };
      document.addEventListener('pointerdown', this.moreOutsideHandler, true);
    }
  }

  /** redraw: true for the explicit toggle; data-driven callers already redraw after their change. */
  private setDrawerCollapsed(collapsed: boolean, redraw = false): void {
    const statsCard = this.drawerEl?.querySelector<HTMLElement>('[data-obs2d-stats-card]');
    if (statsCard) statsCard.hidden = this.regions.length === 0;
    if (collapsed === this.drawerCollapsed) return;
    this.drawerCollapsed = collapsed;
    this.drawerEl?.classList.toggle('collapsed', collapsed);
    const drawerToggle = this.toolbarEl?.querySelector<HTMLButtonElement>('[data-obs2d-toggle-drawer]');
    drawerToggle?.classList.toggle('active', !collapsed);
    drawerToggle?.setAttribute('aria-pressed', String(!collapsed));
    if (redraw) this.opts.onRedraw();
    if (!collapsed && !this.destroyed) {
      if (this.drawerRafId !== null) {
        cancelAnimationFrame(this.drawerRafId);
        this.drawerRafId = null;
      }
      this.drawerRafId = requestAnimationFrame(() => {
        this.drawerRafId = null;
        if (this.destroyed) return;
        this.redrawInspectorCanvases();
      });
    }
  }

  /** Show the drawer once it has data (a drawn region or a frozen cut), unless the user chose. */
  private syncDrawerAuto(): void {
    const hasData = this.regions.length > 0 || this.frozen || this.drawerDefaultOpen;
    this.setDrawerCollapsed(this.drawerUserOpen === null ? !hasData : !this.drawerUserOpen);
  }

  /** Wide windows open the drawer from the start; an explicit Profiler choice still wins. */
  setDrawerDefaultOpen(open: boolean): void {
    if (this.drawerDefaultOpen === open) return;
    this.drawerDefaultOpen = open;
    this.syncDrawerAuto();
  }

  private syncToolbarButtons(): void {
    this.toolbarEl.querySelectorAll<HTMLButtonElement>('[data-obs2d-tool]').forEach((btn) => {
      const active = btn.dataset.obs2dTool === this.tool;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    });
    this.wcsBtnEl.classList.toggle('active', this.showWcsGrid);
    this.wcsBtnEl.setAttribute('aria-pressed', String(this.showWcsGrid));
    this.wcsProjSelectEl.style.display = this.showWcsGrid ? '' : 'none';
    this.wcsProjSelectEl.value = this.getWcsProjection();
    this.contoursBtnEl.classList.toggle('active', this.showContours);
    this.contoursBtnEl.setAttribute('aria-pressed', String(this.showContours));
    this.contourModeSelectEl.style.display = this.showContours ? '' : 'none';
    this.freezeBtnEl.classList.toggle('frozen', this.frozen);
    this.freezeBtnEl.setAttribute('aria-pressed', String(this.frozen));
    this.freezeBtnEl.textContent = this.frozen ? 'Frozen (F)' : 'Freeze (F)';
    this.syncBlinkUi();
  }

  private sampleCrossSections(
    map: Map2DDescriptor,
    ix: number,
    iy: number,
  ): { xProf: number[]; yProf: number[] } {
    const w = map.width;
    const h = map.height;
    if (this.xProfBuf.length !== w) this.xProfBuf = new Array<number>(w);
    const xProf = this.xProfBuf;
    const rowOff = iy * w;
    for (let x = 0; x < w; x++) {
      const v = map.values[rowOff + x];
      xProf[x] = v !== null && Number.isFinite(v) ? v : Number.NaN;
    }
    if (this.yProfBuf.length !== h) this.yProfBuf = new Array<number>(h);
    const yProf = this.yProfBuf;
    for (let y = 0; y < h; y++) {
      const v = map.values[y * w + ix];
      yProf[y] = v !== null && Number.isFinite(v) ? v : Number.NaN;
    }
    return { xProf, yProf };
  }

  private redrawProfiler(): void {
    if (this.drawerCollapsed) return;
    const map = this.opts.getActiveMap();
    if (!map) {
      // No map for this object/field: never leave the previous map's cuts on screen.
      this.profMetaEl.textContent = '';
      for (const c of [this.xSparkCanvas, this.ySparkCanvas]) c.getContext('2d')?.clearRect(0, 0, c.width, c.height);
      return;
    }

    const target = this.hoverPix ?? this.frozenPix ?? {
      ix: Math.floor(map.width * 0.5),
      iy: Math.floor(map.height * 0.5),
      nx: 0.5,
      ny: 0.5,
    };
    const { xProf, yProf } = this.sampleCrossSections(map, target.ix, target.iy);
    const curVal = map.values[target.iy * map.width + target.ix];
    const valStr = curVal !== null && Number.isFinite(curVal) ? fmtCompact(curVal, 2) : 'masked';
    const wcs = this.resolveMapWcs(map);
    const sky = wcs ? pixelToSky(wcs, target.ix, target.iy) : null;
    const skyStr = sky ? `RA ${formatRaSexagesimal(sky.raDeg, 2)} Dec ${formatDecSexagesimal(sky.decDeg, 1)}` : '';
    setInlineParts(this.profMetaEl, [skyStr, `(${target.ix}, ${target.iy}) = ${valStr}`, this.frozen && 'Frozen']);

    this.drawSparkline(this.xSparkCanvas, xProf, this.frozen ? this.frozenXProfile : null, target.ix, 'X Cut');
    this.drawSparkline(this.ySparkCanvas, yProf, this.frozen ? this.frozenYProfile : null, target.iy, 'Y Cut');
  }

  private drawSparkline(
    canvas: HTMLCanvasElement,
    live: number[],
    ref: number[] | null,
    cursorIdx: number,
    axisLabel: string,
  ): void {
    let cachedSize = this.sparkSizeCache.get(canvas);
    if (!cachedSize) {
      const rect = canvas.getBoundingClientRect();
      if (rect.width < 16 || rect.height < 16) return;
      cachedSize = { w: Math.floor(rect.width), h: Math.floor(rect.height) };
      this.sparkSizeCache.set(canvas, cachedSize);
    }
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = cachedSize.w;
    const h = cachedSize.h;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const isLight = store.get().theme === 'light';
    ctx.fillStyle = isLight ? '#f9f9f9' : '#171717';
    ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = isLight ? 'rgba(0, 0, 0, 0.10)' : 'rgba(255, 255, 255, 0.10)';
    ctx.lineWidth = 1;
    ctx.strokeRect(0.5, 0.5, w - 1, h - 1);

    let lo = Infinity;
    let hi = -Infinity;
    for (const v of live) {
      if (Number.isFinite(v)) {
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
    }
    if (ref) {
      for (const v of ref) {
        if (Number.isFinite(v)) {
          if (v < lo) lo = v;
          if (v > hi) hi = v;
        }
      }
    }
    if (!Number.isFinite(lo) || !Number.isFinite(hi)) return;
    if (Math.abs(hi - lo) < 1e-30) {
      lo -= 0.5;
      hi += 0.5;
    }

    const padX = 4;
    const padT = 13;
    const padB = 4;
    const pw = Math.max(8, w - padX * 2);
    const ph = Math.max(8, h - padT - padB);
    // Use log-asinh vertical scaling for high-dynamic-range positive maps (e.g. X-ray SB spanning 5 decades)
    const useHdrScale = lo >= 0 && hi > 0 && hi / Math.max(lo, hi * 1e-6) > 80;
    const mapY = (v: number): number => {
      if (useHdrScale) {
        const floor = Math.max(lo, hi * 1e-5);
        const clamped = Math.max(floor, v);
        const num = Math.log10(clamped) - Math.log10(floor);
        const den = Math.max(1e-9, Math.log10(hi) - Math.log10(floor));
        return Math.max(0, Math.min(1, num / den));
      }
      return Math.max(0, Math.min(1, (v - lo) / (hi - lo)));
    };

    const plotCurve = (arr: number[], color: string, dashed: boolean, lineW: number) => {
      const n = Math.max(1, arr.length - 1);
      const maxBuckets = Math.max(64, Math.floor(pw));
      let xs: number[] | null = null;
      let ys: number[] = arr;
      if (arr.length > maxBuckets * 2) {
        const idxArr = new Float64Array(arr.length);
        for (let i = 0; i < arr.length; i++) idxArr[i] = i;
        const dec = decimateMinMaxEnvelope(idxArr, arr, maxBuckets);
        xs = dec.x;
        ys = dec.y;
      }
      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = lineW;
      if (dashed) ctx.setLineDash([4, 3]);
      ctx.beginPath();
      let started = false;
      for (let i = 0; i < ys.length; i++) {
        const v = ys[i];
        if (!Number.isFinite(v)) {
          started = false;
          continue;
        }
        const xIdx = xs ? xs[i] : i;
        const px = padX + (xIdx / n) * pw;
        const py = padT + (1 - mapY(v)) * ph;
        if (!started) {
          ctx.moveTo(px, py);
          started = true;
        } else {
          ctx.lineTo(px, py);
        }
      }
      ctx.stroke();
      ctx.restore();
    };

    // Frozen reference profile in dashed gold
    if (ref && ref.length > 1) {
      plotCurve(ref, isLight ? '#b45309' : '#f5b841', true, 1.45);
    }

    // Live cursor profile in crisp cyan/blue
    plotCurve(live, isLight ? '#0369a1' : '#38bdf8', false, 1.5);

    // Cursor position marker
    if (live.length > 1) {
      const cx = padX + (cursorIdx / (live.length - 1)) * pw;
      ctx.strokeStyle = isLight ? 'rgba(3, 105, 161, 0.45)' : 'rgba(56, 189, 248, 0.45)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(cx, padT);
      ctx.lineTo(cx, padT + ph);
      ctx.stroke();
    }

    // Compact corner label + peak range
    ctx.fillStyle = isLight ? '#4b4b4b' : '#b4b4b4';
    ctx.font = `600 8.5px ${UI_MONO}`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText(axisLabel, 5, 2.5);
    ctx.textAlign = 'right';
    ctx.fillText(`${fmtCompact(lo, 1)}..${fmtCompact(hi, 1)}`, w - 4, 2.5);
  }

  private async fetchRegionStats(region: Region2D): Promise<void> {
    if (this.destroyed) return;
    const map = this.opts.getActiveMap();
    if (!map || !Number.isFinite(map.width) || !Number.isFinite(map.height) || map.width <= 0 || map.height <= 0) {
      return;
    }
    const seq = ++this.statsReqSeq;
    this.statsAbort?.abort();
    const controller = new AbortController();
    this.statsAbort = controller;

    this.statsMetaEl.textContent = `Computing ${region.kind} stats…`;
    if (!this.lastPhotometry && this.statsKpiEl) {
      this.statsKpiEl.innerHTML = `<div style="grid-column:1 / -1;">${renderSkeletonLines({
        label: `Computing ${region.kind} region statistics`,
        widths: [46, 84, 66],
        includeTitle: true,
        compact: true,
      })}</div>`;
    }
    try {
      // Only the pixels around the region travel, whatever the size of the map.
      const win = regionPixelWindow(region, map.width, map.height);
      const res = await fetch(`${API_BASE}/api/regions/stats`, {
        method: 'POST',
        signal: controller.signal,
        ...mapPixelRequest(
          {
            region,
            width: win[2] - win[0],
            height: win[3] - win[1],
            origin: [win[0], win[1]],
            map_size: [map.width, map.height],
            redshift: map.redshift,
            distance_mpc: map.distanceMpc,
          },
          'data',
          cutMapPixels(map.values, map.width, win),
        ),
      });
      if (!res.ok) throw new Error(await responseError(res));
      const json = (await res.json()) as { stats?: RegionStatsPayload; elapsed_ms?: number };
      if (this.destroyed || seq !== this.statsReqSeq) return;
      if (!json?.stats || typeof json.stats !== 'object') {
        throw new Error('Malformed stats response');
      }
      this.lastStats = json.stats;
      const elapsedTxt =
        typeof json.elapsed_ms === 'number' && Number.isFinite(json.elapsed_ms)
          ? `${json.elapsed_ms.toFixed(1)} ms`
          : '';
      const countTxt =
        typeof json.stats.finite_count === 'number' && Number.isFinite(json.stats.finite_count)
          ? `${json.stats.finite_count} px`
          : '';
      setInlineParts(this.statsMetaEl, [region.kind.toUpperCase(), countTxt, elapsedTxt]);
      this.renderStatsPanel();
    } catch (err) {
      if (this.destroyed || controller.signal.aborted || seq !== this.statsReqSeq) return;
      const msg = err instanceof Error ? err.message : String(err);
      this.statsMetaEl.textContent = `Stats error: ${msg}`;
      this.renderStatsPanel();
    } finally {
      if (this.statsAbort === controller) {
        this.statsAbort = null;
      }
    }
  }

  private renderStatsPanel(): void {
    if (!this.statsKpiEl) return;
    const st = this.lastStats;
    const phot = this.lastPhotometry;
    if (phot) {
      const snrStr = Number.isFinite(phot.snr) ? `${phot.snr.toFixed(1)}σ` : '∞';
      setInlineParts(this.statsMetaEl, ['PHOTOMETRY', `Ap ${phot.aperturePixels} px`, `Sky ${phot.skyPixels} px`]);
      this.statsKpiEl.innerHTML = `
        <div class="obs2d-kpi-item"><span class="obs2d-kpi-lbl">Net Flux</span><span class="obs2d-kpi-val">${fmtCompact(phot.netFlux, 2)}</span></div>
        <div class="obs2d-kpi-item"><span class="obs2d-kpi-lbl">Raw Sum</span><span class="obs2d-kpi-val">${fmtCompact(phot.rawFlux, 2)}</span></div>
        <div class="obs2d-kpi-item"><span class="obs2d-kpi-lbl">Sky Med</span><span class="obs2d-kpi-val">${fmtCompact(phot.skyMedian, 2)}</span></div>
        <div class="obs2d-kpi-item"><span class="obs2d-kpi-lbl">Sky MAD</span><span class="obs2d-kpi-val">${fmtCompact(phot.skySigma, 2)}</span></div>
        <div class="obs2d-kpi-item"><span class="obs2d-kpi-lbl">S/N</span><span class="obs2d-kpi-val">${snrStr}</span></div>
        <div class="obs2d-kpi-item"><span class="obs2d-kpi-lbl">Ap / Sky px</span><span class="obs2d-kpi-val">${phot.aperturePixels} / ${phot.skyPixels}</span></div>
      `;
      this.drawHistogram(st);
      return;
    }
    const map = this.opts.getActiveMap();
    if (map && !hasPhotometry(map)) {
      // A simulated or logarithmic map: no flux, sky or S/N, and a sum of logarithms means nothing.
      const v = (x: number | undefined): string => (x !== undefined && Number.isFinite(x) ? fmtCompact(x, 2) : '--');
      const cells: Array<[string, string]> = [
        ['Pixels', st && Number.isFinite(st.finite_count) ? String(st.finite_count) : '--'],
        [isLogUnit(map.unit) ? 'Mean of log' : 'Mean', v(st?.mean)],
        ['Median', v(st?.median)],
        ['Scatter', v(st?.mad_rms)],
        ['Min', v(st?.min)],
        ['Max', v(st?.max)],
      ];
      this.statsKpiEl.innerHTML = cells
        .map(([l, x]) => `<div class="obs2d-kpi-item"><span class="obs2d-kpi-lbl">${l}</span><span class="obs2d-kpi-val">${x}</span></div>`)
        .join('');
      this.drawHistogram(st);
      return;
    }
    if (!st) {
      this.statsKpiEl.innerHTML = `
        <div class="obs2d-kpi-item"><span class="obs2d-kpi-lbl">Pixels</span><span class="obs2d-kpi-val">--</span></div>
        <div class="obs2d-kpi-item"><span class="obs2d-kpi-lbl">Sum</span><span class="obs2d-kpi-val">--</span></div>
        <div class="obs2d-kpi-item"><span class="obs2d-kpi-lbl">Mean</span><span class="obs2d-kpi-val">--</span></div>
        <div class="obs2d-kpi-item"><span class="obs2d-kpi-lbl">Median</span><span class="obs2d-kpi-val">--</span></div>
        <div class="obs2d-kpi-item"><span class="obs2d-kpi-lbl">MAD RMS</span><span class="obs2d-kpi-val">--</span></div>
        <div class="obs2d-kpi-item"><span class="obs2d-kpi-lbl">Peak / SNR</span><span class="obs2d-kpi-val">--</span></div>
      `;
      this.drawHistogram(null);
      return;
    }

    const stSnrTxt = Number.isFinite(st.snr) ? `${st.snr.toFixed(1)}σ` : 'N/A';
    const countTxt = Number.isFinite(st.finite_count) ? String(st.finite_count) : '--';
    this.statsKpiEl.innerHTML = `
      <div class="obs2d-kpi-item"><span class="obs2d-kpi-lbl">Pixels</span><span class="obs2d-kpi-val">${countTxt}</span></div>
      <div class="obs2d-kpi-item"><span class="obs2d-kpi-lbl">Sum</span><span class="obs2d-kpi-val">${fmtCompact(st.sum, 2)}</span></div>
      <div class="obs2d-kpi-item"><span class="obs2d-kpi-lbl">Mean</span><span class="obs2d-kpi-val">${fmtCompact(st.mean, 2)}</span></div>
      <div class="obs2d-kpi-item"><span class="obs2d-kpi-lbl">Median</span><span class="obs2d-kpi-val">${fmtCompact(st.median, 2)}</span></div>
      <div class="obs2d-kpi-item"><span class="obs2d-kpi-lbl">MAD RMS</span><span class="obs2d-kpi-val">${fmtCompact(st.mad_rms, 2)}</span></div>
      <div class="obs2d-kpi-item"><span class="obs2d-kpi-lbl">Peak / SNR</span><span class="obs2d-kpi-val">${fmtCompact(st.max, 1)} (${stSnrTxt})</span></div>
    `;
    this.drawHistogram(st);
  }

  private drawHistogram(st: RegionStatsPayload | null): void {
    const canvas = this.histCanvas;
    const rect = canvas.getBoundingClientRect();
    if (rect.width < 16 || rect.height < 16) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.floor(rect.width);
    const h = Math.floor(rect.height);
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const isLight = store.get().theme === 'light';
    ctx.fillStyle = isLight ? '#f9f9f9' : '#171717';
    ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = isLight ? 'rgba(0, 0, 0, 0.10)' : 'rgba(255, 255, 255, 0.10)';
    ctx.strokeRect(0.5, 0.5, w - 1, h - 1);

    if (!st || !Array.isArray(st.histogram_64) || !st.histogram_64.length) {
      ctx.fillStyle = isLight ? '#4b4b4b' : '#b4b4b4';
      ctx.font = `500 9px ${UI_SANS}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('Draw region for histogram', w * 0.5, h * 0.5);
      return;
    }

    const bins = st.histogram_64;
    let maxBin = 1;
    for (const c of bins) if (Number.isFinite(c) && c > maxBin) maxBin = c;
    const padX = 4;
    const padT = 12;
    const padB = 4;
    const pw = Math.max(8, w - padX * 2);
    const ph = Math.max(8, h - padT - padB);
    const bw = pw / bins.length;

    const logDenom = Math.log1p(maxBin);
    ctx.fillStyle = isLight ? '#059669' : '#34d399';
    for (let i = 0; i < bins.length; i++) {
      if (!Number.isFinite(bins[i]) || bins[i] <= 0) continue;
      const frac = logDenom > 0 ? Math.log1p(bins[i]) / logDenom : bins[i] / maxBin;
      const bh = Math.max(1.5, frac * ph);
      ctx.fillRect(padX + i * bw, padT + ph - bh, Math.max(1.2, bw - 0.35), bh);
    }

    ctx.fillStyle = isLight ? '#4b4b4b' : '#b4b4b4';
    ctx.font = `600 8px ${UI_MONO}`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText('Hist', 4, 2);
    ctx.textAlign = 'right';
    const edgeLo = Array.isArray(st.hist_edges) ? st.hist_edges[0] : Number.NaN;
    const edgeHi = Array.isArray(st.hist_edges) ? st.hist_edges[1] : Number.NaN;
    ctx.fillText(`${fmtCompact(edgeLo, 1)}..${fmtCompact(edgeHi, 1)}`, w - 4, 2);
  }

  private setPvSkeletonVisible(visible: boolean, label = 'Extracting Position-Velocity slit'): void {
    if (!this.pvSkeletonEl) return;
    if (visible) {
      this.pvSkeletonEl.innerHTML = renderSkeletonLines({
        label,
        widths: [44, 86, 68],
        includeTitle: true,
        compact: true,
      });
      this.pvSkeletonEl.hidden = false;
      this.pvSkeletonEl.style.display = 'flex';
    } else {
      this.pvSkeletonEl.hidden = true;
      this.pvSkeletonEl.style.display = 'none';
      this.pvSkeletonEl.innerHTML = '';
    }
  }

  private async fetchPvSlice(slit: Extract<Region2D, { kind: 'slit' }>): Promise<void> {
    const map = this.opts.getActiveMap();
    if (!map) {
      this.clearPvState({ hidePanel: true, metaText: 'Draw PV Slit across rotating disk' });
      return;
    }

    if (map?.pvSource === 'none') {
      this.clearPvState({
        hidePanel: false,
        metaText:
          map.pvNoneReason ??
          'PV diagram unavailable: 2D FITS image has no velocity axis (switch to 3D Sync or IFU Cube)',
      });
      this.pvPanelEl?.classList?.add('visible');
      return;
    }

    const seq = ++this.pvReqSeq;
    this.pvAbort?.abort();
    const controller = new AbortController();
    this.pvAbort = controller;

    this.pvPanelEl?.classList?.add('visible');
    if (this.pvMetaEl) {
      this.pvMetaEl.textContent = 'Extracting Position-Velocity slit…';
    }
    if (!this.lastPv) {
      this.setPvSkeletonVisible(true, 'Extracting Position-Velocity slit');
    }

    const isHostedCube = map.pvSource === 'hosted-cube' && typeof map.computeHostedPv === 'function';
    const isSnapshot = map.pvSource === 'snapshot' && Boolean(map.pvSnapshot);
    const payload = isSnapshot && map.pvSnapshot
      ? {
          slit: {
            x0: slit.x0,
            y0: slit.y0,
            x1: slit.x1,
            y1: slit.y1,
            width_px: slit.width_px,
          },
          source_mode: 'snapshot',
          map_width: map.width,
          map_height: map.height,
          view: map.pvSnapshot.view,
          half_extent_kpc: map.pvSnapshot.halfExtentKpc,
          scale: map.pvSnapshot.scale,
          demo_scale: map.pvSnapshot.demoScale,
          use_demo_if_unloaded: false,
          redshift: map.redshift ?? 0.05,
          distance_mpc: map.distanceMpc,
        }
      : {
          slit: {
            x0: slit.x0,
            y0: slit.y0,
            x1: slit.x1,
            y1: slit.y1,
            width_px: slit.width_px,
          },
          map_width: map.width,
          map_height: map.height,
          use_demo_if_unloaded: false,
          redshift: map.redshift ?? 0.05,
          distance_mpc: map.distanceMpc,
          ch_min: map.chMin,
          ch_max: map.chMax,
        };

    try {
      let json: {
        cube_name: string;
        flux_unit: string;
        pv: PvSlicePayload;
        elapsed_ms: number;
      };
      if (isHostedCube && map.computeHostedPv) {
        json = await map.computeHostedPv(
          {
            x0: slit.x0,
            y0: slit.y0,
            x1: slit.x1,
            y1: slit.y1,
            width_px: slit.width_px,
          },
          controller.signal,
        );
      } else {
        const res = await fetch(`${API_BASE}/api/regions/pv-slice`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: controller.signal,
          body: JSON.stringify(payload),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        json = (await res.json()) as {
          cube_name: string;
          flux_unit: string;
          pv: PvSlicePayload;
          elapsed_ms: number;
        };
      }
      if (this.destroyed || seq !== this.pvReqSeq) return;
      if (!json?.pv || typeof json.pv !== 'object') {
        throw new Error('Malformed PV response');
      }
      // A snapshot-mode cut must come from the object's own snapshot, never the server's built-in demo.
      if (isSnapshot && typeof json.cube_name === 'string' && json.cube_name.startsWith('demo-')) {
        throw new Error('PV needs a loaded snapshot or IFU cube');
      }
      this.lastPv = json.pv;
      this.lastPvCubeName = typeof json.cube_name === 'string' ? json.cube_name : '';
      this.lastPvUnit = typeof json.flux_unit === 'string' ? json.flux_unit : '';
      this.setPvSkeletonVisible(false);
      const pvW = Number.isFinite(json.pv.width_px) ? json.pv.width_px : 0;
      const wStr = Number.isInteger(pvW) ? pvW.toFixed(0) : pvW.toFixed(2);
      const lenStr = Number.isFinite(json.pv.slit_length_kpc) ? json.pv.slit_length_kpc.toFixed(1) : 'N/A';
      const paStr = Number.isFinite(json.pv.slit_pa_deg) ? json.pv.slit_pa_deg.toFixed(0) : 'N/A';
      const msStr = Number.isFinite(json.elapsed_ms) ? `${json.elapsed_ms.toFixed(1)} ms` : '';
      if (this.pvMetaEl) {
        setInlineParts(this.pvMetaEl, [`L = ${lenStr} kpc`, `PA ${paStr}°`, `w = ${wStr} px`, msStr]);
      }
      this.opts.onPvChange?.(json.pv, this.lastPvCubeName, this.lastPvUnit);
      if (this.pvRafId !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(this.pvRafId);
        this.pvRafId = null;
      }
      if (typeof requestAnimationFrame === 'function') {
        this.pvRafId = requestAnimationFrame(() => {
          this.pvRafId = null;
          if (this.destroyed || seq !== this.pvReqSeq) return;
          this.drawPvDiagram();
        });
      }
    } catch (err) {
      if (this.destroyed || controller.signal.aborted || seq !== this.pvReqSeq) return;
      const msg = err instanceof Error ? err.message : String(err);
      this.lastPv = null;
      this.lastPvCubeName = '';
      this.lastPvUnit = '';
      this.setPvSkeletonVisible(false);
      if (this.pvRafId !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(this.pvRafId);
      }
      this.pvRafId = null;
      this.clearPvCanvas();
      if (this.pvMetaEl) {
        this.pvMetaEl.textContent = `PV error: ${msg}`;
      }
      this.opts.onPvChange?.(null);
    } finally {
      if (this.pvAbort === controller) {
        this.pvAbort = null;
      }
    }
  }

  drawPvDiagram(): void {
    const pv = this.lastPv;
    const canvas = this.pvCanvas;
    if (!pv || !canvas) return;
    const rect = canvas.getBoundingClientRect();
    if (rect.width < 40 || rect.height < 40) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const W = Math.floor(rect.width);
    const H = Math.floor(rect.height);
    if (canvas.width !== Math.round(W * dpr) || canvas.height !== Math.round(H * dpr)) {
      canvas.width = Math.round(W * dpr);
      canvas.height = Math.round(H * dpr);
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const st = store.get();
    const isLight = st.theme === 'light';
    const isCvd = st.colorblindSafe;
    const cmapName = isCvd ? 'cividis' : st.transfer.colormap || 'magma';

    ctx.fillStyle = isLight ? '#ffffff' : '#171717';
    ctx.fillRect(0, 0, W, H);

    const padL = 52;
    const padR = 14;
    const padT = 12;
    const padB = 30;
    const plotW = Math.max(30, W - padL - padR);
    const plotH = Math.max(30, H - padT - padB);

    if (!isValidImageDataDimensions(pv.n_pos, pv.n_vel)) return;
    const nPos = pv.n_pos;
    const nVel = pv.n_vel;

    // Sort finite velocity channels ascending and determine whether velocity spacing is uniform
    const velAxis = pv.velocity_kms;
    const finiteOrder: number[] = [];
    for (let iv = 0; iv < nVel; iv++) {
      if (Number.isFinite(velAxis[iv])) {
        finiteOrder.push(iv);
      }
    }
    if (finiteOrder.length === 0) return;
    finiteOrder.sort((a, b) => velAxis[a] - velAxis[b]);
    const vMin = velAxis[finiteOrder[0]];
    const vMax = velAxis[finiteOrder[finiteOrder.length - 1]];
    const vSpan = Math.max(vMax - vMin, 1e-6);

    let isUniform = finiteOrder.length === nVel;
    if (isUniform && nVel > 2) {
      const avgStep = (vMax - vMin) / (nVel - 1);
      const tol = Math.max(1e-6, Math.abs(avgStep) * 1e-3);
      for (let k = 1; k < nVel; k++) {
        const dv = velAxis[finiteOrder[k]] - velAxis[finiteOrder[k - 1]];
        if (Math.abs(dv - avgStep) > tol) {
          isUniform = false;
          break;
        }
      }
    }

    const desiredNonUniformH = Math.max(nVel, Math.min(512, Math.max(nVel * 4, Math.round(plotH))));
    const rasterH =
      nVel === 1
        ? 1
        : isUniform
          ? nVel
          : typeof document === 'undefined' &&
              this.pvRasterBuf &&
              this.pvRasterBuf.width === nPos &&
              this.pvRasterBuf.height === nVel
            ? nVel
            : desiredNonUniformH;

    // Rasterize PV 2D array in physical velocity space onto uniform ascending rows
    if (!isValidImageDataDimensions(nPos, rasterH)) return;
    const pvCacheKey = `${nPos}x${rasterH}|${pv.vmin}|${pv.vmax}|${vMin}|${vMax}|${this.stretch}|${this.contrast}|${this.bias}|${cmapName}`;
    const pvCacheHit =
      this.pvRasterBuf !== null &&
      this.pvRasterValuesRef === pv.values &&
      this.pvRasterVelRef === pv.velocity_kms &&
      this.pvRasterCmapRef === cmapName &&
      this.pvRasterBuf.cacheKey === pvCacheKey;

    if (!pvCacheHit) {
      this.pvRasterBuf = ensureRasterBuffer(this.pvRasterBuf, nPos, rasterH);
      if (this.pvRasterBuf) {
        const img = this.pvRasterBuf.imageData;
        const data = img.data;
        const pvLo = Number.isFinite(pv.vmin) ? pv.vmin : 0;
        const pvHi =
          Number.isFinite(pv.vmax) && pv.vmax > pvLo
            ? pv.vmax
            : pvLo + Math.max(1e-38, Math.abs(pvLo) * 1e-6);
        const sctx = prepareStretchContext(
          pv.values,
          pvLo,
          pvHi,
          this.stretch,
          false,
          false,
          this.contrast,
          this.bias,
        );
        let cmapKeyObj = this.pvCmapKeyMap.get(cmapName);
        if (!cmapKeyObj) {
          cmapKeyObj = { cmapName };
          this.pvCmapKeyMap.set(cmapName, cmapKeyObj);
        }
        const rgbaTable = lut(cmapName);
        const rgbLut = getCachedRgbLut256(this.pvCmapLutCache, cmapKeyObj, (t) => {
          const idx = Math.max(0, Math.min(255, Math.round(t * 255))) * 4;
          return [rgbaTable[idx], rgbaTable[idx + 1], rgbaTable[idx + 2]];
        }, 1);
        const lastIdx = finiteOrder.length - 1;
        let hiCursor = lastIdx;
        for (let r = 0; r < rasterH; r++) {
          // Higher velocity at top of PV diagram (r = 0 -> vMax, r = rasterH - 1 -> vMin)
          const vTarget = rasterH === 1 ? vMax : vMax - (r / (rasterH - 1)) * vSpan;
          while (hiCursor > 0 && velAxis[finiteOrder[hiCursor - 1]] >= vTarget) {
            hiCursor--;
          }
          let c0 = finiteOrder[0];
          let c1 = c0;
          let alpha = 0;
          if (vTarget >= velAxis[finiteOrder[lastIdx]]) {
            c0 = finiteOrder[lastIdx];
            c1 = c0;
          } else if (vTarget > velAxis[finiteOrder[0]]) {
            const loIdx = Math.max(0, hiCursor - 1);
            c0 = finiteOrder[loIdx];
            c1 = finiteOrder[hiCursor];
            const v0 = velAxis[c0];
            const v1 = velAxis[c1];
            alpha = v1 > v0 ? Math.max(0, Math.min(1, (vTarget - v0) / (v1 - v0))) : 0;
          }
          const drawRowOff = r * nPos;
          const rowOff0 = c0 * nPos;
          const rowOff1 = c1 * nPos;
          const direct = c0 === c1 || alpha === 0;
          for (let ip = 0; ip < nPos; ip++) {
            const val = direct
              ? pv.values[rowOff0 + ip]
              : pv.values[rowOff0 + ip] * (1 - alpha) + pv.values[rowOff1 + ip] * alpha;
            const t = evalStretchValue(sctx, val);
            const lutIdx = t <= 0 ? 0 : t >= 1 ? 255 : (t * 255 + 0.5) | 0;
            const l = lutIdx * 3;
            const p = (drawRowOff + ip) * 4;
            data[p] = rgbLut[l];
            data[p + 1] = rgbLut[l + 1];
            data[p + 2] = rgbLut[l + 2];
            data[p + 3] = 255;
          }
        }
        this.pvRasterBuf.ctx.putImageData(img, 0, 0);
        this.pvRasterBuf.cacheKey = pvCacheKey;
        this.pvRasterValuesRef = pv.values;
        this.pvRasterVelRef = pv.velocity_kms;
        this.pvRasterCmapRef = cmapName;
      }
    }

    if (this.pvRasterBuf) {
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(this.pvRasterBuf.canvas, padL, padT, plotW, plotH);
    }

    const rawXMin = Array.isArray(pv.offset_kpc) ? pv.offset_kpc[0] : Number.NaN;
    const rawXMax = Array.isArray(pv.offset_kpc) ? pv.offset_kpc[pv.offset_kpc.length - 1] : Number.NaN;
    const xMin = Number.isFinite(rawXMin) ? rawXMin : -1;
    const xMax = Number.isFinite(rawXMax) ? rawXMax : 1;
    const xSpan = Math.max(xMax - xMin, 1e-6);

    const xOf = (kpc: number) => padL + ((kpc - xMin) / xSpan) * plotW;
    const yOf = (vel: number) => padT + (1 - (vel - vMin) / vSpan) * plotH;

    // Zero offset and zero velocity dashed crosshairs
    ctx.save();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.32)';
    ctx.setLineDash([3, 3]);
    ctx.lineWidth = 1;
    if (xMin < 0 && xMax > 0) {
      const x0 = xOf(0);
      ctx.beginPath();
      ctx.moveTo(x0, padT);
      ctx.lineTo(x0, padT + plotH);
      ctx.stroke();
    }
    if (vMin < 0 && vMax > 0) {
      const y0 = yOf(0);
      ctx.beginPath();
      ctx.moveTo(padL, y0);
      ctx.lineTo(padL + plotW, y0);
      ctx.stroke();
    }
    ctx.restore();

    // Overlaid rotation-curve velocity centroid trace
    ctx.save();
    ctx.strokeStyle = isCvd ? '#7ee8fa' : '#38bdf8';
    ctx.lineWidth = 2;
    ctx.beginPath();
    let started = false;
    const centroidLimit = Math.min(
      pv.n_pos,
      Array.isArray(pv.v_centroid_kms) ? pv.v_centroid_kms.length : 0,
      Array.isArray(pv.offset_kpc) ? pv.offset_kpc.length : 0,
    );
    for (let ip = 0; ip < centroidLimit; ip++) {
      const vc = pv.v_centroid_kms[ip];
      const offKpc = pv.offset_kpc[ip];
      if (vc === null || !Number.isFinite(vc) || !Number.isFinite(offKpc)) {
        started = false;
        continue;
      }
      const px = xOf(offKpc);
      const py = yOf(vc);
      if (!started) {
        ctx.moveTo(px, py);
        started = true;
      } else {
        ctx.lineTo(px, py);
      }
    }
    ctx.stroke();
    ctx.restore();

    // Border & ticks
    ctx.strokeStyle = isLight ? 'rgba(17, 19, 24, 0.35)' : 'rgba(255, 255, 255, 0.28)';
    ctx.lineWidth = 1;
    ctx.strokeRect(padL + 0.5, padT + 0.5, plotW - 1, plotH - 1);

    ctx.fillStyle = isLight ? '#2c313c' : '#cbd5e1';
    ctx.font = `500 9.5px ${UI_MONO}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (let i = 0; i <= 4; i++) {
      const val = xMin + (xSpan * i) / 4;
      ctx.fillText(val.toFixed(1), padL + (plotW * i) / 4, padT + plotH + 3);
    }
    ctx.font = `600 9.5px ${UI_SANS}`;
    ctx.fillText('Slit Offset [kpc]', padL + plotW * 0.5, padT + plotH + 15);

    ctx.font = `500 9.5px ${UI_MONO}`;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (let i = 0; i <= 4; i++) {
      const val = vMax - (vSpan * i) / 4;
      ctx.fillText(val.toFixed(0), padL - 5, padT + (plotH * i) / 4);
    }

    ctx.save();
    ctx.translate(12, padT + plotH * 0.5);
    ctx.rotate(-Math.PI / 2);
    ctx.font = `600 9.5px ${UI_SANS}`;
    ctx.textAlign = 'center';
    ctx.fillText('Velocity [km/s]', 0, 0);
    ctx.restore();

    // Legend badge
    ctx.fillStyle = isLight ? 'rgba(255, 255, 255, 0.92)' : 'rgba(23, 23, 23, 0.86)';
    ctx.fillRect(padL + 6, padT + 5, 118, 15);
    ctx.fillStyle = isLight ? '#0f4c81' : (isCvd ? '#7ee8fa' : '#38bdf8');
    ctx.font = `600 8.5px ${UI_MONO}`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(`vᵣₒₜ centroid (${this.lastPvUnit || 'flux'})`, padL + 10, padT + 12.5);
    void this.lastPvCubeName;
  }

  async exportActiveMapFits(btn?: HTMLButtonElement | null): Promise<void> {
    if (this.destroyed) return;
    const map = this.opts.getActiveMap();
    if (
      !map ||
      !Number.isFinite(map.width) ||
      !Number.isFinite(map.height) ||
      map.width <= 0 ||
      map.height <= 0 ||
      this.ruleReasons.export
    ) {
      this.opts.onNotify?.('No 2D map loaded', 'Render a map before exporting FITS');
      return;
    }

    // Busy state through disabled + aria-busy, so the button keeps its icon and label.
    if (btn) {
      btn.disabled = true;
      btn.setAttribute('aria-busy', 'true');
    }

    if (this.destroyed) return;
    this.exportFitsAbort?.abort();
    const exportCtrl = new AbortController();
    this.exportFitsAbort = exportCtrl;
    try {
      const res = await fetch(`${API_BASE}/api/export/fits-2d`, {
        method: 'POST',
        signal: exportCtrl.signal,
        ...mapPixelRequest(
          {
            field: map.fieldName || map.label || this.opts.scopeId,
            object_label: map.objectName || map.label || `CGS-${this.opts.scopeId}`,
            simcode: map.simcode,
            // one sentence per COMMENT card: a longer note would be cut inside a word
            notes: map.note ? [...(map.settings ?? []), ...noteLines(map.note)] : map.settings,
            bunit: formatMapUnitAscii(map.unit || 'dimensionless'),
            axis: map.projectionAxis,
            ...directFitsSkyFields(map),
            nx: map.width,
            ny: map.height,
            half_extent_kpc: Number.isFinite(map.halfExtentKpc) && map.halfExtentKpc > 0 ? map.halfExtentKpc : undefined,
            redshift: Number.isFinite(map.redshift) ? map.redshift : undefined,
            distance_mpc: Number.isFinite(map.distanceMpc) ? map.distanceMpc : undefined,
          },
          'values',
          cutMapPixels(map.values, map.width, [0, 0, map.width, map.height], !map.yUp),
        ),
      });
      if (this.destroyed || exportCtrl.signal.aborted) return;
      if (!res.ok) throw new Error(await responseError(res));

      const blob = await res.blob();
      if (this.destroyed || exportCtrl.signal.aborted) return;
      const slug = (map.label || this.opts.scopeId)
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_+|_+$/g, '')
        .slice(0, 64) || 'map';
      const filename = `halosight_${slug}_2d.fits`;
      if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
        throw new Error('Download unavailable in this environment');
      }
      const url = URL.createObjectURL(new Blob([blob], { type: 'application/fits' }));
      try {
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        this.scheduleObjectUrlRevoke(url, 4000);
      } catch (downloadErr) {
        try {
          URL.revokeObjectURL(url);
        } catch {
          // ignore revoke errors
        }
        throw downloadErr;
      }

      const shape = res.headers?.get?.('x-cgs-fits-shape') || `${map.width}x${map.height}`;
      this.opts.onNotify?.('Exported 2D FITS (WCS)', `${filename} (${shape})`);
    } catch (err) {
      if (this.destroyed || exportCtrl.signal.aborted) return;
      const msg = err instanceof Error ? err.message : String(err);
      this.opts.onNotify?.('FITS export failed', msg);
    } finally {
      if (this.exportFitsAbort === exportCtrl) {
        this.exportFitsAbort = null;
      }
      if (btn && !this.destroyed) {
        btn.disabled = Boolean(this.ruleReasons.export);
        btn.removeAttribute('aria-busy');
      }
    }
  }

  private toDs9Regions(): Ds9Region[] {
    return this.regions.map((r): Ds9Region => {
      const meta = {
        ...(r.label ? { label: r.label } : {}),
        ...(r.color ? { color: r.color } : {}),
        ...(r.exclude ? { exclude: true } : {}),
      };
      if (r.kind === 'circle') {
        return { kind: 'circle', cx: r.cx - 0.5, cy: r.cy - 0.5, r: r.r, ...meta };
      }
      if (r.kind === 'annulus') {
        return { kind: 'annulus', cx: r.cx - 0.5, cy: r.cy - 0.5, r_inner: r.r_inner, r_outer: r.r_outer, ...meta };
      }
      if (r.kind === 'box') {
        return { kind: 'box', cx: r.cx - 0.5, cy: r.cy - 0.5, width: r.width, height: r.height, angle_deg: r.angle_deg, ...meta };
      }
      if (r.kind === 'ellipse') {
        return { kind: 'ellipse', cx: r.cx - 0.5, cy: r.cy - 0.5, rx: r.rx, ry: r.ry, angle_deg: r.angle_deg, ...meta };
      }
      if (r.kind === 'polygon') {
        return { kind: 'polygon', vertices: r.vertices.map(([vx, vy]) => [vx - 0.5, vy - 0.5]), ...meta };
      }
      return { kind: 'slit', x0: r.x0 - 0.5, y0: r.y0 - 0.5, x1: r.x1 - 0.5, y1: r.y1 - 0.5, width_px: r.width_px, ...meta };
    });
  }

  private toDs9RegionItems(): Ds9RegionItem[] {
    return this.regions.map((r): Ds9RegionItem => {
      const meta = {
        ...(r.color ? { color: r.color } : {}),
        ...(r.label ? { text: r.label } : {}),
        ...(r.exclude ? { exclude: true } : {}),
      };
      if (r.kind === 'circle') {
        return { shape: 'circle', x: r.cx + 0.5, y: r.cy + 0.5, radius: r.r, unit: 'px', ...meta };
      }
      if (r.kind === 'annulus') {
        return { shape: 'annulus', x: r.cx + 0.5, y: r.cy + 0.5, rInner: r.r_inner, rOuter: r.r_outer, unit: 'px', ...meta };
      }
      if (r.kind === 'box') {
        return {
          shape: 'box',
          x: r.cx + 0.5,
          y: r.cy + 0.5,
          width: r.width,
          height: r.height,
          angleDeg: r.angle_deg,
          unit: 'px',
          ...meta,
        };
      }
      if (r.kind === 'ellipse') {
        return {
          shape: 'ellipse',
          x: r.cx + 0.5,
          y: r.cy + 0.5,
          rx: r.rx,
          ry: r.ry,
          angleDeg: r.angle_deg,
          unit: 'px',
          ...meta,
        };
      }
      if (r.kind === 'polygon') {
        return { shape: 'polygon', vertices: r.vertices.map(([vx, vy]) => [vx + 0.5, vy + 0.5]), ...meta };
      }
      return {
        shape: 'line',
        x1: r.x0 + 0.5,
        y1: r.y0 + 0.5,
        x2: r.x1 + 0.5,
        y2: r.y1 + 0.5,
        lineWidth: r.width_px,
        ...meta,
      };
    });
  }

  private ds9ItemCoordToRegionPx(
    x: number,
    y: number,
    frame: Ds9RegionFrame,
    wcs?: WcsParams,
  ): [number, number] | null {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    if (frame === 'fk5' || frame === 'icrs') {
      if (!wcs) return null;
      const px = skyToPixel(wcs, x, y);
      if (!px || !Number.isFinite(px.x) || !Number.isFinite(px.y)) return null;
      return [px.x + 0.5, px.y + 0.5];
    }
    return [x - 0.5, y - 0.5];
  }

  private ds9ItemLengthToPx(
    value: number,
    unit: Ds9LengthUnit | undefined,
    frame: Ds9RegionFrame,
    wcs?: WcsParams,
  ): number | null {
    if (!Number.isFinite(value)) return null;
    const resolvedUnit = unit ?? (frame === 'fk5' || frame === 'icrs' ? 'deg' : 'px');
    if (resolvedUnit === 'px') return value;
    if (!wcs) return null;
    const arcsecPerPx = wcsPixelScaleArcsec(wcs);
    if (!Number.isFinite(arcsecPerPx) || arcsecPerPx <= 0) return null;
    const arcsec =
      resolvedUnit === 'arcsec' ? value : resolvedUnit === 'arcmin' ? value * 60 : value * 3600;
    const px = arcsec / arcsecPerPx;
    return Number.isFinite(px) ? px : null;
  }

  private ds9ItemLengthToArcsec(
    value: number,
    unit: Ds9LengthUnit | undefined,
    frame: Ds9RegionFrame,
  ): number | null {
    if (!Number.isFinite(value)) return null;
    const resolvedUnit = unit ?? (frame === 'fk5' || frame === 'icrs' ? 'deg' : 'px');
    if (resolvedUnit === 'px') return null;
    const arcsec = resolvedUnit === 'arcsec' ? value : resolvedUnit === 'arcmin' ? value * 60 : value * 3600;
    return Number.isFinite(arcsec) ? arcsec : null;
  }

  private fromDs9RegionItem(item: Ds9RegionItem, wcs?: WcsParams): Region2D | null {
    const frame: Ds9RegionFrame = item.frame ?? 'image';
    const isSky = frame === 'fk5' || frame === 'icrs';
    const meta: Region2DMeta = {
      ...(item.text ? { label: item.text } : {}),
      ...(item.color ? { color: item.color } : {}),
      ...(item.exclude ? { exclude: true } : {}),
    };

    if (item.shape === 'circle') {
      const pt = this.ds9ItemCoordToRegionPx(item.x, item.y, frame, wcs);
      if (!pt) return null;
      const rArcsec = this.ds9ItemLengthToArcsec(item.radius, item.unit, frame);
      if (isSky && wcs && rArcsec !== null) {
        if (!Number.isFinite(rArcsec) || rArcsec <= 0) return null;
        const jac = computeLocalSkyJacobian(wcs, pt[0] - 0.5, pt[1] - 0.5);
        const inv = jac ? invert2x2(jac) : null;
        if (!inv) return null;
        const t = transformEllipse2x2(inv, rArcsec, rArcsec, 0);
        if (!Number.isFinite(t.rx) || !Number.isFinite(t.ry) || t.rx <= 0 || t.ry <= 0) return null;
        if (t.isCircular) {
          return { kind: 'circle', cx: pt[0], cy: pt[1], r: 0.5 * (t.rx + t.ry), ...meta };
        }
        return {
          kind: 'ellipse',
          cx: pt[0],
          cy: pt[1],
          rx: t.rx,
          ry: t.ry,
          angle_deg: Number.isFinite(t.angleDeg) ? t.angleDeg : 0,
          ...meta,
        };
      }
      const r = this.ds9ItemLengthToPx(item.radius, item.unit, frame, wcs);
      if (r === null || !Number.isFinite(r) || r <= 0) return null;
      return { kind: 'circle', cx: pt[0], cy: pt[1], r, ...meta };
    }
    if (item.shape === 'annulus') {
      const pt = this.ds9ItemCoordToRegionPx(item.x, item.y, frame, wcs);
      const rIn = this.ds9ItemLengthToPx(item.rInner, item.unit, frame, wcs);
      const rOut = this.ds9ItemLengthToPx(item.rOuter, item.unit, frame, wcs);
      if (
        !pt ||
        rIn === null ||
        rOut === null ||
        !Number.isFinite(rIn) ||
        !Number.isFinite(rOut) ||
        rIn < 0 ||
        rOut <= rIn
      ) {
        return null;
      }
      return { kind: 'annulus', cx: pt[0], cy: pt[1], r_inner: rIn, r_outer: rOut, ...meta };
    }
    if (item.shape === 'box') {
      const pt = this.ds9ItemCoordToRegionPx(item.x, item.y, frame, wcs);
      if (!pt) return null;
      const wArcsec = this.ds9ItemLengthToArcsec(item.width, item.unit, frame);
      const hArcsec = this.ds9ItemLengthToArcsec(item.height, item.unit, frame);
      const angleDeg = Number.isFinite(item.angleDeg) ? item.angleDeg : 0;
      if (isSky && wcs && wArcsec !== null && hArcsec !== null) {
        if (!Number.isFinite(wArcsec) || !Number.isFinite(hArcsec) || wArcsec <= 0 || hArcsec <= 0) return null;
        const jac = computeLocalSkyJacobian(wcs, pt[0] - 0.5, pt[1] - 0.5);
        const inv = jac ? invert2x2(jac) : null;
        if (!inv) return null;
        const t = transformBox2x2(inv, wArcsec, hArcsec, angleDeg);
        if (t.isBox) {
          if (!Number.isFinite(t.width) || !Number.isFinite(t.height) || t.width <= 0 || t.height <= 0) return null;
          return {
            kind: 'box',
            cx: pt[0],
            cy: pt[1],
            width: t.width,
            height: t.height,
            angle_deg: Number.isFinite(t.angleDeg) ? t.angleDeg : 0,
            ...meta,
          };
        }
        const [ux, uy] = t.u;
        const [vx, vy] = t.v;
        if (![ux, uy, vx, vy].every(Number.isFinite)) return null;
        return {
          kind: 'polygon',
          vertices: [
            [pt[0] - ux - vx, pt[1] - uy - vy],
            [pt[0] + ux - vx, pt[1] + uy - vy],
            [pt[0] + ux + vx, pt[1] + uy + vy],
            [pt[0] - ux + vx, pt[1] - uy + vy],
          ],
          ...meta,
        };
      }
      const w = this.ds9ItemLengthToPx(item.width, item.unit, frame, wcs);
      const h = this.ds9ItemLengthToPx(item.height, item.unit, frame, wcs);
      if (w === null || h === null || !Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return null;
      return { kind: 'box', cx: pt[0], cy: pt[1], width: w, height: h, angle_deg: angleDeg, ...meta };
    }
    if (item.shape === 'ellipse') {
      const pt = this.ds9ItemCoordToRegionPx(item.x, item.y, frame, wcs);
      if (!pt) return null;
      const rxArcsec = this.ds9ItemLengthToArcsec(item.rx, item.unit, frame);
      const ryArcsec = this.ds9ItemLengthToArcsec(item.ry, item.unit, frame);
      const angleDeg = Number.isFinite(item.angleDeg) ? item.angleDeg : 0;
      if (isSky && wcs && rxArcsec !== null && ryArcsec !== null) {
        if (!Number.isFinite(rxArcsec) || !Number.isFinite(ryArcsec) || rxArcsec <= 0 || ryArcsec <= 0) return null;
        const jac = computeLocalSkyJacobian(wcs, pt[0] - 0.5, pt[1] - 0.5);
        const inv = jac ? invert2x2(jac) : null;
        if (!inv) return null;
        const t = transformEllipse2x2(inv, rxArcsec, ryArcsec, angleDeg);
        if (!Number.isFinite(t.rx) || !Number.isFinite(t.ry) || t.rx <= 0 || t.ry <= 0) return null;
        return {
          kind: 'ellipse',
          cx: pt[0],
          cy: pt[1],
          rx: t.rx,
          ry: t.ry,
          angle_deg: Number.isFinite(t.angleDeg) ? t.angleDeg : 0,
          ...meta,
        };
      }
      const rx = this.ds9ItemLengthToPx(item.rx, item.unit, frame, wcs);
      const ry = this.ds9ItemLengthToPx(item.ry, item.unit, frame, wcs);
      if (rx === null || ry === null || !Number.isFinite(rx) || !Number.isFinite(ry) || rx <= 0 || ry <= 0) return null;
      return { kind: 'ellipse', cx: pt[0], cy: pt[1], rx, ry, angle_deg: angleDeg, ...meta };
    }
    if (item.shape === 'polygon') {
      const vertices: Array<[number, number]> = [];
      for (const [vx, vy] of item.vertices) {
        const pt = this.ds9ItemCoordToRegionPx(vx, vy, frame, wcs);
        if (!pt) return null;
        vertices.push(pt);
      }
      if (vertices.length < 3) return null;
      return { kind: 'polygon', vertices, ...meta };
    }
    if (item.shape === 'line') {
      const p1 = this.ds9ItemCoordToRegionPx(item.x1, item.y1, frame, wcs);
      const p2 = this.ds9ItemCoordToRegionPx(item.x2, item.y2, frame, wcs);
      if (!p1 || !p2) return null;
      const lineWidth =
        typeof item.lineWidth === 'number' && Number.isFinite(item.lineWidth) && item.lineWidth > 0
          ? item.lineWidth
          : 3;
      return {
        kind: 'slit',
        x0: p1[0],
        y0: p1[1],
        x1: p2[0],
        y1: p2[1],
        width_px: lineWidth,
        ...meta,
      };
    }
    if (item.shape === 'point' || item.shape === 'text') {
      const pt = this.ds9ItemCoordToRegionPx(item.x, item.y, frame, wcs);
      if (!pt) return null;
      return {
        kind: 'circle',
        cx: pt[0],
        cy: pt[1],
        r: item.shape === 'point' ? 2.5 : 2.0,
        ...meta,
      };
    }
    return null;
  }

  private refreshDs9ExportText(): void {
    const map = this.opts.getActiveMap();
    const wcs = (map && this.resolveMapWcs(map)) ?? undefined;
    this.ds9FrameSelectEl.querySelectorAll<HTMLOptionElement>('option').forEach((o) => {
      o.disabled = !wcs && (o.value === 'fk5' || o.value === 'icrs');
    });
    if (!wcs && (this.ds9CoordFrame === 'fk5' || this.ds9CoordFrame === 'icrs')) {
      this.ds9CoordFrame = 'image';
      this.ds9FrameSelectEl.value = 'image';
    }
    const text =
      this.ds9CoordFrame === 'physical'
        ? serializeDs9RegionFile(this.toDs9RegionItems(), { frame: 'physical' })
        : exportDs9Regions(this.toDs9Regions(), {
            frame: this.ds9CoordFrame as Ds9CoordFrame,
            wcs,
          });
    this.ds9Textarea.value = text;
    this.ds9StatusEl.textContent = `${this.regions.length} region(s) (${this.ds9CoordFrame})`;
  }

  private ds9FocusTrap: ModalFocusTrap | null = null;

  private async openDs9Dialog(): Promise<void> {
    if (this.destroyed) return;
    const activeEl = typeof document !== 'undefined' ? (document.activeElement as HTMLElement | null) : null;
    const triggerBtn = this.toolbarEl.querySelector<HTMLButtonElement>('[data-obs2d-ds9]');
    this.ds9ReturnFocusEl = activeEl && activeEl !== document.body ? activeEl : triggerBtn;
    this.ds9OverlayEl.classList.add('open');
    (this.ds9FocusTrap ??= new ModalFocusTrap(this.ds9OverlayEl)).activate({ focusFirst: false });
    this.ds9FrameSelectEl.value = this.ds9CoordFrame;
    this.refreshDs9ExportText();
    this.ds9Textarea.focus();
  }

  private closeDs9Dialog(): void {
    this.ds9FocusTrap?.deactivate({ restoreFocus: false });
    const wasOpen = this.ds9OverlayEl?.classList.contains('open') ?? false;
    this.ds9Textarea?.blur();
    this.ds9OverlayEl?.classList.remove('open');
    if (wasOpen) {
      const target =
        (this.ds9ReturnFocusEl && this.ds9ReturnFocusEl.isConnected ? this.ds9ReturnFocusEl : null) ??
        this.toolbarEl?.querySelector<HTMLButtonElement>('[data-obs2d-ds9]');
      this.ds9ReturnFocusEl = null;
      target?.focus();
    }
  }

  /** Parse and import raw DS9 v4.1 `.reg` text directly; returns true iff at least one region was imported. */
  importDs9Text(rawInput: string, opts?: { notify?: boolean }): boolean {
    if (this.destroyed) return false;
    const safeInput = typeof rawInput === 'string' ? rawInput : '';
    const raw = safeInput.trim();
    this.ds9Textarea.value = safeInput;
    if (!raw) {
      this.ds9StatusEl.textContent = 'Paste DS9 .reg text above before importing';
      return false;
    }
    const map = this.opts.getActiveMap();
    const wcs = (map && this.resolveMapWcs(map)) ?? undefined;
    const strictParsed = parseDs9RegionFile(raw);
    const imported: Region2D[] = [];
    let missingWcsCount = 0;
    for (const item of strictParsed.regions) {
      const converted = this.fromDs9RegionItem(item, wcs);
      if (converted) {
        imported.push(converted);
      } else if ((item.frame === 'fk5' || item.frame === 'icrs') && !wcs) {
        missingWcsCount++;
      }
    }
    if (imported.length === 0) {
      this.ds9StatusEl.textContent =
        missingWcsCount > 0
          ? `WCS required to import ${strictParsed.frame} regions`
          : strictParsed.warnings[0] ?? 'No valid DS9 regions found';
      return false;
    }
    const resolvedFrame: Ds9RegionFrame = strictParsed.frame;
    this.ds9CoordFrame = resolvedFrame;
    this.ds9FrameSelectEl.value = resolvedFrame;
    this.regions = imported;
    this.activeRegionIdx = imported.length - 1;
    this.ensureHistory().commit(this.regions, this.activeRegionIdx);
    this.syncRegionHistoryUi();
    const active = this.regions[this.activeRegionIdx];
    this.lastPhotometry = this.computeActivePhotometry(map, active);
    if (active && active.kind === 'ellipse') {
      this.clearRegionStats(['ELLIPSE', 'Region stats unavailable']);
    } else {
      this.clearRegionStats();
    }
    this.renderStatsPanel();
    this.closeDs9Dialog();
    this.opts.onRedraw();
    if (active && active.kind !== 'ellipse') {
      void this.fetchRegionStats(active);
    }
    if (active && active.kind === 'slit' && this.opts.enablePvSlit) {
      void this.fetchPvSlice(active);
    } else if (this.hasActiveOrPendingPv()) {
      this.clearPvState({ hidePanel: true });
    }
    if (opts?.notify !== false) {
      this.opts.onNotify?.('Imported DS9 .reg regions', `${imported.length} region(s) (${resolvedFrame})`);
    }
    return true;
  }

  private async importDs9FromTextarea(): Promise<void> {
    this.importDs9Text(this.ds9Textarea.value);
  }

  /** Contours are drawn again with every new map, so the same reason is given once until they are drawn or switched on again. */
  private notifyNoContours(reason: string): void {
    if (reason === this.noContoursReason) return;
    this.noContoursReason = reason;
    this.opts.onNotify?.('No contours', reason);
  }

  private async fetchContours(): Promise<void> {
    if (this.destroyed) return;
    const map = this.opts.getActiveMap();
    if (!map || !Number.isFinite(map.width) || !Number.isFinite(map.height) || map.width < 2 || map.height < 2) {
      this.contourLevels = [];
      this.opts.onRedraw();
      return;
    }
    const seq = ++this.contourReqSeq;
    this.contourAbort?.abort();
    if (map.width * map.height > MAX_CONTOUR_PIXELS) {
      this.contourLevels = [];
      this.opts.onRedraw();
      this.notifyNoContours(`This tool works on maps up to 1024 px. This map has ${map.width} x ${map.height} px`);
      return;
    }
    const controller = new AbortController();
    this.contourAbort = controller;

    try {
      const res = await fetch(`${API_BASE}/api/regions/contours`, {
        method: 'POST',
        signal: controller.signal,
        ...mapPixelRequest(
          {
            width: map.width,
            height: map.height,
            map_source: map.label,
            auto_levels: this.contourMode,
            num_levels: this.contourMode === 'sigma' ? 3 : 5,
            smooth_sigma_px: 0.8,
          },
          'data',
          cutMapPixels(map.values, map.width, [0, 0, map.width, map.height]),
        ),
      });
      if (!res.ok) throw new Error(await responseError(res));
      const json = (await res.json()) as Partial<ContoursResponsePayload>;
      if (this.destroyed || seq !== this.contourReqSeq || !this.showContours) return;
      this.noContoursReason = '';
      this.contourLevels = Array.isArray(json?.levels) ? json.levels : [];
      this.contourMapShape = [
        typeof json?.width === 'number' && Number.isFinite(json.width) && json.width > 0 ? json.width : map.width,
        typeof json?.height === 'number' && Number.isFinite(json.height) && json.height > 0 ? json.height : map.height,
      ];
      this.opts.onRedraw();
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') return;
      if (this.destroyed || seq !== this.contourReqSeq) return;
      this.contourLevels = [];
      this.opts.onRedraw();
      this.notifyNoContours(err instanceof Error ? err.message : String(err));
    } finally {
      if (this.contourAbort === controller) {
        this.contourAbort = null;
      }
    }
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.setMoreMenuOpen?.(false);
    this.cancelActivePointerEdit?.();
    this.cancelActivePointerEdit = null;
    this.blinkPausedByDeactivation = false;
    this.blinkCtrl?.dispose();
    this.ds9FocusTrap?.deactivate({ restoreFocus: false });
    this.ds9FocusTrap = null;
    this.ds9OverlayEl?.classList.remove('open');
    this.ds9ReturnFocusEl = null;
    this.redrawScheduler?.cancel();
    if (this.drawerRafId != null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.drawerRafId);
      this.drawerRafId = null;
    }
    if (this.pvRafId != null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.pvRafId);
      this.pvRafId = null;
    }
    if (this.keydownHandler && typeof window !== 'undefined') {
      window.removeEventListener('keydown', this.keydownHandler);
    }
    this.unsubStore?.();
    this.unsubStore = null;
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.statsAbort?.abort();
    this.statsAbort = null;
    this.pvAbort?.abort();
    this.pvAbort = null;
    this.contourAbort?.abort();
    this.contourAbort = null;
    this.exportFitsAbort?.abort();
    this.exportFitsAbort = null;
    if (this.revokeTimers) {
      for (const timer of this.revokeTimers) {
        clearTimeout(timer);
      }
      this.revokeTimers.clear();
    }
    if (this.pendingObjectUrls) {
      for (const url of this.pendingObjectUrls) {
        try {
          URL.revokeObjectURL(url);
        } catch {
          // ignore revoke errors
        }
      }
      this.pendingObjectUrls.clear();
    }
    this.pvCmapKeyMap?.clear();
    this.pvRasterValuesRef = null;
    this.pvRasterVelRef = null;
    this.pvRasterCmapRef = null;
  }
}
