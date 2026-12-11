/**
 * Issue #2084: at 390px the 2D Maps status bar must fit its four centre quick-action buttons.
 * Mounts the real StatusBar in a 390px and a 1000px happy-dom window with studio.css applied and
 * reads computed widths, so the @media (max-width: 560px) block is evaluated, not regex-matched.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { withDom } from '../../test/domHarness';
import { workspaceRouter } from '../../state/workspaceRouter';
import { StatusBar } from '../StatusBar';

const studioCss = readFileSync(resolve(process.cwd(), 'src/styles/studio.css'), 'utf8');

function mountFits(document: Document): { buttons: HTMLElement[]; center: HTMLElement; bar: StatusBar } {
  const style = document.createElement('style');
  style.textContent = studioCss;
  document.head.appendChild(style);
  workspaceRouter.setActive('fits');
  const bar = new StatusBar({});
  document.body.appendChild(bar.el);
  const center = bar.el.querySelector<HTMLElement>('.status-group-center')!;
  return { buttons: Array.from(center.querySelectorAll<HTMLElement>('.sb-icon-btn')), center, bar };
}

describe('Issue #2084: StatusBar 390px phone 2D Maps overlap regression', () => {
  it('compacts the four centre quick-action buttons to fit within 120px at 390px while meeting WCAG 2.2 SC 2.5.8', async () => {
    await withDom(({ document }) => {
      const { buttons, center, bar } = mountFits(document);
      assert.equal(buttons.length, 4, '2D Maps workspace renders 3D Sync, PV Slit, FITS and PNG');
      const gap = parseFloat(getComputedStyle(center).gap);
      assert.ok(Number.isFinite(gap), 'phone block must set an explicit gap on .status-group-center');
      let total = (buttons.length - 1) * gap;
      for (const b of buttons) {
        const cs = getComputedStyle(b);
        const w = parseFloat(cs.width);
        assert.ok(w >= 24, `button width ${cs.width} must be >= 24px (WCAG 2.2 SC 2.5.8)`);
        assert.ok(parseFloat(cs.minWidth) >= 24, `button min-width ${cs.minWidth} must be >= 24px`);
        // 18px icon + horizontal padding + 2px border must fit so the icon is not clipped.
        assert.ok(18 + 2 * parseFloat(cs.paddingLeft) + 2 <= w, `icon does not fit in ${cs.width} with padding ${cs.paddingLeft}`);
        total += w;
      }
      assert.ok(total <= 120, `4 buttons + gaps (${total}px) must fit within 120px`);
      const icon = center.querySelector<HTMLElement>('.sb-icon');
      if (icon) assert.equal(parseFloat(getComputedStyle(icon).marginRight), 0, 'icon margin-right must reset on phones');
      bar.destroy();
    }, { width: 390, height: 844 });
  });

  it('does not constrain the centre quick-action buttons to 28px on desktop or tablet widths (>560px)', async () => {
    await withDom(({ document }) => {
      const { buttons, bar } = mountFits(document);
      assert.equal(buttons.length, 4);
      for (const b of buttons) assert.notEqual(getComputedStyle(b).width, '28px');
      bar.destroy();
    }, { width: 1000, height: 800 });
  });
});
