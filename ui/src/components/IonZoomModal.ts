import '../styles/ion-zoom-export-glass.css';
import '../styles/ion-zoom-modal.css';
import { consumeEscapeEvent } from '../lib/modalOverlayGuard';
import {
  API_BASE,
  exportSpectrumFile,
  formatPhysicalLength,
  getPhysicalRayBounds,
  unitToKpcFactor,
  type HostedComponentDetail,
  type HostedSightlineMeta,
} from '../api/client';
import { SPECTRA_LINE_CATALOG } from '../data/catalog';
import { findCatalogLine } from '../lib/lineCatalog';
import { settingsStore } from '../state/settingsStore';
import {
  computeSembachSavageKinematics,
  drawContinuumOverlay,
  fitLegendreContinuum,
  resolveContinuumFluxErr,
  suggestContinuumWindows,
  type ContinuumFitResult,
  type ContinuumWindow,
  type SembachSavageKinematics,
} from '../lib/continuumFit';
import {
  computeKinematics,
  copyTextToClipboard,
  formatLatexTable,
  formatThermalDecompLatex,
  formatThermalRegimeLabel,
  getIonAtomicLine,
  getIonAtomicMassAmu,
  matchAndDecomposeComponents,
  restWavelengthToVelocity,
  snrPerPixel,
  TWO_KB_OVER_MP_KMS2_PER_K,
  velocityToRestWavelength,
  type KinematicsResult,
  type ThermalComponentInput,
  type ThermalMatchedComponent,
  type ThermalRegime,
} from '../lib/kinematics';
import {
  formatObservedWavelengthA,
  getObservatoryState,
  isInObservatoryBand,
  observedWavelengthA,
  subscribeObservatory,
} from '../lib/observatories';
import {
  LINE_LIST_PRESETS,
  effectiveLineRedshift,
  formatDeltaVelocityKms,
  formatRedshiftReadout,
  getLineListPreset,
  layoutLineTickLabels,
  projectPresetLinesInWindow,
  recommendedPresetForBand,
  resolveLineOverlayAnchorRedshift,
  snapBackAccumulateRedshift,
  velocityOffsetFromRedshiftKms,
  type LineListAnchorMode,
  type LineListPresetId,
} from '../lib/lineListOverlay';
import { store } from '../state/store';
import {
  createCachedThemePalette,
  createRafScheduler,
  ensureStaticLayer,
  type OffscreenStaticLayer,
  type RafScheduler,
} from '../utils/canvasPerf';
import { formatLutOutOfRangeAxes } from '../lib/lutClampNotice';
import type {
  IonSpectrum,
  SightlineAnomalyFlag,
  SightlineProvenanceCapsule,
  SpectralBand,
  StudioState,
  VoigtComponent,
} from '../types';
import { uisfx } from '../utils/uisfx';
import { drawMathText, escapeHtml, formatMathHtml, spaceIonLabel } from '../utils/mathFormat';
import { iconSvg } from './IconSprite';

import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { UI_SANS, UI_MONO } from '../utils/typography';
const C_KMS = 299792.458;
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
  lsfCompareStroke: string;
  lineTickStroke: string;
  lineTickActiveStroke: string;
  lineLabelBg: string;
  lineLabelBorder: string;
  lineLabelActiveBorder: string;
  lineLabelText: string;
  bandColor: Record<SpectralBand, string>;
  compColors: string[];
  cogTrackColors: [string, string, string];
  cogRegimeFills: [string, string, string];
  cogRegimeText: [string, string, string];
  cogDiamondFill: string;
  cogDiamondStroke: string;
  cogTooltipBg: string;
}

export type IonZoomViewMode = 'voigt' | 'cog' | 'thermal';

interface ThermalPlotPoint {
  match: ThermalMatchedComponent;
  sx: number;
  sy: number;
  color: string;
}

interface ThermalCanvasLayout {
  w: number;
  h: number;
  plotX: number;
  plotY: number;
  plotW: number;
  plotH: number;
  xMax: number;
  yMax: number;
  pts: ThermalPlotPoint[];
}

const PREFERRED_METAL_PARTNERS: ReadonlyArray<string> = [
  'CIV_1548',
  'OVI_1032',
  'MgII_2796',
  'SiIV_1394',
  'SiIV_1403',
  'SiIII_1206',
  'CIII_977',
  'CII_1335',
  'SiII_1260',
  'NV_1239',
  'NeVIII_770',
  'OVII_21.6',
  'OVIII_18.97',
  'FeXVII_15.01',
];

const THERMAL_ISO_LOG_T: ReadonlyArray<number> = [4.0, 4.5, 5.0, 5.5];
const VALID_THERMAL_REGIMES: ReadonlySet<ThermalRegime> = new Set<ThermalRegime>([
  'thermally_dominated',
  'mixed',
  'turbulence_dominated',
  'upper_limit_thermal',
  'multiphase_unresolved',
]);

function finiteOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

interface LsfComparePreset {
  id: string;
  label: string;
  shortLabel: string;
  resolvingPower: number;
}

const LSF_COMPARE_PRESETS: ReadonlyArray<LsfComparePreset> = [
  { id: 'off', label: 'Off', shortLabel: 'Off', resolvingPower: 0 },
  { id: '18000', label: 'HST/COS (18k)', shortLabel: 'HST/COS 18k', resolvingPower: 18000 },
  { id: '45000', label: 'Keck/HIRES (45k)', shortLabel: 'HIRES 45k', resolvingPower: 45000 },
  { id: '60000', label: 'HWO/LUMOS (60k)', shortLabel: 'HWO 60k', resolvingPower: 60000 },
  { id: '3000', label: 'Athena X-IFU (3k)', shortLabel: 'X-IFU 3k', resolvingPower: 3000 },
  { id: '100000', label: 'E-ELT (100k)', shortLabel: 'E-ELT 100k', resolvingPower: 100000 },
];

interface LsfCompareStats {
  preset: LsfComparePreset;
  fwhmKms: number;
  activeFwhmKms: number;
  cmpDv90: number;
  activeDv90: number;
  cmpTroughs: number;
  activeTroughs: number;
}

function formatFwhmKms(fwhmKms: number): string {
  if (!Number.isFinite(fwhmKms) || fwhmKms <= 0) return '0.0';
  return fwhmKms >= 100 ? fwhmKms.toFixed(0) : fwhmKms.toFixed(1);
}

/**
 * Convolve exact intrinsic absorption flux `exp(-tau_intrinsic)` on `vGrid`
 * with a Gaussian LSF matching resolving power `R_cmp`
 * (`FWHM_kms = c / R_cmp`, `sigma_kms = FWHM_kms / 2.35482`).
 */
function convolveFluxGaussianLsf(
  vGrid: Float32Array,
  intrinsicFlux: ArrayLike<number>,
  resolvingPower: number,
): Float32Array {
  const n = Math.min(vGrid.length, intrinsicFlux.length);
  const out = new Float32Array(n);
  if (n === 0) return out;
  if (n < 3 || !Number.isFinite(resolvingPower) || resolvingPower <= 0) {
    for (let i = 0; i < n; i++) out[i] = Number(intrinsicFlux[i]);
    return out;
  }

  const fwhmKms = C_KMS / resolvingPower;
  const sigmaKms = fwhmKms * FWHM_TO_SIGMA;
  const dvAvg = Math.abs(vGrid[n - 1] - vGrid[0]) / Math.max(1, n - 1);
  if (!(dvAvg > 0) || sigmaKms < 0.15 * dvAvg) {
    for (let i = 0; i < n; i++) out[i] = Number(intrinsicFlux[i]);
    return out;
  }

  // Exact Gaussian kernel convolution with continuum-edge clamping
  const sigmaPix = sigmaKms / dvAvg;
  const halfW = Math.max(1, Math.min(Math.floor(n / 2), Math.ceil(4.5 * sigmaPix)));
  const inv2s2 = 0.5 / (sigmaKms * sigmaKms);

  // Fast path for uniform grids (standard 601-pixel velocity grid)
  let isUniform = true;
  const dvTol = 0.01 * dvAvg;
  for (let i = 1; i < n; i++) {
    if (Math.abs(Math.abs(vGrid[i] - vGrid[i - 1]) - dvAvg) > dvTol) {
      isUniform = false;
      break;
    }
  }

  if (isUniform) {
    const kernel = new Float64Array(halfW * 2 + 1);
    let kSum = 0;
    for (let k = -halfW; k <= halfW; k++) {
      const dv = k * dvAvg;
      const w = Math.exp(-dv * dv * inv2s2);
      kernel[k + halfW] = w;
      kSum += w;
    }
    const invKSum = kSum > 0 ? 1 / kSum : 1;
    for (let j = 0; j < kernel.length; j++) kernel[j] *= invKSum;

    for (let i = 0; i < n; i++) {
      let acc = 0;
      for (let k = -halfW; k <= halfW; k++) {
        const idx = i + k < 0 ? 0 : i + k > n - 1 ? n - 1 : i + k;
        const fVal = Number(intrinsicFlux[idx]);
        acc += (Number.isFinite(fVal) ? fVal : 1.0) * kernel[k + halfW];
      }
      out[i] = acc;
    }
    return out;
  }

  // General non-uniform velocity grid fallback
  const maxReach = 4.5 * sigmaKms;
  for (let i = 0; i < n; i++) {
    const vi = vGrid[i];
    let acc = 0;
    let wSum = 0;
    for (let j = 0; j < n; j++) {
      const dv = vGrid[j] - vi;
      if (Math.abs(dv) > maxReach) continue;
      const wPix =
        j === 0
          ? Math.abs(vGrid[1] - vGrid[0])
          : j === n - 1
            ? Math.abs(vGrid[n - 1] - vGrid[n - 2])
            : 0.5 * Math.abs(vGrid[j + 1] - vGrid[j - 1]);
      const w = Math.exp(-dv * dv * inv2s2) * Math.max(1e-6, wPix);
      const fVal = Number(intrinsicFlux[j]);
      acc += (Number.isFinite(fVal) ? fVal : 1.0) * w;
      wSum += w;
    }
    out[i] = wSum > 0 ? acc / wSum : 1.0;
  }
  return out;
}

/**
 * Count distinct resolved absorption troughs on a noiseless LSF-convolved
 * continuum-normalized spectrum `F(v)` using a depth + prominence + FWHM separation criterion.
 */
function countResolvedTroughs(
  vGrid: Float32Array,
  flux: ArrayLike<number>,
  fwhmKms: number,
): number {
  const n = Math.min(vGrid.length, flux.length);
  if (n < 3) return 0;

  const depth = new Float64Array(n);
  let maxDepth = 0;
  for (let i = 0; i < n; i++) {
    const f = Number(flux[i]);
    const d = Number.isFinite(f) ? Math.max(0, 1 - f) : 0;
    depth[i] = d;
    if (d > maxDepth) maxDepth = d;
  }
  const minDepth = 0.04;
  if (maxDepth < minDepth) return 0;

  // Detect local absorption-depth maxima (handling flat saturated plateaus cleanly)
  const candidates: Array<{ idx: number; v: number; d: number }> = [];
  let i = 1;
  while (i < n - 1) {
    if (depth[i] < minDepth) {
      i++;
      continue;
    }
    let j = i;
    while (j + 1 < n - 1 && Math.abs(depth[j + 1] - depth[i]) <= 1e-4) {
      j++;
    }
    if (depth[i] >= depth[i - 1] && depth[j] >= depth[j + 1] && (depth[i] > depth[i - 1] || depth[j] > depth[j + 1])) {
      const mid = Math.floor((i + j) * 0.5);
      candidates.push({ idx: mid, v: vGrid[mid], d: depth[mid] });
    }
    i = j + 1;
  }

  if (candidates.length <= 1) return candidates.length;

  // Merge unresolved adjacent troughs iteratively (shallow saddle or sub-resolution spacing)
  const minSepKms = Math.max(4.0, 0.7 * (Number.isFinite(fwhmKms) && fwhmKms > 0 ? fwhmKms : 5.0));
  const minProm = 0.025;
  const kept = [...candidates];

  let merged = true;
  while (merged && kept.length > 1) {
    merged = false;
    for (let k = 0; k < kept.length - 1; k++) {
      const a = kept[k];
      const b = kept[k + 1];
      const i0 = Math.min(a.idx, b.idx);
      const i1 = Math.max(a.idx, b.idx);
      let saddleDepth = Math.min(a.d, b.d);
      for (let p = i0 + 1; p < i1; p++) {
        if (depth[p] < saddleDepth) saddleDepth = depth[p];
      }
      const prominence = Math.min(a.d, b.d) - saddleDepth;
      const sep = Math.abs(b.v - a.v);
      if (prominence < minProm || sep < minSepKms) {
        if (a.d >= b.d) {
          kept.splice(k + 1, 1);
        } else {
          kept.splice(k, 1);
        }
        merged = true;
        break;
      }
    }
  }

  return kept.length;
}

const COG_B_VALUES: readonly [number, number, number] = [10, 25, 50];

interface CogTrack {
  bKms: number;
  logN: Float64Array;
  ewMa: Float64Array;
  logEwMa: Float64Array;
}

interface CogDataset {
  ionKey: string;
  lambda0A: number;
  fOsc: number;
  gammaS: number;
  tracks: CogTrack[];
  source: 'rust' | 'ts-fallback';
}

interface CogCompPoint {
  idx: number;
  index: number;
  sx: number;
  sy: number;
  logN: number;
  ewMa: number;
  logEw: number;
  bDoppler: number;
  vCenter: number;
  color: string;
  isLowerLimit: boolean;
}

interface CogTotalPoint {
  sx: number;
  sy: number;
  logN: number;
  ewMa: number;
  logEw: number;
  ewErrMa: number;
  bEff: number;
}

interface CogCanvasLayout {
  w: number;
  h: number;
  plotX: number;
  plotY: number;
  plotW: number;
  plotH: number;
  xMin: number;
  xMax: number;
  yMin: number;
  yMax: number;
  linearEndLogN: number;
  dampStartLogN: number;
  totalPt: CogTotalPoint | null;
  compPts: CogCompPoint[];
}

type CogHoverState =
  | {
      kind: 'comp';
      comp: CogCompPoint;
      sx: number;
      sy: number;
    }
  | {
      kind: 'total';
      total: CogTotalPoint;
      sx: number;
      sy: number;
    }
  | {
      kind: 'track';
      trackIdx: number;
      bKms: number;
      logN: number;
      ewMa: number;
      logEw: number;
      regime: string;
      sx: number;
      sy: number;
    };

const cogDatasetCache = new Map<string, CogDataset>();
const cogInFlight = new Map<string, Promise<CogDataset>>();

function getCanonicalIonKey(spec: IonSpectrum): string {
  const exact =
    SPECTRA_LINE_CATALOG.find((ion) => ion.id === spec.ionId) ?? findCatalogLine(spec.ionId, spec.wavelengthA);
  if (exact) return exact.ion;
  const raw = (spec.label.split(/[\s_-]+/)[0] || spec.ionId.split(/[\s_-]+/)[0] || 'OVI').trim();
  const byIon = SPECTRA_LINE_CATALOG.find((ion) => ion.ion.toLowerCase() === raw.toLowerCase());
  return byIon ? byIon.ion : raw || 'OVI';
}

/**
 * Exact Voigt Curve-of-Growth rest-frame equivalent width W_r [mÅ] for a single
 * transition (lambda0, f_osc, gamma) at column density 10^logN [cm^-2] and
 * Doppler parameter bKms [km/s], integrating 2 * b * (lambda0 / c) * int_0^inf (1 - exp(-tau(x))) dx
 * with our Weideman (1994) N=32 Faddeeva Voigt function H(x, a).
 */
function computeVoigtCogEwMa(atom: AtomicParams, logN: number, bKms: number): number {
  const b = Math.max(1.0, bKms);
  const lamCm = atom.lam0A * 1e-8;
  const kTau = (SIGMA0 * atom.fOsc * lamCm) / (SQPI * 1e5);
  const a0 = (atom.gammaS * lamCm) / (4 * Math.PI * 1e5);
  const tau0 = (kTau * Math.pow(10, logN)) / b;
  const a = a0 / b;
  const wingC = tau0 * a * ISQPI;

  const absorb = (tau: number): number => {
    if (tau <= 0) return 0;
    if (tau < 1e-5) return tau * (1 - 0.5 * tau);
    if (tau > 60) return 1;
    return 1 - Math.exp(-tau);
  };

  // Core integral x in [0, 10] via 64-point midpoint rule
  const xSplit = 10.0;
  const nCore = 64;
  const dxCore = xSplit / nCore;
  let integral = 0;
  for (let i = 0; i < nCore; i++) {
    const x = (i + 0.5) * dxCore;
    integral += absorb(tau0 * voigtH(x, a)) * dxCore;
  }

  // Wing integral x in [10, xMax] on logarithmic grid (exact through damping wings)
  const xMax = Math.max(500.0, 120.0 * Math.sqrt(Math.max(1.0, wingC)));
  const uMax = Math.log(xMax / xSplit);
  const nWing = 112;
  const du = uMax / nWing;
  for (let i = 0; i < nWing; i++) {
    const x = xSplit * Math.exp((i + 0.5) * du);
    integral += absorb(tau0 * voigtH(x, a)) * x * du;
  }

  // Analytic Lorentzian far-wing tail beyond xMax: int_{xMax}^inf (wingC / x^2) dx = wingC / xMax
  integral += wingC / xMax;

  const ewMa = ((2.0 * b * atom.lam0A) / C_KMS) * 1000.0 * integral;
  return Math.max(1e-6, ewMa);
}

function buildFallbackCogDataset(ionKey: string, atom: AtomicParams): CogDataset {
  const nPts = 89; // log10 N from 10.5 to 21.5 in 0.125 dex steps
  const logNMin = 10.5;
  const step = 0.125;
  const tracks: CogTrack[] = COG_B_VALUES.map((bKms) => {
    const logN = new Float64Array(nPts);
    const ewMa = new Float64Array(nPts);
    const logEwMa = new Float64Array(nPts);
    for (let i = 0; i < nPts; i++) {
      const ln = logNMin + i * step;
      const ew = computeVoigtCogEwMa(atom, ln, bKms);
      logN[i] = ln;
      ewMa[i] = ew;
      logEwMa[i] = Math.log10(Math.max(1e-6, ew));
    }
    return { bKms, logN, ewMa, logEwMa };
  });

  return {
    ionKey,
    lambda0A: atom.lam0A,
    fOsc: atom.fOsc,
    gammaS: atom.gammaS,
    tracks,
    source: 'ts-fallback',
  };
}

function parseCogApiResponse(raw: unknown, ionKey: string, atom: AtomicParams): CogDataset | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const rawTracks = (obj.tracks ?? obj.curves ?? obj.series) as unknown;
  if (!Array.isArray(rawTracks) || rawTracks.length === 0) return null;

  const sharedLogN = (obj.log_n ?? obj.log_n_grid ?? obj.logN ?? obj.log_n_cm2) as unknown;
  const sharedLogNArr = Array.isArray(sharedLogN) ? sharedLogN.map(Number) : null;

  const parsed: CogTrack[] = [];
  for (const item of rawTracks) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const bVal = Number(rec.b_kms ?? rec.bKms ?? rec.b ?? rec.b_doppler);
    if (!Number.isFinite(bVal) || bVal <= 0) continue;

    let lnList: number[] = [];
    let ewList: number[] = [];
    let logEwList: number[] | null = null;

    if (Array.isArray(rec.points) && rec.points.length >= 2) {
      for (const p of rec.points) {
        if (!p || typeof p !== 'object') continue;
        const pr = p as Record<string, unknown>;
        const ln = Number(pr.log_n ?? pr.logN ?? pr.log_n_cm2);
        const ewRaw = pr.ew_ma ?? pr.w_r_ma ?? pr.wr_ma ?? pr.ewMa ?? pr.wrMa ?? pr.w_ma;
        const logEwRaw = pr.log_ew_ma ?? pr.log_w_r_ma ?? pr.log_wr_ma ?? pr.logEwMa ?? pr.logWrMa;
        let ew = ewRaw !== undefined ? Number(ewRaw) : NaN;
        if (!Number.isFinite(ew) && logEwRaw !== undefined) {
          const le = Number(logEwRaw);
          if (Number.isFinite(le)) ew = Math.pow(10, le);
        }
        if (Number.isFinite(ln) && Number.isFinite(ew) && ew > 0) {
          lnList.push(ln);
          ewList.push(ew);
        }
      }
    } else {
      const localLogN = (rec.log_n ?? rec.logN ?? rec.log_n_cm2) as unknown;
      const xArr = Array.isArray(localLogN) ? localLogN.map(Number) : sharedLogNArr;
      const ewArrRaw = (rec.ew_ma ?? rec.w_r_ma ?? rec.wr_ma ?? rec.ewMa ?? rec.wrMa ?? rec.w_ma) as unknown;
      const logEwArrRaw = (rec.log_ew_ma ?? rec.log_w_r_ma ?? rec.log_wr_ma ?? rec.logEwMa ?? rec.logWrMa) as unknown;
      if (xArr && Array.isArray(ewArrRaw) && ewArrRaw.length === xArr.length) {
        lnList = xArr;
        ewList = ewArrRaw.map(Number);
        if (Array.isArray(logEwArrRaw) && logEwArrRaw.length === xArr.length) {
          logEwList = logEwArrRaw.map(Number);
        }
      } else if (xArr && Array.isArray(logEwArrRaw) && logEwArrRaw.length === xArr.length) {
        lnList = xArr;
        logEwList = logEwArrRaw.map(Number);
        ewList = logEwList.map((le) => Math.pow(10, le));
      }
    }

    if (lnList.length < 4) continue;
    const validIdx: number[] = [];
    for (let i = 0; i < lnList.length; i++) {
      if (Number.isFinite(lnList[i]) && Number.isFinite(ewList[i]) && ewList[i] > 0) {
        validIdx.push(i);
      }
    }
    if (validIdx.length < 4) continue;
    validIdx.sort((i, j) => lnList[i] - lnList[j]);

    const logN = new Float64Array(validIdx.length);
    const ewMa = new Float64Array(validIdx.length);
    const logEwMa = new Float64Array(validIdx.length);
    for (let k = 0; k < validIdx.length; k++) {
      const i = validIdx[k];
      logN[k] = lnList[i];
      ewMa[k] = ewList[i];
      const le = logEwList && Number.isFinite(logEwList[i]) ? logEwList[i] : Math.log10(Math.max(1e-6, ewList[i]));
      logEwMa[k] = le;
    }
    parsed.push({ bKms: bVal, logN, ewMa, logEwMa });
  }

  if (parsed.length === 0) return null;
  parsed.sort((a, b) => a.bKms - b.bKms);

  const lam = Number(obj.lambda0_a ?? obj.lambda_a ?? obj.wavelength_a);
  const fOsc = Number(obj.f_osc ?? obj.fOsc);
  const gammaS = Number(obj.gamma_s ?? obj.gamma ?? obj.gammaS);
  return {
    ionKey,
    lambda0A: Number.isFinite(lam) && lam > 0 ? lam : atom.lam0A,
    fOsc: Number.isFinite(fOsc) && fOsc > 0 ? fOsc : atom.fOsc,
    gammaS: Number.isFinite(gammaS) && gammaS > 0 ? gammaS : atom.gammaS,
    tracks: parsed,
    source: 'rust',
  };
}

function interpolateCogTrack(track: CogTrack, targetLogN: number): { ewMa: number; logEw: number } | null {
  const n = track.logN.length;
  if (n < 2) return null;
  if (targetLogN < track.logN[0] || targetLogN > track.logN[n - 1]) return null;
  let lo = 0;
  let hi = n - 2;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (track.logN[mid + 1] < targetLogN) lo = mid + 1;
    else hi = mid;
  }
  const span = track.logN[lo + 1] - track.logN[lo];
  const frac = span > 1e-12 ? Math.max(0, Math.min(1, (targetLogN - track.logN[lo]) / span)) : 0;
  const logEw = track.logEwMa[lo] + frac * (track.logEwMa[lo + 1] - track.logEwMa[lo]);
  const ewMa = Math.pow(10, logEw);
  if (!Number.isFinite(logEw) || !Number.isFinite(ewMa)) return null;
  return { ewMa, logEw };
}

function fetchCogDataset(ionKey: string, atom: AtomicParams): Promise<CogDataset> {
  const cached = cogDatasetCache.get(ionKey);
  if (cached && cached.source === 'rust') {
    return Promise.resolve(cached);
  }
  const pending = cogInFlight.get(ionKey);
  if (pending) return pending;

  const url = `${API_BASE}/api/kinematics/cog?ion=${encodeURIComponent(ionKey)}&b=${COG_B_VALUES.join(',')}`;
  const req = (async (): Promise<CogDataset> => {
    let timer: number | undefined;
    try {
      const controller = new AbortController();
      timer = window.setTimeout(() => controller.abort(), 3500);
      const resp = await fetch(url, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      });
      if (resp.ok) {
        const json: unknown = await resp.json();
        const parsed = parseCogApiResponse(json, ionKey, atom);
        if (parsed) {
          cogDatasetCache.set(ionKey, parsed);
          return parsed;
        }
      }
    } catch {
      // Offline or endpoint unavailable -> fall back cleanly to exact TS Voigt integrator
    } finally {
      if (timer !== undefined) {
        window.clearTimeout(timer);
      }
      cogInFlight.delete(ionKey);
    }
    const existing = cogDatasetCache.get(ionKey);
    if (existing) return existing;
    const fb = buildFallbackCogDataset(ionKey, atom);
    cogDatasetCache.set(ionKey, fb);
    return fb;
  })();

  cogInFlight.set(ionKey, req);
  return req;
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
  /** Optional Wave 20B provenance capsule & automated anomaly flags. */
  provenanceCapsule?: SightlineProvenanceCapsule | null;
  anomalies?: SightlineAnomalyFlag[];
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

