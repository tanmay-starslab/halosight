import assert from 'node:assert/strict';
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';
import { setupDom } from '../test/domHarness';
import {
  KEY,
  installFramePrefs,
  readFrame,
  restoreFrame,
  saveFrame,
} from '../../../portals/shared/js/displayprefs.js';

const REPO_ROOT = resolve(process.cwd(), '..');
const PORTALS_DIR = join(REPO_ROOT, 'portals');

function makeMemoryStorage(initial: Record<string, string> = {}): Storage & { data: Map<string, string> } {
  const data = new Map<string, string>(Object.entries(initial));
  return {
    data,
    get length() {
      return data.size;
    },
    clear() {
      data.clear();
    },
    getItem(k: string) {
      return data.has(k) ? data.get(k)! : null;
    },
    key(i: number) {
      return Array.from(data.keys())[i] ?? null;
    },
    removeItem(k: string) {
      data.delete(k);
    },
    setItem(k: string, v: string) {
      data.set(k, String(v));
    },
  };
}

interface VizloadModule {
  STALL_MS: number;
  HostError: new (message: string, host: string) => Error & { host: string };
  fetchText: (url: string, timeoutMs?: number) => Promise<string>;
  imageData: (blob: Blob) => Promise<Uint8Array | Uint8ClampedArray>;
  decodeAtlas: (blobs: Blob[], n: number, kind: string) => Promise<{ raw: Uint8Array; sha: string }>;
  makeLoader: (opts?: Record<string, unknown>) => {
    load: (
      kind: string,
      key: string | null,
      level: string,
      opts?: Record<string, unknown>,
    ) => Promise<Record<string, unknown>>;
    prune: () => Promise<number>;
  };
  packVelocityOffThread: (qx: unknown, qy: unknown, qz: unknown) => Promise<Uint8Array>;
}

