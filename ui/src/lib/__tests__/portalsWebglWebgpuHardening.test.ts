import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
// @ts-expect-error -- plain JS portal module without type declarations
import { FRAG, FRAG_STORY } from '../../../../portals/shared/js/raymarch.js';
import {
  HISTOGRAM_COMPUTE_WGSL,
  WEBGPU_HISTOGRAM_BINS,
  WebGpuRaymarchEngine,
  computeHistogramCpu,
  // @ts-expect-error -- plain JS portal module without type declarations
} from '../../../../portals/cgm/js/webgpu_engine.js';

const REPO_ROOT = resolve(process.cwd(), '..');

function readRepoFile(relPath: string): string {
  return readFileSync(resolve(REPO_ROOT, relPath), 'utf8');
}

function makeHistogramMockEnv(opts: {
  maxComputeWorkgroupsPerDimension?: number;
  mapDelayMs?: number;
} = {}) {
  const maxWg = opts.maxComputeWorkgroupsPerDimension ?? 65535;
  const mapDelayMs = opts.mapDelayMs ?? 0;
  const dispatches: number[] = [];
  let activeMaps = 0;
  let maxConcurrentMaps = 0;
  let totalMaps = 0;
  let totalUnmaps = 0;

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
    limits: {
      maxTextureDimension3D: 256,
      maxComputeWorkgroupsPerDimension: maxWg,
    },
    createBuffer(desc: { size: number; usage: number }) {
      const backing = new ArrayBuffer(desc.size);
      const isReadback = Boolean(desc.usage & 0x0001);
      let isMappedOrPending = false;
      return {
        size: desc.size,
        usage: desc.usage,
        mapAsync: async () => {
          if (isReadback) {
            if (isMappedOrPending) {
              throw new Error('OperationError: histReadbackBuffer.mapAsync called while already mapped/pending');
            }
            isMappedOrPending = true;
            activeMaps++;
            totalMaps++;
            if (activeMaps > maxConcurrentMaps) maxConcurrentMaps = activeMaps;
            if (mapDelayMs > 0) {
              await new Promise((r) => setTimeout(r, mapDelayMs));
            }
          }
        },
        getMappedRange: () => backing,
        unmap: () => {
          if (isReadback) {
            if (!isMappedOrPending) {
              throw new Error('unmap called when not mapped');
            }
            isMappedOrPending = false;
            activeMaps--;
            totalUnmaps++;
          }
        },
        destroy: () => {},
      };
    },
    createTexture(desc: { size: number[] }) {
      return { size: desc.size, createView: () => ({}), destroy: () => {} };
    },
    createSampler: () => ({}),
    createShaderModule: () => ({}),
    createComputePipeline: () => ({ getBindGroupLayout: () => ({}) }),
    createRenderPipeline: () => ({ getBindGroupLayout: () => ({}) }),
    createBindGroup: () => ({}),
    createCommandEncoder: () => ({
      beginComputePass: () => ({
        setPipeline: () => {},
        setBindGroup: () => {},
        dispatchWorkgroups: (x: number) => {
          if (x > maxWg) {
            throw new Error(`WebGPU validation error: dispatchWorkgroups(${x}) exceeds maxComputeWorkgroupsPerDimension (${maxWg})`);
          }
          dispatches.push(x);
        },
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
    engine: new WebGpuRaymarchEngine(canvas, device, context, 'bgra8unorm', 'MockGPU'),
    dispatches,
    stats: () => ({ maxConcurrentMaps, totalMaps, totalUnmaps, activeMaps }),
  };
}

// Finding 1: raymarch.js GLSL ES 3.00 smoothstep(edge0 >= edge1) UB
test('raymarch.js guards uNear smoothstep and avoids reversed uMask0 smoothstep', () => {
  for (const src of [FRAG, FRAG_STORY] as string[]) {
    assert.ok(
      src.includes('uNear.y > uNear.x ? smoothstep(uNear.x, uNear.y, tk) : 1.0'),
      'expected guarded near-fade smoothstep in raymarch shader'
    );
    assert.equal(
      src.includes('h * smoothstep(uNear.x, uNear.y, tk)'),
      false,
      'unguarded smoothstep(uNear.x, uNear.y, tk) must not remain'
    );
  }
  assert.ok(
    FRAG.includes('1.0 - smoothstep(0.75 * uMask0, uMask0, bimp)'),
    'limb vignette must use ascending smoothstep edges (0.75 * uMask0, uMask0)'
  );
  assert.equal(
    FRAG.includes('smoothstep(uMask0, 0.75 * uMask0, bimp)'),
    false,
    'reversed smoothstep(uMask0, 0.75 * uMask0, bimp) must not remain'
  );
});

// Finding 2: WebGPU histogram compute dispatch clamped <= 65,535 with grid-stride WGSL
test('webgpu_engine.js clamps histogram dispatchWorkgroups to maxComputeWorkgroupsPerDimension for 256^3 volumes', async () => {
  assert.ok(
    HISTOGRAM_COMPUTE_WGSL.includes('@builtin(num_workgroups)'),
    'HISTOGRAM_COMPUTE_WGSL must read @builtin(num_workgroups) for grid-stride traversal'
  );
  assert.ok(
    HISTOGRAM_COMPUTE_WGSL.includes('while (idx < nWords)'),
    'HISTOGRAM_COMPUTE_WGSL must loop with a grid stride over packed u32 words'
  );

  const { engine, dispatches } = makeHistogramMockEnv({ maxComputeWorkgroupsPerDimension: 65535 });
  // 256^3 = 16,777,216 bytes => 4,194,304 words => ceil(wordCount / 64) = 65,536 (> 65,535)
  const vol256 = new Uint8Array(256 * 256 * 256);
  vol256[0] = 12;
  vol256[vol256.length - 1] = 250;
  await engine.computeHistogram(vol256);
  assert.equal(dispatches.length, 1);
  assert.equal(dispatches[0], 65535);
  engine.destroy();
});

test('grid-stride histogram simulation matches CPU reference even when workgroups are clamped', () => {
  const n = 2048; // 512 u32 words => needs 8 workgroups without clamping; simulate clamping to 3
  const data = new Uint8Array(n);
  for (let i = 0; i < n; i++) data[i] = (i * 37) & 0xff;
  const words = new Uint32Array(data.buffer);
  const wgCount = 3;
  const stride = wgCount * 64;
  const gpuBins = new Uint32Array(WEBGPU_HISTOGRAM_BINS);

  for (let wg = 0; wg < wgCount; wg++) {
    const localHist = new Uint32Array(WEBGPU_HISTOGRAM_BINS);
    for (let lid = 0; lid < 64; lid++) {
      let idx = wg * 64 + lid;
      while (idx < words.length) {
        const w = words[idx];
        const b0 = w & 0xff;
        const b1 = (w >>> 8) & 0xff;
        const b2 = (w >>> 16) & 0xff;
        const b3 = (w >>> 24) & 0xff;
        if (b0 > 0) localHist[b0 >> 2]++;
        if (b1 > 0) localHist[b1 >> 2]++;
        if (b2 > 0) localHist[b2 >> 2]++;
        if (b3 > 0) localHist[b3 >> 2]++;
        idx += stride;
      }
    }
    for (let lid = 0; lid < 64; lid++) gpuBins[lid] += localHist[lid];
  }

  const cpuBins: Uint32Array = computeHistogramCpu(data);
  assert.deepEqual(Array.from(gpuBins), Array.from(cpuBins));
});

// Finding 6: Concurrent computeHistogram() serialization
test('webgpu_engine.js serializes concurrent computeHistogram calls to prevent mapAsync races', async () => {
  const { engine, stats } = makeHistogramMockEnv({ mapDelayMs: 15 });
  const a = new Uint8Array(1024).fill(40);
  const b = new Uint8Array(2048).fill(80);
  const c = new Uint8Array(512).fill(120);

  const [r1, r2, r3] = await Promise.all([
    engine.computeHistogram(a),
    engine.computeHistogram(b),
    engine.computeHistogram(c),
  ]);

  assert.equal(r1.length, WEBGPU_HISTOGRAM_BINS);
  assert.equal(r2.length, WEBGPU_HISTOGRAM_BINS);
  assert.equal(r3.length, WEBGPU_HISTOGRAM_BINS);
  const s = stats();
  assert.equal(s.maxConcurrentMaps, 1, 'histReadbackBuffer must never be mapped concurrently');
  assert.equal(s.totalMaps, 3);
  assert.equal(s.totalUnmaps, 3);
  assert.equal(s.activeMaps, 0);
  engine.destroy();
});

// Finding 3: unified3d/index.html pow(negative, 2.0) NaN/UB in beacon, SMBH, and bead shaders
test('unified3d/index.html avoids pow(negative, 2.0) in parcel beacon, SMBH, and Doppler bead shaders', () => {
  const html = readRepoFile('portals/unified3d/index.html');
  assert.equal(html.includes('pow((r - 0.62) * 7.5, 2.0)'), false);
  assert.equal(html.includes('pow((r - 0.44) * 7.8, 2.0)'), false);
  assert.equal(html.includes('pow((r - 0.48) * 3.4, 2.0)'), false);
  assert.equal(html.includes('pow((r - 0.58) * 10.5, 2.0)'), false);
  assert.ok(html.includes('float dr = (r - 0.62) * 7.5;'));
  assert.ok(html.includes('float pr = (r - 0.44) * 7.8;'));
  assert.ok(html.includes('float og = (r - 0.48) * 3.4;'));
  assert.ok(html.includes('float dr = (r - 0.58) * 10.5;'));
});

// Finding 4: local3d/index.html postMessage origin/source validation and no wildcard "*"
test('local3d/index.html validates postMessage origin/source and avoids wildcard targetOrigin', () => {
  const html = readRepoFile('portals/local3d/index.html');
  assert.ok(html.includes('if (ev.source && ev.source !== window.parent && ev.source !== window) return;'));
  assert.ok(html.includes('if (!isAllowedOrigin(ev.origin)) return;'));
  assert.equal(
    /postMessage\([^)]*["']\*["']\s*\)/.test(html),
    false,
    'local3d/index.html must not use wildcard "*" targetOrigin in postMessage'
  );
});

// Finding 5: liquidbg.js GLSL ES 1.00 pow(negative, 2.0) and reversed smoothstep UB
test('liquidbg.js avoids pow(negative, 2.0) and reversed smoothstep in both shared and cgm copies', () => {
  for (const rel of ['portals/shared/js/liquidbg.js', 'portals/cgm/js/liquidbg.js']) {
    const src = readRepoFile(rel);
    assert.equal(src.includes('pow((f - 0.51) / 0.03, 2.0)'), false, `${rel} must not use pow(negative, 2.0)`);
    assert.equal(src.includes('smoothstep(1.15, 0.25,'), false, `${rel} must not use reversed smoothstep(1.15, 0.25, ...)`);
    assert.ok(src.includes('float bd = (f - 0.51) / 0.03;'), `${rel} must compute squared band delta safely`);
    assert.ok(src.includes('float band = exp(-bd * bd);'), `${rel} must compute exp(-bd * bd)`);
    assert.ok(src.includes('1.0 - smoothstep(0.25, 1.15,'), `${rel} must use ascending smoothstep(0.25, 1.15, ...)`);
  }
});

// Findings 7 & 8: viewer3d.js DPR cap persistence on restore, dispose() cleanup, and Ortho minZoom/maxZoom
test('viewer3d.js persists lowered DPR across webglcontextrestored, cleans up in dispose(), and bounds ortho zoom', () => {
  const src = readRepoFile('portals/cgm/js/viewer3d.js');
  // Finding 8: OrbitControls minZoom / maxZoom
  assert.ok(
    src.includes('controls.minZoom = 0.05; controls.maxZoom = 200;'),
    'viewer3d.js must set OrbitControls minZoom and maxZoom for orthographic mode'
  );
  // Finding 7a: webglcontextrestored persists PR / exactPR cap
  assert.ok(
    src.includes('prCap = Math.min(prCap, 1); PR = Math.min(PR, 1); exactPR = Math.min(exactPR, 1);'),
    'onCtxRestored must cap prCap, PR, and exactPR to <= 1'
  );
  assert.ok(
    src.includes('syncMovingRung(); setPR(exactPR);'),
    'onCtxRestored must call syncMovingRung() and setPR(exactPR)'
  );
  // Finding 7b: dispose() traverses scenes and disposes WebGL2 resources
  assert.ok(
    src.includes('for (const sc of [scene, volScene, blitScene])'),
    'dispose() must traverse scene, volScene, and blitScene'
  );
  assert.ok(
    src.includes('disposeObj(macTex);') &&
      src.includes('disposeObj(RM.empty1);') &&
      src.includes('disposeObj(RM.empty4);') &&
      src.includes('disposeObj(RM.tfTex);'),
    'dispose() must dispose macTex, RM.empty1, RM.empty4, and RM.tfTex'
  );
});
