import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { StarforgeGmcModal, type StarforgeTabId } from '../components/StarforgeGmcModal';
import { LyaMcrtModal, type LyaMcrtTabId } from '../components/LyaMcrtModal';
import { store } from '../state/store';
import { withDom } from '../test/domHarness';

const OPEN_SCRIPT = String.fromCharCode(60) + 'script>';
const CLOSE_SCRIPT = String.fromCharCode(60) + '/script>';

function makeJsonResponse(body: unknown, ok = true, status = 200): Response {
  return {
    ok,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response;
}

function makeStarforgePayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    preset: {
      id: 'm2e4_fiducial',
      label: 'M2e4 Fiducial',
      short_label: 'M2e4',
      description: `Safe desc ${OPEN_SCRIPT}alert(1)${CLOSE_SCRIPT}`,
      reference: 'Grudic+21',
      m_cloud_msun: 2e4,
      r_cloud_pc: 10,
      mass_res_msun: 1e-3,
      min_spatial_res_au: 10,
      alpha_vir_initial: 2.0,
      sigma_1d_kms: 1.8,
      t_gas_k: 10,
      t_dust_k: 10,
      z_solar: 1.0,
      b_field_ug: 10,
      mu_magnetic: 4.2,
      jets_enabled: true,
      radiation_enabled: true,
      winds_enabled: true,
      supernovae_enabled: true,
      sfe_final: 0.08,
      imf_peak_msun: 0.2,
      imf_sigma_dex: 0.55,
      imf_high_slope: -1.35,
      npdf_sigma_ln: 1.4,
      npdf_powerlaw_alpha: 1.8,
      t_ff_myr: 4.5,
    },
    t_over_tff: 1.25,
    t_myr: 5.6,
    sfe_current: 0.04,
    scale_ladder: [
      {
        tier_id: 'gmc',
        label: `GMC ${OPEN_SCRIPT}x${CLOSE_SCRIPT}`,
        spatial_range: '10 AU - 20 pc',
        mass_resolution: '1e-3 Msun',
        suites: ['STARFORGE'],
        physics_focus: 'Star formation',
        is_starforge: true,
      },
    ],
    schema_inspection: {
      detected_code: 'GIZMO',
      is_starforge_schema: true,
      length_unit_label: 'pc',
      mass_unit_label: 'Msun',
      velocity_unit_label: 'km/s',
      part_type0_resolved: ['PartType0/Density'],
      part_type5_resolved: ['PartType5/Masses'],
      missing_optional_fields: [],
      schema_completeness_pct: 100,
      notes: 'ok',
    },
    column_map: {
      grid_size: 4,
      half_extent_pc: 10,
      pixel_size_pc: 5,
      pixel_size_au: 1000,
      log10_nh2_min: 20,
      log10_nh2_max: 23,
      mean_log10_nh2: 21.5,
      mean_sigma_msun_pc2: 120,
      log10_nh2_grid: Array.from({ length: 16 }, (_, i) => 20 + i * 0.2),
    },
    sinks: [
      {
        particle_id: 1,
        x_pc: 0.2,
        y_pc: -0.1,
        z_pc: 0,
        mass_msun: 12.0,
        age_myr: 0.4,
        stage: 'massive_o_star',
        proto_stellar_stage_code: 3,
        luminosity_lsun: 1e4,
        mdot_msun_yr: 1e-5,
        jet_active: true,
        jet_axis_2d: [0.6, 0.8],
        jet_length_pc: 0.5,
        jet_momentum_rate_msun_kms_myr: 10,
        ionizing_q0_s1: 1e48,
      },
    ],
    imf: {
      n_stars_total: 420,
      m_stars_total_msun: 800,
      m_peak_msun: 0.22,
      m_median_msun: 0.35,
      m_mean_msun: 0.9,
      m_max_msun: 18.0,
      high_mass_slope_gamma: -1.32,
      ks_d_chabrier05: 0.04,
      ks_p_chabrier05: 0.72,
      chi2_red_chabrier05: 1.05,
      ks_d_kroupa01: 0.06,
      ks_p_kroupa01: 0.48,
      chi2_red_kroupa01: 1.2,
      bins: [
        { log10_m_center: -1, m_msun: 0.1, count: 10, dn_dlogm: 1, pdf_sim: 0.3, pdf_err: 0.05, pdf_chabrier05: 0.35, pdf_kroupa01: 0.3 },
        { log10_m_center: 0, m_msun: 1, count: 20, dn_dlogm: 2, pdf_sim: 0.5, pdf_err: 0.06, pdf_chabrier05: 0.48, pdf_kroupa01: 0.5 },
        { log10_m_center: 1, m_msun: 10, count: 2, dn_dlogm: 0.2, pdf_sim: 0.04, pdf_err: 0.02, pdf_chabrier05: 0.05, pdf_kroupa01: 0.04 },
      ],
    },
    npdf: {
      sigma_ln_sigma: 1.35,
      mu_ln_sigma: -0.2,
      powerlaw_alpha: 1.85,
      transition_log10_nh2: 22.1,
      dense_mass_fraction_1e22: 0.18,
      inferred_mach_sonic: 8.5,
      bins: [
        { log10_nh2_cm2: 20.5, s_ln_sigma: -1, pdf_sim: 0.2, pdf_lognormal: 0.19, pdf_powerlaw: null },
        { log10_nh2_cm2: 21.5, s_ln_sigma: 0, pdf_sim: 0.5, pdf_lognormal: 0.48, pdf_powerlaw: null },
        { log10_nh2_cm2: 22.5, s_ln_sigma: 1, pdf_sim: 0.08, pdf_lognormal: 0.04, pdf_powerlaw: 0.075 },
      ],
    },
    virial: {
      alpha_vir: 1.9,
      virial_regime: 'Bound collapsing',
      sigma_1d_kms: 1.8,
      sigma_3d_kms: 3.1,
      c_s_kms: 0.2,
      v_alfven_kms: 0.6,
      mach_sonic: 9.0,
      mach_alfven: 3.0,
      t_ff_myr: 4.5,
      t_cross_myr: 5.5,
      jeans_mass_msun: 12.0,
      e_kin_erg: 1e47,
      e_grav_abs_erg: 1.2e47,
      e_mag_erg: 3e46,
      e_th_erg: 2e45,
      mean_nh2_cm3: 240,
      mean_sigma_msun_pc2: 120,
    },
    sfe_timeline: [
      { t_over_tff: 0.4, t_myr: 1.8, sfe: 0.005, sfe_per_tff: 0.01, m_star_msun: 100, n_stars: 50, alpha_vir: 2.0, p_dot_jet_msun_kms_myr: 1, log10_q0_ionizing_s1: 45, f_hii_ionized: 0.0 },
      { t_over_tff: 1.25, t_myr: 5.6, sfe: 0.04, sfe_per_tff: 0.03, m_star_msun: 800, n_stars: 420, alpha_vir: 1.9, p_dot_jet_msun_kms_myr: 10, log10_q0_ionizing_s1: 48, f_hii_ionized: 0.1 },
    ],
    feedback: {
      total_momentum_msun_kms: 1e4,
      cloud_binding_momentum_msun_kms: 2e4,
      dispersal_ratio: 0.5,
      p_dot_jet_msun_kms_myr: 120,
      total_q0_ionizing_s1: 1e48,
      log10_q0_ionizing_s1: 48.0,
      total_l_bol_lsun: 2e4,
      f_hii_ionized: 0.12,
      n_supernovae: 0,
      channels: [
        { id: 'jets', label: 'Jets', active: true, momentum_rate_msun_kms_myr: 120, cumulative_momentum_msun_kms: 5000, momentum_share_pct: 55, energy_erg: 1e46, physical_role: 'Outflow momentum' },
      ],
    },
    data_guide: {
      attribution_cc_by_4: 'CC-BY 4.0',
      license: 'CC-BY 4.0',
      docs_url: 'javascript:alert(1)',
      archives: ['Flatiron'],
      python_snippet: 'pip install starforge-tools',
      byo_hdf5_note: 'Local HDF5 supported',
      primary_citations: ['Grudic+21'],
    },
    provenance: 'synthetic-test',
    elapsed_ms: 4.2,
    ...overrides,
  };
}

