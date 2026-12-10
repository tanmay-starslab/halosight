import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { key, withDocsSite, type MountedDocs } from '../../test/docsSite';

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

function cssVar(d: MountedDocs, name: string): string {
  return d.win.getComputedStyle(d.doc.documentElement as never).getPropertyValue(name).trim();
}

/** Switch theme through the page's own toggle until `data-theme` matches. */
function setTheme(d: MountedDocs, theme: 'dark' | 'light'): void {
  const btn = d.doc.getElementById('theme-toggle') as HTMLButtonElement;
  for (let i = 0; i < 2 && d.doc.documentElement.getAttribute('data-theme') !== theme; i++) btn.click();
  assert.equal(d.doc.documentElement.getAttribute('data-theme'), theme, `theme toggle must reach ${theme}`);
}

describe('Issue #1741: /docs portal mobile layout, off-screen sidebar inertness, WCAG AA contrast & target sizes (mounted)', () => {
  it('prevents 390px brand/search overlap and enforces >=24px touch targets', async () => {
    await withDocsSite(
      (d) => {
        const brand = d.doc.querySelector('a.brand-link')!;
        assert.equal(brand.getAttribute('href'), '#overview');
        assert.equal(brand.getAttribute('aria-label'), 'HaloSight Docs', 'icon-only brand keeps an accessible name');
        assert.equal(d.doc.getElementById('menu-toggle')!.getAttribute('aria-controls'), 'docs-sidebar');

        assert.equal(d.css('.topbar-left').flexShrink, '0');
        assert.equal(d.css('.topbar-actions').flexShrink, '0');
        assert.equal(parseFloat(d.css('.search-wrap').minWidth), 0, '.search-wrap must be allowed to shrink');
        assert.equal(d.css('.menu-btn').minWidth, '34px');
        assert.equal(d.css('.menu-btn').flexShrink, '0');

        const copyBtns = Array.from(d.doc.querySelectorAll('.copy-btn'));
        assert.ok(copyBtns.length > 0, 'docs.js must attach copy buttons');
        for (const b of copyBtns) {
          const cs = d.win.getComputedStyle(b as never);
          assert.ok(parseFloat(cs.minHeight) >= 24 && parseFloat(cs.minWidth) >= 24, '.copy-btn must be >= 24px');
        }

        // <= 520px: brand collapses to its icon but keeps a >= 24px target.
        assert.equal(d.css('.brand-link span').display, 'none');
        assert.ok(parseFloat(d.css('.brand-link').minWidth) >= 24);
      },
      { width: 390 },
    );
  });

  it('hides the closed off-screen sidebar from visibility and pointer events below 900px', async () => {
    await withDocsSite(
      (d) => {
        const sb = d.css('#docs-sidebar');
        assert.equal(sb.transform, 'translateX(-100%)');
        assert.equal(sb.visibility, 'hidden');
        assert.equal(sb.pointerEvents, 'none');

        (d.doc.getElementById('menu-toggle') as HTMLButtonElement).click();
        const open = d.css('#docs-sidebar');
        assert.equal(open.transform, 'translateX(0)');
        assert.equal(open.visibility, 'visible');
      },
      { width: 390 },
    );
  });

  it('meets WCAG 1.4.3 AA (>= 4.5:1) contrast across Dark and Light themes', async () => {
    await withDocsSite((d) => {
      setTheme(d, 'dark');
      const darkMuted = parseHexColor(cssVar(d, '--text-muted'));
      for (const bg of ['--bg-elevated', '--bg-hover']) {
        const r = contrastRatio(darkMuted, parseHexColor(cssVar(d, bg)));
        assert.ok(r >= 4.5, `Dark --text-muted on ${bg} must be >= 4.5:1 (got ${r.toFixed(2)})`);
      }

      setTheme(d, 'light');
      const accent = parseHexColor(cssVar(d, '--accent'));
      const accentSoft = parseRgbaColor(cssVar(d, '--accent-soft'));
      const sidebarBg = parseHexColor(cssVar(d, '--bg-sidebar'));
      const mainBg = parseHexColor(cssVar(d, '--bg-main'));
      const muted = parseHexColor(cssVar(d, '--text-muted'));
      const elevated = parseHexColor(cssVar(d, '--bg-elevated'));
      const hover = parseHexColor(cssVar(d, '--bg-hover'));
      const success = parseHexColor(cssVar(d, '--success'));

      const toc = contrastRatio(accent, blendOver(accentSoft.rgb, accentSoft.alpha, sidebarBg));
      assert.ok(toc >= 4.5, `Light active TOC link must be >= 4.5:1 (got ${toc.toFixed(2)})`);
      const callout = contrastRatio(accent, blendOver(accentSoft.rgb, accentSoft.alpha, mainBg));
      assert.ok(callout >= 4.5, `Light accent link inside callout must be >= 4.5:1 (got ${callout.toFixed(2)})`);
      assert.ok(contrastRatio(muted, elevated) >= 4.5 && contrastRatio(muted, hover) >= 4.5);
      assert.ok(contrastRatio(success, elevated) >= 4.5, 'Light --success must be >= 4.5:1 for .copy-btn.is-copied');
    });
  });

  it('syncs inert, aria-hidden, and aria-expanded on #docs-sidebar across toggle, Escape, TOC click, skip link and resize', async () => {
    await withDocsSite(
      (d) => {
        const sidebar = d.doc.getElementById('docs-sidebar') as HTMLElement & { inert: boolean };
        const menuBtn = d.doc.getElementById('menu-toggle') as HTMLButtonElement;

        assert.equal(sidebar.inert, true);
        assert.equal(sidebar.getAttribute('aria-hidden'), 'true');
        assert.equal(menuBtn.getAttribute('aria-expanded'), 'false');

        menuBtn.click();
        assert.ok(sidebar.classList.contains('is-open'));
        assert.equal(sidebar.inert, false);
        assert.equal(sidebar.getAttribute('aria-hidden'), null);
        assert.equal(menuBtn.getAttribute('aria-expanded'), 'true');

        key(d, d.doc.body, 'Escape');
        assert.ok(!sidebar.classList.contains('is-open'));
        assert.equal(sidebar.inert, true);
        assert.equal(sidebar.getAttribute('aria-hidden'), 'true');
        assert.equal(menuBtn.getAttribute('aria-expanded'), 'false');
        assert.equal(d.doc.activeElement, menuBtn, 'Escape returns focus to the menu toggle');

        menuBtn.click();
        const toc = d.doc.querySelector<HTMLAnchorElement>('#docs-sidebar a.toc-link[href="#overview"]')!;
        toc.click();
        assert.ok(!sidebar.classList.contains('is-open'));
        assert.equal(sidebar.inert, true);
        const overview = d.doc.getElementById('overview')!;
        assert.equal(overview.getAttribute('tabindex'), '-1');
        assert.equal(d.doc.activeElement, overview, 'TOC click moves focus to the section');

        d.doc.querySelector<HTMLAnchorElement>('a.skip-link')!.click();
        assert.equal(d.doc.activeElement, d.doc.getElementById('main-content'));

        d.resize(1280);
        assert.equal(sidebar.inert, false);
        assert.equal(sidebar.getAttribute('aria-hidden'), null);

        d.resize(390);
        assert.equal(sidebar.inert, true);
        assert.equal(sidebar.getAttribute('aria-hidden'), 'true');
      },
      { width: 390 },
    );
  });

  it('provides a skip link, combobox/listbox search ARIA, table scopes, svg aria-hidden, and focus-visible rings', async () => {
    await withDocsSite((d) => {
      const skip = d.doc.querySelector<HTMLAnchorElement>('a.skip-link')!;
      assert.equal(skip.getAttribute('href'), '#main-content');
      assert.equal(skip.textContent?.trim(), 'Skip to main content');
      const main = d.doc.getElementById('main-content')!;
      assert.equal(main.tagName, 'MAIN');
      assert.ok(main.classList.contains('docs-main'));

      const search = d.doc.getElementById('docs-search')!;
      assert.equal(search.getAttribute('role'), 'combobox');
      assert.equal(search.getAttribute('aria-autocomplete'), 'list');
      assert.equal(search.getAttribute('aria-controls'), 'search-results');
      assert.equal(search.getAttribute('aria-expanded'), 'false');
      assert.equal(d.doc.getElementById('search-results')!.getAttribute('role'), 'listbox');
      const status = d.doc.getElementById('search-status')!;
      assert.equal(status.getAttribute('role'), 'status');
      assert.equal(status.getAttribute('aria-live'), 'polite');

      const ths = Array.from(d.doc.querySelectorAll('th'));
      assert.ok(ths.length >= 25, `Expected >= 25 <th> headers, found ${ths.length}`);
      for (const th of ths) assert.equal(th.getAttribute('scope'), 'col', `<th> "${th.textContent}" needs scope="col"`);
      const svgs = Array.from(d.doc.querySelectorAll('svg'));
      assert.ok(svgs.length >= 4, `Expected >= 4 <svg> elements, found ${svgs.length}`);
      for (const svg of svgs) assert.equal(svg.getAttribute('aria-hidden'), 'true', 'decorative <svg> must be aria-hidden');

      const selectors = Array.from(d.doc.styleSheets)
        .flatMap((sh) => Array.from(sh.cssRules))
        .map((r) => (r as CSSStyleRule).selectorText ?? '');
      for (const sel of ['.skip-link', '.toc-link', '.menu-btn', '.icon-btn', '.copy-btn', '.search-result-item']) {
        assert.ok(
          selectors.some((s) => s.split(',').some((part) => part.trim() === `${sel}:focus-visible`)),
          `Missing ${sel}:focus-visible ring`,
        );
      }
      assert.notEqual(d.css('.code-block').overflow, 'hidden', '.code-block must not clip the .copy-btn focus ring');
    });
  });

  it('updates combobox aria-expanded, aria-activedescendant, option aria-selected, and live status during keyboard search', async () => {
    await withDocsSite((d) => {
      const input = d.doc.getElementById('docs-search') as HTMLInputElement;
      const results = d.doc.getElementById('search-results')!;
      const status = d.doc.getElementById('search-status')!;
      const options = () => Array.from(results.querySelectorAll<HTMLElement>('[role="option"]'));
      const type = (q: string) => {
        input.value = q;
        input.dispatchEvent(new d.win.Event('input', { bubbles: true }) as unknown as Event);
      };

      type('cgs-cli');
      assert.equal(results.hidden, false);
      assert.equal(input.getAttribute('aria-expanded'), 'true');
      const opts = options();
      assert.ok(opts.length >= 2, `expected >= 2 results for "cgs-cli", got ${opts.length}`);
      assert.equal(input.getAttribute('aria-activedescendant'), opts[0].id);
      assert.deepEqual(opts.slice(0, 2).map((o) => o.getAttribute('aria-selected')), ['true', 'false']);
      assert.equal(status.textContent, `${opts.length} results available`);

      key(d, input, 'ArrowDown');
      assert.equal(input.getAttribute('aria-activedescendant'), options()[1].id);
      assert.deepEqual(options().slice(0, 2).map((o) => o.getAttribute('aria-selected')), ['false', 'true']);

      const target = options()[1].getAttribute('data-target-id')!;
      key(d, input, 'Enter');
      assert.equal(results.hidden, true);
      assert.equal(input.getAttribute('aria-expanded'), 'false');
      assert.equal(input.getAttribute('aria-activedescendant'), null);
      assert.ok(d.doc.getElementById(target), 'Enter must navigate to an existing section');

      type('cgs-cli');
      assert.equal(input.getAttribute('aria-expanded'), 'true');
      key(d, input, 'Escape');
      assert.equal(results.hidden, true);
      assert.equal(input.getAttribute('aria-expanded'), 'false');
      assert.equal(input.getAttribute('aria-activedescendant'), null);
      assert.equal(status.textContent, '');
    });
  });
});
