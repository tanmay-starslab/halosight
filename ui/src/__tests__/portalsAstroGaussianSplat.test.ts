import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  CGS_SPLAT_HEADER_BYTES,
  computeCrc32,
  computeSplatCov3D,
  projectSplatCov2D,
  packCgsSplats,
  decodeProgressiveSplatPrefix,
  createAstroSplatWebGL2Renderer,
  // @ts-expect-error -- plain JS shared portal module
} from '../../../portals/shared/js/gaussianSplatRenderer.js';
import {
  nextPowerOfTwo,
  computeBitonicSortSchedule,
  validateWebGPUSplatLimits,
  createAstroSplatWebGPURenderer,
  createAstroSplatBackend,
  // @ts-expect-error -- plain JS shared portal module
} from '../../../portals/shared/js/gaussianSplatWebGPU.js';
import {
  DEFAULT_PROGRESSIVE_FRACTIONS,
  extractCameraFrame,
  selectDatasetPack,
  createAstroSplatStageController,
  // @ts-expect-error -- plain JS shared portal module
} from '../../../portals/shared/js/astroSplatStageController.js';

function makeIdentityMat4(): Float32Array {
  return new Float32Array([
    1, 0, 0, 0,
    0, 1, 0, 0,
    0, 0, 1, 0,
    0, 0, 0, 1,
  ]);
}

function makePerspMat4(): Float32Array {
  return new Float32Array([
    1.5, 0, 0, 0,
    0, 2.0, 0, 0,
    0, 0, -1.02, -1,
    0, 0, -0.2, 0,
  ]);
}

function makeSamplePack(count = 12): Uint8Array {
  const splats = [];
  for (let i = 0; i < count; i += 1) {
    splats.push({
      position: [i * 0.25 - 1.0, (i % 3) * 0.5, -5.0 - i * 0.2],
      scale: [0.3, 0.2, 0.15],
      quat: [0, 0, 0, 1],
      weight: 10 + i,
      temperatureK: 1.5e4 + i * 1e3,
      metallicityZsun: 0.4,
      opacityKappa: i % 3 === 2 ? 0.5 : 0.0,
      phase: i % 4,
    });
  }
  return packCgsSplats(splats);
}

function makeRangeResp(pack: Uint8Array, url: string) {
  const parsed = new URL(url, 'http://localhost');
  const start = Number(parsed.searchParams.get('start') || 0);
  const count = Number(parsed.searchParams.get('count') || 0);
  const out = new Uint8Array(CGS_SPLAT_HEADER_BYTES + count * 64);
  out.set(pack.subarray(0, CGS_SPLAT_HEADER_BYTES), 0);
  if (count > 0) {
    const srcOff = CGS_SPLAT_HEADER_BYTES + start * 64;
    out.set(pack.subarray(srcOff, srcOff + count * 64), CGS_SPLAT_HEADER_BYTES);
  }
  return {
    ok: true,
    status: 200,
    arrayBuffer: async () => out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength),
  };
}

function createMockWebGL2Context(overrides: Record<string, unknown> = {}) {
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
  const uniformCalls: Array<{ name: unknown; value: unknown }> = [];
  const drawCalls: number[] = [];
  const listeners = new Map<string, Set<EventListener>>();

  const canvas = {
    width: 640,
    height: 480,
    hidden: false,
    style: { display: '', pointerEvents: '', background: '', mixBlendMode: '', cssText: '' },
    dataset: {} as Record<string, string>,
    parentNode: null as null | { replaceChild: (next: unknown, prev: unknown) => void },
    getBoundingClientRect: () => ({ width: 640, height: 480 }),
    getContext: (kind: string) => (kind === 'webgl2' ? gl : null),
    addEventListener: (type: string, fn: EventListener) => {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)?.add(fn);
    },
    removeEventListener: (type: string, fn: EventListener) => {
      listeners.get(type)?.delete(fn);
    },
    getAttribute: () => null,
    setAttribute: () => {},
  };

  const gl = {
    canvas,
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
    COLOR_BUFFER_BIT: 0x4000,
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
    getUniformLocation: (_prog: number, name: string) => ({ name }),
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
    bufferSubData: () => {},
    deleteBuffer: (id: number) => {
      deleted.buffers.add(id);
    },
    enableVertexAttribArray: () => {},
    vertexAttribPointer: () => {},
    vertexAttribDivisor: () => {},
    enable: () => {},
    depthMask: () => {},
    blendFunc: () => {},
    viewport: () => {},
    clearColor: () => {},
    clear: () => {},
    uniformMatrix4fv: (loc: { name?: string } | null, _t: boolean, value: Float32Array) => {
      uniformCalls.push({ name: loc?.name ?? loc, value: Float32Array.from(value) });
    },
    uniform2f: (loc: { name?: string } | null, x: number, y: number) => {
      uniformCalls.push({ name: loc?.name ?? loc, value: [x, y] });
    },
    uniform1f: (loc: { name?: string } | null, v: number) => {
      uniformCalls.push({ name: loc?.name ?? loc, value: v });
    },
    uniform1i: (loc: { name?: string } | null, v: number) => {
      uniformCalls.push({ name: loc?.name ?? loc, value: v });
    },
    drawArraysInstanced: (_m: number, _f: number, _c: number, instances: number) => {
      drawCalls.push(instances);
    },
    isContextLost: () => false,
    ...overrides,
  };

  const liveCount = () =>
    (allocated.shaders.size - deleted.shaders.size) +
    (allocated.programs.size - deleted.programs.size) +
    (allocated.vaos.size - deleted.vaos.size) +
    (allocated.buffers.size - deleted.buffers.size);

  const listenerCount = () => {
    let total = 0;
    for (const set of listeners.values()) {
      total += set.size;
    }
    return total;
  };

  return { gl, canvas, allocated, deleted, uniformCalls, drawCalls, liveCount, listenerCount };
}

