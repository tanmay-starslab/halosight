import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { WorkflowWorkbenchModal } from '../components/WorkflowWorkbenchModal';
import { XrayBinaryModal } from '../components/XrayBinaryModal';
import { store } from '../state/store';
import { workflowEngine, type ScienceWorkflowDef, type WorkflowContextSnapshot } from '../state/workflowEngine';
import { withDom } from '../test/domHarness';

const SCRIPT_OPEN = String.fromCharCode(60) + 'script>';
const SCRIPT_CLOSE = String.fromCharCode(60) + '/script>';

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

function makeBaseContext(overrides: Partial<WorkflowContextSnapshot> = {}): WorkflowContextSnapshot {
  return {
    objectId: 'tng50-488530',
    objectName: 'TNG50-1 #488530',
    scale: 'CGM',
    suite: 'IllustrisTNG',
    redshift: 0.25,
    bKpc: 42.5,
    activeField: 'nH',
    apiBase: 'http://127.0.0.1:8790',
    ...overrides,
  };
}

function makeXrbBenchmarks(overrides: Record<string, unknown> = {}) {
  return {
    presets: [
      {
        id: 'gx339_4_hard',
        name: 'GX 339-4',
        short_label: 'GX 339-4',
        binary_class: 'LMXB',
        state_label: 'Low/Hard',
        m_bh_msun: 9.0,
        spin_a: 0.94,
        inclination_deg: 45.0,
        distance_kpc: 8.4,
        edd_fraction: 0.095,
        photon_index_gamma: 1.66,
        e_cut_kev: 120.0,
        scattering_frac: 0.88,
        emissivity_q: 4.8,
        reflection_frac: 1.45,
        nh_1e22_cm2: 0.52,
        r_in_over_isco: 1.0,
        reference: 'Garcia+15',
        notes: 'Hard state',
      },
      {
        id: 'cygnus_x1',
        name: 'Cygnus X-1',
        short_label: 'Cyg X-1',
        binary_class: 'HMXB',
        state_label: 'Low/Hard',
        m_bh_msun: 21.2,
        spin_a: 0.99,
        inclination_deg: 27.5,
        distance_kpc: 2.22,
        edd_fraction: 0.035,
        photon_index_gamma: 1.72,
        e_cut_kev: 155.0,
        scattering_frac: 0.85,
        emissivity_q: 4.3,
        reflection_frac: 1.15,
        nh_1e22_cm2: 0.6,
        r_in_over_isco: 1.0,
        reference: 'Miller-Jones+21',
        notes: 'High mass',
      },
    ],
    fundamental_plane_anchors: [],
    hid_jet_line_hr: 0.42,
    fe_ka_rest_kev: 6.4,
    bibtex_refs: [
      {
        key: 'BPT72',
        citation: 'Bardeen, Press & Teukolsky (1972)',
        bibtex: '@article{BPT72}',
      },
    ],
    ...overrides,
  };
}

