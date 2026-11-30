import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  WebGpuRaymarchEngine,
  computeWebGpuCanvasDimensions,
  createWebGpuOverlayController,
  extractWebGpuCameraState,
  // @ts-expect-error -- plain JS portal module without type declarations
} from '../../../../portals/cgm/js/webgpu_engine.js';

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (err: unknown) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeMockHost(clientWidth = 800, clientHeight = 600) {
  const children: Array<{ id: string; width: number; height: number; hidden: boolean; removed: boolean; remove: () => void }> = [];
  return {
    clientWidth,
    clientHeight,
    children,
    appendChild(el: { id: string; width: number; height: number; hidden: boolean; removed: boolean; remove: () => void }) {
      el.removed = false;
      children.push(el);
      return el;
    },
  };
}

function makeMockCanvas(host: ReturnType<typeof makeMockHost>) {
  const el = {
    id: 'v3d-webgpu-canvas',
    width: 0,
    height: 0,
    hidden: false,
    removed: false,
    remove() {
      el.removed = true;
      const idx = host.children.indexOf(el);
      if (idx >= 0) host.children.splice(idx, 1);
    },
  };
  return el;
}

function makeMockControls() {
  const listeners = new Map<string, Set<() => void>>();
  return {
    addEventListener(type: string, fn: () => void) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(fn);
    },
    removeEventListener(type: string, fn: () => void) {
      listeners.get(type)?.delete(fn);
    },
    emit(type: string) {
      for (const fn of Array.from(listeners.get(type) ?? [])) {
        fn();
      }
    },
    listenerCount(type: string) {
      return listeners.get(type)?.size ?? 0;
    },
  };
}

function makeManualRaf() {
  let nextId = 1;
  const queue = new Map<number, () => void>();
  return {
    requestFrame(cb: () => void) {
      const id = nextId++;
      queue.set(id, cb);
      return id;
    },
    cancelFrame(id: number) {
      queue.delete(id);
    },
    flushAll() {
      const entries = Array.from(queue.entries());
      queue.clear();
      for (const [, cb] of entries) cb();
    },
    pendingCount() {
      return queue.size;
    },
  };
}

function makeMockWebGpuDeviceEnv(canvas: { width: number; height: number }) {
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

  const lostDeferred = createDeferred<{ reason: string; message: string }>();
  let buffersCreated = 0;
  let buffersDestroyed = 0;
  let texturesCreated = 0;
  let texturesDestroyed = 0;
  let deviceDestroyed = 0;
  let contextUnconfigured = 0;

  const device = {
    limits: { maxTextureDimension2D: 4096, maxTextureDimension3D: 256 },
    lost: lostDeferred.promise,
    createBuffer(desc: { size: number }) {
      buffersCreated++;
      let alive = true;
      const backing = new ArrayBuffer(desc.size);
      return {
        mapAsync: async () => {},
        getMappedRange: () => backing,
        unmap: () => {},
        destroy() {
          if (alive) {
            alive = false;
            buffersDestroyed++;
          }
        },
      };
    },
    createTexture(desc: { size: number[] }) {
      texturesCreated++;
      let alive = true;
      return {
        size: desc.size,
        createView: () => ({}),
        destroy() {
          if (alive) {
            alive = false;
            texturesDestroyed++;
          }
        },
      };
    },
    createSampler: () => ({}),
    createShaderModule: () => ({}),
    createComputePipeline: () => ({ getBindGroupLayout: () => ({}) }),
    createRenderPipeline: () => ({ getBindGroupLayout: () => ({}) }),
    createBindGroup: () => ({}),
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
      copyBufferToBuffer() {},
      finish: () => ({}),
    }),
    queue: {
      writeBuffer() {},
      writeTexture() {},
      submit() {},
    },
    destroy() {
      deviceDestroyed++;
      lostDeferred.resolve({ reason: 'destroyed', message: 'destroyed' });
    },
  };

  const context = {
    getCurrentTexture: () => ({ createView: () => ({}) }),
    unconfigure() {
      contextUnconfigured++;
    },
  };

  return {
    canvas,
    device,
    context,
    triggerDeviceLost(reason = 'unknown', message = 'GPU reset') {
      lostDeferred.resolve({ reason, message });
    },
    stats() {
      return {
        buffersCreated,
        buffersDestroyed,
        texturesCreated,
        texturesDestroyed,
        deviceDestroyed,
        contextUnconfigured,
      };
    },
  };
}

