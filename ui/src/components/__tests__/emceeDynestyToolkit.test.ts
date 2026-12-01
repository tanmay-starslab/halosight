import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  PRESET_DEFAULTS,
  fmtFinite,
  fmtSigned,
  normalizePresetId,
  type EmceeDynestyPresetId,
} from '../EmceeDynestyToolkitModal';
import { LABS_HUB_CATALOG } from '../LabsHubModal';

const src = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

describe('EmceeDynestyToolkitModal presets, formatting, and registration', () => {
  it('defines finite, physically valid defaults for all 4 astrophysics presets', () => {
    const expectedPresets: EmceeDynestyPresetId[] = [
      'exoplanet_rv',
      'galaxy_rotation',
      'schechter_lf',
      'powerlaw_sed',
    ];

    for (const id of expectedPresets) {
      const p = PRESET_DEFAULTS[id];
      assert.ok(p, `Missing preset ${id}`);
      assert.equal(p.preset, id);
      assert.equal(p.model, id);
      assert.ok(p.nWalkers >= 12 && p.nWalkers % 2 === 0);
      assert.ok(p.nSteps >= 100);
      assert.ok(p.burnInFrac > 0 && p.burnInFrac < 0.7);
      assert.ok(p.stretchA > 1.0);
      assert.ok(p.nLive >= 24);
      assert.ok(p.dlogzTol > 0);
      assert.ok(p.noiseScale > 0);
      assert.ok(p.nData >= 10);
    }

    assert.equal(normalizePresetId('exoplanet-rv'), 'exoplanet_rv');
    assert.equal(normalizePresetId('rotation_curve'), 'galaxy_rotation');
    assert.equal(normalizePresetId('schechter'), 'schechter_lf');
    assert.equal(normalizePresetId('sed'), 'powerlaw_sed');
    assert.equal(normalizePresetId('invalid_model'), null);
  });

  it('formats KPI numbers safely for finite and non-finite inputs', () => {
    assert.equal(fmtFinite(12.345, 2), '12.35');
    assert.equal(fmtFinite(Number.NaN, 2), '--');
    assert.equal(fmtFinite(Number.POSITIVE_INFINITY, 2), '--');
    assert.equal(fmtSigned(4.2, 1), '+4.2');
    assert.equal(fmtSigned(-3.14, 2), '-3.14');
    assert.equal(fmtSigned(Number.NaN, 2), '--');
  });

  it('satisfies WCAG 2.2 AA dialog, roving tablist, AbortController, and invariant rules', () => {
    const modalSrc = src('components/EmceeDynestyToolkitModal.ts');
    assert.match(modalSrc, /setAttribute\('role', 'dialog'\)/);
    assert.match(modalSrc, /setAttribute\('aria-modal', 'true'\)/);
    assert.match(modalSrc, /role="tablist"/);
    assert.match(modalSrc, /bindRovingTablist/);
    assert.match(modalSrc, /syncRovingTablistState/);
    assert.match(modalSrc, /\/api\/toolkits\/emcee-dynesty\/run/);
    assert.match(modalSrc, /\/api\/toolkits\/emcee-dynesty\/status/);
    assert.match(modalSrc, /new AbortController\(\)/);
    assert.match(modalSrc, /this\.runAbort\?\.abort\(\)/);
    assert.match(modalSrc, /this\.statusAbort\?\.abort\(\)/);
    assert.match(modalSrc, /runGeneration/);
    assert.match(modalSrc, /this\.params\.preset = null/);
    assert.ok(!modalSrc.includes('\u00b7'), 'Must not contain middle dot U+00B7');
    assert.ok(!modalSrc.includes('\u2022'), 'Must not contain bullet U+2022');
  });

  it('is registered in LABS_HUB_CATALOG, toolkitRegistry, and main.ts deep links', () => {
    const entry = LABS_HUB_CATALOG.find((item) => item.id === 'emcee-dynesty-toolkit');
    assert.ok(entry, 'emcee-dynesty-toolkit entry missing from LABS_HUB_CATALOG');
    assert.equal(entry.actionKey, 'onOpenEmceeDynestyToolkit');

    const registrySrc = src('lib/toolkitRegistry.ts');
    assert.match(registrySrc, /id:\s*'emcee-dynesty'/);
    assert.match(registrySrc, /deepLinkLabId:\s*'emcee-dynesty-toolkit'/);

    const mainSrc = src('main.ts');
    assert.match(mainSrc, /createLazyModal\(\s*'emceeDynestyToolkit'/);
    assert.match(mainSrc, /onOpenEmceeDynestyToolkit:\s*\(\)\s*=>\s*openEmceeDynestyToolkit\(\)/);
    assert.match(mainSrc, /case 'emcee-dynesty-toolkit':/);
    assert.match(
      mainSrc,
      /case 'emcee-dynesty-toolkit':[\s\S]*?openEmceeDynestyToolkit\(\{\s*presetId:\s*presetId\s*\?\?\s*null\s*\}\)/,
    );
  });
});
