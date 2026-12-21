/**
 * R8 Track 7 Wave 5 PR A — offline unit tests hardening analysisHistory,
 * apertureHistory, and spectraHistory.
 *
 * Uses HaloSight's built-in `node:test` + `esbuild` runner (`ui/scripts/run-tests.mjs`;
 * this package does not install Vitest).
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  AnalysisHistory,
  DEFAULT_ANALYSIS_HISTORY_LIMIT,
  analysisSnapshotsEqual,
  cloneAnalysisSnapshot,
  resolveAnalysisHistoryShortcut,
  type AnalysisHistorySnapshot,
} from '../analysisHistory';
import {
  ApertureHistory,
  DEFAULT_APERTURE_HISTORY_LIMIT,
  cloneRegion,
  cloneRegions,
  hitTestApertureRegions,
  matchApertureShortcut,
  regionEquals,
  regionsEqual,
  resizeRegion,
  snapshotsEqual,
  translateRegion,
  type ApertureSnapshot,
  type Region2D,
} from '../apertureHistory';
import {
  DEFAULT_SPECTRA_HISTORY_LIMIT,
  MIN_SPECTRA_VEL_SPAN_KMS,
  SpectraHistory,
  createDefaultSpectraSnapshot,
  isSpectraViewZoomed,
  matchSpectraHistoryShortcut,
  normalizeSpectraSnapshot,
  panVelocityWindow,
  spectraSnapshotsEqual,
  zoomVelocityWindow,
  type SpectraViewSnapshot,
} from '../spectraHistory';

function makeAnalysisSnap(overrides: Partial<AnalysisHistorySnapshot> = {}): AnalysisHistorySnapshot {
  return {
    analysisMode: 'radial-phase',
    selectedIon: 'OVI',
    selectedIonX: 'HI',
    fcThreshold: 13.5,
    phaseColorMode: 'metallicity',
    phaseColormap: 'viridis',
    phaseColormapInverted: false,
    phaseVmin: null,
    phaseVmax: null,
    showCloudyContours: true,
    showCloudyRatio: true,
    selectedCloudyModel: 'c17-fg11',
    showMapFc: false,
    ...overrides,
  };
}

describe('analysisHistory hardening (R8 T7 W5)', () => {
  it('sanitizes malformed/corrupt snapshots and strips prototype-polluting keys', () => {
    const poisoned = JSON.parse(
      '{"__proto__":{"polluted":true},"constructor":{"prototype":{"evil":1}},' +
        '"analysisMode":"__proto__","selectedIon":"constructor","selectedIonX":"toString",' +
        '"fcThreshold":"15.2","phaseColorMode":"prototype","phaseColormap":"__proto__",' +
        '"phaseColormapInverted":"false","phaseVmin":"-1","phaseVmax":null,' +
        '"showCloudyContours":"yes","showCloudyRatio":1,"selectedCloudyModel":"bad","showMapFc":{},' +
        '"extra":"drop-me"}',
    ) as AnalysisHistorySnapshot;

    const clean = cloneAnalysisSnapshot(poisoned);
    assert.deepEqual(clean, makeAnalysisSnap({ showCloudyContours: false, showCloudyRatio: false }));
    assert.equal(Object.hasOwn(clean, '__proto__'), false);
    assert.equal(Object.hasOwn(clean, 'extra'), false);
    assert.equal(({} as Record<string, unknown>).polluted, undefined);
    assert.equal(({} as Record<string, unknown>).evil, undefined);

    // Null / primitive inputs safely produce a fresh default snapshot
    assert.deepEqual(cloneAnalysisSnapshot(null as unknown as AnalysisHistorySnapshot), makeAnalysisSnap());
    assert.deepEqual(cloneAnalysisSnapshot('corrupt' as unknown as AnalysisHistorySnapshot), makeAnalysisSnap());

    // Negative zero is normalized cleanly
    const zeroNorm = cloneAnalysisSnapshot(
      makeAnalysisSnap({ fcThreshold: -0.00001, phaseVmin: -0, phaseVmax: -0 }),
    );
    assert.equal(Object.is(zeroNorm.fcThreshold, 0), true);
    assert.equal(Object.is(zeroNorm.phaseVmin, 0), true);
    assert.equal(Object.is(zeroNorm.phaseVmax, 0), true);
  });

  it('bounds maxSize safely for non-finite, non-positive, fractional, and oversized values', () => {
    assert.equal(new AnalysisHistory(makeAnalysisSnap(), Number.NaN).maxSize, DEFAULT_ANALYSIS_HISTORY_LIMIT);
    assert.equal(new AnalysisHistory(makeAnalysisSnap(), Number.POSITIVE_INFINITY).maxSize, DEFAULT_ANALYSIS_HISTORY_LIMIT);
    assert.equal(new AnalysisHistory(makeAnalysisSnap(), 0).maxSize, 1);
    assert.equal(new AnalysisHistory(makeAnalysisSnap(), -12).maxSize, 1);
    assert.equal(new AnalysisHistory(makeAnalysisSnap(), 2.9).maxSize, 2);
    assert.equal(new AnalysisHistory(makeAnalysisSnap(), 1e9).maxSize, 10_000);

    const hist = new AnalysisHistory(makeAnalysisSnap({ fcThreshold: 12 }), 1);
    assert.equal(hist.commit(makeAnalysisSnap({ fcThreshold: 13 })), true);
    assert.equal(hist.commit(makeAnalysisSnap({ fcThreshold: 14 })), true);
    assert.equal(hist.undoCount, 1);
    assert.equal(hist.undo()?.fcThreshold, 13);
    assert.equal(hist.undo(), null);
    assert.equal(hist.redoCount, 1);
    assert.equal(hist.redo()?.fcThreshold, 14);
    assert.equal(hist.redo(), null);
  });

  it('handles equality edge cases (Infinity, undefined, null, non-object, truthy strings)', () => {
    const base = makeAnalysisSnap();
    assert.equal(analysisSnapshotsEqual(base, null as unknown as AnalysisHistorySnapshot), false);
    assert.equal(analysisSnapshotsEqual(null as unknown as AnalysisHistorySnapshot, base), false);
    assert.equal(
      analysisSnapshotsEqual(
        makeAnalysisSnap({ fcThreshold: Number.POSITIVE_INFINITY }),
        makeAnalysisSnap({ fcThreshold: Number.POSITIVE_INFINITY }),
      ),
      true,
    );
    assert.equal(
      analysisSnapshotsEqual(
        makeAnalysisSnap({ fcThreshold: Number.POSITIVE_INFINITY }),
        makeAnalysisSnap({ fcThreshold: Number.NEGATIVE_INFINITY }),
      ),
      false,
    );
    assert.equal(
      analysisSnapshotsEqual(
        makeAnalysisSnap({ phaseVmin: Number.NaN }),
        makeAnalysisSnap({ phaseVmin: undefined as unknown as number | null }),
      ),
      true,
    );
    assert.equal(
      analysisSnapshotsEqual(
        makeAnalysisSnap({ showMapFc: 'false' as unknown as boolean }),
        makeAnalysisSnap({ showMapFc: false }),
      ),
      true,
    );
  });

  it('isolates internal snapshots on commit/undo/redo/reset and tolerates malformed shortcut events', () => {
    const s0 = makeAnalysisSnap({ selectedIon: 'HI' });
    const s1 = makeAnalysisSnap({ selectedIon: 'CIV' });
    const hist = new AnalysisHistory(s0);
    hist.commit(s1);
    s1.selectedIon = 'FeXVII';
    assert.equal(hist.current().selectedIon, 'CIV');

    const u = hist.undo()!;
    u.selectedIon = 'MgII';
    assert.equal(hist.current().selectedIon, 'HI');

    const r = hist.redo()!;
    r.selectedIon = 'OVII';
    assert.equal(hist.current().selectedIon, 'CIV');

    hist.reset(makeAnalysisSnap({ selectedIon: 'SiII' }));
    assert.equal(hist.undoCount, 0);
    assert.equal(hist.redoCount, 0);
    assert.equal(hist.current().selectedIon, 'SiII');

    const ctx = {
      isVisible: true,
      hasFocusInsidePane: true,
      isTextInputTarget: false,
      hasOpenModalOverlay: false,
    };
    assert.equal(
      resolveAnalysisHistoryShortcut(null as unknown as Parameters<typeof resolveAnalysisHistoryShortcut>[0], ctx),
      null,
    );
    assert.equal(
      resolveAnalysisHistoryShortcut(
        { key: 123 as unknown as string, code: 456 as unknown as string, ctrlKey: true, metaKey: false, shiftKey: false, altKey: false },
        ctx,
      ),
      null,
    );
    assert.equal(
      resolveAnalysisHistoryShortcut(
        { key: 'z', ctrlKey: true, metaKey: false, shiftKey: false, altKey: false },
        null as unknown as Parameters<typeof resolveAnalysisHistoryShortcut>[1],
      ),
      null,
    );
  });
});

describe('apertureHistory hardening (R8 T7 W5)', () => {
  it('strips prototype-polluting keys and filters corrupt/malformed persisted regions', () => {
    const poisoned = JSON.parse(
      '{"__proto__":{"polluted":true},"kind":"circle","cx":10,"cy":20,"r":5,"label":"ok","color":"#fff","exclude":false,"extra":"x"}',
    ) as Region2D;
    const cloned = cloneRegion(poisoned);
    assert.deepEqual(cloned, { kind: 'circle', cx: 10, cy: 20, r: 5, label: 'ok', color: '#fff', exclude: false });
    assert.equal(Object.hasOwn(cloned, '__proto__'), false);
    assert.equal(Object.hasOwn(cloned, 'extra'), false);
    assert.equal(({} as Record<string, unknown>).polluted, undefined);

    const mixed = [
      null,
      undefined,
      'bad',
      { kind: '__proto__', cx: 1, cy: 2, r: 3 },
      { kind: 'circle', cx: Number.NaN, cy: 2, r: 3 },
      { kind: 'circle', cx: 1, cy: 2, r: -1 },
      { kind: 'annulus', cx: 1, cy: 2, r_inner: 8, r_outer: 4 },
      { kind: 'box', cx: 1, cy: 2, width: -2, height: 3, angle_deg: 0 },
      { kind: 'ellipse', cx: 1, cy: 2, rx: 2, ry: Number.POSITIVE_INFINITY, angle_deg: 0 },
      { kind: 'slit', x0: 0, y0: 0, x1: 5, y1: 5, width_px: -1 },
      { kind: 'polygon', vertices: null },
      { kind: 'polygon', vertices: [[1, 2], ['bad', 4]] },
      { kind: 'polygon', vertices: [[1, -0], [5, 1], [3, 4]] },
      { kind: 'circle', cx: -0, cy: 4, r: 2, label: 123, exclude: 'yes' },
    ] as unknown as Region2D[];

    const cleaned = cloneRegions(mixed);
    assert.deepEqual(cleaned, [
      { kind: 'polygon', vertices: [[1, 0], [5, 1], [3, 4]] },
      { kind: 'circle', cx: 0, cy: 4, r: 2 },
    ]);
    assert.equal(Object.is((cleaned[0] as Extract<Region2D, { kind: 'polygon' }>).vertices[0][1], 0), true);
    assert.equal(Object.is((cleaned[1] as Extract<Region2D, { kind: 'circle' }>).cx, 0), true);
    assert.deepEqual(cloneRegions(null as unknown as Region2D[]), []);

    // Malformed polygon passed directly to cloneRegion never throws
    const badPoly = cloneRegion({ kind: 'polygon', vertices: 'nope' } as unknown as Region2D);
    assert.deepEqual(badPoly, { kind: 'polygon', vertices: [] });
  });

  it('rejects non-integer/NaN/out-of-bounds indices and corrupt regions on ApertureHistory mutations', () => {
    assert.equal(new ApertureHistory(Number.NaN).maxSize, DEFAULT_APERTURE_HISTORY_LIMIT);
    assert.equal(new ApertureHistory(0).maxSize, 1);
    assert.equal(new ApertureHistory(1e9).maxSize, 10_000);

    const circleA: Region2D = { kind: 'circle', cx: 5, cy: 5, r: 3 };
    const circleB: Region2D = { kind: 'circle', cx: 15, cy: 15, r: 6 };
    const corruptInit = { regions: [null, circleA, circleB], activeIndex: 1 } as unknown as ApertureSnapshot;
    const hist = new ApertureHistory(2, corruptInit);
    assert.equal(hist.count, 2);
    assert.deepEqual(hist.current(), { regions: [circleA, circleB], activeIndex: 0 });

    // Remapping preserves selection on kept entries and clears selection when the active entry is dropped
    const secondSelected = new ApertureHistory(2, {
      regions: [null, circleA, circleB],
      activeIndex: 2,
    } as unknown as ApertureSnapshot);
    assert.deepEqual(secondSelected.current(), { regions: [circleA, circleB], activeIndex: 1 });

    const droppedHeadSelected = new ApertureHistory(2, {
      regions: [null, circleA],
      activeIndex: 0,
    } as unknown as ApertureSnapshot);
    assert.deepEqual(droppedHeadSelected.current(), { regions: [circleA], activeIndex: -1 });

    const droppedTailSelected = new ApertureHistory(2, {
      regions: [circleA, null],
      activeIndex: 1,
    } as unknown as ApertureSnapshot);
    assert.deepEqual(droppedTailSelected.current(), { regions: [circleA], activeIndex: -1 });

    const outOfBoundsSelected = new ApertureHistory(2, {
      regions: [circleA, circleB],
      activeIndex: 5,
    } as unknown as ApertureSnapshot);
    assert.deepEqual(outOfBoundsSelected.current(), { regions: [circleA, circleB], activeIndex: 1 });

    // Commit with leading invalid region also remaps activeIndex
    assert.equal(hist.commit([null as unknown as Region2D, circleB, circleA], 1), true);
    assert.deepEqual(hist.current(), { regions: [circleB, circleA], activeIndex: 0 });

    // Reset back to single region for mutation checks below
    hist.reset({ regions: [circleA], activeIndex: 0 });

    // Invalid add does not corrupt state or push history
    const afterBadAdd = hist.add({ kind: 'circle', cx: Number.NaN, cy: 0, r: 2 });
    assert.equal(afterBadAdd.regions.length, 1);
    assert.equal(hist.undoCount, 0);

    // NaN / fractional / out-of-bounds deleteAt and updateAt must return null without mutating
    assert.equal(hist.deleteAt(Number.NaN), null);
    assert.equal(hist.deleteAt(0.5), null);
    assert.equal(hist.deleteAt(-1), null);
    assert.equal(hist.deleteAt(1), null);
    assert.equal(hist.count, 1);

    const c2: Region2D = { kind: 'circle', cx: 9, cy: 9, r: 4 };
    assert.equal(hist.updateAt(Number.NaN, c2), null);
    assert.equal(hist.updateAt(0.5, c2), null);
    assert.equal(hist.updateAt(0, { kind: 'annulus', cx: 0, cy: 0, r_inner: 10, r_outer: 2 }), null);
    assert.equal(hist.count, 1);
    assert.deepEqual(hist.current().regions[0], { kind: 'circle', cx: 5, cy: 5, r: 3 });

    // Negative zero activeIndex normalizes to +0
    assert.equal(hist.commit([c2], -0), true);
    assert.equal(Object.is(hist.current().activeIndex, 0), true);

    // Null reset clears stacks cleanly
    hist.reset(null as unknown as ApertureSnapshot);
    assert.equal(hist.count, 0);
    assert.equal(hist.current().activeIndex, -1);
    assert.equal(hist.canUndo, false);
    assert.equal(hist.canRedo, false);
    assert.equal(hist.clear(), null);
  });

  it('guards equality, hit-testing, translate, resize, and shortcuts against malformed/non-finite inputs', () => {
    const c: Region2D = { kind: 'circle', cx: 10, cy: 10, r: 5 };
    assert.equal(regionEquals(c, null as unknown as Region2D), false);
    assert.equal(regionEquals({ kind: 'unknown' } as unknown as Region2D, { kind: 'unknown' } as unknown as Region2D), false);
    assert.equal(regionEquals({ kind: 'polygon', vertices: null } as unknown as Region2D, { kind: 'polygon', vertices: [] }), false);
    assert.equal(regionEquals({ kind: 'circle', cx: Number.POSITIVE_INFINITY, cy: 0, r: 1 }, { kind: 'circle', cx: Number.POSITIVE_INFINITY, cy: 0, r: 1 }), true);
    assert.equal(regionsEqual(null as unknown as Region2D[], [c]), false);
    assert.equal(snapshotsEqual(null as unknown as ApertureSnapshot, { regions: [], activeIndex: -1 }), false);

    // Non-finite hit-test coords or tolerance never crash or falsely hit
    assert.equal(hitTestApertureRegions([c], Number.NaN, 10, 2, 0), null);
    assert.equal(hitTestApertureRegions(null as unknown as Region2D[], 10, 10, 2, 0), null);
    assert.deepEqual(hitTestApertureRegions([c], 10, 10, Number.NaN, 0.5), { index: 0, mode: 'move' });

    // Polygon ray-cast with near-1e-12 edge difference stays finite and accurate
    const poly: Region2D = {
      kind: 'polygon',
      vertices: [
        [0, 0],
        [10, 0],
        [10, 10],
        [0, 10],
      ],
    };
    assert.deepEqual(hitTestApertureRegions([poly], 5, 5, 2, -1), { index: 0, mode: 'move' });

    // translateRegion guards NaN dx/dy and invalid/zero/negative bounds (including polygon!)
    assert.deepEqual(translateRegion(c, Number.NaN, Number.POSITIVE_INFINITY, { width: 64, height: 64 }), c);
    assert.deepEqual(
      translateRegion(poly, 3, 4, { width: Number.NaN, height: -5 }),
      {
        kind: 'polygon',
        vertices: [
          [3, 4],
          [13, 4],
          [13, 14],
          [3, 14],
        ],
      },
    );

    // translateRegion without bounds avoids Infinity overflow on extreme finite coordinates
    const hugeCircle: Region2D = { kind: 'circle', cx: Number.MAX_VALUE, cy: 10, r: 2 };
    assert.deepEqual(translateRegion(hugeCircle, Number.MAX_VALUE, 5), {
      kind: 'circle',
      cx: Number.MAX_VALUE,
      cy: 15,
      r: 2,
    });

    // resizeRegion guards NaN pointer coords and NaN/zero bounds, and preserves r_inner <= r_outer when r_outer < 1
    assert.deepEqual(resizeRegion(c, 'resize-r', Number.NaN, 10, { width: 64, height: 64 }), c);
    assert.deepEqual(resizeRegion(c, 'resize-r', 20, 10, { width: Number.NaN, height: 0 }), {
      kind: 'circle',
      cx: 10,
      cy: 10,
      r: 10,
    });
    const smallAnnulus: Region2D = { kind: 'annulus', cx: 10, cy: 10, r_inner: 0.2, r_outer: 0.6 };
    const resizedSmallInner = resizeRegion(smallAnnulus, 'resize-inner', 15, 10) as Extract<
      Region2D,
      { kind: 'annulus' }
    >;
    assert.ok(resizedSmallInner.r_inner >= 0 && resizedSmallInner.r_inner <= resizedSmallInner.r_outer);

    // matchApertureShortcut tolerates null/non-object events
    assert.equal(matchApertureShortcut(null as unknown as Parameters<typeof matchApertureShortcut>[0]), null);
  });
});

describe('spectraHistory hardening (R8 T7 W5)', () => {
  it('sanitizes corrupt/malformed snapshots and strips prototype-polluting keys', () => {
    const poisoned = JSON.parse(
      '{"__proto__":{"polluted":true},"velMinKms":"bad","velMaxKms":null,"velWindowKms":-10,' +
        '"sightlineId":42,"selectedIonId":{},"bandFilter":"__proto__","layoutMode":"constructor","extra":1}',
    ) as SpectraViewSnapshot;

    const clean = normalizeSpectraSnapshot(poisoned);
    assert.deepEqual(clean, createDefaultSpectraSnapshot(600));
    assert.equal(Object.hasOwn(clean, '__proto__'), false);
    assert.equal(Object.hasOwn(clean, 'extra'), false);
    assert.equal(({} as Record<string, unknown>).polluted, undefined);

    assert.deepEqual(normalizeSpectraSnapshot(null as unknown as SpectraViewSnapshot), createDefaultSpectraSnapshot(600));
    assert.deepEqual(
      createDefaultSpectraSnapshot(Number.NaN, null as unknown as Partial<SpectraViewSnapshot>),
      createDefaultSpectraSnapshot(600),
    );
    // Overflow-safe velWindowKms (2 * Number.MAX_VALUE === Infinity)
    assert.equal(
      createDefaultSpectraSnapshot(Number.MAX_VALUE).velWindowKms,
      600,
    );
    // Overrides velWindowKms adjusts symmetric default range cleanly
    const customWin = createDefaultSpectraSnapshot(600, { velWindowKms: 1000 });
    assert.equal(customWin.velMinKms, -1000);
    assert.equal(customWin.velMaxKms, 1000);
    assert.equal(customWin.velWindowKms, 1000);

    // Negative zero normalization
    const negZero = normalizeSpectraSnapshot({
      ...createDefaultSpectraSnapshot(600),
      velMinKms: -0,
      velMaxKms: 100,
    });
    assert.equal(Object.is(negZero.velMinKms, 0), true);
  });

  it('bounds maxSize and keeps zoom/pan/equality/shortcut helpers finite and crash-free', () => {
    assert.equal(new SpectraHistory(Number.NaN).maxSize, DEFAULT_SPECTRA_HISTORY_LIMIT);
    assert.equal(new SpectraHistory(-5).maxSize, 1);
    assert.equal(new SpectraHistory(1e9).maxSize, 10_000);

    const s0 = createDefaultSpectraSnapshot(600);
    const hist = new SpectraHistory(2, s0);
    hist.commit(createDefaultSpectraSnapshot(600, { velMinKms: -300, velMaxKms: 300 }));
    hist.commit(createDefaultSpectraSnapshot(600, { velMinKms: -200, velMaxKms: 200 }));
    hist.commit(createDefaultSpectraSnapshot(600, { velMinKms: -100, velMaxKms: 100 }));
    assert.equal(hist.undoCount, 2);
    assert.equal(hist.undo()?.velMaxKms, 200);
    assert.equal(hist.undo()?.velMaxKms, 300);
    assert.equal(hist.undo(), null);

    // zoomVelocityWindow with NaN/reversed inputs & NaN minSpanKms stays finite
    const [zLo, zHi] = zoomVelocityWindow(Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_VALUE, Number.NaN, Number.NaN, Number.NaN);
    assert.deepEqual([zLo, zHi], [-600, 600]);
    const [zrLo, zrHi] = zoomVelocityWindow(200, -100, 600, 0, 0.5, 0);
    assert.ok(Number.isFinite(zrLo) && Number.isFinite(zrHi));
    assert.ok(zrHi - zrLo >= MIN_SPECTRA_VEL_SPAN_KMS);
    assert.ok(Math.abs(zrHi - zrLo - 150) < 1e-6);

    // panVelocityWindow with NaN/reversed inputs stays finite and preserves span
    assert.deepEqual(panVelocityWindow(Number.NaN, 100, 600, 50), [-550, 150]);
    assert.deepEqual(panVelocityWindow(200, -100, 600, 50), [-50, 250]);
    assert.deepEqual(panVelocityWindow(-200, 200, 600, Number.NaN), [-200, 200]);

    // isSpectraViewZoomed / spectraSnapshotsEqual / matchSpectraHistoryShortcut guards
    assert.equal(isSpectraViewZoomed(null as unknown as SpectraViewSnapshot), false);
    assert.equal(isSpectraViewZoomed({ velMinKms: Number.NaN, velMaxKms: 100, velWindowKms: 600 }), false);
    assert.equal(isSpectraViewZoomed({ velMinKms: -500, velMaxKms: 600, velWindowKms: 600 }, Number.NaN), true);
    assert.equal(spectraSnapshotsEqual(null as unknown as SpectraViewSnapshot, s0), false);
    assert.equal(
      spectraSnapshotsEqual(
        { ...s0, velMinKms: Number.NEGATIVE_INFINITY },
        { ...s0, velMinKms: Number.NEGATIVE_INFINITY },
      ),
      true,
    );
    assert.equal(
      matchSpectraHistoryShortcut(null as unknown as Parameters<typeof matchSpectraHistoryShortcut>[0]),
      null,
    );
  });
});
