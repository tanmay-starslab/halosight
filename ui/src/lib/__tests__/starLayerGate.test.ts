import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { starLayerBackSync, starToggleReasons, type View3dView } from '../controlGate';
// @ts-expect-error -- plain JS shared portal module
import { view3dControlRules } from '../../../../portals/shared/js/view3d_rules.js';

type Rules = Record<string, string | null>;
const rules = (f: Record<string, unknown>): Rules => view3dControlRules(f) as Rules;
const LAYERS = { stars: true, dust: true, dustLaw: 'skirt' as const };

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

  it('TopHeader gates both items from the rules and its click handler honours aria-disabled', () => {
    const src = readFileSync(resolve(process.cwd(), 'src/components/TopHeader.ts'), 'utf8');
    assert.match(src, /starToggleReasons\(latestView3dRules\(\)\?\.rules\)/);
    assert.match(src, /\['toggle-stars', starReasons\.stars\], \['toggle-dust', starReasons\.dust\]/);
    assert.match(src, /window\.addEventListener\(VIEW3D_RULES_EVENT, this\.onView3dRules\)/);
    assert.match(src, /if \(btn\.getAttribute\('aria-disabled'\) === 'true'\) return;/);
    // A gated item shows no check (not drawn) while the stored choice is kept.
    assert.match(src, /state\.layers\[key\] && !gatedOff\[key\] \? '✓' : ''/);
  });

  it('unified3d reports starsAvailable from the manifest (null until it loads)', () => {
    const html = readFileSync(resolve(process.cwd(), '..', 'portals', 'unified3d', 'index.html'), 'utf8');
    assert.match(html, /starsAvailable: viewer\?\.manifest \? Boolean\(viewer\.manifest\.stars\) : null,/);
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
