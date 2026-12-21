/**
 * Specviz-style Local Legendre Continuum Normalization & Sembach & Savage (1992)
 * Continuum-Placement Error Propagation Helper.
 *
 * Implements:
 *   - Weighted orthonormal Legendre polynomial continuum fitting (degree 0..=4)
 *     with iterative sigma-clipping and exact covariance uncertainty
 *     sigma_C(v) = sqrt(p(u)^T Sigma p(u)).
 *   - Exact Sembach & Savage (1992, ApJS, 83, 147, Eq. 6-8) coherent continuum
 *     error propagation into rest-frame equivalent width W_r and apparent optical
 *     depth column density log10 N_AOD, combined in quadrature with photon noise.
 *   - Automatic continuum sideband window detection and Canvas2D overlay drawing.
 */

import { AOD_CONST, C_KMS, type KinematicsResult } from './kinematics';

export type ContinuumWindow = [number, number];

export interface ContinuumFitResult {
  degree: number;
  coeffs: number[];
  continuumCurve: Float64Array;
  continuumErr: Float64Array;
  continuumRelErr: Float64Array;
  normalizedFlux: Float64Array;
  normalizedErr: Float64Array;
  reducedChi2: number;
  nAnchorPixels: number;
  nClippedPixels: number;
  iterations: number;
  usedMask: Uint8Array;
}

export interface SembachSavageKinematics extends KinematicsResult {
  /** 1-sigma statistical (photon-noise) equivalent width error [mÅ]. */
  ewErrStatMa: number;
  /** 1-sigma Sembach & Savage (1992) continuum-placement EW error [mÅ]. */
  ewErrContMa: number;
  /** Total 1-sigma uncertainty on log10 N_AOD [dex] (stat + cont in quadrature). */
  logNAodErr: number;
  /** 1-sigma statistical (photon-noise) uncertainty on log10 N_AOD [dex]. */
  logNAodErrStat: number;
  /** 1-sigma Sembach & Savage (1992) continuum-placement uncertainty on log10 N_AOD [dex]. */
  logNAodErrCont: number;
}

const FLUX_TAU_FLOOR = 1e-4;
const AOD_ERR_FLUX_FLOOR = 0.005;
const MAX_LOG_N_AOD_ERR_DEX = 2.0;
const SATURATION_FLUX_THRESHOLD = 0.05;
const LN10 = Math.LN10;

/**
 * Resolve per-pixel 1-sigma flux uncertainty array for Legendre continuum fitting:
 * uses `specFluxErr` when length matches `n` (replacing non-finite/non-positive entries
 * with `1 / pixelSnr`), otherwise fills uniformly with `1 / pixelSnr`.
 */
export function resolveContinuumFluxErr(
  n: number,
  specFluxErr: ArrayLike<number> | undefined | null,
  pixelSnrVal: number,
): Float64Array {
  const len = Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
  const rawFallback = Number.isFinite(pixelSnrVal) && pixelSnrVal > 0 ? 1.0 / pixelSnrVal : NaN;
  const fallbackSigma = Number.isFinite(rawFallback) && rawFallback > 0 ? rawFallback : 1.0 / 25;
  const out = new Float64Array(len);
  const hasSpecErr = Boolean(specFluxErr && specFluxErr.length === len);
  for (let i = 0; i < len; i++) {
    const e = hasSpecErr ? Number(specFluxErr![i]) : NaN;
    out[i] = Number.isFinite(e) && e > 0 ? e : fallbackSigma;
  }
  return out;
}

function evalOrthonormalLegendre(u: number, degree: number, out: Float64Array): void {
  out[0] = Math.SQRT1_2; // sqrt(0.5) * P_0(u)
  if (degree >= 1) {
    out[1] = Math.sqrt(1.5) * u;
  }
  if (degree >= 2) {
    out[2] = Math.sqrt(2.5) * 0.5 * (3 * u * u - 1);
  }
  if (degree >= 3) {
    const u2 = u * u;
    out[3] = Math.sqrt(3.5) * 0.5 * u * (5 * u2 - 3);
  }
  if (degree >= 4) {
    const u2 = u * u;
    out[4] = Math.sqrt(4.5) * 0.125 * (35 * u2 * u2 - 30 * u2 + 3);
  }
}

function medianSorted(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[mid] : 0.5 * (sorted[mid - 1] + sorted[mid]);
}

