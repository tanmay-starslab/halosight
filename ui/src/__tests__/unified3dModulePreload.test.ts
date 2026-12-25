/**
 * portals/unified3d/index.html announces its modules with `modulepreload` links. This walks the static imports of the
 * page and of the viewer it picks, and fails when an announced address is missing, stale or announced twice.
 *
 * Source-level on purpose: it runs the page's own head script and viewer choice, cut out of the HTML, and needs the
 * module sources for the walk; happy-dom loads no module graphs.
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';

const ROOT = resolve(process.cwd(), '..');
const HTML = readFileSync(resolve(ROOT, 'portals/unified3d/index.html'), 'utf8');
const between = (from: string, to: string, after = 0) => {
  const a = HTML.indexOf(from, after);
  assert.notEqual(a, -1, `unified3d/index.html has no ${from}`);
  return HTML.slice(a + from.length, HTML.indexOf(to, a + from.length));
};
const IMPORT_MAP_TEXT = between('<script type="importmap">', '</script>');
const IMPORT_MAP = JSON.parse(IMPORT_MAP_TEXT) as { imports: Record<string, string>; integrity: Record<string, string> };
const PRELOADER = between('<script>', '</script>', HTML.indexOf('<script type="importmap">'));
const PAGE_MODULE = between('<script type="module">', '</script>');

/** As the server: a portal's own file, else the shared one of that name. */
function source(path: string): string {
  const own = resolve(ROOT, path.slice(1));
  return readFileSync(existsSync(own) ? own : own.replace(/portals\/\w+\/js\//, 'portals/shared/js/'), 'utf8');
}

function walk(code: string, base: string, seen: Set<string>): void {
  const clean = code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  for (const m of clean.matchAll(/^\s*(?:import|export)\s+(?:[^'";]*?\sfrom\s*)?["']([^"']+)["']/gm)) {
    const url = new URL(m[1], `http://x${base}`);
    const href = url.pathname + url.search;
    if (seen.has(href)) continue;
    seen.add(href);
    walk(source(url.pathname), href, seen);
  }
}

/** The viewer address the page itself picks for this query. */
function viewerOf(search: string): string {
  const from = 'const mode = qs.get("mode")';
  const code = `${from}${between(from, 'let cancelled')}; return viewerModulePath;`;
  return new Function('qs', 'document', code)(new URLSearchParams(search), { documentElement: { dataset: {} } }) as string;
}

interface Hint { rel: string; href: string; integrity: string; crossOrigin?: string }
function hintsOf(search: string): Hint[] {
  const hints: Hint[] = [];
  const document = {
    createElement: () => ({}),
    head: { append: (link: Hint) => hints.push(link) },
    querySelector: () => ({ textContent: IMPORT_MAP_TEXT }),
  };
  new Function('location', 'document', PRELOADER)({ search }, document);
  return hints;
}

const HOSTED = 'mode=hosted&viz_base=https://h/&manifest_url=/m.json';
const CASES: Array<[string, string]> = [
  ...['CGM', 'ICM', 'IGM', 'ISM'].map((s): [string, string] => [`?${HOSTED}&scale=${s}`, s.toLowerCase()]),
  [`?${HOSTED}&scale=icm`, 'icm'],
  [`?${HOSTED}&scale=nope`, 'cgm'],
  [`?${HOSTED}`, 'cgm'],
  ['?mode=hosted&manifest_url=/m.json&scale=ISM', 'ism'],
  ['?mode=local&viz_base=https://h/&manifest_url=/m.json&scale=ICM', 'cgm'],
  ['?mode=hosted&scale=IGM', 'cgm'],
  ['', 'cgm'],
];

describe('modules announced by the 3D page', () => {
  for (const [search, portal] of CASES) {
    it(`are exactly the ones it imports: ${search || '(no query)'}`, () => {
      const viewer = viewerOf(search);
      assert.equal(viewer, `/portals/${portal}/js/viewer3d.js`);
      const expected = new Set([viewer]);
      walk(PAGE_MODULE, '/portals/unified3d/index.html', expected);
      walk(source(viewer), viewer, expected);
      assert.ok(expected.size > 20, 'the import walk found too few modules');

      const hints = hintsOf(search);
      assert.ok(hints.every((h) => h.rel === 'modulepreload'));
      const own = hints.filter((h) => !h.href.startsWith('https:')).map((h) => h.href);
      assert.deepEqual([...own].sort(), [...expected].sort());

      const remote = hints.filter((h) => h.href.startsWith('https:'));
      assert.deepEqual(Object.fromEntries(remote.map((h) => [h.href, h.integrity])), IMPORT_MAP.integrity);
      assert.ok(remote.every((h) => h.crossOrigin === 'anonymous'));
    });
  }

  it('the hash list covers what the viewers import from the CDN', () => {
    for (const portal of ['cgm', 'icm', 'igm', 'ism']) {
      for (const m of source(`/portals/${portal}/js/viewer3d.js`).matchAll(/await import\("(three[^"]*)"\)/g)) {
        const url = IMPORT_MAP.imports[m[1]] ?? m[1].replace('three/addons/', IMPORT_MAP.imports['three/addons/']);
        assert.ok(IMPORT_MAP.integrity[url], `${portal}: ${m[1]}`);
      }
    }
  });

  it('comes after the import map', () => {
    assert.ok(HTML.indexOf('rel: "modulepreload"') > HTML.indexOf('<script type="importmap">'));
    assert.ok(!HTML.slice(0, HTML.indexOf('<script type="importmap">')).includes('modulepreload'));
  });
});
