import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  WebGpuRaymarchEngine,
  computeCameraBasis,
  createWebGpuOverlayController,
  extractWebGpuCameraState,
  // @ts-expect-error -- plain JS portal module without type declarations
} from '../../../../portals/cgm/js/webgpu_engine.js';

function makeMockGpuEnv(canvas: { width: number; height: number }) {
  const g = globalThis as Record<string, unknown>;
  if (!g.GPUBufferUsage) {
    g.GPUBufferUsage = { MAP_READ: 1, COPY_SRC: 4, COPY_DST: 8, UNIFORM: 64, STORAGE: 128 };
  }
  if (!g.GPUTextureUsage) {
    g.GPUTextureUsage = { COPY_DST: 2, TEXTURE_BINDING: 4, STORAGE_BINDING: 8, RENDER_ATTACHMENT: 16 };
  }
  if (!g.GPUShaderStage) {
    g.GPUShaderStage = { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 };
  }
  if (!g.GPUMapMode) {
    g.GPUMapMode = { READ: 1 };
  }
  const uniformWrites: Array<{ buf: ArrayBuffer; steps: number; width: number; height: number }> = [];
  const createTex = (desc: { size?: number[]; format?: string }) => ({
    size: desc.size,
    format: desc.format,
    createView: () => ({ _view: true }),
    destroy: () => {},
  });
  const device = {
    limits: { maxTextureDimension2D: 8192, maxComputeWorkgroupsPerDimension: 65535 },
    lost: new Promise(() => {}),
    createShaderModule: () => ({}),
    createBindGroupLayout: () => ({}),
    createPipelineLayout: () => ({}),
    createComputePipeline: () => ({ getBindGroupLayout: () => ({}) }),
    createRenderPipeline: () => ({ getBindGroupLayout: () => ({}) }),
    createSampler: () => ({}),
    createTexture: createTex,
    createBuffer: (desc: { size: number }) => ({ size: desc.size, destroy: () => {} }),
    createBindGroup: () => ({}),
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
      finish: () => ({}),
    }),
    queue: {
      writeBuffer: (_buf: unknown, _offset: number, data: ArrayBuffer | ArrayBufferView) => {
        if (data instanceof ArrayBuffer && data.byteLength === 7 * 16) {
          const f32 = new Float32Array(data);
          const u32 = new Uint32Array(data);
          uniformWrites.push({
            buf: data,
            steps: f32[17],
            width: u32[20],
            height: u32[21],
          });
        }
      },
      writeTexture: () => {},
      submit: () => {},
    },
    destroy: () => {},
  };
  const context = {
    configure: () => {},
    getCurrentTexture: () => ({ createView: () => ({}) }),
  };
  const eng = new WebGpuRaymarchEngine(canvas, device, context, 'bgra8unorm', 'MockGPU');
  return { eng, uniformWrites };
}

test('WebGpuRaymarchEngine.render reuses uniform ArrayBuffer and supports non-mutating steps override', () => {
  const canvas = { width: 640, height: 480 };
  const { eng, uniformWrites } = makeMockGpuEnv(canvas);
  eng.rayBindGroup = {};
  eng.blitBindGroup = {};

  assert.equal(eng.tfParams.steps, 112);
  assert.equal(eng.render({ cameraPos: [0, 0, 2.5], cameraTarget: [0, 0, 0], fovDeg: 38 }, { steps: 62 }), true);
  assert.equal(eng.render({ cameraPos: [0.5, 0, 2.5], cameraTarget: [0, 0, 0], fovDeg: 38 }), true);

  assert.equal(uniformWrites.length, 2);
  assert.equal(uniformWrites[0].buf, uniformWrites[1].buf, 'uniform ArrayBuffer must be reused across frames');
  assert.equal(uniformWrites[0].steps, 62, 'interactive render must apply step override');
  assert.equal(uniformWrites[1].steps, 112, 'subsequent full render must use untouched tfParams.steps');
  assert.equal(eng.tfParams.steps, 112, 'tfParams.steps must not be mutated by interactive override');
});