function solveAndInvertSpd(
  aIn: Float64Array,
  bIn: Float64Array,
  m: number,
): { coeffs: Float64Array; inv: Float64Array } | null {
  if (m <= 0 || m > 5) return null;
  const mat = new Float64Array(25);
  const inv = new Float64Array(25);
  const rhs = new Float64Array(5);

  let diagScale = 0;
  for (let i = 0; i < m; i++) {
    diagScale = Math.max(diagScale, Math.abs(aIn[i * 5 + i]));
    for (let j = 0; j < m; j++) {
      const aij = aIn[i * 5 + j];
      if (!Number.isFinite(aij)) return null;
      mat[i * 5 + j] = aij;
    }
    inv[i * 5 + i] = 1.0;
    if (!Number.isFinite(bIn[i])) return null;
    rhs[i] = bIn[i];
  }
  if (!Number.isFinite(diagScale) || diagScale <= 0) return null;

  const pivotFloor = 1e-14 * diagScale;
  for (let col = 0; col < m; col++) {
    let pivRow = col;
    let pivVal = Math.abs(mat[col * 5 + col]);
    for (let r = col + 1; r < m; r++) {
      const v = Math.abs(mat[r * 5 + col]);
      if (v > pivVal) {
        pivVal = v;
        pivRow = r;
      }
    }
    if (!Number.isFinite(pivVal) || pivVal <= pivotFloor) return null;

    if (pivRow !== col) {
      for (let j = 0; j < m; j++) {
        const tmpM = mat[col * 5 + j];
        mat[col * 5 + j] = mat[pivRow * 5 + j];
        mat[pivRow * 5 + j] = tmpM;

        const tmpI = inv[col * 5 + j];
        inv[col * 5 + j] = inv[pivRow * 5 + j];
        inv[pivRow * 5 + j] = tmpI;
      }
      const tmpR = rhs[col];
      rhs[col] = rhs[pivRow];
      rhs[pivRow] = tmpR;
    }

    const invPiv = 1.0 / mat[col * 5 + col];
    if (!Number.isFinite(invPiv)) return null;
    for (let j = 0; j < m; j++) {
      mat[col * 5 + j] *= invPiv;
      inv[col * 5 + j] *= invPiv;
    }
    rhs[col] *= invPiv;

    for (let r = 0; r < m; r++) {
      if (r === col) continue;
      const factor = mat[r * 5 + col];
      if (factor === 0) continue;
      for (let j = 0; j < m; j++) {
        mat[r * 5 + j] -= factor * mat[col * 5 + j];
        inv[r * 5 + j] -= factor * inv[col * 5 + j];
      }
      rhs[r] -= factor * rhs[col];
    }
  }

  for (let i = 0; i < m; i++) {
    if (!Number.isFinite(rhs[i]) || !Number.isFinite(inv[i * 5 + i])) return null;
    for (let j = i + 1; j < m; j++) {
      const avg = 0.5 * (inv[i * 5 + j] + inv[j * 5 + i]);
      if (!Number.isFinite(avg)) return null;
      inv[i * 5 + j] = avg;
      inv[j * 5 + i] = avg;
    }
  }

  return { coeffs: rhs, inv };
}

/**
 * Fit an orthonormal Legendre polynomial continuum of degree `0..=4` via
 * weighted least squares with iterative sigma-clipping and exact parameter
 * covariance propagation.
 */
