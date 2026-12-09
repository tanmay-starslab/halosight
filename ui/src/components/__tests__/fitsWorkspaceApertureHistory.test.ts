import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Observatory2DInspector, type Map2DDescriptor } from '../Observatory2DInspector';
import { withDom } from '../../test/domHarness';

function makeTestMap(size = 64): Map2DDescriptor {
  const values = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = x - size * 0.5;
      const dy = y - size * 0.5;
      values[y * size + x] = Math.exp(-(dx * dx + dy * dy) / 120) + 0.1;
    }
  }
  return {
    values,
    width: size,
    height: size,
    label: 'HI Column',
    unit: 'cm^-2',
    halfExtentKpc: 50,
    redshift: 0.05,
    distanceMpc: 200,
    yUp: false,
  };
}

function makePointerEvent(type: string, clientX: number, clientY: number, pointerId = 1): Event {
  const ev = new Event(type, { bubbles: true, cancelable: true }) as PointerEvent;
  Object.defineProperties(ev, {
    button: { value: 0 },
    pointerId: { value: pointerId },
    clientX: { value: clientX },
    clientY: { value: clientY },
  });
  return ev;
}

describe('FitsWorkspace / Observatory2DInspector aperture undo/redo/clear & rAF drag integration', () => {
  it('wires Undo, Redo, and Clear toolbar buttons with disabled states, count indicator, and data-tip tooltips', async () => {
    await withDom(async ({ document }) => {
      const map = makeTestMap();
      let redraws = 0;
      const inspector = new Observatory2DInspector({
        scopeId: 'test-fits',
        getActiveMap: () => map,
        onRedraw: () => {
          redraws++;
        },
        isHostOpen: () => true,
      });
      document.body.appendChild(inspector.toolbarEl);

      try {
        const undoBtn = inspector.toolbarEl.querySelector<HTMLButtonElement>('[data-obs2d-undo]');
        const redoBtn = inspector.toolbarEl.querySelector<HTMLButtonElement>('[data-obs2d-redo]');
        const clearBtn = inspector.toolbarEl.querySelector<HTMLButtonElement>('[data-obs2d-clear]');
        const clearCount = inspector.toolbarEl.querySelector<HTMLElement>('[data-obs2d-clear-count]');

        assert.ok(undoBtn && redoBtn && clearBtn && clearCount);
        // No raw title= attributes (strict tooltip invariant)
        assert.equal(undoBtn.getAttribute('title'), null);
        assert.equal(redoBtn.getAttribute('title'), null);
        assert.equal(clearBtn.getAttribute('title'), null);
        assert.ok(undoBtn.getAttribute('data-tip'));
        assert.ok(undoBtn.getAttribute('data-tip-shortcut'));
        assert.ok(redoBtn.getAttribute('data-tip-shortcut'));

        // Initially disabled
        assert.equal(undoBtn.disabled, true);
        assert.equal(redoBtn.disabled, true);
        assert.equal(clearBtn.disabled, true);
        assert.equal(clearCount.textContent, '');

        // Add two apertures
        inspector.addRegion({ kind: 'circle', cx: 20, cy: 20, r: 6 });
        assert.equal(undoBtn.disabled, false);
        assert.equal(redoBtn.disabled, true);
        assert.equal(clearBtn.disabled, false);
        assert.equal(clearCount.textContent, '(1)');

        inspector.addRegion({ kind: 'annulus', cx: 40, cy: 40, r_inner: 4, r_outer: 9 });
        assert.equal(clearCount.textContent, '(2)');

        // Undo via toolbar button
        undoBtn.click();
        assert.equal(inspector.getRegions().length, 1);
        assert.equal(redoBtn.disabled, false);
        assert.equal(clearCount.textContent, '(1)');

        // Redo via toolbar button
        redoBtn.click();
        assert.equal(inspector.getRegions().length, 2);
        assert.equal(redoBtn.disabled, true);
        assert.equal(clearCount.textContent, '(2)');

        // Clear via toolbar button -> undoable!
        clearBtn.click();
        assert.equal(inspector.getRegions().length, 0);
        assert.equal(clearBtn.disabled, true);
        assert.equal(clearCount.textContent, '');
        assert.equal(undoBtn.disabled, false);

        undoBtn.click();
        assert.equal(inspector.getRegions().length, 2);
        assert.equal(clearBtn.disabled, false);
        assert.equal(clearCount.textContent, '(2)');
        assert.ok(redraws > 0);
      } finally {
        inspector.destroy();
      }
    });
  });

  it('handles Ctrl/Cmd+Z, Ctrl/Cmd+Shift+Z, Ctrl+Y, and Delete/Backspace without hijacking inputs or TerminalDrawer', async () => {
    await withDom(async ({ window, document }) => {
      const map = makeTestMap();
      const stage = document.createElement('div');
      stage.className = 'cgs-fits-workspace';
      const canvas = document.createElement('canvas');
      canvas.className = 'cgs-fits-canvas';
      canvas.tabIndex = 0;
      stage.appendChild(canvas);
      document.body.appendChild(stage);

      const input = document.createElement('input');
      document.body.appendChild(input);

      const terminal = document.createElement('div');
      terminal.className = 'terminal-drawer';
      const termInner = document.createElement('div');
      termInner.tabIndex = 0;
      terminal.appendChild(termInner);
      document.body.appendChild(terminal);

      const inspector = new Observatory2DInspector({
        scopeId: 'test-kb',
        getActiveMap: () => map,
        onRedraw: () => {},
        isHostOpen: () => true,
      });
      stage.appendChild(inspector.toolbarEl);
      const detach = inspector.attachCanvas(
        canvas,
        () => ({ x: 0, y: 0, w: 64, h: 64 }),
        undefined,
        () => canvas.focus(),
      );

      try {
        inspector.addRegion({ kind: 'circle', cx: 16, cy: 16, r: 5 });
        inspector.addRegion({ kind: 'circle', cx: 40, cy: 40, r: 6 });
        assert.equal(inspector.getRegions().length, 2);

        const fireKey = (
          el: HTMLElement,
          init: { key: string; ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean; altKey?: boolean },
        ) => {
          el.dispatchEvent(
            new window.KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }) as unknown as Event,
          );
        };

        // Input element must NOT be hijacked by Ctrl+Z or Delete
        input.focus();
        fireKey(input, { key: 'z', ctrlKey: true });
        fireKey(input, { key: 'Delete' });
        assert.equal(inspector.getRegions().length, 2);

        // TerminalDrawer must NOT be hijacked
        termInner.focus();
        fireKey(termInner, { key: 'z', ctrlKey: true });
        fireKey(termInner, { key: 'Backspace' });
        assert.equal(inspector.getRegions().length, 2);

        // Focus canvas: Ctrl+Z -> Undo
        canvas.focus();
        fireKey(canvas, { key: 'z', ctrlKey: true });
        assert.equal(inspector.getRegions().length, 1);

        // Ctrl+Shift+Z -> Redo
        fireKey(canvas, { key: 'z', ctrlKey: true, shiftKey: true });
        assert.equal(inspector.getRegions().length, 2);

        // Cmd+Z -> Undo, Ctrl+Y -> Redo
        fireKey(canvas, { key: 'z', metaKey: true });
        assert.equal(inspector.getRegions().length, 1);
        fireKey(canvas, { key: 'y', ctrlKey: true });
        assert.equal(inspector.getRegions().length, 2);

        // Delete removes selected aperture when canvas is focused
        fireKey(canvas, { key: 'Delete' });
        assert.equal(inspector.getRegions().length, 1);

        // Backspace removes remaining selected aperture
        fireKey(canvas, { key: 'Backspace' });
        assert.equal(inspector.getRegions().length, 0);

        // Undo restores deleted aperture
        fireKey(canvas, { key: 'z', ctrlKey: true });
        assert.equal(inspector.getRegions().length, 1);
      } finally {
        detach();
        inspector.destroy();
      }
    });
  });

  it('coalesces aperture drag/resize redraws via rAF and commits only ONE history snapshot on pointerup', async () => {
    await withDom(async ({ document }) => {
      const map = makeTestMap(64);
      const canvas = document.createElement('canvas');
      canvas.getBoundingClientRect = () =>
        ({
          left: 0,
          top: 0,
          width: 64,
          height: 64,
          right: 64,
          bottom: 64,
          x: 0,
          y: 0,
          toJSON: () => ({}),
        }) as DOMRect;
      document.body.appendChild(canvas);

      // Intercept requestAnimationFrame so we can verify rAF coalescing deterministically
      const rafQueue: Array<FrameRequestCallback> = [];
      const origRaf = globalThis.requestAnimationFrame;
      const origCancelRaf = globalThis.cancelAnimationFrame;
      globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
        rafQueue.push(cb);
        return rafQueue.length;
      }) as typeof requestAnimationFrame;
      globalThis.cancelAnimationFrame = ((id: number) => {
        if (id >= 1 && id <= rafQueue.length) {
          rafQueue[id - 1] = () => {};
        }
      }) as typeof cancelAnimationFrame;

      let redraws = 0;
      const inspector = new Observatory2DInspector({
        scopeId: 'test-drag',
        getActiveMap: () => map,
        onRedraw: () => {
          redraws++;
        },
        isHostOpen: () => true,
      });
      const detach = inspector.attachCanvas(canvas, () => ({ x: 0, y: 0, w: 64, h: 64 }));

      try {
        inspector.addRegion({ kind: 'circle', cx: 20, cy: 20, r: 8 });
        inspector.setTool('cursor');
        redraws = 0;

        // Pointer down inside circle body -> start move drag
        canvas.dispatchEvent(makePointerEvent('pointerdown', 20, 20));
        assert.equal(inspector.isInteractingWithRegion(), true);
        const redrawsAfterDown = redraws;

        // Fire 10 rapid pointermove events before the next animation frame
        for (let step = 1; step <= 10; step++) {
          canvas.dispatchEvent(makePointerEvent('pointermove', 20 + step * 2, 20 + step));
        }
        // Zero extra redraws until rAF flushes (rAF-coalesced!)
        assert.equal(redraws, redrawsAfterDown);

        // Flush rAF -> single coalesced redraw
        while (rafQueue.length > 0) {
          rafQueue.shift()!(16);
        }
        assert.equal(redraws, redrawsAfterDown + 1);

        // Region moved live, but history has NOT been spammed yet
        const duringDrag = inspector.getRegions()[0];
        assert.equal(duringDrag.kind, 'circle');
        if (duringDrag.kind === 'circle') {
          assert.equal(duringDrag.cx, 40);
          assert.equal(duringDrag.cy, 30);
        }

        // Release pointer -> commits exactly ONE history snapshot
        canvas.dispatchEvent(makePointerEvent('pointerup', 42, 31));
        assert.equal(inspector.isInteractingWithRegion(), false);

        const afterDrop = inspector.getRegions()[0];
        assert.equal(afterDrop.kind, 'circle');
        if (afterDrop.kind === 'circle') {
          assert.equal(afterDrop.cx, 42);
          assert.equal(afterDrop.cy, 31);
        }

        // Single undo returns all the way back to (20, 20)!
        assert.equal(inspector.undoRegion(), true);
        const afterUndo = inspector.getRegions()[0];
        assert.equal(afterUndo.kind, 'circle');
        if (afterUndo.kind === 'circle') {
          assert.equal(afterUndo.cx, 20);
          assert.equal(afterUndo.cy, 20);
        }

        // Now test resize via circle rim (cx=20, cy=20, r=8 -> rim at x=28, y=20)
        canvas.dispatchEvent(makePointerEvent('pointerdown', 28, 20));
        canvas.dispatchEvent(makePointerEvent('pointermove', 36, 20));
        while (rafQueue.length > 0) {
          rafQueue.shift()!(32);
        }
        canvas.dispatchEvent(makePointerEvent('pointerup', 36, 20));
        const afterResize = inspector.getRegions()[0];
        assert.equal(afterResize.kind, 'circle');
        if (afterResize.kind === 'circle') {
          assert.equal(afterResize.r, 16);
        }

        // Single undo restores radius back to 8
        assert.equal(inspector.undoRegion(), true);
        const afterResizeUndo = inspector.getRegions()[0];
        assert.equal(afterResizeUndo.kind, 'circle');
        if (afterResizeUndo.kind === 'circle') {
          assert.equal(afterResizeUndo.r, 8);
        }

        // Fast drag that releases BEFORE any rAF fires still applies final drop position
        canvas.dispatchEvent(makePointerEvent('pointerdown', 20, 20));
        canvas.dispatchEvent(makePointerEvent('pointermove', 34, 28));
        // Deliberately do NOT flush rafQueue before pointerup
        canvas.dispatchEvent(makePointerEvent('pointerup', 34, 28));
        const afterFastDrop = inspector.getRegions()[0];
        assert.equal(afterFastDrop.kind, 'circle');
        if (afterFastDrop.kind === 'circle') {
          assert.equal(afterFastDrop.cx, 34);
          assert.equal(afterFastDrop.cy, 28);
        }

        // Pressing Undo mid-drag cancels the active pointer edit so subsequent rAF/pointerup cannot corrupt state
        canvas.dispatchEvent(makePointerEvent('pointerdown', 34, 28));
        canvas.dispatchEvent(makePointerEvent('pointermove', 50, 50));
        assert.equal(inspector.isInteractingWithRegion(), true);
        assert.equal(inspector.undoRegion(), true);
        assert.equal(inspector.isInteractingWithRegion(), false);
        while (rafQueue.length > 0) {
          rafQueue.shift()!(48);
        }
        canvas.dispatchEvent(makePointerEvent('pointerup', 50, 50));
        const afterMidDragUndo = inspector.getRegions()[0];
        assert.equal(afterMidDragUndo.kind, 'circle');
        if (afterMidDragUndo.kind === 'circle') {
          assert.equal(afterMidDragUndo.cx, 20);
          assert.equal(afterMidDragUndo.cy, 20);
        }

        // Selecting an imported ellipse clears previous region stats
        inspector.addRegion({ kind: 'ellipse', cx: 48, cy: 48, rx: 6, ry: 4, angle_deg: 0 });
        canvas.dispatchEvent(makePointerEvent('pointerdown', 48, 48));
        canvas.dispatchEvent(makePointerEvent('pointerup', 48, 48));
        const statsMeta = inspector.drawerEl.querySelector('[data-obs2d-stats-meta]');
        assert.deepEqual(
          [...(statsMeta?.children ?? [])].map((el) => el.textContent),
          ['ELLIPSE', 'Region stats unavailable'],
        );
      } finally {
        globalThis.requestAnimationFrame = origRaf;
        globalThis.cancelAnimationFrame = origCancelRaf;
        detach();
        inspector.destroy();
      }
    });
  });
});
