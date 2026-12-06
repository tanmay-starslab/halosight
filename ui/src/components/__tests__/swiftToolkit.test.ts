import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  SWIFT_PRESETS,
  SwiftToolkitModal,
  defaultSwiftToolkitRequest,
  normalizeSwiftPresetId,
} from '../SwiftToolkitModal';
import { withDom } from '../../test/domHarness';
import { LABS_HUB_CATALOG } from '../LabsHubModal';
import {
  generateCanonicalDeckPreview,
  getToolkitById,
  normalizeToolkitId,
} from '../../lib/toolkitRegistry';
import { parseToolkitFromSearch } from '../../state/workspaceRouter';

const src = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

function makeMockSwiftResponse(overrides: Record<string, unknown> = {}) {
  const nx = 36;
  const ny = 32;
  const grid = new Array(nx * ny).fill(1 / (nx * ny));
  return {
    engine_mode: 'analytical_preview',
    preset: 'flamingo_l1_m8',
    preset_label: 'FLAMINGO L1_m8 Fiducial',
    hydro_scheme: 'SPHENIX SPH (Thermal AGN)',
    agn_mode: 'thermal',
    agn_mode_label: 'Thermal Stochastic',
    redshift: 0.0,
    log_m500c_msun: 14.5,
    box_size_cmpc: 1000.0,
    log_mgas_msun: 8.13,
    snapshot_id: 'flamingo_L1_m8_0077',
    catalog_id: 'soap_L1_m8_0077',
    kpi: {
      r500c_kpc: 1180.0,
      t500c_kev: 5.1,
      target_f_gas_500c: 0.125,
      target_f_star_500c: 0.014,
      target_f_baryon_500c: 0.139,
      cosmic_f_baryon: 0.1588,
      baryon_retention_pct: 87.5,
      sfrd_at_z: 0.015,
      sfrd_peak_z: 2.0,
      log_rho_star_z0_msun_cmpc3: 8.45,
      gsmf_mstar_knee_log10: 10.74,
      agn_jet_velocity_kms: 0.0,
      n_gas_particles_r500c: 293000.0,
      gsmf_completeness_log10: 10.13,
      box_volume_cmpc3: 1.0e9,
    },
    baryon_fraction_curve: [
      { log_m500c_msun: 11.5, f_gas: 0.02, f_star: 0.01, f_baryon: 0.03, f_gas_obs_fiducial: 0.02, f_baryon_cosmic_ratio: 0.19 },
      { log_m500c_msun: 14.5, f_gas: 0.125, f_star: 0.014, f_baryon: 0.139, f_gas_obs_fiducial: 0.12, f_baryon_cosmic_ratio: 0.88 },
    ],
    radial_baryon_profile: [
      { r_over_r500c: 0.1, f_gas_cum: 0.03, f_star_cum: 0.02, f_baryon_cum: 0.05 },
      { r_over_r500c: 1.0, f_gas_cum: 0.125, f_star_cum: 0.014, f_baryon_cum: 0.139 },
    ],
    gsmf: [
      { log_mstar_msun: 8.5, log_phi_model: -1.8, log_phi_obs: -1.8 },
      { log_mstar_msun: 11.5, log_phi_model: -4.2, log_phi_obs: -4.2 },
    ],
    sfrd_history: [
      { redshift: 0.0, sfrd_model: 0.015, sfrd_md14: 0.015 },
      { redshift: 2.0, sfrd_model: 0.12, sfrd_md14: 0.12 },
    ],
    phase_diagram: {
      nx,
      ny,
      log_nh_min: -7.0,
      log_nh_max: 3.0,
      log_t_min: 1.5,
      log_t_max: 9.0,
      mass_fraction_grid: grid,
      max_cell_fraction: 1 / (nx * ny),
      breakdown: {
        igm_frac: 0.35,
        whim_icm_frac: 0.34,
        cool_ism_frac: 0.13,
        sf_eos_frac: 0.09,
        feedback_hot_frac: 0.09,
      },
    },
    run_swiftsimio_py: 'import swiftsimio as sw\nSNAPSHOT_PATH = "flamingo_L1_m8_0077.hdf5"\nprint(SNAPSHOT_PATH)\n',
    swift_params_yml: 'MetaData:\n  run_name: flamingo_L1_m8_0077\nSimulationBox:\n  box_size_cMpc: 1000.00\n',
    bibtex: '@article{Schaller2024SWIFT}',
    ...overrides,
  };
}

