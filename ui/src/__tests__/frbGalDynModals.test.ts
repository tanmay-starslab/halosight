import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { withDom } from '../test/domHarness';
import { FrbTomographyModal } from '../components/FrbTomographyModal';
import { GalacticDynamicsModal } from '../components/GalacticDynamicsModal';

function makeMacquartPayload(overrides: Record<string, unknown> = {}) {
  return {
    f_d: 0.83,
    f_feedback: 0.32,
    dm_host_rest: 100.0,
    dm_cosmic_z1: 890.4,
    ne0_cm3: 2.1e-7,
    pdf_z: 0.5,
    pdf_params: { c0: 2.45, norm_a: 0.98, sigma_dm: 0.452 },
    pdf_integral: 1.0,
    pdf_curve: [
      { delta: 0.2, pdf: 0.05 },
      { delta: 0.8, pdf: 0.95 },
      { delta: 1.0, pdf: 0.82 },
      { delta: 2.0, pdf: 0.12 },
    ],
    curve: [
      {
        z: 0.1,
        dm_mean_cosmic: 85,
        dm_host_obs: 90,
        dm_median_ext: 170,
        dm_p16_ext: 130,
        dm_p84_ext: 240,
        dm_p025_ext: 95,
        dm_p975_ext: 350,
        sigma_dm: 0.6,
      },
      {
        z: 1.0,
        dm_mean_cosmic: 890,
        dm_host_obs: 50,
        dm_median_ext: 910,
        dm_p16_ext: 710,
        dm_p84_ext: 1180,
        dm_p025_ext: 560,
        dm_p975_ext: 1520,
        sigma_dm: 0.32,
      },
    ],
    posterior: {
      n_igm: 3,
      n_cgm: 3,
      f_igm_axis: [0.3, 0.55, 0.8],
      f_cgm_axis: [0.1, 0.25, 0.4],
      grid: [0.1, 0.2, 0.1, 0.2, 1.0, 0.3, 0.05, 0.2, 0.05],
      level_68: 0.3,
      level_95: 0.12,
      f_igm_med: 0.62,
      f_igm_p16: 0.52,
      f_igm_p84: 0.71,
      f_cgm_med: 0.22,
      f_cgm_p16: 0.15,
      f_cgm_p84: 0.30,
      f_d_med: 0.84,
      f_d_p16: 0.78,
      f_d_p84: 0.90,
      f_stars_ism_med: 0.16,
      n_frbs_used: 2,
      flimflam_dr1: {
        label: 'FLIMFLAM DR1',
        f_igm_med: 0.59,
        f_igm_err_lo: 0.1,
        f_igm_err_hi: 0.1,
        f_cgm_med: 0.25,
        f_cgm_err_lo: 0.08,
        f_cgm_err_hi: 0.08,
      },
      connor25: {
        label: 'Connor+25',
        f_igm_med: 0.76,
        f_igm_err_lo: 0.08,
        f_igm_err_hi: 0.06,
        f_cgm_med: 0.15,
        f_cgm_err_lo: 0.06,
        f_cgm_err_hi: 0.06,
      },
    },
    catalog: [
      {
        name: 'FRB 20220610A',
        survey: 'ASKAP/CRAFT',
        z: 1.016,
        dm_obs: 1458,
        dm_mw_ism: 31,
        dm_mw_halo: 40,
        dm_ext: 1387,
        rm_rad_m2: -215.4,
        tau_sc_ms: 0.42,
        freq_ghz_ref: 1.0,
        log_mhalo_fg: 12.4,
        impact_kpc: 95,
        reference: 'Ryder+23',
      },
      {
        name: 'FRB 20190520B',
        survey: 'FLIMFLAM DR1',
        z: 0.241,
        dm_obs: 1205,
        dm_mw_ism: 60,
        dm_mw_halo: 40,
        dm_ext: 1105,
        rm_rad_m2: null,
        tau_sc_ms: null,
        freq_ghz_ref: 1.0,
        log_mhalo_fg: null,
        impact_kpc: null,
        reference: 'Niu+22',
      },
    ],
    elapsed_ms: 3.4,
    ...overrides,
  };
}

