import assert from 'node:assert/strict';
import { describe, it } from 'node:test';


import { setupDom } from '../../test/domHarness';
import {
  POPOUT_MEMORY_PARAM,
  readWindowGroup,
  WINDOW_GROUP,
  POPOUT_SIZE_KEY,
  computePopoutRect,
  installPopoutSizeMemory,
  openPopoutWindow,
  popoutFeatures,
  popoutKind,
  popoutShare,
  type Area,
} from '../popoutWindow';

const pick = (r: object, want: Record<string, number>) =>
  Object.fromEntries(Object.keys(want).map((k) => [k, (r as Record<string, number>)[k]]));
const area = (width: number, height: number, left = 0, top = 0): Area => ({ left, top, width, height });

describe('popout size policy', () => {
  it('scales with the monitor', () => {
    const r = computePopoutRect('cloudy', area(1920, 1040));
    assert.deepEqual([r.width, r.height], [1344, 832]);
    const k = computePopoutRect('cloudy', area(3840, 2100));
    assert.deepEqual([k.width, k.height], [2688, 1680]);
  });
  it('small laptops get the floor, then the work area', () => {
    const a = computePopoutRect('cloudy', area(1440, 860));
    assert.deepEqual([a.width, a.height], [1100, 760]);
    const b = computePopoutRect('cloudy', area(1280, 680));
    assert.deepEqual([b.width, b.height, b.left, b.top], [1100, 680, 90, 0]);
  });
  it('wide labs are wider than the default', () => {
    assert.ok(computePopoutRect('vpfit', area(1920, 1040)).width > computePopoutRect('cloudy', area(1920, 1040)).width);
    assert.equal(popoutShare('spectra').w, 0.85);
  });
  it('ultra-wide keeps a sane aspect and centres', () => {
    const r = computePopoutRect('cloudy', area(5120, 1400));
    assert.deepEqual([r.width, r.height, r.left], [3584, 1120, 768]);
  });
  it('second monitor: stays on the opener monitor, centred over the opener', () => {
    const m2 = area(2560, 1400, 1920, 0);
    const r = computePopoutRect('cloudy', m2, { left: 4000, top: 100, width: 1200, height: 800 });
    assert.ok(r.left >= 1920);
    assert.ok(r.left + r.width <= 4480);
  });
  it('a remembered size wins, within the floor and the work area', () => {
    const a = area(1920, 1040);
    assert.deepEqual(pick(computePopoutRect('cloudy', a, undefined, { w: 900, h: 600 }), { width: 900, height: 600 }), { width: 900, height: 600 });
    assert.deepEqual(pick(computePopoutRect('cloudy', a, undefined, { w: 300, h: 200 }), { width: 720, height: 520 }), { width: 720, height: 520 });
    assert.deepEqual(pick(computePopoutRect('cloudy', a, undefined, { w: 9000, h: 9000 }), { width: 1920, height: 1040 }), { width: 1920, height: 1040 });
    // saved on a larger monitor, now on a laptop: left/top stay on screen
    const r = computePopoutRect('cloudy', area(1280, 680), undefined, { w: 2500, h: 1300 });
    assert.ok(r.left >= 0);
    assert.ok(r.left + r.width <= 1280);
  });
  it('ignores non-finite saved sizes', () => {
    assert.equal(computePopoutRect('cloudy', area(1920, 1040), undefined, { w: NaN, h: 5 }).width, 1344);
  });
  it('derives the kind from the url', () => {
    assert.equal(popoutKind('http://x/?toolkit=Vpfit&popout=1'), 'vpfit');
    assert.equal(popoutKind('http://x/?workspace=spectra'), 'spectra');
    assert.equal(popoutKind('http://x/docs/?desktop=1'), 'docs');
    assert.equal(popoutKind('http://x/'), 'default');
  });
  it('keeps the window handle only when asked', () => {
    assert.ok(popoutFeatures('cloudy').includes('noopener'));
    assert.ok(!popoutFeatures('cloudy', true).includes('noopener'));
  });
  it('handles whitespace-only params, non-string urls, null areas, and negative monitor offsets', () => {
    assert.equal(popoutKind('http://x/?toolkit=%20%20&workspace=spectra'), 'spectra');
    assert.equal(popoutKind('http://x/?toolkit=%20%20'), 'default');
    assert.equal(popoutKind(null as unknown as string), 'default');
    assert.deepEqual(computePopoutRect('cloudy', null as unknown as Area), {
      width: 0,
      height: 0,
      left: 0,
      top: 0,
    });
    const leftMonitor = computePopoutRect('cloudy', area(1920, 1080, -1920, -100), undefined, {
      w: 900,
      h: 600,
    });
    assert.ok(leftMonitor.left >= -1920 && leftMonitor.left + leftMonitor.width <= 0);
    assert.ok(leftMonitor.top >= -100 && leftMonitor.top + leftMonitor.height <= 980);

    const fractionalArea = computePopoutRect('cloudy', area(100.6, 80.8));
    assert.ok(fractionalArea.width <= 100.6);
    assert.ok(fractionalArea.height <= 80.8);
    assert.equal(fractionalArea.width, 100);
    assert.equal(fractionalArea.height, 80);
  });
});

