/**
 * Pure Volume-to-2D `yt`-Grade Projection & Slice Engine (Wave 92A).
 *
 * Computes publication-grade `yt.ProjectionPlot` (unweighted column integral,
 * density-weighted average, and maximum intensity projection) and razor-sharp
 * 1-voxel-thick `yt.SlicePlot` maps directly from a 3D simulation volume cube
 * stored in `(z * ny + y) * nx + x` order.
 */

export type Volume2DAxis = 'xy' | 'xz' | 'yz';

export type Volume2DProjectionMode = 'column' | 'density_weighted' | 'max';

export type Volume2DDisplayMode = Volume2DProjectionMode | 'slice';

export type VolumeCubeData = Float32Array | Uint8Array | ArrayLike<number>;

/** Exact IAU 2012 kiloparsec in centimeters (1 kpc = 3.085677581491367e21 cm). */
export const KPC_TO_CM = 3.085677581491367e21;

export interface Volume2DResult {
  width: number;
  height: number;
  values: Float64Array;
  axis: Volume2DAxis;
  mode: Volume2DDisplayMode;
  sliceIndex: number;
  depthStart: number;
  depthEnd: number;
  depthTotal: number;
  minVal: number;
  maxVal: number;
}

export interface VolumeProjectionOptions {
  /** Center voxel index along the LOS axis for thick-slab projections (defaults to midplane). */
  sliceIndex?: number;
  /** Fraction of the LOS depth to integrate in `(0, 1]` (default `1.0` = full box). */
  depthFrac?: number;
  /** Physical `[logMin, logMax]` range for `weightCube` (defaults to `physicalRange`). */
  weightPhysicalRange?: readonly [number, number] | null;
  /**
   * True (default) when `cube` values represent `log10(quantity)` (e.g. `nH`, `T`, `Z`, `Pth`, `K`);
   * false when `cube` values represent linear signed quantities (e.g. `vel_los` in km/s).
   */
  isLogField?: boolean;
  /**
   * Optional multiplicative sign/scale factor applied to linear field values (e.g. `-1` for `xz` LOS velocity
   * where `los = -y`). Ignored when `isLogField !== false`.
   */
  valueScale?: number;
}

export interface NestedVolumeProjectionOptions {
  /** Physical `[logMin, logMax]` range for `coarseWeightCube` (defaults to `coarsePhysicalRange`). */
  coarseWeightPhysicalRange?: readonly [number, number] | null;
  /** Physical `[logMin, logMax]` range for `fineWeightCube` (defaults to `finePhysicalRange`). */
  fineWeightPhysicalRange?: readonly [number, number] | null;
  /**
   * True (default) when cube values represent `log10(quantity)` (e.g. `nH`, `T`, `Z`, `Pth`, `K`);
   * false when cube values represent linear signed quantities (e.g. `vel_los` in km/s).
   */
  isLogField?: boolean;
}

function validateCubeDims(cube: VolumeCubeData, nx: number, ny: number, nz: number): void {
  if (!cube || !Number.isFinite(cube.length)) {
    throw new Error('Invalid volume buffer; expected array-like data');
  }
  if (!Number.isInteger(nx) || !Number.isInteger(ny) || !Number.isInteger(nz) || nx <= 0 || ny <= 0 || nz <= 0) {
    throw new Error(`Invalid volume dimensions (${nx}, ${ny}, ${nz}); expected positive integers`);
  }
  const expected = nx * ny * nz;
  if (!Number.isSafeInteger(expected) || expected <= 0) {
    throw new Error(`Invalid volume dimensions (${nx}, ${ny}, ${nz}); element count overflows safe integer range`);
  }
  if (cube.length < expected) {
    throw new Error(`Volume buffer too small: got ${cube.length}, expected at least ${expected}`);
  }
}

function parsePhysicalRange(range?: readonly [number, number] | null): {
  hasRange: boolean;
  lo: number;
  hi: number;
  span: number;
} {
  if (
    range === null ||
    range === undefined ||
    !Number.isFinite(range[0]) ||
    !Number.isFinite(range[1])
  ) {
    return { hasRange: false, lo: 0, hi: 1, span: 1 };
  }
  const lo = range[0];
  const hi = range[1];
  return { hasRange: true, lo, hi, span: hi - lo };
}

function decodeVoxel(
  cube: VolumeCubeData,
  idx: number,
  isU8: boolean,
  hasRange: boolean,
  lo: number,
  span: number,
  hi = lo + span,
): number {
  const raw = cube[idx];
  if (!Number.isFinite(raw)) return Number.NaN;
  if (!hasRange) return raw;
  const norm = isU8 ? raw / 255 : raw;
  const val = Number.isFinite(span) ? lo + norm * span : lo * (1 - norm) + hi * norm;
  return Number.isFinite(val) ? val : Number.NaN;
}

function resolveAxisGeometry(
  nx: number,
  ny: number,
  nz: number,
  axis: Volume2DAxis,
): { width: number; height: number; depthTotal: number } {
  if (axis === 'xy') {
    return { width: nx, height: ny, depthTotal: nz };
  }
  if (axis === 'xz') {
    return { width: nx, height: nz, depthTotal: ny };
  }
  return { width: ny, height: nz, depthTotal: nx };
}

function voxelIndex(
  axis: Volume2DAxis,
  ix: number,
  iy: number,
  k: number,
  nx: number,
  ny: number,
): number {
  if (axis === 'xy') {
    // horizontal = x, vertical = y, LOS = z
    return (k * ny + iy) * nx + ix;
  }
  if (axis === 'xz') {
    // horizontal = x, vertical = z, LOS = y
    return (iy * ny + k) * nx + ix;
  }
  // yz: horizontal = y, vertical = z, LOS = x
  return (iy * ny + ix) * nx + k;
}

/**
 * Clamp a slice index to `[0, depthTotal - 1]`, defaulting to the midplane `Math.floor(depthTotal / 2)`.
 */
export function clampSliceIndex(sliceIndex: number | undefined, depthTotal: number): number {
  if (!Number.isFinite(depthTotal)) return 0;
  const safeDepth = Math.floor(depthTotal);
  if (safeDepth <= 1) return 0;
  const raw = sliceIndex === undefined || !Number.isFinite(sliceIndex)
    ? Math.floor(safeDepth / 2)
    : Math.round(sliceIndex);
  return Math.max(0, Math.min(safeDepth - 1, raw));
}

/**
 * Resolve an inclusive `[depthStart, depthEnd]` voxel range along the LOS axis for a slab
 * of depth fraction `depthFrac` in `(0, 1]` centered on `sliceIndex`.
 */
export function resolveSlabBounds(
  depthTotal: number,
  depthFrac = 1.0,
  sliceIndex?: number,
): { depthStart: number; depthEnd: number; centerIndex: number } {
  if (!Number.isFinite(depthTotal)) {
    return { depthStart: 0, depthEnd: 0, centerIndex: 0 };
  }
  const safeDepth = Math.floor(depthTotal);
  if (safeDepth <= 1) {
    return { depthStart: 0, depthEnd: 0, centerIndex: 0 };
  }
  const centerIndex = clampSliceIndex(sliceIndex, safeDepth);
  const frac = Number.isFinite(depthFrac) ? Math.max(1e-6, Math.min(1, depthFrac)) : 1.0;
  if (frac >= 1) {
    return { depthStart: 0, depthEnd: safeDepth - 1, centerIndex };
  }
  const slabCount = Math.max(1, Math.min(safeDepth, Math.round(safeDepth * frac)));
  const halfLow = Math.floor((slabCount - 1) / 2);
  let depthStart = centerIndex - halfLow;
  let depthEnd = depthStart + slabCount - 1;
  if (depthStart < 0) {
    depthStart = 0;
    depthEnd = Math.min(safeDepth - 1, slabCount - 1);
  }
  if (depthEnd >= safeDepth) {
    depthEnd = safeDepth - 1;
    depthStart = Math.max(0, safeDepth - slabCount);
  }
  return { depthStart, depthEnd, centerIndex };
}

/**
 * Extract a razor-sharp 1-voxel-thick `yt.SlicePlot` at `sliceIndex` (default midplane `N/2`),
 * decoding quantized log voxel values into exact physical units.
 */
