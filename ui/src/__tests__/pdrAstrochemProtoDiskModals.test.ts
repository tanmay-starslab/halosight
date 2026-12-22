import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { PdrAstrochemModal } from '../components/PdrAstrochemModal';
import { ProtoDiskModal } from '../components/ProtoDiskModal';
import { store } from '../state/store';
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
    headers: new Headers({ 'Content-Type': 'application/json' }),
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response;
}

interface CanvasStats {
  texts: string[];
  moveToCalls: number;
  lineToCalls: number;
  arcCalls: number;
}

function makeStrictCanvasContext(stats?: CanvasStats) {
  const assertFinite = (name: string, ...vals: number[]) => {
    for (const v of vals) {
      assert.ok(Number.isFinite(v), `non-finite ${name}(${vals.join(', ')})`);
    }
  };
  return {
    fillStyle: '#000',
    strokeStyle: '#000',
    lineWidth: 1,
    font: '12px sans-serif',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    globalAlpha: 1,
    imageSmoothingEnabled: true,
    setTransform() {},
    clearRect() {},
    fillRect(x: number, y: number, w: number, h: number) {
      assertFinite('fillRect', x, y, w, h);
    },
    strokeRect(x: number, y: number, w: number, h: number) {
      assertFinite('strokeRect', x, y, w, h);
    },
    beginPath() {},
    closePath() {},
    moveTo(x: number, y: number) {
      assertFinite('moveTo', x, y);
      if (stats) stats.moveToCalls += 1;
    },
    lineTo(x: number, y: number) {
      assertFinite('lineTo', x, y);
      if (stats) stats.lineToCalls += 1;
    },
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number) {
      assertFinite('quadraticCurveTo', cpx, cpy, x, y);
    },
    arc(x: number, y: number, r: number) {
      assertFinite('arc', x, y, r);
      if (stats) stats.arcCalls += 1;
    },
    ellipse(x: number, y: number, rx: number, ry: number) {
      assertFinite('ellipse', x, y, rx, ry);
    },
    rect(x: number, y: number, w: number, h: number) {
      assertFinite('rect', x, y, w, h);
    },
    clip() {},
    fill() {},
    stroke() {},
    save() {},
    restore() {},
    translate(x: number, y: number) {
      assertFinite('translate', x, y);
    },
    rotate(a: number) {
      assertFinite('rotate', a);
    },
    setLineDash() {},
    fillText(text: string, x: number, y: number) {
      assertFinite('fillText', x, y);
      const s = String(text);
      assert.ok(!s.includes('NaN') && !s.includes('Infinity'), `bad canvas text: ${s}`);
      if (stats) stats.texts.push(s);
    },
    measureText(text: string) {
      return { width: String(text).length * 6 };
    },
    drawImage() {},
    createImageData(w: number, h: number) {
      return { data: new Uint8ClampedArray(Math.max(0, w * h * 4)), width: w, height: h };
    },
    putImageData() {},
  };
}

function makeAbortError(): Error {
  const err = new Error('The operation was aborted.');
  err.name = 'AbortError';
  return err;
}

function installCanvasMocks(
  win: { HTMLCanvasElement: { prototype: { getBoundingClientRect: unknown; getContext: unknown } } },
  stats?: CanvasStats,
) {
  const proto = win.HTMLCanvasElement.prototype;
  const origRect = proto.getBoundingClientRect;
  const origCtx = proto.getContext;
  proto.getBoundingClientRect = function () {
    return {
      x: 0,
      y: 0,
      top: 0,
      left: 0,
      right: 520,
      bottom: 340,
      width: 520,
      height: 340,
      toJSON: () => ({}),
    } as DOMRect;
  };
  proto.getContext = function () {
    return makeStrictCanvasContext(stats);
  };
  return () => {
    proto.getBoundingClientRect = origRect;
    proto.getContext = origCtx;
  };
}

