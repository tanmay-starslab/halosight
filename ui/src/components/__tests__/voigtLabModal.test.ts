import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { VoigtLabModal } from '../VoigtLabModal';

function makeJsonResponse(body: unknown, ok = true, status = 200): Response {
  return {
    ok,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response;
}

describe('VoigtLabModal r24 fitting & continuum fixes', () => {
  it('applyContinuumSpline normalizes from flux_err_raw and is idempotent on repeated calls', async () => {
    const origFetch = globalThis.fetch;
    const sentFluxErrs: number[][] = [];

    globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/api/voigt/parse-spectrum')) {
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          flux_raw: number[];
          flux_err: number[];
          continuum_nodes: Array<{ x: number; y: number }>;
        };
        sentFluxErrs.push(body.flux_err.slice());
        const c = body.continuum_nodes[0]?.y ?? 1.0;
        return makeJsonResponse({
          continuum: body.flux_raw.map(() => c),
          flux_norm: body.flux_raw.map((f) => f / c),
          err_norm: body.flux_err.map((e) => e / c),
        });
      }
      return makeJsonResponse({ diagnostic_label: 'Optically Thin', hidden_saturation: false });
    }) as typeof fetch;

    try {
      const modal = Object.create(VoigtLabModal.prototype) as Record<string, unknown>;
      modal.spectrumReqSeq = 0;
      modal.spectrumAbortCtrl = null;
      modal.aodReqSeq = 0;
      modal.aodAbortCtrl = null;
      modal.jointDoublet = false;
      modal.continuumNodes = [
        { x: -100, y: 1e-15 },
        { x: 100, y: 1e-15 },
      ];
      const rawErr = [2e-17, 2e-17, 2e-17];
      modal.spectrum = {
        line_id: 'OVI_1032',
        label: 'O VI 1032',
        lambda_rest_a: 1031.93,
        f_osc: 0.1325,
        gamma_s: 4.149e8,
        redshift: 0.2145,
        vel_kms: [-100, 0, 100],
        flux_raw: [1e-15, 0.5e-15, 1e-15],
        flux_norm: [1.0, 0.5, 1.0],
        flux_err: [0.02, 0.02, 0.02],
        flux_err_raw: rawErr.slice(),
        continuum: [1e-15, 1e-15, 1e-15],
      };
      modal.setStatus = () => {};
      modal.runAod = async () => {};
      modal.drawCanvas = () => {};

      const applyFn = (modal as unknown as { applyContinuumSpline: (reset: boolean) => Promise<void> })
        .applyContinuumSpline;

      await applyFn.call(modal, false);
      const errAfterFirst = (modal.spectrum as { flux_err: number[] }).flux_err.slice();
      await applyFn.call(modal, false);
      const errAfterSecond = (modal.spectrum as { flux_err: number[] }).flux_err.slice();

      assert.equal(sentFluxErrs.length, 2);
      assert.deepEqual(sentFluxErrs[0], rawErr);
      assert.deepEqual(sentFluxErrs[1], rawErr);
      for (let i = 0; i < errAfterFirst.length; i++) {
        assert.ok(
          Math.abs(errAfterFirst[i] - 0.02) < 1e-12,
          `first call flux_err[${i}]=${errAfterFirst[i]} expected 0.02`,
        );
        assert.ok(
          Math.abs(errAfterSecond[i] - errAfterFirst[i]) < 1e-12,
          `second call flux_err[${i}]=${errAfterSecond[i]} drifted from ${errAfterFirst[i]}`,
        );
      }
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('runLmFit forwards spectrum redshift and reports non-converged status accurately', async () => {
    const origFetch = globalThis.fetch;
    const capturedPayloads: Array<Record<string, unknown>> = [];
    const statusLog: Array<{ msg: string; tone: string }> = [];
    let mockConverged = false;

    globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
      const payload = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      capturedPayloads.push(payload);
      return makeJsonResponse({
        converged: mockConverged,
        iterations: 80,
        n_data: 3,
        n_free_params: 3,
        dof: 1,
        chi2: 4.0,
        chi2_red: 4.0,
        aic: 10.0,
        bic: 10.0,
        log10_n_total: 14.0,
        log10_n_total_err: 0.1,
        resolving_power: 18000,
        elapsed_ms: 12.3,
        components: [
          {
            index: 1,
            v_center_kms: 0,
            v_err_kms: 1.0,
            log10_n_cm2: 14.0,
            log_n_err_dex: 0.1,
            b_kms: 18.0,
            b_err_kms: 1.2,
            fixed_v: false,
            fixed_log_n: false,
            fixed_b: false,
          },
        ],
        transitions: [],
        apj_latex: '',
        csv: '',
      });
    }) as typeof fetch;

    try {
      const modal = Object.create(VoigtLabModal.prototype) as Record<string, unknown>;
      modal.fitting = false;
      modal.resolvingPower = 18000;
      modal.jointDoublet = false;
      modal.fitBtnEl = { disabled: false };
      modal.components = [
        {
          v_center_kms: 0,
          v_err_kms: null,
          log10_n_cm2: 14.0,
          log_n_err_dex: null,
          b_kms: 18.0,
          b_err_kms: null,
          fixed: false,
        },
      ];
      modal.spectrum = {
        object_name: 'COS-Halos Test',
        line_id: 'OVI_1032',
        label: 'O VI 1032',
        lambda_rest_a: 1031.93,
        f_osc: 0.1325,
        gamma_s: 4.149e8,
        redshift: 0.3456,
        vel_kms: [-100, 0, 100],
        flux_raw: [1, 0.5, 1],
        flux_norm: [1, 0.5, 1],
        flux_err: [0.02, 0.02, 0.02],
        flux_err_raw: [0.02, 0.02, 0.02],
        continuum: [1, 1, 1],
        doublet_partner: null,
      };
      modal.setStatus = (msg: string, tone = 'idle') => statusLog.push({ msg, tone });
      modal.updateCanvasHeader = () => {};
      modal.renderComponentTable = () => {};
      modal.renderSummary = () => {};
      modal.drawCanvas = () => {};

      const runLmFit = (modal as unknown as { runLmFit: () => Promise<void> }).runLmFit;

      // 1. Non-converged fit
      mockConverged = false;
      await runLmFit.call(modal);
      assert.equal(capturedPayloads.length, 1);
      assert.equal(capturedPayloads[0].redshift, 0.3456);
      const lastWarn = statusLog[statusLog.length - 1];
      assert.ok(
        lastWarn.msg.includes('Did not converge'),
        `expected 'Did not converge' status, got: ${lastWarn.msg}`,
      );
      assert.equal(lastWarn.tone, 'warn');

      // 2. Converged fit
      mockConverged = true;
      await runLmFit.call(modal);
      const lastOk = statusLog[statusLog.length - 1];
      assert.ok(
        lastOk.msg.startsWith('Converged in 80 iters'),
        `expected 'Converged' status, got: ${lastOk.msg}`,
      );
      assert.equal(lastOk.tone, 'ok');
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});
