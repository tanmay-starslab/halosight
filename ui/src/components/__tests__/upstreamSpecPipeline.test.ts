import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  PIPELINE_STEPS,
  UPSTREAM_SPEC_PACKAGES,
  UpstreamSpecPipelineModal,
  buildCombinedPythonScript,
  buildDemoCosSpectrum,
  buildPipelineCsv,
  buildPipelineLatex,
  escapeLatex,
  provenanceLabelForMode,
  type RunStepResponse,
} from '../UpstreamSpecPipelineModal';
import { withDom } from '../../test/domHarness';
import { LABS_HUB_CATALOG } from '../../data/labsHubCatalog';

const src = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

describe('UpstreamSpecPipelineModal (Phase B2) exports, wiring, and UI invariants', () => {
  it('defines all 5 interactive spectroscopy stages and 6 probed upstream packages', () => {
    assert.equal(PIPELINE_STEPS.length, 5);
    assert.deepEqual(
      PIPELINE_STEPS.map((s) => s.id),
      [1, 2, 3, 4, 5],
    );
    assert.deepEqual(UPSTREAM_SPEC_PACKAGES, [
      'trident',
      'linetools',
      'VoigtFit',
      'rbcodes',
      'pyigm',
      'salsa',
      'specutils',
      'astropy',
    ]);
    assert.equal(provenanceLabelForMode('upstream'), 'Native Upstream');
    assert.equal(provenanceLabelForMode('builtin_preview'), 'Built-in Preview');
  });

  it('builds demo COS spectrum and exports CSV, AASTeX LaTeX, and combined Python script', () => {
    const spec = buildDemoCosSpectrum();
    assert.equal(spec.wave_a.length, 220);
    assert.equal(spec.flux.length, 220);
    assert.equal(spec.err.length, 220);
    assert.equal(spec.continuum.length, 220);
    assert.ok(spec.snr_median > 10);

    const mockVoigt: RunStepResponse = {
      step: 'voigt_fit',
      engine_mode: 'builtin_preview',
      engine_package: 'VoigtFit',
      engine_version: null,
      provenance_label: 'Built-in Preview',
      summary: { chi2_red: 1.04, total_log_n: 14.32 },
      plot: {
        x_label: 'Velocity (km/s)',
        x_values: [-50, 0, 50],
        data_flux: [0.98, 0.35, 0.97],
        data_err: [0.03, 0.03, 0.03],
        model_flux: [0.99, 0.36, 0.98],
        continuum: [1, 1, 1],
        residual: [-0.01, -0.01, -0.01],
      },
      components: [
        {
          component_id: 1,
          v_center_kms: -2.4,
          v_center_err_kms: 1.1,
          log_n: 14.32,
          log_n_err: 0.04,
          b_kms: 28.5,
          b_err_kms: 1.8,
          z_comp: 0.22599,
        },
      ],
      python_script: 'import VoigtFit\nprint("fitted")',
      warnings: [],
    };

    const csv = buildPipelineCsv(spec, mockVoigt);
    assert.ok(csv.startsWith('x_value,data_flux,data_err,model_flux,continuum,residual'));
    assert.equal(csv.trim().split('\n').length, 4);

    const latex = buildPipelineLatex(spec, { voigt_fit: mockVoigt });
    assert.ok(latex.includes('\\begin{deluxetable}'));
    assert.ok(latex.includes('Voigt Comp 1'));
    assert.ok(latex.includes('Built-in Preview'));

    const py = buildCombinedPythonScript(spec, { voigt_fit: mockVoigt });
    assert.ok(py.includes('#!/usr/bin/env python3'));
    assert.ok(py.includes('import VoigtFit'));
  });

  it('registers in Labs Hub, CommandPalette, TopHeader, main.ts and respects UI invariants', () => {
    const modalSrc = src('components/UpstreamSpecPipelineModal.ts');
    const mainSrc = src('main.ts');
    const paletteSrc = src('components/CommandPalette.ts');
    const headerSrc = src('components/TopHeader.ts');

    // API routes
    assert.match(modalSrc, /\/api\/upstream-spec\/status/);
    assert.match(modalSrc, /\/api\/upstream-spec\/load-spectrum/);
    assert.match(modalSrc, /\/api\/upstream-spec\/run-step/);

    // Zero middle dots / bullets
    assert.equal(modalSrc.includes('\u00b7'), false);
    assert.equal(modalSrc.includes('\u2022'), false);

    // Single unified data-tooltip only (no title= or data-tip=)
    assert.equal(/\btitle="/.test(modalSrc), false);
    assert.equal(/\bdata-tip="/.test(modalSrc), false);
    assert.match(modalSrc, /data-tooltip="/);

    // Light theme WCAG 2.2 AA rules present
    assert.match(modalSrc, /\[data-theme="light"\]/);

    // Labs Hub catalog registration
    const hubEntry = LABS_HUB_CATALOG.find((e) => e.id === 'upstream-spec-pipeline');
    assert.ok(hubEntry, 'upstream-spec-pipeline missing from LABS_HUB_CATALOG');
    assert.equal(hubEntry.category, 'cgm-spectroscopy');
    assert.equal(hubEntry.actionKey, 'onOpenUpstreamSpecPipeline');

    // Main, CommandPalette, and TopHeader wiring
    assert.match(mainSrc, /createLazyModal\(\s*'upstreamSpecPipeline'/);
    assert.match(mainSrc, /onOpenUpstreamSpecPipeline/);
    assert.match(paletteSrc, /onOpenUpstreamSpecPipeline/);
    assert.match(headerSrc, /onOpenUpstreamSpecPipeline/);
  });

  it('Wave-74D hardening: escapes LaTeX, avoids falsy-zero bugs, caps canvas loops, and aborts requests', () => {
    assert.equal(escapeLatex('O_VI & $100% \\cmd{x}^2~'), 'O\\_VI \\& \\$100\\% \\textbackslash{}cmd\\{x\\}\\textasciicircum{}2\\textasciitilde{}');

    const spec = buildDemoCosSpectrum();
    const aodmRes: RunStepResponse = {
      step: 'aodm',
      engine_mode: 'builtin_preview',
      engine_package: 'rbcodes',
      engine_version: null,
      provenance_label: 'Built-in Preview',
      summary: {
        ion_name: 'O_VI & %bad\\cmd',
        v_centroid_kms: 0,
        log_n_aodm: 14.0,
        log_n_aodm_err: 0.1,
        v_90_kms: 45.0,
      },
      plot: {
        x_label: 'Velocity (km/s)',
        x_values: [-50, 0, 50],
        data_flux: [1, 0.5, 1],
        data_err: [0.02, 0.02, 0.02],
        model_flux: [1, 0.5, 1],
        continuum: [1, 1, 1],
        residual: [0, 0, 0],
      },
      python_script: '# ok',
      warnings: [],
    };
    const latex = buildPipelineLatex(spec, { aodm: aodmRes });
    assert.ok(latex.includes('O\\_VI \\& \\%bad\\textbackslash{}cmd'));

    const modalSrc = src('components/UpstreamSpecPipelineModal.ts');
    assert.match(modalSrc, /parseFiniteOr\(/);
    assert.match(modalSrc, /usp-trident-logn/);
    assert.match(modalSrc, /usp-trident-b/);
    assert.doesNotMatch(modalSrc, /Math\.min\(\.\.\./);
    assert.doesNotMatch(modalSrc, /Math\.max\(\.\.\./);
    assert.match(modalSrc, /new AbortController\(\)/);
    assert.match(modalSrc, /abortPendingRequests\(\)/);
    assert.match(modalSrc, /this\.escapeAttr\(tip\)/);
  });

  it('mounts in happy-dom, renders salsa/specutils chips, and selects salsa_absorbers in Stage 4', async () => {
    await withDom(async () => {
      const origFetch = globalThis.fetch;
      globalThis.fetch = (async () =>
        new Response(
          JSON.stringify({
            packages: {},
            core_runtime: { python_version: '3.12', numpy_version: '2.0', scipy_version: '1.14', h5py_version: '3.12' },
            native_packages_count: 0,
            total_packages_count: 8,
            any_upstream_available: false,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )) as typeof fetch;

      try {
        const modal = new UpstreamSpecPipelineModal();
        modal.open();
        assert.equal(modal.isOpen(), true);
        assert.ok(modal.el.textContent?.includes('salsa'), 'salsa package chip must render');
        assert.ok(modal.el.textContent?.includes('specutils'), 'specutils package chip must render');

        const stage4Btn = modal.el.querySelector<HTMLButtonElement>('[data-stage="4"]');
        assert.ok(stage4Btn, 'stage 4 tab must exist');
        stage4Btn.click();

        const fitSel = modal.el.querySelector<HTMLSelectElement>('#usp-fit-method');
        assert.ok(
          fitSel && Array.from(fitSel.options).some((o) => o.value === 'salsa_absorbers'),
          'salsa_absorbers option must exist in #usp-fit-method',
        );
        fitSel.value = 'salsa_absorbers';
        fitSel.dispatchEvent(new Event('change'));
        assert.equal(fitSel.value, 'salsa_absorbers');

        modal.destroy();
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });
});