test('computeCameraBasis and extractWebGpuCameraState reuse scratch output objects with zero allocation', () => {
  const basisScratch = { fwd: [0, 0, 0], right: [0, 0, 0], up: [0, 0, 0] };
  const resBasis = computeCameraBasis([0, 0, 3], [0, 0, 0], [0, 1, 0], basisScratch);
  assert.equal(resBasis, basisScratch);
  assert.deepEqual(basisScratch.fwd.map((v) => v + 0), [0, 0, -1]);
  assert.deepEqual(basisScratch.right.map((v) => v + 0), [1, 0, 0]);
  assert.deepEqual(basisScratch.up.map((v) => v + 0), [0, 1, 0]);

  const camScratch = { cameraPos: [0, 0, 0], cameraTarget: [0, 0, 0], cameraUp: [0, 0, 0], fovDeg: 0 };
  const viewer = {
    camera: { position: { x: 200, y: 0, z: 400 }, up: { x: 0, y: 1, z: 0 }, fov: 42 },
    controls: { target: { x: 0, y: 100, z: 0 } },
  };
  const resCam = extractWebGpuCameraState(viewer, 200, camScratch);
  assert.equal(resCam, camScratch);
  assert.deepEqual(camScratch, {
    cameraPos: [1, 0, 2],
    cameraTarget: [0, 0.5, 0],
    cameraUp: [0, 1, 0],
    fovDeg: 42,
  });
});

test('WebGPU overlay controller applies drag LOD, skips per-frame host layout reads, and settles at full resolution', async () => {
  let layoutReads = 0;
  const host = {
    _w: 500,
    _h: 400,
    get clientWidth() {
      layoutReads++;
      return this._w;
    },
    get clientHeight() {
      layoutReads++;
      return this._h;
    },
    children: [] as unknown[],
    appendChild(el: unknown) {
      this.children.push(el);
      return el;
    },
  };

  const listeners = new Map<string, Set<() => void>>();
  const controls = {
    addEventListener(ev: string, fn: () => void) {
      if (!listeners.has(ev)) listeners.set(ev, new Set());
      listeners.get(ev)!.add(fn);
    },
    removeEventListener(ev: string, fn: () => void) {
      listeners.get(ev)?.delete(fn);
    },
    emit(ev: string) {
      for (const fn of listeners.get(ev) || []) fn();
    },
  };

  const rafQueue: Array<() => void> = [];
  const timers = new Map<number, () => void>();
  let nextTimerId = 1;
  const renderEvents: Array<{ interactive: boolean }> = [];
  let writesRef: Array<{ buf: ArrayBuffer; steps: number; width: number; height: number }> = [];

  const ctrl = createWebGpuOverlayController({
    getStageHost: () => host,
    getControls: () => controls,
    getCameraState: () => ({ cameraPos: [0, 0.5, 2.5], cameraTarget: [0, 0, 0], fovDeg: 38 }),
    getDevicePixelRatio: () => 1.5,
    dragScale: 0.6,
    dragStepRatio: 0.55,
    settleDelayMs: 150,
    createCanvas: () => ({ width: 0, height: 0, remove: () => {} }),
    createEngine: async (canvas: { width: number; height: number }) => {
      const { eng, uniformWrites } = makeMockGpuEnv(canvas);
      eng.rayBindGroup = {};
      eng.blitBindGroup = {};
      writesRef = uniformWrites;
      return eng;
    },
    onRender: (_ms: number, meta: { interactive: boolean }) => {
      renderEvents.push(meta);
    },
    requestFrame: (cb: () => void) => {
      rafQueue.push(cb);
      return rafQueue.length;
    },
    cancelFrame: () => {},
    setTimer: (cb: () => void) => {
      const id = nextTimerId++;
      timers.set(id, cb);
      return id;
    },
    clearTimer: (id: number) => {
      timers.delete(id);
    },
    ResizeObserverCtor: null,
  });

  assert.equal(await ctrl.enable(), true);
  assert.equal(writesRef.length, 1);
  assert.equal(writesRef[0].width, 750);
  assert.equal(writesRef[0].height, 600);
  assert.equal(writesRef[0].steps, 112);
  assert.equal(renderEvents.length, 1);
  assert.equal(renderEvents[0].interactive, false);

  const readsAfterEnable = layoutReads;

  // Trigger camera drag change -> interactive LOD without reading host layout
  controls.emit('change');
  assert.equal(ctrl.isInteractive(), true);
  while (rafQueue.length) rafQueue.shift()!();

  assert.equal(layoutReads, readsAfterEnable, 'drag frames must not read host.clientWidth/clientHeight');
  assert.equal(writesRef.length, 2);
  assert.equal(writesRef[1].width, 450, 'drag frame must render at 0.6x width');
  assert.equal(writesRef[1].height, 360, 'drag frame must render at 0.6x height');
  assert.equal(writesRef[1].steps, 62, 'drag frame must use reduced raymarch step count');
  assert.equal(renderEvents[1].interactive, true);

  // Fire settle timer -> full-res settle pass
  assert.equal(timers.size, 1, 'debounced settle timer must be scheduled');
  for (const [id, cb] of [...timers.entries()]) {
    timers.delete(id);
    cb();
  }
  assert.equal(ctrl.isInteractive(), false);
  while (rafQueue.length) rafQueue.shift()!();

  assert.equal(layoutReads, readsAfterEnable, 'settle pass must use cached dimensions without layout reads');
  assert.equal(writesRef.length, 3);
  assert.equal(writesRef[2].width, 750);
  assert.equal(writesRef[2].height, 600);
  assert.equal(writesRef[2].steps, 112);
  assert.equal(renderEvents[2].interactive, false);

  ctrl.dispose();
});

