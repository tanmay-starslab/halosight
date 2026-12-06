import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  RASCAS_PRESET_IDS,
  defaultRascasRequest,
  fmtFinite,
  fmtSci,
} from '../RascasToolkitModal';
import { LABS_HUB_CATALOG } from '../LabsHubModal';
import { getToolkitGlassIcon, hasToolkitGlassIcon, resolveToolkitGlassIconId } from '../../icons/toolkitGlassIcons';
import { getToolkitById, normalizeToolkitId } from '../../lib/toolkitRegistry';
import { parseToolkitFromSearch } from '../../state/workspaceRouter';

const src = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

describe('RascasToolkitModal configuration, registration, and UI invariants', () => {
  it('exposes all 5 MUSE/KCWI CGM presets and a valid default request', () => {
    assert.deepEqual(RASCAS_PRESET_IDS, [
      'muse_lya_outflow_z3',
      'kcwi_lya_inflow_z23',
      'muse_mgii_halo_z10',
      'kcwi_civ_nebula_z26',
      'muse_mxdf_static_z42',
    ]);
    const req = defaultRascasRequest();
    assert.equal(req.preset_id, 'muse_lya_outflow_z3');
    assert.equal(req.line, 'lya');
    assert.equal(req.instrument, 'muse_wide');
    assert.ok(req.redshift >= 0.05 && req.redshift <= 10);
    assert.ok(req.log_nhi_cm2 >= 16 && req.log_nhi_cm2 <= 22);
    assert.ok(req.n_spatial >= 12 && req.n_spatial <= 40);
    assert.ok(req.n_vel >= 24 && req.n_vel <= 128);
  });

  it('formats finite and non-finite KPI values safely', () => {
    assert.equal(fmtFinite(0.426, 2), '0.43');
    assert.equal(fmtFinite(-115.2, 1), '\u2212115.2');
    assert.equal(fmtFinite(Number.NaN, 2), '--');
    assert.equal(fmtFinite(Number.POSITIVE_INFINITY, 2), '--');
    assert.equal(fmtSci(3.5e42, 2), '3.50e+42');
    assert.equal(fmtSci(Number.NaN, 1), '--');
  });

  it('satisfies WCAG 2.2 AA modal semantics, AbortController lifecycle, and clean typography', () => {
    const modalSrc = src('components/RascasToolkitModal.ts');
    assert.ok(!modalSrc.includes('\u00b7'), 'Must not contain middle dot U+00B7');
    assert.ok(!modalSrc.includes('\u2022'), 'Must not contain bullet U+2022');
    assert.match(modalSrc, /role="dialog"/);
    assert.match(modalSrc, /aria-modal="true"/);
    assert.match(modalSrc, /role="tablist"/);
    assert.match(modalSrc, /role="tab"/);
    assert.match(modalSrc, /aria-selected=/);
    assert.match(modalSrc, /:focus-visible/);
    assert.match(modalSrc, /prefers-reduced-motion/);
    assert.match(modalSrc, /\/api\/toolkits\/rascas\/status/);
    assert.match(modalSrc, /\/api\/toolkits\/rascas\/run/);
    assert.match(modalSrc, /new AbortController\(\)/);
    assert.match(modalSrc, /runRequestGen/);
    assert.match(modalSrc, /statusRequestGen/);
    assert.match(modalSrc, /abortPendingRequests\(\)/);
    assert.ok(!modalSrc.includes(' title="'), 'Must use data-tooltip instead of native title attribute');
    assert.match(modalSrc, /\[data-theme="light"\]\s+\.rascas-tk-dialog\s*\{/);
    assert.match(modalSrc, /\[data-theme="light"\]\s+\.rascas-tk-badge\s*\{/);
    assert.match(modalSrc, /\[data-theme="light"\]\s+\.rascas-tk-kpi\s*\{/);
  });

  it('is registered in toolkitRegistry, toolkitGlassIcons, LabsHubModal, CommandPalette, and main.ts', () => {
    const entry = LABS_HUB_CATALOG.find((e) => e.id === 'rascas');
    assert.ok(entry, 'rascas must be in LABS_HUB_CATALOG');
    assert.equal(entry.actionKey, 'onOpenRascasToolkit');
    assert.equal(entry.category, 'cgm-spectroscopy');

    assert.equal(normalizeToolkitId('rascas'), 'rascas');
    assert.equal(normalizeToolkitId('rascas-toolkit'), 'rascas');
    assert.equal(normalizeToolkitId('rascas-colt'), 'rascas');
    assert.equal(normalizeToolkitId('colt'), 'rascas');
    assert.ok(getToolkitById('rascas'));
    assert.equal(parseToolkitFromSearch('?toolkit=rascas'), 'rascas');

    assert.equal(hasToolkitGlassIcon('rascas'), true);
    assert.equal(resolveToolkitGlassIconId('rascas-colt'), 'rascas');
    const svg = getToolkitGlassIcon('rascas', 28);
    assert.match(svg, /hstk-rascas-i\d+-bg/);

    const paletteSrc = src('components/CommandPalette.ts');
    assert.match(paletteSrc, /onOpenRascasToolkit/);
    const mainSrc = src('main.ts');
    assert.match(mainSrc, /RascasToolkitModal/);
    assert.match(mainSrc, /onOpenRascasToolkit:/);
    assert.match(mainSrc, /openRascasToolkit\(\{\s*presetId:\s*presetId\s*\?\?\s*null\s*\}\)/);

    const modalSrc = src('components/RascasToolkitModal.ts');
    assert.match(modalSrc, /font-family:\s*var\(--font-mono\);/);
    assert.doesNotMatch(modalSrc, /font-family:\s*ui-monospace/);
    assert.match(modalSrc, /\.rascas-tk-btn-primary\s*\{\s*background:\s*#0369a1;/);
    assert.match(modalSrc, /open\(opts\?:\s*\{\s*popout\?:\s*boolean;\s*presetId\?:\s*string\s*\|\s*null\s*\}\)/);
    assert.match(modalSrc, /r_arcsec,r_kpc,sb_1e18,sb_err_1e18,moment1_kms,moment2_kms/);
    assert.match(modalSrc, /createRealDataBridgeBar/);
    assert.match(modalSrc, /resolveHonestEngineProvenance/);
    assert.match(modalSrc, /augmentScriptWithUpload/);
    assert.match(modalSrc, /Analytical Preview/);
  });
});
