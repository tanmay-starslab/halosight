import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import {
  evaluatePredicateOnPoint,
  MAX_SUBSETS,
  pointInPolygon2D,
  selectionStore,
  type SelectionEvaluateResponse,
} from '../selection';

function makeEvalResponse(label: string): SelectionEvaluateResponse {
  return {
    source_label: label,
    is_synthetic_fallback: false,
    half_width_kpc: 200,
    combined: {
      cell_count: 10,
      total_cells: 100,
      cell_fraction: 0.1,
      mass_fraction: 0.2,
      volume_fraction: 0.15,
      total_mass_msun: 1e10,
      total_volume_kpc3: 1e6,
      mean_log10_nh: -3.5,
      median_log10_nh: -3.5,
      mean_log10_t: 5.2,
      median_log10_t: 5.2,
      mean_log10_z: -0.5,
      median_log10_z: -0.5,
      mean_b_mag_ug: 1,
      median_b_mag_ug: 1,
      mean_v_r_kms: 0,
      median_v_r_kms: 0,
      bbox_kpc: [-10, -10, -10, 10, 10, 10],
    },
    per_subset: [],
    ion_contributions: [{ ion: 'OVI', label: 'O VI', subset_log_n: 14, total_log_n: 14.5, contribution_frac: 0.5 }],
    matched_los_indices: [1, 2],
    matched_sightline_indices: [0],
    preview_cloud_xyz: [[1, 2, 3]],
    subset_ion_profiles: [
      {
        ion: 'OVI',
        label: 'O VI',
        velocity_kms: [-50, 0, 50],
        tau_subset: [0, 1, 0],
        flux_subset: [1, 0.37, 1],
        tau_total: [0, 1.2, 0],
        flux_total: [1, 0.3, 1],
      },
    ],
    elapsed_ms: 1.5,
  };
}

const origFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = origFetch;
  selectionStore.clearAll();
  selectionStore.setCombineMode('new');
  selectionStore.setTool('pointer');
});

