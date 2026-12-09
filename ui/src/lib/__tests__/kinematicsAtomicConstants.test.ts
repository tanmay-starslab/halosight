import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  AOD_CONST,
  ION_ATOMIC_TABLE,
  TWO_KB_OVER_MP_KMS2_PER_K,
  getIonAtomicLine,
} from '../kinematics';
import { getLineListPreset } from '../lineListOverlay';
import { FALLBACK_SALSA_IONS } from '../tngSpectraClient';

describe('Physical constants & atomic data alignment (Rust <-> TypeScript)', () => {
  it('includes OI_1302 and FeII_2600 in ION_ATOMIC_TABLE with exact Morton (2003) data', () => {
    const oi = getIonAtomicLine('OI_1302');
    assert.equal(oi.id, 'OI_1302');
    assert.equal(oi.ion, 'OI');
    assert.equal(oi.lambda0A, 1302.1685);
    assert.equal(oi.fOsc, 0.048);
    assert.equal(oi.gammaS, 5.65e8);

    const oiBySpecies = getIonAtomicLine('OI');
    assert.equal(oiBySpecies.id, 'OI_1302');
    assert.equal(oiBySpecies.fOsc, 0.048);

    const feii = getIonAtomicLine('FeII_2600');
    assert.equal(feii.id, 'FeII_2600');
    assert.equal(feii.ion, 'FeII');
    assert.equal(feii.lambda0A, 2600.1729);
    assert.equal(feii.fOsc, 0.2394);
    assert.equal(feii.gammaS, 2.7e8);

    const feiiBySpecies = getIonAtomicLine('FeII');
    assert.equal(feiiBySpecies.id, 'FeII_2600');
    assert.equal(feiiBySpecies.lambda0A, 2600.1729);

    // Ensure all 16 canonical studio ions resolve without falling through to UNKNOWN
    const studioIons = [
      'HI_1216', 'OI_1302', 'MgII_2796', 'FeII_2600',
      'SiII_1260', 'CII_1335', 'SiIII_1206', 'CIII_977',
      'SiIV_1394', 'CIV_1548', 'NV_1239', 'OVI_1032',
      'NeVIII_770', 'OVII_21.6', 'OVIII_18.97', 'NeIX_13.45',
    ];
    for (const id of studioIons) {
      const entry = ION_ATOMIC_TABLE.find((e) => e.id === id);
      assert.ok(entry, `Missing canonical studio ion ${id} in ION_ATOMIC_TABLE`);
    }
  });

  it('uses CODATA 2018 exact AOD_CONST and 2*k_B/u thermal broadening constant', () => {
    assert.equal(AOD_CONST, 3.767885e14);
    assert.equal(TWO_KB_OVER_MP_KMS2_PER_K, 0.016628925);
  });

  it('aligns lineListOverlay Si II 1190/1193 f_osc and C IV 1551 lambda0 to Morton (2003)', () => {
    const cgm = getLineListPreset('cgm-uv');
    const byId = Object.fromEntries(cgm.lines.map((l) => [l.id, l]));
    // Morton (2003, ApJS 149, 205) Table 2: C IV 1550.781, Si II 1190.4158 f = 2.92E-01, 1193.2897 f = 5.82E-01.
    assert.equal(byId.CIV_1551?.lambda0A, 1550.781);
    assert.equal(byId.SiII_1190?.fOsc, 0.292);
    assert.equal(byId.SiII_1193?.fOsc, 0.582);

    const mw = getLineListPreset('mw-foreground');
    const mwById = Object.fromEntries(mw.lines.map((l) => [l.id, l]));
    assert.equal(mwById.MW_SiII_1190?.fOsc, 0.292);
    assert.equal(mwById.MW_SiII_1193?.fOsc, 0.582);
  });

  it('aligns FALLBACK_SALSA_IONS O VIII to stronger Lya1 (OVIII_18b) and preserves TEMET C IV / Si IV wavelengths', () => {
    const oviii = FALLBACK_SALSA_IONS.find((i) => i.key === 'OVIII');
    assert.equal(oviii?.primary_line, 'OVIII_18b');
    assert.equal(oviii?.primary_lambda_a, 18.9671);

    const civ = FALLBACK_SALSA_IONS.find((i) => i.key === 'CIV');
    assert.equal(civ?.primary_lambda_a, 1548.195);

    const siiv = FALLBACK_SALSA_IONS.find((i) => i.key === 'SiIV');
    assert.equal(siiv?.primary_lambda_a, 1393.755);
  });
});