function makePdrResult(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    preset_id: 'orion_bar_pdr',
    preset_name: 'Orion Bar PDR',
    regime_classification: 'FUV PDR',
    log10_nh_cm3: 4.7,
    log10_g0: 4.5,
    metallicity_zsun: 1.0,
    log10_zeta_cr_s_inv: -16.5,
    xray_flux_cgs: 0.0,
    delta_v_kms: 2.5,
    redshift: 0.0,
    t_cmb_k: 2.73,
    log10_g0_over_n: -0.2,
    av_h2_transition_mag: 0.12,
    av_co_transition_mag: 1.4,
    av_co_dark_width_mag: 1.28,
    co_dark_h2_fraction: 0.42,
    alpha_co: 4.3,
    x_co_1e20: 2.0,
    t_gas_surface_k: 950,
    t_gas_av10_k: 45,
    t_dust_surface_k: 62,
    t_mol_lvg_k: 55,
    n_h2_lvg_cm3: 2.5e4,
    co_j_peak: 6,
    cii_over_fir: 1.5e-3,
    log10_cii_over_fir: -2.82,
    oi63_over_cii158: 3.1,
    oi145_over_oi63: 0.09,
    ci609_over_co10: 1.8,
    hcn_over_co: 0.06,
    hcop_over_hcn: 1.15,
    co76_over_co10: 2.4,
    slabs: [
      {
        av_mag: 0.05,
        nh_col_cm2: 1e20,
        nh2_col_cm2: 1e18,
        nco_col_cm2: 1e13,
        x_hi: 0.9,
        f_h2: 0.1,
        f_cplus: 0.95,
        f_c0: 0.04,
        f_co: 0.01,
        f_o0: 0.9,
        f_h2o_oh: 0.02,
        x_e: 1e-4,
        is_co_dark: false,
        t_gas_k: 820,
        t_dust_k: 60,
        gamma_pe_cgs: 1e-20,
        gamma_cr_cgs: 1e-23,
        gamma_xray_cgs: 0,
        lambda_tot_cgs: 1e-20,
        cool_cii_cgs: 5e-21,
        cool_oi_cgs: 4e-21,
        cool_ci_cgs: 1e-22,
        cool_co_cgs: 1e-22,
      },
      {
        av_mag: 2.5,
        nh_col_cm2: 5e21,
        nh2_col_cm2: 2e21,
        nco_col_cm2: 2e17,
        x_hi: 0.05,
        f_h2: 0.95,
        f_cplus: 0.05,
        f_c0: 0.15,
        f_co: 0.8,
        f_o0: 0.6,
        f_h2o_oh: 0.1,
        x_e: 1e-7,
        is_co_dark: false,
        t_gas_k: 58,
        t_dust_k: 26,
        gamma_pe_cgs: 2e-22,
        gamma_cr_cgs: 1e-23,
        gamma_xray_cgs: 0,
        lambda_tot_cgs: 2.1e-22,
        cool_cii_cgs: 5e-23,
        cool_oi_cgs: 4e-23,
        cool_ci_cgs: 4e-23,
        cool_co_cgs: 8e-23,
      },
    ],
    co_sled: Array.from({ length: 10 }, (_, idx) => {
      const j = idx + 1;
      return {
        j_upper: j,
        label: `${j}-${j - 1}`,
        freq_ghz: 115.27 * j,
        e_upper_k: 5.5 * j * (j + 1) * 0.5,
        einstein_a_s_inv: 7e-8 * j * j * j,
        tau: 1.5 + idx * 0.2,
        beta_esc: 0.4,
        t_ex_k: Math.max(8, 60 - idx * 3),
        t_r_k: Math.max(3, 40 - idx * 2.5),
        intensity_w_m2_sr: 1e-8 * (1 + idx),
        flux_norm_to_10: j === 1 ? 1 : j * 0.8,
        flux_norm_to_peak: j === 6 ? 1.0 : Math.max(0.1, 1 - Math.abs(j - 6) * 0.15),
      };
    }),
    sled_templates: [
      {
        id: 'mw',
        label: 'MW GMC',
        j_peak: 3,
        norm_flux_to_peak: [0.4, 0.8, 1.0, 0.7, 0.4, 0.2, 0.1, 0.05, 0.02, 0.01],
        norm_flux_to_10: [1, 2, 2.5, 1.75, 1, 0.5, 0.25, 0.12, 0.05, 0.02],
      },
    ],
    obs_benchmarks: [
      {
        name: 'M82',
        category: 'Starburst',
        log10_g0_over_n: -0.5,
        log10_cii_over_fir: -2.9,
        oi63_over_cii158: 1.4,
        hcn_over_co: 0.08,
        hcop_over_hcn: 1.2,
        alpha_co: 1.1,
        reference: 'Contursi+13',
      },
    ],
    benchmark_scorecard: [
      {
        preset_id: 'orion_bar_pdr',
        name: 'Orion Bar PDR',
        regime: 'PDR',
        log10_nh_cm3: 4.7,
        log10_g0: 4.5,
        metallicity_zsun: 1.0,
        xray_flux_cgs: 0.0,
        av_h2_mag: 0.12,
        av_co_mag: 1.4,
        co_dark_h2_fraction: 0.42,
        alpha_co: 4.3,
        co_j_peak: 6,
        t_gas_av10_k: 45,
        log10_cii_over_fir: -2.82,
        hcn_over_co: 0.06,
      },
      {
        preset_id: 'm82_starburst',
        name: 'M82 Starburst',
        regime: 'Starburst',
        log10_nh_cm3: 4.0,
        log10_g0: 3.5,
        metallicity_zsun: 1.2,
        xray_flux_cgs: 0.5,
        av_h2_mag: 0.2,
        av_co_mag: 1.1,
        co_dark_h2_fraction: 0.25,
        alpha_co: 1.2,
        co_j_peak: 7,
        t_gas_av10_k: 80,
        log10_cii_over_fir: -3.0,
        hcn_over_co: 0.09,
      },
    ],
    elapsed_ms: 3.4,
    ...overrides,
  };
}

