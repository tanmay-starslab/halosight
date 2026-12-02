import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  isEditableShortcutTarget,
  UndoHistoryStack,
  type UndoSnapshotInput,
} from '../undoHistory';

function snap(overrides: Partial<UndoSnapshotInput> = {}): UndoSnapshotInput {
  return {
    scale: 'CGM',
    objectId: 'obj-1',
    objectLabel: 'Halo 1',
    sightlineIdx: 0,
    sightlineId: 'sl-0',
    rightTab: 'spectra',
    splitMode: 'split',
    ...overrides,
  };
}

describe('state/undoHistory UndoHistoryStack', () => {
  it('supports push, deduplication, undo/redo, peek, and forward truncation', () => {
    const stack = new UndoHistoryStack(10);
    assert.equal(stack.size(), 0);
    assert.equal(stack.canUndo(), false);
    assert.equal(stack.canRedo(), false);
    assert.equal(stack.undo(), null);
    assert.equal(stack.redo(), null);

    stack.push(snap({ objectId: 'obj-1', sightlineIdx: 1.9, sightlineId: '  sl-1  ' }));
    assert.equal(stack.size(), 1);
    assert.equal(stack.current()?.sightlineIdx, 1);
    assert.equal(stack.current()?.sightlineId, 'sl-1');

    // Consecutive duplicate (after normalization) is ignored
    stack.push(snap({ objectId: 'obj-1', sightlineIdx: 1, sightlineId: 'sl-1' }));
    assert.equal(stack.size(), 1);

    stack.push(snap({ objectId: 'obj-2', rightTab: 'analysis' }));
    stack.push(snap({ objectId: 'obj-3', splitMode: '3d' }));
    assert.equal(stack.size(), 3);
    assert.equal(stack.canUndo(), true);
    assert.equal(stack.canRedo(), false);
    assert.equal(stack.peekUndo()?.objectId, 'obj-2');

    const u1 = stack.undo();
    assert.equal(u1?.objectId, 'obj-2');
    assert.equal(stack.canRedo(), true);
    assert.equal(stack.peekRedo()?.objectId, 'obj-3');

    const r1 = stack.redo();
    assert.equal(r1?.objectId, 'obj-3');

    // Undo and push new branch truncates redo history
    stack.undo();
    stack.push(snap({ objectId: 'obj-4' }));
    assert.equal(stack.size(), 3);
    assert.equal(stack.canRedo(), false);
    assert.equal(stack.current()?.objectId, 'obj-4');
  });

  it('enforces minimum and maximum stack depth bounds', () => {
    // Constructor clamps maxDepth to at least 2
    const tiny = new UndoHistoryStack(0);
    tiny.push(snap({ objectId: 'a' }));
    tiny.push(snap({ objectId: 'b' }));
    tiny.push(snap({ objectId: 'c' }));
    assert.equal(tiny.size(), 2);
    assert.equal(tiny.undo()?.objectId, 'b');
    assert.equal(tiny.canUndo(), false);

    // Bounded ring buffer at maxDepth = 5
    const bounded = new UndoHistoryStack(5);
    for (let i = 0; i < 8; i++) {
      bounded.push(snap({ objectId: `obj-${i}` }));
    }
    assert.equal(bounded.size(), 5);
    assert.equal(bounded.current()?.objectId, 'obj-7');
    let oldest = bounded.current()?.objectId;
    while (bounded.canUndo()) {
      oldest = bounded.undo()?.objectId;
    }
    assert.equal(oldest, 'obj-3');
  });

  it('suppresses pushes during runWithoutRecording and handles clear/subscribers', async () => {
    const stack = new UndoHistoryStack(5);
    let notified = 0;
    const unsub1 = stack.subscribe(() => {
      notified += 1;
    });
    const unsub2 = stack.subscribe(() => {
      throw new Error('listener error');
    });

    try {
      stack.push(snap({ objectId: 'a' }));
      assert.equal(notified, 1);

      await stack.runWithoutRecording(() => {
        assert.equal(stack.isRestoring(), true);
        stack.push(snap({ objectId: 'b' }));
      });
      assert.equal(stack.isRestoring(), false);
      assert.equal(stack.size(), 1);
      assert.equal(notified, 1);

      stack.clear();
      assert.equal(stack.size(), 0);
      assert.equal(notified, 2);
      stack.clear();
      assert.equal(notified, 2);
    } finally {
      unsub1();
      unsub2();
    }
  });
});

describe('state/undoHistory isEditableShortcutTarget', () => {
  it('returns false for null or when HTMLElement is unavailable', () => {
    assert.equal(isEditableShortcutTarget(null), false);
    assert.equal(isEditableShortcutTarget({} as EventTarget), false);
  });

  it('detects INPUT, TEXTAREA, SELECT, contentEditable, and nested contentEditable targets', () => {
    const origHtmlElement = globalThis.HTMLElement;

    class FakeHTMLElement {
      tagName: string;
      isContentEditable: boolean;
      private editableAncestor: boolean;

      constructor(tagName: string, isContentEditable = false, editableAncestor = false) {
        this.tagName = tagName;
        this.isContentEditable = isContentEditable;
        this.editableAncestor = editableAncestor;
      }

      closest(_selector: string): FakeHTMLElement | null {
        return this.editableAncestor ? this : null;
      }
    }

    try {
      (globalThis as unknown as { HTMLElement: unknown }).HTMLElement = FakeHTMLElement;

      assert.equal(isEditableShortcutTarget(new FakeHTMLElement('INPUT') as unknown as EventTarget), true);
      assert.equal(isEditableShortcutTarget(new FakeHTMLElement('TEXTAREA') as unknown as EventTarget), true);
      assert.equal(isEditableShortcutTarget(new FakeHTMLElement('SELECT') as unknown as EventTarget), true);
      assert.equal(isEditableShortcutTarget(new FakeHTMLElement('DIV', true) as unknown as EventTarget), true);
      assert.equal(isEditableShortcutTarget(new FakeHTMLElement('SPAN', false, true) as unknown as EventTarget), true);
      assert.equal(isEditableShortcutTarget(new FakeHTMLElement('BUTTON', false, false) as unknown as EventTarget), false);
      assert.equal(isEditableShortcutTarget(new FakeHTMLElement('CANVAS', false, false) as unknown as EventTarget), false);
    } finally {
      (globalThis as unknown as { HTMLElement: unknown }).HTMLElement = origHtmlElement;
    }
  });
});
