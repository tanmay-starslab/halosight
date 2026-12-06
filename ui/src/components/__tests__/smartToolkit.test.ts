import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  SMART_PRESET_IDS,
  SmartToolkitModal,
  defaultSmartRequest,
  fmtFinite,
  fmtSci,
  type SmartToolkitResult,
} from '../SmartToolkitModal';
import { LABS_HUB_CATALOG } from '../LabsHubModal';
import { getToolkitGlassIcon, hasToolkitGlassIcon, resolveToolkitGlassIconId } from '../../icons/toolkitGlassIcons';
import { generateCanonicalDeckPreview, getToolkitById, normalizeToolkitId } from '../../lib/toolkitRegistry';
import { parseToolkitFromSearch } from '../../state/workspaceRouter';
import { withDom } from '../../test/domHarness';

const src = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

describe('SmartToolkitModal configuration, registration, and UI invariants', () => {
  it('exposes all 5 JWST-era presets and a valid default request', () => {
    assert.deepEqual(SMART_PRESET_IDS, [
      'ceers_obscured_agn',
      'jwst_highz_starburst',
      'little_red_dot_z5',
      'local_ulirg_arp220',
      'z11_primordial_break',
    ]);
    const req = defaultSmartRequest();
    assert.equal(req.preset_id, 'ceers_obscured_agn');
    assert.ok(req.redshift >= 0 && req.redshift <= 15);
    assert.ok(req.n_walkers >= 8 && req.n_walkers % 2 === 0);
    assert.ok(req.n_steps >= 100 && req.n_steps <= 1200);
    assert.ok(req.initial_params.f_agn >= 0 && req.initial_params.f_agn <= 0.98);
    assert.ok(req.initial_params.inclination_deg >= 0 && req.initial_params.inclination_deg <= 90);
  });

  it('formats finite and non-finite KPI values safely', () => {
    assert.equal(fmtFinite(10.654, 2), '10.65');
    assert.equal(fmtFinite(-1.25, 2), '\u22121.25');
    assert.equal(fmtFinite(Number.NaN, 2), '--');
    assert.equal(fmtFinite(Number.POSITIVE_INFINITY, 2), '--');
    assert.equal(fmtSci(125.4, 2), '1.25e+2');
    assert.equal(fmtSci(Number.NaN, 2), '--');
  });

  it('satisfies WCAG 2.2 AA modal semantics, AbortController lifecycle, and clean typography', () => {
    const modalSrc = src('components/SmartToolkitModal.ts');
    assert.ok(!modalSrc.includes('\u00b7'), 'Must not contain middle dot U+00B7');
    assert.ok(!modalSrc.includes('\u2022'), 'Must not contain bullet U+2022');
    assert.match(modalSrc, /setAttribute\('role',\s*'dialog'\)/);
    assert.match(modalSrc, /setAttribute\('aria-modal',\s*'true'\)/);
    assert.match(modalSrc, /role="tablist"/);
    assert.match(modalSrc, /role="tab"/);
    assert.match(modalSrc, /aria-selected=/);
    assert.match(modalSrc, /:focus-visible/);
    assert.match(modalSrc, /prefers-reduced-motion/);
    assert.match(modalSrc, /\/api\/toolkits\/smart\/status/);
    assert.match(modalSrc, /\/api\/toolkits\/smart\/run/);
    assert.match(modalSrc, /new AbortController\(\)/);
    assert.match(modalSrc, /runRequestGen/);
    assert.match(modalSrc, /statusRequestGen/);
    assert.match(modalSrc, /abortPendingRequests\(\)/);
    assert.ok(!modalSrc.includes(' title="'), 'Must use data-tooltip instead of native title attribute');
    assert.match(modalSrc, /\[data-theme="light"\]\s+\.sm-tk-dialog\s*\{/);
    assert.match(modalSrc, /\[data-theme="light"\]\s+\.sm-tk-badge\s*\{/);
    assert.match(modalSrc, /\[data-theme="light"\]\s+\.sm-tk-kpi\s*\{/);
    assert.match(modalSrc, /var\(--font-sans\)/);
    assert.match(modalSrc, /var\(--font-mono\)/);
    assert.match(modalSrc, /#0369a1/);
  });

  it('is registered in toolkitRegistry, toolkitGlassIcons, LabsHubModal, CommandPalette, and main.ts', () => {
    const entry = LABS_HUB_CATALOG.find((e) => e.id === 'smart');
    assert.ok(entry, 'smart entry missing from LABS_HUB_CATALOG');
    assert.equal(entry.actionKey, 'onOpenSmartToolkit');

    const toolkitSpec = getToolkitById('smart');
    assert.ok(toolkitSpec, 'smart entry missing from toolkitRegistry');
    assert.equal(toolkitSpec.deepLinkLabId, 'smart');
    assert.equal(normalizeToolkitId('smart'), 'smart');
    assert.equal(normalizeToolkitId('smart-sed'), 'smart');
    assert.equal(normalizeToolkitId('ch-var-smart'), 'smart');
    assert.equal(parseToolkitFromSearch('?toolkit=smart'), 'smart');

    assert.equal(hasToolkitGlassIcon('smart'), true);
    assert.equal(resolveToolkitGlassIconId('smart-toolkit'), 'smart');
    const svg = getToolkitGlassIcon('smart', 30);
    assert.ok(svg.includes('<svg') && svg.includes('hstk-smart-'));

    const mainSrc = src('main.ts');
    assert.match(mainSrc, /createLazyModal\(\s*'smartToolkit'/);
    assert.match(mainSrc, /onPopOut:\s*\(\)\s*=>\s*popOutToolkit\('smart'\)/);
    assert.match(mainSrc, /onOpenSmartToolkit:/);
  });

  it('supports Wave 3F photometry upload, honest provenance, 1-click install, upstream RT run, and CSV/JSON export', () => {
    const modalSrc = src('components/SmartToolkitModal.ts');
    assert.match(modalSrc, /TOOLKIT_UPLOAD_ACCEPT/);
    assert.match(modalSrc, /parseUploadedToolkitFile/);
    assert.match(modalSrc, /type="file"/);
    assert.match(modalSrc, /uploadedPhotometry/);
    assert.match(modalSrc, /formatEngineProvenance/);
    assert.match(modalSrc, /triggerToolkitEnvInstall/);
    assert.match(modalSrc, /Analytical Preview/);
    assert.match(modalSrc, /Real Upstream/);
    assert.match(modalSrc, /\/api\/upstream-rt\/run/);
    assert.match(modalSrc, /exportToolkitCsv/);
    assert.match(modalSrc, /exportToolkitJson/);
  });

  it('generates valid Python SDK snippet referencing posteriors/p50 (not posterior/median)', () => {
    const spec = getToolkitById('smart');
    assert.ok(spec);
    const snippet = generateCanonicalDeckPreview(spec, { objectName: 'CEERS-1', scale: 'CGM', redshift: 2.4 });
    assert.ok(snippet.includes('res["posteriors"]'), 'snippet must index res["posteriors"]');
    assert.ok(snippet.includes('p["p50"]'), 'snippet must read p["p50"]');
    assert.ok(!snippet.includes('res["posterior"]'), 'snippet must not use nonexistent res["posterior"]');
  });
});

function makeMockSmartResult(presetId = 'ceers_obscured_agn'): SmartToolkitResult {
  return {
    toolkit_id: 'smart',
    engine: 'HaloSight Native Rust SMART RT-SED + Ensemble MCMC',
    preset_id: presetId,
    redshift: 2.4,
    synthetic_photometry_used: true,
    best_fit: { log10_m_star: 10.65, log10_sfr: 2.05, f_agn: 0.42, tau_v: 5.2, inclination_deg: 72.0 },
    diagnostics: {
      chi2: 9.2,
      dof: 9,
      reduced_chi2: 1.02,
      aic: 19.2,
      bic: 22.4,
      acceptance_rate: 0.42,
      n_walkers: 16,
      n_steps: 320,
      n_burn_in: 112,
      n_posterior_draws: 3328,
      luminosity_distance_mpc: 19800.0,
      log10_l_ir_lsun: 12.4,
      log10_l_agn_lsun: 12.1,
      log10_l_sb_lsun: 12.05,
      log10_ssfr_yr_inv: -8.6,
      silicate_9p7_strength: -1.1,
    },
    posteriors: [
      { name: 'log10_m_star', label: 'log10(M*/Msun)', unit: 'dex', best_fit: 10.65, p16: 10.55, p50: 10.65, p84: 10.75, mean: 10.65, std: 0.1, prior_min: 7.0, prior_max: 12.5, hist_centers: [10.5, 10.65, 10.8], hist_density: [0.4, 1.0, 0.4] },
      { name: 'log10_sfr', label: 'log10(SFR)', unit: 'dex', best_fit: 2.05, p16: 1.95, p50: 2.05, p84: 2.15, mean: 2.05, std: 0.1, prior_min: -1.5, prior_max: 4.0, hist_centers: [1.9, 2.05, 2.2], hist_density: [0.4, 1.0, 0.4] },
      { name: 'f_agn', label: 'f_AGN', unit: '', best_fit: 0.42, p16: 0.36, p50: 0.42, p84: 0.48, mean: 0.42, std: 0.06, prior_min: 0.0, prior_max: 0.98, hist_centers: [0.35, 0.42, 0.49], hist_density: [0.4, 1.0, 0.4] },
      { name: 'tau_v', label: 'tau_V', unit: '', best_fit: 5.2, p16: 4.8, p50: 5.2, p84: 5.6, mean: 5.2, std: 0.4, prior_min: 0.05, prior_max: 25.0, hist_centers: [4.7, 5.2, 5.7], hist_density: [0.4, 1.0, 0.4] },
      { name: 'inclination_deg', label: 'Inclination', unit: 'deg', best_fit: 72.0, p16: 64.0, p50: 72.0, p84: 80.0, mean: 72.0, std: 8.0, prior_min: 0.0, prior_max: 90.0, hist_centers: [62, 72, 82], hist_density: [0.4, 1.0, 0.4] },
    ],
    corner_samples: [
      { log10_m_star: 10.65, log10_sfr: 2.05, f_agn: 0.42, tau_v: 5.2, inclination_deg: 72.0, log_prob: -4.6 },
    ],
    photometry: [
      { band: 'F090W', instrument: 'JWST/NIRCam', wavelength_um: 0.902, obs_flux_ujy: 0.5, obs_err_ujy: 0.05, model_flux_ujy: 0.49, starburst_flux_ujy: 0.2, agn_flux_ujy: 0.1, cirrus_flux_ujy: 0.19, residual_sigma: 0.2, synthetic: true },
      { band: 'F770W', instrument: 'JWST/MIRI', wavelength_um: 7.639, obs_flux_ujy: 18.0, obs_err_ujy: 1.5, model_flux_ujy: 17.5, starburst_flux_ujy: 5.0, agn_flux_ujy: 10.0, cirrus_flux_ujy: 2.5, residual_sigma: 0.33, synthetic: true },
    ],
    sed_curve: [
      { wavelength_obs_um: 1.0, wavelength_rest_um: 0.29, total_ujy: 0.6, starburst_ujy: 0.2, agn_torus_ujy: 0.1, cirrus_host_ujy: 0.3 },
      { wavelength_obs_um: 10.0, wavelength_rest_um: 2.94, total_ujy: 22.0, starburst_ujy: 8.0, agn_torus_ujy: 11.0, cirrus_host_ujy: 3.0 },
    ],
    presets: [],
    run_smart_py: 'print("SMART")\n',
    bibtex: '@article{Varnava2024SMART, year={2024}}',
  };
}

describe('SmartToolkitModal DOM runtime, focus trap, uploads, and upstream execution', () => {
  it('wires ModalFocusTrap, roving tablist, ARIA tabpanels, deep-link presetId, and Escape restoration', async () => {
    await withDom(async ({ window, document }) => {
      const fetchCalls: Array<{ url: string; body?: Record<string, unknown> }> = [];
      const origFetch = globalThis.fetch;
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : undefined;
        fetchCalls.push({ url, body });
        if (url.includes('/api/toolkits/smart/status')) {
          return new Response(
            JSON.stringify({
              toolkit_id: 'smart',
              native_available: true,
              native_engine: 'Rust',
              python_bridge_available: false,
              smart_installed: false,
              emcee_installed: false,
              astropy_installed: false,
              smart_version: null,
              install_command: 'No pip package: install SMART from https://github.com/ch-var/SMART (not distributed on PyPI)',
              probe_note: 'Native ready',
            }),
            { status: 200 },
          );
        }
        if (url.includes('/api/upstream-rt/status')) {
          return new Response(JSON.stringify({ engines: [{ id: 'smart', available: false, version: null }] }), { status: 200 });
        }
        return new Response(JSON.stringify(makeMockSmartResult(String(body?.preset_id ?? 'local_ulirg_arp220'))), { status: 200 });
      }) as typeof fetch;

      try {
        const trigger = document.createElement('button');
        trigger.id = 'sm-tk-test-trigger';
        trigger.textContent = 'Open SMART';
        document.body.appendChild(trigger);
        trigger.focus();

        const modal = new SmartToolkitModal();
        modal.open({ presetId: 'local_ulirg_arp220' });
        await new Promise((r) => setTimeout(r, 20));

        assert.equal(modal.isOpen(), true);
        assert.ok(document.body.contains(modal.el), 'modal.el must be attached to document.body');
        const presetSel = modal.el.querySelector<HTMLSelectElement>('[data-input="preset"]');
        assert.equal(presetSel?.value, 'local_ulirg_arp220');

        // Verify ARIA wiring on tabs and panels
        const tabs = Array.from(modal.el.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
        assert.equal(tabs.length, 4);
        assert.equal(tabs[0].getAttribute('aria-controls'), 'sm-tk-panel-sed');
        assert.equal(tabs[0].getAttribute('tabindex'), '0');
        assert.equal(tabs[1].getAttribute('tabindex'), '-1');
        const panel = modal.el.querySelector<HTMLElement>('#sm-tk-panel-sed');
        assert.equal(panel?.getAttribute('role'), 'tabpanel');
        assert.equal(panel?.getAttribute('aria-labelledby'), 'sm-tk-tab-sed');
        assert.equal(panel?.getAttribute('tabindex'), '0');

        // ArrowRight roving tablist navigation
        tabs[0].focus();
        tabs[0].dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }) as unknown as Event);
        assert.equal(document.activeElement?.id, 'sm-tk-tab-corner');

        // Click export tab and verify <pre class="sm-tk-code"> has tabindex="0"
        tabs[3].click();
        const codeBlocks = Array.from(modal.el.querySelectorAll<HTMLElement>('.sm-tk-code'));
        assert.ok(codeBlocks.length >= 2);
        for (const pre of codeBlocks) {
          assert.equal(pre.getAttribute('tabindex'), '0');
        }

        // Tab wrapping within modal dialog (Shift+Tab on first focusable wraps to last)
        const focusables = Array.from(
          modal.el.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex="0"]'),
        ).filter((el) => el.style.display !== 'none' && !el.closest('[style*="display:none"]'));
        assert.ok(focusables.length >= 4);
        focusables[0].focus();
        document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true }) as unknown as Event);
        assert.ok(modal.el.contains(document.activeElement));

        // Escape closes modal and restores focus to trigger (after rAF)
        document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }) as unknown as Event);
        assert.equal(modal.isOpen(), false);
        await new Promise((r) => setTimeout(r, 10));
        assert.equal(document.activeElement?.id, 'sm-tk-test-trigger');

        modal.destroy();
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });

  it('guards empty numeric inputs, validates uploads/HDF5/preset sync, and handles upstream SMART payload & fallback', async () => {
    await withDom(async () => {
      const notifications: Array<{ title: string; subtitle?: string }> = [];
      const state: {
        lastRunReq: Record<string, unknown> | null;
        lastUpstreamReq: Record<string, unknown> | null;
      } = { lastRunReq: null, lastUpstreamReq: null };
      let upstreamModeToReturn: 'upstream' | 'builtin_preview' = 'upstream';
      const origFetch = globalThis.fetch;

      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : undefined;
        if (url.includes('/api/toolkits/smart/status')) {
          return new Response(
            JSON.stringify({
              toolkit_id: 'smart',
              native_available: true,
              native_engine: 'Rust',
              python_bridge_available: true,
              smart_installed: true,
              emcee_installed: true,
              astropy_installed: true,
              smart_version: '1.0.4',
              install_command: 'No pip package: install SMART from https://github.com/ch-var/SMART (not distributed on PyPI)',
              probe_note: 'SMART detected',
            }),
            { status: 200 },
          );
        }
        if (url.includes('/api/upstream-rt/status')) {
          return new Response(JSON.stringify({ engines: [{ id: 'smart', available: true, version: '1.0.4' }] }), { status: 200 });
        }
        if (url.includes('/api/upstream-rt/run')) {
          state.lastUpstreamReq = body ?? null;
          return new Response(
            JSON.stringify({
              engine: 'smart',
              engine_mode: upstreamModeToReturn,
              engine_label: upstreamModeToReturn === 'upstream' ? 'smart 1.0.4' : 'Analytical Preview (HaloSight built-in)',
              provenance_note:
                upstreamModeToReturn === 'upstream'
                  ? 'Executed local SMART (1.0.4) on validated SED/MCMC parameters.'
                  : 'No compatible SMART entrypoint; fell back to Analytical Preview.',
              elapsed_ms: 42,
              emergent_spectrum: [{ coord: 1.0, coord_unit: 'um', flux_intrinsic: 1.0, flux_emergent: 1.0 }],
              stdout_tail: 'Executed upstream SMART (1.0.4)',
            }),
            { status: 200 },
          );
        }
        state.lastRunReq = body ?? null;
        return new Response(JSON.stringify(makeMockSmartResult()), { status: 200 });
      }) as typeof fetch;

      try {
        const modal = new SmartToolkitModal({
          onNotify: (title, subtitle) => notifications.push({ title, subtitle }),
        });
        modal.open();
        await new Promise((r) => setTimeout(r, 20));

        // 1. Empty numeric input does NOT coerce to 0
        const mstarInput = modal.el.querySelector<HTMLInputElement>('[data-input="log10_m_star"]')!;
        mstarInput.value = '';
        const burnInput = modal.el.querySelector<HTMLInputElement>('[data-input="burn_in_frac"]')!;
        burnInput.value = '0.4';
        modal.el.querySelector<HTMLButtonElement>('[data-action="run"]')!.click();
        await new Promise((r) => setTimeout(r, 20));
        assert.equal((state.lastRunReq?.initial_params as Record<string, number>)?.log10_m_star, 10.65);
        assert.equal(state.lastRunReq?.burn_in_frac, 0.4);

        // 2. Upload with only 3 bands is rejected with warning (no silent mock run)
        const prevRunReq = state.lastRunReq;
        const smallCsv = new File(
          ['band,flux_ujy,err_ujy\nF090W,0.5,0.05\nF150W,1.2,0.1\nF444W,8.0,0.8\n'],
          'small.csv',
          { type: 'text/csv' },
        );
        await (modal as unknown as { handleUploadedPhotometry(f: File): Promise<void> }).handleUploadedPhotometry(smallCsv);
        assert.ok(modal.el.querySelector('.sm-tk-error')?.textContent?.includes('at least 6'));
        assert.equal(state.lastRunReq, prevRunReq);

        // 3. HDF5 upload is explicitly rejected with error (no silent mock run)
        const h5Bytes = new Uint8Array([0x89, 0x48, 0x44, 0x46, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
        const h5File = new File([h5Bytes], 'phot.h5', { type: 'application/octet-stream' });
        await (modal as unknown as { handleUploadedPhotometry(f: File): Promise<void> }).handleUploadedPhotometry(h5File);
        assert.ok(modal.el.querySelector('.sm-tk-error')?.textContent?.includes('HDF5'));

        // 4. Valid 6-band CSV upload succeeds and preset switch clears uploaded state
        const validCsv = new File(
          [
            'band,flux_ujy,err_ujy\nF090W,0.5,0.05\nF150W,1.2,0.1\nF277W,3.4,0.3\nF444W,7.8,0.7\nF770W,18.5,1.8\nF1500W,62.0,6.0\n',
          ],
          'valid6.csv',
          { type: 'text/csv' },
        );
        await (modal as unknown as { handleUploadedPhotometry(f: File): Promise<void> }).handleUploadedPhotometry(validCsv);
        assert.equal((state.lastRunReq?.photometry as unknown[])?.length, 6);

        const presetSel = modal.el.querySelector<HTMLSelectElement>('[data-input="preset"]')!;
        presetSel.value = 'little_red_dot_z5';
        presetSel.dispatchEvent(new Event('change', { bubbles: true }));
        await new Promise((r) => setTimeout(r, 20));
        assert.equal(modal.el.querySelector('[data-slot="upload-status"]')?.textContent, 'No user photometry loaded');

        // 5. runUpstreamSmart sends prefer_upstream + smart_params and renders upstream result card
        modal.el.querySelector<HTMLButtonElement>('[data-action="run-upstream"]')!.click();
        await new Promise((r) => setTimeout(r, 20));
        assert.equal(state.lastUpstreamReq?.prefer_upstream, true);
        assert.ok(state.lastUpstreamReq?.smart_params, 'runUpstreamSmart must forward smart_params');
        assert.ok(
          modal.el.querySelector('[data-slot="upstream-result-card"]')?.textContent?.includes('Real Upstream Result'),
          'upstream result card must render in modal',
        );

        // 6. Upstream fallback surfaces error and notification honestly
        upstreamModeToReturn = 'builtin_preview';
        modal.el.querySelector<HTMLButtonElement>('[data-action="run-upstream"]')!.click();
        await new Promise((r) => setTimeout(r, 20));
        assert.ok(modal.el.querySelector('.sm-tk-error')?.textContent?.includes('Upstream SMART fallback'));
        assert.ok(notifications.some((n) => n.title === 'Upstream SMART unavailable'));

        modal.destroy();
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });
});
