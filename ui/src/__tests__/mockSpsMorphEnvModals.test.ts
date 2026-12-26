/**
 * Offline unit tests for hardened MockSpsModal and MorphEnvModal.
 *
 * Uses HaloSight's built-in `node:test` + `esbuild` runner (`ui/scripts/run-tests.mjs`;
 * this package does not install Vitest). Zero network access.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  MockSpsModal,
  type MockSpsTabId,
} from '../components/MockSpsModal';
import {
  MorphEnvModal,
  buildMorphEnvCsv,
  ensureMorphEnvStyles,
} from '../components/MorphEnvModal';
import type {
  EnvironmentAnalysisResponse,
  MorphologyAnalysisResponse,
} from '../api/client';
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

function asEvent(ev: unknown): Event {
  return ev as Event;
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
          toDataURL?: (type?: string) => string;
        };
      };
    }
  ).HTMLCanvasElement.prototype;
  const origGetContext = proto.getContext;
  const origRect = proto.getBoundingClientRect;
  const origToDataURL = proto.toDataURL;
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
  proto.toDataURL = function toDataURL() {
    return 'data:image/png;base64,iVBORw0KGgo=';
  };
  return () => {
    proto.getContext = origGetContext;
    proto.getBoundingClientRect = origRect;
    proto.toDataURL = origToDataURL;
  };
}

function makeFakeResizeObserver() {
  const instances: Array<{
    observed: Element[];
    disconnected: number;
    cb: ResizeObserverCallback;
  }> = [];
  class FakeRO {
    observed: Element[] = [];
    disconnected = 0;
    cb: ResizeObserverCallback;
    constructor(cb: ResizeObserverCallback) {
      this.cb = cb;
      instances.push(this);
    }
    observe(target: Element) {
      this.observed.push(target);
    }
    unobserve(target: Element) {
      this.observed = this.observed.filter((t) => t !== target);
    }
    disconnect() {
      this.disconnected += 1;
      this.observed = [];
    }
  }
  return { FakeRO, instances };
}

function makeSpsResult(overrides: Record<string, unknown> = {}) {
  const size = 2;
  return {
    preset_id: 'fire2_spiral',
    preset_label: 'FIRE-2 Spiral',
    used_active_snapshot: false,
    telescope: {
      id: 'jwst_nircam',
      name: 'JWST NIRCam',
      aperture_m: 6.5,
      psf_fwhm_arcsec: 0.065,
      pixel_scale_arcsec: 0.031,
      sky_sb_mag_arcsec2: 28.5,
      default_mu_lim: 28.5,
      default_exposure_s: 3600,
      filters: [
        { name: 'F090W', lambda_eff_um: 0.9, width_um: 0.2, channel: 'B' },
        { name: 'F200W', lambda_eff_um: 2.0, width_um: 0.4, channel: 'G' },
        { name: 'F444W', lambda_eff_um: 4.4, width_um: 1.0, channel: 'R' },
      ],
      citation: 'Rieke+23',
    },
    redshift: 0.05,
    luminosity_distance_mpc: 220.5,
    kpc_per_arcsec: 1.02,
    tau_v_ism: 0.45,
    tau_v_bc: 0.9,
    cf00_power_n: -0.7,
    exposure_s: 3600,
    mu_lim: 28.5,
    apply_psf: true,
    apply_noise: true,
    image_size: size,
    rgb_observed: Array.from({ length: size * size * 3 }, () => 120),
    rgb_intrinsic: Array.from({ length: size * size * 3 }, () => 140),
    total_mstar_msun: 5e10,
    log10_mstar_msun: 10.7,
    sfr_100myr_msun_yr: 2.5,
    mass_weighted_age_gyr: 4.2,
    light_weighted_age_gyr: 1.8,
    mean_fe_h: -0.1,
    t50_gyr: 5.5,
    t90_gyr: 1.2,
    grad_log_age_per_re: -0.15,
    grad_feh_per_re: -0.22,
    grad_dn4000_per_re: -0.18,
    photometry: {
      band_names: ['F090W', 'F200W', 'F444W'],
      lambda_eff_um: [0.902, 1.989, 4.421],
      ab_mag_observed: [19.4, 18.2, 17.8],
      ab_mag_intrinsic: [18.9, 17.9, 17.7],
      dust_attenuation_mag: [0.5, 0.3, 0.1],
      color_bg_obs: 1.2,
      color_gr_obs: 0.4,
      re_kpc: 3.4,
      re_arcsec: 3.3,
      mu_e_mag_arcsec2: 21.3,
      peak_snr: 145.2,
      psf_fwhm_arcsec: 0.065,
      psf_fwhm_px: 2.1,
      fov_kpc: 24.0,
      fov_arcsec: 23.5,
      pixel_scale_arcsec: 0.031,
    },
    indices_attenuated: {
      dn4000: 1.32,
      hdelta_a: 2.4,
      hbeta: 3.1,
      mg_b: 2.6,
      fe5270: 2.1,
      fe5335: 1.9,
      fe_mean: 2.0,
      mg_fe_prime: 2.28,
      spectral_class: 'Star-Forming',
    },
    indices_intrinsic: {
      dn4000: 1.28,
      hdelta_a: 2.7,
      hbeta: 3.4,
      mg_b: 2.5,
      fe5270: 2.0,
      fe5335: 1.8,
      fe_mean: 1.9,
      mg_fe_prime: 2.18,
      spectral_class: 'Star-Forming',
    },
    spectrum: [
      { wavelength_a: 3500, f_lambda_intrinsic: 1.2, f_lambda_attenuated: 0.9, transmission: 0.75 },
      { wavelength_a: 4500, f_lambda_intrinsic: 1.5, f_lambda_attenuated: 1.2, transmission: 0.8 },
      { wavelength_a: 6500, f_lambda_intrinsic: 1.0, f_lambda_attenuated: 0.95, transmission: 0.95 },
    ],
    radial_bins: [
      {
        r_kpc: 1.0,
        r_over_re: 0.3,
        mass_weighted_age_gyr: 5.1,
        light_weighted_age_gyr: 2.2,
        fe_h: 0.1,
        dn4000: 1.45,
        hdelta_a: 1.5,
        mg_b: 3.1,
        mg_fe_prime: 2.8,
        av_mag: 0.8,
        mu_mid_mag_arcsec2: 20.1,
        star_count: 100,
      },
      {
        r_kpc: 3.4,
        r_over_re: 1.0,
        mass_weighted_age_gyr: 3.2,
        light_weighted_age_gyr: 1.1,
        fe_h: -0.25,
        dn4000: 1.22,
        hdelta_a: 3.4,
        mg_b: 2.0,
        mg_fe_prime: 1.9,
        av_mag: 0.4,
        mu_mid_mag_arcsec2: 22.0,
        star_count: 80,
      },
    ],
    spaxels: [
      { r_over_re: 0.3, dn4000: 1.45, hdelta_a: 1.5, hbeta: 2.8, mg_fe_prime: 2.8, age_gyr: 4.5, fe_h: 0.1 },
      { r_over_re: 1.2, dn4000: 1.21, hdelta_a: 3.6, hbeta: 3.9, mg_fe_prime: 1.7, age_gyr: 1.2, fe_h: -0.3 },
    ],
    sfh_bins: [
      { lookback_gyr: 1.0, dt_gyr: 2.0, sfr_msun_yr: 2.2, mass_fraction: 0.2, cumulative_mass_frac: 0.2 },
      { lookback_gyr: 5.0, dt_gyr: 4.0, sfr_msun_yr: 3.8, mass_fraction: 0.5, cumulative_mass_frac: 0.7 },
    ],
    elapsed_ms: 12.4,
    ...overrides,
  };
}

function makeSpsBenchmarks(overrides: Record<string, unknown> = {}) {
  return {
    telescopes: [],
    presets: [],
    kauffmann03_continuous: [
      { dn4000: 1.1, hdelta_a: 5.2, hdelta_lo: 3.8, hdelta_hi: 6.5, age_label: '0.1 Gyr' },
      { dn4000: 1.8, hdelta_a: -0.5, hdelta_lo: -1.4, hdelta_hi: 0.4, age_label: '10 Gyr' },
    ],
    kauffmann03_burst: [
      { dn4000: 1.05, hdelta_a: 2.0, hdelta_lo: 1.0, hdelta_hi: 3.0, age_label: '10 Myr' },
      { dn4000: 1.45, hdelta_a: 7.5, hdelta_lo: 6.2, hdelta_hi: 8.8, age_label: '0.4 Gyr' },
    ],
    manga_califa_gradients: [
      {
        survey: 'MaNGA',
        population: 'LTGs',
        grad_log_age_per_re: -0.18,
        grad_log_age_err: 0.04,
        grad_feh_per_re: -0.12,
        grad_feh_err: 0.03,
        dn4000_re0: 1.45,
        dn4000_re1: 1.25,
        citation: 'Goddard+17',
      },
    ],
    ...overrides,
  };
}

function makeSspResult(overrides: Record<string, unknown> = {}) {
  return {
    age_gyr: 0.45,
    fe_h: -0.1,
    tau_v_ism: 0.45,
    tau_v_bc: 0.9,
    mass_to_light_v: 0.85,
    indices_attenuated: {
      dn4000: 1.25,
      hdelta_a: 4.1,
      hbeta: 3.6,
      mg_b: 1.9,
      fe5270: 1.6,
      fe5335: 1.4,
      fe_mean: 1.5,
      mg_fe_prime: 1.7,
      spectral_class: 'Young SSP',
    },
    indices_intrinsic: {
      dn4000: 1.22,
      hdelta_a: 4.3,
      hbeta: 3.8,
      mg_b: 1.85,
      fe5270: 1.55,
      fe5335: 1.35,
      fe_mean: 1.45,
      mg_fe_prime: 1.65,
      spectral_class: 'Young SSP',
    },
    spectrum: [
      { wavelength_a: 3600, f_lambda_intrinsic: 1.1, f_lambda_attenuated: 0.85, transmission: 0.77 },
      { wavelength_a: 5000, f_lambda_intrinsic: 1.4, f_lambda_attenuated: 1.15, transmission: 0.82 },
    ],
    elapsed_ms: 4.2,
    ...overrides,
  };
}

function makeMorphPayload(overrides: Record<string, unknown> = {}): MorphologyAnalysisResponse {
  const rgb = Buffer.from(new Uint8Array(2 * 2 * 3).fill(180)).toString('base64');
  return {
    preset: 'active',
    view: 'face_on',
    source_label: 'TNG50 Subhalo 12345',
    image_source: 'gri mock',
    cutout_size: 2,
    fov_kpc: 40,
    cutout_rgb_base64: rgb,
    metrics: {
      r20_px: 2.1,
      r80_px: 6.4,
      r_half_px: 4.5,
      r_half_kpc: 3.8,
      r_petrosian_px: 8.2,
      r_petrosian_kpc: 7.4,
      concentration_c: 3.1,
      asymmetry_a: 0.08,
      smoothness_s: 0.04,
      gini: 0.51,
      m20: -1.78,
      s_g_m20: -0.07,
      is_merger: false,
      centroid_x_px: 1.0,
      centroid_y_px: 1.0,
      ellipticity: 0.3,
      position_angle_deg: 25,
      morph_locus: 'Sb-Irr Disk',
      sersic: {
        r_kpc: [0.5, 2.0, 5.0, 10.0],
        mu_r: [19.2, 20.5, 22.1, 24.0],
        sersic_model_mu: [19.1, 20.6, 22.2, 23.9],
        sersic_n: 1.35,
        sersic_re_kpc: 3.8,
        sersic_re_px: 4.5,
        sersic_ie: 21.8,
        mu_e: 21.8,
        r_e_kpc: 3.8,
        rms_residual_mag: 0.11,
      },
    },
    photometry: {
      m_r_abs: -21.2,
      g_minus_r: 0.55,
      u_minus_v: 1.12,
      v_minus_j: 0.84,
      av_dust_mag: 0.42,
      is_quiescent_uvj: false,
      uvj_class: 'Star-Forming',
      source_label: 'BC03 Rest-Frame',
    },
    population_source: 'TNG50 Sample',
    population: [
      {
        id: 101,
        gini: 0.52,
        m20: -1.8,
        u_minus_v: 1.1,
        v_minus_j: 0.8,
        m_r_abs: -21.0,
        g_minus_r: 0.52,
        sersic_n: 1.4,
        is_quiescent: false,
        is_merger: false,
      },
    ],
    ...overrides,
  } as MorphologyAnalysisResponse;
}

function makeEnvPayload(overrides: Record<string, unknown> = {}): EnvironmentAnalysisResponse {
  return {
    source_label: 'T-Web Grid',
    preset: 'active',
    grid_n: 2,
    box_size_mpc: 35.0,
    smoothing_mpc: 1.5,
    lambda_th: 0.0,
    halo_class: 'filament',
    halo_class_label: 'Filament',
    halo_eigenvalues: [0.62, 0.24, -0.18],
    halo_shear_qr: 0.34,
    halo_overdensity: 4.5,
    halo_slice_xy: [1, 1],
    fractions: {
      f_vol_node: 0.04,
      f_vol_filament: 0.32,
      f_vol_sheet: 0.42,
      f_vol_void: 0.22,
      f_mass_node: 0.35,
      f_mass_filament: 0.45,
      f_mass_sheet: 0.16,
      f_mass_void: 0.04,
    },
    slice_classes: [0, 1, 2, 3],
    slice_log_one_plus_delta: [0.1, 0.4, 0.8, 1.5],
    slice_shear_qr: [0.1, 0.2, 0.3, 0.4],
    disperse: {
      d_skel_mpc_h: 0.35,
      d_node_mpc_h: 2.1,
      d_saddle_1_mpc_h: 1.4,
      d_saddle_2_mpc_h: 3.1,
      d_minima_mpc_h: 4.8,
      delta_5: 1.25,
      subhalo_id: 12345,
      from_catalog: true,
      source_label: 'DisPerSE v0.9',
    },
    ...overrides,
  } as EnvironmentAnalysisResponse;
}

describe('MockSpsModal hardening', () => {
  it('exposes complete dialog/tablist/tabpanel/table ARIA semantics and toggles tabs cleanly', async () => {
    await withDom(async ({ window, document }) => {
      const unpatch = patchCanvasInDom(window);
      const origFetch = globalThis.fetch;
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/api/sps/benchmarks')) return makeJsonResponse(makeSpsBenchmarks());
        if (url.includes('/api/sps/indices')) return makeJsonResponse(makeSspResult());
        return makeJsonResponse(makeSpsResult());
      }) as typeof fetch;

      const modal = new MockSpsModal();
      document.body.appendChild(modal.el);
      try {
        const dialog = modal.el.querySelector('[role="dialog"]');
        assert.ok(dialog);
        assert.equal(dialog.getAttribute('aria-modal'), 'true');
        const labelId = dialog.getAttribute('aria-labelledby');
        assert.ok(labelId && document.getElementById(labelId));

        const kpiRegion = modal.el.querySelector('[data-slot="kpi-strip"]');
        assert.equal(kpiRegion?.getAttribute('role'), 'region');

        const ths = modal.el.querySelectorAll('th');
        assert.ok(ths.length >= 12);
        ths.forEach((th) => assert.equal(th.getAttribute('scope'), 'col'));

        const tabIds: MockSpsTabId[] = ['imaging', 'spectrum', 'kauffmann', 'gradients'];
        for (const tab of tabIds) {
          const btn = modal.el.querySelector<HTMLButtonElement>(`[data-tab="${tab}"]`);
          const panel = modal.el.querySelector<HTMLElement>(`[data-panel="${tab}"]`);
          assert.ok(btn && panel);
          assert.equal(btn.getAttribute('aria-controls'), panel.id);
          assert.equal(panel.getAttribute('role'), 'tabpanel');
          assert.equal(panel.getAttribute('aria-labelledby'), btn.id);
        }

        modal.open('spectrum');
        await flushAsync(25);
        assert.equal(modal.isOpen(), true);
        assert.equal(
          modal.el.querySelector('[data-tab="spectrum"]')?.getAttribute('aria-selected'),
          'true',
        );
        assert.equal(
          modal.el.querySelector<HTMLElement>('[data-panel="spectrum"]')?.hidden,
          false,
        );
        assert.equal(
          modal.el.querySelector<HTMLElement>('[data-panel="imaging"]')?.hidden,
          true,
        );
        assert.equal(
          modal.el.querySelector('[data-panel="imaging"]')?.getAttribute('aria-hidden'),
          'true',
        );

        // Click through remaining tabs to exercise all canvas branches
        modal.el.querySelector<HTMLButtonElement>('[data-tab="kauffmann"]')?.click();
        modal.el.querySelector<HTMLButtonElement>('[data-tab="gradients"]')?.click();
        await flushAsync(20);
        assert.equal(
          modal.el.querySelector<HTMLElement>('[data-panel="gradients"]')?.hidden,
          false,
        );
      } finally {
        modal.destroy();
        globalThis.fetch = origFetch;
        unpatch();
      }
    });
  });

  it('closes on Escape and direct backdrop click, but not drag-to-backdrop release', async () => {
    await withDom(async ({ window, document }) => {
      const unpatch = patchCanvasInDom(window);
      const origFetch = globalThis.fetch;
      globalThis.fetch = (async () => makeJsonResponse(makeSpsResult())) as typeof fetch;

      let closes = 0;
      const opener = document.createElement('button');
      opener.textContent = 'Open SPS';
      document.body.appendChild(opener);
      opener.focus();

      const modal = new MockSpsModal({ onClose: () => { closes += 1; } });
      document.body.appendChild(modal.el);
      try {
        modal.open();
        assert.equal(modal.isOpen(), true);

        // Drag starting inside dialog card and releasing on backdrop must not close
        const card = modal.el.querySelector('.sps-card')!;
        card.dispatchEvent(asEvent(new window.MouseEvent('mousedown', { bubbles: true, button: 0 })));
        modal.el.dispatchEvent(asEvent(new window.MouseEvent('mouseup', { bubbles: true, button: 0 })));
        modal.el.dispatchEvent(asEvent(new window.MouseEvent('click', { bubbles: true, button: 0 })));
        assert.equal(modal.isOpen(), true, 'drag from card to backdrop must not close modal');

        // Direct backdrop click closes
        modal.el.dispatchEvent(asEvent(new window.MouseEvent('mousedown', { bubbles: true, button: 0 })));
        modal.el.dispatchEvent(asEvent(new window.MouseEvent('mouseup', { bubbles: true, button: 0 })));
        modal.el.dispatchEvent(asEvent(new window.MouseEvent('click', { bubbles: true, button: 0 })));
        assert.equal(modal.isOpen(), false);
        assert.equal(closes, 1);

        // Re-open and close via Escape key
        modal.open();
        document.dispatchEvent(asEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
        assert.equal(modal.isOpen(), false);
        assert.equal(closes, 2);

        // Repeated close is idempotent
        modal.close();
        assert.equal(closes, 2);
      } finally {
        modal.destroy();
        globalThis.fetch = origFetch;
        unpatch();
      }
    });
  });

  it('aborts in-flight requests on close, ignores stale responses, and guards destroyed state', async () => {
    await withDom(async ({ window, document }) => {
      const unpatch = patchCanvasInDom(window);
      const { FakeRO, instances } = makeFakeResizeObserver();
      const origRO = globalThis.ResizeObserver;
      const origFetch = globalThis.fetch;
      globalThis.ResizeObserver = FakeRO as unknown as typeof ResizeObserver;

      const signals: Record<string, AbortSignal[]> = { mock: [], ssp: [], bench: [], exp: [] };
      const mock1 = deferred<Response>();
      const bench1 = deferred<Response>();
      const exp1 = deferred<Response>();
      const notifications: Array<[string, string | undefined]> = [];

      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const sig = init?.signal;
        if (url.includes('/api/sps/mock-image')) {
          if (sig) signals.mock.push(sig);
          return mock1.promise;
        }
        if (url.includes('/api/sps/benchmarks')) {
          if (sig) signals.bench.push(sig);
          return bench1.promise;
        }
        if (url.includes('/api/sps/export')) {
          if (sig) signals.exp.push(sig);
          return exp1.promise;
        }
        if (sig) signals.ssp.push(sig);
        return new Promise<Response>(() => {});
      }) as typeof fetch;

      const modal = new MockSpsModal({
        onNotify: (msg, sub) => notifications.push([msg, sub]),
      });
      document.body.appendChild(modal.el);
      try {
        modal.open();
        modal.el.querySelector<HTMLButtonElement>('[data-action="export-csv"]')?.click();
        assert.equal(signals.mock.length, 1);
        assert.equal(signals.ssp.length, 1);
        assert.equal(signals.bench.length, 1);
        assert.equal(signals.exp.length, 1);

        modal.close({ silent: true });
        assert.equal(signals.mock[0].aborted, true);
        assert.equal(signals.ssp[0].aborted, true);
        assert.equal(signals.bench[0].aborted, true);
        assert.equal(signals.exp[0].aborted, true);
        assert.ok(instances[0].disconnected >= 1);

        // Stale resolutions after close must not mutate status or fire notifications
        const statusEl = modal.el.querySelector('[data-slot="status"]')!;
        const beforeStatus = statusEl.textContent;
        mock1.resolve(makeJsonResponse(makeSpsResult({ preset_label: 'STALE_MOCK' })));
        bench1.resolve(makeJsonResponse(makeSpsBenchmarks()));
        exp1.resolve(makeJsonResponse({ filename: 'stale.csv', content: 'a,b\n1,2' }));
        await flushAsync(20);
        assert.equal(statusEl.textContent, beforeStatus);
        assert.equal(notifications.length, 0);

        modal.destroy();
        assert.equal(modal.el.isConnected, false);
        modal.open();
        assert.equal(modal.isOpen(), false, 'destroyed modal must refuse open()');
        modal.destroy();
      } finally {
        globalThis.fetch = origFetch;
        globalThis.ResizeObserver = origRO;
        unpatch();
      }
    });
  });

  it('clamps numeric sliders, ignores invalid presets/telescopes, and escapes script payloads', async () => {
    await withDom(async ({ window, document }) => {
      const unpatch = patchCanvasInDom(window);
      const origFetch = globalThis.fetch;
      const payloads: Array<Record<string, unknown>> = [];
      const xss = makeScriptPayload('script');
      let failMock = false;
      let badExport = false;
      const notifications: Array<[string, string | undefined]> = [];

      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/api/sps/mock-image')) {
          payloads.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
          if (failMock) return makeJsonResponse({ error: `boom\n${xss}` }, false, 500);
          return makeJsonResponse(
            makeSpsResult({
              preset_label: xss,
              image_size: 999999,
              photometry: {
                band_names: [xss, 'F200W', 'F444W'],
                lambda_eff_um: [Number.NaN, 2.0, 4.4],
                ab_mag_observed: [Number.POSITIVE_INFINITY, 18.2, 17.8],
                ab_mag_intrinsic: [18.9, Number.NaN, 17.7],
                dust_attenuation_mag: [0.5, Number.NaN, 0.1],
                color_bg_obs: Number.NaN,
                color_gr_obs: Number.NaN,
                re_kpc: Number.NaN,
                re_arcsec: Number.NaN,
                mu_e_mag_arcsec2: Number.NaN,
                peak_snr: Number.POSITIVE_INFINITY,
                psf_fwhm_arcsec: Number.NaN,
                psf_fwhm_px: Number.NaN,
                fov_kpc: 0,
                fov_arcsec: 0,
                pixel_scale_arcsec: 0,
              },
              indices_attenuated: {
                dn4000: Number.NaN,
                hdelta_a: Number.POSITIVE_INFINITY,
                hbeta: null,
                mg_b: undefined,
                fe5270: Number.NaN,
                fe5335: Number.NaN,
                fe_mean: Number.NaN,
                mg_fe_prime: Number.NaN,
                spectral_class: xss,
              },
              indices_intrinsic: {
                dn4000: Number.NaN,
                hdelta_a: Number.NaN,
                hbeta: Number.NaN,
                mg_b: Number.NaN,
                fe5270: Number.NaN,
                fe5335: Number.NaN,
                fe_mean: Number.NaN,
                mg_fe_prime: Number.NaN,
                spectral_class: xss,
              },
              spectrum: [
                { wavelength_a: 4000, f_lambda_intrinsic: Number.NaN, f_lambda_attenuated: Number.POSITIVE_INFINITY, transmission: 0.5 },
              ],
              radial_bins: [
                {
                  r_kpc: 1,
                  r_over_re: Number.NaN,
                  mass_weighted_age_gyr: Number.NaN,
                  light_weighted_age_gyr: Number.POSITIVE_INFINITY,
                  fe_h: Number.NaN,
                  dn4000: Number.NaN,
                  hdelta_a: Number.NaN,
                  mg_b: Number.NaN,
                  mg_fe_prime: Number.NaN,
                  av_mag: Number.NaN,
                  mu_mid_mag_arcsec2: Number.NaN,
                  star_count: 0,
                },
              ],
              spaxels: [
                { r_over_re: Number.NaN, dn4000: Number.NaN, hdelta_a: Number.NaN, hbeta: Number.NaN, mg_fe_prime: Number.NaN, age_gyr: Number.NaN, fe_h: Number.NaN },
              ],
              sfh_bins: [
                { lookback_gyr: Number.NaN, dt_gyr: Number.NaN, sfr_msun_yr: Number.POSITIVE_INFINITY, mass_fraction: Number.NaN, cumulative_mass_frac: Number.NaN },
              ],
              t50_gyr: Number.NaN,
              t90_gyr: Number.POSITIVE_INFINITY,
            }),
          );
        }
        if (url.includes('/api/sps/benchmarks')) {
          return makeJsonResponse(
            makeSpsBenchmarks({
              manga_califa_gradients: [
                {
                  survey: xss,
                  population: xss,
                  grad_log_age_per_re: Number.NaN,
                  grad_log_age_err: Number.POSITIVE_INFINITY,
                  grad_feh_per_re: Number.NaN,
                  grad_feh_err: Number.NaN,
                  dn4000_re0: Number.NaN,
                  dn4000_re1: Number.NaN,
                  citation: xss,
                },
              ],
            }),
          );
        }
        if (url.includes('/api/sps/export')) {
          if (badExport) return makeJsonResponse({ filename: 123, content: null });
          return makeJsonResponse({ filename: 'test.csv', content: 'a,b\n1,2\n' });
        }
        return makeJsonResponse(makeSspResult());
      }) as typeof fetch;

      const modal = new MockSpsModal({
        onNotify: (m, s) => notifications.push([m, s]),
      });
      document.body.appendChild(modal.el);
      try {
        modal.open();
        await flushAsync(25);

        // Zero injected script elements and no NaN/Infinity leaked in KPI or tables
        assert.equal(modal.el.querySelectorAll('script').length, 0);
        const bodyText = modal.el.textContent ?? '';
        assert.doesNotMatch(bodyText, /\bNaN\b|\bInfinity\b/);

        // Switch through all tabs with NaN/Inf/oversized image payloads
        for (const t of ['imaging', 'spectrum', 'kauffmann', 'gradients'] as const) {
          modal.el.querySelector<HTMLButtonElement>(`[data-tab="${t}"]`)?.click();
          await flushAsync(10);
        }

        // Invalid preset/telescope values ignored
        const presetSel = modal.el.querySelector<HTMLSelectElement>('[data-slot="preset-select"]')!;
        const optBad = document.createElement('option');
        optBad.value = 'constructor';
        presetSel.appendChild(optBad);
        presetSel.value = 'constructor';
        const beforeCount = payloads.length;
        presetSel.dispatchEvent(asEvent(new window.Event('change', { bubbles: true })));
        await flushAsync(15);
        assert.equal(payloads.length, beforeCount, 'invalid preset key must be ignored');

        // Out-of-bounds slider values are clamped
        const zSlider = modal.el.querySelector<HTMLInputElement>('[data-slider="z"]')!;
        zSlider.value = '999';
        zSlider.dispatchEvent(asEvent(new window.Event('input', { bubbles: true })));
        assert.equal(modal.el.querySelector('[data-val="z"]')?.textContent, '4.50');

        // Trigger HTTP 500 error with script payload + newline
        failMock = true;
        const telSel = modal.el.querySelector<HTMLSelectElement>('[data-slot="telescope-select"]')!;
        telSel.value = 'rubin_lsst';
        telSel.dispatchEvent(asEvent(new window.Event('change', { bubbles: true })));
        await flushAsync(25);
        const statusTxt = modal.el.querySelector('[data-slot="status"]')?.textContent ?? '';
        assert.match(statusTxt, /^Error: boom /);
        assert.ok(!statusTxt.includes('\n'), 'error status should strip newlines');
        assert.equal(modal.el.querySelectorAll('script').length, 0);

        // Malformed export payload reports failure instead of downloading garbage
        badExport = true;
        modal.el.querySelector<HTMLButtonElement>('[data-action="export-csv"]')?.click();
        await flushAsync(20);
        assert.equal(notifications[notifications.length - 1]?.[0], 'SPS Export Failed');
      } finally {
        modal.destroy();
        globalThis.fetch = origFetch;
        unpatch();
      }
    });
  });

  it('handles non-Error rejections safely in refreshMockImage and refreshSspComparator', async () => {
    await withDom(async ({ window, document }) => {
      const unpatch = patchCanvasInDom(window);
      const origFetch = globalThis.fetch;
      globalThis.fetch = (async () => {
        throw null;
      }) as typeof fetch;

      const modal = new MockSpsModal();
      document.body.appendChild(modal.el);
      try {
        modal.open();
        await flushAsync(25);
        const statusTxt = modal.el.querySelector('[data-slot="status"]')?.textContent ?? '';
        assert.match(statusTxt, /(?:Error|SSP comparator error): Unknown error/);
      } finally {
        modal.destroy();
        globalThis.fetch = origFetch;
        unpatch();
      }
    });
  });
});

const AGES_NOTE = 'Star ages not recorded, 5 billion years assumed';

/** Every text drawn on any canvas while `run` works. */
async function drawnText(run: (dom: { window: unknown; document: Document; texts: string[] }) => Promise<void>): Promise<string> {
  const texts: string[] = [];
  await withDom(async ({ window, document }) => {
    const unpatch = patchCanvasInDom(window);
    const proto = (window as { HTMLCanvasElement: { prototype: { getContext: (id: string) => unknown } } }).HTMLCanvasElement.prototype;
    const ctx = { ...makeMockCanvas2d(), fillText: (t: string) => void texts.push(t) };
    proto.getContext = () => ctx;
    const origFetch = globalThis.fetch;
    try {
      await run({ window, document, texts });
    } finally {
      globalThis.fetch = origFetch;
      unpatch();
    }
  });
  return texts.join('\n');
}

