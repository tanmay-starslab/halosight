import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';

import { AnalysisView } from '../AnalysisView';
import { withDom } from '../../test/domHarness';

const readUi = (...parts: string[]) => readFileSync(resolve(process.cwd(), 'src', ...parts), 'utf8');

function extractAtRuleBlock(css: string, atRuleHeader: string): string {
  const start = css.indexOf(atRuleHeader);
  assert.ok(start >= 0, `Expected CSS block "${atRuleHeader}"`);
  const braceStart = css.indexOf('{', start);
  assert.ok(braceStart >= 0, `Expected opening brace for "${atRuleHeader}"`);
  let depth = 0;
  for (let i = braceStart; i < css.length; i += 1) {
    const ch = css[i];
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        return css.slice(braceStart + 1, i);
      }
    }
  }
  throw new Error(`Unclosed CSS block for "${atRuleHeader}"`);
}

function extractRuleBody(block: string, selector: string): string {
  const idx = block.indexOf(selector);
  assert.ok(idx >= 0, `Expected selector "${selector}"`);
  const open = block.indexOf('{', idx);
  assert.ok(open >= 0, `Expected "{" after "${selector}"`);
  const close = block.indexOf('}', open);
  assert.ok(close >= 0, `Expected "}" closing "${selector}"`);
  return block.slice(open + 1, close);
}

function parsePx(decls: string, prop: string): number {
  const re = new RegExp(`(?:^|;|\\s)${prop}\\s*:\\s*([0-9]+(?:\\.[0-9]+)?)px\\s*;`);
  const m = decls.match(re);
  assert.ok(m, `Expected "${prop}: <N>px;" in declarations:\n${decls.trim()}`);
  return Number(m[1]);
}

