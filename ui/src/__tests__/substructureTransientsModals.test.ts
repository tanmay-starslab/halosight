import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { SubstructureLabModal } from '../components/SubstructureLabModal';
import { PRESET_DEFAULTS, TransientsModal } from '../components/TransientsModal';
import { store } from '../state/store';
import { withDom } from '../test/domHarness';

const SCRIPT_OPEN = `${String.fromCharCode(60)}script>`;
const SCRIPT_CLOSE = `${String.fromCharCode(60)}/script>`;

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (err: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

async function flush(ms = 20): Promise<void> {
  await new Promise((r) => setTimeout(r, ms));
}

function makeSubstructurePayload(overrides: Record<string, unknown> = {}) {
  const base = {
    preset: 'milky_way_tng50',
    preset_label: 'Milky Way + TNG50',
    physics_mode: 'baryonic',
    physics_mode_label: 'Baryonic',
    host_m200_msun: 1.2e12,
    host_r200_kpc: 210,
    shmf: {
      n_total_subhalos: 42,
      n_luminous: 12,
      n_dark: 30,
      f_dark_overall: 0.71,
      alpha_mle: 1.88,
      alpha_err: 0.06,
      mu_min_fit: 1e-4,
      mu_max_fit: 1e-1,
      norm_cum_at_1e3: 38,
      bins: [
        {
          log10_mu_center: -3.0,
          log10_mu_min: -3.2,
          log10_mu_max: -2.8,
          count_diff: 12,
          dn_dlog10_mu: 30,
          dn_dlog10_mu_err: 5,
          count_cum: 38,
          count_cum_err: 6.2,
          f_luminous: 0.3,
          f_dark: 0.7,
          f_luminous_lo: 0.2,
          f_luminous_hi: 0.4,
        },
        {
          log10_mu_center: -2.0,
          log10_mu_min: -2.2,
          log10_mu_max: -1.8,
          count_diff: 4,
          dn_dlog10_mu: 10,
          dn_dlog10_mu_err: 3,
          count_cum: 10,
          count_cum_err: 3.1,
          f_luminous: 0.9,
          f_dark: 0.1,
          f_luminous_lo: 0.7,
          f_luminous_hi: 1.0,
        },
      ],
      aquarius_curve: [
        { x: -3.5, y: 120, y_lo: 90, y_hi: 150 },
        { x: -1.5, y: 4, y_lo: 2, y_hi: 6 },
      ],
      elvis_curve: [
        { x: -3.5, y: 100, y_lo: null, y_hi: null },
        { x: -1.5, y: 3, y_lo: null, y_hi: null },
      ],
      tng50_curve: [
        { x: -3.5, y: 80, y_lo: null, y_hi: null },
        { x: -1.5, y: 2.5, y_lo: null, y_hi: null },
      ],
    },
    satellite_lf: {
      n_bright_saga: 3,
      n_classical_mw_like: 9,
      mstar_cum: [
        { log10_mstar: 5.5, n_cum: 12, n_cum_err: 3.4 },
        { log10_mstar: 8.0, n_cum: 3, n_cum_err: 1.7 },
      ],
      mv_cum: [
        { m_v: -17.0, n_cum: 2, n_cum_err: 1.4 },
        { m_v: -9.0, n_cum: 11, n_cum_err: 3.3 },
      ],
      mw_mstar_benchmark: [
        { x: 5.5, y: 12, y_lo: null, y_hi: null },
        { x: 8.5, y: 2, y_lo: null, y_hi: null },
      ],
      m31_mstar_benchmark: [
        { x: 5.5, y: 20, y_lo: null, y_hi: null },
        { x: 8.5, y: 4, y_lo: null, y_hi: null },
      ],
      saga_mstar_envelope: [
        { x: 6.5, y: 6, y_lo: 3, y_hi: 10 },
        { x: 8.5, y: 2, y_lo: 1, y_hi: 4 },
      ],
      mw_mv_benchmark: [
        { x: -17, y: 2, y_lo: null, y_hi: null },
        { x: -8, y: 12, y_lo: null, y_hi: null },
      ],
      m31_mv_benchmark: [
        { x: -17, y: 3, y_lo: null, y_hi: null },
        { x: -8, y: 19, y_lo: null, y_hi: null },
      ],
      saga_mv_envelope: [
        { x: -17, y: 2, y_lo: 1, y_hi: 4 },
        { x: -12, y: 6, y_lo: 3, y_hi: 11 },
      ],
    },
    tbtf: {
      v_max_threshold_kms: 30,
      n_above_25_kms: 8,
      n_above_30_kms: 4,
      n_massive_failures: 1,
      n_massive_failures_dmo_ref: 6,
      n_massive_failures_baryonic_ref: 1,
      baryonic_suppression_fraction: 0.83,
      classical_dsphs: [
        {
          name: 'Fornax',
          r_half_kpc: 0.71,
          v_half_kms: 18.0,
          v_half_err_kms: 1.5,
          log10_mstar: 7.3,
          m_v_mag: -13.4,
        },
        {
          name: 'Draco',
          r_half_kpc: 0.22,
          v_half_kms: 15.8,
          v_half_err_kms: 1.8,
          log10_mstar: 5.5,
          m_v_mag: -8.8,
        },
      ],
      subhalo_curves: [
        {
          subhalo_id: 1,
          name: 'Sub-1',
          v_max_kms: 36,
          r_max_kpc: 1.5,
          r_half_kpc: 0.6,
          v_half_kms: 28,
          core_factor: 0.8,
          is_luminous: true,
          is_massive_failure: true,
          r_grid_kpc: [0.1, 0.5, 1.0, 2.5],
          vc_kms: [12, 26, 33, 35],
        },
      ],
      vmax_function: [
        { v_max_kms: 15, n_cum: 35, n_cum_dmo_ref: 0 },
        { v_max_kms: 30, n_cum: 8, n_cum_dmo_ref: 14 },
        { v_max_kms: 45, n_cum: 2, n_cum_dmo_ref: 4 },
      ],
    },
    planes: {
      n_satellites_used: 12,
      c_over_a: 0.24,
      b_over_a: 0.68,
      c_over_a_reduced: 0.22,
      b_over_a_reduced: 0.64,
      delta_rms_kpc: 24.5,
      plane_normal: [0, 0, 1],
      major_axis: [1, 0, 0],
      inter_axis: [0, 1, 0],
      mean_orbital_pole: [0, 0.1, 0.99],
      pole_alignment_deg: 21.0,
      pole_dispersion_deg: 18.4,
      f_corotating: 0.75,
      n_mc: 1000,
      p_value_ca: 0.008,
      p_value_poles: 0.015,
      mc_ca_median: 0.48,
      mc_ca_p05: 0.31,
      mc_ca_p95: 0.66,
      mc_ca_histogram: [
        { ca_center: 0.25, count: 20, fraction: 0.02 },
        { ca_center: 0.45, count: 320, fraction: 0.32 },
      ],
      satellites: [
        {
          subhalo_id: 1,
          name: 'Sat-A',
          pos_kpc: [80, 10, 5],
          vel_kms: [0, 120, 10],
          proj_major_kpc: 80,
          proj_inter_kpc: 10,
          proj_minor_kpc: 5,
          pole_lon_deg: 20,
          pole_lat_deg: 75,
          has_valid_pole: true,
          is_corotating: true,
          log10_mstar: 7.2,
          v_max_kms: 34,
        },
        {
          subhalo_id: 2,
          name: 'Sat-B',
          pos_kpc: [-60, 20, -8],
          vel_kms: [0, -100, 5],
          proj_major_kpc: -60,
          proj_inter_kpc: 20,
          proj_minor_kpc: -8,
          pole_lon_deg: 45,
          pole_lat_deg: 62,
          has_valid_pole: true,
          is_corotating: false,
          log10_mstar: 6.1,
          v_max_kms: 22,
        },
      ],
    },
    radial_bins: [
      {
        r_over_r200_center: 0.15,
        r_over_r200_min: 0.0,
        r_over_r200_max: 0.3,
        n_subhalos: 6,
        n_dmo_ref: 12,
        depletion_ratio_hydro_over_dmo: 0.5,
        cumulative_fraction: 0.25,
        n_luminous: 3,
        n_quenched: 2,
        f_quenched: 0.67,
        f_quenched_lo: 0.4,
        f_quenched_hi: 0.85,
      },
      {
        r_over_r200_center: 0.65,
        r_over_r200_min: 0.3,
        r_over_r200_max: 1.0,
        n_subhalos: 18,
        n_dmo_ref: 20,
        depletion_ratio_hydro_over_dmo: 0.9,
        cumulative_fraction: 1.0,
        n_luminous: 6,
        n_quenched: 2,
        f_quenched: 0.33,
        f_quenched_lo: 0.18,
        f_quenched_hi: 0.52,
      },
    ],
    f_quenched_overall: 0.44,
    inner_depletion_ratio: 0.5,
    subhalos_table: [
      {
        id: 1,
        name: 'Alpha',
        m_sub_msun: 1e10,
        m_peak_msun: 2e10,
        mu_ratio: 0.008,
        m_star_msun: 5e7,
        m_v_mag: -13.1,
        v_max_kms: 36.2,
        r_max_kpc: 1.8,
        r_half_kpc: 0.6,
        v_half_kms: 24.5,
        pos_kpc: [80, 10, 5],
        vel_kms: [0, 120, 10],
        r_3d_kpc: 80.7,
        r_over_r200: 0.38,
        is_luminous: true,
        is_quenched: false,
        is_massive_failure: true,
        core_factor: 0.8,
      },
      {
        id: 2,
        name: 'Beta',
        m_sub_msun: 3e9,
        m_peak_msun: 4e9,
        mu_ratio: 0.0025,
        m_star_msun: 0,
        m_v_mag: null,
        v_max_kms: 19.4,
        r_max_kpc: 0.9,
        r_half_kpc: 0.3,
        v_half_kms: 12.2,
        pos_kpc: [-40, 20, -4],
        vel_kms: [10, -80, 4],
        r_3d_kpc: 44.9,
        r_over_r200: 0.21,
        is_luminous: false,
        is_quenched: true,
        is_massive_failure: false,
        core_factor: 1.0,
      },
    ],
    provenance: 'synthetic-test',
    elapsed_ms: 14.3,
    csv: 'name,v_max\nAlpha,36.2\n',
    apj_latex: '\\begin{deluxetable}{lr}\\end{deluxetable}\n',
  };
  return { ...base, ...overrides };
}

function makeLightcurvePayload(overrides: Record<string, unknown> = {}) {
  const base = {
    kind: 'sn_ia',
    kind_id: 'sn_ia',
    label: 'SN Ia Arnett',
    redshift: 0.05,
    distance_mpc: 229.0,
    distance_modulus: 36.8,
    m_ej_msun: 1.4,
    m_ni_msun: 0.6,
    e_kin_51: 1.0,
    kappa_cgs: 0.1,
    r0_rsun: 0.01,
    v_ej_kms: 8500,
    tau_diff_days: 17.2,
    t_gamma_days: 35.1,
    plateau_days: null,
    t_peak_days: 18.4,
    l_peak_erg_s: 1.2e43,
    l_rad_at_peak_erg_s: 1.1e43,
    m_bol_peak_abs: -19.2,
    peak_mag_g: 17.6,
    peak_mag_r: 17.4,
    peak_mag_i: 17.8,
    lsst_detectable_days_r: 112,
    ztf_detectable_days_r: 44,
    lsst_horizon_z_r: 0.58,
    lsst_horizon_mpc_r: 3420,
    lightcurve: [
      {
        time_days: 1.0,
        l_bol_erg_s: 2e42,
        l_input_erg_s: 1e43,
        l_blue_erg_s: 1e42,
        l_red_erg_s: 1e42,
        t_eff_k: 12000,
        r_ph_cm: 1e14,
        m_bol_abs: -17.0,
        mag_u: 19.2,
        mag_g: 18.9,
        mag_r: 18.8,
        mag_i: 19.0,
        mag_z: 19.1,
        mag_y: 19.2,
        mag_ks: 19.5,
        color_g_minus_r: 0.1,
        color_g_minus_ks: -0.6,
      },
      {
        time_days: 18.0,
        l_bol_erg_s: 1.2e43,
        l_input_erg_s: 1.1e43,
        l_blue_erg_s: 6e42,
        l_red_erg_s: 6e42,
        t_eff_k: 9500,
        r_ph_cm: 1e15,
        m_bol_abs: -19.2,
        mag_u: 17.9,
        mag_g: 17.6,
        mag_r: 17.4,
        mag_i: 17.8,
        mag_z: 17.9,
        mag_y: 18.0,
        mag_ks: 18.4,
        color_g_minus_r: 0.2,
        color_g_minus_ks: -0.8,
      },
    ],
    kilonova: {
      m_blue_msun: 0.02,
      v_blue_c: 0.25,
      kappa_blue_cgs: 0.5,
      tau_diff_blue_days: 1.2,
      m_red_msun: 0.045,
      v_red_c: 0.12,
      kappa_red_cgs: 10.0,
      tau_diff_red_days: 6.4,
      peak_r_mag_40mpc: 17.5,
      peak_r_time_days: 1.6,
      color_g_ks_1d: 0.4,
      color_g_ks_5d: 5.2,
      delta_g_ks_1_to_5d: 4.8,
      at2017gfo_chi2_red: 1.32,
      f_th_1d: 0.72,
      f_th_7d: 0.41,
      eps_r_1d_cgs: 1e10,
      ejecta_total_msun: 0.065,
      curve_40mpc: [
        {
          time_days: 0.5,
          l_bol_erg_s: 8e41,
          l_input_erg_s: 9e41,
          l_blue_erg_s: 6e41,
          l_red_erg_s: 2e41,
          t_eff_k: 9000,
          r_ph_cm: 3e14,
          m_bol_abs: -16.0,
          mag_u: 18.0,
          mag_g: 17.5,
          mag_r: 17.6,
          mag_i: 17.8,
          mag_z: 18.0,
          mag_y: 18.1,
          mag_ks: 18.2,
          color_g_minus_r: -0.1,
          color_g_minus_ks: -0.7,
        },
        {
          time_days: 5.0,
          l_bol_erg_s: 2e41,
          l_input_erg_s: 2.5e41,
          l_blue_erg_s: 2e40,
          l_red_erg_s: 1.8e41,
          t_eff_k: 3400,
          r_ph_cm: 1e15,
          m_bol_abs: -14.5,
          mag_u: 23.0,
          mag_g: 22.1,
          mag_r: 20.5,
          mag_i: 19.6,
          mag_z: 19.0,
          mag_y: 18.7,
          mag_ks: 17.9,
          color_g_minus_r: 1.6,
          color_g_minus_ks: 4.2,
        },
      ],
    },
    tde: {
      m_bh_msun: 2.5e6,
      log10_mbh_msun: 6.4,
      m_star_msun: 1.0,
      r_star_rsun: 1.0,
      bh_spin: 0.5,
      r_tidal_cm: 1e13,
      r_schw_cm: 7e11,
      r_tidal_over_r_schw: 14.3,
      m_hills_schw_msun: 1.1e8,
      m_hills_kerr_msun: 3.2e8,
      is_direct_capture_schw: false,
      is_direct_capture_kerr: false,
      t_fallback_days: 41.0,
      mdot_peak_msun_yr: 1.2,
      mdot_edd_msun_yr: 0.05,
      eddington_ratio_peak: 24.0,
      l_edd_erg_s: 3.2e44,
      l_fb_peak_erg_s: 7.5e45,
      l_capped_peak_erg_s: 5.0e44,
      t_bb_k: 29000,
      fallback_curve: [
        {
          time_days: 10,
          l_fallback_erg_s: 1e45,
          l_eddington_capped_erg_s: 3e44,
          l_edd_erg_s: 3.2e44,
          mdot_msun_yr: 0.4,
        },
        {
          time_days: 100,
          l_fallback_erg_s: 1.6e45,
          l_eddington_capped_erg_s: 3.2e44,
          l_edd_erg_s: 3.2e44,
          mdot_msun_yr: 0.6,
        },
      ],
    },
    elapsed_ms: 6.2,
  };
  return { ...base, ...overrides };
}

function makeSnrPayload(overrides: Record<string, unknown> = {}) {
  const base = {
    e_sn_51: 1.0,
    m_ej_msun: 1.4,
    n_h_cm3: 1.0,
    metallicity_zsun: 1.0,
    c_s_kms: 10.0,
    from_snapshot: true,
    snapshot_env: {
      snapshot_name: 'TNG50-Halo (z=0)',
      num_cells_used: 4096,
      median_nh_cm3: 1.0,
      p16_nh_cm3: 0.3,
      p84_nh_cm3: 3.2,
      median_z_zsun: 1.0,
      median_temp_k: 8500,
      median_cs_kms: 10.0,
      central_mbh_msun: 1e7,
    },
    t_st_yr: 250,
    r_st_pc: 2.1,
    t_sf_yr: 42000,
    r_sf_pc: 22.4,
    t_merge_yr: 850000,
    r_merge_pc: 68.0,
    m_sf_msun: 1100,
    p_sf_msun_kms: 2.2e5,
    p_term_msun_kms: 3.1e5,
    p_boost_factor: 12.4,
    evolution: [
      {
        time_yr: 100,
        radius_pc: 1.1,
        v_shock_kms: 5200,
        t_shock_k: 1e8,
        m_swept_msun: 1.0,
        p_radial_msun_kms: 1e4,
        e_thermal_51: 0.7,
        phase: 'free',
      },
      {
        time_yr: 50000,
        radius_pc: 24.0,
        v_shock_kms: 180,
        t_shock_k: 5e5,
        m_swept_msun: 1400,
        p_radial_msun_kms: 2.5e5,
        e_thermal_51: 0.3,
        phase: 'snowplow',
      },
    ],
    density_scaling: [
      {
        n_h_cm3: 0.01,
        p_term_z01_msun_kms: 7e5,
        p_term_z1_msun_kms: 5e5,
        p_term_z2_msun_kms: 4e5,
        r_sf_z1_pc: 80,
        t_sf_z1_kyr: 180,
      },
      {
        n_h_cm3: 10,
        p_term_z01_msun_kms: 3e5,
        p_term_z1_msun_kms: 2.2e5,
        p_term_z2_msun_kms: 1.8e5,
        r_sf_z1_pc: 12,
        t_sf_z1_kyr: 15,
      },
    ],
    elapsed_ms: 3.8,
  };
  return { ...base, ...overrides };
}

function makeBenchmarksPayload(overrides: Record<string, unknown> = {}) {
  const base = {
    presets: [],
    filter_bands: [],
    at2017gfo_photometry: [
      { time_days: 1.0, band: 'g', mag_ab: 17.8, mag_err: 0.1, reference: 'Villar+17' },
      { time_days: 4.5, band: 'Ks', mag_ab: 18.0, mag_err: 0.15, reference: 'Cowperthwaite+17' },
    ],
    tde_benchmarks: [
      {
        name: 'ASASSN-14li',
        redshift: 0.0206,
        log10_mbh_msun: 6.4,
        m_star_est_msun: 1.0,
        log10_l_peak_erg_s: 44.1,
        t_bb_k: 35000,
        class_tag: 'TDE-H',
        reference: 'Holoien+16',
      },
    ],
    hills_plane_curve: [
      {
        m_star_msun: 0.1,
        r_star_rsun: 0.15,
        m_hills_schw_msun: 2e7,
        m_hills_kerr_0998_msun: 1.5e8,
      },
      {
        m_star_msun: 10.0,
        r_star_rsun: 4.2,
        m_hills_schw_msun: 3e8,
        m_hills_kerr_0998_msun: 1.8e9,
      },
    ],
  };
  return { ...base, ...overrides };
}

function makeMockRect(width = 480, height = 280): DOMRect {
  return {
    x: 0,
    y: 0,
    left: 0,
    top: 0,
    right: width,
    bottom: height,
    width,
    height,
    toJSON: () => ({}),
  } as DOMRect;
}

describe('SubstructureLabModal hardening (lifecycle, bounds, ARIA, XSS, offline canvases)', () => {
  it('enforces dialog ARIA, sortable keyboard headers, plane canvas tabindex, Escape close, and drag-safe backdrop', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      globalThis.fetch = (async () => makeJsonResponse(makeSubstructurePayload())) as typeof fetch;

      try {
        let closeEvents = 0;
        const modal = new SubstructureLabModal({ onClose: () => { closeEvents += 1; } });
        document.body.appendChild(modal.el);

        const dialog = modal.el.querySelector<HTMLElement>('[role="dialog"]')!;
        assert.equal(dialog.getAttribute('aria-modal'), 'true');
        assert.equal(dialog.getAttribute('aria-labelledby'), 'cgs-substructure-title');
        assert.equal(modal.el.getAttribute('aria-hidden'), 'true');

        modal.open();
        await flush(30);
        assert.equal(modal.isOpen(), true);
        assert.equal(modal.el.getAttribute('aria-hidden'), 'false');

        // Plane canvas focusable in 3D mode, non-tabbable in 2D mode
        const planeCanvas = modal.el.querySelector<HTMLCanvasElement>('[data-slot="plane-canvas"]')!;
        assert.equal(planeCanvas.getAttribute('tabindex'), '0');
        modal.el.querySelector<HTMLButtonElement>('[data-plane-mode="poles"]')!.click();
        assert.equal(planeCanvas.getAttribute('tabindex'), '-1');
        modal.el.querySelector<HTMLButtonElement>('[data-plane-mode="disk3d"]')!.click();
        assert.equal(planeCanvas.getAttribute('tabindex'), '0');

        // Keyboard sorting on table header updates aria-sort
        const nameTh = modal.el.querySelector<HTMLTableCellElement>('th[data-sort="name"]')!;
        assert.equal(nameTh.getAttribute('scope'), 'col');
        assert.equal(nameTh.getAttribute('tabindex'), '0');
        assert.equal(nameTh.getAttribute('aria-sort'), 'none');
        nameTh.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
        assert.equal(nameTh.getAttribute('aria-sort'), 'ascending');
        nameTh.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }));
        assert.equal(nameTh.getAttribute('aria-sort'), 'descending');

        // Drag starting inside dialog and releasing on backdrop must NOT close
        dialog.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 }));
        modal.el.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, button: 0 }));
        modal.el.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0 }));
        assert.equal(modal.isOpen(), true);

        // Escape closes modal
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        assert.equal(modal.isOpen(), false);
        assert.equal(modal.el.getAttribute('aria-hidden'), 'true');
        assert.equal(closeEvents, 1);

        // Direct backdrop click closes modal
        modal.open();
        await flush(15);
        modal.el.click();
        assert.equal(modal.isOpen(), false);
        assert.equal(closeEvents, 2);

        modal.destroy();
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });

  it('aborts superseded fetches, ignores stale rejections, cleans up on destroy(), and blocks reopen after destroy', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      const requests: Array<{ signal: AbortSignal; d: Deferred<Response> }> = [];
      globalThis.fetch = ((_url: unknown, init?: RequestInit) => {
        const d = deferred<Response>();
        requests.push({ signal: init?.signal as AbortSignal, d });
        return d.promise;
      }) as typeof fetch;

      let roDisconnected = 0;
      const origRo = globalThis.ResizeObserver;
      globalThis.ResizeObserver = class {
        observe(): void {}
        unobserve(): void {}
        disconnect(): void {
          roDisconnected += 1;
        }
      } as unknown as typeof ResizeObserver;

      const notices: string[] = [];
      try {
        const modal = new SubstructureLabModal({ onNotify: (msg) => notices.push(msg) });
        document.body.appendChild(modal.el);
        modal.open();
        assert.equal(requests.length, 1);
        assert.equal(modal.el.querySelector('[data-slot="sub-status"]')?.textContent, 'Running Rayon MC…');

        // Switching preset aborts the first request
        const select = modal.el.querySelector<HTMLSelectElement>('[data-slot="sub-preset"]')!;
        select.value = 'm31_elvis_pair';
        select.dispatchEvent(new Event('change'));
        assert.equal(requests.length, 2);
        assert.equal(requests[0].signal.aborted, true);

        // Late non-AbortError rejection from superseded request must be ignored
        requests[0].d.reject(new Error('stale failure'));
        await flush(15);
        assert.deepEqual(notices, []);

        // Invalid preset change is rejected and reverts select value
        select.value = 'not_a_preset';
        select.dispatchEvent(new Event('change'));
        assert.equal(select.value, 'm31_elvis_pair');
        assert.equal(requests.length, 2);

        // Closing while pending aborts and resets status to Ready
        modal.close({ silent: true });
        assert.equal(requests[1].signal.aborted, true);
        assert.equal(modal.el.querySelector('[data-slot="sub-status"]')?.textContent, 'Ready');

        // Idempotent destroy detaches DOM and disconnects ResizeObserver
        modal.destroy();
        modal.destroy();
        assert.equal(roDisconnected, 1);
        assert.equal(modal.el.isConnected, false);

        // Reopen after destroy is a no-op
        modal.open();
        assert.equal(modal.isOpen(), false);
        assert.equal(requests.length, 2);
      } finally {
        globalThis.fetch = origFetch;
        globalThis.ResizeObserver = origRo;
      }
    });
  });

  it('handles HTTP 500, malformed payloads, NaN/Inf/negative p-values, XSS payloads, empty curves, and missing roundRect safely', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      const notices: Array<[string, string | undefined]> = [];

      // Patch canvas getContext to return a context without roundRect and non-zero rects
      const origGetCtx = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string) {
        const ctx = origGetCtx.call(this, type as '2d') as unknown as Record<string, unknown> | null;
        if (ctx && type === '2d') {
          delete ctx.roundRect;
        }
        return ctx as unknown as CanvasRenderingContext2D;
      } as typeof HTMLCanvasElement.prototype.getContext;
      const origRect = HTMLCanvasElement.prototype.getBoundingClientRect;
      HTMLCanvasElement.prototype.getBoundingClientRect = () => makeMockRect(460, 260);

      try {
        // 1. HTTP 500 with HTML error body
        globalThis.fetch = (async () =>
          new Response(`${SCRIPT_OPEN}alert(1)${SCRIPT_CLOSE} fail`, { status: 500 })) as typeof fetch;
        const m1 = new SubstructureLabModal({ onNotify: (m, s) => notices.push([m, s]) });
        document.body.appendChild(m1.el);
        m1.open();
        await flush(25);
        assert.equal(m1.el.querySelector('[data-slot="sub-status"]')?.textContent, 'Error');
        assert.equal(m1.el.querySelectorAll('script').length, 0);
        assert.equal(m1.el.querySelector('[data-slot="sat-table-tbody"]')?.textContent, 'Substructure analysis unavailable.');
        assert.equal(notices.length, 1);
        m1.destroy();

        // 2. Malformed 200 payload
        globalThis.fetch = (async () => makeJsonResponse({ bad: true })) as typeof fetch;
        const m2 = new SubstructureLabModal({ onNotify: (m, s) => notices.push([m, s]) });
        document.body.appendChild(m2.el);
        m2.open();
        await flush(25);
        assert.equal(m2.el.querySelector('[data-slot="sub-status"]')?.textContent, 'Error');
        m2.destroy();

        // 3. Payload with NaN/Inf (encoded as null via JSON), negative p-value, zero vectors, XSS names, and empty arrays
        const xssName = `${SCRIPT_OPEN}alert(1)${SCRIPT_CLOSE}<img src=x onerror=alert(2)>`;
        const badPayload = makeSubstructurePayload({
          host_m200_msun: null,
          host_r200_kpc: 0,
          f_quenched_overall: null,
          inner_depletion_ratio: null,
          elapsed_ms: null,
          shmf: {
            n_total_subhalos: null,
            n_luminous: null,
            n_dark: 0,
            f_dark_overall: null,
            alpha_mle: null,
            alpha_err: null,
            mu_min_fit: 0,
            mu_max_fit: 0,
            norm_cum_at_1e3: null,
            bins: [{ log10_mu_center: -3, log10_mu_min: -3, log10_mu_max: -2, count_diff: 1, dn_dlog10_mu: 1, dn_dlog10_mu_err: null, count_cum: 5, count_cum_err: null, f_luminous: 0, f_dark: null, f_luminous_lo: 0, f_luminous_hi: 0 }],
            aquarius_curve: [{ x: null, y: -1, y_lo: 0, y_hi: null }],
            elvis_curve: [],
            tng50_curve: [],
          },
          satellite_lf: {
            n_bright_saga: null,
            n_classical_mw_like: null,
            mstar_cum: [],
            mv_cum: [],
            mw_mstar_benchmark: [],
            m31_mstar_benchmark: [],
            saga_mstar_envelope: [],
            mw_mv_benchmark: [],
            m31_mv_benchmark: [],
            saga_mv_envelope: [],
          },
          tbtf: {
            v_max_threshold_kms: 30,
            n_above_25_kms: 0,
            n_above_30_kms: 0,
            n_massive_failures: null,
            n_massive_failures_dmo_ref: null,
            n_massive_failures_baryonic_ref: null,
            baryonic_suppression_fraction: 0,
            classical_dsphs: [{ name: xssName, r_half_kpc: 0, v_half_kms: null, v_half_err_kms: null, log10_mstar: 5, m_v_mag: -9 }],
            subhalo_curves: [{ subhalo_id: 1, name: 'bad', v_max_kms: 35, r_max_kpc: 1, r_half_kpc: 0.5, v_half_kms: 20, core_factor: 1, is_luminous: true, is_massive_failure: false, r_grid_kpc: [0, 0.5, 1.0], vc_kms: [null, 20, 25] }],
            vmax_function: [{ v_max_kms: 20, n_cum: 0, n_cum_dmo_ref: 0 }, { v_max_kms: 35, n_cum: 3, n_cum_dmo_ref: 5 }],
          },
          planes: {
            n_satellites_used: 0,
            c_over_a: null,
            b_over_a: null,
            c_over_a_reduced: null,
            b_over_a_reduced: null,
            delta_rms_kpc: null,
            plane_normal: [0, 0, 0],
            major_axis: [1, 0, 0],
            inter_axis: [0, 1, 0],
            mean_orbital_pole: [0, 0, 0],
            pole_alignment_deg: null,
            pole_dispersion_deg: null,
            f_corotating: null,
            n_mc: null,
            p_value_ca: -0.05,
            p_value_poles: 2.5,
            mc_ca_median: null,
            mc_ca_p05: null,
            mc_ca_p95: null,
            mc_ca_histogram: [{ ca_center: 0.3, count: 1, fraction: null }],
            satellites: [{ subhalo_id: 1, name: xssName, pos_kpc: [0, 0, 0], vel_kms: [0, 0, 0], proj_major_kpc: null, proj_inter_kpc: 0, proj_minor_kpc: 0, pole_lon_deg: null, pole_lat_deg: 200, has_valid_pole: true, is_corotating: true, log10_mstar: null, v_max_kms: null }],
          },
          radial_bins: [{ r_over_r200_center: 0.2, r_over_r200_min: 0, r_over_r200_max: 0.4, n_subhalos: 1, n_dmo_ref: 2, depletion_ratio_hydro_over_dmo: null, cumulative_fraction: null, n_luminous: 1, n_quenched: 0, f_quenched: null, f_quenched_lo: null, f_quenched_hi: null }],
          subhalos_table: [
            { id: 1, name: xssName, m_sub_msun: 0, m_peak_msun: 0, mu_ratio: 0, m_star_msun: -1, m_v_mag: null, v_max_kms: null, r_max_kpc: 0, r_half_kpc: 0, v_half_kms: null, pos_kpc: [0, 0, 0], vel_kms: [0, 0, 0], r_3d_kpc: 0, r_over_r200: null, is_luminous: true, is_quenched: false, is_massive_failure: false, core_factor: 1 },
            { id: 2, name: 'Valid', m_sub_msun: 1e10, m_peak_msun: 1e10, mu_ratio: 0.01, m_star_msun: 1e7, m_v_mag: -12, v_max_kms: 28.4, r_max_kpc: 1, r_half_kpc: 0.4, v_half_kms: 17.2, pos_kpc: [1, 0, 0], vel_kms: [0, 1, 0], r_3d_kpc: 1, r_over_r200: 0.4, is_luminous: true, is_quenched: false, is_massive_failure: false, core_factor: 1 },
          ],
        });

        globalThis.fetch = (async () => makeJsonResponse(badPayload)) as typeof fetch;
        const m3 = new SubstructureLabModal();
        document.body.appendChild(m3.el);
        m3.open();
        await flush(30);

        // No raw script/img injection and no raw NaN/Infinity strings
        assert.equal(m3.el.querySelectorAll('script').length, 0);
        assert.equal(m3.el.querySelectorAll('img').length, 0);
        const text = m3.el.textContent ?? '';
        assert.ok(!text.includes('NaN'), `unexpected NaN in UI text: ${text}`);
        assert.ok(!text.includes('Infinity'), `unexpected Infinity in UI text: ${text}`);
        assert.ok(text.includes('N/A'), 'negative p-value must format as N/A');

        // Cycle every sub-mode and tab without throwing
        for (const mode of ['mstar', 'mv', 'shmf']) {
          m3.el.querySelector<HTMLButtonElement>(`[data-shmf-mode="${mode}"]`)?.click();
        }
        for (const mode of ['vmax', 'vc']) {
          m3.el.querySelector<HTMLButtonElement>(`[data-tbtf-mode="${mode}"]`)?.click();
        }
        for (const mode of ['mc_hist', 'poles', 'disk3d']) {
          m3.el.querySelector<HTMLButtonElement>(`[data-plane-mode="${mode}"]`)?.click();
        }
        for (const tab of ['shmf_lf', 'tbtf', 'plane', 'table', 'overview']) {
          m3.el.querySelector<HTMLButtonElement>(`[data-sub-tab="${tab}"]`)?.click();
          await flush(5);
        }

        // Non-finite values sort to end
        const rows = Array.from(m3.el.querySelectorAll('[data-slot="sat-table-tbody"] tr'));
        assert.equal(rows.length, 2);
        assert.ok(rows[0].textContent?.includes('Valid'));

        // Hover handlers ignore NaN pointer coords safely
        m3.el.querySelector('[data-slot="shmf-canvas"]')!.dispatchEvent(new MouseEvent('pointermove', { clientX: Number.NaN }));
        m3.el.querySelector('[data-slot="tbtf-canvas"]')!.dispatchEvent(new MouseEvent('pointermove', { clientX: 10, clientY: Number.NaN }));

        // Keyboard orbit & pointer drag with throwing setPointerCapture
        const pc = m3.el.querySelector<HTMLCanvasElement>('[data-slot="plane-canvas"]')!;
        (pc as unknown as { setPointerCapture: () => void }).setPointerCapture = () => {
          throw new Error('unsupported');
        };
        (pc as unknown as { releasePointerCapture: () => void }).releasePointerCapture = () => {
          throw new Error('unsupported');
        };
        pc.dispatchEvent(new MouseEvent('pointerdown', { clientX: 10, clientY: 10 }));
        pc.dispatchEvent(new MouseEvent('pointermove', { clientX: 30, clientY: 200 }));
        pc.dispatchEvent(new MouseEvent('pointerup'));
        pc.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }));
        pc.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }));
        pc.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true, cancelable: true }));

        // Theme toggle redraws cleanly
        const prevTheme = store.get().theme;
        store.patch({ theme: prevTheme === 'light' ? 'dark' : 'light' });
        store.patch({ theme: prevTheme });

        m3.destroy();
      } finally {
        globalThis.fetch = origFetch;
        HTMLCanvasElement.prototype.getContext = origGetCtx;
        HTMLCanvasElement.prototype.getBoundingClientRect = origRect;
      }
    });
  });

  it('guards empty exports, downloads CSV offline, falls back for LaTeX, and suppresses post-destroy export toast', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      const origCreateUrl = URL.createObjectURL;
      const origRevokeUrl = URL.revokeObjectURL;
      const origClipboard = navigator.clipboard;

      let createdUrls = 0;
      URL.createObjectURL = () => {
        createdUrls += 1;
        return 'blob:test-sub';
      };
      URL.revokeObjectURL = () => {};

      const notices: string[] = [];
      try {
        // Empty csv/latex skipped
        globalThis.fetch = (async () =>
          makeJsonResponse(makeSubstructurePayload({ csv: '', apj_latex: '' }))) as typeof fetch;
        const mEmpty = new SubstructureLabModal({ onNotify: (m) => notices.push(m) });
        document.body.appendChild(mEmpty.el);
        mEmpty.open();
        await flush(25);
        mEmpty.el.querySelector<HTMLButtonElement>('[data-sub-csv]')!.click();
        mEmpty.el.querySelector<HTMLButtonElement>('[data-sub-latex]')!.click();
        await flush(15);
        assert.equal(createdUrls, 0);
        assert.deepEqual(notices, []);
        mEmpty.destroy();

        // Non-empty CSV & clipboard fallback
        const exportNotices: string[] = [];
        globalThis.fetch = (async () => makeJsonResponse(makeSubstructurePayload())) as typeof fetch;
        Object.defineProperty(navigator, 'clipboard', {
          configurable: true,
          value: { writeText: async () => { throw new Error('denied'); } },
        });
        const m = new SubstructureLabModal({ onNotify: (msg) => exportNotices.push(msg) });
        document.body.appendChild(m.el);
        m.open();
        await flush(25);
        m.el.querySelector<HTMLButtonElement>('[data-sub-csv]')!.click();
        assert.equal(createdUrls, 1);
        assert.ok(exportNotices.includes('Exported Substructure CSV'));
        m.el.querySelector<HTMLButtonElement>('[data-sub-latex]')!.click();
        await flush(15);
        assert.equal(createdUrls, 2);
        assert.ok(exportNotices.includes('Downloaded ApJ LaTeX Table'));

        // Suppress post-destroy clipboard notification
        exportNotices.length = 0;
        const clipDef = deferred<void>();
        Object.defineProperty(navigator, 'clipboard', {
          configurable: true,
          value: { writeText: () => clipDef.promise },
        });
        m.el.querySelector<HTMLButtonElement>('[data-sub-latex]')!.click();
        m.destroy();
        clipDef.resolve();
        await flush(15);
        assert.deepEqual(exportNotices, []);
      } finally {
        globalThis.fetch = origFetch;
        URL.createObjectURL = origCreateUrl;
        URL.revokeObjectURL = origRevokeUrl;
        Object.defineProperty(navigator, 'clipboard', { configurable: true, value: origClipboard });
      }
    });
  });
});