export function computeVolumeSlice2D(
  cube: VolumeCubeData,
  nx: number,
  ny: number,
  nz: number,
  axis: Volume2DAxis,
  sliceIndex?: number,
  physicalRange?: readonly [number, number] | null,
  valueScale = 1,
): Volume2DResult {
  validateCubeDims(cube, nx, ny, nz);
  const { width, height, depthTotal } = resolveAxisGeometry(nx, ny, nz, axis);
  const k = clampSliceIndex(sliceIndex, depthTotal);

  const isU8 = cube instanceof Uint8Array;
  const { hasRange, lo, hi, span } = parsePhysicalRange(physicalRange);
  const scale = Number.isFinite(valueScale) ? valueScale : 1;

  const values = new Float64Array(width * height);
  let minVal = Infinity;
  let maxVal = -Infinity;

  for (let iy = 0; iy < height; iy++) {
    const rowOff = iy * width;
    for (let ix = 0; ix < width; ix++) {
      const idx = voxelIndex(axis, ix, iy, k, nx, ny);
      const rawVal = decodeVoxel(cube, idx, isU8, hasRange, lo, span, hi);
      const scaled = Number.isFinite(rawVal) ? rawVal * scale : Number.NaN;
      const val = Number.isFinite(scaled) ? scaled : Number.NaN;
      values[rowOff + ix] = val;
      if (Number.isFinite(val)) {
        if (val < minVal) minVal = val;
        if (val > maxVal) maxVal = val;
      }
    }
  }

  if (!Number.isFinite(minVal) || !Number.isFinite(maxVal)) {
    minVal = 0;
    maxVal = 0;
  }

  return {
    width,
    height,
    values,
    axis,
    mode: 'slice',
    sliceIndex: k,
    depthStart: k,
    depthEnd: k,
    depthTotal,
    minVal,
    maxVal,
  };
}

/**
 * Compute a `yt.ProjectionPlot`-grade 2D projection from a 3D simulation volume cube:
 * - `column`: unweighted LOS integral `log10(sum_k 10^(val_k) * voxelKpc * KPC_TO_CM)` in `cm^-2`.
 * - `density_weighted`: `yt.ProjectionPlot(..., weight_field='density')` computing
 *   `sum_k (n_k * f_k) / sum_k n_k` in linear physical space (returning `log10` for log fields).
 * - `max`: Maximum Intensity Projection (`max_k val_k`) for crisp peak filament/shock maps.
 *
 * Supports optional thick-slab integration (`options.depthFrac` in `(0, 1]` centered on `options.sliceIndex`).
 */
export function computeVolumeProjection2D(
  cube: VolumeCubeData,
  nx: number,
  ny: number,
  nz: number,
  axis: Volume2DAxis,
  mode: Volume2DProjectionMode,
  voxelKpc: number,
  physicalRange?: readonly [number, number] | null,
  weightCube?: VolumeCubeData | null,
  options: VolumeProjectionOptions = {},
): Volume2DResult {
  validateCubeDims(cube, nx, ny, nz);
  if (weightCube) {
    validateCubeDims(weightCube, nx, ny, nz);
  }
  const opts = options ?? {};
  const { width, height, depthTotal } = resolveAxisGeometry(nx, ny, nz, axis);
  const { depthStart, depthEnd, centerIndex } = resolveSlabBounds(
    depthTotal,
    opts.depthFrac ?? 1.0,
    opts.sliceIndex,
  );

  const isU8 = cube instanceof Uint8Array;
  const { hasRange, lo, hi, span } = parsePhysicalRange(physicalRange);

  const hasWeight = weightCube !== null && weightCube !== undefined;
  const wIsU8 = weightCube instanceof Uint8Array;
  const wRange = opts.weightPhysicalRange !== undefined ? opts.weightPhysicalRange : physicalRange;
  const { hasRange: wHasRange, lo: wLo, hi: wHi, span: wSpan } = parsePhysicalRange(wRange);

  const safeVoxelKpc = Number.isFinite(voxelKpc) && voxelKpc > 0 ? voxelKpc : 1;
  const log10DlCm = Math.log10(safeVoxelKpc * KPC_TO_CM);
  const isLogField = opts.isLogField !== false;
  const linScale = !isLogField && Number.isFinite(opts.valueScale) ? (opts.valueScale as number) : 1;

  const values = new Float64Array(width * height);
  let minVal = Infinity;
  let maxVal = -Infinity;

  if (mode === 'max') {
    for (let iy = 0; iy < height; iy++) {
      const rowOff = iy * width;
      for (let ix = 0; ix < width; ix++) {
        let peak = -Infinity;
        for (let k = depthStart; k <= depthEnd; k++) {
          const rawV = decodeVoxel(cube, voxelIndex(axis, ix, iy, k, nx, ny), isU8, hasRange, lo, span, hi);
          const v = Number.isFinite(rawV) ? (isLogField ? rawV : rawV * linScale) : Number.NaN;
          if (Number.isFinite(v) && v > peak) {
            peak = v;
          }
        }
        const out = Number.isFinite(peak) ? peak : Number.NaN;
        values[rowOff + ix] = out;
        if (Number.isFinite(out)) {
          if (out < minVal) minVal = out;
          if (out > maxVal) maxVal = out;
        }
      }
    }
  } else if (mode === 'column') {
    // Log-sum-exp along LOS: log10(sum_k 10^(val_k) * dl_cm) = maxLog + log10(sum_k 10^(val_k - maxLog)) + log10(dl_cm)
    // Mathematically exact and completely immune to float64 underflow/overflow.
    for (let iy = 0; iy < height; iy++) {
      const rowOff = iy * width;
      for (let ix = 0; ix < width; ix++) {
        let maxLog = -Infinity;
        for (let k = depthStart; k <= depthEnd; k++) {
          const v = decodeVoxel(cube, voxelIndex(axis, ix, iy, k, nx, ny), isU8, hasRange, lo, span, hi);
          if (Number.isFinite(v) && v > maxLog) {
            maxLog = v;
          }
        }
        if (!Number.isFinite(maxLog)) {
          values[rowOff + ix] = Number.NaN;
          continue;
        }
        let sumRel = 0;
        for (let k = depthStart; k <= depthEnd; k++) {
          const v = decodeVoxel(cube, voxelIndex(axis, ix, iy, k, nx, ny), isU8, hasRange, lo, span, hi);
          if (Number.isFinite(v)) {
            sumRel += Math.pow(10, v - maxLog);
          }
        }
        const rawOut = sumRel > 0 ? maxLog + Math.log10(sumRel) + log10DlCm : Number.NaN;
        const out = Number.isFinite(rawOut) ? rawOut : Number.NaN;
        values[rowOff + ix] = out;
        if (Number.isFinite(out)) {
          if (out < minVal) minVal = out;
          if (out > maxVal) maxVal = out;
        }
      }
    }
  } else {
    // mode === 'density_weighted': sum_k (w_k * f_k) / sum_k w_k in linear physical space.
    for (let iy = 0; iy < height; iy++) {
      const rowOff = iy * width;
      for (let ix = 0; ix < width; ix++) {
        let maxWLog = -Infinity;
        let maxFLog = -Infinity;
        let finiteCount = 0;

        for (let k = depthStart; k <= depthEnd; k++) {
          const idx = voxelIndex(axis, ix, iy, k, nx, ny);
          const fv = decodeVoxel(cube, idx, isU8, hasRange, lo, span, hi);
          if (!Number.isFinite(fv)) continue;
          if (hasWeight) {
            const wv = decodeVoxel(weightCube!, idx, wIsU8, wHasRange, wLo, wSpan, wHi);
            if (!Number.isFinite(wv)) continue;
            if (wv > maxWLog) maxWLog = wv;
          }
          finiteCount++;
          if (isLogField && fv > maxFLog) maxFLog = fv;
        }

        if (finiteCount === 0 || (hasWeight && !Number.isFinite(maxWLog))) {
          values[rowOff + ix] = Number.NaN;
          continue;
        }

        let num = 0;
        let den = 0;
        for (let k = depthStart; k <= depthEnd; k++) {
          const idx = voxelIndex(axis, ix, iy, k, nx, ny);
          const fv = decodeVoxel(cube, idx, isU8, hasRange, lo, span, hi);
          if (!Number.isFinite(fv)) continue;
          let wRel = 1;
          if (hasWeight) {
            const wv = decodeVoxel(weightCube!, idx, wIsU8, wHasRange, wLo, wSpan, wHi);
            if (!Number.isFinite(wv)) continue;
            wRel = Math.pow(10, wv - maxWLog);
          }
          const fRel = isLogField ? Math.pow(10, fv - maxFLog) : fv * linScale;
          num += wRel * fRel;
          den += wRel;
        }

        let out = Number.NaN;
        if (den > 0) {
          if (isLogField) {
            // Threshold at IEEE 754 float64 smallest normal (2^-1022) so subnormal wRel * fRel also uses combined log-sum-exp.
            if (num >= 2.2250738585072014e-308) {
              const cand = maxFLog + Math.log10(num / den);
              if (Number.isFinite(cand)) out = cand;
            } else {
              // Recover exact ratio via combined log-sum-exp when wRel * fRel underflowed or became subnormal.
              let maxNumTerm = -Infinity;
              for (let k = depthStart; k <= depthEnd; k++) {
                const idx = voxelIndex(axis, ix, iy, k, nx, ny);
                const fv = decodeVoxel(cube, idx, isU8, hasRange, lo, span, hi);
                if (!Number.isFinite(fv)) continue;
                const wv = hasWeight ? decodeVoxel(weightCube!, idx, wIsU8, wHasRange, wLo, wSpan, wHi) : 0;
                if (!Number.isFinite(wv)) continue;
                const numTerm = wv + fv;
                if (Number.isFinite(numTerm) && numTerm > maxNumTerm) maxNumTerm = numTerm;
              }
              if (Number.isFinite(maxNumTerm)) {
                let numRel = 0;
                for (let k = depthStart; k <= depthEnd; k++) {
                  const idx = voxelIndex(axis, ix, iy, k, nx, ny);
                  const fv = decodeVoxel(cube, idx, isU8, hasRange, lo, span, hi);
                  if (!Number.isFinite(fv)) continue;
                  const wv = hasWeight ? decodeVoxel(weightCube!, idx, wIsU8, wHasRange, wLo, wSpan, wHi) : 0;
                  if (!Number.isFinite(wv)) continue;
                  const numTerm = wv + fv;
                  if (Number.isFinite(numTerm)) numRel += Math.pow(10, numTerm - maxNumTerm);
                }
                if (numRel > 0) {
                  const denLog = (hasWeight ? maxWLog : 0) + Math.log10(den);
                  const cand = maxNumTerm + Math.log10(numRel) - denLog;
                  if (Number.isFinite(cand)) out = cand;
                }
              }
            }
          } else {
            const cand = num / den;
            if (Number.isFinite(cand)) out = cand;
          }
        }
        values[rowOff + ix] = out;
        if (Number.isFinite(out)) {
          if (out < minVal) minVal = out;
          if (out > maxVal) maxVal = out;
        }
      }
    }
  }

  if (!Number.isFinite(minVal) || !Number.isFinite(maxVal)) {
    minVal = 0;
    maxVal = 0;
  }

  return {
    width,
    height,
    values,
    axis,
    mode,
    sliceIndex: centerIndex,
    depthStart,
    depthEnd,
    depthTotal,
    minVal,
    maxVal,
  };
}

