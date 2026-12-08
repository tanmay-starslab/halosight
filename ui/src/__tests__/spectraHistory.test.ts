import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  DEFAULT_SPECTRA_HISTORY_LIMIT,
  MIN_SPECTRA_VEL_SPAN_KMS,
  SpectraHistory,
  createDefaultSpectraSnapshot,
  isEditableShortcutTarget,
  isSpectraViewZoomed,
  matchSpectraHistoryShortcut,
  normalizeSpectraSnapshot,
  panVelocityWindow,
  spectraSnapshotsEqual,
  zoomVelocityWindow,
} from '../lib/spectraHistory';

describe('SpectraHistory (Wave 165B)', () => {
  it('initializes with default 50-snapshot bound and empty undo/redo stacks', () => {
    const history = new SpectraHistory();
    assert.equal(history.maxSize, DEFAULT_SPECTRA_HISTORY_LIMIT);
    assert.equal(history.maxSize, 50);
    assert.equal(history.canUndo, false);
    assert.equal(history.canRedo, false);
    assert.equal(history.undoCount, 0);
    assert.equal(history.redoCount, 0);
    assert.deepEqual(history.current(), createDefaultSpectraSnapshot(600));
  });

  it('deduplicates identical consecutive snapshots without clearing redo', () => {
    const initial = createDefaultSpectraSnapshot(600);
    const history = new SpectraHistory(50, initial);

    assert.equal(history.commit(createDefaultSpectraSnapshot(600)), false);
    assert.equal(history.canUndo, false);

    const zoomed = createDefaultSpectraSnapshot(600, { velMinKms: -200, velMaxKms: 200 });
    assert.equal(history.commit(zoomed), true);
    assert.equal(history.commit({ ...zoomed }), false);
    assert.equal(history.undoCount, 1);

    const undone = history.undo();
    assert.deepEqual(undone, initial);
    assert.equal(history.canRedo, true);

    // Committing the exact current state must be a no-op and preserve redo stack
    assert.equal(history.commit(initial), false);
    assert.equal(history.canRedo, true);
  });

  it('enforces the bounded 50-snapshot cap by evicting the oldest entries', () => {
    const history = new SpectraHistory(50, createDefaultSpectraSnapshot(600));
    for (let i = 1; i <= 75; i++) {
      history.commit(
        createDefaultSpectraSnapshot(600, {
          velMinKms: -600 + i * 2,
          velMaxKms: 600 - i * 2,
        }),
      );
    }

    assert.equal(history.undoCount, 50);
    assert.equal(history.canUndo, true);

    let steps = 0;
    let last = history.current();
    while (history.canUndo) {
      const prev = history.undo();
      assert.notEqual(prev, null);
      last = prev!;
      steps += 1;
    }
    assert.equal(steps, 50);
    // Oldest retained snapshot is i = 25 (-550..550)
    assert.equal(last.velMinKms, -550);
    assert.equal(last.velMaxKms, 550);
    assert.equal(history.redoCount, 50);
  });

  it('round-trips zoom, pan, sightline, ion, band, and layout states through undo/redo', () => {
    const s0 = createDefaultSpectraSnapshot(600, {
      sightlineId: 'ray_001',
      selectedIonId: null,
      bandFilter: 'ALL',
      layoutMode: 'grid',
    });
    const s1 = createDefaultSpectraSnapshot(600, {
      velMinKms: -180,
      velMaxKms: 140,
      sightlineId: 'ray_001',
      selectedIonId: 'OVI',
      bandFilter: 'UV',
      layoutMode: 'grid',
    });
    const s2 = createDefaultSpectraSnapshot(600, {
      velMinKms: -80,
      velMaxKms: 240,
      sightlineId: 'cust_0123456789',
      selectedIonId: 'HI',
      bandFilter: 'ALL',
      layoutMode: 'stack',
    });

    const history = new SpectraHistory(50, s0);
    assert.equal(history.commit(s1), true);
    assert.equal(history.commit(s2), true);

    assert.deepEqual(history.undo(), s1);
    assert.deepEqual(history.undo(), s0);
    assert.equal(history.undo(), null);

    assert.deepEqual(history.redo(), s1);
    assert.deepEqual(history.redo(), s2);
    assert.equal(history.redo(), null);

    // Branching after undo clears redo
    assert.deepEqual(history.undo(), s1);
    const s3 = createDefaultSpectraSnapshot(400, { sightlineId: 'ray_002' });
    assert.equal(history.commit(s3), true);
    assert.equal(history.canRedo, false);
    assert.deepEqual(history.current(), s3);

    // Reset clears both stacks
    history.reset(s0);
    assert.equal(history.canUndo, false);
    assert.equal(history.canRedo, false);
    assert.deepEqual(history.current(), s0);
  });

  it('normalizes reversed, tiny, or out-of-bounds velocity ranges cleanly', () => {
    const reversed = normalizeSpectraSnapshot({
      velMinKms: 150,
      velMaxKms: -100,
      velWindowKms: 600,
      sightlineId: null,
      selectedIonId: null,
      bandFilter: 'ALL',
      layoutMode: 'grid',
    });
    assert.equal(reversed.velMinKms, -100);
    assert.equal(reversed.velMaxKms, 150);

    const tiny = normalizeSpectraSnapshot({
      velMinKms: 50,
      velMaxKms: 52,
      velWindowKms: 600,
      sightlineId: null,
      selectedIonId: null,
      bandFilter: 'ALL',
      layoutMode: 'grid',
    });
    assert.equal(tiny.velMaxKms - tiny.velMinKms, MIN_SPECTRA_VEL_SPAN_KMS);

    const nearFull = normalizeSpectraSnapshot({
      velMinKms: -599.7,
      velMaxKms: 599.8,
      velWindowKms: 600,
      sightlineId: null,
      selectedIonId: null,
      bandFilter: 'ALL',
      layoutMode: 'grid',
    });
    assert.equal(nearFull.velMinKms, -600);
    assert.equal(nearFull.velMaxKms, 600);
    assert.equal(isSpectraViewZoomed(nearFull), false);
    assert.equal(spectraSnapshotsEqual(nearFull, createDefaultSpectraSnapshot(600)), true);
  });
});

