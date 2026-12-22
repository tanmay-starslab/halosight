import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { LssBaoModal } from '../components/LssBaoModal';
import {
  MergerHistoryModal,
  buildMergerHistoryMergersCsv,
  buildMergerHistoryMpbCsv,
  sanitizeMergerHistoryFilenamePart,
} from '../components/MergerHistoryModal';
import type { AssemblyHistory } from '../api/client';
import { store } from '../state/store';
import { withDom } from '../test/domHarness';

const SCRIPT_OPEN = String.fromCharCode(60) + 'script>';
const SCRIPT_CLOSE = String.fromCharCode(60) + '/script>';
const NO_RAW_NONFINITE = /\b(?:NaN|Infinity|undefined)\b/;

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

function jsonResp(body: unknown, ok = true, status = 200): Response {
  return {
    ok,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response;
}

function textErrorResp(text: string, status = 500): Response {
  return {
    ok: false,
    status,
    json: async () => {
      throw new Error('not json');
    },
    text: async () => text,
  } as unknown as Response;
}

async function flushAsync(turns = 6): Promise<void> {
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve();
  }
}

function makeLssBenchmarks() {
  return {
    presets: [],
    baryon_models: [
      {
        id: 'tng300',
        label: 'IllustrisTNG TNG300',
        suite: 'TNG300',
        s_bary_k1_z0: 0.91,
        s_bary_min_z0: 0.85,
        k_min_hmpc: 5.2,
        description: 'AGN feedback',
        citation: 'Springel+18',
      },
      {
        id: 'simba_agn_jets',
        label: `SIMBA ${SCRIPT_OPEN}alert(1)${SCRIPT_CLOSE}`,
        suite: 'SIMBA',
        s_bary_k1_z0: Number.NaN,
        s_bary_min_z0: Number.POSITIVE_INFINITY,
        k_min_hmpc: 4.1,
        description: 'Jets',
        citation: 'Dave+19',
      },
    ],
    desi_bao_points: [
      {
        tracer: 'LRG1',
        z_eff: 0.51,
        dm_over_rd: 13.62,
        dm_over_rd_err: 0.25,
        dh_over_rd: 20.98,
        dh_over_rd_err: 0.61,
        dv_over_rd: null,
        dv_over_rd_err: null,
        citation: 'DESI24',
      },
      {
        tracer: 'OutOfBoundsZ',
        z_eff: 9.5,
        dm_over_rd: 40.0,
        dm_over_rd_err: 0.5,
        dh_over_rd: null,
        dh_over_rd_err: null,
        dv_over_rd: null,
        dv_over_rd_err: null,
        citation: 'Test',
      },
    ],
    fsigma8_points: [
      { survey: 'DESI Y1', tracer: 'LRG', z_eff: 0.51, fsigma8: 0.45, err: 0.03, citation: 'DESI24' },
      { survey: 'BAD', tracer: 'X', z_eff: Number.NaN, fsigma8: 0.4, err: -1, citation: 'X' },
    ],
    planck18_rd_mpc: 147.09,
    planck18_rd_err_mpc: 0.26,
  };
}

