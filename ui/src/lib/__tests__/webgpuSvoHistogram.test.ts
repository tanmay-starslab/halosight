import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  HISTOGRAM_COMPUTE_WGSL,
  RAYMARCH_COMPUTE_WGSL,
  SVO_EMPTY_SLOT,
  WEBGPU_HISTOGRAM_BINS,
  WebGpuRaymarchEngine,
  buildSvoBrickAtlas,
  computeHistogramCpu,
  sampleSvoBrickAtlasCpu,
  simulateSvoRaymarchStepsCpu,
  // @ts-expect-error -- plain JS portal module without type declarations
} from '../../../../portals/cgm/js/webgpu_engine.js';

/**
 * Simulate the exact 2-stage workgroup-shared WGSL histogram kernel (`HISTOGRAM_COMPUTE_WGSL`)
 * in JavaScript (64-thread workgroups, 4 packed u8 voxels per u32 word).
 */
function simulateWorkgroupHistogram(u8Data: Uint8Array): {
  bins: Uint32Array;
  globalAtomics: number;
  naiveGlobalAtomics: number;
} {
  const paddedLen = Math.ceil(u8Data.length / 4) * 4;
  const packed = new Uint8Array(paddedLen);
  packed.set(u8Data);
  const words = new Uint32Array(packed.buffer);
  const nWords = words.length;
  const numWorkgroups = Math.ceil(nWords / 64);

  const globalBins = new Uint32Array(WEBGPU_HISTOGRAM_BINS);
  let globalAtomics = 0;
  let naiveGlobalAtomics = 0;

  for (let wg = 0; wg < numWorkgroups; wg++) {
    const localHist = new Uint32Array(WEBGPU_HISTOGRAM_BINS);
    for (let lid = 0; lid < 64; lid++) {
      const idx = wg * 64 + lid;
      if (idx < nWords) {
        const word = words[idx];
        const b0 = word & 0xff;
        const b1 = (word >>> 8) & 0xff;
        const b2 = (word >>> 16) & 0xff;
        const b3 = (word >>> 24) & 0xff;
        if (b0 > 0) { localHist[b0 >> 2] += 1; naiveGlobalAtomics++; }
        if (b1 > 0) { localHist[b1 >> 2] += 1; naiveGlobalAtomics++; }
        if (b2 > 0) { localHist[b2 >> 2] += 1; naiveGlobalAtomics++; }
        if (b3 > 0) { localHist[b3 >> 2] += 1; naiveGlobalAtomics++; }
      }
    }
    // Single 64-thread global merge after workgroupBarrier()
    for (let lid = 0; lid < 64; lid++) {
      const localCount = localHist[lid];
      if (localCount > 0) {
        globalBins[lid] += localCount;
        globalAtomics++;
      }
    }
  }

  return { bins: globalBins, globalAtomics, naiveGlobalAtomics };
}

