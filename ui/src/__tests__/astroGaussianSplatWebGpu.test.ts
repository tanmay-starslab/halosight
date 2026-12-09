import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CGS_SPLAT_RECORD_STRIDE_F32,
  ASTRO_SPLAT_MODE_OPTICALLY_THIN,
  ASTRO_SPLAT_MODE_BEER_LAMBERT,
  packCgsSplats,
  decodeProgressiveSplatPrefix,
  computeSplatCov3D,
  projectSplatCov2D,
  // @ts-expect-error -- plain JS shared portal module
} from '../../../portals/shared/js/gaussianSplatRenderer.js';
import {
  ASTRO_SPLAT_WORKGROUP_SIZE,
  ASTRO_SPLAT_STORAGE_STRIDE_F32,
  ASTRO_SPLAT_STORAGE_STRIDE_BYTES,
  ASTRO_SPLAT_PROJECTED_STRIDE_BYTES,
  ASTRO_SPLAT_SORT_ENTRY_STRIDE_BYTES,
  ASTRO_SPLAT_BITONIC_UNIFORM_STRIDE_BYTES,
  ASTRO_SPLAT_HDR_FORMAT,
  ASTRO_SPLAT_PROJECT_WGSL,
  ASTRO_SPLAT_BITONIC_SORT_WGSL,
  ASTRO_SPLAT_RENDER_WGSL,
  ASTRO_SPLAT_TONEMAP_WGSL,
  nextPowerOfTwo,
  computeBitonicSortSchedule,
  computeCalibratedDimmingFactor,
  validateWebGPUSplatLimits,
  packSplatsToWebGPUStorageBuffer,
  probeWebGPUCapability,
  createAstroSplatWebGPURenderer,
  createAstroSplatBackend,
  // @ts-expect-error -- plain JS shared portal module
} from '../../../portals/shared/js/gaussianSplatWebGPU.js';

function createMockWebGL2Context() {
  let nextId = 1;
  const allocated = {
    shaders: new Set<number>(),
    programs: new Set<number>(),
    vaos: new Set<number>(),
    buffers: new Set<number>(),
  };
  const deleted = {
    shaders: new Set<number>(),
    programs: new Set<number>(),
    vaos: new Set<number>(),
    buffers: new Set<number>(),
  };
  const drawCalls: Array<{ mode: number; first: number; count: number; instances: number }> = [];

  const gl = {
    VERTEX_SHADER: 0x8b31,
    FRAGMENT_SHADER: 0x8b30,
    COMPILE_STATUS: 0x8b81,
    LINK_STATUS: 0x8b82,
    ARRAY_BUFFER: 0x8892,
    STATIC_DRAW: 0x88e4,
    DYNAMIC_DRAW: 0x88e8,
    FLOAT: 0x1406,
    BLEND: 0x0be2,
    ONE: 1,
    ONE_MINUS_SRC_ALPHA: 0x0303,
    TRIANGLE_STRIP: 0x0005,

    createShader: () => {
      const id = nextId++;
      allocated.shaders.add(id);
      return id;
    },
    shaderSource: () => {},
    compileShader: () => {},
    getShaderParameter: () => true,
    getShaderInfoLog: () => '',
    deleteShader: (id: number) => {
      deleted.shaders.add(id);
    },

    createProgram: () => {
      const id = nextId++;
      allocated.programs.add(id);
      return id;
    },
    attachShader: () => {},
    linkProgram: () => {},
    getProgramParameter: () => true,
    getProgramInfoLog: () => '',
    deleteProgram: (id: number) => {
      deleted.programs.add(id);
    },
    useProgram: () => {},
    getUniformLocation: (_prog: number, name: string) => name,

    createVertexArray: () => {
      const id = nextId++;
      allocated.vaos.add(id);
      return id;
    },
    bindVertexArray: () => {},
    deleteVertexArray: (id: number) => {
      deleted.vaos.add(id);
    },

    createBuffer: () => {
      const id = nextId++;
      allocated.buffers.add(id);
      return id;
    },
    bindBuffer: () => {},
    bufferData: () => {},
    deleteBuffer: (id: number) => {
      deleted.buffers.add(id);
    },

    enableVertexAttribArray: () => {},
    vertexAttribPointer: () => {},
    vertexAttribDivisor: () => {},
    enable: () => {},
    depthMask: () => {},
    blendFunc: () => {},
    uniformMatrix4fv: () => {},
    uniform2f: () => {},
    uniform1f: () => {},
    uniform1i: () => {},
    drawArraysInstanced: (mode: number, first: number, count: number, instances: number) => {
      drawCalls.push({ mode, first, count, instances });
    },
  };

  return { gl, allocated, deleted, drawCalls };
}

interface MockBuffer {
  id: number;
  label: string;
  size: number;
  usage: number;
  destroyed: boolean;
  destroy: () => void;
}

function createMockWebGPUDevice() {
  let nextBufId = 1;
  const allocatedBuffers = new Map<number, MockBuffer>();
  const destroyedBuffers = new Set<number>();
  const computeDispatches: Array<{
    passLabel: string;
    pipelineLabel: string;
    x: number;
    dynamicOffsets?: number[];
  }> = [];
  const renderDraws: Array<{
    pipelineLabel: string;
    vertexCount: number;
    instanceCount: number;
  }> = [];
  const renderPipelines = new Map<string, any>();

  let resolveLost!: (info: { reason: string; message: string }) => void;
  const lostPromise = new Promise<{ reason: string; message: string }>((resolve) => {
    resolveLost = resolve;
  });

  const device = {
    lost: lostPromise,
    createShaderModule: (desc: { label?: string; code: string }) => ({
      label: desc.label || 'shader',
      code: desc.code,
    }),
    createBindGroupLayout: (desc: { label?: string; entries: unknown[] }) => ({
      label: desc.label || 'bgl',
      entries: desc.entries,
    }),
    createPipelineLayout: (desc: { label?: string; bindGroupLayouts: unknown[] }) => ({
      label: desc.label || 'pl',
      bindGroupLayouts: desc.bindGroupLayouts,
    }),
    createComputePipeline: (desc: { label?: string }) => ({
      label: desc.label || 'compute-pipeline',
      getBindGroupLayout: (idx: number) => ({ pipeline: desc.label, group: idx }),
    }),
    createRenderPipeline: (desc: { label?: string; fragment?: { targets?: unknown[] } }) => {
      const pipe = {
        label: desc.label || 'render-pipeline',
        fragment: desc.fragment,
        getBindGroupLayout: (idx: number) => ({ pipeline: desc.label, group: idx }),
      };
      renderPipelines.set(pipe.label, pipe);
      return pipe;
    },
    createBuffer: (desc: { label?: string; size: number; usage: number }) => {
      const id = nextBufId++;
      const buf: MockBuffer = {
        id,
        label: desc.label || `buf-${id}`,
        size: desc.size,
        usage: desc.usage,
        destroyed: false,
        destroy() {
          if (!buf.destroyed) {
            buf.destroyed = true;
            destroyedBuffers.add(id);
          }
        },
      };
      allocatedBuffers.set(id, buf);
      return buf;
    },
    createBindGroup: (desc: { label?: string; layout: unknown; entries: unknown[] }) => ({
      label: desc.label || 'bg',
      layout: desc.layout,
      entries: desc.entries,
    }),
    createCommandEncoder: (desc?: { label?: string }) => ({
      label: desc?.label || 'encoder',
      beginComputePass: (passDesc?: { label?: string }) => {
        const passLabel = passDesc?.label || 'compute-pass';
        let currentPipeline = '';
        let lastDynOffsets: number[] | undefined;
        return {
          setPipeline(p: { label: string }) {
            currentPipeline = p.label;
          },
          setBindGroup(_idx: number, _bg: unknown, dynOffsets?: number[]) {
            lastDynOffsets = dynOffsets ? [...dynOffsets] : undefined;
          },
          dispatchWorkgroups(x: number) {
            computeDispatches.push({
              passLabel,
              pipelineLabel: currentPipeline,
              x,
              dynamicOffsets: lastDynOffsets,
            });
          },
          end() {},
        };
      },
      beginRenderPass: () => {
        let currentPipeline = '';
        return {
          setPipeline(p: { label: string }) {
            currentPipeline = p.label;
          },
          setBindGroup() {},
          draw(vertexCount: number, instanceCount: number) {
            renderDraws.push({
              pipelineLabel: currentPipeline,
              vertexCount,
              instanceCount,
            });
          },
          end() {},
        };
      },
      finish: () => ({ finished: true }),
    }),
    queue: {
      writeBuffer: () => {},
      submit: () => {},
    },
  };

  return {
    device,
    allocatedBuffers,
    destroyedBuffers,
    computeDispatches,
    renderDraws,
    renderPipelines,
    triggerDeviceLost: (message = 'simulated GPU reset') =>
      resolveLost({ reason: 'unknown', message }),
  };
}