function makeLssResult(overrides: Record<string, unknown> = {}) {
  return {
    preset_id: 'planck18_tng300',
    preset_name: 'Planck18 + TNG300',
    survey: 'DESI',
    baryon_model_id: 'tng300',
    baryon_model_label: 'IllustrisTNG TNG300',
    h: 0.6736,
    omega_m: 0.3153,
    omega_b: 0.0493,
    omega_k: 0,
    omega_de: 0.6847,
    sigma8: 0.8111,
    s8_param: 0.832,
    n_s: 0.965,
    w0: -1.0,
    wa: 0.0,
    z: 0.51,
    bias_b1: 2.0,
    sigma_v_kms: 350,
    sigma_p_hmpc: 3.1,
    sigma_nl_bao_hmpc: 6.2,
    r_d_mpc: 147.09,
    r_d_hmpc: 99.1,
    z_eq: 3400,
    z_drag: 1060,
    k_eq_hmpc: 0.0103,
    k_silk_hmpc: 0.11,
    h_z_kms_mpc: 88.2,
    e_z: 1.31,
    d_c_mpc: 1940,
    d_m_mpc: 1940,
    d_h_mpc: 3399,
    d_a_mpc: 1285,
    d_l_mpc: 4425,
    d_v_mpc: 1850,
    dm_over_rd: 13.2,
    dh_over_rd: 23.1,
    dv_over_rd: 12.6,
    growth_d_z: 0.77,
    growth_f_z: 0.75,
    growth_gamma_eff: 0.545,
    sigma8_z: 0.62,
    fsigma8_z: 0.465,
    sigma8_check: 0.8111,
    alpha_perp: 1.0,
    alpha_parallel: 1.0,
    alpha_iso: 1.0,
    f_ap: 0.57,
    r_bao_peak_hmpc: 103.5,
    xi_bao_peak_r2: 18.2,
    xi_nw_at_peak_r2: 10.4,
    s_bary_k1: 0.91,
    s_bary_min: 0.85,
    k_s_bary_min_hmpc: 5.2,
    k_nl_hmpc: 0.25,
    chi2_desi_bao: 12.4,
    ndof_desi_bao: 12,
    chi2_fsigma8: 6.1,
    ndof_fsigma8: 8,
    pk_spectrum: [0.005, 0.05, 0.15, 0.35, 1.0, 4.0].map((k, i) => ({
      k_hmpc: k,
      p_lin: i === 2 ? Number.NaN : 1000 / (1 + k * 10),
      p_nw: 950 / (1 + k * 10),
      p_nl_dmo: 1100 / (1 + k * 8),
      p_hydro: 1000 / (1 + k * 9),
      s_bary_active: 0.92,
      s_bary_tng300: i === 3 ? Number.NaN : 0.92,
      s_bary_simba: 0.79,
      s_bary_flamingo_fid: 0.89,
      s_bary_flamingo_strong: 0.81,
      p0_rsd: 1200 / (1 + k * 8),
      p2_rsd: k < 0.2 ? 400 : -120,
      p4_rsd: 40,
      t_bao: 0.5,
      t_nw: 0.5,
    })),
    rsd_grid_size: 4,
    rsd_k_max_hmpc: 0.4,
    rsd_k_axes_hmpc: [0.0, 0.1, 0.2, 0.3],
    rsd_2d_pk: Array.from({ length: 16 }, () => 100),
    rsd_2d_log10_pk: Array.from({ length: 16 }, (_, i) => (i === 5 ? Number.NaN : 1.0 + i * 0.2)),
    xi_profile: [30, 70, 103, 140].map((r) => ({
      r_hmpc: r,
      xi_bao: 0.002,
      xi_nw: 0.001,
      r2_xi_bao: r === 103 ? 18.2 : 4.0,
      r2_xi_nw: r === 140 ? Number.NaN : 3.5,
      r2_xi_gal: 12.0,
    })),
    growth_curve: [0.0, 0.5, 1.0, 1.8].map((zv) => ({
      z: zv,
      d_z: 1 / (1 + zv),
      f_z: 0.55 + zv * 0.1,
      fsigma8: zv === 1.0 ? Number.NaN : 0.45,
      dm_over_rd: 10 + zv * 10,
      dh_over_rd: 25 - zv * 5,
      dv_over_rd: 12 + zv * 6,
      h_z_kms_mpc: 70 + zv * 40,
    })),
    hmf_curve: [11.5, 12.5, 13.5, 14.5].map((lm) => ({
      log10_m_hmsun: lm,
      m_hmsun: 10 ** lm,
      r_lagrangian_hmpc: 1.0,
      sigma_m_z: 1.2,
      nu_z: 1.4,
      dn_dlog10m_z: lm === 13.5 ? Number.NaN : 1e-3 / (lm - 10),
      dn_dlog10m_z0: 2e-3 / (lm - 10),
      n_gt_m_z: 1e-4,
      n_survey_10gpc3: 500,
      bias_tinker10_z: lm - 10.5,
      bias_tinker10_z0: lm - 10.8,
    })),
    elapsed_ms: 3.4,
    ...overrides,
  };
}