function log10Add(a: number, b: number): number {
  const fa = Number.isFinite(a);
  const fb = Number.isFinite(b);
  if (!fa) return fb ? b : Number.NaN;
  if (!fb) return a;
  const hi = a >= b ? a : b;
  const lo = a >= b ? b : a;
  const diff = lo - hi;
  if (diff < -300) return hi;
  return hi + Math.log10(1 + Math.pow(10, diff));
}

function bilinearSampleLog10(
  grid: Float64Array,
  subW: number,
  subH: number,
  xOff: number,
  yOff: number,
  ux: number,
  uy: number,
): number {
  const xMin = xOff;
  const xMax = xOff + subW - 1;
  const yMin = yOff;
  const yMax = yOff + subH - 1;
  const x0 = Math.max(xMin, Math.min(xMax, Math.floor(ux)));
  const x1 = Math.max(xMin, Math.min(xMax, x0 + 1));
  const y0 = Math.max(yMin, Math.min(yMax, Math.floor(uy)));
  const y1 = Math.max(yMin, Math.min(yMax, y0 + 1));
  const fx = Math.max(0, Math.min(1, ux - x0));
  const fy = Math.max(0, Math.min(1, uy - y0));

  const w00 = (1 - fx) * (1 - fy);
  const w10 = fx * (1 - fy);
  const w01 = (1 - fx) * fy;
  const w11 = fx * fy;

  const v00 = grid[(y0 - yOff) * subW + (x0 - xOff)];
  const v10 = grid[(y0 - yOff) * subW + (x1 - xOff)];
  const v01 = grid[(y1 - yOff) * subW + (x0 - xOff)];
  const v11 = grid[(y1 - yOff) * subW + (x1 - xOff)];

  let maxLog = -Infinity;
  if (w00 > 0 && Number.isFinite(v00) && v00 > maxLog) maxLog = v00;
  if (w10 > 0 && Number.isFinite(v10) && v10 > maxLog) maxLog = v10;
  if (w01 > 0 && Number.isFinite(v01) && v01 > maxLog) maxLog = v01;
  if (w11 > 0 && Number.isFinite(v11) && v11 > maxLog) maxLog = v11;
  if (!Number.isFinite(maxLog)) return Number.NaN;

  let sum = 0;
  if (w00 > 0 && Number.isFinite(v00)) sum += w00 * Math.pow(10, v00 - maxLog);
  if (w10 > 0 && Number.isFinite(v10)) sum += w10 * Math.pow(10, v10 - maxLog);
  if (w01 > 0 && Number.isFinite(v01)) sum += w01 * Math.pow(10, v01 - maxLog);
  if (w11 > 0 && Number.isFinite(v11)) sum += w11 * Math.pow(10, v11 - maxLog);
  return sum > 0 ? maxLog + Math.log10(sum) : Number.NaN;
}

/**
 * Compute an untruncated nested `L0 + Lk` 2D projection on the finer cube's pixel grid:
 * - Inner LOS segment `[-fineHalfKpc, +fineHalfKpc]` is integrated through `fineCube` at fine resolution.
 * - Outer LOS segments `[-coarseHalfKpc, -fineHalfKpc]` and `[+fineHalfKpc, +coarseHalfKpc]` are
 *   integrated through `coarseCube` with exact fractional voxel overlap at `±fineHalfKpc`.
 *
 * Guarantees that for `column` maps, total path length is `2 * coarseHalfKpc` and a uniform-density
 * medium reproduces the exact L0 column density to machine precision at every nested zoom level.
 */
