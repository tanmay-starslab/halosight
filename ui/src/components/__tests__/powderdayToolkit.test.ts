import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  PowderdayToolkitModal,
  buildPowderdayExportScript,
  buildPowderdaySedCsv,
  convertUploadedSedToLambdaLLsun,
  POWDERDAY_DEFAULT_REQUEST,
  POWDERDAY_PRESET_MAP,
  type PowderdayToolkitResult,
} from '../PowderdayToolkitModal';
import { withDom } from '../../test/domHarness';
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

  it('converts uploaded flux_mjy / flux_ujy SEDs to rest-frame lambda*L_lambda/L_sun and injects snapshot path into exported Python', () => {
    const convMjy = convertUploadedSedToLambdaLLsun(
      [0.62, 4.4, 870.0],
      [1.2, 3.5, 8.0],
      'wavelength_um',
      'flux_mjy',
      1.0,
    );
    assert.equal(convMjy.convertedFromFlux, true);
    assert.equal(convMjy.xs.length, 3);
    // Rest wavelengths shifted by 1 / (1 + z)
    assert.ok(Math.abs(convMjy.xs[0] - 0.31) < 1e-6);
    assert.ok(Math.abs(convMjy.xs[2] - 435.0) < 1e-6);
    // Luminosities at z=1 for mJy fluxes must be galaxy-scale (>> 1e6 L_sun), not raw mJy
    assert.ok(convMjy.ys.every((y) => y > 1e8 && y < 1e15), `unexpected L_sun values: ${convMjy.ys}`);

    const convUjy = convertUploadedSedToLambdaLLsun([1.0], [1000.0], 'wavelength_um', 'flux_ujy', 1.0);
    const convMjy1 = convertUploadedSedToLambdaLLsun([1.0], [1.0], 'wavelength_um', 'flux_mjy', 1.0);
    assert.ok(Math.abs(convUjy.ys[0] - convMjy1.ys[0]) / convMjy1.ys[0] < 1e-9);

    const script = buildPowderdayExportScript(
      'def run_powderday_pipeline(snapshot_path="snapshot_000.hdf5"):\n    pass\n',
      {
        filename: 'tng50_snap_099.hdf5',
        format: 'hdf5',
        columns: [],
        numericColumns: [],
        rows: [],
        rowCount: 0,
        metadata: {},
        summary: 'tng50_snap_099.hdf5',
      },
      null,
    );
    assert.ok(script.includes('snapshot_path="tng50_snap_099.hdf5"'));
    assert.ok(script.includes('UPLOADED_DATASET_PATH = "tng50_snap_099.hdf5"'));
  });

  it('mounts PowderdayToolkitModal in happy-dom: WAI-ARIA tablist/tabpanel, roving tabindex, focus restoration, upstream run, upload clamping, and canvas drawing', async () => {
    const sampleResult: PowderdayToolkitResult = {
      preset_id: 'tng50_starburst_z2',
      snapshot_suite: 'illustris_tng',
      snapshot_suite_label: 'IllustrisTNG (AREPO)',
      dust_law: 'calzetti',
      dust_law_label: 'Calzetti+2000',
      redshift: 2.0,
      inclination_deg: 55,
      summary: {
        log10_mstar_msun: 10.8,
        log10_mgas_msun: 10.5,
        log10_mdust_msun: 8.2,
        log10_l_bol_lsun: 12.1,
        log10_l_ir_lsun: 11.9,
        log10_l_fuv_lsun: 10.2,
        irx_log10_lir_lfuv: 1.7,
        a_v_mag: 1.45,
        t_dust_mass_weighted_k: 28.5,
        t_dust_lum_weighted_k: 36.2,
        energy_balance_ratio: 1.0,
        uv_beta_slope: -0.9,
        f_pah_percent: 4.5,
      },
      sed: [
        { wavelength_um: 0.15, lambda_l_intrinsic_lsun: 1e11, lambda_l_attenuated_lsun: 2e10, lambda_l_dust_lsun: 0, lambda_l_total_lsun: 2e10, optical_depth_tau: 2.0 },
        { wavelength_um: 1.0, lambda_l_intrinsic_lsun: 8e10, lambda_l_attenuated_lsun: 5e10, lambda_l_dust_lsun: 1e9, lambda_l_total_lsun: 5.1e10, optical_depth_tau: 0.5 },
        { wavelength_um: 100.0, lambda_l_intrinsic_lsun: 1e7, lambda_l_attenuated_lsun: 1e7, lambda_l_dust_lsun: 6e11, lambda_l_total_lsun: 6e11, optical_depth_tau: 0.01 },
      ],
      dust_radial_profile: [
        { r_kpc: 0.5, r_over_reff: 0.25, t_dust_k: 42.0, u_rad_field: 50.0, sigma_dust_msun_pc2: 8.5, tau_v_local: 2.1 },
        { r_kpc: 4.0, r_over_reff: 2.0, t_dust_k: 26.0, u_rad_field: 5.0, sigma_dust_msun_pc2: 0.8, tau_v_local: 0.3 },
        { r_kpc: 10.0, r_over_reff: 5.0, t_dust_k: 18.0, u_rad_field: 1.0, sigma_dust_msun_pc2: 0.05, tau_v_local: 0.04 },
      ],
      mock_images: [
        { band_id: 'uv_fuv', label: 'FUV', instrument: 'GALEX FUV', wavelength_um: 0.15, ab_mag: 22.1, flux_mjy: 0.05, half_light_r_kpc: 1.8, fov_kpc: 12.0, peak_sb_mjy_sr: 0.2, size: 2, pixels_norm: [0.2, 0.8, 0.8, 0.2] },
        { band_id: 'opt_r', label: 'SDSS r', instrument: 'SDSS r', wavelength_um: 0.62, ab_mag: 20.5, flux_mjy: 0.22, half_light_r_kpc: 2.1, fov_kpc: 12.0, peak_sb_mjy_sr: 0.6, size: 2, pixels_norm: [0.3, 0.9, 0.9, 0.3] },
        { band_id: 'jwst_f444w', label: 'JWST', instrument: 'JWST F444W', wavelength_um: 4.4, ab_mag: 19.2, flux_mjy: 0.75, half_light_r_kpc: 2.0, fov_kpc: 12.0, peak_sb_mjy_sr: 1.5, size: 2, pixels_norm: [0.4, 1.0, 1.0, 0.4] },
        { band_id: 'alma_b7', label: 'ALMA', instrument: 'ALMA B7', wavelength_um: 870.0, ab_mag: 17.5, flux_mjy: 3.6, half_light_r_kpc: 1.5, fov_kpc: 12.0, peak_sb_mjy_sr: 4.0, size: 2, pixels_norm: [0.5, 1.0, 1.0, 0.5] },
      ],
      firefly: {
        light_weighted_age_gyr: 0.45,
        mass_weighted_age_gyr: 1.8,
        true_light_age_gyr: 0.42,
        true_mass_age_gyr: 1.75,
        light_weighted_zh_dex: -0.15,
        mass_weighted_zh_dex: -0.1,
        true_zh_dex: -0.12,
        ebv_mag: 0.35,
        true_ebv_mag: 0.34,
        m_star_over_l_v: 0.88,
        reduced_chi2: 1.08,
        snr_per_pixel: 25,
        ssp_weights: [
          { label: 'Young (15 Myr)', age_gyr: 0.015, zh_dex: -0.1, light_weight: 0.6, mass_weight: 0.15 },
          { label: 'Old (3 Gyr)', age_gyr: 3.0, zh_dex: -0.1, light_weight: 0.4, mass_weight: 0.85 },
        ],
        spectrum: [
          { wavelength_aa: 3500, flux_obs: 0.8, flux_model: 0.78, flux_err: 0.03, residual_sigma: 0.67 },
          { wavelength_aa: 5500, flux_obs: 1.1, flux_model: 1.08, flux_err: 0.04, residual_sigma: 0.5 },
          { wavelength_aa: 7500, flux_obs: 1.3, flux_model: 1.28, flux_err: 0.05, residual_sigma: 0.4 },
        ],
      },
      bridge: {
        engine: 'powderday-firefly-rust-v1',
        native_available: true,
        powderday_available: true,
        firefly_available: false,
        fsps_available: true,
        hyperion_available: true,
        powderday_version: '0.9.2',
        firefly_version: null,
        bridge_mode: 'upstream_ready',
        install_command: 'pip install git+https://github.com/dnarayanan/powderday.git fsps hyperion',
        status_message: 'Native Rust Analytical Preview active; local Python powderday detected.',
      },
      run_powderday_firefly_py: 'def run_powderday_pipeline(snapshot_path="snapshot_000.hdf5"):\n    pass\n',
      bibtex: '@article{Narayanan2021Powderday}',
    };

    await withDom(async () => {
      const drawnTexts: string[] = [];
      const origGetContext = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function () {
        return {
          setTransform: () => {},
          scale: () => {},
          fillRect: () => {},
          strokeRect: () => {},
          beginPath: () => {},
          moveTo: () => {},
          lineTo: () => {},
          stroke: () => {},
          arc: () => {},
          fill: () => {},
          setLineDash: () => {},
          save: () => {},
          restore: () => {},
          translate: () => {},
          rotate: () => {},
          measureText: (txt: string) => ({ width: txt.length * 6 }),
          fillText: (txt: string) => { drawnTexts.push(String(txt)); },
          fillStyle: '',
          strokeStyle: '',
          lineWidth: 1,
          font: '',
          textAlign: 'left',
        } as unknown as CanvasRenderingContext2D;
      } as unknown as typeof HTMLCanvasElement.prototype.getContext;

      const seenRequests: Array<{ url: string; body?: Record<string, unknown> }> = [];
      let inspectCalled = false;
      const origFetch = globalThis.fetch;
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const body =
          typeof init?.body === 'string'
            ? (JSON.parse(init.body) as Record<string, unknown>)
            : undefined;
        seenRequests.push({ url, body });

        if (url.includes('/api/toolkits/powderday/status')) {
          return new Response(JSON.stringify(sampleResult.bridge), { status: 200 });
        }
        if (url.includes('/api/upstream-rt/status')) {
          return new Response(
            JSON.stringify({
              engines: [{ id: 'powderday', available: true, version: '0.9.2' }],
            }),
            { status: 200 },
          );
        }
        if (url.includes('/api/toolkits/powderday/run')) {
          return new Response(JSON.stringify(sampleResult), { status: 200 });
        }
        if (url.includes('/api/upstream-rt/run')) {
          return new Response(
            JSON.stringify({
              engine: 'powderday',
              engine_mode: 'upstream',
              upstream_version: '0.9.2',
              provenance_note: 'Executed local Powderday (0.9.2) radiative transfer.',
              emergent_spectrum: [
                { coord: 0.15, coord_unit: 'um', flux_intrinsic: 0.4, flux_emergent: 0.2 },
                { coord: 100.0, coord_unit: 'um', flux_intrinsic: 0.1, flux_emergent: 1.0 },
              ],
              reproducible_script: '# upstream powderday script',
            }),
            { status: 200 },
          );
        }
        if (url.includes('/api/toolkit-upload/inspect')) {
          inspectCalled = true;
          return new Response(
            JSON.stringify({
              ok: true,
              toolkit: 'powderday',
              filename: 'snap_099.hdf5',
              format: 'hdf5',
              bytes: 32,
              sha256: 'abc123',
              upload_ref: 'up-1',
              h5_datasets: [{ path: '/PartType4/Coordinates', shape: [100, 3], dtype: 'float32' }],
              detected_params: { z: 99.0, sfr_msun_yr: -50.0 },
            }),
            { status: 200 },
          );
        }
        return new Response('{}', { status: 200 });
      }) as typeof fetch;

      try {
        const opener = document.createElement('button');
        opener.textContent = 'Open Powderday';
        document.body.appendChild(opener);
        opener.focus();

        const modal = new PowderdayToolkitModal();
        const canvasEl = modal.el.querySelector<HTMLCanvasElement>('[data-pd-canvas]')!;
        canvasEl.getBoundingClientRect = () =>
          ({
            width: 800,
            height: 380,
            top: 0,
            left: 0,
            right: 800,
            bottom: 380,
            x: 0,
            y: 0,
            toJSON: () => ({}),
          }) as DOMRect;
        modal.open('tng50_starburst_z2');
        await new Promise((r) => setTimeout(r, 25));

        // 1. WAI-ARIA tablist/tabpanel & roving tabindex
        const tabs = Array.from(modal.el.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
        assert.equal(tabs.length, 4);
        assert.equal(tabs[0].id, 'pd-tab-sed');
        assert.equal(tabs[0].getAttribute('aria-controls'), 'pd-tabpanel');
        assert.equal(tabs[0].getAttribute('tabindex'), '0');
        assert.equal(tabs[1].getAttribute('tabindex'), '-1');
        const panel = modal.el.querySelector<HTMLElement>('[role="tabpanel"]');
        assert.ok(panel, 'expected role="tabpanel"');
        assert.equal(panel.id, 'pd-tabpanel');
        assert.equal(panel.getAttribute('aria-labelledby'), 'pd-tab-sed');

        // Keyboard ArrowRight advances roving tablist
        tabs[0].focus();
        tabs[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
        tabs[1].click();
        assert.equal(tabs[1].getAttribute('tabindex'), '0');
        assert.equal(tabs[0].getAttribute('tabindex'), '-1');
        assert.equal(panel.getAttribute('aria-labelledby'), 'pd-tab-images');

        // Render Dust and Firefly tabs and verify axis/legend text drawn
        tabs[2].click();
        assert.ok(drawnTexts.some((t) => t.includes('M_sun / pc^2')), 'expected right-hand Sigma_dust unit label');
        tabs[3].click();
        assert.ok(drawnTexts.some((t) => t.includes('Normalized Flux')), 'expected Firefly Y-axis label');
        assert.ok(drawnTexts.some((t) => t.includes('Firefly Model')), 'expected Firefly legend');

        // 2. Run Upstream sends prefer_upstream: true and metallicity-weighted dust_to_gas_ratio
        const runUpBtn = modal.el.querySelector<HTMLButtonElement>('[data-pd-run-upstream]')!;
        assert.equal(runUpBtn.style.display, 'inline-block');
        runUpBtn.click();
        await new Promise((r) => setTimeout(r, 25));

        const upReq = seenRequests.find((r) => r.url.includes('/api/upstream-rt/run'));
        assert.ok(upReq?.body, 'expected POST /api/upstream-rt/run');
        assert.equal(upReq.body.prefer_upstream, true);
        assert.equal(upReq.body.mode, undefined);
        const params = upReq.body.params as Record<string, number>;
        const expectedDgr = 0.45 * 0.0142 * 0.7;
        assert.ok(
          Math.abs(params.dust_to_gas_ratio - expectedDgr) < 1e-9,
          `expected dgr=${expectedDgr}, got ${params.dust_to_gas_ratio}`,
        );
        const badge = modal.el.querySelector<HTMLElement>('[data-pd-bridge]')!;
        assert.ok(badge.textContent?.includes('Real Upstream'), `expected Real Upstream badge, got ${badge.textContent}`);

        // 3. Upload HDF5 invokes /api/toolkit-upload/inspect and clamps out-of-range metadata (z=99 -> 10, sfr=-50 -> 0.01)
        const hdf5Bytes = new Uint8Array([0x89, 0x48, 0x44, 0x46, 0x0d, 0x0a, 0x1a, 0x0a, 0x02, 0x00]);
        const file = new File([hdf5Bytes], 'snap_099.hdf5', { type: 'application/octet-stream' });
        await (modal as unknown as { handleUploadedFile: (f: File) => Promise<void> }).handleUploadedFile(file);
        assert.equal(inspectCalled, true, 'expected /api/toolkit-upload/inspect to be called for HDF5');
        const lastRun = [...seenRequests].reverse().find((r) => r.url.includes('/api/toolkits/powderday/run'));
        assert.equal(lastRun?.body?.redshift, 10.0, 'expected z=99 clamped to 10.0');
        assert.equal(lastRun?.body?.sfr_msun_yr, 0.01, 'expected sfr=-50 clamped to 0.01');

        // 4. Close restores focus safely via ModalFocusTrap
        modal.close();
        await new Promise((r) => setTimeout(r, 25));
        assert.equal(document.activeElement, opener, 'expected focus restored to opener');

        modal.destroy();
      } finally {
        HTMLCanvasElement.prototype.getContext = origGetContext;
        globalThis.fetch = origFetch;
      }
    });
  });
});
