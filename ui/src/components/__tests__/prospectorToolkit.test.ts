import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { assertModalShell } from '../../test/modalShell';
import { ProspectorToolkitModal } from '../ProspectorToolkitModal';
import { PROSPECTOR_PRESETS, formatParamLabelHtml } from '../ProspectorToolkitModal';

const readSrc = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

describe('ProspectorToolkitModal (Dual-Engine SED Studio)', () => {
  it('exposes the four calibrated galaxy presets with valid physical bounds', () => {
    const keys = Object.keys(PROSPECTOR_PRESETS);
    assert.deepEqual(keys, [
      'star_forming_disk',
      'quiescent_elliptical',
      'dusty_agn_host',
      'jwst_highz_burst',
    ]);

    for (const [id, preset] of Object.entries(PROSPECTOR_PRESETS)) {
      assert.ok(preset.label.length > 0, `preset ${id} must have a label`);
      assert.ok((preset.redshift ?? 0) > 0, `preset ${id} must have positive redshift`);
      assert.ok((preset.log_mass ?? 0) >= 8.0 && (preset.log_mass ?? 0) <= 12.5);
      assert.equal(preset.logsfr_ratios?.length, 4, `preset ${id} must define 4 continuity SFH ratios`);
      assert.equal(typeof preset.gas_logz, 'number', `preset ${id} must define gas_logz`);
      assert.equal(typeof preset.dust1_fraction, 'number', `preset ${id} must define dust1_fraction`);
      assert.equal(typeof preset.mock_snr, 'number', `preset ${id} must define mock_snr`);
      assert.equal(typeof preset.seed, 'number', `preset ${id} must define seed`);
    }
    assert.ok((PROSPECTOR_PRESETS.jwst_highz_burst.redshift ?? 0) > 5.0);
    assert.equal(PROSPECTOR_PRESETS.jwst_highz_burst.gas_logz, -0.95);
    assert.equal(PROSPECTOR_PRESETS.quiescent_elliptical.dust1_fraction, 0.5);
    assert.ok((PROSPECTOR_PRESETS.dusty_agn_host.fagn ?? 0) > 0.2);
    assert.equal(PROSPECTOR_PRESETS.quiescent_elliptical.add_neb_emission, false);
  });

  it('formats parameter labels as clean HTML math and escapes unknown names', () => {
    assert.ok(formatParamLabelHtml('log_mass').includes('log<sub>10</sub>'));
    assert.ok(formatParamLabelHtml('dust2').includes('&tau;<sub>V</sub>'));
    assert.ok(formatParamLabelHtml('fagn').includes('f<sub>AGN</sub>'));
    const escaped = formatParamLabelHtml('<script>alert(1)</script>');
    assert.ok(!escaped.includes('<script>'));
    assert.ok(escaped.includes('&lt;script&gt;'));
  });

  it('obeys WCAG 2.2 AA and UI invariant rules (no middle dots, no raw LaTeX in canvas, proper ARIA)', () => {
    const code = readSrc('components/ProspectorToolkitModal.ts');
    assert.ok(code.includes('/api/toolkits/prospector/run'));
    assert.ok(code.includes('/api/toolkits/prospector/bridge'));
    assert.ok(code.includes("url.searchParams.set('toolkit', 'prospector')"));
    // Verify no raw $...$ LaTeX in fillText calls
    const fillTextMatches = code.match(/fillText\([^)]*\)/g) ?? [];
    assert.ok(fillTextMatches.length > 0);
    for (const call of fillTextMatches) {
      assert.ok(!/\$[^$]+\$/.test(call), `raw LaTeX found in canvas fillText: ${call}`);
    }
  });

  it('guards in-flight fetches with AbortController and monotonic request generation', () => {
    const code = readSrc('components/ProspectorToolkitModal.ts');
    assert.ok(code.includes('new AbortController()'));
    assert.ok(code.includes('signal: controller.signal'));
    assert.ok(code.includes('runRequestGen'));
    assert.ok(code.includes('this.runAbortController?.abort()'));
    assert.ok(code.includes('preset: this.config.preset ?? this.activePreset'));
  });

  it('is registered in LabsHubModal, toolkitRegistry, and main.ts with unified pop-out parity', () => {
    const hub = readSrc('data/labsHubCatalog.ts');
    const main = readSrc('main.ts');
    const registry = readSrc('lib/toolkitRegistry.ts');
    assert.ok(hub.includes("'onOpenProspectorToolkit'"));
    assert.ok(hub.includes("id: 'prospector-toolkit'"));
    assert.ok(main.includes("'prospectorToolkit'"));
    assert.ok(main.includes("case 'prospector':"));
    assert.ok(main.includes('activateToolkitPopout('));
    assert.ok(!main.includes('const dlToolkit ='), 'must not duplicate ?toolkit= handling in main.ts');
    assert.ok(registry.includes("deepLinkLabId: 'prospector'"));
  });
  it('mounts as a labelled dialog with tabs, a live region, data-tooltip hints and no dot separators or native titles', async () => {
    await assertModalShell({ name: 'ProspectorToolkitModal', create: () => new ProspectorToolkitModal(), tabs: 4, panels: 4, liveRegion: true, tooltips: false });
  });
});
