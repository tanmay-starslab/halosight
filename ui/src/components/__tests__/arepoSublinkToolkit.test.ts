import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  ArepoSublinkToolkitModal,
  PRESET_DEFAULTS,
  fmtFixed,
  fmtPct,
  fmtSciHtml,
  isValidArepoPreset,
  type ArepoSublinkPresetId,
  type ArepoSublinkResponse,
} from '../ArepoSublinkToolkitModal';
import { LABS_HUB_CATALOG } from '../LabsHubModal';
import { withDom } from '../../test/domHarness';

const src = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

function makeMockArepoResponse(presetId = 'tng50_mw_analog'): ArepoSublinkResponse {
  return {
    preset_id: presetId,
    preset_label: 'TNG50-1 Milky Way Analog',
    run_name: 'TNG50_1_MW_Analog',
    z_final: 0.0,
    z_start: 4.0,
    summary: {
      r200_kpc: 215.4,
      v200_km_s: 158.2,
      median_cell_radius_ism_pc: 112.0,
      median_cell_radius_cgm_kpc: 3.45,
      min_dt_cfl_myr: 0.14,
      galilean_speedup_factor: 4.2,
      mdot_edd_msun_yr: 0.62,
      chi_threshold_now: 0.00016,
      active_feedback_mode: 'thermal',
      e_therm_total_erg: 3.1e60,
      e_kin_total_erg: 1.2e58,
      e_bind_halo_erg: 4.7e58,
      kinetic_to_binding_ratio: 0.25,
      is_quenched: false,
      quenching_redshift: null,
      f_exsitu_final: 0.18,
      m_insitu_final_msun: 3.66e10,
      m_exsitu_final_msun: 8.04e9,
      f_gas_final: 0.14,
      log10_ssfr_final_yr: -10.1,
      major_mergers: 1,
      minor_mergers: 3,
      mass_fraction_sum: 1.0,
      volume_fraction_sum: 1.0,
    },
    voronoi_bins: [
      {
        log10_nh_cm3: -5.5,
        cell_radius_kpc: 8.2,
        cell_volume_kpc3: 2300.0,
        face_area_kpc2: 840.0,
        mass_fraction: 0.2,
        volume_fraction: 0.7,
        dt_cfl_myr: 2.1,
        dt_eulerian_myr: 0.5,
        is_star_forming: false,
      },
      {
        log10_nh_cm3: -1.0,
        cell_radius_kpc: 0.45,
        cell_volume_kpc3: 0.38,
        face_area_kpc2: 2.5,
        mass_fraction: 0.5,
        volume_fraction: 0.25,
        dt_cfl_myr: 0.4,
        dt_eulerian_myr: 0.1,
        is_star_forming: false,
      },
      {
        log10_nh_cm3: 2.5,
        cell_radius_kpc: 0.08,
        cell_volume_kpc3: 0.002,
        face_area_kpc2: 0.08,
        mass_fraction: 0.3,
        volume_fraction: 0.05,
        dt_cfl_myr: 0.14,
        dt_eulerian_myr: 0.03,
        is_star_forming: true,
      },
    ],
    mpb_track: [
      {
        snapshot: 0,
        subfind_id: 10000,
        redshift: 4.0,
        lookback_time_gyr: 12.1,
        log10_m200_msun: 11.1,
        log10_mstar_msun: 9.2,
        m_insitu_msun: 1.5e9,
        m_exsitu_msun: 8e7,
        f_exsitu: 0.05,
        f_gas: 0.45,
        log10_ssfr_yr: -8.9,
        log10_mbh_msun: 5.8,
        f_edd: 0.15,
        chi_threshold: 1e-6,
        feedback_mode: 'thermal',
        e_therm_cum_erg: 1e59,
        e_kin_cum_erg: 1e52,
        e_bind_erg: 5e57,
      },
      {
        snapshot: 39,
        subfind_id: 10117,
        redshift: 0.0,
        lookback_time_gyr: 0.0,
        log10_m200_msun: 12.1,
        log10_mstar_msun: 10.65,
        m_insitu_msun: 3.66e10,
        m_exsitu_msun: 8.04e9,
        f_exsitu: 0.18,
        f_gas: 0.14,
        log10_ssfr_yr: -10.1,
        log10_mbh_msun: 7.45,
        f_edd: 0.012,
        chi_threshold: 0.00016,
        feedback_mode: 'thermal',
        e_therm_cum_erg: 3.1e60,
        e_kin_cum_erg: 1.2e58,
        e_bind_erg: 4.7e58,
      },
    ],
    mergers: [
      {
        snapshot: 18,
        redshift: 1.45,
        lookback_time_gyr: 9.2,
        mass_ratio: 0.38,
        merger_class: 'major',
        secondary_log10_mstar: 9.85,
        delta_m_exsitu_msun: 5.2e9,
      },
    ],
    param_arepo_txt: 'BoxSize                                    35000.0\nReferenceGasPartMass                       5.757900e-06\n',
    run_sublink_py: 'import illustris_python as il\nSNAP_NUM = 99\n',
    bibtex: '@article{Springel2010}\n',
  };
}

