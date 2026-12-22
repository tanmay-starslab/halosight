/**
 * Offline unit tests for IgmEorModal and DmHaloLabModal hardening.
 * Uses the repository's node:test + happy-dom runner with mocked fetch (zero network access).
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { withDom } from '../test/domHarness';
import {
  IgmEorModal,
  clampEorRedshift,
  clampFovDeg,
  clampLyaRedshift,
  clampLyaSkewers,
  clampMeanXHii,
} from '../components/IgmEorModal';
import {
  DmHaloLabModal,
  clampDmMacroRMaxKpc,
  clampUpsilonBulge,
  clampUpsilonDisk,
} from '../components/DmHaloLabModal';

async function flushMicrotasks(ms = 20): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

function makeSampleLyaPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    source: 'synthetic_igm',
    snapshot_name: 'offline-igm',
    redshift: 3.0,
    n_skewers: 64,
    n_pixels: 512,
    box_length_hmpc: 40,
    velocity_length_kms: 4000,
    dv_kms: 7.8,
    mean_flux_raw: 0.62,
    tau_eff_raw: 0.47,
    rescaled: true,
    tau_rescale_factor: 1.05,
    tau_eff_target: 0.49,
    mean_flux: 0.6126,
    tau_eff: 0.49,
    p1d_bins: [
      { k_s_km: 0.002, k_h_mpc: 0.2, p1d_km_s: 20, p1d_err_km_s: 2, delta2_1d: 0.04, delta2_1d_err: 0.004, p1d_comoving_hmpc: 1.2, n_modes: 120 },
      { k_s_km: 0.01, k_h_mpc: 1.0, p1d_km_s: 10, p1d_err_km_s: 1, delta2_1d: 0.1, delta2_1d_err: 0.01, p1d_comoving_hmpc: 0.8, n_modes: 90 },
    ],
    flux_pdf: [
      { flux_center: 0.1, flux_min: 0.0, flux_max: 0.2, pdf: 0.5, count: 10 },
      { flux_center: 0.9, flux_min: 0.8, flux_max: 1.0, pdf: 1.5, count: 30 },
    ],
    dark_gaps: {
      flux_threshold: 0.05,
      total_gaps: 4,
      max_gap_hmpc: 5.5,
      mean_gap_hmpc: 2.3,
      dark_pixel_fraction: 0.08,
      bins: [{ length_center_hmpc: 2.5, length_min_hmpc: 0, length_max_hmpc: 5, count: 4, fraction: 1.0 }],
    },
    heii_ratio: {
      eta_median: 65,
      eta_p16: 40,
      eta_p84: 110,
      tau_heii_eff: 3.1,
      tau_hi_eff: 0.49,
      uv_slope_alpha: 1.6,
      regime_label: 'He II reionizing',
    },
    thermal_state: {
      t0_k: 12000,
      t0_err_k: 800,
      gamma: 1.45,
      gamma_err: 0.05,
      r_squared: 0.94,
      n_fit_cells: 500,
      log_delta_min: -1.0,
      log_delta_max: 2.0,
      log_t_min: 3.5,
      log_t_max: 5.5,
      grid_nx: 2,
      grid_ny: 2,
      hist_2d: [0.1, 0.2, 0.3, 0.4],
    },
    scorecards: [
      { dataset_id: 'desi-edr', label: 'DESI EDR', benchmark_redshift: 3.0, chi2: 12.1, dof: 10, chi2_reduced: 1.21, status: 'Consistent' },
    ],
    tau_evolution_track: [
      { redshift: 2.2, tau_eff_empirical: 0.18, mean_flux_empirical: 0.84 },
      { redshift: 4.0, tau_eff_empirical: 0.95, mean_flux_empirical: 0.39 },
    ],
    sample_skewer: {
      v_kms: [0, 100, 200],
      flux_hi: [0.8, 0.4, 0.9],
      tau_hi: [0.22, 0.92, 0.11],
      flux_heii: [0.1, 0.02, 0.3],
    },
    elapsed_ms: 4.2,
    ...overrides,
  };
}

function makeSampleEorPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    redshift: 8.0,
    grid_n: 2,
    box_size_hmpc: 150,
    voxel_size_hmpc: 75,
    mean_x_hii: 0.45,
    mean_x_hi: 0.55,
    spin_regime: 'saturated',
    spin_regime_label: 'Saturated',
    t_cmb_k: 24.5,
    t_spin_k: 1000,
    include_rsd: true,
    tb_mean_mk: 12.5,
    tb_rms_mk: 8.4,
    tb_min_mk: -2.0,
    tb_max_mk: 28.0,
    spherical_power: [
      { k_h_mpc: 0.1, p21_mk2_hmpc3: 1000, delta2_21_mk2: 50, delta2_21_err_mk2: 5, n_modes: 12 },
      { k_h_mpc: 0.3, p21_mk2_hmpc3: 200, delta2_21_mk2: 110, delta2_21_err_mk2: 12, n_modes: 24 },
    ],
    cylindrical_power: {
      n_perp: 2,
      n_par: 2,
      k_perp_centers: [0.1, 0.25],
      k_par_centers: [0.1, 0.25],
      p21_grid: [10, 20, 30, 40],
      delta2_grid: [1, 2, 3, 4],
      wedge_slope_horizon: 3.1,
      wedge_slope_fov: 2.2,
      fov_deg: 45,
      eor_window_mode_fraction: 0.42,
    },
    bubble_dist: {
      n_rays: 16,
      r_peak_hmpc: 12.5,
      r_mean_hmpc: 14.0,
      r_median_hmpc: 13.0,
      bins: [
        { r_center_hmpc: 5, r_min_hmpc: 2, r_max_hmpc: 10, r_dp_dr: 0.3, count: 6 },
        { r_center_hmpc: 15, r_min_hmpc: 10, r_max_hmpc: 25, r_dp_dr: 0.6, count: 10 },
      ],
    },
    limit_scorecards: [
      { observatory: 'HERA', reference: 'Abdurashidova+23', limit_redshift: 7.9, k_h_mpc: 0.34, upper_limit_mk2: 457, model_delta2_mk2: 110, margin_factor: 4.1, compatible: true },
    ],
    slice_tb_mk: [0, 10, 20, 25],
    slice_x_hii: [0.1, 0.8, 0.2, 0.9],
    elapsed_ms: 9.7,
    ...overrides,
  };
}

function makeSampleDmHaloPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    source: 'fire2_cored_dwarf',
    source_id: '../../evil:name',
    galaxy_name: 'FIRE-2 Dwarf',
    redshift: 0,
    upsilon_disk: 0.5,
    upsilon_bulge: 0.7,
    r_eff_kpc: 2.4,
    m_star_msun: 1e8,
    m_gas_msun: 2e8,
    v_flat_kms: 65,
    f_dm_re_best: 0.78,
    best_model_id: 'core_nfw',
    best_model_label: 'Core-NFW',
    best_alpha_in: -0.25,
    best_cusp_core_class: 'Core',
    best_delta_bic_vs_nfw: -8.4,
    decomposed: [
      { r_kpc: 1.0, v_obs_kms: 30, v_err_kms: 3, v_gas_kms: 10, v_disk_scaled_kms: 12, v_bulge_scaled_kms: 0, v_bar_kms: 15.6, v_dm_inferred_kms: 25.6, f_bar: 0.27, f_dm: 0.73, rho_dm_emp_msun_kpc3: 5e7 },
      { r_kpc: 3.0, v_obs_kms: 55, v_err_kms: 4, v_gas_kms: 18, v_disk_scaled_kms: 15, v_bulge_scaled_kms: 0, v_bar_kms: 23.4, v_dm_inferred_kms: 49.8, f_bar: 0.18, f_dm: 0.82, rho_dm_emp_msun_kpc3: 1e7 },
    ],
    models: [
      {
        kind: 'nfw',
        id: 'nfw',
        label: 'NFW Cuspy',
        short_label: 'NFW',
        num_params: 2,
        n_data: 2,
        dof: 0,
        chi2: 12.0,
        chi2_red: 2.1,
        aic: 16.0,
        bic: 18.0,
        delta_aic_vs_nfw: 0,
        delta_bic_vs_nfw: 0,
        is_bic_winner: false,
        evidence_vs_nfw: 'Baseline',
        m200c_msun: 1e11,
        log10_m200c: 11.0,
        c200c: 10.2,
        r200c_kpc: 95,
        rs_kpc: 9.3,
        r_core_kpc: null,
        n_core: null,
        alpha_einasto: null,
        v_max_kms: 68,
        alpha_in: -1.0,
        cusp_core_class: 'Cusp',
        f_dm_re: 0.72,
        c200_offset_dex: 0.02,
        params: [],
        v_dm_at_data_kms: [24, 51],
        v_tot_at_data_kms: [29, 56],
        v_res_at_data_kms: [1, -1],
        r_grid_kpc: [0.5, 1.5, 3.0],
        v_dm_grid_kms: [18, 32, 51],
        v_tot_grid_kms: [21, 38, 56],
        rho_dm_grid_msun_kpc3: [8e7, 3e7, 1e7],
      },
      {
        kind: 'core_nfw',
        id: 'core_nfw',
        label: 'Core-NFW',
        short_label: 'Core-NFW',
        num_params: 3,
        n_data: 2,
        dof: 0,
        chi2: 2.1,
        chi2_red: 0.9,
        aic: 8.1,
        bic: 9.6,
        delta_aic_vs_nfw: -7.9,
        delta_bic_vs_nfw: -8.4,
        is_bic_winner: true,
        evidence_vs_nfw: 'Strong',
        m200c_msun: 1.2e11,
        log10_m200c: 11.08,
        c200c: 9.5,
        r200c_kpc: 100,
        rs_kpc: 10.5,
        r_core_kpc: 1.8,
        n_core: 0.7,
        alpha_einasto: null,
        v_max_kms: 66,
        alpha_in: -0.25,
        cusp_core_class: 'Core',
        f_dm_re: 0.78,
        c200_offset_dex: -0.05,
        params: [],
        v_dm_at_data_kms: [25.6, 49.8],
        v_tot_at_data_kms: [30, 55],
        v_res_at_data_kms: [0, 0],
        r_grid_kpc: [0.5, 1.5, 3.0],
        v_dm_grid_kms: [15, 31, 50],
        v_tot_grid_kms: [18, 37, 55],
        rho_dm_grid_msun_kpc3: [4e7, 2.5e7, 1e7],
      },
    ],
    rar: {
      g_dagger_ms2: 1.2e-10,
      points: [
        { r_kpc: 1.0, g_bar_ms2: 1e-11, g_obs_ms2: 3e-11, g_rar_pred_ms2: 3.1e-11, log10_g_bar: -11.0, log10_g_obs: -10.52, log10_g_rar: -10.51, residual_dex: -0.01, sigma_log_g_obs: 0.08 },
        { r_kpc: 3.0, g_bar_ms2: 6e-12, g_obs_ms2: 2e-11, g_rar_pred_ms2: 2.2e-11, log10_g_bar: -11.22, log10_g_obs: -10.7, log10_g_rar: -10.66, residual_dex: -0.04, sigma_log_g_obs: 0.07 },
      ],
      mean_residual_dex: -0.025,
      rms_residual_dex: 0.029,
      sparc_binned: [{ log10_g_bar: -11.0, log10_g_obs_med: -10.5, scatter_dex: 0.13 }],
      mcgaugh16_curve: [
        { log10_g_bar: -12.0, log10_g_rar: -11.1, log10_g_rar_hi: -10.97, log10_g_rar_lo: -11.23 },
        { log10_g_bar: -9.0, log10_g_rar: -8.9, log10_g_rar_hi: -8.77, log10_g_rar_lo: -9.03 },
      ],
    },
    di_cintio14_curve: [
      { x: -4.0, y: -0.8, y_lo: -1.0, y_hi: -0.6 },
      { x: -2.5, y: -0.2, y_lo: -0.4, y_hi: 0.0 },
    ],
    dutton_maccio14_curve: [
      { x: 10.0, y: 12.0, y_lo: 9.3, y_hi: 15.5 },
      { x: 12.0, y: 8.5, y_lo: 6.6, y_hi: 11.0 },
    ],
    provenance: 'Offline test fixture',
    elapsed_ms: 5.5,
    csv: 'model,bic\nnfw,18.0\ncore_nfw,9.6\n',
    apj_latex: '\\begin{deluxetable}{lr}\\end{deluxetable}',
    ...overrides,
  };
}

describe('Numeric bounds & clamping helpers', () => {
  it('clamps IgmEorModal inputs against NaN, Infinity, empty strings, and out-of-range values', () => {
    assert.equal(clampLyaRedshift(Number.NaN), 3.0);
    assert.equal(clampLyaRedshift(Number.POSITIVE_INFINITY), 3.0);
    assert.equal(clampLyaRedshift(''), 3.0);
    assert.equal(clampLyaRedshift(0.5), 2.2);
    assert.equal(clampLyaRedshift(99), 6.0);
    assert.equal(clampLyaRedshift('4.2'), 4.2);

    assert.equal(clampEorRedshift(Number.NaN), 8.0);
    assert.equal(clampEorRedshift(2), 6.0);
    assert.equal(clampEorRedshift(40), 12.0);
    assert.equal(clampEorRedshift(9.5), 9.5);

    assert.equal(clampMeanXHii(Number.NEGATIVE_INFINITY), 0.45);
    assert.equal(clampMeanXHii(-0.5), 0.0);
    assert.equal(clampMeanXHii(1.2), 0.95);
    assert.equal(clampMeanXHii(0.6), 0.6);

    assert.equal(clampFovDeg(Number.NaN), 45.0);
    assert.equal(clampFovDeg(5), 15.0);
    assert.equal(clampFovDeg(180), 90.0);
    assert.equal(clampFovDeg(60), 60.0);

    assert.equal(clampLyaSkewers(Number.NaN), 64);
    assert.equal(clampLyaSkewers(-10), 64);
    assert.equal(clampLyaSkewers(1), 4);
    assert.equal(clampLyaSkewers(9999), 512);
    assert.equal(clampLyaSkewers(31.6), 32);
  });

  it('clamps DmHaloLabModal mass-to-light ratios and macro rMaxKpc safely', () => {
    assert.equal(clampUpsilonDisk(Number.NaN), 0.5);
    assert.equal(clampUpsilonDisk(Number.POSITIVE_INFINITY), 0.5);
    assert.equal(clampUpsilonDisk(-2), 0.1);
    assert.equal(clampUpsilonDisk(5), 1.2);
    assert.equal(clampUpsilonDisk('0.65'), 0.65);

    assert.equal(clampUpsilonBulge(Number.NaN), 0.7);
    assert.equal(clampUpsilonBulge(-1), 0.1);
    assert.equal(clampUpsilonBulge(3), 1.4);
    assert.equal(clampUpsilonBulge('0.90'), 0.9);

    assert.equal(clampDmMacroRMaxKpc(Number.NaN), null);
    assert.equal(clampDmMacroRMaxKpc(Number.POSITIVE_INFINITY), null);
    assert.equal(clampDmMacroRMaxKpc(0), null);
    assert.equal(clampDmMacroRMaxKpc(-12), null);
    assert.equal(clampDmMacroRMaxKpc(50000), 10000);
    assert.equal(clampDmMacroRMaxKpc(25), 25);
  });
});

describe('IgmEorModal hardening (offline)', () => {
  it('supports Escape close, backdrop drag-out guard, and full ARIA tab/tabpanel semantics', async () => {
    await withDom(async ({ window, document }) => {
      const origFetch = globalThis.fetch;
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/api/igm/benchmarks')) {
          return new Response(JSON.stringify({ references: [] }), { status: 200 });
        }
        if (url.includes('/api/igm/lya-p1d')) {
          return new Response(JSON.stringify(makeSampleLyaPayload()), { status: 200 });
        }
        if (url.includes('/api/igm/eor-21cm')) {
          return new Response(JSON.stringify(makeSampleEorPayload()), { status: 200 });
        }
        return new Response('{}', { status: 404 });
      }) as typeof fetch;

      try {
        const modal = new IgmEorModal();
        document.body.appendChild(modal.el);

        assert.equal(modal.el.getAttribute('aria-hidden'), 'true');
        const fovInput = modal.el.querySelector<HTMLInputElement>('[data-igm-fov]')!;
        assert.ok(fovInput.getAttribute('aria-label'), 'FoV slider must expose aria-label');

        const tabs = modal.el.querySelectorAll<HTMLButtonElement>('[role="tab"]');
        const panes = modal.el.querySelectorAll<HTMLElement>('[role="tabpanel"]');
        assert.equal(tabs.length, 4);
        assert.equal(panes.length, 4);
        tabs.forEach((tab) => {
          const targetId = tab.getAttribute('aria-controls');
          assert.ok(targetId && modal.el.querySelector(`#${targetId}`), 'tab aria-controls must resolve');
        });

        modal.open();
        await flushMicrotasks();
        assert.equal(modal.isOpen(), true);
        assert.equal(modal.el.getAttribute('aria-hidden'), 'false');
        assert.equal(modal.el.querySelector('#igm-pane-lya_p1d')?.getAttribute('aria-hidden'), 'false');
        assert.equal(modal.el.querySelector('#igm-pane-eor_power')?.getAttribute('aria-hidden'), 'true');

        modal.setActiveTab('eor_power');
        assert.equal(modal.el.querySelector('#igm-pane-lya_p1d')?.getAttribute('aria-hidden'), 'true');
        assert.equal(modal.el.querySelector('#igm-pane-eor_power')?.getAttribute('aria-hidden'), 'false');

        // Drag starting inside dialog and releasing on backdrop must not close.
        const dialog = modal.el.querySelector<HTMLElement>('[data-igm-eor-dialog]')!;
        dialog.dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true, button: 0 }) as unknown as Event);
        modal.el.dispatchEvent(new window.MouseEvent('mouseup', { bubbles: true, button: 0 }) as unknown as Event);
        modal.el.dispatchEvent(new window.MouseEvent('click', { bubbles: true, button: 0 }) as unknown as Event);
        assert.equal(modal.isOpen(), true);

        // Escape closes modal via ModalFocusTrap onEscape.
        document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }) as unknown as Event);
        assert.equal(modal.isOpen(), false);
        assert.equal(modal.el.getAttribute('aria-hidden'), 'true');

        modal.destroy();
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });

  it('escapes HTML error messages safely and rejects malformed payloads without throwing', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      let calls = 0;
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        calls += 1;
        if (url.includes('/api/igm/benchmarks')) {
          return new Response('[]', { status: 200 });
        }
        if (url.includes('/api/igm/lya-p1d')) {
          return new Response('[]', { status: 200 });
        }
        if (url.includes('/api/igm/eor-21cm')) {
          return new Response('{"bad":true}', { status: 200 });
        }
        return new Response('fail', { status: 500 });
      }) as typeof fetch;

      try {
        const modal = new IgmEorModal();
        document.body.appendChild(modal.el);
        modal.open();
        await flushMicrotasks();

        assert.ok(calls >= 3);
        const kpi = modal.el.querySelector('[data-slot="igm-kpi-strip"]')!;
        assert.match(kpi.textContent ?? '', /Invalid Ly-alpha response payload/);
        const score = modal.el.querySelector('[data-slot="igm-scorecards"]')!;
        assert.equal(score.querySelector('[role="alert"]') !== null, true);

        // Tab switch keeps EoR error state instead of reverting to skeleton.
        modal.setActiveTab('eor_power');
        assert.match(kpi.textContent ?? '', /Invalid 21 cm EoR response payload/);
        modal.destroy();
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });

  it('escapes hostile server strings and avoids double-escaping and NaN text in KPIs/scorecards', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/api/igm/benchmarks')) {
          return new Response(JSON.stringify({ references: [] }), { status: 200 });
        }
        if (url.includes('/api/igm/lya-p1d')) {
          return new Response(
            JSON.stringify(
              makeSampleLyaPayload({
                source: 'A&B <img src=x onerror=alert(1)>',
                mean_flux: Number.NaN,
                tau_eff: Number.POSITIVE_INFINITY,
                elapsed_ms: Number.NaN,
                scorecards: [
                  {
                    dataset_id: 'bad',
                    label: '<img src=x onerror=alert(2)>',
                    benchmark_redshift: 3.0,
                    chi2: Number.NaN,
                    dof: Number.POSITIVE_INFINITY,
                    chi2_reduced: Number.NaN,
                    status: '<b>warn</b>',
                  },
                ],
              }),
            ),
            { status: 200 },
          );
        }
        return new Response(
          JSON.stringify(
            makeSampleEorPayload({
              elapsed_ms: Number.NaN,
              grid_n: 0,
              tb_mean_mk: Number.NaN,
              slice_tb_mk: [],
              slice_x_hii: [],
            }),
          ),
          { status: 200 },
        );
      }) as typeof fetch;

      try {
        const modal = new IgmEorModal();
        document.body.appendChild(modal.el);
        modal.open();
        await flushMicrotasks();

        assert.equal(modal.el.querySelectorAll('img').length, 0, 'hostile HTML must be escaped');
        const meta = modal.el.querySelector('[data-slot="igm-lya-meta"]')!;
        assert.ok((meta.textContent ?? '').includes('A&B'), 'source should not be double-escaped');
        assert.ok(!(meta.innerHTML).includes('&amp;amp;'), 'source must not be double-escaped in HTML');
        const kpi = modal.el.querySelector('[data-slot="igm-kpi-strip"]')!;
        assert.equal((kpi.textContent ?? '').includes('NaN'), false, 'KPIs must never render NaN');
        assert.equal((kpi.textContent ?? '').includes('Infinity'), false, 'KPIs must never render Infinity');

        modal.setActiveTab('eor_tomo');
        await flushMicrotasks();
        assert.equal((kpi.textContent ?? '').includes('NaN'), false, 'EoR KPIs must never render NaN');

        modal.destroy();
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });

  it('aborts in-flight requests on close() and destroy() and swaps inverted macro k bounds', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      const abortedUrls: string[] = [];
      const lyaBodies: Array<Record<string, unknown>> = [];

      globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/api/igm/lya-p1d') && typeof init?.body === 'string') {
          lyaBodies.push(JSON.parse(init.body) as Record<string, unknown>);
        }
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            abortedUrls.push(url);
            const err = new Error('Aborted');
            err.name = 'AbortError';
            reject(err);
          });
        });
      }) as typeof fetch;

      try {
        const modal = new IgmEorModal();
        document.body.appendChild(modal.el);
        modal.open();
        await flushMicrotasks(10);
        modal.close({ silent: true });

        assert.ok(abortedUrls.some((u) => u.includes('/api/igm/benchmarks')));
        assert.ok(abortedUrls.some((u) => u.includes('/api/igm/lya-p1d')));
        assert.ok(abortedUrls.some((u) => u.includes('/api/igm/eor-21cm')));

        modal.open();
        modal.applyMacroParams({ redshift: 3.4, nSkewers: 9999, kMinSKm: 0.05, kMaxSKm: 0.005 });
        const last = lyaBodies[lyaBodies.length - 1];
        assert.equal(last.n_skewers, 512);
        assert.equal(last.k_min_s_km, 0.005);
        assert.equal(last.k_max_s_km, 0.05);

        modal.destroy();
        // Calling open after destroy must be a no-op.
        modal.open();
        assert.equal(modal.isOpen(), false);
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });

  it('keeps both lya and eor dirty flags when sliders fire inside the same debounce window', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      let lyaCount = 0;
      let eorCount = 0;
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/api/igm/lya-p1d')) {
          lyaCount += 1;
          return new Response(JSON.stringify(makeSampleLyaPayload()), { status: 200 });
        }
        if (url.includes('/api/igm/eor-21cm')) {
          eorCount += 1;
          return new Response(JSON.stringify(makeSampleEorPayload()), { status: 200 });
        }
        return new Response(JSON.stringify({ references: [] }), { status: 200 });
      }) as typeof fetch;

      try {
        const modal = new IgmEorModal();
        document.body.appendChild(modal.el);
        modal.open();
        await flushMicrotasks(25);
        const lyaBefore = lyaCount;
        const eorBefore = eorCount;

        const lyaZ = modal.el.querySelector<HTMLInputElement>('[data-igm-lya-z]')!;
        const eorZ = modal.el.querySelector<HTMLInputElement>('[data-igm-eor-z]')!;
        lyaZ.value = '4.2';
        lyaZ.dispatchEvent(new Event('input', { bubbles: true }));
        eorZ.value = '9.0';
        eorZ.dispatchEvent(new Event('input', { bubbles: true }));

        await flushMicrotasks(150);
        assert.equal(lyaCount, lyaBefore + 1, 'Ly-alpha fetch must not be dropped by EoR debounce');
        assert.equal(eorCount, eorBefore + 1, 'EoR fetch must also fire');

        modal.destroy();
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });

  it('re-marks aborted lya/eor analyses dirty on close() so reopening refetches updated params', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      let lyaStage = 0;
      let eorStage = 0;
      const lyaRedshifts: number[] = [];
      const eorRedshifts: number[] = [];

      globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {};
        if (url.includes('/api/igm/lya-p1d')) {
          lyaStage += 1;
          const z = Number(body.redshift ?? 3.0);
          lyaRedshifts.push(z);
          if (lyaStage === 2) {
            return new Promise<Response>((_resolve, reject) => {
              init?.signal?.addEventListener('abort', () => {
                const err = new Error('Aborted');
                err.name = 'AbortError';
                reject(err);
              });
            });
          }
          return Promise.resolve(new Response(JSON.stringify(makeSampleLyaPayload({ redshift: z })), { status: 200 }));
        }
        if (url.includes('/api/igm/eor-21cm')) {
          eorStage += 1;
          const z = Number(body.redshift ?? 8.0);
          eorRedshifts.push(z);
          if (eorStage === 2) {
            return new Promise<Response>((_resolve, reject) => {
              init?.signal?.addEventListener('abort', () => {
                const err = new Error('Aborted');
                err.name = 'AbortError';
                reject(err);
              });
            });
          }
          return Promise.resolve(new Response(JSON.stringify(makeSampleEorPayload({ redshift: z })), { status: 200 }));
        }
        return Promise.resolve(new Response(JSON.stringify({ references: [] }), { status: 200 }));
      }) as typeof fetch;

      try {
        const modal = new IgmEorModal();
        document.body.appendChild(modal.el);
        modal.open();
        await flushMicrotasks(25);
        assert.equal(lyaStage, 1);
        assert.equal(eorStage, 1);

        // Trigger replacement fetches for both Ly-alpha and EoR, then close before they complete.
        const lyaZ = modal.el.querySelector<HTMLInputElement>('[data-igm-lya-z]')!;
        const eorZ = modal.el.querySelector<HTMLInputElement>('[data-igm-eor-z]')!;
        lyaZ.value = '4.6';
        lyaZ.dispatchEvent(new Event('input', { bubbles: true }));
        eorZ.value = '9.5';
        eorZ.dispatchEvent(new Event('input', { bubbles: true }));
        await flushMicrotasks(120);
        assert.equal(lyaStage, 2);
        assert.equal(eorStage, 2);

        modal.close({ silent: true });
        await flushMicrotasks(15);

        // Reopening must refetch both canceled analyses with the updated parameter values.
        modal.open();
        await flushMicrotasks(25);
        assert.equal(lyaStage, 3, 'reopening after aborted lya replacement must refetch');
        assert.equal(eorStage, 3, 'reopening after aborted eor replacement must refetch');
        assert.equal(lyaRedshifts[lyaRedshifts.length - 1], 4.6);
        assert.equal(eorRedshifts[eorRedshifts.length - 1], 9.5);

        // setActiveTab after destroy must be a no-op and ignore stale export rejections.
        modal.destroy();
        modal.setActiveTab('eor_power');
        assert.equal(modal.isOpen(), false);
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });

  it('guards dark-gap plot against missing bin fields and ignores stale export errors', async () => {
    await withDom(async ({ window, document }) => {
      const origFetch = globalThis.fetch;
      const origGetContext = window.HTMLCanvasElement.prototype.getContext;
      const notifications: Array<[string, string | undefined]> = [];
      let rejectFirstExport!: (reason?: unknown) => void;
      let exportCall = 0;

      const noopCtx = new Proxy(
        {},
        {
          get(_target, prop) {
            if (prop === 'measureText') return () => ({ width: 20 });
            if (prop === 'createImageData') return (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h });
            return () => {};
          },
          set() {
            return true;
          },
        },
      );
      window.HTMLCanvasElement.prototype.getContext = (() => noopCtx) as unknown as typeof origGetContext;

      globalThis.fetch = ((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/api/igm/lya-p1d')) {
          return Promise.resolve(
            new Response(
              JSON.stringify(
                makeSampleLyaPayload({
                  dark_gaps: {
                    flux_threshold: 0.05,
                    total_gaps: 1,
                    max_gap_hmpc: 5.0,
                    mean_gap_hmpc: 2.5,
                    dark_pixel_fraction: 0.1,
                    bins: [{ length_center_hmpc: 2.5 }],
                  },
                }),
              ),
              { status: 200 },
            ),
          );
        }
        if (url.includes('/api/igm/eor-21cm')) {
          return Promise.resolve(new Response(JSON.stringify(makeSampleEorPayload()), { status: 200 }));
        }
        if (url.includes('/api/igm/export')) {
          exportCall += 1;
          if (exportCall === 1) {
            return new Promise<Response>((_resolve, reject) => {
              rejectFirstExport = reject;
            });
          }
          return Promise.resolve(
            new Response(JSON.stringify({ content: 'a,b\n1,2\n', filename: 'igm.csv' }), { status: 200 }),
          );
        }
        return Promise.resolve(new Response(JSON.stringify({ references: [] }), { status: 200 }));
      }) as typeof fetch;

      const origCreateObjectUrl = URL.createObjectURL;
      const origRevokeObjectUrl = URL.revokeObjectURL;
      URL.createObjectURL = () => 'blob:offline-test';
      URL.revokeObjectURL = () => {};

      try {
        const modal = new IgmEorModal({
          onNotify: (msg, sub) => notifications.push([msg, sub]),
        });
        document.body.appendChild(modal.el);
        modal.open('thermal_tau');
        await flushMicrotasks(40);

        // Stale export failure must not notify after a newer export starts.
        const csvBtn = modal.el.querySelector<HTMLButtonElement>('[data-igm-export="csv"]')!;
        csvBtn.click();
        csvBtn.click();
        await flushMicrotasks(20);
        const countAfterSecond = notifications.length;
        rejectFirstExport(new Error('stale export fail'));
        await flushMicrotasks(20);
        assert.equal(notifications.length, countAfterSecond);
        assert.equal(notifications.some(([m]) => m === 'Export failed'), false);

        modal.destroy();
      } finally {
        globalThis.fetch = origFetch;
        window.HTMLCanvasElement.prototype.getContext = origGetContext;
        URL.createObjectURL = origCreateObjectUrl;
        URL.revokeObjectURL = origRevokeObjectUrl;
      }
    });
  });
});

describe('DmHaloLabModal hardening (offline)', () => {
  it('supports Escape close, backdrop drag-out guard, and keyboard selection on scorecard rows', async () => {
    await withDom(async ({ window, document }) => {
      const origFetch = globalThis.fetch;
      globalThis.fetch = (async () =>
        new Response(JSON.stringify(makeSampleDmHaloPayload()), { status: 200 })) as typeof fetch;

      try {
        const modal = new DmHaloLabModal();
        document.body.appendChild(modal.el);
        modal.open();
        await flushMicrotasks();

        assert.equal(modal.isOpen(), true);
        assert.equal(modal.el.getAttribute('aria-hidden'), 'false');

        // Keyboard Enter selects NFW row and uses valid aria-current (not aria-selected on table tr).
        const nfwRow = modal.el.querySelector<HTMLTableRowElement>('[data-dmh-row="nfw"]')!;
        assert.equal(nfwRow.getAttribute('tabindex'), '0');
        assert.equal(nfwRow.hasAttribute('aria-selected'), false);
        nfwRow.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }) as unknown as Event);
        const nfwRowAfter = modal.el.querySelector<HTMLTableRowElement>('[data-dmh-row="nfw"]')!;
        assert.equal(nfwRowAfter.getAttribute('aria-current'), 'true');
        const nfwBtn = modal.el.querySelector<HTMLButtonElement>('[data-dmh-model="nfw"]')!;
        assert.equal(nfwBtn.getAttribute('aria-pressed'), 'true');

        // Drag starting inside dialog and releasing on backdrop must not close.
        const dialog = modal.el.querySelector<HTMLElement>('[data-dmh-dialog]')!;
        dialog.dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true, button: 0 }) as unknown as Event);
        modal.el.dispatchEvent(new window.MouseEvent('mouseup', { bubbles: true, button: 0 }) as unknown as Event);
        modal.el.dispatchEvent(new window.MouseEvent('click', { bubbles: true, button: 0 }) as unknown as Event);
        assert.equal(modal.isOpen(), true);

        // Escape closes modal.
        document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }) as unknown as Event);
        assert.equal(modal.isOpen(), false);
        assert.equal(modal.el.getAttribute('aria-hidden'), 'true');

        modal.destroy();
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });

  it('rejects malformed payloads, ignores stale error responses, and escapes error alerts', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      const notifications: Array<[string, string | undefined]> = [];
      let rejectFirst!: (reason?: unknown) => void;
      let call = 0;

      globalThis.fetch = ((_input: RequestInfo | URL) => {
        call += 1;
        if (call === 1) {
          return new Promise<Response>((_resolve, reject) => {
            rejectFirst = reject;
          });
        }
        if (call === 2) {
          return Promise.resolve(new Response('[]', { status: 200 }));
        }
        return Promise.resolve(new Response(JSON.stringify(makeSampleDmHaloPayload()), { status: 200 }));
      }) as typeof fetch;

      try {
        const modal = new DmHaloLabModal({
          onNotify: (msg, sub) => notifications.push([msg, sub]),
        });
        document.body.appendChild(modal.el);
        modal.open();

        // Trigger second request returning malformed array payload.
        const sel = modal.el.querySelector<HTMLSelectElement>('[data-slot="dmh-source"]')!;
        sel.value = 'tng50_mw_nfw';
        sel.dispatchEvent(new Event('change', { bubbles: true }));
        await flushMicrotasks();

        const foot = modal.el.querySelector('[data-slot="dmh-score-foot"]')!;
        assert.equal(foot.querySelector('[role="alert"]') !== null, true);
        assert.match(foot.textContent ?? '', /Invalid halo analysis payload/);

        // Now trigger third valid request, then reject stale first request.
        sel.value = 'sparc_ddo154';
        sel.dispatchEvent(new Event('change', { bubbles: true }));
        await flushMicrotasks();
        const notifyCountAfterValid = notifications.length;

        rejectFirst(new Error('stale boom'));
        await flushMicrotasks();
        assert.equal(notifications.length, notifyCountAfterValid, 'stale rejection must not notify');

        modal.destroy();
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });

  it('escapes hostile halo labels and handles empty models / NaN values without throwing', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      let stage = 0;
      globalThis.fetch = (async () => {
        stage += 1;
        if (stage === 1) {
          return new Response(
            JSON.stringify(
              makeSampleDmHaloPayload({
                best_cusp_core_class: '<img src=x onerror=alert(1)>',
                best_alpha_in: Number.NaN,
                f_dm_re_best: Number.POSITIVE_INFINITY,
                elapsed_ms: Number.NaN,
                models: [],
              }),
            ),
            { status: 200 },
          );
        }
        return new Response(
          JSON.stringify(
            makeSampleDmHaloPayload({
              best_cusp_core_class: '<img src=x onerror=alert(2)>',
              best_alpha_in: Number.NaN,
              elapsed_ms: Number.NaN,
            }),
          ),
          { status: 200 },
        );
      }) as typeof fetch;

      try {
        const modal = new DmHaloLabModal();
        document.body.appendChild(modal.el);
        modal.open();
        await flushMicrotasks();

        // Empty models list must not throw or render NaN.
        assert.equal(modal.el.querySelectorAll('img').length, 0);

        const sel = modal.el.querySelector<HTMLSelectElement>('[data-slot="dmh-source"]')!;
        sel.value = 'sparc_ngc3198';
        sel.dispatchEvent(new Event('change', { bubbles: true }));
        await flushMicrotasks();

        assert.equal(modal.el.querySelectorAll('img').length, 0, 'hostile cusp-core class must be escaped');
        const kpi = modal.el.querySelector('[data-slot="dmh-kpi-strip"]')!;
        assert.equal((kpi.textContent ?? '').includes('NaN'), false, 'KPIs must not render NaN');

        // Destroying aborts safely and prevents future open.
        modal.destroy();
        modal.open();
        assert.equal(modal.isOpen(), false);
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });

  it('rejects oversized SPARC uploads and sanitizes export filenames', async () => {
    await withDom(async ({ window, document }) => {
      const origFetch = globalThis.fetch;
      const origCreateObjectUrl = URL.createObjectURL;
      const origRevokeObjectUrl = URL.revokeObjectURL;
      const notifications: Array<[string, string | undefined]> = [];

      URL.createObjectURL = () => 'blob:offline-test';
      URL.revokeObjectURL = () => {};
      globalThis.fetch = (async () =>
        new Response(JSON.stringify(makeSampleDmHaloPayload()), { status: 200 })) as typeof fetch;

      try {
        const modal = new DmHaloLabModal({
          onNotify: (msg, sub) => notifications.push([msg, sub]),
        });
        document.body.appendChild(modal.el);
        modal.open();
        await flushMicrotasks();

        // Oversized file must be rejected without invoking FileReader.
        const fileInput = modal.el.querySelector<HTMLInputElement>('[data-slot="dmh-file-input"]')!;
        Object.defineProperty(fileInput, 'files', {
          configurable: true,
          value: [{ name: 'huge.dat', size: 11 * 1024 * 1024 }],
        });
        fileInput.dispatchEvent(new window.Event('change', { bubbles: true }) as unknown as Event);
        assert.ok(notifications.some(([msg]) => msg === 'SPARC file too large'));

        // CSV export must sanitize '../../evil:name' in filename.
        modal.el.querySelector<HTMLButtonElement>('[data-dmh-csv]')!.click();
        const csvNote = notifications.find(([msg]) => msg === 'Exported DM Halo CSV');
        assert.ok(csvNote, 'CSV export should notify');
        assert.equal(csvNote?.[1]?.includes('..'), false);
        assert.equal(csvNote?.[1]?.includes('/'), false);
        assert.equal(csvNote?.[1]?.includes(':'), false);

        modal.destroy();
      } finally {
        globalThis.fetch = origFetch;
        URL.createObjectURL = origCreateObjectUrl;
        URL.revokeObjectURL = origRevokeObjectUrl;
      }
    });
  });

  it('clears stale KPIs/scorecard on empty models, aborts FileReader on close(), and guards canvas draws', async () => {
    await withDom(async ({ window, document }) => {
      const origFetch = globalThis.fetch;
      const origGetContext = window.HTMLCanvasElement.prototype.getContext;
      const origFileReader = window.FileReader;
      const notifications: Array<[string, string | undefined]> = [];

      const noopCtx = new Proxy(
        {},
        {
          get(_target, prop) {
            if (prop === 'measureText') return () => ({ width: 20 });
            return () => {};
          },
          set() {
            return true;
          },
        },
      );
      window.HTMLCanvasElement.prototype.getContext = (() => noopCtx) as unknown as typeof origGetContext;

      interface StubReader {
        result: string | null;
        onload: (() => void) | null;
        onerror: (() => void) | null;
        aborted: boolean;
        readAsText: () => void;
        abort: () => void;
      }
      let latestReader: StubReader | null = null;
      function StubFileReader(): StubReader {
        const reader: StubReader = {
          result: '1.0 30 3 10 12 0\n',
          onload: null,
          onerror: null,
          aborted: false,
          readAsText(): void {
            latestReader = reader;
          },
          abort(): void {
            reader.aborted = true;
          },
        };
        return reader;
      }
      (window as unknown as { FileReader: unknown }).FileReader = StubFileReader;
      (globalThis as unknown as { FileReader: unknown }).FileReader = StubFileReader;

      let stage = 0;
      let fetchCount = 0;
      globalThis.fetch = (async () => {
        fetchCount += 1;
        stage += 1;
        if (stage === 1) {
          const base = makeSampleDmHaloPayload();
          const models = (base.models as Array<Record<string, unknown>>).map((m) => ({
            ...m,
            alpha_in: undefined,
            v_res_at_data_kms: undefined,
          }));
          return new Response(
            JSON.stringify({
              ...base,
              models,
              di_cintio14_curve: [{ x: Number.NaN }],
              rar: {
                ...(base.rar as Record<string, unknown>),
                mcgaugh16_curve: [{ log10_g_bar: Number.NaN }],
                points: [{ r_kpc: 1.0, log10_g_bar: Number.NaN, log10_g_obs: -10.5, residual_dex: Number.NaN }],
              },
            }),
            { status: 200 },
          );
        }
        return new Response(
          JSON.stringify(makeSampleDmHaloPayload({ decomposed: [], models: [] })),
          { status: 200 },
        );
      }) as typeof fetch;

      try {
        const modal = new DmHaloLabModal({
          onNotify: (msg, sub) => notifications.push([msg, sub]),
        });
        document.body.appendChild(modal.el);
        modal.open();
        await flushMicrotasks(25);

        // Should render initial KPIs and scorecard without throwing despite missing alpha_in / NaN curve points.
        assert.ok((modal.el.querySelector('[data-slot="dmh-kpi-strip"]')?.children.length ?? 0) > 0);
        assert.ok((modal.el.querySelector('[data-slot="dmh-score-tbody"]')?.children.length ?? 0) > 0);

        // Subsequent empty models response must clear stale KPIs and scorecard rows.
        const sel = modal.el.querySelector<HTMLSelectElement>('[data-slot="dmh-source"]')!;
        sel.value = 'tng50_mw_nfw';
        sel.dispatchEvent(new Event('change', { bubbles: true }));
        await flushMicrotasks(25);
        assert.equal(modal.el.querySelector('[data-slot="dmh-kpi-strip"]')?.innerHTML, '');
        assert.equal(modal.el.querySelector('[data-slot="dmh-score-tbody"]')?.innerHTML, '');

        // Start a SPARC file upload, close() before onload fires, then trigger late onload.
        const fileInput = modal.el.querySelector<HTMLInputElement>('[data-slot="dmh-file-input"]')!;
        Object.defineProperty(fileInput, 'files', {
          configurable: true,
          value: [{ name: 'sparc.dat', size: 128 }],
        });
        fileInput.dispatchEvent(new window.Event('change', { bubbles: true }) as unknown as Event);
        const activeReader = latestReader as StubReader | null;
        assert.ok(activeReader);
        const countBeforeClose = fetchCount;
        modal.close({ silent: true });
        assert.equal(activeReader.aborted, true);
        activeReader.onload?.();
        await flushMicrotasks(15);
        assert.equal(fetchCount, countBeforeClose, 'late FileReader.onload after close() must not fetch');
        assert.equal(notifications.some(([m]) => m === 'Loaded SPARC rotation curve'), false);

        modal.destroy();
      } finally {
        globalThis.fetch = origFetch;
        window.HTMLCanvasElement.prototype.getContext = origGetContext;
        (window as unknown as { FileReader: unknown }).FileReader = origFileReader;
        (globalThis as unknown as { FileReader: unknown }).FileReader = origFileReader;
      }
    });
  });
});
