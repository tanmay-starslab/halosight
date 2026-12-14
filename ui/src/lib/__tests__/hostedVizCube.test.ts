import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  clearHostedVizManifestCache,
  decodeLog10U8,
  fetchHostedGasCube,
  gasAtlasToRaw,
  formatHostedImpactKpc,
  gunzipIfNeeded,
  hasHostedManifestFields,
  hostedAxisVelocityFields,
  hostedCubeFrame,
  projectHostedRayTo2D,
  sha256Hex,
  sha256Js,
} from '../hostedVizCube';
import {
  computeVolumeProjection2D,
  computeVolumePvSlice,
  computeVolumeVelSigma2D,
} from '../volume2dProjection';
import { hostedEntryInclinationDeg, hostedSelectionRay, selectHostedSightlineEntry } from '../../api/client';
import type { CosmicObject } from '../../types';

// scripts/run-tests.mjs runs the bundled tests with cwd = ui/.
const src = (rel: string) => readFileSync(resolve(process.cwd(), rel), 'utf8');
const json = (rel: string) => JSON.parse(src(rel));
const method = (code: string, sig: string) =>
  code.match(new RegExp(`\\n  (?:private )?(?:async )?${sig}\\([^)]*\\)[^{]*\\{[\\s\\S]*?\\n  \\}`))?.[0] ?? '';

const KPC_CM = 3.0856775814913673e21;
const gzip = async (b: Uint8Array<ArrayBuffer>) =>
  new Uint8Array(await new Response(new Blob([b]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer());
const sha256 = async (b: Uint8Array<ArrayBuffer>) =>
  Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', b)), (x) => x.toString(16).padStart(2, '0')).join('');

describe('hosted viz cube decode (manifest encoding log10-u8)', () => {
  it('maps q = 0 to empty and q >= 1 to (q - 1)/254 of [vmin, vmax]', () => {
    const out = decodeLog10U8(new Uint8Array([0, 1, 128, 255]));
    assert.ok(Number.isNaN(out[0]));
    assert.equal(out[1], 0);
    assert.ok(Math.abs(out[2] - 127 / 254) < 1e-7);
    assert.equal(out[3], 1);
  });
});

describe('gas WebP atlas layout (manifest formats.webp)', () => {
  it('slice k = 64 p + s sits at x = (s % 16) n, y = floor(s / 16) n of part p, R channel', () => {
    const n = 4;
    const W = 16 * n;
    const parts = [new Uint8Array(W * 4 * n * 4)];
    const raw = new Uint8Array(n ** 3).map((_, idx) => (idx * 37) % 251);
    for (let k = 0; k < n; k++)
      for (let j = 0; j < n; j++)
        for (let i = 0; i < n; i++) {
          const s = k % 64;
          const px = ((Math.floor(s / 16) * n + j) * W + (s % 16) * n + i) * 4;
          const q = raw[i + n * (j + n * k)];
          parts[Math.floor(k / 64)].set([q, q, q, 255], px);
        }
    assert.deepEqual(gasAtlasToRaw(parts, n), raw);
    assert.throws(() => gasAtlasToRaw([], n), /atlas/);
    assert.throws(() => gasAtlasToRaw([parts[0], parts[0]], n), /atlas/);
  });
});

describe('fetchHostedGasCube reads the object pack, not boxSize', () => {
  const n = 4;
  const halfKpc = 400;
  // vmin = -4, vmax = -1.46: one u8 step is exactly 0.01 dex, so q = 101 is n = 10^-3 cm^-3.
  const raw = new Uint8Array(n * n * n).fill(101);
  for (let i = 0; i < n; i++) raw[i + n * (1 + n * 0)] = 0; // column (i, j=1) empty at k = 0
  const rows = [
    [0, 1, 0],
    [0, 0, 1],
    [1, 0, 0],
  ];
  const manifest = (sha: string) => ({
    schema: 'tng50-viz/2',
    frame: { rows },
    levels: { L0: { half_kpc: halfKpc, n, voxel_kpc: (2 * halfKpc) / n } },
    gas: {
      levels: ['L0'],
      fields: {
        nH: { cubes: { L0: { vmin: -4, vmax: -1.46, raw_bytes: n ** 3, raw_sha256: sha, gz: { path: 'gas/L0/nH.x.u8.gz' } } } },
      },
    },
  });
  const obj = {
    id: 'cgm-test',
    name: 'Test Halo',
    scale: 'CGM',
    unit: 'kpc',
    boxSize: 100, // deliberately not 2 * half_kpc
    vizBaseUrl: 'https://huggingface.co/datasets/tanmay-starslab/test/resolve/main/viz/',
    vizManifestUrl: 'https://huggingface.co/datasets/tanmay-starslab/test/resolve/main/viz/manifest_v2.json',
  } as unknown as CosmicObject;

  const withFetch = async <T>(sha: string, fn: () => Promise<T>): Promise<T> => {
    const gz = await gzip(raw);
    const orig = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = decodeURIComponent(String(input));
      if (url.includes('manifest_v2.json')) return new Response(JSON.stringify(manifest(sha)));
      if (url.includes('gas/L0/nH.x.u8.gz')) return new Response(gz);
      return new Response('', { status: 404 });
    }) as typeof fetch;
    try {
      return await fn();
    } finally {
      globalThis.fetch = orig;
    }
  };

  it('decodes the cube with the level geometry and keeps the disk frame', async () => {
    const sha = await sha256(raw);
    const cube = await withFetch(sha, () => fetchHostedGasCube(obj, 'nH', new AbortController().signal));
    assert.equal(cube.dim, n);
    assert.equal(cube.halfExtent, halfKpc);
    assert.equal(cube.source, 'hf-cloud');
    assert.deepEqual(hostedCubeFrame.get(cube), rows);

    // Column density N = sum n dl over the full 2 * half_kpc depth.
    const voxelKpc = (2 * cube.halfExtent) / n;
    const res = computeVolumeProjection2D(cube.data, n, n, n, 'xy', 'column', voxelKpc, [cube.minVal, cube.maxVal]);
    const full = Math.log10(1e-3 * 2 * halfKpc * KPC_CM);
    const partial = Math.log10(1e-3 * (2 * halfKpc - voxelKpc) * KPC_CM);
    assert.ok(Math.abs(res.values[0] - full) < 1e-6, `${res.values[0]} vs ${full}`);
    assert.ok(Math.abs(res.values[n] - partial) < 1e-6, `${res.values[n]} vs ${partial}`);
  });

  it('rejects a cube that fails its sha256 check, and a field the pack lacks', async () => {
    // A second pack URL: manifests are cached per URL.
    const bad = { ...obj, vizManifestUrl: `${obj.vizBaseUrl}bad/manifest_v2.json` } as CosmicObject;
    await assert.rejects(
      withFetch('0'.repeat(64), () => fetchHostedGasCube(bad, 'nH', new AbortController().signal)),
      /sha256/,
    );
    await assert.rejects(
      withFetch('0'.repeat(64), () => fetchHostedGasCube(bad, 'OVIII', new AbortController().signal)),
      /no hosted OVIII cube/,
    );
  });
});

