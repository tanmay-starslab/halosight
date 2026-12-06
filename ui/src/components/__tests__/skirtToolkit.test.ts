import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  generateCanonicalDeckPreview,
  getToolkitById,
  normalizeToolkitId,
} from '../../lib/toolkitRegistry';
import { ModalFocusTrap } from '../../lib/modalFocusTrap';
import { withDom } from '../../test/domHarness';
import { SkirtToolkitModal } from '../SkirtToolkitModal';

const uiSrc = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

describe('SKIRT / RADMC-3D Toolkit Modal invariants', () => {
  it('registers skirtToolkit in main.ts, LabsHubModal.ts, and toolkitRegistry.ts with pop-out parity', () => {
    const mainTs = uiSrc('main.ts');
    const labsHub = uiSrc('data/labsHubCatalog.ts');

    assert.match(mainTs, /createLazyModal\(\s*'skirtToolkit'/);
    assert.match(mainTs, /import\('\.\/components\/SkirtToolkitModal'\)/);
    assert.match(mainTs, /onOpenSkirtToolkit:\s*\(\)\s*=>\s*openSkirtToolkit\(\)/);
    assert.match(mainTs, /case\s+'skirt-radmc3d-toolkit':/);
    assert.ok(
      !mainTs.includes('const dlToolkit'),
      'main.ts must not duplicate ?toolkit= routing outside workspaceRouter.getActiveToolkit()',
    );
    assert.match(labsHub, /id:\s*'skirt-radmc3d-toolkit'/);
    assert.match(labsHub, /actionKey:\s*'onOpenSkirtToolkit'/);

    const spec = getToolkitById('skirt');
    assert.ok(spec, 'skirt entry missing from toolkitRegistry');
    assert.equal(spec.supportsPopout, true);
    assert.equal(spec.deepLinkLabId, 'skirt-radmc3d-toolkit');
    assert.equal(normalizeToolkitId('skirt-radmc3d-toolkit'), 'skirt');
    assert.equal(normalizeToolkitId('radmc3d'), 'skirt');
    const deck = generateCanonicalDeckPreview(spec, { objectName: 'NGC891', inclinationDeg: 89 });
    assert.match(deck, /<skirt-simulation-hierarchy/);
    assert.match(deck, /89\.00 deg/);
  });

  it('meets WCAG 2.2 AA dialog, ModalFocusTrap Escape, focus-visible, and light-theme rules with zero forbidden tokens', () => {
    const src = uiSrc('components/SkirtToolkitModal.ts');

    assert.match(src, /role="dialog"/);
    assert.match(src, /aria-modal="true"/);
    assert.match(src, /role="tablist"/);
    assert.match(src, /new ModalFocusTrap\(this\.el,\s*\{\s*onEscape:/);
    assert.match(src, /:focus-visible/);
    assert.match(src, /tabindex="0"/);
    assert.match(src, /\[data-theme="light"\] \.skirt-card/);

    // Zero middle dots or bullet separators (U+00B7, U+2022)
    assert.equal(src.includes('\u00b7'), false, 'Found forbidden middle dot U+00B7');
    assert.equal(src.includes('\u2022'), false, 'Found forbidden bullet U+2022');

    // Zero raw LaTeX $...$ in canvas fillText() calls
    const fillTextCalls = src.match(/fillText\([^)]*\)/g) ?? [];
    for (const call of fillTextCalls) {
      assert.doesNotMatch(call, /\$[^$]+\$/, `Raw LaTeX in canvas fillText: ${call}`);
    }
  });

  it('wires POST /api/toolkits/skirt/run, AbortController teardown, preset fields, and exports', () => {
    const src = uiSrc('components/SkirtToolkitModal.ts');

    assert.match(src, /\/api\/toolkits\/skirt\/run/);
    assert.match(src, /new AbortController\(\)/);
    assert.match(src, /signal:\s*ctrl\.signal/);
    assert.match(src, /this\.abortCtrl\?\.abort\(\)/);
    assert.match(src, /log10_mdust_msun/);
    assert.match(src, /stellar_scale_height_kpc/);
    assert.match(src, /isSelect && ev\.type !== 'change'/);
    assert.match(src, /data-export-tab="ski"/);
    assert.match(src, /data-export-tab="radmc3d_inp"/);
    assert.match(src, /data-export-tab="run_py"/);
    assert.match(src, /data-export-tab="bibtex"/);
    assert.match(src, /data-role="engine-status"/);
    assert.match(src, /engine_status/);
    assert.match(src, /createRealDataBridgeBar/);
    assert.match(src, /resolveHonestEngineProvenance/);
    assert.match(src, /augmentScriptWithUpload/);
  });
});

function makeMockSkirtResponse(overrides: Record<string, unknown> = {}) {
  const n = 4;
  const grid = Array.from({ length: n * n }, (_, i) => (i + 1) * 0.5);
  return {
    preset: 'mw_spiral',
    dust_mix: 'themis',
    dust_mix_label: 'THEMIS (Jones+17)',
    inclination_deg: 60,
    log10_mstar_msun: 10.6,
    log10_mdust_msun: 7.85,
    sfr_msun_yr: 2.5,
    dust_to_metal_ratio: 0.3,
    scale_radius_kpc: 3.2,
    dust_scale_height_kpc: 0.22,
    stellar_scale_height_kpc: 0.55,
    dust_beta: 1.8,
    redshift: 0.01,
    optical_band_um: 0.55,
    alma_band_um: 870,
    tau_v_face_on: 1.2,
    tau_v_inclined: 2.1,
    a_v_mag: 0.85,
    a_v_face_on_mag: 0.45,
    a_v_edge_on_mag: 2.4,
    a_fuv_mag: 1.9,
    f_absorbed: 0.34,
    energy_balance_ratio: 1.0,
    t_dust_k: 22.5,
    l_bol_stellar_lsun: 4.0e10,
    l_ir_lsun: 1.36e10,
    v_band_scattered_fraction: 0.18,
    alma_flux_mjy: 42.0,
    sed: [
      {
        wavelength_um: 0.15,
        k_ext_ratio: 2.6,
        albedo: 0.4,
        intrinsic_stellar_lsun: 1e10,
        direct_stellar_lsun: 4e9,
        scattered_light_lsun: 5e8,
        attenuated_stellar_lsun: 4.5e9,
        dust_emission_lsun: 0,
        total_lsun: 4.5e9,
        total_flux_mjy: 12.0,
      },
      {
        wavelength_um: 100.0,
        k_ext_ratio: 0.01,
        albedo: 0.02,
        intrinsic_stellar_lsun: 1e6,
        direct_stellar_lsun: 1e6,
        scattered_light_lsun: 0,
        attenuated_stellar_lsun: 1e6,
        dust_emission_lsun: 1.2e10,
        total_lsun: 1.2e10,
        total_flux_mjy: 95.0,
      },
    ],
    inclination_curve: [
      { inclination_deg: 0, tau_v: 1.2, a_v_mag: 0.45, a_fuv_mag: 1.1, f_absorbed: 0.25 },
      { inclination_deg: 90, tau_v: 6.0, a_v_mag: 2.4, a_fuv_mag: 4.2, f_absorbed: 0.65 },
    ],
    map_size: n,
    fov_kpc: 25.6,
    optical_map: grid,
    optical_map_peak_mjy_sr: 8.0,
    alma_map: grid,
    alma_map_peak_mjy_sr: 4.0,
    tau_v_map: grid,
    tau_v_map_peak: 2.1,
    skirt_ski_xml: '<skirt-simulation-hierarchy/>',
    radmc3d_inp: 'nphot = 1000000\n',
    run_radmc3d_py: 'print("radmc3d")\n',
    bibtex: '@ARTICLE{Camps2020A&C....3100381C}',
    presets: [
      {
        id: 'mw_spiral',
        label: 'Milky Way Spiral (60°)',
        inclination_deg: 60,
        log10_mstar_msun: 10.6,
        sfr_msun_yr: 2.5,
        dust_to_metal_ratio: 0.3,
        log10_mdust_msun: 7.85,
        scale_radius_kpc: 3.2,
        dust_scale_height_kpc: 0.22,
        stellar_scale_height_kpc: 0.55,
        dust_mix: 'themis',
        dust_beta: 1.8,
        redshift: 0.01,
        alma_band_um: 870,
      },
      {
        id: 'edge_on_dust_lane',
        label: 'NGC 891 Edge-On Dust Lane (89°)',
        inclination_deg: 89,
        log10_mstar_msun: 10.75,
        sfr_msun_yr: 3.8,
        dust_to_metal_ratio: 0.35,
        log10_mdust_msun: 8.15,
        scale_radius_kpc: 4.1,
        dust_scale_height_kpc: 0.18,
        stellar_scale_height_kpc: 0.62,
        dust_mix: 'themis',
        dust_beta: 1.85,
        redshift: 0.002,
        alma_band_um: 870,
      },
    ],
    engine_status: {
      active_engine: 'native_rust',
      dual_engine_mode: 'native_plus_export',
      skirt_cli_detected: false,
      radmc3d_cli_detected: true,
      recommended_skirt_command: 'skirt halosight.ski',
      recommended_radmc3d_command: 'python3 run_radmc3d.py',
    },
    ...overrides,
  };
}

describe('SkirtToolkitModal happy-dom runtime, accessibility, and upstream wiring', () => {
  it('enforces aria-hidden ordering, focus restoration, Escape stacking, and keyboard-focusable code preview', async () => {
    await withDom(async () => {
      const origFetch = globalThis.fetch;
      let envCalls = 0;
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/api/envs')) {
          envCalls += 1;
          return new Response(JSON.stringify({ groups: [], uv_available: false }), { status: 200 });
        }
        return new Response(JSON.stringify(makeMockSkirtResponse()), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }) as typeof fetch;

      try {
        const opener = document.createElement('button');
        opener.textContent = 'Open SKIRT';
        document.body.appendChild(opener);
        opener.focus();

        const modal = new SkirtToolkitModal();
        document.body.appendChild(modal.el);

        // Closing while already closed must be a safe no-op
        modal.close({ silent: true });
        assert.equal(modal.isOpen(), false);
        assert.equal(document.activeElement, opener);

        modal.open();
        await new Promise((r) => setTimeout(r, 25));

        assert.equal(modal.isOpen(), true);
        assert.equal(modal.el.getAttribute('aria-hidden'), 'false');
        assert.ok(modal.el.contains(document.activeElement), 'Focus must move inside opened modal');

        // Scrollable code preview must be keyboard focusable
        const codePre = modal.el.querySelector<HTMLElement>('.skirt-code-pre');
        assert.ok(codePre);
        assert.equal(codePre.getAttribute('tabindex'), '0');
        assert.ok(codePre.getAttribute('aria-label'));

        // No /api/envs polling on open or export sub-tab clicks (envGroup is null)
        const radmcTab = modal.el.querySelector<HTMLButtonElement>('[data-export-tab="radmc3d_inp"]')!;
        radmcTab.click();
        const pyTab = modal.el.querySelector<HTMLButtonElement>('[data-export-tab="run_py"]')!;
        pyTab.click();
        assert.equal(envCalls, 0, 'SkirtToolkitModal must not spam GET /api/envs on open or tab clicks');

        // Topmost ModalFocusTrap stacking: a child dialog on top catches Escape first
        const childDialog = document.createElement('div');
        childDialog.setAttribute('tabindex', '-1');
        document.body.appendChild(childDialog);
        let childClosed = false;
        const childTrap = new ModalFocusTrap(childDialog, {
          onEscape: () => {
            childClosed = true;
            childTrap.deactivate();
          },
        });
        childTrap.activate();

        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        assert.equal(childClosed, true);
        assert.equal(modal.isOpen(), true, 'Parent modal must remain open when topmost child trap consumes Escape');

        // Next Escape closes the SKIRT modal and restores focus to opener
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        await new Promise((r) => setTimeout(r, 15));
        assert.equal(modal.isOpen(), false);
        assert.equal(modal.el.getAttribute('aria-hidden'), 'true');
        assert.equal(document.activeElement, opener);

        childTrap.destroy();
        modal.dispose();
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });

  it('syncs presets on control edits, applies redshift/stellar_scale_height/upload params, and delegates upstream RADMC-3D', async () => {
    await withDom(async () => {
      const origFetch = globalThis.fetch;
      const postedSkirtPayloads: Array<Record<string, unknown>> = [];
      let upstreamRtCalls = 0;
      let envCalls = 0;

      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/api/envs')) {
          envCalls += 1;
          return new Response(JSON.stringify({ groups: [], uv_available: false }), { status: 200 });
        }
        if (url.includes('/api/toolkits/skirt/run')) {
          if (init?.body) postedSkirtPayloads.push(JSON.parse(String(init.body)) as Record<string, unknown>);
          return new Response(JSON.stringify(makeMockSkirtResponse()), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url.includes('/api/upstream-rt/run')) {
          upstreamRtCalls += 1;
          return new Response(
            JSON.stringify({
              engine_mode: 'upstream',
              engine_label: 'radmc3d 2.0',
              summary: 'Executed RADMC-3D MCRT',
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.includes('/api/toolkit-upload/inspect')) {
          return new Response(
            JSON.stringify({
              upload_ref: 'up_ski_1',
              toolkit: 'skirt',
              filename: 'halosight.ski',
              format: 'skirt_ski',
              bytes: 512,
              sha256: 'abc123',
              inspection_engine: 'rust_text',
              summary: 'SKIRT_SKI (40 lines, 5 parameters detected)',
              detected_params: {
                inclination_deg: 75,
                redshift: 8.5, // must clamp to 6 matching backend
                n_photons: 2_500_000,
                scale_radius_kpc: 4.5,
                dust_scale_height_kpc: 0.3,
                stellar_scale_height_kpc: 0.75,
                dust_mix: 'zubko',
              },
              h5_groups: [],
              h5_datasets: [],
              fits_hdus: [],
              table_columns: [],
              row_count: 40,
              preview_lines: [],
              warnings: [],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response('{}', { status: 200 });
      }) as typeof fetch;

      try {
        const modal = new SkirtToolkitModal();
        document.body.appendChild(modal.el);
        modal.open();
        await new Promise((r) => setTimeout(r, 25));

        const presetSel = modal.el.querySelector<HTMLSelectElement>('[data-input="preset"]')!;
        const incSlider = modal.el.querySelector<HTMLInputElement>('[data-input="inclination_deg"]')!;
        const zSlider = modal.el.querySelector<HTMLInputElement>('[data-input="redshift"]')!;
        const zStarSlider = modal.el.querySelector<HTMLInputElement>('[data-input="stellar_scale_height_kpc"]')!;
        assert.ok(zSlider, 'redshift slider must exist');
        assert.ok(zStarSlider, 'stellar_scale_height_kpc slider must exist');
        assert.equal(zSlider.max, '6');

        // Select a preset, then edit inclination -> preset must switch to 'custom'
        presetSel.value = 'edge_on_dust_lane';
        presetSel.dispatchEvent(new Event('change', { bubbles: true }));
        await new Promise((r) => setTimeout(r, 25));
        assert.equal(presetSel.value, 'edge_on_dust_lane');

        incSlider.value = '42';
        incSlider.dispatchEvent(new Event('input', { bubbles: true }));
        assert.equal(presetSel.value, 'custom', 'Editing inclination must sync preset to custom');

        // Upload a .ski file -> applies inclination, clamped redshift (<= 6), n_photons, dust_mix
        const fileInput = modal.el.querySelector<HTMLInputElement>('[data-role="real-upload-input"]')!;
        const fakeFile = new File(['<skirt-simulation-hierarchy/>'], 'halosight.ski', { type: 'application/xml' });
        Object.defineProperty(fileInput, 'files', { value: [fakeFile], configurable: true });
        fileInput.dispatchEvent(new Event('change', { bubbles: true }));
        await new Promise((r) => setTimeout(r, 180));

        assert.equal(presetSel.value, 'custom');
        assert.equal(incSlider.value, '75');
        assert.equal(zSlider.value, '6', 'Uploaded redshift > 6 must clamp to 6 matching backend');
        assert.equal(zStarSlider.value, '0.75');
        const nphotSel = modal.el.querySelector<HTMLSelectElement>('[data-input="num_photons"]')!;
        assert.equal(nphotSel.value, '2500000');
        const lastPayload = postedSkirtPayloads[postedSkirtPayloads.length - 1];
        assert.equal(lastPayload.inclination_deg, 75);
        assert.equal(lastPayload.redshift, 6);
        assert.equal(lastPayload.num_photons, 2500000);
        assert.equal(lastPayload.dust_mix, 'zubko');

        // Run Upstream RADMC-3D button delegates to /api/upstream-rt/run and updates provenance pill
        const runUpstreamBtn = modal.el.querySelector<HTMLButtonElement>('[data-action="run-upstream-radmc3d"]')!;
        runUpstreamBtn.click();
        await new Promise((r) => setTimeout(r, 25));
        assert.equal(upstreamRtCalls, 1);
        const provPill = modal.el.querySelector<HTMLElement>('[data-role="honest-provenance"]')!;
        assert.equal(provPill.dataset.mode, 'upstream');
        assert.match(provPill.textContent ?? '', /Upstream/);

        assert.equal(envCalls, 0, 'No GET /api/envs calls should be triggered during slider drags or uploads');
        modal.dispose();
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });
});
