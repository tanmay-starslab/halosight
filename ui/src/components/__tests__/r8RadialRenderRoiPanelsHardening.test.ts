import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { withDom } from '../../test/domHarness';
import type { RadialProfilesResponse } from '../../api/client';
import type { CosmicObject } from '../../types';
import { frameCount, poseAtTime } from '../../lib/cameraPath';
import { RadialProfilesPanel } from '../RadialProfilesPanel';
import {
  RenderStudioPanel,
  createDefaultRenderStudioState,
  loadStarredPresets,
  sanitizeLoadedState,
  STARRED_PRESETS_STORAGE_KEY,
  type RenderStudioHost,
} from '../RenderStudioPanel';
import {
  computeClientHistogram,
  RoiBundlePanel,
  type RoiBundleResponse,
  type RoiHistogramResponse,
} from '../RoiBundlePanel';

function makeObject(overrides: Partial<CosmicObject> = {}): CosmicObject {
  return {
    id: 'native-test-halo',
    name: 'Test Halo',
    scale: 'CGM',
    m200c: 1e12,
    r200c: 200,
    mstar: 5e10,
    redshift: 0.0,
    cells: 1000,
    hdf5Path: '/tmp/test.hdf5',
    unit: 'kpc',
    ...overrides,
  } as CosmicObject;
}

function makeRadialResponse(overrides: Partial<RadialProfilesResponse> = {}): RadialProfilesResponse {
  return {
    snapshot_name: 'snap_099',
    source_kind: '3D Voronoi',
    sector: 'all_sky',
    num_cells: 1200,
    elapsed_ms: 4.2,
    r200c_kpc: 200,
    r500c_kpc: 130,
    m200c_msun: 1e12,
    bins: [
      {
        r_mid_kpc: 15,
        r_over_r200: 0.075,
        r_over_r500: 0.115,
        cell_count: 300,
        ne_cm3: 1e-3,
        ne_p16: 5e-4,
        ne_p84: 2e-3,
        t_mw_k: 1.5e6,
        t_sl_kev: 0.8,
        entropy_kev_cm2: 45,
        entropy_p16: 30,
        entropy_p84: 60,
        tcool_gyr: 1.2,
        tff_gyr: 0.12,
        tcool_over_tff: 10,
        mdot_in_cold: -1.5,
        mdot_out_cold: 2.1,
        mdot_in_warm: -0.8,
        mdot_out_warm: 1.1,
        mdot_in_hot: -0.4,
        mdot_out_hot: 0.9,
        mdot_net_msun_yr: 1.4,
        b_hse: 0.12,
        m_enc_total_msun: 2e11,
      },
      {
        r_mid_kpc: 60,
        r_over_r200: 0.3,
        r_over_r500: 0.46,
        cell_count: 900,
        ne_cm3: 2e-4,
        ne_p16: 1e-4,
        ne_p84: 4e-4,
        t_mw_k: 9e5,
        t_sl_kev: 0.55,
        entropy_kev_cm2: 120,
        entropy_p16: 80,
        entropy_p84: 180,
        tcool_gyr: 5.5,
        tff_gyr: 0.35,
        tcool_over_tff: 15.7,
        mdot_in_cold: -0.5,
        mdot_out_cold: 0.6,
        mdot_in_warm: -0.4,
        mdot_out_warm: 0.8,
        mdot_in_hot: -0.2,
        mdot_out_hot: 1.0,
        mdot_net_msun_yr: 1.3,
        b_hse: -0.05,
        m_enc_total_msun: 7e11,
      },
    ],
    scorecard: {
      classification: 'Weak Cool Core',
      classification_code: 'WCC',
      k0_kev_cm2: 24.5,
      tcool0_gyr: 1.1,
      c_sb: 0.145,
      alpha_sb: 0.62,
      min_tcool_tff: 10.0,
      ne0_cm3: 0.015,
      com_offset_r200: 0.042,
      relaxedness_label: 'Relaxed',
      b_hse_median: 0.08,
    },
    csv: 'r_kpc,ne\n15,1e-3\n',
    latex: '\\begin{deluxetable}{ll}\\end{deluxetable}',
    ...overrides,
  } as RadialProfilesResponse;
}

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flushMicrotasks(turns = 8): Promise<void> {
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve();
  }
}

function jsonResp(body: unknown, ok = true): Response {
  return new Response(JSON.stringify(body), {
    status: ok ? 200 : 500,
    headers: { 'content-type': 'application/json' },
  });
}

