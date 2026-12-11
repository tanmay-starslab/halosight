import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { withDom } from '../../test/domHarness';
import { iconSvg, mountIconSprite } from '../IconSprite';

describe('IconSprite #cgs-settings cogwheel glyph', () => {
  it('uses a closed toothed gear path distinct from #cgs-sun (mounted sprite)', async () => {
    await withDom(() => {
      mountIconSprite();
      mountIconSprite();
      const symbol = (id: string) => document.getElementById(id) as unknown as SVGElement;
      const settings = symbol('cgs-settings');
      const sun = symbol('cgs-sun');
      assert.ok(settings && sun, 'both symbols are mounted in the document');
      const pathD = (el: SVGElement) => el.querySelector('path')!.getAttribute('d')!;

      assert.equal(settings.getAttribute('viewBox'), '0 0 16 16', '#cgs-settings aligns to the canonical 16x16 viewBox');
      assert.ok(settings.outerHTML.includes('stroke-width="1.5"'), 'canonical 1.5 stroke-width');
      assert.match(pathD(settings), /[zZ]\s*$/, 'closed gear outline path ending in z/Z');
      const bore = settings.querySelector('circle')!;
      assert.equal(bore.getAttribute('cx'), '8');
      assert.equal(bore.getAttribute('cy'), '8');
      assert.equal(bore.getAttribute('r'), '2', 'center gear bore circle in 16x16 coordinates');
      assert.notEqual(pathD(settings), pathD(sun), '#cgs-settings path must be distinct from #cgs-sun');
      assert.ok(!/[zZ]\s*$/.test(pathD(sun)), '#cgs-sun uses open radial rays, visually distinct from the closed gear');

      const symbols = Array.from(document.querySelectorAll('symbol'));
      assert.ok(symbols.length >= 40, 'Expected >= 40 symbols in IconSprite');
      assert.equal(document.querySelectorAll('symbol#cgs-settings').length, 1, 'sprite is mounted once (idempotent)');
      for (const sym of symbols) {
        assert.equal(sym.getAttribute('viewBox'), '0 0 16 16', `Symbol #${sym.id} must use viewBox="0 0 16 16"`);
      }
      assert.ok(iconSvg('settings' as never).includes('#cgs-settings'), 'iconSvg references the sprite symbol');
    });
  });
});
