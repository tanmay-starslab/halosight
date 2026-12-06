import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  PYIGM_PRESET_IDS,
  defaultPyigmRequest,
  fmtPyigmFinite,
} from '../PyigmToolkitModal';
import { LABS_HUB_CATALOG } from '../LabsHubModal';
import { getToolkitGlassIcon, hasToolkitGlassIcon } from '../../icons/toolkitGlassIcons';
import { generateCanonicalDeckPreview, getToolkitById, normalizeToolkitId } from '../../lib/toolkitRegistry';
import { parseToolkitFromSearch } from '../../state/workspaceRouter';

const src = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

describe('PyigmToolkitModal configuration, registration, and UI invariants', () => {
  it('exposes all 5 IGM/CGM presets and a valid default request', () => {
    assert.deepEqual(PYIGM_PRESET_IDS, [
      'cos_halos_z02',
      'kbss_z24',
      'inoue14_igm_z3',
      'worseck14_z45',
      'quiescent_dla_z1',
    ]);
    const req = defaultPyigmRequest();
    assert.equal(req.preset_id, 'kbss_z24');
    assert.equal(req.cddf_model, 'prochaska2014');
    assert.ok(req.redshift >= 0.0 && req.redshift <= 6.5);
    assert.ok(req.log_nhi_max - req.log_nhi_min >= 1.0);
    assert.ok(req.dpl_beta_2 > req.dpl_beta_1);
    assert.ok(req.r_vir_kpc >= 30 && req.r_vir_kpc <= 600);
  });

  it('formats finite and non-finite KPI values safely', () => {
    assert.equal(fmtPyigmFinite(37.123, 1), '37.1');
    assert.equal(fmtPyigmFinite(-2.45, 2), '\u22122.45');
    assert.equal(fmtPyigmFinite(Number.NaN, 2), '--');
    assert.equal(fmtPyigmFinite(Number.POSITIVE_INFINITY, 2), '--');
  });

  it('satisfies WCAG 2.2 AA modal semantics, Light-theme overrides, reduced-motion, and AbortController lifecycle', () => {
    const modalSrc = src('components/PyigmToolkitModal.ts');
    assert.ok(!modalSrc.includes('\u00b7'), 'Must not contain middle dot U+00B7');
    assert.ok(!modalSrc.includes('\u2022'), 'Must not contain bullet U+2022');
    assert.match(modalSrc, /role="dialog"/);
    assert.match(modalSrc, /aria-modal="true"/);
    assert.match(modalSrc, /role="tablist"/);
    assert.match(modalSrc, /role="tab"/);
    assert.match(modalSrc, /aria-selected=/);
    assert.match(modalSrc, /:focus-visible/);
    assert.match(modalSrc, /prefers-reduced-motion/);
    assert.match(modalSrc, /\/api\/toolkits\/pyigm\/status/);
    assert.match(modalSrc, /\/api\/toolkits\/pyigm\/run/);
    assert.match(modalSrc, /new AbortController\(\)/);
    assert.match(modalSrc, /runRequestGen/);
    assert.match(modalSrc, /statusRequestGen/);
    assert.match(modalSrc, /abortPendingRequests\(\)/);
    assert.ok(!modalSrc.includes('python_executable'), 'Must not reference raw python_executable path');
    assert.match(modalSrc, /\[data-theme="light"\]\s+\.pyigm-tk-badge\s*\{/);
    assert.match(modalSrc, /\[data-theme="light"\]\s+\.pyigm-tk-kpi\s*\{/);
    assert.match(modalSrc, /\[data-theme="light"\]\s+\.pyigm-tk-canvas-card\s*\{/);
  });

  it('is registered in LABS_HUB_CATALOG, toolkitRegistry, toolkitGlassIcons, CommandPalette, deepLinks, and main.ts', () => {
    const entry = LABS_HUB_CATALOG.find((e) => e.id === 'pyigm');
    assert.ok(entry, 'pyigm entry missing from LABS_HUB_CATALOG');
    assert.equal(entry.actionKey, 'onOpenPyigmToolkit');

    const spec = getToolkitById('pyigm');
    assert.ok(spec, 'pyigm entry missing from toolkitRegistry');
    assert.equal(spec.deepLinkLabId, 'pyigm');
    assert.equal(normalizeToolkitId('pyigm-toolkit'), 'pyigm');
    assert.equal(parseToolkitFromSearch('?toolkit=pyigm'), 'pyigm');

    const preview = generateCanonicalDeckPreview(spec, { objectName: 'QSO-J1234', redshift: 2.4 });
    assert.ok(preview.includes('FNModel'));

    assert.equal(hasToolkitGlassIcon('pyigm'), true);
    const svg = getToolkitGlassIcon('pyigm', 28);
    assert.ok(svg.includes('<svg') && svg.includes('hstk-pyigm-'));

    const mainSrc = src('main.ts');
    assert.match(mainSrc, /createLazyModal\(\s*'pyigmToolkit'/);
    assert.match(mainSrc, /onPopOut:\s*\(\)\s*=>\s*popOutToolkit\('pyigm'\)/);
    assert.match(mainSrc, /onOpenPyigmToolkit:/);
  });

  it('supports user CSV/FITS/JSON upload, honest provenance with 1-click install, and script/JSON/CSV export', () => {
    const modalSrc = src('components/PyigmToolkitModal.ts');
    assert.match(modalSrc, /TOOLKIT_UPLOAD_ACCEPT/);
    assert.match(modalSrc, /parseUploadedToolkitFile/);
    assert.match(modalSrc, /data-action="upload-file"/);
    assert.match(modalSrc, /formatEngineProvenance/);
    assert.match(modalSrc, /triggerToolkitEnvInstall/);
    assert.match(modalSrc, /\/api\/toolkits\/pyigm\/upstream/);
    assert.match(modalSrc, /Analytical Preview/);
    assert.match(modalSrc, /data-action="install-env"/);
    assert.match(modalSrc, /exportToolkitJson/);
    assert.match(modalSrc, /data-action="export-csv"/);
    assert.match(modalSrc, /data-action="export-py"/);
  });
});
