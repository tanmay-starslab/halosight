import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  GIZMO_FIRE_PRESETS,
  fmtFinite,
  resolveGizmoFirePresetId,
} from '../GizmoFireToolkitModal';
import {
  generateCanonicalDeckPreview,
  getToolkitById,
  normalizeToolkitId,
} from '../../lib/toolkitRegistry';

const readSrc = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

describe('GizmoFireToolkitModal (GIZMO / FIRE-2 Feedback & Outflow Studio)', () => {
  it('exposes all 5 calibrated FIRE-2 halo presets with valid physical bounds', () => {
    const keys = Object.keys(GIZMO_FIRE_PRESETS);
    assert.deepEqual(keys, [
      'm12i_latte_mw',
      'm12f_bursty_z2',
      'm11q_dwarf_starburst',
      'm10q_isolated_dwarf',
      'm13a1_massive_group',
    ]);

    for (const [id, preset] of Object.entries(GIZMO_FIRE_PRESETS)) {
      assert.ok(preset.label.length > 0, `preset ${id} needs a label`);
      assert.ok(preset.log_mvir_msun >= 8.5 && preset.log_mvir_msun <= 13.5);
      assert.ok(preset.log_mstar_msun >= 5.0 && preset.log_mstar_msun <= 12.0);
      assert.ok(preset.redshift >= 0.0 && preset.redshift <= 6.0);
      assert.ok(preset.gas_fraction > 0.0 && preset.gas_fraction < 1.0);
      assert.ok(preset.burstiness_dex >= 0.05 && preset.burstiness_dex <= 1.2);
      assert.ok(preset.sigma_gas_msun_pc2 >= 1.0);
    }

    assert.equal(resolveGizmoFirePresetId('m12f'), 'm12f_bursty_z2');
    assert.equal(resolveGizmoFirePresetId('m10q_isolated_dwarf'), 'm10q_isolated_dwarf');
    assert.equal(resolveGizmoFirePresetId('unknown_preset'), null);
  });

  it('formats KPI numbers safely for finite and non-finite values', () => {
    assert.equal(fmtFinite(1.2345, 2), '1.23');
    assert.equal(fmtFinite(Number.NaN, 2), 'N/A');
    assert.equal(fmtFinite(Number.POSITIVE_INFINITY, 2), 'N/A');
    assert.equal(fmtFinite(null, 2, '--'), '--');
  });

  it('obeys WCAG 2.2 AA, AbortController, monotonic guard, and UI invariant rules', () => {
    const code = readSrc('components/GizmoFireToolkitModal.ts');
    assert.ok(!code.includes('\u00b7'), 'must not contain middle dot U+00B7');
    assert.ok(!code.includes('\u2022'), 'must not contain bullet U+2022');
    assert.ok(code.includes("setAttribute('role', 'dialog')"));
    assert.ok(code.includes("setAttribute('aria-modal', 'true')"));
    assert.ok(code.includes('role="tablist"'));
    assert.ok(code.includes('aria-live="polite"'));
    assert.ok(code.includes('new AbortController()'));
    assert.ok(code.includes('signal: controller.signal'));
    assert.ok(code.includes('runRequestGen'));
    assert.ok(code.includes('this.runAbortController?.abort()'));
    assert.ok(code.includes('/api/toolkits/gizmo-fire/run'));
    assert.ok(code.includes('/api/toolkits/gizmo-fire/status'));

    const fillTextMatches = code.match(/fillText\([^)]*\)/g) ?? [];
    assert.ok(fillTextMatches.length > 0);
    for (const call of fillTextMatches) {
      assert.ok(!/\$[^$]+\$/.test(call), `raw LaTeX found in canvas fillText: ${call}`);
    }
  });

  it('is registered in toolkitRegistry, LabsHubModal, and main.ts without duplicate ?toolkit= handler', () => {
    assert.equal(normalizeToolkitId('gizmo-fire'), 'gizmo-fire');
    assert.equal(normalizeToolkitId('fire2'), 'gizmo-fire');
    const spec = getToolkitById('gizmo-fire');
    assert.ok(spec);
    assert.equal(spec.deepLinkLabId, 'gizmo-fire');
    const preview = generateCanonicalDeckPreview(spec, { objectName: 'm12i', redshift: 0.0 });
    assert.ok(preview.includes('gizmo_analysis'));

    const hub = readSrc('components/LabsHubModal.ts');
    const main = readSrc('main.ts');
    assert.ok(hub.includes("'onOpenGizmoFireToolkit'"));
    assert.ok(hub.includes("id: 'gizmo-fire-toolkit'"));
    assert.ok(main.includes("'gizmoFireToolkit'"));
    assert.ok(main.includes("case 'gizmo-fire':"));
    assert.ok(!main.includes('const dlToolkit ='), 'must not duplicate ?toolkit= handling in main.ts');
  });
});
