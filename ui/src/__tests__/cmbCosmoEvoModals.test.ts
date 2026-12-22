import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { CmbSpectraModal } from '../components/CmbSpectraModal';
import { CosmoEvolutionModal } from '../components/CosmoEvolutionModal';
import { store } from '../state/store';
import { withDom } from '../test/domHarness';

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (val: T) => void;
  reject: (err: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (val: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeJsonResponse(body: unknown, ok = true, status = 200): Response {
  return {
    ok,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response;
}

function makeCmbResult(overrides?: Partial<Record<string, unknown>>): Record<string, unknown> {
  return {
    preset_id: 'planck18_lcdm',
    preset_name: 'Planck 2018 Fiducial',
    survey_focus: 'Planck',
    params: {
      h0: 67.36,
      omega_b_h2: 0.02237,
      omega_c_h2: 0.12,
      n_s: 0.9649,
      ln10_as: 3.044,
      tau_reio: 0.0544,
      r_tensor: 0.03,
      n_eff: 3.046,
      sum_mnu_ev: 0.06,
      a_lens: 1.0,
    },
    geometry: {
      h: 0.6736,
      omega_b: 0.0493,
      omega_c: 0.2645,
      omega_nu_h2: 0.00064,
      omega_m_h2: 0.143,
      omega_m: 0.315,
      omega_lambda: 0.685,
      omega_r_h2: 4.18e-5,
      a_s: 2.1e-9,
      z_star: 1089.9,
      z_eq: 3400,
      r_s_star_mpc: 144.4,
      d_m_star_mpc: 13870,
      d_a_star_mpc: 12.72,
      theta_star_rad: 0.01041,
      hundred_theta_star: 1.0411,
      ell_a: 301.8,
      r_baryon_star: 0.62,
      r_rad_star: 0.32,
      ell_d_silk: 1390,
      k_d_silk_mpc_inv: 0.14,
      sigma8: 0.811,
      s8_param: 0.832,
      z_reio: 7.68,
      n_tensor: -0.00375,
    },
    ell_1: 220,
    dl_tt_peak1_uk2: 5730,
    ell_2: 536,
    dl_tt_peak2_uk2: 2580,
    ell_3: 814,
    dl_tt_peak3_uk2: 2510,
    peak1_to_peak2_ratio: 2.22,
    ee_reio_bump_uk2: 0.032,
    bb_prim_ell80_uk2: 0.0018,
    bb_lens_peak_uk2: 0.055,
    lensing_peak_l: 60,
    lensing_peak_val: 1.4e-7,
    chi2_tt: 12.3,
    ndof_tt: 10,
    chi2_pol: 8.1,
    ndof_pol: 8,
    chi2_lens: 4.2,
    ndof_lens: 5,
    chi2_total: 24.6,
    ndof_total: 23,
    chi2_red: 1.07,
    peak_markers: [
      { order: 1, label: 'Peak 1', ell: 220, dl_tt_uk2: 5730, kind: 'Compression' },
      { order: 2, label: 'Peak 2', ell: 536, dl_tt_uk2: 2580, kind: 'Rarefaction' },
    ],
    spectra: [
      {
        ell: 2,
        dl_tt_uk2: 1000,
        dl_tt_unlensed_uk2: 1005,
        dl_te_uk2: 20,
        dl_ee_uk2: 0.03,
        dl_bb_uk2: 0.001,
        dl_bb_prim_uk2: 0.0009,
        dl_bb_lens_uk2: 0.0001,
        cl_phiphi_l4_2pi: 5e-8,
        dl_tt_planck18_uk2: 1000,
        tt_frac_resid_pct: 0,
        cl_phiphi_planck18: 5e-8,
      },
      {
        ell: 145,
        dl_tt_uk2: 4200,
        dl_tt_unlensed_uk2: 4250,
        dl_te_uk2: -45,
        dl_ee_uk2: 2.1,
        dl_bb_uk2: 0.004,
        dl_bb_prim_uk2: 0.0018,
        dl_bb_lens_uk2: 0.0022,
        cl_phiphi_l4_2pi: 1.1e-7,
        dl_tt_planck18_uk2: 4180,
        tt_frac_resid_pct: 0.5,
        cl_phiphi_planck18: 1.05e-7,
      },
      {
        ell: 400,
        dl_tt_uk2: 2900,
        dl_tt_unlensed_uk2: 2940,
        dl_te_uk2: 80,
        dl_ee_uk2: 18.0,
        dl_bb_uk2: 0.03,
        dl_bb_prim_uk2: 0.0003,
        dl_bb_lens_uk2: 0.0297,
        cl_phiphi_l4_2pi: 4.0e-8,
        dl_tt_planck18_uk2: 2880,
        tt_frac_resid_pct: 0.7,
        cl_phiphi_planck18: 4.1e-8,
      },
    ],
    preset_scorecard: [
      {
        preset_id: 'planck18_lcdm',
        name: 'Planck 2018',
        h0: 67.36,
        omega_b_h2: 0.02237,
        omega_c_h2: 0.12,
        n_eff: 3.046,
        sum_mnu_ev: 0.06,
        r_tensor: 0,
        z_star: 1089.9,
        r_s_star_mpc: 144.4,
        hundred_theta_star: 1.0411,
        ell_a: 301.8,
        ell_1: 220,
        dl_tt_peak1_uk2: 5730,
        peak1_to_peak2_ratio: 2.22,
        ell_d_silk: 1390,
        sigma8: 0.811,
        lensing_peak_1e7: 1.4,
        chi2_red: 1.07,
      },
      {
        preset_id: 'inflation_r003_bicep',
        name: 'Inflation r=0.03',
        h0: 67.36,
        omega_b_h2: 0.02237,
        omega_c_h2: 0.12,
        n_eff: 3.046,
        sum_mnu_ev: 0.06,
        r_tensor: 0.03,
        z_star: 1089.9,
        r_s_star_mpc: 144.4,
        hundred_theta_star: 1.0411,
        ell_a: 301.8,
        ell_1: 220,
        dl_tt_peak1_uk2: 5730,
        peak1_to_peak2_ratio: 2.22,
        ell_d_silk: 1390,
        sigma8: 0.811,
        lensing_peak_1e7: 1.4,
        chi2_red: 1.12,
      },
    ],
    elapsed_ms: 1.5,
    ...overrides,
  };
}

function makeCmbBenchmarks(overrides?: Partial<Record<string, unknown>>): Record<string, unknown> {
  const bp = (ell: number, value: number, isUpper = false) => ({
    survey: 'Mock',
    spectrum: 'TT',
    ell,
    ell_min: ell - 10,
    ell_max: ell + 10,
    value,
    err_low: value * 0.05,
    err_high: value * 0.05,
    is_upper_limit: isUpper,
    citation: 'Mock 2026',
  });
  return {
    presets: [],
    planck18_tt: [bp(220, 5700), bp(400, 2900)],
    act_dr6_tt: [bp(1000, 1200)],
    spt3g_tt: [bp(1500, 600)],
    planck18_te: [bp(145, -44)],
    planck18_ee: [bp(10, 0.025)],
    bicep_keck_bk18_bb: [bp(80, 0.002, true), bp(200, 0.006, false)],
    planck18_lensing: [bp(100, 1.1e-7)],
    act_dr6_lensing: [bp(400, 4.0e-8)],
    bb_forecasts: [
      {
        ell: 80,
        litebird_bb_1sigma_uk2: 0.0005,
        cmbs4_bb_1sigma_uk2: 0.0003,
        dl_bb_r001_uk2: 0.0006,
        dl_bb_r0001_uk2: 0.00006,
      },
    ],
    preset_scorecard: [],
    bk18_r_upper_95: 0.036,
    ...overrides,
  };
}

function makeCosmoEvoStep(idx: number, z: number, tGyr: number): Record<string, unknown> {
  return {
    step_idx: idx,
    z,
    t_univ_gyr: tGyr,
    lookback_gyr: 13.79 - tGyr,
    t_hubble_gyr: Math.max(0.5, tGyr),
    m_vir_msun: 1e12,
    log10_m_vir: 11.2 + idx * 0.4,
    r_vir_kpc: 210,
    v_vir_kms: 165,
    t_vir_k: 1e6,
    log10_t_vir_k: 6.0,
    mdot_vir_msun_yr: 40,
    gamma_acc: 1.4,
    f_cold: idx === 0 ? 0.8 : 0.3,
    mdot_cold_msun_yr: 20,
    mdot_hot_msun_yr: 20,
    m_ism_msun: 1e10,
    m_cgm_cool_msun: 2e10,
    m_cgm_hot_msun: 5e10,
    m_star_msun: 4e10,
    m_bh_msun: 5e6,
    m_eject_msun: 3e10,
    log10_m_ism: 10,
    log10_m_cgm_cool: 10.3,
    log10_m_cgm_hot: 10.7,
    log10_m_star: 10.6,
    log10_m_bh: 6.7,
    log10_m_eject: 10.5,
    f_ism: 0.08,
    f_cgm_cool: 0.14,
    f_cgm_hot: 0.32,
    f_star: 0.25,
    f_eject: 0.21,
    f_baryon_halo_over_fb: 0.79,
    baryon_closure_ratio: 1.0,
    sfr_msun_yr: 2.5,
    ssfr_gyr_inv: 0.06,
    sfms_speagle14_sfr: 2.1,
    sfms_popesso23_sfr: 1.9,
    delta_log_ssfr_s14: 0.08,
    is_quenched: false,
    shmr_fstar: 0.22,
    shmr_behroozi19: 0.2,
    shmr_moster18: 0.19,
    eta_m_eff: 1.8,
    agn_suppression: 0.1,
    f_z_retained: 0.72,
    f_z_stars: 0.25,
    f_z_ism: 0.15,
    f_z_cgm: 0.32,
    f_z_lost: 0.28,
    z_cgm_solar: 0.35,
  };
}

function makeCosmoEvoResult(overrides?: Partial<Record<string, unknown>>): Record<string, unknown> {
  return {
    preset_id: 'fire2_m12i_mw',
    preset_name: 'FIRE-2 m12i',
    suite: 'FIRE-2',
    target_log10_m_vir_z0: 12.08,
    actual_log10_m_vir_z0: 12.08,
    eta_m_norm: 1.85,
    agn_feedback_strength: 0.1,
    agn_eject_strength: 0.05,
    log10_m_shock: 11.8,
    burstiness: 0.58,
    cosmic_f_baryon: 0.156,
    recycling_fraction_r: 0.43,
    z_shock_crossing: 1.5,
    z_quench: 0.4,
    peak_sfr_msun_yr: 18.5,
    z_peak_sfr: 2.1,
    final_m_vir_msun: 1.2e12,
    final_m_star_msun: 5.5e10,
    final_sfr_msun_yr: 2.3,
    final_f_cold: 0.3,
    final_f_baryon_halo_over_fb: 0.79,
    final_f_z_retained: 0.72,
    max_baryon_conservation_err: 0.0001,
    steps: [makeCosmoEvoStep(0, 6.0, 0.9), makeCosmoEvoStep(1, 2.0, 3.3), makeCosmoEvoStep(2, 0.0, 13.79)],
    shmr_curve: [
      { log10_m_vir: 10.5, behroozi19_z0: 0.03, behroozi19_z2: 0.02, moster18_z0: 0.028 },
      { log10_m_vir: 12.0, behroozi19_z0: 0.22, behroozi19_z2: 0.15, moster18_z0: 0.2 },
    ],
    peeples14_budget: {
      label: 'Peeples+14 L*',
      f_z_stars: 0.25,
      f_z_ism_dust: 0.15,
      f_z_cgm: 0.32,
      f_z_lost: 0.28,
      f_z_retained_total: 0.72,
      reference: 'Peeples et al. 2014',
    },
    preset_comparison: [
      {
        preset_id: 'fire2_m12i_mw',
        name: 'FIRE-2 m12i',
        suite: 'FIRE-2',
        log10_m_vir_z0: 12.08,
        log10_m_star_z0: 10.74,
        sfr_z0: 2.3,
        ssfr_z0_gyr_inv: 0.04,
        z_quench: null,
        f_cold_z0: 0.3,
        f_baryon_halo_over_fb: 0.79,
        f_cgm_hot_z0: 0.32,
        f_z_retained_z0: 0.72,
        shmr_z0: 0.22,
        log10_m_bh_z0: 6.7,
      },
      {
        preset_id: 'simba_agn_quenched',
        name: 'SIMBA Quenched',
        suite: 'SIMBA',
        log10_m_vir_z0: 12.7,
        log10_m_star_z0: 11.1,
        sfr_z0: 0.05,
        ssfr_z0_gyr_inv: 0.0004,
        z_quench: 0.85,
        f_cold_z0: 0.05,
        f_baryon_halo_over_fb: 0.55,
        f_cgm_hot_z0: 0.28,
        f_z_retained_z0: 0.48,
        shmr_z0: 0.16,
        log10_m_bh_z0: 8.6,
      },
    ],
    elapsed_ms: 2.1,
    ...overrides,
  };
}

async function flushMicrotasks(ticks = 5): Promise<void> {
  for (let i = 0; i < ticks; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

describe('CmbSpectraModal hardening', () => {
  it('wires ARIA tabpanel relationships, roving tablist keys, Escape close, and drag-safe backdrop close', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      globalThis.fetch = (async (input: unknown) => {
        const url = String(input);
        if (url.includes('/api/cmb/benchmarks')) return makeJsonResponse(makeCmbBenchmarks());
        return makeJsonResponse(makeCmbResult());
      }) as typeof fetch;

      const opener = document.createElement('button');
      document.body.appendChild(opener);
      opener.focus();

      let closeCount = 0;
      const modal = new CmbSpectraModal({
        onClose: () => {
          closeCount += 1;
        },
      });
      document.body.appendChild(modal.el);
      try {
        modal.open();
        await flushMicrotasks(4);

        assert.equal(modal.isOpen(), true);
        assert.equal(modal.el.getAttribute('aria-hidden'), 'false');

        const dialog = modal.el.querySelector('[role="dialog"]');
        assert.equal(dialog?.getAttribute('aria-modal'), 'true');

        const tabs = Array.from(modal.el.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
        assert.equal(tabs.length, 4);
        for (const tab of tabs) {
          const panelId = tab.getAttribute('aria-controls');
          assert.ok(panelId, 'tab must specify aria-controls');
          const panel = modal.el.querySelector(`#${panelId}`);
          assert.equal(panel?.getAttribute('role'), 'tabpanel');
          assert.equal(panel?.getAttribute('aria-labelledby'), tab.id);
        }

        // Roving tablist keyboard navigation
        tabs[0].focus();
        tabs[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
        assert.equal(tabs[1].getAttribute('aria-selected'), 'true');
        tabs[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true }));
        assert.equal(tabs[3].getAttribute('aria-selected'), 'true');
        tabs[3].dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true, cancelable: true }));
        assert.equal(tabs[0].getAttribute('aria-selected'), 'true');

        // Drag starting inside card and releasing on backdrop must NOT close
        const card = modal.el.querySelector('.cmb-card') as HTMLElement;
        card.dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true }));
        modal.el.dispatchEvent(new MouseEvent('mouseup', { button: 0, bubbles: true }));
        modal.el.dispatchEvent(new MouseEvent('click', { button: 0, bubbles: true }));
        assert.equal(modal.isOpen(), true);

        // Escape closes modal cleanly and second close is a no-op
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        assert.equal(modal.isOpen(), false);
        assert.equal(modal.el.getAttribute('aria-hidden'), 'true');
        assert.equal(closeCount, 1);

        modal.close();
        assert.equal(closeCount, 1);

        // Direct click on backdrop closes reopened modal
        modal.open();
        await flushMicrotasks(2);
        modal.el.dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true }));
        modal.el.dispatchEvent(new MouseEvent('mouseup', { button: 0, bubbles: true }));
        modal.el.dispatchEvent(new MouseEvent('click', { button: 0, bubbles: true }));
        assert.equal(modal.isOpen(), false);
        assert.equal(closeCount, 2);
      } finally {
        modal.destroy();
        globalThis.fetch = origFetch;
      }
    });
  });

  it('clamps numeric parameters, ignores invalid/prototype presets, and supports keyboard scorecard activation', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      const sentPayloads: Array<Record<string, unknown>> = [];
      globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/api/cmb/benchmarks')) return makeJsonResponse(makeCmbBenchmarks());
        if (init?.body) sentPayloads.push(JSON.parse(String(init.body)) as Record<string, unknown>);
        return makeJsonResponse(makeCmbResult());
      }) as typeof fetch;

      const modal = new CmbSpectraModal();
      document.body.appendChild(modal.el);
      try {
        modal.open('scorecard');
        await flushMicrotasks(4);

        const internal = modal as unknown as {
          params: Record<string, number>;
          applyPreset: (id: string) => void;
          buildRequestPayload: () => Record<string, unknown>;
        };
        internal.params.h0 = NaN;
        internal.params.r_tensor = Infinity;
        internal.params.a_lens = 999;
        internal.params.sum_mnu_ev = -5;
        const payload = internal.buildRequestPayload();
        assert.equal(payload.h0, 67.36);
        assert.equal(payload.r_tensor, 0);
        assert.equal(payload.a_lens, 2.0);
        assert.equal(payload.sum_mnu_ev, 0.0);

        // Prototype / unknown presets must be rejected
        const before = payload.preset;
        internal.applyPreset('__proto__');
        internal.applyPreset('constructor');
        internal.applyPreset('nonexistent');
        assert.equal(internal.buildRequestPayload().preset, before);

        // Keyboard Enter on scorecard row switches preset
        const row = modal.el.querySelector('tr[data-preset-row="inflation_r003_bicep"]') as HTMLElement;
        assert.ok(row);
        row.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
        await new Promise((resolve) => setTimeout(resolve, 25));
        assert.equal(internal.buildRequestPayload().preset, 'inflation_r003_bicep');
        assert.ok(sentPayloads.length >= 2);
      } finally {
        modal.destroy();
        globalThis.fetch = origFetch;
      }
    });
  });

  it('aborts stale analyze/export requests on close and destroy, cancels rAF, unsubscribes store, and blocks re-entrant reopen', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      const origRaf = globalThis.requestAnimationFrame;
      const origCancelRaf = globalThis.cancelAnimationFrame;

      const canceledRafs: number[] = [];
      let nextRafId = 0;
      const rafQueue = new Map<number, FrameRequestCallback>();
      globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
        const id = ++nextRafId;
        rafQueue.set(id, cb);
        return id;
      }) as typeof requestAnimationFrame;
      globalThis.cancelAnimationFrame = ((id: number) => {
        canceledRafs.push(id);
        rafQueue.delete(id);
      }) as typeof cancelAnimationFrame;

      const analyzeSignals: AbortSignal[] = [];
      const analyzeDeferreds: Array<Deferred<Response>> = [];
      const exportSignals: AbortSignal[] = [];
      const exportDeferred = deferred<Response>();
      const notices: string[] = [];

      globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/api/cmb/benchmarks')) {
          return makeJsonResponse(makeCmbBenchmarks());
        }
        if (url.includes('/api/cmb/export')) {
          if (init?.signal) exportSignals.push(init.signal);
          return exportDeferred.promise;
        }
        if (init?.signal) analyzeSignals.push(init.signal);
        const d = deferred<Response>();
        analyzeDeferreds.push(d);
        return d.promise;
      }) as typeof fetch;

      let reopenOnClose = false;
      let reopenAttempts = 0;
      const modal = new CmbSpectraModal({
        onNotify: (msg) => notices.push(msg),
        onClose: () => {
          if (!reopenOnClose) return;
          reopenAttempts += 1;
          modal.open();
        },
      });
      document.body.appendChild(modal.el);
      try {
        // First open creates an in-flight analyze request; close aborts it & marks dirty
        modal.open();
        assert.equal(analyzeSignals.length, 1);
        assert.equal(analyzeSignals[0].aborted, false);

        const internal = modal as unknown as {
          needsRefresh: boolean;
          data: unknown;
          redrawActiveTab: () => void;
        };
        modal.close({ silent: true });
        assert.equal(analyzeSignals[0].aborted, true);
        assert.equal(internal.needsRefresh, true);

        // Stale aborted response must not populate data
        analyzeDeferreds[0].resolve(makeJsonResponse(makeCmbResult({ ell_1: 999 })));
        await flushMicrotasks(4);
        assert.equal(internal.data, null);

        // Reopen triggers a fresh request and completes cleanly
        modal.open();
        assert.equal(internal.needsRefresh, false);
        assert.equal(analyzeSignals.length, 2);
        analyzeDeferreds[1].resolve(makeJsonResponse(makeCmbResult({ ell_1: 221 })));
        await flushMicrotasks(4);
        assert.equal((internal.data as { ell_1: number } | null)?.ell_1, 221);

        // Schedule a redraw via tab click, then destroy before rAF fires
        const polTab = modal.el.querySelector('[data-tab="pol"]') as HTMLButtonElement;
        polTab.click();
        assert.ok(rafQueue.size >= 1);

        // Start export, then destroy — export fetch must abort and produce no notification
        const csvBtn = modal.el.querySelector('[data-action="export-csv"]') as HTMLButtonElement;
        csvBtn.click();
        assert.equal(exportSignals.length, 1);

        let redrawCalls = 0;
        const origRedraw = internal.redrawActiveTab.bind(modal);
        internal.redrawActiveTab = () => {
          redrawCalls += 1;
          origRedraw();
        };

        reopenOnClose = true;
        notices.length = 0;
        modal.destroy();
        assert.equal(exportSignals[0].aborted, true);
        assert.ok(canceledRafs.length >= 1);
        assert.equal(modal.isOpen(), false);
        assert.equal(modal.el.isConnected, false);
        assert.equal(reopenAttempts, 1);

        // Resolving aborted export after destroy must not notify
        exportDeferred.resolve(makeJsonResponse({ format: 'csv', filename: 'x.csv', content: 'a,b\n1,2' }));
        await flushMicrotasks(4);
        assert.deepEqual(notices, []);

        // Store theme updates after destroy must not invoke redraw
        const prevTheme = store.get().theme;
        store.patch({ theme: prevTheme === 'light' ? 'dark' : 'light' });
        store.patch({ theme: prevTheme });
        assert.equal(redrawCalls, 0);

        // Clicking tab or calling open() after destroy must be ignored
        modal.open();
        assert.equal(modal.isOpen(), false);
        polTab.click();
        assert.equal(modal.isOpen(), false);
      } finally {
        modal.destroy();
        globalThis.fetch = origFetch;
        globalThis.requestAnimationFrame = origRaf;
        globalThis.cancelAnimationFrame = origCancelRaf;
      }
    });
  });

  it('safely renders errors, escapes XSS strings, and survives malformed/empty/non-finite payloads across all 6 canvases', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      let mode: 'http_error' | 'invalid_shape' | 'nan_xss' = 'http_error';

      globalThis.fetch = (async (input: unknown) => {
        const url = String(input);
        if (url.includes('/api/cmb/benchmarks')) {
          if (mode === 'nan_xss') {
            return makeJsonResponse(
              makeCmbBenchmarks({
                planck18_tt: [null, { ell: NaN, value: 10 }, { ell: 220, value: 5700, err_low: NaN, err_high: Infinity }],
                bicep_keck_bk18_bb: [null, { ell: 80, value: NaN, is_upper_limit: true }],
                bb_forecasts: [null, { ell: 80, litebird_bb_1sigma_uk2: NaN, cmbs4_bb_1sigma_uk2: Infinity }],
              }),
            );
          }
          return makeJsonResponse(makeCmbBenchmarks());
        }
        if (mode === 'http_error') {
          return makeJsonResponse({}, false, 503);
        }
        if (mode === 'invalid_shape') {
          return makeJsonResponse({ not_valid: true });
        }
        return makeJsonResponse(
          makeCmbResult({
            ell_1: NaN,
            dl_tt_peak1_uk2: Infinity,
            chi2_red: NaN,
            ee_reio_bump_uk2: NaN,
            bb_prim_ell80_uk2: NaN,
            elapsed_ms: NaN,
            params: {
              h0: NaN,
              omega_b_h2: 0.022,
              omega_c_h2: 0.12,
              n_s: 0.96,
              ln10_as: 3.04,
              tau_reio: NaN,
              r_tensor: NaN,
              n_eff: NaN,
              sum_mnu_ev: NaN,
              a_lens: 1.0,
            },
            geometry: {
              hundred_theta_star: NaN,
              ell_a: Infinity,
              r_s_star_mpc: NaN,
              r_baryon_star: NaN,
              ell_d_silk: NaN,
              z_star: NaN,
              z_eq: NaN,
              d_m_star_mpc: NaN,
              d_a_star_mpc: NaN,
              k_d_silk_mpc_inv: NaN,
              sigma8: NaN,
              s8_param: NaN,
              z_reio: NaN,
              n_tensor: NaN,
            },
            peak_markers: [null, { order: 1, label: '<img src=x>', ell: NaN, dl_tt_uk2: Infinity, kind: '<b>odd</b>' }],
            spectra: [null, { ell: NaN, dl_tt_uk2: 10 }, { ell: 145, dl_tt_uk2: NaN, dl_te_uk2: NaN, dl_ee_uk2: NaN, dl_bb_uk2: NaN, dl_bb_lens_uk2: NaN, dl_bb_prim_uk2: NaN, tt_frac_resid_pct: NaN, cl_phiphi_l4_2pi: NaN, cl_phiphi_planck18: NaN }],
            preset_scorecard: [
              null,
              {
                preset_id: '"><img src=x>',
                name: 'Bad <b>Preset</b>',
                h0: NaN,
                n_eff: Infinity,
                sum_mnu_ev: NaN,
                r_tensor: NaN,
                hundred_theta_star: NaN,
                ell_a: NaN,
                ell_1: NaN,
                dl_tt_peak1_uk2: NaN,
                ell_d_silk: NaN,
                sigma8: NaN,
                chi2_red: NaN,
              },
            ],
          }),
        );
      }) as typeof fetch;

      const modal = new CmbSpectraModal();
      document.body.appendChild(modal.el);
      try {
        // 1. Cold HTTP 503 clears aria-busy skeletons and shows role="alert"
        modal.open();
        await flushMicrotasks(4);
        assert.equal(modal.el.querySelectorAll('.cgs-skeleton-stack').length, 0);
        const alertEl = modal.el.querySelector('[role="alert"]');
        assert.ok(alertEl?.textContent?.includes('HTTP 503'));

        // 2. Malformed shape triggers safe error state
        mode = 'invalid_shape';
        const internal = modal as unknown as { refreshAll: (loadBench: boolean) => Promise<void> };
        await internal.refreshAll(false);
        assert.ok(modal.el.querySelector('[role="alert"]')?.textContent?.includes('Invalid CMB spectra response'));

        // 3. NaN/Inf/null/XSS payload renders all tabs & canvases safely without throwing or injecting HTML
        mode = 'nan_xss';
        await internal.refreshAll(true);
        assert.equal(modal.el.querySelector('img'), null);
        assert.ok(modal.el.innerHTML.includes('N/A'));
        assert.ok(!modal.el.querySelector('[data-slot="kpi-strip"]')?.textContent?.includes('NaN'));

        for (const tab of ['tt', 'pol', 'bb_lens', 'scorecard'] as const) {
          modal.open(tab);
          await flushMicrotasks(2);
          (modal as unknown as { redrawActiveTab: () => void }).redrawActiveTab();
        }
      } finally {
        modal.destroy();
        globalThis.fetch = origFetch;
      }
    });
  });

  it('caps TT and TE canvas y-bounds when given extreme finite values like 1e308 without hanging', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      globalThis.fetch = (async (input: unknown) => {
        const url = String(input);
        if (url.includes('/api/cmb/benchmarks')) return makeJsonResponse(makeCmbBenchmarks());
        return makeJsonResponse(
          makeCmbResult({
            dl_tt_peak1_uk2: 1e308,
            spectra: [
              {
                ell: 2,
                dl_tt_uk2: 1e308,
                dl_tt_unlensed_uk2: 1e308,
                dl_te_uk2: 1e308,
                dl_ee_uk2: 1e308,
                dl_bb_uk2: 1e308,
                dl_bb_prim_uk2: 1e308,
                dl_bb_lens_uk2: 1e308,
                cl_phiphi_l4_2pi: 1e308,
                dl_tt_planck18_uk2: 1000,
                tt_frac_resid_pct: 1e308,
                cl_phiphi_planck18: 5e-8,
              },
              {
                ell: 145,
                dl_tt_uk2: 4200,
                dl_tt_unlensed_uk2: 4250,
                dl_te_uk2: -1e308,
                dl_ee_uk2: 2.1,
                dl_bb_uk2: 0.004,
                dl_bb_prim_uk2: 0.0018,
                dl_bb_lens_uk2: 0.0022,
                cl_phiphi_l4_2pi: 1.1e-7,
                dl_tt_planck18_uk2: 4180,
                tt_frac_resid_pct: -1e308,
                cl_phiphi_planck18: 1.05e-7,
              },
            ],
          }),
        );
      }) as typeof fetch;

      const modal = new CmbSpectraModal();
      document.body.appendChild(modal.el);
      try {
        modal.open('tt');
        await flushMicrotasks(4);
        const internal = modal as unknown as { redrawActiveTab: () => void };
        internal.redrawActiveTab();

        modal.open('pol');
        await flushMicrotasks(2);
        internal.redrawActiveTab();

        modal.open('bb_lens');
        await flushMicrotasks(2);
        internal.redrawActiveTab();
      } finally {
        modal.destroy();
        globalThis.fetch = origFetch;
      }
    });
  });
});

