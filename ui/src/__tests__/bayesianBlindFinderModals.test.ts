import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { BayesianAbsorberModal } from '../components/BayesianAbsorberModal';
import { BlindFinderModal } from '../components/BlindFinderModal';
import { withDom } from '../test/domHarness';
import type { CosmicObject, IonSpectrum } from '../types';

const LT = String.fromCharCode(60);
const SCRIPT_PAYLOAD = `${LT}script>window.__xss=1${LT}/script>`;
const IMG_PAYLOAD = `${LT}img src=x onerror=alert(1)>`;

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function flushAsync(ms = 10): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

const noop = () => {};

function makeStubCanvasContext(): CanvasRenderingContext2D {
  return {
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    font: '',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    globalAlpha: 1,
    imageSmoothingEnabled: true,
    save: noop,
    restore: noop,
    beginPath: noop,
    closePath: noop,
    moveTo: noop,
    lineTo: noop,
    stroke: noop,
    fill: noop,
    fillRect: noop,
    strokeRect: noop,
    arc: noop,
    roundRect: noop,
    setLineDash: noop,
    setTransform: noop,
    translate: noop,
    rotate: noop,
    scale: noop,
    drawImage: noop,
    fillText: noop,
    measureText: (txt: string) => ({ width: txt.length * 6 }),
    createImageData: (w: number, h: number) => ({
      data: new Uint8ClampedArray(w * h * 4),
      width: w,
      height: h,
    }),
    putImageData: noop,
  } as unknown as CanvasRenderingContext2D;
}

function stubCanvas(canvas: HTMLCanvasElement, w = 640, h = 420): void {
  const ctx = makeStubCanvasContext();
  canvas.getContext = (() => ctx) as unknown as typeof canvas.getContext;
  canvas.getBoundingClientRect = () =>
    ({
      left: 0,
      top: 0,
      right: w,
      bottom: h,
      width: w,
      height: h,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    }) as DOMRect;
}

function makeBayesianSample(overrides: Record<string, unknown> = {}) {
  return {
    system_name: `COS Test ${SCRIPT_PAYLOAD}`,
    redshift: 0.22,
    cloudy_model: 'c23-fg20',
    cloudy_model_label: `c23.01 ${IMG_PAYLOAD}`,
    cloudy_provenance: 'offline',
    model_kind: 'single_phase_pie',
    model_label: 'Single-Phase PIE',
    fit_c_alpha: false,
    seed: 42,
    parameters: [
      {
        key: 'log_nh',
        label: 'log n_H',
        latex_label: '\\log n_H',
        unit: 'cm^-3',
        is_derived: false,
        median: -3.1,
        mean: -3.1,
        std: 0.2,
        p16: -3.3,
        p84: -2.9,
        p025: -3.5,
        p975: -2.7,
        map_value: -3.1,
        r_hat: 1.01,
        ess: 210,
        tau_int: 3.1,
        kde_x: [-4, -3.1, -2.2],
        kde_y: [0.1, 0.9, 0.1],
        hist_edges: [-4, -2.2],
        hist_counts: [0.3, 0.8, 0.2],
      },
      {
        key: 'log_z',
        label: '[Z/H]',
        latex_label: '[Z/H]',
        unit: 'dex',
        is_derived: false,
        median: -0.4,
        mean: -0.4,
        std: 0.25,
        p16: -0.65,
        p84: -0.15,
        p025: -0.9,
        p975: 0.1,
        map_value: -0.4,
        r_hat: 1.02,
        ess: 190,
        tau_int: 3.5,
        kde_x: [-1, -0.4, 0.2],
        kde_y: [0.1, 0.85, 0.1],
        hist_edges: [-1, 0.2],
        hist_counts: [0.2, 0.9, 0.3],
      },
    ],
    extra_derived: [],
    corner_pairs: [],
    scatter_samples: [
      [-3.1, -0.4],
      [-3.0, -0.3],
    ],
    traces: [
      {
        key: 'log_nh',
        label: 'log n_H',
        step_indices: [],
        chains: [[-3.2, -3.1, -3.0]],
      },
    ],
    predictive_checks: [
      {
        ion: 'HI',
        label: `HI ${SCRIPT_PAYLOAD}`,
        obs_log_n: 17.2,
        obs_sigma: 0.08,
        flag: 'detection',
        pred_median: 17.15,
        pred_p16: 17.0,
        pred_p84: 17.3,
        pred_p025: 16.9,
        pred_p975: 17.4,
        pred_map: 17.18,
        residual_sigma: 0.5,
        satisfied: true,
      },
    ],
    diagnostics: {
      n_walkers: 40,
      n_burn: 100,
      n_steps: 200,
      n_samples_total: 4000,
      acceptance_fraction: 0.38,
      max_r_hat: 1.02,
      min_ess: 190,
      max_tau_int: 3.5,
      converged: true,
      log_likelihood_map: -1.1,
      chi2_detections_map: 2.2,
      n_detections: 1,
      n_upper_limits: 0,
      n_lower_limits: 0,
    },
    evidence_summary: {
      system_name: 'COS Test',
      redshift: 0.22,
      reference_model_id: 'm1',
      best_model_id: 'm1',
      best_model_label: 'Single-Phase PIE',
      delta_ln_z_two_vs_one: 1.5,
      delta_ln_z_two_vs_one_err: 0.4,
      verdict_summary: `Verdict ${IMG_PAYLOAD}`,
      models: [
        {
          model_id: 'm1',
          model_label: `PIE ${SCRIPT_PAYLOAD}`,
          cloudy_model: 'c23-fg20',
          model_kind: 'single_phase_pie',
          n_params: 4,
          n_live: 100,
          n_iterations: 400,
          ln_z: -10.2,
          ln_z_err: 0.3,
          information_h: 2.0,
          log_l_max: -1.0,
          delta_ln_z: 0.0,
          posterior_prob: 0.82,
          jeffreys_verdict: `Moderate ${IMG_PAYLOAD}`,
        },
      ],
      elapsed_ms: 42,
    },
    apj_latex: '% offline apj table',
    csv: 'param,val\nlog_nh,-3.1\n',
    elapsed_ms: 55,
    ...overrides,
  };
}

