import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { setupDom } from '../../test/domHarness';
import {
  RAIL_DEFAULT,
  RAIL_MAX,
  RAIL_MIN,
  RAIL_WIDTH_KEY,
  clampRailWidth,
  installRailResize,
  readRailWidth,
} from '../railResize';

function mount(opts?: { width?: number; stored?: string }) {
  const dom = setupDom({ width: opts?.width ?? 1440 });
  if (opts?.stored !== undefined) localStorage.setItem(RAIL_WIDTH_KEY, opts.stored);
  const rail = document.createElement('aside');
  rail.className = 'scale-rail';
  document.body.append(rail);
  rail.getBoundingClientRect = () => ({ left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0, toJSON() {} });
  const dispose = installRailResize(rail);
  const handle = rail.querySelector<HTMLElement>('.rail-resize-handle')!;
  const width = () => rail.style.getPropertyValue('--cgs-rail-w');
  const ptr = (type: string, clientX = 0) => handle.dispatchEvent(new PointerEvent(type, { clientX, button: 0, bubbles: true, pointerId: 1 }));
  const key = (k: string, shiftKey = false) => handle.dispatchEvent(new KeyboardEvent('keydown', { key: k, shiftKey, bubbles: true }));
  return { dom, rail, handle, width, ptr, key, dispose, done: () => { dispose(); dom.teardown(); } };
}