describe('hosted sightline projection onto the disk-frame map', () => {
  const m = json('../portals/cgm/data/viz/manifest_v2.json');
  const cat = json('../portals/cgm/data/catalog.json');
  const rows = m.frame.rows;
  const half = m.levels.L0.half_kpc;

  it('keeps the catalog impact parameter for every shipped TNG50 ray', () => {
    for (const e of cat.entries) {
      const p = projectHostedRayTo2D(e.p0, e.p1, rows, 'xy', half);
      assert.ok(Math.abs(p.bNorm * half - e.b_kpc) < 0.06, `${e.id}: ${p.bNorm * half} vs ${e.b_kpc}`);
      assert.ok(p.bProjNorm <= p.bNorm + 1e-12);
    }
  });

  it('a face-on ray runs along the disk axis: a point on the XY map at its full b', () => {
    const faceOn = cat.entries.filter((e: { orientation: string }) => e.orientation === 'face-on');
    assert.ok(faceOn.length > 0);
    for (const e of faceOn) {
      const p = projectHostedRayTo2D(e.p0, e.p1, rows, 'xy', half);
      assert.ok(Math.hypot(p.dirX, p.dirY) < 0.01, e.id);
      assert.ok(Math.abs(p.bProjNorm * half - e.b_kpc) < 0.06, e.id);
    }
  });
});

