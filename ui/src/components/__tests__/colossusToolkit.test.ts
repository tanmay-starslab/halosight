import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  COLOSSUS_PRESET_MAP,
  ColossusToolkitModal,
  DEFAULT_COLOSSUS_PARAMS,
  SLIDER_DEBOUNCE_MS,
  formatColossusNumber,
} from '../ColossusToolkitModal';
import { LABS_HUB_CATALOG } from '../LabsHubModal';
import { generateCanonicalDeckPreview, getToolkitById } from '../../lib/toolkitRegistry';
import { withDom } from '../../test/domHarness';

const src = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

function makeColossusRunPayload(overrides: Record<string, unknown> = {}) {
  const n = Number(overrides.grid_points ?? 24);
  const logM = Number(overrides.log10_halo_mass ?? 14.0);
  return {
    engine_mode: 'analytical_preview',
    engine_used: 'cgs-core::colossus_toolkit (Rust Analytical Preview)',
    cosmology_name: overrides.cosmology_name ?? 'planck18',
    omega_m: overrides.omega_m ?? 0.3153,
    omega_b: overrides.omega_b ?? 0.0493,
    omega_lambda: 0.6847,
    h: overrides.h ?? 0.6736,
    sigma8: overrides.sigma8 ?? 0.8111,
    n_s: overrides.n_s ?? 0.9649,
    redshift: overrides.redshift ?? 0.0,
    mdef: overrides.mdef ?? '200m',
    hmf_model: overrides.hmf_model ?? 'tinker08',
    conc_model: overrides.conc_model ?? 'diemer19',
    log10_halo_mass: logM,
    gamma_accretion: overrides.gamma_accretion ?? 2.0,
    growth_factor_d: 1.0,
    growth_rate_f: 0.529,
    omega_m_z: 0.3153,
    delta_c_z: 1.686,
    delta_vir_z: 103.0,
    sigma_8_z: 0.8111,
    target_sigma_m: 0.9,
    target_nu: 1.87,
    target_c200c: 5.05,
    target_c200m: 6.8,
    target_r200c_kpc_h: 950.0,
    target_r200m_kpc_h: 1250.0,
    target_rs_kpc_h: 188.0,
    target_r_sp_kpc_h: 1342.0,
    r_sp_over_r200m: 1.074,
    r_steep_over_r200m: 1.09,
    min_dk14_slope: -4.21,
    einasto_alpha: 0.19,
    power_spectrum: Array.from({ length: n }, (_, i) => {
      const log10_k = -3.0 + (4.5 * i) / Math.max(1, n - 1);
      const k = 10 ** log10_k;
      const pk = 2e4 * (k / 0.02) / (1 + (k / 0.02) ** 2) ** 1.4;
      return {
        k_h_mpc: k,
        log10_k,
        pk_z: pk,
        log10_pk_z: Math.log10(pk),
        pk_no_wiggle_z: pk * 0.99,
        delta2_k: (k ** 3 * pk) / (2 * Math.PI * Math.PI),
      };
    }),
    hmf_curve: Array.from({ length: n }, (_, i) => {
      const log10_mass = 10.0 + (5.5 * i) / Math.max(1, n - 1);
      const dn = 1e-2 * 10 ** (-0.9 * (log10_mass - 12.0));
      return {
        log10_mass,
        r_lagrangian_mpc_h: 1.5,
        sigma_m: 1.2 - 0.15 * (log10_mass - 12.0),
        nu: 0.8 + 0.4 * (log10_mass - 12.0),
        dn_dlnm_tinker08: dn,
        dn_dlnm_despali16: dn * 0.94,
        log10_dn_dlnm_primary: Math.log10(dn),
        n_gt_m_primary: dn * 0.4,
      };
    }),
    concentration_curve: Array.from({ length: n }, (_, i) => {
      const log10_mass = 10.0 + (5.5 * i) / Math.max(1, n - 1);
      const c = 8.0 * 10 ** (-0.09 * (log10_mass - 12.0));
      return {
        log10_mass,
        nu: 1.0,
        n_eff: -2.1,
        c_diemer19: c,
        c_dutton14: c * 0.97,
        c_ishiyama21: c * 0.95,
      };
    }),
    profile_curve: Array.from({ length: n }, (_, i) => {
      const r_over_r200m = 0.02 * (4.0 / 0.02) ** (i / Math.max(1, n - 1));
      const rho = 1e6 / ((r_over_r200m / 0.15) * (1 + r_over_r200m / 0.15) ** 2);
      return {
        r_over_r200m,
        r_kpc_h: r_over_r200m * 1250,
        rho_nfw: rho,
        rho_einasto: rho * 0.98,
        rho_dk14: rho * 0.95,
        log10_rho_nfw: Math.log10(rho),
        log10_rho_einasto: Math.log10(rho * 0.98),
        log10_rho_dk14: Math.log10(rho * 0.95),
        slope_nfw: -2.1,
        slope_einasto: -2.2,
        slope_dk14: -3.5,
      };
    }),
    run_colossus_py: '# colossus script\nfrom colossus.cosmology import cosmology\n',
    bibtex: '@article{Diemer2018Colossus, year={2018}}',
    presets: [],
    elapsed_ms: 1.5,
  };
}

