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

  it('mounts in happy-dom with cgm env install button, extended plot inputs, and ModalFocusTrap Escape stacking', async () => {
    await withDom(async () => {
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
        const modal = new YtWorkbenchModal();
        modal.open();
        assert.equal(modal.isOpen(), true);
        assert.ok(
          modal.el.querySelector('[data-action="install-cgm-env"]'),
          '1-click managed cgm env install button must exist',
        );
        assert.ok(modal.el.querySelector('[data-input="plot-xfield"]'), 'plot-xfield input must exist');
        assert.ok(modal.el.querySelector('[data-input="plot-yfield"]'), 'plot-yfield input must exist');
        assert.ok(modal.el.querySelector('[data-input="plot-nbins"]'), 'plot-nbins input must exist');
        assert.ok(modal.el.querySelector('[data-input="plot-ptype"]'), 'plot-ptype input must exist');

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
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        assert.equal(childClosed, true);
        assert.equal(modal.isOpen(), true, 'yt modal must remain open when topmost child handles Escape');

        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        assert.equal(modal.isOpen(), false, 'yt modal must close on Escape when topmost');

        childTrap.destroy();
        childEl.remove();
        modal.destroy();
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });
});
