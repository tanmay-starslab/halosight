import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { CosmicRaysModal } from '../components/CosmicRaysModal';
import { DiskIsmModal, buildDiskIsmCsvExports } from '../components/DiskIsmModal';
import { store } from '../state/store';
import { withDom } from '../test/domHarness';
import type { GalaxyKinematicsResponse, HiH2AnalysisResponse } from '../api/client';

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

function makeMinimalCrResult(overrides?: Partial<Record<string, unknown>>): Record<string, unknown> {
  return {
    source_id: 'fire2_m12i',
    source_label: 'FIRE-2 m12i <img src=x>',
    transport_mode: 'combined',
    transport_label: 'Combined <b>Mode</b>',
    m200c_msun: 1e12,
    r200c_kpc: 210,
    sfr_msun_yr: 2.5,
    sigma_gas_msun_pc2: 12,
    log10_kappa_par: 29.48,
    anisotropy_factor: 0.33,
    epsilon_cr: 0.1,
    b0_ug: 6.5,
    v_adv0_kms: 120,
    summary: {
      e_dot_cr_erg_s: 3e41,
      kappa_eff_cm2_s: 1e29,
      peak_pcr_over_pth: 1.8,
      r_peak_ratio_kpc: 45,
      pcr_over_pth_at_10kpc: 0.9,
      pcr_over_pth_at_50kpc: 1.7,
      pcr_over_pth_at_100kpc: 0.6,
      cs_boost_at_50kpc: 1.4,
      min_tcool_tff_th: 8.5,
      min_tcool_tff_cr: 16.2,
      precipitation_suppressed: true,
      total_hadronic_loss_erg_s: 1e40,
      total_coulomb_loss_erg_s: 5e39,
      total_alfven_heating_erg_s: 2e40,
      l_gamma_erg_s: 1e39,
      l_gamma_cal_erg_s: 1e40,
      f_cal: 0.1,
      dominant_support_regime: 'CR-Supported',
    },
    shells: [
      {
        r_kpc: 10,
        r_over_rvir: 0.05,
        nh_cm3: 0.01,
        ne_cm3: 0.011,
        temp_k: 1e6,
        b_ug: 3,
        v_alfven_kms: 65,
        v_adv_kms: 80,
        e_cr_cgs: 1e-12,
        p_cr_cgs: 3e-13,
        p_th_cgs: 4e-13,
        p_b_cgs: 2e-13,
        p_cr_over_p_th: 0.75,
        f_nonthermal: 0.4,
        p_cr_diffusion_cgs: 2e-13,
        p_cr_streaming_cgs: 2.5e-13,
        p_cr_combined_cgs: 3e-13,
        ratio_diffusion: 0.5,
        ratio_streaming: 0.6,
        ratio_combined: 0.75,
        cs_th_kms: 150,
        cs_eff_kms: 195,
        cs_boost_factor: 1.3,
        t_cool_myr: 500,
        t_ff_myr: 40,
        tcool_over_tff_th: 12.5,
        tcool_over_tff_cr: 22,
        lambda_had_cgs: 1e-29,
        lambda_coul_cgs: 1e-30,
        gamma_alfven_cgs: 1e-28,
        tau_had_myr: 800,
        tau_coul_myr: 1500,
        tau_diff_myr: 40,
        tau_stream_myr: 150,
        tau_adv_myr: 120,
      },
      {
        r_kpc: 50,
        r_over_rvir: 0.25,
        nh_cm3: 0.001,
        ne_cm3: 0.0011,
        temp_k: 8e5,
        b_ug: 1,
        v_alfven_kms: 55,
        v_adv_kms: 60,
        e_cr_cgs: 2e-13,
        p_cr_cgs: 6e-14,
        p_th_cgs: 3.5e-14,
        p_b_cgs: 4e-14,
        p_cr_over_p_th: 1.7,
        f_nonthermal: 0.6,
        p_cr_diffusion_cgs: 4e-14,
        p_cr_streaming_cgs: 5e-14,
        p_cr_combined_cgs: 6e-14,
        ratio_diffusion: 1.1,
        ratio_streaming: 1.4,
        ratio_combined: 1.7,
        cs_th_kms: 130,
        cs_eff_kms: 185,
        cs_boost_factor: 1.42,
        t_cool_myr: 1800,
        t_ff_myr: 120,
        tcool_over_tff_th: 15,
        tcool_over_tff_cr: 30,
        lambda_had_cgs: 1e-31,
        lambda_coul_cgs: 1e-32,
        gamma_alfven_cgs: 1e-30,
        tau_had_myr: 5000,
        tau_coul_myr: 9000,
        tau_diff_myr: 600,
        tau_stream_myr: 900,
        tau_adv_myr: 800,
      },
    ],
    ion_profile: [
      {
        b_over_rvir: 0.2,
        b_kpc: 42,
        fc_mgii_th: 0.2,
        fc_mgii_cr: 0.45,
        fc_civ_th: 0.4,
        fc_civ_cr: 0.7,
        fc_ovi_th: 0.55,
        fc_ovi_cr: 0.85,
        log_n_mgii_th: 12.1,
        log_n_mgii_cr: 12.8,
        log_n_civ_th: 13.5,
        log_n_civ_cr: 14.0,
        log_n_ovi_th: 14.1,
        log_n_ovi_cr: 14.6,
      },
    ],
    ion_summaries: [
      {
        ion: 'OVI',
        label: 'O VI',
        threshold_log_n: 14.0,
        fc_inner_th: 0.55,
        fc_inner_cr: 0.85,
        delta_fc_inner: 0.3,
        mean_log_n_th: 14.1,
        mean_log_n_cr: 14.6,
        delta_log_n_dex: 0.5,
        cos_halos_fc_lo: 0.72,
        cos_halos_fc_hi: 0.94,
      },
    ],
    spectrum: [
      {
        energy_gev: 1.0,
        e2_dn_de_ev_cm3: 0.5,
        uncooled_ref_ev_cm3: 0.8,
        local_ism_ref_ev_cm3: 0.4,
        dominant_process: 'diffusion',
      },
      {
        energy_gev: 10.0,
        e2_dn_de_ev_cm3: 0.2,
        uncooled_ref_ev_cm3: 0.4,
        local_ism_ref_ev_cm3: 0.15,
        dominant_process: 'diffusion',
      },
    ],
    calorimetry: {
      source_label: 'FIRE-2 m12i',
      sfr_msun_yr: 2.5,
      sigma_gas_msun_pc2: 12,
      epsilon_cr: 0.1,
      kappa_eff_cm2_s: 1e29,
      e_dot_cr_erg_s: 3e41,
      l_gamma_cal_erg_s: 1e40,
      l_gamma_erg_s: 1e39,
      f_cal: 0.1,
      f_cal_disk: 0.08,
      f_cal_halo: 0.02,
      l_synch_1p4ghz_erg_s: 1e38,
      l_ic_erg_s: 5e38,
      u_b_erg_cm3: 1e-12,
      u_rad_erg_cm3: 8e-13,
      synch_to_ic_ratio: 1.25,
      regime_label: 'Escaping',
      fermi_galaxies: [
        {
          name: 'M82',
          galaxy_type: 'Starburst',
          distance_mpc: 3.5,
          sfr_msun_yr: 10,
          sfr_err_dex: 0.1,
          sigma_gas_msun_pc2: 300,
          l_gamma_erg_s: 1.5e40,
          l_gamma_err_dex: 0.1,
          f_cal_approx: 0.35,
          has_agn_contrib: false,
          citation: 'Ackermann+12',
        },
        {
          name: 'BadGal',
          galaxy_type: 'Invalid',
          distance_mpc: Number.NaN,
          sfr_msun_yr: Number.NaN,
          sfr_err_dex: Number.NaN,
          sigma_gas_msun_pc2: Number.POSITIVE_INFINITY,
          l_gamma_erg_s: -1,
          l_gamma_err_dex: Number.NaN,
          f_cal_approx: Number.NaN,
          has_agn_contrib: true,
          citation: 'test',
        },
      ],
      sfr_locus: [
        {
          sfr_msun_yr: 0.1,
          l_gamma_cal_erg_s: 4e38,
          l_gamma_model_erg_s: 1e37,
          f_cal_model: 0.025,
          cta_threshold_d3p5_erg_s: 5e38,
          cta_threshold_d10_erg_s: 4e39,
        },
        {
          sfr_msun_yr: 10,
          l_gamma_cal_erg_s: 4e40,
          l_gamma_model_erg_s: 1e40,
          f_cal_model: 0.25,
          cta_threshold_d3p5_erg_s: 5e38,
          cta_threshold_d10_erg_s: 4e39,
        },
      ],
    },
    provenance: 'test-fixture',
    elapsed_ms: 4.2,
    ...overrides,
  };
}