function makeXrbResult(overrides: Record<string, unknown> = {}) {
  return {
    preset_id: 'gx339_4_hard',
    preset_name: 'GX 339-4 (Bright Hard State)',
    binary_class: 'LMXB',
    m_bh_msun: 9.0,
    spin_a: 0.94,
    inclination_deg: 45.0,
    distance_kpc: 8.4,
    edd_fraction: 0.095,
    photon_index_gamma: 1.66,
    e_cut_kev: 120.0,
    scattering_frac: 0.88,
    emissivity_q: 4.8,
    reflection_frac: 1.45,
    nh_1e22_cm2: 0.52,
    r_in_over_isco: 1.0,
    rg_km: 13.3,
    r_horizon_rg: 1.341,
    r_isco_rg: 2.024,
    r_in_rg: 2.024,
    eta_efficiency: 0.181,
    l_edd_erg_s: 1.13e39,
    l_bol_erg_s: 1.07e38,
    kt_in_kev: 0.44,
    fe_ew_ev: 280,
    fe_blue_horn_kev: 6.72,
    fe_centroid_kev: 5.81,
    fe_red_wing_frac_active: 0.24,
    fe_red_wing_frac_schwarzschild: 0.08,
    fe_red_wing_frac_high_spin: 0.29,
    flux_2_6_cgs: 2.1e-9,
    flux_6_10_cgs: 1.8e-9,
    flux_2_10_cgs: 3.9e-9,
    flux_10_79_cgs: 8.2e-9,
    hardness_ratio: 0.86,
    spectral_state: 'Low/Hard',
    jet_regime: 'Steady Compact Jet',
    log10_lx_2_10: 37.5,
    log10_lr_fp_5ghz: 30.6,
    log10_lr_state_5ghz: 30.6,
    fp_x_combo: 30.6,
    fe_line_profile: [
      { energy_kev: 2.5, flux_active: 0.05, flux_high_spin_ref: 0.07, flux_schwarzschild_ref: 0.01 },
      { energy_kev: 4.5, flux_active: 0.4, flux_high_spin_ref: 0.48, flux_schwarzschild_ref: 0.18 },
      { energy_kev: 6.4, flux_active: 1.0, flux_high_spin_ref: 0.95, flux_schwarzschild_ref: 0.9 },
      { energy_kev: 7.5, flux_active: 0.15, flux_high_spin_ref: 0.18, flux_schwarzschild_ref: 0.12 },
    ],
    kerr_spin_curve: [
      { spin_a: -0.998, r_isco_rg: 8.99, r_horizon_rg: 1.06, eta_efficiency: 0.038, red_wing_edge_kev: 4.8 },
      { spin_a: 0.0, r_isco_rg: 6.0, r_horizon_rg: 2.0, eta_efficiency: 0.057, red_wing_edge_kev: 4.1 },
      { spin_a: 0.998, r_isco_rg: 1.24, r_horizon_rg: 1.06, eta_efficiency: 0.32, red_wing_edge_kev: 2.2 },
    ],
    sed: [
      { energy_kev: 0.5, ef_e_disk: 1e-10, ef_e_corona: 5e-10, ef_e_reflection: 8e-11, ef_e_total_unabs: 6.8e-10, ef_e_total_abs: 2e-10 },
      { energy_kev: 5.0, ef_e_disk: 2e-10, ef_e_corona: 1.5e-9, ef_e_reflection: 4e-10, ef_e_total_unabs: 2.1e-9, ef_e_total_abs: 2.0e-9 },
      { energy_kev: 30.0, ef_e_disk: 1e-16, ef_e_corona: 2.5e-9, ef_e_reflection: 1.1e-9, ef_e_total_unabs: 3.6e-9, ef_e_total_abs: 3.6e-9 },
    ],
    disk_radial_profile: [
      { r_rg: 2.0, r_km: 26.6, kt_eff_kev: 0.28, kt_col_kev: 0.48, emissivity_norm: 1.0, keplerian_v_over_c: 0.5, grav_redshift_g0: 0.6 },
      { r_rg: 10.0, r_km: 133.0, kt_eff_kev: 0.12, kt_col_kev: 0.2, emissivity_norm: 0.01, keplerian_v_over_c: 0.3, grav_redshift_g0: 0.9 },
      { r_rg: 100.0, r_km: 1330.0, kt_eff_kev: 0.03, kt_col_kev: 0.05, emissivity_norm: 1e-5, keplerian_v_over_c: 0.1, grav_redshift_g0: 0.99 },
    ],
    hid_track: Array.from({ length: 70 }, (_, i) => ({
      phase: i / 70,
      state_name: i < 20 ? 'Low/Hard' : 'High/Soft',
      jet_regime: i < 20 ? 'Steady Compact Jet' : 'Quenched',
      hardness_ratio: 0.08 + 0.9 * Math.abs(Math.cos((i / 70) * Math.PI * 2)),
      flux_2_10_cgs: 1e-9 + i * 1e-11,
      edd_2_10: 0.002 + 0.15 * Math.abs(Math.sin((i / 70) * Math.PI * 2)),
    })),
    fundamental_plane_anchors: [
      {
        id: 'cyg_x1',
        name: 'Cygnus X-1',
        class_name: 'BHXRB',
        m_bh_msun: 21.2,
        log10_lx_erg_s: 37.3,
        log10_lr_erg_s: 30.8,
        fp_x_combo: 30.7,
        reference: 'Miller-Jones+21',
      },
      {
        id: 'm87',
        name: 'M87*',
        class_name: 'SMBH',
        m_bh_msun: 6.5e9,
        log10_lx_erg_s: 40.8,
        log10_lr_erg_s: 39.2,
        fp_x_combo: 39.4,
        reference: 'EHT19',
      },
    ],
    catalog_scorecard: [
      {
        preset_id: 'gx339_4_hard',
        name: 'GX 339-4',
        binary_class: 'LMXB',
        state_label: 'Low/Hard',
        m_bh_msun: 9.0,
        spin_a: 0.94,
        r_isco_rg: 2.024,
        eta_percent: 18.1,
        inclination_deg: 45.0,
        kt_in_kev: 0.44,
        ew_fe_ev: 280,
        red_wing_frac_lt45: 0.24,
        hardness_ratio: 0.86,
        log10_lx_2_10: 37.5,
        log10_lr_5ghz: 30.6,
        reference: 'Garcia+15',
      },
      {
        preset_id: 'cygnus_x1',
        name: 'Cygnus X-1',
        binary_class: 'HMXB',
        state_label: 'Low/Hard',
        m_bh_msun: 21.2,
        spin_a: 0.99,
        r_isco_rg: 1.45,
        eta_percent: 26.2,
        inclination_deg: 27.5,
        kt_in_kev: 0.22,
        ew_fe_ev: 195,
        red_wing_frac_lt45: 0.31,
        hardness_ratio: 0.79,
        log10_lx_2_10: 37.3,
        log10_lr_5ghz: 30.8,
        reference: 'Miller-Jones+21',
      },
    ],
    elapsed_ms: 3.4,
    ...overrides,
  };
}

