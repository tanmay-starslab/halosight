import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { CAMB_CLASS_PRESETS } from '../CambClassToolkitModal';
import { LABS_HUB_CATALOG } from '../LabsHubModal';
import {
  generateCanonicalDeckPreview,
  getToolkitById,
  normalizeToolkitId,
} from '../../lib/toolkitRegistry';

const readUi = (rel: string): string => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

describe('CambClassToolkitModal registration, Dual-Engine wiring, and WCAG 2.2 AA invariants', () => {
  it('is registered in LABS_HUB_CATALOG, toolkitRegistry, and lazily wired in main.ts', () => {
    const entry = LABS_HUB_CATALOG.find((e) => e.id === 'camb-class-toolkit');
    assert.ok(entry, 'camb-class-toolkit entry missing from LABS_HUB_CATALOG');
    assert.equal(entry.actionKey, 'onOpenCambClassToolkit');
    assert.equal(entry.category, 'cosmology-exoplanets');

    const spec = getToolkitById('camb-class');
    assert.ok(spec, 'camb-class spec missing from toolkitRegistry');
    assert.equal(spec.supportsPopout, true);
    assert.equal(spec.deepLinkLabId, 'camb-class-toolkit');
    assert.equal(normalizeToolkitId('camb'), 'camb-class');
    assert.equal(normalizeToolkitId('class'), 'camb-class');
    assert.equal(normalizeToolkitId('classy'), 'camb-class');
    assert.equal(normalizeToolkitId('camb-class-toolkit'), 'camb-class');

    const preview = generateCanonicalDeckPreview(spec, {
      objectName: 'Planck18',
      scale: 'Cosmology',
      redshift: 0.5,
    });
    assert.match(preview, /import camb/);
    assert.match(preview, /redshifts=\[0\.5000\]/);

    const mainSrc = readUi('main.ts');
    assert.match(mainSrc, /createLazyModal\(\s*'cambClassToolkit'/);
    assert.match(mainSrc, /import\('\.\/components\/CambClassToolkitModal'\)/);
    assert.match(mainSrc, /onOpenCambClassToolkit:\s*\(\)\s*=>\s*openCambClassToolkit\(\)/);
    assert.match(mainSrc, /case 'camb-class-toolkit':/);
  });

  it('defines all five cosmology benchmark presets with physically valid parameters', () => {
    const keys = Object.keys(CAMB_CLASS_PRESETS);
    assert.deepEqual(keys, [
      'planck18_lcdm',
      'desi_dr1_w0wa',
      'massive_neutrinos_03ev',
      'hubble_tension_sh0es',
      'inflation_r003_bicep',
    ]);
    assert.equal(CAMB_CLASS_PRESETS.massive_neutrinos_03ev.sumMnuEv, 0.3);
    assert.equal(CAMB_CLASS_PRESETS.desi_dr1_w0wa.wa, -0.75);
    assert.equal(CAMB_CLASS_PRESETS.inflation_r003_bicep.rTensor, 0.03);
  });

  it('wires Dual-Engine API endpoints, AbortController, request-gen guards, and preset clearing', () => {
    const src = readUi('components/CambClassToolkitModal.ts');
    assert.match(src, /\/api\/toolkits\/camb-class\/status/);
    assert.match(src, /\/api\/toolkits\/camb-class\/run/);
    assert.match(src, /new AbortController\(\)/);
    assert.match(src, /this\.runRequestGen/);
    assert.match(src, /this\.statusRequestGen/);
    assert.match(src, /this\.runAbortController\.abort\(\)/);
    assert.match(src, /this\.statusAbortController\.abort\(\)/);
    assert.match(src, /this\.params\.preset = null;/);
    assert.match(src, /openOpts\?\.presetId/);
  });

  it('satisfies WCAG 2.2 AA ARIA, roving tablist, focus trap, finite-safe formatting, and zero forbidden chars', () => {
    const src = readUi('components/CambClassToolkitModal.ts');
    assert.equal(src.includes('\u00b7'), false, 'Forbidden middle dot U+00B7 found');
    assert.equal(src.includes('\u2022'), false, 'Forbidden bullet U+2022 found');
    assert.match(src, /setAttribute\('role',\s*'dialog'\)/);
    assert.match(src, /setAttribute\('aria-modal',\s*'true'\)/);
    assert.match(src, /role="tablist"/);
    assert.match(src, /role="tab"/);
    assert.match(src, /bindRovingTablist/);
    assert.match(src, /syncRovingTablistState/);
    assert.match(src, /:focus-visible/);
    assert.match(src, /if \(this\.previouslyFocused && document\.contains\(this\.previouslyFocused\)\)/);
    assert.match(src, /this\.previouslyFocused\.focus\(\)/);
    assert.match(src, /import \{ safeExp, safeFixed \} from '\.\.\/utils\/safeFormat'/);

    const fillTextCalls = src.match(/fillText\([^)]*\)/g) ?? [];
    assert.ok(fillTextCalls.length > 0, 'Expected canvas fillText calls');
    for (const call of fillTextCalls) {
      assert.equal(/\$[^$]+\$/.test(call), false, `Raw LaTeX in fillText: ${call}`);
    }
  });

  it('supports user CSV/FITS/JSON upload, honest provenance with 1-click install, and script/JSON/CSV export', () => {
    const src = readUi('components/CambClassToolkitModal.ts');
    assert.match(src, /TOOLKIT_UPLOAD_ACCEPT/);
    assert.match(src, /parseUploadedToolkitFile/);
    assert.match(src, /id="camb-upload-btn"/);
    assert.match(src, /formatEngineProvenance/);
    assert.match(src, /triggerToolkitEnvInstall/);
    assert.match(src, /\/api\/toolkits\/camb-class\/upstream/);
    assert.match(src, /Analytical Preview/);
    assert.match(src, /id="camb-install-env-btn"/);
    assert.match(src, /id="camb-export-json-btn"/);
    assert.match(src, /id="camb-export-csv-btn"/);
    assert.match(src, /exportToolkitJson/);
    assert.match(src, /exportToolkitCsv/);
  });
});
