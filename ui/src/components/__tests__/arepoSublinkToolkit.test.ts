import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  PRESET_DEFAULTS,
  fmtFixed,
  fmtPct,
  fmtSciHtml,
  isValidArepoPreset,
  type ArepoSublinkPresetId,
} from '../ArepoSublinkToolkitModal';
import { LABS_HUB_CATALOG } from '../LabsHubModal';

const src = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

describe('ArepoSublinkToolkitModal presets, formatting, WCAG, and registration', () => {
  it('defines finite, physically valid defaults for all 5 IllustrisTNG presets', () => {
    const expectedPresets: ArepoSublinkPresetId[] = [
      'tng50_mw_analog',
      'tng100_quenched_elliptical',
      'tng300_bcg_cluster',
      'tng50_highz_starburst',
      'tng50_dwarf_disk',
    ];

    for (const id of expectedPresets) {
      assert.equal(isValidArepoPreset(id), true);
      const p = PRESET_DEFAULTS[id];
      assert.ok(p, `Missing preset ${id}`);
      assert.equal(p.preset, id);
      assert.ok(Number.isFinite(p.log10M200) && p.log10M200 >= 10 && p.log10M200 <= 15);
      assert.ok(Number.isFinite(p.log10Mstar) && p.log10Mstar < p.log10M200);
      assert.ok(Number.isFinite(p.log10Mbh) && p.log10Mbh >= 5 && p.log10Mbh <= 10.5);
      assert.ok(Number.isFinite(p.courantFac) && p.courantFac > 0 && p.courantFac < 1);
      assert.ok(Number.isFinite(p.epsKinMax) && p.epsKinMax > 0 && p.epsKinMax <= 0.5);
    }
    assert.equal(isValidArepoPreset('unknown_preset'), false);
    assert.equal(isValidArepoPreset(null), false);
  });

  it('formats KPIs safely for finite and non-finite inputs', () => {
    assert.equal(fmtSciHtml(2.5e60), '2.50 × 10<sup>60</sup>');
    assert.equal(fmtSciHtml(0), '0');
    assert.equal(fmtSciHtml(-10), '0');
    assert.equal(fmtSciHtml(Number.NaN), '0');
    assert.equal(fmtSciHtml(Number.POSITIVE_INFINITY), '0');

    assert.equal(fmtFixed(12.345, 2, ' kpc'), '12.35 kpc');
    assert.equal(fmtFixed(Number.NaN, 2), '--');
    assert.equal(fmtFixed(Number.POSITIVE_INFINITY, 2), '--');

    assert.equal(fmtPct(0.523, 1), '52.3%');
    assert.equal(fmtPct(Number.NaN, 1), '--');
  });

  it('enforces WCAG 2.2 AA dialog, focus trap, roving tablist, AbortController, and zero forbidden glyphs', () => {
    const modalSrc = src('components/ArepoSublinkToolkitModal.ts');
    assert.match(modalSrc, /role="dialog"/);
    assert.match(modalSrc, /aria-modal="true"/);
    assert.match(modalSrc, /role="tablist"/);
    assert.match(modalSrc, /bindRovingTablist/);
    assert.match(modalSrc, /previouslyFocused/);
    assert.match(modalSrc, /ev\.key === 'Tab'/);
    assert.match(modalSrc, /\/api\/toolkits\/arepo-sublink\/run/);
    assert.match(modalSrc, /\/api\/toolkits\/arepo-sublink\/status/);
    assert.match(modalSrc, /new AbortController\(\)/);
    assert.match(modalSrc, /this\.runAbort\?\.abort\(\)/);
    assert.match(modalSrc, /this\.statusAbort\?\.abort\(\)/);
    assert.match(modalSrc, /this\.params\.preset = null/);
    assert.ok(!modalSrc.includes('\u00b7'), 'Must not contain middle dot U+00B7');
    assert.ok(!modalSrc.includes('\u2022'), 'Must not contain bullet U+2022');
    assert.match(modalSrc, /createRealDataBridgeBar/);
    assert.match(modalSrc, /resolveHonestEngineProvenance/);
    assert.match(modalSrc, /augmentScriptWithUpload/);
    assert.match(modalSrc, /Analytical Preview/);
  });

  it('is registered in LABS_HUB_CATALOG, toolkitRegistry (?toolkit=arepo-sublink), and main.ts deep links', () => {
    const entry = LABS_HUB_CATALOG.find((item) => item.id === 'arepo-sublink-toolkit');
    assert.ok(entry, 'arepo-sublink-toolkit entry missing from LABS_HUB_CATALOG');
    assert.equal(entry.actionKey, 'onOpenArepoSublinkToolkit');

    const registrySrc = src('lib/toolkitRegistry.ts');
    assert.match(registrySrc, /id:\s*'arepo-sublink'/);
    assert.match(registrySrc, /deepLinkLabId:\s*'arepo-sublink-toolkit'/);

    const mainSrc = src('main.ts');
    assert.match(mainSrc, /createLazyModal\(\s*'arepoSublinkToolkit'/);
    assert.match(mainSrc, /onOpenArepoSublinkToolkit:\s*\(\)\s*=>\s*openArepoSublinkToolkit\(\)/);
    assert.match(mainSrc, /case 'arepo-sublink-toolkit':/);
  });
});
