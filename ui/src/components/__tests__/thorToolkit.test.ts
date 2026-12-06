import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  THOR_DEFAULT_REQUEST,
  THOR_PRESET_LABELS,
  buildThorCsv,
  type ThorToolkitResult,
} from '../ThorToolkitModal';
import { getToolkitById, generateCanonicalDeckPreview } from '../../lib/toolkitRegistry';
import { TOOLKIT_GLASS_ICONS, getToolkitGlassIcon } from '../../icons/toolkitGlassIcons';
import { normalizeDeepLinkLabId } from '../../lib/deepLinks';

const src = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

describe('Dual-Engine THOR Voronoi MCRT Toolkit UI', () => {
  it('registers THOR in toolkitRegistry, deepLinks, and toolkitGlassIcons with unique SVG defs', () => {
    const spec = getToolkitById('thor');
    assert.ok(spec, 'THOR spec must exist in toolkitRegistry');
    assert.equal(spec.id, 'thor');
    assert.equal(spec.name, 'THOR');
    assert.equal(spec.deepLinkLabId, 'thor');

    assert.equal(normalizeDeepLinkLabId('thor'), 'thor');
    assert.equal(normalizeDeepLinkLabId('thor-toolkit'), 'thor');
    assert.equal(normalizeDeepLinkLabId('thor-mcrt'), 'thor');

    const svg = getToolkitGlassIcon('thor');
    assert.ok(svg, 'THOR glass icon SVG must exist');
    assert.ok(svg.includes('<svg'));
    assert.ok(TOOLKIT_GLASS_ICONS.thor.includes('hstk-thor-ray'));
    assert.ok(TOOLKIT_GLASS_ICONS.thor.includes('hstk-thor-halo'));

    const deck = generateCanonicalDeckPreview(spec, {
      objectName: 'TNG50_Sub488530',
      scale: 'CGM',
      redshift: 2.0,
    });
    assert.ok(deck.includes('run_thor'));
    assert.ok(deck.includes('TNG50_Sub488530'));
  });

  it('defines finite defaults, 5 curated resonant-line presets, and clean WCAG modal markup', () => {
    assert.equal(THOR_PRESET_LABELS.length, 5);
    const ids = THOR_PRESET_LABELS.map((p) => p.id);
    assert.ok(ids.includes('lya_outflow_shell'));
    assert.ok(ids.includes('mgii_galactic_wind'));
    assert.ok(ids.includes('civ_highz_cgm'));

    assert.ok(Number.isFinite(THOR_DEFAULT_REQUEST.log10_column_density_cm2));
    assert.ok(Number.isFinite(THOR_DEFAULT_REQUEST.v_exp_kms));
    assert.equal(THOR_DEFAULT_REQUEST.core_skipping, true);
    assert.ok(THOR_DEFAULT_REQUEST.n_voronoi_cells >= 32);
    assert.ok(THOR_DEFAULT_REQUEST.n_photons >= 100);

    const modalSrc = src('components/ThorToolkitModal.ts');
    assert.ok(!modalSrc.includes('\u00b7'), 'Must not contain middle dot U+00B7');
    assert.ok(!modalSrc.includes('\u2022'), 'Must not contain bullet U+2022');
    assert.match(modalSrc, /setAttribute\('role', 'dialog'\)/);
    assert.match(modalSrc, /setAttribute\('aria-modal', 'true'\)/);
    assert.match(modalSrc, /setAttribute\('aria-hidden', 'true'\)/);
    assert.match(modalSrc, /\/api\/toolkits\/thor\/status/);
    assert.match(modalSrc, /\/api\/toolkits\/thor\/run/);
  });

  it('exports valid CSV containing both spectrum and radial SB(r) sections', () => {
    const mockResult: ThorToolkitResult = {
      toolkit_id: 'thor',
      engine_used: 'halosight-rust-thor-mcrt',
      preset_id: 'lya_outflow_shell',
      line: 'lya',
      line_display_name: 'H I Ly-alpha 1215.67 A',
      rest_wavelength_a: 1215.6701,
      secondary_wavelength_a: null,
      request: { ...THOR_DEFAULT_REQUEST },
      diagnostics: {
        f_esc: 0.72,
        f_dust_absorbed: 0.28,
        f_truncated: 0.0,
        f_direct_escape: 0.01,
        photons_launched: 1000,
        photons_escaped: 720,
        photons_dust_absorbed: 280,
        photons_truncated: 0,
        mean_scatterings: 24.5,
        median_scatterings: 19.0,
        max_scatterings: 120,
        total_skipped_core_events: 15000,
        core_skipping_speedup: 42.1,
        blue_peak_v_kms: -180,
        red_peak_v_kms: 340,
        peak_separation_kms: 520,
        blue_to_red_flux_ratio: 0.25,
        asymmetry_index: 0.6,
        doublet_ratio_blue_red: null,
        tau_0_line_center: 1.2e6,
        voigt_a: 4.7e-4,
        doppler_b_kms: 19.8,
        x_crit_used: 3.1,
        sb_scale_length_kpc: 22.4,
        mean_voronoi_cells_traversed: 18.2,
        mean_voronoi_cell_radius_kpc: 11.3,
        runtime_ms: 12.5,
      },
      spectrum: [
        { velocity_kms: -200, wavelength_a: 1214.86, flux_normalized: 0.25, flux_intrinsic_normalized: 0.1, photon_count: 15 },
        { velocity_kms: 320, wavelength_a: 1216.97, flux_normalized: 1.0, flux_intrinsic_normalized: 0.05, photon_count: 60 },
      ],
      sb_profile: [
        { r_proj_kpc: 10, r_over_rvir: 0.1, sb_cgs: 1.5e-17, log10_sb: -16.82, sb_normalized: 1.0, escaped_photons: 180, mean_scatterings: 14.2 },
        { r_proj_kpc: 50, r_over_rvir: 0.5, sb_cgs: 2.1e-18, log10_sb: -17.68, sb_normalized: 0.14, escaped_photons: 42, mean_scatterings: 31.0 },
      ],
      voronoi_radial_profile: [],
      presets: [],
      run_thor_py: 'print("thor")',
      bibtex: '@ARTICLE{Byrohl2026}',
    };

    const csv = buildThorCsv(mockResult);
    assert.ok(csv.includes('section,x_value,y_primary,y_secondary,count'));
    assert.ok(csv.includes('spectrum,-200.000,0.250000'));
    assert.ok(csv.includes('sb_profile,10.000,1.500000e-17'));
  });

  it('supports Wave 3F user spectrum/snapshot upload, honest provenance, 1-click install, upstream RT run, and JSON/CSV export', () => {
    const modalSrc = src('components/ThorToolkitModal.ts');
    assert.match(modalSrc, /TOOLKIT_UPLOAD_ACCEPT/);
    assert.match(modalSrc, /parseUploadedToolkitFile/);
    assert.match(modalSrc, /type="file"/);
    assert.match(modalSrc, /formatEngineProvenance/);
    assert.match(modalSrc, /triggerToolkitEnvInstall/);
    assert.match(modalSrc, /Analytical Preview/);
    assert.match(modalSrc, /Real Upstream/);
    assert.match(modalSrc, /\/api\/upstream-rt\/run/);
    assert.match(modalSrc, /exportToolkitJson/);
    assert.match(modalSrc, /data-thor-export="csv"/);
  });
});