describe('window group: which window a pop-out follows', () => {
  const at = (url: string, stored: string | null, navType: string) => {
    const dom = setupDom({ url });
    const entries = performance.getEntriesByType;
    performance.getEntriesByType = (() => [{ type: navType }]) as unknown as typeof entries;
    if (stored) window.sessionStorage.setItem('cgs.window-group', stored);
    try {
      return { group: readWindowGroup(), search: window.location.search, saved: window.sessionStorage.getItem('cgs.window-group') };
    } finally {
      performance.getEntriesByType = entries;
      dom.teardown();
    }
  };

  it('a pop-out takes its parent from the address, which then no longer carries it', () => {
    const r = at('http://localhost:5173/?popout=1&group=cgs-tab-parent', null, 'navigate');
    assert.deepEqual(r, { group: 'cgs-tab-parent', search: '?popout=1', saved: 'cgs-tab-parent' });
  });

  it('a reload keeps the group, so open pop-outs still follow; a duplicated tab starts its own', () => {
    assert.equal(at('http://localhost:5173/', 'cgs-tab-mine', 'reload').group, 'cgs-tab-mine');
    const copy = at('http://localhost:5173/', 'cgs-tab-mine', 'navigate');
    assert.notEqual(copy.group, 'cgs-tab-mine');
    assert.equal(copy.saved, copy.group);
    assert.match(at('http://localhost:5173/?group=%3Cb%3E', null, 'navigate').group, /^cgs-tab-[a-z0-9-]+$/);
  });
});

