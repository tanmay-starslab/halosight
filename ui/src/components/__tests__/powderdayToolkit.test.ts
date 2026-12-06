import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  buildPowderdaySedCsv,
  POWDERDAY_DEFAULT_REQUEST,
  POWDERDAY_PRESET_MAP,
  type PowderdayToolkitResult,
} from '../PowderdayToolkitModal';
import { LABS_HUB_CATALOG } from '../../data/labsHubCatalog';
import { getToolkitGlassIcon, TOOLKIT_GLASS_ICONS } from '../../icons/toolkitGlassIcons';
import { normalizeToolkitId } from '../../lib/toolkitIds';
import { getToolkitById } from '../../lib/toolkitRegistry';
import { parseDeepLinkParams } from '../../lib/deepLinks';

const readSrc = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

describe('Dual-Engine Powderday/Firefly Toolkit (UI, Icon, Registry, DeepLinks, CSV)', () => {
  it('registers powderday in toolkitIds, toolkitRegistry, LabsHubCatalog, deepLinks, and main.ts', () => {
    assert.equal(normalizeToolkitId('powderday'), 'powderday');
    assert.equal(normalizeToolkitId('powderday-toolkit'), 'powderday');
    assert.equal(normalizeToolkitId('powderday-firefly'), 'powderday');
    assert.equal(normalizeToolkitId('firefly'), 'powderday');

    const spec = getToolkitById('powderday');
    assert.ok(spec, 'Expected powderday in toolkitRegistry');
    assert.equal(spec.domain, 'radiative-transfer');
    assert.equal(spec.canonicalDeckFilename, 'run_powderday_firefly.py');

    const hubEntry = LABS_HUB_CATALOG.find((e) => e.id === 'powderday');
    assert.ok(hubEntry, 'Expected powderday in LABS_HUB_CATALOG');
    assert.equal(hubEntry.actionKey, 'onOpenPowderdayToolkit');

    const dl = parseDeepLinkParams('?lab=powderday&preset=simba_smg_z3');
    assert.equal(dl.lab, 'powderday');
    assert.equal(dl.preset, 'simba_smg_z3');

    const mainSrc = readSrc('main.ts');
    assert.match(mainSrc, /onOpenPowderdayToolkit:/);
    assert.match(mainSrc, /openPowderdayToolkit\(presetId \?\? undefined\)/);
    assert.match(mainSrc, /PowderdayToolkitModal/);
  });

  it('provides a bespoke Glossy Prismatic-Glass icon with globally unique hstk-powderday-* defs IDs', () => {
    const raw = TOOLKIT_GLASS_ICONS.powderday;
    assert.ok(raw, 'Expected powderday icon in TOOLKIT_GLASS_ICONS');
    assert.ok(raw.includes('id="hstk-powderday-bg"'));
    assert.ok(raw.includes('id="hstk-powderday-sed"'));
    assert.ok(raw.includes('id="hstk-powderday-dust"'));
    const sized = getToolkitGlassIcon('powderday', 32);
    assert.ok(sized.includes('width="32" height="32"'));
  });

  it('enforces UI invariants in PowderdayToolkitModal.ts (zero dots, zero native title, reduced-motion, WCAG light/dark)', () => {
    const src = readSrc('components/PowderdayToolkitModal.ts');
    assert.equal(src.includes('\u00b7'), false, 'Middle dot forbidden');
    assert.equal(src.includes('\u2022'), false, 'Bullet forbidden');
    assert.equal(/\btitle="/.test(src), false, 'Use data-tooltip instead of native title attribute');
    assert.ok(src.includes('data-tooltip='), 'Expected data-tooltip attributes');
    assert.ok(src.includes('prefers-reduced-motion'), 'Expected prefers-reduced-motion media query');
    assert.ok(src.includes('[data-theme="light"]'), 'Expected Light theme WCAG AA rules');
    assert.ok(src.includes('#0369a1'), 'Expected WCAG AA #0369a1 primary button contrast');
    assert.ok(src.includes('var(--font-sans)'), 'Expected var(--font-sans) typography');
    assert.ok(src.includes('var(--font-mono)'), 'Expected var(--font-mono) typography');
    assert.ok(src.includes('AbortController'), 'Expected AbortController to cancel superseded solver requests');
    assert.ok(src.includes('runRequestSeq'), 'Expected request sequence guard against out-of-order responses');
    assert.ok(src.includes('public open(presetId?: string)'), 'Expected deep-link presetId support in open()');
  });

  it('exports valid panchromatic SED CSV rows and exposes 4 hydro-snapshot presets', () => {
    const sample: PowderdayToolkitResult = {
      preset_id: 'fire2_m12i_z0',
      snapshot_suite: 'fire2',
      snapshot_suite_label: 'FIRE-2 (GIZMO)',
      dust_law: 'draine_mw',
      dust_law_label: 'Draine MW (Rv=3.1)',
      redshift: 0.05,
      inclination_deg: 45,
      summary: {
        log10_mstar_msun: 10.6,
        log10_mgas_msun: 10.05,
        log10_mdust_msun: 7.78,
        log10_l_bol_lsun: 10.8,
        log10_l_ir_lsun: 10.4,
        log10_l_fuv_lsun: 9.8,
        irx_log10_lir_lfuv: 0.6,
        a_v_mag: 0.72,
        t_dust_mass_weighted_k: 22.4,
        t_dust_lum_weighted_k: 28.9,
        energy_balance_ratio: 1.0,
        uv_beta_slope: -1.45,
        f_pah_percent: 5.8,
      },
      sed: [
        {
          wavelength_um: 0.15,
          lambda_l_intrinsic_lsun: 1.2e10,
          lambda_l_attenuated_lsun: 4.5e9,
          lambda_l_dust_lsun: 0,
          lambda_l_total_lsun: 4.5e9,
          optical_depth_tau: 1.65,
        },
        {
          wavelength_um: 100.0,
          lambda_l_intrinsic_lsun: 1e6,
          lambda_l_attenuated_lsun: 1e6,
          lambda_l_dust_lsun: 2.1e10,
          lambda_l_total_lsun: 2.1001e10,
          optical_depth_tau: 0.002,
        },
      ],
      dust_radial_profile: [],
      mock_images: [],
      firefly: {
        light_weighted_age_gyr: 0.85,
        mass_weighted_age_gyr: 3.4,
        true_light_age_gyr: 0.8,
        true_mass_age_gyr: 3.2,
        light_weighted_zh_dex: -0.05,
        mass_weighted_zh_dex: -0.02,
        true_zh_dex: -0.02,
        ebv_mag: 0.24,
        true_ebv_mag: 0.23,
        m_star_over_l_v: 1.15,
        reduced_chi2: 1.04,
        snr_per_pixel: 40,
        ssp_weights: [],
        spectrum: [],
      },
      bridge: {
        engine: 'powderday-firefly-rust-v1',
        native_available: true,
        powderday_available: false,
        firefly_available: false,
        fsps_available: false,
        powderday_version: null,
        firefly_version: null,
        bridge_mode: 'native_rust_fallback',
        install_command: 'pip install git+https://github.com/dnarayanan/powderday.git fsps',
        status_message: 'Native Rust engine active.',
      },
      run_powderday_firefly_py: '',
      bibtex: '',
    };

    const csv = buildPowderdaySedCsv(sample);
    assert.ok(csv.startsWith('wavelength_um,lambda_L_intrinsic_Lsun,'));
    assert.ok(csv.includes('0.15000,'));
    assert.ok(csv.includes('100.00000,'));
    assert.equal(Object.keys(POWDERDAY_PRESET_MAP).length, 4);
    assert.equal(POWDERDAY_DEFAULT_REQUEST.snapshot_suite, 'fire2');
  });

  it('supports Wave 3F SED/snapshot upload, honest provenance, 1-click install, upstream RT run, and CSV/JSON export', () => {
    const src = readSrc('components/PowderdayToolkitModal.ts');
    assert.ok(src.includes('TOOLKIT_UPLOAD_ACCEPT'), 'missing TOOLKIT_UPLOAD_ACCEPT');
    assert.ok(src.includes('parseUploadedToolkitFile'), 'missing parseUploadedToolkitFile');
    assert.ok(src.includes('type="file"'), 'missing file input');
    assert.ok(src.includes('formatEngineProvenance'), 'missing formatEngineProvenance');
    assert.ok(src.includes('triggerToolkitEnvInstall'), 'missing triggerToolkitEnvInstall');
    assert.ok(src.includes('Analytical Preview'), 'missing Analytical Preview');
    assert.ok(src.includes('Real Upstream'), 'missing Real Upstream');
    assert.ok(src.includes('/api/upstream-rt/run'), 'missing upstream RT run wiring');
    assert.ok(src.includes('buildPowderdaySedCsv'), 'missing CSV export');
    assert.ok(src.includes('exportToolkitJson'), 'missing JSON export');
  });
});
