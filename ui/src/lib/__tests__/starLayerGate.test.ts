import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { publishView3dRules, starLayerBackSync, starToggleReasons, type View3dView } from '../controlGate';
import { withDom } from '../../test/domHarness';
import { TopHeader } from '../../components/TopHeader';
import { store } from '../../state/store';
// @ts-expect-error -- plain JS shared portal module
import { view3dControlRules } from '../../../../portals/shared/js/view3d_rules.js';

type Rules = Record<string, string | null>;
const rules = (f: Record<string, unknown>): Rules => view3dControlRules(f) as Rules;
const LAYERS = { stars: true, dust: true, dustLaw: 'skirt' as const };

// Source-level on purpose (unified3d test only): the portal page is inline script in a standalone iframe document; real behaviour covered by the Playwright smoke job.
describe('Header stars and dust toggles follow the 3D rules (render.scene.layers F5)', () => {
  it('starsToggle is set only when the manifest has no stars, never while it loads', () => {
    assert.equal(rules({ starsAvailable: false, starsOn: false }).starsToggle, 'No star particles in this object');
    assert.equal(rules({ starsAvailable: true, starsOn: true }).starsToggle, null);
    assert.equal(rules({ starsAvailable: null, starsOn: false }).starsToggle, null, 'no reason flashes during load');
  });

  it('dust needs stars: no-stars reason first, then "Turn on stars first"', () => {
    assert.deepEqual(starToggleReasons(rules({ starsAvailable: false, starsOn: false })), {
      stars: 'No star particles in this object',
      dust: 'No star particles in this object',
    });
    assert.deepEqual(starToggleReasons(rules({ starsAvailable: true, starsOn: false })), {
      stars: null,
      dust: 'Turn on stars first',
    });
    assert.deepEqual(starToggleReasons(rules({ starsAvailable: true, starsOn: true })), { stars: null, dust: null });
    assert.deepEqual(starToggleReasons(null), { stars: null, dust: null }, 'enabled before the iframe reports');
  });

  it('TopHeader gates both items from the rules and its click handler honours aria-disabled', async () => {
    await withDom(({ document }) => {
      const header = new TopHeader({ onRecenter() {}, onExportCsv() {}, onSavePng() {}, onToggleHandsFree() {} });
      document.body.appendChild(header.el);
      const item = (cmd: string) => header.el.querySelector<HTMLElement>(`[data-cmd="${cmd}"]`)!;
      const publish = (f: Record<string, unknown>) =>
        publishView3dRules({ rules: rules(f) as never, view: { starsAvailable: null, ...f } as View3dView });
      try {
        // The rules event re-syncs the open header, no store change needed.
        publish({ starsAvailable: false, starsOn: false });
        for (const cmd of ['toggle-stars', 'toggle-dust']) {
          assert.equal(item(cmd).getAttribute('aria-disabled'), 'true', cmd);
          assert.equal(item(cmd).dataset.tooltip, 'No star particles in this object', cmd);
        }
        // Gated item: click does nothing and the stored layer choice is kept.
        const before = store.get().layers.stars;
        item('toggle-stars').click();
        assert.equal(store.get().layers.stars, before);
        assert.equal(item('toggle-stars').getAttribute('aria-checked'), 'false');
        assert.equal(document.querySelector('[data-check="stars"]')?.textContent, '', 'no check on a gated item');

        publish({ starsAvailable: true, starsOn: false });
        assert.equal(item('toggle-stars').getAttribute('aria-disabled'), 'false');
        assert.equal(item('toggle-stars').dataset.tooltip, undefined);
        assert.equal(item('toggle-dust').getAttribute('aria-disabled'), 'true');
        assert.equal(item('toggle-dust').dataset.tooltip, 'Turn on stars first');

        // Enabled: a click reaches the store.
        item('toggle-stars').click();
        assert.equal(store.get().layers.stars, !before);
      } finally {
        store.updateLayers({ stars: LAYERS.stars });
        publishView3dRules({ rules: {} as never, view: {} });
        header.destroy();
      }
    });
  });

  it('unified3d reports starsAvailable from the manifest (null until it loads)', () => {
    const html = readFileSync(resolve(process.cwd(), '..', 'portals', 'unified3d', 'index.html'), 'utf8');
    const expr = /starsAvailable: (viewer\?\.manifest \? .+ : null),/.exec(html)?.[1];
    const available = new Function('viewer', `return ${expr}`) as (viewer: unknown) => boolean | null;
    assert.equal(available(null), null);
    assert.equal(available({ manifest: {} }), false);
    assert.equal(available({ manifest: { stars: { levels: [] } } }), false, 'the ISM packs: a stars block with nothing in it');
    assert.equal(available({ manifest: { stars: { levels: [128] } } }), true);
    assert.equal(available({ manifest: { stars: {} } }), true);
    assert.match(html, /starsAvailable: facts\.starsAvailable,/);
  });
});

describe('starLayerBackSync: the store mirrors the viewer star layer only when it is safe', () => {
  const view = (v: Partial<View3dView>): View3dView => ({ starsAvailable: true, starsOn: true, dustOn: true, dustLaw: 'skirt', ...v });

  it('copies stars, dust and a known dust law the drawer or Render Studio changed', () => {
    assert.deepEqual(starLayerBackSync(view({ dustLaw: 'calzetti' }), LAYERS, 'research'), { dustLaw: 'calzetti' });
    assert.deepEqual(starLayerBackSync(view({ starsOn: false, dustOn: false }), LAYERS, 'research'), {
      stars: false,
      dust: false,
    });
    assert.equal(starLayerBackSync(view({}), LAYERS, 'research'), null, 'nothing to do when they agree');
  });

  it('leaves the store alone on star-less or loading objects and in Explorer', () => {
    assert.equal(starLayerBackSync(view({ starsAvailable: false, starsOn: false }), LAYERS, 'research'), null);
    assert.equal(starLayerBackSync(view({ starsAvailable: null, starsOn: false }), LAYERS, 'research'), null);
    assert.equal(starLayerBackSync(view({ starsAvailable: undefined, starsOn: false }), LAYERS, 'research'), null);
    assert.equal(starLayerBackSync(view({ starsOn: false }), LAYERS, 'explorer'), null);
  });

  it('ignores an unknown dust law from the iframe message', () => {
    assert.equal(starLayerBackSync(view({ dustLaw: 'not-a-law' }), LAYERS, 'research'), null);
    assert.equal(starLayerBackSync(view({ dustLaw: null }), LAYERS, 'research'), null);
  });
});
