import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { FitsWorkspace } from '../components/FitsWorkspace';
import {
  applyMapOptions,
  autoRangeBounds,
  bodyMegapixels,
  buildExportBody,
  DEFAULT_MAPS2D_PREFS,
  describeMapHttpError,
  fetchMapsMaxPix,
  formatEstimate,
  hasCap,
  histogramCounts,
  hostedMapLimits,
  loadMaps2DPrefs,
  localEstimate,
  MAPS2D_PREFS_KEY,
  matchCanvasPixels,
  optionApplicability,
  parseAngle,
  parseEstimate,
  parseMapsLimits,
  parseNPix,
  parseRange,
  parseWidthRvir,
  pixelMismatchNote,
  requestedPixels,
  sanitizeMaps2DPrefs,
  shouldUseJob,
} from '../lib/maps2dControls';
import { buildLive2DMapRequest } from '../lib/fitsWorkspaceSync';
import { rememberCastLine } from '../lib/customRays';
import { store } from '../state/store';
import { withDom } from '../test/domHarness';

const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

interface Call {
  url: string;
  body: Record<string, unknown> | null;
}
/** Records every fetch; `limits` is the /api/maps/limits answer (null = 404), `size` what render returns. */
function stubFetch(limits: number | null, size = 0): Call[] {
  const calls: Call[] = [];
  globalThis.fetch = (async (input: unknown, init?: { body?: string }) => {
    const url = String(input);
    calls.push({ url, body: init?.body ? JSON.parse(init.body) : null });
    const json = (o: unknown, status = 200) =>
      new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json' } });
    if (url.endsWith('/api/maps/limits')) return limits === null ? json({}, 404) : json({ max_pix: limits });
    if (url.endsWith('/api/maps/render')) {
      const n = size || Number((calls[calls.length - 1].body as { n_pix: number }).n_pix);
      return json({ width: n, height: n, values: Array.from({ length: n * n }, (_, i) => i / (n * n)), snapshot_name: `live-${calls.length}`, half_extent_kpc: 100 });
    }
    return json({}, 404);
  }) as typeof fetch;
  return calls;
}
const renders = (c: Call[]) => c.filter((x) => x.url.endsWith('/api/maps/render'));

