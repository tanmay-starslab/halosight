import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  YT_COMPARISON_OPS,
  YT_CONTAINER_KINDS,
  YT_DERIVED_FIELD_PRESETS,
  YT_PLOT_MODES,
  YtWorkbenchModal,
  applyPlotControlsToSpec,
  defaultYtExecuteRequest,
  sampleFrbAtNormalized,
  type YtFrbPayload,
} from '../YtWorkbenchModal';
import { ModalFocusTrap } from '../../lib/modalFocusTrap';
import { withDom } from '../../test/domHarness';
import { LABS_HUB_CATALOG } from '../LabsHubModal';
import { getToolkitById, normalizeToolkitId } from '../../lib/toolkitRegistry';
import { parseToolkitFromSearch } from '../../state/workspaceRouter';

const src = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

describe('YtWorkbenchModal configuration, hover readout, registration, and UI invariants', () => {
  it('exposes all 6 plot modes, 8 container kinds, 6 comparison ops, and derived field presets', () => {
    assert.deepEqual(YT_PLOT_MODES, [
      'slice',
      'projection',
      'profile_1d',
      'phase_2d',
      'particle',
      'volume_stats',
    ]);
    assert.deepEqual(YT_CONTAINER_KINDS, [
      'all_data',
      'sphere',
      'disk',
      'box',
      'ray',
      'ortho_ray',
      'cut_region',
      'boolean',
    ]);
    assert.deepEqual(YT_COMPARISON_OPS, ['<', '<=', '>', '>=', '==', '!=']);
    assert.ok(YT_DERIVED_FIELD_PRESETS.length >= 4);
  });

  it('produces a valid defaultYtExecuteRequest payload', () => {
    const req = defaultYtExecuteRequest();
    assert.equal(req.container.kind, 'all_data');
    assert.equal(req.plot.mode, 'slice');
    assert.deepEqual(req.plot.field, ['gas', 'density']);
    assert.equal(req.plot.axis, 'z');
    assert.ok(req.plot.resolution >= 64 && req.plot.resolution <= 1024);
    assert.ok(req.plot.n_bins >= 8 && req.plot.n_bins <= 256);
  });

  it('samples 2D FRB arrays accurately for interactive canvas hover readout', () => {
    const frb: YtFrbPayload = {
      width: 2,
      height: 2,
      values: [
        [10.0, 20.0], // bottom row (y = ymin)
        [30.0, 40.0], // top row (y = ymax)
      ],
      xmin: -100,
      xmax: 100,
      ymin: -50,
      ymax: 50,
      x_label: 'x',
      y_label: 'y',
      x_units: 'kpc',
      y_units: 'kpc',
      z_units: 'g/cm**3',
      vmin: 10,
      vmax: 40,
      log_scale: true,
    };

    // Top-left of canvas (nx=0, ny=0) maps to top row (row=1, col=0) => 30.0
    const tl = sampleFrbAtNormalized(frb, 0.0, 0.0);
    assert.ok(tl);
    assert.equal(tl.value, 30.0);
    assert.equal(tl.x, -100);
    assert.equal(tl.y, 50);

    // Bottom-right of canvas (nx=1, ny=1) maps to bottom row (row=0, col=1) => 20.0
    const br = sampleFrbAtNormalized(frb, 1.0, 1.0);
    assert.ok(br);
    assert.equal(br.value, 20.0);
    assert.equal(br.x, 100);
    assert.equal(br.y, -50);

    // When axes_bounds are provided, margins return null and interior maps to FRB extents
    const boundedFrb: YtFrbPayload = {
      ...frb,
      axes_bounds: { left: 0.15, right: 0.75, top: 0.1, bottom: 0.85 },
    };
    assert.equal(sampleFrbAtNormalized(boundedFrb, 0.05, 0.5), null);
    assert.equal(sampleFrbAtNormalized(boundedFrb, 0.9, 0.5), null);
    assert.equal(sampleFrbAtNormalized(boundedFrb, 0.5, 0.02), null);
    assert.equal(sampleFrbAtNormalized(boundedFrb, 0.5, 0.95), null);

    const axesTl = sampleFrbAtNormalized(boundedFrb, 0.15, 0.1);
    assert.ok(axesTl);
    assert.equal(axesTl.value, 30.0);
    assert.equal(axesTl.x, -100);
    assert.equal(axesTl.y, 50);

    const axesBr = sampleFrbAtNormalized(boundedFrb, 0.75, 0.85);
    assert.ok(axesBr);
    assert.equal(axesBr.value, 20.0);
    assert.equal(axesBr.x, 100);
    assert.equal(axesBr.y, -50);
  });

  it('syncs z_field from the selected field controls when phase_2d mode is active', () => {
    const base = defaultYtExecuteRequest().plot;
    assert.deepEqual(base.z_field, ['gas', 'mass']);

    const phaseSpec = applyPlotControlsToSpec(base, {
      mode: 'phase_2d',
      ftype: 'gas',
      fname: 'thermal_pressure_over_kb',
      axis: 'z',
      method: 'integrate',
      colormap: 'inferno',
      resolution: 256,
    });
    assert.equal(phaseSpec.mode, 'phase_2d');
    assert.deepEqual(phaseSpec.field, ['gas', 'thermal_pressure_over_kb']);
    assert.deepEqual(phaseSpec.z_field, ['gas', 'thermal_pressure_over_kb']);

    const sliceSpec = applyPlotControlsToSpec(base, {
      mode: 'slice',
      ftype: 'gas',
      fname: 'temperature',
      axis: 'x',
      method: 'mip',
      colormap: 'viridis',
      resolution: 512,
    });
    assert.deepEqual(sliceSpec.field, ['gas', 'temperature']);
    assert.deepEqual(sliceSpec.z_field, ['gas', 'mass']);
  });

  it('satisfies WCAG 2.2 AA modal semantics, zero dots, zero raw title=, and API endpoints', () => {
    const modalSrc = src('components/YtWorkbenchModal.ts');
    assert.ok(!modalSrc.includes('\u00b7'), 'Must not contain middle dot U+00B7');
    assert.ok(!modalSrc.includes('\u2022'), 'Must not contain bullet U+2022');
    assert.doesNotMatch(modalSrc, /\stitle=/, 'Must use data-tooltip instead of raw title=');
    assert.match(modalSrc, /data-tooltip=/);
    assert.match(modalSrc, /role="dialog"/);
    assert.match(modalSrc, /aria-modal="true"/);
    assert.match(modalSrc, /role="tablist"/);
    assert.match(modalSrc, /role="tab"/);
    assert.match(modalSrc, /aria-selected=/);
    assert.match(modalSrc, /:focus-visible/);
    assert.match(modalSrc, /\/api\/yt-workbench\/status/);
    assert.match(modalSrc, /\/api\/yt-workbench\/browse/);
    assert.match(modalSrc, /\/api\/yt-workbench\/load/);
    assert.match(modalSrc, /\/api\/yt-workbench\/execute/);
    assert.match(modalSrc, /new AbortController\(\)/);
    assert.match(modalSrc, /abortPendingRequests\(\)/);
  });

  it('is registered cleanly in LabsHub, toolkitRegistry, CommandPalette, and main.ts', () => {
    const entry = LABS_HUB_CATALOG.find((e) => e.id === 'yt-workbench');
    assert.ok(entry, 'yt-workbench entry missing from LABS_HUB_CATALOG');
    assert.equal(entry.actionKey, 'onOpenYtWorkbenchToolkit');

    const toolkitSpec = getToolkitById('yt-workbench');
    assert.ok(toolkitSpec, 'yt-workbench entry missing from toolkitRegistry');
    assert.equal(toolkitSpec.deepLinkLabId, 'yt-workbench');
    assert.equal(normalizeToolkitId('yt'), 'yt-workbench');
    assert.equal(normalizeToolkitId('yt-studio'), 'yt-workbench');
    assert.equal(parseToolkitFromSearch('?toolkit=yt-workbench'), 'yt-workbench');

    const mainSrc = src('main.ts');
    assert.match(mainSrc, /createLazyModal\(\s*'ytWorkbench'/);
    assert.match(mainSrc, /onPopOut:\s*\(\)\s*=>\s*popOutToolkit\('yt-workbench'\)/);
    assert.match(mainSrc, /onOpenYtWorkbenchToolkit:/);

    const paletteSrc = src('components/CommandPalette.ts');
    assert.match(paletteSrc, /onOpenYtWorkbenchToolkit/);
  });

  it('Wave-74D hardening: density_contrast uses rho_0, light-theme overrides, aspect-ratio canvas, and browseAbort', () => {
    const dc = YT_DERIVED_FIELD_PRESETS.find((p) => p.id === 'density_contrast');
    assert.ok(dc, 'density_contrast preset missing');
    assert.match(dc.formula, /\brho_0\b/);
    assert.ok(!dc.formula.includes('m_p / m_p'), 'Must not divide by dimensionless m_p / m_p');

    const modalSrc = src('components/YtWorkbenchModal.ts');
    assert.match(modalSrc, /\[data-theme="light"\]\s+\.ytwb-pill\.ok/);
    assert.match(modalSrc, /\[data-theme="light"\]\s+\.ytwb-error/);
    assert.match(modalSrc, /object-fit:\s*contain/);
    assert.match(modalSrc, /browseAbort/);
  });

  it('runtime DOM: manages ModalFocusTrap open/close focus restoration, Escape, and roving tablist ARIA', async () => {
    await withDom(async ({ window, document }) => {
      const origFetch = globalThis.fetch;
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/api/yt-workbench/status')) {
          return new Response(
            JSON.stringify({
              yt_available: false,
              unyt_available: false,
              yt_version: null,
              unyt_version: null,
              python_executable: 'python3',
              worker_script_available: true,
              supported_frontends: [],
              install_command: 'pip install yt unyt',
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response(
          JSON.stringify({ current_path: '/data', parent_path: null, roots: ['/data'], entries: [] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }) as typeof fetch;

      try {
        const opener = document.createElement('button');
        opener.textContent = 'Open yt';
        document.body.appendChild(opener);
        opener.focus();
        assert.equal(document.activeElement, opener);

        const modal = new YtWorkbenchModal();
        modal.open();
        assert.equal(modal.isOpen(), true);
        assert.ok(document.getElementById('yt-workbench-modal-styles'));
        assert.ok(
          modal.el.querySelector('[data-action="install-cgm-env"]'),
          '1-click managed cgm env install button must exist',
        );
        assert.ok(modal.el.querySelector('[data-input="plot-xfield"]'), 'plot-xfield input must exist');
        assert.ok(modal.el.querySelector('[data-input="plot-yfield"]'), 'plot-yfield input must exist');
        assert.ok(modal.el.querySelector('[data-input="plot-nbins"]'), 'plot-nbins input must exist');
        assert.ok(modal.el.querySelector('[data-input="plot-ptype"]'), 'plot-ptype input must exist');

        const tabs = Array.from(modal.el.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
        const panels = Array.from(modal.el.querySelectorAll<HTMLElement>('[role="tabpanel"]'));
        assert.equal(tabs.length, 5);
        assert.equal(panels.length, 5);
        for (let i = 0; i < tabs.length; i++) {
          const tabId = tabs[i].getAttribute('id');
          const controls = tabs[i].getAttribute('aria-controls');
          assert.ok(tabId);
          assert.ok(controls);
          assert.equal(panels[i].getAttribute('id'), controls);
          assert.equal(panels[i].getAttribute('aria-labelledby'), tabId);
          assert.equal(tabs[i].getAttribute('tabindex'), i === 0 ? '0' : '-1');
        }

        // Click second tab -> syncs roving tabindex and panel visibility
        tabs[1].click();
        assert.equal(tabs[0].getAttribute('aria-selected'), 'false');
        assert.equal(tabs[0].getAttribute('tabindex'), '-1');
        assert.equal(tabs[1].getAttribute('aria-selected'), 'true');
        assert.equal(tabs[1].getAttribute('tabindex'), '0');
        assert.equal(panels[0].hidden, true);
        assert.equal(panels[1].hidden, false);

        // Nested child ModalFocusTrap handles Escape first; then topmost yt modal closes and restores focus
        const childEl = document.createElement('div');
        const childBtn = document.createElement('button');
        childEl.appendChild(childBtn);
        document.body.appendChild(childEl);
        let childClosed = false;
        const childTrap = new ModalFocusTrap(childEl, {
          onEscape: () => {
            childClosed = true;
            childTrap.deactivate();
          },
        });
        childTrap.activate();
        document.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }) as unknown as Event,
        );
        assert.equal(childClosed, true);
        assert.equal(modal.isOpen(), true, 'yt modal must remain open when topmost child handles Escape');

        // Escape closes modal via ModalFocusTrap onEscape and restores focus to opener
        document.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }) as unknown as Event,
        );
        assert.equal(modal.isOpen(), false);
        assert.equal(document.activeElement, opener);
        childTrap.destroy();
        childEl.remove();
        modal.destroy();
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });

  it('runtime DOM: wires container geometry, profile_1d/particle plot controls, and resets stale state on loadDataset', async () => {
    await withDom(async () => {
      const origFetch = globalThis.fetch;
      let loadCount = 0;
      let lastExecuteBody: {
        container: Record<string, unknown>;
        plot: Record<string, unknown>;
      } | null = null;

      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/api/yt-workbench/status')) {
          return new Response(
            JSON.stringify({
              yt_available: true,
              unyt_available: true,
              yt_version: '4.4.0',
              unyt_version: '3.0.2',
              python_executable: 'python3',
              worker_script_available: true,
              supported_frontends: [],
              install_command: 'pip install yt unyt',
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.includes('/api/yt-workbench/browse')) {
          return new Response(
            JSON.stringify({ current_path: '/data', parent_path: null, roots: ['/data'], entries: [] }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.includes('/api/yt-workbench/load')) {
          loadCount += 1;
          return new Response(
            JSON.stringify({
              dataset_id: `ds-${loadCount}`,
              basename: `sim_${loadCount}.h5`,
              frontend: 'FLASHDataset',
              sim_code_label: 'FLASH',
              dimensionality: 3,
              geometry: 'cartesian',
              cosmological_simulation: false,
              current_redshift: null,
              current_time: { value: 1.0, units: 'Myr' },
              domain_left_edge: { values: [0, 0, 0], units: 'kpc' },
              domain_right_edge: { values: [80, 80, 80], units: 'kpc' },
              domain_width_kpc: [80, 80, 80],
              domain_center_kpc: [40, 40, 40],
              field_list: [['gas', 'density']],
              derived_field_list: [['gas', 'density']],
              field_catalog: [],
              particle_types: ['io'],
              particle_counts: { io: 10 },
              amr_stats: { max_level: 0, num_grids: 1 },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.includes('/api/yt-workbench/execute')) {
          lastExecuteBody = JSON.parse(String(init?.body ?? '{}')) as {
            container: Record<string, unknown>;
            plot: Record<string, unknown>;
          };
          return new Response(
            JSON.stringify({
              dataset_id: 'ds-1',
              mode: 'volume_stats',
              field: ['gas', 'density'],
              registered_derived_fields: [],
              png_base64: null,
              frb: null,
              profile_1d: null,
              volume_stats: {
                cell_count: 512,
                total_mass_msun: 1e10,
                volume_kpc3: 512000,
                field_min: 1e-27,
                field_max: 1e-25,
                field_mean: 1e-26,
                field_median: 1e-26,
                field_std: 1e-27,
                field_units: 'g/cm**3',
                histogram_edges: [1e-27, 1e-25],
                histogram_counts: [512],
              },
              python_script: 'import yt\nds = yt.load("/data/sim_1.h5")\n',
              notebook_json: { cells: [] },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response('{}', { status: 404 });
      }) as typeof fetch;

      try {
        const modal = new YtWorkbenchModal();
        modal.open();

        // 1. Load dataset 1
        const pathInput = modal.el.querySelector<HTMLInputElement>('[data-input="dataset-path"]')!;
        pathInput.value = '/data/sim_1.h5';
        modal.el.querySelector<HTMLButtonElement>('[data-action="load-dataset"]')!.click();
        await new Promise((r) => setTimeout(r, 15));

        // 2. Configure sphere container with physical center + profile_1d with custom bins/ptype
        const kindSel = modal.el.querySelector<HTMLSelectElement>('[data-input="container-kind"]')!;
        kindSel.value = 'sphere';
        kindSel.dispatchEvent(new Event('change'));
        const centerMode = modal.el.querySelector<HTMLSelectElement>('[data-input="container-center-mode"]')!;
        centerMode.value = 'coords';
        centerMode.dispatchEvent(new Event('change'));
        modal.el.querySelector<HTMLInputElement>('[data-input="container-cx"]')!.value = '40';
        modal.el.querySelector<HTMLInputElement>('[data-input="container-cy"]')!.value = '40';
        modal.el.querySelector<HTMLInputElement>('[data-input="container-cz"]')!.value = '40';
        const cu = modal.el.querySelector<HTMLInputElement>('[data-input="container-center-units"]')!;
        cu.value = 'kpc';
        cu.dispatchEvent(new Event('input'));

        const modeSel = modal.el.querySelector<HTMLSelectElement>('[data-input="plot-mode"]')!;
        modeSel.value = 'profile_1d';
        modeSel.dispatchEvent(new Event('change'));
        modal.el.querySelector<HTMLInputElement>('[data-input="plot-nbins"]')!.value = '32';
        modal.el.querySelector<HTMLInputElement>('[data-input="plot-ptype"]')!.value = 'io';

        modal.el.querySelector<HTMLButtonElement>('[data-action="execute-yt"]')!.click();
        await new Promise((r) => setTimeout(r, 15));

        assert.ok(lastExecuteBody);
        const execBody = lastExecuteBody as {
          container: Record<string, unknown>;
          plot: Record<string, unknown>;
        };
        const cont = execBody.container;
        assert.equal(cont.kind, 'sphere');
        assert.deepEqual(cont.center, [40, 40, 40]);
        assert.equal(cont.center_units, 'kpc');
        const plot = execBody.plot;
        assert.equal(plot.mode, 'profile_1d');
        assert.deepEqual(plot.x_field, ['index', 'radius']);
        assert.equal(plot.n_bins, 32);
        assert.equal(plot.ptype, 'io');

        const scriptPre = modal.el.querySelector<HTMLPreElement>('[data-slot="script-preview"]')!;
        const statsGrid = modal.el.querySelector<HTMLDivElement>('[data-slot="volume-stats-grid"]')!;
        assert.match(scriptPre.textContent ?? '', /sim_1\.h5/);
        assert.equal(statsGrid.style.display, 'grid');

        // 3. Load dataset 2 -> stale script preview and stats grid must be cleared!
        pathInput.value = '/data/sim_2.h5';
        modal.el.querySelector<HTMLButtonElement>('[data-action="load-dataset"]')!.click();
        await new Promise((r) => setTimeout(r, 15));
        assert.doesNotMatch(scriptPre.textContent ?? '', /sim_1\.h5/);
        assert.equal(statsGrid.style.display, 'none');
        assert.equal(statsGrid.innerHTML, '');

        modal.destroy();
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });
});