test('3D portal source invariants: no idle telemetry rAF, no hot-loop allocations, dirty GPU uploads, pooled workers, Transferables', () => {
  const repoRoot = resolve(process.cwd(), '..');

  // 1. unified3d/index.html invariants
  const unified = readFileSync(resolve(repoRoot, 'portals/unified3d/index.html'), 'utf8');
  assert.doesNotMatch(unified, /function\s+stepTelemetryLoop\s*\(/, 'unconditional 60fps stepTelemetryLoop must be removed');
  assert.match(unified, /function\s+recordTelemetryFrame\s*\(/, 'telemetry must be event-driven via recordTelemetryFrame');
  assert.match(unified, /v\.hooks\.onDraw\s*=/, 'viewer.hooks.onDraw must feed telemetry');
  assert.match(unified, /function\s+getCachedOverlayLayout\s*\(/, 'overlay layout rects must be cached');
  assert.match(unified, /function\s+buildPartTypeCamSig\s*\(/, '2D partType overlay must skip redraws when camera is unchanged');
  assert.match(unified, /if\s*\(dirty\)\s*focusAttr\.needsUpdate\s*=\s*true/, 'syncDopplerBeadFocus must dirty-check before GPU upload');
  assert.match(unified, /_parcelLastBeaconX/, 'syncParcelWebGL must dirty-check beacon position before GPU upload');

  // 2. viewer3d.js across all 4 portals
  for (const portal of ['cgm', 'icm', 'igm', 'ism']) {
    const src = readFileSync(resolve(repoRoot, `portals/${portal}/js/viewer3d.js`), 'utf8');
    assert.doesNotMatch(src, /\.\.\.\[0,\s*1\]\.map\(/, `${portal}/viewer3d.js draw() must not allocate [0,1].map(...)`);
    assert.doesNotMatch(src, /const\s+vd\s*=\s*controls\.target\.clone\(\)\.sub\(c\)/, `${portal}/viewer3d.js draw() must reuse scratch Vector3`);
    assert.doesNotMatch(src, /function\s+selUniforms\(\)\s*\{\s*const\s+v\s*=\s*new\s+T\.Vector2\(\)/, `${portal}/viewer3d.js selUniforms() must reuse scratch Vector2`);
    assert.match(src, /_spinOff\.subVectors\(camera\.position,\s*controls\.target\)/, `${portal}/viewer3d.js spinTick() must reuse scratch Vector3`);
    assert.doesNotMatch(src, /smoothAsync\(q0\.slice\(\)/, `${portal}/viewer3d.js must not slice() full volume before smoothAsync`);
    assert.match(src, /err\?\.q\?\.byteLength.*q0\.byteLength.*throw err/, `${portal}/viewer3d.js must not upload detached q0 buffer on smooth worker crash`);
    assert.match(src, /viewer\.hooks\?\.onDraw/, `${portal}/viewer3d.js draw() must invoke viewer.hooks.onDraw`);
  }

  // 3. cgm/viewer3d.js syncMacro reuses macTex in-place and avoids array spread
  const cgmViewer = readFileSync(resolve(repoRoot, 'portals/cgm/js/viewer3d.js'), 'utf8');
  assert.doesNotMatch(cgmViewer, /\[\.\.\.SLOT\.gas,\s*\.\.\.SLOT\.stars\]\.map\(/, 'syncMacro must not allocate arrays per render');
  assert.match(cgmViewer, /macTex\.image\.data\.set\(packed\)/, 'syncMacro must update macTex in-place when M is unchanged');

  // 4. liquidbg.js in cgm & shared
  for (const dir of ['cgm', 'shared']) {
    const bg = readFileSync(resolve(repoRoot, `portals/${dir}/js/liquidbg.js`), 'utf8');
    assert.doesNotMatch(bg, /\[\.\.\.iv\]\.sort\(/, `${dir}/liquidbg.js must not clone+sort on every rAF tick`);
    assert.match(bg, /new\s+Float64Array\(40\)/, `${dir}/liquidbg.js must use fixed Float64Array(40) ring buffer`);
    assert.match(bg, /IDLE_MS/, `${dir}/liquidbg.js must pause animated loop after idle timeout`);
    assert.match(bg, /"visibilitychange",[^\n]*S\.paused\.delete\("idle"\);\s*\}\s*kick\(\)/, `${dir}/liquidbg.js must always call kick() on visibilitychange return`);
  }

  // 5. app.js across all 4 portals uses Transferables for FIT.worker.postMessage
  for (const portal of ['cgm', 'icm', 'igm', 'ism']) {
    const app = readFileSync(resolve(repoRoot, `portals/${portal}/js/app.js`), 'utf8');
    assert.match(app, /function\s+buildFitWorkerPayload\s*\(/, `${portal}/app.js must build Transferable payload for fit worker`);
    assert.match(app, /FIT\.worker\.postMessage\(\{type:\s*"fit",[^}]+\},\s*transfer\)/, `${portal}/app.js must pass Transferables to FIT.worker.postMessage`);
    const src = app.match(/function buildFitWorkerPayload\(req\) \{[\s\S]*?\n\}/)![0];
    const { wireReq } = new Function(`${src}; return buildFitWorkerPayload;`)()({ data: { v: new Float64Array(2), flux: new Float64Array(2), sigma: 0.05 } });
    assert.equal(wireReq.data.sigma, 0.05, `${portal}: sigma is one number; copied as an array it is empty and every fit fails`);
  }

  // 6. shared/js/vizload.js uses pooled decode workers
  const icmVizload = readFileSync(resolve(repoRoot, 'portals/shared/js/vizload.js'), 'utf8');
  assert.match(icmVizload, /const\s+dPool\s*=\s*\[\]/, 'shared/js/vizload.js must use 2-worker dPool');
  assert.match(icmVizload, /dPool\[\(id\s*-\s*1\)\s*%\s*dPool\.length\]/, 'shared/js/vizload.js must dispatch 2nd job to 2nd worker immediately');
  assert.doesNotMatch(icmVizload, /w\.terminate\(\)/, 'shared/js/vizload.js must not terminate decode worker after every cube');
});