describe('one sightline for 2D Maps and Spectra', () => {
  it('both tabs format the hosted b with the same function', () => {
    assert.equal(formatHostedImpactKpc(1270, { scale: 'ICM', boxSize: 8, unit: 'Mpc' }), '1.27 Mpc');
    assert.match(method(src('src/components/SpectraPane.ts'), 'formatHostedImpact'), /formatHostedImpactKpc\(/);
    assert.match(method(src('src/components/FitsWorkspace.ts'), 'drawSightlineOverlay'), /formatHostedImpactKpc\(entry\.b_kpc, obj\)/);
  });

  it('2D overlay uses the store-selected hosted entry and the cube frame', () => {
    const overlay = method(src('src/components/FitsWorkspace.ts'), 'drawSightlineOverlay');
    assert.match(overlay, /hostedCubeFrame\.get\(this\.activeVolumeCube\)/);
    assert.match(overlay, /projectHostedRayTo2D\(entry\.p0, entry\.p1, rows/);
    assert.match(method(src('src/components/FitsWorkspace.ts'), 'resolveHostedRayEntry'), /store\.getSelectedSightlineId\(\)/);
  });

  it('2D opened first selects the ray a cast would open with, through the same picker', () => {
    const resolve = method(src('src/components/FitsWorkspace.ts'), 'resolveHostedRayEntry');
    assert.match(resolve, /selectHostedSightlineEntry\(cat, obj, st\.ray, null, store\.shouldMatchNearestSightline\(\)\)/);
    assert.match(resolve, /store\.selectSightline\(\s*e\.id,/);
    const cast = src('src/api/coreClient.ts');
    assert.match(cast, /selectHostedSightlineEntry\(\s*catRes\.catalog,|selectHostedSightlineEntry\(catRes\.catalog/);
  });

  it('an adopted ray is a fixed point of the nearest match (no b drift on re-match)', () => {
    // TNG-Cluster: half-box 4 Mpc, R200c 1.88 Mpc, so a b / R200c match would halve b on every nudge.
    const icm = json('../portals/icm/data/catalog.json');
    const obj = { id: 'icm-tngc_h14258311', name: 'c', scale: 'ICM', boxSize: 8, unit: 'Mpc' } as unknown as CosmicObject;
    for (const e of icm.entries.slice(0, 40)) {
      const ray = hostedSelectionRay(obj, e.b_kpc, Number(e.azimuth_deg) || 0, hostedEntryInclinationDeg(e));
      const picked = selectHostedSightlineEntry(icm, obj, ray, null, true);
      assert.equal(picked?.entry.b_kpc, e.b_kpc, e.id);
    }
  });

  it('a cast that resolves a hosted ray on its own makes it the store selection', () => {
    const spectra = src('src/components/SpectraPane.ts');
    assert.match(spectra, /this\.activeHosted = res\.hosted;\s*this\.adoptHostedAsSelection\(res\.hosted, st\.activeObject\.id\);/);
    const adopt = method(spectra, 'adoptHostedAsSelection');
    assert.match(adopt, /isCustomRayActive\(\)/);
    assert.match(adopt, /store\.selectSightline\(\s*hosted\.sid,/);
  });

  it('nearest-match mode is never ended by pinning a sid; 2D derives the same pick from the ray', async () => {
    const { store } = await import('../../state/store');
    // Why: an explicit sid selection ends nearest mode, after which geometry-only ray updates
    // (request_sightline, beam presets, keyframes) no longer move the hosted ray.
    store.selectSightline(null, { impactB: 0.2 }, { matchNearest: true });
    assert.equal(store.shouldMatchNearestSightline(), true);
    store.selectSightline('rand_b031_a334_s175141482', { impactB: 0.2 });
    assert.equal(store.shouldMatchNearestSightline(), false);
    store.selectSightline(null, {});
    const adopt = method(src('src/components/SpectraPane.ts'), 'adoptHostedAsSelection');
    assert.match(adopt, /store\.shouldMatchNearestSightline\(\)\) return;/);
    const resolve = method(src('src/components/FitsWorkspace.ts'), 'resolveHostedRayEntry');
    assert.match(resolve, /if \(store\.shouldMatchNearestSightline\(\)\) \{[\s\S]{0,200}pending\.entry = picked\.entry;[\s\S]{0,80}return;/);
    assert.match(resolve, /r\.impactB\.toFixed\(4\)/);
  });
});

describe('2D Maps never shows the server demo snapshot as a catalog object', () => {
  const ws = src('src/components/FitsWorkspace.ts');
  it('hosted objects prefer local CGSPACK1 when enabled, fall back to hosted cubes, and keep the cube geometry', () => {
    const getOrFetch = method(ws, 'getOrFetchVolumeCube');
    assert.match(getOrFetch, /fetchLocalPackfileVolumeCube\(/);
    assert.match(getOrFetch, /await fetchHostedGasCube\(obj, field, signal\)/);
    assert.match(method(ws, 'applyVolumeCubeMap'), /2 \* cube\.halfExtent \* kpcScale/);
  });
  it('a backend-demo response becomes an empty state', () => {
    assert.match(ws, /identity\.dataSource === 'backend-demo' && !isLocalSnapshot && !this\.prefs\.serverDemo\) \{[\s\S]{0,160}this\.showNoMap\(obj, meta\.label\);/);
  });

  it('allows <1 pc cubes without clamping to 1e-3 kpc and omits model from hosted cacheKey (Finding 6)', () => {
    const getOrFetch = method(ws, 'getOrFetchVolumeCube');
    assert.match(getOrFetch, /!hasHostedVizPack\(obj\)\s*&&\s*isIon2DField\(field\)/);
    assert.match(getOrFetch, /Math\.max\(1e-9,\s*obj\.boxSize \* 0\.5\)/);
    const apply = method(ws, 'applyVolumeCubeMap');
    assert.match(apply, /Math\.max\(1e-9,\s*2 \* cube\.halfExtent \* kpcScale\)/);
    assert.doesNotMatch(apply, /Math\.max\(1e-3/);

    // Verify sub-parsec ISM L4 geometry (halfExtent = 1e-4 kpc) projects with exact 2e-4 kpc depth
    const n = 2;
    const halfKpc = 1e-4;
    const voxelKpc = (2 * halfKpc) / n;
    const cube = new Float32Array(n * n * n).fill(0); // norm=0 -> log10 v = vmin = -4
    const res = computeVolumeProjection2D(cube, n, n, n, 'xy', 'column', voxelKpc, [-4, -1]);
    const expectedLogN = Math.log10(1e-4 * (2 * halfKpc) * KPC_CM);
    assert.ok(Math.abs(res.values[0] - expectedLogN) < 1e-6, `${res.values[0]} vs ${expectedLogN}`);
  });
});

describe('R13 Finding 1, 5 & 7: hostedVizCube manifest validation, HTTP sha256 fallback, uncompressed cap, and ray guard', () => {
  const n = 2;
  const raw = new Uint8Array(n * n * n).fill(128);
  const rows = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ];
  const baseObj = {
    id: 'cgm-488530',
    rawId: '488530',
    name: 'Subhalo 488530',
    scale: 'CGM',
    suite: 'TNG50-1',
    redshift: 0,
    unit: 'kpc',
    boxSize: 492.8,
    vizBaseUrl: 'https://huggingface.co/datasets/tanmay-starslab/test-r13/resolve/main/',
    vizManifestUrl: 'https://huggingface.co/datasets/tanmay-starslab/test-r13/resolve/main/manifest_v2.json',
  } as unknown as CosmicObject;

  it('rejects bad schema, mismatched galaxy.subhalo_id/redshift, vmax <= vmin, and linear encoding', async () => {
    const sha = await sha256(raw);
    const gz = await gzip(raw);
    const origFetch = globalThis.fetch;
    const runWithManifest = async (urlSuffix: string, m: Record<string, unknown>) => {
      clearHostedVizManifestCache();
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const u = String(input);
        if (u.includes('manifest') || u.includes('.json')) return new Response(JSON.stringify(m));
        if (u.includes('.gz')) return new Response(gz);
        return new Response('', { status: 404 });
      }) as typeof fetch;
      return fetchHostedGasCube(
        { ...baseObj, vizManifestUrl: `${baseObj.vizBaseUrl}${urlSuffix}` },
        m.targetField ? String(m.targetField) : 'nH',
        new AbortController().signal,
      );
    };

    try {
      const validManifest = () => ({
        schema: 'tng50-viz/2',
        encoding: { type: 'log10-u8' },
        galaxy: { subhalo_id: 488530, snapshot: 99, redshift: 0 },
        frame: { rows },
        levels: {
          L0: { half_kpc: 400, n, voxel_kpc: 400 },
          L4: { half_kpc: 1.5, n, voxel_kpc: 1.5 },
        },
        gas: {
          levels: ['L4', 'L0'], // finest-first ordering
          fields: {
            nH: {
              encoding: 'log10-u8',
              cubes: {
                L4: { vmin: -6, vmax: 0, raw_bytes: n ** 3, raw_sha256: sha, gz: { path: 'gas/L4/nH.u8.gz' } },
                L0: { vmin: -6, vmax: 0, raw_bytes: n ** 3, raw_sha256: sha, gz: { path: 'gas/L0/nH.u8.gz' } },
              },
            },
            vx: {
              encoding: 'linear',
              cubes: {
                L0: { vmin: -600, vmax: 600, raw_bytes: n ** 3, raw_sha256: sha, gz: { path: 'gas/L0/vx.u8.gz' } },
              },
            },
          },
        },
      });

      // Finest-first levels must still pick coarsest L0 (half_kpc = 400)
      const coarsestCube = await runWithManifest('m_finest_first.json', validManifest());
      assert.equal(coarsestCube.halfExtent, 400);
      assert.equal(coarsestCube.lodLevel, 1);

      // Wrong schema
      const badSchema = { ...validManifest(), schema: 'tng50-viz/1' };
      await assert.rejects(() => runWithManifest('m_schema.json', badSchema), /schema/i);

      // Mismatched subhalo_id
      const badSubhalo = { ...validManifest(), galaxy: { subhalo_id: 999999, snapshot: 99, redshift: 0 } };
      await assert.rejects(() => runWithManifest('m_sub.json', badSubhalo), /subhalo_id/i);

      // Mismatched redshift
      const badZ = { ...validManifest(), galaxy: { subhalo_id: 488530, snapshot: 99, redshift: 2.0 } };
      await assert.rejects(() => runWithManifest('m_z.json', badZ), /redshift/i);

      // vmax <= vmin
      const badBounds = validManifest();
      badBounds.gas.fields.nH.cubes.L0.vmax = -6;
      badBounds.gas.fields.nH.cubes.L4.vmax = -7;
      await assert.rejects(() => runWithManifest('m_bounds.json', badBounds), /vmax/i);

      // encoding: 'linear' decodes with isLinear=true, while unknown encodings are rejected
      const linearCube = await runWithManifest('m_linear.json', { ...validManifest(), targetField: 'vx' });
      assert.equal(linearCube.isLinear, true);
      const badEncoding = validManifest();
      badEncoding.gas.fields.vx.encoding = 'float16';
      await assert.rejects(
        () => runWithManifest('m_bad_enc.json', { ...badEncoding, targetField: 'vx' }),
        /encoding/i,
      );
    } finally {
      globalThis.fetch = origFetch;
      clearHostedVizManifestCache();
    }
  });

  it('enforces maxBytes on uncompressed payloads in gunzipIfNeeded and Content-Length before buffering', async () => {
    const uncompressed = new Uint8Array(64).fill(42);
    await assert.rejects(() => gunzipIfNeeded(uncompressed, 32), /exceeds limit/i);
    const ok = await gunzipIfNeeded(uncompressed, 64);
    assert.equal(ok.length, 64);

    // Content-Length > limit aborts before .arrayBuffer() is called
    clearHostedVizManifestCache();
    const origFetch = globalThis.fetch;
    let arrayBufferCalled = false;
    try {
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const u = String(input);
        if (u.includes('manifest') || u.includes('.json')) {
          return new Response(
            JSON.stringify({
              schema: 'tng50-viz/2',
              frame: { rows },
              levels: { L0: { half_kpc: 400, n, voxel_kpc: 400 } },
              gas: {
                levels: ['L0'],
                fields: { nH: { cubes: { L0: { vmin: -6, vmax: 0, raw_bytes: 8, gz: { path: 'a.gz' } } } } },
              },
            }),
          );
        }
        return {
          ok: true,
          status: 200,
          headers: new Headers({ 'content-length': '1048576' }),
          body: null,
          arrayBuffer: async () => {
            arrayBufferCalled = true;
            return new ArrayBuffer(8);
          },
        } as unknown as Response;
      }) as typeof fetch;

      await assert.rejects(
        () =>
          fetchHostedGasCube(
            { ...baseObj, vizManifestUrl: `${baseObj.vizBaseUrl}m_cl.json` },
            'nH',
            new AbortController().signal,
          ),
        /Content-Length.*exceeds limit/i,
      );
      assert.equal(arrayBufferCalled, false);
    } finally {
      globalThis.fetch = origFetch;
      clearHostedVizManifestCache();
    }
  });

  it('sha256Hex falls back to pure-JS SHA-256 when crypto.subtle is unavailable', async () => {
    for (const len of [0, 1, 55, 56, 64, 65, 256]) {
      const sample = new Uint8Array(len).map((_, i) => (i * 31 + 7) & 0xff);
      const webHex = await sha256(sample);
      const jsHex = sha256Js(sample);
      assert.equal(jsHex, webHex, `mismatch at len=${len}`);
    }

    const origCrypto = globalThis.crypto;
    try {
      Object.defineProperty(globalThis, 'crypto', {
        value: {},
        configurable: true,
      });
      const expected = await sha256Js(raw);
      const got = await sha256Hex(raw);
      assert.equal(got, expected);
    } finally {
      Object.defineProperty(globalThis, 'crypto', {
        value: origCrypto,
        configurable: true,
      });
    }
  });

  it('projectHostedRayTo2D rejects non-positive or non-finite mapHalfKpc', () => {
    for (const bad of [0, -10, Number.NaN, Number.POSITIVE_INFINITY]) {
      assert.throws(
        () => projectHostedRayTo2D([0, 0, -10], [0, 0, 10], [[1, 0, 0], [0, 1, 0], [0, 0, 1]], 'xy', bad),
        /mapHalfKpc/i,
      );
    }
  });

  it('decodes linear velocity/dispersion cubes and computes mass-weighted v_los, velsigma_los, and PV (#1496)', async () => {
    clearHostedVizManifestCache();
    assert.deepEqual(hostedAxisVelocityFields('xy'), { velKey: 'vz', sigKey: 'sigvz', sign: 1 });
    assert.deepEqual(hostedAxisVelocityFields('xz'), { velKey: 'vy', sigKey: 'sigvy', sign: -1 });
    assert.deepEqual(hostedAxisVelocityFields('yz'), { velKey: 'vx', sigKey: 'sigvx', sign: 1 });

    // 4x4x4 cube with rotating disk velocity vx/vy/vz (data-driven ±1500 km/s), sigvz, rho, OVIII, Pth, K
    const n = 4;
    const rawVz = new Uint8Array(n * n * n);
    const rawSig = new Uint8Array(n * n * n);
    const rawRho = new Uint8Array(n * n * n);
    const vCap = 1500;
    const rhoLo = 2.0;
    const rhoHi = 8.0;

    for (let k = 0; k < n; k++) {
      for (let j = 0; j < n; j++) {
        for (let i = 0; i < n; i++) {
          const idx = (k * n + j) * n + i;
          // Left half recedes at -400 km/s, right half approaches at +400 km/s; upper z adds shear ±100 km/s
          const vBase = i < n / 2 ? -400 : 400;
          const vShear = k < n / 2 ? -100 : 100;
          const vVal = vBase + vShear;
          const qv = 1 + Math.round(((vVal + vCap) / (2 * vCap)) * 254);
          rawVz[idx] = qv;
          // Within-voxel dispersion = 60 km/s
          const qs = 1 + Math.round((60 / vCap) * 254);
          rawSig[idx] = qs;
          // Uniform rho = 10^5 Msun/kpc^3
          const qr = 1 + Math.round(((5.0 - rhoLo) / (rhoHi - rhoLo)) * 254);
          rawRho[idx] = qr;
        }
      }
    }

    const [gzVz, gzSig, gzRho, shaVz, shaSig, shaRho] = await Promise.all([
      gzip(rawVz),
      gzip(rawSig),
      gzip(rawRho),
      sha256(rawVz),
      sha256(rawSig),
      sha256(rawRho),
    ]);

    const obj = {
      id: 'icm-tngc_test',
      rawId: 'tngc_test',
      name: 'TNG-Cluster Test',
      scale: 'ICM',
      suite: 'TNG-Cluster',
      redshift: 0,
      boxSize: 2,
      unit: 'Mpc',
      vizBaseUrl: 'https://huggingface.co/datasets/tanmay-starslab/test-1496/resolve/main/viz/',
      vizManifestUrl: 'https://huggingface.co/datasets/tanmay-starslab/test-1496/resolve/main/viz/manifest_v2.json',
    } as CosmicObject;

    const manifest = {
      schema: 'tng50-viz/2',
      frame: { rows: [[1, 0, 0], [0, 1, 0], [0, 0, 1]] },
      levels: { L0: { half_kpc: 400, n, voxel_kpc: 200 } },
      gas: {
        levels: ['L0'],
        fields: {
          rho: { encoding: 'log10-u8', cubes: { L0: { vmin: rhoLo, vmax: rhoHi, raw_bytes: rawRho.length, raw_sha256: shaRho, gz: { path: 'rho.gz' } } } },
          vz: { encoding: 'linear', cubes: { L0: { vmin: -vCap, vmax: vCap, raw_bytes: rawVz.length, raw_sha256: shaVz, gz: { path: 'vz.gz' } } } },
          sigvz: { encoding: 'linear', cubes: { L0: { vmin: 0, vmax: vCap, raw_bytes: rawSig.length, raw_sha256: shaSig, gz: { path: 'sigvz.gz' } } } },
        },
      },
    };

    const origFetch = globalThis.fetch;
    try {
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const u = String(input);
        if (u.includes('manifest_v2.json')) return new Response(JSON.stringify(manifest));
        if (u.includes('sigvz.gz')) return new Response(gzSig);
        if (u.includes('rho.gz')) return new Response(gzRho);
        if (u.includes('vz.gz')) return new Response(gzVz);
        return new Response('', { status: 404 });
      }) as typeof fetch;

      const sig = new AbortController().signal;
      assert.equal(await hasHostedManifestFields(obj, ['rho', 'vz', 'sigvz'], sig), true);
      assert.equal(await hasHostedManifestFields(obj, ['rho', 'vy', 'sigvy'], sig), false);

      const [rhoCube, vzCube, sigCube] = await Promise.all([
        fetchHostedGasCube(obj, 'rho', sig),
        fetchHostedGasCube(obj, 'vz', sig),
        fetchHostedGasCube(obj, 'sigvz', sig),
      ]);
      assert.equal(rhoCube.isLinear, false);
      assert.equal(vzCube.isLinear, true);
      assert.equal(sigCube.isLinear, true);

      // 1. Mass-weighted v_los projection along xy (+vz): left half = -400 km/s, right half = +400 km/s
      const vMap = computeVolumeProjection2D(
        vzCube.data, n, n, n, 'xy', 'density_weighted', 200,
        [vzCube.minVal, vzCube.maxVal],
        rhoCube.data,
        { weightPhysicalRange: [rhoCube.minVal, rhoCube.maxVal], isLogField: false, valueScale: 1 },
      );
      const qStep = (2 * vCap) / 254;
      assert.ok(Math.abs(vMap.values[0] - (-400)) <= qStep, `left v_los=${vMap.values[0]}`);
      assert.ok(Math.abs(vMap.values[n - 1] - 400) <= qStep, `right v_los=${vMap.values[n - 1]}`);

      // Verify xz sign flip (valueScale: -1)
      const vMapFlipped = computeVolumeProjection2D(
        vzCube.data, n, n, n, 'xy', 'density_weighted', 200,
        [vzCube.minVal, vzCube.maxVal],
        rhoCube.data,
        { weightPhysicalRange: [rhoCube.minVal, rhoCube.maxVal], isLogField: false, valueScale: -1 },
      );
      assert.ok(Math.abs(vMapFlipped.values[0] - 400) <= qStep);

      // 2. Law of total variance for velsigma_los: sqrt(shear^2 + sig_vox^2) = sqrt(100^2 + 60^2) = 116.62 km/s
      const expectedSig = Math.hypot(100, 60);
      const sigMap = computeVolumeVelSigma2D(
        vzCube.data, sigCube.data, rhoCube.data, n, n, n, 'xy',
        [vzCube.minVal, vzCube.maxVal],
        [sigCube.minVal, sigCube.maxVal],
        [rhoCube.minVal, rhoCube.maxVal],
      );
      assert.ok(
        Math.abs(sigMap.values[0] - expectedSig) <= qStep,
        `expected total sigma_los=${expectedSig.toFixed(2)}, got ${sigMap.values[0].toFixed(2)}`,
      );

      // 3. Hosted-cube PV slit across x (left -400 km/s -> right +400 km/s)
      const pv = computeVolumePvSlice({
        rhoCube: rhoCube.data,
        velCube: vzCube.data,
        sigCube: sigCube.data,
        nx: n,
        ny: n,
        nz: n,
        axis: 'xy',
        halfExtentKpc: 400,
        rhoRange: [rhoCube.minVal, rhoCube.maxVal],
        velRange: [vzCube.minVal, vzCube.maxVal],
        sigRange: [sigCube.minVal, sigCube.maxVal],
        velSign: 1,
        slit: { x0: 0, y0: 2, x1: 4, y1: 2, width_px: 2 },
        mapWidth: n,
        mapHeight: n,
      });
      assert.equal(pv.n_vel, 64);
      assert.ok(pv.vmax > 0, 'PV diagram must have positive mass flux in Msun/(kpc km/s)');
      const leftCentroids = pv.v_centroid_kms.slice(0, Math.floor(pv.n_pos / 3)).filter((v): v is number => v !== null);
      const rightCentroids = pv.v_centroid_kms.slice(Math.ceil((2 * pv.n_pos) / 3)).filter((v): v is number => v !== null);
      assert.ok(leftCentroids.length > 0 && leftCentroids.every((v) => v < -200), `left PV centroids=${leftCentroids}`);
      assert.ok(rightCentroids.length > 0 && rightCentroids.every((v) => v > 200), `right PV centroids=${rightCentroids}`);
    } finally {
      globalThis.fetch = origFetch;
      clearHostedVizManifestCache();
    }
  });
});

describe('per-field base_url (derived cubes in a separate dataset)', () => {
  const n = 4;
  let seq = 0; // loadManifest caches per URL: a fresh pack path per run
  const run = async (base?: string, path = 'gas/L0/rho.gz'): Promise<{ urls: string[]; obj: CosmicObject }> => {
    const k = `tngc_test${seq++}`;
    const root = `https://huggingface.co/datasets/tanmay-starslab/icm-atlas-3d-0/resolve/main/${k}/viz/`;
    const obj = {
      id: `icm-${k}`, rawId: k, name: 'TNG-Cluster Test', scale: 'ICM', suite: 'TNG-Cluster', redshift: 0, boxSize: 2, unit: 'Mpc',
      vizBaseUrl: root, vizManifestUrl: `${root}manifest_v2.json`,
    } as CosmicObject;
    const manifest = {
      schema: 'tng50-viz/2',
      frame: { rows: [[1, 0, 0], [0, 1, 0], [0, 0, 1]] },
      levels: { L0: { half_kpc: 4000, n, voxel_kpc: 2000 } },
      gas: {
        levels: ['L0'],
        fields: {
          rho: { encoding: 'log10-u8', ...(base === undefined ? {} : { base_url: base }), cubes: { L0: { vmin: -27, vmax: -24, raw_bytes: n ** 3, gz: { path } } } },
        },
      },
    };
    const urls: string[] = [];
    const origFetch = globalThis.fetch;
    try {
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const u = String(input);
        urls.push(u);
        if (u.includes('manifest_v2.json')) return new Response(JSON.stringify(manifest));
        return new Response(await gzip(new Uint8Array(n ** 3).fill(128)));
      }) as typeof fetch;
      await fetchHostedGasCube(obj, 'rho', new AbortController().signal);
    } finally {
      globalThis.fetch = origFetch;
    }
    return { urls, obj };
  };
  it('reads the field from its base_url, not the object pack', async () => {
    const derived = 'https://huggingface.co/datasets/tanmay-starslab/icm-atlas-derived-0/resolve/main/tngc_x/viz/';
    const { urls } = await run(derived);
    assert.ok(urls.some((u) => decodeURIComponent(u).includes(`${derived}gas/L0/rho.gz`)), urls.join('\n'));
  });
  it('falls back to the object pack without base_url', async () => {
    const { urls, obj } = await run(undefined);
    assert.ok(urls.some((u) => decodeURIComponent(u).includes(`${obj.vizBaseUrl}gas/L0/rho.gz`)), urls.join('\n'));
  });
  it('rejects a base_url outside the project datasets', async () => {
    await assert.rejects(run('https://evil.example/x/'), /base_url/);
  });
  it('rejects traversal in base_url and in the cube path', async () => {
    const ok = 'https://huggingface.co/datasets/tanmay-starslab/icm-atlas-derived-0/resolve/main/x/viz/';
    await assert.rejects(run('https://huggingface.co/datasets/tanmay-starslab/../evil/'), /base_url/);
    await assert.rejects(run('https://huggingface.co/datasets/tanmay-starslab/%2e%2e/evil/'), /base_url/);
    await assert.rejects(run(ok, '../../../other/rho.gz'), /escapes|base_url|HTTP|no gz/);
  });
});