let tempDirSeq = 0;
async function loadFreshVizload(): Promise<{ mod: VizloadModule; cleanup: () => void }> {
  const dir = mkdtempSync(join(tmpdir(), `vizload-hardening-${++tempDirSeq}-`));
  copyFileSync(join(PORTALS_DIR, 'shared/js/vizload.js'), join(dir, 'vizload.js'));
  copyFileSync(join(PORTALS_DIR, 'cgm/js/vizdata.js'), join(dir, 'vizdata.js'));
  const url = `${pathToFileURL(join(dir, 'vizload.js')).href}?t=${Date.now()}-${tempDirSeq}`;
  const mod = (await import(url)) as VizloadModule;
  return {
    mod,
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

describe('portals/shared/js/displayprefs.js hardening', () => {
  it('preserves KEY/VERSION exports and round-trips valid prefs while keeping host section', async () => {
    const prefsUrl = pathToFileURL(join(PORTALS_DIR, 'shared/js/displayprefs.js')).href;
    const prefsMod = (await import(prefsUrl)) as { VERSION: number };
    assert.equal(KEY, 'cgs.display.v1');
    assert.equal(prefsMod.VERSION, 1);
    const storage = makeMemoryStorage({
      [KEY]: JSON.stringify({ v: 1, host: { layers: { starMix: 0.25 } }, frame: { cmap: 'ice' } }),
    });
    assert.equal(saveFrame('op', 0.6, storage), true);
    assert.deepEqual(readFrame(storage), { cmap: 'ice', op: 0.6 });
    const raw = JSON.parse(storage.getItem(KEY)!);
    assert.deepEqual(raw.host, { layers: { starMix: 0.25 } });
  });

  it('rejects malformed, prototype-inherited, and polluted storage payloads', () => {
    const lt = String.fromCharCode(60);
    const badPayloads = [
      '',
      '{not-json',
      '[]',
      JSON.stringify({ v: 1, frame: ['bad'] }),
      JSON.stringify({ v: 2, frame: { cmap: 'ice' } }),
      JSON.stringify({ frame: { cmap: 'ice' } }),
      JSON.stringify({ v: 1, frame: null }),
    ];
    for (const payload of badPayloads) {
      const storage = makeMemoryStorage({ [KEY]: payload });
      assert.deepEqual(readFrame(storage), {});
    }

    const polluted = `{"v":1,"__proto__":{"evil":true},"frame":{"__proto__":{"p":1},"constructor":{"c":1},"prototype":{"pr":1},"cmap":"${lt}script${String.fromCharCode(62)}x","op":0.4}}`;
    const storage = makeMemoryStorage({ [KEY]: polluted });
    const frame = readFrame(storage);
    assert.equal(Object.prototype.hasOwnProperty.call(frame, '__proto__'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(frame, 'constructor'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(frame, 'prototype'), false);
    assert.equal(frame.op, 0.4);
    assert.equal(saveFrame('gasmix', 0.7, storage), true);
    const savedRaw = storage.getItem(KEY)!;
    assert.equal(savedRaw.includes('"evil"'), false);
    assert.equal(savedRaw.includes('"__proto__"'), false);
    assert.equal(savedRaw.includes('"constructor"'), false);
    assert.equal(savedRaw.includes('"prototype"'), false);
  });

  it('rejects invalid keys, non-finite numbers, and unavailable or primitive storage', () => {
    const storage = makeMemoryStorage();
    for (const badKey of ['', '__proto__', 'constructor', 'prototype', 42 as unknown as string]) {
      assert.equal(saveFrame(badKey, 1, storage), false);
    }
    for (const badVal of [Number.NaN, Infinity, -Infinity, undefined, () => 1, Symbol('x')]) {
      assert.equal(saveFrame('op', badVal, storage), false);
    }
    assert.equal(storage.getItem(KEY), null);

    const readOnlyStorage = { getItem: () => null } as unknown as Storage;
    assert.deepEqual(readFrame(readOnlyStorage), {});
    assert.equal(saveFrame('op', 0.5, readOnlyStorage), false);

    const nonStringStorage = { getItem: () => 123, setItem: () => {} } as unknown as Storage;
    assert.deepEqual(readFrame(nonStringStorage), {});

    const throwingStorage = {
      getItem() {
        throw new Error('blocked');
      },
      setItem() {
        throw new Error('quota');
      },
    } as unknown as Storage;
    assert.deepEqual(readFrame(throwingStorage), {});
    assert.equal(saveFrame('op', 0.5, throwingStorage), false);

    assert.deepEqual(readFrame(false as unknown as Storage), {});
    assert.equal(saveFrame('op', 0.5, 42 as unknown as Storage), false);
    assert.deepEqual(readFrame(undefined), {});
    assert.equal(saveFrame('op', 0.5, undefined), false);
  });

  it('handles missing DOM, empty or inverted range bounds, disabled options, and XSS-like strings safely', () => {
    const lt = String.fromCharCode(60);
    const gt = String.fromCharCode(62);
    const xssCmap = `${lt}script${gt}alert(1)${lt}/script${gt}`;

    assert.doesNotThrow(() => restoreFrame(null as unknown as Document));
    assert.doesNotThrow(() => restoreFrame({} as Document));
    const noopOff = installFramePrefs(null as unknown as Document, null as unknown as Record<string, never>);
    assert.doesNotThrow(() => noopOff());

    const dom = setupDom();
    try {
      document.body.innerHTML = [
        '<select id="v3-cmap"><option value="tng_dusk">tng_dusk</option><option value="ice" disabled>ice</option></select>',
        '<input id="v3-op" type="range" value="">',
        '<input id="v3-gasmix" type="range" min="0" max="1" value="">',
        '<input type="radio" name="v3-mode" value="volume" checked>',
      ].join('');
      const events: string[] = [];
      document.addEventListener('input', (e) => events.push(`input:${(e.target as HTMLElement).id}`));
      document.addEventListener('change', (e) => events.push(`change:${(e.target as HTMLElement).id}`));

      const storage = makeMemoryStorage({
        [KEY]: JSON.stringify({ v: 1, frame: { cmap: xssCmap, op: 0.75, gasmix: 0 } }),
      });
      restoreFrame(document, storage);

      const cmap = document.getElementById('v3-cmap') as HTMLSelectElement;
      const op = document.getElementById('v3-op') as HTMLInputElement;
      const gasmix = document.getElementById('v3-gasmix') as HTMLInputElement;
      assert.equal(cmap.value, 'tng_dusk', 'unlisted / script-like cmap must be rejected');
      assert.equal(op.value, '0.75', 'empty min/max must not clamp positive value to 0');
      assert.equal(gasmix.value, '0', 'empty el.value must still restore saved 0 and fire input');
      assert.deepEqual(events, ['input:v3-op', 'input:v3-gasmix']);

      // Direct stub element verifies inverted min/max clamping independently of HTML range coercion
      const stubEvents: string[] = [];
      const stubEl = {
        min: '1',
        max: '0',
        value: '0.9',
        disabled: false,
        dispatchEvent(ev: Event) {
          stubEvents.push(ev.type);
          return true;
        },
      };
      const stubDoc = {
        querySelectorAll: () => [],
        getElementById: (id: string) => (id === 'v3-gasmix' ? stubEl : null),
      } as unknown as Document;
      restoreFrame(stubDoc, makeMemoryStorage({ [KEY]: JSON.stringify({ v: 1, frame: { gasmix: 0.4 } }) }));
      assert.equal(stubEl.value, '0.4', 'inverted min/max must clamp across [min, max]');
      assert.deepEqual(stubEvents, ['input']);

      saveFrame('cmap', 'ice', storage);
      restoreFrame(document, storage);
      assert.equal(cmap.value, 'tng_dusk', 'disabled option must be skipped');

      // Use a mock target/doc to test blank and non-finite numeric values without HTML range midpoint coercion
      const listeners = new Map<string, Array<(ev: unknown) => void>>();
      const mockDoc = {
        addEventListener(type: string, fn: (ev: unknown) => void) {
          const list = listeners.get(type) ?? [];
          list.push(fn);
          listeners.set(type, list);
        },
        removeEventListener(type: string, fn: (ev: unknown) => void) {
          const list = listeners.get(type) ?? [];
          listeners.set(
            type,
            list.filter((item) => item !== fn),
          );
        },
      } as unknown as Document;
      const mockOff = installFramePrefs(mockDoc, { storage, assumeTrusted: true });
      for (const bad of ['', '   ', 'abc', 'NaN']) {
        for (const fn of listeners.get('input') ?? []) {
          fn({ isTrusted: true, type: 'input', target: { id: 'v3-op', value: bad, disabled: false } });
        }
      }
      assert.equal(readFrame(storage).op, 0.75, 'blank/non-finite numeric values must not overwrite saved pref');
      for (const fn of listeners.get('input') ?? []) {
        fn({ isTrusted: true, type: 'input', target: { id: 'v3-op', value: '0.2', disabled: true } });
      }
      assert.equal(readFrame(storage).op, 0.75, 'disabled control events must not overwrite saved pref');
      mockOff();
      assert.equal((listeners.get('input') ?? []).length, 0);
      assert.equal((listeners.get('change') ?? []).length, 0);

      const off = installFramePrefs(document, { storage, assumeTrusted: true });
      const fakeProto = document.createElement('input');
      fakeProto.id = 'toString';
      fakeProto.value = 'bad';
      document.body.appendChild(fakeProto);
      fakeProto.dispatchEvent(new Event('change', { bubbles: true }));
      assert.equal(Object.prototype.hasOwnProperty.call(readFrame(storage), 'toString'), false);

      off();
    } finally {
      dom.teardown();
    }
  });
});

describe('portals/shared/js/ionTips.js hardening', () => {
  it('exports a frozen null-prototype map covering all 12 ION_KEYS with clean UI text', async () => {
    const tipsUrl = pathToFileURL(join(PORTALS_DIR, 'shared/js/ionTips.js')).href;
    const vizdataUrl = pathToFileURL(join(PORTALS_DIR, 'cgm/js/vizdata.js')).href;
    const { ION_TIPS } = (await import(tipsUrl)) as { ION_TIPS: Record<string, unknown> };
    const { ION_KEYS } = (await import(vizdataUrl)) as { ION_KEYS: string[] };

    assert.equal(Object.isFrozen(ION_TIPS), true);
    assert.equal(Object.getPrototypeOf(ION_TIPS), null);
    assert.equal(ION_TIPS.__proto__, undefined);
    assert.equal(ION_TIPS.constructor, undefined);
    assert.equal(ION_TIPS.toString, undefined);
    assert.equal(ION_TIPS.hasOwnProperty, undefined);
    assert.deepEqual(Object.keys(ION_TIPS), ION_KEYS);

    const emojiRe = /\p{Extended_Pictographic}/u;
    for (const key of ION_KEYS) {
      const tip = ION_TIPS[key];
      assert.equal(typeof tip, 'string', `${key} tip must be a string`);
      const text = tip as string;
      assert.ok(text.trim().length > 0, `${key} tip must be non-empty`);
      assert.equal(text.includes(String.fromCharCode(60)), false, `${key} tip must not contain angle brackets`);
      assert.equal(text.includes(String.fromCharCode(62)), false, `${key} tip must not contain angle brackets`);
      assert.equal(text.includes('\u00b7'), false, `${key} tip must not contain middle dot`);
      assert.equal(text.includes('\u2022'), false, `${key} tip must not contain bullet`);
      assert.equal(text.includes('|'), false, `${key} tip must not contain pipe separator`);
      assert.equal(emojiRe.test(text), false, `${key} tip must not contain emoji`);
    }

    assert.throws(() => {
      (ION_TIPS as Record<string, string>).HI = 'mutated';
    }, TypeError);
  });
});

describe('portals/shared/js/vizload.js hardening', () => {
  it('validates URLs, timeouts, missing fetch, aborted streams, and throwing onBytes callbacks', async () => {
    const { mod, cleanup } = await loadFreshVizload();
    const origFetch = globalThis.fetch;
    let fetchCalls = 0;
    try {
      assert.equal(mod.STALL_MS, 20000);
      const hostErr = new mod.HostError('unreachable', 'example.org');
      assert.equal(hostErr instanceof Error, true);
      assert.equal(hostErr.name, 'HostError');
      assert.equal(hostErr.host, 'example.org');

      globalThis.fetch = (async () => {
        fetchCalls++;
        return new Response('ok', { status: 200 });
      }) as typeof fetch;

      for (const badUrl of [
        '',
        '   ',
        'javascript:alert(1)',
        'data:text/plain,hi',
        'file:///etc/passwd',
        'https://example.org/a\nb',
        null as unknown as string,
      ]) {
        await assert.rejects(() => mod.fetchText(badUrl), /unsafe or invalid URL/);
      }
      assert.equal(fetchCalls, 0, 'unsafe URLs must be rejected before calling fetch');

      const txt = await mod.fetchText('https://example.org/manifest.json', Number.NaN);
      assert.equal(txt, 'ok');
      assert.equal(fetchCalls, 1);

      // Missing fetch fails deterministically as a network error
      (globalThis as Record<string, unknown>).fetch = undefined;
      await assert.rejects(() => mod.fetchText('https://example.org/offline.json'), /fetch unavailable/);

      // Aborted stream where cancel() resolves done:true must not return a truncated Blob
      const ac = new AbortController();
      globalThis.fetch = (async () => {
        const stream = new ReadableStream({
          pull(controller) {
            controller.enqueue(new Uint8Array([1, 2, 3]));
            ac.abort();
            controller.close();
          },
        });
        return new Response(stream, { status: 200, headers: { 'Content-Type': 'application/octet-stream' } });
      }) as typeof fetch;
      const loader = mod.makeLoader({
        manifest: {
          levels: { L0: { n: 1 } },
          gas: { fields: { nH: { cubes: { L0: { raw_bytes: 1, gz: { path: 'gas/L0/nH.u8.gz' } } } } } },
        },
        base: 'https://example.org/',
        cache: false,
      });
      await assert.rejects(
        () => loader.load('gas', 'nH', 'L0', { signal: ac.signal, onBytes: () => { throw new Error('observer boom'); } }),
        /cancelled/,
      );
    } finally {
      globalThis.fetch = origFetch;
      cleanup();
    }
  });

  it('cancels queued network requests immediately on abort without stalling slots', async () => {
    const { mod, cleanup } = await loadFreshVizload();
    const origFetch = globalThis.fetch;
    const resolvers: Array<() => void> = [];
    const seenUrls: string[] = [];
    try {
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const u = String(input);
        seenUrls.push(u);
        await new Promise<void>((resolve) => resolvers.push(resolve));
        return new Response('done', { status: 200 });
      }) as typeof fetch;

      const active = [0, 1, 2, 3].map((i) => mod.fetchText(`https://example.org/active-${i}`));
      const queuedAbort = new AbortController();
      const loader = mod.makeLoader({
        manifest: {
          levels: { L0: { n: 1 } },
          gas: { fields: { nH: { cubes: { L0: { raw_bytes: 1, gz: { path: 'gas/L0/nH.u8.gz' } } } } } },
        },
        base: 'https://example.org/queued/',
        cache: false,
      });
      const queued = loader.load('gas', 'nH', 'L0', { signal: queuedAbort.signal, prio: Number.NaN });
      await Promise.resolve();
      queuedAbort.abort();
      await assert.rejects(() => queued, /cancelled/);

      for (const r of resolvers) r();
      const res = await Promise.all(active);
      assert.deepEqual(res, ['done', 'done', 'done', 'done']);
      assert.equal(seenUrls.some((u) => u.includes('/queued/')), false, 'cancelled waiter must never invoke fetch');
    } finally {
      for (const r of resolvers) r();
      globalThis.fetch = origFetch;
      cleanup();
    }
  });

  it('hardens imageData and decodeAtlas against missing APIs and invalid dimensions while closing bitmaps', async () => {
    const { mod, cleanup } = await loadFreshVizload();
    const g = globalThis as Record<string, unknown>;
    const origCreateImageBitmap = g.createImageBitmap;
    const origOffscreen = g.OffscreenCanvas;
    const origDoc = g.document;
    try {
      g.createImageBitmap = undefined;
      await assert.rejects(() => mod.imageData(new Blob(['x'])), /createImageBitmap unavailable/);

      let closed = 0;
      g.createImageBitmap = async () => ({ width: 0, height: 4, close() { closed++; } });
      await assert.rejects(() => mod.imageData(new Blob(['x'])), RangeError);
      assert.equal(closed, 1, 'bitmap must be closed on invalid dimensions');

      g.createImageBitmap = async () => ({ width: 2, height: 2, close() { closed++; } });
      g.OffscreenCanvas = undefined;
      g.document = undefined;
      await assert.rejects(() => mod.imageData(new Blob(['x'])), /2D canvas unavailable/);
      assert.equal(closed, 2, 'bitmap must be closed when 2D canvas is unavailable');

      await assert.rejects(() => mod.decodeAtlas([], 2, 'gas'), /expected 4 blobs/);
      await assert.rejects(() => mod.decodeAtlas([new Blob(), new Blob(), new Blob(), new Blob()], 0, 'gas'), RangeError);
    } finally {
      g.createImageBitmap = origCreateImageBitmap;
      g.OffscreenCanvas = origOffscreen;
      g.document = origDoc;
      cleanup();
    }
  });

  it('hardens makeLoader options, cache SecurityError, packfile f64 extreme ranges, error dedup, and prune', async () => {
    const { mod, cleanup } = await loadFreshVizload();
    const origFetch = globalThis.fetch;
    const origCachesDesc = Object.getOwnPropertyDescriptor(globalThis, 'caches');
    const origLocDesc = Object.getOwnPropertyDescriptor(globalThis, 'location');
    try {
      // Throwing globalThis.caches getter must fall back to uncached loading cleanly
      Object.defineProperty(globalThis, 'caches', {
        configurable: true,
        get() {
          throw new Error('SecurityError');
        },
      });
      const f64Buf = new ArrayBuffer(8 * 8);
      const dv = new DataView(f64Buf);
      const vals = [-1e308, -5e307, 0, 5e307, 1e308, Number.NaN, Infinity, -Infinity];
      vals.forEach((v, i) => dv.setFloat64(i * 8, v, true));

      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const u = String(input);
        if (u.startsWith('/api/packfile/entry?')) {
          return new Response(f64Buf, { status: 200 });
        }
        return new Response('missing', { status: 404 });
      }) as typeof fetch;

      const packLoader = mod.makeLoader({
        manifest: {
          levels: { L0: { n: 2 } },
          gas: {
            fields: {
              nH: {
                vmin: -1e308,
                vmax: 1e308,
                cubes: { L0: { vmin: -1e308, vmax: 1e308, raw_bytes: 8, gz: { path: 'gas/L0/nH.u8.gz' } } },
              },
            },
          },
        },
        base: 'https://example.org/',
        packfile: {
          entries: [
            { pack: 'bad\0.pack', object_id: 'o1', field: 'nH', level: 0, dims: [2, 2, 2], dtype: 'f64' },
            { pack: 'ok.pack', object_id: 'o1', field: 'nH', level: 0, dims: [2, 2, 2], dtype: 'f64' },
          ],
        },
      });
      const hit = await packLoader.load('gas', 'nH', 'L0');
      assert.equal(hit.format, 'cgspack');
      const data = hit.data as Uint8Array;
      assert.equal(data[0], 1, 'min extreme value maps to 1');
      assert.equal(data[2], 128, 'midpoint across [-1e308, 1e308] must not collapse');
      assert.equal(data[4], 255, 'max extreme value maps to 255');
      assert.equal(data[5], 0, 'NaN maps to 0');
      assert.equal(data[6], 0, 'Infinity maps to 0');
      assert.equal(data[7], 0, '-Infinity maps to 0');

      // "L0abc" must not match level 0 packfile entry; fallback base disabled after all404
      await assert.rejects(() => packLoader.load('gas', 'nH', 'L0abc'), /no nH cube at L0abc/);

      let fallbackCalls = 0;
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const u = String(input);
        if (u.includes('fallback.example')) fallbackCalls++;
        return new Response('missing', { status: 404 });
      }) as typeof fetch;
      const errLoader = mod.makeLoader({
        manifest: {
          levels: { L0: { n: 1 } },
          gas: {
            fields: {
              nH: {
                cubes: {
                  L0: {
                    raw_bytes: 1,
                    webp: { paths: ['p0.webp', 'p1.webp', 'p2.webp', 'p3.webp'], bytes: [1, 1, 1, 1] },
                    gz: { path: 'gas/L0/nH.u8.gz' },
                  },
                },
              },
            },
          },
        },
        base: 'https://primary.example/',
        fallbackBase: 'https://fallback.example/',
        cache: false,
      });
      await assert.rejects(() => errLoader.load('gas', 'nH', 'L0'), mod.HostError);
      const callsAfterFirst = fallbackCalls;
      assert.ok(callsAfterFirst > 0);
      await assert.rejects(() => errLoader.load('gas', 'nH', 'L0'), mod.HostError);
      assert.equal(fallbackCalls, callsAfterFirst, 'all404 fallback base must be skipped on retry');

      // Invalid level dimension and null makeLoader options fail deterministically
      const emptyLoader = mod.makeLoader(null as unknown as Record<string, unknown>);
      assert.equal(await emptyLoader.prune(), 0);
      const badLevelLoader = mod.makeLoader({
        manifest: {
          levels: { L0: { n: 0 } },
          gas: { fields: { nH: { cubes: { L0: { raw_bytes: 1, gz: { path: 'gas/L0/nH.u8.gz' } } } } } },
        },
        base: 'https://primary.example/',
        cache: false,
      });
      await assert.rejects(() => badLevelLoader.load('gas', 'nH', 'L0'), RangeError);

      // prune() without location.href and with relative base must not throw or wipe cached entries
      const deleted: string[] = [];
      Object.defineProperty(globalThis, 'caches', {
        configurable: true,
        value: {
          async open() {
            return {
              async keys() {
                return [{ url: 'https://primary.example/keep.gz' }, { url: 'https://primary.example/drop.gz' }];
              },
              async delete(req: { url: string }) {
                deleted.push(req.url);
                return true;
              },
            };
          },
        },
      });
      Object.defineProperty(globalThis, 'location', { configurable: true, value: undefined });
      const relLoader = mod.makeLoader({
        manifest: {
          levels: { L0: { n: 1 } },
          gas: { fields: { nH: { cubes: { L0: { raw_bytes: 1, gz: { path: 'gas/L0/nH.u8.gz' } } } } } },
          stars: { cubes: { bad: null } },
        },
        base: '/relative/',
        cache: true,
      });
      assert.equal(await relLoader.prune(), 0);
      assert.deepEqual(deleted, [], 'prune must not wipe cache when relative URLs cannot resolve');

      const absLoader = mod.makeLoader({
        manifest: {
          levels: { L0: { n: 1 } },
          gas: { fields: { nH: { cubes: { L0: { raw_bytes: 1, gz: { path: 'keep.gz' } } } } } },
        },
        base: 'https://primary.example/',
        cache: true,
      });
      assert.equal(await absLoader.prune(), 1);
      assert.deepEqual(deleted, ['https://primary.example/drop.gz']);
    } finally {
      globalThis.fetch = origFetch;
      if (origCachesDesc) Object.defineProperty(globalThis, 'caches', origCachesDesc);
      else delete (globalThis as Record<string, unknown>).caches;
      if (origLocDesc) Object.defineProperty(globalThis, 'location', origLocDesc);
      else delete (globalThis as Record<string, unknown>).location;
      cleanup();
    }
  });

  it('hardens packVelocityOffThread for mismatched inputs, shared ArrayBuffers, and worker errors', async () => {
    const { mod, cleanup } = await loadFreshVizload();
    const g = globalThis as Record<string, unknown>;
    const origWorker = g.Worker;
    const origBlob = g.Blob;
    const origCreateObjectURL = URL.createObjectURL;
    const origRevokeObjectURL = URL.revokeObjectURL;
    const revoked: string[] = [];
    const posted: Array<{ transfer: ArrayBuffer[] }> = [];
    try {
      // Mismatched lengths reject asynchronously without poisoning the worker path
      await assert.rejects(() => mod.packVelocityOffThread(new Uint8Array(2), new Uint8Array(3), new Uint8Array(2)));

      // Plain arrays fall back safely to main-thread packVelocity
      const arrPacked = await mod.packVelocityOffThread([10, 0], [20, 30], [40, 50]);
      assert.deepEqual(Array.from(arrPacked), [10, 20, 40, 255, 128, 128, 128, 0]);

      // Shared backing ArrayBuffer slices distinct buffers before transferring and revokes blob URL
      class FakeWorker {
        onmessage: ((ev: { data: unknown }) => void) | null = null;
        onerror: ((ev: { preventDefault?: () => void }) => void) | null = null;
        postMessage(msg: { id: number; x: ArrayBuffer; y: ArrayBuffer; z: ArrayBuffer }, transfer: ArrayBuffer[]) {
          posted.push({ transfer });
          queueMicrotask(() => {
            this.onmessage?.({ data: null });
            const out = new Uint8Array([1, 2, 3, 255]);
            this.onmessage?.({ data: { id: msg.id, out: out.buffer } });
          });
        }
        terminate() {}
      }
      g.Worker = FakeWorker;
      URL.createObjectURL = () => 'blob:fake-vel-worker';
      URL.revokeObjectURL = (u: string) => {
        revoked.push(u);
      };

      const shared = new Uint8Array([1, 2, 3]);
      const packed = await mod.packVelocityOffThread(shared, shared, shared);
      assert.deepEqual(Array.from(packed), [1, 2, 3, 255]);
      assert.equal(posted.length, 1);
      assert.equal(new Set(posted[0].transfer).size, 3, 'duplicate buffers must be cloned before transfer');
      assert.deepEqual(revoked, ['blob:fake-vel-worker']);
    } finally {
      g.Worker = origWorker;
      g.Blob = origBlob;
      URL.createObjectURL = origCreateObjectURL;
      URL.revokeObjectURL = origRevokeObjectURL;
      cleanup();
    }
  });
});
