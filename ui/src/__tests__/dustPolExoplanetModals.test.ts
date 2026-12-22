import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { DustPolarizationModal } from '../components/DustPolarizationModal';
import { ExoplanetSpecModal } from '../components/ExoplanetSpecModal';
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

function makeJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

async function flush(ms = 20): Promise<void> {
  await new Promise((r) => setTimeout(r, ms));
}

function makeDustSynth(overrides: Record<string, unknown> = {}) {
  const n = 8;
  const total = n * n;
  return {
    preset_id: 'orion_a_alma',
    preset_label: 'Orion A',
    band_id: 'alma_band7',
    band_label: 'ALMA Band 7 (870 um)',
    freq_ghz: 345,
    wavelength_um: 870,
    beam_arcsec: 0.8,
    axis: 'z',
    axis_label: 'XY',
    source_note: 'Calibrated MHD preset',
    used_true_bfield: true,
    map_size: n,
    box_size_pc: 1.8,
    pixel_pc: 1.8 / n,
    p0_intrinsic: 0.15,
    alpha_rat: 0.52,
    t_dust_k: 22.0,
    sigma_v_kms: 1.15,
    alfven_mach: 0.82,
    inclination_deg: 72,
    stokes_i_mjy_sr: Array.from({ length: total }, (_, i) => 10 + i),
    stokes_q_mjy_sr: Array.from({ length: total }, (_, i) => (i % 2 === 0 ? 1.1 : -1.1)),
    stokes_u_mjy_sr: Array.from({ length: total }, () => 0.4),
    pol_frac: Array.from({ length: total }, () => 0.08),
    chi_deg: Array.from({ length: total }, () => 15),
    theta_b_deg: Array.from({ length: total }, () => 105),
    log10_nh_cm2: Array.from({ length: total }, (_, i) => 20.8 + (i / total) * 2.0),
    b_los_ug: Array.from({ length: total }, (_, i) => (i % 5) - 2),
    b_true_3d_ug: Array.from({ length: total }, () => 120),
    b_true_pos_ug: Array.from({ length: total }, () => 105),
    mean_nh_cm3: Array.from({ length: total }, () => 1000),
    lic_drapery: Array.from({ length: total }, () => 0.5),
    i_max_mjy_sr: 74,
    i_min_pos_mjy_sr: 10,
    q_abs_max_mjy_sr: 1.1,
    u_abs_max_mjy_sr: 0.4,
    pol_frac_median_pct: 8.0,
    pol_frac_max_pct: 12.0,
    log10_nh_min: 20.8,
    log10_nh_max: 22.8,
    b_los_abs_max_ug: 2.0,
    b_true_median_ug: 120,
    elapsed_ms: 4.0,
    ...overrides,
  };
}

function makeDustHro(overrides: Record<string, unknown> = {}) {
  return {
    preset_id: 'orion_a_alma',
    preset_label: 'Orion A',
    band_id: 'alma_band7',
    band_label: 'ALMA Band 7',
    hro_bins: [
      {
        log10_nh_center: 21.0,
        log10_nh_lo: 20.8,
        log10_nh_hi: 21.2,
        xi: 0.4,
        xi_err: 0.08,
        frac_parallel: 0.6,
        frac_perpendicular: 0.2,
        pixel_count: 16,
        pol_frac_median_pct: 10.2,
        pol_frac_p16_pct: 8.1,
        pol_frac_p84_pct: 12.4,
        rat_model_pct: 11.0,
      },
      {
        log10_nh_center: 22.4,
        log10_nh_lo: 22.2,
        log10_nh_hi: 22.6,
        xi: -0.35,
        xi_err: 0.09,
        frac_parallel: 0.2,
        frac_perpendicular: 0.6,
        pixel_count: 16,
        pol_frac_median_pct: 4.1,
        pol_frac_p16_pct: 3.0,
        pol_frac_p84_pct: 5.5,
        rat_model_pct: 4.4,
      },
    ],
    angle_hist: [
      { phi_center_deg: 5, low_nh_pdf: 0.2, high_nh_pdf: 0.05 },
      { phi_center_deg: 85, low_nh_pdf: 0.05, high_nh_pdf: 0.22 },
    ],
    xi_global: 0.05,
    xi_low_nh: 0.4,
    xi_high_nh: -0.35,
    transition_log10_nh: 21.7,
    fitted_alpha_rat: 0.52,
    global_delta_phi_deg: 16.5,
    global_log10_nh_cm3: 3.1,
    global_b_dcf_ug: 165,
    global_b_st21_ug: 132,
    global_b_true_pos_ug: 118,
    global_b_true_3d_ug: 128,
    global_dcf_ratio: 1.29,
    global_st21_ratio: 1.03,
    global_alfven_mach: 0.82,
    global_mass_to_flux_crit: 1.4,
    dcf_shells: [
      {
        label: 'Diffuse Envelope',
        log10_nh_cm3: 2.1,
        log10_nh_col_cm2: 21.1,
        pixel_count: 20,
        delta_phi_deg: 19.0,
        sigma_v_kms: 0.98,
        b_dcf_ug: 45,
        b_st21_ug: 38,
        b_true_pos_ug: 34,
        b_true_3d_ug: 39,
        dcf_to_true_ratio: 1.15,
        st21_to_true_ratio: 0.97,
        alfven_mach_est: 0.78,
        mass_to_flux_crit: 0.62,
      },
    ],
    zeeman_points: [
      {
        log10_nh_cm3: 2.5,
        b_los_abs_ug: 8.2,
        b_los_signed_ug: -8.2,
        b_true_3d_ug: 42.0,
        crutcher_bmax_ug: 10.0,
        regime: 'HI',
      },
    ],
    elapsed_ms: 2.0,
    ...overrides,
  };
}

