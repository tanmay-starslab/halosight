// Uses HaloSight's zero-dependency node:test runner (ui/scripts/run-tests.mjs; no vitest/oxlint in ui/package.json).
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { StellarEvoModal } from '../components/StellarEvoModal';
import { StellarWindModal } from '../components/StellarWindModal';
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

function flushAsync(ms = 20): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function makeScriptPayload(tag = 'script'): string {
  const lt = String.fromCharCode(60);
  return `${lt}${tag}>window.__xss=1${lt}/${tag}>`;
}

function makeJsonResponse(body: unknown, ok = true, status = 200): Response {
  return {
    ok,
    status,
    json: async () => body,
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
  } as unknown as Response;
}

function makeStellarEvoFixture(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const star = {
    initial_mass_msun: 1.36,
    current_mass_msun: 1.34,
    age_gyr: 4.0,
    phase: 'red_clump',
    phase_label: 'Red Clump',
    log10_teff: 3.68,
    teff_k: 4786,
    log10_lum: 1.65,
    lum_lsun: 44.7,
    radius_rsun: 9.75,
    log_g: 2.59,
    m_bol: 0.62,
    bc_g: -0.1,
    m_g_intrinsic: 0.52,
    bp_rp_intrinsic: 1.15,
    m_g_obs: 0.63,
    bp_rp_obs: 1.2,
    m_g_binary: 0.63,
    delta_nu_uhz: 4.12,
    nu_max_uhz: 34.5,
    delta_pi1_s: 295.0,
    has_mixed_modes: true,
  };
  const msStar = {
    ...star,
    phase: 'main_sequence',
    phase_label: 'Main Sequence',
    log10_teff: 3.76,
    teff_k: 5772,
    log10_lum: 0.0,
    lum_lsun: 1.0,
    radius_rsun: 1.0,
    m_g_obs: 4.78,
    bp_rp_obs: 0.87,
    m_g_binary: 4.03,
    has_mixed_modes: false,
  };
  const turnoffStar = {
    ...msStar,
    phase: 'turnoff',
    phase_label: 'Turnoff',
    m_g_obs: 3.3,
    bp_rp_obs: 0.58,
    m_g_binary: 2.55,
  };
  const rgbStar = {
    ...star,
    phase: 'rgb',
    phase_label: 'RGB',
    delta_pi1_s: 72.0,
  };
  const wdStar = {
    ...star,
    phase: 'white_dwarf',
    phase_label: 'White Dwarf',
    log10_teff: 4.2,
    log10_lum: -2.8,
    m_g_obs: 11.8,
    bp_rp_obs: -0.1,
  };
  const track = {
    initial_mass_msun: 1.36,
    feh: 0.0,
    tau_ms_gyr: 3.5,
    total_lifetime_gyr: 4.2,
    final_remnant: 'WD',
    zams_teff_k: 6400,
    zams_lum_lsun: 3.2,
    zams_radius_rsun: 1.35,
    points: [msStar, turnoffStar, rgbStar, star, wdStar],
  };
  return {
    preset_id: 'm67',
    preset_name: 'M67',
    cluster_type: 'Open Cluster',
    age_gyr: 4.0,
    feh: 0.0,
    z_metal: 0.0142,
    ebv: 0.04,
    a_g_mag: 0.11,
    e_bp_rp_mag: 0.054,
    binary_fraction: 0.25,
    target_mass_msun: 1.36,
    turnoff_mass_msun: 1.31,
    turnoff_teff_k: 6250,
    turnoff_m_g_obs: 3.3,
    turnoff_bp_rp_obs: 0.58,
    rgb_tip_log_lum: 3.38,
    rgb_tip_teff_k: 3650,
    red_clump_m_g_obs: 0.63,
    red_clump_bp_rp_obs: 1.2,
    wd_brightest_m_g_obs: 11.8,
    cmd_rms_mag: 0.042,
    solar_check_teff_k: 5772,
    solar_check_lum_lsun: 1.0,
    solar_check_radius_rsun: 1.0,
    solar_check_delta_nu_uhz: 135.1,
    solar_check_nu_max_uhz: 3090.0,
    isochrone: [msStar, turnoffStar, rgbStar, star, wdStar],
    gaia_members: [
      { bp_rp_obs: 0.87, m_g_obs: 4.78, population: 'MS' },
      { bp_rp_obs: 1.2, m_g_obs: 0.63, population: 'RC' },
      { bp_rp_obs: 0.5, m_g_obs: 2.9, population: 'BSS' },
      { bp_rp_obs: -0.1, m_g_obs: 11.8, population: 'WD' },
      { bp_rp_obs: 0.87, m_g_obs: 4.03, population: 'Binary' },
    ],
    tracks: [track],
    target_track: track,
    mass_lifetime_curve: [
      { mass_msun: 0.5, tau_ms_gyr: 55, zams_teff_k: 3800, zams_lum_lsun: 0.04, zams_radius_rsun: 0.5 },
      { mass_msun: 1.0, tau_ms_gyr: 10, zams_teff_k: 5772, zams_lum_lsun: 1.0, zams_radius_rsun: 1.0 },
      { mass_msun: 5.0, tau_ms_gyr: 0.1, zams_teff_k: 17000, zams_lum_lsun: 550, zams_radius_rsun: 2.7 },
    ],
    asteroseismology: {
      target_mode: 'red_clump',
      target_mode_label: 'Red Clump',
      star,
      seismic_mass_msun: 1.34,
      seismic_radius_rsun: 9.75,
      acoustic_cutoff_uhz: 180.0,
      small_sep_d02_uhz: 0.55,
      envelope_fwhm_uhz: 14.0,
      evolution_class: 'He-Core Burning',
      psd: [
        { freq_uhz: 20, psd_total: 100, psd_background: 90, psd_modes: 10 },
        { freq_uhz: 30, psd_total: 250, psd_background: 80, psd_modes: 170 },
        { freq_uhz: 35, psd_total: 400, psd_background: 75, psd_modes: 325 },
        { freq_uhz: 45, psd_total: 150, psd_background: 60, psd_modes: 90 },
      ],
      mode_peaks: [
        { freq_uhz: 30.0, degree_l: 0, radial_order_n: 7, amplitude: 200 },
        { freq_uhz: 34.12, degree_l: 0, radial_order_n: 8, amplitude: 320 },
        { freq_uhz: 38.24, degree_l: 0, radial_order_n: 9, amplitude: 240 },
        { freq_uhz: 36.1, degree_l: 1, radial_order_n: 8, amplitude: 180 },
        { freq_uhz: 37.6, degree_l: 2, radial_order_n: 8, amplitude: 120 },
      ],
      rgb_locus: [
        [2.0, 58],
        [10.0, 82],
      ],
      rc_locus: [
        [3.5, 290],
        [4.5, 310],
      ],
    },
    cluster_comparison: [
      {
        preset_id: 'm67',
        name: 'M67',
        cluster_type: 'Open',
        age_gyr: 4.0,
        feh: 0.0,
        ebv: 0.04,
        distance_pc: 880,
        turnoff_mass_msun: 1.31,
        turnoff_m_g: 3.3,
        turnoff_bp_rp: 0.58,
        rgb_tip_log_lum: 3.38,
        rc_delta_nu_uhz: 4.12,
        rc_nu_max_uhz: 34.5,
        rc_delta_pi1_s: 295,
        rgb_delta_pi1_s: 72,
        cmd_rms_mag: 0.042,
      },
      {
        preset_id: 'pleiades',
        name: 'Pleiades',
        cluster_type: 'Open',
        age_gyr: 0.115,
        feh: 0.03,
        ebv: 0.045,
        distance_pc: 136,
        turnoff_mass_msun: 4.5,
        turnoff_m_g: -0.4,
        turnoff_bp_rp: -0.08,
        rgb_tip_log_lum: 3.8,
        rc_delta_nu_uhz: 3.8,
        rc_nu_max_uhz: 30,
        rc_delta_pi1_s: 280,
        rgb_delta_pi1_s: 68,
        cmd_rms_mag: 0.051,
      },
    ],
    elapsed_ms: 3.4,
    ...overrides,
  };
}

