import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { ATHENA_PRESETS, formatFinite, formatSciFinite } from '../AthenaToolkitModal';

const readSrc = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

describe('AthenaToolkitModal (Athena++ / PLUTO Grid MHD Studio)', () => {
  it('defines all four calibrated astrophysical MHD/hydro presets with valid bounds', () => {
    const keys = Object.keys(ATHENA_PRESETS);
    assert.deepEqual(keys, [
      'sod_shock_tube',
      'brio_wu_mhd',
      'sedov_taylor_blast',
      'kelvin_helmholtz',
    ]);

    for (const [id, preset] of Object.entries(ATHENA_PRESETS)) {
      assert.ok(preset.label.length > 0, `preset ${id} missing label`);
      assert.ok(preset.gamma > 1.0 && preset.gamma <= 2.5, `preset ${id} invalid gamma`);
      assert.ok(preset.cfl > 0 && preset.cfl <= 0.8, `preset ${id} invalid cfl`);
      assert.ok(preset.t_end > 0, `preset ${id} invalid t_end`);
      assert.ok(preset.nx >= 16 && preset.nx <= 512, `preset ${id} invalid nx`);
    }
    assert.equal(ATHENA_PRESETS.sod_shock_tube.dimensions, 1);
    assert.equal(ATHENA_PRESETS.brio_wu_mhd.dimensions, 1);
    assert.equal(ATHENA_PRESETS.brio_wu_mhd.b0, 0.75);
    assert.equal(ATHENA_PRESETS.sedov_taylor_blast.dimensions, 2);
    assert.equal(ATHENA_PRESETS.kelvin_helmholtz.dimensions, 2);
  });

  it('formats KPI numbers safely for finite and non-finite inputs', () => {
    assert.equal(formatFinite(1.23456, 3), '1.235');
    assert.equal(formatFinite(Number.NaN, 3), 'N/A');
    assert.equal(formatFinite(Number.POSITIVE_INFINITY, 3), 'N/A');
    assert.equal(formatSciFinite(0, 2), '0.00e+0');
    assert.equal(formatSciFinite(Number.NaN, 2), 'N/A');
    assert.ok(formatSciFinite(1.25e-12, 2).includes('e-12'));
  });

  it('obeys WCAG 2.2 AA and UI invariant rules (no middle dots, no raw LaTeX in canvas, proper ARIA)', () => {
    const code = readSrc('components/AthenaToolkitModal.ts');
    assert.ok(!code.includes('\u00b7'), 'must not contain middle dot U+00B7');
    assert.ok(!code.includes('\u2022'), 'must not contain bullet U+2022');
    assert.ok(code.includes("setAttribute('role', 'dialog')"));
    assert.ok(code.includes("setAttribute('aria-modal', 'true')"));
    assert.ok(code.includes('role="tablist"'));
    assert.ok(code.includes('aria-live="polite"'));
    assert.ok(code.includes('/api/toolkits/athena/run'));
    assert.ok(code.includes('/api/toolkits/athena/status'));
    assert.ok(code.includes("url.searchParams.set('toolkit', 'athena')"));

    const fillTextMatches = code.match(/fillText\([^)]*\)/g) ?? [];
    assert.ok(fillTextMatches.length > 0);
    for (const call of fillTextMatches) {
      const stripped = call.replace(/\$\{[^}]*\}/g, '');
      assert.ok(!/\$[^$]+\$/.test(stripped), `raw LaTeX found in canvas fillText: ${call}`);
    }
  });

  it('guards fetches with AbortController, monotonic request generation, and cleanup on close/destroy', () => {
    const code = readSrc('components/AthenaToolkitModal.ts');
    assert.ok(code.includes('new AbortController()'));
    assert.ok(code.includes('signal: controller.signal'));
    assert.ok(code.includes('runRequestGen'));
    assert.ok(code.includes('this.runAbortController?.abort()'));
    assert.ok(code.includes('window.clearTimeout(this.runTimer)'));
    assert.ok(code.includes('options?.presetId ?? options?.preset'));
  });

  it('is registered in toolkitRegistry, LabsHubModal, and main.ts without duplicate ?toolkit= handling', () => {
    const hub = readSrc('data/labsHubCatalog.ts');
    const main = readSrc('main.ts');
    const registry = readSrc('lib/toolkitRegistry.ts');
    assert.ok(hub.includes("'onOpenAthenaToolkit'"));
    assert.ok(hub.includes("id: 'athena-toolkit'"));
    assert.ok(main.includes("'athenaToolkit'"));
    assert.ok(main.includes("case 'athena':"));
    assert.ok(!main.includes('const dlToolkit ='), 'must not duplicate ?toolkit= handling in main.ts');
    assert.ok(registry.includes("deepLinkLabId: 'athena'"));
    assert.ok(registry.includes("canonicalDeckFilename: 'athinput.mhd'"));
  });

  it('supports user CSV/TSV/JSON/FITS/HDF5 upload, honest provenance with 1-click cgm install, upstream probe, and CSV/JSON export', () => {
    const modalSrc = readSrc('components/AthenaToolkitModal.ts');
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
