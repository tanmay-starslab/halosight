import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  RASCAS_PRESET_IDS,
  RascasToolkitModal,
  defaultRascasRequest,
  fmtFinite,
  fmtSci,
  type RascasBridgeStatus,
  type RascasToolkitResult,
} from '../RascasToolkitModal';
import { withDom } from '../../test/domHarness';
import { LABS_HUB_CATALOG } from '../LabsHubModal';
import { getToolkitGlassIcon, hasToolkitGlassIcon, resolveToolkitGlassIconId } from '../../icons/toolkitGlassIcons';
import { getToolkitById, normalizeToolkitId } from '../../lib/toolkitRegistry';
import { parseToolkitFromSearch } from '../../state/workspaceRouter';

const src = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

describe('RascasToolkitModal configuration, registration, and UI invariants', () => {
  it('exposes all 5 MUSE/KCWI CGM presets and a valid default request', () => {
    assert.deepEqual(RASCAS_PRESET_IDS, [
      'muse_lya_outflow_z3',
      'kcwi_lya_inflow_z23',
      'muse_mgii_halo_z10',
      'kcwi_civ_nebula_z26',
      'muse_mxdf_static_z42',
    ]);
    const req = defaultRascasRequest();
    assert.equal(req.preset_id, 'muse_lya_outflow_z3');
    assert.equal(req.line, 'lya');
    assert.equal(req.instrument, 'muse_wide');
    assert.ok(req.redshift >= 0.05 && req.redshift <= 10);
    assert.ok(req.log_nhi_cm2 >= 16 && req.log_nhi_cm2 <= 22);
    assert.ok(req.n_spatial >= 12 && req.n_spatial <= 40);
    assert.ok(req.n_vel >= 24 && req.n_vel <= 128);
  });

  it('formats finite and non-finite KPI values safely', () => {
    assert.equal(fmtFinite(0.426, 2), '0.43');
    assert.equal(fmtFinite(-115.2, 1), '\u2212115.2');
    assert.equal(fmtFinite(Number.NaN, 2), '--');
    assert.equal(fmtFinite(Number.POSITIVE_INFINITY, 2), '--');
    assert.equal(fmtSci(3.5e42, 2), '3.50e+42');
    assert.equal(fmtSci(Number.NaN, 1), '--');
  });

  it('satisfies WCAG 2.2 AA modal semantics, AbortController lifecycle, and clean typography', () => {
    const modalSrc = src('components/RascasToolkitModal.ts');
    assert.ok(!modalSrc.includes('\u00b7'), 'Must not contain middle dot U+00B7');
    assert.ok(!modalSrc.includes('\u2022'), 'Must not contain bullet U+2022');
    assert.match(modalSrc, /role="dialog"/);
    assert.match(modalSrc, /aria-modal="true"/);
    assert.match(modalSrc, /role="tablist"/);
    assert.match(modalSrc, /role="tab"/);
    assert.match(modalSrc, /aria-selected=/);
    assert.match(modalSrc, /:focus-visible/);
    assert.match(modalSrc, /prefers-reduced-motion/);
    assert.match(modalSrc, /\/api\/toolkits\/rascas\/status/);
    assert.match(modalSrc, /\/api\/toolkits\/rascas\/run/);
    assert.match(modalSrc, /new AbortController\(\)/);
    assert.match(modalSrc, /runRequestGen/);
    assert.match(modalSrc, /statusRequestGen/);
    assert.match(modalSrc, /abortPendingRequests\(\)/);
    assert.ok(!modalSrc.includes(' title="'), 'Must use data-tooltip instead of native title attribute');
    assert.match(modalSrc, /\[data-theme="light"\]\s+\.rascas-tk-dialog\s*\{/);
    assert.match(modalSrc, /\[data-theme="light"\]\s+\.rascas-tk-badge\s*\{/);
    assert.match(modalSrc, /\[data-theme="light"\]\s+\.rascas-tk-kpi\s*\{/);
  });

  it('is registered in toolkitRegistry, toolkitGlassIcons, LabsHubModal, CommandPalette, and main.ts', () => {
    const entry = LABS_HUB_CATALOG.find((e) => e.id === 'rascas');
    assert.ok(entry, 'rascas must be in LABS_HUB_CATALOG');
    assert.equal(entry.actionKey, 'onOpenRascasToolkit');
    assert.equal(entry.category, 'cgm-spectroscopy');

    assert.equal(normalizeToolkitId('rascas'), 'rascas');
    assert.equal(normalizeToolkitId('rascas-toolkit'), 'rascas');
    assert.equal(normalizeToolkitId('rascas-colt'), 'rascas');
    assert.equal(normalizeToolkitId('colt'), 'rascas');
    assert.ok(getToolkitById('rascas'));
    assert.equal(parseToolkitFromSearch('?toolkit=rascas'), 'rascas');

    assert.equal(hasToolkitGlassIcon('rascas'), true);
    assert.equal(resolveToolkitGlassIconId('rascas-colt'), 'rascas');
    const svg = getToolkitGlassIcon('rascas', 28);
    assert.match(svg, /hstk-rascas-i\d+-bg/);

    const paletteSrc = src('components/CommandPalette.ts');
    assert.match(paletteSrc, /onOpenRascasToolkit/);
    const mainSrc = src('main.ts');
    assert.match(mainSrc, /RascasToolkitModal/);
    assert.match(mainSrc, /onOpenRascasToolkit:/);
    assert.match(mainSrc, /openRascasToolkit\(\{\s*presetId:\s*presetId\s*\?\?\s*null\s*\}\)/);

    const modalSrc = src('components/RascasToolkitModal.ts');
    assert.match(modalSrc, /font-family:\s*var\(--font-mono\);/);
    assert.doesNotMatch(modalSrc, /font-family:\s*ui-monospace/);
    assert.match(modalSrc, /\.rascas-tk-btn-primary\s*\{\s*background:\s*#0369a1;/);
    assert.match(modalSrc, /open\(opts\?:\s*\{\s*popout\?:\s*boolean;\s*presetId\?:\s*string\s*\|\s*null\s*\}\)/);
    assert.match(modalSrc, /r_arcsec,r_kpc,sb_1e18,sb_err_1e18,moment1_kms,moment2_kms/);
    assert.match(modalSrc, /createRealDataBridgeBar/);
    assert.match(modalSrc, /resolveHonestEngineProvenance/);
    assert.match(modalSrc, /augmentScriptWithUpload/);
    assert.match(modalSrc, /Analytical Preview/);
  });

  it('mounts in happy-dom: WCAG focus trap/roving tabs, empty numeric input guard, provenance badge, upload/clear, and canvases', async () => {
    await withDom(async ({ document }) => {
      const triggerBtn = document.createElement('button');
      triggerBtn.textContent = 'Open RASCAS';
      document.body.appendChild(triggerBtn);
      triggerBtn.focus();

      const runRequests: Array<Record<string, unknown>> = [];
      let statusPayload: RascasBridgeStatus = {
        toolkit_id: 'rascas',
        native_available: true,
        native_engine: 'rust_native_rascas_colt_mcrt',
        rascas_binary_available: false,
        colt_binary_available: false,
        python_bridge_available: false,
        astropy_version: '6.1.0',
        mpdaf_version: null,
        install_command: 'git clone https://github.com/rascas-team/rascas && pip install mpdaf astropy',
        probe_note: 'Native Rust Analytical Preview ready (astropy available).',
      };

      const makeResult = (engineUsed = 'rust_native_rascas_colt_mcrt'): RascasToolkitResult => ({
        toolkit_id: 'rascas',
        engine_used: engineUsed,
        preset_id: 'muse_lya_outflow_z3',
        line: 'lya',
        line_label: 'H I Ly-alpha 1216',
        instrument: 'muse_wide',
        instrument_label: 'VLT/MUSE WFM-AO',
        redshift: 3.15,
        cube_summary: {
          nx: 4,
          ny: 4,
          nv: 4,
          spaxel_arcsec: 2.5,
          fov_arcsec: 10,
          dv_kms: 100,
          psf_fwhm_arcsec: 0.65,
          lsf_fwhm_kms: 115,
          lambda_rest_a: 1215.67,
          lambda_obs_a: 5045.03,
          in_instrument_band: true,
          instrument_band_a: [4650, 9300],
          kpc_per_arcsec: 7.7,
          luminosity_distance_mpc: 27400,
          sb_dimming_factor: 296.6,
        },
        diagnostics: {
          f_esc: 0.45,
          tau_0: 1e6,
          voigt_a: 4e-4,
          doppler_b_kms: 47,
          mean_n_scatterings: 1200,
          blue_peak_v_kms: -180,
          red_peak_v_kms: 240,
          peak_separation_kms: 420,
          blue_red_flux_ratio: 0.35,
          red_asymmetry_af: 0.48,
          spectral_skewness: 0.5,
          fwhm_kms: 210,
          total_observed_flux_1e18: 38.5,
          peak_sb_1e18: 4.2,
          half_light_radius_kpc: 16.5,
          half_light_radius_arcsec: 2.1,
          doublet_flux_ratio: null,
          kinematic_regime: 'outflow_red_dominated',
        },
        x_arcsec: [-3.75, -1.25, 1.25, 3.75],
        y_arcsec: [-3.75, -1.25, 1.25, 3.75],
        narrowband_sb_map: [
          [0.01, 0.2, 0.2, 0.01],
          [0.2, 4.2, 3.8, 0.2],
          [0.2, 3.9, 4.0, 0.2],
          [0.01, 0.2, 0.2, 0.01],
        ],
        moment1_vel_map: [
          [0, -40, 40, 0],
          [-60, -20, 30, 70],
          [-50, -10, 20, 60],
          [0, -30, 30, 0],
        ],
        moment2_disp_map: [
          [0, 120, 125, 0],
          [110, 180, 175, 115],
          [115, 170, 185, 120],
          [0, 120, 125, 0],
        ],
        radial_sb_profile: [
          { r_arcsec: 1.0, r_kpc: 7.7, sb_1e18: 3.8, sb_err_1e18: 0.3, moment1_kms: 15, moment2_kms: 170 },
          { r_arcsec: 3.0, r_kpc: 23.1, sb_1e18: 1.2, sb_err_1e18: 0.15, moment1_kms: 45, moment2_kms: 140 },
        ],
        integrated_spectrum: [
          { velocity_kms: -400, wavelength_obs_a: 5038, flux_1e18: 0.2, intrinsic_flux_1e18: 0.15, flux_err_1e18: 0.02 },
          { velocity_kms: -150, wavelength_obs_a: 5042, flux_1e18: 1.1, intrinsic_flux_1e18: 1.3, flux_err_1e18: 0.04 },
          { velocity_kms: 0, wavelength_obs_a: 5045, flux_1e18: 0.5, intrinsic_flux_1e18: 0.3, flux_err_1e18: 0.03 },
          { velocity_kms: 220, wavelength_obs_a: 5049, flux_1e18: 3.4, intrinsic_flux_1e18: 3.8, flux_err_1e18: 0.06 },
        ],
        rascas_params_cfg: '[RASCAS]\n  nbundle = 4000\n[mock]\n  redshift = 3.1500\n',
        run_rascas_colt_py: '#!/usr/bin/env python3\nprint("rascas")\n',
        bibtex: '@article{MichelDansac2020RASCAS}',
      });

      const origFetch = globalThis.fetch;
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/api/toolkits/rascas/status')) {
          return new Response(JSON.stringify(statusPayload), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url.includes('/api/toolkits/rascas/run')) {
          const parsed = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
          runRequests.push(parsed);
          return new Response(JSON.stringify(makeResult()), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url.includes('/api/envs')) {
          return new Response(JSON.stringify({ uv_available: true, groups: [] }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response(JSON.stringify({}), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }) as typeof fetch;

      try {
        const modal = new RascasToolkitModal();
        await modal.open();
        await new Promise((r) => setTimeout(r, 20));

        // 1. aria-hidden="false" on backdrop, dialog focus trap, and WCAG tablist/tabpanel attributes
        assert.equal(modal.el.getAttribute('aria-hidden'), 'false');
        const tabs = Array.from(modal.el.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
        assert.equal(tabs.length, 5);
        assert.equal(tabs[0].getAttribute('tabindex'), '0');
        assert.equal(tabs[1].getAttribute('tabindex'), '-1');
        assert.equal(tabs[0].getAttribute('aria-controls'), 'rascas-panel-maps');
        assert.equal(tabs[4].id, 'rascas-tab-lab');
        assert.equal(tabs[4].getAttribute('aria-controls'), 'rascas-panel-lab');

        const panels = Array.from(modal.el.querySelectorAll<HTMLElement>('[role="tabpanel"]'));
        assert.equal(panels.length, 5);
        assert.equal(panels[0].getAttribute('aria-labelledby'), 'rascas-tab-maps');
        const codePres = Array.from(modal.el.querySelectorAll<HTMLElement>('.rascas-tk-code'));
        assert.equal(codePres.length, 2);
        assert.equal(codePres[0].getAttribute('tabindex'), '0');

        // 2. Provenance badge must NOT say "detected for export" when only astropy is installed
        const badge = modal.el.querySelector<HTMLElement>('[data-role="bridge-badge"]');
        assert.ok(badge);
        assert.equal(badge.textContent, 'Analytical Preview');

        // 3. Clearing a numeric input must NOT send redshift=0 to /run
        const countBefore = runRequests.length;
        const zInput = modal.el.querySelector<HTMLInputElement>('[data-field="redshift"]');
        assert.ok(zInput);
        zInput.value = '';
        zInput.dispatchEvent(new Event('change'));
        await new Promise((r) => setTimeout(r, 10));
        assert.equal(runRequests.length, countBefore, 'empty numeric input must not fire /run');
        assert.equal(zInput.value, '3.15', 'empty input must restore previous valid value');

        // 4. All 5 newly exposed sidebar controls exist
        for (const field of ['temperature_k', 'inclination_deg', 'fov_arcsec', 'v_half_window_kms', 'n_photons']) {
          assert.ok(modal.el.querySelector(`[data-field="${field}"]`), `missing sidebar control for ${field}`);
        }

        // 5. Tab switching updates roving tabindex and draws spectrum & radial canvases without error
        tabs[1].click();
        assert.equal(tabs[0].getAttribute('tabindex'), '-1');
        assert.equal(tabs[1].getAttribute('tabindex'), '0');
        tabs[2].click();
        assert.equal(tabs[2].getAttribute('tabindex'), '0');
        tabs[3].click();
        assert.equal(tabs[3].getAttribute('tabindex'), '0');

        // 6. Close restores focus cleanly to trigger button via ModalFocusTrap rAF
        modal.close();
        assert.equal(modal.el.getAttribute('aria-hidden'), 'true');
        await new Promise((r) => setTimeout(r, 25));
        assert.equal(document.activeElement, triggerBtn);

        // 7. Reopening while on Your data tab keeps focus on a visible dialog control (not hidden #rascas-preset)
        await modal.open();
        await new Promise((r) => setTimeout(r, 20));
        tabs[4].click();
        await new Promise((r) => setTimeout(r, 10));
        modal.close({ silent: true });
        await modal.open();
        await new Promise((r) => setTimeout(r, 20));
        assert.equal(document.activeElement, modal.el.querySelector('#rascas-tab-lab'));

        modal.destroy();
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });
});
