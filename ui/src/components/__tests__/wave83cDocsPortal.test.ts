import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Window } from 'happy-dom';
import { store } from '../../state/store';
import { withDom } from '../../test/domHarness';
import { readRepoFile, withDocsSite, type MountedDocs } from '../../test/docsSite';
import { CommandPalette } from '../CommandPalette';
import { ScaleRail } from '../ScaleRail';

const CDN_HOSTS = ['cdn.jsdelivr.net', 'unpkg.com', 'cdnjs.cloudflare.com', 'fonts.googleapis.com'];

/** Rendered text of a doc section, or of an h3 subsection up to the next heading. */
function sectionText(d: MountedDocs, id: string): string {
  const el = d.doc.getElementById(id);
  assert.ok(el, `#${id} must exist`);
  if (el.tagName !== 'H3') return el.textContent ?? '';
  const parts = [el.textContent ?? ''];
  for (let n = el.nextElementSibling; n && n.tagName !== 'H2' && n.tagName !== 'H3'; n = n.nextElementSibling) {
    parts.push(n.textContent ?? '');
  }
  return parts.join(' ');
}

function assertTocTarget(d: MountedDocs, id: string): void {
  assert.ok(d.doc.querySelector(`#docs-sidebar a[href="#${id}"]`), `Sidebar TOC must link to #${id}`);
  assert.ok(d.doc.getElementById(id), `#${id} must exist`);
}

function searchIds(d: MountedDocs, q: string): string[] {
  return d.search.search(q).map((r) => r.entry.id);
}

/** Static asset hygiene for the shipped docs files and the rendered page. */
function assertHygiene(d: MountedDocs): void {
  const emojiRe = /[\u{1F300}-\u{1FAFF}\u2600-\u27BF]/u;
  const text = d.doc.body.textContent ?? '';
  assert.ok(!text.includes('\u00b7') && !text.includes('\u2022'), 'rendered docs must not show middle dots or bullets');
  assert.ok(!emojiRe.test(text), 'rendered docs must not show emoji');
  assert.equal(d.doc.querySelectorAll('[title]').length, 0, 'use data-tooltip, not title=');
  for (const el of Array.from(d.doc.querySelectorAll('link[href], script[src], img[src]'))) {
    const ref = el.getAttribute('href') ?? el.getAttribute('src') ?? '';
    assert.ok(!CDN_HOSTS.some((h) => ref.includes(h)), `docs page must not load ${ref}`);
  }
  for (const file of ['docs-site/styles.css', 'docs-site/docs.js']) {
    const content = readRepoFile(file);
    assert.ok(!content.includes('\u00b7') && !content.includes('\u2022') && !emojiRe.test(content), `${file} hygiene`);
    for (const h of CDN_HOSTS) assert.ok(!content.includes(h), `${file} must not reference ${h}`);
  }
}

