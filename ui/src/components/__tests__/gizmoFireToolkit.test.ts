import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  GIZMO_FIRE_PRESETS,
  GizmoFireToolkitModal,
  fmtFinite,
  resolveGizmoFirePresetId,
} from '../GizmoFireToolkitModal';
import {
  generateCanonicalDeckPreview,
  getToolkitById,
  normalizeToolkitId,
} from '../../lib/toolkitRegistry';
import { withDom } from '../../test/domHarness';

const readSrc = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

function makeMockRunResponse(reqBody: Record<string, unknown>, overrides?: { upstream_executed?: boolean; upstream_version?: string | null }) {
  const preset = String(reqBody.preset ?? 'm12i_latte_mw') as keyof typeof GIZMO_FIRE_PRESETS;
  const spec = GIZMO_FIRE_PRESETS[preset] ?? GIZMO_FIRE_PRESETS.m12i_latte_mw;
  const nSfh = Number(reqBody.n_sfh_bins ?? spec.n_sfh_bins);
  const nRad = Number(reqBody.n_radial_bins ?? spec.n_radial_bins);
  const sfhWin = Number(reqBody.sfh_window_gyr ?? spec.sfh_window_gyr);
  const sgas = Number(reqBody.sigma_gas_msun_pc2 ?? spec.sigma_gas_msun_pc2);
  const fb = Number(reqBody.feedback_boost ?? spec.feedback_boost);
  const ssfr = 1.8e-3 * Math.pow(sgas / 10.0, 1.4) / Math.max(fb, 0.2);

  return {
    toolkit_id: 'gizmo-fire',
    engine_mode: overrides?.upstream_executed ? 'upstream' : 'analytical_preview',
    engine_used: overrides?.upstream_executed ? `upstream_gizmo_analysis (${overrides.upstream_version ?? '1.1'})` : 'builtin_rust',
    upstream_executed: Boolean(overrides?.upstream_executed),
    upstream_version: overrides?.upstream_version ?? null,
    env_group: 'cgm',
    config: {
      preset,
      halo_id: String(reqBody.halo_id ?? spec.halo_id),
      log_mvir_msun: Number(reqBody.log_mvir_msun ?? spec.log_mvir_msun),
      log_mstar_msun: Number(reqBody.log_mstar_msun ?? spec.log_mstar_msun),
      redshift: Number(reqBody.redshift ?? spec.redshift),
      gas_fraction: Number(reqBody.gas_fraction ?? spec.gas_fraction),
      metallicity_zsun: Number(reqBody.metallicity_zsun ?? spec.metallicity_zsun),
      burstiness_dex: Number(reqBody.burstiness_dex ?? spec.burstiness_dex),
      sigma_gas_msun_pc2: sgas,
      feedback_boost: fb,
      cr_feedback: Boolean(reqBody.cr_feedback ?? spec.cr_feedback),
      sfh_window_gyr: sfhWin,
      n_sfh_bins: nSfh,
      n_radial_bins: nRad,
      seed: Number(reqBody.seed ?? spec.seed),
    },
    summary: {
      r_vir_kpc: 210.5,
      v_vir_kms: 162.0,
      v_circ_kms: 186.3,
      t_vir_k: 9.5e5,
      mean_sfr_msun_yr: 3.1,
      peak_sfr_msun_yr: 12.4,
      burst_duty_cycle: 0.28,
      measured_sigma_sfr_dex: 0.24,
      stellar_mass_formed_msun: 6.2e9,
      eta_m_025rvir: 1.45,
      eta_e_025rvir: 0.42,
      eta_z_025rvir: 0.36,
      v_out_95_025rvir_kms: 420.0,
      v_esc_025rvir_kms: 510.0,
      f_cov_hi_05rvir: 0.68,
      f_cov_ovi_05rvir: 0.54,
      sigma_sfr_msun_yr_kpc2: ssfr,
      t_dep_gyr: 1e-3 * sgas / ssfr,
      t_ff_myr: 12.5,
      eps_ff: 0.018,
      f_h2: 0.62,
      feedback_regime: 'Steady-Disk Feedback',
    },
    sfh_timeline: Array.from({ length: Math.min(nSfh, 12) }, (_, i) => ({
      lookback_gyr: (i / 11) * sfhWin,
      sfr_10myr_msun_yr: 1.5 + (i % 3) * 2.2,
      sfr_100myr_msun_yr: 2.1 + (i % 2) * 0.8,
      burst_ratio: 1.1,
      eta_m: 1.2 + i * 0.05,
      eta_e: 0.35,
      eta_z: 0.3,
      mdot_out_msun_yr: 2.4,
      edot_out_erg_s: 1e41,
    })),
    radial_profile: Array.from({ length: Math.min(nRad, 8) }, (_, i) => ({
      r_over_rvir: 0.05 + (i / 7) * 1.15,
      r_kpc: 10.0 + i * 30.0,
      v_esc_kms: 550.0 - i * 35.0,
      v_out_cool_kms: 180.0 - i * 10.0,
      v_out_warm_kms: 320.0 - i * 15.0,
      v_out_hot_kms: 620.0 - i * 25.0,
      v_out_95_kms: 490.0 - i * 20.0,
      f_cov_hi: Math.max(0.05, 0.9 - i * 0.1),
      f_cov_mgii: Math.max(0.03, 0.7 - i * 0.08),
      f_cov_civ: Math.max(0.04, 0.75 - i * 0.07),
      f_cov_ovi: Math.max(0.05, 0.85 - i * 0.06),
      mdot_shell_msun_yr: 2.1,
    })),
    ks_track: [1, 5, 20, 100, 500, 2000].map((g) => ({
      sigma_gas_msun_pc2: g,
      sigma_sfr_fire_msun_yr_kpc2: 1.8e-3 * Math.pow(g / 10.0, 1.4) / Math.max(fb, 0.2),
      sigma_sfr_ks98_msun_yr_kpc2: 2.5e-4 * Math.pow(g, 1.4),
      t_dep_gyr: 1.0,
      t_ff_myr: 10.0,
      eps_ff: 0.015,
      f_h2: 0.5,
    })),
    run_gizmo_analysis_py: 'import gizmo_analysis as gizmo\npart = gizmo.io.Read.read_snapshots(["gas", "star"])\n',
    run_fire_studio_py: 'from firestudio.studios.gas_studio import GasStudio\nGasStudio()\n',
    bibtex: '@article{Hopkins2015GIZMO, title={GIZMO}}',
  };
}