describe('star ages that the file does not record', () => {
  for (const assumed of [true, false]) {
    it(`mock image ${assumed ? 'names the assumed age and shows no age' : 'is unchanged when ages are recorded'}`, async () => {
      const text = await drawnText(async ({ document, texts }) => {
        const result = makeSpsResult(assumed ? { star_ages_note: AGES_NOTE } : {}) as unknown as Record<string, unknown> & { radial_bins: Record<string, unknown>[] };
        if (assumed) for (const part of [result, ...result.radial_bins]) {
          delete part.mass_weighted_age_gyr;
          delete part.light_weighted_age_gyr;
        }
        globalThis.fetch = (async (input: RequestInfo | URL) =>
          makeJsonResponse(String(input).includes('mock-image') ? result : String(input).includes('benchmarks') ? makeSpsBenchmarks() : makeSspResult())) as typeof fetch;
        const modal = new MockSpsModal();
        document.body.appendChild(modal.el);
        try {
          modal.open();
          await new Promise((r) => setTimeout(r, 60));
          const strip = modal.el.querySelector('.sps-kpi-strip')!.textContent!;
          assert.equal(strip.includes(AGES_NOTE), assumed);
          assert.equal(strip.includes('4.20 Gyr'), !assumed);
          assert.equal(strip.includes('-- / --'), assumed);
          assert.equal(texts.includes(AGES_NOTE), assumed, 'the image');
          texts.length = 0;
          modal.el.querySelector<HTMLButtonElement>('[data-tab="gradients"]')!.click();
          await new Promise((r) => setTimeout(r, 60));
        } finally {
          modal.destroy();
        }
      });
      assert.equal(text.includes(AGES_NOTE), assumed, 'the legend of the radial plot');
      assert.equal(text.includes('Light-Weighted Age'), !assumed);
      assert.equal(text.includes('[Fe/H] (right axis)'), true);
    });

    it(`morphology colours ${assumed ? 'name the assumed age' : 'are unchanged when ages are recorded'}`, async () => {
      const base = makeMorphPayload();
      const m = assumed ? makeMorphPayload({ photometry: { ...base.photometry, star_ages_note: AGES_NOTE } }) : base;
      assert.equal(buildMorphEnvCsv(m, null).includes(AGES_NOTE), assumed);
      const text = await drawnText(async ({ document }) => {
        globalThis.fetch = (async (input: RequestInfo | URL) =>
          makeJsonResponse(String(input).includes('morphology') ? m : makeEnvPayload())) as typeof fetch;
        const modal = new MorphEnvModal();
        document.body.appendChild(modal.el);
        try {
          modal.open();
          await new Promise((r) => setTimeout(r, 60));
          assert.equal(modal.el.querySelector('[data-slot="me-uvj-canvas"]')!.getAttribute('aria-label')!.includes(AGES_NOTE), assumed);
        } finally {
          modal.destroy();
        }
      });
      assert.equal(text.includes(AGES_NOTE), assumed);
    });
  }
});