export function computeNestedVolumeProjection2D(
  coarseCube: VolumeCubeData,
  coarseNx: number,
  coarseNy: number,
  coarseNz: number,
  coarseHalfKpc: number,
  coarsePhysicalRange: readonly [number, number] | null | undefined,
  fineCube: VolumeCubeData,
  fineNx: number,
  fineNy: number,
  fineNz: number,
  fineHalfKpc: number,
  finePhysicalRange: readonly [number, number] | null | undefined,
  axis: Volume2DAxis,
  mode: Volume2DProjectionMode,
  coarseWeightCube?: VolumeCubeData | null,
  fineWeightCube?: VolumeCubeData | null,
  options: NestedVolumeProjectionOptions = {},
): Volume2DResult {
  validateCubeDims(coarseCube, coarseNx, coarseNy, coarseNz);
  validateCubeDims(fineCube, fineNx, fineNy, fineNz);
  if (coarseWeightCube) validateCubeDims(coarseWeightCube, coarseNx, coarseNy, coarseNz);
  if (fineWeightCube) validateCubeDims(fineWeightCube, fineNx, fineNy, fineNz);
  if (!Number.isFinite(coarseHalfKpc) || coarseHalfKpc <= 0) {
    throw new Error(`Invalid coarseHalfKpc=${coarseHalfKpc}; expected finite positive number`);
  }
  if (!Number.isFinite(fineHalfKpc) || fineHalfKpc <= 0) {
    throw new Error(`Invalid fineHalfKpc=${fineHalfKpc}; expected finite positive number`);
  }

  const opts = options ?? {};
  const fineGeom = resolveAxisGeometry(fineNx, fineNy, fineNz, axis);
  const fineVoxelZ = (2 * fineHalfKpc) / fineGeom.depthTotal;

  // If the fine cube spans at least the coarse half-extent, there is no outer LOS segment.
  if (fineHalfKpc >= coarseHalfKpc) {
    return computeVolumeProjection2D(
      fineCube,
      fineNx,
      fineNy,
      fineNz,
      axis,
      mode,
      fineVoxelZ,
      finePhysicalRange,
      fineWeightCube,
      {
        weightPhysicalRange: opts.fineWeightPhysicalRange ?? finePhysicalRange,
        isLogField: opts.isLogField,
      },
    );
  }

  const coarseGeom = resolveAxisGeometry(coarseNx, coarseNy, coarseNz, axis);
  const coarseVoxelX = (2 * coarseHalfKpc) / coarseGeom.width;
  const coarseVoxelY = (2 * coarseHalfKpc) / coarseGeom.height;
  const coarseVoxelZ = (2 * coarseHalfKpc) / coarseGeom.depthTotal;
  const fineVoxelX = (2 * fineHalfKpc) / fineGeom.width;
  const fineVoxelY = (2 * fineHalfKpc) / fineGeom.height;

  // Exact outer path lengths along coarse LOS voxels outside [-fineHalfKpc, +fineHalfKpc].
  const outerKIndices: number[] = [];
  const outerLog10DlKpc: number[] = [];
  for (let k0 = 0; k0 < coarseGeom.depthTotal; k0++) {
    const z0 = -coarseHalfKpc + k0 * coarseVoxelZ;
    const z1 = z0 + coarseVoxelZ;
    const innerOverlap = Math.max(0, Math.min(z1, fineHalfKpc) - Math.max(z0, -fineHalfKpc));
    const dl = Math.max(0, coarseVoxelZ - innerOverlap);
    if (dl > 1e-12 * coarseVoxelZ) {
      outerKIndices.push(k0);
      outerLog10DlKpc.push(Math.log10(dl));
    }
  }

  // Subset of coarse (ix0, iy0) pixels overlapping the fine footprint [-fineHalfKpc, +fineHalfKpc]^2.
  const uMinX = (-fineHalfKpc + 0.5 * fineVoxelX + coarseHalfKpc) / coarseVoxelX - 0.5;
  const uMaxX = (fineHalfKpc - 0.5 * fineVoxelX + coarseHalfKpc) / coarseVoxelX - 0.5;
  const uMinY = (-fineHalfKpc + 0.5 * fineVoxelY + coarseHalfKpc) / coarseVoxelY - 0.5;
  const uMaxY = (fineHalfKpc - 0.5 * fineVoxelY + coarseHalfKpc) / coarseVoxelY - 0.5;
  const ix0Min = Math.max(0, Math.min(coarseGeom.width - 1, Math.floor(uMinX)));
  const ix0Max = Math.max(ix0Min, Math.min(coarseGeom.width - 1, Math.ceil(uMaxX)));
  const iy0Min = Math.max(0, Math.min(coarseGeom.height - 1, Math.floor(uMinY)));
  const iy0Max = Math.max(iy0Min, Math.min(coarseGeom.height - 1, Math.ceil(uMaxY)));
  const subW = ix0Max - ix0Min + 1;
  const subH = iy0Max - iy0Min + 1;

  const cIsU8 = coarseCube instanceof Uint8Array;
  const { hasRange: cHasRange, lo: cLo, hi: cHi, span: cSpan } = parsePhysicalRange(coarsePhysicalRange);

  const fIsU8 = fineCube instanceof Uint8Array;
  const { hasRange: fHasRange, lo: fLo, hi: fHi, span: fSpan } = parsePhysicalRange(finePhysicalRange);

  const hasCoarseWeight = coarseWeightCube !== null && coarseWeightCube !== undefined;
  const cwIsU8 = coarseWeightCube instanceof Uint8Array;
  const cwRange =
    opts.coarseWeightPhysicalRange !== undefined ? opts.coarseWeightPhysicalRange : coarsePhysicalRange;
  const { hasRange: cwHasRange, lo: cwLo, hi: cwHi, span: cwSpan } = parsePhysicalRange(cwRange);

  const hasFineWeight = fineWeightCube !== null && fineWeightCube !== undefined;
  const fwIsU8 = fineWeightCube instanceof Uint8Array;
  const fwRange =
    opts.fineWeightPhysicalRange !== undefined ? opts.fineWeightPhysicalRange : finePhysicalRange;
  const { hasRange: fwHasRange, lo: fwLo, hi: fwHi, span: fwSpan } = parsePhysicalRange(fwRange);

  const log10KpcToCm = Math.log10(KPC_TO_CM);
  const log10FineDlKpc = Math.log10(fineVoxelZ);
  const log10FineDlCm = log10FineDlKpc + log10KpcToCm;
  const isLogField = opts.isLogField !== false;

  const fineW = fineGeom.width;
  const fineH = fineGeom.height;
  const fineD = fineGeom.depthTotal;
  const values = new Float64Array(fineW * fineH);
  let minVal = Infinity;
  let maxVal = -Infinity;

  if (mode === 'column') {
    const outerColLog = new Float64Array(subW * subH);
    for (let sy = 0; sy < subH; sy++) {
      const iy0 = iy0Min + sy;
      for (let sx = 0; sx < subW; sx++) {
        const ix0 = ix0Min + sx;
        let maxTerm = -Infinity;
        for (let m = 0; m < outerKIndices.length; m++) {
          const v = decodeVoxel(
            coarseCube,
            voxelIndex(axis, ix0, iy0, outerKIndices[m], coarseNx, coarseNy),
            cIsU8,
            cHasRange,
            cLo,
            cSpan,
            cHi,
          );
          if (Number.isFinite(v)) {
            const term = v + outerLog10DlKpc[m];
            if (Number.isFinite(term) && term > maxTerm) maxTerm = term;
          }
        }
        if (!Number.isFinite(maxTerm)) {
          outerColLog[sy * subW + sx] = Number.NaN;
          continue;
        }
        let sumRel = 0;
        for (let m = 0; m < outerKIndices.length; m++) {
          const v = decodeVoxel(
            coarseCube,
            voxelIndex(axis, ix0, iy0, outerKIndices[m], coarseNx, coarseNy),
            cIsU8,
            cHasRange,
            cLo,
            cSpan,
            cHi,
          );
          if (Number.isFinite(v)) {
            const term = v + outerLog10DlKpc[m];
            if (Number.isFinite(term)) sumRel += Math.pow(10, term - maxTerm);
          }
        }
        const outerVal = sumRel > 0 ? maxTerm + Math.log10(sumRel) + log10KpcToCm : Number.NaN;
        outerColLog[sy * subW + sx] = Number.isFinite(outerVal) ? outerVal : Number.NaN;
      }
    }

    for (let iy = 0; iy < fineH; iy++) {
      const yKpc = -fineHalfKpc + (iy + 0.5) * fineVoxelY;
      const uy = (yKpc + coarseHalfKpc) / coarseVoxelY - 0.5;
      const rowOff = iy * fineW;
      for (let ix = 0; ix < fineW; ix++) {
        let maxLog = -Infinity;
        for (let k = 0; k < fineD; k++) {
          const v = decodeVoxel(fineCube, voxelIndex(axis, ix, iy, k, fineNx, fineNy), fIsU8, fHasRange, fLo, fSpan, fHi);
          if (Number.isFinite(v) && v > maxLog) maxLog = v;
        }
        let innerColLog = Number.NaN;
        if (Number.isFinite(maxLog)) {
          let sumRel = 0;
          for (let k = 0; k < fineD; k++) {
            const v = decodeVoxel(fineCube, voxelIndex(axis, ix, iy, k, fineNx, fineNy), fIsU8, fHasRange, fLo, fSpan, fHi);
            if (Number.isFinite(v)) sumRel += Math.pow(10, v - maxLog);
          }
          if (sumRel > 0) {
            const cand = maxLog + Math.log10(sumRel) + log10FineDlCm;
            if (Number.isFinite(cand)) innerColLog = cand;
          }
        }
        const xKpc = -fineHalfKpc + (ix + 0.5) * fineVoxelX;
        const ux = (xKpc + coarseHalfKpc) / coarseVoxelX - 0.5;
        const outerInterp = bilinearSampleLog10(outerColLog, subW, subH, ix0Min, iy0Min, ux, uy);
        const rawOut = log10Add(outerInterp, innerColLog);
        const out = Number.isFinite(rawOut) ? rawOut : Number.NaN;
        values[rowOff + ix] = out;
        if (Number.isFinite(out)) {
          if (out < minVal) minVal = out;
          if (out > maxVal) maxVal = out;
        }
      }
    }
  } else if (mode === 'max') {
    const outerMaxGrid = new Float64Array(subW * subH);
    for (let sy = 0; sy < subH; sy++) {
      const iy0 = iy0Min + sy;
      for (let sx = 0; sx < subW; sx++) {
        const ix0 = ix0Min + sx;
        let peak = -Infinity;
        for (let m = 0; m < outerKIndices.length; m++) {
          const v = decodeVoxel(
            coarseCube,
            voxelIndex(axis, ix0, iy0, outerKIndices[m], coarseNx, coarseNy),
            cIsU8,
            cHasRange,
            cLo,
            cSpan,
            cHi,
          );
          if (Number.isFinite(v) && v > peak) peak = v;
        }
        outerMaxGrid[sy * subW + sx] = Number.isFinite(peak) ? peak : Number.NaN;
      }
    }

    for (let iy = 0; iy < fineH; iy++) {
      const yKpc = -fineHalfKpc + (iy + 0.5) * fineVoxelY;
      const iy0 = Math.max(iy0Min, Math.min(iy0Max, Math.floor((yKpc + coarseHalfKpc) / coarseVoxelY)));
      const rowOff = iy * fineW;
      for (let ix = 0; ix < fineW; ix++) {
        let peak = -Infinity;
        for (let k = 0; k < fineD; k++) {
          const v = decodeVoxel(fineCube, voxelIndex(axis, ix, iy, k, fineNx, fineNy), fIsU8, fHasRange, fLo, fSpan, fHi);
          if (Number.isFinite(v) && v > peak) peak = v;
        }
        const xKpc = -fineHalfKpc + (ix + 0.5) * fineVoxelX;
        const ix0 = Math.max(ix0Min, Math.min(ix0Max, Math.floor((xKpc + coarseHalfKpc) / coarseVoxelX)));
        const outerPeak = outerMaxGrid[(iy0 - iy0Min) * subW + (ix0 - ix0Min)];
        let out = Number.NaN;
        if (Number.isFinite(peak) && Number.isFinite(outerPeak)) {
          out = peak >= outerPeak ? peak : outerPeak;
        } else if (Number.isFinite(peak)) {
          out = peak;
        } else if (Number.isFinite(outerPeak)) {
          out = outerPeak;
        }
        values[rowOff + ix] = out;
        if (Number.isFinite(out)) {
          if (out < minVal) minVal = out;
          if (out > maxVal) maxVal = out;
        }
      }
    }
  } else {
    // mode === 'density_weighted'
    const outerDenLog = new Float64Array(subW * subH);
    const outerNumOrMean = new Float64Array(subW * subH);

    for (let sy = 0; sy < subH; sy++) {
      const iy0 = iy0Min + sy;
      for (let sx = 0; sx < subW; sx++) {
        const ix0 = ix0Min + sx;
        let maxDenTerm = -Infinity;
        let maxNumTerm = -Infinity;
        let finiteCount = 0;

        for (let m = 0; m < outerKIndices.length; m++) {
          const idx = voxelIndex(axis, ix0, iy0, outerKIndices[m], coarseNx, coarseNy);
          const fv = decodeVoxel(coarseCube, idx, cIsU8, cHasRange, cLo, cSpan, cHi);
          if (!Number.isFinite(fv)) continue;
          let wv = 0;
          if (hasCoarseWeight) {
            wv = decodeVoxel(coarseWeightCube!, idx, cwIsU8, cwHasRange, cwLo, cwSpan, cwHi);
            if (!Number.isFinite(wv)) continue;
          }
          const denTerm = wv + outerLog10DlKpc[m];
          if (!Number.isFinite(denTerm)) continue;
          if (isLogField) {
            const numTerm = denTerm + fv;
            if (!Number.isFinite(numTerm)) continue;
            if (numTerm > maxNumTerm) maxNumTerm = numTerm;
          }
          if (denTerm > maxDenTerm) maxDenTerm = denTerm;
          finiteCount++;
        }

        const cellIdx = sy * subW + sx;
        if (finiteCount === 0 || !Number.isFinite(maxDenTerm)) {
          outerDenLog[cellIdx] = Number.NaN;
          outerNumOrMean[cellIdx] = Number.NaN;
          continue;
        }

        let denRel = 0;
        let numRel = 0;
        for (let m = 0; m < outerKIndices.length; m++) {
          const idx = voxelIndex(axis, ix0, iy0, outerKIndices[m], coarseNx, coarseNy);
          const fv = decodeVoxel(coarseCube, idx, cIsU8, cHasRange, cLo, cSpan, cHi);
          if (!Number.isFinite(fv)) continue;
          let wv = 0;
          if (hasCoarseWeight) {
            wv = decodeVoxel(coarseWeightCube!, idx, cwIsU8, cwHasRange, cwLo, cwSpan, cwHi);
            if (!Number.isFinite(wv)) continue;
          }
          const denTerm = wv + outerLog10DlKpc[m];
          if (!Number.isFinite(denTerm)) continue;
          const wRel = Math.pow(10, denTerm - maxDenTerm);
          if (isLogField) {
            const numTerm = denTerm + fv;
            if (!Number.isFinite(numTerm)) continue;
            denRel += wRel;
            numRel += Math.pow(10, numTerm - maxNumTerm);
          } else {
            denRel += wRel;
            numRel += wRel * fv;
          }
        }

        const denVal = denRel > 0 ? maxDenTerm + Math.log10(denRel) : Number.NaN;
        outerDenLog[cellIdx] = Number.isFinite(denVal) ? denVal : Number.NaN;
        if (isLogField) {
          const numVal = numRel > 0 ? maxNumTerm + Math.log10(numRel) : Number.NaN;
          outerNumOrMean[cellIdx] = Number.isFinite(numVal) ? numVal : Number.NaN;
        } else {
          const meanVal = denRel > 0 ? numRel / denRel : Number.NaN;
          outerNumOrMean[cellIdx] = Number.isFinite(meanVal) ? meanVal : Number.NaN;
        }
      }
    }

    for (let iy = 0; iy < fineH; iy++) {
      const yKpc = -fineHalfKpc + (iy + 0.5) * fineVoxelY;
      const uy = (yKpc + coarseHalfKpc) / coarseVoxelY - 0.5;
      const iy0Near = Math.max(iy0Min, Math.min(iy0Max, Math.floor((yKpc + coarseHalfKpc) / coarseVoxelY)));
      const rowOff = iy * fineW;
      for (let ix = 0; ix < fineW; ix++) {
        let maxDenTerm = -Infinity;
        let maxNumTerm = -Infinity;
        let finiteCount = 0;

        for (let k = 0; k < fineD; k++) {
          const idx = voxelIndex(axis, ix, iy, k, fineNx, fineNy);
          const fv = decodeVoxel(fineCube, idx, fIsU8, fHasRange, fLo, fSpan, fHi);
          if (!Number.isFinite(fv)) continue;
          let wv = 0;
          if (hasFineWeight) {
            wv = decodeVoxel(fineWeightCube!, idx, fwIsU8, fwHasRange, fwLo, fwSpan, fwHi);
            if (!Number.isFinite(wv)) continue;
          }
          const denTerm = wv + log10FineDlKpc;
          if (!Number.isFinite(denTerm)) continue;
          if (isLogField) {
            const numTerm = denTerm + fv;
            if (!Number.isFinite(numTerm)) continue;
            if (numTerm > maxNumTerm) maxNumTerm = numTerm;
          }
          if (denTerm > maxDenTerm) maxDenTerm = denTerm;
          finiteCount++;
        }

        let innerDenLog = Number.NaN;
        let innerNumOrMean = Number.NaN;
        if (finiteCount > 0 && Number.isFinite(maxDenTerm)) {
          let denRel = 0;
          let numRel = 0;
          for (let k = 0; k < fineD; k++) {
            const idx = voxelIndex(axis, ix, iy, k, fineNx, fineNy);
            const fv = decodeVoxel(fineCube, idx, fIsU8, fHasRange, fLo, fSpan, fHi);
            if (!Number.isFinite(fv)) continue;
            let wv = 0;
            if (hasFineWeight) {
              wv = decodeVoxel(fineWeightCube!, idx, fwIsU8, fwHasRange, fwLo, fwSpan, fwHi);
              if (!Number.isFinite(wv)) continue;
            }
            const denTerm = wv + log10FineDlKpc;
            if (!Number.isFinite(denTerm)) continue;
            const wRel = Math.pow(10, denTerm - maxDenTerm);
            if (isLogField) {
              const numTerm = denTerm + fv;
              if (!Number.isFinite(numTerm)) continue;
              denRel += wRel;
              numRel += Math.pow(10, numTerm - maxNumTerm);
            } else {
              denRel += wRel;
              numRel += wRel * fv;
            }
          }
          if (denRel > 0) {
            const dCand = maxDenTerm + Math.log10(denRel);
            innerDenLog = Number.isFinite(dCand) ? dCand : Number.NaN;
            if (isLogField) {
              const nCand = numRel > 0 ? maxNumTerm + Math.log10(numRel) : Number.NaN;
              innerNumOrMean = Number.isFinite(nCand) ? nCand : Number.NaN;
            } else {
              const mCand = numRel / denRel;
              innerNumOrMean = Number.isFinite(mCand) ? mCand : Number.NaN;
            }
          }
        }

        const xKpc = -fineHalfKpc + (ix + 0.5) * fineVoxelX;
        const ux = (xKpc + coarseHalfKpc) / coarseVoxelX - 0.5;
        let out = Number.NaN;
        if (isLogField) {
          const outDen = bilinearSampleLog10(outerDenLog, subW, subH, ix0Min, iy0Min, ux, uy);
          const outNum = bilinearSampleLog10(outerNumOrMean, subW, subH, ix0Min, iy0Min, ux, uy);
          const totalDen = log10Add(outDen, innerDenLog);
          const totalNum = log10Add(outNum, innerNumOrMean);
          if (Number.isFinite(totalDen) && Number.isFinite(totalNum)) {
            const cand = totalNum - totalDen;
            if (Number.isFinite(cand)) out = cand;
          }
        } else {
          const ix0Near = Math.max(ix0Min, Math.min(ix0Max, Math.floor((xKpc + coarseHalfKpc) / coarseVoxelX)));
          const cellIdx = (iy0Near - iy0Min) * subW + (ix0Near - ix0Min);
          const outDen = outerDenLog[cellIdx];
          const outMean = outerNumOrMean[cellIdx];
          const hasOut = Number.isFinite(outDen) && Number.isFinite(outMean);
          const hasIn = Number.isFinite(innerDenLog) && Number.isFinite(innerNumOrMean);
          if (hasOut && hasIn) {
            const maxD = Math.max(outDen, innerDenLog);
            const wOut = Math.pow(10, outDen - maxD);
            const wIn = Math.pow(10, innerDenLog - maxD);
            const cand = (wOut * outMean + wIn * innerNumOrMean) / (wOut + wIn);
            if (Number.isFinite(cand)) out = cand;
          } else if (hasIn) {
            out = innerNumOrMean;
          } else if (hasOut) {
            out = outMean;
          }
        }

        values[rowOff + ix] = out;
        if (Number.isFinite(out)) {
          if (out < minVal) minVal = out;
          if (out > maxVal) maxVal = out;
        }
      }
    }
  }

  if (!Number.isFinite(minVal) || !Number.isFinite(maxVal)) {
    minVal = 0;
    maxVal = 0;
  }

  return {
    width: fineW,
    height: fineH,
    values,
    axis,
    mode,
    sliceIndex: Math.floor(fineD / 2),
    depthStart: 0,
    depthEnd: fineD - 1,
    depthTotal: fineD,
    minVal,
    maxVal,
  };
}

