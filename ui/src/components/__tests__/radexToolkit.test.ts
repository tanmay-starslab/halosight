import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  RADEX_PRESETS,
  fmtFinite,
  fmtSciFinite,
  formatRadexParamHtml,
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
    assert.ok(RADEX_PRESETS.highz_smg_z4.t_bg_k > 13.0);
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
    assert.ok(!code.includes('\u00b7'), 'must not contain middle dot U+00B7');
    assert.ok(!code.includes('\u2022'), 'must not contain bullet U+2022');
    assert.ok(code.includes("setAttribute('role', 'dialog')"));
    assert.ok(code.includes("setAttribute('aria-modal', 'true')"));
    assert.ok(code.includes('role="tablist"'));
    assert.ok(code.includes('aria-live="polite"'));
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
    const hub = readSrc('components/LabsHubModal.ts');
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
});
