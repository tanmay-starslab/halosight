import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { AgnSmbhModal } from '../components/AgnSmbhModal';
import { ChemEvoModal } from '../components/ChemEvoModal';
import { withDom } from '../test/domHarness';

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

function makeJsonResponse(body: unknown, ok = true, status = 200): Response {
  return {
    ok,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response;
}

function fireEvent(target: EventTarget | null | undefined, ev: unknown): void {
  target?.dispatchEvent(ev as Event);
}

function makeAgnBenchmarks() {
  return {
    objects: [
      {
        id: 'eht_m87',
        name: 'M87* (EHT)',
        category: 'eht_gravity',
        category_label: 'EHT',
        redshift: 0.004,
        log_m_bh: 9.81,
        log_m_bh_err: 0.05,
        log_m_star: 11.78,
        sigma_star_kms: 320,
        eddington_ratio: 1e-5,
        spin_a: 0.9,
        inclination_deg: 17,
        radio_loudness: 1000,
        tau_blr_days: null,
        log_l5100: null,
        p_jet_erg_s: 1e43,
        l_cool_erg_s: 1e42,
        reference: 'EHT19',
        notes: 'ok',
      },
      {
        id: 'bad_nan',
        name: 'NaN Object',
        category: 'jwst_highz',
        category_label: 'JWST',
        redshift: 7.0,
        log_m_bh: Number.NaN,
        log_m_bh_err: 0.1,
        log_m_star: Number.POSITIVE_INFINITY,
        sigma_star_kms: Number.NaN,
        eddington_ratio: 0.2,
        spin_a: 0.5,
        inclination_deg: 30,
        radio_loudness: 1,
        tau_blr_days: null,
        log_l5100: null,
        p_jet_erg_s: null,
        l_cool_erg_s: null,
        reference: 'Test',
        notes: '',
      },
    ],
    rm_anchors: [
      {
        name: 'NGC 5548',
        log_l5100: 43.3,
        r_blr_days: 18,
        r_blr_err_days: 2,
        log_m_bh: 7.72,
        reference: 'Bentz13',
      },
      {
        name: 'Zero R',
        log_l5100: 44.0,
        r_blr_days: 0,
        r_blr_err_days: 1,
        log_m_bh: 8.0,
        reference: 'Test',
      },
    ],
    references: [],
  };
}

function makeAgnSedPayload(overrides?: Record<string, unknown>) {
  return {
    label: 'NGC 5548',
    log_m_bh: 7.72,
    m_bh_msun: 5.2e7,
    eddington_ratio: 0.035,
    spin_a: 0.7,
    inclination_deg: 30,
    torus_covering_factor: 0.42,
    radio_loudness: 1.4,
    agn_type: 'Type 1 Seyfert <img src=x onerror=alert(1)>',
    r_isco_rg: 3.39,
    r_g_cm: 7.7e12,
    eta_radiative: 0.104,
    l_edd_erg_s: 6.6e45,
    l_bol_erg_s: 2.3e44,
    mdot_acc_msun_yr: 0.04,
    mdot_edd_msun_yr: 1.1,
    t_disk_max_k: 1.2e5,
    r_sub_pc: 0.04,
    a_v_mag: 0.2,
    log_nh_obsc_cm2: 20.5,
    l_5100_erg_s: 2e43,
    l_2500_erg_s: 5e43,
    l_2_10_kev_int_erg_s: 1e43,
    l_2_10_kev_obs_erg_s: 1e43,
    l_ir_torus_erg_s: 4e43,
    alpha_ox: -1.3,
    gamma_xray: 1.8,
    kappa_x_bol: 20,
    lambda_um: [1000, 10, 0.5, 0],
    nu_hz: [3e11, 3e13, 6e14, 0],
    energy_ev: [1e-3, 0.12, 2.5, 1000],
    nu_lnu_total_obs: [1e40, 2e43, 3e43, Number.NaN],
    nu_lnu_total_int: [1e40, 2e43, 3e43, 0],
    nu_lnu_disk_obs: [1e38, 1e42, 2e43, 0],
    nu_lnu_disk_int: [1e38, 1e42, 2e43, 0],
    nu_lnu_torus: [1e39, 2e43, 0, 0],
    nu_lnu_corona_obs: [0, 0, 1e42, 1e43],
    nu_lnu_corona_int: [0, 0, 1e42, 1e43],
    nu_lnu_radio_jet: [1e40, 1e39, 0, 0],
    bands: [
      { id: 'b1', label: 'V', observatory: 'HST', lambda_um: 0.55, nu_hz: 5e14, nu_lnu_obs_erg_s: 2e43, nu_lnu_int_erg_s: 2e43 },
      { id: 'b_bad', label: 'Bad', observatory: 'Test', lambda_um: 0, nu_hz: 0, nu_lnu_obs_erg_s: Number.NaN, nu_lnu_int_erg_s: 0 },
    ],
    spin_curve: [
      { spin_a: -0.998, r_isco_rg: 8.99, eta: 0.038 },
      { spin_a: Number.NaN, r_isco_rg: 5, eta: 0.1 },
      { spin_a: 0.998, r_isco_rg: 1.24, eta: 0.32 },
    ],
    elapsed_ms: 1.5,
    ...overrides,
  };
}

function makeAgnReverbPayload(overrides?: Record<string, unknown>) {
  return {
    geometry: 'keplerian_disk',
    geometry_label: 'Keplerian Disk',
    line_species: 'Hbeta',
    log_m_bh_true: 7.72,
    log_l5100: 43.3,
    tau_true_days: 18,
    tau_bentz13_days: 19,
    tau_peak_days: 17.5,
    tau_cent_days: 18.2,
    tau_cent_err_days: 1.4,
    r_max_iccf: 0.92,
    lag_recovery_rel_err: 0.011,
    virial_factor_f: 4.31,
    delta_v_sigma_kms: 1950,
    fwhm_kms: 4200,
    log_m_bh_virial: 7.74,
    log_m_bh_virial_err: 0.15,
    drw_tau_days: 120,
    drw_sigma_frac: 0.15,
    time_days: [0, 50, 100],
    continuum_flux: [1.0, Number.NaN, 1.1],
    continuum_err: [0.02, 0.02, 0.02],
    line_flux: [1.0, 1.05, Number.POSITIVE_INFINITY],
    line_err: [0.02, 0.02, 0.02],
    model_time_days: [0, 50, 100],
    model_continuum: [1.0, 1.05, 1.08],
    model_line: [1.0, 1.02, 1.06],
    transfer_fn: [
      { tau_days: 0, psi: 0.1 },
      { tau_days: 18, psi: 1.0 },
      { tau_days: Number.NaN, psi: Number.NaN },
    ],
    iccf: [
      { lag_days: -10, r_iccf: 0.1, r_line_interp: 0.1, r_cont_interp: 0.1 },
      { lag_days: 18, r_iccf: 0.92, r_line_interp: 0.91, r_cont_interp: 0.93 },
      { lag_days: 50, r_iccf: Number.NaN, r_line_interp: 0, r_cont_interp: 0 },
    ],
    bentz_curve_log_l5100: [42, 44, 46],
    bentz_curve_r_days: [5, 0, 150],
    rm_anchors: [
      { name: 'NGC 5548', log_l5100: 43.3, r_blr_days: 18, r_blr_err_days: 2, log_m_bh: 7.72, reference: 'B13' },
      { name: 'Bad', log_l5100: 44, r_blr_days: -1, r_blr_err_days: 1, log_m_bh: 8, reference: 'T' },
    ],
    elapsed_ms: 2.1,
    ...overrides,
  };
}

function makeAgnScalingPayload(overrides?: Record<string, unknown>) {
  return {
    target_label: 'NGC 5548',
    from_active_snapshot: false,
    log_m_bh: 7.72,
    log_m_star: 10.7,
    log_m_halo: 12.4,
    sigma_star_kms: 195,
    spin_a: 0.7,
    eddington_ratio: 0.035,
    m_bh_over_m_star: 0.001,
    delta_m_sigma_dex: -0.1,
    delta_m_mstar_reines_dex: 0.2,
    delta_m_mstar_kh13_dex: -0.3,
    is_overmassive_jwst_regime: false,
    ambient_ne_cm3: 0.04,
    ambient_temp_k: 8e6,
    sound_speed_kms: 420,
    r_bondi_pc: 12.3,
    mdot_bondi_msun_yr: 1e-4,
    mdot_edd_msun_yr: 1.1,
    lambda_bondi: 1e-4,
    chi_kin_threshold: 0.002,
    feedback_mode: 'kinetic',
    feedback_mode_label: 'Kinetic <img src=x onerror=alert(1)>',
    eta_radiative: 0.104,
    eta_kinetic_bz: 0.08,
    l_bol_erg_s: 2.3e44,
    p_rad_feedback_erg_s: 1e43,
    p_jet_erg_s: 3e42,
    l_cool_erg_s: 1e42,
    p_jet_over_l_cool: 3.0,
    t_cool_gyr: 1.5,
    cooling_balance_status: 'Balanced',
    e_agn_cum_erg: 1e59,
    e_bind_gas_erg: 5e58,
    e_agn_over_e_bind: 2.0,
    quenching_status: 'Quenched',
    kh13_m_sigma_track: [
      { x: 60, y: 6.2, y_lo: 5.9, y_hi: 6.5 },
      { x: Number.NaN, y: 7.5, y_lo: 7.2, y_hi: 7.8 },
      { x: 300, y: 9.2, y_lo: 8.9, y_hi: 9.5 },
    ],
    reines15_m_mstar_track: [
      { x: 9, y: 6.5, y_lo: 6.0, y_hi: 7.0 },
      { x: 10.2, y: Number.POSITIVE_INFINITY, y_lo: 7.0, y_hi: 8.0 },
      { x: 11.5, y: 8.8, y_lo: 8.3, y_hi: 9.3 },
    ],
    kh13_m_bulge_track: [
      { x: 9, y: 6.8, y_lo: 6.5, y_hi: 7.1 },
      { x: 10.2, y: Number.NaN, y_lo: 7.8, y_hi: 8.4 },
      { x: 11.5, y: 9.5, y_lo: 9.2, y_hi: 9.8 },
    ],
    jwst_highz_m_mstar_track: [
      { x: 8.5, y: 7.0, y_lo: 6.5, y_hi: 7.5 },
      { x: 9.5, y: 8.0, y_lo: Number.NaN, y_hi: 8.5 },
      { x: 10.5, y: 9.0, y_lo: 8.5, y_hi: 9.5 },
    ],
    feedback_track: [
      { log_m_bh: 6.5, log_m_star: 9.5, chi_kin_weinberger: 0.1, p_jet_erg_s: 1e40, p_rad_erg_s: 1e42, l_cool_erg_s: 1e41, e_agn_over_e_bind: 0.2 },
      { log_m_bh: Number.NaN, log_m_star: Number.NaN, chi_kin_weinberger: 0.1, p_jet_erg_s: Number.NaN, p_rad_erg_s: 1e42, l_cool_erg_s: 1e41, e_agn_over_e_bind: Number.NaN },
      { log_m_bh: 9.5, log_m_star: 11.8, chi_kin_weinberger: 0.001, p_jet_erg_s: 1e44, p_rad_erg_s: 1e43, l_cool_erg_s: 1e43, e_agn_over_e_bind: 5.0 },
    ],
    elapsed_ms: 1.2,
    ...overrides,
  };
}

function makeChemBenchmarks() {
  return {
    apogee_high_alpha: [
      { x: -1.5, y: 0.35, y_lo: 0.28, y_hi: 0.42 },
      { x: Number.NaN, y: 0.3, y_lo: 0.2, y_hi: 0.4 },
      { x: -0.2, y: 0.22, y_lo: 0.16, y_hi: 0.28 },
    ],
    apogee_low_alpha: [
      { x: -0.8, y: 0.08, y_lo: 0.03, y_hi: 0.13 },
      { x: 0.3, y: -0.02, y_lo: -0.07, y_hi: 0.03 },
    ],
    jwst_highz_galaxies: [
      {
        name: 'GN-z11',
        redshift: 10.6,
        citation: 'Bunker23',
        oh_12: 7.82,
        oh_12_err: 0.15,
        log_n_o: -0.25,
        log_n_o_err: 0.1,
        log_c_o: -0.78,
        log_c_o_err: 0.12,
      },
      {
        name: 'Bad',
        redshift: 9.0,
        citation: 'Test',
        oh_12: Number.NaN,
        oh_12_err: 0.1,
        log_n_o: Number.POSITIVE_INFINITY,
        log_n_o_err: 0.1,
        log_c_o: 0,
        log_c_o_err: Number.NaN,
      },
    ],
    sdss_no_sequence: [
      { x: 7.5, y: -1.4, y_lo: -1.55, y_hi: -1.25 },
      { x: 8.8, y: -0.7, y_lo: -0.85, y_hi: -0.55 },
    ],
    sdss_co_sequence: [
      { x: 7.5, y: -0.75, y_lo: -0.9, y_hi: -0.6 },
      { x: 8.8, y: -0.25, y_lo: -0.4, y_hi: -0.1 },
    ],
    peeples14: {
      citation: 'Peeples+14',
      log_mstar_msun: 10.6,
      frac_stars: 0.2,
      frac_stars_err: 0.05,
      frac_ism_gas: 0.05,
      frac_ism_gas_err: 0.02,
      frac_dust: 0.03,
      frac_dust_err: 0.01,
      frac_cgm_cool: 0.1,
      frac_cgm_warm: 0.1,
      frac_cgm_hot: 0.1,
      frac_cgm_total: 0.3,
      frac_cgm_err: 0.08,
      frac_ejected_igm: 0.42,
      frac_ejected_err: 0.1,
    },
    presets: [],
  };
}

function makeChemEvoPayload(overrides?: Record<string, unknown>) {
  const step = (t: number, feH: number, alphaFe: number, oh: number, scale: number) => ({
    time_gyr: t,
    sfr_msun_yr: 1.5,
    m_gas_msun: 5e9,
    m_star_msun: 3e10,
    m_cgm_msun: 4e10,
    m_igm_msun: 1e10,
    f_gas: 0.15,
    z_total: 0.014,
    z_solar: 1.0,
    z_closed_box_analytic: 0.014,
    fe_h: feH,
    alpha_fe: alphaFe,
    o_fe: alphaFe,
    mg_fe: alphaFe,
    si_fe: alphaFe,
    oh_12_plus_log: oh,
    log_n_o: -0.9,
    log_c_o: -0.3,
    n_o_bracket: 0.0,
    c_o_bracket: 0.0,
    rate_o_ccsn: scale,
    rate_o_snia: 0,
    rate_o_agb: 0,
    rate_fe_ccsn: scale * 0.1,
    rate_fe_snia: scale * 0.2,
    rate_n_ccsn: scale * 0.01,
    rate_n_agb: scale * 0.05,
    rate_n_vms: scale * 0.01,
    rate_c_ccsn: scale * 0.08,
    rate_c_agb: scale * 0.06,
    cum_o_ccsn: scale * 2,
    cum_o_snia: 0,
    cum_fe_ccsn: scale * 0.2,
    cum_fe_snia: scale * 0.3,
    cum_n_ccsn: scale * 0.02,
    cum_n_agb: scale * 0.1,
    cum_n_vms: scale * 0.02,
    cum_c_ccsn: scale * 0.16,
    cum_c_agb: scale * 0.12,
    m_z_produced_msun: scale * 4,
    m_z_reservoirs_sum_msun: scale * 4,
  });

  return {
    params: {
      preset_id: 'milky_way_disk',
      preset_label: 'Milky Way Disk',
      sfe_gyr_inv: 0.55,
      eta_m: 1.65,
      tau_ia_myr: 80,
      f_dust: 0.2,
      f_esc: 0.3,
      inflow_mass_msun: 5e10,
      inflow_timescale_gyr: 3.0,
      initial_gas_msun: 1e10,
      recycle_rate_gyr_inv: 0.1,
      t_max_gyr: 13.8,
      quench_time_gyr: null,
      vms_nitrogen_boost: 1.0,
      closed_box_analytical: false,
      n_steps: 4,
      return_fraction: 0.4,
      effective_yield_z: 0.02,
    },
    steps: [
      step(0.0, -2.0, 0.42, 7.2, 1e5),
      step(0.5, -1.2, 0.40, 7.8, 1e6),
      step(3.0, Number.NaN, Number.NaN, Number.NaN, Number.NaN),
      step(13.8, 0.02, 0.04, 8.69, 1e7),
    ],
    knee: {
      knee_time_gyr: 0.52,
      knee_fe_h: -1.1,
      knee_alpha_fe: 0.38,
      plateau_alpha_fe: 0.42,
      final_alpha_fe: 0.04,
      final_fe_h: 0.02,
      alpha_drop_dex: 0.38,
    },
    metal_budget: {
      source_label: 'Milky Way <img src=x onerror=alert(1)>',
      total_metals_produced_msun: 1e8,
      total_metals_accounted_msun: 1e8,
      conservation_rel_error: Number.NaN,
      m_z_stars_msun: 2e7,
      m_z_ism_gas_msun: 5e6,
      m_z_dust_msun: 3e6,
      m_z_cgm_cool_msun: 1e7,
      m_z_cgm_warm_msun: 1e7,
      m_z_cgm_hot_msun: 1e7,
      m_z_cgm_total_msun: 3e7,
      m_z_ejected_igm_msun: 4.2e7,
      frac_stars: 0.2,
      frac_ism_gas: Number.NaN,
      frac_dust: 0.03,
      frac_cgm_cool: 0.1,
      frac_cgm_warm: 0.1,
      frac_cgm_hot: 0.1,
      frac_cgm_total: 0.3,
      frac_ejected_igm: 1.5,
      outside_galaxy_fraction: 0.72,
      missing_metals_fraction: 0.42,
      m_star_msun: 3e10,
      z_ism_zsun: 1.0,
      z_cgm_zsun: 0.3,
      peeples14_comparison: makeChemBenchmarks().peeples14,
      snapshot_abundance_points: [
        { r_kpc: 5, fe_h: -0.1, alpha_fe: 0.1, oh_12_plus_log: 8.6, log_n_o: -0.8, log_c_o: -0.3, z_zsun: 0.9, phase_label: 'disk' },
        { r_kpc: 10, fe_h: Number.NaN, alpha_fe: Number.NaN, oh_12_plus_log: 8.0, log_n_o: -1.0, log_c_o: -0.5, z_zsun: 0.5, phase_label: 'outer' },
      ],
    },
    peak_log_n_o: -0.6,
    final_oh_12: 8.69,
    final_log_n_o: -0.86,
    final_log_c_o: -0.26,
    max_conservation_rel_error: Number.NaN,
    closed_box_max_rel_error: null,
    elapsed_ms: 3.4,
    provenance: 'test',
    ...overrides,
  };
}

describe('AgnSmbhModal hardening (lifecycle, clamping, races, a11y, XSS-safe rendering)', () => {
  it('handles open/close/Escape/drag-safe backdrop and cancels pending export & RAFs', async () => {
    await withDom(async ({ window, document }) => {
      const prevFetch = globalThis.fetch;
      const signals: Array<{ url: string; signal?: AbortSignal | null }> = [];
      const exportDeferred = deferred<Response>();
      const notices: Array<{ msg: string; sub?: string }> = [];
      let closeCount = 0;

      globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
        const url = String(input);
        signals.push({ url, signal: init?.signal });
        if (url.includes('/api/agn/export')) return exportDeferred.promise;
        if (url.includes('/api/agn/benchmarks')) return makeJsonResponse(makeAgnBenchmarks());
        if (url.includes('/api/agn/sed')) return makeJsonResponse(makeAgnSedPayload());
        if (url.includes('/api/agn/scaling')) return makeJsonResponse(makeAgnScalingPayload());
        return makeJsonResponse(makeAgnReverbPayload());
      }) as typeof fetch;

      const modal = new AgnSmbhModal({
        onNotify: (msg, sub) => notices.push({ msg, sub }),
        onClose: () => {
          closeCount += 1;
        },
      });
      document.body.appendChild(modal.el);

      try {
        // Verify ARIA tab <-> tabpanel linkage
        const tabs = Array.from(modal.el.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
        assert.equal(tabs.length, 4);
        for (const tab of tabs) {
          const panelId = tab.getAttribute('aria-controls');
          assert.ok(panelId, 'tab must specify aria-controls');
          const panel = modal.el.querySelector(`#${panelId}`);
          assert.ok(panel, `panel #${panelId} must exist`);
          assert.equal(panel.getAttribute('role'), 'tabpanel');
          assert.equal(panel.getAttribute('aria-labelledby'), tab.id);
        }

        // Open twice is idempotent
        modal.open();
        modal.open();
        assert.equal(modal.isOpen(), true);
        assert.equal(modal.el.getAttribute('aria-hidden'), 'false');

        // Start in-flight export and close before it settles
        const exportBtn = modal.el.querySelector<HTMLButtonElement>('[data-action="export-csv"]');
        assert.ok(exportBtn);
        exportBtn.click();
        await Promise.resolve();
        const exportCall = signals.find((s) => s.url.includes('/api/agn/export'));
        assert.ok(exportCall?.signal, 'export fetch must pass an AbortSignal');
        assert.equal(exportCall.signal.aborted, false);

        // Drag starting inside dialog card and ending on backdrop must NOT close
        const card = modal.el.querySelector<HTMLElement>('.agn-card');
        assert.ok(card);
        fireEvent(card, new window.MouseEvent('mousedown', { bubbles: true, button: 0 }));
        fireEvent(modal.el, new window.MouseEvent('mouseup', { bubbles: true, button: 0 }));
        fireEvent(modal.el, new window.MouseEvent('click', { bubbles: true, button: 0 }));
        assert.equal(modal.isOpen(), true, 'drag from card to backdrop must not close modal');

        // Escape key closes modal and aborts in-flight export
        fireEvent(document, new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        assert.equal(modal.isOpen(), false);
        assert.equal(modal.el.getAttribute('aria-hidden'), 'true');
        assert.equal(closeCount, 1);
        assert.equal(exportCall.signal.aborted, true, 'close() must abort in-flight export fetch');

        // Late export response must NOT emit toast notification
        exportDeferred.resolve(makeJsonResponse({ filename: 'late.csv', content: 'a,b\n1,2\n' }));
        await new Promise((r) => setTimeout(r, 15));
        assert.deepEqual(notices, []);

        // Direct backdrop click closes when reopened
        modal.open();
        assert.equal(modal.isOpen(), true);
        fireEvent(modal.el, new window.MouseEvent('mousedown', { bubbles: true, button: 0 }));
        fireEvent(modal.el, new window.MouseEvent('mouseup', { bubbles: true, button: 0 }));
        fireEvent(modal.el, new window.MouseEvent('click', { bubbles: true, button: 0 }));
        assert.equal(modal.isOpen(), false);
        assert.equal(closeCount, 2);

        // Destroy detaches element and blocks reopening
        modal.destroy();
        assert.equal(modal.el.isConnected, false);
        modal.open();
        assert.equal(modal.isOpen(), false);
      } finally {
        modal.destroy();
        globalThis.fetch = prevFetch;
      }
    });
  });

  it('clamps non-finite/out-of-bounds sliders and rejects unknown presets/tabs/geometries', async () => {
    await withDom(async ({ window, document }) => {
      const prevFetch = globalThis.fetch;
      const sentSedBodies: Array<Record<string, unknown>> = [];

      globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/api/agn/sed') && typeof init?.body === 'string') {
          sentSedBodies.push(JSON.parse(init.body) as Record<string, unknown>);
        }
        if (url.includes('/api/agn/benchmarks')) return makeJsonResponse(makeAgnBenchmarks());
        if (url.includes('/api/agn/sed')) return makeJsonResponse(makeAgnSedPayload());
        if (url.includes('/api/agn/scaling')) return makeJsonResponse(makeAgnScalingPayload());
        return makeJsonResponse(makeAgnReverbPayload());
      }) as typeof fetch;

      const modal = new AgnSmbhModal();
      document.body.appendChild(modal.el);

      try {
        modal.open();
        await new Promise((r) => setTimeout(r, 15));

        const mbh = modal.el.querySelector<HTMLInputElement>('[data-ctrl="mbh"]');
        const inc = modal.el.querySelector<HTMLInputElement>('[data-ctrl="inc"]');
        assert.ok(mbh && inc);

        // Out-of-bounds high value clamps to tab max (10.5 on SED tab)
        mbh.value = '999';
        fireEvent(mbh, new window.Event('input', { bubbles: true }));
        assert.equal(mbh.value, '10.5');

        // Empty/non-numeric value keeps valid finite fallback within bounds
        inc.value = '';
        fireEvent(inc, new window.Event('input', { bubbles: true }));
        assert.ok(Number.isFinite(Number(inc.value)));
        assert.ok(Number(inc.value) >= 0 && Number(inc.value) <= 90);

        // Inject invalid preset value -> resets to active preset
        const presetSelect = modal.el.querySelector<HTMLSelectElement>('[data-slot="preset-select"]');
        assert.ok(presetSelect);
        presetSelect.value = 'not_a_real_preset';
        fireEvent(presetSelect, new window.Event('change', { bubbles: true }));
        assert.equal(presetSelect.value, 'ngc5548');

        // Wait for debounced fetch and verify finite JSON payload
        await new Promise((r) => setTimeout(r, 130));
        const latestSed = sentSedBodies[sentSedBodies.length - 1];
        assert.ok(latestSed);
        assert.equal(latestSed.log_m_bh, 10.5);
        assert.equal(typeof latestSed.inclination_deg, 'number');
        assert.ok(Number.isFinite(latestSed.inclination_deg));
        assert.ok(Number.isFinite(latestSed.eddington_ratio));

        // Verify XSS-safe KPI rendering and NaN-safe drawing across all 4 tabs
        assert.ok(!modal.el.querySelector('[data-slot="kpi-strip"] img'), 'KPI strip must escape agn_type/feedback HTML');
        const sedReadout = modal.el.querySelector<HTMLElement>('[data-slot="sed-readout"]');
        assert.ok(sedReadout && !sedReadout.querySelector('img'), 'SED readout must escape agn_type');

        // Trigger SED hover crosshair (should not throw with NaN/zero wavelengths)
        const sedCanvas = modal.el.querySelector<HTMLCanvasElement>('[data-canvas="sed-main"]');
        assert.ok(sedCanvas);
        fireEvent(sedCanvas, new window.MouseEvent('mousemove', { clientX: 120, clientY: 120 }));
        fireEvent(sedCanvas, new window.MouseEvent('mouseleave'));

        // Switch through all tabs and assert aria-hidden + aria-pressed updates without throwing
        for (const tabId of ['reverberation', 'scaling', 'feedback'] as const) {
          const btn = modal.el.querySelector<HTMLButtonElement>(`[data-tab="${tabId}"]`);
          assert.ok(btn);
          btn.click();
          const panel = modal.el.querySelector<HTMLElement>(`#agn-panel-${tabId}`);
          assert.equal(panel?.getAttribute('aria-hidden'), 'false');
          await new Promise((r) => setTimeout(r, 15));
        }

        // Verify reverberation segmented buttons expose aria-pressed
        const reverbTab = modal.el.querySelector<HTMLButtonElement>('[data-tab="reverberation"]');
        reverbTab?.click();
        const diskBtn = modal.el.querySelector<HTMLButtonElement>('[data-geom="keplerian_disk"]');
        const shellBtn = modal.el.querySelector<HTMLButtonElement>('[data-geom="thin_shell"]');
        assert.equal(diskBtn?.getAttribute('aria-pressed'), 'true');
        assert.equal(shellBtn?.getAttribute('aria-pressed'), 'false');
      } finally {
        modal.destroy();
        globalThis.fetch = prevFetch;
      }
    });
  });

  it('rejects malformed payloads and truncates unsafe error messages via textContent', async () => {
    await withDom(async ({ document }) => {
      const prevFetch = globalThis.fetch;
      let mode: 'malformed' | 'error' = 'malformed';

      globalThis.fetch = (async () => {
        if (mode === 'malformed') return makeJsonResponse({ bad: true });
        return makeJsonResponse({}, false, 500);
      }) as typeof fetch;

      const modal = new AgnSmbhModal();
      document.body.appendChild(modal.el);
      try {
        modal.open();
        await new Promise((r) => setTimeout(r, 20));
        const status = modal.el.querySelector<HTMLElement>('[data-slot="status"]');
        const kpi = modal.el.querySelector<HTMLElement>('[data-slot="kpi-strip"]');
        assert.ok(status?.textContent?.includes('Malformed AGN response payload'));
        assert.equal(kpi?.getAttribute('aria-busy'), 'false');

        mode = 'error';
        globalThis.fetch = (async () => {
          throw new Error(`boom\u0000\n\t\u007f <img src=x onerror=alert(1)> ${'x'.repeat(250)}`);
        }) as typeof fetch;
        await (modal as unknown as { fetchAll: () => Promise<void> }).fetchAll();
        assert.ok(status?.textContent?.startsWith('Error: boom '));
        assert.ok(
          ![...(status?.textContent ?? '')].some((ch) => {
            const c = ch.charCodeAt(0);
            return c <= 0x1f || c === 0x7f;
          }),
          'control characters must be sanitized',
        );
        assert.ok(!status?.querySelector('img'), 'error status must render safely as textContent');
        assert.ok((status?.textContent?.length ?? 0) <= 170, 'long errors must be truncated');

        // Closing mid-request clears aria-busy so closed modal never stays busy
        const pendingSed = deferred<Response>();
        globalThis.fetch = (async (input: unknown) => {
          if (String(input).includes('/api/agn/sed')) return pendingSed.promise;
          return makeJsonResponse(makeAgnBenchmarks());
        }) as typeof fetch;
        (modal as unknown as { sedData: unknown }).sedData = null;
        void (modal as unknown as { fetchAll: () => Promise<void> }).fetchAll();
        assert.equal(kpi?.getAttribute('aria-busy'), 'true');
        modal.close({ silent: true });
        assert.equal(kpi?.getAttribute('aria-busy'), 'false');
      } finally {
        modal.destroy();
        globalThis.fetch = prevFetch;
      }
    });
  });
});