function makeDustBenchmarks(overrides: Record<string, unknown> = {}) {
  return {
    presets: [],
    crutcher_envelope: [
      { log10_nh_cm3: 1.0, b_max_ug: 10, b_median_ug: 5, b_crit_flux_ug: 1.2 },
      { log10_nh_cm3: 4.0, b_max_ug: 52, b_median_ug: 26, b_crit_flux_ug: 41 },
    ],
    zeeman_observations: [
      {
        name: 'TMC-1',
        tracer: 'OH',
        log10_nh_cm3: 3.2,
        b_los_ug: 20,
        b_los_err_ug: 5,
        upper_limit: false,
        citation: 'Crutcher+12',
      },
    ],
    polarimetric_benchmarks: [
      {
        object: 'Orion A',
        observatory: 'ALMA',
        band: 'Band 7',
        log10_nh_cm2: 22.1,
        pol_frac_pct: 5.5,
        b_pos_ug: 180,
        xi_hro: -0.32,
        citation: 'Pattle+17',
      },
    ],
    ...overrides,
  };
}

function makeExoResult(overrides: Record<string, unknown> = {}) {
  return {
    preset_id: 'wasp39b',
    preset_name: 'WASP-39b (ERS)',
    planet_class: 'Warm Saturn',
    program: 'ERS',
    instrument_id: 'nirspec_prism',
    instrument_label: 'NIRSpec PRISM',
    instrument_min_um: 0.6,
    instrument_max_um: 5.3,
    r_p_rjup: 1.27,
    r_p_rearth: 14.2,
    m_p_mjup: 0.28,
    m_p_mearth: 89,
    r_star_rsun: 0.93,
    t_star_k: 5400,
    t_eq_k: 1116,
    t_int_k: 100,
    gamma_guillot: 0.35,
    has_thermal_inversion: false,
    background_gas_id: 'h2_he',
    background_gas_label: 'H2/He',
    surface_gravity_ms2: 4.3,
    mean_mol_weight_amu: 2.3,
    scale_height_km: 930,
    scale_height_signal_ppm: 180,
    baseline_transit_ppm: 21000,
    transit_amplitude_ppm: 640,
    mean_eclipse_ppm: 210,
    peak_eclipse_ppm: 480,
    mean_brightness_temp_k: 1020,
    p_cloud_bar: 0.15,
    haze_factor: 2.0,
    n_transits: 1,
    chi2_reduced: 1.04,
    tp_profile: [
      { pressure_bar: 1e-6, temperature_k: 820, altitude_km: 5000, radius_rjup: 1.34, scale_height_km: 900, tau_ir: 1e-5 },
      { pressure_bar: 1.0, temperature_k: 1200, altitude_km: 0, radius_rjup: 1.27, scale_height_km: 960, tau_ir: 1.0 },
    ],
    spectrum: [
      { wavelength_um: 0.8, transit_depth_ppm: 21100, continuum_depth_ppm: 21000, eclipse_depth_ppm: 10, brightness_temp_k: 950, photosphere_p_bar: 0.2, r_eff_rjup: 1.27 },
      { wavelength_um: 2.7, transit_depth_ppm: 21400, continuum_depth_ppm: 21020, eclipse_depth_ppm: 140, brightness_temp_k: 1010, photosphere_p_bar: 0.08, r_eff_rjup: 1.28 },
      { wavelength_um: 4.3, transit_depth_ppm: 21650, continuum_depth_ppm: 21030, eclipse_depth_ppm: 380, brightness_temp_k: 1080, photosphere_p_bar: 0.02, r_eff_rjup: 1.29 },
    ],
    species_breakdown: [
      {
        species_id: 'co2',
        label: 'Carbon Dioxide',
        formula_unicode: 'CO₂',
        log10_vmr: -3.85,
        flagship_band_um: 4.3,
        peak_feature_ppm: 420,
        detection_sigma: 26.2,
        detection_sigma_1tr: 26.2,
        transits_for_5sigma: 0.04,
        role_note: 'Metallicity tracer',
        isolated_depth_ppm: [21000, 21050, 21450],
        excess_ppm: [0, 30, 420],
      },
      {
        species_id: 'h2o',
        label: 'Water',
        formula_unicode: 'H₂O',
        log10_vmr: -2.3,
        flagship_band_um: 2.7,
        peak_feature_ppm: 350,
        detection_sigma: 14.5,
        detection_sigma_1tr: 14.5,
        transits_for_5sigma: 0.12,
        role_note: 'C/O constraint',
        isolated_depth_ppm: [21080, 21370, 21040],
        excess_ppm: [80, 350, 10],
      },
    ],
    jwst_mock_points: [
      {
        wavelength_um: 1.4,
        half_width_um: 0.1,
        model_depth_ppm: 21150,
        observed_depth_ppm: 21170,
        error_ppm: 45,
        residual_ppm: 20,
        residual_sigma: 0.44,
        model_eclipse_ppm: 40,
        observed_eclipse_ppm: 45,
        eclipse_error_ppm: 12,
      },
      {
        wavelength_um: 4.3,
        half_width_um: 0.1,
        model_depth_ppm: 21650,
        observed_depth_ppm: 21610,
        error_ppm: 60,
        residual_ppm: -40,
        residual_sigma: -0.67,
        model_eclipse_ppm: 380,
        observed_eclipse_ppm: 390,
        eclipse_error_ppm: 25,
      },
    ],
    transit_sn_curves: [
      { n_transits: 1, sigma_h2o: 14.5, sigma_co2: 26.2, sigma_ch4: 1.0, sigma_so2: 4.2, sigma_o3: 0.1, sigma_co: 5.0, sigma_nh3: 0.5 },
      { n_transits: 50, sigma_h2o: 102.5, sigma_co2: 185.0, sigma_ch4: 7.0, sigma_so2: 29.7, sigma_o3: 0.7, sigma_co: 35.3, sigma_nh3: 3.5 },
    ],
    elapsed_ms: 3.4,
    ...overrides,
  };
}

