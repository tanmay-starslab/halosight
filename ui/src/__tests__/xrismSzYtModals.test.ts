import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { XrismSzModal } from '../components/XrismSzModal';
import {
  YtWorkbenchModal,
  applyPlotControlsToSpec,
  defaultYtExecuteRequest,
  sampleFrbAtNormalized,
  type YtFrbPayload,
} from '../components/YtWorkbenchModal';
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

function makeBadJsonResponse(ok = false, status = 500): Response {
  return {
    ok,
    status,
    json: async () => {
      throw new SyntaxError('Unexpected token');
    },
    text: async () => 'Internal Server Error',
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
    ellipse: noop,
    stroke: noop,
    fill: noop,
    clip: noop,
    rect: noop,
    translate: noop,
    rotate: noop,
    setLineDash: noop,
    fillText: noop,
    drawImage: noop,
    putImageData: noop,
    measureText: (txt: string) => ({ width: txt.length * 6 }),
    createImageData: (w: number, h: number) => ({
      width: w,
      height: h,
      data: new Uint8ClampedArray(w * h * 4),
    }),
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    font: '',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    globalAlpha: 1,
    imageSmoothingEnabled: true,
    shadowColor: '',
    shadowBlur: 0,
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
      right: 400,
      bottom: 300,
      width: 400,
      height: 300,
      toJSON: () => ({}),
    } as DOMRect;
  };
  return () => {
    proto.getContext = origGetContext;
    proto.getBoundingClientRect = origRect;
  };
}