export function fitLegendreContinuum(
  velKms: ArrayLike<number>,
  flux: ArrayLike<number>,
  fluxErr: ArrayLike<number> = [],
  windows: ReadonlyArray<ContinuumWindow> = [],
  degree = 1,
  sigmaClip = 3.0,
  maxIter = 5,
): ContinuumFitResult {
  const n = velKms && flux ? Math.min(velKms.length, flux.length) : 0;
  const reqDeg = Number.isFinite(degree) ? Math.max(0, Math.min(4, Math.floor(degree))) : 1;
  if (n === 0) {
    return {
      degree: reqDeg,
      coeffs: new Array<number>(reqDeg + 1).fill(0),
      continuumCurve: new Float64Array(0),
      continuumErr: new Float64Array(0),
      continuumRelErr: new Float64Array(0),
      normalizedFlux: new Float64Array(0),
      normalizedErr: new Float64Array(0),
      reducedChi2: 0,
      nAnchorPixels: 0,
      nClippedPixels: 0,
      iterations: 0,
      usedMask: new Uint8Array(0),
    };
  }

  const safeFluxErr = fluxErr ?? [];
  const safeWindows = Array.isArray(windows) ? windows : [];

  let vMin = Infinity;
  let vMax = -Infinity;
  for (let i = 0; i < n; i++) {
    const v = Number(velKms[i]);
    if (Number.isFinite(v)) {
      if (v < vMin) vMin = v;
      if (v > vMax) vMax = v;
    }
  }
  const hasRange = Number.isFinite(vMin) && Number.isFinite(vMax);
  const rawSpan = hasRange ? vMax - vMin : 0;
  const overflowSpan = hasRange && (!Number.isFinite(rawSpan) || rawSpan > Number.MAX_VALUE / 2);
  const vSpan = !overflowSpan && rawSpan > 1e-12 ? rawSpan : 0;
  const vMid = overflowSpan ? 0.5 * vMin + 0.5 * vMax : 0;
  const vHalfSpan = overflowSpan ? 0.5 * vMax - 0.5 * vMin : 0;

  const uGrid = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const v = Number(velKms[i]);
    if (!Number.isFinite(v)) {
      uGrid[i] = 0;
    } else if (vSpan > 0) {
      uGrid[i] = (2 * (v - vMin)) / vSpan - 1;
    } else if (overflowSpan && Number.isFinite(vHalfSpan) && vHalfSpan > 0) {
      uGrid[i] = (v - vMid) / vHalfSpan;
    } else {
      uGrid[i] = 0;
    }
  }

  const posErrs: number[] = [];
  for (let i = 0; i < n && i < safeFluxErr.length; i++) {
    const e = Number(safeFluxErr[i]);
    if (Number.isFinite(e) && e > 0) posErrs.push(e);
  }
  const hasFormalErr = posErrs.length > 0;
  const fallbackErr = hasFormalErr ? medianSorted(posErrs) : 1.0;
  const sigmas = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const e = i < safeFluxErr.length ? Number(safeFluxErr[i]) : NaN;
    sigmas[i] = Number.isFinite(e) && e > 0 ? e : fallbackErr;
  }

  const normWindows: ContinuumWindow[] = [];
  for (const win of safeWindows) {
    if (!win || win.length < 2) continue;
    const [a, b] = win;
    if (Number.isFinite(a) && Number.isFinite(b)) {
      normWindows.push(a <= b ? [a, b] : [b, a]);
    }
  }

  const mask = new Uint8Array(n);
  let startAnchors = 0;
  for (let i = 0; i < n; i++) {
    const v = Number(velKms[i]);
    const f = Number(flux[i]);
    if (!Number.isFinite(v) || !Number.isFinite(f)) continue;
    if (normWindows.length === 0 || normWindows.some(([lo, hi]) => v >= lo && v <= hi)) {
      mask[i] = 1;
      startAnchors++;
    }
  }
  if (startAnchors === 0) {
    for (let i = 0; i < n; i++) {
      if (Number.isFinite(Number(velKms[i])) && Number.isFinite(Number(flux[i]))) {
        mask[i] = 1;
        startAnchors++;
      }
    }
  }

  if (startAnchors === 0) {
    return {
      degree: reqDeg,
      coeffs: new Array<number>(reqDeg + 1).fill(0),
      continuumCurve: new Float64Array(n).fill(1),
      continuumErr: new Float64Array(n),
      continuumRelErr: new Float64Array(n),
      normalizedFlux: new Float64Array(n).fill(1),
      normalizedErr: sigmas,
      reducedChi2: 0,
      nAnchorPixels: 0,
      nClippedPixels: 0,
      iterations: 0,
      usedMask: mask,
    };
  }

  const effDeg = Math.min(reqDeg, Math.max(0, startAnchors - 1));
  const m = effDeg + 1;

  const basis = new Float64Array(n * 5);
  const pTmp = new Float64Array(5);
  for (let i = 0; i < n; i++) {
    evalOrthonormalLegendre(uGrid[i], effDeg, pTmp);
    for (let k = 0; k < m; k++) {
      basis[i * 5 + k] = pTmp[k];
    }
  }

  const fitOnce = (activeMask: Uint8Array): { coeffs: Float64Array; inv: Float64Array } | null => {
    const a = new Float64Array(25);
    const b = new Float64Array(5);
    for (let i = 0; i < n; i++) {
      if (!activeMask[i]) continue;
      const w = 1.0 / (sigmas[i] * sigmas[i]);
      const wf = w * Number(flux[i]);
      if (!Number.isFinite(w) || !Number.isFinite(wf)) return null;
      const off = i * 5;
      for (let r = 0; r < m; r++) {
        const pr = basis[off + r];
        b[r] += wf * pr;
        const wp = w * pr;
        for (let c = 0; c < m; c++) {
          a[r * 5 + c] += wp * basis[off + c];
        }
      }
    }
    return solveAndInvertSpd(a, b, m);
  };

  let sol = fitOnce(mask);
  if (!sol) {
    let sumW = 0;
    let sumWf = 0;
    let sumF = 0;
    let countF = 0;
    let sawBadWeight = false;
    for (let i = 0; i < n; i++) {
      if (!mask[i]) continue;
      const fi = Number(flux[i]);
      sumF += fi;
      countF++;
      const w = 1.0 / (sigmas[i] * sigmas[i]);
      const wf = w * fi;
      if (Number.isFinite(w) && w > 0 && Number.isFinite(wf)) {
        sumW += w;
        sumWf += wf;
      } else {
        sawBadWeight = true;
      }
    }
    const useWeighted = !sawBadWeight && Number.isFinite(sumW) && sumW > 0 && Number.isFinite(sumWf);
    const meanF = useWeighted ? sumWf / sumW : countF > 0 && Number.isFinite(sumF) ? sumF / countF : 1.0;
    const c = new Float64Array(5);
    c[0] = Number.isFinite(meanF) ? meanF / Math.SQRT1_2 : 1.0 / Math.SQRT1_2;
    const inv = new Float64Array(25);
    const var0 = useWeighted ? 2.0 / sumW : 0;
    inv[0] = Number.isFinite(var0) ? var0 : 0;
    sol = { coeffs: c, inv };
  }

  let iterations = 0;
  const iterCap = Number.isFinite(maxIter) && maxIter > 0 ? Math.floor(maxIter) : 0;
  if (Number.isFinite(sigmaClip) && sigmaClip > 0 && iterCap > 0) {
    for (let iter = 0; iter < iterCap; iter++) {
      const activeRes: number[] = [];
      for (let i = 0; i < n; i++) {
        if (!mask[i]) continue;
        let cVal = 0;
        const off = i * 5;
        for (let k = 0; k < m; k++) cVal += sol.coeffs[k] * basis[off + k];
        activeRes.push(Number(flux[i]) - cVal);
      }

      let robustSigma = 0;
      if (!hasFormalErr && activeRes.length > 0) {
        const med = medianSorted(activeRes);
        const absDev = activeRes.map((r) => Math.abs(r - med));
        const mad = medianSorted(absDev);
        const s = 1.4826 * mad;
        if (s > 1e-12) {
          robustSigma = s;
        } else {
          const rms = Math.sqrt(activeRes.reduce((acc, r) => acc + r * r, 0) / activeRes.length);
          robustSigma = Math.max(1e-12, rms);
        }
      }

      const nextMask = new Uint8Array(mask);
      const negOutliers: number[] = [];
      const posOutliers: number[] = [];
      let activeCount = 0;
      for (let i = 0; i < n; i++) {
        if (!mask[i]) continue;
        activeCount++;
        let cVal = 0;
        const off = i * 5;
        for (let k = 0; k < m; k++) cVal += sol.coeffs[k] * basis[off + k];
        const r = Number(flux[i]) - cVal;
        const scale = hasFormalErr ? sigmas[i] : robustSigma;
        if (r < -sigmaClip * scale) {
          negOutliers.push(i);
        } else if (r > sigmaClip * scale) {
          posOutliers.push(i);
        }
      }
      // Reject absorption troughs (negative residuals) first so a pulled-down initial fit
      // never mistakenly clips true continuum wings; clip positive spikes once troughs are gone.
      const toClip = negOutliers.length > 0 ? negOutliers : posOutliers;
      const newlyClipped = toClip.length;
      for (const idx of toClip) nextMask[idx] = 0;
      const remaining = activeCount - newlyClipped;
      if (newlyClipped === 0 || remaining < m) break;
      const nextSol = fitOnce(nextMask);
      if (!nextSol) break;
      mask.set(nextMask);
      sol = nextSol;
      iterations++;
    }
  }

  let nAnchorPixels = 0;
  let chi2 = 0;
  let rss = 0;
  for (let i = 0; i < n; i++) {
    if (!mask[i]) continue;
    nAnchorPixels++;
    let cVal = 0;
    const off = i * 5;
    for (let k = 0; k < m; k++) cVal += sol.coeffs[k] * basis[off + k];
    const r = Number(flux[i]) - cVal;
    rss += r * r;
    chi2 += (r / sigmas[i]) * (r / sigmas[i]);
  }
  const nClippedPixels = Math.max(0, startAnchors - nAnchorPixels);
  const dof = Math.max(1, nAnchorPixels - m);
  const reducedChi2 = chi2 / dof;

  const cov = new Float64Array(sol.inv);
  if (!hasFormalErr) {
    const s2 = rss / dof;
    for (let r = 0; r < m; r++) {
      for (let c = 0; c < m; c++) {
        cov[r * 5 + c] *= s2;
      }
    }
  }

  const continuumCurve = new Float64Array(n);
  const continuumErr = new Float64Array(n);
  const continuumRelErr = new Float64Array(n);
  const normalizedFlux = new Float64Array(n);
  const normalizedErr = new Float64Array(n);

  for (let i = 0; i < n; i++) {
    const off = i * 5;
    let cVal = 0;
    for (let k = 0; k < m; k++) cVal += sol.coeffs[k] * basis[off + k];
    let varC = 0;
    for (let r = 0; r < m; r++) {
      let covP = 0;
      for (let c = 0; c < m; c++) covP += cov[r * 5 + c] * basis[off + c];
      varC += basis[off + r] * covP;
    }
    const sigC = Math.sqrt(Math.max(0, varC));
    continuumCurve[i] = cVal;
    continuumErr[i] = sigC;

    if (Number.isFinite(cVal) && Math.abs(cVal) > 1e-12) {
      const absC = Math.abs(cVal);
      const fi = Number(flux[i]);
      const normF = fi / cVal;
      const normE = sigmas[i] / absC;
      const relE = sigC / absC;
      normalizedFlux[i] = Number.isFinite(fi) && Number.isFinite(normF) ? normF : 1.0;
      normalizedErr[i] = Number.isFinite(normE) ? normE : sigmas[i];
      continuumRelErr[i] = Number.isFinite(relE) ? relE : 0;
    } else {
      normalizedFlux[i] = 1.0;
      normalizedErr[i] = sigmas[i];
      continuumRelErr[i] = 0;
    }
  }

  return {
    degree: effDeg,
    coeffs: Array.from(sol.coeffs.slice(0, m)),
    continuumCurve,
    continuumErr,
    continuumRelErr,
    normalizedFlux,
    normalizedErr,
    reducedChi2,
    nAnchorPixels,
    nClippedPixels,
    iterations,
    usedMask: mask,
  };
}