describe('ArepoSublinkToolkitModal presets, formatting, WCAG, and registration', () => {
  it('defines finite, physically valid defaults for all 5 IllustrisTNG presets', () => {
    const expectedPresets: ArepoSublinkPresetId[] = [
      'tng50_mw_analog',
      'tng100_quenched_elliptical',
      'tng300_bcg_cluster',
      'tng50_highz_starburst',
      'tng50_dwarf_disk',
    ];

    for (const id of expectedPresets) {
      assert.equal(isValidArepoPreset(id), true);
      const p = PRESET_DEFAULTS[id];
      assert.ok(p, `Missing preset ${id}`);
      assert.equal(p.preset, id);
      assert.ok(Number.isFinite(p.log10M200) && p.log10M200 >= 10 && p.log10M200 <= 15);
      assert.ok(Number.isFinite(p.log10Mstar) && p.log10Mstar < p.log10M200);
      assert.ok(Number.isFinite(p.log10Mbh) && p.log10Mbh >= 5 && p.log10Mbh <= 10.5);
      assert.ok(Number.isFinite(p.courantFac) && p.courantFac > 0 && p.courantFac < 1);
      assert.ok(Number.isFinite(p.epsKinMax) && p.epsKinMax > 0 && p.epsKinMax <= 0.5);
      assert.ok(p.numSnapshots >= 16 && p.numSnapshots <= 100);
      assert.ok(p.numDensityBins >= 16 && p.numDensityBins <= 80);
    }
    assert.equal(isValidArepoPreset('unknown_preset'), false);
    assert.equal(isValidArepoPreset(null), false);
  });

  it('formats KPIs safely for finite and non-finite inputs', () => {
    assert.equal(fmtSciHtml(2.5e60), '2.50 × 10<sup>60</sup>');
    assert.equal(fmtSciHtml(0), '0');
    assert.equal(fmtSciHtml(-10), '0');
    assert.equal(fmtSciHtml(Number.NaN), '0');
    assert.equal(fmtSciHtml(Number.POSITIVE_INFINITY), '0');

    assert.equal(fmtFixed(12.345, 2, ' kpc'), '12.35 kpc');
    assert.equal(fmtFixed(Number.NaN, 2), '--');
    assert.equal(fmtFixed(Number.POSITIVE_INFINITY, 2), '--');

    assert.equal(fmtPct(0.523, 1), '52.3%');
    assert.equal(fmtPct(Number.NaN, 1), '--');
  });

  it('enforces WCAG 2.2 AA dialog, ModalFocusTrap, roving tablist, AbortController, and zero forbidden glyphs', () => {
    const modalSrc = src('components/ArepoSublinkToolkitModal.ts');
    assert.match(modalSrc, /role="dialog"/);
    assert.match(modalSrc, /aria-modal="true"/);
    assert.match(modalSrc, /role="tablist"/);
    assert.match(modalSrc, /role="tabpanel"/);
    assert.match(modalSrc, /aria-controls="arepo-export-panel"/);
    assert.match(modalSrc, /bindRovingTablist/);
    assert.match(modalSrc, /new ModalFocusTrap/);
    assert.match(modalSrc, /\/api\/toolkits\/arepo-sublink\/run/);
    assert.match(modalSrc, /\/api\/toolkits\/arepo-sublink\/status/);
    assert.match(modalSrc, /\/api\/upstream\/run/);
    assert.match(modalSrc, /new AbortController\(\)/);
    assert.match(modalSrc, /this\.runAbort\?\.abort\(\)/);
    assert.match(modalSrc, /this\.statusAbort\?\.abort\(\)/);
    assert.match(modalSrc, /this\.params\.preset = null/);
    assert.ok(!modalSrc.includes('\u00b7'), 'Must not contain middle dot U+00B7');
    assert.ok(!modalSrc.includes('\u2022'), 'Must not contain bullet U+2022');
    assert.match(modalSrc, /createRealDataBridgeBar/);
    assert.match(modalSrc, /resolveHonestEngineProvenance/);
    assert.match(modalSrc, /augmentScriptWithUpload/);
    assert.match(modalSrc, /Analytical Preview/);
  });

  it('is registered in LABS_HUB_CATALOG, toolkitRegistry (?toolkit=arepo-sublink), and main.ts deep links', () => {
    const entry = LABS_HUB_CATALOG.find((item) => item.id === 'arepo-sublink-toolkit');
    assert.ok(entry, 'arepo-sublink-toolkit entry missing from LABS_HUB_CATALOG');
    assert.equal(entry.actionKey, 'onOpenArepoSublinkToolkit');

    const registrySrc = src('lib/toolkitRegistry.ts');
    assert.match(registrySrc, /id:\s*'arepo-sublink'/);
    assert.match(registrySrc, /deepLinkLabId:\s*'arepo-sublink-toolkit'/);

    const mainSrc = src('main.ts');
    assert.match(mainSrc, /createLazyModal\(\s*'arepoSublinkToolkit'/);
    assert.match(mainSrc, /onOpenArepoSublinkToolkit:\s*\(\)\s*=>\s*openArepoSublinkToolkit\(\)/);
    assert.match(mainSrc, /case 'arepo-sublink-toolkit':/);
  });

  it('exercises happy-dom modal lifecycle, all 18 request params, WCAG export tabpanel, upstream runner, and canvas axis ticks', async () => {
    await withDom(async () => {
      const drawnTexts: string[] = [];
      const mockCtx = {
        setTransform: () => {},
        fillRect: () => {},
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
        fillText: (txt: string) => {
          drawnTexts.push(String(txt));
        },
        fillStyle: '',
        strokeStyle: '',
        lineWidth: 1,
        font: '',
        textAlign: 'left',
        textBaseline: 'alphabetic',
      };

      const origGetContext = HTMLCanvasElement.prototype.getContext;
      (HTMLCanvasElement.prototype as unknown as { getContext: () => unknown }).getContext = () => mockCtx;

      const runPayloads: Array<Record<string, unknown>> = [];
      const upstreamPayloads: Array<Record<string, unknown>> = [];
      const origFetch = globalThis.fetch;
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/api/toolkits/arepo-sublink/status')) {
          return new Response(
            JSON.stringify({
              toolkit: 'arepo-sublink',
              native_engine: 'cgs-core::arepo_sublink_toolkit',
              native_available: true,
              arepo_available: false,
              arepo_version: null,
              illustris_python_available: true,
              illustris_python_version: '1.1.1',
              external_available: true,
              default_engine: 'native_rust',
              export_formats: ['param_arepo.txt', 'run_sublink.py', 'bibtex'],
              message: 'ok',
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        if (url.includes('/api/toolkits/arepo-sublink/run')) {
          runPayloads.push(JSON.parse(String(init?.body ?? '{}')));
          return new Response(JSON.stringify(makeMockArepoResponse()), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        if (url.includes('/api/upstream/run')) {
          upstreamPayloads.push(JSON.parse(String(init?.body ?? '{}')));
          return new Response(
            JSON.stringify({ job_id: 'job-tng-1', status: 'succeeded', result: { BoxSize: 35000.0 } }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        if (url.includes('/api/envs')) {
          return new Response(
            JSON.stringify({
              uv: { available: true },
              groups: [{ id: 'cgm', state: 'ready', locked_packages: 137 }],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
      }) as typeof fetch;

      const triggerBtn = document.createElement('button');
      triggerBtn.textContent = 'Open AREPO';
      document.body.appendChild(triggerBtn);
      triggerBtn.focus();

      const modal = new ArepoSublinkToolkitModal();
      try {
        modal.open();
        assert.equal(modal.isOpen(), true);
        assert.equal(modal.el.getAttribute('aria-hidden'), 'false');

        // Let initial async status + run resolve
        await new Promise((r) => setTimeout(r, 30));

        // Verify all 18 request parameters exist in the /run payload
        assert.ok(runPayloads.length >= 1, 'Expected initial /run request');
        const payload = runPayloads[0];
        for (const key of [
          'preset',
          'run_name',
          'z_final',
          'z_start',
          'log10_m200_msun',
          'log10_mstar_msun',
          'log10_mbh_msun',
          'target_gas_mass_msun',
          'courant_fac',
          'mesh_regularization',
          'chi_0',
          'chi_beta',
          'eps_kin_max',
          'f_edd_now',
          'major_merger_count',
          'minor_merger_count',
          'num_snapshots',
          'num_density_bins',
        ]) {
          assert.ok(key in payload, `Missing request parameter '${key}' in /run payload`);
        }

        // Verify UI controls exist for all 7 previously missing parameters
        for (const p of ['runName', 'zFinal', 'zStart', 'chi0', 'chiBeta', 'numSnapshots', 'numDensityBins']) {
          assert.ok(
            modal.el.querySelector(`[data-param="${p}"]`),
            `Missing UI control for parameter ${p}`,
          );
        }

        // Verify WCAG export tabpanel wiring and switching
        const codePre = modal.el.querySelector<HTMLElement>('[data-role="code-preview"]')!;
        assert.equal(codePre.getAttribute('role'), 'tabpanel');
        assert.equal(codePre.getAttribute('aria-labelledby'), 'arepo-export-tab-param');
        const sublinkTab = modal.el.querySelector<HTMLButtonElement>('#arepo-export-tab-sublink')!;
        assert.equal(sublinkTab.getAttribute('aria-controls'), 'arepo-export-panel');
        sublinkTab.click();
        assert.equal(codePre.getAttribute('aria-labelledby'), 'arepo-export-tab-sublink');
        assert.match(codePre.textContent ?? '', /SNAP_NUM = 99/);

        // Verify canvas axis labels & ticks are drawn across all 3 tabs
        assert.ok(drawnTexts.some((t) => t.includes('Mass / Volume Fraction')));
        assert.ok(drawnTexts.some((t) => t.includes('log10(R_cell / kpc)')));
        assert.ok(drawnTexts.some((t) => t.includes('n_H,SF = 0.106')));

        modal.el.querySelector<HTMLButtonElement>('#arepo-tab-smbh')!.click();
        assert.ok(drawnTexts.some((t) => t.includes('log10(E / erg)')));
        assert.ok(drawnTexts.some((t) => t.includes('Gas Fraction f_gas')));

        modal.el.querySelector<HTMLButtonElement>('#arepo-tab-merger')!.click();
        assert.ok(drawnTexts.some((t) => t.includes('log10(M / Msun)')));
        assert.ok(drawnTexts.some((t) => t.includes('Ex-Situ Fraction f_exsitu')));

        // Verify upstream illustris_python runner invokes POST /api/upstream/run and promotes provenance
        const basePathInput = modal.el.querySelector<HTMLInputElement>('[data-role="upstream-basepath"]')!;
        basePathInput.value = '/data/TNG50-1/output';
        modal.el.querySelector<HTMLButtonElement>('[data-action="run-upstream-illustris"]')!.click();
        await new Promise((r) => setTimeout(r, 30));
        assert.equal(upstreamPayloads.length, 1);
        assert.equal(upstreamPayloads[0].module, 'illustris_python.groupcat');
        assert.equal(upstreamPayloads[0].method, 'loadHeader');
        const provPill = modal.el.querySelector<HTMLElement>('[data-role="honest-provenance"]')!;
        assert.equal(provPill.dataset.mode, 'upstream');

        // Verify close() restores aria-hidden and closes modal cleanly
        modal.close();
        assert.equal(modal.isOpen(), false);
        assert.equal(modal.el.getAttribute('aria-hidden'), 'true');
      } finally {
        modal.destroy();
        triggerBtn.remove();
        globalThis.fetch = origFetch;
        (HTMLCanvasElement.prototype as unknown as { getContext: typeof origGetContext }).getContext =
          origGetContext;
      }
    });
  });
});
