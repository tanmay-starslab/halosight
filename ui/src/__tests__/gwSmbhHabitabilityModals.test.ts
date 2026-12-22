import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { GwSmbhModal, type GwSmbhTabId } from '../components/GwSmbhModal';
import {
  HabitabilityEbmModal,
  type HabitabilityTabId,
} from '../components/HabitabilityEbmModal';
import { withDom } from '../test/domHarness';

const OPEN_SCRIPT = String.fromCharCode(60) + 'script>';
const CLOSE_SCRIPT = String.fromCharCode(60) + '/script>';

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

function makeGwAnalysisPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    preset_id: 'lisa_golden',
    preset_label: 'LISA Golden',
    m1_msun: 1e6,
    m2_msun: 1e6,
    m_tot_msun: 2e6,
    mass_ratio_q: 1.0,
    eta: 0.25,
    chirp_mass_msun: 8.7e5,
    chirp_mass_z_msun: 1.74e6,
    redshift: 1.0,
    luminosity_distance_mpc: 6790,
    comoving_distance_mpc: 3395,
    lookback_time_gyr: 7.9,
    eccentricity: 0.05,
    spin_a1: 0.7,
    spin_a2: 0.595,
    spin_tilt_deg: 22,
    host_sigma_kms: 120,
    host_log10_mstar: 10.2,
    host_f_gas: 0.22,
    f_isco_hz: 1.1e-3,
    f_merg_hz: 2.0e-3,
    f_ring_hz: 5.5e-3,
    f_cut_hz: 8.2e-3,
    f_lisa_4yr_start_hz: 4.5e-4,
    peak_h_c: 1.2e-17,
    snr_lisa: 420.5,
    snr_lvk: 0.0,
    pta_cw_strain_ratio: 0.04,
    pta_cw_freq_hz: 1e-8,
    primary_detector: 'LISA',
    sgwb_a_yr: 2.4e-15,
    hardening: {
      r_infl_pc: 2.5,
      a_hard_pc: 0.3,
      a_gw_pc: 0.005,
      r_isco_pc: 1e-6,
      t_df_gyr: 0.12,
      t_lc_gyr: 0.45,
      t_gas_gyr: 0.08,
      t_gw_at_agw_gyr: 0.04,
      t_gw_circular_ref_yr: 5e6,
      t_gw_eccentric_ref_yr: 4.1e6,
      eccentric_speedup_factor: 1.22,
      t_total_gyr: 0.69,
      merges_within_hubble: true,
      final_parsec_status: 'Merges < tH',
      bottleneck_regime: 'Stellar Loss-Cone',
    },
    recoil: {
      v_mass_kms: 0,
      v_spin_plane_kms: 180,
      v_superkick_kms: 420,
      v_kick_kms: 310,
      v_kick_wet_aligned_kms: 140,
      v_kick_max_superkick_kms: 2100,
      v_esc_kms: 620,
      kick_to_esc_ratio: 0.5,
      recoil_outcome: 'Bound Oscillation',
      max_offset_kpc: 0.4,
      cgm_shock_mach: 2.1,
      eddington_lum_erg_s: 2.5e44,
      flare_peak_xray_erg_s: 1.8e43,
      flare_delay_days: 14.5,
      radio_afterglow_erg_s: 4.2e39,
      radiated_energy_frac: 0.055,
      final_spin_af: 0.69,
    },
    strain_curve: [
      { freq_hz: 1e-8, h_c_binary: 1e-19, h_n_lisa: null, h_n_pta: 5e-15, h_n_lvk: null, h_c_sgwb: 2e-15 },
      { freq_hz: 5e-4, h_c_binary: 2e-18, h_n_lisa: 1e-20, h_n_pta: null, h_n_lvk: null, h_c_sgwb: 1e-18 },
      { freq_hz: 5e-3, h_c_binary: 1e-17, h_n_lisa: 3e-21, h_n_pta: null, h_n_lvk: null, h_c_sgwb: null },
      { freq_hz: 50, h_c_binary: 0, h_n_lisa: null, h_n_pta: null, h_n_lvk: 1e-22, h_c_sgwb: null },
    ],
    hardening_track: [
      { time_gyr: 0.001, separation_pc: 10, freq_gw_hz: 1e-12, regime: 'Dynamical Friction', t_df_gyr: 0.1, t_lc_gyr: 1.0, t_gas_gyr: 0.2, t_gw_gyr: 1e6 },
      { time_gyr: 0.2, separation_pc: 0.3, freq_gw_hz: 1e-9, regime: 'Stellar Loss-Cone', t_df_gyr: 0.3, t_lc_gyr: 0.4, t_gas_gyr: 0.08, t_gw_gyr: 1e2 },
      { time_gyr: 0.5, separation_pc: 0.005, freq_gw_hz: 1e-6, regime: 'Gas Disk', t_df_gyr: 2.0, t_lc_gyr: 0.8, t_gas_gyr: 0.05, t_gw_gyr: 0.04 },
      { time_gyr: 0.69, separation_pc: 1e-5, freq_gw_hz: 1e-3, regime: 'GW Inspiral', t_df_gyr: 10.0, t_lc_gyr: 5.0, t_gas_gyr: 0.1, t_gw_gyr: 1e-4 },
    ],
    em_lightcurve: [
      { time_yr: 0.01, log10_l_xray_erg_s: 42.1, log10_l_uv_erg_s: 42.6, log10_l_radio_erg_s: 38.4 },
      { time_yr: 0.2, log10_l_xray_erg_s: 43.2, log10_l_uv_erg_s: 43.0, log10_l_radio_erg_s: 39.6 },
      { time_yr: 2.0, log10_l_xray_erg_s: 42.5, log10_l_uv_erg_s: 42.4, log10_l_radio_erg_s: 39.2 },
    ],
    elapsed_ms: 4.2,
    ...overrides,
  };
}

function makeGwBenchmarksPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    presets: [],
    pta_sgwb_benchmarks: [
      {
        survey: 'ng15',
        label: 'NANOGrav 15-yr',
        a_yr_1e15: 2.4,
        a_yr_err_lo_1e15: 0.6,
        a_yr_err_hi_1e15: 0.7,
        gamma_spectral: 4.33,
        bayes_evidence_sigma: 4.0,
        reference: 'Agazie et al. (2023)',
      },
    ],
    nanograv15_free_spectrum: [
      { freq_nhz: 2.0, h_c_median: 1.5e-14, h_c_lo: 1.0e-14, h_c_hi: 2.2e-14 },
      { freq_nhz: 10.0, h_c_median: 5.0e-15, h_c_lo: 3.1e-15, h_c_hi: 7.4e-15 },
    ],
    lisa_horizon_map: {
      log10_mtot_grid: [4, 6, 8],
      redshift_grid: [0.1, 1.0, 10.0],
      snr_grid: [5, 120, 4, 8, 420, 12, 2, 60, 18],
    },
    ...overrides,
  };
}

function makeHabAnalysisPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    preset_id: 'earth_modern',
    preset_name: 'Earth',
    spectral_type: 'G2V',
    t_eff_k: 5778,
    l_star_lsun: 1.0,
    m_star_msun: 1.0,
    semi_major_axis_au: 1.0,
    orbital_period_days: 365.25,
    eccentricity: 0.0167,
    obliquity_deg: 23.44,
    planet_mass_mearth: 1.0,
    planet_radius_rearth: 1.0,
    pco2_bar: 0.0004,
    diffusion_w_m2_k: 0.44,
    tidal_q: 100,
    start_state: 'warm',
    s_circ_earth: 1.0,
    s_eff_earth: 1.0,
    t_eq_k: 255.0,
    hz_boundaries: {
      t_eff_k: 5778,
      l_star_lsun: 1.0,
      s_recent_venus: 1.77,
      s_runaway_gh: 1.11,
      s_moist_gh: 1.01,
      s_max_gh: 0.36,
      s_early_mars: 0.32,
      d_recent_venus_au: 0.75,
      d_runaway_gh_au: 0.95,
      d_moist_gh_au: 0.99,
      d_max_gh_au: 1.67,
      d_early_mars_au: 1.77,
    },
    hz_status: 'Conservative HZ',
    hz_in_conservative: true,
    hz_in_optimistic: true,
    albedo_ocean_eff: 0.29,
    albedo_ice_eff: 0.62,
    olr_a_eff_w_m2: 203.3,
    co2_forcing_w_m2: 0.0,
    t_global_active_k: 288.4,
    t_global_warm_k: 288.4,
    t_global_cold_k: 234.1,
    t_equator_k: 302.5,
    t_pole_k: 249.8,
    bond_albedo_active: 0.31,
    f_hab_active: 0.82,
    f_hab_warm: 0.82,
    f_hab_cold: 0.0,
    ice_lat_active_deg: 68.0,
    ice_lat_warm_deg: 68.0,
    climate_state: 'Temperate',
    is_bistable: true,
    s_freeze_earth: 0.88,
    s_melt_earth: 1.24,
    hysteresis_width_s: 0.36,
    tau_lock_gyr: 12.5,
    tau_lock_myr: 12500,
    is_tidally_locked: false,
    tidal_regime: 'Free Rotator',
    esi: {
      esi_total: 1.0,
      esi_interior: 1.0,
      esi_surface: 1.0,
      bulk_density_earth: 1.0,
      escape_velocity_earth: 1.0,
      surface_gravity_g: 1.0,
    },
    habitability_verdict: 'Earth-like',
    latitude_bands: [
      { lat_deg: -60, sin_lat: -0.866, weight: 0.3, insolation_w_m2: 170, t_warm_k: 262, t_cold_k: 218, t_active_k: 262, albedo_active: 0.58, absorbed_w_m2: 110, olr_w_m2: 175, meridional_div_w_m2: 65, is_habitable: false, is_ice_covered: true },
      { lat_deg: 0, sin_lat: 0, weight: 0.4, insolation_w_m2: 410, t_warm_k: 302, t_cold_k: 246, t_active_k: 302, albedo_active: 0.28, absorbed_w_m2: 295, olr_w_m2: 245, meridional_div_w_m2: -50, is_habitable: true, is_ice_covered: false },
      { lat_deg: 60, sin_lat: 0.866, weight: 0.3, insolation_w_m2: 170, t_warm_k: 262, t_cold_k: 218, t_active_k: 262, albedo_active: 0.58, absorbed_w_m2: 110, olr_w_m2: 175, meridional_div_w_m2: 65, is_habitable: false, is_ice_covered: true },
    ],
    hysteresis_curve: [
      { s_earth: 0.7, t_warm_k: 225, t_cold_k: 218, f_hab_warm: 0.0, f_hab_cold: 0.0, ice_lat_warm_deg: 0, ice_lat_cold_deg: 0 },
      { s_earth: 1.0, t_warm_k: 288, t_cold_k: 234, f_hab_warm: 0.82, f_hab_cold: 0.0, ice_lat_warm_deg: 68, ice_lat_cold_deg: 0 },
      { s_earth: 1.3, t_warm_k: 318, t_cold_k: 318, f_hab_warm: 1.0, f_hab_cold: 1.0, ice_lat_warm_deg: 90, ice_lat_cold_deg: 90 },
    ],
    seasonal_heatmap: {
      n_lat: 2,
      n_season: 2,
      lat_deg: [-45, 45],
      season_phase: [0, 0.5],
      temp_k: [265, 280, 282, 260],
      t_min_k: 260,
      t_max_k: 282,
      seasonal_swing_k: 22,
    },
    hz_curves: [
      { t_eff_k: 2600, s_recent_venus: 1.4, s_runaway_gh: 0.9, s_moist_gh: 0.8, s_max_gh: 0.25, s_early_mars: 0.22 },
      { t_eff_k: 5778, s_recent_venus: 1.77, s_runaway_gh: 1.11, s_moist_gh: 1.01, s_max_gh: 0.36, s_early_mars: 0.32 },
    ],
    reference_planets: [
      { id: 'earth_modern', name: 'Earth', category: 'Solar System', t_eff_k: 5778, s_earth: 1.0, semi_major_axis_au: 1.0, m_star_msun: 1.0, tau_lock_gyr: 12.5, esi: 1.0 },
    ],
    tidal_curves: [
      { m_star_msun: 0.1, t_eff_k: 2800, l_star_lsun: 0.001, d_inner_au: 0.03, d_mid_au: 0.04, d_outer_au: 0.06, tau_inner_gyr: 1e-4, tau_mid_gyr: 5e-4, tau_outer_gyr: 2e-3 },
      { m_star_msun: 1.0, t_eff_k: 5778, l_star_lsun: 1.0, d_inner_au: 0.95, d_mid_au: 1.2, d_outer_au: 1.67, tau_inner_gyr: 8.0, tau_mid_gyr: 45.0, tau_outer_gyr: 180.0 },
    ],
    benchmark_scorecard: [
      {
        preset_id: 'earth_modern',
        name: 'Earth',
        spectral_type: 'G2V',
        t_eff_k: 5778,
        semi_major_axis_au: 1.0,
        s_earth: 1.0,
        pco2_bar: 0.0004,
        hz_status: 'Conservative HZ',
        t_global_k: 288.4,
        f_hab: 0.82,
        ice_lat_deg: 68,
        tau_lock_gyr: 12.5,
        is_tidally_locked: false,
        esi: 1.0,
        habitability_verdict: 'Earth-like',
        reference: 'Kopparapu+13',
      },
      {
        preset_id: 'trappist1e',
        name: 'TRAPPIST-1e',
        spectral_type: 'M8V',
        t_eff_k: 2566,
        semi_major_axis_au: 0.02925,
        s_earth: 0.66,
        pco2_bar: 1.0,
        hz_status: 'Conservative HZ',
        t_global_k: 278.0,
        f_hab: 0.64,
        ice_lat_deg: 55,
        tau_lock_gyr: 0.0004,
        is_tidally_locked: true,
        esi: 0.95,
        habitability_verdict: 'Temperate M-dwarf',
        reference: 'Turbet+18',
      },
    ],
    elapsed_ms: 6.1,
    ...overrides,
  };
}

function makeHabBenchmarksPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    presets: [],
    reference_planets: [],
    hz_curves: [],
    tidal_curves: [],
    bibtex_refs: [
      { key: 'Kopparapu+13', citation: 'ApJ 765, 131', bibtex: '@article{kopparapu13}' },
    ],
    ...overrides,
  };
}

function giveCanvasesSize(root: HTMLElement): void {
  root.querySelectorAll('canvas').forEach((canvas) => {
    canvas.getBoundingClientRect = () =>
      ({
        width: 480,
        height: 280,
        top: 0,
        left: 0,
        right: 480,
        bottom: 280,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      }) as DOMRect;
  });
}

async function flushMicrotasks(ticks = 6): Promise<void> {
  for (let i = 0; i < ticks; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

describe('GwSmbhModal hardening (lifecycle, ARIA, bounds, XSS, non-finite)', () => {
  it('exposes ARIA tabpanel linkage, closes on Escape, and ignores IME composing Escape', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      globalThis.fetch = (async (input: unknown) => {
        const url = String(input);
        if (url.includes('/api/gw/benchmarks')) return makeJsonResponse(makeGwBenchmarksPayload());
        return makeJsonResponse(makeGwAnalysisPayload());
      }) as typeof fetch;

      const modal = new GwSmbhModal();
      try {
        document.body.appendChild(modal.el);
        giveCanvasesSize(modal.el);

        const dialog = modal.el.querySelector('[role="dialog"]');
        assert.ok(dialog, 'dialog role required');
        assert.equal(dialog.getAttribute('aria-modal'), 'true');
        assert.equal(dialog.getAttribute('tabindex'), '-1');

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

        modal.open('strain');
        await flushMicrotasks();
        assert.equal(modal.isOpen(), true);
        assert.equal(modal.el.getAttribute('aria-hidden'), 'false');

        // IME composing Escape must not close modal
        document.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true, isComposing: true }),
        );
        assert.equal(modal.isOpen(), true);

        // Normal Escape closes modal
        document.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
        );
        assert.equal(modal.isOpen(), false);
        assert.equal(modal.el.getAttribute('aria-hidden'), 'true');
      } finally {
        modal.dispose();
        globalThis.fetch = origFetch;
      }
    });
  });

  it('clamps out-of-bounds/NaN slider inputs and ignores prototype preset keys', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      const payloads: Array<Record<string, unknown>> = [];
      globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/api/gw/benchmarks')) return makeJsonResponse(makeGwBenchmarksPayload());
        if (typeof init?.body === 'string') {
          payloads.push(JSON.parse(init.body) as Record<string, unknown>);
        }
        return makeJsonResponse(makeGwAnalysisPayload());
      }) as typeof fetch;

      const modal = new GwSmbhModal();
      try {
        document.body.appendChild(modal.el);
        giveCanvasesSize(modal.el);
        modal.open();
        await flushMicrotasks();
        assert.equal(payloads.length, 1);

        // Prototype key must be ignored
        const presetSel = modal.el.querySelector<HTMLSelectElement>('[data-slot="preset-select"]')!;
        const opt = document.createElement('option');
        opt.value = 'toString';
        opt.textContent = 'bad';
        presetSel.appendChild(opt);
        presetSel.value = 'toString';
        presetSel.dispatchEvent(new Event('change', { bubbles: true }));
        await flushMicrotasks();
        assert.equal(payloads.length, 1, 'prototype preset key must not trigger analyze');

        // Mutate internal state to non-finite / out-of-bounds and force payload via slider
        const m = modal as unknown as Record<string, unknown>;
        m.logM1 = Number.POSITIVE_INFINITY;
        m.massRatioQ = -5;
        m.redshift = Number.NaN;
        m.spinA = 99;
        const e0Slider = modal.el.querySelector<HTMLInputElement>('[data-slider="e0"]')!;
        e0Slider.value = '0.9';
        e0Slider.dispatchEvent(new Event('input', { bubbles: true }));
        await new Promise((r) => setTimeout(r, 120));

        const last = payloads[payloads.length - 1];
        assert.equal(last.log10_m1_msun, 6.0);
        assert.equal(last.mass_ratio_q, 0.02);
        assert.equal(last.redshift, 1.0);
        assert.equal(last.spin_a1, 0.98);
        assert.equal(last.spin_a2, 0.98 * 0.85);
        assert.equal(last.eccentricity, 0.9);
      } finally {
        modal.dispose();
        globalThis.fetch = origFetch;
      }
    });
  });

  it('aborts in-flight analysis, benchmark, and export fetches on close/dispose and ignores stale responses', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      const notices: Array<[string, string | undefined]> = [];
      const analysisDef1 = deferred<Response>();
      const benchDef = deferred<Response>();
      const exportDef = deferred<Response>();
      const signals: Record<string, AbortSignal[]> = { analyze: [], benchmarks: [], export: [] };

      globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
        const url = String(input);
        const sig = init?.signal as AbortSignal;
        if (url.includes('/api/gw/benchmarks')) {
          signals.benchmarks.push(sig);
          return benchDef.promise;
        }
        if (url.includes('/api/gw/export')) {
          signals.export.push(sig);
          return exportDef.promise;
        }
        signals.analyze.push(sig);
        return analysisDef1.promise;
      }) as typeof fetch;

      const modal = new GwSmbhModal({ onNotify: (msg, sub) => notices.push([msg, sub]) });
      try {
        document.body.appendChild(modal.el);
        giveCanvasesSize(modal.el);
        modal.open();
        // Trigger export mid-flight
        modal.el.querySelector<HTMLButtonElement>('[data-action="export-csv"]')?.click();
        await flushMicrotasks(2);

        assert.equal(signals.analyze.length, 1);
        assert.equal(signals.benchmarks.length, 1);
        assert.equal(signals.export.length, 1);

        modal.close({ silent: true });
        assert.equal(signals.analyze[0].aborted, true);
        assert.equal(signals.benchmarks[0].aborted, true);
        assert.equal(signals.export[0].aborted, true);

        // Late stale resolves must not update status or emit export-failed notice
        analysisDef1.resolve(makeJsonResponse(makeGwAnalysisPayload({ elapsed_ms: 99.9 })));
        benchDef.resolve(makeJsonResponse(makeGwBenchmarksPayload()));
        exportDef.reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
        await flushMicrotasks();

        const status = modal.el.querySelector('[data-slot="status"]')?.textContent ?? '';
        assert.notEqual(status, '99.9 ms');
        assert.equal(notices.length, 0);
      } finally {
        modal.dispose();
        globalThis.fetch = origFetch;
      }
    });
  });

  it('escapes untrusted strings and safely handles NaN/Inf/missing nested fields across all 4 tabs', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      const xssPayload = `${OPEN_SCRIPT}alert(1)${CLOSE_SCRIPT}`;
      const badAnalysis = makeGwAnalysisPayload({
        primary_detector: xssPayload,
        chirp_mass_msun: Number.NaN,
        chirp_mass_z_msun: Number.POSITIVE_INFINITY,
        f_isco_hz: Number.NaN,
        f_ring_hz: Number.NEGATIVE_INFINITY,
        snr_lisa: Number.NaN,
        snr_lvk: Number.POSITIVE_INFINITY,
        pta_cw_strain_ratio: Number.NaN,
        lookback_time_gyr: Number.NaN,
        elapsed_ms: Number.NaN,
        hardening: {
          r_infl_pc: Number.NaN,
          a_hard_pc: Number.NaN,
          a_gw_pc: Number.NaN,
          r_isco_pc: Number.NaN,
          t_df_gyr: Number.NaN,
          t_lc_gyr: Number.NaN,
          t_gas_gyr: Number.NaN,
          t_gw_at_agw_gyr: Number.NaN,
          t_gw_circular_ref_yr: Number.NaN,
          t_gw_eccentric_ref_yr: Number.NaN,
          eccentric_speedup_factor: Number.NaN,
          t_total_gyr: Number.NaN,
          merges_within_hubble: false,
          final_parsec_status: xssPayload,
          bottleneck_regime: 'Unknown',
        },
        recoil: {
          v_mass_kms: Number.NaN,
          v_spin_plane_kms: Number.POSITIVE_INFINITY,
          v_superkick_kms: Number.NaN,
          v_kick_kms: Number.NaN,
          v_kick_wet_aligned_kms: Number.NaN,
          v_kick_max_superkick_kms: Number.NaN,
          v_esc_kms: Number.NaN,
          kick_to_esc_ratio: Number.NaN,
          recoil_outcome: xssPayload,
          max_offset_kpc: Number.NaN,
          cgm_shock_mach: Number.NaN,
          eddington_lum_erg_s: Number.NaN,
          flare_peak_xray_erg_s: Number.NaN,
          flare_delay_days: Number.NaN,
          radio_afterglow_erg_s: Number.NaN,
          radiated_energy_frac: Number.NaN,
          final_spin_af: Number.NaN,
        },
        strain_curve: [{ freq_hz: Number.NaN, h_c_binary: Number.NaN, h_n_lisa: null, h_n_pta: null, h_n_lvk: null, h_c_sgwb: null }],
        hardening_track: [{ time_gyr: Number.NaN, separation_pc: -1, freq_gw_hz: 0, regime: 'GW Inspiral', t_df_gyr: Number.NaN, t_lc_gyr: 0, t_gas_gyr: -2, t_gw_gyr: Number.NaN }],
        em_lightcurve: [{ time_yr: Number.NaN, log10_l_xray_erg_s: Number.NaN, log10_l_uv_erg_s: Number.NaN, log10_l_radio_erg_s: Number.NaN }],
      });
      const badBench = makeGwBenchmarksPayload({
        pta_sgwb_benchmarks: [
          {
            survey: 'x',
            label: xssPayload,
            a_yr_1e15: Number.NaN,
            a_yr_err_lo_1e15: Number.NaN,
            a_yr_err_hi_1e15: Number.NaN,
            gamma_spectral: Number.NaN,
            bayes_evidence_sigma: Number.POSITIVE_INFINITY,
            reference: xssPayload,
          },
        ],
        nanograv15_free_spectrum: [
          { freq_nhz: Number.NaN, h_c_median: -1, h_c_lo: 0, h_c_hi: Number.NaN },
        ],
        lisa_horizon_map: {
          log10_mtot_grid: [4, 4],
          redshift_grid: [0, 1],
          snr_grid: [Number.NaN, Number.POSITIVE_INFINITY],
        },
      });

      globalThis.fetch = (async (input: unknown) => {
        const url = String(input);
        if (url.includes('/api/gw/benchmarks')) return makeJsonResponse(badBench);
        return makeJsonResponse(badAnalysis);
      }) as typeof fetch;

      const modal = new GwSmbhModal();
      try {
        document.body.appendChild(modal.el);
        giveCanvasesSize(modal.el);
        modal.open();
        await flushMicrotasks();

        for (const tab of ['strain', 'hardening', 'sgwb', 'recoil'] as GwSmbhTabId[]) {
          modal.el.querySelector<HTMLButtonElement>(`[data-tab="${tab}"]`)?.click();
          await flushMicrotasks(2);
        }

        assert.equal(modal.el.querySelectorAll('script').length, 0, 'must never inject script elements');
        assert.ok(!modal.el.innerHTML.includes(OPEN_SCRIPT), 'raw script tag must be escaped');
        const text = modal.el.textContent ?? '';
        assert.ok(!text.includes('NaN'), `rendered text must not leak NaN: ${text}`);
        assert.ok(!text.includes('Infinity'), `rendered text must not leak Infinity: ${text}`);
      } finally {
        modal.dispose();
        globalThis.fetch = origFetch;
      }
    });
  });

  it('sanitizes control characters and handles malformed export/benchmark errors gracefully', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      const notices: Array<[string, string | undefined]> = [];
      globalThis.fetch = (async (input: unknown) => {
        const url = String(input);
        if (url.includes('/api/gw/benchmarks')) {
          return makeJsonResponse({ error: 'down' }, false, 503);
        }
        if (url.includes('/api/gw/export')) {
          return makeJsonResponse({ filename: '', content: 123 });
        }
        return makeJsonResponse(makeGwAnalysisPayload({ elapsed_ms: 5.5 }));
      }) as typeof fetch;

      const modal = new GwSmbhModal({ onNotify: (msg, sub) => notices.push([msg, sub]) });
      try {
        document.body.appendChild(modal.el);
        giveCanvasesSize(modal.el);
        modal.open();
        await flushMicrotasks();

        // Successful analysis status must not be clobbered by benchmark failure
        assert.equal(modal.el.querySelector('[data-slot="status"]')?.textContent, '5.5 ms');
        assert.ok(notices.some(([m]) => m === 'GW Benchmarks Unavailable'));

        modal.el.querySelector<HTMLButtonElement>('[data-action="export-csv"]')?.click();
        await flushMicrotasks();
        assert.ok(notices.some(([m, s]) => m === 'Export Failed' && s === 'Invalid export payload'));
      } finally {
        modal.dispose();
        globalThis.fetch = origFetch;
      }
    });
  });
});

