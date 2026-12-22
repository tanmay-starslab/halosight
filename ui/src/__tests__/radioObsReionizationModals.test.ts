import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  RadioObservatoryModal,
  type RadioSourceId,
} from '../components/RadioObservatoryModal';
import {
  ReionizationModal,
  type ReionizationPresetId,
  type ReionizationTabId,
} from '../components/ReionizationModal';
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
    blob: async () => new Blob([typeof body === 'string' ? body : 'FITS'], { type: 'application/octet-stream' }),
  } as unknown as Response;
}

function makeMockCanvas2d(opts: { omitRoundRect?: boolean } = {}): CanvasRenderingContext2D {
  const noop = () => {};
  const grad = { addColorStop: noop };
  const ctx: Record<string, unknown> = {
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
    createLinearGradient: () => grad,
    measureText: (txt: string) => ({ width: txt.length * 6 }),
    createImageData: (w: number, h: number) => ({
      width: w,
      height: h,
      data: new Uint8ClampedArray(Math.max(0, w * h * 4)),
    }),
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    lineCap: 'butt',
    font: '',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    globalAlpha: 1,
    imageSmoothingEnabled: true,
    shadowColor: '',
    shadowBlur: 0,
  };
  if (!opts.omitRoundRect) {
    ctx.roundRect = noop;
  }
  return ctx as unknown as CanvasRenderingContext2D;
}

function patchCanvasInDom(win: unknown, opts: { omitRoundRect?: boolean } = {}): () => void {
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
    if (id === '2d') return makeMockCanvas2d(opts);
    return null;
  };
  proto.getBoundingClientRect = function getBoundingClientRect() {
    return {
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: 520,
      bottom: 360,
      width: 520,
      height: 360,
      toJSON: () => ({}),
    } as DOMRect;
  };
  return () => {
    proto.getContext = origGetContext;
    proto.getBoundingClientRect = origRect;
  };
}

function trackWindowKeydown(win: Window & typeof globalThis): { count: () => number; restore: () => void } {
  let count = 0;
  const origAdd = win.addEventListener.bind(win);
  const origRemove = win.removeEventListener.bind(win);
  const seen = new Set<EventListenerOrEventListenerObject>();
  win.addEventListener = ((type: string, fn: EventListenerOrEventListenerObject, opt?: unknown) => {
    if (type === 'keydown' && !seen.has(fn)) {
      seen.add(fn);
      count += 1;
    }
    return origAdd(type, fn, opt as boolean);
  }) as typeof win.addEventListener;
  win.removeEventListener = ((type: string, fn: EventListenerOrEventListenerObject, opt?: unknown) => {
    if (type === 'keydown' && seen.delete(fn)) {
      count -= 1;
    }
    return origRemove(type, fn, opt as boolean);
  }) as typeof win.removeEventListener;
  return {
    count: () => count,
    restore: () => {
      win.addEventListener = origAdd;
      win.removeEventListener = origRemove;
    },
  };
}

function makeSynchrotronPayload(overrides: Record<string, unknown> = {}) {
  const size = 4;
  const n = size * size;
  return {
    source: 'demo_cgm_disk',
    snapshot_name: 'demo',
    num_cells: n,
    band: 'vla_meerkat_1400mhz',
    band_label: '1.4 GHz VLA/MeerKAT',
    freq_mhz: 1400,
    wavelength_m: 0.214,
    cre_model: 'equip',
    p_index: 2.4,
    alpha_theory: -0.7,
    p0_intrinsic: 0.72,
    size,
    view: 'xy',
    half_extent_kpc: 50,
    pixel_scale_kpc: 25,
    distance_mpc: 20,
    beam_fwhm_arcsec: 1.5,
    beam_fwhm_kpc: 0.15,
    beam_fwhm_pix: 1.2,
    convolve_beam: true,
    has_bfield: true,
    redshift: 0.01,
    stokes_i_jy_beam: Array.from({ length: n }, (_, i) => (i + 1) * 1e-3),
    stokes_q_jy_beam: Array.from({ length: n }, () => 2e-4),
    stokes_u_jy_beam: Array.from({ length: n }, () => 1e-4),
    polarized_p_jy_beam: Array.from({ length: n }, () => 2.2e-4),
    f_pol: Array.from({ length: n }, () => 0.22),
    evpa_rad: Array.from({ length: n }, () => 0.4),
    psi_b_rad: Array.from({ length: n }, () => 1.97),
    brightness_temp_k: Array.from({ length: n }, () => 120),
    spectral_alpha: Array.from({ length: n }, () => -0.75),
    stokes_i_mjy_sr: Array.from({ length: n }, () => 5.0),
    peak_i_jy_beam: 0.016,
    peak_p_jy_beam: 0.0022,
    peak_tb_k: 420,
    total_flux_jy: 0.12,
    mean_fpol: 0.22,
    mean_fpol_150mhz: 0.08,
    mean_fpol_1400mhz: 0.22,
    mean_fpol_10ghz: 0.45,
    depolarization_ratio: 0.18,
    mean_alpha: -0.75,
    max_abs_rm_rad_m2: 140,
    quivers: [
      {
        x_norm: 0.5,
        y_norm: 0.5,
        psi_b_rad: 0.8,
        evpa_rad: 2.37,
        p_jy_beam: 0.002,
        f_pol: 0.22,
        i_jy_beam: 0.01,
      },
    ],
    elapsed_ms: 14.2,
    apj_latex: '',
    ...overrides,
  };
}

function makeHi21cmPayload(overrides: Record<string, unknown> = {}) {
  return {
    source: 'demo_cgm_disk',
    snapshot_name: 'demo',
    distance_mpc: 20,
    inclination_deg: 60,
    channel_width_kms: 5,
    sigma_turb_kms: 10,
    vel_kms: [-200, -100, 0, 100, 200],
    flux_mjy: [1, 18, 8, 17, 1],
    hi_mass_bin_msun: [1e7, 2e8, 1e8, 2e8, 1e7],
    peak_flux_mjy: 18,
    w50_kms: 240,
    w20_kms: 280,
    w50_v_left_kms: -120,
    w50_v_right_kms: 120,
    w20_v_left_kms: -140,
    w20_v_right_kms: 140,
    v_sys_kms: 0,
    s_int_jy_kms: 4.5,
    m_hi_input_msun: 1e9,
    m_hi_derived_msun: 1.02e9,
    v_flat_kms: 150,
    left_horn_v_kms: -100,
    left_horn_flux_mjy: 18,
    right_horn_v_kms: 100,
    right_horn_flux_mjy: 17,
    btfr: {
      m_star_msun: 1e10,
      m_hi_msun: 1e9,
      m_bar_msun: 1.1e10,
      log_mbar: 10.04,
      v_flat_kms: 150,
      log_vflat: 2.18,
      btfr_slope: 3.85,
      btfr_intercept: 1.85,
      btfr_scatter_dex: 0.12,
      expected_log_mbar: 10.24,
      delta_btfr_dex: -0.2,
      has_stars: true,
      sparc_points: [
        { name: 'NGC2403', v_flat_kms: 132, log_mbar: 9.8, morph: 'Scd' },
      ],
    },
    elapsed_ms: 8.1,
    csv: 'vel_kms,flux_mjy\n-200,1\n',
    ...overrides,
  };
}

