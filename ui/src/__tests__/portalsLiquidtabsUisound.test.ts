import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { Window } from 'happy-dom';

// Uses the repository's zero-dependency node:test runner (ui/scripts/run-tests.mjs; no vitest installed).
const REPO_ROOT = resolve(process.cwd(), '..');
const SHARED_DIR = resolve(REPO_ROOT, 'portals/shared/js');
const CGM_VENDOR_UISFX = resolve(REPO_ROOT, 'portals/cgm/vendor/uisfx/uisfx.js');

const loadLiquidTabs = () =>
  import(`${pathToFileURL(resolve(SHARED_DIR, 'liquidtabs.js')).href}?t=${Date.now()}-${Math.random()}`);

const loadUiSound = () =>
  import(`${pathToFileURL(resolve(SHARED_DIR, 'uisound.js')).href}?t=${Date.now()}-${Math.random()}`);

const loadVendorUisfx = () =>
  import(pathToFileURL(CGM_VENDOR_UISFX).href);

const flushMicrotasks = async (turns = 6): Promise<void> => {
  for (let i = 0; i < turns; i++) await Promise.resolve();
};

type SavedGlobals = {
  window: PropertyDescriptor | undefined;
  document: PropertyDescriptor | undefined;
  HTMLElement: PropertyDescriptor | undefined;
  HTMLInputElement: PropertyDescriptor | undefined;
  MutationObserver: PropertyDescriptor | undefined;
  ResizeObserver: PropertyDescriptor | undefined;
  CSS: PropertyDescriptor | undefined;
  requestAnimationFrame: PropertyDescriptor | undefined;
  cancelAnimationFrame: PropertyDescriptor | undefined;
  matchMedia: PropertyDescriptor | undefined;
  setTimeout: PropertyDescriptor | undefined;
  clearTimeout: PropertyDescriptor | undefined;
  consoleWarn: typeof console.warn;
};

function captureGlobals(): SavedGlobals {
  return {
    window: Object.getOwnPropertyDescriptor(globalThis, 'window'),
    document: Object.getOwnPropertyDescriptor(globalThis, 'document'),
    HTMLElement: Object.getOwnPropertyDescriptor(globalThis, 'HTMLElement'),
    HTMLInputElement: Object.getOwnPropertyDescriptor(globalThis, 'HTMLInputElement'),
    MutationObserver: Object.getOwnPropertyDescriptor(globalThis, 'MutationObserver'),
    ResizeObserver: Object.getOwnPropertyDescriptor(globalThis, 'ResizeObserver'),
    CSS: Object.getOwnPropertyDescriptor(globalThis, 'CSS'),
    requestAnimationFrame: Object.getOwnPropertyDescriptor(globalThis, 'requestAnimationFrame'),
    cancelAnimationFrame: Object.getOwnPropertyDescriptor(globalThis, 'cancelAnimationFrame'),
    matchMedia: Object.getOwnPropertyDescriptor(globalThis, 'matchMedia'),
    setTimeout: Object.getOwnPropertyDescriptor(globalThis, 'setTimeout'),
    clearTimeout: Object.getOwnPropertyDescriptor(globalThis, 'clearTimeout'),
    consoleWarn: console.warn,
  };
}

function restoreDescriptor(key: keyof Omit<SavedGlobals, 'consoleWarn'>, desc: PropertyDescriptor | undefined): void {
  if (desc) Object.defineProperty(globalThis, key, desc);
  else delete (globalThis as Record<string, unknown>)[key];
}

function restoreGlobals(saved: SavedGlobals): void {
  restoreDescriptor('window', saved.window);
  restoreDescriptor('document', saved.document);
  restoreDescriptor('HTMLElement', saved.HTMLElement);
  restoreDescriptor('HTMLInputElement', saved.HTMLInputElement);
  restoreDescriptor('MutationObserver', saved.MutationObserver);
  restoreDescriptor('ResizeObserver', saved.ResizeObserver);
  restoreDescriptor('CSS', saved.CSS);
  restoreDescriptor('requestAnimationFrame', saved.requestAnimationFrame);
  restoreDescriptor('cancelAnimationFrame', saved.cancelAnimationFrame);
  restoreDescriptor('matchMedia', saved.matchMedia);
  restoreDescriptor('setTimeout', saved.setTimeout);
  restoreDescriptor('clearTimeout', saved.clearTimeout);
  console.warn = saved.consoleWarn;
}

function setGlobal(key: string, value: unknown): void {
  Object.defineProperty(globalThis, key, {
    value,
    configurable: true,
    writable: true,
  });
}

function defineBox(
  el: object,
  {
    offsetLeft = 0,
    offsetWidth = 80,
    clientWidth = 200,
    rect,
  }: {
    offsetLeft?: number;
    offsetWidth?: number;
    clientWidth?: number;
    rect?: { left: number; top: number; width: number; height: number };
  },
): void {
  Object.defineProperty(el, 'offsetLeft', { configurable: true, get: () => offsetLeft });
  Object.defineProperty(el, 'offsetWidth', { configurable: true, get: () => offsetWidth });
  Object.defineProperty(el, 'clientWidth', { configurable: true, get: () => clientWidth });
  if (rect) {
    Object.defineProperty(el, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({
        left: rect.left,
        top: rect.top,
        width: rect.width,
        height: rect.height,
        right: rect.left + rect.width,
        bottom: rect.top + rect.height,
        x: rect.left,
        y: rect.top,
        toJSON: () => ({}),
      }),
    });
  }
}

interface FakeRafController {
  pending: Map<number, () => void>;
  cancelled: number[];
  raf: (cb: () => void) => number;
  caf: (id: number) => void;
  flushAll: () => void;
  flushNext: () => void;
}

