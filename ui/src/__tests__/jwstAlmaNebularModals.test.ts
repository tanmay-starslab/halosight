import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { withDom } from '../test/domHarness';
import { JwstAlmaModal } from '../components/JwstAlmaModal';
import { JwstNebularModal, parseAndValidateFluxInputs } from '../components/JwstNebularModal';

function makeJsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: '',
    json: () => Promise.resolve(body),
    text: () => Promise.resolve(JSON.stringify(body)),
    blob: () => Promise.resolve(new Blob([JSON.stringify(body)])),
  } as Response;
}

function makeTextResponse(body: string, status: number, statusText = ''): Response {
  return new Response(body, {
    status,
    statusText,
    headers: { 'Content-Type': 'text/plain' },
  });
}

function makeSampleAlmaPayload(overrides?: Record<string, unknown>) {
  return {
    source: 'demo_nebular_disk',
    provenance: 'offline-test',
    elapsed_ms: 12,
    csv: 'r_kpc,oh_true\n1.0,8.65\n',
    apj_latex: '\\begin{deluxetable}{cc}\\end{deluxetable}',
    bpt: {
      snapshot_name: 'offline_snap',
      num_cells: 64,
      size: 4,
      view: 'face-on',
      half_extent_kpc: 10,
      pixel_scale_kpc: 5,
      dust_law: 'calzetti2000',
      dust_law_label: 'Calzetti+00',
      r_v: 4.05,
      redshift: 0,
      agn_eddington_ratio: 0.01,
      map_ha: [1e-16, 2e-16, 0, NaN, 1e-16, 1e-16, 1e-16, 1e-16, 1e-16, 1e-16, 1e-16, 1e-16, 1e-16, 1e-16, 1e-16, 1e-16],
      map_hb: Array.from({ length: 16 }, () => 3e-17),
      map_oiii: Array.from({ length: 16 }, () => 1e-16),
      map_nii: Array.from({ length: 16 }, () => 2e-17),
      map_sii: Array.from({ length: 16 }, () => 1e-17),
      map_oii: Array.from({ length: 16 }, () => 1e-17),
      map_oi: Array.from({ length: 16 }, () => 1e-18),
      map_ebv: Array.from({ length: 16 }, () => 0.2),
      map_log_oiii_hb: Array.from({ length: 16 }, () => 0.1),
      map_log_nii_ha: Array.from({ length: 16 }, () => -0.5),
      map_oh_true: Array.from({ length: 16 }, () => 8.6),
      map_oh_o3n2: Array.from({ length: 16 }, () => 8.55),
      map_bpt_class: Array.from({ length: 16 }, () => 1),
      spaxels: [
        {
          x_pix: 1,
          y_pix: 1,
          r_kpc: 2.5,
          log_nii_ha: -0.5,
          log_sii_ha: -0.6,
          log_oi_ha: -1.4,
          log_oiii_hb: 0.2,
          ew_ha_ang: 25,
          ebv: 0.15,
          oh_true: 8.65,
          oh_n2: 8.6,
          oh_o3n2: 8.58,
          ha_sb_log10: -16,
          bpt_class: 1,
          whan_class: 1,
        },
        {
          x_pix: 2,
          y_pix: 2,
          r_kpc: NaN,
          log_nii_ha: NaN,
          log_sii_ha: Infinity,
          log_oi_ha: -1.2,
          log_oiii_hb: NaN,
          ew_ha_ang: NaN,
          ebv: NaN,
          oh_true: NaN,
          oh_n2: NaN,
          oh_o3n2: NaN,
          ha_sb_log10: -16,
          bpt_class: 3,
          whan_class: 3,
        },
      ],
      fractions: {
        n_detected: 2,
        f_sf: 0.5,
        f_composite: 0.2,
        f_seyfert: 0.2,
        f_liner: 0.1,
        f_retired: 0.0,
        f_agn_total: 0.3,
      },
      whan_fractions: {
        n_detected: 2,
        f_sf: 0.5,
        f_composite: 0.0,
        f_seyfert: 0.5,
        f_liner: 0.0,
        f_retired: 0.0,
        f_agn_total: 0.5,
      },
      curves: {
        kauffmann03_nii: [{ x: -1.2, y: 1.0 }, { x: NaN, y: NaN }, { x: -0.2, y: -0.4 }],
        kewley01_nii: [{ x: -1.2, y: 1.2 }, { x: 0.2, y: -0.5 }],
        schawinski07_nii: [{ x: -0.2, y: -0.2 }, { x: 0.4, y: 0.8 }],
        kewley01_sii: [{ x: -1.2, y: 1.0 }, { x: 0.2, y: -0.4 }],
        kewley06_sii: [{ x: -0.3, y: 0.1 }, { x: 0.3, y: 0.8 }],
        kewley01_oi: [{ x: -2.0, y: 1.0 }, { x: -0.6, y: -0.3 }],
        kewley06_oi: [{ x: -1.0, y: 0.1 }, { x: -0.2, y: 0.8 }],
      },
      metallicity: {
        r_eff_kpc: 4.0,
        central_oh_true: 8.75,
        central_oh_o3n2: 8.7,
        slope_true_dex_kpc: -0.04,
        slope_true_dex_re: -0.16,
        slope_n2_dex_kpc: -0.03,
        slope_o3n2_dex_kpc: -0.035,
        slope_r23_dex_kpc: -0.025,
        mean_bias_o3n2_dex: -0.05,
        bins: [
          { r_kpc: 1, r_over_re: 0.25, oh_true: 8.75, oh_true_std: 0.05, oh_n2: 8.7, oh_o3n2: 8.68, oh_marino13: 8.6, oh_r23: 8.72, ebv_median: 0.2, n_spaxels: 4 },
          { r_kpc: 4, r_over_re: 1.0, oh_true: 8.62, oh_true_std: 0.06, oh_n2: 8.58, oh_o3n2: 8.56, oh_marino13: 8.5, oh_r23: 8.6, ebv_median: 0.12, n_spaxels: 6 },
        ],
      },
      total_l_ha_obs_erg_s: 1e41,
      total_l_ha_int_erg_s: 2e41,
      sfr_ha_msun_yr: 2.5,
      median_ebv_mag: 0.15,
      median_av_mag: 0.61,
      elapsed_ms: 8,
    },
    sed: {
      snapshot_name: 'offline_snap',
      redshift: 0,
      distance_mpc: 100,
      dust_law: 'calzetti2000',
      dust_law_label: 'Calzetti+00',
      av_mag: 0.6,
      t_dust_cold_k: 25,
      t_dust_warm_k: 80,
      dust_beta: 1.8,
      pah_fraction: 0.05,
      m_star_msun: 1e10,
      m_dust_msun: 1e8,
      sfr_msun_yr: 2.5,
      l_uv_lsun: 1e10,
      l_abs_lsun: 5e9,
      l_ir_lsun: 2e10,
      l_bol_lsun: 3e10,
      energy_balance_rel_err: 0.001,
      irx_log10: 0.3,
      uv_beta_slope: -1.4,
      sfr_ir_msun_yr: 3.1,
      lambda_rest_um: [0.2, 1.0, 10, 100, 1000],
      lambda_obs_um: [0.2, 1.0, 10, 100, 1000],
      nu_fnu_total_cgs: [1e-12, 2e-12, NaN, 3e-12, 1e-13],
      nu_fnu_stellar_unatt_cgs: [2e-12, 2e-12, 5e-13, 1e-15, 1e-17],
      nu_fnu_stellar_att_cgs: [1e-12, 2e-12, 5e-13, 1e-15, 1e-17],
      nu_fnu_nebular_cgs: [1e-14, 1e-14, 1e-14, 1e-16, 1e-18],
      nu_fnu_warm_pah_cgs: [1e-18, 1e-16, 1e-12, 1e-13, 1e-15],
      nu_fnu_cold_dust_cgs: [1e-20, 1e-18, 1e-14, 2.9e-12, 9.9e-14],
      fnu_total_mjy: [0.1, 0.5, 1.2, 50, 2.0],
      fnu_stellar_att_mjy: [0.1, 0.5, 0.2, 0.01, 0.001],
      fnu_dust_mjy: [0, 0, 1.0, 49.99, 1.999],
      filters: [
        {
          id: 'jwst_f444w',
          instrument: 'JWST NIRCam',
          band_name: 'F444W',
          lambda_eff_um: 4.44,
          lambda_min_um: 3.88,
          lambda_max_um: 4.99,
          flux_mjy: 0.4,
          flux_jy: 0.0004,
          ab_mag: 17.4,
          nu_fnu_cgs: 1.5e-12,
          sensitivity_5sigma_mjy: 0.001,
          snr_5sigma: 400,
        },
        {
          id: 'alma_b6',
          instrument: 'ALMA',
          band_name: 'Band 6',
          lambda_eff_um: 1200,
          lambda_min_um: 1100,
          lambda_max_um: 1300,
          flux_mjy: 2.0,
          flux_jy: 0.002,
          ab_mag: 15.6,
          nu_fnu_cgs: 1e-13,
          sensitivity_5sigma_mjy: 0.05,
          snr_5sigma: 40,
        },
      ],
      elapsed_ms: 4,
    },
    ...overrides,
  };
}