function makeReionResult(overrides: Record<string, unknown> = {}) {
  return {
    preset_id: 'fiducial_jwst_planck',
    preset_name: 'JWST + Planck18 Fiducial',
    uvlf_model_id: 'schechter',
    uvlf_model_label: 'Schechter',
    f_esc: 0.165,
    f_esc_slope: 0,
    log10_xi_ion: 25.4,
    m_uv_lim: -13.0,
    c_hii_z6: 3.0,
    sigma_uv: 0.45,
    dust_scale: 1.0,
    f_x: 1.0,
    f_alpha: 1.0,
    z_25: 8.8,
    z_50: 7.7,
    z_75: 6.6,
    z_end_99: 5.5,
    delta_z_25_75: 2.2,
    tau_e: 0.0552,
    planck18_tau_e: 0.054,
    planck18_tau_e_err: 0.007,
    tau_e_planck_sigma: 0.17,
    x_hi_at_z6: 0.12,
    x_hi_at_z8: 0.58,
    x_hi_at_z10: 0.91,
    log10_rho_uv_z6: 26.2,
    log10_rho_uv_z12: 24.4,
    bright_z12_boost_dex: 0.35,
    t21_min_mk: -165.4,
    nu_min_mhz: 78.2,
    z_min_21cm: 17.2,
    t21_peak_emission_mk: 18.0,
    nu_peak_emission_mhz: 145.0,
    z_heating_transition: 12.1,
    z_lya_coupling: 22.0,
    chi2_xhi: 3.4,
    n_xhi_constraints: 10,
    chi2_uvlf_z12: 2.1,
    n_uvlf_z12_points: 6,
    chi2_tau_planck: 0.03,
    chi2_total: 5.53,
    history: [
      {
        z: 5.0,
        age_gyr: 1.18,
        q_hii: 1.0,
        x_hi: 0.0,
        log10_rho_uv: 26.3,
        sfrd_msun_yr_mpc3: 0.02,
        log10_n_dot_ion: 51.1,
        log10_n_dot_rec: 50.6,
        t_rec_gyr: 0.9,
        c_hii: 3.0,
        f_esc_z: 0.165,
        tau_e_cumulative: 0.03,
      },
      {
        z: 8.0,
        age_gyr: 0.64,
        q_hii: 0.42,
        x_hi: 0.58,
        log10_rho_uv: 25.5,
        sfrd_msun_yr_mpc3: 0.004,
        log10_n_dot_ion: 50.3,
        log10_n_dot_rec: 50.4,
        t_rec_gyr: 0.35,
        c_hii: 2.7,
        f_esc_z: 0.165,
        tau_e_cumulative: 0.0552,
      },
      {
        z: 12.0,
        age_gyr: 0.37,
        q_hii: 0.02,
        x_hi: 0.98,
        log10_rho_uv: 24.4,
        sfrd_msun_yr_mpc3: 0.0003,
        log10_n_dot_ion: 49.2,
        log10_n_dot_rec: 49.8,
        t_rec_gyr: 0.12,
        c_hii: 2.1,
        f_esc_z: 0.165,
        tau_e_cumulative: 0.0552,
      },
    ],
    uvlf_slices: [
      {
        z: 6,
        m_star: -21.1,
        log10_phi_star: -3.3,
        alpha_faint: -1.9,
        sigma_uv_eff: 0.45,
        log10_rho_uv: 26.2,
        sfrd_msun_yr_mpc3: 0.018,
        points: [
          { m_uv: -21.0, log10_phi_intrinsic: -3.4, log10_phi_observed: -3.5, log10_phi_no_burst: -3.6, a_uv_mag: 0.2 },
          { m_uv: -18.0, log10_phi_intrinsic: -2.1, log10_phi_observed: -2.2, log10_phi_no_burst: -2.3, a_uv_mag: 0.1 },
        ],
      },
      {
        z: 12,
        m_star: -19.8,
        log10_phi_star: -4.2,
        alpha_faint: -2.2,
        sigma_uv_eff: 0.45,
        log10_rho_uv: 24.4,
        sfrd_msun_yr_mpc3: 0.0003,
        points: [
          { m_uv: -20.0, log10_phi_intrinsic: -5.1, log10_phi_observed: -4.8, log10_phi_no_burst: -5.2, a_uv_mag: 0.05 },
          { m_uv: -17.0, log10_phi_intrinsic: -3.1, log10_phi_observed: -3.0, log10_phi_no_burst: -3.2, a_uv_mag: 0.02 },
        ],
      },
    ],
    global_21cm: [
      { nu_mhz: 50, z: 27.4, x_hi: 1.0, t_gamma_k: 77, t_k_k: 14, t_s_k: 38, x_c: 0.1, x_alpha: 1.5, delta_tb_mk: -90 },
      { nu_mhz: 78.2, z: 17.2, x_hi: 0.99, t_gamma_k: 50, t_k_k: 8, t_s_k: 10, x_c: 0.05, x_alpha: 12, delta_tb_mk: -165.4 },
      { nu_mhz: 145, z: 8.8, x_hi: 0.68, t_gamma_k: 27, t_k_k: 85, t_s_k: 75, x_c: 0.01, x_alpha: 20, delta_tb_mk: 18 },
    ],
    preset_comparison: [
      {
        preset_id: 'fiducial_jwst_planck',
        preset_name: 'JWST + Planck18 Fiducial',
        uvlf_model_id: 'schechter',
        f_esc: 0.165,
        log10_xi_ion: 25.4,
        sigma_uv: 0.45,
        f_x: 1.0,
        z_50: 7.7,
        delta_z: 2.2,
        tau_e: 0.0552,
        tau_planck_sigma: 0.17,
        t21_min_mk: -165.4,
        nu_min_mhz: 78.2,
        chi2_xhi: 3.4,
        chi2_uvlf_z12: 2.1,
        chi2_total: 5.53,
      },
      {
        preset_id: 'bursty_fire_z12',
        preset_name: 'FIRE-2 Bursty UV',
        uvlf_model_id: 'schechter',
        f_esc: 0.155,
        log10_xi_ion: 25.4,
        sigma_uv: 1.4,
        f_x: 1.2,
        z_50: 7.9,
        delta_z: 2.4,
        tau_e: 0.058,
        tau_planck_sigma: 0.57,
        t21_min_mk: -140.0,
        nu_min_mhz: 82.0,
        chi2_xhi: 3.0,
        chi2_uvlf_z12: 1.5,
        chi2_total: 4.8,
      },
    ],
    elapsed_ms: 11.4,
    ...overrides,
  };
}

