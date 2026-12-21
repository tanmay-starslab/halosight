import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { BayesianAbsorberModal } from '../components/BayesianAbsorberModal';
import { BlindFinderModal } from '../components/BlindFinderModal';
import { withDom } from '../test/domHarness';
import type { CosmicObject, IonSpectrum } from '../types';

const LT = String.fromCharCode(60);
const SCRIPT_XSS = `${LT}script>alert(1)${LT}/script>`;
const IMG_XSS = `${LT}img src=x onerror=alert(1)>`;

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function makeStubCanvasContext(): {
  ctx: CanvasRenderingContext2D;
  calls: Array<{ fn: string; args: unknown[] }>;
} {
  const calls: Array<{ fn: string; args: unknown[] }> = [];
  const noop = () => {};
  const ctx = {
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
    moveTo: (...args: unknown[]) => calls.push({ fn: 'moveTo', args }),
    lineTo: (...args: unknown[]) => calls.push({ fn: 'lineTo', args }),
    stroke: noop,
    fill: noop,
    fillRect: (...args: unknown[]) => calls.push({ fn: 'fillRect', args }),
    strokeRect: noop,
    arc: (...args: unknown[]) => calls.push({ fn: 'arc', args }),
    roundRect: noop,
    setLineDash: noop,
    setTransform: noop,
    translate: noop,
    rotate: noop,
    scale: noop,
    drawImage: noop,
    fillText: (...args: unknown[]) => calls.push({ fn: 'fillText', args }),
    measureText: (txt: string) => ({ width: txt.length * 6 }),
    createImageData: (w: number, h: number) => ({
      data: new Uint8ClampedArray(w * h * 4),
      width: w,
      height: h,
    }),
    putImageData: noop,
  };
  return { ctx: ctx as unknown as CanvasRenderingContext2D, calls };
}

function stubCanvasForElement(canvas: HTMLCanvasElement) {
  const stub = makeStubCanvasContext();
  canvas.getContext = (() => stub.ctx) as unknown as typeof canvas.getContext;
  canvas.getBoundingClientRect = () =>
    ({
      left: 0,
      top: 0,
      right: 640,
      bottom: 420,
      width: 640,
      height: 420,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    }) as DOMRect;
  return stub;
}