function createFakeRaf(): FakeRafController {
  let nextId = 1;
  const pending = new Map<number, () => void>();
  const cancelled: number[] = [];
  const raf = (cb: () => void) => {
    const id = nextId++;
    pending.set(id, cb);
    return id;
  };
  const caf = (id: number) => {
    cancelled.push(id);
    pending.delete(id);
  };
  const flushNext = () => {
    const entries = Array.from(pending.entries());
    pending.clear();
    for (const [, cb] of entries) cb();
  };
  const flushAll = () => {
    let guard = 0;
    while (pending.size > 0 && guard++ < 10) flushNext();
  };
  return { pending, cancelled, raf, caf, flushAll, flushNext };
}

interface FakeTimerController {
  scheduled: Map<number, { fn: () => void; ms: number }>;
  cleared: number[];
  setTimeoutFn: (fn: () => void, ms?: number) => number;
  clearTimeoutFn: (id: number) => void;
  runAll: () => void;
}

function createFakeTimers(): FakeTimerController {
  let nextId = 1;
  const scheduled = new Map<number, { fn: () => void; ms: number }>();
  const cleared: number[] = [];
  const setTimeoutFn = (fn: () => void, ms = 0) => {
    const id = nextId++;
    scheduled.set(id, { fn, ms });
    return id;
  };
  const clearTimeoutFn = (id: number) => {
    cleared.push(id);
    scheduled.delete(id);
  };
  const runAll = () => {
    const entries = Array.from(scheduled.entries());
    scheduled.clear();
    for (const [, item] of entries) item.fn();
  };
  return { scheduled, cleared, setTimeoutFn, clearTimeoutFn, runAll };
}

async function withDom<T>(
  fn: (ctx: {
    win: Window;
    raf: FakeRafController;
    timers: FakeTimerController;
    setReducedMotion: (reduced: boolean) => void;
    roInstances: Array<{
      cb: () => void;
      observed: unknown[];
      disconnected: boolean;
    }>;
  }) => Promise<T> | T,
): Promise<T> {
  const saved = captureGlobals();
  const win = new Window({ url: 'https://example.local/portal/' });
  const raf = createFakeRaf();
  const timers = createFakeTimers();
  let reduced = false;
  const roInstances: Array<{ cb: () => void; observed: unknown[]; disconnected: boolean }> = [];

  class FakeResizeObserver {
    cb: () => void;
    observed: unknown[] = [];
    disconnected = false;
    constructor(cb: () => void) {
      this.cb = cb;
      roInstances.push(this);
    }
    observe(target: unknown) {
      this.observed.push(target);
    }
    disconnect() {
      this.disconnected = true;
    }
  }

  const mm = (query: string) => ({
    matches: reduced && query.includes('prefers-reduced-motion'),
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  });

  setGlobal('window', win);
  setGlobal('document', win.document);
  setGlobal('HTMLElement', win.HTMLElement);
  setGlobal('HTMLInputElement', win.HTMLInputElement);
  setGlobal('MutationObserver', win.MutationObserver);
  setGlobal('ResizeObserver', FakeResizeObserver);
  setGlobal('CSS', { escape: (s: string) => String(s).replace(/([^\w-])/g, '\\$1') });
  setGlobal('requestAnimationFrame', raf.raf);
  setGlobal('cancelAnimationFrame', raf.caf);
  setGlobal('matchMedia', mm);
  Object.defineProperty(win, 'matchMedia', { configurable: true, writable: true, value: mm });
  setGlobal('setTimeout', timers.setTimeoutFn);
  setGlobal('clearTimeout', timers.clearTimeoutFn);

  try {
    return await fn({
      win,
      raf,
      timers,
      setReducedMotion: (v: boolean) => {
        reduced = v;
      },
      roInstances,
    });
  } finally {
    try {
      await win.happyDOM.close();
    } catch {
      /* ignore close errors */
    }
    restoreGlobals(saved);
  }
}

function makeFakeWindow({
  search = '',
  stored = null as string | null,
  storageThrows = false,
  hidden = false,
  audioContext = undefined as unknown,
  webkitAudioContext = undefined as unknown,
  nowMs = (() => 1000) as () => number,
} = {}) {
  const storeMap = new Map<string, string>();
  if (stored !== null) storeMap.set('tng.sfx', stored);
  const winListeners = new Map<string, Array<{ fn: (e: unknown) => void; capture: boolean }>>();
  const docListeners = new Map<string, Array<(e?: unknown) => void>>();

  const addToMap = <K, V>(map: Map<K, V[]>, key: K, val: V) => {
    const arr = map.get(key) || [];
    arr.push(val);
    map.set(key, arr);
  };

  const doc = {
    hidden,
    addEventListener(type: string, fn: (e?: unknown) => void) {
      addToMap(docListeners, type, fn);
    },
    removeEventListener(type: string, fn: (e?: unknown) => void) {
      const arr = docListeners.get(type);
      if (!arr) return;
      docListeners.set(
        type,
        arr.filter((f) => f !== fn),
      );
    },
  };

  const localStorage = storageThrows
    ? {
        getItem() {
          throw new Error('SecurityError');
        },
        setItem() {
          throw new Error('SecurityError');
        },
      }
    : {
        getItem: (k: string) => storeMap.get(k) ?? null,
        setItem: (k: string, v: string) => {
          storeMap.set(k, String(v));
        },
      };

  const win: Record<string, unknown> = {
    location: { search },
    localStorage,
    document: doc,
    performance: { now: nowMs },
    AudioContext: audioContext,
    webkitAudioContext,
    addEventListener(type: string, fn: (e: unknown) => void, capture = false) {
      addToMap(winListeners, type, { fn, capture: !!capture });
    },
    removeEventListener(type: string, fn: (e: unknown) => void, capture = false) {
      const arr = winListeners.get(type);
      if (!arr) return;
      winListeners.set(
        type,
        arr.filter((item) => !(item.fn === fn && item.capture === !!capture)),
      );
    },
  };

  return {
    win,
    doc,
    storeMap,
    winListeners,
    docListeners,
    dispatchWin(type: string, ev: unknown) {
      for (const item of Array.from(winListeners.get(type) || [])) item.fn(ev);
    },
    dispatchDoc(type: string, ev?: unknown) {
      for (const fn of Array.from(docListeners.get(type) || [])) fn(ev);
    },
    winListenerCount(type?: string) {
      if (type) return (winListeners.get(type) || []).length;
      let n = 0;
      for (const arr of winListeners.values()) n += arr.length;
      return n;
    },
    docListenerCount(type?: string) {
      if (type) return (docListeners.get(type) || []).length;
      let n = 0;
      for (const arr of docListeners.values()) n += arr.length;
      return n;
    },
  };
}

