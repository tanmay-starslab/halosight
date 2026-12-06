import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  packCgsSplats,
  // @ts-expect-error -- plain JS shared portal module
} from '../../../portals/shared/js/gaussianSplatRenderer.js';
// @ts-expect-error -- plain JS shared portal module
import * as splatWebGpuModule from '../../../portals/shared/js/gaussianSplatWebGPU.js';
import {
  ASTRO_SPLAT_SCOPE,
  extractCameraFrame,
  selectDatasetPack,
  createAstroSplatStageController,
  // @ts-expect-error -- plain JS shared portal module
} from '../../../portals/shared/js/astroSplatStageController.js';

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
  const calls: Array<{ fn: string; args: unknown[] }> = [];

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
    useProgram: () => {},
    deleteProgram: (id: number) => {
      deleted.programs.add(id);
    },
    getUniformLocation: (_prog: unknown, name: string) => ({ name }),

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
    blendFunc: (src: number, dst: number) => {
      calls.push({ fn: 'blendFunc', args: [src, dst] });
    },
    uniformMatrix4fv: (loc: { name?: string } | null, _t: boolean, value: Float32Array) => {
      calls.push({ fn: 'uniformMatrix4fv', args: [loc?.name, Array.from(value)] });
    },
    uniform2f: (loc: { name?: string } | null, x: number, y: number) => {
      calls.push({ fn: 'uniform2f', args: [loc?.name, x, y] });
    },
    uniform1f: (loc: { name?: string } | null, v: number) => {
      calls.push({ fn: 'uniform1f', args: [loc?.name, v] });
    },
    uniform1i: (loc: { name?: string } | null, v: number) => {
      calls.push({ fn: 'uniform1i', args: [loc?.name, v] });
    },
    drawArraysInstanced: (mode: number, first: number, count: number, instanceCount: number) => {
      calls.push({ fn: 'drawArraysInstanced', args: [mode, first, count, instanceCount] });
    },

    __stats: {
      allocated,
      deleted,
      calls,
      liveCount: () =>
        (allocated.shaders.size - deleted.shaders.size) +
        (allocated.programs.size - deleted.programs.size) +
        (allocated.vaos.size - deleted.vaos.size) +
        (allocated.buffers.size - deleted.buffers.size),
    },
  };
  return gl;
}

function createMockWebGPUEnv() {
  let resolveLost: ((info: { reason: string; message: string }) => void) | null = null;
  const lostPromise = new Promise<{ reason: string; message: string }>((res) => {
    resolveLost = res;
  });
  let nextBufId = 1;
  const activeBuffers = new Set<number>();
  const submittedCommands: number[] = [];

  const device = {
    lost: lostPromise,
    createShaderModule: () => ({}),
    createBindGroupLayout: () => ({}),
    createPipelineLayout: () => ({}),
    createComputePipeline: () => ({ getBindGroupLayout: () => ({}) }),
    createRenderPipeline: () => ({ getBindGroupLayout: () => ({}) }),
    createBindGroup: () => ({}),
    createBuffer: (desc: { size: number }) => {
      const id = nextBufId++;
      activeBuffers.add(id);
      return {
        id,
        size: desc.size,
        destroy: () => {
          activeBuffers.delete(id);
        },
      };
    },
    queue: {
      writeBuffer: () => {},
      submit: (cmds: unknown[]) => {
        submittedCommands.push(cmds.length);
      },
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
      finish: () => ({ ok: true }),
    }),
  };

  const gpu = {
    getPreferredCanvasFormat: () => 'bgra8unorm',
    requestAdapter: async () => ({
      requestDevice: async () => device,
    }),
  };

  return {
    gpu,
    activeBuffers,
    submittedCommands,
    triggerDeviceLoss: (message = 'simulated GPU reset') => {
      resolveLost?.({ reason: 'destroyed', message });
    },
  };
}

function createMockCanvas(gl: unknown, webgpuContext?: unknown) {
  let lockedMode: string | null = null;
  const style: Record<string, string> = {};
  const dataset: Record<string, string> = {};
  const canvas = {
    width: 800,
    height: 600,
    hidden: false,
    style,
    dataset,
    getBoundingClientRect: () => ({ width: 800, height: 600 }),
    getContext: (kind: string) => {
      if (kind === 'webgpu' && webgpuContext && (!lockedMode || lockedMode === 'webgpu')) {
        lockedMode = 'webgpu';
        return webgpuContext;
      }
      if (kind === 'webgl2' && (!lockedMode || lockedMode === 'webgl2')) {
        lockedMode = 'webgl2';
        return gl;
      }
      return null;
    },
  };
  return canvas;
}

