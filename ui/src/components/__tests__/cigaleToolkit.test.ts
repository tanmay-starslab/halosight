import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  PRESET_DEFAULTS,
  fmtFluxMjy,
  fmtSci,
  type CigalePresetId,
} from '../CigaleToolkitModal';
import { LABS_HUB_CATALOG } from '../LabsHubModal';

const src = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

describe('CigaleToolkitModal presets, formatting, and registration', () => {
  it('defines finite, physically valid defaults for all 5 CIGALE galaxy presets', () => {
    const expectedPresets: CigalePresetId[] = [
      'star_forming_spiral',
      'ulirg_starburst',
      'type1_quasar_host',
      'type2_obscured_agn',
      'highz_smg',
    ];

    for (const id of expectedPresets) {
      const p = PRESET_DEFAULTS[id];
      assert.ok(p, `Missing preset ${id}`);
      assert.equal(p.preset, id);
      assert.ok(Number.isFinite(p.redshift) && p.redshift > 0);
      assert.ok(Number.isFinite(p.log10Mstar) && p.log10Mstar >= 7 && p.log10Mstar <= 12.5);
      assert.ok(Number.isFinite(p.sfr) && p.sfr >= 0);
      assert.ok(Number.isFinite(p.avMag) && p.avMag >= 0);
      assert.ok(Number.isFinite(p.fracAgn) && p.fracAgn >= 0 && p.fracAgn < 1);
      assert.ok(Number.isFinite(p.viewingAngle) && p.viewingAngle >= 0 && p.viewingAngle <= 90);
      assert.ok(Number.isFinite(p.qIr) && p.qIr > 1.0 && p.qIr < 4.0);
    }
  });

  it('formats scientific luminosities and mJy/uJy fluxes safely for finite and non-finite inputs', () => {
    assert.equal(fmtSci(3.5e10), '3.50 × 10<sup>10</sup>');
    assert.equal(fmtSci(0), '0');
    assert.equal(fmtSci(-5), '0');
    assert.equal(fmtSci(Number.NaN), '0');
    assert.equal(fmtSci(Number.POSITIVE_INFINITY), '0');

    assert.equal(fmtFluxMjy(152.34), '152.3 mJy');
    assert.equal(fmtFluxMjy(4.256), '4.26 mJy');
    assert.equal(fmtFluxMjy(0.0254), '25.4 μJy');
    assert.equal(fmtFluxMjy(0), '--');
    assert.equal(fmtFluxMjy(Number.NaN), '--');
    assert.equal(fmtFluxMjy(Number.POSITIVE_INFINITY), '--');
  });

  it('satisfies WCAG 2.2 AA dialog markup, Dual-Engine status wiring, and zero forbidden glyphs', () => {
    const modalSrc = src('components/CigaleToolkitModal.ts');
    assert.match(modalSrc, /role="dialog"/);
    assert.match(modalSrc, /aria-modal="true"/);
    assert.match(modalSrc, /aria-label="CIGALE UV-to-Radio Energy-Balance SED Studio"/);
    assert.match(modalSrc, /\/api\/toolkits\/cigale\/run/);
    assert.match(modalSrc, /\/api\/toolkits\/cigale\/status/);
    assert.match(modalSrc, /new AbortController\(\)/);
    assert.match(modalSrc, /this\.runAbort\?\.abort\(\)/);
    assert.match(modalSrc, /this\.statusAbort\?\.abort\(\)/);
    assert.match(modalSrc, /AbortError/);
    assert.match(modalSrc, /data-dust-control="dale2014"/);
    assert.match(modalSrc, /data-param="alphaDale"/);
    assert.ok(!modalSrc.includes('\u00b7'), 'Must not contain middle dot U+00B7');
    assert.ok(!modalSrc.includes('\u2022'), 'Must not contain bullet U+2022');
  });

  it('is registered in LABS_HUB_CATALOG, toolkitRegistry (?toolkit=cigale), and main.ts deep links', () => {
    const entry = LABS_HUB_CATALOG.find((item) => item.id === 'cigale-toolkit');
    assert.ok(entry, 'cigale-toolkit entry missing from LABS_HUB_CATALOG');
    assert.equal(entry.actionKey, 'onOpenCigaleToolkit');

    const registrySrc = src('lib/toolkitRegistry.ts');
    assert.match(registrySrc, /id:\s*'cigale'/);
    assert.match(registrySrc, /deepLinkLabId:\s*'cigale-toolkit'/);

    const mainSrc = src('main.ts');
    assert.match(mainSrc, /createLazyModal\(\s*'cigaleToolkit'/);
    assert.match(mainSrc, /onOpenCigaleToolkit:\s*\(\)\s*=>\s*openCigaleToolkit\(\)/);
    assert.match(mainSrc, /case 'cigale-toolkit':/);
  });

  it('supports user CSV/FITS/JSON upload, honest provenance with 1-click install, and ini/JSON/CSV export', () => {
    const modalSrc = src('components/CigaleToolkitModal.ts');
    assert.match(modalSrc, /TOOLKIT_UPLOAD_ACCEPT/);
    assert.match(modalSrc, /parseUploadedToolkitFile/);
    assert.match(modalSrc, /data-action="upload-file"/);
    assert.match(modalSrc, /formatEngineProvenance/);
    assert.match(modalSrc, /triggerToolkitEnvInstall/);
    assert.match(modalSrc, /\/api\/toolkits\/cigale\/upstream/);
    assert.match(modalSrc, /Analytical Preview/);
    assert.match(modalSrc, /data-action="install-env"/);
    assert.match(modalSrc, /data-action="export-json"/);
    assert.match(modalSrc, /data-action="export-csv"/);
    assert.match(modalSrc, /exportToolkitJson/);
    assert.match(modalSrc, /exportToolkitCsv/);
  });
});
