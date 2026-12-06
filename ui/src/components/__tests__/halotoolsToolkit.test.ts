import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { HOD_PRESETS, defaultHalotoolsRequest } from '../HalotoolsToolkitModal';
import { LABS_HUB_CATALOG } from '../LabsHubModal';
import { getToolkitById, normalizeToolkitId } from '../../lib/toolkitRegistry';
import { parseToolkitFromSearch } from '../../state/workspaceRouter';

const src = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

describe('HalotoolsToolkitModal configuration, registration, and UI invariants', () => {
  it('exposes 5 literature galaxy survey HOD presets with valid Zheng+07 parameters', () => {
    assert.equal(HOD_PRESETS.length, 5);
    const ids = HOD_PRESETS.map((p) => p.id);
    assert.deepEqual(ids, ['sdss_mr21', 'sdss_mr20', 'boss_cmass', 'desi_lrg', 'desi_elg']);
    for (const p of HOD_PRESETS) {
      assert.ok(p.log_m_min >= 10 && p.log_m_min <= 15);
      assert.ok(p.sigma_log_m > 0 && p.sigma_log_m <= 2);
      assert.ok(p.log_m1 > p.log_m0);
      assert.ok(p.alpha > 0.1 && p.alpha < 2.5);
      assert.ok(p.redshift >= 0 && p.redshift <= 5);
    }
  });

  it('produces a valid, bounded defaultHalotoolsRequest payload', () => {
    const req = defaultHalotoolsRequest('boss_cmass');
    assert.equal(req.preset, 'boss_cmass');
    assert.equal(req.halo_model, 'tinker10');
    assert.equal(req.modulate_with_cen, true);
    assert.ok(Number.isFinite(req.log_m_min) && req.log_m_min > 12.5);
    assert.ok(Number.isFinite(req.pi_max_mpc_h) && req.pi_max_mpc_h >= 5);
    assert.ok(req.omega_b > 0 && req.omega_b < req.omega_m * 0.5);
  });

  it('satisfies WCAG 2.2 AA modal semantics, request cancellation, and clean typography', () => {
    const modalSrc = src('components/HalotoolsToolkitModal.ts');
    assert.ok(!modalSrc.includes('\u00b7'), 'Must not contain middle dot U+00B7');
    assert.ok(!modalSrc.includes('\u2022'), 'Must not contain bullet U+2022');
    assert.match(modalSrc, /role="dialog"/);
    assert.match(modalSrc, /aria-modal="true"/);
    assert.match(modalSrc, /role="tablist"/);
    assert.match(modalSrc, /role="tab"/);
    assert.match(modalSrc, /aria-selected=/);
    assert.match(modalSrc, /:focus-visible/);
    assert.match(modalSrc, /\/api\/toolkits\/halotools\/status/);
    assert.match(modalSrc, /\/api\/toolkits\/halotools\/run/);
    assert.match(modalSrc, /new AbortController\(\)/);
    assert.match(modalSrc, /runRequestGen/);
    assert.match(modalSrc, /statusRequestGen/);
    assert.match(modalSrc, /abortPendingRequests\(\)/);
    assert.match(modalSrc, /workspaceRouter\.popOutToolkit\('halotools'\)/);
    assert.match(modalSrc, /python_available:\s*boolean/);
    assert.doesNotMatch(modalSrc, /python_executable/);
  });

  it('uses halomod Zheng05 model name in the external deck snippet', () => {
    const registrySrc = src('lib/toolkitRegistry.ts');
    assert.match(registrySrc, /TracerHaloModel\(z=\$\{z\.toFixed\(4\)\}, hod_model="Zheng05"\)/);
    assert.doesNotMatch(registrySrc, /hod_model="Zheng07"/);
  });

  it('is registered in LabsHubModal, toolkitRegistry, and main.ts with pop-out parity', () => {
    const entry = LABS_HUB_CATALOG.find((e) => e.id === 'halotools');
    assert.ok(entry, 'halotools entry missing from LABS_HUB_CATALOG');
    assert.equal(entry.actionKey, 'onOpenHalotoolsToolkit');

    const toolkitSpec = getToolkitById('halotools');
    assert.ok(toolkitSpec, 'halotools entry missing from toolkitRegistry');
    assert.equal(toolkitSpec.deepLinkLabId, 'halotools');
    assert.equal(normalizeToolkitId('halomod'), 'halotools');
    assert.equal(parseToolkitFromSearch('?toolkit=halotools'), 'halotools');
    assert.equal(parseToolkitFromSearch('?toolkit=halomod'), 'halotools');

    const mainSrc = src('main.ts');
    assert.match(mainSrc, /createLazyModal\(\s*'halotoolsToolkit'/);
    assert.match(mainSrc, /onPopOut:\s*\(\)\s*=>\s*popOutToolkit\('halotools'\)/);
    assert.doesNotMatch(mainSrc, /dlToolkit === 'halotools'/);
    assert.match(mainSrc, /onOpenHalotoolsToolkit:/);
  });

  it('supports user CSV/FITS/JSON upload, honest provenance with 1-click install, and script/JSON/CSV export', () => {
    const modalSrc = src('components/HalotoolsToolkitModal.ts');
    assert.match(modalSrc, /TOOLKIT_UPLOAD_ACCEPT/);
    assert.match(modalSrc, /parseUploadedToolkitFile/);
    assert.match(modalSrc, /id="ht-upload-btn"/);
    assert.match(modalSrc, /formatEngineProvenance/);
    assert.match(modalSrc, /triggerToolkitEnvInstall/);
    assert.match(modalSrc, /\/api\/toolkits\/halotools\/upstream/);
    assert.match(modalSrc, /Analytical Preview/);
    assert.match(modalSrc, /id="ht-install-env-btn"/);
    assert.match(modalSrc, /id="ht-export-json-btn"/);
    assert.match(modalSrc, /id="ht-export-csv-btn"/);
    assert.match(modalSrc, /exportToolkitJson/);
    assert.match(modalSrc, /exportToolkitCsv/);
  });
});