/**
 * Extract the 1-voxel slice from `fineCube` that matches the physical LOS depth of `coarseSliceIndex`
 * in `coarseCube`. Returns `null` if that slice plane lies outside `[-fineHalfKpc, +fineHalfKpc]`.
 */
export function computeNestedVolumeSlice2D(
  coarseDepth: number,
  coarseHalfKpc: number,
  coarseSliceIndex: number,
  fineCube: VolumeCubeData,
  fineNx: number,
  fineNy: number,
  fineNz: number,
  fineHalfKpc: number,
  axis: Volume2DAxis,
  finePhysicalRange?: readonly [number, number] | null,
): Volume2DResult | null {
  if (
    !Number.isInteger(coarseDepth) ||
    coarseDepth < 1 ||
    !Number.isFinite(coarseHalfKpc) ||
    coarseHalfKpc <= 0 ||
    !Number.isFinite(fineHalfKpc) ||
    fineHalfKpc <= 0
  ) {
    return null;
  }
  const kCoarse = clampSliceIndex(coarseSliceIndex, coarseDepth);
  const coarseVoxelZ = (2 * coarseHalfKpc) / coarseDepth;
  const zSliceKpc = -coarseHalfKpc + (kCoarse + 0.5) * coarseVoxelZ;
  if (Math.abs(zSliceKpc) > fineHalfKpc) {
    return null;
  }
  const fineDepth = resolveAxisGeometry(fineNx, fineNy, fineNz, axis).depthTotal;
  const fineVoxelZ = (2 * fineHalfKpc) / fineDepth;
  const fineSliceIdx = clampSliceIndex(Math.floor((zSliceKpc + fineHalfKpc) / fineVoxelZ), fineDepth);
  return computeVolumeSlice2D(fineCube, fineNx, fineNy, fineNz, axis, fineSliceIdx, finePhysicalRange);
}