describe('MorphEnvModal hardening', () => {
  it('buildMorphEnvCsv handles partial/null sub-objects and non-finite numbers safely', () => {
    const csv = buildMorphEnvCsv(
      { source_label: 'x' } as unknown as MorphologyAnalysisResponse,
      { halo_class: 'node', halo_eigenvalues: null } as unknown as EnvironmentAnalysisResponse,
    );
    assert.ok(csv.startsWith('metric,value,unit\n'));
    assert.doesNotMatch(csv, /NaN|Infinity|undefined/);
  });

  it('ensureMorphEnvStyles is idempotent and safe in DOM', async () => {
    await withDom(async ({ document }) => {
      ensureMorphEnvStyles();
      ensureMorphEnvStyles();
      assert.equal(document.querySelectorAll('#cgs-morph-env-styles').length, 1);
    });
  });

  it('closes on Escape and direct backdrop click, not drag-to-backdrop release', async () => {
    await withDom(async ({ window, document }) => {
      const unpatch = patchCanvasInDom(window);
      const origFetch = globalThis.fetch;
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/api/analysis/morphology')) return makeJsonResponse(makeMorphPayload());
        return makeJsonResponse(makeEnvPayload());
      }) as typeof fetch;

      let closes = 0;
      const modal = new MorphEnvModal({ onClose: () => { closes += 1; } });
      document.body.appendChild(modal.el);
      try {
        modal.open();
        await flushAsync(20);
        assert.equal(modal.isOpen(), true);
        assert.equal(modal.el.querySelector('.me-header-icon')?.getAttribute('aria-hidden'), 'true');

        // Drag starting inside card to backdrop does not close
        const card = modal.el.querySelector('.me-card')!;
        card.dispatchEvent(asEvent(new window.MouseEvent('mousedown', { bubbles: true, button: 0 })));
        modal.el.dispatchEvent(asEvent(new window.MouseEvent('mouseup', { bubbles: true, button: 0 })));
        modal.el.dispatchEvent(asEvent(new window.MouseEvent('click', { bubbles: true, button: 0 })));
        assert.equal(modal.isOpen(), true);

        // Escape closes
        document.dispatchEvent(asEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
        assert.equal(modal.isOpen(), false);
        assert.equal(closes, 1);

        // Direct backdrop click closes
        modal.open();
        modal.el.dispatchEvent(asEvent(new window.MouseEvent('mousedown', { bubbles: true, button: 0 })));
        modal.el.dispatchEvent(asEvent(new window.MouseEvent('mouseup', { bubbles: true, button: 0 })));
        modal.el.dispatchEvent(asEvent(new window.MouseEvent('click', { bubbles: true, button: 0 })));
        assert.equal(modal.isOpen(), false);
        assert.equal(closes, 2);
      } finally {
        modal.destroy();
        globalThis.fetch = origFetch;
        unpatch();
      }
    });
  });

  it('prevents stale responses after close and overlapping preset/view races', async () => {
    await withDom(async ({ window, document }) => {
      const unpatch = patchCanvasInDom(window);
      const { FakeRO, instances } = makeFakeResizeObserver();
      const origRO = globalThis.ResizeObserver;
      const origFetch = globalThis.fetch;
      globalThis.ResizeObserver = FakeRO as unknown as typeof ResizeObserver;

      const morphReqs: Array<Deferred<Response>> = [];
      const envReqs: Array<Deferred<Response>> = [];
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        const d = deferred<Response>();
        if (url.includes('/api/analysis/morphology')) {
          morphReqs.push(d);
        } else {
          envReqs.push(d);
        }
        return d.promise;
      }) as typeof fetch;

      const modal = new MorphEnvModal();
      document.body.appendChild(modal.el);
      try {
        modal.open();
        assert.equal(morphReqs.length, 1);
        assert.equal(envReqs.length, 1);

        // Click edge_on while initial load is still pending — must NOT be dropped!
        modal.el.querySelector<HTMLButtonElement>('[data-me-view="edge_on"]')?.click();
        assert.equal(morphReqs.length, 2, 'edge-on click must trigger a fresh morphology fetch');

        // Resolve newer view first, then stale initial request
        morphReqs[1].resolve(makeJsonResponse(makeMorphPayload({ source_label: 'EDGE_NEW' })));
        await flushAsync(15);
        morphReqs[0].resolve(makeJsonResponse(makeMorphPayload({ source_label: 'FACE_STALE' })));
        envReqs[0].resolve(makeJsonResponse(makeEnvPayload()));
        await flushAsync(20);
        assert.match(modal.el.querySelector('[data-slot="me-subtitle"]')?.textContent ?? '', /EDGE_NEW/);

        // Switch preset and close before resolution — stale response must not overwrite subtitle
        modal.el.querySelector<HTMLButtonElement>('[data-me-preset="major_merger"]')?.click();
        assert.equal(morphReqs.length, 3);
        assert.equal(envReqs.length, 2);
        modal.close({ silent: true });
        assert.ok(instances[0].disconnected >= 1);

        const beforeClose = modal.el.querySelector('[data-slot="me-subtitle"]')?.textContent;
        morphReqs[2].resolve(makeJsonResponse(makeMorphPayload({ source_label: 'AFTER_CLOSE' })));
        envReqs[1].resolve(makeJsonResponse(makeEnvPayload()));
        await flushAsync(20);
        assert.equal(modal.el.querySelector('[data-slot="me-subtitle"]')?.textContent, beforeClose);

        // Reopen, trigger view switch, resolve newer morph, then reject earlier refreshData()
        modal.open();
        assert.equal(morphReqs.length, 4);
        assert.equal(envReqs.length, 3);
        modal.el.querySelector<HTMLButtonElement>('[data-me-view="face_on"]')?.click();
        assert.equal(morphReqs.length, 5);
        morphReqs[4].resolve(makeJsonResponse(makeMorphPayload({ source_label: 'NEWER_VIEW' })));
        await flushAsync(15);
        assert.match(modal.el.querySelector('[data-slot="me-subtitle"]')?.textContent ?? '', /NEWER_VIEW/);
        envReqs[2].reject(new Error('stale env failure'));
        morphReqs[3].resolve(makeJsonResponse(makeMorphPayload({ source_label: 'OLDER_PRESET' })));
        await flushAsync(20);
        assert.match(modal.el.querySelector('[data-slot="me-subtitle"]')?.textContent ?? '', /NEWER_VIEW/);

        modal.destroy();
        assert.equal(modal.el.isConnected, false);
        modal.open();
        assert.equal(modal.isOpen(), false);
        modal.destroy();
      } finally {
        globalThis.fetch = origFetch;
        globalThis.ResizeObserver = origRO;
        unpatch();
      }
    });
  });

  it('survives missing ResizeObserver, invalid base64, NaN/Inf/XSS payloads, and bad hover events', async () => {
    await withDom(async ({ window, document }) => {
      const unpatch = patchCanvasInDom(window);
      const origRO = globalThis.ResizeObserver;
      const origFetch = globalThis.fetch;
      const origGet = store.get.bind(store);
      (globalThis as Record<string, unknown>).ResizeObserver = undefined;
      store.get = () => ({ ...origGet(), activeObject: { ...origGet().activeObject, id: null as unknown as string } });

      const xss = makeScriptPayload('script');
      let failNext = false;
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        if (failNext) throw `bad\n${xss}`;
        const url = String(input);
        if (url.includes('/api/analysis/morphology')) {
          return makeJsonResponse(
            makeMorphPayload({
              source_label: xss,
              population_source: xss,
              image_source: xss,
              cutout_size: 999999,
              fov_kpc: 0,
              cutout_rgb_base64: '!!!not-valid-base64!!!',
              metrics: {
                r_half_px: Number.NaN,
                r_half_kpc: Number.NaN,
                r_petrosian_px: Number.POSITIVE_INFINITY,
                r_petrosian_kpc: Number.NaN,
                concentration_c: Number.NaN,
                asymmetry_a: Number.NaN,
                smoothness_s: Number.NaN,
                gini: Number.NaN,
                m20: Number.NaN,
                s_g_m20: Number.NaN,
                is_merger: false,
                centroid_x_px: Number.NaN,
                centroid_y_px: Number.NaN,
                ellipticity: Number.NaN,
                position_angle_deg: Number.NaN,
                morph_locus: xss,
                sersic: {
                  r_kpc: [Number.NaN, 1.0, 2.0],
                  mu_r: [Number.NaN, 20.0, Number.POSITIVE_INFINITY],
                  sersic_model_mu: [19.0, Number.NaN, 22.0],
                  sersic_n: Number.NaN,
                  mu_e: Number.NaN,
                  r_e_kpc: Number.NaN,
                  rms_residual_mag: Number.NaN,
                },
              },
              photometry: {
                m_r_abs: Number.NaN,
                g_minus_r: Number.NaN,
                u_minus_v: Number.NaN,
                v_minus_j: Number.NaN,
                av_dust_mag: Number.NaN,
                is_quiescent_uvj: false,
                uvj_class: xss,
                source_label: xss,
              },
              population: [
                {
                  id: 1,
                  gini: Number.NaN,
                  m20: Number.NaN,
                  u_minus_v: Number.NaN,
                  v_minus_j: Number.NaN,
                  m_r_abs: Number.NaN,
                  g_minus_r: Number.NaN,
                  sersic_n: Number.NaN,
                  is_quiescent: false,
                  is_merger: false,
                },
              ],
            }),
          );
        }
        return makeJsonResponse(
          makeEnvPayload({
            grid_n: 2,
            box_size_mpc: Number.NaN,
            smoothing_mpc: Number.NaN,
            halo_class: 'injected evil-class' as EnvironmentAnalysisResponse['halo_class'],
            halo_class_label: xss,
            halo_eigenvalues: null as unknown as [number, number, number],
            halo_shear_qr: Number.NaN,
            halo_slice_xy: [Number.NaN, Number.NaN],
            fractions: {
              f_vol_node: Number.NaN,
              f_vol_filament: 5.0,
              f_vol_sheet: -2.0,
              f_vol_void: Number.POSITIVE_INFINITY,
              f_mass_node: Number.NaN,
              f_mass_filament: Number.NaN,
              f_mass_sheet: Number.NaN,
              f_mass_void: Number.NaN,
            },
            slice_classes: [-5, 99, Number.NaN, 1],
            slice_log_one_plus_delta: [Number.NaN, Number.POSITIVE_INFINITY, -1, 0],
            disperse: {
              d_skel_mpc_h: Number.NaN,
              d_node_mpc_h: Number.NaN,
              d_saddle_1_mpc_h: Number.NaN,
              d_saddle_2_mpc_h: null,
              d_minima_mpc_h: Number.NaN,
              delta_5: Number.NaN,
              subhalo_id: null,
              from_catalog: false,
              source_label: xss,
            },
          }),
        );
      }) as typeof fetch;

      const modal = new MorphEnvModal();
      document.body.appendChild(modal.el);
      try {
        modal.open();
        await flushAsync(30);

        // Zero injected script elements, allowlisted class on tweb badge, clamped bar widths
        assert.equal(modal.el.querySelectorAll('script').length, 0);
        const twebBadge = modal.el.querySelector('[data-slot="me-tweb-badge"]')!;
        assert.equal(twebBadge.className, 'me-pill is-void');
        const barSpans = modal.el.querySelectorAll<HTMLElement>('.me-bar-track span');
        barSpans.forEach((s) => {
          const w = s.style.width;
          assert.doesNotMatch(w, /NaN|Infinity|-/);
          assert.ok(parseFloat(w) >= 0 && parseFloat(w) <= 100);
        });
        assert.doesNotMatch(modal.el.textContent ?? '', /\bNaN\b|\bInfinity\b/);

        // Switch photometry mode to CMD and dispatch hover events including non-finite coordinates
        modal.el.querySelector<HTMLButtonElement>('[data-me-phot="cmd"]')?.click();
        const gini = modal.el.querySelector<HTMLCanvasElement>('[data-slot="me-gini-canvas"]')!;
        const uvj = modal.el.querySelector<HTMLCanvasElement>('[data-slot="me-uvj-canvas"]')!;
        gini.dispatchEvent(asEvent(new window.MouseEvent('mousemove', { clientX: 50, clientY: 50 })));
        uvj.dispatchEvent(asEvent(new window.MouseEvent('mousemove', { clientX: 50, clientY: 50 })));
        gini.dispatchEvent(asEvent(new window.MouseEvent('mouseleave')));
        uvj.dispatchEvent(asEvent(new window.MouseEvent('mouseleave')));

        // Export PNG and CSV without leaving stray anchor elements
        const beforeAnchors = document.body.querySelectorAll('a').length;
        modal.el.querySelector<HTMLButtonElement>('[data-me-export-png]')?.click();
        assert.equal(document.body.querySelectorAll('a').length, beforeAnchors);

        // Safe error rendering on non-Error throw containing newline + script tag
        failNext = true;
        modal.el.querySelector<HTMLButtonElement>('[data-me-preset="spiral_disk"]')?.click();
        await flushAsync(25);
        const errSub = modal.el.querySelector('[data-slot="me-subtitle"]')?.textContent ?? '';
        assert.match(errSub, /^Error: bad /);
        assert.ok(!errSub.includes('\n'));
        assert.equal(modal.el.querySelectorAll('script').length, 0);
      } finally {
        modal.destroy();
        store.get = origGet;
        globalThis.fetch = origFetch;
        globalThis.ResizeObserver = origRO;
        unpatch();
      }
    });
  });

  it('exportCsv and exportPng are safe before data loads and ignore invalid toggle values', async () => {
    await withDom(async ({ window, document }) => {
      const unpatch = patchCanvasInDom(window);
      const modal = new MorphEnvModal();
      document.body.appendChild(modal.el);
      try {
        modal.el.querySelector<HTMLButtonElement>('[data-me-export-csv]')?.click();
        modal.el.querySelector<HTMLButtonElement>('[data-me-export-png]')?.click();

        const btn = modal.el.querySelector<HTMLButtonElement>('[data-me-preset="spiral_disk"]')!;
        btn.dataset.mePreset = 'invalid_preset';
        btn.click();
        assert.equal(modal.isOpen(), false);
      } finally {
        modal.destroy();
        unpatch();
      }
    });
  });
});