function makeLyaResult(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    mode: 'shell',
    source_label: `Outflow ${OPEN_SCRIPT}bad${CLOSE_SCRIPT}`,
    log_nhi: 19.5,
    temp_k: 10000,
    v_exp_kms: 150,
    tau_dust: 0.25,
    dust_albedo: 0.32,
    sigma_i_kms: 45,
    clump_covering_factor: 1.0,
    r_halo_kpc: 42,
    redshift: 2.5,
    tau0_line_center: 1.5e6,
    voigt_a: 4.7e-4,
    a_tau0: 705,
    x_crit: 6.2,
    n_photons: 4000,
    n_escaped: 3200,
    n_absorbed_dust: 800,
    f_esc_lya: 0.8,
    mean_n_scat: 1200,
    median_n_scat: 950,
    max_n_scat: 18000,
    velocity_kms: [-400, -200, 0, 200, 400],
    flux_norm: [0.1, 0.35, 0.02, 1.0, 0.2],
    intrinsic_flux_norm: [0.0, 0.1, 1.0, 0.1, 0.0],
    v_blue_kms: -190,
    v_red_kms: 210,
    delta_v_peak_kms: 400,
    neufeld_delta_v_kms: 380,
    blue_to_red_ratio: 0.35,
    fwhm_kms: 160,
    f_esc_lyc_proxy: 0.03,
    lyc_regime: `Low leakage ${OPEN_SCRIPT}x${CLOSE_SCRIPT}`,
    sb_profile: [
      { r_in_kpc: 0, r_mid_kpc: 5, r_out_kpc: 10, sb_1e18_cgs: 2.0, log10_sb_cgs: -17.7, log10_sb_fit: -17.8, photon_count: 500 },
      { r_in_kpc: 10, r_mid_kpc: 15, r_out_kpc: 20, sb_1e18_cgs: 0.5, log10_sb_cgs: -18.3, log10_sb_fit: -18.4, photon_count: 200 },
    ],
    halo_scale_length_kpc: 5.8,
    scattering_histogram: [
      { log_n_min: 0, log_n_mid: 1, log_n_max: 2, count: 100, fraction: 0.25 },
      { log_n_min: 2, log_n_mid: 3, log_n_max: 4, count: 300, fraction: 0.75 },
    ],
    sample_trajectories: [
      { photon_id: 1, outcome: 'escaped', n_scatterings: 120, v_initial_kms: 10, v_final_kms: 220, r_escape_kpc: 8, v_history_kms: [10, -40, 120, 220] },
    ],
    elapsed_ms: 8.7,
    ...overrides,
  };
}

