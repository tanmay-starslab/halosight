import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  MOVING_LADDER,
  createAdaptiveQualityController,
  createMovingGovernor,
  normalizeAdaptiveDirective,
  pickMovingRung,
  // @ts-expect-error -- plain JS shared portal module
} from '../../../portals/shared/js/adaptiveQuality.js';
import {
  applyZoomStepCamera,
  buildCropOpenPayload,
  buildHostedZoomPlan,
  buildSvoZoomPlanRequest,
  cameraDistanceForScale,
  cropRequestKey,
  formatShardSummary,
  loadedToScene,
  runSvoZoomLadder,
  sceneToLoaded,
  stepFocus,
  stepToLodBricks,
  zoomPlanProblem,
  // @ts-expect-error -- plain JS shared portal module
} from '../../../portals/shared/js/svo_zoom_ladder.js';
import {
  COLORBLIND_CMAP_REASON,
  DEFAULT_BACKDROP,
  EXPLORER_LAYERS,
  VELOCITY_VIEWS,
  VORONOI_FIELDS,
  firstExplorerField,
  gasLayerMix,
  gateControl,
  hasHostHalo,
  isVelocityView,
  view3dControlRules,
  // @ts-expect-error -- plain JS shared portal module
} from '../../../portals/shared/js/view3d_rules.js';

function fakeEl(attrs: Record<string, string>): HTMLElement {
  const map = new Map(Object.entries(attrs));
  const dataset = new Proxy({} as Record<string, string>, {
    get: (_t, k: string) => map.get(`data-${k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`),
    set: (_t, k: string, v: string) => {
      map.set(`data-${k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`, String(v));
      return true;
    },
    deleteProperty: (_t, k: string) => map.delete(`data-${k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`),
  });
  return {
    tagName: 'BUTTON',
    disabled: false,
    dataset,
    hasAttribute: (n: string) => map.has(n),
    getAttribute: (n: string) => map.get(n) ?? null,
    setAttribute: (n: string, v: string) => void map.set(n, v),
    removeAttribute: (n: string) => void map.delete(n),
  } as unknown as HTMLElement;
}

