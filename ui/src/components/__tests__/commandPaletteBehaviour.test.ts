/**
 * Behavioural tests for the real CommandPalette, driven through a minimal fake DOM:
 * ranking, grouping, counts, empty state, visibility rules, IME composition,
 * arrow-key wrap, Explorer-to-Research switching and rebuilding while open.
 */
import assert from 'node:assert/strict';
import { before, beforeEach, describe, it } from 'node:test';
import { installFakeDom, renderedResults, type FakeElement } from './paletteFakeDom';

installFakeDom();

type Palette = import('../CommandPalette').CommandPalette;
type Actions = import('../CommandPalette').CommandPaletteActions;
type Mod = {
  palette: typeof import('../CommandPalette');
  store: typeof import('../../state/store').store;
  catalog: typeof import('../../data/catalog');
};

let mod: Mod;
const calls: string[] = [];

before(async () => {
  const catalog = await import('../../data/catalog');
  await catalog.ensureFullCatalogLoaded();
  mod = {
    palette: await import('../CommandPalette'),
    store: (await import('../../state/store')).store,
    catalog,
  };
});

interface Harness {
  p: Palette;
  input: FakeElement;
  card: FakeElement;
  results: FakeElement;
  meta: FakeElement;
  search(q: string): ReturnType<typeof renderedResults>;
  key(target: FakeElement, key: string, extra?: Record<string, unknown>): ReturnType<FakeElement['dispatch']>;
}

const palettes: Palette[] = [];

function openPalette(actions: Actions = {}): Harness {
  for (const old of palettes.splice(0)) old.dispose();
  mod.store.patch({ paletteOpen: false });
  const p = new mod.palette.CommandPalette(() => calls.push('castRay'), actions);
  palettes.push(p);
  mod.store.patch({ paletteOpen: true });
  const el = p.el as unknown as FakeElement;
  const input = el.querySelector('.palette-input');
  const card = el.querySelector('.palette-card');
  input.parent = card; // the real input sits inside the card, so key events bubble to it
  const results = el.querySelector('[data-slot="results"]');
  const meta = el.querySelector('[data-slot="meta"]');
  return {
    p,
    input,
    card,
    results,
    meta,
    search(q: string) {
      input.value = q;
      input.dispatch('input');
      return renderedResults(results);
    },
    key(target, key, extra = {}) {
      return target.dispatch('keydown', { key, ...extra });
    },
  };
}

beforeEach(() => {
  calls.length = 0;
  mod.store.patch({ uiMode: 'research', experienceMode: 'advanced', nativeSnapshots: [] });
});

describe('CommandPalette ranking', () => {
  // Expected first results were chosen from the catalog titles: the ion's own column-density field.
  const firstResult: Array<[string, string]> = [
    ['O VI', 'Oxygen VI (OVI)'],
    ['o vi', 'Oxygen VI (OVI)'],
    ['C IV', 'Carbon IV (CIV)'],
    ['H I', 'Neutral Hydrogen (HI)'],
    ['Mg II', 'Magnesium II (MgII)'],
    ['Ne VIII', 'Neon VIII (NeVIII)'],
    ['theme', 'Toggle dark/light theme'],
    ['shortcuts', 'Keyboard Shortcuts (?)'],
    ['488530', 'Subhalo 488530'],
  ];
  for (const [q, expected] of firstResult) {
    it(`puts "${expected}" first for "${q}"`, () => {
      const h = openPalette();
      assert.equal(h.search(q).titles[0], expected);
    });
  }

  it('keeps the emission line of an ion in the top two', () => {
    const h = openPalette();
    assert.ok(h.search('O VI').titles.slice(0, 2).includes('O VI 1032/38 Å Surface Brightness'));
    assert.ok(h.search('c iv').titles.slice(0, 2).includes('C IV 1548/51 Å Surface Brightness'));
    assert.ok(h.search('mg ii').titles.slice(0, 2).includes('Mg II 2796/03 Å Surface Brightness'));
  });

  it('matches ion names as whole words only', () => {
    const h = openPalette();
    const ovi = h.search('o vi').titles;
    assert.ok(!ovi.includes('Pop Out 3D View in New Window'));
    assert.ok(!ovi.includes('Oxygen VII (OVII)'), 'a complete O VI must not list O VII');
    assert.equal(h.search('ovi').titles[0], 'Oxygen VI (OVI)');
    // "mg ii" used to match 791 of 1131 items through the one-letter fallback.
    assert.match(h.meta.textContent, /^\d+ results?$/);
    h.search('mg ii');
    assert.ok(Number.parseInt(h.meta.textContent, 10) < 20, h.meta.textContent);
  });

  it('keeps half-typed ion names useful', () => {
    const h = openPalette();
    assert.ok(h.search('o v').titles.slice(0, 3).includes('Oxygen VI (OVI)'), h.search('o v').titles.join(' | '));
    assert.ok(h.search('mg i').titles.slice(0, 3).includes('Magnesium II (MgII)'));
    assert.equal(h.search('ne vi').titles[0], 'Neon VIII (NeVIII)');
    assert.ok(h.search('o v').titles.includes('Oxygen VII (OVII)'), 'a half-typed ion lists every ion it starts');
  });

  it('lets a one-letter token match only at the start of a word', () => {
    const h = openPalette();
    const { titles, subtitles } = h.search('q');
    assert.ok(titles.length > 0);
    // Every rendered row must have a word starting with "q" in its title or subtitle, or in its keywords.
    const items = (h.p as unknown as { filtered: Array<{ haystack: string }> }).filtered;
    for (const it of items) assert.match(it.haystack, /(^|[^\p{L}\p{N}])q/u);
    assert.equal(titles.length, subtitles.length);
  });

  it('ranks ASCII "lya" the same as "lyα"', () => {
    const h = openPalette();
    const ascii = h.search('lya').titles;
    assert.deepEqual(ascii, h.search('lyα').titles);
    assert.ok(ascii.includes('Lyα 1216 Å Surface Brightness'));
  });

  it('says nothing was found instead of offering scattered letters', () => {
    const h = openPalette();
    for (const q of ['zzzz', 'zzzzqq', 'what is a halo']) {
      assert.deepEqual(h.search(q).titles, [], q);
      assert.match(h.results.innerHTML, /No results/);
    }
  });

  it('still forgives a letter left out of a title word', () => {
    const h = openPalette();
    assert.equal(h.search('setings').titles[0], 'Studio Settings & Preferences…');
    assert.equal(h.search('thme').titles[0], 'Toggle dark/light theme');
  });

  it('ranks a title match above a subtitle-only match', () => {
    const terms = mod.palette.paletteQueryTerms('Mg II 2796');
    assert.deepEqual(terms, [
      { alts: ['mg ii', 'mgii'], whole: true },
      { alts: ['2796'], whole: false },
    ]);
    const h = openPalette();
    // "CGM" leads the old benchmark subtitle; the CGM scale (title prefix) must win.
    assert.equal(h.search('cgm').titles[0], 'CGM — Circumgalactic Medium');
  });
});