function makeMockWebGpuEnv() {
  let bufferCreateCount = 0;
  let bufferDestroyCount = 0;
  let textureCreateCount = 0;
  let bindGroupCreateCount = 0;
  const createdBuffers: Array<{ size: number; usage: number; destroyed: boolean }> = [];

  (globalThis as Record<string, unknown>).GPUBufferUsage = {
    MAP_READ: 0x0001,
    COPY_SRC: 0x0004,
    COPY_DST: 0x0008,
    UNIFORM: 0x0040,
    STORAGE: 0x0080,
  };
  (globalThis as Record<string, unknown>).GPUTextureUsage = {
    COPY_SRC: 0x01,
    COPY_DST: 0x02,
    TEXTURE_BINDING: 0x04,
    STORAGE_BINDING: 0x08,
  };
  (globalThis as Record<string, unknown>).GPUMapMode = { READ: 0x0001 };

  const device = {
    limits: { maxTextureDimension3D: 256 },
    createBuffer(desc: { size: number; usage: number }) {
      bufferCreateCount++;
      const rec = { size: desc.size, usage: desc.usage, destroyed: false };
      createdBuffers.push(rec);
      const backing = new ArrayBuffer(desc.size);
      return {
        size: desc.size,
        usage: desc.usage,
        mapAsync: async () => {},
        getMappedRange: () => backing,
        unmap: () => {},
        destroy: () => {
          if (!rec.destroyed) {
            rec.destroyed = true;
            bufferDestroyCount++;
          }
        },
      };
    },
    createTexture(desc: { size: number[] }) {
      textureCreateCount++;
      return {
        size: desc.size,
        createView: () => ({}),
        destroy: () => {},
      };
    },
    createSampler: () => ({}),
    createShaderModule: () => ({}),
    createComputePipeline: () => ({ getBindGroupLayout: () => ({}) }),
    createRenderPipeline: () => ({ getBindGroupLayout: () => ({}) }),
    createBindGroup: () => {
      bindGroupCreateCount++;
      return {};
    },
    createCommandEncoder: () => ({
      beginComputePass: () => ({
        setPipeline: () => {},
        setBindGroup: () => {},
        dispatchWorkgroups: () => {},
        end: () => {},
      }),
      beginRenderPass: () => ({
        setPipeline: () => {},
        setBindGroup: () => {},
        draw: () => {},
        end: () => {},
      }),
      copyBufferToBuffer: () => {},
      finish: () => ({}),
    }),
    queue: {
      writeBuffer: () => {},
      writeTexture: () => {},
      submit: () => {},
    },
    destroy: () => {},
  };

  const context = {
    getCurrentTexture: () => ({ createView: () => ({}) }),
  };
  const canvas = { width: 320, height: 240 };

  return {
    canvas,
    device,
    context,
    stats: () => ({
      bufferCreateCount,
      bufferDestroyCount,
      textureCreateCount,
      bindGroupCreateCount,
      createdBuffers,
    }),
  };
}