describe('openPopoutWindow security & popup-blocked handling', () => {
  it('allows same-origin and relative urls with pw=1 and handles blocked/null/throwing window.open', () => {
    const dom = setupDom({ url: 'http://localhost:5173/?workspace=cgm' });
    const calls: Array<[string | URL | undefined, string | undefined, string | undefined]> = [];
    const origOpen = window.open;
    try {
      const fakePopup = { opener: window as unknown } as Window;
      window.open = ((url?: string | URL, target?: string, features?: string) => {
        calls.push([url, target, features]);
        return fakePopup;
      }) as typeof window.open;

      const win = openPopoutWindow('/?toolkit=cloudy');
      assert.equal(win, fakePopup);
      assert.equal(fakePopup.opener, null);
      assert.equal(calls.length, 1);
      assert.equal(calls[0][0], `http://localhost:5173/?toolkit=cloudy&pw=1&group=${WINDOW_GROUP}`);
      assert.equal(calls[0][1], '_blank');
      assert.ok(String(calls[0][2]).includes('noopener,noreferrer'));

      // keepHandle preserves opener for caller to handle per contract
      const handlePopup = { opener: window as unknown } as Window;
      window.open = (() => handlePopup) as typeof window.open;
      assert.equal(openPopoutWindow('http://localhost:5173/?toolkit=vpfit', true), handlePopup);
      assert.equal(handlePopup.opener, window);

      // Blocked popup (null) and undefined return yield null; thrown errors propagate for workspaceRouter WebView2 handling.
      window.open = (() => null) as typeof window.open;
      assert.equal(openPopoutWindow('/?toolkit=cloudy'), null);
      window.open = (() => undefined as unknown as Window) as typeof window.open;
      assert.equal(openPopoutWindow('/?toolkit=cloudy'), null);
      window.open = (() => {
        throw new Error('blocked');
      }) as typeof window.open;
      assert.throws(() => openPopoutWindow('/?toolkit=cloudy'), /blocked/);
    } finally {
      window.open = origOpen;
      dom.teardown();
    }
  });

  it('blocks unsafe schemes, credentials, empty/non-string urls, and cross-origin targets', () => {
    const dom = setupDom({ url: 'http://localhost:5173/' });
    let opened = 0;
    const origOpen = window.open;
    window.open = (() => {
      opened += 1;
      return {} as Window;
    }) as typeof window.open;
    try {
      for (const bad of [
        '',
        '   ',
        null as unknown as string,
        'javascript:alert(1)',
        'data:text/html,<script>alert(1)</script>',
        'vbscript:msgbox(1)',
        'https://user:pass@localhost:5173/?toolkit=cloudy',
        'https://evil.example/?toolkit=cloudy',
        '//evil.example/?toolkit=cloudy',
        'http://127.0.0.1:5173/?toolkit=cloudy',
      ]) {
        assert.equal(openPopoutWindow(bad), null, `expected null for ${String(bad)}`);
        assert.equal(openPopoutWindow(bad, true), null, `expected null (keepHandle) for ${String(bad)}`);
      }
      assert.equal(opened, 0);
    } finally {
      window.open = origOpen;
      dom.teardown();
    }
  });

  it('enforces same-authority checks for tauri:// and allows http(s) when window.location is about:blank', () => {
    const g = globalThis as Record<string, unknown>;
    const prevWin = g.window;
    const calls: string[] = [];
    try {
      g.window = {
        location: { href: 'tauri://localhost/index.html' },
        screen: { availWidth: 1600, availHeight: 900, availLeft: 0, availTop: 0 },
        open: (url: string) => {
          calls.push(url);
          return null;
        },
      };
      openPopoutWindow('tauri://localhost/?toolkit=cloudy');
      openPopoutWindow('/?toolkit=vpfit');
      openPopoutWindow('https://evil.example/?toolkit=cloudy');
      assert.deepEqual(calls, [
        `tauri://localhost/?toolkit=cloudy&pw=1&group=${WINDOW_GROUP}`,
        `tauri://localhost/?toolkit=vpfit&pw=1&group=${WINDOW_GROUP}`,
      ]);

      calls.length = 0;
      g.window = {
        location: { href: 'about:blank' },
        open: (url: string) => {
          calls.push(url);
          return null;
        },
      };
      openPopoutWindow('http://localhost:5173/?toolkit=cloudy');
      openPopoutWindow('javascript:alert(1)');
      assert.deepEqual(calls, [`http://localhost:5173/?toolkit=cloudy&pw=1&group=${WINDOW_GROUP}`]);
    } finally {
      g.window = prevWin;
    }
  });

  it('fails closed without calling window.open when window.location throws or is empty/unparseable/unsafe', () => {
    const g = globalThis as Record<string, unknown>;
    const prevWin = g.window;
    let opened = 0;
    const fakeOpen = () => {
      opened += 1;
      return {} as Window;
    };
    try {
      const badWindows: Array<Record<string, unknown>> = [
        {
          get location() {
            throw new Error('location blocked');
          },
          open: fakeOpen,
        },
        {
          location: {
            get href() {
              throw new Error('href blocked');
            },
          },
          open: fakeOpen,
        },
        { location: undefined, open: fakeOpen },
        { location: { href: '' }, open: fakeOpen },
        { location: { href: '   ' }, open: fakeOpen },
        { location: { href: '://not-a-url' }, open: fakeOpen },
        { location: { href: 'data:text/html,hi' }, open: fakeOpen },
        { location: { href: 'file:///tmp/index.html' }, open: fakeOpen },
      ];
      for (const win of badWindows) {
        g.window = win;
        assert.equal(openPopoutWindow('https://evil.example/?toolkit=cloudy'), null);
        assert.equal(openPopoutWindow('/?toolkit=cloudy'), null);
        assert.equal(openPopoutWindow('https://evil.example/?toolkit=cloudy', true), null);
      }
      assert.equal(opened, 0);
    } finally {
      g.window = prevWin;
    }
  });

  it('survives throwing screen/opener getters and sanitizes prototype-polluting storage entries', () => {
    const dom = setupDom();
    try {
      Object.defineProperty(window, 'screen', {
        configurable: true,
        get() {
          throw new Error('screen blocked');
        },
      });
      assert.equal(popoutFeatures('cloudy'), 'noopener,noreferrer');
      assert.equal(popoutFeatures('cloudy', true), '');

      Object.defineProperty(window, 'screen', {
        configurable: true,
        value: { availLeft: 0, availTop: 0, availWidth: 1600, availHeight: 900 },
      });
      Object.defineProperty(window, 'screenX', {
        configurable: true,
        get() {
          throw new Error('screenX blocked');
        },
      });
      localStorage.setItem(
        POPOUT_SIZE_KEY,
        '{"__proto__":{"w":999,"h":999},"cloudy":{"w":"bad","h":600},"vpfit":{"w":1000,"h":700}}',
      );
      assert.match(popoutFeatures('vpfit'), /width=1000,height=700/);
      assert.match(popoutFeatures('cloudy'), /width=1120,height=760/);
    } finally {
      dom.teardown();
    }
  });
});