function makeBlindFindPayload(overrides: Record<string, unknown> = {}) {
  return {
    source_id: 'src-1',
    object_name: 'PG 1116+215',
    instrument: 'HST/COS',
    resolving_power: 18000,
    wave_a: [1200, 1210, Number.NaN, 1230, 1240],
    flux_raw: [1.0, Number.NaN, 0.4, Number.POSITIVE_INFINITY, 1.0],
    flux_err: [0.05, 0.05, 0.05, 0.05, 0.05],
    continuum: {
      continuum: [1.0, 1.0, Number.NaN, 1.0, 1.0],
      continuum_err: [0.02, Number.NaN, 0.02, 0.02, 0.02],
      flux_norm: [1.0, 1.0, 0.4, 1.0, 1.0],
      flux_norm_err: [0.05, 0.05, 0.05, 0.05, 0.05],
      kept_mask: [true, true, false, true, true],
      poly_order: 3,
      iterations: 2,
      kept_fraction: Number.NaN,
      continuum_chi2_red: Number.NaN,
      continuum_rms: 0.04,
    },
    matched_filter: {
      snr_profile: [0.2, Number.NaN, 6.5, Number.POSITIVE_INFINITY, 0.1],
      best_scale_kms: [25, 25, 25, 25, 25],
      filter_scales_kms: [10, 25, 50],
      sigma_thresh: 4.0,
      detections: [
        {
          index: 0,
          lambda_obs_a: Number.NaN,
          lambda_err_a: 0.02,
          lambda_min_a: 1215,
          lambda_max_a: 1217,
          pix_start: 1,
          pix_end: 3,
          significance_sigma: Number.NaN,
          best_scale_kms: 25,
          ew_obs_a: 0.25,
          ew_obs_err_a: Number.POSITIVE_INFINITY,
          fwhm_a: 0.3,
          fwhm_kms: 45,
          v_min_kms: -40,
          v_max_kms: 40,
          flux_min: 0.2,
          peak_tau_a: 1.5,
        },
      ],
    },
    systems: [
      {
        rank: 1,
        z_abs: Number.NaN,
        z_err: Number.NaN,
        score: Number.POSITIVE_INFINITY,
        confidence: 'Confirmed',
        primary_ion: 'OVI',
        primary_doublet_label: `OVI ${SCRIPT_XSS}`,
        primary_line_ids: ['OVI_1032', 'OVI_1038'],
        matched_line_count: 2,
        distinct_ion_count: 1,
        rms_delta_v_kms: Number.NaN,
        combined_significance: Number.NaN,
        doublet_checks: [
          {
            doublet_name: 'O VI 1032/1038',
            ion: 'OVI',
            strong_line_id: 'OVI_1032',
            weak_line_id: 'OVI_1038',
            ew_ratio: Number.NaN,
            ew_ratio_err: 0.1,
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
            label: `O VI ${IMG_XSS}`,
            lambda_rest_a: 1031.93,
            lambda_expected_a: Number.NaN,
            lambda_obs_a: Number.NaN,
            delta_v_kms: Number.NaN,
            significance_sigma: 6.2,
            ew_rest_ma: Number.NaN,
            ew_rest_err_ma: 10,
          },
        ],
      },
    ],
    top_deblend: {
      object_name: 'PG 1116+215',
      ion: 'OVI',
      redshift: Number.NaN,
      line_ids: [`OVI_1032${IMG_XSS}`, 'OVI_1038'],
      resolving_power: 18000,
      optimal_n_comp: 1,
      delta_bic_threshold: 6.0,
      n_pix: 40,
      chi2: 38.2,
      chi2_red: Number.NaN,
      bic: Number.NaN,
      aic: 44.0,
      log10_n_total: Number.NaN,
      log10_n_total_err: 0.08,
      converged: true,
      bic_curve: [
        {
          n_comp: 1,
          chi2: 38.2,
          chi2_red: 1.0,
          bic: Number.NaN,
          aic: 44,
          delta_bic: Number.NaN,
          converged: true,
          selected: true,
        },
        {
          n_comp: 2,
          chi2: 36.1,
          chi2_red: 1.05,
          bic: 52.0,
          aic: 46,
          delta_bic: Number.POSITIVE_INFINITY,
          converged: true,
          selected: false,
        },
      ],
      components: [
        {
          index: 1,
          z_comp: Number.NaN,
          v_center_kms: Number.NaN,
          v_err_kms: 1.2,
          log10_n_cm2: Number.NaN,
          log_n_err_dex: 0.08,
          b_kms: Number.NaN,
          b_err_kms: 2.0,
          ew_rest_ma: Number.NaN,
          ew_rest_err_ma: 5.0,
        },
      ],
      transitions: [
        {
          line_id: 'OVI_1032',
          label: 'O VI 1032',
          lambda_rest_a: 1031.93,
          f_osc: 0.1325,
          gamma_s: 4.1e8,
          vel_kms: [-100, Number.NaN, 0, 100],
          flux_obs: [1.0, 0.5, Number.NaN, 1.0],
          flux_err: [0.05, 0.05, 0.05, 0.05],
          model_flux: [1.0, Number.POSITIVE_INFINITY, 0.4, 1.0],
          residuals_sigma: [0.0, Number.NaN, 0.2, 0.0],
          component_fluxes: [[1.0, 0.4, Number.NaN, 1.0]],
        },
      ],
      elapsed_ms: Number.NaN,
    },
    elapsed_ms: Number.NaN,
    ...overrides,
  };
}

