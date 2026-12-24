import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { withDom } from '../test/domHarness';
import { store } from '../state/store';
import { Hdf5Modal } from '../components/Hdf5Modal';
import {
  IfuViewerModal,
  buildIfuSpatialWcs,
  observedLineWavelengthA,
  resolveIfuCubeRedshift,
  syntheticIfuFovSpaxels,
} from '../components/IfuViewerModal';

async function flushAsync(ms = 15): Promise<void> {
  await new Promise((r) => setTimeout(r, ms));
}

function makeStubCanvasContext() {
  const noop = () => {};
  return {
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    font: '',
    textAlign: 'left',
    imageSmoothingEnabled: false,
    save: noop,
    restore: noop,
    setTransform: noop,
    fillRect: noop,
    clearRect: noop,
    strokeRect: noop,
    beginPath: noop,
    closePath: noop,
    moveTo: noop,
    lineTo: noop,
    stroke: noop,
    fill: noop,
    setLineDash: noop,
    fillText: noop,
    drawImage: noop,
    putImageData: noop,
  } as unknown as CanvasRenderingContext2D;
}

function makeIfuLoadPayload(overrides: Record<string, unknown> = {}) {
  const nx = 4;
  const ny = 4;
  const nspec = 8;
  const grid = Array<number | null>(nx * ny).fill(1.5);
  return {
    status: 'ok',
    metadata: {
      name: 'TestCube',
      source: 'demo',
      telescope: 'MUSE',
      nx,
      ny,
      nspec,
      flux_unit: 'erg/s/cm2',
      vmin: -200,
      vmax: 200,
      rms_noise: 0.1,
      default_ch_min: 1,
      default_ch_max: 6,
      redshift: 0.1,
      spectral_axis: {
        velocity_kms: [-200, -140, -80, -20, 40, 100, 160, 220],
        wavelength_a: [7210, 7211, 7212, 7213, 7214, 7215, 7216, 7217],
        dv_kms: 60,
        ctype3: 'VRAD',
        cunit3: 'km/s',
        rest_freq_hz: null,
        rest_wav_a: 6564.614,
      },
    },
    moments: {
      nx,
      ny,
      ch_min: 1,
      ch_max: 6,
      channel: 3,
      channel_v_kms: -20,
      sigma_clip: 2.5,
      rms_noise: 0.1,
      threshold: 0.25,
      dv_kms: 60,
      m0: grid,
      m1: grid.map((v, i) => (v === null ? null : (i - 8) * 10)),
      m2: grid.map(() => 20),
      channel_slice: grid,
      m0_min: 0,
      m0_max: 3,
      m1_min: -80,
      m1_max: 80,
      m2_min: 0,
      m2_max: 40,
      slice_min: 0,
      slice_max: 3,
      valid_spaxels: 16,
      elapsed_ms: 2.4,
    },
    center_spaxel: {
      x: 2,
      y: 2,
      box_radius: 0,
      npix_averaged: 1,
      velocity_kms: [-200, -140, -80, -20, 40, 100, 160, 220],
      wavelength_a: [7210, 7211, 7212, 7213, 7214, 7215, 7216, 7217],
      flux: [0.1, 0.4, 1.2, 2.5, 1.8, 0.6, 0.2, 0.05],
      peak_flux: 2.5,
      peak_v_kms: -20,
      v_centroid_kms: -5,
      sigma_v_kms: 55,
      fwhm_kms: 129,
      integrated_flux: 410,
      flux_unit: 'erg/s/cm2',
    },
    ...overrides,
  };
}

function makeJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function makeDirectJsonResponse(body: unknown, status = 200): Response {
  const res = new Response('', {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
  Object.defineProperty(res, 'json', {
    value: async () => body,
  });
  return res;
}

describe('Hdf5Modal hardening (offline)', () => {
  it('sets dialog aria-labelledby and tabindex, toggles aria-hidden, guards drag-out clicks, and closes on Escape', async () => {
    await withDom(async ({ window, document }) => {
      const origFetch = globalThis.fetch;
      const prevOpen = store.get().hdf5ModalOpen;
      const prevTab = store.get().hdf5ModalTab;
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/api/fs/list')) {
          return makeJsonResponse({ current_dir: '/tmp', parent_dir: '/', entries: [] });
        }
        if (url.includes('/api/catalog/columns')) {
          return makeJsonResponse({
            loaded_count: 0,
            row_count: 0,
            join_mode: 'left',
            join_elapsed_ms: 0,
            catalogs: [],
            columns: [],
          });
        }
        return makeJsonResponse({ error: 'Not found' }, 404);
      }) as typeof fetch;

      try {
        store.patch({ hdf5ModalOpen: false, hdf5ModalTab: 'local' });
        const opener = document.createElement('button');
        document.body.appendChild(opener);
        opener.focus();

        const modal = new Hdf5Modal();
        document.body.appendChild(modal.el);

        assert.equal(modal.el.getAttribute('aria-hidden'), 'true');
        const dialog = modal.el.querySelector<HTMLElement>('[role="dialog"]')!;
        assert.equal(dialog.getAttribute('aria-modal'), 'true');
        assert.equal(dialog.getAttribute('aria-labelledby'), 'sim-modal-title');
        assert.equal(dialog.getAttribute('tabindex'), '-1');
        assert.ok(modal.el.querySelector('#sim-modal-title'));

        modal.open('local');
        await flushAsync();
        assert.equal(modal.isOpen(), true);
        assert.equal(modal.el.getAttribute('aria-hidden'), 'false');

        // Pointer drag starting inside dialog and releasing on backdrop must not close modal.
        dialog.dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true, button: 0 }) as unknown as Event);
        modal.el.dispatchEvent(new window.MouseEvent('mouseup', { bubbles: true, button: 0 }) as unknown as Event);
        modal.el.dispatchEvent(new window.MouseEvent('click', { bubbles: true, button: 0 }) as unknown as Event);
        assert.equal(modal.isOpen(), true);

        // Escape closes modal and restores aria-hidden.
        const pathInput = modal.el.querySelector<HTMLInputElement>('[data-slot="path-input"]')!;
        pathInput.focus();
        pathInput.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }) as unknown as Event);
        assert.equal(modal.isOpen(), false);
        assert.equal(modal.el.getAttribute('aria-hidden'), 'true');

        // Reopen and verify genuine backdrop click closes modal.
        modal.open('local');
        await flushAsync();
        assert.equal(modal.isOpen(), true);
        modal.el.dispatchEvent(new window.MouseEvent('mousedown', { bubbles: false, button: 0 }) as unknown as Event);
        modal.el.dispatchEvent(new window.MouseEvent('mouseup', { bubbles: false, button: 0 }) as unknown as Event);
        modal.el.dispatchEvent(new window.MouseEvent('click', { bubbles: false, button: 0 }) as unknown as Event);
        assert.equal(modal.isOpen(), false);

        modal.destroy();
        // Calling open/setActiveTab after destroy must be safe no-ops.
        modal.open('catalogs');
        modal.setActiveTab('local');
        assert.equal(modal.isOpen(), false);
        opener.remove();
      } finally {
        globalThis.fetch = origFetch;
        store.patch({ hdf5ModalOpen: prevOpen, hdf5ModalTab: prevTab });
      }
    });
  });

  it('aborts in-flight browse/inspect/open requests on close and destroy without showing stale errors', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      const prevOpen = store.get().hdf5ModalOpen;
      const prevTab = store.get().hdf5ModalTab;
      let browseAborted = false;
      let inspectAborted = false;
      let openAborted = false;
      let resolveCatalogRefresh: ((res: Response) => void) | null = null;

      globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const signal = init?.signal;
        if (url.includes('/api/fs/list')) {
          return new Promise<Response>((_resolve, reject) => {
            signal?.addEventListener('abort', () => {
              browseAborted = true;
              const err = new Error('aborted');
              err.name = 'AbortError';
              reject(err);
            });
          });
        }
        if (url.includes('/api/simulation/inspect')) {
          return new Promise<Response>((_resolve, reject) => {
            signal?.addEventListener('abort', () => {
              inspectAborted = true;
              const err = new Error('aborted');
              err.name = 'AbortError';
              reject(err);
            });
          });
        }
        if (url.includes('/api/simulation/open')) {
          return new Promise<Response>((_resolve, reject) => {
            signal?.addEventListener('abort', () => {
              openAborted = true;
              const err = new Error('aborted');
              err.name = 'AbortError';
              reject(err);
            });
          });
        }
        if (url.includes('/api/catalog/columns')) {
          return new Promise<Response>((resolve) => {
            resolveCatalogRefresh = resolve;
          });
        }
        return Promise.resolve(makeJsonResponse({ error: 'Not found' }, 404));
      }) as typeof fetch;

      try {
        store.patch({ hdf5ModalOpen: false, hdf5ModalTab: 'local' });
        const modal = new Hdf5Modal();
        document.body.appendChild(modal.el);
        modal.open('local');

        const pathInput = modal.el.querySelector<HTMLInputElement>('[data-slot="path-input"]')!;
        pathInput.value = '/scratch/halo.hdf5';
        modal.el.querySelector<HTMLButtonElement>('[data-action="inspect-path"]')!.click();
        // A set budget opens at once; Auto would first wait for the hanging inspect.
        modal.el.querySelector<HTMLButtonElement>('[data-budget-preset="1m"]')!.click();
        modal.el.querySelector<HTMLButtonElement>('[data-action="submit-path"]')!.click();

        modal.close({ silent: true });
        await flushAsync();

        assert.equal(browseAborted, true, 'close() must abort in-flight fs/list request');
        assert.equal(inspectAborted, true, 'close() must abort in-flight simulation/inspect request');
        assert.equal(openAborted, true, 'close() must abort in-flight simulation/open request');
        assert.notEqual(
          modal.el.querySelector('[data-slot="fs-count"]')?.textContent,
          'Offline',
          'aborted browse request must not render Offline error',
        );

        modal.destroy();

        // Resolving stale catalog overview after destroy must not throw or populate detached DOM.
        const finishRefresh = resolveCatalogRefresh as ((res: Response) => void) | null;
        if (finishRefresh) {
          finishRefresh(
            makeJsonResponse({
              loaded_count: 1,
              row_count: 50,
              join_mode: 'left',
              join_elapsed_ms: 1.2,
              catalogs: [{ family: 'tng', family_label: 'TNG', name: 'stale.hdf5', path: '/stale', snapshot_num: 99, id_column: 'SubfindID', matched_rows: 50, row_count: 50, column_count: 4 }],
              columns: ['a', 'b'],
            }),
          );
        }
        await flushAsync();
        assert.equal(modal.el.querySelector('[data-slot="cat-attached-meta"]')?.textContent, 'None loaded');
      } finally {
        globalThis.fetch = origFetch;
        store.patch({ hdf5ModalOpen: prevOpen, hdf5ModalTab: prevTab });
      }
    });
  });

  it('rejects empty, control-char, and oversized paths and escapes malicious HTML errors safely', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      const prevOpen = store.get().hdf5ModalOpen;
      const prevTab = store.get().hdf5ModalTab;
      const seenUrls: string[] = [];

      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        seenUrls.push(url);
        if (url.includes('/api/simulation/inspect')) {
          return makeJsonResponse({ error: '<img src=x onerror="alert(1)"> bad file' }, 400);
        }
        if (url.includes('/api/fs/list')) {
          return makeJsonResponse({ current_dir: '/tmp', parent_dir: null, entries: [] });
        }
        if (url.includes('/api/catalog/columns')) {
          return makeJsonResponse({ loaded_count: 0, row_count: 0, join_mode: 'left', join_elapsed_ms: 0, catalogs: [], columns: [] });
        }
        return makeJsonResponse({ error: 'Not found' }, 404);
      }) as typeof fetch;

      try {
        store.patch({ hdf5ModalOpen: false, hdf5ModalTab: 'local' });
        const modal = new Hdf5Modal();
        document.body.appendChild(modal.el);
        const pathInput = modal.el.querySelector<HTMLInputElement>('[data-slot="path-input"]')!;
        const feedback = modal.el.querySelector<HTMLElement>('[data-slot="feedback"]')!;
        const inspectBtn = modal.el.querySelector<HTMLButtonElement>('[data-action="inspect-path"]')!;
        const openBtn = modal.el.querySelector<HTMLButtonElement>('[data-action="submit-path"]')!;
        const inspectCard = modal.el.querySelector<HTMLElement>('[data-sim-inspect-card]')!;

        // Empty path
        pathInput.value = '   ';
        inspectBtn.click();
        assert.equal(feedback.classList.contains('is-error'), true);
        assert.equal(seenUrls.length, 0);

        // Control char path
        pathInput.value = '/tmp/bad\u0000name.hdf5';
        openBtn.click();
        assert.equal(feedback.classList.contains('is-error'), true);
        assert.match(feedback.textContent ?? '', /control/i);
        assert.equal(seenUrls.length, 0);

        // Oversized path
        pathInput.value = `/${'a'.repeat(5000)}.hdf5`;
        inspectBtn.click();
        assert.equal(inspectCard.dataset.inspectState, 'error');
        assert.match(inspectCard.textContent ?? '', /maximum supported length/i);
        assert.equal(seenUrls.length, 0);

        // Safe error escaping and role="alert"
        pathInput.value = '/tmp/evil.hdf5';
        inspectBtn.click();
        await flushAsync();
        assert.equal(inspectCard.dataset.inspectState, 'error');
        assert.equal(inspectCard.querySelector('img'), null, 'error HTML must be escaped');
        const alertEl = inspectCard.querySelector('[role="alert"]');
        assert.ok(alertEl, 'error message must be inside role="alert"');
        assert.ok(alertEl.textContent?.includes('<img src=x onerror="alert(1)">'));

        modal.destroy();
      } finally {
        globalThis.fetch = origFetch;
        store.patch({ hdf5ModalOpen: prevOpen, hdf5ModalTab: prevTab });
      }
    });
  });

  it('validates catalog snapshot bounds, rejects non-object JSON, and sanitizes NaN/Inf/negative payloads', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      const prevOpen = store.get().hdf5ModalOpen;
      const prevTab = store.get().hdf5ModalTab;
      const openBodies: Array<Record<string, unknown>> = [];
      const catBodies: Array<Record<string, unknown>> = [];
      let inspectPayload: unknown = null;
      let fsPayload: unknown = [];

      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/api/fs/list')) {
          return makeDirectJsonResponse(fsPayload);
        }
        if (url.includes('/api/simulation/inspect')) {
          return makeJsonResponse(inspectPayload);
        }
        if (url.includes('/api/simulation/open')) {
          openBodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
          return makeDirectJsonResponse({
            meta: { name: 'CleanHalo', num_cells: Number.NaN, redshift: Number.POSITIVE_INFINITY },
            streaming_stats: {
              cells_loaded: Number.NaN,
              raw_cells_scanned: Number.NaN,
              shards_read: -2,
              shards_total: Number.NaN,
              shards_skipped: -1,
              elapsed_ms: Number.POSITIVE_INFINITY,
              unit_warnings: 'not-an-array',
            },
          });
        }
        if (url.includes('/api/catalog/load')) {
          catBodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
          return makeDirectJsonResponse({
            loaded_count: 1,
            row_count: Number.NaN,
            join_mode: 'left',
            join_elapsed_ms: Number.NaN,
            catalogs: [
              {
                family: 'tng',
                family_label: 'TNG',
                name: 'cat.hdf5',
                path: '/tmp/cat.hdf5',
                snapshot_num: 99,
                id_column: 'SubfindID',
                matched_rows: Number.NaN,
                row_count: Number.NaN,
                column_count: Number.NaN,
              },
            ],
            columns: ['c1'],
          });
        }
        if (url.includes('/api/catalog/columns')) {
          return makeJsonResponse({ loaded_count: 0, row_count: 0, join_mode: 'left', join_elapsed_ms: 0, catalogs: [], columns: [] });
        }
        return makeJsonResponse({ error: 'Not found' }, 404);
      }) as typeof fetch;

      try {
        store.patch({ hdf5ModalOpen: false, hdf5ModalTab: 'local' });
        const modal = new Hdf5Modal();
        document.body.appendChild(modal.el);

        // Non-object fs/list response fails cleanly.
        modal.open('local');
        await flushAsync();
        assert.equal(modal.el.querySelector('[data-slot="fs-count"]')?.textContent, 'Unavailable');

        // Malformed inspection JSON (null) fails cleanly.
        const pathInput = modal.el.querySelector<HTMLInputElement>('[data-slot="path-input"]')!;
        pathInput.value = '/tmp/cube.hdf5';
        modal.el.querySelector<HTMLButtonElement>('[data-action="inspect-path"]')!.click();
        await flushAsync();
        assert.equal(modal.el.querySelector<HTMLElement>('[data-sim-inspect-card]')?.dataset.inspectState, 'error');

        // Negative counts and overflow dimensions sanitize cleanly.
        inspectPayload = {
          name: 'OverflowCube',
          total_size_gb: -5,
          grid_dims: [1e150, 1e150, 1e150],
          part_counts: [{ type: 'gas', count: -10 }, { type: 'extra', count: -99 }],
          inspect_ms: -4,
        };
        modal.el.querySelector<HTMLButtonElement>('[data-action="inspect-path"]')!.click();
        await flushAsync();
        const inspectCard = modal.el.querySelector<HTMLElement>('[data-sim-inspect-card]')!;
        assert.equal(inspectCard.dataset.inspectState, 'ready');
        assert.equal((inspectCard.textContent ?? '').includes('NaN'), false);
        assert.equal((inspectCard.textContent ?? '').includes('Infinity'), false);

        // Negative radius must not leak into /api/simulation/open payload; finite center XYZ passes.
        const radiusInput = modal.el.querySelector<HTMLInputElement>('[data-slot="region-radius"]')!;
        radiusInput.value = '-50';
        modal.el.querySelector<HTMLInputElement>('[data-slot="region-cx"]')!.value = '10';
        modal.el.querySelector<HTMLInputElement>('[data-slot="region-cy"]')!.value = '20';
        modal.el.querySelector<HTMLInputElement>('[data-slot="region-cz"]')!.value = '30';
        modal.el.querySelector<HTMLButtonElement>('[data-action="submit-path"]')!.click();
        await flushAsync();
        assert.equal(openBodies.length, 1);
        assert.equal('radius_kpc' in openBodies[0], false);
        assert.deepEqual(openBodies[0].center_kpc, [10, 20, 30]);
        assert.equal((modal.el.querySelector('[data-slot="feedback"]')?.textContent ?? '').includes('NaN'), false);

        // Snapshot bounds check on Supplementary Catalogs tab.
        modal.open('catalogs');
        const catPath = modal.el.querySelector<HTMLInputElement>('[data-slot="cat-path-input"]')!;
        const catSnap = modal.el.querySelector<HTMLInputElement>('[data-slot="cat-snapshot-input"]')!;
        const catAttach = modal.el.querySelector<HTMLButtonElement>('[data-action="cat-attach"]')!;
        const catFeedback = modal.el.querySelector<HTMLElement>('[data-slot="cat-feedback"]')!;
        catPath.value = '/tmp/cat.hdf5';

        for (const badSnap of ['-1', '1001', '99.5', '0x10', '1e2', '99.0']) {
          catSnap.value = badSnap;
          catAttach.click();
          await flushAsync();
          assert.equal(catFeedback.classList.contains('is-error'), true);
          assert.equal(catBodies.length, 0, `invalid snapshot ${badSnap} must not be posted`);
        }

        catSnap.value = '99';
        catAttach.click();
        await flushAsync();
        assert.equal(catBodies.length, 1);
        assert.equal(catBodies[0].snapshot, 99);
        assert.equal((modal.el.querySelector('[data-slot="cat-attached-meta"]')?.textContent ?? '').includes('NaN'), false);
        assert.equal((modal.el.querySelector('[data-slot="cat-attached-list"]')?.textContent ?? '').includes('NaN'), false);

        // Malformed fs entries (negative shards, NaN bytes) render cleanly.
        fsPayload = {
          current_dir: '/tmp',
          parent_dir: null,
          entries: [
            { name: 'bad_entry', path: '/tmp/bad', is_dir: true, size_bytes: Number.NaN, shard_count: -3, is_hdf5: false, is_snapshot_dir: true },
            { name: 'valid.hdf5', path: '/tmp/valid.hdf5', is_dir: false, size_bytes: Number.NaN, is_hdf5: true },
          ],
        };
        modal.setActiveTab('local');
        modal.el.querySelector<HTMLButtonElement>('[data-action="fs-refresh"]')!.click();
        await flushAsync();
        assert.equal((modal.el.querySelector('[data-slot="fs-entries"]')?.textContent ?? '').includes('NaN'), false);

        modal.destroy();
      } finally {
        globalThis.fetch = origFetch;
        store.patch({ hdf5ModalOpen: prevOpen, hdf5ModalTab: prevTab });
      }
    });
  });
});

