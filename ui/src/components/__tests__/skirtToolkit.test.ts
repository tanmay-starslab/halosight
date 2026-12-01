import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';

const uiSrc = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

describe('SKIRT / RADMC-3D Toolkit Modal invariants', () => {
  it('registers skirtToolkit in main.ts and LabsHubModal.ts', () => {
    const mainTs = uiSrc('main.ts');
    const labsHub = uiSrc('components/LabsHubModal.ts');

    assert.match(mainTs, /createLazyModal\(\s*'skirtToolkit'/);
    assert.match(mainTs, /import\('\.\/components\/SkirtToolkitModal'\)/);
    assert.match(mainTs, /onOpenSkirtToolkit:\s*\(\)\s*=>\s*openSkirtToolkit\(\)/);
    assert.match(labsHub, /id:\s*'skirt-radmc3d-toolkit'/);
    assert.match(labsHub, /actionKey:\s*'onOpenSkirtToolkit'/);
  });

  it('meets WCAG 2.2 AA dialog, keyboard Escape, and light-theme rules with zero forbidden tokens', () => {
    const src = uiSrc('components/SkirtToolkitModal.ts');

    assert.match(src, /role="dialog"/);
    assert.match(src, /aria-modal="true"/);
    assert.match(src, /role="tablist"/);
    assert.match(src, /ev\.key === 'Escape'/);
    assert.match(src, /removeEventListener\('keydown'/);
    assert.match(src, /\[data-theme="light"\] \.skirt-card/);

    // Zero middle dots or bullet separators (U+00B7, U+2022)
    assert.equal(src.includes('\u00b7'), false, 'Found forbidden middle dot U+00B7');
    assert.equal(src.includes('\u2022'), false, 'Found forbidden bullet U+2022');

    // Zero raw LaTeX $...$ in canvas fillText() calls
    const fillTextCalls = src.match(/fillText\([^)]*\)/g) ?? [];
    for (const call of fillTextCalls) {
      assert.doesNotMatch(call, /\$[^$]+\$/, `Raw LaTeX in canvas fillText: ${call}`);
    }
  });

  it('wires POST /api/toolkits/skirt/run and exposes Dual-Engine status + SKIRT/RADMC-3D exports', () => {
    const src = uiSrc('components/SkirtToolkitModal.ts');

    assert.match(src, /\/api\/toolkits\/skirt\/run/);
    assert.match(src, /data-export-tab="ski"/);
    assert.match(src, /data-export-tab="radmc3d_inp"/);
    assert.match(src, /data-export-tab="run_py"/);
    assert.match(src, /data-export-tab="bibtex"/);
    assert.match(src, /data-role="engine-status"/);
    assert.match(src, /engine_status/);
  });
});
