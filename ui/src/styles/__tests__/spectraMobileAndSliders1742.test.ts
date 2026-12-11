// Source-level on purpose: only the ::-webkit-slider-runnable-track and ::-webkit-slider-thumb pseudo-element rules remain, which happy-dom cannot compute; no covering test (e2e_hud_layout.py measures the standalone 3D page only; the row, slider-height and phone checks are mounted in spectraRowContextMounted.test.ts).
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

describe('Issue #1742: range slider track and thumb alignment (pseudo-element rules)', () => {
  const studioCss = readUi('src/styles/studio.css');
  const tactileCss = readUi('src/styles/tactile-workspaces.css');

  it('centres the 4px studio-range track and offsets the thumbs inside the 24px target', () => {
    const webkitTrack = ruleBody(studioCss, "input[type='range'].studio-range::-webkit-slider-runnable-track");
    assert.match(webkitTrack, /\bheight:\s*4px;/);
    const webkitThumb = ruleBody(studioCss, "input[type='range'].studio-range::-webkit-slider-thumb");
    assert.match(webkitThumb, /\bmargin-top:\s*-4px;/);
    const tactileThumb = ruleBody(tactileCss, ".spectra-root input[type='range']::-webkit-slider-thumb");
    assert.match(tactileThumb, /\bmargin-top:\s*-5px;/);
  });
});
