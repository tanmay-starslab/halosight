import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { MultiMessengerModal } from '../components/MultiMessengerModal';
import { NeutronStarModal } from '../components/NeutronStarModal';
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

function makeMockCanvasContext(stats?: { texts: string[]; lineToCalls: number }) {
  return {
    setTransform() {},
    clearRect() {},
    fillRect() {},
    strokeRect() {},
    beginPath() {},
    moveTo(x: number, y: number) {
      assert.ok(Number.isFinite(x) && Number.isFinite(y), `non-finite moveTo(${x}, ${y})`);
    },
    lineTo(x: number, y: number) {
      assert.ok(Number.isFinite(x) && Number.isFinite(y), `non-finite lineTo(${x}, ${y})`);
      if (stats) stats.lineToCalls += 1;
    },
    closePath() {},
    arc(x: number, y: number, r: number) {
      assert.ok(
        Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(r),
        `non-finite arc(${x}, ${y}, ${r})`,
      );
    },
    rect() {},
    clip() {},
    fill() {},
    stroke() {},
    save() {},
    restore() {},
    translate() {},
    rotate() {},
    setLineDash() {},
    createLinearGradient() {
      return { addColorStop() {} };
    },
    fillText(text: string) {
      if (stats) stats.texts.push(String(text));
    },
    measureText(text: string) {
      return { width: String(text).length * 6 };
    },
    drawImage() {},
    createImageData(w: number, h: number) {
      return { data: new Uint8ClampedArray(w * h * 4), width: w, height: h };
    },
    putImageData() {},
  };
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

function makeTextResponse(text: string, status: number): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers({ 'Content-Type': 'text/plain' }),
    json: async () => {
      throw new SyntaxError('not json');
    },
    text: async () => text,
  } as unknown as Response;
}

function makeMmBundle(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    snapshot_name: 'demo_icm',
    source: 'demo-icm',
    num_cells: 1000,
    size: 4,
    view: 'face',
    half_extent_kpc: 400,
    pixel_scale_kpc: 200,
    redshift: 0.05,
    rvir_kpc: 800,
    r500_kpc: 500,
    has_bfield: true,
    lx_soft_erg_s: 2.5e44,
    lx_hard_erg_s: 1.1e44,
    y500_kpc2: 1.2e-4,
    t_sl_global_kev: 4.5,
    maps: ['xray_soft', 'compton_y', 'frb_dm', 'faraday_rm'].map((kind) => ({
      kind,
      label: kind,
      unit: 'unit',
      diverging: kind === 'faraday_rm',
      width: 4,
      height: 4,
      min: 0,
      max: 10,
      p5: 1,
      p99: 9,
      values: Array.from({ length: 16 }, (_, i) => i),
    })),
    elapsed_ms: 2.4,
    ...overrides,
  };
}

function makeMmSpectrum(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    snapshot_name: 'demo_icm',
    source: 'demo-icm',
    energy_kev: [6.6, 6.65, 6.7, 6.75, 6.8],
    flux: [1e39, 3e39, 8e39, 2e39, 1e39],
    intrinsic_flux: [1e39, 4e39, 1e40, 2e39, 1e39],
    continuum: [1e39, 1e39, 1e39, 1e39, 1e39],
    instrument: 'xrism_resolve',
    instrument_label: 'XRISM Resolve',
    fwhm_ev: 5.0,
    line_complex: 'FeXXV',
    line_label: 'Fe XXV (6.7 keV)',
    rest_energy_kev: 6.7,
    redshift: 0.05,
    line_markers: [{ label: 'w', energy_kev: 6.7, obs_energy_kev: 6.7, rel_strength: 1.0 }],
    recovered_v_bulk_kms: 120.5,
    recovered_sigma_turb_kms: 195.2,
    true_v_bulk_kms: 118.0,
    true_sigma_turb_kms: 190.0,
    t_sl_kev: 4.3,
    t_mw_kev: 4.6,
    lx_soft_erg_s: 2.5e44,
    lx_hard_erg_s: 1.1e44,
    beam_dm_pc_cm3: 320.0,
    beam_rm_rad_m2: -18.5,
    beam_compton_y: 8.1e-5,
    beam_ksz_dt_uk: -12.4,
    x_kpc: 0,
    y_kpc: 0,
    aperture_kpc: 28,
    requested_aperture_kpc: 28,
    aperture_expansion_factor: 1.0,
    beam_cells: 16,
    elapsed_ms: 3.1,
    ...overrides,
  };
}

function makeNsBenchmarks(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    eos_presets: [
      {
        id: 'sly4',
        name: 'SLy4',
        family: 'Skyrme',
        tagline: 'Fiducial',
        log10_p1: 34.38,
        gamma1: 3.005,
        gamma2: 2.988,
        gamma3: 2.851,
        reference: 'Douchin+01',
      },
    ],
    nicer_gw_constraints: [
      {
        id: 'nicer_j0030',
        name: 'J0030',
        mission: 'NICER',
        mass_msun: 1.34,
        mass_err_lo: 0.16,
        mass_err_hi: 0.15,
        radius_km: 12.71,
        radius_err_lo: 1.19,
        radius_err_hi: 1.14,
        lambda_14_median: null,
        lambda_14_err_lo: null,
        lambda_14_err_hi: null,
        contour_68_r: [11.5, 13.8, 12.7, 11.5],
        contour_68_m: [1.2, 1.2, 1.5, 1.2],
        contour_95_r: [10.8, 14.4, 12.7, 10.8],
        contour_95_m: [1.0, 1.0, 1.7, 1.0],
        reference: 'Riley+19',
      },
    ],
    heavy_pulsar_mass_bound_msun: 2.01,
    gw170817_lambda14_upper: 580,
    buchdahl_compactness_limit: 0.444,
    causal_r_over_gm_limit: 2.94,
    b_qed_gauss: 4.414e13,
    pulsars: [
      {
        id: 'crab',
        name: 'PSR B0531+21',
        common_name: 'Crab Pulsar',
        class_name: 'Young Pulsar',
        period_s: 0.0334,
        pdot: 4.2e-13,
        dm_pc_cm3: 56.77,
        distance_kpc: 2.0,
        b_surface_g: 3.8e12,
        tau_c_yr: 1260,
        edot_erg_s: 4.6e38,
        mass_msun: 1.4,
        notes: 'Crab nebula pulsar',
      },
      {
        id: 'ap4_bad',
        name: 'PSR BAD',
        common_name: 'Zeroed Pulsar',
        class_name: 'Canonical Pulsar',
        period_s: 0,
        pdot: 0,
        dm_pc_cm3: Number.NaN,
        distance_kpc: Number.POSITIVE_INFINITY,
        b_surface_g: Number.NaN,
        tau_c_yr: -5,
        edot_erg_s: 0,
        mass_msun: null,
        notes: 'Malformed numeric row',
      },
    ],
    ...overrides,
  };
}