function makeMinimalKinematics(overrides?: Partial<GalaxyKinematicsResponse>): GalaxyKinematicsResponse {
  return {
    snapshot_name: 'TNG50_Subhalo_42',
    redshift: 0.1,
    stars_synthesized: false,
    num_stars_total: 1000,
    num_stars_aperture: 800,
    stellar_mass_msun: 5e10,
    stellar_mass_aperture_msun: 4e10,
    r_half_star_kpc: 4.5,
    aperture_kpc: 30,
    dm_m200c_used_msun: 1e12,
    center_kpc: [0, 0, 0],
    bulk_vel_kms: [0, 0, 0],
    l_hat: [0, 0, 1],
    x_hat: [1, 0, 0],
    y_hat: [0, 1, 0],
    circ_above_07_frac: 0.55,
    circ_above_07_minus_below_neg07: 0.5,
    circ_twice_below_0_frac: 0.22,
    kappa_rot: 0.62,
    j_star_kpc_kms: 1200,
    b_over_a: 0.88,
    c_over_a: 0.35,
    triaxiality: 0.25,
    v_max_kms: 220,
    circularity_hist: [
      { eps_min: -1.0, eps_max: -0.5, eps_center: -0.75, pdf: 0.2, mass_frac: 0.1, count: 80 },
      { eps_min: 0.5, eps_max: 1.0, eps_center: 0.75, pdf: 1.2, mass_frac: 0.6, count: 480 },
    ],
    rotation_curve: [
      {
        r_min_kpc: 0,
        r_max_kpc: 5,
        r_mid_kpc: 2.5,
        v_circ_kms: 180,
        star_v_rot_kms: 140,
        star_sigma_kms: 65,
        star_v_over_sigma: 2.15,
        star_count: 300,
        gas_v_rot_kms: 170,
        gas_sigma_kms: 25,
        gas_v_over_sigma: 6.8,
        gas_count: 200,
      },
      {
        r_min_kpc: 5,
        r_max_kpc: 15,
        r_mid_kpc: 10,
        v_circ_kms: 220,
        star_v_rot_kms: 200,
        star_sigma_kms: 45,
        star_v_over_sigma: 4.44,
        star_count: 500,
        gas_v_rot_kms: 215,
        gas_sigma_kms: 18,
        gas_v_over_sigma: 11.94,
        gas_count: 350,
      },
    ],
    elapsed_ms: 8.5,
    source: 'fixture',
    is_demo_fallback: false,
    detected_subhalo_id: 42,
    csv: 'eps,pdf\n0.75,1.2\n',
    ...overrides,
  };
}

