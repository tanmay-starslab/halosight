import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  GALAPY_PRESET_IDS,
  defaultGalapyRequest,
  fmtGalapyFinite,
  fmtGalapySci,
  resolveGalapyPresetRequest,
} from '../GalapyToolkitModal';
import { LABS_HUB_CATALOG } from '../LabsHubModal';
import {
  getToolkitGlassIcon,
  hasToolkitGlassIcon,
  resolveToolkitGlassIconId,
} from '../../icons/toolkitGlassIcons';
import { getToolkitById, normalizeToolkitId } from '../../lib/toolkitRegistry';
import { parseToolkitFromSearch } from '../../state/workspaceRouter';

const src = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

describe('GalapyToolkitModal configuration, registration, and UI invariants', () => {
  it('exposes all 5 panchromatic galaxy presets and a valid default request', () => {
    assert.deepEqual(GALAPY_PRESET_IDS, [
      'highz_dsfg',
      'local_starburst',
      'mw_spiral',
      'quiescent_etg',
      'ulirg_merger',
    ]);
    const req = defaultGalapyRequest();
    assert.equal(req.preset_id, 'highz_dsfg');
    assert.equal(req.sfh_kind, 'in_situ');
    assert.ok(req.redshift >= 0 && req.redshift <= 12);
    assert.ok(req.tau_v_bc >= 0 && req.tau_v_ism >= 0);
    assert.ok(req.t_dust_bc_k > req.t_dust_ism_k);
    assert.equal(req.include_radio, true);

    const starburst = resolveGalapyPresetRequest('local_starburst');
    assert.ok(starburst);
    assert.equal(starburst.preset_id, 'local_starburst');
    assert.equal(starburst.redshift, 0.01);
    assert.equal(starburst.psi_max_msun_yr, 18.0);

    const spiral = resolveGalapyPresetRequest('mw_spiral');
    assert.ok(spiral);
    assert.equal(spiral.sfh_kind, 'delayed_exponential');
    assert.equal(spiral.age_gyr, 9.0);
    assert.equal(resolveGalapyPresetRequest('unknown_preset'), null);
  });

  it('formats finite and non-finite KPI values safely', () => {
    assert.equal(fmtGalapyFinite(10.845, 2), '10.85');
    assert.equal(fmtGalapyFinite(-2.5, 1), '\u22122.5');
    assert.equal(fmtGalapyFinite(Number.NaN, 2), '--');
    assert.equal(fmtGalapyFinite(Number.POSITIVE_INFINITY, 2), '--');
    assert.equal(fmtGalapySci(2.345e12, 2), '2.35e+12');
    assert.equal(fmtGalapySci(Number.NaN, 2), '--');
  });

  it('satisfies WCAG 2.2 AA modal semantics, AbortController lifecycle, and clean typography', () => {
    const modalSrc = src('components/GalapyToolkitModal.ts');
    assert.ok(!modalSrc.includes('\u00b7'), 'Must not contain middle dot U+00B7');
    assert.ok(!modalSrc.includes('\u2022'), 'Must not contain bullet U+2022');
    assert.match(modalSrc, /role="dialog"/);
    assert.match(modalSrc, /aria-modal="true"/);
    assert.match(modalSrc, /role="tablist"/);
    assert.match(modalSrc, /role="tab"/);
    assert.match(modalSrc, /aria-selected=/);
    assert.match(modalSrc, /:focus-visible/);
    assert.match(modalSrc, /prefers-reduced-motion/);
    assert.match(modalSrc, /\/api\/toolkits\/galapy\/status/);
    assert.match(modalSrc, /\/api\/toolkits\/galapy\/run/);
    assert.match(modalSrc, /new AbortController\(\)/);
    assert.match(modalSrc, /runRequestGen/);
    assert.match(modalSrc, /statusRequestGen/);
    assert.match(modalSrc, /abortPendingRequests\(\)/);
    assert.ok(!modalSrc.includes(' title="'), 'Must use data-tooltip instead of native title attribute');
    assert.match(modalSrc, /\[data-theme="light"\]\s+\.gp-tk-dialog\s*\{/);
    assert.match(modalSrc, /\[data-theme="light"\]\s+\.gp-tk-badge\s*\{/);
  });

  it('is registered in toolkitRegistry, toolkitGlassIcons, LabsHubModal, CommandPalette, and main.ts', () => {
    const entry = LABS_HUB_CATALOG.find((e) => e.id === 'galapy');
    assert.ok(entry, 'galapy entry missing from LABS_HUB_CATALOG');
    assert.equal(entry.actionKey, 'onOpenGalapyToolkit');

    const toolkitSpec = getToolkitById('galapy');
    assert.ok(toolkitSpec, 'galapy entry missing from toolkitRegistry');
    assert.equal(toolkitSpec.deepLinkLabId, 'galapy');
    assert.equal(normalizeToolkitId('galapy'), 'galapy');
    assert.equal(normalizeToolkitId('galapy-toolkit'), 'galapy');
    assert.equal(parseToolkitFromSearch('?toolkit=galapy'), 'galapy');

    assert.equal(hasToolkitGlassIcon('galapy'), true);
    assert.equal(resolveToolkitGlassIconId('galapy-toolkit'), 'galapy');
    const svg = getToolkitGlassIcon('galapy', 30);
    assert.ok(svg.includes('<svg') && svg.includes('hstk-galapy-'));

    const mainSrc = src('main.ts');
    assert.match(mainSrc, /createLazyModal\(\s*'galapyToolkit'/);
    assert.match(mainSrc, /onPopOut:\s*\(\)\s*=>\s*popOutToolkit\('galapy'\)/);
    assert.match(mainSrc, /onOpenGalapyToolkit:/);
  });
});
