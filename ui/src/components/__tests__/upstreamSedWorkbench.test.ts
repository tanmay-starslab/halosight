import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';

import {
  broadcastUpstreamSedHandOff,
  buildUpstreamSedPresetPoints,
  defaultUpstreamSedRequest,
  serializeUpstreamSedCsv,
  serializeUpstreamSedLatex,
  serializeUpstreamSedProvenanceJson,
  UPSTREAM_SED_ENGINES,
  UPSTREAM_SED_SAMPLERS,
  UpstreamSedWorkbenchModal,
  type UpstreamSedRunResponse,
} from '../UpstreamSedWorkbenchModal';
import { withDom } from '../../test/domHarness';

const SAMPLE_RESPONSE: UpstreamSedRunResponse = {
  engine: 'prospector',
  engine_mode: 'analytical_preview',
  engine_version: null,
  sampler_used: 'builtin_affine_mcmc',
  sampler_version: null,
  provenance_note: 'Analytical Preview fallback with reproducible prospector script.',
  fallback_reason: "Upstream package 'prospector' is not installed in this Python environment.",
  env_group: null,
  data_kind: 'photometry',
  n_points: 10,
  n_samples: 800,
  chi2: 7.42,
  reduced_chi2: 1.484,
  dof: 5,
  bic: 18.93,
  log_evidence: -11.2,
  best_fit: {
    z: 7.28,
    log_mstar: 9.35,
    av_mag: 0.35,
    log_age_gyr: -0.85,
    log_z_zsun: -0.7,
    sfr_msun_yr: 10.4,
    m_uv: -20.8,
  },
  sed_curve: [
    { wave_um: 0.9, model_ujy: 0.015, continuum_ujy: 0.015 },
    { wave_um: 2.0, model_ujy: 0.19, continuum_ujy: 0.18 },
    { wave_um: 4.1, model_ujy: 0.45, continuum_ujy: 0.31 },
  ],
  obs_residuals: [
    { label: 'F090W', wave_um: 0.902, obs_ujy: 0.012, err_ujy: 0.011, model_ujy: 0.015, residual_sigma: -0.27 },
    { label: 'F410M', wave_um: 4.082, obs_ujy: 0.465, err_ujy: 0.036, model_ujy: 0.45, residual_sigma: 0.42 },
  ],
  posterior_summary: [
    { name: 'z', label: 'Redshift z', unit: '', p16: 7.12, p50: 7.28, p84: 7.41, best_fit: 7.28, prior_min: 0.5, prior_max: 11.0 },
    { name: 'log_mstar', label: 'Stellar Mass', unit: 'dex', p16: 9.18, p50: 9.35, p84: 9.52, best_fit: 9.35, prior_min: 7.5, prior_max: 11.5 },
  ],
  corner_marginals: {
    params: ['z', 'log_mstar'],
    hist_1d: {
      z: { centers: [7.1, 7.3, 7.5], density: [0.4, 1.0, 0.3] },
      log_mstar: { centers: [9.1, 9.35, 9.6], density: [0.3, 1.0, 0.4] },
    },
    pairs_2d: [
      {
        x_param: 'z',
        y_param: 'log_mstar',
        x_edges: [7.0, 7.25, 7.5],
        y_edges: [9.0, 9.35, 9.7],
        grid: [
          [0.2, 0.8],
          [0.9, 0.4],
        ],
        levels: [0.135, 0.606],
      },
    ],
  },
  reproducible_script: 'from prospect.models import SpecModel\n',
  bibtex: '@article{Johnson2021prospector, year={2021}}',
};

