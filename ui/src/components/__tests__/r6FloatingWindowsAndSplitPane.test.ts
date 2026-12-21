import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Window as HappyWindow } from 'happy-dom';
import {
  BASE_FLOATING_Z_INDEX,
  FloatingWindowManager,
  MIN_WINDOW_HEIGHT,
  MIN_WINDOW_WIDTH,
  RESIZE_DIRECTIONS,
  clampWindowRect,
  computeCascadeRect,
  computeDragRect,
  computeResizeRect,
  computeSnapRect,
  computeTileLayoutRects,
  type BroadcastChannelLike,
  type ViewportBounds,
} from '../FloatingWindowManager';
import {
  DEFAULT_SPLIT_RATIO,
  MAX_SPLIT_RATIO,
  MIN_SPLIT_RATIO,
  SPLIT_RATIO_STORAGE_KEY,
  SplitPane,
  clampSplitRatio,
  computeSplitDragRatio,
} from '../SplitPane';
import { ToolkitPopoutView } from '../ToolkitPopoutView';
import { store } from '../../state/store';
import { settingsStore } from '../../state/settings';
import { workspaceRouter } from '../../state/workspaceRouter';
import { withDom } from '../../test/domHarness';

function assertFiniteRectInViewport(
  rect: { x: number; y: number; width: number; height: number },
  vp: ViewportBounds,
  label: string,
): void {
  for (const key of ['x', 'y', 'width', 'height'] as const) {
    assert.equal(Number.isFinite(rect[key]), true, `${label}.${key} must be finite (got ${rect[key]})`);
  }
  assert.ok(rect.width >= 1, `${label}.width must be >= 1`);
  assert.ok(rect.height >= 1, `${label}.height must be >= 1`);
  assert.ok(rect.x >= 0, `${label}.x (${rect.x}) must be >= 0`);
  assert.ok(rect.y >= 0, `${label}.y (${rect.y}) must be >= 0`);
  assert.ok(
    rect.x + rect.width <= vp.width,
    `${label} right edge (${rect.x + rect.width}) must fit viewport width (${vp.width})`,
  );
  assert.ok(
    rect.y + rect.height <= vp.height,
    `${label} bottom edge (${rect.y + rect.height}) must fit viewport height (${vp.height})`,
  );
}

function makePointerEvent(
  win: HappyWindow,
  type: string,
  props: { clientX?: number; clientY?: number; button?: number; pointerId?: number } = {},
): Event {
  const ev = new win.Event(type, { bubbles: true, cancelable: true });
  if (props.clientX !== undefined) {
    Object.defineProperty(ev, 'clientX', { value: props.clientX, configurable: true });
  }
  if (props.clientY !== undefined) {
    Object.defineProperty(ev, 'clientY', { value: props.clientY, configurable: true });
  }
  if (props.button !== undefined) {
    Object.defineProperty(ev, 'button', { value: props.button, configurable: true });
  }
  if (props.pointerId !== undefined) {
    Object.defineProperty(ev, 'pointerId', { value: props.pointerId, configurable: true });
  }
  return ev as unknown as Event;
}

function dispatchOnWindow(win: HappyWindow, ev: Event): void {
  win.dispatchEvent(ev as unknown as Parameters<HappyWindow['dispatchEvent']>[0]);
}