describe('WorkflowWorkbenchModal hardening', () => {
  it('sanitizes non-finite context numbers, escapes XSS strings, and exposes ARIA tabpanel linkage', async () => {
    await withDom(async ({ document }) => {
      const xssName = `Halo ${SCRIPT_OPEN}alert(1)${SCRIPT_CLOSE}`;
      const modal = new WorkflowWorkbenchModal({
        getContext: () =>
          makeBaseContext({
            objectName: xssName,
            redshift: Number.NaN,
            bKpc: Number.POSITIVE_INFINITY,
          }),
        onLaunchWorkflowStep: () => {},
        onCopyText: async () => true,
      });
      document.body.appendChild(modal.el);
      try {
        modal.open();
        const ctxText = modal.el.querySelector('[data-slot="context-bar"]')?.textContent ?? '';
        const ctxHtml = modal.el.querySelector('[data-slot="context-bar"]')?.innerHTML ?? '';
        assert.ok(!ctxText.includes('NaN'), 'must not render NaN for redshift');
        assert.ok(!ctxText.includes('Infinity'), 'must not render Infinity for impact parameter');
        assert.ok(!ctxHtml.includes(SCRIPT_OPEN), 'must HTML-escape objectName');
        assert.ok(ctxHtml.includes('&lt;script&gt;'), 'escaped script tag text must remain visible');

        const grid = modal.el.querySelector<HTMLElement>('#wf-panel-grid');
        assert.ok(grid);
        assert.equal(grid.getAttribute('role'), 'tabpanel');
        assert.equal(grid.getAttribute('aria-labelledby'), 'wf-tab-all');

        const cgmTab = modal.el.querySelector<HTMLButtonElement>('[data-wf-cat="cgm-galaxies"]');
        assert.ok(cgmTab);
        assert.equal(cgmTab.getAttribute('aria-controls'), 'wf-panel-grid');
        cgmTab.click();
        assert.equal(grid.getAttribute('aria-labelledby'), 'wf-tab-cgm-galaxies');

        // Unknown category mutation is ignored cleanly
        const fakeBtn = document.createElement('button');
        fakeBtn.dataset.wfCat = 'invalid-cat';
        modal.el.querySelector('[data-slot="filter-bar"]')?.appendChild(fakeBtn);
        fakeBtn.click();
        assert.equal(grid.getAttribute('aria-labelledby'), 'wf-tab-cgm-galaxies');
      } finally {
        modal.destroy();
      }
    });
  });

  it('clamps out-of-bounds step indices and handles async copy rejections & post-close suppression', async () => {
    await withDom(async ({ document }) => {
      const launched: Array<{ wf: ScienceWorkflowDef; idx: number }> = [];
      const notices: Array<{ msg: string; sub?: string }> = [];
      let copyImpl: (text: string) => Promise<boolean> = async () => {
        throw new Error('Permission denied');
      };

      const modal = new WorkflowWorkbenchModal({
        getContext: () => makeBaseContext(),
        onLaunchWorkflowStep: (wf, idx) => launched.push({ wf, idx }),
        onCopyText: (text) => copyImpl(text),
        onNotify: (msg, sub) => notices.push({ msg, sub }),
      });
      document.body.appendChild(modal.el);
      try {
        modal.open();

        // Out-of-bounds step launch index is clamped to valid range
        const stepBtn = modal.el.querySelector<HTMLButtonElement>(
          '[data-wf-id="cgm-absorber-paper"][data-wf-step-launch]',
        );
        assert.ok(stepBtn);
        stepBtn.dataset.wfStepLaunch = '999';
        stepBtn.click();
        assert.equal(launched.length, 1);
        assert.equal(launched[0].idx, launched[0].wf.steps.length - 1);

        // Negative step index clamps to 0
        modal.open();
        const stepBtnNeg = modal.el.querySelector<HTMLButtonElement>(
          '[data-wf-id="cgm-absorber-paper"][data-wf-step-launch]',
        );
        assert.ok(stepBtnNeg);
        stepBtnNeg.dataset.wfStepLaunch = '-5';
        stepBtnNeg.click();
        assert.equal(launched.length, 2);
        assert.equal(launched[1].idx, 0);

        // Async copy rejection handled cleanly with Copy Failed label & toast
        modal.open();
        const copyLinkBtn = modal.el.querySelector<HTMLButtonElement>(
          '[data-wf-id="cgm-absorber-paper"][data-wf-action="copy-link"]',
        );
        assert.ok(copyLinkBtn);
        copyLinkBtn.click();
        await flush(10);
        assert.equal(copyLinkBtn.querySelector('[data-btn-label]')?.textContent, 'Copy Failed');
        assert.ok(notices.some((n) => n.msg === 'Copy failed'));

        // Rapid double-click replaces flash timer cleanly without errors
        copyImpl = async () => true;
        copyLinkBtn.click();
        await flush(10);
        copyLinkBtn.click();
        await flush(10);
        assert.equal(copyLinkBtn.querySelector('[data-btn-label]')?.textContent, 'Copied ✓');

        // Post-close resolution of in-flight copy is suppressed
        const pendingCopy = deferred<boolean>();
        const noticesBefore = notices.length;
        copyImpl = () => pendingCopy.promise;
        copyLinkBtn.click();
        modal.close({ silent: true });
        pendingCopy.resolve(true);
        await flush(10);
        assert.equal(notices.length, noticesBefore, 'must suppress post-close copy toast');
      } finally {
        modal.destroy();
      }
    });
  });

  it('guards backdrop drag-to-close, catches getContext throws on python export, and tears down cleanly', async () => {
    await withDom(async ({ window, document }) => {
      let shouldThrow = false;
      const notices: string[] = [];
      const modal = new WorkflowWorkbenchModal({
        getContext: () => {
          if (shouldThrow) throw new Error('Context unavailable');
          return makeBaseContext();
        },
        onLaunchWorkflowStep: () => {},
        onCopyText: async () => true,
        onNotify: (msg) => notices.push(msg),
      });
      document.body.appendChild(modal.el);
      modal.open();

      // Drag originating inside dialog and releasing on backdrop must not close
      const card = modal.el.querySelector<HTMLElement>('.wf-card')!;
      card.dispatchEvent(new window.PointerEvent('pointerdown', { bubbles: true, button: 0 }) as unknown as Event);
      modal.el.dispatchEvent(new window.PointerEvent('pointerup', { bubbles: true, button: 0 }) as unknown as Event);
      modal.el.dispatchEvent(new window.MouseEvent('click', { bubbles: true, button: 0 }) as unknown as Event);
      assert.equal(modal.isOpen(), true);

      // Direct click on backdrop closes modal
      modal.el.dispatchEvent(new window.MouseEvent('click', { bubbles: true, button: 0 }) as unknown as Event);
      assert.equal(modal.isOpen(), false);

      // Sync throw in getContext during copy-python notifies instead of throwing
      modal.open();
      shouldThrow = true;
      const pyBtn = modal.el.querySelector<HTMLButtonElement>(
        '[data-wf-id="cgm-absorber-paper"][data-wf-action="copy-python"]',
      );
      assert.ok(pyBtn);
      pyBtn.click();
      await flush(10);
      assert.ok(notices.includes('Script export failed'));

      // Removing a DOM slot before open() does not throw
      modal.el.querySelector('[data-slot="context-bar"]')?.remove();
      shouldThrow = false;
      assert.doesNotThrow(() => modal.open());

      // destroy() is idempotent, removes el, unsubscribes workflowEngine, and blocks reopen
      modal.destroy();
      modal.destroy();
      assert.equal(modal.el.isConnected, false);
      assert.equal(modal.isOpen(), false);
      workflowEngine.startWorkflow('cgm-absorber-paper', 0);
      workflowEngine.closeActiveWorkflow();
      modal.open();
      assert.equal(modal.isOpen(), false);
    });
  });
});