function makeHistory(overrides: Partial<AssemblyHistory> = {}): AssemblyHistory {
  return {
    meta: {
      source_kind: 'demo_sublink',
      sim_name: 'TNG50-1',
      subhalo_id: 488530,
      root_snap: 99,
      n_snaps: 3,
      n_mergers_total: 2,
      n_major_mergers: 1,
      n_minor_mergers: 1,
      last_major_merger_t_lb_gyr: 5.2,
      last_major_merger_z: 0.51,
      kinetic_switch_t_lb_gyr: 3.1,
      kinetic_switch_z: 0.27,
      quenching_t_lb_gyr: 2.0,
      quenching_z: 0.16,
      final_ex_situ_frac: 0.24,
    },
    mpb: [
      {
        snap_num: 33,
        redshift: 2.0,
        lookback_gyr: 10.5,
        subfind_id: 101,
        subhalo_id: 101,
        m200c_msun: 5e11,
        mstar_msun: 2e9,
        mstar_insitu_msun: 1.8e9,
        mstar_exsitu_msun: 2e8,
        mgas_msun: 2e10,
        sfr_msun_yr: 8.5,
        ssfr_yr_inv: 4e-9,
        z_gas_zsun: 0.4,
        rhalf_star_kpc: 2.5,
        mbh_msun: 2e6,
        mdot_bh_msun_yr: 1e-2,
        eddington_ratio: 0.2,
        cum_egy_therm_erg: 1e58,
        cum_egy_kin_erg: 1e56,
        chi_kin_threshold: 2e-5,
      },
      {
        snap_num: 67,
        redshift: 0.5,
        lookback_gyr: 5.2,
        subfind_id: 202,
        subhalo_id: 202,
        m200c_msun: 1e12,
        mstar_msun: 2e10,
        mstar_insitu_msun: 1.5e10,
        mstar_exsitu_msun: 5e9,
        mgas_msun: 1.5e10,
        sfr_msun_yr: 2.1,
        ssfr_yr_inv: 1e-10,
        z_gas_zsun: 0.8,
        rhalf_star_kpc: 4.1,
        mbh_msun: 3e7,
        mdot_bh_msun_yr: 1e-3,
        eddington_ratio: 2e-3,
        cum_egy_therm_erg: 5e58,
        cum_egy_kin_erg: 5e57,
        chi_kin_threshold: 2e-4,
      },
      {
        snap_num: 99,
        redshift: 0.0,
        lookback_gyr: 0.0,
        subfind_id: 488530,
        subhalo_id: 488530,
        m200c_msun: 1.5e12,
        mstar_msun: 5e10,
        mstar_insitu_msun: 3.8e10,
        mstar_exsitu_msun: 1.2e10,
        mgas_msun: 1e10,
        sfr_msun_yr: 0.8,
        ssfr_yr_inv: 1.6e-11,
        z_gas_zsun: 1.0,
        rhalf_star_kpc: 5.5,
        mbh_msun: 1.2e8,
        mdot_bh_msun_yr: 2e-4,
        eddington_ratio: 1e-4,
        cum_egy_therm_erg: 8e58,
        cum_egy_kin_erg: 2e58,
        chi_kin_threshold: 3e-3,
      },
    ],
    dag_nodes: [
      {
        node_id: 1,
        snap_num: 33,
        redshift: 2.0,
        lookback_gyr: 10.5,
        subfind_id: 101,
        mstar_msun: 2e9,
        mgas_msun: 2e10,
        gas_frac: 0.9,
        is_mpb: true,
        branch_depth: 0,
        parent_node_id: null,
      },
      {
        node_id: 2,
        snap_num: 67,
        redshift: 0.5,
        lookback_gyr: 5.2,
        subfind_id: 202,
        mstar_msun: 2e10,
        mgas_msun: 1.5e10,
        gas_frac: 0.4,
        is_mpb: true,
        branch_depth: 0,
        parent_node_id: 1,
      },
      {
        node_id: 3,
        snap_num: 67,
        redshift: 0.5,
        lookback_gyr: 5.2,
        subfind_id: 901,
        mstar_msun: 8e9,
        mgas_msun: 4e9,
        gas_frac: 0.33,
        is_mpb: false,
        branch_depth: 1,
        parent_node_id: 2,
      },
    ],
    dag_edges: [
      { from_node_id: 1, to_node_id: 2, is_mpb: true, is_merger: false },
      { from_node_id: 3, to_node_id: 2, is_mpb: false, is_merger: true, mass_ratio: 0.4 },
    ],
    mergers: [
      {
        merger_id: 1,
        snap_num: 67,
        redshift: 0.5,
        t_lb_gyr: 5.2,
        mass_ratio: 0.4,
        classification: 'major',
        m1_msun: 2e10,
        m2_msun: 8e9,
        progenitor_node_id: 3,
        progenitor_subfind_id: 901,
        descendant_node_id: 2,
        gas_frac_progenitor: 0.33,
        is_wet: true,
      },
    ],
    ...overrides,
  };
}

