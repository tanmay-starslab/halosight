import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Observatory2DInspector, type Map2DDescriptor } from '../Observatory2DInspector';
import { withDom } from '../../test/domHarness';

function makeTestMap(size = 32): Map2DDescriptor {
  return {
    values: new Float32Array(size * size).fill(1),
    width: size,
    height: size,
    label: 'HI Column',
    unit: 'cm^-2',
    halfExtentKpc: 50,
    redshift: 0.05,
    distanceMpc: 200,
    yUp: false,
  };
}

function makeInspector(): Observatory2DInspector {
  const map = makeTestMap();
  return new Observatory2DInspector({
    scopeId: 'test-overflow',
    getActiveMap: () => map,
    onRedraw: () => {},
    isHostOpen: () => true,
  });
}

// Every control the toolbar had before the overflow menu (no control may be lost).
const TOOLBAR_HOOKS = [
  '[data-obs2d-tool="cursor"]',
  '[data-obs2d-tool="circle"]',
  '[data-obs2d-tool="annulus"]',
  '[data-obs2d-tool="box"]',
  '[data-obs2d-tool="polygon"]',
  '[data-obs2d-tool="slit"]',
  '[data-obs2d-wcs]',
  '[data-obs2d-wcs-proj]',
  '[data-obs2d-contours]',
  '[data-obs2d-contour-mode]',
  '[data-obs2d-freeze]',
  '[data-obs2d-blink]',
  '[data-obs2d-blink-rate]',
  '[data-obs2d-blink-match]',
  '[data-obs2d-ds9]',
  '[data-obs2d-export-fits]',
  '[data-obs2d-undo]',
  '[data-obs2d-redo]',
  '[data-obs2d-clear]',
  '[data-obs2d-stretch]',
  '[data-obs2d-contrast]',
  '[data-obs2d-bias]',
  '[data-obs2d-toggle-drawer]',
];

const MAIN_ROW_HOOKS = ['[data-obs2d-tool="cursor"]', '[data-obs2d-undo]', '[data-obs2d-clear]', '[data-obs2d-stretch]'];

describe('2D Maps toolbar: one row plus one overflow menu, drawer hidden until it has data', () => {
  it('keeps every control inside the toolbar, with rare ones in the More menu', async () => {
    await withDom(async ({ document }) => {
      const inspector = makeInspector();
      document.body.appendChild(inspector.toolbarEl);
      try {
        const menu = inspector.overflowMenuEl;
        for (const sel of TOOLBAR_HOOKS) {
          assert.ok(inspector.toolbarEl.querySelector(sel), `toolbar lost ${sel}`);
        }
        for (const sel of MAIN_ROW_HOOKS) {
          const el = inspector.toolbarMainEl.querySelector(sel);
          assert.ok(el && !menu.contains(el), `${sel} must stay in the main row`);
        }
        for (const sel of ['[data-obs2d-wcs]', '[data-obs2d-ds9]', '[data-obs2d-contrast]', '[data-obs2d-toggle-drawer]']) {
          assert.ok(menu.querySelector(sel), `${sel} belongs in the More menu`);
        }

        const trigger = inspector.toolbarEl.querySelector<HTMLButtonElement>('[data-obs2d-more-trigger]')!;
        assert.equal(menu.hidden, true);
        trigger.click();
        assert.equal(menu.hidden, false);
        assert.equal(trigger.getAttribute('aria-expanded'), 'true');
        trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        assert.equal(menu.hidden, true);
        assert.equal(trigger.getAttribute('aria-expanded'), 'false');
      } finally {
        inspector.destroy();
      }
    });
  });

  it('gives every obs2d-btn a tooltip, also while gated and after the gate lifts', async () => {
    await withDom(async ({ document }) => {
      const inspector = makeInspector();
      document.body.appendChild(inspector.toolbarEl);
      const tipOf = (b: Element) =>
        ['data-tip-title', 'data-tip', 'data-tooltip'].some((a) => (b.getAttribute(a) ?? '').trim() !== '');
      const untipped = () =>
        [...inspector.toolbarEl.querySelectorAll('.obs2d-btn')].filter((b) => !tipOf(b)).map((b) => b.outerHTML);
      try {
        assert.ok(inspector.toolbarEl.querySelectorAll('.obs2d-btn').length >= 6);
        assert.deepEqual(untipped(), [], 'obs2d-btn without a tooltip');
        inspector.applyControlRules({ regionTools: 'No simulation map loaded', pvSlit: 'No simulation map loaded' });
        assert.deepEqual(untipped(), [], 'obs2d-btn lost its tooltip while gated');
        inspector.applyControlRules({ regionTools: null, pvSlit: null });
        assert.deepEqual(untipped(), [], 'obs2d-btn lost its tooltip after the gate lifted');
      } finally {
        inspector.destroy();
      }
    });
  });

  it('reveals the drawer for a region, hides it after clear, and lets the Profiler toggle win', async () => {
    await withDom(async ({ document }) => {
      const inspector = makeInspector();
      document.body.appendChild(inspector.toolbarEl);
      document.body.appendChild(inspector.drawerEl);
      try {
        const drawer = inspector.drawerEl;
        const statsCard = drawer.querySelector<HTMLElement>('[data-obs2d-stats-card]')!;
        const toggle = inspector.toolbarEl.querySelector<HTMLButtonElement>('[data-obs2d-toggle-drawer]')!;
        assert.equal(drawer.classList.contains('collapsed'), true, 'drawer starts hidden');
        assert.equal(toggle.getAttribute('aria-pressed'), 'false');

        inspector.addRegion({ kind: 'circle', cx: 16, cy: 16, r: 4 });
        assert.equal(drawer.classList.contains('collapsed'), false, 'a region reveals the drawer');
        assert.equal(statsCard.hidden, false);
        assert.equal(toggle.getAttribute('aria-pressed'), 'true');

        inspector.clearRegions();
        assert.equal(drawer.classList.contains('collapsed'), true, 'clearing hides it again');
        assert.equal(statsCard.hidden, true);

        toggle.click();
        assert.equal(drawer.classList.contains('collapsed'), false, 'explicit open wins without data');
        inspector.addRegion({ kind: 'circle', cx: 16, cy: 16, r: 4 });
        inspector.clearRegions();
        assert.equal(drawer.classList.contains('collapsed'), false, 'explicit open survives clear');

        toggle.click();
        inspector.addRegion({ kind: 'circle', cx: 16, cy: 16, r: 4 });
        assert.equal(drawer.classList.contains('collapsed'), true, 'explicit close wins over data');
      } finally {
        inspector.destroy();
      }
    });
  });
});