function makeBayesianResult(overrides: Record<string, unknown> = {}) {
  return {
    system_name: `System ${SCRIPT_XSS}`,
    redshift: Number.NaN,
    cloudy_model: 'c23-fg20',
    cloudy_model_label: `c23.01 ${IMG_XSS}`,
    cloudy_provenance: 'test',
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
        median: -3.2,
        mean: -3.2,
        std: 0.2,
        p16: -3.4,
        p84: -3.0,
        p025: -3.6,
        p975: -2.8,
        map_value: Number.NaN,
        r_hat: Number.NaN,
        ess: Number.NaN,
        tau_int: 4.0,
        kde_x: [-4.0, Number.NaN, -3.2, -2.4],
        kde_y: [0.1, 0.5, Number.NaN, 0.1],
        hist_edges: [Number.NaN, Number.NaN],
        hist_counts: [0.2, Number.NaN, 0.8],
      },
      {
        key: 'log_z',
        label: '[Z/H]',
        latex_label: '[Z/H]',
        unit: 'dex',
        is_derived: false,
        median: Number.NaN,
        mean: -0.5,
        std: 0.3,
        p16: -0.8,
        p84: -0.2,
        p025: -1.1,
        p975: 0.1,
        map_value: -0.5,
        r_hat: 1.01,
        ess: 250,
        tau_int: 3.0,
        kde_x: [-1.2, -0.5, 0.2],
        kde_y: [0.1, 0.9, 0.1],
        hist_edges: [-1.2, 0.2],
        hist_counts: [0.3, 0.9, 0.2],
      },
    ],
    extra_derived: [],
    corner_pairs: [
      {
        row_idx: 1,
        col_idx: 0,
        x_key: 'log_nh',
        y_key: 'log_z',
        nx: 2,
        ny: 2,
        x_min: -4.0,
        x_max: -2.4,
        y_min: -1.2,
        y_max: 0.2,
        density: [0.1, Number.NaN, 0.8, Number.POSITIVE_INFINITY],
        level_68: 0.5,
        level_95: 0.2,
        corr_r: Number.NaN,
      },
    ],
    scatter_samples: [
      [-3.2, Number.NaN],
      [Number.POSITIVE_INFINITY, -0.5],
      [-3.1, -0.4],
    ],
    traces: [
      {
        key: 'log_nh',
        label: 'log n_H',
        step_indices: [0, 1, 2],
        chains: [[-3.1, Number.NaN, -3.3], [Number.POSITIVE_INFINITY, -3.2, -3.1]],
      },
    ],
    predictive_checks: [
      {
        ion: 'HI',
        label: `H I ${SCRIPT_XSS}`,
        obs_log_n: Number.NaN,
        obs_sigma: Number.NaN,
        flag: 'detection',
        pred_median: Number.NaN,
        pred_p16: 16.0,
        pred_p84: 17.0,
        pred_p025: Number.NaN,
        pred_p975: 18.0,
        pred_map: 16.5,
        residual_sigma: Number.NaN,
        satisfied: true,
        phase2_median: Number.NaN,
      },
      {
        ion: 'OVI',
        label: 'O VI',
        obs_log_n: 13.5,
        obs_sigma: 0.15,
        flag: 'upper_limit',
        pred_median: 13.1,
        pred_p16: 12.8,
        pred_p84: 13.3,
        pred_p025: 12.5,
        pred_p975: 13.6,
        pred_map: 13.0,
        residual_sigma: 0.4,
        satisfied: true,
      },
    ],
    diagnostics: {
      n_walkers: 40,
      n_burn: 100,
      n_steps: 200,
      n_samples_total: 4000,
      acceptance_fraction: Number.NaN,
      max_r_hat: Number.NaN,
      min_ess: Number.NaN,
      max_tau_int: 4.0,
      converged: false,
      log_likelihood_map: -1.5,
      chi2_detections_map: 3.0,
      n_detections: 1,
      n_upper_limits: 1,
      n_lower_limits: 0,
    },
    evidence_summary: {
      system_name: 'Test',
      redshift: 0.22,
      reference_model_id: 'm1',
      best_model_id: 'm1',
      best_model_label: 'Single-Phase PIE',
      delta_ln_z_two_vs_one: Number.NaN,
      delta_ln_z_two_vs_one_err: Number.NaN,
      verdict_summary: `Verdict ${IMG_XSS}`,
      models: [
        {
          model_id: 'm1',
          model_label: `Model ${SCRIPT_XSS}`,
          cloudy_model: 'c23-fg20',
          model_kind: 'single_phase_pie',
          n_params: 4,
          n_live: 100,
          n_iterations: 400,
          ln_z: Number.NaN,
          ln_z_err: Number.NaN,
          information_h: 3.0,
          log_l_max: -1.2,
          delta_ln_z: Number.NaN,
          posterior_prob: Number.NaN,
          jeffreys_verdict: `Strong ${IMG_XSS}`,
        },
      ],
      elapsed_ms: Number.NaN,
    },
    apj_latex: '% test table',
    csv: 'param,val\nlog_nh,-3.2\n',
    elapsed_ms: Number.NaN,
    ...overrides,
  };
}

