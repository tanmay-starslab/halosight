import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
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
import { LABS_HUB_CATALOG } from '../../data/labsHubCatalog';
import { withDom } from '../../test/domHarness';

const src = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

function flushAsync(): Promise<void> {
  return new Promise((r) => setTimeout(r, 0));
}

describe('UpstreamSpecPipelineModal (Phase B2) exports, wiring, and UI invariants', () => {
  it('defines all 5 interactive spectroscopy stages and 8 probed upstream packages', () => {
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
    assert.ok(csv.startsWith('# Computed example, not observed\nvelocity_kms,data_flux,data_err,model_flux,continuum,residual'));
    assert.equal(csv.trim().split('\n').length, 5);

    const contRes: RunStepResponse = {
      step: 'continuum_fit',
      engine_mode: 'builtin_preview',
      engine_package: 'rbcodes',
      engine_version: null,
      provenance_label: 'Built-in Preview',
      summary: { basis: 'legendre', poly_order: 3, continuum_rms: 0.02, chi2_red: 1.0 },
      plot: {
        x_label: 'Wavelength (Angstrom)',
        x_values: [1260.0, 1261.0],
        data_flux: [1.0, 0.9],
        data_err: [0.02, 0.02],
        model_flux: [1.0, 1.0],
        continuum: [1.0, 1.0],
        residual: [0.0, -0.1],
      },
      python_script: 'print("cont", wave_a.size)',
      warnings: [],
    };
    assert.ok(buildPipelineCsv(spec, contRes).includes('\nwave_a,data_flux,data_err,model_flux,continuum,residual'));

    const lineIdRes: RunStepResponse = {
      step: 'line_id',
      engine_mode: 'upstream',
      engine_package: 'linetools',
      engine_version: '0.3.2',
      provenance_label: 'Native Upstream',
      summary: { z_abs: 0.226, linelist: 'ISM', n_covered_transitions: 2, n_detected: 1, snr_threshold: 3 },
      identified_lines: [
        {
          ion: 'O VI',
          transition: 'O VI 1031.93',
          rest_wave_a: 1031.93,
          obs_wave_a: 1265.14,
          f_osc: 0.13254,
          gamma_s_inv: 4.149e8,
          delta_v_kms: -2.0,
          peak_depth: 0.72,
          snr_peak: 22.5,
          ew_est_ma: 285.0,
          detected: true,
        },
      ],
      plot: contRes.plot,
      python_script: 'print("line_id")',
      warnings: [],
    };
    const tridentRes: RunStepResponse = {
      step: 'trident_ray',
      engine_mode: 'upstream',
      engine_package: 'trident',
      engine_version: '1.3.0',
      provenance_label: 'Native Upstream',
      summary: { ion_name: 'O VI', n_ray_cells: 42, ew_synth_ma: 190.4 },
      plot: mockVoigt.plot,
      python_script: 'print("trident")',
      warnings: [],
    };
    const salsaRes: RunStepResponse = {
      step: 'salsa_absorbers',
      engine_mode: 'upstream',
      engine_package: 'astro-salsa',
      engine_version: '0.5.0',
      provenance_label: 'Native Upstream',
      summary: { ion_name: 'H I', n_absorbers: 1, velocity_res_kms: 10 },
      absorbers: [
        {
          ion: 'H I',
          wave_a: 1215.67,
          redshift: 0.226,
          log_n: 15.1,
          delta_v_kms: -4.2,
          vel_dispersion_kms: 24.0,
          interval_start: 10,
          interval_end: 25,
        },
      ],
      plot: {
        ...mockVoigt.plot,
        x_label: 'Ray Distance (kpc)',
      },
      python_script: 'print("salsa")',
      warnings: [],
    };
    const ewRes: RunStepResponse = {
      step: 'ew_limit',
      engine_mode: 'builtin_preview',
      engine_package: 'numpy',
      engine_version: null,
      provenance_label: 'Built-in Preview',
      summary: {
        ion_name: 'N V 1238.82',
        ew_rest_ma: 12.0,
        ew_rest_err_ma: 8.5,
        is_detection_3sigma: false,
        log_n_linear_cog: null,
        log_n_3sigma_upper: 13.42,
      },
      plot: mockVoigt.plot,
      python_script: 'print("ew")',
      warnings: [],
    };
    assert.ok(buildPipelineCsv(spec, salsaRes).startsWith('ray_distance_kpc,data_flux,data_err,model_flux,continuum,residual'));

    const latex = buildPipelineLatex(spec, {
      voigt_fit: mockVoigt,
      line_id: lineIdRes,
      trident_ray: tridentRes,
      salsa_absorbers: salsaRes,
      ew_limit: ewRes,
    });
    assert.ok(latex.includes('\\begin{deluxetable}'));
    assert.ok(latex.includes('Voigt Comp 1'));
    assert.ok(latex.includes('Line ID (O VI 1031.93)'));
    assert.ok(latex.includes('Trident Ray (O VI)'));
    assert.ok(latex.includes('SALSA (H I)'));
    assert.ok(latex.includes('EW Limit (N V 1238.82)'));
    assert.ok(latex.includes('Built-in Preview'));

    const py = buildCombinedPythonScript(spec, { voigt_fit: mockVoigt, continuum_fit: contRes });
    assert.ok(py.includes('#!/usr/bin/env python3'));
    assert.ok(py.includes('import VoigtFit'));
    assert.ok(py.includes('wave_a, raw_flux, err, continuum = load_spectrum_arrays()'));
    assert.ok(py.includes('flux = norm_flux'));

    // Verify the combined Python script parses cleanly and defines wave_a, flux, err, continuum at runtime
    const pyCheck = `
import ast, types, sys
src = sys.stdin.read()
tree = ast.parse(src)
assigned = set()
for n in ast.walk(tree):
    if isinstance(n, ast.Assign):
        for t in n.targets:
            if isinstance(t, ast.Name):
                assigned.add(t.id)
            elif isinstance(t, (ast.Tuple, ast.List)):
                for elt in t.elts:
                    if isinstance(elt, ast.Name):
                        assigned.add(elt.id)
for req in ("wave_a", "flux", "err", "continuum"):
    assert req in assigned, f"missing top-level assignment for {req}"
# Provide minimal numpy fallback when running in a bare Node CI container without numpy
try:
    import numpy  # noqa: F401
except ImportError:
    np_stub = types.ModuleType("numpy")
    class _Arr(list):
        @property
        def size(self): return len(self)
        def copy(self): return _Arr(self)
        def __truediv__(self, other): return _Arr([a / b for a, b in zip(self, other)])
    np_stub.array = lambda xs, dtype=None: _Arr(xs)
    np_stub.maximum = lambda xs, v: _Arr([max(x, v) for x in xs])
    sys.modules["numpy"] = np_stub
# Execute with a stub VoigtFit module to verify zero NameError
stub = types.ModuleType("VoigtFit")
class _DS:
    def __init__(self, z): pass
    def add_data(self, w, f, **kw):
        assert len(w) == 220 and len(f) == 220
    def add_line(self, *a): pass
    def prepare_dataset(self, **kw): pass
    def fit(self): return ([], 1.0)
    def print_total(self): pass
stub.DataSet = _DS
sys.modules["VoigtFit"] = stub
exec(compile(tree, "upstream_spec_pipeline.py", "exec"), {})
`;
    execFileSync('python3', ['-c', pyCheck], { input: py, encoding: 'utf8' });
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

    // Main, CommandPalette, and TopHeader (Labs Hub) wiring
    assert.match(mainSrc, /createLazyModal\(\s*'upstreamSpecPipeline'/);
    assert.match(mainSrc, /onOpenUpstreamSpecPipeline/);
    assert.match(paletteSrc, /onOpenUpstreamSpecPipeline/);
    assert.match(headerSrc, /onOpenLabsHub/);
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
    assert.match(modalSrc, /@media\s*\(max-width:\s*860px\)/);
  });

  it('exercises UpstreamSpecPipelineModal DOM lifecycle, 8 packages, salsa_absorbers/trident_ray inputs, specutils provenance, cgm env install, stage sync, canvas, and WCAG keyboard navigation', async () => {
    await withDom(async ({ window, document }) => {
      const g = globalThis as unknown as { fetch: typeof fetch };
      const origFetch = g.fetch;
      const calls: Array<{ url: string; method: string; body?: Record<string, unknown> }> = [];
      let statusNativeCount = 0;

      const makeStatusPayload = (nativeCount: number) => {
        const pkgs: Record<string, unknown> = {};
        for (const name of UPSTREAM_SPEC_PACKAGES) {
          const installed = nativeCount > 0;
          pkgs[name] = {
            name,
            import_name: name,
            installed,
            version: installed ? '1.0.0' : null,
            role: `${name} role`,
            pip_install: `pip install ${name}`,
            env_group: name === 'astropy' ? null : 'cgm',
          };
        }
        return {
          packages: pkgs,
          core_runtime: { python_version: '3.12.0', numpy_version: '2.0.0', scipy_version: '1.14.0', h5py_version: '3.11.0' },
          native_packages_count: nativeCount,
          total_packages_count: 8,
          any_upstream_available: nativeCount > 0,
          supported_steps: ['continuum_fit', 'line_id', 'aodm', 'voigt_fit', 'trident_ray', 'salsa_absorbers', 'ew_limit'],
        };
      };

      const demo = buildDemoCosSpectrum();

      g.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? 'GET';
        const parsedBody =
          typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : undefined;
        calls.push({ url, method, body: parsedBody });

        if (url.includes('/api/upstream-spec/status')) {
          return new Response(JSON.stringify(makeStatusPayload(statusNativeCount)), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url.endsWith('/api/envs')) {
          return new Response(
            JSON.stringify({
              groups: [{ id: 'cgm', state: statusNativeCount > 0 ? 'ready' : 'absent', description: 'CGM', bundled_lock: 'abc', installed_lock: null, size_bytes: null, download_estimate_bytes: 0, locked_packages: 10, packages: [], changes: [], selftest: null, op: null }],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.endsWith('/api/envs/cgm/install')) {
          statusNativeCount = 8;
          return new Response(JSON.stringify({ op_id: 'op-cgm-1' }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url.endsWith('/api/envs/ops/op-cgm-1/events')) {
          const ndjson = `${JSON.stringify({ t: 'phase', phase: 'install', step: 1, of: 1 })}\n${JSON.stringify({ t: 'done', ok: true, cancelled: false, error: null })}\n`;
          return new Response(ndjson, { status: 200, headers: { 'Content-Type': 'application/x-ndjson' } });
        }
        if (url.endsWith('/api/upstream-spec/load-spectrum')) {
          return new Response(
            JSON.stringify({
              ...demo,
              engine_mode: 'upstream',
              engine_package: 'specutils',
              engine_version: '1.16.0',
              provenance_label: 'Native Upstream',
              env_group: 'cgm',
              metadata: {
                ...demo.metadata,
                filename: 'hst_cos_x1d.fits',
                format: 'fits',
                rebinned: true,
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.endsWith('/api/upstream-spec/run-step')) {
          const step = String(parsedBody?.step ?? 'continuum_fit');
          if (step === 'continuum_fit') {
            return new Response(
              JSON.stringify({
                step: 'continuum_fit',
                engine_mode: 'builtin_preview',
                engine_package: 'rbcodes',
                engine_version: null,
                provenance_label: 'Built-in Preview',
                continuum: demo.continuum,
                summary: { basis: 'legendre', poly_order: 3, continuum_rms: 0.015 },
                plot: {
                  x_label: 'Wavelength (Angstrom)',
                  x_values: [1260.0, 1265.0, 1270.0],
                  data_flux: [1.0, Number.NaN, 0.95],
                  data_err: [0.02, 0.02, 0.02],
                  model_flux: [1.0, 1.0, 1.0],
                  continuum: [1.0, 1.0, 1.0],
                  residual: [0.0, Number.NaN, -0.05],
                },
                python_script: 'print("cont")',
                warnings: [],
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            );
          }
          if (step === 'line_id') {
            return new Response(
              JSON.stringify({
                step: 'line_id',
                engine_mode: 'upstream',
                engine_package: 'linetools',
                engine_version: '0.3.2',
                provenance_label: 'Native Upstream',
                identified_lines: [
                  {
                    ion: 'C IV',
                    transition: 'C IV 1548.20',
                    rest_wave_a: 1548.2041,
                    obs_wave_a: 1898.1,
                    f_osc: 0.1899,
                    gamma_s_inv: 2.643e8,
                    delta_v_kms: 1.5,
                    peak_depth: 0.65,
                    snr_peak: 18.2,
                    ew_est_ma: 210.0,
                    detected: true,
                  },
                ],
                summary: { linelist: parsedBody?.linelist ?? 'ISM', n_detected: 1 },
                plot: {
                  x_label: 'Wavelength (Angstrom)',
                  x_values: [1260.0, 1265.0],
                  data_flux: [1.0, 0.4],
                  data_err: [0.02, 0.02],
                  model_flux: [1.0, 1.0],
                  continuum: [1.0, 1.0],
                  residual: [0.0, -0.6],
                },
                python_script: 'print("line_id")',
                warnings: [],
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            );
          }
          return new Response(
            JSON.stringify({
              step,
              engine_mode: 'upstream',
              engine_package: step === 'salsa_absorbers' ? 'astro-salsa' : 'trident',
              engine_version: '1.0.0',
              provenance_label: 'Native Upstream',
              summary: { ion_name: parsedBody?.ion_name ?? 'O VI', n_absorbers: 1 },
              plot: {
                x_label: step === 'salsa_absorbers' ? 'Ray Distance (kpc)' : 'Velocity (km/s)',
                x_values: [-40.0, 0.0, 40.0],
                data_flux: [1.0, 0.3, 1.0],
                data_err: [0.02, 0.02, 0.02],
                model_flux: [1.0, 0.31, 1.0],
                continuum: [1.0, 1.0, 1.0],
                residual: [0.0, -0.01, 0.0],
              },
              python_script: `print("${step}")`,
              warnings: [],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }

        return new Response(JSON.stringify({ error: `unexpected ${url}` }), { status: 404 });
      }) as unknown as typeof fetch;

      // Track canvas draw calls to ensure Y-ticks, legend, and finite-only lineTo
      const canvasOps: Array<{ op: string; args: unknown[] }> = [];
      const origGetContext = window.HTMLCanvasElement.prototype.getContext as unknown as (
        this: unknown,
        kind: string,
      ) => Record<string, unknown> | null;
      window.HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, kind: string) {
        const baseCtx = origGetContext.call(this, kind);
        if (!baseCtx) return null;
        return new Proxy(baseCtx, {
          get(target, prop) {
            const val = target[prop as string];
            if (typeof val === 'function') {
              return (...args: unknown[]) => {
                canvasOps.push({ op: String(prop), args });
                return (val as (...a: unknown[]) => unknown).apply(target, args);
              };
            }
            return val;
          },
        });
      } as unknown as typeof window.HTMLCanvasElement.prototype.getContext;

      const modal = new UpstreamSpecPipelineModal();
      try {
        assert.equal(modal.el.getAttribute('aria-hidden'), 'true');
        modal.open();
        await flushAsync();
        await flushAsync();
        assert.equal(modal.isOpen(), true);
        assert.equal(modal.el.getAttribute('aria-hidden'), 'false');

        // 1. All 8 package chips rendered in #usp-sidebar
        const pkgChips = modal.el.querySelectorAll('#usp-sidebar .usp-pkg-chip');
        assert.equal(pkgChips.length, 8);
        for (const pkg of UPSTREAM_SPEC_PACKAGES) {
          assert.ok(modal.el.querySelector('#usp-sidebar')?.textContent?.includes(pkg), `missing chip for ${pkg}`);
        }

        // 2. 1-click cgm env install triggers /api/envs/cgm/install + ?refresh=true re-probe
        const installBtn = modal.el.querySelector<HTMLButtonElement>('#usp-install-cgm-env');
        assert.ok(installBtn);
        installBtn.click();
        await flushAsync();
        await flushAsync();
        await flushAsync();
        assert.ok(calls.some((c) => c.url.endsWith('/api/envs/cgm/install')));
        assert.ok(calls.some((c) => c.url.includes('/api/upstream-spec/status?refresh=true')));
        assert.match(modal.el.querySelector('#usp-provenance-badge')?.textContent ?? '', /Upstream Ready \(8\/8\)/);

        // 3. Load real spectrum preserves specutils Native Upstream provenance badge
        const pathIn = modal.el.querySelector<HTMLInputElement>('#usp-path-input')!;
        pathIn.value = '/data/hst_cos_x1d.fits';
        pathIn.dispatchEvent(new Event('input', { bubbles: true }));
        modal.el.querySelector<HTMLButtonElement>('#usp-load-btn')!.click();
        await flushAsync();
        await flushAsync();
        assert.equal(modal.el.querySelector('#usp-provenance-badge')?.textContent, 'Native Upstream (specutils)');
        assert.ok(modal.el.querySelector('#usp-provenance-badge')?.classList.contains('mode-upstream'));

        // Editing #usp-path-input without clicking Load Spectrum must NOT leak into source_path
        pathIn.value = '/data/unconfirmed_other.fits';
        pathIn.dispatchEvent(new Event('input', { bubbles: true }));

        // 4. Roving tabindex + ArrowRight navigation on #usp-stepper tabs
        const tabs = Array.from(modal.el.querySelectorAll<HTMLButtonElement>('#usp-stepper [role="tab"]'));
        assert.equal(tabs.length, 5);
        assert.equal(tabs[0].getAttribute('tabindex'), '0');
        assert.equal(tabs[1].getAttribute('tabindex'), '-1');
        tabs[0].focus();
        tabs[0].dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }) as unknown as Event,
        );
        assert.equal(tabs[1].getAttribute('aria-selected'), 'true');
        assert.equal(tabs[1].getAttribute('tabindex'), '0');
        assert.equal(tabs[0].getAttribute('tabindex'), '-1');

        // 5. Run Stage 2 continuum fit and verify focus retention on #usp-run-cont across busy toggle + canvas ticks/legend + finite lineTo
        const runCont = modal.el.querySelector<HTMLButtonElement>('#usp-run-cont')!;
        runCont.focus();
        runCont.click();
        await flushAsync();
        await flushAsync();
        assert.strictEqual(document.activeElement, runCont, 'focus must stay on #usp-run-cont after busy toggle');

        const lineToCalls = canvasOps.filter((c) => c.op === 'lineTo');
        assert.ok(lineToCalls.length > 0);
        for (const call of lineToCalls) {
          assert.equal(Number.isFinite(Number(call.args[0])), true);
          assert.equal(Number.isFinite(Number(call.args[1])), true);
        }
        const texts = canvasOps.filter((c) => c.op === 'fillText').map((c) => String(c.args[0]));
        assert.ok(texts.includes('Data') && texts.includes('Model') && texts.includes('Residual'), 'canvas legend missing');
        assert.ok(texts.some((t) => /^-?\d+\.\d{2}$/.test(t)), 'canvas Y-axis numeric ticks missing');

        // 6. Stage 3 linelist + keyboard Enter activation on identified-line <tr>
        tabs[2].click();
        const llSelect = modal.el.querySelector<HTMLSelectElement>('#usp-linelist')!;
        llSelect.value = 'HI';
        llSelect.dispatchEvent(new Event('change', { bubbles: true }));
        modal.el.querySelector<HTMLButtonElement>('#usp-run-lineid')!.click();
        await flushAsync();
        await flushAsync();
        const lineIdCall = calls.filter((c) => c.url.endsWith('/api/upstream-spec/run-step')).pop()!;
        assert.equal(lineIdCall.body?.linelist, 'HI');
        assert.equal(lineIdCall.body?.source_path, '/data/hst_cos_x1d.fits', 'stale input edit must not overwrite loadedSourcePath');

        const lineRow = modal.el.querySelector<HTMLTableRowElement>('#usp-table-container tbody tr[data-line-idx="0"]')!;
        assert.equal(lineRow.getAttribute('tabindex'), '0');
        lineRow.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }) as unknown as Event,
        );
        assert.equal(tabs[3].getAttribute('aria-selected'), 'true', 'Enter on Step 3 row should advance to Step 4');
        assert.equal(modal.el.querySelector<HTMLInputElement>('#usp-ion')?.value, 'C IV 1548.20');

        // 7. Stage 4 method change preserves focus on #usp-fit-method and exposes trident_ray + salsa_absorbers sim inputs
        const fitSelect = modal.el.querySelector<HTMLSelectElement>('#usp-fit-method')!;
        fitSelect.focus();
        fitSelect.value = 'trident_ray';
        fitSelect.dispatchEvent(new Event('change', { bubbles: true }));
        assert.strictEqual(document.activeElement, fitSelect, 'changing #usp-fit-method must preserve focus');

        const snapIn = modal.el.querySelector<HTMLInputElement>('#usp-snapshot-path')!;
        snapIn.value = '/data/dd0030';
        snapIn.dispatchEvent(new Event('input', { bubbles: true }));
        const startIn = modal.el.querySelector<HTMLInputElement>('#usp-ray-start')!;
        startIn.value = '0.2, 0.3, 0.4';
        startIn.dispatchEvent(new Event('change', { bubbles: true }));
        modal.el.querySelector<HTMLButtonElement>('#usp-run-fit')!.click();
        await flushAsync();
        await flushAsync();
        const triCall = calls.filter((c) => c.url.endsWith('/api/upstream-spec/run-step')).pop()!;
        assert.equal(triCall.body?.step, 'trident_ray');
        assert.equal(triCall.body?.snapshot_path, '/data/dd0030');
        assert.deepEqual(triCall.body?.ray_start, [0.2, 0.3, 0.4]);

        fitSelect.value = 'salsa_absorbers';
        fitSelect.dispatchEvent(new Event('change', { bubbles: true }));
        const rayIn = modal.el.querySelector<HTMLInputElement>('#usp-ray-path')!;
        rayIn.value = '/data/ray0.h5';
        rayIn.dispatchEvent(new Event('input', { bubbles: true }));
        const vresIn = modal.el.querySelector<HTMLInputElement>('#usp-salsa-vres')!;
        vresIn.value = '14';
        vresIn.dispatchEvent(new Event('change', { bubbles: true }));
        const minLogNIn = modal.el.querySelector<HTMLInputElement>('#usp-salsa-min-logn')!;
        minLogNIn.value = '13.5';
        minLogNIn.dispatchEvent(new Event('change', { bubbles: true }));
        const fracIn = modal.el.querySelector<HTMLInputElement>('#usp-salsa-frac')!;
        fracIn.value = '0.9';
        fracIn.dispatchEvent(new Event('change', { bubbles: true }));
        modal.el.querySelector<HTMLButtonElement>('#usp-run-fit')!.click();
        await flushAsync();
        await flushAsync();
        const salsaCall = calls.filter((c) => c.url.endsWith('/api/upstream-spec/run-step')).pop()!;
        assert.equal(salsaCall.body?.step, 'salsa_absorbers');
        assert.equal(salsaCall.body?.ray_path, '/data/ray0.h5');
        assert.equal(salsaCall.body?.velocity_res_kms, 14);
        assert.equal(salsaCall.body?.absorber_min_log_n, 13.5);
        assert.equal(salsaCall.body?.salsa_frac, 0.9);

        // 8. Switching back to Stage 2 synchronizes badge and metrics with Stage 2 instead of Stage 4
        tabs[1].click();
        assert.equal(modal.el.querySelector('#usp-provenance-badge')?.textContent, 'Built-in Preview (rbcodes)');
        assert.ok(modal.el.querySelector('#usp-metrics')?.textContent?.includes('continuum rms'));

        modal.close();
        assert.equal(modal.isOpen(), false);
        assert.equal(modal.el.getAttribute('aria-hidden'), 'true');
      } finally {
        modal.destroy();
        g.fetch = origFetch;
      }
    });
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
