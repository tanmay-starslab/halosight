import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import {
  clearClientDatasetCache,
  decodePackfileVolumeBytes,
  decodeTngsBinary,
  deriveHostedProvenance,
  fetchVolumeCube,
  hostedLibraryIonModel,
  initDesktopBackend,
  maybeGunzipArrayBuffer,
  toServerAssetUrl,
  TNGS_REGISTRY_KEYS,
} from '../api/coreClient';
import {
  clearHostedVizManifestCache,
  fetchHostedGasCube,
  gasAtlasToRaw,
  gunzipIfNeeded,
} from '../lib/hostedVizCube';
import { computeVolumeProjection2D } from '../lib/volume2dProjection';
import { CATALOG_OBJECTS } from '../data/catalog';

function buildTngsV2Buffer(ions: readonly string[]): ArrayBuffer {
  const n = 4;
  const headerSize = 16;
  const lineSize = 40 + n * 2;
  const buf = new ArrayBuffer(headerSize + ions.length * lineSize);
  const dv = new DataView(buf);
  const u8 = new Uint8Array(buf);
  u8.set([0x54, 0x4e, 0x47, 0x53, 2, ions.length, 0, 0], 0);
  dv.setFloat64(8, 12.5, true);
  let off = 16;
  for (const ion of ions) {
    for (let i = 0; i < Math.min(8, ion.length); i++) u8[off + i] = ion.charCodeAt(i);
    dv.setUint32(off + 8, n, true);
    dv.setFloat64(off + 16, -50, true);
    dv.setFloat64(off + 24, 1, true);
    dv.setFloat64(off + 32, 1215.67, true);
    off += 40;
    for (let i = 0; i < n; i++) {
      dv.setUint16(off + i * 2, 65535, true);
    }
    off += n * 2;
  }
  return buf;
}

function buildTngsV1Buffer(n: number, rest: number): ArrayBuffer {
  const lineSize = 36 + n * 2;
  const buf = new ArrayBuffer(8 + 3 * lineSize);
  const dv = new DataView(buf);
  const u8 = new Uint8Array(buf);
  u8.set([0x54, 0x4e, 0x47, 0x53, 1, 3, 0, 0], 0);
  let off = 8;
  for (let l = 0; l < 3; l++) {
    dv.setUint32(off, n, true);
    dv.setFloat64(off + 4, 1031.9, true);
    dv.setFloat64(off + 12, 0.01, true);
    dv.setFloat64(off + 20, rest, true);
    dv.setFloat64(off + 28, 0, true);
    off += 36;
    for (let i = 0; i < n; i++) dv.setUint16(off + i * 2, 65535, true);
    off += n * 2;
  }
  return buf;
}

