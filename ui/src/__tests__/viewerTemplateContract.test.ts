// Source-level on purpose: the template sits inside the four viewer3d.js WebGL closures, which happy-dom cannot mount;
// tfUrl is executed from its source.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const repo = resolve(process.cwd(), process.cwd().endsWith('ui') ? '..' : '.');
const read = (rel: string) => readFileSync(resolve(repo, rel), 'utf8');
const VIEWERS = ['cgm', 'icm', 'igm', 'ism'].map((p) => `portals/${p}/js/viewer3d.js`);
const EDITORS = ['shared', 'cgm'].map((p) => `portals/${p}/js/tfeditor.js`);

/** The control-column template of one viewer copy, from its first card to the end of the markup. */
function controls(src: string): string {
  const a = src.indexOf('<div class="v3c-body">');
  const b = src.indexOf('<div class="v3c-lod"', a);
  assert.ok(a > 0 && b > a, 'control template not found');
  return src.slice(a, b);
}

describe('3D viewer template (four portal copies)', () => {
  for (const file of [...VIEWERS, ...EDITORS]) {
    it(`${file}: one tooltip attribute and American spelling`, () => {
      const src = read(file);
      assert.ok(!/data-tip\b|dataset\.tip\b|\btitle="/.test(src), 'tips use data-tooltip only');
      const strings = src.replace(/^\s*(\/\/|\/\*|\*).*$/gm, '');
      assert.deepEqual(strings.match(/(?:data-tooltip|aria-label)="[^"]*(?:colour|centre)[^"]*"/gi), null);
      assert.deepEqual(strings.match(/>[^<>`]*\b(?:colours?|(?:re-)?centre)\b[^<>`]*</gi), null);
    });
  }

  for (const file of VIEWERS) {
    it(`${file}: sentence-case labels and section order`, () => {
      const t = controls(read(file));
      const labels = [
        ...t.matchAll(/<label for="[^"]+">([^<]+)</g),
        ...t.matchAll(/<span class="lab">([^<]+)</g),
        ...t.matchAll(/type="checkbox"[^>]*>([^<]+)</g),
        ...t.matchAll(/type="radio"[^>]*><span>([^<$]+)</g),
        ...t.matchAll(/<button [^>]*>([^<]+)</g),
        ...t.matchAll(/<option value="(?:auto|selected|showcase|all|none)"[^>]*>([^<]+)</g),
      ].map((m) => m[1]);
      assert.ok(labels.length > 30, `found ${labels.length} labels`);
      assert.deepEqual(labels.filter((l) => /^[a-z]/.test(l)), []);
      assert.ok(t.includes('data-group="view" data-tab="view"><h2>Camera</h2>'));
      const order = ['>Gas<', '>Ions<', '>Velocity<', 'id="v3-lo"', 'id="v3-range-row"', 'id="v3-cmap"', '<h2>Camera</h2>',
        'data-p="face-on"', 'id="v3-orbit-axis"', 'id="v3-proj-row"', 'id="v3-fov"', 'id="v3-depth-far"', 'id="v3-pv-row"',
        'id="v3-fs-row"', 'id="v3-save-open"', '<h2>Layers</h2>'].map((s) => t.indexOf(s));
      assert.ok(order.every((x, i) => x > (i ? order[i - 1] : 0)), `order ${order}`);
      const derived = t.search(/<span class="k">(TEMET|ICM|Thermo\w*)</);
      assert.ok(derived > t.indexOf('>Ions<') && derived < t.indexOf('>Velocity<'), 'derived groups follow the ions');
    });

    it(`${file}: Fullscreen and Hands-free are hidden inside the app but stay in the DOM`, () => {
      const src = read(file);
      assert.ok(src.includes('const EMBED = document.documentElement.classList.contains("cgs-embedded-studio");'));
      const row = src.slice(src.indexOf('id="v3-fs-row"${EMBED ? " hidden" : ""}>'), src.indexOf('v3c-save-row'));
      assert.ok(row.includes('id="v3-fs"') && row.includes(' id="v3-head"'), 'both buttons sit in the hidden row');
      assert.ok(src.includes('q("#v3-fs-row").hidden = EMBED && !on;'), 'the row returns in fullscreen, where the rail is out of view');
    });
  }

  it('portals/unified3d sets the embed class before it mounts the viewer', () => {
    const src = read('portals/unified3d/index.html');
    const cls = src.indexOf('classList.add("cgs-embedded-studio")');
    assert.ok(cls > 0 && cls < src.indexOf('mount(root, app, {', cls - 200));
  });

  it('scripts/sync_portals.sh keeps the six template files through a re-sync', () => {
    const keep = read('scripts/sync_portals.sh').match(/HALOSIGHT_KEEP=\(([\s\S]*?)^\)/m)?.[1] ?? '';
    for (const file of [...VIEWERS, ...EDITORS]) assert.ok(keep.includes(`"${file.replace('portals/', '')}"`), file);
  });
});

describe('cgm viewer: mode= in the address', () => {
  const src = read(VIEWERS[0]);
  const isRenderModeSrc = src.match(/const isRenderMode = .*;/)?.[0];
  const tfUrlSrc = src.match(/function tfUrl\(\) \{[\s\S]*?\/\* sandboxed \*\/ \} \}/)?.[0];

  function rewrite(search: string, mode: string): string {
    assert.ok(isRenderModeSrc && tfUrlSrc);
    const location = { search, pathname: '/portals/unified3d/index.html', hash: '' };
    const history = { state: null, replaceState: (_s: unknown, _t: string, url: string) => { location.search = url.slice(url.indexOf('?')); } };
    new Function('location', 'history', 'mode', `const species = "nH", emisLine = "a", CLOUDY_DEFAULT_LINE = "a",
      tfOk = () => true, isVel = () => false, encodeTF = () => "x", tfState = () => 0, tfCtx = () => 0;
      ${isRenderModeSrc} ${tfUrlSrc} tfUrl();`)(location, history, mode);
    return location.search;
  }

  it('keeps the data source when it rewrites the address (the 128/256 switch reloads with it)', () => {
    assert.equal(rewrite('?mode=local&n=256', 'integral'), '?mode=local&n=256');
    assert.equal(rewrite('?mode=hosted&scale=CGM&mode=volume', 'integral'), '?mode=hosted&scale=CGM');
    assert.equal(rewrite('?mode=local&n=128', 'emission'), '?mode=local&n=128&mode=emission');
    assert.equal(rewrite('?mode=local&mode=emission', 'volume'), '?mode=local&tf=nH~x');
  });

  it('copy link and start-up use the same rule', () => {
    assert.ok(/filter\(x => x && !isRenderMode\(x\) && !\/\^\(cam\|pv\|tf\|proj\|fov\|oz\|ot\|line\)=\//.test(src));
    assert.ok(src.includes('.find(isRenderMode)'));
  });
});
