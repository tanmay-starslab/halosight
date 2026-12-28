import { decodeBinaryPayload } from '../api/binaryPayload';
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { FitsWorkspace } from '../components/FitsWorkspace';
import { clearHostedVizManifestCache } from '../lib/hostedVizCube';
import {
  cellWarning,
  downloadLine,
  errorCodeOf,
  HOSTED_GAS_ONLY_LIMIT,
  hostedErrorInfo,
  megabytes,
  parseHostedCellsLimits,
  parsePreflight,
  parseProvenance,
  previewLabel,
  provenanceLine,
  sig2,
  stageText,
} from '../lib/hostedCells';
import { ION_CUBE_NOTE } from '../lib/ionCubeModel';
import { hostedMapLimits, parseMapsLimits, describeMapHttpError } from '../lib/maps2dControls';
import { store } from '../state/store';
import { withDom } from '../test/domHarness';
import { contractProvenance, createMockCells, MOCK_OBJECT_ID, type MockCellsOptions } from '../test/mockHostedCells';
import type { CosmicObject } from '../types';

const tick = (ms = 40) => new Promise((r) => setTimeout(r, ms));
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  clearHostedVizManifestCache();
});

const gzip = async (b: Uint8Array<ArrayBuffer>) =>
  new Uint8Array(await new Response(new Blob([b]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer());
const sha256 = async (b: Uint8Array<ArrayBuffer>) =>
  Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', b)), (x) => x.toString(16).padStart(2, '0')).join('');

/** Tiny viz pack: one 8 cube level, 50 kpc voxels, so the preview label reads voxel 50 kpc... L0 half 200 gives 50. */
async function vizPack() {
  const n = 8;
  const raw = new Uint8Array(n ** 3);
  for (let i = 0; i < raw.length; i++) raw[i] = 60 + (i % 90);
  const gz = await gzip(raw);
  const cubes = { L0: { vmin: -4, vmax: -1, raw_bytes: raw.length, raw_sha256: await sha256(raw), gz: { path: 'gas/L0/nH.gz' } } };
  const manifest = {
    schema: 'tng50-viz/2',
    frame: { rows: [[1, 0, 0], [0, 1, 0], [0, 0, 1]] },
    levels: { L0: { half_kpc: 200, n, voxel_kpc: 50 } },
    generator: { gas: 'tngsight.volume/2' },
    gas: { levels: ['L0'], fields: { nH: { cubes }, OVI: { cubes } } },
  };
  return { manifest, gz };
}

const hostedObj = (prev: CosmicObject): CosmicObject =>
  ({ ...prev, id: MOCK_OBJECT_ID, name: 'Mock Halo', scale: 'CGM', unit: 'kpc', boxSize: 400, hdf5Path: undefined, vizBaseUrl: 'https://example.test/hc/', vizManifestUrl: 'https://example.test/hc/manifest_v2.json' }) as CosmicObject;

interface Ctx { fw: FitsWorkspace; mock: ReturnType<typeof createMockCells>; doc: Document }
const mount = async (opt: MockCellsOptions, fn: (c: Ctx) => Promise<void>, preset?: (doc: Document) => void) => {
  const pack = await vizPack();
  await withDom(async ({ document }) => {
    localStorage.clear();
    preset?.(document);
    const mock = createMockCells(opt);
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const u = String(input);
      if (u.includes('manifest_v2.json')) return new Response(JSON.stringify(pack.manifest));
      if (u.includes('gas/L0/nH.gz')) return new Response(pack.gz);
      return (await mock.handle(input, init)) ?? new Response('{}', { status: 404 });
    }) as typeof fetch;
    const prev = store.get().activeObject;
    store.selectObject(hostedObj(prev));
    const fw = new FitsWorkspace();
    document.body.append(fw.el);
    fw.setActive(true);
    try {
      await fn({ fw, mock, doc: document });
    } finally {
      fw.destroy();
      store.selectObject(prev);
    }
  });
};
const q = <T extends HTMLElement>(fw: FitsWorkspace, slot: string) => fw.el.querySelector<T>(`[data-slot="${slot}"]`)!;
const text = (fw: FitsWorkspace, slot: string) => (q(fw, slot).textContent ?? '').replace(/\s+/g, ' ').trim();
const until = async (what: () => boolean, ms = 4000) => {
  const t0 = Date.now();
  while (!what() && Date.now() - t0 < ms) await tick(20);
  assert.ok(what(), 'condition not reached');
};
const cellNote = (fw: FitsWorkspace) => `${text(fw, 'cell-note-main')} ${text(fw, 'cell-note-warn')}`.trim();
const renders = (m: ReturnType<typeof createMockCells>) => m.calls.filter((c) => c.method === 'POST' && /\/api\/maps\/(render|jobs)$/.test(c.url));

