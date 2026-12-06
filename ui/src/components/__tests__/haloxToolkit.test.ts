import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  buildHaloxCsv,
  HALOX_DEFAULT_REQUEST,
  HALOX_PRESET_MAP,
  type HaloxToolkitResult,
} from '../HaloxToolkitModal';
import { LABS_HUB_CATALOG } from '../../data/labsHubCatalog';
import { getToolkitGlassIcon, TOOLKIT_GLASS_ICONS } from '../../icons/toolkitGlassIcons';
import { normalizeToolkitId } from '../../lib/toolkitIds';
import { getToolkitById } from '../../lib/toolkitRegistry';
import { parseDeepLinkParams } from '../../lib/deepLinks';

const readSrc = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

describe('Dual-Engine halox Toolkit (UI, Icon, Registry, DeepLinks, CSV)', () => {
  it('registers halox in toolkitIds, toolkitRegistry, LabsHubCatalog, deepLinks, and main.ts', () => {
    assert.equal(normalizeToolkitId('halox'), 'halox');
    assert.equal(normalizeToolkitId('halox-toolkit'), 'halox');
    assert.equal(normalizeToolkitId('halox-jax'), 'halox');

    const spec = getToolkitById('halox');
    assert.ok(spec, 'Expected halox in toolkitRegistry');
    assert.equal(spec.domain, 'cosmology');
    assert.equal(spec.canonicalDeckFilename, 'run_halox.py');

    const hubEntry = LABS_HUB_CATALOG.find((e) => e.id === 'halox');
    assert.ok(hubEntry, 'Expected halox in LABS_HUB_CATALOG');
    assert.equal(hubEntry.actionKey, 'onOpenHaloxToolkit');

    const dl = parseDeepLinkParams('?lab=halox');
    assert.equal(dl.lab, 'halox');

    const mainSrc = readSrc('main.ts');
    assert.match(mainSrc, /onOpenHaloxToolkit:/);
    assert.match(mainSrc, /HaloxToolkitModal/);
  });

  it('provides a bespoke Glossy Prismatic-Glass icon with globally unique hstk-halox-* defs IDs', () => {
    const raw = TOOLKIT_GLASS_ICONS.halox;
    assert.ok(raw, 'Expected halox icon in TOOLKIT_GLASS_ICONS');
    assert.ok(raw.includes('id="hstk-halox-bg"'));
    assert.ok(raw.includes('id="hstk-halox-hmf"'));
    assert.ok(raw.includes('id="hstk-halox-halo"'));
    const sized = getToolkitGlassIcon('halox', 32);
    assert.ok(sized.includes('width="32" height="32"'));
  });

  it('enforces UI invariants in HaloxToolkitModal.ts (zero dots, zero native title, reduced-motion, WCAG light/dark)', () => {
    const src = readSrc('components/HaloxToolkitModal.ts');
    assert.equal(src.includes('\u00b7'), false, 'Middle dot forbidden');
    assert.equal(src.includes('\u2022'), false, 'Bullet forbidden');
    assert.equal(/\btitle="/.test(src), false, 'Use data-tooltip instead of native title attribute');
    assert.ok(src.includes('data-tooltip='), 'Expected data-tooltip attributes');
    assert.ok(src.includes('prefers-reduced-motion'), 'Expected prefers-reduced-motion media query');
    assert.ok(src.includes('[data-theme="light"]'), 'Expected Light theme WCAG AA rules');
  });

  it('exports valid CSV rows with HMF, bias, concentration, and autodiff sensitivities', () => {
    const sample: HaloxToolkitResult = {
      engine: 'halox-rust-autodiff',
      preset_id: 'planck18_z0',
      request: HALOX_DEFAULT_REQUEST,
      summary: {
        e_z: 1.0,
        omega_m_z: 0.3153,
        growth_factor_d: 1.0,
        growth_rate_f: 0.528,
        rho_m0_h2_msun_mpc3: 8.75e10,
        delta_m_effective: 200.0,
        s8_parameter: 0.8315,
        m_star_log10: 12.6,
        n_gt_1e14_h3_mpc3: 1.8e-5,
        bias_at_1e14: 2.15,
        c_at_1e14: 4.9,
        dln_hmf_dsigma8_at_1e14: 4.5,
        dln_hmf_domega_m_at_1e14: 3.1,
        sound_horizon_mpc_h: 99.4,
      },
      power_spectrum: [],
      mass_points: [
        {
          log10_mass: 14.0,
          r_lagrangian_mpc_h: 6.48,
          sigma_m: 0.92,
          nu: 1.83,
          dlnsigma_inv_dlnm: 0.34,
          dn_dlnm_tinker08: 1.2e-5,
          dn_dlnm_tinker10: 1.18e-5,
          dn_dlnm_primary: 1.2e-5,
          log10_dn_dlnm_primary: -4.92,
          n_gt_m_primary: 1.8e-5,
          bias_tinker10: 2.15,
          c_diemer19: 4.9,
          c_dutton14: 4.6,
          c_primary: 4.9,
          dln_hmf_dsigma8: 4.5,
          dln_hmf_domega_m: 3.1,
          dln_bias_dsigma8: -1.4,
          dln_bias_domega_m: -0.9,
        },
      ],
      presets: [],
      run_halox_py: '',
      bibtex: '',
    };

    const csv = buildHaloxCsv(sample);
    assert.ok(csv.startsWith('log10_M_hinv_Msun,'));
    assert.ok(csv.includes('dln_hmf_dsigma8,dln_hmf_domega_m'));
    assert.ok(csv.includes('14.0000,'));
    assert.equal(Object.keys(HALOX_PRESET_MAP).length, 4);
  });

  it('supports user CSV/TSV/JSON/FITS/HDF5 upload, honest provenance with 1-click jax install, upstream halox run, and CSV/JSON export', () => {
    const modalSrc = readSrc('components/HaloxToolkitModal.ts');
    assert.match(modalSrc, /TOOLKIT_UPLOAD_ACCEPT/);
    assert.match(modalSrc, /parseUploadedToolkitFile/);
    assert.match(modalSrc, /id="halox-upload-btn"/);
    assert.match(modalSrc, /formatEngineProvenance/);
    assert.match(modalSrc, /triggerToolkitEnvInstall/);
    assert.match(modalSrc, /probeToolkitEnvReady\('jax'/);
    assert.match(modalSrc, /\/api\/upstream-dynamics\/run/);
    assert.match(modalSrc, /Analytical Preview/);
    assert.match(modalSrc, /id="halox-install-env-btn"/);
    assert.match(modalSrc, /id="halox-run-upstream-btn"/);
    assert.match(modalSrc, /id="halox-json-btn"/);
    assert.match(modalSrc, /id="halox-csv-btn"/);
    assert.match(modalSrc, /exportToolkitJson/);
    assert.match(modalSrc, /extractNumericPairs/);
  });
});