function makeBlindFindSample(overrides: Record<string, unknown> = {}) {
  return {
    source_id: 'src-offline',
    object_name: `J0001+0001 ${SCRIPT_PAYLOAD}`,
    instrument: `HST/COS ${IMG_PAYLOAD}`,
    resolving_power: 18000,
    wave_a: [1200, 1210, 1220, 1230, 1240],
    flux_raw: [1.0, 0.9, 0.4, 0.95, 1.0],
    flux_err: [0.05, 0.05, 0.05, 0.05, 0.05],
    continuum: {
      continuum: [1.0, 1.0, 1.0, 1.0, 1.0],
      continuum_err: [0.02, 0.02, 0.02, 0.02, 0.02],
      flux_norm: [1.0, 0.9, 0.4, 0.95, 1.0],
      flux_norm_err: [0.05, 0.05, 0.05, 0.05, 0.05],
      kept_mask: [true, true, false, true, true],
      poly_order: 3,
      iterations: 2,
      kept_fraction: 0.8,
      continuum_chi2_red: 1.05,
      continuum_rms: 0.03,
    },
    matched_filter: {
      snr_profile: [0.3, 1.2, 7.1, 0.8, 0.2],
      best_scale_kms: [25, 25, 25, 25, 25],
      filter_scales_kms: [10, 25, 50],
      sigma_thresh: 4.0,
      detections: [
        {
          index: 0,
          lambda_obs_a: 1220.0,
          lambda_err_a: 0.02,
          lambda_min_a: 1218,
          lambda_max_a: 1222,
          pix_start: 1,
          pix_end: 3,
          significance_sigma: 7.1,
          best_scale_kms: 25,
          ew_obs_a: 0.22,
          ew_obs_err_a: 0.03,
          fwhm_a: 0.3,
          fwhm_kms: 45,
          v_min_kms: -40,
          v_max_kms: 40,
          flux_min: 0.4,
          peak_tau_a: 0.9,
        },
      ],
    },
    systems: [
      {
        rank: 1,
        z_abs: 0.227,
        z_err: 0.0001,
        score: 9.2,
        confidence: 'Confirmed',
        primary_ion: 'OVI',
        primary_doublet_label: `O VI ${SCRIPT_PAYLOAD}`,
        primary_line_ids: ['OVI_1032', 'OVI_1038'],
        matched_line_count: 2,
        distinct_ion_count: 1,
        rms_delta_v_kms: 3.1,
        combined_significance: 8.5,
        doublet_checks: [
          {
            doublet_name: `O VI 1032/1038 ${IMG_PAYLOAD}`,
            ion: 'OVI',
            strong_line_id: 'OVI_1032',
            weak_line_id: 'OVI_1038',
            ew_ratio: 1.85,
            ew_ratio_err: 0.12,
            expected_thin_ratio: 2.0,
            ratio_consistent: true,
            regime_label: 'Thin',
          },
        ],
        matched_lines: [
          {
            detection_index: 0,
            line_id: 'OVI_1032',
            ion: 'OVI',
            label: `O VI 1032 ${SCRIPT_PAYLOAD}`,
            lambda_rest_a: 1031.93,
            lambda_expected_a: 1266.18,
            lambda_obs_a: 1266.2,
            delta_v_kms: 4.7,
            significance_sigma: 7.1,
            ew_rest_ma: 180.0,
            ew_rest_err_ma: 12.0,
          },
        ],
      },
    ],
    top_deblend: {
      object_name: 'J0001+0001',
      ion: 'OVI',
      redshift: 0.227,
      line_ids: ['OVI_1032', 'OVI_1038'],
      resolving_power: 18000,
      optimal_n_comp: 1,
      delta_bic_threshold: 6.0,
      n_pix: 40,
      chi2: 39.0,
      chi2_red: 1.05,
      bic: 48.0,
      aic: 45.0,
      log10_n_total: 14.3,
      log10_n_total_err: 0.08,
      converged: true,
      bic_curve: [
        {
          n_comp: 1,
          chi2: 39.0,
          chi2_red: 1.05,
          bic: 48.0,
          aic: 45.0,
          delta_bic: -10.0,
          converged: true,
          selected: true,
        },
      ],
      components: [
        {
          index: 1,
          z_comp: 0.227,
          v_center_kms: 0.0,
          v_err_kms: 1.0,
          log10_n_cm2: 14.3,
          log_n_err_dex: 0.08,
          b_kms: 25.0,
          b_err_kms: 2.0,
          ew_rest_ma: 150.0,
          ew_rest_err_ma: 8.0,
        },
      ],
      transitions: [
        {
          line_id: 'OVI_1032',
          label: 'O VI 1032',
          lambda_rest_a: 1031.93,
          f_osc: 0.1325,
          gamma_s: 4.1e8,
          vel_kms: [-100, 0, 100],
          flux_obs: [1.0, 0.4, 1.0],
          flux_err: [0.05, 0.05, 0.05],
          model_flux: [1.0, 0.42, 1.0],
          residuals_sigma: [0.0, -0.4, 0.0],
          component_fluxes: [[1.0, 0.42, 1.0]],
        },
      ],
      elapsed_ms: 19,
    },
    elapsed_ms: 31,
    ...overrides,
  };
}

