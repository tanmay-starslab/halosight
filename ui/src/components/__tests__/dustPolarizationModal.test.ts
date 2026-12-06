import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { withDom } from '../../test/domHarness';
import { DustPolarizationModal } from '../DustPolarizationModal';

function makeMockSynth(overrides: Record<string, unknown> = {}) {
  const n = 16;
  const total = n * n;
  return {
    preset_id: 'orion_a_alma',
    preset_label: 'Orion A Filament / ALMA Band 7',
    band_id: 'alma_band7',
    band_label: 'ALMA Band 7 (870 um / 345 GHz)',
    freq_ghz: 345,
    wavelength_um: 870,
    beam_arcsec: 0.8,
    axis: 'z',
    axis_label: 'XY (Face-On)',
    source_note: 'Calibrated 3D MHD preset',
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
    n_rat_cm2: 1e21,
    stokes_i_mjy_sr: Array.from({ length: total }, (_, i) => 10 + (i % n)),
    stokes_q_mjy_sr: Array.from({ length: total }, (_, i) => ((i % 2 === 0 ? 1 : -1) * 1.2)),
    stokes_u_mjy_sr: Array.from({ length: total }, () => 0.4),
    pol_frac: Array.from({ length: total }, () => 0.08),
    chi_deg: Array.from({ length: total }, () => 15),
    theta_b_deg: Array.from({ length: total }, () => 105),
    log10_nh_cm2: Array.from({ length: total }, (_, i) => 20.8 + ((i % n) / n) * 2.0),
    b_los_ug: Array.from({ length: total }, (_, i) => (i % 5) - 2),
    b_true_3d_ug: Array.from({ length: total }, () => 120),
    b_true_pos_ug: Array.from({ length: total }, () => 105),
    mean_nh_cm3: Array.from({ length: total }, () => 1000),
    lic_drapery: Array.from({ length: total }, () => 0.5),
    i_max_mjy_sr: 26,
    i_min_pos_mjy_sr: 10,
    q_abs_max_mjy_sr: 1.2,
    u_abs_max_mjy_sr: 0.4,
    pol_frac_median_pct: 8.0,
    pol_frac_max_pct: 12.0,
    log10_nh_min: 20.8,
    log10_nh_max: 22.8,
    b_los_abs_max_ug: 2.0,
    b_true_median_ug: 120,
    elapsed_ms: 4.2,
    ...overrides,
  };
}

function makeMockHroDcf(opts: { lowPol?: boolean } = {}) {
  const low = Boolean(opts.lowPol);
  return {
    preset_id: 'orion_a_alma',
    preset_label: 'Orion A Filament / ALMA Band 7',
    band_id: 'alma_band7',
    band_label: 'ALMA Band 7 (870 um / 345 GHz)',
    hro_bins: [
      {
        log10_nh_center: 20.9,
        log10_nh_lo: 20.8,
        log10_nh_hi: 21.0,
        xi: 0.42,
        xi_err: 0.08,
        frac_parallel: 0.62,
        frac_perpendicular: 0.25,
        pixel_count: 24,
        pol_frac_median_pct: low ? 0.22 : 11.2,
        pol_frac_p16_pct: low ? 0.14 : 9.0,
        pol_frac_p84_pct: low ? 0.27 : 13.5,
        rat_model_pct: low ? 0.26 : 12.0,
      },
      {
        log10_nh_center: 22.4,
        log10_nh_lo: 22.2,
        log10_nh_hi: 22.6,
        xi: -0.36,
        xi_err: 0.09,
        frac_parallel: 0.22,
        frac_perpendicular: 0.58,
        pixel_count: 24,
        pol_frac_median_pct: low ? 0.11 : 4.2,
        pol_frac_p16_pct: low ? 0.08 : 3.1,
        pol_frac_p84_pct: low ? 0.16 : 5.6,
        rat_model_pct: low ? 0.12 : 4.5,
      },
    ],
    angle_hist: [
      { phi_center_deg: 5, low_nh_pdf: 0.22, high_nh_pdf: 0.06 },
      { phi_center_deg: 85, low_nh_pdf: 0.05, high_nh_pdf: 0.24 },
    ],
    xi_global: 0.08,
    xi_low_nh: 0.42,
    xi_high_nh: -0.36,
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
        pixel_count: 40,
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
        regime: 'Diffuse / Sub-critical (HI)',
      },
    ],
    elapsed_ms: 2.1,
  };
}