function createMockViewer(opts: { autoRotate?: boolean; camZ?: number } = {}) {
  const camZ = opts.camZ ?? 120;
  const viewElements = new Float32Array([
    1, 0, 0, 0,
    0, 1, 0, 0,
    0, 0, 1, 0,
    0, 0, -camZ, 1,
  ]);
  const projElements = new Float32Array([
    1.8, 0, 0, 0,
    0, 2.4, 0, 0,
    0, 0, -1.002, -1,
    0, 0, -0.2002, 0,
  ]);
  return {
    camera: {
      matrixWorldInverse: { elements: viewElements },
      projectionMatrix: { elements: projElements },
      updateMatrixWorld: () => {},
    },
    controls: {
      autoRotate: opts.autoRotate ?? true,
    },
    canvas: {
      width: 800,
      height: 600,
      getBoundingClientRect: () => ({ width: 800, height: 600 }),
    },
  };
}

function makeSampleSplatBuffer(count: number): ArrayBuffer {
  const splats = Array.from({ length: count }, (_, i) => ({
    position: [(i - count / 2) * 2.0, (i % 5) * 1.5, -10 - i * 0.5],
    scale: [1.2, 0.8, 0.6],
    quaternion: [0, 0, 0, 1],
    color: [0.3, 0.7, 1.0, 0.85],
    weight: 10.0 + i,
    importance: 100.0 - i,
  }));
  const bytes: Uint8Array = packCgsSplats(splats, { boxHalfKpc: 200 });
  return (bytes.buffer as ArrayBuffer).slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
}

/** Mock `/api/splats/range`: the pack's 40-byte header plus records [start, start + count). */
function rangeResponse(pack: ArrayBuffer, url: string): ArrayBuffer {
  const q = new URL(url, 'http://localhost').searchParams;
  const total = new DataView(pack).getUint32(12, true);
  const start = Number(q.get('start'));
  const end = Math.min(total, start + Number(q.get('count')));
  const out = new Uint8Array(40 + (end - start) * 64);
  out.set(new Uint8Array(pack, 0, 40));
  out.set(new Uint8Array(pack, 40 + start * 64, (end - start) * 64), 40);
  return out.buffer;
}

function createMockFetch(packName = 'cgm_halo_001.cgs-splat', totalSplats = 40) {
  const requestedUrls: string[] = [];
  const fullPack = makeSampleSplatBuffer(totalSplats);
  const fetchFn = async (url: string) => {
    requestedUrls.push(url);
    if (url.includes('/api/splats/status')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ready: true,
          file_count: 1,
          total_splats: totalSplats,
          files: [
            {
              filename: packName,
              splat_count: totalSplats,
              size_bytes: 40 + totalSplats * 64,
              version: 1,
              total_weight: 500,
              bounding_radius_kpc: 200,
              valid: true,
            },
          ],
        }),
      };
    }
    if (url.includes('/api/splats/range')) {
      return {
        ok: true,
        status: 200,
        arrayBuffer: async () => rangeResponse(fullPack, url),
      };
    }
    return { ok: false, status: 404, json: async () => ({}), arrayBuffer: async () => new ArrayBuffer(0) };
  };
  return { fetchFn, requestedUrls };
}

