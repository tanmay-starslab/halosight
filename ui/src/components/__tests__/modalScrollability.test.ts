import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';

const uiSrc = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

describe('Global modal scrollability rules', () => {
  it('excludes .sim-modal-card from the global overflow: hidden modal card rule', () => {
    const css = uiSrc('styles/lab-modal-scrollability.css');
    const hdf5 = uiSrc('components/Hdf5Modal.ts');

    // Hdf5Modal renders .sim-modal-card with both class="... -card" and role="dialog"
    assert.match(hdf5, /class="[^"]*\bsim-modal-card\b[^"]*"[^>]*role="dialog"/);

    // Both matching selectors in the global overflow: hidden block must exclude .sim-modal-card
    const globalSectionIdx = css.indexOf('/* ===== Global Lab Modal Scrollability & Zero Bottom Clipping ===== */');
    assert.ok(globalSectionIdx !== -1, 'Global modal scrollability CSS section missing');
    const globalSection = css.slice(globalSectionIdx);

    assert.match(
      globalSection,
      /\.modal-backdrop\s*>\s*\[role='dialog'\][^{]*:not\(\.sim-modal-card\)[^{]*\{[^}]*overflow:\s*hidden;/,
      '[role="dialog"] global overflow: hidden rule must exclude .sim-modal-card',
    );
    assert.match(
      globalSection,
      /\.modal-backdrop\s*>\s*\[class\$='-card'\][^{]*:not\(\.sim-modal-card\)[^{]*\{[^}]*overflow:\s*hidden;/,
      '[class$="-card"] global overflow: hidden rule must exclude .sim-modal-card',
    );
  });

  it('preserves vertical scrolling and viewport max-height on .sim-modal-card', () => {
    const css = uiSrc('styles/lab-modal-scrollability.css');
    const globalSectionIdx = css.indexOf('/* ===== Global Lab Modal Scrollability & Zero Bottom Clipping ===== */');
    assert.ok(globalSectionIdx !== -1, 'Global modal scrollability CSS section missing');
    const globalSection = css.slice(globalSectionIdx);

    const simRuleMatch = globalSection.match(/\.modal-backdrop\s*>\s*\.sim-modal-card\s*\{([^}]*)\}/);
    assert.ok(simRuleMatch, 'Expected explicit .modal-backdrop > .sim-modal-card scroll rule');
    const body = simRuleMatch[1];
    assert.match(body, /max-height:\s*calc\(var\(--vh, 100vh\) - 32px\)\s*!important;/);
    assert.match(body, /overflow-y:\s*auto;/);
    assert.doesNotMatch(body, /(^|[;\s])overflow:\s*hidden\b/);
  });
});
