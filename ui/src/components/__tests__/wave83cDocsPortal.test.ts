import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import type { CommandPaletteActions } from '../CommandPalette';
import type { ScaleRailActions } from '../ScaleRail';

const REPO_ROOT = resolve(process.cwd(), '..');

function readRepoFile(rel: string): string {
  return readFileSync(resolve(REPO_ROOT, rel), 'utf8');
}

describe('Wave 83C: Searchable Documentation Portal UI & Static Site Integration', () => {
  it('exposes onOpenDocs in ScaleRailActions and CommandPaletteActions and wires both in main.ts', () => {
    const railKey: keyof ScaleRailActions = 'onOpenDocs';
    const paletteKey: keyof CommandPaletteActions = 'onOpenDocs';
    assert.equal(railKey, 'onOpenDocs');
    assert.equal(paletteKey, 'onOpenDocs');

    const railSrc = readRepoFile('ui/src/components/ScaleRail.ts');
    assert.ok(railSrc.includes('data-rail-util="open-docs"'), 'ScaleRail must render open-docs button');
    assert.ok(
      railSrc.includes('data-tooltip="Open Searchable Documentation (/docs)"'),
      'ScaleRail Docs button must use single unified data-tooltip',
    );
    const docsBtnMatch = railSrc.match(/<button[^>]*data-rail-util="open-docs"[^>]*>/);
    assert.ok(docsBtnMatch, 'open-docs button markup must exist');
    assert.ok(!docsBtnMatch[0].includes('title='), 'open-docs button must not have native title');
    assert.ok(!docsBtnMatch[0].includes('data-tip='), 'open-docs button must not have legacy data-tip');

    const paletteSrc = readRepoFile('ui/src/components/CommandPalette.ts');
    assert.ok(
      paletteSrc.includes("'Open Documentation Portal (/docs)'"),
      'CommandPalette must register Open Documentation Portal (/docs)',
    );
    assert.ok(
      paletteSrc.includes('this.extraActions.onOpenDocs'),
      'CommandPalette must invoke extraActions.onOpenDocs',
    );

    const mainSrc = readRepoFile('ui/src/main.ts');
    assert.ok(mainSrc.includes('const openDocsPortal ='), 'main.ts must define openDocsPortal');
    assert.ok(mainSrc.includes("id: 'docs-portal'"), 'openDocsPortal must open docs-portal floating window');
    assert.ok(
      (mainSrc.match(/onOpenDocs:\s*\(\)\s*=>\s*openDocsPortal\(\)/g) ?? []).length >= 2,
      'main.ts must wire onOpenDocs in both ScaleRail and CommandPalette',
    );
  });

  it('ships zero-CDN docs-site/ assets with full-text search and copy-code controls', () => {
    const html = readRepoFile('docs-site/index.html');
    const css = readRepoFile('docs-site/styles.css');
    const js = readRepoFile('docs-site/docs.js');

    assert.ok(html.includes('id="docs-search"'), 'docs-site/index.html must include search input');
    assert.ok(html.includes('id="docs-sidebar"'), 'docs-site/index.html must include sidebar TOC');
    assert.ok(css.includes('--bg-sidebar: #171717'), 'docs-site/styles.css must use calm graphite dark surface');
    assert.ok(css.includes('--bg-main: #ffffff'), 'docs-site/styles.css must include warm-neutral light surface');
    assert.ok(js.includes('buildSearchIndex'), 'docs-site/docs.js must include full-text search index');
    assert.ok(js.includes('copy-btn'), 'docs-site/docs.js must attach copy-code buttons');
  });

  it('Wave 86A: includes searchable macOS Desktop (.dmg + xattr -cr) and Offline-First Packs (CGSPACK1 + 3-tier LOD) guides with zero CDN/title/dots', () => {
    const html = readRepoFile('docs-site/index.html');
    const css = readRepoFile('docs-site/styles.css');
    const js = readRepoFile('docs-site/docs.js');

    // Zero external CDN, zero middle dots/bullets, zero raw title= attributes
    for (const [name, content] of [
      ['index.html', html],
      ['styles.css', css],
      ['docs.js', js],
    ] as const) {
      assert.ok(!content.includes('\u00b7'), `${name} must not contain middle dot U+00B7`);
      assert.ok(!content.includes('\u2022'), `${name} must not contain bullet U+2022`);
      for (const cdn of ['cdn.jsdelivr.net', 'unpkg.com', 'cdnjs.cloudflare.com', 'fonts.googleapis.com']) {
        assert.ok(!content.includes(cdn), `${name} must not reference external CDN ${cdn}`);
      }
    }
    assert.ok(!/\btitle=/.test(html), 'docs-site/index.html must not contain raw HTML title= attributes');

    // macOS & Desktop Installation Guide markers + TOC link
    assert.ok(html.includes('href="#macos-desktop-install"'), 'Sidebar TOC must link to #macos-desktop-install');
    assert.ok(html.includes('id="macos-desktop-install"'), 'index.html must contain #macos-desktop-install');
    assert.ok(html.includes('./scripts/build-macos-dmg.sh'), 'macOS guide must document ./scripts/build-macos-dmg.sh');
    assert.ok(html.includes('xattr -cr'), 'macOS guide must document Gatekeeper xattr -cr note');
    assert.ok(html.includes('GitHub Releases'), 'macOS guide must mention GitHub Releases .dmg');

    // Offline-First Packs (CGSPACK1) & Google-Earth Progressive LOD Guide markers + TOC links
    assert.ok(html.includes('href="#offline-packs-lod"'), 'Sidebar TOC must link to #offline-packs-lod');
    assert.ok(html.includes('id="offline-packs-lod"'), 'index.html must contain #offline-packs-lod');
    assert.ok(html.includes('id="lod-tier-architecture"'), 'index.html must contain #lod-tier-architecture');
    assert.ok(html.includes('id="cgspack1-format"'), 'index.html must contain #cgspack1-format');
    assert.ok(html.includes('CGSPACK1'), 'Offline guide must document CGSPACK1 format');
    assert.ok(html.includes('.cgs-pack'), 'Offline guide must document local .cgs-pack cache');
    assert.ok(
      html.includes('scripts/build_offline_preview_pack.py'),
      'Offline guide must document scripts/build_offline_preview_pack.py'
    );
    assert.ok(
      html.includes('cgs serve --snapshot demo-cgm'),
      'Offline guide must document valid cgs serve --snapshot invocation'
    );
    assert.ok(
      !html.includes('CGS_SNAPSHOT=demo-cgm cgs serve'),
      'Offline guide must not document unsupported CGS_SNAPSHOT env var with cgs serve'
    );
    assert.ok(html.includes('&lt;1 ms'), 'Offline guide must document Tier 1 <1 ms instant prior');
    assert.ok(html.includes('~15 MB'), 'Offline guide must document ~15 MB 64^3 preview pack');
    assert.ok(html.includes('256&sup3;'), 'Offline guide must document Tier 2 256^3 local cache');
    assert.ok(html.includes('Hugging Face'), 'Offline guide must document Tier 3 on-demand Hugging Face streaming');

    // docs.js search engine indexes subsection data-keywords and supports searchEntries + ?q= deep links
    assert.ok(js.includes("h3.getAttribute('data-keywords')"), 'docs.js must index subsection data-keywords');
    assert.ok(js.includes('function searchEntries('), 'docs.js must define searchEntries helper');
    assert.ok(js.includes('window.HaloSightDocsSearch'), 'docs.js must expose HaloSightDocsSearch');
    assert.ok(js.includes("replace(/'/g, '&#39;')"), 'docs.js escapeHtml must escape single quotes');
    assert.ok(
      js.includes('`${prefix}${highlightTerms(raw, terms)}${suffix}`'),
      'docs.js makeSnippet must highlight raw text before wrapping synthetic ellipsis',
    );
  });

  it('Wave 86A: aligns secondary view stylesheets (2D Maps, Spectra, Analysis, Data Explorer) to Calm Graphite tokens without #000000 surfaces', () => {
    const obs2d = readRepoFile('ui/src/styles/observatory-2d-inspector.css');
    const spectra = readRepoFile('ui/src/styles/spectra-observatory.css');
    const scaling = readRepoFile('ui/src/styles/scaling-explorer-modal.css');
    const hdf5 = readRepoFile('ui/src/styles/hdf5-modal.css');

    for (const [name, content] of [
      ['observatory-2d-inspector.css', obs2d],
      ['spectra-observatory.css', spectra],
      ['scaling-explorer-modal.css', scaling],
      ['hdf5-modal.css', hdf5],
    ] as const) {
      assert.ok(
        !/background(?:-color)?\s*:\s*(?:#000(?:000)?\b|rgb\(\s*0\s*,\s*0\s*,\s*0\s*\))/i.test(content),
        `${name} must not use pure #000000 backgrounds`,
      );
      assert.ok(content.includes('var(--border-subtle)'), `${name} should use var(--border-subtle)`);
    }

    assert.ok(!obs2d.includes('rgba(6, 9, 15, 0.62)'), 'observatory-2d-inspector.css must replace dark navy scrim');
    assert.ok(!spectra.includes('rgba(14, 17, 25, 0.92)'), 'spectra-observatory.css must replace dark navy subset badge');
    assert.ok(!spectra.includes('rgba(20, 18, 13, 0.94)'), 'spectra-observatory.css must replace dark hardcoded caliper badge');
    assert.ok(!hdf5.includes('background: rgba(0, 0, 0, 0.22)'), 'hdf5-modal.css must use var(--bg-canvas) on filter input');
  });

  it('Wave 93C: documents Astro-3DGS/CGSSPLT1, yt 2D Maps/DS9 .reg/Blink, and Literature/CLOUDY c23.01/IFU with searchable zero-CDN hygiene', () => {
    const html = readRepoFile('docs-site/index.html');
    const css = readRepoFile('docs-site/styles.css');
    const js = readRepoFile('docs-site/docs.js');

    // Strict hygiene: zero CDN, zero raw title=, zero middle dots/bullets, zero emojis
    const emojiRe = /[\u{1F300}-\u{1FAFF}\u2600-\u27BF]/u;
    for (const [name, content] of [
      ['index.html', html],
      ['styles.css', css],
      ['docs.js', js],
    ] as const) {
      assert.ok(!emojiRe.test(content), `${name} must not contain emojis`);
      assert.ok(!content.includes('\u00b7'), `${name} must not contain middle dot U+00B7`);
      assert.ok(!content.includes('\u2022'), `${name} must not contain bullet U+2022`);
      for (const cdn of ['cdn.jsdelivr.net', 'unpkg.com', 'cdnjs.cloudflare.com', 'fonts.googleapis.com']) {
        assert.ok(!content.includes(cdn), `${name} must not reference external CDN ${cdn}`);
      }
    }
    assert.ok(!/\btitle=/.test(html), 'docs-site/index.html must not contain raw HTML title= attributes');

    // Section 1: Astro-3DGS & Progressive CGSSPLT1 Packs
    for (const id of ['astro-3dgs', 'astro-3dgs-physics', 'cgssplt1-packs']) {
      assert.ok(html.includes(`href="#${id}"`), `Sidebar TOC must link to #${id}`);
      assert.ok(html.includes(`id="${id}"`), `index.html must contain #${id}`);
    }
    assert.ok(html.includes('CGSSPLT1'), 'Astro-3DGS section must document CGSSPLT1');
    assert.ok(html.includes('Beer-Lambert'), 'Astro-3DGS section must document Beer-Lambert dust mode');
    assert.ok(html.includes('Optically-Thin'), 'Astro-3DGS section must document optically-thin additive mode');
    assert.ok(html.includes('strictly training-free'), 'Astro-3DGS section must clarify training-free scope');
    assert.ok(
      html.includes('real-time 3D and 2D rendering only'),
      'Astro-3DGS section must restrict scope to real-time 3D and 2D rendering only',
    );
    assert.ok(
      html.includes('native simulation particles and Voronoi cells'),
      'Astro-3DGS section must clarify 1D spectroscopy uses native simulation particles/Voronoi cells',
    );
    assert.ok(html.includes('modeling degeneracy'), 'Astro-3DGS section must explain avoiding modeling degeneracy');
    assert.ok(!html.includes('Analytical 1D Sightlines'), 'Astro-3DGS must not claim 1D spectroscopy on splats');
    assert.ok(!html.includes('custom camera axes'), 'ProjectionPlot must not advertise unsupported custom axes');
    assert.ok(!html.includes('single-step forward/backward'), 'Frame Blink must not advertise nonexistent step controls');
    assert.ok(!html.includes('"snr":20.0'), 'IFU example must not pass ignored snr parameter');
    assert.ok(html.includes('"exposure_time_s":3600.0'), 'IFU example must use supported SyntheticIfuRequest fields');

    // Section 2: yt-Grade 2D Maps, SAOImage DS9 .reg Regions & Frame Blink
    for (const id of ['maps-ds9-blink', 'yt-2d-maps', 'ds9-regions-blink']) {
      assert.ok(html.includes(`href="#${id}"`), `Sidebar TOC must link to #${id}`);
      assert.ok(html.includes(`id="${id}"`), `index.html must contain #${id}`);
    }
    assert.ok(html.includes('ProjectionPlot'), '2D Maps section must document ProjectionPlot');
    assert.ok(html.includes('SlicePlot'), '2D Maps section must document SlicePlot');
    assert.ok(html.includes('DS9 v4.1'), 'DS9 section must document DS9 v4.1 .reg support');
    assert.ok(html.includes('Frame Blink'), 'DS9 section must document Frame Blink');

    // Section 3: Structured Literature Table Ingestion & CLOUDY c23.01 / Multi-Instrument IFU
    for (const id of ['literature-cloudy-ifu', 'literature-table-ingestion', 'cloudy-c23-grid', 'multi-instrument-ifu']) {
      assert.ok(html.includes(`href="#${id}"`), `Sidebar TOC must link to #${id}`);
      assert.ok(html.includes(`id="${id}"`), `index.html must contain #${id}`);
    }
    assert.ok(html.includes('Markdown pipe-table'), 'Literature section must document Markdown table ingestion');
    assert.ok(html.includes('CSV/TSV'), 'Literature section must document CSV/TSV ingestion');
    assert.ok(html.includes('c23.01'), 'CLOUDY section must document c23.01 external HDF5 grid loader');
    assert.ok(html.includes('grid_ions.hdf5'), 'CLOUDY section must document grid_ions.hdf5');
    assert.ok(html.includes('/api/science/synthetic-ifu'), 'IFU section must document /api/science/synthetic-ifu');
    for (const inst of ['MUSE', 'KCWI', 'JWST/NIRSpec', 'XRISM/Resolve']) {
      assert.ok(html.includes(inst), `IFU section must document ${inst}`);
    }

    // Search engine normalization + direct search helper in docs.js
    assert.ok(js.includes('function normalizeSearchText('), 'docs.js must define normalizeSearchText');
    assert.ok(js.includes('search: (query) => searchEntries(query, searchIndex)'), 'HaloSightDocsSearch must expose search()');
  });
});