describe('BlindFinderModal hardening', () => {
  it('closes on Escape, ignores prevented backdrop clicks, guards reopen after destroy, and marks buttons type="button"', async () => {
    await withDom(async ({ window, document }) => {
      const origFetch = globalThis.fetch;
      globalThis.fetch = (async () => jsonResponse({ error: 'offline' }, 503)) as typeof fetch;

      let closeCount = 0;
      const modal = new BlindFinderModal({ onClose: () => (closeCount += 1) });
      document.body.appendChild(modal.el);

      try {
        for (const btn of modal.el.querySelectorAll<HTMLButtonElement>('.bf-tab-btn, [data-action="close"]')) {
          assert.equal(btn.getAttribute('type'), 'button');
        }

        modal.open();
        assert.equal(modal.isOpen(), true);
        assert.equal(modal.el.getAttribute('aria-hidden'), 'false');

        // Prevented backdrop click must not close modal
        const preventedClick = new window.MouseEvent('click', { bubbles: true, cancelable: true });
        preventedClick.preventDefault();
        modal.el.dispatchEvent(preventedClick as unknown as Event);
        assert.equal(modal.isOpen(), true);

        // Escape closes modal via ModalFocusTrap
        document.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }) as unknown as Event,
        );
        assert.equal(modal.isOpen(), false);
        assert.equal(modal.el.getAttribute('aria-hidden'), 'true');
        assert.equal(closeCount, 1);

        // Unprevented backdrop click closes when open
        modal.open();
        assert.equal(modal.isOpen(), true);
        modal.el.dispatchEvent(
          new window.MouseEvent('click', { bubbles: true, cancelable: true }) as unknown as Event,
        );
        assert.equal(modal.isOpen(), false);
        assert.equal(closeCount, 2);

        // Reopen after destroy is a no-op
        modal.destroy();
        modal.open();
        assert.equal(modal.isOpen(), false);
        assert.equal(modal.el.isConnected, false);
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });

  it('clamps slider bounds, ignores non-finite values, rejects oversized/empty uploads, and aborts active FileReader on close', async () => {
    await withDom(async ({ window, document }) => {
      const origFetch = globalThis.fetch;
      const origFileReader = window.FileReader;
      const origGlobalFileReader = globalThis.FileReader;
      let fetchCount = 0;
      globalThis.fetch = (async () => {
        fetchCount += 1;
        return jsonResponse(makeBlindFindPayload());
      }) as typeof fetch;

      type FakeReaderHandle = { triggerLoad: (text: string) => void };
      let abortedReaders = 0;
      const readerState: { last: FakeReaderHandle | null } = { last: null };
      class FakeFileReader {
        onload: (() => void) | null = null;
        onerror: (() => void) | null = null;
        onabort: (() => void) | null = null;
        result: string | null = null;
        readAsText() {
          readerState.last = {
            triggerLoad: (text: string) => {
              this.result = text;
              this.onload?.();
            },
          };
        }
        abort() {
          abortedReaders += 1;
          this.onabort?.();
        }
      }
      Object.defineProperty(window, 'FileReader', {
        value: FakeFileReader,
        configurable: true,
        writable: true,
      });
      globalThis.FileReader = FakeFileReader as unknown as typeof FileReader;

      const notices: Array<{ msg: string; sub?: string }> = [];
      const modal = new BlindFinderModal({
        onNotify: (msg, sub) => notices.push({ msg, sub }),
      });
      document.body.appendChild(modal.el);

      try {
        modal.open();
        await Promise.resolve();

        const sigmaInp = modal.el.querySelector<HTMLInputElement>('[data-input="sigma"]')!;
        sigmaInp.value = '99';
        sigmaInp.dispatchEvent(new window.Event('input') as unknown as Event);
        assert.equal((modal as unknown as { sigmaThresh: number }).sigmaThresh, 8.0);
        assert.equal(sigmaInp.value, '8');

        const polyInp = modal.el.querySelector<HTMLInputElement>('[data-input="poly"]')!;
        polyInp.value = '0';
        polyInp.dispatchEvent(new window.Event('input') as unknown as Event);
        assert.equal((modal as unknown as { polyOrder: number }).polyOrder, 1);

        const maxCompInp = modal.el.querySelector<HTMLInputElement>('[data-input="maxcomp"]')!;
        maxCompInp.value = '12';
        maxCompInp.dispatchEvent(new window.Event('input') as unknown as Event);
        assert.equal((modal as unknown as { maxComponents: number }).maxComponents, 6);

        const dbicInp = modal.el.querySelector<HTMLInputElement>('[data-input="dbic"]')!;
        dbicInp.value = '-5';
        dbicInp.dispatchEvent(new window.Event('input') as unknown as Event);
        assert.equal((modal as unknown as { deltaBicThreshold: number }).deltaBicThreshold, 4.0);

        const fileInput = modal.el.querySelector<HTMLInputElement>('[data-slot="file-input"]')!;
        const setFiles = (files: Array<{ name: string; size: number }>) => {
          Object.defineProperty(fileInput, 'files', { value: files, configurable: true });
          fileInput.dispatchEvent(new window.Event('change') as unknown as Event);
        };

        // Oversized upload rejected
        setFiles([{ name: 'huge.csv', size: 17 * 1024 * 1024 }]);
        assert.ok(notices.some((n) => n.msg === 'Upload rejected' && (n.sub ?? '').includes('16 MB')));

        // Pending FileReader is aborted on close and late onload is ignored
        const countBefore = fetchCount;
        setFiles([{ name: 'valid.csv', size: 100 }]);
        assert.ok(readerState.last);
        modal.close();
        assert.equal(abortedReaders, 1);
        readerState.last.triggerLoad('1200 1.0\n1201 0.5\n');
        assert.equal(fetchCount, countBefore);
      } finally {
        modal.destroy();
        Object.defineProperty(window, 'FileReader', {
          value: origFileReader,
          configurable: true,
          writable: true,
        });
        globalThis.FileReader = origGlobalFileReader;
        globalThis.fetch = origFetch;
      }
    });
  });

  it('aborts export fetches on close, rejects out-of-range deblend indices, escapes HTML, and handles NaN/Inf in UI and canvases', async () => {
    await withDom(async ({ window, document }) => {
      const origFetch = globalThis.fetch;
      const exportDeferred = deferred<Response>();
      const exportSignals: AbortSignal[] = [];
      let deblendFetches = 0;

      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith('/api/spectra/blind-find')) {
          return jsonResponse(makeBlindFindPayload());
        }
        if (url.endsWith('/api/spectra/finder-export')) {
          if (init?.signal) exportSignals.push(init.signal);
          return exportDeferred.promise;
        }
        if (url.endsWith('/api/spectra/auto-deblend')) {
          deblendFetches += 1;
          return jsonResponse({ error: `Bad ${SCRIPT_XSS}` }, 400);
        }
        return jsonResponse({ error: 'unexpected' }, 500);
      }) as typeof fetch;

      const modal = new BlindFinderModal({});
      document.body.appendChild(modal.el);

      try {
        modal.open();
        await (modal as unknown as { runBlindFind: () => Promise<void> }).runBlindFind();

        const mainHtml = modal.el.querySelector('[data-slot="main"]')!.innerHTML;
        assert.ok(!mainHtml.includes(SCRIPT_XSS), 'raw script tag must never appear in BlindFinderModal HTML');
        assert.ok(!mainHtml.includes(IMG_XSS), 'raw img tag must never appear in BlindFinderModal HTML');
        assert.ok(!mainHtml.includes('>NaN<'), 'NaN must be formatted safely');

        // Exercise canvas drawing with NaN/Inf values
        const contCanvas = modal.el.querySelector<HTMLCanvasElement>('[data-canvas="continuum"]')!;
        stubCanvasForElement(contCanvas);
        const res = (modal as unknown as { result: unknown }).result;
        const deb = (modal as unknown as { deblend: unknown }).deblend;
        assert.doesNotThrow(() =>
          (modal as unknown as { drawContinuumAndSnrCanvas: (r: unknown) => void }).drawContinuumAndSnrCanvas(res),
        );

        // Switch to ranker & deblend tabs cleanly
        modal.el.querySelector<HTMLButtonElement>('[data-tab="ranker"]')?.click();
        assert.ok(!modal.el.querySelector('[data-slot="main"]')!.innerHTML.includes(SCRIPT_XSS));

        modal.el.querySelector<HTMLButtonElement>('[data-tab="deblend"]')?.click();
        const vfCanvas = modal.el.querySelector<HTMLCanvasElement>('[data-canvas="voigt-fit"]')!;
        const bicCanvas = modal.el.querySelector<HTMLCanvasElement>('[data-canvas="bic-curve"]')!;
        stubCanvasForElement(vfCanvas);
        stubCanvasForElement(bicCanvas);
        assert.doesNotThrow(() => {
          (modal as unknown as { drawVoigtFitCanvas: (d: unknown) => void }).drawVoigtFitCanvas(deb);
          (modal as unknown as { drawBicCurveCanvas: (d: unknown) => void }).drawBicCurveCanvas(deb);
        });

        // Invalid deblendSystem indices must be ignored
        await (modal as unknown as { deblendSystem: (i: number) => Promise<void> }).deblendSystem(-1);
        await (modal as unknown as { deblendSystem: (i: number) => Promise<void> }).deblendSystem(99);
        await (modal as unknown as { deblendSystem: (i: number) => Promise<void> }).deblendSystem(0.5);
        assert.equal(deblendFetches, 0);

        // Close aborts in-flight export fetch, and reopening on Export tab restarts it cleanly
        assert.ok(exportSignals.length >= 1);
        modal.el.querySelector<HTMLButtonElement>('[data-tab="export"]')?.click();
        assert.ok(
          modal.el.querySelector('[data-slot="main"]')!.innerHTML.includes('Generating publication line list'),
        );
        modal.close();
        assert.equal(exportSignals[0].aborted, true);
        exportDeferred.resolve(jsonResponse({ csv: 'a,b', latex: 'tex', filename_csv: 'a.csv', filename_tex: 'a.tex' }));
        await Promise.resolve();
        assert.equal((modal as unknown as { exportBundle: unknown }).exportBundle, null);

        // Reopen with existing result on Export tab -> restarts refreshExportBundle() instead of staying stuck on skeleton
        const signalsBeforeReopen = exportSignals.length;
        const reopenExportDeferred = deferred<Response>();
        globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = String(input);
          if (url.endsWith('/api/spectra/finder-export')) {
            if (init?.signal) exportSignals.push(init.signal);
            return reopenExportDeferred.promise;
          }
          return jsonResponse(makeBlindFindPayload());
        }) as typeof fetch;

        modal.open();
        assert.equal(exportSignals.length, signalsBeforeReopen + 1);
        reopenExportDeferred.resolve(
          jsonResponse({
            csv: 'reopened_col,val',
            latex: '\\begin{deluxetable*}',
            filename_csv: 'reopened.csv',
            filename_tex: 'reopened.tex',
          }),
        );
        await new Promise((r) => setTimeout(r, 0));
        assert.ok((modal as unknown as { exportBundle: { latex: string } | null }).exportBundle);
        assert.ok(modal.el.querySelector('[data-slot="main"]')!.innerHTML.includes('deluxetable*'));

        // Terminal error panel uses role="alert" and escapes HTML
        const errModal = new BlindFinderModal({});
        document.body.appendChild(errModal.el);
        try {
          (errModal as unknown as { errorMsg: string }).errorMsg = `Boom ${SCRIPT_XSS}`;
          (errModal as unknown as { result: null }).result = null;
          (errModal as unknown as { renderMain: () => void }).renderMain();
          const errPanel = errModal.el.querySelector('[role="alert"]');
          assert.ok(errPanel, 'terminal error panel must expose role="alert"');
          assert.ok(!errPanel!.innerHTML.includes(SCRIPT_XSS));
          assert.ok(errPanel!.innerHTML.includes('&lt;script&gt;'));
        } finally {
          errModal.destroy();
        }
        // Touch window to satisfy unused destructuring in happy-dom
        assert.ok(window);
      } finally {
        modal.destroy();
        globalThis.fetch = origFetch;
      }
    });
  });
});

