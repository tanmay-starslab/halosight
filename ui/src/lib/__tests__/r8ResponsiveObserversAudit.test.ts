import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { setupDom } from '../../test/domHarness';
import { createUpdateController, type UpdateDeps } from '../autoUpdate';
import { pinDropdown, scrollSidewaysOnWheel } from '../headerMenuPlacement';
import {
  POPOUT_MEMORY_PARAM,
  POPOUT_SIZE_KEY,
  computePopoutRect,
  installPopoutSizeMemory,
  popoutFeatures,
  type Area,
} from '../popoutWindow';
import {
  RAIL_DEFAULT,
  RAIL_MAX,
  RAIL_MIN,
  clampRailWidth,
  installRailResize,
} from '../railResize';
import { disconnectSwipePillIndicator, syncSwipePillIndicator } from '../swipePill';
import { shouldResetOverlayOnDragLeave } from '../windowDndController';
import {
  clearPinnedRef,
  setCompareMode,
  setPinnedRef,
  type PinnedComparisonRef,
} from '../../state/comparison';
import { SettingsStore } from '../../state/settingsStore';
import { isNarrowViewport } from '../../state/store';

function rect(overrides: Partial<DOMRect> = {}): DOMRect {
  return {
    left: 0,
    top: 0,
    right: 0,
    bottom: 0,
    width: 0,
    height: 0,
    x: 0,
    y: 0,
    toJSON: () => ({}),
    ...overrides,
  } as DOMRect;
}

function setMetrics(el: HTMLElement, left: number, top: number, width: number, height: number): void {
  Object.defineProperties(el, {
    offsetLeft: { configurable: true, get: () => left },
    offsetTop: { configurable: true, get: () => top },
    offsetWidth: { configurable: true, get: () => width },
    offsetHeight: { configurable: true, get: () => height },
  });
}

