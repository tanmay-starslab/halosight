import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { withDom } from '../../test/domHarness';
import { XrismSzModal } from '../XrismSzModal';

function makeMockSpectrum(overrides: Record<string, unknown> = {}) {
  return {
    preset_id: 'perseus',
    preset_label: 'Perseus (XRISM / Hitomi)',
    source_note: 'Test',
    redshift: 0.0179,
    kt_kev: 4.05,
    sigma_turb_kms: 164,
    v_bulk_kms: 0,
    z_fe_solar: 0.65,
    tau_w: 2.2,
    exposure_ks: 100,
    fwhm_lsf_ev: 5.0,
    bin_width_ev: 1.0,
    energy_rest_kev: [6.6, 6.7, 6.8],
    energy_obs_kev: [6.48, 6.58, 6.68],
    counts_model: [100, 500, 100],
    counts_observed: [98, 512, 104],
    counts_err: [10, 22.6, 10.2],
    continuum_counts: [50, 50, 50],
    counts_optically_thin: [100, 700, 100],
    counts_ccd_comparison: [120, 200, 120],
    comp_w: [0, 200, 0],
    comp_x: [0, 50, 0],
    comp_y: [0, 60, 0],
    comp_z: [50, 0, 0],
    comp_lya1: [0, 0, 40],
    comp_lya2: [0, 0, 20],
    lines: [
      {
        id: 'w',
        label: 'Fe XXV w',
        ion: 'Fe XXV',
        rest_energy_kev: 6.7004,
        shifted_energy_kev: 6.7004,
        obs_energy_kev: 6.5825,
        emissivity_rel: 1.0,
        optical_depth: 2.2,
        escape_fraction: 0.476,
        thermal_sigma_ev: 1.8,
        turb_sigma_ev: 3.6,
        lsf_sigma_ev: 2.1,
        total_fwhm_ev: 10.8,
        integrated_counts: 4500,
      },
    ],
    total_counts: 20000,
    fe_k_line_counts: 14000,
    recovered_v_bulk_kms: 1.2,
    recovered_sigma_turb_kms: 163.5,
    recovered_fwhm_ev: 10.7,
    true_total_fwhm_ev: 10.8,
    fwhm_recovery_error_pct: 0.9,
    p_nt_over_p_tot: 0.04,
    mach_1d: 0.16,
    mach_3d: 0.28,
    sound_speed_kms: 1030,
    w_to_z_ratio: 0.9,
    w_to_z_optically_thin: 1.85,
    resonance_suppression_frac: 0.52,
    fe26_to_fe25_ratio: 0.12,
    elapsed_ms: 1.2,
    ...overrides,
  };
}

function makeMockSz(overrides: Record<string, unknown> = {}) {
  return {
    preset_id: 'perseus',
    preset_label: 'Perseus (XRISM / Hitomi)',
    source_note: 'Test',
    redshift: 0.0179,
    kt_kev: 4.05,
    sigma_turb_kms: 164,
    ne0_cm3: 0.045,
    rc_kpc: 45,
    beta: 0.58,
    r500_kpc: 1280,
    map_size: 4,
    half_extent_kpc: 1600,
    pixel_kpc: 800,
    compton_y_map: Array(16).fill(1e-5),
    ksz_dt_uk_map: Array(16).fill(-12),
    sx_map: Array(16).fill(1e-3),
    y_peak: 1e-4,
    y_min_pos: 1e-6,
    ksz_abs_max_uk: 42,
    y500_mpc2: 6.8e-5,
    m500_true_msun: 6.2e14,
    m500_hse_msun: 5.1e14,
    lx_erg_s: 8.4e44,
    b_hse_500: 0.18,
    one_minus_b_500: 0.82,
    p_nt_frac_core: 0.04,
    p_nt_frac_r500: 0.15,
    radial_bins: [
      {
        r_kpc: 32,
        r_over_r500: 0.025,
        ne_cm3: 0.04,
        kt_kev: 3.5,
        sigma_turb_kms: 164,
        p_th_kev_cm3: 0.27,
        p_nt_kev_cm3: 0.01,
        p_nt_over_p_tot: 0.04,
        m_hse_msun: 1e13,
        m_true_msun: 1.05e13,
        one_minus_b: 0.95,
        b_hse: 0.05,
        compton_y: 8e-5,
        compton_y_beta_analytic: 7.5e-5,
        ksz_dt_uk: -15,
        sx_rel: 1e-2,
      },
      {
        r_kpc: 1280,
        r_over_r500: 1.0,
        ne_cm3: 3e-4,
        kt_kev: 5.0,
        sigma_turb_kms: 320,
        p_th_kev_cm3: 0.003,
        p_nt_kev_cm3: 0.0005,
        p_nt_over_p_tot: 0.15,
        m_hse_msun: 5.1e14,
        m_true_msun: 6.2e14,
        one_minus_b: 0.82,
        b_hse: 0.18,
        compton_y: 4e-6,
        compton_y_beta_analytic: 4e-6,
        ksz_dt_uk: -3,
        sx_rel: 1e-5,
      },
    ],
    elapsed_ms: 2.0,
    ...overrides,
  };
}