describe('IfuViewerModal hardening (offline)', () => {
  it('sanitizes pure WCS, redshift, wavelength, and FOV helper edge cases', () => {
    assert.equal(resolveIfuCubeRedshift({ redshift: Number.NaN }, 0.25), 0.25);
    assert.equal(resolveIfuCubeRedshift({ redshift: -1 }, -0.5), 0);
    assert.equal(resolveIfuCubeRedshift({ redshift: 0.42 }, 0.1), 0.42);

    assert.equal(observedLineWavelengthA(Number.NaN, 0.5), 0);
    assert.equal(observedLineWavelengthA(-10, 0.5), 0);
    assert.ok(Math.abs(observedLineWavelengthA(5000, 0.2) - 6000) < 1e-6);

    assert.equal(syntheticIfuFovSpaxels(10, 0), 16);
    assert.equal(syntheticIfuFovSpaxels(Number.NaN, 0.2), 16);
    assert.equal(syntheticIfuFovSpaxels(-5, 0.2), 16);
    assert.equal(syntheticIfuFovSpaxels(0.1, 1.0), 4);
    assert.equal(syntheticIfuFovSpaxels(100, 0.2), 64);

    const badWcs = buildIfuSpatialWcs({ nx: Number.NaN, ny: -5 }, Number.NaN);
    assert.equal(Number.isFinite(badWcs.halfExtentKpc), true);
    assert.ok(badWcs.halfExtentKpc >= 1);

    const physWcs = buildIfuSpatialWcs(
      {
        nx: 10,
        ny: 20,
        ctype: ['OFFSET-X', 'OFFSET-Y', 'VRAD'],
        cunit: ['kpc', 'kpc', 'km/s'],
        cdelt: [0.5, 0.5, 10],
      },
      0,
    );
    assert.ok(Math.abs(physWcs.halfExtentKpc - 5) < 1e-6);
  });

  it('closes on Escape, yields to inner DS9 overlay, guards drag-out clicks, and updates aperture aria-pressed', async () => {
    await withDom(async ({ window, document }) => {
      const origFetch = globalThis.fetch;
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/api/science/synthetic-ifu/instruments')) {
          return makeJsonResponse({ instruments: [] });
        }
        if (url.includes('/api/ifu/load')) {
          return makeJsonResponse(makeIfuLoadPayload());
        }
        return makeJsonResponse({});
      }) as typeof fetch;

      try {
        const modal = new IfuViewerModal();
        document.body.appendChild(modal.el);
        const card = modal.el.querySelector<HTMLElement>('.ifu-card')!;

        modal.open();
        await flushAsync();
        assert.equal(modal.isOpen(), true);
        assert.equal(modal.el.getAttribute('aria-hidden'), 'false');

        // Aperture buttons maintain aria-pressed state.
        const ap0 = modal.el.querySelector<HTMLButtonElement>('[data-ifu-aperture="0"]')!;
        const ap1 = modal.el.querySelector<HTMLButtonElement>('[data-ifu-aperture="1"]')!;
        assert.equal(ap0.getAttribute('aria-pressed'), 'true');
        assert.equal(ap1.getAttribute('aria-pressed'), 'false');
        ap1.click();
        assert.equal(ap0.getAttribute('aria-pressed'), 'false');
        assert.equal(ap1.getAttribute('aria-pressed'), 'true');

        // Pointer drag starting inside card and releasing on backdrop must not close modal.
        card.dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true, button: 0 }) as unknown as Event);
        modal.el.dispatchEvent(new window.MouseEvent('mouseup', { bubbles: true, button: 0 }) as unknown as Event);
        modal.el.dispatchEvent(new window.MouseEvent('click', { bubbles: true, button: 0 }) as unknown as Event);
        assert.equal(modal.isOpen(), true);

        // When inner DS9 overlay is open, Escape must not close IfuViewerModal.
        const ds9Overlay = modal.el.querySelector<HTMLElement>('.obs2d-ds9-overlay')!;
        ds9Overlay.classList.add('open');
        document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }) as unknown as Event);
        assert.equal(modal.isOpen(), true);
        ds9Overlay.classList.remove('open');

        // Escape closes IfuViewerModal once no inner overlay is open.
        document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }) as unknown as Event);
        assert.equal(modal.isOpen(), false);
        assert.equal(modal.el.getAttribute('aria-hidden'), 'true');

        modal.destroy();
        // Calling open/loadCube after destroy must be safe no-ops.
        modal.open();
        await modal.loadCube({ demo: 'muse_halpha' });
        assert.equal(modal.isOpen(), false);
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });

  it('aborts in-flight requests and cancels debounced moment timer on close/dispose', async () => {
    await withDom(async ({ window, document }) => {
      const origFetch = globalThis.fetch;
      let loadAborted = false;
      let instrumentsAborted = false;
      let momentsCalls = 0;

      globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const signal = init?.signal;
        if (url.includes('/api/science/synthetic-ifu/instruments')) {
          return new Promise<Response>((_resolve, reject) => {
            signal?.addEventListener('abort', () => {
              instrumentsAborted = true;
              const err = new Error('aborted');
              err.name = 'AbortError';
              reject(err);
            });
          });
        }
        if (url.includes('/api/ifu/load')) {
          return new Promise<Response>((_resolve, reject) => {
            signal?.addEventListener('abort', () => {
              loadAborted = true;
              const err = new Error('aborted');
              err.name = 'AbortError';
              reject(err);
            });
          });
        }
        if (url.includes('/api/ifu/moments')) {
          momentsCalls += 1;
          return Promise.resolve(makeJsonResponse(makeIfuLoadPayload().moments));
        }
        return Promise.resolve(makeJsonResponse({ error: 'Not found' }, 404));
      }) as typeof fetch;

      try {
        const modal = new IfuViewerModal();
        document.body.appendChild(modal.el);
        modal.open();

        // Trigger debounced moments refresh and immediately close before timer fires.
        const chMin = modal.el.querySelector<HTMLInputElement>('[data-ifu-chmin]')!;
        chMin.value = '2';
        chMin.dispatchEvent(new window.Event('input', { bubbles: true }) as unknown as Event);
        modal.close({ silent: true });
        await flushAsync(90);

        assert.equal(loadAborted, true, 'close() must abort in-flight /api/ifu/load');
        assert.equal(momentsCalls, 0, 'close() must cancel debounced /api/ifu/moments timer');
        assert.equal(modal.el.querySelector('[data-ifu-status]')?.classList.contains('error'), false);

        modal.destroy();
        await flushAsync();
        assert.equal(instrumentsAborted, true, 'destroy() must abort in-flight instruments request');
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });

  it('handles plain-text 500, malformed JSON, invalid paths, clamped sliders, and NaN/large spectra safely', async () => {
    await withDom(async ({ window, document }) => {
      const origFetch = globalThis.fetch;
      const origCreateObjectUrl = URL.createObjectURL;
      const origRevokeObjectUrl = URL.revokeObjectURL;
      const origAnchorClick = window.HTMLAnchorElement.prototype.click;
      const seenLoadPaths: string[] = [];
      let nextLoadMode: 'text500' | 'badjson' | 'valid' | 'nan_large' = 'text500';
      const createdBlobs: Blob[] = [];

      URL.createObjectURL = ((blob: Blob) => {
        createdBlobs.push(blob);
        return 'blob:offline-test';
      }) as typeof URL.createObjectURL;
      URL.revokeObjectURL = (() => {}) as typeof URL.revokeObjectURL;
      window.HTMLAnchorElement.prototype.click = () => {};

      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/api/science/synthetic-ifu/instruments')) {
          return makeJsonResponse({
            instruments: [
              {
                id: 'muse',
                display_name: 'MUSE',
                resolving_power: 3000,
                spaxel_arcsec: 0.2,
                fov_arcsec: 0.8,
                psf_fwhm_arcsec: 0.6,
                default_line_name: 'Halpha',
                reference: 'ref',
              },
            ],
          });
        }
        if (url.includes('/api/ifu/load')) {
          const body = JSON.parse(String(init?.body ?? '{}')) as { path?: string };
          if (body.path) seenLoadPaths.push(body.path);
          if (nextLoadMode === 'text500') {
            return new Response('Internal server boom', { status: 500, headers: { 'Content-Type': 'text/plain' } });
          }
          if (nextLoadMode === 'badjson') {
            return makeJsonResponse({ metadata: null, moments: [] });
          }
          if (nextLoadMode === 'nan_large') {
            const count = 12000;
            const velocity: number[] = [];
            const flux: number[] = [];
            const wave: number[] = [];
            for (let i = 0; i < count; i += 1) {
              velocity.push(i === 10 ? Number.NaN : i - 6000);
              flux.push(i === 11 ? Number.POSITIVE_INFINITY : Math.sin(i / 200));
              wave.push(i === 12 ? Number.NaN : 6560 + i * 0.01);
            }
            const payload = makeIfuLoadPayload();
            payload.center_spaxel.velocity_kms = velocity;
            payload.center_spaxel.flux = flux;
            payload.center_spaxel.wavelength_a = wave;
            return makeDirectJsonResponse(payload);
          }
          return makeJsonResponse(makeIfuLoadPayload());
        }
        if (url.includes('/api/ifu/moments')) {
          return makeJsonResponse(makeIfuLoadPayload().moments);
        }
        return makeJsonResponse({});
      }) as typeof fetch;

      try {
        const modal = new IfuViewerModal();
        document.body.appendChild(modal.el);
        const specCanvas = modal.el.querySelector<HTMLCanvasElement>('[data-ifu-canvas="spectrum"]')!;
        specCanvas.getContext = (() => makeStubCanvasContext()) as unknown as typeof specCanvas.getContext;
        const statusEl = modal.el.querySelector<HTMLElement>('[data-ifu-status]')!;

        modal.open();
        await flushAsync();
        assert.equal(statusEl.classList.contains('error'), true);
        assert.match(statusEl.textContent ?? '', /HTTP 500/);

        // Malformed JSON payload reports error cleanly.
        nextLoadMode = 'badjson';
        await modal.loadCube({ demo: 'muse_halpha' });
        assert.equal(statusEl.classList.contains('error'), true);
        assert.match(statusEl.textContent ?? '', /Malformed/i);

        // Control char and oversized paths are blocked before fetch.
        await modal.loadCube({ path: '/tmp/cube\u0007.fits' });
        assert.match(statusEl.textContent ?? '', /control/i);
        await modal.loadCube({ path: `/${'b'.repeat(5000)}.fits` });
        assert.match(statusEl.textContent ?? '', /maximum supported length/i);
        assert.equal(seenLoadPaths.length, 0);

        // Valid load + slider clamping.
        nextLoadMode = 'valid';
        await modal.loadCube({ demo: 'muse_halpha' });
        assert.equal(statusEl.classList.contains('error'), false);

        const chMin = modal.el.querySelector<HTMLInputElement>('[data-ifu-chmin]')!;
        const chMax = modal.el.querySelector<HTMLInputElement>('[data-ifu-chmax]')!;
        const chCur = modal.el.querySelector<HTMLInputElement>('[data-ifu-chcur]')!;
        chMin.value = '6';
        chMax.value = '2';
        chCur.value = '999';
        chMin.dispatchEvent(new window.Event('input', { bubbles: true }) as unknown as Event);
        assert.equal(chMin.value, '6');
        assert.equal(chMax.value, '6');
        assert.equal(chCur.value, '7');

        // Large spectrum with NaN/Inf renders and exports CSV cleanly without throwing.
        nextLoadMode = 'nan_large';
        await modal.loadCube({ demo: 'muse_halpha' });
        modal.el.querySelector<HTMLButtonElement>('[data-ifu-export-csv]')!.click();
        assert.equal(createdBlobs.length, 1, 'CSV export should create a Blob');
        const csvText = await createdBlobs[0].text();
        assert.equal(csvText.includes('NaN'), false);
        assert.equal(csvText.includes('Infinity'), false);

        modal.destroy();
      } finally {
        globalThis.fetch = origFetch;
        URL.createObjectURL = origCreateObjectUrl;
        URL.revokeObjectURL = origRevokeObjectUrl;
        window.HTMLAnchorElement.prototype.click = origAnchorClick;
      }
    });
  });

  it('resets pending Hdf5Modal inspect/catalog loading states and IfuViewerModal loading status on close/reopen', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      const prevOpen = store.get().hdf5ModalOpen;
      const prevTab = store.get().hdf5ModalTab;
      let holdIfuSecondLoad = false;

      globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const signal = init?.signal;
        if (url.includes('/api/fs/list')) {
          return Promise.resolve(makeJsonResponse({ current_dir: '/tmp', parent_dir: null, entries: [] }));
        }
        if (url.includes('/api/catalog/columns')) {
          return Promise.resolve(makeJsonResponse({ loaded_count: 0, row_count: 0, join_mode: 'left', join_elapsed_ms: 0, catalogs: [], columns: [] }));
        }
        if (url.includes('/api/simulation/inspect') || url.includes('/api/catalog/inspect') || url.includes('/api/catalog/load')) {
          return new Promise<Response>((_resolve, reject) => {
            signal?.addEventListener('abort', () => {
              const err = new Error('aborted');
              err.name = 'AbortError';
              reject(err);
            });
          });
        }
        if (url.includes('/api/science/synthetic-ifu/instruments')) {
          return Promise.resolve(makeJsonResponse({ instruments: [] }));
        }
        if (url.includes('/api/ifu/load')) {
          if (!holdIfuSecondLoad) {
            return Promise.resolve(makeJsonResponse(makeIfuLoadPayload()));
          }
          return new Promise<Response>((_resolve, reject) => {
            signal?.addEventListener('abort', () => {
              const err = new Error('aborted');
              err.name = 'AbortError';
              reject(err);
            });
          });
        }
        if (url.includes('/api/ifu/moments')) {
          return Promise.resolve(makeJsonResponse(makeIfuLoadPayload().moments));
        }
        return Promise.resolve(makeJsonResponse({ error: 'Not found' }, 404));
      }) as typeof fetch;

      try {
        // 1. Hdf5Modal: cancelling while simulation inspect, catalog inspect, and catalog load are in flight
        store.patch({ hdf5ModalOpen: false, hdf5ModalTab: 'local' });
        const hdf5Modal = new Hdf5Modal();
        document.body.appendChild(hdf5Modal.el);
        hdf5Modal.open('local');
        await flushAsync();

        hdf5Modal.el.querySelector<HTMLInputElement>('[data-slot="path-input"]')!.value = '/tmp/pending.hdf5';
        hdf5Modal.el.querySelector<HTMLButtonElement>('[data-action="inspect-path"]')!.click();
        const simInspectCard = hdf5Modal.el.querySelector<HTMLElement>('[data-sim-inspect-card]')!;
        assert.equal(simInspectCard.dataset.inspectState, 'loading');
        assert.equal(simInspectCard.classList.contains('is-loading'), true);

        hdf5Modal.open('catalogs');
        hdf5Modal.el.querySelector<HTMLInputElement>('[data-slot="cat-path-input"]')!.value = '/tmp/pending_cat.hdf5';
        hdf5Modal.el.querySelector<HTMLButtonElement>('[data-action="cat-inspect"]')!.click();
        const catInspectCard = hdf5Modal.el.querySelector<HTMLElement>('[data-slot="cat-inspect-card"]')!;
        assert.equal(catInspectCard.dataset.inspectState, 'loading');

        hdf5Modal.el.querySelector<HTMLButtonElement>('[data-action="cat-attach"]')!.click();
        const catFeedback = hdf5Modal.el.querySelector<HTMLElement>('[data-slot="cat-feedback"]')!;
        assert.match(catFeedback.textContent ?? '', /Loading & auto-joining/);

        // Close cancels pending work and clears stuck skeletons and loading text
        hdf5Modal.close({ silent: true });
        hdf5Modal.open('local');
        await flushAsync();

        assert.equal(simInspectCard.hidden, true);
        assert.equal(simInspectCard.dataset.inspectState, 'idle');
        assert.equal(simInspectCard.classList.contains('is-loading'), false);
        assert.equal(catInspectCard.hidden, true);
        assert.equal(catInspectCard.dataset.inspectState, 'idle');
        assert.equal(catInspectCard.classList.contains('is-loading'), false);
        assert.equal(catFeedback.textContent ?? '', '');
        hdf5Modal.destroy();

        // 2. IfuViewerModal: closing while a reload is in flight restores prior loaded status on reopen
        const ifuModal = new IfuViewerModal();
        document.body.appendChild(ifuModal.el);
        const specCanvas = ifuModal.el.querySelector<HTMLCanvasElement>('[data-ifu-canvas="spectrum"]')!;
        specCanvas.getContext = (() => makeStubCanvasContext()) as unknown as typeof specCanvas.getContext;
        const statusEl = ifuModal.el.querySelector<HTMLElement>('[data-ifu-status]')!;

        ifuModal.open();
        await flushAsync();
        const firstLoadedText = statusEl.textContent ?? '';
        assert.match(firstLoadedText, /^Loaded /);

        holdIfuSecondLoad = true;
        void ifuModal.loadCube({ path: '/tmp/in_flight_cube.fits' });
        assert.match(statusEl.textContent ?? '', /Loading FITS cube/);

        ifuModal.close({ silent: true });
        ifuModal.open();
        await flushAsync();
        assert.equal(statusEl.textContent, firstLoadedText);
        assert.equal(statusEl.classList.contains('error'), false);
        ifuModal.destroy();
      } finally {
        globalThis.fetch = origFetch;
        store.patch({ hdf5ModalOpen: prevOpen, hdf5ModalTab: prevTab });
      }
    });
  });
});
