import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import {
  buildLocalSubsetFluxFallback,
  buildLosParcelsFromProfile,
  canonicalIonKey,
  extractActiveVelocityRange,
  findSubsetProfileForIon,
  normalizeVelocityWindow,
  pixelXToVelocity,
  resolveSubsetOverlaySeries,
  velocityToPixelX,
} from '../velocityBrush';
import { selectionStore, type SubsetIonFluxOverlay } from '../../state/selection';

afterEach(() => {
  selectionStore.clearAll();
});

describe('velocityBrush coordinate mapping', () => {
  it('round-trips pixelXToVelocity and velocityToPixelX with clamping', () => {
    const plotX = 40;
    const plotW = 200;
    const vWin = 500;

    assert.equal(pixelXToVelocity(plotX, plotX, plotW, vWin), -500);
    assert.equal(pixelXToVelocity(plotX + plotW * 0.5, plotX, plotW, vWin), 0);
    assert.equal(pixelXToVelocity(plotX + plotW, plotX, plotW, vWin), 500);
    // Clamps out-of-bounds pixels
    assert.equal(pixelXToVelocity(plotX - 50, plotX, plotW, vWin), -500);
    assert.equal(pixelXToVelocity(plotX + plotW + 50, plotX, plotW, vWin), 500);

    for (const v of [-500, -175, 0, 120, 500]) {
      const px = velocityToPixelX(v, plotX, plotW, vWin);
      const back = pixelXToVelocity(px, plotX, plotW, vWin);
      assert.ok(Math.abs(back - v) < 1e-9, `expected ${back} ~= ${v}`);
    }
  });

  it('normalizes and validates velocity drag windows', () => {
    assert.deepEqual(normalizeVelocityWindow(120, -40, 500), [-40, 120]);
    assert.deepEqual(normalizeVelocityWindow(-900, 900, 500), [-500, 500]);
    assert.equal(normalizeVelocityWindow(10, 11, 500, 2), null);
    assert.equal(normalizeVelocityWindow(Number.NaN, 50, 500), null);
  });
});

describe('selectionStore.brushVelocityRange & bidirectional sync', () => {
  it('creates an origin: "spectra" range1d(vlos_kms) subset and clears cleanly', () => {
    const seenEvents: unknown[] = [];
    const prevWin = (globalThis as { window?: unknown }).window;
    const prevFetch = globalThis.fetch;

    // Mock minimal window + fetch for Node test environment
    (globalThis as { window?: unknown }).window = {
      dispatchEvent: (ev: { type?: string; detail?: unknown }) => {
        seenEvents.push(ev);
        return true;
      },
    };
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({}), { status: 500 })) as typeof fetch;

    try {
      const sub = selectionStore.brushVelocityRange(85, -65, 'O VI 1031.9');
      assert.equal(sub.origin, 'spectra');
      assert.equal(sub.name, 'O VI [-65, +85] km/s');
      assert.equal(sub.predicates.length, 1);
      assert.deepEqual(sub.predicates[0], {
        kind: 'range1d',
        field: 'vlos_kms',
        min: -65,
        max: 85,
      });

      const activeWin = extractActiveVelocityRange(selectionStore.get().subsets);
      assert.ok(activeWin);
      assert.equal(activeWin.vMin, -65);
      assert.equal(activeWin.vMax, 85);
      assert.ok(seenEvents.length >= 1, 'should broadcast cgs-set-subset-mask');

      // Clearing removes all subsets and active velocity window
      selectionStore.clearAll();
      assert.equal(selectionStore.hasActiveSubsets(), false);
      assert.equal(extractActiveVelocityRange(selectionStore.get().subsets), null);
    } finally {
      (globalThis as { window?: unknown }).window = prevWin;
      globalThis.fetch = prevFetch;
    }
  });
});

describe('subset overlay data resolution & fallback', () => {
  const sampleSpec = {
    ionId: 'OVI_1032',
    label: 'O VI 1031.9',
    velocity: [-200, -100, -50, 0, 50, 100, 200],
    intrinsic: [1.0, 0.9, 0.4, 0.2, 0.5, 0.85, 1.0],
    voigtFit: [1.0, 0.9, 0.4, 0.2, 0.5, 0.85, 1.0],
  };

  const backendProfiles: SubsetIonFluxOverlay[] = [
    {
      ion: 'OVI',
      label: 'O VI 1031.9',
      velocity_kms: [-200, 0, 200],
      tau_subset: [0.0, 1.2, 0.0],
      flux_subset: [1.0, Math.exp(-1.2), 1.0],
      tau_total: [0.0, 1.6, 0.0],
      flux_total: [1.0, Math.exp(-1.6), 1.0],
    },
  ];

  it('canonicalizes ion keys and matches backend subset profiles', () => {
    assert.equal(canonicalIonKey('O VI 1031.9'), 'ovi');
    assert.equal(canonicalIonKey('OVI_1032'), 'ovi');
    assert.equal(canonicalIonKey('H I 1215.7'), 'hi');

    const matched = findSubsetProfileForIon(backendProfiles, 'OVI_1032', 'O VI 1031.9');
    assert.ok(matched);
    assert.equal(matched.ion, 'OVI');
  });

  it('prefers exact backend subset profile when available and falls back smoothly during live drag', () => {
    const subsets = [
      {
        id: 'sub-1',
        name: 'O VI [-60, +60] km/s',
        color: '#38bdf8',
        predicates: [{ kind: 'range1d' as const, field: 'vlos_kms' as const, min: -60, max: 60 }],
        combine_op: 'union' as const,
        enabled: true,
        origin: 'spectra' as const,
      },
    ];

    const exact = resolveSubsetOverlaySeries(sampleSpec, subsets, backendProfiles, null);
    assert.ok(exact);
    assert.equal(exact.isExactBackend, true);
    assert.equal(exact.flux_subset.length, 3);

    const live = resolveSubsetOverlaySeries(sampleSpec, subsets, backendProfiles, [-50, 50]);
    assert.ok(live);
    assert.equal(live.isExactBackend, false);
    assert.equal(live.flux_subset[0], 1.0); // far outside window -> continuum
    assert.equal(live.flux_subset[3], 0.2); // inside window -> exact local trough

    const local = buildLocalSubsetFluxFallback(sampleSpec, -50, 50, 10);
    assert.equal(local.flux_subset[0], 1.0);
    assert.equal(local.flux_subset[3], 0.2);
    assert.equal(local.flux_subset[6], 1.0);
  });

  it('converts LOS profile samples into backend LosParcelPayload entries', () => {
    const parcels = buildLosParcelsFromProfile(
      [
        { s_kpc: -20, log_nh: -3.2, log_t: 5.4, log_z: -0.3, v_los_kms: -45, dl_kpc: 5 },
        { s_kpc: -15, log_nh: -2.8, log_t: 4.3, log_z: -0.2, v_los_kms: 30 },
      ],
      200,
    );
    assert.ok(parcels);
    assert.equal(parcels.length, 2);
    assert.equal(parcels[0].dl_kpc, 5);
    assert.equal(parcels[0].v_los_kms, -45);
    assert.equal(parcels[1].v_los_kms, 30);
    assert.equal(buildLosParcelsFromProfile(null, 200), undefined);
  });
});
