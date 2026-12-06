import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  DEFAULT_PYNBODY_PARAMS,
  PYNBODY_PRESET_PARAMS,
  PynbodyToolkitModal,
  formatFinite,
  resolvePynbodyPresetParams,
} from '../PynbodyToolkitModal';
import { withDom } from '../../test/domHarness';
import { LABS_HUB_CATALOG } from '../LabsHubModal';
import {
  generateCanonicalDeckPreview,
  getToolkitById,
  normalizeToolkitId,
} from '../../lib/toolkitRegistry';

const src = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

describe('PynbodyToolkitModal helpers and registration invariants', () => {
  it('formats finite numbers with Unicode minus and guards non-finite inputs', () => {
    assert.equal(formatFinite(-1.25), '\u22121.25');
    assert.equal(formatFinite(215.4, 1), '215.4');
    assert.equal(formatFinite(0), '0.00');
    assert.equal(formatFinite(Number.NaN), 'N/A');
    assert.equal(formatFinite(Number.POSITIVE_INFINITY), 'N/A');
    assert.equal(formatFinite(Number.NEGATIVE_INFINITY), 'N/A');
    assert.equal(formatFinite(null), 'N/A');
  });

  it('provides physically bounded default pynbody / Tangos studio parameters', () => {
    assert.equal(DEFAULT_PYNBODY_PARAMS.sim_format, 'tipsy');
    assert.equal(DEFAULT_PYNBODY_PARAMS.alignment, 'face_on');
    assert.ok(DEFAULT_PYNBODY_PARAMS.log_m200_msun >= 9.5 && DEFAULT_PYNBODY_PARAMS.log_m200_msun <= 15);
    assert.ok(DEFAULT_PYNBODY_PARAMS.bulge_fraction >= 0 && DEFAULT_PYNBODY_PARAMS.bulge_fraction <= 0.95);
    assert.ok(DEFAULT_PYNBODY_PARAMS.n_radial_bins >= 16 && DEFAULT_PYNBODY_PARAMS.n_radial_bins <= 80);
    assert.ok(DEFAULT_PYNBODY_PARAMS.n_tree_steps >= 8 && DEFAULT_PYNBODY_PARAMS.n_tree_steps <= 32);
  });

  it('registers PynbodyToolkitModal cleanly in toolkitRegistry, LabsHubModal, and main.ts', () => {
    assert.equal(normalizeToolkitId('pynbody'), 'pynbody-tangos');
    assert.equal(normalizeToolkitId('tangos'), 'pynbody-tangos');
    assert.equal(normalizeToolkitId('pynbody-tangos'), 'pynbody-tangos');

    const spec = getToolkitById('pynbody-tangos');
    assert.ok(spec, 'pynbody-tangos missing from toolkitRegistry');
    assert.equal(spec.deepLinkLabId, 'pynbody-tangos');
    assert.equal(spec.canonicalDeckFilename, 'run_pynbody_tangos.py');
    const preview = generateCanonicalDeckPreview(spec, { objectName: 'NIHAO_MW', redshift: 0 });
    assert.ok(preview.includes('import pynbody, tangos'));

    const hubEntry = LABS_HUB_CATALOG.find((e) => e.id === 'pynbody-tangos');
    assert.ok(hubEntry, 'pynbody-tangos missing from LABS_HUB_CATALOG');
    assert.equal(hubEntry.actionKey, 'onOpenPynbodyToolkit');

    const mainSrc = src('main.ts');
    assert.match(mainSrc, /createLazyModal\(\s*'pynbodyToolkit'/);
    assert.match(mainSrc, /onOpenPynbodyToolkit:\s*\(\)\s*=>\s*openPynbodyToolkit\(\)/);
    assert.match(mainSrc, /case\s+'pynbody-tangos':/);
    assert.ok(!mainSrc.includes('const dlToolkit'), 'main.ts must not duplicate ?toolkit= routing');
  });

  it('meets WCAG 2.2 AA, AbortController + generation guard, popout URL hygiene, and zero-dot/zero-LaTeX invariants', () => {
    const modalSrc = src('components/PynbodyToolkitModal.ts');

    assert.ok(!modalSrc.includes('\u00b7'), 'Forbidden middle dot U+00B7 in PynbodyToolkitModal.ts');
    assert.ok(!modalSrc.includes('\u2022'), 'Forbidden bullet U+2022 in PynbodyToolkitModal.ts');

    const fillTextCalls = Array.from(modalSrc.matchAll(/fillText\(([^)]+)\)/g), (m) => m[1]);
    assert.ok(fillTextCalls.length > 0, 'Expected canvas fillText() calls');
    for (const call of fillTextCalls) {
      assert.ok(!/\$[^$]+\$/.test(call), `Raw LaTeX found in canvas fillText(): ${call}`);
    }

    assert.match(
      modalSrc,
      /\.pynbody-tk-backdrop\s*\{[\s\S]*?z-index:\s*var\(--z-modal(?:,\s*\d+)?\)/,
      '.pynbody-tk-backdrop must use var(--z-modal)',
    );

    assert.match(modalSrc, /:focus-visible/);
    assert.match(modalSrc, /role="tablist"/);
    assert.match(modalSrc, /e\.key\s*===\s*'Escape'/);
    assert.match(modalSrc, /data-slot="engine"/);
    assert.match(modalSrc, /escapeHtml\(/);
    assert.match(modalSrc, /new AbortController\(\)/);
    assert.match(modalSrc, /signal:\s*ctrl\.signal/);
    assert.match(modalSrc, /this\.abortCtrl\?\.abort\(\)/);
    assert.match(modalSrc, /this\.requestGen/);
    assert.match(modalSrc, /url\.searchParams\.delete\('workflow'\)/);
    assert.match(modalSrc, /url\.searchParams\.delete\('step'\)/);
    assert.match(modalSrc, /url\.searchParams\.delete\('lab'\)/);
    assert.ok(!modalSrc.includes('python_executable'), 'UI bridge type must not reference python_executable');
    assert.match(modalSrc, /resolvePynbodyPresetParams\(options\.presetId/);
    assert.match(modalSrc, /this\.pendingPresetId/);
  });

  it('resolves built-in and server presets for deep-linked open({ presetId }) without leaking defaults', () => {
    const tng50 = resolvePynbodyPresetParams('tng50_highz_disk');
    assert.ok(tng50, 'tng50_highz_disk preset must resolve');
    assert.equal(tng50.halo_id, 104210);
    assert.equal(tng50.sim_format, 'arepo');
    assert.equal(tng50.alignment, 'edge_on');
    assert.equal(tng50.redshift, 2.0);

    const romulus = resolvePynbodyPresetParams('romulus25_etg');
    assert.ok(romulus, 'romulus25_etg preset must resolve');
    assert.equal(romulus.alignment, 'principal_axes');
    assert.equal(romulus.halo_id, 12);

    const customServer = resolvePynbodyPresetParams('custom_sim', [
      {
        id: 'custom_sim',
        params: { ...PYNBODY_PRESET_PARAMS.fire2_dwarf, halo_id: 987654, target_name: 'Custom Sim' },
      },
    ]);
    assert.ok(customServer, 'server-supplied preset must resolve');
    assert.equal(customServer.halo_id, 987654);
    assert.equal(customServer.target_name, 'Custom Sim');

    assert.equal(resolvePynbodyPresetParams('nonexistent_preset'), null);
  });

  it('mounts in happy-dom: enforces ARIA/roving-tabindex/focus-trap, exposes all 21 controls, renders all 5 canvases without legend clipping, and wires Wave3dRealToolsBar', async () => {
    const mockResponse = {
      target_name: 'NIHAO g8.26e11 Milky Way Analog',
      sim_format: 'tipsy',
      sim_format_label: 'Tipsy / ChaNGa / GASOLINE2',
      halo_id: 1,
      redshift: 0.0,
      r200_kpc: 214.0,
      v200_kms: 158.0,
      v_max_kms: 218.5,
      r_vmax_kpc: 11.2,
      r_half_star_kpc: 5.4,
      sfr_total_msun_yr: 2.35,
      depletion_time_gyr: 3.8,
      min_toomre_q: 1.45,
      alignment: {
        mode: 'face_on',
        mode_label: 'Face-On (L || +z)',
        align_radius_kpc: 10.0,
        j_star_kpc_kms: 1120.0,
        j_gas_kpc_kms: 1850.0,
        gas_star_misalignment_deg: 6.8,
        spin_lambda: 0.042,
        axis_ratio_ba: 0.9,
        axis_ratio_ca: 0.28,
        triaxiality: 0.21,
        rotation_matrix: [
          [1, 0, 0],
          [0, 1, 0],
          [0, 0, 1],
        ],
      },
      radial_profile: [
        {
          r_kpc: 1.0,
          rho_dm_msun_kpc3: 5e7,
          sigma_star_msun_kpc2: 9e8,
          sigma_gas_msun_kpc2: 4e7,
          v_circ_kms: 175.0,
          v_dm_kms: 110.0,
          v_disk_kms: 120.0,
          v_gas_kms: 45.0,
          v_bulge_kms: 55.0,
          kappa_inv_gyr: 180.0,
          toomre_q_gas: 2.1,
          toomre_q_star: 2.8,
          toomre_q_eff: 1.2,
          sigma_sfr_msun_yr_kpc2: 0.045,
        },
        {
          r_kpc: 8.0,
          rho_dm_msun_kpc3: 6e6,
          sigma_star_msun_kpc2: 1.2e8,
          sigma_gas_msun_kpc2: 1.1e7,
          v_circ_kms: 218.5,
          v_dm_kms: 165.0,
          v_disk_kms: 130.0,
          v_gas_kms: 55.0,
          v_bulge_kms: 25.0,
          kappa_inv_gyr: 38.0,
          toomre_q_gas: 2.6,
          toomre_q_star: 3.1,
          toomre_q_eff: 1.45,
          sigma_sfr_msun_yr_kpc2: 0.006,
        },
      ],
      circularity: {
        disk_to_total_kin: 0.68,
        thin_disk_fraction: 0.49,
        bulge_to_total_abadi: 0.16,
        mean_circularity: 0.62,
        bin_width: 0.2,
        bins: [
          { epsilon: -0.6, total_pdf: 0.2, thin_disk_pdf: 0.0, thick_disk_pdf: 0.02, bulge_halo_pdf: 0.18 },
          { epsilon: 0.0, total_pdf: 0.4, thin_disk_pdf: 0.01, thick_disk_pdf: 0.09, bulge_halo_pdf: 0.3 },
          { epsilon: 0.8, total_pdf: 1.8, thin_disk_pdf: 1.3, thick_disk_pdf: 0.42, bulge_halo_pdf: 0.08 },
        ],
      },
      tangos_track: [
        {
          step_index: 0,
          redshift: 3.0,
          cosmic_time_gyr: 2.1,
          log_m200_msun: 11.1,
          log_mstar_msun: 9.2,
          log_mbh_msun: 5.8,
          disk_to_total: 0.28,
          spin_lambda: 0.04,
          log_ssfr_inv_yr: -8.9,
          major_merger_event: false,
        },
        {
          step_index: 1,
          redshift: 1.4,
          cosmic_time_gyr: 4.5,
          log_m200_msun: 11.6,
          log_mstar_msun: 10.1,
          log_mbh_msun: 6.7,
          disk_to_total: 0.45,
          spin_lambda: 0.048,
          log_ssfr_inv_yr: -9.3,
          major_merger_event: true,
        },
        {
          step_index: 2,
          redshift: 0.0,
          cosmic_time_gyr: 13.8,
          log_m200_msun: 12.08,
          log_mstar_msun: 10.74,
          log_mbh_msun: 7.4,
          disk_to_total: 0.68,
          spin_lambda: 0.042,
          log_ssfr_inv_yr: -10.4,
          major_merger_event: false,
        },
      ],
      run_pynbody_tangos_py: 'import pynbody\nprint("ok")',
      bibtex: '@article{Pontzen2018ApJS..237...23P}',
      presets: Object.entries(PYNBODY_PRESET_PARAMS).map(([id, params]) => ({
        id,
        name: id,
        simulation: id,
        params,
      })),
      elapsed_ms: 3.2,
    };

    await withDom(async () => {
      const origFetch = globalThis.fetch;
      const origGetCtx = HTMLCanvasElement.prototype.getContext;
      const origGetRect = HTMLCanvasElement.prototype.getBoundingClientRect;
      const drawn: Array<{ text: string; x: number; canvas: string }> = [];
      const capturedUpstreamPayloads: Array<Record<string, unknown>> = [];
      const capturedRunPayloads: Array<Record<string, unknown>> = [];

      // Test minimum supported width (w = 320) so legend clipping bugs would fail immediately
      HTMLCanvasElement.prototype.getBoundingClientRect = function () {
        return {
          width: 320,
          height: 240,
          top: 0,
          left: 0,
          right: 320,
          bottom: 240,
          x: 0,
          y: 0,
          toJSON() {},
        } as DOMRect;
      };

      HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement) {
        const canvasName = this.dataset.canvas ?? 'unknown';
        return {
          setTransform() {},
          clearRect() {},
          fillRect() {},
          strokeRect() {},
          beginPath() {},
          moveTo() {},
          lineTo() {},
          arc() {},
          closePath() {},
          stroke() {},
          fill() {},
          setLineDash() {},
          measureText(txt: string) {
            return { width: txt.length * 6 };
          },
          fillText(txt: string, x: number) {
            drawn.push({ text: txt, x, canvas: canvasName });
          },
          save() {},
          restore() {},
          translate() {},
          rotate() {},
        } as unknown as CanvasRenderingContext2D;
      } as unknown as typeof HTMLCanvasElement.prototype.getContext;

      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/api/toolkits/pynbody-tangos/status')) {
          return new Response(
            JSON.stringify({
              native_engine: 'cgs-core::pynbody_toolkit (Rust)',
              native_available: true,
              python_available: true,
              pynbody_available: true,
              pynbody_version: '2.8.0',
              tangos_available: true,
              tangos_version: '1.13.0',
              external_bridge_ready: true,
              install_command: 'pip install pynbody tangos',
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.includes('/api/toolkits/pynbody-tangos/run')) {
          capturedRunPayloads.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
          return new Response(JSON.stringify(mockResponse), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url.includes('/api/wave3d/upstream-run')) {
          capturedUpstreamPayloads.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
          return new Response(
            JSON.stringify({
              toolkit: 'pynbody',
              env_group: 'cgm',
              engine_mode: 'upstream',
              upstream_available: true,
              packages: [
                { name: 'pynbody', installed: true, version: '2.8.0' },
                { name: 'tangos', installed: true, version: '1.13.0' },
              ],
              warnings: [],
              result: {
                engine: 'pynbody+tangos',
                input_source: 'preset_nfw_simsnap:nihao_mw',
                alignment: 'face_on',
                n_particles: 2400,
                profile_bins: [{ r_kpc: 1.0, density_msun_kpc3: 5e7, mass_enc_msun: 1e10 }],
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response(JSON.stringify({ groups: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }) as typeof fetch;

      try {
        const opener = document.createElement('button');
        opener.textContent = 'Open pynbody';
        document.body.appendChild(opener);
        opener.focus();

        const modal = new PynbodyToolkitModal();

        // Verify all 21 request controls exist
        for (const key of Object.keys(DEFAULT_PYNBODY_PARAMS)) {
          const ctrl = modal.el.querySelector(`[data-ctrl="${key}"]`);
          assert.ok(ctrl, `Missing UI control for PynbodyToolkitRequest field '${key}'`);
        }

        // Verify tab/tabpanel ARIA linkage before open
        const tabs = Array.from(modal.el.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
        const panels = Array.from(modal.el.querySelectorAll<HTMLElement>('[role="tabpanel"]'));
        assert.equal(tabs.length, 4);
        assert.equal(panels.length, 4);
        for (let i = 0; i < 4; i++) {
          assert.ok(tabs[i].id, `Tab ${i} missing id`);
          assert.equal(tabs[i].getAttribute('aria-controls'), panels[i].id);
          assert.equal(panels[i].getAttribute('aria-labelledby'), tabs[i].id);
          assert.equal(panels[i].getAttribute('tabindex'), '0');
        }

        // Open and verify aria-hidden="false" + roving tabindex + canvas renders
        modal.open();
        assert.equal(modal.el.getAttribute('aria-hidden'), 'false');
        assert.equal(tabs[0].getAttribute('tabindex'), '0');
        assert.equal(tabs[1].getAttribute('tabindex'), '-1');

        await new Promise((r) => setTimeout(r, 30));

        // Verify vcirc legend stays inside plot box (x0 + pw = 302 at w = 320)
        const vcircTexts = drawn.filter((d) => d.canvas === 'vcirc');
        assert.ok(vcircTexts.some((d) => d.text === 'Total'));
        assert.ok(vcircTexts.some((d) => d.text === 'Gas'));
        for (const item of vcircTexts.filter((d) => ['Total', 'DM Halo', 'Disk', 'Bulge', 'Gas'].includes(d.text))) {
          assert.ok(item.x + item.text.length * 6 <= 302, `vcirc legend '${item.text}' overflowed at x=${item.x}`);
        }

        // Verify Toomre Q canvas plots Sigma_SFR series as well as Qeff/Qgas
        const toomreTexts = drawn.filter((d) => d.canvas === 'toomre').map((d) => d.text);
        assert.ok(toomreTexts.includes('Qeff'));
        assert.ok(toomreTexts.includes('Qgas'));
        assert.ok(toomreTexts.some((t) => t.includes('\u03a3SFR')), 'drawToomreAndSfr must plot Sigma_SFR');

        // Switch through Circularity & Tangos tabs and verify roving tabindex + remaining canvases
        tabs[1].click();
        assert.equal(tabs[0].getAttribute('tabindex'), '-1');
        assert.equal(tabs[1].getAttribute('tabindex'), '0');
        assert.ok(drawn.some((d) => d.canvas === 'circ' && d.text === 'Circularity jz / jcirc'));

        tabs[2].click();
        assert.equal(tabs[2].getAttribute('tabindex'), '0');
        assert.ok(drawn.some((d) => d.canvas === 'tangos-mass' && d.text === 'M(BH)'));
        const dtTexts = drawn.filter((d) => d.canvas === 'tangos-dt').map((d) => d.text);
        assert.ok(dtTexts.includes('Kinematic D/T(t)'));
        assert.ok(dtTexts.some((t) => t.includes('sSFR')), 'drawTangosDt must plot log_ssfr_inv_yr');

        // Raise redshift to 4.0 and major_merger_z to 5.0; verify major_merger_z is preserved (not null)
        const zInput = modal.el.querySelector<HTMLInputElement>('#pynbody-z')!;
        const mzInput = modal.el.querySelector<HTMLInputElement>('#pynbody-mergerz')!;
        assert.ok(Number(mzInput.max) >= 4.5, '#pynbody-mergerz max must exceed #pynbody-z max');
        zInput.value = '4.0';
        mzInput.value = '5.0';
        mzInput.dispatchEvent(new Event('input'));
        await new Promise((r) => setTimeout(r, 120));
        assert.ok(capturedRunPayloads.length >= 2);
        const latestRun = capturedRunPayloads[capturedRunPayloads.length - 1];
        assert.equal(latestRun.redshift, 4.0);
        assert.equal(latestRun.major_merger_z, 5.0);

        // Trigger upstream run via Wave3dRealToolsBar and check forwarded params
        const haloInput = modal.el.querySelector<HTMLInputElement>('#pynbody-halo-id')!;
        haloInput.value = '42';
        const binsInput = modal.el.querySelector<HTMLInputElement>('#pynbody-nbins')!;
        binsInput.value = '32';
        const runUpstreamBtn = modal.el.querySelector<HTMLButtonElement>('[data-rt-run-upstream]')!;
        runUpstreamBtn.click();
        await new Promise((r) => setTimeout(r, 30));
        assert.equal(capturedUpstreamPayloads.length, 1);
        const upParams = capturedUpstreamPayloads[0].params as Record<string, unknown>;
        assert.equal(upParams.halo_id, 42);
        assert.equal(upParams.n_bins, 32);

        // Close restores focus to opener
        modal.close();
        await new Promise((r) => setTimeout(r, 25));
        assert.equal(modal.el.getAttribute('aria-hidden'), 'true');
        assert.ok(document.activeElement === opener, 'close() must restore focus to opener');
        modal.destroy();
      } finally {
        globalThis.fetch = origFetch;
        HTMLCanvasElement.prototype.getContext = origGetCtx;
        HTMLCanvasElement.prototype.getBoundingClientRect = origGetRect;
      }
    });
  });
});