function makeSampleNebularPayload() {
  return {
    label: 'JADES-GS-z7',
    preset_id: 'jades_gs_z7',
    redshift: 7.28,
    observed_fluxes: { hbeta_4861: 100, oiii_5007: 670, halpha_6563: 286, nii_6584: 12.5 },
    dereddened_fluxes: { hbeta_4861: 100, oiii_5007: 670, halpha_6563: 286, nii_6584: 12.5 },
    dust: {
      law: 'cardelli89',
      law_label: 'Cardelli+89',
      r_v: 3.1,
      observed_ha_hb: 2.86,
      intrinsic_ha_hb: 2.86,
      k_hbeta: 3.6,
      k_halpha: 2.5,
      e_b_minus_v: 0.0,
      a_v_mag: 0.0,
      applied: true,
    },
    diagnostics: {
      log_nii_ha: -1.36,
      log_oiii_hb: 0.83,
      bpt_nii_class: 'star_forming',
      bpt_highz_shift_dx: 0.1,
      bpt_highz_shift_dy: 0.2,
      highz_jwst_sf_compatible: true,
      highz_jwst_note: '<b>escaped-note</b> High-z offset expected',
      log_sii_ha: null,
      vo87_sii_class: null,
      log_oi_ha: null,
      vo87_oi_class: null,
      ew_halpha_angstrom: 120,
      log_ew_halpha: 2.08,
      whan_class: 'pure_star_forming',
    },
    ne_sii: { doublet: 'SII', ratio: 1.1, low_density_asymptote: 1.4, high_density_asymptote: 0.4, ne_cm3: 320, regime: 'sensitive' },
    ne_oii: { doublet: 'OII', ratio: 1.0, low_density_asymptote: 1.5, high_density_asymptote: 0.3, ne_cm3: NaN, regime: 'sensitive' },
    adopted_ne_cm3: 320,
    direct_te: {
      oiii_4363_to_5007: 0.02,
      r_o3_ratio: 60,
      te_oiii_k: NaN,
      te_oii_k: 12000,
      log_o2plus_h: -4.2,
      log_o1plus_h: -4.8,
      direct_12_plus_log_oh: 7.9,
      z_over_zsun: Infinity,
    },
    strong_line: {
      log_n2: -1.36,
      o3n2_index: 2.19,
      log_r23: 0.85,
      log_o32: 0.7,
      oh_n2_pp04_linear: NaN,
      oh_n2_pp04_cubic: 8.0,
      oh_o3n2_pp04: 8.03,
      oh_o3n2_marino13: Infinity,
      oh_r23_branch: 'lower',
      oh_r23_sanders24: undefined,
      log_u_o32: -2.2,
    },
    curves: {
      bpt_nii_ke01: [{ x: -1.5, y: 1.2 }, { x: NaN, y: 0.1 }, { x: 0.2, y: -0.4 }],
      bpt_nii_ka03: [{ x: -1.5, y: 1.0 }, { x: -0.1, y: -0.5 }],
      bpt_nii_highz_jwst: [{ x: -1.5, y: 1.3 }, { x: -0.3, y: 0.2 }],
      bpt_nii_schawinski07: [{ x: -0.2, y: -0.1 }, { x: 0.4, y: 0.7 }],
      vo87_sii_ke01: [{ x: -1.4, y: 1.0 }, { x: 0.1, y: -0.3 }],
      vo87_sii_ke06_sy_liner: [{ x: -0.3, y: 0.0 }, { x: 0.3, y: 0.7 }],
      vo87_oi_ke01: [{ x: -2.0, y: 1.0 }, { x: -0.5, y: -0.3 }],
      vo87_oi_ke06_sy_liner: [{ x: -1.0, y: 0.1 }, { x: -0.2, y: 0.7 }],
    },
    benchmarks: [
      {
        id: 'jades_gs_z7',
        label: 'JADES-GS-z7',
        survey: 'JADES',
        redshift: 7.28,
        log_nii_ha: -1.36,
        log_oiii_hb: 0.83,
        log_sii_ha: -1.2,
        log_oi_ha: -1.9,
        log_ew_halpha: 2.08,
        bpt_nii_class: 'star_forming',
      },
      {
        id: 'local_star_forming',
        label: 'Bad Bench',
        survey: 'Test',
        redshift: NaN,
        log_nii_ha: NaN,
        log_oiii_hb: Infinity,
        log_sii_ha: null,
        log_oi_ha: null,
        log_ew_halpha: null,
        bpt_nii_class: 'star_forming',
      },
    ],
    csv: 'line,flux\nhbeta,100\n',
    apj_latex: '\\begin{deluxetable}{cc}\\end{deluxetable}',
  };
}

