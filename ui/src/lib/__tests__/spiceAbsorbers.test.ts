import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  inVelocityWindow,
  parseSpiceAbsorbers,
  signedVelocityLabel,
  spacedIonName,
  spectrumIonKey,
  strongestInOrder,
} from '../spiceAbsorbers';

const row = {
  ion: 'OVI',
  sample_start: 3,
  sample_end: 9,
  s_start_kpc: -12.5,
  s_end_kpc: 4.0,
  log_n: 14.2,
  v_los_kms: -35.4,
  sigma_v_kms: 8.1,
  log_t: 5.45,
  log_nh: -3.9,
  log_z: -0.6,
};

describe('parseSpiceAbsorbers', () => {
  it('maps server rows to camelCase fields', () => {
    const [a] = parseSpiceAbsorbers([row]);
    assert.equal(a.ion, 'OVI');
    assert.equal(a.sStartKpc, -12.5);
    assert.equal(a.sEndKpc, 4.0);
    assert.equal(a.logN, 14.2);
    assert.equal(a.vLosKms, -35.4);
    assert.equal(a.logNH, -3.9);
  });

  it('drops malformed or unsafe rows and non-arrays', () => {
    assert.deepEqual(parseSpiceAbsorbers(undefined), []);
    assert.deepEqual(parseSpiceAbsorbers({ ion: 'HI' }), []);
    const out = parseSpiceAbsorbers([
      null,
      { ...row, log_n: 'x' },
      { ...row, ion: '<img src=x>' },
      { ...row, v_los_kms: null },
      row,
    ]);
    assert.equal(out.length, 1);
  });
});

describe('ion naming', () => {
  it('matches spectra ids to absorber ions and spaces roman numerals', () => {
    assert.equal(spectrumIonKey('OVI_1032'), 'OVI');
    assert.equal(spectrumIonKey('OVII_21.6'), 'OVII');
    assert.equal(spectrumIonKey('HI'), 'HI');
    assert.equal(spacedIonName('OVI'), 'O VI');
    assert.equal(spacedIonName('NeVIII'), 'Ne VIII');
    assert.equal(spacedIonName('FeXVII'), 'Fe XVII');
  });
});

describe('chip formatting', () => {
  it('labels velocities with a sign and never shows minus zero', () => {
    assert.equal(signedVelocityLabel(12.4), '+12');
    assert.equal(signedVelocityLabel(-35.4), '\u221235');
    assert.equal(signedVelocityLabel(-0.3), '0');
    assert.equal(signedVelocityLabel(0), '0');
  });

  it('keeps only absorbers inside the plotted velocity window', () => {
    const [a] = parseSpiceAbsorbers([row]);
    assert.equal(inVelocityWindow(a, 600), true);
    assert.equal(inVelocityWindow({ ...a, vLosKms: -700 }, 600), false);
    assert.equal(inVelocityWindow({ ...a, vLosKms: 600 }, 600), true);
  });

  it('caps the strip to the strongest absorbers without reordering', () => {
    const [a] = parseSpiceAbsorbers([row]);
    const items = [13.1, 15.0, 12.0, 14.2].map((logN, i) => ({ a: { ...a, logN }, i }));
    assert.deepEqual(strongestInOrder(items, 2).map((x) => x.i), [1, 3]);
    assert.equal(strongestInOrder(items, 10), items);
  });
});
