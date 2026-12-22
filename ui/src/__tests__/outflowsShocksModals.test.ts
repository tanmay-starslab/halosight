import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { OutflowsLabModal } from '../components/OutflowsLabModal';
import { ShocksCavitiesModal } from '../components/ShocksCavitiesModal';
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

function flushAsync(ms = 10): Promise<void> {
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
  const proto = (win as { HTMLCanvasElement: { prototype: { getContext: (id: string) => unknown; getBoundingClientRect: () => DOMRect } } }).HTMLCanvasElement.prototype;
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

function makeOutflowsPayload(overrides: Record<string, unknown> = {}) {
  const bins = [
    {
      r_min_kpc: 2,
      r_max_kpc: 10,
      r_mid_kpc: 6,
      dr_kpc: 8,
      cell_count_out: 10,
      cell_count_in: 4,
      mdot_out_total: 12.5,
      mdot_out_cold: 5.0,
      mdot_out_warm: 4.5,
      mdot_out_hot: 3.0,
      mdot_out_cold_mol: 1.0,
      mdot_out_cool_ion: 4.0,
      mdot_in_total: 3.2,
      mdot_in_cold: 1.2,
      mdot_in_warm: 1.0,
      mdot_in_hot: 1.0,
      mdot_net_total: 9.3,
      eta_m_total: 2.5,
      eta_m_cold: 1.0,
      eta_m_warm: 0.9,
      eta_m_hot: 0.6,
      edot_out_total_erg_s: 1e42,
      eta_e_total: 0.45,
      eta_e_cold: 0.05,
      eta_e_warm: 0.1,
      eta_e_hot: 0.3,
      mdot_z_out_total: 0.1,
      eta_z_total: 1.2,
      eta_z_cold: 0.4,
      eta_z_warm: 0.3,
      eta_z_hot: 0.5,
      eta_z_yield: 0.2,
      eta_p_total: 1.1,
      eta_p_cold: 0.5,
      eta_p_warm: 0.3,
      eta_p_hot: 0.3,
      v_out_mass_weighted_kms: 240,
      v_out_p90_kms: 420,
      v_esc_kms: 350,
      v_bernoulli_median_kms: 390,
      f_escape_mass: 0.62,
      f_fountain_mass: 0.38,
      f_escape_energy: 0.85,
    },
    {
      r_min_kpc: 10,
      r_max_kpc: 20,
      r_mid_kpc: 15,
      dr_kpc: 10,
      cell_count_out: 8,
      cell_count_in: 5,
      mdot_out_total: 8.4,
      mdot_out_cold: 3.1,
      mdot_out_warm: 2.3,
      mdot_out_hot: 3.0,
      mdot_out_cold_mol: 0.5,
      mdot_out_cool_ion: 2.6,
      mdot_in_total: 4.1,
      mdot_in_cold: 1.5,
      mdot_in_warm: 1.6,
      mdot_in_hot: 1.0,
      mdot_net_total: 4.3,
      eta_m_total: 1.7,
      eta_m_cold: 0.6,
      eta_m_warm: 0.5,
      eta_m_hot: 0.6,
      edot_out_total_erg_s: 8e41,
      eta_e_total: 0.35,
      eta_e_cold: 0.04,
      eta_e_warm: 0.08,
      eta_e_hot: 0.23,
      mdot_z_out_total: 0.08,
      eta_z_total: 0.9,
      eta_z_cold: 0.3,
      eta_z_warm: 0.3,
      eta_z_hot: 0.3,
      eta_z_yield: 0.15,
      eta_p_total: 0.8,
      eta_p_cold: 0.3,
      eta_p_warm: 0.2,
      eta_p_hot: 0.3,
      v_out_mass_weighted_kms: 210,
      v_out_p90_kms: 380,
      v_esc_kms: 320,
      v_bernoulli_median_kms: 340,
      f_escape_mass: 0.54,
      f_fountain_mass: 0.46,
      f_escape_energy: 0.78,
    },
  ];
  const dtb = {
    ion: 'MgII',
    ion_label: 'Mg II',
    transition_label: 'Mg II 2796/2803',
    survey_ref: 'CLASSY',
    lambda_blue_ang: 2796.35,
    lambda_red_ang: 2803.53,
    is_resonant_doublet: true,
    fluorescent_label: null,
    doublet_sep_kms: 769,
    inclination_deg: 15,
    num_rays: 64,
    b_turb_kms: 25,
    lsf_fwhm_kms: 35,
    include_pcygni_emission: true,
    velocity_kms: [-600, -200, 0, 200, 600],
    flux_total: [1.0, 0.5, 0.6, 1.2, 1.0],
    flux_abs_blue: [1.0, 0.5, 0.6, 1.0, 1.0],
    flux_abs_red_aligned: [1.0, 0.7, 0.8, 1.0, 1.0],
    flux_emission: [0.0, 0.0, 0.05, 0.2, 0.0],
    flux_fluorescent_aligned: [0.0, 0.0, 0.0, 0.0, 0.0],
    covering_fraction_true: [0.0, 0.6, 0.5, 0.1, 0.0],
    covering_fraction_doublet: [0.0, 0.55, 0.48, 0.08, 0.0],
    tau_blue: [0.0, 1.2, 0.9, 0.1, 0.0],
    v_cen_kms: -180,
    v_50_kms: -190,
    v_90_kms: -420,
    v_max_kms: -550,
    ew_abs_ang: 1.45,
    ew_em_ang: 0.32,
    ew_net_ang: 1.13,
    mean_covering_fraction: 0.52,
    log10_column_density_cm2: 14.2,
    elapsed_ms: 14,
  };
  return {
    source: 'demo_starburst_wind',
    source_label: 'Starburst Wind',
    loading: {
      snapshot_name: 'demo',
      redshift: 0.1,
      r_min_kpc: 2,
      r_max_kpc: 20,
      cone_half_angle_deg: 55,
      v_cut_kms: 25,
      sfr_msun_yr: 5.0,
      sigma_sfr_msun_yr_kpc2: 0.4,
      m_star_msun: 1e10,
      m200c_msun: 1e12,
      rvir_kpc: 200,
      v_circ_kms: 170,
      z_ism_zsun: 0.85,
      ref_radius_kpc: 10,
      peak_eta_m: 2.5,
      peak_eta_e: 0.45,
      peak_eta_z: 1.2,
      peak_eta_p: 1.1,
      ref_eta_m: 1.7,
      ref_eta_e: 0.35,
      ref_eta_z: 0.9,
      ref_mdot_out_msun_yr: 12.5,
      ref_mdot_in_msun_yr: 3.2,
      cold_mass_flux_frac: 0.4,
      warm_mass_flux_frac: 0.36,
      hot_mass_flux_frac: 0.24,
      hot_energy_flux_frac: 0.67,
      bins,
      elapsed_ms: 18,
    },
    bernoulli: {
      map_size: 4,
      half_extent_kpc: 25,
      map_vr_kms: [
        -120, 50, 120, 350,
        -50, 200, 400, 600,
        null, 100, 300, 500,
        0, 80, 180, 240,
      ],
      map_vb_over_vesc: [
        0.4, 0.8, 1.1, 1.6,
        0.5, 0.9, 1.2, 1.8,
        null, 0.7, 1.3, 1.7,
        0.3, 0.6, 1.0, 1.5,
      ],
      map_log_temp: [
        4.0, 4.5, 5.2, 6.2,
        4.1, 4.8, 5.5, 6.5,
        null, 4.6, 5.4, 6.1,
        3.9, 4.2, 5.0, 5.8,
      ],
      phase_bins: 4,
      log_t_min: 3.0,
      log_t_max: 7.0,
      vb_min_kms: -400,
      vb_max_kms: 800,
      phase_logt_vb_flux: Array.from({ length: 16 }, () => 0.5),
      r_hist_min_kpc: 0,
      r_hist_max_kpc: 30,
      vr_min_kms: -300,
      vr_max_kms: 800,
      phase_r_vr_flux: Array.from({ length: 16 }, () => 0.2),
      global_f_escape_mass: 0.62,
      global_f_fountain_mass: 0.38,
      global_f_escape_energy: 0.85,
      cold_f_escape_mass: 0.35,
      warm_f_escape_mass: 0.6,
      hot_f_escape_mass: 0.92,
      median_v_bernoulli_out_kms: 390,
      median_v_esc_kms: 350,
      elapsed_ms: 9,
    },
    dtb,
    benchmarks: {
      eta_m_vs_mstar: [
        {
          id: 'tng50_nelson19',
          label: 'TNG50',
          citation: 'Nelson+19',
          x_axis: 'log_mstar',
          y_axis: 'eta_m',
          points: [
            { x: 8.5, y: 12, y_lo: 8, y_hi: 18 },
            { x: 10.0, y: 2.5, y_lo: 1.5, y_hi: 4.0 },
          ],
        },
      ],
      loading_vs_sigma_sfr: [],
      vout_vs_vcirc: [
        {
          id: 'classy_vout',
          label: 'CLASSY',
          citation: 'Xu+22',
          x_axis: 'v_circ',
          y_axis: 'v_out',
          points: [
            { x: 80, y: 180, y_lo: null, y_hi: null },
            { x: 200, y: 450, y_lo: null, y_hi: null },
          ],
        },
      ],
      radial_reference_eta_m: [
        {
          id: 'tng50_radial',
          label: 'TNG50',
          citation: 'Nelson+19',
          x_axis: 'r',
          y_axis: 'eta_m',
          points: [
            { x: 5, y: 2.0, y_lo: null, y_hi: null },
            { x: 15, y: 1.5, y_lo: null, y_hi: null },
          ],
        },
      ],
      obs_galaxies: [
        {
          name: 'NGC1',
          survey: 'CLASSY',
          log_mstar: 9.2,
          v_circ_kms: 120,
          sigma_sfr: 0.5,
          v_out_kms: 260,
          eta_m: 4.0,
          eta_e: 0.4,
        },
      ],
    },
    provenance: 'synthetic-test',
    elapsed_ms: 42,
    csv: 'r,eta_m\n6,2.5\n',
    apj_latex: '\\begin{deluxetable}{cc}\\end{deluxetable}',
    ...overrides,
  };
}

function makeShocksPayload(overrides: Record<string, unknown> = {}) {
  return {
    snapshot_name: 'demo',
    source_label: 'ICM Merger',
    num_cells_total: 1000,
    num_shock_cells: 120,
    num_internal_cells: 90,
    num_accretion_cells: 30,
    shock_volume_fraction: 0.12,
    e_diss_total_erg_s: 2.5e44,
    e_diss_internal_erg_s: 1.5e44,
    e_diss_accretion_erg_s: 1.0e44,
    f_internal: 0.6,
    f_accretion: 0.4,
    mach_peak: 3.4,
    mach_weighted_mean: 4.2,
    mach_max: 12.1,
    v_shock_mean_kms: 620,
    mean_cr_efficiency: 0.08,
    spectrum: [
      {
        log_mach_min: 0.2,
        log_mach_max: 0.5,
        log_mach_center: 0.35,
        mach_center: 2.2,
        de_dlogm_erg_s: 1.2e44,
        e_diss_bin_erg_s: 4e43,
        cell_count: 60,
        area_kpc2: 200,
        regime: 'internal',
      },
      {
        log_mach_min: 0.7,
        log_mach_max: 1.0,
        log_mach_center: 0.85,
        mach_center: 7.1,
        de_dlogm_erg_s: 8e43,
        e_diss_bin_erg_s: 2.5e43,
        cell_count: 30,
        area_kpc2: 120,
        regime: 'accretion',
      },
    ],
    map_size: 4,
    half_extent_kpc: 500,
    mach_map: Array.from({ length: 16 }, () => 3.0),
    ediss_map: Array.from({ length: 16 }, () => 42.0),
    csv: 'mach,de\n2.2,1.2e44\n',
    latex: '\\begin{deluxetable}{cc}\\end{deluxetable}',
    elapsed_ms: 11.4,
    ...overrides,
  };
}

function makeRpsPayload(overrides: Record<string, unknown> = {}) {
  return {
    snapshot_name: 'demo',
    source_label: 'Demo Jellyfish',
    n_env_cm3: 2.4e-3,
    n_env_auto_cm3: 2.4e-3,
    rho_env_g_cm3: 4e-27,
    v_rel_kms: 1150,
    v_rel_auto_kms: 1150,
    p_ram_dyn_cm2: 5.3e-11,
    r_strip_kpc: 7.2,
    r90_gas_kpc: 14.5,
    f_strip: 0.48,
    tail_dipole_hat: [0.8, 0.6, 0.0],
    downwind_hat: [0.75, 0.66, 0.0],
    tail_offset_kpc: 6.4,
    tail_alignment_cos: 0.99,
    tail_alignment_deg: 6.2,
    jellyfish_score: 74,
    jellyfish_class: 'Strong Jellyfish',
    total_star_mass_msun: 5e10,
    total_disk_gas_mass_msun: 8e9,
    stars_synthesized: false,
    radial_profile: [
      {
        r_in_kpc: 0,
        r_out_kpc: 5,
        r_mid_kpc: 2.5,
        sigma_star_msun_kpc2: 1e9,
        sigma_gas_msun_kpc2: 5e7,
        p_rest_dyn_cm2: 2e-10,
        p_ram_over_p_rest: 0.27,
        gas_mass_msun: 1e9,
        star_mass_msun: 2e10,
      },
      {
        r_in_kpc: 5,
        r_out_kpc: 15,
        r_mid_kpc: 10,
        sigma_star_msun_kpc2: 1e8,
        sigma_gas_msun_kpc2: 1e7,
        p_rest_dyn_cm2: 1e-11,
        p_ram_over_p_rest: 5.3,
        gas_mass_msun: 8e8,
        star_mass_msun: 4e9,
      },
    ],
    csv: 'r,p_rest\n2.5,2e-10\n',
    latex: '\\begin{deluxetable}{cc}\\end{deluxetable}',
    elapsed_ms: 8.2,
    ...overrides,
  };
}

function makeCavitiesPayload(overrides: Record<string, unknown> = {}) {
  return {
    snapshot_name: 'demo',
    source_label: 'Cluster Cavities',
    map_size: 4,
    half_extent_kpc: 200,
    pixel_scale_kpc: 100,
    sigma_thresh: 2.5,
    beta_fit: {
      s0_sb: 1e-5,
      rc_kpc: 42.5,
      beta: 0.67,
      r2_log: 0.985,
    },
    total_enthalpy_erg: 4.5e59,
    total_jet_power_erg_s: 3.1e44,
    cavities: [
      {
        id: 'C1',
        x_c_kpc: 35,
        y_c_kpc: -20,
        r_cav_kpc: 40.3,
        a_kpc: 18,
        b_kpc: 12,
        angle_deg: 25,
        volume_kpc3: 2.1e4,
        p_th_erg_cm3: 2e-10,
        enthalpy_4pv_erg: 2.5e59,
        t_cs_myr: 45,
        t_buoy_myr: 52,
        t_age_myr: 45,
        jet_power_erg_s: 1.8e44,
        sigma_peak: 6.4,
        mean_decrement: -0.32,
        pixel_count: 14,
      },
    ],
    sb_map: Array.from({ length: 16 }, () => 1e-6),
    beta_model_map: Array.from({ length: 16 }, () => 1e-6),
    residual_sigma_map: Array.from({ length: 16 }, () => -3.0),
    unsharp_map: Array.from({ length: 16 }, () => -0.2),
    csv: 'id,r_cav\nC1,40.3\n',
    latex: '\\begin{deluxetable}{cc}\\end{deluxetable}',
    elapsed_ms: 15.0,
    ...overrides,
  };
}

describe('OutflowsLabModal hardening', () => {
  it('supports ARIA state, Escape close, drag-safe backdrop click, and full destroy cleanup', async () => {
    await withDom(async ({ window, document }) => {
      const restoreCanvas = patchCanvasInDom(window);
      const origFetch = globalThis.fetch;
      const origRO = (globalThis as { ResizeObserver?: unknown }).ResizeObserver;
      let disconnected = 0;
      class FakeResizeObserver {
        observe() {}
        disconnect() {
          disconnected += 1;
        }
      }
      (globalThis as { ResizeObserver?: unknown }).ResizeObserver = FakeResizeObserver;
      globalThis.fetch = (async () => makeJsonResponse(makeOutflowsPayload())) as typeof fetch;

      let closes = 0;
      try {
        const modal = new OutflowsLabModal({ onClose: () => { closes += 1; } });
        document.body.appendChild(modal.el);
        const dialog = modal.el.querySelector<HTMLElement>('[role="dialog"]')!;
        assert.equal(dialog.getAttribute('aria-modal'), 'true');
        assert.equal(dialog.getAttribute('aria-labelledby'), 'cgs-outflows-lab-title');
        assert.equal(modal.el.getAttribute('aria-hidden'), 'true');

        // Slider accessible labels
        for (const slot of ['of-cone-slider', 'of-vcut-slider', 'of-inc-slider']) {
          const inp = modal.el.querySelector<HTMLInputElement>(`[data-slot="${slot}"]`)!;
          assert.ok((inp.getAttribute('aria-label') ?? '').length > 5, `${slot} needs aria-label`);
        }

        modal.open();
        await flushAsync();
        assert.equal(modal.isOpen(), true);
        assert.equal(modal.el.getAttribute('aria-hidden'), 'false');

        // Drag starting inside dialog and releasing on backdrop must NOT close
        dialog.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 }));
        modal.el.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, button: 0 }));
        modal.el.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0 }));
        assert.equal(modal.isOpen(), true);

        // Escape closes modal
        document.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
        );
        assert.equal(modal.isOpen(), false);
        assert.equal(modal.el.getAttribute('aria-hidden'), 'true');
        assert.equal(closes, 1);

        // Reopen and close via direct backdrop click
        modal.open();
        assert.equal(modal.isOpen(), true);
        modal.el.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 }));
        modal.el.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, button: 0 }));
        modal.el.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0 }));
        assert.equal(modal.isOpen(), false);
        assert.equal(closes, 2);

        // Theme change after destroy must not throw; RO disconnected; DOM removed
        modal.destroy();
        assert.equal(disconnected, 1);
        assert.equal(modal.el.isConnected, false);
        store.patch({ theme: 'light' });
        modal.open();
        assert.equal(modal.isOpen(), false);
      } finally {
        store.patch({ theme: 'dark' });
        globalThis.fetch = origFetch;
        (globalThis as { ResizeObserver?: unknown }).ResizeObserver = origRO;
        restoreCanvas();
      }
    });
  });

  it('clamps numeric inputs, cancels debounce timers on close, and aborts stale fetches', async () => {
    await withDom(async ({ window, document }) => {
      const restoreCanvas = patchCanvasInDom(window);
      const origFetch = globalThis.fetch;
      const calls: Array<{ url: string; body: Record<string, unknown>; signal: AbortSignal; d: Deferred<Response> }> = [];
      globalThis.fetch = ((url: string, init?: RequestInit) => {
        const d = deferred<Response>();
        const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
        calls.push({ url, body, signal: init!.signal as AbortSignal, d });
        return d.promise;
      }) as typeof fetch;

      try {
        const modal = new OutflowsLabModal();
        document.body.appendChild(modal.el);
        modal.open();
        assert.equal(calls.length, 1);
        const first = calls[0];

        // Resolve initial full analysis
        first.d.resolve(makeJsonResponse(makeOutflowsPayload()));
        await flushAsync();
        const statusEl = modal.el.querySelector('[data-slot="of-status"]')!;
        assert.equal(statusEl.textContent, '42 ms');

        // Start a DTB-only request, then supersede it with a full analysis request
        const siIiBtn = modal.el.querySelector<HTMLButtonElement>('[data-of-ion="SiII"]')!;
        siIiBtn.click();
        assert.equal(calls.length, 2);
        const staleDtb = calls[1];
        assert.match(staleDtb.url, /down-the-barrel/);

        // Switch source triggers full analysis which must abort stale DTB
        const srcSel = modal.el.querySelector<HTMLSelectElement>('[data-slot="of-source"]')!;
        srcSel.value = 'demo_dwarf_blowout';
        srcSel.dispatchEvent(new Event('change', { bubbles: true }));
        assert.equal(calls.length, 3);
        assert.equal(staleDtb.signal.aborted, true);

        // Stale DTB rejection must not overwrite status after newer full response succeeds
        const newerFull = calls[2];
        newerFull.d.resolve(makeJsonResponse(makeOutflowsPayload({ elapsed_ms: 27 })));
        await flushAsync();
        staleDtb.d.reject(new Error('late network error'));
        await flushAsync();
        assert.equal(statusEl.textContent, '27 ms');

        // Out-of-bounds and non-finite macro params are safely clamped/filtered
        modal.applyMacroParams({ vCutKms: 9999, rShellKpc: -5, phases: ['cold', 123 as unknown as string, ''] });
        await flushAsync();
        assert.equal(calls.length, 4);
        assert.equal(calls[3].body.v_cut_kms, 500);
        assert.equal('r_shell_kpc' in calls[3].body, false);
        assert.deepEqual(calls[3].body.phases, ['cold']);
        calls[3].d.resolve(makeJsonResponse(makeOutflowsPayload()));
        await flushAsync();

        // Slider debounce timer is cancelled on close() and triggers refresh on reopen
        const coneSlider = modal.el.querySelector<HTMLInputElement>('[data-slot="of-cone-slider"]')!;
        coneSlider.value = '999';
        coneSlider.dispatchEvent(new Event('input', { bubbles: true }));
        assert.equal(coneSlider.value, '90');
        const beforeClose = calls.length;
        modal.close({ silent: true });
        await flushAsync(140);
        assert.equal(calls.length, beforeClose, 'debounce timer must not fire while closed');

        modal.open();
        assert.equal(calls.length, beforeClose + 1, 'reopen must flush pending parameter refresh');
        calls[calls.length - 1].d.reject(new Error('aborted'));
        modal.destroy();
      } finally {
        globalThis.fetch = origFetch;
        restoreCanvas();
      }
    });
  });

  it('escapes XSS error messages, handles malformed payloads, and guards NaN/Inf across all views', async () => {
    await withDom(async ({ window, document }) => {
      const restoreCanvas = patchCanvasInDom(window);
      const origFetch = globalThis.fetch;
      const xss = makeScriptPayload();
      let mode: 'throw' | 'bad_json' | 'nan_payload' | 'dtb_err' = 'throw';
      globalThis.fetch = (async (url: string) => {
        if (mode === 'throw') throw new Error(`boom ${xss}`);
        if (mode === 'bad_json') return makeJsonResponse({ loading: null });
        if (mode === 'dtb_err' && String(url).includes('down-the-barrel')) {
          throw new Error(`dtb ${xss}`);
        }
        return makeJsonResponse(
          makeOutflowsPayload({
            elapsed_ms: Number.NaN,
            loading: {
              ...makeOutflowsPayload().loading,
              r_min_kpc: Number.NaN,
              r_max_kpc: Number.POSITIVE_INFINITY,
              peak_eta_m: Number.NaN,
              peak_eta_e: Number.POSITIVE_INFINITY,
              ref_eta_e: Number.NaN,
              peak_eta_z: Number.NaN,
              z_ism_zsun: Number.NaN,
              sfr_msun_yr: Number.NaN,
              ref_mdot_out_msun_yr: Number.NaN,
              ref_mdot_in_msun_yr: Number.NaN,
              cold_mass_flux_frac: Number.NaN,
              warm_mass_flux_frac: Number.POSITIVE_INFINITY,
              hot_mass_flux_frac: Number.NaN,
              hot_energy_flux_frac: Number.NaN,
              m_star_msun: -1,
              v_circ_kms: Number.NaN,
              bins: [
                {
                  ...makeOutflowsPayload().loading.bins[0],
                  mdot_out_total: 1e12,
                  eta_m_total: Number.NaN,
                  f_escape_mass: Number.NaN,
                },
              ],
            },
            bernoulli: {
              ...makeOutflowsPayload().bernoulli,
              map_size: 4096, // invalid huge size must be skipped safely
              phase_bins: 0,
              half_extent_kpc: 0,
              global_f_escape_mass: Number.NaN,
              global_f_fountain_mass: Number.NaN,
              median_v_bernoulli_out_kms: Number.NaN,
              median_v_esc_kms: Number.POSITIVE_INFINITY,
            },
            dtb: {
              ...makeOutflowsPayload().dtb,
              inclination_deg: Number.NaN,
              ew_abs_ang: Number.NaN,
              mean_covering_fraction: Number.NaN,
              v_cen_kms: Number.NaN,
              v_90_kms: Number.POSITIVE_INFINITY,
              v_max_kms: Number.NaN,
              flux_total: [Number.NaN],
              flux_abs_blue: [],
              flux_emission: [],
              covering_fraction_true: [],
              covering_fraction_doublet: [],
            },
          }),
        );
      }) as typeof fetch;

      try {
        const modal = new OutflowsLabModal();
        document.body.appendChild(modal.el);
        modal.open();
        await flushAsync();

        // Escaped error alert on failed fetch
        const alertEl = modal.el.querySelector('[role="alert"]');
        assert.ok(alertEl, 'expected role="alert" on fetch error');
        assert.equal(alertEl!.getAttribute('aria-live'), 'polite');
        assert.ok(alertEl!.textContent?.includes('boom'));
        assert.equal(modal.el.querySelector('script'), null, 'XSS script tag must not be injected');

        // Malformed payload produces error alert instead of throwing
        mode = 'bad_json';
        const srcSel = modal.el.querySelector<HTMLSelectElement>('[data-slot="of-source"]')!;
        srcSel.value = 'demo_milkyway_fountain';
        srcSel.dispatchEvent(new Event('change', { bubbles: true }));
        await flushAsync();
        assert.match(modal.el.querySelector('[role="alert"]')?.textContent ?? '', /Invalid outflows/);

        // NaN/Inf payload renders safely without leaking literal NaN or Infinity
        mode = 'nan_payload';
        srcSel.value = 'demo_starburst_wind';
        srcSel.dispatchEvent(new Event('change', { bubbles: true }));
        await flushAsync();
        const kpiText = modal.el.querySelector('[data-slot="of-kpi-strip"]')?.textContent ?? '';
        assert.equal(/NaN|Infinity/.test(kpiText), false, `KPI leaked NaN/Inf: ${kpiText}`);

        // Cycle through Bernoulli layers and panel 4 modes safely
        for (const layer of ['vb_ratio', 'log_t', 'phase_tvb', 'vr']) {
          modal.el.querySelector<HTMLButtonElement>(`[data-of-layer="${layer}"]`)?.click();
        }
        for (const p4 of ['scaling_mstar', 'scaling_vcirc', 'budget']) {
          modal.el.querySelector<HTMLButtonElement>(`[data-of-p4="${p4}"]`)?.click();
        }

        // DTB-only error is safely escaped with role="alert"
        mode = 'dtb_err';
        modal.el.querySelector<HTMLButtonElement>('[data-of-ion="CIV"]')?.click();
        await flushAsync();
        const dtbAlert = modal.el.querySelector('[data-slot="of-dtb-readout"] [role="alert"]');
        assert.ok(dtbAlert, 'expected role="alert" on DTB error');
        assert.equal(modal.el.querySelector('script'), null);

        modal.destroy();
      } finally {
        globalThis.fetch = origFetch;
        restoreCanvas();
      }
    });
  });

  it('guards LaTeX export notification after destroy while clipboard promise is pending', async () => {
    await withDom(async ({ window, document }) => {
      const restoreCanvas = patchCanvasInDom(window);
      const origFetch = globalThis.fetch;
      const origNavDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
      const clipDef = deferred<void>();
      Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        value: { clipboard: { writeText: () => clipDef.promise } },
      });
      globalThis.fetch = (async () => makeJsonResponse(makeOutflowsPayload())) as typeof fetch;

      let notified = 0;
      try {
        const modal = new OutflowsLabModal({ onNotify: () => { notified += 1; } });
        document.body.appendChild(modal.el);
        modal.open();
        await flushAsync();
        modal.el.querySelector<HTMLButtonElement>('[data-of-latex]')?.click();
        modal.destroy();
        clipDef.resolve(undefined);
        await flushAsync();
        assert.equal(notified, 0, 'onNotify must not fire after destroy');
      } finally {
        if (origNavDesc) {
          Object.defineProperty(globalThis, 'navigator', origNavDesc);
        }
        globalThis.fetch = origFetch;
        restoreCanvas();
      }
    });
  });
});

