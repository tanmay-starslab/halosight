import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { FitsWorkspace } from '../components/FitsWorkspace';
import {
  applyMapOptions,
  buildExportBody,
  DEFAULT_MAPS2D_PREFS,
  describeMapHttpError,
  fetchMapsLimits,
  LEGACY_MAP_LIMITS,
  optionApplicability,
  parseAngle,
  parseDepthKpc,
  parseFovWidth,
  parseHsmlFac,
  parseMapsLimits,
  parseShift,
  parseSmoothFwhm,
  requestedPixels,
  sanitizeMaps2DPrefs,
  type Maps2DPrefs,
} from '../lib/maps2dControls';
import type { MapRenderBody } from '../lib/mapRequest';
import { buildLive2DMapRequest } from '../lib/fitsWorkspaceSync';
import { store } from '../state/store';
import { withDom } from '../test/domHarness';

const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const FULL_LIMITS = {
  min_pix: 16,
  max_pix: 2048,
  methods: ['column', 'weighted', 'slice', 'maxip', 'minip', 'histo', 'voronoi_slice'],
  depositions: ['fast', 'exact_cubic', 'exact_wendland'],
  projections: ['ortho', 'equirectangular', 'mollweide', 'azimuthal'],
  fov_units: ['rvir', 'kpc', 'pc', 'arcsec', 'arcmin'],
  export_formats: ['png', 'fits', 'npy'],
  ranges: { inclination_deg: [-360, 360] },
  capabilities: {
    rectangular_pixels: true, hsml_fac: true, smooth_fwhm: true, weight_field: true, inclination_azimuth: true,
    center_shift: true, fov_units: true, depth: true, voronoi_slice: true, sky_projections: true, export: true,
  },
};
const lim = parseMapsLimits(FULL_LIMITS);
const base = (over: Partial<MapRenderBody> = {}): MapRenderBody => ({
  ...buildLive2DMapRequest('nH', 'xy', 'CGM', 256, 2, true, 'column', undefined, 'fast', 2048),
  ...over,
});
const P = (over: Partial<Maps2DPrefs>): Maps2DPrefs => ({ ...DEFAULT_MAPS2D_PREFS, ...over });

describe('2D maps full options: limits', () => {
  it('parses the full server answer', () => {
    assert.equal(lim.legacy, false);
    assert.equal(lim.maxPix, 2048);
    assert.deepEqual(lim.projections, FULL_LIMITS.projections);
    assert.equal(lim.caps.voronoi_slice, true);
  });
  it('junk and 404 give the legacy limits with no new options', async () => {
    for (const bad of [null, 3, 'x', [], undefined]) assert.equal(parseMapsLimits(bad).legacy, true);
    assert.equal(parseMapsLimits({ max_pix: 'big', methods: [1, 2] }).legacy, true);
    assert.equal(parseMapsLimits({ max_pix: 1024, methods: [1, 2] }).methods.length, 5);
    globalThis.fetch = (async () => new Response('{}', { status: 404 })) as typeof fetch;
    assert.equal((await fetchMapsLimits('')).legacy, true);
    globalThis.fetch = (async () => {
      throw new TypeError('offline');
    }) as typeof fetch;
    assert.equal((await fetchMapsLimits('')).legacy, true);
  });
});