/**
 * Compute observational absorption-line kinematics with exact Sembach & Savage (1992, ApJS, 83, 147)
 * continuum-placement error propagation into W_r and log10 N_AOD.
 */
export function computeSembachSavageKinematics(
  velKms: ArrayLike<number>,
  flux: ArrayLike<number>,
  lambda0A: number,
  fOsc: number,
  snr = 25,
  continuumRelErr?: ArrayLike<number> | null,
  window?: ContinuumWindow | null,
): SembachSavageKinematics {
  const zero: SembachSavageKinematics = {
    ewMa: 0,
    ewErrMa: 0,
    ewErrStatMa: 0,
    ewErrContMa: 0,
    dv90Kms: 0,
    v05Kms: 0,
    v95Kms: 0,
    vCentroidKms: 0,
    logNAod: 0,
    logNAodErr: 0,
    logNAodErrStat: 0,
    logNAodErrCont: 0,
    saturated: false,
  };

  const nRaw = velKms && flux ? Math.min(velKms.length, flux.length) : 0;
  if (nRaw < 2 || !Number.isFinite(lambda0A) || lambda0A <= 0) return zero;

  // Filter non-finite velocity samples BEFORE detecting descending/non-monotonic order
  // so NaN/Inf endpoints never bypass direction normalization.
  const triples: Array<[number, number, number]> = [];
  for (let i = 0; i < nRaw; i++) {
    const v = Number(velKms[i]);
    if (!Number.isFinite(v)) continue;
    const fRaw = Number(flux[i]);
    const f = Number.isFinite(fRaw) ? fRaw : 1.0;
    const ceRaw = continuumRelErr && i < continuumRelErr.length ? Number(continuumRelErr[i]) : 0;
    const ce = Number.isFinite(ceRaw) && ceRaw > 0 ? ceRaw : 0;
    triples.push([v, f, ce]);
  }
  if (triples.length < 2) return zero;

  let ascending = true;
  let descending = true;
  for (let i = 1; i < triples.length; i++) {
    if (triples[i][0] < triples[i - 1][0]) ascending = false;
    if (triples[i][0] > triples[i - 1][0]) descending = false;
  }
  if (!ascending) {
    if (descending) {
      triples.reverse();
    } else {
      triples.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    }
  }

  let vs: number[] = triples.map((t) => t[0]);
  let fs: number[] = triples.map((t) => t[1]);
  let ces: number[] = triples.map((t) => t[2]);

  // Optional window clipping with exact linear boundary interpolation
  if (window) {
    const [a, b] = window;
    if (!Number.isFinite(a) || !Number.isFinite(b) || a === b) return zero;
    const lo = Math.min(a, b);
    const hi = Math.max(a, b);
    const gMin = vs[0];
    const gMax = vs[vs.length - 1];
    if (hi <= gMin || lo >= gMax) return zero;

    const sv: number[] = [];
    const sf: number[] = [];
    const sce: number[] = [];
    const EPS = 1e-12;
    const pushPt = (v: number, f: number, c: number) => {
      if (sv.length > 0 && Math.abs(v - sv[sv.length - 1]) <= EPS) return;
      sv.push(v);
      sf.push(f);
      sce.push(c);
    };

    if (lo > gMin + EPS) {
      for (let i = 0; i < vs.length - 1; i++) {
        if (lo >= vs[i] - EPS && lo <= vs[i + 1] + EPS) {
          const span = vs[i + 1] - vs[i];
          const t = span > EPS ? Math.max(0, Math.min(1, (lo - vs[i]) / span)) : 0;
          pushPt(lo, fs[i] + t * (fs[i + 1] - fs[i]), ces[i] + t * (ces[i + 1] - ces[i]));
          break;
        }
      }
    }
    for (let i = 0; i < vs.length; i++) {
      if (vs[i] >= lo - EPS && vs[i] <= hi + EPS) {
        pushPt(vs[i], fs[i], ces[i]);
      }
    }
    if (hi < gMax - EPS) {
      for (let i = 0; i < vs.length - 1; i++) {
        if (hi >= vs[i] - EPS && hi <= vs[i + 1] + EPS) {
          const span = vs[i + 1] - vs[i];
          const t = span > EPS ? Math.max(0, Math.min(1, (hi - vs[i]) / span)) : 0;
          pushPt(hi, fs[i] + t * (fs[i + 1] - fs[i]), ces[i] + t * (ces[i + 1] - ces[i]));
          break;
        }
      }
    }
    if (sv.length < 2) return zero;
    vs = sv;
    fs = sf;
    ces = sce;
  }

  const n = vs.length;
  const weights = new Float64Array(n);
  weights[0] = 0.5 * Math.abs(vs[1] - vs[0]);
  weights[n - 1] = 0.5 * Math.abs(vs[n - 1] - vs[n - 2]);
  for (let i = 1; i < n - 1; i++) {
    weights[i] = 0.5 * (Math.abs(vs[i + 1] - vs[i]) + Math.abs(vs[i] - vs[i - 1]));
  }

  const rawSigmaF = Number.isFinite(snr) && snr > 0 ? 1.0 / snr : 0;
  const sigmaF = Number.isFinite(rawSigmaF) ? rawSigmaF : 0;
  let saturated = false;
  let ewDv = 0;
  let sumW2 = 0;
  let ewContDv = 0;
  let tauStatVar = 0;
  let tauContDv = 0;
  const tauA = new Float64Array(n);

  for (let i = 0; i < n; i++) {
    const f = fs[i];
    if (f < SATURATION_FLUX_THRESHOLD) saturated = true;
    const w = weights[i];
    ewDv += (1.0 - f) * w;
    sumW2 += w * w;

    const ce = ces[i];
    if (ce > 0) {
      ewContDv += ce * Math.max(0, f) * w;
      tauContDv += ce * w;
    }
    if (sigmaF > 0) {
      const fEff = Math.max(AOD_ERR_FLUX_FLOOR, f);
      const dTau = (sigmaF / fEff) * w;
      tauStatVar += dTau * dTau;
    }
    tauA[i] = f >= 1.0 ? 0 : -Math.log(Math.max(FLUX_TAU_FLOOR, f));
  }

  const velToMa = 1000.0 * (lambda0A / C_KMS);
  const ewMa = Math.max(0, ewDv * velToMa);
  const ewErrStatMa = sigmaF > 0 ? velToMa * Math.sqrt(sumW2) * sigmaF : 0;
  const ewErrContMa = velToMa * ewContDv;
  const ewErrMa = Math.hypot(ewErrStatMa, ewErrContMa);

  let totalTauDv = 0;
  let weightedVSum = 0;
  for (let i = 0; i < n; i++) {
    const tdv = tauA[i] * weights[i];
    totalTauDv += tdv;
    weightedVSum += vs[i] * tdv;
  }

  if (totalTauDv <= 1e-12) {
    return {
      ...zero,
      ewMa,
      ewErrMa,
      ewErrStatMa,
      ewErrContMa,
      saturated,
    };
  }

  const vCentroidKms = weightedVSum / totalTauDv;

  let logNAod = 0;
  let logNAodErr = 0;
  let logNAodErrStat = 0;
  let logNAodErrCont = 0;
  if (Number.isFinite(fOsc) && fOsc > 0) {
    const nAod = (AOD_CONST / (fOsc * lambda0A)) * totalTauDv;
    if (nAod > 1.0 && Number.isFinite(nAod)) {
      logNAod = Math.log10(nAod);
      logNAodErrStat = Math.min(MAX_LOG_N_AOD_ERR_DEX, Math.sqrt(tauStatVar) / (totalTauDv * LN10));
      logNAodErrCont = Math.min(MAX_LOG_N_AOD_ERR_DEX, tauContDv / (totalTauDv * LN10));
      logNAodErr = Math.min(MAX_LOG_N_AOD_ERR_DEX, Math.hypot(logNAodErrStat, logNAodErrCont));
    }
  }

  let cum = 0;
  let v05Kms = vs[0];
  let v95Kms = vs[n - 1];
  let found05 = false;
  for (let i = 0; i < n - 1; i++) {
    const segDv = Math.abs(vs[i + 1] - vs[i]);
    const segFrac = (0.5 * (tauA[i] + tauA[i + 1]) * segDv) / totalTauDv;
    const nextCum = cum + segFrac;
    if (!found05 && nextCum >= 0.05) {
      const alpha = segFrac > 0 ? Math.max(0, Math.min(1, (0.05 - cum) / segFrac)) : 0;
      v05Kms = vs[i] + alpha * (vs[i + 1] - vs[i]);
      found05 = true;
    }
    if (nextCum >= 0.95) {
      const alpha = segFrac > 0 ? Math.max(0, Math.min(1, (0.95 - cum) / segFrac)) : 0;
      v95Kms = vs[i] + alpha * (vs[i + 1] - vs[i]);
      break;
    }
    cum = nextCum;
  }

  return {
    ewMa,
    ewErrMa,
    ewErrStatMa,
    ewErrContMa,
    dv90Kms: Math.abs(v95Kms - v05Kms),
    v05Kms,
    v95Kms,
    vCentroidKms,
    logNAod,
    logNAodErr,
    logNAodErrStat,
    logNAodErrCont,
    saturated,
  };
}