describe('R6 Track 5 PR A: FloatingWindowManager, SplitPane, and ToolkitPopoutView hardening (happy-dom)', () => {
  it('clamps FloatingWindowManager geometry across tiny viewports and NaN/Infinity inputs', () => {
    const tinyVp: ViewportBounds = { width: 200, height: 120, topInset: 48, bottomInset: 56, sideInset: 12 };
    const ultraTinyVp: ViewportBounds = { width: 30, height: 24, topInset: 48, bottomInset: 56, sideInset: 12 };

    for (const vp of [tinyVp, ultraTinyVp]) {
      const clamped = clampWindowRect(
        { x: Number.NaN, y: Number.POSITIVE_INFINITY, width: Number.NEGATIVE_INFINITY, height: Number.NaN },
        vp,
        Number.NaN,
        Number.POSITIVE_INFINITY,
      );
      assertFiniteRectInViewport(clamped, vp, `clamp(${vp.width}x${vp.height})`);

      for (const zone of ['left', 'right', 'top-left', 'top-right', 'bottom-left', 'bottom-right', 'maximize'] as const) {
        const snapped = computeSnapRect(zone, vp, Number.NaN, -10);
        assertFiniteRectInViewport(snapped, vp, `snap(${zone},${vp.width}x${vp.height})`);
      }

      for (const count of [1, 2, 4]) {
        const tiles = computeTileLayoutRects(count, 'auto', vp);
        assert.equal(tiles.length, count);
        for (const [idx, tile] of tiles.entries()) {
          assertFiniteRectInViewport(tile, vp, `tile(${count},${idx},${vp.width}x${vp.height})`);
        }
      }

      for (const dir of RESIZE_DIRECTIONS) {
        const resized = computeResizeRect(clamped, dir, Number.NaN, Number.POSITIVE_INFINITY, vp, Number.NaN, Number.NaN);
        assertFiniteRectInViewport(resized, vp, `resize(${dir},${vp.width}x${vp.height})`);
      }
    }

    const nanVp: ViewportBounds = {
      width: Number.NaN,
      height: Number.POSITIVE_INFINITY,
      topInset: Number.NaN,
      bottomInset: Number.NEGATIVE_INFINITY,
      sideInset: Number.POSITIVE_INFINITY,
    };
    const rescued = clampWindowRect(
      { x: Number.NaN, y: Number.NaN, width: Number.POSITIVE_INFINITY, height: Number.NaN },
      nanVp,
    );
    assertFiniteRectInViewport(rescued, { width: 1440, height: 900 }, 'nanVp');

    // Non-finite drag deltas preserve start coordinates instead of jumping to origin
    const normalVp: ViewportBounds = { width: 1280, height: 800, topInset: 48, bottomInset: 56, sideInset: 12 };
    const start = { x: 240, y: 180, width: 420, height: 320 };
    assert.deepEqual(computeDragRect(start, Number.NaN, Number.POSITIVE_INFINITY, normalVp), start);
    assert.deepEqual(computeResizeRect(start, 'se', Number.NEGATIVE_INFINITY, Number.NaN, normalVp), start);
    assert.deepEqual(computeTileLayoutRects(Number.NaN, 'auto', normalVp), []);
    assert.ok(computeCascadeRect(Number.NaN, Number.NaN, Number.POSITIVE_INFINITY, normalVp).x >= 12);
  });

  it('guards non-finite window options/pointer events, cleans up on pointercancel and minimize, and restores maximized windows after resize', async () => {
    await withDom(({ window, document }) => {
      let vp: ViewportBounds = { width: 1280, height: 800, topInset: 48, bottomInset: 56, sideInset: 12 };
      const mgr = new FloatingWindowManager({
        broadcastChannelFactory: () => null,
        getViewport: () => vp,
        syncStore: false,
      });

      try {
        const h = mgr.openWindow({
          id: 'nan-win',
          title: 'NaN Safe',
          x: Number.NaN,
          y: Number.POSITIVE_INFINITY,
          width: Number.NaN,
          height: Number.NEGATIVE_INFINITY,
          minWidth: Number.NaN,
          minHeight: Number.NaN,
        });
        const snap = h.getSnapshot()!;
        assertFiniteRectInViewport(snap.rect, vp, 'openWindow(NaN)');
        assert.ok(snap.rect.width >= MIN_WINDOW_WIDTH);
        assert.ok(snap.rect.height >= MIN_WINDOW_HEIGHT);
        assert.equal(h.el.style.left, `${snap.rect.x}px`);
        assert.equal(h.el.style.top, `${snap.rect.y}px`);
        assert.equal(document.querySelectorAll('[title]').length, 0, 'must not emit raw title attributes');

        // Start drag, send NaN pointermove (ignored), then minimize mid-drag -> clears drag & cursor lock
        const titlebar = h.el.querySelector('.cgs-fw-titlebar')!;
        const beforeDrag = h.getSnapshot()!.rect;
        titlebar.dispatchEvent(makePointerEvent(window, 'pointerdown', { button: 0, clientX: beforeDrag.x + 20, clientY: beforeDrag.y + 10 }));
        assert.equal(h.el.classList.contains('is-dragging'), true);
        assert.equal(document.documentElement.dataset.cursorLock, 'grabbing');

        dispatchOnWindow(window, makePointerEvent(window, 'pointermove', { clientX: Number.NaN, clientY: 250 }));
        assert.deepEqual(h.getSnapshot()!.rect, beforeDrag, 'NaN drag pointermove must be ignored');

        assert.equal(h.minimize(), true);
        assert.equal(h.el.classList.contains('is-dragging'), false, 'minimize mid-drag must clear is-dragging');
        assert.equal(document.documentElement.dataset.cursorLock, undefined, 'minimize mid-drag must release cursor lock');
        dispatchOnWindow(window, makePointerEvent(window, 'pointermove', { clientX: beforeDrag.x + 120, clientY: beforeDrag.y + 80 }));
        assert.deepEqual(h.getSnapshot()!.rect, beforeDrag, 'detached drag listener must not move minimized window');

        // Restore after viewport shrinks while maximized+minimized
        h.restore();
        assert.equal(h.toggleMaximize(), true);
        h.minimize();
        vp = { width: 420, height: 300, topInset: 48, bottomInset: 56, sideInset: 12 };
        h.restore();
        const restoredMax = h.getSnapshot()!;
        assert.equal(restoredMax.maximized, true);
        assertFiniteRectInViewport(restoredMax.rect, vp, 'restoredMax');
        assert.equal(restoredMax.rect.width, 420 - 24);
        assert.equal(restoredMax.rect.height, 300 - 48 - 56);

        // Resize pointercancel clears is-resizing cleanly
        h.toggleMaximize();
        const se = h.el.querySelector('.cgs-fw-resize-se')!;
        const beforeResize = h.getSnapshot()!.rect;
        se.dispatchEvent(makePointerEvent(window, 'pointerdown', { button: 0, clientX: beforeResize.x + beforeResize.width, clientY: beforeResize.y + beforeResize.height }));
        assert.equal(h.el.classList.contains('is-resizing'), true);
        dispatchOnWindow(window, makePointerEvent(window, 'pointermove', { clientX: Number.POSITIVE_INFINITY, clientY: Number.NaN }));
        assert.deepEqual(h.getSnapshot()!.rect, beforeResize, 'non-finite resize pointermove must be ignored');
        dispatchOnWindow(window, makePointerEvent(window, 'pointercancel'));
        assert.equal(h.el.classList.contains('is-resizing'), false, 'pointercancel must clear is-resizing');
      } finally {
        mgr.dispose();
      }
    });
  });

  it('restores focus safely when previousFocus is hidden/minimized, bounds z-index, and cleans up popouts and listeners', async () => {
    await withDom(({ document }) => {
      const opener = document.createElement('button');
      opener.id = 'opener-btn';
      document.body.appendChild(opener);
      opener.focus();

      let nextPopup: unknown = null;
      const listeners = new Set<string>();
      const busChannel = (): BroadcastChannelLike => ({
        onmessage: null,
        postMessage: () => {},
        close: () => {
          listeners.add('channel-closed');
        },
      });

      const mgr = new FloatingWindowManager({
        broadcastChannelFactory: busChannel,
        windowOpener: () => nextPopup as Window | null,
        syncStore: false,
      });

      try {
        // 1. Focus restoration: closing only window returns focus to opener
        const w1 = mgr.openWindow({ id: 'w1', title: 'One' });
        assert.notEqual(document.activeElement, opener);
        w1.close();
        assert.equal(document.activeElement, opener, 'closing last window restores focus to visible opener');

        // 2. If previousFocus lives inside a minimized window, closing last visible window focuses dock pill instead
        opener.focus();
        const wA = mgr.openWindow({ id: 'wA', title: 'Alpha' });
        const innerBtn = document.createElement('button');
        wA.bodyEl.appendChild(innerBtn);
        innerBtn.focus();
        const wB = mgr.openWindow({ id: 'wB', title: 'Beta', toolkitId: 'cloudy' });
        wA.minimize();
        wB.focus();
        wB.close();
        const alphaPill = document.querySelector('[data-action="restore-window"][data-window-id="wA"]');
        assert.equal(
          document.activeElement,
          alphaPill,
          'must fall back to connected dock pill instead of focusing inside minimized window',
        );

        // 3. Z-index stays strictly bounded below dock/modal layer across repeated focus cycles
        wA.restore();
        const wC = mgr.openWindow({ id: 'wC', title: 'Gamma' });
        for (let i = 0; i < 90; i += 1) {
          mgr.focusWindow(i % 2 === 0 ? wA.id : wC.id);
        }
        assert.ok(wA.getSnapshot()!.zIndex >= BASE_FLOATING_Z_INDEX);
        assert.ok(wA.getSnapshot()!.zIndex < 180);
        assert.ok(wC.getSnapshot()!.zIndex < 180);

        // 4. Popout edge cases: already-closed popup and throwing closed getter
        nextPopup = { closed: true };
        assert.equal(wC.popOut(), null);
        assert.equal(wC.getSnapshot()!.poppedOut, false);

        let throwClosed = false;
        nextPopup = {
          opener: {},
          get closed() {
            if (throwClosed) throw new Error('SecurityError');
            return false;
          },
        };
        assert.ok(wC.popOut());
        assert.equal(wC.getSnapshot()!.poppedOut, true);
        throwClosed = true;
        assert.equal(wC.getSnapshot()!.poppedOut, false, 'throwing popup.closed getter must clear poppedOut safely');

        // 5. dispose() clears sync listeners and closes channel
        let syncCalls = 0;
        mgr.onSyncMessage(() => {
          syncCalls += 1;
        });
        const channels: BroadcastChannelLike[] = [];
        const busFactory = (): BroadcastChannelLike => {
          const ch: BroadcastChannelLike = {
            onmessage: null,
            postMessage: (data: unknown) => {
              for (const peer of channels) {
                if (peer !== ch) peer.onmessage?.({ data });
              }
            },
            close: () => {
              listeners.add('channel-closed');
            },
          };
          channels.push(ch);
          return ch;
        };
        const peerMgr = new FloatingWindowManager({
          broadcastChannelFactory: busFactory,
          syncStore: false,
        });
        const hostMgr = new FloatingWindowManager({
          broadcastChannelFactory: busFactory,
          syncStore: false,
        });
        hostMgr.startSync();
        peerMgr.startSync();
        hostMgr.onSyncMessage(() => {
          syncCalls += 1;
        });
        hostMgr.dispose();
        hostMgr.startSync();
        peerMgr.broadcastSyncState({ theme: 'light' });
        peerMgr.dispose();
        hostMgr.dispose();
        mgr.dispose();
        assert.equal(listeners.has('channel-closed'), true);
        assert.equal(mgr.listWindows().length, 0);
        assert.equal(syncCalls, 0, 'dispose() must clear syncListeners so restarted manager does not invoke stale callbacks');
      } finally {
        mgr.dispose();
        opener.remove();
      }
    });
  });

  it('ToolkitPopoutView cleans up DOM/subscriptions on destroy and ignores post-destroy updates', async () => {
    const prevState = store.get();
    await withDom(({ document }) => {
      try {
        const view = new ToolkitPopoutView();
        document.body.appendChild(view.el);
        assert.equal(view.setToolkit('cloudy'), true);
        assert.equal(view.el.classList.contains('active'), true);
        assert.ok(view.el.innerHTML.length > 0);

        view.destroy();
        view.destroy(); // idempotent
        assert.equal(view.el.isConnected, false);
        assert.equal(view.el.classList.contains('active'), false);
        assert.equal(view.el.dataset.toolkitId, undefined);
        assert.equal(view.el.innerHTML, '');
        assert.equal(view.getActiveToolkit(), null);

        // Post-destroy mutations must be ignored completely
        assert.equal(view.setToolkit('pyneb'), false);
        assert.equal(view.el.innerHTML, '');
        assert.equal(view.getActiveToolkit(), null);
        view.setFitsPath('/tmp/after_destroy.fits');
        store.patch({ activeScale: 'ICM', theme: prevState.theme === 'dark' ? 'light' : 'dark' });
        settingsStore.setBackendMode('cloudy', 'preview');
        assert.equal(view.el.innerHTML, '');
      } finally {
        store.patch({ activeScale: prevState.activeScale, theme: prevState.theme });
        settingsStore.reset();
      }
    });
  });

  it('SplitPane clamps resize bounds, ignores non-finite/foreign pointer events, and reverts cleanly on pointercancel', async () => {
    assert.equal(clampSplitRatio(Number.NaN), DEFAULT_SPLIT_RATIO);
    assert.equal(clampSplitRatio(Number.POSITIVE_INFINITY), DEFAULT_SPLIT_RATIO);
    assert.equal(clampSplitRatio(-5), MIN_SPLIT_RATIO);
    assert.equal(clampSplitRatio(5), MAX_SPLIT_RATIO);
    assert.equal(computeSplitDragRatio(Number.NaN, 0, 1000, false), DEFAULT_SPLIT_RATIO);
    assert.equal(computeSplitDragRatio(500, Number.POSITIVE_INFINITY, 1000, false), DEFAULT_SPLIT_RATIO);
    assert.equal(computeSplitDragRatio(500, 0, 0, false), DEFAULT_SPLIT_RATIO);
    assert.equal(computeSplitDragRatio(500, 0, -100, true), DEFAULT_SPLIT_RATIO);

    const prevWs = workspaceRouter.getActive();
    const prevLayout = store.get().layoutMode;
    const prevSwap = store.get().swapPanes;

    await withDom(({ window, document }) => {
      workspaceRouter.setActive('cgm', { updateUrl: false });
      store.patch({ layoutMode: 'split', swapPanes: false });
      window.localStorage.removeItem(SPLIT_RATIO_STORAGE_KEY);

      const left = document.createElement('div');
      const right = document.createElement('div');
      let resizeCalls = 0;
      const pane = new SplitPane(left, right, () => {
        resizeCalls += 1;
      });
      document.body.appendChild(pane.el);
      (pane.el as unknown as { getBoundingClientRect: () => DOMRect }).getBoundingClientRect = () =>
        ({
          left: 0,
          top: 0,
          right: 1000,
          bottom: 600,
          width: 1000,
          height: 600,
          x: 0,
          y: 0,
          toJSON: () => ({}),
        }) as DOMRect;

      const divider = pane.el.querySelector('.split-divider')!;
      try {
        pane.setRatio(0.45, true);
        assert.equal(window.localStorage.getItem(SPLIT_RATIO_STORAGE_KEY), '0.4500');

        // Secondary mouse button must not start drag
        divider.dispatchEvent(makePointerEvent(window, 'pointerdown', { button: 2, clientX: 450, pointerId: 1 }));
        assert.equal(pane.el.classList.contains('is-dragging'), false);

        // Start primary drag with pointerId 1
        resizeCalls = 0;
        divider.dispatchEvent(makePointerEvent(window, 'pointerdown', { button: 0, clientX: 450, pointerId: 1 }));
        assert.equal(pane.el.classList.contains('is-dragging'), true);
        assert.equal(divider.classList.contains('dragging'), true);
        assert.equal(document.documentElement.dataset.cursorLock, 'col-resize');

        // Foreign pointerId 2 is ignored
        dispatchOnWindow(window, makePointerEvent(window, 'pointermove', { clientX: 900, pointerId: 2 }));
        assert.equal(pane.getRatio(), 0.45);
        dispatchOnWindow(window, makePointerEvent(window, 'pointercancel', { pointerId: 2 }));
        assert.equal(pane.el.classList.contains('is-dragging'), true);

        // Valid move clamps at MAX_SPLIT_RATIO
        dispatchOnWindow(window, makePointerEvent(window, 'pointermove', { clientX: 950, pointerId: 1 }));
        assert.equal(pane.getRatio(), MAX_SPLIT_RATIO);

        // Non-finite pointermove is ignored without snapping to DEFAULT_SPLIT_RATIO
        dispatchOnWindow(window, makePointerEvent(window, 'pointermove', { clientX: Number.NaN, pointerId: 1 }));
        assert.equal(pane.getRatio(), MAX_SPLIT_RATIO);
        dispatchOnWindow(window, makePointerEvent(window, 'pointermove', { clientX: Number.POSITIVE_INFINITY, pointerId: 1 }));
        assert.equal(pane.getRatio(), MAX_SPLIT_RATIO);

        // pointercancel reverts ratio, avoids persisting cancelled drag, clears cursor lock & classes
        dispatchOnWindow(window, makePointerEvent(window, 'pointercancel', { pointerId: 1 }));
        assert.equal(pane.getRatio(), 0.45, 'pointercancel must revert to pre-drag ratio');
        assert.equal(window.localStorage.getItem(SPLIT_RATIO_STORAGE_KEY), '0.4500', 'pointercancel must not persist');
        assert.equal(pane.el.classList.contains('is-dragging'), false);
        assert.equal(divider.classList.contains('dragging'), false);
        assert.equal(document.documentElement.dataset.cursorLock, undefined);
        assert.equal(divider.getAttribute('aria-valuenow'), '45');
        assert.ok(resizeCalls >= 1, 'reverting cancelled drag notifies onResize');

        // pointercancel without movement does not fire spurious onResize
        resizeCalls = 0;
        divider.dispatchEvent(makePointerEvent(window, 'pointerdown', { button: 0, clientX: 450, pointerId: 3 }));
        dispatchOnWindow(window, makePointerEvent(window, 'pointercancel', { pointerId: 3 }));
        assert.equal(pane.el.classList.contains('is-dragging'), false);
        assert.equal(resizeCalls, 0);

        // Vertical stack clamps clientY and ignores non-finite clientY
        const origGetComputedStyle = window.getComputedStyle;
        window.getComputedStyle = (() => ({ flexDirection: 'column' })) as unknown as typeof window.getComputedStyle;
        try {
          divider.dispatchEvent(makePointerEvent(window, 'pointerdown', { button: 0, clientY: 270, pointerId: 4 }));
          dispatchOnWindow(window, makePointerEvent(window, 'pointermove', { clientY: -200, pointerId: 4 }));
          assert.equal(pane.getRatio(), MIN_SPLIT_RATIO);
          dispatchOnWindow(window, makePointerEvent(window, 'pointermove', { clientY: Number.NaN, pointerId: 4 }));
          assert.equal(pane.getRatio(), MIN_SPLIT_RATIO);
          dispatchOnWindow(window, makePointerEvent(window, 'pointercancel', { pointerId: 4 }));
          assert.equal(pane.getRatio(), 0.45);
        } finally {
          window.getComputedStyle = origGetComputedStyle;
        }

        // destroy() detaches active listeners and prevents post-destroy setRatio callbacks
        divider.dispatchEvent(makePointerEvent(window, 'pointerdown', { button: 0, clientX: 450, pointerId: 5 }));
        assert.equal(pane.el.classList.contains('is-dragging'), true);
        pane.destroy();
        assert.equal(pane.el.classList.contains('is-dragging'), false);
        assert.equal(document.documentElement.dataset.cursorLock, undefined);
        resizeCalls = 0;
        pane.setRatio(0.3, true);
        assert.equal(resizeCalls, 0, 'post-destroy setRatio must be a no-op');
      } finally {
        pane.destroy();
        workspaceRouter.setActive(prevWs, { updateUrl: false });
        store.patch({ layoutMode: prevLayout, swapPanes: prevSwap });
      }
    });
  });
});
