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
  hostedCustomRayMeta,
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
    // zero-length ray, ±Infinity, sparse array, non-object messages, and extreme finite values
    assert.equal(validateCustomRay({ id: ID, p0_kpc: [10, 20, 30], p1_kpc: [10, 20, 30] }).ok, false);
    assert.equal(validateCustomRay({ id: ID, p0_kpc: [0, 0, Number.POSITIVE_INFINITY], p1_kpc: [0, 0, 50] }).ok, false);
    assert.equal(validateCustomRay({ id: ID, p0_kpc: [0, 0, -50], p1_kpc: [0, Number.NEGATIVE_INFINITY, 50] }).ok, false);
    const sparse = [0, 0, 50];
    delete (sparse as unknown[])[1];
    assert.equal(validateCustomRay({ id: ID, p0_kpc: sparse, p1_kpc: [0, 0, -50] }).ok, false);
    assert.equal(validateCustomRay('cust_0123456789').ok, false);
    assert.equal(validateCustomRay(42).ok, false);
    assert.equal(validateCustomRay([ID, [0, 0, -50], [0, 0, 50]]).ok, false);
    assert.equal(validateCustomRay({ id: ID, p0_kpc: [-1e308, 0, 0], p1_kpc: [1e308, 0, 0] }).ok, false);
    const negZero = validateCustomRay({ id: ID, p0_kpc: [-0, 0, -10], p1_kpc: [0, -0, 10] });
    assert.equal(negZero.ok, true);
    if (negZero.ok) {
      assert.equal(Object.is(negZero.ray.p0[0], 0), true);
      assert.equal(Object.is(negZero.ray.p1[1], 0), true);
    }
  });

  test('customRayEntry hardens zero-length, non-finite, degenerate-b, and extreme rays', () => {
    const zeroLen = customRayEntry({ id: ID, p0: [30, 40, 0], p1: [30, 40, 0] });
    assert.equal(Number.isFinite(zeroLen.b_kpc), true);
    assert.ok(Math.abs(zeroLen.b_kpc - 50) < 1e-12);
    assert.equal(Number.isFinite(zeroLen.azimuth_deg), true);
    assert.equal(zeroLen.inclination_deg, 90);

    const zeroOrigin = customRayEntry({ id: ID, p0: [0, 0, 0], p1: [0, 0, 0] });
    assert.equal(zeroOrigin.b_kpc, 0);
    assert.equal(zeroOrigin.azimuth_deg, 0);
    assert.equal(zeroOrigin.inclination_deg, 90);

    const nonFinite = customRayEntry({ id: ID, p0: [NaN, 0, 0], p1: [Infinity, 0, 0] });
    assert.deepEqual(nonFinite.p0, [0, 0, 0]);
    assert.deepEqual(nonFinite.p1, [0, 0, 0]);
    assert.equal(nonFinite.b_kpc, 0);
    assert.equal(nonFinite.azimuth_deg, 0);
    assert.equal(nonFinite.inclination_deg, 90);

    const thruOriginZ = customRayEntry({ id: ID, p0: [0, 0, -100], p1: [0, 0, 100] });
    assert.equal(thruOriginZ.b_kpc, 0);
    assert.equal(thruOriginZ.azimuth_deg, 0);
    assert.equal(thruOriginZ.inclination_deg, 5);

    const thruOriginDiag = customRayEntry({ id: ID, p0: [-100, -100, 0], p1: [100, 100, 0] });
    assert.ok(thruOriginDiag.b_kpc < 1e-12);
    assert.ok((thruOriginDiag.azimuth_deg ?? -1) >= 0 && (thruOriginDiag.azimuth_deg ?? 360) < 360);

    const extreme = customRayEntry({ id: ID, p0: [-1e308, 0, 0], p1: [1e308, 0, 0] });
    assert.equal(extreme.b_kpc, 0);
    assert.equal(extreme.inclination_deg, 90);
    assert.equal(Number.isFinite(extreme.azimuth_deg), true);
    const extremeDiag = customRayEntry({ id: ID, p0: [-1.5e308, -1.5e308, 0], p1: [1.5e308, 1.5e308, 0] });
    assert.equal(Number.isFinite(extremeDiag.b_kpc), true);
    assert.ok(extremeDiag.b_kpc < 1e295);
    assert.equal(extremeDiag.inclination_deg, 90);
    assert.equal(Number.isFinite(extremeDiag.azimuth_deg), true);
    const hugeDiag = projectEndpointsTo2DMap([-1.5e308, -1.5e308, 0], [1.5e308, 1.5e308, 0], 'xy', 1e308);
    assert.equal(hugeDiag.inBounds, true);
    assert.ok(Math.abs(hugeDiag.nx) < 1e-14 && Math.abs(hugeDiag.ny) < 1e-14);
    assert.ok(Math.abs(hugeDiag.dirX - Math.SQRT1_2) < 1e-12 && Math.abs(hugeDiag.dirY - Math.SQRT1_2) < 1e-12);
    assert.equal(Object.is(customRayEntry({ id: ID, p0: [-0, 0, -10], p1: [0, -0, 10] }).p0?.[0], 0), true);

    const tinyNegY = customRayEntry({ id: ID, p0: [100, -1e-20, -10], p1: [100, -1e-20, 10] });
    assert.ok((tinyNegY.azimuth_deg ?? -1) >= 0 && (tinyNegY.azimuth_deg ?? 360) < 360);
  });

  test('deduplicates and ignores corrupt entries in ownership checks and cache lookups', () => {
    const surveyA = { ...customRayEntry({ id: 'cust_aaaaaaaaaa', p0: [10, -50, 0], p1: [10, 50, 0] }), source: 'local-survey' };
    const surveyB = { ...surveyA, id: 'cust_bbbbbbbbbb' };
    const customA = customRayEntry({ id: ID, p0: [10, -50, 0], p1: [10, 50, 0] });
    assert.equal(localSurveyOwnsImpact([surveyA, surveyA]), false);
    assert.equal(localSurveyOwnsImpact([surveyA, surveyB]), true);
    assert.equal(localSurveyOwnsImpact([customA, customA]), true);
    assert.equal(localSurveyOwnsImpact([null as any, undefined as any, [] as any]), false);
    assert.equal(localSurveyOwnsImpact(null as any), false);

    assert.equal(customRayProvenanceLabel(NaN), 'Custom two-point ray on local cells');
    assert.equal(customRayProvenanceLabel(Infinity), 'Custom two-point ray on local cells');
    assert.equal(customRayProvenanceLabel(-2), 'Custom two-point ray on local cells');
    assert.equal(customRayProvenanceLabel(1.9), 'Custom two-point ray on local cells');
    assert.equal(customRayProvenanceLabel(2.7), 'Custom two-point ray on local cells (2 rays this session)');
    assert.equal(hostedCustomRayMeta('simulation', NaN).provenanceLabel, 'Hosted Option B (HF) custom ray');
    assert.equal(hostedCustomRayMeta('simulation', 2.9).provenanceLabel, 'Hosted Option B (HF) custom ray (2 rays this session)');

    // delimiter collision resistance (`a|b` + `c` vs `a` + `b|c`)
    const e1 = { ...customA, id: 'c', b_kpc: 11 };
    const e2 = { ...customA, id: 'b|c', b_kpc: 22 };
    rememberCustomRay('a|b', e1);
    rememberCustomRay('a', e2);
    assert.equal(customRayFor('a|b', 'c'), e1);
    assert.equal(customRayFor('a', 'b|c'), e2);
    // corrupt entries are rejected and do not overwrite valid cached rays
    rememberCustomRay('a|b', { ...e1, b_kpc: NaN });
    rememberCustomRay('a|b', { ...e1, p0: [Infinity, 0, 0] });
    rememberCustomRay('a|b', { ...e1, azimuth_deg: NaN });
    rememberCustomRay('', e1);
    assert.equal(customRayFor('a|b', 'c'), e1);
    assert.equal(customRayFor('', 'c'), null);
    assert.equal(customRayFor('a|b', ''), null);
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
    assert.equal(hostedFallback.cells, 'procedural');
    assert.match(hostedFallback.message, /procedural stand-in, not simulation data/);
    // the explicit server field wins over a real-looking capsule
    const flagged = customRayOutcome({
      source: 'rust-local',
      provenanceCapsule: capsule('ArepoTng'),
      dataProvenance: 'procedural_stand_in',
    });
    assert.equal(flagged.ok, false);
    assert.equal(flagged.cells, 'procedural');
    assert.equal(
      customRayOutcome({ source: 'rust-local', provenanceCapsule: capsule('ArepoTng'), dataProvenance: 'hosted_precomputed_spectra' }).ok,
      false,
    );
    assert.equal(
      customRayOutcome({ source: 'rust-local', provenanceCapsule: capsule('ArepoTng'), dataProvenance: '   ' }).ok,
      false,
    );
    assert.equal(customRayOutcome({ source: 'rust-local', provenanceCapsule: capsule('Synthetic') }).ok, false);
    assert.equal(customRayOutcome({ source: 'rust-local', provenanceCapsule: null }).ok, false);
    assert.equal(customRayOutcome({ source: 'rust-local', provenanceCapsule: capsule('   ') }).ok, false);
    assert.equal(
      customRayOutcome({ source: 'rust-local', provenanceCapsule: capsule(123 as unknown as string) }).ok,
      false,
    );
    assert.equal(customRayOutcome(null as unknown as Parameters<typeof customRayOutcome>[0]).ok, false);
    assert.equal(customRayOutcome({ source: 'synthetic', provenanceCapsule: capsule('ArepoTng') }).ok, false);
    assert.equal(customRayOutcome({ source: 'hosted-real' }).ok, false);
    assert.equal(customRayProvenanceLabel(1), 'Custom two-point ray on local cells');
  });

  test('hosted CGM catalog objects enable custom rays via Hosted Option B (HF), while Synthetic/ISM stay refused', () => {
    const hosted = { ...local, id: 'cgm-488530', hdf5Path: undefined, suite: 'TNG50-1' } as CosmicObject;
    const hostedSup = customRaySupport(hosted);
    assert.equal(hostedSup.ok, true);
    assert.match(hostedSup.text, /simulation cells if hosted, else a procedural stand-in/);
    assert.ok(hostedSup.text.length <= 90, 'the note stays short');
    // before any cast the status line must not claim the rays use gas cells
    assert.doesNotMatch(hostedSup.text, /Rays cast via/);
    assert.doesNotMatch(hostedSup.text, /Option B|HF/, 'no internal names');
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
    const zeroSeg = projectEndpointsTo2DMap([10, 20, 0], [10, 20, 0], 'xy', 100);
    assert.equal(zeroSeg.dirX, 0);
    assert.equal(zeroSeg.dirY, 0);
    assert.ok(Math.abs(zeroSeg.nx - 0.1) < 1e-12 && Math.abs(zeroSeg.ny - 0.2) < 1e-12);
    const badPts = projectEndpointsTo2DMap([NaN, 0, 0], [0, Infinity, 0], 'xy', 100);
    assert.equal(badPts.inBounds, false);
    assert.equal(badPts.nx, 0);
    assert.equal(badPts.ny, 0);
    const badExtent = projectEndpointsTo2DMap([0.5, 0, 0], [0.5, 1, 0], 'xy', Infinity);
    assert.equal(badExtent.nx, 0.5);
    assert.equal(projectEndpointsTo2DMap([0.5, 0, 0], [0.5, 1, 0], 'xy', NaN).nx, 0.5);
    assert.equal(projectEndpointsTo2DMap([0.5, 0, 0], [0.5, 1, 0], 'xy', -50).nx, 0.5);
    const huge = projectEndpointsTo2DMap([-1e308, 0, 0], [1e308, 0, 0], 'xy', 1e308);
    assert.equal(huge.nx, 0);
    assert.equal(huge.ny, 0);
    assert.equal(huge.bNorm, 0);
    assert.equal(huge.dirX, 1);
    assert.equal(huge.dirY, 0);
    const tinyExtent = projectEndpointsTo2DMap([10, 0, 0], [20, 0, 0], 'xy', 1e-308);
    assert.equal(tinyExtent.inBounds, false);
    assert.equal(Number.isFinite(tinyExtent.nx), true);
    assert.equal(Number.isFinite(tinyExtent.bNorm), true);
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

  describe('hosted custom rays report what the server actually cast on', () => {
    const hostedObj = (id: string) =>
      ({ ...local, id, name: `Hosted ${id}`, hdf5Path: undefined, suite: 'TNG50-1' }) as CosmicObject;
    const spectra = [{ name: 'H I 1216', velocity_kms: [0, 1], flux_true: [1, 0.9], flux_observed: [1, 0.9] }];
    const p0: Vec3 = [20, -100, 0];
    const p1: Vec3 = [20, 100, 0];
    const run = async (obj: CosmicObject, routes: Record<string, () => Response>) => {
      const prev = globalThis.fetch;
      const calls: string[] = [];
      globalThis.fetch = (async (u: string) => {
        const path = new URL(String(u), 'http://x').pathname;
        calls.push(path);
        const route = routes[path];
        return route ? route() : new Response(JSON.stringify({ error: 'no route' }), { status: 404 });
      }) as typeof fetch;
      try {
        const res = await castSightlineRay({
          engineMode: 'hf-cloud',
          object: obj,
          ray: store.get().ray,
          controls: store.get().spectraControls,
          sightlineId: ID,
          customRay: true,
          rayEndpoints: { p0, p1 },
        });
        return { res, calls };
      } finally {
        globalThis.fetch = prev;
      }
    };
    const json = (body: unknown, status = 200) => () =>
      new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

    test('no Option B bundle: procedural stand-in, and every label says so', async () => {
      const obj = hostedObj('cgm-test-procedural-1');
      const { res, calls } = await run(obj, {
        '/api/hosted/raycast': json(
          { available: false, source: 'hosted_option_b_unavailable', fallback_reason: 'No Option B CGS1 gas bundle published', error: '404' },
          404,
        ),
        '/api/spectrum': json({
          source: 'rust-object-local',
          snapshot_source: `rust-object:${obj.id}`,
          synthetic: true,
          data_provenance: 'procedural_stand_in',
          provenance: { snapshot_format: 'Synthetic' },
          spectra,
        }),
      });
      assert.deepEqual(calls, ['/api/hosted/raycast', '/api/spectrum']);
      assert.equal(res.dataProvenance, 'procedural_stand_in');
      assert.equal(res.serverSynthetic, true);
      const out = customRayOutcome(res);
      assert.equal(out.ok, false);
      assert.equal(out.cells, 'procedural');
      assert.match(out.message, /No Hosted Option B \(HF\) gas cells \(No Option B CGS1 gas bundle published\)/);
      const status = customRaySupport(obj, out.cells);
      assert.equal(status.ok, true, 'picker stays usable after a procedural cast');
      assert.match(status.text, /procedural stand-in, not simulation cells/);
      assert.doesNotMatch(status.text, /cast on Hosted Option B/);
      const meta = hostedCustomRayMeta(out.cells, 1);
      assert.match(meta.provenanceLabel, /Procedural stand-in/);
      assert.equal(meta.cacheStatus, 'PROCEDURAL-STAND-IN');
    });

    test('explicit data_provenance wins even if synthetic is missing or false', async () => {
      const obj = hostedObj('cgm-test-procedural-2');
      const { res } = await run(obj, {
        '/api/spectrum': json({
          source: 'rust-object-local',
          synthetic: false,
          data_provenance: 'procedural_stand_in',
          provenance: { snapshot_format: 'ArepoTng' },
          spectra,
        }),
      });
      assert.equal(res.serverSynthetic, true);
      assert.equal(customRayOutcome(res).cells, 'procedural');
    });

    test('Option B bundle published: real gas cells, and every label says so', async () => {
      const obj = hostedObj('cgm-test-real-1');
      const { res, calls } = await run(obj, {
        '/api/hosted/raycast': json({
          available: true,
          source: 'hosted_option_b',
          snapshot_source: 'https://huggingface.co/datasets/tanmay-starslab/x/resolve/main/gas.cgs1',
          bundle_url: 'https://huggingface.co/datasets/tanmay-starslab/x/resolve/main/gas.cgs1',
          synthetic: false,
          data_provenance: 'simulation_cells',
          provenance: { snapshot_format: 'ArepoTng' },
          spectra,
        }),
      });
      assert.deepEqual(calls, ['/api/hosted/raycast'], 'a real hosted cast must not fall through to /api/spectrum');
      assert.equal(res.dataProvenance, 'simulation_cells');
      const out = customRayOutcome(res);
      assert.equal(out.ok, true);
      assert.equal(out.cells, 'simulation');
      assert.match(out.message, /Hosted Option B \(HF\) ArepoTng gas cells/);
      assert.match(customRaySupport(obj, out.cells).text, /^Last ray: hosted simulation cells/);
      const meta = hostedCustomRayMeta(out.cells, 2);
      assert.equal(meta.provenanceLabel, 'Hosted Option B (HF) custom ray (2 rays this session)');
      assert.equal(meta.cacheStatus, 'HOSTED-OPTION-B');
      // before the response arrives nothing is claimed
      assert.equal(hostedCustomRayMeta(undefined, 1).cacheStatus, 'PENDING');
      assert.equal(hostedCustomRayMeta(null, 1).cacheStatus, 'UNCONFIRMED');
    });

    test('every suite in the catalog: sends its own baseUrl, labels real cells and the 404 stand-in', async () => {
      const catalog = JSON.parse(
        readFileSync(resolve(process.cwd(), 'src/data/catalog_901.json'), 'utf8'),
      ) as Array<{ id: string; suite: string; scale: string; baseUrl?: string }>;
      const first = new Map<string, (typeof catalog)[number]>();
      for (const o of catalog) if (o.scale === 'CGM' && !first.has(o.suite)) first.set(o.suite, o);
      assert.ok(first.size >= 14, `suites: ${[...first.keys()].join(', ')}`);
      const prev = globalThis.fetch;
      try {
        for (const [suite, c] of first) {
          const obj = { ...hostedObj(c.id), suite, baseUrl: c.baseUrl } as CosmicObject;
          assert.equal(customRaySupport(obj).ok, true, `${suite} must allow custom rays`);
          for (const real of [true, false]) {
            let sentBase: unknown;
            globalThis.fetch = (async (u: string, init?: RequestInit) => {
              const path = new URL(String(u), 'http://x').pathname;
              if (path === '/api/hosted/raycast') {
                sentBase = JSON.parse(String(init?.body)).base_url;
                return real
                  ? new Response(
                      JSON.stringify({ source: 'hosted_option_b', synthetic: false, data_provenance: 'simulation_cells', provenance: { snapshot_format: 'ArepoTng' }, spectra }),
                      { status: 200, headers: { 'content-type': 'application/json' } },
                    )
                  : new Response(JSON.stringify({ available: false, fallback_reason: 'no bundle' }), { status: 404 });
              }
              return new Response(
                JSON.stringify({ source: 'rust-object-local', synthetic: true, data_provenance: 'procedural_stand_in', provenance: { snapshot_format: 'Synthetic' }, spectra }),
                { status: 200, headers: { 'content-type': 'application/json' } },
              );
            }) as typeof fetch;
            const res = await castSightlineRay({
              engineMode: 'hf-cloud', object: obj, ray: store.get().ray, controls: store.get().spectraControls,
              sightlineId: ID, customRay: true, rayEndpoints: { p0, p1 },
            });
            assert.equal(sentBase, c.baseUrl, `${suite}: catalog baseUrl must reach the server`);
            assert.equal(customRayOutcome(res).cells, real ? 'simulation' : 'procedural', suite);
          }
        }
      } finally {
        globalThis.fetch = prev;
      }
    });

    test('a hosted response flagged procedural is not accepted as real cells', async () => {
      const obj = hostedObj('cgm-test-mixed-1');
      const { calls } = await run(obj, {
        '/api/hosted/raycast': json({
          source: 'hosted_option_b',
          synthetic: false,
          data_provenance: 'procedural_stand_in',
          provenance: { snapshot_format: 'ArepoTng' },
          spectra,
        }),
        '/api/spectrum': json({ source: 'rust-object-local', synthetic: true, data_provenance: 'procedural_stand_in', provenance: { snapshot_format: 'Synthetic' }, spectra }),
      });
      assert.deepEqual(calls, ['/api/hosted/raycast', '/api/spectrum']);
    });
  });
});
