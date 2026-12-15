import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { FitsWorkspace, describeHostedCells } from '../components/FitsWorkspace';
import { clearHostedVizManifestCache } from '../lib/hostedVizCube';
import { store } from '../state/store';
import { withDom } from '../test/domHarness';

const tick = (ms = 40) => new Promise((r) => setTimeout(r, ms));
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  clearHostedVizManifestCache();
});

const PARTICLES = [
  { id: 'gas', label: 'Gas', available: true, count: 100, reason: null },
  { id: 'star', label: 'Stars', available: true, count: 400, fields: ['mass', 'age'], reason: null },
  { id: 'dm', label: 'Dark matter', available: true, count: 10, reason: null },
];
const LIMITS = {
  min_pix: 16,
  max_pix: 2048,
  methods: ['column', 'weighted', 'slice', 'maxip', 'minip', 'histo', 'voronoi_slice'],
  depositions: ['fast', 'exact_cubic', 'exact_wendland'],
  projections: ['ortho', 'equirectangular', 'mollweide', 'azimuthal'],
  fov_units: ['rvir', 'kpc'],
  export_formats: ['png', 'fits', 'npy'],
  ranges: { inclination_deg: [-360, 360] },
  particle_types: PARTICLES,
  capabilities: {
    rectangular_pixels: true, hsml_fac: true, smooth_fwhm: true, weight_field: true, inclination_azimuth: true,
    center_shift: true, fov_units: true, depth: true, voronoi_slice: true, sky_projections: true, export: true,
    hosted_cells: true, async_jobs: true,
  },
};
const PROV = {
  source: 'hosted_cells', cells_in_view: 1346143, cells_total: 2028706,
  cell_size_median_kpc: 0.29, cell_size_min_kpc: 0.05, pixel_kpc: 0.1, finer_than_cells: true,
};

interface Call { url: string; body: Record<string, unknown> | null }
type Handler = (url: string, body: Record<string, unknown> | null) => Response | Promise<Response> | undefined;
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json' } });