describe('CosmoEvolutionModal hardening', () => {
  it('wires ARIA tabpanel relationships, play aria-pressed, roving tablist keys, Escape close, and drag-safe backdrop close', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      globalThis.fetch = (async () => makeJsonResponse(makeCosmoEvoResult())) as typeof fetch;

      let closeCount = 0;
      const modal = new CosmoEvolutionModal({
        onClose: () => {
          closeCount += 1;
        },
      });
      document.body.appendChild(modal.el);
      try {
        modal.open();
        await flushMicrotasks(4);

        assert.equal(modal.isOpen(), true);
        assert.equal(modal.el.getAttribute('aria-hidden'), 'false');

        const dialog = modal.el.querySelector('[role="dialog"]');
        assert.equal(dialog?.getAttribute('aria-modal'), 'true');

        const tabs = Array.from(modal.el.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
        assert.equal(tabs.length, 4);
        for (const tab of tabs) {
          const panelId = tab.getAttribute('aria-controls');
          assert.ok(panelId, 'tab must specify aria-controls');
          const panel = modal.el.querySelector(`#${panelId}`);
          assert.equal(panel?.getAttribute('role'), 'tabpanel');
          assert.equal(panel?.getAttribute('aria-labelledby'), tab.id);
        }

        const playBtn = modal.el.querySelector('[data-action="toggle-play"]') as HTMLButtonElement;
        assert.equal(playBtn.getAttribute('aria-pressed'), 'false');
        playBtn.click();
        assert.equal(playBtn.getAttribute('aria-pressed'), 'true');

        // Roving tablist keys
        tabs[0].focus();
        tabs[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
        assert.equal(tabs[1].getAttribute('aria-selected'), 'true');

        // Inside-to-backdrop drag must not close
        const card = modal.el.querySelector('.cosmo-evo-card') as HTMLElement;
        card.dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true }));
        modal.el.dispatchEvent(new MouseEvent('mouseup', { button: 0, bubbles: true }));
        modal.el.dispatchEvent(new MouseEvent('click', { button: 0, bubbles: true }));
        assert.equal(modal.isOpen(), true);

        // Escape closes and stops playback
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        assert.equal(modal.isOpen(), false);
        assert.equal(playBtn.getAttribute('aria-pressed'), 'false');
        assert.equal(closeCount, 1);

        // Repeat close is a no-op
        modal.close();
        assert.equal(closeCount, 1);
      } finally {
        modal.destroy();
        globalThis.fetch = origFetch;
      }
    });
  });

  it('clamps bounds, rejects prototype presets, resets scan skeleton on close abort, and escapes scan errors', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      const scanDeferred = deferred<Response>();
      const scanSignals: AbortSignal[] = [];
      let scanMode: 'hang' | 'html_500' | 'json_err_xss' | 'null_entries' = 'hang';

      globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/api/cosmo-evo/scan-dir')) {
          if (init?.signal) scanSignals.push(init.signal);
          if (scanMode === 'hang') return scanDeferred.promise;
          if (scanMode === 'html_500') {
            return {
              ok: false,
              status: 500,
              json: async () => {
                throw new SyntaxError('Unexpected token <');
              },
            } as unknown as Response;
          }
          if (scanMode === 'json_err_xss') {
            return makeJsonResponse({ error: 'Denied <img src=x>' }, false, 403);
          }
          return makeJsonResponse({
            directory: '/sim',
            total_scanned: NaN,
            matched_count: NaN,
            truncated: false,
            detected_suite: 'FIRE-2',
            total_size_mb: Infinity,
            entries: [
              null,
              {
                epoch_order: NaN,
                snap_num: NaN,
                filename: 'snap_<img src=x>.hdf5',
                is_dir: false,
                size_mb: NaN,
                format_guess: '<b>HDF5</b>',
                approx_z: Infinity,
              },
            ],
          });
        }
        return makeJsonResponse(makeCosmoEvoResult());
      }) as typeof fetch;

      const modal = new CosmoEvolutionModal();
      document.body.appendChild(modal.el);
      try {
        modal.open('scanner');
        await flushMicrotasks(4);

        const internal = modal as unknown as {
          log10Mvir: number;
          etaM: number;
          agnFeedback: number;
          burstiness: number;
          applyPreset: (id: string) => void;
          buildPayload: () => Record<string, unknown>;
          setEpochIndex: (idx: number) => void;
          jumpToRedshift: (z: number) => void;
        };

        internal.log10Mvir = Infinity;
        internal.etaM = -10;
        internal.agnFeedback = 99;
        internal.burstiness = NaN;
        const p = internal.buildPayload();
        assert.equal(p.log10_m_vir_z0, 12.08);
        assert.equal(p.eta_m_norm, 0.4);
        assert.equal(p.agn_feedback_strength, 3.0);
        assert.equal(p.burstiness, 0.58);

        internal.applyPreset('__proto__');
        internal.applyPreset('toString');
        assert.equal(internal.buildPayload().preset, 'fire2_m12i_mw');

        internal.setEpochIndex(NaN);
        internal.jumpToRedshift(NaN);

        // Start hanging scan, then close modal -> must abort and clear stuck aria-busy skeleton
        const scanInput = modal.el.querySelector('[data-slot="scan-input"]') as HTMLInputElement;
        const scanBtn = modal.el.querySelector('[data-action="scan-dir"]') as HTMLButtonElement;
        scanInput.value = '/sim/run';
        scanBtn.click();
        assert.equal(scanSignals.length, 1);
        assert.ok(modal.el.querySelector('.cgs-skeleton-stack'));

        modal.close({ silent: true });
        assert.equal(scanSignals[0].aborted, true);
        assert.equal(modal.el.querySelector('.cgs-skeleton-stack'), null);
        assert.equal(modal.el.querySelector('[data-slot="scan-status"]')?.textContent, 'Scan cancelled');

        // Reopen and verify non-JSON 500 error handling
        modal.open('scanner');
        scanMode = 'html_500';
        scanBtn.click();
        await flushMicrotasks(4);
        assert.ok(modal.el.querySelector('[data-slot="scan-table-body"]')?.textContent?.includes('HTTP 500'));

        // JSON error with HTML must be escaped
        scanMode = 'json_err_xss';
        scanBtn.click();
        await flushMicrotasks(4);
        assert.equal(modal.el.querySelector('[data-slot="scan-table-body"] img'), null);
        assert.ok(modal.el.querySelector('[data-slot="scan-table-body"]')?.textContent?.includes('Denied <img src=x>'));

        // Scan result with null entry + NaN/Inf + XSS renders safely
        scanMode = 'null_entries';
        scanBtn.click();
        await flushMicrotasks(4);
        assert.equal(modal.el.querySelector('[data-slot="scan-table-body"] img'), null);
        assert.ok(modal.el.querySelector('[data-slot="scan-table-body"]')?.textContent?.includes('N/A'));

        // Keyboard Space on benchmark row switches preset
        const benchRow = modal.el.querySelector('tr[data-preset="simba_agn_quenched"]') as HTMLElement;
        assert.ok(benchRow);
        benchRow.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }));
        assert.equal(internal.buildPayload().preset, 'simba_agn_quenched');
      } finally {
        modal.destroy();
        globalThis.fetch = origFetch;
      }
    });
  });

  it('survives empty steps, null entries, non-finite fields, missing peeples14_budget, and re-entrant destroy()', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      const origRaf = globalThis.requestAnimationFrame;
      const origCancelRaf = globalThis.cancelAnimationFrame;

      const canceledRafs: number[] = [];
      let rafSeq = 0;
      globalThis.requestAnimationFrame = (() => ++rafSeq) as typeof requestAnimationFrame;
      globalThis.cancelAnimationFrame = ((id: number) => {
        canceledRafs.push(id);
      }) as typeof cancelAnimationFrame;

      const exportSignals: AbortSignal[] = [];
      const exportDeferred = deferred<Response>();
      const notices: string[] = [];
      let mode: 'http_err' | 'bad_shape' | 'empty_steps' | 'nan_xss' = 'http_err';

      globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/api/cosmo-evo/export')) {
          if (init?.signal) exportSignals.push(init.signal);
          return exportDeferred.promise;
        }
        if (mode === 'http_err') return makeJsonResponse({}, false, 502);
        if (mode === 'bad_shape') return makeJsonResponse({ bad: true });
        if (mode === 'empty_steps') {
          return makeJsonResponse(
            makeCosmoEvoResult({
              steps: [],
              shmr_curve: [],
              preset_comparison: [],
              peeples14_budget: null,
            }),
          );
        }
        return makeJsonResponse(
          makeCosmoEvoResult({
            suite: 'FIRE <img src=x>',
            actual_log10_m_vir_z0: NaN,
            log10_m_shock: NaN,
            z_shock_crossing: NaN,
            z_quench: NaN,
            peak_sfr_msun_yr: NaN,
            final_f_baryon_halo_over_fb: NaN,
            final_f_cold: NaN,
            final_f_z_retained: NaN,
            max_baryon_conservation_err: NaN,
            elapsed_ms: NaN,
            peeples14_budget: {
              label: 'P14',
              f_z_stars: NaN,
              f_z_ism_dust: Infinity,
              f_z_cgm: NaN,
              f_z_lost: NaN,
              f_z_retained_total: NaN,
              reference: '',
            },
            shmr_curve: [
              null,
              { log10_m_vir: NaN, behroozi19_z0: 0.2, behroozi19_z2: 0.1, moster18_z0: 0.1 },
              { log10_m_vir: 12, behroozi19_z0: NaN, behroozi19_z2: Infinity, moster18_z0: NaN },
            ],
            steps: [
              null,
              {
                ...makeCosmoEvoStep(0, 2, 3.3),
                t_hubble_gyr: 0,
                m_vir_msun: NaN,
                sfr_msun_yr: NaN,
                sfms_speagle14_sfr: NaN,
                sfms_popesso23_sfr: Infinity,
                mdot_cold_msun_yr: NaN,
                mdot_hot_msun_yr: Infinity,
                f_cold: NaN,
                f_ism: NaN,
                f_cgm_cool: Infinity,
                f_cgm_hot: NaN,
                f_star: NaN,
                f_eject: NaN,
                f_z_stars: NaN,
                f_z_ism: NaN,
                f_z_cgm: NaN,
                f_z_retained: NaN,
                shmr_fstar: NaN,
                delta_log_ssfr_s14: NaN,
                z_cgm_solar: NaN,
              },
            ],
          }),
        );
      }) as typeof fetch;

      let reopenAttempts = 0;
      const modal = new CosmoEvolutionModal({
        onNotify: (msg) => notices.push(msg),
        onClose: () => {
          reopenAttempts += 1;
          modal.open();
        },
      });
      document.body.appendChild(modal.el);
      try {
        // 1. Cold HTTP 502 error
        modal.open();
        await flushMicrotasks(4);
        assert.ok(modal.el.querySelector('[role="alert"]')?.textContent?.includes('HTTP 502'));

        // 2. Malformed shape
        const internal = modal as unknown as {
          refreshAll: () => Promise<void>;
          redrawActiveTab: () => void;
        };
        mode = 'bad_shape';
        await internal.refreshAll();
        assert.ok(modal.el.querySelector('[role="alert"]')?.textContent?.includes('Invalid cosmological evolution response'));

        // 3. Empty steps must not crash badges, playback, or canvases
        mode = 'empty_steps';
        await internal.refreshAll();
        const playBtn = modal.el.querySelector('[data-action="toggle-play"]') as HTMLButtonElement;
        playBtn.click();
        assert.equal(playBtn.getAttribute('aria-pressed'), 'false');
        for (const tab of ['assembly', 'sfh', 'accretion', 'scanner'] as const) {
          modal.open(tab);
          internal.redrawActiveTab();
        }

        // 4. NaN/Inf/null/XSS payload renders all 6 canvases without throwing or injecting HTML
        mode = 'nan_xss';
        await internal.refreshAll();
        assert.equal(modal.el.querySelector('img'), null);
        assert.ok(!modal.el.querySelector('[data-slot="kpi-strip"]')?.textContent?.includes('NaN'));
        for (const tab of ['assembly', 'sfh', 'accretion', 'scanner'] as const) {
          modal.open(tab);
          internal.redrawActiveTab();
        }

        // 5. Pending export & rAF cleaned up on destroy; re-entrant onClose cannot reopen
        notices.length = 0;
        const csvBtn = modal.el.querySelector('[data-action="export-csv"]') as HTMLButtonElement;
        csvBtn.click();
        assert.equal(exportSignals.length, 1);

        const beforeReopen = reopenAttempts;
        modal.destroy();
        assert.equal(exportSignals[0].aborted, true);
        assert.ok(canceledRafs.length >= 1);
        assert.equal(modal.isOpen(), false);
        assert.equal(modal.el.isConnected, false);
        assert.equal(reopenAttempts, beforeReopen + 1);

        exportDeferred.resolve(makeJsonResponse({ format: 'csv', filename: 'evo.csv', content: 'z\n0' }));
        await flushMicrotasks(4);
        assert.deepEqual(notices, []);

        modal.open();
        assert.equal(modal.isOpen(), false);
      } finally {
        modal.destroy();
        globalThis.fetch = origFetch;
        globalThis.requestAnimationFrame = origRaf;
        globalThis.cancelAnimationFrame = origCancelRaf;
      }
    });
  });
});
