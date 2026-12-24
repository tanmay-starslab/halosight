// Source-level on purpose: audits the static docs-site HTML (tool counts, TOC links, contrast), which is a page and not a component; it already parses the page with happy-dom; real behaviour covered by docsSiteRuntime.test.ts (mounts the page) and the docs-site build.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { Window } from 'happy-dom';

const REPO_ROOT = resolve(process.cwd(), '..');

function readRepo(relPath: string): string {
  return readFileSync(resolve(REPO_ROOT, relPath), 'utf8');
}

interface SearchEntry {
  id: string;
  title: string;
  section: string;
  keywords: string;
  text: string;
}

interface DocsSearchApi {
  search: (query: string) => Array<{ entry: SearchEntry; score: number }>;
  getIndex: () => SearchEntry[];
}

function mountDocsSite(url = 'http://127.0.0.1:8790/docs/', opts?: { width?: number; height?: number }) {
  const html = readRepo('docs-site/index.html');
  const js = readRepo('docs-site/docs.js');
  const win = new Window({
    url,
    width: opts?.width ?? 1280,
    height: opts?.height ?? 800,
  });
  win.document.write(html);
  win.document.close();
  win.eval(js);
  return {
    win,
    doc: win.document,
    searchApi: (win as unknown as { HaloSightDocsSearch: DocsSearchApi }).HaloSightDocsSearch,
    close: () => {
      try {
        void win.happyDOM.close();
      } catch {
        // ignore close errors
      }
    },
  };
}

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '').trim();
  assert.equal(clean.length, 6, `Expected 6-digit hex color, got "${hex}"`);
  return [
    Number.parseInt(clean.slice(0, 2), 16),
    Number.parseInt(clean.slice(2, 4), 16),
    Number.parseInt(clean.slice(4, 6), 16),
  ];
}