function makeXrismSpectrum(overrides: Record<string, unknown> = {}) {
  return {
    preset_id: 'perseus',
    preset_label: 'Perseus',
    source_note: 'Offline fixture',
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

function makeXrismSz(overrides: Record<string, unknown> = {}) {
  return {
    preset_id: 'perseus',
    preset_label: 'Perseus',
    source_note: 'Offline fixture',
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

function makeXrismBenchmarks(overrides: Record<string, unknown> = {}) {
  return {
    presets: [],
    scaling_points: [
      {
        name: 'Perseus',
        survey: 'XRISM',
        m500_1e14_msun: 6.2,
        y500_1e5_mpc2: 6.8,
        y500_err_1e5_mpc2: 0.5,
        kt_kev: 4.05,
        lx_1e44_erg_s: 8.4,
        lx_err_1e44_erg_s: 0.4,
        redshift: 0.0179,
      },
    ],
    ym_planck_band: [
      { x: 1.0, y_median: 0.8, y_lo: 0.6, y_hi: 1.0 },
      { x: 10.0, y_median: 15.0, y_lo: 12.0, y_hi: 19.0 },
    ],
    lxt_rexcess_erosita_band: [
      { x: 2.0, y_median: 0.7, y_lo: 0.4, y_hi: 1.1 },
      { x: 10.0, y_median: 14.0, y_lo: 10.0, y_hi: 20.0 },
    ],
    xrism_turbulence_benchmarks: [
      {
        cluster: 'Perseus',
        mission: 'XRISM',
        sigma_turb_kms: 164,
        sigma_turb_err_kms: 10,
        p_nt_over_p_tot: 0.04,
        kt_kev: 4.05,
        reference: 'Hitomi+16',
      },
    ],
    hydrostatic_bias_benchmarks: [
      {
        survey: 'Planck',
        method: 'CMB+SZ',
        one_minus_b: 0.62,
        err: 0.03,
        reference: 'Planck+15',
      },
    ],
    ...overrides,
  };
}

function makeYtDataset(overrides: Record<string, unknown> = {}) {
  return {
    dataset_id: 'ds-1',
    basename: 'sim_1.h5',
    frontend: 'FLASHDataset',
    sim_code_label: 'FLASH',
    dimensionality: 3,
    geometry: 'cartesian',
    cosmological_simulation: false,
    current_redshift: null,
    current_time: { value: 1.0, units: 'Myr' },
    domain_left_edge: { values: [0, 0, 0], units: 'kpc' },
    domain_right_edge: { values: [80, 80, 80], units: 'kpc' },
    domain_width_kpc: [80, 80, 80],
    domain_center_kpc: [40, 40, 40],
    field_list: [['gas', 'density']],
    derived_field_list: [['gas', 'density']],
    field_catalog: [],
    particle_types: ['io'],
    particle_counts: { io: 10 },
    amr_stats: { max_level: 0, num_grids: 1 },
    ...overrides,
  };
}

describe('XrismSzModal hardening (lifecycle, bounds, NaN/Inf, XSS, Escape/ARIA)', () => {
  it('closes on Escape, restores focus, aborts pending fetches/exports, clears timers, and ignores post-destroy open', async () => {
    await withDom(async ({ window, document }) => {
      const restoreCanvas = patchCanvasInDom(window);
      const origFetch = globalThis.fetch;
      const specDef = deferred<Response>();
      const szDef = deferred<Response>();
      const benchDef = deferred<Response>();
      const exportDef = deferred<Response>();
      const signals: AbortSignal[] = [];
      let fetchCalls = 0;

      globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
        fetchCalls += 1;
        if (init?.signal) signals.push(init.signal);
        const url = String(input);
        if (url.includes('/spectrum')) return specDef.promise;
        if (url.includes('/sz-hydrostatic')) return szDef.promise;
        if (url.includes('/benchmarks')) return benchDef.promise;
        if (url.includes('/export')) return exportDef.promise;
        return makeJsonResponse({});
      }) as typeof fetch;

      try {
        const opener = document.createElement('button');
        opener.textContent = 'Open XRISM';
        document.body.appendChild(opener);
        opener.focus();

        const notifications: Array<[string, string | undefined]> = [];
        const modal = new XrismSzModal({
          onNotify: (m, s) => notifications.push([m, s]),
        });
        document.body.appendChild(modal.el);
        modal.open('spectrum');

        assert.equal(modal.isOpen(), true);
        const mainEl = modal.el.querySelector<HTMLElement>('.xrism-main')!;
        assert.equal(mainEl.getAttribute('aria-busy'), 'true');
        assert.equal(signals.length, 3);

        // Kick off an export and verify it aborts on close
        modal.el.querySelector<HTMLButtonElement>('[data-action="export-csv"]')!.click();
        assert.equal(signals.length, 4);

        // Schedule a debounced slider fetch and verify close clears the timer
        const sigmaInput = modal.el.querySelector<HTMLInputElement>('[data-param="sigma"]')!;
        sigmaInput.value = '250';
        sigmaInput.dispatchEvent(new window.Event('input', { bubbles: true }) as unknown as Event);

        // Escape closes modal via ModalFocusTrap and restores focus
        document.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }) as unknown as Event,
        );
        assert.equal(modal.isOpen(), false);
        assert.equal(document.activeElement, opener);
        assert.equal(mainEl.getAttribute('aria-busy'), 'false');
        assert.ok(signals.every((sig) => sig.aborted), 'All in-flight requests and export must abort on close');

        // Cold loading skeleton must clear when closed mid-load
        const specLoading = modal.el.querySelector<HTMLElement>('[data-slot="xrism-spec-loading"]')!;
        assert.equal(specLoading.hidden, true);

        // Late-resolving payloads must be ignored
        specDef.resolve(makeJsonResponse(makeXrismSpectrum()));
        szDef.resolve(makeJsonResponse(makeXrismSz()));
        benchDef.resolve(makeJsonResponse(makeXrismBenchmarks()));
        exportDef.resolve(makeJsonResponse({ filename: 'late.csv', content: 'a,b\n1,2\n' }));
        await flushAsync(110);

        assert.equal(fetchCalls, 4, 'Debounced slider timer must not fire after close');
        assert.equal(notifications.length, 0, 'Aborted export must not notify');

        // Destroy makes open() a no-op and unsubscribes store updates safely
        modal.destroy();
        modal.open('sz_maps');
        assert.equal(modal.isOpen(), false, 'open() after destroy() must be a no-op');
        const prevTheme = store.get().theme;
        store.patch({ theme: prevTheme === 'dark' ? 'light' : 'dark' });
        store.patch({ theme: prevTheme });
      } finally {
        globalThis.fetch = origFetch;
        restoreCanvas();
      }
    });
  });

  it('clamps slider numeric bounds, ignores invalid presets/tabs, and handles NaN/Inf/malformed payloads safely', async () => {
    await withDom(async ({ window, document }) => {
      const restoreCanvas = patchCanvasInDom(window);
      const origFetch = globalThis.fetch;
      const xss = makeScriptPayload();
      let mode: 'nan' | 'malformed' | 'error' = 'nan';
      const sentBodies: Array<Record<string, unknown>> = [];

      globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
        const url = String(input);
        if (init?.body) {
          sentBodies.push(JSON.parse(String(init.body)) as Record<string, unknown>);
        }
        if (mode === 'error') {
          return makeJsonResponse({ error: `bad ${xss}` }, false, 502);
        }
        if (mode === 'malformed') {
          return makeJsonResponse({ unexpected: true });
        }
        if (url.includes('/spectrum')) {
          return makeJsonResponse(
            makeXrismSpectrum({
              preset_label: xss,
              recovered_sigma_turb_kms: Number.NaN,
              recovered_fwhm_ev: Number.POSITIVE_INFINITY,
              fwhm_recovery_error_pct: Number.NaN,
              p_nt_over_p_tot: Number.NaN,
              mach_1d: Number.NEGATIVE_INFINITY,
              sound_speed_kms: Number.NaN,
              w_to_z_ratio: Number.NaN,
              w_to_z_optically_thin: Number.NaN,
              resonance_suppression_frac: Number.NaN,
              fe26_to_fe25_ratio: Number.NaN,
              fe_k_line_counts: Number.NaN,
              counts_model: [Number.NaN, 200, Number.POSITIVE_INFINITY],
              counts_observed: [Number.NaN, 190, 50],
              counts_err: [Number.NaN, 10, 0],
              comp_w: [Number.NaN, 10],
              lines: [
                {
                  id: 'constructor',
                  label: xss,
                  ion: 'Fe',
                  rest_energy_kev: Number.NaN,
                  shifted_energy_kev: 6.7,
                  obs_energy_kev: Number.POSITIVE_INFINITY,
                  emissivity_rel: 1,
                  optical_depth: 1,
                  escape_fraction: Number.NaN,
                  thermal_sigma_ev: Number.NaN,
                  turb_sigma_ev: Number.NaN,
                  lsf_sigma_ev: Number.NaN,
                  total_fwhm_ev: Number.NaN,
                  integrated_counts: Number.NaN,
                },
              ],
              elapsed_ms: Number.NaN,
            }),
          );
        }
        if (url.includes('/sz-hydrostatic')) {
          return makeJsonResponse(
            makeXrismSz({
              preset_label: xss,
              map_size: 4,
              half_extent_kpc: 0,
              r500_kpc: Number.NaN,
              y_peak: Number.NaN,
              y_min_pos: Number.NaN,
              ksz_abs_max_uk: Number.NaN,
              y500_mpc2: Number.POSITIVE_INFINITY,
              m500_true_msun: Number.NaN,
              m500_hse_msun: Number.NaN,
              lx_erg_s: Number.NaN,
              b_hse_500: Number.NaN,
              one_minus_b_500: Number.NaN,
              p_nt_frac_core: Number.NaN,
              p_nt_frac_r500: Number.NaN,
              compton_y_map: Array(16).fill(Number.NaN),
              ksz_dt_uk_map: Array(16).fill(Number.POSITIVE_INFINITY),
              radial_bins: [
                {
                  r_kpc: Number.NaN,
                  r_over_r500: -1,
                  ne_cm3: 0,
                  kt_kev: 0,
                  sigma_turb_kms: 0,
                  p_th_kev_cm3: 0,
                  p_nt_kev_cm3: 0,
                  p_nt_over_p_tot: Number.NaN,
                  m_hse_msun: Number.NaN,
                  m_true_msun: Number.NaN,
                  one_minus_b: Number.NaN,
                  b_hse: Number.NaN,
                  compton_y: Number.NaN,
                  compton_y_beta_analytic: Number.NaN,
                  ksz_dt_uk: Number.NaN,
                  sx_rel: 0,
                },
                {
                  r_kpc: 100,
                  r_over_r500: 0.2,
                  ne_cm3: 0.01,
                  kt_kev: 4,
                  sigma_turb_kms: 150,
                  p_th_kev_cm3: 0.1,
                  p_nt_kev_cm3: 0.01,
                  p_nt_over_p_tot: Number.NaN,
                  m_hse_msun: 1e13,
                  m_true_msun: 1.2e13,
                  one_minus_b: 0.85,
                  b_hse: 0.15,
                  compton_y: 1e-5,
                  compton_y_beta_analytic: 1e-5,
                  ksz_dt_uk: -5,
                  sx_rel: 1e-3,
                },
              ],
            }),
          );
        }
        return makeJsonResponse(
          makeXrismBenchmarks({
            scaling_points: [
              {
                name: xss,
                survey: null,
                m500_1e14_msun: Number.NaN,
                y500_1e5_mpc2: 5,
                y500_err_1e5_mpc2: Number.NaN,
                kt_kev: 4,
                lx_1e44_erg_s: Number.POSITIVE_INFINITY,
                lx_err_1e44_erg_s: Number.NaN,
                redshift: 0.02,
              },
            ],
            xrism_turbulence_benchmarks: [
              {
                cluster: xss,
                mission: xss,
                sigma_turb_kms: Number.NaN,
                sigma_turb_err_kms: Number.NaN,
                p_nt_over_p_tot: Number.NaN,
                kt_kev: 4,
                reference: xss,
              },
            ],
            hydrostatic_bias_benchmarks: [
              {
                survey: xss,
                method: xss,
                one_minus_b: Number.NaN,
                err: Number.NaN,
                reference: xss,
              },
            ],
          }),
        );
      }) as typeof fetch;

      try {
        const modal = new XrismSzModal();
        document.body.appendChild(modal.el);
        // Invalid tab value must be ignored and default to spectrum
        modal.open('invalid_tab' as never);
        await flushAsync(20);

        const kpiText = modal.el.querySelector('[data-slot="kpi-strip"]')?.textContent ?? '';
        assert.ok(!kpiText.includes('NaN'), `KPI strip must not leak NaN: ${kpiText}`);
        assert.ok(!kpiText.includes('Infinity'), `KPI strip must not leak Infinity: ${kpiText}`);
        assert.equal(modal.el.querySelectorAll('script').length, 0, 'XSS script element must not be injected');

        // Draw every tab with NaN/Inf/short-array data to ensure zero canvas exceptions
        for (const tab of ['sz_maps', 'hydrostatic', 'benchmarks', 'spectrum'] as const) {
          modal.el.querySelector<HTMLButtonElement>(`[data-tab="${tab}"]`)!.click();
          await flushAsync(10);
          assert.equal(modal.el.querySelectorAll('script').length, 0);
        }

        // Preset guard ignores prototype keys
        const presetSel = modal.el.querySelector<HTMLSelectElement>('[data-slot="preset-select"]')!;
        const countBefore = sentBodies.length;
        presetSel.value = '__proto__';
        presetSel.dispatchEvent(new window.Event('change', { bubbles: true }) as unknown as Event);
        await flushAsync(10);
        assert.equal(sentBodies.length, countBefore, 'Invalid preset must not trigger fetch');

        // Slider clamps out-of-range value to [0, 600] even if DOM attributes are bypassed
        const sigmaInput = modal.el.querySelector<HTMLInputElement>('[data-param="sigma"]')!;
        sigmaInput.type = 'text';
        sigmaInput.value = '99999';
        sigmaInput.dispatchEvent(new window.Event('input', { bubbles: true }) as unknown as Event);
        assert.equal(sigmaInput.value, '600');
        // Non-finite / non-numeric slider value resets back to last valid bounded value
        sigmaInput.value = 'not-a-number';
        sigmaInput.dispatchEvent(new window.Event('input', { bubbles: true }) as unknown as Event);
        assert.equal(sigmaInput.value, '600');
        sigmaInput.type = 'range';

        // Malformed 200 payload sets safe error status instead of crashing
        mode = 'malformed';
        presetSel.value = 'coma';
        presetSel.dispatchEvent(new window.Event('change', { bubbles: true }) as unknown as Event);
        await flushAsync(20);
        const statusEl = modal.el.querySelector('[data-slot="status"]')!;
        assert.match(statusEl.textContent ?? '', /Malformed/);

        // HTTP error with XSS payload renders strictly as text
        mode = 'error';
        presetSel.value = 'virgo';
        presetSel.dispatchEvent(new window.Event('change', { bubbles: true }) as unknown as Event);
        await flushAsync(20);
        assert.match(statusEl.textContent ?? '', /HTTP 502/);
        assert.equal(modal.el.querySelectorAll('script').length, 0);

        // Verify tables have aria-label and inactive panels have hidden attribute
        const tables = modal.el.querySelectorAll('table');
        assert.equal(tables.length, 2);
        for (const tbl of Array.from(tables)) {
          assert.ok(tbl.getAttribute('aria-label'), 'Table must have aria-label');
        }
        assert.equal(modal.el.querySelector<HTMLElement>('#xrism-panel-sz_maps')?.hidden, true);
        assert.equal(modal.el.querySelector<HTMLElement>('#xrism-panel-spectrum')?.hidden, false);

        modal.destroy();
      } finally {
        globalThis.fetch = origFetch;
        restoreCanvas();
      }
    });
  });

  it('rejects malformed export responses safely and guards backdrop drag-release clicks', async () => {
    await withDom(async ({ window, document }) => {
      const restoreCanvas = patchCanvasInDom(window);
      const origFetch = globalThis.fetch;
      const notes: Array<[string, string | undefined]> = [];

      globalThis.fetch = (async (input: unknown) => {
        const url = String(input);
        if (url.includes('/export')) return makeJsonResponse({ bad: true });
        if (url.includes('/spectrum')) return makeJsonResponse(makeXrismSpectrum());
        if (url.includes('/sz-hydrostatic')) return makeJsonResponse(makeXrismSz());
        return makeJsonResponse(makeXrismBenchmarks());
      }) as typeof fetch;

      try {
        const modal = new XrismSzModal({
          onNotify: (m, s) => notes.push([m, s]),
        });
        document.body.appendChild(modal.el);
        modal.open('spectrum');
        await flushAsync(20);

        // Drag starting inside dialog and releasing on backdrop must NOT close
        const card = modal.el.querySelector<HTMLElement>('.xrism-card')!;
        card.dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true, button: 0 }) as unknown as Event);
        modal.el.dispatchEvent(new window.MouseEvent('mouseup', { bubbles: true, button: 0 }) as unknown as Event);
        modal.el.dispatchEvent(new window.MouseEvent('click', { bubbles: true, button: 0 }) as unknown as Event);
        assert.equal(modal.isOpen(), true);

        // Export with malformed response notifies failure cleanly
        modal.el.querySelector<HTMLButtonElement>('[data-action="export-latex"]')!.click();
        await flushAsync(20);
        assert.equal(notes.length, 1);
        assert.equal(notes[0][0], 'Export failed');
        assert.match(notes[0][1] ?? '', /Malformed export/);

        // Genuine backdrop click closes modal
        modal.el.dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true, button: 0 }) as unknown as Event);
        modal.el.dispatchEvent(new window.MouseEvent('mouseup', { bubbles: true, button: 0 }) as unknown as Event);
        modal.el.dispatchEvent(new window.MouseEvent('click', { bubbles: true, button: 0 }) as unknown as Event);
        assert.equal(modal.isOpen(), false);

        modal.destroy();
      } finally {
        globalThis.fetch = origFetch;
        restoreCanvas();
      }
    });
  });
});

