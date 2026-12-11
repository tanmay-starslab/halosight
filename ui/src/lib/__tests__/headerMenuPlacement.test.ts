// Source-level on purpose (stylesheet test only): getComputedStyle/layout of the CSS max-width and ellipsis rules is not computed by happy-dom; real behaviour covered by the Playwright smoke and sweep jobs.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { pinDropdown, scrollSidewaysOnWheel, unpinDropdown } from '../headerMenuPlacement';

function fakeDropdown(width: number) {
  return { offsetWidth: width, style: { position: '', top: '', left: '', maxWidth: '', maxHeight: '' } };
}

function trigger(left: number, top = 6) {
  return { getBoundingClientRect: () => ({ left, top, right: left + 40, bottom: top + 28 }) as DOMRect };
}

describe('header menu dropdown placement', () => {
  it('pins the open dropdown in viewport coordinates at the CSS offset below its trigger', () => {
    const dd = fakeDropdown(244);
    pinDropdown(dd, trigger(120), 1440, 900);
    assert.deepEqual(dd.style, {
      position: 'fixed',
      top: '40px',
      left: '120px',
      maxWidth: '1424px',
      maxHeight: '852px',
    });
  });

  it('keeps the dropdown 8px inside the viewport and clamps maxWidth/maxHeight on 390x844 and 844x390', () => {
    const dd = fakeDropdown(244);
    pinDropdown(dd, trigger(300), 390, 844);
    assert.equal(dd.style.left, `${390 - 244 - 8}px`);
    assert.equal(dd.style.maxWidth, `${390 - 16}px`);
    assert.equal(dd.style.maxHeight, `${844 - 40 - 8}px`);

    pinDropdown(dd, trigger(-60), 390, 844);
    assert.equal(dd.style.left, '8px');

    const wide = fakeDropdown(500);
    pinDropdown(wide, trigger(40), 390, 844);
    assert.equal(wide.style.left, '8px');
    assert.equal(wide.style.maxWidth, '374px');

    const shortLandscape = fakeDropdown(260);
    pinDropdown(shortLandscape, trigger(20, 34), 844, 390);
    assert.equal(shortLandscape.style.top, '68px');
    assert.equal(shortLandscape.style.maxWidth, `${844 - 16}px`);
    assert.equal(shortLandscape.style.maxHeight, `${390 - 68 - 8}px`);
  });

  it('clears the inline placement and clamps on close so the stylesheet position applies again', () => {
    const dd = fakeDropdown(244);
    pinDropdown(dd, trigger(10), 820, 600);
    unpinDropdown(dd);
    assert.deepEqual(dd.style, { position: '', top: '', left: '', maxWidth: '', maxHeight: '' });
  });

  it('menu dropdown stylesheet constrains max-width and truncates long option labels cleanly', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/styles/top-header-menu-dropdown.css'), 'utf8');
    assert.match(css, /max-width:\s*calc\(100vw\s*-\s*16px\)/);
    assert.match(css, /\.menu-option\s*>\s*span:first-child\s*\{[^}]*overflow:\s*hidden;[^}]*text-overflow:\s*ellipsis;/s);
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