describe('LssBaoModal offline hardening', () => {
  it('enforces open/close aria-hidden ordering, Escape close, drag-safe backdrop guard, ARIA tabpanel wiring, and destroy cleanup', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      const origRaf = globalThis.requestAnimationFrame;
      const origCaf = globalThis.cancelAnimationFrame;
      const aborts: AbortSignal[] = [];
      const rafCallbacks: Map<number, FrameRequestCallback> = new Map();
      let nextRafId = 1;
      const cancelledRafs: number[] = [];

      globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
        const id = nextRafId++;
        rafCallbacks.set(id, cb);
        return id;
      }) as typeof requestAnimationFrame;
      globalThis.cancelAnimationFrame = ((id: number) => {
        cancelledRafs.push(id);
        rafCallbacks.delete(id);
      }) as typeof cancelAnimationFrame;
      globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
        if (init?.signal) aborts.push(init.signal);
        const url = String(input);
        if (url.includes('/api/lss/benchmarks')) return jsonResp(makeLssBenchmarks());
        return jsonResp(makeLssResult());
      }) as typeof fetch;

      const opener = document.createElement('button');
      opener.textContent = 'Open LSS';
      document.body.appendChild(opener);
      opener.focus();

      const modal = new LssBaoModal();
      document.body.appendChild(modal.el);

      try {
        const dialog = modal.el.querySelector('[role="dialog"]') as HTMLElement;
        assert.ok(dialog);
        const labelledBy = dialog.getAttribute('aria-labelledby');
        assert.ok(labelledBy && modal.el.querySelector(`#${labelledBy}`), 'dialog aria-labelledby must resolve');

        modal.open('rsd');
        assert.equal(modal.isOpen(), true);
        assert.equal(modal.el.getAttribute('aria-hidden'), 'false');

        // Tab & tabpanel ARIA wiring and hidden synchronization
        for (const tabId of ['pk', 'rsd', 'bao', 'hmf']) {
          const tab = modal.el.querySelector(`[data-tab="${tabId}"]`) as HTMLButtonElement;
          const panel = modal.el.querySelector(`[data-panel="${tabId}"]`) as HTMLElement;
          assert.equal(tab.getAttribute('aria-controls'), panel.id);
          assert.equal(panel.getAttribute('role'), 'tabpanel');
          assert.equal(panel.getAttribute('aria-labelledby'), tab.id);
          assert.equal(panel.hidden, tabId !== 'rsd');
        }

        await flushAsync(10);

        // Drag starting inside dialog and releasing on backdrop must NOT close
        const pointerDown = new PointerEvent('pointerdown', { bubbles: true, button: 0 });
        dialog.dispatchEvent(pointerDown);
        modal.el.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0 }));
        modal.el.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0 }));
        assert.equal(modal.isOpen(), true, 'drag from inside card to backdrop must not close');

        // Clean click on backdrop closes
        modal.el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
        modal.el.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0 }));
        modal.el.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0 }));
        assert.equal(modal.isOpen(), false);
        assert.equal(modal.el.getAttribute('aria-hidden'), 'true');

        // Escape closes when reopened and aborts in-flight fetch
        modal.open('pk');
        await flushAsync(10);
        const tabBtn = modal.el.querySelector('[data-tab="bao"]') as HTMLButtonElement;
        tabBtn.click();
        assert.ok(rafCallbacks.size > 0, 'tab switch schedules redraw rAF');
        const baryonSel = modal.el.querySelector('[data-slot="baryon-select"]') as HTMLSelectElement;
        baryonSel.value = 'simba_agn_jets';
        baryonSel.dispatchEvent(new Event('change', { bubbles: true }));
        const esc = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
        document.dispatchEvent(esc);
        assert.equal(modal.isOpen(), false, 'Escape must close modal');
        assert.ok(cancelledRafs.length > 0, 'close must cancel pending redraw rAF');
        assert.ok(aborts.some((s) => s.aborted), 'close must abort in-flight requests');

        // Destroy detaches element, ignores future open(), and survives store changes
        const prevSubs = store.get().theme;
        modal.destroy();
        modal.dispose();
        assert.equal(modal.el.parentElement, null);
        modal.open('bao');
        assert.equal(modal.isOpen(), false, 'destroyed modal must stay closed');
        store.patch({ theme: prevSubs === 'dark' ? 'light' : 'dark' });
        store.patch({ theme: prevSubs });
      } finally {
        modal.destroy();
        globalThis.fetch = origFetch;
        globalThis.requestAnimationFrame = origRaf;
        globalThis.cancelAnimationFrame = origCaf;
      }
    });
  });

  it('suppresses stale races, escapes malformed HTTP errors, sanitizes export filenames, and guards NaN/Inf/bounds', async () => {
    await withDom(async ({ window, document }) => {
      const origFetch = globalThis.fetch;
      const origCreateObj = URL.createObjectURL;
      const origRevokeObj = URL.revokeObjectURL;
      const notifications: Array<[string, string | undefined]> = [];
      const downloadedNames: string[] = [];
      const origClick = window.HTMLAnchorElement.prototype.click;

      const analyzeDeferreds: Deferred<Response>[] = [];
      let benchMode: 'error' | 'ok' = 'error';
      let lastAnalyzeBody: Record<string, unknown> = {};
      let exportSignal: AbortSignal | undefined;

      URL.createObjectURL = () => 'blob:mock-lss';
      URL.revokeObjectURL = () => {};
      window.HTMLAnchorElement.prototype.click = function clickAnchor(this: HTMLAnchorElement) {
        downloadedNames.push(this.download);
      };

      globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/api/lss/benchmarks')) {
          if (benchMode === 'error') {
            return textErrorResp(`${SCRIPT_OPEN}bad${SCRIPT_CLOSE}\n   ${'x'.repeat(250)}`, 502);
          }
          return jsonResp(makeLssBenchmarks());
        }
        if (url.includes('/api/lss/export')) {
          exportSignal = init?.signal ?? undefined;
          return jsonResp({ filename: '../../CON.csv', content: 'k,p\n0.1,100\n', format: 'csv' });
        }
        if (init?.body) {
          lastAnalyzeBody = JSON.parse(String(init.body)) as Record<string, unknown>;
        }
        const d = deferred<Response>();
        analyzeDeferreds.push(d);
        return d.promise;
      }) as typeof fetch;

      const modal = new LssBaoModal({
        onNotify: (msg, sub) => notifications.push([msg, sub]),
      });
      document.body.appendChild(modal.el);

      try {
        modal.open('pk');
        await flushAsync(8);

        // HTTP error text must be escaped (no script element created) and clipped
        const baryonHtml = modal.el.querySelector('[data-slot="baryon-table-body"]')!.innerHTML;
        assert.ok(!baryonHtml.includes(SCRIPT_OPEN), 'error HTML must escape script tags');
        assert.ok(baryonHtml.includes('&lt;script&gt;'), 'error HTML must contain escaped entity');
        assert.ok(baryonHtml.includes('...'), 'oversized HTTP error must be truncated');

        // Trigger a second request and resolve #2 first, then reject #1 late
        benchMode = 'ok';
        const hSlider = modal.el.querySelector('[data-slider="h"]') as HTMLInputElement;
        const origValue = hSlider.value;
        // Out-of-bounds value gets clamped to 0.8 in payload; NaN input is ignored
        Object.defineProperty(hSlider, 'value', { configurable: true, writable: true, value: '99' });
        hSlider.dispatchEvent(new Event('input', { bubbles: true }));
        Object.defineProperty(hSlider, 'value', { configurable: true, writable: true, value: 'not-a-number' });
        hSlider.dispatchEvent(new Event('input', { bubbles: true }));
        Object.defineProperty(hSlider, 'value', { configurable: true, writable: true, value: origValue });

        const baryonSel = modal.el.querySelector('[data-slot="baryon-select"]') as HTMLSelectElement;
        baryonSel.value = 'flamingo_fiducial';
        baryonSel.dispatchEvent(new Event('change', { bubbles: true }));
        assert.ok(analyzeDeferreds.length >= 2, `expected >= 2 analyze calls, got ${analyzeDeferreds.length}`);
        assert.equal(lastAnalyzeBody.h, 0.8, 'slider value must be clamped to upper bound');

        // Unknown preset/baryon IDs are ignored
        (modal as unknown as { applyPresetDefaults: (p: string) => void }).applyPresetDefaults('__proto__');

        // Resolve second with malformed/NaN/empty HMF/oversized RSD grid payload
        analyzeDeferreds[1].resolve(
          jsonResp(
            makeLssResult({
              z: Number.NaN,
              elapsed_ms: Number.POSITIVE_INFINITY,
              s_bary_k1: Number.NaN,
              k_eq_hmpc: Number.NaN,
              baryon_model_label: '',
              rsd_grid_size: 9999,
              hmf_curve: [],
            }),
          ),
        );
        await flushAsync(10);

        const kpiText = modal.el.querySelector('[data-slot="kpi-strip"]')!.textContent ?? '';
        assert.doesNotMatch(kpiText, NO_RAW_NONFINITE, 'KPI strip must never leak NaN/Infinity/undefined');
        const sbaryText = modal.el.querySelector('[data-slot="sbary-badge"]')!.textContent ?? '';
        assert.ok(sbaryText.includes('Hydro'), 'non-DMO empty baryon_model_label must fall back to Hydro');
        const hmfText = modal.el.querySelector('[data-slot="hmf-table-body"]')!.textContent ?? '';
        assert.equal(hmfText.trim(), '—', 'empty hmf_curve renders dash without throwing');

        // Stale rejection from request #1 must not overwrite status with Error
        const statusBefore = modal.el.querySelector('[data-slot="status"]')!.textContent;
        analyzeDeferreds[0].reject(new Error('stale boom'));
        await flushAsync(8);
        assert.equal(modal.el.querySelector('[data-slot="status"]')!.textContent, statusBefore);

        // Export sanitizes traversal + Windows reserved filename
        const exportBtn = modal.el.querySelector('[data-action="export-csv"]') as HTMLButtonElement;
        exportBtn.click();
        await flushAsync(8);
        assert.equal(downloadedNames[0], '_CON.csv', 'export filename must sanitize traversal & reserved names');
        assert.ok(exportSignal, 'export fetch must pass AbortSignal');

        // Load valid benchmarks and exercise keyboard activation on baryon & DESI rows
        await (modal as unknown as { fetchBenchmarks: () => Promise<void> }).fetchBenchmarks();
        analyzeDeferreds.length = 0;
        (modal as unknown as { updateTables: () => void }).updateTables();
        const simbaRow = modal.el.querySelector('[data-baryon-row="simba_agn_jets"]') as HTMLTableRowElement;
        assert.ok(simbaRow);
        assert.equal(simbaRow.getAttribute('tabindex'), '0');
        assert.ok(!simbaRow.innerHTML.includes(SCRIPT_OPEN), 'baryon label must be HTML-escaped');
        assert.doesNotMatch(simbaRow.textContent ?? '', NO_RAW_NONFINITE);
        simbaRow.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
        assert.equal(lastAnalyzeBody.baryon_model, 'simba_agn_jets');

        const oobDesiRow = modal.el.querySelector('[data-desi-z="9.500"]') as HTMLTableRowElement;
        assert.ok(oobDesiRow);
        assert.equal(oobDesiRow.getAttribute('tabindex'), '0');
        oobDesiRow.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }));
        assert.equal(lastAnalyzeBody.z, 2.4, 'DESI row click must clamp redshift to slider max');

        // Switch across all tabs with finite/NaN mixed data to ensure zero canvas exceptions
        for (const tabId of ['rsd', 'bao', 'hmf'] as const) {
          const btn = modal.el.querySelector(`[data-tab="${tabId}"]`) as HTMLButtonElement;
          btn.click();
          (modal as unknown as { redrawActiveTab: () => void }).redrawActiveTab();
        }
        assert.ok(notifications.some(([m]) => m.includes('Exported _CON.csv')));

        // Malformed growth_curve (< 2 points) resets DESI table body instead of leaving stale rows
        assert.ok(modal.el.querySelector('[data-slot="desi-table-body"] [data-desi-z]'));
        (modal as unknown as { data: ReturnType<typeof makeLssResult>; updateTables: () => void }).data = makeLssResult({
          growth_curve: [],
        });
        (modal as unknown as { updateTables: () => void }).updateTables();
        assert.equal((modal.el.querySelector('[data-slot="desi-table-body"]')!.textContent ?? '').trim(), '—');
      } finally {
        modal.destroy();
        globalThis.fetch = origFetch;
        URL.createObjectURL = origCreateObj;
        URL.revokeObjectURL = origRevokeObj;
        window.HTMLAnchorElement.prototype.click = origClick;
      }
    });
  });
});

