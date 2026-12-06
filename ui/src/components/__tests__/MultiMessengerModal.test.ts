import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { withDom } from '../../test/domHarness';
import { store } from '../../state/store';
import { MultiMessengerModal } from '../MultiMessengerModal';

function makeMockBundle(kinds: string[]) {
  const vals = (v: number) => Array.from({ length: 16 }, () => v);
  return {
    snapshot_name: 'test-halo',
    source: 'demo-icm',
    num_cells: 100,
    size: 4,
    half_extent_kpc: 100,
    pixel_scale_kpc: 50,
    redshift: 0.05,
    view: 'face',
    elapsed_ms: 1.5,
    lx_soft_erg_s: 1e43,
    lx_hard_erg_s: 2e42,
    y500_kpc2: 1e-4,
    tsl_kev: 3.0,
    has_bfield: true,
    maps: kinds.map((kind, i) => ({
      kind,
      label: `Map ${kind}`,
      unit: kind === 'frb_dm' ? 'pc cm^-3' : 'erg s^-1 cm^-2 arcmin^-2',
      diverging: false,
      width: 4,
      height: 4,
      min: 0,
      max: (i + 1) * 10,
      p5: 0,
      p99: (i + 1) * 10,
      values: vals((i + 1) * 10),
    })),
  };
}

function makeMockSpectrum() {
  return {
    instrument: 'xrism_resolve',
    instrument_label: 'XRISM Resolve',
    fwhm_ev: 5.0,
    line_complex: 'FeXXV',
    line_label: 'Fe XXV',
    energy_kev: [6.6, 6.65, 6.7],
    flux_clean: [0.1, 1.0, 0.1],
    flux_convolved: [0.1, 0.9, 0.1],
    continuum: [0.05, 0.05, 0.05],
    rest_energy_kev: 6.7,
    v_los_mean_kms: 10,
    sigma_v_kms: 120,
    t_em_kev: 3.1,
    total_counts_rate: 1.2,
    markers: [],
    beam_dm_pc_cm3: 50,
    beam_rm_rad_m2: 12,
    beam_compton_y: 1e-5,
    beam_ksz_dt_uk: -2,
    x_kpc: 0,
    y_kpc: 0,
    aperture_kpc: 10,
    beam_cells: 5,
    elapsed_ms: 1.0,
  };
}