function makeNsResult(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const star = {
    rho_c_g_cm3: 9.8e14,
    log10_rho_c: 14.99,
    p_c_dyne_cm2: 1.4e35,
    mass_msun: 1.4,
    radius_km: 11.7,
    compactness: 0.177,
    y_surface: 0.42,
    love_k2: 0.08,
    lambda_tidal: 310,
    central_cs2: 0.58,
    surface_redshift_z: 0.24,
  };
  return {
    eos_preset_id: 'sly4',
    eos_preset_name: 'SLy4',
    eos_family: 'Skyrme',
    stiffness_scale: 1.0,
    target_mass_requested_msun: 1.4,
    target_mass_actual_msun: 1.4,
    m_tov_msun: 2.05,
    r_at_m_tov_km: 10.0,
    rho_c_at_m_tov_g_cm3: 2.8e15,
    r_14_km: 11.7,
    lambda_14: 310,
    k2_14: 0.08,
    lambda_tilde_bns14: 310,
    lambda_tilde_gw170817: 330,
    max_compactness: 0.30,
    buchdahl_limit: 0.444,
    max_cs2_at_tov: 0.94,
    target_star: star,
    mr_sequence: [
      { ...star, mass_msun: 1.0, radius_km: 11.9, lambda_tidal: 1200 },
      star,
      { ...star, mass_msun: 2.05, radius_km: 10.0, lambda_tidal: 20 },
    ],
    comparison_eos: [
      {
        preset_id: 'ap4',
        preset_name: 'AP4',
        m_tov_msun: 2.21,
        r_14_km: 11.4,
        lambda_14: 260,
        points: [
          { ...star, mass_msun: 1.1, radius_km: 11.5, lambda_tidal: 900 },
          { ...star, mass_msun: 2.21, radius_km: 9.9, lambda_tidal: 12 },
        ],
      },
    ],
    interior_profile: [
      {
        r_km: 0,
        r_over_r_star: 0,
        rho_g_cm3: 9.8e14,
        log10_rho: 14.99,
        rho_over_rho_nuc: 3.5,
        p_dyne_cm2: 1.4e35,
        log10_p: 35.15,
        enclosed_mass_msun: 0,
        cs2: 0.58,
        y_tidal: 2.0,
      },
      {
        r_km: 11.0,
        r_over_r_star: 0.94,
        rho_g_cm3: 1.0e14,
        log10_rho: 14.0,
        rho_over_rho_nuc: 0.36,
        p_dyne_cm2: 1.0e32,
        log10_p: 32.0,
        enclosed_mass_msun: 1.38,
        cs2: 0.12,
        y_tidal: 0.45,
      },
      {
        r_km: 11.7,
        r_over_r_star: 1.0,
        rho_g_cm3: 1.0e10,
        log10_rho: 10.0,
        rho_over_rho_nuc: 1e-4,
        p_dyne_cm2: 1.0e28,
        log10_p: 28.0,
        enclosed_mass_msun: 1.4,
        cs2: 0.01,
        y_tidal: 0.42,
      },
    ],
    eos_curve: [
      {
        rho_g_cm3: 1e13,
        log10_rho: 13.0,
        rho_over_rho_nuc: 0.036,
        p_dyne_cm2: 1e31,
        log10_p: 31.0,
        eps_erg_cm3: 9e33,
        cs2: 0.05,
      },
      {
        rho_g_cm3: 1e15,
        log10_rho: 15.0,
        rho_over_rho_nuc: 3.57,
        p_dyne_cm2: 1.5e35,
        log10_p: 35.18,
        eps_erg_cm3: 1e36,
        cs2: 0.62,
      },
    ],
    scorecard: [
      {
        preset_id: 'sly4',
        preset_name: 'SLy4',
        family: 'Skyrme',
        m_tov_msun: 2.05,
        r_14_km: 11.7,
        r_208_km: null,
        lambda_14: 310,
        lambda_tilde_gw170817: 330,
        max_cs2: 0.94,
        pass_2msun: true,
        pass_nicer_j0030: true,
        pass_nicer_j0740: true,
        pass_nicer_j0437: true,
        pass_gw170817_lambda: true,
        pass_causal: true,
        verdict: 'Viable',
      },
    ],
    active_scorecard: {
      preset_id: 'sly4',
      preset_name: 'SLy4',
      family: 'Skyrme',
      m_tov_msun: 2.05,
      r_14_km: 11.7,
      r_208_km: null,
      lambda_14: 310,
      lambda_tilde_gw170817: 330,
      max_cs2: 0.94,
      pass_2msun: true,
      pass_nicer_j0030: true,
      pass_nicer_j0740: true,
      pass_nicer_j0437: true,
      pass_gw170817_lambda: true,
      pass_causal: true,
      verdict: 'Viable',
    },
    selected_pulsar: {
      id: 'crab',
      name: 'PSR B0531+21',
      common_name: 'Crab Pulsar',
      class_name: 'Young Pulsar',
      period_s: 0.0334,
      pdot: 4.2e-13,
      dm_pc_cm3: 56.77,
      distance_kpc: 2.0,
      b_surface_g: 3.8e12,
      tau_c_yr: 1260,
      edot_erg_s: 4.6e38,
      mass_msun: 1.4,
      notes: 'Crab nebula pulsar',
    },
    dm_pc_cm3: 56.77,
    pulse_width_ms: 2.5,
    dispersion_sweep: [
      { nu_mhz: 400, delay_ms: 1200, tau_scatter_ms: 4.2 },
      { nu_mhz: 1400, delay_ms: 0, tau_scatter_ms: 0.02 },
    ],
    scattered_pulse: [
      { t_ms: -5, flux_400mhz: 0.0, flux_800mhz: 0.0, flux_1400mhz: 0.0, flux_intrinsic: 0.0 },
      { t_ms: 0, flux_400mhz: 0.8, flux_800mhz: 0.95, flux_1400mhz: 1.0, flux_intrinsic: 1.0 },
      { t_ms: 5, flux_400mhz: 0.35, flux_800mhz: 0.12, flux_1400mhz: 0.02, flux_intrinsic: 0.0 },
    ],
    waterfall: {
      n_freq: 4,
      n_time: 6,
      nu_min_mhz: 400,
      nu_max_mhz: 1400,
      t_min_ms: 0,
      t_max_ms: 1400,
      sweep_400_to_1400_ms: 1350,
      tau_400mhz_ms: 4.2,
      tau_800mhz_ms: 0.2,
      tau_1400mhz_ms: 0.02,
      intensity: Array.from({ length: 24 }, (_, i) => i / 23),
    },
    elapsed_ms: 5.2,
    ...overrides,
  };
}