describe('Wave 99E: Astro-3DGS Stage Controller', () => {
  test('volume-raymarch default keeps overlay hidden and inactive with zero GPU or network cost', () => {
    const gl = createMockWebGL2Context();
    const canvas = createMockCanvas(gl);
    const viewer = createMockViewer({ autoRotate: true });
    let moduleLoads = 0;
    const { fetchFn, requestedUrls } = createMockFetch();

    const ctrl = createAstroSplatStageController({
      canvas,
      getViewer: () => viewer,
      fetchFn,
      loadBackendModule: async () => {
        moduleLoads += 1;
        return splatWebGpuModule;
      },
      gpu: null,
    });

    const st = ctrl.getState();
    assert.equal(st.engineMode, 'volume-raymarch');
    assert.equal(st.radiativeTransfer, 'optically-thin');
    assert.equal(st.scope, ASTRO_SPLAT_SCOPE);
    assert.equal(st.active, false);
    assert.equal(st.backend, 'none');
    assert.equal(canvas.hidden, true);
    assert.equal(canvas.style.display, 'none');
    assert.equal(canvas.dataset.splatActive, 'false');

    // Calling render/resize while inactive must be zero-cost no-ops
    ctrl.scheduleRender();
    ctrl.handleResize();
    assert.equal(ctrl.renderNow(), null);
    assert.equal(moduleLoads, 0);
    assert.equal(requestedUrls.length, 0);
    assert.equal(gl.__stats.liveCount(), 0);
    assert.equal(viewer.controls.autoRotate, true, 'Wave 85B: must never touch active orbit');

    ctrl.dispose();
  });

  test('transitions volume-raymarch -> astro-3dgs -> hybrid-volume-3dgs -> volume-raymarch cleanly', async () => {
    const gl = createMockWebGL2Context();
    const canvas = createMockCanvas(gl);
    const viewer = createMockViewer({ autoRotate: true });
    const { fetchFn, requestedUrls } = createMockFetch('halo_splats.cgs-splat', 40);
    const emittedStates: Array<Record<string, unknown>> = [];
    let moduleLoads = 0;

    const ctrl = createAstroSplatStageController({
      canvas,
      getViewer: () => viewer,
      fetchFn,
      loadBackendModule: async () => {
        moduleLoads += 1;
        return splatWebGpuModule;
      },
      gpu: null, // exercise automatic WebGL2 fallback
      progressiveFractions: [0.1, 0.5, 1.0],
      onStateChange: (s: Record<string, unknown>) => emittedStates.push(s),
    });

    // 1. Activate astro-3dgs
    const s1 = await ctrl.setRenderMode({
      engineMode: 'astro-3dgs',
      radiativeTransfer: 'optically-thin',
    });
    assert.equal(moduleLoads, 1, 'Must lazily import gaussianSplatWebGPU.js once');
    assert.equal(s1.active, true);
    assert.equal(s1.engineMode, 'astro-3dgs');
    assert.equal(s1.backend, 'webgl2');
    assert.equal(s1.status, 'ready');
    assert.equal(s1.splatCount, 40);
    assert.equal(s1.progressiveFraction, 1.0);
    assert.equal(s1.scope, '3d-2d-rendering-only');
    assert.equal(canvas.hidden, false);
    assert.equal(canvas.style.display, 'block');
    assert.equal(canvas.style.pointerEvents, 'none');
    assert.notEqual(canvas.style.background, 'transparent');
    assert.equal(requestedUrls.length, 5, '1 status + 1 header + 3 disjoint range slices');
    assert.ok(requestedUrls[0].endsWith('/api/splats/status'));
    assert.ok(requestedUrls[1].endsWith('&start=0&count=0'));
    assert.ok(requestedUrls[2].endsWith('&start=0&count=4'));
    assert.ok(requestedUrls[3].endsWith('&start=4&count=16'));
    assert.ok(requestedUrls[4].endsWith('&start=20&count=20'));
    assert.equal(viewer.controls.autoRotate, true, 'Wave 85B: active orbit preserved');

    // 2. Switch to hybrid-volume-3dgs (must reuse live backend without re-fetching)
    const s2 = await ctrl.setRenderMode({ engineMode: 'hybrid-volume-3dgs' });
    assert.equal(moduleLoads, 1);
    assert.equal(requestedUrls.length, 5);
    assert.equal(s2.engineMode, 'hybrid-volume-3dgs');
    assert.equal(s2.active, true);
    assert.equal(canvas.style.background, 'transparent', 'Hybrid mode composites transparently over volume');
    assert.equal(viewer.controls.autoRotate, true);

    // 3. Switch back to volume-raymarch (must hide canvas and dispose all GPU resources)
    const s3 = await ctrl.setRenderMode({ engineMode: 'volume-raymarch' });
    assert.equal(s3.active, false);
    assert.equal(s3.backend, 'none');
    assert.equal(s3.splatCount, 0);
    assert.equal(canvas.hidden, true);
    assert.equal(canvas.style.display, 'none');
    assert.equal(gl.__stats.liveCount(), 0, 'Zero GPU leaks after returning to volume-raymarch');
    assert.ok(emittedStates.length >= 4, 'State updates emitted for parent Viewport3D sync');

    ctrl.dispose();
  });

  test('switches radiativeTransfer optically-thin <-> beer-lambert in place and syncs camera matrices', async () => {
    const gl = createMockWebGL2Context();
    const canvas = createMockCanvas(gl);
    const viewer = createMockViewer({ autoRotate: true, camZ: 150 });
    const { fetchFn } = createMockFetch('dust_splats.cgs-splat', 16);

    const ctrl = createAstroSplatStageController({
      canvas,
      getViewer: () => viewer,
      fetchFn,
      loadBackendModule: async () => splatWebGpuModule,
      gpu: null,
      progressiveFractions: [1.0],
    });

    await ctrl.setRenderMode({
      engineMode: 'astro-3dgs',
      radiativeTransfer: 'optically-thin',
    });

    const thinResult = ctrl.renderNow();
    assert.ok(thinResult);
    assert.equal(thinResult.mode, 'optically-thin');
    assert.equal(thinResult.sorted, false, 'Optically-thin additive mode bypasses depth sort');

    // Switch to beer-lambert in place (setRenderMode renders & sorts the first Beer-Lambert frame)
    const stBeer = await ctrl.setRenderMode({ radiativeTransfer: 'beer-lambert' });
    assert.equal(stBeer.radiativeTransfer, 'beer-lambert');
    const beerResultCached = ctrl.renderNow();
    assert.ok(beerResultCached);
    assert.equal(beerResultCached.mode, 'beer-lambert');
    assert.equal(beerResultCached.sorted, false, 'Identical camera reuses cached Beer-Lambert depth sort');
    assert.equal(beerResultCached.sortCached, true);

    // Update camera pose and confirm matrices propagate and re-sort engages on next render
    viewer.camera.matrixWorldInverse.elements[14] = -245;
    const frame = extractCameraFrame(viewer.camera, 800, 600);
    assert.ok(frame);
    assert.equal(frame.viewMatrix[14], -245);
    assert.deepEqual(frame.viewport, [800, 600]);
    assert.ok(Math.abs(frame.focal[0] - 1.8 * 400) < 1e-4);
    assert.ok(Math.abs(frame.focal[1] - 2.4 * 300) < 1e-4);

    gl.__stats.calls.length = 0;
    const beerResultMoved = ctrl.renderNow();
    assert.ok(beerResultMoved);
    assert.equal(beerResultMoved.sorted, true, 'Beer-Lambert dust mode re-sorts when camera pose changes');
    const viewUniformCall = gl.__stats.calls.find(
      (c) => c.fn === 'uniformMatrix4fv' && c.args[0] === 'uViewMatrix',
    );
    assert.ok(viewUniformCall, 'Camera uViewMatrix must be uploaded on render');
    assert.equal((viewUniformCall.args[1] as number[])[14], -245);

    ctrl.dispose();
    assert.equal(gl.__stats.liveCount(), 0);
  });

  test('initializes WebGPU when available and falls back to WebGL2 on runtime device loss with zero leaks', async () => {
    const gl = createMockWebGL2Context();
    const webgpuEnv = createMockWebGPUEnv();
    const webgpuCtx = {
      configure: () => {},
      getCurrentTexture: () => ({ createView: () => ({}) }),
    };
    const canvas = createMockCanvas(gl, webgpuCtx);
    const viewer = createMockViewer();
    const { fetchFn } = createMockFetch('webgpu_splats.cgs-splat', 24);
    const states: Array<Record<string, unknown>> = [];

    const ctrl = createAstroSplatStageController({
      canvas,
      gl, // fallback WebGL2 context available for device-loss recovery
      gpu: webgpuEnv.gpu,
      getViewer: () => viewer,
      fetchFn,
      loadBackendModule: async () => splatWebGpuModule,
      progressiveFractions: [1.0],
      onStateChange: (s: Record<string, unknown>) => states.push(s),
    });

    const st = await ctrl.setRenderMode({
      engineMode: 'astro-3dgs',
      radiativeTransfer: 'optically-thin',
    });
    assert.equal(st.backend, 'webgpu');
    assert.ok(webgpuEnv.activeBuffers.size > 0, 'WebGPU buffers allocated while active');
    assert.ok(webgpuEnv.submittedCommands.length >= 1, 'WebGPU command buffer submitted');

    // Trigger runtime WebGPU device loss -> automatic WebGL2 fallback
    webgpuEnv.triggerDeviceLoss('driver timeout');
    await new Promise((r) => setTimeout(r, 15));

    assert.equal(webgpuEnv.activeBuffers.size, 0, 'All WebGPU buffers destroyed on device-loss fallback');
    assert.equal(ctrl.getState().backend, 'webgl2');
    assert.match(String(ctrl.getState().fallbackReason || ''), /driver timeout/i);

    // Subsequent renders succeed on WebGL2 fallback
    const postFallback = ctrl.renderNow();
    assert.ok(postFallback);
    assert.equal(postFallback.splatCount, 24);

    // Dispose releases WebGL2 resources cleanly and is idempotent
    ctrl.dispose();
    ctrl.dispose();
    assert.equal(ctrl.isDisposed(), true);
    assert.equal(gl.__stats.liveCount(), 0, 'Zero WebGL2 leaks after dispose');
    assert.equal(webgpuEnv.activeBuffers.size, 0, 'Zero WebGPU leaks after dispose');
  });

  test('portals/unified3d/index.html wires astroSplatStageController into cgs:set-splat-render-mode and disposeStage', () => {
    const html = readFileSync(
      resolve(process.cwd(), '..', 'portals', 'unified3d', 'index.html'),
      'utf8',
    );
    assert.match(html, /id="v3d-astro-splat-canvas"/);
    assert.match(html, /id="v3d-splat-boundary-badge"/);
    assert.match(html, /Qualitative 3DGS display/);
    assert.match(html, /astroSplatStageController\.probePack\(\{ refresh: true \}\)/);
    assert.match(html, /import \{ createAstroSplatStageController \} from "\/portals\/shared\/js\/astroSplatStageController\.js"/);
    assert.match(html, /astroSplatStageController\.setRenderMode\(/);
    assert.match(html, /astroSplatStageController\.dispose\(\)/);
    assert.match(html, /astroSplatStageController\.scheduleRender\(\)/);
    assert.match(html, /astroSplatStageController\.handleResize\(\)/);
    assert.match(html, /getDatasetContext:/);
    assert.match(html, /scope: "3d-2d-rendering-only"/);
  });

  test('falls back to WebGL2 when WebGPU reports an async shader/pipeline validation error', async () => {
    const gl = createMockWebGL2Context();
    const webgpuEnv = createMockWebGPUEnv();
    const webgpuCtx = {
      configure: () => {},
      getCurrentTexture: () => ({ createView: () => ({}) }),
    };
    const canvas = createMockCanvas(gl, webgpuCtx);
    const viewer = createMockViewer();
    const { fetchFn } = createMockFetch('validated_splats.cgs-splat', 16);

    // Wrap mock WebGPU adapter to surface an async validation error via pushErrorScope/popErrorScope
    const origRequestAdapter = webgpuEnv.gpu.requestAdapter;
    const validatingGpu = {
      ...webgpuEnv.gpu,
      requestAdapter: async () => {
        const adapter = await origRequestAdapter();
        return {
          requestDevice: async () => {
            const dev = await adapter.requestDevice();
            return {
              ...dev,
              pushErrorScope: () => {},
              popErrorScope: async () => ({ message: 'simulated WGSL validation error' }),
            };
          },
        };
      },
    };

    const ctrl = createAstroSplatStageController({
      canvas,
      gl,
      gpu: validatingGpu,
      getViewer: () => viewer,
      fetchFn,
      loadBackendModule: async () => splatWebGpuModule,
      progressiveFractions: [1.0],
    });

    const st = await ctrl.setRenderMode({ engineMode: 'astro-3dgs' });
    assert.equal(st.backend, 'webgl2', 'Async WebGPU validation failure must fall back to WebGL2');
    assert.match(String(st.fallbackReason || ''), /validation failed/i);
    assert.equal(st.status, 'ready');
    assert.equal(st.splatCount, 16);

    // Confirm bitonic sort WGSL has no duplicate `let ixj` declaration
    const ixjDecls = splatWebGpuModule.ASTRO_SPLAT_BITONIC_SORT_WGSL.match(/\blet\s+ixj\b/g) || [];
    assert.equal(ixjDecls.length, 1, 'ASTRO_SPLAT_BITONIC_SORT_WGSL must declare `let ixj` exactly once');

    ctrl.dispose();
    assert.equal(gl.__stats.liveCount(), 0);
  });

  test('binds automatic pack selection to active dataset and refuses unrelated alphabetical packs', () => {
    const multiFiles = [
      { filename: 'aaa_fire2_m12i.cgs-splat', valid: true, splat_count: 100 },
      { filename: 'tng50_488530.cgs-splat', valid: true, splat_count: 120 },
    ];

    // Matches the active dataset even though aaa_fire2_m12i sorts first alphabetically
    assert.equal(
      selectDatasetPack(multiFiles, { subhaloId: '488530', suite: 'TNG50-1' }),
      'tng50_488530.cgs-splat',
    );
    assert.equal(
      selectDatasetPack(multiFiles, { objectId: 'cgm-m12i', suite: 'FIRE-2' }),
      'aaa_fire2_m12i.cgs-splat',
    );
    // Refuses to pick an unrelated pack when dataset does not match any available pack
    assert.equal(
      selectDatasetPack(multiFiles, { subhaloId: '999999', suite: 'EAGLE' }),
      null,
    );
    // Refuses ambiguous multi-pack selection when no dataset context is supplied
    assert.equal(selectDatasetPack(multiFiles, null), null);
    // Single-pack fallback only when no dataset context is supplied
    assert.equal(selectDatasetPack([multiFiles[0]], null), 'aaa_fire2_m12i.cgs-splat');
  });

  test('reloads progressive splats when msg.pack changes on an already-active controller', async () => {
    const gl = createMockWebGL2Context();
    const canvas = createMockCanvas(gl);
    const viewer = createMockViewer();
    const requestedUrls: string[] = [];

    const fetchFn = async (url: string) => {
      requestedUrls.push(url);
      const parsed = new URL(url, 'http://localhost');
      const pack = parsed.searchParams.get('pack') || '';
      const count = pack === 'pack_b.cgs-splat' ? 32 : 12;
      return {
        ok: true,
        status: 200,
        arrayBuffer: async () => rangeResponse(makeSampleSplatBuffer(count), url),
      };
    };

    const ctrl = createAstroSplatStageController({
      canvas,
      getViewer: () => viewer,
      fetchFn,
      loadBackendModule: async () => splatWebGpuModule,
      gpu: null,
      progressiveFractions: [1.0],
    });

    const stA = await ctrl.setRenderMode({
      engineMode: 'astro-3dgs',
      pack: 'pack_a.cgs-splat',
    });
    assert.equal(stA.pack, 'pack_a.cgs-splat');
    assert.equal(stA.splatCount, 12);
    assert.equal(requestedUrls.length, 2, 'header + one full slice');
    assert.ok(requestedUrls[0].includes('pack=pack_a.cgs-splat'));

    // Switching pack while active must fetch and upload pack_b without returning to volume-raymarch
    const stB = await ctrl.setRenderMode({
      engineMode: 'astro-3dgs',
      pack: 'pack_b.cgs-splat',
    });
    assert.equal(stB.pack, 'pack_b.cgs-splat');
    assert.equal(stB.splatCount, 32);
    assert.equal(stB.status, 'ready');
    assert.equal(requestedUrls.length, 4);
    assert.ok(requestedUrls[2].includes('pack=pack_b.cgs-splat'));

    ctrl.dispose();
    assert.equal(gl.__stats.liveCount(), 0);
  });

  test('splits each step into capped range slices and rebuilds the exact pack', async () => {
    const gl = createMockWebGL2Context();
    const canvas = createMockCanvas(gl);
    const viewer = createMockViewer();
    const { fetchFn, requestedUrls } = createMockFetch('halo_splats.cgs-splat', 40);
    const fractions: number[] = [];
    const ctrl = createAstroSplatStageController({
      canvas,
      getViewer: () => viewer,
      fetchFn,
      loadBackendModule: async () => splatWebGpuModule,
      gpu: null,
      progressiveFractions: [0.1, 1.0],
      maxRangeRecords: 7,
      onStateChange: (s: Record<string, unknown>) => fractions.push(Number(s.progressiveFraction)),
    });
    const st = await ctrl.setRenderMode({ engineMode: 'astro-3dgs' });
    // Complete status means the decoder accepted the payload CRC32 of the stitched pack.
    assert.equal(st.status, 'ready');
    assert.equal(st.splatCount, 40);
    const slices = requestedUrls.slice(2).map((u) => new URL(u, 'http://x').searchParams);
    assert.deepEqual(
      slices.map((q) => [Number(q.get('start')), Number(q.get('count'))]),
      [[0, 4], [4, 7], [11, 7], [18, 7], [25, 7], [32, 7], [39, 1]],
    );
    assert.ok(fractions.includes(0.1) && fractions.includes(25 / 40));
    ctrl.dispose();
  });

  test('fails instead of mixing slices when the pack changes mid-stream', async () => {
    const gl = createMockWebGL2Context();
    const canvas = createMockCanvas(gl);
    const packA = makeSampleSplatBuffer(20);
    const packB = makeSampleSplatBuffer(21);
    let calls = 0;
    const fetchFn = async (url: string) => {
      calls += 1;
      return { ok: true, status: 200, arrayBuffer: async () => rangeResponse(calls > 2 ? packB : packA, url) };
    };
    const ctrl = createAstroSplatStageController({
      canvas,
      getViewer: () => createMockViewer(),
      fetchFn,
      loadBackendModule: async () => splatWebGpuModule,
      gpu: null,
      pack: 'swap.cgs-splat',
      progressiveFractions: [0.25, 1.0],
    });
    const st = await ctrl.setRenderMode({ engineMode: 'astro-3dgs' });
    assert.equal(st.status, 'error');
    assert.match(String(st.error), /changed while streaming/);
    ctrl.dispose();
  });

  test('probePack() invalidates cached activePack across dataset switches and supports explicit refresh', async () => {
    const gl = createMockWebGL2Context();
    const canvas = createMockCanvas(gl);
    let dataset = { subhaloId: '488530', suite: 'TNG50-1', objectId: 'tng50_488530' };
    let statusCalls = 0;

    const fetchFn = async (url: string) => {
      if (url.includes('/api/splats/status')) {
        statusCalls += 1;
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ready: true,
            files: [
              { filename: 'tng50_488530.cgs-splat', valid: true, splat_count: 100 },
            ],
          }),
        };
      }
      return { ok: false, status: 404, json: async () => ({}), arrayBuffer: async () => new ArrayBuffer(0) };
    };

    const ctrl = createAstroSplatStageController({
      canvas,
      getViewer: () => createMockViewer(),
      getDatasetContext: () => dataset,
      fetchFn,
      loadBackendModule: async () => splatWebGpuModule,
      gpu: null,
    });

    // Dataset A: pack exists
    const packA = await ctrl.probePack();
    assert.equal(packA, 'tng50_488530.cgs-splat');
    assert.equal(statusCalls, 1);

    // Same dataset without refresh: returns cached pack
    const packACached = await ctrl.probePack();
    assert.equal(packACached, 'tng50_488530.cgs-splat');
    assert.equal(statusCalls, 1);

    // Explicit refresh re-queries /api/splats/status even on same dataset
    const packARefreshed = await ctrl.probePack({ refresh: true });
    assert.equal(packARefreshed, 'tng50_488530.cgs-splat');
    assert.equal(statusCalls, 2);

    // Switch dataset context to Dataset B (no matching pack): must re-query and return null
    dataset = { subhaloId: '999999', suite: 'EAGLE', objectId: 'eagle_999999' };
    const packB = await ctrl.probePack();
    assert.equal(packB, null, 'probePack() must not return stale Dataset A pack after dataset switch');
    assert.equal(statusCalls, 3);

    ctrl.dispose();
  });

  test('displays visible HUD scientific-boundary badge only when 3DGS engine mode is active', async () => {
    const gl = createMockWebGL2Context();
    const canvas = createMockCanvas(gl);
    const badgeEl = {
      hidden: true,
      style: {} as Record<string, string>,
      dataset: {} as Record<string, string>,
    };
    const { fetchFn } = createMockFetch('halo_splats.cgs-splat', 16);

    const ctrl = createAstroSplatStageController({
      canvas,
      badgeEl,
      getViewer: () => createMockViewer(),
      fetchFn,
      loadBackendModule: async () => splatWebGpuModule,
      gpu: null,
      progressiveFractions: [1.0],
    });

    // Hidden by default in volume-raymarch
    assert.equal(badgeEl.hidden, true);
    assert.equal(badgeEl.style.display, 'none');
    assert.equal(badgeEl.dataset.splatActive, 'false');

    // Visible in astro-3dgs
    await ctrl.setRenderMode({ engineMode: 'astro-3dgs' });
    assert.equal(badgeEl.hidden, false);
    assert.equal(badgeEl.style.display, 'inline-flex');
    assert.equal(badgeEl.dataset.splatActive, 'true');
    assert.equal(badgeEl.dataset.splatEngineMode, 'astro-3dgs');

    // Visible in hybrid-volume-3dgs
    await ctrl.setRenderMode({ engineMode: 'hybrid-volume-3dgs' });
    assert.equal(badgeEl.hidden, false);
    assert.equal(badgeEl.dataset.splatEngineMode, 'hybrid-volume-3dgs');

    // Hidden again on return to volume-raymarch
    await ctrl.setRenderMode({ engineMode: 'volume-raymarch' });
    assert.equal(badgeEl.hidden, true);
    assert.equal(badgeEl.style.display, 'none');
    assert.equal(badgeEl.dataset.splatActive, 'false');

    ctrl.dispose();
  });

  test('R7-1: hybrid-volume-3dgs + optically-thin applies additive compositing without occluding underlying WebGL2 volume', async () => {
    const gl = createMockWebGL2Context();
    const webgpuEnv = createMockWebGPUEnv();
    const webgpuCtx = {
      configure: () => {},
      getCurrentTexture: () => ({ createView: () => ({}) }),
    };
    const canvas = createMockCanvas(gl, webgpuCtx);
    const viewer = createMockViewer();
    const { fetchFn } = createMockFetch('hybrid_splats.cgs-splat', 12);
    const renderResults: Array<Record<string, unknown>> = [];

    const ctrl = createAstroSplatStageController({
      canvas,
      gl,
      gpu: webgpuEnv.gpu,
      getViewer: () => viewer,
      fetchFn,
      loadBackendModule: async () => splatWebGpuModule,
      progressiveFractions: [1.0],
      onRender: (_ms: number, res: Record<string, unknown>) => renderResults.push(res),
    });

    await ctrl.setRenderMode({
      engineMode: 'hybrid-volume-3dgs',
      radiativeTransfer: 'optically-thin',
    });
    assert.equal(canvas.style.background, 'transparent');
    assert.equal(canvas.style.mixBlendMode, 'screen');
    assert.equal(renderResults.at(-1)?.hybridAdditive, true);

    // Switching to beer-lambert disables screen mixBlendMode and hybridAdditive
    await ctrl.setRenderMode({ radiativeTransfer: 'beer-lambert' });
    assert.equal(canvas.style.mixBlendMode, '');
    assert.equal(renderResults.at(-1)?.hybridAdditive, false);

    // Switching back to astro-3dgs + optically-thin keeps mixBlendMode cleared
    await ctrl.setRenderMode({ engineMode: 'astro-3dgs', radiativeTransfer: 'optically-thin' });
    assert.equal(canvas.style.mixBlendMode, '');
    assert.equal(renderResults.at(-1)?.hybridAdditive, false);

    ctrl.dispose();
  });

  test('R7-5: mid-session device.lost on a static viewer immediately triggers a WebGL2 fallback render', async () => {
    const gl = createMockWebGL2Context();
    const webgpuEnv = createMockWebGPUEnv();
    const webgpuCtx = {
      configure: () => {},
      getCurrentTexture: () => ({ createView: () => ({}) }),
    };
    const canvas = createMockCanvas(gl, webgpuCtx);
    const viewer = createMockViewer();
    const { fetchFn } = createMockFetch('static_lost.cgs-splat', 16);

    const ctrl = createAstroSplatStageController({
      canvas,
      gl,
      gpu: webgpuEnv.gpu,
      getViewer: () => viewer,
      fetchFn,
      loadBackendModule: async () => splatWebGpuModule,
      progressiveFractions: [1.0],
      raf: (cb: FrameRequestCallback) => {
        cb(0);
        return 1;
      },
      cancelRaf: () => {},
    });

    await ctrl.setRenderMode({
      engineMode: 'astro-3dgs',
      radiativeTransfer: 'optically-thin',
    });
    assert.equal(ctrl.getState().backend, 'webgpu');
    assert.equal(
      gl.__stats.calls.filter((c) => c.fn === 'drawArraysInstanced').length,
      0,
      'WebGL2 should not have drawn while WebGPU is active',
    );

    // Simulate device.lost on a completely static viewer (no camera move, no manual renderNow)
    webgpuEnv.triggerDeviceLoss('static frame TDR');
    await new Promise((r) => setTimeout(r, 15));

    assert.equal(ctrl.getState().backend, 'webgl2');
    const drawCalls = gl.__stats.calls.filter((c) => c.fn === 'drawArraysInstanced');
    assert.ok(
      drawCalls.length >= 1,
      'onFallback must immediately render the static scene onto the WebGL2 fallback canvas',
    );

    ctrl.dispose();
  });
});
