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
    assert.deepEqual(parseSpiceAbsorbers(null), []);
    assert.deepEqual(parseSpiceAbsorbers([]), []);
    assert.deepEqual(parseSpiceAbsorbers({ ion: 'HI' }), []);
    const inherited = Object.create(row);
    const sparse = [undefined, { ...row, log_n: NaN }, { ...row, log_n: Infinity }, { ...row, v_los_kms: -Infinity }];
    delete sparse[0];
    assert.deepEqual(parseSpiceAbsorbers(sparse), []);
    const out = parseSpiceAbsorbers([
      null,
      [],
      inherited,
      { ...row, log_n: 'x' },
      { ...row, ion: '<img src=x>' },
      { ...row, ion: '__proto__' },
      { ...row, ion: 'constructor' },
      { ...row, ion: 'prototype' },
      { ...row, ion: 'toString' },
      { ...row, ion: 'valueOf' },
      { ...row, ion: 'hasOwnProperty' },
      { ...row, ion: 'A'.repeat(17) },
      { ...row, ion: '' },
      { ...row, v_los_kms: null },
      { ...row, sigma_v_kms: -0.1 },
      { ...row, redshift: NaN },
      { ...row, z: Infinity },
      ...sparse,
      { ...row, sigma_v_kms: 0, v_los_kms: -0, redshift: 0.2 },
    ]);
    assert.equal(out.length, 1);
    assert.equal(out[0].sigmaVKms, 0);
    assert.equal(Object.is(out[0].vLosKms, 0), true);
  });
});

describe('ion naming', () => {
  it('matches spectra ids to absorber ions and spaces roman numerals', () => {
    assert.equal(spectrumIonKey('OVI_1032'), 'OVI');
    assert.equal(spectrumIonKey('  OVI_1032  '), 'OVI');
    assert.equal(spectrumIonKey('OVII_21.6'), 'OVII');
    assert.equal(spectrumIonKey('HI'), 'HI');
    assert.equal(spectrumIonKey('__proto__'), '');
    assert.equal(spectrumIonKey('constructor_1032'), '');
    assert.equal(spectrumIonKey('toString_1032'), '');
    assert.equal(spectrumIonKey('prototype'), '');
    assert.equal(spectrumIonKey('hasOwnProperty_1'), '');
    assert.equal(spectrumIonKey(null as unknown as string), '');
    assert.equal(spacedIonName('OVI'), 'O VI');
    assert.equal(spacedIonName('NeVIII'), 'Ne VIII');
    assert.equal(spacedIonName('FeXVII'), 'Fe XVII');
    assert.equal(spacedIonName(undefined as unknown as string), '');
  });
});

describe('chip formatting', () => {
  it('labels velocities with a sign and never shows minus zero', () => {
    assert.equal(signedVelocityLabel(12.4), '+12');
    assert.equal(signedVelocityLabel(-35.4), '\u221235');
    assert.equal(signedVelocityLabel(-0.3), '0');
    assert.equal(signedVelocityLabel(-0), '0');
    assert.equal(signedVelocityLabel(0), '0');
    assert.equal(signedVelocityLabel(NaN), '—');
    assert.equal(signedVelocityLabel(Infinity), '—');
    assert.equal(signedVelocityLabel(-Infinity), '—');
    assert.equal(signedVelocityLabel('10' as unknown as number), '—');
  });

  it('keeps only absorbers inside the plotted velocity window', () => {
    const [a] = parseSpiceAbsorbers([row]);
    assert.equal(inVelocityWindow(a, 600), true);
    assert.equal(inVelocityWindow({ ...a, vLosKms: -700 }, 600), false);
    assert.equal(inVelocityWindow({ ...a, vLosKms: 600 }, 600), true);
    assert.equal(inVelocityWindow({ ...a, vLosKms: NaN }, 600), false);
    assert.equal(inVelocityWindow({ ...a, vLosKms: Infinity }, 600), false);
    assert.equal(inVelocityWindow(a, NaN), false);
    assert.equal(inVelocityWindow(a, Infinity), false);
    assert.equal(inVelocityWindow(a, -100), false);
    assert.equal(inVelocityWindow(null as unknown as typeof a, 600), false);
  });

  it('caps the strip to the strongest absorbers without reordering', () => {
    const [a] = parseSpiceAbsorbers([row]);
    const items = [13.1, 15.0, 12.0, 14.2].map((logN, i) => ({ a: { ...a, logN }, i }));
    assert.deepEqual(strongestInOrder(items, 2).map((x) => x.i), [1, 3]);
    assert.equal(strongestInOrder(items, 10), items);
    assert.deepEqual(strongestInOrder(items, 0), []);
    assert.deepEqual(strongestInOrder(items, -1), []);
    assert.deepEqual(strongestInOrder(items, NaN), []);
    assert.deepEqual(strongestInOrder([], 5), []);
    assert.deepEqual(strongestInOrder(null as unknown as typeof items, 5), []);
    const dirty = [
      { a: { ...a, logN: NaN }, i: 0 },
      { a: { ...a, logN: 13.5 }, i: 1 },
      { a: { ...a, logN: Infinity }, i: 2 },
      { a: { ...a, logN: 14.8 }, i: 3 },
      { a: { ...a, logN: 14.8 }, i: 4 },
    ];
    assert.deepEqual(strongestInOrder(dirty, 10).map((x) => x.i), [1, 3, 4]);
    assert.deepEqual(strongestInOrder(dirty, Infinity).map((x) => x.i), [1, 3, 4]);
    assert.deepEqual(strongestInOrder(dirty, 2).map((x) => x.i), [3, 4]);
    const dup = items[1];
    assert.equal(strongestInOrder([dup, dup, items[0]], 1).length, 1);
  });
});