describe('R8 Track 7 PR B — railResize observer & viewport hardening', () => {
  it('clamps non-positive, NaN, and infinite viewport/width inputs deterministically', () => {
    assert.equal(clampRailWidth(350, 0), RAIL_MIN);
    assert.equal(clampRailWidth(350, -800), RAIL_MIN);
    assert.equal(clampRailWidth(350, Number.NaN), RAIL_MIN);
    assert.equal(clampRailWidth(350, Number.POSITIVE_INFINITY), RAIL_MIN);
    assert.equal(clampRailWidth(350, Number.NEGATIVE_INFINITY), RAIL_MIN);
    assert.equal(clampRailWidth(Number.POSITIVE_INFINITY, 1440), RAIL_DEFAULT);
    assert.equal(clampRailWidth(Number.NEGATIVE_INFINITY, 1440), RAIL_DEFAULT);
    assert.equal(clampRailWidth(Number.NaN, 1440), RAIL_DEFAULT);
    assert.equal(clampRailWidth(1200, 1440), RAIL_MAX);
    assert.equal(clampRailWidth(400, 900), 380);
  });

  it('survives missing, non-callable, throwing-construct, throwing-observe, and throwing-disconnect ResizeObserver', () => {
    const cases: Array<() => unknown> = [
      () => undefined,
      () => null,
      () => ({}),
      () =>
        class ThrowingCtor {
          constructor() {
            throw new Error('RO unavailable');
          }
        },
      () =>
        class ThrowingObserve {
          disconnected = false;
          observe(): void {
            throw new Error('observe failed');
          }
          disconnect(): void {
            this.disconnected = true;
          }
        },
      () =>
        class ThrowingDisconnect {
          observe(): void {}
          disconnect(): void {
            throw new Error('disconnect failed');
          }
        },
    ];

    for (const makeRO of cases) {
      const dom = setupDom({ width: 1280 });
      const prevRO = (globalThis as Record<string, unknown>).ResizeObserver;
      try {
        (globalThis as Record<string, unknown>).ResizeObserver = makeRO();
        const rail = document.createElement('aside');
        rail.getBoundingClientRect = () => rect({ width: 280, height: 600 });
        document.body.append(rail);
        const dispose = installRailResize(rail);
        const handle = rail.querySelector<HTMLElement>('.rail-resize-handle')!;
        assert.equal(handle.hidden, false);
        assert.equal(handle.getAttribute('aria-valuenow'), '280');
        assert.doesNotThrow(() => dispose());
        assert.doesNotThrow(() => dispose());
        assert.equal(rail.querySelector('.rail-resize-handle'), null);
      } finally {
        (globalThis as Record<string, unknown>).ResizeObserver = prevRO;
        dom.teardown();
      }
    }
  });

  it('handles zero, negative, and NaN window.innerWidth and rect widths cleanly', () => {
    const dom = setupDom({ width: 1440 });
    try {
      const rail = document.createElement('aside');
      rail.getBoundingClientRect = () => rect({ width: Number.NaN });
      document.body.append(rail);
      const dispose = installRailResize(rail);
      const handle = rail.querySelector<HTMLElement>('.rail-resize-handle')!;
      assert.equal(handle.getAttribute('aria-valuenow'), String(RAIL_DEFAULT));

      rail.getBoundingClientRect = () => rect({ width: -40 });
      window.dispatchEvent(new Event('resize'));
      assert.equal(handle.getAttribute('aria-valuenow'), String(RAIL_DEFAULT));

      for (const badWidth of [0, -500, Number.NaN, Number.POSITIVE_INFINITY]) {
        Object.defineProperty(window, 'innerWidth', { configurable: true, value: badWidth });
        window.dispatchEvent(new Event('resize'));
        assert.equal(handle.hidden, true);
        assert.equal(rail.style.getPropertyValue('--cgs-rail-w'), '');
      }
      dispose();
    } finally {
      dom.teardown();
    }
  });

  it('removes all window/handle listeners, disconnects RO once, and ignores stale callbacks after dispose', () => {
    const dom = setupDom({ width: 1440 });
    const prevRO = globalThis.ResizeObserver;
    let roCallback: (() => void) | null = null;
    let disconnectCount = 0;

    globalThis.ResizeObserver = class MockRO {
      constructor(cb: () => void) {
        roCallback = cb;
      }
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {
        disconnectCount += 1;
      }
    } as unknown as typeof ResizeObserver;

    const winAdded = new Map<string, Set<EventListenerOrEventListenerObject>>();
    const origWinAdd = window.addEventListener.bind(window);
    const origWinRemove = window.removeEventListener.bind(window);
    window.addEventListener = ((type: string, listener: EventListenerOrEventListenerObject, opts?: unknown) => {
      if (!winAdded.has(type)) winAdded.set(type, new Set());
      winAdded.get(type)!.add(listener);
      return origWinAdd(type, listener, opts as AddEventListenerOptions);
    }) as typeof window.addEventListener;
    window.removeEventListener = ((type: string, listener: EventListenerOrEventListenerObject, opts?: unknown) => {
      winAdded.get(type)?.delete(listener);
      return origWinRemove(type, listener, opts as EventListenerOptions);
    }) as typeof window.removeEventListener;

    try {
      const rail = document.createElement('aside');
      rail.getBoundingClientRect = () => rect({ width: 296 });
      document.body.append(rail);

      const handleAdded = new Map<string, Set<EventListenerOrEventListenerObject>>();
      const origCreate = document.createElement.bind(document);
      let capturedHandle: HTMLElement | null = null;
      document.createElement = ((tag: string) => {
        const el = origCreate(tag);
        if (!capturedHandle && tag === 'div') {
          capturedHandle = el;
          const add = el.addEventListener.bind(el);
          const rem = el.removeEventListener.bind(el);
          el.addEventListener = ((type: string, fn: EventListenerOrEventListenerObject, opts?: unknown) => {
            if (!handleAdded.has(type)) handleAdded.set(type, new Set());
            handleAdded.get(type)!.add(fn);
            return add(type, fn, opts as AddEventListenerOptions);
          }) as typeof el.addEventListener;
          el.removeEventListener = ((type: string, fn: EventListenerOrEventListenerObject, opts?: unknown) => {
            handleAdded.get(type)?.delete(fn);
            return rem(type, fn, opts as EventListenerOptions);
          }) as typeof el.removeEventListener;
        }
        return el;
      }) as typeof document.createElement;

      const dispose = installRailResize(rail);
      document.createElement = origCreate;
      assert.ok(capturedHandle);
      assert.equal(winAdded.get('resize')?.size, 1);

      const handle = capturedHandle as HTMLElement;
      handle.setAttribute('aria-valuenow', '321');
      dispose();
      dispose(); // idempotent

      assert.equal(disconnectCount, 1);
      assert.equal(winAdded.get('resize')?.size ?? 0, 0, 'window resize listener must be removed');
      for (const [ev, set] of handleAdded.entries()) {
        assert.equal(set.size, 0, `handle listener ${ev} must be removed on dispose`);
      }

      // Stale ResizeObserver callback and events must not mutate state after dispose.
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1200 });
      assert.ok(roCallback);
      (roCallback as () => void)();
      assert.equal(handle.getAttribute('aria-valuenow'), '321');
      assert.equal(rail.style.getPropertyValue('--cgs-rail-w'), '');
      handle.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
      assert.equal(rail.style.getPropertyValue('--cgs-rail-w'), '');
    } finally {
      window.addEventListener = origWinAdd;
      window.removeEventListener = origWinRemove;
      globalThis.ResizeObserver = prevRO;
      dom.teardown();
    }
  });
});

