import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  RBCODES_PRESETS,
  RBCODES_PRESET_IDS,
  RbcodesToolkitModal,
  buildRbcodesCsv,
  defaultRbcodesRequest,
  fmtAxisFlux,
  fmtFinite,
  fmtSigned,
} from '../RbcodesToolkitModal';
import { withDom } from '../../test/domHarness';
import { LABS_HUB_CATALOG } from '../LabsHubModal';
import { getToolkitById, normalizeToolkitId } from '../../lib/toolkitRegistry';
import { parseToolkitFromSearch } from '../../state/workspaceRouter';
import { getToolkitGlassIcon, hasToolkitGlassIcon } from '../../icons/toolkitGlassIcons';

const src = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

describe('RbcodesToolkitModal configuration, registration, and UI invariants', () => {
  it('exposes all 5 CGM/IGM presets covering COS, HIRES, UVES, MUSE, and JWST', () => {
    assert.deepEqual(RBCODES_PRESET_IDS, [
      'cos_ovi_cgm',
      'hires_mgii_outflow',
      'uves_civ_highz',
      'muse_mgii_downbarrel',
      'jwst_hi_lya_highz',
    ]);
    const instruments = new Set(RBCODES_PRESETS.map((p) => p.request.instrument));
    assert.deepEqual(instruments, new Set(['cos', 'hires', 'uves', 'muse', 'jwst']));

    const req = defaultRbcodesRequest();
    assert.equal(req.preset_id, 'cos_ovi_cgm');
    assert.equal(req.continuum_basis, 'legendre');
    assert.ok(req.v_min_kms < req.v_max_kms);
    assert.ok(req.poly_order >= 0 && req.poly_order <= 6);
  });

  it('formats finite values, signed velocities, and CSV exports cleanly', () => {
    assert.equal(fmtFinite(14.362, 2), '14.36');
    assert.equal(fmtFinite(-12.4, 1), '\u221212.4');
    assert.equal(fmtFinite(Number.NaN, 2), '--');
    assert.equal(fmtSigned(42.1, 1), '+42.1');
    assert.equal(fmtSigned(-18.2, 1), '\u221218.2');
    assert.equal(fmtSigned(0, 1), '0.0');

    const csv = buildRbcodesCsv({
      preset_id: 'cos_ovi_cgm',
      engine_used: 'native_rust_rbcodes',
      instrument: {
        id: 'cos',
        name: 'HST/COS',
        resolving_power: 18000,
        fwhm_kms: 16.65,
        pixel_kms: 2.5,
        default_snr: 16,
        wavelength_coverage: '1150-1775 A',
      },
      available_instruments: [],
      transition_name: 'O VI 1031.93',
      rest_wavelength_a: 1031.9261,
      f_osc: 0.13254,
      gamma_s_inv: 4.149e8,
      z_abs: 0.226,
      continuum: {
        basis: 'legendre',
        poly_order: 3,
        poly_coeffs: [1.0],
        sigma_clip_low: 2.0,
        sigma_clip_high: 3.0,
        clip_iterations_used: 2,
        n_continuum_pixels: 10,
        n_clipped_pixels: 0,
        continuum_rms: 0.04,
        continuum_chi2_red: 1.0,
      },
      measurements: {
        v_min_kms: -150,
        v_max_kms: 150,
        n_window_pixels: 2,
        ew_rest_a: 0.18,
        ew_rest_err_a: 0.01,
        ew_rest_ma: 180,
        ew_rest_err_ma: 10,
        ew_rest_3sigma_ma: 30,
        ew_snr: 18,
        col_density_aodm_cm2: 2e14,
        col_density_aodm_err_cm2: 1e13,
        log_n_aodm: 14.3,
        log_n_aodm_err: 0.03,
        log_n_3sigma: 13.4,
        max_tau_a: 1.2,
        saturated_pixel_count: 0,
        is_saturated: false,
        v_centroid_kms: -5.0,
        v_centroid_err_kms: 1.2,
        v_05_kms: -75,
        v_50_kms: -4,
        v_95_kms: 68,
        v_90_kms: 143,
        v_dispersion_kms: 38,
        v_asymmetry: 0.01,
        measured_snr: 18,
      },
      wavelength_obs_a: [1265.1, 1265.2],
      velocity_kms: [-10, 10],
      raw_flux: [1.0, 0.5],
      raw_error: [0.05, 0.05],
      continuum_flux: [1.0, 1.0],
      normalized_flux: [1.0, 0.5],
      normalized_error: [0.05, 0.05],
      continuum_mask: [true, false],
      tau_a_profile: [0.0, 0.693],
      n_a_profile: [0.0, 1.9e12],
      run_rbcodes_py: '',
      bibtex: '',
    });
    assert.ok(csv.startsWith('wavelength_obs_a,velocity_kms,'));
    assert.equal(csv.trim().split('\n').length, 3);
  });

  it('satisfies WCAG 2.2 AA modal semantics, AbortController lifecycle, and UI invariants', () => {
    const modalSrc = src('components/RbcodesToolkitModal.ts');
    assert.ok(!modalSrc.includes('\u00b7'), 'Must not contain middle dot U+00B7');
    assert.ok(!modalSrc.includes('\u2022'), 'Must not contain bullet U+2022');
    assert.ok(!modalSrc.includes('title="'), 'Must use data-tooltip instead of native title attribute');
    assert.match(modalSrc, /role="dialog"/);
    assert.match(modalSrc, /aria-modal="true"/);
    assert.match(modalSrc, /role="tablist"/);
    assert.match(modalSrc, /role="tab"/);
    assert.match(modalSrc, /aria-selected=/);
    assert.match(modalSrc, /:focus-visible/);
    assert.match(modalSrc, /prefers-reduced-motion/);
    assert.match(modalSrc, /\[data-theme="light"\]/);
    assert.match(modalSrc, /\/api\/toolkits\/rbcodes\/status/);
    assert.match(modalSrc, /\/api\/toolkits\/rbcodes\/run/);
    assert.match(modalSrc, /new AbortController\(\)/);
    assert.match(modalSrc, /abortPendingRequests\(\)/);
  });

  it('is registered in toolkitGlassIcons, toolkitRegistry, LabsHubCatalog, CommandPalette, deepLinks, and main.ts', () => {
    assert.equal(hasToolkitGlassIcon('rbcodes'), true);
    const svg = getToolkitGlassIcon('rbcodes', 28);
    assert.ok(svg.includes('<svg') && svg.includes('hstk-rbcodes-'));

    const entry = LABS_HUB_CATALOG.find((e) => e.id === 'rbcodes');
    assert.ok(entry, 'rbcodes entry missing from LABS_HUB_CATALOG');
    assert.equal(entry.actionKey, 'onOpenRbcodesToolkit');

    const toolkitSpec = getToolkitById('rbcodes');
    assert.ok(toolkitSpec, 'rbcodes entry missing from toolkitRegistry');
    assert.equal(toolkitSpec.deepLinkLabId, 'rbcodes');
    assert.equal(normalizeToolkitId('rbcodes'), 'rbcodes');
    assert.equal(normalizeToolkitId('rb_spec'), 'rbcodes');
    assert.equal(parseToolkitFromSearch('?toolkit=rbcodes'), 'rbcodes');

    const mainSrc = src('main.ts');
    assert.match(mainSrc, /createLazyModal\(\s*'rbcodesToolkit'/);
    assert.match(mainSrc, /onPopOut:\s*\(\)\s*=>\s*popOutToolkit\('rbcodes'\)/);
    assert.match(mainSrc, /onOpenRbcodesToolkit:/);
  });

  it('formats CGS scientific flux ticks cleanly with fmtAxisFlux', () => {
    assert.equal(fmtAxisFlux(1.25e-15), '1.25e-15');
    assert.equal(fmtAxisFlux(-2.5e-16), '\u22122.50e-16');
    assert.equal(fmtAxisFlux(1.23), '1.23');
    assert.equal(fmtAxisFlux(Number.NaN), '--');
  });

  it('mounts in happy-dom, updates engine_used badge, toggles prefer_python_bridge, syncs clamped order & tab tabindex, and hides popout button in popout mode', async () => {
    await withDom(async ({ document }) => {
      const fetchCalls: Array<{ url: string; body?: Record<string, unknown> }> = [];
      let nextEngineUsed = 'native_rust_rbcodes';

      const makeResult = (engineUsed: string) => ({
        preset_id: 'cos_ovi_cgm',
        engine_used: engineUsed,
        instrument: {
          id: 'cos',
          name: 'HST/COS',
          resolving_power: 18000,
          fwhm_kms: 16.65,
          pixel_kms: 2.5,
          default_snr: 16,
          wavelength_coverage: '1150-1775 A',
        },
        available_instruments: [],
        transition_name: 'O VI 1031.93',
        rest_wavelength_a: 1031.9261,
        f_osc: 0.13254,
        gamma_s_inv: 4.149e8,
        z_abs: 0.226,
        continuum: {
          basis: 'legendre',
          poly_order: 3,
          poly_coeffs: [1e-15],
          sigma_clip_low: 2.0,
          sigma_clip_high: 3.0,
          clip_iterations_used: 2,
          n_continuum_pixels: 10,
          n_clipped_pixels: 0,
          continuum_rms: 0.04,
          continuum_chi2_red: 1.0,
        },
        measurements: {
          v_min_kms: -150,
          v_max_kms: 150,
          n_window_pixels: 5,
          ew_rest_a: 0.18,
          ew_rest_err_a: 0.01,
          ew_rest_ma: 180,
          ew_rest_err_ma: 10,
          ew_rest_3sigma_ma: 30,
          ew_snr: 18,
          col_density_aodm_cm2: 2e14,
          col_density_aodm_err_cm2: 1e13,
          log_n_aodm: 14.3,
          log_n_aodm_err: 0.03,
          log_n_3sigma: 13.4,
          max_tau_a: 1.2,
          saturated_pixel_count: 0,
          is_saturated: false,
          v_centroid_kms: -5.0,
          v_centroid_err_kms: 1.2,
          v_05_kms: -75,
          v_50_kms: -4,
          v_95_kms: 68,
          v_90_kms: 143,
          v_dispersion_kms: 38,
          v_asymmetry: 0.01,
          measured_snr: 18,
        },
        wavelength_obs_a: [1264.5, 1264.8, 1265.1, 1265.4, 1265.7],
        velocity_kms: [-100, -50, 0, 50, 100],
        raw_flux: [1.0e-15, 0.8e-15, 0.4e-15, 0.8e-15, 1.0e-15],
        raw_error: [5e-17, 5e-17, 5e-17, 5e-17, 5e-17],
        continuum_flux: [1.0e-15, 1.0e-15, 1.0e-15, 1.0e-15, 1.0e-15],
        normalized_flux: [1.0, 0.8, 0.4, 0.8, 1.0],
        normalized_error: [0.05, 0.05, 0.05, 0.05, 0.05],
        continuum_mask: [true, false, false, false, true],
        tau_a_profile: [0.0, 0.223, 0.916, 0.223, 0.0],
        n_a_profile: [0.0, 6e11, 2.5e12, 6e11, 0.0],
        run_rbcodes_py: 'from rbcodes.GUIs.rb_spec import rb_spec\n',
        bibtex: '@misc{Bordoloi2022rbcodes}',
      });

      const origFetch = globalThis.fetch;
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined;
        fetchCalls.push({ url, body });
        if (url.includes('/api/toolkits/rbcodes/status')) {
          return new Response(
            JSON.stringify({
              toolkit: 'rbcodes',
              native_available: true,
              native_engine_label: 'Analytical Preview (Rust)',
              python_bridge_available: true,
              rbcodes_installed: true,
              rbcodes_version: '3.1.0',
              linetools_installed: false,
              astropy_installed: true,
              scipy_installed: true,
              install_command: 'pip install git+https://github.com/rongmon/rbcodes.git',
              notes: 'Python rbcodes 3.1.0 detected.',
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response(JSON.stringify(makeResult(nextEngineUsed)), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }) as typeof fetch;

      try {
        const modal = new RbcodesToolkitModal();
        modal.open({ popout: true });
        await new Promise((r) => setTimeout(r, 20));

        // 1. Popout button must be hidden when opened in popout mode
        const popoutBtn = document.querySelector<HTMLButtonElement>('#rbc-popout-btn');
        assert.ok(popoutBtn?.classList.contains('hidden'), 'popout button should be hidden when isPopout=true');

        // 2. Even when status reports python_bridge_available=true, initial run used native_rust_rbcodes
        //    so badge must honestly show Analytical Preview
        const badge = document.querySelector<HTMLElement>('#rbc-bridge-badge');
        assert.match(badge?.textContent ?? '', /Analytical Preview/);
        assert.ok(!badge?.classList.contains('bridge-ready'));

        // 3. Toggling #rbc-prefer-python sends prefer_python_bridge: true and updates badge on upstream result
        nextEngineUsed = 'python_rbcodes_bridge';
        const pyToggle = document.querySelector<HTMLInputElement>('#rbc-prefer-python');
        assert.ok(pyToggle, 'prefer_python_bridge toggle must exist');
        pyToggle.checked = true;
        pyToggle.dispatchEvent(new Event('change'));
        await new Promise((r) => setTimeout(r, 20));
        const lastRun = [...fetchCalls].reverse().find((c) => c.url.includes('/api/toolkits/rbcodes/run'));
        assert.equal(lastRun?.body?.prefer_python_bridge, true);
        assert.match(badge?.textContent ?? '', /Real Upstream/);
        assert.ok(badge?.classList.contains('bridge-ready'));

        // 4. Clamped #rbc-order syncs back to DOM input on run button click
        const orderInput = document.querySelector<HTMLInputElement>('#rbc-order');
        assert.ok(orderInput);
        orderInput.value = '15';
        document.querySelector<HTMLButtonElement>('#rbc-run-btn')?.click();
        await new Promise((r) => setTimeout(r, 20));
        assert.equal(orderInput.value, '6', 'out-of-range poly_order must clamp and sync back to #rbc-order');

        // 5. Clicking a tab updates both aria-selected and tabindex
        const tabSpec = document.querySelector<HTMLButtonElement>('#rbc-tab-spectrum');
        const tabAodm = document.querySelector<HTMLButtonElement>('#rbc-tab-aodm');
        assert.equal(tabSpec?.getAttribute('tabindex'), '0');
        assert.equal(tabAodm?.getAttribute('tabindex'), '-1');
        tabAodm?.click();
        assert.equal(tabAodm?.getAttribute('aria-selected'), 'true');
        assert.equal(tabAodm?.getAttribute('tabindex'), '0');
        assert.equal(tabSpec?.getAttribute('aria-selected'), 'false');
        assert.equal(tabSpec?.getAttribute('tabindex'), '-1');

        modal.destroy();
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });

  it('supports Wave 3F user spectrum upload, honest provenance, 1-click cgm env install, upstream run, and CSV/JSON export', () => {
    const modalSrc = src('components/RbcodesToolkitModal.ts');
    assert.match(modalSrc, /TOOLKIT_UPLOAD_ACCEPT/);
    assert.match(modalSrc, /parseUploadedToolkitFile/);
    assert.match(modalSrc, /type="file"/);
    assert.match(modalSrc, /custom_spectrum/);
    assert.match(modalSrc, /formatEngineProvenance/);
    assert.match(modalSrc, /triggerToolkitEnvInstall/);
    assert.match(modalSrc, /Analytical Preview/);
    assert.match(modalSrc, /Real Upstream/);
    assert.match(modalSrc, /\/api\/upstream-spec\/run-step/);
    assert.match(modalSrc, /exportToolkitJson/);
    assert.match(modalSrc, /#rbc-csv-btn/);
  });
});