function makeMinimalHiH2(overrides?: Partial<HiH2AnalysisResponse>): HiH2AnalysisResponse {
  return {
    snapshot_name: 'TNG50_Subhalo_42',
    redshift: 0.1,
    model: 'br06',
    model_name: 'Blitz & Rosolowsky (2006)',
    pixel_kpc: 1.0,
    max_radius_kpc: 15,
    has_explicit_sfr: true,
    m_hi_msun: 6e9,
    m_h2_msun: 2e9,
    m_neutral_h_msun: 8e9,
    mass_conservation_rel_err: 1.2e-14,
    f_h2: 0.25,
    r_half_hi_kpc: 8.2,
    r_half_h2_kpc: 3.4,
    r_mol_transition_kpc: 5.5,
    total_sfr_msun_yr: 1.8,
    tau_dep_h2_gyr: 1.1,
    radial_profile: [
      {
        r_min_kpc: 0,
        r_max_kpc: 5,
        r_mid_kpc: 2.5,
        sigma_hi_msun_pc2: 8,
        sigma_h2_msun_pc2: 24,
        sigma_neutral_msun_pc2: 32,
        sigma_gas_msun_pc2: 42,
        sigma_sfr_msun_yr_kpc2: 0.02,
        f_h2: 0.75,
      },
      {
        r_min_kpc: 5,
        r_max_kpc: 15,
        r_mid_kpc: 10,
        sigma_hi_msun_pc2: 6,
        sigma_h2_msun_pc2: 2,
        sigma_neutral_msun_pc2: 8,
        sigma_gas_msun_pc2: 11,
        sigma_sfr_msun_yr_kpc2: 0.002,
        f_h2: 0.25,
      },
    ],
    ks_pixels: [
      {
        x_kpc: 1,
        y_kpc: 1,
        r_kpc: 1.4,
        sigma_gas: 30,
        sigma_hi: 8,
        sigma_h2: 22,
        sigma_sfr: 0.015,
        tau_dep_gyr: 1.47,
      },
    ],
    ks_reference_lines: [
      { label: '1 Gyr', tau_dep_gyr: 1.0, slope: 1.0, intercept: -3.0, basis: 'h2' },
      { label: 'K98', tau_dep_gyr: null, slope: 1.4, intercept: -3.6, basis: 'gas' },
    ],
    elapsed_ms: 5.1,
    source: 'fixture',
    is_demo_fallback: false,
    detected_subhalo_id: 42,
    csv: 'r_kpc,sigma_hi,sigma_h2\n2.5,8,24\n',
    ...overrides,
  };
}

