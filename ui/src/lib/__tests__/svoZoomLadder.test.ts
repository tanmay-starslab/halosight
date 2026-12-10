import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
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
} from '../../../../portals/shared/js/svo_zoom_ladder.js';
import {
  extractWebGpuCameraState,
  sceneToLoaded as webgpuSceneToLoaded,
  // @ts-expect-error -- plain JS portal module
} from '../../../../portals/cgm/js/webgpu_engine.js';
// Real POST /api/volume/svo-zoom-plan response (cgs-server at 3ba028fb, default request, native-tng50-472),
// with each step's `selected` list trimmed to 3 entries. Field names must stay in sync with svo_api.rs.
import fixture from './fixtures/svo_zoom_plan.json';

const REPO_ROOT = resolve(process.cwd(), '..');
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;

describe('Wave 88C zoom ladder client', () => {
  it('builds the request from the overlay settings and the iframe object selection', () => {
    const params = new URLSearchParams('object_id=igm-x&scale=IGM&suite=TNG50-1&box_size=35000&mode=local');
    const body = buildSvoZoomPlanRequest({
      lod: { field: 'T', refinementMode: 'origin_pinned', maxDepth: 5, brickSize: 16, vramBudgetMb: 128 },
      params,
      targetKpc: [1, -2, 3],
    });
    assert.deepEqual(body, {
      field: 'T',
      refinement_mode: 'origin_pinned',
      max_depth: 5,
      brick_size: 16,
      vram_budget_mb: 128,
      target_kpc: [1, -2, 3],
      object_id: 'igm-x',
      scale: 'IGM',
      suite: 'TNG50-1',
      box_size_kpc: 35000,
    });
    // No steps/zoom_scales: the server's own ladder applies. A bad target is dropped, not sent.
    const bare = buildSvoZoomPlanRequest({ params: new URLSearchParams(''), targetKpc: [0, Number.NaN, 0] });
    assert.equal('target_kpc' in bare, false);
    assert.equal('steps' in bare, false);
    assert.equal('zoom_scales_kpc' in bare, false);
    assert.equal('object_id' in bare, false);
  });

  it('accepts the real server plan and maps its bricks to the overlay shape', () => {
    assert.equal(zoomPlanProblem(fixture), null);
    const scales = fixture.steps.map((s: { zoom_scale_kpc: number }) => s.zoom_scale_kpc);
    for (let i = 1; i < scales.length; i++) assert.ok(scales[i] < scales[i - 1], 'coarse to fine');
    const last = fixture.steps[fixture.steps.length - 1];
    const bricks = stepToLodBricks(last);
    assert.equal(bricks.length, last.selected.length);
    for (const [i, b] of bricks.entries()) {
      const src = last.selected[i];
      assert.deepEqual(b.center_kpc, src.center_kpc);
      assert.equal(b.half_size_kpc, src.half_size_kpc);
      assert.equal(b.depth, src.depth);
      assert.equal(b.is_hotspot, src.tier === 'fine_target');
    }
    assert.ok(bricks.some((b: { is_hotspot: boolean }) => b.is_hotspot));
    const focus = stepFocus(fixture, last, fixture.steps.length - 1);
    assert.deepEqual(focus.center_kpc, fixture.target_kpc);
    assert.equal(focus.half_size_kpc, last.target_voxel_size_kpc);
  });

  it('refuses plans whose target lies outside the loaded domain or that have no steps', () => {
    const out = clone(fixture);
    out.target_kpc = [fixture.domain_half_size_kpc * 1.01, 0, 0];
    assert.equal(zoomPlanProblem(out), 'target outside the loaded domain');
    const empty = clone(fixture);
    empty.steps = [];
    assert.equal(zoomPlanProblem(empty), 'plan has no steps');
    assert.equal(zoomPlanProblem(null), 'no plan');
    assert.equal(zoomPlanProblem({ error: 'steps must be in 2..=16' }), 'plan has no steps');
  });

  it('maps loaded (disk-frame) coordinates to the scene like the volume mesh basis', () => {
    // viewer3d.js places the cube with matrix.makeBasis(xhat, yhat, Lhat): scene = a0*xhat + a1*yhat + a2*Lhat.
    const c = Math.SQRT1_2;
    const frame = { xhat: [c, c, 0], yhat: [-c, c, 0], Lhat: [0, 0, 1] };
    const s = loadedToScene([10, -30, 10], frame);
    const want = [10 * c + 30 * c, 10 * c - 30 * c, 10];
    for (let i = 0; i < 3; i++) assert.ok(Math.abs(s[i] - want[i]) < 1e-12);
    assert.deepEqual(loadedToScene([10, -30, 10], null), [10, -30, 10]);
  });

  it('places the camera so the visible half-height equals the zoom half-extent', () => {
    const d = cameraDistanceForScale(25, 38);
    assert.ok(Math.abs(d * Math.tan((38 * Math.PI) / 360) - 25) < 1e-12);
  });

  it('walks every rung in order and stops when a newer zoom takes over', async () => {
    const seen: number[] = [];
    const done = await runSvoZoomLadder({ plan: fixture, applyStep: async (_s: unknown, i: number) => { seen.push(i); } });
    assert.deepEqual(seen, fixture.steps.map((_: unknown, i: number) => i));
    assert.deepEqual(done, { applied: fixture.steps.length, aborted: false });

    let seq = 1;
    const mine = seq;
    const partial: number[] = [];
    const res = await runSvoZoomLadder({
      plan: fixture,
      isCurrent: () => seq === mine,
      applyStep: async (_s: unknown, i: number) => {
        partial.push(i);
        if (i === 1) seq++; // a second click arrives during rung 2
      },
    });
    assert.deepEqual(partial, [0, 1]);
    assert.deepEqual(res, { applied: 2, aborted: true });
  });

  it('builds a hosted IGM zoom ladder for clicked cosmic-web halo markers (#1446 #1)', () => {
    const plan = buildHostedZoomPlan({
      domainHalfSizeKpc: 25850, // TNG50-1 51.7 Mpc IGM box
      targetKpc: [8500, -6200, 4100],
      targetRadiusKpc: 240,
      steps: 6,
    });
    assert.ok(plan);
    assert.equal(plan.hosted, true);
    assert.equal(plan.target_source, 'hosted_halo');
    assert.equal(zoomPlanProblem(plan), null);
    assert.equal(plan.steps.length, 6);
    assert.equal(plan.steps[0].zoom_scale_kpc, 25850);
    assert.equal(plan.steps[5].zoom_scale_kpc, 360); // 240 * 1.5
    for (let i = 1; i < plan.steps.length; i++) {
      assert.ok(plan.steps[i].zoom_scale_kpc < plan.steps[i - 1].zoom_scale_kpc);
    }
    assert.equal(buildHostedZoomPlan({ domainHalfSizeKpc: 25850, targetKpc: null }), null);
    assert.equal(buildHostedZoomPlan({ domainHalfSizeKpc: 0, targetKpc: [0, 0, 0] }), null);
  });

  it('validates and deduplicates shard crop_request payloads and formats shard summaries (#1446 #2)', () => {
    const crop = {
      path: '/data/tng50/snap_099.0.hdf5',
      center_kpc: [34335.3, 34335.3, 35850.0],
      radius_kpc: 41.7,
      max_cells: 65536,
    };
    const payload = buildCropOpenPayload(crop);
    assert.deepEqual(payload, crop);
    assert.equal(cropRequestKey(crop), cropRequestKey({ ...crop }));
    assert.notEqual(cropRequestKey(crop), cropRequestKey({ ...crop, radius_kpc: 100.0 }));
    assert.equal(buildCropOpenPayload({ path: '', center_kpc: [0, 0, 0], radius_kpc: 10, max_cells: 100 }), null);
    assert.equal(buildCropOpenPayload({ path: '/x.hdf5', center_kpc: [0, Number.NaN, 0], radius_kpc: 10, max_cells: 100 }), null);
    assert.equal(buildCropOpenPayload({ path: '/x.hdf5', center_kpc: [0, 0, 0], radius_kpc: -5, max_cells: 100 }), null);

    const summary = formatShardSummary({
      shards: { total_shards: 8, selected_shards: [7], skipped_shards: 7, matching_bricks: 1 },
    });
    assert.deepEqual(summary, {
      totalShards: 8,
      selectedShards: [7],
      skippedShards: 7,
      matchingBricks: 1,
    });
    assert.equal(formatShardSummary({ shards: null }), null);
  });

  it('widens camera maxDistance and far plane on IGM-sized domains without clamping (#1446 #3 & #4)', () => {
    // Simulate a viewer initialized with CGM defaults (maxDistance=5600, far=20000) zooming on a 51.7 Mpc IGM box
    let projUpdated = 0;
    const cam = {
      isOrthographicCamera: false,
      fov: 38,
      near: 0.5,
      far: 20000,
      position: {
        x: 0,
        y: 0,
        z: 1000,
        set(x: number, y: number, z: number) {
          this.x = x;
          this.y = y;
          this.z = z;
        },
      },
      updateProjectionMatrix() {
        projUpdated++;
      },
    };
    const ctl = {
      minDistance: 15,
      maxDistance: 5600,
      target: {
        x: 0,
        y: 0,
        z: 0,
        set(x: number, y: number, z: number) {
          this.x = x;
          this.y = y;
          this.z = z;
        },
      },
      update() {
        // Mimic Three.js OrbitControls clamping distance into [minDistance, maxDistance]
        const dx = cam.position.x - this.target.x;
        const dy = cam.position.y - this.target.y;
        const dz = cam.position.z - this.target.z;
        const d = Math.hypot(dx, dy, dz);
        const clamped = Math.max(this.minDistance, Math.min(this.maxDistance, d));
        if (d > 0 && clamped !== d) {
          const s = clamped / d;
          cam.position.set(this.target.x + dx * s, this.target.y + dy * s, this.target.z + dz * s);
        }
      },
    };

    const res = applyZoomStepCamera({
      cam,
      ctl,
      tgt: [8500, -6200, 4100],
      dir: { x: 0, y: 0, z: 1 },
      zoomScaleKpc: 25850,
      domainHalfSizeKpc: 25850,
    });
    const expectedDist = cameraDistanceForScale(25850, 38);
    assert.ok(expectedDist > 70000, 'TNG50-1 IGM camera distance exceeds 70 Mpc');
    assert.ok(ctl.maxDistance > expectedDist, 'maxDistance must widen above IGM camera distance');
    assert.ok(cam.far > expectedDist + 25850 * 4, 'far plane must widen past IGM box depth');
    assert.ok(projUpdated >= 1, 'projection matrix must update when far plane widens');
    assert.equal(res.clamped, false);
    assert.ok(Math.abs(res.achievedZoomScaleKpc - 25850) < 1e-6);

    // Also verify 100 Mpc upper bound from svo_api.rs (ZOOM_SCALE_MAX_KPC = 1e5)
    const res100Mpc = applyZoomStepCamera({
      cam,
      ctl,
      tgt: [0, 0, 0],
      dir: { x: 0, y: 0, z: 1 },
      zoomScaleKpc: 100000,
      domainHalfSizeKpc: 100000,
    });
    assert.equal(res100Mpc.clamped, false);
    assert.ok(Math.abs(res100Mpc.achievedZoomScaleKpc - 100000) < 1e-5);
    assert.ok(cam.far > cameraDistanceForScale(100000, 38) + 100000 * 4);
  });

  it('transforms WebGPU camera and svo-bricks queries into the loaded disk frame (#1446 #5)', () => {
    const c = Math.SQRT1_2;
    const frame = { xhat: [c, c, 0], yhat: [-c, c, 0], Lhat: [0, 0, 1] };
    // Roundtrip: sceneToLoaded(loadedToScene(v, frame), frame) == v
    const orig = [12, -34, 56];
    const inScene = loadedToScene(orig, frame);
    const back = sceneToLoaded(inScene, frame);
    const backGpu = webgpuSceneToLoaded(inScene, frame);
    for (let i = 0; i < 3; i++) {
      assert.ok(Math.abs(back[i] - orig[i]) < 1e-12);
      assert.ok(Math.abs(backGpu[i] - orig[i]) < 1e-12);
    }

    // Viewer camera in scene space at loadedToScene([0, 0, 400], frame) looking at loadedToScene([20, 0, 0], frame)
    const camScene = loadedToScene([40, -60, 400], frame);
    const tgtScene = loadedToScene([20, 0, 0], frame);
    const upScene = loadedToScene([0, 1, 0], frame);
    const mockViewer = {
      camera: {
        position: { x: camScene[0], y: camScene[1], z: camScene[2] },
        up: { x: upScene[0], y: upScene[1], z: upScene[2] },
        fov: 38,
      },
      controls: { target: { x: tgtScene[0], y: tgtScene[1], z: tgtScene[2] } },
    };

    const st = extractWebGpuCameraState(mockViewer, 200, null, {
      frame,
      domainCenterKpc: [10, 0, 0],
    });
    // Expected in loaded frame, shifted by domainCenterKpc=[10,0,0], divided by domHalf=200:
    // pos = ([40,-60,400] - [10,0,0]) / 200 = [0.15, -0.3, 2.0]
    // tgt = ([20,0,0] - [10,0,0]) / 200 = [0.05, 0, 0]
    // up  = [0, 1, 0]
    for (const [got, want] of [
      [st.cameraPos[0], 0.15],
      [st.cameraPos[1], -0.3],
      [st.cameraPos[2], 2.0],
      [st.cameraTarget[0], 0.05],
      [st.cameraTarget[1], 0],
      [st.cameraTarget[2], 0],
      [st.cameraUp[0], 0],
      [st.cameraUp[1], 1],
      [st.cameraUp[2], 0],
    ]) {
      assert.ok(Math.abs(got - want) < 1e-12, `got ${got}, want ${want}`);
    }
  });

  it('wires hosted IGM clicks, shard crop streaming, disk-frame WebGPU, and 1:1 physical wireframe scale (#1446)', () => {
    const html = readFileSync(resolve(REPO_ROOT, 'portals/unified3d/index.html'), 'utf8');
    assert.match(html, /import \* as svoZoom from "\/portals\/shared\/js\/svo_zoom_ladder\.js"/);
    assert.match(html, /msg\.type === "cgs:svo-zoom"\) \{\s*void runSvoZoom3D\(msg\)/);
    assert.match(html, /svoZoom\.buildHostedZoomPlan\(/);
    assert.match(html, /window\.addEventListener\("cgs:igm-halo-select"/);
    assert.match(html, /fetch\("\/api\/volume\/svo-zoom-plan"/);
    assert.match(html, /fetch\("\/api\/simulation\/open"/);
    assert.match(html, /svoZoom\.applyZoomStepCamera\(/);
    assert.match(html, /svoZoom\.formatShardSummary\(step\)/);
    // each rung waits for its brick upload before the next one starts
    assert.match(html, /const upload = applyAdaptiveLod3D\(/);
    assert.match(html, /await upload;/);
    assert.match(html, /return syncWebGpuSvoBricksHook\(\);/);
    // WebGPU camera passes disk frame and domainCenterKpc
    assert.match(html, /extractWebGpuCameraState\(viewer, domHalf, webgpuCamScratch, \{\s*frame: isLocalViz \? viewer\?\.frame : null,\s*domainCenterKpc: adaptiveLodState\.domainCenterKpc,/);
    // the brick wireframe uses the same disk-frame basis as the volume mesh and 1:1 physical kpc (no rescaling)
    const wire = html.slice(html.indexOf('function rebuildSvoWireframe3D'), html.indexOf('function applyAdaptiveLod3D'));
    assert.match(wire, /svoWireframeGroup\.matrix\.makeBasis\(V\(F\.xhat\), V\(F\.yhat\), V\(F\.Lhat\)\)/);
    assert.doesNotMatch(wire, /\bscaleK\b/);
    assert.match(html, /sampleTooSparse: Boolean\(step\.sample_too_sparse\)/);

    const igmViewer = readFileSync(resolve(REPO_ROOT, 'portals/igm/js/viewer3d.js'), 'utf8');
    assert.match(igmViewer, /new CustomEvent\("cgs:igm-halo-select"/);

    const main = readFileSync(resolve(REPO_ROOT, 'ui/src/main.ts'), 'utf8');
    assert.match(main, /viewport\.zoomToSvoTarget\(hotspot\.center_kpc\)/);
  });
});
