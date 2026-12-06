import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { LABS_HUB_CATALOG, filterLabsHubEntries } from '../LabsHubModal';
import { parseFiniteInput } from '../EazySextractorToolkitModal';
import { getToolkitById, generateCanonicalDeckPreview } from '../../lib/toolkitRegistry';

const modalSource = readFileSync(
  resolve(process.cwd(), 'src/components/EazySextractorToolkitModal.ts'),
  'utf8',
);
const mainSource = readFileSync(
  resolve(process.cwd(), 'src/main.ts'),
  'utf8',
);

describe('EazySextractorToolkitModal', () => {
  it('is registered in LABS_HUB_CATALOG and discoverable by keywords', () => {
    const entry = LABS_HUB_CATALOG.find((item) => item.id === 'eazy-sextractor');
    assert.ok(entry, 'Expected eazy-sextractor entry in LABS_HUB_CATALOG');
    assert.equal(entry.actionKey, 'onOpenEazySextractor');
    assert.equal(entry.category, 'galaxy-ism');

    for (const q of ['eazy', 'sextractor', 'kron', 'photo-z']) {
      const hits = filterLabsHubEntries(LABS_HUB_CATALOG, 'all', q);
      assert.ok(
        hits.some((h) => h.id === 'eazy-sextractor'),
        `Expected LabsHub search "${q}" to match eazy-sextractor`,
      );
    }
  });

  it('enforces WCAG 2.2 AA dialog, tablist, keyboard Escape, and zero dot separators', () => {
    assert.match(modalSource, /setAttribute\('role',\s*'dialog'\)/);
    assert.match(modalSource, /setAttribute\('aria-modal',\s*'true'\)/);
    assert.match(modalSource, /role="tablist"/);
    assert.match(modalSource, /role="tab"/);
    assert.match(modalSource, /aria-selected="/);
    assert.match(modalSource, /e\.key === 'Escape'/);
    assert.match(modalSource, /window\.removeEventListener\('keydown',\s*this\.onKeyDown\)/);

    assert.equal(
      modalSource.includes('\u00b7') || modalSource.includes('\u2022'),
      false,
      'Modal source must not contain middle dots or bullet separators',
    );
    assert.equal(
      /fillText\([^)]*\$[^)]*\$/.test(modalSource),
      false,
      'Canvas fillText() must not contain raw LaTeX $...$ strings',
    );
  });

  it('wires the backend API, Dual-Engine status, and all four canonical exporters', () => {
    assert.match(modalSource, /\/api\/toolkits\/eazy-sextractor\/run/);
    assert.match(modalSource, /Dual-Engine status/);
    assert.match(modalSource, /class="ezs-kpi-grid" aria-label="Dual-Engine status"/);
    assert.equal(modalSource.includes('class="ezs-kpis"'), false);
    assert.match(modalSource, /zphot\.param/);
    assert.match(modalSource, /default\.sex/);
    assert.match(modalSource, /run_sep\.py/);
    assert.match(modalSource, /BibTeX/);
  });

  it('guards async runs with AbortController + monotonic runGen and aborts on close/destroy', () => {
    assert.match(modalSource, /new AbortController\(\)/);
    assert.match(modalSource, /signal:\s*controller\.signal/);
    assert.match(modalSource, /const gen = \+\+this\.runGen;/);
    assert.match(modalSource, /close\([^)]*\):\s*void\s*\{\s*this\.abortPendingRun\(\);/);
    assert.match(modalSource, /destroy\(\):\s*void\s*\{\s*this\.abortPendingRun\(\);/);
  });

  it('preserves valid zero numeric inputs (sys_err = 0, deblendMincont = 0) instead of overwriting with defaults', () => {
    assert.equal(parseFiniteInput('0', 0.03), 0);
    assert.equal(parseFiniteInput('0.0', 0.03), 0);
    assert.equal(parseFiniteInput('0', 0.005), 0);
    assert.equal(parseFiniteInput('0.05', 0.03), 0.05);
    assert.equal(parseFiniteInput('', 0.03), 0.03);
    assert.equal(parseFiniteInput('   ', 0.03), 0.03);
    assert.equal(parseFiniteInput('NaN', 0.03), 0.03);
    assert.equal(parseFiniteInput('Infinity', 0.03), 0.03);
  });

  it('registers eazy-sextractor for #600 pop-out parity and openLabByDeepLinkId', () => {
    const spec = getToolkitById('eazy-sextractor');
    assert.ok(spec, 'Expected eazy-sextractor in toolkitRegistry');
    assert.equal(spec.supportsPopout, true);
    assert.equal(spec.deepLinkLabId, 'eazy-sextractor');
    assert.equal(getToolkitById('eazy')?.id, 'eazy-sextractor');
    assert.equal(getToolkitById('sextractor')?.id, 'eazy-sextractor');

    const deck = generateCanonicalDeckPreview(spec, { objectName: 'JADES-GS-z8', redshift: 8.5 });
    assert.ok(deck.includes('zphot.param'));
    assert.ok(deck.includes('JADES-GS-z8'));
    assert.match(mainSource, /case 'eazy-sextractor':[\s\S]*?openEazySextractor\(\);/);
  });
});