describe('adaptiveQuality.js defensive edge cases', () => {
  it('freezes MOVING_LADDER and every rung entry', () => {
    assert.equal(Object.isFrozen(MOVING_LADDER), true);
    for (const rung of MOVING_LADDER) {
      assert.equal(Object.isFrozen(rung), true);
    }
  });

  it('pickMovingRung handles null/primitive/inherited options and non-finite frame times', () => {
    assert.equal(pickMovingRung(5, null), 4);
    assert.equal(pickMovingRung(5, 42), 4);
    const inherited = Object.create({ lowTier: true, fs: true });
    assert.equal(pickMovingRung(5, inherited), 4);
    assert.equal(pickMovingRung(Number.NaN, {}), 2);
    assert.equal(pickMovingRung(Number.POSITIVE_INFINITY, {}), 2);
    assert.equal(pickMovingRung(Number.NEGATIVE_INFINITY, {}), 2);
    assert.equal(pickMovingRung(0, {}), 2);
    assert.equal(pickMovingRung(-12, {}), 2);
    assert.equal(pickMovingRung('5', {}), 2);
    assert.equal(pickMovingRung(1e308, { fs: true }), 0);
  });

  it('createMovingGovernor guards null opts, corrupt ladders, non-finite bounds, and min/max invariants', () => {
    const nullGov = createMovingGovernor(null);
    assert.equal(nullGov.index, 3);

    const badLadderGov = createMovingGovernor({
      ladder: [],
      start: Number.NaN,
      targetMs: -10,
      slowN: 0,
      fastN: Number.NaN,
      slowF: -1,
      fastF: 0,
      min: Number.NaN,
      max: Number.POSITIVE_INFINITY,
    });
    assert.equal(badLadderGov.index, 3);
    assert.equal(badLadderGov.targetMs, 16.7);

    const corruptEntriesGov = createMovingGovernor({ ladder: [null, undefined] });
    assert.equal(corruptEntriesGov.rung.name, MOVING_LADDER[3].name);

    // Non-finite, zero, negative, string, and boolean dtMs samples are ignored.
    badLadderGov.push(Number.NaN);
    badLadderGov.push(Number.POSITIVE_INFINITY);
    badLadderGov.push(0);
    badLadderGov.push(-5);
    badLadderGov.push('30');
    badLadderGov.push(true);
    assert.equal(badLadderGov.index, 3);
    assert.equal(badLadderGov.state().drops, 0);

    // configure(null) is a no-op; raising min above existing max keeps minIdx <= maxIdx.
    badLadderGov.configure(null);
    badLadderGov.configure({ min: 0, max: 1 });
    assert.equal(badLadderGov.index, 1);
    badLadderGov.configure({ min: 3 });
    assert.equal(badLadderGov.index, 3);
    assert.equal(badLadderGov.state().maxIndex, 3);

    // reset clamps non-finite/out-of-range/fractional indices deterministically.
    badLadderGov.reset(Number.NaN);
    assert.equal(badLadderGov.index, 3);
    badLadderGov.configure({ min: 1, max: 4 });
    badLadderGov.reset(-9);
    assert.equal(badLadderGov.index, 1);
    badLadderGov.reset(999);
    assert.equal(badLadderGov.index, 4);
    badLadderGov.reset(2.9);
    assert.equal(badLadderGov.index, 2);

    // Custom rung with zero/missing fps does not produce Infinity goal.
    const customGov = createMovingGovernor({
      ladder: [{ name: 'a', fps: 0 }, { name: 'b', fps: Number.NaN }],
      start: 1,
      slowN: 1,
      targetMs: 16,
    });
    customGov.push(40);
    assert.equal(customGov.index, 0);
    assert.equal(Number.isFinite(customGov.state().emaMs), true);
    assert.equal(Number.isFinite(customGov.state().estFps), true);
  });

  it('normalizeAdaptiveDirective rejects non-records, inherited keys, booleans, and non-finite budgets', () => {
    assert.equal(normalizeAdaptiveDirective(null), null);
    assert.equal(normalizeAdaptiveDirective([]), null);
    assert.equal(normalizeAdaptiveDirective('bad'), null);

    const inherited = Object.create({
      dprScale: 0.75,
      interactiveDprScale: 0.5,
      raymarchSteps: 48,
      targetFps: 30,
      deviceTier: 'low-power',
      backend: 'webgpu',
    });
    const normInherited = normalizeAdaptiveDirective(inherited);
    assert.deepEqual(normInherited, {
      deviceTier: null,
      backend: 'webgl2',
      targetFps: 60,
      frameBudgetMs: 16.67,
      dprCap: null,
      interactiveDprCap: null,
      spvCap: null,
      interactiveSpvCap: null,
      preserveViewState: true,
    });

    const nullProto = Object.create(null);
    nullProto.dprScale = '1.2';
    nullProto.interactiveDprScale = 1.8;
    nullProto.raymarchSteps = 500;
    nullProto.interactiveRaymarchSteps = 10;
    nullProto.targetFps = '30';
    nullProto.deviceTier = 'webgl2-integrated';
    nullProto.backend = '   ';
    const normNullProto = normalizeAdaptiveDirective(nullProto);
    assert.equal(normNullProto.dprCap, 1.2);
    assert.equal(normNullProto.interactiveDprCap, 1.2);
    assert.ok(Math.abs(normNullProto.spvCap - 160 / 96) < 1e-12);
    assert.equal(normNullProto.interactiveSpvCap, 0.25);
    assert.equal(normNullProto.targetFps, 30);
    assert.equal(normNullProto.backend, 'webgl2');

    const junk = normalizeAdaptiveDirective({
      dprScale: true,
      interactiveDprScale: [1.5],
      raymarchSteps: Number.POSITIVE_INFINITY,
      interactiveRaymarchSteps: '',
      targetFps: 144,
      deviceTier: '  ',
      backend: 99,
    });
    assert.equal(junk.dprCap, null);
    assert.equal(junk.interactiveDprCap, null);
    assert.equal(junk.spvCap, null);
    assert.equal(junk.interactiveSpvCap, null);
    assert.equal(junk.targetFps, 60);
    assert.equal(junk.deviceTier, null);
    assert.equal(junk.backend, 'webgl2');
  });

  it('createAdaptiveQualityController guards invalid constructor opts, PR/spv values, fps, and snapshots', () => {
    const ctl = createAdaptiveQualityController(null);
    assert.equal(ctl.getMaxMovingRung(Number.NaN), 4);
    assert.equal(ctl.getMaxMovingRung(-5), 0);
    assert.equal(ctl.getMaxMovingRung(99), 4);
    assert.equal(ctl.computeSpinMinDt(true, 0), 1000 / 12 - 2);
    assert.equal(ctl.computeSpinMinDt(true, Number.NaN), 1000 / 12 - 2);
    assert.equal(ctl.computeSpinMinDt(true, -12), 1000 / 12 - 2);
    assert.equal(ctl.computeSpinMinDt(true, 2000), 0);

    ctl.recordCalibrationExactPR(true);
    assert.equal(ctl.resolveExactPR(Number.NaN), 1);
    assert.equal(ctl.resolveExactPR(-2), 1);
    assert.equal(ctl.resolveExactPR(Number.POSITIVE_INFINITY), 1);
    ctl.recordCalibrationExactPR(1.25);
    assert.equal(ctl.resolveExactPR(Number.NaN), 1.25);
    assert.equal(ctl.resolveExactPR(2.0), 1.25);
    ctl.clearCalibrationExactPR();
    assert.equal(ctl.resolveExactPR(2.0), 2.0);

    assert.equal(ctl.clampExactSpv(Number.NaN), 1);
    assert.equal(ctl.clampExactSpv(0), 1);
    assert.deepEqual(ctl.computeEffectiveSpv(null), { exactSpv: 1, moveSpv: 1 });
    assert.deepEqual(
      ctl.computeEffectiveSpv({ baseExactSpv: -1, movingSpv: Number.POSITIVE_INFINITY, studioQualitySpv: Number.NaN }),
      { exactSpv: 1, moveSpv: 1 },
    );

    const applied = ctl.applyDirective({
      deviceTier: 'low-power',
      targetFps: 24,
      raymarchSteps: 48,
      interactiveRaymarchSteps: 24,
    });
    assert.equal(ctl.getMaxMovingRung(4), 0);
    assert.equal(ctl.clampExactSpv(Number.NaN), 0.5);
    assert.equal(ctl.clampExactSpv(1.5), 0.5);
    applied.targetFps = 999;
    assert.equal(ctl.getSnapshot().targetFps, 24);
  });
});

