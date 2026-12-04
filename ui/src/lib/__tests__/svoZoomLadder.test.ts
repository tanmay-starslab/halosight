import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  buildSvoZoomPlanRequest,
  cameraDistanceForScale,
  loadedToScene,
  runSvoZoomLadder,
  stepFocus,
  stepToLodBricks,
  zoomPlanProblem,
  // @ts-expect-error -- plain JS shared portal module
} from '../../../../portals/shared/js/svo_zoom_ladder.js';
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

  it('is wired into the 3D stage only for the server-backed local mode', () => {
    const html = readFileSync(resolve(REPO_ROOT, 'portals/unified3d/index.html'), 'utf8');
    assert.match(html, /import \* as svoZoom from "\/portals\/shared\/js\/svo_zoom_ladder\.js"/);
    assert.match(html, /msg\.type === "cgs:svo-zoom"\) \{\s*void runSvoZoom3D\(msg\)/);
    assert.match(html, /if \(!isLocalViz\) return status\("skipped"/);
    assert.match(html, /fetch\("\/api\/volume\/svo-zoom-plan"/);
    // each rung waits for its brick upload before the next one starts
    assert.match(html, /const upload = applyAdaptiveLod3D\(/);
    assert.match(html, /await upload;/);
    assert.match(html, /return syncWebGpuSvoBricksHook\(\);/);
    // the brick wireframe uses the same disk-frame basis as the camera target and the volume mesh
    const wire = html.slice(html.indexOf('function rebuildSvoWireframe3D'), html.indexOf('function applyAdaptiveLod3D'));
    assert.match(wire, /svoWireframeGroup\.matrix\.makeBasis\(V\(F\.xhat\), V\(F\.yhat\), V\(F\.Lhat\)\)/);
    assert.match(html, /sampleTooSparse: Boolean\(step\.sample_too_sparse\)/);
    assert.doesNotMatch(html.slice(html.indexOf('async function runSvoZoom3D')), /^[\s\S]{0,4000}\/api\/simulation\/open/);
    const main = readFileSync(resolve(REPO_ROOT, 'ui/src/main.ts'), 'utf8');
    assert.match(main, /viewport\.zoomToSvoTarget\(hotspot\.center_kpc\)/);
  });
});
