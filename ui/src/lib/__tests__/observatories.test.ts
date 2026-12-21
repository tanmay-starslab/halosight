import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import {
  DEFAULT_OBSERVATORY_ID,
  OBSERVATORY_PRESETS,
  formatObservatoryWindow,
  formatObservedWavelengthA,
  getObservatoryPreset,
  getObservatoryState,
  isInObservatoryBand,
  matchingObservatories,
  observedWavelengthA,
  setObservedRedshift,
  setObservatoryPreset,
  subscribeObservatory,
  type ObservatoryPreset,
} from '../observatories';

describe('observatories catalog & hardening', () => {
  afterEach(() => {
    setObservatoryPreset(DEFAULT_OBSERVATORY_ID);
    setObservedRedshift(0);
  });

  it('ships unique observatory presets with valid positive wavelength bounds and resolving power', () => {
    const seen = new Set<string>();
    assert.ok(OBSERVATORY_PRESETS.length >= 6);
    for (const preset of OBSERVATORY_PRESETS) {
      assert.ok(typeof preset.id === 'string' && preset.id.length > 0);
      assert.ok(!seen.has(preset.id), `duplicate observatory id: ${preset.id}`);
      seen.add(preset.id);
      assert.ok(Number.isFinite(preset.lambdaMinA) && preset.lambdaMinA > 0);
      assert.ok(Number.isFinite(preset.lambdaMaxA) && preset.lambdaMaxA > preset.lambdaMinA);
      assert.ok(Number.isFinite(preset.R) && preset.R > 0);
      assert.ok(Number.isFinite(preset.snr) && preset.snr > 0);
    }
  });

  it('guards getObservatoryPreset and setObservatoryPreset against prototype-pollution and missing keys', () => {
    setObservatoryPreset('keck-hires');
    assert.equal(getObservatoryState().presetId, 'keck-hires');

    for (const key of ['__proto__', 'constructor', 'toString', 'valueOf', 'hasOwnProperty', '', null, undefined, 42]) {
      const preset = getObservatoryPreset(key as unknown as string);
      assert.equal(preset.id, DEFAULT_OBSERVATORY_ID);
      const afterSet = setObservatoryPreset(key as unknown as string);
      assert.equal(afterSet.presetId, 'keck-hires');
      assert.equal(afterSet.preset.id, 'keck-hires');
    }
  });

  it('handles NaN/Inf/non-positive wavelengths and negative redshifts in observedWavelengthA and formatters', () => {
    assert.equal(observedWavelengthA(1215.67, 0.5), 1215.67 * 1.5);
    assert.equal(observedWavelengthA(1215.67, -0.5), 1215.67);
    assert.equal(observedWavelengthA(1215.67, -2), 1215.67);
    assert.equal(observedWavelengthA(1215.67, Number.NaN), 1215.67);
    assert.equal(observedWavelengthA(1215.67, Number.POSITIVE_INFINITY), 1215.67);
    assert.equal(observedWavelengthA(0, 1), 0);
    assert.equal(observedWavelengthA(-500, 1), 0);
    assert.equal(observedWavelengthA(Number.NaN, 1), 0);
    assert.equal(observedWavelengthA(Number.POSITIVE_INFINITY, 1), 0);
    assert.equal(observedWavelengthA(1e308, 10), 0);

    assert.equal(formatObservedWavelengthA(0), '—');
    assert.equal(formatObservedWavelengthA(-10), '—');
    assert.equal(formatObservedWavelengthA(Number.NaN), '—');
    assert.equal(formatObservedWavelengthA(Number.POSITIVE_INFINITY), '—');
    assert.equal(formatObservedWavelengthA(21.602), '21.60');
    assert.equal(formatObservedWavelengthA(609.79), '609.8');
    assert.equal(formatObservedWavelengthA(1215.67), '1216');
  });

  it('rejects null presets, inverted bounds, and non-finite/non-positive wavelength bounds', () => {
    const hst = getObservatoryPreset('hst-cos');
    assert.equal(isInObservatoryBand(1135, hst), true);
    assert.equal(isInObservatoryBand(1795, hst), true);
    assert.equal(isInObservatoryBand(0, hst), false);
    assert.equal(isInObservatoryBand(-100, hst), false);
    assert.equal(isInObservatoryBand(Number.NaN, hst), false);
    assert.equal(isInObservatoryBand(Number.POSITIVE_INFINITY, hst), false);

    assert.equal(isInObservatoryBand(1215.67, null as unknown as ObservatoryPreset), false);
    assert.equal(isInObservatoryBand(1215.67, undefined as unknown as ObservatoryPreset), false);

    const inverted: ObservatoryPreset = { ...hst, lambdaMinA: 1800, lambdaMaxA: 1100 };
    const infiniteBounds: ObservatoryPreset = { ...hst, lambdaMinA: Number.NEGATIVE_INFINITY, lambdaMaxA: Number.POSITIVE_INFINITY };
    const nanBounds: ObservatoryPreset = { ...hst, lambdaMinA: Number.NaN, lambdaMaxA: 1800 };
    const zeroBounds: ObservatoryPreset = { ...hst, lambdaMinA: -10, lambdaMaxA: 1800 };
    const badR: ObservatoryPreset = { ...hst, R: Number.NaN };

    for (const bad of [inverted, infiniteBounds, nanBounds, zeroBounds]) {
      assert.equal(isInObservatoryBand(1215.67, bad), false);
      assert.equal(formatObservatoryWindow(bad), '—');
    }
    assert.equal(formatObservatoryWindow(null as unknown as ObservatoryPreset), '—');
    assert.equal(formatObservatoryWindow(hst), '1135–1795 Å, R 18,000');
    assert.equal(formatObservatoryWindow(hst, false), '1135–1795 Å');
    assert.equal(formatObservatoryWindow(badR, true), '1135–1795 Å');

    assert.deepEqual(matchingObservatories(0), []);
    assert.deepEqual(matchingObservatories(-10), []);
    assert.deepEqual(matchingObservatories(Number.NaN), []);
    assert.deepEqual(matchingObservatories(Number.POSITIVE_INFINITY), []);
    assert.ok(matchingObservatories(21.602).some((p) => p.id === 'athena-xifu'));
  });

  it('clamps z_obs safely, normalizes -0, and isolates subscribers including non-function guards', () => {
    const seen: number[] = [];
    const badUnsub = subscribeObservatory(null as unknown as () => void);
    badUnsub();

    const unsub = subscribeObservatory((s) => seen.push(s.zObs));
    try {
      assert.equal(Object.is(setObservedRedshift(-0).zObs, 0), true);
      assert.equal(Object.is(setObservedRedshift(-5).zObs, 0), true);
      assert.equal(Object.is(setObservedRedshift(Number.NaN).zObs, 0), true);
      assert.equal(Object.is(setObservedRedshift(Number.POSITIVE_INFINITY).zObs, 0), true);
      assert.equal(setObservedRedshift(2.123456).zObs, 2.1235);
      assert.equal(setObservedRedshift(99).zObs, 10);
      assert.deepEqual(seen, [2.1235, 10]);
    } finally {
      unsub();
    }
  });
});