/**
 * Propose two clean continuum sideband velocity windows outside the primary
 * absorption region for instant interactive Legendre continuum fitting.
 */
export function suggestContinuumWindows(
  velKms: ArrayLike<number>,
  flux: ArrayLike<number>,
): ContinuumWindow[] {
  const n = velKms && flux ? Math.min(velKms.length, flux.length) : 0;
  if (n < 4) return [];

  let vMin = Infinity;
  let vMax = -Infinity;
  const fVals: number[] = [];
  for (let i = 0; i < n; i++) {
    const v = Number(velKms[i]);
    const f = Number(flux[i]);
    if (Number.isFinite(v)) {
      if (v < vMin) vMin = v;
      if (v > vMax) vMax = v;
    }
    if (Number.isFinite(f)) fVals.push(f);
  }
  if (!Number.isFinite(vMin) || !Number.isFinite(vMax) || vMax <= vMin || fVals.length === 0) return [];
  const span = vMax - vMin;
  if (!Number.isFinite(span) || span <= 0) return [];

  // Estimate continuum level from upper 75th percentile and MAD scatter
  const sorted = fVals.slice().sort((a, b) => a - b);
  const p75 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.75))] ?? 1.0;
  const absDev = sorted.map((f) => Math.abs(f - p75));
  const mad = Math.max(0.015, 1.4826 * medianSorted(absDev));
  const absThresh = p75 - 2.5 * mad;

  let absMinV = Infinity;
  let absMaxV = -Infinity;
  for (let i = 0; i < n; i++) {
    const v = Number(velKms[i]);
    const f = Number(flux[i]);
    if (Number.isFinite(v) && Number.isFinite(f) && f < absThresh) {
      if (v < absMinV) absMinV = v;
      if (v > absMaxV) absMaxV = v;
    }
  }

  const defaultLeftEnd = vMin + 0.24 * span;
  const defaultRightStart = vMax - 0.24 * span;

  if (!Number.isFinite(absMinV) || !Number.isFinite(absMaxV)) {
    return [
      [Math.round(vMin), Math.round(defaultLeftEnd)],
      [Math.round(defaultRightStart), Math.round(vMax)],
    ];
  }

  const pad = Math.max(15, 0.04 * span);
  const leftEnd = Math.max(vMin + 0.08 * span, Math.min(defaultLeftEnd + 0.12 * span, absMinV - pad));
  const rightStart = Math.min(vMax - 0.08 * span, Math.max(defaultRightStart - 0.12 * span, absMaxV + pad));

  const out: ContinuumWindow[] = [];
  if (leftEnd > vMin + 0.04 * span) {
    out.push([Math.round(vMin), Math.round(leftEnd)]);
  }
  if (rightStart < vMax - 0.04 * span) {
    out.push([Math.round(rightStart), Math.round(vMax)]);
  }
  if (out.length === 0) {
    return [
      [Math.round(vMin), Math.round(defaultLeftEnd)],
      [Math.round(defaultRightStart), Math.round(vMax)],
    ];
  }
  return out;
}

