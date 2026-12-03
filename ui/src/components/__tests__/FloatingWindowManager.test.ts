import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import {
  BASE_FLOATING_Z_INDEX,
  FloatingWindowManager,
  MIN_WINDOW_HEIGHT,
  MIN_WINDOW_WIDTH,
  RESIZE_DIRECTIONS,
  WINDOW_SYNC_CHANNEL,
  buildPopOutUrl,
  clampWindowRect,
  computeDragRect,
  computeResizeRect,
  computeSnapRect,
  computeTileLayoutRects,
  floatingWindowManager,
  openFloatingToolkitWindow,
  type BroadcastChannelLike,
  type ViewportBounds,
  type WindowSyncMessage,
  type WindowSyncState,
} from '../FloatingWindowManager';
import { store } from '../../state/store';

const src = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

class FakeComment {
  readonly nodeType = 8;
  parentNode: FakeElement | null = null;
  constructor(public data: string) {}
}

class FakeElement {
  readonly nodeType = 1;
  tagName: string;
  id = '';
  className = '';
  dataset: Record<string, string> = {};
  style: Record<string, string> = {};
  attributes = new Map<string, string>();
  children: Array<FakeElement | FakeComment> = [];
  parentNode: FakeElement | null = null;
  listeners = new Map<string, Array<(ev: unknown) => void>>();
  tabIndex = 0;
  hidden = false;
  textContent = '';
  innerHTML = '';
  type = '';
  focused = false;