describe('BayesianAbsorberModal offline hardening', () => {
  it('links tabs and tabpanels via ARIA, supports roving keyboard navigation, and restores focus on Escape', async () => {
    await withDom(async ({ window, document }) => {
      const origFetch = globalThis.fetch;
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith('/api/bayes/presets')) return jsonResponse({ presets: [] });
        if (url.endsWith('/api/bayes/model-compare')) {
          return jsonResponse(makeBayesianSample().evidence_summary);
        }
        return jsonResponse(makeBayesianSample());
      }) as typeof fetch;

      const opener = document.createElement('button');
      opener.textContent = 'Open Bayes';
      document.body.appendChild(opener);
      opener.focus();

      const modal = new BayesianAbsorberModal({});
      document.body.appendChild(modal.el);

      try {
        await modal.open();
        const tabs = Array.from(modal.el.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
        assert.equal(tabs.length, 4);
        for (const tab of tabs) {
          const panelId = tab.getAttribute('aria-controls');
          assert.ok(tab.id);
          assert.ok(panelId);
          const panel = modal.el.querySelector(`#${panelId}`);
          assert.ok(panel);
          assert.equal(panel?.getAttribute('role'), 'tabpanel');
          assert.equal(panel?.getAttribute('aria-labelledby'), tab.id);
        }

        // ArrowRight moves focus & selection from corner -> predictive
        tabs[0].focus();
        tabs[0].dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }) as unknown as Event,
        );
        assert.equal(tabs[1].getAttribute('aria-selected'), 'true');
        assert.equal(tabs[1].getAttribute('tabindex'), '0');
        assert.equal(tabs[0].getAttribute('tabindex'), '-1');

        // Escape closes modal and restores opener focus
        document.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }) as unknown as Event,
        );
        assert.equal(modal.isOpen(), false);
        await flushAsync(15);
        assert.equal(document.activeElement === opener, true);
      } finally {
        modal.destroy();
        globalThis.fetch = origFetch;
      }
    });
  });

  it('preserves prior numeric values on empty string, caps observation rows, and disables deleting last row', async () => {
    await withDom(async ({ window, document }) => {
      const modal = new BayesianAbsorberModal({});
      document.body.appendChild(modal.el);

      try {
        (modal as unknown as { renderObsRows: () => void }).renderObsRows();
        const zInp = modal.el.querySelector<HTMLInputElement>('[data-input="redshift"]')!;
        zInp.value = '0.55';
        zInp.dispatchEvent(new window.Event('change') as unknown as Event);
        assert.equal(zInp.value, '0.55');

        // Clearing input must NOT coerce "" -> 0
        zInp.value = '   ';
        zInp.dispatchEvent(new window.Event('change') as unknown as Event);
        assert.equal(zInp.value, '0.55');

        const wInp = modal.el.querySelector<HTMLInputElement>('[data-input="walkers"]')!;
        wInp.value = '';
        wInp.dispatchEvent(new window.Event('change') as unknown as Event);
        assert.equal(wInp.value, '40');

        const logNInp = modal.el.querySelector<HTMLInputElement>('[data-col="log_n"]')!;
        const prevLogN = logNInp.value;
        logNInp.value = '';
        logNInp.dispatchEvent(new window.Event('change') as unknown as Event);
        assert.equal(logNInp.value, prevLogN);

        const sigInp = modal.el.querySelector<HTMLInputElement>('[data-col="sigma"]')!;
        const prevSig = sigInp.value;
        sigInp.value = '';
        sigInp.dispatchEvent(new window.Event('change') as unknown as Event);
        assert.equal(sigInp.value, prevSig);

        const nhLo = modal.el.querySelector<HTMLInputElement>('[data-prior="nh-lo"]')!;
        const prevNhLo = nhLo.value;
        nhLo.value = '';
        nhLo.dispatchEvent(new window.Event('change') as unknown as Event);
        assert.equal(nhLo.value, prevNhLo);

        // Changing ion updates delete button aria-label
        const ionSel = modal.el.querySelector<HTMLSelectElement>('[data-col="ion"]')!;
        ionSel.value = 'OVI';
        ionSel.dispatchEvent(new window.Event('change') as unknown as Event);
        const delBtn = modal.el.querySelector<HTMLButtonElement>('[data-col="del"]')!;
        assert.equal(delBtn.getAttribute('aria-label'), 'Remove OVI constraint row 1');

        // Cap add-ion at 32 rows
        const addBtn = modal.el.querySelector<HTMLButtonElement>('[data-action="add-ion"]')!;
        for (let i = 0; i < 40; i += 1) addBtn.click();
        assert.equal(modal.el.querySelectorAll('[data-col="del"]').length, 32);

        // Delete down to 1 row -> button is disabled
        for (let i = 0; i < 31; i += 1) {
          modal.el.querySelector<HTMLButtonElement>('[data-col="del"]')?.click();
        }
        const remaining = modal.el.querySelectorAll<HTMLButtonElement>('[data-col="del"]');
        assert.equal(remaining.length, 1);
        assert.equal(remaining[0].disabled, true);
      } finally {
        modal.destroy();
      }
    });
  });

  it('aborts stale run on preset switch/reopen, sanitizes malformed presets, and blocks empty inference requests', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      const run1 = deferred<Response>();
      const run2 = deferred<Response>();
      const signals: AbortSignal[] = [];
      let inferCall = 0;

      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith('/api/bayes/presets')) {
          return jsonResponse({
            presets: [
              null,
              { id: '', short_label: 'bad' },
              {
                id: 'p_alpha',
                name: 'Alpha',
                short_label: 'Alpha',
                category: 'CGM',
                description: SCRIPT_PAYLOAD,
                literature_ref: 'ref',
                redshift: 0.4,
                cloudy_model: 'c23-fg20',
                recommended_model: 'single_phase_pie',
                observations: [{ ion: 'HI', log_n: 16.5, sigma: 0.1, flag: 'detection' }],
              },
              {
                id: 'p_beta',
                name: 'Beta',
                short_label: 'Beta',
                category: 'CGM',
                description: 'clean',
                literature_ref: 'ref',
                redshift: Number.NaN,
                cloudy_model: 'invalid-grid',
                recommended_model: 'invalid-model',
                observations: [
                  null,
                  { ion: 'FAKE', log_n: 14, sigma: 0.1, flag: 'detection' },
                  { ion: 'CIV', log_n: 99, sigma: -5, flag: 'bad-flag' },
                ],
              },
              {
                id: 'p_empty',
                name: 'Empty',
                short_label: 'Empty',
                category: 'CGM',
                description: 'none',
                literature_ref: 'ref',
                redshift: 0.2,
                cloudy_model: 'c23-fg20',
                recommended_model: 'single_phase_pie',
                observations: [],
              },
            ],
          });
        }
        if (url.endsWith('/api/bayesian/infer')) {
          inferCall += 1;
          if (init?.signal) signals.push(init.signal);
          return inferCall === 1 ? run1.promise : run2.promise;
        }
        return jsonResponse({ error: 'unexpected' }, 500);
      }) as typeof fetch;

      const modal = new BayesianAbsorberModal({
        getActiveObject: () => ({ name: 'Obj', redshift: 0.3 } as unknown as CosmicObject),
        getActiveSpectra: () => [] as IonSpectrum[],
      });
      document.body.appendChild(modal.el);

      try {
        await modal.open('p_alpha');
        assert.equal(inferCall, 1);
        const presetBarEl = modal.el.querySelector('[data-slot="preset-bar"]')!;
        assert.equal(presetBarEl.querySelector('script'), null);
        const alphaChip = presetBarEl.querySelector<HTMLButtonElement>('[data-preset="p_alpha"]');
        assert.equal(alphaChip?.getAttribute('data-tooltip'), SCRIPT_PAYLOAD);

        // Switch preset chip while infer #1 is still in-flight -> aborts #1 and starts #2
        const betaChip = modal.el.querySelector<HTMLButtonElement>('[data-preset="p_beta"]')!;
        betaChip.click();
        assert.equal(signals[0].aborted, true);
        assert.equal(inferCall, 2);
        assert.equal(modal.el.querySelector<HTMLInputElement>('[data-input="redshift"]')?.value, '0.22');
        assert.equal(modal.el.querySelector<HTMLSelectElement>('[data-input="cloudy-model"]')?.value, 'c23-fg20');
        assert.equal(modal.el.querySelector<HTMLSelectElement>('[data-input="model-kind"]')?.value, 'single_phase_pie');
        assert.equal(modal.el.querySelector<HTMLInputElement>('[data-col="log_n"]')?.value, '23.00');
        assert.equal(modal.el.querySelector<HTMLInputElement>('[data-col="sigma"]')?.value, '0.02');

        run1.reject(new DOMException('Aborted', 'AbortError'));
        run2.resolve(jsonResponse(makeBayesianSample()));
        await flushAsync(20);

        // Switching to empty preset via open() clears stale result and does NOT send empty fetch
        const callsBeforeEmpty = inferCall;
        await modal.open('p_empty');
        await flushAsync(10);
        assert.equal(inferCall, callsBeforeEmpty);
        const statusText = modal.el.querySelector('[data-slot="status-pill"]')?.textContent ?? '';
        assert.ok(statusText.includes('at least one ion constraint'));
      } finally {
        modal.destroy();
        globalThis.fetch = origFetch;
      }
    });
  });

  it('guards malformed arrays/nulls, oversized heatmap dims, non-string error payloads, and XSS across tables and canvases', async () => {
    await withDom(async ({ window, document }) => {
      const origFetch = globalThis.fetch;
      let mode: 'array' | 'bad-err' = 'array';
      globalThis.fetch = (async () => {
        if (mode === 'array') return jsonResponse([]);
        return jsonResponse({ error: 12345 }, 500);
      }) as typeof fetch;

      const modal = new BayesianAbsorberModal({});
      document.body.appendChild(modal.el);

      try {
        await modal.runInference();
        assert.ok((modal.el.querySelector('[data-slot="status-pill"]')?.textContent ?? '').includes('Malformed inference response'));

        mode = 'bad-err';
        await modal.runInference();
        assert.ok((modal.el.querySelector('[data-slot="status-pill"]')?.textContent ?? '').includes('HTTP 500'));

        const malformed = makeBayesianSample({
          parameters: [null, makeBayesianSample().parameters[0]],
          corner_pairs: [
            null,
            {
              row_idx: 1,
              col_idx: 0,
              nx: 10000,
              ny: 10000,
              density: [0.1],
              level_68: 0.5,
              level_95: 0.2,
              corr_r: Number.NaN,
            },
          ],
          predictive_checks: [null, { ion: 123, label: SCRIPT_PAYLOAD, flag: 'weird', satisfied: false }],
          traces: [null, { key: 'log_nh', label: 42, step_indices: [], chains: [null, [-3, -2]] }],
          evidence_summary: {
            ...makeBayesianSample().evidence_summary,
            verdict_summary: 999,
            models: [null, { model_id: 'm1', model_label: SCRIPT_PAYLOAD, n_params: Number.NaN, jeffreys_verdict: IMG_PAYLOAD }],
          },
        });

        const m = modal as unknown as {
          result: unknown;
          renderPredictiveTable: () => void;
          renderEvidenceTable: () => void;
          drawCornerPlot: () => void;
          drawPredictivePlot: () => void;
          drawEvidencePlot: () => void;
          drawChainsPlot: () => void;
          handleCornerHover: (ev: MouseEvent) => void;
        };
        m.result = malformed;
        m.renderPredictiveTable();
        m.renderEvidenceTable();

        const predHtml = modal.el.querySelector('[data-slot="pred-tbody"]')!.innerHTML;
        const evHtml = modal.el.querySelector('[data-slot="ev-tbody"]')!.innerHTML;
        assert.ok(!predHtml.includes(SCRIPT_PAYLOAD));
        assert.ok(predHtml.includes('Unknown'));
        assert.ok(!evHtml.includes(SCRIPT_PAYLOAD));
        assert.ok(!evHtml.includes(IMG_PAYLOAD));
        assert.ok(!evHtml.includes('NaN'));

        for (const name of ['corner', 'predictive', 'evidence', 'chains']) {
          stubCanvas(modal.el.querySelector<HTMLCanvasElement>(`[data-canvas="${name}"]`)!);
        }
        assert.doesNotThrow(() => {
          m.drawCornerPlot();
          m.drawPredictivePlot();
          m.drawEvidencePlot();
          m.drawChainsPlot();
          m.handleCornerHover(new window.MouseEvent('mousemove', { clientX: 80, clientY: 80 }) as unknown as MouseEvent);
        });
      } finally {
        modal.destroy();
        globalThis.fetch = origFetch;
      }
    });
  });

  it('aborts listeners, guards post-destroy copyLatex, handles zero-size PNG, and revokes blob URLs on click throw', async () => {
    await withDom(async ({ document }) => {
      const origClipboard = navigator.clipboard;
      const origCreateObjectUrl = URL.createObjectURL;
      const origRevokeObjectUrl = URL.revokeObjectURL;
      const clipDeferred = deferred<void>();
      const revoked: string[] = [];
      let closeCalls = 0;

      Object.defineProperty(navigator, 'clipboard', {
        value: { writeText: () => clipDeferred.promise },
        configurable: true,
      });
      URL.createObjectURL = () => 'blob:fail-click';
      URL.revokeObjectURL = (url: string) => {
        revoked.push(url);
      };

      const notices: Array<{ msg: string; sub?: string }> = [];
      const modal = new BayesianAbsorberModal({
        onNotify: (msg, sub) => notices.push({ msg, sub }),
        onClose: () => {
          closeCalls += 1;
        },
      });
      document.body.appendChild(modal.el);

      try {
        (modal as unknown as { result: unknown }).result = makeBayesianSample();

        // Zero-size canvas rejects PNG export cleanly
        const cornerCanvas = modal.el.querySelector<HTMLCanvasElement>('[data-canvas="corner"]')!;
        cornerCanvas.width = 0;
        cornerCanvas.height = 0;
        (modal as unknown as { downloadPng: () => void }).downloadPng();
        assert.ok(notices.some((n) => n.msg === 'Export failed'));

        // downloadText revokes URL immediately when anchor click throws
        const origCreateElement = document.createElement.bind(document);
        document.createElement = ((tag: string) => {
          const el = origCreateElement(tag);
          if (tag.toLowerCase() === 'a') {
            el.click = () => {
              throw new Error('click blocked');
            };
          }
          return el;
        }) as typeof document.createElement;
        try {
          (modal as unknown as { downloadText: (c: string, f: string, m: string) => void }).downloadText(
            'col\n1\n',
            'x.csv',
            'text/csv',
          );
        } finally {
          document.createElement = origCreateElement;
        }
        assert.deepEqual(revoked, ['blob:fail-click']);
        assert.ok(notices.some((n) => n.msg === 'Download failed' && n.sub === 'click blocked'));

        // Post-destroy clipboard settlement must not notify
        const noticesBefore = notices.length;
        const copyP = (modal as unknown as { copyLatex: () => Promise<void> }).copyLatex();
        modal.destroy();
        clipDeferred.resolve();
        await copyP;
        assert.equal(notices.length, noticesBefore);

        // Listeners aborted after destroy
        const closeBefore = closeCalls;
        modal.el.querySelector<HTMLButtonElement>('[data-action="close"]')?.click();
        assert.equal(closeCalls, closeBefore);
      } finally {
        Object.defineProperty(navigator, 'clipboard', {
          value: origClipboard,
          configurable: true,
        });
        URL.createObjectURL = origCreateObjectUrl;
        URL.revokeObjectURL = origRevokeObjectUrl;
      }
    });
  });

  it('aborts in-flight run on preset switch, resets bf/latex/canvases on empty preset, skips unknown fallback refetch, and snapshots copyLatex', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      const origClipboard = navigator.clipboard;
      const p1Deferred = deferred<Response>();
      const p2Deferred = deferred<Response>();
      const clipDeferred = deferred<void>();
      let inferCalls = 0;

      const presets = [
        {
          id: 'p1',
          name: 'Preset One',
          redshift: 0.2,
          cloudy_model: 'c23-fg20',
          recommended_model: 'single_phase_pie',
          observations: [{ ion: 'HI', log_n: 16.5, sigma: 0.1, flag: 'detection' }],
        },
        {
          id: 'p2',
          name: 'Preset Two',
          redshift: 0.35,
          cloudy_model: 'c23-fg20',
          recommended_model: 'single_phase_pie',
          observations: [{ ion: 'OVI', log_n: 14.5, sigma: 0.1, flag: 'detection' }],
        },
        {
          id: 'p_empty',
          name: 'Empty Preset',
          redshift: 0.4,
          cloudy_model: 'c23-fg20',
          recommended_model: 'single_phase_pie',
          observations: [],
        },
      ];

      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith('/api/bayes/presets')) return jsonResponse({ presets });
        if (url.endsWith('/api/bayesian/infer')) {
          inferCalls += 1;
          return inferCalls === 1 ? p1Deferred.promise : p2Deferred.promise;
        }
        return jsonResponse({ error: 'unexpected' }, 500);
      }) as typeof fetch;

      Object.defineProperty(navigator, 'clipboard', {
        value: { writeText: () => clipDeferred.promise },
        configurable: true,
      });

      const notices: Array<{ msg: string; sub?: string }> = [];
      const modal = new BayesianAbsorberModal({ onNotify: (msg, sub) => notices.push({ msg, sub }) });
      document.body.appendChild(modal.el);

      const fillRectCalls: Record<string, number> = {};
      for (const name of ['corner', 'predictive', 'evidence', 'chains']) {
        const canvas = modal.el.querySelector<HTMLCanvasElement>(`[data-canvas="${name}"]`)!;
        const ctx = makeStubCanvasContext();
        const origFillRect = ctx.fillRect;
        ctx.fillRect = (...args: Parameters<CanvasRenderingContext2D['fillRect']>) => {
          fillRectCalls[name] = (fillRectCalls[name] ?? 0) + 1;
          return origFillRect.apply(ctx, args);
        };
        canvas.getContext = (() => ctx) as unknown as typeof canvas.getContext;
        canvas.getBoundingClientRect = () =>
          ({ left: 0, top: 0, right: 640, bottom: 420, width: 640, height: 420, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
      }

      try {
        // Start p1 while still running
        await modal.open('p1');
        assert.equal(inferCalls, 1);

        // Switch to p2 while p1 is still in-flight -> must abort p1 and launch p2
        await modal.open('p2');
        assert.equal(inferCalls, 2);

        // Late p1 resolution must be ignored (must not overwrite active p2 state)
        p1Deferred.resolve(jsonResponse(makeBayesianSample({ system_name: 'STALE_P1', apj_latex: '% stale' })));
        await flushAsync(20);
        assert.equal((modal as unknown as { result: unknown }).result, null);

        // Resolve p2
        p2Deferred.resolve(
          jsonResponse(
            makeBayesianSample({
              system_name: 'P2_SYSTEM',
              apj_latex: '% p2 apj table',
              cloudy_model_label: 999,
              evidence_summary: {
                ...makeBayesianSample().evidence_summary,
                delta_ln_z_two_vs_one: 2.34,
                delta_ln_z_two_vs_one_err: 0.25,
                verdict_summary: 'Strong P2',
                models: [{ model_id: 'm1', model_label: 123, delta_ln_z: 0, ln_z_err: 0.1, posterior_prob: 0.9 }],
              },
            }),
          ),
        );
        await flushAsync(20);
        assert.equal(modal.el.querySelector('[data-slot="latex-pre"]')?.textContent, '% p2 apj table');

        // Snapshot copyLatex while switching to p_empty concurrently
        const copyP = (modal as unknown as { copyLatex: () => Promise<void> }).copyLatex();

        // Calling open with unknown ID resolving to fallback p1 would switch from p2 -> p1,
        // whereas calling open with unknown ID when already on p1 must not reset/refetch.
        // First switch to p_empty: clears bfBadgeEl, bfVerdictEl, latexPreEl, and all 4 canvases.
        for (const k of Object.keys(fillRectCalls)) fillRectCalls[k] = 0;
        await modal.open('p_empty');
        assert.equal(inferCalls, 2); // empty preset returns early without fetching
        assert.equal(modal.el.querySelector('[data-slot="bf-badge"]')?.textContent?.includes('--'), true);
        assert.ok(
          (modal.el.querySelector('[data-slot="bf-verdict"]')?.textContent ?? '').includes('Run inference'),
        );
        assert.ok(
          (modal.el.querySelector('[data-slot="latex-pre"]')?.textContent ?? '').includes('Run MCMC inference'),
        );
        for (const name of ['corner', 'predictive', 'evidence', 'chains']) {
          assert.ok((fillRectCalls[name] ?? 0) >= 1, `expected ${name} canvas cleared on empty preset switch`);
        }

        // Resolve clipboard after p_empty cleared this.result -> must not throw on system_name
        clipDeferred.resolve();
        await copyP;
        assert.ok(notices.some((n) => n.msg === 'Copied ApJ LaTeX table' && n.sub === 'P2_SYSTEM'));

        // Switch to p1 (resolved) then call open('unknown_id') which falls back to presets[0] ('p1') -> no reset/refetch
        await modal.open('p1');
        assert.equal(inferCalls, 3);
        await modal.open('unknown_id');
        assert.equal(inferCalls, 3);
      } finally {
        modal.destroy();
        Object.defineProperty(navigator, 'clipboard', { value: origClipboard, configurable: true });
        globalThis.fetch = origFetch;
      }
    });
  });
});

