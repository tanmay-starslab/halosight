import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { StudioStore } from '../state/store';
// @ts-expect-error -- plain JS portal modules
import * as cgm from '../../../portals/cgm/js/vizdata.js';
// @ts-expect-error -- plain JS portal modules
import * as ism from '../../../portals/ism/js/vizdata.js';

/* A real hosted manifest of the #1496 cube uploads: next to the 15 fields + vx/vy/vz it lists rho, OVIII, Pth, K, sigvx, sigvy, sigvz. */
const FIXTURE = resolve(process.cwd(), 'src/__tests__/fixtures/hosted_manifest_v2_1496.json');
const fresh = () => JSON.parse(readFileSync(FIXTURE, 'utf8'));
const EXTRA = ['rho', 'OVIII', 'Pth', 'K', 'sigvx', 'sigvy', 'sigvz'];
/* the icm/igm/learn copies import a wasm glue file that only exists after the portal sync: load them without it */
async function loadWithoutWasm(rel: string): Promise<any> {
  const src = readFileSync(resolve(process.cwd(), '..', rel), 'utf8')
    .replace(/^import \{[^}]*\} from "\.\/fast_viz_wasm[^"]*";$/m, '')
    .replace(/^export \{initFastVizWasm[^}]*\};$/m, '');
  assert.ok(!/fast_viz_wasm/.test(src), `${rel}: wasm import stripped`);
  return import(`data:text/javascript;base64,${Buffer.from(src).toString('base64')}`);
}
const VIEWERS: Record<string, any> = {
  cgm,
  ism,
  icm: await loadWithoutWasm('portals/icm/js/vizdata.js'),
  igm: await loadWithoutWasm('portals/igm/js/vizdata.js'),
  learn: await loadWithoutWasm('portals/learn/shared/js/vizdata.js'),
};

describe('hosted manifests with gas fields the viewer cannot draw (v0.9.1 "3D data not available")', () => {
  for (const [name, mod] of Object.entries(VIEWERS)) {
    it(`${name}: validateManifestV2 passes, skips the extra fields, keeps the known ones`, () => {
      const m = fresh();
      for (const k of EXTRA) assert.ok(k in m.gas.fields, `fixture lists ${k}`);
      mod.validateManifestV2(m);
      for (const k of EXTRA) assert.ok(!(k in m.gas.fields), `${k} skipped`);
      for (const k of ['nH', 'T', 'Z', 'OVI']) assert.ok(k in m.gas.fields, `${k} kept`);
      assert.equal(mod.cubeRef(m, 'gas', 'nH', 'L1').vmin, m.gas.fields.nH.vmin);
    });

    it(`${name}: a malformed KNOWN field still fails`, () => {
      const m = fresh();
      m.gas.fields.nH.vmax = m.gas.fields.nH.vmin;   // vmax <= vmin
      assert.throws(() => mod.validateManifestV2(m), /gas\.fields\.nH/);
      const m2 = fresh();
      delete m2.gas.fields.OVI.cubes.L0;
      assert.throws(() => mod.validateManifestV2(m2), /gas\.fields\.OVI/);
    });
  }

  it('cgm: loadManifestV2 returns the normalised manifest', async () => {
    const txt = readFileSync(FIXTURE, 'utf8');
    const m = await cgm.loadManifestV2('http://x/manifest_v2.json', { fetchText: async () => txt });
    assert.deepEqual(Object.keys(m.gas.fields).filter((k) => EXTRA.includes(k)), []);
    assert.ok(m.gas.fields.nH && m.gas.fields.vx);
  });
});

describe('the 3D view opens on nH (v0.8.2), not on the store default O VI', () => {
  it('a fresh StudioStore has activeField nH', () => {
    assert.equal(new StudioStore().get().activeField, 'nH');
  });
});

// A legacy-format manifest (WebP parts, five gas and five star levels) kept as a test fixture only: it is the bundled
// manifest of a preset volume that was retired from the app on 2026-12-21. Nothing serves it.
const ISM_RTML_MANIFEST = resolve(process.cwd(), 'src/__tests__/fixtures/ism_legacy_webp_manifest_v2.json');
const ISM_BUNDLED_MANIFEST = resolve(process.cwd(), '../portals/ism/data/viz/manifest_v2.json');
const PORTALS_ROOT = resolve(process.cwd(), '../portals');
const require = createRequire(import.meta.url);