describe('MergerHistoryModal offline hardening', () => {
  it('handles open/close aria-hidden ordering, Escape close, drag-safe backdrop guard, loader aria-controls, and destroy cleanup', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      globalThis.fetch = (async (input: unknown) => {
        const url = String(input);
        if (url.includes('/api/tng/simulations')) {
          return jsonResp({
            cached_cutouts: [
              { sim: 'TNG50|1', snap: 99, subhalo_id: 488530, has_mpb: true },
              { sim: 'Bad', snap: Number.NaN, subhalo_id: 1, has_mpb: true },
              { sim: 'TNG50-1', snap: 99.5, subhalo_id: -1, has_mpb: true },
            ],
          });
        }
        return jsonResp(makeHistory());
      }) as typeof fetch;

      const modal = new MergerHistoryModal();
      document.body.appendChild(modal.el);

      try {
        modal.open();
        assert.equal(modal.isOpen(), true);
        assert.equal(modal.el.getAttribute('aria-hidden'), 'false');
        await flushAsync(10);

        const dialog = modal.el.querySelector('[role="dialog"]') as HTMLElement;
        const toggleLoader = modal.el.querySelector('[data-mh-toggle-loader]') as HTMLButtonElement;
        const drawer = modal.el.querySelector('[data-slot="mh-loader-drawer"]') as HTMLElement;
        assert.equal(toggleLoader.getAttribute('aria-controls'), drawer.id);

        // Open loader drawer & verify pipe-safe cached option parsing
        toggleLoader.click();
        assert.equal(drawer.hidden, false);
        assert.equal(toggleLoader.getAttribute('aria-expanded'), 'true');
        await flushAsync(10);
        const select = modal.el.querySelector('[data-slot="mh-cached-select"]') as HTMLSelectElement;
        assert.equal(select.options.length, 2, 'invalid NaN cached cutout must be filtered out');
        assert.equal(select.options[1].value, 'TNG50|1|99|488530');

        // Drag from inside dialog to backdrop must NOT close
        dialog.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
        modal.el.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0 }));
        modal.el.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0 }));
        assert.equal(modal.isOpen(), true);

        // Escape closes modal
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        assert.equal(modal.isOpen(), false);
        assert.equal(modal.el.getAttribute('aria-hidden'), 'true');

        // Destroy prevents further opens
        modal.destroy();
        modal.dispose();
        assert.equal(modal.el.parentElement, null);
        modal.open('cluster_bcg');
        assert.equal(modal.isOpen(), false);
      } finally {
        modal.destroy();
        globalThis.fetch = origFetch;
      }
    });
  });

  it('suppresses stale preset races, guards cyclic DAGs and NaN/XSS payloads, and sanitizes PNG/CSV exports', async () => {
    await withDom(async ({ window, document }) => {
      const origFetch = globalThis.fetch;
      const origClick = window.HTMLAnchorElement.prototype.click;
      const origToDataUrl = window.HTMLCanvasElement.prototype.toDataURL;
      const downloadedNames: string[] = [];
      const reqs: Deferred<Response>[] = [];

      window.HTMLAnchorElement.prototype.click = function clickAnchor(this: HTMLAnchorElement) {
        downloadedNames.push(this.download);
      };
      window.HTMLCanvasElement.prototype.toDataURL = () => 'data:image/png;base64,AA==';

      globalThis.fetch = (async () => {
        const d = deferred<Response>();
        reqs.push(d);
        return d.promise;
      }) as typeof fetch;

      const modal = new MergerHistoryModal();
      document.body.appendChild(modal.el);

      try {
        modal.open('mw_starforming');
        const p2 = modal.loadPreset('quenched_elliptical');
        assert.equal(reqs.length, 2);

        // Resolve newer request with malformed cyclic DAG, XSS merger_id, NaN/out-of-bounds meta
        const badHist = makeHistory({
          meta: {
            source_kind: 'custom',
            sim_name: '../TNG/Bad:Sim',
            subhalo_id: Number.NaN,
            root_snap: 99,
            n_snaps: 2,
            n_mergers_total: 1,
            n_major_mergers: 1,
            n_minor_mergers: 0,
            last_major_merger_t_lb_gyr: Number.NaN,
            last_major_merger_z: Number.POSITIVE_INFINITY,
            kinetic_switch_t_lb_gyr: null,
            kinetic_switch_z: Number.NaN,
            quenching_t_lb_gyr: null,
            quenching_z: null,
            final_ex_situ_frac: 5.0,
          },
          dag_nodes: [
            {
              node_id: 10,
              snap_num: 50,
              redshift: Number.NaN,
              lookback_gyr: 5.0,
              subfind_id: 1,
              mstar_msun: -1,
              mgas_msun: 0,
              gas_frac: Number.NaN,
              is_mpb: false,
              branch_depth: 1,
              parent_node_id: 11,
            },
            {
              node_id: 11,
              snap_num: 49,
              redshift: 1.0,
              lookback_gyr: 6.0,
              subfind_id: 2,
              mstar_msun: 1e9,
              mgas_msun: 1e9,
              gas_frac: 0.5,
              is_mpb: false,
              branch_depth: 2,
              parent_node_id: 10,
            },
            {
              node_id: 12,
              snap_num: 99,
              redshift: 0.0,
              lookback_gyr: 0.0,
              subfind_id: 42,
              mstar_msun: 1e10,
              mgas_msun: 1e9,
              gas_frac: 0.1,
              is_mpb: true,
              branch_depth: 0,
              parent_node_id: null,
            },
          ],
          dag_edges: [
            { from_node_id: 10, to_node_id: 11, is_mpb: false, is_merger: false },
            { from_node_id: 11, to_node_id: 10, is_mpb: false, is_merger: false },
          ],
          mergers: [
            {
              merger_id: `${SCRIPT_OPEN}x${SCRIPT_CLOSE}` as unknown as number,
              snap_num: 50,
              redshift: Number.NaN,
              t_lb_gyr: Number.POSITIVE_INFINITY,
              mass_ratio: Number.NaN,
              classification: 'major',
              m1_msun: 0,
              m2_msun: -5,
              progenitor_node_id: 10,
              progenitor_subfind_id: 1,
              descendant_node_id: 12,
              gas_frac_progenitor: Number.NaN,
              is_wet: false,
            },
            {
              merger_id: 2,
              snap_num: 49,
              redshift: Number.NaN,
              t_lb_gyr: Number.NaN,
              mass_ratio: 0.3,
              classification: 'major',
              m1_msun: 1e10,
              m2_msun: 3e9,
              progenitor_node_id: 11,
              progenitor_subfind_id: 2,
              descendant_node_id: 12,
              gas_frac_progenitor: 0.2,
              is_wet: false,
            },
          ],
        });

        reqs[1].resolve(jsonResp(badHist));
        await p2;
        await flushAsync(6);

        const milestonesText = modal.el.querySelector('[data-slot="mh-milestones"]')!.textContent ?? '';
        assert.doesNotMatch(milestonesText, NO_RAW_NONFINITE);
        assert.ok(milestonesText.includes('100.0%'), 'ex-situ fraction must clamp to 100%');
        assert.ok(milestonesText.includes('0.0%'), 'in-situ fraction must clamp to 0%');

        const eventCardHtml = modal.el.querySelector('[data-slot="mh-event-card"]')!.innerHTML;
        assert.ok(!eventCardHtml.includes(SCRIPT_OPEN), 'event card must escape merger_id');
        assert.ok(eventCardHtml.includes('&lt;script&gt;'), 'event card must render escaped entity');
        assert.doesNotMatch(modal.el.querySelector('[data-slot="mh-event-card"]')!.textContent ?? '', NO_RAW_NONFINITE);

        // Stale request #1 fails after #2 succeeded — must NOT overwrite subtitle
        const subBefore = modal.el.querySelector('[data-slot="mh-subtitle"]')!.textContent;
        reqs[0].reject(new Error(`stale ${SCRIPT_OPEN}err${SCRIPT_CLOSE}`));
        await flushAsync(6);
        assert.equal(modal.el.querySelector('[data-slot="mh-subtitle"]')!.textContent, subBefore);

        // Draw timeline + DAG directly (with cyclic nodes & NaN/Inf fields) without throwing
        (modal as unknown as { drawAll: () => void }).drawAll();

        // Pointer event with NaN coordinates is safely ignored
        const tlCanvas = modal.el.querySelector('[data-slot="mh-timeline-canvas"]') as HTMLCanvasElement;
        tlCanvas.dispatchEvent(new MouseEvent('mousemove', { clientX: Number.NaN, clientY: 10 }));

        // PNG export sanitizes filename
        (modal.el.querySelector('[data-mh-export-png]') as HTMLButtonElement).click();
        assert.equal(downloadedNames[0], 'halosight_merger_tree_tng_bad_sim_sub0.png');

        // CSV & filename helpers remain defensive on malformed inputs
        assert.equal(sanitizeMergerHistoryFilenamePart(null as unknown as string, 'fallback'), 'fallback');
        const emptyCsv = buildMergerHistoryMpbCsv({} as AssemblyHistory);
        assert.ok(emptyCsv.startsWith('sim_name,subhalo_id,source_kind,'));
        const emptyMergersCsv = buildMergerHistoryMergersCsv({} as AssemblyHistory);
        assert.ok(emptyMergersCsv.startsWith('sim_name,subhalo_id,source_kind,'));
      } finally {
        modal.destroy();
        globalThis.fetch = origFetch;
        window.HTMLAnchorElement.prototype.click = origClick;
        window.HTMLCanvasElement.prototype.toDataURL = origToDataUrl;
      }
    });
  });
});
