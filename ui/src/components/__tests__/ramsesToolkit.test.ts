import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  RAMSES_PRESET_DEFAULTS,
  fmtFinite,
  fmtMemoryGb,
  fmtResolutionPc,
  fmtSciHtml,
  resolveRamsesPresetId,
  type RamsesPresetId,
} from '../RamsesToolkitModal';
import { LABS_HUB_CATALOG } from '../LabsHubModal';
import { generateCanonicalDeckPreview, getToolkitById } from '../../lib/toolkitRegistry';

const src = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

describe('RamsesToolkitModal presets, formatting, WCAG invariants, and registration', () => {
  it('defines finite, physically valid defaults for all 5 RAMSES presets', () => {
    const expectedPresets: RamsesPresetId[] = [
      'cosmo_zoom_cgm',
      'isolated_disk_ism',
      'gmc_turbulent_collapse',
      'highz_rt_reionization',
      'cluster_icm_mhd',
    ];

    for (const id of expectedPresets) {
      const p = RAMSES_PRESET_DEFAULTS[id];
      assert.ok(p, `Missing preset ${id}`);
      assert.equal(p.preset, id);
      assert.ok(Number.isFinite(p.boxLenMpcH) && p.boxLenMpcH > 0);
      assert.ok(Number.isFinite(p.redshift) && p.redshift >= 0);
      assert.ok(p.levelmin >= 4 && p.levelmax > p.levelmin && p.levelmax <= 24);
      assert.ok(p.jeansNcells >= 1 && p.jeansNcells <= 64);
      assert.ok(Number.isFinite(p.tFloorK) && p.tFloorK > 0);
      assert.ok(Number.isFinite(p.gammaPoly) && p.gammaPoly >= 1.0 && p.gammaPoly <= 2.5);
      assert.ok(Number.isFinite(p.machNumber) && p.machNumber > 0);
      assert.ok(Number.isFinite(p.plasmaBeta) && p.plasmaBeta > 0);
      assert.equal(typeof p.cosmoEnabled, 'boolean');
    }

    assert.equal(RAMSES_PRESET_DEFAULTS.cosmo_zoom_cgm.cosmoEnabled, true);
    assert.equal(RAMSES_PRESET_DEFAULTS.highz_rt_reionization.cosmoEnabled, true);
    assert.equal(RAMSES_PRESET_DEFAULTS.cluster_icm_mhd.cosmoEnabled, true);
    assert.equal(RAMSES_PRESET_DEFAULTS.isolated_disk_ism.cosmoEnabled, false);
    assert.equal(RAMSES_PRESET_DEFAULTS.gmc_turbulent_collapse.cosmoEnabled, false);

    assert.equal(resolveRamsesPresetId('gmc'), 'gmc_turbulent_collapse');
    assert.equal(resolveRamsesPresetId('ramses_rt'), 'highz_rt_reionization');
    assert.equal(resolveRamsesPresetId('unknown_preset'), null);
  });

  it('formats KPI numbers, resolutions, memory, and scientific notation safely', () => {
    assert.equal(fmtFinite(4.256, 2), '4.26');
    assert.equal(fmtFinite(Number.NaN), '--');
    assert.equal(fmtFinite(Number.POSITIVE_INFINITY), '--');

    assert.equal(fmtResolutionPc(2500), '2.50 kpc');
    assert.equal(fmtResolutionPc(12.345), '12.35 pc');
    assert.equal(fmtResolutionPc(0.25), '250.0 mpc');
    assert.equal(fmtResolutionPc(Number.NaN), '--');

    assert.equal(fmtMemoryGb(0.5), '512.0 MB');
    assert.equal(fmtMemoryGb(12.345), '12.35 GB');
    assert.equal(fmtMemoryGb(2048), '2.00 TB');
    assert.equal(fmtMemoryGb(-1), '--');

    assert.equal(fmtSciHtml(4.2e6), '4.20 × 10<sup>6</sup>');
    assert.equal(fmtSciHtml(0), '0');
    assert.equal(fmtSciHtml(Number.NaN), '0');
  });

  it('satisfies WCAG 2.2 AA dialog, focus trap, roving tablist, AbortController, and glyph invariants', () => {
    const modalSrc = src('components/RamsesToolkitModal.ts');
    assert.match(modalSrc, /role="dialog"/);
    assert.match(modalSrc, /aria-modal="true"/);
    assert.match(modalSrc, /role="tablist"/);
    assert.match(modalSrc, /bindRovingTablist/);
    assert.match(modalSrc, /trapFocus/);
    assert.match(modalSrc, /previousFocus/);
    assert.match(modalSrc, /\/api\/toolkits\/ramses\/run/);
    assert.match(modalSrc, /\/api\/toolkits\/ramses\/status/);
    assert.match(modalSrc, /new AbortController\(\)/);
    assert.match(modalSrc, /this\.runAbort\?\.abort\(\)/);
    assert.match(modalSrc, /this\.statusAbort\?\.abort\(\)/);
    assert.match(modalSrc, /this\.params\.preset = null/);
    assert.ok(!modalSrc.includes('\u00b7'), 'Must not contain middle dot U+00B7');
    assert.ok(!modalSrc.includes('\u2022'), 'Must not contain bullet U+2022');
  });

  it('is registered in LABS_HUB_CATALOG, toolkitRegistry (?toolkit=ramses), and main.ts deep links', () => {
    const entry = LABS_HUB_CATALOG.find((item) => item.id === 'ramses-toolkit');
    assert.ok(entry, 'ramses-toolkit entry missing from LABS_HUB_CATALOG');
    assert.equal(entry.actionKey, 'onOpenRamsesToolkit');

    const spec = getToolkitById('ramses');
    assert.ok(spec, 'ramses missing from toolkitRegistry');
    assert.equal(spec.deepLinkLabId, 'ramses-toolkit');
    assert.equal(spec.canonicalDeckFilename, 'ramses.nml');
    const preview = generateCanonicalDeckPreview(spec, { objectName: 'Halo_42', redshift: 2.0 });
    assert.match(preview, /&AMR_PARAMS/);

    const mainSrc = src('main.ts');
    assert.match(mainSrc, /createLazyModal\(\s*'ramsesToolkit'/);
    assert.match(mainSrc, /onOpenRamsesToolkit:\s*\(\)\s*=>\s*openRamsesToolkit\(\)/);
    assert.match(mainSrc, /case 'ramses-toolkit':/);
  });

  it('supports Light theme via theme CSS variables and [data-theme=light] overrides', () => {
    const modalSrc = src('components/RamsesToolkitModal.ts');
    assert.ok(modalSrc.includes('var(--bg-surface-solid'));
    assert.ok(modalSrc.includes('var(--text-primary'));
    assert.ok(modalSrc.includes('var(--border-subtle'));
    assert.ok(modalSrc.includes("[data-theme='light'] .ramses-dialog"));
    assert.ok(modalSrc.includes("[data-theme='light'] .ramses-header"));
  });

  it('supports user CSV/TSV/JSON/FITS/HDF5 upload, honest provenance with 1-click cgm install, upstream probe, and CSV/JSON export', () => {
    const modalSrc = src('components/RamsesToolkitModal.ts');
    assert.match(modalSrc, /TOOLKIT_UPLOAD_ACCEPT/);
    assert.match(modalSrc, /parseUploadedToolkitFile/);
    assert.match(modalSrc, /data-action="upload-file"/);
    assert.match(modalSrc, /formatEngineProvenance/);
    assert.match(modalSrc, /triggerToolkitEnvInstall/);
    assert.match(modalSrc, /probeToolkitEnvReady\('cgm'/);
    assert.match(modalSrc, /\/api\/upstream\/inspect/);
    assert.match(modalSrc, /Analytical Preview/);
    assert.match(modalSrc, /data-action="install-env"/);
    assert.match(modalSrc, /data-action="run-upstream"/);
    assert.match(modalSrc, /data-action="export-json"/);
    assert.match(modalSrc, /data-action="export-csv"/);
    assert.match(modalSrc, /exportToolkitJson/);
    assert.match(modalSrc, /exportToolkitCsv/);
    assert.match(modalSrc, /extractNumericPairs/);
  });
});