describe('ShocksCavitiesModal hardening', () => {
  it('supports ARIA roles, Escape close, drag-safe backdrop click, and prevents open after destroy', async () => {
    await withDom(async ({ window, document }) => {
      const restoreCanvas = patchCanvasInDom(window);
      const origFetch = globalThis.fetch;
      let fetchCount = 0;
      globalThis.fetch = (async () => {
        fetchCount += 1;
        return makeJsonResponse(makeShocksPayload());
      }) as typeof fetch;

      let closes = 0;
      try {
        const modal = new ShocksCavitiesModal({ onClose: () => { closes += 1; } });
        document.body.appendChild(modal.el);
        const dialog = modal.el.querySelector<HTMLElement>('[role="dialog"]')!;
        assert.equal(dialog.getAttribute('aria-modal'), 'true');
        assert.equal(dialog.getAttribute('tabindex'), '-1');
        assert.equal(modal.el.getAttribute('aria-hidden'), 'true');

        modal.open();
        await flushAsync();
        assert.equal(modal.isOpen(), true);
        assert.equal(modal.el.getAttribute('aria-hidden'), 'false');
        assert.equal(fetchCount, 1);

        // Drag inside dialog releasing on backdrop must NOT close
        dialog.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 }));
        modal.el.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, button: 0 }));
        modal.el.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0 }));
        assert.equal(modal.isOpen(), true);

        // Escape closes modal
        document.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
        );
        assert.equal(modal.isOpen(), false);
        assert.equal(modal.el.getAttribute('aria-hidden'), 'true');
        assert.equal(closes, 1);

        // destroy detaches element and blocks reopen/fetch
        modal.destroy();
        assert.equal(modal.el.isConnected, false);
        modal.open('rps');
        await flushAsync();
        assert.equal(modal.isOpen(), false);
        assert.equal(fetchCount, 1);
      } finally {
        globalThis.fetch = origFetch;
        restoreCanvas();
      }
    });
  });

  it('aborts prior tab fetch on tab switch and clears stale errorMsg for cached tabs', async () => {
    await withDom(async ({ window, document }) => {
      const restoreCanvas = patchCanvasInDom(window);
      const origFetch = globalThis.fetch;
      const pending: Array<{ url: string; signal: AbortSignal; d: Deferred<Response> }> = [];
      globalThis.fetch = ((url: string, init?: RequestInit) => {
        const d = deferred<Response>();
        pending.push({ url: String(url), signal: init!.signal as AbortSignal, d });
        return d.promise;
      }) as typeof fetch;

      try {
        const modal = new ShocksCavitiesModal();
        document.body.appendChild(modal.el);
        modal.open('shocks');
        assert.equal(pending.length, 1);
        pending[0].d.resolve(makeJsonResponse(makeShocksPayload()));
        await flushAsync();

        // Switch to RPS tab and fail
        modal.el.querySelector<HTMLButtonElement>('[data-sc-tab="rps"]')?.click();
        assert.equal(pending.length, 2);
        pending[1].d.reject(new Error('rps offline'));
        await flushAsync();
        assert.ok(modal.el.querySelector('.sc-status-banner[role="alert"]'));

        // Switch back to cached shocks tab: stale RPS error must be cleared
        modal.el.querySelector<HTMLButtonElement>('[data-sc-tab="shocks"]')?.click();
        await flushAsync();
        assert.equal(modal.el.querySelector('.sc-status-banner[role="alert"]'), null);
        assert.ok(modal.el.querySelector('[data-canvas="shock-spectrum"]'));

        // Switch to cavities (slow fetch) then immediately back to shocks -> cavities aborted
        modal.el.querySelector<HTMLButtonElement>('[data-sc-tab="cavities"]')?.click();
        assert.equal(pending.length, 3);
        assert.equal(
          modal.el.querySelector('[data-slot="body"]')?.getAttribute('aria-busy'),
          'true',
        );
        const cavReq = pending[2];
        modal.el.querySelector<HTMLButtonElement>('[data-sc-tab="shocks"]')?.click();
        assert.equal(cavReq.signal.aborted, true);
        assert.equal(
          modal.el.querySelector('[data-slot="body"]')?.getAttribute('aria-busy'),
          'false',
          'aria-busy must clear when switching from an in-flight tab back to a cached tab',
        );
        cavReq.d.resolve(makeJsonResponse(makeCavitiesPayload()));
        await flushAsync();
        assert.ok(modal.el.querySelector('[data-canvas="shock-spectrum"]'), 'stale cavity response must not overwrite shocks view');
        assert.equal(modal.el.querySelector('[data-slot="body"]')?.getAttribute('aria-busy'), 'false');

        modal.destroy();
      } finally {
        globalThis.fetch = origFetch;
        restoreCanvas();
      }
    });
  });

  it('clamps RPS/Cavity sliders, validates payloads, escapes XSS, and handles NaN/Inf cleanly', async () => {
    await withDom(async ({ window, document }) => {
      const restoreCanvas = patchCanvasInDom(window);
      const origFetch = globalThis.fetch;
      const xss = makeScriptPayload();
      let mode: 'valid' | 'malformed' | 'nan' = 'valid';
      let calls = 0;

      globalThis.fetch = (async (url: string) => {
        calls += 1;
        const u = String(url);
        if (mode === 'malformed') {
          if (u.includes('/shocks/')) return makeJsonResponse({ bad: true });
          if (u.includes('/rps/')) return makeJsonResponse({ radial_profile: 'nope' });
          return makeJsonResponse({ cavities: [], beta_fit: null });
        }
        if (mode === 'nan') {
          if (u.includes('/shocks/')) {
            return makeJsonResponse(
              makeShocksPayload({
                source_label: `Shocks ${xss}`,
                num_shock_cells: Number.NaN,
                shock_volume_fraction: Number.NaN,
                f_internal: Number.POSITIVE_INFINITY,
                f_accretion: Number.NaN,
                mach_peak: Number.NaN,
                v_shock_mean_kms: Number.NaN,
                mean_cr_efficiency: Number.NaN,
                elapsed_ms: Number.NaN,
                half_extent_kpc: 0,
                map_size: 4096,
                spectrum: [
                  {
                    log_mach_min: 0.2,
                    log_mach_max: 0.5,
                    log_mach_center: 0.35,
                    mach_center: 2.2,
                    de_dlogm_erg_s: 1e120,
                    e_diss_bin_erg_s: Number.NaN,
                    cell_count: Number.NaN,
                    area_kpc2: 100,
                    regime: 'internal',
                  },
                ],
              }),
            );
          }
          if (u.includes('/rps/')) {
            return makeJsonResponse(
              makeRpsPayload({
                n_env_cm3: Number.NaN,
                v_rel_kms: Number.POSITIVE_INFINITY,
                r_strip_kpc: Number.NaN,
                r90_gas_kpc: Number.NaN,
                f_strip: Number.NaN,
                p_ram_dyn_cm2: Number.NaN,
                jellyfish_score: Number.NaN,
                jellyfish_class: xss,
                tail_alignment_cos: Number.NaN,
                tail_alignment_deg: Number.NaN,
                tail_offset_kpc: Number.NaN,
                downwind_hat: [Number.NaN, 0, 0],
                tail_dipole_hat: [],
                radial_profile: [
                  {
                    r_in_kpc: 0,
                    r_out_kpc: 1e12,
                    r_mid_kpc: 5,
                    sigma_star_msun_kpc2: Number.NaN,
                    sigma_gas_msun_kpc2: Number.NaN,
                    p_rest_dyn_cm2: 1e-10,
                    p_ram_over_p_rest: Number.NaN,
                    gas_mass_msun: 1e9,
                    star_mass_msun: 2e10,
                  },
                ],
              }),
            );
          }
          return makeJsonResponse(
            makeCavitiesPayload({
              map_size: 4096,
              half_extent_kpc: -10,
              sigma_thresh: Number.NaN,
              beta_fit: { s0_sb: Number.NaN, rc_kpc: Number.NaN, beta: Number.NaN, r2_log: Number.NaN },
              cavities: [
                {
                  ...makeCavitiesPayload().cavities[0],
                  id: xss,
                  x_c_kpc: Number.NaN,
                  y_c_kpc: Number.NaN,
                  sigma_peak: Number.NaN,
                  a_kpc: Number.NaN,
                  b_kpc: Number.NaN,
                },
              ],
            }),
          );
        }
        if (u.includes('/shocks/')) return makeJsonResponse(makeShocksPayload());
        if (u.includes('/rps/')) return makeJsonResponse(makeRpsPayload());
        return makeJsonResponse(makeCavitiesPayload());
      }) as typeof fetch;

      try {
        const modal = new ShocksCavitiesModal();
        document.body.appendChild(modal.el);

        // Malformed payloads yield safe error banners
        mode = 'malformed';
        modal.open('shocks');
        await flushAsync();
        assert.match(modal.el.querySelector('.sc-status-banner[role="alert"]')?.textContent ?? '', /Invalid shock/);

        modal.el.querySelector<HTMLButtonElement>('[data-sc-tab="rps"]')?.click();
        await flushAsync();
        assert.match(modal.el.querySelector('.sc-status-banner[role="alert"]')?.textContent ?? '', /Invalid RPS/);

        modal.el.querySelector<HTMLButtonElement>('[data-sc-tab="cavities"]')?.click();
        await flushAsync();
        assert.match(modal.el.querySelector('.sc-status-banner[role="alert"]')?.textContent ?? '', /Invalid X-ray/);

        // NaN/Inf + XSS across all 3 tabs
        mode = 'nan';
        modal.el.querySelector<HTMLButtonElement>('[data-sc-tab="shocks"]')?.click();
        await flushAsync();
        assert.equal(/NaN|Infinity/.test(modal.el.textContent ?? ''), false, 'shocks leaked NaN/Inf');
        assert.equal(modal.el.querySelector('script'), null);

        modal.el.querySelector<HTMLButtonElement>('[data-sc-tab="rps"]')?.click();
        await flushAsync();
        assert.equal(/NaN|Infinity/.test(modal.el.textContent ?? ''), false, 'rps leaked NaN/Inf');
        assert.equal(modal.el.querySelector('script'), null);

        // Verify slider aria-labels and clamping
        const nSlider = modal.el.querySelector<HTMLInputElement>('[data-rps-nenv]')!;
        const vSlider = modal.el.querySelector<HTMLInputElement>('[data-rps-vrel]')!;
        assert.ok((nSlider.getAttribute('aria-label') ?? '').length > 5);
        assert.ok((vSlider.getAttribute('aria-label') ?? '').length > 5);
        nSlider.value = '99';
        nSlider.dispatchEvent(new Event('input', { bubbles: true }));
        assert.equal(nSlider.value, '-1.50');
        assert.ok(
          modal.el.querySelector('[data-slot="rps-nenv-val"] sup'),
          'n_env readout should preserve <sup> formatting on slider input',
        );
        assert.equal(
          modal.el.querySelector('[data-rps-preset="demo_jellyfish"]')?.getAttribute('aria-pressed'),
          'true',
        );
        vSlider.value = '99999';
        vSlider.dispatchEvent(new Event('input', { bubbles: true }));
        assert.equal(vSlider.value, '2500');

        modal.el.querySelector<HTMLButtonElement>('[data-sc-tab="cavities"]')?.click();
        await flushAsync();
        assert.equal(/NaN|Infinity/.test(modal.el.textContent ?? ''), false, 'cavities leaked NaN/Inf');
        assert.equal(modal.el.querySelector('script'), null);

        const sigSlider = modal.el.querySelector<HTMLInputElement>('[data-cav-sigma]')!;
        assert.ok((sigSlider.getAttribute('aria-label') ?? '').length > 5);
        sigSlider.value = '99';
        sigSlider.dispatchEvent(new Event('input', { bubbles: true }));
        assert.equal(sigSlider.value, '5.0');

        const countBeforeClose = calls;
        modal.close({ silent: true });
        await flushAsync(120);
        assert.equal(calls, countBeforeClose, 'cavity debounce timer must cancel on close');

        modal.destroy();
      } finally {
        globalThis.fetch = origFetch;
        restoreCanvas();
      }
    });
  });

  it('guards LaTeX export notification after destroy while clipboard promise is pending', async () => {
    await withDom(async ({ window, document }) => {
      const restoreCanvas = patchCanvasInDom(window);
      const origFetch = globalThis.fetch;
      const origNavDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
      const clipDef = deferred<void>();
      Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        value: { clipboard: { writeText: () => clipDef.promise } },
      });
      globalThis.fetch = (async () => makeJsonResponse(makeShocksPayload())) as typeof fetch;

      let notified = 0;
      try {
        const modal = new ShocksCavitiesModal({ onNotify: () => { notified += 1; } });
        document.body.appendChild(modal.el);
        modal.open('shocks');
        await flushAsync();
        modal.el.querySelector<HTMLButtonElement>('[data-action="export-latex"]')?.click();
        modal.destroy();
        clipDef.resolve(undefined);
        await flushAsync();
        assert.equal(notified, 0, 'onNotify must not fire after destroy');
      } finally {
        if (origNavDesc) {
          Object.defineProperty(globalThis, 'navigator', origNavDesc);
        }
        globalThis.fetch = origFetch;
        restoreCanvas();
      }
    });
  });

  it('re-fetches on reopen when closed during an in-flight ShocksCavitiesModal request', async () => {
    await withDom(async ({ window, document }) => {
      const restoreCanvas = patchCanvasInDom(window);
      const origFetch = globalThis.fetch;
      const pending: Array<{ body: string; signal: AbortSignal; d: Deferred<Response> }> = [];
      globalThis.fetch = ((_url: string, init?: RequestInit) => {
        const d = deferred<Response>();
        pending.push({ body: String(init?.body ?? ''), signal: init!.signal as AbortSignal, d });
        return d.promise;
      }) as typeof fetch;

      try {
        const modal = new ShocksCavitiesModal();
        document.body.appendChild(modal.el);
        modal.open('shocks');
        assert.equal(pending.length, 1);
        pending[0].d.resolve(makeJsonResponse(makeShocksPayload({ source_label: 'ICM' })));
        await flushAsync();
        assert.equal(modal.el.querySelector('[data-slot="source-pill"]')?.textContent, 'ICM');

        // Trigger preset change and close before the in-flight request settles
        modal.el.querySelector<HTMLButtonElement>('[data-shocks-preset="demo_cgm_outflow"]')?.click();
        assert.equal(pending.length, 2);
        modal.close({ silent: true });
        assert.equal(pending[1].signal.aborted, true);
        assert.equal(modal.el.querySelector('[data-slot="body"]')?.getAttribute('aria-busy'), 'false');

        // Reopen must re-fetch the aborted preset instead of rendering stale ICM data
        modal.open();
        assert.equal(pending.length, 3);
        assert.match(pending[2].body, /demo_cgm_outflow/);
        pending[2].d.resolve(makeJsonResponse(makeShocksPayload({ source_label: 'CGM Outflow' })));
        await flushAsync();
        assert.equal(modal.el.querySelector('[data-slot="source-pill"]')?.textContent, 'CGM Outflow');

        modal.destroy();
      } finally {
        globalThis.fetch = origFetch;
        restoreCanvas();
      }
    });
  });

  it('re-fetches on reopen after in-flight close and emits role="alert" on error with existing OutflowsLabModal data', async () => {
    await withDom(async ({ window, document }) => {
      const restoreCanvas = patchCanvasInDom(window);
      const origFetch = globalThis.fetch;
      const pending: Array<{ url: string; body: string; signal: AbortSignal; d: Deferred<Response> }> = [];
      globalThis.fetch = ((url: string, init?: RequestInit) => {
        const d = deferred<Response>();
        pending.push({
          url: String(url),
          body: String(init?.body ?? ''),
          signal: init!.signal as AbortSignal,
          d,
        });
        return d.promise;
      }) as typeof fetch;

      try {
        const modal = new OutflowsLabModal();
        document.body.appendChild(modal.el);
        modal.open();
        assert.equal(pending.length, 1);
        pending[0].d.resolve(
          makeJsonResponse(
            makeOutflowsPayload({
              source_label: 'Starburst Wind',
              loading: {
                ...makeOutflowsPayload().loading,
                bins: [
                  {
                    ...makeOutflowsPayload().loading.bins[0],
                    eta_m_total: 1e308,
                    mdot_out_total: 1e308,
                    mdot_in_total: 1e308,
                  },
                ],
              },
              bernoulli: {
                ...makeOutflowsPayload().bernoulli,
                map_vr_kms: [1, 2], // shorter than map_size * map_size (16), safely skipped
              },
            }),
          ),
        );
        await flushAsync();

        // Start in-flight source switch, then close before completion
        const srcSel = modal.el.querySelector<HTMLSelectElement>('[data-slot="of-source"]')!;
        srcSel.value = 'demo_dwarf_blowout';
        srcSel.dispatchEvent(new Event('change', { bubbles: true }));
        assert.equal(pending.length, 2);
        assert.equal(modal.el.querySelector('[data-slot="of-status"]')?.textContent, 'Computing...');

        modal.close({ silent: true });
        assert.equal(pending[1].signal.aborted, true);
        assert.notEqual(
          modal.el.querySelector('[data-slot="of-status"]')?.textContent,
          'Computing...',
          'status must reset on close during an in-flight request',
        );

        // Reopen must re-fetch demo_dwarf_blowout
        modal.open();
        assert.equal(pending.length, 3);
        assert.match(pending[2].body, /demo_dwarf_blowout/);
        pending[2].d.resolve(makeJsonResponse(makeOutflowsPayload({ source: 'demo_dwarf_blowout', source_label: 'Dwarf Blowout' })));
        await flushAsync();

        // Start in-flight DTB-only fetch, close, reopen -> must re-fetch DTB
        modal.el.querySelector<HTMLButtonElement>('[data-of-ion="OVI"]')?.click();
        assert.equal(pending.length, 4);
        assert.match(pending[3].url, /down-the-barrel/);
        assert.equal(modal.el.querySelector('[data-slot="of-status"]')?.textContent, 'Synthesizing DTB...');
        modal.close({ silent: true });
        assert.equal(pending[3].signal.aborted, true);
        assert.notEqual(modal.el.querySelector('[data-slot="of-status"]')?.textContent, 'Synthesizing DTB...');

        modal.open();
        assert.equal(pending.length, 5);
        assert.match(pending[4].url, /down-the-barrel/);
        pending[4].d.resolve(makeJsonResponse(makeOutflowsPayload().dtb));
        await flushAsync();

        // Subsequent full-analysis failure when data already exists must emit role="alert"
        srcSel.value = 'active';
        srcSel.dispatchEvent(new Event('change', { bubbles: true }));
        assert.equal(pending.length, 6);
        pending[5].d.resolve(new Response('no snapshot', { status: 400 }));
        await flushAsync();
        const alertEl = modal.el.querySelector('[data-slot="of-kpi-strip"] [role="alert"]');
        assert.ok(alertEl, 'expected role="alert" when subsequent fetch fails after data loaded');
        assert.equal(alertEl!.getAttribute('aria-live'), 'polite');
        assert.match(alertEl!.textContent ?? '', /HTTP 400/);

        modal.destroy();
      } finally {
        globalThis.fetch = origFetch;
        restoreCanvas();
      }
    });
  });
});