describe('CosmicRaysModal hardening', () => {
  it('sets WAI-ARIA attributes, handles Escape, guards backdrop drag-close, and avoids duplicate open() fetches', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      const calls: Array<{ url: string; signal?: AbortSignal | null }> = [];
      globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
        const url = String(input);
        calls.push({ url, signal: init?.signal });
        if (url.includes('/api/cr/benchmarks')) {
          return makeJsonResponse({ presets: [] });
        }
        return makeJsonResponse(makeMinimalCrResult());
      }) as typeof fetch;

      const opener = document.createElement('button');
      opener.textContent = 'Open CR';
      document.body.appendChild(opener);
      opener.focus();

      const modal = new CosmicRaysModal();
      document.body.appendChild(modal.el);

      try {
        assert.equal(modal.el.getAttribute('aria-hidden'), 'true');
        const dialog = modal.el.querySelector('[role="dialog"]');
        assert.equal(dialog?.getAttribute('aria-modal'), 'true');
        const tabpanel = modal.el.querySelector('[role="tabpanel"]');
        assert.equal(tabpanel?.getAttribute('aria-labelledby'), 'cr-tab-support');
        const combinedBtn = modal.el.querySelector('[data-mode="combined"]');
        const diffBtn = modal.el.querySelector('[data-mode="diffusion"]');
        assert.equal(combinedBtn?.getAttribute('aria-pressed'), 'true');
        assert.equal(diffBtn?.getAttribute('aria-pressed'), 'false');

        modal.open();
        await new Promise((resolve) => setTimeout(resolve, 15));
        assert.equal(modal.isOpen(), true);
        assert.equal(modal.el.getAttribute('aria-hidden'), 'false');
        const countAfterOpen = calls.length;
        assert.ok(countAfterOpen >= 2);
        assert.ok(calls.every((c) => c.signal instanceof AbortSignal));

        // Re-calling open() with a new tab switches tab without refetching.
        modal.open('calorimetry');
        assert.equal(calls.length, countAfterOpen);
        assert.equal(tabpanel?.getAttribute('aria-labelledby'), 'cr-tab-calorimetry');

        // Pointer drag starting inside card and released on backdrop must NOT close modal.
        dialog?.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 }));
        modal.el.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, button: 0 }));
        modal.el.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0 }));
        assert.equal(modal.isOpen(), true);

        // Escape key closes via ModalFocusTrap.
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        assert.equal(modal.isOpen(), false);
        assert.equal(modal.el.getAttribute('aria-hidden'), 'true');

        // Re-open and verify direct programmatic backdrop click closes modal.
        modal.open();
        await new Promise((resolve) => setTimeout(resolve, 10));
        modal.el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        assert.equal(modal.isOpen(), false);
      } finally {
        modal.destroy();
        globalThis.fetch = origFetch;
      }

      // Calling open() after destroy() is a no-op and does not fetch.
      const beforeDeadOpen = calls.length;
      modal.open();
      assert.equal(modal.isOpen(), false);
      assert.equal(calls.length, beforeDeadOpen);
    });
  });

  it('rejects empty/NaN/out-of-bounds slider inputs and clamps malformed preset values', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      const payloads: Array<Record<string, unknown>> = [];
      globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/api/cr/benchmarks')) {
          return makeJsonResponse({
            presets: [
              {
                id: 'bad_preset',
                name: 'Bad Preset <img src=x>',
                log10_kappa_par: Number.POSITIVE_INFINITY,
                epsilon_cr: 99,
                sfr_msun_yr: -5,
                transport_mode: 'invalid_mode',
              },
            ],
          });
        }
        if (typeof init?.body === 'string') {
          payloads.push(JSON.parse(init.body) as Record<string, unknown>);
        }
        return makeJsonResponse(makeMinimalCrResult());
      }) as typeof fetch;

      const modal = new CosmicRaysModal();
      document.body.appendChild(modal.el);
      try {
        modal.open();
        await new Promise((resolve) => setTimeout(resolve, 20));

        const kappaEl = modal.el.querySelector('[data-slot="kappa"]') as HTMLInputElement;
        const epsEl = modal.el.querySelector('[data-slot="eps"]') as HTMLInputElement;
        const sfrEl = modal.el.querySelector('[data-slot="sfr"]') as HTMLInputElement;
        const kappaVal = modal.el.querySelector('[data-slot="kappa-val"]') as HTMLElement;
        const epsVal = modal.el.querySelector('[data-slot="eps-val"]') as HTMLElement;
        const sfrVal = modal.el.querySelector('[data-slot="sfr-val"]') as HTMLElement;

        const setMockValue = (el: HTMLInputElement, val: string) => {
          Object.defineProperty(el, 'value', { configurable: true, get: () => val });
        };
        const restoreValue = (el: HTMLInputElement) => {
          Reflect.deleteProperty(el, 'value');
        };
        setMockValue(kappaEl, '');
        kappaEl.dispatchEvent(new Event('input', { bubbles: true }));
        assert.equal(kappaVal.textContent, '29.48');
        restoreValue(kappaEl);

        setMockValue(epsEl, 'NaN');
        epsEl.dispatchEvent(new Event('input', { bubbles: true }));
        assert.equal(epsVal.textContent, '0.10');
        restoreValue(epsEl);

        setMockValue(sfrEl, 'Infinity');
        sfrEl.dispatchEvent(new Event('input', { bubbles: true }));
        assert.equal(sfrVal.textContent, '2.50');
        restoreValue(sfrEl);

        // Select malformed preset: kappa stays finite, eps clamped to 0.30, sfr clamped to 0.05.
        const presetSelect = modal.el.querySelector('[data-slot="preset"]') as HTMLSelectElement;
        presetSelect.value = 'bad_preset';
        presetSelect.dispatchEvent(new Event('change', { bubbles: true }));
        await new Promise((resolve) => setTimeout(resolve, 20));

        const last = payloads[payloads.length - 1];
        assert.ok(last);
        assert.equal(last.log10_kappa_par, 29.48);
        assert.equal(last.epsilon_cr, 0.3);
        assert.equal(last.sfr_msun_yr, 0.05);
        assert.equal(last.transport_mode, 'combined');
        assert.equal(presetSelect.innerHTML.includes('<option value="bad_preset">Bad Preset &lt;img src=x&gt;</option>'), true);
      } finally {
        modal.destroy();
        globalThis.fetch = origFetch;
      }
    });
  });

  it('handles empty shells, NaN metrics, malformed payloads, safe errors, and clipboard copy failure', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      const notices: Array<{ msg: string; sub?: string }> = [];
      let mode: 'empty_nan' | 'malformed' = 'empty_nan';
      const exportSignals: AbortSignal[] = [];

      globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/api/cr/benchmarks')) {
          return makeJsonResponse({ presets: [] });
        }
        if (url.includes('/api/cr/export')) {
          if (init?.signal) exportSignals.push(init.signal);
          return {
            ok: true,
            status: 200,
            text: async () => '\\begin{deluxetable*}ok\\end{deluxetable*}',
          } as unknown as Response;
        }
        if (mode === 'malformed') {
          return makeJsonResponse({ nope: true });
        }
        return makeJsonResponse(
          makeMinimalCrResult({
            shells: [],
            ion_profile: [],
            ion_summaries: [
              {
                ion: 'OVI',
                label: 'O VI <svg>',
                threshold_log_n: Number.NaN,
                fc_inner_th: Number.NaN,
                fc_inner_cr: Number.POSITIVE_INFINITY,
                delta_fc_inner: Number.NaN,
                mean_log_n_th: Number.NaN,
                mean_log_n_cr: Number.NaN,
                delta_log_n_dex: Number.NaN,
                cos_halos_fc_lo: Number.NaN,
                cos_halos_fc_hi: Number.NaN,
              },
            ],
            spectrum: [],
            elapsed_ms: Number.NaN,
            summary: {
              e_dot_cr_erg_s: Number.NaN,
              kappa_eff_cm2_s: Number.NaN,
              peak_pcr_over_pth: Number.NaN,
              r_peak_ratio_kpc: Number.NaN,
              pcr_over_pth_at_10kpc: Number.NaN,
              pcr_over_pth_at_50kpc: Number.NaN,
              pcr_over_pth_at_100kpc: Number.NaN,
              cs_boost_at_50kpc: Number.NaN,
              min_tcool_tff_th: Number.NaN,
              min_tcool_tff_cr: Number.NaN,
              precipitation_suppressed: false,
              total_hadronic_loss_erg_s: Number.NaN,
              total_coulomb_loss_erg_s: Number.NaN,
              total_alfven_heating_erg_s: Number.NaN,
              l_gamma_erg_s: Number.POSITIVE_INFINITY,
              l_gamma_cal_erg_s: Number.NaN,
              f_cal: Number.NaN,
              dominant_support_regime: 'Test',
            },
          }),
        );
      }) as typeof fetch;

      // Force clipboard unavailable so copyTextToClipboard returns false.
      const origClipboard = Object.getOwnPropertyDescriptor(globalThis.navigator, 'clipboard');
      Object.defineProperty(globalThis.navigator, 'clipboard', {
        configurable: true,
        value: { writeText: async () => { throw new Error('denied'); } },
      });

      const modal = new CosmicRaysModal({ onNotify: (msg, sub) => notices.push({ msg, sub }) });
      document.body.appendChild(modal.el);
      try {
        // First test malformed payload with cold result.
        mode = 'malformed';
        modal.open();
        await new Promise((resolve) => setTimeout(resolve, 20));
        const alertHtml = modal.el.querySelector('[data-slot="sidebar"]')?.innerHTML ?? '';
        assert.match(alertHtml, /role="alert"/);
        assert.match(alertHtml, /Invalid Cosmic Ray transport response/);

        // Next load empty-shells + NaN payload and cycle through all 4 tabs without throwing.
        mode = 'empty_nan';
        const presetSelect = modal.el.querySelector('[data-slot="preset"]') as HTMLSelectElement;
        presetSelect.value = 'm82_starburst';
        presetSelect.dispatchEvent(new Event('change', { bubbles: true }));
        await new Promise((resolve) => setTimeout(resolve, 20));

        const sidebar = modal.el.querySelector('[data-slot="sidebar"]') as HTMLElement;
        assert.equal(sidebar.innerHTML.includes('No shell data'), true);
        assert.equal(sidebar.innerHTML.includes('NaN'), false);
        assert.equal(sidebar.innerHTML.includes('Infinity'), false);

        for (const tab of ['calorimetry', 'instability', 'spectrum'] as const) {
          const btn = modal.el.querySelector(`[data-tab="${tab}"]`) as HTMLButtonElement;
          btn.click();
          assert.equal(sidebar.innerHTML.includes('NaN'), false, `Tab ${tab} leaked NaN`);
          assert.equal(sidebar.innerHTML.includes('Infinity'), false, `Tab ${tab} leaked Infinity`);
          assert.equal(sidebar.innerHTML.includes('<svg>'), false, `Tab ${tab} leaked unescaped tag`);
        }

        // Copy LaTeX when clipboard denies must report Copy failed, not Copied.
        const copyBtn = modal.el.querySelector('[data-export="copy-latex"]') as HTMLButtonElement;
        copyBtn.click();
        await new Promise((resolve) => setTimeout(resolve, 20));
        assert.equal(exportSignals.length, 1);
        assert.equal(notices[notices.length - 1]?.msg, 'Copy failed');
      } finally {
        modal.destroy();
        globalThis.fetch = origFetch;
        if (origClipboard) {
          Object.defineProperty(globalThis.navigator, 'clipboard', origClipboard);
        }
      }
    });
  });

  it('cancels stale open() benchmark continuation on rapid close/reopen', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      const bench1 = deferred<Response>();
      const bench2 = deferred<Response>();
      let benchCalls = 0;
      let transportCalls = 0;
      const benchSignals: AbortSignal[] = [];

      globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/api/cr/benchmarks')) {
          benchCalls += 1;
          if (init?.signal) benchSignals.push(init.signal);
          return benchCalls === 1 ? bench1.promise : bench2.promise;
        }
        transportCalls += 1;
        return makeJsonResponse(makeMinimalCrResult());
      }) as typeof fetch;

      const modal = new CosmicRaysModal();
      document.body.appendChild(modal.el);
      try {
        modal.open();
        modal.close({ silent: true });
        assert.equal(benchSignals[0].aborted, true);

        modal.open();
        bench1.resolve(makeJsonResponse({ presets: [] }));
        await new Promise((resolve) => setTimeout(resolve, 10));
        assert.equal(transportCalls, 0, 'stale open() continuation must not invoke runCompute()');

        bench2.resolve(makeJsonResponse({ presets: [] }));
        await new Promise((resolve) => setTimeout(resolve, 15));
        assert.equal(transportCalls, 1);
      } finally {
        modal.destroy();
        globalThis.fetch = origFetch;
      }
    });
  });
});

