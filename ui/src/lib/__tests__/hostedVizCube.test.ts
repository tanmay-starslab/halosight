import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  decodeLog10U8,
  fetchHostedGasCube,
  gasAtlasToRaw,
  formatHostedImpactKpc,
  hostedCubeFrame,
  projectHostedRayTo2D,
} from '../hostedVizCube';
import { computeVolumeProjection2D } from '../volume2dProjection';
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
  it('hosted objects load their own cubes and keep the cube geometry', () => {
    assert.match(method(ws, 'getOrFetchVolumeCube'), /hasHostedVizPack\(obj\)\s*\?\s*await fetchHostedGasCube\(obj, field, signal\)/);
    assert.match(method(ws, 'applyVolumeCubeMap'), /2 \* cube\.halfExtent \* kpcScale/);
  });
  it('a backend-demo response becomes an empty state', () => {
    assert.match(ws, /identity\.dataSource === 'backend-demo' && !isLocalSnapshot\) \{[\s\S]{0,160}this\.showNoMap\(obj, meta\.label\);/);
  });
});