function makeMockStudioHost(extra?: Partial<RenderStudioHost>): RenderStudioHost {
  return {
    applyRenderStudio() {},
    applyStudioCamera() {},
    applyStudioPostFx() {},
    applyStudioClip() {},
    ...extra,
  };
}

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (k: string) => (map.has(k) ? map.get(k)! : null),
    key: (i: number) => [...map.keys()][i] ?? null,
    removeItem: (k: string) => {
      map.delete(k);
    },
    setItem: (k: string, v: string) => {
      map.set(k, String(v));
    },
  };
}

function makeValidHistDist(field: string) {
  return {
    field,
    unit: 'dex',
    bin_edges: [-5, -4, -3, -2],
    bin_centers: [-4.5, -3.5, -2.5],
    counts: [3, 7, 2],
    sample_count: 12,
    min: -4.8,
    max: -2.2,
    median: -3.5,
    p16: -4.1,
    p84: -2.9,
    iqr: 1.2,
    sigma_clipped_mean: -3.45,
    sigma_clipped_std: 0.6,
  };
}

describe('R8 Track 7 Wave 7 — RadialProfilesPanel hardening', () => {
  it('handles null/empty/incomplete radial payloads cleanly without crashing or showing NaN', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      let calls = 0;
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input instanceof Request ? input.url : input);
        if (!url.includes('/api/analysis/radial-profiles')) return jsonResp([]);
        calls += 1;
        if (calls === 1) return jsonResp({ bins: [], scorecard: {} });
        return jsonResp(null);
      }) as typeof fetch;

      const panel = new RadialProfilesPanel();
      document.body.appendChild(panel.el);
      try {
        panel.update({ object: makeObject(), engineMode: 'rust-local', theme: 'dark', lastSource: 'rust-local' });
        panel.setVisible(true);
        await flushMicrotasks(12);
        assert.equal(calls, 1);
        assert.doesNotMatch(panel.el.querySelector('[data-rp-metrics]')?.textContent ?? '', /\bNaN\b|\bInfinity\b/);
        assert.doesNotMatch(panel.el.querySelector('[data-rp-source-tag]')?.textContent ?? '', /\bNaN\b|\bInfinity\b/);
        assert.match(panel.el.querySelector('[data-rp-metrics]')?.textContent ?? '', /--/);

        // A null server payload is a failure, and the last profile does not stay on screen
        panel.refresh(true);
        await flushMicrotasks(12);
        assert.equal(calls, 2);
        assert.equal(panel.el.querySelector('[data-rp-source-tag]')?.textContent, '--');
        assert.doesNotMatch(panel.el.querySelector('[data-rp-metrics]')?.textContent ?? '', /\bNaN\b|\bInfinity\b/);
      } finally {
        panel.destroy();
        globalThis.fetch = origFetch;
      }
    });
  });

  for (const [name, answer] of [
    ['the model halo of an older server', () => jsonResp(makeRadialResponse({ source_kind: 'Virial NFW+Beta Reference', num_cells: 0 }))],
    ['no_object_cells', () => new Response(JSON.stringify({ error: 'This server has no gas cells', code: 'no_object_cells' }), { status: 404 })],
  ] as const) it(`shows no profile for an object without gas cells, and asks once: ${name}`, async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      let calls = 0;
      globalThis.fetch = (async () => {
        calls += 1;
        return answer();
      }) as typeof fetch;
      const panel = new RadialProfilesPanel();
      document.body.appendChild(panel.el);
      try {
        const update = { object: makeObject(), engineMode: 'hf-cloud', theme: 'dark', lastSource: 'hf-cloud' } as const;
        panel.setVisible(true);
        panel.update(update);
        await flushMicrotasks(12);
        panel.update(update);
        await flushMicrotasks(12);
        assert.equal(calls, 1);
        assert.equal(panel.el.querySelector('[data-rp-cc-pill]')?.textContent, 'Profile unavailable');
        assert.equal(panel.el.querySelector('[data-rp-metrics]')?.textContent, '');
        assert.doesNotMatch(panel.el.textContent ?? '', /Weak Cool Core|24\.5/);
      } finally {
        panel.destroy();
        globalThis.fetch = origFetch;
      }
    });
  });

  it('survives NaN/Inf/degenerate bins, escapes XSS scorecard labels, and handles export with zero size', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      const dirty = makeRadialResponse({
        snapshot_name: '<img src=x onerror=alert(1)>',
        source_kind: undefined as unknown as string,
        num_cells: NaN,
        elapsed_ms: Infinity,
        bins: [
          {
            r_mid_kpc: NaN,
            r_over_r200: NaN,
            r_over_r500: Infinity,
            cell_count: 100,
            ne_cm3: NaN,
            ne_p16: NaN,
            ne_p84: NaN,
            t_mw_k: NaN,
            t_sl_kev: NaN,
            entropy_kev_cm2: NaN,
            entropy_p16: NaN,
            entropy_p84: NaN,
            tcool_gyr: NaN,
            tff_gyr: 0,
            tcool_over_tff: NaN,
            mdot_in_cold: NaN,
            mdot_out_cold: Infinity,
            mdot_in_warm: -Infinity,
            mdot_out_warm: NaN,
            mdot_in_hot: NaN,
            mdot_out_hot: NaN,
            mdot_net_msun_yr: NaN,
            b_hse: NaN,
            m_enc_total_msun: NaN,
          },
          {
            r_mid_kpc: 25,
            r_over_r200: 0.125,
            r_over_r500: 0.2,
            cell_count: 50,
            ne_cm3: 1e-4,
            ne_p16: NaN,
            ne_p84: Infinity,
            t_mw_k: 1e6,
            t_sl_kev: null,
            entropy_kev_cm2: 80,
            entropy_p16: NaN,
            entropy_p84: NaN,
            tcool_gyr: 2.0,
            tff_gyr: 0.2,
            tcool_over_tff: 10,
            mdot_in_cold: NaN,
            mdot_out_cold: 3.0,
            mdot_in_warm: -1.0,
            mdot_out_warm: NaN,
            mdot_in_hot: NaN,
            mdot_out_hot: 2.0,
            mdot_net_msun_yr: Infinity,
            b_hse: undefined,
            m_enc_total_msun: NaN,
          },
        ] as RadialProfilesResponse['bins'],
        scorecard: {
          classification: '<script>alert(1)</script>',
          classification_code: '<svg onload=alert(1)>' as 'WCC',
          k0_kev_cm2: NaN,
          tcool0_gyr: Infinity,
          c_sb: undefined as unknown as number,
          alpha_sb: NaN,
          min_tcool_tff: NaN,
          ne0_cm3: NaN,
          com_offset_r200: null as unknown as number,
          relaxedness_label: '<img src=x onerror=alert(2)>',
          b_hse_median: NaN,
        },
        csv: '',
        latex: '',
      });
      globalThis.fetch = (async () => jsonResp(dirty)) as typeof fetch;

      const panel = new RadialProfilesPanel();
      document.body.appendChild(panel.el);
      try {
        panel.update({ object: makeObject(), engineMode: 'rust-local', theme: 'dark', lastSource: 'rust-local' });
        panel.setVisible(true);
        await flushMicrotasks(12);

        // Zero injected HTML tags from untrusted response fields
        assert.equal(panel.el.querySelector('img, script, svg[onload]'), null);
        assert.match(panel.el.querySelector('[data-rp-metrics]')?.textContent ?? '', /<img src=x onerror=alert\(2\)>/);
        assert.doesNotMatch(panel.el.querySelector('[data-rp-metrics]')?.textContent ?? '', /\bNaN\b|\bInfinity\b/);
        assert.doesNotMatch(panel.el.querySelector('[data-rp-source-tag]')?.textContent ?? '', /\bNaN\b|\bInfinity\b/);

        // Canvas draw and export must not throw on degenerate values or zero dimensions
        panel.draw();
        const off = document.createElement('canvas');
        const ctx = off.getContext('2d')!;
        panel.renderExportToCanvas(ctx, 0, 0);
        panel.renderExportToCanvas(ctx, NaN, 400);
        panel.renderExportToCanvas(ctx, 640, 480, 'light');

        // Empty CSV/LaTeX export clicks must be safe no-ops
        panel.el.querySelector<HTMLButtonElement>('[data-rp-export="csv"]')?.click();
        panel.el.querySelector<HTMLButtonElement>('[data-rp-export="latex"]')?.click();

        // Hovering near the left edge must skip NaN-radius bin 0 and snap to finite-radius bin 1 (r=25 kpc)
        const dtCanvas = panel.el.querySelector<HTMLCanvasElement>('[data-rp-canvas="density-temp"]')!;
        Object.defineProperty(dtCanvas, 'clientWidth', { value: 400, configurable: true });
        Object.defineProperty(dtCanvas, 'clientHeight', { value: 220, configurable: true });
        dtCanvas.getBoundingClientRect = () =>
          ({ left: 0, top: 0, width: 400, height: 220, right: 400, bottom: 220, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
        panel.draw();
        dtCanvas.dispatchEvent(new MouseEvent('pointermove', { clientX: 52, clientY: 60, bubbles: true }));
        const tip = panel.el.querySelector('[data-rp-tooltip]')?.textContent ?? '';
        assert.match(tip, /r = 25\.0 kpc/);
        assert.doesNotMatch(tip, /r = -- kpc/);
      } finally {
        panel.destroy();
        globalThis.fetch = origFetch;
      }
    });
  });

  it('drops stale async responses and stops handling clicks after destroy()', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      const d1 = deferred<Response>();
      const d2 = deferred<Response>();
      let calls = 0;
      globalThis.fetch = ((input: RequestInfo | URL) => {
        const url = String(input instanceof Request ? input.url : input);
        if (!url.includes('/api/analysis/radial-profiles')) return Promise.resolve(jsonResp([]));
        calls += 1;
        return calls === 1 ? d1.promise : d2.promise;
      }) as unknown as typeof fetch;

      const panel = new RadialProfilesPanel();
      document.body.appendChild(panel.el);
      panel.update({ object: makeObject(), engineMode: 'rust-local', theme: 'dark', lastSource: 'rust-local' });
      panel.setVisible(true);
      await flushMicrotasks(2);
      assert.equal(calls, 1);

      // Trigger a newer request (sector change)
      panel.el.querySelector<HTMLButtonElement>('[data-rp-sector="major_disk"]')?.click();
      await flushMicrotasks(2);
      assert.equal(calls, 2);

      // Resolve newer request first (SCC), then stale first request (NCC)
      d2.resolve(jsonResp(makeRadialResponse({ scorecard: { ...makeRadialResponse().scorecard, classification_code: 'SCC' } })));
      await flushMicrotasks(10);
      assert.match(panel.el.querySelector('[data-rp-cc-pill]')?.textContent ?? '', /SCC/);

      d1.resolve(jsonResp(makeRadialResponse({ scorecard: { ...makeRadialResponse().scorecard, classification_code: 'NCC' } })));
      await flushMicrotasks(10);
      assert.match(panel.el.querySelector('[data-rp-cc-pill]')?.textContent ?? '', /SCC/);

      // Destroy cancels listeners and blocks late responses
      const d3 = deferred<Response>();
      globalThis.fetch = (() => {
        calls += 1;
        return d3.promise;
      }) as unknown as typeof fetch;
      panel.refresh(true);
      await flushMicrotasks(2);
      panel.destroy();
      d3.resolve(jsonResp(makeRadialResponse({ scorecard: { ...makeRadialResponse().scorecard, classification_code: 'NCC' } })));
      await flushMicrotasks(10);
      assert.match(panel.el.querySelector('[data-rp-cc-pill]')?.textContent ?? '', /SCC/);

      const callsAfterDestroy = calls;
      panel.el.querySelector<HTMLButtonElement>('[data-rp-sector="minor_outflow"]')?.click();
      assert.equal(calls, callsAfterDestroy);

      globalThis.fetch = origFetch;
    });
  });
});