describe('HabitabilityEbmModal hardening (lifecycle, ARIA, bounds, XSS, non-finite)', () => {
  it('exposes ARIA tabpanel linkage, dialog tabindex, and closes safely on Escape', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      globalThis.fetch = (async (input: unknown) => {
        const url = String(input);
        if (url.includes('/api/habitability/benchmarks')) return makeJsonResponse(makeHabBenchmarksPayload());
        return makeJsonResponse(makeHabAnalysisPayload());
      }) as typeof fetch;

      const modal = new HabitabilityEbmModal();
      try {
        document.body.appendChild(modal.el);
        giveCanvasesSize(modal.el);

        const dialog = modal.el.querySelector('[role="dialog"]');
        assert.ok(dialog);
        assert.equal(dialog.getAttribute('aria-modal'), 'true');
        assert.equal(dialog.getAttribute('tabindex'), '-1');
        assert.ok(modal.el.querySelector('aside[aria-label]'));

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
        await flushMicrotasks();
        assert.equal(modal.isOpen(), true);

        // IME composing Escape must not close modal
        document.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true, isComposing: true }),
        );
        assert.equal(modal.isOpen(), true);

        document.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
        );
        assert.equal(modal.isOpen(), false);
        assert.equal(modal.el.getAttribute('aria-hidden'), 'true');
      } finally {
        modal.destroy();
        globalThis.fetch = origFetch;
      }
    });
  });

  it('clamps out-of-bounds/NaN inputs, validates presets/start-state, and supports benchmark row keyboard load', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      const payloads: Array<Record<string, unknown>> = [];
      globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/api/habitability/benchmarks')) return makeJsonResponse(makeHabBenchmarksPayload());
        if (typeof init?.body === 'string') {
          payloads.push(JSON.parse(init.body) as Record<string, unknown>);
        }
        return makeJsonResponse(makeHabAnalysisPayload());
      }) as typeof fetch;

      const modal = new HabitabilityEbmModal();
      try {
        document.body.appendChild(modal.el);
        giveCanvasesSize(modal.el);
        modal.open();
        await flushMicrotasks();
        assert.equal(payloads.length, 1);

        // Invalid prototype preset ignored
        const presetSel = modal.el.querySelector<HTMLSelectElement>('[data-slot="preset-select"]')!;
        const badOpt = document.createElement('option');
        badOpt.value = 'constructor';
        presetSel.appendChild(badOpt);
        presetSel.value = 'constructor';
        presetSel.dispatchEvent(new Event('change', { bubbles: true }));
        await flushMicrotasks();
        assert.equal(payloads.length, 1);

        // Invalid start-state ignored
        const startSel = modal.el.querySelector<HTMLSelectElement>('[data-slot="start-state"]')!;
        const badStart = document.createElement('option');
        badStart.value = 'melted';
        startSel.appendChild(badStart);
        startSel.value = 'melted';
        startSel.dispatchEvent(new Event('change', { bubbles: true }));
        await flushMicrotasks();
        assert.equal(payloads.length, 1);

        // Corrupted internal numeric fields are clamped inside buildRequestPayload
        const m = modal as unknown as Record<string, unknown>;
        m.tEffK = Number.NaN;
        m.logLStar = 99;
        m.logAxisAu = -99;
        m.eccentricity = 5;
        m.tidalQ = Number.NEGATIVE_INFINITY;
        const oblInp = modal.el.querySelector<HTMLInputElement>('input[data-param="obliquity"]')!;
        oblInp.value = '45';
        oblInp.dispatchEvent(new Event('input', { bubbles: true }));
        await new Promise((r) => setTimeout(r, 120));

        const clamped = payloads[payloads.length - 1];
        assert.equal(clamped.t_eff_k, 5778.0);
        assert.equal(clamped.l_star_lsun, Math.pow(10, 1.0));
        assert.equal(clamped.semi_major_axis_au, Math.pow(10, -1.7));
        assert.equal(clamped.eccentricity, 0.4);
        assert.equal(clamped.tidal_q, 100.0);
        assert.equal(clamped.obliquity_deg, 45);

        // Keyboard Enter on benchmark row loads TRAPPIST-1e preset
        const row = modal.el.querySelector<HTMLTableRowElement>('tr[data-load-preset="trappist1e"]');
        assert.ok(row);
        row.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
        await flushMicrotasks();
        assert.equal(payloads[payloads.length - 1].preset, 'trappist1e');
      } finally {
        modal.destroy();
        globalThis.fetch = origFetch;
      }
    });
  });

  it('aborts in-flight analysis, benchmark, and export fetches on close and ignores stale responses', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      const notices: Array<[string, string | undefined]> = [];
      const analysisDef = deferred<Response>();
      const benchDef = deferred<Response>();
      const exportDef = deferred<Response>();
      const signals: Record<string, AbortSignal[]> = { analyze: [], benchmarks: [], export: [] };

      globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
        const url = String(input);
        const sig = init?.signal as AbortSignal;
        if (url.includes('/api/habitability/benchmarks')) {
          signals.benchmarks.push(sig);
          return benchDef.promise;
        }
        if (url.includes('/api/habitability/export')) {
          signals.export.push(sig);
          return exportDef.promise;
        }
        signals.analyze.push(sig);
        return analysisDef.promise;
      }) as typeof fetch;

      const modal = new HabitabilityEbmModal({ onNotify: (msg, sub) => notices.push([msg, sub]) });
      try {
        document.body.appendChild(modal.el);
        giveCanvasesSize(modal.el);
        modal.open();
        // Duplicate open must not trigger another fetch
        modal.open();
        modal.el.querySelector<HTMLButtonElement>('[data-action="export-latex"]')?.click();
        await flushMicrotasks(2);

        assert.equal(signals.analyze.length, 1);
        assert.equal(signals.benchmarks.length, 1);
        assert.equal(signals.export.length, 1);

        modal.close({ silent: true });
        assert.equal(signals.analyze[0].aborted, true);
        assert.equal(signals.benchmarks[0].aborted, true);
        assert.equal(signals.export[0].aborted, true);

        analysisDef.resolve(makeJsonResponse(makeHabAnalysisPayload({ elapsed_ms: 88.8 })));
        benchDef.resolve(makeJsonResponse(makeHabBenchmarksPayload()));
        exportDef.reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
        await flushMicrotasks();

        const status = modal.el.querySelector('[data-slot="status"]')?.textContent ?? '';
        assert.ok(!status.includes('88.8 ms'));
        assert.equal(notices.length, 0);
      } finally {
        modal.destroy();
        globalThis.fetch = origFetch;
      }
    });
  });

  it('escapes XSS strings and renders NaN/Inf/degenerate arrays safely across all 4 tabs', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      const xssPayload = `${OPEN_SCRIPT}alert(1)${CLOSE_SCRIPT}`;
      const badAnalysis = makeHabAnalysisPayload({
        preset_name: xssPayload,
        hz_status: xssPayload,
        habitability_verdict: xssPayload,
        climate_state: xssPayload,
        t_global_active_k: Number.NaN,
        t_global_warm_k: Number.POSITIVE_INFINITY,
        t_global_cold_k: Number.NaN,
        t_eq_k: Number.NaN,
        t_equator_k: Number.NaN,
        t_pole_k: Number.NaN,
        f_hab_active: Number.NaN,
        ice_lat_active_deg: Number.NaN,
        s_eff_earth: Number.NaN,
        s_freeze_earth: Number.NaN,
        s_melt_earth: Number.NaN,
        bond_albedo_active: Number.NaN,
        co2_forcing_w_m2: Number.NaN,
        obliquity_deg: Number.NaN,
        orbital_period_days: Number.NaN,
        tau_lock_gyr: -1,
        elapsed_ms: Number.NaN,
        hz_boundaries: {
          t_eff_k: Number.NaN,
          l_star_lsun: Number.NaN,
          s_recent_venus: Number.NaN,
          s_runaway_gh: Number.NaN,
          s_moist_gh: Number.NaN,
          s_max_gh: Number.NaN,
          s_early_mars: Number.NaN,
          d_recent_venus_au: Number.NaN,
          d_runaway_gh_au: Number.NaN,
          d_moist_gh_au: Number.NaN,
          d_max_gh_au: Number.NaN,
          d_early_mars_au: Number.NaN,
        },
        esi: {
          esi_total: Number.NaN,
          esi_interior: Number.NaN,
          esi_surface: Number.NaN,
          bulk_density_earth: Number.NaN,
          escape_velocity_earth: Number.NaN,
          surface_gravity_g: Number.NaN,
        },
        latitude_bands: [{ lat_deg: 0, sin_lat: 0, weight: 1, insolation_w_m2: 100, t_warm_k: Number.NaN, t_cold_k: Number.NaN, t_active_k: Number.NaN, albedo_active: Number.NaN, absorbed_w_m2: Number.NaN, olr_w_m2: Number.NaN, meridional_div_w_m2: 0, is_habitable: false, is_ice_covered: false }],
        hysteresis_curve: [{ s_earth: 1.0, t_warm_k: Number.NaN, t_cold_k: Number.NaN, f_hab_warm: 0, f_hab_cold: 0, ice_lat_warm_deg: 0, ice_lat_cold_deg: 0 }],
        seasonal_heatmap: { n_lat: 0, n_season: 0, lat_deg: [], season_phase: [], temp_k: [], t_min_k: Number.NaN, t_max_k: Number.NaN, seasonal_swing_k: Number.NaN },
        hz_curves: [{ t_eff_k: 4000, s_recent_venus: -1, s_runaway_gh: Number.NaN, s_moist_gh: 0, s_max_gh: Number.NaN, s_early_mars: 0 }],
        reference_planets: [{ id: 'bad', name: xssPayload, category: 'Exoplanet', t_eff_k: Number.NaN, s_earth: -1, semi_major_axis_au: 1, m_star_msun: 0, tau_lock_gyr: -2, esi: Number.NaN }],
        tidal_curves: [{ m_star_msun: 0, t_eff_k: 3000, l_star_lsun: 0.01, d_inner_au: 0.1, d_mid_au: 0.1, d_outer_au: 0.1, tau_inner_gyr: -1, tau_mid_gyr: Number.NaN, tau_outer_gyr: 0 }],
        benchmark_scorecard: [
          {
            preset_id: 'earth_modern',
            name: xssPayload,
            spectral_type: xssPayload,
            t_eff_k: Number.NaN,
            semi_major_axis_au: Number.NaN,
            s_earth: Number.NaN,
            pco2_bar: -0.5,
            hz_status: xssPayload,
            t_global_k: Number.NaN,
            f_hab: Number.NaN,
            ice_lat_deg: Number.NaN,
            tau_lock_gyr: Number.POSITIVE_INFINITY,
            is_tidally_locked: false,
            esi: Number.NaN,
            habitability_verdict: xssPayload,
            reference: xssPayload,
          },
        ],
      });
      const badBench = makeHabBenchmarksPayload({
        bibtex_refs: [{ key: xssPayload, citation: xssPayload, bibtex: '' }],
      });

      globalThis.fetch = (async (input: unknown) => {
        const url = String(input);
        if (url.includes('/api/habitability/benchmarks')) return makeJsonResponse(badBench);
        return makeJsonResponse(badAnalysis);
      }) as typeof fetch;

      const modal = new HabitabilityEbmModal();
      try {
        document.body.appendChild(modal.el);
        giveCanvasesSize(modal.el);
        modal.open();
        await flushMicrotasks();

        for (const tab of ['hz', 'snowball', 'seasonal', 'benchmarks'] as HabitabilityTabId[]) {
          modal.el.querySelector<HTMLButtonElement>(`[data-tab="${tab}"]`)?.click();
          await flushMicrotasks(2);
        }

        assert.equal(modal.el.querySelectorAll('script').length, 0);
        assert.ok(!modal.el.innerHTML.includes(OPEN_SCRIPT));
        const text = modal.el.textContent ?? '';
        assert.ok(!text.includes('NaN'), `rendered text must not leak NaN: ${text}`);
        assert.ok(!text.includes('Infinity'), `rendered text must not leak Infinity: ${text}`);
      } finally {
        modal.destroy();
        globalThis.fetch = origFetch;
      }
    });
  });

  it('validates export payloads and strips control chars from error messages', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      const notices: Array<[string, string | undefined]> = [];
      globalThis.fetch = (async (input: unknown) => {
        const url = String(input);
        if (url.includes('/api/habitability/benchmarks')) return makeJsonResponse(makeHabBenchmarksPayload());
        if (url.includes('/api/habitability/export')) return makeJsonResponse({ filename: 'out.csv', content: null });
        throw new Error(`boom\u0007\u001bmsg`);
      }) as typeof fetch;

      const modal = new HabitabilityEbmModal({ onNotify: (msg, sub) => notices.push([msg, sub]) });
      try {
        document.body.appendChild(modal.el);
        giveCanvasesSize(modal.el);
        modal.open();
        await flushMicrotasks();

        assert.equal(modal.el.querySelector('[data-slot="status"]')?.textContent, 'Error');
        assert.ok(notices.some(([m, s]) => m === 'Habitability EBM analysis failed' && s === 'boommsg'));

        modal.el.querySelector<HTMLButtonElement>('[data-action="export-bibtex"]')?.click();
        await flushMicrotasks();
        assert.ok(notices.some(([m, s]) => m === 'Export failed' && s === 'Invalid export payload'));
      } finally {
        modal.destroy();
        globalThis.fetch = origFetch;
      }
    });
  });
});
