import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, test } from 'node:test';
import { castSightlineRay } from '../api/coreClient';
import {
  CUSTOM_RAY_L_MAX_KPC,
  CUSTOM_RAY_L_MIN_KPC,
  CUSTOM_RAY_NEEDS_CELLS,
  CUSTOM_RAY_R_MAX_KPC,
  customRayEntry,
  customRayFor,
  customRayOutcome,
  customRayProvenanceLabel,
  customRaySupport,
  localSurveyOwnsImpact,
  projectEndpointsTo2DMap,
  rememberCustomRay,
  validateCustomRay,
  type Vec3,
} from '../lib/customRays';
import { store } from '../state/store';
import type { CosmicObject, SightlineProvenanceCapsule } from '../types';
// @ts-expect-error -- plain JS shared portal module
import * as picker from '../../../portals/shared/js/picker.js';

const ID = 'cust_0123456789';
const local: CosmicObject = {
  ...store.get().activeObject,
  id: 'native-abc',
  name: 'cutout_slim_R400_sub488530',
  scale: 'CGM',
  unit: 'kpc',
  suite: 'ArepoTng',
  hdf5Path: '/data/cutout_slim_R400_sub488530.hdf5',
};
const capsule = (fmt: string) => ({ snapshot_format: fmt }) as SightlineProvenanceCapsule;

