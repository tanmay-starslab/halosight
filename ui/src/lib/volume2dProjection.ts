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

function validateCubeDims(cube: VolumeCubeData, nx: number, ny: number, nz: number): void {
  if (!Number.isInteger(nx) || !Number.isInteger(ny) || !Number.isInteger(nz) || nx <= 0 || ny <= 0 || nz <= 0) {
    throw new Error(`Invalid volume dimensions (${nx}, ${ny}, ${nz}); expected positive integers`);
  }
  const expected = nx * ny * nz;
  if (cube.length < expected) {
    throw new Error(`Volume buffer too small: got ${cube.length}, expected at least ${expected}`);
  }
}

function decodeVoxel(
  cube: VolumeCubeData,
  idx: number,
  isU8: boolean,
  hasRange: boolean,
  lo: number,
  span: number,
): number {
  const raw = cube[idx];
  if (!Number.isFinite(raw)) return Number.NaN;
  if (!hasRange) return raw;
  const norm = isU8 ? raw / 255 : raw;
  return lo + norm * span;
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
  if (depthTotal <= 1) return 0;
  const raw = sliceIndex === undefined || !Number.isFinite(sliceIndex)
    ? Math.floor(depthTotal / 2)
    : Math.round(sliceIndex);
  return Math.max(0, Math.min(depthTotal - 1, raw));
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
  const centerIndex = clampSliceIndex(sliceIndex, depthTotal);
  if (depthTotal <= 1) {
    return { depthStart: 0, depthEnd: 0, centerIndex: 0 };
  }
  const frac = Number.isFinite(depthFrac) ? Math.max(1e-6, Math.min(1, depthFrac)) : 1.0;
  if (frac >= 1) {
    return { depthStart: 0, depthEnd: depthTotal - 1, centerIndex };
  }
  const slabCount = Math.max(1, Math.min(depthTotal, Math.round(depthTotal * frac)));
  const halfLow = Math.floor((slabCount - 1) / 2);
  let depthStart = centerIndex - halfLow;
  let depthEnd = depthStart + slabCount - 1;
  if (depthStart < 0) {
    depthStart = 0;
    depthEnd = Math.min(depthTotal - 1, slabCount - 1);
  }
  if (depthEnd >= depthTotal) {
    depthEnd = depthTotal - 1;
    depthStart = Math.max(0, depthTotal - slabCount);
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
  const hasRange =
    physicalRange !== null &&
    physicalRange !== undefined &&
    Number.isFinite(physicalRange[0]) &&
    Number.isFinite(physicalRange[1]);
  const lo = hasRange ? physicalRange[0] : 0;
  const span = hasRange ? physicalRange[1] - physicalRange[0] : 1;
  const scale = Number.isFinite(valueScale) ? valueScale : 1;

  const values = new Float64Array(width * height);
  let minVal = Infinity;
  let maxVal = -Infinity;

  for (let iy = 0; iy < height; iy++) {
    const rowOff = iy * width;
    for (let ix = 0; ix < width; ix++) {
      const idx = voxelIndex(axis, ix, iy, k, nx, ny);
      const rawVal = decodeVoxel(cube, idx, isU8, hasRange, lo, span);
      const val = Number.isFinite(rawVal) ? rawVal * scale : Number.NaN;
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
  const { width, height, depthTotal } = resolveAxisGeometry(nx, ny, nz, axis);
  const { depthStart, depthEnd, centerIndex } = resolveSlabBounds(
    depthTotal,
    options.depthFrac ?? 1.0,
    options.sliceIndex,
  );

  const isU8 = cube instanceof Uint8Array;
  const hasRange =
    physicalRange !== null &&
    physicalRange !== undefined &&
    Number.isFinite(physicalRange[0]) &&
    Number.isFinite(physicalRange[1]);
  const lo = hasRange ? physicalRange[0] : 0;
  const span = hasRange ? physicalRange[1] - physicalRange[0] : 1;

  const hasWeight = weightCube !== null && weightCube !== undefined;
  const wIsU8 = weightCube instanceof Uint8Array;
  const wRange = options.weightPhysicalRange !== undefined ? options.weightPhysicalRange : physicalRange;
  const wHasRange =
    wRange !== null &&
    wRange !== undefined &&
    Number.isFinite(wRange[0]) &&
    Number.isFinite(wRange[1]);
  const wLo = wHasRange ? wRange[0] : 0;
  const wSpan = wHasRange ? wRange[1] - wRange[0] : 1;

  const safeVoxelKpc = Number.isFinite(voxelKpc) && voxelKpc > 0 ? voxelKpc : 1;
  const log10DlCm = Math.log10(safeVoxelKpc * KPC_TO_CM);
  const isLogField = options.isLogField !== false;
  const linScale = !isLogField && Number.isFinite(options.valueScale) ? (options.valueScale as number) : 1;

  const values = new Float64Array(width * height);
  let minVal = Infinity;
  let maxVal = -Infinity;

  if (mode === 'max') {
    for (let iy = 0; iy < height; iy++) {
      const rowOff = iy * width;
      for (let ix = 0; ix < width; ix++) {
        let peak = -Infinity;
        for (let k = depthStart; k <= depthEnd; k++) {
          const rawV = decodeVoxel(cube, voxelIndex(axis, ix, iy, k, nx, ny), isU8, hasRange, lo, span);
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
          const v = decodeVoxel(cube, voxelIndex(axis, ix, iy, k, nx, ny), isU8, hasRange, lo, span);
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
          const v = decodeVoxel(cube, voxelIndex(axis, ix, iy, k, nx, ny), isU8, hasRange, lo, span);
          if (Number.isFinite(v)) {
            sumRel += Math.pow(10, v - maxLog);
          }
        }
        const out = sumRel > 0 ? maxLog + Math.log10(sumRel) + log10DlCm : Number.NaN;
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
          const fv = decodeVoxel(cube, idx, isU8, hasRange, lo, span);
          if (!Number.isFinite(fv)) continue;
          if (hasWeight) {
            const wv = decodeVoxel(weightCube!, idx, wIsU8, wHasRange, wLo, wSpan);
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
          const fv = decodeVoxel(cube, idx, isU8, hasRange, lo, span);
          if (!Number.isFinite(fv)) continue;
          let wRel = 1;
          if (hasWeight) {
            const wv = decodeVoxel(weightCube!, idx, wIsU8, wHasRange, wLo, wSpan);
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
            out = num > 0 ? maxFLog + Math.log10(num / den) : Number.NaN;
          } else {
            out = num / den;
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
  const { width, height, depthTotal } = resolveAxisGeometry(nx, ny, nz, axis);
  const { depthStart, depthEnd, centerIndex } = resolveSlabBounds(
    depthTotal,
    options.depthFrac ?? 1.0,
    options.sliceIndex,
  );

  const vIsU8 = velCube instanceof Uint8Array;
  const vHasRange = velRange !== null && Number.isFinite(velRange[0]) && Number.isFinite(velRange[1]);
  const vLo = vHasRange ? velRange![0] : 0;
  const vSpan = vHasRange ? velRange![1] - velRange![0] : 1;

  const sIsU8 = sigCube instanceof Uint8Array;
  const sHasRange = sigRange !== null && Number.isFinite(sigRange[0]) && Number.isFinite(sigRange[1]);
  const sLo = sHasRange ? sigRange![0] : 0;
  const sSpan = sHasRange ? sigRange![1] - sigRange![0] : 1;

  const wIsU8 = weightCube instanceof Uint8Array;
  const wHasRange = weightRange !== null && Number.isFinite(weightRange[0]) && Number.isFinite(weightRange[1]);
  const wLo = wHasRange ? weightRange![0] : 0;
  const wSpan = wHasRange ? weightRange![1] - weightRange![0] : 1;

  const values = new Float64Array(width * height);
  let minVal = Infinity;
  let maxVal = -Infinity;

  for (let iy = 0; iy < height; iy++) {
    const rowOff = iy * width;
    for (let ix = 0; ix < width; ix++) {
      let maxWLog = -Infinity;
      for (let k = depthStart; k <= depthEnd; k++) {
        const idx = voxelIndex(axis, ix, iy, k, nx, ny);
        const vv = decodeVoxel(velCube, idx, vIsU8, vHasRange, vLo, vSpan);
        const wv = decodeVoxel(weightCube, idx, wIsU8, wHasRange, wLo, wSpan);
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
        const vv = decodeVoxel(velCube, idx, vIsU8, vHasRange, vLo, vSpan);
        const wv = decodeVoxel(weightCube, idx, wIsU8, wHasRange, wLo, wSpan);
        if (!Number.isFinite(vv) || !Number.isFinite(wv)) continue;
        const wRel = Math.pow(10, wv - maxWLog);
        sumW += wRel;
        sumWV += wRel * vv;
      }
      if (!(sumW > 0)) {
        values[rowOff + ix] = Number.NaN;
        continue;
      }
      const vMean = sumWV / sumW;

      let sumWVar = 0;
      for (let k = depthStart; k <= depthEnd; k++) {
        const idx = voxelIndex(axis, ix, iy, k, nx, ny);
        const vv = decodeVoxel(velCube, idx, vIsU8, vHasRange, vLo, vSpan);
        const wv = decodeVoxel(weightCube, idx, wIsU8, wHasRange, wLo, wSpan);
        if (!Number.isFinite(vv) || !Number.isFinite(wv)) continue;
        const svRaw = decodeVoxel(sigCube, idx, sIsU8, sHasRange, sLo, sSpan);
        const sv = Number.isFinite(svRaw) && svRaw > 0 ? svRaw : 0;
        const wRel = Math.pow(10, wv - maxWLog);
        const dv = vv - vMean;
        sumWVar += wRel * (dv * dv + sv * sv);
      }

      const out = Math.sqrt(Math.max(0, sumWVar / sumW));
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

  const { width, height, depthTotal } = resolveAxisGeometry(nx, ny, nz, axis);
  const mw = Math.max(1, params.mapWidth || width);
  const mh = Math.max(1, params.mapHeight || height);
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
  const velSign = params.velSign ?? 1;

  const rIsU8 = rhoCube instanceof Uint8Array;
  const rHasRange = rhoRange !== null && Number.isFinite(rhoRange[0]) && Number.isFinite(rhoRange[1]);
  const rLo = rHasRange ? rhoRange![0] : 0;
  const rSpan = rHasRange ? rhoRange![1] - rhoRange![0] : 1;

  const vIsU8 = velCube instanceof Uint8Array;
  const vHasRange = velRange !== null && Number.isFinite(velRange[0]) && Number.isFinite(velRange[1]);
  const vLo = vHasRange ? velRange![0] : 0;
  const vSpan = vHasRange ? velRange![1] - velRange![0] : 1;

  const sIsU8 = sigCube instanceof Uint8Array;
  const sHasRange = sigRange !== null && Number.isFinite(sigRange[0]) && Number.isFinite(sigRange[1]);
  const sLo = sHasRange ? sigRange![0] : 0;
  const sSpan = sHasRange ? sigRange![1] - sigRange![0] : 1;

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
        const rLog = decodeVoxel(rhoCube, idx, rIsU8, rHasRange, rLo, rSpan);
        const vRaw = decodeVoxel(velCube, idx, vIsU8, vHasRange, vLo, vSpan);
        if (!Number.isFinite(rLog) || !Number.isFinite(vRaw)) continue;
        const m = Math.pow(10, rLog) * voxelVolKpc3;
        if (!(m > 0) || !Number.isFinite(m)) continue;
        const sRaw = decodeVoxel(sigCube, idx, sIsU8, sHasRange, sLo, sSpan);
        const sig = Number.isFinite(sRaw) && sRaw > 0 ? sRaw : 0;
        const vv = vRaw * velSign;
        sumM += m;
        sumMV += m * vv;
        sumMV2 += m * (vv * vv + sig * sig);
      }
    }
  }

  const vMeanGlobal = sumM > 0 ? sumMV / sumM : 0;
  const vVarGlobal = sumM > 0 ? Math.max(0, sumMV2 / sumM - vMeanGlobal * vMeanGlobal) : 150 * 150;
  const vRms = Math.sqrt(vVarGlobal);
  const vHalf = Math.max(250, Math.min(2000, Math.max(vRms * 3, Math.abs(vMeanGlobal) + vRms * 2)));
  const dvKms = (2 * vHalf) / (nVel - 1);
  const velocityKms: number[] = new Array(nVel);
  for (let iv = 0; iv < nVel; iv++) {
    velocityKms[iv] = -vHalf + iv * dvKms;
  }

  const grid = new Float64Array(nVel * nPos);
  const minSigKms = Math.max(0.5 * dvKms, 1.0);
  const invBinArea = 1.0 / (dsKpc * dvKms);
  const vWeights = new Float64Array(nVel);

  for (let p = 0; p < slitPixels.length; p++) {
    const { ix, iy, ip } = slitPixels[p];
    for (let k = 0; k < depthTotal; k++) {
      const idx = voxelIndex(axis, ix, iy, k, nx, ny);
      const rLog = decodeVoxel(rhoCube, idx, rIsU8, rHasRange, rLo, rSpan);
      const vRaw = decodeVoxel(velCube, idx, vIsU8, vHasRange, vLo, vSpan);
      if (!Number.isFinite(rLog) || !Number.isFinite(vRaw)) continue;
      const m = Math.pow(10, rLog) * voxelVolKpc3;
      if (!(m > 0) || !Number.isFinite(m)) continue;
      const sRaw = decodeVoxel(sigCube, idx, sIsU8, sHasRange, sLo, sSpan);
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
      for (let iv = ivLo; iv <= ivHi; iv++) {
        grid[iv * nPos + ip] += scale * vWeights[iv];
      }
    }
  }

  let vmin = Infinity;
  let vmax = -Infinity;
  const values = new Array<number>(nVel * nPos);
  for (let i = 0; i < grid.length; i++) {
    const val = grid[i];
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
      const f = grid[iv * nPos + ip];
      if (f > 0) {
        wS += f;
        wV += f * velocityKms[iv];
      }
    }
    vCentroidKms[ip] = wS > 0 ? wV / wS : null;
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