function makeFakeButton() {
  const attrs = new Map<string, string>();
  const handlers = new Map<string, Array<(e: unknown) => void>>();
  return {
    hidden: false,
    dataset: {} as Record<string, string>,
    attrs,
    handlers,
    setAttribute(k: string, v: string) {
      attrs.set(k, v);
    },
    addEventListener(type: string, fn: (e: unknown) => void) {
      const arr = handlers.get(type) || [];
      arr.push(fn);
      handlers.set(type, arr);
    },
    removeEventListener(type: string, fn: (e: unknown) => void) {
      const arr = handlers.get(type);
      if (!arr) return;
      handlers.set(
        type,
        arr.filter((f) => f !== fn),
      );
    },
    click() {
      let prevented = false;
      let stopped = false;
      const ev = {
        preventDefault() {
          prevented = true;
        },
        stopPropagation() {
          stopped = true;
        },
      };
      for (const fn of Array.from(handlers.get('click') || [])) fn(ev);
      return { prevented, stopped };
    },
    listenerCount(type: string) {
      return (handlers.get(type) || []).length;
    },
  };
}

describe('portals/shared/js/liquidtabs.js', () => {
  it('preserves exports and safely handles null/non-DOM inputs without global document', async () => {
    const saved = captureGlobals();
    setGlobal('document', undefined);
    setGlobal('window', undefined);
    try {
      const mod = await loadLiquidTabs();
      assert.equal(typeof mod.initLiquidTabs, 'function');
      assert.equal(typeof mod.initLiquidSeg, 'function');
      assert.equal(typeof mod.initLiquidButtons, 'function');
      assert.equal(typeof mod.LIQUID_BTN, 'string');
      assert.equal(mod.initLiquidTabs(null), null);
      assert.equal(mod.initLiquidTabs({}), null);
      assert.equal(mod.initLiquidSeg(null), null);
      assert.equal(mod.initLiquidSeg({}), null);
      assert.equal(mod.initLiquidButtons(), undefined);
      assert.equal(mod.initLiquidButtons(null), undefined);
      assert.equal(mod.initLiquidButtons({}), undefined);
    } finally {
      restoreGlobals(saved);
    }
  });

  it('animates tab transitions, guards geometry/observers, and cleans up fully on dispose', async () => {
    await withDom(async ({ win, raf, timers, roInstances }) => {
      const { initLiquidTabs } = await loadLiquidTabs();
      const doc = win.document;
      const list = doc.createElement('div');
      list.id = 'tabs';
      const t1 = doc.createElement('button');
      t1.setAttribute('role', 'tab');
      t1.setAttribute('aria-selected', 'true');
      const t2 = doc.createElement('button');
      t2.setAttribute('role', 'tab');
      t2.setAttribute('aria-selected', 'false');
      list.append(t1, t2);
      doc.body.append(list);

      defineBox(list, { clientWidth: 200 });
      defineBox(t1, { offsetLeft: 4, offsetWidth: 80 });
      defineBox(t2, { offsetLeft: 96, offsetWidth: 90 });

      const drop = initLiquidTabs(list);
      assert.ok(drop);
      assert.equal(drop.className, 'ldrop');
      assert.equal(drop.getAttribute('aria-hidden'), 'true');
      assert.equal(drop.style.getPropertyValue('--dl'), '4px');
      assert.equal(drop.style.getPropertyValue('--dr'), '116px');
      assert.equal(list.classList.contains('liquid'), true);
      assert.equal(list.classList.contains('ready'), false);
      // Duplicate init is ignored
      assert.equal(initLiquidTabs(list), null);

      raf.flushAll();
      assert.equal(list.classList.contains('ready'), true);
      assert.equal(roInstances.length, 1);
      assert.equal(roInstances[0].observed.length, 3);

      // Move right
      t1.setAttribute('aria-selected', 'false');
      t2.setAttribute('aria-selected', 'true');
      await flushMicrotasks();
      assert.equal(list.dataset.dir, 'r');
      assert.equal(drop.classList.contains('moving'), true);
      assert.equal(drop.style.getPropertyValue('--dl'), '96px');
      assert.equal(drop.style.getPropertyValue('--dr'), '14px');

      timers.runAll();
      assert.equal(drop.classList.contains('moving'), false);
      assert.equal(drop.classList.contains('settle'), true);

      // Wrong animation name leaves settle; ldrop-ripple clears it
      const otherEv = new win.Event('animationend');
      Object.defineProperty(otherEv, 'animationName', { value: 'other' });
      drop.dispatchEvent(otherEv);
      assert.equal(drop.classList.contains('settle'), true);

      const ripEv = new win.Event('animationend');
      Object.defineProperty(ripEv, 'animationName', { value: 'ldrop-ripple' });
      drop.dispatchEvent(ripEv);
      assert.equal(drop.classList.contains('settle'), false);

      // Move left
      t2.setAttribute('aria-selected', 'false');
      t1.setAttribute('aria-selected', 'true');
      await flushMicrotasks();
      assert.equal(list.dataset.dir, 'l');

      // No tab selected fades out drop and cancels settle timer
      t1.setAttribute('aria-selected', 'false');
      await flushMicrotasks();
      assert.equal(drop.classList.contains('off'), true);
      assert.equal(drop.classList.contains('moving'), false);
      assert.equal(timers.scheduled.size, 0);

      // Hidden tab skipped until ResizeObserver sees positive width
      defineBox(t2, { offsetLeft: 96, offsetWidth: 0 });
      t2.setAttribute('aria-selected', 'true');
      await flushMicrotasks();
      assert.equal(drop.classList.contains('off'), true);
      defineBox(t2, { offsetLeft: 96, offsetWidth: 90 });
      roInstances[0].cb();
      assert.equal(drop.classList.contains('off'), false);
      assert.equal(drop.style.getPropertyValue('--dl'), '96px');

      // NaN geometry clamps safely to 0px rather than NaNpx
      defineBox(list, { clientWidth: Number.NaN });
      defineBox(t2, { offsetLeft: Number.NaN, offsetWidth: 40 });
      roInstances[0].cb();
      assert.equal(drop.style.getPropertyValue('--dl'), '0px');
      assert.equal(drop.style.getPropertyValue('--dr'), '-40px');

      // Dispose cleans up observers, listeners, classes, dataset, and is idempotent
      drop.dispose();
      drop.dispose();
      assert.equal(roInstances[0].disconnected, true);
      assert.equal(list.classList.contains('liquid'), false);
      assert.equal(list.classList.contains('ready'), false);
      assert.equal(list.dataset.dir, undefined);
      assert.equal(list.querySelector('.ldrop'), null);

      // Post-dispose RO callback is a safe no-op
      roInstances[0].cb();
    });
  });

  it('cancels pending ready rAFs and degrades gracefully when observers/rAF are absent or throw', async () => {
    await withDom(async ({ win, raf, timers }) => {
      const { initLiquidTabs } = await loadLiquidTabs();
      const doc = win.document;

      // Cancel pending rAF on immediate dispose
      const listA = doc.createElement('div');
      const tabA = doc.createElement('button');
      tabA.setAttribute('role', 'tab');
      tabA.setAttribute('aria-selected', 'true');
      listA.append(tabA);
      doc.body.append(listA);
      defineBox(listA, { clientWidth: 100 });
      defineBox(tabA, { offsetLeft: 0, offsetWidth: 50 });

      const dropA = initLiquidTabs(listA);
      assert.ok(dropA);
      assert.equal(raf.pending.size, 1);
      dropA.dispose();
      assert.equal(raf.cancelled.length, 1);
      raf.flushAll();
      assert.equal(listA.classList.contains('ready'), false);

      // Throwing ResizeObserver & MutationObserver and missing rAF fallback
      setGlobal('ResizeObserver', class {
        constructor() {
          throw new Error('RO boom');
        }
      });
      setGlobal('MutationObserver', class {
        constructor() {
          throw new Error('MO boom');
        }
      });
      setGlobal('requestAnimationFrame', undefined);
      setGlobal('cancelAnimationFrame', undefined);

      const listB = doc.createElement('div');
      const tabB = doc.createElement('button');
      tabB.setAttribute('role', 'tab');
      tabB.setAttribute('aria-selected', 'true');
      listB.append(tabB);
      doc.body.append(listB);
      defineBox(listB, { clientWidth: 120 });
      defineBox(tabB, { offsetLeft: 10, offsetWidth: 60 });

      const dropB = initLiquidTabs(listB);
      assert.ok(dropB);
      await flushMicrotasks();
      assert.equal(listB.classList.contains('ready'), true);
      assert.equal(dropB.style.getPropertyValue('--dl'), '10px');
      assert.equal(timers.scheduled.size, 0);
      dropB.dispose();
    });
  });

  it('respects prefers-reduced-motion media query and html.reduced class in initLiquidTabs', async () => {
    await withDom(async ({ win, raf, timers, setReducedMotion }) => {
      const { initLiquidTabs } = await loadLiquidTabs();
      const doc = win.document;
      const list = doc.createElement('div');
      const t1 = doc.createElement('button');
      t1.setAttribute('role', 'tab');
      t1.setAttribute('aria-selected', 'true');
      const t2 = doc.createElement('button');
      t2.setAttribute('role', 'tab');
      t2.setAttribute('aria-selected', 'false');
      list.append(t1, t2);
      doc.body.append(list);
      defineBox(list, { clientWidth: 200 });
      defineBox(t1, { offsetLeft: 0, offsetWidth: 80 });
      defineBox(t2, { offsetLeft: 90, offsetWidth: 80 });

      const drop = initLiquidTabs(list);
      assert.ok(drop);
      raf.flushAll();

      // Via matchMedia
      setReducedMotion(true);
      t1.setAttribute('aria-selected', 'false');
      t2.setAttribute('aria-selected', 'true');
      await flushMicrotasks();
      assert.equal(drop.style.getPropertyValue('--dl'), '90px');
      assert.equal(drop.classList.contains('moving'), false);
      assert.equal(drop.classList.contains('settle'), false);
      assert.equal(list.dataset.dir, undefined);
      assert.equal(timers.scheduled.size, 0);

      // Via html.reduced class even when matchMedia is false
      setReducedMotion(false);
      doc.documentElement.classList.add('reduced');
      t2.setAttribute('aria-selected', 'false');
      t1.setAttribute('aria-selected', 'true');
      await flushMicrotasks();
      assert.equal(drop.style.getPropertyValue('--dl'), '0px');
      assert.equal(drop.classList.contains('moving'), false);
      assert.equal(timers.scheduled.size, 0);

      drop.dispose();
    });
  });

  it('tracks shared radio segs, falls back without CSS.escape, and restores checked descriptors on dispose', async () => {
    await withDom(async ({ win, raf }) => {
      // Remove CSS.escape to exercise safe name-comparison fallback
      setGlobal('CSS', undefined);

      const { initLiquidSeg } = await loadLiquidTabs();
      const doc = win.document;

      const rg = doc.createElement('div');
      rg.setAttribute('role', 'radiogroup');
      const seg1 = doc.createElement('div');
      const seg2 = doc.createElement('div');
      const l1 = doc.createElement('label');
      const i1 = doc.createElement('input');
      i1.type = 'radio';
      i1.name = 'field.opt:1';
      i1.checked = true;
      l1.append(i1);
      const l2 = doc.createElement('label');
      const i2 = doc.createElement('input');
      i2.type = 'radio';
      i2.name = 'field.opt:1';
      l2.append(i2);
      seg1.append(l1, l2);

      const l3 = doc.createElement('label');
      const i3 = doc.createElement('input');
      i3.type = 'radio';
      i3.name = 'field.opt:1';
      l3.append(i3);
      seg2.append(l3);

      // Add a data-property edge case on a separate unlinked input
      const nonCfg = doc.createElement('input');
      nonCfg.type = 'radio';
      nonCfg.name = 'field.opt:1';
      Object.defineProperty(nonCfg, 'checked', { value: false, writable: true, configurable: true });

      rg.append(seg1, seg2, nonCfg);
      doc.body.append(rg);

      defineBox(seg1, { clientWidth: 160 });
      defineBox(l1, { offsetLeft: 0, offsetWidth: 70 });
      defineBox(l2, { offsetLeft: 80, offsetWidth: 70 });
      defineBox(seg2, { clientWidth: 100 });
      defineBox(l3, { offsetLeft: 0, offsetWidth: 80 });

      let docRemoveCount = 0;
      const origRemove = doc.removeEventListener.bind(doc);
      doc.removeEventListener = ((...args: Parameters<typeof origRemove>) => {
        if (args[0] === 'change') docRemoveCount++;
        return origRemove(...args);
      }) as typeof doc.removeEventListener;

      const d1 = initLiquidSeg(seg1);
      const d2 = initLiquidSeg(seg2);
      assert.ok(d1 && d2);
      raf.flushAll();

      assert.equal(d1.style.getPropertyValue('--dl'), '0px');
      assert.equal(d2.classList.contains('off'), true);
      assert.ok(Object.getOwnPropertyDescriptor(i1, 'checked'));
      assert.equal(Object.getOwnPropertyDescriptor(nonCfg, 'checked')?.value, false);

      // Programmatic checked write nudges both segs via microtask
      i1.checked = false;
      i3.checked = true;
      await flushMicrotasks();
      assert.equal(d1.classList.contains('off'), true);
      assert.equal(d2.classList.contains('off'), false);

      // Disposing only seg1 keeps doc listener active and keeps i1 watched by seg2
      d1.dispose();
      d1.dispose();
      assert.equal(docRemoveCount, 0);
      assert.ok(Object.getOwnPropertyDescriptor(i1, 'checked'));

      // Change event still updates seg2
      i3.checked = false;
      i3.dispatchEvent(new win.Event('change', { bubbles: true }));
      await flushMicrotasks();
      assert.equal(d2.classList.contains('off'), true);

      // Disposing last seg removes doc change listener and restores prototype checked descriptor
      d2.dispose();
      assert.equal(docRemoveCount, 1);
      assert.equal(Object.getOwnPropertyDescriptor(i1, 'checked'), undefined);
      assert.equal(Object.getOwnPropertyDescriptor(i3, 'checked'), undefined);
      assert.equal((i1 as unknown as Record<string, unknown>).__lqKicks, undefined);
      // Native checked still works cleanly after restore
      i2.checked = true;
      assert.equal(i2.checked, true);
    });
  });

  it('tracks independent documents cleanly in initLiquidSeg', async () => {
    const saved = captureGlobals();
    const win1 = new Window({ url: 'https://example.local/one/' });
    const win2 = new Window({ url: 'https://example.local/two/' });
    const raf = createFakeRaf();
    setGlobal('requestAnimationFrame', raf.raf);
    setGlobal('cancelAnimationFrame', raf.caf);
    setGlobal('ResizeObserver', undefined);
    setGlobal('CSS', { escape: (s: string) => String(s) });
    try {
      const { initLiquidSeg } = await loadLiquidTabs();
      const build = (w: Window) => {
        const seg = w.document.createElement('div');
        const label = w.document.createElement('label');
        const input = w.document.createElement('input');
        input.type = 'radio';
        input.name = 'grp';
        label.append(input);
        seg.append(label);
        w.document.body.append(seg);
        defineBox(seg, { clientWidth: 100 });
        defineBox(label, { offsetLeft: 0, offsetWidth: 60 });
        return { seg, input };
      };
      const a = build(win1);
      const b = build(win2);
      const da = initLiquidSeg(a.seg);
      const db = initLiquidSeg(b.seg);
      assert.ok(da && db);
      raf.flushAll();

      // Dispatching native change in win2 updates b even though win1 was registered first
      b.input.checked = true;
      b.input.dispatchEvent(new win2.Event('change', { bubbles: true }));
      await flushMicrotasks();
      assert.equal(db.classList.contains('off'), false);
      assert.equal(da.classList.contains('off'), true);

      da.dispose();
      db.dispose();
    } finally {
      await win1.happyDOM.close();
      await win2.happyDOM.close();
      restoreGlobals(saved);
    }
  });

  it('handles initLiquidButtons specular tracking, ripple, reduced motion, null events, and cleanup', async () => {
    await withDom(async ({ win, raf, setReducedMotion }) => {
      const { initLiquidButtons } = await loadLiquidTabs();
      const doc = win.document;
      const top = doc.createElement('div');
      top.id = 'top';
      const btn = doc.createElement('button');
      btn.className = 'pbtn';
      const icon = doc.createElement('span');
      btn.append(icon);
      const disabledBtn = doc.createElement('button');
      disabledBtn.className = 'ib';
      disabledBtn.disabled = true;
      top.append(btn, disabledBtn);
      doc.body.append(top);

      defineBox(btn, { rect: { left: 10, top: 20, width: 100, height: 50 } });
      defineBox(disabledBtn, { rect: { left: 0, top: 0, width: 40, height: 40 } });

      const dispose = initLiquidButtons(doc);
      assert.equal(typeof dispose, 'function');
      // Double init does not double-bind
      assert.equal(initLiquidButtons(doc), undefined);

      // Touch pointer is ignored
      const touchEv = new win.Event('pointermove', { bubbles: true });
      Object.defineProperty(touchEv, 'pointerType', { value: 'touch' });
      btn.dispatchEvent(touchEv);
      assert.equal(raf.pending.size, 0);

      // Mouse pointer tracks --lx/--ly via one rAF
      const moveEv = new win.Event('pointermove', { bubbles: true });
      Object.defineProperty(moveEv, 'pointerType', { value: 'mouse' });
      Object.defineProperty(moveEv, 'clientX', { value: 60 });
      Object.defineProperty(moveEv, 'clientY', { value: 45 });
      btn.dispatchEvent(moveEv);
      assert.equal(raf.pending.size, 1);
      raf.flushAll();
      assert.equal(btn.classList.contains('lq-hot'), true);
      assert.equal(btn.style.getPropertyValue('--lx'), '50.0%');
      assert.equal(btn.style.getPropertyValue('--ly'), '50.0%');

      // Moving to child keeps lq-hot
      const outInside = new win.Event('pointerout', { bubbles: true });
      Object.defineProperty(outInside, 'relatedTarget', { value: icon });
      btn.dispatchEvent(outInside);
      assert.equal(btn.classList.contains('lq-hot'), true);

      // pointercancel cools button
      btn.dispatchEvent(new win.Event('pointercancel', { bubbles: true }));
      assert.equal(btn.classList.contains('lq-hot'), false);

      // pointerdown adds ripple on enabled button and ignores disabled button
      const downDisabled = new win.Event('pointerdown', { bubbles: true });
      Object.defineProperty(downDisabled, 'clientX', { value: 10 });
      Object.defineProperty(downDisabled, 'clientY', { value: 10 });
      disabledBtn.dispatchEvent(downDisabled);
      assert.equal(disabledBtn.classList.contains('lq-rip'), false);

      const downEv = new win.Event('pointerdown', { bubbles: true });
      Object.defineProperty(downEv, 'clientX', { value: 35 });
      Object.defineProperty(downEv, 'clientY', { value: 20 });
      btn.dispatchEvent(downEv);
      assert.equal(btn.classList.contains('lq-rip'), true);
      assert.equal(btn.style.getPropertyValue('--rx'), '25.0%');
      assert.equal(btn.style.getPropertyValue('--ry'), '0.0%');

      // animationend clears lq-rip; null target event does not throw
      const animEv = new win.Event('animationend', { bubbles: true });
      Object.defineProperty(animEv, 'animationName', { value: 'lq-ripple' });
      btn.dispatchEvent(animEv);
      assert.equal(btn.classList.contains('lq-rip'), false);
      const docAnimNull = new win.Event('animationend');
      Object.defineProperty(docAnimNull, 'animationName', { value: 'lq-ripple' });
      doc.dispatchEvent(docAnimNull);

      // Reduced motion: keeps static gloss without queuing rAF or --lx/--ly, skips ripple
      setReducedMotion(true);
      const rmMove = new win.Event('pointermove', { bubbles: true });
      Object.defineProperty(rmMove, 'pointerType', { value: 'mouse' });
      Object.defineProperty(rmMove, 'clientX', { value: 90 });
      Object.defineProperty(rmMove, 'clientY', { value: 60 });
      btn.dispatchEvent(rmMove);
      assert.equal(raf.pending.size, 0);
      assert.equal(btn.classList.contains('lq-hot'), true);
      assert.equal(btn.style.getPropertyValue('--lx'), '');
      assert.equal(btn.style.getPropertyValue('--ly'), '');

      btn.classList.add('lq-rip');
      btn.dispatchEvent(downEv);
      assert.equal(btn.classList.contains('lq-rip'), false);

      // Zero rect returns 50% / 0% fallback
      setReducedMotion(false);
      defineBox(btn, { rect: { left: 0, top: 0, width: 0, height: 0 } });
      btn.dispatchEvent(downEv);
      assert.equal(btn.style.getPropertyValue('--rx'), '50%');
      assert.equal(btn.style.getPropertyValue('--ry'), '0%');

      // Dispose removes listeners, cancels queued rAF, cools button, allows re-init
      btn.dispatchEvent(moveEv);
      assert.equal(raf.pending.size, 1);
      dispose?.();
      dispose?.();
      assert.equal(btn.classList.contains('lq-hot'), false);
      assert.equal(raf.cancelled.length > 0, true);
      assert.equal((doc as unknown as Record<string, unknown>).__liquidBtns, undefined);
      const dispose2 = initLiquidButtons(doc);
      assert.equal(typeof dispose2, 'function');
      dispose2?.();
    });
  });
});

