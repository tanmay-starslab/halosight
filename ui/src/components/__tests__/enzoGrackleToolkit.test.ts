import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  ENZO_PRESET_DEFAULTS,
  fmtFinite,
  fmtLengthPc,
  fmtSciHtml,
  resolveEnzoPresetId,
  type EnzoGracklePresetId,
} from '../EnzoGrackleToolkitModal';
import { LABS_HUB_CATALOG } from '../LabsHubModal';

const src = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

describe('EnzoGrackleToolkitModal presets, formatting, WCAG 2.2 AA, and registration', () => {
  it('defines finite, physically valid defaults for all 5 Enzo/Grackle presets', () => {
    const expectedPresets: EnzoGracklePresetId[] = [
      'pop3_minihalo',
      'dcbh_lw_halo',
      'first_galaxy_enriched',
      'cgm_milky_way_amr',
      'cluster_cool_core',
    ];

    for (const id of expectedPresets) {
      const p = ENZO_PRESET_DEFAULTS[id];
      assert.ok(p, `Missing preset ${id}`);
      assert.equal(p.preset, id);
      assert.ok(Number.isFinite(p.redshift) && p.redshift >= 0 && p.redshift <= 30);
      assert.ok(Number.isFinite(p.log10ZSolar) && p.log10ZSolar >= -6 && p.log10ZSolar <= 0.5);
      assert.ok(Number.isFinite(p.log10NhCm3) && p.log10NhCm3 >= -6 && p.log10NhCm3 <= 8);
      assert.ok(Number.isFinite(p.temperatureK) && p.temperatureK >= 10 && p.temperatureK <= 1e8);
      assert.ok(Number.isFinite(p.j21Lw) && p.j21Lw >= 0);
      assert.ok(Number.isFinite(p.boxSizeMpcH) && p.boxSizeMpcH > 0);
      assert.ok(p.maxAmrLevel >= 0 && p.maxAmrLevel <= 24);
      assert.ok(p.jeansRefinementCells >= 4);
      assert.ok(
        p.primordialChemistry === 1 || p.primordialChemistry === 2,
        `Preset ${id} must use supported primordialChemistry mode 1 or 2`,
      );
    }

    assert.equal(resolveEnzoPresetId('pop3_minihalo'), 'pop3_minihalo');
    assert.equal(resolveEnzoPresetId('dcbh'), 'dcbh_lw_halo');
    assert.equal(resolveEnzoPresetId('unknown_preset'), null);
  });

  it('formats scientific values, finite numbers, and physical lengths safely', () => {
    assert.equal(fmtSciHtml(2.5e3, 1), '2.5 × 10<sup>3</sup>');
    assert.equal(fmtSciHtml(0), '0');
    assert.equal(fmtSciHtml(Number.NaN), '0');
    assert.equal(fmtSciHtml(Number.POSITIVE_INFINITY), '0');

    assert.equal(fmtFinite(198.4, 0, 'K'), '198 K');
    assert.equal(fmtFinite(Number.NaN, 1), '--');
    assert.equal(fmtFinite(Number.POSITIVE_INFINITY, 1), '--');

    assert.equal(fmtLengthPc(2.5e6), '2.50 Mpc');
    assert.equal(fmtLengthPc(4.2e3), '4.20 kpc');
    assert.equal(fmtLengthPc(12.5), '12.50 pc');
    assert.equal(fmtLengthPc(0.05), '50.00 mpc');
    assert.equal(fmtLengthPc(Number.NaN), '--');
  });

  it('satisfies WCAG 2.2 AA dialog/tablist invariants, AbortController, and zero forbidden glyphs', () => {
    const modalSrc = src('components/EnzoGrackleToolkitModal.ts');
    assert.match(modalSrc, /role="dialog"/);
    assert.match(modalSrc, /aria-modal="true"/);
    assert.match(modalSrc, /role="tablist"/);
    assert.match(modalSrc, /bindRovingTablist/);
    assert.match(modalSrc, /syncRovingTablistState/);
    assert.match(modalSrc, /previousFocus/);
    assert.match(modalSrc, /\/api\/toolkits\/enzo-grackle\/run/);
    assert.match(modalSrc, /\/api\/toolkits\/enzo-grackle\/status/);
    assert.match(modalSrc, /new AbortController\(\)/);
    assert.match(modalSrc, /this\.runAbort\?\.abort\(\)/);
    assert.match(modalSrc, /this\.statusAbort\?\.abort\(\)/);
    assert.match(modalSrc, /destroy\(\): void/);
    assert.match(modalSrc, /this\.params\.preset = null/);
    assert.ok(
      !modalSrc.includes('<option value="3">'),
      'Chemistry selector must not offer unsupported primordial_chemistry=3 (12-species)',
    );
    assert.ok(!modalSrc.includes('\u00b7'), 'Must not contain middle dot U+00B7');
    assert.ok(!modalSrc.includes('\u2022'), 'Must not contain bullet U+2022');
  });

  it('is registered in LABS_HUB_CATALOG, toolkitRegistry, and main.ts deep links', () => {
    const entry = LABS_HUB_CATALOG.find((item) => item.id === 'enzo-grackle-toolkit');
    assert.ok(entry, 'enzo-grackle-toolkit entry missing from LABS_HUB_CATALOG');
    assert.equal(entry.actionKey, 'onOpenEnzoGrackleToolkit');

    const registrySrc = src('lib/toolkitRegistry.ts');
    assert.match(registrySrc, /id:\s*'enzo-grackle'/);
    assert.match(registrySrc, /deepLinkLabId:\s*'enzo-grackle-toolkit'/);

    const mainSrc = src('main.ts');
    assert.match(mainSrc, /createLazyModal\(\s*'enzoGrackleToolkit'/);
    assert.match(mainSrc, /onOpenEnzoGrackleToolkit:\s*\(\)\s*=>\s*openEnzoGrackleToolkit\(\)/);
    assert.match(mainSrc, /case 'enzo-grackle-toolkit':/);
  });
});