describe('StarforgeGmcModal hardening', () => {
  it('enforces ARIA relationships, Escape close, drag-out backdrop guard, and allowlists', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      globalThis.fetch = (async () => makeJsonResponse(makeStarforgePayload())) as typeof fetch;
      try {
        const modal = new StarforgeGmcModal();
        document.body.appendChild(modal.el);

        assert.equal(modal.el.getAttribute('aria-hidden'), 'true');
        const tabs = Array.from(modal.el.querySelectorAll<HTMLButtonElement>('[data-sfg-tab]'));
        assert.equal(tabs.length, 4);
        for (const tab of tabs) {
          const ctrl = tab.getAttribute('aria-controls');
          assert.ok(ctrl, 'tab must specify aria-controls');
          const pane = modal.el.querySelector(`#${ctrl}`);
          assert.ok(pane, `tabpanel #${ctrl} must exist`);
          assert.equal(pane.getAttribute('role'), 'tabpanel');
          assert.equal(pane.getAttribute('aria-labelledby'), tab.id);
        }

        // Invalid preset ignored on open
        modal.open('nonexistent_preset');
        assert.equal(modal.el.getAttribute('aria-hidden'), 'false');
        assert.equal(
          modal.el.querySelector<HTMLSelectElement>('[data-slot="sfg-preset"]')?.value,
          'm2e4_fiducial',
        );

        // Unknown tab ignored
        modal.setActiveTab('bogus' as StarforgeTabId);
        assert.equal(modal.el.querySelector('[data-sfg-pane="map"]')?.getAttribute('aria-hidden'), 'false');

        modal.setActiveTab('imf');
        assert.equal(modal.el.querySelector('[data-sfg-pane="map"]')?.getAttribute('aria-hidden'), 'true');
        assert.equal(modal.el.querySelector('[data-sfg-pane="imf"]')?.getAttribute('aria-hidden'), 'false');

        // Drag starting inside dialog and released on backdrop must NOT close
        const dialog = modal.el.querySelector<HTMLElement>('[data-sfg-dialog]')!;
        dialog.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 }));
        modal.el.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, button: 0 }));
        modal.el.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0 }));
        assert.equal(modal.isOpen(), true, 'drag-out click must not close modal');

        // Escape key closes modal via ModalFocusTrap
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        assert.equal(modal.isOpen(), false, 'Escape must close StarforgeGmcModal');
        assert.equal(modal.el.getAttribute('aria-hidden'), 'true');

        // Genuine backdrop click closes modal
        modal.open('m2e5_massive');
        assert.equal(modal.isOpen(), true);
        modal.el.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 }));
        modal.el.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, button: 0 }));
        modal.el.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0 }));
        assert.equal(modal.isOpen(), false, 'direct backdrop click must close modal');

        modal.destroy();
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });

  it('clamps epoch slider, rejects invalid selects, blocks unsafe URLs/XSS, and tolerates NaN/Inf/empty payloads', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      const bodies: Array<Record<string, unknown>> = [];
      let nextPayload: unknown = makeStarforgePayload();
      globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
        if (typeof init?.body === 'string') bodies.push(JSON.parse(init.body));
        return makeJsonResponse(nextPayload);
      }) as typeof fetch;

      try {
        const modal = new StarforgeGmcModal();
        document.body.appendChild(modal.el);
        modal.open();
        await new Promise((r) => setTimeout(r, 10));

        // XSS & unsafe docs_url blocked
        const html = modal.el.innerHTML;
        assert.ok(!html.includes(OPEN_SCRIPT), 'script tag must be escaped');
        assert.ok(!html.includes('href="javascript:'), 'javascript: URL must be blocked');

        // Invalid preset & colormap select values reverted
        const presetSel = modal.el.querySelector<HTMLSelectElement>('[data-slot="sfg-preset"]')!;
        presetSel.value = 'invalid_preset';
        presetSel.dispatchEvent(new Event('change', { bubbles: true }));
        assert.equal(presetSel.value, 'm2e4_fiducial');

        const cmapSel = modal.el.querySelector<HTMLSelectElement>('[data-slot="sfg-cmap"]')!;
        cmapSel.value = 'neon_rainbow';
        cmapSel.dispatchEvent(new Event('change', { bubbles: true }));
        assert.equal(cmapSel.value, 'inferno');

        // Epoch slider clamps out-of-bounds and ignores non-finite values
        const slider = modal.el.querySelector<HTMLInputElement>('[data-slot="sfg-epoch"]')!;
        const valEl = modal.el.querySelector<HTMLElement>('[data-slot="sfg-epoch-val"]')!;
        slider.value = '99';
        slider.dispatchEvent(new Event('input', { bubbles: true }));
        assert.equal(valEl.textContent, '2.20');
        // Bypass native range midpoint coercion to test our non-finite guard directly
        Object.defineProperty(slider, 'value', { configurable: true, get: () => 'NaN', set: () => {} });
        slider.dispatchEvent(new Event('input', { bubbles: true }));
        assert.equal(valEl.textContent, '2.20');
        delete (slider as { value?: string }).value;
        // Wait for debounce fire
        await new Promise((r) => setTimeout(r, 130));
        assert.equal(bodies[bodies.length - 1]?.t_over_tff, 2.2);

        // NaN / Infinity / malformed / empty arrays payload must not throw or leak raw NaN/Infinity
        nextPayload = makeStarforgePayload({
          elapsed_ms: Number.NaN,
          sfe_current: Number.POSITIVE_INFINITY,
          t_myr: Number.NaN,
          t_over_tff: Number.NaN,
          column_map: {
            grid_size: 0,
            half_extent_pc: 0,
            pixel_size_pc: 0,
            pixel_size_au: 0,
            log10_nh2_min: Number.NaN,
            log10_nh2_max: Number.NaN,
            mean_log10_nh2: Number.NaN,
            mean_sigma_msun_pc2: Number.NaN,
            log10_nh2_grid: [],
          },
          sinks: [{ particle_id: 9, x_pc: Number.NaN, y_pc: 0, mass_msun: -1, stage: 'massive_o_star', jet_active: true, jet_axis_2d: [], jet_length_pc: Number.NaN }],
          imf: { ...(makeStarforgePayload().imf as object), m_peak_msun: Number.NaN, bins: [] },
          npdf: { ...(makeStarforgePayload().npdf as object), sigma_ln_sigma: Number.NaN, bins: [] },
          virial: { ...(makeStarforgePayload().virial as object), alpha_vir: Number.NaN, e_kin_erg: Number.POSITIVE_INFINITY },
          sfe_timeline: [],
          feedback: { ...(makeStarforgePayload().feedback as object), dispersal_ratio: Number.NaN, channels: [] },
        });
        slider.value = '0.50';
        slider.dispatchEvent(new Event('input', { bubbles: true }));
        await new Promise((r) => setTimeout(r, 130));

        const kpiText = modal.el.querySelector('[data-slot="sfg-kpi-strip"]')?.textContent ?? '';
        assert.ok(!kpiText.includes('NaN'), 'KPI strip must not display NaN');
        assert.ok(!kpiText.includes('Infinity'), 'KPI strip must not display Infinity');

        // Exercise every tab draw & degenerate hover cleanly
        for (const tab of ['map', 'imf', 'npdf', 'sfe'] as const) {
          modal.setActiveTab(tab);
          await new Promise((r) => setTimeout(r, 15));
        }
        const mapCanvas = modal.el.querySelector<HTMLCanvasElement>('[data-slot="sfg-map-canvas"]')!;
        mapCanvas.dispatchEvent(new MouseEvent('mousemove', { clientX: 50, clientY: 50 }));
        mapCanvas.dispatchEvent(new MouseEvent('mouseleave'));

        modal.destroy();
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });

  it('handles HTTP errors safely, aborts export on close, and guards post-destroy calls', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      const notices: Array<[string, string | undefined]> = [];
      let fetchCount = 0;
      const signals: AbortSignal[] = [];

      globalThis.fetch = ((_url: unknown, init?: RequestInit) => {
        fetchCount += 1;
        if (init?.signal) signals.push(init.signal);
        if (fetchCount === 1) {
          return Promise.resolve(makeJsonResponse({ error: 'boom' }, false, 500));
        }
        return new Promise<Response>(() => {});
      }) as typeof fetch;

      try {
        const modal = new StarforgeGmcModal({ onNotify: (m, s) => notices.push([m, s]) });
        document.body.appendChild(modal.el);
        modal.open();
        await new Promise((r) => setTimeout(r, 15));

        const statusEl = modal.el.querySelector<HTMLElement>('[data-slot="sfg-status"]')!;
        assert.equal(statusEl.textContent, 'Error');
        assert.equal(statusEl.getAttribute('data-state'), 'error');
        assert.equal(notices[0]?.[0], 'STARFORGE GMC request failed');

        // Trigger export, then close -> export fetch must be aborted
        modal.el.querySelector<HTMLButtonElement>('[data-sfg-export="latex"]')?.click();
        assert.equal(signals.length, 2);
        modal.close({ silent: true });
        assert.equal(signals[1].aborted, true, 'close() must abort in-flight export request');

        // destroy() via dispose() alias prevents reopen
        const countBefore = fetchCount;
        modal.dispose();
        modal.open();
        assert.equal(modal.isOpen(), false, 'open() after destroy() must be a no-op');
        assert.equal(fetchCount, countBefore, 'open() after destroy() must not fetch');
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });
});