describe('state/selection hardening', () => {
  it('ignores empty, whitespace, and unknown subset IDs without emitting or fetching', () => {
    let fetchCount = 0;
    globalThis.fetch = (async () => {
      fetchCount += 1;
      return new Response(JSON.stringify(makeEvalResponse('ok')), { status: 200 });
    }) as typeof fetch;

    const sub = selectionStore.addPredicateBrush({ kind: 'range1d', field: 'vlos_kms', min: -50, max: 50 });
    const afterAddFetches = fetchCount;
    let emissions = 0;
    const unsub = selectionStore.subscribe(() => { emissions += 1; });
    try {
      for (const badId of ['', '   ', 'does-not-exist']) {
        selectionStore.toggleSubset(badId);
        selectionStore.cycleSubsetOp(badId);
        selectionStore.removeSubset(badId);
      }
      assert.equal(emissions, 0);
      assert.equal(fetchCount, afterAddFetches);
      assert.equal(selectionStore.get().subsets[0].id, sub.id);
    } finally {
      unsub();
    }
  });

  it('bounds subsets to MAX_SUBSETS and falls back when custom name is blank', () => {
    globalThis.fetch = (async () => new Response(JSON.stringify(makeEvalResponse('ok')), { status: 200 })) as typeof fetch;
    selectionStore.setCombineMode('union');
    const ids = new Set<string>();
    for (let i = 0; i < MAX_SUBSETS + 4; i++) {
      const s = selectionStore.addPredicateBrush(
        { kind: 'range1d', field: 'vlos_kms', min: i * 10, max: i * 10 + 5 },
        { name: '   ' },
      );
      ids.add(s.id);
      assert.ok(s.name.trim().length > 0);
    }
    const state = selectionStore.get();
    assert.equal(state.subsets.length, MAX_SUBSETS);
    assert.equal(new Set(state.subsets.map((s) => s.id)).size, MAX_SUBSETS);
    assert.equal(ids.size, MAX_SUBSETS + 4);
  });

  it('cleans up stale in-flight evaluations on toggle-off, clearAll, and overlapping calls', async () => {
    const resolvers: Array<(res: Response) => void> = [];
    const rejecters: Array<(err: unknown) => void> = [];
    globalThis.fetch = (() =>
      new Promise<Response>((resolve, reject) => {
        resolvers.push(resolve);
        rejecters.push(reject);
      })) as typeof fetch;

    const sub = selectionStore.addPredicateBrush({ kind: 'range1d', field: 'vlos_kms', min: -10, max: 10 });
    assert.equal(selectionStore.get().evaluating, true);

    // Toggle off last enabled subset -> emits once, resets evaluating/error/evaluation, ignores late response
    let emissions = 0;
    const unsub = selectionStore.subscribe(() => { emissions += 1; });
    try {
      selectionStore.toggleSubset(sub.id);
      assert.equal(emissions, 1);
      assert.equal(selectionStore.get().evaluating, false);
      assert.equal(selectionStore.get().evaluation, null);
      assert.equal(selectionStore.get().lastError, null);
    } finally {
      unsub();
    }

    // Even if stubbed fetch ignores AbortSignal and resolves later, stale result is discarded
    resolvers[0](new Response(JSON.stringify(makeEvalResponse('stale-after-toggle')), { status: 200 }));
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(selectionStore.get().evaluation, null);

    // clearAll discards late response from abort-ignoring fetch
    selectionStore.toggleSubset(sub.id);
    assert.equal(selectionStore.get().evaluating, true);
    selectionStore.clearAll();
    resolvers[1](new Response(JSON.stringify(makeEvalResponse('stale-after-clear')), { status: 200 }));
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(selectionStore.get().evaluation, null);
    assert.equal(selectionStore.get().evaluating, false);

    // Overlapping calls: second succeeds, first rejects late without clobbering lastError
    selectionStore.addPredicateBrush({ kind: 'range1d', field: 'vlos_kms', min: -20, max: 20 });
    const p2 = selectionStore.evaluateWithBackend({ objectId: 'second' });
    resolvers[3](new Response(JSON.stringify(makeEvalResponse('fresh')), { status: 200 }));
    await p2;
    rejecters[2](new Error('late network error'));
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(selectionStore.get().evaluation?.source_label, 'fresh');
    assert.equal(selectionStore.get().lastError, null);
  });

  it('sanitizes catalogBrush IDs and keeps snapshots immutable across reads, writes, and subscribers', async () => {
    const evalResp = makeEvalResponse('orig');
    globalThis.fetch = (async () => new Response(JSON.stringify(evalResp), { status: 200 })) as typeof fetch;

    const poly = {
      kind: 'polygon2d' as const,
      x_field: 'log10_nh' as const,
      y_field: 'log10_t' as const,
      vertices: [[-4, 4], [-2, 4], [-3, 6]] as Array<[number, number]>,
    };
    const returned = selectionStore.addPredicateBrush(poly);
    poly.vertices[0][0] = 999;
    returned.name = 'tampered';
    (returned.predicates[0] as typeof poly).vertices[1][0] = 888;

    const ev = await selectionStore.evaluateWithBackend();
    assert.ok(ev);
    ev.combined.bbox_kpc![0] = 999;
    ev.preview_cloud_xyz[0][0] = 999;
    ev.subset_ion_profiles![0].flux_subset[1] = 0.0;

    const snap = selectionStore.get();
    snap.subsets[0].name = 'mutated-snap';
    snap.evaluation!.combined.bbox_kpc![0] = -999;
    snap.evaluation!.matched_los_indices.push(999);

    const brushInput = {
      kind: 'box' as const,
      mode: 'atlas' as const,
      xKey: 'x',
      yKey: 'y',
      matchedIds: ['g1', '', '   ', 'g1', 'g2'],
      totalCount: -5,
      color: '#fff',
      label: 'Test',
      vertices: [[0, 0], [1, 1]] as Array<[number, number]>,
    };
    selectionStore.setCatalogBrush(brushInput);
    brushInput.matchedIds.push('g3');
    brushInput.vertices[0][0] = 777;

    let seenSubName = '';
    const unsub = selectionStore.subscribe((st) => {
      st.subsets[0].name = 'subscriber-tamper';
      seenSubName = selectionStore.get().subsets[0].name;
    });
    try {
      selectionStore.setTool('box');
      assert.notEqual(seenSubName, 'subscriber-tamper');
    } finally {
      unsub();
    }

    const final = selectionStore.get();
    assert.equal((final.subsets[0].predicates[0] as typeof poly).vertices[0][0], -4);
    assert.equal((final.subsets[0].predicates[0] as typeof poly).vertices[1][0], -2);
    assert.notEqual(final.subsets[0].name, 'tampered');
    assert.notEqual(final.subsets[0].name, 'mutated-snap');
    assert.equal(final.evaluation?.combined.bbox_kpc?.[0], -10);
    assert.deepEqual(final.evaluation?.matched_los_indices, [1, 2]);
    assert.equal(final.evaluation?.preview_cloud_xyz[0][0], 1);
    assert.equal(final.evaluation?.subset_ion_profiles?.[0].flux_subset[1], 0.37);
    assert.deepEqual(final.catalogBrush?.matchedIds, ['g1', 'g2']);
    assert.equal(final.catalogBrush?.totalCount, 2);
    assert.equal(final.catalogBrush?.vertices?.[0][0], 0);
  });

  it('clones bboxKpc and previewCloudXyz in cgs-set-subset-mask broadcast details', async () => {
    const evalResp = makeEvalResponse('mask');
    globalThis.fetch = (async () => new Response(JSON.stringify(evalResp), { status: 200 })) as typeof fetch;

    const prevWindow = (globalThis as { window?: unknown }).window;
    const prevCustomEvent = (globalThis as { CustomEvent?: unknown }).CustomEvent;
    const dispatched: Array<{ detail?: { bboxKpc: number[] | null; previewCloudXyz: number[][] } }> = [];
    Object.assign(globalThis, {
      CustomEvent: class MockCustomEvent<T> {
        type: string;
        detail: T;
        constructor(type: string, init?: { detail: T }) {
          this.type = type;
          this.detail = init?.detail as T;
        }
      },
      window: {
        dispatchEvent: (ev: { detail?: { bboxKpc: number[] | null; previewCloudXyz: number[][] } }) => {
          dispatched.push(ev);
          return true;
        },
      },
    });
    try {
      selectionStore.addPredicateBrush({ kind: 'range1d', field: 'vlos_kms', min: -10, max: 10 });
      await selectionStore.evaluateWithBackend();
      const last = dispatched[dispatched.length - 1]?.detail;
      assert.ok(last);
      last.bboxKpc![0] = 777;
      last.previewCloudXyz[0][0] = 888;
      const st = selectionStore.get();
      assert.equal(st.evaluation?.combined.bbox_kpc?.[0], -10);
      assert.equal(st.evaluation?.preview_cloud_xyz[0][0], 1);
    } finally {
      if (prevWindow === undefined) delete (globalThis as { window?: unknown }).window;
      else Object.assign(globalThis, { window: prevWindow });
      if (prevCustomEvent === undefined) delete (globalThis as { CustomEvent?: unknown }).CustomEvent;
      else Object.assign(globalThis, { CustomEvent: prevCustomEvent });
    }
  });

  it('rejects non-finite polygon vertices and inherited prototype field values', () => {
    assert.equal(
      pointInPolygon2D(0, 0, [[-1, -1], [1, -1], [Number.NaN, 1]]),
      false,
    );
    const proto = Object.prototype as Record<string, unknown>;
    proto.vlos_kms = 0;
    try {
      assert.equal(
        evaluatePredicateOnPoint({ kind: 'range1d', field: 'vlos_kms', min: -10, max: 10 }, {}),
        false,
      );
      assert.equal(
        evaluatePredicateOnPoint({ kind: 'range1d', field: 'vlos_kms', min: -10, max: 10 }, { vlos_kms: 0 }),
        true,
      );
    } finally {
      delete proto.vlos_kms;
    }
  });
});