describe('XrayBinaryModal hardening', () => {
  it('wires dialog/tabpanel ARIA attributes, closes on Escape, and guards backdrop drag-to-close', async () => {
    await withDom(async ({ window, document }) => {
      const origFetch = globalThis.fetch;
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/benchmarks')) return makeJsonResponse(makeXrbBenchmarks());
        return makeJsonResponse(makeXrbResult());
      }) as typeof fetch;

      let closedCount = 0;
      const modal = new XrayBinaryModal({ onClose: () => { closedCount += 1; } });
      document.body.appendChild(modal.el);
      try {
        const dialog = modal.el.querySelector('[role="dialog"]');
        assert.ok(dialog);
        assert.equal(dialog.getAttribute('aria-modal'), 'true');
        assert.equal(dialog.getAttribute('aria-labelledby'), 'xrb-modal-title');
        assert.ok(modal.el.querySelector('#xrb-modal-title'));
        assert.equal(modal.el.getAttribute('aria-hidden'), 'true');

        modal.open();
        await flush(25);
        assert.equal(modal.isOpen(), true);
        assert.equal(modal.el.getAttribute('aria-hidden'), 'false');

        // Tab ARIA panel linkage
        const sedTab = modal.el.querySelector<HTMLButtonElement>('[data-tab="sed"]')!;
        const sedPanel = modal.el.querySelector<HTMLElement>('[data-panel="sed"]')!;
        const fekaPanel = modal.el.querySelector<HTMLElement>('[data-panel="feka"]')!;
        assert.equal(sedTab.getAttribute('aria-controls'), 'xrb-panel-sed');
        assert.equal(sedPanel.getAttribute('role'), 'tabpanel');
        assert.equal(sedPanel.getAttribute('aria-hidden'), 'true');
        assert.equal(fekaPanel.getAttribute('aria-hidden'), 'false');

        sedTab.click();
        await flush(25);
        assert.equal(sedPanel.getAttribute('aria-hidden'), 'false');
        assert.equal(fekaPanel.getAttribute('aria-hidden'), 'true');

        // Drag from inside dialog to backdrop must not close
        dialog.dispatchEvent(new window.PointerEvent('pointerdown', { bubbles: true, button: 0 }) as unknown as Event);
        modal.el.dispatchEvent(new window.PointerEvent('pointerup', { bubbles: true, button: 0 }) as unknown as Event);
        modal.el.dispatchEvent(new window.MouseEvent('click', { bubbles: true, button: 0 }) as unknown as Event);
        assert.equal(modal.isOpen(), true);

        // Escape closes modal standalone and restores aria-hidden="true"
        document.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }) as unknown as Event,
        );
        assert.equal(modal.isOpen(), false);
        assert.equal(modal.el.getAttribute('aria-hidden'), 'true');
        assert.equal(closedCount, 1);
      } finally {
        modal.destroy();
        globalThis.fetch = origFetch;
      }
    });
  });

  it('clamps non-finite / out-of-bounds slider inputs, preset benchmarks, and request payloads', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      const payloads: Array<Record<string, unknown>> = [];
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/benchmarks')) {
          return makeJsonResponse(
            makeXrbBenchmarks({
              presets: [
                {
                  id: 'cygnus_x1',
                  name: 'Cygnus X-1',
                  short_label: 'Cyg X-1',
                  binary_class: 'HMXB',
                  state_label: 'Low/Hard',
                  m_bh_msun: 9999,
                  spin_a: Number.NaN,
                  inclination_deg: -50,
                  distance_kpc: -2,
                  edd_fraction: 500,
                  photon_index_gamma: 0.1,
                  e_cut_kev: 5000,
                  scattering_frac: 99,
                  emissivity_q: -1,
                  reflection_frac: 100,
                  nh_1e22_cm2: -5,
                  r_in_over_isco: 100,
                  reference: 'Miller-Jones+21',
                  notes: 'Bad bounds',
                },
              ],
            }),
          );
        }
        if (typeof init?.body === 'string') {
          payloads.push(JSON.parse(init.body) as Record<string, unknown>);
        }
        return makeJsonResponse(makeXrbResult());
      }) as typeof fetch;

      const modal = new XrayBinaryModal();
      document.body.appendChild(modal.el);
      try {
        modal.open();
        await flush(25);

        // Select malformed preset — every value must be clamped/fallback to valid range
        const select = modal.el.querySelector<HTMLSelectElement>('[data-slot="preset-select"]')!;
        select.value = 'cygnus_x1';
        select.dispatchEvent(new Event('change', { bubbles: true }));
        await flush(25);

        const last = payloads[payloads.length - 1];
        assert.equal(last.preset, 'cygnus_x1');
        assert.equal(last.m_bh_msun, 30.0);
        assert.equal(last.spin_a, 0.94);
        assert.equal(last.inclination_deg, 10.0);
        assert.equal(last.distance_kpc, 0.1);
        assert.equal(last.edd_fraction, 1.2);
        assert.equal(last.photon_index_gamma, 1.4);
        assert.equal(last.e_cut_kev, 300.0);
        assert.equal(last.scattering_frac, 0.92);
        assert.equal(last.emissivity_q, 2.5);
        assert.equal(last.reflection_frac, 2.5);
        assert.equal(last.nh_1e22_cm2, 0.05);
        assert.equal(last.r_in_over_isco, 6.0);

        // Invalid preset select value is ignored & reverted
        select.value = 'unknown_source';
        select.dispatchEvent(new Event('change', { bubbles: true }));
        assert.equal(select.value, 'cygnus_x1');

        // NaN slider input does not corrupt readout
        const massSlider = modal.el.querySelector<HTMLInputElement>('input[data-param="mBh"]')!;
        Object.defineProperty(massSlider, 'value', { configurable: true, get: () => 'NaN', set: () => {} });
        massSlider.dispatchEvent(new Event('input', { bubbles: true }));
        const readout = modal.el.querySelector('[data-val="mBh"]')?.textContent ?? '';
        assert.ok(!readout.includes('NaN'));
        assert.match(readout, /30\.0/);
      } finally {
        modal.destroy();
        globalThis.fetch = origFetch;
      }
    });
  });

  it('aborts in-flight benchmarks, analysis, and export fetches on close() and ignores stale rejections', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      const signals: Record<string, AbortSignal[]> = { bench: [], analyze: [], export: [] };
      const pendingAnalyze: Array<Deferred<Response>> = [];
      const pendingExport: Array<Deferred<Response>> = [];

      globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/benchmarks')) {
          if (init?.signal) signals.bench.push(init.signal);
          return deferred<Response>().promise;
        }
        if (url.includes('/export')) {
          if (init?.signal) signals.export.push(init.signal);
          const d = deferred<Response>();
          pendingExport.push(d);
          return d.promise;
        }
        if (init?.signal) signals.analyze.push(init.signal);
        const d = deferred<Response>();
        pendingAnalyze.push(d);
        return d.promise;
      }) as typeof fetch;

      const notices: string[] = [];
      const modal = new XrayBinaryModal({ onNotify: (msg) => notices.push(msg) });
      document.body.appendChild(modal.el);
      try {
        modal.open();
        assert.equal(signals.bench.length, 1);
        assert.equal(signals.analyze.length, 1);

        // Supersede first analysis fetch via reset
        modal.el.querySelector<HTMLButtonElement>('[data-action="reset"]')?.click();
        assert.equal(signals.analyze.length, 2);
        assert.equal(signals.analyze[0].aborted, true);
        assert.equal(signals.analyze[1].aborted, false);

        // Start export fetch
        modal.el.querySelector<HTMLButtonElement>('[data-action="export-csv"]')?.click();
        assert.equal(signals.export.length, 1);
        assert.equal(signals.export[0].aborted, false);

        // Resolve #2 successfully, then reject stale #1
        pendingAnalyze[1].resolve(makeJsonResponse(makeXrbResult({ elapsed_ms: 5.5 })));
        await flush(20);
        const statusEl = modal.el.querySelector<HTMLElement>('[data-slot="status"]')!;
        assert.equal(statusEl.textContent, 'Solved in 5.5 ms, Low/Hard');

        pendingAnalyze[0].reject(new Error('stale failure'));
        await flush(20);
        assert.equal(statusEl.textContent, 'Solved in 5.5 ms, Low/Hard');

        // Close aborts remaining pending benchmark & export fetches and suppresses post-close toast
        modal.close({ silent: true });
        assert.equal(signals.bench[0].aborted, true);
        assert.equal(signals.export[0].aborted, true);
        pendingExport[0].resolve(makeJsonResponse({ filename: 'xrb.csv', content: 'a,b\n1,2\n' }));
        pendingExport[0].reject(new Error('late export error'));
        await flush(20);
        assert.deepEqual(notices, []);
      } finally {
        modal.destroy();
        globalThis.fetch = origFetch;
      }
    });
  });

  it('safely renders empty arrays, non-finite metrics, malformed payloads, XSS strings, and catalog keyboard actions', async () => {
    await withDom(async ({ window, document }) => {
      const origFetch = globalThis.fetch;
      let mode: 'empty_nan' | 'malformed' | 'xss_catalog' = 'empty_nan';
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/benchmarks')) {
          return makeJsonResponse(
            makeXrbBenchmarks({
              bibtex_refs: [
                {
                  key: `${SCRIPT_OPEN}k${SCRIPT_CLOSE}`,
                  citation: `<img src=x onerror=alert(1)> Ref`,
                  bibtex: '@misc{x}',
                },
              ],
            }),
          );
        }
        if (mode === 'malformed') {
          return makeJsonResponse({ bad: true });
        }
        if (mode === 'empty_nan') {
          return makeJsonResponse(
            makeXrbResult({
              elapsed_ms: Number.NaN,
              spin_a: Number.NaN,
              r_isco_rg: Number.POSITIVE_INFINITY,
              r_horizon_rg: Number.NaN,
              rg_km: Number.NaN,
              eta_efficiency: Number.NaN,
              kt_in_kev: Number.NaN,
              edd_fraction: Number.NaN,
              fe_ew_ev: Number.NaN,
              fe_red_wing_frac_active: Number.NaN,
              fe_red_wing_frac_schwarzschild: Number.NaN,
              fe_blue_horn_kev: Number.NaN,
              fe_centroid_kev: Number.NaN,
              l_edd_erg_s: 0,
              l_bol_erg_s: Number.NaN,
              flux_2_10_cgs: Number.NaN,
              flux_10_79_cgs: Number.NaN,
              hardness_ratio: Number.NaN,
              photon_index_gamma: Number.NaN,
              log10_lx_2_10: Number.NaN,
              log10_lr_fp_5ghz: Number.NaN,
              log10_lr_state_5ghz: Number.NaN,
              fp_x_combo: Number.NaN,
              m_bh_msun: Number.NaN,
              fe_line_profile: [],
              kerr_spin_curve: [],
              sed: [],
              disk_radial_profile: [],
              hid_track: [],
              fundamental_plane_anchors: [],
              catalog_scorecard: [],
            }),
          );
        }
        return makeJsonResponse(
          makeXrbResult({
            preset_name: `${SCRIPT_OPEN}alert(2)${SCRIPT_CLOSE}`,
            spectral_state: `<img src=x onerror=alert(3)>`,
            jet_regime: `${SCRIPT_OPEN}bad${SCRIPT_CLOSE}`,
          }),
        );
      }) as typeof fetch;

      const modal = new XrayBinaryModal();
      document.body.appendChild(modal.el);
      try {
        // 1. Empty arrays + NaN/Infinity values across all 4 tabs (zero throws, zero NaN/Infinity text)
        modal.open();
        await flush(25);
        const kpiText = modal.el.querySelector('[data-slot="kpi-strip"]')?.textContent ?? '';
        assert.ok(!kpiText.includes('NaN'), 'KPI strip must not leak NaN');
        assert.ok(!kpiText.includes('Infinity'), 'KPI strip must not leak Infinity');

        const statusText = modal.el.querySelector('[data-slot="status"]')?.textContent ?? '';
        assert.ok(!statusText.includes('NaN'));

        for (const tab of ['sed', 'hid', 'catalog', 'feka']) {
          modal.el.querySelector<HTMLButtonElement>(`[data-tab="${tab}"]`)?.click();
          await flush(20);
        }
        const refsHtml = modal.el.querySelector('[data-slot="refs-card"]')?.innerHTML ?? '';
        assert.ok(!refsHtml.includes(SCRIPT_OPEN), 'refs card must escape script tags');
        assert.ok(!refsHtml.includes('<img'), 'refs card must escape img tags');

        // 2. Malformed JSON payload triggers safe error status without crashing
        mode = 'malformed';
        modal.el.querySelector<HTMLButtonElement>('[data-action="reset"]')?.click();
        await flush(25);
        const errStatus = modal.el.querySelector<HTMLElement>('[data-slot="status"]')!;
        assert.match(errStatus.textContent ?? '', /Error: Malformed analysis payload/);
        assert.equal(errStatus.classList.contains('is-error'), true);

        // 3. XSS payloads in result strings are safely escaped and catalog row keyboard selects preset
        mode = 'xss_catalog';
        modal.el.querySelector<HTMLButtonElement>('[data-action="reset"]')?.click();
        await flush(25);
        assert.equal(errStatus.classList.contains('is-error'), false);
        const kpiHtml = modal.el.querySelector('[data-slot="kpi-strip"]')?.innerHTML ?? '';
        const diagHtml = modal.el.querySelector('[data-slot="diag-card"]')?.innerHTML ?? '';
        assert.ok(!kpiHtml.includes(SCRIPT_OPEN) && !kpiHtml.includes('<img'));
        assert.ok(!diagHtml.includes(SCRIPT_OPEN));

        modal.el.querySelector<HTMLButtonElement>('[data-tab="catalog"]')?.click();
        await flush(15);
        const cygRow = modal.el.querySelector<HTMLElement>('[data-preset-row="cygnus_x1"]');
        assert.ok(cygRow);
        cygRow.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }) as unknown as Event,
        );
        await flush(20);
        assert.equal(
          modal.el.querySelector<HTMLSelectElement>('[data-slot="preset-select"]')?.value,
          'cygnus_x1',
        );

        // Theme store update redraws safely while open, then destroy removes listeners & element
        store.patch({ theme: store.get().theme === 'dark' ? 'light' : 'dark' });
        modal.dispose();
        modal.destroy();
        assert.equal(modal.el.isConnected, false);
        assert.equal(modal.el.getAttribute('aria-hidden'), 'true');
        modal.open();
        assert.equal(modal.isOpen(), false);
      } finally {
        modal.destroy();
        globalThis.fetch = origFetch;
      }
    });
  });

  it('rejects empty export payload cleanly and notifies failure', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/benchmarks')) return makeJsonResponse(makeXrbBenchmarks());
        if (url.includes('/export')) return makeJsonResponse({ filename: 'empty.csv', content: '' });
        return makeJsonResponse(makeXrbResult());
      }) as typeof fetch;

      const notices: Array<{ msg: string; sub?: string }> = [];
      const modal = new XrayBinaryModal({
        onNotify: (msg, sub) => notices.push({ msg, sub }),
      });
      document.body.appendChild(modal.el);
      try {
        modal.open();
        await flush(25);
        modal.el.querySelector<HTMLButtonElement>('[data-action="export-csv"]')?.click();
        await flush(25);
        assert.ok(notices.some((n) => n.msg === 'Export failed' && n.sub === 'Empty export payload'));
      } finally {
        modal.destroy();
        globalThis.fetch = origFetch;
      }
    });
  });
});