test('HISTOGRAM_COMPUTE_WGSL uses workgroup-shared localHist with uniform barriers', () => {
  assert.match(HISTOGRAM_COMPUTE_WGSL, /var<workgroup>\s+localHist\s*:\s*array<atomic<u32>,\s*64>/);
  assert.match(HISTOGRAM_COMPUTE_WGSL, /@builtin\(local_invocation_index\)\s+lid\s*:\s*u32/);
  const barriers = HISTOGRAM_COMPUTE_WGSL.match(/workgroupBarrier\(\)/g) ?? [];
  assert.equal(barriers.length, 2, 'must have two workgroupBarrier() calls (clear -> accumulate -> merge)');
  assert.doesNotMatch(
    HISTOGRAM_COMPUTE_WGSL,
    /if\s*\(\s*idx\s*>=\s*nWords\s*\)\s*\{\s*return;/,
    'must not early-return before workgroupBarrier() (WGSL uniform control flow rule)',
  );
  assert.match(HISTOGRAM_COMPUTE_WGSL, /atomicStore\(&localHist\[lid\],\s*0u\)/);
  assert.match(HISTOGRAM_COMPUTE_WGSL, /atomicAdd\(&localHist\[b0\s*>>\s*2u\],\s*1u\)/);
  assert.match(HISTOGRAM_COMPUTE_WGSL, /atomicAdd\(&histBins\[lid\],\s*localCount\)/);
});

test('RAYMARCH_COMPUTE_WGSL wires 2-level SVO page table, ghost-apron atlas, and dense fallback', () => {
  assert.match(RAYMARCH_COMPUTE_WGSL, /struct\s+SvoBrickMeta/);
  assert.match(RAYMARCH_COMPUTE_WGSL, /svoParams\s*:\s*vec4<u32>/);
  assert.match(RAYMARCH_COMPUTE_WGSL, /const\s+SVO_EMPTY_SLOT\s*:\s*u32\s*=\s*0xffffffffu/);
  assert.match(RAYMARCH_COMPUTE_WGSL, /@binding\(6\)\s+var\s+svoAtlasTex\s*:\s*texture_3d<f32>/);
  assert.match(RAYMARCH_COMPUTE_WGSL, /@binding\(7\)\s+var<storage,\s*read>\s+svoPageTable\s*:\s*array<u32>/);
  assert.match(RAYMARCH_COMPUTE_WGSL, /@binding\(8\)\s+var<storage,\s*read>\s+svoBrickMeta\s*:\s*array<SvoBrickMeta>/);
  assert.match(RAYMARCH_COMPUTE_WGSL, /if\s*\(\s*accelMode\s*==\s*2u\s*\)/);
  assert.match(RAYMARCH_COMPUTE_WGSL, /if\s*\(\s*accelMode\s*==\s*1u\s*\)/, 'dense macroTex fallback preserved');
  assert.match(RAYMARCH_COMPUTE_WGSL, /brick\.atlasOriginScale\.xyz\s*\+\s*vec3<f32>\(1\.0\)\s*\+\s*localUvw\s*\*\s*logicalBrickF/);
});

test('workgroup-shared histogram matches CPU reference bit-for-bit and cuts global atomics', () => {
  // Sparse CGM halo + non-multiple-of-4 length
  const n = 32;
  const vol = new Uint8Array(n * n * n + 3);
  for (let z = 0; z < n; z++) {
    const dz = (z + 0.5) / n - 0.5;
    for (let y = 0; y < n; y++) {
      const dy = (y + 0.5) / n - 0.5;
      for (let x = 0; x < n; x++) {
        const dx = (x + 0.5) / n - 0.5;
        const r = Math.hypot(dx, dy, dz);
        vol[x + n * (y + n * z)] = r < 0.35 ? Math.min(255, Math.round(255 * Math.exp(-r * r * 16))) : 0;
      }
    }
  }
  vol[n * n * n + 0] = 17;
  vol[n * n * n + 1] = 203;
  vol[n * n * n + 2] = 0;

  const cpuRef: Uint32Array = computeHistogramCpu(vol);
  const sim = simulateWorkgroupHistogram(vol);

  assert.deepEqual(Array.from(sim.bins), Array.from(cpuRef));
  assert.ok(
    sim.globalAtomics < sim.naiveGlobalAtomics * 0.25,
    `expected >4x reduction in global atomics, got ${sim.globalAtomics} vs ${sim.naiveGlobalAtomics}`,
  );
});

test('buildSvoBrickAtlas packs coarse+fine (B+2)^3 ghost-apron bricks with exact trilinear sampling', () => {
  const B = 8;
  const P = B + 2;
  const domainHalf = 200;

  // Depth-1 coarse brick covering octant [+0, +200]^3 filled with value 80
  const coarseVoxels = new Uint8Array(P * P * P).fill(80);
  // Depth-2 fine brick covering [0, +100]^3 with linear ramp along X (including ghost aprons)
  const fineVoxels = new Uint8Array(P * P * P);
  for (let z = 0; z < P; z++) {
    for (let y = 0; y < P; y++) {
      for (let x = 0; x < P; x++) {
        // Interior x in [1..8] maps linearly; ghost aprons x=0 and x=9 extrapolate cleanly
        fineVoxels[(z * P + y) * P + x] = Math.max(0, Math.min(255, 100 + x * 15));
      }
    }
  }

  // Pass fine brick BEFORE coarse brick to verify buildSvoBrickAtlas sorts coarse-to-fine
  const atlas = buildSvoBrickAtlas(
    [
      {
        depth: 2,
        center_kpc: [50, 50, 50],
        half_size_kpc: 50,
        logical_dim: B,
        padded_dim: P,
        beer_lambert_step_scale: 0.5,
        quantized_u8: fineVoxels,
      },
      {
        depth: 1,
        center_kpc: [100, 100, 100],
        half_size_kpc: 100,
        logical_dim: B,
        padded_dim: P,
        beer_lambert_step_scale: 1.0,
        quantized_u8: coarseVoxels,
      },
    ],
    { domainHalfSizeKpc: domainHalf, excludeRootFallback: true },
  );

  assert.ok(atlas);
  assert.equal(atlas.brickCount, 2);
  assert.equal(atlas.pageTableDim, 4); // 2^maxDepth = 4
  assert.equal(atlas.logicalDim, B);
  assert.equal(atlas.paddedDim, P);
  // No min_val/max_val on these bricks: codes are packed as received
  assert.equal(atlas.valueRange, null);
  // Fine brick owns cell (2,2,2): its 8^3 voxels count once each (codes 100+15x, x=1..8), and the coarse
  // brick counts only outside that cell, 7/8 of its 8^3 voxels at weight (100/50)^3 = 8 each
  let total = 0;
  for (const v of atlas.histogram) total += v;
  assert.equal(total, B * B * B + (7 / 8) * B * B * B * 8);
  assert.equal(atlas.histogram[80 >> 2], (7 / 8) * B * B * B * 8);

  // Empty octant [-200, 0]^3 must map to SVO_EMPTY_SLOT and sample as 0
  assert.equal(atlas.pageTable[0], SVO_EMPTY_SLOT);
  assert.equal(sampleSvoBrickAtlasCpu(atlas, [0.1, 0.1, 0.1]), 0);

  // Cell (3, 3, 3) is inside coarse brick [+100..+200]^3 (outside fine brick) -> value 80/255
  const coarseSample = sampleSvoBrickAtlasCpu(atlas, [0.85, 0.85, 0.85]);
  assert.ok(Math.abs(coarseSample - 80 / 255) < 1e-4, `expected 80/255, got ${coarseSample}`);

  // Cell (2, 2, 2) is overridden by fine brick [0..+100]^3:
  // At localU = 0.5/B (center of first logical voxel x=1), expected value = (100 + 1*15)/255 = 115/255
  const uFirst = 0.5 + (0.5 / B) * 0.25;
  const fineFirst = sampleSvoBrickAtlasCpu(atlas, [uFirst, 0.625, 0.625]);
  assert.ok(Math.abs(fineFirst - 115 / 255) < 1e-4, `expected 115/255, got ${fineFirst}`);

  // At localU = 0.0 (brick boundary x=0/1 midpoint), ghost apron blends x=0 (100) and x=1 (115) -> 107.5/255
  const fineBoundary = sampleSvoBrickAtlasCpu(atlas, [0.5 + 1e-6, 0.625, 0.625]);
  assert.ok(Math.abs(fineBoundary - 107.5 / 255) < 2e-3, `expected ~107.5/255 at ghost apron, got ${fineBoundary}`);
});

test('SVO page-table empty-space skipping cuts raymarch steps on sparse CGM volumes', () => {
  const B = 8;
  const P = B + 2;
  const domainHalf = 200;
  const solidBrick = new Uint8Array(P * P * P).fill(180);

  // Sparse CGM halo: 8 depth-3 leaf bricks clustered near core + 2 off-center filament bricks
  // Out of 8^3 = 512 page-table cells, only 10 cells are occupied (~2% occupancy).
  const brickHalf = domainHalf / 8; // 25 kpc
  const centers: Array<[number, number, number]> = [
    [-12.5, -12.5, -12.5], [12.5, -12.5, -12.5], [-12.5, 12.5, -12.5], [12.5, 12.5, -12.5],
    [-12.5, -12.5, 12.5],  [12.5, -12.5, 12.5],  [-12.5, 12.5, 12.5],  [12.5, 12.5, 12.5],
    [87.5, 62.5, 12.5],    [112.5, 62.5, 12.5],
  ];
  const bricks = centers.map((c) => ({
    depth: 3,
    center_kpc: c,
    half_size_kpc: brickHalf,
    logical_dim: B,
    padded_dim: P,
    quantized_u8: solidBrick,
  }));

  const atlas = buildSvoBrickAtlas(bricks, { domainHalfSizeKpc: domainHalf });
  assert.ok(atlas);
  assert.equal(atlas.pageTableDim, 8);
  assert.ok(atlas.occupancyFraction < 0.05);

  let totalDenseSteps = 0;
  let totalSvoSampled = 0;
  let totalSvoIterations = 0;
  const stepsPerRay = 128;

  for (let iy = -3; iy <= 3; iy++) {
    for (let ix = -3; ix <= 3; ix++) {
      const ro = [ix * 0.28, iy * 0.28, 2.5];
      const rd = [0, 0, -1];
      const res = simulateSvoRaymarchStepsCpu(atlas, ro, rd, stepsPerRay);
      totalDenseSteps += res.totalSteps;
      totalSvoSampled += res.sampledSteps;
      totalSvoIterations += res.iterations;
    }
  }

  const skipRatio = 1 - totalSvoSampled / totalDenseSteps;
  const speedup = totalDenseSteps / Math.max(1, totalSvoIterations);
  assert.ok(skipRatio > 0.75, `expected >75% skipped steps on sparse CGM volume, got ${(skipRatio * 100).toFixed(1)}%`);
  assert.ok(speedup > 4.0, `expected >4x iteration speedup, got ${speedup.toFixed(2)}x`);
});

test('WebGpuRaymarchEngine reuses histogram staging buffer and switches cleanly between SVO and dense fallback', async () => {
  const env = makeMockWebGpuEnv();
  const engine = new WebGpuRaymarchEngine(env.canvas, env.device, env.context, 'bgra8unorm', 'MockGPU');

  const vol = new Uint8Array(16 * 16 * 16).fill(64);
  await engine.uploadVolume(vol, 16, 16, 16);
  const afterFirst = env.stats();

  // Repeat same-size uploads: zero new GPUBuffer allocations or bind groups for histogram
  await engine.computeHistogram(vol);
  await engine.computeHistogram(vol);
  const afterRepeats = env.stats();
  assert.equal(
    afterRepeats.bufferCreateCount,
    afterFirst.bufferCreateCount,
    'same-size computeHistogram calls must reuse histStagingBuffer without allocating new GPUBuffers',
  );
  assert.equal(
    afterRepeats.bindGroupCreateCount,
    afterFirst.bindGroupCreateCount,
    'same-size computeHistogram calls must reuse histBindGroup',
  );
  assert.equal(engine.getStatus().accelMode, 'macro');

  // Upload SVO bricks -> switches to SVO mode
  const B = 8;
  const P = B + 2;
  const svoRes = await engine.uploadSvoBricks(
    [
      {
        depth: 2,
        center_kpc: [25, 25, 25],
        half_size_kpc: 25,
        logical_dim: B,
        padded_dim: P,
        quantized_u8: new Uint8Array(P * P * P).fill(120),
      },
    ],
    { domainHalfSizeKpc: 100 },
  );
  assert.ok(svoRes);
  assert.equal(engine.getStatus().accelMode, 'svo');
  assert.equal(engine.getStatus().svoBrickCount, 1);
  assert.equal(engine.render({ cameraPos: [0, 0.5, 2.5], cameraTarget: [0, 0, 0] }), true);

  // Clear SVO -> cleanly falls back to dense macroTex mode
  engine.clearSvoBricks();
  assert.equal(engine.getStatus().accelMode, 'macro');
  assert.equal(engine.getStatus().svoBrickCount, 0);

  // Empty/invalid SVO payload -> cleanly falls back without throwing
  const emptyRes = await engine.uploadSvoBricks([{ depth: 1, center_kpc: [0, 0, 0], half_size_kpc: 50 }]);
  assert.equal(emptyRes, null);
  assert.equal(engine.getStatus().accelMode, 'macro');

  engine.destroy();
  const afterDestroy = env.stats();
  assert.ok(afterDestroy.bufferDestroyCount >= 7, 'destroy() releases all GPU buffers including staging and SVO buffers');
});

test('buildSvoBrickAtlas excludes depth-0 root when finer bricks exist so empty-space skipping works', () => {
  const B = 8;
  const P = B + 2;
  const domainHalf = 200;
  const rootVox = new Uint8Array(P * P * P).fill(20);
  const fineVox = new Uint8Array(P * P * P).fill(200);

  // plan_streaming_bricks-shaped payload: depth-0 root brick + 2 sparse depth-3 leaf bricks
  const atlas = buildSvoBrickAtlas(
    [
      {
        depth: 0,
        center_kpc: [0, 0, 0],
        half_size_kpc: domainHalf,
        logical_dim: B,
        padded_dim: P,
        min_val: -10,
        max_val: 0,
        quantized_u8: rootVox,
      },
      {
        depth: 3,
        center_kpc: [25, 25, 25],
        half_size_kpc: 25,
        logical_dim: B,
        padded_dim: P,
        min_val: -4,
        max_val: -1,
        quantized_u8: fineVox,
      },
      {
        depth: 3,
        center_kpc: [75, 75, 25],
        half_size_kpc: 25,
        logical_dim: B,
        padded_dim: P,
        min_val: -3.5,
        max_val: -1.5,
        quantized_u8: fineVox,
      },
    ],
    { domainHalfSizeKpc: domainHalf, excludeRootFallback: true },
  );

  assert.ok(atlas);
  assert.equal(atlas.brickCount, 2, 'depth-0 root brick excluded when finer bricks exist');
  assert.ok(atlas.emptyCellCount > 500, `expected >500 empty cells out of 512, got ${atlas.emptyCellCount}`);
  assert.ok(atlas.occupancyFraction < 0.05, `expected sparse occupancy, got ${atlas.occupancyFraction}`);
  // valueRange must reflect only the rendered fine bricks, not stretched to -10..0 by the root brick
  assert.deepEqual(atlas.valueRange, [-4, -1]);

  // Root-only payload (no finer bricks) must still build a valid 1-brick atlas
  const rootOnly = buildSvoBrickAtlas(
    [
      {
        depth: 0,
        center_kpc: [0, 0, 0],
        half_size_kpc: domainHalf,
        logical_dim: B,
        padded_dim: P,
        quantized_u8: rootVox,
      },
    ],
    { domainHalfSizeKpc: domainHalf, excludeRootFallback: true },
  );
  assert.ok(rootOnly);
  assert.equal(rootOnly.brickCount, 1);
  assert.equal(rootOnly.occupancyFraction, 1);
});

test('buildSvoBrickAtlas maps bricks accurately for non-zero domainCenterKpc', () => {
  const B = 8;
  const P = B + 2;
  const domainCenter: [number, number, number] = [100, 100, 100];
  const domainHalf = 100; // [0, 200]^3 periodic box
  const vox = new Uint8Array(P * P * P).fill(160);

  // Depth-2 brick at [100..150]^3 -> center [125, 125, 125], half_size 25 -> normalized uvw [0.5..0.75]^3
  const atlas = buildSvoBrickAtlas(
    [
      {
        depth: 2,
        center_kpc: [125, 125, 125],
        half_size_kpc: 25,
        logical_dim: B,
        padded_dim: P,
        quantized_u8: vox,
      },
    ],
    { domainHalfSizeKpc: domainHalf, domainCenterKpc: domainCenter },
  );

  assert.ok(atlas);
  assert.deepEqual(atlas.domainCenterKpc, domainCenter);
  assert.equal(atlas.pageTableDim, 4);
  assert.equal(atlas.occupiedCellCount, 1);
  // Cell (2, 2, 2) covers uvw [0.5..0.75]^3
  const sampleInside = sampleSvoBrickAtlasCpu(atlas, [0.625, 0.625, 0.625]);
  assert.ok(Math.abs(sampleInside - 160 / 255) < 1e-4, `expected 160/255, got ${sampleInside}`);
  // Cell (0, 0, 0) must be empty
  assert.equal(sampleSvoBrickAtlasCpu(atlas, [0.1, 0.1, 0.1]), 0);
});
