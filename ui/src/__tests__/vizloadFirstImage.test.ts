import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';

/* The two things that make the first 3D image of a hosted galaxy appear sooner: ImageDecoder instead of the GL readback
   (same bytes) and decode workers started with the loader. Work is counted here, never timed. */
const PORTALS = resolve(process.cwd(), '..', 'portals');
const g = globalThis as any;
const GLOBALS = ['ImageDecoder', 'createImageBitmap', 'OffscreenCanvas', 'document', 'Worker', 'fetch', 'caches'];
const sha = (u: Uint8Array) => createHash('sha256').update(u).digest('hex');

let saved: Array<[string, PropertyDescriptor | undefined]> = [];
let dir = '';
let seq = 0;
const fresh = async (): Promise<any> => import(`${pathToFileURL(join(dir, 'vizload.js')).href}?t=${++seq}`);

/* a cube of n = 2: four atlas parts of 32 x 8 RGBA pixels; every third pixel has colour under alpha 0 */
const N = 2, W = 16 * N, H = 4 * N;
const part = (p: number) => Uint8Array.from({ length: W * H * 4 }, (_, i) => (i % 4 === 3 ? ((i >> 2) % 3 ? 200 : 0) : (i * 7 + p * 31 + 5) % 256));
const PARTS = [0, 1, 2, 3].map(part);
const blobs = () => PARTS.map((_, i) => new Blob([`part${i}`]));
const partOf = (bytes: ArrayBuffer | Uint8Array) => PARTS[Number(new TextDecoder().decode(bytes).slice(4))];
const PROBE_PIXEL = new Uint8Array([251, 247, 238, 0]);

let glReads = 0, decoded = 0, closed = 0;
let format = 'RGBA';
let mangle: (px: Uint8Array, probe: boolean) => Uint8Array = (px) => px;

class FakeGL {
  [k: string]: any;
  FRAMEBUFFER_COMPLETE = 7; NO_ERROR = 0;
  createTexture() { return {}; } createFramebuffer() { return {}; } deleteTexture() {} deleteFramebuffer() {}
  bindTexture() {} bindFramebuffer() {} pixelStorei() {} framebufferTexture2D() {}
  checkFramebufferStatus() { return 7; } getError() { return 0; } isContextLost() { return false; }
  texImage2D(...a: any[]) { this.src = a[a.length - 1].pixels; }
  readPixels(...a: any[]) { glReads++; a[a.length - 1].set(this.src); }
}
/* A decoder frame as WebCodecs allows it: the coded area is wider than the picture (visibleRect starts at 3, 1), the channels
   may be in BGR order, and X formats leave rubbish in the fourth byte. copyTo writes rows at the stride it is asked for. */
class FakeImageDecoder {
  bytes: Uint8Array;
  constructor(init: any) { assert.equal(init.type, 'image/webp'); this.bytes = new Uint8Array(init.data); }
  close() { closed++; }
  async decode() {
    const probe = this.bytes[0] === 0x52;                 // "RIFF"
    if (!probe) decoded++;
    const [w, h] = probe ? [1, 1] : [W, H], px = mangle((probe ? PROBE_PIXEL : partOf(this.bytes)).slice(), probe);
    const fmt = probe ? 'BGRA' : format, order = fmt[0] === 'B' ? [2, 1, 0, 3] : [0, 1, 2, 3];
    return { image: {
      format: fmt, codedWidth: w + 9, codedHeight: h + 2, visibleRect: { x: 3, y: 1, width: w, height: h },
      close() { closed++; },
      async copyTo(out: Uint8Array, opts: any = {}) {
        const { offset, stride } = opts.layout?.[0] ?? { offset: 0, stride: w * 4 };
        for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let c = 0; c < 4; c++) {
          out[offset + y * stride + x * 4 + c] = c === 3 && fmt[3] === 'X' ? 77 : px[(y * w + x) * 4 + order[c]];
        }
        return [{ offset, stride }];
      },
    } };
  }
}

beforeEach(() => {
  saved = GLOBALS.map((k) => [k, Object.getOwnPropertyDescriptor(g, k)]);
  for (const k of GLOBALS) Object.defineProperty(g, k, { value: undefined, configurable: true, writable: true });
  dir = mkdtempSync(join(tmpdir(), 'vizload-first-'));
  copyFileSync(join(PORTALS, 'shared/js/vizload.js'), join(dir, 'vizload.js'));
  copyFileSync(join(PORTALS, 'cgm/js/vizdata.js'), join(dir, 'vizdata.js'));
  g.OffscreenCanvas = class { getContext(type: string) { return type === 'webgl2' ? new FakeGL() : null; } };
  g.createImageBitmap = async (b: Blob) => ({ width: W, height: H, pixels: partOf(await b.arrayBuffer()), close() {} });
  g.ImageDecoder = FakeImageDecoder;
  glReads = decoded = closed = 0; format = 'RGBA'; mangle = (px) => px;
});
afterEach(() => {
  for (const [k, d] of saved) if (d) Object.defineProperty(g, k, d); else delete g[k];
  rmSync(dir, { recursive: true, force: true });
});

const manifest = (raw: Uint8Array) => ({
  levels: { S1: { n: N } },
  stars: { cubes: { S1: { raw_bytes: raw.length, raw_sha256: sha(raw), webp: { paths: [0, 1, 2, 3].map((i) => `s/part${i}.webp`), bytes: [1, 1, 1, 1] }, gz: { path: 's/S1.gz' } } } },
});

