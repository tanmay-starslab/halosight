import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, test } from 'node:test';
import { pathToFileURL } from 'node:url';

// @ts-expect-error -- plain JS portal modules without type declarations
import { MOVING_LADDER, pickMovingRung, createMovingGovernor, createAdaptiveQualityController } from '../../../portals/shared/js/adaptiveQuality.js';
// @ts-expect-error -- plain JS portal modules without type declarations
import { createWebGpuOverlayController } from '../../../portals/cgm/js/webgpu_engine.js';
// @ts-expect-error -- plain JS portal modules without type declarations
import { createAstroSplatStageController } from '../../../portals/shared/js/astroSplatStageController.js';
// @ts-expect-error -- plain JS portal modules without type declarations
import { LADDER as STAGE_LADDER, RUNGS as STAGE_RUNGS, rungOf, rungName, rungIndex, createGovernor as createStageGovernor } from '../../../portals/learn/how-a-spectrum-is-made/js/stage/governor.js';
// @ts-expect-error -- plain JS portal modules without type declarations
import { SOFTWARE_RE, classify as classifyGl } from '../../../portals/learn/how-a-spectrum-is-made/js/stage/glcheck.js';

const REPO_ROOT = resolve(process.cwd(), '..');

describe('Portal adaptive quality, moving governor, WebGPU/splat controllers, and tier/stage governors', () => {
  test('viewer3d pickMovingRung and createMovingGovernor enforce hysteresis and adaptive targetMs/max bounds', () => {
    for (const portal of ['cgm', 'icm', 'igm', 'ism']) {
      const src = readFileSync(resolve(REPO_ROOT, `portals/${portal}/js/viewer3d.js`), 'utf8');
      assert.match(src, /MOVING_LADDER,\s*pickMovingRung,\s*createMovingGovernor/);
      assert.match(src, /createAdaptiveQualityController/);
    }
    assert.equal(MOVING_LADDER.length, 5);
    assert.equal(pickMovingRung(5, { lowTier: true }), 0);
    assert.equal(pickMovingRung(6, { fs: false }), 4);
    assert.equal(pickMovingRung(10, { fs: false }), 3);
    assert.equal(pickMovingRung(18, { fs: false }), 2);
    assert.equal(pickMovingRung(28, { fs: false }), 1);
    assert.equal(pickMovingRung(45, { fs: false }), 0);
    // Fullscreen applies 1.35x frame time penalty
    assert.equal(pickMovingRung(6, { fs: true }), 3);

    const gov = createMovingGovernor({ start: 3, targetMs: 16.7, slowN: 4, fastN: 40 });
    assert.equal(gov.index, 3);

    // Frames > 250ms are ignored
    gov.push(400);
    gov.push(400);
    gov.push(400);
    gov.push(400);
    assert.equal(gov.index, 3);

    // 4 consecutive slow frames drop one rung
    for (let i = 0; i < 4; i++) gov.push(28);
    assert.equal(gov.index, 2);
    assert.equal(gov.state().drops, 1);

    // Configuring adaptiveTargetFps=30 (targetMs=33.33, max=2) prevents 33ms spin ticks from dropping to 24fps-lite
    gov.configure({ targetMs: 1000 / 30, max: 2 });
    for (let i = 0; i < 20; i++) gov.push(33.3);
    assert.equal(gov.index, 2);

    // 40 consecutive fast frames cannot climb past configured max=2
    for (let i = 0; i < 45; i++) gov.push(5);
    assert.equal(gov.index, 2);

    // Restoring 60fps target allows climbing back to 60fps-crisp
    gov.configure({ targetMs: 1000 / 60, max: 4 });
    for (let i = 0; i < 40; i++) gov.push(5);
    assert.equal(gov.index, 3);
    for (let i = 0; i < 40; i++) gov.push(5);
    assert.equal(gov.index, 4);
    assert.ok(gov.state().raises >= 2);
  });

  test('createAdaptiveQualityController paces spinTick, preserves calibration exactPR, clamps studioQualitySpv, and defers movie directives', () => {
    const ctl = createAdaptiveQualityController({ baseMaxRung: 4 });

    // Default 60fps full stage spin has minDt = 0; thumbnail keeps 12fps pacing
    assert.equal(ctl.computeSpinMinDt(false, 12), 0);
    assert.ok(Math.abs(ctl.computeSpinMinDt(true, 12) - (1000 / 12 - 2)) < 1e-6);

    // Desktop 60fps allows studioQualitySpv ultra (2.2) for static exact frames while capping interactive moveSpv
    ctl.applyDirective({
      deviceTier: 'webgl2-desktop',
      backend: 'webgl2',
      targetFps: 60,
      dprScale: 1.5,
      interactiveDprScale: 1.05,
      raymarchSteps: 96,
      interactiveRaymarchSteps: 53,
    });
    const desktopUltra = ctl.computeEffectiveSpv({
      baseExactSpv: 1.0,
      movingSpv: 1.0,
      studioQualitySpv: 2.2,
    });
    assert.equal(desktopUltra.exactSpv, 2.2);
    assert.ok(Math.abs(desktopUltra.moveSpv - 53 / 96) < 1e-6);

    // Calibration reduced exactPR to 1.1; subsequent directive with dprScale 1.5 must preserve 1.1
    ctl.recordCalibrationExactPR(1.1);
    assert.equal(ctl.resolveExactPR(1.5), 1.1);
    // If directive clamps DPR tighter (0.9), tighter cap wins
    assert.equal(ctl.resolveExactPR(0.9), 0.9);

    // Capped / low-power tier paces spinTick and clamps studioQualitySpv ultra (2.2) to adaptiveSpvCap
    ctl.applyDirective({
      deviceTier: 'low-power',
      backend: 'webgl2',
      targetFps: 30,
      dprScale: 1.0,
      interactiveDprScale: 0.6,
      raymarchSteps: 40,
      interactiveRaymarchSteps: 24,
    });
    assert.ok(Math.abs(ctl.computeSpinMinDt(false, 12) - (1000 / 30 - 2)) < 1e-6);
    assert.equal(ctl.getMaxMovingRung(4), 2);
    const lowPowerUltra = ctl.computeEffectiveSpv({
      baseExactSpv: 2.0,
      movingSpv: 1.0,
      studioQualitySpv: 2.2,
    });
    assert.ok(Math.abs(lowPowerUltra.exactSpv - 40 / 96) < 1e-6);
    assert.ok(Math.abs(lowPowerUltra.moveSpv - 24 / 96) < 1e-6);

    // Movie active suspends live adaptiveSpvCap and defers incoming directive until movie ends
    ctl.setMovieActive(true);
    assert.equal(ctl.getSpvCap(), null);
    ctl.applyDirective({
      deviceTier: 'webgl2-desktop',
      backend: 'webgl2',
      targetFps: 60,
      dprScale: 1.5,
      interactiveDprScale: 1.05,
      raymarchSteps: 128,
      interactiveRaymarchSteps: 72,
    });
    assert.equal(ctl.getSpvCap(), null);
    const appliedDeferred = ctl.setMovieActive(false);
    assert.equal(appliedDeferred, true);
    assert.equal(ctl.getTargetFps(), 60);
    assert.ok(Math.abs((ctl.getSpvCap() ?? 0) - 128 / 96) < 1e-6);
  });

  test('createWebGpuOverlayController.setAdaptiveQuality caps DPR, steps, and paces targetFps', async () => {
    const rafQueue: Array<() => void> = [];
    const timers = new Map<number, { cb: () => void; ms: number }>();
    let timerId = 1;
    let fakeNow = 1000;
    const origPerfNow = performance.now;
    Object.defineProperty(performance, 'now', { configurable: true, value: () => fakeNow });

    const renderCalls: Array<{ steps: number | null; width: number; height: number }> = [];
    const canvas = { width: 0, height: 0, style: {}, remove() {} };
    const fakeEngine = {
      destroyed: false,
      device: { limits: { maxTextureDimension2D: 8192 } },
      tfParams: { steps: 112 },
      resize(w: number, h: number) {
        canvas.width = w;
        canvas.height = h;
      },
      render(_cam: unknown, opts: { steps?: number } | null) {
        renderCalls.push({ steps: opts?.steps ?? null, width: canvas.width, height: canvas.height });
        return true;
      },
      destroy() {
        this.destroyed = true;
      },
    };

    try {
      const ctrl = createWebGpuOverlayController({
        getStageHost: () => ({ clientWidth: 600, clientHeight: 400, appendChild() {} }),
        getControls: () => null,
        getCameraState: () => ({ cameraPos: [0, 0, 2], cameraTarget: [0, 0, 0], cameraUp: [0, 1, 0], fovDeg: 38 }),
        getDevicePixelRatio: () => 2.0,
        createCanvas: () => canvas,
        createEngine: async () => fakeEngine,
        requestFrame: (cb: () => void) => {
          rafQueue.push(cb);
          return rafQueue.length;
        },
        cancelFrame: () => {},
        setTimer: (cb: () => void, ms: number) => {
          const id = timerId++;
          timers.set(id, { cb, ms });
          return id;
        },
        clearTimer: (id: number) => {
          timers.delete(id);
        },
        ResizeObserverCtor: null,
      });

      await ctrl.enable();
      assert.equal(renderCalls.length, 1);
      assert.equal(renderCalls[0].width, 1200);

      // Apply 30 FPS / 1.0 DPR / 64 steps directive -> resizes canvas and paces immediate follow-up render
      ctrl.setAdaptiveQuality({
        dprScale: 1.0,
        interactiveDprScale: 0.5,
        raymarchSteps: 64,
        interactiveRaymarchSteps: 32,
        targetFps: 30,
      });

      // Because 0ms elapsed since enable() rendered, scheduleRender paces via setTimer (~32ms)
      assert.equal(timers.size, 1);
      const [paceId, paceEntry] = [...timers.entries()][0];
      assert.ok(paceEntry.ms >= 30);
      fakeNow += 35;
      timers.delete(paceId);
      paceEntry.cb();
      while (rafQueue.length) rafQueue.shift()!();

      assert.equal(renderCalls.length, 2);
      assert.equal(renderCalls[1].width, 600);
      assert.equal(renderCalls[1].height, 400);
      assert.equal(renderCalls[1].steps, 64);

      ctrl.dispose();
    } finally {
      Object.defineProperty(performance, 'now', { configurable: true, value: origPerfNow });
    }
  });

  test('createAstroSplatStageController.setAdaptiveQuality caps DPR and paces targetFps', async () => {
    const rafQueue: Array<() => void> = [];
    const timers = new Map<number, { cb: () => void; ms: number }>();
    let timerId = 1;
    let fakeNow = 2000;
    const origPerfNow = performance.now;
    Object.defineProperty(performance, 'now', { configurable: true, value: () => fakeNow });

    const renderedViewports: Array<[number, number]> = [];
    const splatCanvas = { width: 0, height: 0, hidden: false, style: {} };
    const fakeBackend = {
      backend: 'webgpu',
      fallbackReason: null,
      canvas: splatCanvas,
      isDisposed: () => false,
      setMode: () => {},
      uploadSplats: () => ({ count: 100 }),
      getSplatCount: () => 100,
      render(params: { viewport: [number, number] }) {
        renderedViewports.push(params.viewport);
        return { ok: true };
      },
      dispose() {},
    };

    try {
      const ctrl = createAstroSplatStageController({
        canvas: splatCanvas,
        stageEl: { getBoundingClientRect: () => ({ width: 400, height: 300 }) },
        getViewer: () => ({
          camera: {
            matrixWorldInverse: { elements: new Float32Array(16) },
            projectionMatrix: { elements: new Float32Array(16) },
            fov: 38,
          },
        }),
        getDpr: () => 2.0,
        loadBackendModule: async () => ({
          createAstroSplatBackend: async () => fakeBackend,
        }),
        raf: (cb: () => void) => {
          rafQueue.push(cb);
          return rafQueue.length;
        },
        cancelRaf: () => {},
        setTimer: (cb: () => void, ms: number) => {
          const id = timerId++;
          timers.set(id, { cb, ms });
          return id;
        },
        clearTimer: (id: number) => {
          timers.delete(id);
        },
      });

      await ctrl.setRenderMode({ engineMode: 'astro-3dgs' });
      ctrl.uploadSplats([{ x: 0 }], 1.0);
      assert.equal(renderedViewports.length, 1);
      assert.deepEqual(renderedViewports[0], [800, 600]);

      ctrl.setAdaptiveQuality({ dprScale: 0.75, targetFps: 30 });
      assert.equal(timers.size, 1);
      const [paceId, paceEntry] = [...timers.entries()][0];
      fakeNow += 35;
      timers.delete(paceId);
      paceEntry.cb();
      while (rafQueue.length) rafQueue.shift()!();

      assert.equal(renderedViewports.length, 2);
      assert.deepEqual(renderedViewports[1], [300, 225]);

      ctrl.dispose();
    } finally {
      Object.defineProperty(performance, 'now', { configurable: true, value: origPerfNow });
    }
  });

  test('portals/shared/js/tier.js probe classifies no-WebGL2, software lavapipe, caveat, and fast hardware GPUs', async () => {
    const tierUrl = pathToFileURL(resolve(REPO_ROOT, 'portals/shared/js/tier.js')).href;
    const { tier: getDocTier, probe: probeTier } = await import(tierUrl);
    const origDocument = (globalThis as Record<string, unknown>).document;
    (globalThis as Record<string, unknown>).document = { documentElement: { dataset: { tier: 'mid' } } };
    try {
      assert.equal(getDocTier(), 'mid');

      // 1. No WebGL2 -> stills
      const noGl = probeTier(
        { SOFTWARE_RE, classify: classifyGl, microBench: () => 1 },
        { createElement: () => ({ width: 0, height: 0, getContext: () => null }) },
      );
      assert.equal(noGl.stills, true);
      assert.equal(noGl.why, 'no WebGL2');

      // 2. Software GL (lavapipe) -> stills without running microBench
      let benchCalled = false;
      const makeFakeDoc = (opts: { caveatOnly?: boolean; renderer?: string }) => ({
        createElement: () => ({
          width: 0,
          height: 0,
          getContext: (_kind: string, glOpts?: { failIfMajorPerformanceCaveat?: boolean }) => {
            if (glOpts?.failIfMajorPerformanceCaveat && opts.caveatOnly) return null;
            return {
              RENDERER: 0x1f01,
              getExtension: (name: string) =>
                name === 'WEBGL_debug_renderer_info'
                  ? { UNMASKED_RENDERER_WEBGL: 0x9246 }
                  : { loseContext() {} },
              getParameter: () => opts.renderer ?? 'Unknown GPU',
            };
          },
        }),
      });
      const soft = probeTier(
        {
          SOFTWARE_RE,
          classify: classifyGl,
          microBench: () => {
            benchCalled = true;
            return 1;
          },
        },
        makeFakeDoc({ renderer: 'Mesa lavapipe' }),
      );
      assert.equal(soft.stills, true);
      assert.equal(benchCalled, false);

      // 3. Major performance caveat -> stills
      const caveat = probeTier(
        { SOFTWARE_RE, classify: classifyGl, microBench: () => 1 },
        makeFakeDoc({ caveatOnly: true, renderer: 'Intel UHD Graphics' }),
      );
      assert.equal(caveat.stills, true);
      assert.match(caveat.why, /caveat/i);

      // 4. Fast hardware GPU -> 3d
      const fastHw = probeTier(
        {
          SOFTWARE_RE,
          classify: classifyGl,
          microBench: () => {
            benchCalled = true;
            return 3.5;
          },
        },
        makeFakeDoc({ renderer: 'NVIDIA GeForce RTX 4080' }),
      );
      assert.equal(fastHw.stills, false);
      assert.equal(benchCalled, true);
    } finally {
      if (origDocument === undefined) {
        delete (globalThis as Record<string, unknown>).document;
      } else {
        (globalThis as Record<string, unknown>).document = origDocument;
      }
    }
  });

  test('portals/learn/.../stage/governor.js steps down/up with hysteresis, ignores >250ms spikes, and reports g5b state', () => {
    assert.deepEqual(STAGE_LADDER, [0.35, 0.5, 0.6, 0.75]);
    assert.equal(rungName({ scale: 0.5, half: true }), '0.5h');
    assert.deepEqual(rungOf(0.6), { scale: 0.6, half: false });
    assert.equal(rungIndex(STAGE_RUNGS, '0.5h'), 1);

    const g = createStageGovernor({ ladder: STAGE_RUNGS, start: 3, targetMs: 16.7, slowN: 5, fastN: 60 });
    assert.equal(g.state().rung, '0.6');
    assert.equal(g.state().g5b, true);

    // >250ms frames ignored
    for (let i = 0; i < 10; i++) g.push(300);
    assert.equal(g.index, 3);

    // 5 slow frames drop one rung (0.6 -> 0.5)
    for (let i = 0; i < 5; i++) g.push(25);
    assert.equal(g.index, 2);
    assert.equal(g.state().rung, '0.5');
    assert.equal(g.state().drops, 1);

    // Drop down to 0.35h (g5b = false)
    for (let i = 0; i < 10; i++) g.push(25);
    assert.equal(g.index, 0);
    assert.equal(g.state().rung, '0.35h');
    assert.equal(g.state().g5b, false);

    // 60 fast frames raise one rung
    for (let i = 0; i < 60; i++) g.push(8);
    assert.equal(g.index, 1);
    assert.equal(g.state().rung, '0.5h');
    assert.equal(g.state().g5b, true);
    assert.equal(g.state().raises, 1);

    g.reset(4);
    assert.equal(g.state().rung, '0.75');
    assert.equal(g.state().drops, 0);
    assert.equal(g.state().raises, 0);
  });
});