function makeProtoDiskResult(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const n = 4;
  return {
    preset_id: 'hd_163296',
    preset_name: 'HD 163296 (DSHARP)',
    survey: 'DSHARP / MAPS',
    band_id: 'band6',
    band_label: 'Band 6',
    co_line_label: '12CO (2-1)',
    freq_ghz: 230.5,
    wavelength_mm: 1.3,
    m_star_msun: 2.04,
    l_star_lsun: 17.0,
    distance_pc: 101.0,
    m_disk_msun: 0.14,
    r_c_au: 165,
    gamma_surf: 1.0,
    temp_q: 0.5,
    t_1au_k: 210,
    sigma_c_cgs: 12,
    alpha_visc: 1e-3,
    inclination_deg: 46.7,
    pa_deg: 133.0,
    beam_fwhm_arcsec: 0.042,
    beam_fwhm_au: 4.2,
    channel_vel_kms: 1.45,
    grid_size: n,
    fov_radius_au: 250,
    fov_radius_arcsec: 2.5,
    total_flux_mjy: 710,
    peak_intensity_mjy_beam: 18.2,
    peak_tb_k: 45,
    q_toomre_min: 3.2,
    q_toomre_min_r_au: 85,
    max_kink_dv_kms: 0.42,
    v_los_max_kms: 4.1,
    snowlines: [
      {
        species: 'Water',
        formula: 'H2O',
        t_cond_k: 150,
        radius_au: 3.1,
        radius_arcsec: 0.031,
        co_gas_inside: 0.47,
        co_gas_outside: 0.8,
        co_solid_outside: 0.35,
        role: 'Core accretion',
      },
      {
        species: 'Carbon Monoxide',
        formula: 'CO',
        t_cond_k: 20,
        radius_au: 68.0,
        radius_arcsec: 0.67,
        co_gas_inside: 0.85,
        co_gas_outside: 1.0,
        co_solid_outside: 0.55,
        role: 'Outer gas giant C/O',
      },
    ],
    planet_gaps: [
      {
        label: 'HD 163296 d',
        radius_au: 215,
        radius_arcsec: 2.13,
        mass_mjup: 2.0,
        azimuth_deg: 35,
        h_over_r: 0.09,
        kanagawa_k: 85,
        gap_depth_ratio: 0.22,
        gap_width_au: 28,
        outer_ring_au: 240,
        st_1mm_at_ring: 0.04,
        v_kep_kms: 2.8,
        thermal_mass_mjup: 0.6,
        pinte_kink_dv_kms: 0.42,
      },
    ],
    radial_profile: [
      {
        r_au: 1.0,
        sigma_g0_cgs: 800,
        sigma_g_cgs: 750,
        sigma_dust_cgs: 7.5,
        t_mid_k: 210,
        cs_kms: 0.9,
        v_kep_kms: 42,
        h_au: 0.03,
        h_over_r: 0.03,
        toomre_q: 25,
        eta_press: 0.002,
        co_gas: 0.47,
        co_solid: 0.35,
        f_c_gas: 0.5,
        f_o_gas: 0.8,
        st_0p1mm: 1e-4,
        st_1mm: 1e-3,
        st_1cm: 1e-2,
        vr_0p1mm_ms: -0.2,
        vr_1mm_ms: -2.0,
        vr_1cm_ms: -15.0,
        sigma_d_0p1mm: 2.0,
        sigma_d_1mm: 4.0,
        sigma_d_1cm: 1.5,
        tau_nu: 5.0,
        tb_k: 200,
        intensity_mjy_beam: 18.2,
      },
      {
        r_au: 100.0,
        sigma_g0_cgs: 12,
        sigma_g_cgs: 9,
        sigma_dust_cgs: 0.15,
        t_mid_k: 18,
        cs_kms: 0.25,
        v_kep_kms: 4.2,
        h_au: 8.0,
        h_over_r: 0.08,
        toomre_q: 3.4,
        eta_press: 0.004,
        co_gas: 0.95,
        co_solid: 0.55,
        f_c_gas: 0.2,
        f_o_gas: 0.2,
        st_0p1mm: 0.004,
        st_1mm: 0.04,
        st_1cm: 0.4,
        vr_0p1mm_ms: -0.8,
        vr_1mm_ms: 4.2,
        vr_1cm_ms: 12.0,
        sigma_d_0p1mm: 0.02,
        sigma_d_1mm: 0.09,
        sigma_d_1cm: 0.04,
        tau_nu: 0.4,
        tb_k: 12,
        intensity_mjy_beam: 4.5,
      },
    ],
    kink_azimuth_profile: [
      { azimuth_deg: -180, v_kep_los_kms: -2.1, v_total_los_kms: -2.1, dv_kink_kms: 0.0 },
      { azimuth_deg: 35, v_kep_los_kms: 1.5, v_total_los_kms: 1.92, dv_kink_kms: 0.42 },
      { azimuth_deg: 180, v_kep_los_kms: 2.1, v_total_los_kms: 2.1, dv_kink_kms: 0.0 },
    ],
    continuum_map_mjy_beam: Array.from({ length: n * n }, (_, i) => i + 1),
    co_moment1_kms: Array.from({ length: n * n }, (_, i) => (i - 7.5) * 0.4),
    co_kink_residual_kms: Array.from({ length: n * n }, (_, i) => (i % 3 === 0 ? 0.2 : -0.1)),
    co_channel_map: Array.from({ length: n * n }, (_, i) => i / (n * n)),
    elapsed_ms: 4.1,
    ...overrides,
  };
}

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