export interface ContinuumOverlayParams {
  vGrid: ArrayLike<number>;
  fit: ContinuumFitResult;
  windows: ReadonlyArray<ContinuumWindow>;
  showNormalized: boolean;
  isLight: boolean;
  plotX: number;
  plotW: number;
  topY: number;
  topH: number;
  vToX: (v: number) => number;
  fToY: (f: number) => number;
}

/**
 * Render continuum anchor velocity windows, shaded +-1-sigma_C band, and dashed
 * Legendre continuum C(v) directly onto the top flux panel of IonZoomModal.
 */
export function drawContinuumOverlay(
  ctx: CanvasRenderingContext2D,
  p: ContinuumOverlayParams,
): void {
  if (!ctx || !p || !p.vGrid || !p.fit || !p.fit.continuumCurve || !(p.plotW > 0) || !(p.topH > 0)) {
    return;
  }
  const n = Math.min(p.vGrid.length, p.fit.continuumCurve.length);
  if (n < 2) return;

  const anchorFill = p.isLight ? 'rgba(13, 148, 136, 0.10)' : 'rgba(45, 212, 191, 0.11)';
  const anchorStroke = p.isLight ? 'rgba(15, 118, 110, 0.55)' : 'rgba(94, 234, 212, 0.55)';
  const bandFill = p.isLight ? 'rgba(15, 118, 110, 0.18)' : 'rgba(45, 212, 191, 0.22)';
  const curveStroke = p.isLight ? '#0f766e' : '#2dd4bf';

  ctx.save();
  ctx.beginPath();
  ctx.rect(p.plotX, p.topY, p.plotW, p.topH);
  ctx.clip();

  // 1. Shade continuum anchor velocity windows
  const safeWindows = Array.isArray(p.windows) ? p.windows : [];
  for (const win of safeWindows) {
    if (!win || win.length < 2) continue;
    const [a, b] = win;
    if (!Number.isFinite(a) || !Number.isFinite(b)) continue;
    const lo = Math.min(a, b);
    const hi = Math.max(a, b);
    const rawX0 = p.vToX(lo);
    const rawX1 = p.vToX(hi);
    if (!Number.isFinite(rawX0) || !Number.isFinite(rawX1)) continue;
    const x0 = Math.max(p.plotX, rawX0);
    const x1 = Math.min(p.plotX + p.plotW, rawX1);
    if (x1 <= x0 + 0.5) continue;
    ctx.fillStyle = anchorFill;
    ctx.fillRect(x0, p.topY, x1 - x0, p.topH);
    ctx.strokeStyle = anchorStroke;
    ctx.lineWidth = 1;
    ctx.setLineDash([2, 3]);
    ctx.beginPath();
    ctx.moveTo(x0, p.topY);
    ctx.lineTo(x0, p.topY + p.topH);
    ctx.moveTo(x1, p.topY);
    ctx.lineTo(x1, p.topY + p.topH);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  // 2. Shaded +-1-sigma_C uncertainty band (around C(v) in raw mode, around 1.0 in normalized mode)
  const errArr = p.showNormalized ? p.fit.continuumRelErr : p.fit.continuumErr;
  const bandPts: Array<{ x: number; yHi: number; yLo: number }> = [];
  for (let i = 0; i < n; i++) {
    const v = Number(p.vGrid[i]);
    const center = p.showNormalized ? 1.0 : p.fit.continuumCurve[i];
    if (!Number.isFinite(v) || !Number.isFinite(center)) continue;
    const errRaw = errArr && i < errArr.length ? errArr[i] : 0;
    const err = Number.isFinite(errRaw) && errRaw > 0 ? errRaw : 0;
    const x = p.vToX(v);
    const yHi = p.fToY(center + err);
    const yLo = p.fToY(center - err);
    if (!Number.isFinite(x) || !Number.isFinite(yHi) || !Number.isFinite(yLo)) continue;
    bandPts.push({ x, yHi, yLo });
  }
  if (bandPts.length >= 2) {
    ctx.fillStyle = bandFill;
    ctx.beginPath();
    for (let i = 0; i < bandPts.length; i++) {
      if (i === 0) ctx.moveTo(bandPts[i].x, bandPts[i].yHi);
      else ctx.lineTo(bandPts[i].x, bandPts[i].yHi);
    }
    for (let i = bandPts.length - 1; i >= 0; i--) {
      ctx.lineTo(bandPts[i].x, bandPts[i].yLo);
    }
    ctx.closePath();
    ctx.fill();
  }

  // 3. Dashed Legendre continuum curve C(v) (or unity reference in normalized mode)
  ctx.strokeStyle = curveStroke;
  ctx.lineWidth = 1.8;
  ctx.setLineDash([6, 4]);
  ctx.beginPath();
  let started = false;
  for (let i = 0; i < n; i++) {
    const v = Number(p.vGrid[i]);
    const center = p.showNormalized ? 1.0 : p.fit.continuumCurve[i];
    if (!Number.isFinite(v) || !Number.isFinite(center)) {
      started = false;
      continue;
    }
    const x = p.vToX(v);
    const y = p.fToY(center);
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      started = false;
      continue;
    }
    if (!started) {
      ctx.moveTo(x, y);
      started = true;
    } else {
      ctx.lineTo(x, y);
    }
  }
  ctx.stroke();
  ctx.setLineDash([]);

  ctx.restore();
}