function makeStellarEvoBenchmarks(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    presets: [],
    seismic_giants: [
      { delta_nu_uhz: 4.1, delta_pi1_s: 298, nu_max_uhz: 35, mass_msun: 1.3, state: 'RC', source: 'B11' },
      { delta_nu_uhz: 5.5, delta_pi1_s: 74, nu_max_uhz: 55, mass_msun: 1.2, state: 'RGB', source: 'B11' },
      { delta_nu_uhz: 7.2, delta_pi1_s: 245, nu_max_uhz: 88, mass_msun: 2.1, state: '2RC', source: 'M14' },
    ],
    cluster_comparison: [],
    ...overrides,
  };
}

function makeStellarWindFixture(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    preset_id: 'subneptune_valley',
    preset_name: 'Kepler Sub-Neptune',
    spectral_type: 'G2V',
    description: 'Radius-valley progenitor',
    params: {
      m_star_msun: 1.0,
      r_star_rsun: 1.0,
      l_bol_lsun: 1.0,
      t_cor_mk: 1.2,
      n0_cm3: 1e8,
      b_star_gauss: 5.0,
      p_rot_days: 18.0,
      log10_lxuv_lbol_sat: -3.5,
      age_gyr: 5.0,
      a_orb_au: 0.08,
      m_planet_mearth: 4.5,
      r_core_rearth: 1.48,
      f_env_init: 0.03,
      b_planet_gauss: 0.35,
      eps_xuv: 0.15,
    },
    summary: {
      c_s_kms: 140,
      r_sonic_rstar: 4.9,
      r_sonic_au: 0.023,
      r_alfven_rstar: 11.2,
      r_alfven_au: 0.052,
      m_dot_star_msun_yr: 3e-14,
      m_dot_star_g_s: 1.9e12,
      p_orb_days: 8.2,
      v_orb_kms: 105,
      v_wind_orbit_kms: 380,
      v_rel_orbit_kms: 394,
      v_alfven_orbit_kms: 210,
      mach_sonic_orbit: 2.71,
      mach_alfven_orbit: 1.81,
      is_sub_alfvenic: false,
      n_wind_orbit_cm3: 1200,
      b_wind_orbit_nt: 45,
      b_wind_orbit_gauss: 4.5e-4,
      parker_angle_deg: 22.5,
      p_ram_orbit_dyn_cm2: 3e-6,
      p_ram_orbit_npa: 300,
      p_ram_ratio_earth: 150,
      p_mag_orbit_dyn_cm2: 8e-8,
      p_th_orbit_dyn_cm2: 5e-8,
      p_tot_orbit_dyn_cm2: 3.13e-6,
      plasma_beta_orbit: 0.62,
      r_mp_rp: 4.2,
      r_mp_rearth: 7.9,
      magnetosphere_regime: 'Compressed Super-Alfvenic',
      l_xuv_now_erg_s: 4e27,
      f_xuv_now_cgs: 220,
      f_xuv_ratio_earth: 156,
      r_hill_rearth: 32,
      k_tide: 0.78,
      m_dot_esc_now_g_s: 1.8e9,
      m_dot_esc_peak_g_s: 5.0e10,
      r_planet_init_rearth: 2.95,
      r_planet_final_rearth: 1.85,
      f_env_init: 0.03,
      f_env_final: 0.008,
      envelope_retained_pct: 27,
      valley_status: 'Inside Valley',
      max_parker_residual: 1.2e-12,
      habitability_score: 52,
    },
    radial_profile: [
      {
        r_rstar: 1.0,
        r_au: 0.00465,
        v_wind_kms: 15,
        v_alfven_kms: 1200,
        mach_sonic: 0.11,
        mach_alfven: 0.01,
        n_cm3: 1e8,
        b_tot_gauss: 5.0,
        b_r_gauss: 5.0,
        b_phi_gauss: 0.0,
        parker_angle_deg: 0.0,
        p_ram_dyn_cm2: 4e-5,
        p_mag_dyn_cm2: 1.0,
        p_th_dyn_cm2: 2e-2,
        parker_residual: 1e-13,
      },
      {
        r_rstar: 20.0,
        r_au: 0.093,
        v_wind_kms: 420,
        v_alfven_kms: 180,
        mach_sonic: 3.0,
        mach_alfven: 2.3,
        n_cm3: 900,
        b_tot_gauss: 4e-4,
        b_r_gauss: 3.5e-4,
        b_phi_gauss: 1.9e-4,
        parker_angle_deg: 28,
        p_ram_dyn_cm2: 2.6e-6,
        p_mag_dyn_cm2: 6e-8,
        p_th_dyn_cm2: 4e-8,
        parker_residual: 1.2e-12,
      },
    ],
    spiral_arms: [
      {
        arm_index: 0,
        phi0_deg: 0,
        points_au: [
          [0.01, 0.0],
          [0.05, 0.02],
          [0.09, 0.06],
        ],
      },
    ],
    photoevap_track: [
      {
        t_gyr: 0.01,
        l_xuv_erg_s: 1e30,
        f_xuv_cgs: 5e4,
        m_dot_esc_g_s: 5e10,
        f_env: 0.03,
        r_planet_rearth: 2.95,
        k_tide: 0.78,
        cumulative_mass_lost_mearth: 0.0,
      },
      {
        t_gyr: 5.0,
        l_xuv_erg_s: 4e27,
        f_xuv_cgs: 220,
        m_dot_esc_g_s: 1.8e9,
        f_env: 0.008,
        r_planet_rearth: 1.85,
        k_tide: 0.78,
        cumulative_mass_lost_mearth: 0.09,
      },
    ],
    fulton_population: [
      { p_orb_days: 4.0, r_init_rearth: 2.4, r_final_rearth: 1.35, m_core_mearth: 3.2, f_env_final: 0.0, regime: 'super_earth' },
      { p_orb_days: 15.0, r_init_rearth: 3.1, r_final_rearth: 2.45, m_core_mearth: 5.1, f_env_final: 0.02, regime: 'sub_neptune' },
      { p_orb_days: 8.2, r_init_rearth: 2.95, r_final_rearth: 1.8, m_core_mearth: 4.5, f_env_final: 0.005, regime: 'valley' },
    ],
    valley_curve: [
      { p_orb_days: 1.0, r_valley_rearth: 2.1, r_lower_rearth: 1.9, r_upper_rearth: 2.3 },
      { p_orb_days: 100.0, r_valley_rearth: 1.3, r_lower_rearth: 1.15, r_upper_rearth: 1.45 },
    ],
    benchmarks: [
      {
        id: 'earth_sun_1au',
        name: 'Earth at 1 AU',
        short_name: 'Earth 1 AU',
        spectral_type: 'G2V',
        a_orb_au: 1.0,
        p_orb_days: 365.25,
        v_wind_kms: 400,
        mach_alfven: 8.5,
        is_sub_alfvenic: false,
        p_ram_ratio_earth: 1.0,
        r_mp_rp: 10.0,
        f_xuv_ratio_earth: 1.0,
        m_dot_esc_now_g_s: 1e4,
        r_init_rearth: 1.0,
        r_final_rearth: 1.0,
        envelope_retained_pct: 100,
        valley_status: 'Terrestrial',
        habitability_score: 96,
        reference: 'Parker 1958',
      },
      {
        id: 'trappist1e_m8v',
        name: 'TRAPPIST-1e',
        short_name: 'TRAPPIST-1e',
        spectral_type: 'M8V',
        a_orb_au: 0.02925,
        p_orb_days: 6.1,
        v_wind_kms: 620,
        mach_alfven: 0.72,
        is_sub_alfvenic: true,
        p_ram_ratio_earth: 900,
        r_mp_rp: 2.1,
        f_xuv_ratio_earth: 400,
        m_dot_esc_now_g_s: 2e7,
        r_init_rearth: 0.92,
        r_final_rearth: 0.92,
        envelope_retained_pct: 12,
        valley_status: 'Stripped',
        habitability_score: 34,
        reference: 'Garraffo+17',
      },
    ],
    elapsed_ms: 4.1,
    ...overrides,
  };
}