function createMockWebGPUDevice() {
  let nextId = 1;
  const allocatedBuffers = new Set<{ id: number; destroyed: boolean; destroy: () => void }>();
  const allocatedTextures = new Set<{ id: number; destroyed: boolean; destroy: () => void }>();
  const submitted: unknown[] = [];
  const writtenBuffers: Array<{ label: string; data: Uint8Array }> = [];
  const renderPassDescriptors: Array<{ colorAttachments: Array<{ loadOp: string; clearValue: unknown }> }> = [];
  const listeners = new Map<string, Set<(ev: unknown) => void>>();
  let resolveLost!: (info: { reason: string; message: string }) => void;
  const lost = new Promise<{ reason: string; message: string }>((res) => {
    resolveLost = res;
  });

  const makePass = () => ({
    setPipeline: () => {},
    setBindGroup: () => {},
    dispatchWorkgroups: () => {},
    draw: () => {},
    end: () => {},
  });

  const device = {
    lost,
    limits: {
      maxStorageBufferBindingSize: 128 * 1024 * 1024,
      maxBufferSize: 256 * 1024 * 1024,
      maxComputeWorkgroupsPerDimension: 65535,
    },
    createShaderModule: () => ({}),
    createBindGroupLayout: () => ({}),
    createPipelineLayout: () => ({}),
    createComputePipeline: () => ({ getBindGroupLayout: () => ({}) }),
    createRenderPipeline: () => ({ getBindGroupLayout: () => ({}) }),
    createBindGroup: () => ({}),
    createBuffer: (desc: { label?: string }) => {
      const buf = {
        id: nextId++,
        label: desc?.label || '',
        destroyed: false,
        destroy() {
          this.destroyed = true;
        },
      };
      allocatedBuffers.add(buf);
      return buf;
    },
    createTexture: () => {
      const tex = {
        id: nextId++,
        destroyed: false,
        createView: () => ({}),
        destroy() {
          this.destroyed = true;
        },
      };
      allocatedTextures.add(tex);
      return tex;
    },
    createCommandEncoder: () => ({
      beginComputePass: () => makePass(),
      beginRenderPass: (desc: { colorAttachments: Array<{ loadOp: string; clearValue: unknown }> }) => {
        renderPassDescriptors.push(desc);
        return makePass();
      },
      finish: () => ({}),
    }),
    queue: {
      writeBuffer: (buf: { label?: string }, _offset: number, data: ArrayBuffer | ArrayBufferView) => {
        const bytes = data instanceof ArrayBuffer
          ? new Uint8Array(data.slice(0))
          : new Uint8Array(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength));
        writtenBuffers.push({ label: buf?.label || '', data: bytes });
      },
      submit: (cmds: unknown[]) => {
        submitted.push(...cmds);
      },
    },
    addEventListener: (type: string, fn: (ev: unknown) => void) => {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)?.add(fn);
    },
    removeEventListener: (type: string, fn: (ev: unknown) => void) => {
      listeners.get(type)?.delete(fn);
    },
    pushErrorScope: () => {},
    popErrorScope: async () => null,
    destroy: () => {},
  };

  const liveBufferCount = () => {
    let live = 0;
    for (const buf of allocatedBuffers) {
      if (!buf.destroyed) live += 1;
    }
    return live;
  };

  const liveTextureCount = () => {
    let live = 0;
    for (const tex of allocatedTextures) {
      if (!tex.destroyed) live += 1;
    }
    return live;
  };

  const listenerCount = () => {
    let total = 0;
    for (const set of listeners.values()) {
      total += set.size;
    }
    return total;
  };

  return {
    device,
    submitted,
    writtenBuffers,
    renderPassDescriptors,
    liveBufferCount,
    liveTextureCount,
    listenerCount,
    triggerLost: (message = 'simulated device loss') => resolveLost({ reason: 'destroyed', message }),
  };
}

