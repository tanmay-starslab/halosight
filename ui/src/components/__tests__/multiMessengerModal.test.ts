import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { withDom } from '../../test/domHarness';
import { store } from '../../state/store';
import { MultiMessengerModal } from '../MultiMessengerModal';

function makeMockCanvasContext(drawnTexts: string[]) {
  return {
    setTransform() {},
    clearRect() {},
    fillRect() {},
    strokeRect() {},
    beginPath() {},
    moveTo() {},
    lineTo() {},
    closePath() {},
    arc() {},
    rect() {},
    clip() {},
    fill() {},
    stroke() {},
    save() {},
    restore() {},
    translate() {},
    rotate() {},
    setLineDash() {},
    createLinearGradient() {
      return { addColorStop() {} };
    },
    fillText(text: string) {
      drawnTexts.push(String(text));
    },
    measureText(text: string) {
      return { width: String(text).length * 6 };
    },
    drawImage() {},
    createImageData(w: number, h: number) {
      return { data: new Uint8ClampedArray(w * h * 4), width: w, height: h };
    },
    putImageData() {},
  };
}

function makeFakeSpectrum(overrides: Record<string, unknown> = {}) {
  const n = 32;
  const energy_kev = Array.from({ length: n }, (_, i) => 6.6 + (i / (n - 1)) * 0.2);
  const continuum = Array.from({ length: n }, () => 1e39);
  const flux = Array.from({ length: n }, (_, i) => 1e39 + (i === 16 ? 5e40 : 1e39));
  // Tall narrow intrinsic spike 20x higher than CCD-convolved flux
  const intrinsic_flux = Array.from({ length: n }, (_, i) => 1e39 + (i === 16 ? 1e42 : 1e39));
  return {
    snapshot_name: 'demo_icm',
    source: 'demo-icm',
    energy_kev,
    flux,
    intrinsic_flux,
    continuum,
    instrument: 'chandra_acis',
    instrument_label: 'Chandra ACIS',
    fwhm_ev: 130.0,
    line_complex: 'FeXXV',
    line_label: 'Fe XXV He-α (6.700 keV)',
    rest_energy_kev: 6.7004,
    redshift: 0.0,
    line_markers: [{ label: 'w', energy_kev: 6.7004, obs_energy_kev: 6.7004, rel_strength: 1.0 }],
    recovered_v_bulk_kms: 120.0,
    recovered_sigma_turb_kms: 210.0,
    true_v_bulk_kms: 115.0,
    true_sigma_turb_kms: 205.0,
    t_sl_kev: 4.2,
    t_mw_kev: 4.5,
    lx_soft_erg_s: 2.4e44,
    lx_hard_erg_s: 1.8e44,
    beam_dm_pc_cm3: 450.0,
    beam_rm_rad_m2: -32.0,
    beam_compton_y: 1.2e-4,
    beam_ksz_dt_uk: -18.5,
    x_kpc: 0.0,
    y_kpc: 0.0,
    aperture_kpc: 112.5,
    requested_aperture_kpc: 50.0,
    aperture_expansion_factor: 2.25,
    beam_cells: 24,
    elapsed_ms: 4.2,
    ...overrides,
  };
}

