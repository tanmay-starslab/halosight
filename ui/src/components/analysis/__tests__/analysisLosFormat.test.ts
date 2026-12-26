import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildDopplerProfileSignature,
  buildDopplerRayProfilePayload,
  type CastRayEnds,
  type DopplerRayProfilePayload,
  buildLosVelocityHighlight,
  buildPhaseVelocityHighlight,
  computeLosPathBounds,
  computeLosStateAxisRanges,
  computeLosVelocityBounds,
  formatLosClosestApproachTag,
  formatLosHoverTooltip,
  formatLosToolbarMeta,
} from '../analysisLosFormat';
import type { AnalysisViewUpdate, LosProfileSample } from '../analysisTypes';
import type { CosmicObject, PhaseParcelPoint } from '../../../types';

const sampleObj: CosmicObject = {
  id: 'tng50_halo_0',
  name: 'TNG50-1 Halo 0',
  scale: 'CGM',
  suite: 'TNG50-1',
  redshift: 0.0,
  massLabel: '10^12.1 M_sun',
  r200c: 215,
  boxSize: 400,
  unit: 'kpc',
  cells: 500000,
};

function makeSample(overrides: Partial<LosProfileSample> = {}): LosProfileSample {
  return {
    s_kpc: 0,
    log_nh: -3.2,
    log_t: 5.1,
    log_z: -0.6,
    v_los_kms: 45,
    ...overrides,
  };
}

const safeFrac = (v: number): number => Number(v.toFixed(4));