describe('StellarEvoModal offline hardening suite', () => {
  it('wires accessible dialog, tablist/tabpanel associations, canvases, and status live region', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      globalThis.fetch = (async () => makeJsonResponse(makeStellarEvoFixture())) as typeof fetch;
      try {
        const modal = new StellarEvoModal();
        document.body.appendChild(modal.el);

        assert.equal(modal.isOpen(), false);
        assert.equal(modal.el.getAttribute('aria-hidden'), 'true');
        const dialog = modal.el.querySelector('[role="dialog"]');
        assert.ok(dialog);
        assert.equal(dialog.getAttribute('aria-modal'), 'true');

        const status = modal.el.querySelector('[data-slot="status"]');
        assert.equal(status?.getAttribute('role'), 'status');
        assert.equal(status?.getAttribute('aria-live'), 'polite');

        const tabs = Array.from(modal.el.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
        assert.equal(tabs.length, 4);
        for (const tab of tabs) {
          const panelId = tab.getAttribute('aria-controls');
          assert.ok(panelId, 'Each tab must expose aria-controls');
          const panel = modal.el.querySelector(`#${panelId}`);
          assert.ok(panel, `Expected tabpanel #${panelId}`);
          assert.equal(panel.getAttribute('role'), 'tabpanel');
          assert.equal(panel.getAttribute('aria-labelledby'), tab.id);
        }

        const canvases = Array.from(modal.el.querySelectorAll('canvas'));
        assert.equal(canvases.length, 7);
        for (const cv of canvases) {
          assert.equal(cv.getAttribute('role'), 'img');
          assert.ok((cv.getAttribute('aria-label') ?? '').trim().length > 0);
        }

        modal.open('invalid-tab' as never);
        assert.equal(modal.isOpen(), true);
        assert.equal(modal.el.getAttribute('aria-hidden'), 'false');
        assert.equal(modal.el.querySelector('#stevo-panel-cmd')?.getAttribute('aria-hidden'), 'false');
        assert.equal(modal.el.querySelector('#stevo-panel-tracks')?.getAttribute('aria-hidden'), 'true');

        await flushAsync();
        modal.destroy();
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });

  it('handles Escape, backdrop drag-guard, roving tablist arrows, and keyboard cluster row activation', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      const payloads: Array<Record<string, unknown>> = [];
      globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith('/benchmarks')) {
          return makeJsonResponse(makeStellarEvoBenchmarks());
        }
        if (init?.body) {
          payloads.push(JSON.parse(String(init.body)) as Record<string, unknown>);
        }
        return makeJsonResponse(makeStellarEvoFixture());
      }) as typeof fetch;

      let closeCount = 0;
      try {
        const modal = new StellarEvoModal({ onClose: () => { closeCount += 1; } });
        document.body.appendChild(modal.el);
        modal.open();
        await flushAsync();

        // Roving tablist ArrowRight moves from cmd to tracks and syncs panel aria-hidden
        const cmdTab = modal.el.querySelector<HTMLButtonElement>('#stevo-tab-cmd')!;
        cmdTab.focus();
        cmdTab.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
        await flushAsync();
        assert.equal(modal.el.querySelector('#stevo-tab-tracks')?.getAttribute('aria-selected'), 'true');
        assert.equal(modal.el.querySelector('#stevo-panel-tracks')?.getAttribute('aria-hidden'), 'false');
        assert.equal(modal.el.querySelector('#stevo-panel-cmd')?.getAttribute('aria-hidden'), 'true');

        // Pointer drag starting inside card and releasing on backdrop must NOT close
        const card = modal.el.querySelector<HTMLElement>('.stevo-card')!;
        card.dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true }));
        modal.el.dispatchEvent(new MouseEvent('mouseup', { button: 0, bubbles: true }));
        modal.el.dispatchEvent(new MouseEvent('click', { button: 0, bubbles: true }));
        assert.equal(modal.isOpen(), true);

        // Keyboard Enter on benchmark row switches preset; prototype keys are ignored
        const pleiadesRow = modal.el.querySelector<HTMLTableRowElement>('tr[data-preset="pleiades"]')!;
        assert.equal(pleiadesRow.getAttribute('tabindex'), '0');
        assert.equal(pleiadesRow.getAttribute('role'), 'button');
        pleiadesRow.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
        await flushAsync(120);
        assert.equal(payloads.at(-1)?.preset, 'pleiades');

        const evilRow = document.createElement('tr');
        evilRow.setAttribute('data-preset', 'toString');
        modal.el.querySelector('[data-slot="cluster-table-body"]')?.appendChild(evilRow);
        const countBeforeEvil = payloads.length;
        evilRow.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }));
        await flushAsync(120);
        assert.equal(payloads.length, countBeforeEvil);

        // Escape closes once via ModalFocusTrap; duplicate close does not double-fire onClose
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        assert.equal(modal.isOpen(), false);
        assert.equal(modal.el.getAttribute('aria-hidden'), 'true');
        modal.close();
        assert.equal(closeCount, 1);

        // Direct backdrop click closes when reopened
        modal.open();
        modal.el.dispatchEvent(new MouseEvent('click', { button: 0, bubbles: true }));
        assert.equal(modal.isOpen(), false);
        assert.equal(closeCount, 2);

        modal.destroy();
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });

  it('cleans up listeners, ResizeObserver, store subscription, timers, and blocks reopen after destroy()/dispose()', async () => {
    await withDom(async ({ document }) => {
      let roDisconnected = 0;
      const origRO = globalThis.ResizeObserver;
      globalThis.ResizeObserver = class {
        observe(): void {}
        unobserve(): void {}
        disconnect(): void { roDisconnected += 1; }
      } as unknown as typeof ResizeObserver;

      let fetchCount = 0;
      const pendingSignals: AbortSignal[] = [];
      const origFetch = globalThis.fetch;
      globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
        fetchCount += 1;
        if (init?.signal) pendingSignals.push(init.signal);
        return deferred<Response>().promise;
      }) as typeof fetch;

      try {
        const modal = new StellarEvoModal();
        document.body.appendChild(modal.el);
        modal.open();
        assert.equal(fetchCount, 2); // analyze + benchmarks

        // Queue a debounced fetch before destroying
        const fehSlider = modal.el.querySelector<HTMLInputElement>('[data-slider="feh"]')!;
        fehSlider.value = '0.25';
        fehSlider.dispatchEvent(new Event('input', { bubbles: true }));

        modal.dispose();
        assert.ok(roDisconnected >= 1);
        assert.ok(pendingSignals.every((s) => s.aborted));

        // Double destroy is safe; post-destroy open, store updates, and slider events are inert
        const origTheme = store.get().theme;
        modal.destroy();
        const afterDestroyFetches = fetchCount;
        modal.open();
        assert.equal(modal.isOpen(), false);
        store.patch({ theme: origTheme === 'light' ? 'dark' : 'light' });
        store.patch({ theme: origTheme });
        fehSlider.value = '-1.0';
        fehSlider.dispatchEvent(new Event('input', { bubbles: true }));
        await flushAsync(130);
        assert.equal(fetchCount, afterDestroyFetches);
      } finally {
        globalThis.ResizeObserver = origRO;
        globalThis.fetch = origFetch;
      }
    });
  });

  it('clamps slider inputs, rejects NaN/Infinity, and survives non-finite server data across all canvas tabs', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      const payloads: Array<Record<string, unknown>> = [];
      const badFixture = makeStellarEvoFixture({
        age_gyr: Number.NaN,
        feh: Number.POSITIVE_INFINITY,
        z_metal: Number.NaN,
        ebv: Number.NEGATIVE_INFINITY,
        a_g_mag: Number.NaN,
        e_bp_rp_mag: Number.NaN,
        target_mass_msun: Number.NaN,
        turnoff_mass_msun: Number.NaN,
        turnoff_teff_k: Number.POSITIVE_INFINITY,
        turnoff_m_g_obs: Number.NaN,
        turnoff_bp_rp_obs: Number.NaN,
        rgb_tip_log_lum: Number.NaN,
        red_clump_m_g_obs: Number.NaN,
        cmd_rms_mag: Number.NaN,
        elapsed_ms: Number.POSITIVE_INFINITY,
        gaia_members: [{ bp_rp_obs: Number.NaN, m_g_obs: Number.POSITIVE_INFINITY, population: 'MS' }],
        mass_lifetime_curve: [{ mass_msun: -1, tau_ms_gyr: Number.NaN }],
        asteroseismology: {
          ...(makeStellarEvoFixture().asteroseismology as Record<string, unknown>),
          small_sep_d02_uhz: Number.NaN,
          seismic_mass_msun: Number.POSITIVE_INFINITY,
          seismic_radius_rsun: Number.NaN,
          acoustic_cutoff_uhz: Number.NaN,
          psd: [
            { freq_uhz: 10, psd_total: Number.NaN, psd_background: Number.NaN, psd_modes: Number.NaN },
            { freq_uhz: 20, psd_total: Number.POSITIVE_INFINITY, psd_background: Number.NaN, psd_modes: 0 },
            { freq_uhz: 30, psd_total: Number.NaN, psd_background: Number.NaN, psd_modes: 0 },
            { freq_uhz: 40, psd_total: Number.NaN, psd_background: Number.NaN, psd_modes: 0 },
          ],
          rgb_locus: [[Number.NaN, 70]],
          rc_locus: [[4.0, Number.POSITIVE_INFINITY]],
        },
      });

      globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
        if (String(input).endsWith('/benchmarks')) {
          return makeJsonResponse(makeStellarEvoBenchmarks({
            seismic_giants: [{ delta_nu_uhz: Number.NaN, delta_pi1_s: Number.NaN, state: 'RC' }],
          }));
        }
        if (init?.body) {
          payloads.push(JSON.parse(String(init.body)) as Record<string, unknown>);
        }
        return makeJsonResponse(badFixture);
      }) as typeof fetch;

      try {
        const modal = new StellarEvoModal();
        document.body.appendChild(modal.el);
        modal.open();
        await flushAsync();

        // No raw NaN or Infinity leaked into rendered DOM
        const kpiText = modal.el.querySelector('[data-slot="kpi-strip"]')?.textContent ?? '';
        assert.doesNotMatch(kpiText, /\bNaN\b|\bInfinity\b/);
        assert.ok(kpiText.includes('\u2014'));

        const statusText = modal.el.querySelector('[data-slot="status"]')?.textContent ?? '';
        assert.doesNotMatch(statusText, /\bNaN\b|\bInfinity\b/);

        // Cycle through tracks and seismo tabs to confirm all canvases tolerate NaN/Infinity without hanging
        for (const tab of ['tracks', 'seismo', 'benchmarks', 'cmd'] as const) {
          modal.el.querySelector<HTMLButtonElement>(`#stevo-tab-${tab}`)?.click();
          await flushAsync();
        }

        // Slider bounds clamping & non-finite rejection
        const ageSlider = modal.el.querySelector<HTMLInputElement>('[data-slider="age"]')!;
        const massSlider = modal.el.querySelector<HTMLInputElement>('[data-slider="mass"]')!;
        ageSlider.value = '999';
        ageSlider.dispatchEvent(new Event('input', { bubbles: true }));
        massSlider.value = '999';
        massSlider.dispatchEvent(new Event('input', { bubbles: true }));
        // Non-finite input must be ignored
        Object.defineProperty(massSlider, 'value', { configurable: true, get: () => 'NaN' });
        massSlider.dispatchEvent(new Event('input', { bubbles: true }));
        await flushAsync(130);

        const last = payloads.at(-1)!;
        assert.ok(Math.abs(Number(last.age_gyr) - Math.pow(10, 1.13)) < 1e-6);
        assert.equal(last.target_mass_msun, 15.0);

        modal.destroy();
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });

  it('escapes XSS payloads in tables/badges/errors, rejects malformed payloads, and aborts exports on close()', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      const scriptPayload = makeScriptPayload('script');
      const imgPayload = `${String.fromCharCode(60)}img src=x onerror=alert(1)>`;
      const notices: string[] = [];
      let exportSignal: AbortSignal | undefined;
      let mode: 'xss' | 'malformed' | 'export-hang' | 'bad-bench' = 'xss';

      globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith('/export')) {
          exportSignal = init?.signal ?? undefined;
          if (mode === 'export-hang') {
            return deferred<Response>().promise;
          }
          return makeJsonResponse({ filename: 123, content: null });
        }
        if (url.endsWith('/benchmarks')) {
          if (mode === 'bad-bench') {
            return {
              ok: true,
              status: 200,
              json: async () => { throw new SyntaxError('broken benchmarks json'); },
            } as unknown as Response;
          }
          return makeJsonResponse(makeStellarEvoBenchmarks());
        }
        if (mode === 'malformed') {
          return makeJsonResponse({});
        }
        const fx = makeStellarEvoFixture({
          preset_name: scriptPayload,
          cluster_comparison: [
            {
              ...(makeStellarEvoFixture().cluster_comparison as Array<Record<string, unknown>>)[0],
              preset_id: imgPayload,
              name: scriptPayload,
              cluster_type: imgPayload,
            },
          ],
        });
        return makeJsonResponse(fx);
      }) as typeof fetch;

      try {
        // 1. XSS escaping
        const modal = new StellarEvoModal({ onNotify: (m) => notices.push(m) });
        document.body.appendChild(modal.el);
        modal.open();
        await flushAsync();
        assert.equal(modal.el.querySelectorAll('script, img').length, 0);
        assert.ok((modal.el.querySelector('[data-slot="badge-cmd"]')?.textContent ?? '').includes('script>'));
        assert.ok((modal.el.querySelector('[data-slot="cluster-table-body"]')?.innerHTML ?? '').includes('&lt;script&gt;'));

        // 2. Non-fatal malformed benchmarks JSON still renders analyze data
        mode = 'bad-bench';
        const modalBadBench = new StellarEvoModal();
        document.body.appendChild(modalBadBench.el);
        modalBadBench.open();
        await flushAsync();
        assert.ok((modalBadBench.el.querySelector('[data-slot="status"]')?.textContent ?? '').includes('pts'));
        modalBadBench.destroy();

        // 3. Export abort on close suppresses post-close notify
        mode = 'export-hang';
        modal.el.querySelector<HTMLButtonElement>('[data-action="export-csv"]')?.click();
        await flushAsync();
        assert.ok(exportSignal);
        assert.equal(exportSignal.aborted, false);
        modal.close({ silent: true });
        assert.equal(exportSignal.aborted, true);
        assert.equal(notices.length, 0);
        modal.destroy();

        // 4. Malformed analyze payload clears skeleton and renders role="alert"
        mode = 'malformed';
        const modalBad = new StellarEvoModal({ onNotify: (m) => notices.push(m) });
        document.body.appendChild(modalBad.el);
        modalBad.open();
        await flushAsync();
        assert.equal(modalBad.el.querySelector('.stevo-main')?.getAttribute('aria-busy'), 'false');
        assert.ok(modalBad.el.querySelector('[data-slot="kpi-strip"] [role="alert"]'));
        assert.doesNotMatch(modalBad.el.querySelector('[data-slot="kpi-strip"]')?.innerHTML ?? '', /aria-busy="true"/);
        modalBad.destroy();
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });
});

