import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { LABS_HUB_CATALOG } from '../../data/labsHubCatalog';
import { getToolkitGlassIcon, TOOLKIT_GLASS_ICONS } from '../../icons/toolkitGlassIcons';
import { normalizeDeepLinkLabId } from '../../lib/deepLinks';
import { getToolkitById, normalizeToolkitId } from '../../lib/toolkitRegistry';
import {
  AGAMA_PRESET_IDS,
  defaultAgamaRequest,
  formatAgamaProfileCsv,
  formatAgamaStarsCsv,
  resolveAgamaPresetRequest,
} from '../AgamaToolkitModal';

describe('Dual-Engine Agama Toolkit Modal & Wiring', () => {
  it('exposes valid defaults, preset IDs, and deterministic CSV exporters', () => {
    const req = defaultAgamaRequest();
    assert.equal(req.preset_id, 'mw_mcmillan_qiso');
    assert.equal(req.df_kind, 'quasi_isothermal');
    assert.ok(req.r_max_kpc > req.r_min_kpc * 2);
    assert.equal(AGAMA_PRESET_IDS.length, 4);

    const halo = resolveAgamaPresetRequest('mw_stellar_halo_dpl');
    assert.ok(halo);
    assert.equal(halo.df_kind, 'double_power_law');
    assert.equal(halo.dpl_slope_in, 1.5);
    assert.equal(resolveAgamaPresetRequest('nonexistent_preset'), null);

    const csvStars = formatAgamaStarsCsv([
      {
        id: 0,
        component: 'disk',
        r_kpc: 8.2,
        z_kpc: 0.15,
        phi_rad: 1.2,
        v_r_kms: 12.0,
        v_phi_kms: 225.0,
        v_z_kms: -8.0,
        j_r_kpc_kms: 18.5,
        j_z_kpc_kms: 4.2,
        j_phi_kpc_kms: 1845.0,
        omega_r_kms_kpc: 37.0,
        omega_z_kms_kpc: 62.0,
        omega_phi_kms_kpc: 27.4,
        energy_kms2: -135000.0,
        r_peri_kpc: 7.4,
        r_apo_kpc: 9.1,
        z_max_kpc: 0.28,
        eccentricity: 0.103,
        log10_f_j: -6.42,
      },
    ]);
    assert.ok(csvStars.startsWith('id,component,r_kpc,z_kpc,phi_rad,'));
    assert.ok(csvStars.includes('0,disk,8.20000,0.15000'));
    assert.ok(csvStars.includes('18.500,4.200,1845.000'));

    const csvProfile = formatAgamaProfileCsv([
      {
        r_kpc: 8.2,
        v_circ_total_kms: 228.5,
        v_circ_bulge_kms: 62.0,
        v_circ_disk_kms: 145.0,
        v_circ_halo_kms: 165.0,
        v_mean_phi_kms: 215.0,
        sigma_r_kms: 34.0,
        sigma_phi_kms: 24.0,
        sigma_z_kms: 19.0,
        sigma_z_over_sigma_r: 0.5588,
        beta_anisotropy: 0.59,
        rho_total_msun_kpc3: 8.2e7,
        sigma_surf_msun_kpc2: 4.5e7,
        phi_kms2: -165000.0,
        omega_kms_kpc: 27.8,
        kappa_kms_kpc: 38.2,
        nu_kms_kpc: 64.1,
      },
    ]);
    assert.ok(csvProfile.startsWith('r_kpc,v_circ_total_kms,'));
    assert.ok(csvProfile.includes('8.20000,228.500,62.000,145.000,165.000'));
  });

  it('registers bespoke Glossy Prismatic-Glass icon, registry metadata, deepLinks, LabsHub, and main.ts wiring', () => {
    assert.ok(TOOLKIT_GLASS_ICONS.agama.includes('id="hstk-agama-torus"'));
    assert.ok(TOOLKIT_GLASS_ICONS.agama.includes('id="hstk-agama-orbit"'));
    assert.ok(TOOLKIT_GLASS_ICONS.agama.includes('id="hstk-agama-core"'));
    const sized = getToolkitGlassIcon('agama', 28);
    assert.ok(sized.includes('width="28" height="28"'));

    const spec = getToolkitById('agama');
    assert.ok(spec, 'Expected agama in toolkitRegistry');
    assert.equal(spec.canonicalDeckFilename, 'run_agama.py');
    assert.equal(normalizeToolkitId('agama-toolkit'), 'agama');
    assert.equal(normalizeDeepLinkLabId('agama'), 'agama');
    assert.equal(normalizeDeepLinkLabId('agama-toolkit'), 'agama');

    const entry = LABS_HUB_CATALOG.find((e) => e.id === 'agama');
    assert.ok(entry, 'Expected agama in LABS_HUB_CATALOG');
    assert.equal(entry.actionKey, 'onOpenAgamaToolkit');

    const mainSrc = readFileSync(resolve(process.cwd(), 'src', 'main.ts'), 'utf8');
    assert.match(mainSrc, /AgamaToolkitModal/);
    assert.match(mainSrc, /onOpenAgamaToolkit:/);
  });

  it('supports user CSV/TSV/JSON/FITS/HDF5 upload, honest provenance with 1-click install, upstream execution, and CSV/JSON export', () => {
    const modalSrc = readFileSync(resolve(process.cwd(), 'src', 'components', 'AgamaToolkitModal.ts'), 'utf8');
    assert.match(modalSrc, /TOOLKIT_UPLOAD_ACCEPT/);
    assert.match(modalSrc, /parseUploadedToolkitFile/);
    assert.match(modalSrc, /data-action="upload-file"/);
    assert.match(modalSrc, /formatEngineProvenance/);
    assert.match(modalSrc, /triggerToolkitEnvInstall/);
    assert.match(modalSrc, /\/api\/upstream-dynamics\/run/);
    assert.match(modalSrc, /Analytical Preview/);
    assert.match(modalSrc, /data-action="install-env"/);
    assert.match(modalSrc, /data-action="run-upstream"/);
    assert.match(modalSrc, /data-action="export-json"/);
    assert.match(modalSrc, /data-action="export-stars-csv"/);
    assert.match(modalSrc, /data-action="export-profile-csv"/);
    assert.match(modalSrc, /exportToolkitJson/);
    assert.match(modalSrc, /extractNumericPairs/);
  });
});
