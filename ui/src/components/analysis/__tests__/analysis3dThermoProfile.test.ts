import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildRayCastRequestPayload,
  buildRaySampleSignature,
  computeRayCastGeometry,
  getLosTemperatureReferenceBands,
  parseRustRayThermodynamicSamples,
  resolveLosStateHeaderLayout,
} from '../analysis3dThermoProfile';
import type { AnalysisViewUpdate, RawRayCellSample } from '../analysisTypes';
import type { HostedCatalog } from '../../../api/client';

function makeUpdate(overrides: Partial<AnalysisViewUpdate> = {}): AnalysisViewUpdate {
  return {
    state: {
      engineMode: 'rust-backend',
      activeObject: {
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
      },
      ray: {
        impactB: 0.35,
        azimuthDeg: 44.6,
        inclinationDeg: 60.4,
      },
      spectraControls: {
        velWindow: 450,
        rUV: 20000,
        snr: 30,
      },
    } as unknown as AnalysisViewUpdate['state'],
    activeHosted: {
      sid: 'ray_007',
      bKpc: 70,
      azimuthDeg: 45,
    } as unknown as AnalysisViewUpdate['activeHosted'],
    spectra: [],
    lastSource: 'rust-local',
    lastProvenance: 'test',
    ...overrides,
  };
}