describe('hosted cell maps: pure helpers', () => {
  it('two significant digits, ties up, as in the contract example', () => {
    assert.equal(sig2(0.0195), '0.020');
    assert.equal(sig2(0.2), '0.20');
    assert.equal(sig2(0.78125), '0.78');
    assert.equal(sig2(12.5), '13');
  });

  it('the label under the map is the contract sentence, from the server numbers only', () => {
    const p = parseProvenance(contractProvenance())!;
    assert.equal(provenanceLine(p), 'Real gas cells, cell size 0.20 to 0.71 kpc (median 0.33). Pixel 0.020 kpc.');
    assert.equal(
      provenanceLine({ ...p, outsideBundle: true }),
      'Real gas cells, cell size 0.20 to 0.71 kpc (median 0.33). Pixel 0.020 kpc. Beyond the hosted cells, no data.',
    );
    assert.equal(previewLabel(256, 0.78125), 'Preview from 256 cube, voxel 0.78 kpc');
    assert.equal(downloadLine(54e6), 'Download 54 MB of real cells, once');
    assert.equal(downloadLine(170327552), 'Download 170 MB of real cells, once');
    assert.equal(parseProvenance({ ...contractProvenance(), source: 'server_snapshot' }), null);
  });

  it('every contract error code has plain words and the right button', () => {
    const codes: Array<[string, 'retry' | 'fast' | null]> = [
      ['bundle_not_found', null], ['bundle_too_large_use_bricked', null], ['bundle_download_failed', 'retry'],
      ['bundle_download_timeout', 'retry'], ['exact_budget_exceeded', 'fast'], ['out_of_region', null],
      ['particle_type_unavailable', null], ['invalid_fov', null], ['missing_object_id', null], ['memory_busy', 'retry'], ['queue_full', 'retry'],
    ];
    for (const [c, a] of codes) {
      const info = hostedErrorInfo(c, {});
      assert.ok(info, c);
      assert.equal(info.action, a, c);
      assert.doesNotMatch(info.text, / \u00b7 |\|/);
    }
    assert.equal(hostedErrorInfo('invalid_fov', { reason: 'rvir missing' })?.text, 'Field of view refused, rvir missing');
    assert.equal(hostedErrorInfo('particle_type_unavailable', { requested: 'star', available: ['gas'] })?.text, HOSTED_GAS_ONLY_LIMIT);
    assert.equal(hostedErrorInfo('particle_type_unavailable', { requested: 'dm', available: ['gas'] })?.text, HOSTED_GAS_ONLY_LIMIT);
    assert.equal(describeMapHttpError(422, { code: 'particle_type_unavailable', detail: { requested: 'dm', available: ['gas'] } }), HOSTED_GAS_ONLY_LIMIT);
    assert.match(HOSTED_GAS_ONLY_LIMIT, /gas cells only/i);
    assert.match(HOSTED_GAS_ONLY_LIMIT, /local simulation file with PartType4/i);
    assert.match(HOSTED_GAS_ONLY_LIMIT, /dark-matter maps are not supported yet/i);
    assert.equal(hostedErrorInfo('nope', {}), null);
    assert.deepEqual(errorCodeOf({ error_code: 'queue_full', error_detail: { a: 1 } }), { code: 'queue_full', detail: { a: 1 } });
    // The code wins over the status: a 413 that is not "map too large" and a 404 that is not "newer server".
    assert.equal(describeMapHttpError(413, { error: 'x', code: 'bundle_too_large_use_bricked', detail: {} }), 'This object is too large for in-memory cells, the 256 cube stays');
    assert.equal(describeMapHttpError(404, { error: 'x', code: 'bundle_not_found', detail: {} }), 'No real cells hosted for this object');
    assert.equal(describeMapHttpError(413, { requested: 9000, max: 4096 }), 'Map too large (limit 4096, asked 9000)');
  });

  it('stage text and preflight parsing', () => {
    const stages = [{ name: 'download', state: 'running', progress: 0.62 }];
    assert.equal(stageText('download', stages), 'Downloading 62%');
    assert.equal(stageText('parse', stages), 'Parsing');
    assert.equal(stageText('render', stages), 'Drawing');
    assert.equal(stageText('encode', stages), 'Finishing');
    assert.equal(stageText(undefined, stages), '');
    assert.equal(parsePreflight({ available: false }), null);
    assert.equal(parsePreflight({ object_id: 'a', available: true, bytes: 5, route: 'bricked' })?.route, 'bricked');
  });

  it('limits: capability and hosted cap are read, absence means no real cells', () => {
    const on = createMockCells().handle('/api/maps/limits').then((r) => r!.json());
    return on.then((j) => {
      const lim = parseMapsLimits(j);
      assert.equal(lim.hostedCells?.maxPix, 4096);
      assert.equal(lim.hostedCells?.alwaysAsync, true);
      assert.equal(hostedMapLimits(lim).maxPix, 4096);
      assert.equal(lim.maxPix, 2048);
      const { capabilities, ...rest } = j as Record<string, unknown>;
      const old = parseMapsLimits({ ...rest, capabilities: { ...(capabilities as object), hosted_cells: false } });
      assert.equal(old.hostedCells, null);
      assert.equal(hostedMapLimits(old).maxPix, 2048);
    });
  });

  it('hardens limits, preflight, provenance, and formatting against corrupt/non-finite/synthetic inputs', () => {
    // parseHostedCellsLimits
    assert.equal(parseHostedCellsLimits(null, null), null);
    assert.equal(parseHostedCellsLimits([], {}), null);
    assert.equal(parseHostedCellsLimits({ max_pix: Number.NaN }, {}), null);
    assert.equal(parseHostedCellsLimits({ max_pix: Number.POSITIVE_INFINITY }, {}), null);
    assert.equal(parseHostedCellsLimits({ max_pix: 0 }, {}), null);
    assert.equal(parseHostedCellsLimits({ max_pix: 15 }, {}), null);
    assert.equal(parseHostedCellsLimits({ max_pix: 1e30 }, {}), null);
    assert.deepEqual(
      parseHostedCellsLimits(
        { max_pix: 2048.9, sync_max_download_bytes: -10, exact_budget_pixel_cells: 0 },
        { hosted_always_async: 'true' },
      ),
      { maxPix: 2048, syncMaxDownloadBytes: 16 * 1024 * 1024, exactBudgetPixelCells: 4e7, alwaysAsync: false },
    );
    assert.equal(parseHostedCellsLimits({ max_pix: 512, sync_max_download_bytes: 0 }, {})?.syncMaxDownloadBytes, 0);
    assert.equal(
      parseHostedCellsLimits({ max_pix: 512, exact_budget_pixel_cells: Number.POSITIVE_INFINITY }, {})?.exactBudgetPixelCells,
      4e7,
    );

    // parsePreflight
    assert.equal(parsePreflight({ available: true, object_id: '', bytes: 100 }), null);
    assert.equal(parsePreflight({ available: true, object_id: '   ', bytes: 100 }), null);
    assert.equal(parsePreflight({ available: true, object_id: 'obj\n1', bytes: 100 }), null);
    assert.equal(parsePreflight({ available: true, object_id: 'obj', bytes: 0 }), null);
    assert.equal(parsePreflight({ available: true, object_id: 'obj', bytes: -1 }), null);
    assert.equal(parsePreflight({ available: true, object_id: 'obj', bytes: Number.NaN }), null);
    assert.equal(parsePreflight({ available: true, object_id: 'obj', bytes: Number.POSITIVE_INFINITY }), null);
    assert.equal(parsePreflight({ available: true, object_id: 'obj', bytes: 1e30 }), null);
    assert.equal(parsePreflight({ available: true, object_id: 'obj', bytes: 50, route: 'bogus' }), null);
    const pfSanitized = parsePreflight({
      available: true,
      object_id: 'obj-1',
      bytes: 1024,
      n_cells: -5,
      est_download_s: Number.NaN,
      est_render_s: -2,
    });
    assert.deepEqual(pfSanitized, {
      objectId: 'obj-1',
      bytes: 1024,
      cached: false,
      nCells: 0,
      fitsInMemory: true,
      route: 'cells',
      estDownloadS: 0,
      estRenderS: 0,
    });
    const nullProtoPf = Object.assign(Object.create(null), { available: true, object_id: 'obj-np', bytes: 5 });
    assert.equal(parsePreflight(nullProtoPf)?.objectId, 'obj-np');
    const inheritedPf = Object.create({ available: true, object_id: 'bad', bytes: 10 });
    assert.equal(parsePreflight(inheritedPf), null);

    // parseProvenance: honest synthetic=false preservation & corrupt field guards
    assert.ok(parseProvenance(contractProvenance({ synthetic: false })));
    assert.equal(parseProvenance(contractProvenance({ synthetic: true })), null);
    assert.equal(parseProvenance(contractProvenance({ synthetic: 'false' })), null);
    assert.equal(parseProvenance(contractProvenance({ synthetic: 1 })), null);
    assert.equal(parseProvenance(contractProvenance({ object_id: '' })), null);
    assert.equal(parseProvenance(contractProvenance({ object_id: 'id\0bad' })), null);
    const badProv = parseProvenance(
      contractProvenance({
        n_cells_in_view: -10,
        pixel_kpc: Number.NaN,
        support_capped_cells: Number.POSITIVE_INFINITY,
        cell_support_kpc: { p10: 0.9, p50: 0.3, p90: 0.7 },
      }),
    )!;
    assert.equal(badProv.nCellsInView, 0);
    assert.equal(badProv.pixelKpc, 0);
    assert.equal(badProv.supportCappedCells, 0);
    assert.equal(badProv.cellSupport, null);
    assert.equal(
      parseProvenance(contractProvenance({ cell_support_kpc: { p10: 0, p50: 0.3, p90: 0.7 } }))?.cellSupport,
      null,
    );
    assert.equal(
      parseProvenance(contractProvenance({ cell_support_kpc: { p10: 0.2, p50: Number.NaN, p90: 0.7 } }))?.cellSupport,
      null,
    );

    // formatting and error helpers
    assert.equal(sig2(Number.NaN), '');
    assert.equal(sig2(Number.POSITIVE_INFINITY), '');
    assert.equal(sig2(0), '0.0');
    assert.equal(sig2(-0), '0.0');
    assert.equal(sig2(1e-7), '0.00000010');
    assert.equal(sig2(1e-20), '1.0e-20');
    assert.equal(megabytes(Number.NaN), '');
    assert.equal(megabytes(Number.POSITIVE_INFINITY), '');
    assert.equal(megabytes(-5e6), '');
    assert.equal(megabytes(0), '0.0');
    assert.equal(downloadLine(0), 'Download real cells, once');
    assert.equal(downloadLine(Number.NaN), 'Download real cells, once');
    assert.equal(downloadLine(-100), 'Download real cells, once');
    assert.equal(previewLabel(Number.NaN, Number.POSITIVE_INFINITY), 'Preview from cube');
    assert.equal(previewLabel(0, 0.5), 'Preview from cube, voxel 0.50 kpc');
    assert.equal(previewLabel(256, Number.POSITIVE_INFINITY), 'Preview from 256 cube');
    assert.equal(cellWarning({ ...badProv, finerThanCells: false, supportCappedCells: Number.POSITIVE_INFINITY }), '');
    assert.equal(
      provenanceLine({ ...badProv, cellSupport: { p10: Number.NaN, p50: 0.3, p90: 0.7 }, pixelKpc: Number.NaN }),
      'Real gas cells, no cells in this view.',
    );
    assert.equal(
      provenanceLine({ ...badProv, nCellsInView: 500, cellSupport: null, pixelKpc: 0.02 }),
      'Real gas cells, 500 cells in this view. Pixel 0.020 kpc.',
    );
    assert.equal(hostedErrorInfo('invalid_fov', { reason: '   \n\t  ' })?.text, 'Field of view refused');
    assert.equal(hostedErrorInfo('invalid_fov', { reason: 'rvir\nmissing' })?.text, 'Field of view refused, rvir missing');
    assert.equal(hostedErrorInfo('invalid_fov', Object.create({ reason: 'inherited' }))?.text, 'Field of view refused');
    assert.equal(errorCodeOf({ code: '   ', detail: {} }), null);
    assert.equal(errorCodeOf({ code: 'bad\0code', detail: {} }), null);
    assert.equal(errorCodeOf({ error_code: '' }), null);
    assert.equal(stageText('download', [{ name: 'download', progress: Number.NaN }]), 'Downloading');
    assert.equal(stageText('download', [{ name: 'download', progress: 1.8 }]), 'Downloading 100%');
    assert.equal(stageText('download', [{ name: 'download', progress: -0.5 }]), 'Downloading 0%');
  });
});

