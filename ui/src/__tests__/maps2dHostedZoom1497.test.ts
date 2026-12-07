import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import {
  clearHostedVizManifestCache,
  fetchHostedGasCube,
  hostedCubeFrame,
  hostedCubeLevelKey,
  listHostedGasLevels,
  selectHostedLevelForViewport,
  type HostedGasLevelInfo,
} from '../lib/hostedVizCube';
import {
  computeNestedVolumeProjection2D,
  computeNestedVolumeSlice2D,
  computeVolumeProjection2D,
  KPC_TO_CM,
} from '../lib/volume2dProjection';
import {
  disposeVolume2DProjection,
  projectNestedVolume2DOffThread,
  projectVolume2DOffThread,
} from '../workers/volume2dProjectionClient';
import type {
  NestedProjection2DArgs,
  NestedProjection2DRequest,
  Projection2DArgs,
  Projection2DRequest,
  Projection2DWorkerMessage,
} from '../workers/volume2dProjectionProtocol';
import {
  clampMap2DViewport,
  computeFootprintRect,
  computeViewMapRect,
  DEFAULT_MAP_2D_VIEWPORT,
  panMap2DViewportBy,
  zoomMap2DViewportAt,
} from '../components/FitsWorkspace';
import type { CosmicObject } from '../types';

