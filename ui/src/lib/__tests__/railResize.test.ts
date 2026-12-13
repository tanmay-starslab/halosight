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
});
