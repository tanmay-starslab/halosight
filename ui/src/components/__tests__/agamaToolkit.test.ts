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
  AGAMA_UPLOAD_ACCEPT,
  AgamaToolkitModal,
  convertNfwScaleMassToVirial,
  defaultAgamaRequest,
  formatAgamaProfileCsv,
  formatAgamaStarsCsv,
  resolveAgamaPresetRequest,
} from '../AgamaToolkitModal';
import { withDom } from '../../test/domHarness';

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

  it('supports user CSV/TSV/JSON/FITS upload, honest provenance with 1-click install, upstream execution, and CSV/JSON export', () => {
    assert.ok(!AGAMA_UPLOAD_ACCEPT.includes('.hdf5') && !AGAMA_UPLOAD_ACCEPT.includes('.h5'));
    const fc12 = Math.log(13) - 12 / 13;
    assert.ok(Math.abs(convertNfwScaleMassToVirial(1.1e12, 12.0) - 1.1e12 * fc12) < 1e-3);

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

  it('mounts in happy-dom: enforces WCAG tablist/focus-trap, exposes DPL/radial controls without empty-to-zero coercion, converts NFW mass for upstream, and updates KPIs', async () => {
    await withDom(async ({ document }) => {
      const opener = document.createElement('button');
      opener.textContent = 'Open Agama';
      document.body.appendChild(opener);
      opener.focus();

      const seenRequests: Array<{ url: string; body?: Record<string, unknown> }> = [];
      const makePreviewResp = () => ({
        preset_id: 'mw_mcmillan_qiso',
        df_kind: 'quasi_isothermal',
        n_iterations: 4,
        n_particles: 64,
        elapsed_ms: 4.2,
        summary: {
          total_baryonic_mass_msun: 6.4e10,
          total_model_mass_msun: 1.16e12,
          v_circ_solar_kms: 229.4,
          v_max_kms: 238.0,
          r_vmax_kpc: 9.5,
          sigma_r_solar_kms: 34.0,
          sigma_phi_solar_kms: 24.0,
          sigma_z_solar_kms: 19.0,
          median_j_r_kpc_kms: 18.0,
          median_j_z_kpc_kms: 5.0,
          median_j_phi_kpc_kms: 1850.0,
          mean_eccentricity: 0.12,
          staeckel_delta_solar_kpc: 3.1,
          converged: true,
          final_rel_potential_change: 1e-4,
          virial_ratio_2t_over_w: 1.01,
        },
        radial_profile: [
          {
            r_kpc: 0.5,
            v_circ_total_kms: 140,
            v_circ_bulge_kms: 110,
            v_circ_disk_kms: 60,
            v_circ_halo_kms: 55,
            v_mean_phi_kms: 120,
            sigma_r_kms: 65,
            sigma_phi_kms: 50,
            sigma_z_kms: 40,
            sigma_z_over_sigma_r: 0.61,
            beta_anisotropy: 0.3,
            rho_total_msun_kpc3: 1e9,
            sigma_surf_msun_kpc2: 1e8,
            phi_kms2: -2.2e5,
            omega_kms_kpc: 280,
            kappa_kms_kpc: 390,
            nu_kms_kpc: 520,
          },
          {
            r_kpc: 8.2,
            v_circ_total_kms: 229.4,
            v_circ_bulge_kms: 62,
            v_circ_disk_kms: 145,
            v_circ_halo_kms: 165,
            v_mean_phi_kms: 218,
            sigma_r_kms: 34,
            sigma_phi_kms: 24,
            sigma_z_kms: 19,
            sigma_z_over_sigma_r: 0.56,
            beta_anisotropy: 0.5,
            rho_total_msun_kpc3: 8e7,
            sigma_surf_msun_kpc2: 4e7,
            phi_kms2: -1.65e5,
            omega_kms_kpc: 28,
            kappa_kms_kpc: 38,
            nu_kms_kpc: 64,
          },
        ],
        iterations: [
          { iteration: 1, max_rel_potential_change: 0.08, max_rel_density_change: 0.1, total_mass_msun: 1.16e12, v_circ_solar_kms: 228, virial_ratio_2t_over_w: 1.03 },
          { iteration: 2, max_rel_potential_change: 0.005, max_rel_density_change: 0.01, total_mass_msun: 1.16e12, v_circ_solar_kms: 229.4, virial_ratio_2t_over_w: 1.01 },
        ],
        particles: [
          {
            id: 0,
            component: 'disk',
            r_kpc: 8.2,
            z_kpc: 0.12,
            phi_rad: 0.5,
            v_r_kms: 10,
            v_phi_kms: 225,
            v_z_kms: -6,
            j_r_kpc_kms: 18,
            j_z_kpc_kms: 5,
            j_phi_kpc_kms: 1845,
            omega_r_kms_kpc: 38,
            omega_z_kms_kpc: 64,
            omega_phi_kms_kpc: 28,
            energy_kms2: -1.35e5,
            r_peri_kpc: 7.5,
            r_apo_kpc: 9.0,
            z_max_kpc: 0.25,
            eccentricity: 0.09,
            log10_f_j: -6.2,
          },
        ],
        run_agama_py: 'import agama\n',
        bibtex: '@article{Vasiliev2019Agama}',
      });

      const origFetch = globalThis.fetch;
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const parsedBody =
          typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : undefined;
        seenRequests.push({ url, body: parsedBody });

        if (url.includes('/api/toolkits/agama/status')) {
          return new Response(
            JSON.stringify({
              native_engine: 'HaloSight Native Rust Agama Engine',
              native_available: true,
              python_version: '3.12.7',
              agama_available: true,
              agama_version: '1.0.8',
              numpy_available: true,
              numpy_version: '2.1.0',
              scipy_available: true,
              scipy_version: '1.14.0',
              external_bridge_ready: true,
              install_command: 'pip install agama numpy scipy',
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.includes('/api/toolkits/agama/run')) {
          return new Response(JSON.stringify(makePreviewResp()), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url.includes('/api/upstream-dynamics/run')) {
          return new Response(
            JSON.stringify({
              engine_mode: 'upstream',
              engine_used: 'agama',
              upstream_version: '1.0.9',
              potential_profile: [
                { r_kpc: 1.0, v_circ_kms: 180.0, phi_kms2: -2.0e5 },
                { r_kpc: 8.2, v_circ_kms: 234.6, phi_kms2: -1.6e5 },
              ],
              orbits: [
                {
                  label: 'solar_orbit',
                  x_kpc: [8.2, 7.8, 8.1],
                  y_kpc: [0.0, 2.0, 4.0],
                  z_kpc: [0.02, 0.15, -0.1],
                },
              ],
              actions: [
                {
                  label: 'solar_orbit',
                  j_r_kpc_kms: 31.4,
                  j_z_kpc_kms: 8.7,
                  l_z_kpc_kms: 1910.0,
                },
              ],
              summary: {
                v_circ_solar_kms: 234.6,
                n_orbits: 1,
                max_energy_drift_rel: 2.4e-7,
                median_jr_kpc_kms: 31.4,
                median_lz_kpc_kms: 1910.0,
              },
              reproducible_script: 'import agama\n# upstream\n',
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response(JSON.stringify({ error: 'unexpected url' }), { status: 404 });
      }) as typeof fetch;

      try {
        const modal = new AgamaToolkitModal();
        document.body.appendChild(modal.el);

        await modal.open();
        assert.equal(modal.el.getAttribute('aria-hidden'), 'false');

        // Verify all 7 previously missing DPL & radial controls exist
        for (const field of [
          'r_sigma_kpc',
          'dpl_slope_in',
          'dpl_slope_out',
          'dpl_j0_kpc_kms',
          'r_min_kpc',
          'r_max_kpc',
          'n_radial',
        ]) {
          assert.ok(
            modal.el.querySelector(`[data-field="${field}"]`),
            `Missing sidebar input for ${field}`,
          );
        }

        // Verify halo_mass_1e12 min matches Rust 1e7 Msun lower bound
        const haloMin = modal.el.querySelector<HTMLInputElement>('[data-field="halo_mass_1e12"]')?.min;
        assert.equal(Number(haloMin), 1e-5);

        // Verify WCAG tablist/tabpanel attributes & roving tabindex
        const tabs = Array.from(modal.el.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
        assert.equal(tabs.length, 4);
        assert.equal(tabs[0].getAttribute('tabindex'), '0');
        assert.equal(tabs[1].getAttribute('tabindex'), '-1');
        assert.equal(tabs[0].getAttribute('aria-controls'), 'hs-agama-tabpanel');
        const tabpanel = modal.el.querySelector<HTMLElement>('#hs-agama-tabpanel');
        assert.ok(tabpanel);
        assert.equal(tabpanel.getAttribute('role'), 'tabpanel');
        assert.equal(tabpanel.getAttribute('aria-labelledby'), 'hs-agama-tab-actions');

        // Clicking rotation tab updates roving tabindex + aria-labelledby
        tabs[1].click();
        assert.equal(tabs[0].getAttribute('tabindex'), '-1');
        assert.equal(tabs[1].getAttribute('tabindex'), '0');
        assert.equal(tabs[1].getAttribute('aria-selected'), 'true');
        assert.equal(tabpanel.getAttribute('aria-labelledby'), 'hs-agama-tab-rotation');

        // Clearing an input to "" must NOT coerce to 0
        const iterInput = modal.el.querySelector<HTMLInputElement>('[data-field="n_iterations"]')!;
        iterInput.value = '';
        modal.el.querySelector<HTMLButtonElement>('[data-action="run"]')!.click();
        await new Promise((r) => setTimeout(r, 15));
        const lastRun = [...seenRequests].reverse().find((r) => r.url.includes('/api/toolkits/agama/run'));
        assert.ok(lastRun?.body);
        assert.equal(lastRun.body.n_iterations, 6);

        // Run Upstream must convert NFW M_h -> M_vir, read upstream_version, and update KPIs
        const upBtn = modal.el.querySelector<HTMLButtonElement>('[data-action="run-upstream"]')!;
        upBtn.click();
        await new Promise((r) => setTimeout(r, 20));
        const upReq = seenRequests.find((r) => r.url.includes('/api/upstream-dynamics/run'));
        assert.ok(upReq?.body, 'Expected POST /api/upstream-dynamics/run');
        const comps = upReq.body.potential_components as Array<Record<string, unknown>>;
        const haloComp = comps.find((c) => c.kind === 'nfw');
        assert.ok(haloComp);
        const expectedMvir = convertNfwScaleMassToVirial(1.1e12, 12.0);
        assert.ok(
          Math.abs(Number(haloComp.mass_msun) - expectedMvir) / expectedMvir < 1e-6,
          `Expected NFW M_vir=${expectedMvir}, got ${haloComp.mass_msun}`,
        );

        const badgeText = modal.el.querySelector('[data-slot="bridge-badge"]')?.textContent ?? '';
        assert.match(badgeText, /Real Upstream \(agama v1\.0\.9\)/);
        assert.equal(modal.el.querySelector('[data-kpi="vc_solar"]')?.textContent, '234.6 km/s');
        assert.equal(modal.el.querySelector('[data-kpi="actions"]')?.textContent, '31.4 / 8.7 kpc km/s');
        assert.match(modal.el.querySelector('[data-kpi="ellipsoid"]')?.textContent ?? '', /Upstream Actions/);

        // Close restores focus to opener via ModalFocusTrap (rAF-scheduled)
        modal.close({ silent: true });
        assert.equal(modal.el.getAttribute('aria-hidden'), 'true');
        await new Promise((r) => setTimeout(r, 25));
        assert.ok(document.activeElement === opener, 'Expected ModalFocusTrap to restore focus to opener');

        modal.dispose();
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });
});