describe('hosted cell maps: mounted workspace against the mock server', () => {
  it('not cached and small: preview first, then a job with stages, then the real cells and the exact label', async () => {
    await mount({ bytes: 54e6, pollsPerStage: 2 }, async ({ fw, mock }) => {
      await until(() => /^Preview from 8 cube, voxel 50 kpc$/.test(cellNote(fw)));
      assert.equal(q<HTMLElement>(fw, 'cell-note').hidden, false);
      // The old lock is gone: controls work for a hosted object.
      assert.equal(q<HTMLSelectElement>(fw, 'method-select').disabled, false);
      assert.equal(q<HTMLButtonElement>(fw, 'match-canvas').disabled, false);
      await until(() => /Downloading|Parsing|Drawing|Finishing/.test(text(fw, 'status-note')));
      assert.match(text(fw, 'status-note'), /^Refining with real cells, (Downloading \d+%|Parsing|Drawing|Finishing)/);
      await until(() => /^Real gas cells/.test(cellNote(fw)), 8000);
      assert.equal(cellNote(fw), 'Real gas cells, cell size 0.20 to 0.71 kpc (median 0.33). Pixel 0.78 kpc. Pixels finer than the cells show the smoothing kernel of each cell, with no new information.');
      const pre = mock.calls.find((c) => c.url.startsWith('/api/maps/hosted/preflight'))!;
      assert.match(pre.url, new RegExp(`object_id=${MOCK_OBJECT_ID}`));
      const job = mock.calls.find((c) => c.url === '/api/maps/jobs' && c.method === 'POST')!;
      assert.equal(job.body?.source, 'hosted_cells');
      assert.equal(job.body?.object_id, MOCK_OBJECT_ID);
      assert.equal(job.body?.demo_scale, undefined);
      assert.equal(job.body?.scale, undefined);
      assert.ok(mock.calls.some((c) => c.method === 'DELETE'), 'the finished job is freed');
      assert.equal(text(fw, 'status-note'), '');
    });
  });

  it('an ion map from the cube names its older model on the map, in the figure and in the FITS notes; real cells and gas do not', async () => {
    const shown = (fw: FitsWorkspace) => (fw as unknown as { currentMap: { note?: string; settings?: string[]; volumeProvenance?: string } | null }).currentMap;
    await mount({ capability: false }, async ({ fw }) => {
      const stage = q<HTMLElement>(fw, 'canvas-stage');
      await until(() => shown(fw) !== null);
      assert.equal(cellNote(fw), '', 'gas density');
      assert.ok(stage.classList.contains('has-cell-note'), 'the room for the line is kept before an ion is picked');
      store.patch({ activeField: 'OVI' });
      await until(() => cellNote(fw) === ION_CUBE_NOTE);
      assert.equal(shown(fw)?.note, ION_CUBE_NOTE);
      assert.match(shown(fw)?.volumeProvenance ?? '', /Hosted Trident HM2012/);
      const words: string[] = [];
      const proto = HTMLCanvasElement.prototype as unknown as { getContext: (...a: unknown[]) => unknown };
      const stub = proto.getContext;
      proto.getContext = function (...a: unknown[]) {
        const ctx = stub.apply(this, a) as Record<string, unknown> | null;
        if (ctx && a[0] === '2d') ctx.fillText = (s: string) => void words.push(s);
        return ctx;
      };
      try {
        fw.el.querySelector<HTMLButtonElement>('[data-action="export-png"]')!.click();
      } finally {
        proto.getContext = stub;
      }
      assert.ok(words.includes(ION_CUBE_NOTE), words.join(' / '));
      let notes: string[] = [];
      const prev = globalThis.fetch;
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input).endsWith('/api/export/fits-2d')) notes = (decodeBinaryPayload((init!.body as Uint8Array<ArrayBuffer>).buffer) as { notes: string[] }).notes;
        return prev(input, init);
      }) as typeof fetch;
      fw.el.querySelector<HTMLButtonElement>('[data-action="export-fits"]')!.click();
      await until(() => notes.length > 0);
      assert.equal(notes.slice(-2).join(' '), ION_CUBE_NOTE);
      assert.ok(notes.slice(-2).every((n) => n.length <= 72), 'each sentence fits one FITS card');
      store.patch({ activeField: 'nH' });
      await until(() => shown(fw)?.note === undefined);
      assert.equal(cellNote(fw), '');
    });
    await mount({ cached: true }, async ({ fw }) => {
      store.patch({ activeField: 'OVI' });
      await until(() => /^Real gas cells/.test(cellNote(fw)) && /CLOUDY/.test(shown(fw)?.volumeProvenance ?? ''));
      assert.doesNotMatch(cellNote(fw), /older ionization model/);
      assert.equal(shown(fw)?.note, undefined);
      store.patch({ activeField: 'nH' });
    });
  });

  it('amber note when pixels are finer than the cells, none otherwise', async () => {
    await mount({ cached: true, prov: { finer_than_cells: true } }, async ({ fw }) => {
      await until(() => /^Real gas cells/.test(cellNote(fw)));
      assert.equal(text(fw, 'cell-note-warn'), 'Pixels finer than the cells show the smoothing kernel of each cell, with no new information.');
    });
    await mount({ cached: true, prov: { finer_than_cells: false } }, async ({ fw }) => {
      await until(() => /^Real gas cells/.test(cellNote(fw)));
      assert.equal(text(fw, 'cell-note-warn'), '');
    });
  });

  it('the sightline is drawn on the real cells as on the preview, and not on a tilted view', async () => {
    await mount({ cached: true }, async ({ fw }) => {
      await until(() => /^Real gas cells/.test(cellNote(fw)));
      const p = fw as unknown as {
        activeVolumeCube: unknown;
        currentMap: { halfExtentKpc: number };
        lastRenderBody: { inclination_deg?: number } | null;
        resolveHostedRayEntry: () => unknown;
        drawSightlineOverlay: (ctx: unknown, r: { x: number; y: number; w: number; h: number }) => void;
      };
      assert.equal(p.activeVolumeCube, null, 'the cube is gone once real cells are shown');
      p.resolveHostedRayEntry = () => ({ id: 'r', b_kpc: 30, p0: [30, -150, 0], p1: [30, 150, 0] });
      const lines = (): number[][] => {
        const out: number[][] = [];
        const ctx = new Proxy({}, {
          get: (_t, k) => (k === 'lineTo' ? (x: number, y: number) => out.push([Math.round(x), Math.round(y)]) : k === 'measureText' ? () => ({ width: 10 }) : k === 'font' ? '' : () => {}),
          set: () => true,
        });
        p.drawSightlineOverlay(ctx, { x: 0, y: 0, w: 400, h: 400 });
        return out;
      };
      const at30kpc = 200 + (30 / p.currentMap.halfExtentKpc) * 200;
      assert.ok(lines().some(([x]) => x === at30kpc), JSON.stringify(lines()));
      p.lastRenderBody!.inclination_deg = 40;
      assert.equal(lines().length, 0);
    });
  });

  it('says so when the server cut wide cells', async () => {
    await mount({ cached: true, prov: { finer_than_cells: false, support_capped_cells: 12 } }, async ({ fw }) => {
      await until(() => /^Real gas cells/.test(cellNote(fw)));
      assert.equal(text(fw, 'cell-note-warn'), 'Some wide cells were cut at 24 pixels in this map.');
    });
  });

  it('cache hit and under the job threshold: one sync render, no job, no download line', async () => {
    await mount({ cached: true }, async ({ fw, mock }) => {
      await until(() => /^Real gas cells/.test(cellNote(fw)));
      assert.equal(mock.calls.filter((c) => c.url === '/api/maps/jobs').length, 0);
      const r = mock.calls.filter((c) => c.url === '/api/maps/render' && c.method === 'POST');
      assert.equal(r.length, 1);
      assert.equal(r[0].body?.source, 'hosted_cells');
    });
  });

  it('a download over 100 MB waits for Start and asks nothing twice', async () => {
    await mount({ bytes: 240e6 }, async ({ fw, mock, doc }) => {
      await until(() => text(fw, 'status-note') === 'Download 240 MB of real cells, once');
      assert.equal(renders(mock).length, 0);
      const win = doc.defaultView!;
      const statusBox = q<HTMLElement>(fw, 'status-box');
      const actions = q<HTMLElement>(fw, 'status-actions');
      const act = q<HTMLButtonElement>(fw, 'hosted-act');
      const cancel = q<HTMLButtonElement>(fw, 'cancel-btn');
      const bar = q<HTMLElement>(fw, 'job-bar');
      assert.equal(act.textContent, 'Start');
      assert.equal(act.hidden, false);
      assert.equal(act.getAttribute('aria-hidden'), 'false');
      assert.notEqual(win.getComputedStyle(act).display, 'none');
      assert.equal(statusBox.hidden, false);
      assert.equal(statusBox.classList.contains('is-on'), true);
      assert.equal(win.getComputedStyle(statusBox).display, 'flex');
      assert.equal(win.getComputedStyle(statusBox).position, 'sticky');
      assert.equal(actions.hidden, false);
      assert.equal(win.getComputedStyle(actions).display, 'grid');
      assert.equal(cancel.hidden, true);
      assert.equal(bar.hidden, true);
      act.click();
      await until(() => /^Real gas cells/.test(cellNote(fw)), 8000);
      assert.equal(mock.calls.filter((c) => c.url === '/api/maps/jobs' && c.method === 'POST').length, 1);
      assert.equal(statusBox.classList.contains('is-on'), false);
      assert.equal(statusBox.hidden, false);
      assert.notEqual(statusBox.getAttribute('aria-hidden'), 'true');
      assert.equal(win.getComputedStyle(statusBox).position, 'absolute');
      assert.equal(win.getComputedStyle(statusBox).width, '1px');
      assert.equal(win.getComputedStyle(statusBox).height, '1px');
      assert.equal(q(fw, 'status-note').closest('[hidden], [aria-hidden="true"]'), null);
      for (const el of [actions, act, cancel, bar]) {
        assert.equal(el.hidden, true);
        assert.equal(el.getAttribute('aria-hidden'), 'true');
        assert.equal(win.getComputedStyle(el).display, 'none');
      }
    });
  });

  it('Cancel in the middle of the download stops the job and keeps the preview', async () => {
    await mount({ bytes: 54e6, pollsPerStage: 50 }, async ({ fw, mock }) => {
      await until(() => /Downloading/.test(text(fw, 'status-note')));
      assert.equal(q<HTMLButtonElement>(fw, 'cancel-btn').getAttribute('aria-hidden'), 'false');
      q<HTMLButtonElement>(fw, 'cancel-btn').click();
      await until(() => mock.calls.some((c) => c.method === 'DELETE'));
      assert.equal(text(fw, 'status-note'), 'Stopped');
      assert.match(cellNote(fw), /^Preview from 8 cube/);
      // the stopped download can be taken up again without touching another control
      const act = q<HTMLButtonElement>(fw, 'hosted-act');
      assert.equal(act.textContent, 'Retry');
      assert.equal(act.getAttribute('aria-hidden'), 'false');
      const before = mock.calls.filter((c) => c.url === '/api/maps/jobs' && c.method === 'POST').length;
      act.click();
      await until(() => mock.calls.filter((c) => c.url === '/api/maps/jobs' && c.method === 'POST').length > before, 4000);
    });
  });

  it('a failed job says why in words, offers Retry, and Retry runs it again', async () => {
    await mount({ bytes: 54e6, jobFail: [502, 'bundle_download_failed', { object_id: MOCK_OBJECT_ID, http_status: 503, retry_after_s: 5 }] }, async ({ fw, mock }) => {
      await until(() => text(fw, 'status-note') === 'The download of real cells failed, try again', 8000);
      assert.equal(q(fw, 'status-note').getAttribute('role'), 'alert');
      assert.equal(q(fw, 'status-note').getAttribute('aria-live'), 'assertive');
      assert.match(cellNote(fw), /^Preview from 8 cube/);
      const act = q<HTMLButtonElement>(fw, 'hosted-act');
      assert.equal(act.textContent, 'Retry');
      const before = mock.calls.filter((c) => c.url === '/api/maps/jobs' && c.method === 'POST').length;
      act.click();
      await until(() => mock.calls.filter((c) => c.url === '/api/maps/jobs' && c.method === 'POST').length > before, 4000);
    });
  });

  it('a bundle too large for memory keeps the cube and says so', async () => {
    await mount({ route: 'bricked', bytes: 9e9 }, async ({ fw, mock }) => {
      await until(() => text(fw, 'status-note') === 'This object is too large for in-memory cells, the 256 cube stays');
      assert.equal(renders(mock).length, 0);
      assert.match(cellNote(fw), /^Preview from 8 cube/);
      assert.equal(q<HTMLButtonElement>(fw, 'hosted-act').getAttribute('aria-hidden'), 'true');
    });
  });

  it('no bundle hosted: plain words and the cube stays', async () => {
    await mount({ noBundle: true }, async ({ fw }) => {
      await until(() => text(fw, 'status-note') === 'No real cells hosted for this object');
      assert.match(cellNote(fw), /^Preview from 8 cube/);
    });
  });

  it('a view beyond the hosted region is refused in words', async () => {
    await mount({ cached: true, renderFail: [422, 'out_of_region', { region: 'cutout_400kpc' }] }, async ({ fw }) => {
      await until(() => text(fw, 'status-note') === 'This view is beyond the hosted cells');
    });
  });

  it('exact deposition over the budget offers Fast in one click', async () => {
    await mount({ cached: true, renderFail: [413, 'exact_budget_exceeded', { suggestion: 'fast' }] }, async ({ fw, mock }) => {
      await until(() => /^Preview from/.test(cellNote(fw)));
      const sel = q<HTMLSelectElement>(fw, 'kernel-select');
      sel.value = 'exact_cubic';
      sel.dispatchEvent(new Event('change'));
      await until(() => renders(mock).some((c) => c.body?.deposition === 'exact_cubic'));
      await until(() => /too heavy/.test(text(fw, 'status-note')) && !q<HTMLButtonElement>(fw, 'hosted-act').disabled);
      const act = q<HTMLButtonElement>(fw, 'hosted-act');
      assert.equal(act.textContent, 'Use Fast');
      act.click();
      await tick(100);
      assert.equal(q<HTMLSelectElement>(fw, 'kernel-select').value, 'fast');
      assert.equal(renders(mock).pop()?.body?.deposition, undefined);
    });
  });

  it('pixel presets and the box reach the advertised cap, 4096 included', async () => {
    await mount({ cached: true }, async ({ fw, mock }) => {
      await until(() => /^Real gas cells/.test(cellNote(fw)));
      const b = fw.el.querySelector<HTMLButtonElement>('[data-pix="4096"]')!;
      assert.equal(b.disabled, false);
      assert.equal(fw.el.querySelector<HTMLButtonElement>('[data-pix="2048"]')!.disabled, false);
      b.click();
      await until(() => renders(mock).some((c) => c.body?.n_pix === 4096));
      assert.equal(q<HTMLInputElement>(fw, 'pix-input').max, '4096');
    });
  });

  it('a real-cell map at the hosted cap shows no too-large error from the snapshot estimate', async () => {
    await mount({ cached: true, estimateCap: 2048 }, async ({ fw, mock }) => {
      await until(() => /^Real gas cells/.test(cellNote(fw)));
      fw.el.querySelector<HTMLButtonElement>('[data-pix="4096"]')!.click();
      await until(() => renders(mock).some((c) => c.body?.n_pix === 4096));
      await until(() => /^Real gas cells/.test(cellNote(fw)));
      await new Promise((r) => setTimeout(r, 400));
      assert.doesNotMatch(fw.el.textContent ?? '', /Map too large/);
    });
  });

  it('an option change keeps the cell map and never brings the preview back', async () => {
    await mount({ cached: true }, async ({ fw, mock }) => {
      await until(() => /^Real gas cells/.test(cellNote(fw)));
      const sel = q<HTMLSelectElement>(fw, 'method-select');
      sel.value = 'slice';
      sel.dispatchEvent(new Event('change'));
      await until(() => renders(mock).some((c) => c.body?.method === 'slice'));
      assert.doesNotMatch(cellNote(fw), /^Preview/);
      assert.ok(renders(mock).every((c) => c.body?.source === 'hosted_cells'));
    });
  });

  it('export carries source and object id so the file comes from the real cells', async () => {
    await mount({ cached: true }, async ({ fw, mock }) => {
      await until(() => /^Real gas cells/.test(cellNote(fw)));
      q<HTMLButtonElement>(fw, 'export-save').click();
      await until(() => mock.calls.some((c) => c.url === '/api/maps/export'));
      const e = mock.calls.find((c) => c.url === '/api/maps/export')!;
      assert.equal(e.body?.source, 'hosted_cells');
      assert.equal(e.body?.object_id, MOCK_OBJECT_ID);
    });
  });

  it('an older server without the capability keeps today behaviour and says what real cells need', async () => {
    await mount({ capability: false }, async ({ fw, mock }) => {
      await until(() => /Hosted object, fixed 256 cube/.test(text(fw, 'status-note')) || /Real-cell maps need/.test(text(fw, 'pix-note')));
      assert.equal(q<HTMLSelectElement>(fw, 'method-select').disabled, true);
      assert.equal(text(fw, 'pix-note'), 'Real-cell maps need the HaloSight server or desktop app.');
      assert.equal(q<HTMLElement>(fw, 'cell-note').hidden, true);
      assert.equal(mock.calls.filter((c) => /hosted|jobs/.test(c.url)).length, 0);
    });
  });

  it('a server that answers without cell provenance is never shown as real cells', async () => {
    await mount({ cached: true, prov: { source: 'server_snapshot' } }, async ({ fw }) => {
      await until(() => /did not send real cells/.test(text(fw, 'status-note')));
      assert.match(cellNote(fw), /^Preview from 8 cube/);
    });
  });

  it('the new text and controls use data-tooltip only and no dot or pipe separators', async () => {
    await mount({ cached: true }, async ({ fw }) => {
      await until(() => /^Real gas cells/.test(cellNote(fw)));
      assert.equal(fw.el.querySelectorAll('[title]').length, 0);
      for (const slot of ['status-note', 'cell-note', 'hosted-act', 'pix-note']) {
        assert.doesNotMatch(q(fw, slot).textContent ?? '', /[\u00b7\u2022|]/);
      }
      assert.ok(q(fw, 'hosted-act').getAttribute('data-tooltip'));
    });
  });

  it('switching away and back to 2D Maps preserves hosted mapError and hostedAsk without re-fetching', async () => {
    await mount({ noBundle: true }, async ({ fw, mock }) => {
      await until(() => text(fw, 'status-note') === 'No real cells hosted for this object');
      const callsBefore = mock.calls.length;
      fw.setActive(false);
      fw.setActive(true);
      await tick(60);
      assert.equal(text(fw, 'status-note'), 'No real cells hosted for this object');
      assert.equal(mock.calls.length, callsBefore, 'tab switch must not wipe mapError or re-fetch');
    });

    await mount({ bytes: 240e6 }, async ({ fw, mock }) => {
      await until(() => text(fw, 'status-note') === 'Download 240 MB of real cells, once');
      const act = q<HTMLButtonElement>(fw, 'hosted-act');
      assert.equal(act.textContent, 'Start');
      const callsBefore = mock.calls.length;
      fw.setActive(false);
      fw.setActive(true);
      await tick(60);
      assert.equal(text(fw, 'status-note'), 'Download 240 MB of real cells, once');
      assert.equal(act.textContent, 'Start');
      assert.equal(mock.calls.length, callsBefore, 'tab switch must not wipe hostedAsk or re-fetch');
    });
  });

  it('Load real-cell map from showNoMap keeps honest empty state on MapHttpError and guards post-await limits resolve', async () => {
    await withDom(async ({ document }) => {
      localStorage.clear();
      localStorage.setItem('cgs.maps2d.v1', JSON.stringify({ particle: 'star', serverDemo: false }));
      const mock = createMockCells({ noBundle: true });
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const u = String(input);
        if (u.includes('manifest_v2.json')) return new Response('{}', { status: 404 });
        if (u.includes('/api/maps/limits')) {
          const base = await (await mock.handle(input, init))!.json() as Record<string, unknown>;
          return new Response(
            JSON.stringify({
              ...base,
              particle_types: [
                { id: 'gas', label: 'Gas', available: true, count: 100, fields: [] },
                { id: 'star', label: 'Stars', available: true, count: 100, fields: ['mass'] },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (u.endsWith('/api/maps/render') && init?.method === 'POST') {
          const body = typeof init.body === 'string' ? JSON.parse(init.body) as Record<string, unknown> : {};
          if (body.source !== 'hosted_cells') {
            return new Response(
              JSON.stringify({ width: 2, height: 2, values: [1, 2, 3, 4], unit: 'M_sun/kpc^2', half_extent_kpc: 200, projection: 'ortho', snapshot_name: 'demo-cgm' }),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            );
          }
        }
        return (await mock.handle(input, init)) ?? new Response('{}', { status: 404 });
      }) as typeof fetch;

      const prev = store.get().activeObject;
      store.selectObject(hostedObj(prev));
      const fw = new FitsWorkspace();
      document.body.append(fw.el);
      fw.setActive(true);
      try {
        const emptyState = q<HTMLElement>(fw, 'fits-empty-state');
        const hostedBtn = fw.el.querySelector<HTMLButtonElement>('[data-action="empty-hosted-cells"]')!;
        await until(() => !emptyState.hidden && !hostedBtn.hidden);

        hostedBtn.click();
        await until(() => text(fw, 'status-note') === 'No real cells hosted for this object');
        assert.equal(emptyState.hidden, false, 'MapHttpError from empty state must not leave a procedural stand-in map');

        const callsBefore = mock.calls.length;
        fw.setActive(false);
        fw.setActive(true);
        await tick(60);
        assert.equal(emptyState.hidden, false);
        assert.equal(text(fw, 'status-note'), 'No real cells hosted for this object');
        assert.equal(mock.calls.length, callsBefore, 'tab switch while empty-state error is shown must not re-fetch');
      } finally {
        fw.destroy();
        store.selectObject(prev);
      }
    });

    await withDom(async ({ document }) => {
      localStorage.clear();
      let resolveLimits!: (r: Response) => void;
      const limitsPromise = new Promise<Response>((res) => { resolveLimits = res; });
      const fetchedUrls: string[] = [];
      globalThis.fetch = ((input: RequestInfo | URL) => {
        const u = String(input);
        fetchedUrls.push(u);
        if (u.includes('/api/maps/limits')) return limitsPromise;
        return Promise.resolve(new Response('{}', { status: 404 }));
      }) as typeof fetch;

      const prev = store.get().activeObject;
      const target = hostedObj(prev);
      store.selectObject(target);
      const fw = new FitsWorkspace();
      document.body.append(fw.el);
      try {
        fw.setActive(true);
        (fw as unknown as { showNoMap: (o: CosmicObject, l: string) => void }).showNoMap(target, 'Gas Surface Density');
        fw.el.querySelector<HTMLButtonElement>('[data-action="empty-hosted-cells"]')!.click();
        fw.setActive(false);
        resolveLimits(new Response(JSON.stringify({ max_pix: 2048, min_pix: 64, capabilities: { hosted_cells: true }, hosted_cells: { max_pix: 4096 } }), { status: 200 }));
        await tick(60);
        assert.equal(
          fetchedUrls.some((u) => u.includes('/api/maps/hosted/preflight') || u.includes('/api/maps/render')),
          false,
          'post-await requestMapLimits callback must abort when workspace became inactive',
        );
      } finally {
        fw.destroy();
        store.selectObject(prev);
      }
    });
  });

  it('surfaces the gas-only limit via the PR #2991 status reveal on 422 particle_type_unavailable for star and DM requests', async () => {
    const assertErrorReveal = (win: Window, fw: FitsWorkspace) => {
      const statusBox = q<HTMLElement>(fw, 'status-box');
      const statusNote = q<HTMLElement>(fw, 'status-note');
      const actions = q<HTMLElement>(fw, 'status-actions');
      const cancelBtn = q<HTMLButtonElement>(fw, 'cancel-btn');
      const hostedAct = q<HTMLButtonElement>(fw, 'hosted-act');
      const jobBar = q<HTMLElement>(fw, 'job-bar');

      assert.equal(statusBox.classList.contains('is-on'), true);
      assert.equal(statusBox.hidden, false);
      assert.equal(win.getComputedStyle(statusBox).display, 'flex');
      assert.equal(win.getComputedStyle(statusBox).position, 'sticky');
      assert.equal(statusNote.getAttribute('role'), 'alert');
      assert.equal(statusNote.getAttribute('aria-live'), 'assertive');
      assert.equal(statusNote.classList.contains('is-error'), true);
      assert.doesNotMatch(statusNote.textContent ?? '', /[\u00b7\u2022|]/);
      for (const el of [actions, cancelBtn, hostedAct, jobBar]) {
        assert.equal(el.hidden, true);
        assert.equal(el.getAttribute('aria-hidden'), 'true');
        assert.equal(win.getComputedStyle(el).display, 'none');
      }
      assert.match(cellNote(fw), /^Preview from 8 cube/);
    };

    await mount({ cached: true, renderFail: [422, 'particle_type_unavailable', { requested: 'star', available: ['gas'] }] }, async ({ fw, doc }) => {
      await until(() => text(fw, 'status-note') === HOSTED_GAS_ONLY_LIMIT);
      const win = doc.defaultView!;
      assertErrorReveal(win, fw);

      const statusNote = q<HTMLElement>(fw, 'status-note');
      const darkColor = win.getComputedStyle(statusNote).color;
      assert.equal(darkColor, '#e8a33d');
      const prevTheme = doc.documentElement.getAttribute('data-theme');
      doc.documentElement.setAttribute('data-theme', 'light');
      // HappyDOM caches style matching across ancestor attribute changes until re-attached.
      const lightProbe = statusNote.cloneNode(true) as HTMLElement;
      statusNote.replaceWith(lightProbe);
      try {
        const lightColor = win.getComputedStyle(lightProbe).color;
        assert.notEqual(lightColor, darkColor);
        assert.equal(lightColor, '#8a5300');
      } finally {
        lightProbe.replaceWith(statusNote);
        if (prevTheme === null) doc.documentElement.removeAttribute('data-theme');
        else doc.documentElement.setAttribute('data-theme', prevTheme);
      }

      const partSel = q<HTMLSelectElement>(fw, 'particle-select');
      assert.equal(partSel.querySelector<HTMLOptionElement>('option[value="star"]')!.disabled, true);
      assert.equal(partSel.querySelector<HTMLOptionElement>('option[value="dm"]')!.disabled, true);
      const tip = partSel.getAttribute('data-tooltip') ?? '';
      assert.match(tip, /Stars: Hosted packs include gas cells only; requires a local simulation file with PartType4/);
      assert.doesNotMatch(tip, /Dark matter:.*local simulation file/i);
      assert.equal(partSel.hasAttribute('title'), false);
    });

    await mount({ bytes: 54e6, jobFail: [422, 'particle_type_unavailable', { requested: 'dm', available: ['gas'] }] }, async ({ fw, doc }) => {
      await until(() => text(fw, 'status-note') === HOSTED_GAS_ONLY_LIMIT, 8000);
      assertErrorReveal(doc.defaultView!, fw);
    });
  });

  it('preserves the server dark-matter disabled reason while distinguishing stellar PartType4 limit on hosted cells', async () => {
    const dmReason = 'dark matter particles (PartType1) are not loaded; only gas, stars and black holes are kept';
    const pack = await vizPack();
    await withDom(async ({ document }) => {
      localStorage.clear();
      localStorage.setItem('cgs.maps2d.v1', JSON.stringify({ particle: 'dm', serverDemo: false }));
      const mock = createMockCells({ cached: true });
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const u = String(input);
        if (u.includes('manifest_v2.json')) return new Response(JSON.stringify(pack.manifest));
        if (u.includes('gas/L0/nH.gz')) return new Response(pack.gz);
        if (u.includes('/api/maps/limits')) {
          const base = await (await mock.handle(input, init))!.json() as Record<string, unknown>;
          return new Response(
            JSON.stringify({
              ...base,
              particle_types: [
                { id: 'gas', label: 'Gas', available: true, count: 100, fields: [] },
                { id: 'star', label: 'Stars', available: false, count: 0, fields: [], reason: 'this snapshot has no star particles (PartType4)' },
                { id: 'dm', label: 'Dark matter', available: false, count: 0, reason: dmReason },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return (await mock.handle(input, init)) ?? new Response('{}', { status: 404 });
      }) as typeof fetch;

      const prev = store.get().activeObject;
      store.selectObject(hostedObj(prev));
      const fw = new FitsWorkspace();
      document.body.append(fw.el);
      fw.setActive(true);
      try {
        await until(() => text(fw, 'particle-note').includes(dmReason));
        const partSel = q<HTMLSelectElement>(fw, 'particle-select');
        const tip = partSel.getAttribute('data-tooltip') ?? '';
        assert.match(tip, /Stars: Hosted packs include gas cells only; requires a local simulation file with PartType4/);
        assert.equal(tip.includes(`Dark matter: ${dmReason}`), true);
        assert.equal(text(fw, 'particle-note'), `Dark matter unavailable: ${dmReason}. Showing gas`);
      } finally {
        fw.destroy();
        store.selectObject(prev);
      }
    });
  });

  it('reveals gas-only limit when a stellar request hits particle_type_unavailable and re-collapses when switching back to gas', async () => {
    const pack = await vizPack();
    await withDom(async ({ document }) => {
      localStorage.clear();
      localStorage.setItem('cgs.maps2d.v1', JSON.stringify({ particle: 'star', serverDemo: false }));
      const mock = createMockCells({ cached: true });
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const u = String(input);
        if (u.includes('manifest_v2.json')) return new Response(JSON.stringify(pack.manifest));
        if (u.includes('gas/L0/nH.gz')) return new Response(pack.gz);
        if (u.includes('/api/maps/limits')) {
          const base = await (await mock.handle(input, init))!.json() as Record<string, unknown>;
          return new Response(
            JSON.stringify({
              ...base,
              particle_types: [
                { id: 'gas', label: 'Gas', available: true, count: 100, fields: [] },
                { id: 'star', label: 'Stars', available: true, count: 100, fields: ['mass'] },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (u.endsWith('/api/maps/render') && init?.method === 'POST') {
          const body = typeof init.body === 'string' ? JSON.parse(init.body) as Record<string, unknown> : {};
          if (body.particle === 'star') {
            return new Response(
              JSON.stringify({
                error: 'The hosted cells hold gas only, not star',
                code: 'particle_type_unavailable',
                detail: { requested: 'star', available: ['gas'] },
              }),
              { status: 422, headers: { 'Content-Type': 'application/json' } },
            );
          }
        }
        return (await mock.handle(input, init)) ?? new Response('{}', { status: 404 });
      }) as typeof fetch;

      const prev = store.get().activeObject;
      store.selectObject(hostedObj(prev));
      const fw = new FitsWorkspace();
      document.body.append(fw.el);
      fw.setActive(true);
      try {
        await until(() => text(fw, 'status-note') === HOSTED_GAS_ONLY_LIMIT);
        const statusBox = q<HTMLElement>(fw, 'status-box');
        assert.equal(statusBox.classList.contains('is-on'), true);

        const partSel = q<HTMLSelectElement>(fw, 'particle-select');
        partSel.value = 'gas';
        partSel.dispatchEvent(new Event('change'));
        await until(() => cellNote(fw).startsWith('Real gas cells'), 8000);
        assert.equal(text(fw, 'status-note'), '');
        assert.equal(statusBox.classList.contains('is-on'), false);
      } finally {
        fw.destroy();
        store.selectObject(prev);
      }
    });
  });
});
