import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  COLORMAP_2D_LIST,
  clampVminVmax,
  colormap2DCssGradient,
  computeDataRange,
  computePercentileRange,
  computeSymmetricMaxRange,
  getColormap2DLut,
  isColormap2DId,
  parseColormap2DSpec,
} from '../colormaps2d';
import {
  VIEW_PLANE_FIELDS,
  arrowField,
  contourLevels,
  contourSegments,
} from '../maps2dOverlays';
import {
  KPC_TO_CM,
  clampSliceIndex,
  computeNestedVolumeProjection2D,
  computeNestedVolumeSlice2D,
  computeVolumeProjection2D,
  computeVolumePvSlice,
  computeVolumeSlice2D,
  computeVolumeVelSigma2D,
  formatVolume2DProvenance,
  resolveSlabBounds,
} from '../volume2dProjection';

const PROTO_KEYS = ['__proto__', 'constructor', 'toString', 'hasOwnProperty', 'valueOf', 'prototype'];

describe('R8 Track 8 Wave 5 PR B: colormaps2d hardening', () => {
  it('handles unknown, null, non-string, whitespace, and prototype-key colormap lookups safely', () => {
    const inferno = getColormap2DLut('inferno', false, 256);
    const infernoR = getColormap2DLut('inferno', true, 256);

    for (const bad of [...PROTO_KEYS, '', '   ', 'unknown_map_xyz', null, undefined, 42, {}]) {
      const asStr = bad as unknown as string;
      assert.equal(isColormap2DId(asStr), false);
      assert.deepEqual(getColormap2DLut(asStr, false, 256), inferno);
      assert.deepEqual(getColormap2DLut(asStr, true, 256), infernoR);

      const grad = colormap2DCssGradient(asStr, false, 5);
      assert.match(grad, /^linear-gradient\(90deg, rgb\(/);
      assert.equal(grad.includes('NaN'), false);
      assert.equal(grad.includes('Infinity'), false);
    }

    assert.deepEqual(parseColormap2DSpec('', false), { base: 'inferno', inverted: false });
    assert.deepEqual(parseColormap2DSpec('   ', true), { base: 'inferno', inverted: true });
    assert.deepEqual(parseColormap2DSpec(null as unknown as string, false), { base: 'inferno', inverted: false });
    assert.deepEqual(parseColormap2DSpec(undefined as unknown as string, true), { base: 'inferno', inverted: true });
    assert.deepEqual(parseColormap2DSpec(123 as unknown as string, false), { base: 'inferno', inverted: false });
    assert.deepEqual(parseColormap2DSpec('  RdBu_r  ', false), { base: 'RdBu', inverted: true });
    assert.deepEqual(parseColormap2DSpec('viridis_r', true), { base: 'viridis', inverted: false });

    for (const key of PROTO_KEYS) {
      assert.deepEqual(getColormap2DLut(`${key}_r`, false, 256), infernoR);
    }

    // All 14 canonical IDs remain recognized and return exact 256x4 RGBA bytes
    assert.equal(COLORMAP_2D_LIST.length, 14);
    for (const entry of COLORMAP_2D_LIST) {
      assert.equal(isColormap2DId(entry.id), true);
      assert.equal(getColormap2DLut(entry.id, false, 256).length, 256 * 4);
    }
  });

  it('guards non-positive/non-finite LUT sizes and bad gradient stop counts', () => {
    for (const badN of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      assert.equal(getColormap2DLut('viridis', false, badN).length, 0);
      assert.equal(getColormap2DLut('unknown', true, badN).length, 0);
    }
    assert.equal(getColormap2DLut('cubehelix', false, 1).length, 4);
    assert.equal(getColormap2DLut('bone', false, 3.9).length, 12);

    for (const badStops of [0, 1, -4, Number.NaN, Number.POSITIVE_INFINITY]) {
      const grad = colormap2DCssGradient('RdBu', true, badStops);
      assert.match(grad, /^linear-gradient\(90deg, rgb\(/);
    }
  });

  it('handles empty, null, all-non-finite, off-stride, and extreme-value ranges cleanly', () => {
    assert.deepEqual(computeDataRange([]), { min: 0, max: 1, finiteCount: 0 });
    assert.deepEqual(computeDataRange(null as unknown as ArrayLike<number | null>), {
      min: 0,
      max: 1,
      finiteCount: 0,
    });
    assert.deepEqual(computeDataRange([null, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]), {
      min: 0,
      max: 1,
      finiteCount: 0,
    });

    assert.deepEqual(computePercentileRange([]), [0, 1]);
    assert.deepEqual(computePercentileRange(null as unknown as ArrayLike<number | null>), [0, 1]);
    assert.deepEqual(computePercentileRange([null, Number.NaN, Number.POSITIVE_INFINITY]), [0, 1]);

    // Constant array expands strictly (hi > lo)
    const [cLo, cHi] = computePercentileRange([7, 7, 7, 7], 1, 99);
    assert.equal(cLo, 7);
    assert.ok(Number.isFinite(cHi) && cHi > cLo);

    // Out-of-range, reversed, and non-finite percentiles remain safe
    const seq = [0, 10, 20, 30, 40, 50];
    assert.deepEqual(computePercentileRange(seq, -50, 200), [0, 50]);
    assert.deepEqual(computePercentileRange(seq, 90, 10), computePercentileRange(seq, 10, 90));
    const [nfLo, nfHi] = computePercentileRange(seq, Number.NaN, Number.NEGATIVE_INFINITY);
    assert.ok(Number.isFinite(nfLo) && Number.isFinite(nfHi) && nfHi > nfLo);

    // Large array (> 65536) where all strided samples are NaN except one off-stride finite value
    const big = new Float64Array(65538).fill(Number.NaN);
    big[1] = 42;
    const [bLo, bHi] = computePercentileRange(big, 1, 99);
    assert.equal(bLo, 42);
    assert.ok(Number.isFinite(bHi) && bHi > bLo);

    assert.deepEqual(computeSymmetricMaxRange([]), [-1, 1]);
    assert.deepEqual(computeSymmetricMaxRange(null as unknown as ArrayLike<number | null>), [-1, 1]);
    assert.deepEqual(computeSymmetricMaxRange([0, 0, null, Number.NaN]), [-1, 1]);
    assert.deepEqual(computeSymmetricMaxRange([null, Number.NEGATIVE_INFINITY, -3, 1.5]), [-3, 3]);

    // Overflow-safe clampVminVmax at Number.MAX_VALUE
    const [mLo, mHi] = clampVminVmax(Number.MAX_VALUE, Number.MAX_VALUE);
    assert.ok(Number.isFinite(mLo) && Number.isFinite(mHi) && mHi > mLo);
    assert.equal(mHi, Number.MAX_VALUE);

    const [fbLo, fbHi] = clampVminVmax(Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_VALUE, Number.NaN);
    assert.ok(Number.isFinite(fbLo) && Number.isFinite(fbHi) && fbHi >= fbLo);
    assert.deepEqual(clampVminVmax(20, -10, 0, 1), [-10, 20]);
  });
});

describe('R8 Track 8 Wave 5 PR B: maps2dOverlays hardening', () => {
  it('guards VIEW_PLANE_FIELDS against prototype pollution and lookup leaks', () => {
    assert.deepEqual(VIEW_PLANE_FIELDS.xy, ['vx', 'vy']);
    assert.deepEqual(VIEW_PLANE_FIELDS.xz, ['vx', 'vz']);
    assert.deepEqual(VIEW_PLANE_FIELDS.yz, ['vy', 'vz']);
    assert.equal(Object.getPrototypeOf(VIEW_PLANE_FIELDS), null);
    assert.equal(Object.isFrozen(VIEW_PLANE_FIELDS), true);
    for (const key of PROTO_KEYS) {
      assert.equal(VIEW_PLANE_FIELDS[key], undefined);
    }
  });

  it('handles non-string, malformed, capped, and extreme-span contourLevels inputs', () => {
    assert.deepEqual(contourLevels(3, null as unknown as string, 0, 4), [1, 2, 3]);
    assert.deepEqual(contourLevels(3, undefined as unknown as string, 0, 4), [1, 2, 3]);
    assert.deepEqual(contourLevels(3, 'abc NaN Infinity -Infinity', 0, 4), [1, 2, 3]);
    assert.deepEqual(contourLevels(3, '9, 2; 5 2 -0 0', 0, 4), [0, 2, 5, 9]);
    assert.equal(
      contourLevels(3, Array.from({ length: 40 }, (_, i) => i).join(','), 0, 1).length,
      24,
    );
    assert.deepEqual(contourLevels(3, '', 5, 5), []);
    assert.deepEqual(contourLevels(3, '', 5, 2), []);
    assert.deepEqual(contourLevels(3, '', Number.NaN, 5), []);
    assert.deepEqual(contourLevels(3, '', 0, Number.POSITIVE_INFINITY), []);

    // Extreme finite range where hi - lo overflows to Infinity
    const huge = contourLevels(3, '', -1e308, 1e308);
    assert.equal(huge.length, 3);
    for (const lv of huge) {
      assert.ok(Number.isFinite(lv));
    }
    assert.ok(huge[0] < huge[1] && huge[1] < huge[2]);
  });

  it('handles empty, mismatched, invalid-dim, non-finite, and extreme contourSegments inputs', () => {
    assert.deepEqual(contourSegments(null as unknown as ArrayLike<number | null>, 2, 2, 0.5), []);
    assert.deepEqual(contourSegments([], 0, 0, 0.5), []);
    assert.deepEqual(contourSegments([1], 1, 1, 0.5), []);
    assert.deepEqual(contourSegments([1, 2, 3], 1, 3, 1.5), []);
    assert.deepEqual(contourSegments([1, 2], 2, 2, 1.5), []); // short buffer
    assert.deepEqual(contourSegments([1, 0, 0, 1], 2.5, 2, 0.5), []); // non-integer dim
    assert.deepEqual(contourSegments([1, 0, 0, 1], Number.NaN, 2, 0.5), []);
    assert.deepEqual(contourSegments([1, 0, 0, 1], 2, 2, Number.NaN), []);
    assert.deepEqual(contourSegments([1, 0, 0, 1], 2, 2, Number.POSITIVE_INFINITY), []);
    assert.deepEqual(contourSegments([1, Number.POSITIVE_INFINITY, 0, 0], 2, 2, 0.5), []);
    assert.deepEqual(contourSegments([1, Number.NaN, 0, 0], 2, 2, 0.5), []);
    assert.deepEqual(
      contourSegments([1, '0' as unknown as number, 0, 0], 2, 2, 0.5),
      [],
    );

    // Extreme saddle values do not overflow mean or edge interpolation to NaN/Infinity
    const extremeSad = contourSegments([1e308, -1e308, -1e308, 1e308], 2, 2, 0);
    assert.equal(extremeSad.length, 8);
    for (const coord of extremeSad) {
      assert.ok(Number.isFinite(coord) && coord >= 0 && coord <= 1);
    }
  });

  it('handles empty, mismatched, invalid-dim, all-zero, and overflow arrowField inputs', () => {
    assert.deepEqual(arrowField(null as unknown as ArrayLike<number | null>, [1], 1, 1), {
      arrows: [],
      maxMag: 0,
    });
    assert.deepEqual(arrowField([], [], 0, 0), { arrows: [], maxMag: 0 });
    assert.deepEqual(arrowField([1, 2], [1, 2, 3, 4], 2, 2), { arrows: [], maxMag: 0 });
    assert.deepEqual(arrowField([1, 2, 3, 4], [1, 2], 2, 2), { arrows: [], maxMag: 0 });
    assert.deepEqual(arrowField([1, 2, 3, 4], [1, 2, 3, 4], -2, -2), { arrows: [], maxMag: 0 });
    assert.deepEqual(arrowField([1, 2, 3, 4], [1, 2, 3, 4], 2.5, 2), { arrows: [], maxMag: 0 });
    assert.deepEqual(arrowField([0, Number.NaN, Number.POSITIVE_INFINITY], [0, 1, 2], 3, 1), {
      arrows: [],
      maxMag: 0,
    });

    // Overflowing vector magnitude is skipped instead of polluting maxMag with Infinity
    assert.deepEqual(arrowField([Number.MAX_VALUE], [Number.MAX_VALUE], 1, 1), { arrows: [], maxMag: 0 });
    const mixed = arrowField([Number.MAX_VALUE, 3], [Number.MAX_VALUE, 4], 2, 1);
    assert.equal(mixed.maxMag, 5);
    assert.equal(mixed.arrows.length, 1);
    assert.equal(mixed.arrows[0].x, 1.5);
    assert.equal(mixed.arrows[0].y, 0.5);
    assert.ok(Math.abs(Math.hypot(mixed.arrows[0].dx, mixed.arrows[0].dy) - 0.9) < 1e-12);
  });
});

describe('R8 Track 8 Wave 5 PR B: volume2dProjection hardening', () => {
  it('guards clampSliceIndex, resolveSlabBounds, and formatVolume2DProvenance on bad inputs', () => {
    for (const badDepth of [0, -5, 1, 1.9, Number.NaN, Number.POSITIVE_INFINITY]) {
      assert.equal(clampSliceIndex(10, badDepth), 0);
      assert.deepEqual(resolveSlabBounds(badDepth, 0.5, 10), {
        depthStart: 0,
        depthEnd: 0,
        centerIndex: 0,
      });
    }
    assert.equal(clampSliceIndex(Number.NaN, 10), 5);
    assert.equal(clampSliceIndex(Number.POSITIVE_INFINITY, 10), 5);
    assert.deepEqual(resolveSlabBounds(10, Number.NaN, 5), {
      depthStart: 0,
      depthEnd: 9,
      centerIndex: 5,
    });
    assert.deepEqual(resolveSlabBounds(10, 0, 4), {
      depthStart: 4,
      depthEnd: 4,
      centerIndex: 4,
    });

    assert.equal(formatVolume2DProvenance(0, 'column'), 'Volume 64³ Projection');
    assert.equal(formatVolume2DProvenance(Number.NaN, 'slice', 'synthetic'), 'Synthetic 64³ Slice');
    assert.equal(formatVolume2DProvenance(1.5, 'max'), 'Volume 64³ Max Projection');
  });

  it('rejects empty, null, non-integer, overflowing, and mismatched cube dimensions', () => {
    const ok = new Float32Array(8).fill(-3);
    assert.throws(() => computeVolumeSlice2D(null as unknown as Float32Array, 2, 2, 2, 'xy'));
    assert.throws(() => computeVolumeSlice2D([], 0, 0, 0, 'xy'));
    assert.throws(() => computeVolumeSlice2D(ok, 2, 2, 3, 'xy')); // too small
    assert.throws(() => computeVolumeSlice2D(ok, 1e6, 1e6, 1e6, 'xy')); // overflow safe integer
    assert.throws(() => computeVolumeProjection2D(ok, 2, 2, 2, 'xy', 'density_weighted', 1, null, new Float32Array(4)));
    assert.throws(() => computeVolumeVelSigma2D(ok, ok, new Float32Array(2), 2, 2, 2, 'xy', null, null, null));
  });

  it('handles all-NaN/Inf cubes, 1x1x1 cubes, overflow scaling, and extreme dynamic-range weights', () => {
    // 1x1x1 minimal valid cube
    const one = new Float64Array([-3]);
    const s1 = computeVolumeSlice2D(one, 1, 1, 1, 'xy', undefined, null);
    assert.equal(s1.values[0], -3);
    assert.equal(s1.minVal, -3);
    assert.equal(s1.maxVal, -3);
    const c1 = computeVolumeProjection2D(one, 1, 1, 1, 'xy', 'column', 2, null);
    assert.ok(Math.abs(c1.values[0] - (-3 + Math.log10(2 * KPC_TO_CM))) < 1e-12);

    // All NaN / Inf slice and projections return NaN pixels and [0, 0] min/max
    const bad = new Float64Array([Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.NaN]);
    const sBad = computeVolumeSlice2D(bad, 2, 2, 1, 'xy', 0, null);
    assert.equal(sBad.minVal, 0);
    assert.equal(sBad.maxVal, 0);
    assert.ok(Array.from(sBad.values).every((v) => Number.isNaN(v)));

    for (const mode of ['column', 'density_weighted', 'max'] as const) {
      const pBad = computeVolumeProjection2D(bad, 2, 2, 1, 'xy', mode, Number.NaN, null, bad, null as unknown as undefined);
      assert.equal(pBad.minVal, 0);
      assert.equal(pBad.maxVal, 0);
      assert.ok(Array.from(pBad.values).every((v) => Number.isNaN(v)));
    }

    // Overflowing valueScale turns into NaN rather than Infinity
    const huge = new Float64Array([1e308]);
    const sOvf = computeVolumeSlice2D(huge, 1, 1, 1, 'xy', 0, null, 10);
    assert.ok(Number.isNaN(sOvf.values[0]));
    assert.equal(sOvf.minVal, 0);
    assert.equal(sOvf.maxVal, 0);

    // Extreme dynamic-range weights recover exact combined log-sum-exp ratio instead of NaN
    const fv = new Float64Array([4, 400]); // z=0: 10^4, z=1: 10^400
    const wv = new Float64Array([10, -350]); // z=0: 10^10, z=1: 10^-350 (product 10^50 dominates 10^14)
    const dwExtreme = computeVolumeProjection2D(fv, 1, 1, 2, 'xy', 'density_weighted', 1, null, wv);
    assert.ok(Number.isFinite(dwExtreme.values[0]));
    assert.ok(Math.abs(dwExtreme.values[0] - 40) < 1e-10, `expected 40, got ${dwExtreme.values[0]}`);

    // Subnormal wRel * fRel also recovers exact combined log-sum-exp ratio without subnormal rounding loss
    const wvSubnormal = new Float64Array([10, -310]);
    const dwSubnormal = computeVolumeProjection2D(fv, 1, 1, 2, 'xy', 'density_weighted', 1, null, wvSubnormal);
    assert.ok(Number.isFinite(dwSubnormal.values[0]));
    assert.ok(Math.abs(dwSubnormal.values[0] - 80) < 1e-12, `expected 80, got ${dwSubnormal.values[0]}`);

    // Zero/invalid physical range overflow [-1e308, 1e308] decodes cleanly without NaN at endpoints
    const norm = new Float64Array([0, 1]);
    const sSpan = computeVolumeSlice2D(norm, 1, 2, 1, 'xy', 0, [-1e308, 1e308]);
    assert.equal(sSpan.values[0], -1e308);
    assert.equal(sSpan.values[1], 1e308);
  });

  it('hardens nested projections and slices against invalid extents, mismatched cubes, and NaN outer/inner cubes', () => {
    const c = new Float32Array(8).fill(-3);
    const f = new Float32Array(8).fill(-2);
    const allNan = new Float32Array(8).fill(Number.NaN);

    assert.throws(() =>
      computeNestedVolumeProjection2D(c, 2, 2, 2, 0, null, f, 2, 2, 2, 10, null, 'xy', 'column'),
    );
    assert.throws(() =>
      computeNestedVolumeProjection2D(c, 2, 2, 2, 100, null, f, 2, 2, 2, Number.NaN, null, 'xy', 'column'),
    );
    assert.throws(() =>
      computeNestedVolumeProjection2D(c, 2, 2, 2, 100, null, f, 2, 2, 2, 25, null, 'xy', 'density_weighted', new Float32Array(2)),
    );

    // fineHalfKpc >= coarseHalfKpc delegates directly to single-cube projection
    const deleg = computeNestedVolumeProjection2D(c, 2, 2, 2, 100, null, f, 2, 2, 2, 100, null, 'xy', 'column');
    const direct = computeVolumeProjection2D(f, 2, 2, 2, 'xy', 'column', 100, null);
    assert.deepEqual(Array.from(deleg.values), Array.from(direct.values));

    // All-NaN coarse with valid fine keeps the fine contribution across all modes
    for (const mode of ['column', 'max', 'density_weighted'] as const) {
      const res = computeNestedVolumeProjection2D(
        allNan, 2, 2, 2, 100, null,
        f, 2, 2, 2, 25, null,
        'xy', mode,
        null, null,
        { isLogField: mode !== 'density_weighted' },
      );
      assert.ok(Array.from(res.values).every((v) => Number.isFinite(v)), `mode=${mode} produced non-finite`);
    }

    // Overflowing numTerm (denTerm + fv = Infinity) must not poison maxDenTerm for remaining finite voxels
    const nan1 = new Float64Array([Number.NaN, Number.NaN]);
    const ovfF = new Float64Array([1e308, 2]);
    const ovfW = new Float64Array([1e308, 0]);
    const nestedFineOvf = computeNestedVolumeProjection2D(
      nan1, 1, 1, 2, 100, null,
      ovfF, 1, 1, 2, 25, null,
      'xy', 'density_weighted',
      nan1, ovfW,
      { isLogField: true },
    );
    assert.ok(Number.isFinite(nestedFineOvf.values[0]) && Math.abs(nestedFineOvf.values[0] - 2) < 1e-12);

    const nestedCoarseOvf = computeNestedVolumeProjection2D(
      ovfF, 1, 1, 2, 100, null,
      nan1, 1, 1, 2, 25, null,
      'xy', 'density_weighted',
      ovfW, nan1,
      { isLogField: true },
    );
    assert.ok(Number.isFinite(nestedCoarseOvf.values[0]) && Math.abs(nestedCoarseOvf.values[0] - 2) < 1e-12);

    assert.equal(computeNestedVolumeSlice2D(0, 100, 0, f, 2, 2, 2, 25, 'xy'), null);
    assert.equal(computeNestedVolumeSlice2D(4, Number.NaN, 0, f, 2, 2, 2, 25, 'xy'), null);
    assert.equal(computeNestedVolumeSlice2D(4, 100, 0, f, 2, 2, 2, 25, 'xy'), null); // z=-75 outside [-25,25]
    assert.ok(computeNestedVolumeSlice2D(4, 100, 2, f, 2, 2, 2, 25, 'xy') !== null); // z=+25 on boundary
  });

  it('hardens computeVolumeVelSigma2D and computeVolumePvSlice against undefined ranges, NaN, zero-mass, and overflow', () => {
    const vel = new Float64Array([100, 100]);
    const sig = new Float64Array([-5, Number.NaN]);
    const w = new Float64Array([-2, -2]);
    const vs = computeVolumeVelSigma2D(
      vel,
      sig,
      w,
      1,
      1,
      2,
      'xy',
      undefined as unknown as null,
      undefined as unknown as null,
      undefined as unknown as null,
    );
    assert.equal(vs.values[0], 0);
    assert.equal(vs.minVal, 0);
    assert.equal(vs.maxVal, 0);

    // Overflowing velocity variance yields NaN instead of Infinity
    const vsOvf = computeVolumeVelSigma2D(
      new Float64Array([1e308, -1e308]),
      new Float64Array([0, 0]),
      new Float64Array([0, 0]),
      1,
      1,
      2,
      'xy',
      null,
      null,
      null,
    );
    assert.ok(Number.isNaN(vsOvf.values[0]));

    // PV slice guards
    const rho = new Float32Array(8).fill(-3);
    const v3 = new Float32Array(8).fill(50);
    const s3 = new Float32Array(8).fill(20);
    const slit = { x0: 0, y0: 1, x1: 2, y1: 1, width_px: 2 };

    assert.throws(() =>
      computeVolumePvSlice({
        rhoCube: rho, velCube: v3, sigCube: s3,
        nx: 2, ny: 2, nz: 2, axis: 'xy', halfExtentKpc: 10,
        rhoRange: null, velRange: null, sigRange: null,
        slit: null as unknown as typeof slit, mapWidth: 2, mapHeight: 2,
      }),
    );
    assert.throws(() =>
      computeVolumePvSlice({
        rhoCube: rho, velCube: v3, sigCube: s3,
        nx: 2, ny: 2, nz: 2, axis: 'xy', halfExtentKpc: 10,
        rhoRange: null, velRange: null, sigRange: null,
        slit: { x0: 1, y0: 1, x1: 1, y1: 1, width_px: 2 }, mapWidth: 2, mapHeight: 2,
      }),
    );
    assert.throws(() =>
      computeVolumePvSlice({
        rhoCube: rho, velCube: v3, sigCube: s3,
        nx: 2, ny: 2, nz: 2, axis: 'xy', halfExtentKpc: Number.NaN,
        rhoRange: null, velRange: null, sigRange: null,
        slit, mapWidth: 2, mapHeight: 2,
      }),
    );

    // All-NaN rhoCube (zero mass in slit) with undefined ranges and non-finite mapWidth/mapHeight
    const pvEmpty = computeVolumePvSlice({
      rhoCube: new Float32Array(8).fill(Number.NaN),
      velCube: v3,
      sigCube: s3,
      nx: 2, ny: 2, nz: 2, axis: 'xy', halfExtentKpc: 10,
      rhoRange: undefined as unknown as null,
      velRange: undefined as unknown as null,
      sigRange: undefined as unknown as null,
      slit,
      mapWidth: Number.POSITIVE_INFINITY,
      mapHeight: -5,
    });
    assert.equal(pvEmpty.vmin, 0);
    assert.equal(pvEmpty.vmax, 1);
    assert.ok(pvEmpty.values.every((v) => v === 0));
    assert.ok(pvEmpty.v_centroid_kms.every((v) => v === null));

    // Normal PV slice with velSign = -1 keeps values finite and negates centroid velocity
    const pvPos = computeVolumePvSlice({
      rhoCube: rho, velCube: v3, sigCube: s3,
      nx: 2, ny: 2, nz: 2, axis: 'xy', halfExtentKpc: 10,
      rhoRange: null, velRange: null, sigRange: null, velSign: 1,
      slit, mapWidth: 2, mapHeight: 2,
    });
    const pvNeg = computeVolumePvSlice({
      rhoCube: rho, velCube: v3, sigCube: s3,
      nx: 2, ny: 2, nz: 2, axis: 'xy', halfExtentKpc: 10,
      rhoRange: null, velRange: null, sigRange: null, velSign: -1,
      slit, mapWidth: 2, mapHeight: 2,
    });
    assert.ok(pvPos.vmax > 0);
    const firstCentPos = pvPos.v_centroid_kms.find((v): v is number => v !== null);
    const firstCentNeg = pvNeg.v_centroid_kms.find((v): v is number => v !== null);
    assert.ok(firstCentPos !== undefined && firstCentNeg !== undefined);
    assert.ok(Math.abs(firstCentPos + firstCentNeg) < 1e-9);
    assert.ok(pvPos.values.every((v) => Number.isFinite(v) && v >= 0));
  });
});