describe('Wave 83C: Searchable Documentation Portal UI & Static Site Integration (mounted)', () => {
  it('opens the docs portal from the ScaleRail button and the Command Palette action', async () => {
    await withDom(async ({ window, document }) => {
      let railCalls = 0;
      const rail = new ScaleRail({ onOpenDocs: () => railCalls++ });
      document.body.appendChild(rail.el);
      const btn = rail.el.querySelector<HTMLButtonElement>('[data-rail-util="open-docs"]')!;
      assert.ok(btn, 'ScaleRail renders an open-docs button');
      assert.equal(btn.getAttribute('data-tooltip'), 'Open Searchable Documentation (/docs)');
      assert.equal(btn.hasAttribute('title'), false, 'no native title tooltip');
      assert.equal(btn.hasAttribute('data-tip'), false, 'no legacy data-tip tooltip');
      btn.click();
      assert.equal(railCalls, 1, 'clicking the rail button opens the docs portal');

      let paletteCalls = 0;
      const palette = new CommandPalette(() => {}, { onOpenDocs: () => paletteCalls++ });
      document.body.appendChild(palette.el);
      try {
        store.patch({ paletteOpen: true });
        await new Promise((r) => setTimeout(r, 25));
        const input = palette.el.querySelector<HTMLInputElement>('.palette-input')!;
        input.value = 'documentation portal';
        input.dispatchEvent(new window.Event('input', { bubbles: true }) as unknown as Event);
        const row = Array.from(palette.el.querySelectorAll<HTMLButtonElement>('.palette-row')).find((r) =>
          (r.textContent ?? '').includes('Open Documentation Portal (/docs)'),
        );
        assert.ok(row, 'palette lists "Open Documentation Portal (/docs)"');
        row.click();
        assert.equal(paletteCalls, 1, 'running the palette action opens the docs portal');
      } finally {
        store.patch({ paletteOpen: false });
      }
    });

    // Residual source check: main.ts cannot be mounted in a unit test.
    const mainSrc = readRepoFile('ui/src/main.ts');
    assert.ok(mainSrc.includes("id: 'docs-portal'"), 'openDocsPortal opens the docs-portal floating window');
    assert.ok((mainSrc.match(/onOpenDocs:\s*\(\)\s*=>\s*openDocsPortal\(\)/g) ?? []).length >= 2);
  });

  it('serves a zero-CDN docs page with sidebar TOC, full-text search, copy-code buttons and calm graphite tokens', async () => {
    await withDocsSite((d) => {
      assert.ok(d.doc.getElementById('docs-search'));
      assert.ok(d.doc.getElementById('docs-sidebar'));
      const blocks = d.doc.querySelectorAll('.code-block').length;
      assert.ok(blocks > 0);
      assert.equal(d.doc.querySelectorAll('.code-block .copy-btn').length, blocks, 'every code block gets a copy button');
      assert.ok(searchIds(d, 'install').length > 0, 'full-text search returns results');

      const root = d.doc.documentElement;
      const varOf = (name: string) => d.win.getComputedStyle(root as never).getPropertyValue(name).trim();
      root.setAttribute('data-theme', 'dark');
      assert.equal(varOf('--bg-sidebar'), '#171717', 'calm graphite dark sidebar');
      root.setAttribute('data-theme', 'light');
      assert.equal(varOf('--bg-main'), '#ffffff', 'warm-neutral light main surface');
      assertHygiene(d);
    });
  });

  it('Wave 86A: documents macOS desktop (.dmg + xattr -cr) and offline packs (CGSPACK1 + 3-tier LOD), all searchable', async () => {
    await withDocsSite((d) => {
      assertTocTarget(d, 'macos-desktop-install');
      const mac = sectionText(d, 'macos-desktop-install');
      for (const s of ['./scripts/build-macos-dmg.sh', 'xattr -cr', 'GitHub Releases']) assert.ok(mac.includes(s), `macOS guide: ${s}`);
      assert.ok(searchIds(d, 'xattr gatekeeper').includes('macos-desktop-install'), 'h3 data-keywords are searchable');

      assertTocTarget(d, 'offline-packs-lod');
      for (const id of ['lod-tier-architecture', 'cgspack1-format']) assert.ok(d.doc.getElementById(id), `#${id}`);
      const offline = sectionText(d, 'offline-packs-lod');
      for (const s of [
        'CGSPACK1',
        '.cgs-pack',
        'scripts/build_offline_preview_pack.py',
        'cgs serve --snapshot demo-cgm',
        '<1 ms',
        '~15 MB',
        '256\u00b3',
        'Hugging Face',
      ]) {
        assert.ok(offline.includes(s), `offline guide: ${s}`);
      }
      assert.ok(!offline.includes('CGS_SNAPSHOT=demo-cgm cgs serve'), 'no unsupported CGS_SNAPSHOT env var');
      assert.ok(searchIds(d, 'CGSPACK1').some((id) => ['offline-packs-lod', 'cgspack1-format'].includes(id)));

      // Search UI: typed queries render highlighted, escaped snippets.
      const input = d.doc.getElementById('docs-search') as HTMLInputElement;
      input.value = "xattr '<b>";
      input.dispatchEvent(new d.win.Event('input', { bubbles: true }) as unknown as Event);
      const results = d.doc.getElementById('search-results')!;
      assert.equal(results.querySelector('b'), null, 'query text must be escaped, not parsed as markup');
      // The query is never rendered, so also check doc text like "/api/toolkits/<slug>/run" renders as text, not markup.
      input.value = 'slug';
      input.dispatchEvent(new d.win.Event('input', { bubbles: true }) as unknown as Event);
      assert.equal(results.querySelector('slug'), null, 'snippet text must be escaped, not parsed as markup');
      assert.ok((results.textContent ?? '').includes('<slug>'), 'escaped snippet shows the literal <slug>');
      // Residual source check: a raw ' only breaks single-quoted attributes, which the templates do not use, so the DOM cannot show it.
      assert.ok(readRepoFile('docs-site/docs.js').includes("replace(/'/g, '&#39;')"), 'docs.js escapeHtml must escape single quotes');
      input.value = 'xattr';
      input.dispatchEvent(new d.win.Event('input', { bubbles: true }) as unknown as Event);
      assert.ok(results.querySelector('mark'), 'matched terms are highlighted');
      assertHygiene(d);
    });
  });

  it('Wave 86A: secondary view stylesheets use Calm Graphite tokens without pure-black surfaces', async () => {
    const win = new Window();
    try {
      for (const file of [
        'observatory-2d-inspector.css',
        'spectra-observatory.css',
        'scaling-explorer-modal.css',
        'hdf5-modal.css',
      ]) {
        const style = win.document.createElement('style');
        style.textContent = readRepoFile(`ui/src/styles/${file}`);
        win.document.head.appendChild(style);
        const decls = Array.from(style.sheet!.cssRules)
          .flatMap((r) => {
            const rule = r as unknown as CSSStyleRule & { cssRules?: CSSRuleList };
            return rule.style ? [rule] : Array.from(rule.cssRules ?? []).map((x) => x as unknown as CSSStyleRule);
          })
          .filter((r) => r.style);
        for (const r of decls) {
          const bg = `${r.style.backgroundColor} ${r.style.background}`.toLowerCase();
          assert.ok(!/#000(000)?\b|rgb\(\s*0,\s*0,\s*0\s*\)(?!\s*,)/.test(bg), `${file} ${r.selectorText}: pure black background`);
        }
        const cssText = decls.map((r) => r.style.cssText).join(';');
        assert.ok(cssText.includes('var(--border-subtle)'), `${file} should use var(--border-subtle)`);
        const banned: Record<string, string[]> = {
          'observatory-2d-inspector.css': ['rgba(6, 9, 15, 0.62)'],
          'spectra-observatory.css': ['rgba(14, 17, 25, 0.92)', 'rgba(20, 18, 13, 0.94)'],
          'hdf5-modal.css': ['rgba(0, 0, 0, 0.22)'],
        };
        for (const c of banned[file] ?? []) assert.ok(!cssText.includes(c), `${file} must not use ${c}`);
      }
    } finally {
      await win.happyDOM.close();
    }
  });

  it('Wave 93C: documents Astro-3DGS/CGSSPLT1, yt 2D Maps/DS9 .reg/Blink, and Literature/CLOUDY c23.01/IFU, all searchable', async () => {
    await withDocsSite((d) => {
      for (const id of ['astro-3dgs', 'astro-3dgs-physics', 'cgssplt1-packs']) assertTocTarget(d, id);
      const gs = sectionText(d, 'astro-3dgs');
      for (const s of [
        'CGSSPLT1',
        'Beer-Lambert',
        'Optically-Thin',
        'strictly training-free',
        'real-time 3D and 2D rendering only',
        'native simulation particles and Voronoi cells',
        'modeling degeneracy',
      ]) {
        assert.ok(gs.includes(s), `Astro-3DGS section: ${s}`);
      }
      const all = d.doc.body.textContent ?? '';
      for (const s of ['Analytical 1D Sightlines', 'custom camera axes', 'single-step forward/backward', '"snr":20.0']) {
        assert.ok(!all.includes(s), `docs must not claim: ${s}`);
      }
      assert.ok(all.includes('"exposure_time_s":3600.0'), 'IFU example uses SyntheticIfuRequest fields');

      for (const id of ['maps-ds9-blink', 'yt-2d-maps', 'ds9-regions-blink']) assertTocTarget(d, id);
      const maps = sectionText(d, 'maps-ds9-blink');
      for (const s of ['ProjectionPlot', 'SlicePlot', 'DS9 v4.1', 'Frame Blink']) assert.ok(maps.includes(s), `2D maps section: ${s}`);

      for (const id of ['literature-cloudy-ifu', 'literature-table-ingestion', 'cloudy-c23-grid', 'multi-instrument-ifu']) {
        assertTocTarget(d, id);
      }
      const lit = sectionText(d, 'literature-cloudy-ifu');
      for (const s of [
        'Markdown pipe-table',
        'CSV/TSV',
        'c23.01',
        'grid_ions.hdf5',
        '/api/science/synthetic-ifu',
        'MUSE',
        'KCWI',
        'JWST/NIRSpec',
        'XRISM/Resolve',
      ]) {
        assert.ok(lit.includes(s), `literature/CLOUDY/IFU section: ${s}`);
      }

      // normalizeSearchText: case and punctuation do not change what search finds.
      assert.ok(searchIds(d, 'CLOUDY C23.01').includes('cloudy-c23-grid'));
      assert.deepEqual(searchIds(d, 'ds9 regions'), searchIds(d, 'DS9  Regions'));
      assertHygiene(d);
    });
  });
});
