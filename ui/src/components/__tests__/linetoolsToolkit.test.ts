import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  LINETOOLS_PRESET_IDS,
  defaultLinetoolsRequest,
  fmtFinite,
  fmtSci,
} from '../LinetoolsToolkitModal';
import { LABS_HUB_CATALOG } from '../LabsHubModal';
import { getToolkitGlassIcon, hasToolkitGlassIcon, resolveToolkitGlassIconId } from '../../icons/toolkitGlassIcons';
import { getToolkitById, normalizeToolkitId } from '../../lib/toolkitRegistry';
import { parseToolkitFromSearch } from '../../state/workspaceRouter';

const src = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

describe('LinetoolsToolkitModal configuration, registration, and UI invariants', () => {
  it('exposes all 5 CGM/IGM/DLA presets and a valid default request', () => {
    assert.deepEqual(LINETOOLS_PRESET_IDS, [
      'cos_halos_lstar',
      'dla_metal_rich',
      'high_ion_warm_hot',
      'mgii_outflow_doublet',
      'weak_igm_lyman_forest',
    ]);
    const req = defaultLinetoolsRequest();
    assert.equal(req.preset_id, 'cos_halos_lstar');
    assert.ok(req.z_abs >= 0 && req.z_abs <= 12);
    assert.ok(req.transitions.length >= 5);
    assert.ok(req.v_int_min_kms < req.v_int_max_kms);
    assert.ok(req.resolving_power >= 1000 && req.resolving_power <= 150000);
    assert.ok(req.snr >= 3 && req.snr <= 500);
  });

  it('formats finite and non-finite KPI values safely', () => {
    assert.equal(fmtFinite(14.185, 2), '14.19');
    assert.equal(fmtFinite(-42.5, 1), '\u221242.5');
    assert.equal(fmtFinite(Number.NaN, 2), '--');
    assert.equal(fmtFinite(Number.POSITIVE_INFINITY, 2), '--');
    assert.equal(fmtSci(3.768e14, 2), '3.77e+14');
    assert.equal(fmtSci(Number.NaN, 1), '--');
  });

  it('satisfies WCAG 2.2 AA modal semantics, AbortController lifecycle, and clean typography', () => {
    const modalSrc = src('components/LinetoolsToolkitModal.ts');
    assert.ok(!modalSrc.includes('\u00b7'), 'Must not contain middle dot U+00B7');
    assert.ok(!modalSrc.includes('\u2022'), 'Must not contain bullet U+2022');
    assert.match(modalSrc, /role="dialog"/);
    assert.match(modalSrc, /aria-modal="true"/);
    assert.match(modalSrc, /role="tablist"/);
    assert.match(modalSrc, /role="tab"/);
    assert.match(modalSrc, /aria-selected=/);
    assert.match(modalSrc, /:focus-visible/);
    assert.match(modalSrc, /prefers-reduced-motion/);
    assert.match(modalSrc, /\/api\/toolkits\/linetools\/status/);
    assert.match(modalSrc, /\/api\/toolkits\/linetools\/run/);
    assert.match(modalSrc, /new AbortController\(\)/);
    assert.match(modalSrc, /runRequestGen/);
    assert.match(modalSrc, /statusRequestGen/);
    assert.match(modalSrc, /abortPendingRequests\(\)/);
    assert.ok(!modalSrc.includes(' title="'), 'Must use data-tooltip instead of native title attribute');
    assert.match(modalSrc, /\[data-theme="light"\]\s+\.lt-tk-dialog\s*\{/);
    assert.match(modalSrc, /\[data-theme="light"\]\s+\.lt-tk-badge\s*\{/);
    assert.match(modalSrc, /\[data-theme="light"\]\s+\.lt-tk-kpi\s*\{/);
  });

  it('is registered in toolkitRegistry, toolkitGlassIcons, LabsHubModal, CommandPalette, and main.ts', () => {
    const entry = LABS_HUB_CATALOG.find((e) => e.id === 'linetools');
    assert.ok(entry, 'linetools entry missing from LABS_HUB_CATALOG');
    assert.equal(entry.actionKey, 'onOpenLinetoolsToolkit');

    const toolkitSpec = getToolkitById('linetools');
    assert.ok(toolkitSpec, 'linetools entry missing from toolkitRegistry');
    assert.equal(toolkitSpec.deepLinkLabId, 'linetools');
    assert.equal(normalizeToolkitId('linetools'), 'linetools');
    assert.equal(normalizeToolkitId('pypeit-linetools'), 'linetools');
    assert.equal(parseToolkitFromSearch('?toolkit=linetools'), 'linetools');

    assert.equal(hasToolkitGlassIcon('linetools'), true);
    assert.equal(resolveToolkitGlassIconId('linetools-toolkit'), 'linetools');
    const svg = getToolkitGlassIcon('linetools', 30);
    assert.ok(svg.includes('<svg') && svg.includes('hstk-linetools-'));

    const mainSrc = src('main.ts');
    assert.match(mainSrc, /createLazyModal\(\s*'linetoolsToolkit'/);
    assert.match(mainSrc, /onPopOut:\s*\(\)\s*=>\s*popOutToolkit\('linetools'\)/);
    assert.match(mainSrc, /onOpenLinetoolsToolkit:/);
  });
});