describe('TransientsModal hardening (lifecycle, bounds, ARIA, XSS, offline canvases)', () => {
  it('links dialog/tabs/tabpanels via ARIA, toggles hidden, handles Escape, and blocks drag-out backdrop close', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      globalThis.fetch = (async (url: unknown) => {
        const s = String(url);
        if (s.includes('/lightcurve')) return makeJsonResponse(makeLightcurvePayload());
        if (s.includes('/snr-feedback')) return makeJsonResponse(makeSnrPayload());
        return makeJsonResponse(makeBenchmarksPayload());
      }) as typeof fetch;

      try {
        let closedCount = 0;
        const modal = new TransientsModal({ onClose: () => { closedCount += 1; } });
        document.body.appendChild(modal.el);

        const dialog = modal.el.querySelector<HTMLElement>('[role="dialog"]')!;
        assert.equal(dialog.getAttribute('aria-labelledby'), 'cgs-transients-title');
        assert.equal(modal.el.querySelector('#cgs-transients-title')?.tagName, 'H2');

        modal.open('kilonova');
        await flush(30);
        assert.equal(modal.isOpen(), true);
        assert.equal(modal.el.getAttribute('aria-hidden'), 'false');

        // Verify tab <-> tabpanel linkage and hidden syncing
        for (const tab of ['lightcurves', 'kilonova', 'tde', 'snr']) {
          const btn = modal.el.querySelector<HTMLButtonElement>(`[data-tab="${tab}"]`)!;
          const panel = modal.el.querySelector<HTMLElement>(`[data-panel="${tab}"]`)!;
          assert.equal(btn.getAttribute('aria-controls'), panel.id);
          assert.equal(panel.getAttribute('role'), 'tabpanel');
          assert.equal(panel.getAttribute('aria-labelledby'), btn.id);
          assert.equal(panel.hidden, tab !== 'kilonova');
        }

        // Invalid open() tab argument is ignored
        modal.open('bogus' as 'snr');
        assert.equal(modal.el.querySelector<HTMLElement>('[data-panel="kilonova"]')?.hidden, false);

        // Drag starting inside card and releasing on backdrop must NOT close
        dialog.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 }));
        modal.el.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, button: 0 }));
        modal.el.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0 }));
        assert.equal(modal.isOpen(), true);

        // Escape closes modal
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        assert.equal(modal.isOpen(), false);
        assert.equal(closedCount, 1);

        // Direct backdrop click closes modal
        modal.open('snr');
        await flush(15);
        modal.el.click();
        assert.equal(modal.isOpen(), false);
        assert.equal(closedCount, 2);

        modal.destroy();
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });

  it('clamps slider bounds, validates preset select, cancels pending debounce timer & export fetch on close/destroy', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      const exportSignals: AbortSignal[] = [];
      let computeCalls = 0;

      globalThis.fetch = ((url: unknown, init?: RequestInit) => {
        const s = String(url);
        if (s.includes('/export')) {
          exportSignals.push(init?.signal as AbortSignal);
          return deferred<Response>().promise;
        }
        computeCalls += 1;
        if (s.includes('/lightcurve')) {
          return Promise.resolve(makeJsonResponse(makeLightcurvePayload()));
        }
        if (s.includes('/snr-feedback')) {
          return Promise.resolve(makeJsonResponse(makeSnrPayload({ from_snapshot: true, n_h_cm3: 1e12 })));
        }
        return Promise.resolve(makeJsonResponse(makeBenchmarksPayload()));
      }) as typeof fetch;

      try {
        const modal = new TransientsModal();
        document.body.appendChild(modal.el);
        modal.open();
        await flush(30);
        // Snapshot n_h_cm3 = 1e12 must clamp log10Nh slider to upper bound 3.00
        assert.equal(modal.el.querySelector('[data-val="lognh"]')?.textContent, '3.00');

        // Out-of-bounds slider edits clamp immediately
        const zSlider = modal.el.querySelector<HTMLInputElement>('[data-slider="z"]')!;
        zSlider.value = '-99';
        zSlider.dispatchEvent(new Event('input'));
        assert.equal(modal.el.querySelector('[data-val="z"]')?.textContent, '0.0010');

        const kredSlider = modal.el.querySelector<HTMLInputElement>('[data-slider="kred"]')!;
        kredSlider.value = '500';
        kredSlider.dispatchEvent(new Event('input'));
        assert.equal(modal.el.querySelector('[data-val="kred"]')?.textContent, '20.0');

        // Invalid preset select is ignored and reverted
        const kindSelect = modal.el.querySelector<HTMLSelectElement>('[data-slot="kind-select"]')!;
        kindSelect.value = 'invalid_kind';
        kindSelect.dispatchEvent(new Event('change'));
        assert.equal(kindSelect.value, 'sn_ia');

        // Valid preset updates sliders to PRESET_DEFAULTS
        kindSelect.value = 'kilonova';
        kindSelect.dispatchEvent(new Event('change'));
        assert.equal(modal.el.querySelector('[data-val="z"]')?.textContent, PRESET_DEFAULTS.kilonova.z.toFixed(4));

        // Start an in-flight export and close before it settles (also cancels debounce timer!)
        const callsBeforeClose = computeCalls;
        modal.el.querySelector<HTMLButtonElement>('[data-action="export-csv"]')!.click();
        assert.equal(exportSignals.length, 1);
        modal.close({ silent: true });
        assert.equal(exportSignals[0].aborted, true);

        // Wait past debounce interval (90ms) — no late fetch may fire
        await flush(120);
        assert.equal(computeCalls, callsBeforeClose);

        // Destroy is idempotent and detaches DOM
        modal.destroy();
        modal.destroy();
        assert.equal(modal.el.isConnected, false);

        // Reopen after destroy is ignored
        modal.open();
        assert.equal(modal.isOpen(), false);
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });

  it('escapes XSS payloads, handles malformed/NaN/empty responses across all 4 tabs and 8 canvases, and validates export payloads', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      const origRect = HTMLCanvasElement.prototype.getBoundingClientRect;
      HTMLCanvasElement.prototype.getBoundingClientRect = () => makeMockRect(520, 320);

      const notices: Array<[string, string | undefined]> = [];
      const xss = `${SCRIPT_OPEN}alert(1)${SCRIPT_CLOSE}<img src=x onerror=alert(2)>`;

      try {
        // 1. Malformed lightcurve response shows safe fallback
        globalThis.fetch = (async () => makeJsonResponse({ invalid: true })) as typeof fetch;
        const mBad = new TransientsModal({ onNotify: (m, s) => notices.push([m, s]) });
        document.body.appendChild(mBad.el);
        mBad.open();
        await flush(30);
        assert.equal(mBad.el.querySelector('[data-slot="status"]')?.textContent, 'Error');
        assert.ok(mBad.el.textContent?.includes('Transient synthesis unavailable.'));
        mBad.destroy();

        // 2. Payload with NaN/null numeric fields, XSS strings, empty benchmarks, and bad export payload
        globalThis.fetch = (async (url: unknown) => {
          const s = String(url);
          if (s.includes('/export')) return makeJsonResponse({ content: '', filename: 'bad.csv' });
          if (s.includes('/lightcurve')) {
            const lc = makeLightcurvePayload({
              label: xss,
              t_peak_days: null,
              peak_mag_r: null,
              m_bol_peak_abs: null,
              lsst_horizon_z_r: null,
              lsst_horizon_mpc_r: null,
              lsst_detectable_days_r: null,
              tau_diff_days: null,
              plateau_days: null,
              redshift: null,
              distance_mpc: null,
              elapsed_ms: null,
              lightcurve: [
                { time_days: 0, l_bol_erg_s: null, l_input_erg_s: null, l_blue_erg_s: 0, l_red_erg_s: 0, t_eff_k: null, r_ph_cm: 0, m_bol_abs: 0, mag_u: null, mag_g: null, mag_r: null, mag_i: null, mag_z: null, mag_y: null, mag_ks: null, color_g_minus_r: null, color_g_minus_ks: null },
                { time_days: 10, l_bol_erg_s: 1e42, l_input_erg_s: 1e42, l_blue_erg_s: 5e41, l_red_erg_s: 5e41, t_eff_k: 9000, r_ph_cm: 1e14, m_bol_abs: -17, mag_u: 19, mag_g: 19, mag_r: 19, mag_i: 19, mag_z: 19, mag_y: 19, mag_ks: 19, color_g_minus_r: 0, color_g_minus_ks: 0 },
              ],
            });
            lc.kilonova.delta_g_ks_1_to_5d = null as unknown as number;
            lc.kilonova.peak_r_mag_40mpc = null as unknown as number;
            lc.kilonova.at2017gfo_chi2_red = null as unknown as number;
            lc.kilonova.curve_40mpc[0].color_g_minus_ks = null as unknown as number;
            lc.kilonova.curve_40mpc[0].color_g_minus_r = null as unknown as number;
            lc.tde.t_fallback_days = null as unknown as number;
            lc.tde.l_edd_erg_s = null as unknown as number;
            lc.tde.m_star_msun = 0;
            lc.tde.r_tidal_over_r_schw = null as unknown as number;
            return makeJsonResponse(lc);
          }
          if (s.includes('/snr-feedback')) {
            return makeJsonResponse(
              makeSnrPayload({
                t_st_yr: null,
                t_sf_yr: null,
                r_sf_pc: null,
                t_merge_yr: null,
                m_sf_msun: null,
                p_boost_factor: null,
                n_h_cm3: 0,
                p_term_msun_kms: null,
                elapsed_ms: null,
                snapshot_env: {
                  snapshot_name: xss,
                  num_cells_used: null,
                  median_nh_cm3: 0,
                  p16_nh_cm3: 0,
                  p84_nh_cm3: 0,
                  median_z_zsun: 1,
                  median_temp_k: null,
                  median_cs_kms: 10,
                  central_mbh_msun: null,
                },
                evolution: [
                  { time_yr: 0, radius_pc: 0, v_shock_kms: 0, t_shock_k: 0, m_swept_msun: 0, p_radial_msun_kms: 0, e_thermal_51: 0, phase: 'free' },
                  { time_yr: 100, radius_pc: 2, v_shock_kms: 1000, t_shock_k: 1e7, m_swept_msun: 1, p_radial_msun_kms: 1e4, e_thermal_51: 0.5, phase: 'st' },
                  { time_yr: 5000, radius_pc: 10, v_shock_kms: 300, t_shock_k: 1e6, m_swept_msun: 100, p_radial_msun_kms: 1e5, e_thermal_51: 0.4, phase: 'st' },
                ],
                density_scaling: [
                  { n_h_cm3: 0, p_term_z01_msun_kms: 0, p_term_z1_msun_kms: 0, p_term_z2_msun_kms: 0, r_sf_z1_pc: 0, t_sf_z1_kyr: 0 },
                  { n_h_cm3: 1, p_term_z01_msun_kms: 4e5, p_term_z1_msun_kms: 3e5, p_term_z2_msun_kms: 2e5, r_sf_z1_pc: 20, t_sf_z1_kyr: 40 },
                  { n_h_cm3: 10, p_term_z01_msun_kms: 2e5, p_term_z1_msun_kms: 1.5e5, p_term_z2_msun_kms: 1e5, r_sf_z1_pc: 10, t_sf_z1_kyr: 15 },
                ],
              }),
            );
          }
          return makeJsonResponse(makeBenchmarksPayload({ tde_benchmarks: [] }));
        }) as typeof fetch;

        notices.length = 0;
        const modal = new TransientsModal({ onNotify: (m, s) => notices.push([m, s]) });
        document.body.appendChild(modal.el);
        modal.open();
        await flush(35);

        assert.equal(modal.el.querySelectorAll('script').length, 0);
        assert.equal(modal.el.querySelectorAll('img').length, 0);
        const text = modal.el.textContent ?? '';
        assert.ok(!text.includes('NaN'), `unexpected NaN in UI text: ${text}`);
        assert.ok(!text.includes('Infinity'), `unexpected Infinity in UI text: ${text}`);
        assert.ok(text.includes('No TDE benchmark records available.'));

        // Switch across all 4 tabs to exercise every canvas draw method
        for (const tab of ['kilonova', 'tde', 'snr', 'lightcurves']) {
          modal.el.querySelector<HTMLButtonElement>(`[data-tab="${tab}"]`)!.click();
          await flush(10);
        }

        // Empty export payload triggers safe Export failed toast
        modal.el.querySelector<HTMLButtonElement>('[data-action="export-bibtex"]')!.click();
        await flush(20);
        assert.ok(notices.some(([title]) => title === 'Export failed'));

        // Theme switch redraws safely
        const prevTheme = store.get().theme;
        store.patch({ theme: prevTheme === 'light' ? 'dark' : 'light' });
        store.patch({ theme: prevTheme });

        modal.destroy();
      } finally {
        globalThis.fetch = origFetch;
        HTMLCanvasElement.prototype.getBoundingClientRect = origRect;
      }
    });
  });
});
