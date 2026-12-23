import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CATALOG_OBJECTS, ensureFullCatalogLoaded } from '../../data/catalog';
import { withDom } from '../../test/domHarness';
import { store } from '../../state/store';
import { workspaceRouter } from '../../state/workspaceRouter';
import { ScaleRail } from '../ScaleRail';

async function mount(scale: 'CGM' | 'ISM', rawId: string, run: (rail: ScaleRail) => void) {
  await ensureFullCatalogLoaded();
  await withDom(async ({ document }) => {
    workspaceRouter.setActive('cgm', { updateUrl: false });
    store.patch({ activeScale: scale, railCollapsed: false, suiteFilter: 'ALL', searchQuery: '', sortBy: 'default' });
    localStorage.clear();
    const obj = CATALOG_OBJECTS.find((o) => o.scale === scale && o.rawId === rawId);
    assert.ok(obj, rawId);
    store.selectObject(obj);
    const rail = new ScaleRail({});
    document.body.appendChild(rail.el);
    try {
      run(rail);
    } finally {
      rail.destroy();
    }
  });
}
const text = (el: Element | null) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();

describe('DREAMS suites and ISM families in the rail', () => {
  it('the CGM suites menu lists DREAMS CDM SB5 and DREAMS WDM SB4', async () => {
    await mount('CGM', 'dreams_cdm_sb5_box_0000', (rail) => {
      const options = Array.from(rail.el.querySelectorAll('[data-suite-filter] option')).map((o) => text(o));
      assert.ok(options.some((t) => t.startsWith('DREAMS CDM SB5')), options.join(' | '));
      assert.ok(options.some((t) => t.startsWith('DREAMS WDM SB4')), options.join(' | '));
      // FIRE-2 in the CGM menu is the 23 halos; the ISM disc patches belong to the ISM scale
      assert.ok(!options.some((t) => /TIGRESS|STARFORGE|SILCC/.test(t)), options.join(' | '));
      assert.match(text(rail.el.querySelector('.rail-active-name')), /DREAMS CDM SB5 box 0/);
    });
  });

  it('a family without an upstream licence reads None stated, never a LicenseRef token', async () => {
    await mount('ISM', 'starforge_m2e3_r3_s2060', (rail) => {
      const card = text(rail.el.querySelector('.rail-active-metrics'));
      assert.match(card, /Licence None stated/);
      assert.ok(!card.includes('LicenseRef'), card);
      const tip = rail.el.querySelector('.rail-active-metrics [data-tooltip*="states no licence"]');
      assert.ok(tip, 'the tooltip says the publisher states no licence');
    });
    await mount('ISM', 'tigress_r8_4pc_s0240_midplane', (rail) => {
      const card = text(rail.el.querySelector('.rail-active-metrics'));
      assert.match(card, /Licence CC-BY-4\.0/);
      // 128^3 cells: shown in millions, exact in the tooltip
      assert.match(card, /Cells 2\.10 M/);
      assert.ok(rail.el.querySelector('.rail-active-metrics [data-tooltip="2,097,152 cells"]'));
    });
    await mount('ISM', 'wibking_mhd570_solar_circle', (rail) => {
      assert.match(text(rail.el.querySelector('.rail-active-metrics')), /Cells 217,865/);
    });
  });
});
