import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  ENZO_PRESET_DEFAULTS,
  EnzoGrackleToolkitModal,
  fmtFinite,
  fmtLengthPc,
  fmtSciHtml,
  resolveEnzoPresetId,
  type EnzoGracklePresetId,
  type EnzoGrackleResponse,
} from '../EnzoGrackleToolkitModal';
import { withDom } from '../../test/domHarness';
import { LABS_HUB_CATALOG } from '../LabsHubModal';

const src = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

describe('EnzoGrackleToolkitModal presets, formatting, WCAG 2.2 AA, and registration', () => {
  it('defines finite, physically valid defaults for all 5 Enzo/Grackle presets', () => {
    const expectedPresets: EnzoGracklePresetId[] = [
      'pop3_minihalo',
      'dcbh_lw_halo',
      'first_galaxy_enriched',
      'cgm_milky_way_amr',
      'cluster_cool_core',
    ];

    for (const id of expectedPresets) {
      const p = ENZO_PRESET_DEFAULTS[id];
      assert.ok(p, `Missing preset ${id}`);
      assert.equal(p.preset, id);
      assert.ok(Number.isFinite(p.redshift) && p.redshift >= 0 && p.redshift <= 30);
      assert.ok(Number.isFinite(p.log10ZSolar) && p.log10ZSolar >= -6 && p.log10ZSolar <= 0.5);
      assert.ok(Number.isFinite(p.log10NhCm3) && p.log10NhCm3 >= -6 && p.log10NhCm3 <= 8);
      assert.ok(Number.isFinite(p.temperatureK) && p.temperatureK >= 10 && p.temperatureK <= 1e8);
      assert.ok(Number.isFinite(p.j21Lw) && p.j21Lw >= 0);
      assert.ok(Number.isFinite(p.boxSizeMpcH) && p.boxSizeMpcH > 0);
      assert.ok(p.maxAmrLevel >= 0 && p.maxAmrLevel <= 24);
      assert.ok(p.jeansRefinementCells >= 4);
      assert.ok(
        p.primordialChemistry === 1 || p.primordialChemistry === 2,
        `Preset ${id} must use supported primordialChemistry mode 1 or 2`,
      );
    }

    assert.equal(resolveEnzoPresetId('pop3_minihalo'), 'pop3_minihalo');
    assert.equal(resolveEnzoPresetId('dcbh'), 'dcbh_lw_halo');
    assert.equal(resolveEnzoPresetId('unknown_preset'), null);
  });

  it('formats scientific values, finite numbers, and physical lengths safely', () => {
    assert.equal(fmtSciHtml(2.5e3, 1), '2.5 × 10<sup>3</sup>');
    assert.equal(fmtSciHtml(0), '0');
    assert.equal(fmtSciHtml(Number.NaN), '0');
    assert.equal(fmtSciHtml(Number.POSITIVE_INFINITY), '0');

    assert.equal(fmtFinite(198.4, 0, 'K'), '198 K');
    assert.equal(fmtFinite(Number.NaN, 1), '--');
    assert.equal(fmtFinite(Number.POSITIVE_INFINITY, 1), '--');

    assert.equal(fmtLengthPc(2.5e6), '2.50 Mpc');
    assert.equal(fmtLengthPc(4.2e3), '4.20 kpc');
    assert.equal(fmtLengthPc(12.5), '12.50 pc');
    assert.equal(fmtLengthPc(0.05), '50.00 mpc');
    assert.equal(fmtLengthPc(Number.NaN), '--');
  });

  it('satisfies WCAG 2.2 AA dialog/tablist invariants, AbortController, and zero forbidden glyphs', () => {
    const modalSrc = src('components/EnzoGrackleToolkitModal.ts');
    assert.match(modalSrc, /role="dialog"/);
    assert.match(modalSrc, /aria-modal="true"/);
    assert.match(modalSrc, /role="tablist"/);
    assert.match(modalSrc, /bindRovingTablist/);
    assert.match(modalSrc, /syncRovingTablistState/);
    assert.match(modalSrc, /ModalFocusTrap/);
    assert.match(modalSrc, /\/api\/toolkits\/enzo-grackle\/run/);
    assert.match(modalSrc, /\/api\/toolkits\/enzo-grackle\/status/);
    assert.match(modalSrc, /new AbortController\(\)/);
    assert.match(modalSrc, /this\.runAbort\?\.abort\(\)/);
    assert.match(modalSrc, /this\.statusAbort\?\.abort\(\)/);
    assert.match(modalSrc, /destroy\(\): void/);
    assert.match(modalSrc, /this\.params\.preset = null/);
    assert.ok(
      !modalSrc.includes('<option value="3">'),
      'Chemistry selector must not offer unsupported primordial_chemistry=3 (12-species)',
    );
    assert.ok(!modalSrc.includes('\u00b7'), 'Must not contain middle dot U+00B7');
    assert.ok(!modalSrc.includes('\u2022'), 'Must not contain bullet U+2022');
  });

  it('is registered in LABS_HUB_CATALOG, toolkitRegistry, and main.ts deep links', () => {
    const entry = LABS_HUB_CATALOG.find((item) => item.id === 'enzo-grackle-toolkit');
    assert.ok(entry, 'enzo-grackle-toolkit entry missing from LABS_HUB_CATALOG');
    assert.equal(entry.actionKey, 'onOpenEnzoGrackleToolkit');

    const registrySrc = src('lib/toolkitRegistry.ts');
    assert.match(registrySrc, /id:\s*'enzo-grackle'/);
    assert.match(registrySrc, /deepLinkLabId:\s*'enzo-grackle-toolkit'/);

    const mainSrc = src('main.ts');
    assert.match(mainSrc, /createLazyModal\(\s*'enzoGrackleToolkit'/);
    assert.match(mainSrc, /onOpenEnzoGrackleToolkit:\s*\(\)\s*=>\s*openEnzoGrackleToolkit\(\)/);
    assert.match(mainSrc, /case 'enzo-grackle-toolkit':/);
  });

  it('exposes all 18 parameters, selectable J21=1.0..1e5, WCAG 2.2 AA lifecycle, canvas clip, and McmcSimRealToolsBar wiring in happy-dom', async () => {
    const buildMockResponse = (presetId: string | null, tempK: number, collapseStartK: number): EnzoGrackleResponse => ({
      preset_id: presetId,
      preset_label: presetId ?? 'Custom Enzo / Grackle Configuration',
      run_name: 'test_run',
      redshift: 10,
      log10_z_solar: -2,
      log10_nh_cm3: 1,
      temperature_k: tempK,
      j21_lw: 1.0,
      uv_background: true,
      primordial_chemistry: 2,
      metal_cooling: true,
      species_at_ref: {
        x_e: 1e-4,
        x_hi: 0.99,
        x_hii: 1e-4,
        x_hei: 0.078,
        x_heii: 1e-6,
        x_heiii: 0,
        x_hm: 1e-10,
        x_h2: 1e-3,
        x_h2p: 1e-11,
        mu: 1.22,
        gamma_eff: 1.66,
      },
      summary: {
        t_cmb_k: 30.0,
        reference_mu: 1.22,
        reference_lambda_total: 1e-24,
        reference_gamma_heating: 1e-26,
        reference_lambda_net: 9.9e-25,
        reference_t_cool_myr: 2.5,
        reference_t_ff_myr: 15.0,
        reference_jeans_mass_msun: 1e5,
        reference_jeans_length_pc: 12.0,
        collapse_t_min_k: 210.0,
        collapse_loiter_nh_cm3: 1e4,
        collapse_loiter_jeans_mass_msun: 500.0,
        collapse_regime: 'Pop III H2 Loitering Minihalo',
        finest_dx_physical_pc: 0.02,
        root_dm_mass_msun: 1e5,
        root_baryon_mass_msun: 1.5e4,
        dynamic_range: 16384,
        truelove_safe_levels: 14,
      },
      cooling_curve: [
        {
          temperature_k: 100,
          log10_t_k: 2.0,
          lambda_h_he_atomic: 1e-30,
          lambda_h2: 1e-26,
          lambda_compton: 1e-27,
          lambda_metals: 1e-26,
          lambda_total: 1.1e-25,
          gamma_heating: 1e-27,
          lambda_net: 1.09e-25,
          t_cool_myr: 5.0,
          mu: 1.22,
          x_h2: 1e-3,
          x_e: 1e-4,
        },
        {
          temperature_k: 1e5,
          log10_t_k: 5.0,
          lambda_h_he_atomic: 5e-22,
          lambda_h2: 0,
          lambda_compton: 1e-25,
          lambda_metals: 1e-21,
          lambda_total: 1.5e-21,
          gamma_heating: 1e-27,
          lambda_net: 1.5e-21,
          t_cool_myr: 0.1,
          mu: 0.6,
          x_h2: 0,
          x_e: 1.1,
        },
      ],
      collapse_track: [
        {
          log10_nh_cm3: 0,
          nh_cm3: 1,
          temperature_k: collapseStartK,
          h2_fraction: 1e-4,
          e_fraction: 1e-4,
          mu: 1.22,
          jeans_mass_msun: 1e5,
          jeans_length_pc: 10,
          t_ff_myr: 40,
          t_cool_myr: 5,
          cool_to_ff_ratio: 0.125,
          dominant_coolant: 'H2',
        },
        {
          log10_nh_cm3: 4,
          nh_cm3: 1e4,
          temperature_k: 210,
          h2_fraction: 1e-3,
          e_fraction: 1e-6,
          mu: 1.22,
          jeans_mass_msun: 500,
          jeans_length_pc: 0.5,
          t_ff_myr: 0.4,
          t_cool_myr: 0.2,
          cool_to_ff_ratio: 0.5,
          dominant_coolant: 'H2',
        },
      ],
      amr_levels: [
        {
          level: 0,
          effective_grid_dim: 128,
          dx_comoving_kpc: 15,
          dx_physical_pc: 1400,
          overdensity_threshold: 1,
          baryon_nh_cm3: 1e-2,
          jeans_cells_at_ref_t: 20,
          truelove_safe: true,
          target_jeans_met: true,
          cfl_dt_kyr: 100,
        },
      ],
      enzo_param: 'ProblemType = 30\nLWbackground_intensity = 1.000\n',
      run_grackle_py: 'chem.H2_self_shielding = 3\n',
      bibtex: '@ARTICLE{Bryan2014ApJS..211...19B}',
    });

    await withDom(async () => {
      const origFetch = globalThis.fetch;
      const origGetCtx = HTMLCanvasElement.prototype.getContext;
      const origGetRect = HTMLElement.prototype.getBoundingClientRect;

      let clipCalls = 0;
      const drawnTexts: string[] = [];
      let canvasWrapWidth = 640;

      HTMLElement.prototype.getBoundingClientRect = function () {
        const w = this.getAttribute('data-role') === 'canvas-wrap' ? canvasWrapWidth : 480;
        return {
          width: w,
          height: 300,
          top: 0,
          left: 0,
          right: w,
          bottom: 300,
          x: 0,
          y: 0,
          toJSON() {},
        } as DOMRect;
      };

      HTMLCanvasElement.prototype.getContext = function () {
        return {
          setTransform() {},
          clearRect() {},
          fillRect() {},
          strokeRect() {},
          beginPath() {},
          rect() {},
          clip() {
            clipCalls += 1;
          },
          moveTo() {},
          lineTo() {},
          arc() {},
          closePath() {},
          stroke() {},
          fill() {},
          setLineDash() {},
          measureText(txt: string) {
            return { width: txt.length * 6.5 };
          },
          fillText(txt: string) {
            drawnTexts.push(txt);
          },
          save() {},
          restore() {},
          translate() {},
          rotate() {},
        } as unknown as CanvasRenderingContext2D;
      } as unknown as typeof HTMLCanvasElement.prototype.getContext;

      const runPayloads: Array<Record<string, unknown>> = [];
      const upstreamPayloads: Array<Record<string, unknown>> = [];
      const statusUrls: string[] = [];
      let cgmReady = false;

      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/api/toolkits/enzo-grackle/status')) {
          statusUrls.push(url);
          return new Response(
            JSON.stringify({
              toolkit: 'enzo-grackle',
              native_engine: 'cgs-core::enzo_grackle_toolkit (Rust)',
              native_available: true,
              enzo_available: false,
              enzo_version: null,
              pygrackle_available: false,
              pygrackle_version: null,
              yt_available: cgmReady,
              yt_version: cgmReady ? '4.4.4' : null,
              external_bridge_ready: false,
              install_command: 'pip install gracklepy yt',
              mode: 'native_rust_only',
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.includes('/api/toolkits/enzo-grackle/run')) {
          const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
          runPayloads.push(body);
          const preset = (body.preset as string | null) ?? null;
          const tempK = Number(body.temperature_k ?? 1000);
          const collapseStartK = preset === 'cluster_cool_core' ? 1e5 : 1000;
          return new Response(JSON.stringify(buildMockResponse(preset, tempK, collapseStartK)), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url.includes('/api/envs')) {
          return new Response(
            JSON.stringify({
              uv_available: true,
              groups: [
                {
                  id: 'cgm',
                  state: cgmReady ? 'ready' : 'not_installed',
                  download_estimate_bytes: 1000000,
                  op: null,
                },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.includes('/api/mcmc-sim/inspect-upload')) {
          return new Response(
            JSON.stringify({
              filename: 'custom.param',
              format: 'enzo_param',
              byte_size: 64,
              columns: ['parameter', 'value'],
              row_count: 3,
              header_cards: {
                CosmologyFinalRedshift: '9.5',
                LWbackground_intensity: '25.0',
                TopGridDimensions: '256 256 256',
              },
              preview_rows: [],
              warnings: [],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.includes('/api/mcmc-sim/upstream-run')) {
          const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
          upstreamPayloads.push(body);
          return new Response(
            JSON.stringify({
              engine_mode: 'upstream',
              upstream_available: true,
              env_group: 'cgm',
              packages: [{ name: 'gracklepy', installed: true, version: '1.2' }],
              warnings: [],
              result: {
                engine: 'gracklepy',
                grackle_initialized: true,
                median_mu: 1.23,
                min_cooling_time_myr: 0.42,
                cooling_curve: [{ temperature_k: 1000, cooling_time_myr: 0.42, mu: 1.23 }],
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response('{}', { status: 200 });
      }) as typeof fetch;

      try {
        const opener = document.createElement('button');
        opener.textContent = 'Open Enzo';
        document.body.appendChild(opener);
        opener.focus();

        const modal = new EnzoGrackleToolkitModal();
        document.body.appendChild(modal.el);

        // Verify export-view toggle has aria-pressed
        const exportBtns = Array.from(modal.el.querySelectorAll<HTMLButtonElement>('[data-export-view]'));
        assert.equal(exportBtns.length, 2);
        assert.equal(exportBtns[0].getAttribute('aria-pressed'), 'true');
        assert.equal(exportBtns[1].getAttribute('aria-pressed'), 'false');
        exportBtns[1].click();
        assert.equal(exportBtns[0].getAttribute('aria-pressed'), 'false');
        assert.equal(exportBtns[1].getAttribute('aria-pressed'), 'true');

        // Open modal & verify aria-hidden="false" and initial run payload contains all 18 fields
        modal.open();
        assert.equal(modal.el.getAttribute('aria-hidden'), 'false');
        await new Promise((r) => setTimeout(r, 30));

        assert.ok(runPayloads.length >= 1);
        const expected18Keys = [
          'preset',
          'run_name',
          'redshift',
          'log10_z_solar',
          'log10_nh_cm3',
          'temperature_k',
          'j21_lw',
          'uv_background',
          'primordial_chemistry',
          'metal_cooling',
          'box_size_mpc_h',
          'root_grid_dim',
          'max_amr_level',
          'jeans_refinement_cells',
          'overdensity_refine_factor',
          'hubble_h',
          'omega_m',
          'omega_b',
        ];
        for (const k of expected18Keys) {
          assert.ok(k in runPayloads[0], `Initial /run payload missing field '${k}'`);
        }

        // Verify J_21 = 1.0 (first_galaxy_enriched) and J_21 = 1e5 are selectable without collapsing to 0
        const presetSel = modal.el.querySelector<HTMLSelectElement>('#enzo-preset')!;
        presetSel.value = 'first_galaxy_enriched';
        presetSel.dispatchEvent(new Event('change'));
        await new Promise((r) => setTimeout(r, 25));

        const j21Slider = modal.el.querySelector<HTMLInputElement>('#enzo-j21')!;
        assert.equal(Number(j21Slider.min), -3);
        assert.equal(Number(j21Slider.max), 5);
        assert.equal(Number(j21Slider.value), 0); // log10(1.0) = 0
        j21Slider.value = '0';
        j21Slider.dispatchEvent(new Event('input'));
        assert.equal(modal.el.querySelector('[data-val="j21Lw"]')?.textContent, '1.0');

        j21Slider.value = '5';
        j21Slider.dispatchEvent(new Event('input'));
        assert.equal(modal.el.querySelector('[data-val="j21Lw"]')?.textContent, '100000');

        // Verify all 5 presets render cooling + collapse canvases cleanly with ctx.clip()
        for (const pid of [
          'pop3_minihalo',
          'dcbh_lw_halo',
          'first_galaxy_enriched',
          'cgm_milky_way_amr',
          'cluster_cool_core',
        ] as const) {
          presetSel.value = pid;
          presetSel.dispatchEvent(new Event('change'));
          await new Promise((r) => setTimeout(r, 20));
          modal.el.querySelector<HTMLButtonElement>('[data-tab="collapse"]')?.click();
          modal.el.querySelector<HTMLButtonElement>('[data-tab="cooling"]')?.click();
        }
        // Narrow 320px viewport wrapping check
        canvasWrapWidth = 320;
        modal.el.querySelector<HTMLButtonElement>('[data-tab="cooling"]')?.click();
        await new Promise((r) => setTimeout(r, 20));

        assert.ok(clipCalls >= 2, `Expected ctx.clip() in canvas renders, got ${clipCalls}`);
        assert.ok(drawnTexts.includes('Compton'), 'Cooling plot legend must include Compton');
        assert.ok(
          drawnTexts.includes('T') && drawnTexts.includes('ref'),
          'Cooling plot must render T_{ref} subscript marker via drawMathText',
        );

        // Run upstream via McmcSimRealToolsBar and verify provenance + reset on slider edit
        const runUpstreamBtn = modal.el.querySelector<HTMLButtonElement>('[data-rt-run-upstream]')!;
        runUpstreamBtn.click();
        await new Promise((r) => setTimeout(r, 30));
        assert.equal(upstreamPayloads.length, 1);
        const sentUpParams = upstreamPayloads[0].params as Record<string, unknown>;
        for (const k of expected18Keys) {
          assert.ok(k in sentUpParams, `Upstream getParams() missing field '${k}'`);
        }
        const badge = modal.el.querySelector('[data-rt-badge]')!;
        assert.match(badge.textContent ?? '', /^Upstream/);
        assert.match(
          modal.el.querySelector('[data-role="status"]')?.textContent ?? '',
          /Upstream gracklepy\s+median mu =/,
        );

        // Editing slider resets provenance back to Analytical Preview
        j21Slider.value = '-3';
        j21Slider.dispatchEvent(new Event('input'));
        assert.match(badge.textContent ?? '', /^Analytical Preview/);

        // Close restores focus to opener via ModalFocusTrap
        modal.close();
        await new Promise((r) => setTimeout(r, 30));
        assert.equal(modal.el.getAttribute('aria-hidden'), 'true');
        assert.ok(document.activeElement === opener, 'close() must restore focus to opener');
        assert.ok(statusUrls.length >= 1);

        modal.destroy();
      } finally {
        globalThis.fetch = origFetch;
        HTMLCanvasElement.prototype.getContext = origGetCtx;
        HTMLElement.prototype.getBoundingClientRect = origGetRect;
      }
    });
  });
});