describe('2D maps controls: pure helpers', () => {
  it('parseNPix clamps and rejects junk', () => {
    for (const [t, max, want] of [
      ['16', 512, 16], ['17', 512, 17], ['255', 512, 255], ['256', 512, 256], ['512', 512, 512],
      ['1024', 2048, 1024], ['2048', 2048, 2048], ['2049', 2048, 2048], ['0', 512, 16], ['-1', 512, 16],
      ['1e9', 512, 512], ['256.6', 512, 257],
    ] as const) assert.equal(parseNPix(t, max), want, `${t} max ${max}`);
    for (const t of ['', '  ', 'NaN', 'abc', 'Infinity']) assert.equal(parseNPix(t), null, t);
  });
  it('parseWidthRvir clamps', () => {
    assert.equal(parseWidthRvir('0'), 0.01);
    assert.equal(parseWidthRvir('99'), 20);
    assert.equal(parseWidthRvir('2.5'), 2.5);
    assert.equal(parseWidthRvir('x'), null);
  });
  it('sanitize falls back to defaults on corrupt or old data', () => {
    for (const bad of [null, 5, 'x', [], { nPix: 'big', deposition: 'zzz', widthRvir: NaN, showSightline: 'yes' }]) {
      const p = sanitizeMaps2DPrefs(bad);
      assert.deepEqual(p, DEFAULT_MAPS2D_PREFS);
    }
    assert.equal(sanitizeMaps2DPrefs({ nPix: 99999 }).nPix, 16384);
    assert.equal(sanitizeMaps2DPrefs({ nPix: 1 }).nPix, 16);
  });
  it('limits fetch degrades to 512 on 404, junk and network error', async () => {
    stubFetch(null);
    assert.equal(await fetchMapsMaxPix(''), 512);
    stubFetch(2048);
    assert.equal(await fetchMapsMaxPix(''), 2048);
    stubFetch(7 as number);
    assert.equal(await fetchMapsMaxPix(''), 512);
    globalThis.fetch = (async () => {
      throw new TypeError('offline');
    }) as typeof fetch;
    assert.equal(await fetchMapsMaxPix(''), 512);
  });
  it('mismatch note is silent only for the exact size', () => {
    assert.equal(pixelMismatchNote(1024, 1024, 1024), '');
    assert.match(pixelMismatchNote(1024, 512, 512), /512 by 512/);
  });
  it('histogram counts finite values only', () => {
    const h = histogramCounts([0, 1, 2, 3, NaN, null, Infinity, 99], 0, 4, 4);
    assert.deepEqual(h, [1, 1, 1, 1]);
    assert.deepEqual(histogramCounts([1, 1], 1, 1, 3), [0, 0, 0]);
  });
  it('request builder carries pixels beyond 512 only when the cap allows, kernel not on maxip', () => {
    const b = buildLive2DMapRequest('nH', 'xy', undefined, 1024, 2, true, 'column', undefined, 'exact_cubic', 2048);
    assert.equal(b.n_pix, 1024);
    assert.equal(b.deposition, 'exact_cubic');
    assert.equal(buildLive2DMapRequest('nH', 'xy', undefined, 1024, 2, true).n_pix, 512);
    assert.equal(buildLive2DMapRequest('nH', 'xy', undefined, 4, 2, true).n_pix, 16);
    assert.equal(buildLive2DMapRequest('nH', 'xy', undefined, 256, 2, true, 'max', undefined, 'exact_cubic').deposition, undefined);
    assert.equal(buildLive2DMapRequest('nH', 'xy', undefined, 256, 2, true).deposition, undefined);
  });
  it('hardens limits, bounds, estimates, options, and histograms against NaN/Inf/degenerate inputs', () => {
    // Non-numeric max_pix values that Number() coerces to 0/1 must stay legacy.
    for (const bad of [{ max_pix: null }, { max_pix: '' }, { max_pix: false }, { max_pix: true }, { max_pix: [] }, { max_pix: Number.POSITIVE_INFINITY }]) {
      assert.equal(parseMapsLimits(bad).legacy, true);
    }
    const weirdLim = parseMapsLimits({
      min_pix: 1024,
      max_pix: 512,
      methods: ['column', ''],
      ranges: { inclination_deg: [360, -360] },
      capabilities: { __proto__: true, rectangular_pixels: true, hsml_fac: true, smooth_fwhm: true, fov_units: true, depth: true, inclination_azimuth: true, center_shift: true, async_jobs: true },
      async_jobs: { threshold_mpix: true },
      particle_types: [{ id: 'star', label: '  ', available: false, count: -5, fields: ['mass', 42], reason: '  ' }],
    });
    assert.equal(weirdLim.minPix, 512);
    assert.equal(weirdLim.maxPix, 512);
    assert.deepEqual(weirdLim.angleRange, [-360, 360]);
    assert.equal(weirdLim.asyncThresholdMpix, Infinity);
    assert.equal(weirdLim.methods.length, 5);
    assert.equal(hasCap(weirdLim, '__proto__'), false);
    assert.equal(hasCap(weirdLim, 'toString'), false);
    assert.equal(weirdLim.particleTypes[0].count, 0);
    assert.equal(weirdLim.particleTypes[0].reason, null);
    assert.equal(hostedMapLimits({ ...weirdLim, hostedCells: { maxPix: Number.NaN, syncMaxDownloadBytes: 1, exactBudgetPixelCells: 1, alwaysAsync: false } }).maxPix, 512);
    const nanMinHosted = hostedMapLimits({ ...weirdLim, minPix: Number.NaN, hostedCells: { maxPix: 256, syncMaxDownloadBytes: 1, exactBudgetPixelCells: 1, alwaysAsync: false } });
    assert.equal(nanMinHosted.minPix, 16);
    assert.equal(nanMinHosted.maxPix, 256);

    // parseNPix / parseAngle / parseRange guard bad bounds and normalize -0.
    assert.equal(parseNPix('256', Number.NaN), 256);
    assert.equal(parseNPix('256', 0), 256);
    assert.equal(parseNPix('999', Number.POSITIVE_INFINITY), 512);
    assert.equal(parseAngle('45', [90, -90]), 45);
    assert.equal(parseAngle('45', [Number.NaN, 90]), 45);
    assert.equal(Object.is(parseAngle('-0'), 0), true);
    assert.deepEqual(parseRange('-0', '1'), [0, 1]);
    assert.equal(parseRange(null as unknown as string, '1'), null);

    // applyMapOptions never emits NaN, Infinity, or non-positive numbers.
    const fullLim = parseMapsLimits({
      min_pix: 16,
      max_pix: 2048,
      methods: ['column', 'weighted', 'slice'],
      depositions: ['fast', 'exact_cubic', 'exact_wendland'],
      projections: ['ortho', 'mollweide'],
      fov_units: ['rvir', 'kpc'],
      capabilities: { rectangular_pixels: true, hsml_fac: true, smooth_fwhm: true, fov_units: true, depth: true, inclination_azimuth: true, center_shift: true, async_jobs: true },
      async_jobs: { threshold_mpix: 4 },
    });
    const baseBody = buildLive2DMapRequest('nH', 'xy', 'CGM', 256, 2, true, 'column', undefined, 'fast', 2048);
    const badPrefs = {
      ...DEFAULT_MAPS2D_PREFS,
      rect: true,
      nPix: Number.NaN,
      nPixX: Number.POSITIVE_INFINITY,
      nPixY: -50,
      hsmlFac: Number.NaN,
      smoothFwhmKpc: Number.POSITIVE_INFINITY,
      fovUnit: 'kpc' as const,
      fovWidth: 0,
      depthKpc: Number.POSITIVE_INFINITY,
      inclinationDeg: Number.NaN,
      azimuthDeg: Number.POSITIVE_INFINITY,
      shiftX: Number.NaN,
      shiftY: Number.POSITIVE_INFINITY,
      shiftZ: 0,
      weight: '__proto__',
      method: 'weighted' as const,
      deposition: 'bogus' as unknown as typeof DEFAULT_MAPS2D_PREFS.deposition,
    };
    const out = applyMapOptions({ ...baseBody, n_pix_x: Number.NaN, n_pix_y: Number.POSITIVE_INFINITY }, { ...badPrefs, rect: false }, fullLim);
    assert.equal('n_pix_x' in out, false);
    assert.equal('n_pix_y' in out, false);
    const rectOut = applyMapOptions(baseBody, badPrefs, fullLim);
    assert.equal(rectOut.n_pix, 256);
    assert.equal(rectOut.n_pix_x, 512);
    assert.equal(rectOut.n_pix_y, 16);
    assert.equal(rectOut.width_rvir, 2);
    assert.equal('fov_width' in rectOut, false);
    assert.equal('hsml_fac' in rectOut, false);
    assert.equal('smooth_fwhm_kpc' in rectOut, false);
    assert.equal('depth_kpc' in rectOut, false);
    assert.equal('inclination_deg' in rectOut, false);
    assert.equal('azimuth_deg' in rectOut, false);
    assert.equal('center_shift_kpc' in rectOut, false);
    assert.equal('deposition' in rectOut, false);
    assert.equal(rectOut.weight, 'mass');
    assert.equal(optionApplicability('column', 'invalid' as unknown as 'ortho').smooth, true);

    // Export, mismatch, requestedPixels, matchCanvasPixels, estimates, shouldUseJob.
    const exp = buildExportBody({ ...baseBody, n_pix: Number.NaN }, { ...DEFAULT_MAPS2D_PREFS, rasterW: Number.POSITIVE_INFINITY, rasterH: 100 }, fullLim, -0, 5, 'viridis');
    assert.equal(exp.n_pix, 256);
    assert.equal(Object.is(exp.vmin, 0), true);
    assert.equal('raster_width' in exp, false);
    const expDegenerate = buildExportBody(baseBody, DEFAULT_MAPS2D_PREFS, fullLim, 5, 5, 'viridis');
    assert.equal('vmin' in expDegenerate, false);
    assert.equal(pixelMismatchNote(256, Number.NaN, 256), 'Server returned unknown size');
    assert.deepEqual(requestedPixels({ ...baseBody, n_pix_x: Number.POSITIVE_INFINITY, n_pix_y: 128, n_pix: 256 }), [256, 256]);
    assert.equal(matchCanvasPixels(Number.NaN, -10, Number.POSITIVE_INFINITY, { minPix: 100, maxPix: 50, legacy: false, caps: { rectangular_pixels: true } }).nPixX, 50);
    assert.equal(describeMapHttpError(413, { max: null, requested: null }), 'Map too large');
    assert.equal(describeMapHttpError(503, {}, '   '), 'Server busy with other large maps');
    assert.equal(parseEstimate({ megapixels: 2, memory_mb: null, time_s: null })?.memoryMb, null);
    assert.equal(parseEstimate({ megapixels: 2, memory_mb: null, time_s: null })?.timeS, null);
    assert.equal(formatEstimate({ megapixels: Number.NaN, memoryMb: -1, timeS: Number.POSITIVE_INFINITY, timeBasis: '', asyncRecommended: false }), '0 MPix');
    assert.equal(localEstimate(-100, -100, { asyncThresholdMpix: 0 }).megapixels, 0);
    assert.equal(bodyMegapixels({ n_pix: 256, n_pix_x: Number.NaN }), 0);
    assert.equal(bodyMegapixels({ n_pix: -10 }), 0);
    assert.equal(shouldUseJob(Number.POSITIVE_INFINITY, fullLim), false);
    assert.equal(shouldUseJob(1, { ...fullLim, asyncThresholdMpix: 0 }), false);

    // histogramCounts guards invalid bins, non-finite bounds, overflowed spans, and subnormals.
    assert.deepEqual(histogramCounts([1, 2, 3], 0, 4, 0), []);
    assert.deepEqual(histogramCounts([1, 2, 3], 0, 4, -5), []);
    const nanBins = histogramCounts([1, 2, 3], 0, 4, Number.NaN);
    assert.equal(nanBins.length, 64);
    assert.equal(nanBins[16], 1);
    assert.equal(nanBins[32], 1);
    assert.equal(nanBins[48], 1);
    assert.equal(nanBins.reduce((a, b) => a + b, 0), 3);
    assert.deepEqual(histogramCounts([0, 1], Number.NEGATIVE_INFINITY, 1, 4), [0, 0, 0, 0]);
    assert.deepEqual(histogramCounts([-1e308, 0, 1e308], -1e308, 1e308, 4), [1, 0, 1, 1]);
    assert.deepEqual(histogramCounts([0, 1e-323, 2e-323], 0, 2e-323, 4), [1, 0, 1, 1]);
    assert.equal(histogramCounts([1, 2, 3], 0, 4, 1e9).length, 4096);
    assert.equal(histogramCounts([1, 2, 3], 0, 4, 2 ** 32).length, 4096);

    // autoRangeBounds always yields finite strictly increasing bounds even for extreme constants.
    for (const vals of [[], [Number.NaN, null], [5, 5, 5], [1e20, 1e20], [Number.MAX_VALUE, Number.MAX_VALUE], [-Number.MAX_VALUE, -Number.MAX_VALUE]]) {
      for (const mode of ['minmax', 'p1_99', 'temet'] as const) {
        const [lo, hi] = autoRangeBounds(vals, mode);
        assert.equal(Number.isFinite(lo) && Number.isFinite(hi) && hi > lo, true, `${mode} ${String(vals)}`);
      }
    }
    assert.deepEqual(autoRangeBounds([5, 5, 5], 'minmax'), [5, 6]);
  });
});