function makeViewer(width = 640, height = 480) {
  return {
    camera: {
      matrixWorldInverse: { elements: makeIdentityMat4() },
      projectionMatrix: { elements: makePerspMat4() },
    },
    canvas: {
      width,
      height,
      getBoundingClientRect: () => ({ width, height }),
    },
  };
}

describe('astroSplatStageController hardening', () => {
  it('extractCameraFrame rejects non-finite matrices without mutating out and clamps Inf viewport', () => {
    const out = {
      viewMatrix: new Float32Array(16).fill(7),
      projMatrix: new Float32Array(16).fill(9),
      viewport: [100, 100],
      focal: [50, 50],
    };
    const badView = makeIdentityMat4();
    badView[12] = Number.NaN;
    assert.equal(
      extractCameraFrame({ viewMatrix: badView, projMatrix: makePerspMat4() }, 640, 480, out),
      null,
    );
    assert.equal(out.viewMatrix[0], 7);
    assert.equal(out.projMatrix[0], 9);

    const badProj = makePerspMat4();
    badProj[5] = Number.POSITIVE_INFINITY;
    assert.equal(
      extractCameraFrame({ viewMatrix: makeIdentityMat4(), projMatrix: badProj }, 640, 480, out),
      null,
    );

    const wideView = new Float32Array(20);
    wideView.set(makeIdentityMat4(), 0);
    const wideProj = Array.from(makePerspMat4());
    wideProj.push(1, 2, 3);

    const frame = extractCameraFrame(
      { viewMatrix: wideView, projMatrix: wideProj },
      Number.POSITIVE_INFINITY,
      Number.NaN,
    );
    assert.ok(frame);
    assert.equal(frame.viewMatrix.length, 16);
    assert.equal(frame.projMatrix.length, 16);
    assert.deepEqual(frame.viewport, [1, 1]);
    assert.ok(Number.isFinite(frame.focal[0]) && frame.focal[0] >= 1);
    assert.ok(Number.isFinite(frame.focal[1]) && frame.focal[1] >= 1);
  });

  it('selectDatasetPack ignores Infinity/NaN splat counts and handles script-tag-like strings safely', () => {
    const lt = String.fromCharCode(60);
    const xssLike = `${lt}script>alert(1)${lt}/script>_tng50_42`;
    const files = [
      { filename: 'bad_inf.cgs-splat', valid: true, splat_count: Number.POSITIVE_INFINITY },
      { filename: 'bad_nan.cgs-splat', valid: true, splat_count: Number.NaN },
      { filename: 'tng50_42.cgs-splat', valid: true, splat_count: 10 },
    ];
    assert.equal(selectDatasetPack(files, { objectId: xssLike }), null);
    assert.equal(selectDatasetPack(files, null), 'tng50_42.cgs-splat');
  });

  it('handles null options, invalid progressiveFractions, whitespace pack, and Infinity dimensions', async () => {
    const nullCtrl = createAstroSplatStageController(null as unknown as Record<string, unknown>);
    assert.equal(nullCtrl.getState().engineMode, 'volume-raymarch');
    nullCtrl.dispose();

    const pack = makeSamplePack(10);
    const requestedUrls: string[] = [];
    const mockGl = createMockWebGL2Context();
    const ctrl = createAstroSplatStageController({
      canvas: mockGl.canvas,
      gl: mockGl.gl,
      gpu: null,
      pack: '   ',
      progressiveFractions: [Number.NaN, -1, 2.5],
      getViewer: () => ({
        camera: { viewMatrix: makeIdentityMat4(), projMatrix: makePerspMat4() },
        canvas: {
          width: Number.POSITIVE_INFINITY,
          height: Number.NaN,
          getBoundingClientRect: () => ({ width: Number.POSITIVE_INFINITY, height: -5 }),
        },
      }),
      getDpr: () => Number.POSITIVE_INFINITY,
      loadBackendModule: async () => ({ createAstroSplatBackend }),
      fetchFn: async (url: string) => {
        requestedUrls.push(url);
        if (url.includes('/api/splats/status')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({ files: [{ filename: 'demo.cgs-splat', valid: true, splat_count: 10 }] }),
          };
        }
        return makeRangeResp(pack, url);
      },
    });

    const st = await ctrl.setRenderMode({ engineMode: 'astro-3dgs', pack: '   ' });
    assert.equal(st.status, 'ready');
    assert.equal(st.splatCount, 10);
    assert.equal(st.progressiveFraction, 1.0);
    assert.ok(requestedUrls.some((u) => u.includes('/api/splats/status')));
    assert.ok(Number.isFinite(mockGl.canvas.width) && mockGl.canvas.width >= 1);
    assert.ok(Number.isFinite(mockGl.canvas.height) && mockGl.canvas.height >= 1);
    assert.ok(DEFAULT_PROGRESSIVE_FRACTIONS.length > 0);
    ctrl.dispose();
    assert.equal(mockGl.liveCount(), 0);
  });

  it('guards throwing backend.render, synchronous raf/timer callbacks, and throwing cancelRaf/clearTimer', async () => {
    let throwOnRender = true;
    let disposedCount = 0;
    const fakeBackend = {
      backend: 'webgl2',
      canvas: null,
      uploadProgressivePrefix: () => ({ count: 4 }),
      uploadSplats: () => ({ count: 4 }),
      setMode: () => {},
      getSplatCount: () => 4,
      isDisposed: () => false,
      render: () => {
        if (throwOnRender) throw new Error('simulated mid-frame failure');
        return { splatCount: 4 };
      },
      dispose: () => {
        disposedCount += 1;
      },
    };

    let rafCalls = 0;
    let timerCalls = 0;
    const states: Array<{ status: string; error: string | null }> = [];
    const ctrl = createAstroSplatStageController({
      getViewer: () => makeViewer(),
      pack: 'demo.cgs-splat',
      fetchFn: null,
      loadBackendModule: async () => ({ createAstroSplatBackend: async () => fakeBackend }),
      raf: (cb: FrameRequestCallback) => {
        rafCalls += 1;
        cb(0);
        return rafCalls;
      },
      cancelRaf: () => {
        throw new Error('cancelRaf failure');
      },
      setTimer: (cb: () => void) => {
        timerCalls += 1;
        cb();
        return timerCalls;
      },
      clearTimer: () => {
        throw new Error('clearTimer failure');
      },
      onStateChange: (s: { status: string; error: string | null }) => states.push(s),
    });

    await ctrl.setRenderMode({ engineMode: 'astro-3dgs' });
    ctrl.uploadSplats({ count: 4 });
    assert.equal(ctrl.getState().status, 'error');
    assert.match(String(ctrl.getState().error), /mid-frame failure/);
    assert.equal(ctrl.uploadSplats(null), null);

    throwOnRender = false;
    ctrl.scheduleRender();
    assert.equal(ctrl.getState().status, 'ready');
    assert.equal(ctrl.getState().error, null);
    assert.equal(ctrl.getState().renderCount, 1);
    assert.equal(states.at(-1)?.status, 'ready');
    assert.equal(states.at(-1)?.error, null);
    ctrl.scheduleRender();
    assert.equal(rafCalls, 2);

    // uploadSplats also clears any stale error from a prior failed render
    throwOnRender = true;
    ctrl.scheduleRender();
    assert.equal(ctrl.getState().status, 'error');
    assert.match(String(ctrl.getState().error), /mid-frame failure/);
    throwOnRender = false;
    ctrl.uploadSplats({ count: 4 });
    assert.equal(ctrl.getState().status, 'ready');
    assert.equal(ctrl.getState().error, null);
    assert.equal(rafCalls, 3);

    ctrl.setAdaptiveQuality({ targetFps: 24 });
    ctrl.scheduleRender();
    assert.ok(timerCalls >= 1);

    // Disposed attachViewer is a no-op and dispose never throws
    ctrl.dispose();
    ctrl.attachViewer(() => makeViewer());
    assert.equal(disposedCount, 1);
    assert.equal(ctrl.isDisposed(), true);
    assert.ok(states.length > 0);

    // Pending async raf & timer whose cancel functions throw must still dispose cleanly
    let cancelRafCalled = 0;
    let clearTimerCalled = 0;
    const asyncCtrl = createAstroSplatStageController({
      getViewer: () => makeViewer(),
      pack: 'demo.cgs-splat',
      fetchFn: null,
      loadBackendModule: async () => ({
        createAstroSplatBackend: async () => ({
          ...fakeBackend,
          dispose: () => {},
        }),
      }),
      raf: () => 42,
      cancelRaf: () => {
        cancelRafCalled += 1;
        throw new Error('cancelRaf failure');
      },
      setTimer: () => 99,
      clearTimer: () => {
        clearTimerCalled += 1;
        throw new Error('clearTimer failure');
      },
    });
    await asyncCtrl.setRenderMode({ engineMode: 'astro-3dgs' });
    asyncCtrl.uploadSplats({ count: 4 });
    asyncCtrl.scheduleRender();
    asyncCtrl.dispose();
    assert.equal(cancelRafCalled, 1);
    assert.equal(asyncCtrl.isDisposed(), true);

    const paceCtrl = createAstroSplatStageController({
      getViewer: () => makeViewer(),
      pack: 'demo.cgs-splat',
      fetchFn: null,
      loadBackendModule: async () => ({
        createAstroSplatBackend: async () => ({
          ...fakeBackend,
          dispose: () => {},
        }),
      }),
      raf: () => 43,
      cancelRaf: () => {
        throw new Error('cancelRaf failure');
      },
      setTimer: () => 100,
      clearTimer: () => {
        clearTimerCalled += 1;
        throw new Error('clearTimer failure');
      },
    });
    await paceCtrl.setRenderMode({ engineMode: 'astro-3dgs' });
    paceCtrl.uploadSplats({ count: 4 });
    paceCtrl.setAdaptiveQuality({ targetFps: 24 });
    paceCtrl.scheduleRender();
    paceCtrl.dispose();
    assert.equal(clearTimerCalled, 1);
    assert.equal(paceCtrl.isDisposed(), true);
  });

  it('handles BigInt/circular dataset context and prevents stale probePack race overwrite', async () => {
    const circular: Record<string, unknown> = { subhaloId: BigInt(488530), suite: 'TNG50-1' };
    circular.self = circular;
    let activeCtx: Record<string, unknown> = circular;
    let resolveFirst!: (val: unknown) => void;
    let callIdx = 0;

    const ctrl = createAstroSplatStageController({
      getDatasetContext: () => activeCtx,
      fetchFn: async () => {
        callIdx += 1;
        if (callIdx === 1) {
          return new Promise((res) => {
            resolveFirst = res;
          });
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            files: [{ filename: 'fire2_999.cgs-splat', valid: true, splat_count: 5 }],
          }),
        };
      },
    });

    const firstProbe = ctrl.probePack();
    activeCtx = { objectId: 'fire2_999', suite: 'FIRE-2' };
    resolveFirst({
      ok: true,
      status: 200,
      json: async () => ({
        files: [{ filename: 'tng50_488530.cgs-splat', valid: true, splat_count: 5 }],
      }),
    });

    assert.equal(await firstProbe, null);
    assert.equal(ctrl.getState().pack, null);
    assert.equal(await ctrl.probePack(), 'fire2_999.cgs-splat');
    assert.equal(ctrl.getState().pack, 'fire2_999.cgs-splat');
    ctrl.dispose();
  });

  it('prevents in-flight probePack from overwriting explicit pack set via setRenderMode or resetPackCache', async () => {
    let resolveProbe!: (val: unknown) => void;
    const mockGl = createMockWebGL2Context();
    const pack = makeSamplePack(4);

    const ctrl = createAstroSplatStageController({
      canvas: mockGl.canvas,
      gl: mockGl.gl,
      gpu: null,
      getViewer: () => makeViewer(),
      loadBackendModule: async () => ({ createAstroSplatBackend }),
      fetchFn: async (url: string) => {
        if (url.includes('/api/splats/status')) {
          return new Promise((res) => {
            resolveProbe = res;
          });
        }
        return makeRangeResp(pack, url);
      },
    });

    const staleProbe = ctrl.probePack();
    await ctrl.setRenderMode({ engineMode: 'astro-3dgs', pack: 'explicit.cgs-splat' });
    assert.equal(ctrl.getState().pack, 'explicit.cgs-splat');

    resolveProbe({
      ok: true,
      status: 200,
      json: async () => ({
        files: [{ filename: 'other.cgs-splat', valid: true, splat_count: 4 }],
      }),
    });

    assert.equal(await staleProbe, null);
    assert.equal(ctrl.getState().pack, 'explicit.cgs-splat');
    ctrl.dispose();
    assert.equal(mockGl.liveCount(), 0);

    // Also guard resetPackCache while probePack is in flight
    let resolveResetProbe!: (val: unknown) => void;
    const resetCtrl = createAstroSplatStageController({
      fetchFn: async () =>
        new Promise((res) => {
          resolveResetProbe = res;
        }),
    });
    const resetProbe = resetCtrl.probePack();
    resetCtrl.resetPackCache();
    resolveResetProbe({
      ok: true,
      status: 200,
      json: async () => ({
        files: [{ filename: 'stale_after_reset.cgs-splat', valid: true, splat_count: 4 }],
      }),
    });
    assert.equal(await resetProbe, null);
    assert.equal(resetCtrl.getState().pack, null);
    resetCtrl.dispose();
  });

  it('rejects malformed or oversized range headers before allocating pack buffer', async () => {
    const cases = [
      { label: 'bad magic', mutate: (b: Uint8Array) => { b[0] = 0x58; }, pattern: /magic/i },
      { label: 'bad version', mutate: (b: Uint8Array) => { new DataView(b.buffer).setUint16(8, 9, true); }, pattern: /version/i },
      { label: 'bad record size', mutate: (b: Uint8Array) => { new DataView(b.buffer).setUint32(16, 128, true); }, pattern: /record size/i },
      { label: 'oversized count', mutate: (b: Uint8Array) => { new DataView(b.buffer).setUint32(12, 0xffffffff, true); }, pattern: /safety cap/i },
      {
        label: 'corrupt crc under 1GiB cap',
        mutate: (b: Uint8Array) => {
          const dv = new DataView(b.buffer);
          dv.setUint32(12, 16_000_000, true);
          dv.setUint32(36, dv.getUint32(36, true) ^ 0xdeadbeef, true);
        },
        pattern: /CRC32 mismatch/i,
      },
      {
        label: 'unsupported flags under 1GiB cap',
        mutate: (b: Uint8Array) => {
          const dv = new DataView(b.buffer);
          dv.setUint32(12, 16_000_000, true);
          dv.setUint16(10, 0x0001, true);
        },
        pattern: /flags/i,
      },
    ];

    for (const tc of cases) {
      const mockGl = createMockWebGL2Context();
      const ctrl = createAstroSplatStageController({
        canvas: mockGl.canvas,
        gl: mockGl.gl,
        gpu: null,
        pack: 'bad.cgs-splat',
        getViewer: () => makeViewer(),
        loadBackendModule: async () => ({ createAstroSplatBackend }),
        fetchFn: async () => {
          const head = makeSamplePack(1).slice(0, CGS_SPLAT_HEADER_BYTES);
          tc.mutate(head);
          return { ok: true, status: 200, arrayBuffer: async () => head.buffer };
        },
      });
      const st = await ctrl.setRenderMode({ engineMode: 'astro-3dgs' });
      assert.equal(st.status, 'error', tc.label);
      assert.match(String(st.error), tc.pattern, tc.label);
      ctrl.dispose();
      assert.equal(mockGl.liveCount(), 0, tc.label);
    }
  });

  it('ignores stale onFallback callbacks after dispose or mode switch', async () => {
    const holder: { onFallback: ((reason: string) => void) | null } = { onFallback: null };
    const states: Array<{ backend: string; fallbackReason: string | null }> = [];
    const ctrl = createAstroSplatStageController({
      getViewer: () => makeViewer(),
      pack: 'demo.cgs-splat',
      fetchFn: null,
      loadBackendModule: async () => ({
        createAstroSplatBackend: async (cfg: { onFallback?: (r: string) => void }) => {
          holder.onFallback = cfg.onFallback ?? null;
          return {
            backend: 'webgpu',
            canvas: null,
            setMode: () => {},
            getSplatCount: () => 0,
            isDisposed: () => false,
            render: () => null,
            dispose: () => {},
          };
        },
      }),
      onStateChange: (s: { backend: string; fallbackReason: string | null }) => states.push(s),
    });

    await ctrl.setRenderMode({ engineMode: 'astro-3dgs' });
    assert.ok(holder.onFallback);
    ctrl.dispose();
    const before = states.length;
    holder.onFallback('late device loss');
    assert.equal(states.length, before);
    assert.equal(ctrl.getState().backend, 'none');
    assert.equal(ctrl.getState().fallbackReason, null);
  });
});