describe('ChemEvoModal hardening (lifecycle, benchmark abort, clamping, races, a11y, XSS-safe rendering)', () => {
  it('syncs initial slider defaults, enforces Escape/backdrop guard, and aborts benchmark & export fetches on close', async () => {
    await withDom(async ({ window, document }) => {
      const prevFetch = globalThis.fetch;
      const benchDeferred = deferred<Response>();
      const exportDeferred = deferred<Response>();
      const signals: Record<string, AbortSignal | null | undefined> = {};
      const notices: Array<{ msg: string; sub?: string }> = [];

      globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/api/chem/benchmarks')) {
          signals.bench = init?.signal;
          return benchDeferred.promise;
        }
        if (url.includes('/api/chem/export')) {
          signals.export = init?.signal;
          return exportDeferred.promise;
        }
        signals.evolve = init?.signal;
        return makeJsonResponse(makeChemEvoPayload());
      }) as typeof fetch;

      const modal = new ChemEvoModal({ onNotify: (msg, sub) => notices.push({ msg, sub }) });
      document.body.appendChild(modal.el);
      try {
        // Initial DOM values match JS defaults
        const sfe = modal.el.querySelector<HTMLInputElement>('[data-slot="ce-sfe-slider"]');
        const eta = modal.el.querySelector<HTMLInputElement>('[data-slot="ce-eta-slider"]');
        assert.equal(sfe?.value, '0.55');
        assert.equal(eta?.value, '1.65');

        // Verify ARIA tab <-> tabpanel linkage
        const tabs = Array.from(modal.el.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
        assert.equal(tabs.length, 4);
        for (const tab of tabs) {
          const panelId = tab.getAttribute('aria-controls');
          assert.ok(panelId);
          const panel = modal.el.querySelector(`#${panelId}`);
          assert.ok(panel);
          assert.equal(panel.getAttribute('role'), 'tabpanel');
          assert.equal(panel.getAttribute('aria-labelledby'), tab.id);
        }

        modal.open();
        assert.equal(modal.isOpen(), true);
        assert.equal(modal.el.getAttribute('aria-hidden'), 'false');
        assert.ok(signals.bench, 'benchmark fetch must carry an AbortSignal');
        assert.equal(signals.bench.aborted, false);

        // Start export while open
        modal.el.querySelector<HTMLButtonElement>('[data-ce-csv]')?.click();
        await Promise.resolve();
        assert.ok(signals.export, 'export fetch must carry an AbortSignal');

        // Drag from inside dialog card to backdrop must NOT close
        const card = modal.el.querySelector<HTMLElement>('.ce-card');
        assert.ok(card);
        fireEvent(card, new window.MouseEvent('mousedown', { bubbles: true, button: 0 }));
        fireEvent(modal.el, new window.MouseEvent('mouseup', { bubbles: true, button: 0 }));
        fireEvent(modal.el, new window.MouseEvent('click', { bubbles: true, button: 0 }));
        assert.equal(modal.isOpen(), true);

        // Escape closes modal and aborts benchmark + export fetches
        fireEvent(document, new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        assert.equal(modal.isOpen(), false);
        assert.equal(modal.el.getAttribute('aria-hidden'), 'true');
        assert.equal(signals.bench.aborted, true, 'close() must abort in-flight benchmark fetch');
        assert.equal(signals.export.aborted, true, 'close() must abort in-flight export fetch');

        // Late benchmark and export resolutions must NOT mutate state or toast
        benchDeferred.resolve(makeJsonResponse(makeChemBenchmarks()));
        exportDeferred.resolve(
          makeJsonResponse({ preset_id: 'milky_way_disk', preset_label: 'MW', csv: 'a,b\n1,2\n' }),
        );
        await new Promise((r) => setTimeout(r, 15));
        assert.equal((modal as unknown as { benchmarks: unknown }).benchmarks, null);
        assert.deepEqual(notices, []);

        // Destroy marks disposed and blocks reopening
        modal.destroy();
        modal.open();
        assert.equal(modal.isOpen(), false);
      } finally {
        modal.destroy();
        globalThis.fetch = prevFetch;
      }
    });
  });

  it('clamps sliders, guards malformed/stale responses, escapes labels, and renders all tabs safely with NaN telemetry', async () => {
    await withDom(async ({ window, document }) => {
      const prevFetch = globalThis.fetch;
      const evolvedBodies: Array<Record<string, unknown>> = [];

      globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/api/chem/benchmarks')) {
          return makeJsonResponse(makeChemBenchmarks());
        }
        if (url.includes('/api/chem/evolve') && typeof init?.body === 'string') {
          evolvedBodies.push(JSON.parse(init.body) as Record<string, unknown>);
        }
        return makeJsonResponse(makeChemEvoPayload());
      }) as typeof fetch;

      const modal = new ChemEvoModal();
      document.body.appendChild(modal.el);
      try {
        modal.open();
        await new Promise((r) => setTimeout(r, 20));

        // Verify XSS-safe KPI & stacked budget metadata rendering
        const budgetMeta = modal.el.querySelector<HTMLElement>('[data-slot="ce-budget-meta"]');
        assert.ok(budgetMeta && !budgetMeta.querySelector('img'), 'budgetMeta must escape source_label');
        assert.ok(!modal.el.querySelector('[data-slot="ce-kpi-strip"] img'));

        // Out-of-bounds stacked fraction clamped cleanly to 100.0%
        const legendText = modal.el.querySelector('[data-slot="ce-budget-stacked"]')?.textContent ?? '';
        assert.ok(legendText.includes('Ejected IGM (100.0%)'));
        assert.ok(!legendText.includes('NaN'));

        // Slider clamping for out-of-range and empty values
        const sfe = modal.el.querySelector<HTMLInputElement>('[data-slot="ce-sfe-slider"]');
        const eta = modal.el.querySelector<HTMLInputElement>('[data-slot="ce-eta-slider"]');
        const tau = modal.el.querySelector<HTMLInputElement>('[data-slot="ce-tau-slider"]');
        assert.ok(sfe && eta && tau);

        sfe.value = '99';
        fireEvent(sfe, new window.Event('input', { bubbles: true }));
        assert.equal(sfe.value, '4');

        eta.value = '-5';
        fireEvent(eta, new window.Event('input', { bubbles: true }));
        assert.equal(eta.value, '0');

        tau.value = '';
        fireEvent(tau, new window.Event('input', { bubbles: true }));
        const tauAfterEmpty = Number(tau.value);
        assert.ok(Number.isFinite(tauAfterEmpty) && tauAfterEmpty >= 30 && tauAfterEmpty <= 250);

        // Exercise NaN fallback path directly (native <input type="range"> sanitizes '' to midpoint before input fires)
        let customTau = 'NaN';
        Object.defineProperty(tau, 'value', {
          configurable: true,
          get: () => customTau,
          set: (next: string) => {
            customTau = String(next);
          },
        });
        fireEvent(tau, new window.Event('input', { bubbles: true }));
        assert.equal(customTau, String(tauAfterEmpty));
        delete (tau as { value?: string }).value;
        tau.value = '80';
        fireEvent(tau, new window.Event('input', { bubbles: true }));
        assert.equal(tau.value, '80');

        // Wait for debounced fetch and verify finite payload values
        await new Promise((r) => setTimeout(r, 130));
        const latest = evolvedBodies[evolvedBodies.length - 1];
        assert.equal(latest.sfe_gyr_inv, 4);
        assert.equal(latest.eta_m, 0);
        assert.equal(latest.tau_ia_myr, 80);

        // Unknown preset value reverts safely
        const presetSelect = modal.el.querySelector<HTMLSelectElement>('[data-slot="ce-preset"]');
        assert.ok(presetSelect);
        presetSelect.value = 'invalid_preset';
        fireEvent(presetSelect, new window.Event('change', { bubbles: true }));
        assert.equal(presetSelect.value, 'milky_way_disk');

        // Switch through all 4 tabs and hover canvases with NaN steps present
        for (const tab of ['alpha_fe', 'no_co', 'metal_budget', 'yield_channels'] as const) {
          modal.setActiveTab(tab);
          const pane = modal.el.querySelector<HTMLElement>(`#ce-pane-${tab}`);
          assert.equal(pane?.getAttribute('aria-hidden'), 'false');
          await new Promise((r) => setTimeout(r, 15));
        }

        const alphaCanvas = modal.el.querySelector<HTMLCanvasElement>('[data-slot="ce-alpha-canvas"]');
        const yieldCanvas = modal.el.querySelector<HTMLCanvasElement>('[data-slot="ce-yield-canvas"]');
        fireEvent(alphaCanvas, new window.MouseEvent('mousemove', { clientX: 120, clientY: 120 }));
        fireEvent(alphaCanvas, new window.MouseEvent('mouseleave'));
        fireEvent(yieldCanvas, new window.MouseEvent('mousemove', { clientX: 120, clientY: 120 }));
        fireEvent(yieldCanvas, new window.MouseEvent('mouseleave'));

        // Malformed evolve response sets safe status and clears aria-busy
        globalThis.fetch = (async () => makeJsonResponse({ oops: true })) as typeof fetch;
        await (modal as unknown as { fetchEvolution: () => Promise<void> }).fetchEvolution();
        assert.equal(modal.el.querySelector('[data-slot="ce-status"]')?.textContent, 'Backend offline');
        // A refused request shows the reason the server gives
        const noStars = { error: 'The open snapshot has too few star particles for this.', code: 'no_stars' };
        globalThis.fetch = (async () =>
          new Response(JSON.stringify(noStars), { status: 422, headers: { 'Content-Type': 'application/json' } })) as typeof fetch;
        await (modal as unknown as { fetchEvolution: () => Promise<void> }).fetchEvolution();
        assert.equal(modal.el.querySelector('[data-slot="ce-status"]')?.textContent, noStars.error);
        assert.equal(modal.el.querySelector('[data-slot="ce-kpi-strip"]')?.getAttribute('aria-busy'), 'false');

        // Non-finite t_max_gyr renders all tracks safely with finite yield plot bounds
        const nanTmaxPayload = makeChemEvoPayload();
        nanTmaxPayload.params.t_max_gyr = Number.NaN;
        globalThis.fetch = (async () => makeJsonResponse(nanTmaxPayload)) as typeof fetch;
        await (modal as unknown as { fetchEvolution: () => Promise<void> }).fetchEvolution();
        for (const tab of ['alpha_fe', 'no_co', 'yield_channels'] as const) {
          modal.setActiveTab(tab);
          await new Promise((r) => setTimeout(r, 10));
        }
        const yieldBox = (modal as unknown as { yieldPlotBox: { xMax: number } | null }).yieldPlotBox;
        assert.ok(yieldBox && Number.isFinite(yieldBox.xMax) && yieldBox.xMax > 0);

        // Closing mid-request resets aria-busy on KPI strip
        const pendingEvolve = deferred<Response>();
        globalThis.fetch = (async () => pendingEvolve.promise) as typeof fetch;
        void (modal as unknown as { fetchEvolution: () => Promise<void> }).fetchEvolution();
        assert.equal(modal.el.querySelector('[data-slot="ce-kpi-strip"]')?.getAttribute('aria-busy'), 'true');
        modal.close({ silent: true });
        assert.equal(modal.el.querySelector('[data-slot="ce-kpi-strip"]')?.getAttribute('aria-busy'), 'false');
      } finally {
        modal.destroy();
        globalThis.fetch = prevFetch;
      }
    });
  });
});
