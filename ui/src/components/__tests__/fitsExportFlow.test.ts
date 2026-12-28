import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { decodeBinaryPayload } from '../../api/binaryPayload';
import { withDom } from '../../test/domHarness';
import { ExportModal, type ExportContext } from '../ExportModal';
import { Observatory2DInspector, type Map2DDescriptor } from '../Observatory2DInspector';

function makeMockExportContext(overrides: Partial<ExportContext> = {}): ExportContext {
  return {
    scale: 'CGM',
    objectId: 'tng50_halo_488530',
    galaxyLabel: 'TNG50-1 Halo 488530',
    suite: 'TNG50-1',
    bKpc: 50,
    rVirKpc: 210,
    redshift: 0.15,
    activeField: 'OVI',
    activeTab: 'spectra',
    theme: 'dark',
    rUV: 20000,
    snr: 25,
    azimuthDeg: 0,
    inclinationDeg: 60,
    capture3dDataUrl: async () => null,
    captureRightCanvases: () => [],
    serializeSession: () => ({}),
    getCatalogRows: () => [],
    ...overrides,
  };
}

describe('FITS export UI runtime behavior (Observatory2DInspector & ExportModal)', () => {
  it('Observatory2DInspector.exportActiveMapFits flips row order for yUp:false and preserves row order for yUp:true', async () => {
    await withDom(async ({ window }) => {
      const postedBodies: Array<Record<string, unknown>> = [];
      const notifications: Array<{ msg: string; sub?: string }> = [];
      const downloadedNames: string[] = [];

      const origFetch = globalThis.fetch;
      const origCreateObjectUrl = URL.createObjectURL;
      const origRevokeObjectUrl = URL.revokeObjectURL;
      const origAnchorClick = window.HTMLAnchorElement.prototype.click;

      globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
        postedBodies.push(decodeBinaryPayload((init!.body as Uint8Array<ArrayBuffer>).buffer) as Record<string, unknown>);
        return new Response(new Uint8Array([83, 73, 77, 80]), {
          status: 200,
          headers: {
            'x-cgs-fits-shape': '3x2',
            'x-cgs-fits-blocks': '2',
          },
        });
      }) as typeof fetch;
      URL.createObjectURL = () => 'blob:mock-fits';
      URL.revokeObjectURL = () => {};
      window.HTMLAnchorElement.prototype.click = function clickMock(this: HTMLAnchorElement) {
        downloadedNames.push(this.download);
      };

      try {
        // 3x2 grid: top row = [10, 20, 30], bottom row = [40, 50, 60] when yUp: false
        let currentMap: Map2DDescriptor = {
          width: 3,
          height: 2,
          values: new Float32Array([10, 20, 30, 40, 50, 60]),
          yUp: false,
          unit: 'Jy/beam',
          label: '1.4 GHz stokes_i',
          halfExtentKpc: 50,
          redshift: 0.05,
        };

        const inspector = new Observatory2DInspector({
          scopeId: 'ro-test',
          isHostOpen: () => true,
          getActiveMap: () => currentMap,
          onRedraw: () => {},
          onNotify: (msg, sub) => notifications.push({ msg, sub }),
        });

        await inspector.exportActiveMapFits();
        assert.equal(postedBodies.length, 1);
        assert.deepEqual(postedBodies[0].values, new Float32Array([40, 50, 60, 10, 20, 30]));
        assert.equal(postedBodies[0].nx, 3);
        assert.equal(postedBodies[0].ny, 2);
        assert.equal(downloadedNames[0], 'halosight_1_4_ghz_stokes_i_2d.fits');
        assert.equal(notifications[0]?.msg, 'Exported 2D FITS (WCS)');

        // yUp: true preserves row order unchanged (bottom-up FITS order already)
        currentMap = {
          ...currentMap,
          yUp: true,
          values: new Float32Array([1, 2, Number.NaN, 4, 5, 6]),
        };
        await inspector.exportActiveMapFits();
        assert.equal(postedBodies.length, 2);
        assert.deepEqual(postedBodies[1].values, new Float32Array([1, 2, Number.NaN, 4, 5, 6]));

        inspector.destroy();
      } finally {
        globalThis.fetch = origFetch;
        URL.createObjectURL = origCreateObjectUrl;
        URL.revokeObjectURL = origRevokeObjectUrl;
        window.HTMLAnchorElement.prototype.click = origAnchorClick;
      }
    });
  });

  it('ExportModal.downloadFitsWcs posts /api/export/fits-2d and /api/export/fits-cube and surfaces errors', async () => {
    await withDom(async ({ window, document }) => {
      const requests: Array<{ url: string; body: Record<string, unknown> }> = [];
      const downloadedNames: string[] = [];

      const origFetch = globalThis.fetch;
      const origCreateObjectUrl = URL.createObjectURL;
      const origRevokeObjectUrl = URL.revokeObjectURL;
      const origAnchorClick = window.HTMLAnchorElement.prototype.click;

      let failNext = false;
      globalThis.fetch = (async (url: RequestInfo | URL, init?: RequestInit) => {
        const body =
          typeof init?.body === 'string'
            ? (JSON.parse(init.body) as Record<string, unknown>)
            : {};
        requests.push({ url: String(url), body });
        if (failNext) {
          return new Response(JSON.stringify({ error: 'Invalid grid_n' }), {
            status: 400,
            headers: { 'content-type': 'application/json' },
          });
        }
        return new Response(new Uint8Array([83, 73, 77, 80]), {
          status: 200,
          headers: {
            'x-cgs-fits-shape': String(url).includes('fits-cube') ? '48x48x48' : '128x128',
            'x-cgs-fits-blocks': '24',
          },
        });
      }) as typeof fetch;
      URL.createObjectURL = () => 'blob:mock-modal-fits';
      URL.revokeObjectURL = () => {};
      window.HTMLAnchorElement.prototype.click = function clickMock(this: HTMLAnchorElement) {
        downloadedNames.push(this.download);
      };

      const modal = new ExportModal({
        getContext: () => makeMockExportContext(),
        onImportSession: () => {},
      });
      document.body.appendChild(modal.el);

      try {
        const fieldSelect = modal.el.querySelector('[data-export-fits-field]') as HTMLSelectElement;
        const axisSelect = modal.el.querySelector('[data-export-fits-axis]') as HTMLSelectElement;
        const btn2d = modal.el.querySelector('[data-export-fits-2d]') as HTMLButtonElement;
        const btnCube = modal.el.querySelector('[data-export-fits-cube]') as HTMLButtonElement;
        const statusEl = modal.el.querySelector('[data-export-fits-status]') as HTMLElement;

        fieldSelect.value = 'OVI';
        axisSelect.value = 'x';
        btn2d.click();
        await new Promise((r) => setTimeout(r, 20));

        assert.equal(requests.length, 1);
        assert.ok(requests[0].url.endsWith('/api/export/fits-2d'));
        assert.deepEqual(requests[0].body, {
          field: 'OVI',
          axis: 'x',
          nx: 128,
          ny: 128,
          object_id: 'tng50_halo_488530',
          scale: 'CGM',
          suite: 'TNG50-1',
          redshift: 0.15,
        });
        assert.equal(downloadedNames[0], 'halosight_ovi_2d.fits');
        assert.ok(statusEl.textContent?.includes('Saved halosight_ovi_2d.fits (128x128, 24 blocks)'));

        fieldSelect.value = 'Xray';
        btnCube.click();
        await new Promise((r) => setTimeout(r, 20));

        assert.equal(requests.length, 2);
        assert.ok(requests[1].url.endsWith('/api/export/fits-cube'));
        assert.deepEqual(requests[1].body, {
          field: 'Xray',
          grid_n: 48,
          object_id: 'tng50_halo_488530',
          scale: 'CGM',
          suite: 'TNG50-1',
          redshift: 0.15,
        });
        assert.equal(downloadedNames[1], 'halosight_xray_3d.fits');
        assert.ok(statusEl.textContent?.includes('Saved halosight_xray_3d.fits (48x48x48, 24 blocks)'));

        failNext = true;
        btnCube.click();
        await new Promise((r) => setTimeout(r, 20));
        assert.equal(statusEl.textContent, 'FITS export failed: Invalid grid_n');
        assert.equal(btn2d.disabled, false);
        assert.equal(btnCube.disabled, false);
      } finally {
        modal.dispose();
        globalThis.fetch = origFetch;
        URL.createObjectURL = origCreateObjectUrl;
        URL.revokeObjectURL = origRevokeObjectUrl;
        window.HTMLAnchorElement.prototype.click = origAnchorClick;
      }
    });
  });
});
