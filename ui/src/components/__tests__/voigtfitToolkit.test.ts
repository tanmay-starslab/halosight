import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  DEFAULT_VOIGTFIT_LINES,
  VOIGTFIT_PRESET_IDS,
  defaultVoigtfitRequest,
  fmtFinite,
  parseVoigtfitObservedLines,
} from '../VoigtfitToolkitModal';
import { LABS_HUB_CATALOG } from '../LabsHubModal';
import { getToolkitById, normalizeToolkitId } from '../../lib/toolkitRegistry';
import { getToolkitGlassIcon, hasToolkitGlassIcon } from '../../icons/toolkitGlassIcons';
import { parseToolkitFromSearch } from '../../state/workspaceRouter';
import { assertModalShell } from '../../test/modalShell';
import { mounted } from '../../test/toolkitModalProUx';
import { VoigtfitToolkitModal } from '../VoigtfitToolkitModal';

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
    assert.match(modalSrc, /pm\(c,\s*'b_turb_kms',\s*c\.b_turb_kms,\s*c\.b_turb_err_kms\)/);
    assert.match(modalSrc, /c\.log_t_fixed === true/);
    assert.match(modalSrc, /termination === 'stalled'/);
    assert.match(modalSrc, /data-vf-tab="csv"/);
    assert.match(modalSrc, /exportTab === 'csv'\) return this\.lastResult\.csv_table/);
    assert.match(modalSrc, /voigtfit_components\.csv/);
    assert.match(modalSrc, /\/api\/toolkits\/voigtfit\/upstream/);
    assert.match(modalSrc, /id="vf-line-picker"/);
    assert.match(modalSrc, /id="vf-upload-btn"/);
    assert.match(modalSrc, /id="vf-run-upstream"/);
    assert.match(modalSrc, /id="vf-upstream-card"/);
    assert.ok(!modalSrc.includes('Rust + Python VoigtFit'), 'badge must not claim the fit ran in Python');
    // The results column is a flex column; without flex-shrink: 0 the table collapsed to 2px.
    assert.match(modalSrc, /\.vf-tk-table-wrap \{[^}]*flex-shrink: 0;/);
  });

  it('parses observed wavelength and velocity spectra into uniform observed_lines windows', () => {
    // 1. Wavelength-axis spectrum covering CIV 1548 and CIV 1550 at z = 0.13
    const z = 0.13;
    const rows: string[] = ['# wavelength_A flux err'];
    for (let lam = 1746.0; lam <= 1756.0; lam += 0.05) {
      rows.push(`${lam.toFixed(4)} 0.95 0.03`);
    }
    const parsedWl = parseVoigtfitObservedLines(
      rows.join('\n'),
      ['CIV_1548', 'CIV_1550', 'HI_1215'],
      DEFAULT_VOIGTFIT_LINES,
      z,
      200,
    );
    assert.equal(parsedWl.isWavelength, true);
    assert.deepEqual(parsedWl.matchedTags, ['CIV_1548', 'CIV_1550']);
    assert.equal(parsedWl.observed.length, 2);
    for (const obs of parsedWl.observed) {
      assert.ok(obs.vel_kms.length >= 40 && obs.vel_kms.length <= 1200);
      const dv0 = obs.vel_kms[1] - obs.vel_kms[0];
      assert.ok(dv0 > 0);
      for (let i = 2; i < obs.vel_kms.length; i++) {
        assert.ok(Math.abs(obs.vel_kms[i] - obs.vel_kms[i - 1] - dv0) < 1e-6);
      }
    }

    // 2. Velocity-axis CSV spectrum maps to the first selected transition
    const velRows = Array.from({ length: 60 }, (_, i) => `${-150 + i * 5},0.92,0.04`).join('\n');
    const parsedVel = parseVoigtfitObservedLines(
      velRows,
      ['HI_1215'],
      DEFAULT_VOIGTFIT_LINES,
      0.0,
      200,
    );
    assert.equal(parsedVel.isWavelength, false);
    assert.deepEqual(parsedVel.matchedTags, ['HI_1215']);
    assert.equal(parsedVel.observed[0].vel_kms.length, 60);
  });

  it('formats finite and non-finite KPI values safely', () => {
    assert.equal(fmtFinite(1.045, 2), '1.04');
    assert.equal(fmtFinite(-28.5, 1), '\u221228.5');
    assert.equal(fmtFinite(Number.NaN, 2), '--');
    assert.equal(fmtFinite(Number.POSITIVE_INFINITY, 2), '--');
  });

  it('opens as an accessible dialog with view and export tablists, selectable tabs, data-tooltip hints, no dot separators and no native title tooltips', async () => {
    await assertModalShell({ name: 'VoigtfitToolkitModal', create: () => new VoigtfitToolkitModal(), tabs: 0, panels: 3, tooltips: true, canvases: true });
    await mounted(
      { name: 'VoigtfitToolkitModal', create: () => new VoigtfitToolkitModal(), runPath: '/api/__shell__/run', skeletonLabels: [], canvases: 0, tabs: 0, pointerSelectors: [] },
      'pending',
      async (body) => {
        await new Promise((r) => setTimeout(r, 20));
        const tablists = Array.from(body.querySelectorAll<HTMLElement>('[role="tablist"]'));
        assert.equal(tablists.length, 2, 'VoigtfitToolkitModal: expected view and export tablists');
        assert.equal(body.querySelectorAll('[role="tab"]').length, 6, 'VoigtfitToolkitModal: 2 view tabs + 4 export tabs');
        assert.equal(body.querySelectorAll('[role="tabpanel"]').length, 3, 'VoigtfitToolkitModal: 3 tabpanels');

        const expectedCounts = [2, 4];
        for (const [idx, tablist] of tablists.entries()) {
          const listTabs = Array.from(tablist.querySelectorAll<HTMLElement>('[role="tab"]'));
          assert.equal(listTabs.length, expectedCounts[idx]);
          assert.equal(listTabs.filter((t) => t.getAttribute('aria-selected') === 'true').length, 1);
          for (const tab of listTabs) {
            tab.click();
            await new Promise((r) => setTimeout(r, 0));
            assert.equal(tab.getAttribute('aria-selected'), 'true', `clicking "${tab.textContent?.trim()}" selects it`);
          }
        }
      },
    );
  });

  // Residual source checks: request lifecycle and engine provenance wiring need a full run payload.
  it('keeps AbortController lifecycle, light-theme badge rules and honest engine labels', () => {
    const modalSrc = src('components/VoigtfitToolkitModal.ts');
    assert.match(modalSrc, /\/api\/toolkits\/voigtfit\/status/);
    assert.match(modalSrc, /\/api\/toolkits\/voigtfit\/run/);
    assert.match(modalSrc, /new AbortController\(\)/);
    assert.match(modalSrc, /runRequestGen/);
    assert.match(modalSrc, /statusRequestGen/);
    assert.match(modalSrc, /abortPendingRequests\(\)/);
    assert.match(modalSrc, /\[data-theme="light"\]\s+\.vf-tk-badge\s*\{/);
    assert.match(modalSrc, /\[data-theme="light"\]\s+\.vf-tk-code\s*\{/);
    assert.ok(
      !modalSrc.includes('Native Rust Engine'),
      'VoigtfitToolkitModal must label built-in Rust kernel as Analytical Preview, never Native Rust Engine',
    );
    assert.match(modalSrc, /Analytical Preview/);
    assert.match(modalSrc, /formatEngineProvenance/);
    assert.match(modalSrc, /triggerToolkitEnvInstall/);
    assert.match(modalSrc, /#vf-install-env/);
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
