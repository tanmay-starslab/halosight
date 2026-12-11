/**
 * Mounted replacement for the A62-11 grep in audit62UiOverlapContrastState: activating and
 * deactivating the real FitsWorkspace pauses and resumes the 2D Maps inspector's frame blink.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { withDom } from '../../test/domHarness';
import { FitsWorkspace } from '../FitsWorkspace';

describe('FitsWorkspace mounted: blink pause and short-viewport drawers (A62-05, A62-11)', () => {
  // Runs first: FitsWorkspace injects its <style> only into the first document of the process.
  it('tightens the 2D Maps drawer and PV panel on short viewports (max-height: 680px) and not on tall ones', async () => {
    const heights: Record<string, { drawer: string; pv: string }> = {};
    for (const height of [600, 900]) {
      await withDom(({ document }) => {
        const style = document.createElement('style');
        style.textContent = readFileSync(resolve(process.cwd(), 'src/styles/observatory-2d-inspector.css'), 'utf8');
        document.head.appendChild(style);
        const fits = new FitsWorkspace();
        document.body.appendChild(fits.el);
        try {
          const inspector = (fits as unknown as { inspector: { drawerEl: HTMLElement; pvPanelEl: HTMLElement } }).inspector;
          document.body.appendChild(inspector.drawerEl);
          inspector.pvPanelEl.classList.add('visible');
          const body = fits.el.querySelector('.cgs-fits-body');
          body?.appendChild(inspector.pvPanelEl);
          heights[String(height)] = {
            drawer: getComputedStyle(inspector.drawerEl).height,
            pv: getComputedStyle(inspector.pvPanelEl).height,
          };
        } finally {
          fits.destroy();
        }
      }, { height });
    }
    assert.equal(heights['600'].drawer, '92px', '.obs2d-drawer must compact to 92px below 680px height');
    assert.equal(heights['600'].pv, '112px', '.obs2d-pv-panel.visible must compact to 112px below 680px height');
    assert.notEqual(heights['900'].drawer, '92px', 'tall viewports keep the full drawer');
  });

  it('stops blinking on setActive(false) and resumes it on setActive(true)', async () => {
    await withDom(({ document }) => {
      const fits = new FitsWorkspace();
      document.body.appendChild(fits.el);
      try {
        fits.setActive(true);
        const btn = fits.el.querySelector<HTMLButtonElement>('[data-obs2d-blink]');
        assert.ok(btn, 'blink toggle must render in the 2D Maps toolbar');
        // The toolbar toggle is rule-disabled without a second reference frame, so start the blink on the inspector itself.
        const inspector = (fits as unknown as { inspector: { setBlink(on: boolean): void; isBlinking(): boolean } }).inspector;
        inspector.setBlink(true);
        assert.equal(btn.getAttribute('aria-pressed'), 'true', 'blink must be running');
        fits.setActive(false);
        assert.equal(btn.getAttribute('aria-pressed'), 'false', 'deactivating the workspace must stop the blink timer');
        fits.setActive(true);
        assert.equal(btn.getAttribute('aria-pressed'), 'true', 'reactivating must resume a blink paused by deactivation');
        inspector.setBlink(false);
        assert.equal(btn.getAttribute('aria-pressed'), 'false');
        fits.setActive(false);
        fits.setActive(true);
        assert.equal(btn.getAttribute('aria-pressed'), 'false', 'a blink the user stopped must not resume');
      } finally {
        fits.destroy();
      }
    });
  });
});
