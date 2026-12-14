import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import {
  KPC_TO_CM,
  clampSliceIndex,
  computeVolumeProjection2D,
  computeVolumeSlice2D,
  formatVolume2DProvenance,
  resolveSlabBounds,
  type Volume2DAxis,
} from '../lib/volume2dProjection';
import { buildLive2DMapRequest, getVolume2DUnit, map2DFieldToVolumeField } from '../lib/fitsWorkspaceSync';

function makeUniformCube(nx: number, ny: number, nz: number, normVal: number): Float32Array {
  const arr = new Float32Array(nx * ny * nz);
  arr.fill(normVal);
  return arr;
}

function idx3(x: number, y: number, z: number, nx: number, ny: number): number {
  return (z * ny + y) * nx + x;
}

describe('Wave 92A: Volume-to-2D yt ProjectionPlot & SlicePlot Parity', () => {
  it('conserves exact yt column density N_H = n_0 * L_cm for a uniform slab to < 1e-10', () => {
    const nx = 8;
    const ny = 6;
    const nz = 16;
    const range: [number, number] = [-6.0, 0.0];
    // Normalized 0.5 -> log10(n_0) = -3.0 -> n_0 = 1e-3 cm^-3
    const normVal = 0.5;
    const logN0 = -3.0;
    const n0 = Math.pow(10, logN0);
    const voxelKpc = 2.5;
    const cube = makeUniformCube(nx, ny, nz, normVal);

    const axes: Volume2DAxis[] = ['xy', 'xz', 'yz'];
    const depths: Record<Volume2DAxis, number> = { xy: nz, xz: ny, yz: nx };

    for (const axis of axes) {
      const res = computeVolumeProjection2D(cube, nx, ny, nz, axis, 'column', voxelKpc, range);
      const lengthCm = depths[axis] * voxelKpc * KPC_TO_CM;
      const expectedLogN = Math.log10(n0 * lengthCm);

      assert.equal(res.depthStart, 0);
      assert.equal(res.depthEnd, depths[axis] - 1);
      for (let i = 0; i < res.values.length; i++) {
        const err = Math.abs(res.values[i] - expectedLogN);
        assert.ok(
          err < 1e-10,
          `axis=${axis} pixel=${i}: got ${res.values[i]}, expected ${expectedLogN}, err=${err}`,
        );
      }
    }
  });

  it('conserves exact column density for Uint8Array quantized cubes', () => {
    const nx = 4;
    const ny = 4;
    const nz = 10;
    const range: [number, number] = [-5.0, -1.0];
    const byteVal = 128; // exact logVal = -5 + (128/255)*4
    const expectedLogN0 = range[0] + (byteVal / 255) * (range[1] - range[0]);
    const cube = new Uint8Array(nx * ny * nz).fill(byteVal);
    const voxelKpc = 1.25;

    const res = computeVolumeProjection2D(cube, nx, ny, nz, 'xy', 'column', voxelKpc, range);
    const expectedLogN = expectedLogN0 + Math.log10(nz * voxelKpc * KPC_TO_CM);
    assert.ok(Math.abs(res.values[0] - expectedLogN) < 1e-10);
  });

  it('computes exact density-weighted projection (n1*T1 + n2*T2)/(n1 + n2) for a 2-phase hot/cold slab', () => {
    const nx = 4;
    const ny = 4;
    const nz = 4;
    // Half slab cold dense (z = 0, 1): n1 = 1e-2 cm^-3, T1 = 1e4 K
    // Half slab hot diffuse (z = 2, 3): n2 = 1e-4 cm^-3, T2 = 1e6 K
    const n1 = 1e-2;
    const T1 = 1e4;
    const n2 = 1e-4;
    const T2 = 1e6;

    const nRange: [number, number] = [-6.0, 0.0];
    const tRange: [number, number] = [3.0, 8.0];
    const normN1 = (Math.log10(n1) - nRange[0]) / (nRange[1] - nRange[0]);
    const normN2 = (Math.log10(n2) - nRange[0]) / (nRange[1] - nRange[0]);
    const normT1 = (Math.log10(T1) - tRange[0]) / (tRange[1] - tRange[0]);
    const normT2 = (Math.log10(T2) - tRange[0]) / (tRange[1] - tRange[0]);

    // Use Float64Array inputs so norm encoding has zero float32 rounding error
    const nCube = new Float64Array(nx * ny * nz);
    const tCube = new Float64Array(nx * ny * nz);

    for (let z = 0; z < nz; z++) {
      const isCold = z < 2;
      for (let y = 0; y < ny; y++) {
        for (let x = 0; x < nx; x++) {
          const i = idx3(x, y, z, nx, ny);
          nCube[i] = isCold ? normN1 : normN2;
          tCube[i] = isCold ? normT1 : normT2;
        }
      }
    }

    const res = computeVolumeProjection2D(
      tCube,
      nx,
      ny,
      nz,
      'xy',
      'density_weighted',
      1.0,
      tRange,
      nCube,
      { weightPhysicalRange: nRange },
    );

    // 2 cold voxels + 2 hot voxels -> (2*n1*T1 + 2*n2*T2) / (2*n1 + 2*n2) = (n1*T1 + n2*T2)/(n1 + n2)
    const expectedLinearT = (n1 * T1 + n2 * T2) / (n1 + n2);
    const expectedLogT = Math.log10(expectedLinearT);

    for (let i = 0; i < res.values.length; i++) {
      const err = Math.abs(res.values[i] - expectedLogT);
      assert.ok(
        err < 1e-10,
        `pixel=${i}: got ${res.values[i]}, expected ${expectedLogT}, err=${err}`,
      );
    }
  });

  it('supports linear signed fields (e.g. LOS velocity) in density_weighted mode', () => {
    const nx = 2;
    const ny = 2;
    const nz = 2;
    const nCube = new Float64Array(nx * ny * nz);
    const vCube = new Float64Array(nx * ny * nz);
    // z=0: n = 10^-1, v = +120 km/s; z=1: n = 10^-2, v = -210 km/s
    for (let y = 0; y < ny; y++) {
      for (let x = 0; x < nx; x++) {
        nCube[idx3(x, y, 0, nx, ny)] = -1;
        vCube[idx3(x, y, 0, nx, ny)] = 120;
        nCube[idx3(x, y, 1, nx, ny)] = -2;
        vCube[idx3(x, y, 1, nx, ny)] = -210;
      }
    }

    const res = computeVolumeProjection2D(
      vCube,
      nx,
      ny,
      nz,
      'xy',
      'density_weighted',
      1.0,
      null,
      nCube,
      { weightPhysicalRange: null, isLogField: false },
    );
    const expectedV = (0.1 * 120 + 0.01 * -210) / (0.1 + 0.01);
    assert.ok(Math.abs(res.values[0] - expectedV) < 1e-12);
  });

  it('preserves a delta-function filament/clump peak with ZERO smoothing/blur in 1-voxel SlicePlot', () => {
    const nx = 9;
    const ny = 9;
    const nz = 9;
    const bgNorm = 0.1;
    const peakNorm = 1.0;
    const range: [number, number] = [-6.0, 0.0];
    const bgPhys = range[0] + bgNorm * (range[1] - range[0]);
    const peakPhys = range[0] + peakNorm * (range[1] - range[0]);

    const cube = new Float64Array(nx * ny * nz).fill(bgNorm);
    // Place a 1-voxel clump at (4, 5, 4)
    cube[idx3(4, 5, 4, nx, ny)] = peakNorm;

    const sliceMid = computeVolumeSlice2D(cube, nx, ny, nz, 'xy', 4, range);
    assert.equal(sliceMid.width, nx);
    assert.equal(sliceMid.height, ny);
    assert.equal(sliceMid.sliceIndex, 4);

    // Exact peak at (4, 5)
    assert.ok(Math.abs(sliceMid.values[5 * nx + 4] - peakPhys) < 1e-12);

    // Every single neighbor (including immediate 4- and 8-neighbors) must remain EXACTLY at background — zero blur!
    for (let iy = 0; iy < ny; iy++) {
      for (let ix = 0; ix < nx; ix++) {
        if (ix === 4 && iy === 5) continue;
        assert.ok(
          Math.abs(sliceMid.values[iy * nx + ix] - bgPhys) < 1e-12,
          `unexpected bleed at (${ix}, ${iy}): got ${sliceMid.values[iy * nx + ix]}, expected ${bgPhys}`,
        );
      }
    }

    // Adjacent slice k=3 and k=5 must have zero bleed from k=4
    const slicePrev = computeVolumeSlice2D(cube, nx, ny, nz, 'xy', 3, range);
    assert.ok(Math.abs(slicePrev.values[5 * nx + 4] - bgPhys) < 1e-12);
  });

  it('handles all 3 axes (xy, xz, yz) on asymmetric (nx, ny, nz) cubes and MIP mode', () => {
    const nx = 5;
    const ny = 7;
    const nz = 9;
    const range: [number, number] = [-5.0, 1.0];
    const cube = new Float64Array(nx * ny * nz).fill(0.0);
    // Single bright voxel at (x=2, y=4, z=6)
    cube[idx3(2, 4, 6, nx, ny)] = 1.0;

    // XY: width=nx=5, height=ny=7, peak at (ix=2, iy=4), slice k=6
    const xySlice = computeVolumeSlice2D(cube, nx, ny, nz, 'xy', 6, range);
    assert.equal(xySlice.width, 5);
    assert.equal(xySlice.height, 7);
    assert.equal(xySlice.values[4 * 5 + 2], 1.0);

    // XZ: width=nx=5, height=nz=9, peak at (ix=2, iy=6), slice k=4
    const xzSlice = computeVolumeSlice2D(cube, nx, ny, nz, 'xz', 4, range);
    assert.equal(xzSlice.width, 5);
    assert.equal(xzSlice.height, 9);
    assert.equal(xzSlice.values[6 * 5 + 2], 1.0);

    // YZ: width=ny=7, height=nz=9, peak at (ix=4, iy=6), slice k=2
    const yzSlice = computeVolumeSlice2D(cube, nx, ny, nz, 'yz', 2, range);
    assert.equal(yzSlice.width, 7);
    assert.equal(yzSlice.height, 9);
    assert.equal(yzSlice.values[6 * 7 + 4], 1.0);

    // Max Intensity Projection across full depth finds the exact peak on all 3 axes
    const xyMax = computeVolumeProjection2D(cube, nx, ny, nz, 'xy', 'max', 1.0, range);
    const xzMax = computeVolumeProjection2D(cube, nx, ny, nz, 'xz', 'max', 1.0, range);
    const yzMax = computeVolumeProjection2D(cube, nx, ny, nz, 'yz', 'max', 1.0, range);
    assert.equal(xyMax.values[4 * 5 + 2], 1.0);
    assert.equal(xzMax.values[6 * 5 + 2], 1.0);
    assert.equal(yzMax.values[6 * 7 + 4], 1.0);
  });

  it('clamps slice indices and thick-slab depthFrac bounds accurately', () => {
    assert.equal(clampSliceIndex(undefined, 256), 128);
    assert.equal(clampSliceIndex(-10, 256), 0);
    assert.equal(clampSliceIndex(999, 256), 255);

    const midSlab = resolveSlabBounds(100, 0.2, 50);
    assert.equal(midSlab.depthEnd - midSlab.depthStart + 1, 20);
    assert.equal(midSlab.centerIndex, 50);

    // Near lower boundary: slab shifts inside [0, 99] preserving width 20
    const lowSlab = resolveSlabBounds(100, 0.2, 2);
    assert.equal(lowSlab.depthStart, 0);
    assert.equal(lowSlab.depthEnd, 19);

    // Near upper boundary: slab shifts inside [0, 99] preserving width 20
    const highSlab = resolveSlabBounds(100, 0.2, 98);
    assert.equal(highSlab.depthStart, 80);
    assert.equal(highSlab.depthEnd, 99);

    // Thick-slab column density scales strictly linearly with slab thickness
    const nx = 4;
    const ny = 4;
    const nz = 20;
    const cube = makeUniformCube(nx, ny, nz, 0.5);
    const range: [number, number] = [-6.0, 0.0];
    const full = computeVolumeProjection2D(cube, nx, ny, nz, 'xy', 'column', 1.0, range);
    const quarter = computeVolumeProjection2D(cube, nx, ny, nz, 'xy', 'column', 1.0, range, null, {
      depthFrac: 0.25,
      sliceIndex: 10,
    });
    // Quarter thickness -> exactly log10(4) lower column density
    assert.ok(Math.abs(full.values[0] - quarter.values[0] - Math.log10(4)) < 1e-10);
  });

  it('formats honest provenance labels and physical units for volume-derived 2D maps', () => {
    assert.equal(formatVolume2DProvenance(256, 'column', 'hf-cloud'), 'Volume 256³ Projection');
    assert.equal(formatVolume2DProvenance(256, 'slice', 'hf-cloud'), 'Volume 256³ Slice');
    assert.equal(
      formatVolume2DProvenance(256, 'density_weighted', 'hf-cloud'),
      'Volume 256³ Weighted Projection',
    );
    assert.equal(formatVolume2DProvenance(256, 'max', 'hf-cloud'), 'Volume 256³ Max Projection');
    assert.equal(formatVolume2DProvenance(64, 'column', 'synthetic'), 'Synthetic 64³ Projection');

    assert.equal(map2DFieldToVolumeField('nH'), 'nH');
    assert.equal(map2DFieldToVolumeField('OVI'), 'OVI');
    assert.equal(map2DFieldToVolumeField('T'), 'T');
    assert.equal(map2DFieldToVolumeField('vel_los'), null);

    assert.equal(getVolume2DUnit('nH', 'column'), 'log₁₀(cm⁻²)');
    assert.equal(getVolume2DUnit('nH', 'slice'), 'log₁₀(cm⁻³)');
    assert.equal(getVolume2DUnit('T', 'density_weighted'), 'log₁₀(K)');
    assert.equal(getVolume2DUnit('Z', 'slice'), 'log₁₀(Z/Z☉)');
  });

  it('computes exact self-weighted nH density-weighted projection sum(n^2)/sum(n) rather than unweighted mean', () => {
    const nx = 2;
    const ny = 2;
    const nz = 2;
    // z=0: n1 = 1e-1 cm^-3, z=1: n2 = 1e-3 cm^-3
    const n1 = 1e-1;
    const n2 = 1e-3;
    const nRange: [number, number] = [-6.0, 0.0];
    const normN1 = (Math.log10(n1) - nRange[0]) / (nRange[1] - nRange[0]);
    const normN2 = (Math.log10(n2) - nRange[0]) / (nRange[1] - nRange[0]);
    const nCube = new Float64Array(nx * ny * nz);
    for (let y = 0; y < ny; y++) {
      for (let x = 0; x < nx; x++) {
        nCube[idx3(x, y, 0, nx, ny)] = normN1;
        nCube[idx3(x, y, 1, nx, ny)] = normN2;
      }
    }

    const res = computeVolumeProjection2D(
      nCube,
      nx,
      ny,
      nz,
      'xy',
      'density_weighted',
      1.0,
      nRange,
      nCube,
      { weightPhysicalRange: nRange },
    );
    const expectedWeighted = Math.log10((n1 * n1 + n2 * n2) / (n1 + n2));
    const unweightedMean = Math.log10((n1 + n2) / 2);
    assert.ok(Math.abs(res.values[0] - expectedWeighted) < 1e-12);
    assert.ok(Math.abs(res.values[0] - unweightedMean) > 0.2);
  });

  it('maps ytMode cleanly into backend /api/maps/render requests', () => {
    assert.equal(buildLive2DMapRequest('nH', 'xy', 'CGM', 256, 2.0, false, 'column').method, 'column');
    assert.equal(buildLive2DMapRequest('nH', 'xy', 'CGM', 256, 2.0, false, 'density_weighted').method, 'weighted');
    assert.equal(buildLive2DMapRequest('nH', 'xy', 'CGM', 256, 2.0, false, 'slice').method, 'slice');
    assert.equal(buildLive2DMapRequest('nH', 'xy', 'CGM', 256, 2.0, false, 'max').method, 'maxip');
    assert.equal(buildLive2DMapRequest('T', 'xz', 'CGM', 256, 2.0, true, 'column').method, 'weighted');
    assert.equal(buildLive2DMapRequest('T', 'xz', 'CGM', 256, 2.0, true, 'slice').method, 'slice');
    assert.equal(buildLive2DMapRequest('vel_los', 'yz', 'ICM', 256, 2.0, false, 'slice').method, 'slice');
  });

  it('wires FitsWorkspace.ts for crisp non-smoothed rendering, volume 2D engine, and Calm Graphite hygiene', () => {
    const src = readFileSync(resolve(process.cwd(), 'src/components/FitsWorkspace.ts'), 'utf8');
    assert.ok(src.includes('projectVolume2DOffThread'), 'FitsWorkspace must run computeVolumeProjection2D (in its worker)');
    assert.ok(src.includes('computeVolumeSlice2D'), 'FitsWorkspace must call computeVolumeSlice2D');
    assert.ok(src.includes('fetchVolumeCube'), 'FitsWorkspace must fetch real volume cubes via fetchVolumeCube');
    assert.ok(src.includes('ctx.imageSmoothingEnabled = false'), 'FitsWorkspace must draw crisp non-blurred pixels');
    assert.ok(!src.includes('ctx.imageSmoothingEnabled = true'), 'FitsWorkspace must not enable blurry bilinear smoothing');
    assert.ok(src.includes('data-slot="yt-mode-select"'), 'FitsWorkspace must expose yt mode selector');
    assert.ok(src.includes('data-slot="slice-offset-slider"'), 'FitsWorkspace must expose slice offset slider');
    assert.ok(src.includes("volField === 'nH' ? primaryCube : fetchedWeightCube"), 'nH density_weighted must self-weight with primaryCube');
    assert.ok(src.includes('this.ytMode,\n          st.cloudyModel,\n          this.prefs.deposition,\n          this.limits.maxPix,\n        ),'), 'backend render fallback must forward this.ytMode and st.cloudyModel');
    assert.ok(!/\btitle="/.test(src), 'FitsWorkspace must not use raw HTML title= attributes');
  });
});