describe('BlindFinderModal offline hardening', () => {
  it('links tabs and tabpanel via ARIA, exposes aria-pressed on toggle chips, and restores focus on Escape', async () => {
    await withDom(async ({ window, document }) => {
      const origFetch = globalThis.fetch;
      const blindDeferred = deferred<Response>();
      let failCold = false;
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith('/api/spectra/blind-find')) {
          if (failCold) return jsonResponse({ error: 'cold fail' }, 500);
          return blindDeferred.promise;
        }
        if (url.endsWith('/api/spectra/finder-export')) {
          return jsonResponse({ csv: 'a,b', latex: '% tex', filename_csv: 'a.csv', filename_tex: 'a.tex' });
        }
        return jsonResponse({ error: 'unexpected' }, 500);
      }) as typeof fetch;

      const opener = document.createElement('button');
      opener.textContent = 'Open Finder';
      document.body.appendChild(opener);
      opener.focus();

      const modal = new BlindFinderModal({});
      document.body.appendChild(modal.el);

      try {
        // Pre-open shell already owns #bf-tabpanel so aria-controls is never dangling
        assert.ok(modal.el.querySelector('#bf-tabpanel'));

        modal.open();
        // Cold loading state wraps skeleton inside #bf-tabpanel
        const loadingPanel = modal.el.querySelector('#bf-tabpanel');
        assert.equal(loadingPanel?.getAttribute('role'), 'tabpanel');
        assert.equal(loadingPanel?.getAttribute('aria-labelledby'), 'bf-tab-continuum');

        blindDeferred.resolve(jsonResponse(makeBlindFindSample()));
        await flushAsync(20);

        const tabs = Array.from(modal.el.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
        assert.equal(tabs.length, 4);
        for (const tab of tabs) {
          assert.equal(tab.getAttribute('aria-controls'), 'bf-tabpanel');
          assert.ok(tab.id);
        }
        const panel = modal.el.querySelector('#bf-tabpanel');
        assert.equal(panel?.getAttribute('role'), 'tabpanel');
        assert.equal(panel?.getAttribute('aria-labelledby'), 'bf-tab-continuum');

        // Navigate to deblend tab via keyboard -> check aria-pressed on doublet chip
        tabs[0].focus();
        tabs[2].click();
        assert.equal(modal.el.querySelector('#bf-tabpanel')?.getAttribute('aria-labelledby'), 'bf-tab-deblend');
        const doubletChip = modal.el.querySelector<HTMLButtonElement>('[data-deblend-pair]');
        assert.equal(doubletChip?.getAttribute('aria-pressed'), 'true');

        // Export tab preview chips expose aria-pressed
        tabs[3].click();
        const latexChip = modal.el.querySelector<HTMLButtonElement>('[data-preview-mode="latex"]');
        const csvChip = modal.el.querySelector<HTMLButtonElement>('[data-preview-mode="csv"]');
        assert.equal(latexChip?.getAttribute('aria-pressed'), 'true');
        assert.equal(csvChip?.getAttribute('aria-pressed'), 'false');

        document.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }) as unknown as Event,
        );
        assert.equal(modal.isOpen(), false);
        await flushAsync(15);
        assert.equal(document.activeElement === opener, true);

        // Cold error state also preserves #bf-tabpanel
        (modal as unknown as { result: unknown }).result = null;
        failCold = true;
        await (modal as unknown as { runBlindFind: () => Promise<void> }).runBlindFind();
        const errPanel = modal.el.querySelector('#bf-tabpanel');
        assert.equal(errPanel?.getAttribute('role'), 'tabpanel');
        assert.ok(errPanel?.querySelector('[role="alert"]'));
      } finally {
        modal.destroy();
        globalThis.fetch = origFetch;
      }
    });
  });

  it('reruns blind-find when reopened with a different preset, rejects 0-byte uploads, catches readAsText throw, and ignores empty range input', async () => {
    await withDom(async ({ window, document }) => {
      const origFetch = globalThis.fetch;
      const origFR = window.FileReader;
      const origGlobalFR = globalThis.FileReader;
      const presetsSeen: string[] = [];

      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith('/api/spectra/blind-find')) {
          const parsed = JSON.parse(String(init?.body ?? '{}')) as { preset?: string };
          presetsSeen.push(parsed.preset ?? '');
          return jsonResponse(makeBlindFindSample());
        }
        return jsonResponse({ csv: 'a,b', latex: '% tex', filename_csv: 'a.csv', filename_tex: 'a.tex' });
      }) as typeof fetch;

      class ThrowingFileReader {
        onload: (() => void) | null = null;
        onerror: (() => void) | null = null;
        onabort: (() => void) | null = null;
        readAsText() {
          throw new Error(`disk failure ${SCRIPT_PAYLOAD}`);
        }
        abort() {}
      }
      Object.defineProperty(window, 'FileReader', { value: ThrowingFileReader, configurable: true, writable: true });
      globalThis.FileReader = ThrowingFileReader as unknown as typeof FileReader;

      const notices: Array<{ msg: string; sub?: string }> = [];
      const modal = new BlindFinderModal({ onNotify: (msg, sub) => notices.push({ msg, sub }) });
      document.body.appendChild(modal.el);

      try {
        modal.open('cos_ovi_civ');
        await flushAsync(20);
        modal.close();

        // Reopen with a different preset must trigger a fresh blind-find fetch
        modal.open('hires_mgii_feii');
        await flushAsync(20);
        assert.deepEqual(presetsSeen, ['cos_ovi_civ', 'hires_mgii_feii']);

        // Out-of-range range input clamps cleanly and preserves valid finite state
        const sigmaInp = modal.el.querySelector<HTMLInputElement>('[data-input="sigma"]')!;
        sigmaInp.value = '5.5';
        sigmaInp.dispatchEvent(new window.Event('input') as unknown as Event);
        assert.equal((modal as unknown as { sigmaThresh: number }).sigmaThresh, 5.5);
        sigmaInp.value = '99';
        sigmaInp.dispatchEvent(new window.Event('input') as unknown as Event);
        assert.equal((modal as unknown as { sigmaThresh: number }).sigmaThresh, 8.0);

        const fileInput = modal.el.querySelector<HTMLInputElement>('[data-slot="file-input"]')!;
        const setFiles = (files: Array<{ name: string; size: number }>) => {
          Object.defineProperty(fileInput, 'files', { value: files, configurable: true });
          fileInput.dispatchEvent(new window.Event('change') as unknown as Event);
        };

        // Zero-byte upload rejected early
        setFiles([{ name: 'empty.csv', size: 0 }]);
        assert.ok(notices.some((n) => n.msg === 'Upload rejected' && (n.sub ?? '').includes('empty')));

        // Synchronous readAsText throw handled & escaped cleanly
        setFiles([{ name: 'boom.csv', size: 120 }]);
        assert.ok(notices.some((n) => n.msg === 'Upload failed'));
        assert.ok(!modal.el.querySelector('[data-slot="status"]')!.innerHTML.includes(SCRIPT_PAYLOAD));
      } finally {
        modal.destroy();
        Object.defineProperty(window, 'FileReader', { value: origFR, configurable: true, writable: true });
        globalThis.FileReader = origGlobalFR;
        globalThis.fetch = origFetch;
      }
    });
  });

  it('reuses in-flight export request, reports empty exports, clears stale deblend on error, and rejects array JSON responses', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      const exportDeferred = deferred<Response>();
      let exportCalls = 0;
      let deblendMode: 'fail' | 'array' = 'fail';

      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith('/api/spectra/blind-find')) return jsonResponse(makeBlindFindSample());
        if (url.endsWith('/api/spectra/finder-export')) {
          exportCalls += 1;
          return exportDeferred.promise;
        }
        if (url.endsWith('/api/spectra/auto-deblend')) {
          if (deblendMode === 'array') return jsonResponse([]);
          return jsonResponse({ error: `Bad deblend ${SCRIPT_PAYLOAD}` }, 500);
        }
        return jsonResponse({ error: 'unexpected' }, 500);
      }) as typeof fetch;

      const notices: Array<{ msg: string; sub?: string }> = [];
      const modal = new BlindFinderModal({ onNotify: (msg, sub) => notices.push({ msg, sub }) });
      document.body.appendChild(modal.el);

      try {
        modal.open();
        await flushAsync(20);
        assert.equal(exportCalls, 1);

        // Switching to Export tab while refreshExportBundle is in-flight must NOT duplicate it
        modal.el.querySelector<HTMLButtonElement>('[data-tab="export"]')?.click();
        assert.equal(exportCalls, 1);

        // Clicking copy-csv awaits the same in-flight promise, and empty csv notifies cleanly
        modal.el.querySelector<HTMLButtonElement>('[data-export-action="copy-csv"]')?.click();
        assert.equal(exportCalls, 1);
        exportDeferred.resolve(jsonResponse({ csv: '', latex: '', filename_csv: 'a.csv', filename_tex: 'a.tex' }));
        await flushAsync(20);
        assert.ok(notices.some((n) => n.msg === 'Export unavailable' && (n.sub ?? '').includes('empty')));

        // Failing deblend clears both stale deblend and stale exportBundle, and renders inline role="alert" with escaped error
        (modal as unknown as { exportBundle: unknown }).exportBundle = {
          csv: 'stale,csv',
          latex: '% stale tex',
          filename_csv: 'stale.csv',
          filename_tex: 'stale.tex',
        };
        await (modal as unknown as { deblendSystem: (i: number) => Promise<void> }).deblendSystem(0);
        assert.equal((modal as unknown as { deblend: unknown }).deblend, null);
        assert.equal((modal as unknown as { exportBundle: unknown }).exportBundle, null);
        const alert = modal.el.querySelector('[role="alert"]');
        assert.ok(alert);
        assert.ok(!alert!.innerHTML.includes(SCRIPT_PAYLOAD));

        // Array JSON response from auto-deblend is rejected cleanly
        deblendMode = 'array';
        await (modal as unknown as { deblendSystem: (i: number) => Promise<void> }).deblendSystem(0);
        assert.equal((modal as unknown as { exportBundle: unknown }).exportBundle, null);
        assert.ok((modal.el.querySelector('[role="alert"]')?.textContent ?? '').includes('HTTP 200'));
      } finally {
        modal.destroy();
        globalThis.fetch = origFetch;
      }
    });
  });

  it('survives null entries and non-string fields across tables, saturation check, and all 3 canvases, and aborts listeners on destroy', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      globalThis.fetch = (async () => jsonResponse([])) as typeof fetch;

      let closeCount = 0;
      const modal = new BlindFinderModal({
        onClose: () => {
          closeCount += 1;
        },
      });
      document.body.appendChild(modal.el);

      try {
        const malformed = makeBlindFindSample({
          matched_filter: {
            snr_profile: [0.5, 5.2, 0.2],
            best_scale_kms: [25, 25, 25],
            filter_scales_kms: [25],
            sigma_thresh: 4.0,
            detections: [null, { index: Number.NaN, lambda_obs_a: 1220, significance_sigma: 5.2 }],
          },
          systems: [
            null,
            {
              ...makeBlindFindSample().systems[0],
              rank: Number.NaN,
              matched_line_count: Number.NaN,
              distinct_ion_count: Number.NaN,
              doublet_checks: [null, makeBlindFindSample().systems[0].doublet_checks[0]],
              matched_lines: [null, { ion: 99, label: SCRIPT_PAYLOAD, lambda_obs_a: 1220 }],
            },
          ],
          top_deblend: {
            ...makeBlindFindSample().top_deblend,
            ion: 123,
            optimal_n_comp: Number.NaN,
            bic_curve: [null, makeBlindFindSample().top_deblend.bic_curve[0]],
            components: [null, { index: Number.NaN, log10_n_cm2: 14.5, b_kms: 20, v_center_kms: 0 }],
            transitions: [null, { ...makeBlindFindSample().top_deblend.transitions[0], label: 456 }],
          },
        });

        const m = modal as unknown as {
          result: unknown;
          deblend: unknown;
          activeTab: string;
          renderMain: () => void;
          drawContinuumAndSnrCanvas: (r: unknown) => void;
          drawVoigtFitCanvas: (d: unknown) => void;
          drawBicCurveCanvas: (d: unknown) => void;
        };
        m.result = malformed;
        m.deblend = malformed.top_deblend;

        for (const tab of ['continuum', 'ranker', 'deblend', 'export']) {
          m.activeTab = tab;
          assert.doesNotThrow(() => m.renderMain());
          const html = modal.el.querySelector('[data-slot="main"]')!.innerHTML;
          assert.ok(!html.includes(SCRIPT_PAYLOAD));
          assert.ok(!html.includes(IMG_PAYLOAD));
          assert.ok(!html.includes('NaN comp'));
        }

        m.activeTab = 'continuum';
        m.renderMain();
        stubCanvas(modal.el.querySelector<HTMLCanvasElement>('[data-canvas="continuum"]')!);
        assert.doesNotThrow(() => m.drawContinuumAndSnrCanvas(malformed));

        m.activeTab = 'deblend';
        m.renderMain();
        stubCanvas(modal.el.querySelector<HTMLCanvasElement>('[data-canvas="voigt-fit"]')!);
        stubCanvas(modal.el.querySelector<HTMLCanvasElement>('[data-canvas="bic-curve"]')!);
        assert.doesNotThrow(() => {
          m.drawVoigtFitCanvas(malformed.top_deblend);
          m.drawBicCurveCanvas(malformed.top_deblend);
        });

        // Listeners aborted after destroy
        modal.destroy();
        const before = closeCount;
        modal.el.querySelector<HTMLButtonElement>('[data-action="close"]')?.click();
        assert.equal(closeCount, before);
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });
});