describe('railResize', () => {
  it('clamps to 220..480 and leaves 520 px for the workspace', () => {
    assert.equal(clampRailWidth(10, 1440), RAIL_MIN);
    assert.equal(clampRailWidth(9999, 1440), RAIL_MAX);
    assert.equal(clampRailWidth(9999, 900), 380);
    assert.equal(clampRailWidth(Number.NaN, 1440), RAIL_DEFAULT);
  });

  it('starts at the default and at a saved width, and ignores corrupt saved values', () => {
    for (const [stored, want] of [[undefined, ''], ['350', '350px'], ['abc', ''], ['-4', ''], ['99999', '480px'], ['3', '220px']] as const) {
      const m = mount({ stored });
      assert.equal(m.width(), want, `stored=${stored}`);
      m.done();
    }
  });

  it('drag follows the pointer, clamps past both limits, and saves once on release', () => {
    const m = mount();
    const writes: string[] = [];
    const real = localStorage;
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: (k: string) => real.getItem(k),
        removeItem: (k: string) => real.removeItem(k),
        setItem: (k: string, v: string) => { if (k === RAIL_WIDTH_KEY) writes.push(v); real.setItem(k, v); },
      },
    });
    m.ptr('pointerdown', 296);
    assert.ok(m.rail.classList.contains('is-resizing'));
    assert.ok(document.body.classList.contains('rail-resizing'));
    m.ptr('pointermove', 350);
    assert.equal(m.width(), '350px');
    m.ptr('pointermove', 5000);
    assert.equal(m.width(), '480px');
    m.ptr('pointermove', -300);
    assert.equal(m.width(), '220px');
    assert.equal(writes.length, 0, 'nothing is written while dragging');
    m.ptr('pointermove', 400);
    m.ptr('pointerup', 400);
    assert.deepEqual(writes, ['400']);
    assert.ok(!m.rail.classList.contains('is-resizing'));
    assert.ok(!document.body.classList.contains('rail-resizing'));
    m.ptr('pointermove', 250); // a move after release does nothing
    assert.equal(m.width(), '400px');
    m.done();
  });

  it('a lost pointer capture or cancel ends the drag too', () => {
    const m = mount();
    m.ptr('pointerdown', 296);
    m.handle.dispatchEvent(new Event('lostpointercapture'));
    assert.ok(!document.body.classList.contains('rail-resizing'));
    m.ptr('pointerdown', 296);
    m.ptr('pointercancel');
    assert.ok(!m.rail.classList.contains('is-resizing'));
    m.done();
  });

  it('keyboard: arrows 16, shift 48, Home, End, Enter and double click reset', () => {
    const m = mount();
    m.key('ArrowRight');
    assert.equal(m.width(), '312px');
    m.key('ArrowLeft', true);
    assert.equal(m.width(), '264px');
    m.key('Home');
    assert.equal(m.width(), '220px');
    m.key('ArrowLeft');
    assert.equal(m.width(), '220px');
    m.key('End');
    assert.equal(m.width(), '480px');
    assert.equal(m.handle.getAttribute('aria-valuenow'), '480');
    assert.equal(localStorage.getItem(RAIL_WIDTH_KEY), '480');
    m.key('Enter');
    assert.equal(m.width(), '', 'back to the stylesheet default');
    assert.equal(localStorage.getItem(RAIL_WIDTH_KEY), null);
    m.key('End');
    m.handle.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    assert.equal(m.width(), '');
    m.done();
  });

  it('a laptop-width rail (238 px from the stylesheet) is not forced to 296 px until the user moves it', () => {
    const m = mount({ width: 1100 });
    assert.equal(m.width(), '');
    m.rail.getBoundingClientRect = () => ({ left: 0, top: 0, right: 238, bottom: 0, width: 238, height: 0, x: 0, y: 0, toJSON() {} });
    m.key('ArrowRight');
    assert.equal(m.width(), '254px');
    m.done();
  });

  it('is disabled below 900 px and a window resize re-clamps the width', () => {
    const narrow = mount({ width: 800, stored: '400' });
    assert.equal(narrow.width(), '');
    assert.equal(narrow.handle.hidden, true);
    narrow.done();

    const m = mount({ stored: '480' });
    assert.equal(m.width(), '480px');
    (window as unknown as { innerWidth: number }).innerWidth = 950;
    window.dispatchEvent(new Event('resize'));
    assert.equal(m.width(), '430px', 'max is viewport - 520');
    assert.equal(localStorage.getItem(RAIL_WIDTH_KEY), '480', 'the saved choice is not overwritten by a small window');
    (window as unknown as { innerWidth: number }).innerWidth = 1440;
    window.dispatchEvent(new Event('resize'));
    assert.equal(m.width(), '480px');
    m.done();
  });

  it('does not start a drag while the rail is collapsed, and survives blocked storage', () => {
    const m = mount();
    m.rail.classList.add('collapsed');
    m.ptr('pointerdown', 296);
    assert.ok(!m.rail.classList.contains('is-resizing'));
    m.rail.classList.remove('collapsed');
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, get() { throw new Error('blocked'); } });
    assert.doesNotThrow(() => m.key('ArrowRight'));
    assert.equal(m.width(), '312px');
    m.done();
  });

  it('readRailWidth ignores non-finite, whitespace, zero, and negative stored values', () => {
    const dom = setupDom({ width: 1440 });
    try {
      for (const bad of ['Infinity', '-Infinity', 'NaN', '   ', '0', '-12', 'abc']) {
        localStorage.setItem(RAIL_WIDTH_KEY, bad);
        assert.equal(readRailWidth(), null, `bad=${JSON.stringify(bad)}`);
      }
      localStorage.setItem(RAIL_WIDTH_KEY, '333');
      assert.equal(readRailWidth(), 333);
    } finally {
      dom.teardown();
    }
  });

  it('installRailResize safely no-ops for null rail targets', () => {
    const dispose = installRailResize(null as unknown as HTMLElement);
    assert.doesNotThrow(() => dispose());
  });

  it('ends drag cleanly on window blur, hidden visibilitychange, and Escape without leaking drag listeners', () => {
    const dom = setupDom({ width: 1440 });
    const winAdded = new Map<string, number>();
    const docAdded = new Map<string, number>();
    const origWinAdd = window.addEventListener.bind(window);
    const origWinRem = window.removeEventListener.bind(window);
    const origDocAdd = document.addEventListener.bind(document);
    const origDocRem = document.removeEventListener.bind(document);
    window.addEventListener = ((t: string, fn: EventListenerOrEventListenerObject, o?: unknown) => {
      winAdded.set(t, (winAdded.get(t) ?? 0) + 1);
      return origWinAdd(t, fn, o as AddEventListenerOptions);
    }) as typeof window.addEventListener;
    window.removeEventListener = ((t: string, fn: EventListenerOrEventListenerObject, o?: unknown) => {
      winAdded.set(t, (winAdded.get(t) ?? 0) - 1);
      return origWinRem(t, fn, o as AddEventListenerOptions);
    }) as typeof window.removeEventListener;
    document.addEventListener = ((t: string, fn: EventListenerOrEventListenerObject, o?: unknown) => {
      docAdded.set(t, (docAdded.get(t) ?? 0) + 1);
      return origDocAdd(t, fn, o as AddEventListenerOptions);
    }) as typeof document.addEventListener;
    document.removeEventListener = ((t: string, fn: EventListenerOrEventListenerObject, o?: unknown) => {
      docAdded.set(t, (docAdded.get(t) ?? 0) - 1);
      return origDocRem(t, fn, o as AddEventListenerOptions);
    }) as typeof document.removeEventListener;

    try {
      const rail = document.createElement('aside');
      rail.className = 'scale-rail';
      document.body.append(rail);
      rail.getBoundingClientRect = () => ({ left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0, toJSON() {} });
      const dispose = installRailResize(rail);
      const handle = rail.querySelector<HTMLElement>('.rail-resize-handle')!;
      const ptr = (type: string, clientX = 0) =>
        handle.dispatchEvent(new PointerEvent(type, { clientX, button: 0, bubbles: true, pointerId: 1 }));

      // 1. blur ends drag
      ptr('pointerdown', 296);
      assert.ok(rail.classList.contains('is-resizing'));
      assert.ok(document.body.classList.contains('rail-resizing'));
      window.dispatchEvent(new Event('blur'));
      assert.ok(!rail.classList.contains('is-resizing'));
      assert.ok(!document.body.classList.contains('rail-resizing'));

      // 2. visibilitychange when hidden ends drag (visible does not)
      ptr('pointerdown', 296);
      Object.defineProperty(document, 'hidden', { configurable: true, value: false });
      document.dispatchEvent(new Event('visibilitychange'));
      assert.ok(rail.classList.contains('is-resizing'));
      Object.defineProperty(document, 'hidden', { configurable: true, value: true });
      document.dispatchEvent(new Event('visibilitychange'));
      assert.ok(!rail.classList.contains('is-resizing'));
      assert.ok(!document.body.classList.contains('rail-resizing'));

      // 3. Escape ends drag
      ptr('pointerdown', 296);
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      assert.ok(!rail.classList.contains('is-resizing'));
      assert.ok(!document.body.classList.contains('rail-resizing'));

      // 4. Only the persistent window resize listener remains after drag ends
      for (const [ev, count] of winAdded.entries()) {
        assert.equal(count, ev === 'resize' ? 1 : 0, `unexpected window listener count for ${ev}`);
      }
      for (const [ev, count] of docAdded.entries()) {
        assert.equal(count, 0, `leaked document listener for ${ev}`);
      }

      // 5. dispose mid-drag releases active pointer capture and clears classes + all listeners
      const released: number[] = [];
      handle.setPointerCapture = () => {};
      handle.releasePointerCapture = (id: number) => {
        released.push(id);
      };
      ptr('pointerdown', 296);
      dispose();
      assert.deepEqual(released, [1]);
      assert.ok(!rail.classList.contains('is-resizing'));
      assert.ok(!document.body.classList.contains('rail-resizing'));
      for (const [ev, count] of winAdded.entries()) {
        assert.equal(count, 0, `leaked window listener after mid-drag dispose for ${ev}`);
      }
      for (const [ev, count] of docAdded.entries()) {
        assert.equal(count, 0, `leaked document listener after mid-drag dispose for ${ev}`);
      }
    } finally {
      window.addEventListener = origWinAdd;
      window.removeEventListener = origWinRem;
      document.addEventListener = origDocAdd;
      document.removeEventListener = origDocRem;
      dom.teardown();
    }
  });

  it('falls back to window pointermove/pointerup when setPointerCapture throws and ignores secondary pointers and non-finite coords', () => {
    const m = mount();
    m.handle.setPointerCapture = () => {
      throw new Error('not capturable');
    };
    m.handle.dispatchEvent(new PointerEvent('pointerdown', { clientX: 296, button: 0, bubbles: true, pointerId: 1 }));
    // Secondary pointer events must be ignored
    m.handle.dispatchEvent(new PointerEvent('pointerdown', { clientX: 420, button: 0, bubbles: true, pointerId: 2 }));
    window.dispatchEvent(new PointerEvent('pointermove', { clientX: 450, bubbles: true, pointerId: 2 }));
    window.dispatchEvent(new PointerEvent('pointerup', { clientX: 450, bubbles: true, pointerId: 2 }));
    assert.ok(m.rail.classList.contains('is-resizing'));
    assert.equal(m.width(), '');

    // Matching pointer move on window works even without capture
    window.dispatchEvent(new PointerEvent('pointermove', { clientX: 360, bubbles: true, pointerId: 1 }));
    assert.equal(m.width(), '360px');

    // Non-finite clientX and rect.left are ignored (do not snap to RAIL_DEFAULT)
    window.dispatchEvent(new PointerEvent('pointermove', { clientX: Number.NaN, bubbles: true, pointerId: 1 }));
    window.dispatchEvent(new PointerEvent('pointermove', { clientX: Number.POSITIVE_INFINITY, bubbles: true, pointerId: 1 }));
    assert.equal(m.width(), '360px');
    m.rail.getBoundingClientRect = () => ({ left: Number.NaN, top: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0, toJSON() {} });
    window.dispatchEvent(new PointerEvent('pointermove', { clientX: 400, bubbles: true, pointerId: 1 }));
    assert.equal(m.width(), '360px');

    // Matching pointerup on window ends drag cleanly
    window.dispatchEvent(new PointerEvent('pointerup', { clientX: 360, bubbles: true, pointerId: 1 }));
    assert.ok(!m.rail.classList.contains('is-resizing'));
    assert.ok(!document.body.classList.contains('rail-resizing'));

    // Shrinking viewport below 900px mid-drag ends drag cleanly
    m.rail.getBoundingClientRect = () => ({ left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0, toJSON() {} });
    m.ptr('pointerdown', 360);
    assert.ok(m.rail.classList.contains('is-resizing'));
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 800 });
    window.dispatchEvent(new Event('resize'));
    assert.ok(!m.rail.classList.contains('is-resizing'));
    assert.ok(!document.body.classList.contains('rail-resizing'));
    assert.equal(m.handle.hidden, true);
    // Keyboard and dblclick are ignored while disabled or collapsed
    m.key('ArrowRight');
    m.handle.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    assert.equal(localStorage.getItem(RAIL_WIDTH_KEY), '360');

    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 });
    window.dispatchEvent(new Event('resize'));
    m.rail.classList.add('collapsed');
    m.key('Home');
    m.handle.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    assert.equal(localStorage.getItem(RAIL_WIDTH_KEY), '360');
    m.done();
  });
});
