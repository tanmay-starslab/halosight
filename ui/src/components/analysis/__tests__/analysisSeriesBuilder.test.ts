import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { HostedCatalog, HostedSightlineEntry } from '../../../api/client';
import type { PinnedComparisonRef } from '../../../state/comparison';
import type { CosmicObject, IonSpectrum } from '../../../types';
import {
  buildDopplerRayProfile,
  buildIonIonPointsSeries,
  buildRadialPointsSeries,
  buildRefRadialPoints,
  buildSynthesizedLosProfile,
  buildSynthesizedPhaseParcels,
  getActiveSpectrumLogN,
  getFallbackIonParams,
} from '../analysisSeriesBuilder';

const CGM_OBJ: CosmicObject = {
  id: 'tng50-cgm-01',
  name: 'TNG50 Halo 01',
  scale: 'CGM',
  suite: 'TNG50',
  redshift: 0.2,
  massLabel: '10^12 Msun',
  boxSize: 400,
  unit: 'kpc',
  cells: 50000,
  r200c: 210,
  m200c: 1.2e12,
};

const RAY = { impactB: 0.35, azimuthDeg: 42, inclinationDeg: 60 };

const SPECTRA: IonSpectrum[] = [
  {
    ionId: 'OVI_1032',
    label: 'OVI 1032',
    band: 'UV',
    wavelengthA: 1031.926,
    logNTotal: 14.35,
    ewMilliA: 180,
    velocity: new Float32Array([-100, 0, 100]),
    intrinsic: new Float32Array([1, 0.4, 1]),
    noisy: new Float32Array([1, 0.4, 1]),
    voigtFit: new Float32Array([1, 0.4, 1]),
    components: [{ vCenter: -25, logN: 14.35, bDoppler: 32 }],
  },
  {
    ionId: 'HI_1216',
    label: 'HI 1216',
    band: 'UV',
    wavelengthA: 1215.67,
    logNTotal: 16.2,
    ewMilliA: 650,
    velocity: new Float32Array([-100, 0, 100]),
    intrinsic: new Float32Array([1, 0.1, 1]),
    noisy: new Float32Array([1, 0.1, 1]),
    voigtFit: new Float32Array([1, 0.1, 1]),
    components: [{ vCenter: 15, logN: 16.2, bDoppler: 22 }],
  },
];

const ION_META = new Map([
  ['OVI_1032', { logTpeak: 5.45 }],
  ['HI_1216', { logTpeak: 4.1 }],
]);

function assertClose(actual: number, expected: number, eps = 1e-6): void {
  assert.ok(Math.abs(actual - expected) <= eps, `Expected ${actual} to be close to ${expected}`);
}