describe('ColossusToolkitModal helpers and registration invariants', () => {
  it('formats finite numbers with Unicode minus and guards NaN/Inf/null', () => {
    assert.equal(formatColossusNumber(-3.456, 2), '\u22123.46');
    assert.equal(formatColossusNumber(1.234, 2), '1.23');
    assert.equal(formatColossusNumber(Number.NaN), 'N/A');
    assert.equal(formatColossusNumber(Number.POSITIVE_INFINITY), 'N/A');
    assert.equal(formatColossusNumber(null), 'N/A');
    assert.equal(formatColossusNumber(undefined), 'N/A');
  });

  it('provides physically bounded Planck18 default parameters', () => {
    assert.equal(DEFAULT_COLOSSUS_PARAMS.cosmology_name, 'planck18');
    assert.ok(DEFAULT_COLOSSUS_PARAMS.omega_m > 0.2 && DEFAULT_COLOSSUS_PARAMS.omega_m < 0.4);
    assert.ok(DEFAULT_COLOSSUS_PARAMS.sigma8 > 0.7 && DEFAULT_COLOSSUS_PARAMS.sigma8 < 0.9);
    assert.equal(DEFAULT_COLOSSUS_PARAMS.hmf_model, 'tinker08');
    assert.equal(DEFAULT_COLOSSUS_PARAMS.conc_model, 'diemer19');
    assert.ok(DEFAULT_COLOSSUS_PARAMS.gamma_accretion > 0);
  });

  it('registers ColossusToolkitModal cleanly in LabsHubModal, toolkitRegistry, and main.ts', () => {
    const entry = LABS_HUB_CATALOG.find((e) => e.id === 'colossus-toolkit');
    assert.ok(entry, 'colossus-toolkit entry missing from LABS_HUB_CATALOG');
    assert.equal(entry.actionKey, 'onOpenColossusToolkit');

    const toolkitSpec = getToolkitById('colossus');
    assert.ok(toolkitSpec, 'colossus entry missing from toolkitRegistry');
    assert.equal(toolkitSpec.deepLinkLabId, 'colossus-toolkit');
    assert.equal(toolkitSpec.canonicalDeckFilename, 'run_colossus.py');

    const mainSrc = src('main.ts');
    assert.match(mainSrc, /createLazyModal\(\s*'colossusToolkit'/);
    assert.match(mainSrc, /onOpenColossusToolkit:\s*\(\)\s*=>\s*openColossusToolkit\(\)/);
    assert.match(mainSrc, /case\s+'colossus-toolkit':/);
    assert.ok(
      !mainSrc.includes('const dlToolkit'),
      'main.ts must not duplicate ?toolkit= routing',
    );
  });

  it('meets WCAG 2.2 AA, AbortController teardown, and zero-dot/zero-LaTeX invariants', () => {
    const modalSrc = src('components/ColossusToolkitModal.ts');

    assert.ok(!modalSrc.includes('\u00b7'), 'Forbidden middle dot U+00B7 in ColossusToolkitModal.ts');
    assert.ok(!modalSrc.includes('\u2022'), 'Forbidden bullet U+2022 in ColossusToolkitModal.ts');

    const fillTextCalls = Array.from(modalSrc.matchAll(/fillText\(([^)]+)\)/g), (m) => m[1]);
    assert.ok(fillTextCalls.length > 0, 'Expected canvas fillText() calls');
    for (const call of fillTextCalls) {
      assert.ok(!/\$[^$]+\$/.test(call), `Raw LaTeX found in canvas fillText(): ${call}`);
    }

    assert.match(
      modalSrc,
      /\.colossus-tk-backdrop\s*\{[\s\S]*?z-index:\s*var\(--z-modal(?:,\s*\d+)?\)/,
      '.colossus-tk-backdrop must use var(--z-modal)',
    );

    assert.match(modalSrc, /:focus-visible/);
    assert.match(modalSrc, /role="tablist"/);
    assert.match(modalSrc, /role="tab"/);
    assert.match(modalSrc, /onEscape/);
    assert.match(modalSrc, /data-slot="engine"/);
    assert.match(modalSrc, /escapeHtml\(/);
    assert.match(modalSrc, /new AbortController\(\)/);
    assert.match(modalSrc, /signal:\s*ctrl\.signal/);
    assert.match(modalSrc, /this\.abortCtrl\?\.abort\(\)/);
    assert.match(modalSrc, /url\.searchParams\.delete\('workflow'\)/);
    assert.match(modalSrc, /url\.searchParams\.set\('popout',\s*'1'\)/);
    assert.match(src('main.ts'), /case\s+'colossus-toolkit':[\s\S]*?popout:\s*params\.get\('popout'\)\s*===\s*'1'/);
  });

  it('debounces slider input, supports deep-linked presets, avoids host path leakage, and emits valid COLOSSUS deck', () => {
    const modalSrc = src('components/ColossusToolkitModal.ts');

    // Security: no raw host filesystem path leakage
    assert.ok(
      !modalSrc.includes('python_executable'),
      'ColossusToolkitModal.ts must not reference python_executable',
    );
    assert.match(modalSrc, /python_version/);

    // Performance: slider input debounced and cleared on close()
    assert.ok(SLIDER_DEBOUNCE_MS >= 100 && SLIDER_DEBOUNCE_MS <= 500);
    assert.match(modalSrc, /scheduleDebouncedRun\(/);
    assert.match(modalSrc, /clearDebounceTimer\(/);

    // UX: deep-linked preset map + pendingPresetId fallback + select sync
    for (const id of ['planck18_cluster', 'mw_halo', 'high_z_cluster', 'wmap9_group', 'bolshoi_highz']) {
      assert.ok(COLOSSUS_PRESET_MAP[id], `Missing preset '${id}' in COLOSSUS_PRESET_MAP`);
    }
    assert.equal(COLOSSUS_PRESET_MAP.mw_halo.log10_halo_mass, 12.1);
    assert.equal(COLOSSUS_PRESET_MAP.bolshoi_highz.redshift, 2.0);
    assert.match(modalSrc, /pendingPresetId/);
    assert.match(modalSrc, /applyPresetById\(/);

    // Exported deck preview validity: 2-tuple splashbackRadius with R=R200m
    const spec = getToolkitById('colossus');
    assert.ok(spec);
    const deck = generateCanonicalDeckPreview(spec, {
      objectName: 'Abell 2744',
      scale: 'Cluster',
      redshift: 0.308,
      impactB: 1.0,
    });
    assert.ok(deck.includes('mass_defs.changeMassDefinition'));
    assert.ok(deck.includes('R_sp_kpc, _ = splashback.splashbackRadius('));
    assert.ok(deck.includes('R=R200m'));
    assert.ok(!deck.includes('R_sp, M_sp, _'));
  });

  it('supports user CSV/FITS/JSON upload, honest provenance with 1-click install, and script/JSON/CSV export', () => {
    const modalSrc = src('components/ColossusToolkitModal.ts');
    assert.match(modalSrc, /TOOLKIT_UPLOAD_ACCEPT/);
    assert.match(modalSrc, /parseUploadedToolkitFile/);
    assert.match(modalSrc, /data-action="upload-file"/);
    assert.match(modalSrc, /formatEngineProvenance/);
    assert.match(modalSrc, /triggerToolkitEnvInstall/);
    assert.match(modalSrc, /\/api\/toolkits\/colossus\/upstream/);
    assert.match(modalSrc, /Analytical Preview/);
    assert.match(modalSrc, /data-action="install-env"/);
    assert.match(modalSrc, /data-action="export-json"/);
    assert.match(modalSrc, /data-action="export-csv"/);
    assert.match(modalSrc, /exportToolkitJson/);
    assert.match(modalSrc, /exportToolkitCsv/);
  });
});

describe('ColossusToolkitModal happy-dom lifecycle, upstream, upload, popout, and canvas tests', () => {
  it('supports WCAG open/Escape/focus-restore, popout mode suppression, and openPopout URL', async () => {
    await withDom(async ({ document, window }) => {
      const opener = document.createElement('button');
      opener.textContent = 'Open Colossus';
      document.body.appendChild(opener);
      opener.focus();

      const origFetch = globalThis.fetch;
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/api/toolkits/colossus/status')) {
          return new Response(
            JSON.stringify({
              native_engine: 'cgs-core::colossus_toolkit (Rust Analytical Preview)',
              native_available: true,
              python_version: '3.12.9',
              colossus_available: false,
              colossus_version: null,
              numpy_available: false,
              scipy_available: false,
              external_bridge_ready: false,
              engine_mode: 'analytical_preview',
              env_group: 'cgm',
              install_command: 'pip install colossus numpy scipy',
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response(JSON.stringify(makeColossusRunPayload()), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }) as typeof fetch;

      let openedUrl = '';
      const origOpen = window.open;
      window.open = ((u?: string | URL) => {
        openedUrl = String(u ?? '');
        return null;
      }) as typeof window.open;

      try {
        const modal = new ColossusToolkitModal();
        modal.open();
        await new Promise((r) => setTimeout(r, 20));

        assert.equal(modal.el.getAttribute('aria-hidden'), 'false');
        assert.ok(modal.el.classList.contains('open'));

        // openPopout sets popout=1 and removes workflow/step/lab
        modal.el.querySelector<HTMLButtonElement>('[data-action="popout"]')?.click();
        assert.ok(openedUrl.includes('popout=1'), `expected popout=1 in ${openedUrl}`);

        // Escape closes non-popout modal via ModalFocusTrap and restores focus
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        await new Promise((r) => setTimeout(r, 20));
        assert.equal(modal.el.getAttribute('aria-hidden'), 'true');
        assert.ok(!modal.el.classList.contains('open'));
        assert.equal(document.activeElement, opener);

        // Popout mode applies .popout, hides popout button, and suppresses Escape/backdrop close
        modal.open({ popout: true });
        await new Promise((r) => setTimeout(r, 20));
        assert.ok(modal.el.classList.contains('popout'));
        const popoutBtn = modal.el.querySelector<HTMLButtonElement>('[data-action="popout"]')!;
        assert.equal(popoutBtn.style.display, 'none');

        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        assert.ok(modal.el.classList.contains('open'), 'Escape must not close popout mode');
        modal.el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        assert.ok(modal.el.classList.contains('open'), 'Backdrop click must not close popout mode');

        modal.destroy();
      } finally {
        globalThis.fetch = origFetch;
        window.open = origOpen;
      }
    });
  });

  it('preserves exact slider preset values without step-snapping and marks manual edits custom', async () => {
    await withDom(async () => {
      const seenPayloads: Array<Record<string, unknown>> = [];
      const origFetch = globalThis.fetch;
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/api/toolkits/colossus/status')) {
          return new Response(JSON.stringify({
            native_engine: 'rust', native_available: true, python_version: null,
            colossus_available: false, colossus_version: null, numpy_available: false,
            scipy_available: false, external_bridge_ready: false,
            engine_mode: 'analytical_preview', env_group: 'cgm', install_command: 'pip install colossus',
          }), { status: 200 });
        }
        const body = init?.body ? JSON.parse(String(init.body)) : {};
        seenPayloads.push(body);
        return new Response(JSON.stringify(makeColossusRunPayload(body)), { status: 200 });
      }) as typeof fetch;

      try {
        const modal = new ColossusToolkitModal();
        modal.open();
        await new Promise((r) => setTimeout(r, 20));

        // Verify WMAP9 preset loads exact omega_m=0.2865, omega_b=0.04628, h=0.6932 without snapping
        const presetSel = modal.el.querySelector<HTMLSelectElement>('[data-ctrl="preset"]')!;
        presetSel.value = 'wmap9_group';
        presetSel.dispatchEvent(new Event('change', { bubbles: true }));
        await new Promise((r) => setTimeout(r, 20));

        const omInput = modal.el.querySelector<HTMLInputElement>('[data-ctrl="omega_m"]')!;
        const obInput = modal.el.querySelector<HTMLInputElement>('[data-ctrl="omega_b"]')!;
        const hInput = modal.el.querySelector<HTMLInputElement>('[data-ctrl="h"]')!;
        assert.equal(Number(omInput.value), 0.2865);
        assert.equal(Number(obInput.value), 0.04628);
        assert.equal(Number(hInput.value), 0.6932);
        assert.ok(modal.el.querySelector('[data-ctrl="grid_points"]'), 'grid_points slider must exist');

        // Manual cosmology edit sets cosmology_name='custom' and updates preset select
        omInput.value = '0.3012';
        omInput.dispatchEvent(new Event('change', { bubbles: true }));
        await new Promise((r) => setTimeout(r, 20));
        assert.equal(presetSel.value, 'custom');
        assert.equal(seenPayloads[seenPayloads.length - 1]?.cosmology_name, 'custom');

        modal.destroy();
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });

  it('updates KPIs, uploaded_results table, and clears stale upstreamResult on runModel(), and surfaces runModel HTTP errors', async () => {
    await withDom(async () => {
      const notifications: Array<[string, string | undefined]> = [];
      let failNextRun = false;
      const origFetch = globalThis.fetch;
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/api/toolkits/colossus/status')) {
          return new Response(JSON.stringify({
            native_engine: 'rust', native_available: true, python_version: '3.12.9',
            colossus_available: true, colossus_version: '1.4.0', numpy_available: true,
            scipy_available: true, external_bridge_ready: true,
            engine_mode: 'upstream_ready', env_group: 'cgm', install_command: 'pip install colossus',
          }), { status: 200 });
        }
        if (url.includes('/api/toolkits/colossus/upstream')) {
          return new Response(JSON.stringify({
            ok: true,
            toolkit: 'colossus',
            engine_mode: 'upstream',
            package: 'colossus',
            version: '1.4.0',
            summary: {
              growth_factor_d: 0.912,
              growth_rate_f: 0.567,
              target_nu: 2.15,
              target_c200c: 6.42,
              target_c200m: 8.15,
              target_r200m_kpc_h: 1380,
              r_sp_over_r200m: 1.123,
              min_dk14_slope: -4.65,
              concentration: 6.42,
              dn_dlnm: 1e-4,
              uploaded_evaluated: 1,
            },
            uploaded_results: [
              { log10_mass: 13.5, z: 0.2, concentration: 7.21, dn_dlnm: 2.4e-4, r_sp_over_r200m: 1.123 },
            ],
          }), { status: 200 });
        }
        if (failNextRun) {
          return new Response(JSON.stringify({ error: 'Invalid cosmology parameter' }), { status: 400 });
        }
        return new Response(JSON.stringify(makeColossusRunPayload()), { status: 200 });
      }) as typeof fetch;

      try {
        const modal = new ColossusToolkitModal({
          onNotify: (msg, sub) => notifications.push([msg, sub]),
        });
        modal.open();
        await new Promise((r) => setTimeout(r, 25));

        const upstreamBtn = modal.el.querySelector<HTMLButtonElement>('[data-action="run-upstream"]')!;
        upstreamBtn.click();
        await new Promise((r) => setTimeout(r, 25));

        const kpiText = modal.el.querySelector('[data-slot="kpis"]')?.textContent ?? '';
        assert.ok(kpiText.includes('6.42'), `KPIs must update to upstream c200c=6.42, got: ${kpiText}`);
        assert.ok(kpiText.includes('1.123'), `KPIs must update to upstream Rsp/R200m=1.123, got: ${kpiText}`);

        const upTable = modal.el.querySelector<HTMLElement>('[data-slot="upstream-uploaded"]')!;
        assert.equal(upTable.style.display, 'flex');
        assert.ok(upTable.textContent?.includes('7.210'), 'uploaded_results must render in DOM');

        // Re-running analytical preview clears upstreamResult & table
        const zSlider = modal.el.querySelector<HTMLInputElement>('[data-ctrl="redshift"]')!;
        zSlider.value = '0.5';
        zSlider.dispatchEvent(new Event('change', { bubbles: true }));
        await new Promise((r) => setTimeout(r, 25));
        assert.equal((modal as unknown as { upstreamResult: unknown }).upstreamResult, null);
        assert.equal(upTable.style.display, 'none');

        // HTTP error in runModel() triggers onNotify and shows run-status
        failNextRun = true;
        zSlider.value = '0.8';
        zSlider.dispatchEvent(new Event('change', { bubbles: true }));
        await new Promise((r) => setTimeout(r, 25));
        const runStatus = modal.el.querySelector<HTMLElement>('[data-slot="run-status"]')!;
        assert.ok(runStatus.textContent?.includes('Invalid cosmology parameter'));
        assert.ok(notifications.some(([m]) => m.includes('COLOSSUS run failed')));

        modal.destroy();
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });

  it('routes uploaded CSV overlays per active tab, inspects HDF5 via server, and wraps canvas legends cleanly', async () => {
    await withDom(async () => {
      const inspectCalls: string[] = [];
      const origFetch = globalThis.fetch;
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/api/toolkits/colossus/status')) {
          return new Response(JSON.stringify({
            native_engine: 'rust', native_available: true, python_version: null,
            colossus_available: false, colossus_version: null, numpy_available: false,
            scipy_available: false, external_bridge_ready: false,
            engine_mode: 'analytical_preview', env_group: 'cgm', install_command: 'pip install colossus',
          }), { status: 200 });
        }
        if (url.includes('/api/toolkit-upload/inspect')) {
          inspectCalls.push(url);
          return new Response(JSON.stringify({
            summary: 'HDF5 verified (2 top-level groups, 3 datasets inspected)',
            h5_datasets: [
              { path: '/halos/mass', shape: [10], dtype: 'float64' },
              { path: '/halos/c200c', shape: [10], dtype: 'float64' },
              { path: '/halos/z', shape: [10], dtype: 'float64' },
            ],
          }), { status: 200 });
        }
        return new Response(JSON.stringify(makeColossusRunPayload()), { status: 200 });
      }) as typeof fetch;

      try {
        const modal = new ColossusToolkitModal();
        modal.open();
        await new Promise((r) => setTimeout(r, 25));

        const leftCanvas = modal.el.querySelector<HTMLCanvasElement>('canvas[data-canvas="left"]')!;
        leftCanvas.getBoundingClientRect = () =>
          ({ width: 520, height: 270, top: 0, left: 0, right: 520, bottom: 270, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
        const ctx = leftCanvas.getContext('2d')! as unknown as Record<string, (...a: unknown[]) => unknown>;
        leftCanvas.getContext = (() => ctx) as unknown as typeof leftCanvas.getContext;
        const drawnTexts: Array<{ text: string; x: number; y: number }> = [];
        let arcCount = 0;
        const origFillText = ctx.fillText;
        const origArc = ctx.arc;
        ctx.fillText = ((t: unknown, x: unknown, y: unknown) => {
          drawnTexts.push({ text: String(t), x: Number(x), y: Number(y) });
          return origFillText?.(t, x, y);
        }) as (...a: unknown[]) => unknown;
        ctx.arc = ((...args: unknown[]) => {
          arcCount += 1;
          return origArc?.(...args);
        }) as (...a: unknown[]) => unknown;

        // Upload a concentration catalog (log10_mass, c200c) while on 'profiles' tab
        const concCsv = new File(['log10_mass,c200c\n12.0,8.2\n13.0,6.4\n14.0,5.1\n'], 'conc.csv', { type: 'text/csv' });
        await (modal as unknown as { handleUploadedFile(f: File): Promise<void> }).handleUploadedFile(concCsv);

        // On 'profiles' tab, User (c200c) must NOT be plotted onto the radius axis
        assert.ok(!drawnTexts.some((d) => d.text.includes('User (c200c)')), 'concentration CSV must not distort profiles axis');
        assert.equal(arcCount, 0);

        // Verify vLines R200m and Rsp labels do not collide at the exact same y coordinate
        const r200mLabel = drawnTexts.find((d) => d.text === 'R200m');
        const rspLabel = drawnTexts.find((d) => d.text === 'Rsp');
        assert.ok(r200mLabel && rspLabel);
        assert.notEqual(r200mLabel.y, rspLabel.y, 'close R200m and Rsp vLine labels must stagger vertically');

        // Switch to 'concentration' tab -> User (c200c) MUST plot as scatter points & legend must wrap within canvas width
        drawnTexts.length = 0;
        arcCount = 0;
        modal.el.querySelector<HTMLButtonElement>('[data-tab="concentration"]')?.click();
        assert.ok(drawnTexts.some((d) => d.text.includes('User (c200c)')), 'concentration tab must plot User (c200c)');
        assert.equal(arcCount, 3, 'concentration catalog rows must render as 3 scatter markers');
        const legendLabels = drawnTexts.filter((d) =>
          ['Diemer & Joyce 2019', 'Dutton & Maccio 2014', 'Ishiyama+21', 'User (c200c)'].includes(d.text),
        );
        assert.ok(new Set(legendLabels.map((l) => l.y)).size >= 2, 'long legends must wrap onto >= 2 rows');

        // Upload HDF5 -> routed through /api/toolkit-upload/inspect?toolkit=colossus
        const h5Bytes = new Uint8Array([0x89, 0x48, 0x44, 0x46, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
        const h5File = new File([h5Bytes], 'halos.hdf5', { type: 'application/octet-stream' });
        await (modal as unknown as { handleUploadedFile(f: File): Promise<void> }).handleUploadedFile(h5File);
        assert.ok(inspectCalls.some((u) => u.includes('toolkit=colossus') && u.includes('filename=halos.hdf5')));
        assert.match(modal.el.querySelector('[data-slot="upload-status"]')?.textContent ?? '', /3 datasets/);

        modal.destroy();
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });
});