function makeHaloPayload(overrides: Record<string, unknown> = {}) {
  const bins = [
    {
      rho_over_r200: 0.2,
      rho_kpc: 42,
      dm_pc_cm3: 180,
      dm_p16: 130,
      dm_p84: 240,
      rm_abs_rad_m2: 14,
      sm_kpc_m20_3: 0.002,
      tau_sc_ms: 0.35,
    },
    {
      rho_over_r200: 0.5,
      rho_kpc: 105,
      dm_pc_cm3: 75,
      dm_p16: 50,
      dm_p84: 105,
      rm_abs_rad_m2: 5,
      sm_kpc_m20_3: 0.0005,
      tau_sc_ms: 0.08,
    },
    {
      rho_over_r200: 1.0,
      rho_kpc: 210,
      dm_pc_cm3: 28,
      dm_p16: 18,
      dm_p84: 42,
      rm_abs_rad_m2: 1.2,
      sm_kpc_m20_3: 0.0001,
      tau_sc_ms: 0.015,
    },
  ];
  return {
    log_m200c: 12.0,
    r200c_kpc: 210,
    c200: 9.8,
    z_halo: 0.0,
    freq_ghz: 1.0,
    snapshot_source: 'TNG100 Halo',
    snapshot_has_bfield: true,
    snapshot_curve: {
      id: 'snapshot',
      label: 'Active Snapshot',
      short_label: 'Active Sim',
      is_snapshot: true,
      f_cgm_retained: 0.65,
      dm_at_02_r200: 180,
      dm_at_05_r200: 75,
      dm_at_10_r200: 28,
      bins,
    },
    regime_curves: [
      {
        id: 'no_feedback_nfw',
        label: 'No-Feedback NFW',
        short_label: 'No-FB NFW',
        is_snapshot: false,
        f_cgm_retained: 1.0,
        dm_at_02_r200: 260,
        dm_at_05_r200: 110,
        dm_at_10_r200: 42,
        bins,
      },
      {
        id: 'simba_jet',
        label: 'SIMBA-Jet',
        short_label: 'SIMBA-Jet',
        is_snapshot: false,
        f_cgm_retained: 0.3,
        dm_at_02_r200: 65,
        dm_at_05_r200: 32,
        dm_at_10_r200: 18,
        bins,
      },
    ],
    observed_foreground_points: [
      {
        name: 'FRB 20191108A',
        survey: 'FLIMFLAM DR1',
        log_mhalo_fg: 12.1,
        impact_kpc: 72,
        rho_over_r200: 0.35,
        dm_excess_pc_cm3: 95,
        dm_excess_err: 22,
        rm_abs_rad_m2: 18,
      },
    ],
    elapsed_ms: 2.1,
    ...overrides,
  };
}

function makeGalDynPayload(overrides: Record<string, unknown> = {}) {
  return {
    preset_id: 'gd1_stream',
    preset_name: 'GD-1 Retrograde Cold Stream',
    population: 'Cold Stream',
    potential: {
      m_disk_msun: 6.8e10,
      a_disk_kpc: 3.0,
      b_disk_kpc: 0.28,
      m_bulge_msun: 5.0e9,
      a_bulge_kpc: 0.6,
      m_vir_halo_msun: 1.0e12,
      r_s_halo_kpc: 16.0,
      q_z_halo: 1.0,
    },
    t_gyr: 3.0,
    m_prog_msun: 2.0e4,
    initial_pos_kpc: [14.2, 0.0, 5.5],
    initial_vel_kms: [45.0, -215.0, 105.0],
    diagnostics: {
      r_peri_kpc: 13.5,
      r_apo_kpc: 24.8,
      eccentricity: 0.295,
      z_max_kpc: 11.2,
      t_radial_gyr: 0.42,
      t_azimuthal_gyr: 0.56,
      energy_kms2: -1.12e5,
      lz_kpc_kms: -3053,
      j_r_kpc_kms: 240,
      j_z_kpc_kms: 410,
      v_r0_kms: 45,
      v_phi0_kms: -215,
      v_z0_kms: 105,
      v_perp0_kms: 114,
      is_retrograde: true,
      is_bound: true,
      max_rel_energy_err: 2.3e-10,
      max_abs_lz_err: 1.4e-12,
      vc_solar_kms: 231.5,
      v_esc_solar_kms: 545,
      tidal_radius_now_kpc: 0.08,
      n_integration_steps: 1200,
      dt_gyr: 0.0025,
    },
    orbit_points: [
      {
        t_gyr: 0.0,
        x_kpc: 14.2,
        y_kpc: 0.0,
        z_kpc: 5.5,
        r_cyl_kpc: 14.2,
        r_sph_kpc: 15.2,
        vx_kms: 45,
        vy_kms: -215,
        vz_kms: 105,
        energy_kms2: -1.12e5,
        lz_kpc_kms: -3053,
        rel_energy_err: 1e-13,
      },
      {
        t_gyr: 1.5,
        x_kpc: -12.1,
        y_kpc: 15.4,
        z_kpc: -6.8,
        r_cyl_kpc: 19.6,
        r_sph_kpc: 20.7,
        vx_kms: -80,
        vy_kms: 150,
        vz_kms: -40,
        energy_kms2: -1.12e5,
        lz_kpc_kms: -3053,
        rel_energy_err: 1.5e-10,
      },
      {
        t_gyr: 3.0,
        x_kpc: 10.4,
        y_kpc: -14.2,
        z_kpc: 7.2,
        r_cyl_kpc: 17.6,
        r_sph_kpc: 19.0,
        vx_kms: 62,
        vy_kms: -182,
        vz_kms: 78,
        energy_kms2: -1.12e5,
        lz_kpc_kms: -3053,
        rel_energy_err: 2.3e-10,
      },
    ],
    stream_particles: [
      {
        x_kpc: 12.1,
        y_kpc: 2.5,
        z_kpc: 6.1,
        r_cyl_kpc: 12.4,
        vx_kms: 40,
        vy_kms: -210,
        vz_kms: 98,
        arm: 'leading',
        strip_age_gyr: 0.9,
        gal_l_deg: 140,
        gal_b_deg: 55,
        dist_sun_kpc: 8.5,
      },
      {
        x_kpc: 15.8,
        y_kpc: -2.8,
        z_kpc: 4.9,
        r_cyl_kpc: 16.0,
        vx_kms: 50,
        vy_kms: -220,
        vz_kms: 112,
        arm: 'trailing',
        strip_age_gyr: 1.2,
        gal_l_deg: 165,
        gal_b_deg: 48,
        dist_sun_kpc: 10.1,
      },
    ],
    rotation_curve: [
      { r_kpc: 2, v_total_kms: 190, v_disk_kms: 120, v_bulge_kms: 110, v_halo_kms: 95 },
      { r_kpc: 8.2, v_total_kms: 231.5, v_disk_kms: 155, v_bulge_kms: 65, v_halo_kms: 155 },
      { r_kpc: 25, v_total_kms: 218, v_disk_kms: 82, v_bulge_kms: 25, v_halo_kms: 200 },
    ],
    eilers19_obs: [{ r_kpc: 8.2, v_circ_kms: 229, v_err_kms: 3.5 }],
    lindblad_boundary: [
      { lz_kpc_kms: -4000, energy_kms2: -0.9e5, r_circ_kpc: 20 },
      { lz_kpc_kms: 0, energy_kms2: -2.3e5, r_circ_kpc: 1 },
      { lz_kpc_kms: 4000, energy_kms2: -0.9e5, r_circ_kpc: 20 },
    ],
    gaia_benchmarks: [
      {
        id: 'gd1',
        name: 'GD-1 Cold Stream',
        category: 'Cold Stream',
        preset_id: 'gd1_stream',
        x0_kpc: 14.2,
        y0_kpc: 0,
        z0_kpc: 5.5,
        vx0_kms: 45,
        vy0_kms: -215,
        vz0_kms: 105,
        r_peri_kpc: 13.5,
        r_apo_kpc: 24.8,
        eccentricity: 0.295,
        z_max_kpc: 11.2,
        energy_kms2: -1.12e5,
        lz_kpc_kms: -3053,
        v_phi_kms: -215,
        v_perp_kms: 114,
        m_prog_msun: 2e4,
        reference: 'Price-Whelan & Bonaca 2018',
      },
      {
        id: 'sun',
        name: 'Sun (Thin Disk)',
        category: 'Thin Disk',
        preset_id: 'solar_orbit',
        x0_kpc: 8.2,
        y0_kpc: 0,
        z0_kpc: 0.02,
        vx0_kms: -11.1,
        vy0_kms: 243.9,
        vz0_kms: 7.25,
        r_peri_kpc: 8.0,
        r_apo_kpc: 8.8,
        eccentricity: 0.048,
        z_max_kpc: 0.1,
        energy_kms2: -1.61e5,
        lz_kpc_kms: 2000,
        v_phi_kms: 244,
        v_perp_kms: 13,
        m_prog_msun: 1e4,
        reference: 'Bland-Hawthorn & Gerhard 2016',
      },
    ],
    elapsed_ms: 4.7,
    ...overrides,
  };
}

