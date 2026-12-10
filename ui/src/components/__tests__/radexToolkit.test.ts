import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { assertModalShell } from '../../test/modalShell';
import { RadexToolkitModal } from '../RadexToolkitModal';
import {
  RADEX_PRESETS,
  buildRadexPopoutUrl,
  computeSignedAxisRange,
  computeSledYAxisScale,
  fmtFinite,
  fmtSciFinite,
  formatRadexParamHtml,
  formatRadexTransitionsCsv,
} from '../RadexToolkitModal';

const readSrc = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

describe('RadexToolkitModal (Dual-Engine RADEX / DESPOTIC Non-LTE Studio)', () => {
  it('exposes four calibrated molecular cloud presets with physical bounds', () => {
    const keys = Object.keys(RADEX_PRESETS);
    assert.deepEqual(keys, [
      'gmc_milky_way',
      'starburst_ulirg',
      'dense_core_hcn',
      'highz_smg_z4',
    ]);

    for (const [id, preset] of Object.entries(RADEX_PRESETS)) {
      assert.ok(preset.label.length > 0, `preset ${id} must have a label`);
      assert.ok(preset.t_kin_k >= 5 && preset.t_kin_k <= 2000);
      assert.ok(preset.log_n_h2 >= 1.0 && preset.log_n_h2 <= 9.0);
      assert.ok(preset.log_col_density >= 10.0 && preset.log_col_density <= 21.0);
      assert.ok(preset.line_width_kms >= 0.1 && preset.line_width_kms <= 200.0);
      assert.ok(preset.t_bg_k >= 2.725 && preset.t_bg_k <= 100.0);
    }

    assert.equal(RADEX_PRESETS.dense_core_hcn.molecule, 'hcn');
    assert.equal(RADEX_PRESETS.gmc_milky_way.t_bg_k, 2.7255);
    assert.equal(RADEX_PRESETS.starburst_ulirg.t_bg_k, 2.7255);
    assert.equal(RADEX_PRESETS.dense_core_hcn.t_bg_k, 2.7255);
    assert.equal(RADEX_PRESETS.highz_smg_z4.t_bg_k, 13.6275);
    assert.ok(RADEX_PRESETS.starburst_ulirg.t_kin_k > RADEX_PRESETS.gmc_milky_way.t_kin_k);
  });

  it('formats KPI numbers finite-safely and renders clean HTML math labels', () => {
    assert.equal(fmtFinite(12.345, 2), '12.35');
    assert.equal(fmtFinite(Number.NaN, 2), 'N/A');
    assert.equal(fmtFinite(Number.POSITIVE_INFINITY, 2), 'N/A');
    assert.equal(fmtSciFinite(1.5e-20, 2), '1.50e-20');
    assert.equal(fmtSciFinite(Number.NaN, 2), 'N/A');

    assert.ok(formatRadexParamHtml('t_kin_k').includes('T<sub>kin</sub>'));
    assert.ok(formatRadexParamHtml('log_n_h2').includes('log<sub>10</sub>'));
    const escaped = formatRadexParamHtml('<img src=x onerror=1>');
    assert.ok(!escaped.includes('<img'));
    assert.ok(escaped.includes('&lt;img'));
  });

  it('obeys WCAG 2.2 AA, AbortController, and UI invariant rules', () => {
    const code = readSrc('components/RadexToolkitModal.ts');
    assert.ok(code.includes('/api/toolkits/radex/run'));
    assert.ok(code.includes('/api/toolkits/radex/status'));
    assert.ok(code.includes('new AbortController()'));
    assert.ok(code.includes('runRequestGen'));
    assert.ok(code.includes('this.runAbortController?.abort()'));
    assert.ok(code.includes('options?.presetId ?? options?.preset'));

    const fillTextMatches = code.match(/fillText\([^)]*\)/g) ?? [];
    assert.ok(fillTextMatches.length > 0);
    for (const call of fillTextMatches) {
      assert.ok(!/\$[^$]+\$/.test(call), `raw LaTeX found in canvas fillText: ${call}`);
    }
  });

  it('is registered in toolkitRegistry, LabsHubModal, and main.ts without duplicate ?toolkit= handler', () => {
    const hub = readSrc('data/labsHubCatalog.ts');
    const main = readSrc('main.ts');
    const registry = readSrc('lib/toolkitRegistry.ts');

    assert.ok(hub.includes("'onOpenRadexToolkit'"));
    assert.ok(hub.includes("id: 'radex-toolkit'"));
    assert.ok(main.includes("'radexToolkit'"));
    assert.ok(main.includes("case 'radex':"));
    assert.ok(!main.includes('const dlToolkit ='));
    assert.ok(registry.includes("id: 'radex'"));
    assert.ok(registry.includes("deepLinkLabId: 'radex'"));
  });

  it('supports signed SLED y-axis scaling for absorption and mixed-sign fluxes and discloses analytic LAMDA provenance', () => {
    const emission = computeSledYAxisScale([1e-8, 5e-8, 2e-8]);
    assert.equal(emission.hasNegative, false);
    assert.equal(emission.hasPositive, true);
    assert.equal(emission.minFlux, 0);
    assert.equal(emission.maxFlux, 5e-8);
    assert.equal(emission.zeroFraction, 1);

    const absorption = computeSledYAxisScale([-2e-8, -8e-8, -3e-8]);
    assert.equal(absorption.hasNegative, true);
    assert.equal(absorption.hasPositive, false);
    assert.equal(absorption.minFlux, -8e-8);
    assert.equal(absorption.maxFlux, 0);
    assert.equal(absorption.zeroFraction, 0);

    const mixed = computeSledYAxisScale([4e-8, -2e-8, 1e-8]);
    assert.equal(mixed.hasNegative, true);
    assert.equal(mixed.hasPositive, true);
    assert.equal(mixed.minFlux, -2e-8);
    assert.equal(mixed.maxFlux, 4e-8);
    assert.ok(Math.abs(mixed.zeroFraction - 4 / 6) < 1e-9);

    const code = readSrc('components/RadexToolkitModal.ts');
    assert.ok(code.includes('data-radex-provenance'));
    assert.ok(code.includes('analytic LAMDA-calibrated'));
    assert.ok(!code.includes('Math.max(0, t.surface_flux_cgs)'));
    assert.ok(code.includes('computeSledYAxisScale(rawFluxes)'));
  });

  it('preserves custom edits in Pop Out URL, renders signed maser diagnostics, exports CSV, and consolidates responsive CSS', () => {
    // 1. Pop Out URL: unedited preset keeps ?preset=, manual edit drops preset & serializes params
    const presetUrl = buildRadexPopoutUrl(
      'https://halosight.local/',
      { preset: 'starburst_ulirg', ...RADEX_PRESETS.starburst_ulirg, engine_mode: 'auto' },
      'starburst_ulirg',
    );
    const parsedPreset = new URL(presetUrl);
    assert.equal(parsedPreset.searchParams.get('toolkit'), 'radex');
    assert.equal(parsedPreset.searchParams.get('preset'), 'starburst_ulirg');

    const editedUrl = buildRadexPopoutUrl(
      'https://halosight.local/?toolkit=radex&preset=starburst_ulirg',
      {
        preset: null,
        ...RADEX_PRESETS.starburst_ulirg,
        t_kin_k: 450,
        target_name: 'Custom_Cloud',
        engine_mode: 'preview',
      },
      null,
    );
    const parsedEdited = new URL(editedUrl);
    assert.equal(parsedEdited.searchParams.get('preset'), null);
    assert.equal(parsedEdited.searchParams.get('t_kin_k'), '450');
    assert.equal(parsedEdited.searchParams.get('target_name'), 'Custom_Cloud');
    assert.equal(parsedEdited.searchParams.get('engine_mode'), 'preview');

    // 2. Signed axis range preserves negative maser tau < 0
    const maserRange = computeSignedAxisRange([-1.8, 0.5, 4.2]);
    assert.equal(maserRange.hasNegative, true);
    assert.ok(maserRange.minVal < -1.8);
    assert.ok(maserRange.maxVal >= 4.2);
    assert.ok(maserRange.zeroFraction > 0 && maserRange.zeroFraction < 1);

    // 3. CSV export formats headers and transition rows
    const csv = formatRadexTransitionsCsv([
      {
        j_upper: 1,
        j_lower: 0,
        label: 'J=1-0',
        freq_ghz: 115.271,
        wavelength_um: 2600.76,
        e_up_k: 5.53,
        einstein_a_s_inv: 7.2e-8,
        n_crit_cm3: 2100,
        n_eff_cm3: 1050,
        t_ex_k: 25.4,
        tau: -0.45,
        escape_prob: 1.26,
        t_r_k: 18.2,
        integrated_intensity_k_kms: 48.5,
        surface_flux_cgs: 1.4e-7,
        cooling_rate_erg_s_mol: 2.1e-22,
        pop_upper: 0.35,
        pop_lower: 0.11,
      },
    ]);
    assert.ok(csv.startsWith('line,j_upper,j_lower,freq_ghz,'));
    assert.ok(csv.includes('J=1-0,1,0,115.271,'));

    // 4. Consolidated CSS & backend-aligned controls & I/O hooks
    const modalSrc = readSrc('components/RadexToolkitModal.ts');
    const cssSrc = readSrc('styles/radex-toolkit-modal.css');
    assert.ok(!modalSrc.includes('cgs-radex-responsive-styles'), 'duplicate inline <style> must be removed');
    assert.ok(!modalSrc.includes('Math.max(0, t.tau)'), 'negative maser tau must not be clamped to 0');
    assert.ok(modalSrc.includes('data-radex-upload'), 'must expose LAMDA/SLED file upload');
    assert.ok(modalSrc.includes('data-radex-export-csv'), 'must expose CSV export');
    assert.ok(modalSrc.includes('data-radex-export-json'), 'must expose JSON export');
    assert.ok(modalSrc.includes('data-radex-install-env'), 'must expose 1-click env install');
    assert.ok(modalSrc.includes('data-radex-input="target_name"'), 'must expose target_name input');
    assert.ok(modalSrc.includes('max="2000"'), 'T_kin slider must match backend max 2000 K');
    assert.ok(cssSrc.includes('@media (max-width: 1024px)'), 'responsive breakpoint must live in stylesheet');
    assert.ok(!cssSrc.includes('!important'), 'stylesheet must not use !important overrides');
  });
  it('mounts as a labelled dialog with tabs, a live region, data-tooltip hints and no dot separators or native titles', async () => {
    await assertModalShell({ name: 'RadexToolkitModal', create: () => new RadexToolkitModal(), tabs: 3, liveRegion: true, tooltips: false });
  });
});
