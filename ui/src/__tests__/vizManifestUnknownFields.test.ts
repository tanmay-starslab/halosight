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

const ISM_RTML_MANIFEST = resolve(process.cwd(), '../portals/ism/data/viz/manifest_v2.json');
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

function makeGzOnlyL0Manifest({
  withBmag,
  cubeWebp,
  includeUnknown,
}: {
  withBmag: boolean;
  cubeWebp?: null;
  includeUnknown?: boolean;
}): Record<string, any> {
  const n = 128;
  const halfKpc = 2.0;
  const V = 250.0;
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
      cubes: { L0: makeGzCube('gas/L0/nH', -3.0, 2.0, n, '1', 912345, cubeWebp) },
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
      cubes: { L0: makeGzCube('gas/L0/T', 1.5, 7.0, n, '2', 845120, cubeWebp) },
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
      cubes: { L0: makeGzCube('gas/L0/vx', -V, V, n, '3', 734010, cubeWebp) },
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
      cubes: { L0: makeGzCube('gas/L0/vy', -V, V, n, '4', 734020, cubeWebp) },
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
      cubes: { L0: makeGzCube('gas/L0/vz', -V, V, n, '5', 734030, cubeWebp) },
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
      cubes: { L0: makeGzCube('gas/L0/Bmag', -1.5, 2.5, n, '6', 654321, cubeWebp) },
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
      cubes: { L0: makeGzCube('gas/L0/rho', -27, -20, n, '7', 111111, cubeWebp) },
    };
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
    levels: {
      L0: { half_kpc: halfKpc, n, voxel_kpc: (2 * halfKpc) / n, r_mask_kpc: null },
    },
    gas: {
      levels: ['L0'],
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

describe('ISM portal vizdata & viewer3d regression (#2961)', () => {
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
});
