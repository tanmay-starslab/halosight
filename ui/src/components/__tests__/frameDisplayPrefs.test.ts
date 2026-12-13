import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { setupDom } from '../../test/domHarness';
import { KEY, installFramePrefs, readFrame, restoreFrame } from '../../../../portals/shared/js/displayprefs.js';

const HTML = `<select id="v3-cmap"><option value="tng_dusk">tng_dusk</option><option value="ice">ice</option></select>
<input id="v3-op" type="range" min="0" max="1" step="0.01" value="0.5">
<input id="v3-gasmix" type="range" min="0" max="1" step="0.01" value="1">
<fieldset id="v3-mode"><input type="radio" name="v3-mode" value="integral" checked><input type="radio" name="v3-mode" value="volume"><input type="radio" name="v3-mode" value="emission" disabled></fieldset>`;

function page() {
  const dom = setupDom();
  document.body.innerHTML = HTML;
  const seen: string[] = [];
  document.addEventListener('input', (e) => seen.push(`input:${(e.target as HTMLElement).id}`));
  document.addEventListener('change', (e) => seen.push(`change:${(e.target as HTMLElement).id}`));
  return { dom, seen, el: (id: string) => document.getElementById(id) as HTMLInputElement };
}

describe('3D viewer display prefs (iframe side)', () => {
  it('user changes are saved and restored on the next page, which is what an object switch does', () => {
    const a = page();
    const off = installFramePrefs(document, { assumeTrusted: true });
    a.el('v3-cmap').value = 'ice';
    a.el('v3-cmap').dispatchEvent(new Event('change', { bubbles: true }));
    a.el('v3-op').value = '0.8';
    a.el('v3-op').dispatchEvent(new Event('input', { bubbles: true }));
    (document.querySelector('input[value="volume"]') as HTMLInputElement).checked = true;
    document.querySelector('input[value="volume"]')!.dispatchEvent(new Event('change', { bubbles: true }));
    off();
    const saved = readFrame();
    assert.deepEqual(saved, { cmap: 'ice', op: 0.8, mode: 'volume' });
    const ls = localStorage.getItem(KEY)!;

    a.dom.teardown();
    const b = page(); // new object: new page, fresh controls
    localStorage.setItem(KEY, ls);
    restoreFrame(document);
    assert.equal(b.el('v3-cmap').value, 'ice');
    assert.equal(b.el('v3-op').value, '0.8');
    assert.ok((document.querySelector('input[value="volume"]') as HTMLInputElement).checked);
    assert.ok(b.seen.includes('input:v3-op') && b.seen.includes('change:v3-cmap'), 'the viewer handlers are triggered');
    b.dom.teardown();
  });

  it('programmatic events (untrusted, like the colour-blind override) are not saved', () => {
    const a = page();
    installFramePrefs(document); // assumeTrusted off: synthetic events are not isTrusted
    a.el('v3-cmap').value = 'ice';
    a.el('v3-cmap').dispatchEvent(new Event('change', { bubbles: true }));
    assert.deepEqual(readFrame(), {});
    a.dom.teardown();
  });

  it('skips what the new object cannot show but keeps it saved; clamps and ignores bad values', () => {
    const a = page();
    localStorage.setItem(KEY, JSON.stringify({ v: 1, frame: { cmap: 'magma_gone', op: 7, gasmix: 'x', mode: 'emission' } }));
    restoreFrame(document);
    assert.equal(a.el('v3-cmap').value, 'tng_dusk');
    assert.equal(a.el('v3-op').value, '1', 'clamped to the slider range');
    assert.equal(a.el('v3-gasmix').value, '1');
    assert.ok((document.querySelector('input[value="integral"]') as HTMLInputElement).checked, 'disabled mode skipped');
    assert.equal(readFrame().cmap, 'magma_gone');
    a.dom.teardown();
  });

  it('corrupt, old-version and blocked storage restore nothing and do not throw', () => {
    const a = page();
    for (const raw of ['{bad', JSON.stringify({ v: 2, frame: { cmap: 'ice' } }), JSON.stringify({ frame: { cmap: 'ice' } })]) {
      localStorage.setItem(KEY, raw);
      assert.doesNotThrow(() => restoreFrame(document));
      assert.equal(a.el('v3-cmap').value, 'tng_dusk');
    }
    const blocked = { getItem() { throw new Error('x'); }, setItem() { throw new Error('x'); } } as unknown as Storage;
    assert.doesNotThrow(() => restoreFrame(document, blocked));
    const off = installFramePrefs(document, { storage: blocked, assumeTrusted: true });
    a.el('v3-op').dispatchEvent(new Event('input', { bubbles: true }));
    off();
    a.dom.teardown();
  });

  it('saving keeps the host section of the shared key', () => {
    const a = page();
    localStorage.setItem(KEY, JSON.stringify({ v: 1, host: { layers: { starMix: 0.2 } } }));
    installFramePrefs(document, { assumeTrusted: true });
    a.el('v3-op').value = '0.3';
    a.el('v3-op').dispatchEvent(new Event('input', { bubbles: true }));
    assert.equal(JSON.parse(localStorage.getItem(KEY)!).host.layers.starMix, 0.2);
    a.dom.teardown();
  });

  it('restores the mode before colour map and opacity so they land in the mode that is shown', () => {
    const a = page();
    const order: string[] = [];
    document.addEventListener('change', (e) => order.push((e.target as HTMLInputElement).id || (e.target as HTMLInputElement).value));
    document.addEventListener('input', (e) => order.push((e.target as HTMLInputElement).id));
    localStorage.setItem(KEY, JSON.stringify({ v: 1, frame: { cmap: 'ice', op: 0.8, mode: 'volume' } }));
    restoreFrame(document);
    assert.deepEqual(order, ['volume', 'v3-cmap', 'v3-op']);
    a.dom.teardown();
  });
});