describe('R8 Track 7 Wave 7 — RenderStudioPanel hardening', () => {
  it('sanitizeLoadedState falls back to defaults on NaN/Inf/null/empty/boolean while clamping finite values', () => {
    const def = createDefaultRenderStudioState();
    const res = sanitizeLoadedState({
      volume: { opacity: NaN, gamma: Infinity, densityFloor: '   ', densityCeiling: null, isoThreshold: true },
      stars: { pointSize: 'bad', crispness: -Infinity, brightness: false, gasStarsBlend: '\t\n', dustStrength: null },
      camera: { fov: NaN, orbitSpeed: Infinity },
      postfx: { exposure: null, contrast: '', saturation: '  ', bloomStrength: Infinity, bloomThreshold: false, vignette: 'x' },
      clip: { xMin: NaN, xMax: Infinity, yMin: null, yMax: ' ', zMin: true, zMax: NaN },
    });

    assert.equal(res.volume.opacity, def.volume.opacity);
    assert.equal(res.volume.gamma, def.volume.gamma);
    assert.equal(res.volume.densityFloor, def.volume.densityFloor);
    assert.equal(res.volume.densityCeiling, def.volume.densityCeiling);
    assert.equal(res.volume.isoThreshold, def.volume.isoThreshold);
    assert.equal(res.stars.pointSize, def.stars.pointSize);
    assert.equal(res.stars.crispness, def.stars.crispness);
    assert.equal(res.stars.brightness, def.stars.brightness);
    assert.equal(res.stars.gasStarsBlend, def.stars.gasStarsBlend);
    assert.equal(res.stars.dustStrength, def.stars.dustStrength);
    assert.equal(res.camera.fov, def.camera.fov);
    assert.equal(res.camera.orbitSpeed, def.camera.orbitSpeed);
    assert.equal(res.postfx.exposure, def.postfx.exposure);
    assert.equal(res.postfx.contrast, def.postfx.contrast);
    assert.equal(res.postfx.saturation, def.postfx.saturation);
    assert.equal(res.postfx.bloomStrength, def.postfx.bloomStrength);
    assert.equal(res.postfx.bloomThreshold, def.postfx.bloomThreshold);
    assert.equal(res.postfx.vignette, def.postfx.vignette);
    assert.deepEqual(res.clip, def.clip);

    // Finite out-of-range values still clamp
    const clamped = sanitizeLoadedState({ camera: { fov: 10, orbitSpeed: 99 }, volume: { opacity: 2.5 } });
    assert.equal(clamped.camera.fov, 15);
    assert.equal(clamped.camera.orbitSpeed, 45);
    assert.equal(clamped.volume.opacity, 1.0);
  });

  it('loadStarredPresets sanitizes invalid createdAt and ignores corrupt entries', () => {
    const storage = createMemoryStorage();
    storage.setItem(
      STARRED_PRESETS_STORAGE_KEY,
      JSON.stringify([
        null,
        { id: '', name: 'missing-id' },
        { id: 'ok-1', name: 'Valid Look', createdAt: null, state: { camera: { fov: NaN } } },
        { id: 'ok-2', name: 'Bool TS', createdAt: false, state: {} },
        { id: 'ok-3', name: 'Whitespace TS', createdAt: '   ', state: {} },
      ]),
    );
    const loaded = loadStarredPresets(storage);
    assert.equal(loaded.length, 3);
    assert.ok(loaded[0].createdAt > 1_000_000_000);
    assert.ok(loaded[1].createdAt > 1_000_000_000);
    assert.ok(loaded[2].createdAt > 1_000_000_000);
    assert.equal(loaded[0].state.camera.fov, createDefaultRenderStudioState().camera.fov);
  });

  it('guards applyView3dRules, XSS starred names, slider NaN, and async dispose', async () => {
    await withDom(async ({ document }) => {
      const studioCalls: unknown[] = [];
      const poseDef = deferred<Record<string, unknown> | null>();
      const host = makeMockStudioHost({
        applyRenderStudio: (s) => studioCalls.push(s),
        requestViewer: (type) => {
          if (type === 'cgs:camera-pose') return poseDef.promise;
          return Promise.resolve({});
        },
      });
      const panel = new RenderStudioPanel(host, { storage: createMemoryStorage(), initialOpen: true });
      document.body.appendChild(panel.el);

      // Malformed applyView3dRules / syncExternalState / setSplatRenderMode
      panel.applyView3dRules(null as never);
      panel.applyView3dRules({ view: { fov: 999, orbitSpeed: -5, opacity: 50 }, rules: null } as never);
      assert.equal(panel.getState().camera.fov, 90);
      assert.equal(panel.getState().camera.orbitSpeed, 0);
      assert.equal(panel.getState().volume.opacity, 1.0);
      panel.syncExternalState(null as never);
      panel.setSplatRenderMode(null as never);

      // XSS-safe starred preset rendering
      panel.starCurrentPreset('<script>window.__xss=1</script>');
      assert.equal(panel.el.querySelector('script'), null);
      assert.match(panel.el.querySelector('[data-rs-star-list]')?.textContent ?? '', /<script>window\.__xss=1<\/script>/);

      // Non-finite slider input is ignored instead of propagating NaN into state/host
      // (override getter because HTML range inputs coerce '' to the numeric midpoint in happy-dom)
      const callsBefore = studioCalls.length;
      const gamma = panel.el.querySelector<HTMLInputElement>('[data-rs-control="vol-gamma"]')!;
      Object.defineProperty(gamma, 'value', { get: () => 'NaN', configurable: true });
      gamma.dispatchEvent(new Event('input'));
      assert.equal(studioCalls.length, callsBefore);
      assert.equal(panel.getState().volume.gamma, 1.0);

      // Stale addCameraKey after dispose must not append keys
      panel.el.querySelector<HTMLButtonElement>('[data-rs-campath-add]')?.click();
      await flushMicrotasks(2);
      panel.dispose();
      poseDef.resolve({ pose: { position: [1, 0, 10], target: [0, 0, 0], up: [0, 1, 0], fov: 40 } });
      await flushMicrotasks(8);
      assert.equal(panel.getCameraKeys().length, 0);
    });
  });

  it('catches rejected requestViewer in addCameraKey and aborts invalid/zero-duration movie safely', async () => {
    await withDom(async ({ document }) => {
      let fetchCalls = 0;
      const origFetch = globalThis.fetch;
      globalThis.fetch = (async (url: unknown) => {
        if (!String(url).includes('/api/movie/encoder')) fetchCalls += 1;
        return jsonResp({});
      }) as typeof fetch;

      const host = makeMockStudioHost({
        requestViewer: async (type) => {
          if (type === 'cgs:camera-pose') throw new Error('viewer crashed');
          return {};
        },
      });
      const panel = new RenderStudioPanel(host, { storage: createMemoryStorage(), initialOpen: true });
      document.body.appendChild(panel.el);
      try {
        panel.el.querySelector<HTMLButtonElement>('[data-rs-campath-add]')?.click();
        await flushMicrotasks(8);
        assert.match(panel.el.querySelector('[data-rs-campath-section] [data-rs-export-status]')?.textContent ?? '', /not ready/);
        assert.equal(fetchCalls, 0);

        // Render Movie with < 2 keys aborts safely
        const renderBtn = panel.el.querySelector<HTMLButtonElement>('[data-rs-movie-render]')!;
        renderBtn.click();
        await flushMicrotasks(8);
        assert.match(panel.el.textContent ?? '', /Add two or more keys in Camera/);
        assert.equal(fetchCalls, 0);

        // Zero-duration camera path yields 1 keyframe and never overflows or throws
        const zeroKeys = [
          { position: [0, 0, 10] as [number, number, number], target: [0, 0, 0] as [number, number, number], up: [0, 1, 0] as [number, number, number], fov: 40, duration: 0 },
          { position: [2, 0, 10] as [number, number, number], target: [0, 0, 0] as [number, number, number], up: [0, 1, 0] as [number, number, number], fov: 40, duration: 0 },
        ];
        assert.equal(frameCount(zeroKeys, 30), 1);
        assert.deepEqual(poseAtTime(zeroKeys, 0).position, [0, 0, 10]);

        // Overflowing duration causes frameCount(...) === 0, which Render Movie aborts without fetching
        panel.getCameraKeys = () => [
          { ...zeroKeys[0], duration: 1e308 },
          { ...zeroKeys[1], duration: 1e308 },
        ];
        renderBtn.click();
        await flushMicrotasks(8);
        assert.match(panel.el.textContent ?? '', /Invalid camera path duration/);
        assert.equal(fetchCalls, 0);
      } finally {
        panel.dispose();
        globalThis.fetch = origFetch;
      }
    });
  });
});

