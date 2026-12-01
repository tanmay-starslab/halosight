import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  LENSTRONOMY_PRESETS,
  buildLenstronomyRunPayload,
  fmtDelayDays,
  fmtFinite,
  fmtMassSci,
  normalizeLenstronomyPresetId,
  type LenstronomyPresetId,
} from '../LenstronomyToolkitModal';
import { LABS_HUB_CATALOG } from '../LabsHubModal';

const src = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

describe('LenstronomyToolkitModal presets, formatting, WCAG invariants, and registration', () => {
  it('defines physically valid defaults for all 5 strong-lensing presets and normalizes aliases', () => {
    const expectedPresets: LenstronomyPresetId[] = [
      'rxj1131_quad',
      'he0435_cross',
      'slacs_einstein_ring',
      'wfi2033_subhalo',
      'b1608_double',
    ];

    for (const id of expectedPresets) {
      const p = LENSTRONOMY_PRESETS[id];
      assert.ok(p, `Missing preset ${id}`);
      assert.equal(p.preset, id);
      assert.ok(Number.isFinite(p.zLens) && p.zLens > 0);
      assert.ok(Number.isFinite(p.zSource) && p.zSource > p.zLens);
      assert.ok(Number.isFinite(p.h0KmsMpc) && p.h0KmsMpc >= 50 && p.h0KmsMpc <= 90);
      assert.ok(Number.isFinite(p.thetaE) && p.thetaE > 0.2);
      assert.ok(Number.isFinite(p.axisRatioQ) && p.axisRatioQ >= 0.25 && p.axisRatioQ <= 1.0);
      assert.ok(Number.isFinite(p.omegaM) && p.omegaM > 0.05 && p.omegaM < 1.0);
      assert.ok(Number.isFinite(p.subhaloC200) && p.subhaloC200 > 1.0);
      assert.ok(Number.isFinite(p.sourceAxisRatio) && p.sourceAxisRatio > 0.1 && p.sourceAxisRatio <= 1.0);
      assert.ok(Number.isFinite(p.sourcePaDeg));
      assert.ok(Number.isFinite(p.fovHalfArcsec) && p.fovHalfArcsec > 1.0);
    }

    assert.equal(LENSTRONOMY_PRESETS.he0435_cross.fovHalfArcsec, 2.8);
    assert.equal(LENSTRONOMY_PRESETS.he0435_cross.sourceAxisRatio, 0.85);
    assert.equal(LENSTRONOMY_PRESETS.slacs_einstein_ring.omegaM, 0.315);
    assert.equal(LENSTRONOMY_PRESETS.slacs_einstein_ring.fovHalfArcsec, 3.2);
    assert.equal(LENSTRONOMY_PRESETS.slacs_einstein_ring.subhaloC200, 16.0);
    assert.equal(LENSTRONOMY_PRESETS.wfi2033_subhalo.sourcePaDeg, -15.0);
    assert.equal(LENSTRONOMY_PRESETS.b1608_double.sourceAxisRatio, 0.70);

    assert.equal(normalizeLenstronomyPresetId('rxj1131'), 'rxj1131_quad');
    assert.equal(normalizeLenstronomyPresetId('einstein_cross'), 'he0435_cross');
    assert.equal(normalizeLenstronomyPresetId('slacs'), 'slacs_einstein_ring');
    assert.equal(normalizeLenstronomyPresetId('subhalo'), 'wfi2033_subhalo');
    assert.equal(normalizeLenstronomyPresetId('unknown_preset'), null);
  });

  it('formats KPI numbers, delays, and Einstein masses safely for non-finite inputs', () => {
    assert.equal(fmtFinite(1.634, 2, '"'), '1.63"');
    assert.equal(fmtFinite(Number.NaN, 2), '--');
    assert.equal(fmtFinite(Number.POSITIVE_INFINITY, 2), '--');

    assert.equal(fmtDelayDays(91.42), '91.42 d');
    assert.equal(fmtDelayDays(142.34), '142.3 d');
    assert.equal(fmtDelayDays(-1), '--');
    assert.equal(fmtDelayDays(Number.NaN), '--');

    assert.equal(fmtMassSci(4.2e11), '4.20 × 10<sup>11</sup> M<sub>☉</sub>');
    assert.equal(fmtMassSci(0), '--');
    assert.equal(fmtMassSci(Number.NaN), '--');
  });

  it('enforces WCAG 2.2 AA dialog, focus trap, roving tabindex, AbortController, and zero forbidden glyphs', () => {
    const modalSrc = src('components/LenstronomyToolkitModal.ts');
    assert.match(modalSrc, /role="dialog"/);
    assert.match(modalSrc, /aria-modal="true"/);
    assert.match(modalSrc, /role="tablist"/);
    assert.match(modalSrc, /ArrowRight/);
    assert.match(modalSrc, /ArrowLeft/);
    assert.match(modalSrc, /tabIndex = isSelected \? 0 : -1/);
    assert.match(modalSrc, /e\.key === 'Tab'/);
    assert.match(modalSrc, /this\.previousFocus\.focus\(\)/);
    assert.match(modalSrc, /\/api\/toolkits\/lenstronomy\/run/);
    assert.match(modalSrc, /\/api\/toolkits\/lenstronomy\/status/);
    assert.match(modalSrc, /new AbortController\(\)/);
    assert.match(modalSrc, /this\.runAbort\?\.abort\(\)/);
    assert.match(modalSrc, /this\.statusAbort\?\.abort\(\)/);
    assert.match(modalSrc, /this\.params\.preset = null/);
    assert.match(modalSrc, /this\.el\.className = 'modal-backdrop lenstronomy-backdrop'/);
    assert.ok(!modalSrc.includes('studio-modal-backdrop'), 'Must use .modal-backdrop defined in studio.css');
    assert.match(modalSrc, /isOpen\(\): boolean/);
    assert.match(modalSrc, /this\.el\.classList\.add\('open'\)/);
    assert.match(modalSrc, /this\.el\.classList\.remove\('open'\)/);
    assert.ok(!modalSrc.includes('\u00b7'), 'Must not contain middle dot U+00B7');
    assert.ok(!modalSrc.includes('\u2022'), 'Must not contain bullet U+2022');
  });

  it('preserves hidden preset fields in POST payload when transitioning to custom edit', () => {
    const editedHe0435 = {
      ...LENSTRONOMY_PRESETS.he0435_cross,
      thetaE: 1.3,
      preset: null,
    };
    const hePayload = buildLenstronomyRunPayload(editedHe0435, 64);
    assert.equal(hePayload.preset, null);
    assert.equal(hePayload.theta_e_arcsec, 1.3);
    assert.equal(hePayload.omega_m, 0.30);
    assert.equal(hePayload.subhalo_c200, 20.0);
    assert.equal(hePayload.source_axis_ratio, 0.85);
    assert.equal(hePayload.source_pa_deg, 0.0);
    assert.equal(hePayload.fov_half_arcsec, 2.8);

    const editedSlacs = {
      ...LENSTRONOMY_PRESETS.slacs_einstein_ring,
      axisRatioQ: 0.9,
      preset: null,
    };
    const slacsPayload = buildLenstronomyRunPayload(editedSlacs, 48);
    assert.equal(slacsPayload.preset, null);
    assert.equal(slacsPayload.omega_m, 0.315);
    assert.equal(slacsPayload.subhalo_c200, 16.0);
    assert.equal(slacsPayload.source_axis_ratio, 0.80);
    assert.equal(slacsPayload.source_pa_deg, 35.0);
    assert.equal(slacsPayload.fov_half_arcsec, 3.2);
    assert.equal(slacsPayload.grid_size, 48);
  });

  it('is registered cleanly in LABS_HUB_CATALOG, toolkitRegistry, and main.ts deep links', () => {
    const entry = LABS_HUB_CATALOG.find((item) => item.id === 'lenstronomy-toolkit');
    assert.ok(entry, 'lenstronomy-toolkit entry missing from LABS_HUB_CATALOG');
    assert.equal(entry.actionKey, 'onOpenLenstronomyToolkit');

    const registrySrc = src('lib/toolkitRegistry.ts');
    assert.match(registrySrc, /id:\s*'lenstronomy'/);
    assert.match(registrySrc, /deepLinkLabId:\s*'lenstronomy-toolkit'/);

    const mainSrc = src('main.ts');
    assert.match(mainSrc, /createLazyModal\(\s*'lenstronomyToolkit'/);
    assert.match(mainSrc, /onOpenLenstronomyToolkit:\s*\(\)\s*=>\s*openLenstronomyToolkit\(\)/);
    assert.match(mainSrc, /case 'lenstronomy-toolkit':/);
  });
});