describe('2D maps controls: mounted workspace', () => {
  const mount = async (limits: number | null, fn: (fw: FitsWorkspace, calls: Call[], doc: Document) => Promise<void>, size = 0) =>
    withDom(async ({ document }) => {
      const calls = stubFetch(limits, size);
      // Native snapshot objects take the server-map path (hosted catalog objects use cubes).
      const prevObj = store.get().activeObject;
      store.selectObject({ ...prevObj, id: 'native-a', name: 'Native A', vizBaseUrl: undefined, vizManifestUrl: undefined });
      const fw = new FitsWorkspace();
      document.body.append(fw.el);
      fw.setActive(true);
      await tick();
      try {
        await fn(fw, calls, document);
      } finally {
        fw.destroy();
        store.selectObject(prevObj);
      }
    });
  const q = <T extends HTMLElement>(fw: FitsWorkspace, sel: string) => fw.el.querySelector<T>(sel)!;

  it('left column mounts with pixels, kernel, width, sightline and histogram; no title attributes', async () => {
    await mount(null, async (fw) => {
      for (const s of ['pix-input', 'kernel-select', 'width-input', 'sightline-toggle', 'hist-canvas']) {
        assert.ok(q(fw, `[data-slot="${s}"]`), s);
      }
      assert.equal(fw.el.querySelectorAll('[data-pix]').length, 6);
      assert.equal(q(fw, '[data-slot="maps-settings"]').querySelectorAll('[title]').length, 0);
    });
  });

  it('a pixel preset re-requests at that size when the server allows it', async () => {
    await mount(2048, async (fw, calls) => {
      await tick();
      const before = renders(calls).length;
      q<HTMLButtonElement>(fw, '[data-pix="1024"]').click();
      await tick();
      const r = renders(calls);
      assert.ok(r.length > before);
      assert.equal(r[r.length - 1].body?.n_pix, 1024);
      assert.equal(q<HTMLInputElement>(fw, '[data-slot="pix-input"]').value, '1024');
    });
  });

  it('presets above an old 512 server cap are disabled and typed values clamp with a note', async () => {
    await mount(null, async (fw, calls) => {
      await tick();
      assert.equal(q<HTMLButtonElement>(fw, '[data-pix="1024"]').disabled, true);
      assert.equal(q<HTMLButtonElement>(fw, '[data-pix="512"]').disabled, false);
      const inp = q<HTMLInputElement>(fw, '[data-slot="pix-input"]');
      inp.value = '5000';
      inp.dispatchEvent(new Event('change'));
      await tick();
      assert.equal(renders(calls).pop()?.body?.n_pix, 512);
      assert.match(q(fw, '[data-slot="pix-note"]').textContent ?? '', /512/);
    });
  });

  it('junk in the pixel box changes nothing and sends nothing', async () => {
    await mount(null, async (fw, calls) => {
      const n = renders(calls).length;
      const inp = q<HTMLInputElement>(fw, '[data-slot="pix-input"]');
      inp.value = 'abc';
      inp.dispatchEvent(new Event('change'));
      await tick();
      assert.equal(renders(calls).length, n);
      assert.equal(inp.value, '256');
    });
  });

  it('a different size from the server is reported, not hidden', async () => {
    await mount(2048, async (fw) => {
      q<HTMLButtonElement>(fw, '[data-pix="1024"]').click();
      await tick();
      assert.match(q(fw, '[data-slot="status-note"]').textContent ?? '', /512 by 512/);
    }, 512);
  });

  it('kernel and width choices are sent', async () => {
    await mount(null, async (fw, calls) => {
      const k = q<HTMLSelectElement>(fw, '[data-slot="kernel-select"]');
      k.value = 'exact_wendland';
      k.dispatchEvent(new Event('change'));
      const w = q<HTMLInputElement>(fw, '[data-slot="width-input"]');
      w.value = '4';
      w.dispatchEvent(new Event('change'));
      await tick();
      const last = renders(calls).pop()?.body;
      assert.equal(last?.deposition, 'exact_wendland');
      assert.equal(last?.width_rvir, 4);
    });
  });

  it('settings survive an object change and a remount', async () => {
    await mount(2048, async (fw, calls, doc) => {
      q<HTMLButtonElement>(fw, '[data-pix="1024"]').click();
      const k = q<HTMLSelectElement>(fw, '[data-slot="kernel-select"]');
      k.value = 'exact_cubic';
      k.dispatchEvent(new Event('change'));
      q<HTMLInputElement>(fw, '[data-slot="sightline-toggle"]').click();
      fw.setColormap2D('viridis', true);
      fw.setVminVmax(0.2, 0.8);
      await tick();
      const prev = store.get().activeObject;
      store.selectObject({ ...prev, id: 'native-b', name: 'Native B' });
      await tick(60);
      try {
        const last = renders(calls).pop()?.body;
        assert.equal(last?.n_pix, 1024);
        assert.equal(last?.deposition, 'exact_cubic');
        assert.equal(q<HTMLSelectElement>(fw, '[data-slot="kernel-select"]').value, 'exact_cubic');
        assert.equal(q<HTMLInputElement>(fw, '[data-slot="sightline-toggle"]').checked, false);
        assert.equal(fw.getColormap2D().name, 'viridis');
        assert.equal(fw.getColormap2D().inverted, true);
        assert.deepEqual(fw.getVminVmax(), [0.2, 0.8]);
        // reload: a new workspace reads the stored prefs
        const again = loadMaps2DPrefs();
        assert.equal(again.nPix, 1024);
        assert.equal(again.showSightline, false);
        assert.ok(doc.defaultView?.localStorage.getItem(MAPS2D_PREFS_KEY));
      } finally {
        store.selectObject(prev);
      }
    });
  });

  it('vmin, vmax, colormap and invert never call the server', async () => {
    await mount(null, async (fw, calls) => {
      const n = calls.length;
      fw.setVminVmax(0.1, 0.9);
      fw.setColormap2D('magma');
      fw.setColormap2D('magma', true);
      const lo = q<HTMLInputElement>(fw, '[data-slot="vmin-input"]');
      lo.value = '0.3';
      lo.dispatchEvent(new Event('input'));
      await tick();
      assert.equal(calls.length, n);
    });
  });

  it('vmin at or above vmax typed by hand is refused', async () => {
    await mount(null, async (fw) => {
      fw.setVminVmax(0.2, 0.8);
      const lo = q<HTMLInputElement>(fw, '[data-slot="vmin-input"]');
      lo.value = '5';
      lo.dispatchEvent(new Event('input'));
      lo.value = 'abc';
      lo.dispatchEvent(new Event('change'));
      const [a, b] = fw.getVminVmax()!;
      assert.ok(a < b);
      assert.equal(a, 0.2);
    });
  });

  it('sightline toggle gates the overlay drawing', async () => {
    await mount(null, async (fw, _c, document) => {
      const draw = (): number => {
        let n = 0;
        const real = document.createElement('canvas').getContext('2d') as unknown as Record<string, unknown>;
        const ctx = new Proxy(real, {
          get: (t, k) => (typeof t[k as string] === 'function' ? (...a: unknown[]) => { n++; return (t[k as string] as (...x: unknown[]) => unknown)(...a); } : t[k as string]),
          set: (t, k, v) => { t[k as string] = v; return true; },
        }) as unknown as CanvasRenderingContext2D;
        (fw as unknown as { drawSightlineOverlay: (c: CanvasRenderingContext2D, r: object) => void }).drawSightlineOverlay(ctx, {
          x: 0, y: 0, w: 200, h: 200,
        });
        return n;
      };
      const on = draw();
      q<HTMLInputElement>(fw, '[data-slot="sightline-toggle"]').click();
      assert.equal(draw(), 0);
      q<HTMLInputElement>(fw, '[data-slot="sightline-toggle"]').click();
      assert.equal(draw(), on);
      assert.ok(on > 0, 'overlay draws when enabled');
    });
  });

  it('the map draws again when the line of a moved ray becomes known', async () => {
    await mount(null, async (fw) => {
      let n = 0;
      (fw as unknown as { redrawCanvas: () => void }).redrawCanvas = () => { n++; };
      const { activeObject, ray } = store.get();
      rememberCastLine(activeObject.id, ray, { p0: [-9, 1, 0], p1: [9, 1, 0], b_kpc: 1 });
      assert.equal(n, 1);
    });
  });

  it('source has no title= in the new markup', () => {
    const src = fs.readFileSync(path.resolve(process.cwd(), 'src/components/FitsWorkspace.ts'), 'utf8');
    const block = src.slice(src.indexOf('<aside class="cgs-fits-settings"'), src.indexOf('</aside>'));
    assert.ok(block.length > 100);
    assert.doesNotMatch(block, /\btitle=/);
  });

  it('collapses status box, actions, and job bar when idle so Color scale sits at the top, and reveals status text when active', async () => {
    await mount(2048, async (fw, _calls, doc) => {
      await tick(60);
      const win = doc.defaultView!;
      const aside = q<HTMLElement>(fw, '[data-slot="maps-settings"]');
      const statusBox = q<HTMLElement>(fw, '[data-slot="status-box"]');
      const actions = q<HTMLElement>(fw, '[data-slot="status-actions"]');
      const cancelBtn = q<HTMLButtonElement>(fw, '[data-slot="cancel-btn"]');
      const hostedAct = q<HTMLButtonElement>(fw, '[data-slot="hosted-act"]');
      const jobBar = q<HTMLElement>(fw, '[data-slot="job-bar"]');
      const statusNote = q<HTMLElement>(fw, '[data-slot="status-note"]');

      assert.equal(statusNote.textContent, '');
      assert.equal(statusNote.getAttribute('role'), 'status');
      assert.equal(statusNote.getAttribute('aria-live'), 'polite');
      assert.equal(statusNote.hidden, false);
      assert.equal(statusNote.closest('[hidden], [aria-hidden="true"]'), null);
      for (let node: HTMLElement | null = statusNote; node && node !== fw.el.parentElement; node = node.parentElement) {
        const cs = win.getComputedStyle(node);
        assert.notEqual(cs.display, 'none', `${node.tagName} ancestor must stay in AX tree`);
        assert.notEqual(cs.visibility, 'hidden', `${node.tagName} ancestor must not be visibility:hidden`);
      }

      assert.equal(statusBox.classList.contains('is-on'), false);
      assert.equal(statusBox.hidden, false);
      assert.notEqual(statusBox.getAttribute('aria-hidden'), 'true');
      assert.equal(win.getComputedStyle(statusBox).position, 'absolute');
      assert.equal(win.getComputedStyle(statusBox).width, '1px');
      assert.equal(win.getComputedStyle(statusBox).height, '1px');
      assert.equal(win.getComputedStyle(statusBox).pointerEvents, 'none');

      for (const el of [actions, cancelBtn, hostedAct, jobBar]) {
        assert.equal(el.hidden, true);
        assert.equal(el.getAttribute('aria-hidden'), 'true');
        assert.equal(el.classList.contains('is-on'), false);
        assert.equal(win.getComputedStyle(el).display, 'none');
      }
      assert.equal(cancelBtn.disabled, true);
      assert.equal(cancelBtn.tabIndex, -1);
      assert.equal(hostedAct.disabled, true);
      assert.equal(hostedAct.tabIndex, -1);

      const firstVisible = Array.from(aside.children).find((child) => {
        const el = child as HTMLElement;
        const cs = win.getComputedStyle(el);
        return !el.hidden && cs.display !== 'none' && cs.position !== 'absolute';
      });
      assert.match(firstVisible?.querySelector('summary')?.textContent ?? '', /^Color scale$/);
    });

    await mount(null, async (fw, _calls, doc) => {
      await tick(60);
      const win = doc.defaultView!;
      const statusBox = q<HTMLElement>(fw, '[data-slot="status-box"]');
      const actions = q<HTMLElement>(fw, '[data-slot="status-actions"]');
      const jobBar = q<HTMLElement>(fw, '[data-slot="job-bar"]');
      const statusNote = q<HTMLElement>(fw, '[data-slot="status-note"]');

      assert.match(statusNote.textContent ?? '', /Older server/);
      assert.equal(statusBox.hidden, false);
      assert.notEqual(statusBox.getAttribute('aria-hidden'), 'true');
      assert.equal(statusBox.classList.contains('is-on'), true);
      assert.equal(win.getComputedStyle(statusBox).display, 'flex');
      assert.equal(win.getComputedStyle(statusBox).position, 'sticky');

      assert.equal(actions.hidden, true);
      assert.equal(actions.getAttribute('aria-hidden'), 'true');
      assert.equal(win.getComputedStyle(actions).display, 'none');

      assert.equal(jobBar.hidden, true);
      assert.equal(jobBar.getAttribute('aria-hidden'), 'true');
      assert.equal(win.getComputedStyle(jobBar).display, 'none');
    });
  });
});