const gzip = async (b: Uint8Array<ArrayBuffer>) =>
  new Uint8Array(await new Response(new Blob([b]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer());
const sha256 = async (b: Uint8Array<ArrayBuffer>) =>
  Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', b)), (x) => x.toString(16).padStart(2, '0')).join('');

describe('Issue #1497: Hosted multi-level manifest listing, fetching, and viewport level selection', () => {
  const tng50Levels: HostedGasLevelInfo[] = [
    { levelKey: 'L0', lodIndex: 0, halfKpc: 400, n: 256, voxelKpc: 3.125 },
    { levelKey: 'L1', lodIndex: 1, halfKpc: 100, n: 256, voxelKpc: 0.78125 },
    { levelKey: 'L2', lodIndex: 2, halfKpc: 25, n: 256, voxelKpc: 0.1953125 },
    { levelKey: 'L3', lodIndex: 3, halfKpc: 6.25, n: 256, voxelKpc: 0.048828125 },
    { levelKey: 'L4', lodIndex: 4, halfKpc: 1.5, n: 256, voxelKpc: 0.01171875 },
  ];

  const tngClusterLevels: HostedGasLevelInfo[] = [
    { levelKey: 'L0', lodIndex: 0, halfKpc: 4000, n: 256, voxelKpc: 31.25 },
    { levelKey: 'L1', lodIndex: 1, halfKpc: 1000, n: 256, voxelKpc: 7.8125 },
    { levelKey: 'L2', lodIndex: 2, halfKpc: 250, n: 256, voxelKpc: 1.953125 },
    { levelKey: 'L3', lodIndex: 3, halfKpc: 62.5, n: 256, voxelKpc: 0.48828125 },
    { levelKey: 'L4', lodIndex: 4, halfKpc: 15, n: 256, voxelKpc: 0.1171875 },
  ];

  it('selectHostedLevelForViewport picks L1-L4 when visible half-width fits and falls back when panned outside footprint', () => {
    assert.equal(selectHostedLevelForViewport(tng50Levels, 400, 0, 0), null);
    assert.equal(selectHostedLevelForViewport(tng50Levels, 200, 0, 0), null);
    assert.equal(selectHostedLevelForViewport(tng50Levels, 100, 0, 0)?.levelKey, 'L1');
    assert.equal(selectHostedLevelForViewport(tng50Levels, 50, 0, 0)?.levelKey, 'L1');
    assert.equal(selectHostedLevelForViewport(tng50Levels, 25, 0, 0)?.levelKey, 'L2');
    assert.equal(selectHostedLevelForViewport(tng50Levels, 6.25, 0, 0)?.levelKey, 'L3');
    assert.equal(selectHostedLevelForViewport(tng50Levels, 1.5, 0, 0)?.levelKey, 'L4');
    assert.equal(selectHostedLevelForViewport(tng50Levels, 0.5, 0, 0)?.levelKey, 'L4');

    // TNG-Cluster ladder
    assert.equal(selectHostedLevelForViewport(tngClusterLevels, 1500, 0, 0), null);
    assert.equal(selectHostedLevelForViewport(tngClusterLevels, 1000, 0, 0)?.levelKey, 'L1');
    assert.equal(selectHostedLevelForViewport(tngClusterLevels, 250, 0, 0)?.levelKey, 'L2');
    assert.equal(selectHostedLevelForViewport(tngClusterLevels, 62.5, 0, 0)?.levelKey, 'L3');
    assert.equal(selectHostedLevelForViewport(tngClusterLevels, 15, 0, 0)?.levelKey, 'L4');

    // Off-center pan: visible half-width = 10 kpc fits in L2 (±25), but panned to x = 40 kpc
    // (visible X = [30, 50]) does NOT overlap L2; must fall back to L1 (±100).
    assert.equal(selectHostedLevelForViewport(tng50Levels, 10, 40, 0)?.levelKey, 'L1');
    // Panned to x = 200 kpc (visible X = [190, 210]) does NOT overlap L1; must fall back to L0 (null).
    assert.equal(selectHostedLevelForViewport(tng50Levels, 10, 200, 0), null);
  });

  it('listHostedGasLevels sorts coarsest-to-finest and fetchHostedGasCube loads requested L1-L4 cubes', async () => {
    clearHostedVizManifestCache();
    const n = 4;
    const rawL0 = new Uint8Array(n ** 3).fill(101);
    const rawL2 = new Uint8Array(n ** 3).fill(151);
    const sha0 = await sha256(rawL0);
    const sha2 = await sha256(rawL2);
    const gz0 = await gzip(rawL0);
    const gz2 = await gzip(rawL2);
    const rows = [
      [1, 0, 0],
      [0, 1, 0],
      [0, 0, 1],
    ];
    const manifest = {
      schema: 'tng50-viz/2',
      frame: { rows },
      levels: {
        L2: { half_kpc: 25, n, voxel_kpc: 12.5 },
        L0: { half_kpc: 400, n, voxel_kpc: 200 },
      },
      gas: {
        levels: ['L2', 'L0'], // deliberately finest-first
        fields: {
          nH: {
            cubes: {
              L2: { vmin: -4, vmax: -1.46, raw_bytes: n ** 3, raw_sha256: sha2, gz: { path: 'gas/L2/nH.gz' } },
              L0: { vmin: -4, vmax: -1.46, raw_bytes: n ** 3, raw_sha256: sha0, gz: { path: 'gas/L0/nH.gz' } },
            },
          },
        },
      },
    };
    const obj = {
      id: 'cgm-zoom-test',
      name: 'Zoom Test',
      scale: 'CGM',
      unit: 'kpc',
      boxSize: 800,
      vizBaseUrl: 'https://example.test/zoom1497/',
      vizManifestUrl: 'https://example.test/zoom1497/manifest_v2.json',
    } as unknown as CosmicObject;

    const origFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const u = String(input);
      if (u.includes('manifest_v2.json')) return new Response(JSON.stringify(manifest));
      if (u.includes('gas/L0/nH.gz')) return new Response(gz0);
      if (u.includes('gas/L2/nH.gz')) return new Response(gz2);
      return new Response('', { status: 404 });
    }) as typeof fetch;

    try {
      const levels = await listHostedGasLevels(obj, 'nH', new AbortController().signal);
      assert.deepEqual(
        levels.map((l) => l.levelKey),
        ['L0', 'L2'],
      );
      const c0 = await fetchHostedGasCube(obj, 'nH', new AbortController().signal);
      assert.equal(c0.halfExtent, 400);
      assert.equal(hostedCubeLevelKey.get(c0), 'L0');
      assert.deepEqual(hostedCubeFrame.get(c0), rows);

      const c2 = await fetchHostedGasCube(obj, 'nH', new AbortController().signal, 'L2');
      assert.equal(c2.halfExtent, 25);
      assert.equal(hostedCubeLevelKey.get(c2), 'L2');
      assert.deepEqual(hostedCubeFrame.get(c2), rows);

      await assert.rejects(
        () => fetchHostedGasCube(obj, 'nH', new AbortController().signal, 'L9'),
        /level L9/,
      );
    } finally {
      globalThis.fetch = origFetch;
      clearHostedVizManifestCache();
    }
  });
});