describe('BayesianAbsorberModal hardening', () => {
  it('aborts pending presets on close without post-close DOM work, closes on Escape, and exposes initial tab ARIA', async () => {
    await withDom(async ({ window, document }) => {
      const origFetch = globalThis.fetch;
      const presetsDeferred = deferred<Response>();
      const presetSignals: AbortSignal[] = [];
      let inferCalls = 0;

      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith('/api/bayes/presets')) {
          if (init?.signal) presetSignals.push(init.signal);
          return presetsDeferred.promise;
        }
        if (url.endsWith('/api/bayesian/infer')) {
          inferCalls += 1;
          return jsonResponse(makeBayesianResult());
        }
        return jsonResponse({ error: 'unexpected' }, 500);
      }) as typeof fetch;

      const modal = new BayesianAbsorberModal({});
      document.body.appendChild(modal.el);

      try {
        const tablist = modal.el.querySelector('[role="tablist"]');
        assert.ok(tablist?.getAttribute('aria-label'));
        const tabs = Array.from(modal.el.querySelectorAll<HTMLButtonElement>('[data-tab]'));
        assert.equal(tabs[0].getAttribute('aria-selected'), 'true');
        assert.equal(tabs[1].getAttribute('aria-selected'), 'false');

        const openPromise = modal.open();
        assert.equal(modal.isOpen(), true);
        assert.equal(presetSignals.length, 1);

        // Close while fetchPresets is still pending
        modal.close();
        assert.equal(presetSignals[0].aborted, true);
        presetsDeferred.resolve(jsonResponse({ presets: [{ id: 'p2', name: 'P2', short_label: 'P2', category: 'CGM', description: 'd', literature_ref: 'ref', redshift: 0.2, cloudy_model: 'c23-fg20', recommended_model: 'single_phase_pie', observations: [] }] }));
        await openPromise;
        assert.equal(inferCalls, 0, 'closed open() must not launch inference after presets resolve');

        // Reopen with cached presets & verify Escape closes
        const prevOpen = modal.open('cos_halos_lls');
        await prevOpen;
        assert.equal(modal.isOpen(), true);
        document.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }) as unknown as Event,
        );
        assert.equal(modal.isOpen(), false);

        // Prevented backdrop click must not close
        await modal.open('cos_halos_lls');
        const prevented = new window.MouseEvent('click', { bubbles: true, cancelable: true });
        prevented.preventDefault();
        modal.el.dispatchEvent(prevented as unknown as Event);
        assert.equal(modal.isOpen(), true);

        // Destroy prevents reopen
        modal.destroy();
        await modal.open();
        assert.equal(modal.isOpen(), false);
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });

  it('resets running state on close so reopen can launch a fresh inference without stale finally interference', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      const run1Deferred = deferred<Response>();
      const run2Deferred = deferred<Response>();
      const signals: AbortSignal[] = [];
      let call = 0;

      globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
        call += 1;
        if (init?.signal) signals.push(init.signal);
        return call === 1 ? run1Deferred.promise : run2Deferred.promise;
      }) as typeof fetch;

      const modal = new BayesianAbsorberModal({});
      document.body.appendChild(modal.el);

      try {
        const p1 = modal.runInference();
        const runBtn = modal.el.querySelector<HTMLButtonElement>('[data-action="run-mcmc"]')!;
        assert.equal(runBtn.disabled, true);

        modal.close({ silent: true });
        assert.equal(signals[0].aborted, true);
        assert.equal(runBtn.disabled, false);

        // Immediately start a new inference before run1 settles
        const p2 = modal.runInference();
        assert.equal(call, 2);
        assert.equal(runBtn.disabled, true);

        // Settling stale run1 must NOT re-enable runBtn or clear running
        run1Deferred.reject(new DOMException('Aborted', 'AbortError'));
        await p1;
        assert.equal(runBtn.disabled, true);

        run2Deferred.resolve(jsonResponse(makeBayesianResult()));
        await p2;
        assert.equal(runBtn.disabled, false);
      } finally {
        modal.destroy();
        globalThis.fetch = origFetch;
      }
    });
  });

  it('clamps numeric inputs, normalizes inverted priors, syncs macro priors, and guards importFromActiveSightline', async () => {
    await withDom(async ({ window, document }) => {
      const notices: Array<{ msg: string; sub?: string }> = [];
      const modal = new BayesianAbsorberModal({
        getActiveObject: () => ({ name: '', redshift: Number.NaN } as unknown as CosmicObject),
        getActiveSpectra: () => [
          { ionId: 'HI 1216', logNTotal: Number.NaN, ewMilliA: 100 } as unknown as IonSpectrum,
          { ionId: 'OVI 1032', logNTotal: 14.2, ewMilliA: Number.POSITIVE_INFINITY } as unknown as IonSpectrum,
        ],
        onNotify: (msg, sub) => notices.push({ msg, sub }),
      });
      document.body.appendChild(modal.el);

      try {
        const zInp = modal.el.querySelector<HTMLInputElement>('[data-input="redshift"]')!;
        zInp.value = '99';
        zInp.dispatchEvent(new window.Event('change') as unknown as Event);
        assert.equal(zInp.value, '3.00');

        const wInp = modal.el.querySelector<HTMLInputElement>('[data-input="walkers"]')!;
        wInp.value = '5';
        wInp.dispatchEvent(new window.Event('change') as unknown as Event);
        assert.equal(wInp.value, '16');

        const sInp = modal.el.querySelector<HTMLInputElement>('[data-input="steps"]')!;
        sInp.value = '99999';
        sInp.dispatchEvent(new window.Event('change') as unknown as Event);
        assert.equal(sInp.value, '2000');

        const nhLo = modal.el.querySelector<HTMLInputElement>('[data-prior="nh-lo"]')!;
        const nhHi = modal.el.querySelector<HTMLInputElement>('[data-prior="nh-hi"]')!;
        nhLo.value = '2.0';
        nhLo.dispatchEvent(new window.Event('change') as unknown as Event);
        assert.ok(Number(nhLo.value) < Number(nhHi.value), 'inverted prior bounds must normalize');

        modal.applyMacroParams({
          ion: 'CIV',
          logNPrior: [19, 14],
          logTPrior: [5.0, 5.0],
          nWalkers: 63,
          nSteps: 400,
          cloudyModel: 'c23-fg20',
        });
        assert.equal(modal.el.querySelector<HTMLInputElement>('[data-prior="nhi-lo"]')?.value, '14');
        assert.equal(modal.el.querySelector<HTMLInputElement>('[data-prior="nhi-hi"]')?.value, '19');
        const tLo = Number(modal.el.querySelector<HTMLInputElement>('[data-prior="t-lo"]')?.value);
        const tHi = Number(modal.el.querySelector<HTMLInputElement>('[data-prior="t-hi"]')?.value);
        assert.ok(tHi > tLo, 'equal macro prior bounds must expand to non-zero span');

        // Constraint input clamping
        const logNInp = modal.el.querySelector<HTMLInputElement>('[data-col="log_n"]')!;
        logNInp.value = '40';
        logNInp.dispatchEvent(new window.Event('change') as unknown as Event);
        assert.equal(logNInp.value, '23.00');

        const sigInp = modal.el.querySelector<HTMLInputElement>('[data-col="sigma"]')!;
        sigInp.value = '0.0001';
        sigInp.dispatchEvent(new window.Event('change') as unknown as Event);
        assert.equal(sigInp.value, '0.02');

        // importFromActiveSightline with malformed object/spectra does not throw
        assert.doesNotThrow(() =>
          (modal as unknown as { importFromActiveSightline: () => void }).importFromActiveSightline(),
        );
        assert.ok(notices.some((n) => n.msg.includes('< 3 active ions')));
      } finally {
        modal.destroy();
      }
    });
  });

  it('escapes HTML, handles NaN/Inf across tables and all 4 canvases, cleans revoke timers on destroy, and catches toDataURL failures', async () => {
    await withDom(async ({ document }) => {
      const origCreateObjectUrl = URL.createObjectURL;
      const origRevokeObjectUrl = URL.revokeObjectURL;
      const revoked: string[] = [];
      let urlSeq = 0;

      URL.createObjectURL = () => `blob:test-${++urlSeq}`;
      URL.revokeObjectURL = (url: string) => {
        revoked.push(url);
      };

      const notices: Array<{ msg: string; sub?: string }> = [];
      const modal = new BayesianAbsorberModal({
        onNotify: (msg, sub) => notices.push({ msg, sub }),
      });
      document.body.appendChild(modal.el);

      try {
        const res = makeBayesianResult();
        (modal as unknown as { result: unknown }).result = res;
        (modal as unknown as { updateBayesFactorCard: (ev: unknown) => void }).updateBayesFactorCard(res.evidence_summary);
        (modal as unknown as { renderMetricsStrip: () => void }).renderMetricsStrip();
        (modal as unknown as { renderPredictiveTable: () => void }).renderPredictiveTable();
        (modal as unknown as { renderEvidenceTable: () => void }).renderEvidenceTable();

        const metricsHtml = modal.el.querySelector('[data-slot="metrics-strip"]')!.innerHTML;
        const predHtml = modal.el.querySelector('[data-slot="pred-tbody"]')!.innerHTML;
        const evHtml = modal.el.querySelector('[data-slot="ev-tbody"]')!.innerHTML;
        assert.ok(!metricsHtml.includes(IMG_XSS), 'cloudy_model_label must be escaped');
        assert.ok(!predHtml.includes(SCRIPT_XSS), 'predictive label must be escaped');
        assert.ok(!evHtml.includes(SCRIPT_XSS), 'model_label must be escaped');
        assert.ok(!evHtml.includes(IMG_XSS), 'jeffreys_verdict must be escaped');
        assert.ok(!metricsHtml.includes('NaN'));
        assert.ok(!predHtml.includes('NaN'));
        assert.ok(!evHtml.includes('NaN'));

        // All 4 canvases render safely with NaN/Inf data
        for (const name of ['corner', 'predictive', 'evidence', 'chains']) {
          const canvas = modal.el.querySelector<HTMLCanvasElement>(`[data-canvas="${name}"]`)!;
          stubCanvasForElement(canvas);
        }
        assert.doesNotThrow(() => {
          (modal as unknown as { drawCornerPlot: () => void }).drawCornerPlot();
          (modal as unknown as { drawPredictivePlot: () => void }).drawPredictivePlot();
          (modal as unknown as { drawEvidencePlot: () => void }).drawEvidencePlot();
          (modal as unknown as { drawChainsPlot: () => void }).drawChainsPlot();
        });

        // PNG export catches thrown toDataURL errors cleanly
        const origCreateElement = document.createElement.bind(document);
        document.createElement = ((tag: string) => {
          const el = origCreateElement(tag);
          if (tag.toLowerCase() === 'canvas') {
            (el as HTMLCanvasElement).toDataURL = () => {
              throw new Error('tainted canvas');
            };
            (el as HTMLCanvasElement).getContext = (() =>
              makeStubCanvasContext().ctx) as unknown as HTMLCanvasElement['getContext'];
          }
          return el;
        }) as typeof document.createElement;
        try {
          (modal as unknown as { downloadPng: () => void }).downloadPng();
          assert.ok(notices.some((n) => n.msg === 'PNG export failed' && n.sub === 'tainted canvas'));
        } finally {
          document.createElement = origCreateElement;
        }

        // copyLatex falls back to downloadText cleanly when clipboard is absent
        await (modal as unknown as { copyLatex: () => Promise<void> }).copyLatex();
        assert.equal(revoked.length, 0);

        // Trigger CSV download and verify destroy revokes pending object URLs immediately
        (modal as unknown as { downloadCsv: () => void }).downloadCsv();
        assert.equal(revoked.length, 0);
        modal.destroy();
        assert.deepEqual(revoked, ['blob:test-1', 'blob:test-2']);
      } finally {
        URL.createObjectURL = origCreateObjectUrl;
        URL.revokeObjectURL = origRevokeObjectUrl;
      }
    });
  });
});