describe('YtWorkbenchModal hardening (helpers, lifecycle, bounds, XSS, Escape/ARIA)', () => {
  it('guards sampleFrbAtNormalized against NaN, Infinity, non-positive dims, and non-finite cells', () => {
    const base: YtFrbPayload = {
      width: 2,
      height: 2,
      values: [
        [Number.NaN, 5],
        [Number.POSITIVE_INFINITY, 10],
      ],
      xmin: -10,
      xmax: 10,
      ymin: -5,
      ymax: 5,
      x_label: 'x',
      y_label: 'y',
      x_units: 'kpc',
      y_units: 'kpc',
      z_units: 'g/cm**3',
      vmin: 0,
      vmax: 10,
      log_scale: false,
    };

    assert.equal(sampleFrbAtNormalized(base, Number.NaN, 0.5), null);
    assert.equal(sampleFrbAtNormalized(base, 0.5, Number.POSITIVE_INFINITY), null);
    assert.equal(sampleFrbAtNormalized({ ...base, width: Number.NaN }, 0.5, 0.5), null);
    assert.equal(sampleFrbAtNormalized({ ...base, xmin: Number.NEGATIVE_INFINITY }, 0.5, 0.5), null);
    assert.equal(sampleFrbAtNormalized({ ...base, values: [] }, 0.5, 0.5), null);

    // Non-finite cell values coerce to null rather than NaN/Infinity
    const nanCell = sampleFrbAtNormalized(base, 0.1, 0.9);
    assert.ok(nanCell);
    assert.equal(nanCell.value, null);
    const infCell = sampleFrbAtNormalized(base, 0.1, 0.1);
    assert.ok(infCell);
    assert.equal(infCell.value, null);
    const okCell = sampleFrbAtNormalized(base, 0.9, 0.1);
    assert.ok(okCell);
    assert.equal(okCell.value, 10);
  });

  it('clamps resolution, n_bins, width, center, and enum fields in applyPlotControlsToSpec', () => {
    const prev = defaultYtExecuteRequest().plot;
    const next = applyPlotControlsToSpec(prev, {
      mode: 'bogus' as never,
      ftype: 'gas',
      fname: 'density',
      axis: 'w' as never,
      method: 'invalid' as never,
      colormap: 'viridis',
      resolution: Number.POSITIVE_INFINITY,
      n_bins: 9999,
      width: -5,
      widthUnits: 'kpc',
      center: [Number.NaN, 0.5, 0.5],
    });
    assert.equal(next.mode, prev.mode);
    assert.equal(next.axis, prev.axis);
    assert.equal(next.method, prev.method);
    assert.equal(next.resolution, 256);
    assert.equal(next.n_bins, 256);
    assert.equal(next.width, null);
    assert.equal(next.width_units, null);
    assert.equal(next.center, prev.center);

    const low = applyPlotControlsToSpec(prev, {
      mode: 'phase_2d',
      ftype: 'gas',
      fname: 'pressure',
      axis: 'x',
      method: 'mip',
      colormap: 'inferno',
      resolution: 2,
      nBins: 1,
      width: Number.NaN,
    });
    assert.equal(low.resolution, 64);
    assert.equal(low.n_bins, 8);
    assert.equal(low.width, null);
    assert.deepEqual(low.z_field, ['gas', 'pressure']);
  });

  it('aborts in-flight status/browse/load/execute/install fetches on close, clears cold skeletons, and ignores stale rejections', async () => {
    await withDom(async ({ window }) => {
      const origFetch = globalThis.fetch;
      const statusDef = deferred<Response>();
      const browseDef = deferred<Response>();
      const loadDef = deferred<Response>();
      const execDef = deferred<Response>();
      const installDef = deferred<Response>();
      const signals: AbortSignal[] = [];

      globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
        if (init?.signal) signals.push(init.signal);
        const url = String(input);
        if (url.includes('/status')) return statusDef.promise;
        if (url.includes('/browse')) return browseDef.promise;
        if (url.includes('/load')) return loadDef.promise;
        if (url.includes('/execute')) return execDef.promise;
        if (url.includes('/envs/cgm/install')) return installDef.promise;
        return makeJsonResponse({});
      }) as typeof fetch;

      try {
        const modal = new YtWorkbenchModal();
        modal.open();
        assert.equal(signals.length, 2);

        const pathIn = modal.el.querySelector<HTMLInputElement>('[data-input="dataset-path"]')!;
        pathIn.value = '/data/sim.h5';
        // Trigger load via Enter key
        pathIn.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }) as unknown as Event,
        );
        modal.el.querySelector<HTMLButtonElement>('[data-action="execute-yt"]')!.click();
        modal.el.querySelector<HTMLButtonElement>('[data-action="install-cgm-env"]')!.click();
        assert.equal(signals.length, 5);

        modal.close();
        assert.ok(signals.every((s) => s.aborted), 'Every pending request must abort on close');
        assert.equal(modal.el.querySelector('.cgs-skeleton-stack'), null, 'Cold skeletons must clear on close');

        // Stale non-abort rejections must not populate error box after close
        statusDef.reject(new Error('stale status'));
        browseDef.reject(new Error('stale browse'));
        loadDef.reject(new Error('stale load'));
        execDef.reject(new Error('stale exec'));
        installDef.reject(new Error('stale install'));
        await flushAsync(20);

        const errBox = modal.el.querySelector('[data-slot="error-box"]')!;
        assert.equal(errBox.textContent, '');

        // Destroy makes open()/openWithPath() no-ops
        modal.destroy();
        modal.open();
        modal.openWithPath('/data/other.h5');
        assert.equal(modal.isOpen(), false);
        assert.equal(modal.el.isConnected, false);
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });

  it('validates derived field aliases against malformed shapes and prototype pollution, handles XSS/NaN/non-JSON errors, and resets HUD on execute error', async () => {
    await withDom(async ({ window }) => {
      const restoreCanvas = patchCanvasInDom(window);
      const origFetch = globalThis.fetch;
      const xss = makeScriptPayload();
      let execMode: 'stats_nan' | 'bad_json' | 'network' = 'stats_nan';
      let lastExecBody: Record<string, unknown> | null = null;

      globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/status')) {
          return makeJsonResponse({
            yt_available: true,
            unyt_available: true,
            yt_version: '4.4',
            unyt_version: '3.0',
            python_executable: 'python3',
            worker_script_available: true,
            supported_frontends: [{ code: xss, frontend: xss, pattern: xss }],
            install_command: 'pip install yt unyt',
          });
        }
        if (url.includes('/browse')) {
          return makeJsonResponse({
            current_path: `/data/${xss}`,
            parent_path: null,
            roots: ['/data'],
            entries: [
              {
                name: xss,
                path: '/data/sim.h5',
                is_dir: false,
                size_bytes: 100,
                yt_dataset_hint: { detected: true, code: xss, entrypoint_path: '', badge: xss },
              },
            ],
          });
        }
        if (url.includes('/load')) {
          return makeBadJsonResponse(false, 500);
        }
        if (url.includes('/execute')) {
          lastExecBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
          if (execMode === 'bad_json') return makeBadJsonResponse(false, 503);
          if (execMode === 'network') throw new Error(`offline ${xss}`);
          return makeJsonResponse({
            dataset_id: 'ds-1',
            mode: 'volume_stats',
            field: ['gas', 'density'],
            registered_derived_fields: [],
            png_base64: null,
            frb: null,
            profile_1d: null,
            volume_stats: {
              cell_count: Number.NaN,
              total_mass_msun: null,
              volume_kpc3: null,
              field_min: Number.NEGATIVE_INFINITY,
              field_max: Number.POSITIVE_INFINITY,
              field_mean: Number.NaN,
              field_median: Number.NaN,
              field_std: Number.NaN,
              field_units: xss,
              histogram_edges: [],
              histogram_counts: [],
            },
            python_script: xss,
            notebook_json: { cells: [] },
          });
        }
        return makeJsonResponse(makeYtDataset());
      }) as typeof fetch;

      try {
        const modal = new YtWorkbenchModal();
        modal.open();
        await flushAsync(20);

        assert.equal(modal.el.querySelectorAll('script').length, 0, 'XSS in status/browse must be escaped');

        // Derived field alias validation
        const dfName = modal.el.querySelector<HTMLInputElement>('[data-input="df-name"]')!;
        const dfFormula = modal.el.querySelector<HTMLInputElement>('[data-input="df-formula"]')!;
        const dfAliases = modal.el.querySelector<HTMLInputElement>('[data-input="df-aliases"]')!;
        const addBtn = modal.el.querySelector<HTMLButtonElement>('[data-action="add-derived-field"]')!;
        const errBox = modal.el.querySelector<HTMLElement>('[data-slot="error-box"]')!;

        dfName.value = 'my_field';
        dfFormula.value = 'rho * 2';
        for (const bad of ['null', '[]', '{"rho":"bad"}', '{"__proto__":["gas","density"]}']) {
          dfAliases.value = bad;
          addBtn.click();
          assert.match(errBox.textContent ?? '', /valid JSON object/);
        }
        dfAliases.value = '{"rho":["gas","density"]}';
        addBtn.click();
        assert.equal(errBox.textContent, '');
        assert.equal(modal.el.querySelectorAll('[data-slot="derived-fields-list"] .ytwb-kv').length, 1);

        // Positive bounds fallback on container sphere radius
        const kindSel = modal.el.querySelector<HTMLSelectElement>('[data-input="container-kind"]')!;
        kindSel.value = 'sphere';
        kindSel.dispatchEvent(new Event('change'));
        const radIn = modal.el.querySelector<HTMLInputElement>('[data-input="container-radius"]')!;
        radIn.value = '-4';
        radIn.dispatchEvent(new Event('input'));
        const astText = modal.el.querySelector('[data-slot="container-ast-preview"]')?.textContent ?? '';
        assert.equal(JSON.parse(astText).radius, 0.25);

        // Non-JSON 500 on load yields clean HTTP error instead of SyntaxError
        const pathIn = modal.el.querySelector<HTMLInputElement>('[data-input="dataset-path"]')!;
        pathIn.value = '/data/fail.h5';
        modal.el.querySelector<HTMLButtonElement>('[data-action="load-dataset"]')!.click();
        await flushAsync(20);
        assert.match(errBox.textContent ?? '', /HTTP 500/);

        // Volume stats with NaN/Inf render cleanly without NaN/Infinity strings or XSS
        const resIn = modal.el.querySelector<HTMLInputElement>('[data-input="plot-res"]')!;
        resIn.value = '99999';
        const binsIn = modal.el.querySelector<HTMLInputElement>('[data-input="plot-nbins"]')!;
        binsIn.value = '1';
        modal.el.querySelector<HTMLButtonElement>('[data-action="execute-yt"]')!.click();
        await flushAsync(20);

        assert.ok(lastExecBody);
        const plotPayload = (lastExecBody as { plot: { resolution: number; n_bins: number } }).plot;
        assert.equal(plotPayload.resolution, 1024);
        assert.equal(plotPayload.n_bins, 8);
        const statsText = modal.el.querySelector('[data-slot="volume-stats-grid"]')?.textContent ?? '';
        assert.ok(!statsText.includes('NaN'), `stats grid leaked NaN: ${statsText}`);
        assert.ok(!statsText.includes('Infinity'), `stats grid leaked Infinity: ${statsText}`);
        assert.equal(modal.el.querySelectorAll('script').length, 0);

        // Non-JSON 503 on execute shows HTTP 503
        execMode = 'bad_json';
        modal.el.querySelector<HTMLButtonElement>('[data-action="execute-yt"]')!.click();
        await flushAsync(20);
        assert.match(errBox.textContent ?? '', /HTTP 503/);

        // Network error on execute resets HUD to 'Execution failed' and escapes XSS
        execMode = 'network';
        modal.el.querySelector<HTMLButtonElement>('[data-action="execute-yt"]')!.click();
        await flushAsync(20);
        assert.equal(modal.el.querySelector('[data-slot="hover-hud"]')?.textContent, 'Execution failed');
        assert.match(errBox.textContent ?? '', /offline/);
        assert.equal(modal.el.querySelectorAll('script').length, 0);

        modal.destroy();
      } finally {
        globalThis.fetch = origFetch;
        restoreCanvas();
      }
    });
  });

  it('detaches plot image onload/onerror on clear and renders safe error when image fails to decode', async () => {
    await withDom(async ({ window }) => {
      const restoreCanvas = patchCanvasInDom(window);
      const origFetch = globalThis.fetch;
      const origImage = (globalThis as Record<string, unknown>).Image;
      const createdImages: Array<{ onload: (() => void) | null; onerror: (() => void) | null; src: string }> = [];

      class FakeImage {
        width = 0;
        height = 0;
        onload: (() => void) | null = null;
        onerror: (() => void) | null = null;
        src = '';
        constructor() {
          createdImages.push(this);
        }
      }
      (globalThis as Record<string, unknown>).Image = FakeImage;

      globalThis.fetch = (async (input: unknown) => {
        const url = String(input);
        if (url.includes('/status')) {
          return makeJsonResponse({
            yt_available: true,
            unyt_available: true,
            yt_version: '4.4',
            unyt_version: '3.0',
            python_executable: 'python3',
            worker_script_available: true,
            supported_frontends: [],
            install_command: 'pip install yt unyt',
          });
        }
        if (url.includes('/browse')) {
          return makeJsonResponse({ current_path: '/data', parent_path: null, roots: ['/data'], entries: [] });
        }
        if (url.includes('/execute')) {
          return makeJsonResponse({
            dataset_id: 'ds-1',
            mode: 'slice',
            field: ['gas', 'density'],
            registered_derived_fields: [],
            png_base64: 'AAAA',
            frb: null,
            profile_1d: null,
            volume_stats: null,
            python_script: 'import yt',
            notebook_json: { cells: [] },
          });
        }
        return makeJsonResponse(makeYtDataset());
      }) as typeof fetch;

      try {
        const modal = new YtWorkbenchModal();
        modal.open();
        await flushAsync(15);

        modal.el.querySelector<HTMLButtonElement>('[data-action="execute-yt"]')!.click();
        await flushAsync(15);
        assert.equal(createdImages.length, 1);

        // Corrupt image triggers safe error message
        createdImages[0].onerror?.();
        const errBox = modal.el.querySelector<HTMLElement>('[data-slot="error-box"]')!;
        assert.match(errBox.textContent ?? '', /Failed to decode rendered plot image/);

        // Re-execute and close before image finishes -> handlers must be detached
        modal.el.querySelector<HTMLButtonElement>('[data-action="execute-yt"]')!.click();
        await flushAsync(15);
        assert.equal(createdImages.length, 2);
        modal.close();
        assert.equal(createdImages[1].onload, null);
        assert.equal(createdImages[1].onerror, null);

        modal.destroy();
      } finally {
        globalThis.fetch = origFetch;
        (globalThis as Record<string, unknown>).Image = origImage;
        restoreCanvas();
      }
    });
  });

  it('preserves active_snapshot readouts outside slider bounds, aborts sibling fetches on failure, and handles null array elements & formatting edge cases', async () => {
    await withDom(async ({ window, document }) => {
      const restoreCanvas = patchCanvasInDom(window);
      const origFetch = globalThis.fetch;
      const notes: Array<[string, string | undefined]> = [];
      let failSz = false;
      const siblingSignals: AbortSignal[] = [];

      globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/export')) {
          return makeJsonResponse({ filename: 'empty.csv', content: '' });
        }
        if (failSz) {
          if (init?.signal) siblingSignals.push(init.signal);
          if (url.includes('/sz-hydrostatic')) {
            throw new Error('SZ boom');
          }
          return new Promise<Response>(() => {});
        }
        if (url.includes('/spectrum')) {
          return makeJsonResponse(
            makeXrismSpectrum({
              preset_id: 'active_snapshot',
              kt_kev: 15.0,
              sigma_turb_kms: 750,
              v_bulk_kms: 1200,
              z_fe_solar: 2.0,
              tau_w: 5.0,
              resonance_suppression_frac: Number.NaN,
              counts_model: [100, 1.6e308, 100],
              lines: [
                null,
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
            }),
          );
        }
        if (url.includes('/sz-hydrostatic')) {
          return makeJsonResponse(
            makeXrismSz({
              preset_id: 'active_snapshot',
              kt_kev: 15.0,
              sigma_turb_kms: 750,
              y_min_pos: 1e-3,
              y_peak: 1e-5,
            }),
          );
        }
        return makeJsonResponse(
          makeXrismBenchmarks({
            scaling_points: [null],
            xrism_turbulence_benchmarks: [null],
            hydrostatic_bias_benchmarks: [null],
          }),
        );
      }) as typeof fetch;

      try {
        const modal = new XrismSzModal({
          onNotify: (m, s) => notes.push([m, s]),
        });
        document.body.appendChild(modal.el);
        modal.open('spectrum');
        await flushAsync(20);

        const presetSel = modal.el.querySelector<HTMLSelectElement>('[data-slot="preset-select"]')!;
        presetSel.value = 'active_snapshot';
        presetSel.dispatchEvent(new window.Event('change', { bubbles: true }) as unknown as Event);
        await flushAsync(20);

        // Actual snapshot values beyond slider bounds are preserved in readouts
        assert.equal(modal.el.querySelector('[data-val="kt"]')?.textContent, '15.00 keV');
        assert.match(modal.el.querySelector('[data-val="sigma"]')?.textContent ?? '', /^750/);
        assert.match(modal.el.querySelector('[data-val="vbulk"]')?.textContent ?? '', /^\+1200/);
        assert.match(modal.el.querySelector('[data-val="zfe"]')?.textContent ?? '', /^2\.00/);
        assert.equal(modal.el.querySelector('[data-val="tauw"]')?.textContent, '5.00');

        // Non-finite suppression fallback renders '—' rather than '−—'
        const kpiText = modal.el.querySelector('[data-slot="kpi-strip"]')?.textContent ?? '';
        assert.ok(!kpiText.includes('\u2212\u2014'), `KPI leaked '−—': ${kpiText}`);

        // Empty slider input does not coerce to min
        const sigmaInput = modal.el.querySelector<HTMLInputElement>('[data-param="sigma"]')!;
        sigmaInput.type = 'text';
        sigmaInput.value = '';
        sigmaInput.dispatchEvent(new window.Event('input', { bubbles: true }) as unknown as Event);
        assert.match(modal.el.querySelector('[data-val="sigma"]')?.textContent ?? '', /^750/);
        sigmaInput.type = 'range';

        // Switch to sz_maps to exercise inverted y_min_pos > y_peak guard
        modal.el.querySelector<HTMLButtonElement>('[data-tab="sz_maps"]')!.click();
        await flushAsync(10);

        // Empty export content does not emit success notification
        modal.el.querySelector<HTMLButtonElement>('[data-action="export-csv"]')!.click();
        await flushAsync(20);
        assert.equal(notes.length, 1);
        assert.equal(notes[0][0], 'Export failed');

        // Early Promise.all rejection aborts remaining sibling fetches
        failSz = true;
        presetSel.value = 'coma';
        presetSel.dispatchEvent(new window.Event('change', { bubbles: true }) as unknown as Event);
        await flushAsync(20);
        assert.ok(siblingSignals.length >= 2 && siblingSignals.every((s) => s.aborted));

        modal.destroy();
      } finally {
        globalThis.fetch = origFetch;
        restoreCanvas();
      }
    });
  });

  it('tracks concurrent aria-busy via tokens, resets install button & HUD on cancel/onerror, and guards null/non-detected browser entries', async () => {
    await withDom(async ({ window }) => {
      const restoreCanvas = patchCanvasInDom(window);
      const origFetch = globalThis.fetch;
      const origImage = (globalThis as Record<string, unknown>).Image;
      const createdImages: Array<{ onload: (() => void) | null; onerror: (() => void) | null; src: string }> = [];

      class FakeImage {
        width = 100;
        height = 100;
        onload: (() => void) | null = null;
        onerror: (() => void) | null = null;
        src = '';
        constructor() {
          createdImages.push(this);
        }
      }
      (globalThis as Record<string, unknown>).Image = FakeImage;

      let loadDef = deferred<Response>();
      let execDef = deferred<Response>();
      let installDef = deferred<Response>();
      let statusArrayPayload = false;

      globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/status')) {
          if (statusArrayPayload) return makeJsonResponse([]);
          return makeJsonResponse({
            yt_available: false,
            unyt_available: false,
            yt_version: null,
            unyt_version: null,
            python_executable: null,
            worker_script_available: true,
            supported_frontends: [null, { code: 'FLASH', frontend: 'FLASHDataset', pattern: '*.h5' }],
            install_command: 'pip install yt unyt',
          });
        }
        if (url.includes('/browse')) {
          return makeJsonResponse({
            current_path: '/data',
            parent_path: null,
            roots: ['/data'],
            entries: [
              null,
              {
                name: 'not_detected.h5',
                path: '/data/not_detected.h5',
                is_dir: false,
                size_bytes: 10,
                yt_dataset_hint: { detected: false, code: 'FLASH', entrypoint_path: '/data/not_detected.h5', badge: 'NO' },
              },
            ],
          });
        }
        if (url.includes('/load')) {
          const sig = init?.signal;
          return new Promise<Response>((res, rej) => {
            sig?.addEventListener('abort', () => {
              const err = new Error('Aborted');
              err.name = 'AbortError';
              rej(err);
            });
            void loadDef.promise.then(res, rej);
          });
        }
        if (url.includes('/execute')) return execDef.promise;
        if (url.includes('/envs/cgm/install')) return installDef.promise;
        return makeJsonResponse({});
      }) as typeof fetch;

      try {
        const modal = new YtWorkbenchModal();
        modal.open();
        await flushAsync(20);

        const dialog = modal.el.querySelector<HTMLElement>('.ytwb-dialog')!;
        const installBtn = modal.el.querySelector<HTMLButtonElement>('[data-action="install-cgm-env"]')!;
        const hud = modal.el.querySelector<HTMLElement>('[data-slot="hover-hud"]')!;

        // Clicking a browser entry with detected: false sets path input instead of loading
        const item = modal.el.querySelector<HTMLButtonElement>('.ytwb-browser-item')!;
        assert.equal(item.querySelector('.ytwb-badge'), null);
        item.click();
        assert.equal(modal.el.querySelector<HTMLInputElement>('[data-input="dataset-path"]')?.value, '/data/not_detected.h5');

        // Start install + load + execute, then close mid-flight
        installBtn.click();
        assert.equal(installBtn.disabled, true);
        modal.el.querySelector<HTMLButtonElement>('[data-action="load-dataset"]')!.click();
        modal.el.querySelector<HTMLButtonElement>('[data-action="execute-yt"]')!.click();
        assert.equal(hud.textContent, 'Executing in yt worker...');
        assert.equal(dialog.getAttribute('aria-busy'), 'true');

        modal.close();
        assert.equal(dialog.getAttribute('aria-busy'), 'false');
        assert.equal(installBtn.disabled, false);
        assert.equal(installBtn.textContent, 'Install Managed cgm Env');
        assert.notEqual(hud.textContent, 'Executing in yt worker...');

        // Reopen and start execute; stale aborted load settling must NOT clear aria-busy
        const prevLoadDef = loadDef;
        loadDef = deferred<Response>();
        execDef = deferred<Response>();
        installDef = deferred<Response>();

        modal.open();
        await flushAsync(15);
        modal.el.querySelector<HTMLButtonElement>('[data-action="execute-yt"]')!.click();
        assert.equal(dialog.getAttribute('aria-busy'), 'true');

        prevLoadDef.resolve(makeJsonResponse(makeYtDataset()));
        await flushAsync(15);
        assert.equal(dialog.getAttribute('aria-busy'), 'true', 'Aborted load must not clear active execute aria-busy');

        // Resolve execute with FRB and trigger img.onerror -> HUD must clear hover prompt
        execDef.resolve(
          makeJsonResponse({
            dataset_id: 'ds-1',
            mode: 'slice',
            field: ['gas', 'density'],
            registered_derived_fields: [],
            png_base64: 'AAAA',
            frb: {
              width: 2,
              height: 2,
              values: [[1, 2], [3, 4]],
              xmin: 0,
              xmax: 1,
              ymin: 0,
              ymax: 1,
              x_label: 'x',
              y_label: 'y',
              x_units: 'kpc',
              y_units: 'kpc',
              z_units: 'g/cm**3',
              vmin: 1,
              vmax: 4,
              log_scale: false,
            },
            profile_1d: null,
            volume_stats: null,
            python_script: 'import yt',
            notebook_json: { cells: [] },
          }),
        );
        await flushAsync(15);
        assert.equal(dialog.getAttribute('aria-busy'), 'false');
        createdImages.at(-1)?.onerror?.();
        assert.equal(hud.textContent, 'Failed to decode rendered plot image.');

        // Mousemove over failed canvas must not restore hover prompt
        modal.el.querySelector<HTMLCanvasElement>('[data-slot="plot-canvas"]')!.dispatchEvent(
          new window.MouseEvent('mousemove', { bubbles: true, clientX: 50, clientY: 50 }) as unknown as Event,
        );
        assert.equal(hud.textContent, 'Failed to decode rendered plot image.');

        // Array payload on /status is rejected cleanly
        statusArrayPayload = true;
        modal.el.querySelector<HTMLButtonElement>('[data-action="refresh-status"]')!.click();
        await flushAsync(15);
        assert.equal(modal.el.querySelector('[data-slot="status-pill"]')?.textContent, 'yt status probe failed');

        modal.destroy();
      } finally {
        globalThis.fetch = origFetch;
        (globalThis as Record<string, unknown>).Image = origImage;
        restoreCanvas();
      }
    });
  });
});