describe('analysisSeriesBuilder', () => {
  it('computes scale- and ion-dependent fallback radial parameters', () => {
    const hiCgm = getFallbackIonParams('HI', 'CGM', 4.1);
    const oviIcm = getFallbackIonParams('OVI', 'ICM', 5.45);
    const oviiIcm = getFallbackIonParams('OVII', 'ICM', 6.3);
    assert.equal(hiCgm.baseLogN0, 18.8);
    assert.equal(hiCgm.slope, 3.8);
    assert.equal(oviIcm.scaleOffset, -0.75);
    assert.equal(oviiIcm.scaleOffset, 0.95);
  });

  it('resolves active spectrum total logN by ionId or prefix', () => {
    assert.equal(getActiveSpectrumLogN(SPECTRA, 'OVI', 'OVI_1032'), 14.35);
    assert.equal(getActiveSpectrumLogN(SPECTRA, 'HI'), 16.2);
    assert.equal(getActiveSpectrumLogN(SPECTRA, 'MgII', 'MgII_2796'), null);
  });

  it('synthesizes deterministic 220-point LOS profiles and builds Doppler ray profiles', () => {
    const los1 = buildSynthesizedLosProfile({
      activeObject: CGM_OBJ,
      ray: RAY,
      activeHosted: null,
      spectra: SPECTRA,
      catalogR200Kpc: 210,
      ionMetaById: ION_META,
    });
    const los2 = buildSynthesizedLosProfile({
      activeObject: CGM_OBJ,
      ray: RAY,
      activeHosted: null,
      spectra: SPECTRA,
      catalogR200Kpc: 210,
      ionMetaById: ION_META,
    });
    assert.equal(los1.length, 220);
    assert.deepEqual(los1, los2);
    assert.ok(los1[0].s_kpc < 0);
    assert.ok(los1[219].s_kpc > 0);

    const doppler = buildDopplerRayProfile(los1, 'sid-01', false);
    assert.ok(doppler !== null);
    assert.equal(doppler.source, 'hosted-los');
    assert.ok(doppler.parcels.length <= 129);
    assert.ok(doppler.parcels[0].s_frac >= 0);
    assertClose(doppler.parcels[doppler.parcels.length - 1].s_frac, 1, 1e-2);
    assert.equal(buildDopplerRayProfile([], null, true), null);
  });

  it('synthesizes deterministic multiphase phase-space parcels with Voigt component anchors', () => {
    const parcels = buildSynthesizedPhaseParcels({
      activeObject: CGM_OBJ,
      ray: RAY,
      activeHosted: null,
      spectra: SPECTRA,
      catalogR200Kpc: 210,
      ionMetaById: ION_META,
    });
    assert.ok(parcels.length > 95);
    const componentAnchors = parcels.filter((p) => p.isComponent);
    assert.equal(componentAnchors.length, 2);
    for (const p of parcels) {
      assert.equal(Number.isFinite(p.logNh), true);
      assert.equal(Number.isFinite(p.logT), true);
    }
  });

  it('builds radial and ion-ion series from hosted catalogs and fallback multi-ray samples', () => {
    const catalog: HostedCatalog = {
      galaxy: { R200c_kpc: 210 },
      entries: [
        {
          id: 's01',
          b_kpc: 45,
          azimuth_deg: 30,
          inclination_deg: 70,
          orientation: 'edge-on',
          logN: { OVI: 14.4, HI: 16.5 },
        } as HostedSightlineEntry,
        {
          id: 's02',
          b_kpc: 120,
          azimuth_deg: 80,
          orientation: 'face-on',
          logN: { OVI: 13.7, HI: 14.9 },
        } as HostedSightlineEntry,
      ],
    } as HostedCatalog;

    const radialCat = buildRadialPointsSeries({
      activeObject: CGM_OBJ,
      ray: RAY,
      ionKey: 'OVI',
      ionOpt: { key: 'OVI', ionId: 'OVI_1032', logTpeak: 5.45 },
      activeSid: 's01',
      activeCatalog: catalog,
      activeSpectrumLogN: 14.35,
      estimateMissingIon: () => null,
      deriveAzimuthDeg: (e) => e.azimuth_deg ?? 0,
      orientationToIncDeg: () => 45,
    });
    assert.equal(radialCat.fromCatalog, true);
    assert.equal(radialCat.points.length, 2);
    assert.equal(radialCat.points[0].isActive, true);

    const ionIonCat = buildIonIonPointsSeries({
      activeObject: CGM_OBJ,
      ray: RAY,
      ionX: 'HI',
      ionY: 'OVI',
      ionOptX: { key: 'HI', ionId: 'HI_1216', logTpeak: 4.1 },
      ionOptY: { key: 'OVI', ionId: 'OVI_1032', logTpeak: 5.45 },
      activeSid: 's01',
      activeCatalog: catalog,
      radialPoints: radialCat.points,
      activeSpectrumLogNX: 16.2,
      activeSpectrumLogNY: 14.35,
      estimateMissingIon: () => null,
      deriveAzimuthDeg: (e) => e.azimuth_deg ?? 0,
      orientationToIncDeg: () => 45,
    });
    assert.equal(ionIonCat.length, 2);
    assertClose(ionIonCat[0].logRatio, 14.4 - 16.5);

    const radialFallback = buildRadialPointsSeries({
      activeObject: CGM_OBJ,
      ray: RAY,
      ionKey: 'OVI',
      ionOpt: { key: 'OVI', ionId: 'OVI_1032', logTpeak: 5.45 },
      activeSid: null,
      activeCatalog: null,
      activeSpectrumLogN: 14.35,
      estimateMissingIon: () => null,
      deriveAzimuthDeg: () => 0,
      orientationToIncDeg: () => 45,
    });
    assert.equal(radialFallback.fromCatalog, false);
    assert.equal(radialFallback.points.length, 65);

    const ionIonFallback = buildIonIonPointsSeries({
      activeObject: CGM_OBJ,
      ray: RAY,
      ionX: 'HI',
      ionY: 'OVI',
      ionOptX: { key: 'HI', ionId: 'HI_1216', logTpeak: 4.1 },
      ionOptY: { key: 'OVI', ionId: 'OVI_1032', logTpeak: 5.45 },
      activeSid: null,
      activeCatalog: null,
      radialPoints: radialFallback.points,
      activeSpectrumLogNX: 16.2,
      activeSpectrumLogNY: 14.35,
      estimateMissingIon: () => null,
      deriveAzimuthDeg: () => 0,
      orientationToIncDeg: () => 45,
    });
    assert.equal(ionIonFallback.length, 65);
    assert.equal(ionIonFallback[64].logNX, 16.2);
  });

  it('builds reference radial points from pinned ref catalog and converts units', () => {
    const ref = {
      id: 'ref-1',
      label: 'Ref Halo',
      scale: 'CGM',
      suite: 'TNG50',
      catalog: [
        { id: 'r1', b_kpc: 500, logN: { OVI: 14.1 }, azimuth_deg: 20, orientation: 'edge-on' },
      ],
    } as unknown as PinnedComparisonRef;

    const ptsMpc = buildRefRadialPoints(ref, 'OVI', 'Mpc', () => null, () => 90);
    assert.equal(ptsMpc.length, 1);
    assertClose(ptsMpc[0].bPhys, 0.5);
    assert.equal(ptsMpc[0].isActive, false);
  });
});