function relativeLuminance([r, g, b]: [number, number, number]): number {
  const lin = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function contrastRatio(a: [number, number, number], b: [number, number, number]): number {
  const l1 = relativeLuminance(a);
  const l2 = relativeLuminance(b);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function extractCssBlock(css: string, selector: string): string {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = css.match(new RegExp(`(?:^|[}\\s])${esc}\\s*\\{([^}]*)\\}`));
  assert.ok(m, `Expected CSS rule for "${selector}"`);
  return m[1];
}

function extractCssVar(block: string, varName: string): string {
  const m = block.match(new RegExp(`${varName}\\s*:\\s*([^;]+);`));
  assert.ok(m, `Missing CSS variable ${varName}`);
  return m[1].trim();
}

describe('docs-site: search index coverage, keyboard shortcuts, mobile responsiveness, and contrast', () => {
  it('indexes all 46 toolkits, 34 CLI subcommands, and 56 MCP tools without concatenated tag tokens', () => {
    const { doc, searchApi, close } = mountDocsSite();
    try {
      // The words of the word list are indexed too; they have no table-of-contents link of their own.
      const index = searchApi.getIndex().filter((e) => !e.id.startsWith('word-'));
      assert.equal(index.length, 44, 'Expected all 44 section/subsection entries indexed');

      // 1-to-1 match between TOC links and search index entries, zero broken anchors
      const tocIds = Array.from(doc.querySelectorAll('.toc-link')).map((a) =>
        (a.getAttribute('href') ?? '').replace(/^#/, ''),
      );
      const indexedIds = new Set(index.map((e) => e.id));
      assert.deepEqual(
        tocIds.filter((id) => !indexedIds.has(id)),
        [],
        'Every TOC target must be indexed in HaloSightDocsSearch',
      );
      for (const a of Array.from(doc.querySelectorAll('a[href^="#"]'))) {
        const id = (a.getAttribute('href') ?? '').slice(1);
        assert.ok(id && doc.getElementById(id), `Broken internal anchor "#${id}" in docs-site/index.html`);
      }

      // All 46 canonical toolkits searchable and ranked in top 12 for #dual-engine-toolkits
      const sdkPy = readRepo('python/cgs_client/cgs_client/client.py');
      const slugsMatch = sdkPy.match(/CANONICAL_TOOLKIT_SLUGS[\s\S]*?=\s*[(\[]([\s\S]*?)[)\]]/);
      assert.ok(slugsMatch, 'Expected CANONICAL_TOOLKIT_SLUGS in client.py');
      const toolkits = [...slugsMatch[1].matchAll(/["']([^"']+)["']/g)].map((m) => m[1]);
      assert.equal(toolkits.length, 46);
      for (const tk of toolkits) {
        const top12 = searchApi
          .search(tk)
          .slice(0, 12)
          .map((r) => r.entry.id);
        assert.ok(top12.includes('dual-engine-toolkits'), `Toolkit "${tk}" missing from top 12 search results`);
      }

      // All 34 CLI subcommands searchable and separated by whitespace in indexed text
      const cliEntry = index.find((e) => e.id === 'cgs-cli');
      assert.ok(cliEntry, 'Expected #cgs-cli search entry');
      const cliTags = Array.from(doc.querySelectorAll('[aria-label="All 34 cgs-cli subcommands"] .tag')).map(
        (el) => el.textContent?.trim() ?? '',
      );
      assert.equal(cliTags.length, 34);
      for (const cmd of cliTags) {
        const top12 = searchApi
          .search(cmd)
          .slice(0, 12)
          .map((r) => r.entry.id);
        assert.ok(top12.includes('cgs-cli'), `CLI subcommand "${cmd}" missing from top 12 search results`);
        assert.ok(
          cliEntry.text.split(/\s+/).includes(cmd),
          `CLI subcommand "${cmd}" must appear as a space-delimited token in #cgs-cli indexed text`,
        );
      }

      // All 56 MCP tools searchable and separated by whitespace in indexed text
      const mcpEntry = index.find((e) => e.id === 'mcp-server');
      assert.ok(mcpEntry, 'Expected #mcp-server search entry');
      const mcpTags = Array.from(doc.querySelectorAll('[aria-label="All 56 MCP server tools"] .tag')).map(
        (el) => el.textContent?.trim() ?? '',
      );
      assert.equal(mcpTags.length, 56);
      for (const tool of mcpTags) {
        const top12 = searchApi
          .search(tool)
          .slice(0, 12)
          .map((r) => r.entry.id);
        assert.ok(top12.includes('mcp-server'), `MCP tool "${tool}" missing from top 12 search results`);
        assert.ok(
          mcpEntry.text.split(/\s+/).includes(tool),
          `MCP tool "${tool}" must appear as a space-delimited token in #mcp-server indexed text`,
        );
      }
    } finally {
      close();
    }
  });

  it('handles /, Ctrl/Meta+K, ignores modified / chords, and closes results on Escape from result buttons', () => {
    const { win, doc, close } = mountDocsSite();
    try {
      const searchInput = doc.getElementById('docs-search') as unknown as {
        value: string;
        focus: () => void;
        blur: () => void;
        getAttribute: (name: string) => string | null;
        dispatchEvent: (ev: unknown) => boolean;
      } | null;
      const resultsEl = doc.getElementById('search-results') as unknown as {
        hidden: boolean;
        querySelector: (sel: string) => { focus: () => void; dispatchEvent: (ev: unknown) => boolean } | null;
      } | null;
      assert.ok(searchInput && resultsEl);

      // Modified '/' chords must NOT steal focus
      for (const mods of [{ ctrlKey: true }, { metaKey: true }, { altKey: true }]) {
        searchInput.blur();
        doc.body.dispatchEvent(new win.KeyboardEvent('keydown', { key: '/', bubbles: true, ...mods }));
        assert.notEqual(
          doc.activeElement as unknown,
          searchInput,
          `Modified / (${JSON.stringify(mods)}) must not focus search`,
        );
      }

      // Unmodified '/' focuses search
      doc.body.dispatchEvent(new win.KeyboardEvent('keydown', { key: '/', bubbles: true }));
      assert.equal(doc.activeElement as unknown, searchInput);

      // Ctrl+K focuses search
      searchInput.blur();
      doc.body.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }));
      assert.equal(doc.activeElement as unknown, searchInput);

      // Run a search and verify Escape on a focused .search-result-item closes the dropdown and refocuses input
      searchInput.value = 'voigtfit';
      searchInput.dispatchEvent(new win.Event('input', { bubbles: true }));
      assert.equal(resultsEl.hidden, false);
      const firstResult = resultsEl.querySelector('.search-result-item');
      assert.ok(firstResult, 'Expected search result item for "voigtfit"');
      firstResult.focus();
      firstResult.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      assert.equal(resultsEl.hidden, true, 'Escape on a focused search result must close #search-results');
      assert.equal(searchInput.getAttribute('aria-expanded'), 'false');
      assert.equal(doc.activeElement as unknown, searchInput);
      assert.equal(searchInput.value, 'voigtfit', 'Escape from result button should preserve query for editing');
    } finally {
      close();
    }
  });

  it('syncs active sidebar TOC item when loaded with an initial URL hash', () => {
    const { doc, close } = mountDocsSite('http://127.0.0.1:8790/docs/#dual-engine-toolkits');
    try {
      const activeLinks = Array.from(doc.querySelectorAll('.toc-link.is-active'));
      assert.equal(activeLinks.length, 1);
      assert.equal(activeLinks[0].getAttribute('href'), '#dual-engine-toolkits');
      assert.equal(activeLinks[0].getAttribute('aria-current'), 'location');
    } finally {
      close();
    }
  });

  it('enforces mobile overflow guards, reduced-motion rules, and WCAG AA >=4.5:1 dark/light contrast', () => {
    const css = readRepo('docs-site/styles.css');
    const js = readRepo('docs-site/docs.js');

    // Mobile overflow & reduced-motion CSS/JS checks
    assert.match(extractCssBlock(css, 'code'), /\boverflow-wrap:\s*anywhere;/);
    assert.match(extractCssBlock(css, 'pre code'), /\boverflow-wrap:\s*normal;/);
    assert.match(extractCssBlock(css, '.search-results'), /\bmax-height:\s*min\(440px,\s*calc\(100vh\s*-\s*var\(--topbar-height\)\s*-\s*24px\)\);/);
    assert.match(css, /@media\s*\(max-width:\s*900px\)[\s\S]*?\.docs-sidebar\s*\{[^}]*max-width:\s*calc\(100vw\s*-\s*40px\);/);
    assert.match(css, /@media\s*\(prefers-reduced-motion:\s*reduce\)/);
    assert.ok(js.includes('(prefers-reduced-motion: reduce)'), 'docs.js must respect prefers-reduced-motion');

    // WCAG AA >= 4.5:1 contrast across dark and light themes
    const darkBlock = extractCssBlock(css, ':root');
    const lightBlock = extractCssBlock(css, ':root[data-theme="light"]');
    const fgVars = ['--text-primary', '--text-secondary', '--text-muted'];
    const bgVars = ['--bg-main', '--bg-sidebar', '--bg-elevated', '--bg-hover'];

    for (const [theme, block] of [
      ['dark', darkBlock],
      ['light', lightBlock],
    ] as const) {
      for (const fg of fgVars) {
        const fgRgb = hexToRgb(extractCssVar(block, fg));
        for (const bg of bgVars) {
          const bgRgb = hexToRgb(extractCssVar(block, bg));
          const ratio = contrastRatio(fgRgb, bgRgb);
          assert.ok(
            ratio >= 4.5,
            `[${theme}] ${fg} on ${bg} must meet WCAG AA >= 4.5:1, got ${ratio.toFixed(2)}:1`,
          );
        }
      }
      const accentRgb = hexToRgb(extractCssVar(block, '--accent'));
      for (const bg of ['--bg-main', '--bg-sidebar']) {
        const ratio = contrastRatio(accentRgb, hexToRgb(extractCssVar(block, bg)));
        assert.ok(
          ratio >= 4.5,
          `[${theme}] --accent on ${bg} must meet WCAG AA >= 4.5:1, got ${ratio.toFixed(2)}:1`,
        );
      }
    }
  });
});