describe('CommandPalette result list', () => {
  it('shows each group header once and keeps the best match in row 0', () => {
    const h = openPalette();
    for (const q of ['mg ii', 'h i', 'spectra', 'theme', 'lab']) {
      const { headers, titles } = h.search(q);
      assert.equal(new Set(headers).size, headers.length, `${q}: ${headers.join(' | ')}`);
      const top = (h.p as unknown as { filtered: Array<{ title: string }> }).filtered[0];
      assert.equal(titles[0], top.title);
    }
    assert.equal(h.search('mg ii').titles[0], 'Magnesium II (MgII)');
  });

  it('counts results without an object denominator', () => {
    const h = openPalette();
    h.search('theme');
    assert.match(h.meta.textContent, /^\d+ results$/);
    h.search('ne viii');
    assert.equal(h.meta.textContent, '1 result');
  });

  it('shows a short empty state and ignores keys when nothing matches', () => {
    const h = openPalette();
    const r = h.search('zzqqxxv');
    assert.deepEqual(r.titles, []);
    assert.match(h.results.innerHTML, /palette-empty">No results</);
    assert.equal(h.meta.textContent, '0 results');
    h.key(h.input, 'ArrowDown');
    h.key(h.input, 'ArrowUp');
    h.key(h.input, 'Enter');
    assert.equal(mod.store.get().paletteOpen, true);
    assert.deepEqual(calls, []);
  });

  it('wraps arrow-key selection at both ends', () => {
    const h = openPalette();
    const { titles } = h.search('o vi');
    const n = titles.length;
    assert.ok(n > 2);
    const selected = (): string | null => h.input.getAttribute('aria-activedescendant');
    assert.equal(selected(), 'cgs-palette-opt-0');
    h.key(h.input, 'ArrowUp');
    assert.equal(selected(), `cgs-palette-opt-${n - 1}`);
    h.key(h.input, 'ArrowDown');
    assert.equal(selected(), 'cgs-palette-opt-0');
  });

  it('labels the benchmark commands with the object they load', () => {
    const h = openPalette();
    const g = mod.catalog.NATIVE_BENCHMARK_GALAXY;
    const c = mod.catalog.NATIVE_BENCHMARK_CLUSTER;
    const r = h.search('load native benchmark');
    const gi = r.titles.indexOf('Load Native Benchmark Galaxy');
    const ci = r.titles.indexOf('Load Native Benchmark Cluster');
    assert.ok(gi >= 0 && ci >= 0, r.titles.join(' | '));
    assert.ok(g.rawId && r.subtitles[gi].includes(g.rawId), r.subtitles[gi]);
    assert.ok(c.rawId && r.subtitles[ci].includes(c.rawId), r.subtitles[ci]);
    assert.ok(!r.subtitles[gi].includes('#472') && !/cells/.test(r.subtitles[gi] + r.subtitles[ci]));
    assert.equal(r.subtitles[gi], `TNG50-1 ${g.name}, CGM, z=${g.redshift.toFixed(1)}`);
    assert.ok(!r.subtitles[ci].startsWith(`${c.suite} ${c.suite}`), r.subtitles[ci]);
  });
});

describe('CommandPalette visibility and modes', () => {
  it('hides the mode switch for the mode already active', () => {
    const h = openPalette();
    let t = h.search('switch mode').titles;
    assert.ok(t.includes('Switch to Explorer Mode (3D Discovery)'));
    assert.ok(!t.includes('Switch to Research Mode (Full Observatory)'));
    assert.ok(t.includes('Switch to Guided Mode'));
    assert.ok(!t.includes('Switch to Advanced Mode'));
    mod.store.patch({ uiMode: 'explorer', experienceMode: 'guided' });
    t = h.search('switch mode').titles;
    assert.ok(!t.includes('Switch to Explorer Mode (3D Discovery)'));
    assert.ok(t.includes('Switch to Research Mode (Full Observatory)'));
    assert.ok(!t.includes('Switch to Guided Mode'));
    assert.ok(t.includes('Switch to Advanced Mode'));
  });

  it('switches Explorer to Research before running a Research command', () => {
    const h = openPalette({
      onSetUiMode: (m) => calls.push(`mode:${m}`),
      onToggleAsk: () => calls.push('ask'),
    });
    mod.store.patch({ uiMode: 'explorer' });
    assert.equal(h.search('ask halosight chat').titles[0], 'Ask HaloSight (Chat)');
    h.key(h.input, 'Enter');
    assert.deepEqual(calls, ['mode:research', 'ask']);
    assert.equal(mod.store.get().paletteOpen, false);
  });

  it('runs an Explorer-safe command without switching mode', () => {
    const h = openPalette({ onSetUiMode: (m) => calls.push(`mode:${m}`) });
    mod.store.patch({ uiMode: 'explorer' });
    assert.equal(h.search('cast sightline').titles[0], 'Cast Sightline Ray (16-Ion Voigt Spectra)');
    h.key(h.input, 'Enter');
    assert.deepEqual(calls, ['castRay']);
  });
});

describe('CommandPalette IME composition', () => {
  it('does not run or close on Enter while composing', () => {
    const h = openPalette();
    assert.equal(h.search('cast sightline').titles[0], 'Cast Sightline Ray (16-Ion Voigt Spectra)');
    h.key(h.input, 'Enter', { isComposing: true });
    h.key(h.input, 'Enter', { keyCode: 229 });
    assert.deepEqual(calls, []);
    assert.equal(mod.store.get().paletteOpen, true);
    h.key(h.input, 'Enter');
    assert.deepEqual(calls, ['castRay']);
    assert.equal(mod.store.get().paletteOpen, false);
  });

  it('keeps the palette open on Escape while composing and stops it reaching global handlers', () => {
    const h = openPalette();
    h.search('theme');
    const ev = h.key(h.input, 'Escape', { isComposing: true });
    assert.equal(mod.store.get().paletteOpen, true);
    assert.equal(ev.propagationStopped, true);
    h.key(h.card, 'Escape', { keyCode: 229 });
    assert.equal(mod.store.get().paletteOpen, true);
    h.key(h.input, 'Escape');
    assert.equal(mod.store.get().paletteOpen, false);
  });

  it('ignores arrow keys while composing', () => {
    const h = openPalette();
    h.search('o vi');
    h.key(h.input, 'ArrowDown', { isComposing: true });
    assert.equal(h.input.getAttribute('aria-activedescendant'), 'cgs-palette-opt-0');
  });
});

describe('CommandPalette rebuild while open', () => {
  it('drops a removed native snapshot from the open result list', () => {
    const h = openPalette();
    const snap = { ...mod.catalog.CATALOG_OBJECTS[0], id: 'native-zqx', name: 'Zqxwv Native Snapshot' };
    mod.store.patch({ nativeSnapshots: [snap] });
    assert.deepEqual(h.search('zqxwv').titles, ['Zqxwv Native Snapshot']);
    mod.store.patch({ nativeSnapshots: [] });
    assert.deepEqual(renderedResults(h.results).titles, []);
    assert.equal(h.meta.textContent, '0 results');
    h.key(h.input, 'Enter');
    assert.equal(mod.store.get().paletteOpen, true, 'Enter must not select the removed snapshot');
  });

  it('clamps the selection when a rebuild shortens the list', () => {
    const h = openPalette();
    mod.store.patch({ engineMode: 'rust-local' });
    const n = h.search('center').titles.length;
    h.key(h.input, 'ArrowUp'); // select the last row
    assert.equal(h.input.getAttribute('aria-activedescendant'), `cgs-palette-opt-${n - 1}`);
    mod.store.patch({ engineMode: 'hf-cloud' });
    const after = renderedResults(h.results).titles;
    assert.ok(after.length > 0 && after.length < n);
    assert.ok(!after.includes('Center on Galaxy'));
    assert.equal(h.input.getAttribute('aria-activedescendant'), `cgs-palette-opt-${Math.max(0, Math.min(n - 1, after.length - 1))}`);
  });
});