describe('R8 Track 7 Wave 7 — RoiBundlePanel hardening', () => {
  it('handles null/NaN/Inf/overflow ROI boxes and 2D pixel arrays safely', async () => {
    await withDom(async ({ document }) => {
      const panel = new RoiBundlePanel({ getActiveObject: () => makeObject() });
      document.body.appendChild(panel.el);
      try {
        // Null ROI is ignored safely
        panel.setRoiBox(null as never, { openPanel: false });

        // NaN/Inf/inverted ROI normalizes to safe finite defaults
        panel.setRoiBox({
          x0_kpc: NaN,
          y0_kpc: 20,
          x1_kpc: Infinity,
          y1_kpc: -10,
          depth_start_frac: NaN,
          depth_end_frac: 5,
          fieldLabel: '<img src=x onerror=alert(1)>',
          fieldUnit: '<b>dex</b>',
          pixelValues: [NaN, Infinity, -Infinity],
        });
        assert.equal(panel.el.querySelector('img, b'), null);
        assert.doesNotMatch(panel.el.textContent ?? '', /\bNaN\b|\bInfinity\b/);

        // Extreme range that overflows (maxVal - minVal) must not yield NaN bin indices
        panel.set2DPixelSamples([-1e308, 1e308, -1e308, 1e308], 'extreme', 'dex');
        assert.doesNotMatch(panel.el.textContent ?? '', /\bNaN\b|\bInfinity\b/);

        // Null pixel sample array is handled safely
        panel.set2DPixelSamples(null as never, 'empty', 'dex');
        assert.doesNotMatch(panel.el.textContent ?? '', /\bNaN\b/);
      } finally {
        panel.destroy();
      }
    });
  });

  it('rejects null/malformed 3D and bundle payloads, escapes stat card XSS, and handles NaN bundle series', async () => {
    await withDom(async ({ document }) => {
      const panel = new RoiBundlePanel({ getActiveObject: () => makeObject() });
      document.body.appendChild(panel.el);
      try {
        panel.open('3d-cells');
        panel.setHistogramData({ log_nh: { counts: [] } } as unknown as RoiHistogramResponse);
        assert.doesNotMatch(panel.el.textContent ?? '', /\bNaN\b/);

        panel.setHistogramData({
          sample_count: 12,
          n_bins: 3,
          log_nh: makeValidHistDist('log_nh'),
          log_t: makeValidHistDist('log_t'),
          log_z: makeValidHistDist('log_z'),
          median: -3.5,
          p16: -4.1,
          p84: -2.9,
          sigma_clipped_mean: -3.45,
        });

        panel.setTab('bundle');
        panel.setBundleData(null as unknown as RoiBundleResponse);

        // Degenerate bundle with NaN/Inf/short arrays and XSS label
        panel.setBundleData({
          grid_n: 3,
          summary: {
            ion_name: 'OVI',
            ion_label: '<img src=x onerror=alert(3)>',
            wavelength_a: 1032,
            v_kms: [-100, NaN, 100],
            median_flux: [1, NaN, 0.5],
            p16_flux: [0.8, 0.5],
            p84_flux: [1, 1, NaN],
            median_tau: [0, NaN, Infinity],
            n_rays: 9,
            covering_fraction: NaN,
            log_n_thresh: NaN,
            median_log_n: NaN,
          },
          ray_fluxes: [[1, NaN, 0.4]],
          ray_log_ns: [NaN, 14.0],
        });

        panel.setFluxMode('tau');
        assert.equal(panel.el.querySelector('img'), null);
        assert.doesNotMatch(panel.el.querySelector('[data-slot="roi-stats"]')?.textContent ?? '', /\bNaN\b|\bInfinity\b/);

        // Export CSV with degenerate/short bundle must not throw
        panel.exportCsv();
      } finally {
        panel.destroy();
      }
    });
  });

  it('drops stale async bundle responses and cleans up revoke timers and listeners on destroy()', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      const origCreateObjectURL = URL.createObjectURL;
      const origRevokeObjectURL = URL.revokeObjectURL;
      let revoked = 0;
      URL.createObjectURL = () => 'blob:r8-test';
      URL.revokeObjectURL = () => {
        revoked += 1;
      };

      const d1 = deferred<Response>();
      const d2 = deferred<Response>();
      let calls = 0;
      globalThis.fetch = (() => {
        calls += 1;
        return calls === 1 ? d1.promise : d2.promise;
      }) as unknown as typeof fetch;

      const panel = new RoiBundlePanel({ getActiveObject: () => makeObject() });
      document.body.appendChild(panel.el);
      panel.open('bundle');
      await flushMicrotasks(2);
      assert.equal(calls, 1);

      // Start second request for 3x3 grid
      panel.setGridSize(3);
      await flushMicrotasks(2);
      assert.equal(calls, 2);

      // Resolve newer response first, then stale older response
      d2.resolve(
        jsonResp({
          snapshot_source: '/tmp/test.hdf5',
          synthetic: false,
          grid_n: 3,
          summary: {
            ion_name: 'OVI',
            ion_label: 'NEW-3x3',
            wavelength_a: 1032,
            v_kms: [-50, 0, 50],
            median_flux: [1, 0.5, 1],
            p16_flux: [0.9, 0.3, 0.9],
            p84_flux: [1, 0.7, 1],
            median_tau: [0, 0.69, 0],
            n_rays: 9,
            covering_fraction: 0.5,
            log_n_thresh: 13.5,
            median_log_n: 13.6,
          },
          ray_fluxes: [],
          ray_log_ns: [13.6],
        }),
      );
      await flushMicrotasks(10);
      assert.match(panel.el.querySelector('[data-slot="roi-source"]')?.textContent ?? '', /NEW-3x3/);

      d1.resolve(
        jsonResp({
          snapshot_source: '/tmp/test.hdf5',
          synthetic: false,
          grid_n: 5,
          summary: {
            ion_name: 'OVI',
            ion_label: 'STALE-5x5',
            wavelength_a: 1032,
            v_kms: [-50, 0, 50],
            median_flux: [1, 0.5, 1],
            p16_flux: [0.9, 0.3, 0.9],
            p84_flux: [1, 0.7, 1],
            median_tau: [0, 0.69, 0],
            n_rays: 25,
            covering_fraction: 0.8,
            log_n_thresh: 13.5,
            median_log_n: 14.0,
          },
          ray_fluxes: [],
          ray_log_ns: [14.0],
        }),
      );
      await flushMicrotasks(10);
      assert.match(panel.el.querySelector('[data-slot="roi-source"]')?.textContent ?? '', /NEW-3x3/);

      // Trigger CSV export (schedules revoke timer), then verify destroy() revokes immediately
      panel.exportCsv();
      assert.equal(revoked, 0);
      panel.destroy();
      assert.equal(revoked, 1);

      // Clicking close/tab after destroy must not throw or re-trigger fetch
      const callsAfterDestroy = calls;
      panel.el.querySelector<HTMLButtonElement>('[data-roi-tab="3d-cells"]')?.click();
      assert.equal(calls, callsAfterDestroy);

      URL.createObjectURL = origCreateObjectURL;
      URL.revokeObjectURL = origRevokeObjectURL;
      globalThis.fetch = origFetch;
    });
  });

  it('preserves centered [v-0.5, v+0.5] domain for constant/near-constant samples and falls back on float64 absorption', async () => {
    const posConst = computeClientHistogram('density', 'dex', [5, 5, 5, 5], 28);
    assert.ok(Math.abs(posConst.bin_edges[0] - 4.5) < 1e-12);
    assert.ok(Math.abs(posConst.bin_edges[posConst.bin_edges.length - 1] - 5.5) < 1e-12);
    assert.equal(posConst.counts.reduce((a, b) => a + b, 0), 4);
    assert.equal(posConst.counts[14], 4);

    const negConst = computeClientHistogram('temp', 'dex', [-3.5, -3.5, -3.5], 28);
    assert.ok(Math.abs(negConst.bin_edges[0] - -4.0) < 1e-12);
    assert.ok(Math.abs(negConst.bin_edges[negConst.bin_edges.length - 1] - -3.0) < 1e-12);
    assert.equal(negConst.counts[14], 3);

    const nearConst = computeClientHistogram('z', 'dex', [5, 5 + 1e-12], 28);
    assert.ok(Math.abs(nearConst.bin_edges[0] - 4.5) < 1e-9);
    assert.ok(Math.abs(nearConst.bin_edges[nearConst.bin_edges.length - 1] - 5.5) < 1e-9);
    assert.equal(nearConst.counts[13] + nearConst.counts[14], 2);
    assert.equal(nearConst.counts.reduce((a, b) => a + b, 0), 2);

    // Huge constant samples where +/-0.5 is absorbed by float64 fall back safely to [0, 1] without NaN
    const absorbed = computeClientHistogram('huge', 'dex', [1e20, 1e20], 28);
    assert.equal(absorbed.bin_edges[0], 0);
    assert.equal(absorbed.bin_edges[absorbed.bin_edges.length - 1], 1);
    assert.equal(absorbed.counts.reduce((a, b) => a + b, 0), 2);
    assert.ok(absorbed.bin_edges.every((e) => Number.isFinite(e)));

    // Mounted panel CSV export preserves [4.5, 5.5] bounds for constant 2D pixel samples
    await withDom(async ({ document }) => {
      const origCreate = URL.createObjectURL;
      const origRevoke = URL.revokeObjectURL;
      const exportedBlobs: Blob[] = [];
      URL.createObjectURL = ((blob: Blob) => {
        exportedBlobs.push(blob);
        return 'blob:const-hist';
      }) as typeof URL.createObjectURL;
      URL.revokeObjectURL = () => {};
      const panel = new RoiBundlePanel({ getActiveObject: () => makeObject() });
      document.body.appendChild(panel.el);
      try {
        panel.open('2d-pixels');
        panel.set2DPixelSamples([5, 5, 5, 5], 'const_field', 'dex');
        panel.exportCsv();
        assert.equal(exportedBlobs.length, 1);
        const csvText = await exportedBlobs[0].text();
        assert.match(csvText, /^4\.500000,/m);
        assert.match(csvText, /,5\.500000,/m);
        assert.doesNotMatch(csvText, /32\.500000/);
      } finally {
        panel.destroy();
        URL.createObjectURL = origCreate;
        URL.revokeObjectURL = origRevoke;
      }
    });
  });

  it('handles JSON null server response in fetchServer without throwing', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      globalThis.fetch = (async () => jsonResp(null)) as typeof fetch;

      const panel = new RoiBundlePanel({ getActiveObject: () => makeObject() });
      document.body.appendChild(panel.el);
      try {
        panel.open('3d-cells');
        await flushMicrotasks(12);
        assert.equal(panel.el.querySelector('[data-slot="roi-source"]')?.textContent, 'Server unavailable.');
      } finally {
        panel.destroy();
        globalThis.fetch = origFetch;
      }
    });
  });
});