describe('Phase B5 UpstreamSedWorkbenchModal', () => {
  it('exposes all 7 upstream JWST/SED engines (excluding strong-lensing lenstronomy) and 5 sampler modes', () => {
    const engineIds = UPSTREAM_SED_ENGINES.map((e) => e.id);
    assert.deepEqual(engineIds, [
      'msaexp',
      'grizli',
      'galapy',
      'dsps',
      'prospector',
      'bagpipes',
      'ppxf',
    ]);
    assert.ok(!(engineIds as string[]).includes('lenstronomy'));
    assert.equal(UPSTREAM_SED_SAMPLERS.length, 5);
    assert.ok(UPSTREAM_SED_SAMPLERS.some((s) => s.id === 'nautilus'));
  });

  it('builds valid default requests and all three built-in data presets', () => {
    const req = defaultUpstreamSedRequest();
    assert.equal(req.engine, 'prospector');
    assert.equal(req.points.length, 10);
    assert.ok(req.priors.z[0] < req.priors.z[1]);

    const prism = buildUpstreamSedPresetPoints('ceers_prism');
    assert.equal(prism.length, 42);
    assert.ok(prism[0].wave_um < prism[prism.length - 1].wave_um);

    const dusty = buildUpstreamSedPresetPoints('dusty_z2');
    assert.equal(dusty.length, 8);
  });

  it('serializes posterior and residual CSV and AASTeX LaTeX tables cleanly', () => {
    const csv = serializeUpstreamSedCsv(SAMPLE_RESPONSE);
    assert.ok(csv.includes('engine=prospector'));
    assert.ok(csv.includes('posterior,z,'));
    assert.ok(csv.includes('residual,F410M,'));

    const tex = serializeUpstreamSedLatex(SAMPLE_RESPONSE);
    assert.ok(tex.includes('\\begin{deluxetable}{lccc}'));
    assert.ok(tex.includes('log\\_mstar'));
    assert.ok(tex.includes('\\end{deluxetable}'));
  });

  it('enforces UI invariants: zero raw title= attributes and zero middle dots/bullets', () => {
    const src = readFileSync(resolve(process.cwd(), 'src/components/UpstreamSedWorkbenchModal.ts'), 'utf8');
    assert.equal(src.includes('\u00b7'), false, 'must not contain middle dot U+00B7');
    assert.equal(src.includes('\u2022'), false, 'must not contain bullet U+2022');
    assert.equal(/\stitle=/.test(src), false, 'must use data-tooltip instead of raw title=');
    assert.ok(src.includes('data-tooltip='), 'must provide unified data-tooltip attributes');
    assert.ok(src.includes('consumeEscapeEvent'), 'must wire Escape handling via consumeEscapeEvent');
  });

  it('escapes LaTeX underscores, RFC-4180 quotes CSV labels, exports provenance JSON, and supports hand-off', () => {
    const tex = serializeUpstreamSedLatex(SAMPLE_RESPONSE);
    assert.ok(tex.includes('analytical\\_preview'), 'must escape underscore in engine_mode');
    assert.ok(tex.includes('builtin\\_affine\\_mcmc'), 'must escape underscores in sampler_used');
    assert.equal(tex.includes('analytical_preview'), false);
    assert.equal(tex.includes('builtin_affine_mcmc'), false);

    const provJson = JSON.parse(serializeUpstreamSedProvenanceJson(SAMPLE_RESPONSE));
    assert.equal(provJson.schema, 'halosight.upstream_sed.provenance.v1');
    assert.equal(provJson.engine, 'prospector');
    assert.equal(provJson.engine_mode, 'analytical_preview');
    assert.ok(provJson.fallback_reason);

    const handoff = broadcastUpstreamSedHandOff(SAMPLE_RESPONSE, buildUpstreamSedPresetPoints('jades_z7'));
    assert.equal(handoff.source, 'upstream_sed_workbench');
    assert.equal(handoff.engine, 'prospector');
    assert.equal(handoff.points.length, 10);

    const trickyRes: UpstreamSedRunResponse = {
      ...SAMPLE_RESPONSE,
      obs_residuals: [
        {
          label: 'Band, "F150W"',
          wave_um: 1.501,
          obs_ujy: 0.172,
          err_ujy: 0.017,
          model_ujy: 0.17,
          residual_sigma: 0.12,
        },
      ],
    };
    const csv = serializeUpstreamSedCsv(trickyRes);
    assert.ok(csv.includes('residual,"Band, ""F150W""",1.50100'));

    const src = readFileSync(resolve(process.cwd(), 'src/components/UpstreamSedWorkbenchModal.ts'), 'utf8');
    assert.ok(src.includes('filePathInput'));
    assert.ok(src.includes('fitAbort'));
    assert.ok(src.includes("this.runningFit ? 'disabled' : ''"));
    assert.ok(src.includes('nXTicks'));
    assert.ok(src.includes('nYTicks'));
    assert.ok(src.includes('public openWithEngine('));
    assert.ok(src.includes('Analytical Preview Fallback'));
  });

  it('mounts in happy-dom without crashing on null m_uv/sfr_msun_yr and exposes grating + file upload controls', async () => {
    await withDom(async () => {
      const origFetch = globalThis.fetch;
      const runResponseWithNulls: UpstreamSedRunResponse = {
        ...SAMPLE_RESPONSE,
        best_fit: {
          ...SAMPLE_RESPONSE.best_fit,
          sfr_msun_yr: null,
          m_uv: null,
        },
      };
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/api/upstream-sed/status')) {
          return new Response(
            JSON.stringify({
              python_version: '3.12.0',
              packages: [],
              installed_count: 0,
              total_count: 0,
              upstream_engines_available: [],
              samplers_available: [],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response(JSON.stringify(runResponseWithNulls), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }) as typeof fetch;

      try {
        const modal = new UpstreamSedWorkbenchModal();
        modal.open();
        await new Promise((r) => setTimeout(r, 20));
        assert.ok(modal.el.querySelector('#used-grating-select'), 'grating selector must exist');
        assert.ok(modal.el.querySelector('#used-upload-file'), 'file upload input must exist');

        const runBtn = modal.el.querySelector('#used-run-btn') as HTMLButtonElement | null;
        assert.ok(runBtn, 'run button must exist');
        runBtn.click();
        await new Promise((r) => setTimeout(r, 30));

        assert.ok(
          modal.el.textContent?.includes('n/a | n/a'),
          'null sfr_msun_yr and m_uv must render as n/a without throwing TypeError',
        );
        modal.destroy();
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });
});