describe('portals/shared/js/uisound.js', () => {
  it('exports constants and handles null/missing/throwing window and localStorage safely', async () => {
    const saved = captureGlobals();
    setGlobal('window', undefined);
    try {
      const mod = await loadUiSound();
      assert.equal(mod.PACK, 'glass');
      assert.equal(mod.KEY, 'tng.sfx');
      assert.equal(mod.VOLUME, 0.3);
      assert.equal(mod.DUCK, 0.45);
      assert.equal(mod.GAP_MS, 140);

      for (const badWin of [null, undefined, {}, { performance: {} }]) {
        const s = mod.createUISound({ win: badWin });
        assert.equal(s.on(), false);
        assert.equal(s.disabled, false);
        assert.equal(s.loaded(), false);
        assert.equal(s.play('press'), false);
        s.setDuck(() => {
          throw new Error('duck error');
        });
        assert.equal(s.ducked(), false);
        assert.equal(s.level(), mod.VOLUME);
        s.bind(null);
        s.paint();
        s.dispose();
        s.dispose();
      }

      // sfx() returns false outside browser
      assert.equal(mod.sfx('press'), false);

      // sfx() returns false when window.localStorage getter throws SecurityError
      const secWin = {};
      Object.defineProperty(secWin, 'localStorage', {
        get() {
          throw new Error('SecurityError');
        },
      });
      setGlobal('window', secWin);
      assert.equal(mod.sfx('press'), false);

      // Throwing localStorage get/set still allows in-session toggle without crashing
      const env = makeFakeWindow({ storageThrows: true });
      const s = mod.createUISound({ win: env.win });
      assert.equal(s.on(), false);
      s.set(true, { cue: false });
      assert.equal(s.on(), true);
      s.dispose();
    } finally {
      restoreGlobals(saved);
    }
  });

  it('disables completely with ?sfx=off and attaches zero window/document listeners', async () => {
    const { createUISound } = await loadUiSound();
    const env = makeFakeWindow({ search: '?sfx=off', stored: 'on' });
    let loadCalls = 0;
    const s = createUISound({
      win: env.win,
      load: async () => {
        loadCalls++;
        return null;
      },
    });
    const btn = makeFakeButton();
    assert.equal(s.disabled, true);
    assert.equal(s.on(), false);
    assert.equal(env.winListenerCount(), 0);
    assert.equal(env.docListenerCount(), 0);
    s.bind(btn);
    assert.equal(btn.hidden, true);
    assert.equal(btn.listenerCount('click'), 0);
    s.set(true);
    assert.equal(s.on(), false);
    assert.equal(s.play('select'), false);
    assert.equal(loadCalls, 0);
    s.dispose();
  });

  it('falls back safely when Web Audio API is unavailable with default loader and real uisfx', async () => {
    const saved = captureGlobals();
    try {
      const { createUISound } = await loadUiSound();
      const env = makeFakeWindow({ stored: 'on' }); // no AudioContext or webkitAudioContext
      const s = createUISound({ win: env.win });
      assert.equal(s.on(), true);
      assert.equal(s.play('select'), false);
      assert.equal(s.loaded(), false);
      s.dispose();

      // Also verify against the real vendored uisfx module when AudioContext is absent
      setGlobal('window', env.win);
      const uisfx = await loadVendorUisfx();
      const sReal = createUISound({
        win: env.win,
        load: async () => uisfx,
      });
      assert.equal(sReal.play('select'), true);
      await flushMicrotasks(12);
      assert.equal(sReal.loaded(), true);
      // Subsequent synchronous play returns false because AudioContext is unavailable
      assert.equal(sReal.play('press'), false);
      sReal.dispose();
    } finally {
      restoreGlobals(saved);
    }
  });

  it('handles suspended/failing AudioContext unlock, load errors, and throwing play/setVolume safely', async () => {
    const saved = captureGlobals();
    const warnings: string[] = [];
    console.warn = (...args: unknown[]) => {
      warnings.push(args.map(String).join(' '));
    };
    try {
      const { createUISound } = await loadUiSound();

      // 1. Synchronous throw from load()
      let t = 1000;
      const env1 = makeFakeWindow({ stored: 'on', nowMs: () => t });
      const sThrow = createUISound({
        win: env1.win,
        load: () => {
          throw new Error('sync load failure');
        },
      });
      assert.equal(sThrow.play('select'), true);
      await flushMicrotasks();
      assert.equal(sThrow.loaded(), false);
      assert.ok(warnings.some((w) => w.includes('sync load failure')));
      sThrow.dispose();

      // 2. Rejected load() and missing createUISFX
      const env2 = makeFakeWindow({ stored: 'on', nowMs: () => t });
      const sReject = createUISound({
        win: env2.win,
        load: async () => {
          throw null;
        },
      });
      sReject.play('select');
      await flushMicrotasks();
      assert.equal(sReject.loaded(), false);
      sReject.dispose();

      const env3 = makeFakeWindow({ stored: 'on', nowMs: () => t });
      const sBadMod = createUISound({
        win: env3.win,
        load: async () => ({}),
      });
      sBadMod.play('select');
      await flushMicrotasks();
      assert.equal(sBadMod.loaded(), false);
      sBadMod.dispose();

      // 3. Suspended player: unlock returns false, throws, then resolves true and cleans listeners
      let unlockMode: 'false' | 'reject' | 'throw' | 'true' = 'false';
      let unlockCalls = 0;
      let throwPlay = false;
      let throwVolume = false;
      const env4 = makeFakeWindow({ stored: 'on', nowMs: () => t });
      const fakePlayer = {
        unlock() {
          unlockCalls++;
          if (unlockMode === 'false') return Promise.resolve(false);
          if (unlockMode === 'reject') return Promise.reject(new Error('suspended'));
          if (unlockMode === 'throw') throw new Error('blocked');
          return Promise.resolve(true);
        },
        setVolume() {
          if (throwVolume) throw new Error('closed context');
        },
        play() {
          if (throwPlay) throw new Error('invalid state');
          return { stop() {} };
        },
        stopAll() {},
        destroy() {
          return Promise.reject(new Error('close failed'));
        },
      };

      const s4 = createUISound({
        win: env4.win,
        load: async () => ({ createUISFX: () => fakePlayer }),
      });
      assert.equal(env4.winListenerCount('pointerdown'), 1);
      assert.equal(env4.winListenerCount('keydown'), 1);
      s4.play('select');
      await flushMicrotasks();
      assert.equal(s4.loaded(), true);

      // Untrusted gesture ignored
      env4.dispatchWin('pointerdown', { isTrusted: false });
      assert.equal(unlockCalls, 0);

      // false/reject/throw keep listeners attached so later gesture can retry
      unlockMode = 'false';
      env4.dispatchWin('pointerdown', { isTrusted: true });
      await flushMicrotasks();
      assert.equal(env4.winListenerCount('pointerdown'), 1);

      unlockMode = 'reject';
      env4.dispatchWin('keydown', { isTrusted: true });
      await flushMicrotasks();
      assert.equal(env4.winListenerCount('keydown'), 1);

      unlockMode = 'throw';
      env4.dispatchWin('pointerdown', { isTrusted: true });
      await flushMicrotasks();
      assert.equal(env4.winListenerCount('pointerdown'), 1);

      // Successful unlock removes both gesture listeners
      unlockMode = 'true';
      env4.dispatchWin('keydown', { isTrusted: true });
      await flushMicrotasks();
      assert.equal(env4.winListenerCount('pointerdown'), 0);
      assert.equal(env4.winListenerCount('keydown'), 0);

      // Throwing setVolume / play return false cleanly without unhandled rejections
      t += 200;
      throwVolume = true;
      assert.equal(s4.play('press'), false);
      t += 200;
      throwVolume = false;
      throwPlay = true;
      assert.equal(s4.play('press'), false);

      // dispose catches rejecting destroy()
      s4.dispose();
      await flushMicrotasks();
    } finally {
      restoreGlobals(saved);
    }
  });

  it('unlocks after lazy load, honors rate-limit/duck/visibility, deduplicates bind, and disposes cleanly', async () => {
    const { createUISound, VOLUME, DUCK, GAP_MS } = await loadUiSound();
    let t = 500;
    const env = makeFakeWindow({ stored: 'off', nowMs: () => t });
    let resolveLoad!: (m: unknown) => void;
    const played: Array<{ cue: string; volume: number }> = [];
    let currentVol = 0;
    let stopAllCalls = 0;
    let destroyCalls = 0;

    const fakePlayer = {
      unlock: () => Promise.resolve(true),
      setVolume: (v: number) => {
        currentVol = v;
      },
      play: (cue: string) => {
        played.push({ cue, volume: currentVol });
        return { stop() {} };
      },
      stopAll: () => {
        stopAllCalls++;
      },
      destroy: () => {
        destroyCalls++;
      },
    };

    const s = createUISound({
      win: env.win,
      load: () =>
        new Promise((res) => {
          resolveLoad = res;
        }),
    });

    const btn = makeFakeButton();
    s.bind(btn);
    s.bind(btn); // deduplicated
    assert.equal(btn.listenerCount('click'), 1);
    assert.equal(btn.attrs.get('aria-checked'), 'false');
    assert.equal(btn.dataset.on, '0');

    // Trusted gesture before load sets unlocked=true
    env.dispatchWin('pointerdown', { isTrusted: true });

    // Click enables sound and queues toggle-on
    const clickRes = btn.click();
    assert.deepEqual(clickRes, { prevented: true, stopped: true });
    assert.equal(s.on(), true);
    assert.equal(btn.attrs.get('aria-checked'), 'true');
    assert.equal(btn.dataset.on, '1');
    assert.equal(env.storeMap.get('tng.sfx'), 'on');

    // Ducking scales level
    s.setDuck(true);
    assert.equal(s.ducked(), true);
    assert.equal(s.level(), VOLUME * DUCK);

    // Resolve load -> unlocks and removes gesture listeners
    resolveLoad({ createUISFX: () => fakePlayer });
    await flushMicrotasks();
    assert.equal(s.loaded(), true);
    assert.equal(env.winListenerCount('pointerdown'), 0);
    assert.equal(env.winListenerCount('keydown'), 0);
    assert.equal(played.length, 1);
    assert.equal(played[0].cue, 'toggle-on');
    assert.equal(played[0].volume, VOLUME * DUCK);

    // Rate limiting suppresses calls inside GAP_MS
    t += GAP_MS - 10;
    assert.equal(s.play('select'), false);
    t += 20;
    assert.equal(s.play('select'), true);
    assert.equal(played.length, 2);

    // Hidden tab suppresses playback and visibilitychange calls stopAll
    env.doc.hidden = true;
    t += GAP_MS + 10;
    assert.equal(s.play('press'), false);
    env.dispatchDoc('visibilitychange');
    assert.equal(stopAllCalls, 1);

    // Dispose removes all listeners and destroys player once
    s.dispose();
    s.dispose();
    assert.equal(env.winListenerCount(), 0);
    assert.equal(env.docListenerCount(), 0);
    assert.equal(btn.listenerCount('click'), 0);
    assert.equal(destroyCalls, 1);
    assert.equal(s.loaded(), false);
  });

  it('destroys player created after dispose and does not unlock when turned off mid-load', async () => {
    const { createUISound } = await loadUiSound();

    // Turn off mid-load: player is created stopped, not unlocked
    let resolveA!: (m: unknown) => void;
    let unlockedA = 0;
    let stoppedA = 0;
    const envA = makeFakeWindow({ stored: 'on' });
    const sA = createUISound({
      win: envA.win,
      load: () => new Promise((r) => (resolveA = r)),
    });
    envA.dispatchWin('pointerdown', { isTrusted: true });
    sA.play('select');
    sA.set(false, { cue: false });
    resolveA({
      createUISFX: () => ({
        unlock: () => {
          unlockedA++;
          return Promise.resolve(true);
        },
        setVolume: () => {},
        play: () => ({}),
        stopAll: () => {
          stoppedA++;
        },
      }),
    });
    await flushMicrotasks();
    assert.equal(unlockedA, 0);
    assert.equal(stoppedA, 1);
    sA.dispose();

    // Dispose mid-load: late module never constructs a player
    let resolveB!: (m: unknown) => void;
    let createdB = 0;
    const envB = makeFakeWindow({ stored: 'on' });
    const sB = createUISound({
      win: envB.win,
      load: () => new Promise((r) => (resolveB = r)),
    });
    sB.play('select');
    sB.dispose();
    resolveB({
      createUISFX: () => {
        createdB++;
        return {
          unlock: () => Promise.resolve(true),
          setVolume: () => {},
          play: () => ({}),
          stopAll: () => {},
          destroy: () => {},
        };
      },
    });
    await flushMicrotasks();
    assert.equal(createdB, 0);
    assert.equal(sB.loaded(), false);

    // Dispose triggered synchronously during createUISFX: created player is immediately destroyed
    let destroyedC = 0;
    const envC = makeFakeWindow({ stored: 'on' });
    const sC = createUISound({
      win: envC.win,
      load: async () => ({
        createUISFX: () => {
          sC.dispose();
          return {
            unlock: () => Promise.resolve(true),
            setVolume: () => {},
            play: () => ({}),
            stopAll: () => {},
            destroy: () => {
              destroyedC++;
            },
          };
        },
      }),
    });
    sC.play('select');
    await flushMicrotasks();
    assert.equal(destroyedC, 1);
    assert.equal(sC.loaded(), false);
  });
});