/**
 * Compute mass-weighted LOS velocity dispersion (`velsigma_los`, km/s) from 3D volume cubes
 * using the exact law of total variance:
 *   `v_mean = sum_k (w_k * v_k) / sum_k w_k`
 *   `sigma_los = sqrt(max(0, sum_k (w_k * ((v_k - v_mean)^2 + sigma_k^2)) / sum_k w_k))`
 *
 * `velCube` and `sigCube` are linear km/s cubes; `weightCube` is a log10 mass-density (`rho`) cube.
 */
export function computeVolumeVelSigma2D(
  velCube: VolumeCubeData,
  sigCube: VolumeCubeData,
  weightCube: VolumeCubeData,
  nx: number,
  ny: number,
  nz: number,
  axis: Volume2DAxis,
  velRange: readonly [number, number] | null,
  sigRange: readonly [number, number] | null,
  weightRange: readonly [number, number] | null,
  options: { sliceIndex?: number; depthFrac?: number } = {},
): Volume2DResult {
  validateCubeDims(velCube, nx, ny, nz);
  validateCubeDims(sigCube, nx, ny, nz);
  validateCubeDims(weightCube, nx, ny, nz);
  const opts = options ?? {};
  const { width, height, depthTotal } = resolveAxisGeometry(nx, ny, nz, axis);
  const { depthStart, depthEnd, centerIndex } = resolveSlabBounds(
    depthTotal,
    opts.depthFrac ?? 1.0,
    opts.sliceIndex,
  );

  const vIsU8 = velCube instanceof Uint8Array;
  const { hasRange: vHasRange, lo: vLo, hi: vHi, span: vSpan } = parsePhysicalRange(velRange);

  const sIsU8 = sigCube instanceof Uint8Array;
  const { hasRange: sHasRange, lo: sLo, hi: sHi, span: sSpan } = parsePhysicalRange(sigRange);

  const wIsU8 = weightCube instanceof Uint8Array;
  const { hasRange: wHasRange, lo: wLo, hi: wHi, span: wSpan } = parsePhysicalRange(weightRange);

  const values = new Float64Array(width * height);
  let minVal = Infinity;
  let maxVal = -Infinity;

  for (let iy = 0; iy < height; iy++) {
    const rowOff = iy * width;
    for (let ix = 0; ix < width; ix++) {
      let maxWLog = -Infinity;
      for (let k = depthStart; k <= depthEnd; k++) {
        const idx = voxelIndex(axis, ix, iy, k, nx, ny);
        const vv = decodeVoxel(velCube, idx, vIsU8, vHasRange, vLo, vSpan, vHi);
        const wv = decodeVoxel(weightCube, idx, wIsU8, wHasRange, wLo, wSpan, wHi);
        if (Number.isFinite(vv) && Number.isFinite(wv) && wv > maxWLog) {
          maxWLog = wv;
        }
      }
      if (!Number.isFinite(maxWLog)) {
        values[rowOff + ix] = Number.NaN;
        continue;
      }

      let sumW = 0;
      let sumWV = 0;
      for (let k = depthStart; k <= depthEnd; k++) {
        const idx = voxelIndex(axis, ix, iy, k, nx, ny);
        const vv = decodeVoxel(velCube, idx, vIsU8, vHasRange, vLo, vSpan, vHi);
        const wv = decodeVoxel(weightCube, idx, wIsU8, wHasRange, wLo, wSpan, wHi);
        if (!Number.isFinite(vv) || !Number.isFinite(wv)) continue;
        const wRel = Math.pow(10, wv - maxWLog);
        sumW += wRel;
        sumWV += wRel * vv;
      }
      if (!(sumW > 0) || !Number.isFinite(sumWV)) {
        values[rowOff + ix] = Number.NaN;
        continue;
      }
      const vMean = sumWV / sumW;

      let sumWVar = 0;
      for (let k = depthStart; k <= depthEnd; k++) {
        const idx = voxelIndex(axis, ix, iy, k, nx, ny);
        const vv = decodeVoxel(velCube, idx, vIsU8, vHasRange, vLo, vSpan, vHi);
        const wv = decodeVoxel(weightCube, idx, wIsU8, wHasRange, wLo, wSpan, wHi);
        if (!Number.isFinite(vv) || !Number.isFinite(wv)) continue;
        const svRaw = decodeVoxel(sigCube, idx, sIsU8, sHasRange, sLo, sSpan, sHi);
        const sv = Number.isFinite(svRaw) && svRaw > 0 ? svRaw : 0;
        const wRel = Math.pow(10, wv - maxWLog);
        const dv = vv - vMean;
        sumWVar += wRel * (dv * dv + sv * sv);
      }

      const rawOut = Math.sqrt(Math.max(0, sumWVar / sumW));
      const out = Number.isFinite(rawOut) ? rawOut : Number.NaN;
      values[rowOff + ix] = out;
      if (Number.isFinite(out)) {
        if (out < minVal) minVal = out;
        if (out > maxVal) maxVal = out;
      }
    }
  }

  if (!Number.isFinite(minVal) || !Number.isFinite(maxVal)) {
    minVal = 0;
    maxVal = 0;
  }

  return {
    width,
    height,
    values,
    axis,
    mode: 'density_weighted',
    sliceIndex: centerIndex,
    depthStart,
    depthEnd,
    depthTotal,
    minVal,
    maxVal,
  };
}