function makeExoBenchmarks(overrides: Record<string, unknown> = {}) {
  return {
    presets: [{ id: 'wasp39b', name: 'WASP-39b' }],
    benchmarks: [
      {
        planet_name: 'K2-18b',
        preset_id: 'k2_18b',
        instrument: 'NIRSpec PRISM',
        r_p_label: '2.61 R_Earth',
        t_eq_k: 255,
        scale_height_km: 190.5,
        key_detections: 'CH4 and CO2',
        flagship_sigma: '5',
        citation: 'Madhusudhan+23',
      },
    ],
    ...overrides,
  };
}

describe('DustPolarizationModal hardening (offline DOM tests)', () => {
  it('marks dirty on aborted analyze fetch, keeps analyze when benchmarks fail, and aborts exports on close', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      let analyzeCalls = 0;
      let deferredAnalyze: Deferred<Response> | null = null;
      let deferredExport: Deferred<Response> | null = null;
      const notices: string[] = [];

      globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/api/dust-pol/analyze')) {
          analyzeCalls += 1;
          if (analyzeCalls === 2 && deferredAnalyze) {
            init?.signal?.addEventListener('abort', () => {
              deferredAnalyze?.reject(new DOMException('Aborted', 'AbortError'));
            });
            return deferredAnalyze.promise;
          }
          return Promise.resolve(makeJsonResponse({ synth: makeDustSynth(), hro_dcf: makeDustHro() }));
        }
        if (url.includes('/api/dust-pol/benchmarks')) {
          return Promise.resolve(new Response('fail', { status: 503 }));
        }
        if (url.includes('/api/dust-pol/export')) {
          deferredExport = deferred<Response>();
          init?.signal?.addEventListener('abort', () => {
            deferredExport?.reject(new DOMException('Aborted', 'AbortError'));
          });
          return deferredExport.promise;
        }
        return Promise.resolve(new Response('{}', { status: 404 }));
      }) as typeof fetch;

      try {
        const modal = new DustPolarizationModal({
          onNotify: (msg) => {
            notices.push(msg);
          },
        });
        document.body.appendChild(modal.el);

        // Initial open: analyze succeeds even when benchmarks returns 503
        modal.open();
        await flush();
        assert.equal(analyzeCalls, 1);
        assert.ok(modal.el.querySelector('[data-slot="kpi-strip"]')?.textContent?.includes('8.00%'));
        assert.ok(
          modal.el.querySelector('[data-slot="bench-table-body"]')?.textContent?.includes('unavailable'),
          'failed benchmarks should replace skeleton with fallback copy',
        );

        // Trigger a second in-flight analyze via preset change, then close before it resolves
        deferredAnalyze = deferred<Response>();
        const presetSel = modal.el.querySelector<HTMLSelectElement>('[data-slot="preset-select"]')!;
        presetSel.value = 'planck_353_cloud';
        presetSel.dispatchEvent(new Event('change', { bubbles: true }));
        await flush(130);
        assert.equal(analyzeCalls, 2);

        // Start export and abort both via close()
        const exportBtn = modal.el.querySelector<HTMLButtonElement>('[data-action="export-csv"]')!;
        exportBtn.click();
        modal.close({ silent: true });
        await flush();
        assert.equal(notices.length, 0, 'aborted export must not emit notification');

        // Reopen must trigger a fresh analyze because previous in-flight request was aborted
        modal.open();
        await flush();
        assert.ok(analyzeCalls >= 3, `expected reopen after abort to refetch, got ${analyzeCalls}`);

        // Text-node click on modal element must not throw
        const textNode = document.createTextNode('noop');
        modal.el.appendChild(textNode);
        textNode.dispatchEvent(new Event('click', { bubbles: true }));

        modal.destroy();
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });

  it('clamps out-of-bounds sliders, rejects unknown enum values, guards zero-size hover, and handles NaN/Inf/XSS safely', async () => {
    await withDom(async ({ window, document }) => {
      const origFetch = globalThis.fetch;
      const payloads: Array<Record<string, unknown>> = [];

      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/api/dust-pol/analyze')) {
          if (typeof init?.body === 'string') {
            payloads.push(JSON.parse(init.body) as Record<string, unknown>);
          }
          const synth = makeDustSynth({
            band_label: '<img src=x>ALMA (870 um)',
            source_note: '<b>raw</b> note',
            pol_frac_median_pct: Number.NaN,
            pol_frac_max_pct: Number.POSITIVE_INFINITY,
            b_los_abs_max_ug: Number.NaN,
            q_abs_max_mjy_sr: Number.POSITIVE_INFINITY,
            u_abs_max_mjy_sr: Number.NaN,
            box_size_pc: Number.NaN,
            elapsed_ms: Number.NaN,
            stokes_i_mjy_sr: Array.from({ length: 64 }, () => Number.NaN),
            pol_frac: Array.from({ length: 64 }, () => Number.NaN),
            theta_b_deg: Array.from({ length: 64 }, () => Number.POSITIVE_INFINITY),
            log10_nh_cm2: Array.from({ length: 64 }, () => Number.NaN),
            b_los_ug: Array.from({ length: 64 }, () => Number.NaN),
          });
          const hro = makeDustHro({
            fitted_alpha_rat: Number.NaN,
            transition_log10_nh: Number.NaN,
            xi_low_nh: Number.NaN,
            xi_high_nh: Number.POSITIVE_INFINITY,
            global_b_dcf_ug: Number.NaN,
            global_b_st21_ug: Number.POSITIVE_INFINITY,
            global_b_true_3d_ug: Number.NaN,
            global_dcf_ratio: Number.NaN,
            global_st21_ratio: Number.NaN,
            global_delta_phi_deg: Number.NaN,
            global_alfven_mach: Number.NaN,
            global_mass_to_flux_crit: Number.NaN,
            elapsed_ms: Number.NaN,
            dcf_shells: [
              {
                label: '<img src=x>Shell',
                log10_nh_cm3: Number.NaN,
                log10_nh_col_cm2: Number.NaN,
                pixel_count: 10,
                delta_phi_deg: Number.POSITIVE_INFINITY,
                sigma_v_kms: Number.NaN,
                b_dcf_ug: Number.NaN,
                b_st21_ug: Number.NaN,
                b_true_pos_ug: Number.NaN,
                b_true_3d_ug: Number.NaN,
                dcf_to_true_ratio: Number.NaN,
                st21_to_true_ratio: Number.NaN,
                alfven_mach_est: Number.NaN,
                mass_to_flux_crit: Number.NaN,
              },
            ],
            angle_hist: [{ phi_center_deg: Number.NaN, low_nh_pdf: Number.NaN, high_nh_pdf: Number.POSITIVE_INFINITY }],
          });
          return makeJsonResponse({ synth, hro_dcf: hro });
        }
        if (url.includes('/api/dust-pol/benchmarks')) {
          return makeJsonResponse(
            makeDustBenchmarks({
              polarimetric_benchmarks: [
                {
                  object: '<img src=x>Obj',
                  observatory: '<b>Obs</b>',
                  band: 'B7',
                  log10_nh_cm2: Number.NaN,
                  pol_frac_pct: Number.POSITIVE_INFINITY,
                  b_pos_ug: Number.NaN,
                  xi_hro: Number.NaN,
                  citation: '<b>Ref</b>',
                },
              ],
            }),
          );
        }
        return new Response('{}', { status: 404 });
      }) as typeof fetch;

      try {
        const modal = new DustPolarizationModal();
        document.body.appendChild(modal.el);
        modal.open();
        await flush();

        // Zero injected HTML elements from untrusted server strings
        assert.equal(modal.el.querySelectorAll('img').length, 0);
        const noteText = modal.el.querySelector('[data-slot="source-note"]')?.textContent ?? '';
        assert.equal(noteText, '<b>raw</b> note');

        // Zero raw NaN / Infinity leaks in rendered KPI/table/hover text
        const combinedText = [
          modal.el.querySelector('[data-slot="status"]')?.textContent ?? '',
          modal.el.querySelector('[data-slot="kpi-strip"]')?.textContent ?? '',
          modal.el.querySelector('[data-slot="dcf-table-body"]')?.textContent ?? '',
          modal.el.querySelector('[data-slot="bench-table-body"]')?.textContent ?? '',
          modal.el.querySelector('[data-slot="hover-readout"]')?.textContent ?? '',
        ].join(' ');
        assert.equal(combinedText.includes('NaN'), false, `leaked NaN: ${combinedText}`);
        assert.equal(combinedText.includes('Infinity'), false, `leaked Infinity: ${combinedText}`);

        // Zero-sized main canvas hover must not throw or leak NaN
        const mainCanvas = modal.el.querySelector<HTMLCanvasElement>('[data-canvas="main-map"]')!;
        Object.defineProperty(mainCanvas, 'getBoundingClientRect', {
          value: () => ({ width: 0, height: 0, top: 0, left: 0, right: 0, bottom: 0 }),
        });
        mainCanvas.dispatchEvent(new window.MouseEvent('mousemove', { clientX: 50, clientY: 50, bubbles: true }) as unknown as Event);

        // Exercise all 4 tabs with poisoned data
        for (const tab of modal.el.querySelectorAll<HTMLButtonElement>('[data-tab]')) {
          tab.click();
          await flush(5);
        }

        // Reject invalid select values & clamp out-of-bounds sliders
        const presetSel = modal.el.querySelector<HTMLSelectElement>('[data-slot="preset-select"]')!;
        const bandSel = modal.el.querySelector<HTMLSelectElement>('[data-slot="band-select"]')!;
        const axisSel = modal.el.querySelector<HTMLSelectElement>('[data-slot="axis-select"]')!;
        presetSel.value = 'constructor';
        presetSel.dispatchEvent(new Event('change', { bubbles: true }));
        bandSel.value = 'invalid_band';
        bandSel.dispatchEvent(new Event('change', { bubbles: true }));
        axisSel.value = 'w';
        axisSel.dispatchEvent(new Event('change', { bubbles: true }));

        const p0Inp = modal.el.querySelector<HTMLInputElement>('#dustpol-p0')!;
        p0Inp.value = '99';
        p0Inp.dispatchEvent(new Event('input', { bubbles: true }));
        const tdInp = modal.el.querySelector<HTMLInputElement>('#dustpol-td')!;
        tdInp.value = '-50';
        tdInp.dispatchEvent(new Event('input', { bubbles: true }));
        await flush(140);

        const lastPayload = payloads[payloads.length - 1];
        assert.equal(lastPayload.preset, 'orion_a_alma');
        assert.equal(lastPayload.band, 'alma_band7');
        assert.equal(lastPayload.axis, 'z');
        assert.equal(lastPayload.p0_intrinsic, 0.25);
        assert.equal(lastPayload.t_dust_k, 10);

        modal.destroy();
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });

  it('clears cold skeletons when /analyze returns malformed JSON', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/api/dust-pol/analyze')) {
          return makeJsonResponse({ bad: true });
        }
        return makeJsonResponse(makeDustBenchmarks());
      }) as typeof fetch;

      try {
        const modal = new DustPolarizationModal();
        document.body.appendChild(modal.el);
        modal.open();
        await flush();

        assert.equal(modal.el.querySelectorAll('[aria-busy="true"]').length, 0);
        assert.match(modal.el.querySelector('[data-slot="status"]')?.textContent ?? '', /^Error:/);
        modal.destroy();
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });

  it('rejects fractional map_size and non-object array elements in /analyze and /benchmarks payloads', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      const origCreateElement = document.createElement.bind(document);
      const imageDataSizes: Array<[number, number]> = [];
      (document as unknown as { createElement: (tag: string) => HTMLElement }).createElement = (tag: string) => {
        const el = origCreateElement(tag);
        if (tag === 'canvas') {
          const canvas = el as HTMLCanvasElement;
          const origGetCtx = canvas.getContext.bind(canvas);
          (canvas as unknown as { getContext: (type: string) => unknown }).getContext = (type: string) => {
            const ctx = origGetCtx(type as '2d') as Record<string, unknown> | null;
            if (ctx && typeof ctx.createImageData === 'function') {
              const origCreateImageData = ctx.createImageData as (w: number, h: number) => ImageData;
              ctx.createImageData = (w: number, h: number) => {
                imageDataSizes.push([w, h]);
                return origCreateImageData(w, h);
              };
            }
            return ctx;
          };
        }
        return el;
      };

      let mode: 'fractional_map' | 'null_hro' | 'null_bench' = 'fractional_map';
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/api/dust-pol/analyze')) {
          if (mode === 'fractional_map') {
            return makeJsonResponse({
              synth: makeDustSynth({ map_size: 0.5 }),
              hro_dcf: makeDustHro(),
            });
          }
          if (mode === 'null_hro') {
            return makeJsonResponse({
              synth: makeDustSynth(),
              hro_dcf: makeDustHro({ hro_bins: [null] }),
            });
          }
          return makeJsonResponse({
            synth: makeDustSynth(),
            hro_dcf: makeDustHro(),
          });
        }
        if (url.includes('/api/dust-pol/benchmarks')) {
          if (mode === 'null_bench') {
            return makeJsonResponse(makeDustBenchmarks({ polarimetric_benchmarks: [null] }));
          }
          return makeJsonResponse(makeDustBenchmarks());
        }
        return new Response('{}', { status: 404 });
      }) as typeof fetch;

      try {
        // 1) Fractional map_size in (0, 1) must be rejected before status or createImageData(0, 0)
        const m1 = new DustPolarizationModal();
        document.body.appendChild(m1.el);
        m1.open();
        await flush();
        assert.match(m1.el.querySelector('[data-slot="status"]')?.textContent ?? '', /^Error:/);
        assert.equal(m1.el.querySelectorAll('[aria-busy="true"]').length, 0);
        assert.deepEqual(imageDataSizes, []);
        m1.destroy();

        // 2) Null element inside hro_bins must be rejected cleanly
        mode = 'null_hro';
        const m2 = new DustPolarizationModal();
        document.body.appendChild(m2.el);
        m2.open();
        await flush();
        assert.match(m2.el.querySelector('[data-slot="status"]')?.textContent ?? '', /^Error:/);
        m2.destroy();

        // 3) Null element inside benchmarks must fail gracefully without throwing
        mode = 'null_bench';
        const m3 = new DustPolarizationModal();
        document.body.appendChild(m3.el);
        m3.open();
        await flush();
        assert.match(
          m3.el.querySelector('[data-slot="bench-table-body"]')?.textContent ?? '',
          /benchmarks unavailable/i,
        );
        m3.destroy();
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });
});