describe('Issue #1497: Nested L0 + Lk LOS integration never truncates column density', () => {
  it('conserves exact L0 column density across L1..L4 including sub-voxel L4 boundary on all 3 axes', () => {
    const nCoarse = 16;
    const nFine = 8;
    const coarseHalf = 400; // coarse voxel = 50 kpc
    const logDensity = -3.0; // 10^-3 cm^-3
    const coarse = new Float32Array(nCoarse ** 3).fill(logDensity);
    const fine = new Float32Array(nFine ** 3).fill(logDensity);
    const expectedFullCol = Math.log10(Math.pow(10, logDensity) * (2 * coarseHalf) * KPC_TO_CM);

    // Test L1 (100 kpc = integer multiple of coarse voxel), L2 (25 kpc = half voxel),
    // L3 (6.25 kpc = 1/8 voxel), and L4 (1.5 kpc = irrational fraction of coarse voxel).
    for (const fineHalf of [100, 25, 6.25, 1.5]) {
      for (const axis of ['xy', 'xz', 'yz'] as const) {
        const res = computeNestedVolumeProjection2D(
          coarse,
          nCoarse,
          nCoarse,
          nCoarse,
          coarseHalf,
          null,
          fine,
          nFine,
          nFine,
          nFine,
          fineHalf,
          null,
          axis,
          'column',
        );
        assert.equal(res.width, nFine);
        assert.equal(res.height, nFine);
        for (let i = 0; i < res.values.length; i++) {
          assert.ok(
            Math.abs(res.values[i] - expectedFullCol) < 1e-10,
            `fineHalf=${fineHalf} axis=${axis} px=${i}: got ${res.values[i]}, expected ${expectedFullCol}`,
          );
        }

        // Verify naive fine-only column WOULD have been truncated by log10(coarseHalf / fineHalf).
        const fineOnly = computeVolumeProjection2D(
          fine,
          nFine,
          nFine,
          nFine,
          axis,
          'column',
          (2 * fineHalf) / nFine,
          null,
        );
        const truncationDex = expectedFullCol - fineOnly.values[0];
        assert.ok(Math.abs(truncationDex - Math.log10(coarseHalf / fineHalf)) < 1e-10);
      }
    }
  });

  it('replaces only the inner LOS segment with fine clump structure while keeping outer L0 column', () => {
    const nCoarse = 8;
    const nFine = 8;
    const coarseHalf = 400;
    const fineHalf = 100;
    const logOuter = -4.0;
    const logClump = -2.0;

    const coarse = new Float32Array(nCoarse ** 3).fill(logOuter);
    const fine = new Float32Array(nFine ** 3).fill(logOuter);
    // Place a dense column at fine pixel (ix=3, iy=4) along all fine z slices.
    for (let k = 0; k < nFine; k++) {
      fine[(k * nFine + 4) * nFine + 3] = logClump;
    }

    const res = computeNestedVolumeProjection2D(
      coarse,
      nCoarse,
      nCoarse,
      nCoarse,
      coarseHalf,
      null,
      fine,
      nFine,
      nFine,
      nFine,
      fineHalf,
      null,
      'xy',
      'column',
    );

    const outerPathCm = 2 * (coarseHalf - fineHalf) * KPC_TO_CM;
    const innerPathCm = 2 * fineHalf * KPC_TO_CM;
    const expectedClump = Math.log10(Math.pow(10, logOuter) * outerPathCm + Math.pow(10, logClump) * innerPathCm);
    const expectedBg = Math.log10(Math.pow(10, logOuter) * 2 * coarseHalf * KPC_TO_CM);

    assert.ok(Math.abs(res.values[4 * nFine + 3] - expectedClump) < 1e-10);
    assert.ok(Math.abs(res.values[0] - expectedBg) < 1e-10);
  });

  it('computes exact nested L0 + Lk density-weighted projections for log fields and linear signed fields', () => {
    const n = 8;
    const coarseHalf = 400;
    const fineHalf = 100;

    // Hot tenuous outer halo (n=10^-4, T=10^6.5) + cool dense inner disk (n=10^-2, T=10^4.5)
    const nCoarse = new Float32Array(n ** 3).fill(-4.0);
    const tCoarse = new Float32Array(n ** 3).fill(6.5);
    const nFine = new Float32Array(n ** 3).fill(-2.0);
    const tFine = new Float32Array(n ** 3).fill(4.5);

    const resLog = computeNestedVolumeProjection2D(
      tCoarse,
      n,
      n,
      n,
      coarseHalf,
      null,
      tFine,
      n,
      n,
      n,
      fineHalf,
      null,
      'xy',
      'density_weighted',
      nCoarse,
      nFine,
      { isLogField: true },
    );

    const lOut = 2 * (coarseHalf - fineHalf);
    const lIn = 2 * fineHalf;
    const expectedT = Math.log10(
      (1e-4 * Math.pow(10, 6.5) * lOut + 1e-2 * Math.pow(10, 4.5) * lIn) / (1e-4 * lOut + 1e-2 * lIn),
    );
    assert.ok(Math.abs(resLog.values[0] - expectedT) < 1e-10, `${resLog.values[0]} vs ${expectedT}`);

    // Linear signed LOS velocity: outer +100 km/s, inner -50 km/s
    const vCoarse = new Float32Array(n ** 3).fill(100);
    const vFine = new Float32Array(n ** 3).fill(-50);
    const resLin = computeNestedVolumeProjection2D(
      vCoarse,
      n,
      n,
      n,
      coarseHalf,
      null,
      vFine,
      n,
      n,
      n,
      fineHalf,
      null,
      'xy',
      'density_weighted',
      nCoarse,
      nFine,
      { isLogField: false },
    );
    const expectedV = (1e-4 * 100 * lOut + 1e-2 * -50 * lIn) / (1e-4 * lOut + 1e-2 * lIn);
    assert.ok(Math.abs(resLin.values[0] - expectedV) < 1e-9, `${resLin.values[0]} vs ${expectedV}`);
  });

  it('computes exact nested MIP (max) and nested 1-voxel slice intersection', () => {
    const n = 8;
    const coarseHalf = 400;
    const fineHalf = 100;
    const coarse = new Float32Array(n ** 3).fill(-4.0);
    const fine = new Float32Array(n ** 3).fill(-3.0);
    // Outer shock peak in coarse z=0 (outside [-100, +100])
    coarse[0] = -1.5;

    const mip = computeNestedVolumeProjection2D(
      coarse,
      n,
      n,
      n,
      coarseHalf,
      null,
      fine,
      n,
      n,
      n,
      fineHalf,
      null,
      'xy',
      'max',
    );
    // Fine pixels inside coarse (ix0=0) would not overlap center, so check center pixel where inner dominates (-3.0)
    assert.equal(mip.values[0], -3.0);
    // Put outer shock at coarse center (ix0=4, iy0=4, k0=0 -> z=-350 kpc, outside [-100, 100])
    coarse[(0 * n + 4) * n + 4] = -1.2;
    const mip2 = computeNestedVolumeProjection2D(
      coarse,
      n,
      n,
      n,
      coarseHalf,
      null,
      fine,
      n,
      n,
      n,
      fineHalf,
      null,
      'xy',
      'max',
    );
    // Fine pixel (ix=4, iy=4) maps to x=+12.5, y=+12.5 -> coarse ix0=4, iy0=4 -> sees outer peak -1.2!
    assert.ok(Math.abs(mip2.values[4 * n + 4] - -1.2) < 1e-6);

    // Slice inside [-100, +100] (coarse k=4 -> z=+50 kpc) returns a fine slice
    const hitSlice = computeNestedVolumeSlice2D(n, coarseHalf, 4, fine, n, n, n, fineHalf, 'xy', null);
    assert.ok(hitSlice !== null);
    assert.equal(hitSlice!.mode, 'slice');
    assert.equal(hitSlice!.width, n);

    // Slice outside [-100, +100] (coarse k=0 -> z=-350 kpc) returns null
    const missSlice = computeNestedVolumeSlice2D(n, coarseHalf, 0, fine, n, n, n, fineHalf, 'xy', null);
    assert.equal(missSlice, null);
  });
});