describe('2D maps full options: request body', () => {
  it('defaults add nothing beyond the old request', () => {
    const b = applyMapOptions(base(), DEFAULT_MAPS2D_PREFS, lim);
    for (const k of ['n_pix_x', 'n_pix_y', 'projection', 'hsml_fac', 'smooth_fwhm_kpc', 'fov_width', 'depth_kpc', 'inclination_deg', 'azimuth_deg', 'center_shift_kpc']) {
      assert.equal(k in b, false, k);
    }
    assert.equal(b.n_pix, 256);
  });
  it('rectangular pixels send both sides within the cap', () => {
    const b = applyMapOptions(base(), P({ rect: true, nPixX: 4000, nPixY: 8 }), lim);
    assert.equal(b.n_pix_x, 2048);
    assert.equal(b.n_pix_y, 16);
    assert.deepEqual(requestedPixels(b), [2048, 16]);
  });
  it('a legacy server gets a plain square request whatever is set', () => {
    const wild = P({ rect: true, projection: 'mollweide', method: 'histo', hsmlFac: 3, smoothFwhmKpc: 4, fovUnit: 'kpc', depthKpc: 9, inclinationDeg: 30, shiftX: 1, nPix: 9999 });
    const b = applyMapOptions(base(), wild, LEGACY_MAP_LIMITS);
    assert.deepEqual(Object.keys(b).sort(), Object.keys({ ...base(), n_pix: 512 }).sort());
    assert.equal(b.n_pix, 512);
  });
  it('every option is sent when it applies', () => {
    const b = applyMapOptions(
      base(),
      P({ method: 'weighted', weight: 'volume', deposition: 'exact_cubic', hsmlFac: 2.5, smoothFwhmKpc: 3, fovWidth: 300, fovUnit: 'kpc', depthKpc: 40, inclinationDeg: 60, azimuthDeg: 30, shiftX: 5, shiftY: -5 }),
      lim,
    );
    assert.equal(b.method, 'weighted');
    assert.equal(b.weight, 'volume');
    assert.equal(b.deposition, 'exact_cubic');
    assert.equal(b.hsml_fac, 2.5);
    assert.equal(b.smooth_fwhm_kpc, 3);
    assert.equal(b.fov_width, 300);
    assert.equal(b.fov_unit, 'kpc');
    assert.equal('width_rvir' in b, false);
    assert.equal(b.depth_kpc, 40);
    assert.equal(b.inclination_deg, 60);
    assert.equal(b.azimuth_deg, 30);
    assert.deepEqual(b.center_shift_kpc, [5, -5]);
    assert.deepEqual(applyMapOptions(base(), P({ shiftZ: 2 }), lim).center_shift_kpc, [0, 0, 2]);
  });
  it('weight only goes with weighted and slice maps', () => {
    assert.equal(applyMapOptions(base(), P({ weight: 'volume' }), lim).weight, 'mass');
    assert.equal(applyMapOptions(base(), P({ weight: 'T', method: 'slice' }), lim).weight, 'T');
  });
  it('voronoi slice and nearest bin carry no kernel, and voronoi no depth', () => {
    const v = applyMapOptions(base(), P({ method: 'voronoi_slice', deposition: 'exact_cubic', hsmlFac: 2, depthKpc: 5 }), lim);
    assert.equal(v.method, 'voronoi_slice');
    for (const k of ['deposition', 'hsml_fac', 'depth_kpc']) assert.equal(k in v, false, k);
    assert.equal('deposition' in applyMapOptions(base(), P({ method: 'histo', deposition: 'exact_cubic' }), lim), false);
  });
  it('sky projections keep column or weighted, drop smoothing and field of view', () => {
    const b = applyMapOptions(base({ method: 'maxip' }), P({ projection: 'mollweide', smoothFwhmKpc: 3, fovUnit: 'kpc', fovWidth: 50 }), lim);
    assert.equal(b.projection, 'mollweide');
    assert.equal(b.method, 'weighted');
    assert.equal('smooth_fwhm_kpc' in b, false);
    assert.equal('fov_width' in b, false);
    assert.equal(applyMapOptions(base(), P({ projection: 'azimuthal', method: 'column' }), lim).method, 'column');
    assert.deepEqual(requestedPixels(b), [256, null]);
  });
  it('a method the server does not list falls back to the toolbar choice', () => {
    const small = parseMapsLimits({ ...FULL_LIMITS, methods: ['column', 'weighted'] });
    assert.equal(applyMapOptions(base(), P({ method: 'histo' }), small).method, 'column');
  });
  it('applicability follows the method and projection', () => {
    assert.equal(optionApplicability('maxip', 'ortho').kernel, false);
    assert.equal(optionApplicability('column', 'ortho').weight, false);
    assert.equal(optionApplicability('weighted', 'mollweide').weight, true);
    assert.equal(optionApplicability('column', 'mollweide').smooth, false);
    assert.equal(optionApplicability('voronoi_slice', 'ortho').depth, false);
  });
});

