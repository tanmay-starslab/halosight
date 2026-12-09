import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  ApertureHistory,
  DEFAULT_APERTURE_HISTORY_LIMIT,
  hitTestApertureRegions,
  matchApertureShortcut,
  resizeRegion,
  translateRegion,
  type Region2D,
} from '../apertureHistory';

describe('ApertureHistory state manager', () => {
  it('starts empty with undo/redo disabled and no-op clear', () => {
    const hist = new ApertureHistory();
    assert.equal(hist.maxSize, DEFAULT_APERTURE_HISTORY_LIMIT);
    assert.equal(hist.canUndo, false);
    assert.equal(hist.canRedo, false);
    assert.equal(hist.count, 0);
    assert.equal(hist.undo(), null);
    assert.equal(hist.redo(), null);
    assert.equal(hist.clear(), null);
    assert.deepEqual(hist.current(), { regions: [], activeIndex: -1 });
  });

  it('tracks add, move/resize update, single delete, and clear with full undo/redo', () => {
    const hist = new ApertureHistory();
    const c1: Region2D = { kind: 'circle', cx: 10, cy: 12, r: 4 };
    const a1: Region2D = { kind: 'annulus', cx: 25, cy: 20, r_inner: 3, r_outer: 7 };

    // 1. Add two apertures
    hist.add(c1);
    assert.equal(hist.count, 1);
    assert.equal(hist.canUndo, true);
    assert.equal(hist.canRedo, false);

    hist.add(a1);
    assert.equal(hist.count, 2);
    assert.equal(hist.current().activeIndex, 1);

    // 2. Move/resize second aperture
    const movedAnnulus: Region2D = { kind: 'annulus', cx: 30, cy: 24, r_inner: 4, r_outer: 9 };
    const afterUpdate = hist.updateAt(1, movedAnnulus);
    assert.ok(afterUpdate);
    assert.deepEqual(afterUpdate.regions[1], movedAnnulus);

    // 3. Delete single aperture
    const afterDelete = hist.deleteAt(0);
    assert.ok(afterDelete);
    assert.equal(afterDelete.regions.length, 1);
    assert.deepEqual(afterDelete.regions[0], movedAnnulus);
    assert.equal(afterDelete.activeIndex, 0);

    // 4. Clear all apertures
    const afterClear = hist.clear();
    assert.ok(afterClear);
    assert.equal(afterClear.regions.length, 0);
    assert.equal(afterClear.activeIndex, -1);

    // Undo clear -> 1 aperture
    const u1 = hist.undo();
    assert.ok(u1);
    assert.equal(u1.regions.length, 1);
    assert.deepEqual(u1.regions[0], movedAnnulus);
    assert.equal(hist.canRedo, true);

    // Undo delete -> 2 apertures
    const u2 = hist.undo();
    assert.ok(u2);
    assert.equal(u2.regions.length, 2);
    assert.deepEqual(u2.regions[0], c1);
    assert.deepEqual(u2.regions[1], movedAnnulus);

    // Undo move/resize -> original annulus
    const u3 = hist.undo();
    assert.ok(u3);
    assert.deepEqual(u3.regions[1], a1);

    // Redo move/resize
    const r1 = hist.redo();
    assert.ok(r1);
    assert.deepEqual(r1.regions[1], movedAnnulus);

    // Committing a new mutation after undo clears the redo stack
    hist.add({ kind: 'circle', cx: 5, cy: 5, r: 2 });
    assert.equal(hist.canRedo, false);
    assert.equal(hist.redoCount, 0);
  });

  it('deduplicates identical no-op commits', () => {
    const hist = new ApertureHistory();
    const c1: Region2D = { kind: 'circle', cx: 10, cy: 10, r: 5 };
    assert.equal(hist.commit([c1], 0), true);
    assert.equal(hist.undoCount, 1);
    assert.equal(hist.commit([{ kind: 'circle', cx: 10, cy: 10, r: 5 }], 0), false);
    assert.equal(hist.undoCount, 1);
  });

  it('enforces bounded snapshot limit (50 by default)', () => {
    const hist = new ApertureHistory(50);
    for (let i = 1; i <= 65; i++) {
      hist.commit([{ kind: 'circle', cx: i, cy: i, r: 3 }], 0);
    }
    assert.equal(hist.undoCount, 50);

    let steps = 0;
    let last = hist.current();
    while (hist.canUndo) {
      const next = hist.undo();
      assert.ok(next);
      last = next;
      steps++;
    }
    assert.equal(steps, 50);
    // Earliest retained snapshot is state 15 (65 - 50)
    assert.equal((last.regions[0] as Extract<Region2D, { kind: 'circle' }>).cx, 15);
  });

  it('deep-clones polygon vertices so external mutations cannot corrupt history', () => {
    const hist = new ApertureHistory();
    const poly: Region2D = {
      kind: 'polygon',
      vertices: [
        [1, 1],
        [5, 1],
        [5, 5],
      ],
    };
    hist.add(poly);
    poly.vertices[0][0] = 999;

    const snap = hist.current();
    assert.equal((snap.regions[0] as Extract<Region2D, { kind: 'polygon' }>).vertices[0][0], 1);
    (snap.regions[0] as Extract<Region2D, { kind: 'polygon' }>).vertices[1][1] = 888;
    assert.equal((hist.current().regions[0] as Extract<Region2D, { kind: 'polygon' }>).vertices[1][1], 1);
  });
});

