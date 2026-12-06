import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';

const REPO_ROOT = resolve(process.cwd(), '..');

function readRepoFile(rel: string): string {
  return readFileSync(resolve(REPO_ROOT, rel), 'utf8');
}

interface RGB {
  r: number;
  g: number;
  b: number;
}

function parseHexColor(hex: string): RGB {
  const clean = hex.replace('#', '').trim();
  assert.equal(clean.length, 6, `Expected 6-digit hex color, got "${hex}"`);
  return {
    r: Number.parseInt(clean.slice(0, 2), 16),
    g: Number.parseInt(clean.slice(2, 4), 16),
    b: Number.parseInt(clean.slice(4, 6), 16),
  };
}

function parseRgbaColor(rgba: string): { rgb: RGB; alpha: number } {
  const m = rgba.match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/i);
  assert.ok(m, `Expected rgb/rgba color, got "${rgba}"`);
  return {
    rgb: { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]) },
    alpha: m[4] === undefined ? 1 : Number(m[4]),
  };
}

function blendOver(fg: RGB, alpha: number, bg: RGB): RGB {
  return {
    r: fg.r * alpha + bg.r * (1 - alpha),
    g: fg.g * alpha + bg.g * (1 - alpha),
    b: fg.b * alpha + bg.b * (1 - alpha),
  };
}

