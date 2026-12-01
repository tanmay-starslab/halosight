import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { LABS_HUB_CATALOG, filterLabsHubEntries } from '../LabsHubModal';

const modalSource = readFileSync(
  resolve(process.cwd(), 'src/components/EazySextractorToolkitModal.ts'),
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
    assert.match(modalSource, /zphot\.param/);
    assert.match(modalSource, /default\.sex/);
    assert.match(modalSource, /run_sep\.py/);
    assert.match(modalSource, /BibTeX/);
  });
});