describe('SwiftToolkitModal configuration, registration, and UI invariants', () => {
  it('exposes all 5 EAGLE-XL / COLIBRE / FLAMINGO presets with valid bounded defaults', () => {
    assert.equal(SWIFT_PRESETS.length, 5);
    const ids = SWIFT_PRESETS.map((p) => p.id);
    assert.ok(ids.includes('eagle_xl'));
    assert.ok(ids.includes('colibre'));
    assert.ok(ids.includes('flamingo_l1_m8'));
    assert.ok(ids.includes('flamingo_l2p8_m9'));
    assert.ok(ids.includes('flamingo_jet_fgas_m8'));

    for (const preset of SWIFT_PRESETS) {
      const req = defaultSwiftToolkitRequest(preset.id);
      assert.equal(req.preset, preset.id);
      assert.ok(Number.isFinite(req.redshift) && req.redshift >= 0 && req.redshift <= 8);
      assert.ok(Number.isFinite(req.log_m500c_msun) && req.log_m500c_msun >= 11.5 && req.log_m500c_msun <= 15.5);
      assert.ok(Number.isFinite(req.box_size_cmpc) && req.box_size_cmpc >= 12.5 && req.box_size_cmpc <= 3000);
      assert.ok(Number.isFinite(req.agn_delta_t_log10) && req.agn_delta_t_log10 >= 7.0 && req.agn_delta_t_log10 <= 9.5);
      assert.ok(Number.isFinite(req.agn_feedback_scale) && req.agn_feedback_scale >= 0.2 && req.agn_feedback_scale <= 2.5);
      assert.ok(Number.isFinite(req.sn_feedback_scale) && req.sn_feedback_scale >= 0.2 && req.sn_feedback_scale <= 2.5);
    }

    assert.equal(normalizeSwiftPresetId('EAGLE-XL'), 'eagle_xl');
    assert.equal(normalizeSwiftPresetId('colibre'), 'colibre');
    assert.equal(normalizeSwiftPresetId('unknown_preset'), null);
  });

  it('satisfies WCAG 2.2 AA modal semantics, request cancellation, and typography invariants', () => {
    const modalSrc = src('components/SwiftToolkitModal.ts');
    assert.ok(!modalSrc.includes('\u00b7'), 'Must not contain middle dot U+00B7');
    assert.ok(!modalSrc.includes('\u2022'), 'Must not contain bullet U+2022');
    assert.match(modalSrc, /role="dialog"/);
    assert.match(modalSrc, /aria-modal="true"/);
    assert.match(modalSrc, /role="tablist"/);
    assert.match(modalSrc, /role="tab"/);
    assert.match(modalSrc, /aria-selected=/);
    assert.match(modalSrc, /aria-pressed=/);
    assert.match(modalSrc, /:focus-visible/);
    assert.match(modalSrc, /new AbortController\(\)/);
    assert.match(modalSrc, /runRequestGen/);
    assert.match(modalSrc, /statusRequestGen/);
    assert.match(modalSrc, /abortPendingRequests\(\)/);
    assert.match(modalSrc, /\/api\/toolkits\/swift\/status/);
    assert.match(modalSrc, /\/api\/toolkits\/swift\/run/);
    // Baryon fraction plot x-axis lower bound aligns with swt-m500 slider min="11.5" and clamps marker
    assert.match(modalSrc, /id="swt-m500"[^>]*min="11\.5"/);
    assert.match(modalSrc, /const xMin = 11\.5;/);
    assert.match(modalSrc, /clamp\(this\.lastResult\.log_m500c_msun,\s*xMin,\s*xMax\)/);
  });

  it('is registered in LabsHubModal, toolkitRegistry, and main.ts with pop-out parity', () => {
    const entry = LABS_HUB_CATALOG.find((e) => e.id === 'swift');
    assert.ok(entry, 'swift entry missing from LABS_HUB_CATALOG');
    assert.equal(entry.actionKey, 'onOpenSwiftToolkit');

    const toolkitSpec = getToolkitById('swift');
    assert.ok(toolkitSpec, 'swift entry missing from toolkitRegistry');
    assert.equal(toolkitSpec.deepLinkLabId, 'swift');
    assert.equal(normalizeToolkitId('swiftsimio'), 'swift');
    assert.equal(parseToolkitFromSearch('?toolkit=swiftsimio'), 'swift');

    const preview = generateCanonicalDeckPreview(toolkitSpec, { objectName: 'FLAMINGO_Cluster_0' });
    assert.match(preview, /import swiftsimio as sw/);

    const mainSrc = src('main.ts');
    assert.match(mainSrc, /createLazyModal\(\s*'swiftToolkit'/);
    assert.match(mainSrc, /onPopOut:\s*\(\)\s*=>\s*popOutToolkit\('swift'\)/);
    assert.doesNotMatch(mainSrc, /dlToolkit === 'swift'/);
    assert.match(mainSrc, /onOpenSwiftToolkit:/);
    assert.match(mainSrc, /openSwiftToolkit\(\{\s*presetId:/);
  });

  it('mounts in happy-dom: verifies WAI-ARIA tabpanels, export roving tablist, canvas clipping, log_mgas slider, McmcSimRealToolsBar callbacks, and focus restore', async () => {
    await withDom(async () => {
      const origFetch = globalThis.fetch;
      const origGetCtx = HTMLCanvasElement.prototype.getContext;
      const origGetRect = HTMLCanvasElement.prototype.getBoundingClientRect;

      const drawnTextCalls: Array<{ text: string; x: number; y: number }> = [];
      const lineOps: Array<{ op: 'move' | 'line'; x: number; y: number }> = [];
      let clipCalls = 0;

      HTMLCanvasElement.prototype.getBoundingClientRect = function () {
        return {
          width: 520,
          height: 300,
          top: 0,
          left: 0,
          right: 520,
          bottom: 300,
          x: 0,
          y: 0,
          toJSON() {},
        } as DOMRect;
      };

      HTMLCanvasElement.prototype.getContext = function () {
        return {
          fillStyle: '#000',
          strokeStyle: '#000',
          lineWidth: 1,
          font: '11px monospace',
          textAlign: 'left',
          textBaseline: 'alphabetic',
          setTransform() {},
          clearRect() {},
          fillRect() {},
          strokeRect() {},
          beginPath() {},
          rect() {},
          clip() {
            clipCalls += 1;
          },
          moveTo(x: number, y: number) {
            lineOps.push({ op: 'move', x, y });
          },
          lineTo(x: number, y: number) {
            lineOps.push({ op: 'line', x, y });
          },
          arc() {},
          closePath() {},
          stroke() {},
          fill() {},
          setLineDash() {},
          measureText(t: string) {
            return { width: t.length * 6 };
          },
          fillText(text: string, x: number, y: number) {
            drawnTextCalls.push({ text, x, y });
          },
          save() {},
          restore() {},
          translate() {},
          rotate() {},
        } as unknown as CanvasRenderingContext2D;
      } as unknown as typeof HTMLCanvasElement.prototype.getContext;

      const statusUrls: string[] = [];
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/api/toolkits/swift/status')) {
          statusUrls.push(url);
          return new Response(
            JSON.stringify({
              native_engine: 'cgs-core::swift_toolkit (Rust)',
              native_available: true,
              python_available: true,
              swiftsimio_available: true,
              swiftsimio_version: '12.4.0',
              velociraptor_available: false,
              velociraptor_version: null,
              unyt_available: true,
              unyt_version: '3.2.0',
              external_bridge_ready: true,
              install_command: 'pip install swiftsimio',
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.includes('/api/toolkits/swift/run')) {
          const parsed = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
          return new Response(JSON.stringify(makeMockSwiftResponse(parsed)), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url.includes('/api/envs')) {
          return new Response(
            JSON.stringify({
              uv_available: true,
              groups: [{ id: 'cgm', state: 'ready', download_estimate_bytes: 0 }],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response(JSON.stringify({}), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }) as typeof fetch;

      try {
        const opener = document.createElement('button');
        opener.textContent = 'Open SWIFT';
        document.body.appendChild(opener);
        opener.focus();

        const modal = new SwiftToolkitModal();
        modal.open();
        await new Promise((r) => setTimeout(r, 30));

        // 1. Main WAI-ARIA tabs + stage tabpanel
        const mainTabs = Array.from(modal.el.querySelectorAll<HTMLButtonElement>('[data-swt-tab]'));
        assert.equal(mainTabs.length, 4);
        const stagePanel = modal.el.querySelector<HTMLElement>('#swt-stage-panel');
        assert.ok(stagePanel);
        assert.equal(stagePanel.getAttribute('role'), 'tabpanel');
        assert.equal(stagePanel.getAttribute('aria-labelledby'), 'swt-tab-baryon');
        assert.equal(stagePanel.getAttribute('tabindex'), '0');
        for (const tab of mainTabs) {
          assert.equal(tab.getAttribute('aria-controls'), 'swt-stage-panel');
        }

        // 2. log_mgas_msun slider is present with matching Rust validation bounds [4.5, 10.0]
        const mgasSlider = modal.el.querySelector<HTMLInputElement>('#swt-mgas');
        assert.ok(mgasSlider, '#swt-mgas slider must exist');
        assert.equal(mgasSlider.min, '4.5');
        assert.equal(mgasSlider.max, '10.0');

        // 3. drawPhaseCanvas clamps agn_delta_t_log10 = 9.5 inside [pad.t, pad.t + ph]
        const dtSlider = modal.el.querySelector<HTMLInputElement>('#swt-dt-agn')!;
        dtSlider.value = '9.5';
        dtSlider.dispatchEvent(new Event('input'));
        await new Promise((r) => setTimeout(r, 170));
        drawnTextCalls.length = 0;
        clipCalls = 0;
        mainTabs[2].click(); // Phase Diagram tab
        assert.equal(stagePanel.getAttribute('aria-labelledby'), 'swt-tab-phase');
        assert.ok(clipCalls >= 1, 'drawPhaseCanvas must clip plot area');
        const agnLineOps = lineOps.slice(-2);
        assert.equal(agnLineOps.length, 2, 'AGN ΔT line must be drawn');
        assert.ok(
          agnLineOps.every((pt) => pt.y >= 18 && pt.y <= 300 - 44),
          'AGN ΔT dashed line must stay inside plot area [18, 256]',
        );
        const agnLabel = drawnTextCalls.find((c) => c.text.includes('ΔT AGN'));
        assert.ok(agnLabel, 'AGN ΔT label must be drawn');
        assert.ok(
          agnLabel.y >= 18 && agnLabel.y <= 300 - 44,
          `AGN ΔT label y=${agnLabel.y} must stay inside plot area [18, 256]`,
        );
        assert.match(agnLabel.text, /above axis/);

        // 4. Exports tab: sub-tablist aria-controls, tabpanel tabindex="0", and ArrowRight/End/Home roving
        mainTabs[3].click();
        assert.equal(stagePanel.getAttribute('aria-labelledby'), 'swt-tab-exports');
        assert.ok(!modal.el.textContent?.includes('pip install swiftsimio velociraptor unyt'));
        assert.ok(modal.el.textContent?.includes('pip install swiftsimio'));

        const expTabsInitial = Array.from(
          modal.el.querySelectorAll<HTMLButtonElement>('[data-swt-export-tab]'),
        );
        assert.equal(expTabsInitial.length, 3);
        assert.equal(expTabsInitial[0].getAttribute('aria-controls'), 'swt-export-panel');
        const prePanel = modal.el.querySelector<HTMLElement>('#swt-export-panel');
        assert.ok(prePanel);
        assert.equal(prePanel.getAttribute('role'), 'tabpanel');
        assert.equal(prePanel.getAttribute('tabindex'), '0');

        expTabsInitial[0].focus();
        expTabsInitial[0].dispatchEvent(
          new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }),
        );
        const expTabsAfterRight = Array.from(
          modal.el.querySelectorAll<HTMLButtonElement>('[data-swt-export-tab]'),
        );
        assert.equal(expTabsAfterRight[1].getAttribute('aria-selected'), 'true');
        assert.equal(expTabsAfterRight[1].getAttribute('tabindex'), '0');
        assert.equal(
          modal.el.querySelector<HTMLElement>('#swt-export-panel')?.getAttribute('aria-labelledby'),
          'swt-export-tab-yaml',
        );
        assert.ok(modal.el.querySelector('#swt-export-panel')?.textContent?.includes('SimulationBox:'));

        expTabsAfterRight[1].dispatchEvent(
          new KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true }),
        );
        const expTabsAfterEnd = Array.from(
          modal.el.querySelectorAll<HTMLButtonElement>('[data-swt-export-tab]'),
        );
        assert.equal(expTabsAfterEnd[2].getAttribute('aria-selected'), 'true');
        assert.ok(modal.el.querySelector('#swt-export-panel')?.textContent?.includes('Schaller2024SWIFT'));

        // 5. McmcSimRealToolsBar callbacks update request, exports, KPIs, and bridge summary
        const bar = (
          modal as unknown as {
            realToolsBar: {
              cfg: {
                onUploadChanged?: (u: unknown) => void;
                onUpstreamResult?: (r: unknown) => void;
                getScriptExport: (u: unknown, r?: unknown) => { filename: string; content: string } | null;
                getCsvExport: (u: unknown, r?: unknown) => { filename: string; headers: string[]; rows: unknown[][] } | null;
              };
            };
          }
        ).realToolsBar;
        const fakeUpload = {
          filename: 'eagle_snap_0028.hdf5',
          format: 'hdf5',
          byte_size: 2048,
          columns: [],
          row_count: 0,
          header_cards: { 'Header.Redshift': '0.50' },
          preview_rows: [],
          warnings: [],
          contentBase64: '',
        };
        bar.cfg.onUploadChanged?.(fakeUpload);
        await new Promise((r) => setTimeout(r, 20));
        const scriptOut = bar.cfg.getScriptExport(fakeUpload, null);
        assert.ok(scriptOut?.content.includes('eagle_snap_0028.hdf5'));

        const upstreamPayload = {
          engine_mode: 'upstream' as const,
          upstream_available: true,
          env_group: 'cgm',
          packages: [{ name: 'swiftsimio', installed: true, version: '12.4.0' }],
          warnings: [],
          result: {
            engine: 'swiftsimio',
            upstream_version: '12.4.0',
            filename: 'eagle_snap_0028.hdf5',
            redshift: 0.5,
            scale_factor: 0.6667,
            boxsize_mpc: [100.0, 100.0, 100.0],
            n_gas: 512,
            f_gas_global: 0.132,
            f_baryon_global: 0.148,
            hot_gas_fraction: 0.62,
            cool_gas_fraction: 0.38,
            phase_histogram: new Array(36 * 32).fill(1 / (36 * 32)),
          },
        };
        bar.cfg.onUpstreamResult?.(upstreamPayload);
        await new Promise((r) => setTimeout(r, 20));
        assert.equal(modal.el.querySelector<HTMLInputElement>('#swt-box')?.value, '100');
        assert.equal(modal.el.querySelector<HTMLInputElement>('#swt-z')?.value, '0.5');
        assert.match(
          modal.el.querySelector('[data-swt-bridge-summary]')?.textContent ?? '',
          /Upstream \(swiftsimio 12\.4\.0\)/,
        );
        assert.match(
          modal.el.querySelector('[data-swt-kpi="fgas"]')?.textContent ?? '',
          /0\.132 \(up\)/,
        );
        const upCsv = bar.cfg.getCsvExport(fakeUpload, upstreamPayload);
        assert.equal(upCsv?.filename, 'swift_upstream_flamingo_l1_m8.csv');
        assert.ok(upCsv?.rows.some((r) => r[0] === 'n_gas' && r[1] === 512));
        assert.ok(statusUrls.length >= 1);

        // 6. Close restores focus cleanly via ModalFocusTrap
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