describe('LyaMcrtModal hardening', () => {
  it('enforces ARIA relationships, Escape close, drag-out backdrop guard, and allowlists', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      globalThis.fetch = (async (url: unknown) => {
        if (String(url).includes('benchmarks')) {
          return makeJsonResponse({
            lyc_leakers: [{ name: 'J0', survey: 'LzLCS', redshift: 0.3, delta_v_peak_kms: 220, f_esc_lyc: 0.2, f_esc_lya: 0.4 }],
            izotov18_curve_dv_kms: [150, 300, 500],
            izotov18_curve_fesc_lyc: [0.5, 0.1, 0.01],
            muse_leclercq17: [{ r_kpc: 5, log10_sb_median: -18, log10_sb_lo: -18.5, log10_sb_hi: -17.5 }, { r_kpc: 20, log10_sb_median: -19.2, log10_sb_lo: -19.8, log10_sb_hi: -18.8 }],
            muse_wisotzki18: [],
            kcwi_nebula_median: [],
            muse_typical_rh_kpc: 5.4,
            kcwi_typical_rh_kpc: 11.2,
            bibtex: '',
          });
        }
        return makeJsonResponse(makeLyaResult());
      }) as typeof fetch;

      try {
        const modal = new LyaMcrtModal();
        document.body.appendChild(modal.el);

        const dialog = modal.el.querySelector<HTMLElement>('[role="dialog"]')!;
        assert.equal(dialog.getAttribute('aria-labelledby'), 'cgs-lya-mcrt-title');
        assert.ok(modal.el.querySelector('#cgs-lya-mcrt-title'));

        const stage = modal.el.querySelector<HTMLElement>('#lya-panel-stage')!;
        assert.equal(stage.getAttribute('role'), 'tabpanel');
        assert.equal(stage.getAttribute('aria-labelledby'), 'lya-tab-profile');

        modal.open('invalid' as LyaMcrtTabId);
        assert.equal(stage.getAttribute('aria-labelledby'), 'lya-tab-profile');
        await new Promise((r) => setTimeout(r, 15));

        modal.el.querySelector<HTMLButtonElement>('[data-tab="halo"]')?.click();
        assert.equal(stage.getAttribute('aria-labelledby'), 'lya-tab-halo');

        // Drag-out backdrop click must NOT close
        dialog.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 }));
        modal.el.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, button: 0 }));
        modal.el.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0 }));
        assert.equal(modal.isOpen(), true, 'drag-out must not close LyaMcrtModal');

        // Escape closes
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        assert.equal(modal.isOpen(), false, 'Escape must close LyaMcrtModal');

        // Direct backdrop click closes
        modal.open('diagnostics');
        modal.el.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 }));
        modal.el.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, button: 0 }));
        modal.el.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0 }));
        assert.equal(modal.isOpen(), false);

        modal.destroy();
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });

  it('clamps numeric inputs, guards active_snapshot without object, escapes XSS, and tolerates NaN/Inf/empty payloads', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      const runBodies: Array<Record<string, unknown>> = [];
      let nextResult: unknown = makeLyaResult();

      globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
        if (String(url).includes('benchmarks')) {
          return makeJsonResponse({
            lyc_leakers: [{ name: 'Bad', survey: null, redshift: 0.2, delta_v_peak_kms: Number.NaN, f_esc_lyc: Number.NaN, f_esc_lya: 0 }],
            izotov18_curve_dv_kms: [150, Number.NaN],
            izotov18_curve_fesc_lyc: [0.5, 0.2],
            muse_leclercq17: [],
            muse_wisotzki18: [],
            kcwi_nebula_median: [],
            muse_typical_rh_kpc: 5.4,
            kcwi_typical_rh_kpc: 11.2,
            bibtex: '',
          });
        }
        if (typeof init?.body === 'string') runBodies.push(JSON.parse(init.body));
        return makeJsonResponse(nextResult);
      }) as typeof fetch;

      try {
        const modal = new LyaMcrtModal();
        document.body.appendChild(modal.el);
        modal.open();
        await new Promise((r) => setTimeout(r, 15));

        // XSS escaped in KPI / status
        assert.ok(!modal.el.innerHTML.includes(OPEN_SCRIPT), 'script tag must be escaped');

        // Invalid preset select ignored
        const presetSel = modal.el.querySelector<HTMLSelectElement>('[data-slot="preset-select"]')!;
        presetSel.value = 'bogus_preset';
        presetSel.dispatchEvent(new Event('change', { bubbles: true }));
        assert.equal(presetSel.value, 'outflow_starburst');

        // Clamp out-of-bounds sliders and ignore non-finite values
        const nhi = modal.el.querySelector<HTMLInputElement>('[data-param="log_nhi"]')!;
        nhi.value = '99';
        nhi.dispatchEvent(new Event('input', { bubbles: true }));
        assert.equal(nhi.value, '21.5');
        Object.defineProperty(nhi, 'value', { configurable: true, get: () => 'NaN', set: () => {} });
        nhi.dispatchEvent(new Event('input', { bubbles: true }));
        assert.equal(modal.el.querySelector('[data-val="log_nhi"]')?.textContent, '21.50');
        delete (nhi as { value?: string }).value;

        const nph = modal.el.querySelector<HTMLInputElement>('[data-param="n_photons"]')!;
        nph.value = '10';
        nph.dispatchEvent(new Event('input', { bubbles: true }));
        assert.equal(nph.value, '1000');

        await new Promise((r) => setTimeout(r, 140));
        const latest = runBodies[runBodies.length - 1];
        assert.equal(latest?.log_nhi, 21.5);
        assert.equal(latest?.n_photons, 1000);

        // NaN / Infinity / empty arrays across all 4 tabs
        nextResult = makeLyaResult({
          n_photons: Number.NaN,
          n_escaped: Number.NaN,
          n_absorbed_dust: Number.NaN,
          f_esc_lya: Number.NaN,
          f_esc_lyc_proxy: Number.POSITIVE_INFINITY,
          delta_v_peak_kms: Number.NaN,
          neufeld_delta_v_kms: Number.NaN,
          blue_to_red_ratio: Number.NaN,
          v_blue_kms: Number.NaN,
          v_red_kms: Number.NaN,
          fwhm_kms: Number.NaN,
          halo_scale_length_kpc: Number.NaN,
          r_halo_kpc: Number.NaN,
          mean_n_scat: Number.NaN,
          median_n_scat: Number.NaN,
          voigt_a: Number.NaN,
          x_crit: Number.NaN,
          tau0_line_center: Number.NaN,
          dust_albedo: Number.NaN,
          elapsed_ms: Number.NaN,
          lyc_regime: null,
          velocity_kms: [Number.NaN, 100],
          flux_norm: [Number.NaN, 0.5],
          intrinsic_flux_norm: [],
          sb_profile: [],
          scattering_histogram: [],
          sample_trajectories: [{ photon_id: 1, outcome: 'escaped', n_scatterings: 1, v_initial_kms: 0, v_final_kms: 0, r_escape_kpc: 1, v_history_kms: [Number.NaN, 50] }],
        });
        modal.el.querySelector<HTMLButtonElement>('[data-action="rerun"]')?.click();
        await new Promise((r) => setTimeout(r, 15));

        const kpiText = modal.el.querySelector('[data-slot="kpi-grid"]')?.textContent ?? '';
        assert.ok(!kpiText.includes('NaN'), 'Lya KPI grid must not display NaN');
        assert.ok(!kpiText.includes('Infinity'), 'Lya KPI grid must not display Infinity');

        for (const tab of ['profile', 'lyc', 'halo', 'diagnostics'] as const) {
          modal.el.querySelector<HTMLButtonElement>(`[data-tab="${tab}"]`)?.click();
        }

        // Guard active_snapshot with null activeObject
        const origGet = store.get.bind(store);
        store.get = () => ({ ...origGet(), activeObject: null as unknown as ReturnType<typeof origGet>['activeObject'] });
        try {
          presetSel.value = 'active_snapshot';
          const countBefore = runBodies.length;
          presetSel.dispatchEvent(new Event('change', { bubbles: true }));
          await new Promise((r) => setTimeout(r, 15));
          assert.equal(runBodies.length, countBefore, 'missing activeObject must not fire run-snapshot');
          assert.match(
            modal.el.querySelector('[data-slot="status"]')?.textContent ?? '',
            /No active snapshot/,
          );
        } finally {
          store.get = origGet;
        }

        modal.destroy();
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });

  it('handles HTTP errors safely, aborts export on close, and guards post-destroy calls', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      const notices: Array<[string, string | undefined]> = [];
      const signals: AbortSignal[] = [];
      let mode: 'ok' | 'err' | 'hang' = 'ok';

      globalThis.fetch = ((url: unknown, init?: RequestInit) => {
        if (init?.signal) signals.push(init.signal);
        if (String(url).includes('benchmarks')) return Promise.resolve(makeJsonResponse({}));
        if (mode === 'err') return Promise.resolve(makeJsonResponse({ error: 'nope' }, false, 502));
        if (mode === 'hang') return new Promise<Response>(() => {});
        return Promise.resolve(makeJsonResponse(makeLyaResult()));
      }) as typeof fetch;

      try {
        const modal = new LyaMcrtModal({ onNotify: (m, s) => notices.push([m, s]) });
        document.body.appendChild(modal.el);
        modal.open();
        await new Promise((r) => setTimeout(r, 15));

        mode = 'err';
        modal.el.querySelector<HTMLButtonElement>('[data-action="rerun"]')?.click();
        await new Promise((r) => setTimeout(r, 15));
        const statusEl = modal.el.querySelector<HTMLElement>('[data-slot="status"]')!;
        assert.match(statusEl.textContent ?? '', /MCRT error: nope/);
        assert.equal(statusEl.getAttribute('data-state'), 'error');

        const refusedAt = signals.length;
        modal.el.querySelector<HTMLButtonElement>('[data-action="copy-latex"]')?.click();
        assert.equal(signals.length, refusedAt, 'a refused run leaves nothing to export');
        mode = 'ok';
        modal.el.querySelector<HTMLButtonElement>('[data-action="rerun"]')?.click();
        await new Promise((r) => setTimeout(r, 15));

        mode = 'hang';
        const sigBefore = signals.length;
        modal.el.querySelector<HTMLButtonElement>('[data-action="copy-latex"]')?.click();
        assert.equal(signals.length, sigBefore + 1);
        modal.close({ silent: true });
        assert.equal(signals[signals.length - 1].aborted, true, 'close() must abort in-flight export');

        const countBefore = signals.length;
        modal.destroy();
        modal.open();
        assert.equal(modal.isOpen(), false, 'open() after destroy() must be a no-op');
        assert.equal(signals.length, countBefore, 'open() after destroy() must not fetch');
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });
});
