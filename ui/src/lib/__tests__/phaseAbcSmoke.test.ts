import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import {
  BASE_FLOATING_Z_INDEX,
  FloatingWindowManager,
  MIN_WINDOW_HEIGHT,
  MIN_WINDOW_WIDTH,
  buildPopOutUrl,
  clampWindowRect,
  computeDragRect,
  computeResizeRect,
  computeSnapRect,
  computeTileLayoutRects,
  type ViewportBounds,
} from '../../components/FloatingWindowManager';
import {
  UnifiedTooltipController,
  promoteNativeTitle,
} from '../unifiedTooltip';

const PHASE_ABC_COMPONENTS = [
  'AstroOrcaPanel.ts',
  'ClusterWorkbenchPanel.ts',
  'FloatingWindowManager.ts',
  'TerminalWorkbenchPanel.ts',
  'UpstreamDynamicsWorkbenchModal.ts',
  'UpstreamRtWorkbenchModal.ts',
  'UpstreamSedWorkbenchModal.ts',
  'UpstreamSpecPipelineModal.ts',
  'WorkerSupervisorPanel.ts',
  'YtWorkbenchModal.ts',
] as const;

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
  parentElement: FakeElement | null = null;
  listeners = new Map<string, Array<(ev: unknown) => void>>();
  tabIndex = 0;
  hidden = false;
  textContent = '';
  innerHTML = '';
  type = '';
  focused = false;
  offsetWidth = 180;
  offsetHeight = 36;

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
    if (child instanceof FakeElement) {
      child.parentElement = this;
    }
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
    if (child instanceof FakeElement) {
      child.parentElement = this;
    }
    if (!ref) {
      this.children.push(child);
      return child;
    }
    const idx = this.children.indexOf(ref);
    if (idx === -1) this.children.push(child);
    else this.children.splice(idx, 0, child);
    return child;
  }

  removeChild<T extends FakeElement | FakeComment>(child: T): T {
    const idx = this.children.indexOf(child);
    if (idx !== -1) {
      this.children.splice(idx, 1);
      child.parentNode = null;
      if (child instanceof FakeElement) {
        child.parentElement = null;
      }
    }
    return child;
  }

  remove(): void {
    if (this.parentNode) {
      this.parentNode.removeChild(this);
    }
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, String(value));
    if (name === 'id') this.id = String(value);
  }

  getAttribute(name: string): string | null {
    return this.attributes.has(name) ? (this.attributes.get(name) ?? null) : null;
  }

  hasAttribute(name: string): boolean {
    return this.attributes.has(name);
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name);
    if (name === 'id') this.id = '';
  }

  getBoundingClientRect() {
    return { left: 100, top: 80, right: 180, bottom: 110, width: 80, height: 30 };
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

  focus(): void {
    this.focused = true;
    const doc = (globalThis as Record<string, unknown>).document as
      | { activeElement?: FakeElement | null }
      | undefined;
    if (doc) doc.activeElement = this;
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

  matches(selector: string): boolean {
    const parts = selector.split(',').map((s) => s.trim());
    return parts.some((sel) => {
      if (sel.startsWith('#')) {
        return this.id === sel.slice(1);
      }
      if (sel.startsWith('.')) {
        const classes = sel.slice(1).split('.');
        return classes.every(
          (c) => this.classList.contains(c) || this.className.split(/\s+/).includes(c),
        );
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

  closest(selector: string): FakeElement | null {
    let cur: FakeElement | null = this;
    while (cur) {
      if (cur.matches(selector)) return cur;
      cur = cur.parentNode;
    }
    return null;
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

function installFakeDom(viewport: ViewportBounds = { width: 1440, height: 900 }) {
  const prevDocument = (globalThis as Record<string, unknown>).document;
  const prevWindow = (globalThis as Record<string, unknown>).window;
  const prevHTMLElement = (globalThis as Record<string, unknown>).HTMLElement;
  const prevElement = (globalThis as Record<string, unknown>).Element;
  const prevRaf = (globalThis as Record<string, unknown>).requestAnimationFrame;

  const docEl = new FakeElement('html');
  const body = new FakeElement('body');
  docEl.appendChild(body);
  const docListeners = new Map<string, Array<(ev: unknown) => void>>();
  const winListeners = new Map<string, Array<(ev: unknown) => void>>();

  const fakeDoc = {
    documentElement: docEl,
    body,
    activeElement: null as FakeElement | null,
    createElement: (tag: string) => new FakeElement(tag),
    createComment: (data: string) => new FakeComment(data),
    getElementById: (id: string) => body.querySelector(`#${id}`),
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
  };

  (globalThis as Record<string, unknown>).HTMLElement = FakeElement;
  (globalThis as Record<string, unknown>).Element = FakeElement;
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
      (globalThis as Record<string, unknown>).Element = prevElement;
      (globalThis as Record<string, unknown>).requestAnimationFrame = prevRaf;
    },
  };
}

describe('Phase A/B/C UI integration & invariant smoke suite', () => {
  let dom: ReturnType<typeof installFakeDom>;

  beforeEach(() => {
    dom = installFakeDom();
  });

  afterEach(() => {
    dom.restore();
  });

  describe('FloatingWindowManager lifecycle and layout invariants', () => {
    it('clamps, drags, resizes, snaps, and tiles floating windows within viewport bounds', () => {
      const viewport: ViewportBounds = { width: 1440, height: 900 };

      const clamped = clampWindowRect(
        { x: -500, y: -200, width: 120, height: 100 },
        viewport,
      );
      assert.ok(clamped.width >= MIN_WINDOW_WIDTH);
      assert.ok(clamped.height >= MIN_WINDOW_HEIGHT);
      assert.ok(clamped.y >= 0);

      const dragged = computeDragRect(clamped, 120, 60, viewport);
      assert.equal(dragged.x, clamped.x + 120);
      assert.equal(dragged.y, clamped.y + 60);

      const resized = computeResizeRect(dragged, 'se', 150, 100, viewport);
      assert.ok(resized.width >= dragged.width);
      assert.ok(resized.height >= dragged.height);

      const leftSnap = computeSnapRect('left', viewport);
      const rightSnap = computeSnapRect('right', viewport);
      assert.ok(leftSnap.width > 0 && rightSnap.width > 0);
      assert.ok(rightSnap.x >= leftSnap.x + leftSnap.width - 2);

      const tiles = computeTileLayoutRects(3, 'auto', viewport);
      assert.equal(tiles.length, 3);
      for (const rect of tiles) {
        assert.ok(rect.width >= MIN_WINDOW_WIDTH);
        assert.ok(rect.height >= MIN_WINDOW_HEIGHT);
      }

      const toolkitPopoutUrl = buildPopOutUrl({
        windowId: 'yt-workbench',
        toolkitId: 'yt',
      });
      assert.ok(toolkitPopoutUrl.includes('toolkit=yt'));

      const windowPopoutUrl = buildPopOutUrl({
        windowId: 'phase-c1-term',
      });
      assert.ok(windowPopoutUrl.includes('popout=1'));
      assert.ok(windowPopoutUrl.includes('window=phase-c1-term'));
    });

    it('opens, focuses, minimizes, restores, tiles, and closes Phase A/B/C floating windows with zero raw title attributes', () => {
      const mgr = new FloatingWindowManager();
      const contentA = new FakeElement('div');
      const contentB = new FakeElement('div');

      const winA = mgr.openWindow({
        id: 'phase-b1-yt',
        title: 'yt Workbench',
        content: contentA as unknown as HTMLElement,
      });
      const winB = mgr.openWindow({
        id: 'phase-c1-term',
        title: 'Science Terminal',
        content: contentB as unknown as HTMLElement,
      });

      assert.equal(mgr.listWindows().length, 2);
      const snapA = winA.getSnapshot();
      const snapB = winB.getSnapshot();
      assert.ok(snapA && snapB);
      assert.ok(snapA.zIndex >= BASE_FLOATING_Z_INDEX);
      assert.ok(snapB.zIndex > snapA.zIndex);

      mgr.focusWindow('phase-b1-yt');
      assert.ok(
        mgr.getWindow('phase-b1-yt')!.zIndex > mgr.getWindow('phase-c1-term')!.zIndex,
      );

      mgr.minimizeWindow('phase-b1-yt');
      assert.equal(mgr.getWindow('phase-b1-yt')!.minimized, true);

      mgr.restoreWindow('phase-b1-yt');
      assert.equal(mgr.getWindow('phase-b1-yt')!.minimized, false);

      mgr.tileAll();
      assert.equal(mgr.listWindows().length, 2);

      // Every rendered floating window control must use data-tooltip, NEVER raw title=
      const rawTitleEls = dom.body.querySelectorAll('[title]');
      assert.equal(
        rawTitleEls.length,
        0,
        'FloatingWindowManager must not render any element with a raw title attribute',
      );

      mgr.closeWindow('phase-b1-yt');
      mgr.closeWindow('phase-c1-term');
      assert.equal(mgr.listWindows().length, 0);
      mgr.dispose();
    });
  });

  describe('Single-tooltip invariant across Phase A/B/C surfaces', () => {
    it('enforces a strict per-document singleton #cgs-unified-tooltip and strips native title attributes', () => {
      const controller1 = new UnifiedTooltipController();
      controller1.install();
      const controller2 = new UnifiedTooltipController();
      controller2.install();

      const tooltipNodes = dom.body.querySelectorAll('#cgs-unified-tooltip');
      assert.equal(
        tooltipNodes.length,
        1,
        'At most one #cgs-unified-tooltip singleton may exist in document.body',
      );

      // Native title attributes must be promoted and stripped so OS tooltips never stack
      const legacyBtn = new FakeElement('button');
      legacyBtn.setAttribute('title', 'Run upstream pipeline');
      dom.body.appendChild(legacyBtn);

      const promoted = promoteNativeTitle(legacyBtn as unknown as Element);
      assert.equal(promoted, 'Run upstream pipeline');
      assert.equal(legacyBtn.hasAttribute('title'), false);
      assert.equal(legacyBtn.getAttribute('data-cgs-title'), 'Run upstream pipeline');
      assert.equal(legacyBtn.getAttribute('data-tooltip'), 'Run upstream pipeline');

      controller1.dispose();
      controller2.dispose();
    });
  });

  describe('Zero raw title= attributes across all newly added Phase A/B/C components', () => {
    const componentsDir = resolve(process.cwd(), 'src', 'components');

    for (const fileName of PHASE_ABC_COMPONENTS) {
      it(`${fileName} exists and contains zero raw title= HTML attributes or dynamic title assignments`, () => {
        const fullPath = resolve(componentsDir, fileName);
        assert.equal(existsSync(fullPath), true, `Expected component file to exist: ${fullPath}`);

        const source = readFileSync(fullPath, 'utf8');

        // Match HTML attribute `title="..."` or `title='...'` (excluding `data-tooltip-title=`, `data-tip-title=`, `data-cgs-title=`)
        const rawHtmlTitleMatches = source.match(/(?<![A-Za-z0-9_-])title\s*=\s*["'`]/g) ?? [];
        assert.equal(
          rawHtmlTitleMatches.length,
          0,
          `${fileName} contains raw HTML title= attribute(s): ${rawHtmlTitleMatches.join(', ')}`,
        );

        // Match DOM `setAttribute('title', ...)` or `setAttribute("title", ...)`
        const setAttrTitleMatches = source.match(/setAttribute\(\s*['"]title['"]/g) ?? [];
        assert.equal(
          setAttrTitleMatches.length,
          0,
          `${fileName} calls setAttribute('title', ...) — use data-tooltip instead`,
        );
      });
    }
  });
});