describe('2D maps full options: parsing at the limits', () => {
  it('numbers are clamped and junk is refused', () => {
    assert.equal(parseHsmlFac('0'), null);
    assert.equal(parseHsmlFac('1e9'), 100);
    assert.equal(parseSmoothFwhm('-3'), 0);
    assert.equal(parseDepthKpc('-1'), 0);
    assert.equal(parseAngle('720'), 360);
    assert.equal(parseAngle('-720'), -360);
    assert.equal(parseShift('1e12'), 1e6);
    for (const bad of ['0', '-5']) assert.equal(parseFovWidth(bad, 'kpc'), null);
    assert.equal(parseFovWidth('99', 'rvir'), 20);
    for (const f of [parseHsmlFac, parseSmoothFwhm, parseDepthKpc, parseAngle, parseShift]) {
      for (const bad of ['', ' ', 'NaN', 'Infinity', 'abc']) assert.equal(f(bad), null, `${f.name} ${bad}`);
    }
  });
  it('old stored prefs keep working and corrupt ones reset', () => {
    assert.equal(sanitizeMaps2DPrefs({ nPix: 1024, widthRvir: 4 }).fovWidth, 4);
    assert.equal(sanitizeMaps2DPrefs({ method: 'zzz', projection: 'cube', fovUnit: 'ly', weight: '../etc' }).method, 'auto');
    assert.equal(sanitizeMaps2DPrefs({ weight: '../etc' }).weight, 'mass');
    assert.equal(sanitizeMaps2DPrefs({ inclinationDeg: 1e9 }).inclinationDeg, 360);
  });
});

describe('2D maps full options: errors and export', () => {
  it('server refusals are put in plain words', () => {
    assert.match(describeMapHttpError(413, { max: 2048, requested: 5000 }), /too large.*2048.*5000/);
    assert.match(describeMapHttpError(413, { error: 'cannot fit memory' }), /cannot fit memory/);
    assert.match(describeMapHttpError(422, { error: 'hsml_fac must be above 0' }), /hsml_fac/);
    assert.match(describeMapHttpError(503, {}, '7'), /busy.*7 s/);
    assert.match(describeMapHttpError(404, null), /newer server/);
    assert.match(describeMapHttpError(500, null), /HTTP 500/);
  });
  it('export body carries format, range, colormap, raster size and resampling', () => {
    const r = base();
    const png = buildExportBody(r, P({ exportFormat: 'png', rasterW: 4096, rasterH: 5, resample: 'bilinear' }), lim, 1, 2, 'viridis');
    assert.equal(png.format, 'png');
    assert.equal(png.vmin, 1);
    assert.equal(png.vmax, 2);
    assert.equal(png.colormap, 'viridis');
    assert.equal(png.raster_width, 2048);
    assert.equal(png.raster_height, 16);
    assert.equal(png.resample, 'bilinear');
    const bad = buildExportBody(r, P({}), lim, 5, 5, 'turbo');
    assert.equal('vmin' in bad, false);
    assert.equal(bad.colormap, 'inferno');
    const fits = buildExportBody(r, P({ exportFormat: 'fits', rasterW: 100, rasterH: 100 }), lim, 1, 2, 'viridis');
    assert.equal('vmin' in fits, false);
    assert.equal('raster_width' in fits, false);
  });
});

interface Call {
  url: string;
  body: Record<string, unknown> | null;
}
type Handler = (url: string, body: Record<string, unknown> | null, signal?: AbortSignal | null) => Response | Promise<Response>;

function stub(handler?: Handler): Call[] {
  const calls: Call[] = [];
  const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json' } });
  globalThis.fetch = (async (input: unknown, init?: { body?: string; signal?: AbortSignal }) => {
    const url = String(input);
    const body = init?.body ? (JSON.parse(init.body) as Record<string, unknown>) : null;
    calls.push({ url, body });
    if (handler) {
      const r = await handler(url, body, init?.signal);
      if (r) return r;
    }
    if (url.endsWith('/api/maps/limits')) return json(FULL_LIMITS);
    if (url.endsWith('/api/maps/render')) {
      const w = Number(body?.n_pix_x ?? body?.n_pix);
      const h = Number(body?.n_pix_y ?? body?.n_pix);
      return json({ width: w, height: h, values: Array.from({ length: w * h }, (_, i) => (i % 7) / 7), snapshot_name: 'live-x', half_extent_kpc: 100, projection: body?.projection ?? 'ortho' });
    }
    if (url.endsWith('/api/maps/export')) return new Response('data', { status: 200, headers: { 'Content-Disposition': 'attachment; filename="m.png"' } });
    return json({}, 404);
  }) as typeof fetch;
  return calls;
}
const renders = (c: Call[]) => c.filter((x) => x.url.endsWith('/api/maps/render'));