describe('ExoplanetSpecModal hardening (offline DOM tests)', () => {
  it('supports Escape close, ARIA tabpanel/hidden sync, species aria-pressed, benchmark keyboard activation, and dispose() guard', async () => {
    await withDom(async ({ window, document }) => {
      const origFetch = globalThis.fetch;
      let analyzeCalls = 0;
      let exportCalls = 0;
      const notices: string[] = [];
      let deferredAnalyze: Deferred<Response> | null = null;
      const payloads: Array<Record<string, unknown>> = [];

      globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/api/exoplanet/analyze')) {
          analyzeCalls += 1;
          if (typeof init?.body === 'string') {
            payloads.push(JSON.parse(init.body) as Record<string, unknown>);
          }
          if (analyzeCalls === 2 && deferredAnalyze) {
            init?.signal?.addEventListener('abort', () => {
              deferredAnalyze?.reject(new DOMException('Aborted', 'AbortError'));
            });
            return deferredAnalyze.promise;
          }
          return Promise.resolve(makeJsonResponse(makeExoResult()));
        }
        if (url.includes('/api/exoplanet/benchmarks')) {
          return Promise.resolve(makeJsonResponse(makeExoBenchmarks()));
        }
        if (url.includes('/api/exoplanet/export')) {
          exportCalls += 1;
          const d = deferred<Response>();
          init?.signal?.addEventListener('abort', () => {
            d.reject(new DOMException('Aborted', 'AbortError'));
          });
          return d.promise;
        }
        return Promise.resolve(new Response('{}', { status: 404 }));
      }) as typeof fetch;

      try {
        let closeCount = 0;
        const modal = new ExoplanetSpecModal({
          onNotify: (msg) => notices.push(msg),
          onClose: () => {
            closeCount += 1;
          },
        });
        document.body.appendChild(modal.el);

        // Verify ARIA tablist <-> tabpanel linkage
        const tabs = Array.from(modal.el.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
        assert.equal(tabs.length, 4);
        for (const tab of tabs) {
          const id = tab.getAttribute('id');
          const controls = tab.getAttribute('aria-controls');
          assert.ok(id && controls);
          const panel = modal.el.querySelector<HTMLElement>(`#${controls}`);
          assert.ok(panel);
          assert.equal(panel.getAttribute('role'), 'tabpanel');
          assert.equal(panel.getAttribute('aria-labelledby'), id);
        }

        modal.open();
        await flush();
        assert.equal(modal.isOpen(), true);
        assert.equal(analyzeCalls, 1);

        // Switch tabs -> hidden toggles properly
        tabs[1].click();
        assert.equal(modal.el.querySelector('#exospec-panel-transmission')?.hasAttribute('hidden'), true);
        assert.equal(modal.el.querySelector('#exospec-panel-opacity')?.hasAttribute('hidden'), false);

        // Toggle species chip -> aria-pressed updates
        const co2Chip = modal.el.querySelector<HTMLButtonElement>('[data-species-chip="co2"]')!;
        assert.equal(co2Chip.getAttribute('aria-pressed'), 'true');
        co2Chip.click();
        const co2ChipAfter = modal.el.querySelector<HTMLButtonElement>('[data-species-chip="co2"]')!;
        assert.equal(co2ChipAfter.getAttribute('aria-pressed'), 'false');

        // Keyboard activate benchmark row with Enter
        tabs[3].click();
        deferredAnalyze = deferred<Response>();
        const benchRow = modal.el.querySelector<HTMLElement>('[data-load-preset="k2_18b"]')!;
        benchRow.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }) as unknown as Event);
        await flush(90);
        assert.equal(analyzeCalls, 2);

        // Start export and press Escape to close & abort both requests
        modal.el.querySelector<HTMLButtonElement>('[data-action="export-csv"]')?.click();
        assert.equal(exportCalls, 1);
        document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }) as unknown as Event);
        assert.equal(modal.isOpen(), false);
        assert.equal(closeCount, 1);
        await flush();
        assert.equal(notices.length, 0, 'aborted export must not notify');

        // Reopen triggers fresh analyze because previous request was aborted
        modal.open();
        await flush();
        assert.ok(analyzeCalls >= 3);

        // dispose() removes element and blocks future open() calls
        const beforeDisposeCalls = analyzeCalls;
        modal.dispose();
        assert.equal(modal.el.isConnected, false);
        modal.open();
        await flush();
        assert.equal(modal.isOpen(), false);
        assert.equal(analyzeCalls, beforeDisposeCalls);
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });

  it('clamps slider bounds, ignores unknown selects, tolerates empty/NaN/Inf arrays, and escapes untrusted HTML', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      const payloads: Array<Record<string, unknown>> = [];

      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/api/exoplanet/analyze')) {
          if (typeof init?.body === 'string') {
            payloads.push(JSON.parse(init.body) as Record<string, unknown>);
          }
          return makeJsonResponse(
            makeExoResult({
              preset_name: '<img src=x>WASP-39b (ERS)',
              r_p_rjup: Number.NaN,
              r_p_rearth: Number.POSITIVE_INFINITY,
              scale_height_km: Number.NaN,
              mean_mol_weight_amu: Number.NaN,
              surface_gravity_ms2: Number.NaN,
              baseline_transit_ppm: Number.NaN,
              scale_height_signal_ppm: Number.NaN,
              transit_amplitude_ppm: Number.NaN,
              p_cloud_bar: Number.NaN,
              haze_factor: Number.NaN,
              peak_eclipse_ppm: Number.NaN,
              mean_eclipse_ppm: Number.NaN,
              mean_brightness_temp_k: Number.NaN,
              chi2_reduced: Number.NaN,
              gamma_guillot: Number.NaN,
              elapsed_ms: Number.NaN,
              tp_profile: [],
              spectrum: [],
              transit_sn_curves: [],
              jwst_mock_points: [],
              species_breakdown: [
                {
                  species_id: 'co2',
                  label: 'CO2',
                  formula_unicode: 'CO₂',
                  log10_vmr: Number.NaN,
                  flagship_band_um: Number.NaN,
                  peak_feature_ppm: Number.POSITIVE_INFINITY,
                  detection_sigma: Number.NaN,
                  detection_sigma_1tr: Number.NaN,
                  transits_for_5sigma: Number.NaN,
                  role_note: '<img src=x>note',
                  isolated_depth_ppm: [],
                  excess_ppm: [],
                },
              ],
            }),
          );
        }
        if (url.includes('/api/exoplanet/benchmarks')) {
          return makeJsonResponse(
            makeExoBenchmarks({
              benchmarks: [
                {
                  planet_name: '<img src=x>Planet',
                  preset_id: 'wasp39b',
                  instrument: '<b>Inst</b>',
                  r_p_label: '1.2 R_Jup',
                  t_eq_k: Number.NaN,
                  scale_height_km: Number.NaN,
                  key_detections: '<img src=x>H2O',
                  flagship_sigma: '5',
                  citation: '<b>Ref</b>',
                },
              ],
            }),
          );
        }
        return new Response('{}', { status: 404 });
      }) as typeof fetch;

      try {
        const modal = new ExoplanetSpecModal();
        document.body.appendChild(modal.el);
        modal.open();
        await flush();

        // Zero injected HTML tags from untrusted server strings
        assert.equal(modal.el.querySelectorAll('img').length, 0);

        // No raw NaN / Infinity in rendered text
        const text = [
          modal.el.querySelector('[data-slot="status"]')?.textContent ?? '',
          modal.el.querySelector('[data-slot="kpi-strip"]')?.textContent ?? '',
          modal.el.querySelector('[data-slot="species-table-body"]')?.textContent ?? '',
          modal.el.querySelector('[data-slot="bench-table-body"]')?.textContent ?? '',
          modal.el.querySelector('[data-slot="species-chip-bar"]')?.textContent ?? '',
        ].join(' ');
        assert.equal(text.includes('NaN'), false, `leaked NaN: ${text}`);
        assert.equal(text.includes('Infinity'), false, `leaked Infinity: ${text}`);

        // Render every tab with empty spectrum/tp/sn arrays without throwing
        for (const tab of modal.el.querySelectorAll<HTMLButtonElement>('[data-tab]')) {
          tab.click();
          await flush(5);
        }

        // Invalid select values ignored & slider inputs clamped
        const instSel = modal.el.querySelector<HTMLSelectElement>('[data-slot="inst-select"]')!;
        const bgSel = modal.el.querySelector<HTMLSelectElement>('[data-slot="bg-select"]')!;
        instSel.value = 'bogus_inst';
        instSel.dispatchEvent(new Event('change', { bubbles: true }));
        bgSel.value = 'bogus_gas';
        bgSel.dispatchEvent(new Event('change', { bubbles: true }));

        const teqInp = modal.el.querySelector<HTMLInputElement>('[data-slider="teq"]')!;
        teqInp.value = '99999';
        teqInp.dispatchEvent(new Event('input', { bubbles: true }));
        const ntrInp = modal.el.querySelector<HTMLInputElement>('[data-slider="ntr"]')!;
        ntrInp.value = '-10';
        ntrInp.dispatchEvent(new Event('input', { bubbles: true }));
        await flush(100);

        const last = payloads[payloads.length - 1];
        assert.equal(last.instrument, 'nirspec_prism');
        assert.equal(last.background_gas, 'h2_he');
        assert.equal(last.t_eq_k, 2800);
        assert.equal(last.n_transits, 1);

        modal.dispose();
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });

  it('clears cold skeletons when /analyze returns malformed JSON', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/api/exoplanet/analyze')) {
          return makeJsonResponse({ invalid: true });
        }
        return makeJsonResponse(makeExoBenchmarks());
      }) as typeof fetch;

      try {
        const modal = new ExoplanetSpecModal();
        document.body.appendChild(modal.el);
        modal.open();
        await flush();

        assert.equal(modal.el.querySelectorAll('[aria-busy="true"]').length, 0);
        assert.match(modal.el.querySelector('[data-slot="status"]')?.textContent ?? '', /^Error:/);
        modal.dispose();
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });

  it('destroy() marks destroyed so open() stays closed, guards inverted bandpass & non-finite n_transits on canvas, and rejects null array elements', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      let analyzeCalls = 0;
      let mode: 'edge_canvas' | 'null_species' | 'null_bench' = 'edge_canvas';

      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/api/exoplanet/analyze')) {
          analyzeCalls += 1;
          if (mode === 'null_species') {
            return makeJsonResponse(makeExoResult({ species_breakdown: [null] }));
          }
          return makeJsonResponse(
            makeExoResult({
              instrument_min_um: 6.0,
              instrument_max_um: Number.NaN,
              n_transits: null,
            }),
          );
        }
        if (url.includes('/api/exoplanet/benchmarks')) {
          if (mode === 'null_bench') {
            return makeJsonResponse(makeExoBenchmarks({ benchmarks: [null] }));
          }
          return makeJsonResponse(makeExoBenchmarks());
        }
        return new Response('{}', { status: 404 });
      }) as typeof fetch;

      try {
        // Spy on canvas text & rect drawing to ensure no inverted/NaN geometry or "null transits" leaks
        const modal = new ExoplanetSpecModal();
        document.body.appendChild(modal.el);

        const drawnTexts: string[] = [];
        const badRectCoords: Array<[number, number, number, number]> = [];
        for (const canvas of modal.el.querySelectorAll<HTMLCanvasElement>('canvas')) {
          const origGetCtx = canvas.getContext.bind(canvas);
          const wrappedCtxCache = new WeakMap<object, Record<string, unknown>>();
          (canvas as unknown as { getContext: (type: string) => unknown }).getContext = (type: string) => {
            const ctx = origGetCtx(type as '2d') as Record<string, unknown> | null;
            if (!ctx) return ctx;
            if (!wrappedCtxCache.has(ctx)) {
              const origFillText = ctx.fillText as (text: string, x: number, y: number) => void;
              const origFillRect = ctx.fillRect as (x: number, y: number, w: number, h: number) => void;
              ctx.fillText = (text: string, x: number, y: number) => {
                drawnTexts.push(String(text));
                return origFillText(text, x, y);
              };
              ctx.fillRect = (x: number, y: number, w: number, h: number) => {
                if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(w) || !Number.isFinite(h) || w < 0 || h < 0) {
                  badRectCoords.push([x, y, w, h]);
                }
                return origFillRect(x, y, w, h);
              };
              wrappedCtxCache.set(ctx, ctx);
            }
            return ctx;
          };
        }

        modal.open();
        await flush();

        // Toggle zoomToBandpass so both unzoomed bandpass shading and zoomed bandpass bounds run
        const zoomChk = modal.el.querySelector<HTMLInputElement>('[data-toggle="zoom-inst"]')!;
        zoomChk.checked = true;
        zoomChk.dispatchEvent(new Event('change', { bubbles: true }));
        await flush(5);

        // Also render T(P) tab (uses bandpass bounds for photosphere median)
        modal.el.querySelector<HTMLButtonElement>('[data-tab="tp-eclipse"]')?.click();
        await flush(5);

        assert.deepEqual(badRectCoords, []);
        assert.equal(
          drawnTexts.some((t) => /null transit|NaN transit/i.test(t)),
          false,
          `unexpected canvas text: ${drawnTexts.join(' | ')}`,
        );
        assert.equal(
          drawnTexts.some((t) => t.includes('Per-Molecule Detection Significance (— transits)')),
          true,
          `expected guarded transit count in canvas text: ${drawnTexts.join(' | ')}`,
        );

        // destroy() must set destroyed=true so subsequent open() does not reopen or fetch
        const callsBeforeDestroy = analyzeCalls;
        modal.destroy();
        assert.equal(modal.el.isConnected, false);
        modal.open();
        await flush();
        assert.equal(modal.isOpen(), false);
        assert.equal(analyzeCalls, callsBeforeDestroy);

        // Reject null element inside species_breakdown
        mode = 'null_species';
        const m2 = new ExoplanetSpecModal();
        document.body.appendChild(m2.el);
        m2.open();
        await flush();
        assert.match(m2.el.querySelector('[data-slot="status"]')?.textContent ?? '', /^Error:/);
        m2.destroy();

        // Reject null element inside benchmarks
        mode = 'null_bench';
        const m3 = new ExoplanetSpecModal();
        document.body.appendChild(m3.el);
        m3.open();
        await flush();
        assert.match(
          m3.el.querySelector('[data-slot="bench-table-body"]')?.textContent ?? '',
          /benchmarks unavailable/i,
        );
        m3.destroy();
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });
});