export function ensureZoomStyles(): void {
  if (document.getElementById(STYLE_ELEMENT_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ELEMENT_ID;
  style.textContent = `
    .ion-zoom-backdrop {
      position: fixed;
      inset: 0;
      z-index: var(--z-modal-top, 220);
      display: none;
      align-items: center;
      justify-content: center;
      padding: 18px;
      background: var(--modal-scrim);
      backdrop-filter: none;
      -webkit-backdrop-filter: none;
    }
    .ion-zoom-backdrop.open {
      display: flex;
      animation: modal-scrim-in 170ms var(--ease-flow) both;
    }
    .ion-zoom-card {
      width: min(1040px, calc(100vw - 32px));
      height: min(760px, calc(var(--vh, 100vh) - 32px));
      max-height: calc(var(--vh, 100vh) - 32px);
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
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 8px 12px;
      padding: 11px 15px;
      border-bottom: 1px solid var(--border-hairline);
      background: var(--bg-glass);
      flex-shrink: 0;
    }
    .ion-zoom-head-left {
      display: flex;
      flex-direction: column;
      align-items: flex-start;
      gap: 5px;
      flex: 1 1 380px;
      min-width: 0;
      max-width: 100%;
    }
    .ion-zoom-title {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 6px;
      max-width: 100%;
      font-family: ${UI_SANS};
      font-size: 15px;
      font-weight: 650;
      letter-spacing: -0.01em;
      color: var(--text-primary);
    }
    .ion-zoom-dot {
      width: 8px;
      height: 8px;
      border-radius: 50%;
      flex-shrink: 0;
    }
    .ion-zoom-band-pill,
    .ion-zoom-wave-pill {
      font-family: ${UI_MONO};
      font-size: 11.5px;
      font-weight: 600;
      padding: 2px 8px;
      border-radius: 6px;
      background: var(--bg-surface-2);
      border: 1px solid var(--border-hairline);
      color: var(--text-secondary);
      white-space: nowrap;
    }
    .ion-zoom-wave-pill {
      font-weight: 500;
      color: var(--text-primary);
    }
    .ion-zoom-obs-pill {
      font-family: ${UI_MONO};
      font-size: 11.5px;
      font-weight: 600;
      padding: 2px 8px;
      border-radius: 6px;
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
      font-family: ${UI_MONO};
      font-size: 11px;
      font-weight: 650;
      letter-spacing: 0.02em;
      padding: 2px 8px;
      border-radius: 6px;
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
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 3px 10px;
      max-width: 100%;
      font-family: ${UI_MONO};
      font-size: 12px;
      line-height: 1.3;
      color: var(--text-secondary);
      white-space: normal;
      overflow: visible;
    }
    .ion-zoom-actions {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 5px;
      flex-shrink: 0;
      margin-left: auto;
    }
    .ion-zoom-subbar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px 14px;
      flex-wrap: wrap;
      padding: 8px 16px;
      border-bottom: 1px solid var(--border-hairline);
      background: var(--bg-canvas);
      font-size: 12px;
      color: var(--text-secondary);
      flex-shrink: 0;
    }
    .ion-zoom-metrics {
      display: flex;
      align-items: center;
      gap: 6px 14px;
      flex-wrap: wrap;
    }
    .ion-zoom-metrics strong {
      color: var(--text-primary);
      font-weight: 600;
    }
    .ion-zoom-toggles {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
    }
    .ion-zoom-toggles .segmented {
      height: 30px;
      padding: 2px;
    }
    .ion-zoom-toggles .segmented-btn {
      height: 24px;
      padding: 0 9px;
      font-size: 11.5px;
      line-height: 1;
    }
    .ion-zoom-card [data-zoom-view] {
      color: var(--text-secondary);
      font-weight: 500;
    }
    .ion-zoom-card [data-zoom-view].active {
      background: var(--accent-soft);
      color: var(--accent-text);
      border: 1px solid var(--accent-border);
    }
    .ion-zoom-toggles .toggle-chip {
      height: 25px;
      padding: 0 9px;
      font-size: 11.5px;
    }
    .ion-zoom-kinematics-strip {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px 16px;
      padding: 7px 16px;
      border-bottom: 1px solid var(--border-hairline);
      background: var(--bg-glass);
      font-size: 12px;
      color: var(--text-secondary);
      flex-shrink: 0;
      overflow-x: auto;
      white-space: nowrap;
    }
    .ion-zoom-kin-items {
      display: inline-flex;
      align-items: stretch;
      gap: 0;
      white-space: nowrap;
      border: 1px solid var(--border-hairline);
      border-radius: 7px;
      background: var(--bg-surface-2);
      overflow: hidden;
    }
    .ion-zoom-kin-cell {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      padding: 4px 11px;
      border-right: 1px solid var(--border-hairline);
    }
    .ion-zoom-kin-cell:last-child {
      border-right: none;
    }
    .ion-zoom-kin-items strong {
      color: var(--text-primary);
      font-weight: 600;
    }
    .ion-zoom-kin-range {
      font-size: 11.5px;
      color: var(--text-secondary);
      white-space: nowrap;
      flex-shrink: 0;
    }
    .ion-zoom-status-pill {
      padding: 2px 8px;
      border-radius: 6px;
      font-size: 11.5px;
      font-weight: 600;
      background: var(--accent-soft);
      border: 1px solid var(--accent-border);
      color: var(--accent-text);
      white-space: nowrap;
    }
    .ion-zoom-canvas-wrap {
      position: relative;
      flex: 1 1 360px;
      min-height: 240px;
      background: var(--canvas-bg);
      overflow: hidden;
    }
    .ion-zoom-cold-skeleton {
      position: absolute;
      inset: 0;
      z-index: 15;
      padding: 18px;
      background: var(--canvas-bg);
      pointer-events: none;
    }
    .ion-zoom-cold-skeleton[hidden] {
      display: none !important;
    }
    .ion-zoom-canvas {
      display: block;
      width: 100%;
      height: 100%;
      cursor: crosshair;
    }
    .ion-zoom-hud {
      position: absolute;
      top: 8px;
      right: 12px;
      padding: 5px 11px;
      border-radius: 8px;
      font-size: 12px;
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
      left: 72px;
      height: 26px;
      padding: 0 10px;
      border-radius: 6px;
      font-size: 11.5px;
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
    .ion-zoom-canvas-wrap.has-line-overlay .ion-zoom-hud,
    .ion-zoom-canvas-wrap.has-line-overlay .ion-zoom-reset-btn {
      top: 62px;
    }
    .ion-zoom-table-section {
      flex: 0 0 auto;
      max-height: 196px;
      display: flex;
      flex-direction: column;
      border-top: 1px solid var(--border-hairline);
      background: var(--bg-glass);
    }
    .ion-zoom-table-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 7px 16px 5px;
      font-size: 11.5px;
      font-weight: 600;
      letter-spacing: 0.03em;
      color: var(--text-secondary);
    }
    .ion-zoom-table-scroll {
      overflow-y: auto;
      padding: 0 16px 12px;
    }
    .ion-zoom-table {
      width: 100%;
      border-collapse: collapse;
      font-size: 12px;
    }
    .ion-zoom-table th {
      position: sticky;
      top: 0;
      z-index: 2;
      background: var(--bg-surface-solid);
      text-align: right;
      padding: 6px 9px;
      font-size: 11.5px;
      font-weight: 600;
      letter-spacing: 0.02em;
      color: var(--text-secondary);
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
      width: 24px;
      height: 24px;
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
      height: 24px;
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
    .ion-zoom-continuum-bar {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 4px 10px;
      padding: 5px 14px;
      border-bottom: 1px solid rgba(45, 212, 191, 0.34);
      background: rgba(20, 184, 166, 0.10);
      font-size: 11px;
      line-height: 1.3;
      color: var(--text-secondary);
      flex-shrink: 0;
    }
    .ion-zoom-continuum-bar[hidden] {
      display: none !important;
    }
    [data-theme='light'] .ion-zoom-continuum-bar {
      background: rgba(204, 251, 241, 0.72);
      border-bottom-color: rgba(15, 118, 110, 0.32);
      color: #134e4a;
    }
    .ion-zoom-continuum-left {
      display: inline-flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 4px 8px;
    }
    .ion-zoom-continuum-tag {
      display: inline-flex;
      align-items: center;
      padding: 1px 6px;
      border-radius: 999px;
      font-size: 9.5px;
      font-weight: 700;
      letter-spacing: 0.02em;
      background: rgba(20, 184, 166, 0.22);
      border: 1px solid rgba(45, 212, 191, 0.54);
      color: #99f6e4;
    }
    [data-theme='light'] .ion-zoom-continuum-tag {
      background: rgba(15, 118, 110, 0.14);
      border-color: rgba(15, 118, 110, 0.45);
      color: #115e59;
    }
    .ion-zoom-continuum-deg-group {
      display: inline-flex;
      align-items: center;
      gap: 2px;
      padding: 1px;
      border-radius: 6px;
      border: 1px solid rgba(45, 212, 191, 0.32);
      background: rgba(15, 23, 42, 0.35);
    }
    [data-theme='light'] .ion-zoom-continuum-deg-group {
      border-color: rgba(15, 118, 110, 0.32);
      background: rgba(255, 255, 255, 0.72);
    }
    .ion-zoom-continuum-deg-btn {
      min-width: 24px;
      min-height: 24px;
      height: 24px;
      padding: 0 6px;
      border: none;
      border-radius: 4px;
      background: transparent;
      color: inherit;
      font: inherit;
      font-size: 10.5px;
      font-weight: 600;
      cursor: pointer;
    }
    .ion-zoom-continuum-deg-btn.active {
      background: rgba(45, 212, 191, 0.28);
      color: #f0fdfa;
    }
    [data-theme='light'] .ion-zoom-continuum-deg-btn.active {
      background: #0f766e;
      color: #ffffff;
    }
    .ion-zoom-continuum-metrics {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      white-space: nowrap;
    }
    .ion-zoom-continuum-metrics strong {
      color: #ccfbf1;
      font-weight: 650;
    }
    [data-theme='light'] .ion-zoom-continuum-metrics strong {
      color: #115e59;
    }
    .ion-zoom-continuum-actions {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      flex-shrink: 0;
    }
    .ion-zoom-card [data-zoom-lines] {
      border-color: var(--border-strong);
      font-weight: 600;
    }
    .ion-zoom-card [data-zoom-lines].active {
      background: rgba(56, 189, 248, 0.18);
      border-color: rgba(125, 211, 252, 0.68);
      color: #e0f2fe;
    }
    [data-theme='light'] .ion-zoom-card [data-zoom-lines].active {
      background: rgba(37, 99, 235, 0.14);
      border-color: rgba(37, 99, 235, 0.56);
      color: #1e3a8a;
    }
    .ion-zoom-lines-bar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px 10px;
      padding: 5px 14px;
      border-bottom: 1px solid rgba(125, 211, 252, 0.30);
      background: rgba(14, 116, 144, 0.12);
      font-size: 11px;
      line-height: 1.3;
      color: var(--text-secondary);
      flex-shrink: 0;
      overflow-x: auto;
      white-space: nowrap;
      scrollbar-width: none;
    }
    .ion-zoom-lines-bar::-webkit-scrollbar {
      display: none;
    }
    .ion-zoom-lines-bar[hidden] {
      display: none !important;
    }
    [data-theme='light'] .ion-zoom-lines-bar {
      background: rgba(239, 246, 255, 0.88);
      border-bottom-color: rgba(37, 99, 235, 0.26);
      color: #1e3a8a;
    }
    .ion-zoom-lines-group {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      flex-shrink: 0;
    }
    .ion-zoom-lines-select {
      height: 24px;
      padding: 0 6px;
      border-radius: 5px;
      border: 1px solid var(--border-strong);
      background: var(--bg-surface-2);
      color: var(--text-primary);
      font-size: 11px;
      font-weight: 600;
      cursor: pointer;
    }
    .ion-zoom-lines-select:focus-visible,
    .ion-zoom-lines-z-input:focus-visible,
    .ion-zoom-lines-slider:focus-visible,
    .ion-zoom-lines-pill:focus-visible {
      outline: 2px solid var(--focus-ring);
      outline-offset: 1px;
    }
    [data-theme='light'] .ion-zoom-lines-select {
      background: #ffffff;
      border-color: rgba(30, 58, 138, 0.28);
      color: #0f172a;
    }
    .ion-zoom-lines-pills {
      display: inline-flex;
      align-items: center;
      border-radius: 5px;
      border: 1px solid var(--border-strong);
      overflow: hidden;
      flex-shrink: 0;
    }
    .ion-zoom-lines-pill {
      height: 24px;
      padding: 0 7px;
      border: none;
      background: transparent;
      color: var(--text-secondary);
      font-size: 10.5px;
      font-weight: 600;
      cursor: pointer;
      transition: background-color 120ms ease, color 120ms ease;
    }
    @media (prefers-reduced-motion: reduce) {
      .ion-zoom-lines-pill,
      .ion-zoom-blink-btn,
      .ion-zoom-hud {
        transition: none;
      }
    }
    .ion-zoom-lines-pill + .ion-zoom-lines-pill {
      border-left: 1px solid var(--border-hairline);
    }
    .ion-zoom-lines-pill.active {
      background: rgba(56, 189, 248, 0.22);
      color: #e0f2fe;
    }
    [data-theme='light'] .ion-zoom-lines-pills {
      background: #ffffff;
      border-color: rgba(30, 58, 138, 0.26);
    }
    [data-theme='light'] .ion-zoom-lines-pill {
      color: #334155;
    }
    [data-theme='light'] .ion-zoom-lines-pill.active {
      background: rgba(37, 99, 235, 0.16);
      color: #1e3a8a;
    }
    .ion-zoom-lines-z-label {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      font-size: 10.5px;
      font-weight: 600;
      color: var(--text-secondary);
    }
    [data-theme='light'] .ion-zoom-lines-z-label {
      color: #1e3a8a;
    }
    .ion-zoom-lines-z-input {
      width: 76px;
      height: 24px;
      padding: 0 6px;
      border-radius: 5px;
      border: 1px solid var(--border-strong);
      background: var(--bg-surface-2);
      color: var(--text-primary);
      font-size: 11px;
      font-variant-numeric: tabular-nums;
      -moz-appearance: textfield;
    }
    .ion-zoom-lines-z-input::-webkit-outer-spin-button,
    .ion-zoom-lines-z-input::-webkit-inner-spin-button {
      -webkit-appearance: none;
      margin: 0;
    }
    [data-theme='light'] .ion-zoom-lines-z-input {
      background: #ffffff;
      border-color: rgba(30, 58, 138, 0.28);
      color: #0f172a;
    }
    .ion-zoom-lines-slider-wrap {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      flex-shrink: 0;
    }
    .ion-zoom-lines-slider {
      width: 112px;
      height: 24px;
      margin: 0;
      accent-color: #38bdf8;
      cursor: ew-resize;
    }
    [data-theme='light'] .ion-zoom-lines-slider {
      accent-color: #2563eb;
    }
    .ion-zoom-lines-readout {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      font-size: 10.5px;
      font-variant-numeric: tabular-nums;
      color: var(--text-secondary);
    }
    .ion-zoom-lines-readout strong {
      color: #e0f2fe;
      font-weight: 650;
    }
    [data-theme='light'] .ion-zoom-lines-readout {
      color: #334155;
    }
    [data-theme='light'] .ion-zoom-lines-readout strong {
      color: #1e3a8a;
    }
    .ion-zoom-canvas.is-measuring {
      cursor: col-resize;
    }
    .ion-zoom-canvas.is-handle-hover {
      cursor: ew-resize;
    }
    .ion-zoom-kin-sep {
      display: inline-block;
      width: 1px;
      height: 10px;
      background: var(--border-strong);
      opacity: 0.7;
      flex-shrink: 0;
    }
    .ion-zoom-table-head-right {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      min-width: 0;
    }
    .ion-zoom-thermal-latex-btn {
      height: 24px;
      padding: 0 8px;
      font-size: 10.5px;
      font-weight: 600;
      white-space: nowrap;
      flex-shrink: 0;
    }
    .ion-zoom-thermal-latex-btn.active {
      background: rgba(74, 222, 128, 0.16);
      border-color: rgba(74, 222, 128, 0.52);
      color: var(--emerald);
    }
    [data-theme='light'] .ion-zoom-thermal-latex-btn.active {
      background: rgba(21, 128, 61, 0.14);
      border-color: rgba(21, 128, 61, 0.48);
      color: #14532d;
    }
    .ion-thermal-regime-pill {
      display: inline-flex;
      align-items: center;
      padding: 1px 7px;
      border-radius: 999px;
      font-size: 10px;
      font-weight: 650;
      letter-spacing: 0.01em;
      white-space: nowrap;
      border: 1px solid transparent;
    }
    .ion-thermal-regime-pill.is-thermal {
      background: rgba(56, 189, 248, 0.16);
      border-color: rgba(56, 189, 248, 0.45);
      color: #7dd3fc;
    }
    .ion-thermal-regime-pill.is-mixed {
      background: rgba(240, 185, 75, 0.16);
      border-color: rgba(240, 185, 75, 0.45);
      color: #f0cb78;
    }
    .ion-thermal-regime-pill.is-turbulent {
      background: rgba(192, 132, 252, 0.16);
      border-color: rgba(192, 132, 252, 0.45);
      color: #d8b4fe;
    }
    .ion-thermal-regime-pill.is-upper {
      background: rgba(245, 158, 11, 0.14);
      border-color: rgba(245, 158, 11, 0.46);
      color: #fde68a;
    }
    .ion-thermal-regime-pill.is-multiphase {
      background: rgba(251, 113, 133, 0.15);
      border-color: rgba(251, 113, 133, 0.45);
      color: #fda4af;
    }
    [data-theme='light'] .ion-thermal-regime-pill.is-thermal {
      background: rgba(2, 132, 199, 0.11);
      border-color: rgba(2, 132, 199, 0.36);
      color: #0369a1;
    }
    [data-theme='light'] .ion-thermal-regime-pill.is-mixed {
      background: rgba(180, 83, 9, 0.11);
      border-color: rgba(180, 83, 9, 0.36);
      color: #92400e;
    }
    [data-theme='light'] .ion-thermal-regime-pill.is-turbulent {
      background: rgba(109, 40, 217, 0.10);
      border-color: rgba(109, 40, 217, 0.34);
      color: #5b21b6;
    }
    [data-theme='light'] .ion-thermal-regime-pill.is-upper {
      background: rgba(180, 83, 9, 0.12);
      border-color: rgba(180, 83, 9, 0.40);
      color: #78350f;
    }
    [data-theme='light'] .ion-thermal-regime-pill.is-multiphase {
      background: rgba(220, 38, 38, 0.10);
      border-color: rgba(220, 38, 38, 0.36);
      color: #991b1b;
    }
  `;
  document.head.appendChild(style);
}

function getAtomicParams(spec: IonSpectrum): AtomicParams {
  // Resolve by id and rest wavelength so a hosted 1403 line never picks up the 1394 f and gamma.
  const atom = getIonAtomicLine(spec.ionId || spec.label, spec.wavelengthA);
  return { lam0A: atom.lambda0A, fOsc: atom.fOsc, gammaS: atom.gammaS };
}

const cachedZoomPalette = createCachedThemePalette<ZoomPalette>((isLight, colorblindSafe) => {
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
    modelStroke: colorblindSafe
      ? isLight
        ? '#0072B2'
        : '#E69F00'
      : isLight
        ? '#b45309'
        : '#f0b94b',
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
    lsfCompareStroke: isLight ? '#008663' : '#14d9b0',
    lineTickStroke: isLight ? 'rgba(37, 99, 235, 0.40)' : 'rgba(125, 211, 252, 0.34)',
    lineTickActiveStroke: isLight ? 'rgba(29, 78, 216, 0.78)' : 'rgba(56, 189, 248, 0.76)',
    lineLabelBg: isLight ? 'rgba(239, 246, 255, 0.96)' : 'rgba(15, 23, 42, 0.92)',
    lineLabelBorder: isLight ? 'rgba(37, 99, 235, 0.48)' : 'rgba(125, 211, 252, 0.46)',
    lineLabelActiveBorder: isLight ? '#1d4ed8' : '#38bdf8',
    lineLabelText: isLight ? '#1e3a8a' : '#e0f2fe',
    bandColor: isLight
      ? { UV: '#0369a1', EUV: '#6d28d9', 'X-ray': '#b45309' }
      : { UV: '#38bdf8', EUV: '#c084fc', 'X-ray': '#f59e0b' },
    compColors: isLight
      ? ['#0284c7', '#db2777', '#7c3aed', '#0d9488', '#ea580c', '#2563eb', '#65a30d', '#be123c']
      : ['#38bdf8', '#fb7185', '#c084fc', '#2dd4bf', '#fb923c', '#60a5fa', '#a3e635', '#f472b6'],
    cogTrackColors: isLight
      ? ['#0369a1', '#047857', '#6d28d9']
      : ['#38bdf8', '#34d399', '#c084fc'],
    cogRegimeFills: isLight
      ? ['rgba(3, 105, 161, 0.048)', 'rgba(180, 83, 9, 0.052)', 'rgba(109, 40, 217, 0.048)']
      : ['rgba(56, 189, 248, 0.055)', 'rgba(245, 158, 11, 0.052)', 'rgba(192, 132, 252, 0.055)'],
    cogRegimeText: isLight
      ? ['#0369a1', '#9a6508', '#6d28d9']
      : ['#7dd3fc', '#f0cb78', '#d8b4fe'],
    cogDiamondFill: isLight ? '#b45309' : '#f0b94b',
    cogDiamondStroke: isLight ? '#ffffff' : '#090a0d',
    cogTooltipBg: isLight ? 'rgba(255, 255, 252, 0.96)' : 'rgba(14, 16, 23, 0.94)',
  };
});

function readZoomPalette(isLight: boolean): ZoomPalette {
  return cachedZoomPalette.get(isLight, store.get().colorblindSafe);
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
      if (!Number.isFinite(x) || x < u0 || x > vLast) {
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
  const safeR = Number.isFinite(R) && R > 0 ? Math.max(300, R) : 18000;
  if (!Number.isFinite(vStart) || !Number.isFinite(vEnd) || !(vEnd > vStart)) {
    const ones = new Float32Array(m).fill(1);
    return {
      composite: ones,
      perCompFlux: comps.map(() => new Float32Array(m).fill(1)),
      perCompEwMa: comps.map(() => 0),
    };
  }
  const padV = Math.max(65, (C_KMS / safeR) * 3.0);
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
  if (!Number.isFinite(dv) || !(dv > 0)) {
    return { components: [], modelFlux: new Float32Array(fluxObs), reducedChi2: 0 };
  }
  const safeR = Number.isFinite(R) && R > 0 ? Math.max(300, R) : 18000;
  const sigLsf = (C_KMS / safeR) * FWHM_TO_SIGMA;
  const fwhmLsf = sigLsf * 2.35482;
  const lamCm = atom.lam0A * 1e-8;
  const kTau = (SIGMA0 * atom.fOsc * lamCm) / (SQPI * 1e5);
  const a0 = (atom.gammaS * lamCm) / (4 * Math.PI * 1e5);
  const sigSafe = Math.max(0.005, Number.isFinite(sigmaNoise) ? sigmaNoise : 0.04);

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

export function sliceSpectrumWindow(
  vArr: ArrayLike<number>,
  fArr: ArrayLike<number>,
  vMin: number,
  vMax: number,
): { vSlice: number[]; fSlice: number[] } {
  const rawN = Math.min(vArr.length, fArr.length);
  if (rawN < 2 || !Number.isFinite(vMin) || !Number.isFinite(vMax)) {
    return { vSlice: [], fSlice: [] };
  }

  // Filter non-finite velocities BEFORE detecting descending/non-monotonic order
  const pairs: Array<[number, number]> = [];
  for (let i = 0; i < rawN; i++) {
    const vi = Number(vArr[i]);
    if (!Number.isFinite(vi)) continue;
    const fiRaw = Number(fArr[i]);
    pairs.push([vi, Number.isFinite(fiRaw) ? fiRaw : 1.0]);
  }
  const n = pairs.length;
  if (n < 2) return { vSlice: [], fSlice: [] };

  let ascending = true;
  let descending = true;
  for (let i = 1; i < n; i++) {
    if (pairs[i][0] < pairs[i - 1][0]) ascending = false;
    if (pairs[i][0] > pairs[i - 1][0]) descending = false;
  }
  if (!ascending) {
    if (descending) {
      pairs.reverse();
    } else {
      pairs.sort((a, b) => a[0] - b[0]);
    }
  }

  const vAsc = pairs.map((p) => p[0]);
  const fAsc = pairs.map((p) => p[1]);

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
  private _focusTrap: ModalFocusTrap | null = null;
  readonly el: HTMLElement;
  private cardEl!: HTMLElement;
  private titleDotEl!: HTMLElement;
  private titleLabelEl!: HTMLElement;
  private prevIonBtn!: HTMLButtonElement;
  private nextIonBtn!: HTMLButtonElement;
  private bandPillEl!: HTMLElement;
  private wavePillEl!: HTMLElement;
  private obsWavePillEl!: HTMLElement;
  private obsStatusPillEl!: HTMLElement;
  private subtitleEl!: HTMLElement;
  private metricsEl!: HTMLElement;
  private kinematicsEl!: HTMLElement;
  private lsfComparePickerEl!: HTMLElement;
  private lsfCompareSelectEl!: HTMLSelectElement;
  private lsfCompareBarEl!: HTMLElement;
  private lsfCompareMetricsEl!: HTMLElement;
  private lsfCompareClearBtn!: HTMLButtonElement;
  private caliperBarEl!: HTMLElement;
  private caliperMetricsEl!: HTMLElement;
  private copyCaliperBtn!: HTMLButtonElement;
  private clearCaliperBtn!: HTMLButtonElement;
  private measureBtn!: HTMLButtonElement;
  private continuumBtn!: HTMLButtonElement;
  private continuumBarEl!: HTMLElement;
  private continuumMetricsEl!: HTMLElement;
  private continuumNormBtn!: HTMLButtonElement;
  private linesBtn!: HTMLButtonElement;
  private linesBarEl!: HTMLElement;
  private linesPresetSelectEl!: HTMLSelectElement;
  private linesZInputEl!: HTMLInputElement;
  private linesSliderEl!: HTMLInputElement;
  private linesReadoutEl!: HTMLElement;
  private linesResetBtn!: HTMLButtonElement;
  private statusPillEl!: HTMLElement;
  private refitBtn!: HTMLButtonElement;
  private copyLatexBtn!: HTMLButtonElement;
  private exportFitsBtn!: HTMLButtonElement;
  private exportAsciiBtn!: HTMLButtonElement;
  private canvasWrap!: HTMLElement;
  private canvas!: HTMLCanvasElement;
  private loadingHairlineEl!: HTMLElement;
  private computingPillEl!: HTMLElement;
  private computingTextEl!: HTMLElement;
  private coldSkeletonEl!: HTMLElement;
  private ctx: CanvasRenderingContext2D | null = null;
  private hudEl!: HTMLElement;
  private resetZoomBtn!: HTMLButtonElement;
  private activeAsyncTasks = new Map<string, string>();
  private tableTitleEl!: HTMLElement;
  private tableMetaEl!: HTMLElement;
  private tableHeadEl!: HTMLElement;
  private tableBodyEl!: HTMLElement;
  private tableFootEl!: HTMLElement;
  private thermalPartnerPickerEl!: HTMLElement;
  private thermalPartnerSelectEl!: HTMLSelectElement;
  private copyThermalLatexBtn!: HTMLButtonElement;

  private openState = false;
  private openerEl: HTMLElement | null = null;
  private context: IonZoomContext | null = null;
  private ionList: IonSpectrum[] = [];
  private activeModelFlux: Float32Array = new Float32Array(0);
  private residualsNorm: Float32Array = new Float32Array(0);
  private decomposed: DecomposedComponent[] = [];
  private activeKinematics: KinematicsResult | null = null;
  private activeKinematicsSS: SembachSavageKinematics | null = null;
  private caliperWindow: [number, number] | null = null;
  private caliperKinematics: KinematicsResult | null = null;
  private caliperKinematicsSS: SembachSavageKinematics | null = null;
  private measureMode = false;
  private continuumMode = false;
  private continuumDegree: number = settingsStore.get().continuumOrder;
  private unsubscribeSettings: (() => void) | null = null;
  private continuumWindows: ContinuumWindow[] = [];
  private continuumFit: ContinuumFitResult | null = null;
  private continuumShowNormalized = false;
  private continuumApplied = false;
  private preserveViewUntil = 0;
  private globalChi2Red = 0;
  private activeLogNTotal = 0;
  private activeEwMilliA = 0;
  private activeR = 18000;
  private activeSigma = 0.04;
  private fitSourceBadge = 'Catalog Fit';

  private xAxisMode: 'vel' | 'wave' = 'vel';
  private viewMode: IonZoomViewMode = 'voigt';
  private tempLabelTimers = new Map<HTMLButtonElement, { timer: number; label: string }>();
  private revokeTimers = new Map<number, string>();
  private openRafId: number | null = null;
  private refitRafId: number | null = null;
  private refitBtnOrigHtml: string | null = null;
  private destroyed = false;

  private showObs = true;
  private showIntrinsic = true;
  private showModel = true;
  private showComponents = true;
  private compareLsfPresetId = 'off';
  private compareLsfFlux: Float32Array = new Float32Array(0);
  private compareLsfStats: LsfCompareStats | null = null;
  private lineOverlayEnabled = false;
  private lineOverlayPresetId: LineListPresetId = 'cgm-uv';
  private lineOverlayAnchor: LineListAnchorMode = 'host';
  private lineOverlayCustomAnchorZ = 0;
  private lineOverlayZList = 0;
  private lineOverlayScrubDvKms = 0;
  private lineOverlayCountInWindow = 0;

  private zoomRange: [number, number] | null = null;
  private hoverVel: number | null = null;
  private hoveredCompIdx: number | null = null;
  private dragStartX: number | null = null;
  private dragCurX: number | null = null;
  private dragMode: 'zoom' | 'caliper' | 'continuum' | null = null;
  private dragAnchorVel: number | null = null;
  private lastLayout: CanvasLayout | null = null;
  private lastHighlightSentAt = 0;
  private pendingPointerEv: PointerEvent | null = null;
  private pointerMoveScheduler!: RafScheduler;
  private sliderDrawScheduler!: RafScheduler;
  private canvasWrapCssW = 0;
  private canvasWrapCssH = 0;
  private voigtStaticLayer: OffscreenStaticLayer | null = null;
  private voigtStaticVersion = 0;
  private voigtOverlayGeom: {
    fluxTopY: number;
    fluxH: number;
    fMin: number;
    fMax: number;
    rLim: number;
  } | null = null;

  private cogDataset: CogDataset | null = null;
  private cogFetchToken = 0;
  private lastCogLayout: CogCanvasLayout | null = null;
  private cogHover: CogHoverState | null = null;

  private thermalPartnerIonId: string | null = null;
  private thermalMatches: ThermalMatchedComponent[] = [];
  private thermalLightLabel = '';
  private thermalHeavyLabel = '';
  private thermalLightMass = 1.00794;
  private thermalHeavyMass = 12.011;
  private thermalHoverIdx: number | null = null;
  private lastThermalLayout: ThermalCanvasLayout | null = null;
  private thermalFetchToken = 0;
  private thermalAbortCtrl: AbortController | null = null;
  private thermalAbortTimer: number | null = null;
  private partnerFitCache = new Map<string, ThermalComponentInput[]>();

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
      if ((changed.has('theme') || changed.has('colorblindSafe')) && this.context) {
        this.context = { ...this.context, state };
        this.recomputeActiveKinematics();
        this.recomputeCaliperKinematics();
        if (this.viewMode === 'thermal') {
          this.recomputeThermalDecomposition();
        }
        this.syncHeaderAndTable();
        this.draw();
      }
    });

    this.unsubscribeObservatory = subscribeObservatory(() => {
      if (!this.openState || !this.context) return;
      if (this.lineOverlayAnchor === 'host') {
        this.lineOverlayZList = this.getHostRedshift();
        this.lineOverlayScrubDvKms = 0;
        if (this.linesSliderEl) this.linesSliderEl.value = '0';
      }
      this.syncHeaderAndTable();
      if (this.lineOverlayEnabled && this.viewMode === 'voigt') {
        this.syncLineOverlayControls();
        this.draw();
      }
    });

    this.syncContinuumDegreeButtons();
    this.unsubscribeSettings = settingsStore.subscribe((settings, changed) => {
      if (this.destroyed) return;
      if (changed.has('continuumOrder')) {
        this.continuumDegree = settings.continuumOrder;
        this.syncContinuumDegreeButtons();
        if (this.openState && this.context) {
          this.recomputeContinuumFit();
          this.recomputeActiveKinematics();
          this.recomputeCaliperKinematics();
          this.syncHeaderAndTable();
          this.draw();
        }
      }
      if (changed.has('velocityFrame')) {
        this.syncWaveAxisButtonLabel();
        if (this.openState && this.context) {
          this.syncHeaderAndTable();
          this.syncCaliperReadout();
          this.draw();
        }
      }
    });
    this.syncWaveAxisButtonLabel();
  }

  private getVelocityFrameInfo(): {
    isObsFrame: boolean;
    zFrame: number;
    scale: number;
    vTag: string;
  } {
    const isObsFrame = settingsStore.get().velocityFrame === 'observed';
    const zFrame = isObsFrame ? (getObservatoryState().zObs || this.getHostRedshift() || 0) : 0;
    const scale = isObsFrame ? 1 + zFrame : 1;
    return { isObsFrame, zFrame, scale, vTag: isObsFrame ? 'v_obs' : 'v' };
  }

  private syncWaveAxisButtonLabel(): void {
    const waveBtn = this.el.querySelector<HTMLButtonElement>('[data-zoom-xaxis="wave"]');
    if (waveBtn) {
      const isObs = settingsStore.get().velocityFrame === 'observed';
      waveBtn.innerHTML = formatMathHtml(isObs ? 'λ_obs [Å]' : 'λ_rest [Å]');
    }
  }

  private syncContinuumDegreeButtons(): void {
    this.el.querySelectorAll<HTMLButtonElement>('[data-cont-deg]').forEach((b) => {
      const active = Number(b.dataset.contDeg) === this.continuumDegree;
      b.classList.toggle('active', active);
      b.setAttribute('aria-pressed', String(active));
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
    this.canvas.classList.toggle('is-measuring', this.measureMode && this.viewMode === 'voigt');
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
    this.syncCompareLsfReadout();
    if (this.openState) {
      this.draw();
    }
  }

  clearCaliper(): void {
    this.caliperWindow = null;
    this.caliperKinematics = null;
    this.caliperKinematicsSS = null;
    this.canvas?.classList.remove('is-handle-hover');
    this.syncCaliperReadout();
    this.syncCompareLsfReadout();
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
      this.thermalHoverIdx = null;
      this.thermalPartnerIonId = null;
      this.cogHover = null;
      this.cogDataset = null;
      this.fitSourceBadge =
        nextDetails && nextDetails.length > 0
          ? 'Catalog Voigt Fit'
          : nextSpec.components.length > 0
            ? 'Voigt Model'
            : 'LSF Profile';

      this.rebuildDecompositionFromContext();
      if (this.viewMode === 'thermal') {
        this.recomputeThermalDecomposition();
      }
      this.syncHeaderAndTable();
      if (this.viewMode === 'cog') {
        this.ensureCogDataForActiveIon();
      } else if (this.viewMode === 'voigt' && this.hoverVel !== null) {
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
        tabindex="-1"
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
                  data-cursor="pointer"
                  data-tooltip="Previous ion (ArrowLeft) — preserves zoom &amp; caliper"
                  aria-label="Previous ion"
                  disabled
                >‹</button>
                <button
                  type="button"
                  class="ion-zoom-blink-btn"
                  data-zoom-next-ion
                  data-cursor="pointer"
                  data-tooltip="Next ion (ArrowRight) — preserves zoom &amp; caliper"
                  aria-label="Next ion"
                  disabled
                >›</button>
              </span>
              <span class="mono ion-zoom-band-pill" data-slot="band-pill">UV</span>
              <span class="mono ion-zoom-wave-pill" data-slot="wave-pill">λ 1215.67 Å</span>
              <span class="mono ion-zoom-obs-pill" data-zoom-obs-wavelength hidden></span>
              <span class="mono ion-zoom-obs-status" data-zoom-obs-status role="status" aria-live="polite"></span>
            </span>
            <span class="mono ion-zoom-sub" data-slot="subtitle"></span>
          </div>
          <div class="ion-zoom-actions">
            <button
              type="button"
              class="primary-btn"
              data-action="refit-voigt"
              data-cursor="pointer"
              data-tooltip="Run fresh multi-component Faddeeva Voigt refit on noisy observation"
              style="height:28px;padding:0 10px;font-size:12px;"
            >
              ${iconSvg('refresh', 12)}
              <span>Refit Voigt</span>
            </button>
            <button
              type="button"
              class="mini-pill-btn"
              data-action="open-voigt-lab"
              data-cursor="pointer"
              data-tooltip="Open this spectrum in the Interactive Voigt &amp; AOD Fitting Lab (LM + Jacobian 1-sigma + N_a(v))"
              style="height:28px;padding:0 9px;font-size:12px;"
            >Open in Voigt Lab</button>
            <button
              type="button"
              class="mini-pill-btn"
              data-zoom-copy-latex
              data-cursor="pointer"
              data-tooltip="Copy publication-ready LaTeX kinematics table row for this ion"
              style="height:28px;padding:0 9px;font-size:12px;"
            >LaTeX</button>
            <button
              type="button"
              class="mini-pill-btn"
              data-action="export-png"
              data-cursor="pointer"
              data-tooltip="Export 2x Retina publication-grade PNG"
              style="height:28px;padding:0 9px;font-size:12px;"
            >PNG</button>
            <button
              type="button"
              class="mini-pill-btn"
              data-action="export-csv"
              data-cursor="pointer"
              data-tooltip="Export velocity, flux, Voigt model & O−C residual CSV"
              style="height:28px;padding:0 9px;font-size:12px;"
            >CSV</button>
            <button
              type="button"
              class="mini-pill-btn"
              data-action="export-fits"
              data-cursor="pointer"
              data-tooltip="Download observer-ready 1D FITS spectrum (WAVE_OBS_A, FLUX, ERROR, TAU)"
              style="height:28px;padding:0 9px;font-size:12px;"
            >FITS</button>
            <button
              type="button"
              class="mini-pill-btn"
              data-action="export-ascii"
              data-cursor="pointer"
              data-tooltip="Download VPFIT / linetools-ready ASCII (.dat) 1D spectrum"
              style="height:28px;padding:0 9px;font-size:12px;"
            >ASCII</button>
            <button
              type="button"
              class="icon-btn"
              data-action="close"
              data-cursor="pointer"
              data-tooltip="Close (Esc)"
              aria-label="Close ion zoom modal"
            >${iconSvg('close', 14)}</button>
          </div>
        </div>

        <div class="ion-zoom-subbar">
          <div class="mono ion-zoom-metrics" data-slot="metrics"></div>
          <div class="ion-zoom-toggles">
            <span class="mono ion-zoom-status-pill" data-slot="status-pill" role="status" aria-live="polite">Catalog Fit</span>
            <button
              type="button"
              class="toggle-chip"
              data-zoom-measure
              data-voigt-only
              data-cursor="pointer"
              aria-pressed="false"
              data-tooltip="Drag across flux plot to measure EW/AOD velocity window (or hold Shift+Drag anytime)"
            >Measure</button>
            <button
              type="button"
              class="toggle-chip"
              data-zoom-continuum
              data-voigt-only
              data-cursor="pointer"
              aria-pressed="false"
              data-tooltip="Fit local Legendre continuum (order 0-4) with Sembach &amp; Savage (1992) error propagation"
            >Continuum</button>
            <button
              type="button"
              class="toggle-chip"
              data-zoom-lines
              data-voigt-only
              data-cursor="pointer"
              aria-pressed="false"
              data-tooltip="Overlay curated rest-frame spectral line lists with snap-back redshift slider"
            >Lines</button>
            <div class="segmented" role="group" aria-label="Ion zoom view mode">
              <button type="button" class="segmented-btn active" data-zoom-view="voigt" data-cursor="pointer" aria-pressed="true">Voigt Profile</button>
              <button type="button" class="segmented-btn" data-zoom-view="cog" data-cursor="pointer" aria-pressed="false">Curve of Growth</button>
              <button type="button" class="segmented-btn" data-zoom-view="thermal" data-cursor="pointer" aria-pressed="false">${formatMathHtml('T / b_nt')}</button>
            </div>
            <label
              class="ion-zoom-lsf-picker ion-zoom-partner-picker"
              data-thermal-only
              hidden
              data-tooltip="Select partner ion for multi-element T / b_nt thermal vs non-thermal decomposition (|Δv| <= 20 km/s)"
            >
              <span class="ion-zoom-lsf-label">Partner:</span>
              <select
                class="ion-zoom-lsf-select mono"
                data-zoom-thermal-partner
                data-cursor="pointer"
                aria-label="Partner ion for thermal vs non-thermal decomposition"
              ></select>
            </label>
            <div class="segmented" role="group" aria-label="X-axis coordinate" data-voigt-only>
              <button type="button" class="segmented-btn active" data-zoom-xaxis="vel" data-cursor="pointer" aria-pressed="true">${formatMathHtml('v [km s^-1]')}</button>
              <button type="button" class="segmented-btn" data-zoom-xaxis="wave" data-cursor="pointer" aria-pressed="false">${formatMathHtml('λ_rest [Å]')}</button>
            </div>
            <button type="button" class="toggle-chip active" data-layer="obs" data-voigt-only data-cursor="pointer" data-tooltip="Toggle observed steps-mid histogram">Obs</button>
            <button type="button" class="toggle-chip active" data-layer="intrinsic" data-voigt-only data-cursor="pointer" data-tooltip="Toggle unconvolved intrinsic profile">Intrinsic</button>
            <button type="button" class="toggle-chip active" data-layer="model" data-voigt-only data-cursor="pointer" data-tooltip="Toggle composite Voigt model">Voigt</button>
            <button type="button" class="toggle-chip active" data-layer="components" data-voigt-only data-cursor="pointer" data-tooltip="Toggle dashed individual components">Comps</button>
            <label
              class="ion-zoom-lsf-picker"
              data-zoom-lsf-picker
              data-voigt-only
              data-tooltip="Convolve exact intrinsic absorption flux with another spectrograph LSF resolving power"
            >
              <span class="ion-zoom-lsf-label">Compare R:</span>
              <select
                class="ion-zoom-lsf-select mono"
                data-zoom-lsf-compare
                data-cursor="pointer"
                aria-label="Compare instrument LSF resolving power"
              >
                ${LSF_COMPARE_PRESETS.map(
                  (p) => `<option value="${p.id}">${p.label}</option>`,
                ).join('')}
              </select>
            </label>
          </div>
        </div>

        <div class="ion-zoom-kinematics-strip mono" data-zoom-kinematics></div>

        <div class="ion-zoom-lsf-bar mono" data-zoom-lsf-readout hidden>
          <div class="ion-zoom-lsf-metrics" data-slot="lsf-metrics"></div>
          <button
            type="button"
            class="ion-zoom-lsf-clear"
            data-zoom-lsf-clear
            data-cursor="pointer"
            data-tooltip="Clear LSF resolution comparison overlay"
          >Off ×</button>
        </div>

        <div class="ion-zoom-caliper-bar mono" data-zoom-caliper-readout hidden>
          <div class="ion-zoom-caliper-metrics" data-slot="caliper-metrics"></div>
          <div class="ion-zoom-caliper-actions">
            <button
              type="button"
              class="mini-pill-btn ion-zoom-caliper-btn"
              data-zoom-copy-caliper
              data-cursor="pointer"
              data-tooltip="Copy caliper window EW and AOD measurement row"
            >Copy Row</button>
            <button
              type="button"
              class="mini-pill-btn ion-zoom-caliper-btn"
              data-zoom-clear-caliper
              data-cursor="pointer"
              data-tooltip="Clear velocity caliper window"
            >Clear ×</button>
          </div>
        </div>

        <div class="ion-zoom-continuum-bar mono" data-zoom-continuum-bar hidden>
          <div class="ion-zoom-continuum-left">
            <span class="ion-zoom-continuum-tag">CONTINUUM</span>
            <span>Order</span>
            <span class="ion-zoom-continuum-deg-group" role="group" aria-label="Legendre polynomial degree">
              <button type="button" class="ion-zoom-continuum-deg-btn" data-cont-deg="0" data-cursor="pointer" aria-pressed="false">0</button>
              <button type="button" class="ion-zoom-continuum-deg-btn active" data-cont-deg="1" data-cursor="pointer" aria-pressed="true">1</button>
              <button type="button" class="ion-zoom-continuum-deg-btn" data-cont-deg="2" data-cursor="pointer" aria-pressed="false">2</button>
              <button type="button" class="ion-zoom-continuum-deg-btn" data-cont-deg="3" data-cursor="pointer" aria-pressed="false">3</button>
              <button type="button" class="ion-zoom-continuum-deg-btn" data-cont-deg="4" data-cursor="pointer" aria-pressed="false">4</button>
            </span>
            <div class="ion-zoom-continuum-metrics" data-slot="continuum-metrics"></div>
          </div>
          <div class="ion-zoom-continuum-actions">
            <button
              type="button"
              class="mini-pill-btn ion-zoom-caliper-btn"
              data-cont-norm
              data-cursor="pointer"
              aria-pressed="false"
              data-tooltip="Toggle normalized flux F/C view"
            >Norm F/C</button>
            <button
              type="button"
              class="mini-pill-btn ion-zoom-caliper-btn"
              data-cont-auto
              data-cursor="pointer"
              data-tooltip="Reset continuum anchor windows to automatic sidebands"
            >Auto</button>
            <button
              type="button"
              class="mini-pill-btn ion-zoom-caliper-btn"
              data-cont-apply
              data-cursor="pointer"
              data-tooltip="Apply continuum normalization and refit Voigt components"
            >Apply &amp; Refit</button>
            <button
              type="button"
              class="mini-pill-btn ion-zoom-caliper-btn"
              data-cont-clear
              data-cursor="pointer"
              data-tooltip="Clear continuum fit and restore original flux"
            >Clear ×</button>
          </div>
        </div>

        <div class="ion-zoom-lines-bar mono" data-zoom-lines-bar hidden>
          <div class="ion-zoom-lines-group">
            <select
              class="ion-zoom-lines-select mono"
              data-zoom-lines-preset
              data-cursor="pointer"
              aria-label="Rest-frame spectral line-list preset"
            >
              ${LINE_LIST_PRESETS.map(
                (p) => `<option value="${p.id}">${p.label}</option>`,
              ).join('')}
            </select>
            <div class="ion-zoom-lines-pills" role="group" aria-label="Line-list redshift anchor">
              <button type="button" class="ion-zoom-lines-pill active" data-lines-anchor="host" data-cursor="pointer" aria-pressed="true">Host z</button>
              <button type="button" class="ion-zoom-lines-pill" data-lines-anchor="mw" data-cursor="pointer" aria-pressed="false">MW z=0</button>
              <button type="button" class="ion-zoom-lines-pill" data-lines-anchor="custom" data-cursor="pointer" aria-pressed="false">Custom z</button>
            </div>
            <label class="ion-zoom-lines-z-label">
              <span>z</span>
              <input
                type="number"
                class="ion-zoom-lines-z-input mono"
                data-zoom-lines-z
                step="0.0005"
                min="0"
                max="15"
                value="0.0000"
                aria-label="Line-list redshift z"
              />
            </label>
          </div>
          <div class="ion-zoom-lines-slider-wrap">
            <span class="ion-zoom-lines-z-label">Δv</span>
            <input
              type="range"
              class="ion-zoom-lines-slider"
              data-zoom-lines-slider
              min="-500"
              max="500"
              step="5"
              value="0"
              aria-label="Snap-back velocity offset slider (km/s)"
              data-tooltip="Drag to shift line markers; releases back to center while updating z_list"
            />
            <span class="ion-zoom-lines-readout" data-slot="lines-readout"></span>
            <button
              type="button"
              class="mini-pill-btn ion-zoom-caliper-btn"
              data-zoom-lines-reset
              data-cursor="pointer"
              data-tooltip="Reset line-list shift back to 0 km/s"
            >0 km/s</button>
          </div>
        </div>

        <div class="ion-zoom-canvas-wrap cgs-stale-surface" data-slot="canvas-wrap">
          <div class="cgs-loading-hairline" data-slot="zoom-loading-hairline" hidden></div>
          <div
            class="cgs-computing-pill"
            data-slot="zoom-computing-pill"
            role="status"
            aria-live="polite"
            hidden
          >
            <span class="cgs-computing-dot" aria-hidden="true"></span>
            <span data-slot="zoom-computing-text">Computing…</span>
          </div>
          <div
            class="ion-zoom-cold-skeleton"
            data-slot="zoom-cold-skeleton"
            role="status"
            aria-busy="false"
            aria-label="Loading ion velocity profile"
            hidden
          >
            <div class="cgs-skeleton-stack">
              <div class="cgs-skeleton-card">
                <div class="cgs-skeleton-line cgs-skeleton-line--title" style="width:40%"></div>
                <div class="cgs-skeleton-line" style="width:96%;height:150px"></div>
                <div class="cgs-skeleton-line cgs-skeleton-line--sm" style="width:62%"></div>
              </div>
              <div class="cgs-skeleton-card">
                <div class="cgs-skeleton-line cgs-skeleton-line--title" style="width:30%"></div>
                <div class="cgs-skeleton-line" style="width:92%;height:64px"></div>
              </div>
            </div>
          </div>
          <canvas
            class="ion-zoom-canvas"
            data-slot="canvas"
            data-cursor="crosshair"
            tabindex="0"
            role="application"
            aria-label="Single-ion velocity profile canvas. Use Left and Right arrow keys to probe velocity, Shift plus Arrows for fine steps, Enter to highlight in 3D."
          ></canvas>
          <button type="button" class="ion-zoom-reset-btn mono" data-action="reset-zoom" data-cursor="pointer" hidden>↺ Reset Zoom</button>
          <div class="ion-zoom-hud mono" data-slot="hud"></div>
        </div>

        <div class="ion-zoom-table-section">
          <div class="ion-zoom-table-head">
            <span data-slot="table-title">Voigt Component Decomposition</span>
            <div class="ion-zoom-table-head-right">
              <span class="mono" data-slot="table-meta">Drag horizontally to zoom — scroll to zoom — double-click to reset</span>
              <button
                type="button"
                class="mini-pill-btn ion-zoom-thermal-latex-btn"
                data-zoom-copy-thermal-latex
                data-thermal-only
                data-cursor="pointer"
                hidden
                data-tooltip="Copy publication-ready LaTeX table for matched T / b_nt cloud thermometer"
              >Copy LaTeX</button>
            </div>
          </div>
          <div class="ion-zoom-table-scroll">
            <table class="ion-zoom-table mono">
              <thead data-slot="table-head">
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
    this.wavePillEl = this.el.querySelector('[data-slot="wave-pill"]')!;
    this.obsWavePillEl = this.el.querySelector('[data-zoom-obs-wavelength]')!;
    this.obsStatusPillEl = this.el.querySelector('[data-zoom-obs-status]')!;
    this.subtitleEl = this.el.querySelector('[data-slot="subtitle"]')!;
    this.metricsEl = this.el.querySelector('[data-slot="metrics"]')!;
    this.kinematicsEl = this.el.querySelector('[data-zoom-kinematics]')!;
    this.lsfComparePickerEl = this.el.querySelector('[data-zoom-lsf-picker]')!;
    this.lsfCompareSelectEl = this.el.querySelector('[data-zoom-lsf-compare]')!;
    this.lsfCompareBarEl = this.el.querySelector('[data-zoom-lsf-readout]')!;
    this.lsfCompareMetricsEl = this.el.querySelector('[data-slot="lsf-metrics"]')!;
    this.lsfCompareClearBtn = this.el.querySelector('[data-zoom-lsf-clear]')!;
    this.caliperBarEl = this.el.querySelector('[data-zoom-caliper-readout]')!;
    this.caliperMetricsEl = this.el.querySelector('[data-slot="caliper-metrics"]')!;
    this.copyCaliperBtn = this.el.querySelector('[data-zoom-copy-caliper]')!;
    this.clearCaliperBtn = this.el.querySelector('[data-zoom-clear-caliper]')!;
    this.measureBtn = this.el.querySelector('[data-zoom-measure]')!;
    this.continuumBtn = this.el.querySelector('[data-zoom-continuum]')!;
    this.continuumBarEl = this.el.querySelector('[data-zoom-continuum-bar]')!;
    this.continuumMetricsEl = this.el.querySelector('[data-slot="continuum-metrics"]')!;
    this.continuumNormBtn = this.el.querySelector('[data-cont-norm]')!;
    this.linesBtn = this.el.querySelector('[data-zoom-lines]')!;
    this.linesBarEl = this.el.querySelector('[data-zoom-lines-bar]')!;
    this.linesPresetSelectEl = this.el.querySelector('[data-zoom-lines-preset]')!;
    this.linesZInputEl = this.el.querySelector('[data-zoom-lines-z]')!;
    this.linesSliderEl = this.el.querySelector('[data-zoom-lines-slider]')!;
    this.linesReadoutEl = this.el.querySelector('[data-slot="lines-readout"]')!;
    this.linesResetBtn = this.el.querySelector('[data-zoom-lines-reset]')!;
    this.statusPillEl = this.el.querySelector('[data-slot="status-pill"]')!;
    this.refitBtn = this.el.querySelector('[data-action="refit-voigt"]')!;
    this.copyLatexBtn = this.el.querySelector('[data-zoom-copy-latex]')!;
    this.exportFitsBtn = this.el.querySelector('[data-action="export-fits"]')!;
    this.exportAsciiBtn = this.el.querySelector('[data-action="export-ascii"]')!;
    this.canvasWrap = this.el.querySelector('[data-slot="canvas-wrap"]')!;
    this.canvas = this.el.querySelector('[data-slot="canvas"]')!;
    this.loadingHairlineEl = this.el.querySelector('[data-slot="zoom-loading-hairline"]')!;
    this.computingPillEl = this.el.querySelector('[data-slot="zoom-computing-pill"]')!;
    this.computingTextEl = this.el.querySelector('[data-slot="zoom-computing-text"]')!;
    this.coldSkeletonEl = this.el.querySelector('[data-slot="zoom-cold-skeleton"]')!;
    this.ctx = this.canvas.getContext('2d');
    this.hudEl = this.el.querySelector('[data-slot="hud"]')!;
    this.resetZoomBtn = this.el.querySelector('[data-action="reset-zoom"]')!;
    this.tableTitleEl = this.el.querySelector('[data-slot="table-title"]')!;
    this.tableMetaEl = this.el.querySelector('[data-slot="table-meta"]')!;
    this.tableHeadEl = this.el.querySelector('[data-slot="table-head"]')!;
    this.tableBodyEl = this.el.querySelector('[data-slot="table-body"]')!;
    this.tableFootEl = this.el.querySelector('[data-slot="table-foot"]')!;
    this.thermalPartnerPickerEl = this.el.querySelector('.ion-zoom-partner-picker')!;
    this.thermalPartnerSelectEl = this.el.querySelector('[data-zoom-thermal-partner]')!;
    this.copyThermalLatexBtn = this.el.querySelector('[data-zoom-copy-thermal-latex]')!;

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
      if (!this.measureMode && this.continuumMode) {
        this.setContinuumMode(false);
      }
      this.setMeasureMode(!this.measureMode);
      uisfx.play(this.measureMode ? 'toggle-on' : 'toggle-off');
    });

    this.continuumBtn.addEventListener('click', () => {
      if (!this.continuumMode && this.measureMode) {
        this.setMeasureMode(false);
      }
      this.setContinuumMode(!this.continuumMode);
      uisfx.play(this.continuumMode ? 'toggle-on' : 'toggle-off');
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-cont-deg]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const deg = Number(btn.dataset.contDeg);
        if (!Number.isFinite(deg)) return;
        this.continuumDegree = Math.max(0, Math.min(4, Math.floor(deg)));
        this.el.querySelectorAll<HTMLButtonElement>('[data-cont-deg]').forEach((b) => {
          const active = Number(b.dataset.contDeg) === this.continuumDegree;
          b.classList.toggle('active', active);
          b.setAttribute('aria-pressed', String(active));
        });
        uisfx.play('select');
        this.recomputeContinuumFit();
        this.recomputeActiveKinematics();
        this.recomputeCaliperKinematics();
        this.syncHeaderAndTable();
        this.draw();
      });
    });

    this.continuumNormBtn.addEventListener('click', () => {
      this.continuumShowNormalized = !this.continuumShowNormalized;
      this.continuumNormBtn.classList.toggle('active', this.continuumShowNormalized);
      this.continuumNormBtn.setAttribute('aria-pressed', String(this.continuumShowNormalized));
      uisfx.play(this.continuumShowNormalized ? 'toggle-on' : 'toggle-off');
      this.recomputeActiveKinematics();
      this.recomputeCaliperKinematics();
      this.syncHeaderAndTable();
      this.draw();
    });

    this.el.querySelector('[data-cont-auto]')?.addEventListener('click', () => {
      if (!this.context) return;
      const spec = this.context.spec;
      const obs = spec.noisy.length === spec.velocity.length ? spec.noisy : spec.intrinsic;
      this.continuumWindows = suggestContinuumWindows(spec.velocity, obs);
      uisfx.play('click');
      this.recomputeContinuumFit();
      this.recomputeActiveKinematics();
      this.recomputeCaliperKinematics();
      this.syncHeaderAndTable();
      this.draw();
    });

    this.el.querySelector('[data-cont-apply]')?.addEventListener('click', () => {
      if (!this.context) return;
      if (!this.continuumFit) this.recomputeContinuumFit();
      this.continuumApplied = true;
      this.continuumShowNormalized = true;
      this.continuumNormBtn.classList.toggle('active', true);
      this.continuumNormBtn.setAttribute('aria-pressed', 'true');
      this.recomputeActiveKinematics();
      this.recomputeCaliperKinematics();
      this.syncHeaderAndTable();
      this.triggerVoigtRefit();
    });

    this.el.querySelector('[data-cont-clear]')?.addEventListener('click', () => {
      uisfx.play('click');
      this.clearContinuum();
    });

    this.linesBtn.addEventListener('click', () => {
      this.setLineOverlayEnabled(!this.lineOverlayEnabled);
      uisfx.play(this.lineOverlayEnabled ? 'toggle-on' : 'toggle-off');
    });

    this.linesPresetSelectEl.addEventListener('change', () => {
      this.setLineOverlayPreset(this.linesPresetSelectEl.value as LineListPresetId);
      uisfx.play('select');
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-lines-anchor]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const anchor = btn.dataset.linesAnchor as LineListAnchorMode;
        if (!anchor) return;
        this.setLineOverlayAnchor(anchor);
        uisfx.play('select');
      });
    });

    this.sliderDrawScheduler = createRafScheduler(() => {
      if (this.destroyed || !this.openState) return;
      this.syncLineOverlayControls();
      this.draw();
    });

    this.linesZInputEl.addEventListener('input', () => {
      if (this.destroyed) return;
      const parsed = Number.parseFloat(this.linesZInputEl.value);
      if (!Number.isFinite(parsed)) return;
      const clamped = Math.max(0, Math.min(15, parsed));
      this.lineOverlayAnchor = 'custom';
      this.lineOverlayCustomAnchorZ = clamped;
      this.lineOverlayZList = clamped;
      this.lineOverlayScrubDvKms = 0;
      this.linesSliderEl.value = '0';
      this.sliderDrawScheduler.schedule();
    });

    const syncZInputOnBlur = () => {
      if (this.destroyed) return;
      const zEff = effectiveLineRedshift(this.lineOverlayZList, this.lineOverlayScrubDvKms);
      this.linesZInputEl.value = (Number.isFinite(zEff) ? Math.max(0, Math.min(15, zEff)) : 0).toFixed(4);
    };
    this.linesZInputEl.addEventListener('blur', syncZInputOnBlur);
    this.linesZInputEl.addEventListener('change', syncZInputOnBlur);

    this.linesSliderEl.addEventListener('input', () => {
      if (this.destroyed) return;
      const dv = Number.parseFloat(this.linesSliderEl.value);
      this.lineOverlayScrubDvKms = Number.isFinite(dv) ? Math.max(-500, Math.min(500, dv)) : 0;
      this.sliderDrawScheduler.schedule();
    });

    const commitScrub = () => {
      this.commitLineOverlayScrub();
    };
    this.linesSliderEl.addEventListener('pointerup', commitScrub);
    this.linesSliderEl.addEventListener('change', commitScrub);
    this.linesSliderEl.addEventListener('keyup', (e) => {
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        commitScrub();
      }
    });

    this.linesResetBtn.addEventListener('click', () => {
      uisfx.play('click');
      this.resetLineOverlayShift();
    });

    this.copyCaliperBtn.addEventListener('click', () => {
      void this.copyCaliperRow();
    });

    this.clearCaliperBtn.addEventListener('click', () => {
      uisfx.play('click');
      this.clearCaliper();
    });

    this.lsfCompareSelectEl.addEventListener('change', () => {
      this.setCompareLsfPreset(this.lsfCompareSelectEl.value);
      uisfx.play(this.compareLsfPresetId === 'off' ? 'toggle-off' : 'select');
    });

    this.lsfCompareClearBtn.addEventListener('click', () => {
      uisfx.play('toggle-off');
      this.setCompareLsfPreset('off');
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-zoom-view]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const raw = btn.dataset.zoomView;
        const mode: IonZoomViewMode =
          raw === 'cog' ? 'cog' : raw === 'thermal' ? 'thermal' : 'voigt';
        if (this.viewMode === mode) return;
        uisfx.play('select');
        this.setViewMode(mode);
      });
    });

    this.thermalPartnerSelectEl.addEventListener('change', () => {
      this.thermalPartnerIonId = this.thermalPartnerSelectEl.value || null;
      this.thermalHoverIdx = null;
      uisfx.play('select');
      this.recomputeThermalDecomposition();
      this.syncHeaderAndTable();
      this.draw();
    });

    this.copyThermalLatexBtn.addEventListener('click', () => {
      void this.copyThermalLatex();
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

    this.el.querySelector('[data-action="open-voigt-lab"]')?.addEventListener('click', () => {
      if (!this.context) return;
      const payload = { spec: this.context.spec, state: this.context.state };
      uisfx.play('popover-open');
      this.close();
      window.dispatchEvent(new CustomEvent('cgs:open-voigt-lab', { detail: payload }));
    });

    this.el.querySelector('[data-action="export-csv"]')?.addEventListener('click', () => {
      uisfx.play('click');
      this.exportCsv();
    });

    this.exportFitsBtn.addEventListener('click', () => {
      uisfx.play('click');
      void this.exportServerSpectrum('fits');
    });

    this.exportAsciiBtn.addEventListener('click', () => {
      uisfx.play('click');
      void this.exportServerSpectrum('ascii');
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

    // Interactive velocity crosshair, drag-zoom, Shift+Drag / Measure caliper (Voigt mode), CoG & T/b_nt inspection
    this.canvas.addEventListener('pointerdown', (e) => {
      if (this.viewMode !== 'voigt') return;
      if (e.button !== 0 || !this.lastLayout) return;
      const rect = this.canvas.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      const l = this.lastLayout;
      if (x >= l.plotX && x <= l.plotX + l.plotW && y >= l.topY && y <= l.botY + l.botH) {
        const useCaliper = e.shiftKey || this.measureMode;
        const useContinuum = !useCaliper && this.continuumMode && y <= l.topY + l.topH;
        this.dragMode = useCaliper ? 'caliper' : useContinuum ? 'continuum' : 'zoom';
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

    const processPointerMove = (e: PointerEvent) => {
      if (!this.context) return;
      const rect = this.canvas.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;

      if (this.viewMode === 'cog') {
        this.handleCogPointerMove(x, y);
        return;
      }
      if (this.viewMode === 'thermal') {
        this.handleThermalPointerMove(x, y);
        return;
      }

      if (!this.lastLayout) return;
      const l = this.lastLayout;
      let caliperChanged = false;

      if (this.dragStartX !== null) {
        this.dragCurX = Math.max(l.plotX, Math.min(l.plotX + l.plotW, x));
        if (this.dragMode === 'caliper' && this.dragAnchorVel !== null) {
          const curVel = pixelToVel(l, this.dragCurX);
          const v0 = Math.min(this.dragAnchorVel, curVel);
          const v1 = Math.max(this.dragAnchorVel, curVel);
          if (Math.abs(this.dragCurX - this.dragStartX) >= 5 && v1 - v0 >= 1) {
            this.caliperWindow = [v0, v1];
            caliperChanged = true;
            this.recomputeCaliperKinematics();
            this.syncCaliperReadout();
            this.syncCompareLsfReadout();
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
      this.draw(!caliperChanged);
    };

    this.pointerMoveScheduler = createRafScheduler(() => {
      if (this.destroyed || !this.openState) return;
      const ev = this.pendingPointerEv;
      this.pendingPointerEv = null;
      if (ev) processPointerMove(ev);
    });

    this.canvas.addEventListener('pointermove', (e) => {
      this.pendingPointerEv = e;
      this.pointerMoveScheduler.schedule();
    });

    const finishDrag = (e?: PointerEvent) => {
      if (e) {
        this.pointerMoveScheduler?.flush();
        if (this.dragStartX !== null && this.lastLayout) {
          const rect = this.canvas.getBoundingClientRect();
          const x = e.clientX - rect.left;
          const l = this.lastLayout;
          this.dragCurX = Math.max(l.plotX, Math.min(l.plotX + l.plotW, x));
        }
      } else {
        this.pointerMoveScheduler?.cancel();
        this.pendingPointerEv = null;
      }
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
        if (Number.isFinite(v0) && Number.isFinite(v1) && x1 - x0 >= 6 && v1 - v0 >= 2) {
          this.caliperWindow = [v0, v1];
          this.recomputeCaliperKinematics();
          this.syncCaliperReadout();
          this.syncCompareLsfReadout();
          uisfx.play('select');
        }
      } else if (mode === 'continuum') {
        const v0 = pixelToVel(l, x0);
        const v1 = pixelToVel(l, x1);
        if (Number.isFinite(v0) && Number.isFinite(v1) && x1 - x0 >= 6 && v1 - v0 >= 4) {
          const nextWins = this.continuumWindows.length >= 4
            ? [...this.continuumWindows.slice(1), [v0, v1] as ContinuumWindow]
            : [...this.continuumWindows, [v0, v1] as ContinuumWindow];
          this.continuumWindows = nextWins;
          this.recomputeContinuumFit();
          this.recomputeActiveKinematics();
          this.recomputeCaliperKinematics();
          this.syncHeaderAndTable();
          uisfx.play('select');
        }
      } else if (x1 - x0 >= 14) {
        const v0 = pixelToVel(l, x0);
        const v1 = pixelToVel(l, x1);
        if (Number.isFinite(v0) && Number.isFinite(v1) && v1 - v0 >= 16) {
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
      this.pointerMoveScheduler?.cancel();
      this.pendingPointerEv = null;
      if (this.viewMode === 'cog') {
        const hadHover = this.cogHover !== null || this.hoveredCompIdx !== null;
        this.cogHover = null;
        this.hoveredCompIdx = null;
        this.syncTableRowHighlight();
        this.hudEl.classList.remove('visible');
        if (hadHover) this.draw();
        return;
      }
      if (this.viewMode === 'thermal') {
        const hadHover = this.thermalHoverIdx !== null;
        this.thermalHoverIdx = null;
        this.syncTableRowHighlight();
        this.hudEl.classList.remove('visible');
        if (hadHover) this.draw();
        return;
      }
      if (this.dragStartX !== null) return;
      this.hoverVel = null;
      this.hudEl.classList.remove('visible');
      this.canvas.classList.remove('is-handle-hover');
      this.draw();
    });

    this.canvas.addEventListener('dblclick', () => {
      if (this.viewMode !== 'voigt') return;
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
        if (this.destroyed || this.viewMode !== 'voigt') return;
        if (!this.lastLayout || !this.context || !Number.isFinite(e.deltaY)) return;
        e.preventDefault();
        const rect = this.canvas.getBoundingClientRect();
        const x = e.clientX - rect.left;
        const l = this.lastLayout;
        if (!Number.isFinite(x) || x < l.plotX || x > l.plotX + l.plotW) return;
        const vWin = this.getFullVelocityBounds();
        const fullSpan = vWin[1] - vWin[0];
        if (!Number.isFinite(fullSpan) || !(fullSpan > 0)) return;
        const frac = (x - l.plotX) / Math.max(1, l.plotW);
        const curSpan = l.vMax - l.vMin;
        if (!Number.isFinite(curSpan) || !(curSpan > 0)) return;
        const pivot = l.vMin + frac * curSpan;
        const zoomFactor = e.deltaY > 0 ? 1.24 : 0.80;
        const minSpan = Math.min(40, fullSpan);
        const nextSpan = Math.max(minSpan, Math.min(fullSpan, curSpan * zoomFactor));
        if (!Number.isFinite(nextSpan) || nextSpan >= fullSpan * 0.985) {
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
          if (Number.isFinite(nextMin) && Number.isFinite(nextMax) && nextMax > nextMin) {
            this.zoomRange = [nextMin, nextMax];
            this.resetZoomBtn.hidden = false;
          }
        }
        this.draw();
      },
      { passive: false },
    );

    if (typeof ResizeObserver !== 'undefined') {
      this.ro = new ResizeObserver(() => {
        if (this.openState) this.resizeCanvas();
      });
      this.ro.observe(this.canvasWrap);
    }
  }

  private canStepIon(): boolean {
    if (!this.context) return false;
    return this.ionList.length > 1 || Boolean(this.context.onStepIon);
  }

  private handleKeyDown(e: KeyboardEvent): void {
    if (this.destroyed || !this.openState) return;
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Escape' && !e.defaultPrevented) {
      consumeEscapeEvent(e);
      this.close();
      return;
    }
    if (
      !e.metaKey &&
      !e.ctrlKey &&
      !e.altKey &&
      (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'Enter')
    ) {
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable) {
        return;
      }
      // Keyboard velocity-cursor probing when canvas itself holds focus
      if (
        target === this.canvas &&
        this.viewMode === 'voigt' &&
        this.lastLayout &&
        Number.isFinite(this.lastLayout.vMin) &&
        Number.isFinite(this.lastLayout.vMax) &&
        this.context
      ) {
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
          e.preventDefault();
          e.stopImmediatePropagation();
          const step = e.shiftKey ? 3 : 15;
          const delta = e.key === 'ArrowLeft' ? -step : step;
          const cur = this.hoverVel ?? 0;
          const nextVel = Math.max(
            this.lastLayout.vMin,
            Math.min(this.lastLayout.vMax, cur + delta),
          );
          this.hoverVel = nextVel;
          this.updateHoverHud(nextVel);
          this.draw();
          return;
        }
        if (e.key === 'Enter' && this.hoverVel !== null) {
          e.preventDefault();
          e.stopImmediatePropagation();
          window.dispatchEvent(
            new CustomEvent('cgs:highlight-velocity', {
              detail: {
                v_kms: this.hoverVel,
                ion: this.context.spec.label,
                logN: this.context.spec.logNTotal,
                ew_mA: this.context.spec.ewMilliA,
                band: this.context.spec.band,
                velWindow: this.context.state.spectraControls.velWindow,
                active: true,
                pinned: true,
              },
            }),
          );
          return;
        }
      }
      if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && this.canStepIon()) {
        e.preventDefault();
        e.stopImmediatePropagation();
        this.stepIon(e.key === 'ArrowLeft' ? -1 : 1);
      }
    }
  }

  open(ctx: IonZoomContext, opts?: { preserveView?: boolean }): void {
    if (this.destroyed || !ctx || !ctx.spec) return;
    if (!this.el.isConnected && document.body) {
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
      this.viewMode = 'voigt';
      this.zoomRange = null;
      this.caliperWindow = null;
      this.caliperKinematics = null;
      this.caliperKinematicsSS = null;
      this.continuumMode = false;
      this.continuumWindows = [];
      this.continuumFit = null;
      this.continuumShowNormalized = false;
      this.continuumApplied = false;
      this.continuumBtn.classList.remove('active');
      this.continuumBtn.setAttribute('aria-pressed', 'false');
      this.continuumNormBtn.classList.remove('active');
      this.continuumNormBtn.setAttribute('aria-pressed', 'false');
      this.lineOverlayPresetId = recommendedPresetForBand(ctx.spec.band);
      this.lineOverlayAnchor = 'host';
      this.lineOverlayZList = this.getHostRedshift();
      this.lineOverlayScrubDvKms = 0;
      this.linesSliderEl.value = '0';
    } else if (this.lineOverlayAnchor === 'host') {
      this.lineOverlayZList = this.getHostRedshift();
    }
    this.cogHover = null;
    this.lastCogLayout = null;
    this.cogDataset = null;
    this.thermalHoverIdx = null;
    this.lastThermalLayout = null;
    this.thermalPartnerIonId = null;
    this.partnerFitCache.clear();
    this.resetZoomBtn.hidden = this.viewMode !== 'voigt' || this.zoomRange === null;
    this.hoverVel = null;
    this.hoveredCompIdx = null;
    this.hudEl.classList.remove('visible');
    this.fitSourceBadge =
      ctx.detailComponents && ctx.detailComponents.length > 0
        ? 'Catalog Voigt Fit'
        : ctx.spec.components.length > 0
          ? 'Voigt Model'
          : 'LSF Profile';

    this.syncViewModeChrome();
    this.rebuildDecompositionFromContext();
    if (this.viewMode === 'thermal') {
      this.recomputeThermalDecomposition();
    }
    this.syncHeaderAndTable();
    if (this.viewMode === 'cog') {
      this.ensureCogDataForActiveIon();
    }

    const wasOpen = this.openState;
    if (!wasOpen) {
      this.openerEl = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    }
    this.openState = true;
    this.el.classList.add('open');
    this.el.setAttribute('aria-hidden', 'false');
    (this._focusTrap ??= new ModalFocusTrap(this.el)).activate();
    if (!wasOpen) {
      try {
        this.el.querySelector<HTMLElement>('.ion-zoom-card')?.focus({ preventScroll: true });
      } catch {
        // Ignore focus errors in mock DOMs
      }
      uisfx.play('popover-open');
    }

    // Synchronously redraw immediately so switching theme or ion never flashes stale canvas pixels
    this.resizeCanvas();
    if (this.openRafId !== null) {
      window.cancelAnimationFrame(this.openRafId);
      this.openRafId = null;
    }
    if (typeof requestAnimationFrame === 'function') {
      this.openRafId = requestAnimationFrame(() => {
        this.openRafId = null;
        if (this.destroyed || !this.openState) return;
        this.resizeCanvas();
      });
    }
  }

  update(ctx: IonZoomContext, opts?: { preserveView?: boolean }): void {
    if (this.destroyed || !this.openState || !ctx || !ctx.spec) return;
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
      this.caliperKinematicsSS = null;
      this.lineOverlayPresetId = recommendedPresetForBand(ctx.spec.band);
      this.lineOverlayAnchor = 'host';
      this.lineOverlayZList = this.getHostRedshift();
      this.lineOverlayScrubDvKms = 0;
      this.linesSliderEl.value = '0';
    } else if (this.lineOverlayAnchor === 'host') {
      this.lineOverlayZList = this.getHostRedshift();
    }
    this.syncLineOverlayControls();
    if (!sameIon) {
      this.cogHover = null;
      this.cogDataset = null;
      this.thermalHoverIdx = null;
      this.thermalPartnerIonId = null;
      this.continuumWindows = [];
      this.continuumFit = null;
      this.continuumApplied = false;
      if (this.continuumMode) {
        this.recomputeContinuumFit();
      }
    }
    this.partnerFitCache.clear();
    this.resetZoomBtn.hidden = this.viewMode !== 'voigt' || this.zoomRange === null;
    this.fitSourceBadge =
      ctx.detailComponents && ctx.detailComponents.length > 0
        ? 'Catalog Voigt Fit'
        : ctx.spec.components.length > 0
          ? 'Voigt Model'
          : 'LSF Profile';
    this.rebuildDecompositionFromContext();
    if (this.viewMode === 'thermal') {
      this.recomputeThermalDecomposition();
    }
    this.syncHeaderAndTable();
    if (this.viewMode === 'cog') {
      this.ensureCogDataForActiveIon();
    }
    this.draw();
  }

  private setTempButtonLabel(
    btn: HTMLButtonElement | null | undefined,
    tempLabel: string,
    idleLabel: string,
    delayMs: number,
    withActiveClass = true,
  ): void {
    if (!btn) return;
    const prev = this.tempLabelTimers.get(btn);
    if (prev) {
      window.clearTimeout(prev.timer);
      this.tempLabelTimers.delete(btn);
    }
    if (this.destroyed || !btn.isConnected) return;
    btn.textContent = tempLabel;
    if (withActiveClass) btn.classList.add('active');
    const timer = window.setTimeout(() => {
      this.tempLabelTimers.delete(btn);
      if (!this.destroyed && btn.isConnected) {
        btn.textContent = idleLabel;
        if (withActiveClass) btn.classList.remove('active');
      }
    }, delayMs);
    this.tempLabelTimers.set(btn, { timer, label: idleLabel });
  }

  private clearTempButtonTimers(resetLabels: boolean): void {
    for (const [btn, entry] of this.tempLabelTimers.entries()) {
      window.clearTimeout(entry.timer);
      if (resetLabels && btn.isConnected) {
        btn.textContent = entry.label;
        btn.classList.remove('active');
      }
    }
    this.tempLabelTimers.clear();
  }

  private resetRefitButton(): void {
    if (!this.refitBtn) return;
    this.refitBtn.classList.remove('ion-zoom-btn-busy');
    if (this.refitBtnOrigHtml !== null) {
      this.refitBtn.innerHTML = this.refitBtnOrigHtml;
      this.refitBtnOrigHtml = null;
    }
  }

  private cancelThermalRequest(): void {
    this.thermalFetchToken += 1;
    if (this.thermalAbortTimer !== null) {
      window.clearTimeout(this.thermalAbortTimer);
      this.thermalAbortTimer = null;
    }
    if (this.thermalAbortCtrl) {
      const ctrl = this.thermalAbortCtrl;
      this.thermalAbortCtrl = null;
      ctrl.abort();
    }
    this.endAsyncTask('thermal');
  }

  close(opts?: { silent?: boolean }): void {
    this._focusTrap?.deactivate({ restoreFocus: !opts?.silent });
    if (!this.openState) {
      this.openerEl = null;
      return;
    }
    if (this.openRafId !== null) {
      window.cancelAnimationFrame(this.openRafId);
      this.openRafId = null;
    }
    if (this.refitRafId !== null) {
      if (typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(this.refitRafId);
      } else {
        window.cancelAnimationFrame(this.refitRafId);
      }
      this.refitRafId = null;
      this.resetRefitButton();
    }
    this.pointerMoveScheduler?.cancel();
    this.sliderDrawScheduler?.cancel();
    this.pendingPointerEv = null;
    this.cogFetchToken += 1;
    this.cancelThermalRequest();
    this.clearTempButtonTimers(true);
    this.canvasWrapCssW = 0;
    this.canvasWrapCssH = 0;
    this.openState = false;
    this.el.classList.remove('open');
    this.el.setAttribute('aria-hidden', 'true');
    this.hoverVel = null;
    this.hoveredCompIdx = null;
    this.thermalHoverIdx = null;
    this.cogHover = null;
    this.dragStartX = null;
    this.dragCurX = null;
    this.dragMode = null;
    this.dragAnchorVel = null;
    this.setMeasureMode(false);
    this.hudEl.classList.remove('visible');
    this.canvas.classList.remove('is-handle-hover');
    this.activeAsyncTasks?.clear();
    this.syncLoadingUi();
    const opener = this.openerEl;
    this.openerEl = null;
    if (!opts?.silent && !this.destroyed && opener && opener.isConnected) {
      try {
        opener.focus();
      } catch {
        // Ignore focus restoration errors in mock DOMs
      }
    }
    if (!opts?.silent && !this.destroyed) {
      uisfx.play('popover-close');
    }
  }

  private setViewMode(mode: IonZoomViewMode): void {
    this.viewMode = mode;
    this.hoverVel = null;
    this.cogHover = null;
    this.hoveredCompIdx = null;
    this.thermalHoverIdx = null;
    this.hudEl.classList.remove('visible');
    this.syncTableRowHighlight();
    this.syncViewModeChrome();
    if (mode === 'cog') {
      this.ensureCogDataForActiveIon();
    } else if (mode === 'thermal') {
      this.recomputeThermalDecomposition();
    }
    this.syncHeaderAndTable();
    this.draw();
  }

  private syncViewModeChrome(): void {
    const isVoigt = this.viewMode === 'voigt';
    const isThermal = this.viewMode === 'thermal';
    this.el.querySelectorAll<HTMLButtonElement>('[data-zoom-view]').forEach((b) => {
      const active = b.dataset.zoomView === this.viewMode;
      b.classList.toggle('active', active);
      b.setAttribute('aria-pressed', String(active));
    });
    this.el.querySelectorAll<HTMLElement>('[data-voigt-only]').forEach((el) => {
      el.hidden = !isVoigt;
    });
    this.el.querySelectorAll<HTMLElement>('[data-thermal-only]').forEach((el) => {
      el.hidden = !isThermal;
    });
    this.canvas.classList.toggle('is-measuring', isVoigt && this.measureMode);
    if (!isVoigt) {
      this.canvas.classList.remove('is-handle-hover');
    }
    this.resetZoomBtn.hidden = !isVoigt || this.zoomRange === null;
    this.syncCaliperReadout();
    this.syncCompareLsfReadout();
    this.syncLineOverlayControls();
  }

  private getHostRedshift(): number {
    const obsState = getObservatoryState();
    if (obsState.zObs > 0) return obsState.zObs;
    return this.context?.state.activeObject.redshift || 0;
  }

  private setLineOverlayEnabled(enabled: boolean): void {
    this.lineOverlayEnabled = enabled;
    if (enabled && this.context && this.lineOverlayAnchor === 'host' && this.lineOverlayScrubDvKms === 0) {
      this.lineOverlayZList = this.getHostRedshift();
    }
    this.syncLineOverlayControls();
    this.resizeCanvas();
  }

  private setLineOverlayPreset(presetId: LineListPresetId): void {
    this.lineOverlayPresetId = presetId;
    const preset = getLineListPreset(presetId);
    if (preset.defaultAnchor === 'mw') {
      this.lineOverlayAnchor = 'mw';
      this.lineOverlayZList = 0;
      this.lineOverlayScrubDvKms = 0;
      this.linesSliderEl.value = '0';
    } else if (this.lineOverlayAnchor === 'mw') {
      this.lineOverlayAnchor = 'host';
      this.lineOverlayZList = this.getHostRedshift();
      this.lineOverlayScrubDvKms = 0;
      this.linesSliderEl.value = '0';
    }
    this.syncLineOverlayControls();
    this.draw();
  }

  private getLineOverlayAnchorRedshift(): number {
    return resolveLineOverlayAnchorRedshift(
      this.lineOverlayAnchor,
      this.getHostRedshift(),
      this.lineOverlayCustomAnchorZ,
    );
  }

  private setLineOverlayAnchor(anchor: LineListAnchorMode): void {
    this.lineOverlayAnchor = anchor;
    this.lineOverlayScrubDvKms = 0;
    this.linesSliderEl.value = '0';
    if (anchor === 'host') {
      this.lineOverlayZList = this.getHostRedshift();
    } else if (anchor === 'mw') {
      this.lineOverlayZList = 0;
    } else if (anchor === 'custom') {
      const parsed = Number.parseFloat(this.linesZInputEl.value);
      const customZ = Number.isFinite(parsed)
        ? Math.max(0, Math.min(15, parsed))
        : Math.max(0, Math.min(15, this.lineOverlayZList));
      this.lineOverlayCustomAnchorZ = customZ;
      this.lineOverlayZList = customZ;
      this.linesZInputEl.focus();
      this.linesZInputEl.select();
    }
    this.syncLineOverlayControls();
    this.draw();
  }

  private commitLineOverlayScrub(): void {
    if (this.lineOverlayScrubDvKms === 0) return;
    this.lineOverlayZList = snapBackAccumulateRedshift(
      this.lineOverlayZList,
      this.lineOverlayScrubDvKms,
    );
    this.lineOverlayScrubDvKms = 0;
    this.linesSliderEl.value = '0';
    this.syncLineOverlayControls();
    this.draw();
  }

  private resetLineOverlayShift(): void {
    this.lineOverlayScrubDvKms = 0;
    this.linesSliderEl.value = '0';
    this.lineOverlayZList = this.getLineOverlayAnchorRedshift();
    this.syncLineOverlayControls();
    this.draw();
  }

  private syncLineOverlayControls(): void {
    const showBar = this.viewMode === 'voigt' && this.lineOverlayEnabled;
    this.linesBtn.classList.toggle('active', this.lineOverlayEnabled);
    this.linesBtn.setAttribute('aria-pressed', String(this.lineOverlayEnabled));
    this.linesBarEl.hidden = !showBar;
    this.canvasWrap.classList.toggle('has-line-overlay', showBar);
    this.linesPresetSelectEl.value = this.lineOverlayPresetId;

    this.el.querySelectorAll<HTMLButtonElement>('[data-lines-anchor]').forEach((btn) => {
      const active = btn.dataset.linesAnchor === this.lineOverlayAnchor;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    });

    const zEff = effectiveLineRedshift(this.lineOverlayZList, this.lineOverlayScrubDvKms);
    if (document.activeElement !== this.linesZInputEl) {
      this.linesZInputEl.value = zEff.toFixed(4);
    }

    const anchorZ = this.getLineOverlayAnchorRedshift();
    const totalDv = velocityOffsetFromRedshiftKms(zEff, anchorZ);
    const dvText = formatDeltaVelocityKms(totalDv);
    const zText = formatRedshiftReadout(zEff);
    const countLabel =
      this.lineOverlayCountInWindow === 1
        ? '1 line'
        : `${this.lineOverlayCountInWindow} lines`;
    this.linesReadoutEl.innerHTML = `<strong>${dvText}</strong><span>${zText}</span><span>${countLabel}</span>`;
    this.linesResetBtn.disabled = Math.abs(totalDv) < 0.05 && this.lineOverlayScrubDvKms === 0;
  }

  private beginAsyncTask(key: string, label: string): void {
    if (!this.activeAsyncTasks) this.activeAsyncTasks = new Map<string, string>();
    this.activeAsyncTasks.set(key, label);
    this.syncLoadingUi();
  }

  private endAsyncTask(key: string): void {
    this.activeAsyncTasks?.delete(key);
    this.syncLoadingUi();
  }

  private syncLoadingUi(): void {
    const tasks = this.activeAsyncTasks;
    const busy = Boolean(tasks && tasks.size > 0);
    const labels = tasks ? Array.from(tasks.values()) : [];
    const activeLabel = labels.length > 0 ? labels[labels.length - 1] : '';
    if (this.loadingHairlineEl) this.loadingHairlineEl.hidden = !busy;
    if (this.computingPillEl) this.computingPillEl.hidden = !busy;
    if (activeLabel && this.computingTextEl) {
      this.computingTextEl.textContent = activeLabel;
    }
    const showColdSkeleton = busy && this.context === null;
    if (this.coldSkeletonEl) {
      this.coldSkeletonEl.hidden = !showColdSkeleton;
      this.coldSkeletonEl.setAttribute('aria-busy', showColdSkeleton ? 'true' : 'false');
    }
    if (this.canvasWrap) {
      this.canvasWrap.classList.toggle('is-stale-loading', busy && this.context !== null);
    }
  }

  private ensureCogDataForActiveIon(): void {
    if (!this.context) return;
    const { spec } = this.context;
    const ionKey = getCanonicalIonKey(spec);
    const atom = getAtomicParams(spec);
    // The server CoG has one line per species (Si IV is 1394); another member such as hosted Si IV 1403 uses the TS integrator.
    // A generated line is matched by id: O VIII 18.967 and 18.973 are 0.004 A from the blend the server has.
    const catalogRow = SPECTRA_LINE_CATALOG.find((ion) => ion.ion === ionKey && (!spec.line || ion.id === spec.ionId));
    const serverLine = catalogRow !== undefined && Math.abs(catalogRow.wavelengthA - atom.lam0A) <= 0.5;
    const cacheKey = serverLine ? ionKey : `${ionKey}@${atom.lam0A.toFixed(4)}`;

    const cached = cogDatasetCache.get(cacheKey);
    if (cached) {
      this.cogDataset = cached;
      if (cached.source === 'rust') {
        ++this.cogFetchToken;
        this.endAsyncTask('cog');
        return;
      }
    } else {
      // Immediate fast numerical fallback so Curve of Growth draws with zero blank frames
      const fallback = buildFallbackCogDataset(ionKey, atom);
      cogDatasetCache.set(cacheKey, fallback);
      this.cogDataset = fallback;
    }

    this.endAsyncTask('cog');
    const token = ++this.cogFetchToken;
    if (!serverLine) return;
    this.beginAsyncTask('cog', 'Syncing Curve of Growth…');
    void fetchCogDataset(ionKey, atom)
      .then((dataset) => {
        if (this.destroyed || token !== this.cogFetchToken || !this.openState || !this.context) return;
        if (getCanonicalIonKey(this.context.spec) !== ionKey) return;
        this.cogDataset = dataset;
        if (this.viewMode === 'cog') {
          this.draw();
        }
      })
      .finally(() => {
        if (!this.destroyed && token === this.cogFetchToken) {
          this.endAsyncTask('cog');
        }
      });
  }

  private syncTableRowHighlight(): void {
    if (this.viewMode === 'thermal') {
      this.tableBodyEl.querySelectorAll<HTMLTableRowElement>('tr[data-thermal-idx]').forEach((tr) => {
        const idx = Number(tr.dataset.thermalIdx);
        tr.classList.toggle('is-hovered', this.thermalHoverIdx === idx);
      });
      return;
    }
    this.tableBodyEl.querySelectorAll<HTMLTableRowElement>('tr[data-comp-idx]').forEach((tr) => {
      const idx = Number(tr.dataset.compIdx);
      tr.classList.toggle('is-hovered', this.hoveredCompIdx === idx);
    });
  }

  private handleCogPointerMove(x: number, y: number): void {
    const layout = this.lastCogLayout;
    const dataset = this.cogDataset;
    if (!layout || !dataset || dataset.tracks.length === 0) return;

    const inPlot =
      x >= layout.plotX &&
      x <= layout.plotX + layout.plotW &&
      y >= layout.plotY &&
      y <= layout.plotY + layout.plotH;

    if (!inPlot) {
      const had = this.cogHover !== null || this.hoveredCompIdx !== null;
      this.cogHover = null;
      this.hoveredCompIdx = null;
      this.syncTableRowHighlight();
      if (had) this.draw();
      return;
    }

    // 1. Check proximity to individual Voigt component circles first
    let bestComp: CogCompPoint | null = null;
    let bestCompD2 = 16 * 16;
    for (const cp of layout.compPts) {
      const dx = cp.sx - x;
      const dy = cp.sy - y;
      const d2 = dx * dx + dy * dy;
      if (d2 <= bestCompD2) {
        bestCompD2 = d2;
        bestComp = cp;
      }
    }

    // 2. Check proximity to total gold diamond marker
    let hitTotal = false;
    if (layout.totalPt) {
      const dx = layout.totalPt.sx - x;
      const dy = layout.totalPt.sy - y;
      const totalD2 = dx * dx + dy * dy;
      if (totalD2 <= 18 * 18 && (!bestComp || totalD2 < bestCompD2)) {
        hitTotal = true;
      }
    }

    if (hitTotal && layout.totalPt) {
      this.hoveredCompIdx = null;
      this.syncTableRowHighlight();
      this.cogHover = {
        kind: 'total',
        total: layout.totalPt,
        sx: layout.totalPt.sx,
        sy: layout.totalPt.sy,
      };
      this.draw();
      return;
    }

    if (bestComp) {
      this.hoveredCompIdx = bestComp.idx;
      this.syncTableRowHighlight();
      this.cogHover = {
        kind: 'comp',
        comp: bestComp,
        sx: bestComp.sx,
        sy: bestComp.sy,
      };
      this.draw();
      return;
    }

    // 3. Snap to nearest Curve-of-Growth track at cursor log10 N
    this.hoveredCompIdx = null;
    this.syncTableRowHighlight();
    const fracX = (x - layout.plotX) / Math.max(1, layout.plotW);
    const cursorLogN = layout.xMin + fracX * (layout.xMax - layout.xMin);
    const mapY = (logEw: number) =>
      layout.plotY + (1 - (logEw - layout.yMin) / Math.max(1e-6, layout.yMax - layout.yMin)) * layout.plotH;

    let bestTrackIdx = -1;
    let bestDy = Infinity;
    let bestSample: { ewMa: number; logEw: number; sy: number } | null = null;
    for (let ti = 0; ti < dataset.tracks.length; ti++) {
      const sample = interpolateCogTrack(dataset.tracks[ti], cursorLogN);
      if (!sample) continue;
      const sy = mapY(sample.logEw);
      const dy = Math.abs(sy - y);
      if (dy < bestDy) {
        bestDy = dy;
        bestTrackIdx = ti;
        bestSample = { ...sample, sy };
      }
    }

    if (bestTrackIdx >= 0 && bestSample) {
      const regime =
        cursorLogN < layout.linearEndLogN
          ? 'Linear'
          : cursorLogN < layout.dampStartLogN
            ? 'Flat / Saturated'
            : 'Damping Wing';
      this.cogHover = {
        kind: 'track',
        trackIdx: bestTrackIdx,
        bKms: dataset.tracks[bestTrackIdx].bKms,
        logN: cursorLogN,
        ewMa: bestSample.ewMa,
        logEw: bestSample.logEw,
        regime,
        sx: x,
        sy: Math.max(layout.plotY + 2, Math.min(layout.plotY + layout.plotH - 2, bestSample.sy)),
      };
    } else {
      this.cogHover = null;
    }
    this.draw();
  }

  dispose(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.close({ silent: true });
    this._focusTrap?.destroy();
    this._focusTrap = null;
    window.removeEventListener('keydown', this.onKeyDownBound);
    this.unsubscribeStore();
    this.unsubscribeObservatory();
    this.unsubscribeSettings?.();
    this.unsubscribeSettings = null;
    this.clearTempButtonTimers(false);
    for (const [timerId, url] of this.revokeTimers.entries()) {
      window.clearTimeout(timerId);
      try {
        URL.revokeObjectURL(url);
      } catch {
        // Ignore revocation errors in torn-down environments
      }
    }
    this.revokeTimers.clear();
    this.partnerFitCache.clear();
    this.voigtStaticLayer = null;
    this.context = null;
    this.ro?.disconnect();
    this.ro = null;
    this.el.remove();
  }

  /** Per-pixel S/N on the spectrum's grid; the S/N control is per resolution element at R. */
  private pixelSnr(R: number): number {
    const v = this.context?.spec.velocity;
    const dv = v && v.length > 1 ? Math.abs(v[1] - v[0]) : 0;
    const rawSnr = this.context?.state.spectraControls.snr;
    const safeSnr = typeof rawSnr === 'number' && Number.isFinite(rawSnr) ? Math.max(2, rawSnr) : 25;
    const safeR = Number.isFinite(R) && R > 0 ? R : 18000;
    return snrPerPixel(safeSnr, Number.isFinite(dv) ? dv : 0, safeR);
  }

  private getFullVelocityBounds(): [number, number] {
    const wRaw = this.context?.state.spectraControls.velWindow;
    const w = typeof wRaw === 'number' && Number.isFinite(wRaw) && wRaw > 0 ? wRaw : 600;
    if (!this.context) return [-w, w];
    const v = this.context.spec.velocity;
    if (v.length >= 2) {
      const a = Number(v[0]);
      const b = Number(v[v.length - 1]);
      if (Number.isFinite(a) && Number.isFinite(b) && Math.abs(b - a) > 1e-6) {
        return a < b ? [a, b] : [b, a];
      }
    }
    return [-w, w];
  }

  private rebuildDecompositionFromContext(): void {
    if (!this.context) return;
    const { spec, detailComponents, state } = this.context;
    const c = state.spectraControls;
    this.activeR = spec.band === 'UV' ? c.rUV : spec.band === 'EUV' ? c.rEUV : c.rXray;
    this.activeSigma = 1 / this.pixelSnr(this.activeR);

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
    this.recomputeCompareLsf();
  }

  private setCompareLsfPreset(presetId: string): void {
    const valid = LSF_COMPARE_PRESETS.some((p) => p.id === presetId) ? presetId : 'off';
    this.compareLsfPresetId = valid;
    if (this.lsfCompareSelectEl.value !== valid) {
      this.lsfCompareSelectEl.value = valid;
    }
    this.lsfComparePickerEl.classList.toggle('is-active', valid !== 'off');
    this.recomputeCompareLsf();
    this.syncCompareLsfReadout();
    if (this.openState) {
      this.resizeCanvas();
    }
  }

  private recomputeCompareLsf(): void {
    if (!this.context) {
      this.compareLsfFlux = new Float32Array(0);
      this.compareLsfStats = null;
      return;
    }
    const preset = LSF_COMPARE_PRESETS.find((p) => p.id === this.compareLsfPresetId);
    if (!preset || preset.resolvingPower <= 0) {
      this.compareLsfFlux = new Float32Array(0);
      this.compareLsfStats = null;
      return;
    }
    const { spec } = this.context;
    const n = spec.velocity.length;
    if (n < 3) {
      this.compareLsfFlux = new Float32Array(0);
      this.compareLsfStats = null;
      return;
    }

    // Use exact unconvolved intrinsic flux exp(-tau_intrinsic) when present
    const intrinsicFlux: ArrayLike<number> =
      spec.intrinsic.length === n ? spec.intrinsic : this.getActiveFluxSource(spec);

    const cmpFlux = convolveFluxGaussianLsf(spec.velocity, intrinsicFlux, preset.resolvingPower);
    const activeLsfFlux = convolveFluxGaussianLsf(spec.velocity, intrinsicFlux, this.activeR);
    this.compareLsfFlux = cmpFlux;

    const atom = getAtomicParams(spec);
    const atomLine = getIonAtomicLine(spec.ionId || spec.label, atom.lam0A);
    const cmpSnr = this.pixelSnr(preset.resolvingPower);
    const actSnr = this.pixelSnr(this.activeR);
    const cmpKin = computeKinematics(spec.velocity, cmpFlux, atomLine.lambda0A, atomLine.fOsc, cmpSnr);
    const actKin = computeKinematics(spec.velocity, activeLsfFlux, atomLine.lambda0A, atomLine.fOsc, actSnr);

    const fwhmKms = C_KMS / preset.resolvingPower;
    const activeFwhmKms = C_KMS / Math.max(1, this.activeR);
    const cmpTroughs = countResolvedTroughs(spec.velocity, cmpFlux, fwhmKms);
    const activeTroughs = countResolvedTroughs(spec.velocity, activeLsfFlux, activeFwhmKms);

    this.compareLsfStats = {
      preset,
      fwhmKms,
      activeFwhmKms,
      cmpDv90: cmpKin.dv90Kms,
      activeDv90: actKin.dv90Kms,
      cmpTroughs,
      activeTroughs,
    };
  }

  private syncCompareLsfReadout(): void {
    const stats = this.compareLsfStats;
    const active = this.viewMode === 'voigt' && stats !== null;
    this.lsfComparePickerEl.classList.toggle('is-active', this.compareLsfPresetId !== 'off');
    this.lsfCompareBarEl.hidden = !active;
    if (!active || !stats) {
      this.lsfCompareMetricsEl.textContent = '';
      return;
    }

    const fwhmStr = formatFwhmKms(stats.fwhmKms);
    const actFwhmStr = formatFwhmKms(stats.activeFwhmKms);
    const dDv = stats.cmpDv90 - stats.activeDv90;
    const dDvStr = `${dDv >= 0 ? '+' : ''}${dDv.toFixed(1)} km/s`;
    const dTrough = stats.cmpTroughs - stats.activeTroughs;
    const troughDiffTag =
      dTrough === 0
        ? 'same troughs'
        : dTrough > 0
          ? `+${dTrough} resolved`
          : `${dTrough} blended`;

    this.lsfCompareMetricsEl.innerHTML = `
      <span class="ion-zoom-lsf-swatch" aria-hidden="true"></span>
      <span class="ion-zoom-lsf-tag">${escapeHtml(stats.preset.label)}</span>
      <span>FWHM <strong>${fwhmStr}</strong> vs <strong>${actFwhmStr}</strong> km/s</span>
      <span class="ion-zoom-lsf-sep" aria-hidden="true"></span>
      <span>Δv<sub>90</sub> <strong>${stats.cmpDv90.toFixed(1)}</strong> vs <strong>${stats.activeDv90.toFixed(1)}</strong> km/s</span>
      <span class="ion-zoom-lsf-delta">${dDvStr}</span>
      <span class="ion-zoom-lsf-sep" aria-hidden="true"></span>
      <span>Troughs <strong>${stats.cmpTroughs}</strong> vs <strong>${stats.activeTroughs}</strong></span>
      <span class="ion-zoom-lsf-delta">${troughDiffTag}</span>
    `;
  }

  private getActiveFluxSource(spec: IonSpectrum): ArrayLike<number> {
    const n = spec.velocity.length;
    if (this.continuumFit && (this.continuumShowNormalized || this.continuumApplied) && this.continuumFit.normalizedFlux.length === n) {
      return this.continuumFit.normalizedFlux;
    }
    return spec.intrinsic.length === n
      ? spec.intrinsic
      : this.activeModelFlux.length === n
        ? this.activeModelFlux
        : spec.voigtFit.length === n
          ? spec.voigtFit
          : spec.noisy;
  }

  private setContinuumMode(active: boolean): void {
    this.continuumMode = active;
    this.continuumBtn.classList.toggle('active', active);
    this.continuumBtn.setAttribute('aria-pressed', String(active));
    this.canvas.classList.toggle('is-measuring', this.measureMode || this.continuumMode);
    if (active && this.context) {
      if (this.continuumWindows.length === 0) {
        const spec = this.context.spec;
        const obs = spec.noisy.length === spec.velocity.length ? spec.noisy : spec.intrinsic;
        this.continuumWindows = suggestContinuumWindows(spec.velocity, obs);
      }
      this.recomputeContinuumFit();
    }
    this.recomputeActiveKinematics();
    this.recomputeCaliperKinematics();
    this.syncHeaderAndTable();
    this.draw();
  }

  private recomputeContinuumFit(): void {
    if (!this.context) {
      this.continuumFit = null;
      return;
    }
    const { spec } = this.context;
    const obs = spec.noisy.length === spec.velocity.length ? spec.noisy : spec.intrinsic;
    const fluxErr = resolveContinuumFluxErr(obs.length, spec.fluxErr, this.pixelSnr(this.activeR));
    this.continuumFit = fitLegendreContinuum(
      spec.velocity,
      obs,
      fluxErr,
      this.continuumWindows,
      this.continuumDegree,
      3.0,
      5,
    );
  }

  private clearContinuum(): void {
    this.continuumMode = false;
    this.continuumApplied = false;
    this.continuumShowNormalized = false;
    this.continuumWindows = [];
    this.continuumFit = null;
    this.continuumBtn.classList.remove('active');
    this.continuumBtn.setAttribute('aria-pressed', 'false');
    this.continuumNormBtn.classList.remove('active');
    this.continuumNormBtn.setAttribute('aria-pressed', 'false');
    this.canvas.classList.toggle('is-measuring', this.measureMode);
    this.recomputeActiveKinematics();
    this.recomputeCaliperKinematics();
    this.syncHeaderAndTable();
    this.draw();
  }

  private syncContinuumReadout(): void {
    const showBar = this.viewMode === 'voigt' && (this.continuumMode || this.continuumApplied);
    this.continuumBarEl.hidden = !showBar;
    if (!showBar || !this.continuumFit) {
      if (!showBar) this.continuumMetricsEl.textContent = '';
      return;
    }
    const fit = this.continuumFit;
    const kin = this.caliperKinematicsSS ?? this.activeKinematicsSS;
    const chiStr = Number.isFinite(fit.reducedChi2) ? fit.reducedChi2.toFixed(2) : '0.00';
    const winCount = this.continuumWindows.length;
    const ewErrPart = kin
      ? `<span>σ<sub>W</sub> <strong>${kin.ewErrMa.toFixed(1)}</strong> mÅ (${kin.ewErrStatMa.toFixed(1)} stat, ${kin.ewErrContMa.toFixed(1)} cont)</span>`
      : '';
    const logNErrPart = kin && kin.logNAod > 0
      ? `<span>σ<sub>logN</sub> <strong>${kin.logNAodErr.toFixed(3)}</strong> (${kin.logNAodErrStat.toFixed(3)} stat, ${kin.logNAodErrCont.toFixed(3)} cont)</span>`
      : '';
    this.continuumMetricsEl.innerHTML = `
      <span>χ²<sub>ν</sub> <strong>${chiStr}</strong></span>
      <span><strong>${fit.nAnchorPixels}</strong> px (${winCount}w)</span>
      ${ewErrPart}
      ${logNErrPart}
    `;
  }

  private recomputeActiveKinematics(): void {
    if (!this.context) {
      this.activeKinematics = null;
      this.activeKinematicsSS = null;
      return;
    }
    const { spec } = this.context;
    const atom = getAtomicParams(spec);
    const atomLine = getIonAtomicLine(spec.ionId || spec.label, atom.lam0A);
    const hasContFit = Boolean(
      this.continuumFit &&
        (this.continuumMode || this.continuumApplied) &&
        this.continuumFit.normalizedFlux.length === spec.velocity.length,
    );
    const contRelErr = hasContFit ? this.continuumFit!.continuumRelErr : null;
    const fluxSource = hasContFit ? this.continuumFit!.normalizedFlux : this.getActiveFluxSource(spec);
    const pixSnr = this.pixelSnr(this.activeR);
    const ss = computeSembachSavageKinematics(
      spec.velocity,
      fluxSource,
      atomLine.lambda0A,
      atomLine.fOsc,
      pixSnr,
      contRelErr,
      null,
    );
    this.activeKinematicsSS = ss;
    this.activeKinematics = contRelErr
      ? ss
      : computeKinematics(
          spec.velocity,
          fluxSource,
          atomLine.lambda0A,
          atomLine.fOsc,
          pixSnr,
        );
  }

  private recomputeCaliperKinematics(): void {
    if (!this.context || !this.caliperWindow) {
      this.caliperKinematics = null;
      this.caliperKinematicsSS = null;
      return;
    }
    const { spec } = this.context;
    const atom = getAtomicParams(spec);
    const atomLine = getIonAtomicLine(spec.ionId || spec.label, atom.lam0A);
    const [vMin, vMax] = this.caliperWindow;
    const hasContFit = Boolean(
      this.continuumFit &&
        (this.continuumMode || this.continuumApplied) &&
        this.continuumFit.normalizedFlux.length === spec.velocity.length,
    );
    const contRelErr = hasContFit ? this.continuumFit!.continuumRelErr : null;
    const fluxSource = hasContFit ? this.continuumFit!.normalizedFlux : this.getActiveFluxSource(spec);
    const pixSnr = this.pixelSnr(this.activeR);
    const ss = computeSembachSavageKinematics(
      spec.velocity,
      fluxSource,
      atomLine.lambda0A,
      atomLine.fOsc,
      pixSnr,
      contRelErr,
      [vMin, vMax],
    );
    this.caliperKinematicsSS = ss;
    if (contRelErr) {
      this.caliperKinematics = ss;
    } else {
      const { vSlice, fSlice } = sliceSpectrumWindow(spec.velocity, fluxSource, vMin, vMax);
      this.caliperKinematics = computeKinematics(
        vSlice,
        fSlice,
        atomLine.lambda0A,
        atomLine.fOsc,
        pixSnr,
      );
    }
  }

  private syncCaliperReadout(): void {
    if (!this.context || !this.caliperWindow || this.viewMode !== 'voigt') {
      this.caliperBarEl.hidden = true;
      if (!this.caliperWindow) {
        this.caliperMetricsEl.textContent = '';
      }
      return;
    }
    if (!this.caliperKinematics) {
      this.recomputeCaliperKinematics();
    }
    const kin = this.caliperKinematics;
    const [v1, v2] = this.caliperWindow;
    const vf = this.getVelocityFrameInfo();
    const v1Disp = v1 * vf.scale;
    const v2Disp = v2 * vf.scale;
    const dec = v2Disp - v1Disp >= 30 ? 0 : 1;
    const v1Str = formatSignedVelocity(v1Disp, dec);
    const v2Str = formatSignedVelocity(v2Disp, dec);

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
    const vf = this.getVelocityFrameInfo();
    const v1Disp = v1 * vf.scale;
    const v2Disp = v2 * vf.scale;
    const dec = v2Disp - v1Disp >= 30 ? 0 : 1;
    const v1Str = formatSignedVelocity(v1Disp, dec);
    const v2Str = formatSignedVelocity(v2Disp, dec);
    const ewDec = kin.ewMa >= 10 || kin.ewErrMa >= 1 ? 1 : 2;
    const ewFmt = `${kin.ewMa.toFixed(ewDec)} ± ${kin.ewErrMa.toFixed(ewDec)}`;
    const aodOp = kin.saturated ? '>' : '=';
    const aodVal = kin.logNAod > 0 ? kin.logNAod.toFixed(2) : '—';
    const dv90Fmt = kin.dv90Kms > 0 ? kin.dv90Kms.toFixed(1) : '0.0';

    const row = `${spec.label}, Window [${v1Str}, ${v2Str}] km/s, W_r = ${ewFmt} mÅ, log N_AOD ${aodOp} ${aodVal}, Δv₉₀ = ${dv90Fmt} km/s`;
    uisfx.play('click');
    const ok = await copyTextToClipboard(row);
    if (this.destroyed || !this.openState || !ok) return;

    this.setTempButtonLabel(this.copyCaliperBtn, 'Copied ✓', 'Copy Row', 1800, true);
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
        this.prevIonBtn.dataset.tooltip = `Previous ion: ${prev.label} (←) — preserves zoom & caliper`;
        this.nextIonBtn.dataset.tooltip = `Next ion: ${next.label} (→) — preserves zoom & caliper`;
        return;
      }
    }
    this.prevIonBtn.dataset.tooltip = canStep
      ? 'Previous ion (←) — preserves zoom & caliper'
      : 'No sibling ions available';
    this.nextIonBtn.dataset.tooltip = canStep
      ? 'Next ion (→) — preserves zoom & caliper'
      : 'No sibling ions available';
  }

  private async copyLatexRow(): Promise<void> {
    if (!this.context) return;
    if (this.viewMode === 'thermal') {
      await this.copyThermalLatex(this.copyLatexBtn);
      return;
    }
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
    const ok = await copyTextToClipboard(latex);
    if (this.destroyed || !this.openState || !ok) return;

    this.setTempButtonLabel(this.copyLatexBtn, 'Copied ✓', 'LaTeX', 1800, true);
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
    if (this.destroyed || !this.openState || !this.context || this.refitRafId !== null) return;
    uisfx.play('ray');
    this.refitBtn.classList.add('ion-zoom-btn-busy');
    if (this.refitBtnOrigHtml === null) {
      this.refitBtnOrigHtml = this.refitBtn.innerHTML;
    }
    this.refitBtn.innerHTML = '<span>Refitting…</span>';
    this.beginAsyncTask('refit', 'Refitting Voigt profile…');

    const runRefit = (): void => {
      try {
        if (this.destroyed || !this.openState || !this.context) return;
        const t0 = performance.now();
        const { spec, state } = this.context;
        const atom = getAtomicParams(spec);
        const obs =
          this.continuumApplied &&
          this.continuumFit &&
          this.continuumFit.normalizedFlux.length === spec.velocity.length
            ? Float32Array.from(this.continuumFit.normalizedFlux)
            : spec.noisy.length === spec.velocity.length
              ? spec.noisy
              : spec.intrinsic;
        const fit = runLiveVoigtFitter(spec.velocity, obs, this.activeSigma, atom, this.activeR, 7);
        const elapsedMs = performance.now() - t0;

        const evaluated = evaluateComponentsOnGrid(spec.velocity, atom, fit.components, this.activeR);
        this.activeModelFlux = fit.modelFlux;
        this.computeResidualsAndTable(fit.components, null, evaluated.perCompFlux, evaluated.perCompEwMa);

        // Compute total log10 N and total EW from refitted composite
        let sumN = 0;
        for (const c of fit.components) {
          if (Number.isFinite(c.logN) && c.logN > 0) sumN += Math.pow(10, Math.min(24, c.logN));
        }
        const computedLogN = sumN > 0 ? Math.log10(sumN) : spec.logNTotal;
        this.activeLogNTotal = Number.isFinite(computedLogN) ? computedLogN : 0;

        let ewKmS = 0;
        const v = spec.velocity;
        if (v.length > 1) {
          const dv = Math.abs(v[v.length - 1] - v[0]) / (v.length - 1);
          if (Number.isFinite(dv) && dv > 0) {
            for (let i = 0; i < v.length; i++) {
              const fm = finiteOr(this.activeModelFlux[i], 1);
              ewKmS += (1 - Math.max(0, Math.min(1, fm))) * dv;
            }
          }
        }
        const computedEw = (ewKmS / C_KMS) * atom.lam0A * 1000;
        this.activeEwMilliA = Number.isFinite(computedEw) ? Math.max(0, computedEw) : 0;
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
        if (this.viewMode === 'thermal') {
          this.recomputeThermalDecomposition();
        }
        this.syncHeaderAndTable();
        this.draw();
      } finally {
        this.resetRefitButton();
        this.endAsyncTask('refit');
      }
    };

    if (typeof requestAnimationFrame === 'function') {
      this.refitRafId = requestAnimationFrame(() => {
        this.refitRafId = null;
        runRefit();
      });
    } else {
      runRefit();
    }
  }

  private formatImpactForContext(): string {
    if (!this.context) return '';
    const { state, hostedMeta } = this.context;
    const bounds = getPhysicalRayBounds(state.activeObject);
    if (hostedMeta) {
      const toKpc = unitToKpcFactor(bounds.unit);
      const bInUnit = toKpc > 0 ? hostedMeta.bKpc / toKpc : hostedMeta.bKpc;
      return `${hostedMeta.sid}   b = ${formatPhysicalLength(bInUnit, bounds.unit, false)}`;
    }
    const physB = Math.max(0, Math.min(bounds.maxImpact, state.ray.impactB * bounds.halfBox));
    return `b = ${formatPhysicalLength(physB, bounds.unit, false)}`;
  }

  private syncHeaderAndTable(): void {
    if (!this.context) return;
    const { spec, state, sourceLabel } = this.context;
    const pal = readZoomPalette(store.get().theme === 'light');
    const bandCol = pal.bandColor[spec.band] ?? pal.gold;
    const safeWave = finiteOr(spec.wavelengthA, 0);
    const waveStr = safeWave >= 100 ? safeWave.toFixed(2) : safeWave.toFixed(3);
    const safeEwTotal = finiteOr(this.activeEwMilliA, 0);
    const safeLogNTotal = finiteOr(this.activeLogNTotal, 0);
    const safeChi2Global = finiteOr(this.globalChi2Red, 0);
    const ewStr = safeEwTotal >= 10 ? safeEwTotal.toFixed(1) : safeEwTotal.toFixed(2);
    const cleanSource = (sourceLabel || '').replace(/\s*[\u00b7\u2022]\s*/g, ' / ');

    this.titleDotEl.style.background = bandCol;
    this.titleLabelEl.textContent = spaceIonLabel(spec.label);
    this.syncBlinkControls();
    this.bandPillEl.textContent = spec.band;
    this.wavePillEl.textContent = `λ ${waveStr} Å`;

    const obsState = getObservatoryState();
    const safeZObs = finiteOr(obsState.zObs, 0);
    const lamObsA = observedWavelengthA(safeWave, safeZObs);
    const safeLamObsA = finiteOr(lamObsA, safeWave);
    const inBand = isInObservatoryBand(safeLamObsA, obsState.preset);
    if (safeZObs > 0.001) {
      this.obsWavePillEl.hidden = false;
      this.obsWavePillEl.innerHTML = `λ<sub>obs</sub> ${formatObservedWavelengthA(safeLamObsA)} Å (z = ${safeZObs.toFixed(2)})`;
    } else {
      this.obsWavePillEl.hidden = true;
      this.obsWavePillEl.textContent = '';
    }
    this.obsStatusPillEl.hidden = false;
    this.obsStatusPillEl.textContent = `${obsState.preset.shortName} — ${inBand ? 'IN BAND' : 'OUT OF BAND'}`;
    this.obsStatusPillEl.setAttribute('data-obs-in-band', String(inBand));
    this.obsStatusPillEl.classList.toggle('is-in', inBand);
    this.obsStatusPillEl.classList.toggle('is-out', !inBand);
    this.obsStatusPillEl.dataset.tooltip = `${obsState.preset.name} (${obsState.preset.lambdaMinA}–${obsState.preset.lambdaMaxA} Å): λ_obs = ${formatObservedWavelengthA(safeLamObsA)} Å`;

    this.subtitleEl.innerHTML = `<span>${escapeHtml(state.activeObject.name)}</span> <span>${escapeHtml(this.formatImpactForContext())}</span> <span>${escapeHtml(cleanSource)}</span>`;
    this.statusPillEl.textContent = this.fitSourceBadge;

    const chiCol =
      safeChi2Global <= 1.6 ? pal.emerald : safeChi2Global <= 3.0 ? pal.gold : pal.outlierDot;
    const cap = this.context.provenanceCapsule;
    const anomalies = this.context.anomalies ?? [];
    const matchingAnomalies = anomalies.filter(
      (a) =>
        !a.ion ||
        a.ion === 'Low/High' ||
        spec.label.toLowerCase().includes(a.ion.toLowerCase()) ||
        spec.ionId.toLowerCase().includes(a.ion.toLowerCase()),
    );
    const isSynthCap = Boolean(cap && /^synthetic$/i.test(cap.snapshot_format));
    const lutAxes = cap ? formatLutOutOfRangeAxes(cap.lut_out_of_range) : [];
    const lutFrac = cap
      ? finiteOr(cap.lut_out_of_range?.frac_path_any, finiteOr(cap.lut_clamped_fraction, 0))
      : 0;
    const lutTip = cap
      ? lutAxes.length > 0
        ? `${(lutFrac * 100).toFixed(1)}% path (${lutAxes.join(', ')})`
        : cap.lut_z_clamped
          ? `${(finiteOr(cap.lut_clamped_fraction, 0) * 100).toFixed(1)}% (z-clamped)`
          : `${(finiteOr(cap.lut_clamped_fraction, 0) * 100).toFixed(1)}%`
      : '';
    const provTag = cap
      ? `<span data-tooltip="Format: ${escapeHtml(cap.snapshot_format)}, CLOUDY table: ${escapeHtml(cap.cloudy_table)}, Stars: ${escapeHtml(cap.stars_source)}, eEOS: ${cap.eeos_applied ? 'on' : 'off'}, LUT clamped: ${escapeHtml(lutTip)}">Src <strong>${isSynthCap ? 'Procedural' : cap.stars_source === 'parttype4' ? 'PartType4' : 'Gas-Proxy'}</strong></span>`
      : '';
    const anomalyTag =
      matchingAnomalies.length > 0
        ? `<span data-zoom-anomaly-chip style="color:${pal.gold};font-weight:600;" data-tooltip="${escapeHtml(matchingAnomalies.map((a) => `[${a.kind}] ${a.summary}`).join('\n'))}">${iconSvg('alert', 11)} ${matchingAnomalies.length} ${matchingAnomalies.length === 1 ? 'Flag' : 'Flags'}</span>`
        : '';
    this.metricsEl.innerHTML = `
      <span>${formatMathHtml('R')} <strong>${finiteOr(this.activeR, 0).toLocaleString()}</strong></span>
      <span>S/N <strong>${escapeHtml(String(finiteOr(state.spectraControls.snr, 0)))}</strong></span>
      <span>${formatMathHtml('log10 N')} <strong>${safeLogNTotal.toFixed(2)}</strong> ${formatMathHtml('cm^-2')}</span>
      <span>EW <strong>${ewStr}</strong> mÅ</span>
      <span>${formatMathHtml('chi^2_nu')} <strong style="color:${chiCol};">${safeChi2Global.toFixed(2)}</strong></span>
      <span>Comps <strong>${this.decomposed.length}</strong></span>
      ${provTag}
      ${anomalyTag}
    `;

    const kin = this.activeKinematics;
    if (kin) {
      const ss = this.activeKinematicsSS;
      const hasContErr = Boolean(this.continuumFit && (this.continuumMode || this.continuumApplied) && ss);
      const ewDec = kin.ewMa >= 10 || kin.ewErrMa >= 1 ? 1 : 2;
      const ewFmt = `${kin.ewMa.toFixed(ewDec)} ± ${kin.ewErrMa.toFixed(ewDec)}`;
      const dv90Fmt = kin.dv90Kms > 0 ? kin.dv90Kms.toFixed(1) : '0.0';
      const vcFmt = `${kin.vCentroidKms >= 0 ? '+' : ''}${kin.vCentroidKms.toFixed(1)}`;
      const aodOp = kin.saturated ? '&gt; ' : '= ';
      const aodVal =
        kin.logNAod > 0
          ? hasContErr && ss
            ? `${kin.logNAod.toFixed(2)} ± ${ss.logNAodErr.toFixed(2)}`
            : kin.logNAod.toFixed(2)
          : '—';
      const satTag = kin.saturated ? '<span class="ion-sat-tag">SAT</span>' : '';
      const rangeTxt =
        kin.dv90Kms > 0
          ? `[v₀₅, v₉₅] = [${kin.v05Kms >= 0 ? '+' : ''}${kin.v05Kms.toFixed(0)}, ${kin.v95Kms >= 0 ? '+' : ''}${kin.v95Kms.toFixed(0)}] km/s`
          : 'Continuum only';

      this.kinematicsEl.innerHTML = `
        <span class="ion-zoom-kin-items">
          <span class="ion-zoom-kin-cell">W<sub>r</sub> = <strong>${ewFmt}</strong> mÅ</span>
          <span class="ion-zoom-kin-cell">Δv<sub>90</sub> = <strong style="color:${pal.dv90Text};">${dv90Fmt}</strong> km/s</span>
          <span class="ion-zoom-kin-cell">v̄ = <strong>${vcFmt}</strong> km/s</span>
          <span class="ion-zoom-kin-cell">log N<sub>AOD</sub> ${aodOp}<strong>${aodVal}</strong>${satTag}</span>
        </span>
        <span class="ion-zoom-kin-range">${rangeTxt}</span>
      `;
    } else {
      this.kinematicsEl.textContent = '';
    }

    this.syncCaliperReadout();
    this.syncContinuumReadout();
    this.syncCompareLsfReadout();

    if (this.viewMode === 'thermal') {
      this.renderThermalTable(pal);
      return;
    }

    this.tableTitleEl.textContent = 'Voigt Component Decomposition';
    this.tableHeadEl.innerHTML = `
      <tr>
        <th>#</th>
        <th>v<sub>cen</sub> [km/s]</th>
        <th>b [km/s]</th>
        <th>log<sub>10</sub> N [cm<sup>−2</sup>]</th>
        <th>EW [mÅ]</th>
        <th>χ²<sub>red</sub></th>
      </tr>
    `;

    this.tableMetaEl.textContent =
      this.viewMode === 'cog'
        ? this.decomposed.length > 0
          ? `${this.decomposed.length} ${this.decomposed.length === 1 ? 'component' : 'components'} — hover row, component circle, or CoG track to inspect, ←/→ to blink ions`
          : 'Hover Curve of Growth tracks to inspect exact (log10 N, W_r, b)'
        : this.decomposed.length > 0
          ? `${this.decomposed.length} ${this.decomposed.length === 1 ? 'component' : 'components'} — drag to zoom, Shift+Drag to measure EW/AOD, ←/→ to blink ions`
          : 'Drag to zoom, Shift+Drag to measure EW/AOD, double-click to reset';

    if (this.decomposed.length === 0) {
      this.tableBodyEl.innerHTML = `
        <tr>
          <td colspan="6" style="text-align:center;color:var(--text-muted);padding:12px 8px;">
            No Voigt components in catalog for ${escapeHtml(spec.label)} — click <strong>Refit Voigt</strong> above to run automatic multi-component decomposition.
          </td>
        </tr>
      `;
      this.tableFootEl.innerHTML = `
        <tr>
          <td>Total (0)</td>
          <td>—</td>
          <td>—</td>
          <td>${safeLogNTotal.toFixed(2)}</td>
          <td>${ewStr}</td>
          <td style="color:${chiCol};">${safeChi2Global.toFixed(2)}</td>
        </tr>
      `;
      return;
    }

    this.tableBodyEl.innerHTML = this.decomposed
      .map((comp, idx) => {
        const col = pal.compColors[idx % pal.compColors.length];
        const vCen = finiteOr(comp.vCenter, 0);
        const dvErr = comp.dv !== null && Number.isFinite(comp.dv) ? comp.dv : null;
        const bDop = finiteOr(comp.bDoppler, 0);
        const dbErr = comp.db !== null && Number.isFinite(comp.db) ? comp.db : null;
        const logNVal = finiteOr(comp.logN, 0);
        const dlogNErr = comp.dlogN !== null && Number.isFinite(comp.dlogN) ? comp.dlogN : null;
        const logNLoVal = comp.logNLo !== null && Number.isFinite(comp.logNLo) ? comp.logNLo : null;
        const ewVal = finiteOr(comp.ewMilliA, 0);
        const locChi = finiteOr(comp.localChi2Red, 0);
        const vStr = `${vCen >= 0 ? '+' : ''}${vCen.toFixed(1)}${dvErr !== null ? ` ± ${dvErr.toFixed(1)}` : ''}`;
        const bStr = `${bDop.toFixed(1)}${dbErr !== null ? ` ± ${dbErr.toFixed(1)}` : ''}`;
        const logNStr = comp.isLowerLimit
          ? `&gt;${(logNLoVal !== null ? Math.min(logNVal, logNLoVal) : logNVal).toFixed(2)}<span class="ion-sat-tag">SAT</span>`
          : `${logNVal.toFixed(2)}${dlogNErr !== null ? ` ± ${dlogNErr.toFixed(2)}` : ''}`;
        const cEw = ewVal >= 10 ? ewVal.toFixed(1) : ewVal.toFixed(2);
        const cChiCol =
          locChi <= 1.6 ? pal.emerald : locChi <= 3.0 ? pal.gold : pal.outlierDot;
        return `
          <tr data-comp-idx="${idx}">
            <td><span class="ion-comp-swatch" style="color:${col};"></span>#${comp.index}</td>
            <td>${vStr}</td>
            <td>${bStr}</td>
            <td>${logNStr}</td>
            <td>${cEw}</td>
            <td style="color:${cChiCol};">${locChi.toFixed(2)}</td>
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
        <td>${vMean >= 0 ? '+' : ''}${finiteOr(vMean, 0).toFixed(1)}</td>
        <td>${finiteOr(bEff, 0).toFixed(1)} (b<sub>eff</sub>)</td>
        <td>${safeLogNTotal.toFixed(2)}</td>
        <td>${ewStr}</td>
        <td style="color:${chiCol};">${safeChi2Global.toFixed(2)}</td>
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
    if (!this.context || !this.hudEl || !Number.isFinite(vKms)) return;
    const { spec } = this.context;
    const v = spec.velocity;
    const n = v.length;
    if (n === 0) return;

    const vSpan = v[n - 1] - v[0];
    if (!Number.isFinite(vSpan)) return;
    const frac = Math.abs(vSpan) > 1e-6 ? (vKms - v[0]) / vSpan : 0;
    const idx = Math.max(0, Math.min(n - 1, Math.round(frac * (n - 1))));
    const fObsRaw = spec.noisy.length === n ? spec.noisy[idx] : spec.intrinsic[idx];
    const fObs = finiteOr(fObsRaw, 1);
    const fMod = finiteOr(this.activeModelFlux[idx], 1);
    const cmpVal =
      this.compareLsfStats && this.compareLsfFlux.length === n
        ? finiteOr(this.compareLsfFlux[idx], fMod)
        : null;
    const cmpSuffix =
      cmpVal !== null && this.compareLsfStats
        ? `   ${this.compareLsfStats.preset.shortLabel} = ${cmpVal.toFixed(3)}`
        : '';
    const tau = Math.max(0, -Math.log(Math.max(1e-4, Math.min(1, fMod))));
    const res = finiteOr(this.residualsNorm[idx], 0);

    const isObsFrame = settingsStore.get().velocityFrame === 'observed';
    const zFrameRaw = isObsFrame ? (getObservatoryState().zObs || this.getHostRedshift() || 0) : 0;
    const zFrame = Number.isFinite(zFrameRaw) ? zFrameRaw : 0;
    const vDisp = isObsFrame ? vKms * (1 + zFrame) : vKms;
    const vTag = isObsFrame ? 'v_obs' : 'v';

    if (this.xAxisMode === 'wave') {
      const atom = getAtomicParams(spec);
      const lamRest = velocityToRestWavelength(vKms, atom.lam0A);
      const lam = finiteOr(isObsFrame ? lamRest * (1 + zFrame) : lamRest, atom.lam0A);
      const lamTag = isObsFrame ? 'λ_obs' : 'λ_rest';
      const lamDec = atom.lam0A >= 100 ? 3 : 4;
      this.hudEl.textContent = `${lamTag} = ${lam.toFixed(lamDec)} Å (${vTag} = ${vDisp >= 0 ? '+' : ''}${vDisp.toFixed(1)} km/s)   F = ${fObs.toFixed(3)} (mod ${fMod.toFixed(3)})${cmpSuffix}   τ = ${tau.toFixed(3)}   O−C = ${res >= 0 ? '+' : ''}${res.toFixed(2)}σ`;
    } else {
      this.hudEl.textContent = `${vTag} = ${vDisp >= 0 ? '+' : ''}${vDisp.toFixed(1)} km/s   F = ${fObs.toFixed(3)} (mod ${fMod.toFixed(3)})${cmpSuffix}   τ = ${tau.toFixed(3)}   O−C = ${res >= 0 ? '+' : ''}${res.toFixed(2)}σ`;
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
    if (this.destroyed || !this.ctx || !this.canvasWrap) return;
    const w = this.canvasWrap.clientWidth;
    const h = this.canvasWrap.clientHeight;
    if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return;
    this.canvasWrapCssW = w;
    this.canvasWrapCssH = h;
    const rawDpr = window.devicePixelRatio || 1;
    const dpr = Number.isFinite(rawDpr) && rawDpr > 0 ? Math.min(rawDpr, 2) : 1;
    this.canvas.width = Math.round(w * dpr);
    this.canvas.height = Math.round(h * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.draw();
  }

  private drawVoigtHoverOverlay(
    ctx: CanvasRenderingContext2D,
    l: CanvasLayout,
    pal: ZoomPalette,
  ): void {
    if (!this.context || !this.voigtOverlayGeom) return;
    const { spec } = this.context;
    const v = spec.velocity;
    const n = v.length;
    if (n === 0) return;
    const { fluxTopY, fluxH, fMin, fMax, rLim } = this.voigtOverlayGeom;
    const { plotX, plotW, topY, topH, botY, botH, vMin, vMax } = l;
    const mapX = (vel: number) => plotX + ((vel - vMin) / Math.max(1e-6, vMax - vMin)) * plotW;
    const mapF = (flux: number) => fluxTopY + (1 - (flux - fMin) / Math.max(1e-6, fMax - fMin)) * fluxH;
    const mapR = (res: number) => botY + (1 - (res + rLim) / (2 * rLim)) * botH;

    // Top panel clip
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(plotX + 1, topY + 1, plotW - 2, topH - 2, 7);
    ctx.clip();

    if (this.dragMode === 'zoom' && this.dragStartX !== null && this.dragCurX !== null) {
      const bx0 = Math.min(this.dragStartX, this.dragCurX);
      const bx1 = Math.max(this.dragStartX, this.dragCurX);
      ctx.fillStyle = pal.zoomBrushFill;
      ctx.fillRect(bx0, fluxTopY, bx1 - bx0, fluxH);
      ctx.strokeStyle = pal.zoomBrushStroke;
      ctx.lineWidth = 1;
      ctx.strokeRect(bx0 + 0.5, fluxTopY, Math.max(1, bx1 - bx0 - 1), fluxH);
    }

    if (this.hoverVel !== null && this.hoverVel >= vMin && this.hoverVel <= vMax) {
      const hx = mapX(this.hoverVel);
      const frac = (this.hoverVel - v[0]) / Math.max(1e-6, v[n - 1] - v[0]);
      const pix = Math.max(0, Math.min(n - 1, Math.round(frac * (n - 1))));
      const fMod = this.activeModelFlux[pix] ?? 1;
      const hy = mapF(fMod);

      ctx.strokeStyle = pal.accentBorder;
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(hx, fluxTopY);
      ctx.lineTo(hx, fluxTopY + fluxH);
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
    ctx.restore();

    // Bottom panel clip
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(plotX + 1, botY + 1, plotW - 2, botH - 2, 7);
    ctx.clip();

    if (this.dragMode === 'zoom' && this.dragStartX !== null && this.dragCurX !== null) {
      const bx0 = Math.min(this.dragStartX, this.dragCurX);
      const bx1 = Math.max(this.dragStartX, this.dragCurX);
      ctx.fillStyle = pal.zoomBrushFill;
      ctx.fillRect(bx0, botY, bx1 - bx0, botH);
      ctx.strokeStyle = pal.zoomBrushStroke;
      ctx.lineWidth = 1;
      ctx.strokeRect(bx0 + 0.5, botY, Math.max(1, bx1 - bx0 - 1), botH);
    }

    if (this.hoverVel !== null && this.hoverVel >= vMin && this.hoverVel <= vMax) {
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
    ctx.restore();
  }

  private draw(hoverOnly = false): void {
    if (this.destroyed || !this.context || !this.ctx) return;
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
    if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return;
    if (this.viewMode === 'cog') {
      if (!this.cogDataset || this.cogDataset.ionKey !== getCanonicalIonKey(this.context.spec)) {
        this.ensureCogDataForActiveIon();
      }
      this.lastCogLayout = this.renderCogFigure(this.ctx, w, h, { forExport: false });
      return;
    }
    if (this.viewMode === 'thermal') {
      this.lastThermalLayout = this.renderThermalFigure(this.ctx, w, h, { forExport: false });
      return;
    }

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const st = store.get();
    const pal = readZoomPalette(st.theme === 'light');
    if (!hoverOnly) {
      this.voigtStaticVersion++;
    }
    const staticKey = `${this.voigtStaticVersion}|${w}x${h}@${dpr}|${st.theme}|${st.colorblindSafe ? 1 : 0}`;
    if (
      hoverOnly &&
      this.voigtStaticLayer &&
      this.voigtStaticLayer.key === staticKey &&
      this.lastLayout &&
      this.voigtOverlayGeom
    ) {
      this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      this.ctx.clearRect(0, 0, w, h);
      this.ctx.drawImage(this.voigtStaticLayer.canvas, 0, 0, w, h);
      this.drawVoigtHoverOverlay(this.ctx, this.lastLayout, pal);
      return;
    }

    const layer = ensureStaticLayer(this.voigtStaticLayer, w, h, dpr);
    this.voigtStaticLayer = layer;
    if (layer) {
      layer.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      this.lastLayout = this.renderFigure(layer.ctx, w, h, { forExport: false, omitHover: true });
      layer.key = staticKey;
      this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      this.ctx.clearRect(0, 0, w, h);
      this.ctx.drawImage(layer.canvas, 0, 0, w, h);
      this.drawVoigtHoverOverlay(this.ctx, this.lastLayout, pal);
      return;
    }

    this.lastLayout = this.renderFigure(this.ctx, w, h, { forExport: false });
  }

  private extractComponentsForSpec(spec: IonSpectrum): ThermalComponentInput[] {
    if (!this.context) return [];
    // Heuristic error scale; uses the S/N per resolution element directly.
    const snr = Math.max(5, this.context.state.spectraControls.snr || 25);
    const estErr = (b: number): number => Math.max(0.6, (b / snr) * 1.6);

    const hosted = this.context.hostedMeta?.componentsByIonId[spec.ionId];
    if (hosted && hosted.length > 0) {
      return hosted.map((d, idx) => ({
        index: idx + 1,
        vCenter: d.v,
        bDoppler: d.b,
        db: d.db !== null && Number.isFinite(d.db) && d.db > 0 ? d.db : estErr(d.b),
      }));
    }

    if (spec.ionId === this.context.spec.ionId && this.decomposed.length > 0) {
      return this.decomposed.map((c) => ({
        index: c.index,
        vCenter: c.vCenter,
        bDoppler: c.bDoppler,
        db: c.db !== null && Number.isFinite(c.db) && c.db > 0 ? c.db : estErr(c.bDoppler),
      }));
    }

    if (spec.components.length > 0) {
      return spec.components.map((c, idx) => ({
        index: idx + 1,
        vCenter: c.vCenter,
        bDoppler: c.bDoppler,
        db: estErr(c.bDoppler),
      }));
    }

    if (spec.ewMilliA > 5 && spec.velocity.length >= 16) {
      const cacheKey = `${spec.ionId}:${spec.logNTotal.toFixed(3)}:${spec.ewMilliA.toFixed(2)}:${snr}`;
      const cached = this.partnerFitCache.get(cacheKey);
      if (cached) return cached;
      // Fast O(N) absorption-trough width estimator (<0.2 ms) so partner scanning never blocks the UI thread
      const v = spec.velocity;
      const flux = spec.voigtFit.length === v.length
        ? spec.voigtFit
        : spec.intrinsic.length === v.length
          ? spec.intrinsic
          : spec.noisy;
      const n = Math.min(v.length, flux.length);
      const c = this.context.state.spectraControls;
      const rBand = spec.band === 'UV' ? c.rUV : spec.band === 'EUV' ? c.rEUV : c.rXray;
      const sigLsf = (C_KMS / Math.max(300, rBand)) * FWHM_TO_SIGMA;
      // Heuristic threshold on the model flux (noise-free when available); uses S/N per resel directly.
      const minDepth = Math.max(0.08, 3.0 / snr);

      const peaks: Array<{ idx: number; depth: number }> = [];
      for (let i = 2; i < n - 2; i++) {
        const d = 1 - flux[i];
        if (d < minDepth) continue;
        if (d >= 1 - flux[i - 1] && d >= 1 - flux[i + 1] && d >= 1 - flux[i - 2] && d >= 1 - flux[i + 2]) {
          peaks.push({ idx: i, depth: d });
        }
      }
      peaks.sort((a, b) => b.depth - a.depth);
      const chosen: Array<{ idx: number; depth: number }> = [];
      for (const pk of peaks) {
        if (chosen.some((q) => Math.abs(v[q.idx] - v[pk.idx]) < 18)) continue;
        chosen.push(pk);
        if (chosen.length >= 6) break;
      }
      chosen.sort((a, b) => v[a.idx] - v[b.idx]);

      const out: ThermalComponentInput[] = chosen.map((pk, idx) => {
        const halfDepth = 0.5 * pk.depth;
        let li = pk.idx;
        while (li > 0 && 1 - flux[li] > halfDepth) li--;
        let ri = pk.idx;
        while (ri < n - 1 && 1 - flux[ri] > halfDepth) ri++;
        const fwhm = Math.max(6, Math.abs(v[ri] - v[li]));
        const bObs = fwhm / 1.6651092223;
        const bDeconv = Math.sqrt(Math.max(4 * 4, bObs * bObs - 2 * sigLsf * sigLsf));
        const bClamped = Math.min(180, Math.max(4, bDeconv));
        return {
          index: idx + 1,
          vCenter: v[pk.idx],
          bDoppler: bClamped,
          db: estErr(bClamped),
        };
      });
      this.partnerFitCache.set(cacheKey, out);
      return out;
    }

    return [];
  }

  private recomputeThermalDecomposition(): void {
    if (!this.context) {
      this.thermalMatches = [];
      return;
    }
    const activeSpec = this.context.spec;
    const activeMass =
      getIonAtomicMassAmu(activeSpec.ionId) ?? getIonAtomicMassAmu(activeSpec.label);
    const activeComps = this.extractComponentsForSpec(activeSpec);

    const candidates: Array<{
      spec: IonSpectrum;
      mass: number;
      comps: ThermalComponentInput[];
      matches: ThermalMatchedComponent[];
    }> = [];

    if (activeMass !== null) {
      for (const candidate of this.ionList) {
        if (candidate.ionId === activeSpec.ionId) continue;
        const cMass = getIonAtomicMassAmu(candidate.ionId) ?? getIonAtomicMassAmu(candidate.label);
        if (cMass === null || Math.abs(cMass - activeMass) <= 1e-6) continue;
        const comps = this.extractComponentsForSpec(candidate);
        const matches = matchAndDecomposeComponents(activeComps, activeMass, comps, cMass, 20);
        candidates.push({ spec: candidate, mass: cMass, comps, matches });
      }
    }

    // Choose default partner when unset or no longer valid
    let chosen = candidates.find((c) => c.spec.ionId === this.thermalPartnerIonId) ?? null;
    if (!chosen && candidates.length > 0 && activeMass !== null) {
      if (activeMass > 2.0) {
        // Metal active ion -> default to HI 1216 when available (or best-matched partner if HI has 0 matches)
        const hiCand = candidates.find((c) => c.mass < 2.0) ?? null;
        const bestAny = candidates.slice().sort((a, b) => {
          if (b.matches.length !== a.matches.length) return b.matches.length - a.matches.length;
          const ratioA = Math.max(activeMass / a.mass, a.mass / activeMass);
          const ratioB = Math.max(activeMass / b.mass, b.mass / activeMass);
          return ratioB - ratioA;
        })[0];
        chosen = hiCand && (hiCand.matches.length > 0 || (bestAny?.matches.length ?? 0) === 0)
          ? hiCand
          : bestAny;
      } else {
        // HI active ion -> pick metal with most matched components, breaking ties by CIV / OVI / MgII / SiIV preference
        const prefRank = (ionId: string): number => {
          const idx = PREFERRED_METAL_PARTNERS.indexOf(ionId);
          return idx >= 0 ? idx : 999;
        };
        chosen = candidates.slice().sort((a, b) => {
          if (b.matches.length !== a.matches.length) return b.matches.length - a.matches.length;
          return prefRank(a.spec.ionId) - prefRank(b.spec.ionId);
        })[0];
      }
      this.thermalPartnerIonId = chosen?.spec.ionId ?? null;
    }

    // Populate partner selector dropdown
    if (candidates.length === 0) {
      this.thermalPartnerSelectEl.innerHTML = '<option value="">No partner ions</option>';
      this.thermalPartnerSelectEl.disabled = true;
      this.thermalPartnerPickerEl.classList.remove('is-active');
    } else {
      this.thermalPartnerSelectEl.disabled = false;
      this.thermalPartnerSelectEl.innerHTML = candidates
        .map((c) => {
          const cnt = c.matches.length;
          const sel = chosen && c.spec.ionId === chosen.spec.ionId ? ' selected' : '';
          return `<option value="${escapeHtml(c.spec.ionId)}"${sel}>${escapeHtml(c.spec.label)} (${cnt})</option>`;
        })
        .join('');
      if (chosen) {
        this.thermalPartnerSelectEl.value = chosen.spec.ionId;
      }
      this.thermalPartnerPickerEl.classList.toggle('is-active', Boolean(chosen));
    }

    if (!chosen || activeMass === null) {
      this.cancelThermalRequest();
      this.thermalMatches = [];
      this.thermalLightLabel = activeSpec.label;
      this.thermalHeavyLabel = 'Partner';
      this.thermalLightMass = activeMass ?? 1.00794;
      this.thermalHeavyMass = 12.011;
      return;
    }

    const activeIsLight = activeMass < chosen.mass;
    this.thermalLightLabel = activeIsLight ? activeSpec.label : chosen.spec.label;
    this.thermalHeavyLabel = activeIsLight ? chosen.spec.label : activeSpec.label;
    this.thermalLightMass = activeIsLight ? activeMass : chosen.mass;
    this.thermalHeavyMass = activeIsLight ? chosen.mass : activeMass;
    this.thermalMatches = chosen.matches;

    // Non-blocking sync with authoritative Rust POST /api/kinematics/thermal-decomp endpoint
    if (chosen.matches.length > 0) {
      this.syncThermalDecompWithRust(chosen.matches);
    } else {
      this.cancelThermalRequest();
    }
  }

  private syncThermalDecompWithRust(matches: ReadonlyArray<ThermalMatchedComponent>): void {
    if (this.destroyed) return;
    this.cancelThermalRequest();
    const token = this.thermalFetchToken;
    const controller = new AbortController();
    this.thermalAbortCtrl = controller;
    const timer = window.setTimeout(() => {
      if (this.thermalAbortTimer === timer) {
        this.thermalAbortTimer = null;
      }
      controller.abort();
    }, 5000);
    this.thermalAbortTimer = timer;
    const payload = {
      pairs: matches.map((m) => ({
        ion_light: this.thermalLightLabel,
        ion_heavy: this.thermalHeavyLabel,
        mass_light_amu: this.thermalLightMass,
        mass_heavy_amu: this.thermalHeavyMass,
        b_light_kms: m.bLightKms,
        err_b_light_kms: m.errBLightKms,
        b_heavy_kms: m.bHeavyKms,
        err_b_heavy_kms: m.errBHeavyKms,
        v_cen_kms: m.vCenKms,
        dv_kms: m.dvKms,
      })),
    };

    this.beginAsyncTask('thermal', 'Computing thermal decomposition…');
    void fetch(`${API_BASE}/api/kinematics/thermal-decomp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal,
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: unknown) => {
        if (
          this.destroyed ||
          token !== this.thermalFetchToken ||
          !this.openState ||
          this.viewMode !== 'thermal' ||
          !data ||
          typeof data !== 'object'
        ) {
          return;
        }
        const results = (data as { results?: unknown }).results;
        if (!Array.isArray(results) || results.length !== this.thermalMatches.length) {
          return;
        }
        let changed = false;
        for (let i = 0; i < results.length; i++) {
          const r = results[i] as Record<string, unknown> | null;
          if (!r || typeof r !== 'object' || typeof r.regime !== 'string') continue;
          if (!VALID_THERMAL_REGIMES.has(r.regime as ThermalRegime)) continue;
          const prev = this.thermalMatches[i].decomp;
          const finiteOrNull = (val: unknown): number | null =>
            typeof val === 'number' && Number.isFinite(val) ? val : null;
          const next = {
            temperatureK: finiteOrNull(r.temperature_k),
            logTK: finiteOrNull(r.log_t_k),
            errLogT: finiteOrNull(r.err_log_t),
            bThLightKms: finiteOr(r.b_th_light_kms, 0),
            bThHeavyKms: finiteOr(r.b_th_heavy_kms, 0),
            bNtKms: finiteOrNull(r.b_nt_kms),
            errBNtKms: finiteOrNull(r.err_b_nt_kms),
            fThermal: finiteOr(r.f_thermal, 0),
            regime: r.regime as ThermalRegime,
            isUpperLimitT: Boolean(r.is_upper_limit_t),
            massLightAmu: finiteOr(r.mass_light_amu, prev.massLightAmu),
            massHeavyAmu: finiteOr(r.mass_heavy_amu, prev.massHeavyAmu),
          };
          if (
            prev.regime !== next.regime ||
            Math.abs((prev.logTK ?? 0) - (next.logTK ?? 0)) > 1e-6 ||
            Math.abs((prev.bNtKms ?? 0) - (next.bNtKms ?? 0)) > 1e-6
          ) {
            this.thermalMatches[i] = { ...this.thermalMatches[i], decomp: next };
            changed = true;
          }
        }
        if (changed) {
          this.syncHeaderAndTable();
          this.draw();
        }
      })
      .catch(() => {
        // Offline / client-only fallback is already exact
      })
      .finally(() => {
        window.clearTimeout(timer);
        if (this.thermalAbortTimer === timer) {
          this.thermalAbortTimer = null;
        }
        if (this.thermalAbortCtrl === controller) {
          this.thermalAbortCtrl = null;
        }
        if (!this.destroyed && token === this.thermalFetchToken) {
          this.endAsyncTask('thermal');
        }
      });
  }

  private renderThermalTable(pal: ZoomPalette): void {
    const lightShort = this.thermalLightLabel.split(/\s+/)[0] || 'light';
    const heavyShort = this.thermalHeavyLabel.split(/\s+/)[0] || 'heavy';
    this.tableTitleEl.textContent = `Cloud Thermometer (${this.thermalLightLabel} + ${this.thermalHeavyLabel})`;

    const nMatch = this.thermalMatches.length;
    this.tableMetaEl.textContent =
      nMatch > 0
        ? `${nMatch} velocity-matched ${nMatch === 1 ? 'pair' : 'pairs'} (|Δv| <= 20 km/s) — hover row or point to inspect`
        : `No velocity-matched pairs within |Δv| <= 20 km/s — pick another partner ion`;

    this.tableHeadEl.innerHTML = `
      <tr>
        <th>#</th>
        <th>v<sub>cen</sub> [km/s]</th>
        <th>Δv</th>
        <th>b<sub>${escapeHtml(lightShort)}</sub> [km/s]</th>
        <th>b<sub>${escapeHtml(heavyShort)}</sub> [km/s]</th>
        <th>log<sub>10</sub> T [K]</th>
        <th>b<sub>nt</sub> [km/s]</th>
        <th>Regime</th>
      </tr>
    `;

    this.copyThermalLatexBtn.disabled = nMatch === 0;

    if (nMatch === 0) {
      this.tableBodyEl.innerHTML = `
        <tr>
          <td colspan="8" style="text-align:center;color:var(--text-muted);padding:12px 8px;">
            No velocity-matched Voigt components within |Δv| &le; 20 km/s between <strong>${escapeHtml(this.thermalLightLabel)}</strong> and <strong>${escapeHtml(this.thermalHeavyLabel)}</strong>. Try selecting another partner ion in the toolbar above.
          </td>
        </tr>
      `;
      this.tableFootEl.innerHTML = `
        <tr>
          <td>Matched (0)</td>
          <td>—</td>
          <td>—</td>
          <td>—</td>
          <td>—</td>
          <td>—</td>
          <td>—</td>
          <td>—</td>
        </tr>
      `;
      return;
    }

    const regimeClass = (r: ThermalRegime): string => {
      switch (r) {
        case 'thermally_dominated':
          return 'is-thermal';
        case 'mixed':
          return 'is-mixed';
        case 'turbulence_dominated':
          return 'is-turbulent';
        case 'upper_limit_thermal':
          return 'is-upper';
        case 'multiphase_unresolved':
          return 'is-multiphase';
      }
    };

    this.tableBodyEl.innerHTML = this.thermalMatches
      .map((m, idx) => {
        const col = pal.compColors[idx % pal.compColors.length];
        const vStr = `${m.vCenKms >= 0 ? '+' : ''}${m.vCenKms.toFixed(1)}`;
        const dvStr = `${m.dvKms >= 0 ? '+' : ''}${m.dvKms.toFixed(1)}`;
        const blStr = m.hasErrLight
          ? `${m.bLightKms.toFixed(1)} ± ${m.errBLightKms.toFixed(1)}`
          : m.bLightKms.toFixed(1);
        const bhStr = m.hasErrHeavy
          ? `${m.bHeavyKms.toFixed(1)} ± ${m.errBHeavyKms.toFixed(1)}`
          : m.bHeavyKms.toFixed(1);
        const d = m.decomp;
        let logTStr = '—';
        if (d.logTK !== null && Number.isFinite(d.logTK)) {
          if (d.isUpperLimitT) {
            logTStr = `&lt; ${d.logTK.toFixed(2)}`;
          } else if (d.errLogT !== null && d.errLogT > 0) {
            logTStr = `${d.logTK.toFixed(2)} ± ${d.errLogT.toFixed(2)}`;
          } else {
            logTStr = d.logTK.toFixed(2);
          }
        }
        let bNtStr = '—';
        if (d.bNtKms !== null && Number.isFinite(d.bNtKms)) {
          if (d.isUpperLimitT) {
            bNtStr = '0.0';
          } else if (d.errBNtKms !== null && d.errBNtKms > 0) {
            bNtStr = `${d.bNtKms.toFixed(1)} ± ${d.errBNtKms.toFixed(1)}`;
          } else {
            bNtStr = d.bNtKms.toFixed(1);
          }
        }
        const regLabel = escapeHtml(formatThermalRegimeLabel(d.regime));
        const regCls = regimeClass(d.regime);
        return `
          <tr data-thermal-idx="${idx}">
            <td><span class="ion-comp-swatch" style="color:${col};"></span>#${m.index}</td>
            <td>${vStr}</td>
            <td>${dvStr}</td>
            <td>${blStr}</td>
            <td>${bhStr}</td>
            <td>${logTStr}</td>
            <td>${bNtStr}</td>
            <td><span class="ion-thermal-regime-pill ${regCls}">${regLabel}</span></td>
          </tr>
        `;
      })
      .join('');

    // Median summary across physically resolved components (excluding multiphase_unresolved)
    const validLogT = this.thermalMatches
      .filter((m) => !m.decomp.isUpperLimitT && m.decomp.logTK !== null)
      .map((m) => m.decomp.logTK as number)
      .sort((a, b) => a - b);
    const validBNt = this.thermalMatches
      .filter((m) => !m.decomp.isUpperLimitT && m.decomp.bNtKms !== null)
      .map((m) => m.decomp.bNtKms as number)
      .sort((a, b) => a - b);
    const medianOf = (arr: number[]): number | null => {
      if (arr.length === 0) return null;
      const mid = Math.floor(arr.length / 2);
      return arr.length % 2 === 1 ? arr[mid] : 0.5 * (arr[mid - 1] + arr[mid]);
    };
    const medLogT = medianOf(validLogT);
    const medBNt = medianOf(validBNt);
    const resolvedCount = validLogT.length;
    const meanLight =
      this.thermalMatches.reduce((acc, m) => acc + m.bLightKms, 0) / Math.max(1, nMatch);
    const meanHeavy =
      this.thermalMatches.reduce((acc, m) => acc + m.bHeavyKms, 0) / Math.max(1, nMatch);

    this.tableFootEl.innerHTML = `
      <tr>
        <td>Median (${resolvedCount}/${nMatch})</td>
        <td>—</td>
        <td>—</td>
        <td>${meanLight.toFixed(1)}</td>
        <td>${meanHeavy.toFixed(1)}</td>
        <td>${medLogT !== null ? medLogT.toFixed(2) : '—'}</td>
        <td>${medBNt !== null ? medBNt.toFixed(1) : '—'}</td>
        <td>${resolvedCount > 0 ? `${resolvedCount} resolved` : 'Unresolved'}</td>
      </tr>
    `;

    this.tableBodyEl.querySelectorAll<HTMLTableRowElement>('tr[data-thermal-idx]').forEach((tr) => {
      const idx = Number(tr.dataset.thermalIdx);
      tr.addEventListener('pointerenter', () => {
        this.thermalHoverIdx = idx;
        tr.classList.add('is-hovered');
        this.draw();
      });
      tr.addEventListener('pointerleave', () => {
        if (this.thermalHoverIdx === idx) this.thermalHoverIdx = null;
        tr.classList.remove('is-hovered');
        this.draw();
      });
    });
  }

  private async copyThermalLatex(targetBtn?: HTMLButtonElement): Promise<void> {
    if (!this.context || this.thermalMatches.length === 0) return;
    const { state, hostedMeta } = this.context;
    const bounds = getPhysicalRayBounds(state.activeObject);
    const physB = Math.max(0, Math.min(bounds.maxImpact, state.ray.impactB * bounds.halfBox));
    const bKpc =
      hostedMeta && Number.isFinite(hostedMeta.bKpc) ? hostedMeta.bKpc : physB * bounds.toKpc;

    const latex = formatThermalDecompLatex(
      {
        haloLabel: state.activeObject.name,
        suite: state.activeObject.suite,
        bKpc,
      },
      this.thermalLightLabel,
      this.thermalHeavyLabel,
      this.thermalMatches,
    );

    uisfx.play('click');
    const ok = await copyTextToClipboard(latex);
    if (this.destroyed || !this.openState || !ok) return;

    const btn = targetBtn ?? this.copyThermalLatexBtn;
    const idleText = btn === this.copyLatexBtn ? 'LaTeX' : 'Copy LaTeX';
    this.setTempButtonLabel(btn, 'Copied ✓', idleText, 1800, true);
  }

  private handleThermalPointerMove(x: number, y: number): void {
    const layout = this.lastThermalLayout;
    if (!layout) return;
    const inPlot =
      x >= layout.plotX &&
      x <= layout.plotX + layout.plotW &&
      y >= layout.plotY &&
      y <= layout.plotY + layout.plotH;
    if (!inPlot) {
      if (this.thermalHoverIdx !== null) {
        this.thermalHoverIdx = null;
        this.syncTableRowHighlight();
        this.draw();
      }
      return;
    }

    let bestIdx: number | null = null;
    let bestD2 = 18 * 18;
    for (let i = 0; i < layout.pts.length; i++) {
      const dx = layout.pts[i].sx - x;
      const dy = layout.pts[i].sy - y;
      const d2 = dx * dx + dy * dy;
      if (d2 <= bestD2) {
        bestD2 = d2;
        bestIdx = i;
      }
    }

    if (bestIdx !== this.thermalHoverIdx) {
      this.thermalHoverIdx = bestIdx;
      this.syncTableRowHighlight();
      this.draw();
    }
  }

  private renderThermalFigure(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    opts: { forExport: boolean },
  ): ThermalCanvasLayout {
    const context = this.context!;
    const { state } = context;
    const pal = readZoomPalette(store.get().theme === 'light');
    const m1 = Math.max(0.5, this.thermalLightMass);
    const m2 = Math.max(m1 + 0.1, this.thermalHeavyMass);
    const thermalSlope = Math.sqrt(m1 / m2);

    // Determine clean axis range [0, bMax] covering all points + error bars + iso-T curves up to 10^5.5 K
    let maxDataB = 0;
    for (const m of this.thermalMatches) {
      maxDataB = Math.max(
        maxDataB,
        m.bLightKms + (m.hasErrLight ? m.errBLightKms : 0),
        m.bHeavyKms + (m.hasErrHeavy ? m.errBHeavyKms : 0),
      );
    }
    const bLightAt55 = Math.sqrt((TWO_KB_OVER_MP_KMS2_PER_K * Math.pow(10, 5.5)) / m1);
    const minSpan = Math.min(90, Math.max(45, Math.ceil((bLightAt55 * 1.15) / 10) * 10));
    const bMax = Math.max(minSpan, Math.ceil((maxDataB * 1.25) / 10) * 10);
    const xMax = bMax;
    const yMax = bMax;

    const topHeaderH = opts.forExport ? 42 : 0;
    const footerH = opts.forExport ? 26 : 0;
    const pad = { top: 14 + topHeaderH, right: 26, bottom: 46 + footerH, left: 64 };
    const plotX = pad.left;
    const plotY = pad.top;
    const plotW = Math.max(140, w - pad.left - pad.right);
    const plotH = Math.max(140, h - pad.top - pad.bottom);

    const mapX = (bx: number) => plotX + (bx / Math.max(1e-6, xMax)) * plotW;
    const mapY = (by: number) => plotY + (1 - by / Math.max(1e-6, yMax)) * plotH;

    // Clear canvas
    ctx.save();
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = pal.canvasBg;
    ctx.fillRect(0, 0, w, h);

    if (opts.forExport) {
      const cleanSource = (context.sourceLabel || '').replace(/\s*[\u00b7\u2022]\s*/g, ' / ');
      ctx.font = `600 14px ${UI_SANS}`;
      ctx.fillStyle = pal.textPrimary;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(
        `Thermal vs. Non-Thermal Cloud Thermometer (${this.thermalLightLabel} + ${this.thermalHeavyLabel})`,
        plotX,
        22,
      );
      ctx.font = `500 12px ${UI_MONO}`;
      ctx.fillStyle = pal.textSecondary;
      ctx.textAlign = 'right';
      ctx.fillText(`${state.activeObject.name}   ${this.formatImpactForContext()}`, plotX + plotW, 22);

      ctx.font = `500 11.5px ${UI_MONO}`;
      ctx.fillStyle = pal.textMuted;
      ctx.textAlign = 'left';
      drawMathText(
        ctx,
        `Matched = ${this.thermalMatches.length}   m_{light} = ${m1.toFixed(3)} amu   m_{heavy} = ${m2.toFixed(3)} amu`,
        plotX,
        h - 11,
      );
      ctx.textAlign = 'right';
      ctx.fillText(`HaloSight — ${cleanSource}`, plotX + plotW, h - 11);
    }

    // Plot card frame
    ctx.fillStyle = pal.panelBg;
    ctx.strokeStyle = pal.borderHairline;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(plotX, plotY, plotW, plotH, 8);
    ctx.fill();
    ctx.stroke();

    // Clipped plot interior
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(plotX + 1, plotY + 1, plotW - 2, plotH - 2, 7);
    ctx.clip();

    // 1. Shaded physical boundary regions
    // Above pure-turbulent diagonal (b_heavy > b_light): Multiphase / Unresolved Blend
    ctx.fillStyle = pal.isLight ? 'rgba(220, 38, 38, 0.055)' : 'rgba(251, 113, 133, 0.068)';
    ctx.beginPath();
    ctx.moveTo(mapX(0), mapY(0));
    ctx.lineTo(mapX(0), mapY(yMax));
    ctx.lineTo(mapX(xMax), mapY(yMax));
    ctx.closePath();
    ctx.fill();

    // Below pure-thermal line (b_nt^2 < 0): Thermal Upper Limit zone
    const yThermEdge = Math.min(yMax, xMax * thermalSlope);
    ctx.fillStyle = pal.isLight ? 'rgba(180, 83, 9, 0.055)' : 'rgba(245, 158, 11, 0.068)';
    ctx.beginPath();
    ctx.moveTo(mapX(0), mapY(0));
    ctx.lineTo(mapX(xMax), mapY(0));
    ctx.lineTo(mapX(xMax), mapY(yThermEdge));
    ctx.closePath();
    ctx.fill();

    // 2. Coordinate gridlines
    const tickStep = bMax <= 60 ? 10 : bMax <= 140 ? 20 : 40;
    const ticks: number[] = [];
    if (Number.isFinite(bMax) && Number.isFinite(tickStep) && tickStep > 0) {
      for (let t = 0; t <= bMax + 1e-6 && ticks.length < 64; t += tickStep) {
        ticks.push(Math.round(t));
      }
    }
    ctx.strokeStyle = pal.gridLine;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (const tk of ticks) {
      if (tk <= 0) continue;
      const gx = Math.round(mapX(tk)) + 0.5;
      ctx.moveTo(gx, plotY);
      ctx.lineTo(gx, plotY + plotH);
      const gy = Math.round(mapY(tk)) + 0.5;
      ctx.moveTo(plotX, gy);
      ctx.lineTo(plotX + plotW, gy);
    }
    ctx.stroke();

    // 3. Dashed iso-temperature hyperbolae (T = 10^4, 10^4.5, 10^5, 10^5.5 K)
    const invMDiff = 1 / m1 - 1 / m2;
    const isoColors = pal.isLight
      ? ['#0284c7', '#0d9488', '#b45309', '#c2410c']
      : ['#38bdf8', '#2dd4bf', '#f0b94b', '#fb923c'];

    const drawSupLabel = (
      textPrefix: string,
      sup: string,
      suffix: string,
      cx: number,
      cy: number,
      color: string,
    ) => {
      ctx.save();
      ctx.font = `600 10px ${UI_MONO}`;
      const wPre = ctx.measureText(textPrefix).width;
      const wSuf = ctx.measureText(suffix).width;
      ctx.font = `600 8px ${UI_MONO}`;
      const wSup = ctx.measureText(sup).width;
      const totalW = wPre + wSup + wSuf;
      const pillW = Math.ceil(totalW) + 10;
      const pillH = 16;
      const px = Math.max(plotX + 6, Math.min(plotX + plotW - pillW - 6, cx - pillW * 0.5));
      const py = Math.max(plotY + 6, Math.min(plotY + plotH - pillH - 6, cy - pillH * 0.5));

      ctx.fillStyle = pal.isLight ? 'rgba(255,255,252,0.92)' : 'rgba(13,15,22,0.88)';
      ctx.strokeStyle = pal.borderHairline;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(px, py, pillW, pillH, 4);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = color;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      const baseX = px + 5;
      const midY = py + pillH * 0.5 + 1;
      ctx.font = `600 10px ${UI_MONO}`;
      ctx.fillText(textPrefix, baseX, midY);
      ctx.font = `600 8px ${UI_MONO}`;
      ctx.fillText(sup, baseX + wPre, midY - 3.5);
      ctx.font = `600 10px ${UI_MONO}`;
      ctx.fillText(suffix, baseX + wPre + wSup, midY);
      ctx.restore();
    };

    for (let ti = 0; ti < THERMAL_ISO_LOG_T.length; ti++) {
      const logT = THERMAL_ISO_LOG_T[ti];
      const tempK = Math.pow(10, logT);
      const b1Start = Math.sqrt((TWO_KB_OVER_MP_KMS2_PER_K * tempK) / m1);
      if (b1Start >= xMax * 0.99) continue;

      const deltaBSq = TWO_KB_OVER_MP_KMS2_PER_K * tempK * invMDiff;
      const col = isoColors[ti % isoColors.length];

      ctx.save();
      ctx.strokeStyle = col;
      ctx.globalAlpha = pal.isLight ? 0.78 : 0.76;
      ctx.lineWidth = 1.4;
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      const nSteps = 96;
      let labelX = 0;
      let labelY = 0;
      let hasLabelAnchor = false;
      for (let s = 0; s <= nSteps; s++) {
        // Quadratic parameter spacing puts fine resolution right at the pure-thermal root
        const u = s / nSteps;
        const bl = b1Start + (xMax - b1Start) * u * u;
        const bh = Math.sqrt(Math.max(0, bl * bl - deltaBSq));
        const sx = mapX(bl);
        const sy = mapY(bh);
        if (s === 0) ctx.moveTo(sx, sy);
        else ctx.lineTo(sx, sy);
        if (!hasLabelAnchor && u >= 0.42 && sx <= plotX + plotW - 34 && sy >= plotY + 26) {
          labelX = sx;
          labelY = sy;
          hasLabelAnchor = true;
        }
      }
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();

      if (hasLabelAnchor) {
        const supText = Number.isInteger(logT) ? String(logT) : logT.toFixed(1);
        drawSupLabel('10', supText, ' K', labelX, labelY, col);
      }
    }

    // 4. Pure-turbulent diagonal (b_light = b_heavy)
    ctx.save();
    ctx.strokeStyle = pal.isLight ? 'rgba(71, 85, 105, 0.78)' : 'rgba(148, 163, 184, 0.74)';
    ctx.lineWidth = 1.65;
    ctx.beginPath();
    ctx.moveTo(mapX(0), mapY(0));
    ctx.lineTo(mapX(xMax), mapY(yMax));
    ctx.stroke();

    // Pure-thermal line (b_nt = 0, b_heavy = b_light * sqrt(m_light / m_heavy))
    ctx.strokeStyle = pal.gold;
    ctx.lineWidth = 1.75;
    ctx.beginPath();
    ctx.moveTo(mapX(0), mapY(0));
    ctx.lineTo(mapX(xMax), mapY(yThermEdge));
    ctx.stroke();
    ctx.restore();

    // Clean corner region annotations
    ctx.save();
    ctx.font = `600 10.5px ${UI_SANS}`;
    ctx.textBaseline = 'middle';

    // Top-left: Multiphase / Unresolved Blend badge
    const mpLabel = 'Multiphase / Blend (b_{heavy} > b_{light})';
    const mpW = Math.ceil(ctx.measureText('Multiphase / Blend (b_heavy > b_light)').width) + 14;
    ctx.fillStyle = pal.isLight ? 'rgba(255,255,252,0.88)' : 'rgba(13,15,22,0.82)';
    ctx.strokeStyle = pal.borderHairline;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(plotX + 10, plotY + 9, mpW, 20, 5);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = pal.outlierDot;
    drawMathText(ctx, mpLabel, plotX + 17, plotY + 19.5, { align: 'left', baseline: 'middle' });

    // Bottom-right: Pure Thermal line badge
    const ptLabel = 'Pure Thermal (b_nt = 0)';
    const ptW = Math.ceil(ctx.measureText(ptLabel).width) + 14;
    const ptX = plotX + plotW - ptW - 10;
    const ptY = plotY + plotH - 29;
    ctx.fillStyle = pal.isLight ? 'rgba(255,255,252,0.90)' : 'rgba(13,15,22,0.84)';
    ctx.strokeStyle = pal.accentBorder;
    ctx.beginPath();
    ctx.roundRect(ptX, ptY, ptW, 20, 5);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = pal.accentText;
    drawMathText(ctx, ptLabel, ptX + 7, ptY + 10.5, { align: 'left', baseline: 'middle' });

    // Diagonal Pure Turbulent pill near upper-mid
    const turbLabel = 'Pure Turbulent (b_{light} = b_{heavy})';
    const turbW = Math.ceil(ctx.measureText('Pure Turbulent (b_light = b_heavy)').width) + 14;
    const turbX = Math.max(
      plotX + mpW + 18,
      Math.min(plotX + plotW - turbW - 10, mapX(xMax * 0.56) - turbW * 0.5),
    );
    const turbY = Math.max(plotY + 9, Math.min(plotY + plotH - 60, mapY(yMax * 0.78)));
    ctx.fillStyle = pal.isLight ? 'rgba(255,255,252,0.88)' : 'rgba(13,15,22,0.82)';
    ctx.strokeStyle = pal.borderHairline;
    ctx.beginPath();
    ctx.roundRect(turbX, turbY, turbW, 20, 5);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = pal.textSecondary;
    drawMathText(ctx, turbLabel, turbX + 7, turbY + 10.5, { align: 'left', baseline: 'middle' });
    ctx.restore();

    // 5. Plot velocity-matched components with error crosses
    const pts: ThermalPlotPoint[] = [];
    for (let i = 0; i < this.thermalMatches.length; i++) {
      const m = this.thermalMatches[i];
      const sx = mapX(m.bLightKms);
      const sy = mapY(m.bHeavyKms);
      const color = pal.compColors[i % pal.compColors.length];
      pts.push({ match: m, sx, sy, color });
    }

    for (let i = 0; i < pts.length; i++) {
      const pt = pts[i];
      const m = pt.match;
      const isHi = this.thermalHoverIdx === i;
      const isDim = this.thermalHoverIdx !== null && !isHi;
      const radius = isHi ? 9.5 : 7.5;

      ctx.save();
      ctx.globalAlpha = isDim ? 0.34 : 1.0;

      // Error cross (± err_b_light, ± err_b_heavy)
      ctx.strokeStyle = pt.color;
      ctx.lineWidth = isHi ? 1.9 : 1.45;
      ctx.beginPath();
      if (m.hasErrLight && m.errBLightKms > 0) {
        const ex0 = mapX(Math.max(0, m.bLightKms - m.errBLightKms));
        const ex1 = mapX(Math.min(xMax, m.bLightKms + m.errBLightKms));
        ctx.moveTo(ex0, pt.sy);
        ctx.lineTo(ex1, pt.sy);
        ctx.moveTo(ex0, pt.sy - 3.5);
        ctx.lineTo(ex0, pt.sy + 3.5);
        ctx.moveTo(ex1, pt.sy - 3.5);
        ctx.lineTo(ex1, pt.sy + 3.5);
      }
      if (m.hasErrHeavy && m.errBHeavyKms > 0) {
        const ey0 = mapY(Math.min(yMax, m.bHeavyKms + m.errBHeavyKms));
        const ey1 = mapY(Math.max(0, m.bHeavyKms - m.errBHeavyKms));
        ctx.moveTo(pt.sx, ey0);
        ctx.lineTo(pt.sx, ey1);
        ctx.moveTo(pt.sx - 3.5, ey0);
        ctx.lineTo(pt.sx + 3.5, ey0);
        ctx.moveTo(pt.sx - 3.5, ey1);
        ctx.lineTo(pt.sx + 3.5, ey1);
      }
      ctx.stroke();

      if (isHi) {
        ctx.strokeStyle = pt.color;
        ctx.lineWidth = 2;
        ctx.globalAlpha = 0.42;
        ctx.beginPath();
        ctx.arc(pt.sx, pt.sy, radius + 4.5, 0, Math.PI * 2);
        ctx.stroke();
        ctx.globalAlpha = 1.0;
      }

      ctx.fillStyle = pt.color;
      ctx.strokeStyle = pal.panelBg;
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.arc(pt.sx, pt.sy, radius, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      ctx.font = `700 ${isHi ? 10.5 : 9.5}px ${UI_MONO}`;
      ctx.fillStyle = pal.isLight ? '#ffffff' : '#090a0d';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(m.index), pt.sx, pt.sy + 0.5);
      ctx.restore();
    }

    // Empty-state notice inside plot if 0 matched components
    if (pts.length === 0) {
      const msg = `No matched components within |Δv| <= 20 km/s for ${this.thermalLightLabel} + ${this.thermalHeavyLabel}`;
      ctx.save();
      ctx.font = `500 12px ${UI_SANS}`;
      const tw = Math.ceil(ctx.measureText(msg).width) + 24;
      const bh = 32;
      const bx = plotX + (plotW - tw) * 0.5;
      const by = plotY + (plotH - bh) * 0.5;
      ctx.fillStyle = pal.cogTooltipBg;
      ctx.strokeStyle = pal.borderStrong;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(bx, by, tw, bh, 7);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = pal.textSecondary;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(msg, plotX + plotW * 0.5, by + bh * 0.5 + 0.5);
      ctx.restore();
    }

    // 6. Floating hover tooltip for active component
    if (!opts.forExport && this.thermalHoverIdx !== null && pts[this.thermalHoverIdx]) {
      const pt = pts[this.thermalHoverIdx];
      const m = pt.match;
      const d = m.decomp;
      const logTStr =
        d.logTK !== null
          ? d.isUpperLimitT
            ? `< ${d.logTK.toFixed(2)} K`
            : `${d.logTK.toFixed(2)}${d.errLogT ? ` ± ${d.errLogT.toFixed(2)}` : ''} K`
          : 'Unresolved';
      const bNtStr =
        d.bNtKms !== null
          ? d.isUpperLimitT
            ? '0.0 km/s'
            : `${d.bNtKms.toFixed(1)}${d.errBNtKms ? ` ± ${d.errBNtKms.toFixed(1)}` : ''} km/s`
          : 'Unresolved';
      const tipLines = [
        `#${m.index}   v_cen = ${m.vCenKms >= 0 ? '+' : ''}${m.vCenKms.toFixed(1)} km/s   Δv = ${m.dvKms >= 0 ? '+' : ''}${m.dvKms.toFixed(1)} km/s`,
        `b_light = ${m.bLightKms.toFixed(1)} km/s   b_heavy = ${m.bHeavyKms.toFixed(1)} km/s`,
        `log10 T = ${logTStr}   b_nt = ${bNtStr}`,
        `Regime: ${formatThermalRegimeLabel(d.regime)}   f_th = ${(d.fThermal * 100).toFixed(0)}%`,
      ];

      ctx.save();
      ctx.font = `500 11px ${UI_MONO}`;
      let maxW = 0;
      for (const line of tipLines) {
        maxW = Math.max(maxW, ctx.measureText(line).width);
      }
      const boxW = Math.ceil(maxW) + 20;
      const lineH = 16;
      const boxH = tipLines.length * lineH + 14;
      let tx = pt.sx + 16;
      if (tx + boxW > plotX + plotW - 8) tx = pt.sx - boxW - 16;
      tx = Math.max(plotX + 8, Math.min(plotX + plotW - boxW - 8, tx));
      let ty = pt.sy - boxH * 0.5;
      ty = Math.max(plotY + 34, Math.min(plotY + plotH - boxH - 8, ty));

      ctx.fillStyle = pal.cogTooltipBg;
      ctx.strokeStyle = pt.color;
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      ctx.roundRect(tx, ty, boxW, boxH, 7);
      ctx.fill();
      ctx.stroke();

      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      for (let li = 0; li < tipLines.length; li++) {
        ctx.fillStyle = li === 0 ? pal.textPrimary : pal.textSecondary;
        ctx.font = li === 0 ? `600 11px ${UI_MONO}` : `500 11px ${UI_MONO}`;
        ctx.fillText(tipLines[li], tx + 10, ty + 14 + li * lineH);
      }
      ctx.restore();
    }

    ctx.restore(); // end plot clip

    // 7. Axes, ticks & titles
    ctx.font = `500 11.5px ${UI_MONO}`;
    ctx.fillStyle = pal.textMuted;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (const tk of ticks) {
      ctx.fillText(String(tk), plotX - 8, mapY(tk));
    }

    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (const tk of ticks) {
      ctx.fillText(String(tk), mapX(tk), plotY + plotH + 7);
    }

    ctx.font = `500 12px ${UI_SANS}`;
    ctx.fillStyle = pal.textSecondary;
    drawMathText(
      ctx,
      `Light Ion Doppler Width b(${this.thermalLightLabel}) [km s^-1]`,
      plotX + plotW * 0.5,
      plotY + plotH + 24,
      { align: 'center', baseline: 'top' },
    );

    ctx.save();
    ctx.translate(16, plotY + plotH * 0.5);
    ctx.rotate(-Math.PI / 2);
    ctx.font = `500 12px ${UI_SANS}`;
    ctx.fillStyle = pal.textSecondary;
    drawMathText(ctx, `Heavy Ion b(${this.thermalHeavyLabel}) [km s^-1]`, 0, 0, {
      align: 'center',
      baseline: 'middle',
    });
    ctx.restore();

    ctx.restore();

    return { w, h, plotX, plotY, plotW, plotH, xMax, yMax, pts };
  }

  private computeEffectiveB(): number {
    let sumN = 0;
    let sumNv = 0;
    for (const c of this.decomposed) {
      const ln = c.isLowerLimit && c.logNLo !== null ? Math.min(c.logN, c.logNLo) : c.logN;
      const nVal = Math.pow(10, ln);
      if (Number.isFinite(nVal) && nVal > 0) {
        sumN += nVal;
        sumNv += nVal * c.vCenter;
      }
    }
    if (!(sumN > 0)) return 0;
    const vMean = sumNv / sumN;
    let sumVar = 0;
    for (const c of this.decomposed) {
      const ln = c.isLowerLimit && c.logNLo !== null ? Math.min(c.logN, c.logNLo) : c.logN;
      const nVal = Math.pow(10, ln);
      if (Number.isFinite(nVal) && nVal > 0) {
        const dv = c.vCenter - vMean;
        sumVar += nVal * (c.bDoppler * c.bDoppler + 2 * dv * dv);
      }
    }
    return Math.sqrt(Math.max(4, sumVar / sumN));
  }

  private renderCogFigure(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    opts: { forExport: boolean },
  ): CogCanvasLayout {
    const context = this.context!;
    const { spec, state } = context;
    const pal = readZoomPalette(store.get().theme === 'light');
    const atom = getAtomicParams(spec);
    const ionKey = getCanonicalIonKey(spec);
    const dataset =
      this.cogDataset && this.cogDataset.ionKey === ionKey
        ? this.cogDataset
        : buildFallbackCogDataset(ionKey, atom);

    const tracks = dataset.tracks;
    const midTrack = tracks[Math.min(1, tracks.length - 1)] ?? tracks[0];

    // 1. Identify physical Linear -> Flat/Saturated -> Damping Wing regime transitions from middle track slope
    let linearEndLogN = 13.5;
    let dampStartLogN = 17.5;
    if (midTrack && midTrack.logN.length >= 6) {
      const n = midTrack.logN.length;
      const slopes = new Float64Array(n);
      for (let i = 0; i < n; i++) {
        const i0 = Math.max(0, i - 1);
        const i1 = Math.min(n - 1, i + 1);
        const dx = midTrack.logN[i1] - midTrack.logN[i0];
        slopes[i] = dx > 1e-9 ? (midTrack.logEwMa[i1] - midTrack.logEwMa[i0]) / dx : 0;
      }

      let foundLinearEnd = -1;
      for (let i = 1; i < n - 1; i++) {
        if (slopes[i] < 0.72) {
          foundLinearEnd = i;
          linearEndLogN = midTrack.logN[i];
          break;
        }
      }

      if (foundLinearEnd >= 0) {
        // Find minimum slope in the flat/saturated shelf, then find where slope rises into damping wings
        let minSlope = slopes[foundLinearEnd];
        let minIdx = foundLinearEnd;
        for (let i = foundLinearEnd; i < n - 1; i++) {
          if (slopes[i] < minSlope) {
            minSlope = slopes[i];
            minIdx = i;
          }
          if (slopes[i] > minSlope + 0.14 && slopes[i] >= 0.34) {
            dampStartLogN = midTrack.logN[i];
            break;
          }
        }
        if (dampStartLogN <= linearEndLogN + 0.25) {
          dampStartLogN = midTrack.logN[Math.min(n - 1, minIdx + 8)];
        }
      }
    }

    // 2. Gather measured total and individual component coordinates
    const totalEwMa =
      Number.isFinite(this.activeEwMilliA) && this.activeEwMilliA > 1e-4
        ? this.activeEwMilliA
        : this.activeKinematics && this.activeKinematics.ewMa > 1e-4
          ? this.activeKinematics.ewMa
          : 0;
    const hasTotal =
      Number.isFinite(this.activeLogNTotal) && this.activeLogNTotal > 0 && totalEwMa > 1e-4;
    const totalLogEw = hasTotal ? Math.log10(totalEwMa) : 0;
    const totalEwErrMa = this.activeKinematics?.ewErrMa ?? 0;

    const validComps: Array<{
      idx: number;
      index: number;
      logN: number;
      ewMa: number;
      logEw: number;
      bDoppler: number;
      vCenter: number;
      color: string;
      isLowerLimit: boolean;
    }> = [];
    for (let ci = 0; ci < this.decomposed.length; ci++) {
      const c = this.decomposed[ci];
      const ln = c.isLowerLimit && c.logNLo !== null ? Math.min(c.logN, c.logNLo) : c.logN;
      if (Number.isFinite(ln) && ln > 0 && Number.isFinite(c.ewMilliA) && c.ewMilliA > 1e-4) {
        validComps.push({
          idx: ci,
          index: c.index,
          logN: ln,
          ewMa: c.ewMilliA,
          logEw: Math.log10(c.ewMilliA),
          bDoppler: c.bDoppler,
          vCenter: c.vCenter,
          color: pal.compColors[ci % pal.compColors.length],
          isLowerLimit: c.isLowerLimit,
        });
      }
    }

    // 3. Determine clean publication X and Y framing covering all 3 regimes + active measurements
    const trackMinX = midTrack ? midTrack.logN[0] : 10.5;
    const trackMaxX = midTrack ? midTrack.logN[midTrack.logN.length - 1] : 21.5;

    let xMin = Math.max(trackMinX, Math.floor((linearEndLogN - 2.3) * 2) / 2);
    let xMax = Math.min(trackMaxX, Math.ceil((dampStartLogN + 2.2) * 2) / 2);
    if (xMax - xMin < 6.5) {
      const cx = 0.5 * (xMin + xMax);
      xMin = Math.max(trackMinX, Math.floor((cx - 3.5) * 2) / 2);
      xMax = Math.min(trackMaxX, Math.ceil((cx + 3.5) * 2) / 2);
    }
    if (hasTotal) {
      xMin = Math.min(xMin, Math.floor((this.activeLogNTotal - 0.8) * 2) / 2);
      xMax = Math.max(xMax, Math.ceil((this.activeLogNTotal + 0.8) * 2) / 2);
    }
    for (const c of validComps) {
      xMin = Math.min(xMin, Math.floor((c.logN - 0.7) * 2) / 2);
      xMax = Math.max(xMax, Math.ceil((c.logN + 0.7) * 2) / 2);
    }
    xMin = Math.max(9.5, xMin);
    xMax = Math.min(22.0, xMax);

    let dataYMin = Infinity;
    let dataYMax = -Infinity;
    for (const tr of tracks) {
      for (let i = 0; i < tr.logN.length; i++) {
        if (tr.logN[i] < xMin - 0.15 || tr.logN[i] > xMax + 0.15) continue;
        if (tr.logEwMa[i] < dataYMin) dataYMin = tr.logEwMa[i];
        if (tr.logEwMa[i] > dataYMax) dataYMax = tr.logEwMa[i];
      }
    }
    if (hasTotal) {
      const hiEw = Math.log10(Math.max(1e-5, totalEwMa + totalEwErrMa));
      const loEw = Math.log10(Math.max(1e-5, Math.max(totalEwMa * 0.25, totalEwMa - totalEwErrMa)));
      dataYMin = Math.min(dataYMin, loEw);
      dataYMax = Math.max(dataYMax, hiEw);
    }
    for (const c of validComps) {
      dataYMin = Math.min(dataYMin, c.logEw);
      dataYMax = Math.max(dataYMax, c.logEw);
    }
    if (!Number.isFinite(dataYMin) || !Number.isFinite(dataYMax)) {
      dataYMin = -0.5;
      dataYMax = 3.5;
    }

    // Reserve comfortable top headroom (+0.48 dex) so top regime badges NEVER touch curves
    const yMin = Math.floor((dataYMin - 0.25) * 2) / 2;
    const yMax = Math.ceil((dataYMax + 0.48) * 2) / 2;

    const topHeaderH = opts.forExport ? 42 : 0;
    const footerH = opts.forExport ? 26 : 0;
    const pad = { top: 14 + topHeaderH, right: 56, bottom: 46 + footerH, left: 64 };
    const plotX = pad.left;
    const plotY = pad.top;
    const plotW = Math.max(140, w - pad.left - pad.right);
    const plotH = Math.max(140, h - pad.top - pad.bottom);

    const mapX = (ln: number) => plotX + ((ln - xMin) / Math.max(1e-6, xMax - xMin)) * plotW;
    const mapY = (le: number) => plotY + (1 - (le - yMin) / Math.max(1e-6, yMax - yMin)) * plotH;

    // Clear full canvas
    ctx.save();
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = pal.canvasBg;
    ctx.fillRect(0, 0, w, h);

    // Optional publication header/footer for 2x Retina PNG export
    if (opts.forExport) {
      const waveStr = spec.wavelengthA >= 100 ? spec.wavelengthA.toFixed(2) : spec.wavelengthA.toFixed(3);
      const cleanSource = (context.sourceLabel || '').replace(/\s*[\u00b7\u2022]\s*/g, ' / ');
      ctx.fillStyle = pal.bandColor[spec.band];
      ctx.beginPath();
      ctx.arc(plotX + 5, 22, 4, 0, Math.PI * 2);
      ctx.fill();

      ctx.font = `600 14px ${UI_SANS}`;
      ctx.fillStyle = pal.textPrimary;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(`${spec.label} Curve of Growth  (λ ${waveStr} Å, f = ${atom.fOsc.toFixed(4)})`, plotX + 15, 22);

      ctx.font = `500 12px ${UI_MONO}`;
      ctx.fillStyle = pal.textSecondary;
      ctx.textAlign = 'right';
      ctx.fillText(
        `${state.activeObject.name}   ${this.formatImpactForContext()}   R=${this.activeR.toLocaleString()}   S/N=${state.spectraControls.snr}`,
        plotX + plotW,
        22,
      );

      ctx.font = `500 11.5px ${UI_MONO}`;
      ctx.fillStyle = pal.textMuted;
      ctx.textAlign = 'left';
      drawMathText(
        ctx,
        `log₁₀ N = ${this.activeLogNTotal.toFixed(2)} cm⁻²   W_{r} = ${totalEwMa.toFixed(1)} mÅ   Comps = ${validComps.length}   Tracks: b = 10, 25, 50 km s⁻¹`,
        plotX,
        h - 11,
        { align: 'left', color: pal.textMuted },
      );
      ctx.textAlign = 'right';
      ctx.fillText(`HaloSight — ${cleanSource}`, plotX + plotW, h - 11);
    }

    // Main plot card background
    ctx.fillStyle = pal.panelBg;
    ctx.strokeStyle = pal.borderHairline;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(plotX, plotY, plotW, plotH, 8);
    ctx.fill();
    ctx.stroke();

    // Clipped plot interior
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(plotX + 1, plotY + 1, plotW - 2, plotH - 2, 7);
    ctx.clip();

    // 4. Subtle shaded regime vertical bands (Linear | Flat / Saturated | Damping Wing)
    const xLinEnd = Math.max(plotX, Math.min(plotX + plotW, mapX(linearEndLogN)));
    const xDampStart = Math.max(xLinEnd, Math.min(plotX + plotW, mapX(dampStartLogN)));

    const regimeBands: Array<{ x0: number; x1: number; label: string; shortLabel: string; fill: string; text: string }> = [
      {
        x0: plotX,
        x1: xLinEnd,
        label: 'Linear',
        shortLabel: 'Linear',
        fill: pal.cogRegimeFills[0],
        text: pal.cogRegimeText[0],
      },
      {
        x0: xLinEnd,
        x1: xDampStart,
        label: 'Flat / Saturated',
        shortLabel: 'Flat / Sat',
        fill: pal.cogRegimeFills[1],
        text: pal.cogRegimeText[1],
      },
      {
        x0: xDampStart,
        x1: plotX + plotW,
        label: 'Damping Wing',
        shortLabel: 'Damping',
        fill: pal.cogRegimeFills[2],
        text: pal.cogRegimeText[2],
      },
    ];

    for (const band of regimeBands) {
      if (band.x1 - band.x0 > 2) {
        ctx.fillStyle = band.fill;
        ctx.fillRect(band.x0, plotY, band.x1 - band.x0, plotH);
      }
    }

    // Subtle dashed vertical regime boundary dividers
    ctx.save();
    ctx.strokeStyle = pal.borderStrong;
    ctx.globalAlpha = 0.55;
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    if (xLinEnd > plotX + 6 && xLinEnd < plotX + plotW - 6) {
      const gx = Math.round(xLinEnd) + 0.5;
      ctx.moveTo(gx, plotY);
      ctx.lineTo(gx, plotY + plotH);
    }
    if (xDampStart > xLinEnd + 6 && xDampStart < plotX + plotW - 6) {
      const gx = Math.round(xDampStart) + 0.5;
      ctx.moveTo(gx, plotY);
      ctx.lineTo(gx, plotY + plotH);
    }
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();

    // 5. Coordinate gridlines
    const xTickStep = xMax - xMin > 9 ? 2 : 1;
    const xTicks: number[] = [];
    if (Number.isFinite(xMin) && Number.isFinite(xMax) && xTickStep > 0) {
      for (let tx = Math.ceil(xMin / xTickStep) * xTickStep; tx <= xMax + 1e-6 && xTicks.length < 64; tx += xTickStep) {
        xTicks.push(Math.round(tx * 10) / 10);
      }
    }
    const ySpan = yMax - yMin;
    const yTickStep = ySpan <= 3.2 ? 0.5 : 1.0;
    const yTicks: number[] = [];
    if (Number.isFinite(yMin) && Number.isFinite(yMax) && yTickStep > 0) {
      for (let ty = Math.ceil(yMin / yTickStep) * yTickStep; ty <= yMax + 1e-6 && yTicks.length < 64; ty += yTickStep) {
        yTicks.push(Math.round(ty * 10) / 10);
      }
    }

    ctx.strokeStyle = pal.gridLine;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (const tx of xTicks) {
      const gx = Math.round(mapX(tx)) + 0.5;
      ctx.moveTo(gx, plotY);
      ctx.lineTo(gx, plotY + plotH);
    }
    for (const ty of yTicks) {
      const gy = Math.round(mapY(ty)) + 0.5;
      ctx.moveTo(plotX, gy);
      ctx.lineTo(plotX + plotW, gy);
    }
    ctx.stroke();

    // Top-strip regime annotation pills (curve-free zone reserved by top headroom)
    ctx.save();
    ctx.font = `600 11px ${UI_SANS}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const band of regimeBands) {
      const bw = band.x1 - band.x0;
      if (bw < 46) continue;
      const fullW = ctx.measureText(band.label).width + 16;
      const shortW = ctx.measureText(band.shortLabel).width + 14;
      const text = bw >= fullW + 8 ? band.label : bw >= shortW + 6 ? band.shortLabel : null;
      if (!text) continue;
      const pillW = ctx.measureText(text).width + 14;
      const pillH = 20;
      const midX = Math.max(
        band.x0 + pillW * 0.5 + 4,
        Math.min(band.x1 - pillW * 0.5 - 4, 0.5 * (band.x0 + band.x1)),
      );
      const pillY = plotY + 8;

      ctx.fillStyle = pal.isLight ? 'rgba(255,255,255,0.82)' : 'rgba(13,15,22,0.78)';
      ctx.strokeStyle = pal.borderHairline;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(midX - pillW * 0.5, pillY, pillW, pillH, 5);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = band.text;
      ctx.fillText(text, midX, pillY + pillH * 0.5 + 0.5);
    }
    ctx.restore();

    // 6. Plot the 3 smooth Curve-of-Growth tracks (b = 10, 25, 50 km/s)
    const hoveredTrackIdx = this.cogHover?.kind === 'track' ? this.cogHover.trackIdx : -1;
    for (let ti = 0; ti < tracks.length; ti++) {
      const tr = tracks[ti];
      const col = pal.cogTrackColors[ti % pal.cogTrackColors.length];
      const isHi = hoveredTrackIdx === ti;
      const isDim = hoveredTrackIdx >= 0 && !isHi;

      ctx.save();
      ctx.strokeStyle = col;
      ctx.globalAlpha = isDim ? 0.38 : 0.96;
      ctx.lineWidth = isHi ? 2.8 : 2.1;
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.beginPath();
      let started = false;
      for (let i = 0; i < tr.logN.length; i++) {
        const ln = tr.logN[i];
        if (ln < xMin - 0.5 || ln > xMax + 0.5) continue;
        const sx = mapX(ln);
        const sy = mapY(tr.logEwMa[i]);
        if (!started) {
          ctx.moveTo(sx, sy);
          started = true;
        } else {
          ctx.lineTo(sx, sy);
        }
      }
      if (started) ctx.stroke();
      ctx.restore();
    }

    // 7. Compute legend box, component positions, and total callout rect BEFORE placing inline curve labels
    const legRowH = 17;
    const legW = 166;
    const legH = 12 + (tracks.length + 2) * legRowH;
    const legX = plotX + plotW - legW - 10;
    const legY = plotY + plotH - legH - 10;

    const compPts: CogCompPoint[] = [];
    for (const c of validComps) {
      const sx = mapX(c.logN);
      const sy = mapY(c.logEw);
      compPts.push({ ...c, sx, sy });
    }

    let totalPt: CogTotalPoint | null = null;
    let totalCalloutRect: { x: number; y: number; w: number; h: number; text: string; padX: number } | null = null;
    if (hasTotal) {
      const sx = mapX(this.activeLogNTotal);
      const sy = mapY(totalLogEw);
      const bEff = this.computeEffectiveB();
      totalPt = {
        sx,
        sy,
        logN: this.activeLogNTotal,
        ewMa: totalEwMa,
        logEw: totalLogEw,
        ewErrMa: totalEwErrMa,
        bEff,
      };
      const ewFmt = totalEwMa >= 10 ? totalEwMa.toFixed(1) : totalEwMa.toFixed(2);
      const calloutText = `Total: logN ${this.activeLogNTotal.toFixed(2)}, W_r ${ewFmt} mÅ`;
      ctx.save();
      ctx.font = `600 11.5px ${UI_MONO}`;
      const padX = 9;
      const boxW = Math.ceil(ctx.measureText(calloutText).width) + padX * 2;
      const boxH = 24;
      ctx.restore();

      const overlapsLegend = (bx: number, by: number): boolean =>
        bx < legX + legW + 6 && bx + boxW > legX - 6 && by < legY + legH + 6 && by + boxH > legY - 6;

      const candidates: Array<{ bx: number; by: number }> = [
        { bx: sx - boxW - 18, by: sy - boxH - 12 },
        { bx: sx + 18, by: sy - boxH - 12 },
        { bx: sx + 18, by: sy + 14 },
        { bx: sx - boxW - 18, by: sy + 14 },
      ];
      let chosen = candidates[0];
      for (const cand of candidates) {
        const inBounds =
          cand.bx >= plotX + 8 &&
          cand.bx + boxW <= plotX + plotW - 8 &&
          cand.by >= plotY + 32 &&
          cand.by + boxH <= plotY + plotH - 8;
        if (inBounds && !overlapsLegend(cand.bx, cand.by)) {
          chosen = cand;
          break;
        }
      }
      const bx = Math.max(plotX + 8, Math.min(plotX + plotW - boxW - 8, chosen.bx));
      let by = Math.max(plotY + 32, Math.min(plotY + plotH - boxH - 8, chosen.by));
      if (overlapsLegend(bx, by)) {
        by = Math.max(plotY + 32, legY - boxH - 10);
      }
      totalCalloutRect = { x: bx, y: by, w: boxW, h: boxH, text: calloutText, padX };
    }

    // Inline direct curve labels: collision-aware placement across the flat/saturated zone
    // avoiding all component circles (+ saturation arrows), total diamond, callout box, and legend
    if (tracks.length > 0 && plotW >= 240) {
      type Rect = { x: number; y: number; w: number; h: number };
      const obstacles: Rect[] = [
        { x: legX - 6, y: legY - 6, w: legW + 12, h: legH + 12 },
      ];
      for (const cp of compPts) {
        const rightPad = cp.isLowerLimit ? 24 : 13;
        obstacles.push({ x: cp.sx - 13, y: cp.sy - 13, w: 13 + rightPad, h: 26 });
      }
      if (totalPt) {
        obstacles.push({ x: totalPt.sx - 18, y: totalPt.sy - 18, w: 36, h: 36 });
      }
      if (totalCalloutRect) {
        obstacles.push({
          x: totalCalloutRect.x - 6,
          y: totalCalloutRect.y - 6,
          w: totalCalloutRect.w + 12,
          h: totalCalloutRect.h + 12,
        });
      }

      const rectOverlapArea = (a: Rect, b: Rect): number => {
        const ox = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
        const oy = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
        return ox * oy;
      };

      ctx.save();
      ctx.font = `600 10.5px ${UI_MONO}`;
      const flatSpan = Math.max(1.2, dampStartLogN - linearEndLogN);
      const fracCandidates = [0.34, 0.44, 0.25, 0.54, 0.64, 0.74, 0.18, 0.82];
      const padH = 5;
      const pillH = 15;

      type PlacedLabel = { x: number; y: number; w: number; h: number; text: string; color: string };
      let bestPlacement: PlacedLabel[] | null = null;
      let bestScore = Number.POSITIVE_INFINITY;

      for (const frac of fracCandidates) {
        const candLogN = Math.max(
          xMin + 0.6,
          Math.min(xMax - 1.3, linearEndLogN + flatSpan * frac),
        );
        const anchorX = mapX(candLogN);
        const rawItems: Array<{ y: number; text: string; color: string; tw: number }> = [];
        for (let ti = 0; ti < tracks.length; ti++) {
          const tr = tracks[ti];
          const sample = interpolateCogTrack(tr, candLogN);
          if (!sample) continue;
          const text = `b = ${tr.bKms} km/s`;
          rawItems.push({
            y: mapY(sample.logEw),
            text,
            color: pal.cogTrackColors[ti % pal.cogTrackColors.length],
            tw: ctx.measureText(text).width,
          });
        }
        if (rawItems.length === 0) continue;

        // Sort top-to-bottom on screen (highest b at top, lowest b at bottom)
        rawItems.sort((a, b) => a.y - b.y);
        const spread = rawItems.length >= 2 ? rawItems[rawItems.length - 1].y - rawItems[0].y : 30;
        if (spread < 20) continue;

        // Offset top label cleanly above the top curve, bottom label cleanly below the bottom curve
        const placed: PlacedLabel[] = rawItems.map((item, idx) => {
          let cy = item.y;
          if (rawItems.length >= 2 && idx === 0) cy = item.y - 12;
          else if (rawItems.length >= 2 && idx === rawItems.length - 1) cy = item.y + 13;
          const w = Math.ceil(item.tw) + padH * 2;
          const lx = Math.max(plotX + 8, Math.min(plotX + plotW - w - 8, anchorX - w * 0.5));
          const ly = Math.max(plotY + 34, Math.min(plotY + plotH - pillH - 10, cy - pillH * 0.5));
          return { x: lx, y: ly, w, h: pillH, text: item.text, color: item.color };
        });

        // Guarantee vertical separation between adjacent pills
        const minGap = 3;
        for (let i = 1; i < placed.length; i++) {
          const prevBottom = placed[i - 1].y + placed[i - 1].h + minGap;
          if (placed[i].y < prevBottom) {
            placed[i].y = Math.min(plotY + plotH - placed[i].h - 8, prevBottom);
          }
        }

        // Score collisions against all data obstacles; strongly reward wide track separation
        let collisionArea = 0;
        for (const p of placed) {
          for (const obs of obstacles) {
            collisionArea += rectOverlapArea(p, obs);
          }
        }
        const score = collisionArea * 10 - spread * 0.25 + Math.abs(frac - 0.36) * 6;
        if (score < bestScore) {
          bestScore = score;
          bestPlacement = placed;
        }
      }

      if (bestPlacement) {
        const pillBg = pal.isLight ? 'rgba(253, 252, 248, 0.90)' : 'rgba(13, 15, 22, 0.86)';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        for (const lbl of bestPlacement) {
          ctx.fillStyle = pillBg;
          ctx.beginPath();
          ctx.roundRect(lbl.x, lbl.y, lbl.w, lbl.h, 4);
          ctx.fill();
          ctx.fillStyle = lbl.color;
          ctx.fillText(lbl.text, lbl.x + lbl.w * 0.5, lbl.y + lbl.h * 0.5 + 0.5);
        }
      }
      ctx.restore();
    }

    // 8. Plot individual Voigt component points as numbered colored circles
    for (const cp of compPts) {
      const isHi = this.hoveredCompIdx === cp.idx;
      const isDim = this.hoveredCompIdx !== null && !isHi;
      const radius = isHi ? 9.5 : 7.5;

      ctx.save();
      ctx.globalAlpha = isDim ? 0.35 : 1.0;

      if (isHi) {
        ctx.strokeStyle = cp.color;
        ctx.lineWidth = 2;
        ctx.globalAlpha = 0.45;
        ctx.beginPath();
        ctx.arc(cp.sx, cp.sy, radius + 4.5, 0, Math.PI * 2);
        ctx.stroke();
        ctx.globalAlpha = 1.0;
      }

      // Saturation lower-limit rightward arrow if saturated
      if (cp.isLowerLimit) {
        ctx.strokeStyle = cp.color;
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.moveTo(cp.sx + radius + 1, cp.sy);
        ctx.lineTo(cp.sx + radius + 11, cp.sy);
        ctx.moveTo(cp.sx + radius + 7.5, cp.sy - 3);
        ctx.lineTo(cp.sx + radius + 11, cp.sy);
        ctx.lineTo(cp.sx + radius + 7.5, cp.sy + 3);
        ctx.stroke();
      }

      ctx.fillStyle = cp.color;
      ctx.strokeStyle = pal.panelBg;
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.arc(cp.sx, cp.sy, radius, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      // Crisp centered component index number
      ctx.font = `700 ${isHi ? 10.5 : 9.5}px ${UI_MONO}`;
      ctx.fillStyle = pal.isLight ? '#ffffff' : '#090a0d';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(cp.index), cp.sx, cp.sy + 0.5);
      ctx.restore();
    }

    // 9. Plot active sightline measured total (log10 N, log10 W_r) as gold diamond + ±sigma_Wr error bar + callout
    if (totalPt && totalCalloutRect) {
      const { sx, sy } = totalPt;
      const isTotalHi = this.cogHover?.kind === 'total';
      ctx.save();

      // Vertical ±sigma_Wr error bar
      if (totalEwErrMa > 0) {
        const yErrTop = Math.max(plotY + 30, mapY(Math.log10(totalEwMa + totalEwErrMa)));
        const lowerEw = totalEwMa - totalEwErrMa;
        const yErrBot = Math.min(
          plotY + plotH - 8,
          mapY(Math.log10(Math.max(totalEwMa * 0.18, lowerEw))),
        );
        ctx.strokeStyle = pal.cogDiamondFill;
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.moveTo(sx, yErrTop);
        ctx.lineTo(sx, yErrBot);
        ctx.moveTo(sx - 4.5, yErrTop);
        ctx.lineTo(sx + 4.5, yErrTop);
        ctx.moveTo(sx - 4.5, yErrBot);
        ctx.lineTo(sx + 4.5, yErrBot);
        ctx.stroke();
      }

      // Soft ambient halo ring behind diamond
      ctx.strokeStyle = pal.cogDiamondFill;
      ctx.globalAlpha = isTotalHi ? 0.65 : 0.32;
      ctx.lineWidth = isTotalHi ? 2.5 : 1.6;
      ctx.beginPath();
      ctx.arc(sx, sy, isTotalHi ? 14.5 : 12.5, 0, Math.PI * 2);
      ctx.stroke();
      ctx.globalAlpha = 1.0;

      // Bold gold diamond marker
      const r = isTotalHi ? 10.5 : 9.0;
      ctx.fillStyle = pal.cogDiamondFill;
      ctx.strokeStyle = pal.cogDiamondStroke;
      ctx.lineWidth = 2.0;
      ctx.beginPath();
      ctx.moveTo(sx, sy - r);
      ctx.lineTo(sx + r, sy);
      ctx.lineTo(sx, sy + r);
      ctx.lineTo(sx - r, sy);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Leader line from diamond to nearest callout corner/edge
      const { x: bx, y: by, w: boxW, h: boxH, text: calloutText, padX } = totalCalloutRect;
      const anchorX = Math.max(bx, Math.min(bx + boxW, sx));
      const anchorY = Math.max(by, Math.min(by + boxH, sy));
      ctx.strokeStyle = pal.cogDiamondFill;
      ctx.lineWidth = 1.25;
      ctx.globalAlpha = 0.85;
      ctx.beginPath();
      ctx.moveTo(sx, sy);
      ctx.lineTo(anchorX, anchorY);
      ctx.stroke();
      ctx.globalAlpha = 1.0;

      ctx.font = `600 11.5px ${UI_MONO}`;
      ctx.fillStyle = pal.cogTooltipBg;
      ctx.strokeStyle = pal.accentBorder;
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.roundRect(bx, by, boxW, boxH, 6);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = pal.accentText;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(calloutText, bx + padX, by + boxH * 0.5 + 0.5);
      ctx.restore();
    }

    // 10. Draw compact bottom-right Legend (always curve-free)
    if (plotW >= 240 && plotH >= 145) {
      ctx.save();
      ctx.fillStyle = pal.isLight ? 'rgba(255,255,252,0.92)' : 'rgba(12,14,20,0.88)';
      ctx.strokeStyle = pal.borderHairline;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(legX, legY, legW, legH, 7);
      ctx.fill();
      ctx.stroke();

      let rowY = legY + 13;
      const swatchX = legX + 10;
      const textX = legX + 32;
      ctx.font = `500 11px ${UI_MONO}`;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';

      for (let ti = 0; ti < tracks.length; ti++) {
        const col = pal.cogTrackColors[ti % pal.cogTrackColors.length];
        ctx.strokeStyle = col;
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        ctx.moveTo(swatchX, rowY);
        ctx.lineTo(swatchX + 15, rowY);
        ctx.stroke();
        ctx.fillStyle = pal.textSecondary;
        ctx.fillText(`b = ${tracks[ti].bKms} km/s`, textX, rowY + 0.5);
        rowY += legRowH;
      }

      // Total diamond row
      const dCx = swatchX + 7.5;
      ctx.fillStyle = pal.cogDiamondFill;
      ctx.strokeStyle = pal.cogDiamondStroke;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(dCx, rowY - 5);
      ctx.lineTo(dCx + 5, rowY);
      ctx.lineTo(dCx, rowY + 5);
      ctx.lineTo(dCx - 5, rowY);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = pal.accentText;
      ctx.fillText('Total Sightline', textX, rowY + 0.5);
      rowY += legRowH;

      // Component circle row
      ctx.fillStyle = pal.compColors[0];
      ctx.strokeStyle = pal.panelBg;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.arc(dCx, rowY, 4.8, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = pal.textSecondary;
      ctx.fillText(`Voigt Comps (${compPts.length})`, textX, rowY + 0.5);
      ctx.restore();
    }

    // 11. Interactive hover highlight & clamped floating tooltip (never overflows plot edges!)
    if (!opts.forExport && this.cogHover) {
      const h = this.cogHover;
      ctx.save();

      if (h.kind === 'track') {
        const col = pal.cogTrackColors[h.trackIdx % pal.cogTrackColors.length];
        ctx.strokeStyle = pal.accentBorder;
        ctx.lineWidth = 1;
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(h.sx, plotY + 28);
        ctx.lineTo(h.sx, plotY + plotH);
        ctx.moveTo(plotX, h.sy);
        ctx.lineTo(plotX + plotW, h.sy);
        ctx.stroke();
        ctx.setLineDash([]);

        ctx.fillStyle = col;
        ctx.strokeStyle = pal.panelBg;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(h.sx, h.sy, 5.2, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }

      const fmtEw = (val: number) =>
        val >= 100 ? val.toFixed(1) : val >= 1 ? val.toFixed(2) : val.toFixed(3);

      let line1 = '';
      let line2 = '';
      let accentCol = pal.accentText;
      if (h.kind === 'comp') {
        const vSign = h.comp.vCenter >= 0 ? '+' : '';
        line1 = `Comp #${h.comp.index}  log10 N = ${h.comp.logN.toFixed(2)}  b = ${h.comp.bDoppler.toFixed(1)} km/s`;
        line2 = `W_r = ${fmtEw(h.comp.ewMa)} mÅ  v_cen = ${vSign}${h.comp.vCenter.toFixed(1)} km/s`;
        accentCol = h.comp.color;
      } else if (h.kind === 'total') {
        const errPart = h.total.ewErrMa > 0 ? ` ± ${fmtEw(h.total.ewErrMa)}` : '';
        const bPart = h.total.bEff > 0 ? `  b_eff = ${h.total.bEff.toFixed(1)} km/s` : '';
        line1 = `Total Sightline  log10 N = ${h.total.logN.toFixed(2)}${bPart}`;
        line2 = `W_r = ${fmtEw(h.total.ewMa)}${errPart} mÅ`;
        accentCol = pal.accentText;
      } else {
        line1 = `b = ${h.bKms} km/s  (${h.regime})`;
        line2 = `log10 N = ${h.logN.toFixed(2)}  W_r = ${fmtEw(h.ewMa)} mÅ`;
        accentCol = pal.cogTrackColors[h.trackIdx % pal.cogTrackColors.length];
      }

      ctx.font = `600 11.5px ${UI_MONO}`;
      const w1 = ctx.measureText(line1).width;
      ctx.font = `500 11.5px ${UI_MONO}`;
      const w2 = ctx.measureText(line2).width;
      const tipPadX = 10;
      const tipPadY = 7;
      const tipW = Math.min(plotW - 16, Math.ceil(Math.max(w1, w2)) + tipPadX * 2);
      const tipH = 38;

      const prefX = h.sx + 14 + tipW <= plotX + plotW - 8 ? h.sx + 14 : h.sx - tipW - 14;
      const tipX = Math.max(plotX + 8, Math.min(plotX + plotW - tipW - 8, prefX));
      const prefY = h.sy - tipH - 12 >= plotY + 32 ? h.sy - tipH - 12 : h.sy + 14;
      const tipY = Math.max(plotY + 32, Math.min(plotY + plotH - tipH - 8, prefY));

      ctx.fillStyle = pal.cogTooltipBg;
      ctx.strokeStyle = pal.borderStrong;
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.roundRect(tipX, tipY, tipW, tipH, 7);
      ctx.fill();
      ctx.stroke();

      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.font = `600 11.5px ${UI_MONO}`;
      ctx.fillStyle = accentCol;
      ctx.fillText(line1, tipX + tipPadX, tipY + tipPadY);

      ctx.font = `500 11.5px ${UI_MONO}`;
      ctx.fillStyle = pal.textPrimary;
      ctx.fillText(line2, tipX + tipPadX, tipY + tipPadY + 15);
      ctx.restore();
    }

    ctx.restore(); // end plot clip

    // 12. Left Y-axis ticks & title: log10 W_r [mÅ]
    ctx.font = `500 11.5px ${UI_MONO}`;
    ctx.fillStyle = pal.textMuted;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (const ty of yTicks) {
      const gy = mapY(ty);
      if (gy < plotY + 2 || gy > plotY + plotH - 2) continue;
      ctx.fillText(Number.isInteger(ty) ? ty.toFixed(0) : ty.toFixed(1), plotX - 8, gy);
    }

    ctx.save();
    ctx.translate(16, plotY + plotH / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.font = `500 12px ${UI_SANS}`;
    ctx.fillStyle = pal.textSecondary;
    drawMathText(ctx, 'log_10 W_r  [mÅ]', 0, 0, { align: 'center', baseline: 'middle' });
    ctx.restore();

    // Right Y-axis physical W_r reference labels on integer decades (0.1 mÅ, 1 mÅ, 10 mÅ, 100 mÅ, 1 Å, 10 Å)
    ctx.font = `500 10.5px ${UI_MONO}`;
    ctx.fillStyle = pal.textMuted;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    for (let dec = Math.ceil(yMin); dec <= Math.floor(yMax); dec++) {
      const gy = mapY(dec);
      if (gy < plotY + 6 || gy > plotY + plotH - 6) continue;
      const ewVal = Math.pow(10, dec);
      const physLbl =
        ewVal >= 1000
          ? `${(ewVal / 1000).toFixed(0)} Å`
          : ewVal >= 1
            ? `${ewVal.toFixed(0)} mÅ`
            : `${ewVal.toFixed(1)} mÅ`;
      ctx.fillText(physLbl, plotX + plotW + 7, gy);
    }

    // X-axis ticks & title: log10 N [cm^-2]
    ctx.font = `500 11.5px ${UI_MONO}`;
    ctx.fillStyle = pal.textMuted;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (const tx of xTicks) {
      const gx = mapX(tx);
      if (gx < plotX + 10 || gx > plotX + plotW - 10) continue;
      ctx.fillText(Number.isInteger(tx) ? tx.toFixed(0) : tx.toFixed(1), gx, plotY + plotH + 7);
    }

    ctx.font = `500 12px ${UI_SANS}`;
    ctx.fillStyle = pal.textSecondary;
    drawMathText(ctx, 'log_10 N  [cm^-2]', plotX + plotW / 2, plotY + plotH + 24, {
      align: 'center',
      baseline: 'top',
    });

    ctx.restore();

    return {
      w,
      h,
      plotX,
      plotY,
      plotW,
      plotH,
      xMin,
      xMax,
      yMin,
      yMax,
      linearEndLogN,
      dampStartLogN,
      totalPt,
      compPts,
    };
  }

  private renderFigure(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    opts: { forExport: boolean; omitHover?: boolean },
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
    const topHeaderH = opts.forExport ? 42 : 0;
    const footerH = opts.forExport ? 26 : 0;
    const pad = { top: 14 + topHeaderH, right: 20, bottom: 46 + footerH, left: 64 };
    const panelGap = isWaveAxis ? 24 : 12;
    const usableH = Math.max(120, h - pad.top - pad.bottom - panelGap);
    const topH = Math.round(usableH * 0.7);
    const botH = usableH - topH;
    const plotX = pad.left;
    const plotW = Math.max(120, w - pad.left - pad.right);
    const topY = pad.top;
    const botY = topY + topH + panelGap;

    const fMin = -0.08;
    const fMax = 1.24;
    const lineBandH = this.lineOverlayEnabled ? 42 : 0;
    const fluxTopY = topY + lineBandH;
    const fluxH = Math.max(80, topH - lineBandH);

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
    const mapF = (flux: number) => fluxTopY + (1 - (flux - fMin) / (fMax - fMin)) * fluxH;
    const mapR = (res: number) => botY + (1 - (res + rLim) / (2 * rLim)) * botH;

    const projectedLines = this.lineOverlayEnabled
      ? projectPresetLinesInWindow(this.lineOverlayPresetId, {
          activeIonLambda0A: lam0A,
          zSys: this.getHostRedshift(),
          zList: this.lineOverlayZList,
          dvKms: this.lineOverlayScrubDvKms,
          vMin,
          vMax,
        })
      : [];
    if (
      this.lineOverlayEnabled &&
      !opts.forExport &&
      this.lineOverlayCountInWindow !== projectedLines.length
    ) {
      this.lineOverlayCountInWindow = projectedLines.length;
      this.syncLineOverlayControls();
    }

    // Clear full canvas
    ctx.save();
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = pal.canvasBg;
    ctx.fillRect(0, 0, w, h);

    // Optional publication header/footer when exporting 2x Retina PNG
    if (opts.forExport) {
      const waveStr = spec.wavelengthA >= 100 ? spec.wavelengthA.toFixed(2) : spec.wavelengthA.toFixed(3);
      const cleanSource = (context.sourceLabel || '').replace(/\s*[\u00b7\u2022]\s*/g, ' / ');
      ctx.fillStyle = pal.bandColor[spec.band];
      ctx.beginPath();
      ctx.arc(plotX + 5, 22, 4, 0, Math.PI * 2);
      ctx.fill();

      ctx.font = `600 14px ${UI_SANS}`;
      ctx.fillStyle = pal.textPrimary;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(`${spec.label}  (λ ${waveStr} Å, ${spec.band})`, plotX + 15, 22);

      ctx.font = `500 12px ${UI_MONO}`;
      ctx.fillStyle = pal.textSecondary;
      ctx.textAlign = 'right';
      ctx.fillText(
        `${state.activeObject.name}   ${this.formatImpactForContext()}   R=${this.activeR.toLocaleString()}   S/N=${state.spectraControls.snr}`,
        plotX + plotW,
        22,
      );

      ctx.font = `500 11.5px ${UI_MONO}`;
      ctx.fillStyle = pal.textMuted;
      ctx.textAlign = 'left';
      const kinSummary = this.activeKinematics
        ? `   dv90 = ${this.activeKinematics.dv90Kms.toFixed(1)} km/s   log N_AOD ${this.activeKinematics.saturated ? '>' : '='} ${this.activeKinematics.logNAod.toFixed(2)}`
        : '';
      drawMathText(
        ctx,
        `log₁₀ N = ${this.activeLogNTotal.toFixed(2)} cm⁻²   EW = ${this.activeEwMilliA.toFixed(1)} mÅ${kinSummary}   χ²_{ν} = ${this.globalChi2Red.toFixed(2)}`,
        plotX,
        h - 11,
        { align: 'left', color: pal.textMuted },
      );
      ctx.textAlign = 'right';
      ctx.fillText(`HaloSight — ${cleanSource}`, plotX + plotW, h - 11);
    }

    // X-axis tick positions (shared by both flux and residual panels) in active velocity frame
    const vf = this.getVelocityFrameInfo();
    const safeVfScale = Number.isFinite(vf.scale) && vf.scale > 0 ? vf.scale : 1;
    const xTicks: Array<{ vel: number; label: string }> = [];
    if (isWaveAxis) {
      const lamMin = velocityToRestWavelength(vMin, lam0A) * safeVfScale;
      const lamMax = velocityToRestWavelength(vMax, lam0A) * safeVfScale;
      if (Number.isFinite(lamMin) && Number.isFinite(lamMax) && lamMax > lamMin) {
        const { step, decimals } = chooseNiceWaveStep(
          lamMax - lamMin,
          Math.max(4, Math.floor(plotW / 118)),
        );
        if (Number.isFinite(step) && step > 0) {
          const firstLam = Math.ceil(lamMin / step) * step;
          for (let lam = firstLam; lam <= lamMax + step * 1e-6 && xTicks.length < 64; lam += step) {
            const rounded = Math.round(lam / step) * step;
            const vel = restWavelengthToVelocity(rounded / safeVfScale, lam0A);
            xTicks.push({ vel, label: `${rounded.toFixed(decimals)} Å` });
          }
        }
      }
    } else {
      const vMinDisp = vMin * safeVfScale;
      const vMaxDisp = vMax * safeVfScale;
      if (Number.isFinite(vMinDisp) && Number.isFinite(vMaxDisp) && vMaxDisp > vMinDisp) {
        const tickStep = chooseNiceStep(vMaxDisp - vMinDisp, Math.max(4, Math.floor(plotW / 95)));
        if (Number.isFinite(tickStep) && tickStep > 0) {
          const firstTick = Math.ceil(vMinDisp / tickStep) * tickStep;
          for (let tv = firstTick; tv <= vMaxDisp + 1e-6 && xTicks.length < 64; tv += tickStep) {
            const rounded = Math.round(tv * 100) / 100;
            xTicks.push({
              vel: rounded / safeVfScale,
              label: rounded > 0 ? `+${rounded}` : String(rounded),
            });
          }
        }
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
      ctx.moveTo(gx, fluxTopY);
      ctx.lineTo(gx, topY + topH);
    }
    ctx.stroke();

    // Specviz-style vertical rest-frame line-list tick lines (behind flux curves)
    if (this.lineOverlayEnabled && projectedLines.length > 0) {
      ctx.save();
      for (const tick of projectedLines) {
        const tx = Math.round(mapX(tick.vRelKms)) + 0.5;
        if (tx < plotX || tx > plotX + plotW) continue;
        ctx.strokeStyle = tick.isActiveIonMatch ? pal.lineTickActiveStroke : pal.lineTickStroke;
        ctx.lineWidth = tick.isActiveIonMatch ? 1.5 : 1.15;
        ctx.setLineDash(tick.isActiveIonMatch ? [] : [4, 3]);
        ctx.beginPath();
        ctx.moveTo(tx, fluxTopY);
        ctx.lineTo(tx, topY + topH);
        ctx.stroke();
      }
      ctx.setLineDash([]);
      ctx.restore();
    }

    // Prochaska & Wolfe (1997) Δv_90 [v05, v95] shaded interval + vertical dashed markers
    if (this.activeKinematics && this.activeKinematics.dv90Kms > 0.5) {
      const x05 = mapX(this.activeKinematics.v05Kms);
      const x95 = mapX(this.activeKinematics.v95Kms);
      const rx0 = Math.max(plotX, Math.min(x05, x95));
      const rx1 = Math.min(plotX + plotW, Math.max(x05, x95));
      if (rx1 > rx0) {
        ctx.save();
        ctx.fillStyle = pal.dv90Fill;
        ctx.fillRect(rx0, fluxTopY, rx1 - rx0, fluxH);

        ctx.strokeStyle = pal.dv90Stroke;
        ctx.lineWidth = 1.2;
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        if (x05 >= plotX && x05 <= plotX + plotW) {
          const mx = Math.round(x05) + 0.5;
          ctx.moveTo(mx, fluxTopY);
          ctx.lineTo(mx, fluxTopY + fluxH);
        }
        if (x95 >= plotX && x95 <= plotX + plotW) {
          const mx = Math.round(x95) + 0.5;
          ctx.moveTo(mx, fluxTopY);
          ctx.lineTo(mx, fluxTopY + fluxH);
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
      ctx.moveTo(xZero, fluxTopY);
      ctx.lineTo(xZero, fluxTopY + fluxH);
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
      const obsArr =
        this.continuumFit &&
        (this.continuumShowNormalized || this.continuumApplied) &&
        this.continuumFit.normalizedFlux.length === n
          ? this.continuumFit.normalizedFlux
          : spec.noisy;
      const ysObs = new Float64Array(n);
      for (let i = 0; i < n; i++) ysObs[i] = mapF(obsArr[i]);
      ctx.strokeStyle = pal.obsStepStroke;
      ctx.lineWidth = 1.25;
      drawStepsMid(ctx, xs, ysObs, n, plotX - 4, plotX + plotW + 4);
    }

    // 3b) Specviz-style Legendre continuum C(v), +-1-sigma_C band, and anchor windows
    if (this.continuumFit && (this.continuumMode || this.continuumApplied)) {
      drawContinuumOverlay(ctx, {
        vGrid: v,
        fit: this.continuumFit,
        windows: this.continuumWindows,
        showNormalized: this.continuumShowNormalized || this.continuumApplied,
        isLight: pal.isLight,
        plotX,
        plotW,
        topY: fluxTopY,
        topH: fluxH,
        vToX: mapX,
        fToY: mapF,
      });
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
          const yTickTop = mapF(1.135);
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
            yBase: yTickTop - 2,
          });
        }
        ctx.restore();
      }

      // De-overlap adjacent component tick labels horizontally so close doublets stay legible
      if (tickLabels.length > 0) {
        tickLabels.sort((a, b) => a.x - b.x);
        const minGap = 13;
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
          const lx = Math.max(plotX + 8, Math.min(plotX + plotW - 8, lbl.x));
          ctx.font = `${lbl.bold ? '700' : '600'} 11.5px ${UI_MONO}`;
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

    // 6) Multi-instrument Gaussian LSF comparison overlay (Okabe-Ito CVD-safe dashed cyan/teal)
    if (this.compareLsfStats && this.compareLsfFlux.length === n) {
      ctx.save();
      ctx.strokeStyle = pal.lsfCompareStroke;
      ctx.lineWidth = 2.05;
      ctx.lineJoin = 'round';
      ctx.setLineDash([7, 4]);
      ctx.beginPath();
      let started = false;
      for (let i = 0; i < n; i++) {
        if (v[i] < vMin - 20 || v[i] > vMax + 20) continue;
        const py = mapF(this.compareLsfFlux[i]);
        if (!started) {
          ctx.moveTo(xs[i], py);
          started = true;
        } else {
          ctx.lineTo(xs[i], py);
        }
      }
      if (started) ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();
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
        ctx.fillRect(rx0, fluxTopY, rx1 - rx0, fluxH);

        ctx.strokeStyle = pal.caliperStroke;
        ctx.lineWidth = 1.75;
        const drawHandle = (hx: number) => {
          if (hx < plotX - 1 || hx > plotX + plotW + 1) return;
          const sx = Math.round(hx) + 0.5;
          ctx.beginPath();
          ctx.moveTo(sx, fluxTopY);
          ctx.lineTo(sx, fluxTopY + fluxH);
          ctx.stroke();

          const hw = 6;
          const hh = 24;
          const hy = fluxTopY + Math.round(fluxH * 0.44 - hh * 0.5);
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
        ctx.font = `600 10.5px ${UI_SANS}`;
        const pillW = Math.ceil(ctx.measureText(lbl).width) + 12;
        const pillH = 18;
        if (rx1 - rx0 >= 44) {
          const px = Math.max(
            plotX + 6,
            Math.min(plotX + plotW - pillW - 6, (rx0 + rx1) * 0.5 - pillW * 0.5),
          );
          const py = this.hoverVel !== null && !opts.forExport ? fluxTopY + 34 : fluxTopY + 7;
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
      !opts.omitHover &&
      this.dragMode === 'zoom' &&
      this.dragStartX !== null &&
      this.dragCurX !== null
    ) {
      const bx0 = Math.min(this.dragStartX, this.dragCurX);
      const bx1 = Math.max(this.dragStartX, this.dragCurX);
      ctx.fillStyle = pal.zoomBrushFill;
      ctx.fillRect(bx0, fluxTopY, bx1 - bx0, fluxH);
      ctx.strokeStyle = pal.zoomBrushStroke;
      ctx.lineWidth = 1;
      ctx.strokeRect(bx0 + 0.5, fluxTopY, Math.max(1, bx1 - bx0 - 1), fluxH);
    }

    // Crosshair on top panel
    if (!opts.forExport && !opts.omitHover && this.hoverVel !== null && this.hoverVel >= vMin && this.hoverVel <= vMax) {
      const hx = mapX(this.hoverVel);
      const frac = (this.hoverVel - v[0]) / Math.max(1e-6, v[n - 1] - v[0]);
      const pix = Math.max(0, Math.min(n - 1, Math.round(frac * (n - 1))));
      const fMod = this.activeModelFlux[pix] ?? 1;
      const hy = mapF(fMod);

      ctx.strokeStyle = pal.accentBorder;
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(hx, fluxTopY);
      ctx.lineTo(hx, fluxTopY + fluxH);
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

    // Subtle inline legend inside bottom-left of top panel
    ctx.save();
    const hasCmpOverlay = Boolean(this.compareLsfStats && this.compareLsfFlux.length === n);
    const legItems: Array<{ label: string; color: string; dashed?: boolean; thick?: boolean }> = [];
    if (this.showObs) {
      legItems.push({ label: hasCmpOverlay ? 'Obs' : 'Obs (steps-mid)', color: pal.obsStepStroke });
    }
    if (this.showModel) {
      legItems.push({
        label: hasCmpOverlay ? 'Voigt' : 'Composite Voigt',
        color: pal.modelStroke,
        thick: true,
      });
    }
    if (hasCmpOverlay && this.compareLsfStats) {
      const fwhmStr = formatFwhmKms(this.compareLsfStats.fwhmKms);
      legItems.push({
        label: `${this.compareLsfStats.preset.shortLabel} (FWHM ${fwhmStr} km/s)`,
        color: pal.lsfCompareStroke,
        dashed: true,
        thick: true,
      });
    }
    if (this.showComponents && this.decomposed.length > 0) {
      legItems.push({
        label: hasCmpOverlay ? `Comps (${this.decomposed.length})` : `Components (${this.decomposed.length})`,
        color: pal.compColors[0],
        dashed: true,
      });
    }
    if (this.showIntrinsic) legItems.push({ label: 'Intrinsic', color: pal.intrinsicStroke });
    if (this.activeKinematics && this.activeKinematics.dv90Kms > 0.5) {
      legItems.push({ label: 'Δv₉₀', color: pal.dv90Stroke, dashed: true });
    }

    if (legItems.length > 0) {
      ctx.font = `500 11.5px ${UI_SANS}`;
      const padX = 9;
      const itemGap = 13;
      const swatchSpan = 18;
      let totalW = padX * 2;
      for (let i = 0; i < legItems.length; i++) {
        totalW += swatchSpan + ctx.measureText(legItems[i].label).width;
        if (i < legItems.length - 1) totalW += itemGap;
      }
      const boxW = Math.min(plotW - 16, Math.ceil(totalW));
      const lx = plotX + 8;
      const ly = topY + topH - 27;
      const boxH = 21;
      ctx.fillStyle = pal.isLight ? 'rgba(255,255,255,0.88)' : 'rgba(12,14,20,0.84)';
      ctx.strokeStyle = pal.borderHairline;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(lx, ly, boxW, boxH, 5);
      ctx.fill();
      ctx.stroke();

      // Companion Δv_90 badge on bottom-right, aligned with legend so it never collides with top component ticks
      if (this.activeKinematics && this.activeKinematics.dv90Kms > 0.5) {
        const dvTag = `Δv₉₀ = ${this.activeKinematics.dv90Kms.toFixed(0)} km/s`;
        ctx.font = `600 11.5px ${UI_MONO}`;
        const dvW = Math.ceil(ctx.measureText(dvTag).width) + 16;
        const dvX = plotX + plotW - dvW - 8;
        if (dvX > lx + boxW + 8) {
          ctx.fillStyle = pal.isLight ? 'rgba(255,255,255,0.92)' : 'rgba(12,14,20,0.88)';
          ctx.strokeStyle = pal.dv90Stroke;
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.roundRect(dvX, ly, dvW, boxH, 5);
          ctx.fill();
          ctx.stroke();

          ctx.fillStyle = pal.dv90Text;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(dvTag, dvX + dvW * 0.5, ly + boxH * 0.5);
        }
        ctx.font = `500 11.5px ${UI_SANS}`;
      }

      let cx = lx + padX;
      const cy = ly + boxH * 0.5;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      for (const item of legItems) {
        const tw = ctx.measureText(item.label).width;
        if (cx + swatchSpan + tw > lx + boxW - padX + 1) break;
        ctx.strokeStyle = item.color;
        ctx.lineWidth = item.thick ? 2.2 : 1.4;
        ctx.setLineDash(item.dashed ? [4, 2.5] : []);
        ctx.beginPath();
        ctx.moveTo(cx, cy);
        ctx.lineTo(cx + 13, cy);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = pal.textSecondary;
        ctx.fillText(item.label, cx + swatchSpan, cy + 0.5);
        cx += swatchSpan + tw + itemGap;
      }
    }
    ctx.restore();

    // Specviz-style dedicated top line-list annotation strip (collision-avoided 2-row pills)
    if (this.lineOverlayEnabled) {
      ctx.save();
      ctx.fillStyle = pal.isLight ? 'rgba(239, 246, 255, 0.72)' : 'rgba(12, 18, 30, 0.76)';
      ctx.fillRect(plotX, topY, plotW, lineBandH);
      ctx.strokeStyle = pal.borderHairline;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(plotX, Math.round(fluxTopY) + 0.5);
      ctx.lineTo(plotX + plotW, Math.round(fluxTopY) + 0.5);
      ctx.stroke();

      if (projectedLines.length === 0) {
        const preset = getLineListPreset(this.lineOverlayPresetId);
        ctx.font = `500 10.5px ${UI_MONO}`;
        ctx.fillStyle = pal.textMuted;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(
          `No ${preset.shortLabel} transitions in [${Math.round(vMin)}, ${Math.round(vMax)}] km/s`,
          plotX + plotW * 0.5,
          topY + lineBandH * 0.5,
        );
      } else {
        ctx.font = `600 10px ${UI_MONO}`;
        const layoutItems = projectedLines.map((tick) => {
          const textW = Math.ceil(ctx.measureText(tick.entry.shortLabel).width);
          return {
            id: tick.entry.id,
            label: tick.entry.shortLabel,
            tickX: mapX(tick.vRelKms),
            widthPx: textW + 10,
            priority: tick.isActiveIonMatch ? (1 as const) : tick.entry.priority,
            tick,
          };
        });

        const positioned = layoutLineTickLabels(layoutItems, plotX, plotW, {
          maxRows: 2,
          minGapPx: 6,
          edgePadPx: 4,
        });

        const pillH = 16;
        const rowY = [topY + 4, topY + 22];

        for (const p of positioned) {
          const tx = Math.round(p.item.tickX) + 0.5;
          if (tx < plotX || tx > plotX + plotW) continue;
          const isMatch = p.item.tick.isActiveIonMatch;
          const py = rowY[p.row] ?? rowY[0];

          // Short tick stem down to fluxTopY
          ctx.strokeStyle = isMatch ? pal.lineLabelActiveBorder : pal.lineLabelBorder;
          ctx.lineWidth = isMatch ? 1.5 : 1.0;
          ctx.beginPath();
          ctx.moveTo(tx, p.visible ? py + pillH : fluxTopY - 6);
          ctx.lineTo(tx, fluxTopY);
          ctx.stroke();

          if (!p.visible) continue;

          const pw = p.item.widthPx;
          const px = p.labelX - pw * 0.5;
          ctx.fillStyle = pal.lineLabelBg;
          ctx.strokeStyle = isMatch ? pal.lineLabelActiveBorder : pal.lineLabelBorder;
          ctx.lineWidth = isMatch ? 1.4 : 1.0;
          ctx.beginPath();
          ctx.roundRect(px, py, pw, pillH, 4);
          ctx.fill();
          ctx.stroke();

          ctx.fillStyle = pal.lineLabelText;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(p.item.label, p.labelX, py + pillH * 0.5 + 0.5);
        }
      }
      ctx.restore();
    }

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

    // Subtle vertical line-list guides in residual panel to spot blend residuals
    if (this.lineOverlayEnabled && projectedLines.length > 0) {
      ctx.save();
      for (const tick of projectedLines) {
        const tx = Math.round(mapX(tick.vRelKms)) + 0.5;
        if (tx < plotX || tx > plotX + plotW) continue;
        ctx.strokeStyle = tick.isActiveIonMatch ? pal.lineTickActiveStroke : pal.lineTickStroke;
        ctx.lineWidth = tick.isActiveIonMatch ? 1.25 : 1.0;
        ctx.setLineDash(tick.isActiveIonMatch ? [] : [3, 3]);
        ctx.beginPath();
        ctx.moveTo(tx, botY);
        ctx.lineTo(tx, botY + botH);
        ctx.stroke();
      }
      ctx.setLineDash([]);
      ctx.restore();
    }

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

    // Inline right-edge ±1σ / ±3σ tags
    ctx.font = `600 11.5px ${UI_MONO}`;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = pal.band3Stroke;
    ctx.fillText('+3σ', plotX + plotW - 6, yP3 + 9);
    ctx.fillText('−3σ', plotX + plotW - 6, yM3 - 9);
    ctx.fillStyle = pal.band1Stroke;
    ctx.fillText('+1σ', plotX + plotW - 6, yP1 + 7);
    ctx.fillText('−1σ', plotX + plotW - 6, yM1 - 7);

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
      !opts.omitHover &&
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
    if (!opts.forExport && !opts.omitHover && this.hoverVel !== null && this.hoverVel >= vMin && this.hoverVel <= vMax) {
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
    ctx.font = `500 11.5px ${UI_MONO}`;
    ctx.fillStyle = pal.textMuted;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (const ft of fTicks) {
      ctx.fillText(ft.toFixed(2), plotX - 8, mapF(ft));
    }

    // Top Y-axis label
    ctx.save();
    ctx.translate(16, topY + topH / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.font = `500 12px ${UI_SANS}`;
    ctx.fillStyle = pal.textSecondary;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('Normalized Flux', 0, 0);
    ctx.restore();

    // Bottom Y-axis ticks & label
    ctx.font = `500 11.5px ${UI_MONO}`;
    ctx.fillStyle = pal.textMuted;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    ctx.fillText('+3', plotX - 8, yP3);
    ctx.fillText('0', plotX - 8, yZeroR);
    ctx.fillText('−3', plotX - 8, yM3);

    ctx.save();
    ctx.translate(16, botY + botH / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.font = `500 12px ${UI_SANS}`;
    ctx.fillStyle = pal.textSecondary;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('(O − C) / σ', 0, 0);
    ctx.restore();

    // X-axis ticks & title (velocity or rest-frame wavelength on both flux and residual panels)
    ctx.font = `500 11.5px ${UI_MONO}`;
    ctx.fillStyle = pal.textMuted;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    const edgeMargin = isWaveAxis ? 34 : 10;
    for (const tk of xTicks) {
      const tx = mapX(tk.vel);
      if (tx < plotX + edgeMargin || tx > plotX + plotW - edgeMargin) continue;
      if (isWaveAxis) {
        ctx.fillText(tk.label, tx, topY + topH + 5);
      }
      ctx.fillText(tk.label, tx, botY + botH + 7);
    }

    ctx.font = `500 12px ${UI_SANS}`;
    ctx.fillStyle = pal.textSecondary;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillText(
      isWaveAxis
        ? vf.isObsFrame
          ? 'Observed Wavelength λ_obs [Å]'
          : 'Rest Wavelength λ_rest [Å]'
        : vf.isObsFrame
          ? 'Observed Velocity v_obs [km/s]'
          : 'Velocity [km/s]',
      plotX + plotW / 2,
      botY + botH + 24,
    );

    ctx.restore();

    if (!opts.forExport) {
      this.voigtOverlayGeom = { fluxTopY, fluxH, fMin, fMax, rLim };
    }
    return { w, h, plotX, plotW, topY, topH, botY, botH, vMin, vMax, fMin, fMax, rLim };
  }

  private exportPng(): void {
    if (this.destroyed || !this.context || !document.body) return;
    const logicalW = 960;
    const logicalH = 580;
    const dpr = 2; // 2x Retina publication export (1920x1160 px)
    const offscreen = document.createElement('canvas');
    offscreen.width = logicalW * dpr;
    offscreen.height = logicalH * dpr;
    const offCtx = offscreen.getContext('2d');
    if (!offCtx) return;

    let a: HTMLAnchorElement | null = null;
    try {
      offCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
      if (this.viewMode === 'cog') {
        this.renderCogFigure(offCtx, logicalW, logicalH, { forExport: true });
      } else if (this.viewMode === 'thermal') {
        this.renderThermalFigure(offCtx, logicalW, logicalH, { forExport: true });
      } else {
        this.renderFigure(offCtx, logicalW, logicalH, { forExport: true });
      }
      if (typeof offscreen.toDataURL !== 'function') return;
      const url = offscreen.toDataURL('image/png');
      if (typeof url !== 'string' || !url) return;

      const safeObj = this.context.state.activeObject.id.replace(/[^a-zA-Z0-9_-]/g, '_');
      const safeIon = this.context.spec.ionId.replace(/[^a-zA-Z0-9_-]/g, '_');
      const suffix =
        this.viewMode === 'cog'
          ? 'cog'
          : this.viewMode === 'thermal'
            ? 'thermal_decomp'
            : 'voigt';
      a = document.createElement('a');
      a.href = url;
      a.download = `halosight_${safeObj}_${safeIon}_${suffix}_2x.png`;
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
    } catch {
      // Ignore export errors in headless/tainted canvas environments
    } finally {
      a?.remove();
    }
  }

  private scheduleRevokeUrl(url: string, delayMs: number): void {
    const timer = window.setTimeout(() => {
      this.revokeTimers.delete(timer);
      try {
        URL.revokeObjectURL(url);
      } catch {
        // Ignore revocation errors in torn-down environments
      }
    }, delayMs);
    this.revokeTimers.set(timer, url);
  }

  private exportCsv(): void {
    if (this.destroyed || !this.context || !document.body) return;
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
      'b_turb_kms',
      'estimator',
      ...compHeaders,
    ].join(',');

    const rows: string[] = [header];
    const sig = Math.max(0.005, finiteOr(this.activeSigma, 0.04));
    for (let i = 0; i < n; i++) {
      const vel = finiteOr(spec.velocity[i], 0);
      const fInt = finiteOr(spec.intrinsic[i], 1);
      const fObs = finiteOr(spec.noisy[i], fInt);
      const fMod = finiteOr(this.activeModelFlux[i], 1);
      const diff = fObs - fMod;
      const rNorm = finiteOr(this.residualsNorm[i], diff / sig);
      const tau = Math.max(0, -Math.log(Math.max(1e-4, Math.min(1, fMod))));
      const compVals = this.decomposed.map((c) => finiteOr(c.flux[i], 1).toFixed(5));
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
          spec.bTurbKms ?? '',
          spec.estimator ?? '',
          ...compVals,
        ].join(','),
      );
    }

    if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') return;
    const blob = new Blob([rows.join('\n')], { type: 'text/csv;charset=utf-8;' });
    let url: string | null = null;
    let a: HTMLAnchorElement | null = null;
    try {
      url = URL.createObjectURL(blob);
      a = document.createElement('a');
      const safeObj = state.activeObject.id.replace(/[^a-zA-Z0-9_-]/g, '_');
      const safeIon = spec.ionId.replace(/[^a-zA-Z0-9_-]/g, '_');
      a.href = url;
      a.download = `halosight_${safeObj}_${safeIon}_voigt.csv`;
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
    } catch {
      // Ignore download errors in headless environments
    } finally {
      a?.remove();
      if (url) this.scheduleRevokeUrl(url, 1000);
    }
  }

  private async exportServerSpectrum(format: 'fits' | 'ascii'): Promise<void> {
    if (this.destroyed || !this.context) return;
    const { spec, state } = this.context;
    const n = spec.velocity.length;
    if (n < 2) return;

    const btn = format === 'fits' ? this.exportFitsBtn : this.exportAsciiBtn;
    const idleLabel = format === 'fits' ? 'FITS' : 'ASCII';
    btn.disabled = true;
    btn.classList.add('ion-zoom-btn-busy');
    this.beginAsyncTask('export', `Exporting ${idleLabel} spectrum…`);

    try {
      const obsState = getObservatoryState();
      const redshiftRaw =
        obsState.zObs > 0 ? obsState.zObs : state.activeObject.redshift || 0;
      const redshift = finiteOr(redshiftRaw, 0);
      const sig = Math.max(0.005, finiteOr(this.activeSigma, 0.04));
      const fluxArr = new Float64Array(n);
      const errArr = new Float64Array(n);
      const tauArr = new Float64Array(n);

      for (let i = 0; i < n; i++) {
        const fObs = state.spectraControls.showNoise
          ? finiteOr(spec.noisy[i], finiteOr(spec.intrinsic[i], 1))
          : finiteOr(spec.intrinsic[i], 1);
        const fMod = finiteOr(this.activeModelFlux[i], fObs);
        fluxArr[i] = fObs;
        errArr[i] = sig;
        tauArr[i] = Math.max(0, -Math.log(Math.max(1e-4, Math.min(1, fMod))));
      }

      const { blob, filename } = await exportSpectrumFile({
        format,
        object: state.activeObject.id,
        ion: spec.label || spec.ionId,
        lambda_rest_a: finiteOr(spec.wavelengthA, 1215.67),
        redshift,
        resolving_power: finiteOr(this.activeR, 18000),
        snr: finiteOr(state.spectraControls.snr, 25),
        b_turb_kms: spec.bTurbKms,
        estimator: spec.estimator,
        cold_phase: spec.coldPhase,
        vel_kms: spec.velocity,
        flux: fluxArr,
        error: errArr,
        tau: tauArr,
      });
      if (this.destroyed) return;

      if (document.body && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
        const url = URL.createObjectURL(blob);
        let a: HTMLAnchorElement | null = null;
        try {
          a = document.createElement('a');
          a.href = url;
          a.download = filename;
          a.style.display = 'none';
          document.body.appendChild(a);
          a.click();
        } finally {
          a?.remove();
          this.scheduleRevokeUrl(url, 1200);
        }
      }

      if (!this.destroyed && this.openState) {
        this.setTempButtonLabel(btn, `${idleLabel} ✓`, idleLabel, 1400, false);
      }
    } catch {
      if (!this.destroyed && this.openState) {
        this.setTempButtonLabel(btn, `${idleLabel} !`, idleLabel, 1600, false);
      }
    } finally {
      if (!this.destroyed) {
        btn.disabled = false;
        btn.classList.remove('ion-zoom-btn-busy');
        this.endAsyncTask('export');
      }
    }
  }

  destroy(): void {
    this.dispose();
  }
}