export interface VolumePvSlitInput {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  width_px: number;
}

export interface VolumePvSliceResult {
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

/**
 * Compute a cell-mass-weighted Position-Velocity (PV) diagram in `Msun / (kpc km/s)` directly
 * from a hosted viz pack's `rho` (log10 `Msun / kpc^3`), `v_los` (linear `km/s`), and
 * within-voxel `sigma_v` (linear `km/s`) cubes — matching `extract_snapshot_pv_slice` geometry
 * without ever touching the server's demo snapshot.
 */
export function computeVolumePvSlice(params: {
  rhoCube: VolumeCubeData;
  velCube: VolumeCubeData;
  sigCube: VolumeCubeData;
  nx: number;
  ny: number;
  nz: number;
  axis: Volume2DAxis;
  halfExtentKpc: number;
  rhoRange: readonly [number, number] | null;
  velRange: readonly [number, number] | null;
  sigRange: readonly [number, number] | null;
  velSign?: 1 | -1;
  slit: VolumePvSlitInput;
  mapWidth: number;
  mapHeight: number;
  distanceMpc?: number;
}): VolumePvSliceResult {
  const {
    rhoCube,
    velCube,
    sigCube,
    nx,
    ny,
    nz,
    axis,
    halfExtentKpc,
    rhoRange,
    velRange,
    sigRange,
    slit,
  } = params;
  validateCubeDims(rhoCube, nx, ny, nz);
  validateCubeDims(velCube, nx, ny, nz);
  validateCubeDims(sigCube, nx, ny, nz);

  if (!slit) {
    throw new Error('PV slit must be provided');
  }
  if (!Number.isFinite(halfExtentKpc)) {
    throw new Error(`Invalid halfExtentKpc=${halfExtentKpc}; expected finite number`);
  }

  const { width, height, depthTotal } = resolveAxisGeometry(nx, ny, nz, axis);
  const mw = Number.isFinite(params.mapWidth) && params.mapWidth > 0 ? params.mapWidth : width;
  const mh = Number.isFinite(params.mapHeight) && params.mapHeight > 0 ? params.mapHeight : height;
  const dxPx = slit.x1 - slit.x0;
  const dyPx = slit.y1 - slit.y0;
  const lengthPx = Math.hypot(dxPx, dyPx);
  if (!Number.isFinite(lengthPx) || lengthPx < 1e-3) {
    throw new Error('PV slit length must be > 0 pixels');
  }
  const widthPx = Math.min(256, Math.max(1e-3, Number.isFinite(slit.width_px) ? slit.width_px : 5));
  const halfKpc = Math.max(1e-6, halfExtentKpc);

  const pxToU = (x: number) => ((x / mw) * 2 - 1) * halfKpc;
  const pyToV = (y: number) => ((y / mh) * 2 - 1) * halfKpc;
  const u0 = pxToU(slit.x0);
  const v0 = pyToV(slit.y0);
  const u1 = pxToU(slit.x1);
  const v1 = pyToV(slit.y1);
  const du = u1 - u0;
  const dv = v1 - v0;
  const lengthKpc = Math.hypot(du, dv);
  if (!Number.isFinite(lengthKpc) || lengthKpc < 1e-6) {
    throw new Error('PV slit physical length must be > 0 kpc');
  }
  const tx = du / lengthKpc;
  const ty = dv / lengthKpc;
  const nxPerp = -ty;
  const nyPerp = tx;

  const pixKpc = (2 * halfKpc) / Math.max(mw, mh);
  const nPos = Math.max(16, Math.min(128, Math.round(lengthPx) + 1));
  const nVel = 64;
  const dsKpc = lengthKpc / (nPos - 1);
  const halfSlitKpc = Math.max(0.5 * widthPx * pixKpc, 0.75 * pixKpc);
  const voxelKpc = (2 * halfKpc) / Math.max(nx, ny, nz);
  const voxelVolKpc3 = voxelKpc * voxelKpc * voxelKpc;
  const velSign = params.velSign === -1 ? -1 : 1;

  const rIsU8 = rhoCube instanceof Uint8Array;
  const { hasRange: rHasRange, lo: rLo, hi: rHi, span: rSpan } = parsePhysicalRange(rhoRange);

  const vIsU8 = velCube instanceof Uint8Array;
  const { hasRange: vHasRange, lo: vLo, hi: vHi, span: vSpan } = parsePhysicalRange(velRange);

  const sIsU8 = sigCube instanceof Uint8Array;
  const { hasRange: sHasRange, lo: sLo, hi: sHi, span: sSpan } = parsePhysicalRange(sigRange);

  // Collect sky pixels inside the oriented slit and estimate velocity range from their mass-weighted RMS.
  const slitPixels: Array<{ ix: number; iy: number; ip: number }> = [];
  let sumM = 0;
  let sumMV = 0;
  let sumMV2 = 0;

  for (let iy = 0; iy < height; iy++) {
    const vKpc = -halfKpc + ((iy + 0.5) / height) * (2 * halfKpc);
    const dvC = vKpc - v0;
    for (let ix = 0; ix < width; ix++) {
      const uKpc = -halfKpc + ((ix + 0.5) / width) * (2 * halfKpc);
      const duC = uKpc - u0;
      const sKpc = duC * tx + dvC * ty;
      if (sKpc < -0.5 * dsKpc || sKpc > lengthKpc + 0.5 * dsKpc) continue;
      const dPerp = Math.abs(duC * nxPerp + dvC * nyPerp);
      if (dPerp > halfSlitKpc) continue;
      const ip = Math.max(0, Math.min(nPos - 1, Math.round(sKpc / dsKpc)));
      slitPixels.push({ ix, iy, ip });

      for (let k = 0; k < depthTotal; k++) {
        const idx = voxelIndex(axis, ix, iy, k, nx, ny);
        const rLog = decodeVoxel(rhoCube, idx, rIsU8, rHasRange, rLo, rSpan, rHi);
        const vRaw = decodeVoxel(velCube, idx, vIsU8, vHasRange, vLo, vSpan, vHi);
        if (!Number.isFinite(rLog) || !Number.isFinite(vRaw)) continue;
        const m = Math.pow(10, rLog) * voxelVolKpc3;
        if (!(m > 0) || !Number.isFinite(m)) continue;
        const sRaw = decodeVoxel(sigCube, idx, sIsU8, sHasRange, sLo, sSpan, sHi);
        const sig = Number.isFinite(sRaw) && sRaw > 0 ? sRaw : 0;
        const vv = vRaw * velSign;
        sumM += m;
        sumMV += m * vv;
        sumMV2 += m * (vv * vv + sig * sig);
      }
    }
  }

  const hasStats = sumM > 0 && Number.isFinite(sumM) && Number.isFinite(sumMV) && Number.isFinite(sumMV2);
  const vMeanGlobal = hasStats ? sumMV / sumM : 0;
  const vVarGlobal = hasStats ? Math.max(0, sumMV2 / sumM - vMeanGlobal * vMeanGlobal) : 150 * 150;
  const vRms = Number.isFinite(vVarGlobal) ? Math.sqrt(vVarGlobal) : 150;
  const vHalfRaw = Math.max(vRms * 3, Math.abs(vMeanGlobal) + vRms * 2);
  const vHalf = Number.isFinite(vHalfRaw) ? Math.max(250, Math.min(2000, vHalfRaw)) : 250;
  const dvKms = (2 * vHalf) / (nVel - 1);
  const velocityKms: number[] = new Array(nVel);
  for (let iv = 0; iv < nVel; iv++) {
    velocityKms[iv] = -vHalf + iv * dvKms;
  }

  const grid = new Float64Array(nVel * nPos);
  const minSigKms = Math.max(0.5 * dvKms, 1.0);
  const invBinArea = 1.0 / (dsKpc * dvKms);
  const vWeights = new Float64Array(nVel);

  if (Number.isFinite(invBinArea) && invBinArea > 0) {
    for (let p = 0; p < slitPixels.length; p++) {
      const { ix, iy, ip } = slitPixels[p];
      for (let k = 0; k < depthTotal; k++) {
        const idx = voxelIndex(axis, ix, iy, k, nx, ny);
        const rLog = decodeVoxel(rhoCube, idx, rIsU8, rHasRange, rLo, rSpan, rHi);
        const vRaw = decodeVoxel(velCube, idx, vIsU8, vHasRange, vLo, vSpan, vHi);
        if (!Number.isFinite(rLog) || !Number.isFinite(vRaw)) continue;
        const m = Math.pow(10, rLog) * voxelVolKpc3;
        if (!(m > 0) || !Number.isFinite(m)) continue;
        const sRaw = decodeVoxel(sigCube, idx, sIsU8, sHasRange, sLo, sSpan, sHi);
        const sig = Math.max(minSigKms, Number.isFinite(sRaw) && sRaw > 0 ? sRaw : 0);
        const vCenter = vRaw * velSign;

        const ivLo = Math.max(0, Math.floor((vCenter - 3.5 * sig + vHalf) / dvKms));
        const ivHi = Math.min(nVel - 1, Math.ceil((vCenter + 3.5 * sig + vHalf) / dvKms));
        if (ivLo > ivHi) continue;

        const invTwoSig2 = 0.5 / (sig * sig);
        let wSum = 0;
        for (let iv = ivLo; iv <= ivHi; iv++) {
          const d = velocityKms[iv] - vCenter;
          const w = Math.exp(-d * d * invTwoSig2);
          vWeights[iv] = w;
          wSum += w;
        }
        if (!(wSum > 0)) continue;
        const scale = (m * invBinArea) / wSum;
        if (!Number.isFinite(scale)) continue;
        for (let iv = ivLo; iv <= ivHi; iv++) {
          grid[iv * nPos + ip] += scale * vWeights[iv];
        }
      }
    }
  }

  let vmin = Infinity;
  let vmax = -Infinity;
  const values = new Array<number>(nVel * nPos);
  for (let i = 0; i < grid.length; i++) {
    const val = Number.isFinite(grid[i]) ? grid[i] : 0;
    values[i] = val;
    if (val > 0 && val < vmin) vmin = val;
    if (val > vmax) vmax = val;
  }
  if (!Number.isFinite(vmin)) vmin = 0;
  if (!Number.isFinite(vmax) || vmax <= vmin) vmax = vmin + 1;

  const vCentroidKms: Array<number | null> = new Array(nPos);
  for (let ip = 0; ip < nPos; ip++) {
    let wS = 0;
    let wV = 0;
    for (let iv = 0; iv < nVel; iv++) {
      const f = values[iv * nPos + ip];
      if (f > 0) {
        wS += f;
        wV += f * velocityKms[iv];
      }
    }
    vCentroidKms[ip] = wS > 0 && Number.isFinite(wS) && Number.isFinite(wV) ? wV / wS : null;
  }

  const distMpc = Number.isFinite(params.distanceMpc) && (params.distanceMpc as number) > 0 ? (params.distanceMpc as number) : 20;
  const kpcPerArcsec = (distMpc * 1000) / 206264.806;
  const offsetPx: number[] = new Array(nPos);
  const offsetKpc: number[] = new Array(nPos);
  const offsetArcsec: number[] = new Array(nPos);
  for (let ip = 0; ip < nPos; ip++) {
    const frac = ip / (nPos - 1);
    const sK = (frac - 0.5) * lengthKpc;
    offsetPx[ip] = frac * lengthPx;
    offsetKpc[ip] = sK;
    offsetArcsec[ip] = sK / kpcPerArcsec;
  }
  const paRad = Math.atan2(du, dv);
  const slitPaDeg = ((paRad * 180) / Math.PI + 360) % 360;

  return {
    n_pos: nPos,
    n_vel: nVel,
    offset_px: offsetPx,
    offset_kpc: offsetKpc,
    offset_arcsec: offsetArcsec,
    velocity_kms: velocityKms,
    values,
    v_centroid_kms: vCentroidKms,
    vmin,
    vmax,
    slit_length_px: lengthPx,
    slit_length_kpc: lengthKpc,
    slit_pa_deg: slitPaDeg,
    width_px: widthPx,
  };
}

/**
 * Format an honest, human-readable provenance badge for volume-derived 2D maps
 * (e.g. `Volume 256³ Projection`, `Volume 256³ Slice`, `Volume 256³ Weighted Projection`).
 */
export function formatVolume2DProvenance(
  dim: number,
  mode: Volume2DDisplayMode,
  source: 'rust-local' | 'hf-cloud' | 'synthetic' = 'hf-cloud',
): string {
  const safeDim = Number.isInteger(dim) && dim > 0 ? dim : 64;
  const prefix = source === 'synthetic' ? `Synthetic ${safeDim}³` : `Volume ${safeDim}³`;
  if (mode === 'slice') return `${prefix} Slice`;
  if (mode === 'density_weighted') return `${prefix} Weighted Projection`;
  if (mode === 'max') return `${prefix} Max Projection`;
  return `${prefix} Projection`;
}
