import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  PHOEBE_PRESETS,
  formatFiniteKpi,
  resolvePhoebePresetId,
} from '../PhoebeToolkitModal';
import { generateCanonicalDeckPreview, getToolkitById } from '../../lib/toolkitRegistry';

const readSrc = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

describe('PhoebeToolkitModal (Dual-Engine Eclipsing Binary Studio)', () => {
  it('exposes four calibrated binary presets with valid physical bounds', () => {
    const keys = Object.keys(PHOEBE_PRESETS);
    assert.deepEqual(keys, [
      'detached_kepler',
      'semi_detached_algol',
      'contact_wuma',
      'eccentric_eb',
    ]);

    for (const [id, spec] of Object.entries(PHOEBE_PRESETS)) {
      const cfg = spec.config;
      assert.ok(spec.label.length > 0, `preset ${id} needs a label`);
      assert.ok(cfg.period_days > 0, `preset ${id} needs positive period`);
      assert.ok(cfg.m1_msun > 0 && cfg.mass_ratio_q > 0);
      assert.ok(cfg.teff1_k >= 2500 && cfg.teff2_k >= 2500);
      assert.ok(cfg.inclination_deg >= 5 && cfg.inclination_deg <= 90);
      assert.ok(cfg.eccentricity >= 0 && cfg.eccentricity < 0.9);
    }

    assert.equal(PHOEBE_PRESETS.semi_detached_algol.config.morphology, 'semi_detached');
    assert.equal(PHOEBE_PRESETS.contact_wuma.config.morphology, 'contact');
    assert.ok(PHOEBE_PRESETS.contact_wuma.config.fillout_factor > 0);
    assert.ok(PHOEBE_PRESETS.eccentric_eb.config.eccentricity > 0.3);
  });

  it('resolves deep-linked preset IDs and formats finite-safe KPI values', () => {
    assert.equal(resolvePhoebePresetId('algol'), 'semi_detached_algol');
    assert.equal(resolvePhoebePresetId('contact_wuma'), 'contact_wuma');
    assert.equal(resolvePhoebePresetId('unknown_preset'), null);
    assert.equal(formatFiniteKpi(12.345, 2, ' km/s'), '12.35 km/s');
    assert.equal(formatFiniteKpi(Number.NaN, 2), 'N/A');
    assert.equal(formatFiniteKpi(Number.POSITIVE_INFINITY, 2), 'N/A');
  });

  it('obeys WCAG 2.2 AA, AbortController lifecycle, and UI invariant rules', () => {
    const code = readSrc('components/PhoebeToolkitModal.ts');
    assert.ok(!code.includes('\u00b7'), 'must not contain middle dot U+00B7');
    assert.ok(!code.includes('\u2022'), 'must not contain bullet U+2022');
    assert.ok(code.includes("setAttribute('role', 'dialog')"));
    assert.ok(code.includes("setAttribute('aria-modal', 'true')"));
    assert.ok(code.includes('role="tablist"'));
    assert.ok(code.includes('aria-live="polite"'));
    assert.ok(code.includes('/api/toolkits/phoebe/run'));
    assert.ok(code.includes('/api/toolkits/phoebe/status'));
    assert.ok(code.includes('new AbortController()'));
    assert.ok(code.includes('this.runRequestGen'));
    assert.ok(code.includes('this.runAbortController?.abort()'));
    assert.ok(code.includes('clearPendingTimersAndRequests'));
    assert.ok(code.includes("url.searchParams.set('toolkit', 'phoebe')"));

    const fillTextMatches = code.match(/fillText\([^)]*\)/g) ?? [];
    assert.ok(fillTextMatches.length > 0);
    for (const call of fillTextMatches) {
      assert.ok(!/\$[^$]+\$/.test(call), `raw LaTeX found in fillText: ${call}`);
    }
  });

  it('is registered in toolkitRegistry, LabsHubModal, and main.ts with canonical deck preview', () => {
    const spec = getToolkitById('phoebe');
    assert.ok(spec, 'phoebe must be registered in toolkitRegistry');
    assert.equal(spec.deepLinkLabId, 'phoebe');
    const deck = generateCanonicalDeckPreview(spec, { objectName: 'Algol', inclinationDeg: 81.4 });
    assert.ok(deck.includes('import phoebe'));
    assert.ok(deck.includes('81.4'));

    const hub = readSrc('components/LabsHubModal.ts');
    const main = readSrc('main.ts');
    assert.ok(hub.includes("'onOpenPhoebeToolkit'"));
    assert.ok(hub.includes("id: 'phoebe-toolkit'"));
    assert.ok(main.includes("'phoebeToolkit'"));
    assert.ok(main.includes("case 'phoebe':"));
    assert.ok(!main.includes('const dlToolkit ='), 'must not duplicate ?toolkit= handling');
  });
});