describe('MultiMessengerModal runtime behavior, Y-axis scaling, abort, and WCAG a11y', () => {
  it('renders ARIA/keyboard attributes, physical Y-axis labels, expanded aperture, and aborts fetches on close()', async () => {
    await withDom(async ({ document, window }) => {
      const drawnTexts: string[] = [];
      const origGetContext = window.HTMLCanvasElement.prototype.getContext;
      (window.HTMLCanvasElement.prototype as unknown as { getContext: () => unknown }).getContext =
        () => makeMockCanvasContext(drawnTexts);

      const abortedSignals: AbortSignal[] = [];
      const fetchCalls: Array<{ url: string; body: Record<string, unknown> }> = [];
      const origFetch = globalThis.fetch;

      let holdPending = false;
      (globalThis as unknown as { fetch: typeof fetch }).fetch = (async (
        input: RequestInfo | URL,
        init?: RequestInit,
      ) => {
        const url = String(input);
        const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
        fetchCalls.push({ url, body });
        if (init?.signal) {
          abortedSignals.push(init.signal);
        }
        if (holdPending) {
          return new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
          });
        }
        if (url.includes('/api/xray/microcalorimeter')) {
          if (body.demo_scale === 'active') {
            return new Response(JSON.stringify({ error: 'No active snapshot loaded' }), {
              status: 409,
              headers: { 'Content-Type': 'application/json' },
            });
          }
          return new Response(JSON.stringify(makeFakeSpectrum()), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response(
          JSON.stringify({
            snapshot_name: 'demo_icm',
            source: 'demo-icm',
            num_cells: 40000,
            size: 32,
            view: 'face',
            half_extent_kpc: 500,
            pixel_scale_kpc: 31.25,
            redshift: 0.05,
            rvir_kpc: 1000,
            r500_kpc: 650,
            has_bfield: true,
            lx_soft_erg_s: 3e44,
            lx_hard_erg_s: 2e44,
            y500_kpc2: 1e-4,
            t_sl_global_kev: 4.5,
            maps: ['xray_soft', 'compton_y', 'frb_dm', 'faraday_rm'].map((kind) => ({
              kind,
              label: kind,
              unit: 'unit',
              diverging: false,
              width: 4,
              height: 4,
              min: 0,
              max: 1,
              p5: 0,
              p99: 1,
              values: Array.from({ length: 16 }, () => 0.5),
            })),
            elapsed_ms: 3.1,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }) as typeof fetch;

      try {
        const modal = new MultiMessengerModal();
        document.body.appendChild(modal.el);

        // 1. Sky-map canvases and spectrum canvas have WCAG keyboard/ARIA attributes
        const mapCanvases = modal.el.querySelectorAll<HTMLCanvasElement>('[data-mm-canvas]');
        assert.equal(mapCanvases.length, 4);
        mapCanvases.forEach((c) => {
          assert.equal(c.getAttribute('tabindex'), '0');
          assert.equal(c.getAttribute('role'), 'application');
          assert.ok((c.getAttribute('aria-label') ?? '').includes('arrow keys'));
        });
        const specCanvas = modal.el.querySelector<HTMLCanvasElement>('[data-slot="mm-spec-canvas"]')!;
        assert.equal(specCanvas.getAttribute('role'), 'img');
        assert.ok(specCanvas.getAttribute('aria-label'));

        // 2. Open modal and wait for initial fetches
        modal.open('icm');
        await new Promise((r) => setTimeout(r, 40));

        // Physical Y-axis title and peak label (not unitless 1.12!)
        assert.ok(
          drawnTexts.some((t) => t.includes('erg s⁻¹ keV⁻¹')),
          `expected physical erg s^-1 keV^-1 label in drawnTexts: ${JSON.stringify(drawnTexts)}`,
        );
        assert.ok(
          !drawnTexts.includes('1.12'),
          `did not expect unitless 1.12 Y-axis tick: ${JSON.stringify(drawnTexts)}`,
        );
        // Dynamic aria-label updated on spectrum canvas
        assert.ok((specCanvas.getAttribute('aria-label') ?? '').includes('Chandra ACIS'));
        // Source shown in specMetaEl and adaptive expansion shown in metrics
        const specMeta = modal.el.querySelector('[data-slot="mm-spec-meta"]')!.textContent ?? '';
        assert.ok(specMeta.includes('DEMO-ICM'), `expected source in specMeta, got: ${specMeta}`);
        const metricsText = modal.el.querySelector('[data-slot="mm-metrics-grid"]')!.textContent ?? '';
        assert.ok(metricsText.includes('2.25×'), `expected expansion factor in metrics, got: ${metricsText}`);

        // 3. Keyboard arrow navigation on sky-map canvas updates beam and re-fetches spectrum
        const prevCalls = fetchCalls.length;
        mapCanvases[0].dispatchEvent(
          new window.KeyboardEvent('keydown', {
            key: 'ArrowRight',
            bubbles: true,
            cancelable: true,
          }) as unknown as Event,
        );
        await new Promise((r) => setTimeout(r, 20));
        assert.ok(fetchCalls.length > prevCalls, 'ArrowRight should trigger microcalorimeter fetch');
        const lastSpecCall = [...fetchCalls].reverse().find((c) => c.url.includes('/api/xray/microcalorimeter'));
        assert.ok(Number(lastSpecCall?.body.x_kpc) > 0, `expected beamX > 0 after ArrowRight, got ${lastSpecCall?.body.x_kpc}`);

        // 4. Selecting "active" when server returns 409 displays honest message
        const sourceSel = modal.el.querySelector<HTMLSelectElement>('[data-slot="mm-source"]')!;
        sourceSel.value = 'active';
        sourceSel.dispatchEvent(new window.Event('change', { bubbles: true }) as unknown as Event);
        await new Promise((r) => setTimeout(r, 20));
        const meta409 = modal.el.querySelector('[data-slot="mm-spec-meta"]')!.textContent ?? '';
        assert.ok(meta409.includes('No active snapshot loaded'), `expected 409 message, got: ${meta409}`);

        // 5. In-flight mapAbort and specAbort are aborted when close() is called
        holdPending = true;
        abortedSignals.length = 0;
        sourceSel.value = 'icm';
        sourceSel.dispatchEvent(new window.Event('change', { bubbles: true }) as unknown as Event);
        await new Promise((r) => setTimeout(r, 10));
        assert.ok(abortedSignals.length >= 2, 'expected both map and spectrum fetches in flight');
        modal.close({ silent: true });
        assert.ok(
          abortedSignals.every((s) => s.aborted),
          'close() must abort all in-flight mapAbort and specAbort controllers',
        );

        modal.destroy();
      } finally {
        globalThis.fetch = origFetch;
        window.HTMLCanvasElement.prototype.getContext = origGetContext;
      }
    });
  });

  it('resolves duplicate panelKinds by kind and forwards store.cloudyModel in map/FITS requests', async () => {
    await withDom(async ({ document, window }) => {
      const prevModel = store.get().cloudyModel;
      store.patch({ cloudyModel: 'c23-fg20' });
      const origFetch = globalThis.fetch;
      const origCreateObjectURL = URL.createObjectURL;
      const origRevokeObjectURL = URL.revokeObjectURL;
      URL.createObjectURL = () => 'blob:mock-fits';
      URL.revokeObjectURL = () => {};

      const mapPayloads: Array<Record<string, unknown>> = [];
      const fitsPayloads: Array<Record<string, unknown>> = [];
      (globalThis as unknown as { fetch: typeof fetch }).fetch = (async (
        input: RequestInfo | URL,
        init?: RequestInit,
      ) => {
        const url = String(input);
        const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
        if (url.includes('/api/projections/map')) {
          mapPayloads.push(body);
          const reqMaps = (body.maps as string[]) ?? ['xray_soft', 'compton_y', 'frb_dm', 'faraday_rm'];
          const unique = Array.from(new Set(reqMaps));
          return new Response(
            JSON.stringify({
              snapshot_name: 'demo_icm',
              source: 'demo-icm',
              num_cells: 100,
              size: 4,
              view: 'face',
              half_extent_kpc: 100,
              pixel_scale_kpc: 50,
              redshift: 0.05,
              rvir_kpc: 200,
              r500_kpc: 130,
              has_bfield: true,
              lx_soft_erg_s: 1e43,
              lx_hard_erg_s: 2e42,
              y500_kpc2: 1e-4,
              t_sl_global_kev: 3.0,
              maps: unique.map((kind, i) => ({
                kind,
                label: kind,
                unit: kind === 'frb_dm' ? 'pc cm^-3' : 'erg s^-1 cm^-2 arcmin^-2',
                diverging: false,
                width: 4,
                height: 4,
                min: 0,
                max: (i + 1) * 10,
                p5: 0,
                p99: (i + 1) * 10,
                values: Array.from({ length: 16 }, () => (i + 1) * 10),
              })),
              elapsed_ms: 1.5,
            }),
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
        return new Response(JSON.stringify(makeFakeSpectrum()), {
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

        // Duplicate 'xray_soft' in panel 1; backend deduplicates to 3 maps
        const sel1 = modal.el.querySelector<HTMLSelectElement>('[data-mm-select="1"]')!;
        sel1.value = 'xray_soft';
        sel1.dispatchEvent(new window.Event('change', { bubbles: true }) as unknown as Event);
        await new Promise((r) => setTimeout(r, 20));

        const readout0 = modal.el.querySelector('[data-mm-readout="0"]')?.textContent ?? '';
        const readout1 = modal.el.querySelector('[data-mm-readout="1"]')?.textContent ?? '';
        const readout2 = modal.el.querySelector('[data-mm-readout="2"]')?.textContent ?? '';
        const readout3 = modal.el.querySelector('[data-mm-readout="3"]')?.textContent ?? '';
        assert.equal(readout0, readout1, 'duplicate panels must display the same map readout');
        assert.ok(readout2.includes('pc'), `panel 2 should show frb_dm readout, got: ${readout2}`);
        assert.notEqual(readout3, 'Click pixel to extract beam');

        // FITS download forwards cloudyModel
        const fitsBtn = modal.el.querySelector<HTMLButtonElement>('[data-mm-download-fits]')!;
        fitsBtn.click();
        await new Promise((r) => setTimeout(r, 20));
        assert.equal(fitsPayloads.length, 1);
        assert.equal(fitsPayloads[0].model, 'c23-fg20');

        // Store cloudyModel update refetches maps with the new model
        const before = mapPayloads.length;
        store.patch({ cloudyModel: 'c17-fg11' });
        await new Promise((r) => setTimeout(r, 20));
        assert.ok(mapPayloads.length > before, 'cloudyModel change must refetch projection maps');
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
});