describe('Wave 96B Astro-3DGS WebGPU WGSL Compute Pipeline & WebGL2 Fallback', () => {
  test('WGSL shaders pass structural validity, entry points, @group/@binding consistency, retainedMass renorm, and bitonic bounds', () => {
    const shaders: Array<[string, string]> = [
      ['ASTRO_SPLAT_PROJECT_WGSL', ASTRO_SPLAT_PROJECT_WGSL],
      ['ASTRO_SPLAT_BITONIC_SORT_WGSL', ASTRO_SPLAT_BITONIC_SORT_WGSL],
      ['ASTRO_SPLAT_RENDER_WGSL', ASTRO_SPLAT_RENDER_WGSL],
    ];

    for (const [name, src] of shaders) {
      assert.ok(src.trim().length > 100, `${name} must be non-empty WGSL`);
      const openBraces = (src.match(/\{/g) || []).length;
      const closeBraces = (src.match(/\}/g) || []).length;
      assert.equal(openBraces, closeBraces, `${name} has unbalanced curly braces`);
      const openParens = (src.match(/\(/g) || []).length;
      const closeParens = (src.match(/\)/g) || []).length;
      assert.equal(openParens, closeParens, `${name} has unbalanced parentheses`);
      // Must not accidentally contain GLSL directives
      assert.ok(!src.includes('#version 300 es'), `${name} must be WGSL, not GLSL`);
    }

    // Entry point declarations
    assert.match(ASTRO_SPLAT_PROJECT_WGSL, /@compute\s+@workgroup_size\(256,\s*1,\s*1\)\s*fn\s+main\b/);
    assert.match(ASTRO_SPLAT_BITONIC_SORT_WGSL, /@compute\s+@workgroup_size\(256,\s*1,\s*1\)\s*fn\s+main\b/);
    assert.match(ASTRO_SPLAT_RENDER_WGSL, /@vertex\s+fn\s+vs_main\b/);
    assert.match(ASTRO_SPLAT_RENDER_WGSL, /@fragment\s+fn\s+fs_main\b/);

    // @group/@binding layout consistency
    assert.match(ASTRO_SPLAT_PROJECT_WGSL, /@group\(0\)\s+@binding\(0\)\s+var<uniform>\s+u:\s*ProjectUniforms/);
    assert.match(ASTRO_SPLAT_PROJECT_WGSL, /@group\(0\)\s+@binding\(1\)\s+var<storage,\s*read>\s+rawSplats:\s*array<AstroGaussianSplat>/);
    assert.match(ASTRO_SPLAT_PROJECT_WGSL, /@group\(0\)\s+@binding\(2\)\s+var<storage,\s*read_write>\s+projectedSplats:\s*array<ProjectedSplat>/);
    assert.match(ASTRO_SPLAT_PROJECT_WGSL, /@group\(0\)\s+@binding\(3\)\s+var<storage,\s*read_write>\s+sortEntries:\s*array<SortEntry>/);

    assert.match(ASTRO_SPLAT_BITONIC_SORT_WGSL, /@group\(0\)\s+@binding\(0\)\s+var<uniform>\s+params:\s*BitonicSortUniforms/);
    assert.match(ASTRO_SPLAT_BITONIC_SORT_WGSL, /@group\(0\)\s+@binding\(1\)\s+var<storage,\s*read_write>\s+sortEntries:\s*array<SortEntry>/);

    assert.match(ASTRO_SPLAT_RENDER_WGSL, /@group\(0\)\s+@binding\(0\)\s+var<uniform>\s+u:\s*RenderUniforms/);
    assert.match(ASTRO_SPLAT_RENDER_WGSL, /@group\(0\)\s+@binding\(1\)\s+var<storage,\s*read>\s+projectedSplats:\s*array<ProjectedSplat>/);
    assert.match(ASTRO_SPLAT_RENDER_WGSL, /@group\(0\)\s+@binding\(2\)\s+var<storage,\s*read>\s+sortEntries:\s*array<SortEntry>/);

    // Exact retainedMass renormalization, frustum culling & OpenGL [-1,1] -> WebGPU [0,1] depth remap
    assert.ok(ASTRO_SPLAT_PROJECT_WGSL.includes('1.0 - exp(-0.5 * r2)'));
    assert.ok(ASTRO_SPLAT_PROJECT_WGSL.includes('norm2D / retainedMass'));
    assert.ok(ASTRO_SPLAT_PROJECT_WGSL.includes('writeCulledSplat(idx)'));
    assert.ok(ASTRO_SPLAT_PROJECT_WGSL.includes('0.5 * ndcCenter.z + 0.5'));

    // Bitonic sort workgroup bounds guards
    assert.ok(ASTRO_SPLAT_BITONIC_SORT_WGSL.includes('if (idx >= params.count)'));
    assert.ok(ASTRO_SPLAT_BITONIC_SORT_WGSL.includes('if (ixj > idx && ixj < params.count)'));

    // Render shader supports both optically-thin and Beer-Lambert radiative transfer
    assert.ok(ASTRO_SPLAT_RENDER_WGSL.includes('exp(-0.5 * quad)'));
    assert.ok(ASTRO_SPLAT_RENDER_WGSL.includes('1.0 - exp(-tau)'));
    assert.ok(ASTRO_SPLAT_RENDER_WGSL.includes('if (u.mode == 0u)'));
  });

  test('nextPowerOfTwo and computeBitonicSortSchedule produce exact power-of-two padding and valid bitonic sorting network', () => {
    assert.equal(nextPowerOfTwo(0), 0);
    assert.equal(nextPowerOfTwo(-5), 0);
    assert.equal(nextPowerOfTwo(1), 1);
    assert.equal(nextPowerOfTwo(2), 2);
    assert.equal(nextPowerOfTwo(3), 4);
    assert.equal(nextPowerOfTwo(5), 8);
    assert.equal(nextPowerOfTwo(255), 256);
    assert.equal(nextPowerOfTwo(256), 256);
    assert.equal(nextPowerOfTwo(257), 512);

    const trivial = computeBitonicSortSchedule(1);
    assert.equal(trivial.paddedCount, 1);
    assert.equal(trivial.passCount, 0);
    assert.deepEqual(trivial.passes, []);

    // For N = 13 -> paddedCount = 16 = 2^4 -> passes = 4*5/2 = 10
    const sched13 = computeBitonicSortSchedule(13);
    assert.equal(sched13.paddedCount, 16);
    assert.equal(sched13.workgroupSize, ASTRO_SPLAT_WORKGROUP_SIZE);
    assert.equal(sched13.dispatchCount, 1);
    assert.equal(sched13.passCount, 10);

    // For N = 300 -> paddedCount = 512 = 2^9 -> passes = 9*10/2 = 45, dispatchCount = 2
    const sched300 = computeBitonicSortSchedule(300);
    assert.equal(sched300.paddedCount, 512);
    assert.equal(sched300.dispatchCount, 2);
    assert.equal(sched300.passCount, 45);

    // Execute the exact WGSL bitonic compare-exchange schedule on an unsorted array
    // with power-of-two sentinel padding (0xffffffff) to prove correctness
    const rawKeys = [42, 7, 99, 1, 13, 88, 5, 64, 23, 19, 3, 77, 11];
    const entries = Array.from({ length: sched13.paddedCount }, (_, i) => ({
      key: i < rawKeys.length ? rawKeys[i] : 0xffffffff,
      index: i < rawKeys.length ? i : 0xffffffff,
    }));

    for (const { stage, step } of sched13.passes) {
      for (let idx = 0; idx < sched13.paddedCount; idx++) {
        const ixj = idx ^ step;
        if (ixj > idx && ixj < sched13.paddedCount) {
          const a = entries[idx];
          const b = entries[ixj];
          const ascending = (idx & stage) === 0;
          const shouldSwap = ascending ? a.key > b.key : a.key < b.key;
          if (shouldSwap) {
            entries[idx] = b;
            entries[ixj] = a;
          }
        }
      }
    }

    const sortedRealKeys = entries.slice(0, rawKeys.length).map((e) => e.key);
    assert.deepEqual(
      sortedRealKeys,
      [...rawKeys].sort((a, b) => a - b),
      'bitonic schedule must sort real keys in ascending order',
    );
    // Padded sentinels remain at the tail
    for (let i = rawKeys.length; i < sched13.paddedCount; i++) {
      assert.equal(entries[i].key, 0xffffffff);
      assert.equal(entries[i].index, 0xffffffff);
    }
  });

  test('packSplatsToWebGPUStorageBuffer converts canonical physical CGSSPLT1 records cleanly, preserves phase, and matches decoded SoA byte-for-byte', () => {
    assert.equal(CGS_SPLAT_RECORD_STRIDE_F32, 64);
    assert.equal(ASTRO_SPLAT_STORAGE_STRIDE_F32, 20);
    assert.equal(ASTRO_SPLAT_STORAGE_STRIDE_BYTES, 80);
    assert.equal(ASTRO_SPLAT_PROJECTED_STRIDE_BYTES, 80);
    assert.equal(ASTRO_SPLAT_SORT_ENTRY_STRIDE_BYTES, 8);

    const rawSplats = [
      {
        position: [1.5, -2.25, -14.0],
        scale: [3.0, 0.75, 0.5],
        quaternion: [0.1, -0.2, 0.3, 0.92736185],
        weight: 12.5,
        temperatureK: 1.2e6,
        metallicityZsun: 0.4,
        opacityKappa: 0.0,
        phase: 0,
      },
      {
        position: [-4.0, 5.5, -30.0],
        scale: [1.2, 1.1, 0.9],
        quaternion: [0.0, 0.0, 0.0, 1.0],
        weight: 4.25,
        temperatureK: 5778.0,
        metallicityZsun: 1.0,
        opacityKappa: 0.0,
        phase: 1,
      },
    ];

    const packedCgs = packCgsSplats(rawSplats, { boundingRadiusKpc: 250 });
    const decoded = decodeProgressiveSplatPrefix(packedCgs, 1.0);

    const fromRawCgs = packSplatsToWebGPUStorageBuffer(packedCgs);
    const fromSoA = packSplatsToWebGPUStorageBuffer(decoded);

    assert.equal(fromRawCgs.count, 2);
    assert.equal(fromRawCgs.byteLength, 2 * 80);
    assert.equal(fromSoA.count, 2);
    assert.equal(fromSoA.byteLength, 2 * 80);

    // Raw CGSSPLT1 binary path and decoded SoA path produce byte-identical GPU storage buffers
    const rawGpuBytes = new Uint8Array(
      fromRawCgs.buffer.buffer,
      fromRawCgs.buffer.byteOffset,
      fromRawCgs.byteLength,
    );
    const soaGpuBytes = new Uint8Array(
      fromSoA.buffer.buffer,
      fromSoA.buffer.byteOffset,
      fromSoA.byteLength,
    );
    assert.deepEqual(rawGpuBytes, soaGpuBytes);

    // Physical weights, phases, and display RGBA colors are preserved (never zeroed from opacity_kappa!)
    assert.ok(Math.abs(fromRawCgs.buffer[14] - 12.5) < 1e-5);
    assert.equal(fromRawCgs.buffer[16], 0); // Gas phase
    assert.ok(Math.abs(fromRawCgs.buffer[20 + 14] - 4.25) < 1e-5);
    assert.equal(fromRawCgs.buffer[20 + 16], 1); // Star phase
    for (let i = 0; i < 2; i++) {
      for (let c = 10; c < 14; c++) {
        const ch = fromRawCgs.buffer[i * 20 + c];
        assert.ok(Number.isFinite(ch) && ch >= 0 && ch <= 1, `RGBA channel ${c} out of [0,1]: ${ch}`);
      }
    }
  });

  test('WebGPU renderer bypasses bitonic sort in optically-thin mode, dispatches it in Beer-Lambert mode, and leaks zero GPUBuffers on dispose()', () => {
    const mock = createMockWebGPUDevice();
    const renderer = createAstroSplatWebGPURenderer(mock.device);

    const packed = packCgsSplats([
      { position: [0, 0, -5], scale: [2, 1, 1], weight: 10, importance: 40 },
      { position: [1, 2, -20], scale: [1, 1, 1], weight: 5, importance: 30 },
      { position: [-1, 0, -10], scale: [3, 0.5, 0.5], weight: 8, importance: 20 },
      { position: [0, -1, -3], scale: [0.5, 0.5, 0.5], weight: 2, importance: 10 },
      { position: [2, 1, -15], scale: [1.5, 0.8, 0.8], weight: 6, importance: 5 },
    ]);

    // Progressive prefix upload 40% -> 100% destroys replaced buffers cleanly
    const stage1 = renderer.uploadProgressivePrefix(packed, 0.4);
    assert.equal(stage1.count, 2);
    assert.equal(renderer.getSplatCount(), 2);

    const stage2 = renderer.uploadProgressivePrefix(packed, 1.0);
    assert.equal(stage2.count, 5);
    assert.equal(renderer.getSplatCount(), 5);
    assert.equal(renderer.getStats().paddedSortCount, 8);

    const viewMat = new Float32Array([
      1, 0, 0, 0,
      0, 1, 0, 0,
      0, 0, 1, 0,
      0, 0, -25, 1,
    ]);
    const projMat = new Float32Array([
      1, 0, 0, 0,
      0, 1, 0, 0,
      0, 0, 1, 0,
      0, 0, 0, 1,
    ]);
    const fakeTextureView = { label: 'swapchain-view' };

    // Optically-thin additive mode: bitonic sort is strictly bypassed!
    const thinRes = renderer.render({
      viewMatrix: viewMat,
      projMatrix: projMat,
      viewport: [1280, 720],
      focal: [640, 640],
      mode: ASTRO_SPLAT_MODE_OPTICALLY_THIN,
      textureView: fakeTextureView,
    });
    assert.equal(thinRes.backend, 'webgpu');
    assert.equal(thinRes.sorted, false);
    assert.equal(thinRes.bitonicPasses, 0);
    assert.equal(
      mock.computeDispatches.filter((d) => d.pipelineLabel === 'astro-3dgs-bitonic-sort-pipeline').length,
      0,
    );
    assert.equal(mock.renderDraws[0].pipelineLabel, 'astro-3dgs-render-thin');
    assert.equal(mock.renderDraws[0].vertexCount, 4);
    assert.equal(mock.renderDraws[0].instanceCount, 5);

    // Beer-Lambert mode: bitonic sort dispatches exact 6 passes for paddedCount = 8 (2^3 => 3*4/2 = 6)
    const dustRes = renderer.render({
      viewMatrix: viewMat,
      projMatrix: projMat,
      viewport: [1280, 720],
      focal: [640, 640],
      mode: ASTRO_SPLAT_MODE_BEER_LAMBERT,
      textureView: fakeTextureView,
    });
    assert.equal(dustRes.sorted, true);
    assert.equal(dustRes.bitonicPasses, 6);
    const bitonicDispatches = mock.computeDispatches.filter(
      (d) => d.pipelineLabel === 'astro-3dgs-bitonic-sort-pipeline',
    );
    assert.equal(bitonicDispatches.length, 6);
    for (let i = 0; i < 6; i++) {
      assert.deepEqual(bitonicDispatches[i].dynamicOffsets, [
        i * ASTRO_SPLAT_BITONIC_UNIFORM_STRIDE_BYTES,
      ]);
    }
    assert.equal(mock.renderDraws[1].pipelineLabel, 'astro-3dgs-render-beer-lambert');

    // Verify blend states configured on both render pipelines
    const thinTarget = mock.renderPipelines.get('astro-3dgs-render-thin').fragment.targets[0];
    assert.equal(thinTarget.blend.color.srcFactor, 'one');
    assert.equal(thinTarget.blend.color.dstFactor, 'one');

    const dustTarget = mock.renderPipelines.get('astro-3dgs-render-beer-lambert').fragment.targets[0];
    assert.equal(dustTarget.blend.color.srcFactor, 'one');
    assert.equal(dustTarget.blend.color.dstFactor, 'one-minus-src-alpha');

    // Deterministic zero-leak disposal releases every single allocated GPUBuffer
    renderer.dispose();
    assert.equal(renderer.isDisposed(), true);
    assert.equal(renderer.getStats().activeBufferCount, 0);
    assert.equal(mock.destroyedBuffers.size, mock.allocatedBuffers.size);

    // Idempotent second dispose + post-dispose render guard
    renderer.dispose();
    assert.throws(
      () =>
        renderer.render({
          viewMatrix: viewMat,
          projMatrix: projMat,
          viewport: [1280, 720],
          focal: [640, 640],
        }),
      /disposed/i,
    );
  });

  test('probeWebGPUCapability is non-throwing and createAstroSplatBackend automatically falls back to WebGL2 when WebGPU is absent or device is lost', async () => {
    // 1. Missing navigator.gpu -> non-throwing probe
    const probeMissing = await probeWebGPUCapability({ gpu: null });
    assert.equal(probeMissing.available, false);
    assert.equal(probeMissing.adapter, null);

    // 2. Rejecting requestAdapter() -> non-throwing probe
    const probeReject = await probeWebGPUCapability({
      gpu: {
        requestAdapter: async () => {
          throw new Error('blocked by sandbox');
        },
      },
    });
    assert.equal(probeReject.available, false);
    assert.match(probeReject.reason, /blocked by sandbox/);

    // 3. createAstroSplatBackend automatically falls back to WebGL2 when gpu is absent
    const mockGl = createMockWebGL2Context();
    let fallbackNotified = '';
    const glBackend = await createAstroSplatBackend({
      gpu: null,
      gl: mockGl.gl as unknown as WebGL2RenderingContext,
      onFallback: (reason: string) => {
        fallbackNotified = reason;
      },
    });
    assert.equal(glBackend.backend, 'webgl2');
    assert.ok(fallbackNotified.length > 0);

    const packed = packCgsSplats([
      { position: [0, 0, -8], scale: [1, 1, 1], weight: 5, importance: 10 },
      { position: [2, -1, -12], scale: [2, 1, 0.5], weight: 8, importance: 20 },
    ]);
    glBackend.uploadProgressivePrefix(packed, 1.0);
    assert.equal(glBackend.getSplatCount(), 2);

    const identity = new Float32Array([
      1, 0, 0, 0,
      0, 1, 0, 0,
      0, 0, 1, 0,
      0, 0, -20, 1,
    ]);
    glBackend.render({
      viewMatrix: identity,
      projMatrix: identity,
      viewport: [800, 600],
      focal: [400, 400],
      mode: ASTRO_SPLAT_MODE_OPTICALLY_THIN,
    });
    assert.equal(mockGl.drawCalls.length, 1);

    glBackend.dispose();
    assert.equal(glBackend.isDisposed(), true);
    assert.deepEqual(mockGl.deleted.buffers, mockGl.allocated.buffers);
    assert.deepEqual(mockGl.deleted.vaos, mockGl.allocated.vaos);
    assert.deepEqual(mockGl.deleted.shaders, mockGl.allocated.shaders);
    assert.deepEqual(mockGl.deleted.programs, mockGl.allocated.programs);

    // 4. Runtime WebGPU device loss cleanly disposes WebGPU buffers and transitions to WebGL2
    const mockGpu = createMockWebGPUDevice();
    const mockGlFallback = createMockWebGL2Context();
    const hybridBackend = await createAstroSplatBackend({
      gpu: {
        requestAdapter: async () => ({
          requestDevice: async () => mockGpu.device,
        }),
        getPreferredCanvasFormat: () => 'bgra8unorm',
      },
      gl: mockGlFallback.gl as unknown as WebGL2RenderingContext,
      mode: ASTRO_SPLAT_MODE_BEER_LAMBERT,
    });

    assert.equal(hybridBackend.backend, 'webgpu');
    hybridBackend.uploadProgressivePrefix(packed, 1.0);
    assert.equal(hybridBackend.getSplatCount(), 2);

    // Trigger simulated device loss and allow microtask queue to run fallback handler
    mockGpu.triggerDeviceLost('driver TDR reset');
    await new Promise((resolve) => setTimeout(resolve, 10));

    assert.equal(hybridBackend.backend, 'webgl2');
    assert.match(hybridBackend.fallbackReason || '', /device lost/i);
    assert.equal(hybridBackend.getSplatCount(), 2);
    assert.equal(hybridBackend.getMode(), ASTRO_SPLAT_MODE_BEER_LAMBERT);
    // All WebGPU buffers must have been destroyed during fallback transition!
    assert.equal(mockGpu.destroyedBuffers.size, mockGpu.allocatedBuffers.size);

    hybridBackend.dispose();
    assert.equal(hybridBackend.isDisposed(), true);
    assert.deepEqual(mockGlFallback.deleted.buffers, mockGlFallback.allocated.buffers);
    assert.deepEqual(mockGlFallback.deleted.vaos, mockGlFallback.allocated.vaos);
  });

  test('canvas-only WebGPU lock-in falls back via replacement canvas and preserves raw CGSSPLT1 uploads across device loss', async () => {
    const mockGpu = createMockWebGPUDevice();
    const mockGlReplacement = createMockWebGL2Context();

    function createSpecLockedCanvas(glContext: unknown) {
      let lockedMode: string | null = null;
      const canvas: Record<string, any> = {
        width: 1280,
        height: 720,
        className: 'astro-viewport',
        id: 'astro-canvas',
        style: { cssText: 'width:100%;height:100%;' },
        parentNode: null,
        ownerDocument: null,
        getContext(kind: string) {
          if (lockedMode && lockedMode !== kind) {
            return null;
          }
          if (kind === 'webgpu') {
            lockedMode = 'webgpu';
            return {
              configure: () => {},
              getCurrentTexture: () => ({ createView: () => ({ label: 'view' }) }),
            };
          }
          if (kind === 'webgl2') {
            lockedMode = 'webgl2';
            return glContext;
          }
          return null;
        },
      };
      return canvas;
    }

    const replacementCanvas = createSpecLockedCanvas(mockGlReplacement.gl);
    let replacedOld: unknown = null;
    let replacedNew: unknown = null;
    const primaryCanvas = createSpecLockedCanvas(null);
    primaryCanvas.parentNode = {
      replaceChild(newNode: unknown, oldNode: unknown) {
        replacedNew = newNode;
        replacedOld = oldNode;
      },
    };
    primaryCanvas.ownerDocument = {
      createElement(tag: string) {
        assert.equal(tag, 'canvas');
        return replacementCanvas;
      },
    };

    const backend = await createAstroSplatBackend({
      canvas: primaryCanvas as unknown as HTMLCanvasElement,
      gpu: {
        requestAdapter: async () => ({
          requestDevice: async () => mockGpu.device,
        }),
        getPreferredCanvasFormat: () => 'bgra8unorm',
      },
      mode: ASTRO_SPLAT_MODE_BEER_LAMBERT,
    });

    assert.equal(backend.backend, 'webgpu');
    // Confirm the primary canvas is now spec-locked to webgpu (webgl2 returns null)
    assert.equal(primaryCanvas.getContext('webgl2'), null);

    // Upload a RAW CGSSPLT1 ArrayBuffer directly via uploadSplats() while WebGPU is active
    const rawPacked = packCgsSplats([
      { position: [0, 0, -5], scale: [1, 1, 1], weight: 4, importance: 30 },
      { position: [1, -1, -12], scale: [2, 1, 0.5], weight: 7, importance: 20 },
      { position: [-2, 1, -20], scale: [0.8, 0.8, 0.8], weight: 3, importance: 10 },
    ]);
    const rawArrayBuffer = rawPacked.buffer.slice(
      rawPacked.byteOffset,
      rawPacked.byteOffset + rawPacked.byteLength,
    );
    const uploadRes = backend.uploadSplats(rawArrayBuffer);
    assert.equal(uploadRes.count, 3);
    assert.equal(backend.getSplatCount(), 3);

    // Trigger runtime device loss: must swap in replacement canvas and decode raw CGSSPLT1 for WebGL2
    mockGpu.triggerDeviceLost('context lost on locked canvas');
    await new Promise((resolve) => setTimeout(resolve, 10));

    assert.equal(backend.backend, 'webgl2');
    assert.equal(replacedOld, primaryCanvas);
    assert.equal(replacedNew, replacementCanvas);
    assert.equal(backend.canvas, replacementCanvas);
    assert.equal(backend.getSplatCount(), 3);
    assert.equal(mockGpu.destroyedBuffers.size, mockGpu.allocatedBuffers.size);

    // Uploading another raw CGSSPLT1 buffer directly while WebGL2 is active must also decode cleanly
    const reupload = backend.uploadSplats(rawPacked);
    assert.equal(reupload.count, 3);
    assert.equal(backend.getSplatCount(), 3);

    backend.dispose();
    assert.equal(backend.isDisposed(), true);
    assert.deepEqual(mockGlReplacement.deleted.buffers, mockGlReplacement.allocated.buffers);
    assert.deepEqual(mockGlReplacement.deleted.vaos, mockGlReplacement.allocated.vaos);
  });

  test('F-05 & F-06: WGSL rejects NaN splats/fragments and backend tears down GPUDevice + GPUCanvasContext on dispose and fallback', async () => {
    // F-05 WGSL NaN/Inf culling & discard assertions
    assert.ok(ASTRO_SPLAT_PROJECT_WGSL.includes('fn isFiniteF32'));
    assert.ok(ASTRO_SPLAT_PROJECT_WGSL.includes('!(camPos.z < -1e-4)'));
    assert.ok(ASTRO_SPLAT_PROJECT_WGSL.includes('!(abs(clipCenter.w) >= 1e-6)'));
    assert.ok(ASTRO_SPLAT_RENDER_WGSL.includes('!(quad <= r2)'));

    // F-06 Case 1: Normal dispose() calls context.unconfigure() and device.destroy()
    let unconfigureCount = 0;
    let destroyCount = 0;
    const mockGpu1 = createMockWebGPUDevice();
    (mockGpu1.device as unknown as { destroy: () => void }).destroy = () => {
      destroyCount++;
    };
    const mockCanvas1 = {
      getContext(kind: string) {
        if (kind === 'webgpu') {
          return {
            configure: () => {},
            unconfigure: () => {
              unconfigureCount++;
            },
            getCurrentTexture: () => ({ createView: () => ({}) }),
          };
        }
        return null;
      },
    };
    const backend1 = await createAstroSplatBackend({
      canvas: mockCanvas1 as unknown as HTMLCanvasElement,
      gpu: {
        requestAdapter: async () => ({
          requestDevice: async () => mockGpu1.device,
        }),
        getPreferredCanvasFormat: () => 'bgra8unorm',
      },
    });
    assert.equal(backend1.backend, 'webgpu');
    backend1.dispose();
    assert.equal(unconfigureCount, 1, 'dispose() must unconfigure owned GPUCanvasContext');
    assert.equal(destroyCount, 1, 'dispose() must destroy owned GPUDevice');

    // F-06 Case 2: Validation failure fallback calls context.unconfigure() and device.destroy()
    let fallbackUnconfigure = 0;
    let fallbackDestroy = 0;
    const mockGpu2 = createMockWebGPUDevice();
    const dev2 = mockGpu2.device as unknown as {
      destroy: () => void;
      pushErrorScope: (filter: string) => void;
      popErrorScope: () => Promise<{ message: string } | null>;
    };
    dev2.destroy = () => {
      fallbackDestroy++;
    };
    dev2.pushErrorScope = () => {};
    dev2.popErrorScope = async () => ({ message: 'simulated pipeline validation error' });

    const mockGl = createMockWebGL2Context();
    const mockCanvas2 = {
      getContext(kind: string) {
        if (kind === 'webgpu') {
          return {
            configure: () => {},
            unconfigure: () => {
              fallbackUnconfigure++;
            },
            getCurrentTexture: () => ({ createView: () => ({}) }),
          };
        }
        if (kind === 'webgl2') return mockGl.gl;
        return null;
      },
    };
    const backend2 = await createAstroSplatBackend({
      canvas: mockCanvas2 as unknown as HTMLCanvasElement,
      gpu: {
        requestAdapter: async () => ({
          requestDevice: async () => mockGpu2.device,
        }),
        getPreferredCanvasFormat: () => 'bgra8unorm',
      },
    });
    assert.equal(backend2.backend, 'webgl2');
    assert.equal(fallbackUnconfigure, 1, 'validation fallback must unconfigure GPUCanvasContext');
    assert.equal(fallbackDestroy, 1, 'validation fallback must destroy leaked GPUDevice');
    backend2.dispose();
  });

  test('Beer-Lambert WebGPU storage buffer and WGSL compute shader carry opacity_kappa into tau = kappa * w * G', () => {
    const packed = packCgsSplats([
      {
        position: [0, 0, -10],
        scale: [1, 1, 1],
        weight: 100.0,
        opacityKappa: 0.0,
        phase: 2,
      },
      {
        position: [1, 0, -12],
        scale: [1, 1, 1],
        weight: 50.0,
        opacityKappa: 1.0e-7,
        phase: 2,
      },
    ]);
    const gpuBuf = packSplatsToWebGPUStorageBuffer(packed);
    assert.equal(gpuBuf.count, 2);
    // Record 0 (weight 100) has kappa = 0.0, phase = 2; Record 1 (weight 50) has kappa = 1e-7, phase = 2
    assert.equal(gpuBuf.buffer[14], 100.0);
    assert.equal(gpuBuf.buffer[15], 0.0);
    assert.equal(gpuBuf.buffer[16], 2.0);
    assert.equal(gpuBuf.buffer[20 + 14], 50.0);
    assert.ok(Math.abs(gpuBuf.buffer[20 + 15] - 1.0e-7) < 1e-12);
    assert.equal(gpuBuf.buffer[20 + 16], 2.0);

    // WGSL compute shader validates opacityKappa and scales tauFluxWeight in Beer-Lambert mode
    assert.ok(ASTRO_SPLAT_PROJECT_WGSL.includes('opacityKappa: f32'));
    assert.ok(ASTRO_SPLAT_PROJECT_WGSL.includes('!isFiniteF32(s.opacityKappa)'));
    assert.ok(ASTRO_SPLAT_PROJECT_WGSL.includes('max(0.0, s.weight) * max(0.0, s.opacityKappa)'));
    assert.ok(ASTRO_SPLAT_PROJECT_WGSL.includes('u.mode != 0u'));
  });

  test('R7-1: HDR rgba16float accumulation + asinh tone-map prevents clipping on physical M_sun weights and hybridAdditive avoids volume occlusion', () => {
    // Structural checks on ASTRO_SPLAT_TONEMAP_WGSL
    assert.match(ASTRO_SPLAT_TONEMAP_WGSL, /@vertex\s+fn\s+vs_tonemap\b/);
    assert.match(ASTRO_SPLAT_TONEMAP_WGSL, /@fragment\s+fn\s+fs_tonemap\b/);
    assert.ok(ASTRO_SPLAT_TONEMAP_WGSL.includes('asinh('));
    assert.ok(ASTRO_SPLAT_TONEMAP_WGSL.includes('return vec4<f32>(mapped, 0.0)'));
    assert.ok(ASTRO_SPLAT_RENDER_WGSL.includes('select(intensity, 0.0, u.hybridAdditive != 0u)'));

    // Physical weight calibration prevents fp16 overflow and 8-bit UNORM clipping
    assert.ok(Math.abs(computeCalibratedDimmingFactor(1e6, 1) - 1e-6) < 1e-12);
    assert.equal(computeCalibratedDimmingFactor(0.5, 1), 1.0);

    // Mock WebGPU device with createTexture to verify full HDR rgba16float + tonemap path
    const mock = createMockWebGPUDevice();
    const createdTextures: Array<{ format: string; width: number; height: number; destroyed: boolean }> = [];
    (mock.device as Record<string, unknown>).createTexture = (desc: {
      format: string;
      size: { width: number; height: number };
    }) => {
      const tex = {
        format: desc.format,
        width: desc.size.width,
        height: desc.size.height,
        destroyed: false,
        createView: () => ({ label: 'hdr-view' }),
        destroy() {
          tex.destroyed = true;
        },
      };
      createdTextures.push(tex);
      return tex;
    };

    const renderer = createAstroSplatWebGPURenderer(mock.device);
    const thinTarget = mock.renderPipelines.get('astro-3dgs-render-thin').fragment.targets[0];
    assert.equal(thinTarget.format, ASTRO_SPLAT_HDR_FORMAT, 'optically-thin pipeline targets rgba16float HDR buffer');

    const packed = packCgsSplats([
      { position: [0, 0, -10], scale: [1, 1, 1], weight: 1.0e6, opacityKappa: 0.0, phase: 0 },
      { position: [2, 0, -12], scale: [1, 1, 1], weight: 3.0e6, opacityKappa: 0.0, phase: 1 },
    ]);
    renderer.uploadSplats(packed);

    const viewMat = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, -20, 1]);
    const projMat = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, -1, -1, 0, 0, -1, 0]);
    const res = renderer.render({
      viewMatrix: viewMat,
      projMatrix: projMat,
      viewport: [640, 480],
      focal: [320, 320],
      mode: ASTRO_SPLAT_MODE_OPTICALLY_THIN,
      hybridAdditive: true,
      textureView: { label: 'swapchain-view' },
    });

    assert.equal(res.hdrToneMapped, true);
    assert.equal(res.hybridAdditive, true);
    // Mean weight = 2e6 => calibrated dimmingFactor = 5e-7
    assert.ok(Math.abs(res.dimmingFactor - 5.0e-7) < 1e-12);
    assert.equal(createdTextures.length, 1);
    assert.equal(createdTextures[0].format, 'rgba16float');
    assert.equal(mock.renderDraws.length, 2);
    assert.equal(mock.renderDraws[0].pipelineLabel, 'astro-3dgs-render-thin');
    assert.equal(mock.renderDraws[1].pipelineLabel, 'astro-3dgs-tonemap');
    assert.equal(mock.renderDraws[1].vertexCount, 3);

    renderer.dispose();
    assert.equal(createdTextures[0].destroyed, true, 'HDR texture must be destroyed on dispose()');
    assert.equal(renderer.getStats().activeTextureCount, 0);
  });

  test('R7-2: Beer-Lambert WGSL preserves phase, renders zero-kappa Gas/Star/Filament emitters behind pure-absorber Dust, and never multiplies transmittance by color.a', () => {
    const packed = packCgsSplats([
      { position: [0, 0, -20], scale: [1, 1, 1], weight: 10, opacityKappa: 0.0, phase: 0 }, // Gas
      { position: [0, 0, -15], scale: [1, 1, 1], weight: 20, opacityKappa: 0.0, phase: 1 }, // Star
      { position: [0, 0, -10], scale: [1, 1, 1], weight: 5, opacityKappa: 0.5, phase: 2 },  // Dust
      { position: [0, 0, -18], scale: [1, 1, 1], weight: 8, opacityKappa: 0.0, phase: 3 },  // Filament
    ]);
    const gpuBuf = packSplatsToWebGPUStorageBuffer(packed);
    const phases = Array.from({ length: 4 }, (_, i) => gpuBuf.buffer[i * 20 + 16]).sort();
    assert.deepEqual(phases, [0, 1, 2, 3]);

    // Project shader checks color & phase finiteness and separates emissionFluxWeight from tauFluxWeight
    assert.ok(ASTRO_SPLAT_PROJECT_WGSL.includes('phase: f32'));
    assert.ok(ASTRO_SPLAT_PROJECT_WGSL.includes('!isFiniteF32(s.r)'));
    assert.ok(ASTRO_SPLAT_PROJECT_WGSL.includes('!isFiniteF32(s.phase)'));
    assert.ok(ASTRO_SPLAT_PROJECT_WGSL.includes('let emissionFluxWeight = max(0.0, s.weight) * truncNorm'));

    // Render shader implements pure-absorber Dust (rgb=0), zero-kappa emitters (alpha=0), and no color.a scaling on 1-exp(-tau)
    assert.ok(ASTRO_SPLAT_RENDER_WGSL.includes('let isDust = abs(in.phase - 2.0) < 0.5'));
    assert.ok(ASTRO_SPLAT_RENDER_WGSL.includes('return vec4<f32>(0.0, 0.0, 0.0, alpha)'));
    assert.ok(ASTRO_SPLAT_RENDER_WGSL.includes('return vec4<f32>(in.color.rgb * emission, 0.0)'));
    assert.ok(!ASTRO_SPLAT_RENDER_WGSL.includes('* clamp(in.color.a'));
  });

  test('R7-3: ASTRO_SPLAT_PROJECT_WGSL branches on orthographic projection and matches projectSplatCov2D(perspective: false)', () => {
    assert.ok(ASTRO_SPLAT_PROJECT_WGSL.includes('abs(u.projMatrix[2][3]) < 1e-6 && u.projMatrix[3][3] > 0.5'));
    assert.ok(ASTRO_SPLAT_PROJECT_WGSL.includes('(!isOrtho && !(camPos.z < -1e-4))'));
    assert.ok(ASTRO_SPLAT_PROJECT_WGSL.includes('if (isOrtho)'));
    assert.ok(ASTRO_SPLAT_PROJECT_WGSL.includes('j00 = u.focal.x;'));
    assert.ok(ASTRO_SPLAT_PROJECT_WGSL.includes('j11 = u.focal.y;'));

    // Verify orthographic projection matrix (proj[11] === 0, proj[15] === 1) matches CPU reference
    const orthoProj = new Float32Array([
      0.01, 0, 0, 0,
      0, 0.01, 0, 0,
      0, 0, -0.0001, 0,
      0, 0, 0, 1,
    ]);
    const isOrtho = Math.abs(orthoProj[11]) < 1e-6 && orthoProj[15] > 0.5;
    assert.equal(isOrtho, true);
    const cov3d = computeSplatCov3D([2, 1, 0.5], [0, 0, 0, 1]);
    const refOrtho = projectSplatCov2D(
      cov3d,
      new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]),
      10,
      10,
      { perspective: false, lowPassVariance: 0.3 },
    );
    assert.ok(Math.abs(refOrtho.cxx - (10 * 10 * 4 + 0.3)) < 1e-6);
    assert.ok(Math.abs(refOrtho.cyy - (10 * 10 * 1 + 0.3)) < 1e-6);
  });

  test('R7-4: WebGPU device limits are requested, checked in uploadSplats, and trigger clean fallback or clear error', async () => {
    const checkFail = validateWebGPUSplatLimits({ maxStorageBufferBindingSize: 1024 }, 32);
    assert.equal(checkFail.ok, false);
    assert.match(checkFail.reason || '', /maxStorageBufferBindingSize/);

    const wgFail = validateWebGPUSplatLimits({ maxComputeWorkgroupsPerDimension: 2 }, 1000);
    assert.equal(wgFail.ok, false);
    assert.match(wgFail.reason || '', /maxComputeWorkgroupsPerDimension/);

    // Renderer throws a clear error when device.limits.maxStorageBufferBindingSize is exceeded
    const mockLimited = createMockWebGPUDevice();
    (mockLimited.device as Record<string, unknown>).limits = {
      maxStorageBufferBindingSize: 1024,
      maxBufferSize: 1024 * 1024,
      maxComputeWorkgroupsPerDimension: 65535,
    };
    const renderer = createAstroSplatWebGPURenderer(mockLimited.device);
    const bigSplats = {
      count: 32,
      positions: new Float32Array(32 * 3),
      scales: new Float32Array(32 * 3).fill(1),
      quaternions: new Float32Array(32 * 4),
      colors: new Float32Array(32 * 4).fill(1),
      weights: new Float32Array(32).fill(1),
    };
    assert.throws(() => renderer.uploadSplats(bigSplats), /maxStorageBufferBindingSize/i);
    renderer.dispose();

    // Backend requests elevated requiredLimits clamped to adapter.limits AND falls back to WebGL2 on limit overflow
    let requestedDesc: Record<string, any> | undefined;
    const mockGl = createMockWebGL2Context();
    const mockGpu2 = createMockWebGPUDevice();
    (mockGpu2.device as Record<string, unknown>).limits = {
      maxStorageBufferBindingSize: 1024,
      maxBufferSize: 1024 * 1024,
      maxComputeWorkgroupsPerDimension: 65535,
    };
    const backend = await createAstroSplatBackend({
      gpu: {
        requestAdapter: async () => ({
          limits: {
            maxStorageBufferBindingSize: 512 * 1024 * 1024,
            maxBufferSize: 512 * 1024 * 1024,
            maxComputeWorkgroupsPerDimension: 65535,
          },
          requestDevice: async (desc?: Record<string, any>) => {
            requestedDesc = desc;
            return mockGpu2.device;
          },
        }),
        getPreferredCanvasFormat: () => 'bgra8unorm',
      },
      gl: mockGl.gl as unknown as WebGL2RenderingContext,
    });
    assert.equal(requestedDesc?.requiredLimits?.maxStorageBufferBindingSize, 512 * 1024 * 1024);
    assert.equal(backend.backend, 'webgpu');

    const uploadRes = backend.uploadSplats(bigSplats);
    assert.equal(backend.backend, 'webgl2', 'exceeding WebGPU storage limit must fall back to WebGL2 cleanly');
    assert.equal(uploadRes.count, 32);
    assert.match(backend.fallbackReason || '', /maxStorageBufferBindingSize/);
    backend.dispose();
  });

  test('R7-5: getContext("webgpu") === null falls back to WebGL2 and device.lost without WebGL2 resets backend to "none"', async () => {
    const mockGpu = createMockWebGPUDevice();
    const mockGl = createMockWebGL2Context();
    const nullWebGpuCanvas = {
      getContext(kind: string) {
        if (kind === 'webgpu') return null;
        if (kind === 'webgl2') return mockGl.gl;
        return null;
      },
    };
    const b1 = await createAstroSplatBackend({
      canvas: nullWebGpuCanvas as unknown as HTMLCanvasElement,
      gpu: {
        requestAdapter: async () => ({ requestDevice: async () => mockGpu.device }),
        getPreferredCanvasFormat: () => 'bgra8unorm',
      },
    });
    assert.equal(b1.backend, 'webgl2', 'null webgpu context must fall back to WebGL2 instead of silent no-op');
    assert.match(b1.fallbackReason || '', /getContext\("webgpu"\) returned null/);
    b1.dispose();

    // device.lost when WebGL2 is unavailable must reset backend to "none" and dispose cleanly
    const mockGpu2 = createMockWebGPUDevice();
    const b2 = await createAstroSplatBackend({
      gpu: {
        requestAdapter: async () => ({ requestDevice: async () => mockGpu2.device }),
        getPreferredCanvasFormat: () => 'bgra8unorm',
      },
    });
    assert.equal(b2.backend, 'webgpu');
    mockGpu2.triggerDeviceLost('fatal GPU hang');
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(b2.backend, 'none');
    assert.equal(b2.isDisposed(), true);
    assert.match(b2.fallbackReason || '', /WebGL2 fallback unavailable/);
  });

  test('R7-6: Static Beer-Lambert frames reuse cached bitonic sort, zero scales are preserved, and empty upload clears swapchain', () => {
    // Zero scales must not turn into 1.0
    const zeroScalePacked = packSplatsToWebGPUStorageBuffer({
      count: 1,
      positions: new Float32Array([0, 0, -5]),
      scales: new Float32Array([0, 0, 0]),
      quaternions: new Float32Array([0, 0, 0, 1]),
      colors: new Float32Array([1, 1, 1, 1]),
      weights: new Float32Array([1]),
    });
    assert.equal(zeroScalePacked.buffer[3], 0);
    assert.equal(zeroScalePacked.buffer[4], 0);
    assert.equal(zeroScalePacked.buffer[5], 0);

    const mock = createMockWebGPUDevice();
    let clearPasses = 0;
    const origEncoder = mock.device.createCommandEncoder;
    mock.device.createCommandEncoder = (desc?: { label?: string }) => {
      const enc = origEncoder(desc);
      const origBegin = enc.beginRenderPass;
      enc.beginRenderPass = (rpDesc?: { label?: string }) => {
        if (rpDesc?.label === 'astro-3dgs-clear-pass') clearPasses += 1;
        return origBegin();
      };
      return enc;
    };

    const renderer = createAstroSplatWebGPURenderer(mock.device, {
      mode: ASTRO_SPLAT_MODE_BEER_LAMBERT,
    });
    const packed = packCgsSplats([
      { position: [0, 0, -5], scale: [1, 1, 1], weight: 10 },
      { position: [1, 0, -10], scale: [1, 1, 1], weight: 5 },
      { position: [-1, 0, -15], scale: [1, 1, 1], weight: 8 },
      { position: [0, 1, -20], scale: [1, 1, 1], weight: 3 },
    ]);
    renderer.uploadSplats(packed);

    const viewMat = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, -25, 1]);
    const projMat = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, -1, -1, 0, 0, -1, 0]);
    const frame = {
      viewMatrix: viewMat,
      projMatrix: projMat,
      viewport: [800, 600],
      focal: [400, 400],
      mode: ASTRO_SPLAT_MODE_BEER_LAMBERT,
      textureView: { label: 'view' },
    };

    const first = renderer.render(frame);
    assert.equal(first.sorted, true);
    assert.equal(first.sortCached, false);
    assert.equal(first.bitonicPasses, 3); // padded=4 => 2*3/2 = 3

    mock.computeDispatches.length = 0;
    const second = renderer.render(frame);
    assert.equal(second.sorted, false);
    assert.equal(second.sortCached, true);
    assert.equal(second.bitonicPasses, 0);
    assert.equal(
      mock.computeDispatches.filter((d) => d.pipelineLabel === 'astro-3dgs-bitonic-sort-pipeline').length,
      0,
      'static Beer-Lambert frame must dispatch 0 bitonic sort passes',
    );

    // Camera depth change invalidates sort cache
    const movedView = new Float32Array(viewMat);
    movedView[14] = -40;
    const third = renderer.render({ ...frame, viewMatrix: movedView });
    assert.equal(third.sorted, true);
    assert.equal(third.bitonicPasses, 3);

    // Empty upload still submits a clear render pass so stale splats never linger
    renderer.uploadSplats({ count: 0 });
    const emptyRes = renderer.render(frame);
    assert.equal(emptyRes.splatCount, 0);
    assert.equal(clearPasses, 1);

    renderer.dispose();
  });
});
