import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';

import {
  AGENT_DASHBOARD_TABPANEL_ID,
  AGENT_DASHBOARD_TABS,
  AgentDashboardModal,
  agentDashboardTabId,
  buildAgentPlanAndRunPayload,
  buildAiProxyRequestPayload,
  formatAgentStepChain,
  formatByteSize,
  normalizeToolForAllowlist,
} from '../components/AgentDashboardModal';
import { BlazarNeutrinoModal } from '../components/BlazarNeutrinoModal';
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

function asDomEvent(ev: unknown): Event {
  return ev as Event;
}

function flushAsync(ms = 12): Promise<void> {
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

function makeMockCanvas2d(): CanvasRenderingContext2D {
  const noop = () => {};
  return {
    save: noop,
    restore: noop,
    setTransform: noop,
    fillRect: noop,
    strokeRect: noop,
    clearRect: noop,
    beginPath: noop,
    closePath: noop,
    moveTo: noop,
    lineTo: noop,
    arc: noop,
    stroke: noop,
    fill: noop,
    clip: noop,
    rect: noop,
    translate: noop,
    rotate: noop,
    setLineDash: noop,
    fillText: noop,
    measureText: (txt: string) => ({ width: txt.length * 6 }),
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    font: '',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    globalAlpha: 1,
  } as unknown as CanvasRenderingContext2D;
}

function patchCanvasInDom(win: unknown): () => void {
  const proto = (
    win as {
      HTMLCanvasElement: {
        prototype: {
          getContext: (id: string) => unknown;
          getBoundingClientRect: () => DOMRect;
        };
      };
    }
  ).HTMLCanvasElement.prototype;
  const origGetContext = proto.getContext;
  const origRect = proto.getBoundingClientRect;
  proto.getContext = function getContext(id: string) {
    if (id === '2d') return makeMockCanvas2d();
    return null;
  };
  proto.getBoundingClientRect = function getBoundingClientRect() {
    return {
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: 480,
      bottom: 320,
      width: 480,
      height: 320,
      toJSON: () => ({}),
    } as DOMRect;
  };
  return () => {
    proto.getContext = origGetContext;
    proto.getBoundingClientRect = origRect;
  };
}

function makeBlazarResult(overrides: Record<string, unknown> = {}) {
  return {
    preset_id: 'txs0506_056',
    preset_name: 'TXS 0506+056',
    source_class: 'IBL',
    blazar_sequence_class: 'IBL',
    redshift: 0.3365,
    declination_deg: 5.69,
    d_l_mpc: 1800,
    gamma_bulk: 15.0,
    beta_bulk: 0.9978,
    theta_v_deg: 2.2,
    doppler_delta_d: 22.4,
    b_field_g: 0.8,
    r_blob_cm: 1e16,
    gamma_b: 3981,
    electron_p1: 2.0,
    electron_p2: 3.8,
    l_e_erg_s: 2.2e44,
    l_p_erg_s: 7.1e46,
    baryonic_loading_xi_p: 316.0,
    ep_max_ev: 6.3e15,
    u_ext_cgs: 6.3e-5,
    m_bh_msun: 6.3e8,
    nu_sync_pk_hz: 1e15,
    log10_nu_sync_pk_hz: 15.0,
    log10_nu_l_nu_sync_pk_erg_s: 45.8,
    nu_ic_pk_hz: 1e23,
    compton_dominance: 1.8,
    is_gamma_opaque_corona: false,
    tau_gg_internal_10gev: 0.12,
    tau_ebl_300gev: 0.45,
    tau_ebl_1tev: 3.1,
    e_nu_peak_tev: 290.0,
    peak_e2_phi_nu_all_cgs: 1.2e-11,
    peak_e2_phi_numu_cgs: 4.0e-12,
    expected_numu_events_per_yr: 0.42,
    expected_numu_events_10yr: 4.2,
    flux_1gev_obs_cgs: 1.5e-11,
    flux_1tev_obs_cgs: 8.2e-13,
    flux_10tev_nu_numu_cgs: 3.1e-12,
    power_budget: {
      p_b_erg_s: 1.2e44,
      p_e_erg_s: 3.4e44,
      p_p_erg_s: 7.1e46,
      p_rad_erg_s: 8.5e44,
      p_jet_total_erg_s: 7.2e46,
      l_edd_erg_s: 7.9e46,
      eddington_ratio: 0.91,
      magnetization_sigma: 0.002,
      baryonic_loading_xi_p: 316.0,
    },
    sed: [
      {
        freq_hz: 1e12,
        energy_ev: 4.1e-3,
        nu_fnu_sync_cgs: 1e-12,
        nu_fnu_ssc_cgs: 1e-14,
        nu_fnu_ec_cgs: 1e-14,
        nu_fnu_hadronic_gamma_cgs: 1e-15,
        nu_fnu_total_intrinsic_cgs: 1.02e-12,
        nu_fnu_total_obs_cgs: 1.02e-12,
        nu_fnu_neutrino_all_cgs: 0,
        tau_gg_internal: 0,
        tau_ebl: 0,
      },
      {
        freq_hz: 1e24,
        energy_ev: 4.1e9,
        nu_fnu_sync_cgs: 0,
        nu_fnu_ssc_cgs: 1e-11,
        nu_fnu_ec_cgs: 2e-11,
        nu_fnu_hadronic_gamma_cgs: 5e-12,
        nu_fnu_total_intrinsic_cgs: 3.5e-11,
        nu_fnu_total_obs_cgs: 1.2e-11,
        nu_fnu_neutrino_all_cgs: 4e-12,
        tau_gg_internal: 0.1,
        tau_ebl: 1.1,
      },
    ],
    neutrino_spectrum: [
      {
        energy_gev: 1e3,
        energy_ev: 1e12,
        e2_phi_all_cgs: 1e-12,
        e2_phi_numu_cgs: 3.3e-13,
        e2_phi_pgamma_all_cgs: 8e-13,
        e2_phi_pp_all_cgs: 2e-13,
        a_eff_m2: 1.2,
        dn_dlog10e_per_yr: 0.08,
        diffuse_flux_all_cgs: 2e-12,
      },
      {
        energy_gev: 1e5,
        energy_ev: 1e14,
        e2_phi_all_cgs: 1.2e-11,
        e2_phi_numu_cgs: 4e-12,
        e2_phi_pgamma_all_cgs: 1e-11,
        e2_phi_pp_all_cgs: 2e-12,
        a_eff_m2: 45,
        dn_dlog10e_per_yr: 0.25,
        diffuse_flux_all_cgs: 1.5e-12,
      },
    ],
    doppler_curve: [
      { theta_deg: 0, delta_d: 29.9, flux_boost_rel: 1.0, apparent_beta_app: 0 },
      { theta_deg: 2.2, delta_d: 22.4, flux_boost_rel: 0.31, apparent_beta_app: 13.8 },
    ],
    ebl_horizon: [
      {
        energy_gev: 100,
        tau_at_source_z: 0.12,
        tau_z01: 0.03,
        tau_z034: 0.12,
        tau_z060: 0.35,
        tau_z10: 0.9,
        z_horizon_tau1: 1.05,
        z_horizon_tau3: 2.1,
      },
      {
        energy_gev: 1000,
        tau_at_source_z: 3.1,
        tau_z01: 0.45,
        tau_z034: 3.1,
        tau_z060: 8.5,
        tau_z10: 21.0,
        z_horizon_tau1: 0.16,
        z_horizon_tau3: 0.33,
      },
    ],
    sensitivities: [
      {
        id: 'fermi_lat',
        label: 'Fermi-LAT',
        channel: 'gamma',
        points: [
          { freq_hz: 1e23, energy_gev: 0.4, nu_fnu_cgs: 1e-12 },
          { freq_hz: 1e25, energy_gev: 40, nu_fnu_cgs: 5e-12 },
        ],
      },
      {
        id: 'icecube_10yr',
        label: 'IceCube 10yr',
        channel: 'neutrino',
        points: [
          { freq_hz: 1e27, energy_gev: 4e3, nu_fnu_cgs: 1e-12 },
          { freq_hz: 1e29, energy_gev: 4e5, nu_fnu_cgs: 8e-13 },
        ],
      },
    ],
    neutrino_obs_points: [
      {
        source_id: 'txs0506_056',
        label: 'TXS 0506',
        energy_gev: 2.9e5,
        e2_phi_numu_cgs: 4e-12,
        e2_phi_err_lo_cgs: 1.5e-12,
        e2_phi_err_hi_cgs: 2.5e-12,
        is_upper_limit: false,
        instrument: 'IceCube',
      },
    ],
    sequence_catalog: [
      {
        id: 'txs0506_056',
        name: 'TXS 0506+056',
        blazar_class: 'IBL',
        redshift: 0.3365,
        log10_nu_sync_pk_hz: 15.0,
        log10_nu_l_nu_sync_erg_s: 45.8,
        compton_dominance: 1.8,
        icecube_candidate: true,
        reference: 'IceCube 2018',
      },
    ],
    sequence_track: [
      {
        log10_nu_sync_pk_hz: 12.5,
        log10_l_pk_median_erg_s: 46.8,
        log10_l_pk_lo_erg_s: 46.0,
        log10_l_pk_hi_erg_s: 47.6,
      },
      {
        log10_nu_sync_pk_hz: 17.0,
        log10_l_pk_median_erg_s: 44.5,
        log10_l_pk_lo_erg_s: 43.9,
        log10_l_pk_hi_erg_s: 45.1,
      },
    ],
    benchmark_scorecard: [
      {
        preset_id: 'txs0506_056',
        name: 'TXS 0506+056',
        source_class: 'IBL',
        redshift: 0.3365,
        declination_deg: 5.69,
        d_l_mpc: 1800,
        delta_d: 22.4,
        log10_nu_sync_pk_hz: 15.0,
        compton_dominance: 1.8,
        tau_gg_int_10gev: 0.12,
        tau_ebl_1tev: 3.1,
        e_nu_peak_tev: 290,
        expected_nu_events_per_yr: 0.42,
        log10_p_jet_erg_s: 46.86,
        eddington_ratio: 0.91,
        icecube_sigma: 3.5,
        reference: 'IceCube 2018',
      },
    ],
    elapsed_ms: 14.2,
    ...overrides,
  };
}

function makeBenchmarksBundle(overrides: Record<string, unknown> = {}) {
  return {
    presets: [
      {
        id: 'txs0506_056',
        name: 'TXS 0506+056',
        short_label: 'TXS 0506',
        source_class: 'IBL',
        redshift: 0.3365,
        declination_deg: 5.69,
        gamma_bulk: 15.0,
        theta_v_deg: 2.2,
        b_field_g: 0.8,
        log10_r_blob_cm: 16.0,
        log10_gamma_b: 3.6,
        electron_p1: 2.0,
        electron_p2: 3.8,
        log10_l_e_erg_s: 44.35,
        log10_l_p_erg_s: 46.85,
        log10_ep_max_ev: 15.8,
        log10_u_ext_cgs: -4.2,
        log10_m_bh_msun: 8.8,
        icecube_significance_sigma: 3.5,
        icecube_obs_note: 'Alert IC-170922A',
        reference: 'IceCube 2018',
        notes: 'Blazar',
      },
    ],
    sequence_catalog: [],
    sequence_track: [],
    neutrino_obs_points: [],
    sensitivities: [],
    bibtex_refs: [
      {
        key: 'IceCube2018',
        citation: 'IceCube Collaboration et al. 2018, Science, 361, 147',
        bibtex: '@article{IceCube2018}',
      },
    ],
    ...overrides,
  };
}

describe('BlazarNeutrinoModal hardening', () => {
  it('wires WCAG tab/tabpanel ARIA linkage, Escape close, IME guard, and drag-safe backdrop close', async () => {
    await withDom(async ({ window, document }) => {
      const restoreCanvas = patchCanvasInDom(window);
      const prevFetch = globalThis.fetch;
      globalThis.fetch = async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/benchmarks')) return makeJsonResponse(makeBenchmarksBundle());
        return makeJsonResponse(makeBlazarResult());
      };

      const opener = document.createElement('button');
      opener.textContent = 'Open Blazar Lab';
      document.body.appendChild(opener);
      opener.focus();

      const modal = new BlazarNeutrinoModal();
      document.body.appendChild(modal.el);

      try {
        const dialog = modal.el.querySelector('[role="dialog"]');
        assert.ok(dialog);
        assert.equal(dialog.getAttribute('aria-modal'), 'true');
        assert.equal(dialog.getAttribute('aria-labelledby'), 'blz-title');
        assert.ok(document.getElementById('blz-title'));

        for (const id of ['sed', 'neutrino', 'sequence', 'catalog']) {
          const tab = modal.el.querySelector<HTMLButtonElement>(`[data-tab="${id}"]`);
          const panel = modal.el.querySelector<HTMLElement>(`[data-panel="${id}"]`);
          assert.ok(tab && panel);
          assert.equal(tab.id, `blz-tab-${id}`);
          assert.equal(tab.getAttribute('aria-controls'), `blz-panel-${id}`);
          assert.equal(panel.id, `blz-panel-${id}`);
          assert.equal(panel.getAttribute('role'), 'tabpanel');
          assert.equal(panel.getAttribute('aria-labelledby'), `blz-tab-${id}`);
        }

        modal.open();
        await flushAsync(20);
        assert.equal(modal.isOpen(), true);

        const nuTab = modal.el.querySelector<HTMLButtonElement>('[data-tab="neutrino"]')!;
        nuTab.click();
        await flushAsync(20);
        assert.equal(nuTab.getAttribute('aria-selected'), 'true');
        assert.equal(
          modal.el.querySelector<HTMLElement>('[data-panel="neutrino"]')!.hidden,
          false,
        );
        assert.equal(modal.el.querySelector<HTMLElement>('[data-panel="sed"]')!.hidden, true);
        assert.equal(
          modal.el.querySelector<HTMLElement>('[data-panel="sed"]')!.getAttribute('aria-hidden'),
          'true',
        );

        // Drag starting inside dialog and released on backdrop must not close
        dialog.dispatchEvent(asDomEvent(new window.MouseEvent('pointerdown', { bubbles: true, button: 0 })));
        modal.el.dispatchEvent(asDomEvent(new window.MouseEvent('pointerup', { bubbles: true, button: 0 })));
        modal.el.dispatchEvent(asDomEvent(new window.MouseEvent('click', { bubbles: true, button: 0 })));
        assert.equal(modal.isOpen(), true);

        // IME Escape must not close
        const imeEsc = new window.KeyboardEvent('keydown', {
          key: 'Escape',
          bubbles: true,
          cancelable: true,
        });
        Object.defineProperty(imeEsc, 'isComposing', { value: true });
        document.dispatchEvent(asDomEvent(imeEsc));
        assert.equal(modal.isOpen(), true);

        // Normal Escape closes
        document.dispatchEvent(
          asDomEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })),
        );
        assert.equal(modal.isOpen(), false);

        // Direct backdrop click closes when reopened
        modal.open();
        await flushAsync(10);
        assert.equal(modal.isOpen(), true);
        modal.el.dispatchEvent(asDomEvent(new window.MouseEvent('click', { bubbles: true, button: 0 })));
        assert.equal(modal.isOpen(), false);
      } finally {
        modal.destroy();
        modal.el.remove();
        opener.remove();
        globalThis.fetch = prevFetch;
        restoreCanvas();
      }
    });
  });

  it('clamps slider bounds, rejects invalid presets, and handles NaN/Inf/XSS/malformed API payloads', async () => {
    await withDom(async ({ window, document }) => {
      const restoreCanvas = patchCanvasInDom(window);
      const prevFetch = globalThis.fetch;
      const xss = makeScriptPayload();
      let mode: 'nan' | 'malformed' | 'xss' = 'nan';

      globalThis.fetch = async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/benchmarks')) {
          return makeJsonResponse(
            makeBenchmarksBundle({
              presets: [
                {
                  ...makeBenchmarksBundle().presets[0],
                  redshift: Number.NaN,
                  gamma_bulk: Number.POSITIVE_INFINITY,
                  b_field_g: -50,
                },
              ],
              bibtex_refs: [{ key: xss, citation: xss, bibtex: '' }],
              sensitivities: [
                {
                  id: 'fermi_lat',
                  label: 'Fermi-LAT',
                  channel: 'gamma',
                  points: [null, { freq_hz: 1e23, energy_gev: 1e2, nu_fnu_cgs: 1e-12 }] as unknown as [],
                },
              ],
            }),
          );
        }
        if (mode === 'malformed') {
          return makeJsonResponse({ bad: true });
        }
        if (mode === 'xss') {
          return makeJsonResponse(
            makeBlazarResult({
              blazar_sequence_class: xss,
              benchmark_scorecard: [
                {
                  ...makeBlazarResult().benchmark_scorecard[0],
                  preset_id: 'invalid_preset',
                  name: xss,
                  source_class: xss,
                },
              ],
            }),
          );
        }
        return makeJsonResponse(
          makeBlazarResult({
            redshift: Number.NaN,
            declination_deg: Number.NaN,
            d_l_mpc: Number.POSITIVE_INFINITY,
            gamma_bulk: Number.NaN,
            theta_v_deg: Number.NaN,
            doppler_delta_d: Number.NaN,
            log10_nu_sync_pk_hz: Number.NaN,
            log10_nu_l_nu_sync_pk_erg_s: Number.NaN,
            compton_dominance: Number.NaN,
            tau_gg_internal_10gev: Number.NaN,
            tau_ebl_1tev: Number.NaN,
            e_nu_peak_tev: Number.NaN,
            expected_numu_events_per_yr: Number.NaN,
            expected_numu_events_10yr: Number.NaN,
            elapsed_ms: Number.NaN,
            power_budget: {
              p_b_erg_s: Number.NaN,
              p_e_erg_s: Number.NaN,
              p_p_erg_s: Number.POSITIVE_INFINITY,
              p_rad_erg_s: Number.NaN,
              p_jet_total_erg_s: Number.NaN,
              l_edd_erg_s: Number.NaN,
              eddington_ratio: Number.NaN,
              magnetization_sigma: Number.NaN,
              baryonic_loading_xi_p: Number.NaN,
            },
            doppler_curve: [{ theta_deg: Number.NaN, delta_d: Number.NaN, flux_boost_rel: 0, apparent_beta_app: Number.POSITIVE_INFINITY }],
            sensitivities: [
              {
                id: 'fermi_lat',
                label: 'Fermi-LAT',
                channel: 'gamma',
                points: [null] as unknown as [],
              },
              {
                id: 'icecube_10yr',
                label: 'IceCube 10yr',
                channel: 'neutrino',
                points: [
                  null,
                  { freq_hz: 1e26, energy_gev: 1e4, nu_fnu_cgs: 1e-11 },
                ] as unknown as [],
              },
            ],
            neutrino_spectrum: [{ energy_gev: -1, energy_ev: 0, e2_phi_all_cgs: Number.NaN, e2_phi_numu_cgs: Number.NaN, e2_phi_pgamma_all_cgs: 0, e2_phi_pp_all_cgs: 0, a_eff_m2: -5, dn_dlog10e_per_yr: Number.NaN, diffuse_flux_all_cgs: 0 }],
            sequence_track: [{ log10_nu_sync_pk_hz: Number.NaN, log10_l_pk_median_erg_s: Number.NaN, log10_l_pk_lo_erg_s: Number.NaN, log10_l_pk_hi_erg_s: Number.NaN }],
            sequence_catalog: [{ id: 'x', name: 'bad', blazar_class: 'IBL', redshift: 0, log10_nu_sync_pk_hz: Number.NaN, log10_nu_l_nu_sync_erg_s: Number.NaN, compton_dominance: 0, icecube_candidate: true, reference: '' }],
            ebl_horizon: [{ energy_gev: 0, tau_at_source_z: Number.NaN, tau_z01: -1, tau_z034: Number.NaN, tau_z060: 0, tau_z10: 0, z_horizon_tau1: 0, z_horizon_tau3: 0 }],
          }),
        );
      };

      const modal = new BlazarNeutrinoModal();
      document.body.appendChild(modal.el);

      try {
        modal.open();
        await flushAsync(25);

        const textContent = modal.el.textContent ?? '';
        assert.ok(!textContent.includes('NaN'), `UI leaked NaN: ${textContent}`);
        assert.ok(!textContent.includes('Infinity'), `UI leaked Infinity: ${textContent}`);

        // Cycle every tab so all 6 canvas draw paths execute with NaN/empty data
        for (const tab of ['neutrino', 'sequence', 'catalog', 'sed'] as const) {
          modal.el.querySelector<HTMLButtonElement>(`[data-tab="${tab}"]`)!.click();
          await flushAsync(15);
        }

        // Slider bounds clamping (bypass native range max to test JS PARAM_BOUNDS guard)
        const zSlider = modal.el.querySelector<HTMLInputElement>('input[data-param="redshift"]')!;
        zSlider.max = '999';
        zSlider.value = '999';
        zSlider.dispatchEvent(asDomEvent(new window.Event('input', { bubbles: true })));
        assert.equal(zSlider.value, '2.5');
        assert.equal(modal.el.querySelector('[data-val="redshift"]')?.textContent, '2.500');

        // Non-finite input value guard (simulate non-numeric value bypassing HTML range sanitizer)
        let syntheticVal = 'not-a-number';
        Object.defineProperty(zSlider, 'value', {
          configurable: true,
          get: () => syntheticVal,
          set: (v: string) => {
            syntheticVal = v;
          },
        });
        zSlider.dispatchEvent(asDomEvent(new window.Event('input', { bubbles: true })));
        assert.equal(syntheticVal, '2.5');
        delete (zSlider as { value?: string }).value;

        // Invalid preset ignored
        const sel = modal.el.querySelector<HTMLSelectElement>('[data-slot="preset-select"]')!;
        sel.value = 'bogus_preset';
        sel.dispatchEvent(asDomEvent(new window.Event('change', { bubbles: true })));
        assert.equal(modal.el.querySelector('[data-val="redshift"]')?.textContent, '2.500');

        // Reset applies clamped benchmark defaults (not NaN/Inf/-50)
        modal.el.querySelector<HTMLButtonElement>('[data-action="reset"]')!.click();
        await flushAsync(20);
        assert.ok(!(modal.el.querySelector('[data-val="redshift"]')?.textContent ?? '').includes('NaN'));
        assert.equal(modal.el.querySelector('[data-val="bField"]')?.textContent, '0.05 G');

        // XSS escaping check
        mode = 'xss';
        modal.el.querySelector<HTMLButtonElement>('[data-action="reset"]')!.click();
        await flushAsync(25);
        assert.equal(modal.el.querySelectorAll('script').length, 0);
        assert.equal((window as unknown as { __xss?: unknown }).__xss, undefined);

        // Direct draw-loop guard check on unnormalized sensitivity points: [null]
        const modalInternal = modal as unknown as {
          data: { sensitivities: Array<{ id: string; label: string; channel: string; points: unknown[] }> } | null;
          drawUnifiedSed(): void;
          drawNeutrinoSpectrum(): void;
        };
        if (modalInternal.data) {
          modalInternal.data.sensitivities = [
            { id: 'fermi_lat', label: 'Fermi-LAT', channel: 'gamma', points: [null] },
            { id: 'icecube_10yr', label: 'IceCube 10yr', channel: 'neutrino', points: [null] },
          ];
          assert.doesNotThrow(() => {
            modalInternal.drawUnifiedSed();
            modalInternal.drawNeutrinoSpectrum();
          });
        }

        // Malformed analysis response reports safe error status (with control chars stripped)
        mode = 'malformed';
        const fresh = new BlazarNeutrinoModal();
        document.body.appendChild(fresh.el);
        try {
          fresh.open();
          await flushAsync(25);
          const statusText = fresh.el.querySelector('[data-slot="status"]')?.textContent ?? '';
          assert.match(statusText, /Malformed analysis response/);

          // Control-character error message sanitization
          globalThis.fetch = async () => {
            throw new Error(`bad\u0000\u001f\u007ferror`);
          };
          await (fresh as unknown as { fetchAnalysis(): Promise<void> }).fetchAnalysis();
          const ctrlStatus = fresh.el.querySelector('[data-slot="status"]')?.textContent ?? '';
          assert.equal(ctrlStatus, 'Error: bad error');
        } finally {
          fresh.destroy();
          fresh.el.remove();
        }
      } finally {
        modal.destroy();
        modal.el.remove();
        globalThis.fetch = prevFetch;
        restoreCanvas();
      }
    });
  });

  it('aborts in-flight analysis/benchmark/export on close/destroy and prevents post-destroy reopen', async () => {
    await withDom(async ({ window, document }) => {
      const restoreCanvas = patchCanvasInDom(window);
      const prevFetch = globalThis.fetch;
      const signals: Record<string, AbortSignal[]> = { analyze: [], bench: [], export: [] };
      const pendingAnalyze = deferred<Response>();
      const pendingBench = deferred<Response>();
      const pendingExport = deferred<Response>();
      let notifyCount = 0;

      globalThis.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const sig = init?.signal as AbortSignal | undefined;
        if (url.includes('/benchmarks')) {
          if (sig) signals.bench.push(sig);
          return pendingBench.promise;
        }
        if (url.includes('/export')) {
          if (sig) signals.export.push(sig);
          return pendingExport.promise;
        }
        if (sig) signals.analyze.push(sig);
        return pendingAnalyze.promise;
      };

      const modal = new BlazarNeutrinoModal({
        onNotify: () => {
          notifyCount += 1;
        },
      });
      document.body.appendChild(modal.el);

      try {
        modal.open();
        modal.el.querySelector<HTMLButtonElement>('[data-action="export-csv"]')!.click();
        await flushAsync(10);

        assert.equal(signals.analyze.length, 1);
        assert.equal(signals.bench.length, 1);
        assert.equal(signals.export.length, 1);

        modal.close();
        assert.equal(signals.analyze[0].aborted, true);
        assert.equal(signals.bench[0].aborted, true);
        assert.equal(signals.export[0].aborted, true);

        // Resolving after close must not notify or mutate state
        pendingExport.resolve(makeJsonResponse({ filename: '../../evil\n.csv', content: 'a,b' }));
        pendingBench.resolve(makeJsonResponse(makeBenchmarksBundle()));
        pendingAnalyze.resolve(makeJsonResponse(makeBlazarResult()));
        await flushAsync(20);
        assert.equal(notifyCount, 0);

        // Theme store updates after destroy must not throw or redraw; destroy is idempotent
        modal.destroy();
        modal.destroy();
        store.patch({ theme: store.get().theme === 'dark' ? 'light' : 'dark' });

        // Re-opening after destroy is a no-op
        const countBefore = signals.analyze.length;
        modal.open();
        assert.equal(modal.isOpen(), false);
        assert.equal(signals.analyze.length, countBefore);
      } finally {
        modal.destroy();
        modal.el.remove();
        globalThis.fetch = prevFetch;
        restoreCanvas();
      }
    });
  });
});