describe('vizload ImageDecoder path', () => {
  for (const fmt of ['RGBA', 'BGRA', 'RGBX', 'BGRX']) {
    it(`gives the bytes of the shipped decode for ${fmt} frames, padding skipped`, async () => {
      format = fmt;
      const X = fmt.endsWith('X');
      if (X) for (const p of PARTS) for (let i = 3; i < p.length; i += 4) p[i] = 255;       // no alpha channel: the shipped path reads 255
      try {
        const { decodeAtlas } = await fresh();
        for (const kind of ['stars', 'gas']) {
          glReads = decoded = 0;
          const now = await decodeAtlas(blobs(), N, kind);
          assert.deepEqual([decoded, glReads], [4, 0], 'four parts through ImageDecoder, none through GL');
          const shipped = await decodeAtlas(blobs(), N, kind, true);
          assert.deepEqual([decoded, glReads], [4, 4], 'shipped = true never uses ImageDecoder');
          assert.deepEqual(now.raw, shipped.raw);
          assert.equal(now.sha, sha(shipped.raw));
        }
        assert.equal(closed, 2 * (1 + 4 + 4), 'every decoder and frame is closed (one probe, two cubes)');
      } finally { PARTS.forEach((p, i) => p.set(part(i))); }
    });
  }

  it('keeps colour under alpha 0, and is not used where ImageDecoder drops it', async () => {
    const { decodeAtlas } = await fresh();
    const { raw } = await decodeAtlas(blobs(), N, 'stars');
    let hidden = 0;
    for (let i = 0; i < raw.length; i += 4) if (raw[i + 3] === 0 && (raw[i] || raw[i + 1] || raw[i + 2])) hidden++;
    assert.ok(hidden > 0, 'the test cube has colour under alpha 0');

    mangle = (px) => { for (let i = 0; i < px.length; i += 4) if (!px[i + 3]) px.fill(0, i, i + 4); return px; };
    decoded = 0;
    const again = await (await fresh()).decodeAtlas(blobs(), N, 'stars');
    assert.equal(decoded, 0, 'a premultiplying ImageDecoder is found out by the probe, before any cube');
    assert.deepEqual(again.raw, raw);
  });

  for (const [what, bad] of [
    ['wrong bytes', (px: Uint8Array) => { px[0] ^= 1; return px; }],
    ['an error', () => { throw new Error('decoder failed'); }],
  ] as Array<[string, (px: Uint8Array) => Uint8Array]>) {
    it(`recovers from ${what} through the shipped decode, not the .gz copy`, async () => {
      const mod = await fresh();
      const want = (await mod.decodeAtlas(blobs(), N, 'stars', true)).raw;
      mangle = (px, probe) => (probe ? px : bad(px));
      g.document = {};
      const urls: string[] = [];
      g.fetch = async (u: string) => { urls.push(u); return new Response(/part\d/.exec(u)![0]); };
      const r = await mod.makeLoader({ manifest: manifest(want), base: 'https://example.org/', cache: false }).load('stars', null, 'S1');
      assert.ok(decoded > 0, 'ImageDecoder was tried');
      assert.deepEqual(r.data, want);
      assert.equal(r.format, 'webp');
      assert.equal(r.inexact, undefined);
      assert.equal(urls.length, 4, 'only the four WebP parts were fetched');
    });
  }
});

describe('vizload decode workers', () => {
  it('starts exactly two with the first loader, before any cube is asked for, and no more after it', async () => {
    const made: any[] = [];
    g.document = {};
    g.Worker = class { onmessage: any; constructor(public url: URL) { made.push(this); }
      postMessage(m: any) { this.jobs++; const raw = PIX.slice(); queueMicrotask(() => this.onmessage({ data: { id: m.id, raw: raw.buffer, sha: sha(raw) } })); }
      jobs = 0; terminate() {} };
    const mod = await fresh();
    const PIX = (await mod.decodeAtlas(blobs(), N, 'stars')).raw as Uint8Array;
    assert.equal(made.length, 0, 'importing the module starts nothing: it is loaded under more than one address');
    const opts = { manifest: manifest(PIX), base: 'https://example.org/', cache: false };
    const a = mod.makeLoader(opts);
    assert.equal(made.length, 2, 'both with the first loader');
    const b = mod.makeLoader(opts);
    assert.equal(made.length, 2, 'a second loader shares them');
    assert.ok(made.every((w) => String(w.url).endsWith('/decode_worker.js')));
    g.fetch = async (u: string) => new Response(/part\d/.exec(u)![0]);
    await Promise.all([a.load('stars', null, 'S1'), b.load('stars', null, 'S1'), a.load('stars', null, 'S1')]);
    assert.equal(made.length, 2);
    assert.deepEqual(made.map((w) => w.jobs), [2, 1], 'both workers get cubes');
  });

  it('starts none without a document or Worker, and a refused Worker does not break the loader', async () => {
    let made = 0;
    g.Worker = class { constructor() { made++; throw new Error('refused'); } };
    (await fresh()).makeLoader({});
    assert.equal(made, 0, 'no document');
    g.document = {};
    const mod = await fresh();
    mod.makeLoader({}); mod.makeLoader({});
    assert.equal(made, 1, 'refused once, not asked again');
    g.Worker = undefined;
    (await fresh()).makeLoader({});
  });
});