describe('analysisLosFormat', () => {
  it('computeLosPathBounds derives bounds from samples or falls back to object/default bounds', () => {
    const samples = [makeSample({ s_kpc: -120 }), makeSample({ s_kpc: 145 })];
    assert.deepEqual(computeLosPathBounds(samples, sampleObj), { sMin: -120, sMax: 145 });

    const fallbackObj = computeLosPathBounds([], sampleObj);
    assert.ok(fallbackObj.sMin < 0 && fallbackObj.sMax > 0);
    assert.equal(fallbackObj.sMin, -fallbackObj.sMax);

    assert.deepEqual(computeLosPathBounds([], null), { sMin: -200, sMax: 200 });
  });

  it('computeLosStateAxisRanges auto-scales n_H and keeps 10^4 K & 10^5.5 K bands visible', () => {
    const empty = computeLosStateAxisRanges([]);
    assert.ok(empty.nhMax - empty.nhMin >= 2.2);
    assert.ok(empty.tMin <= 3.75 && empty.tMax >= 6.2);

    const tight = computeLosStateAxisRanges([
      makeSample({ log_nh: -3.0, log_t: 4.9 }),
      makeSample({ log_nh: -2.9, log_t: 5.0 }),
    ]);
    assert.ok(tight.nhMax - tight.nhMin >= 2.2);
    assert.ok(tight.tMin <= 3.75 && tight.tMax >= 6.2);
  });

  it('computeLosVelocityBounds snaps symmetrically around v = 0 km/s', () => {
    const small = computeLosVelocityBounds([makeSample({ v_los_kms: 30 })], 200);
    assert.equal(small.vMin, -small.vMax);
    assert.equal(small.vLim, 100);

    const large = computeLosVelocityBounds([makeSample({ v_los_kms: -420 })], 500);
    assert.equal(large.vMin, -500);
    assert.equal(large.vMax, 500);
  });

  it('buildDopplerRayProfilePayload downsamples >128 samples while preserving cloud peaks and both ends', () => {
    const ray: CastRayEnds = { p0: [3, 0, -150], p1: [3, 0, 150] };
    assert.equal(buildDopplerRayProfilePayload([], ray, null, false), null);
    assert.equal(buildDopplerRayProfilePayload([makeSample()], ray, null, false), null);

    const dense: LosProfileSample[] = [];
    for (let i = 0; i < 300; i++) {
      dense.push(
        makeSample({
          s_kpc: -150 + i,
          log_nh: i === 51 ? -1.2 : -4.5,
          log_t: 4.2,
          v_los_kms: -100 + i * 0.7,
          isCloudPeak: i === 51,
        }),
      );
    }

    const payload = buildDopplerRayProfilePayload(dense, ray, 'sl-0042', true, 128);
    assert.ok(payload !== null);
    assert.equal(payload.sightlineId, 'sl-0042');
    assert.equal(payload.source, 'salsa-los');
    assert.equal(payload.vMaxKms, 250);
    assert.ok(payload.parcels.length <= 129);
    assert.ok(payload.parcels.some((p) => p.log_nh === -1.2), 'must preserve cloud peak cell');
    assert.equal(payload.parcels[0].s_frac, 0);
    assert.equal(payload.parcels[payload.parcels.length - 1].s_frac, safeFrac(299 / 300));

    const sig = buildDopplerProfileSignature(payload);
    assert.ok(sig.startsWith('sl-0042|salsa-los|'));
  });

  it('places partly covered gas where it lies on the cast ray, in either direction', () => {
    // a ray 3000 kpc long that passes closest to the centre at 1800 kpc; gas from +100 to +400 kpc only
    const gas = [100, 200, 400].map((s) => makeSample({ s_kpc: s, v_los_kms: s / 10 }));
    const ray: CastRayEnds = { p0: [50, -1800, 0], p1: [50, 1200, 0] };
    const got = buildDopplerRayProfilePayload(gas, ray, null, true)!;
    assert.deepEqual(got.parcels.map((p) => [p.s_frac, p.v_los_kms]), [[safeFrac(1900 / 3000), 10], [safeFrac(2000 / 3000), 20], [safeFrac(2200 / 3000), 40]]);
    assert.deepEqual([got.p0, got.p1], [ray.p0, ray.p1]);
    // the same gas from the other end: positions along the ray and velocities change sign, the place in space stays
    const back = buildDopplerRayProfilePayload(gas.map((g) => ({ ...g, s_kpc: -g.s_kpc, v_los_kms: -g.v_los_kms })).reverse(), { p0: ray.p1, p1: ray.p0 }, null, true)!;
    const y = (r: DopplerRayProfilePayload) => r.parcels.map((p) => Math.round(r.p0[1] + (r.p1[1] - r.p0[1]) * p.s_frac));
    assert.deepEqual(y(back).reverse(), y(got));
    assert.deepEqual(y(got), [100, 200, 400]);
    // samples of another ray, or no ray: nothing to draw
    assert.equal(buildDopplerRayProfilePayload(gas, { p0: [0, 0, -50], p1: [0, 0, 50] }, null, true), null);
    assert.equal(buildDopplerRayProfilePayload(gas, null, null, true), null);
    assert.notEqual(buildDopplerProfileSignature(got), buildDopplerProfileSignature({ ...got, p0: ray.p1, p1: ray.p0 }));
  });

  it('formatLosHoverTooltip formats finite values and guards NaN/Infinity cleanly', () => {
    const ok = formatLosHoverTooltip(
      makeSample({ s_kpc: 0.42, v_los_kms: 82.4, log_nh: -2.345, log_t: 4.123, log_z: 0.15, ionTag: 'MgII' }),
    );
    assert.equal(ok, 's=+0.42 kpc  v=+82 km/s [MgII]\nlog nH=-2.35  log T=4.12  log Z=+0.15');

    const bad = formatLosHoverTooltip(
      makeSample({ s_kpc: Number.NaN, v_los_kms: Number.POSITIVE_INFINITY, log_nh: Number.NaN, log_t: Number.NaN, log_z: Number.NaN }),
    );
    assert.ok(!bad.includes('NaN') && !bad.includes('Infinity'));
    assert.ok(bad.includes('s=\u2014 kpc'));
    assert.ok(bad.includes('v=\u2014 km/s'));
  });

  it('formatLosClosestApproachTag uses hosted bKpc when finite and falls back to ray.impactB', () => {
    const hostedTag = formatLosClosestApproachTag(sampleObj, 0.5, 4.5);
    assert.ok(hostedTag.startsWith('s = 0 (b = '));
    assert.ok(hostedTag.includes('4.5'));

    const rayTag = formatLosClosestApproachTag(sampleObj, 0.25, null);
    assert.ok(rayTag.startsWith('s = 0 (b = '));
    assert.notEqual(rayTag, hostedTag);
  });

  it('formatLosToolbarMeta formats LOS, local SALSA survey, hosted catalog, and multi-ray modes', () => {
    const baseUpdate = {
      state: { activeObject: sampleObj, ray: { impactB: 0.3 } },
      activeHosted: { sid: 's001', bKpc: 55.2 },
    } as unknown as AnalysisViewUpdate;

    const losMeta = formatLosToolbarMeta({
      update: baseUpdate,
      losFromSalsa: true,
      analysisMode: 'los',
      losSampleCount: 184,
      radialPointCount: 0,
      hasActiveCatalog: false,
      localSurveyMeta: null,
      localSurveyObjectId: null,
    });
    assert.equal(losMeta.sourceText, 'Simulation LOS Trace');
    assert.equal(losMeta.rayMetaText, 'b = 55.2 kpc');
    assert.equal(losMeta.rayMetaTipTitle, 'Sightline s001');
    assert.equal(losMeta.countPillText, '184 Voronoi cells');

    const surveyMeta = formatLosToolbarMeta({
      update: baseUpdate,
      losFromSalsa: false,
      analysisMode: 'radial-phase',
      losSampleCount: 0,
      radialPointCount: 64,
      hasActiveCatalog: true,
      localSurveyMeta: { nRays: 64, elapsedMs: 1450 },
      localSurveyObjectId: sampleObj.id,
    });
    assert.equal(surveyMeta.countPillText, '64 rays (1.45s)');

    const estMeta = formatLosToolbarMeta({
      update: baseUpdate,
      losFromSalsa: false,
      analysisMode: 'radial-phase',
      losSampleCount: 0,
      radialPointCount: 40,
      hasActiveCatalog: true,
      localSurveyMeta: null,
      localSurveyObjectId: null,
    });
    assert.equal(estMeta.countPillText, '40 sightlines');

    const multiMeta = formatLosToolbarMeta({
      update: null,
      losFromSalsa: false,
      analysisMode: 'radial-phase',
      losSampleCount: 0,
      radialPointCount: 11,
      hasActiveCatalog: false,
      localSurveyMeta: null,
      localSurveyObjectId: null,
    });
    assert.equal(multiMeta.rayMetaText, '');
    assert.equal(multiMeta.countPillText, 'This ray only');
  });

  it('buildLosVelocityHighlight and buildPhaseVelocityHighlight build normalized event payloads', () => {
    const losRes = buildLosVelocityHighlight(
      makeSample({ s_kpc: 50, v_los_kms: -64.256, log_nh: -3.1234, log_t: 5.4567, log_z: -0.7891 }),
      { sMin: -100, sMax: 100 },
      500,
    );
    assert.equal(losRes.detail.active, true);
    assert.equal(losRes.detail.t, 0.75);
    assert.equal(losRes.detail.v_kms, -64.26);
    assert.equal(losRes.detail.ion, 'LOS s=+50.0 kpc');
    assert.equal(losRes.eventDetail.s, 0.75);
    assert.equal(losRes.eventDetail.velWindow, 500);

    const parcel: PhaseParcelPoint = {
      logNh: -2.456,
      logT: 4.321,
      logZ: -0.512,
      vLosKms: 112.346,
      dlKpc: 1.2,
      weight: 0.8,
      ionTag: 'OVI',
    };
    const phaseRes = buildPhaseVelocityHighlight(parcel, 'OVI');
    assert.equal(phaseRes.eventDetail.vLosKms, 112.35);
    assert.equal(phaseRes.eventDetail.v_kms, 112.35);
    assert.equal(phaseRes.eventDetail.source, 'phase-diagram');
    assert.equal(phaseRes.eventDetail.ion, 'OVI');
    assert.equal(phaseRes.sig, '112.35|OVI|4.32|-2.46');
  });
});
