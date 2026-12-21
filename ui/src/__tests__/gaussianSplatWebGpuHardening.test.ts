import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ASTRO_SPLAT_MODE_OPTICALLY_THIN,
  ASTRO_SPLAT_MODE_BEER_LAMBERT,
  packCgsSplats,
  // @ts-expect-error -- plain JS shared portal module
} from '../../../portals/shared/js/gaussianSplatRenderer.js';
import {
  ASTRO_SPLAT_WORKGROUP_SIZE,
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
    deleteShader: (id: number) => deleted.shaders.add(id),

    createProgram: () => {
      const id = nextId++;
      allocated.programs.add(id);
      return id;
    },
    attachShader: () => {},
    linkProgram: () => {},
    getProgramParameter: () => true,
    getProgramInfoLog: () => '',
    deleteProgram: (id: number) => deleted.programs.add(id),
    useProgram: () => {},
    getUniformLocation: (_prog: number, name: string) => name,

    createVertexArray: () => {
      const id = nextId++;
      allocated.vaos.add(id);
      return id;
    },
    bindVertexArray: () => {},
    deleteVertexArray: (id: number) => deleted.vaos.add(id),

    createBuffer: () => {
      const id = nextId++;
      allocated.buffers.add(id);
      return id;
    },
    bindBuffer: () => {},
    bufferData: () => {},
    deleteBuffer: (id: number) => deleted.buffers.add(id),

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
    drawArraysInstanced: () => {},
  };

  return { gl, allocated, deleted };
}

interface MockBuffer {
  id: number;
  label: string;
  size: number;
  usage: number;
  destroyed: boolean;
  destroy: () => void;
}

interface MockTexture {
  id: number;
  width: number;
  height: number;
  destroyed: boolean;
  createView: () => { label: string };
  destroy: () => void;
}

function createMockWebGPUDevice(overrides: Record<string, any> = {}) {
  let nextBufId = 1;
  let nextTexId = 1;
  const allocatedBuffers = new Map<number, MockBuffer>();
  const destroyedBuffers = new Set<number>();
  const allocatedTextures = new Map<number, MockTexture>();
  const destroyedTextures = new Set<number>();
  const listeners = new Map<string, Set<(ev: any) => void>>();
  let removedListenerCount = 0;

  let resolveLost!: (info: { reason: string; message: string }) => void;
  let rejectLost!: (err: unknown) => void;
  const lostPromise = new Promise<{ reason: string; message: string }>((resolve, reject) => {
    resolveLost = resolve;
    rejectLost = reject;
  });

  const device: Record<string, any> = {
    lost: lostPromise,
    addEventListener(type: string, fn: (ev: any) => void) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(fn);
    },
    removeEventListener(type: string, fn: (ev: any) => void) {
      if (listeners.get(type)?.delete(fn)) {
        removedListenerCount += 1;
      }
    },
    createShaderModule: (desc: { label?: string; code: string }) => ({
      label: desc.label || 'shader',
      code: desc.code,
    }),
    createBindGroupLayout: (desc: { label?: string }) => ({
      label: desc.label || 'bgl',
    }),
    createPipelineLayout: (desc: { label?: string }) => ({
      label: desc.label || 'pl',
    }),
    createComputePipeline: (desc: { label?: string }) => ({
      label: desc.label || 'compute-pipeline',
      getBindGroupLayout: (idx: number) => ({ pipeline: desc.label, group: idx }),
    }),
    createRenderPipeline: (desc: { label?: string }) => ({
      label: desc.label || 'render-pipeline',
      getBindGroupLayout: (idx: number) => ({ pipeline: desc.label, group: idx }),
    }),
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
    createTexture: (desc: { size: { width: number; height: number } }) => {
      const id = nextTexId++;
      const tex: MockTexture = {
        id,
        width: desc.size.width,
        height: desc.size.height,
        destroyed: false,
        createView: () => ({ label: `tex-view-${id}` }),
        destroy() {
          if (!tex.destroyed) {
            tex.destroyed = true;
            destroyedTextures.add(id);
          }
        },
      };
      allocatedTextures.set(id, tex);
      return tex;
    },
    createBindGroup: (desc: { label?: string }) => ({ label: desc.label || 'bg' }),
    createCommandEncoder: () => ({
      beginComputePass: () => ({
        setPipeline() {},
        setBindGroup() {},
        dispatchWorkgroups() {},
        end() {},
      }),
      beginRenderPass: () => ({
        setPipeline() {},
        setBindGroup() {},
        draw() {},
        end() {},
      }),
      finish: () => ({ finished: true }),
    }),
    queue: {
      writeBuffer: () => {},
      submit: () => {},
    },
    destroy: () => {},
    ...overrides,
  };

  return {
    device,
    allocatedBuffers,
    destroyedBuffers,
    allocatedTextures,
    destroyedTextures,
    listeners,
    getRemovedListenerCount: () => removedListenerCount,
    emitUncapturedError: (error: unknown) => {
      for (const fn of Array.from(listeners.get('uncapturederror') || [])) {
        fn({ error });
      }
    },
    triggerDeviceLost: (message = 'simulated GPU reset') =>
      resolveLost({ reason: 'unknown', message }),
    rejectDeviceLost: (err: unknown) => rejectLost(err),
  };
}