describe('GizmoFireToolkitModal (GIZMO / FIRE-2 Feedback & Outflow Studio)', () => {
  it('exposes all 5 calibrated FIRE-2 halo presets with valid physical bounds', () => {
    const keys = Object.keys(GIZMO_FIRE_PRESETS);
    assert.deepEqual(keys, [
      'm12i_latte_mw',
      'm12f_bursty_z2',
      'm11q_dwarf_starburst',
      'm10q_isolated_dwarf',
      'm13a1_massive_group',
    ]);

    for (const [id, preset] of Object.entries(GIZMO_FIRE_PRESETS)) {
      assert.ok(preset.label.length > 0, `preset ${id} needs a label`);
      assert.ok(preset.log_mvir_msun >= 8.5 && preset.log_mvir_msun <= 13.5);
      assert.ok(preset.log_mstar_msun >= 5.0 && preset.log_mstar_msun <= 12.0);
      assert.ok(preset.redshift >= 0.0 && preset.redshift <= 6.0);
      assert.ok(preset.gas_fraction > 0.0 && preset.gas_fraction < 1.0);
      assert.ok(preset.burstiness_dex >= 0.05 && preset.burstiness_dex <= 1.2);
      assert.ok(preset.sigma_gas_msun_pc2 >= 1.0);
    }

    assert.equal(resolveGizmoFirePresetId('m12f'), 'm12f_bursty_z2');
    assert.equal(resolveGizmoFirePresetId('m10q_isolated_dwarf'), 'm10q_isolated_dwarf');
    assert.equal(resolveGizmoFirePresetId('unknown_preset'), null);
  });

  it('formats KPI numbers safely for finite and non-finite values', () => {
    assert.equal(fmtFinite(1.2345, 2), '1.23');
    assert.equal(fmtFinite(Number.NaN, 2), 'N/A');
    assert.equal(fmtFinite(Number.POSITIVE_INFINITY, 2), 'N/A');
    assert.equal(fmtFinite(null, 2, '--'), '--');
  });

  it('obeys WCAG 2.2 AA, AbortController, monotonic guard, and UI invariant rules', () => {
    const code = readSrc('components/GizmoFireToolkitModal.ts');
    assert.ok(!code.includes('\u00b7'), 'must not contain middle dot U+00B7');
    assert.ok(!code.includes('\u2022'), 'must not contain bullet U+2022');
    assert.ok(code.includes("setAttribute('role', 'dialog')"));
    assert.ok(code.includes("setAttribute('aria-modal', 'true')"));
    assert.ok(code.includes('role="tablist"'));
    assert.ok(code.includes('aria-live="polite"'));
    assert.ok(code.includes('new AbortController()'));
    assert.ok(code.includes('signal: controller.signal'));
    assert.ok(code.includes('runRequestGen'));
    assert.ok(code.includes('this.runAbortController?.abort()'));
    assert.ok(code.includes('/api/toolkits/gizmo-fire/run'));
    assert.ok(code.includes('/api/toolkits/gizmo-fire/status'));
    assert.ok(code.includes('createRealDataBridgeBar'));
    assert.ok(code.includes('resolveHonestEngineProvenance'));
    assert.ok(code.includes('augmentScriptWithUpload'));
    assert.ok(code.includes('Analytical Preview'));

    const fillTextMatches = code.match(/fillText\([^)]*\)/g) ?? [];
    assert.ok(fillTextMatches.length > 0);
    for (const call of fillTextMatches) {
      assert.ok(!/\$[^$]+\$/.test(call), `raw LaTeX found in canvas fillText: ${call}`);
    }
  });

  it('is registered in toolkitRegistry, LabsHubModal, and main.ts without duplicate ?toolkit= handler', () => {
    assert.equal(normalizeToolkitId('gizmo-fire'), 'gizmo-fire');
    assert.equal(normalizeToolkitId('fire2'), 'gizmo-fire');
    const spec = getToolkitById('gizmo-fire');
    assert.ok(spec);
    assert.equal(spec.deepLinkLabId, 'gizmo-fire');
    const preview = generateCanonicalDeckPreview(spec, { objectName: 'm12i', redshift: 0.0 });
    assert.ok(preview.includes('gizmo_analysis'));

    const hub = readSrc('data/labsHubCatalog.ts');
    const main = readSrc('main.ts');
    assert.ok(hub.includes("'onOpenGizmoFireToolkit'"));
    assert.ok(hub.includes("id: 'gizmo-fire-toolkit'"));
    assert.ok(main.includes("'gizmoFireToolkit'"));
    assert.ok(main.includes("case 'gizmo-fire':"));
    assert.ok(!main.includes('const dlToolkit ='), 'must not duplicate ?toolkit= handling in main.ts');
  });

  it('implements WCAG 2.2 AA focus trap, close({ silent: true }), and ARIA tablist/tabpanel in happy-dom', async () => {
    await withDom(async ({ document, window }) => {
      const prevFetch = globalThis.fetch;
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/api/toolkits/gizmo-fire/status')) {
          return new Response(
            JSON.stringify({
              toolkit_id: 'gizmo-fire',
              native_engine: 'cgs-core::gizmo_fire_toolkit (Rust)',
              native_available: true,
              python_available: true,
              python_version: '3.12.9',
              gizmo_analysis_available: false,
              gizmo_analysis_version: null,
              fire_studio_available: false,
              fire_studio_version: null,
              h5py_available: true,
              external_bridge_ready: false,
              env_group: 'cgm',
              install_command: 'pip install gizmo-analysis halo-analysis firestudio h5py',
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.includes('/api/envs')) {
          return new Response(
            JSON.stringify({ root: null, uv: 'uv', python: '3.12', free_bytes: null, groups: [] }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
        return new Response(JSON.stringify(makeMockRunResponse(body)), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }) as typeof fetch;

      try {
        const opener = document.createElement('button');
        opener.id = 'gf-test-opener';
        opener.textContent = 'Open GIZMO';
        document.body.appendChild(opener);
        opener.focus();
        assert.equal(document.activeElement, opener);

        const modal = new GizmoFireToolkitModal();
        modal.open();
        assert.equal(modal.isOpen(), true);
        assert.equal(modal.el.getAttribute('aria-hidden'), 'false');

        // Focus moved inside modal to first focusable element
        const firstFocus = document.activeElement as HTMLElement | null;
        assert.ok(firstFocus && modal.el.contains(firstFocus));
        assert.notEqual(firstFocus, opener);

        // ModalFocusTrap wraps Shift+Tab on first focusable to last visible focusable
        const shiftTab = new window.KeyboardEvent('keydown', {
          key: 'Tab',
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        });
        document.dispatchEvent(shiftTab as unknown as Event);
        assert.equal(shiftTab.defaultPrevented, true);
        const lastFocus = document.activeElement as HTMLElement | null;
        assert.ok(lastFocus && modal.el.contains(lastFocus));
        assert.notEqual(lastFocus, firstFocus);

        // Tab on last focusable wraps back to first focusable
        const forwardTab = new window.KeyboardEvent('keydown', {
          key: 'Tab',
          shiftKey: false,
          bubbles: true,
          cancelable: true,
        });
        document.dispatchEvent(forwardTab as unknown as Event);
        assert.equal(forwardTab.defaultPrevented, true);
        assert.equal(document.activeElement, firstFocus);

        // ARIA tablist / tabpanel attributes on all 5 tabs and panels
        const tabs = Array.from(modal.el.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
        assert.equal(tabs.length, 5);
        const canvasPanel = modal.el.querySelector<HTMLElement>('#gf-canvas-wrap');
        const scriptPanel = modal.el.querySelector<HTMLElement>('#gf-script-pane');
        assert.equal(canvasPanel?.getAttribute('role'), 'tabpanel');
        assert.equal(scriptPanel?.getAttribute('role'), 'tabpanel');
        assert.equal(canvasPanel?.getAttribute('aria-labelledby'), 'gf-tab-sfh');
        assert.equal(scriptPanel?.getAttribute('aria-labelledby'), 'gf-tab-script');

        for (const tab of tabs) {
          assert.ok(tab.id.startsWith('gf-tab-'), `tab missing id: ${tab.outerHTML}`);
          const ctrl = tab.getAttribute('aria-controls');
          assert.ok(ctrl === 'gf-canvas-wrap' || ctrl === 'gf-script-pane' || ctrl === 'gf-lab-pane');
          const selected = tab.getAttribute('aria-selected') === 'true';
          assert.equal(tab.getAttribute('tabindex'), selected ? '0' : '-1');
        }

        // Click Python & BibTeX tab -> updates aria-selected, roving tabindex, and panel visibility
        const scriptTab = modal.el.querySelector<HTMLButtonElement>('#gf-tab-script')!;
        scriptTab.click();
        assert.equal(scriptTab.getAttribute('aria-selected'), 'true');
        assert.equal(scriptTab.getAttribute('tabindex'), '0');
        assert.equal(tabs[0].getAttribute('aria-selected'), 'false');
        assert.equal(tabs[0].getAttribute('tabindex'), '-1');
        assert.equal(canvasPanel?.style.display, 'none');
        assert.equal(scriptPanel?.style.display, 'flex');

        // Click CGM tab -> restores canvas panel and updates aria-labelledby
        const cgmTab = modal.el.querySelector<HTMLButtonElement>('#gf-tab-cgm')!;
        cgmTab.click();
        assert.equal(cgmTab.getAttribute('aria-selected'), 'true');
        assert.equal(canvasPanel?.style.display, 'block');
        assert.equal(canvasPanel?.getAttribute('aria-labelledby'), 'gf-tab-cgm');

        // Normal close restores focus to opener
        modal.close();
        await new Promise((r) => setTimeout(r, 25));
        assert.equal(modal.isOpen(), false);
        assert.equal(document.activeElement, opener);

        // Silent close does NOT steal focus back to opener via ModalFocusTrap
        modal.open();
        const insideBeforeSilentClose = document.activeElement;
        assert.ok(insideBeforeSilentClose && modal.el.contains(insideBeforeSilentClose));
        modal.close({ silent: true });
        await new Promise((r) => setTimeout(r, 25));
        assert.equal(modal.isOpen(), false);
        assert.notEqual(document.activeElement, opener);

        modal.destroy();
      } finally {
        globalThis.fetch = prevFetch;
      }
    });
  });

  it('binds all 15 GizmoFireRequest controls, preserves detected bridge versions, and renders canvas ticks/legends without KS clipping', async () => {
    await withDom(async () => {
      const prevFetch = globalThis.fetch;
      const runRequests: Array<Record<string, unknown>> = [];
      let upstreamMode = false;

      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/api/toolkits/gizmo-fire/status')) {
          return new Response(
            JSON.stringify({
              toolkit_id: 'gizmo-fire',
              native_engine: 'cgs-core::gizmo_fire_toolkit (Rust)',
              native_available: true,
              python_available: true,
              python_version: '3.12.9',
              gizmo_analysis_available: true,
              gizmo_analysis_version: '1.1',
              halo_analysis_available: true,
              halo_analysis_version: '1.1',
              fire_studio_available: true,
              fire_studio_version: '2.1.0',
              h5py_available: true,
              external_bridge_ready: true,
              env_group: 'cgm',
              install_command: 'pip install gizmo-analysis halo-analysis firestudio h5py',
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.includes('/api/envs')) {
          return new Response(
            JSON.stringify({
              root: null,
              uv: 'uv',
              python: '3.12',
              free_bytes: null,
              groups: [
                {
                  id: 'cgm',
                  description: 'CGM',
                  state: 'ready',
                  bundled_lock: 'abc',
                  installed_lock: 'abc',
                  size_bytes: 1000,
                  download_estimate_bytes: 0,
                  locked_packages: 137,
                  packages: [],
                  changes: [],
                  selftest: { ok: true },
                  op: null,
                },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
        runRequests.push(body);
        return new Response(
          JSON.stringify(
            makeMockRunResponse(body, {
              upstream_executed: upstreamMode,
              upstream_version: upstreamMode ? '1.1' : null,
            }),
          ),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }) as typeof fetch;

      // Spy on canvas 2D calls to verify tick labels, legends, and dynamic KS operating-point coordinates
      const fillTexts: string[] = [];
      const arcCalls: Array<{ x: number; y: number; r: number }> = [];
      const origGetContext = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, ...args: unknown[]) {
        const ctx = origGetContext.apply(this, args as [string]) as Record<string, unknown> | null;
        if (!ctx || (ctx as { __gfWrapped?: boolean }).__gfWrapped) return ctx as unknown as CanvasRenderingContext2D;
        const origFillText = ctx.fillText as (text: string, x: number, y: number) => void;
        const origArc = ctx.arc as (x: number, y: number, r: number, s: number, e: number) => void;
        ctx.fillText = (text: string, x: number, y: number) => {
          fillTexts.push(String(text));
          return origFillText.call(ctx, text, x, y);
        };
        ctx.arc = (x: number, y: number, r: number, s: number, e: number) => {
          arcCalls.push({ x, y, r });
          return origArc.call(ctx, x, y, r, s, e);
        };
        (ctx as { __gfWrapped?: boolean }).__gfWrapped = true;
        return ctx as unknown as CanvasRenderingContext2D;
      } as typeof HTMLCanvasElement.prototype.getContext;

      try {
        const modal = new GizmoFireToolkitModal();
        modal.open();
        await new Promise((r) => setTimeout(r, 30));

        // 1. renderBridgeStatus preserves version-bearing detected badge when external_bridge_ready is true
        const bridgeEl = modal.el.querySelector<HTMLElement>('#gf-bridge-status')!;
        assert.ok(
          bridgeEl.textContent?.includes('gizmo_analysis 1.1') &&
            bridgeEl.textContent?.includes('firestudio 2.1.0'),
          `Expected version-bearing detected badge, got: ${bridgeEl.textContent}`,
        );

        // 2. All 15 GizmoFireRequest controls exist in the DOM
        const requiredControls = [
          'gf-preset',
          'gf-halo-id',
          'gf-mvir',
          'gf-mstar',
          'gf-redshift',
          'gf-fgas',
          'gf-z',
          'gf-burst',
          'gf-sgas',
          'gf-fb',
          'gf-sfh-win',
          'gf-sfh-bins',
          'gf-rad-bins',
          'gf-seed',
          'gf-cr',
        ];
        for (const id of requiredControls) {
          assert.ok(modal.el.querySelector(`#${id}`), `Missing control #${id}`);
        }

        // Update the 4 newly-added controls + high-density low-feedback KS parameters
        const setInput = (id: string, val: string) => {
          const el = modal.el.querySelector<HTMLInputElement>(`#${id}`)!;
          el.value = val;
          el.dispatchEvent(new Event('input', { bubbles: true }));
        };
        setInput('gf-sfh-win', '4.0');
        setInput('gf-sfh-bins', '128');
        setInput('gf-rad-bins', '36');
        setInput('gf-seed', '777');
        setInput('gf-sgas', '2000');
        setInput('gf-fb', '0.2');

        modal.el.querySelector<HTMLButtonElement>('[data-action="run"]')!.click();
        await new Promise((r) => setTimeout(r, 30));

        const lastReq = runRequests[runRequests.length - 1];
        assert.equal(lastReq.sfh_window_gyr, 4.0);
        assert.equal(lastReq.n_sfh_bins, 128);
        assert.equal(lastReq.n_radial_bins, 36);
        assert.equal(lastReq.seed, 777);
        assert.equal(lastReq.sigma_gas_msun_pc2, 2000);
        assert.equal(lastReq.feedback_boost, 0.2);
        assert.equal(Object.keys(lastReq).length, 15);

        // 3. KPI grid & scripts populated
        assert.equal(modal.el.querySelectorAll('.gizmo-fire-kpi').length, 7);
        assert.ok(modal.el.querySelector('#gf-code-gizmo')?.textContent?.includes('gizmo_analysis'));
        assert.ok(modal.el.querySelector('#gf-code-studio')?.textContent?.includes('GasStudio'));

        // 4. SFH, CGM, and KS canvas tabs draw numeric ticks, legends, and unclipped KS marker
        assert.ok(fillTexts.some((t) => t === 'SFR (10 Myr)'));
        assert.ok(fillTexts.some((t) => t === 'η(M) mass'));
        assert.ok(fillTexts.some((t) => /^\d+\.\d{2}$/.test(t)), 'SFH X ticks must be drawn');

        fillTexts.length = 0;
        modal.el.querySelector<HTMLButtonElement>('#gf-tab-cgm')!.click();
        assert.ok(fillTexts.some((t) => t === 'Hot outflow'));
        assert.ok(fillTexts.some((t) => t === 'O VI'));
        assert.ok(fillTexts.some((t) => t === '0.50'), 'CGM covering fraction ticks must be drawn');

        fillTexts.length = 0;
        arcCalls.length = 0;
        modal.el.querySelector<HTMLButtonElement>('#gf-tab-ks')!.click();
        assert.ok(fillTexts.some((t) => t === 'FIRE-2 Equilibrium'));
        assert.ok(fillTexts.some((t) => t === 'KS98 (N = 1.4)'));
        assert.ok(fillTexts.some((t) => t === 'Operating Point'));
        assert.ok(fillTexts.some((t) => Number.parseFloat(t) >= 2.0), 'KS Y ticks must scale above 1.5');
        const opMarker = arcCalls.find((a) => a.r === 6);
        assert.ok(opMarker, 'KS operating point marker must be drawn');
        assert.ok(opMarker.y >= 34 && opMarker.y <= 340 - 48, `KS marker y=${opMarker.y} clipped outside plot frame`);

        // 5. Upstream execution mode updates provenance badge cleanly
        upstreamMode = true;
        modal.el.querySelector<HTMLButtonElement>('[data-action="run"]')!.click();
        await new Promise((r) => setTimeout(r, 30));
        assert.ok(
          bridgeEl.textContent?.includes('Upstream: gizmo_analysis / firestudio v1.1'),
          `Expected Upstream badge when upstream_executed=true, got: ${bridgeEl.textContent}`,
        );

        // 6. Preset switch updates halo_id
        const presetSel = modal.el.querySelector<HTMLSelectElement>('#gf-preset')!;
        presetSel.value = 'm10q_isolated_dwarf';
        presetSel.dispatchEvent(new Event('change', { bubbles: true }));
        await new Promise((r) => setTimeout(r, 30));
        assert.equal(modal.el.querySelector<HTMLInputElement>('#gf-halo-id')?.value, 'm10q_res250');

        modal.destroy();
      } finally {
        HTMLCanvasElement.prototype.getContext = origGetContext;
        globalThis.fetch = prevFetch;
      }
    });
  });

  it('namespaces CSS classes to .gizmo-fire-* (zero .gf-* collision with GALFIT) and supports Light theme', () => {
    const code = readSrc('components/GizmoFireToolkitModal.ts');
    assert.ok(!/\.gf-[a-z0-9-]+/i.test(code), 'must not define or query colliding .gf-* CSS classes');
    assert.ok(!/class="[^"]*\bgf-/.test(code), 'must not emit colliding gf-* class attributes');
    assert.ok(code.includes('.gizmo-fire-backdrop'));
    assert.ok(code.includes('.gizmo-fire-dialog'));
    assert.ok(code.includes('.gizmo-fire-header'));
    assert.ok(code.includes('.gizmo-fire-btn'));
    assert.ok(code.includes("[data-theme='light'] .gizmo-fire-dialog"));
    assert.ok(code.includes('var(--bg-surface-solid'));
    assert.ok(code.includes('var(--text-primary'));
  });
});