describe('Issue #1729: Hosted packs & HF proxy security/reliability fixes', () => {
  it('toServerAssetUrl never leaks desktopAuthToken into /api/hf-cache query strings', async () => {
    const g = globalThis as unknown as { window?: Record<string, unknown> };
    const prevWin = g.window;
    try {
      g.window = {
        __TAURI_INTERNALS__: {
          invoke: async (cmd: string) =>
            cmd === 'get_backend_config'
              ? { port: 49155, token: 'secret-desktop-tok-1729' }
              : null,
        },
        fetch: globalThis.fetch,
      };
      await initDesktopBackend();
      const hfUrl = 'https://huggingface.co/datasets/tanmay-starslab/cgm-atlas/resolve/main/catalog.json';
      const resolved = toServerAssetUrl(hfUrl);
      assert.ok(resolved.includes('/api/hf-cache?url='));
      assert.equal(
        resolved.includes('token='),
        false,
        `must not leak token into /api/hf-cache URL: ${resolved}`,
      );
    } finally {
      g.window = prevWin;
    }
  });

  it('cgs-hf-cache.js scrubs ?token= via history.replaceState, honors preferLocalPacks, and hooks Web Worker self.fetch', async () => {
    const repoRoot = resolve(process.cwd(), '..');
    const hfCacheJs = readFileSync(resolve(repoRoot, 'portals/shared/js/cgs-hf-cache.js'), 'utf8');

    // 1. Browser window: scrubs ?token= and honors cgs.offline.preferLocalPacks=false
    let replacedUrl = '';
    const winCalls: Array<{ url: string; auth: string | null; custom: string | null }> = [];
    const sandboxWin: Record<string, unknown> = {
      location: {
        href: 'http://127.0.0.1:49152/portals/cgm/index.html?load=1&token=live-portal-tok#view',
        origin: 'http://127.0.0.1:49152',
        search: '?load=1&token=live-portal-tok',
      },
      history: {
        state: { k: 1 },
        replaceState: (_state: unknown, _title: string, url: string) => {
          replacedUrl = url;
        },
      },
      fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
        winCalls.push({
          url,
          auth: headers.get('Authorization'),
          custom: headers.get('X-Custom-Header'),
        });
        return new Response('{}', { status: 200 });
      },
    };
    const fakeStorage = {
      getItem: (k: string) => (k === 'cgs.offline.preferLocalPacks' ? 'false' : null),
    };
    new Function('window', 'localStorage', hfCacheJs)(sandboxWin, fakeStorage);
    assert.equal(replacedUrl, '/portals/cgm/index.html?load=1#view');
    await (sandboxWin.fetch as typeof fetch)(
      'https://huggingface.co/datasets/tanmay-starslab/cgm-atlas/resolve/main/catalog.json',
    );
    await (sandboxWin.fetch as typeof fetch)(
      new URL('https://huggingface.co/datasets/tanmay-starslab/cgm-atlas/resolve/main/cube.bin'),
    );
    await (sandboxWin.fetch as typeof fetch)(
      new Request('https://huggingface.co/datasets/tanmay-starslab/cgm-atlas/resolve/main/req.bin', {
        headers: { 'X-Custom-Header': 'kept' },
      }),
    );
    assert.equal(winCalls.length, 3);
    assert.match(winCalls[0].url, /\/api\/hf-cache\?url=/);
    assert.match(winCalls[0].url, /prefer_local=0/);
    assert.equal(winCalls[0].auth, 'Bearer live-portal-tok');
    assert.match(winCalls[1].url, /\/api\/hf-cache\?url=.*cube\.bin/);
    assert.equal(winCalls[1].auth, 'Bearer live-portal-tok');
    assert.match(winCalls[2].url, /\/api\/hf-cache\?url=.*req\.bin/);
    assert.equal(winCalls[2].auth, 'Bearer live-portal-tok');
    assert.equal(winCalls[2].custom, 'kept');

    // 1b. Restricted localStorage throwing SecurityError falls back to prefer_local=1
    const restrictedCalls: string[] = [];
    const restrictedWin: Record<string, unknown> = {
      __CGS_PORTAL_TOKEN__: 'restricted-tok',
      location: {
        href: 'http://127.0.0.1:49152/portals/cgm/index.html',
        origin: 'http://127.0.0.1:49152',
        search: '',
      },
      fetch: async (input: RequestInfo | URL) => {
        restrictedCalls.push(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url);
        return new Response('{}', { status: 200 });
      },
    };
    const throwingStorage = {
      getItem: () => {
        throw new DOMException('Blocked', 'SecurityError');
      },
    };
    new Function('window', 'localStorage', hfCacheJs)(restrictedWin, throwingStorage);
    await (restrictedWin.fetch as typeof fetch)(
      'https://huggingface.co/datasets/tanmay-starslab/cgm-atlas/resolve/main/fallback.json',
    );
    assert.equal(restrictedCalls.length, 1);
    assert.match(restrictedCalls[0], /prefer_local=1/);

    // 2. Web Worker context (window === undefined, self defined)
    const workerCalls: Array<{ url: string; auth: string | null }> = [];
    const sandboxSelf: Record<string, unknown> = {
      __CGS_PORTAL_TOKEN__: 'worker-tok',
      location: {
        href: 'http://127.0.0.1:49152/portals/cgm/js/decode_worker.js',
        origin: 'http://127.0.0.1:49152',
        search: '',
      },
      fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
        workerCalls.push({ url, auth: headers.get('Authorization') });
        return new Response('{}', { status: 200 });
      },
    };
    new Function('window', 'self', hfCacheJs)(undefined, sandboxSelf);
    await (sandboxSelf.fetch as typeof fetch)(
      'https://huggingface.co/datasets/tanmay-starslab/cgm-atlas/resolve/main/s/sl0.bin',
    );
    assert.equal(workerCalls.length, 1);
    assert.match(workerCalls[0].url, /\/api\/hf-cache\?url=/);
    assert.equal(workerCalls[0].auth, 'Bearer worker-tok');
  });

  it('gzip helpers enforce byte cap and reject oversized payloads early', async () => {
    const payload = new Uint8Array(4096);
    payload.fill(0x41);
    const compressedStream = new Blob([payload]).stream().pipeThrough(new CompressionStream('gzip'));
    const gzArrayBuf = await new Response(compressedStream).arrayBuffer();
    await assert.rejects(
      () => maybeGunzipArrayBuffer(gzArrayBuf, 512),
      /exceeds limit/i,
    );
    await assert.rejects(
      () => gunzipIfNeeded(new Uint8Array(gzArrayBuf), 512),
      /exceeds limit/i,
    );
    const ok = await maybeGunzipArrayBuffer(gzArrayBuf, 8192);
    assert.equal(ok.byteLength, 4096);
  });

  it('TNGS v2 decodes 12-line binary with 2-ion subset and TNGS v1 rejects rest=0 or n=0', async () => {
    const v2Buf = buildTngsV2Buffer(TNGS_REGISTRY_KEYS);
    const decoded = await decodeTngsBinary(v2Buf, ['HI', 'OVI']);
    assert.equal(Object.keys(decoded.lines).length, 2);
    assert.equal(decoded.skipped.length, 10);

    await assert.rejects(() => decodeTngsBinary(buildTngsV1Buffer(4, 0)), /non-positive rest/i);
    await assert.rejects(() => decodeTngsBinary(buildTngsV1Buffer(0, 1031.9)), /outside 1\.\./i);
  });

  it('gasAtlasToRaw supports n=64 (1 part), fetchHostedGasCube validates n/bounds, and AbortSignal cancels loadManifest', async () => {
    // 1. n=64 -> 1 part of (16*64) x (4*64) RGBA
    const n = 64;
    const part = new Uint8Array(16 * n * 4 * n * 4);
    part[0] = 123;
    const raw = gasAtlasToRaw([part], n);
    assert.equal(raw.length, n * n * n);
    assert.equal(raw[0], 123);

    // 2. fetchHostedGasCube rejects n=0 and non-finite vmin, and respects AbortSignal
    clearHostedVizManifestCache();
    clearClientDatasetCache();
    const origFetch = globalThis.fetch;
    try {
      const baseObj = {
        ...CATALOG_OBJECTS[0],
        vizBaseUrl: 'https://huggingface.co/datasets/tanmay-starslab/test/resolve/main/',
        vizManifestUrl: 'https://huggingface.co/datasets/tanmay-starslab/test/resolve/main/manifest_bad_n.json',
      };
      globalThis.fetch = (async () =>
        new Response(
          JSON.stringify({
            schema: 'tng50-viz/2',
            frame: { rows: [[1, 0, 0], [0, 1, 0], [0, 0, 1]] },
            levels: { L0: { half_kpc: 100, n: 0, voxel_kpc: 1 } },
            gas: {
              levels: ['L0'],
              fields: { nH: { cubes: { L0: { vmin: -6, vmax: 0, raw_bytes: 0, gz: { path: 'a.gz' } } } } },
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )) as typeof fetch;
      await assert.rejects(
        () => fetchHostedGasCube(baseObj, 'nH', new AbortController().signal),
        /invalid dimension/i,
      );

      clearHostedVizManifestCache();
      globalThis.fetch = (async () =>
        new Response(
          JSON.stringify({
            schema: 'tng50-viz/2',
            frame: { rows: [[1, 0, 0], [0, 1, 0], [0, 0, 1]] },
            levels: { L0: { half_kpc: 100, n: 4, voxel_kpc: 25 } },
            gas: {
              levels: ['L0'],
              fields: { nH: { cubes: { L0: { vmin: null, vmax: 0, raw_bytes: 64, gz: { path: 'a.gz' } } } } },
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )) as typeof fetch;
      await assert.rejects(
        () => fetchHostedGasCube(baseObj, 'nH', new AbortController().signal),
        /non-finite vmin/i,
      );

      // 3. AbortSignal cancels loadManifest
      clearHostedVizManifestCache();
      let receivedSignal: AbortSignal | undefined;
      const ac = new AbortController();
      globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
        receivedSignal = init?.signal ?? undefined;
        return await new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            const err = new Error('Aborted');
            err.name = 'AbortError';
            reject(err);
          });
        });
      }) as typeof fetch;
      const p = fetchHostedGasCube(baseObj, 'nH', ac.signal);
      ac.abort();
      await assert.rejects(() => p, /Aborted/i);
      assert.ok(receivedSignal?.aborted, 'AbortSignal must be forwarded to loadManifest fetch');
    } finally {
      globalThis.fetch = origFetch;
      clearHostedVizManifestCache();
    }
  });

  it('decodePackfileVolumeBytes supports non-cubic [nx,ny,nz], 1x1x1 cubes, and consistent f32/f64 normalization (Finding 2)', async () => {
    // 1. Non-cubic 2x3x1 u8 pack
    const u8Bytes = new Uint8Array([0, 51, 102, 153, 204, 255]);
    const nonCubicU8 = decodePackfileVolumeBytes(u8Bytes.buffer, '2x3x1', 'u8');
    assert.ok(nonCubicU8);
    assert.deepEqual(nonCubicU8.dims, [2, 3, 1]);
    assert.equal(nonCubicU8.data.length, 6);
    assert.ok(Math.abs(nonCubicU8.data[5] - 1) < 1e-6);

    // 2. 1x1x1 f32 pack normalized consistently with [minVal, maxVal]
    const oneF32Buf = new ArrayBuffer(4);
    new DataView(oneF32Buf).setFloat32(0, -4.5, true);
    const oneF32 = decodePackfileVolumeBytes(oneF32Buf, '1x1x1', 'f32');
    assert.ok(oneF32);
    assert.deepEqual(oneF32.dims, [1, 1, 1]);
    assert.equal(oneF32.data[0], 0);
    assert.equal(oneF32.minVal, -4.5);

    // 3. Non-cubic 2x2x1 f64 normalized into [0, 1] with exact finite bounds
    const f64Buf = new ArrayBuffer(4 * 8);
    const f64Dv = new DataView(f64Buf);
    [-6, -4, -2, 0].forEach((v, i) => f64Dv.setFloat64(i * 8, v, true));
    const f64Dec = decodePackfileVolumeBytes(f64Buf, '2x2x1', 'f64');
    assert.ok(f64Dec);
    assert.deepEqual(f64Dec.dims, [2, 2, 1]);
    assert.equal(f64Dec.minVal, -6);
    assert.equal(f64Dec.maxVal, 0);
    assert.equal(f64Dec.data[0], 0);
    assert.ok(Math.abs(f64Dec.data[1] - 1 / 3) < 1e-6);
    assert.equal(f64Dec.data[3], 1);

    // 4. Rejects malformed dims
    assert.equal(decodePackfileVolumeBytes(u8Bytes.buffer, '2x3x1abc', 'u8'), null);
    assert.equal(decodePackfileVolumeBytes(u8Bytes.buffer, '0x3x1', 'u8'), null);

    // 5. fetchVolumeCube accepts 1x1x1 / non-cubic packfile entry and preserves decoded f32 bounds
    const origFetch = globalThis.fetch;
    try {
      const obj = CATALOG_OBJECTS[0];
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const u = String(input);
        if (u.includes('/api/packfile/status')) {
          return new Response(
            JSON.stringify({
              offline_ready: true,
              files: [{ filename: 'noncubic.cgs-pack', valid: true, entry_count: 1, entries: [{ object_id: obj.id, level: 2, field: 'nH' }] }],
            }),
          );
        }
        if (u.includes('/api/packfile/entry')) {
          return new Response(f64Buf, {
            status: 200,
            headers: {
              'content-type': 'application/octet-stream',
              'x-cgs-pack-dims': '2x2x1',
              'x-cgs-pack-dtype': 'f64',
            },
          });
        }
        return new Response('', { status: 404 });
      }) as typeof fetch;
      const cube = await fetchVolumeCube({
        engineMode: 'hf-cloud',
        object: obj,
        field: 'nH',
        center: [0, 0, 0],
        halfExtent: 100,
        lodLevel: 2,
      });
      assert.deepEqual(cube.dims, [2, 2, 1]);
      assert.equal(cube.minVal, -6);
      assert.equal(cube.maxVal, 0);
      assert.equal(cube.data[0], 0);
      assert.equal(cube.data[3], 1);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('rejects TNGS v2 rest <= 0, TNGS v1 du underflow / u0 overflow, aligns empty keys, and derives provenance (Finding 4)', async () => {
    // 1. TNGS v2 rest <= 0 rejected in coreClient & portals/shared/js/fit.js
    const v2BadRest = buildTngsV2Buffer(['HI']);
    new DataView(v2BadRest).setFloat64(16 + 32, 0, true);
    await assert.rejects(() => decodeTngsBinary(v2BadRest), /non-positive rest/i);

    const v2NegRest = buildTngsV2Buffer(['HI']);
    new DataView(v2NegRest).setFloat64(16 + 32, -1215.67, true);
    await assert.rejects(() => decodeTngsBinary(v2NegRest), /non-positive rest/i);

    // 2. TNGS v1 du underflow (du == 0) & u0 overflow (u0 == Infinity) rejected
    const v1Underflow = buildTngsV1Buffer(4, 1e10);
    new DataView(v1Underflow).setFloat64(8 + 12, 1e-320, true); // dlg / rest underflows to 0
    await assert.rejects(() => decodeTngsBinary(v1Underflow), /invalid grid/i);

    const v1Overflow = buildTngsV1Buffer(4, 1e-10);
    new DataView(v1Overflow).setFloat64(8 + 4, 1e308, true); // lam0 / rest overflows to Infinity
    await assert.rejects(() => decodeTngsBinary(v1Overflow), /invalid grid/i);

    // 3. portals/shared/js/fit.js decodeTNGS parity
    const repoRoot = resolve(process.cwd(), '..');
    const fitJsRaw = readFileSync(resolve(repoRoot, 'portals/shared/js/fit.js'), 'utf8');
    const fitModUrl = `data:text/javascript;base64,${Buffer.from(fitJsRaw, 'utf8').toString('base64')}`;
    const fitMod = (await import(fitModUrl)) as { decodeTNGS: (buf: ArrayBuffer, keys?: string[] | null) => { lines: Record<string, unknown> } };
    assert.throws(() => fitMod.decodeTNGS(v2BadRest), /non-positive rest/i);
    assert.throws(() => fitMod.decodeTNGS(v1Underflow), /invalid grid/i);
    assert.throws(() => fitMod.decodeTNGS(v1Overflow), /invalid grid/i);
    const v2Valid = buildTngsV2Buffer(['HI', 'OVI']);
    assert.equal(Object.keys(fitMod.decodeTNGS(v2Valid, []).lines).length, 2);
    assert.equal(Object.keys((await decodeTngsBinary(v2Valid, [])).lines).length, 2);

    // 4. deriveHostedProvenance derives from catalog metadata instead of hardcoding
    const icmProv = deriveHostedProvenance(
      {
        galaxy: { sim: 'TNG-Cluster' },
        generation: { ion_table: 'CLOUDY c17.03 FG11' },
        entries: [],
      },
      '/portals/icm/data/',
    );
    assert.match(icmProv, /TNG-Cluster/);
    assert.match(icmProv, /Bundled Portal/);
    const customProv = deriveHostedProvenance(
      {
        spectra_source: { label: 'SALSA Voronoi' },
        entries: [],
      },
      'https://huggingface.co/datasets/tanmay-starslab/test/resolve/main/',
    );
    assert.equal(customProv, 'SALSA Voronoi (HF SSD)');
  });

  it('labels each library with the ion model its own catalog records', () => {
    const catalog = (scale: string) =>
      JSON.parse(readFileSync(resolve(process.cwd(), `../portals/${scale}/data/catalog.json`), 'utf8'));
    // TNG50 488530 is a Trident library: it must not be called CLOUDY c17.03 / FG11.
    assert.equal(hostedLibraryIonModel(catalog('cgm')), 'Trident HM2012');
    assert.match(hostedLibraryIonModel(catalog('icm')), /^CLOUDY FG11/);
    assert.match(hostedLibraryIonModel(catalog('igm')), /^CLOUDY c17\.03 FG11/);
    // The other CGM catalogs carry `spectra_source` (FIRE-2 m09 and TNG50 613192 as published).
    const published = (source: object, generation: object) =>
      hostedLibraryIonModel({ spectra_source: source, generation, entries: [] } as never);
    assert.equal(published({ source: 'trident', ion_model: 'Trident HM2012' }, { trident: '1.4.2' }), 'Trident HM2012');
    assert.equal(
      published({ source: 'sbi_cgm', ion_model: 'CLOUDY FG11 + Rahmati13 (THOR)' }, { ion_table: 'CLOUDY c17.03 FG11' }),
      'CLOUDY FG11 + Rahmati13 (THOR)',
    );
    assert.equal(hostedLibraryIonModel({ entries: [] }), 'ion model not recorded');
  });

  it('decodePackfileVolumeBytes preserves NaN for non-finite f32/f64 voxels and avoids fabricating [0,1] bounds when empty', () => {
    // 1. f32 with NaN, +Infinity, -Infinity mixed with finite voxels [1, 3]
    const f32Buf = new ArrayBuffer(5 * 4);
    const f32Dv = new DataView(f32Buf);
    f32Dv.setFloat32(0, 1.0, true);
    f32Dv.setFloat32(4, Number.NaN, true);
    f32Dv.setFloat32(8, Number.POSITIVE_INFINITY, true);
    f32Dv.setFloat32(12, Number.NEGATIVE_INFINITY, true);
    f32Dv.setFloat32(16, 3.0, true);
    const decF32 = decodePackfileVolumeBytes(f32Buf, '5x1x1', 'f32');
    assert.ok(decF32);
    assert.equal(decF32.minVal, 1.0);
    assert.equal(decF32.maxVal, 3.0);
    assert.equal(decF32.data[0], 0);
    assert.ok(Number.isNaN(decF32.data[1]), 'NaN voxel must remain NaN, not 0');
    assert.ok(Number.isNaN(decF32.data[2]), '+Infinity voxel must become NaN, not 0');
    assert.ok(Number.isNaN(decF32.data[3]), '-Infinity voxel must become NaN, not 0');
    assert.equal(decF32.data[4], 1);

    // 2. f64 with all non-finite voxels: must preserve NaN and avoid fabricating [0, 1] bounds
    const allNanF64Buf = new ArrayBuffer(4 * 8);
    const f64Dv = new DataView(allNanF64Buf);
    [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.NaN].forEach((v, i) =>
      f64Dv.setFloat64(i * 8, v, true),
    );
    const decAllNan = decodePackfileVolumeBytes(allNanF64Buf, '2x2x1', 'f64');
    assert.ok(decAllNan);
    assert.equal(decAllNan.minVal, undefined);
    assert.equal(decAllNan.maxVal, undefined);
    for (let i = 0; i < 4; i++) {
      assert.ok(Number.isNaN(decAllNan.data[i]));
    }

    // 3. Downstream 2D projection must skip NaN exterior voxels instead of integrating 10^minVal gas
    const f32CubeBuf = new ArrayBuffer(2 * 2 * 2 * 4);
    const cubeDv = new DataView(f32CubeBuf);
    // z=0 column (0,0) = NaN, z=1 column (0,0) = NaN -> empty sightline must yield NaN
    // z=0 column (1,0) = -4.0, z=1 column (1,0) = -2.0 -> finite column
    const cubeVals = [
      Number.NaN, -4.0, -4.0, -4.0,
      Number.NaN, -2.0, -2.0, -2.0,
    ];
    cubeVals.forEach((v, i) => cubeDv.setFloat32(i * 4, v, true));
    const decCube = decodePackfileVolumeBytes(f32CubeBuf, '2x2x2', 'f32');
    assert.ok(decCube);
    const proj = computeVolumeProjection2D(decCube.data, 2, 2, 2, 'xy', 'column', 1.0, [
      decCube.minVal!,
      decCube.maxVal!,
    ]);
    assert.ok(Number.isNaN(proj.values[0]), 'all-NaN sightline must project to NaN, not 10^minVal');
    assert.ok(Number.isFinite(proj.values[1]), 'finite sightline must project to finite column density');
  });
});