describe('gaussianSplatRenderer hardening', () => {
  it('guards CRC32, Cov3D, Cov2D, packCgsSplats, and decodeProgressiveSplatPrefix against null/Inf/NaN', () => {
    assert.equal(computeCrc32(null as unknown as Uint8Array), 0);
    assert.equal(computeCrc32(undefined as unknown as Uint8Array), 0);
    assert.equal(computeCrc32(new Uint8Array(0)), 0);

    const cov = computeSplatCov3D(
      [Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.NaN],
      [Number.POSITIVE_INFINITY, 0, 0, 1],
    );
    assert.ok(Number.isFinite(cov.det) && cov.det > 0);
    for (const v of cov.upper6) {
      assert.ok(Number.isFinite(v));
    }

    const proj = projectSplatCov2D(cov, makeIdentityMat4(), 500, 500, null as unknown as Record<string, unknown>);
    assert.ok(Number.isFinite(proj.det) && proj.det > 0);
    assert.ok(Number.isFinite(proj.radiusPx));

    const projInf = projectSplatCov2D(cov, makeIdentityMat4(), 500, 500, {
      lowPassVariance: Number.POSITIVE_INFINITY,
      sigmaRadius: Number.POSITIVE_INFINITY,
      meanWorld: [Number.POSITIVE_INFINITY, Number.NaN, -5],
      perspective: true,
    });
    assert.ok(Number.isFinite(projInf.det) && projInf.det > 0);
    assert.ok(Number.isFinite(projInf.conic[0]) && Number.isFinite(projInf.conic[2]));
    assert.ok(Number.isFinite(projInf.eigenvector1[0]) && Number.isFinite(projInf.eigenvector1[1]));

    const hugeProj = projectSplatCov2D(
      { xx: 1e200, xy: 0, xz: 0, yy: 1e200, yz: 0, zz: 1 },
      makeIdentityMat4(),
      1,
      1,
    );
    assert.ok(Number.isFinite(hugeProj.det) && hugeProj.det > 0);
    assert.deepEqual(hugeProj.conic, [0, 0, 0]);
    assert.equal(hugeProj.norm2D, 0);
    assert.equal(hugeProj.truncatedNorm2D, 0);

    const ultraHugeProj = projectSplatCov2D(
      { xx: 1e280, xy: 0, xz: 0, yy: 1e280, yz: 0, zz: 1 },
      makeIdentityMat4(),
      1,
      1,
    );
    assert.ok(Number.isFinite(ultraHugeProj.det) && ultraHugeProj.det > 0);
    assert.deepEqual(ultraHugeProj.conic, [0, 0, 0]);
    assert.equal(ultraHugeProj.norm2D, 0);
    assert.equal(ultraHugeProj.truncatedNorm2D, 0);
    assert.ok(Number.isFinite(ultraHugeProj.radiusPx));

    const nanProj = projectSplatCov2D(
      { xx: Number.NaN, xy: 0, xz: 0, yy: Number.NaN, yz: 0, zz: 1 },
      makeIdentityMat4(),
      1,
      1,
    );
    assert.ok(Number.isFinite(nanProj.det) && nanProj.det > 0);
    assert.ok(nanProj.conic.every((v: number) => Number.isFinite(v)));
    assert.equal(nanProj.norm2D, 0);
    assert.equal(nanProj.truncatedNorm2D, 0);
    assert.ok(Number.isFinite(nanProj.cxx) && Number.isFinite(nanProj.cyy));

    const packed = packCgsSplats([null, { position: [0, 0, -5], scale: [1, 1, 1], weight: 2 }], null as unknown as Record<string, unknown>);
    const decoded = decodeProgressiveSplatPrefix(packed, 1.0, null as unknown as Record<string, unknown>);
    assert.equal(decoded.count, 2);
  });

  it('hardens WebGL2 renderer upload rollback, >16 matrix slicing, null uniforms, and listener cleanup', () => {
    let failUpload = false;
    const mock = createMockWebGL2Context({
      getUniformLocation: (_prog: number, name: string) => (name === 'uLowPassVar' ? null : { name }),
      bufferData: () => {
        if (failUpload) throw new Error('GL_OUT_OF_MEMORY');
      },
    });

    const renderer = createAstroSplatWebGL2Renderer(mock.gl, null as unknown as Record<string, unknown>);
    assert.equal(mock.listenerCount(), 2);

    const splat = {
      count: 1,
      positions: new Float32Array([0, 0, -5]),
      scales: new Float32Array([1, 1, 1]),
      quaternions: new Float32Array([0, 0, 0, 1]),
      colors: new Float32Array([1, 1, 1, 1]),
      weights: new Float32Array([1]),
    };

    failUpload = true;
    assert.throws(() => renderer.uploadSplats(splat), /GL_OUT_OF_MEMORY/);
    assert.equal(renderer.getSplatCount(), 0);

    failUpload = false;
    renderer.uploadSplats(splat);
    assert.equal(renderer.getSplatCount(), 1);

    const view18 = new Float32Array(18);
    view18.set(makeIdentityMat4(), 0);
    const proj18 = Array.from(makePerspMat4());
    proj18.push(0, 0);

    const res = renderer.render({
      viewMatrix: view18,
      projMatrix: proj18,
      viewport: [640, 480],
      focal: [400, 400],
    });
    assert.equal(res.splatCount, 1);
    const viewCall = mock.uniformCalls.find((c) => c.name === 'uViewMatrix');
    const projCall = mock.uniformCalls.find((c) => c.name === 'uProjMatrix');
    assert.ok(viewCall);
    assert.ok(projCall);
    assert.equal((viewCall.value as Float32Array).length, 16);
    assert.equal((projCall.value as Float32Array).length, 16);
    assert.equal(mock.uniformCalls.some((c) => c.name === 'uLowPassVar'), false);

    renderer.dispose();
    renderer.dispose();
    assert.equal(mock.listenerCount(), 0);
    assert.equal(mock.liveCount(), 0);
  });
});