function makeReionBenchmarks(overrides: Record<string, unknown> = {}) {
  return {
    presets: [],
    planck18_tau_e: 0.054,
    planck18_tau_e_err: 0.007,
    uvlf_points: [
      { z: 6, m_uv: -20.0, log10_phi: -3.2, err_lo: 0.1, err_hi: 0.1, survey: 'HST', reference: 'Bouwens+21' },
      { z: 12, m_uv: -19.5, log10_phi: -4.7, err_lo: 0.2, err_hi: 0.2, survey: 'JWST', reference: 'Harikane+23' },
    ],
    xhi_constraints: [
      { z: 5.9, x_hi: 0.06, err_lo: 0, err_hi: 0, is_upper_limit: true, is_lower_limit: false, probe: 'Dark Pixels', reference: 'McGreer+15' },
      { z: 7.5, x_hi: 0.55, err_lo: 0.15, err_hi: 0.15, is_upper_limit: false, is_lower_limit: false, probe: 'QSO Damping Wing', reference: 'Greig+17' },
      { z: 10.6, x_hi: 0.85, err_lo: 0, err_hi: 0, is_upper_limit: false, is_lower_limit: true, probe: 'JWST Ly-alpha', reference: 'Umeda+24' },
    ],
    radio_experiments: [
      { id: 'saras3', name: 'SARAS-3', nu_min_mhz: 55, nu_max_mhz: 85, noise_rms_mk: 15, status: 'Active', reference: 'Singh+22' },
      { id: 'reach', name: 'REACH', nu_min_mhz: 50, nu_max_mhz: 170, noise_rms_mk: 8, status: 'Commissioning', reference: 'de Lera Acedo+22' },
    ],
    ...overrides,
  };
}