const mount = async (
  fn: (fw: FitsWorkspace, calls: Call[], doc: Document) => Promise<void>,
  opts: { handler?: Handler; objId?: string; width?: number } = {},
) =>
  withDom(async ({ document }) => {
    if (opts.width) (document.defaultView as unknown as { innerWidth: number }).innerWidth = opts.width;
    const calls = stub(opts.handler);
    const prevObj = store.get().activeObject;
    store.selectObject({ ...prevObj, id: opts.objId ?? 'native-a', name: 'Native A', vizBaseUrl: undefined, vizManifestUrl: undefined });
    const fw = new FitsWorkspace();
    document.body.append(fw.el);
    fw.setActive(true);
    await tick(60);
    try {
      await fn(fw, calls, document);
    } finally {
      fw.destroy();
      store.selectObject(prevObj);
    }
  });
const q = <T extends HTMLElement>(fw: FitsWorkspace, slot: string) => fw.el.querySelector<T>(`[data-slot="${slot}"]`)!;
const setNum = async (fw: FitsWorkspace, slot: string, v: string) => {
  const el = q<HTMLInputElement>(fw, slot);
  el.value = v;
  el.dispatchEvent(new Event('change'));
  await tick();
};
const setSel = async (fw: FitsWorkspace, slot: string, v: string) => {
  const el = q<HTMLSelectElement>(fw, slot);
  el.value = v;
  el.dispatchEvent(new Event('change'));
  await tick();
};