describe('DiskIsmModal hardening', () => {
  it('buildDiskIsmCsvExports safely handles null and non-string fields', () => {
    assert.deepEqual(buildDiskIsmCsvExports(null, null, 'br06'), []);
    const items = buildDiskIsmCsvExports(
      { snapshot_name: 123 as unknown as string, csv: 'a,b\n1,2' },
      { csv: null as unknown as string },
      'k13',
    );
    assert.equal(items.length, 1);
    assert.equal(items[0].filename, 'galaxy_disk_kinematics.csv');
    assert.equal(items[0].content, 'a,b\n1,2\n');
  });

  it('re-injects styles across isolated DOMs, handles applyMacroParams models, Escape, and backdrop drag guard', async () => {
    const checkDom = async () => {
      await withDom(async ({ document }) => {
        const origFetch = globalThis.fetch;
        globalThis.fetch = (async (input: unknown) => {
          const url = String(input);
          if (url.includes('/api/analysis/galaxy-kinematics')) {
            return makeJsonResponse(makeMinimalKinematics());
          }
          return makeJsonResponse(makeMinimalHiH2());
        }) as typeof fetch;

        const modal = new DiskIsmModal();
        document.body.appendChild(modal.el);
        try {
          assert.ok(document.getElementById('cgs-disk-ism-styles'), 'style tag must exist in each DOM');
          assert.equal(modal.el.getAttribute('aria-hidden'), 'true');
          assert.equal(modal.el.querySelector('[data-h2-model="br06"]')?.getAttribute('aria-pressed'), 'true');
          assert.equal(modal.el.querySelector('[data-h2-model="k13"]')?.getAttribute('aria-pressed'), 'false');
          assert.equal(modal.el.querySelector('[data-ks-basis="h2"]')?.getAttribute('aria-pressed'), 'true');

          // Legacy kmt09 alias maps to k13; gk11 works; invalid string is ignored.
          modal.applyMacroParams({ h2Model: 'kmt09', computeKs: false });
          assert.equal(modal.el.querySelector('[data-h2-model="k13"]')?.getAttribute('aria-pressed'), 'true');
          assert.equal(modal.el.querySelector('[data-ks-basis="gas"]')?.getAttribute('aria-pressed'), 'true');
          modal.applyMacroParams({ h2Model: 'gk11' });
          assert.equal(modal.el.querySelector('[data-h2-model="gk11"]')?.getAttribute('aria-pressed'), 'true');
          modal.applyMacroParams({ h2Model: 'unknown_model' });
          assert.equal(modal.el.querySelector('[data-h2-model="gk11"]')?.getAttribute('aria-pressed'), 'true');

          modal.open();
          await new Promise((resolve) => setTimeout(resolve, 20));
          assert.equal(modal.isModalOpen(), true);
          assert.equal(modal.el.getAttribute('aria-hidden'), 'false');

          // Drag from dialog to backdrop must not close.
          const dialog = modal.el.querySelector('.diskism-dialog');
          dialog?.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 }));
          modal.el.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, button: 0 }));
          modal.el.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0 }));
          assert.equal(modal.isModalOpen(), true);

          // Escape closes modal.
          document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
          assert.equal(modal.isModalOpen(), false);
          assert.equal(modal.el.getAttribute('aria-hidden'), 'true');
        } finally {
          modal.destroy();
          globalThis.fetch = origFetch;
        }
      });
    };

    await checkDom();
    await checkDom();
  });

  it('aborts superseded requests, renders safe error text for malformed payloads, and handles NaN/empty panel data', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      const origRaf = globalThis.requestAnimationFrame;
      const origCancelRaf = globalThis.cancelAnimationFrame;
      const rafCallbacks: Array<{ id: number; cb: FrameRequestCallback; cancelled: boolean }> = [];
      let nextRafId = 1;

      globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
        const id = nextRafId++;
        rafCallbacks.push({ id, cb, cancelled: false });
        return id;
      }) as typeof requestAnimationFrame;
      globalThis.cancelAnimationFrame = ((id: number) => {
        const entry = rafCallbacks.find((r) => r.id === id);
        if (entry) entry.cancelled = true;
      }) as typeof cancelAnimationFrame;

      const reqs: Array<{ url: string; body?: string; signal?: AbortSignal | null; def: Deferred<Response> }> = [];
      globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
        const def = deferred<Response>();
        reqs.push({
          url: String(input),
          body: typeof init?.body === 'string' ? init.body : undefined,
          signal: init?.signal,
          def,
        });
        return def.promise;
      }) as typeof fetch;

      const prevObj = store.get().activeObject;
      store.patch({ activeObject: { ...prevObj, hdf5Path: 'cutout_99999999999999999999999999.hdf5', rawId: 'subhalo_123', name: 'G123', id: 'g123' } });

      const modal = new DiskIsmModal();
      document.body.appendChild(modal.el);
      try {
        modal.open();
        assert.equal(reqs.length, 2);
        const sentKin = JSON.parse(reqs[0].body ?? '{}') as { subhalo_id?: number };
        assert.equal(sentKin.subhalo_id, 123, 'oversized unsafe integer in hdf5Path must be skipped in favor of safe rawId');
        const firstSignals = reqs.map((r) => r.signal);

        // Close cancels in-flight fetches immediately.
        modal.close({ silent: true });
        assert.ok(firstSignals.every((s) => s?.aborted));
        // Late rejection after close must not overwrite status bar.
        reqs[0].def.reject(new Error('<img src=x> late'));
        reqs[1].def.reject(new Error('<img src=x> late'));
        await new Promise((resolve) => setTimeout(resolve, 10));
        assert.equal(modal.el.querySelector('[data-slot="status"]')?.textContent?.includes('late'), false);

        // Re-open with NaN / empty data and check no NaN strings or exceptions.
        modal.open();
        reqs[2].def.resolve(
          makeJsonResponse(
            makeMinimalKinematics({
              redshift: Number.NaN,
              num_stars_aperture: Number.NaN,
              stellar_mass_msun: -1,
              circ_above_07_frac: Number.NaN,
              circ_twice_below_0_frac: Number.POSITIVE_INFINITY,
              kappa_rot: Number.NaN,
              j_star_kpc_kms: Number.NaN,
              b_over_a: Number.NaN,
              c_over_a: Number.NaN,
              triaxiality: Number.NaN,
              v_max_kms: Number.NaN,
              elapsed_ms: Number.NaN,
              circularity_hist: [
                { eps_min: Number.NaN, eps_max: 0.5, eps_center: 0, pdf: Number.NaN, mass_frac: 0, count: 0 },
              ],
              rotation_curve: [
                {
                  r_min_kpc: 0,
                  r_max_kpc: Number.NaN,
                  r_mid_kpc: 1,
                  v_circ_kms: Number.NaN,
                  star_v_rot_kms: null,
                  star_sigma_kms: null,
                  star_v_over_sigma: null,
                  star_count: 0,
                  gas_v_rot_kms: null,
                  gas_sigma_kms: null,
                  gas_v_over_sigma: null,
                  gas_count: 0,
                },
              ],
            }),
          ),
        );
        reqs[3].def.resolve(
          makeJsonResponse(
            makeMinimalHiH2({
              mass_conservation_rel_err: Number.NaN,
              pixel_kpc: Number.NaN,
              elapsed_ms: Number.NaN,
              max_radius_kpc: Number.NaN,
              m_hi_msun: Number.NaN,
              m_h2_msun: 0,
              f_h2: Number.NaN,
              r_half_hi_kpc: Number.NaN,
              r_half_h2_kpc: Number.NaN,
              r_mol_transition_kpc: Number.NaN,
              total_sfr_msun_yr: Number.NaN,
              tau_dep_h2_gyr: Number.NaN,
              radial_profile: [
                {
                  r_min_kpc: 0,
                  r_max_kpc: 5,
                  r_mid_kpc: Number.NaN,
                  sigma_hi_msun_pc2: Number.NaN,
                  sigma_h2_msun_pc2: 10,
                  sigma_neutral_msun_pc2: 10,
                  sigma_gas_msun_pc2: 10,
                  sigma_sfr_msun_yr_kpc2: 0.01,
                  f_h2: 1,
                },
              ],
              ks_pixels: [
                {
                  x_kpc: 1,
                  y_kpc: 1,
                  r_kpc: Number.NaN,
                  sigma_gas: 10,
                  sigma_hi: 5,
                  sigma_h2: 5,
                  sigma_sfr: 0.01,
                  tau_dep_gyr: Number.NaN,
                },
              ],
              ks_reference_lines: [
                { label: 'Bad', tau_dep_gyr: 1, slope: Number.NaN, intercept: 0, basis: 'h2' },
              ],
            }),
          ),
        );
        await new Promise((resolve) => setTimeout(resolve, 15));
        // Execute queued draw RAF.
        const pendingRaf = rafCallbacks.filter((r) => !r.cancelled);
        assert.ok(pendingRaf.length >= 1);
        for (const r of pendingRaf) r.cb(Date.now());

        const pillsText = modal.el.textContent ?? '';
        assert.equal(pillsText.includes('NaN'), false);
        assert.equal(pillsText.includes('Infinity'), false);

        // Switching model queues a draw RAF that close() cancels.
        const k13Btn = modal.el.querySelector('[data-h2-model="k13"]') as HTMLButtonElement;
        k13Btn.click();
        reqs[4].def.resolve(makeJsonResponse(makeMinimalHiH2({ model: 'k13' })));
        await new Promise((resolve) => setTimeout(resolve, 15));
        const rafBeforeClose = rafCallbacks[rafCallbacks.length - 1];
        assert.equal(rafBeforeClose.cancelled, false);
        modal.close({ silent: true });
        assert.equal(rafBeforeClose.cancelled, true, 'close() must cancel pending draw RAF');

        // Malformed payload renders safe textContent error.
        modal.open();
        reqs[5].def.resolve(makeJsonResponse({ bad: true }));
        reqs[6].def.resolve(makeJsonResponse({ bad: true }));
        await new Promise((resolve) => setTimeout(resolve, 15));
        const statusEl = modal.el.querySelector('[data-slot="status"]');
        assert.equal(statusEl?.classList.contains('is-error'), true);
        assert.match(statusEl?.textContent ?? '', /Invalid Disk ISM analysis response/);

        // Re-verify exportPng captures snapshot before async toBlob and suppresses post-dispose notification.
        let blobCb: BlobCallback | null = null;
        const origCreateEl = document.createElement.bind(document);
        document.createElement = ((tag: string) => {
          const el = origCreateEl(tag);
          if (tag === 'canvas') {
            (el as HTMLCanvasElement).toBlob = (cb: BlobCallback) => {
              blobCb = cb;
            };
          }
          return el;
        }) as typeof document.createElement;
        const notices: string[] = [];
        const modal2 = new DiskIsmModal({ onNotify: (msg) => notices.push(msg) });
        document.body.appendChild(modal2.el);
        modal2.open();
        reqs[7].def.resolve(makeJsonResponse(makeMinimalKinematics()));
        reqs[8].def.resolve(makeJsonResponse(makeMinimalHiH2()));
        await new Promise((resolve) => setTimeout(resolve, 15));
        const pngBtn = modal2.el.querySelector('[data-action="export-png"]') as HTMLButtonElement;
        pngBtn.click();
        assert.ok(blobCb, 'toBlob callback must be captured before destroy');
        modal2.destroy();
        (blobCb as BlobCallback)(new Blob(['png'], { type: 'image/png' }));
        assert.deepEqual(notices, [], 'destroyed modal must not emit post-dispose PNG notification');
        document.createElement = origCreateEl;
      } finally {
        modal.destroy();
        store.patch({ activeObject: prevObj });
        globalThis.fetch = origFetch;
        globalThis.requestAnimationFrame = origRaf;
        globalThis.cancelAnimationFrame = origCancelRaf;
      }
    });
  });

  it('survives missing h2.model, [null] array entries, and re-entrant onClose during destroy without throwing', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      const origRaf = globalThis.requestAnimationFrame;
      const origCancelRaf = globalThis.cancelAnimationFrame;
      const rafCallbacks: FrameRequestCallback[] = [];

      globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
        rafCallbacks.push(cb);
        return rafCallbacks.length;
      }) as typeof requestAnimationFrame;
      globalThis.cancelAnimationFrame = (() => {}) as typeof cancelAnimationFrame;

      let h2Mode: 'missing_model_empty' | 'null_elements' = 'missing_model_empty';
      globalThis.fetch = (async (input: unknown) => {
        const url = String(input);
        if (url.includes('/api/analysis/galaxy-kinematics')) {
          if (h2Mode === 'null_elements') {
            return makeJsonResponse(
              makeMinimalKinematics({
                circularity_hist: [null as unknown as never],
                rotation_curve: [null as unknown as never],
              }),
            );
          }
          return makeJsonResponse(makeMinimalKinematics());
        }
        if (h2Mode === 'missing_model_empty') {
          return makeJsonResponse({
            radial_profile: [],
            ks_pixels: [],
            ks_reference_lines: [],
          });
        }
        return makeJsonResponse({
          radial_profile: [
            null,
            {
              r_min_kpc: 0,
              r_max_kpc: 2,
              r_mid_kpc: 1,
              sigma_hi_msun_pc2: 8,
              sigma_h2_msun_pc2: 12,
              sigma_neutral_msun_pc2: 20,
              sigma_gas_msun_pc2: 20,
              sigma_sfr_msun_yr_kpc2: 0.01,
              f_h2: 0.6,
            },
          ],
          ks_pixels: [null],
          ks_reference_lines: [null],
        });
      }) as typeof fetch;

      let reopenAttempts = 0;
      const modal = new DiskIsmModal({
        onClose: () => {
          reopenAttempts += 1;
          modal.open();
        },
      });
      document.body.appendChild(modal.el);
      try {
        // 1. Missing model with empty arrays must not throw in drawKsPanel() rAF.
        modal.open();
        await new Promise((resolve) => setTimeout(resolve, 15));
        assert.ok(rafCallbacks.length >= 1);
        for (const cb of rafCallbacks.splice(0)) cb(Date.now());

        // 2. Missing model with non-empty radial_profile + [null] entries across all arrays must not throw.
        h2Mode = 'null_elements';
        const k13Btn = modal.el.querySelector('[data-h2-model="k13"]') as HTMLButtonElement;
        k13Btn.click();
        await new Promise((resolve) => setTimeout(resolve, 15));
        for (const cb of rafCallbacks.splice(0)) cb(Date.now());

        // Switching to a fresh kinematics payload with [null] entries also must not throw.
        modal.applyMacroParams({ h2Model: 'gk11' });
        await new Promise((resolve) => setTimeout(resolve, 15));
        for (const cb of rafCallbacks.splice(0)) cb(Date.now());

        // 3. Coalescing a partial HI/H2 update before the initial full-draw rAF fires must still draw all 4 panels.
        h2Mode = 'null_elements';
        const modalCoal = new DiskIsmModal();
        document.body.appendChild(modalCoal.el);
        try {
          rafCallbacks.splice(0);
          modalCoal.open();
          await new Promise((resolve) => setTimeout(resolve, 15));
          const circCanvas = modalCoal.el.querySelector('[data-canvas="circ"]') as HTMLCanvasElement;
          const rotCanvas = modalCoal.el.querySelector('[data-canvas="rot"]') as HTMLCanvasElement;
          assert.equal(circCanvas.width, 300); // default HTMLCanvasElement width before prepareCanvas()
          const br06Btn = modalCoal.el.querySelector('[data-h2-model="k13"]') as HTMLButtonElement;
          br06Btn.click();
          await new Promise((resolve) => setTimeout(resolve, 15));
          for (const cb of rafCallbacks.splice(0)) cb(Date.now());
          // prepareCanvas() sets width = Math.round(w * dpr) where w >= 120, h >= 90; check height > 150 or != default 150
          assert.notEqual(circCanvas.width, 300, 'circCanvas must still be drawn when refreshHiH2Only coalesces with pending full draw');
          assert.notEqual(rotCanvas.width, 300, 'rotCanvas must still be drawn when refreshHiH2Only coalesces with pending full draw');
        } finally {
          modalCoal.destroy();
        }

        // 4. Re-entrant onClose during destroy() must not reopen modal.
        modal.destroy();
        assert.equal(reopenAttempts, 1);
        assert.equal(modal.isModalOpen(), false);
      } finally {
        modal.destroy();
        globalThis.fetch = origFetch;
        globalThis.requestAnimationFrame = origRaf;
        globalThis.cancelAnimationFrame = origCancelRaf;
      }
    });
  });

  it('CosmicRaysModal survives [null] array entries across all tabs and keeps non-finite f_cal outside math italics', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      globalThis.fetch = (async (input: unknown) => {
        const url = String(input);
        if (url.includes('/api/cr/benchmarks')) {
          return makeJsonResponse({ presets: [] });
        }
        const base = makeMinimalCrResult({
          shells: [null as unknown as never],
          ion_profile: [null as unknown as never],
          ion_summaries: [null as unknown as never],
          spectrum: [null as unknown as never],
        });
        base.calorimetry = {
          ...(base.calorimetry as Record<string, unknown>),
          f_cal: Number.NaN,
          fermi_galaxies: [null as unknown as never],
          sfr_locus: [null as unknown as never],
        };
        return makeJsonResponse(base);
      }) as typeof fetch;

      const modal = new CosmicRaysModal();
      document.body.appendChild(modal.el);
      try {
        modal.open();
        await new Promise((resolve) => setTimeout(resolve, 20));
        for (const tab of ['calorimetry', 'instability', 'spectrum', 'support'] as const) {
          const btn = modal.el.querySelector(`[data-tab="${tab}"]`) as HTMLButtonElement;
          btn.click();
          if (tab === 'calorimetry') {
            const captionHtml = modal.el.querySelector('[data-slot="caption"]')?.innerHTML ?? '';
            assert.equal(captionHtml.includes('N/A'), true);
            assert.equal(/<var[^>]*>N<\/var>/.test(captionHtml), false, 'N/A must stay outside math italics');
          }
        }
      } finally {
        modal.destroy();
        globalThis.fetch = origFetch;
      }
    });
  });
});