describe('two-point custom rays', () => {
  test('length must be in [20, 800] kpc, same limits as the shared picker', () => {
    assert.equal(CUSTOM_RAY_L_MIN_KPC, picker.L_MIN);
    assert.equal(CUSTOM_RAY_L_MAX_KPC, picker.L_MAX);
    assert.equal(CUSTOM_RAY_R_MAX_KPC, picker.R_MAX);
    const ray = (p0: Vec3, p1: Vec3) => validateCustomRay({ id: ID, p0_kpc: p0, p1_kpc: p1 });
    assert.equal(ray([0, 0, -5], [0, 0, 5]).ok, false); // 10 kpc
    const short = ray([0, 0, -9.95], [0, 0, 9.95]); // 19.9 kpc
    assert.equal(short.ok, false);
    if (!short.ok) assert.match(short.error, /outside \[20, 800\] kpc/);
    assert.equal(ray([0, 0, -10], [0, 0, 10]).ok, true); // 20 kpc
    // two points inside |p| <= 395 kpc are at most 790 kpc apart, so R_MAX binds before L_MAX
    assert.equal(ray([0, -395, 0], [0, 395, 0]).ok, true);
    assert.equal(ray([-394, -10, 0], [394, 10, 70]).ok, false, 'p1 beyond R_MAX');
    // the picker refuses the same lengths
    assert.equal(picker.validate([0, 0, -5], [0, 0, 5]).ok, false);
    assert.equal(picker.validate([0, 0, -10], [0, 0, 10]).ok, true);
  });

  test('rejects malformed messages from the iframe', () => {
    assert.equal(validateCustomRay({ id: 'x', p0_kpc: [0, 0, -50], p1_kpc: [0, 0, 50] }).ok, false);
    assert.equal(validateCustomRay({ id: ID, p0_kpc: [0, 0, Number.NaN], p1_kpc: [0, 0, 50] }).ok, false);
    assert.equal(validateCustomRay({ id: ID, p0_kpc: [0, 0], p1_kpc: [0, 0, 50] }).ok, false);
    assert.equal(validateCustomRay(null).ok, false);
    const v = validateCustomRay({ id: ID, p0_kpc: [0, 0, -50], p1_kpc: [0, 0, 1e4] });
    assert.equal(v.ok, false);
    if (!v.ok) assert.match(v.error, /exceeds 395 kpc/);
  });

  test('entry keeps the exact endpoints and derives b, azimuth and inclination from them', () => {
    const e = customRayEntry({ id: ID, p0: [30, -100, 0], p1: [30, 100, 0] });
    assert.deepEqual(e.p0, [30, -100, 0]);
    assert.deepEqual(e.p1, [30, 100, 0]);
    assert.ok(Math.abs(e.b_kpc - 30) < 1e-9);
    assert.ok(Math.abs((e.azimuth_deg ?? -1) - 0) < 1e-9);
    assert.ok(Math.abs((e.inclination_deg ?? -1) - 90) < 1e-9);
    assert.equal(e.source, 'custom-two-point');
    // a lone custom ray owns the b Spectra shows; a lone non-custom entry still defers to the ray sliders
    assert.equal(localSurveyOwnsImpact([e]), true);
    assert.equal(localSurveyOwnsImpact([{ ...e, source: 'local-survey' }]), false);
    assert.equal(localSurveyOwnsImpact([]), false);
    rememberCustomRay(local.id, e);
    assert.equal(customRayFor(local.id, ID), e);
    assert.equal(customRayFor('other', ID), null);
  });

  test('castSightlineRay sends origin = p0, direction = unit(p1 - p0), length = |p1 - p0| to /api/ray/cast', async () => {
    const prev = globalThis.fetch;
    let url = '';
    let body: Record<string, any> = {};
    globalThis.fetch = (async (u: string, init: RequestInit) => {
      url = String(u);
      body = JSON.parse(String(init.body));
      return new Response(JSON.stringify({ error: 'stop here' }), { status: 500 });
    }) as typeof fetch;
    try {
      const p0: Vec3 = [-26.1, -9.3, 14.1];
      const p1: Vec3 = [39.4, -0.9, -20.5];
      const res = await castSightlineRay({
        engineMode: 'rust-local',
        object: local,
        ray: store.get().ray,
        controls: store.get().spectraControls,
        sightlineId: ID,
        rayEndpoints: { p0, p1 },
      });
      assert.match(url, /\/api\/ray\/cast$/);
      assert.equal(body.object_id, undefined, 'local casts must not ask for an object snapshot');
      const L = Math.hypot(p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]);
      assert.deepEqual(body.ray.origin_kpc, p0);
      assert.ok(Math.abs(body.ray.length_kpc - L) < 1e-12);
      body.ray.direction.forEach((d: number, i: number) => assert.ok(Math.abs(d - (p1[i] - p0[i]) / L) < 1e-12));
      // a failed server cast must never count as a real-cell custom ray
      assert.equal(customRayOutcome(res).ok, false);
    } finally {
      globalThis.fetch = prev;
    }
  });

  test('provenance: only a server cast on real cells (local or Hosted Option B) succeeds', () => {
    assert.equal(customRayOutcome({ source: 'rust-local', provenanceCapsule: capsule('ArepoTng') }).ok, true);
    const hostedOk = customRayOutcome({
      source: 'rust-local',
      serverSource: 'hosted_option_b',
      serverSynthetic: false,
      provenanceCapsule: capsule('ArepoTng'),
    });
    assert.equal(hostedOk.ok, true);
    assert.match(hostedOk.message, /Hosted Option B \(HF\)/);
    const hostedFallback = customRayOutcome({
      source: 'rust-local',
      serverSource: 'rust-object-local',
      serverSynthetic: true,
      provenanceCapsule: capsule('Synthetic'),
      fallbackReason: 'No Option B CGS1 gas bundle published yet',
    });
    assert.equal(hostedFallback.ok, false);
    assert.match(hostedFallback.message, /No Hosted Option B bundle yet/);
    assert.equal(customRayOutcome({ source: 'rust-local', provenanceCapsule: capsule('Synthetic') }).ok, false);
    assert.equal(customRayOutcome({ source: 'rust-local', provenanceCapsule: null }).ok, false);
    assert.equal(customRayOutcome({ source: 'synthetic', provenanceCapsule: capsule('ArepoTng') }).ok, false);
    assert.equal(customRayOutcome({ source: 'hosted-real' }).ok, false);
    assert.equal(customRayProvenanceLabel(1), 'Custom two-point ray on local cells');
  });

  test('hosted CGM catalog objects enable custom rays via Hosted Option B (HF), while Synthetic/ISM stay refused', () => {
    const hosted = { ...local, id: 'cgm-488530', hdf5Path: undefined, suite: 'TNG50-1' } as CosmicObject;
    const hostedSup = customRaySupport(hosted);
    assert.equal(hostedSup.ok, true);
    assert.match(hostedSup.text, /Hosted Option B \(HF\)/);
    assert.equal(customRaySupport({ ...local, suite: 'Synthetic' }).ok, false);
    assert.equal(customRaySupport({ ...local, scale: 'ISM', unit: 'pc' }).ok, false);
    assert.equal(customRaySupport({ ...hosted, scale: 'ISM', unit: 'pc' }).ok, false);
    const ok = customRaySupport(local);
    assert.equal(ok.ok, true);
    assert.match(ok.text, /cutout_slim_R400_sub488530/);
    assert.ok(CUSTOM_RAY_NEEDS_CELLS.length > 0);
  });

  test('2D projection draws the exact segment', () => {
    const p = projectEndpointsTo2DMap([30, -100, 5], [30, 100, 5], 'xy', 200);
    assert.ok(Math.abs(p.startNx - 0.15) < 1e-12 && Math.abs(p.startNy + 0.5) < 1e-12);
    assert.ok(Math.abs(p.endNx - 0.15) < 1e-12 && Math.abs(p.endNy - 0.5) < 1e-12);
    assert.ok(Math.abs(p.nx - 0.15) < 1e-12 && Math.abs(p.ny) < 1e-12);
    const q = projectEndpointsTo2DMap([30, -100, 5], [30, 100, 5], 'xz', 200);
    assert.ok(Math.abs(q.startNx - q.endNx) < 1e-12 && Math.abs(q.ny - 0.025) < 1e-12, 'edge-on collapses to a point');
  });

  test('unified3d mounts the shared picker and bridges it to the app', () => {
    const html = readFileSync(resolve(process.cwd(), '../portals/unified3d/index.html'), 'utf8');
    assert.match(html, /from "\/portals\/shared\/js\/picker\.js"/);
    assert.match(html, /attachTwoPointPickerUi\(viewer, box, bridge\)/);
    // picked points are box axes in the 3D world; the server's cells are in the disk frame
    assert.match(html, /type: "cgs:custom-ray", id, p0_kpc: worldToCells\(p0_kpc\), p1_kpc: worldToCells\(p1_kpc\)/);
    assert.match(html, /row\.source === "custom-two-point" && p0 && p1\) \{ p0 = cellsToWorld\(p0\); p1 = cellsToWorld\(p1\); \}/);
    assert.match(html, /msg\.type === "cgs:custom-ray-result"/);
    assert.match(html, /id="pill-two-point"/);
  });
});