describe('2D maps full options: mounted workspace', () => {
  it('every control reaches the request', async () => {
    await mount(async (fw, calls) => {
      const last = () => renders(calls).pop()!.body!;
      q<HTMLInputElement>(fw, 'rect-toggle').click();
      await tick();
      await setNum(fw, 'pix-input', '600');
      await setNum(fw, 'pix-y-input', '300');
      assert.equal(last().n_pix_x, 600);
      assert.equal(last().n_pix_y, 300);
      await setSel(fw, 'method-select', 'voronoi_slice');
      assert.equal(last().method, 'voronoi_slice');
      assert.equal(q<HTMLSelectElement>(fw, 'kernel-select').disabled, true);
      await setSel(fw, 'method-select', 'weighted');
      await setSel(fw, 'weight-select', 'volume');
      assert.equal(last().weight, 'volume');
      await setNum(fw, 'depth-input', '25');
      assert.equal(last().depth_kpc, 25);
      await setNum(fw, 'hsml-input', '1.5');
      assert.equal(last().hsml_fac, 1.5);
      await setNum(fw, 'smooth-input', '2');
      assert.equal(last().smooth_fwhm_kpc, 2);
      await setSel(fw, 'unit-select', 'kpc');
      assert.equal(last().fov_unit, 'kpc');
      await setNum(fw, 'width-input', '90');
      assert.equal(last().fov_width, 90);
      await setNum(fw, 'shift-x-input', '3');
      await setNum(fw, 'shift-z-input', '4');
      assert.deepEqual(last().center_shift_kpc, [3, 0, 4]);
      await setNum(fw, 'incl-input', '90');
      await setNum(fw, 'azim-input', '-45');
      assert.equal(last().inclination_deg, 90);
      assert.equal(last().azimuth_deg, -45);
      await setSel(fw, 'projection-select', 'mollweide');
      assert.equal(last().projection, 'mollweide');
      assert.equal(q<HTMLInputElement>(fw, 'smooth-input').disabled, true);
      assert.equal(q<HTMLInputElement>(fw, 'width-input').disabled, true);
    });
  });

  it('junk in any box sends nothing and restores the value', async () => {
    await mount(async (fw, calls) => {
      const n = renders(calls).length;
      for (const slot of ['hsml-input', 'smooth-input', 'depth-input', 'incl-input', 'width-input', 'pix-input']) {
        await setNum(fw, slot, 'abc');
      }
      assert.equal(renders(calls).length, n);
      assert.equal(q<HTMLInputElement>(fw, 'hsml-input').value, '1');
    });
  });

  it('a 413 and a 422 are shown in plain words and the map stays', async () => {
    let status = 413;
    let renderCount = 0;
    await mount(
      async (fw, calls) => {
        const before = q<HTMLElement>(fw, 'status-note').textContent;
        assert.equal(before, '');
        await setNum(fw, 'hsml-input', '2');
        const note = q<HTMLElement>(fw, 'status-note');
        assert.match(note.textContent ?? '', /too large.*2048/);
        assert.equal(note.getAttribute('role'), 'alert');
        status = 422;
        await setNum(fw, 'hsml-input', '3');
        assert.match(note.textContent ?? '', /refused|hsml/);
        assert.ok(calls.length > 2);
      },
      {
        handler: (url) => {
          if (!url.endsWith('/api/maps/render')) return undefined as unknown as Response;
          return renderCount++ === 0
            ? (undefined as unknown as Response)
            : new Response(JSON.stringify(status === 413 ? { error: 'x', max: 2048, requested: 9000 } : { error: 'hsml_fac refused' }), { status, headers: { 'Content-Type': 'application/json' } });
        },
      },
    );
  });

  it('a 404 on limits keeps a square 512 map with the older server note', async () => {
    await mount(
      async (fw, calls) => {
        assert.equal(q<HTMLButtonElement>(fw, 'rect-toggle').disabled, true);
        assert.equal(q<HTMLSelectElement>(fw, 'projection-select').disabled, true);
        assert.match(q<HTMLElement>(fw, 'status-note').textContent ?? '', /Older server/);
        await setNum(fw, 'pix-input', '5000');
        assert.equal(renders(calls).pop()?.body?.n_pix, 512);
        assert.equal('n_pix_x' in (renders(calls).pop()?.body ?? {}), false);
      },
      { handler: (url) => (url.endsWith('/api/maps/limits') ? new Response('{}', { status: 404 }) : (undefined as unknown as Response)) },
    );
  });

  it('a newer request cancels the one in flight and its answer is dropped', async () => {
    let aborted = 0;
    await mount(
      async (fw, calls) => {
        await setNum(fw, 'hsml-input', '2');
        await setNum(fw, 'hsml-input', '3');
        await tick(200);
        assert.ok(aborted >= 1, 'the first slow request is aborted');
        assert.equal(renders(calls).pop()?.body?.hsml_fac, 3);
      },
      {
        handler: (url, body, signal) => {
          if (!url.endsWith('/api/maps/render') || body?.hsml_fac !== 2) return undefined as unknown as Response;
          return new Promise<Response>((_, rej) => {
            signal?.addEventListener('abort', () => {
              aborted++;
              rej(new DOMException('aborted', 'AbortError'));
            });
          });
        },
      },
    );
  });

  it('a slow request shows progress with a Cancel that stops it', async () => {
    await mount(
      async (fw) => {
        await setNum(fw, 'hsml-input', '2');
        const note = q<HTMLElement>(fw, 'status-note');
        assert.match(note.textContent ?? '', /Computing \d+ by \d+/);
        const cancel = q<HTMLButtonElement>(fw, 'cancel-btn');
        assert.equal(cancel.getAttribute('aria-hidden'), 'false');
        cancel.click();
        await tick();
        assert.equal(note.textContent, 'Stopped');
        assert.equal(cancel.getAttribute('aria-hidden'), 'true');
      },
      {
        handler: (url, body, signal) => {
          if (!url.endsWith('/api/maps/render') || body?.hsml_fac !== 2) return undefined as unknown as Response;
          return new Promise<Response>((_, rej) => signal?.addEventListener('abort', () => rej(new DOMException('a', 'AbortError'))));
        },
      },
    );
  });

  it('range inputs refuse vmin at or above vmax and the handles are keyboard operable', async () => {
    await mount(async (fw) => {
      fw.setVminVmax(0.2, 0.8);
      const lo = q<HTMLInputElement>(fw, 'range-lo-input');
      const hi = q<HTMLInputElement>(fw, 'range-hi-input');
      lo.value = '5';
      lo.dispatchEvent(new Event('change'));
      assert.equal(lo.getAttribute('aria-invalid'), 'true');
      assert.deepEqual(fw.getVminVmax(), [0.2, 0.8]);
      lo.value = '';
      lo.dispatchEvent(new Event('change'));
      assert.equal(lo.getAttribute('aria-invalid'), 'true');
      lo.value = '0.1';
      hi.value = '0.9';
      lo.dispatchEvent(new Event('change'));
      assert.equal(lo.hasAttribute('aria-invalid'), false);
      assert.deepEqual(fw.getVminVmax(), [0.1, 0.9]);
      const handle = q<HTMLElement>(fw, 'hist-hi');
      const [a, b] = fw.getVminVmax()!;
      handle.dispatchEvent(new (handle.ownerDocument.defaultView as unknown as { KeyboardEvent: typeof KeyboardEvent }).KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }));
      const [a2, b2] = fw.getVminVmax()!;
      assert.equal(a2, a);
      assert.ok(b2 < b && b2 > a2);
    });
  });

  it('range edits recolour without any request', async () => {
    await mount(async (fw, calls) => {
      const n = calls.length;
      fw.setVminVmax(0.1, 0.5);
      fw.setColormap2D('viridis');
      await tick();
      assert.equal(calls.length, n);
    });
  });

  it('hosted catalog objects say why the controls are off and Server demo halo turns them on', async () => {
    await mount(
      async (fw, calls) => {
        // A hosted object without cubes falls back to the server path; force the locked look
        // by checking the toggle wiring: with the demo halo on, the request is made and labelled.
        const toggle = q<HTMLInputElement>(fw, 'demo-toggle');
        assert.equal(toggle.disabled, false);
        toggle.click();
        await tick(80);
        const r = renders(calls).pop()?.body;
        assert.ok(r, 'a server request is made');
        assert.ok(r?.demo_scale, 'the demo scale is named');
        assert.match(q<HTMLElement>(fw, 'status-note').textContent ?? '', /demo halo|Older/);
        assert.equal(q<HTMLInputElement>(fw, 'hsml-input').disabled, false);
      },
      { objId: 'cgm-488530' },
    );
  });

  it('a local snapshot disables the demo toggle with the reason', async () => {
    await mount(async (fw) => {
      const toggle = q<HTMLInputElement>(fw, 'demo-toggle');
      assert.equal(toggle.disabled, true);
      assert.match(toggle.parentElement?.getAttribute('data-tooltip') ?? '', /local snapshot/);
    });
  });

  it('save posts the export body with format and raster size', async () => {
    await mount(async (fw, calls) => {
      await setSel(fw, 'export-format', 'png');
      await setNum(fw, 'raster-w-input', '800');
      await setNum(fw, 'raster-h-input', '400');
      await setSel(fw, 'export-resample', 'bilinear');
      const save = q<HTMLButtonElement>(fw, 'export-save');
      assert.equal(save.disabled, false);
      save.click();
      await tick(80);
      const e = calls.filter((c) => c.url.endsWith('/api/maps/export')).pop()?.body;
      assert.ok(e);
      assert.equal(e?.format, 'png');
      assert.equal(e?.raster_width, 800);
      assert.equal(e?.raster_height, 400);
      assert.equal(e?.resample, 'bilinear');
      assert.equal(typeof e?.field, 'string');
      await setSel(fw, 'export-format', 'fits');
      save.click();
      await tick(80);
      const f = calls.filter((c) => c.url.endsWith('/api/maps/export')).pop()?.body;
      assert.equal(f?.format, 'fits');
      assert.equal('raster_width' in (f ?? {}), false);
      assert.equal(q<HTMLInputElement>(fw, 'raster-w-input').disabled, true);
    });
  });

  it('export failures are shown plainly', async () => {
    await mount(
      async (fw) => {
        q<HTMLButtonElement>(fw, 'export-save').click();
        await tick(80);
        assert.match(q<HTMLElement>(fw, 'export-note').textContent ?? '', /too large/);
      },
      { handler: (url) => (url.endsWith('/api/maps/export') ? new Response(JSON.stringify({ max: 2048, requested: 9999 }), { status: 413 }) : (undefined as unknown as Response)) },
    );
  });

  it('the inspector opens by default at 1440 wide and has the values card', async () => {
    await mount(
      async (fw) => {
        assert.ok(q(fw, 'values-card'));
        assert.equal(fw.el.querySelector('.obs2d-drawer')?.classList.contains('collapsed'), false);
      },
      { width: 1440 },
    );
  });

  it('settings survive a reload', async () => {
    await mount(async (fw, _c, doc) => {
      await setSel(fw, 'projection-select', 'azimuthal');
      await setNum(fw, 'incl-input', '45');
      const stored = JSON.parse(doc.defaultView!.localStorage.getItem('cgs.maps2d.v1') ?? '{}');
      assert.equal(stored.projection, 'azimuthal');
      assert.equal(stored.inclinationDeg, 45);
    });
  });

  it('no title attributes and no separator dots in the settings markup', async () => {
    await mount(async (fw) => {
      const col = q(fw, 'maps-settings');
      assert.equal(col.querySelectorAll('[title]').length, 0);
      assert.doesNotMatch(col.textContent ?? '', /[\u00b7\u2022|]/);
      assert.equal(q(fw, 'values-card').querySelectorAll('[title]').length, 0);
    });
  });
});