describe('svo_zoom_ladder.js defensive edge cases', () => {
  it('loadedToScene and sceneToLoaded handle null/short/non-finite inputs and inherited frames', () => {
    assert.deepEqual(loadedToScene(null, null), [0, 0, 0]);
    assert.deepEqual(loadedToScene([1, 2], null), [0, 0, 0]);
    assert.deepEqual(loadedToScene([1, Number.NaN, 3], null), [0, 0, 0]);
    assert.deepEqual(sceneToLoaded(undefined, null), [0, 0, 0]);
    assert.deepEqual(sceneToLoaded([1, Number.POSITIVE_INFINITY, 3], null), [0, 0, 0]);

    const inheritedFrame = Object.create({ xhat: [0, 1, 0], yhat: [-1, 0, 0], Lhat: [0, 0, 1] });
    assert.deepEqual(loadedToScene([2, 3, 4], inheritedFrame), [2, 3, 4]);
    assert.deepEqual(sceneToLoaded([2, 3, 4], inheritedFrame), [2, 3, 4]);

    const degenerateFrame = { xhat: [0, 0, 0], yhat: [0, 1, 0], Lhat: [0, 0, 1] };
    assert.deepEqual(loadedToScene([2, 3, 4], degenerateFrame), [2, 3, 4]);

    const coercedFrame = { xhat: [null, 1, 0], yhat: [1, 0, 0], Lhat: [0, 0, 1] };
    assert.deepEqual(loadedToScene([2, 3, 4], coercedFrame), [2, 3, 4]);
  });

  it('buildSvoZoomPlanRequest sanitizes null opts, non-finite/negative settings, and blank query values', () => {
    assert.deepEqual(buildSvoZoomPlanRequest(null), {
      field: 'nH',
      refinement_mode: 'simulation_driven',
      max_depth: 4,
      brick_size: 16,
      vram_budget_mb: 256,
    });
    const req = buildSvoZoomPlanRequest({
      lod: {
        field: '   ',
        refinementMode: 'other',
        maxDepth: Number.POSITIVE_INFINITY,
        brickSize: -16,
        vramBudgetMb: true,
      },
      params: new URLSearchParams('object_id=%20%20&scale=CGM&box_size=Infinity'),
      targetKpc: [1, 2, Number.POSITIVE_INFINITY],
    });
    assert.deepEqual(req, {
      field: 'nH',
      refinement_mode: 'simulation_driven',
      max_depth: 4,
      brick_size: 16,
      vram_budget_mb: 256,
      scale: 'CGM',
    });
  });

  it('zoomPlanProblem rejects arrays, inherited fields, infinite domains, short vectors, and NaN centers', () => {
    const base = {
      steps: [{ zoom_scale_kpc: 100 }],
      domain_center_kpc: [0, 0, 0],
      domain_half_size_kpc: 200,
      target_kpc: [10, 20, 30],
    };
    assert.equal(zoomPlanProblem(base), null);
    assert.equal(zoomPlanProblem([]), 'no plan');
    assert.equal(zoomPlanProblem(Object.create(base)), 'plan has no steps');
    assert.equal(zoomPlanProblem({ ...base, domain_half_size_kpc: Number.POSITIVE_INFINITY }), 'plan has no domain');
    assert.equal(zoomPlanProblem({ ...base, domain_center_kpc: [0, 0] }), 'plan has no domain');
    assert.equal(zoomPlanProblem({ ...base, target_kpc: [0, 0] }), 'plan has no domain');
    assert.equal(zoomPlanProblem({ ...base, domain_center_kpc: [0, Number.NaN, 0] }), 'target outside the loaded domain');
    assert.equal(zoomPlanProblem({ ...base, steps: [{ zoom_scale_kpc: Number.POSITIVE_INFINITY }] }), 'step without a zoom scale');
    assert.equal(zoomPlanProblem({ ...base, steps: [{ zoom_scale_kpc: true }] }), 'step without a zoom scale');
  });

  it('stepToLodBricks, stepFocus, and cameraDistanceForScale guard invalid numeric payloads', () => {
    const bricks = stepToLodBricks({
      selected: [
        null,
        { node_id: 1, depth: -3, center_kpc: [1, 2, 3], half_size_kpc: 10, priority_score: Number.POSITIVE_INFINITY, tier: 'fine_target' },
        { node_id: 2, depth: 2, center_kpc: [1, Number.NaN, 3], half_size_kpc: 10 },
        { node_id: 3, depth: 2, center_kpc: [1, 2, 3], half_size_kpc: 0 },
        { node_id: 4, depth: 2, center_kpc: [1, 2, 3], half_size_kpc: Number.POSITIVE_INFINITY },
      ],
    });
    assert.equal(bricks.length, 1);
    assert.deepEqual(bricks[0], {
      node_id: 1,
      depth: 0,
      center_kpc: [1, 2, 3],
      half_size_kpc: 10,
      gradient_score: 0,
      peak_val: 0,
      is_hotspot: true,
    });
    assert.deepEqual(stepToLodBricks(Object.create({ selected: [{ center_kpc: [0, 0, 0], half_size_kpc: 1 }] })), []);

    assert.deepEqual(stepFocus(null, null, Number.NaN), {
      node_id: -1,
      center_kpc: [0, 0, 0],
      half_size_kpc: 0,
      label: '0 kpc',
    });
    assert.deepEqual(
      stepFocus({ target_kpc: [1, 2, 3] }, { zoom_scale_kpc: 50, target_voxel_size_kpc: Number.POSITIVE_INFINITY }, 2.9),
      { node_id: -3, center_kpc: [1, 2, 3], half_size_kpc: 50, label: '50 kpc' },
    );

    assert.equal(cameraDistanceForScale(Number.NaN, 38), 0);
    assert.equal(cameraDistanceForScale(Number.POSITIVE_INFINITY, 38), 0);
    assert.equal(cameraDistanceForScale(-10, 38), 0);
    assert.equal(cameraDistanceForScale(true, 38), 0);
    assert.equal(cameraDistanceForScale(1e308, 1e-12), 0);
    assert.ok(cameraDistanceForScale(10, Number.NaN) > 0);
  });

  it('buildHostedZoomPlan handles null opts, corrupt budgets, and sub-kpc ISM domains monotonically', () => {
    assert.equal(buildHostedZoomPlan(null), null);
    assert.equal(buildHostedZoomPlan({ domainHalfSizeKpc: true, targetKpc: [0, 0, 0] }), null);

    const ism = buildHostedZoomPlan({
      domainHalfSizeKpc: 0.1,
      targetKpc: [0.01, -0.02, 0],
      targetRadiusKpc: 0.02,
      steps: Number.POSITIVE_INFINITY,
    });
    assert.ok(ism);
    assert.equal(ism.steps.length, 6);
    assert.equal(zoomPlanProblem(ism), null);
    for (let i = 1; i < ism.steps.length; i++) {
      assert.ok(ism.steps[i].zoom_scale_kpc < ism.steps[i - 1].zoom_scale_kpc);
      assert.ok(ism.steps[i].target_voxel_size_kpc <= ism.steps[i].zoom_scale_kpc);
    }

    const clampedSteps = buildHostedZoomPlan({
      domainHalfSizeKpc: 200,
      targetKpc: [0, 0, 0],
      steps: 99,
    });
    assert.ok(clampedSteps);
    assert.equal(clampedSteps.steps.length, 16);

    const fallbackSteps = buildHostedZoomPlan({
      domainHalfSizeKpc: 200,
      targetKpc: [0, 0, 0],
      steps: -4,
      targetRadiusKpc: Number.NaN,
      startScaleKpc: Number.POSITIVE_INFINITY,
    });
    assert.ok(fallbackSteps);
    assert.equal(fallbackSteps.steps.length, 6);
    assert.equal(fallbackSteps.steps[0].zoom_scale_kpc, 200);
  });

  it('buildCropOpenPayload, cropRequestKey, and formatShardSummary reject coerced/corrupt payloads', () => {
    assert.equal(buildCropOpenPayload([]), null);
    assert.equal(buildCropOpenPayload({ path: '/a.hdf5', center_kpc: [null, '', false], radius_kpc: 10, max_cells: 16 }), null);
    assert.equal(buildCropOpenPayload({ path: '/a.hdf5', center_kpc: [0, 0, 0], radius_kpc: true, max_cells: 16 }), null);
    assert.equal(buildCropOpenPayload({ path: '/a.hdf5', center_kpc: [0, 0, 0], radius_kpc: 10, max_cells: -5 }), null);
    assert.equal(buildCropOpenPayload({ path: '/a.hdf5', center_kpc: [0, 0, 0], radius_kpc: 10, max_cells: Number.POSITIVE_INFINITY }), null);
    assert.equal(buildCropOpenPayload({ path: '/a.hdf5', center_kpc: [0, 0, 0], radius_kpc: 10, max_cells: true }), null);

    const omittedMax = buildCropOpenPayload({ path: ' /a.hdf5 ', center_kpc: [1, '2', 3], radius_kpc: 5 });
    assert.deepEqual(omittedMax, { path: '/a.hdf5', center_kpc: [1, 2, 3], radius_kpc: 5, max_cells: 1 });
    assert.equal(cropRequestKey(Object.create({ path: '/a.hdf5', center_kpc: [0, 0, 0], radius_kpc: 5 })), null);

    assert.equal(formatShardSummary({ shards: [] }), null);
    assert.equal(formatShardSummary(Object.create({ shards: { total_shards: 4 } })), null);
    assert.deepEqual(
      formatShardSummary({
        shards: {
          total_shards: Number.POSITIVE_INFINITY,
          selected_shards: [1, null, '', true, Number.NaN, Number.POSITIVE_INFINITY, '3'],
          skipped_shards: -2,
          matching_bricks: true,
        },
      }),
      { totalShards: 0, selectedShards: [1, 3], skippedShards: 0, matchingBricks: 0 },
    );
  });

  it('applyZoomStepCamera and runSvoZoomLadder survive missing/corrupt camera, control, and plan inputs', async () => {
    assert.deepEqual(applyZoomStepCamera(null), { achievedZoomScaleKpc: 0, clamped: false });
    assert.deepEqual(applyZoomStepCamera({ zoomScaleKpc: -10 }), { achievedZoomScaleKpc: 0, clamped: false });
    assert.deepEqual(applyZoomStepCamera({ zoomScaleKpc: 50 }), { achievedZoomScaleKpc: 50, clamped: false });

    const orthoCam = {
      isOrthographicCamera: true,
      top: 50,
      bottom: 50,
      far: 1000,
      near: -1000,
      zoom: 0,
      updateProjectionMatrix() {},
    };
    const orthoCtl = {
      minZoom: 0.1,
      maxZoom: 1,
      target: { x: 0, y: 0, z: 0, set(x: number, y: number, z: number) { this.x = x; this.y = y; this.z = z; } },
      update() {
        orthoCam.zoom = Number.NaN;
      },
    };
    const orthoRes = applyZoomStepCamera({
      cam: orthoCam,
      ctl: orthoCtl,
      tgt: [1, 2, 3],
      dir: null,
      zoomScaleKpc: 25,
    });
    assert.equal(Number.isFinite(orthoRes.achievedZoomScaleKpc), true);
    assert.equal(orthoRes.clamped, false);

    assert.deepEqual(await runSvoZoomLadder(null), { applied: 0, aborted: true });
    assert.deepEqual(await runSvoZoomLadder({ plan: {}, applyStep: async () => {} }), { applied: 0, aborted: true });
    assert.deepEqual(await runSvoZoomLadder({ plan: { steps: [1] }, applyStep: null }), { applied: 0, aborted: true });
    const seen: number[] = [];
    const res = await runSvoZoomLadder({
      plan: { steps: [10, 20] },
      applyStep: async (_s: number, i: number) => { seen.push(i); },
      isCurrent: 'not-a-fn',
    });
    assert.deepEqual(seen, [0, 1]);
    assert.deepEqual(res, { applied: 2, aborted: false });
  });
});

