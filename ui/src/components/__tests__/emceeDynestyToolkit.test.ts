import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  EmceeDynestyToolkitModal,
  PRESET_DEFAULTS,
  fmtFinite,
  fmtSigned,
  normalizePresetId,
  type EmceeDynestyPresetId,
} from '../EmceeDynestyToolkitModal';
import { LABS_HUB_CATALOG } from '../LabsHubModal';
import {
  EXTENDED_TOOLKIT_SPECS,
  FLAGSHIP_TOOLKIT_SPECS,
  generateCanonicalDeckPreview,
} from '../../lib/toolkitRegistry';
import { withDom } from '../../test/domHarness';

const src = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

function makeMockNativeResponse() {
  return {
    preset_id: 'exoplanet_rv',
    preset_label: 'Exoplanet Radial Velocity (Keplerian)',
    model: 'exoplanet_rv',
    x_label: 'Time (days)',
    y_label: 'Radial Velocity (m/s)',
    null_model_label: 'Constant Systemic RV (No Planet)',
    n_walkers: 24,
    n_steps: 360,
    n_live: 60,
    dynamic_nested: true,
    summary: {
      mcmc_acceptance_fraction: 0.44,
      mcmc_max_r_hat: 1.005,
      mcmc_mean_tau_int: 18.2,
      mcmc_min_ess: 320,
      mcmc_total_samples: 6048,
      mcmc_converged: true,
      nested_log_z: -81.25,
      nested_log_z_err: 0.31,
      nested_information_h: 9.4,
      nested_iterations: 420,
      nested_ess: 190,
      null_log_z: -120.5,
      delta_log_z: 39.25,
      bayes_factor_interpretation: 'Decisive evidence for model',
      reduced_chi2: 1.04,
      bic_model: 31.2,
      bic_null: 112.0,
      delta_bic: 80.8,
    },
    parameters: [
      {
        name: 'k_amp',
        symbol: 'K',
        unit: 'm/s',
        prior_min: 10,
        prior_max: 140,
        truth: 56.5,
        mcmc_median: 56.1,
        mcmc_err_minus: 2.1,
        mcmc_err_plus: 2.2,
        mcmc_map: 56.3,
        nested_median: 56.2,
        nested_err_minus: 2.0,
        nested_err_plus: 2.1,
        r_hat: 1.004,
        tau_int: 18.0,
        ess: 340,
        hist_centers: [50, 56, 62],
        mcmc_density: [0.2, 1.0, 0.2],
        nested_density: [0.2, 1.0, 0.2],
      },
    ],
    corner_pairs: [],
    data: [
      { x: 1, y_obs: 10, y_err: 2, y_true: 10 },
      { x: 2, y_obs: 20, y_err: 2, y_true: 20 },
    ],
    predictive: [
      { x: 1, y_median: 10, y_lo68: 9, y_hi68: 11, y_lo95: 8, y_hi95: 12, y_null: 0 },
      { x: 2, y_median: 20, y_lo68: 19, y_hi68: 21, y_lo95: 18, y_hi95: 22, y_null: 0 },
    ],
    trace: { steps: [0, 10], walkers: [[[55, 56]]], burn_in_step: 3 },
    nested_trace: [
      { neg_ln_x: 0.1, log_l: -90, log_z: -95, weight: 0.1 },
      { neg_ln_x: 2.0, log_l: -75, log_z: -81.25, weight: 0.9 },
    ],
    python_script: '# Native Rust synthetic script\nimport emcee\nimport dynesty\n',
    bibtex: '@ARTICLE{ForemanMackey2013}',
  };
}