function makeMockBenchmarks() {
  return {
    presets: [],
    scaling_points: [],
    ym_planck_band: [],
    lxt_rexcess_erosita_band: [],
    xrism_turbulence_benchmarks: [],
    hydrostatic_bias_benchmarks: [],
  };
}

describe('XrismSzModal WCAG 2.2 AA tablist, KPI refresh, ActiveSnapshot overrides & dispose', () => {
  it('wires id/aria-controls/role=tabpanel/aria-labelledby and keeps roving tabindex synced across keyboard + click', async () => {
    await withDom(async ({ document, window }) => {
      const origFetch = globalThis.fetch;
      globalThis.fetch = (async (input: unknown) => {
        const url = String(input);
        const body = url.includes('/spectrum')
          ? makeMockSpectrum()
          : url.includes('/sz-hydrostatic')
            ? makeMockSz()
            : makeMockBenchmarks();
        return { ok: true, status: 200, json: async () => body } as unknown as Response;
      }) as typeof fetch;

      try {
        const modal = new XrismSzModal();
        document.body.appendChild(modal.el);
        modal.open('spectrum');
        await new Promise((r) => setTimeout(r, 20));

        const tabs = Array.from(modal.el.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
        const panels = Array.from(modal.el.querySelectorAll<HTMLElement>('[role="tabpanel"]'));
        assert.equal(tabs.length, 4);
        assert.equal(panels.length, 4);

        for (const tab of tabs) {
          assert.ok(tab.id.startsWith('xrism-tab-'), `Tab missing id: ${tab.id}`);
          const panelId = tab.getAttribute('aria-controls');
          assert.ok(panelId, 'Tab missing aria-controls');
          const panel = modal.el.querySelector<HTMLElement>(`#${panelId}`);
          assert.ok(panel, `Panel #${panelId} not found`);
          assert.equal(panel.getAttribute('role'), 'tabpanel');
          assert.equal(panel.getAttribute('aria-labelledby'), tab.id);
        }

        // Initial roving tabindex: tab 0 is 0, others -1
        assert.equal(tabs[0].getAttribute('tabindex'), '0');
        assert.equal(tabs[1].getAttribute('tabindex'), '-1');

        // Navigate via ArrowRight to tab 1
        tabs[0].focus();
        tabs[0].dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }) as unknown as Event,
        );
        assert.equal(tabs[1].getAttribute('aria-selected'), 'true');
        assert.equal(tabs[1].getAttribute('tabindex'), '0');
        assert.equal(tabs[0].getAttribute('tabindex'), '-1');

        // Now click tab 3: tabindex="0" must move to tab 3 and clear from tab 1
        tabs[3].click();
        assert.equal(tabs[3].getAttribute('aria-selected'), 'true');
        assert.equal(tabs[3].getAttribute('tabindex'), '0');
        assert.equal(tabs[1].getAttribute('tabindex'), '-1');

        // Dispose while open must unbind roving tablist listeners cleanly
        modal.dispose();
        tabs[3].dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }) as unknown as Event,
        );
        assert.equal(
          tabs[3].getAttribute('aria-selected'),
          'true',
          'dispose() must unbind roving tablist keydown listeners',
        );
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });

  it('refreshes KPI strip on open(tab) when cached data is already present', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      globalThis.fetch = (async (input: unknown) => {
        const url = String(input);
        const body = url.includes('/spectrum')
          ? makeMockSpectrum()
          : url.includes('/sz-hydrostatic')
            ? makeMockSz()
            : makeMockBenchmarks();
        return { ok: true, status: 200, json: async () => body } as unknown as Response;
      }) as typeof fetch;

      try {
        const modal = new XrismSzModal();
        document.body.appendChild(modal.el);
        modal.open('spectrum');
        await new Promise((r) => setTimeout(r, 20));
        const kpiEl = modal.el.querySelector<HTMLElement>('[data-slot="kpi-strip"]')!;
        const specHtml = kpiEl.innerHTML;
        assert.ok(specHtml.includes('Fe-K Photon Budget'), 'Expected spectrum KPIs');

        modal.close({ silent: true });
        modal.open('hydrostatic');
        const hseHtml = kpiEl.innerHTML;
        assert.notEqual(hseHtml, specHtml, 'open(tab) with cached data must update KPI strip');
        assert.ok(
          hseHtml.includes('Mass Bias') && hseHtml.includes('HSE Mass'),
          `Expected hydrostatic KPIs after open('hydrostatic'), got: ${hseHtml}`,
        );
        modal.destroy();
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });

  it('preserves snapshot-derived parameters on active_snapshot selection until a slider is edited', async () => {
    await withDom(async ({ document, window }) => {
      const origFetch = globalThis.fetch;
      const sentPayloads: Array<{ url: string; body: Record<string, unknown> }> = [];
      globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
        const url = String(input);
        if (init?.body) {
          sentPayloads.push({ url, body: JSON.parse(String(init.body)) as Record<string, unknown> });
        }
        const body = url.includes('/spectrum')
          ? makeMockSpectrum({
              preset_id: 'active_snapshot',
              kt_kev: 9.25,
              sigma_turb_kms: 245,
              v_bulk_kms: -110,
              z_fe_solar: 0.85,
              tau_w: 1.4,
            })
          : url.includes('/sz-hydrostatic')
            ? makeMockSz({ preset_id: 'active_snapshot', kt_kev: 9.25, sigma_turb_kms: 245 })
            : makeMockBenchmarks();
        return { ok: true, status: 200, json: async () => body } as unknown as Response;
      }) as typeof fetch;

      try {
        const modal = new XrismSzModal();
        document.body.appendChild(modal.el);
        modal.open('spectrum');
        await new Promise((r) => setTimeout(r, 20));
        sentPayloads.length = 0;

        // Switch preset to active_snapshot
        const select = modal.el.querySelector<HTMLSelectElement>('[data-slot="preset-select"]')!;
        select.value = 'active_snapshot';
        select.dispatchEvent(new window.Event('change', { bubbles: true }) as unknown as Event);
        await new Promise((r) => setTimeout(r, 20));

        const specCall = sentPayloads.find((p) => p.url.includes('/spectrum'));
        const szCall = sentPayloads.find((p) => p.url.includes('/sz-hydrostatic'));
        assert.ok(specCall && szCall, 'Expected spectrum and sz-hydrostatic requests');
        assert.equal(specCall.body.preset, 'active_snapshot');
        assert.equal(specCall.body.kt_kev, undefined, 'active_snapshot must not send hardcoded kt_kev');
        assert.equal(
          specCall.body.sigma_turb_kms,
          undefined,
          'active_snapshot must not send hardcoded sigma_turb_kms',
        );
        assert.equal(szCall.body.kt_kev, undefined, 'active_snapshot SZ must not send hardcoded kt_kev');

        // Sliders should be hydrated from the returned snapshot-derived values
        const ktInput = modal.el.querySelector<HTMLInputElement>('[data-param="kt"]')!;
        assert.equal(parseFloat(ktInput.value), 9.25);

        // Now manually edit the kT slider -> kt_kev must be sent on the next request
        sentPayloads.length = 0;
        ktInput.value = '7.5';
        ktInput.dispatchEvent(new window.Event('input', { bubbles: true }) as unknown as Event);
        await new Promise((r) => setTimeout(r, 140));

        const editedSpecCall = sentPayloads.find((p) => p.url.includes('/spectrum'));
        assert.ok(editedSpecCall, 'Expected debounced spectrum request after slider edit');
        assert.equal(editedSpecCall.body.kt_kev, 7.5);
        assert.equal(
          editedSpecCall.body.sigma_turb_kms,
          undefined,
          'Un-edited sliders must remain omitted in active_snapshot mode',
        );
        modal.destroy();
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });
});