describe('R8 Track 7 PR B — swipePill observer fallback & cleanup hardening', () => {
  it('positions without ResizeObserver when undefined or non-callable and recovers after throwing observe()', () => {
    const dom = setupDom();
    const prevRO = (globalThis as Record<string, unknown>).ResizeObserver;
    try {
      const container = document.createElement('div');
      const btnA = document.createElement('button');
      const btnB = document.createElement('button');
      container.append(btnA, btnB);
      document.body.append(container);
      setMetrics(btnA, 4, 2, 60, 26);
      setMetrics(btnB, 70, 2, 80, 26);

      // Missing / non-callable ResizeObserver
      for (const badRO of [undefined, null, 'not-a-ctor']) {
        (globalThis as Record<string, unknown>).ResizeObserver = badRO;
        syncSwipePillIndicator(container, btnA);
        const ind = container.querySelector<HTMLElement>(':scope > .cgs-swipe-pill-indicator')!;
        assert.equal(ind.style.opacity, '1');
        assert.equal(ind.style.width, '60px');
      }

      // observe() throws -> indicator still positioned, partial observer disconnected and NOT leaked in WeakMap
      let partialDisconnected = 0;
      (globalThis as Record<string, unknown>).ResizeObserver = class FailObserveRO {
        observe(): void {
          throw new Error('observe boom');
        }
        disconnect(): void {
          partialDisconnected += 1;
        }
      };
      syncSwipePillIndicator(container, btnB);
      assert.equal(partialDisconnected, 1);
      const ind = container.querySelector<HTMLElement>(':scope > .cgs-swipe-pill-indicator')!;
      assert.equal(ind.style.width, '80px');

      // Working RO installed later succeeds because failed entry was rolled back.
      let validCb: (() => void) | null = null;
      let validDisconnected = 0;
      (globalThis as Record<string, unknown>).ResizeObserver = class GoodRO {
        constructor(cb: () => void) {
          validCb = cb;
        }
        observe(): void {}
        disconnect(): void {
          validDisconnected += 1;
          throw new Error('disconnect boom');
        }
      };
      syncSwipePillIndicator(container, btnA);
      assert.ok(validCb);

      // If ResizeObserver disappears later, updating activeEl still updates the existing observer target.
      (globalThis as Record<string, unknown>).ResizeObserver = undefined;
      syncSwipePillIndicator(container, btnB);
      setMetrics(btnB, 10, 4, 92, 26);
      (validCb as () => void)();
      assert.equal(ind.style.width, '92px');
      assert.equal(ind.style.transform, 'translate3d(10px, 4px, 0)');

      // Throwing disconnect() does not throw or leave stale tracking.
      assert.doesNotThrow(() => disconnectSwipePillIndicator(container));
      assert.equal(validDisconnected, 1);
      assert.doesNotThrow(() => disconnectSwipePillIndicator(container));

      // Negative/zero/Infinity metrics hide indicator.
      setMetrics(btnB, 10, 4, 0, 26);
      syncSwipePillIndicator(container, btnB);
      assert.equal(ind.style.opacity, '0');
      setMetrics(btnB, Number.POSITIVE_INFINITY, 4, 80, 26);
      syncSwipePillIndicator(container, btnB);
      assert.equal(ind.style.opacity, '0');

      // Container without querySelector is safely ignored.
      assert.doesNotThrow(() => syncSwipePillIndicator({} as HTMLElement, btnA));
    } finally {
      (globalThis as Record<string, unknown>).ResizeObserver = prevRO;
      dom.teardown();
    }
  });
});