function relativeLuminance({ r, g, b }: RGB): number {
  const lin = (c: number): number => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function contrastRatio(a: RGB, b: RGB): number {
  const l1 = relativeLuminance(a);
  const l2 = relativeLuminance(b);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function extractCssVar(block: string, varName: string): string {
  const re = new RegExp(`${varName}\\s*:\\s*([^;]+);`);
  const match = block.match(re);
  assert.ok(match, `Missing CSS variable ${varName}`);
  return match[1].trim();
}

describe('Issue #1741: /docs portal mobile layout, off-screen sidebar inertness, WCAG AA contrast & target sizes', () => {
  const html = readRepoFile('docs-site/index.html');
  const css = readRepoFile('docs-site/styles.css');
  const js = readRepoFile('docs-site/docs.js');

  it('prevents 390px brand/search overlap and enforces >=24px touch targets in CSS and HTML', () => {
    assert.match(
      html,
      /<a\s+class="brand-link"\s+href="#overview"\s+aria-label="HaloSight Docs"/,
      'brand-link must include aria-label so mobile icon-only view keeps accessible name',
    );
    assert.match(
      html,
      /id="menu-toggle"[^>]*aria-controls="docs-sidebar"/,
      'menu-toggle must reference docs-sidebar via aria-controls',
    );

    const topbarLeft = css.match(/\.topbar-left\s*\{([^}]*)\}/);
    assert.ok(topbarLeft && topbarLeft[1].includes('flex-shrink: 0'), '.topbar-left must set flex-shrink: 0');

    const topbarActions = css.match(/\.topbar-actions\s*\{([^}]*)\}/);
    assert.ok(topbarActions && topbarActions[1].includes('flex-shrink: 0'), '.topbar-actions must set flex-shrink: 0');

    const searchWrap = css.match(/\.search-wrap\s*\{([^}]*)\}/);
    assert.ok(searchWrap && searchWrap[1].includes('min-width: 0'), '.search-wrap must allow shrinking with min-width: 0');

    const menuBtn = css.match(/\n\.menu-btn\s*\{([^}]*)\}/);
    assert.ok(menuBtn, 'Expected standalone .menu-btn rule');
    assert.ok(menuBtn[1].includes('min-width: 34px'), '.menu-btn must enforce min-width: 34px');
    assert.ok(menuBtn[1].includes('flex-shrink: 0'), '.menu-btn must set flex-shrink: 0');

    const copyBtn = css.match(/\.copy-btn\s*\{([^}]*)\}/);
    assert.ok(copyBtn, 'Expected .copy-btn rule');
    assert.ok(copyBtn[1].includes('min-height: 24px'), '.copy-btn must enforce min-height: 24px');
    assert.ok(copyBtn[1].includes('min-width: 24px'), '.copy-btn must enforce min-width: 24px');

    const mobile520Idx = css.indexOf('@media (max-width: 520px)');
    assert.ok(mobile520Idx !== -1, 'Expected @media (max-width: 520px) responsive rule');
    const mobile520Block = css.slice(mobile520Idx);
    assert.match(mobile520Block, /\.brand-link span\s*\{[^}]*display:\s*none;/, 'Must hide .brand-link text label <= 520px');
    assert.match(mobile520Block, /\.brand-link\s*\{[^}]*min-width:\s*(?:2[4-9]|[3-9]\d)px;/, 'Icon-only .brand-link must stay >= 24px wide');
  });

  it('hides closed off-screen sidebar from visibility and pointer events below 900px', () => {
    const mobile900Idx = css.indexOf('@media (max-width: 900px)');
    assert.ok(mobile900Idx !== -1, 'Expected @media (max-width: 900px) responsive rule');
    const mobile900Block = css.slice(mobile900Idx);
    assert.match(
      mobile900Block,
      /\.docs-sidebar\s*\{[^}]*transform:\s*translateX\(-100%\);[^}]*visibility:\s*hidden;/,
      'Mobile .docs-sidebar must default to visibility: hidden when off-screen',
    );
    assert.match(
      mobile900Block,
      /\.docs-sidebar:not\(\.is-open\)\s*\{[^}]*visibility:\s*hidden;[^}]*pointer-events:\s*none;/,
      'Closed mobile .docs-sidebar:not(.is-open) must set visibility: hidden and pointer-events: none',
    );
    assert.match(
      mobile900Block,
      /\.docs-sidebar\.is-open\s*\{[^}]*transform:\s*translateX\(0\);[^}]*visibility:\s*visible;/,
      'Open mobile .docs-sidebar.is-open must restore visibility: visible',
    );
  });

  it('meets WCAG 1.4.3 AA (>= 4.5:1) contrast across Dark and Light themes', () => {
    const darkRootMatch = css.match(/:root\s*\{([^}]*)\}/);
    const lightRootMatch = css.match(/:root\[data-theme="light"\]\s*\{([^}]*)\}/);
    assert.ok(darkRootMatch && lightRootMatch, 'Expected both :root and :root[data-theme="light"] blocks');

    const darkBlock = darkRootMatch[1];
    const lightBlock = lightRootMatch[1];

    const darkMuted = parseHexColor(extractCssVar(darkBlock, '--text-muted'));
    const darkElevated = parseHexColor(extractCssVar(darkBlock, '--bg-elevated'));
    const darkHover = parseHexColor(extractCssVar(darkBlock, '--bg-hover'));
    assert.ok(
      contrastRatio(darkMuted, darkElevated) >= 4.5,
      `Dark --text-muted on --bg-elevated must be >= 4.5:1 (got ${contrastRatio(darkMuted, darkElevated).toFixed(2)})`,
    );
    assert.ok(
      contrastRatio(darkMuted, darkHover) >= 4.5,
      `Dark --text-muted on --bg-hover must be >= 4.5:1 (got ${contrastRatio(darkMuted, darkHover).toFixed(2)})`,
    );

    const lightAccent = parseHexColor(extractCssVar(lightBlock, '--accent'));
    const lightAccentSoft = parseRgbaColor(extractCssVar(lightBlock, '--accent-soft'));
    const lightSidebarBg = parseHexColor(extractCssVar(lightBlock, '--bg-sidebar'));
    const lightMainBg = parseHexColor(extractCssVar(lightBlock, '--bg-main'));
    const lightMuted = parseHexColor(extractCssVar(lightBlock, '--text-muted'));
    const lightElevated = parseHexColor(extractCssVar(lightBlock, '--bg-elevated'));
    const lightHover = parseHexColor(extractCssVar(lightBlock, '--bg-hover'));
    const lightSuccess = parseHexColor(extractCssVar(lightBlock, '--success'));

    const activeTocBg = blendOver(lightAccentSoft.rgb, lightAccentSoft.alpha, lightSidebarBg);
    const activeTocRatio = contrastRatio(lightAccent, activeTocBg);
    assert.ok(
      activeTocRatio >= 4.5,
      `Light active TOC link on blended --accent-soft/--bg-sidebar must be >= 4.5:1 (got ${activeTocRatio.toFixed(2)})`,
    );

    const calloutBg = blendOver(lightAccentSoft.rgb, lightAccentSoft.alpha, lightMainBg);
    assert.ok(
      contrastRatio(lightAccent, calloutBg) >= 4.5,
      `Light accent link inside callout must be >= 4.5:1 (got ${contrastRatio(lightAccent, calloutBg).toFixed(2)})`,
    );
    assert.ok(
      contrastRatio(lightMuted, lightElevated) >= 4.5 && contrastRatio(lightMuted, lightHover) >= 4.5,
      'Light --text-muted must be >= 4.5:1 on --bg-elevated and --bg-hover',
    );
    assert.ok(
      contrastRatio(lightSuccess, lightElevated) >= 4.5,
      'Light --success must be >= 4.5:1 on --bg-elevated for .copy-btn.is-copied',
    );
  });

  it('syncs inert, aria-hidden, and aria-expanded on #docs-sidebar across toggle, Escape, TOC click, and resize', () => {
    class FakeClassList {
      private set = new Set<string>();
      add(...tokens: string[]) {
        tokens.forEach((t) => this.set.add(t));
      }
      remove(...tokens: string[]) {
        tokens.forEach((t) => this.set.delete(t));
      }
      contains(token: string) {
        return this.set.has(token);
      }
      toggle(token: string, force?: boolean) {
        if (force === undefined) {
          if (this.set.has(token)) {
            this.set.delete(token);
            return false;
          }
          this.set.add(token);
          return true;
        }
        if (force) {
          this.set.add(token);
          return true;
        }
        this.set.delete(token);
        return false;
      }
    }

    type Listener = (ev?: Record<string, unknown>) => void;

    class FakeEl {
      tagName: string;
      id = '';
      inert = false;
      hidden = false;
      textContent = '';
      value = '';
      innerHTML = '';
      classList = new FakeClassList();
      style: Record<string, string> = {};
      attrs = new Map<string, string>();
      listeners = new Map<string, Listener[]>();
      focused = false;
      constructor(tag: string, id = '') {
        this.tagName = tag.toUpperCase();
        this.id = id;
      }
      setAttribute(k: string, v: string) {
        this.attrs.set(k, String(v));
      }
      getAttribute(k: string) {
        return this.attrs.get(k) ?? null;
      }
      removeAttribute(k: string) {
        this.attrs.delete(k);
      }
      addEventListener(type: string, fn: Listener) {
        const list = this.listeners.get(type) ?? [];
        list.push(fn);
        this.listeners.set(type, list);
      }
      dispatch(type: string, ev: Record<string, unknown> = {}) {
        for (const fn of this.listeners.get(type) ?? []) {
          fn(ev);
        }
      }
      focus() {
        this.focused = true;
      }
      select() {}
      querySelector() {
        return null;
      }
      querySelectorAll() {
        return [];
      }
      contains() {
        return false;
      }
      scrollIntoView() {}
    }

    const sidebar = new FakeEl('aside', 'docs-sidebar');
    const backdrop = new FakeEl('div', 'sidebar-backdrop');
    const menuBtn = new FakeEl('button', 'menu-toggle');
    const themeBtn = new FakeEl('button', 'theme-toggle');
    const themeLabel = new FakeEl('span', 'theme-toggle-label');
    const searchInput = new FakeEl('input', 'docs-search');
    const resultsEl = new FakeEl('div', 'search-results');
    const tocLink = new FakeEl('a');
    tocLink.classList.add('toc-link');
    tocLink.setAttribute('href', '#overview');
    const skipLink = new FakeEl('a');
    skipLink.classList.add('skip-link');
    skipLink.setAttribute('href', '#main-content');
    const mainContent = new FakeEl('main', 'main-content');
    mainContent.setAttribute('tabindex', '-1');
    const overviewSec = new FakeEl('section', 'overview');

    const byId = new Map<string, FakeEl>([
      ['docs-sidebar', sidebar],
      ['sidebar-backdrop', backdrop],
      ['menu-toggle', menuBtn],
      ['theme-toggle', themeBtn],
      ['theme-toggle-label', themeLabel],
      ['docs-search', searchInput],
      ['search-results', resultsEl],
      ['main-content', mainContent],
      ['overview', overviewSec],
    ]);

    const docListeners = new Map<string, Listener[]>();
    const mqListeners: Listener[] = [];
    let isMobile = true;

    const fakeDocument = {
      documentElement: new FakeEl('html'),
      body: new FakeEl('body'),
      getElementById: (id: string) => byId.get(id) ?? null,
      querySelector: () => null,
      querySelectorAll: (sel: string) => (sel === 'a[href^="#"]' ? [skipLink, tocLink] : []),
      createElement: (tag: string) => new FakeEl(tag),
      addEventListener: (type: string, fn: Listener) => {
        const list = docListeners.get(type) ?? [];
        list.push(fn);
        docListeners.set(type, list);
      },
    };

    const fakeWindow: Record<string, unknown> = {
      innerWidth: 390,
      location: { search: '', pathname: '/docs' },
      matchMedia: (q: string) => {
        if (q === '(max-width: 900px)') {
          return {
            get matches() {
              return isMobile;
            },
            addEventListener: (_: string, fn: Listener) => mqListeners.push(fn),
          };
        }
        return { matches: false, addEventListener: () => {} };
      },
      addEventListener: () => {},
      setTimeout: () => 0,
      history: { replaceState: () => {} },
    };
    fakeWindow.window = fakeWindow;

    const runDocsJs = new Function('window', 'document', 'URLSearchParams', 'navigator', js) as (
      w: Record<string, unknown>,
      d: unknown,
      u: typeof URLSearchParams,
      n: Record<string, unknown>,
    ) => void;
    runDocsJs(fakeWindow, fakeDocument, URLSearchParams, {});

    // 1. Initial mobile load: sidebar closed -> inert & aria-hidden="true"
    assert.equal(sidebar.inert, true);
    assert.equal(sidebar.getAttribute('aria-hidden'), 'true');
    assert.equal(menuBtn.getAttribute('aria-expanded'), 'false');

    // 2. Click menu toggle -> sidebar opens, inert cleared, aria-hidden removed
    menuBtn.dispatch('click');
    assert.equal(sidebar.classList.contains('is-open'), true);
    assert.equal(sidebar.inert, false);
    assert.equal(sidebar.getAttribute('aria-hidden'), null);
    assert.equal(menuBtn.getAttribute('aria-expanded'), 'true');

    // 3. Escape closes sidebar and returns focus to menu toggle
    for (const fn of docListeners.get('keydown') ?? []) {
      fn({ key: 'Escape' });
    }
    assert.equal(sidebar.classList.contains('is-open'), false);
    assert.equal(sidebar.inert, true);
    assert.equal(sidebar.getAttribute('aria-hidden'), 'true');
    assert.equal(menuBtn.getAttribute('aria-expanded'), 'false');
    assert.equal(menuBtn.focused, true);

    // 4. Open again, then click TOC link -> closes, restores inert, and transfers focus to #overview
    menuBtn.dispatch('click');
    assert.equal(sidebar.inert, false);
    tocLink.dispatch('click', { preventDefault: () => {} });
    assert.equal(sidebar.classList.contains('is-open'), false);
    assert.equal(sidebar.inert, true);
    assert.equal(sidebar.getAttribute('aria-hidden'), 'true');
    assert.equal(overviewSec.getAttribute('tabindex'), '-1');
    assert.equal(overviewSec.focused, true);

    // 4b. Clicking #main-content skip link transfers focus to #main-content
    skipLink.dispatch('click', { preventDefault: () => {} });
    assert.equal(mainContent.focused, true);

    // 5. Resize to desktop (> 900px) -> inert cleared, aria-hidden removed
    isMobile = false;
    fakeWindow.innerWidth = 1280;
    mqListeners.forEach((fn) => fn({ matches: false }));
    assert.equal(sidebar.inert, false);
    assert.equal(sidebar.getAttribute('aria-hidden'), null);

    // 6. Resize back to mobile -> closed sidebar becomes inert again
    isMobile = true;
    fakeWindow.innerWidth = 390;
    mqListeners.forEach((fn) => fn({ matches: true }));
    assert.equal(sidebar.inert, true);
    assert.equal(sidebar.getAttribute('aria-hidden'), 'true');
  });

  it('provides WCAG 2.1 AA skip link, combobox/listbox search ARIA, table scopes, svg aria-hidden, and focus-visible rings', () => {
    // 1. Skip-to-content link and #main-content target
    assert.match(
      html,
      /<a\s+class="skip-link"\s+href="#main-content">Skip to main content<\/a>/,
      'docs-site/index.html must include a skip-to-main-content link',
    );
    assert.match(
      html,
      /<main\s+id="main-content"\s+class="docs-main"/,
      '<main class="docs-main"> must have id="main-content" for skip link target',
    );

    // 2. Combobox / listbox / live status markup in index.html
    assert.match(
      html,
      /id="docs-search"[\s\S]*?role="combobox"[\s\S]*?aria-autocomplete="list"[\s\S]*?aria-controls="search-results"[\s\S]*?aria-expanded="false"/,
      '#docs-search must expose combobox ARIA attributes',
    );
    assert.match(
      html,
      /id="search-results"[^>]*role="listbox"/,
      '#search-results must declare role="listbox"',
    );
    assert.match(
      html,
      /id="search-status"[^>]*role="status"[^>]*aria-live="polite"/,
      '#search-status must provide an aria-live="polite" status region',
    );

    // 3. Every <th> has scope="col" and every <svg> has aria-hidden="true"
    const thTags = html.match(/<th\b[^>]*>/g) ?? [];
    assert.ok(thTags.length >= 25, `Expected >= 25 <th> headers, found ${thTags.length}`);
    for (const th of thTags) {
      assert.match(th, /\bscope="col"/, `Table header missing scope="col": ${th}`);
    }

    const svgTags = html.match(/<svg\b[^>]*>/g) ?? [];
    assert.ok(svgTags.length >= 4, `Expected >= 4 <svg> elements, found ${svgTags.length}`);
    for (const svg of svgTags) {
      assert.match(svg, /\baria-hidden="true"/, `Decorative <svg> missing aria-hidden="true": ${svg}`);
    }

    // 4. CSS :focus-visible rings on interactive controls and unclipped .code-block
    for (const selector of [
      '.skip-link:focus-visible',
      '.toc-link:focus-visible',
      '.menu-btn:focus-visible',
      '.icon-btn:focus-visible',
      '.copy-btn:focus-visible',
      '.search-result-item:focus-visible',
    ]) {
      assert.ok(css.includes(selector), `Missing ${selector} rule in docs-site/styles.css`);
    }
    const codeBlockMatch = css.match(/\.code-block\s*\{([^}]*)\}/);
    assert.ok(codeBlockMatch, 'Expected .code-block rule');
    assert.ok(
      !codeBlockMatch[1].includes('overflow: hidden'),
      '.code-block must not set overflow: hidden (clips .copy-btn focus outline)',
    );
  });

  it('updates combobox aria-expanded, aria-activedescendant, option aria-selected, and live status during keyboard search', () => {
    type Listener = (ev?: Record<string, unknown>) => void;

    class FakeClassList {
      private set = new Set<string>();
      add(...tokens: string[]) {
        tokens.forEach((t) => this.set.add(t));
      }
      remove(...tokens: string[]) {
        tokens.forEach((t) => this.set.delete(t));
      }
      contains(token: string) {
        return this.set.has(token);
      }
      toggle(token: string, force?: boolean) {
        if (force === undefined) {
          if (this.set.has(token)) {
            this.set.delete(token);
            return false;
          }
          this.set.add(token);
          return true;
        }
        if (force) {
          this.set.add(token);
          return true;
        }
        this.set.delete(token);
        return false;
      }
    }

    class SearchFakeEl {
      tagName: string;
      id = '';
      hidden = false;
      textContent = '';
      value = '';
      _innerHTML = '';
      classList = new FakeClassList();
      attrs = new Map<string, string>();
      listeners = new Map<string, Listener[]>();
      children: SearchFakeEl[] = [];
      optionItems: SearchFakeEl[] = [];
      constructor(tag: string, id = '') {
        this.tagName = tag.toUpperCase();
        this.id = id;
      }
      set innerHTML(val: string) {
        this._innerHTML = val;
        this.optionItems = [];
        const optRe = /<button[^>]*id="([^"]+)"[^>]*role="option"[^>]*aria-selected="(true|false)"[^>]*data-target-id="([^"]+)"/g;
        let m: RegExpExecArray | null;
        while ((m = optRe.exec(val)) !== null) {
          const item = new SearchFakeEl('button', m[1]);
          item.setAttribute('role', 'option');
          item.setAttribute('aria-selected', m[2]);
          item.setAttribute('data-target-id', m[3]);
          this.optionItems.push(item);
        }
      }
      get innerHTML() {
        return this._innerHTML;
      }
      setAttribute(k: string, v: string) {
        this.attrs.set(k, String(v));
      }
      getAttribute(k: string) {
        return this.attrs.get(k) ?? null;
      }
      removeAttribute(k: string) {
        this.attrs.delete(k);
      }
      addEventListener(type: string, fn: Listener) {
        const list = this.listeners.get(type) ?? [];
        list.push(fn);
        this.listeners.set(type, list);
      }
      dispatch(type: string, ev: Record<string, unknown> = {}) {
        for (const fn of this.listeners.get(type) ?? []) {
          fn(ev);
        }
      }
      focus() {}
      blur() {}
      select() {}
      querySelector() {
        return null;
      }
      querySelectorAll(sel: string) {
        if (sel === '.search-result-item') return this.optionItems;
        return [];
      }
      contains() {
        return false;
      }
      scrollIntoView() {}
      get nextElementSibling() {
        return null;
      }
      get offsetWidth() {
        return 0;
      }
    }

    const searchInput = new SearchFakeEl('input', 'docs-search');
    searchInput.setAttribute('aria-expanded', 'false');
    const resultsEl = new SearchFakeEl('div', 'search-results');
    resultsEl.hidden = true;
    const searchStatus = new SearchFakeEl('div', 'search-status');

    const sec1 = new SearchFakeEl('section', 'cgs-cli');
    sec1.setAttribute('data-keywords', 'cgs-cli');
    const sec1H2 = new SearchFakeEl('h2');
    sec1H2.textContent = 'cgs-cli';
    sec1.children = [sec1H2];

    const sec2 = new SearchFakeEl('section', 'mcp-server');
    sec2.setAttribute('data-keywords', 'cgs-cli mcp');
    const sec2H2 = new SearchFakeEl('h2');
    sec2H2.textContent = 'MCP Server';
    sec2.children = [sec2H2];

    const byId = new Map<string, SearchFakeEl>([
      ['docs-search', searchInput],
      ['search-results', resultsEl],
      ['search-status', searchStatus],
      ['cgs-cli', sec1],
      ['mcp-server', sec2],
    ]);

    const fakeDocument = {
      documentElement: new SearchFakeEl('html'),
      body: new SearchFakeEl('body'),
      getElementById: (id: string) => byId.get(id) ?? null,
      querySelector: () => null,
      querySelectorAll: (sel: string) => {
        if (sel === 'section.doc-section[id]') return [sec1, sec2];
        return [];
      },
      createElement: (tag: string) => new SearchFakeEl(tag),
      addEventListener: () => {},
    };

    const fakeWindow: Record<string, unknown> = {
      innerWidth: 1280,
      location: { search: '', pathname: '/docs' },
      matchMedia: () => ({ matches: false, addEventListener: () => {} }),
      addEventListener: () => {},
      setTimeout: () => 0,
      history: { replaceState: () => {} },
    };
    fakeWindow.window = fakeWindow;

    const runDocsJs = new Function('window', 'document', 'URLSearchParams', 'navigator', js) as (
      w: Record<string, unknown>,
      d: unknown,
      u: typeof URLSearchParams,
      n: Record<string, unknown>,
    ) => void;
    runDocsJs(fakeWindow, fakeDocument, URLSearchParams, {});

    searchInput.value = 'cgs-cli';
    searchInput.dispatch('input');
    assert.equal(resultsEl.hidden, false);
    assert.equal(searchInput.getAttribute('aria-expanded'), 'true');
    assert.equal(searchInput.getAttribute('aria-activedescendant'), 'search-result-0');
    assert.equal(resultsEl.optionItems.length, 2);
    assert.equal(resultsEl.optionItems[0].getAttribute('aria-selected'), 'true');
    assert.equal(resultsEl.optionItems[1].getAttribute('aria-selected'), 'false');
    assert.equal(searchStatus.textContent, '2 results available');

    searchInput.dispatch('keydown', { key: 'ArrowDown', preventDefault: () => {} });
    assert.equal(searchInput.getAttribute('aria-activedescendant'), 'search-result-1');
    assert.equal(resultsEl.optionItems[0].getAttribute('aria-selected'), 'false');
    assert.equal(resultsEl.optionItems[1].getAttribute('aria-selected'), 'true');

    searchInput.dispatch('keydown', { key: 'Enter', preventDefault: () => {} });
    assert.equal(resultsEl.hidden, true);
    assert.equal(searchInput.getAttribute('aria-expanded'), 'false');
    assert.equal(searchInput.getAttribute('aria-activedescendant'), null);

    searchInput.value = 'cgs-cli';
    searchInput.dispatch('input');
    assert.equal(searchInput.getAttribute('aria-expanded'), 'true');
    searchInput.dispatch('keydown', { key: 'Escape', preventDefault: () => {} });
    assert.equal(resultsEl.hidden, true);
    assert.equal(searchInput.getAttribute('aria-expanded'), 'false');
    assert.equal(searchInput.getAttribute('aria-activedescendant'), null);
    assert.equal(searchStatus.textContent, '');
  });
});
