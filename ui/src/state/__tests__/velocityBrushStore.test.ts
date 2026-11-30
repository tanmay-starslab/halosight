import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import {
  computeSubsetFluxProfile,
  filterCellsByBrush,
  subsetFilterToPredicate,
  velocityBrushStore,
  type BrushableGasCell,
} from '../velocityBrushStore';
import { selectionStore } from '../selection';
import { resolveSubsetStrokeColor } from '../../lib/velocityBrush';

function withMockBrowserEnv(fn: () => void): void {
  const prevWin = (globalThis as { window?: unknown }).window;
  const prevFetch = globalThis.fetch;
  (globalThis as { window?: unknown }).window = {
    dispatchEvent: () => true,
  };
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({}), { status: 500 })) as typeof fetch;
  try {
    fn();
  } finally {
    (globalThis as { window?: unknown }).window = prevWin;
    globalThis.fetch = prevFetch;
  }
}

afterEach(() => {
  withMockBrowserEnv(() => {
    velocityBrushStore.clear();
  });
});

describe('velocityBrushStore linked selection & Esc reset', () => {
  it('stores normalized [vMin, vMax] and syncs bidirectionally with selectionStore', () => {
    withMockBrowserEnv(() => {
      const states: Array<{ active: boolean; win: readonly [number, number] | null }> = [];
      const unsub = velocityBrushStore.subscribe((st) => {
        states.push({ active: st.active, win: st.velocityWindow });
      });

      const sub = velocityBrushStore.setVelocityWindow(95, -55, { ionLabel: 'O VI 1031.9' });
      assert.ok(sub);
      assert.equal(sub.origin, 'spectra');
      assert.deepEqual(velocityBrushStore.get().velocityWindow, [-55, 95]);
      assert.equal(velocityBrushStore.get().active, true);
      assert.equal(velocityBrushStore.get().origin, 'spectra');
      assert.equal(selectionStore.hasActiveSubsets(), true);
      assert.ok(states.length >= 1);

      // Escape key clears both velocityBrushStore and selectionStore
      const handled = velocityBrushStore.handleKeyDown({ key: 'Escape' });
      assert.equal(handled, true);
      assert.equal(velocityBrushStore.get().active, false);
      assert.equal(velocityBrushStore.get().velocityWindow, null);
      assert.equal(selectionStore.hasActiveSubsets(), false);

      // Second Escape when already cleared is a no-op
      assert.equal(velocityBrushStore.handleKeyDown({ key: 'Escape' }), false);
      unsub();
    });
  });

  it('supports phase, temperature, density, and radial_shell subset filters', () => {
    const cells: BrushableGasCell[] = [
      { vLosKms: -120, logT: 3.8, logNh: -1.8, radiusKpc: 15 },
      { vLosKms: -20, logT: 4.4, logNh: -2.6, radiusKpc: 35 },
      { vLosKms: 30, logT: 5.3, logNh: -3.5, radiusKpc: 65 },
      { vLosKms: 140, logT: 6.2, logNh: -4.4, radiusKpc: 120 },
    ];

    assert.deepEqual(
      filterCellsByBrush(cells, {
        velocityWindow: [-50, 50],
        subsetFilter: { kind: 'phase', phase: 'warm' },
      }),
      [false, false, true, false],
    );
    assert.deepEqual(
      filterCellsByBrush(cells, {
        velocityWindow: null,
        subsetFilter: { kind: 'temperature', minLogT: 4.0, maxLogT: 5.5 },
      }),
      [false, true, true, false],
    );
    assert.deepEqual(
      filterCellsByBrush(cells, {
        velocityWindow: null,
        subsetFilter: { kind: 'density', minLogNh: -3.0, maxLogNh: -1.0 },
      }),
      [true, true, false, false],
    );
    assert.deepEqual(
      filterCellsByBrush(cells, {
        velocityWindow: null,
        subsetFilter: { kind: 'radial_shell', minKpc: 30, maxKpc: 80 },
      }),
      [false, true, true, false],
    );

    assert.deepEqual(subsetFilterToPredicate({ kind: 'radial_shell', minKpc: 80, maxKpc: 30 }), {
      kind: 'range1d',
      field: 'radius_kpc',
      min: 30,
      max: 80,
    });

    withMockBrowserEnv(() => {
      velocityBrushStore.setVelocityWindow(-60, 60, {
        ionLabel: 'C IV 1548.2',
        subsetFilter: { kind: 'phase', phase: 'warm' },
      });
      assert.equal(selectionStore.get().subsets.length, 2);
      assert.equal(selectionStore.get().subsets[1].combine_op, 'intersect');

      // External clear on selectionStore resets velocityBrushStore too
      selectionStore.clearAll();
      assert.equal(velocityBrushStore.get().active, false);
      assert.equal(velocityBrushStore.get().velocityWindow, null);
      assert.equal(velocityBrushStore.get().subsetFilter, null);
    });
  });
});

describe('computeSubsetFluxProfile physical invariants', () => {
  const tauPerCell = [
    [0.05, 0.8, 1.4, 0.3, 0.01],
    [0.0, 0.2, 0.6, 1.1, 0.25],
    [0.12, 0.04, 0.0, 0.5, 0.9],
  ];

  it('guarantees F_subset(v) >= F_total(v) and exact optical-depth additivity', () => {
    const mask = [true, false, true];
    const compMask = mask.map((m) => !m);
    const sub = computeSubsetFluxProfile(tauPerCell, mask);
    const comp = computeSubsetFluxProfile(tauPerCell, compMask);

    for (let i = 0; i < sub.fluxTotal.length; i++) {
      assert.ok(
        sub.fluxSubset[i] >= sub.fluxTotal[i] - 1e-15,
        `expected F_subset(${sub.fluxSubset[i]}) >= F_total(${sub.fluxTotal[i]}) at pixel ${i}`,
      );
      assert.ok(
        Math.abs(sub.tauSubset[i] + comp.tauSubset[i] - sub.tauTotal[i]) < 1e-12,
        `optical-depth additivity violated at pixel ${i}`,
      );
    }
  });

  it('matches F_total(v) identically when all cells are selected and equals 1.0 when empty', () => {
    const all = computeSubsetFluxProfile(tauPerCell, [true, true, true]);
    const none = computeSubsetFluxProfile(tauPerCell, [false, false, false]);

    for (let i = 0; i < all.fluxTotal.length; i++) {
      assert.equal(all.fluxSubset[i], all.fluxTotal[i]);
      assert.equal(none.fluxSubset[i], 1.0);
    }
  });

  it('maps subset overlay colors to WCAG-AA contrast strokes in Light mode', () => {
    assert.equal(resolveSubsetStrokeColor('#38bdf8', false), '#38bdf8');
    assert.equal(resolveSubsetStrokeColor('#38bdf8', true), '#0369a1');
    assert.equal(resolveSubsetStrokeColor('#f59e0b', true), '#b45309');
  });
});