test('computeWebGpuCanvasDimensions respects DPR and clamps to [1, 2] and maxDim', () => {
  assert.deepEqual(
    computeWebGpuCanvasDimensions({ clientWidth: 800, clientHeight: 600 }, 1),
    { width: 800, height: 600, dpr: 1 },
  );
  assert.deepEqual(
    computeWebGpuCanvasDimensions({ clientWidth: 800, clientHeight: 600 }, 2),
    { width: 1600, height: 1200, dpr: 2 },
  );
  assert.deepEqual(
    computeWebGpuCanvasDimensions({ clientWidth: 800, clientHeight: 600 }, 3.5),
    { width: 1600, height: 1200, dpr: 2 },
  );
  assert.deepEqual(
    computeWebGpuCanvasDimensions({ clientWidth: 3000, clientHeight: 2000 }, 2, 4096),
    { width: 4096, height: 4000, dpr: 2 },
  );
});

test('async double-click race destroys superseded GPUDevice/buffers/textures cleanly', async () => {
  const host = makeMockHost(900, 500);
  const controls = makeMockControls();
  const raf = makeManualRaf();
  const createDeferreds: Array<Deferred<unknown>> = [];
  const envs: Array<ReturnType<typeof makeMockWebGpuDeviceEnv>> = [];
  const modes: string[] = [];

  const ctrl = createWebGpuOverlayController({
    getStageHost: () => host,
    getControls: () => controls,
    getCameraState: () => ({ cameraPos: [0, 0.5, 2.5], cameraTarget: [0, 0, 0], fovDeg: 38 }),
    getDevicePixelRatio: () => 2,
    createCanvas: () => makeMockCanvas(host),
    createEngine: (canvas: { width: number; height: number }, opts: { onDeviceLost?: (info: unknown) => void }) => {
      const d = createDeferred<unknown>();
      createDeferreds.push(d);
      const env = makeMockWebGpuDeviceEnv(canvas);
      envs.push(env);
      return d.promise.then(() => new WebGpuRaymarchEngine(canvas, env.device, env.context, 'bgra8unorm', 'MockGPU', opts));
    },
    seedVolume: async (eng: { uploadVolume: (d: Uint8Array, nx: number, ny: number, nz: number) => Promise<Uint32Array> }) =>
      eng.uploadVolume(new Uint8Array(64), 4, 4, 4),
    onModeChange: (m: string) => modes.push(m),
    requestFrame: raf.requestFrame,
    cancelFrame: raf.cancelFrame,
    ResizeObserverCtor: null,
  });

  // Two rapid concurrent clicks on "WebGPU Compute"
  const p1 = ctrl.enable();
  const p2 = ctrl.enable();
  assert.equal(createDeferreds.length, 2);

  // Resolve the superseded first init first
  createDeferreds[0].resolve(null);
  assert.equal(await p1, false);

  const stats0 = envs[0].stats();
  assert.equal(stats0.deviceDestroyed, 1, 'superseded GPUDevice must be destroyed immediately');
  assert.equal(stats0.buffersDestroyed, stats0.buffersCreated, 'all superseded GPUBuffers must be destroyed');
  assert.equal(stats0.texturesDestroyed, stats0.texturesCreated, 'all superseded GPUTextures must be destroyed');
  assert.equal(stats0.contextUnconfigured, 1, 'superseded canvas context must be unconfigured');

  // Resolve the second (winning) init
  createDeferreds[1].resolve(null);
  assert.equal(await p2, true);
  assert.equal(ctrl.getMode(), 'webgpu');
  assert.equal(host.children.length, 1, 'only one WebGPU overlay canvas should remain attached');
  assert.equal(host.children[0].width, 1800, 'canvas width should be DPR-scaled (900 * 2)');
  assert.equal(host.children[0].height, 1000, 'canvas height should be DPR-scaled (500 * 2)');
  assert.deepEqual(modes, ['webgpu']);

  // Stage teardown destroys the active engine cleanly
  ctrl.dispose();
  const stats1 = envs[1].stats();
  assert.equal(stats1.deviceDestroyed, 1);
  assert.equal(stats1.buffersDestroyed, stats1.buffersCreated);
  assert.equal(stats1.texturesDestroyed, stats1.texturesCreated);
  assert.equal(host.children.length, 0);
  assert.equal(controls.listenerCount('change'), 0);
});