function flushMicrotasks(ticks = 5): Promise<void> {
  let p = Promise.resolve();
  for (let i = 0; i < ticks; i += 1) {
    p = p.then(() => undefined);
  }
  return p;
}

function overrideInputValue(input: HTMLInputElement, initial: string): { get: () => string; set: (v: string) => void } {
  let current = initial;
  Object.defineProperty(input, 'value', {
    configurable: true,
    get: () => current,
    set: (next: string) => {
      current = String(next);
    },
  });
  return {
    get: () => current,
    set: (v: string) => {
      current = v;
    },
  };
}

describe('FrbTomographyModal hardening (ARIA, lifecycle, bounds, XSS, malformed data)', () => {
  it('wires dialog/tablist/tabpanel ARIA, chip aria-pressed, Escape dismissal, and drag-safe backdrop guard', async () => {
    await withDom(async ({ document }) => {
      const realFetch = globalThis.fetch;
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        const payload = url.includes('halo-profile') ? makeHaloPayload() : makeMacquartPayload();
        return new Response(JSON.stringify(payload), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }) as typeof fetch;

      try {
        const modal = new FrbTomographyModal();
        document.body.appendChild(modal.el);
        const opener = document.createElement('button');
        opener.textContent = 'Open FRB';
        document.body.appendChild(opener);
        opener.focus();

        assert.equal(modal.el.getAttribute('aria-hidden'), 'true');
        const tabs = Array.from(modal.el.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
        assert.equal(tabs.length, 4);
        for (const tab of tabs) {
          const panelId = tab.getAttribute('aria-controls');
          assert.ok(panelId, 'each tab must set aria-controls');
          const panel = modal.el.querySelector(`#${panelId}`);
          assert.equal(panel?.getAttribute('role'), 'tabpanel');
          assert.equal(panel?.getAttribute('aria-labelledby'), tab.id);
        }

        // No nested role="status" inside .frb-status-bar
        const statusBar = modal.el.querySelector('.frb-status-bar');
        assert.equal(statusBar?.getAttribute('role'), null);
        assert.equal(modal.el.querySelector('[data-slot="status-left"]')?.getAttribute('role'), 'status');
        assert.equal(modal.el.querySelector('.frb-icon-badge')?.getAttribute('aria-hidden'), 'true');

        modal.open();
        await flushMicrotasks(8);
        assert.equal(modal.isOpen(), true);
        assert.equal(modal.el.getAttribute('aria-hidden'), 'false');

        // Roving tablist keyboard navigation
        tabs[0].focus();
        tabs[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
        assert.equal(tabs[1].getAttribute('aria-selected'), 'true');
        assert.equal(tabs[1].getAttribute('tabindex'), '0');
        assert.equal(tabs[0].getAttribute('aria-selected'), 'false');

        // Survey chip aria-pressed updates
        const craftChip = modal.el.querySelector<HTMLButtonElement>('[data-survey="ASKAP/CRAFT"]')!;
        const allChip = modal.el.querySelector<HTMLButtonElement>('[data-survey="ALL"]')!;
        assert.equal(allChip.getAttribute('aria-pressed'), 'true');
        craftChip.click();
        assert.equal(craftChip.getAttribute('aria-pressed'), 'true');
        assert.equal(allChip.getAttribute('aria-pressed'), 'false');

        // Drag starting inside card and releasing on backdrop must NOT close
        const card = modal.el.querySelector<HTMLElement>('.frb-card')!;
        card.dispatchEvent(new MouseEvent('pointerdown', { button: 0, bubbles: true }));
        modal.el.dispatchEvent(new MouseEvent('click', { button: 0, bubbles: true }));
        assert.equal(modal.isOpen(), true, 'drag from inside card to backdrop must not close modal');

        // Escape closes modal via ModalFocusTrap
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        assert.equal(modal.isOpen(), false, 'Escape must close FrbTomographyModal');
        assert.equal(modal.el.getAttribute('aria-hidden'), 'true');

        // Reopen then direct backdrop click closes
        modal.open();
        modal.el.dispatchEvent(new MouseEvent('click', { button: 0, bubbles: true }));
        assert.equal(modal.isOpen(), false);

        // destroy() prevents subsequent open() and is idempotent
        modal.destroy();
        modal.destroy();
        modal.open();
        assert.equal(modal.isOpen(), false);
        assert.equal(modal.el.getAttribute('aria-hidden'), 'true');
      } finally {
        globalThis.fetch = realFetch;
      }
    });
  });

  it('clamps slider bounds, rejects NaN/Inf inputs, and flushes both dirty tabs on debounce', async () => {
    await withDom(async ({ document }) => {
      const realFetch = globalThis.fetch;
      const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
        calls.push({ url, body });
        const payload = url.includes('halo-profile') ? makeHaloPayload() : makeMacquartPayload();
        return new Response(JSON.stringify(payload), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }) as typeof fetch;

      try {
        const modal = new FrbTomographyModal();
        document.body.appendChild(modal.el);
        modal.open();
        await flushMicrotasks(8);
        calls.length = 0;

        const fdSlider = modal.el.querySelector<HTMLInputElement>('[data-slider="f_d"]')!;
        const logMSlider = modal.el.querySelector<HTMLInputElement>('[data-slider="log_m200c"]')!;
        const freqSlider = modal.el.querySelector<HTMLInputElement>('[data-slider="freq_ghz"]')!;
        const fdVal = overrideInputValue(fdSlider, '0.83');
        const logMVal = overrideInputValue(logMSlider, '12.0');
        const freqVal = overrideInputValue(freqSlider, '1.0');

        // Non-finite inputs are ignored directly by our JS guard (bypassing range sanitization)
        fdVal.set('not-a-number');
        fdSlider.dispatchEvent(new Event('input', { bubbles: true }));
        assert.equal(modal.el.querySelector('[data-val="f_d"]')?.textContent, '0.83');
        fdVal.set('Infinity');
        fdSlider.dispatchEvent(new Event('input', { bubbles: true }));
        assert.equal(modal.el.querySelector('[data-val="f_d"]')?.textContent, '0.83');

        // Out-of-bounds slider values clamp cleanly, and both macquart + halo flush
        fdVal.set('5.0');
        fdSlider.dispatchEvent(new Event('input', { bubbles: true }));
        assert.equal(fdVal.get(), '0.96');
        logMVal.set('99.0');
        logMSlider.dispatchEvent(new Event('input', { bubbles: true }));
        assert.equal(logMVal.get(), '14.8');
        freqVal.set('0.01');
        freqSlider.dispatchEvent(new Event('input', { bubbles: true }));
        assert.equal(freqVal.get(), '0.4');

        await new Promise((r) => setTimeout(r, 140));
        await flushMicrotasks(8);

        const mqCall = calls.find((c) => c.url.includes('/api/frb/macquart'));
        const haloCall = calls.find((c) => c.url.includes('/api/frb/halo-profile'));
        assert.ok(mqCall, 'dirty macquart request must not be dropped when halo slider moves');
        assert.ok(haloCall, 'halo request must fire');
        assert.equal(mqCall.body.f_d, 0.96);
        assert.equal(haloCall.body.log_m200c, 14.8);
        assert.equal(haloCall.body.freq_ghz, 0.4);

        modal.destroy();
      } finally {
        globalThis.fetch = realFetch;
      }
    });
  });

  it('aborts in-flight requests on close, marks dirty to refetch on reopen, and escapes errors/XSS safely', async () => {
    await withDom(async ({ document }) => {
      const realFetch = globalThis.fetch;
      let mqSignal: AbortSignal | undefined;
      let callCount = 0;
      const notifications: Array<{ msg: string; sub?: string }> = [];

      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/api/frb/macquart')) {
          callCount += 1;
          if (callCount === 1) {
            mqSignal = init?.signal ?? undefined;
            return new Promise<Response>(() => {});
          }
          if (callCount === 2) {
            return new Response(
              JSON.stringify(
                makeMacquartPayload({
                  dm_cosmic_z1: Number.NaN,
                  posterior: {
                    n_igm: 1,
                    n_cgm: 1,
                    f_igm_axis: [0.5],
                    f_cgm_axis: [0.2],
                    grid: [Number.NaN],
                    level_68: 0,
                    level_95: 0,
                    f_igm_med: 0.5,
                    f_igm_p16: 0.4,
                    f_igm_p84: 0.6,
                    f_cgm_med: 0.2,
                    f_cgm_p16: 0.1,
                    f_cgm_p84: 0.3,
                    f_d_med: 0.7,
                    f_d_p16: 0.6,
                    f_d_p84: 0.8,
                    f_stars_ism_med: 0.3,
                    n_frbs_used: 1,
                    flimflam_dr1: null,
                    connor25: null,
                  },
                  catalog: [
                    {
                      name: '<img src=x onerror=alert(1)>',
                      survey: 'Macquart+20',
                      z: 0.4,
                      dm_obs: Number.POSITIVE_INFINITY,
                      dm_mw_ism: 30,
                      dm_mw_halo: 40,
                      dm_ext: 420,
                      rm_rad_m2: -50,
                      tau_sc_ms: 0.1,
                      freq_ghz_ref: 1.0,
                      log_mhalo_fg: null,
                      impact_kpc: null,
                      reference: '<b>BadRef</b>',
                    },
                  ],
                }),
              ),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            );
          }
          throw new Error('boom <img src=x onerror=alert(2)>\u0007');
        }
        return new Response(JSON.stringify(makeHaloPayload()), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }) as typeof fetch;

      try {
        const modal = new FrbTomographyModal({
          onNotify: (msg, sub) => notifications.push({ msg, sub }),
        });
        document.body.appendChild(modal.el);
        modal.open();
        assert.equal(mqSignal?.aborted, false);

        // Close mid-flight -> abort signal fired and reopening triggers a fresh fetch
        modal.close({ silent: true });
        assert.equal(mqSignal?.aborted, true);

        modal.open();
        await flushMicrotasks(10);
        assert.equal(callCount, 2, 'reopening after mid-flight abort must refetch Macquart data');

        // Verify XSS payload escaped and NaN/Infinity never leak into DOM
        const catalogBody = modal.el.querySelector('[data-slot="catalog-table-body"]')!;
        assert.equal(catalogBody.querySelector('img'), null);
        assert.equal(catalogBody.querySelector('b'), null);
        assert.match(catalogBody.textContent ?? '', /<img src=x onerror=alert\(1\)>/);
        const kpisText = modal.el.querySelector('[data-slot="macquart-kpis"]')?.textContent ?? '';
        assert.doesNotMatch(kpisText, /NaN|Infinity/);

        // Switch across all tabs and draw onto stub canvas with degenerate posterior / non-finite values
        for (const tab of ['halo', 'partition', 'catalog', 'macquart'] as const) {
          modal.el.querySelector<HTMLButtonElement>(`[data-tab="${tab}"]`)?.click();
          await new Promise((r) => setTimeout(r, 15));
        }

        // Hover over 0x0 canvas rect does not throw
        const mqCanvas = modal.el.querySelector<HTMLCanvasElement>('[data-canvas="macquart"]')!;
        mqCanvas.dispatchEvent(new MouseEvent('mousemove', { clientX: 10, clientY: 10, bubbles: true }));

        // Trigger safe error rendering with control char + HTML markup
        const fdSlider = modal.el.querySelector<HTMLInputElement>('[data-slider="f_d"]')!;
        fdSlider.value = '0.75';
        fdSlider.dispatchEvent(new Event('input', { bubbles: true }));
        await new Promise((r) => setTimeout(r, 140));
        await flushMicrotasks(8);
        const statusLeft = modal.el.querySelector('[data-slot="status-left"]')!;
        assert.equal(statusLeft.querySelector('img'), null);
        assert.equal((statusLeft.textContent ?? '').includes('\u0007'), false);
        assert.match(statusLeft.textContent ?? '', /boom/);

        modal.destroy();
        assert.equal(notifications.length, 0);
      } finally {
        globalThis.fetch = realFetch;
      }
    });
  });

  it('falls back safely when BibTeX clipboard copy rejects and skips notify on malformed export', async () => {
    await withDom(async ({ document }) => {
      const realFetch = globalThis.fetch;
      const origClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
      const notifications: Array<{ msg: string; sub?: string }> = [];
      let exportCount = 0;

      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          writeText: async () => {
            throw new Error('denied');
          },
        },
      });

      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/api/frb/export')) {
          exportCount += 1;
          if (exportCount === 1) {
            return new Response(
              JSON.stringify({ count: 2, csv: 'a,b\n1,2\n', latex: '% tex', bibtex: '@article{m20}' }),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            );
          }
          return new Response(JSON.stringify({ count: 0, csv: '', latex: '', bibtex: '' }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response(
          JSON.stringify(url.includes('halo-profile') ? makeHaloPayload() : makeMacquartPayload()),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }) as typeof fetch;

      try {
        const modal = new FrbTomographyModal({
          onNotify: (msg, sub) => notifications.push({ msg, sub }),
        });
        document.body.appendChild(modal.el);
        modal.open('catalog');
        await flushMicrotasks(8);

        modal.el.querySelector<HTMLButtonElement>('[data-action="copy-bibtex"]')?.click();
        await flushMicrotasks(10);
        assert.equal(notifications.length, 1);
        assert.match(notifications[0].msg, /BibTeX/);

        modal.el.querySelector<HTMLButtonElement>('[data-action="export-csv"]')?.click();
        await flushMicrotasks(10);
        assert.equal(notifications.length, 2);
        assert.equal(notifications[1].msg, 'FRB export failed');

        modal.destroy();
      } finally {
        globalThis.fetch = realFetch;
        if (origClipboard) {
          Object.defineProperty(navigator, 'clipboard', origClipboard);
        } else {
          delete (navigator as unknown as Record<string, unknown>).clipboard;
        }
      }
    });
  });
});

