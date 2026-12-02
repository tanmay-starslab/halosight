import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import type { IonSpectrum } from '../../types';
import {
  clearPinnedRef,
  cloneIonSpectra,
  cycleCompareMode,
  formatShortCompareLabel,
  getBlinkSide,
  getCompareMode,
  getPinnedRef,
  patchPinnedRef,
  setCompareMode,
  setPinnedRef,
  subscribeCompareMode,
  subscribePinnedRef,
  toggleBlinkSide,
  type PinnedComparisonRef,
} from '../comparison';

function makeRef(overrides: Partial<PinnedComparisonRef> = {}): PinnedComparisonRef {
  return {
    id: 'tng50_h1',
    label: 'TNG50 Halo 1 (MW)',
    suite: 'TNG50',
    scale: 'CGM',
    bKpc: 42.5,
    catalog: [],
    spectrum: null,
    pinnedAt: 1000,
    ...overrides,
  };
}

describe('state/comparison', () => {
  beforeEach(() => {
    clearPinnedRef();
    setCompareMode('overlay');
  });

  it('sets, patches, and clears pinned comparison references with subscriber isolation', () => {
    const seen: Array<PinnedComparisonRef | null> = [];
    const unsubGood = subscribePinnedRef((ref) => seen.push(ref));
    const unsubBad = subscribePinnedRef(() => {
      throw new Error('subscriber failure');
    });

    try {
      const ref = makeRef({ pinnedAt: 12345 });
      setPinnedRef(ref);
      assert.equal(getPinnedRef()?.id, 'tng50_h1');
      assert.equal(seen.length, 1);

      // Patching with wrong timestamp fails cleanly
      assert.equal(patchPinnedRef(99999, { bKpc: 80 }), false);
      assert.equal(getPinnedRef()?.bKpc, 42.5);

      // Patching with matching timestamp updates and notifies
      assert.equal(patchPinnedRef(12345, { bKpc: 80, rayLabel: 'b=80 kpc' }), true);
      assert.equal(getPinnedRef()?.bKpc, 80);
      assert.equal(getPinnedRef()?.rayLabel, 'b=80 kpc');
      assert.equal(seen.length, 2);

      // Clearing resets ref and compare mode
      setCompareMode('diff');
      clearPinnedRef();
      assert.equal(getPinnedRef(), null);
      assert.equal(getCompareMode(), 'overlay');
      assert.equal(getBlinkSide(), 'active');
      assert.equal(seen.length, 3);

      // Second clear is a no-op
      clearPinnedRef();
      assert.equal(seen.length, 3);
    } finally {
      unsubGood();
      unsubBad();
    }
  });

  it('cycles compare modes and toggles blink side', () => {
    const events: Array<[string, string]> = [];
    const unsub = subscribeCompareMode((mode, side) => events.push([mode, side]));

    try {
      assert.equal(getCompareMode(), 'overlay');
      assert.equal(cycleCompareMode(), 'diff');
      assert.equal(cycleCompareMode(), 'blink');
      assert.equal(getBlinkSide(), 'active');
      assert.equal(toggleBlinkSide(), 'ref');
      assert.equal(toggleBlinkSide(), 'active');
      assert.equal(cycleCompareMode(), 'overlay');

      // Setting the same mode is a no-op
      const before = events.length;
      setCompareMode('overlay');
      assert.equal(events.length, before);
      assert.deepEqual(events[0], ['diff', 'active']);
      assert.deepEqual(events[1], ['blink', 'active']);
      assert.deepEqual(events[2], ['blink', 'ref']);
    } finally {
      unsub();
    }
  });

  it('deep-clones IonSpectrum arrays and components without aliasing', () => {
    const src: IonSpectrum[] = [
      {
        ion: 'OVI',
        label: 'O VI 1032',
        waveA: 1031.926,
        fOsc: 0.1325,
        velocity: new Float32Array([-100, 0, 100]),
        intrinsic: new Float32Array([1, 0.4, 1]),
        noisy: new Float32Array([0.99, 0.42, 1.01]),
        voigtFit: new Float32Array([1, 0.41, 1]),
        logN: 14.3,
        ewMa: 185,
        bKms: 35,
        vCentroid: 12,
        snr: 25,
        components: [{ logN: 14.3, bKms: 35, vKms: 12 }],
      } as unknown as IonSpectrum,
    ];

    const cloned = cloneIonSpectra(src);
    assert.notEqual(cloned[0], src[0]);
    assert.notEqual(cloned[0].velocity, src[0].velocity);
    assert.notEqual(cloned[0].voigtFit, src[0].voigtFit);
    assert.notEqual(cloned[0].components[0], src[0].components[0]);

    cloned[0].voigtFit[1] = 0.99;
    cloned[0].components[0].logN = 12.0;
    assert.ok(Math.abs(src[0].voigtFit[1] - 0.41) < 1e-6);
    assert.equal(src[0].components[0].logN, 14.3);
  });

  it('formats compact reference labels with parenthetical stripping and truncation', () => {
    assert.equal(formatShortCompareLabel('TNG50-1 (z=0)', 'b=45'), 'TNG50-1 (b=45)');
    assert.equal(formatShortCompareLabel('Subhalo #4120987654321', undefined, 16), '#4120987654321');
    assert.equal(formatShortCompareLabel('   ', undefined, 18), 'Ref');
    const trunc = formatShortCompareLabel('Very Long Cosmic Simulation Halo Label', undefined, 12);
    assert.ok(trunc.length <= 12);
    assert.ok(trunc.endsWith('…'));
  });
});