test('disable during in-flight create or uploadVolume destroys engine and stays on WebGL2', async () => {
  const host = makeMockHost(640, 480);
  const controls = makeMockControls();
  const createDef = createDeferred<null>();
  const uploadDef = createDeferred<Uint32Array>();
  const envBox: { current: ReturnType<typeof makeMockWebGpuDeviceEnv> | null } = { current: null };
  const modes: string[] = [];

  const ctrl = createWebGpuOverlayController({
    getStageHost: () => host,
    getControls: () => controls,
    getCameraState: () => ({ cameraPos: [0, 0.5, 2.5], cameraTarget: [0, 0, 0], fovDeg: 38 }),
    createCanvas: () => makeMockCanvas(host),
    createEngine: async (canvas: { width: number; height: number }, opts: { onDeviceLost?: (info: unknown) => void }) => {
      await createDef.promise;
      envBox.current = makeMockWebGpuDeviceEnv(canvas);
      return new WebGpuRaymarchEngine(canvas, envBox.current.device, envBox.current.context, 'bgra8unorm', 'MockGPU', opts);
    },
    seedVolume: async () => uploadDef.promise,
    onModeChange: (m: string) => modes.push(m),
    ResizeObserverCtor: null,
  });

  const enablePromise = ctrl.enable();
  createDef.resolve(null);
  // Wait a microtask so createEngine resolves and seedVolume is awaiting
  await Promise.resolve();
  await Promise.resolve();

  // User clicks "WebGL2" while uploadVolume is still in flight
  ctrl.disable();
  uploadDef.resolve(new Uint32Array(64));

  assert.equal(await enablePromise, false);
  assert.equal(ctrl.getMode(), 'webgl2');
  assert.equal(ctrl.getEngine(), null);
  assert.equal(host.children.length, 0);
  assert.ok(envBox.current !== null);
  assert.equal(envBox.current.stats().deviceDestroyed, 1);
  assert.equal(modes[modes.length - 1], 'webgl2');
});

test('device.lost triggers clean WebGL2 fallback and intentional destroy does not double-fire onDeviceLost', async () => {
  const host = makeMockHost(640, 480);
  const controls = makeMockControls();
  let envRef: ReturnType<typeof makeMockWebGpuDeviceEnv> | null = null;
  let lostCount = 0;

  const ctrl = createWebGpuOverlayController({
    getStageHost: () => host,
    getControls: () => controls,
    getCameraState: () => ({ cameraPos: [0, 0.5, 2.5], cameraTarget: [0, 0, 0], fovDeg: 38 }),
    createCanvas: () => makeMockCanvas(host),
    createEngine: async (canvas: { width: number; height: number }, opts: { onDeviceLost?: (info: unknown) => void }) => {
      envRef = makeMockWebGpuDeviceEnv(canvas);
      return new WebGpuRaymarchEngine(canvas, envRef.device, envRef.context, 'bgra8unorm', 'MockGPU', opts);
    },
    onDeviceLost: () => {
      lostCount++;
    },
    ResizeObserverCtor: null,
  });

  assert.equal(await ctrl.enable(), true);
  assert.equal(ctrl.getMode(), 'webgpu');
  assert.equal(controls.listenerCount('change'), 1);

  // Simulate unexpected GPU device reset
  envRef!.triggerDeviceLost('unknown', 'simulated GPU TDR');
  await Promise.resolve();
  await Promise.resolve();

  assert.equal(lostCount, 1, 'onDeviceLost should fire once on unexpected device loss');
  assert.equal(ctrl.getMode(), 'webgl2', 'controller must fall back cleanly to WebGL2');
  assert.equal(ctrl.getEngine(), null);
  assert.equal(host.children.length, 0);
  assert.equal(controls.listenerCount('change'), 0);

  // Re-enable and intentionally disable: onDeviceLost must NOT fire again
  assert.equal(await ctrl.enable(), true);
  ctrl.disable();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(lostCount, 1, 'intentional disable/destroy must not trigger onDeviceLost');
});