function makeIdentityMat4() {
  return new Float32Array([
    1, 0, 0, 0,
    0, 1, 0, 0,
    0, 0, 1, 0,
    0, 0, -10, 1,
  ]);
}

function makePerspMat4() {
  return new Float32Array([
    1, 0, 0, 0,
    0, 1, 0, 0,
    0, 0, -1, -1,
    0, 0, -1, 0,
  ]);
}

describe('R7 render.splats.webgpu hardening & offline edge cases', () => {
  test('probeWebGPUCapability handles null options, missing navigator.gpu, null/invalid adapter, throwing format, and rejecting requestAdapter', async () => {
    const prevNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    try {
      Object.defineProperty(globalThis, 'navigator', {
        value: undefined,
        configurable: true,
        writable: true,
      });

      const nullOpts = await probeWebGPUCapability(null as any);
      assert.equal(nullOpts.available, false);
      assert.equal(nullOpts.adapter, null);
      assert.equal(nullOpts.reason, 'navigator.gpu unavailable');

      Object.defineProperty(globalThis, 'navigator', {
        value: {},
        configurable: true,
        writable: true,
      });
      const noGpu = await probeWebGPUCapability();
      assert.equal(noGpu.available, false);
      assert.equal(noGpu.reason, 'navigator.gpu unavailable');
    } finally {
      if (prevNavigator) {
        Object.defineProperty(globalThis, 'navigator', prevNavigator);
      } else {
        delete (globalThis as any).navigator;
      }
    }

    const noMethod = await probeWebGPUCapability({ gpu: {} as any });
    assert.equal(noMethod.available, false);
    assert.equal(noMethod.reason, 'navigator.gpu unavailable');

    const nullAdapter = await probeWebGPUCapability({
      gpu: { requestAdapter: async () => null } as any,
    });
    assert.equal(nullAdapter.available, false);
    assert.equal(nullAdapter.reason, 'WebGPU adapter unavailable');

    const invalidAdapter = await probeWebGPUCapability({
      gpu: { requestAdapter: async () => ({}) } as any,
    });
    assert.equal(invalidAdapter.available, false);
    assert.equal(invalidAdapter.reason, 'WebGPU adapter unavailable');

    const throwingFormat = await probeWebGPUCapability({
      gpu: {
        requestAdapter: async () => ({ requestDevice: async () => ({}) }),
        getPreferredCanvasFormat: () => {
          throw new Error('format query failed');
        },
      } as any,
    });
    assert.equal(throwingFormat.available, true);
    assert.equal(throwingFormat.preferredFormat, 'bgra8unorm');
    assert.equal(throwingFormat.reason, 'ok');

    const rejectingAdapter = await probeWebGPUCapability({
      gpu: {
        requestAdapter: async () => {
          throw new Error('adapter denied');
        },
      } as any,
    });
    assert.equal(rejectingAdapter.available, false);
    assert.match(rejectingAdapter.reason, /adapter denied/);
  });

  test('requestDevice returning null/invalid or rejecting falls back to WebGL2 without spec-locking primary canvas', async () => {
    for (const [label, deviceFactory] of [
      ['returns null', async () => null],
      ['returns device without queue.writeBuffer', async () => ({ createShaderModule: () => ({}), queue: {} })],
      ['rejects', async () => {
        throw new Error('no GPU device available');
      }],
    ] as Array<[string, () => Promise<any>]>) {
      let webgpuGetContextCalls = 0;
      const mockGl = createMockWebGL2Context();
      const canvas = {
        getContext(kind: string) {
          if (kind === 'webgpu') {
            webgpuGetContextCalls += 1;
            return { configure: () => {}, getCurrentTexture: () => ({ createView: () => ({}) }) };
          }
          if (kind === 'webgl2') return mockGl.gl;
          return null;
        },
      };

      const backend = await createAstroSplatBackend({
        canvas: canvas as unknown as HTMLCanvasElement,
        gpu: {
          requestAdapter: async () => ({ requestDevice: deviceFactory }),
        } as any,
      });
      assert.equal(backend.backend, 'webgl2', `${label}: must fall back to WebGL2`);
      assert.equal(
        webgpuGetContextCalls,
        0,
        `${label}: must validate device BEFORE calling canvas.getContext("webgpu")`,
      );
      backend.dispose();
      assert.deepEqual(mockGl.deleted.buffers, mockGl.allocated.buffers);
    }
  });

  test('context.configure throwing and canvas.getContext("webgpu") throwing both fall back cleanly and destroy owned device', async () => {
    let deviceDestroyed = 0;
    const mockGpu = createMockWebGPUDevice({
      destroy: () => {
        deviceDestroyed += 1;
      },
    });
    const mockGlReplacement = createMockWebGL2Context();
    const replacementCanvas = {
      getContext(kind: string) {
        return kind === 'webgl2' ? mockGlReplacement.gl : null;
      },
    };
    let lockedToWebGpu = false;
    const primaryCanvas = {
      width: 640,
      height: 480,
      getContext(kind: string) {
        if (kind === 'webgpu') {
          lockedToWebGpu = true;
          return {
            configure: () => {
              throw new Error('swapchain configure failed');
            },
          };
        }
        return lockedToWebGpu ? null : mockGlReplacement.gl;
      },
    };

    const b1 = await createAstroSplatBackend({
      canvas: primaryCanvas as unknown as HTMLCanvasElement,
      fallbackCanvas: replacementCanvas as unknown as HTMLCanvasElement,
      gpu: {
        requestAdapter: async () => ({ requestDevice: async () => mockGpu.device }),
      } as any,
    });
    assert.equal(b1.backend, 'webgl2');
    assert.equal(deviceDestroyed, 1, 'owned GPUDevice must be destroyed when configure() throws');
    assert.match(b1.fallbackReason || '', /swapchain configure failed/);
    b1.dispose();

    const mockGl2 = createMockWebGL2Context();
    const throwingCanvas = {
      getContext(kind: string) {
        if (kind === 'webgpu') throw new Error('webgpu blocked');
        if (kind === 'webgl2') return mockGl2.gl;
        return null;
      },
    };
    const b2 = await createAstroSplatBackend({
      canvas: throwingCanvas as unknown as HTMLCanvasElement,
      gpu: {
        requestAdapter: async () => ({ requestDevice: async () => createMockWebGPUDevice().device }),
      } as any,
    });
    assert.equal(b2.backend, 'webgl2');
    assert.match(b2.fallbackReason || '', /webgpu blocked/);
    b2.dispose();
  });

  test('preferWebGPU: false skips probe, and missing WebGPU + missing WebGL2 throws descriptive error', async () => {
    let probeCalled = false;
    const mockGl = createMockWebGL2Context();
    const b = await createAstroSplatBackend({
      preferWebGPU: false,
      gl: mockGl.gl as unknown as WebGL2RenderingContext,
      gpu: {
        requestAdapter: async () => {
          probeCalled = true;
          return null;
        },
      } as any,
    });
    assert.equal(probeCalled, false);
    assert.equal(b.backend, 'webgl2');
    assert.match(b.fallbackReason || '', /disabled/i);
    b.dispose();

    await assert.rejects(
      () => createAstroSplatBackend({ gpu: null }),
      /WebGPU failed .*no WebGL2 context/i,
    );
  });

  test('device.lost during pending popErrorScope does not get overwritten back to webgpu, and multiple errors trigger fallback once', async () => {
    let fallbackCalls = 0;
    let resolveScope!: (err: { message: string } | null) => void;
    const mockGpu = createMockWebGPUDevice({
      pushErrorScope: () => {},
      popErrorScope: () =>
        new Promise<{ message: string } | null>((resolve) => {
          resolveScope = resolve;
        }),
    });
    const mockGl = createMockWebGL2Context();

    const backendPromise = createAstroSplatBackend({
      gpu: {
        requestAdapter: async () => ({ requestDevice: async () => mockGpu.device }),
      } as any,
      gl: mockGl.gl as unknown as WebGL2RenderingContext,
      onFallback: () => {
        fallbackCalls += 1;
      },
    });

    // Wait one tick so createAstroSplatBackend reaches await device.popErrorScope()
    await new Promise((r) => setTimeout(r, 10));
    mockGpu.triggerDeviceLost('lost during init');
    await new Promise((r) => setTimeout(r, 10));
    // Resolve validation scope with an error too — must NOT re-trigger fallback
    resolveScope({ message: 'late validation error' });

    const backend = await backendPromise;
    assert.equal(backend.backend, 'webgl2', 'activeKind must not revert to webgpu after async device loss');
    assert.equal(fallbackCalls, 1, 'onFallback must be invoked exactly once');
    assert.equal(mockGpu.destroyedBuffers.size, mockGpu.allocatedBuffers.size);
    backend.dispose();

    // Multiple uncapturederror + device.lost events at runtime must transition strictly once
    let runtimeFallbacks = 0;
    const mockGpu2 = createMockWebGPUDevice();
    const mockGl2 = createMockWebGL2Context();
    const b2 = await createAstroSplatBackend({
      gpu: {
        requestAdapter: async () => ({ requestDevice: async () => mockGpu2.device }),
      } as any,
      gl: mockGl2.gl as unknown as WebGL2RenderingContext,
      onFallback: () => {
        runtimeFallbacks += 1;
      },
    });
    assert.equal(b2.backend, 'webgpu');
    mockGpu2.emitUncapturedError(new Error('OOM 1'));
    mockGpu2.emitUncapturedError(new Error('OOM 2'));
    mockGpu2.triggerDeviceLost('after OOM');
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(runtimeFallbacks, 1);
    assert.equal(b2.backend, 'webgl2');
    b2.dispose();
  });

  test('device.lost after dispose does not trigger fallback, and rejecting device.lost marks renderer lost cleanly', async () => {
    let fallbackCalled = false;
    const mockGpu = createMockWebGPUDevice();
    const mockGl = createMockWebGL2Context();
    const b = await createAstroSplatBackend({
      gpu: {
        requestAdapter: async () => ({ requestDevice: async () => mockGpu.device }),
      } as any,
      gl: mockGl.gl as unknown as WebGL2RenderingContext,
      onFallback: () => {
        fallbackCalled = true;
      },
    });
    b.dispose();
    mockGpu.triggerDeviceLost('destroyed after dispose');
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(fallbackCalled, false);
    assert.equal(b.isDisposed(), true);

    const mockGpuReject = createMockWebGPUDevice();
    const renderer = createAstroSplatWebGPURenderer(mockGpuReject.device);
    mockGpuReject.rejectDeviceLost(new Error('lost promise rejected'));
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(renderer.isDeviceLost(), true);
    assert.throws(
      () => renderer.uploadSplats({ count: 0 }),
      /device has been lost/i,
    );
    renderer.dispose();
  });

  test('device.lost fallback survives WebGL2 re-upload failure and still notifies onFallback', async () => {
    const mockGpu = createMockWebGPUDevice();
    const mockGl = createMockWebGL2Context();
    const reasons: string[] = [];
    const b = await createAstroSplatBackend({
      gpu: {
        requestAdapter: async () => ({ requestDevice: async () => mockGpu.device }),
      } as any,
      gl: mockGl.gl as unknown as WebGL2RenderingContext,
      onFallback: (reason: string) => reasons.push(reason),
    });

    // Make WebGL2 bufferData throw only on the splat instance re-upload (after static quad upload during WebGL2 init)
    let bufferDataCalls = 0;
    mockGl.gl.bufferData = () => {
      bufferDataCalls += 1;
      if (bufferDataCalls > 1) {
        throw new Error('GL_OUT_OF_MEMORY');
      }
    };
    const packed = packCgsSplats([{ position: [0, 0, -5], scale: [1, 1, 1], weight: 1 }]);
    b.uploadSplats(packed);

    mockGpu.triggerDeviceLost('GPU hang');
    await new Promise((r) => setTimeout(r, 10));

    assert.equal(b.backend, 'webgl2');
    assert.equal(reasons.length, 1);
    assert.match(reasons[0], /splat re-upload failed: GL_OUT_OF_MEMORY/);
    assert.equal(b.getSplatCount(), 0);
    b.dispose();

    // If WebGL2 renderer creation itself throws during async device.lost, backend must transition to "none" (never stuck at "webgpu")
    const mockGpu2 = createMockWebGPUDevice();
    const mockGl2 = createMockWebGL2Context();
    mockGl2.gl.getShaderParameter = () => false;
    const b2 = await createAstroSplatBackend({
      gpu: {
        requestAdapter: async () => ({ requestDevice: async () => mockGpu2.device }),
      } as any,
      gl: mockGl2.gl as unknown as WebGL2RenderingContext,
    });
    assert.equal(b2.backend, 'webgpu');
    mockGpu2.triggerDeviceLost('GPU reset');
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(b2.backend, 'none');
    assert.equal(b2.isDisposed(), true);
    assert.match(b2.fallbackReason || '', /WebGL2 fallback failed/);
  });

  test('renderer rolls back buffers and listener on partial init failure and completes fault-tolerant dispose()', () => {
    let createBufferCalls = 0;
    const mockPartial = createMockWebGPUDevice();
    const origCreateBuffer = mockPartial.device.createBuffer;
    mockPartial.device.createBuffer = (desc: any) => {
      createBufferCalls += 1;
      if (createBufferCalls === 2) {
        throw new Error('OOM on renderUniformBuffer');
      }
      return origCreateBuffer(desc);
    };

    assert.throws(
      () => createAstroSplatWebGPURenderer(mockPartial.device, null as any),
      /OOM on renderUniformBuffer/,
    );
    assert.equal(mockPartial.allocatedBuffers.size, 1);
    assert.equal(mockPartial.destroyedBuffers.size, 1, 'earlier uniform buffer must be destroyed on init failure');
    assert.equal(mockPartial.getRemovedListenerCount(), 1, 'uncapturederror listener must be removed on init failure');

    // Fault-tolerant dispose(): throwing destroy() / removeEventListener() must not skip remaining cleanup
    const mockFaulty = createMockWebGPUDevice();
    const origRemove = mockFaulty.device.removeEventListener;
    mockFaulty.device.removeEventListener = () => {
      throw new Error('removeEventListener failed');
    };
    const renderer = createAstroSplatWebGPURenderer(mockFaulty.device);
    renderer.uploadSplats({
      count: 2,
      positions: new Float32Array([0, 0, -5, 1, 0, -6]),
      scales: new Float32Array([1, 1, 1, 1, 1, 1]),
      quaternions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1]),
      colors: new Float32Array([1, 1, 1, 1, 1, 1, 1, 1]),
      weights: new Float32Array([1, 2]),
    });
    renderer.render({
      viewMatrix: makeIdentityMat4(),
      projMatrix: makePerspMat4(),
      viewport: [100, 100],
      focal: [50, 50],
      mode: ASTRO_SPLAT_MODE_OPTICALLY_THIN,
      textureView: { label: 'swap' },
    });

    const buffers = Array.from(mockFaulty.allocatedBuffers.values());
    assert.ok(buffers.length >= 3);
    const firstBuf = buffers[0];
    const origDestroy = firstBuf.destroy;
    firstBuf.destroy = () => {
      origDestroy();
      throw new Error('first destroy threw');
    };

    const textures = Array.from(mockFaulty.allocatedTextures.values());
    assert.equal(textures.length, 1);
    const origTexDestroy = textures[0].destroy;
    textures[0].destroy = () => {
      origTexDestroy();
      throw new Error('texture destroy threw');
    };

    renderer.dispose();
    assert.equal(renderer.isDisposed(), true);
    assert.equal(renderer.getStats().activeBufferCount, 0);
    assert.equal(renderer.getStats().activeTextureCount, 0);
    assert.equal(mockFaulty.destroyedBuffers.size, mockFaulty.allocatedBuffers.size);
    assert.equal(mockFaulty.destroyedTextures.size, mockFaulty.allocatedTextures.size);
    mockFaulty.device.removeEventListener = origRemove;
  });

  test('backend.dispose() still unconfigures context and destroys owned device if activeBackend.dispose() throws', async () => {
    let unconfigureCalls = 0;
    let destroyCalls = 0;
    const mockGpu = createMockWebGPUDevice({
      destroy: () => {
        destroyCalls += 1;
      },
    });
    // Verify idempotent backend teardown cleans up context and device even under throwing buffer destroy().
    const canvas = {
      getContext(kind: string) {
        if (kind === 'webgpu') {
          return {
            configure: () => {},
            unconfigure: () => {
              unconfigureCalls += 1;
            },
            getCurrentTexture: () => ({ createView: () => ({}) }),
          };
        }
        return null;
      },
    };
    const b = await createAstroSplatBackend({
      canvas: canvas as unknown as HTMLCanvasElement,
      gpu: {
        requestAdapter: async () => ({ requestDevice: async () => mockGpu.device }),
      } as any,
    });
    const firstBuf = Array.from(mockGpu.allocatedBuffers.values())[0];
    const origDestroy = firstBuf.destroy;
    firstBuf.destroy = () => {
      origDestroy();
      throw new Error('buffer destroy fault');
    };

    b.dispose();
    b.dispose();
    assert.equal(unconfigureCalls, 1);
    assert.equal(destroyCalls, 1);
    assert.equal(b.isDisposed(), true);
  });

  test('allocateSplatBuffers, ensureHdrTexture, and uploadSplats writeBuffer recover cleanly on allocation failure', () => {
    const mock = createMockWebGPUDevice({
      pushErrorScope: () => {},
      popErrorScope: () => {
        throw new Error('sync popErrorScope failure');
      },
    });
    const renderer = createAstroSplatWebGPURenderer(mock.device, {
      mode: ASTRO_SPLAT_MODE_BEER_LAMBERT,
    });

    const origCreateBuffer = mock.device.createBuffer;
    let failOnLabel: string | null = 'astro-3dgs-projected-splats';
    mock.device.createBuffer = (desc: any) => {
      if (desc.label === failOnLabel) {
        throw new Error(`simulated OOM on ${desc.label}`);
      }
      return origCreateBuffer(desc);
    };

    assert.throws(
      () =>
        renderer.uploadSplats({
          count: 4,
          positions: new Float32Array(12),
          scales: new Float32Array(12).fill(1),
          quaternions: new Float32Array(16),
          colors: new Float32Array(16).fill(1),
          weights: new Float32Array(4).fill(1),
        }),
      /simulated OOM on astro-3dgs-projected-splats/,
    );
    assert.equal(renderer.getSplatCount(), 0);
    assert.equal(renderer.getStats().paddedSortCount, 0);
    // Partial raw-splats buffer must have been freed; only the 3 persistent uniform buffers remain
    assert.equal(renderer.getStats().activeBufferCount, 3);

    // Succeed on next upload, then fail writeBuffer -> splatCount must stay 0
    failOnLabel = null;
    mock.device.queue.writeBuffer = () => {
      throw new Error('queue write failed');
    };
    assert.throws(
      () =>
        renderer.uploadSplats({
          count: 2,
          positions: new Float32Array(6),
          scales: new Float32Array(6).fill(1),
          quaternions: new Float32Array(8),
          colors: new Float32Array(8).fill(1),
          weights: new Float32Array(2).fill(1),
        }),
      /queue write failed/,
    );
    assert.equal(renderer.getSplatCount(), 0);

    // Restore writeBuffer and test HDR createTexture failure & non-finite viewport clamping
    mock.device.queue.writeBuffer = () => {};
    renderer.uploadSplats({
      count: 2,
      positions: new Float32Array([0, 0, -5, 1, 0, -6]),
      scales: new Float32Array([1, 1, 1, 1, 1, 1]),
      quaternions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1]),
      colors: new Float32Array([1, 1, 1, 1, 1, 1, 1, 1]),
      weights: new Float32Array([1, 1]),
    });
    const origCreateTexture = mock.device.createTexture;
    mock.device.createTexture = () => {
      throw new Error('texture OOM');
    };
    assert.throws(
      () =>
        renderer.render({
          viewMatrix: makeIdentityMat4(),
          projMatrix: makePerspMat4(),
          viewport: [640, 480],
          focal: [320, 320],
          mode: ASTRO_SPLAT_MODE_OPTICALLY_THIN,
          textureView: { label: 'swap' },
        }),
      /texture OOM/,
    );
    assert.equal(renderer.getStats().activeTextureCount, 0);

    // Non-finite viewport values clamp safely to 1x1 HDR texture
    mock.device.createTexture = origCreateTexture;
    renderer.render({
      viewMatrix: makeIdentityMat4(),
      projMatrix: makePerspMat4(),
      viewport: [Number.NaN, -100],
      focal: [320, 320],
      mode: ASTRO_SPLAT_MODE_OPTICALLY_THIN,
      textureView: { label: 'swap' },
    });
    const hdrTex = Array.from(mock.allocatedTextures.values())[0];
    assert.equal(hdrTex.width, 1);
    assert.equal(hdrTex.height, 1);

    renderer.dispose();
  });

  test('pure helpers and packSplatsToWebGPUStorageBuffer guard NaN, Infinity, negative, empty, and malformed inputs', () => {
    // No infinite loops on Infinity / -Infinity / NaN
    assert.equal(nextPowerOfTwo(Number.NaN), 0);
    assert.equal(nextPowerOfTwo(Number.POSITIVE_INFINITY), 0);
    assert.equal(nextPowerOfTwo(Number.NEGATIVE_INFINITY), 0);
    assert.equal(nextPowerOfTwo(-10), 0);

    const badSched = computeBitonicSortSchedule(Number.POSITIVE_INFINITY, Number.NaN);
    assert.equal(badSched.splatCount, 0);
    assert.equal(badSched.paddedCount, 0);
    assert.equal(badSched.workgroupSize, ASTRO_SPLAT_WORKGROUP_SIZE);
    assert.equal(badSched.passCount, 0);

    assert.equal(computeCalibratedDimmingFactor(Number.POSITIVE_INFINITY, 10), 1.0);
    assert.equal(computeCalibratedDimmingFactor(100, Number.POSITIVE_INFINITY), 1.0);
    assert.equal(computeCalibratedDimmingFactor(100, Number.NaN), 1.0);

    assert.equal(validateWebGPUSplatLimits({}, Number.POSITIVE_INFINITY).ok, false);
    assert.match(validateWebGPUSplatLimits({}, Number.NaN).reason || '', /Invalid WebGPU splatCount/);
    assert.equal(validateWebGPUSplatLimits({}, undefined as any).ok, true);
    assert.equal(validateWebGPUSplatLimits({}, null as any).ok, true);

    for (const emptyInput of [null, undefined, {}, { count: 0 }, { count: -3 }, { count: Number.NaN }, { count: Number.POSITIVE_INFINITY }]) {
      const packed = packSplatsToWebGPUStorageBuffer(emptyInput as any);
      assert.equal(packed.count, 0);
      assert.equal(packed.byteLength, 0);
      assert.equal(packed.totalWeight, 0);
    }

    // Empty / truncated raw binary CGSSPLT1 buffer still throws header error
    assert.throws(() => packSplatsToWebGPUStorageBuffer(new ArrayBuffer(0)), /CGSSPLT1/);
    assert.throws(() => packSplatsToWebGPUStorageBuffer(new Uint8Array(12)), /CGSSPLT1/);

    // NaN positions remain NaN for WGSL culling (never shifted to origin [0,0,0]), and totalWeight ignores NaN/Inf/negative
    const mixed = packSplatsToWebGPUStorageBuffer({
      count: 3,
      positions: new Float32Array([Number.NaN, 1, 2, 3, 4, 5, 6, 7, 8]),
      scales: new Float32Array([1, 1, 1, 1, 1, 1, 1, 1, 1]),
      quaternions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1]),
      colors: new Float32Array([1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1]),
      weights: new Float32Array([Number.NaN, -5, 12.5]),
    });
    assert.equal(mixed.count, 3);
    assert.ok(Number.isNaN(mixed.buffer[0]), 'NaN position must stay NaN so WGSL culls it instead of drawing at origin');
    assert.equal(mixed.totalWeight, 12.5);

    // Tonemap WGSL guards +Inf / NaN HDR texels against (+Inf)/(+Inf) = NaN
    assert.ok(ASTRO_SPLAT_TONEMAP_WGSL.includes('lum > 1e-12 && lum <= 3.4e38'));
    assert.ok(ASTRO_SPLAT_TONEMAP_WGSL.includes('hdr.r >= 0.0 && hdr.r <= 3.4e38'));
  });

  test('render() validates frame object when non-empty and tolerates missing frame when empty', () => {
    const mock = createMockWebGPUDevice();
    const renderer = createAstroSplatWebGPURenderer(mock.device);

    const emptyRes = renderer.render(undefined as any);
    assert.equal(emptyRes.splatCount, 0);

    renderer.uploadSplats({
      count: 1,
      positions: new Float32Array([0, 0, -5]),
      scales: new Float32Array([1, 1, 1]),
      quaternions: new Float32Array([0, 0, 0, 1]),
      colors: new Float32Array([1, 1, 1, 1]),
      weights: new Float32Array([1]),
    });

    assert.throws(() => renderer.render(null as any), /requires a frame object/);
    assert.throws(
      () =>
        renderer.render({
          viewMatrix: new Float32Array(9),
          projMatrix: makePerspMat4(),
          viewport: [100, 100],
          focal: [50, 50],
        }),
      /16-element viewMatrix and projMatrix/,
    );
    assert.throws(
      () =>
        renderer.render({
          viewMatrix: makeIdentityMat4(),
          projMatrix: makePerspMat4(),
          viewport: [100],
          focal: [50, 50],
        }),
      /2-element viewport and focal/,
    );

    renderer.dispose();
  });
});
