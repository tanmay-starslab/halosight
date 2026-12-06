import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  RBCODES_PRESETS,
  RBCODES_PRESET_IDS,
  buildRbcodesCsv,
  defaultRbcodesRequest,
  fmtFinite,
  fmtSigned,
} from '../RbcodesToolkitModal';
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