describe('Spectra zoom & pan pure math (Wave 165B)', () => {
  it('zoomVelocityWindow keeps the cursor anchor velocity pinned at the same normalized fraction', () => {
    const anchor = 150;
    const [lo, hi] = zoomVelocityWindow(-600, 600, 600, anchor, 0.5);
    assert.ok(Math.abs(hi - lo - 600) < 1e-6);
    const prevFrac = (anchor - -600) / 1200;
    const nextFrac = (anchor - lo) / (hi - lo);
    assert.ok(Math.abs(nextFrac - prevFrac) < 1e-6);
    assert.equal(isSpectraViewZoomed({ velMinKms: lo, velMaxKms: hi, velWindowKms: 600 }), true);
  });

  it('zoomVelocityWindow clamps minimum span and snaps cleanly back to full range on zoom out', () => {
    const [loIn, hiIn] = zoomVelocityWindow(-20, 20, 600, 0, 0.1);
    assert.equal(hiIn - loIn, MIN_SPECTRA_VEL_SPAN_KMS);

    const [loOut, hiOut] = zoomVelocityWindow(-400, 400, 600, 0, 2.0);
    assert.equal(loOut, -600);
    assert.equal(hiOut, 600);
  });

  it('panVelocityWindow preserves exact span and clamps to [-fullHalf, +fullHalf]', () => {
    const [lo1, hi1] = panVelocityWindow(-200, 200, 600, 125);
    assert.equal(lo1, -75);
    assert.equal(hi1, 325);
    assert.equal(hi1 - lo1, 400);

    const [lo2, hi2] = panVelocityWindow(-200, 200, 600, 900);
    assert.equal(lo2, 200);
    assert.equal(hi2, 600);
    assert.equal(hi2 - lo2, 400);

    const [lo3, hi3] = panVelocityWindow(-200, 200, 600, -900);
    assert.equal(lo3, -600);
    assert.equal(hi3, -200);
    assert.equal(hi3 - lo3, 400);
  });
});

describe('Spectra history keyboard shortcut classifier (Wave 165B)', () => {
  it('maps Ctrl/Cmd+Z, Ctrl/Cmd+Shift+Z, Ctrl/Cmd+Y, and Ctrl/Cmd+0 accurately', () => {
    assert.equal(
      matchSpectraHistoryShortcut({ key: 'z', ctrlKey: true, metaKey: false, shiftKey: false, altKey: false }),
      'undo',
    );
    assert.equal(
      matchSpectraHistoryShortcut({ key: 'Z', ctrlKey: false, metaKey: true, shiftKey: false, altKey: false }),
      'undo',
    );
    assert.equal(
      matchSpectraHistoryShortcut({ key: 'Z', ctrlKey: true, metaKey: false, shiftKey: true, altKey: false }),
      'redo',
    );
    assert.equal(
      matchSpectraHistoryShortcut({ key: 'z', ctrlKey: false, metaKey: true, shiftKey: true, altKey: false }),
      'redo',
    );
    assert.equal(
      matchSpectraHistoryShortcut({ key: 'y', ctrlKey: true, metaKey: false, shiftKey: false, altKey: false }),
      'redo',
    );
    assert.equal(
      matchSpectraHistoryShortcut({ key: '0', ctrlKey: false, metaKey: true, shiftKey: false, altKey: false }),
      'reset-zoom',
    );

    // Ignores Alt-modified or unmodified keys
    assert.equal(
      matchSpectraHistoryShortcut({ key: 'z', ctrlKey: true, metaKey: false, shiftKey: false, altKey: true }),
      null,
    );
    assert.equal(
      matchSpectraHistoryShortcut({ key: 'z', ctrlKey: false, metaKey: false, shiftKey: false, altKey: false }),
      null,
    );
  });

  it('identifies editable inputs so native text undo/redo is never hijacked', () => {
    assert.equal(isEditableShortcutTarget({ tagName: 'INPUT' } as unknown as EventTarget), true);
    assert.equal(isEditableShortcutTarget({ tagName: 'TEXTAREA' } as unknown as EventTarget), true);
    assert.equal(isEditableShortcutTarget({ tagName: 'SELECT' } as unknown as EventTarget), true);
    assert.equal(
      isEditableShortcutTarget({ tagName: 'DIV', isContentEditable: true } as unknown as EventTarget),
      true,
    );
    assert.equal(
      isEditableShortcutTarget({ tagName: 'CANVAS', isContentEditable: false } as unknown as EventTarget),
      false,
    );
    assert.equal(isEditableShortcutTarget(null), false);
  });
});