describe('gaussianSplatWebGPU hardening', () => {
  it('guards nextPowerOfTwo overflow and >2^31 bitonic sort counts', () => {
    assert.equal(nextPowerOfTwo(1e308), 0);
    const tooLarge = computeBitonicSortSchedule(0x80000001);
    assert.equal(tooLarge.passCount, 0);
    assert.equal(tooLarge.paddedCount, 0);
    const check = validateWebGPUSplatLimits({}, 0x80000001);
    assert.equal(check.ok, false);
    assert.match(String(check.reason), /Invalid WebGPU splatCount/);
  });

  it('guards null swapchain texture, non-finite matrices/uniforms, and side-on m10=0 Beer-Lambert cache invalidation', () => {
    const mock = createMockWebGPUDevice();
    const renderer = createAstroSplatWebGPURenderer(mock.device, {
      mode: 'beer-lambert',
      context: { getCurrentTexture: () => null },
    });

    renderer.uploadSplats({
      count: 2,
      positions: new Float32Array([0, 0, -5, 1, 0, -8]),
      scales: new Float32Array([1, 1, 1, 1, 1, 1]),
      quaternions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1]),
      colors: new Float32Array([1, 1, 1, 1, 1, 1, 1, 1]),
      weights: new Float32Array([1, 1]),
    });

    // Null currentTexture skips render pass safely without throwing
    const sideView = new Float32Array([
      0, 0, 1, 0,
      0, 1, 0, 0,
      -1, 0, 0, 0,
      0, 0, 0, 1,
    ]);
    const r1 = renderer.render({
      viewMatrix: sideView,
      projMatrix: makePerspMat4(),
      viewport: [640, 480],
      focal: [Number.NaN, Number.POSITIVE_INFINITY],
      clearValue: { r: Number.NaN, g: Number.POSITIVE_INFINITY, b: 0.1, a: 1 },
      loadOp: 'bogus',
    });
    assert.equal(r1.splatCount, 2);
    assert.equal(r1.sorted, true);

    // Same view stays cached
    const r2 = renderer.render({
      viewMatrix: sideView,
      projMatrix: makePerspMat4(),
      viewport: [640, 480],
      focal: [400, 400],
    });
    assert.equal(r2.sortCached, true);
    assert.equal(r2.sorted, false);

    // Rotating so m10 changes from 0 -> 1 must invalidate sort cache and re-sort
    const rotatedView = new Float32Array([
      1, 0, 1, 0,
      0, 1, 0, 0,
      0, 0, 1, 0,
      0, 0, 0, 1,
    ]);
    const r3 = renderer.render({
      viewMatrix: rotatedView,
      projMatrix: makePerspMat4(),
      viewport: [640, 480],
      focal: [400, 400],
      textureView: {},
      clearValue: [Number.NaN, 0.2, 0.3, Number.POSITIVE_INFINITY],
      loadOp: 'bogus',
    });
    assert.equal(r3.sorted, true);
    assert.equal(r3.sortCached, false);
    const lastPass = mock.renderPassDescriptors.at(-1);
    assert.equal(lastPass?.colorAttachments[0].loadOp, 'clear');
    assert.deepEqual(lastPass?.colorAttachments[0].clearValue, { r: 0, g: 0.2, b: 0.3, a: 0 });

    // Non-finite matrix skips submission cleanly
    const submittedBefore = mock.submitted.length;
    const badView = makeIdentityMat4();
    badView[0] = Number.NaN;
    const r4 = renderer.render({
      viewMatrix: badView,
      projMatrix: makePerspMat4(),
      viewport: [640, 480],
      focal: [400, 400],
    });
    assert.equal(r4.splatCount, 0);
    assert.equal(mock.submitted.length, submittedBefore);

    renderer.dispose();
    assert.equal(mock.liveBufferCount(), 0);
    assert.equal(mock.liveTextureCount(), 0);
    assert.equal(mock.listenerCount(), 0);
  });

  it('isolates throwing onFallback and replaceChild and restores previous upload snapshot on failure', async () => {
    const mockGl = createMockWebGL2Context();
    const primaryCanvas = {
      width: 640,
      height: 480,
      getContext: (kind: string) => (kind === 'webgpu' ? { configure: () => {}, unconfigure: () => {} } : null),
      parentNode: {
        replaceChild: () => {
          throw new Error('DOM swap blocked');
        },
      },
    };
    const mockGpu = createMockWebGPUDevice();

    const backend = await createAstroSplatBackend({
      canvas: primaryCanvas,
      fallbackCanvas: mockGl.canvas,
      gpu: {
        requestAdapter: async () => ({
          limits: mockGpu.device.limits,
          requestDevice: async () => mockGpu.device,
        }),
        getPreferredCanvasFormat: () => 'bgra8unorm',
      },
      onFallback: () => {
        throw new Error('onFallback listener threw');
      },
    });
    assert.equal(backend.backend, 'webgpu');

    const goodSplats = {
      count: 1,
      positions: new Float32Array([0, 0, -5]),
      scales: new Float32Array([1, 1, 1]),
      quaternions: new Float32Array([0, 0, 0, 1]),
      colors: new Float32Array([1, 1, 1, 1]),
      weights: new Float32Array([1]),
    };
    backend.uploadSplats(goodSplats);

    // Non-limit upload error must not overwrite lastUploadedSplats snapshot
    const origWrite = mockGpu.device.queue.writeBuffer;
    mockGpu.device.queue.writeBuffer = () => {
      throw new Error('transient queue failure');
    };
    assert.throws(() => backend.uploadSplats(goodSplats), /transient queue failure/);
    mockGpu.device.queue.writeBuffer = origWrite;

    mockGpu.triggerLost('runtime loss');
    await new Promise((res) => setTimeout(res, 15));

    assert.equal(backend.backend, 'webgl2');
    assert.equal(backend.getSplatCount(), 1);
    backend.dispose();
    assert.equal(mockGpu.liveBufferCount(), 0);
    assert.equal(mockGpu.liveTextureCount(), 0);
    assert.equal(mockGl.liveCount(), 0);
  });
});
