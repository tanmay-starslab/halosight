import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { LABS_HUB_CATALOG } from '../LabsHubModal';

const src = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

describe('VpfitToolkitModal registration, Dual-Engine wiring, and UI invariants', () => {
  it('registers vpfit-toolkit in LABS_HUB_CATALOG and main.ts with pop-out deep-link support', () => {
    const entry = LABS_HUB_CATALOG.find((e) => e.id === 'vpfit-toolkit');
    assert.ok(entry, 'vpfit-toolkit entry missing from LABS_HUB_CATALOG');
    assert.equal(entry.actionKey, 'onOpenVpfitToolkit');
    assert.equal(entry.category, 'cgm-spectroscopy');

    const mainSrc = src('main.ts');
    assert.match(mainSrc, /createLazyModal\(\s*'vpfitToolkit'/);
    assert.match(mainSrc, /onOpenVpfitToolkit:\s*\(\)\s*=>\s*openVpfitToolkit\(\)/);
    assert.match(mainSrc, /dlToolkit === 'vpfit'/);
  });

  it('wires both native Rust evaluation and Dual-Engine bridge endpoints', () => {
    const modalSrc = src('components/VpfitToolkitModal.ts');
    assert.ok(modalSrc.includes('/api/toolkits/vpfit/run'), 'missing /api/toolkits/vpfit/run call');
    assert.ok(
      modalSrc.includes('/api/toolkits/vpfit/bridge'),
      'missing /api/toolkits/vpfit/bridge probe',
    );
    assert.ok(modalSrc.includes('vpfit.f26'), 'missing vpfit.f26 export tab');
    assert.ok(modalSrc.includes('run_voigtfit.py'), 'missing run_voigtfit.py export tab');
  });

  it('satisfies WCAG 2.2 AA dialog/tablist semantics and typography invariants', () => {
    const modalSrc = src('components/VpfitToolkitModal.ts');
    assert.ok(modalSrc.includes('role="dialog"'));
    assert.ok(modalSrc.includes('aria-modal="true"'));
    assert.ok(modalSrc.includes('aria-labelledby="vpfit-modal-title"'));
    assert.ok(modalSrc.includes('role="tablist"'));
    assert.ok(modalSrc.includes('role="tab"'));

    // Zero dot separators (U+00B7, U+2022)
    assert.ok(!modalSrc.includes('\u00b7'), 'Forbidden middle dot U+00B7 in VpfitToolkitModal.ts');
    assert.ok(!modalSrc.includes('\u2022'), 'Forbidden bullet U+2022 in VpfitToolkitModal.ts');

    // Zero raw LaTeX $...$ inside canvas fillText() (ignoring JS template interpolations ${...})
    const fillTextCalls = modalSrc.match(/fillText\([^)]*\)/g) ?? [];
    assert.ok(fillTextCalls.length > 0, 'Expected canvas fillText calls');
    for (const call of fillTextCalls) {
      const stripped = call.replace(/\$\{[^}]*\}/g, '');
      assert.ok(!/\$[^$]+\$/.test(stripped), `Raw LaTeX found in fillText: ${call}`);
    }
  });
});