describe('RadioObservatoryModal hardening', () => {
  it('mounts with ARIA dialog metadata, rejects invalid initialSource, and guards drag-unsafe backdrop clicks', async () => {
    await withDom(async ({ window, document }) => {
      const unpatch = patchCanvasInDom(window);
      const origFetch = globalThis.fetch;
      const origRaf = globalThis.requestAnimationFrame;
      globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
        cb(0);
        return 1;
      }) as typeof requestAnimationFrame;
      const seenSources: string[] = [];
      globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
        if (typeof init?.body === 'string') {
          const parsed = JSON.parse(init.body) as { source?: string };
          if (parsed.source) seenSources.push(parsed.source);
        }
        return makeJsonResponse(String(_url).includes('synchrotron') ? makeSynchrotronPayload() : makeHi21cmPayload());
      }) as typeof fetch;
      try {
        const modal = new RadioObservatoryModal();
        document.body.appendChild(modal.el);
        const dialog = modal.el.querySelector('[role="dialog"]');
        assert.ok(dialog, 'dialog role must be present');
        assert.equal(dialog.getAttribute('aria-modal'), 'true');
        assert.equal(dialog.getAttribute('aria-labelledby'), 'cgs-radio-obs-title');
        assert.equal(modal.el.getAttribute('aria-hidden'), 'true');
        assert.equal(modal.el.querySelector('[data-slot="ro-status"]')?.getAttribute('aria-live'), 'polite');
        assert.equal(modal.el.querySelector('[data-slot="ro-hi-kpi"]')?.getAttribute('aria-live'), 'polite');

        modal.open('invalid_source' as RadioSourceId);
        await flushAsync(15);
        assert.equal(modal.isOpen(), true);
        assert.equal(modal.el.getAttribute('aria-hidden'), 'false');
        assert.ok(seenSources.every((s) => s === 'demo_cgm_disk'), `expected fallback source, got ${seenSources.join(',')}`);

        // Drag starting inside dialog and releasing on backdrop must not close
        dialog.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true, button: 0 }) as unknown as Event);
        modal.el.dispatchEvent(new window.MouseEvent('pointerup', { bubbles: true, button: 0 }) as unknown as Event);
        modal.el.dispatchEvent(new window.MouseEvent('click', { bubbles: true, button: 0 }) as unknown as Event);
        assert.equal(modal.isOpen(), true, 'drag from dialog to backdrop must not close modal');

        // Clean backdrop click closes
        modal.el.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true, button: 0 }) as unknown as Event);
        modal.el.dispatchEvent(new window.MouseEvent('pointerup', { bubbles: true, button: 0 }) as unknown as Event);
        modal.el.dispatchEvent(new window.MouseEvent('click', { bubbles: true, button: 0 }) as unknown as Event);
        assert.equal(modal.isOpen(), false);
        modal.destroy();
      } finally {
        globalThis.fetch = origFetch;
        globalThis.requestAnimationFrame = origRaf;
        unpatch();
      }
    });
  });

  it('respects DS9 overlay and IME composition for Escape and detaches window keydown on close/destroy', async () => {
    await withDom(async ({ window, document }) => {
      const unpatch = patchCanvasInDom(window);
      const kd = trackWindowKeydown(window as unknown as Window & typeof globalThis);
      const origFetch = globalThis.fetch;
      globalThis.fetch = (async () => new Promise(() => {})) as typeof fetch;
      try {
        const modal = new RadioObservatoryModal();
        document.body.appendChild(modal.el);
        const beforeOpen = kd.count();
        modal.open();
        assert.equal(kd.count(), beforeOpen + 1, 'Escape listener should attach on open');

        // IME composing Escape must not close
        const imeEv = new window.KeyboardEvent('keydown', { key: 'Escape', cancelable: true, bubbles: true });
        Object.defineProperty(imeEv, 'isComposing', { value: true });
        window.dispatchEvent(imeEv);
        assert.equal(modal.isOpen(), true, 'composing Escape must not close modal');

        // DS9 overlay open: inspector handles Escape (closes DS9) while host modal stays open
        const ds9 = modal.el.querySelector('.obs2d-ds9-overlay') as HTMLElement | null;
        assert.ok(ds9, 'DS9 overlay should be mounted');
        ds9.classList.add('open');
        const directEv = new window.KeyboardEvent('keydown', { key: 'Escape', cancelable: true, bubbles: true });
        (modal as unknown as { onWindowKeyDown: (ev: KeyboardEvent) => void }).onWindowKeyDown(directEv as unknown as KeyboardEvent);
        assert.equal(directEv.defaultPrevented, false, 'host onWindowKeyDown must not consume Escape when DS9 overlay is open');
        assert.equal(modal.isOpen(), true);
        const ds9Ev = new window.KeyboardEvent('keydown', { key: 'Escape', cancelable: true, bubbles: true });
        window.dispatchEvent(ds9Ev);
        assert.equal(ds9.classList.contains('open'), false, 'inspector Escape handler must close DS9 overlay');
        assert.equal(modal.isOpen(), true, 'Escape with DS9 overlay open must not close host modal');

        // Stacked external modal overlay above RadioObservatoryModal must prevent closing on Escape
        const outerOverlay = document.createElement('div');
        outerOverlay.className = 'modal-backdrop open';
        document.body.appendChild(outerOverlay);
        const outerEv = new window.KeyboardEvent('keydown', { key: 'Escape', cancelable: true, bubbles: true });
        window.dispatchEvent(outerEv);
        assert.equal(outerEv.defaultPrevented, false, 'Escape must not be consumed when another modal overlay is open');
        assert.equal(modal.isOpen(), true, 'Escape with another open modal overlay must not close host modal');
        outerOverlay.remove();

        // Normal Escape closes and detaches keydown listener
        window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', cancelable: true, bubbles: true }));
        assert.equal(modal.isOpen(), false);
        assert.equal(kd.count(), beforeOpen, 'Escape listener must detach on close');

        // Reopen and idempotent destroy
        modal.open();
        assert.equal(kd.count(), beforeOpen + 1);
        modal.destroy();
        modal.destroy();
        assert.equal(kd.count(), 0, 'all Escape/inspector keydown listeners must detach on destroy');
        modal.open();
        assert.equal(modal.isOpen(), false, 'destroyed modal must refuse to reopen');
      } finally {
        kd.restore();
        globalThis.fetch = origFetch;
        unpatch();
      }
    });
  });

  it('aborts in-flight synchrotron, HI 21 cm, and FITS requests on close, cancels debounce timers, and ignores stale responses', async () => {
    await withDom(async ({ window, document }) => {
      const unpatch = patchCanvasInDom(window);
      const origFetch = globalThis.fetch;
      const origRaf = globalThis.requestAnimationFrame;
      globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
        cb(0);
        return 1;
      }) as typeof requestAnimationFrame;

      const syncSignals: AbortSignal[] = [];
      const hiSignals: AbortSignal[] = [];
      const fitsSignals: AbortSignal[] = [];
      const sync1 = deferred<Response>();
      const sync2 = deferred<Response>();
      const hi1 = deferred<Response>();
      const notifications: Array<{ msg: string; sub?: string }> = [];

      globalThis.fetch = ((url: RequestInfo | URL, init?: RequestInit) => {
        const u = String(url);
        if (u.includes('/api/radio/synchrotron')) {
          if (init?.signal) syncSignals.push(init.signal);
          return syncSignals.length === 1 ? sync1.promise : sync2.promise;
        }
        if (u.includes('/api/radio/hi21cm')) {
          if (init?.signal) hiSignals.push(init.signal);
          return hi1.promise;
        }
        if (u.includes('/api/radio/fits')) {
          if (init?.signal) fitsSignals.push(init.signal);
          return new Promise(() => {});
        }
        return Promise.resolve(makeJsonResponse({}));
      }) as typeof fetch;

      try {
        const modal = new RadioObservatoryModal({
          onNotify: (msg, sub) => notifications.push({ msg, sub }),
        });
        document.body.appendChild(modal.el);
        modal.open();
        assert.equal(syncSignals.length, 1);
        assert.equal(hiSignals.length, 1);

        // Start a band switch to supersede sync1 with sync2
        const lofarBtn = modal.el.querySelector('[data-ro-band="lofar_150mhz"]') as HTMLButtonElement;
        lofarBtn.click();
        assert.equal(syncSignals[0].aborted, true, 'band change must abort prior synchrotron fetch');
        assert.equal(syncSignals.length, 2);

        // Resolve stale sync1 and confirm status is not overwritten by stale data
        sync1.resolve(makeJsonResponse(makeSynchrotronPayload({ band_label: 'STALE_BAND' })));
        sync2.resolve(makeJsonResponse(makeSynchrotronPayload({ band: 'lofar_150mhz', band_label: '150 MHz LOFAR' })));
        await flushAsync(15);
        assert.ok(modal.el.querySelector('[data-slot="ro-status"]')?.textContent?.includes('150 MHz LOFAR'));

        // Queue HI debounce timer and start FITS export, then close()
        const slider = modal.el.querySelector('[data-slot="ro-inc-slider"]') as HTMLInputElement;
        slider.value = '250';
        slider.dispatchEvent(new window.Event('input', { bubbles: true }) as unknown as Event);
        assert.equal(slider.value, '90', 'inclination slider must clamp >90 to 90');
        assert.equal(slider.getAttribute('aria-valuetext'), '90 degrees');

        const fitsBtn = modal.el.querySelector('[data-ro-download-fits]') as HTMLButtonElement;
        fitsBtn.click();
        assert.equal(fitsSignals.length, 1);
        assert.equal(fitsSignals[0].aborted, false);

        modal.close();
        assert.equal(hiSignals[0].aborted, true, 'close() must abort in-flight HI fetch');
        assert.equal(fitsSignals[0].aborted, true, 'close() must abort in-flight FITS export');
        assert.equal(fitsBtn.disabled, false, 'close() must re-enable FITS button');

        await flushAsync(70);
        assert.equal(hiSignals.length, 1, 'close() must cancel debounced HI timer');

        // Late resolution after close must not overwrite HI readout
        hi1.resolve(makeJsonResponse(makeHi21cmPayload()));
        await flushAsync(10);
        assert.equal(notifications.length, 0, 'aborted FITS export must not trigger failure notification');

        // Missing CSV notifies cleanly without throwing
        const csvBtn = modal.el.querySelector('[data-ro-export-csv]') as HTMLButtonElement;
        csvBtn.click();
        assert.equal(notifications.length, 1);
        assert.ok(notifications[0].msg.includes('not ready'));

        modal.destroy();
      } finally {
        globalThis.fetch = origFetch;
        globalThis.requestAnimationFrame = origRaf;
        unpatch();
      }
    });
  });

  it('rejects malformed payloads, guards NaN/Inf/missing fields & missing roundRect, and sanitizes XSS error text', async () => {
    await withDom(async ({ window, document }) => {
      const unpatch = patchCanvasInDom(window, { omitRoundRect: true });
      const origFetch = globalThis.fetch;
      const origRaf = globalThis.requestAnimationFrame;
      globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
        cb(0);
        return 1;
      }) as typeof requestAnimationFrame;

      const xssPayload = makeScriptPayload();
      const longErr = `${xssPayload}\n\t${'E'.repeat(300)}`;
      let phase = 0;

      globalThis.fetch = (async (url: RequestInfo | URL) => {
        const u = String(url);
        if (phase === 0) {
          return u.includes('synchrotron')
            ? makeJsonResponse(longErr, false, 500)
            : makeJsonResponse(longErr, false, 502);
        }
        if (phase === 1) {
          // Oversized / invalid map size and missing arrays
          return u.includes('synchrotron')
            ? makeJsonResponse({ size: 99999999, stokes_i_jy_beam: [] })
            : makeJsonResponse({ vel_kms: 'bad' });
        }
        // Phase 2: NaN / Infinity / empty arrays / missing btfr / missing quivers
        return u.includes('synchrotron')
          ? makeJsonResponse(
              makeSynchrotronPayload({
                band_label: xssPayload,
                freq_mhz: Number.NaN,
                wavelength_m: Number.POSITIVE_INFINITY,
                peak_i_jy_beam: Number.NaN,
                peak_p_jy_beam: Number.NaN,
                peak_tb_k: Number.POSITIVE_INFINITY,
                p0_intrinsic: Number.NaN,
                mean_fpol: Number.NaN,
                mean_fpol_150mhz: Number.NaN,
                mean_fpol_10ghz: Number.POSITIVE_INFINITY,
                depolarization_ratio: Number.NaN,
                mean_alpha: Number.NaN,
                max_abs_rm_rad_m2: Number.NaN,
                beam_fwhm_pix: Number.NaN,
                beam_fwhm_arcsec: Number.NaN,
                beam_fwhm_kpc: Number.NaN,
                half_extent_kpc: Number.NaN,
                elapsed_ms: Number.NaN,
                quivers: [{ x_norm: Number.NaN, y_norm: 0.5, psi_b_rad: 0, p_jy_beam: 1 }],
                stokes_i_jy_beam: [Number.NaN, Number.POSITIVE_INFINITY],
              }),
            )
          : makeJsonResponse(
              makeHi21cmPayload({
                vel_kms: [],
                flux_mjy: [],
                peak_flux_mjy: Number.NaN,
                w50_kms: Number.NaN,
                w20_kms: Number.POSITIVE_INFINITY,
                v_flat_kms: Number.NaN,
                s_int_jy_kms: Number.NaN,
                m_hi_derived_msun: -1,
                btfr: null,
              }),
            );
      }) as typeof fetch;

      try {
        const modal = new RadioObservatoryModal();
        document.body.appendChild(modal.el);
        modal.open();
        await flushAsync(20);

        const status0 = modal.el.querySelector('[data-slot="ro-status"]')?.textContent ?? '';
        assert.ok(status0.includes('Radio error:'), 'HTTP error should display Radio error');
        assert.ok(status0.length <= 210, `error text should be truncated, got len=${status0.length}`);
        assert.equal(modal.el.querySelectorAll('script').length, 0, 'error rendering must never inject script tag');

        phase = 1;
        const sel = modal.el.querySelector('[data-slot="ro-source"]') as HTMLSelectElement;
        sel.value = 'demo_icm_halo';
        sel.dispatchEvent(new window.Event('change', { bubbles: true }) as unknown as Event);
        await flushAsync(20);
        assert.ok(modal.el.querySelector('[data-slot="ro-status"]')?.textContent?.includes('Invalid synchrotron'));
        assert.ok(modal.el.querySelector('[data-slot="ro-hi-kpi"]')?.textContent?.includes('Invalid HI 21 cm'));

        phase = 2;
        sel.value = 'active';
        sel.dispatchEvent(new window.Event('change', { bubbles: true }) as unknown as Event);
        await flushAsync(20);

        const kpiText = modal.el.querySelector('[data-slot="ro-radio-kpi"]')?.textContent ?? '';
        const hiText = modal.el.querySelector('[data-slot="ro-hi-kpi"]')?.textContent ?? '';
        const badgeText = modal.el.querySelector('[data-slot="ro-btfr-badge"]')?.textContent ?? '';
        const readoutText = modal.el.querySelector('[data-slot="ro-map-readout"]')?.textContent ?? '';
        for (const [label, txt] of [
          ['radioKpi', kpiText],
          ['hiKpi', hiText],
          ['btfrBadge', badgeText],
          ['mapReadout', readoutText],
        ]) {
          assert.ok(!/\bNaN\b|\bInfinity\b/.test(txt), `${label} leaked NaN/Infinity: ${txt}`);
        }
        assert.equal(modal.el.querySelectorAll('script').length, 0, 'band_label must never inject script tag');

        // Non-finite pointer move should not crash or emit NaN readout
        const canvas = modal.el.querySelector('[data-slot="ro-map-canvas"]') as HTMLCanvasElement;
        canvas.dispatchEvent(new window.MouseEvent('pointermove', { clientX: 200, clientY: 160 }) as unknown as Event);
        assert.ok(!/\bNaN\b|\bInfinity\b/.test(modal.el.querySelector('[data-slot="ro-map-readout"]')?.textContent ?? ''));

        // Theme change redraws cleanly while open
        const prevTheme = store.get().theme;
        store.patch({ theme: prevTheme === 'dark' ? 'light' : 'dark' });
        store.patch({ theme: prevTheme });

        // Initial aria-valuetext must be populated on inclination slider
        const freshSlider = new RadioObservatoryModal().el.querySelector('[data-slot="ro-inc-slider"]') as HTMLInputElement;
        assert.equal(freshSlider.getAttribute('aria-valuetext'), '60 degrees');

        modal.destroy();
      } finally {
        globalThis.fetch = origFetch;
        globalThis.requestAnimationFrame = origRaf;
        unpatch();
      }
    });
  });

  it('prevents Infinity overflow for extreme finite radio metrics and half-extent values', async () => {
    await withDom(async ({ window, document }) => {
      const unpatch = patchCanvasInDom(window);
      const origFetch = globalThis.fetch;
      const origRaf = globalThis.requestAnimationFrame;
      globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
        cb(0);
        return 1;
      }) as typeof requestAnimationFrame;

      globalThis.fetch = (async (url: RequestInfo | URL) => {
        const u = String(url);
        if (u.includes('synchrotron')) {
          return makeJsonResponse(
            makeSynchrotronPayload({
              wavelength_m: 1e308,
              half_extent_kpc: 1e308,
              mean_fpol: 1e307,
              f_pol: [1e307, 1e307, 1e307, 1e307],
              size: 2,
              stokes_i_jy_beam: [1, 1, 1, 1],
              polarized_p_jy_beam: [1, 1, 1, 1],
              spectral_alpha: [-0.7, -0.7, -0.7, -0.7],
            }),
          );
        }
        return makeJsonResponse(makeHi21cmPayload());
      }) as typeof fetch;

      try {
        const modal = new RadioObservatoryModal();
        document.body.appendChild(modal.el);
        modal.open();
        await flushAsync(20);

        const readoutText = modal.el.querySelector('[data-slot="ro-map-readout"]')?.textContent ?? '';
        const kpiText = modal.el.querySelector('[data-slot="ro-radio-kpi"]')?.textContent ?? '';
        assert.ok(!/\bInfinity\b/.test(readoutText), `readout overflowed: ${readoutText}`);
        assert.ok(!/\bInfinity\b/.test(kpiText), `KPI overflowed: ${kpiText}`);

        const canvas = modal.el.querySelector('[data-slot="ro-map-canvas"]') as HTMLCanvasElement;
        canvas.dispatchEvent(new window.MouseEvent('pointermove', { clientX: 200, clientY: 160 }) as unknown as Event);
        const hoverReadout = modal.el.querySelector('[data-slot="ro-map-readout"]')?.textContent ?? '';
        assert.ok(!/\bInfinity\b/.test(hoverReadout), `hover readout overflowed: ${hoverReadout}`);
        modal.destroy();
      } finally {
        globalThis.fetch = origFetch;
        globalThis.requestAnimationFrame = origRaf;
        unpatch();
      }
    });
  });
});

