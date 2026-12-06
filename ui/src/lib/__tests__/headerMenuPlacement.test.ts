import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { pinDropdown, scrollSidewaysOnWheel, unpinDropdown } from '../headerMenuPlacement';

function fakeDropdown(width: number) {
  return { offsetWidth: width, style: { position: '', top: '', left: '' } };
}

function trigger(left: number, top = 6) {
  return { getBoundingClientRect: () => ({ left, top, right: left + 40, bottom: top + 28 }) as DOMRect };
}

describe('header menu dropdown placement', () => {
  it('pins the open dropdown in viewport coordinates at the CSS offset below its trigger', () => {
    const dd = fakeDropdown(244);
    pinDropdown(dd, trigger(120), 1440);
    assert.deepEqual(dd.style, { position: 'fixed', top: '40px', left: '120px' });
  });

  it('keeps the dropdown 8px inside the viewport when the trigger is near or past an edge', () => {
    const dd = fakeDropdown(244);
    pinDropdown(dd, trigger(300), 390);
    assert.equal(dd.style.left, `${390 - 244 - 8}px`);
    pinDropdown(dd, trigger(-60), 390);
    assert.equal(dd.style.left, '8px');
    pinDropdown(fakeDropdown(500), trigger(40), 390);
    assert.equal(dd.style.left, '8px');
  });

  it('clears the inline placement on close so the stylesheet position applies again', () => {
    const dd = fakeDropdown(244);
    pinDropdown(dd, trigger(10), 820);
    unpinDropdown(dd);
    assert.deepEqual(dd.style, { position: '', top: '', left: '' });
  });
});

describe('header sideways wheel scroll', () => {
  function wheel(deltaX: number, deltaY: number) {
    let prevented = false;
    return { deltaX, deltaY, preventDefault: () => (prevented = true), get prevented() { return prevented; } };
  }

  it('turns a vertical wheel into a sideways scroll when the header overflows', () => {
    const el = { scrollWidth: 1100, clientWidth: 800, scrollLeft: 0 };
    const e = wheel(0, 120);
    scrollSidewaysOnWheel(el, e);
    assert.equal(el.scrollLeft, 120);
    assert.equal(e.prevented, true);
  });

  it('leaves the wheel alone when the header fits or the gesture is already horizontal', () => {
    const fits = { scrollWidth: 800, clientWidth: 800, scrollLeft: 0 };
    const e1 = wheel(0, 120);
    scrollSidewaysOnWheel(fits, e1);
    assert.equal(fits.scrollLeft, 0);
    assert.equal(e1.prevented, false);

    const over = { scrollWidth: 1100, clientWidth: 800, scrollLeft: 0 };
    const e2 = wheel(80, 10);
    scrollSidewaysOnWheel(over, e2);
    assert.equal(over.scrollLeft, 0);
    assert.equal(e2.prevented, false);
  });
});
