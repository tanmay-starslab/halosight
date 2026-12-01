import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  MESA_PRESETS,
  buildMesaPopoutUrl,
  formatMesaFinite,
  formatMesaLifetime,
  parseMesaUrlConfig,
} from '../MesaToolkitModal';
import {
  generateCanonicalDeckPreview,
  getToolkitById,
} from '../../lib/toolkitRegistry';

const readSrc = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

describe('MesaToolkitModal (MESA 1D Stellar Evolution & Kippenhahn Studio)', () => {
  it('exposes five calibrated stellar evolution presets with valid physical bounds', () => {
    const keys = Object.keys(MESA_PRESETS);
    assert.deepEqual(keys, [
      'solar_1msun',
      'intermediate_5msun',
      'massive_15msun',
      'massive_40msun_wr',
      'metal_poor_pop2',
    ]);

    for (const [id, preset] of Object.entries(MESA_PRESETS)) {
      assert.ok(preset.label.length > 0, `preset ${id} must have a label`);
      assert.ok(
        preset.initial_mass_msun >= 0.5 && preset.initial_mass_msun <= 60.0,
        `preset ${id} mass out of range`,
      );
      assert.ok(
        preset.metallicity_z >= 1e-4 && preset.metallicity_z <= 0.04,
        `preset ${id} Z out of range`,
      );
      assert.ok(
        preset.overshoot_f_ov >= 0.0 && preset.overshoot_f_ov <= 0.05,
        `preset ${id} f_ov out of range`,
      );
      assert.ok(preset.project_name.length > 0);
    }

    assert.equal(MESA_PRESETS.massive_15msun.wind_scheme, 'dutch');
    assert.equal(MESA_PRESETS.intermediate_5msun.wind_scheme, 'blocker');
    assert.ok(MESA_PRESETS.metal_poor_pop2.metallicity_z < 0.001);
  });

  it('formats KPI numbers and lifetimes safely for finite and non-finite inputs', () => {
    assert.equal(formatMesaFinite(1.234, 2, ' M\u2609'), '1.23 M\u2609');
    assert.equal(formatMesaFinite(Number.NaN, 2), 'N/A');
    assert.equal(formatMesaFinite(Number.POSITIVE_INFINITY, 2), 'N/A');
    assert.equal(formatMesaFinite(null, 2), 'N/A');

    assert.equal(formatMesaLifetime(9800), '9.80 Gyr');
    assert.equal(formatMesaLifetime(12.5), '12.5 Myr');
    assert.equal(formatMesaLifetime(-1), 'N/A');
    assert.equal(formatMesaLifetime(Number.NaN), 'N/A');
  });

  it('obeys WCAG 2.2 AA, AbortController lifecycle, and UI invariant rules', () => {
    const code = readSrc('components/MesaToolkitModal.ts');
    assert.ok(!code.includes('\u00b7'), 'must not contain middle dot U+00B7');
    assert.ok(!code.includes('\u2022'), 'must not contain bullet U+2022');
    assert.ok(code.includes("setAttribute('role', 'dialog')"));
    assert.ok(code.includes("setAttribute('aria-modal', 'true')"));
    assert.ok(code.includes('role="tablist"'));
    assert.ok(code.includes('aria-live="polite"'));
    assert.ok(code.includes('<label for="mesa-mass-input"'));
    assert.ok(code.includes('/api/toolkits/mesa/run'));
    assert.ok(code.includes('/api/toolkits/mesa/status'));
    assert.ok(code.includes('new AbortController()'));
    assert.ok(code.includes('runRequestGen'));
    assert.ok(code.includes('this.runAbortController?.abort()'));
    assert.ok(code.includes('public destroy(): void'));
    assert.ok(code.includes('options?.presetId'));

    const fillTextMatches = code.match(/fillText\([^)]*\)/g) ?? [];
    assert.ok(fillTextMatches.length > 0);
    for (const call of fillTextMatches) {
      assert.ok(!/\$[^$]+\$/.test(call), `raw LaTeX found in canvas fillText: ${call}`);
    }
  });

  it('is registered in toolkitRegistry, LabsHubModal, and main.ts cleanly', () => {
    const spec = getToolkitById('mesa');
    assert.ok(spec, 'mesa must be registered in toolkitRegistry');
    assert.equal(spec.deepLinkLabId, 'mesa');
    assert.equal(spec.canonicalDeckFilename, 'inlist_project');
    const preview = generateCanonicalDeckPreview(spec, { objectName: 'SolarTrack' });
    assert.ok(preview.includes('&controls'));
    assert.ok(preview.includes('initial_mass'));

    const hub = readSrc('components/LabsHubModal.ts');
    const main = readSrc('main.ts');
    assert.ok(hub.includes("'onOpenMesaToolkit'"));
    assert.ok(hub.includes("id: 'mesa-toolkit'"));
    assert.ok(main.includes("'mesaToolkit'"));
    assert.ok(main.includes("case 'mesa':"));
    assert.ok(!main.includes('const dlToolkit ='), 'must not duplicate ?toolkit= handling');
    assert.ok(
      main.includes('openLabByDeepLinkId(deepLinkLabId, urlPreset)'),
      'ToolkitPopoutView Launch Native Engine must forward URL preset param',
    );
  });

  it('preserves selected presets and custom slider configs across Pop Out and avoids stale presets', () => {
    const code = readSrc('components/MesaToolkitModal.ts');
    assert.ok(
      code.includes('preset: this.config.preset,'),
      'runModel must pass this.config.preset directly without stale fallback',
    );
    assert.ok(
      !code.includes('this.config.preset ?? this.activePreset'),
      'must not fall back to stale activePreset after slider edits',
    );

    const presetUrl = buildMesaPopoutUrl('https://halosight.local/?toolkit=mesa', {
      preset: 'massive_15msun',
      ...MESA_PRESETS.massive_15msun,
    });
    const parsedPresetUrl = new URL(presetUrl);
    assert.equal(parsedPresetUrl.searchParams.get('toolkit'), null);
    assert.equal(parsedPresetUrl.searchParams.get('lab'), 'mesa');
    assert.equal(parsedPresetUrl.searchParams.get('popout'), '1');
    assert.equal(parsedPresetUrl.searchParams.get('preset'), 'massive_15msun');
    assert.deepEqual(parseMesaUrlConfig(parsedPresetUrl.search), {
      preset: 'massive_15msun',
    });

    const customUrl = buildMesaPopoutUrl('https://halosight.local/?preset=solar_1msun', {
      preset: null,
      initial_mass_msun: 7.5,
      metallicity_z: 0.004,
      overshoot_f_ov: 0.025,
      wind_scheme: 'dutch',
      wind_eta: 0.65,
      mixing_length_alpha: 1.9,
      n_steps: 140,
      project_name: 'custom_7p5msun',
    });
    const parsedCustomUrl = new URL(customUrl);
    assert.equal(parsedCustomUrl.searchParams.get('preset'), null);
    assert.equal(parsedCustomUrl.searchParams.get('lab'), 'mesa');
    assert.equal(parsedCustomUrl.searchParams.get('popout'), '1');
    assert.deepEqual(parseMesaUrlConfig(parsedCustomUrl.search), {
      preset: null,
      initial_mass_msun: 7.5,
      metallicity_z: 0.004,
      overshoot_f_ov: 0.025,
      wind_scheme: 'dutch',
      wind_eta: 0.65,
      mixing_length_alpha: 1.9,
      project_name: 'custom_7p5msun',
    });
  });
});