describe('GalacticDynamicsModal hardening (ARIA, lifecycle, bounds, XSS, malformed data)', () => {
  it('wires dialog/tablist/tabpanel ARIA, Escape dismissal, drag-safe backdrop guard, and destroy idempotency', async () => {
    await withDom(async ({ document }) => {
      const realFetch = globalThis.fetch;
      globalThis.fetch = (async () =>
        new Response(JSON.stringify(makeGalDynPayload()), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })) as typeof fetch;

      try {
        const modal = new GalacticDynamicsModal();
        document.body.appendChild(modal.el);

        assert.equal(modal.el.getAttribute('aria-hidden'), 'true');
        const tabs = Array.from(modal.el.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
        assert.equal(tabs.length, 4);
        for (const tab of tabs) {
          const panelId = tab.getAttribute('aria-controls');
          assert.ok(panelId, 'each tab must declare aria-controls');
          const panel = modal.el.querySelector(`#${panelId}`);
          assert.equal(panel?.getAttribute('role'), 'tabpanel');
          assert.equal(panel?.getAttribute('aria-labelledby'), tab.id);
        }

        modal.open();
        await flushMicrotasks(8);
        assert.equal(modal.isOpen(), true);
        assert.equal(modal.el.getAttribute('aria-hidden'), 'false');

        // Roving tablist keyboard navigation
        tabs[0].focus();
        tabs[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
        assert.equal(tabs[3].getAttribute('aria-selected'), 'true');
        assert.equal(tabs[3].getAttribute('tabindex'), '0');

        // Drag from inside card to backdrop must NOT close
        const card = modal.el.querySelector<HTMLElement>('.gal-dyn-card')!;
        card.dispatchEvent(new MouseEvent('pointerdown', { button: 0, bubbles: true }));
        modal.el.dispatchEvent(new MouseEvent('click', { button: 0, bubbles: true }));
        assert.equal(modal.isOpen(), true);

        // Escape closes modal
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        assert.equal(modal.isOpen(), false);
        assert.equal(modal.el.getAttribute('aria-hidden'), 'true');

        modal.destroy();
        modal.destroy();
        modal.open();
        assert.equal(modal.isOpen(), false);
        assert.equal(modal.el.getAttribute('aria-hidden'), 'true');
      } finally {
        globalThis.fetch = realFetch;
      }
    });
  });

  it('rejects non-finite slider inputs, clamps out-of-range bounds, and ignores prototype presets', async () => {
    await withDom(async ({ document }) => {
      const realFetch = globalThis.fetch;
      const payloads: Array<Record<string, unknown>> = [];
      globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
        if (init?.body) {
          payloads.push(JSON.parse(String(init.body)) as Record<string, unknown>);
        }
        return new Response(JSON.stringify(makeGalDynPayload()), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }) as typeof fetch;

      try {
        const modal = new GalacticDynamicsModal();
        document.body.appendChild(modal.el);
        modal.open();
        await flushMicrotasks(8);
        payloads.length = 0;

        const qzSlider = modal.el.querySelector<HTMLInputElement>('[data-slider="qz"]')!;
        const vySlider = modal.el.querySelector<HTMLInputElement>('[data-slider="vy0"]')!;
        const mprogSlider = modal.el.querySelector<HTMLInputElement>('[data-slider="mprog"]')!;
        const qzVal = overrideInputValue(qzSlider, '1.00');
        const vyVal = overrideInputValue(vySlider, '-215');
        const mprogVal = overrideInputValue(mprogSlider, '4.30');

        // Non-finite inputs ignored directly by our JS guard
        qzVal.set('NaN');
        qzSlider.dispatchEvent(new Event('input', { bubbles: true }));
        assert.equal(modal.el.querySelector('[data-val="qz"]')?.textContent, '1.00');
        qzVal.set('Infinity');
        qzSlider.dispatchEvent(new Event('input', { bubbles: true }));
        assert.equal(modal.el.querySelector('[data-val="qz"]')?.textContent, '1.00');

        // Out-of-bounds clamped
        qzVal.set('9.0');
        qzSlider.dispatchEvent(new Event('input', { bubbles: true }));
        assert.equal(qzVal.get(), '1.4');
        vyVal.set('-999');
        vySlider.dispatchEvent(new Event('input', { bubbles: true }));
        assert.equal(vyVal.get(), '-320');
        mprogVal.set('1.0');
        mprogSlider.dispatchEvent(new Event('input', { bubbles: true }));
        assert.equal(mprogVal.get(), '3.5');

        // Prototype preset key ignored
        const sel = modal.el.querySelector<HTMLSelectElement>('[data-slot="preset-select"]')!;
        overrideInputValue(sel as unknown as HTMLInputElement, 'toString');
        sel.dispatchEvent(new Event('change', { bubbles: true }));

        await new Promise((r) => setTimeout(r, 120));
        await flushMicrotasks(8);
        assert.equal(payloads.length, 1);
        assert.equal(payloads[0].halo_qz, 1.4);
        assert.equal(payloads[0].vy0_kms, -320);
        assert.equal(payloads[0].m_prog_msun, Math.pow(10, 3.5));
        assert.equal(payloads[0].preset, 'gd1_stream');

        modal.destroy();
      } finally {
        globalThis.fetch = realFetch;
      }
    });
  });

  it('aborts in-flight integration on close, refetches on reopen, guards malformed responses and XSS', async () => {
    await withDom(async ({ document }) => {
      const realFetch = globalThis.fetch;
      let firstSignal: AbortSignal | undefined;
      let callCount = 0;
      const notifications: Array<{ msg: string; sub?: string }> = [];

      globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
        callCount += 1;
        if (callCount === 1) {
          firstSignal = init?.signal ?? undefined;
          return new Promise<Response>(() => {});
        }
        if (callCount === 2) {
          return new Response(
            JSON.stringify(
              makeGalDynPayload({
                diagnostics: {
                  ...makeGalDynPayload().diagnostics,
                  r_peri_kpc: Number.NaN,
                  r_apo_kpc: Number.POSITIVE_INFINITY,
                  energy_kms2: Number.NaN,
                  lz_kpc_kms: -0,
                },
                orbit_points: [
                  {
                    t_gyr: Number.NaN,
                    x_kpc: 1,
                    y_kpc: 2,
                    z_kpc: 3,
                    r_cyl_kpc: 2.2,
                    r_sph_kpc: 3.7,
                    vx_kms: 0,
                    vy_kms: 0,
                    vz_kms: 0,
                    energy_kms2: 0,
                    lz_kpc_kms: 0,
                    rel_energy_err: Number.NaN,
                  },
                ],
                gaia_benchmarks: [
                  {
                    id: 'bad-bm',
                    name: '<img src=x onerror=alert(1)>',
                    category: '<b>Bad</b>',
                    preset_id: 'toString',
                    x0_kpc: Number.NaN,
                    y0_kpc: 0,
                    z0_kpc: 0,
                    vx0_kms: 0,
                    vy0_kms: 0,
                    vz0_kms: 0,
                    r_peri_kpc: 5,
                    r_apo_kpc: 10,
                    eccentricity: Number.NaN,
                    z_max_kpc: 2,
                    energy_kms2: Number.NaN,
                    lz_kpc_kms: -500,
                    v_phi_kms: -100,
                    v_perp_kms: 50,
                    m_prog_msun: 1e4,
                    reference: 'Ref',
                  },
                ],
              }),
            ),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response(JSON.stringify({ invalid: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }) as typeof fetch;

      try {
        const modal = new GalacticDynamicsModal({
          onNotify: (msg, sub) => notifications.push({ msg, sub }),
        });
        document.body.appendChild(modal.el);
        modal.open();
        assert.equal(firstSignal?.aborted, false);

        // Close mid-flight -> abort and refetch on reopen
        modal.close({ silent: true });
        assert.equal(firstSignal?.aborted, true);

        modal.open();
        await flushMicrotasks(10);
        assert.equal(callCount, 2, 'reopening after mid-flight abort must refetch integration data');

        // Verify XSS escaped and NaN/Infinity never leak into KPIs or benchmark table
        const kpiText = modal.el.querySelector('[data-slot="kpi-strip"]')?.textContent ?? '';
        assert.doesNotMatch(kpiText, /NaN|Infinity/);
        const benchBody = modal.el.querySelector('[data-slot="bench-table-body"]')!;
        assert.equal(benchBody.querySelector('img'), null);
        assert.equal(benchBody.querySelector('b'), null);
        assert.match(benchBody.textContent ?? '', /<img src=x onerror=alert\(1\)>/);

        // Draw all 4 tabs with non-finite fields present
        for (const tab of ['gaia', 'rotation', 'catalog', 'orbit'] as const) {
          modal.el.querySelector<HTMLButtonElement>(`[data-tab="${tab}"]`)?.click();
          await new Promise((r) => setTimeout(r, 15));
        }

        // Non-Element (Text node) click target inside benchTableBodyEl does not throw
        const textNode = document.createTextNode('label');
        benchBody.appendChild(textNode);
        textNode.dispatchEvent(new Event('click', { bubbles: true }));

        // Malformed payload (missing diagnostics) triggers safe error notification
        const qzSlider = modal.el.querySelector<HTMLInputElement>('[data-slider="qz"]')!;
        qzSlider.value = '1.10';
        qzSlider.dispatchEvent(new Event('input', { bubbles: true }));
        await new Promise((r) => setTimeout(r, 120));
        await flushMicrotasks(8);
        assert.equal(notifications.length, 1);
        assert.equal(notifications[0].msg, 'Galactic Dynamics API Error');
        assert.equal(modal.el.querySelector('[data-slot="status"]')?.textContent, 'Error');

        modal.destroy();
      } finally {
        globalThis.fetch = realFetch;
      }
    });
  });

  it('rejects top-level array payloads, skips null array elements, avoids -0, and handles extreme coordinates', async () => {
    await withDom(async ({ document }) => {
      const realFetch = globalThis.fetch;
      let frbReq = 0;

      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/api/frb/macquart')) {
          frbReq += 1;
          if (frbReq === 2) {
            return new Response(JSON.stringify(['not', 'an', 'object']), {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            });
          }
          const base = makeMacquartPayload();
          return new Response(
            JSON.stringify({
              ...base,
              curve: [null, ...base.curve],
              pdf_curve: [null, ...base.pdf_curve],
              catalog: [null, ...base.catalog],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.includes('/api/frb/halo-profile')) {
          const halo = makeHaloPayload();
          return new Response(
            JSON.stringify({
              ...halo,
              snapshot_curve: {
                ...halo.snapshot_curve,
                bins: [null, ...halo.snapshot_curve.bins],
              },
              regime_curves: [null, ...halo.regime_curves],
              observed_foreground_points: [null, ...halo.observed_foreground_points],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        const gd = makeGalDynPayload({
          diagnostics: {
            ...makeGalDynPayload().diagnostics,
            lz_kpc_kms: -0.01,
          },
          orbit_points: [
            null,
            {
              ...makeGalDynPayload().orbit_points[0],
              x_kpc: 1e308,
              y_kpc: -1e308,
              z_kpc: 1e308,
              r_cyl_kpc: 1e308,
            },
          ],
          stream_particles: [null, ...makeGalDynPayload().stream_particles],
          gaia_benchmarks: [
            null,
            {
              ...makeGalDynPayload().gaia_benchmarks[0],
              lz_kpc_kms: -0.01,
              v_phi_kms: -0.01,
            },
          ],
        });
        return new Response(JSON.stringify(gd), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }) as typeof fetch;

      try {
        const frbModal = new FrbTomographyModal();
        document.body.appendChild(frbModal.el);
        frbModal.open();
        await flushMicrotasks(8);
        frbModal.el.querySelector<HTMLButtonElement>('[data-tab="halo"]')?.click();
        await flushMicrotasks(8);

        const fdSlider = frbModal.el.querySelector<HTMLInputElement>('[data-slider="f_d"]')!;
        fdSlider.value = '0.80';
        fdSlider.dispatchEvent(new Event('input', { bubbles: true }));
        await new Promise((r) => setTimeout(r, 140));
        await flushMicrotasks(8);
        assert.match(
          frbModal.el.querySelector('[data-slot="status-left"]')?.textContent ?? '',
          /Invalid Macquart response payload/,
        );
        frbModal.destroy();

        const gdModal = new GalacticDynamicsModal();
        document.body.appendChild(gdModal.el);
        gdModal.open();
        await flushMicrotasks(8);
        const kpiText = gdModal.el.querySelector('[data-slot="kpi-strip"]')?.textContent ?? '';
        const benchText = gdModal.el.querySelector('[data-slot="bench-table-body"]')?.textContent ?? '';
        assert.equal(kpiText.includes('\u22120'), false);
        assert.equal(kpiText.includes('-0'), false);
        assert.equal(benchText.includes('\u22120'), false);
        assert.equal(benchText.includes('-0'), false);
        gdModal.destroy();
      } finally {
        globalThis.fetch = realFetch;
      }
    });
  });
});