describe('R8 Track 7 PR B — headerMenuPlacement viewport clamping', () => {
  it('clamps non-finite, zero, and negative viewport/dropdown/rect values and clears stale maxHeight', () => {
    const dd = {
      offsetWidth: 244,
      style: { position: '', top: '', left: '', maxWidth: '', maxHeight: '' },
    };
    const trg = (left: number, top: number) => ({
      getBoundingClientRect: () => rect({ left, top }),
    });

    pinDropdown(dd, trg(120, 6), 1440, 900);
    assert.equal(dd.style.maxHeight, '852px');

    // Explicit 0 / negative / NaN / Infinity viewportHeight clears stale maxHeight instead of emitting NaNpx.
    for (const badH of [0, -200, Number.NaN, Number.POSITIVE_INFINITY]) {
      pinDropdown(dd, trg(120, 6), 1440, 900);
      pinDropdown(dd, trg(120, 6), 1440, badH);
      assert.equal(dd.style.maxHeight, '', `badH=${badH}`);
      assert.equal(dd.style.left, '120px');
    }

    // Zero / negative / NaN / Infinity viewportWidth clamps safely without NaNpx or Infinitypx.
    for (const badW of [0, -320, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      pinDropdown(dd, trg(120, 6), badW, 600);
      assert.equal(dd.style.maxWidth, '0px', `badW=${badW}`);
      assert.equal(dd.style.left, '8px', `badW=${badW}`);
    }

    // Corrupt offsetWidth and trigger rect coordinates never emit NaNpx.
    dd.offsetWidth = Number.NaN;
    pinDropdown(dd, trg(Number.NaN, Number.NaN), 800, 600);
    assert.equal(dd.style.top, '34px');
    assert.equal(dd.style.left, '8px');
    assert.equal(dd.style.maxWidth, '784px');
    assert.equal(dd.style.maxHeight, '558px');

    dd.offsetWidth = -50;
    pinDropdown(dd, trg(900, 10), 400, 600);
    assert.equal(dd.style.left, '392px');

    // Omitted viewportHeight falls back to window.innerHeight only when finite & positive.
    const g = globalThis as Record<string, unknown>;
    const prevWin = g.window;
    try {
      g.window = { innerHeight: 700 };
      pinDropdown(dd, trg(10, 6), 800);
      assert.equal(dd.style.maxHeight, '652px');
      g.window = { innerHeight: 0 };
      pinDropdown(dd, trg(10, 6), 800);
      assert.equal(dd.style.maxHeight, '');
      g.window = { innerHeight: Number.NaN };
      pinDropdown(dd, trg(10, 6), 800);
      assert.equal(dd.style.maxHeight, '');
    } finally {
      g.window = prevWin;
    }
  });

  it('ignores non-finite wheel or scroll geometry in scrollSidewaysOnWheel', () => {
    let prevented = 0;
    const base = { scrollWidth: 1000, clientWidth: 500, scrollLeft: 10 };
    const wheel = { deltaX: 0, deltaY: Number.NaN, preventDefault: () => (prevented += 1) };
    scrollSidewaysOnWheel(base, wheel);
    assert.equal(base.scrollLeft, 10);
    assert.equal(prevented, 0);

    const badEl = { scrollWidth: Number.NaN, clientWidth: 500, scrollLeft: 10 };
    scrollSidewaysOnWheel(badEl, { deltaX: 0, deltaY: 100, preventDefault: () => (prevented += 1) });
    assert.equal(badEl.scrollLeft, 10);
    assert.equal(prevented, 0);
  });
});

describe('R8 Track 7 PR B — popoutWindow clamping & size-memory cleanup', () => {
  it('sanitizes zero, negative, NaN, and infinite area/opener/saved values in computePopoutRect', () => {
    const r = computePopoutRect('cloudy', { left: Number.NaN, top: -Infinity, width: -100, height: 0 });
    assert.deepEqual(r, { width: 0, height: 0, left: 0, top: 0 });

    const r2 = computePopoutRect(
      'cloudy',
      { left: 0, top: 0, width: 1920, height: 1040 } as Area,
      { left: Number.NaN, top: 0, width: -50, height: 800 },
      { w: -100, h: -200 },
    );
    assert.deepEqual(r2, { width: 1344, height: 832, left: 288, top: 104 });
  });

  it('popoutFeatures omits geometry on invalid screen dimensions and ignores array/prototype storage entries', () => {
    const dom = setupDom();
    try {
      Object.defineProperty(window, 'screen', {
        configurable: true,
        value: { availLeft: Number.NaN, availTop: 0, availWidth: 0, availHeight: 900 },
      });
      assert.equal(popoutFeatures('cloudy'), 'noopener,noreferrer');
      assert.equal(popoutFeatures('cloudy', true), '');

      Object.defineProperty(window, 'screen', {
        configurable: true,
        value: { availLeft: Number.NaN, availTop: Number.NaN, availWidth: 1600, availHeight: 900 },
      });
      Object.defineProperty(window, 'screenX', { configurable: true, value: Number.NaN });
      localStorage.setItem(POPOUT_SIZE_KEY, '[]');
      const feat = popoutFeatures('constructor');
      assert.match(feat, /width=1120,height=760,left=240,top=70/);
    } finally {
      dom.teardown();
    }
  });

  it('installPopoutSizeMemory returns an idempotent disposer that clears timers and skips invalid sizes', async () => {
    const dom = setupDom();
    const prevSetTimeout = globalThis.setTimeout;
    const prevClearTimeout = globalThis.clearTimeout;
    const timers = new Map<number, () => void>();
    const cleared: number[] = [];
    let nextId = 1;

    globalThis.setTimeout = ((fn: () => void) => {
      const id = nextId++;
      timers.set(id, fn);
      return id as unknown as ReturnType<typeof setTimeout>;
    }) as typeof setTimeout;
    globalThis.clearTimeout = ((id: unknown) => {
      if (typeof id === 'number') {
        cleared.push(id);
        timers.delete(id);
      }
    }) as typeof clearTimeout;

    let removeCalls = 0;
    const origRemove = window.removeEventListener.bind(window);
    window.removeEventListener = ((type: string, fn: EventListenerOrEventListenerObject, opts?: unknown) => {
      if (type === 'resize') removeCalls += 1;
      return origRemove(type, fn, opts as EventListenerOptions);
    }) as typeof window.removeEventListener;

    try {
      window.history.replaceState({}, '', `/?toolkit=vpfit&${POPOUT_MEMORY_PARAM}=1`);
      const dispose = installPopoutSizeMemory();

      // Zero/negative/NaN outer dimensions must not be persisted.
      Object.defineProperty(window, 'outerWidth', { configurable: true, value: 0 });
      Object.defineProperty(window, 'outerHeight', { configurable: true, value: 700 });
      window.dispatchEvent(new Event('resize'));
      assert.equal(timers.size, 1);
      const firstTimer = Array.from(timers.values())[0];
      timers.clear();
      firstTimer();
      assert.equal(localStorage.getItem(POPOUT_SIZE_KEY), null);

      // Valid resize schedules a save, then dispose cancels it and removes the listener.
      Object.defineProperty(window, 'outerWidth', { configurable: true, value: 1200 });
      Object.defineProperty(window, 'outerHeight', { configurable: true, value: 820 });
      window.dispatchEvent(new Event('resize'));
      assert.equal(timers.size, 1);
      const pendingId = Array.from(timers.keys())[0];
      dispose();
      dispose(); // idempotent
      assert.equal(timers.size, 0);
      assert.deepEqual(cleared, [pendingId]);
      assert.equal(removeCalls, 1);
    } finally {
      window.removeEventListener = origRemove;
      globalThis.setTimeout = prevSetTimeout;
      globalThis.clearTimeout = prevClearTimeout;
      dom.teardown();
    }
  });
});

describe('R8 Track 7 PR B — autoUpdate place() clamping & windowDndController Infinity guard', () => {
  it('clamps autoUpdate popover placement against NaN/zero/negative viewport and rect bounds and cleans up resize listener', async () => {
    const dom = setupDom({ width: 0 });
    const origRemove = window.removeEventListener.bind(window);
    let resizeRemoved = 0;
    window.removeEventListener = ((type: string, fn: EventListenerOrEventListenerObject, opts?: unknown) => {
      if (type === 'resize') resizeRemoved += 1;
      return origRemove(type, fn, opts as EventListenerOptions);
    }) as typeof window.removeEventListener;

    try {
      const pill = document.createElement('button');
      const label = document.createElement('span');
      label.setAttribute('data-slot', 'update-label');
      pill.append(label);
      pill.getBoundingClientRect = () => rect({ bottom: Number.NaN, right: Number.NaN });
      document.body.append(pill);

      const deps: UpdateDeps = {
        check: async () => ({ offer: null, verified: true }),
        download: async () => {},
        install: async () => {},
        isSkipped: () => false,
        skip: () => {},
        currentVersion: '0.9.4',
      };
      const ctl = createUpdateController(pill, deps, document.body);
      await ctl.check(true);
      const pop = document.body.querySelector<HTMLElement>('.cgs-update-pop')!;
      assert.ok(pop);
      assert.equal(pop.style.top, '8px');
      assert.equal(pop.style.right, '8px');

      Object.defineProperty(window, 'innerWidth', { configurable: true, value: Number.NaN });
      pill.getBoundingClientRect = () => rect({ bottom: 40, right: 900 });
      window.dispatchEvent(new Event('resize'));
      assert.equal(pop.style.top, '46px');
      assert.equal(pop.style.right, '8px');

      ctl.dispose();
      assert.equal(resizeRemoved, 1);
    } finally {
      window.removeEventListener = origRemove;
      dom.teardown();
    }
  });

  it('windowDndController rejects Infinity/NaN/zero/negative viewport bounds during dragleave', () => {
    const ev = { relatedTarget: null, clientX: 100, clientY: 100 };
    assert.equal(shouldResetOverlayOnDragLeave(ev, 1, true, { innerWidth: Number.POSITIVE_INFINITY, innerHeight: 800 }), 'reset');
    assert.equal(shouldResetOverlayOnDragLeave(ev, 1, true, { innerWidth: Number.NaN, innerHeight: 800 }), 'reset');
    assert.equal(shouldResetOverlayOnDragLeave(ev, 1, true, { innerWidth: 0, innerHeight: 800 }), 'reset');
    assert.equal(shouldResetOverlayOnDragLeave({ relatedTarget: null, clientX: Number.POSITIVE_INFINITY, clientY: 100 }, 1, true, { innerWidth: 1200, innerHeight: 800 }), 'reset');
    assert.equal(shouldResetOverlayOnDragLeave(ev, 1, true, { innerWidth: 1200, innerHeight: 800 }), 'keep-iframe');
  });
});

describe('R8 Track 7 PR B — matchMedia fallbacks & legacy listener cleanup', () => {
  it('isNarrowViewport returns false when matchMedia returns null or throws', () => {
    const g = globalThis as Record<string, unknown>;
    const prev = g.window;
    try {
      g.window = { matchMedia: () => null };
      assert.equal(isNarrowViewport(), false);
      g.window = {
        matchMedia: () => {
          throw new Error('blocked');
        },
      };
      assert.equal(isNarrowViewport(), false);
      g.window = { matchMedia: () => ({ matches: true }) };
      assert.equal(isNarrowViewport(), true);
    } finally {
      g.window = prev;
    }
  });

  it('comparison blink mode survives null/throwing matchMedia and clears its interval', () => {
    const g = globalThis as Record<string, unknown>;
    const prev = g.window;
    let cleared = 0;
    const ref: PinnedComparisonRef = {
      id: 'ref-1',
      label: 'Ref',
      suite: 'TNG50',
      scale: 'CGM',
      bKpc: 30,
      catalog: [],
      spectrum: null,
      pinnedAt: 1,
    };
    try {
      g.window = {
        matchMedia: () => {
          throw new Error('matchMedia unavailable');
        },
        setInterval: () => 42,
        clearInterval: () => {
          cleared += 1;
        },
      };
      setPinnedRef(ref);
      assert.doesNotThrow(() => setCompareMode('blink'));
      clearPinnedRef();
      assert.equal(cleared, 1);

      g.window = {
        matchMedia: () => null,
        setInterval: () => 43,
        clearInterval: () => {
          cleared += 1;
        },
      };
      setPinnedRef(ref);
      assert.doesNotThrow(() => setCompareMode('blink'));
      clearPinnedRef();
      assert.equal(cleared, 2);
    } finally {
      clearPinnedRef();
      g.window = prev;
    }
  });

  it('SettingsStore falls back to legacy addListener/removeListener and cleans up cleanly even on throw', () => {
    const dom = setupDom();
    let legacyListener: (() => void) | null = null;
    let removeCalled = 0;
    const origMatchMedia = window.matchMedia;
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: () => ({
        matches: false,
        media: '(prefers-color-scheme: light)',
        addListener(fn: () => void) {
          legacyListener = fn;
        },
        removeListener(fn: () => void) {
          assert.equal(fn, legacyListener);
          removeCalled += 1;
          throw new Error('removeListener boom');
        },
      }),
    });

    try {
      const store = new SettingsStore();
      assert.ok(legacyListener, 'expected legacy addListener subscription');
      assert.doesNotThrow(() => store.dispose());
      assert.equal(removeCalled, 1);
      assert.doesNotThrow(() => store.dispose());
      assert.equal(removeCalled, 1, 'dispose must not unsubscribe twice');
    } finally {
      Object.defineProperty(window, 'matchMedia', { configurable: true, value: origMatchMedia });
      dom.teardown();
    }
  });
});