describe('Issue #1497: Nested projection runs off the main thread in the Web Worker', () => {
  const n = 4;
  const coarse = new Float32Array(n ** 3).fill(-3.5);
  const fine = new Float32Array(n ** 3).fill(-2.5);
  const nestedArgs = (): NestedProjection2DArgs => [
    coarse,
    n,
    n,
    n,
    400,
    null,
    fine,
    n,
    n,
    n,
    100,
    null,
    'xy',
    'column',
    null,
    null,
    {},
  ];

  class FakeNestedWorker {
    static all: FakeNestedWorker[] = [];
    posted: Projection2DWorkerMessage[] = [];
    transfers: Transferable[][] = [];
    held = new Map<number, Projection2DArgs[0]>();
    terminated = false;
    onmessage: ((ev: { data: unknown }) => void) | null = null;
    onerror: ((ev: { preventDefault?: () => void }) => void) | null = null;
    constructor() {
      FakeNestedWorker.all.push(this);
    }
    postMessage(msg: Projection2DWorkerMessage, transfer: Transferable[] = []) {
      this.posted.push(msg);
      this.transfers.push(transfer);
    }
    terminate() {
      this.terminated = true;
    }
    answer() {
      const msg = this.posted[this.posted.length - 1];
      const get = (r: { key: number; data?: Projection2DArgs[0] }) => {
        if (r.data) this.held.set(r.key, r.data);
        const d = this.held.get(r.key);
        assert.ok(d, `cube ${r.key} not resident`);
        return d;
      };
      if (msg.kind === 'nested') {
        const a = [...msg.args] as NestedProjection2DArgs;
        a[0] = get(msg.coarseCube);
        a[6] = get(msg.fineCube);
        a[14] = msg.coarseWeight ? get(msg.coarseWeight) : null;
        a[15] = msg.fineWeight ? get(msg.fineWeight) : null;
        this.onmessage?.({ data: { id: msg.id, ok: true, result: computeNestedVolumeProjection2D(...a) } });
      } else {
        const single = msg as Projection2DRequest;
        const a = [...single.args] as Projection2DArgs;
        a[0] = get(single.cube);
        a[8] = single.weight ? get(single.weight) : null;
        this.onmessage?.({ data: { id: single.id, ok: true, result: computeVolumeProjection2D(...a) } });
      }
    }
  }

  const g = globalThis as { Worker?: unknown };
  afterEach(() => {
    disposeVolume2DProjection();
    delete g.Worker;
    FakeNestedWorker.all = [];
  });

  it('reuses resident L0 cube in worker when projecting nested L0 + Lk and matches inline result', async () => {
    g.Worker = FakeNestedWorker;
    // First run L0 projection so L0 becomes resident in the worker.
    const p0 = projectVolume2DOffThread([coarse, n, n, n, 'xy', 'column', 200, null, null, {}]);
    const w = FakeNestedWorker.all[0];
    assert.ok((w.posted[0] as Projection2DRequest).cube.data);
    w.answer();
    await p0;

    // Now run nested L0 + L1: L0 is sent by key only (no re-transfer!), only L1 is transferred.
    const pNested = projectNestedVolume2DOffThread(nestedArgs());
    const msg = w.posted[1] as NestedProjection2DRequest;
    assert.equal(msg.kind, 'nested');
    assert.equal(msg.coarseCube.data, undefined);
    assert.ok(msg.fineCube.data);
    w.answer();
    const res = await pNested;
    const expected = computeNestedVolumeProjection2D(...nestedArgs());
    assert.deepEqual(Array.from(res.values), Array.from(expected.values));
  });

  it('FitsWorkspace delegates nested projections to the worker and never calls computeNestedVolumeProjection2D inline', () => {
    const src = readFileSync(resolve(process.cwd(), 'src/components/FitsWorkspace.ts'), 'utf8');
    assert.match(src, /projectNestedVolume2DOffThread\(/);
    assert.doesNotMatch(src, /computeNestedVolumeProjection2D\(/);
  });
});

describe('Issue #1497: 2D Canvas zoom, pan, footprint compositing, and no new toolbar button', () => {
  const mapRect = { x: 20, y: 30, w: 400, h: 400 };

  it('zoomMap2DViewportAt keeps the point under the cursor fixed and clamps cleanly', () => {
    const cursorX = 120; // 0.25 across mapRect
    const cursorY = 330; // 0.75 down mapRect
    const vp1 = zoomMap2DViewportAt(DEFAULT_MAP_2D_VIEWPORT, mapRect, cursorX, cursorY, 4, 256);
    assert.equal(vp1.zoom, 4);
    const view1 = computeViewMapRect(mapRect, vp1);
    const nxAfter = (cursorX - view1.x) / view1.w;
    const nyAfter = (cursorY - view1.y) / view1.h;
    assert.ok(Math.abs(nxAfter - 0.25) < 1e-9);
    assert.ok(Math.abs(nyAfter - 0.75) < 1e-9);

    // Zooming back out below 1 clamps to DEFAULT_MAP_2D_VIEWPORT (zoom=1, center=0.5,0.5)
    const vpReset = zoomMap2DViewportAt(vp1, mapRect, cursorX, cursorY, 0.1, 256);
    assert.deepEqual(vpReset, DEFAULT_MAP_2D_VIEWPORT);
  });

  it('panMap2DViewportBy pans smoothly and clamps strictly within [0, 1] map bounds', () => {
    const zoomed = clampMap2DViewport({ zoom: 4, centerX: 0.5, centerY: 0.5 }, 256);
    const panned = panMap2DViewportBy(zoomed, mapRect, -160, 80, 256);
    // viewW = 1600, so dx = -160 -> centerX += 0.1; dy = +80 -> centerY -= 0.05
    assert.ok(Math.abs(panned.centerX - 0.6) < 1e-9);
    assert.ok(Math.abs(panned.centerY - 0.45) < 1e-9);

    // Extreme pan clamps to [0.5/zoom, 1 - 0.5/zoom] = [0.125, 0.875]
    const clamped = panMap2DViewportBy(zoomed, mapRect, -10000, 10000, 256);
    assert.equal(clamped.centerX, 0.875);
    assert.equal(clamped.centerY, 0.125);
  });

  it('computeFootprintRect places Lk centered within viewMapRect at exact H_k / H_0 scale', () => {
    const view = computeViewMapRect(mapRect, { zoom: 4, centerX: 0.5, centerY: 0.5 });
    // L1 has H_1 = 100, H_0 = 400 -> 1/4 of view (which at 4x zoom fills mapRect exactly!)
    const l1Rect = computeFootprintRect(view, 100, 400);
    assert.ok(Math.abs(l1Rect.x - mapRect.x) < 1e-9);
    assert.ok(Math.abs(l1Rect.y - mapRect.y) < 1e-9);
    assert.ok(Math.abs(l1Rect.w - mapRect.w) < 1e-9);
    assert.ok(Math.abs(l1Rect.h - mapRect.h) < 1e-9);

    // L2 has H_2 = 25, H_0 = 400 -> 1/16 of view (100x100 centered inside 400x400 mapRect)
    const l2Rect = computeFootprintRect(view, 25, 400);
    assert.ok(Math.abs(l2Rect.w - 100) < 1e-9);
    assert.ok(Math.abs(l2Rect.h - 100) < 1e-9);
    assert.ok(Math.abs(l2Rect.x - (mapRect.x + 150)) < 1e-9);
    assert.ok(Math.abs(l2Rect.y - (mapRect.y + 150)) < 1e-9);
  });

  it('adds wheel/pinch/double-click zoom with zero new toolbar buttons in FitsWorkspace', () => {
    const src = readFileSync(resolve(process.cwd(), 'src/components/FitsWorkspace.ts'), 'utf8');
    // Verify gesture wiring
    assert.match(src, /canvas\.addEventListener\('wheel', onWheel, \{ passive: false \}\)/);
    assert.match(src, /canvas\.addEventListener\('dblclick', onDblClick\)/);
    assert.match(src, /touch-action:\s*none/);
    // Verify no zoom/reset button was added to the header actions
    const actionsBlock = src.match(/<div class="cgs-fits-actions">[\s\S]*?<\/div>\s*<\/div>/)?.[0] ?? '';
    assert.ok(actionsBlock.length > 0);
    assert.doesNotMatch(actionsBlock, /zoom|reset-view|fov/i);
  });
});
