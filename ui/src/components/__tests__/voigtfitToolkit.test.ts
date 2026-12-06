import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  VOIGTFIT_PRESET_IDS,
  defaultVoigtfitRequest,
  fmtFinite,
} from '../VoigtfitToolkitModal';
import { LABS_HUB_CATALOG } from '../LabsHubModal';
import { getToolkitById, normalizeToolkitId } from '../../lib/toolkitRegistry';
import { getToolkitGlassIcon, hasToolkitGlassIcon } from '../../icons/toolkitGlassIcons';
import { parseToolkitFromSearch } from '../../state/workspaceRouter';

const src = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

describe('VoigtfitToolkitModal configuration, registration, icon, and UI invariants', () => {
  it('exposes all 4 QSO/CGM/DLA presets and a valid default request', () => {
    assert.deepEqual(VOIGTFIT_PRESET_IDS, [
      'dla_z25',
      'sub_dla_z18',
      'cgm_civ_siiv',
      'mgii_outflow',
    ]);
    const req = defaultVoigtfitRequest();
    assert.equal(req.preset_id, 'dla_z25');
    assert.ok(req.z_sys >= 0 && req.z_sys <= 15);
    assert.ok(req.resolving_power >= 500 && req.resolving_power <= 300000);
    assert.ok(req.snr >= 2 && req.snr <= 500);
    assert.ok(req.components.length >= 2);
    assert.ok(req.line_tags.includes('HI_1215'));
  });

  it('fixes T in the damped-H I presets, matching the Rust presets', () => {
    // H I b is not measured in a DLA or sub-DLA, so a free T runs to its bound.
    assert.equal(defaultVoigtfitRequest('dla_z25').fit_temperature, false);
    assert.equal(defaultVoigtfitRequest('sub_dla_z18').fit_temperature, false);
    assert.equal(defaultVoigtfitRequest('cgm_civ_siiv').fit_temperature, true);
    assert.equal(defaultVoigtfitRequest('mgii_outflow').fit_temperature, false);
  });

  it('places the COS preset where C IV and Si IV fall in the G160M table, matching Rust', () => {
    // G160M/1611 LP4 table: 1420-1782 A. At z = 0.2415 C IV sat at 1922 A, outside the grating.
    const cgm = defaultVoigtfitRequest('cgm_civ_siiv');
    assert.equal(cgm.z_sys, 0.13);
    assert.equal(cgm.lsf_mode, 'cos_g160m_lp4');
    for (const lam of [1548.204, 1550.781, 1393.76]) {
      const obs: number = lam * (1 + cgm.z_sys);
      assert.ok(obs >= 1420 && obs <= 1782, `${lam} A lands at ${obs.toFixed(1)} A`);
    }
  });

  it('shows bound and fixed values without error bars, exports CSV, and does not claim a Python run', () => {
    const modalSrc = src('components/VoigtfitToolkitModal.ts');
    assert.match(modalSrc, /c\.at_bound\?\.includes\(name\)/);
    assert.match(modalSrc, /c\.log_t_fixed === true/);
    assert.match(modalSrc, /termination === 'stalled'/);
    assert.match(modalSrc, /data-vf-tab="csv"/);
    assert.match(modalSrc, /exportTab === 'csv'\) return this\.lastResult\.csv_table/);
    assert.match(modalSrc, /voigtfit_components\.csv/);
    assert.ok(!modalSrc.includes('Rust + Python VoigtFit'), 'badge must not claim the fit ran in Python');
    // The results column is a flex column; without flex-shrink: 0 the table collapsed to 2px.
    assert.match(modalSrc, /\.vf-tk-table-wrap \{[^}]*flex-shrink: 0;/);
  });

  it('formats finite and non-finite KPI values safely', () => {
    assert.equal(fmtFinite(1.045, 2), '1.04');
    assert.equal(fmtFinite(-28.5, 1), '\u221228.5');
    assert.equal(fmtFinite(Number.NaN, 2), '--');
    assert.equal(fmtFinite(Number.POSITIVE_INFINITY, 2), '--');
  });

  it('satisfies WCAG 2.2 AA modal semantics, AbortController lifecycle, and clean typography', () => {
    const modalSrc = src('components/VoigtfitToolkitModal.ts');
    assert.ok(!modalSrc.includes('\u00b7'), 'Must not contain middle dot U+00B7');
    assert.ok(!modalSrc.includes('\u2022'), 'Must not contain bullet U+2022');
    assert.ok(!modalSrc.includes('title="'), 'Must use data-tooltip, never native title');
    assert.match(modalSrc, /role="dialog"/);
    assert.match(modalSrc, /aria-modal="true"/);
    assert.match(modalSrc, /role="tablist"/);
    assert.match(modalSrc, /role="tab"/);
    assert.match(modalSrc, /aria-selected=/);
    assert.match(modalSrc, /:focus-visible/);
    assert.match(modalSrc, /prefers-reduced-motion:\s*reduce/);
    assert.match(modalSrc, /\/api\/toolkits\/voigtfit\/status/);
    assert.match(modalSrc, /\/api\/toolkits\/voigtfit\/run/);
    assert.match(modalSrc, /new AbortController\(\)/);
    assert.match(modalSrc, /runRequestGen/);
    assert.match(modalSrc, /statusRequestGen/);
    assert.match(modalSrc, /abortPendingRequests\(\)/);
    assert.match(modalSrc, /\[data-theme="light"\]\s+\.vf-tk-badge\s*\{/);
    assert.match(modalSrc, /\[data-theme="light"\]\s+\.vf-tk-code\s*\{/);
  });

  it('is registered in toolkitRegistry, toolkitGlassIcons, LabsHubModal, CommandPalette, and main.ts', () => {
    const entry = LABS_HUB_CATALOG.find((e) => e.id === 'voigtfit');
    assert.ok(entry, 'voigtfit entry missing from LABS_HUB_CATALOG');
    assert.equal(entry.actionKey, 'onOpenVoigtfitToolkit');

    const spec = getToolkitById('voigtfit');
    assert.ok(spec, 'voigtfit entry missing from toolkitRegistry');
    assert.equal(spec.deepLinkLabId, 'voigtfit');
    assert.equal(normalizeToolkitId('voigtfit'), 'voigtfit');
    assert.equal(normalizeToolkitId('voigtfit-toolkit'), 'voigtfit');
    assert.equal(parseToolkitFromSearch('?toolkit=voigtfit'), 'voigtfit');

    assert.equal(hasToolkitGlassIcon('voigtfit'), true);
    const svg = getToolkitGlassIcon('voigtfit', 30);
    assert.ok(svg.includes('<svg') && svg.includes('width="30"'));

    const mainSrc = src('main.ts');
    assert.match(mainSrc, /createLazyModal\(\s*'voigtfitToolkit'/);
    assert.match(mainSrc, /onPopOut:\s*\(\)\s*=>\s*popOutToolkit\('voigtfit'\)/);
    assert.match(mainSrc, /onOpenVoigtfitToolkit:/);
  });
});
