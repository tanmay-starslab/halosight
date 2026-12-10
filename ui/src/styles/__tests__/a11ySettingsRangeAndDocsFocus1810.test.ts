import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { SettingsModal } from '../../components/SettingsModal';
import { withDom } from '../../test/domHarness';

const UI_ROOT = process.cwd();
const REPO_ROOT = resolve(UI_ROOT, '..');

function readUi(relPath: string): string {
  return readFileSync(resolve(UI_ROOT, relPath), 'utf8');
}

function readRepo(relPath: string): string {
  return readFileSync(resolve(REPO_ROOT, relPath), 'utf8');
}

function ruleBody(css: string, selector: string): string {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = css.match(new RegExp(`(?:^|[}\\s])${esc}\\s*\\{([^}]*)\\}`));
  assert.ok(m, `Expected CSS rule for selector "${selector}"`);
  return m[1];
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
  const m = block.match(new RegExp(`${varName}\\s*:\\s*([^;]+);`));
  assert.ok(m, `Missing CSS variable ${varName}`);
  return m[1].trim();
}

describe('Issues #1810 & #1811: Settings .settings-range >=24px target & /docs #docs-search :focus-visible ring', () => {
  const settingsCss = readUi('src/styles/settings-modal.css');
  const docsCss = readRepo('docs-site/styles.css');
  const docsHtml = readRepo('docs-site/index.html');

  it('#1810: .settings-range enforces >=24px height while preserving native accent-color track styling', () => {
    const rangeRule = ruleBody(settingsCss, '.settings-range');
    const minH = rangeRule.match(/\bmin-height:\s*(\d+(?:\.\d+)?)px;/);
    const height = rangeRule.match(/(?<![\w-])height:\s*(\d+(?:\.\d+)?)px;/);

    assert.ok(minH && Number(minH[1]) >= 24, `Expected .settings-range min-height >= 24px, got ${minH?.[1]}`);
    assert.ok(height && Number(height[1]) >= 24, `Expected .settings-range height >= 24px, got ${height?.[1]}`);
    assert.match(rangeRule, /\bbackground:\s*transparent;/);
    assert.match(rangeRule, /\baccent-color:\s*var\(--gold\);/);

    assert.doesNotMatch(
      settingsCss,
      /\.settings-range\s*\{[^}]*(?:min-height|(?<![\w-])height)\s*:\s*(?:[0-9]|1\d|2[0-3])(?:\.\d+)?px/,
      '.settings-range must never shrink below 24px',
    );

    const focusRule = ruleBody(settingsCss, '.settings-range:focus-visible');
    assert.match(focusRule, /\boutline:\s*2px solid var\(--focus-ring\);/);
    assert.match(focusRule, /\boutline-offset:\s*2px;/);
  });

  it('#1810 DOM: SettingsModal renders all 5 .settings-range sliders with >=24px computed height and accessible labels', async () => {
    await withDom(({ window, document }) => {
      const style = document.createElement('style');
      style.textContent = settingsCss;
      document.head.appendChild(style);

      const modal = new SettingsModal({});
      document.body.appendChild(modal.el);
      try {
        modal.open('appearance');

        const sliders = Array.from(
          modal.el.querySelectorAll<HTMLInputElement>('input[type="range"].settings-range'),
        );
        assert.equal(sliders.length, 5, `Expected 5 .settings-range sliders, got ${sliders.length}`);

        const expectedKeys = [
          'viewportExposure',
          'uiBrightness',
          'defaultSpectraSplitPct',
          'terminalFontSize',
          'terminalHeightPx',
        ];
        assert.deepEqual(
          sliders.map((s) => s.getAttribute('data-setting-range')),
          expectedKeys,
        );

        for (const slider of sliders) {
          const ariaLabel = slider.getAttribute('aria-label') ?? '';
          assert.ok(ariaLabel.trim().length > 0, `Slider ${slider.dataset.settingRange} must have aria-label`);
          const computed = window.getComputedStyle(slider as unknown as Parameters<typeof window.getComputedStyle>[0]);
          assert.equal(computed.minHeight, '24px');
          assert.equal(computed.height, '24px');
        }
      } finally {
        modal.destroy();
      }
    });
  });

  it('#1811: #docs-search uses a high-contrast :focus-visible ring (>=3:1 in Dark & Light) without outline:none', async () => {
    assert.match(
      docsHtml,
      /<input[\s\S]*?id="docs-search"[\s\S]*?class="search-input"[\s\S]*?type="search"/,
      'docs-site/index.html #docs-search must carry class="search-input" and type="search"',
    );

    const searchInputRule = ruleBody(docsCss, '.search-input');
    assert.doesNotMatch(
      searchInputRule,
      /\boutline\s*:\s*(?:none|0)\b/i,
      '.search-input must not suppress focus outlines with outline: none',
    );

    const searchFocusRule = ruleBody(docsCss, '.search-input:focus');
    assert.match(searchFocusRule, /\bborder-color:\s*var\(--accent\);/);

    const searchFocusVisibleRule = ruleBody(docsCss, '.search-input:focus-visible');
    assert.match(searchFocusVisibleRule, /\boutline:\s*2px solid var\(--accent\);/);
    assert.match(searchFocusVisibleRule, /\boutline-offset:\s*1px;/);
    assert.match(searchFocusVisibleRule, /\bborder-color:\s*var\(--accent\);/);
    assert.match(searchFocusVisibleRule, /\bbox-shadow:\s*0 0 0 3px var\(--accent-soft\);/);

    const darkRoot = ruleBody(docsCss, ':root');
    const lightRoot = ruleBody(docsCss, ':root[data-theme="light"]');

    for (const [themeName, block] of [
      ['dark', darkRoot],
      ['light', lightRoot],
    ] as const) {
      const accent = parseHexColor(extractCssVar(block, '--accent'));
      for (const bgVar of ['--bg-main', '--bg-sidebar', '--bg-elevated']) {
        const bg = parseHexColor(extractCssVar(block, bgVar));
        const ratio = contrastRatio(accent, bg);
        assert.ok(
          ratio >= 3.0,
          `[${themeName}] --accent against ${bgVar} must be >= 3.0:1 for WCAG SC 1.4.11, got ${ratio.toFixed(2)}:1`,
        );
      }
    }

    await withDom(({ window, document }) => {
      const style = document.createElement('style');
      style.textContent = docsCss;
      document.head.appendChild(style);

      const input = document.createElement('input');
      input.id = 'docs-search';
      input.className = 'search-input';
      input.type = 'search';
      document.body.appendChild(input);

      const computed = window.getComputedStyle(input as unknown as Parameters<typeof window.getComputedStyle>[0]);
      assert.notEqual(computed.outlineStyle, 'none');
    });
  });
});
