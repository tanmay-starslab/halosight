import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';

const UI_ROOT = process.cwd();

function readUi(relPath: string): string {
  return readFileSync(resolve(UI_ROOT, relPath), 'utf8');
}

function ruleBody(css: string, selector: string): string {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = css.match(new RegExp(`(?:^|[}\\s])${esc}\\s*\\{([^}]*)\\}`));
  assert.ok(m, `Expected CSS rule for selector "${selector}"`);
  return m[1];
}

function mediaBlocks(css: string, query: string): string[] {
  const out: string[] = [];
  let at = css.indexOf(`@media ${query}`);
  while (at !== -1) {
    const open = css.indexOf('{', at);
    let depth = 0;
    let i = open;
    for (; i < css.length; i++) {
      if (css[i] === '{') depth++;
      else if (css[i] === '}' && --depth === 0) break;
    }
    out.push(css.slice(open + 1, i));
    at = css.indexOf(`@media ${query}`, i);
  }
  return out;
}

describe('Issue #1742: 390px .spectra-row-context wrapping and >=24px range slider targets', () => {
  const spectraObsCss = readUi('src/styles/spectra-observatory.css');
  const obs2dCss = readUi('src/styles/observatory-2d-inspector.css');
  const obsDetectCss = readUi('src/styles/obs-detectability-controls.css');
  const studioCss = readUi('src/styles/studio.css');
  const tactileCss = readUi('src/styles/tactile-workspaces.css');
  const spectraPaneSrc = readUi('src/components/SpectraPane.ts');
  const obs2dInspectorSrc = readUi('src/components/Observatory2DInspector.ts');

  it('wraps .spectra-row-context instead of clipping controls off-screen with hidden horizontal scroll', () => {
    const rowCtx = ruleBody(spectraObsCss, '.spectra-row-context');
    assert.match(rowCtx, /\bflex-wrap:\s*wrap;/);
    assert.match(rowCtx, /\boverflow-x:\s*visible;/);
    assert.doesNotMatch(rowCtx, /\bflex-wrap:\s*nowrap;/);
    assert.doesNotMatch(rowCtx, /\boverflow-x:\s*auto;/);
    assert.doesNotMatch(rowCtx, /\bscrollbar-width:\s*none;/);

    const ctxSides = ruleBody(spectraObsCss, '.spectra-context-left,\n    .spectra-context-right');
    assert.match(ctxSides, /\bflex-wrap:\s*wrap;/);

    const mobileBlocks = mediaBlocks(spectraObsCss, '(max-width: 640px)').join('\n');
    assert.ok(mobileBlocks.length > 0, 'Expected @media (max-width: 640px) block in spectra-observatory.css');
    assert.match(mobileBlocks, /\.spectra-row-context[\s\S]*?\bflex-wrap:\s*wrap;/);
    assert.match(mobileBlocks, /\.spectra-row-context[\s\S]*?\boverflow-x:\s*visible;/);
    assert.match(mobileBlocks, /\.spectra-context-left[\s\S]*?\bdisplay:\s*contents;/);

    // Ensure SpectraPane keeps the expected context controls inside .spectra-row-context
    assert.ok(spectraPaneSrc.includes('class="spectra-row-context"'));
    assert.ok(spectraPaneSrc.includes('data-action="toggle-controls"'));
    assert.ok(spectraPaneSrc.includes('data-spectra-compare-pin'));
    assert.ok(spectraPaneSrc.includes('data-spectra-copy-latex'));
    assert.ok(spectraPaneSrc.includes('data-action="cast-now"'));
  });

  it('enforces >= 24px target height on 2D Maps .obs2d-slider without breaking responsive breakpoints', () => {
    const sliderRule = ruleBody(obs2dCss, '.obs2d-slider');
    const minH = sliderRule.match(/\bmin-height:\s*(\d+(?:\.\d+)?)px;/);
    const height = sliderRule.match(/(?<![\w-])height:\s*(\d+(?:\.\d+)?)px;/);
    assert.ok(minH && Number(minH[1]) >= 24, `Expected .obs2d-slider min-height >= 24px, got ${minH?.[1]}`);
    assert.ok(height && Number(height[1]) >= 24, `Expected .obs2d-slider height >= 24px, got ${height?.[1]}`);
    assert.match(sliderRule, /\bbackground:\s*transparent;/);

    for (const query of ['(max-width: 1060px)', '(max-width: 960px)', '(max-width: 600px)']) {
      const body = mediaBlocks(obs2dCss, query).join('\n');
      assert.doesNotMatch(
        body,
        /\.obs2d-slider\s*\{[^}]*(?:min-height|(?<![\w-])height)\s*:\s*(?:[0-9]|1\d|2[0-3])(?:\.\d+)?px/,
        `Responsive rule ${query} must not shrink .obs2d-slider below 24px`,
      );
    }

    assert.ok(obs2dInspectorSrc.includes('class="obs2d-slider" data-obs2d-contrast'));
    assert.ok(obs2dInspectorSrc.includes('class="obs2d-slider" data-obs2d-bias'));
  });

  it('enforces >= 24px target height on .obs-redshift-range and .studio-range with centered 4px track', () => {
    const redshiftRule = ruleBody(
      obsDetectCss,
      '.spectra-root .obs-redshift-range,\n.spectra-root input[type=\'range\'].obs-redshift-range',
    );
    const redshiftMinH = redshiftRule.match(/\bmin-height:\s*(\d+(?:\.\d+)?)px;/);
    const redshiftH = redshiftRule.match(/(?<![\w-])height:\s*(\d+(?:\.\d+)?)px;/);
    assert.ok(
      redshiftMinH && Number(redshiftMinH[1]) >= 24,
      `Expected .obs-redshift-range min-height >= 24px, got ${redshiftMinH?.[1]}`,
    );
    assert.ok(
      redshiftH && Number(redshiftH[1]) >= 24,
      `Expected .obs-redshift-range height >= 24px, got ${redshiftH?.[1]}`,
    );
    assert.match(redshiftRule, /\bbackground:\s*transparent;/);

    const studioRange = ruleBody(studioCss, "input[type='range'].studio-range");
    const studioMinH = studioRange.match(/\bmin-height:\s*(\d+(?:\.\d+)?)px;/);
    const studioH = studioRange.match(/(?<![\w-])height:\s*(\d+(?:\.\d+)?)px;/);
    assert.ok(studioMinH && Number(studioMinH[1]) >= 24, `Expected .studio-range min-height >= 24px`);
    assert.ok(studioH && Number(studioH[1]) >= 24, `Expected .studio-range height >= 24px`);
    assert.match(studioRange, /\bbackground:\s*transparent;/);

    const webkitTrack = ruleBody(studioCss, "input[type='range'].studio-range::-webkit-slider-runnable-track");
    assert.match(webkitTrack, /\bheight:\s*4px;/);
    const webkitThumb = ruleBody(studioCss, "input[type='range'].studio-range::-webkit-slider-thumb");
    assert.match(webkitThumb, /\bmargin-top:\s*-4px;/);

    const tactileThumb = ruleBody(tactileCss, ".spectra-root input[type='range']::-webkit-slider-thumb");
    assert.match(tactileThumb, /\bmargin-top:\s*-5px;/);

    assert.ok(spectraPaneSrc.includes('class="studio-range obs-redshift-range"'));
  });
});