function makeMockBenchmarks() {
  return {
    presets: [],
    bands: [],
    crutcher_envelope: [
      { log10_nh_cm3: 1.0, b_max_ug: 10, b_median_ug: 5, b_crit_flux_ug: 1.2 },
      { log10_nh_cm3: 4.0, b_max_ug: 52, b_median_ug: 26, b_crit_flux_ug: 41 },
    ],
    zeeman_observations: [],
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
    bibtex_refs: [],
  };
}

async function flushMicrotasks(): Promise<void> {
  await new Promise((r) => setTimeout(r, 15));
}

describe('DustPolarizationModal behavioral DOM tests (happy-dom)', () => {
  it('supports Escape close, full ARIA tabpanel/roving-tabindex sync, destroy() guard, and non-snapping sigmaV presets', async () => {
    await withDom(async ({ window, document }) => {
      const origFetch = globalThis.fetch;
      const fetchUrls: string[] = [];
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        fetchUrls.push(url);
        if (url.includes('/api/dust-pol/analyze')) {
          return new Response(
            JSON.stringify({ synth: makeMockSynth(), hro_dcf: makeMockHroDcf() }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.includes('/api/dust-pol/benchmarks')) {
          return new Response(JSON.stringify(makeMockBenchmarks()), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url.includes('/api/dust-pol/export')) {
          return new Response(
            JSON.stringify({
              format: 'csv',
              filename: 'cgs_dust_pol_orion_a_alma_alma_band7.csv',
              content: 'section,label\nSUMMARY,test\n',
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response('{}', { status: 404 });
      }) as typeof fetch;

      try {
        let closeCount = 0;
        const modal = new DustPolarizationModal({
          onClose: () => {
            closeCount++;
          },
        });
        document.body.appendChild(modal.el);

        // Verify ARIA tablist / tabpanel linkage on initial shell
        const tabs = Array.from(modal.el.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
        assert.equal(tabs.length, 4);
        for (const tab of tabs) {
          const id = tab.getAttribute('id');
          const controls = tab.getAttribute('aria-controls');
          assert.ok(id && controls, `tab ${tab.dataset.tab} must have id and aria-controls`);
          const panel = modal.el.querySelector<HTMLElement>(`#${controls}`);
          assert.ok(panel, `missing tabpanel #${controls}`);
          assert.equal(panel.getAttribute('role'), 'tabpanel');
          assert.equal(panel.getAttribute('aria-labelledby'), id);
        }

        // Open modal -> uses atomic /api/dust-pol/analyze (never split /synthesize + /hro-dcf)
        modal.open();
        await flushMicrotasks();
        assert.equal(modal.isOpen(), true);
        assert.ok(fetchUrls.some((u) => u.includes('/api/dust-pol/analyze')));
        assert.equal(fetchUrls.some((u) => u.includes('/api/dust-pol/synthesize')), false);
        assert.equal(fetchUrls.some((u) => u.includes('/api/dust-pol/hro-dcf')), false);

        // Click second tab -> aria-selected and roving tabindex must sync
        tabs[1].click();
        assert.equal(tabs[0].getAttribute('aria-selected'), 'false');
        assert.equal(tabs[0].getAttribute('tabindex'), '-1');
        assert.equal(tabs[1].getAttribute('aria-selected'), 'true');
        assert.equal(tabs[1].getAttribute('tabindex'), '0');
        assert.equal(modal.el.querySelector('#dustpol-pane-hro_rat')?.hasAttribute('hidden'), false);
        assert.equal(modal.el.querySelector('#dustpol-pane-stokes')?.hasAttribute('hidden'), true);

        // ArrowRight roving keyboard navigation -> activates third tab
        tabs[1].focus();
        tabs[1].dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }) as unknown as Event,
        );
        assert.equal(tabs[2].getAttribute('aria-selected'), 'true');
        assert.equal(tabs[2].getAttribute('tabindex'), '0');
        assert.equal(tabs[1].getAttribute('tabindex'), '-1');

        // Preset sigmaV (0.72, 0.62) must NOT snap on #dustpol-sigmav
        const presetSel = modal.el.querySelector<HTMLSelectElement>('[data-slot="preset-select"]')!;
        const sigmaInp = modal.el.querySelector<HTMLInputElement>('#dustpol-sigmav')!;
        assert.equal(sigmaInp.getAttribute('step'), '0.01');
        for (const [presetId, expectedSigma] of [
          ['planck_353_cloud', '0.72'],
          ['starforge_core_pol2', '0.62'],
        ]) {
          presetSel.value = presetId;
          presetSel.dispatchEvent(new window.Event('change', { bubbles: true }) as unknown as Event);
          assert.equal(sigmaInp.value, expectedSigma, `${presetId} sigmaV snapped in DOM`);
        }

        // Escape key closes modal
        document.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }) as unknown as Event,
        );
        assert.equal(modal.isOpen(), false);
        assert.equal(closeCount, 1);

        // destroy() blocks subsequent open() calls and triggers zero network fetches
        const countBeforeDestroy = fetchUrls.length;
        modal.destroy();
        modal.open();
        await flushMicrotasks();
        assert.equal(modal.isOpen(), false);
        assert.equal(fetchUrls.length, countBeforeDestroy);
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });

  it('keeps drawRatDepolPlot curves and points inside plot frame [padT, padT + ph] for low-polarization parameters (p0=0.04, inc=15)', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/api/dust-pol/analyze')) {
          return new Response(
            JSON.stringify({
              synth: makeMockSynth({ p0_intrinsic: 0.04, inclination_deg: 15, pol_frac_median_pct: 0.22 }),
              hro_dcf: makeMockHroDcf({ lowPol: true }),
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response(JSON.stringify(makeMockBenchmarks()), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }) as typeof fetch;

      try {
        const modal = new DustPolarizationModal();
        document.body.appendChild(modal.el);

        const ratCanvas = modal.el.querySelector<HTMLCanvasElement>('[data-canvas="rat-depol"]')!;
        Object.defineProperty(ratCanvas, 'getBoundingClientRect', {
          value: () => ({ width: 520, height: 280, top: 0, left: 0, right: 520, bottom: 280 }),
        });

        const yCoords: number[] = [];
        const origGetCtx = ratCanvas.getContext.bind(ratCanvas);
        ratCanvas.getContext = ((type: string) => {
          const ctx = origGetCtx(type as '2d') as unknown as Record<string, (...args: number[]) => void>;
          if (!ctx) return null;
          const wrap = (name: string) => {
            const fn = ctx[name];
            ctx[name] = (...args: number[]) => {
              if (name === 'moveTo' || name === 'lineTo' || name === 'arc') {
                yCoords.push(args[1]);
              }
              return fn?.(...args);
            };
          };
          wrap('moveTo');
          wrap('lineTo');
          wrap('arc');
          return ctx as unknown as CanvasRenderingContext2D;
        }) as typeof ratCanvas.getContext;

        modal.open('hro_rat');
        await flushMicrotasks();

        // padT = 18, padB = 38, height = 280 => plot frame Y bounds [18, 242]
        assert.ok(yCoords.length > 0, 'expected drawRatDepolPlot to draw points/lines');
        const minY = Math.min(...yCoords);
        const maxY = Math.max(...yCoords);
        assert.ok(
          minY >= 18 - 1e-6 && maxY <= 242 + 1e-6,
          `drawRatDepolPlot drew outside [18, 242]: minY=${minY}, maxY=${maxY}`,
        );

        modal.destroy();
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });
});