function trackGlobalListeners(win: Window & typeof globalThis) {
  const counts = new Map<string, number>();
  for (const target of [win, win.document] as unknown as EventTarget[]) {
    const tag = target === (win as unknown as EventTarget) ? 'window' : 'document';
    const add = target.addEventListener.bind(target);
    const remove = target.removeEventListener.bind(target);
    target.addEventListener = ((type: string, fn: EventListener, opt?: unknown) => {
      const key = `${tag}:${type}`;
      counts.set(key, (counts.get(key) ?? 0) + 1);
      return add(type, fn, opt as boolean);
    }) as typeof target.addEventListener;
    target.removeEventListener = ((type: string, fn: EventListener, opt?: unknown) => {
      const key = `${tag}:${type}`;
      counts.set(key, (counts.get(key) ?? 0) - 1);
      return remove(type, fn, opt as boolean);
    }) as typeof target.removeEventListener;
  }
  return counts;
}

describe('JwstAlmaModal hardening', () => {
  it('aborts in-flight initial analysis fetch on close and ignores late settlements', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      let analyzeSignal: AbortSignal | null | undefined;
      let rejectAnalyze!: (e: unknown) => void;
      globalThis.fetch = ((_input: RequestInfo | URL, init?: RequestInit) => {
        analyzeSignal = init?.signal;
        return new Promise<Response>((_resolve, reject) => {
          rejectAnalyze = reject;
        });
      }) as typeof fetch;

      try {
        const modal = new JwstAlmaModal();
        document.body.appendChild(modal.el);
        modal.open();
        await new Promise((r) => setTimeout(r, 10));

        assert.equal(analyzeSignal?.aborted, false);
        const statusBefore = modal.el.querySelector('[data-slot="ja-status"]')?.textContent;
        modal.close({ silent: true });
        assert.equal(analyzeSignal?.aborted, true, 'initial analysis fetch must abort on close');

        rejectAnalyze(new Error('late analyze failure'));
        await new Promise((r) => setTimeout(r, 20));
        assert.equal(modal.el.querySelector('[data-slot="ja-status"]')?.textContent, statusBefore);

        modal.destroy();
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });

  it('aborts in-flight analysis, SED, and FITS fetches on close and ignores late settlements', async () => {
    await withDom(async ({ window, document }) => {
      const origFetch = globalThis.fetch;
      const calls: Array<{ url: string; signal: AbortSignal | null | undefined }> = [];
      const pending: Array<{ resolve: (r: Response) => void; reject: (e: unknown) => void }> = [];
      let callIdx = 0;

      globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        calls.push({ url, signal: init?.signal });
        callIdx += 1;
        if (callIdx === 1) {
          return Promise.resolve(makeJsonResponse(makeSampleAlmaPayload()));
        }
        return new Promise<Response>((resolve, reject) => {
          pending.push({ resolve, reject });
        });
      }) as typeof fetch;

      const notices: string[] = [];
      const listenerCounts = trackGlobalListeners(window as unknown as Window & typeof globalThis);
      const baseline = new Map(listenerCounts);

      try {
        const modal = new JwstAlmaModal({ onNotify: (m) => notices.push(m) });
        document.body.appendChild(modal.el);
        modal.open();
        await new Promise((r) => setTimeout(r, 20));
        assert.equal(calls.length, 1);

        // Trigger SED-only debounced fetch and FITS download fetch
        const zSlider = modal.el.querySelector<HTMLInputElement>('[data-slot="ja-z-slider"]')!;
        zSlider.value = '4.5';
        zSlider.dispatchEvent(new Event('input', { bubbles: true }));
        await new Promise((r) => setTimeout(r, 120));

        const fitsBtn = modal.el.querySelector<HTMLButtonElement>('[data-ja-fits]')!;
        fitsBtn.click();
        await new Promise((r) => setTimeout(r, 10));

        assert.ok(calls.length >= 3, 'expected analysis, SED, and FITS fetches');
        const sedSignal = calls[1].signal;
        const fitsSignal = calls[2].signal;
        assert.equal(sedSignal?.aborted, false);
        assert.equal(fitsSignal?.aborted, false);

        const statusBefore = modal.el.querySelector('[data-slot="ja-status"]')?.textContent;
        modal.close({ silent: true });
        assert.equal(sedSignal?.aborted, true, 'SED fetch must abort on close');
        assert.equal(fitsSignal?.aborted, true, 'FITS fetch must abort on close');

        for (const p of pending) {
          p.reject(new Error('late failure after close'));
        }
        await new Promise((r) => setTimeout(r, 20));
        assert.equal(modal.el.querySelector('[data-slot="ja-status"]')?.textContent, statusBefore);
        assert.deepEqual(notices, [], 'no late notifications after close');

        modal.destroy();
        modal.destroy(); // double-destroy is safe
        modal.open(); // open after destroy is a no-op
        assert.equal(modal.isOpen(), false);
        assert.equal(modal.el.isConnected, false);

        for (const [k, n] of listenerCounts) {
          assert.ok(n <= (baseline.get(k) ?? 0), `listener ${k} leaked (net ${n})`);
        }
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });

  it('clamps out-of-bounds and non-finite redshift inputs and updates aria-valuenow', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      globalThis.fetch = (() => new Promise(() => {})) as typeof fetch;
      try {
        const modal = new JwstAlmaModal();
        document.body.appendChild(modal.el);
        modal.open();

        const zSlider = modal.el.querySelector<HTMLInputElement>('[data-slot="ja-z-slider"]')!;
        const zVal = modal.el.querySelector<HTMLElement>('[data-slot="ja-z-val"]')!;

        zSlider.value = '42';
        zSlider.dispatchEvent(new Event('input', { bubbles: true }));
        assert.equal(zVal.textContent, '10.0');
        assert.equal(zSlider.getAttribute('aria-valuenow'), '10.0');
        assert.equal(Number(zSlider.value), 10);

        zSlider.value = '-5';
        zSlider.dispatchEvent(new Event('input', { bubbles: true }));
        assert.equal(zVal.textContent, '0.0');
        assert.equal(zSlider.getAttribute('aria-valuenow'), '0.0');

        zSlider.value = '3.4';
        zSlider.dispatchEvent(new Event('input', { bubbles: true }));
        assert.equal(zVal.textContent, '3.4');

        // Bypass HTML range sanitization to verify JS clampRedshift guard directly
        const savedVal = Object.getOwnPropertyDescriptor(zSlider, 'value');
        let rawVal = 'not-a-number';
        Object.defineProperty(zSlider, 'value', {
          configurable: true,
          get: () => rawVal,
          set: (v: string) => {
            rawVal = String(v);
          },
        });
        try {
          zSlider.dispatchEvent(new Event('input', { bubbles: true }));
          assert.equal(zVal.textContent, '3.4');
          assert.equal(zSlider.getAttribute('aria-valuenow'), '3.4');
          assert.equal(rawVal, '3.4');

          rawVal = '999';
          zSlider.dispatchEvent(new Event('input', { bubbles: true }));
          assert.equal(zVal.textContent, '10.0');
          assert.equal(zSlider.getAttribute('aria-valuenow'), '10.0');
          assert.equal(rawVal, '10.0');

          rawVal = '-12';
          zSlider.dispatchEvent(new Event('input', { bubbles: true }));
          assert.equal(zVal.textContent, '0.0');
          assert.equal(zSlider.getAttribute('aria-valuenow'), '0.0');
          assert.equal(rawVal, '0.0');
        } finally {
          if (savedVal) Object.defineProperty(zSlider, 'value', savedVal);
          else delete (zSlider as unknown as { value?: string }).value;
        }

        modal.close({ silent: true });
        modal.destroy();
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });

  it('closes on Escape and plain backdrop click, while blocking drag-from-dialog backdrop close', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      globalThis.fetch = (() => new Promise(() => {})) as typeof fetch;
      try {
        const modal = new JwstAlmaModal();
        document.body.appendChild(modal.el);
        const dialog = modal.el.querySelector<HTMLElement>('[data-jwst-alma-dialog]')!;

        modal.open();
        assert.equal(modal.isOpen(), true);

        // Drag starting inside dialog and ending on backdrop must NOT close
        dialog.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 }));
        modal.el.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, button: 0 }));
        modal.el.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0 }));
        assert.equal(modal.isOpen(), true, 'drag from dialog must not close modal');

        // Plain backdrop click closes
        modal.el.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0 }));
        assert.equal(modal.isOpen(), false);
        assert.equal(modal.el.getAttribute('aria-hidden'), 'true');

        // Escape closes when open
        modal.open();
        assert.equal(modal.isOpen(), true);
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        assert.equal(modal.isOpen(), false);

        modal.destroy();
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });

  it('handles non-JSON HTTP errors, malformed payloads, and non-finite metrics safely', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      let mode: 'http502' | 'malformed' | 'nonfinite' = 'http502';
      globalThis.fetch = (() => {
        if (mode === 'http502') return Promise.resolve(makeTextResponse('<html>Bad Gateway</html>', 502, 'Bad Gateway'));
        if (mode === 'malformed') return Promise.resolve(makeJsonResponse({ nope: true }));
        const payload = makeSampleAlmaPayload();
        payload.elapsed_ms = NaN;
        payload.bpt.sfr_ha_msun_yr = NaN;
        payload.bpt.median_ebv_mag = Infinity;
        payload.bpt.metallicity.slope_true_dex_kpc = NaN;
        payload.sed.l_ir_lsun = NaN;
        payload.sed.filters[0].ab_mag = NaN;
        payload.sed.filters[0].snr_5sigma = Infinity;
        payload.sed.filters[0].lambda_eff_um = NaN;
        payload.bpt.fractions.f_sf = NaN;
        return Promise.resolve(makeJsonResponse(payload));
      }) as typeof fetch;

      try {
        const notices: string[] = [];
        const modal = new JwstAlmaModal({ onNotify: (m) => notices.push(m) });
        document.body.appendChild(modal.el);
        modal.open();
        await new Promise((r) => setTimeout(r, 20));
        assert.match(modal.el.querySelector('[data-slot="ja-status"]')?.textContent ?? '', /Bad Gateway/);

        mode = 'malformed';
        const srcSel = modal.el.querySelector<HTMLSelectElement>('[data-slot="ja-source"]')!;
        srcSel.value = 'demo_starburst';
        srcSel.dispatchEvent(new Event('change', { bubbles: true }));
        await new Promise((r) => setTimeout(r, 20));
        assert.match(modal.el.querySelector('[data-slot="ja-status"]')?.textContent ?? '', /Invalid nebular SED analysis payload/);

        mode = 'nonfinite';
        srcSel.value = 'demo_nebular_disk';
        srcSel.dispatchEvent(new Event('change', { bubbles: true }));
        await new Promise((r) => setTimeout(r, 20));
        const kpiText = modal.el.querySelector('[data-slot="ja-kpi-strip"]')?.textContent ?? '';
        const photText = modal.el.querySelector('[data-slot="ja-phot-tbody"]')?.textContent ?? '';
        const legendText = modal.el.querySelector('[data-slot="ja-bpt-legend"]')?.textContent ?? '';
        assert.doesNotMatch(kpiText, /\bNaN\b|\bInfinity\b/);
        assert.doesNotMatch(photText, /\bNaN\b|\bInfinity\b/);
        assert.doesNotMatch(legendText, /\bNaN\b|\bInfinity\b/);

        // Invalid control values are ignored cleanly
        const prevSource = (modal as unknown as { source: string }).source;
        srcSel.value = 'bogus_source';
        srcSel.dispatchEvent(new Event('change', { bubbles: true }));
        assert.equal((modal as unknown as { source: string }).source, prevSource);

        // Missing clipboard falls back safely without throwing
        const origClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
        Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
        try {
          modal.el.querySelector<HTMLButtonElement>('[data-ja-latex]')?.click();
          await new Promise((r) => setTimeout(r, 15));
          assert.ok(notices.includes('LaTeX Ready'));
        } finally {
          if (origClipboard) Object.defineProperty(navigator, 'clipboard', origClipboard);
        }

        modal.destroy();
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });

  it('ignores stale fetchSedOnly HTTP error body after close/reopen and refreshes aborted SED on reopen', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      let resolveErrJson!: (v: unknown) => void;
      const sedUrls: string[] = [];
      let callIdx = 0;

      globalThis.fetch = ((input: RequestInfo | URL) => {
        const url = String(input);
        callIdx += 1;
        if (callIdx === 1) {
          return Promise.resolve(makeJsonResponse(makeSampleAlmaPayload()));
        }
        sedUrls.push(url);
        if (sedUrls.length === 1) {
          return Promise.resolve({
            ok: false,
            status: 500,
            statusText: 'Internal Server Error',
            json: () =>
              new Promise((resolve) => {
                resolveErrJson = resolve;
              }),
          } as Response);
        }
        return Promise.resolve(makeJsonResponse(makeSampleAlmaPayload().sed));
      }) as typeof fetch;

      try {
        const modal = new JwstAlmaModal();
        document.body.appendChild(modal.el);
        modal.open();
        await new Promise((r) => setTimeout(r, 20));
        const statusAfterInitial = modal.el.querySelector('[data-slot="ja-status"]')?.textContent;

        const zSlider = modal.el.querySelector<HTMLInputElement>('[data-slot="ja-z-slider"]')!;
        zSlider.value = '2.5';
        zSlider.dispatchEvent(new Event('input', { bubbles: true }));
        await new Promise((r) => setTimeout(r, 120));
        assert.equal(sedUrls.length, 1);

        // Close while error json() body is still pending, then resolve error body after close & reopen
        modal.close({ silent: true });
        modal.open();
        await new Promise((r) => setTimeout(r, 20));
        assert.equal(sedUrls.length, 2, 'reopen after aborting in-flight SED fetch triggers pendingSedRefresh');

        resolveErrJson({ error: 'stale SED failure' });
        await new Promise((r) => setTimeout(r, 20));
        assert.equal(modal.el.querySelector('[data-slot="ja-status"]')?.textContent, statusAfterInitial);

        modal.destroy();
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });

  it('rejects missing map_bpt_class and guards missing filter instrument cleanly', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      let mode: 'missing_bpt_map' | 'missing_instrument' = 'missing_bpt_map';
      globalThis.fetch = (() => {
        const payload = makeSampleAlmaPayload();
        if (mode === 'missing_bpt_map') {
          delete (payload.bpt as Record<string, unknown>).map_bpt_class;
          return Promise.resolve(makeJsonResponse(payload));
        }
        (payload.sed.filters[0] as unknown as Record<string, unknown>).instrument = undefined;
        return Promise.resolve(makeJsonResponse(payload));
      }) as typeof fetch;

      try {
        const modal = new JwstAlmaModal();
        document.body.appendChild(modal.el);
        modal.open();
        await new Promise((r) => setTimeout(r, 20));
        assert.match(modal.el.querySelector('[data-slot="ja-status"]')?.textContent ?? '', /Invalid nebular SED analysis payload/);

        mode = 'missing_instrument';
        const srcSel = modal.el.querySelector<HTMLSelectElement>('[data-slot="ja-source"]')!;
        srcSel.value = 'demo_starburst';
        srcSel.dispatchEvent(new Event('change', { bubbles: true }));
        await new Promise((r) => setTimeout(r, 20));
        assert.doesNotMatch(modal.el.querySelector('[data-slot="ja-status"]')?.textContent ?? '', /Error:/);

        modal.destroy();
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });
});