  classList = {
    set: new Set<string>(),
    add: (...cls: string[]) => {
      cls.forEach((c) => this.classList.set.add(c));
      this.className = Array.from(this.classList.set).join(' ');
    },
    remove: (...cls: string[]) => {
      cls.forEach((c) => this.classList.set.delete(c));
      this.className = Array.from(this.classList.set).join(' ');
    },
    contains: (c: string) => this.classList.set.has(c),
    toggle: (c: string, force?: boolean) => {
      const next = force ?? !this.classList.set.has(c);
      if (next) this.classList.set.add(c);
      else this.classList.set.delete(c);
      this.className = Array.from(this.classList.set).join(' ');
      return next;
    },
  };

  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
  }

  get isConnected(): boolean {
    let cur: FakeElement | null = this;
    while (cur) {
      if (cur.tagName === 'BODY' || cur.tagName === 'HTML') return true;
      cur = cur.parentNode;
    }
    return false;
  }

  appendChild<T extends FakeElement | FakeComment>(child: T): T {
    if (child.parentNode) {
      child.parentNode.removeChild(child);
    }
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  insertBefore<T extends FakeElement | FakeComment>(
    child: T,
    ref: FakeElement | FakeComment | null,
  ): T {
    if (child.parentNode) {
      child.parentNode.removeChild(child);
    }
    child.parentNode = this;
    if (!ref) {
      this.children.push(child);
      return child;
    }
    const idx = this.children.indexOf(ref);
    if (idx === -1) {
      this.children.push(child);
    } else {
      this.children.splice(idx, 0, child);
    }
    return child;
  }

  removeChild<T extends FakeElement | FakeComment>(child: T): T {
    const idx = this.children.indexOf(child);
    if (idx !== -1) {
      this.children.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }

  remove(): void {
    if (this.parentNode) {
      this.parentNode.removeChild(this);
    }
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
    if (name === 'id') this.id = value;
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  hasAttribute(name: string): boolean {
    return this.attributes.has(name);
  }

  addEventListener(type: string, fn: (ev: unknown) => void): void {
    const arr = this.listeners.get(type) ?? [];
    arr.push(fn);
    this.listeners.set(type, arr);
  }

  removeEventListener(type: string, fn: (ev: unknown) => void): void {
    const arr = this.listeners.get(type);
    if (!arr) return;
    this.listeners.set(
      type,
      arr.filter((f) => f !== fn),
    );
  }

  dispatch(type: string, ev: Record<string, unknown> = {}): void {
    const eventObj = {
      target: this,
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
      stopPropagation() {},
      ...ev,
    };
    for (const fn of [...(this.listeners.get(type) ?? [])]) {
      fn(eventObj);
    }
  }

  focus(): void {
    this.focused = true;
    const doc = (globalThis as Record<string, unknown>).document as { activeElement?: FakeElement | null } | undefined;
    if (doc) {
      doc.activeElement = this;
    }
  }

  contains(other: unknown): boolean {
    if (other === this) return true;
    if (!(other instanceof FakeElement) && !(other instanceof FakeComment)) return false;
    let cur: FakeElement | null = other.parentNode;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentNode;
    }
    return false;
  }

  closest(selector: string): FakeElement | null {
    let cur: FakeElement | null = this;
    while (cur) {
      if (cur.matches(selector)) return cur;
      cur = cur.parentNode;
    }
    return null;
  }

  matches(selector: string): boolean {
    const parts = selector.split(',').map((s) => s.trim());
    return parts.some((sel) => {
      if (sel.startsWith('.')) {
        const classes = sel.slice(1).split('.');
        return classes.every((c) => this.classList.contains(c) || this.className.split(/\s+/).includes(c));
      }
      if (sel.startsWith('[') && sel.endsWith(']')) {
        const attrBlocks = sel.match(/\[[^\]]+\]/g);
        if (!attrBlocks || attrBlocks.join('') !== sel) return false;
        return attrBlocks.every((block) => {
          const inner = block.slice(1, -1);
          const eqIdx = inner.indexOf('=');
          if (eqIdx === -1) return this.attributes.has(inner);
          const attr = inner.slice(0, eqIdx);
          const val = inner.slice(eqIdx + 1).replace(/^["']|["']$/g, '');
          if (attr.startsWith('data-')) {
            const camel = attr
              .slice(5)
              .replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
            if (this.dataset[camel] === val) return true;
          }
          return this.attributes.get(attr) === val;
        });
      }
      return this.tagName === sel.toUpperCase();
    });
  }

  querySelector(selector: string): FakeElement | null {
    for (const child of this.children) {
      if (child instanceof FakeElement) {
        if (child.matches(selector)) return child;
        const found = child.querySelector(selector);
        if (found) return found;
      }
    }
    return null;
  }

  querySelectorAll(selector: string): FakeElement[] {
    const out: FakeElement[] = [];
    for (const child of this.children) {
      if (child instanceof FakeElement) {
        if (child.matches(selector)) out.push(child);
        out.push(...child.querySelectorAll(selector));
      }
    }
    return out;
  }
}

class FakeBroadcastBus {
  private readonly channels = new Map<string, Set<FakeBroadcastChannel>>();

  create = (name: string): BroadcastChannelLike => {
    const ch = new FakeBroadcastChannel(name, this);
    const set = this.channels.get(name) ?? new Set();
    set.add(ch);
    this.channels.set(name, set);
    return ch;
  };

  deliver(name: string, sender: FakeBroadcastChannel, data: unknown): void {
    const peers = this.channels.get(name);
    if (!peers) return;
    for (const peer of peers) {
      if (peer === sender || peer.closed) continue;
      peer.onmessage?.({ data: structuredClone(data) });
    }
  }

  remove(name: string, ch: FakeBroadcastChannel): void {
    this.channels.get(name)?.delete(ch);
  }
}

class FakeBroadcastChannel implements BroadcastChannelLike {
  onmessage: ((event: { data: unknown }) => void) | null = null;
  closed = false;

  constructor(
    readonly name: string,
    private readonly bus: FakeBroadcastBus,
  ) {}

  postMessage(message: unknown): void {
    if (this.closed) return;
    this.bus.deliver(this.name, this, message);
  }

  close(): void {
    this.closed = true;
    this.bus.remove(this.name, this);
  }
}

function installFakeDom(viewport: ViewportBounds = { width: 1440, height: 900 }) {
  const prevDocument = (globalThis as Record<string, unknown>).document;
  const prevWindow = (globalThis as Record<string, unknown>).window;
  const prevHTMLElement = (globalThis as Record<string, unknown>).HTMLElement;
  const prevRaf = (globalThis as Record<string, unknown>).requestAnimationFrame;

  const docEl = new FakeElement('html');
  const body = new FakeElement('body');
  const docListeners = new Map<string, Array<(ev: unknown) => void>>();
  const winListeners = new Map<string, Array<(ev: unknown) => void>>();

  const fakeDoc = {
    documentElement: docEl,
    body,
    activeElement: null as FakeElement | null,
    createElement: (tag: string) => new FakeElement(tag),
    createComment: (data: string) => new FakeComment(data),
    querySelector: (sel: string) => body.querySelector(sel),
    querySelectorAll: (sel: string) => body.querySelectorAll(sel),
    addEventListener: (type: string, fn: (ev: unknown) => void) => {
      const arr = docListeners.get(type) ?? [];
      arr.push(fn);
      docListeners.set(type, arr);
    },
    removeEventListener: (type: string, fn: (ev: unknown) => void) => {
      const arr = docListeners.get(type);
      if (!arr) return;
      docListeners.set(
        type,
        arr.filter((f) => f !== fn),
      );
    },
    dispatch: (type: string, ev: Record<string, unknown> = {}) => {
      const eventObj = {
        defaultPrevented: false,
        preventDefault() {
          this.defaultPrevented = true;
        },
        stopPropagation() {},
        ...ev,
      };
      for (const fn of [...(docListeners.get(type) ?? [])]) {
        fn(eventObj);
      }
      return eventObj;
    },
  };

  const fakeWin = {
    innerWidth: viewport.width,
    innerHeight: viewport.height,
    location: { href: 'http://localhost:5173/' },
    addEventListener: (type: string, fn: (ev: unknown) => void) => {
      const arr = winListeners.get(type) ?? [];
      arr.push(fn);
      winListeners.set(type, arr);
    },
    removeEventListener: (type: string, fn: (ev: unknown) => void) => {
      const arr = winListeners.get(type);
      if (!arr) return;
      winListeners.set(
        type,
        arr.filter((f) => f !== fn),
      );
    },
    dispatch: (type: string, ev: Record<string, unknown> = {}) => {
      for (const fn of [...(winListeners.get(type) ?? [])]) {
        fn(ev);
      }
    },
  };

  (globalThis as Record<string, unknown>).HTMLElement = FakeElement;
  (globalThis as Record<string, unknown>).document = fakeDoc;
  (globalThis as Record<string, unknown>).window = fakeWin;
  (globalThis as Record<string, unknown>).requestAnimationFrame = (cb: () => void) => {
    cb();
    return 0;
  };

  return {
    body,
    doc: fakeDoc,
    win: fakeWin,
    restore: () => {
      (globalThis as Record<string, unknown>).document = prevDocument;
      (globalThis as Record<string, unknown>).window = prevWindow;
      (globalThis as Record<string, unknown>).HTMLElement = prevHTMLElement;
      (globalThis as Record<string, unknown>).requestAnimationFrame = prevRaf;
    },
  };
}

describe('FloatingWindowManager pure geometry, drag/resize bounds, and tiling', () => {
  const vp: ViewportBounds = { width: 1280, height: 800, topInset: 48, bottomInset: 56, sideInset: 12 };

  it('clamps window dimensions and keeps titlebar reachable inside viewport', () => {
    const tiny = clampWindowRect({ x: -2000, y: -50, width: 100, height: 50 }, vp);
    assert.equal(tiny.width, MIN_WINDOW_WIDTH);
    assert.equal(tiny.height, MIN_WINDOW_HEIGHT);
    assert.ok(tiny.y >= 48, 'top edge must respect topInset');
    assert.ok(tiny.x + tiny.width >= 96, 'titlebar grip must remain visible on left');

    const huge = clampWindowRect({ x: 5000, y: 5000, width: 4000, height: 4000 }, vp);
    assert.equal(huge.width, 1280 - 24);
    assert.equal(huge.height, 800 - 48 - 56);
    assert.ok(huge.x <= 1280 - 96, 'titlebar grip must remain visible on right');
    assert.ok(huge.y <= 800 - 56 - 40, 'titlebar must remain above bottom dock');
  });

  it('computes clamped drag rectangles', () => {
    const start = { x: 100, y: 100, width: 500, height: 400 };
    const moved = computeDragRect(start, 150, 80, vp);
    assert.deepEqual(moved, { x: 250, y: 180, width: 500, height: 400 });

    const topClamped = computeDragRect(start, 0, -500, vp);
    assert.equal(topClamped.y, 48);
  });

  it('handles all 8 resize directions while enforcing min bounds and anchoring opposite edge', () => {
    const start = { x: 200, y: 150, width: 480, height: 340 };

    // Expand SE
    const se = computeResizeRect(start, 'se', 100, 60, vp);
    assert.deepEqual(se, { x: 200, y: 150, width: 580, height: 400 });

    // Shrink W past minimum -> right edge stays anchored at 680
    const wMin = computeResizeRect(start, 'w', 400, 0, vp);
    assert.equal(wMin.width, MIN_WINDOW_WIDTH);
    assert.equal(wMin.x + wMin.width, start.x + start.width);

    // Shrink N past minimum -> bottom edge stays anchored at 490
    const nMin = computeResizeRect(start, 'n', 0, 300, vp);
    assert.equal(nMin.height, MIN_WINDOW_HEIGHT);
    assert.equal(nMin.y + nMin.height, start.y + start.height);

    // Expand NW clamped to viewport insets
    const nwClamped = computeResizeRect(start, 'nw', -400, -400, vp);
    assert.equal(nwClamped.x, 12);
    assert.equal(nwClamped.y, 48);
    assert.equal(nwClamped.x + nwClamped.width, start.x + start.width);
    assert.equal(nwClamped.y + nwClamped.height, start.y + start.height);

    // Verify all 8 directions return valid clamped rects
    for (const dir of RESIZE_DIRECTIONS) {
      const r = computeResizeRect(start, dir, 30, -25, vp);
      assert.ok(r.width >= MIN_WINDOW_WIDTH, `${dir} width >= min`);
      assert.ok(r.height >= MIN_WINDOW_HEIGHT, `${dir} height >= min`);
    }
  });

  it('computes exact snap-tile geometry for Left Half, Right Half, and 2x2 Grid', () => {
    const left = computeSnapRect('left', vp);
    const right = computeSnapRect('right', vp);
    assert.equal(left.x, 12);
    assert.equal(left.y, 48);
    assert.equal(right.y, 48);
    assert.equal(left.height, right.height);
    assert.ok(right.x > left.x + left.width, 'non-overlapping gap between left and right halves');
    assert.equal(right.x + right.width, 1280 - 12);

    const gridRects = computeTileLayoutRects(4, 'grid-2x2', vp);
    assert.equal(gridRects.length, 4);
    // Top-left & top-right share top edge; bottom-left & bottom-right share bottom row
    assert.equal(gridRects[0].y, gridRects[1].y);
    assert.equal(gridRects[2].y, gridRects[3].y);
    assert.ok(gridRects[2].y > gridRects[0].y + gridRects[0].height);
    assert.equal(gridRects[0].x, gridRects[2].x);
    assert.equal(gridRects[1].x, gridRects[3].x);

    // Auto layout: 2 -> left/right, 3 -> 2x2 grid
    const auto2 = computeTileLayoutRects(2, 'auto', vp);
    assert.deepEqual(auto2[0], left);
    assert.deepEqual(auto2[1], right);
    const auto3 = computeTileLayoutRects(3, 'auto', vp);
    assert.equal(auto3.length, 3);
    assert.equal(auto3[2].y, gridRects[2].y);
  });

  it('respects minimum dimensions without overflowing narrow or short viewports when snapping/tiling', () => {
    const narrowShortVp: ViewportBounds = {
      width: 500,
      height: 450,
      topInset: 48,
      bottomInset: 56,
      sideInset: 12,
    };
    const left = computeSnapRect('left', narrowShortVp);
    const right = computeSnapRect('right', narrowShortVp);
    assert.ok(left.width >= MIN_WINDOW_WIDTH, 'left half width >= MIN_WINDOW_WIDTH');
    assert.ok(right.width >= MIN_WINDOW_WIDTH, 'right half width >= MIN_WINDOW_WIDTH');
    assert.ok(left.x >= 12 && left.x + left.width <= 500 - 12, 'left stays within viewport');
    assert.ok(right.x >= 12 && right.x + right.width <= 500 - 12, 'right stays within viewport');

    const grid = computeTileLayoutRects(4, 'grid-2x2', narrowShortVp);
    for (const r of grid) {
      assert.ok(r.width >= MIN_WINDOW_WIDTH, 'grid cell width >= MIN_WINDOW_WIDTH');
      assert.ok(r.height >= MIN_WINDOW_HEIGHT, 'grid cell height >= MIN_WINDOW_HEIGHT');
      assert.ok(r.x >= 12 && r.x + r.width <= 500 - 12, 'grid cell stays within viewport horizontally');
      assert.ok(r.y >= 48 && r.y + r.height <= 450 - 56, 'grid cell stays within viewport vertically');
    }
  });
});

describe('FloatingWindowManager interactive lifecycle, stacking, dock, sync, and Escape', () => {
  let dom: ReturnType<typeof installFakeDom>;
  let bus: FakeBroadcastBus;
  let mgr: FloatingWindowManager;

  beforeEach(() => {
    dom = installFakeDom({ width: 1280, height: 800 });
    bus = new FakeBroadcastBus();
    mgr = new FloatingWindowManager({
      broadcastChannelFactory: bus.create,
      getViewport: () => ({ width: 1280, height: 800, topInset: 48, bottomInset: 56, sideInset: 12 }),
      syncStore: false,
    });
  });

  afterEach(() => {
    mgr.dispose();
    dom.restore();
  });

  it('stacks z-index monotonically on open and focusWindow', () => {
    const w1 = mgr.openWindow({ id: 'win-1', title: 'Cloudy Toolkit' });
    const w2 = mgr.openWindow({ id: 'win-2', title: 'VoigtFit Toolkit' });
    const w3 = mgr.openWindow({ id: 'win-3', title: 'Trident Toolkit' });

    const s1 = w1.getSnapshot()!;
    const s2 = w2.getSnapshot()!;
    const s3 = w3.getSnapshot()!;
    assert.ok(s1.zIndex > BASE_FLOATING_Z_INDEX);
    assert.ok(s2.zIndex > s1.zIndex);
    assert.ok(s3.zIndex > s2.zIndex);
    assert.equal(s3.focused, true);
    assert.equal(s1.focused, false);

    // Focusing w1 raises it above w3
    w1.focus();
    const list = mgr.listWindows();
    assert.equal(list[list.length - 1].id, 'win-1');
    assert.equal(list[list.length - 1].focused, true);
    assert.ok(list[list.length - 1].zIndex > s3.zIndex);
  });

  it('supports drag-by-titlebar and 8-edge resize via pointer events', () => {
    const h = mgr.openWindow({ id: 'drag-test', title: 'Draggable', x: 120, y: 120, width: 420, height: 300 });
    const titlebar = (h.el as unknown as FakeElement).querySelector('.cgs-fw-titlebar')!;
    assert.ok(titlebar);

    titlebar.dispatch('pointerdown', { button: 0, clientX: 200, clientY: 135 });
    dom.win.dispatch('pointermove', { clientX: 320, clientY: 215 });
    dom.win.dispatch('pointerup', {});

    const afterDrag = h.getSnapshot()!;
    assert.equal(afterDrag.rect.x, 240);
    assert.equal(afterDrag.rect.y, 200);

    const seHandle = (h.el as unknown as FakeElement).querySelector('.cgs-fw-resize-se')!;
    assert.ok(seHandle);
    seHandle.dispatch('pointerdown', { button: 0, clientX: 660, clientY: 500 });
    dom.win.dispatch('pointermove', { clientX: 740, clientY: 560 });
    dom.win.dispatch('pointerup', {});

    const afterResize = h.getSnapshot()!;
    assert.equal(afterResize.rect.width, 500);
    assert.equal(afterResize.rect.height, 360);
  });

  it('minimizes to bottom floating dock pill and restores with focus', () => {
    const w1 = mgr.openWindow({ id: 'w1', title: 'Window One' });
    const w2 = mgr.openWindow({ id: 'w2', title: 'Window Two' });

    assert.equal(w2.minimize(), true);
    assert.equal(w2.getSnapshot()!.minimized, true);
    assert.equal(w1.getSnapshot()!.focused, true, 'focus shifts to next visible window');

    const dock = dom.doc.querySelector('.cgs-fw-dock')!;
    assert.ok(dock);
    assert.equal(dock.hidden, false);
    const pill = dock.querySelector('[data-action="restore-window"]')!;
    assert.ok(pill);
    assert.equal(pill.textContent, 'Window Two');

    // Clicking dock pill restores and focuses w2
    pill.dispatch('click');
    assert.equal(w2.getSnapshot()!.minimized, false);
    assert.equal(w2.getSnapshot()!.focused, true);
  });

  it('maximizes and restores previous normal rect', () => {
    const w = mgr.openWindow({ id: 'max-test', title: 'Max Test', x: 140, y: 110, width: 460, height: 320 });
    assert.equal(w.toggleMaximize(), true);
    const maxSnap = w.getSnapshot()!;
    assert.equal(maxSnap.maximized, true);
    assert.equal(maxSnap.rect.width, 1280 - 24);
    assert.equal(maxSnap.rect.height, 800 - 48 - 56);

    assert.equal(w.toggleMaximize(), false);
    const restSnap = w.getSnapshot()!;
    assert.equal(restSnap.maximized, false);
    assert.deepEqual(restSnap.rect, { x: 140, y: 110, width: 460, height: 320 });
  });

  it('tiles all non-minimized windows via tileAll', () => {
    const w1 = mgr.openWindow({ id: 't1', title: 'T1' });
    const w2 = mgr.openWindow({ id: 't2', title: 'T2' });
    const w3 = mgr.openWindow({ id: 't3', title: 'T3' });
    w3.minimize();

    const rects = mgr.tileAll('left-right');
    assert.equal(rects.length, 2, 'only non-minimized windows are tiled');
    assert.deepEqual(w1.getSnapshot()!.rect, rects[0]);
    assert.deepEqual(w2.getSnapshot()!.rect, rects[1]);
    assert.equal(w3.getSnapshot()!.minimized, true);
  });

  it('floats an existing DOM element and docks it back to its original parent anchor', () => {
    const host = new FakeElement('div');
    const beforeEl = new FakeElement('span');
    const panelEl = new FakeElement('section');
    const afterEl = new FakeElement('span');
    host.appendChild(beforeEl);
    host.appendChild(panelEl);
    host.appendChild(afterEl);
    dom.body.appendChild(host);

    let dockedCalled = false;
    const handle = mgr.floatElement(panelEl as unknown as HTMLElement, {
      id: 'floated-panel',
      title: 'Floated Panel',
      onDock: () => {
        dockedCalled = true;
      },
    });

    assert.equal(panelEl.parentNode, handle.bodyEl as unknown as FakeElement);
    assert.equal(handle.getSnapshot()!.dockedSource, true);

    assert.equal(mgr.dockWindow('floated-panel'), true);
    assert.equal(dockedCalled, true);
    assert.equal(mgr.getWindow('floated-panel'), null);
    assert.equal(panelEl.parentNode, host);
    assert.deepEqual(host.children, [beforeEl, panelEl, afterEl]);
  });

  it('normalizes floatElement IDs before duplicate lookup so original floated element is preserved', () => {
    const host = new FakeElement('div');
    const firstEl = new FakeElement('section');
    const secondEl = new FakeElement('section');
    host.appendChild(firstEl);
    host.appendChild(secondEl);
    dom.body.appendChild(host);

    const h1 = mgr.floatElement(firstEl as unknown as HTMLElement, {
      id: 'My Panel #1',
      title: 'Panel One',
    });
    const h2 = mgr.floatElement(secondEl as unknown as HTMLElement, {
      id: 'My Panel #1',
      title: 'Panel One',
    });

    assert.equal(h2.id, h1.id);
    assert.equal(mgr.listWindows().length, 1);
    assert.equal(firstEl.parentNode, h1.bodyEl as unknown as FakeElement);
    assert.equal(secondEl.parentNode, host);
    assert.equal((h1.el as unknown as FakeElement).querySelectorAll('[data-action="dock"]').length, 1);

    assert.equal(mgr.dockWindow(h1.id), true);
    assert.equal(firstEl.parentNode, host);
    assert.deepEqual(host.children, [firstEl, secondEl]);
  });

  it('transfers DOM focus to window titlebar on open/focus/restore and to dock pill when last window minimizes', () => {
    const w1 = mgr.openWindow({ id: 'focus-1', title: 'Focus One' });
    const titlebar1 = (w1.el as unknown as FakeElement).querySelector('.cgs-fw-titlebar')!;
    assert.equal(dom.doc.activeElement, titlebar1);

    const w2 = mgr.openWindow({ id: 'focus-2', title: 'Focus Two' });
    const titlebar2 = (w2.el as unknown as FakeElement).querySelector('.cgs-fw-titlebar')!;
    assert.equal(dom.doc.activeElement, titlebar2);

    w1.focus();
    assert.equal(dom.doc.activeElement, titlebar1);

    w1.minimize();
    assert.equal(dom.doc.activeElement, titlebar2, 'minimizing focused window shifts DOM focus to next visible window');

    w2.minimize();
    const dockPill = dom.doc.querySelector('[data-action="restore-window"][data-window-id="focus-2"]');
    assert.equal(dom.doc.activeElement, dockPill, 'minimizing last window shifts DOM focus to its dock pill');

    w2.restore();
    assert.equal(dom.doc.activeElement, titlebar2, 'restoring window transfers DOM focus back to its titlebar');
  });

  it('closes topmost focused floating window on Escape and yields to all exclusive modals', () => {
    mgr.openWindow({ id: 'esc-1', title: 'First' });
    mgr.openWindow({ id: 'esc-2', title: 'Second' });

    // Exclusive modals open -> floating manager yields
    for (const cls of ['modal-backdrop', 'ion-zoom-backdrop', 'vo-backdrop', 'palette-backdrop']) {
      const backdrop = new FakeElement('div');
      backdrop.classList.add(cls, 'open');
      dom.body.appendChild(backdrop);
      assert.equal(mgr.handleEscape(), false, `must yield Escape to .${cls}.open`);
      assert.equal(mgr.listWindows().length, 2);
      backdrop.remove();
    }

    // First Escape closes topmost (esc-2)
    dom.doc.dispatch('keydown', { key: 'Escape' });
    assert.deepEqual(
      mgr.listWindows().map((w) => w.id),
      ['esc-1'],
    );

    // Second Escape closes esc-1
    dom.doc.dispatch('keydown', { key: 'Escape' });
    assert.equal(mgr.listWindows().length, 0);
  });

  it('reuses existing toolkit window and subscription when openFloatingToolkitWindow is called repeatedly', () => {
    let subscribeCount = 0;
    let unsubCount = 0;
    const origSubscribe = store.subscribe.bind(store);
    (store as unknown as { subscribe: typeof store.subscribe }).subscribe = (listener) => {
      subscribeCount += 1;
      const realUnsub = origSubscribe(listener);
      return () => {
        unsubCount += 1;
        realUnsub();
      };
    };

    try {
      const h1 = openFloatingToolkitWindow('cloudy', mgr);
      assert.ok(h1);
      assert.equal(subscribeCount, 1);

      const h2 = openFloatingToolkitWindow('cloudy', mgr);
      assert.ok(h2);
      assert.equal(h2.id, h1.id);
      assert.equal(subscribeCount, 1, 'repeated openFloatingToolkitWindow must not leak store subscriptions');

      assert.equal(h1.close(), true);
      assert.equal(unsubCount, 1);
    } finally {
      (store as unknown as { subscribe: typeof store.subscribe }).subscribe = origSubscribe;
    }
  });

  it('synchronizes object/halo, sightline, colormap, and theme over BroadcastChannel(halosight-window-sync) and supports popOutWindow', () => {
    const openedCalls: Array<{ url: string; target: string; features: string }> = [];
    const fakePopup = { closed: false } as unknown as Window;

    const primary = new FloatingWindowManager({
      broadcastChannelFactory: bus.create,
      windowOpener: (url, target, features) => {
        openedCalls.push({ url, target, features });
        return fakePopup;
      },
      syncStore: false,
    });
    const companion = new FloatingWindowManager({
      broadcastChannelFactory: bus.create,
      syncStore: true,
    });

    const received: Array<{ state: Partial<WindowSyncState>; msg: WindowSyncMessage }> = [];
    companion.onSyncMessage((state, msg) => received.push({ state, msg }));
    primary.startSync();
    companion.startSync();

    const handle = primary.openWindow({
      id: 'tk-cloudy',
      title: 'CLOUDY Photoionization',
      toolkitId: 'cloudy',
    });

    const popup = primary.popOutWindow(handle.id);
    assert.equal(popup, fakePopup);
    assert.equal(openedCalls.length, 1);
    assert.ok(openedCalls[0].url.includes('toolkit=cloudy'));
    assert.ok(openedCalls[0].features.includes('popup=yes'));

    const syncPayload: Partial<WindowSyncState> = {
      objectId: store.get().activeObject.id,
      sightline: { impactB: 42.5, azimuthDeg: 135, inclinationDeg: 60 },
      colormap: 'viridis',
      theme: 'light',
    };
    assert.equal(primary.broadcastSyncState(syncPayload, handle.id), true);

    assert.ok(received.length >= 1);
    const last = received[received.length - 1];
    assert.equal(last.msg.channel, WINDOW_SYNC_CHANNEL);
    assert.equal(last.state.colormap, 'viridis');
    assert.equal(last.state.theme, 'light');
    assert.equal(last.state.sightline?.impactB, 42.5);
    assert.equal(store.get().transfer.colormap, 'viridis');
    assert.equal(store.get().theme, 'light');

    // Restore store theme/colormap after test
    store.patch({ theme: 'dark' });
    store.updateTransfer({ colormap: 'inferno' });
    primary.dispose();
    companion.dispose();
  });

  it('builds valid pop-out URLs for toolkit and generic floating windows', () => {
    const tkUrl = buildPopOutUrl(
      { windowId: 'toolkit-cloudy', toolkitId: 'cloudy', syncState: { objectId: 'tng50-0', theme: 'dark' } },
      'http://localhost:5173/?workspace=cgm',
    );
    assert.ok(tkUrl.includes('toolkit=cloudy'));
    assert.ok(tkUrl.includes('theme=dark'));
    assert.ok(tkUrl.includes('obj=tng50-0'));

    const genericUrl = buildPopOutUrl(
      { windowId: 'custom-1' },
      'http://localhost:5173/',
    );
    assert.ok(genericUrl.includes('popout=1'));
    assert.ok(genericUrl.includes('window=custom-1'));
  });
});

describe('FloatingWindowManager accessibility, wiring, and UI invariant compliance', () => {
  it('exposes singleton floatingWindowManager with full required API', () => {
    for (const method of [
      'openWindow',
      'floatElement',
      'dockWindow',
      'tileAll',
      'popOutWindow',
      'closeWindow',
      'listWindows',
    ] as const) {
      assert.equal(typeof floatingWindowManager[method], 'function', `missing singleton method ${method}`);
    }
  });

  it('uses zero raw title attributes, zero middle dots, and wires Float Window in LabsHubModal & main.ts', () => {
    const fwSrc = src('components/FloatingWindowManager.ts');
    const cssSrc = src('styles/floating-windows.css');
    const labsSrc = src('components/LabsHubModal.ts');
    const mainSrc = src('main.ts');

    for (const [label, text] of [
      ['FloatingWindowManager.ts', fwSrc],
      ['floating-windows.css', cssSrc],
    ] as const) {
      assert.ok(!text.includes('\u00b7'), `${label} must not contain middle dot U+00B7`);
      assert.ok(!text.includes('\u2022'), `${label} must not contain bullet U+2022`);
      assert.ok(!/\btitle\s*=\s*["']/.test(text), `${label} must not use raw title= attributes (use data-tooltip)`);
    }

    assert.ok(fwSrc.includes("data-tooltip"), 'FloatingWindowManager must use unified data-tooltip');
    assert.ok(fwSrc.includes("halosight-window-sync"), 'FloatingWindowManager must use halosight-window-sync channel');
    assert.ok(labsSrc.includes('data-action="float-toolkit"'), 'LabsHubModal must wire Float Window button');
    assert.ok(labsSrc.includes('Float Window'), 'LabsHubModal must label Float Window action');
    assert.ok(
      fwSrc.includes("import '../styles/floating-windows.css';"),
      'FloatingWindowManager.ts must lazy-import floating-windows.css',
    );
    assert.ok(mainSrc.includes('onFloatToolkit'), 'main.ts must wire onFloatToolkit into LabsHubModal');
  });
});