async function flushMicrotasks(turns = 6): Promise<void> {
  for (let i = 0; i < turns; i++) {
    await new Promise((r) => setTimeout(r, 0));
  }
}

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

  it('emits valid dynesty.DynamicNestedSampler API in toolkitRegistry canonical deck preview', () => {
    const spec = [...FLAGSHIP_TOOLKIT_SPECS, ...EXTENDED_TOOLKIT_SPECS].find(
      (t) => t.id === 'emcee-dynesty',
    );
    assert.ok(spec, 'emcee-dynesty spec missing from toolkitRegistry');
    const snippet = generateCanonicalDeckPreview(spec, {
      objectName: '51 Peg b',
      scale: 'Exoplanet',
      redshift: 0.0,
    });
    assert.ok(
      !snippet.includes('DynamicNestedSampler(log_likelihood, prior_transform, ndim=3, nlive='),
      'DynamicNestedSampler.__init__ must not receive nlive=',
    );
    assert.ok(
      snippet.includes('dynesty.DynamicNestedSampler(log_likelihood, prior_transform, ndim=3)'),
      'Expected valid DynamicNestedSampler constructor',
    );
    assert.ok(
      snippet.includes('dsampler.run_nested(nlive_init=60, dlogz_init=0.10, print_progress=False)'),
      'Expected nlive_init=60 passed to run_nested',
    );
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

  it('says so when the chains have not converged, and says nothing when they have', async () => {
    await withDom(async () => {
      const origFetch = globalThis.fetch;
      try {
        for (const converged of [false, true]) {
          const res = makeMockNativeResponse();
          res.summary.mcmc_converged = converged;
          res.summary.mcmc_max_r_hat = converged ? 1.02 : 2.73;
          globalThis.fetch = (async (input: RequestInfo | URL) =>
            String(input).includes('/emcee-dynesty/run')
              ? new Response(JSON.stringify(res), { status: 200 })
              : new Response('{}', { status: 503 })) as typeof fetch;
          const modal = new EmceeDynestyToolkitModal();
          modal.open();
          await new Promise((r) => setTimeout(r, 60));
          const text = document.querySelector('[data-role="param-table"]')!.textContent!;
          const rHat = document.querySelector('[data-kpi="rHat"]')!.textContent!;
          assert.equal(/have not converged \(R-hat 2\.73/.test(text), !converged);
          assert.equal(rHat, converged ? '1.020' : '2.730 not converged');
          modal.destroy();
        }
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });

  it('wires upload, upstream results, exports, Clear File/Rust reversion, and destroy abort in DOM', async () => {
    await withDom(async () => {
      const origFetch = globalThis.fetch;
      const origCreateObjectURL = URL.createObjectURL;
      const origRevokeObjectURL = URL.revokeObjectURL;

      const downloadedBlobs: Array<{ blob: Blob }> = [];
      let hangUpstream = false;
      let upstreamAbortSignal: AbortSignal | null = null;

      URL.createObjectURL = ((blob: Blob) => {
        downloadedBlobs.push({ blob });
        return 'blob:mock-download';
      }) as typeof URL.createObjectURL;
      URL.revokeObjectURL = (() => {}) as typeof URL.revokeObjectURL;

      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/api/toolkits/emcee-dynesty/status')) {
          return new Response(
            JSON.stringify({
              toolkit: 'emcee-dynesty',
              native_engine: 'Native Rust',
              native_available: true,
              external_engine: 'emcee / dynesty (Python)',
              emcee_available: true,
              dynesty_available: true,
              external_available: true,
              emcee_version: '3.1.6',
              dynesty_version: '3.2.0',
              export_format: 'run_emcee_dynesty.py',
              mode: 'dual_engine_ready',
              message: 'Managed cgm env detected.',
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.includes('/api/envs')) {
          return new Response(
            JSON.stringify({
              uv_available: true,
              groups: [{ id: 'cgm', state: 'ready', download_estimate_bytes: 0 }],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.includes('/api/toolkits/emcee-dynesty/run')) {
          return new Response(JSON.stringify(makeMockNativeResponse()), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url.includes('/api/mcmc-sim/inspect-upload')) {
          return new Response(
            JSON.stringify({
              filename: 'user_rv.csv',
              format: 'csv',
              byte_size: 128,
              columns: ['phase', 'rv', 'rv_err'],
              row_count: 4,
              preview_rows: [
                { phase: '0.1', rv: '12.5', rv_err: '1.0' },
                { phase: '0.3', rv: '44.0', rv_err: '1.2' },
                { phase: '0.6', rv: '-38.0', rv_err: '1.1' },
                { phase: '0.9', rv: '-11.0', rv_err: '1.0' },
              ],
              warnings: [],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.includes('/api/mcmc-sim/upstream-run')) {
          upstreamAbortSignal = init?.signal ?? null;
          if (hangUpstream) {
            return new Promise<Response>((_resolve, reject) => {
              init?.signal?.addEventListener('abort', () => {
                const err = new Error('Aborted');
                err.name = 'AbortError';
                reject(err);
              });
            });
          }
          return new Response(
            JSON.stringify({
              engine_mode: 'upstream',
              upstream_available: true,
              env_group: 'cgm',
              packages: [
                { name: 'emcee', installed: true, version: '3.1.6' },
                { name: 'dynesty', installed: true, version: '3.2.0' },
              ],
              warnings: [],
              result: {
                data_source: 'uploaded:user_rv.csv',
                columns_used: ['phase', 'rv', 'rv_err'],
                n_points: 4,
                model: 'linear_y_eq_mx_plus_b',
                param_names: ['slope_m', 'intercept_b'],
                param_symbols: ['m', 'b'],
                param_units: ['', ''],
                reduced_chi2: 1.23,
                data: [
                  { x: 0.1, y_obs: 12.5, y_err: 1.0 },
                  { x: 0.9, y_obs: -11.0, y_err: 1.0 },
                ],
                predictive: [
                  { x: 0.1, y_median: 12.0 },
                  { x: 0.9, y_median: -10.5 },
                ],
                emcee: {
                  version: '3.1.6',
                  n_walkers: 24,
                  n_steps: 200,
                  stretch_a: 2.0,
                  mean_acceptance_fraction: 0.512,
                  quantiles: { slope_m: [1.9, 2.01, 2.12], intercept_b: [0.85, 0.98, 1.11] },
                  n_samples: 3360,
                },
                dynesty: {
                  version: '3.2.0',
                  n_live: 60,
                  dynamic_nested: true,
                  logz: -14.75,
                  logzerr: 0.18,
                  n_iter: 120,
                  quantiles: { slope_m: [1.91, 2.0, 2.11], intercept_b: [0.86, 0.99, 1.1] },
                },
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response('{}', { status: 404 });
      }) as typeof fetch;

      const modal = new EmceeDynestyToolkitModal();
      try {
        modal.open();
        await flushMicrotasks();

        const pill = modal.el.querySelector<HTMLElement>('[data-role="bridge-pill"]');
        const rtBadge = modal.el.querySelector<HTMLElement>('[data-rt-badge]');
        const kpiLogZ = modal.el.querySelector<HTMLElement>('[data-kpi="logZ"]');
        const kpiAccept = modal.el.querySelector<HTMLElement>('[data-kpi="acceptance"]');
        const kpiChi2 = modal.el.querySelector<HTMLElement>('[data-kpi="chi2"]');
        const tableWrap = modal.el.querySelector<HTMLElement>('[data-role="param-table"]');
        const scriptPreview = modal.el.querySelector<HTMLElement>('[data-role="script-preview"]');

        assert.match(pill?.textContent ?? '', /^Analytical Preview/);
        assert.doesNotMatch(pill?.textContent ?? '', /Upstream/);
        assert.match(kpiLogZ?.textContent ?? '', /-81\.25/);

        // 1. Upload user CSV -> updates script preview & evidence banner
        const fileInput = modal.el.querySelector<HTMLInputElement>('[data-rt-file]')!;
        const csvFile = new File(
          ['phase,rv,rv_err\n0.1,12.5,1.0\n0.3,44.0,1.2\n0.6,-38.0,1.1\n0.9,-11.0,1.0\n'],
          'user_rv.csv',
          { type: 'text/csv' },
        );
        Object.defineProperty(fileInput, 'files', { value: [csvFile], configurable: true });
        fileInput.dispatchEvent(new Event('change'));
        await flushMicrotasks();

        assert.match(scriptPreview?.textContent ?? '', /user_rv\.csv/);

        // 2. Click Run Upstream -> updates KPIs, posterior table, bridge-pill, rt-badge, and exports
        const runUpBtn = modal.el.querySelector<HTMLButtonElement>('[data-rt-run-upstream]')!;
        runUpBtn.click();
        await flushMicrotasks();

        assert.match(kpiLogZ?.textContent ?? '', /-14\.75/);
        assert.match(kpiAccept?.textContent ?? '', /51\.2%/);
        assert.match(kpiChi2?.textContent ?? '', /1\.23/);
        assert.match(tableWrap?.textContent ?? '', /emcee Median \(Upstream\)/);
        assert.match(tableWrap?.textContent ?? '', /2\.010/);
        assert.match(pill?.textContent ?? '', /Upstream \(emcee \+ dynesty\)/);
        assert.match(rtBadge?.textContent ?? '', /Upstream \(emcee \+ dynesty\)/);

        // Verify CSV & Python exports reflect upstream results and uploaded dataset
        downloadedBlobs.length = 0;
        modal.el.querySelector<HTMLButtonElement>('[data-rt-export-csv]')!.click();
        modal.el.querySelector<HTMLButtonElement>('[data-rt-export-py]')!.click();
        assert.equal(downloadedBlobs.length, 2);
        const csvText = await downloadedBlobs[0].blob.text();
        const pyText = await downloadedBlobs[1].blob.text();
        assert.match(csvText, /slope_m/);
        assert.match(csvText, /2\.01/);
        assert.match(pyText, /user_rv\.csv/);
        assert.match(pyText, /DynamicNestedSampler\(log_likelihood, prior_transform, ndim=2\)/);

        // 3. Click Clear File -> reverts bridge-pill, rt-badge, and KPIs to Native Rust
        modal.el.querySelector<HTMLButtonElement>('[data-rt-clear]')!.click();
        await flushMicrotasks();
        assert.match(pill?.textContent ?? '', /^Analytical Preview/);
        assert.doesNotMatch(pill?.textContent ?? '', /Upstream/);
        assert.match(rtBadge?.textContent ?? '', /Analytical Preview/);
        assert.match(kpiLogZ?.textContent ?? '', /-81\.25/);

        // 4. Run Upstream again, then click Native Rust "Run Inference" -> reverts both badges
        runUpBtn.click();
        await flushMicrotasks();
        assert.match(pill?.textContent ?? '', /Upstream/);

        modal.el.querySelector<HTMLButtonElement>('[data-action="run"]')!.click();
        await flushMicrotasks();
        assert.match(pill?.textContent ?? '', /^Analytical Preview/);
        assert.doesNotMatch(pill?.textContent ?? '', /Upstream/);
        assert.match(rtBadge?.textContent ?? '', /Analytical Preview/);
        assert.match(kpiLogZ?.textContent ?? '', /-81\.25/);

        // 5. destroy() aborts an in-flight upstream-run request
        hangUpstream = true;
        upstreamAbortSignal = null;
        runUpBtn.click();
        await flushMicrotasks(2);
        const capturedSignal = upstreamAbortSignal as AbortSignal | null;
        assert.ok(capturedSignal, 'Expected AbortSignal passed to upstream-run');
        assert.equal(capturedSignal.aborted, false);
        modal.destroy();
        assert.equal(capturedSignal.aborted, true);
      } finally {
        modal.destroy();
        globalThis.fetch = origFetch;
        URL.createObjectURL = origCreateObjectURL;
        URL.revokeObjectURL = origRevokeObjectURL;
      }
    });
  });
});
