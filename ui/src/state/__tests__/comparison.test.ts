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
  MAX_COMPARISON_CATALOG,
  MAX_COMPARISON_FALLBACK_POINTS,
  MAX_COMPARISON_SPECTRA,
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
    assert.equal(formatShortCompareLabel('TNG50-1 (z=0)', 'b=45', Number.NaN), 'TNG50-1 (b=45)');
  });

  it('rejects empty IDs, invalid timestamps, invalid compare modes, and isolates snapshot mutations', () => {
    setPinnedRef(makeRef({ id: '   ' }));
    assert.equal(getPinnedRef(), null);

    const srcSpec = {
      ionId: 'OVI_1032',
      label: 'O VI 1032',
      band: 'uv',
      wavelengthA: 1031.926,
      velocity: new Float32Array([-10, 0, 10]),
      intrinsic: new Float32Array([1, 0.5, 1]),
      noisy: new Float32Array([1, 0.5, 1]),
      voigtFit: new Float32Array([1, 0.5, 1]),
      fluxErr: new Float32Array([0.05, 0.05, 0.05]),
      atom: { lam0_A: 1031.926, f: 0.1325, gamma_s: 4e8 },
      logNTotal: 14.2,
      ewMilliA: 120,
      components: [{ logN: 14.2, bKms: 30, vKms: 0 }],
    } as unknown as IonSpectrum;

    const input = makeRef({
      id: '  tng50_h1  ',
      catalog: [
        { id: '', b_kpc: 10 },
        { id: '   ', b_kpc: 12 },
        { id: '  ray-1  ', b_kpc: 20, lines: ['OVI'], logN: { OVI: 14.1 } },
        { id: 'ray-1', b_kpc: 99 },
      ],
      spectrum: [srcSpec],
      fallbackRadial: {
        ion: 'OVI',
        points: [{ rKpc: 10, logN: 14.2 } as never],
      },
      pinnedAt: 5000,
    });
    setPinnedRef(input);

    // Mutate caller input after setPinnedRef
    input.catalog[2].lines!.push('HI');
    input.spectrum![0].fluxErr![0] = 9;
    input.spectrum![0].atom!.f = 999;

    // Empty-ID ref, non-finite pinnedAt, and bad patch must preserve existing valid ref
    setPinnedRef(makeRef({ id: '' }));
    setPinnedRef(makeRef({ id: 'bad-ts', pinnedAt: Number.NaN }));
    assert.equal(getPinnedRef()?.id, 'tng50_h1');
    assert.equal(patchPinnedRef(Number.NaN, { bKpc: 1 }), false);
    assert.equal(patchPinnedRef(5000, { id: '   ' }), false);
    assert.equal(patchPinnedRef(5000, { pinnedAt: Number.POSITIVE_INFINITY }), false);

    // Invalid runtime compare mode is ignored
    setCompareMode('invalid' as never);
    assert.equal(getCompareMode(), 'overlay');

    // Mutating returned snapshot or subscriber payload must not corrupt internal state
    let subSaw: PinnedComparisonRef | null = null;
    const unsub = subscribePinnedRef((ref) => {
      if (ref) {
        ref.catalog[0].lines!.push('CIV');
        subSaw = ref;
      }
    });
    try {
      const snap = getPinnedRef()!;
      snap.catalog.push({ id: 'ray-x', b_kpc: 30 });
      snap.spectrum![0].voigtFit[1] = 0.01;
      patchPinnedRef(5000, { bKpc: 60 });
      assert.ok(subSaw);
    } finally {
      unsub();
    }

    const final = getPinnedRef()!;
    assert.equal(final.id, 'tng50_h1');
    assert.equal(final.bKpc, 60);
    assert.equal(final.catalog.length, 1);
    assert.equal(final.catalog[0].id, 'ray-1');
    assert.equal(final.catalog[0].b_kpc, 20);
    assert.deepEqual(final.catalog[0].lines, ['OVI']);
    assert.ok(Math.abs(final.spectrum![0].fluxErr![0] - 0.05) < 1e-6);
    assert.equal(final.spectrum![0].atom?.f, 0.1325);
    assert.ok(Math.abs(final.spectrum![0].voigtFit[1] - 0.5) < 1e-6);
  });

  it('filters prototype-polluting keys in catalog ions/records and guards blink timers without window', () => {
    const ionsWithProto = JSON.parse(
      '{"OVI":{"logN":14.3},"__proto__":{"polluted":true},"constructor":{"bad":1},"prototype":{"bad":2}}',
    );
    const logNWithProto = JSON.parse(
      '{"OVI":14.3,"__proto__":99,"constructor":1,"prototype":2}',
    );
    setPinnedRef(
      makeRef({
        catalog: [{ id: 'ray-proto', b_kpc: 15, ions: ionsWithProto, logN: logNWithProto }],
      }),
    );

    const savedEntry = getPinnedRef()!.catalog[0];
    assert.equal(Object.prototype.hasOwnProperty.call(savedEntry.ions ?? {}, 'OVI'), true);
    assert.equal(Object.prototype.hasOwnProperty.call(savedEntry.ions ?? {}, '__proto__'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(savedEntry.ions ?? {}, 'constructor'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(savedEntry.ions ?? {}, 'prototype'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(savedEntry.logN ?? {}, '__proto__'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(savedEntry.logN ?? {}, 'constructor'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(savedEntry.logN ?? {}, 'prototype'), false);
    assert.equal(({} as Record<string, unknown>).polluted, undefined);

    const prevWindow = (globalThis as { window?: unknown }).window;
    try {
      // Missing window.setInterval / clearInterval does not throw
      Object.assign(globalThis, { window: {} });
      assert.doesNotThrow(() => setCompareMode('blink'));
      assert.doesNotThrow(() => clearPinnedRef());

      // Active blink timer invokes setInterval and clearInterval cleanly
      let intervalCb: (() => void) | null = null;
      let cleared = 0;
      Object.assign(globalThis, {
        window: {
          setInterval: (cb: () => void) => {
            intervalCb = cb;
            return 42;
          },
          clearInterval: (id: number) => {
            if (id === 42) cleared += 1;
          },
        },
      });
      setPinnedRef(makeRef());
      setCompareMode('blink');
      assert.ok(intervalCb);
      (intervalCb as () => void)();
      assert.equal(getBlinkSide(), 'ref');
      clearPinnedRef();
      assert.equal(cleared, 1);
    } finally {
      if (prevWindow === undefined) {
        delete (globalThis as { window?: unknown }).window;
      } else {
        Object.assign(globalThis, { window: prevWindow });
      }
    }
  });

  it('bounds catalog, spectrum, and fallbackRadial arrays on pinned comparison refs', () => {
    const bigCatalog = Array.from({ length: MAX_COMPARISON_CATALOG + 25 }, (_, i) => ({
      id: `ray-${i}`,
      b_kpc: i,
    }));
    const bigSpectra = Array.from({ length: MAX_COMPARISON_SPECTRA + 10 }, (_, i) => ({
      ionId: `ion-${i}`,
      label: `Ion ${i}`,
      velocity: new Float32Array([0]),
      intrinsic: new Float32Array([1]),
      noisy: new Float32Array([1]),
      voigtFit: new Float32Array([1]),
    })) as unknown as IonSpectrum[];
    const bigPoints = Array.from({ length: MAX_COMPARISON_FALLBACK_POINTS + 15 }, (_, i) => ({
      rKpc: i,
    })) as never[];

    setPinnedRef(
      makeRef({
        catalog: bigCatalog,
        spectrum: bigSpectra,
        fallbackRadial: { ion: 'OVI', points: bigPoints },
      }),
    );

    const saved = getPinnedRef()!;
    assert.equal(saved.catalog.length, MAX_COMPARISON_CATALOG);
    assert.equal(saved.spectrum?.length, MAX_COMPARISON_SPECTRA);
    assert.equal(saved.fallbackRadial?.points.length, MAX_COMPARISON_FALLBACK_POINTS);
    assert.deepEqual(saved.spectrum?.[0].components, []);
  });
});