describe('PdrAstrochemModal hardening (lifecycle, bounds, XSS, NaN/Inf, ARIA)', () => {
  it('cleans up pending timers, aborts requests/exports, disconnects ResizeObserver, unsubscribes store, and detaches listeners on close/destroy', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      const origRo = globalThis.ResizeObserver;
      let roDisconnects = 0;
      class CountingRO {
        observe() {}
        unobserve() {}
        disconnect() {
          roDisconnects += 1;
        }
      }
      globalThis.ResizeObserver = CountingRO as unknown as typeof ResizeObserver;

      const signals: { url: string; signal?: AbortSignal }[] = [];
      let closeCalls = 0;
      const notifications: Array<[string, string | undefined]> = [];

      globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
        const url = String(input);
        signals.push({ url, signal: init?.signal ?? undefined });
        if (url.includes('/export')) {
          return deferred<Response>().promise;
        }
        return makeJsonResponse(url.includes('/benchmarks') ? { bibtex_refs: [] } : makePdrResult());
      }) as typeof fetch;

      try {
        const modal = new PdrAstrochemModal({
          onClose: () => {
            closeCalls += 1;
          },
          onNotify: (msg, sub) => {
            notifications.push([msg, sub]);
          },
        });
        document.body.appendChild(modal.el);

        modal.open();
        assert.equal(modal.isOpen(), true);
        assert.equal(modal.el.getAttribute('aria-hidden'), 'false');
        assert.ok(modal.el.classList.contains('open'));

        // Double open is a safe no-op
        const fetchCountBefore = signals.length;
        modal.open();
        assert.equal(signals.length, fetchCountBefore);

        await flushMicrotasks();

        // Start export and close before it completes
        (modal.el.querySelector('[data-action="export-csv"]') as HTMLButtonElement).click();
        await flushMicrotasks();
        const exportEntry = signals.find((s) => s.url.includes('/export'));
        assert.ok(exportEntry?.signal, 'export fetch must pass AbortSignal');
        assert.equal(exportEntry.signal.aborted, false);

        // Trigger debounced slider fetch then close immediately
        const nhSlider = modal.el.querySelector('input[data-param="logNh"]') as HTMLInputElement;
        nhSlider.value = '5.2';
        nhSlider.dispatchEvent(new Event('input'));

        modal.close({ silent: true });
        assert.equal(modal.isOpen(), false);
        assert.equal(modal.el.getAttribute('aria-hidden'), 'true');
        assert.equal(exportEntry.signal.aborted, true, 'close() must abort active export request');
        assert.equal(closeCalls, 1);
        assert.equal(roDisconnects, 1);
        assert.equal(notifications.length, 0, 'aborted export must not emit notification');

        // Repeat close is idempotent
        modal.close({ silent: true });
        assert.equal(closeCalls, 1);

        // Destroy detaches listeners and makes open() a safe no-op
        modal.destroy();
        modal.dispose();
        const callsAfterDestroy = signals.length;
        modal.open();
        assert.equal(modal.isOpen(), false);
        (modal.el.querySelector('[data-action="reset"]') as HTMLButtonElement).click();
        (modal.el.querySelector('[data-tab="sled"]') as HTMLButtonElement).click();
        assert.equal(signals.length, callsAfterDestroy, 'destroyed modal must not handle clicks or fetch');
        const prevTheme = store.get().theme;
        store.patch({ theme: prevTheme === 'light' ? 'dark' : 'light' });
        store.patch({ theme: prevTheme });
      } finally {
        globalThis.fetch = origFetch;
        globalThis.ResizeObserver = origRo;
      }
    });
  });

  it('guards backdrop drag-closes, supports Escape (ignoring IME composing), and maintains WAI-ARIA tablist/tabpanel wiring', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      globalThis.fetch = (async (input: unknown) => {
        const url = String(input);
        return makeJsonResponse(url.includes('/benchmarks') ? { bibtex_refs: [] } : makePdrResult());
      }) as typeof fetch;

      try {
        const modal = new PdrAstrochemModal();
        document.body.appendChild(modal.el);
        modal.open();
        await flushMicrotasks();

        const dialog = modal.el.querySelector('[role="dialog"]') as HTMLElement;
        assert.ok(dialog);
        assert.equal(dialog.getAttribute('aria-modal'), 'true');
        const labelId = dialog.getAttribute('aria-labelledby');
        assert.ok(labelId && document.getElementById(labelId), 'aria-labelledby must resolve to heading');

        const tabs = Array.from(modal.el.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
        assert.equal(tabs.length, 4);
        for (const tab of tabs) {
          const panelId = tab.getAttribute('aria-controls');
          assert.ok(panelId, 'tab must declare aria-controls');
          const panel = document.getElementById(panelId);
          assert.ok(panel && panel.getAttribute('role') === 'tabpanel', 'aria-controls must target role=tabpanel');
          assert.equal(panel.getAttribute('aria-labelledby'), tab.id);
        }

        // ArrowRight roving navigation
        tabs[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
        assert.equal(tabs[1].getAttribute('aria-selected'), 'true');
        assert.equal(tabs[1].getAttribute('tabindex'), '0');
        assert.equal(tabs[0].getAttribute('tabindex'), '-1');
        assert.equal(document.getElementById('pdr-panel-sled')?.getAttribute('aria-hidden'), 'false');
        assert.equal(document.getElementById('pdr-panel-depth')?.getAttribute('aria-hidden'), 'true');

        // Pointer drag starting inside card and released on backdrop must NOT close
        dialog.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
        modal.el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0 }));
        modal.el.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0 }));
        assert.equal(modal.isOpen(), true);

        // IME composing Escape must NOT close
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true, cancelable: true }));
        assert.equal(modal.isOpen(), true);

        // Normal Escape closes
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        assert.equal(modal.isOpen(), false);

        // Direct backdrop click closes when reopened
        modal.open();
        modal.el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
        modal.el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0 }));
        modal.el.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0 }));
        assert.equal(modal.isOpen(), false);

        modal.destroy();
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });

  it('clamps out-of-range/NaN/Inf slider inputs, rejects prototype preset keys, handles malformed responses, and renders safe truncated errors without XSS', async () => {
    await withDom(async ({ window, document }) => {
      const origFetch = globalThis.fetch;
      const payloads: Record<string, unknown>[] = [];
      let nextMode: 'ok' | 'malformed' | 'error' | 'xss' = 'ok';
      const restoreCanvas = installCanvasMocks(window);

      globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/benchmarks')) {
          return makeJsonResponse({
            bibtex_refs: [
              {
                key: `${OPEN_SCRIPT}k${CLOSE_SCRIPT}`,
                citation: `<img src=x onerror=alert(1)> Ref`,
                bibtex: '',
              },
            ],
          });
        }
        if (init?.body) {
          payloads.push(JSON.parse(String(init.body)));
        }
        if (nextMode === 'malformed') return makeJsonResponse({});
        if (nextMode === 'error') {
          throw new Error(`${OPEN_SCRIPT}boom${CLOSE_SCRIPT} ${'x'.repeat(240)}`);
        }
        if (nextMode === 'xss') {
          return makeJsonResponse(
            makePdrResult({
              regime_classification: `${OPEN_SCRIPT}alert(1)${CLOSE_SCRIPT}`,
              co_j_peak: NaN,
              alpha_co: Infinity,
              t_mol_lvg_k: NaN,
              co_dark_h2_fraction: undefined,
              t_gas_surface_k: Infinity,
              t_gas_av10_k: -Infinity,
              log10_cii_over_fir: NaN,
              oi63_over_cii158: NaN,
              hcn_over_co: NaN,
              hcop_over_hcn: NaN,
              n_h2_lvg_cm3: NaN,
              elapsed_ms: NaN,
              slabs: [{ av_mag: NaN, x_hi: NaN, f_h2: Infinity, t_gas_k: NaN, t_dust_k: NaN, gamma_pe_cgs: NaN }],
              co_sled: [{ j_upper: 1, t_ex_k: NaN, t_r_k: Infinity, tau: NaN, flux_norm_to_peak: NaN, flux_norm_to_10: NaN }],
              obs_benchmarks: [{ name: 'Bad', category: null, log10_g0_over_n: NaN, log10_cii_over_fir: Infinity, hcn_over_co: NaN, oi63_over_cii158: NaN }],
              benchmark_scorecard: [
                {
                  preset_id: 'toString',
                  name: `<img src=x onerror=alert(2)>`,
                  regime: `${OPEN_SCRIPT}r${CLOSE_SCRIPT}`,
                  log10_nh_cm3: NaN,
                  log10_g0: Infinity,
                  metallicity_zsun: NaN,
                  xray_flux_cgs: NaN,
                  av_h2_mag: NaN,
                  av_co_mag: NaN,
                  co_dark_h2_fraction: NaN,
                  alpha_co: NaN,
                  co_j_peak: -1,
                  t_gas_av10_k: NaN,
                  log10_cii_over_fir: NaN,
                  hcn_over_co: NaN,
                },
              ],
            }),
          );
        }
        return makeJsonResponse(makePdrResult());
      }) as typeof fetch;

      try {
        const modal = new PdrAstrochemModal();
        document.body.appendChild(modal.el);

        // Malformed empty object clears cold skeletons and sets safe status
        nextMode = 'malformed';
        modal.open();
        await flushMicrotasks();
        assert.equal(modal.el.querySelectorAll('[aria-busy="true"]').length, 0);
        const status = modal.el.querySelector('[data-slot="status"]') as HTMLElement;
        assert.match(status.textContent ?? '', /Malformed PDR analysis response/);

        // Long HTML error message is truncated and never injected as HTML
        nextMode = 'error';
        const resetBtn = modal.el.querySelector('[data-action="reset"]') as HTMLButtonElement;
        resetBtn.click();
        await flushMicrotasks();
        assert.ok((status.textContent ?? '').length <= 170);
        assert.equal(modal.el.querySelectorAll('script').length, 0);

        // Slider bounds clamping & NaN/Inf/empty rejection (bypass native range clamping to test JS guards directly)
        const nh = modal.el.querySelector('input[data-param="logNh"]') as HTMLInputElement;
        const setRawValue = (el: HTMLInputElement, raw: string) => {
          let cur = raw;
          Object.defineProperty(el, 'value', {
            configurable: true,
            get: () => cur,
            set: (v: string) => { cur = String(v); },
          });
        };
        setRawValue(nh, '999');
        nh.dispatchEvent(new Event('input'));
        assert.equal(nh.value, '7');

        setRawValue(nh, '-50');
        nh.dispatchEvent(new Event('input'));
        assert.equal(nh.value, '1');

        setRawValue(nh, 'Infinity');
        nh.dispatchEvent(new Event('input'));
        assert.equal(nh.value, '1', 'Infinity input must revert to last finite clamped value');

        setRawValue(nh, '');
        nh.dispatchEvent(new Event('input'));
        assert.equal(nh.value, '1', 'empty input must revert to last finite clamped value');

        setRawValue(nh, 'NaN');
        nh.dispatchEvent(new Event('input'));
        assert.equal(nh.value, '1', 'NaN input must revert to last finite clamped value');
        delete (nh as unknown as Record<string, unknown>).value;

        // Prototype-pollution preset key rejected
        const sel = modal.el.querySelector('[data-slot="preset-select"]') as HTMLSelectElement;
        sel.value = '__proto__';
        sel.dispatchEvent(new Event('change'));
        assert.equal(sel.value, 'orion_bar_pdr');

        // XSS + NaN/Infinity payload renders safely across all tabs without canvas NaN errors
        nextMode = 'xss';
        resetBtn.click();
        await flushMicrotasks();
        const latestPayload = payloads[payloads.length - 1];
        assert.equal(latestPayload.log10_nh_cm3, 4.7);

        for (const tab of ['depth', 'sled', 'diagnostics', 'benchmarks']) {
          (modal.el.querySelector(`[data-tab="${tab}"]`) as HTMLButtonElement).click();
          await new Promise((r) => setTimeout(r, 15));
        }

        const html = modal.el.innerHTML;
        assert.ok(!html.includes(OPEN_SCRIPT), 'raw script tag must not appear in DOM');
        assert.ok(!html.includes('<img src=x'), 'raw img tag must not appear in DOM');
        assert.equal(modal.el.querySelectorAll('tr[data-preset-id="toString"]').length, 0, 'prototype preset key must not become clickable row');
        const kpiText = modal.el.querySelector('[data-slot="kpi-strip"]')?.textContent ?? '';
        assert.ok(!kpiText.includes('NaN') && !kpiText.includes('Infinity'), `KPIs leaked NaN/Infinity: ${kpiText}`);

        modal.destroy();
      } finally {
        restoreCanvas();
        globalThis.fetch = origFetch;
      }
    });
  });

  it('aborts superseded analysis requests and degrades cleanly when benchmarks fail', async () => {
    await withDom(async ({ window, document }) => {
      const origFetch = globalThis.fetch;
      const req1 = deferred<Response>();
      const req2 = deferred<Response>();
      let analyzeCalls = 0;
      const analyzeSignals: AbortSignal[] = [];
      const restoreCanvas = installCanvasMocks(window);

      globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/benchmarks')) {
          return makeJsonResponse({}, false, 503);
        }
        analyzeCalls += 1;
        if (init?.signal) analyzeSignals.push(init.signal);
        return analyzeCalls === 1 ? req1.promise : req2.promise;
      }) as typeof fetch;

      try {
        const modal = new PdrAstrochemModal();
        document.body.appendChild(modal.el);
        modal.open();
        (modal.el.querySelector('[data-action="reset"]') as HTMLButtonElement).click();

        assert.equal(analyzeSignals.length, 2);
        assert.equal(analyzeSignals[0].aborted, true);

        req2.resolve(makeJsonResponse(makePdrResult({ co_j_peak: 7, elapsed_ms: 2.1 })));
        await flushMicrotasks();

        const status = modal.el.querySelector('[data-slot="status"]') as HTMLElement;
        assert.equal(status.textContent, 'J=7-6, 2.1 ms');
        assert.match(modal.el.querySelector('[data-slot="refs-card"]')?.textContent ?? '', /unavailable/i);

        // Stale rejection does not clobber newer status
        req1.reject(new Error('stale network drop'));
        await flushMicrotasks();
        assert.equal(status.textContent, 'J=7-6, 2.1 ms');

        // Also test clean AbortError silence
        const req3 = deferred<Response>();
        globalThis.fetch = (async () => req3.promise) as typeof fetch;
        (modal.el.querySelector('[data-action="reset"]') as HTMLButtonElement).click();
        modal.close({ silent: true });
        req3.reject(makeAbortError());
        await flushMicrotasks();
        assert.equal(status.textContent, 'Solving LVG + PDR...');

        modal.destroy();
      } finally {
        restoreCanvas();
        globalThis.fetch = origFetch;
      }
    });
  });
});