describe('R8 Track 8 Wave 12: MultiMessengerModal & NeutronStarModal hardening', () => {
  it('MultiMessengerModal cancels open rAF, aborts FITS fetch, revokes blob URLs on destroy, and guards backdrop drag', async () => {
    await withDom(async ({ document, window }) => {
      const origGetContext = window.HTMLCanvasElement.prototype.getContext;
      const origFetch = globalThis.fetch;
      const origRaf = globalThis.requestAnimationFrame;
      const origCancelRaf = globalThis.cancelAnimationFrame;
      const origCreateObjectURL = URL.createObjectURL;
      const origRevokeObjectURL = URL.revokeObjectURL;
      const origAnchorClick = window.HTMLAnchorElement.prototype.click;

      const ctxStats = { texts: [], lineToCalls: 0 };
      (window.HTMLCanvasElement.prototype as unknown as { getContext: () => unknown }).getContext =
        () => makeMockCanvasContext(ctxStats);

      const rafQueue = new Map<number, FrameRequestCallback>();
      let nextRaf = 1;
      const canceledRafs: number[] = [];
      globalThis.requestAnimationFrame = (cb: FrameRequestCallback) => {
        const id = nextRaf++;
        rafQueue.set(id, cb);
        return id;
      };
      globalThis.cancelAnimationFrame = (id: number) => {
        canceledRafs.push(id);
        rafQueue.delete(id);
      };

      const revokedUrls: string[] = [];
      const downloadedNames: string[] = [];
      URL.createObjectURL = () => 'blob:mm-test-fits';
      URL.revokeObjectURL = (url: string) => {
        revokedUrls.push(String(url));
      };
      window.HTMLAnchorElement.prototype.click = function clickMock(this: HTMLAnchorElement) {
        downloadedNames.push(this.download);
      };

      const fitsDeferred = deferred<Response>();
      const fitsSignals: AbortSignal[] = [];
      let fetchCount = 0;
      let fitsHold = false;

      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        fetchCount += 1;
        if (url.includes('/api/projections/fits')) {
          if (init?.signal) fitsSignals.push(init.signal);
          if (fitsHold) return fitsDeferred.promise;
          return {
            ok: true,
            status: 200,
            blob: async () => new Blob(['SIMPLE']),
            text: async () => '',
          } as unknown as Response;
        }
        if (url.includes('/api/xray/microcalorimeter')) {
          return makeJsonResponse(makeMmSpectrum());
        }
        return makeJsonResponse(makeMmBundle());
      }) as typeof fetch;

      const modal = new MultiMessengerModal();
      document.body.appendChild(modal.el);

      try {
        // Immediate close cancels queued open rAF so zero fetches fire even when remaining rAFs flush
        modal.open('icm');
        assert.ok(rafQueue.size >= 1);
        modal.close({ silent: true });
        assert.ok(canceledRafs.length >= 1, 'close() must cancel the queued open rAF');
        const flushed = Array.from(rafQueue.values());
        rafQueue.clear();
        for (const cb of flushed) cb(0);
        await new Promise((r) => setTimeout(r, 15));
        assert.equal(fetchCount, 0);

        // Re-open, run rAF callback, and verify drag from card to backdrop does not close
        modal.open('icm');
        const pendingOpen = Array.from(rafQueue.values());
        rafQueue.clear();
        for (const cb of pendingOpen) cb(0);
        await new Promise((r) => setTimeout(r, 25));
        assert.equal(modal.isOpen(), true);

        const card = modal.el.querySelector<HTMLElement>('.mm-studio-card')!;
        card.dispatchEvent(
          new window.PointerEvent('pointerdown', { button: 0, bubbles: true }) as unknown as Event,
        );
        modal.el.dispatchEvent(
          new window.MouseEvent('click', { button: 0, bubbles: true }) as unknown as Event,
        );
        assert.equal(modal.isOpen(), true, 'drag from card to backdrop must not close modal');

        // Direct backdrop click closes modal
        modal.el.dispatchEvent(
          new window.PointerEvent('pointerdown', { button: 0, bubbles: true }) as unknown as Event,
        );
        modal.el.dispatchEvent(
          new window.MouseEvent('click', { button: 0, bubbles: true }) as unknown as Event,
        );
        assert.equal(modal.isOpen(), false);

        // Re-open and test FITS abort on close(), plus immediate reopen+click before aborted promise settles
        modal.open('icm');
        const fitsBtn = modal.el.querySelector<HTMLButtonElement>('[data-mm-download-fits]')!;
        fitsHold = true;
        fitsBtn.click();
        assert.equal(fitsSignals.length, 1);
        modal.close({ silent: true });
        assert.equal(fitsSignals[0].aborted, true, 'close() must abort in-flight FITS export');
        assert.equal(fitsBtn.disabled, false, 'close() must immediately re-enable FITS button');

        // Re-open immediately BEFORE fitsDeferred rejects and verify a new FITS export starts cleanly
        fitsHold = false;
        modal.open('icm');
        fitsBtn.click();
        await new Promise((r) => setTimeout(r, 20));
        assert.equal(fitsSignals.length, 2, 'reopen+click must not be blocked while aborted promise settles');
        fitsDeferred.reject(new DOMException('Aborted', 'AbortError'));
        await new Promise((r) => setTimeout(r, 15));
        assert.equal(downloadedNames[0], 'cgs_xray_soft.fits');
        modal.destroy();
        assert.ok(
          revokedUrls.includes('blob:mm-test-fits'),
          'destroy() must revoke pending FITS blob URLs and clear revoke timers',
        );

        // open() after destroy() is a no-op
        const beforeFetch = fetchCount;
        modal.open('icm');
        assert.equal(modal.isOpen(), false);
        assert.equal(fetchCount, beforeFetch);
      } finally {
        modal.destroy();
        globalThis.fetch = origFetch;
        globalThis.requestAnimationFrame = origRaf;
        globalThis.cancelAnimationFrame = origCancelRaf;
        window.HTMLCanvasElement.prototype.getContext = origGetContext;
        URL.createObjectURL = origCreateObjectURL;
        URL.revokeObjectURL = origRevokeObjectURL;
        window.HTMLAnchorElement.prototype.click = origAnchorClick;
      }
    });
  });

  it('MultiMessengerModal safely handles malformed/NaN/oversized payloads, XSS strings, and stale races', async () => {
    await withDom(async ({ document, window }) => {
      const origGetContext = window.HTMLCanvasElement.prototype.getContext;
      const origFetch = globalThis.fetch;
      const origRaf = globalThis.requestAnimationFrame;

      const ctxStats = { texts: [], lineToCalls: 0 };
      (window.HTMLCanvasElement.prototype as unknown as { getContext: () => unknown }).getContext =
        () => makeMockCanvasContext(ctxStats);
      globalThis.requestAnimationFrame = (cb: FrameRequestCallback) => {
        cb(0);
        return 1;
      };

      const map1 = deferred<Response>();
      const map2 = deferred<Response>();
      let mapCalls = 0;
      let mode: 'race' | 'nan' | 'malformed' | 'huge-error' = 'race';

      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/api/projections/map')) {
          if (mode === 'race') {
            mapCalls += 1;
            return mapCalls === 1 ? map1.promise : map2.promise;
          }
          if (mode === 'malformed') return makeJsonResponse({});
          if (mode === 'huge-error') {
            return makeTextResponse(`${OPEN_SCRIPT}bad${CLOSE_SCRIPT} ` + 'E'.repeat(500), 502);
          }
          return makeJsonResponse(
            makeMmBundle({
              source: `${OPEN_SCRIPT}src${CLOSE_SCRIPT}`,
              half_extent_kpc: Number.NaN,
              r500_kpc: Number.POSITIVE_INFINITY,
              t_sl_global_kev: Number.NaN,
              elapsed_ms: Number.NaN,
              maps: [
                {
                  kind: 'xray_soft',
                  label: 'Soft',
                  unit: 'u',
                  diverging: false,
                  width: 99999,
                  height: 4,
                  min: Number.NaN,
                  max: Number.POSITIVE_INFINITY,
                  p5: Number.NaN,
                  p99: Number.NaN,
                  values: [],
                },
                {
                  kind: 'compton_y',
                  label: 'SZ',
                  unit: 'dimensionless',
                  diverging: false,
                  width: 0,
                  height: 0,
                  min: 0,
                  max: 1,
                  p5: 0,
                  p99: 1,
                  values: [],
                },
                {
                  kind: 'frb_dm',
                  label: 'DM',
                  unit: 'pc cm^-3',
                  diverging: false,
                  width: 2,
                  height: 2,
                  min: 0,
                  max: 1,
                  p5: 0,
                  p99: 1,
                  values: [Number.NaN, Number.POSITIVE_INFINITY],
                },
              ],
            }),
          );
        }
        if (mode === 'malformed') return makeJsonResponse({ bad: true });
        if (mode === 'huge-error') return makeTextResponse('<html>fail\n\nbody</html>', 500);
        return makeJsonResponse(
          makeMmSpectrum({
            source: `${OPEN_SCRIPT}s${CLOSE_SCRIPT}`,
            instrument_label: `${OPEN_SCRIPT}alert(1)${CLOSE_SCRIPT}`,
            line_label: `${OPEN_SCRIPT}line${CLOSE_SCRIPT}`,
            fwhm_ev: Number.NaN,
            elapsed_ms: Number.NaN,
            energy_kev: [6.6, 6.65, 6.7, 6.75, 6.8],
            flux: [1e39, Number.NaN, 5e39, Number.POSITIVE_INFINITY, 1e39],
            intrinsic_flux: [1e39, Number.NaN, 6e39, 1e39, 1e39],
            continuum: [1e39, 1e39, Number.NaN, 1e39, 1e39],
            line_markers: [{ label: 'w', energy_kev: 6.7, obs_energy_kev: Number.NaN, rel_strength: 1 }],
            recovered_v_bulk_kms: Number.NaN,
            recovered_sigma_turb_kms: Number.POSITIVE_INFINITY,
            true_v_bulk_kms: Number.NaN,
            true_sigma_turb_kms: Number.NaN,
            t_sl_kev: Number.NaN,
            t_mw_kev: Number.NaN,
            aperture_kpc: Number.NaN,
            aperture_expansion_factor: Number.NaN,
            beam_cells: Number.NaN,
          }),
        );
      }) as typeof fetch;

      const modal = new MultiMessengerModal();
      document.body.appendChild(modal.el);
      const prevModel = store.get().cloudyModel;

      try {
        // Stale race: second response wins, late first response ignored
        modal.open('icm');
        // Any change of model refetches; pick the one that is not selected.
        store.patch({ cloudyModel: prevModel === 'c23-fg20' ? 'c17-fg11' : 'c23-fg20' });
        map2.resolve(makeJsonResponse(makeMmBundle({ source: 'newer-src', elapsed_ms: 1.2 })));
        await new Promise((r) => setTimeout(r, 20));
        map1.resolve(makeJsonResponse(makeMmBundle({ source: 'stale-src', elapsed_ms: 99.9 })));
        await new Promise((r) => setTimeout(r, 20));
        const statusRace = modal.el.querySelector('[data-slot="mm-status"]')!.textContent ?? '';
        assert.ok(statusRace.includes('NEWER-SRC'), `stale response overwrote status: ${statusRace}`);

        // NaN / Inf / oversized map dims & XSS payloads render safely
        mode = 'nan';
        store.patch({ cloudyModel: 'c17-fg11' });
        const sourceSel = modal.el.querySelector<HTMLSelectElement>('[data-slot="mm-source"]')!;
        sourceSel.value = 'cgm';
        sourceSel.dispatchEvent(new window.Event('change', { bubbles: true }) as unknown as Event);
        await new Promise((r) => setTimeout(r, 25));

        assert.equal(modal.el.querySelectorAll('script').length, 0, 'must not inject script elements');
        const metricsText = modal.el.querySelector('[data-slot="mm-metrics-grid"]')!.textContent ?? '';
        assert.ok(!metricsText.includes('NaN') && !metricsText.includes('Infinity'), metricsText);
        const beamText = modal.el.querySelector('[data-slot="mm-beam-strip"]')!.textContent ?? '';
        assert.ok(!beamText.includes('NaN') && !beamText.includes('Infinity'), beamText);

        // Keyboard ArrowRight still clamps cleanly when half_extent_kpc is NaN
        const canvas0 = modal.el.querySelector<HTMLCanvasElement>('[data-mm-canvas="0"]')!;
        canvas0.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }) as unknown as Event,
        );
        await new Promise((r) => setTimeout(r, 15));

        // Malformed empty JSON payload shows honest error without throwing
        mode = 'malformed';
        sourceSel.value = 'icm';
        sourceSel.dispatchEvent(new window.Event('change', { bubbles: true }) as unknown as Event);
        await new Promise((r) => setTimeout(r, 25));
        assert.ok(
          (modal.el.querySelector('[data-slot="mm-status"]')!.textContent ?? '').includes('Malformed'),
        );
        assert.ok(
          (modal.el.querySelector('[data-slot="mm-spec-meta"]')!.textContent ?? '').includes('Malformed'),
        );

        // Giant error response is truncated and whitespace-collapsed
        mode = 'huge-error';
        sourceSel.value = 'cgm';
        sourceSel.dispatchEvent(new window.Event('change', { bubbles: true }) as unknown as Event);
        await new Promise((r) => setTimeout(r, 25));
        const hugeStatus = modal.el.querySelector('[data-slot="mm-status"]')!.textContent ?? '';
        assert.ok(hugeStatus.length < 280, `error text should be truncated: len=${hugeStatus.length}`);
        assert.ok(hugeStatus.includes('…'));
        assert.equal(modal.el.querySelectorAll('script').length, 0);
      } finally {
        modal.destroy();
        store.patch({ cloudyModel: prevModel });
        globalThis.fetch = origFetch;
        globalThis.requestAnimationFrame = origRaf;
        window.HTMLCanvasElement.prototype.getContext = origGetContext;
      }
    });
  });

  it('NeutronStarModal handles focus ordering, Escape, backdrop drag guard, aborts, ARIA, keyboard rows, and destroy()', async () => {
    await withDom(async ({ document, window }) => {
      const origGetContext = window.HTMLCanvasElement.prototype.getContext;
      const origFetch = globalThis.fetch;
      const origRaf = globalThis.requestAnimationFrame;
      const origCancelRaf = globalThis.cancelAnimationFrame;

      const ctxStats = { texts: [], lineToCalls: 0 };
      (window.HTMLCanvasElement.prototype as unknown as { getContext: () => unknown }).getContext =
        () => makeMockCanvasContext(ctxStats);
      globalThis.requestAnimationFrame = (cb: FrameRequestCallback) => {
        cb(0);
        return 1;
      };
      globalThis.cancelAnimationFrame = () => {};

      const abortedSignals: AbortSignal[] = [];
      const exportSignals: AbortSignal[] = [];
      const exportBodies: Array<Record<string, unknown>> = [];
      let holdExport = false;
      const heldExport = deferred<Response>();

      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (init?.signal) abortedSignals.push(init.signal);
        if (url.includes('/api/neutron-star/benchmarks')) {
          return makeJsonResponse(makeNsBenchmarks());
        }
        if (url.includes('/api/neutron-star/export')) {
          if (init?.signal) exportSignals.push(init.signal);
          if (init?.body) exportBodies.push(JSON.parse(String(init.body)) as Record<string, unknown>);
          if (holdExport) return heldExport.promise;
          return makeJsonResponse({
            format: 'csv',
            filename: '../../evil<x>.csv',
            content: 'm,r\n1.4,11.7\n',
          });
        }
        return makeJsonResponse(makeNsResult());
      }) as typeof fetch;

      let closeCount = 0;
      const notices: Array<{ msg: string; sub?: string }> = [];
      const modal = new NeutronStarModal({
        onClose: () => {
          closeCount += 1;
        },
        onNotify: (msg, sub) => {
          notices.push({ msg, sub });
        },
      });
      document.body.appendChild(modal.el);

      try {
        // ARIA dialog + tabpanel wiring
        const dialog = modal.el.querySelector('[role="dialog"]')!;
        assert.equal(dialog.getAttribute('aria-labelledby'), 'ns-studio-title');
        assert.ok(modal.el.querySelector('#ns-studio-title'));
        const tab = modal.el.querySelector('#ns-tab-pulsar')!;
        assert.equal(tab.getAttribute('aria-controls'), 'ns-panel-pulsar');
        const panel = modal.el.querySelector('#ns-panel-pulsar')!;
        assert.equal(panel.getAttribute('role'), 'tabpanel');
        assert.equal(panel.getAttribute('aria-labelledby'), 'ns-tab-pulsar');

        // open() sets aria-hidden="false" BEFORE ModalFocusTrap focuses a descendant
        modal.open();
        assert.equal(modal.el.getAttribute('aria-hidden'), 'false');
        assert.ok(
          modal.el.contains(document.activeElement),
          'NeutronStarModal.open() must focus inside dialog after setting aria-hidden="false"',
        );
        await new Promise((r) => setTimeout(r, 30));

        // Drag from card to backdrop must NOT close
        const card = modal.el.querySelector<HTMLElement>('.ns-card')!;
        card.dispatchEvent(
          new window.PointerEvent('pointerdown', { button: 0, bubbles: true }) as unknown as Event,
        );
        modal.el.dispatchEvent(
          new window.MouseEvent('click', { button: 0, bubbles: true }) as unknown as Event,
        );
        assert.equal(modal.isOpen(), true);

        // Export sanitizes filename and aborts on close()
        const exportBtn = modal.el.querySelector<HTMLButtonElement>('[data-action="export-csv"]')!;
        holdExport = true;
        exportBtn.click();
        assert.equal(exportSignals.length, 1);

        // Escape closes modal and aborts pending export
        document.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }) as unknown as Event,
        );
        assert.equal(modal.isOpen(), false);
        assert.equal(closeCount, 1);
        assert.equal(exportSignals[0].aborted, true, 'close() must abort exportAbortCtrl');
        heldExport.reject(new DOMException('Aborted', 'AbortError'));
        await new Promise((r) => setTimeout(r, 15));

        // Re-open, verify keyboard Enter/Space and full ARIA button contract on pulsar catalog & scorecard rows
        modal.open();
        await new Promise((r) => setTimeout(r, 30));
        const pulsarRow = modal.el.querySelector<HTMLTableRowElement>('tr[data-pulsar-id="crab"]')!;
        assert.equal(pulsarRow.getAttribute('tabindex'), '0');
        assert.equal(pulsarRow.getAttribute('role'), 'button');
        assert.equal(pulsarRow.getAttribute('aria-pressed'), 'true');
        const otherPulsarRow = modal.el.querySelector<HTMLTableRowElement>('tr[data-pulsar-id="ap4_bad"]')!;
        assert.equal(otherPulsarRow.getAttribute('role'), 'button');
        assert.equal(otherPulsarRow.getAttribute('aria-pressed'), 'false');
        pulsarRow.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }) as unknown as Event,
        );
        const eosRow = modal.el.querySelector<HTMLTableRowElement>('tr[data-eos-id="sly4"]')!;
        assert.equal(eosRow.getAttribute('tabindex'), '0');
        assert.equal(eosRow.getAttribute('role'), 'button');
        assert.equal(eosRow.getAttribute('aria-pressed'), 'true');
        eosRow.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }) as unknown as Event,
        );

        // Verify export filename sanitization
        const origCreateObjectURL = URL.createObjectURL;
        const origRevokeObjectURL = URL.revokeObjectURL;
        const origAnchorClick = window.HTMLAnchorElement.prototype.click;
        const savedDownloads: string[] = [];
        URL.createObjectURL = () => 'blob:ns-csv';
        URL.revokeObjectURL = () => {};
        window.HTMLAnchorElement.prototype.click = function clickMock(this: HTMLAnchorElement) {
          savedDownloads.push(this.download);
        };
        try {
          holdExport = false;
          exportBtn.click();
          await new Promise((r) => setTimeout(r, 25));
          assert.equal(savedDownloads[0], 'evil_x_.csv');
          assert.ok(notices.some((n) => n.msg === 'Exported evil_x_.csv'));
        } finally {
          URL.createObjectURL = origCreateObjectURL;
          URL.revokeObjectURL = origRevokeObjectURL;
          window.HTMLAnchorElement.prototype.click = origAnchorClick;
        }

        // dispose() aliases destroy() and prevents subsequent open()
        modal.dispose();
        const prevCalls = abortedSignals.length;
        modal.open();
        assert.equal(modal.isOpen(), false);
        assert.equal(abortedSignals.length, prevCalls);
      } finally {
        modal.destroy();
        globalThis.fetch = origFetch;
        globalThis.requestAnimationFrame = origRaf;
        globalThis.cancelAnimationFrame = origCancelRaf;
        window.HTMLCanvasElement.prototype.getContext = origGetContext;
      }
    });
  });

  it('NeutronStarModal clamps slider bounds, resists XSS, and renders NaN/oversized payloads safely across all 4 tabs', async () => {
    await withDom(async ({ document, window }) => {
      const origGetContext = window.HTMLCanvasElement.prototype.getContext;
      const origFetch = globalThis.fetch;
      const origRaf = globalThis.requestAnimationFrame;
      const origCancelRaf = globalThis.cancelAnimationFrame;

      const ctxStats = { texts: [], lineToCalls: 0 };
      (window.HTMLCanvasElement.prototype as unknown as { getContext: () => unknown }).getContext =
        () => makeMockCanvasContext(ctxStats);
      globalThis.requestAnimationFrame = (cb: FrameRequestCallback) => {
        cb(0);
        return 1;
      };

      const seenPayloads: Array<Record<string, unknown>> = [];
      let analyzeMode: 'valid' | 'nan' | 'malformed' | 'huge-err' = 'nan';

      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/api/neutron-star/benchmarks')) {
          return makeJsonResponse(
            makeNsBenchmarks({
              pulsars: [
                {
                  id: 'crab',
                  name: `PSR ${OPEN_SCRIPT}1${CLOSE_SCRIPT}`,
                  common_name: `${OPEN_SCRIPT}crab${CLOSE_SCRIPT}`,
                  class_name: `${OPEN_SCRIPT}cls${CLOSE_SCRIPT}`,
                  period_s: 0,
                  pdot: Number.NaN,
                  dm_pc_cm3: Number.NaN,
                  distance_kpc: Number.NaN,
                  b_surface_g: Number.NaN,
                  tau_c_yr: Number.NaN,
                  edot_erg_s: 0,
                  mass_msun: undefined,
                  notes: `${OPEN_SCRIPT}note${CLOSE_SCRIPT}`,
                },
              ],
            }),
          );
        }
        if (init?.body) seenPayloads.push(JSON.parse(String(init.body)) as Record<string, unknown>);
        if (analyzeMode === 'malformed') return makeJsonResponse({ invalid: true });
        if (analyzeMode === 'huge-err') {
          return makeTextResponse(`${OPEN_SCRIPT}e${CLOSE_SCRIPT} ` + 'X'.repeat(500), 500);
        }
        return makeJsonResponse(
          makeNsResult({
            eos_preset_name: `${OPEN_SCRIPT}eos${CLOSE_SCRIPT}`,
            m_tov_msun: Number.NaN,
            r_at_m_tov_km: Number.POSITIVE_INFINITY,
            r_14_km: Number.NaN,
            lambda_14: Number.NaN,
            k2_14: Number.NaN,
            lambda_tilde_gw170817: Number.NaN,
            max_cs2_at_tov: Number.NaN,
            dm_pc_cm3: Number.NaN,
            pulse_width_ms: Number.NaN,
            elapsed_ms: Number.NaN,
            target_star: {
              rho_c_g_cm3: Number.NaN,
              log10_rho_c: Number.NaN,
              p_c_dyne_cm2: Number.NaN,
              mass_msun: Number.NaN,
              radius_km: Number.NaN,
              compactness: Number.NaN,
              y_surface: Number.NaN,
              love_k2: Number.NaN,
              lambda_tidal: Number.NaN,
              central_cs2: Number.NaN,
              surface_redshift_z: Number.NaN,
            },
            mr_sequence: [
              {
                rho_c_g_cm3: 1e15,
                log10_rho_c: 15,
                p_c_dyne_cm2: 1e35,
                mass_msun: Number.NaN,
                radius_km: 11.5,
                compactness: 0.18,
                y_surface: 0.4,
                love_k2: 0.08,
                lambda_tidal: Number.NaN,
                central_cs2: 0.5,
                surface_redshift_z: 0.2,
              },
            ],
            waterfall: {
              n_freq: 99999,
              n_time: 99999,
              nu_min_mhz: 400,
              nu_max_mhz: 1400,
              t_min_ms: Number.NaN,
              t_max_ms: Number.NaN,
              sweep_400_to_1400_ms: Number.NaN,
              tau_400mhz_ms: Number.NaN,
              tau_800mhz_ms: Number.NaN,
              tau_1400mhz_ms: Number.NaN,
              intensity: [Number.NaN],
            },
            scattered_pulse: [
              {
                t_ms: Number.NaN,
                flux_400mhz: Number.NaN,
                flux_800mhz: 0.5,
                flux_1400mhz: 0.2,
                flux_intrinsic: 0.1,
              },
              {
                t_ms: 5,
                flux_400mhz: 0.2,
                flux_800mhz: 0.1,
                flux_1400mhz: 0.0,
                flux_intrinsic: 0.0,
              },
            ],
            selected_pulsar: {
              id: 'crab',
              name: `PSR ${OPEN_SCRIPT}p${CLOSE_SCRIPT}`,
              common_name: `${OPEN_SCRIPT}cp${CLOSE_SCRIPT}`,
              class_name: `${OPEN_SCRIPT}cc${CLOSE_SCRIPT}`,
              period_s: Number.NaN,
              pdot: Number.NaN,
              dm_pc_cm3: Number.NaN,
              distance_kpc: Number.NaN,
              b_surface_g: Number.NaN,
              tau_c_yr: Number.NaN,
              edot_erg_s: Number.NaN,
              mass_msun: Number.NaN,
              notes: `${OPEN_SCRIPT}nn${CLOSE_SCRIPT}`,
            },
            scorecard: [
              {
                preset_id: 'sly4',
                preset_name: `${OPEN_SCRIPT}sc${CLOSE_SCRIPT}`,
                family: 'Skyrme',
                m_tov_msun: Number.NaN,
                r_14_km: Number.NaN,
                r_208_km: null,
                lambda_14: Number.NaN,
                lambda_tilde_gw170817: Number.NaN,
                max_cs2: Number.NaN,
                pass_2msun: true,
                pass_nicer_j0030: true,
                pass_nicer_j0740: false,
                pass_nicer_j0437: true,
                pass_gw170817_lambda: true,
                pass_causal: true,
                verdict: `${OPEN_SCRIPT}v${CLOSE_SCRIPT}`,
              },
            ],
          }),
        );
      }) as typeof fetch;

      const modal = new NeutronStarModal();
      document.body.appendChild(modal.el);

      try {
        modal.open();
        await new Promise((r) => setTimeout(r, 30));

        assert.equal(modal.el.querySelectorAll('script').length, 0, 'must not inject script elements');
        const kpiText = modal.el.querySelector('[data-slot="kpi-strip"]')!.textContent ?? '';
        assert.ok(!kpiText.includes('NaN') && !kpiText.includes('Infinity'), kpiText);

        // Cycle through all 4 tabs with NaN / oversized waterfall payload without throwing
        for (const tabId of ['interior', 'pulsar', 'radio', 'tov']) {
          const btn = modal.el.querySelector<HTMLButtonElement>(`[data-tab="${tabId}"]`)!;
          btn.click();
        }

        // Clamping checks on slider inputs & malformed/non-finite payloads
        const stiff = modal.el.querySelector<HTMLInputElement>('input[data-param="stiffness"]')!;
        stiff.value = '999';
        stiff.dispatchEvent(new window.Event('input', { bubbles: true }) as unknown as Event);
        const dm = modal.el.querySelector<HTMLInputElement>('input[data-param="dm"]')!;
        dm.value = '-50';
        dm.dispatchEvent(new window.Event('input', { bubbles: true }) as unknown as Event);
        const internal = modal as unknown as { buildRequestPayload: () => Record<string, number> };
        const payload = internal.buildRequestPayload();
        assert.equal(payload.stiffness_scale, 1.35);
        assert.equal(payload.dm_pc_cm3, 2);

        // Malformed empty JSON response shows honest error
        analyzeMode = 'malformed';
        const resetBtn = modal.el.querySelector<HTMLButtonElement>('[data-action="reset"]')!;
        resetBtn.click();
        await new Promise((r) => setTimeout(r, 25));
        assert.ok(
          (modal.el.querySelector('[data-slot="status"]')!.textContent ?? '').includes('Malformed'),
        );

        // Giant error response truncated cleanly
        analyzeMode = 'huge-err';
        resetBtn.click();
        await new Promise((r) => setTimeout(r, 25));
        const statusErr = modal.el.querySelector('[data-slot="status"]')!.textContent ?? '';
        assert.ok(statusErr.length < 280, `error text should be truncated: len=${statusErr.length}`);
        assert.ok(statusErr.includes('…'));
        assert.equal(modal.el.querySelectorAll('script').length, 0);
        assert.ok(seenPayloads.length >= 2);
      } finally {
        modal.destroy();
        globalThis.fetch = origFetch;
        globalThis.requestAnimationFrame = origRaf;
        globalThis.cancelAnimationFrame = origCancelRaf;
        window.HTMLCanvasElement.prototype.getContext = origGetContext;
      }
    });
  });

  it('NeutronStarModal tolerates null table rows and inverted waterfall domains without throwing or producing non-finite coords', async () => {
    await withDom(async ({ document, window }) => {
      const origGetContext = window.HTMLCanvasElement.prototype.getContext;
      const origFetch = globalThis.fetch;
      const origRaf = globalThis.requestAnimationFrame;
      const origCancelRaf = globalThis.cancelAnimationFrame;

      const ctxStats = { texts: [], lineToCalls: 0 };
      (window.HTMLCanvasElement.prototype as unknown as { getContext: () => unknown }).getContext =
        () => makeMockCanvasContext(ctxStats);
      globalThis.requestAnimationFrame = (cb: FrameRequestCallback) => {
        cb(0);
        return 1;
      };
      globalThis.cancelAnimationFrame = () => {};

      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/api/neutron-star/benchmarks')) {
          return makeJsonResponse(
            makeNsBenchmarks({
              pulsars: [null, undefined, 'bad', makeNsBenchmarks().pulsars && (makeNsBenchmarks().pulsars as unknown[])[0]],
            }),
          );
        }
        return makeJsonResponse(
          makeNsResult({
            scorecard: [null, undefined, 42],
            waterfall: {
              n_freq: 4,
              n_time: 6,
              nu_min_mhz: 2000,
              nu_max_mhz: 1400,
              t_min_ms: 10,
              t_max_ms: 5,
              sweep_400_to_1400_ms: 100,
              tau_400mhz_ms: 1,
              tau_800mhz_ms: 0.2,
              tau_1400mhz_ms: 0.02,
              intensity: Array.from({ length: 24 }, () => 0.5),
            },
          }),
        );
      }) as typeof fetch;

      const modal = new NeutronStarModal();
      document.body.appendChild(modal.el);

      try {
        modal.open();
        await new Promise((r) => setTimeout(r, 30));

        // Null entries filtered safely: 1 valid pulsar row rendered, 0 invalid scorecard rows
        assert.equal(modal.el.querySelectorAll('tr[data-pulsar-id]').length, 1);
        assert.equal(modal.el.querySelectorAll('tr[data-eos-id]').length, 0);

        // Switch to radio tab and verify waterfall draws finite dispersion curve despite inverted domain
        const radioTab = modal.el.querySelector<HTMLButtonElement>('[data-tab="radio"]')!;
        radioTab.click();
        assert.ok(ctxStats.lineToCalls > 0, 'inverted waterfall domain must still plot valid fallback dispersion track');
      } finally {
        modal.destroy();
        globalThis.fetch = origFetch;
        globalThis.requestAnimationFrame = origRaf;
        globalThis.cancelAnimationFrame = origCancelRaf;
        window.HTMLCanvasElement.prototype.getContext = origGetContext;
      }
    });
  });
});