describe('analysis3dThermoProfile', () => {
  it('buildRaySampleSignature builds a deterministic pipe-delimited cache key', () => {
    const u = makeUpdate();
    assert.equal(buildRaySampleSignature(u), 'rust-backend|tng50_halo_0|ray_007|0.3500|45|60');

    const uNoHosted = makeUpdate({ activeHosted: null });
    assert.equal(
      buildRaySampleSignature(uNoHosted),
      'rust-backend|tng50_halo_0||0.3500|45|60',
    );
  });

  it('computeRayCastGeometry computes unit direction and honors local survey p0->p1 endpoints', () => {
    const u = makeUpdate();
    const geom = computeRayCastGeometry({
      update: u,
      optimisticSid: null,
      localSurveyCatalog: null,
      localSurveyObjectId: null,
    });
    const dirNorm = Math.hypot(...geom.rayDir);
    assert.ok(Math.abs(dirNorm - 1) < 1e-9);
    assert.ok(geom.rayLengthKpc > 0);
    assert.ok(Math.abs(geom.rayLengthKpc - geom.halfLenKpc * 2) < 1e-9);

    const localCatalog = {
      entries: [
        {
          id: 'ray_007',
          p0: [10, 20, 30],
          p1: [10, 20, 130],
        },
      ],
    } as unknown as HostedCatalog;

    const surveyGeom = computeRayCastGeometry({
      update: u,
      optimisticSid: 'ray_007',
      localSurveyCatalog: localCatalog,
      localSurveyObjectId: 'tng50_halo_0',
    });
    assert.deepEqual(surveyGeom.originKpc, [10, 20, 30]);
    assert.deepEqual(surveyGeom.rayDir, [0, 0, 1]);
    assert.equal(surveyGeom.rayLengthKpc, 100);
  });

  it('buildRayCastRequestPayload populates ray, model, and synthesis parameters', () => {
    const u = makeUpdate();
    const geom = computeRayCastGeometry({
      update: u,
      optimisticSid: null,
      localSurveyCatalog: null,
      localSurveyObjectId: null,
    });
    const payload = buildRayCastRequestPayload(geom, 'c23-fg20', u.state.spectraControls);
    assert.equal(payload.model, 'c23-fg20');
    assert.equal(payload.ray.num_samples, 256);
    assert.equal(payload.synthesis.v_min_kms, -450);
    assert.equal(payload.synthesis.v_max_kms, 450);
    assert.equal(payload.synthesis.resolving_power, 20000);
    assert.equal(payload.synthesis.snr, 30);
    assert.equal(payload.synthesis.run_voigt_fit, false);
    assert.equal(payload.include_samples, true);
  });

  it('parseRustRayThermodynamicSamples handles linear/log fields, clamping, sorting, and explicit LOS override', () => {
    const raw: RawRayCellSample[] = [
      {
        nh_cm3: 1e-3,
        temp_k: 1e5,
        z_zsun: 100, // log10 = 2.0 -> clamped to 0.8
        dl_kpc: 2.0,
        v_los_kms: 85,
        s_kpc: 250,
      },
      {
        log_nh: -4.2,
        log_t: 6.1,
        log_z: -5.0, // clamped to -3.0
        dl_kpc: 0, // clamped to 1e-4
        v_los_kms: -40,
        s_kpc: 50,
      },
      {
        // invalid sample skipped
        nh_cm3: -1,
        temp_k: NaN,
      },
    ];

    const parsed = parseRustRayThermodynamicSamples(raw, 150, undefined);
    assert.equal(parsed.phaseParcels.length, 2);
    assert.ok(Math.abs(parsed.phaseParcels[0].logNh - -3.0) < 1e-9);
    assert.ok(Math.abs(parsed.phaseParcels[0].logT - 5.0) < 1e-9);
    assert.equal(parsed.phaseParcels[0].logZ, 0.8);
    assert.equal(parsed.phaseParcels[1].logZ, -3.0);
    assert.equal(parsed.phaseParcels[1].dlKpc, 1e-4);

    // LOS samples derived from rawSamples are centered by -halfLenKpc and sorted ascending by s_kpc
    assert.equal(parsed.losSamples.length, 2);
    assert.equal(parsed.losSamples[0].s_kpc, -100);
    assert.equal(parsed.losSamples[1].s_kpc, 100);

    // Explicit LOS profile takes precedence over derived samples
    const withExplicit = parseRustRayThermodynamicSamples(raw, 150, [
      { s_kpc: -20, log_nh: -2.5, log_t: 4.1, log_z: -0.3, v_los_kms: 12 },
    ]);
    assert.equal(withExplicit.losSamples.length, 1);
    assert.equal(withExplicit.losSamples[0].s_kpc, -20);
  });

  it('getLosTemperatureReferenceBands returns Cool (10^4 K) and Warm-Hot (10^5.5 K) bands', () => {
    const bands = getLosTemperatureReferenceBands({
      losCoolBandFill: 'cool-fill',
      losCoolBandStroke: 'cool-stroke',
      losCoolBandText: 'cool-text',
      losWarmBandFill: 'warm-fill',
      losWarmBandStroke: 'warm-stroke',
      losWarmBandText: 'warm-text',
    });
    assert.equal(bands.length, 2);
    assert.equal(bands[0].mid, 4.0);
    assert.equal(bands[0].fill, 'cool-fill');
    assert.equal(bands[1].mid, 5.5);
    assert.equal(bands[1].stroke, 'warm-stroke');
  });

  it('resolveLosStateHeaderLayout falls back cleanly from full to mid to short title as width shrinks', () => {
    const measure = (t: string) => t.length * 7;

    const wide = resolveLosStateHeaderLayout({
      losFromSalsa: true,
      plotX: 60,
      rightEdge: 600,
      legendW: 140,
      measureTitleWidth: measure,
    });
    assert.equal(wide.showLegend, true);
    assert.match(wide.chosenTitle, /Simulation LOS Trace/);

    const medium = resolveLosStateHeaderLayout({
      losFromSalsa: true,
      plotX: 60,
      rightEdge: 440,
      legendW: 140,
      measureTitleWidth: measure,
    });
    assert.equal(medium.showLegend, true);
    assert.match(medium.chosenTitle, /Simulation Trace/);

    const narrow = resolveLosStateHeaderLayout({
      losFromSalsa: false,
      plotX: 60,
      rightEdge: 220,
      legendW: 140,
      measureTitleWidth: measure,
    });
    assert.equal(narrow.showLegend, false);
    assert.equal(narrow.chosenTitle, '1D Sightline Gas State');
  });
});