describe('ProtoDiskModal hardening (lifecycle, bounds, XSS, NaN/Inf, ARIA)', () => {
  it('cleans up timers, aborts compute/export requests, disconnects ResizeObserver, and detaches listeners on close/destroy', async () => {
    await withDom(async ({ window, document }) => {
      const origFetch = globalThis.fetch;
      const origRo = globalThis.ResizeObserver;
      let roDisconnects = 0;
      class CountingRO {
        observe() {}
        unobserve() {}
        disconnect() {
          roDisconnects += 1;
        }
      }
      globalThis.ResizeObserver = CountingRO as unknown as typeof ResizeObserver;

      const exportDeferred = deferred<Response>();
      const seenExports: AbortSignal[] = [];
      let closeCalls = 0;
      const notifications: Array<[string, string | undefined]> = [];
      const restoreCanvas = installCanvasMocks(window);

      globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/export')) {
          if (init?.signal) seenExports.push(init.signal);
          return exportDeferred.promise;
        }
        if (url.includes('/benchmarks')) {
          return makeJsonResponse({ presets: [], benchmarks: [] });
        }
        return makeJsonResponse(makeProtoDiskResult());
      }) as typeof fetch;

      try {
        const modal = new ProtoDiskModal({
          onClose: () => {
            closeCalls += 1;
          },
          onNotify: (msg, sub) => {
            notifications.push([msg, sub]);
          },
        });
        document.body.appendChild(modal.el);
        modal.open('kinematics');
        assert.equal(modal.isOpen(), true);
        assert.equal(modal.el.getAttribute('aria-hidden'), 'false');
        await flushMicrotasks();

        (modal.el.querySelector('[data-action="export-latex"]') as HTMLButtonElement).click();
        await flushMicrotasks();
        assert.equal(seenExports.length, 1);
        assert.equal(seenExports[0].aborted, false);

        modal.close({ silent: true });
        assert.equal(seenExports[0].aborted, true, 'close() must abort active export');
        assert.equal(closeCalls, 1);
        assert.equal(roDisconnects, 1);
        assert.equal(notifications.length, 0);

        modal.destroy();
        modal.dispose();
        modal.open();
        assert.equal(modal.isOpen(), false);
        (modal.el.querySelector('[data-tab="drift"]') as HTMLButtonElement).click();
        assert.equal(seenExports.length, 1, 'destroyed modal must ignore clicks');
      } finally {
        restoreCanvas();
        globalThis.fetch = origFetch;
        globalThis.ResizeObserver = origRo;
      }
    });
  });

  it('guards Escape (ignoring IME composing), drag-safe backdrop close, and WAI-ARIA tablist/tabpanel associations', async () => {
    await withDom(async ({ window, document }) => {
      const origFetch = globalThis.fetch;
      const restoreCanvas = installCanvasMocks(window);
      globalThis.fetch = (async (input: unknown) => {
        const url = String(input);
        if (url.includes('/benchmarks')) return makeJsonResponse({ presets: [], benchmarks: [] });
        return makeJsonResponse(makeProtoDiskResult());
      }) as typeof fetch;

      try {
        const modal = new ProtoDiskModal();
        document.body.appendChild(modal.el);
        modal.open();
        await flushMicrotasks();

        const dialog = modal.el.querySelector('[role="dialog"]') as HTMLElement;
        assert.ok(dialog);
        const labelId = dialog.getAttribute('aria-labelledby');
        assert.ok(labelId && document.getElementById(labelId));

        const tabs = Array.from(modal.el.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
        assert.equal(tabs.length, 4);
        for (const tab of tabs) {
          const panelId = tab.getAttribute('aria-controls');
          assert.ok(panelId);
          const panel = document.getElementById(panelId);
          assert.ok(panel && panel.getAttribute('role') === 'tabpanel');
          assert.equal(panel.getAttribute('aria-labelledby'), tab.id);
        }

        tabs[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true }));
        assert.equal(tabs[3].getAttribute('aria-selected'), 'true');
        assert.equal(document.getElementById('pdisk-panel-drift')?.getAttribute('aria-hidden'), 'false');
        assert.equal(document.getElementById('pdisk-panel-continuum')?.getAttribute('aria-hidden'), 'true');

        // Drag from inside dialog to backdrop must NOT close
        dialog.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
        modal.el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0 }));
        modal.el.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0 }));
        assert.equal(modal.isOpen(), true);

        // IME Escape ignored
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true, cancelable: true }));
        assert.equal(modal.isOpen(), true);

        // Escape closes
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        assert.equal(modal.isOpen(), false);

        modal.destroy();
      } finally {
        restoreCanvas();
        globalThis.fetch = origFetch;
      }
    });
  });

  it('clamps slider bounds, ignores NaN/empty inputs, degrades gracefully when benchmarks fail, rejects malformed synthesize responses, and escapes XSS/non-finite payloads', async () => {
    await withDom(async ({ window, document }) => {
      const origFetch = globalThis.fetch;
      const stats: CanvasStats = { texts: [], moveToCalls: 0, lineToCalls: 0, arcCalls: 0 };
      const restoreCanvas = installCanvasMocks(window, stats);
      let mode: 'partial-fail' | 'malformed' | 'xss-nan' = 'partial-fail';
      const sentPayloads: Record<string, unknown>[] = [];

      globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/benchmarks')) {
          if (mode === 'partial-fail') {
            return makeJsonResponse({}, false, 502);
          }
          return makeJsonResponse({
            presets: [],
            benchmarks: [
              {
                disk_name: `${OPEN_SCRIPT}bad${CLOSE_SCRIPT}`,
                preset_id: 'constructor',
                survey: '<img src=x onerror=alert(3)>',
                m_star_msun: NaN,
                l_star_lsun: Infinity,
                distance_pc: NaN,
                inclination_deg: NaN,
                primary_gap_au: NaN,
                inferred_mp_mjup: NaN,
                r_co_snowline_au: NaN,
                f_1p3mm_mjy: NaN,
                citation: `${OPEN_SCRIPT}cite${CLOSE_SCRIPT}`,
              },
              {
                disk_name: 'HL Tau',
                preset_id: 'hl_tau',
                survey: 'ALMA',
                m_star_msun: 1.7,
                l_star_lsun: 6.6,
                distance_pc: 147,
                inclination_deg: 46.7,
                primary_gap_au: 13.2,
                inferred_mp_mjup: 0.35,
                r_co_snowline_au: 30,
                f_1p3mm_mjy: 700,
                citation: 'ALMA+15',
              },
            ],
          });
        }
        if (init?.body) sentPayloads.push(JSON.parse(String(init.body)));
        if (mode === 'malformed') return makeJsonResponse(null);
        if (mode === 'xss-nan') {
          return makeJsonResponse(
            makeProtoDiskResult({
              preset_name: `${OPEN_SCRIPT}p${CLOSE_SCRIPT} (test)`,
              co_line_label: `12CO <img src=x onerror=alert(1)>`,
              grid_size: 99999,
              fov_radius_au: 0,
              q_toomre_min: NaN,
              q_toomre_min_r_au: Infinity,
              t_1au_k: NaN,
              max_kink_dv_kms: NaN,
              v_los_max_kms: NaN,
              total_flux_mjy: Infinity,
              peak_intensity_mjy_beam: NaN,
              peak_tb_k: NaN,
              beam_fwhm_arcsec: NaN,
              beam_fwhm_au: NaN,
              wavelength_mm: NaN,
              channel_vel_kms: NaN,
              elapsed_ms: NaN,
              snowlines: [{ species: `${OPEN_SCRIPT}s${CLOSE_SCRIPT}`, formula: `H2O${OPEN_SCRIPT}`, t_cond_k: NaN, radius_au: NaN, radius_arcsec: NaN, co_gas_inside: NaN, co_gas_outside: NaN, co_solid_outside: NaN, role: '<img src=x>' }],
              planet_gaps: [{ label: `${OPEN_SCRIPT}g${CLOSE_SCRIPT}`, radius_au: NaN, radius_arcsec: NaN, mass_mjup: NaN, azimuth_deg: NaN, h_over_r: NaN, kanagawa_k: NaN, gap_depth_ratio: NaN, gap_width_au: NaN, outer_ring_au: NaN, st_1mm_at_ring: NaN, pinte_kink_dv_kms: NaN }],
              radial_profile: [{ r_au: 10, sigma_g0_cgs: NaN, sigma_g_cgs: Infinity, sigma_dust_cgs: NaN, t_mid_k: NaN, co_gas: NaN, co_solid: NaN, toomre_q: NaN, h_over_r: NaN, st_0p1mm: NaN, st_1mm: NaN, st_1cm: NaN, vr_0p1mm_ms: NaN, vr_1mm_ms: NaN, vr_1cm_ms: NaN, intensity_mjy_beam: NaN }],
              kink_azimuth_profile: [{ azimuth_deg: NaN, v_kep_los_kms: NaN, v_total_los_kms: Infinity, dv_kink_kms: NaN }],
              continuum_map_mjy_beam: [NaN, Infinity],
            }),
          );
        }
        return makeJsonResponse(makeProtoDiskResult());
      }) as typeof fetch;

      try {
        const modal = new ProtoDiskModal();
        document.body.appendChild(modal.el);

        // Partial benchmark failure keeps synthesized data visible and clears benchmark skeleton
        mode = 'partial-fail';
        modal.open();
        await flushMicrotasks();
        assert.match(modal.el.querySelector('[data-slot="status"]')?.textContent ?? '', /HD 163296, 4\.1 ms/);
        assert.match(modal.el.querySelector('[data-slot="bench-table-body"]')?.textContent ?? '', /Benchmarks unavailable/);
        assert.equal(modal.el.querySelectorAll('[aria-busy="true"]').length, 0);

        // Slider bounds clamping and NaN/Inf/empty revert (bypass native range clamping to test JS guards directly)
        const mStar = modal.el.querySelector('[data-slider="mstar"]') as HTMLInputElement;
        const setRawValue = (el: HTMLInputElement, raw: string) => {
          let cur = raw;
          Object.defineProperty(el, 'value', {
            configurable: true,
            get: () => cur,
            set: (v: string) => { cur = String(v); },
          });
        };
        setRawValue(mStar, '99');
        mStar.dispatchEvent(new Event('input'));
        assert.equal(mStar.value, '3');

        setRawValue(mStar, '-5');
        mStar.dispatchEvent(new Event('input'));
        assert.equal(mStar.value, '0.2');

        setRawValue(mStar, 'Infinity');
        mStar.dispatchEvent(new Event('input'));
        assert.equal(mStar.value, '0.2');

        setRawValue(mStar, '');
        mStar.dispatchEvent(new Event('input'));
        assert.equal(mStar.value, '0.2');

        setRawValue(mStar, 'NaN');
        mStar.dispatchEvent(new Event('input'));
        assert.equal(mStar.value, '0.2');
        delete (mStar as unknown as Record<string, unknown>).value;

        // Invalid band and preset rejected
        const bandSel = modal.el.querySelector('[data-slot="band-select"]') as HTMLSelectElement;
        bandSel.value = 'band99';
        bandSel.dispatchEvent(new Event('change'));
        assert.equal(bandSel.value, 'band6');

        const presetSel = modal.el.querySelector('[data-slot="preset-select"]') as HTMLSelectElement;
        presetSel.value = 'toString';
        presetSel.dispatchEvent(new Event('change'));
        assert.equal(presetSel.value, 'hd_163296');

        // XSS + NaN + oversized grid_size across all 4 tabs
        mode = 'xss-nan';
        presetSel.value = 'hl_tau';
        presetSel.dispatchEvent(new Event('change'));
        await new Promise((r) => setTimeout(r, 90));

        const html = modal.el.innerHTML;
        assert.ok(!html.includes(OPEN_SCRIPT), 'raw script tag must not appear in ProtoDiskModal DOM');
        assert.ok(!html.includes('<img src=x'), 'raw img tag must not appear in ProtoDiskModal DOM');
        assert.equal(modal.el.querySelectorAll('tr[data-load-preset="constructor"]').length, 0);
        const kpiText = modal.el.querySelector('[data-slot="kpi-strip"]')?.textContent ?? '';
        assert.ok(!kpiText.includes('NaN') && !kpiText.includes('Infinity'), `KPIs leaked NaN/Infinity: ${kpiText}`);

        // Valid preset row activates via Enter key
        const hlRow = modal.el.querySelector('tr[data-load-preset="hl_tau"]') as HTMLElement;
        assert.ok(hlRow);
        hlRow.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
        await new Promise((r) => setTimeout(r, 90));
        assert.equal(sentPayloads[sentPayloads.length - 1].preset, 'hl_tau');

        for (const tab of ['continuum', 'kinematics', 'snowlines', 'drift']) {
          (modal.el.querySelector(`[data-tab="${tab}"]`) as HTMLButtonElement).click();
          await new Promise((r) => setTimeout(r, 15));
        }

        // Malformed synthesize payload sets safe error text
        mode = 'malformed';
        presetSel.value = 'as_209';
        presetSel.dispatchEvent(new Event('change'));
        await new Promise((r) => setTimeout(r, 90));
        assert.match(modal.el.querySelector('[data-slot="status"]')?.textContent ?? '', /Malformed protoplanetary disk response/);

        modal.destroy();
      } finally {
        restoreCanvas();
        globalThis.fetch = origFetch;
      }
    });
  });

  it('rejects malformed export responses cleanly with truncated error notification', async () => {
    await withDom(async ({ window, document }) => {
      const origFetch = globalThis.fetch;
      const restoreCanvas = installCanvasMocks(window);
      const notes: Array<[string, string | undefined]> = [];

      globalThis.fetch = (async (input: unknown) => {
        const url = String(input);
        if (url.includes('/export')) return makeJsonResponse({ filename: '', content: 123 });
        if (url.includes('/benchmarks')) return makeJsonResponse({ presets: [], benchmarks: [] });
        return makeJsonResponse(makeProtoDiskResult());
      }) as typeof fetch;

      try {
        const modal = new ProtoDiskModal({
          onNotify: (msg, sub) => notes.push([msg, sub]),
        });
        document.body.appendChild(modal.el);
        modal.open();
        await flushMicrotasks();

        (modal.el.querySelector('[data-action="export-bibtex"]') as HTMLButtonElement).click();
        await flushMicrotasks();

        assert.equal(notes.length, 1);
        assert.equal(notes[0][0], 'Export failed');
        assert.match(notes[0][1] ?? '', /Malformed export response/);
        modal.destroy();
      } finally {
        restoreCanvas();
        globalThis.fetch = origFetch;
      }
    });
  });
});
