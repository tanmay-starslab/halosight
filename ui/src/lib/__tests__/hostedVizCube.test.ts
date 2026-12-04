import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { gzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import {
  decodeLog10U8,
  fetchHostedGasCube,
  formatHostedImpactKpc,
  hostedCubeFrame,
  projectHostedRayTo2D,
} from '../hostedVizCube';
import { computeVolumeProjection2D } from '../volume2dProjection';
import type { CosmicObject } from '../../types';

// scripts/run-tests.mjs runs the bundled tests with cwd = ui/.
const src = (rel: string) => readFileSync(resolve(process.cwd(), rel), 'utf8');
const json = (rel: string) => JSON.parse(src(rel));
const method = (code: string, sig: string) =>
  code.match(new RegExp(`\\n  (?:private )?(?:async )?${sig}\\([^)]*\\)[^{]*\\{[\\s\\S]*?\\n  \\}`))?.[0] ?? '';

const KPC_CM = 3.0856775814913673e21;

describe('hosted viz cube decode (manifest encoding log10-u8)', () => {
  it('maps q = 0 to empty and q >= 1 to (q - 1)/254 of [vmin, vmax]', () => {
    const out = decodeLog10U8(new Uint8Array([0, 1, 128, 255]));
    assert.ok(Number.isNaN(out[0]));
    assert.equal(out[1], 0);
    assert.ok(Math.abs(out[2] - 127 / 254) < 1e-7);
    assert.equal(out[3], 1);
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
    const orig = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = decodeURIComponent(String(input));
      if (url.includes('manifest_v2.json')) return new Response(JSON.stringify(manifest(sha)));
      if (url.includes('gas/L0/nH.x.u8.gz')) return new Response(gzipSync(raw));
      return new Response('', { status: 404 });
    }) as typeof fetch;
    try {
      return await fn();
    } finally {
      globalThis.fetch = orig;
    }
  };

  it('decodes the cube with the level geometry and keeps the disk frame', async () => {
    const sha = createHash('sha256').update(raw).digest('hex');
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

  it('a cast that resolves a hosted ray on its own makes it the store selection', () => {
    const spectra = src('src/components/SpectraPane.ts');
    assert.match(spectra, /this\.activeHosted = res\.hosted;\s*this\.adoptHostedAsSelection\(res\.hosted, st\.activeObject\.id\);/);
    const adopt = method(spectra, 'adoptHostedAsSelection');
    assert.match(adopt, /isCustomRayActive\(\)/);
    assert.match(adopt, /store\.selectSightline\(hosted\.sid,/);
  });
});

describe('2D Maps never shows the server demo snapshot as a catalog object', () => {
  const ws = src('src/components/FitsWorkspace.ts');
  it('hosted objects load their own cubes and keep the cube geometry', () => {
    assert.match(method(ws, 'getOrFetchVolumeCube'), /hasHostedVizPack\(obj\)\s*\?\s*await fetchHostedGasCube\(obj, field, signal\)/);
    assert.match(method(ws, 'applyVolumeCubeMap'), /2 \* cube\.halfExtent \* kpcScale/);
  });
  it('a backend-demo response becomes an empty state', () => {
    assert.match(ws, /identity\.dataSource === 'backend-demo'\) \{[\s\S]{0,160}this\.showNoMap\(obj, meta\.label\);/);
  });
});
