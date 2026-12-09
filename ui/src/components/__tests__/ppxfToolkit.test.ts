import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { assertModalShell } from '../../test/modalShell';
import { mounted } from '../../test/toolkitModalProUx';
import { PpxfToolkitModal } from '../PpxfToolkitModal';
import {
  PPXF_PRESETS,
  computeWavelengthTicks,
  parseCustomPpxfSpectrumText,
} from '../PpxfToolkitModal';

const uiSrc = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

describe('PpxfToolkitModal presets, accessibility, and Dual-Engine invariants', () => {
  it('defines all four canonical galaxy presets with physically bounded stellar & gas kinematics', () => {
    const ids = PPXF_PRESETS.map((p) => p.id);
    assert.deepEqual(ids, [
      'star_forming_spiral',
      'early_type_elliptical',
      'seyfert_agn',
      'post_starburst_ea',
    ]);

    for (const preset of PPXF_PRESETS) {
      assert.ok(preset.label.length > 0);
      assert.ok(Number.isFinite(preset.v_kms) && Math.abs(preset.v_kms) <= 600);
      assert.ok(Number.isFinite(preset.sigma_kms) && preset.sigma_kms >= 30 && preset.sigma_kms <= 450);
      assert.ok(Number.isFinite(preset.h3) && Math.abs(preset.h3) <= 0.25);
      assert.ok(Number.isFinite(preset.h4) && Math.abs(preset.h4) <= 0.25);
      assert.ok(Number.isFinite(preset.gas_v_kms) && Math.abs(preset.gas_v_kms) <= 600);
      assert.ok(Number.isFinite(preset.gas_sigma_kms) && preset.gas_sigma_kms >= 25 && preset.gas_sigma_kms <= 400);
      assert.ok(!preset.label.includes('\u00b7') && !preset.label.includes('\u2022'));
    }

    const seyfert = PPXF_PRESETS.find((p) => p.id === 'seyfert_agn');
    assert.ok(seyfert && seyfert.gas_v_kms !== seyfert.v_kms, 'seyfert_agn should have decoupled gas kinematics');
  });

  it('opens as an accessible dialog with three selectable tabs, no dot separators and no native title tooltips', async () => {
    await assertModalShell({ name: 'PpxfToolkitModal', create: () => new PpxfToolkitModal(), tabs: 3, panels: 1, liveRegion: true, canvases: true });
  });

  it('moves tab selection with the arrow keys (roving tablist)', async () => {
    await mounted(
      { name: 'PpxfToolkitModal', create: () => new PpxfToolkitModal(), runPath: '/api/__shell__/run', skeletonLabels: [], canvases: 0, tabs: 0, pointerSelectors: [] },
      'pending',
      async (body) => {
        await new Promise((r) => setTimeout(r, 20));
        const selected = () => Array.from(body.querySelectorAll<HTMLElement>('[role="tab"]')).findIndex((t) => t.getAttribute('aria-selected') === 'true');
        const first = selected();
        const tab = body.querySelectorAll<HTMLElement>('[role="tab"]')[first];
        tab.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
        await new Promise((r) => setTimeout(r, 0));
        assert.equal(selected(), first + 1, 'ArrowRight must select the next tab');
      },
    );
  });

  // Residual source check: canvas draw calls cannot be observed under the stub 2D context.
  it('keeps raw LaTeX out of canvas fillText', () => {
    const src = uiSrc('components/PpxfToolkitModal.ts');
    assert.doesNotMatch(src, /fillText\(\s*['"`][^'"`\n]*\$(?!\{)[^$\n]+\$/);
  });

  it('wires Dual-Engine API endpoints, honest Analytical Preview label, custom upload, gas/velscale controls, and dynamic ticks', () => {
    const modalSrc = uiSrc('components/PpxfToolkitModal.ts');
    const hubSrc = uiSrc('data/labsHubCatalog.ts');
    const mainSrc = uiSrc('main.ts');
    const registrySrc = uiSrc('lib/toolkitRegistry.ts');

    assert.match(modalSrc, /\/api\/toolkits\/ppxf\/run/);
    assert.match(modalSrc, /\/api\/toolkits\/ppxf\/status/);
    assert.match(modalSrc, /Analytical Preview \(Rust VarPro-LM\)/);
    assert.match(modalSrc, /data-ppxf-engine-mode/);
    assert.match(modalSrc, /data-ppxf-upload/);
    assert.match(modalSrc, /data-ppxf-clear-custom/);
    assert.match(modalSrc, /data-ppxf-velscale/);
    assert.match(modalSrc, /data-ppxf-gas-scale/);
    assert.match(modalSrc, /data-ppxf-gas-v/);
    assert.match(modalSrc, /data-ppxf-gas-sigma/);
    assert.match(modalSrc, /computeWavelengthTicks\(xMin,\s*xMax/);
    assert.doesNotMatch(modalSrc, /for \(let lam = 4000; lam <= 6500; lam \+= 500\)/);
    assert.match(modalSrc, /new AbortController\(\)/);
    assert.match(modalSrc, /fitRequestGen/);
    assert.match(modalSrc, /cancelInFlightFit\(\)/);
    assert.match(hubSrc, /id:\s*'ppxf-toolkit'/);
    assert.match(hubSrc, /actionKey:\s*'onOpenPpxfToolkit'/);
    assert.match(mainSrc, /createLazyModal\(\s*'ppxfToolkit'/);
    assert.match(mainSrc, /activateToolkitPopout\(/);
    assert.doesNotMatch(mainSrc, /const dlToolkit\s*=/);
    assert.match(registrySrc, /id:\s*'ppxf'[\s\S]*?deepLinkLabId:\s*'ppxf'/);
  });

  it('parses custom ASCII/CSV and JSON spectra and rejects invalid flux_err', () => {
    const rows = Array.from({ length: 40 }, (_, i) => `${3800 + i * 20} ${(1.2e-17).toExponential(3)} ${(3e-19).toExponential(3)}`);
    const parsedCsv = parseCustomPpxfSpectrumText(`# wave flux err\n${rows.join('\n')}`, 'cgs.dat');
    assert.equal(parsedCsv.wavelength_a.length, 40);
    assert.equal(parsedCsv.flux_err?.length, 40);
    assert.ok(Math.abs(parsedCsv.flux[0] - 1.2e-17) < 1e-22);

    const parsedJson = parseCustomPpxfSpectrumText(
      JSON.stringify({
        wavelength_a: Array.from({ length: 36 }, (_, i) => 4000 + i * 15),
        flux: Array.from({ length: 36 }, () => 1.0),
      }),
      'spec.json',
    );
    assert.equal(parsedJson.wavelength_a.length, 36);
    assert.equal(parsedJson.flux_err, undefined);

    assert.throws(
      () =>
        parseCustomPpxfSpectrumText(
          Array.from({ length: 36 }, (_, i) => `${4000 + i * 10} 1.0 0.0`).join('\n'),
        ),
      /strictly positive/,
    );
  });

  it('computes dynamic wavelength ticks for arbitrary spectral windows', () => {
    const nirTicks = computeWavelengthTicks(9000, 14000, 5);
    assert.ok(nirTicks.length >= 3);
    assert.ok(nirTicks.every((t) => t >= 9000 && t <= 14000));

    const uvTicks = computeWavelengthTicks(1200, 1600, 4);
    assert.ok(uvTicks.length >= 3);
    assert.ok(uvTicks.every((t) => t >= 1200 && t <= 1600));
  });

  it('wires 1-click uv install for ppxf env, FITS upload, and CSV export in PpxfToolkitModal', () => {
    const modalSrc = uiSrc('components/PpxfToolkitModal.ts');
    assert.match(modalSrc, /data-ppxf-install/);
    assert.match(modalSrc, /triggerToolkitEnvInstall\(/);
    assert.match(modalSrc, /envGroup:\s*'ppxf'/);
    assert.match(modalSrc, /accept="\.fits,\.fit,/);
    assert.match(modalSrc, /parseUploadedToolkitFile\(/);
    assert.match(modalSrc, /data-dl-csv/);
    assert.match(modalSrc, /exportToolkitCsv\(/);
  });
});