describe('JwstNebularModal hardening', () => {
  it('aborts both presets and analyze fetches on close and prevents late DOM mutation', async () => {
    await withDom(async ({ window, document }) => {
      const origFetch = globalThis.fetch;
      const signals: Array<{ url: string; signal: AbortSignal | null | undefined }> = [];
      const pending: Array<{ reject: (e: unknown) => void }> = [];

      globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        signals.push({ url, signal: init?.signal });
        return new Promise<Response>((_resolve, reject) => {
          pending.push({ reject });
        });
      }) as typeof fetch;

      const listenerCounts = trackGlobalListeners(window as unknown as Window & typeof globalThis);
      const baseline = new Map(listenerCounts);

      try {
        const modal = new JwstNebularModal();
        document.body.appendChild(modal.el);
        const openPromise = modal.open();
        await new Promise((r) => setTimeout(r, 10));

        assert.equal(signals.length, 1);
        assert.match(signals[0].url, /\/presets$/);
        assert.equal(signals[0].signal?.aborted, false);

        // Roving tablist binds immediately on open before network completes
        const tabs = Array.from(modal.el.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
        tabs[0].focus();
        tabs[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
        assert.equal(document.activeElement, tabs[1], 'roving tablist ArrowRight works immediately on open');

        modal.close({ silent: true });
        assert.equal(signals[0].signal?.aborted, true, 'presets fetch must abort on close');

        for (const p of pending) p.reject(new Error('late presets failure'));
        await openPromise;
        await new Promise((r) => setTimeout(r, 15));
        assert.equal(modal.el.querySelector('#jwst-neb-error')?.textContent, '');

        modal.dispose();
        modal.destroy();
        assert.equal(modal.el.isConnected, false);
        await modal.open(); // no-op after destroy
        assert.equal(modal.isOpen(), false);

        for (const [k, n] of listenerCounts) {
          assert.ok(n <= (baseline.get(k) ?? 0), `listener ${k} leaked (net ${n})`);
        }
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });

  it('rejects out-of-bounds redshift and non-finite fluxes before fetching', async () => {
    const infReq = parseAndValidateFluxInputs({
      hbeta_4861: 'Infinity',
      oiii_5007: '-Infinity',
      halpha_6563: '286',
      nii_6584: '12',
    });
    assert.equal(infReq.ok, false);
    if (!infReq.ok) {
      assert.deepEqual(infReq.invalidKeys, ['hbeta_4861', 'oiii_5007']);
    }

    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      let analyzeCalls = 0;
      globalThis.fetch = ((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith('/presets')) {
          return Promise.resolve(makeJsonResponse({ presets: [] }));
        }
        analyzeCalls += 1;
        return Promise.resolve(makeJsonResponse(makeSampleNebularPayload()));
      }) as typeof fetch;

      try {
        const modal = new JwstNebularModal();
        document.body.appendChild(modal.el);
        await modal.open();
        analyzeCalls = 0;

        const zInput = modal.el.querySelector<HTMLInputElement>('#jwst-neb-z')!;
        const analyzeBtn = modal.el.querySelector<HTMLButtonElement>('[data-action="analyze"]')!;
        const errEl = modal.el.querySelector<HTMLElement>('#jwst-neb-error')!;

        zInput.value = '25';
        analyzeBtn.click();
        await new Promise((r) => setTimeout(r, 15));
        assert.equal(analyzeCalls, 0, 'z > 20 must not send analyze request');
        assert.equal(zInput.getAttribute('aria-invalid'), 'true');
        assert.match(errEl.textContent ?? '', /between 0 and 20/);

        zInput.value = '-1';
        analyzeBtn.click();
        await new Promise((r) => setTimeout(r, 15));
        assert.equal(analyzeCalls, 0, 'z < 0 must not send analyze request');

        modal.destroy();
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });

  it('closes on Escape and plain overlay click, blocks drag-from-dialog close, and safely renders errors & non-finite cards', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      let mode: 'http502' | 'malformed' | 'nonfinite' = 'http502';
      globalThis.fetch = ((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith('/presets')) {
          return Promise.resolve(makeJsonResponse({ presets: [] }));
        }
        if (mode === 'http502') {
          return Promise.resolve(makeTextResponse('<b>502 Bad Gateway</b>', 502, 'Bad Gateway'));
        }
        if (mode === 'malformed') {
          return Promise.resolve(makeJsonResponse({ broken: true }));
        }
        return Promise.resolve(makeJsonResponse(makeSampleNebularPayload()));
      }) as typeof fetch;

      try {
        const modal = new JwstNebularModal();
        document.body.appendChild(modal.el);
        await modal.open();

        // Non-JSON 502 error rendered safely as textContent
        const errEl = modal.el.querySelector<HTMLElement>('#jwst-neb-error')!;
        assert.match(errEl.textContent ?? '', /Bad Gateway/);
        assert.equal(errEl.children.length, 0);

        // Drag from dialog to overlay must NOT close
        const dialog = modal.el.querySelector<HTMLElement>('.jwst-neb-dialog')!;
        dialog.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 }));
        modal.el.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, button: 0 }));
        modal.el.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0 }));
        assert.equal(modal.isOpen(), true);

        // Escape closes
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        assert.equal(modal.isOpen(), false);

        // Reopen with malformed JSON
        mode = 'malformed';
        await modal.open();
        assert.match(errEl.textContent ?? '', /Invalid nebular diagnostic payload/);

        // Reopen with non-finite fields and XSS-like note string
        mode = 'nonfinite';
        modal.close({ silent: true });
        await modal.open();
        const cards = modal.el.querySelector<HTMLElement>('#jwst-neb-cards')!;
        assert.doesNotMatch(cards.textContent ?? '', /\bNaN\b|\bInfinity\b/);
        assert.equal(cards.querySelector('b'), null, 'diagnostic note must be escaped');
        assert.match(cards.textContent ?? '', /<b>escaped-note<\/b>/);

        // Plain overlay click closes
        modal.el.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0 }));
        assert.equal(modal.isOpen(), false);

        modal.destroy();
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });

  it('aborts in-flight analyze fetch on close and ignores stale open() presets/reopen races', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      let resolvePresets1!: (r: Response) => void;
      let presetsCount = 0;
      let analyzeCalls = 0;
      let analyzeSignal: AbortSignal | null | undefined;
      let rejectAnalyze!: (e: unknown) => void;

      globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith('/presets')) {
          presetsCount += 1;
          if (presetsCount === 1) {
            return new Promise<Response>((resolve) => {
              resolvePresets1 = resolve;
            });
          }
          return Promise.resolve(
            makeJsonResponse({
              presets: [
                null,
                { id: 'bad_no_fluxes', label: 'Bad' },
                {
                  id: 'jades_gs_z7',
                  label: 'JADES-GS-z7',
                  survey: 'JADES',
                  instrument: 'NIRSpec',
                  redshift: NaN,
                  citation: 'Test',
                  summary: 'Test',
                  fluxes: { hbeta_4861: 100, oiii_5007: 670, halpha_6563: 286, nii_6584: 12.5 },
                },
              ],
            }),
          );
        }
        analyzeCalls += 1;
        analyzeSignal = init?.signal;
        return new Promise<Response>((_resolve, reject) => {
          rejectAnalyze = reject;
        });
      }) as typeof fetch;

      try {
        const modal = new JwstNebularModal();
        document.body.appendChild(modal.el);

        // Start p1, close before p1 presets resolves, then start p2 immediately
        const p1 = modal.open();
        await new Promise((r) => setTimeout(r, 10));
        modal.close({ silent: true });
        const p2 = modal.open();
        await new Promise((r) => setTimeout(r, 10));

        // Resolve p1's stale presets response while p2 is running; p1 must NOT call runAnalysis()
        resolvePresets1(makeJsonResponse({ presets: [] }));
        await p1;
        assert.equal(analyzeCalls, 1, 'only p2 may start analyze after p1 was superseded');
        assert.equal(analyzeSignal?.aborted, false);

        // Malformed presets were filtered and NaN redshift did not throw
        assert.equal(modal.el.querySelectorAll('#jwst-neb-preset option').length, 1);

        // Closing while analyze is in-flight aborts analyze signal and suppresses error DOM updates
        modal.close({ silent: true });
        assert.equal(analyzeSignal?.aborted, true, 'in-flight analyze fetch must abort on close');
        rejectAnalyze(new Error('late analyze error'));
        await p2;
        await new Promise((r) => setTimeout(r, 15));
        assert.equal(modal.el.querySelector('#jwst-neb-error')?.textContent, '');

        modal.destroy();
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });
});
