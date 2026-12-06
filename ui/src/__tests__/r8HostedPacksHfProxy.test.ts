import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import {
  clearClientDatasetCache,
  decodeTngsBinary,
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
});