describe('MultiMessengerModal behavioral fixes (R23 science.maps)', () => {
  it('resolves duplicate panelKinds by kind instead of positional bundle.maps[idx]', async () => {
    await withDom(async () => {
      const fetchCalls: Array<{ url: string; body: Record<string, unknown> }> = [];
      const origFetch = globalThis.fetch;
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
        fetchCalls.push({ url, body });
        if (url.includes('/api/projections/map')) {
          // Simulate backend deduplication of requested maps
          const reqMaps = (body.maps as string[]) ?? ['xray_soft', 'compton_y', 'frb_dm', 'faraday_rm'];
          const unique = Array.from(new Set(reqMaps));
          return new Response(JSON.stringify(makeMockBundle(unique)), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response(JSON.stringify(makeMockSpectrum()), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }) as typeof fetch;

      const modal = new MultiMessengerModal();
      document.body.appendChild(modal.el);
      try {
        // Select duplicate 'xray_soft' in panel 1 (panel 0 is already 'xray_soft')
        const sel1 = modal.el.querySelector<HTMLSelectElement>('[data-mm-select="1"]')!;
        sel1.value = 'xray_soft';
        sel1.dispatchEvent(new Event('change'));
        await new Promise((r) => setTimeout(r, 20));

        // Backend deduplicated to 3 maps: ['xray_soft', 'frb_dm', 'faraday_rm'].
        // Panel 0 & 1 must both resolve 'xray_soft', panel 2 'frb_dm', panel 3 'faraday_rm'.
        const readout0 = modal.el.querySelector('[data-mm-readout="0"]')?.textContent ?? '';
        const readout1 = modal.el.querySelector('[data-mm-readout="1"]')?.textContent ?? '';
        const readout2 = modal.el.querySelector('[data-mm-readout="2"]')?.textContent ?? '';
        const readout3 = modal.el.querySelector('[data-mm-readout="3"]')?.textContent ?? '';

        assert.equal(readout0, readout1, 'duplicate panels must display the same map readout');
        assert.ok(readout2.includes('pc'), `panel 2 should show frb_dm readout, got: ${readout2}`);
        assert.notEqual(
          readout3,
          'Click pixel to extract beam',
          'trailing panel 3 must still resolve its map when earlier panels are duplicated',
        );
      } finally {
        modal.destroy();
        globalThis.fetch = origFetch;
      }
    });
  });

  it('forwards store.cloudyModel in /api/projections/map and /api/projections/fits and refetches on model change', async () => {
    await withDom(async () => {
      const prevModel = store.get().cloudyModel;
      store.patch({ cloudyModel: 'c23-fg20' });

      const mapPayloads: Array<Record<string, unknown>> = [];
      const fitsPayloads: Array<Record<string, unknown>> = [];
      const origFetch = globalThis.fetch;
      const origCreateObjectURL = URL.createObjectURL;
      const origRevokeObjectURL = URL.revokeObjectURL;
      URL.createObjectURL = () => 'blob:mock-fits';
      URL.revokeObjectURL = () => {};

      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
        if (url.includes('/api/projections/map')) {
          mapPayloads.push(body);
          return new Response(
            JSON.stringify(makeMockBundle(['xray_soft', 'compton_y', 'frb_dm', 'faraday_rm'])),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.includes('/api/projections/fits')) {
          fitsPayloads.push(body);
          return new Response(new Uint8Array([83, 73, 77, 80, 76, 69]), {
            status: 200,
            headers: { 'Content-Type': 'application/fits' },
          });
        }
        return new Response(JSON.stringify(makeMockSpectrum()), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }) as typeof fetch;

      const modal = new MultiMessengerModal();
      document.body.appendChild(modal.el);
      try {
        modal.open('icm');
        await new Promise((r) => setTimeout(r, 30));

        assert.ok(mapPayloads.length >= 1, 'expected /api/projections/map request on open');
        assert.equal(mapPayloads[mapPayloads.length - 1].model, 'c23-fg20');

        // Trigger FITS download
        const fitsBtn = modal.el.querySelector<HTMLButtonElement>('[data-mm-download-fits]')!;
        fitsBtn.click();
        await new Promise((r) => setTimeout(r, 20));
        assert.equal(fitsPayloads.length, 1);
        assert.equal(fitsPayloads[0].model, 'c23-fg20');

        // Changing cloudyModel while open must refetch maps with the new model
        const before = mapPayloads.length;
        store.patch({ cloudyModel: 'c17-fg11' });
        await new Promise((r) => setTimeout(r, 20));
        assert.ok(mapPayloads.length > before, 'cloudyModel store change must trigger map refetch');
        assert.equal(mapPayloads[mapPayloads.length - 1].model, 'c17-fg11');
      } finally {
        modal.destroy();
        store.patch({ cloudyModel: prevModel });
        globalThis.fetch = origFetch;
        URL.createObjectURL = origCreateObjectURL;
        URL.revokeObjectURL = origRevokeObjectURL;
      }
    });
  });

  it('provides ARIA roles/labels on canvases and keyboard arrow/Home beam placement', async () => {
    await withDom(async () => {
      const specPayloads: Array<Record<string, unknown>> = [];
      const origFetch = globalThis.fetch;
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
        if (url.includes('/api/projections/map')) {
          return new Response(
            JSON.stringify(makeMockBundle(['xray_soft', 'compton_y', 'frb_dm', 'faraday_rm'])),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.includes('/api/xray/microcalorimeter')) {
          specPayloads.push(body);
          return new Response(JSON.stringify(makeMockSpectrum()), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response('{}', { status: 200 });
      }) as typeof fetch;

      const modal = new MultiMessengerModal();
      document.body.appendChild(modal.el);
      try {
        const canvases = modal.el.querySelectorAll<HTMLCanvasElement>('[data-mm-canvas]');
        assert.equal(canvases.length, 4);
        canvases.forEach((c) => {
          assert.equal(c.getAttribute('role'), 'img');
          assert.equal(c.getAttribute('tabindex'), '0');
          assert.ok((c.getAttribute('aria-label') ?? '').length > 10);
        });
        const specCanvas = modal.el.querySelector<HTMLCanvasElement>('[data-slot="mm-spec-canvas"]')!;
        assert.equal(specCanvas.getAttribute('role'), 'img');
        assert.ok((specCanvas.getAttribute('aria-label') ?? '').includes('spectrum'));

        modal.open('icm');
        await new Promise((r) => setTimeout(r, 30));

        // Move beam with ArrowRight and ArrowUp, then reset with Home
        canvases[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
        await new Promise((r) => setTimeout(r, 15));
        const afterRight = specPayloads[specPayloads.length - 1];
        assert.ok(Number(afterRight.x_kpc) > 0, `ArrowRight must increase beam x_kpc, got ${afterRight.x_kpc}`);

        canvases[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', shiftKey: true, bubbles: true }));
        await new Promise((r) => setTimeout(r, 15));
        const afterUp = specPayloads[specPayloads.length - 1];
        assert.ok(Number(afterUp.y_kpc) > 0, `ArrowUp must increase beam y_kpc, got ${afterUp.y_kpc}`);

        canvases[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
        await new Promise((r) => setTimeout(r, 15));
        const afterHome = specPayloads[specPayloads.length - 1];
        assert.equal(Number(afterHome.x_kpc), 0);
        assert.equal(Number(afterHome.y_kpc), 0);
      } finally {
        modal.destroy();
        globalThis.fetch = origFetch;
      }
    });
  });
});