describe('ReionizationModal hardening', () => {
  it('mounts with ARIA tablist/tabpanel wiring, closes on Escape (ignoring IME), and guards drag-unsafe backdrop clicks', async () => {
    await withDom(async ({ window, document }) => {
      const unpatch = patchCanvasInDom(window);
      const origFetch = globalThis.fetch;
      globalThis.fetch = (async (url: RequestInfo | URL) =>
        makeJsonResponse(String(url).includes('benchmarks') ? makeReionBenchmarks() : makeReionResult())) as typeof fetch;

      try {
        const modal = new ReionizationModal();
        document.body.appendChild(modal.el);
        const dialog = modal.el.querySelector('[role="dialog"]');
        assert.ok(dialog);
        assert.equal(dialog.getAttribute('aria-modal'), 'true');
        assert.equal(modal.el.getAttribute('aria-hidden'), 'true');

        const tabs = Array.from(modal.el.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
        const panels = Array.from(modal.el.querySelectorAll<HTMLElement>('[role="tabpanel"]'));
        assert.equal(tabs.length, 4);
        assert.equal(panels.length, 4);

        // All range sliders expose initial aria-valuetext before user interaction
        for (const key of ['fesc', 'xi', 'mlim', 'chii', 'sigmauv', 'dust', 'fx', 'falpha']) {
          const inp = modal.el.querySelector(`[data-slider="${key}"]`) as HTMLInputElement;
          assert.ok(inp?.getAttribute('aria-valuetext'), `slider ${key} must have initial aria-valuetext`);
        }
        for (const tab of tabs) {
          const panelId = tab.getAttribute('aria-controls');
          assert.ok(panelId && modal.el.querySelector(`#${panelId}[role="tabpanel"][aria-labelledby="${tab.id}"]`));
        }
        assert.equal(panels[0].hidden, false);
        assert.equal(panels[1].hidden, true);

        modal.open('invalid_tab' as ReionizationTabId);
        await flushAsync(20);
        assert.equal(modal.isOpen(), true);
        assert.equal(modal.el.getAttribute('aria-hidden'), 'false');

        // Switching tab updates hidden and aria-selected
        tabs[1].click();
        assert.equal(tabs[1].getAttribute('aria-selected'), 'true');
        assert.equal(panels[0].hidden, true);
        assert.equal(panels[1].hidden, false);

        // Drag from inside dialog onto backdrop does not close
        dialog.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true, button: 0 }) as unknown as Event);
        modal.el.dispatchEvent(new window.MouseEvent('pointerup', { bubbles: true, button: 0 }) as unknown as Event);
        modal.el.dispatchEvent(new window.MouseEvent('click', { bubbles: true, button: 0 }) as unknown as Event);
        assert.equal(modal.isOpen(), true);

        // IME composing Escape does not close
        const imeEv = new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
        Object.defineProperty(imeEv, 'isComposing', { value: true });
        dialog.dispatchEvent(imeEv as unknown as Event);
        assert.equal(modal.isOpen(), true);

        // Normal Escape closes via ModalFocusTrap
        dialog.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }) as unknown as Event);
        assert.equal(modal.isOpen(), false);

        modal.dispose();
        modal.dispose();
        modal.open();
        assert.equal(modal.isOpen(), false, 'disposed modal must not reopen');
      } finally {
        globalThis.fetch = origFetch;
        unpatch();
      }
    });
  });

  it('aborts in-flight analysis/export on close, cancels debounce timers, marks dirty refresh, and ignores stale races', async () => {
    await withDom(async ({ window, document }) => {
      const unpatch = patchCanvasInDom(window);
      const origFetch = globalThis.fetch;

      const analyzeSignals: AbortSignal[] = [];
      const exportSignals: AbortSignal[] = [];
      const a1 = deferred<Response>();
      const a2 = deferred<Response>();
      const a3 = deferred<Response>();
      const notifications: Array<{ msg: string; sub?: string }> = [];

      globalThis.fetch = ((url: RequestInfo | URL, init?: RequestInit) => {
        const u = String(url);
        if (u.includes('/api/reionization/analyze')) {
          if (init?.signal) analyzeSignals.push(init.signal);
          if (analyzeSignals.length === 1) return a1.promise;
          if (analyzeSignals.length === 2) return a2.promise;
          return a3.promise;
        }
        if (u.includes('/api/reionization/benchmarks')) {
          return Promise.resolve(makeJsonResponse(makeReionBenchmarks()));
        }
        if (u.includes('/api/reionization/export')) {
          if (init?.signal) exportSignals.push(init.signal);
          return new Promise(() => {});
        }
        return Promise.resolve(makeJsonResponse({}));
      }) as typeof fetch;

      try {
        const modal = new ReionizationModal({
          onNotify: (msg, sub) => notifications.push({ msg, sub }),
        });
        document.body.appendChild(modal.el);
        modal.open();
        assert.equal(analyzeSignals.length, 1);

        // Supersede a1 with preset change
        const presetSel = modal.el.querySelector('[data-slot="preset-select"]') as HTMLSelectElement;
        presetSel.value = 'bursty_fire_z12';
        presetSel.dispatchEvent(new window.Event('change', { bubbles: true }) as unknown as Event);
        assert.equal(analyzeSignals[0].aborted, true, 'preset change must abort prior analysis');
        assert.equal(analyzeSignals.length, 2);

        // Stale a1 resolves after a2
        a2.resolve(makeJsonResponse(makeReionResult({ preset_id: 'bursty_fire_z12', z_50: 8.11 })));
        a1.resolve(makeJsonResponse(makeReionResult({ preset_id: 'fiducial_jwst_planck', z_50: 5.01 })));
        await flushAsync(20);
        assert.ok(modal.el.querySelector('[data-slot="kpi-strip"]')?.textContent?.includes('8.11'));

        // Slider clamp + debounce cancellation on close
        const fescSlider = modal.el.querySelector('[data-slider="fesc"]') as HTMLInputElement;
        fescSlider.value = '9.9';
        fescSlider.dispatchEvent(new window.Event('input', { bubbles: true }) as unknown as Event);
        assert.equal(fescSlider.value, '0.5', 'f_esc slider must clamp above max to 0.5');
        assert.equal(fescSlider.getAttribute('aria-valuetext'), '0.500');

        // Start export then close
        (modal.el.querySelector('[data-action="export-csv"]') as HTMLButtonElement).click();
        assert.equal(exportSignals.length, 1);
        modal.close();
        assert.equal(exportSignals[0].aborted, true, 'close() must abort in-flight export');

        await flushAsync(130);
        assert.equal(analyzeSignals.length, 2, 'close() must cancel debounced fetchTimer');

        // Reopen must trigger refetch because close cancelled a pending debounce timer
        modal.open();
        assert.equal(analyzeSignals.length, 3, 'reopen after cancelled timer must refetch');
        a3.resolve(makeJsonResponse(makeReionResult({ z_50: 7.45 })));
        await flushAsync(20);
        assert.ok(modal.el.querySelector('[data-slot="kpi-strip"]')?.textContent?.includes('7.45'));
        assert.equal(notifications.length, 0, 'aborted export must not emit error notification');

        modal.destroy();
      } finally {
        globalThis.fetch = origFetch;
        unpatch();
      }
    });
  });

  it('rejects prototype/invalid presets, guards NaN/Inf/huge values & empty arrays across all 7 plots, escapes XSS, and supports keyboard scorecard rows', async () => {
    await withDom(async ({ window, document }) => {
      const unpatch = patchCanvasInDom(window);
      const origFetch = globalThis.fetch;
      const xss = makeScriptPayload();
      const longErr = `${xss}\n\r${'X'.repeat(300)}`;
      let phase = 0;

      globalThis.fetch = (async (url: RequestInfo | URL) => {
        const u = String(url);
        if (phase === 0) {
          return u.includes('benchmarks')
            ? makeJsonResponse(makeReionBenchmarks())
            : makeJsonResponse(longErr, false, 500);
        }
        if (phase === 1) {
          return u.includes('benchmarks')
            ? makeJsonResponse({ invalid: true })
            : makeJsonResponse({ history: 'not-an-array' });
        }
        if (u.includes('benchmarks')) {
          return makeJsonResponse(
            makeReionBenchmarks({
              xhi_constraints: [
                { z: Number.NaN, x_hi: 0.5, err_lo: 0.1, err_hi: 0.1, is_upper_limit: false, is_lower_limit: false, probe: xss, reference: xss },
                { z: 7.5, x_hi: 0.5, err_lo: Number.NaN, err_hi: Number.NaN, is_upper_limit: false, is_lower_limit: false, probe: xss, reference: xss },
              ],
              radio_experiments: [
                { id: 'saras3', name: xss, nu_min_mhz: Number.NaN, nu_max_mhz: 85, noise_rms_mk: Number.POSITIVE_INFINITY, status: xss, reference: xss },
                { id: 'toString', name: 'ProtoKey', nu_min_mhz: 50, nu_max_mhz: 100, noise_rms_mk: 20, status: 'Active', reference: 'Test' },
              ],
              uvlf_points: [
                { z: 6, m_uv: Number.NaN, log10_phi: -3.2, err_lo: 0.1, err_hi: 0.1, survey: 'HST', reference: 'Test' },
              ],
            }),
          );
        }
        if (u.includes('/export')) {
          return makeJsonResponse({ filename: '../../dir/evil.csv', content: 'z,x_hi\n6,0.1\n' });
        }
        return makeJsonResponse(
          makeReionResult({
            z_25: Number.NaN,
            z_50: Number.NaN,
            z_75: Number.POSITIVE_INFINITY,
            z_end_99: Number.NaN,
            delta_z_25_75: Number.NaN,
            tau_e: 1e9,
            planck18_tau_e: Number.NaN,
            planck18_tau_e_err: Number.NaN,
            tau_e_planck_sigma: Number.NaN,
            x_hi_at_z6: Number.NaN,
            x_hi_at_z8: Number.NaN,
            x_hi_at_z10: Number.NaN,
            log10_rho_uv_z12: Number.NaN,
            bright_z12_boost_dex: Number.NaN,
            t21_min_mk: Number.NaN,
            nu_min_mhz: Number.NaN,
            z_min_21cm: Number.NaN,
            t21_peak_emission_mk: Number.POSITIVE_INFINITY,
            z_heating_transition: Number.NaN,
            chi2_total: Number.NaN,
            chi2_xhi: Number.NaN,
            chi2_uvlf_z12: Number.NaN,
            elapsed_ms: Number.NaN,
            history: [],
            uvlf_slices: [{ z: 6, log10_rho_uv: Number.NaN, points: [{ m_uv: -20, log10_phi_observed: Number.NaN, log10_phi_no_burst: Number.NaN }] }],
            global_21cm: [],
            preset_comparison: [
              {
                preset_id: 'bursty_fire_z12',
                preset_name: xss,
                uvlf_model_id: 'schechter',
                f_esc: Number.NaN,
                log10_xi_ion: Number.NaN,
                sigma_uv: Number.NaN,
                f_x: Number.NaN,
                z_50: Number.NaN,
                delta_z: Number.NaN,
                tau_e: Number.NaN,
                tau_planck_sigma: Number.NaN,
                t21_min_mk: Number.NaN,
                nu_min_mhz: Number.NaN,
                chi2_xhi: Number.NaN,
                chi2_uvlf_z12: Number.NaN,
                chi2_total: Number.NaN,
              },
            ],
          }),
        );
      }) as typeof fetch;

      try {
        const notifications: Array<{ msg: string; sub?: string }> = [];
        const modal = new ReionizationModal({
          onNotify: (msg, sub) => notifications.push({ msg, sub }),
        });
        document.body.appendChild(modal.el);
        modal.open();
        await flushAsync(20);

        const alertEl = modal.el.querySelector('[data-slot="kpi-strip"] [role="alert"]');
        assert.ok(alertEl, 'initial error KPI must expose role="alert"');
        assert.equal(modal.el.querySelectorAll('script').length, 0);

        // Invalid payload in phase 1
        phase = 1;
        const priv = modal as unknown as {
          preset: ReionizationPresetId;
          applyPresetDefaults: (p: ReionizationPresetId) => void;
        };
        priv.applyPresetDefaults('__proto__' as ReionizationPresetId);
        priv.applyPresetDefaults('constructor' as ReionizationPresetId);
        assert.equal(priv.preset, 'fiducial_jwst_planck', 'invalid preset must not mutate state');

        const presetSel = modal.el.querySelector('[data-slot="preset-select"]') as HTMLSelectElement;
        presetSel.value = 'early_high_fesc';
        presetSel.dispatchEvent(new window.Event('change', { bubbles: true }) as unknown as Event);
        await flushAsync(20);
        assert.ok(modal.el.querySelector('[data-slot="kpi-strip"]')?.textContent?.includes('Invalid reionization'));

        // Phase 2: NaN / huge tau_e / empty arrays / XSS strings across all tabs
        phase = 2;
        modal.close();
        modal.open();
        await flushAsync(25);

        assert.equal(modal.el.querySelectorAll('script').length, 0, 'XSS payloads must be escaped in tables');
        for (const tab of ['history', 'uvlf', 'signal21', 'benchmarks'] as const) {
          const btn = modal.el.querySelector(`[data-tab="${tab}"]`) as HTMLButtonElement;
          btn.click();
          await flushAsync(15);
        }

        const kpiText = modal.el.querySelector('[data-slot="kpi-strip"]')?.textContent ?? '';
        const presetTableText = modal.el.querySelector('[data-slot="preset-table"]')?.textContent ?? '';
        const xhiTableText = modal.el.querySelector('[data-slot="xhi-table"]')?.textContent ?? '';
        const radioTableText = modal.el.querySelector('[data-slot="radio-table"]')?.textContent ?? '';
        for (const [label, txt] of [
          ['kpi', kpiText],
          ['presetTable', presetTableText],
          ['xhiTable', xhiTableText],
          ['radioTable', radioTableText],
        ]) {
          assert.ok(!/\bNaN\b|\bInfinity\b/.test(txt), `${label} leaked NaN/Infinity: ${txt}`);
        }

        // Keyboard Enter on clickable preset row loads preset defaults
        const row = modal.el.querySelector('[data-pick-preset="bursty_fire_z12"]') as HTMLTableRowElement;
        assert.ok(row);
        assert.equal(row.getAttribute('role'), 'button');
        assert.equal(row.getAttribute('tabindex'), '0');
        row.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }) as unknown as Event);
        await flushAsync(20);
        assert.equal(priv.preset, 'bursty_fire_z12');

        // Export sanitizes path separators and matches sanitizeExportFilename
        (modal.el.querySelector('[data-action="export-csv"]') as HTMLButtonElement).click();
        await flushAsync(20);
        const exportNote = notifications.find((n) => n.msg.startsWith('Exported '));
        assert.ok(exportNote, 'export should notify on success');
        assert.equal(exportNote.msg, 'Exported evil.csv', `filename must sanitize to basename: ${exportNote.msg}`);

        modal.destroy();
      } finally {
        globalThis.fetch = origFetch;
        unpatch();
      }
    });
  });

  it('clears benchmark skeletons on invalid benchmarks bundle and prevents drawTauPlot tick crowding / negative-height Planck bands', async () => {
    await withDom(async ({ window, document }) => {
      const unpatch = patchCanvasInDom(window);
      const origFetch = globalThis.fetch;
      const fillRectHeights: number[] = [];
      const tauYTickLabels: string[] = [];

      const proto = (
        window as unknown as {
          HTMLCanvasElement: { prototype: { getContext: (id: string) => unknown } };
        }
      ).HTMLCanvasElement.prototype;
      const origGetContext = proto.getContext;
      proto.getContext = function (this: HTMLCanvasElement, kind: string) {
        if (kind !== '2d') return origGetContext.call(this, kind);
        const ctx = makeMockCanvas2d();
        const isTau = this.dataset?.canvas === 'tau';
        if (isTau) {
          ctx.fillRect = (_x: number, _y: number, _w: number, h: number) => {
            fillRectHeights.push(h);
          };
          ctx.fillText = (text: string, x: number) => {
            if (x < 54 && /^\d+\.\d{2}$/.test(text)) {
              tauYTickLabels.push(text);
            }
          };
        }
        return ctx;
      };

      globalThis.fetch = (async (url: RequestInfo | URL) => {
        const u = String(url);
        if (u.includes('benchmarks')) {
          return makeJsonResponse({ invalid: true });
        }
        return makeJsonResponse(
          makeReionResult({
            tau_e: 1e9,
            planck18_tau_e: 0.001,
            planck18_tau_e_err: 0.001,
          }),
        );
      }) as typeof fetch;

      try {
        const notifications: Array<{ msg: string; sub?: string }> = [];
        const modal = new ReionizationModal({
          onNotify: (msg, sub) => notifications.push({ msg, sub }),
        });
        document.body.appendChild(modal.el);
        modal.open();
        await flushAsync(25);

        const xhiText = modal.el.querySelector('[data-slot="xhi-table"]')?.textContent ?? '';
        const radioText = modal.el.querySelector('[data-slot="radio-table"]')?.textContent ?? '';
        assert.ok(xhiText.includes('unavailable'), `xhi-table stuck on skeleton: ${xhiText}`);
        assert.ok(radioText.includes('unavailable'), `radio-table stuck on skeleton: ${radioText}`);
        assert.ok(notifications.some((n) => n.msg.includes('benchmarks')), 'invalid benchmarks should notify');

        for (const h of fillRectHeights) {
          assert.ok(h >= 0, `drawTauPlot fillRect must not have negative height: ${h}`);
        }
        assert.ok(tauYTickLabels.length > 0 && tauYTickLabels.length <= 10, `expected <=10 y ticks, got ${tauYTickLabels.length}`);

        modal.destroy();
      } finally {
        globalThis.fetch = origFetch;
        proto.getContext = origGetContext;
        unpatch();
      }
    });
  });
});