describe('installPopoutSizeMemory unload cleanup & closed window guards', () => {
  it('cleans up resize/pagehide/beforeunload listeners and pending timers on pagehide, beforeunload, and closed window', () => {
    for (const triggerEvent of ['pagehide', 'beforeunload'] as const) {
      const dom = setupDom({ url: `http://localhost:5173/?toolkit=vpfit&${POPOUT_MEMORY_PARAM}=1` });
      const prevSet = globalThis.setTimeout;
      const prevClear = globalThis.clearTimeout;
      const timers = new Map<number, () => void>();
      let nextId = 1;
      globalThis.setTimeout = ((fn: () => void) => {
        const id = nextId++;
        timers.set(id, fn);
        return id as unknown as ReturnType<typeof setTimeout>;
      }) as typeof setTimeout;
      globalThis.clearTimeout = ((id: unknown) => {
        if (typeof id === 'number') timers.delete(id);
      }) as typeof clearTimeout;

      const removed: string[] = [];
      const origRemove = window.removeEventListener.bind(window);
      window.removeEventListener = ((type: string, fn: EventListenerOrEventListenerObject, opts?: unknown) => {
        removed.push(type);
        return origRemove(type, fn, opts as EventListenerOptions);
      }) as typeof window.removeEventListener;

      try {
        installPopoutSizeMemory();
        Object.defineProperty(window, 'outerWidth', { configurable: true, value: 1200 });
        Object.defineProperty(window, 'outerHeight', { configurable: true, value: 820 });
        window.dispatchEvent(new Event('resize'));
        assert.equal(timers.size, 1);

        window.dispatchEvent(new Event(triggerEvent));
        assert.equal(timers.size, 0, `${triggerEvent} must cancel pending timer`);
        assert.deepEqual(removed.sort(), ['beforeunload', 'pagehide', 'resize']);
        assert.equal(localStorage.getItem(POPOUT_SIZE_KEY), null);
      } finally {
        window.removeEventListener = origRemove;
        globalThis.setTimeout = prevSet;
        globalThis.clearTimeout = prevClear;
        dom.teardown();
      }
    }
  });

  it('persists valid sizes and stops immediately if window.closed becomes true or key is forbidden', () => {
    const dom = setupDom({ url: `http://localhost:5173/?toolkit=vpfit&${POPOUT_MEMORY_PARAM}=1` });
    const prevSet = globalThis.setTimeout;
    const prevClear = globalThis.clearTimeout;
    const timers: Array<() => void> = [];
    globalThis.setTimeout = ((fn: () => void) => {
      timers.push(fn);
      return timers.length as unknown as ReturnType<typeof setTimeout>;
    }) as typeof setTimeout;
    globalThis.clearTimeout = (() => {}) as typeof clearTimeout;

    try {
      localStorage.setItem(POPOUT_SIZE_KEY, '{"cloudy":{"w":950,"h":650},"bad":{"w":-1,"h":5}}');
      const dispose = installPopoutSizeMemory();
      Object.defineProperty(window, 'outerWidth', { configurable: true, value: 1280 });
      Object.defineProperty(window, 'outerHeight', { configurable: true, value: 840 });
      window.dispatchEvent(new Event('resize'));
      timers.shift()?.();
      assert.deepEqual(JSON.parse(localStorage.getItem(POPOUT_SIZE_KEY) ?? '{}'), {
        cloudy: { w: 950, h: 650 },
        vpfit: { w: 1280, h: 840 },
      });

      Object.defineProperty(window, 'closed', { configurable: true, value: true });
      window.dispatchEvent(new Event('resize'));
      assert.equal(timers.length, 0);
      dispose();

      // Forbidden key is never saved even when window is open.
      window.history.replaceState({}, '', `/?toolkit=constructor&${POPOUT_MEMORY_PARAM}=1`);
      Object.defineProperty(window, 'closed', { configurable: true, value: false });
      const dispose2 = installPopoutSizeMemory();
      window.dispatchEvent(new Event('resize'));
      timers.shift()?.();
      const parsed = JSON.parse(localStorage.getItem(POPOUT_SIZE_KEY) ?? '{}') as Record<string, unknown>;
      assert.equal(Object.prototype.hasOwnProperty.call(parsed, 'constructor'), false);
      dispose2();
    } finally {
      globalThis.setTimeout = prevSet;
      globalThis.clearTimeout = prevClear;
      dom.teardown();
    }
  });
});
