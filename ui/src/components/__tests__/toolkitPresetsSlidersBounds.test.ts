import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { PRESET_DEFAULTS as CIGALE_PRESETS } from '../CigaleToolkitModal';
import { PHOEBE_PRESETS } from '../PhoebeToolkitModal';

const uiSrc = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

function extractInputTag(src: string, marker: string): string {
  const idx = src.indexOf(marker);
  assert.notEqual(idx, -1, `Could not find marker "${marker}"`);
  const start = src.lastIndexOf('<input', idx);
  const end = src.indexOf('>', idx);
  assert.ok(start !== -1 && end !== -1 && start < end, `Malformed <input> tag for "${marker}"`);
  return src.slice(start, end + 1);
}

function attr(tag: string, name: string): string | null {
  const m = tag.match(new RegExp(`\\b${name}="([^"]*)"`));
  return m ? m[1] : null;
}

function assertHtml5StepAligned(
  tag: string,
  values: number[],
  label: string,
): void {
  const minRaw = attr(tag, 'min');
  const maxRaw = attr(tag, 'max');
  const stepRaw = attr(tag, 'step');

  const min = minRaw !== null ? Number(minRaw) : null;
  const max = maxRaw !== null ? Number(maxRaw) : null;

  for (const val of values) {
    if (min !== null) {
      assert.ok(val >= min - 1e-12, `${label}: value ${val} < min ${min}`);
    }
    if (max !== null) {
      assert.ok(val <= max + 1e-12, `${label}: value ${val} > max ${max}`);
    }
    if (stepRaw !== null && stepRaw !== 'any') {
      const step = Number(stepRaw);
      assert.ok(Number.isFinite(step) && step > 0, `${label}: invalid step "${stepRaw}"`);
      const base = min ?? 0;
      const k = (val - base) / step;
      assert.ok(
        Math.abs(k - Math.round(k)) < 1e-9,
        `${label}: value ${val} fails HTML5 stepMismatch (min=${base}, step=${step}, k=${k})`,
      );
    }
  }
}

describe('30-Toolkit presets, slider bounds, and HTML5 step alignment', () => {
  it('SKIRT #skirt-sfr covers all 5 built-in preset SFRs on-grid and syncs custom preset state', () => {
    const src = uiSrc('components/SkirtToolkitModal.ts');
    const sfrTag = extractInputTag(src, 'id="skirt-sfr"');
    assertHtml5StepAligned(sfrTag, [0.6, 2.5, 3.8, 180.0, 320.0, 500.0], 'SKIRT #skirt-sfr');

    assert.match(src, /<option value="custom" disabled hidden>Custom<\/option>/);
    assert.match(src, /this\.setCustomPreset\(\)/);
    assert.match(src, /select\.value = 'custom'/);
    assert.match(src, /setVal\('preset', this\.preset\)/);
  });

  it('Galpy readInputsIntoRequest ignores empty strings instead of coercing to 0 and aligns number steps', () => {
    const src = uiSrc('components/GalpyToolkitModal.ts');
    assert.match(src, /const raw = this\.q<HTMLInputElement>\(id\)\?\.value\.trim\(\);/);
    assert.match(src, /if \(!raw\) return fallback;/);

    const tTotalTag = extractInputTag(src, 'id="galpy-t-total"');
    assertHtml5StepAligned(tTotalTag, [0.05, 1.5, 2.0, 2.5, 3.0, 3.5, 10.0], '#galpy-t-total');

    const nStepsTag = extractInputTag(src, 'id="galpy-n-steps"');
    assertHtml5StepAligned(nStepsTag, [50, 1200, 1500, 1800, 4000], '#galpy-n-steps');

    const progMassTag = extractInputTag(src, 'id="galpy-prog-mass"');
    assertHtml5StepAligned(
      progMassTag,
      [100, 1e4, 2e4, 5e4, 5e7, 1e11],
      '#galpy-prog-mass',
    );
  });

  it('PHOEBE #phoebe-fillout allows fillout_factor=0.0 across all 4 built-in presets', () => {
    const src = uiSrc('components/PhoebeToolkitModal.ts');
    const filloutTag = extractInputTag(src, 'id="phoebe-fillout"');
    const presetFillouts = Object.values(PHOEBE_PRESETS).map((p) => p.config.fillout_factor);
    assert.ok(presetFillouts.includes(0.0), 'Expected built-in PHOEBE presets to include 0.0');
    assertHtml5StepAligned(filloutTag, [...presetFillouts, 0.0, 0.9], '#phoebe-fillout');
  });

  it('PyNeb scientific ratio and flux number inputs avoid HTML5 stepMismatch', () => {
    const src = uiSrc('components/PynebToolkitModal.ts');
    const fields = [
      'ratio_o3_4363_5007',
      'ratio_n2_5755_6584',
      'ratio_s2_6716_6731',
      'ratio_o2_3729_3726',
      'ratio_ar4_4711_4740',
      'flux_o3_5007_hb',
      'flux_o2_3727_hb',
      'flux_n2_6584_hb',
      'flux_s2_6724_hb',
      'flux_he2_4686_hb',
    ];
    for (const field of fields) {
      const tag = extractInputTag(src, `data-pyneb-num="${field}"`);
      assert.equal(attr(tag, 'step'), 'any', `PyNeb ${field} should use step="any"`);
    }
  });

  it('XSPEC exposure and spectral parameter inputs pass HTML5 step alignment on defaults and presets', () => {
    const src = uiSrc('components/XspecToolkitModal.ts');
    const expTag = extractInputTag(src, 'id="xspec-exp"');
    assertHtml5StepAligned(expTag, [1, 50, 100, 2000], '#xspec-exp');

    const tinTag = extractInputTag(src, 'id="xspec-tin"');
    assertHtml5StepAligned(tinTag, [0.08, 0.25, 0.3, 0.5, 1.15, 5], '#xspec-tin');

    const nhTag = extractInputTag(src, 'id="xspec-nh"');
    assertHtml5StepAligned(nhTag, [0, 0.08, 0.14, 50], '#xspec-nh');

    const ktTag = extractInputTag(src, 'id="xspec-kt"');
    assertHtml5StepAligned(ktTag, [0.1, 0.85, 20], '#xspec-kt');

    const plNormTag = extractInputTag(src, 'id="xspec-plnorm"');
    assertHtml5StepAligned(plNormTag, [0, 0.012, 0.015, 0.025, 0.045, 5], '#xspec-plnorm');

    const apecNormTag = extractInputTag(src, 'id="xspec-apecnorm"');
    assertHtml5StepAligned(apecNormTag, [0, 0.004, 0.015, 0.025, 0.045, 5], '#xspec-apecnorm');
  });

  it('CIGALE #cigale-sfr and VPFIT data-vpfit-snr align min/max/step with presets and defaults', () => {
    const cigaleSrc = uiSrc('components/CigaleToolkitModal.ts');
    const cigaleSfrTag = extractInputTag(cigaleSrc, 'id="cigale-sfr"');
    const cigaleSfrs = Object.values(CIGALE_PRESETS).map((p) => p.sfr);
    assertHtml5StepAligned(cigaleSfrTag, [...cigaleSfrs, 0.0, 500.0], '#cigale-sfr');

    const vpfitSrc = uiSrc('components/VpfitToolkitModal.ts');
    const vpfitSnrTag = extractInputTag(vpfitSrc, 'data-vpfit-snr');
    assertHtml5StepAligned(vpfitSnrTag, [5, 32, 200], 'data-vpfit-snr');
  });
});
