import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { LABS_HUB_CATALOG } from '../LabsHubModal';
import { getToolkitById, normalizeToolkitId } from '../../lib/toolkitRegistry';

const src = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

describe('VpfitToolkitModal registration, Dual-Engine wiring, and UI invariants', () => {
  it('registers vpfit-toolkit in LABS_HUB_CATALOG, toolkitRegistry, and main.ts with pop-out parity', () => {
    const entry = LABS_HUB_CATALOG.find((e) => e.id === 'vpfit-toolkit');
    assert.ok(entry, 'vpfit-toolkit entry missing from LABS_HUB_CATALOG');
    assert.equal(entry.actionKey, 'onOpenVpfitToolkit');
    assert.equal(entry.category, 'cgm-spectroscopy');

    const toolkitSpec = getToolkitById('vpfit');
    assert.ok(toolkitSpec, 'vpfit missing from toolkitRegistry');
    assert.equal(toolkitSpec.deepLinkLabId, 'vpfit-toolkit');
    assert.equal(normalizeToolkitId('vpfit-toolkit'), 'vpfit');
    assert.equal(normalizeToolkitId('vpfit'), 'vpfit');

    const mainSrc = src('main.ts');
    assert.match(mainSrc, /createLazyModal\(\s*'vpfitToolkit'/);
    assert.match(mainSrc, /onOpenVpfitToolkit:\s*\(\)\s*=>\s*openVpfitToolkit\(\)/);
    assert.match(mainSrc, /onPopOut:\s*\(\)\s*=>\s*popOutToolkit\('vpfit'\)/);
    assert.match(mainSrc, /case 'vpfit-toolkit':/);
    assert.ok(
      !mainSrc.includes("dlToolkit === 'vpfit'"),
      'main.ts must not have a duplicate ?toolkit= branch bypassing activateToolkitPopout',
    );
  });

  it('wires AbortController cancellation, empty-table preservation, and Dual-Engine endpoints', () => {
    const modalSrc = src('components/VpfitToolkitModal.ts');
    assert.ok(modalSrc.includes('/api/toolkits/vpfit/run'), 'missing /api/toolkits/vpfit/run call');
    assert.ok(
      modalSrc.includes('/api/toolkits/vpfit/bridge'),
      'missing /api/toolkits/vpfit/bridge probe',
    );
    assert.ok(modalSrc.includes('vpfit.f26'), 'missing vpfit.f26 export tab');
    assert.ok(modalSrc.includes('run_voigtfit.py'), 'missing run_voigtfit.py export tab');
    assert.ok(modalSrc.includes('new AbortController()'), 'missing AbortController for fetch guards');
    assert.ok(modalSrc.includes('this.evalAbort?.abort()'), 'missing evalAbort cleanup');
    assert.ok(modalSrc.includes('this.bridgeAbort?.abort()'), 'missing bridgeAbort cleanup');
    assert.ok(
      modalSrc.includes('allow_empty_components = true'),
      'missing explicit empty-component table preservation',
    );
    assert.ok(modalSrc.includes('aria-pressed='), 'missing aria-pressed on Fix toggle buttons');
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

  it('supports Wave 3F user spectrum upload, honest provenance, 1-click cgm env install, upstream run, and CSV/JSON export', () => {
    const modalSrc = src('components/VpfitToolkitModal.ts');
    assert.ok(modalSrc.includes('TOOLKIT_UPLOAD_ACCEPT'), 'missing TOOLKIT_UPLOAD_ACCEPT');
    assert.ok(modalSrc.includes('parseUploadedToolkitFile'), 'missing parseUploadedToolkitFile');
    assert.ok(modalSrc.includes('type="file"'), 'missing file input');
    assert.ok(modalSrc.includes('observed_spectra'), 'missing observed_spectra upload wiring');
    assert.ok(modalSrc.includes('formatEngineProvenance'), 'missing formatEngineProvenance');
    assert.ok(modalSrc.includes('triggerToolkitEnvInstall'), 'missing triggerToolkitEnvInstall');
    assert.ok(modalSrc.includes('Analytical Preview'), 'missing Analytical Preview label');
    assert.ok(modalSrc.includes('Real Upstream'), 'missing Real Upstream prefix');
    assert.ok(modalSrc.includes('/api/upstream-spec/run-step'), 'missing upstream voigt_fit step wiring');
    assert.ok(modalSrc.includes('exportToolkitCsv'), 'missing CSV export');
    assert.ok(modalSrc.includes('exportToolkitJson'), 'missing JSON export');
  });
});