describe('StellarWindModal offline hardening suite', () => {
  it('wires dialog/tablist/tabpanel ARIA, validates tabs, handles Escape/drag-guard, and delegates benchmark row activation', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      const payloads: Array<Record<string, unknown>> = [];
      globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
        if (init?.body) {
          payloads.push(JSON.parse(String(init.body)) as Record<string, unknown>);
        }
        return makeJsonResponse(makeStellarWindFixture());
      }) as typeof fetch;

      let closeCount = 0;
      try {
        const modal = new StellarWindModal({ onClose: () => { closeCount += 1; } });
        document.body.appendChild(modal.el);

        assert.equal(modal.el.getAttribute('aria-hidden'), 'true');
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

        modal.open('not-a-tab' as never);
        assert.equal(modal.el.getAttribute('aria-hidden'), 'false');
        assert.equal(modal.el.querySelector('#swind-panel-parker')?.getAttribute('aria-hidden'), 'false');
        await flushAsync();
        assert.equal(modal.el.querySelector('.swind-main')?.getAttribute('aria-busy'), 'false');

        // Drag from card to backdrop must NOT close
        const card = modal.el.querySelector<HTMLElement>('.swind-card')!;
        card.dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true }));
        modal.el.dispatchEvent(new MouseEvent('mouseup', { button: 0, bubbles: true }));
        modal.el.dispatchEvent(new MouseEvent('click', { button: 0, bubbles: true }));
        assert.equal(modal.isOpen(), true);

        // Roving tablist ArrowLeft wraps to benchmarks tab
        const parkerTab = modal.el.querySelector<HTMLButtonElement>('#swind-tab-parker')!;
        parkerTab.focus();
        parkerTab.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }));
        await flushAsync();
        assert.equal(modal.el.querySelector('#swind-tab-benchmarks')?.getAttribute('aria-selected'), 'true');
        assert.equal(modal.el.querySelector('#swind-panel-benchmarks')?.getAttribute('aria-hidden'), 'false');

        // Delegated keyboard Enter on benchmark row triggers exactly one fetch, even after re-renders
        const earthRow = modal.el.querySelector<HTMLTableRowElement>('tr[data-bench-preset="earth_sun_1au"]')!;
        assert.equal(earthRow.getAttribute('tabindex'), '0');
        assert.equal(earthRow.getAttribute('role'), 'button');
        const beforeRowCount = payloads.length;
        earthRow.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
        await flushAsync();
        assert.equal(payloads.length, beforeRowCount + 1);
        assert.equal(payloads.at(-1)?.preset, 'earth_sun_1au');

        // Prototype key row must be ignored
        const protoRow = document.createElement('tr');
        protoRow.setAttribute('data-bench-preset', '__proto__');
        modal.el.querySelector('[data-slot="bench-tbody"]')?.appendChild(protoRow);
        const beforeProto = payloads.length;
        protoRow.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }));
        await flushAsync();
        assert.equal(payloads.length, beforeProto);

        // Escape closes once
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        assert.equal(modal.isOpen(), false);
        modal.close();
        assert.equal(closeCount, 1);
        modal.destroy();
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });

  it('clamps all sliders, rejects non-finite inputs, and draws all 4 tabs safely with NaN/Infinity/zero-radius payloads', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      const payloads: Array<Record<string, unknown>> = [];
      const base = makeStellarWindFixture();
      const toxic = makeStellarWindFixture({
        elapsed_ms: Number.NaN,
        params: {
          ...(base.params as Record<string, unknown>),
          r_star_rsun: 0,
          a_orb_au: Number.NaN,
          age_gyr: Number.NaN,
          b_planet_gauss: Number.POSITIVE_INFINITY,
        },
        summary: {
          ...(base.summary as Record<string, unknown>),
          c_s_kms: Number.NaN,
          r_sonic_rstar: Number.NaN,
          r_alfven_rstar: Number.POSITIVE_INFINITY,
          r_alfven_au: Number.NaN,
          v_wind_orbit_kms: Number.NaN,
          v_rel_orbit_kms: Number.NaN,
          mach_alfven_orbit: Number.NaN,
          p_ram_orbit_npa: Number.NaN,
          p_ram_ratio_earth: Number.POSITIVE_INFINITY,
          b_wind_orbit_nt: Number.NaN,
          r_mp_rp: Number.NaN,
          k_tide: Number.NaN,
          m_dot_esc_now_g_s: Number.NaN,
          f_xuv_ratio_earth: Number.NaN,
          r_planet_init_rearth: Number.NaN,
          r_planet_final_rearth: Number.POSITIVE_INFINITY,
          envelope_retained_pct: Number.NaN,
          habitability_score: Number.NaN,
          max_parker_residual: Number.NaN,
          parker_angle_deg: Number.NaN,
          p_orb_days: Number.NaN,
          magnetosphere_regime: null,
        },
        radial_profile: [
          { r_rstar: 0, v_wind_kms: Number.NaN, v_alfven_kms: Number.NaN, p_ram_dyn_cm2: Number.NaN, p_mag_dyn_cm2: 0, p_th_dyn_cm2: -1 },
          { r_rstar: 5, v_wind_kms: 300, v_alfven_kms: 150, p_ram_dyn_cm2: 1e-6, p_mag_dyn_cm2: 1e-7, p_th_dyn_cm2: 1e-8 },
        ],
        spiral_arms: [{ arm_index: 0, phi0_deg: 0, points_au: [[Number.NaN, 0], [0.02, 0.01]] }],
        photoevap_track: [
          { t_gyr: -1, r_planet_rearth: 2.0, m_dot_esc_g_s: Number.NaN },
          { t_gyr: 1.0, r_planet_rearth: 2.0, m_dot_esc_g_s: 1e9 },
        ],
        fulton_population: [{ p_orb_days: Number.NaN, r_final_rearth: 2.0, regime: 'valley' }],
        valley_curve: [{ p_orb_days: 1, r_upper_rearth: Number.NaN, r_lower_rearth: 1, r_valley_rearth: 1.5 }],
        benchmarks: [
          {
            ...(base.benchmarks as Array<Record<string, unknown>>)[0],
            habitability_score: Number.NaN,
            r_mp_rp: Number.POSITIVE_INFINITY,
            a_orb_au: Number.NaN,
            v_wind_kms: Number.NaN,
          },
        ],
      });

      globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
        if (init?.body) {
          payloads.push(JSON.parse(String(init.body)) as Record<string, unknown>);
        }
        return makeJsonResponse(toxic);
      }) as typeof fetch;

      try {
        const modal = new StellarWindModal();
        document.body.appendChild(modal.el);
        modal.open();
        await flushAsync();

        const kpiText = modal.el.querySelector('[data-slot="kpi-strip"]')?.textContent ?? '';
        assert.doesNotMatch(kpiText, /\bNaN\b|\bInfinity\b/);
        assert.ok(kpiText.includes('\u2014'));

        // Draw every single tab canvas against toxic payload
        for (const tab of ['parker', 'magnetopause', 'photoevap', 'benchmarks'] as const) {
          modal.el.querySelector<HTMLButtonElement>(`#swind-tab-${tab}`)?.click();
          await flushAsync();
        }

        // Clamp out-of-range slider inputs and ignore non-finite values
        const tcor = modal.el.querySelector<HTMLInputElement>('[data-slider="tcor"]')!;
        const fenv = modal.el.querySelector<HTMLInputElement>('[data-slider="fenv"]')!;
        const eps = modal.el.querySelector<HTMLInputElement>('[data-slider="eps"]')!;
        tcor.value = '999';
        tcor.dispatchEvent(new Event('input', { bubbles: true }));
        fenv.value = '-50';
        fenv.dispatchEvent(new Event('input', { bubbles: true }));
        eps.value = '99';
        eps.dispatchEvent(new Event('input', { bubbles: true }));
        Object.defineProperty(eps, 'value', { configurable: true, get: () => 'Infinity' });
        eps.dispatchEvent(new Event('input', { bubbles: true }));
        await flushAsync(130);

        const last = payloads.at(-1)!;
        assert.equal(last.t_cor_mk, 4.0);
        assert.equal(last.f_env_init, 0.0);
        assert.equal(last.eps_xuv, 0.3);

        modal.destroy();
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });

  it('aborts superseded fetches, renders cold role="alert" errors safely, escapes XSS, and cleans up on destroy()', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      const origRO = globalThis.ResizeObserver;
      let roDisconnected = 0;
      globalThis.ResizeObserver = class {
        observe(): void {}
        unobserve(): void {}
        disconnect(): void { roDisconnected += 1; }
      } as unknown as typeof ResizeObserver;

      const scriptPayload = makeScriptPayload('script');
      const imgPayload = `${String.fromCharCode(60)}img src=x onerror=alert(1)>`;
      const notices: string[] = [];
      const req1 = deferred<Response>();
      const req2 = deferred<Response>();
      const signals: AbortSignal[] = [];
      let call = 0;

      globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith('/export')) {
          if (init?.signal) signals.push(init.signal);
          return deferred<Response>().promise;
        }
        if (init?.signal) signals.push(init.signal);
        call += 1;
        if (call === 1) return req1.promise;
        if (call === 2) return req2.promise;
        return makeJsonResponse({}); // malformed
      }) as typeof fetch;

      try {
        // 1. Race suppression + XSS escaping
        const modal = new StellarWindModal({ onNotify: (m) => notices.push(m) });
        document.body.appendChild(modal.el);
        modal.open();
        const sel = modal.el.querySelector<HTMLSelectElement>('[data-slot="preset-select"]')!;
        sel.value = 'earth_sun_1au';
        sel.dispatchEvent(new Event('change', { bubbles: true }));

        assert.equal(signals[0].aborted, true);
        assert.equal(signals[1].aborted, false);

        req2.resolve(makeJsonResponse(makeStellarWindFixture({
          summary: {
            ...(makeStellarWindFixture().summary as Record<string, unknown>),
            magnetosphere_regime: scriptPayload,
            valley_status: imgPayload,
          },
          benchmarks: [
            {
              ...(makeStellarWindFixture().benchmarks as Array<Record<string, unknown>>)[0],
              short_name: scriptPayload,
              spectral_type: imgPayload,
              valley_status: scriptPayload,
            },
          ],
        })));
        await flushAsync();
        // Stale req1 rejects late — must not clobber status or notify
        req1.reject(new Error('stale error'));
        await flushAsync();

        assert.equal(modal.el.querySelectorAll('script, img').length, 0);
        assert.equal(notices.length, 0);
        assert.ok((modal.el.querySelector('[data-slot="bench-tbody"]')?.innerHTML ?? '').includes('&lt;script&gt;'));

        // Export abort on destroy suppresses onNotify and disconnects ResizeObserver
        modal.el.querySelector<HTMLButtonElement>('[data-action="export-bibtex"]')?.click();
        await flushAsync();
        const exportSignal = signals.at(-1)!;
        assert.equal(exportSignal.aborted, false);
        modal.destroy();
        assert.equal(exportSignal.aborted, true);
        assert.ok(roDisconnected >= 1);
        assert.equal(notices.length, 0);

        // Post-destroy open/store updates/sliders are no-ops
        const origTheme = store.get().theme;
        const countAfterDestroy = call;
        modal.open();
        assert.equal(modal.isOpen(), false);
        store.patch({ theme: origTheme === 'dark' ? 'light' : 'dark' });
        store.patch({ theme: origTheme });
        modal.el.querySelector<HTMLInputElement>('[data-slider="tcor"]')?.dispatchEvent(new Event('input', { bubbles: true }));
        await flushAsync(130);
        assert.equal(call, countAfterDestroy);

        // 2. Malformed payload renders cold role="alert" error safely
        const modalBad = new StellarWindModal({ onNotify: (m) => notices.push(m) });
        document.body.appendChild(modalBad.el);
        modalBad.open();
        await flushAsync();
        assert.equal(modalBad.el.querySelector('.swind-main')?.getAttribute('aria-busy'), 'false');
        assert.ok(modalBad.el.querySelector('[data-slot="kpi-strip"] [role="alert"]'));
        assert.equal(modalBad.el.querySelector('[data-slot="status"]')?.textContent, 'Error');
        modalBad.destroy();
      } finally {
        globalThis.ResizeObserver = origRO;
        globalThis.fetch = origFetch;
      }
    });
  });
});