describe('view3d_rules.js defensive edge cases', () => {
  it('freezes exported rule tables', () => {
    assert.equal(Object.isFrozen(VELOCITY_VIEWS), true);
    assert.equal(Object.isFrozen(EXPLORER_LAYERS), true);
    assert.equal(Object.isFrozen(EXPLORER_LAYERS.density), true);
    assert.equal(Object.isFrozen(EXPLORER_LAYERS.density.fields), true);
    assert.equal(Object.isFrozen(VORONOI_FIELDS), true);
    assert.equal(Object.isFrozen(VORONOI_FIELDS.voronoi), true);
  });

  it('firstExplorerField rejects prototype keys and non-array/Set inputs', () => {
    assert.equal(firstExplorerField('toString', ['nH']), null);
    assert.equal(firstExplorerField('constructor', ['nH']), null);
    assert.equal(firstExplorerField('__proto__', ['nH']), null);
    assert.equal(firstExplorerField('density', 'nH'), null);
    assert.equal(firstExplorerField('density', 123), null);
    assert.equal(firstExplorerField('density', { length: 1 }), null);
    assert.equal(firstExplorerField('density', new Set([123, 'HI'])), 'HI');
  });

  it('gasLayerMix sanitizes NaN, Infinity, negatives, booleans, and missing parked values', () => {
    assert.deepEqual(gasLayerMix(false, Number.NaN, 0.4), { gasMix: 0, parked: 0.4 });
    assert.deepEqual(gasLayerMix(false, Number.POSITIVE_INFINITY, 0.4), { gasMix: 0, parked: 0.4 });
    assert.deepEqual(gasLayerMix(false, -0.5, Number.NaN), { gasMix: 0, parked: 0 });
    assert.deepEqual(gasLayerMix(false, true, 0.5), { gasMix: 0, parked: 0.5 });
    assert.deepEqual(gasLayerMix(true, Number.POSITIVE_INFINITY, 0.6), { gasMix: 0.6, parked: 0.6 });
    assert.deepEqual(gasLayerMix(true, 0, undefined), { gasMix: 0, parked: 0 });
  });

  it('hasHostHalo, isVelocityView, and view3dControlRules guard null/corrupt/inherited states', () => {
    assert.equal(hasHostHalo(null), false);
    assert.equal(hasHostHalo(undefined), false);
    assert.equal(hasHostHalo({ scale: 'CGM', hostR200cKpc: Number.POSITIVE_INFINITY }), false);
    assert.equal(hasHostHalo({ scale: 'CGM', hostR200cKpc: true }), false);
    assert.equal(hasHostHalo(Object.create({ scale: 'CGM', hostR200cKpc: 200 })), false);

    assert.equal(isVelocityView(null), false);
    assert.equal(isVelocityView(Object.create({ mode: 'integral', species: 'vlos' })), false);
    assert.equal(isVelocityView({ mode: 'integral', species: 'toString' }), false);

    const nullRules = view3dControlRules(null);
    assert.equal(nullRules.halo, 'No host halo in this box');
    assert.equal(nullRules.smbh, 'No black hole data for this object');
    assert.equal(nullRules.compareDiff, 'Fields A and B have different units');
    assert.equal(nullRules['explorer:density'], EXPLORER_LAYERS.density.missing);

    const inheritedState = Object.create({
      scale: 'CGM',
      hostR200cKpc: 200,
      blackHole: true,
      colorblindSafe: true,
      starsOn: true,
      dustOn: true,
      compareUnitsMatch: true,
      backdrop: 'paper-light',
      webgpuSupported: true,
      webgpuBricks: true,
      fields: ['nH'],
    });
    const inheritedRules = view3dControlRules(inheritedState);
    assert.equal(inheritedRules.halo, 'No host halo in this box');
    assert.equal(inheritedRules.smbh, 'No black hole data for this object');
    assert.equal(inheritedRules.colorblindSafe, null);
    assert.equal(inheritedRules.starDependents, 'Turn on stars first');
    assert.equal(inheritedRules['explorer:density'], EXPLORER_LAYERS.density.missing);

    const nullProtoState = Object.create(null);
    nullProtoState.colorblindSafe = true;
    nullProtoState.compareUnitsMatch = true;
    nullProtoState.backdrop = 42;
    assert.equal(DEFAULT_BACKDROP, 'deep-space');
    assert.equal(view3dControlRules(nullProtoState).colorblindSafe, COLORBLIND_CMAP_REASON);
    assert.equal(view3dControlRules(nullProtoState).compareDiff, null);
  });

  it('gateControl ignores incomplete elements, ungates blank/non-string reasons, and restores the exact attribute', () => {
    gateControl(null, 'Blocked');
    gateControl({}, 'Blocked');

    const el = fakeEl({ 'data-tooltip': 'Original tip' });
    const lt = String.fromCharCode(60);
    const angleReason = `${lt}script>alert(1)${lt}/script>`;
    gateControl(el, angleReason);
    assert.equal((el as HTMLButtonElement).disabled, true);
    assert.equal(el.getAttribute('data-tooltip'), angleReason);

    gateControl(el, { bad: true });
    assert.equal((el as HTMLButtonElement).disabled, false);
    assert.equal(el.getAttribute('data-tooltip'), 'Original tip');
    assert.equal(el.hasAttribute('data-rule-off'), false);
    assert.equal(el.hasAttribute('data-rule-tip-attr'), false);

    const tipEl = fakeEl({ 'data-tip': 'Original body' });
    gateControl(tipEl, 'Blocked');
    tipEl.setAttribute('data-tooltip', 'Added later');
    gateControl(tipEl, '   ');
    assert.equal((tipEl as HTMLButtonElement).disabled, false);
    assert.equal(tipEl.getAttribute('data-tip'), 'Original body');
    assert.equal(tipEl.getAttribute('data-tooltip'), 'Added later');
  });
});