async function loadIsmViewer3d(): Promise<any> {
  const esbuild = require('esbuild');
  const built = await esbuild.build({
    entryPoints: [resolve(PORTALS_ROOT, 'ism/js/viewer3d.js')],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'node',
    external: ['three', 'three/*'],
    plugins: [
      {
        name: 'ism-portal-resolve',
        setup(b: any) {
          b.onResolve({ filter: /^\./ }, (args: { path: string; resolveDir: string }) => {
            if (!args.resolveDir.startsWith(PORTALS_ROOT)) return null;
            const clean = args.path.split('?')[0];
            const direct = resolve(args.resolveDir, clean);
            if (existsSync(direct)) return { path: direct };
            const fromIsm = clean.startsWith('./')
              ? resolve(PORTALS_ROOT, 'ism/js', clean)
              : resolve(PORTALS_ROOT, 'ism', clean.replace(/^\.\.\//, ''));
            if (existsSync(fromIsm)) return { path: fromIsm };
            const fromShared = clean.startsWith('./')
              ? resolve(PORTALS_ROOT, 'shared/js', clean)
              : resolve(PORTALS_ROOT, clean.replace(/^\.\.\//, ''));
            if (existsSync(fromShared)) return { path: fromShared };
            return null;
          });
        },
      },
    ],
  });
  return import(`data:text/javascript;base64,${Buffer.from(built.outputFiles[0].text).toString('base64')}`);
}

const ismViewer = await loadIsmViewer3d();

function hex64(fill: string): string {
  return fill.repeat(64).slice(0, 64);
}

function makeGzCube(stem: string, vmin: number, vmax: number, n: number, seed: string, gzBytes: number, cubeWebp?: null): Record<string, any> {
  const rawSha = hex64(seed);
  const id12 = rawSha.slice(0, 12);
  const cube: Record<string, any> = {
    vmin,
    vmax,
    raw_bytes: n * n * n,
    raw_sha256: rawSha,
    gz: {
      path: `${stem}.${id12}.u8.gz`,
      bytes: gzBytes,
      sha256: hex64(seed === 'a' ? 'b' : 'c'),
    },
  };
  if (cubeWebp === null) cube.webp = null;
  return cube;
}

function makeGzOnlyManifest({
  withBmag,
  levels = ['L0'],
  halfKpc = 2.0,
  cubeWebp,
  includeUnknown,
}: {
  withBmag: boolean;
  levels?: readonly ('L0' | 'L1')[];
  halfKpc?: number;
  cubeWebp?: null;
  includeUnknown?: boolean;
}): Record<string, any> {
  const n = 128;
  const V = 250.0;
  const makeCubes = (
    field: string,
    vmin: number,
    vmax: number,
    l0Seed: string,
    l1Seed: string,
    l0Bytes: number,
    l1Bytes: number,
  ): Record<string, any> => {
    const cubes: Record<string, any> = {};
    for (const L of levels) {
      const seed = L === 'L0' ? l0Seed : l1Seed;
      const bytes = L === 'L0' ? l0Bytes : l1Bytes;
      cubes[L] = makeGzCube(`gas/${L}/${field}`, vmin, vmax, n, seed, bytes, cubeWebp);
    }
    return cubes;
  };

  const fields: Record<string, any> = {
    nH: {
      label: 'n_H',
      units: 'cm^-3',
      kind: 'density',
      vmin: -3.0,
      vmax: 2.0,
      cmap: 'tng_dusk',
      proj: { kind: 'column', units: 'cm^-2', vmin: 19.0, vmax: 22.0 },
      vol_window: [-1.0, 2.0],
      cubes: makeCubes('nH', -3.0, 2.0, '1', '8', 912345, 712345),
    },
    T: {
      label: 'T',
      units: 'K',
      kind: 'mass_weighted',
      vmin: 1.5,
      vmax: 7.0,
      cmap: 'inferno',
      proj: { kind: 'weighted_mean', weight: 'nH', units: 'K', vmin: 2.0, vmax: 6.5 },
      vol_window: [3.0, 6.5],
      cubes: makeCubes('T', 1.5, 7.0, '2', '9', 845120, 645120),
    },
    vx: {
      label: 'vx',
      units: 'km/s',
      kind: 'velocity',
      encoding: 'linear',
      component: 'x',
      vmin: -V,
      vmax: V,
      cmap: 'tng_dusk',
      cubes: makeCubes('vx', -V, V, '3', 'a', 734010, 534010),
    },
    vy: {
      label: 'vy',
      units: 'km/s',
      kind: 'velocity',
      encoding: 'linear',
      component: 'y',
      vmin: -V,
      vmax: V,
      cmap: 'tng_dusk',
      cubes: makeCubes('vy', -V, V, '4', 'b', 734020, 534020),
    },
    vz: {
      label: 'vz',
      units: 'km/s',
      kind: 'velocity',
      encoding: 'linear',
      component: 'z',
      vmin: -V,
      vmax: V,
      cmap: 'tng_dusk',
      cubes: makeCubes('vz', -V, V, '5', 'c', 734030, 534030),
    },
  };

  if (withBmag) {
    fields.Bmag = {
      label: '|B|',
      units: 'uG',
      kind: 'mass_weighted',
      vmin: -1.5,
      vmax: 2.5,
      cmap: 'viridis',
      proj: { kind: 'weighted_mean', weight: 'nH', units: 'uG', vmin: -1.0, vmax: 2.0 },
      vol_window: [-0.5, 2.0],
      cubes: makeCubes('Bmag', -1.5, 2.5, '6', 'd', 654321, 554321),
    };
  }
  if (includeUnknown) {
    fields.rho = {
      label: 'rho',
      units: 'g/cm^3',
      kind: 'density',
      vmin: -27,
      vmax: -20,
      cmap: 'viridis',
      proj: { kind: 'column', vmin: -5, vmax: 0 },
      vol_window: [-26, -21],
      cubes: makeCubes('rho', -27, -20, '7', 'e', 111111, 222222),
    };
  }

  const levelsObj: Record<string, any> = {};
  for (const L of levels) {
    const levelHalf = L === 'L0' ? halfKpc : halfKpc / 4;
    levelsObj[L] = { half_kpc: levelHalf, n, voxel_kpc: (2 * levelHalf) / n, r_mask_kpc: null };
  }

  return {
    schema: 'tng50-viz/2',
    created: '2026-12-20T00:00:00Z',
    generator: { vizpack: 'tngsight.vizpack/1', gas: 'tngsight.volume/2' },
    galaxy: {
      sim: withBmag ? 'WibkingKrumholz2023-GIZMO-MHD' : 'WibkingKrumholz2023-GIZMO-HYDRO',
      subhalo_id: withBmag ? 'wibking_mhd570_solar_circle' : 'wibking_hydro1000_solar_circle',
      TNG_H: 1.0,
      R200c_kpc: halfKpc,
      center_kpc: [0, 0, 0],
      Lhat: [0, 0, 1],
      xhat: [1, 0, 0],
      yhat: [0, 1, 0],
    },
    frame: {
      name: 'box',
      rows: [
        [1, 0, 0],
        [0, 1, 0],
        [0, 0, 1],
      ],
    },
    order: 'x-fastest',
    kernel: { name: 'cubic_spline' },
    encoding: { type: 'log10-u8', empty: 0, q_min: 1, q_max: 255 },
    formats: {
      gz: { gzip: 'level 9', gas_raw: 'n^3 bytes' },
    },
    levels: levelsObj,
    gas: {
      levels: [...levels],
      fields,
      vectors: {
        v: { components: ['vx', 'vy', 'vz'], units: 'km/s', frame: 'box', V },
      },
    },
    stars: {
      levels: [],
      bands: ['i', 'r', 'g'],
      display: { Q: 8.0, mu0: 21.5, mu_zero: 36.57212566588, balance: [1, 1, 1] },
      cubes: {},
    },
  };
}

function makeGzOnlyL0Manifest(opts: {
  withBmag: boolean;
  cubeWebp?: null;
  includeUnknown?: boolean;
}): Record<string, any> {
  return makeGzOnlyManifest({ ...opts, levels: ['L0'] });
}

describe('ISM portal vizdata & viewer3d regression (#2961)', () => {
  it('(a0) the bundled default manifest is the real gzip-only bundle and validates offline', async () => {
    const raw = readFileSync(ISM_BUNDLED_MANIFEST, 'utf8');
    const loaded = await ism.loadManifestV2('http://offline.local/portals/ism/data/viz/manifest_v2.json', {
      fetchText: async () => raw,
    });
    assert.equal(loaded.galaxy.subhalo_id, 'supernova_explosion_64_t29');
    assert.equal(loaded.galaxy.sim, 'TheWell-supernova_explosion_64');
    assert.deepEqual(loaded.gas.levels, ['L0']);
    assert.deepEqual(loaded.stars.levels, []);
    assert.ok(loaded.formats.gz && !loaded.formats.webp);
    for (const k of ['nH', 'T', 'vx', 'vy', 'vz']) assert.ok(k in loaded.gas.fields, `bundled manifest lists ${k}`);
    const nh = ism.cubeRef(loaded, 'gas', 'nH', 'L0');
    assert.equal('webp' in nh, false);
    assert.ok(ismViewer.cubeDownloadBytes(nh) > 0);
  });

  it('(a) legacy WebP synthetic RTML_50pc manifest_v2.json validates cleanly offline with zero regressions', async () => {
    const raw = readFileSync(ISM_RTML_MANIFEST, 'utf8');
    const parsed = JSON.parse(raw);
    ism.validateManifestV2(parsed);

    const loaded = await ism.loadManifestV2('http://offline.local/portals/ism/data/viz/manifest_v2.json', {
      fetchText: async () => raw,
    });
    assert.equal(loaded.galaxy.subhalo_id, 'RTML_50pc');
    assert.ok(loaded.formats.webp && loaded.formats.gz);
    assert.deepEqual(loaded.gas.levels, ['L0', 'L1', 'L2', 'L3', 'L4']);
    assert.deepEqual(loaded.stars.levels, ['S0', 'S1', 'S2', 'S3', 'S4']);
    for (const k of [...ism.VOL_KEYS, ...ism.VEL_COMP_KEYS]) {
      assert.ok(k in loaded.gas.fields, `RTML_50pc retains gas field ${k}`);
    }
    const nhL0 = ism.cubeRef(loaded, 'gas', 'nH', 'L0');
    const nhUrls = ism.cubeUrls(nhL0, 'https://offline.local/');
    assert.equal(nhUrls.webp.length, 4);
    assert.match(nhUrls.gz, /^https:\/\/offline\.local\/gas\/L0\/nH\.[0-9a-f]{12}\.u8\.gz$/);
    const s0 = ism.cubeRef(loaded, 'stars', '', 'S0');
    const s0Urls = ism.cubeUrls(s0, 'https://offline.local/');
    assert.equal(s0Urls.webp.length, 4);
    assert.match(s0Urls.gz, /^https:\/\/offline\.local\/stars\/S0\/gri\.[0-9a-f]{12}\.rgba\.gz$/);
    assert.deepEqual(ism.multiMessengerList(loaded), []);
    assert.deepEqual(ism.velocityInfo(loaded), {
      V: loaded.gas.vectors.v.V,
      units: 'km/s',
      frame: 'disk (xhat, yhat, Lhat), relative to SubhaloVel',
      components: ['vx', 'vy', 'vz'],
    });
  });

  it('(b) gz-only L0 manifest without Bmag validates cleanly and yields empty multiMessengerList()', async () => {
    const m = makeGzOnlyL0Manifest({ withBmag: false });
    const raw = JSON.stringify(m);
    const loaded = await ism.loadManifestV2('http://offline.local/wibking_hydro1000/viz/manifest_v2.json', {
      fetchText: async () => raw,
    });
    assert.equal(loaded.formats.webp, undefined);
    assert.deepEqual(loaded.stars.levels, []);
    assert.deepEqual(Object.keys(loaded.gas.fields).sort(), ['nH', 'T', 'vx', 'vy', 'vz'].sort());
    assert.deepEqual(ism.multiMessengerList(loaded), []);

    const nhCube = ism.cubeRef(loaded, 'gas', 'nH', 'L0');
    assert.deepEqual(ism.cubeUrls(nhCube, 'https://offline.local/'), {
      webp: [],
      gz: `https://offline.local/${nhCube.gz.path}`,
    });
    assert.ok(ism.velocityInfo(loaded));
    const species = ism.speciesList(null, loaded);
    assert.equal(species.find((s: any) => s.key === 'nH')?.available, true);
    assert.equal(species.find((s: any) => s.key === 'T')?.available, true);
    assert.equal(species.find((s: any) => s.key === 'Z')?.available, false);
  });

  it('(b) gz-only L0 manifest with Bmag (wibking_mhd570_solar_circle) preserves Bmag and multiMessengerList() returns it', async () => {
    for (const cubeWebp of [undefined, null] as const) {
      const m = makeGzOnlyL0Manifest({ withBmag: true, cubeWebp, includeUnknown: true });
      const loaded = await ism.loadManifestV2('http://offline.local/wibking_mhd570/viz/manifest_v2.json', {
        fetchText: async () => JSON.stringify(m),
      });
      assert.ok('Bmag' in loaded.gas.fields, 'Bmag must be preserved');
      assert.ok(!('rho' in loaded.gas.fields), 'unknown field rho must still be dropped');

      const bmagCube = ism.cubeRef(loaded, 'gas', 'Bmag', 'L0');
      assert.deepEqual(ism.cubeUrls(bmagCube, 'https://offline.local/'), {
        webp: [],
        gz: `https://offline.local/${bmagCube.gz.path}`,
      });

      const mm = ism.multiMessengerList(loaded);
      assert.equal(mm.length, 1);
      assert.equal(mm[0].key, 'Bmag');
      assert.equal(mm[0].group, 'mm');
      assert.equal(mm[0].available, true);
    }
  });

  it('(c) viewer3d.js cubeDownloadBytes() guard handles missing/null c.webp without throwing TypeError', () => {
    const rtml = JSON.parse(readFileSync(ISM_RTML_MANIFEST, 'utf8'));
    const webpCube = ism.cubeRef(rtml, 'gas', 'nH', 'L0');
    const expectedWebpSum = webpCube.webp.bytes.reduce((a: number, b: number) => a + b, 0);
    assert.equal(ismViewer.cubeDownloadBytes(webpCube), expectedWebpSum);

    const gzOmitted = makeGzOnlyL0Manifest({ withBmag: true }).gas.fields.Bmag.cubes.L0;
    assert.equal('webp' in gzOmitted, false);
    assert.equal(ismViewer.cubeDownloadBytes(gzOmitted), 654321);

    const gzNullWebp = makeGzOnlyL0Manifest({ withBmag: true, cubeWebp: null }).gas.fields.Bmag.cubes.L0;
    assert.equal(gzNullWebp.webp, null);
    assert.equal(ismViewer.cubeDownloadBytes(gzNullWebp), 654321);

    assert.equal(
      ismViewer.cubeDownloadBytes({ webp: {}, gz: { path: 'gas/L0/Bmag.u8.gz' }, raw_bytes: 128 ** 3 }),
      128 ** 3,
    );
    assert.equal(ismViewer.cubeDownloadBytes({}), 0);
    assert.equal(ismViewer.cubeDownloadBytes(null), 0);
    assert.equal(ismViewer.cubeDownloadBytes(undefined), 0);
  });

  it('(d) 2-level ["L0", "L1"] gz-only manifest without Bmag validates L1 = L0/4 and plans L0+L1', async () => {
    const m = makeGzOnlyManifest({ withBmag: false, levels: ['L0', 'L1'] });
    const loaded = await ism.loadManifestV2('http://offline.local/wibking_hydro1000/viz/manifest_v2.json', {
      fetchText: async () => JSON.stringify(m),
    });
    assert.equal(loaded.formats.webp, undefined);
    assert.deepEqual(loaded.stars.levels, []);
    assert.deepEqual(loaded.gas.levels, ['L0', 'L1']);
    assert.equal(loaded.levels.L1.half_kpc, loaded.levels.L0.half_kpc / 4);
    assert.equal(loaded.levels.L1.r_mask_kpc, null);
    assert.deepEqual(Object.keys(loaded.gas.fields).sort(), ['nH', 'T', 'vx', 'vy', 'vz'].sort());
    assert.deepEqual(ism.multiMessengerList(loaded), []);

    for (const L of ['L0', 'L1'] as const) {
      const nhCube = ism.cubeRef(loaded, 'gas', 'nH', L);
      assert.deepEqual(ism.cubeUrls(nhCube, 'https://offline.local/'), {
        webp: [],
        gz: `https://offline.local/${nhCube.gz.path}`,
      });
      assert.match(nhCube.gz.path, new RegExp(`^gas/${L}/nH\\.[0-9a-f]{12}\\.u8\\.gz$`));
    }
    const nhL1 = ism.cubeRef(loaded, 'gas', 'nH', 'L1');
    assert.equal(ismViewer.cubeDownloadBytes(nhL1), 712345);
    assert.deepEqual(ism.viewPlan({ ratio: { L1: 1.0 }, hVisKpc: loaded.levels.L0.half_kpc, stars: false }).gas, [
      'L0',
      'L1',
    ]);
  });

  it('(d) 2-level ["L0", "L1"] gz-only manifest with Bmag validates L1 = L0/4, drops unknown fields, and returns Bmag', async () => {
    for (const cubeWebp of [undefined, null] as const) {
      const m = makeGzOnlyManifest({
        withBmag: true,
        levels: ['L0', 'L1'],
        cubeWebp,
        includeUnknown: true,
      });
      const loaded = await ism.loadManifestV2('http://offline.local/wibking_mhd570/viz/manifest_v2.json', {
        fetchText: async () => JSON.stringify(m),
      });
      assert.deepEqual(loaded.gas.levels, ['L0', 'L1']);
      assert.equal(loaded.levels.L1.half_kpc, loaded.levels.L0.half_kpc / 4);
      assert.ok('Bmag' in loaded.gas.fields, 'Bmag must be preserved');
      assert.ok(!('rho' in loaded.gas.fields), 'unknown field rho must still be dropped');

      const bmagL0 = ism.cubeRef(loaded, 'gas', 'Bmag', 'L0');
      const bmagL1 = ism.cubeRef(loaded, 'gas', 'Bmag', 'L1');
      assert.deepEqual(ism.cubeUrls(bmagL1, 'https://offline.local/'), {
        webp: [],
        gz: `https://offline.local/${bmagL1.gz.path}`,
      });
      assert.match(bmagL1.gz.path, /^gas\/L1\/Bmag\.[0-9a-f]{12}\.u8\.gz$/);
      assert.equal(ismViewer.cubeDownloadBytes(bmagL0), 654321);
      assert.equal(ismViewer.cubeDownloadBytes(bmagL1), 554321);

      const mm = ism.multiMessengerList(loaded);
      assert.equal(mm.length, 1);
      assert.equal(mm[0].key, 'Bmag');
      assert.equal(mm[0].available, true);
    }

    const missingL1 = makeGzOnlyManifest({ withBmag: true, levels: ['L0', 'L1'] });
    delete missingL1.gas.fields.Bmag.cubes.L1;
    assert.throws(() => ism.validateManifestV2(missingL1), /gas\.fields\.Bmag\.cubes\.L1/);

    const badMask = makeGzOnlyManifest({ withBmag: false, levels: ['L0', 'L1'] });
    badMask.levels.L1.r_mask_kpc = 0.5;
    assert.throws(() => ism.validateManifestV2(badMask), /levels\.L1\.r_mask_kpc/);
  });
});
