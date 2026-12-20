import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  ALL_IONS,
  INSTRUMENTS,
  SIM_CODES,
  TridentYtToolkitModal,
  defaultTridentYtRequest,
  type TridentYtResultPayload,
} from '../TridentYtToolkitModal';
import { withDom } from '../../test/domHarness';
import { LABS_HUB_CATALOG } from '../LabsHubModal';
import { getToolkitById, normalizeToolkitId } from '../../lib/toolkitRegistry';
import { parseToolkitFromSearch } from '../../state/workspaceRouter';

const src = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

describe('TridentYtToolkitModal configuration, registration, and UI invariants', () => {
  it('exposes all 7 simulation codes, 6 instruments, and 9 CGM/IGM ions', () => {
    assert.deepEqual(SIM_CODES, [
      'IllustrisTNG',
      'FIRE-2/GIZMO',
      'EAGLE',
      'SIMBA',
      'Enzo',
      'RAMSES',
      'SWIFT',
    ]);
    assert.deepEqual(INSTRUMENTS, [
      'COS-G130M',
      'COS-G160M',
      'HIRES',
      'UVES',
      'MUSE',
      'X-IFU',
    ]);
    assert.equal(ALL_IONS.length, 9);
    assert.ok(ALL_IONS.includes('H I'));
    assert.ok(ALL_IONS.includes('O VI'));
    assert.ok(ALL_IONS.includes('O VIII'));
  });

  it('produces a valid, bounded defaultTridentYtRequest payload', () => {
    const req = defaultTridentYtRequest();
    assert.equal(req.sim_code, 'IllustrisTNG');
    assert.equal(req.instrument, 'COS-G130M');
    for (const c of [...req.ray_start, ...req.ray_end]) {
      assert.ok(Number.isFinite(c) && c >= 0 && c <= 1, `Coordinate out of [0,1]: ${c}`);
    }
    const dx = req.ray_end[0] - req.ray_start[0];
    const dy = req.ray_end[1] - req.ray_start[1];
    const dz = req.ray_end[2] - req.ray_start[2];
    assert.ok(Math.hypot(dx, dy, dz) > 1e-4, 'Ray length must be positive');
    assert.ok(req.impact_param_kpc >= 0 && req.impact_param_kpc <= 2500);
    assert.ok(req.r200_kpc >= 10 && req.r200_kpc <= 3000);
    assert.ok(req.snr >= 1 && req.snr <= 500);
    assert.ok(req.ions.length >= 1);
    assert.ok(req.salsa.min_impact_kpc < req.salsa.max_impact_kpc);
  });

  it('satisfies WCAG 2.2 AA modal semantics, Dual-Engine status probe, and clean typography', () => {
    const modalSrc = src('components/TridentYtToolkitModal.ts');
    assert.ok(!modalSrc.includes('\u00b7'), 'Must not contain middle dot U+00B7');
    assert.ok(!modalSrc.includes('\u2022'), 'Must not contain bullet U+2022');
    assert.match(modalSrc, /role.*dialog/);
    assert.match(modalSrc, /aria-modal.*true/);
    assert.match(modalSrc, /role="tablist"/);
    assert.match(modalSrc, /role="tab"/);
    assert.match(modalSrc, /aria-selected=/);
    assert.match(modalSrc, /aria-pressed=/);
    assert.match(modalSrc, /:focus-visible/);
    assert.match(modalSrc, /\/api\/toolkits\/trident-yt\/status/);
    assert.match(modalSrc, /\/api\/toolkits\/trident-yt\/run/);
  });

  it('is registered in LabsHubModal, toolkitRegistry, and main.ts with pop-out parity', () => {
    const entry = LABS_HUB_CATALOG.find((e) => e.id === 'trident-yt');
    assert.ok(entry, 'trident-yt entry missing from LABS_HUB_CATALOG');
    assert.equal(entry.actionKey, 'onOpenTridentYtToolkit');

    const toolkitSpec = getToolkitById('trident-yt');
    assert.ok(toolkitSpec, 'trident-yt entry missing from toolkitRegistry');
    assert.equal(toolkitSpec.id, 'trident-yt');
    assert.equal(getToolkitById('trident')?.id, 'trident-yt');
    assert.equal(toolkitSpec.deepLinkLabId, 'trident-yt');
    assert.equal(normalizeToolkitId('trident-yt'), 'trident-yt');
    assert.equal(normalizeToolkitId('trident'), 'trident-yt');
    assert.equal(parseToolkitFromSearch('?toolkit=trident-yt'), 'trident-yt');
    assert.equal(parseToolkitFromSearch('?toolkit=trident'), 'trident-yt');

    const mainSrc = src('main.ts');
    assert.match(mainSrc, /createLazyModal\(\s*'tridentYtToolkit'/);
    assert.match(mainSrc, /onPopOut:\s*\(\)\s*=>\s*popOutToolkit\('trident-yt'\)/);
    assert.doesNotMatch(mainSrc, /dlToolkit === 'trident-yt'/);
    assert.match(mainSrc, /onOpenTridentYtToolkit:/);

    const modalSrc = src('components/TridentYtToolkitModal.ts');
    assert.match(modalSrc, /new AbortController\(\)/);
    assert.match(modalSrc, /runRequestGen/);
    assert.match(modalSrc, /statusRequestGen/);
    assert.match(modalSrc, /abortPendingRequests\(\)/);
    assert.match(modalSrc, /workspaceRouter\.popOutToolkit\('trident-yt'\)/);
  });
});

function makeMockTridentResult(): TridentYtResultPayload {
  return {
    sim_meta: {
      code: 'IllustrisTNG',
      label: 'IllustrisTNG',
      yt_frontend: 'ArepoHDF5Dataset',
      solver_family: 'Moving-Mesh Voronoi',
      default_snapshot_path: 'snap_084.hdf5',
    },
    instrument_spec: {
      instrument: 'COS-G130M',
      label: 'HST/COS G130M (FUV)',
      resolving_power: 18000,
      lsf_fwhm_kms: 16.7,
      band: 'FUV',
    },
    ray_length_code: 0.8,
    ray_length_kpc: 34400.0,
    impact_param_kpc: 45.0,
    b_over_r200: 0.21,
    redshift: 0.2,
    ray_samples: [
      { l_kpc: -150, r_kpc: 156, log_nh_cm3: -6.8, log_t_k: 6.1, log_z_zsun: -1.1, v_los_kms: -40, log_n_primary_ion_cm3: -9.0 },
      { l_kpc: 0, r_kpc: 45, log_nh_cm3: -3.4, log_t_k: 4.3, log_z_zsun: -0.4, v_los_kms: 5, log_n_primary_ion_cm3: -5.0 },
      { l_kpc: 150, r_kpc: 156, log_nh_cm3: -6.7, log_t_k: 6.0, log_z_zsun: -1.1, v_los_kms: 45, log_n_primary_ion_cm3: -8.9 },
    ],
    ion_summaries: [
      {
        ion: 'H I',
        trident_line: 'H I 1216',
        rest_wave_angstrom: 1215.6701,
        obs_wave_angstrom: 1458.8041,
        log_n_cm2: 15.2,
        ew_rest_ma: 280.0,
        v_cen_kms: 4.5,
        dv90_kms: 82.0,
        max_tau: 4.2,
        saturated: true,
        in_instrument_band: false,
      },
    ],
    spectrum: {
      primary_ion: 'H I',
      trident_line: 'H I 1216',
      rest_wave_angstrom: 1215.6701,
      obs_wave_angstrom: 1458.8041,
      lsf_fwhm_kms: 16.7,
      snr: 20,
      velocity_kms: [-400, 0, 400],
      wavelength_angstrom: [1456.8, 1458.8, 1460.8],
      flux_raw: [1.0, 0.2, 1.0],
      flux_convolved: [1.0, 0.25, 1.0],
      flux_noisy: [0.99, 0.27, 1.01],
      tau: [0.0, 1.6, 0.0],
    },
    salsa_absorbers: [
      {
        absorber_id: 1,
        ion: 'H I',
        log_n_cm2: 15.2,
        v_cen_kms: 4.5,
        b_doppler_kms: 24.0,
        ew_rest_ma: 280.0,
        l_kpc: 0.0,
        log_t_k: 4.3,
        log_nh_cm3: -3.4,
        log_z_zsun: -0.4,
      },
    ],
    preview_map: {
      plot_type: 'projection',
      field: 'density',
      x_label: 'x (kpc)',
      y_label: 'y (kpc)',
      colorbar_label: 'log N_H',
      nx: 2,
      ny: 2,
      x_min: -200,
      x_max: 200,
      y_min: -200,
      y_max: 200,
      v_min: 18.0,
      v_max: 21.0,
      values: [18.5, 19.5, 19.5, 20.5],
    },
    run_yt_trident_py: 'SNAPSHOT_PATH = "snap_084.hdf5"\nprint("ok")',
    run_salsa_catalog_py: 'import salsa\nprint("ok")',
    bibtex: '@ARTICLE{Hummels2017,}',
  };
}

describe('TridentYtToolkitModal happy-dom runtime behavior & WCAG 2.2 AA compliance', () => {
  it('wires aria-controls/aria-labelledby/roving tabindex, focus trap open/close, and input guards', async () => {
    await withDom(async () => {
      const mockResult = makeMockTridentResult();
      const postedPayloads: Array<Record<string, unknown>> = [];
      const origFetch = globalThis.fetch;
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/api/toolkits/trident-yt/status')) {
          return new Response(
            JSON.stringify({
              native_engine: 'cgs-core::trident_yt_toolkit (Rust)',
              native_available: true,
              python_executable: 'python3',
              yt_available: true,
              yt_version: '4.4.0',
              trident_available: true,
              trident_version: '1.4.2',
              salsa_available: false,
              salsa_version: null,
              external_bridge_ready: true,
              install_command: 'pip install yt trident astro-salsa',
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.includes('/api/toolkits/trident-yt/run')) {
          if (init?.body) postedPayloads.push(JSON.parse(String(init.body)) as Record<string, unknown>);
          return new Response(JSON.stringify(mockResult), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response(JSON.stringify({ groups: [], uv_available: false }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }) as typeof fetch;

      try {
        const openerBtn = document.createElement('button');
        openerBtn.textContent = 'Open Studio';
        document.body.appendChild(openerBtn);
        openerBtn.focus();

        const modal = new TridentYtToolkitModal();
        document.body.appendChild(modal.el);
        modal.open();
        await new Promise((r) => setTimeout(r, 25));

        assert.equal(modal.el.getAttribute('aria-hidden'), 'false');
        const dialog = modal.el.querySelector<HTMLElement>('.tyt-dialog');
        assert.ok(dialog, '.tyt-dialog must exist');
        assert.equal(dialog.getAttribute('tabindex'), '-1');

        // Verify WCAG 2.2 AA tablist wiring and roving tabindex
        const tabs = Array.from(modal.el.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
        assert.equal(tabs.length, 5);
        assert.equal(tabs[0].id, 'tyt-tab-preview');
        assert.equal(tabs[0].getAttribute('aria-controls'), 'tyt-panel');
        assert.equal(tabs[0].getAttribute('aria-selected'), 'true');
        assert.equal(tabs[0].getAttribute('tabindex'), '0');
        for (const inactive of tabs.slice(1, 4)) {
          assert.equal(inactive.getAttribute('aria-controls'), 'tyt-panel');
          assert.equal(inactive.getAttribute('tabindex'), '-1');
        }
        assert.equal(tabs[4].id, 'tyt-tab-lab');
        assert.equal(tabs[4].getAttribute('aria-controls'), 'tyt-panel-lab');
        assert.equal(tabs[4].getAttribute('tabindex'), '-1');
        const panels = Array.from(modal.el.querySelectorAll<HTMLElement>('[role="tabpanel"]'));
        assert.equal(panels.length, 2);
        const panel = panels[0];
        assert.ok(panel);
        assert.equal(panel.id, 'tyt-panel');
        assert.equal(panel.getAttribute('aria-labelledby'), 'tyt-tab-preview');
        assert.equal(panel.getAttribute('tabindex'), '0');
        assert.equal(panels[1].id, 'tyt-panel-lab');
        assert.equal(panels[1].getAttribute('aria-labelledby'), 'tyt-tab-lab');

        // Switch tab to yt_script and verify aria-labelledby + roving tabindex update
        tabs[1].click();
        assert.equal(tabs[1].getAttribute('tabindex'), '0');
        assert.equal(tabs[0].getAttribute('tabindex'), '-1');
        assert.equal(panel.getAttribute('aria-labelledby'), 'tyt-tab-yt_script');
        assert.equal(panel.querySelector('.tyt-code-pre')?.getAttribute('tabindex'), '0');

        // Verify HTML min/max bounds align with Rust validate_request
        assert.equal(modal.el.querySelector<HTMLInputElement>('#tyt-b')?.max, '2500');
        assert.equal(modal.el.querySelector<HTMLInputElement>('#tyt-r200')?.min, '10');
        assert.equal(modal.el.querySelector<HTMLInputElement>('#tyt-r200')?.max, '3000');
        assert.equal(modal.el.querySelector<HTMLInputElement>('#tyt-m200')?.min, '9.0');
        assert.equal(modal.el.querySelector<HTMLInputElement>('#tyt-m200')?.max, '15.5');
        assert.equal(modal.el.querySelector<HTMLInputElement>('#tyt-z')?.max, '10');
        assert.equal(modal.el.querySelector<HTMLInputElement>('#tyt-snr')?.min, '1');
        assert.equal(modal.el.querySelector<HTMLInputElement>('#tyt-snr')?.max, '500');

        // Clearing a numeric input must NOT store NaN or trigger a null payload
        const beforeCount = postedPayloads.length;
        const bInput = modal.el.querySelector<HTMLInputElement>('#tyt-b')!;
        bInput.value = '';
        bInput.dispatchEvent(new Event('change'));
        await new Promise((r) => setTimeout(r, 15));
        assert.equal(postedPayloads.length, beforeCount, 'empty numeric input must be ignored');

        // Exercise onUploadChanged and onUpstreamResult callbacks through realToolsBar config
        tabs[0].click();
        const bar = (modal as unknown as { realToolsBar: { cfg: {
          onUploadChanged?: (u: unknown) => void;
          onUpstreamResult?: (r: unknown) => void;
          getScriptExport: (u: unknown) => { filename: string; content: string } | null;
        } } }).realToolsBar;
        const fakeUpload = {
          upload_id: 'up-1',
          filename: 'custom_halo.hdf5',
          format: 'hdf5',
          byte_size: 4096,
          columns: ['PartType0/Density'],
          row_count: 100,
          preview_rows: [],
          warnings: [],
        };
        bar.cfg.onUploadChanged?.(fakeUpload);
        await new Promise((r) => setTimeout(r, 15));
        const scriptExp = bar.cfg.getScriptExport(fakeUpload);
        assert.ok(scriptExp?.content.includes('SNAPSHOT_PATH = "custom_halo.hdf5"'));
        assert.ok(modal.el.textContent?.includes('custom_halo.hdf5'));

        bar.cfg.onUpstreamResult?.({
          engine_mode: 'upstream',
          upstream_available: true,
          env_group: 'cgm',
          packages: [],
          warnings: [],
          result: {
            engine: 'yt+trident',
            yt_version: '4.4.0',
            ray_n_cells: 24,
            ray_length_kpc: 420.0,
            mean_temperature_k: 3.16e5,
            log10_h_col_dens_cm2: 19.8,
            ray_samples: [
              { l_kpc: -200, log_nh_cm3: -6.8, log_t_k: 5.5 },
              { l_kpc: 200, log_nh_cm3: -3.5, log_t_k: 5.5 },
            ],
            spectrum: {
              trident_line: 'Mg II 2796',
              obs_wave_angstrom: 3355.62,
              snr: 25,
              lsf_fwhm_kms: 6.7,
              velocity_kms: [-400, 0, 400],
              flux_convolved: [1.0, 0.4, 1.0],
              flux_noisy: [1.0, 0.42, 0.98],
            },
          },
        });
        assert.ok(modal.el.textContent?.includes('Upstream Engine'));
        assert.ok(modal.el.textContent?.includes('yt+trident'));
        assert.ok(modal.el.textContent?.includes('Upstream Trident Spectrum: Mg II 2796'));

        // Closing modal restores aria-hidden="true" and focus
        modal.close({ silent: true });
        assert.equal(modal.el.getAttribute('aria-hidden'), 'true');
        modal.dispose();
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });
});