test('camera orbit/pan/zoom re-renders via RAF throttle and ResizeObserver updates DPR canvas & HDR target', async () => {
  const host = makeMockHost(500, 400);
  const controls = makeMockControls();
  const raf = makeManualRaf();
  let dpr = 1.5;
  let camX = 0;
  const renderedCameras: Array<{ posX: number; width: number; height: number }> = [];
  const roBox: { cb: (() => void) | null } = { cb: null };
  let roDisconnected = false;

  class MockResizeObserver {
    constructor(cb: () => void) {
      roBox.cb = cb;
    }
    observe() {}
    disconnect() {
      roDisconnected = true;
    }
  }

  let envRef: ReturnType<typeof makeMockWebGpuDeviceEnv> | null = null;
  const ctrl = createWebGpuOverlayController({
    getStageHost: () => host,
    getControls: () => controls,
    getCameraState: () => ({ cameraPos: [camX, 0.5, 2.5], cameraTarget: [0, 0, 0], fovDeg: 38 }),
    getDevicePixelRatio: () => dpr,
    createCanvas: () => makeMockCanvas(host),
    createEngine: async (canvas: { width: number; height: number }, opts: { onDeviceLost?: (info: unknown) => void }) => {
      envRef = makeMockWebGpuDeviceEnv(canvas);
      const eng = new WebGpuRaymarchEngine(canvas, envRef.device, envRef.context, 'bgra8unorm', 'MockGPU', opts);
      const origRender = eng.render.bind(eng);
      eng.render = (cam: { cameraPos: number[] }) => {
        const ok = origRender(cam);
        renderedCameras.push({ posX: cam.cameraPos[0], width: eng.width, height: eng.height });
        return ok;
      };
      return eng;
    },
    requestFrame: raf.requestFrame,
    cancelFrame: raf.cancelFrame,
    ResizeObserverCtor: MockResizeObserver as unknown as typeof ResizeObserver,
  });

  assert.equal(await ctrl.enable(), true);
  assert.equal(renderedCameras.length, 1);
  assert.deepEqual(renderedCameras[0], { posX: 0, width: 750, height: 600 });

  // Multiple rapid orbit events within a single frame coalesce into one RAF render
  camX = 0.4;
  controls.emit('change');
  camX = 0.8;
  controls.emit('change');
  camX = 1.25;
  controls.emit('change');
  assert.equal(raf.pendingCount(), 1, 'camera change events should coalesce into a single RAF');
  raf.flushAll();
  assert.equal(renderedCameras.length, 2);
  assert.equal(renderedCameras[1].posX, 1.25, 'WebGPU overlay must render latest orbited camera pose');

  // Resize host + change DPR via ResizeObserver
  host.clientWidth = 1000;
  host.clientHeight = 700;
  dpr = 2;
  assert.ok(roBox.cb !== null, 'ResizeObserver should be attached while WebGPU is active');
  roBox.cb();
  raf.flushAll();
  assert.equal(renderedCameras.length, 3);
  assert.deepEqual(renderedCameras[2], { posX: 1.25, width: 2000, height: 1400 });

  // Disabling detaches ResizeObserver and camera listener
  ctrl.disable();
  assert.equal(roDisconnected, true);
  assert.equal(controls.listenerCount('change'), 0);
  camX = 2.0;
  controls.emit('change');
  assert.equal(raf.pendingCount(), 0);
});

test('extractWebGpuCameraState preserves valid zero components (up.y === 0, position.z === 0)', () => {
  // Face-on preset looking along +Y with up = [0, 0, -1] and position.z === 0
  const faceOnViewer = {
    camera: {
      position: { x: 0, y: 540, z: 0 },
      up: { x: 0, y: 0, z: -1 },
      fov: 42,
    },
    controls: {
      target: { x: 0, y: 0, z: 0 },
    },
  };
  assert.deepEqual(extractWebGpuCameraState(faceOnViewer, 200), {
    cameraPos: [0, 2.7, 0],
    cameraTarget: [0, 0, 0],
    cameraUp: [0, 0, -1],
    fovDeg: 42,
  });

  // Side-on orbit crossing z = 0 with up = [1, 0, 0]
  const sideOnViewer = {
    camera: {
      position: { x: 400, y: 0, z: 0 },
      up: { x: 1, y: 0, z: 0 },
      fov: 38,
    },
    controls: {
      target: { x: 100, y: 0, z: 0 },
    },
  };
  assert.deepEqual(extractWebGpuCameraState(sideOnViewer, 200), {
    cameraPos: [2, 0, 0],
    cameraTarget: [0.5, 0, 0],
    cameraUp: [1, 0, 0],
    fovDeg: 38,
  });

  // Non-finite or missing values still fall back to safe defaults
  const malformedViewer = {
    camera: {
      position: { x: NaN, y: undefined, z: null },
      up: { x: undefined, y: NaN, z: Infinity },
      fov: NaN,
    },
    controls: {
      target: { x: NaN, y: null, z: undefined },
    },
  };
  assert.deepEqual(extractWebGpuCameraState(malformedViewer, 200), {
    cameraPos: [0, 0, 2.7],
    cameraTarget: [0, 0, 0],
    cameraUp: [0, 1, 0],
    fovDeg: 38,
  });
});

test('portals/unified3d/index.html wires WebGPU lifecycle, teardown, resize, and camera hooks', () => {
  const htmlPath = resolve(process.cwd(), '../portals/unified3d/index.html');
  const html = readFileSync(htmlPath, 'utf8');
  assert.match(html, /createWebGpuOverlayController/, 'unified3d must import and use createWebGpuOverlayController');
  assert.match(html, /extractWebGpuCameraState/, 'unified3d must use extractWebGpuCameraState for zero-safe camera state');
  assert.doesNotMatch(html, /Number\(up\.y\)\s*\|\|/, 'unified3d must not coerce camera.up.y === 0 via ||');
  assert.doesNotMatch(html, /Number\(cam\.position\.z\)\s*\|\|/, 'unified3d must not coerce cam.position.z === 0 via ||');
  assert.match(html, /disposeWebGpuHook\?\.\(\)/, 'disposeStage() must invoke disposeWebGpuHook');
  assert.match(html, /resizeWebGpuOverlayHook\?\.\(\)/, 'window resize handler must invoke resizeWebGpuOverlayHook');
  assert.match(html, /attachWebGpuViewerHook\?\.\(v\)/, 'viewer mount must attach WebGPU controls hook');
});