describe('Aperture hit-testing and geometry transforms', () => {
  it('hit-tests circle and annulus rims vs interiors and prioritizes active handles', () => {
    const regions: Region2D[] = [
      { kind: 'circle', cx: 20, cy: 20, r: 10 },
      { kind: 'annulus', cx: 50, cy: 50, r_inner: 6, r_outer: 14 },
    ];
    // Circle rim -> resize-r
    assert.deepEqual(hitTestApertureRegions(regions, 30, 20, 2.5, 0), { index: 0, mode: 'resize-r' });
    // Circle interior -> move
    assert.deepEqual(hitTestApertureRegions(regions, 22, 20, 2.5, 0), { index: 0, mode: 'move' });
    // Annulus inner rim -> resize-inner
    assert.deepEqual(hitTestApertureRegions(regions, 56, 50, 2.5, 1), { index: 1, mode: 'resize-inner' });
    // Annulus outer rim -> resize-outer
    assert.deepEqual(hitTestApertureRegions(regions, 64, 50, 2.5, 1), { index: 1, mode: 'resize-outer' });
    // Annulus body -> move
    assert.deepEqual(hitTestApertureRegions(regions, 50, 50, 2.5, 1), { index: 1, mode: 'move' });
    // Miss
    assert.equal(hitTestApertureRegions(regions, 2, 2, 2.5, 1), null);
  });

  it('translates regions while clamping to map bounds', () => {
    const circle: Region2D = { kind: 'circle', cx: 10, cy: 10, r: 4 };
    const moved = translateRegion(circle, 500, -50, { width: 64, height: 64 });
    assert.deepEqual(moved, { kind: 'circle', cx: 64, cy: 0, r: 4 });

    const poly: Region2D = {
      kind: 'polygon',
      vertices: [
        [10, 10],
        [20, 10],
        [15, 20],
      ],
    };
    const movedPoly = translateRegion(poly, 5, -3, { width: 64, height: 64 });
    assert.deepEqual(movedPoly, {
      kind: 'polygon',
      vertices: [
        [15, 7],
        [25, 7],
        [20, 17],
      ],
    });
  });

  it('resizes circle and annulus while enforcing safe minimum/inner-outer invariants', () => {
    const circle: Region2D = { kind: 'circle', cx: 20, cy: 20, r: 8 };
    const resizedCircle = resizeRegion(circle, 'resize-r', 35, 20, { width: 64, height: 64 });
    assert.equal((resizedCircle as Extract<Region2D, { kind: 'circle' }>).r, 15);

    const annulus: Region2D = { kind: 'annulus', cx: 20, cy: 20, r_inner: 5, r_outer: 12 };
    // Trying to drag inner past outer clamps to r_outer - 1
    const innerClamped = resizeRegion(annulus, 'resize-inner', 40, 20, { width: 64, height: 64 });
    assert.equal((innerClamped as Extract<Region2D, { kind: 'annulus' }>).r_inner, 11);
    // Trying to drag outer inside inner clamps to r_inner + 1
    const outerClamped = resizeRegion(annulus, 'resize-outer', 22, 20, { width: 64, height: 64 });
    assert.equal((outerClamped as Extract<Region2D, { kind: 'annulus' }>).r_outer, 6);
  });
});

describe('matchApertureShortcut', () => {
  it('classifies Ctrl/Cmd+Z, Ctrl/Cmd+Shift+Z, Ctrl+Y, and Delete/Backspace', () => {
    assert.equal(
      matchApertureShortcut({ key: 'z', ctrlKey: true, metaKey: false, shiftKey: false, altKey: false }),
      'undo',
    );
    assert.equal(
      matchApertureShortcut({ key: 'Z', ctrlKey: false, metaKey: true, shiftKey: false, altKey: false }),
      'undo',
    );
    assert.equal(
      matchApertureShortcut({ key: 'z', ctrlKey: true, metaKey: false, shiftKey: true, altKey: false }),
      'redo',
    );
    assert.equal(
      matchApertureShortcut({ key: 'Z', ctrlKey: false, metaKey: true, shiftKey: true, altKey: false }),
      'redo',
    );
    assert.equal(
      matchApertureShortcut({ key: 'y', ctrlKey: true, metaKey: false, shiftKey: false, altKey: false }),
      'redo',
    );
    assert.equal(
      matchApertureShortcut({ key: 'Delete', ctrlKey: false, metaKey: false, shiftKey: false, altKey: false }),
      'delete',
    );
    assert.equal(
      matchApertureShortcut({ key: 'Backspace', ctrlKey: false, metaKey: false, shiftKey: false, altKey: false }),
      'delete',
    );
    assert.equal(
      matchApertureShortcut({ key: 'z', ctrlKey: true, metaKey: false, shiftKey: false, altKey: true }),
      null,
    );
    assert.equal(
      matchApertureShortcut({ key: 'Delete', ctrlKey: true, metaKey: false, shiftKey: false, altKey: false }),
      null,
    );
  });
});