const gzip = async (b: Uint8Array<ArrayBuffer>) =>
  new Uint8Array(await new Response(new Blob([b]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer());
const sha256 = async (b: Uint8Array<ArrayBuffer>) =>
  Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', b)), (x) => x.toString(16).padStart(2, '0')).join('');

/** A one-level 4 cube pack, enough for the workspace to show a cube preview. */
async function tinyPack(): Promise<(url: string) => Response | undefined> {
  const n = 4;
  const raw = new Uint8Array(n ** 3).fill(120);
  const gz = await gzip(raw);
  const manifest = {
    schema: 'tng50-viz/2',
    frame: { rows: [[1, 0, 0], [0, 1, 0], [0, 0, 1]] },
    levels: { L0: { half_kpc: 400, n, voxel_kpc: 200 } },
    gas: { levels: ['L0'], fields: { nH: { cubes: { L0: { vmin: -4, vmax: -1.46, raw_bytes: n ** 3, raw_sha256: await sha256(raw), gz: { path: 'gas/L0/nH.gz' } } } } } },
  };
  return (url) => {
    if (url.includes('manifest_v2.json')) return new Response(JSON.stringify(manifest));
    if (url.includes('gas/L0/nH.gz')) return new Response(gz);
    return undefined;
  };
}

function stub(handler?: Handler, pack?: (u: string) => Response | undefined): Call[] {
  const calls: Call[] = [];
  globalThis.fetch = (async (input: unknown, init?: { body?: string }) => {
    const url = String(input);
    const body = init?.body ? (JSON.parse(init.body) as Record<string, unknown>) : null;
    calls.push({ url, body });
    const custom = handler?.(url, body);
    if (custom) return custom;
    const hosted = pack?.(url);
    if (hosted) return hosted;
    if (url.endsWith('/api/maps/limits')) return json(LIMITS);
    if (url.endsWith('/api/maps/render')) {
      const w = Number(body?.n_pix_x ?? body?.n_pix);
      return json({
        width: w, height: w, values: Array.from({ length: w * w }, (_, i) => (i % 9) / 9), snapshot_name: 'tng50_sub488530',
        half_extent_kpc: 200, unit: 'log10(cm^-2)', provenance: PROV,
      });
    }
    return json({}, 404);
  }) as typeof fetch;
  return calls;
}
const renders = (c: Call[]) => c.filter((x) => x.url.endsWith('/api/maps/render'));

async function mount(fn: (fw: FitsWorkspace, calls: Call[]) => Promise<void>, opts: { handler?: Handler; pack?: boolean } = {}) {
  const pack = opts.pack ? await tinyPack() : undefined;
  await withDom(async ({ document }) => {
    const calls = stub(opts.handler, pack);
    const prev = store.get().activeObject;
    store.selectObject({
      ...prev, id: 'cgm-488530', name: 'TNG50 488530', scale: 'CGM',
      vizBaseUrl: 'https://example.test/viz488530/', vizManifestUrl: 'https://example.test/viz488530/manifest_v2.json',
    } as typeof prev);
    const fw = new FitsWorkspace();
    document.body.append(fw.el);
    fw.setActive(true);
    await tick(opts.pack ? 400 : 150);
    try {
      await fn(fw, calls);
    } finally {
      fw.destroy();
      store.selectObject(prev);
    }
  });
}
const q = <T extends HTMLElement>(fw: FitsWorkspace, slot: string) => fw.el.querySelector<T>(`[data-slot="${slot}"]`)!;
const note = (fw: FitsWorkspace) => q<HTMLElement>(fw, 'status-note').textContent ?? '';

describe('2D maps hosted cells: pure line', () => {
  it('says the facts in plain words and warns when pixels are finer than the cells', () => {
    assert.equal(
      describeHostedCells({ cells_in_view: 1200, cell_size_median_kpc: 0.29 }),
      'Real gas cells, 1,200 in view, cell size 0.29 kpc here',
    );
    assert.equal(
      describeHostedCells({ cells_in_view: 5, cell_size_median_kpc: 12.4, finer_than_cells: true }),
      'Real gas cells, 5 in view, cell size 12 kpc here. Pixels finer than the cells are interpolation',
    );
    assert.doesNotMatch(describeHostedCells(PROV), /[|]/);
  });
});

describe('2D maps hosted cells: mounted workspace', () => {
  it('a hosted object without cubes asks the server for its real cells and unlocks every control', async () => {
    await mount(async (fw, calls) => {
      const r = renders(calls).pop()?.body;
      assert.ok(r, 'a render request is made');
      assert.equal(r?.source, 'hosted_cells');
      assert.equal(r?.object_id, 'cgm-488530');
      assert.equal('demo_scale' in (r ?? {}), false, 'never the demo halo');
      for (const slot of ['pix-input', 'kernel-select', 'projection-select', 'method-select', 'width-input', 'hsml-input']) {
        assert.equal(q<HTMLInputElement>(fw, slot).disabled, false, slot);
      }
      assert.doesNotMatch(note(fw), /fixed 256 cube/);
      assert.match(note(fw), /Real gas cells, 1,346,143 in view, cell size 0.29 kpc here/);
      assert.match(note(fw), /interpolation/);
    });
  });

  it('pixel, kernel, projection and width reach the cell request', async () => {
    await mount(async (fw, calls) => {
      const set = async (slot: string, v: string) => {
        const el = q<HTMLInputElement | HTMLSelectElement>(fw, slot);
        el.value = v;
        el.dispatchEvent(new Event('change'));
        await tick(80);
      };
      await set('pix-input', '384');
      await set('kernel-select', 'exact_cubic');
      await set('projection-select', 'mollweide');
      const last = renders(calls).pop()!.body!;
      assert.equal(last.source, 'hosted_cells');
      assert.equal(last.n_pix, 384);
      assert.equal(last.deposition, 'exact_cubic');
      assert.equal(last.projection, 'mollweide');
    });
  });

  it('an exact kernel at 1024 pixels goes to a job, a fast one stays a request', async () => {
    await mount(async (fw, calls) => {
      const set = async (slot: string, v: string) => {
        const el = q<HTMLInputElement | HTMLSelectElement>(fw, slot);
        el.value = v;
        el.dispatchEvent(new Event('change'));
        await tick(80);
      };
      await set('pix-input', '1024');
      const jobsBefore = calls.filter((c) => c.url.endsWith('/api/maps/jobs')).length;
      assert.equal(jobsBefore, 0, 'fast 1024 is a plain request');
      await set('kernel-select', 'exact_cubic');
      const job = calls.filter((c) => c.url.endsWith('/api/maps/jobs')).pop();
      assert.ok(job, 'exact 1024 is a job');
      assert.equal(job?.body?.source, 'hosted_cells');
      assert.equal(job?.body?.deposition, 'exact_cubic');
    });
  });

  it('shows the cube first, then swaps in the cell map and keeps the cube if the cells fail', async () => {
    let release: (r: Response) => void = () => {};
    const gate = new Promise<Response>((r) => { release = r; });
    await mount(
      async (fw, calls) => {
        // the cube preview is up and the cell request is in flight (a loaded machine needs a moment)
        for (let i = 0; i < 50 && renders(calls).length === 0; i++) await tick(100);
        assert.equal(renders(calls).length, 1);
        assert.match(note(fw), /Computing/);
        assert.equal(q<HTMLElement>(fw, 'cancel-btn').getAttribute('aria-hidden'), 'false');
        release(json({ width: 256, height: 256, values: new Array(256 * 256).fill(0.5), snapshot_name: 'x', half_extent_kpc: 200, provenance: PROV }));
        await tick(120);
        assert.match(note(fw), /Real gas cells/);
      },
      { pack: true, handler: (url) => (url.endsWith('/api/maps/render') ? (gate as unknown as Response) : undefined) },
    );
    await mount(
      async (fw) => {
        assert.match(note(fw), /Cube preview only, no cell map: .*No real-cell bundle/);
        assert.equal(q<HTMLElement>(fw, 'status-note').classList.contains('is-error'), false);
      },
      {
        pack: true,
        handler: (url) => (url.endsWith('/api/maps/render') ? json({ error: 'No real-cell bundle is published for cgm-488530. No map was drawn; the 256 cube is not substituted.', source: 'hosted_cells', available: false }, 404) : undefined),
      },
    );
  });

  it('a hosted object with no cubes and no bundle shows the server reason, never another galaxy', async () => {
    await mount(
      async (fw) => {
        assert.match(note(fw), /not substituted|newer server|404/);
        assert.equal(q<HTMLElement>(fw, 'status-note').classList.contains('is-error'), true);
      },
      { handler: (url) => (url.endsWith('/api/maps/render') ? json({ error: 'No real-cell bundle is published for cgm-488530. No map was drawn; the 256 cube is not substituted.', source: 'hosted_cells', available: false }, 404) : undefined) },
    );
  });

  it('an older server without the capability keeps the cube and says so', async () => {
    await mount(
      async (fw, calls) => {
        assert.equal(renders(calls).length, 0);
        assert.match(note(fw), /Cube preview only, this server cannot draw the cells/);
      },
      {
        pack: true,
        handler: (url) => (url.endsWith('/api/maps/limits') ? json({ ...LIMITS, capabilities: { ...LIMITS.capabilities, hosted_cells: false } }) : undefined),
      },
    );
  });

  it('stars and dark matter stay off for hosted objects with the reason', async () => {
    await mount(async (fw) => {
      const sel = q<HTMLSelectElement>(fw, 'particle-select');
      const off = Array.from(sel.querySelectorAll('option')).filter((o) => o.disabled).map((o) => o.value);
      assert.deepEqual(off.sort(), ['dm', 'star']);
      assert.match(sel.getAttribute('data-tooltip') ?? '', /Hosted cell bundles are gas only/);
    });
  });
});
