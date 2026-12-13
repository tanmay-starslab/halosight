import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

/* The hosted star WebPs keep RGB under alpha = 0 (some suites, e.g. mwm31-web-0 388544, have no gzip copy to fall back to).
   A 2D canvas premultiplies that RGB to 0, which drew 388544 as a hard ring with a black centre. The WebGL readback is
   lossless, so it must be used in a worker (no `document`) and on software GL, as the Atlas viewer does. */
const PIXELS = new Uint8Array([251, 247, 238, 0, 10, 20, 30, 200]); // voxel 0 has colour under alpha 0
const g = globalThis as any;
let glReads = 0;

class FakeGL {
  [k: string]: any;
  RGBA8 = 1; RGBA = 2; UNSIGNED_BYTE = 3; TEXTURE_2D = 4; FRAMEBUFFER = 5; COLOR_ATTACHMENT0 = 6; FRAMEBUFFER_COMPLETE = 7;
  NO_ERROR = 0; NONE = 9; RENDERER = 10; UNMASKED_RENDERER_WEBGL = 11;
  src: Uint8Array | null = null;
  createTexture() { return {}; } createFramebuffer() { return {}; } deleteTexture() {} deleteFramebuffer() {}
  bindTexture() {} bindFramebuffer() {} pixelStorei() {} framebufferTexture2D() {}
  checkFramebufferStatus() { return 7; } getError() { return 0; } isContextLost() { return false; }
  getExtension() { return { UNMASKED_RENDERER_WEBGL: 11 }; }
  getParameter() { return 'ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)))'; }
  texImage2D(..._a: any[]) { this.src = (_a[_a.length - 1] as any).pixels; }
  readPixels(_x: number, _y: number, _w: number, _h: number, _f: number, _t: number, out: Uint8Array) { glReads++; out.set(this.src!); }
}
class FakeOffscreen {
  constructor(public width: number, public height: number) {}
  getContext(type: string) {
    if (type === 'webgl2') return new FakeGL();
    return { drawImage() {}, getImageData: () => ({ data: PIXELS.map((v, i) => (i % 4 === 3 || PIXELS[i - (i % 4) + 3] > 0 ? v : 0)) }) };
  }
}

describe('vizload lossless WebP decode', () => {
  it('uses the WebGL readback in a worker (no document) on software GL, keeping RGB under alpha 0', async () => {
    // vizload.js imports ./vizdata.js, which is deployed per portal; point it at the cgm copy in a temp module
    const portals = resolve(process.cwd(), '..', 'portals');
    const src = readFileSync(join(portals, 'shared/js/vizload.js'), 'utf8')
      .replace(/"\.\/vizdata\.js\?v=[^"]*"/, JSON.stringify(pathToFileURL(join(portals, 'cgm/js/vizdata.js')).href));
    const tmp = join(mkdtempSync(join(tmpdir(), 'vizload-')), 'vizload.mjs');
    writeFileSync(tmp, src);
    const { imageData } = await import(pathToFileURL(tmp).href);
    g.document = undefined;
    g.OffscreenCanvas = FakeOffscreen;
    g.createImageBitmap = async () => ({ width: 2, height: 1, pixels: PIXELS, close() {} });
    const out = await imageData(new Blob(['x']));
    assert.equal(glReads, 1, 'decode must go through the GL readback, not the 2D canvas');
    assert.deepEqual(Array.from(out), Array.from(PIXELS));
  });
});