describe('AnalysisView WCAG 2.2 SC 2.5.8 target-size & narrow-container layout (#2041)', () => {
  it('enforces >= 24px height on [data-cloudy-model] at <=1180px and <=660px in analysis-view.css', () => {
    const css = readUi('styles/analysis-view.css');

    const media1180Tail = css.slice(css.indexOf('/* ===== Wave 19B:'));
    const media1180Block = extractAtRuleBlock(media1180Tail, '@media (max-width: 1180px)');
    const cloudy1180Decls = extractRuleBody(
      media1180Block,
      '.analysis-root .analysis-toolbar [data-cloudy-model]',
    );
    assert.ok(
      parsePx(cloudy1180Decls, 'height') >= 24,
      `Expected [data-cloudy-model] height >= 24px under @media (max-width: 1180px), got:\n${cloudy1180Decls}`,
    );
    assert.ok(
      parsePx(cloudy1180Decls, 'min-height') >= 24,
      `Expected [data-cloudy-model] min-height >= 24px under @media (max-width: 1180px), got:\n${cloudy1180Decls}`,
    );
    assert.equal(
      /\bheight:\s*22px\b/.test(cloudy1180Decls),
      false,
      '[data-cloudy-model] must not regress to height: 22px under @media (max-width: 1180px)',
    );

    const container660Block = extractAtRuleBlock(media1180Tail, '@container (max-width: 660px)');
    const cloudy660Decls = extractRuleBody(
      container660Block,
      '.analysis-root .analysis-toolbar [data-cloudy-model]',
    );
    assert.ok(parsePx(cloudy660Decls, 'height') >= 24);
    assert.ok(parsePx(cloudy660Decls, 'min-height') >= 24);
  });

  it('enforces >= 24x24px targets on .segmented-btn and [data-phase-color] and narrow-container wrapping in analysis-view.css', () => {
    const css = readUi('styles/analysis-view.css');

    const baseSegmentedDecls = extractRuleBody(css, '.analysis-root .analysis-toolbar .segmented-btn');
    assert.ok(parsePx(baseSegmentedDecls, 'min-width') >= 24);
    assert.ok(parsePx(baseSegmentedDecls, 'min-height') >= 24);

    const phaseGroupDecls = extractRuleBody(css, ".analysis-root [data-slot='phase-color-group']");
    assert.ok(parsePx(phaseGroupDecls, 'height') >= 28);

    const phaseBtnDecls = extractRuleBody(
      css,
      ".analysis-root [data-slot='phase-color-group'] [data-phase-color]",
    );
    assert.ok(parsePx(phaseBtnDecls, 'min-width') >= 24);
    assert.ok(parsePx(phaseBtnDecls, 'min-height') >= 24);
    assert.ok(parsePx(phaseBtnDecls, 'height') >= 24);

    const wave17Tail = css.slice(css.indexOf('/* ===== Wave 17:'));
    const container660 = extractAtRuleBlock(wave17Tail, '@container (max-width: 660px)');
    const phaseGroup660 = extractRuleBody(container660, ".analysis-root [data-slot='phase-color-group']");
    assert.ok(parsePx(phaseGroup660, 'height') >= 28);
    const phaseBtn660 = extractRuleBody(
      container660,
      ".analysis-root [data-slot='phase-color-group'] [data-phase-color]",
    );
    assert.ok(parsePx(phaseBtn660, 'min-width') >= 24);
    assert.ok(parsePx(phaseBtn660, 'min-height') >= 24);
    assert.ok(parsePx(phaseBtn660, 'height') >= 24);

    const container440 = extractAtRuleBlock(wave17Tail, '@container (max-width: 440px)');
    const segmented440 = extractRuleBody(container440, '.analysis-root .analysis-toolbar .segmented-btn');
    assert.ok(parsePx(segmented440, 'min-width') >= 24);
    assert.ok(parsePx(segmented440, 'min-height') >= 24);
    assert.match(container440, /flex-wrap:\s*wrap\s*;/);
  });

  it('injects runtime AnalysisView styles with >= 24x24px segmented-btn/chip targets, narrow wrapping, and expected toolbar controls', async () => {
    await withDom(async ({ document }) => {
      const av = new AnalysisView({ onSelectSightline: () => {} });
      document.body.appendChild(av.el);

      try {
        const styleEl = document.getElementById('cgs-analysis-wave10-styles');
        assert.ok(styleEl, 'AnalysisView must inject #cgs-analysis-wave10-styles into document.head');
        const runtimeCss = styleEl.textContent ?? '';

        const toolbarDecls = extractRuleBody(runtimeCss, '.analysis-root .analysis-toolbar');
        assert.match(toolbarDecls, /min-width:\s*0\s*;/);
        assert.match(toolbarDecls, /max-width:\s*100%\s*;/);

        const baseSegDecls = extractRuleBody(runtimeCss, '.analysis-root .analysis-toolbar .segmented-btn');
        assert.ok(parsePx(baseSegDecls, 'min-width') >= 24);
        assert.ok(parsePx(baseSegDecls, 'min-height') >= 24);
        assert.ok(parsePx(baseSegDecls, 'height') >= 24);

        const chipDecls = extractRuleBody(runtimeCss, '.analysis-root .analysis-chip');
        assert.ok(parsePx(chipDecls, 'min-width') >= 24);
        assert.ok(parsePx(chipDecls, 'min-height') >= 24);
        assert.ok(parsePx(chipDecls, 'height') >= 24);

        const c660 = extractAtRuleBlock(runtimeCss, '@container (max-width: 660px)');
        const seg660 = extractRuleBody(c660, '.analysis-root .analysis-toolbar .segmented-btn');
        assert.ok(parsePx(seg660, 'min-width') >= 24);
        assert.ok(parsePx(seg660, 'min-height') >= 24);

        const c440 = extractAtRuleBlock(runtimeCss, '@container (max-width: 440px)');
        const seg440 = extractRuleBody(c440, '.analysis-root .analysis-toolbar .segmented-btn');
        assert.ok(parsePx(seg440, 'min-width') >= 24);
        assert.ok(parsePx(seg440, 'min-height') >= 24);
        assert.match(
          c440,
          /\.analysis-root\s+\.analysis-toolbar-row[\s\S]*?\.analysis-root\s+\.analysis-toolbar-group\s*\{[^}]*flex-wrap:\s*wrap\s*;/,
        );

        const cloudySelect = av.el.querySelector<HTMLSelectElement>(
          '.analysis-toolbar select.analysis-select.analysis-cloudy-model[data-cloudy-model]',
        );
        assert.ok(cloudySelect, 'Expected [data-cloudy-model] select inside .analysis-toolbar');
        assert.equal(cloudySelect.getAttribute('aria-label'), 'CLOUDY ionization grid model');

        const mapTabBtn = av.el.querySelector<HTMLButtonElement>(
          '.analysis-toolbar button.segmented-btn[data-analysis-mode="map"]',
        );
        assert.ok(mapTabBtn, 'Expected Map segmented-btn inside .analysis-toolbar');
        assert.equal(mapTabBtn.textContent?.trim(), 'Map');

        const fionBtn = av.el.querySelector<HTMLButtonElement>(
          '.analysis-toolbar [data-slot="phase-color-group"] button.segmented-btn[data-phase-color="fion"]',
        );
        assert.ok(fionBtn, 'Expected f_ion segmented-btn inside [data-slot="phase-color-group"]');

        for (const mode of ['fc-ion', 'los', 'azimuthal', 'profiles', 'map', 'radial-phase']) {
          const tab = av.el.querySelector<HTMLButtonElement>(`[data-analysis-mode="${mode}"]`);
          assert.ok(tab, `Expected mode tab "${mode}"`);
          tab.click();
          assert.equal(tab.getAttribute('aria-selected'), 'true');
        }
      } finally {
        av.destroy();
      }
    });
  });

  it('preserves accessible names on narrow-viewport icon-only chip buttons (#2110)', async () => {
    await withDom(async ({ document }) => {
      const av = new AnalysisView({ onSelectSightline: () => {} });
      document.body.appendChild(av.el);

      try {
        const pinBtn = av.el.querySelector<HTMLButtonElement>(
          '.analysis-toolbar button.analysis-chip[data-compare-pin]',
        );
        assert.ok(pinBtn, 'Expected [data-compare-pin] button inside .analysis-toolbar');
        const pinAriaLabel = pinBtn.getAttribute('aria-label')?.trim() ?? '';
        assert.equal(
          pinAriaLabel,
          'Pin Ref',
          'button[data-compare-pin] must declare aria-label="Pin Ref" so it retains an accessible name when its <span> is hidden at <=660px',
        );
        const pinSpanText = pinBtn.querySelector('span')?.textContent?.trim() ?? '';
        assert.ok(
          pinSpanText.length > 0 && pinAriaLabel.includes(pinSpanText),
          `button[data-compare-pin] aria-label ("${pinAriaLabel}") must include its visible label ("${pinSpanText}") for WCAG 2.5.3`,
        );

        const exportBtn = av.el.querySelector<HTMLButtonElement>(
          '.analysis-toolbar button.analysis-chip[data-action="export-png"]',
        );
        assert.ok(exportBtn, 'Expected [data-action="export-png"] button inside .analysis-toolbar');
        const exportAriaLabel = exportBtn.getAttribute('aria-label')?.trim() ?? '';
        assert.equal(exportAriaLabel, 'Export PNG');
        const exportSpanText = exportBtn.querySelector('span')?.textContent?.trim() ?? '';
        assert.ok(exportSpanText.length > 0 && exportAriaLabel.includes(exportSpanText));
      } finally {
        av.destroy();
      }
    });
  });
});