describe('AgentDashboardModal hardening', () => {
  it('bounds numeric parameters and handles NaN/Infinity/non-array inputs in exported helpers', () => {
    const planNaN = buildAgentPlanAndRunPayload({
      goal: 'Inspect O VI',
      maxSteps: Number.NaN,
      provider: 'openai',
      model: 'gpt-4.1',
      formApiKey: 'placeholder-not-a-secret',
      temperature: 99,
      maxOutputTokens: -50,
      tokenBudget: 100,
    });
    assert.equal(planNaN.max_steps, 5);
    assert.equal(planNaN.temperature, 2);
    assert.equal(planNaN.max_tokens, undefined);
    assert.equal(planNaN.token_budget, 2048);

    const planInf = buildAgentPlanAndRunPayload({
      goal: 'Inspect O VI',
      maxSteps: Number.POSITIVE_INFINITY,
      provider: 'openai',
      model: 'gpt-4.1',
      formApiKey: 'placeholder-not-a-secret',
      temperature: -3,
      maxOutputTokens: 0,
    });
    assert.equal(planInf.max_steps, 5);
    assert.equal(planInf.temperature, 0);
    assert.equal(planInf.max_tokens, undefined);

    const proxyPayload = buildAiProxyRequestPayload({
      provider: 'openai',
      model: 'gpt-4.1',
      prompt: 'test',
      temperature: 5.5,
      maxOutputTokens: Number.NaN,
    });
    assert.equal(proxyPayload.temperature, 2);
    assert.equal(proxyPayload.max_tokens, undefined);

    assert.equal(formatByteSize(Number.NaN), '0 B');
    assert.equal(formatByteSize(Number.POSITIVE_INFINITY), '0 B');
    assert.equal(formatByteSize(Number.NEGATIVE_INFINITY), '0 B');
    assert.equal(formatByteSize(-100), '0 B');
    assert.equal(formatByteSize(0), '0 B');
    assert.equal(formatByteSize(2048), '2.0 KiB');

    assert.equal(
      formatAgentStepChain(null as unknown as ReadonlyArray<{ step: number; tool: string }>, true),
      'Synthesis',
    );
    assert.equal(
      formatAgentStepChain(
        [null as unknown as { step: number; tool: string }, { step: 1, tool: 'raycast' }],
        false,
      ),
      'Step 1: raycast',
    );
    assert.equal(normalizeToolForAllowlist(undefined as unknown as string), '');
  });

  it('guards IME Escape, drag-safe backdrop close, focus preservation on refresh, and safe rendering', async () => {
    await withDom(async ({ window, document }) => {
      const xss = makeScriptPayload();
      const refreshGate = deferred<void>();
      let firstRefresh = true;

      const fetchImpl: typeof fetch = async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/api/ai/tasks')) {
          if (!firstRefresh) {
            await refreshGate.promise;
          }
          return makeJsonResponse({
            tasks: [
              {
                id: 't1',
                title: xss,
                status: 'failed" onclick="alert(1)',
                progress: Number.NaN,
                summary: xss,
                tool_trace: [],
                created_at_ms: 0,
                updated_at_ms: 0,
              },
            ],
          });
        }
        if (url.includes('/api/ai/artifacts')) {
          return makeJsonResponse({
            artifacts: [
              {
                id: 'a1',
                name: xss,
                version: 1,
                format: 'markdown',
                mime_type: '',
                summary: '',
                content: xss,
                size_bytes: Number.NaN,
                created_at_ms: 0,
              },
            ],
          });
        }
        if (url.includes('/api/ai/skills')) return makeJsonResponse({ skills: [] });
        if (url.includes('/api/ai/automations')) return makeJsonResponse({ automations: [] });
        if (url.includes('/api/ai/tools')) return makeJsonResponse({ tools: [] });
        if (url.includes('/api/orchestrator/dags')) return makeJsonResponse({ dags: [] });
        if (url.includes('/api/cluster/status')) return makeJsonResponse({ active_jobs: [] });
        if (url.includes('/api/workers')) return makeJsonResponse({ workers: [] });
        return makeJsonResponse({});
      };

      const opener = document.createElement('button');
      opener.textContent = 'Open Agent Dashboard';
      document.body.appendChild(opener);
      opener.focus();

      const modal = new AgentDashboardModal({ fetchImpl });
      document.body.appendChild(modal.el);

      try {
        modal.open('tasks');
        await flushAsync(20);
        firstRefresh = false;

        // Verify XSS and status CSS class sanitization
        assert.equal(modal.el.querySelectorAll('script').length, 0);
        assert.equal((window as unknown as { __xss?: unknown }).__xss, undefined);
        assert.equal(modal.el.querySelector('[onclick]'), null);

        // Artifacts tab renders NaN byte size as '0 B'
        modal.setTab('artifacts');
        assert.ok(!(modal.el.textContent ?? '').includes('NaN B'));
        assert.ok((modal.el.textContent ?? '').includes('0 B'));

        // Focus a nav tab across background refresh and verify focus is preserved
        const tasksTabBtn = modal.el.querySelector<HTMLButtonElement>(
          `[data-agent-tab="${AGENT_DASHBOARD_TABS[0].id}"]`,
        )!;
        tasksTabBtn.focus();
        assert.equal(document.activeElement, tasksTabBtn);
        assert.equal(tasksTabBtn.id, agentDashboardTabId('tasks'));
        assert.equal(tasksTabBtn.getAttribute('aria-controls'), AGENT_DASHBOARD_TABPANEL_ID);

        const refreshPromise = modal.refreshAll();
        refreshGate.resolve();
        await refreshPromise;
        assert.equal(
          (document.activeElement as HTMLElement | null)?.getAttribute('data-agent-tab'),
          'tasks',
        );

        // Drag starting inside dialog released on backdrop must not close
        const dialog = modal.el.querySelector('[role="dialog"]')!;
        dialog.dispatchEvent(asDomEvent(new window.MouseEvent('pointerdown', { bubbles: true, button: 0 })));
        modal.el.dispatchEvent(asDomEvent(new window.MouseEvent('pointerup', { bubbles: true, button: 0 })));
        modal.el.dispatchEvent(asDomEvent(new window.MouseEvent('click', { bubbles: true, button: 0 })));
        assert.equal(modal.isOpen(), true);

        // IME composing Escape must not close
        const imeEsc = new window.KeyboardEvent('keydown', {
          key: 'Escape',
          bubbles: true,
          cancelable: true,
        });
        Object.defineProperty(imeEsc, 'isComposing', { value: true });
        modal.el.dispatchEvent(asDomEvent(imeEsc));
        assert.equal(modal.isOpen(), true);

        // Already-defaultPrevented Escape must not close
        const preventedEsc = new window.KeyboardEvent('keydown', {
          key: 'Escape',
          bubbles: true,
          cancelable: true,
        });
        preventedEsc.preventDefault();
        modal.el.dispatchEvent(asDomEvent(preventedEsc));
        assert.equal(modal.isOpen(), true);

        // Normal Escape closes and restores focus to opener
        modal.el.dispatchEvent(
          asDomEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })),
        );
        assert.equal(modal.isOpen(), false);
        assert.equal(document.activeElement, opener);

        // Direct backdrop click closes when reopened
        modal.open('tasks');
        assert.equal(modal.isOpen(), true);
        modal.el.dispatchEvent(asDomEvent(new window.MouseEvent('click', { bubbles: true, button: 0 })));
        assert.equal(modal.isOpen(), false);
      } finally {
        modal.destroy();
        modal.el.remove();
        opener.remove();
      }
    });
  });

  it('aborts in-flight mutations on destroy, makes destroy idempotent, and blocks reopen after destroy', async () => {
    await withDom(async ({ document }) => {
      let fetchCalls = 0;
      const cancelSignal: AbortSignal[] = [];

      const fetchImpl: typeof fetch = (_input: RequestInfo | URL, init?: RequestInit) => {
        fetchCalls += 1;
        const url = String(_input);
        if (url.includes('/cancel') && init?.signal) {
          cancelSignal.push(init.signal);
          return new Promise<Response>((_res, rej) => {
            init.signal?.addEventListener('abort', () => rej(new Error('Aborted')));
          });
        }
        return Promise.resolve(makeJsonResponse({ tasks: [], artifacts: [], skills: [], automations: [], tools: [] }));
      };

      const modal = new AgentDashboardModal({ fetchImpl });
      document.body.appendChild(modal.el);
      modal.open('tasks');
      await flushAsync(10);

      const pendingCancel = (modal as unknown as { cancelTask(id: string): Promise<void> }).cancelTask('t-1');
      assert.equal(cancelSignal.length, 1);
      assert.equal(cancelSignal[0].aborted, false);

      modal.destroy();
      modal.destroy();
      assert.equal(cancelSignal[0].aborted, true);
      await pendingCancel;

      const callsAfterDestroy = fetchCalls;
      modal.open('tasks');
      assert.equal(modal.isOpen(), false);
      assert.equal(fetchCalls, callsAfterDestroy);
    });
  });

  it('preserves static UI taste invariants across both hardened modal sources', () => {
    const blz = readFileSync(resolve(process.cwd(), 'src/components/BlazarNeutrinoModal.ts'), 'utf8');
    const adb = readFileSync(resolve(process.cwd(), 'src/components/AgentDashboardModal.ts'), 'utf8');
    for (const [name, src] of [
      ['BlazarNeutrinoModal', blz],
      ['AgentDashboardModal', adb],
    ] as const) {
      assert.ok(!src.includes('\u00b7'), `${name} must not contain middle-dot separators`);
      assert.ok(!src.includes('\u2022'), `${name} must not contain bullet separators`);
      assert.ok(!/\bdata-tip\s*=/.test(src), `${name} must use data-tooltip only`);
      assert.ok(!/\[\.\.\.(?:this\.)?\w*(?:Set|Aborts)\b/.test(src), `${name} must iterate Sets directly`);
    }
  });
});
