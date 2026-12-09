import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';

// @ts-expect-error -- plain JS portal module without type declarations
import { attachRenderStudioParity, buildExportCube, createViewerParityMethods } from '../../../../portals/cgm/js/renderStudioCompat.js';
import { lut, NAMES as CMAPS } from '../../../../portals/shared/js/colormaps.js';
// @ts-expect-error -- plain JS portal module without type declarations
import { FRAG as RAYMARCH_FRAG } from '../../../../portals/shared/js/raymarch.js';
import { RenderStudioPanel, type RenderStudioHost } from '../../components/RenderStudioPanel';
import { Viewport3D } from '../../components/Viewport3D';
import { withDom } from '../../test/domHarness';
import { buildOfflineVolumeHtml, offlineVolumeFilename, parseExportCube } from '../offlineVolumeHtml';

const read = (p: string) => readFileSync(resolve(process.cwd(), p), 'utf8');

function rawCube(n = 8): Record<string, unknown> {
  const data = new Uint8Array(n * n * n);
  for (let i = 0; i < data.length; i++) data[i] = i % 256;
  const lutBytes = new Uint8Array(1024);
  for (let i = 0; i < lutBytes.length; i++) lutBytes[i] = (i * 7) % 256;
  return {
    n,
    half: 400,
    level: 'L0',
    data,
    stride: 2,
    mask: 400,
    field: 'nH',
    label: 'n<H>',
    units: 'cm^-3',
    vmin: -7,
    vmax: 1,
    lo: -5,
    hi: -1,
    opacity: 0.6,
    volK: 1.6,
    volGain: 1.8,
    cmap: 'tng_dusk',
    lut: lutBytes,
    camera: { pos: [0, 0, 900], target: [0, 0, 0], up: [0, 1, 0], fov: 40 },
    galaxy: { sim: 'TNG50-1', id: 12, z: 0.5 },
  };
}

class StubVec3 {
  x: number;
  y: number;
  z: number;
  constructor(x = 0, y = 0, z = 0) {
    this.x = x;
    this.y = y;
    this.z = z;
  }
  set(x: number, y: number, z: number) {
    this.x = x;
    this.y = y;
    this.z = z;
    return this;
  }
  copy(v: { x: number; y: number; z: number }) {
    this.x = v.x;
    this.y = v.y;
    this.z = v.z;
    return this;
  }
  clone() {
    return new StubVec3(this.x, this.y, this.z);
  }
  sub(v: { x: number; y: number; z: number }) {
    this.x -= v.x;
    this.y -= v.y;
    this.z -= v.z;
    return this;
  }
  lengthSq() {
    return this.x * this.x + this.y * this.y + this.z * this.z;
  }
  normalize() {
    const l = Math.hypot(this.x, this.y, this.z) || 1;
    this.x /= l;
    this.y /= l;
    this.z /= l;
    return this;
  }
  crossVectors(a: { x: number; y: number; z: number }, b: { x: number; y: number; z: number }) {
    this.x = a.y * b.z - a.z * b.y;
    this.y = a.z * b.x - a.x * b.z;
    this.z = a.x * b.y - a.y * b.x;
    return this;
  }
  distanceTo(v: { x: number; y: number; z: number }) {
    return Math.hypot(this.x - v.x, this.y - v.y, this.z - v.z);
  }
  toArray() {
    return [this.x, this.y, this.z];
  }
}

function makeMockWebGL2(opts?: { failCompile?: boolean; failLink?: boolean }) {
  const calls = {
    shaderSources: [] as string[],
    texImage3D: [] as Array<{ width: number; height: number; depth: number; data: Uint8Array }>,
    texImage2D: [] as Array<{ width: number; height: number; data: Uint8Array }>,
    uniforms: new Map<string, unknown>(),
    drawArraysCount: 0,
    viewports: [] as Array<[number, number, number, number]>,
  };
  let shaderSeq = 0;
  const shaderKind = new Map<object, number>();
  const gl = {
    VERTEX_SHADER: 0x8b31,
    FRAGMENT_SHADER: 0x8b30,
    COMPILE_STATUS: 0x8b81,
    LINK_STATUS: 0x8b82,
    TEXTURE0: 0x84c0,
    TEXTURE1: 0x84c1,
    TEXTURE_3D: 0x806f,
    TEXTURE_2D: 0x0de1,
    UNPACK_ALIGNMENT: 0x0cf5,
    R8UI: 0x8232,
    RED_INTEGER: 0x8d94,
    UNSIGNED_BYTE: 0x1401,
    RGBA8: 0x8058,
    RGBA: 0x1908,
    TEXTURE_MIN_FILTER: 0x2801,
    TEXTURE_MAG_FILTER: 0x2800,
    TEXTURE_WRAP_S: 0x2802,
    NEAREST: 0x2600,
    LINEAR: 0x2601,
    CLAMP_TO_EDGE: 0x812f,
    TRIANGLES: 0x0004,
    createShader(type: number) {
      const s = { id: ++shaderSeq, type };
      shaderKind.set(s, type);
      return s;
    },
    shaderSource(_s: object, src: string) {
      calls.shaderSources.push(src);
    },
    compileShader() {},
    getShaderParameter(s: object, p: number) {
      if (p === gl.COMPILE_STATUS && opts?.failCompile && shaderKind.get(s) === gl.FRAGMENT_SHADER) {
        return false;
      }
      return true;
    },
    getShaderInfoLog() {
      return opts?.failCompile ? 'ERROR: mock fragment compile failure' : '';
    },
    createProgram() {
      return {};
    },
    attachShader() {},
    linkProgram() {},
    getProgramParameter(_p: object, p: number) {
      if (p === gl.LINK_STATUS && opts?.failLink) return false;
      return true;
    },
    getProgramInfoLog() {
      return opts?.failLink ? 'ERROR: mock link failure' : '';
    },
    useProgram() {},
    createVertexArray() {
      return {};
    },
    bindVertexArray() {},
    createTexture() {
      return {};
    },
    activeTexture() {},
    bindTexture() {},
    pixelStorei() {},
    texImage3D(
      _t: number,
      _lvl: number,
      _ifmt: number,
      w: number,
      h: number,
      d: number,
      _b: number,
      _fmt: number,
      _type: number,
      data: Uint8Array,
    ) {
      calls.texImage3D.push({ width: w, height: h, depth: d, data: new Uint8Array(data) });
    },
    texImage2D(
      _t: number,
      _lvl: number,
      _ifmt: number,
      w: number,
      h: number,
      _b: number,
      _fmt: number,
      _type: number,
      data: Uint8Array,
    ) {
      calls.texImage2D.push({ width: w, height: h, data: new Uint8Array(data) });
    },
    texParameteri() {},
    getUniformLocation(_p: object, name: string) {
      return name;
    },
    uniform1i(loc: string, v: number) {
      calls.uniforms.set(loc, v);
    },
    uniform1f(loc: string, v: number) {
      calls.uniforms.set(loc, v);
    },
    uniform2f(loc: string, x: number, y: number) {
      calls.uniforms.set(loc, [x, y]);
    },
    uniform3fv(loc: string, v: number[]) {
      calls.uniforms.set(loc, [...v]);
    },
    viewport(x: number, y: number, w: number, h: number) {
      calls.viewports.push([x, y, w, h]);
    },
    drawArrays() {
      calls.drawArraysCount += 1;
    },
  };
  return { gl, calls };
}

function executeEmbeddedHtmlScript(
  html: string,
  options?: {
    webgl2?: ReturnType<typeof makeMockWebGL2>['gl'] | null;
    mutateMeta?: (raw: string) => string;
  },
) {
  const bodyMatch = html.match(/<body>([\s\S]*)<\/body>/);
  assert.ok(bodyMatch, 'generated HTML has body');
  const scriptRe = /<script>([\s\S]*?)<\/script>/;
  const scriptMatch = bodyMatch[1].match(scriptRe);
  assert.ok(scriptMatch, 'generated HTML has inline viewer script');
  const markup = bodyMatch[1].replace(scriptRe, '');
  let executedHtml = markup;
  if (options?.mutateMeta) {
    executedHtml = executedHtml.replace(
      /(<script id="meta" type="application\/json">)([\s\S]*?)(<\/script>)/,
      (_, p1, raw, p3) => `${p1}${options.mutateMeta!(raw)}${p3}`,
    );
  }
  return { executedHtml, scriptSrc: scriptMatch[1] };
}

const unb64 = (s: string) => Uint8Array.from(atob(s), (ch) => ch.charCodeAt(0));

describe('88B offline HTML export of the 3D view', () => {
  it('rejects degenerate camera/optical payloads and accepts valid boundary values in parseExportCube', () => {
    assert.equal(parseExportCube(null), 'The 3D view did not answer');
    assert.equal(parseExportCube({ error: 'The cube is still loading' }), 'The cube is still loading');
    assert.equal(parseExportCube({ ...rawCube(), data: new Uint8Array(10) }), 'Cube data does not match its size');
    assert.equal(parseExportCube({ ...rawCube(), lut: new Uint8Array(3) }), 'Colour map is missing');
    assert.equal(parseExportCube({ ...rawCube(), vmax: -9 }), 'Cube metadata is incomplete');
    assert.equal(parseExportCube({ ...rawCube(), stride: 1.5 }), 'Cube metadata is incomplete');
    assert.equal(parseExportCube({ ...rawCube(), mask: undefined }), 'Cube metadata is incomplete');
    assert.equal(parseExportCube({ ...rawCube(), opacity: -0.1 }), 'Cube metadata is incomplete');
    assert.equal(parseExportCube({ ...rawCube(), volK: -0.01 }), 'Cube metadata is incomplete');
    assert.equal(parseExportCube({ ...rawCube(), volGain: -1 }), 'Cube metadata is incomplete');
    assert.equal(
      parseExportCube({ ...rawCube(), camera: { pos: [0, 0], target: [0, 0, 0], up: [0, 1, 0], fov: 40 } }),
      'Camera is missing',
    );
    assert.equal(
      parseExportCube({ ...rawCube(), camera: { pos: [0, 0, 900], target: [0, 0, 0], up: [0, 1, 0], fov: 0 } }),
      'Camera is missing',
    );
    assert.equal(
      parseExportCube({ ...rawCube(), camera: { pos: [0, 0, 900], target: [0, 0, 0], up: [0, 1, 0], fov: 180 } }),
      'Camera is missing',
    );
    assert.equal(
      parseExportCube({ ...rawCube(), camera: { pos: [0, 0, 900], target: [0, 0, 0], up: [0, 0, 0], fov: 40 } }),
      'Camera is missing',
    );

    const validBoundary = parseExportCube({
      ...rawCube(),
      mask: 0,
      opacity: 0,
      volK: 0,
      volGain: 0,
      camera: { pos: [0, 0, 900], target: [0, 0, 0], up: [0, 1, 0], fov: 179.5 },
    });
    assert.equal(typeof validBoundary, 'object');
  });

  it('embeds multi-chunk cubes and LUT byte-exact, escapes labels, and needs no network', () => {
    // n = 30 -> 27,000 bytes (> 0x6000 = 24,576 chunk size) verifies multi-chunk toBase64 alignment
    const cube = parseExportCube(rawCube(30));
    assert.ok(typeof cube !== 'string');
    const html = buildOfflineVolumeHtml(cube);
    assert.ok(!/https?:\/\//.test(html), 'no remote URLs');
    assert.ok(!/@import|@font-face|<link\b|\bsrc=/.test(html), 'no external fonts, stylesheets or scripts');
    const blob = (id: string) => html.match(new RegExp(`<script id="${id}" type="application/octet-stream">([^<]*)</script>`))?.[1] ?? '';
    assert.deepEqual(unb64(blob('cube')), cube.data);
    assert.deepEqual(unb64(blob('lut')), cube.lut);
    const meta = JSON.parse(html.match(/<script id="meta" type="application\/json">([^<]*)<\/script>/)?.[1] ?? '{}');
    assert.equal(meta.n, 30);
    assert.deepEqual([meta.vmin, meta.vmax, meta.lo, meta.hi], [-7, 1, -5, -1]);
    assert.ok(html.includes('n&lt;H&gt;') && !html.includes('n<H>'), 'label is escaped');
    assert.ok(html.includes('cm<sup>-3</sup>'), 'units exponent as superscript');
    assert.ok(html.includes('Gas only, 30<sup>3</sup> voxels'), 'provenance states what the file holds');
    assert.ok(html.includes('Volume render of log<sub>10</sub>'), 'caption says it is a volume render, not the integral view');
    assert.ok(html.includes('#version 300 es\\n'), 'GLSL version line ends with a newline escape');
    assert.equal(offlineVolumeFilename(cube), 'halosight-3d-tng50-1-12-nh.html');
  });

  it('decodes codes, guards 1.0/rd against NaN, and composites like raymarch.js', () => {
    assert.ok(RAYMARCH_FRAG.includes('(r.x + (q - 1.0) * (r.y - r.x) / 254.0)'), 'raymarch.js byte decoding changed');
    assert.ok(RAYMARCH_FRAG.includes('exp(-kappa * x * x * hw)') && RAYMARCH_FRAG.includes('kappa = uVolK * uOpacity * uOpacity'), 'raymarch.js ramp changed');
    assert.ok(RAYMARCH_FRAG.includes('if (l == 0 && length(p) > uMask0) return 0.0;'), 'raymarch.js mask changed');
    assert.ok(RAYMARCH_FRAG.includes('smoothstep(0.75 * uMask0, uMask0, bimp)'), 'raymarch.js vignette changed');
    assert.ok(RAYMARCH_FRAG.includes('(clamp(x, 0.0, 1.0) * 255.0 + 0.5) / 256.0'), 'raymarch.js LUT sampling changed');

    const cube = parseExportCube(rawCube());
    assert.ok(typeof cube !== 'string');
    const html = buildOfflineVolumeHtml(cube);
    assert.ok(html.includes('(uR.x+(float(q)-1.0)*(uR.y-uR.x)/254.0)'));
    assert.ok(html.includes('exp(-uK*x*x*dt)') && html.includes('M.volK * M.opacity * M.opacity'));
    assert.ok(html.includes('min(c*uG,vec3(1.0))'));
    assert.ok(html.includes('lessThan(abs(rd),vec3(1e-7))'), 'offline shader must guard near-zero rd before 1.0/rd');
    assert.ok(html.includes('1.0/rds'), 'offline shader divides 1.0 by guarded direction');
    assert.ok(html.includes('if(uM>0.0&&length(p)>uM)return 0.0;'));
    assert.ok(html.includes('smoothstep(0.75*uM,uM,length(cross(uEye,rd)))'));
    assert.ok(html.includes('(x*255.0+0.5)/256.0'));
  });

  it('centres each exported voxel where viewer3d.js half2 sampled it', () => {
    const viewer = read('../portals/cgm/js/viewer3d.js');
    const src = viewer.match(/function half2\(a, n\) \{[\s\S]*?return o; \}/)?.[0];
    assert.ok(src, 'half2 found in viewer3d.js');
    const half2 = new Function(`${src}; return half2;`)() as (a: Uint8Array, n: number) => Uint8Array;
    const n0 = 32;
    const H = 400;
    const full: Uint8Array = new Uint8Array(n0 ** 3);
    for (let i = 0; i < full.length; i++) full[i] = i % n0;
    for (const stride of [2, 4]) {
      let data: Uint8Array = full;
      let n = n0;
      while (n > n0 / stride) {
        data = half2(data, n);
        n >>= 1;
      }
      for (let j = 0; j < n; j++) {
        const x0 = data[j];
        assert.equal(x0, stride * j);
        const p = -H + ((x0 + 0.5) * 2 * H) / n0;
        const g = (p / (2 * H) + 0.5) * n - 0.5 / stride;
        assert.ok(Math.abs(g - j) < 1e-9, `stride ${stride}: voxel ${j} lands at ${g}`);
      }
    }
  });

  it('executes the generated offline HTML script against WebGL2 mock (orbit, zoom, resize) and surfaces #err on failures', async () => {
    const cube = parseExportCube(rawCube());
    assert.ok(typeof cube !== 'string');
    const html = buildOfflineVolumeHtml(cube);

    // 1. Happy path: init, upload 3D volume + 2D LUT, pointer orbit, wheel zoom, resize
    await withDom(async ({ window, document }) => {
      const { executedHtml, scriptSrc } = executeEmbeddedHtmlScript(html);
      document.body.innerHTML = executedHtml;
      const cv = document.getElementById('v') as HTMLCanvasElement;
      const mock = makeMockWebGL2();
      Object.defineProperty(cv, 'clientWidth', { value: 640, configurable: true });
      Object.defineProperty(cv, 'clientHeight', { value: 480, configurable: true });
      (cv as unknown as { getContext: (id: string) => unknown }).getContext = (id: string) =>
        id === 'webgl2' ? mock.gl : null;
      (cv as unknown as { setPointerCapture: () => void }).setPointerCapture = () => {};

      const rafQueue: Array<() => void> = [];
      (window as unknown as { requestAnimationFrame: (cb: () => void) => number }).requestAnimationFrame = (cb) => {
        rafQueue.push(cb);
        return rafQueue.length;
      };

      new Function('window', 'document', 'requestAnimationFrame', scriptSrc)(
        window,
        document,
        (window as unknown as { requestAnimationFrame: (cb: () => void) => number }).requestAnimationFrame,
      );

      assert.equal(mock.calls.texImage3D.length, 1);
      assert.equal(mock.calls.texImage3D[0].width, 8);
      assert.deepEqual(mock.calls.texImage3D[0].data, cube.data);
      assert.equal(mock.calls.texImage2D.length, 1);
      assert.equal(mock.calls.texImage2D[0].width, 256);
      assert.deepEqual(mock.calls.texImage2D[0].data, cube.lut);
      assert.equal(mock.calls.drawArraysCount, 1);
      const initialEye = mock.calls.uniforms.get('uEye') as number[];
      assert.ok(Math.hypot(initialEye[0] - 0, initialEye[1] - 0, initialEye[2] - 900) < 1e-9);
      assert.ok(mock.calls.shaderSources[1].includes('lessThan(abs(rd),vec3(1e-7))'));

      // Pointer drag orbit + RAF flush
      cv.dispatchEvent(new window.PointerEvent('pointerdown', { clientX: 100, clientY: 100, pointerId: 1 }) as unknown as Event);
      cv.dispatchEvent(new window.PointerEvent('pointermove', { clientX: 150, clientY: 120, pointerId: 1 }) as unknown as Event);
      cv.dispatchEvent(new window.PointerEvent('pointerup', { clientX: 150, clientY: 120, pointerId: 1 }) as unknown as Event);
      assert.equal(rafQueue.length, 1);
      rafQueue.shift()!();
      assert.equal(mock.calls.drawArraysCount, 2);
      const orbitedEye = mock.calls.uniforms.get('uEye') as number[];
      assert.ok(Math.abs(orbitedEye[0]) > 1, 'pointer drag rotates camera azimuth');

      // Wheel zoom + RAF flush
      const rBefore = Math.hypot(orbitedEye[0], orbitedEye[1], orbitedEye[2]);
      cv.dispatchEvent(new window.WheelEvent('wheel', { deltaY: -200, cancelable: true }) as unknown as Event);
      assert.equal(rafQueue.length, 1);
      rafQueue.shift()!();
      assert.equal(mock.calls.drawArraysCount, 3);
      const zoomedEye = mock.calls.uniforms.get('uEye') as number[];
      const rAfter = Math.hypot(zoomedEye[0], zoomedEye[1], zoomedEye[2]);
      assert.ok(rAfter < rBefore, 'wheel deltaY < 0 zooms camera inward');

      // Resize + RAF flush
      Object.defineProperty(cv, 'clientWidth', { value: 800, configurable: true });
      window.dispatchEvent(new window.Event('resize'));
      assert.equal(rafQueue.length, 1);
      rafQueue.shift()!();
      assert.equal(mock.calls.drawArraysCount, 4);
      assert.equal(mock.calls.viewports.at(-1)?.[2], 800);

      // WebGL context loss surfaces #err
      const lostEv = new window.Event('webglcontextlost', { cancelable: true });
      cv.dispatchEvent(lostEv as unknown as Event);
      assert.equal(lostEv.defaultPrevented, true);
      const errEl = document.getElementById('err')!;
      assert.equal(errEl.style.display, 'flex');
      assert.ok(errEl.textContent?.includes('lost'));
    });

    // 2. Missing WebGL2 surfaces #err
    await withDom(async ({ window, document }) => {
      const { executedHtml, scriptSrc } = executeEmbeddedHtmlScript(html);
      document.body.innerHTML = executedHtml;
      const cv = document.getElementById('v') as HTMLCanvasElement;
      (cv as unknown as { getContext: () => null }).getContext = () => null;
      new Function('window', 'document', scriptSrc)(window, document);
      const errEl = document.getElementById('err')!;
      assert.equal(errEl.style.display, 'flex');
      assert.ok(errEl.textContent?.includes('WebGL2'));
    });

    // 3. Shader compile error surfaces #err
    await withDom(async ({ window, document }) => {
      const { executedHtml, scriptSrc } = executeEmbeddedHtmlScript(html);
      document.body.innerHTML = executedHtml;
      const cv = document.getElementById('v') as HTMLCanvasElement;
      const mock = makeMockWebGL2({ failCompile: true });
      (cv as unknown as { getContext: () => unknown }).getContext = () => mock.gl;
      new Function('window', 'document', scriptSrc)(window, document);
      const errEl = document.getElementById('err')!;
      assert.equal(errEl.style.display, 'flex');
      assert.ok(errEl.textContent?.includes('mock fragment compile failure'));
    });

    // 4. Corrupt JSON meta surfaces #err
    await withDom(async ({ window, document }) => {
      const { executedHtml, scriptSrc } = executeEmbeddedHtmlScript(html, {
        mutateMeta: () => '{broken',
      });
      document.body.innerHTML = executedHtml;
      new Function('window', 'document', scriptSrc)(window, document);
      const errEl = document.getElementById('err')!;
      assert.equal(errEl.style.display, 'flex');
      assert.ok((errEl.textContent ?? '').length > 0);
    });
  });

  it('getExportCube handles ortho zoom via hVis(), null r_mask_kpc -> 0, and custom Studio LUT field switches', () => {
    const perspCam = { position: new StubVec3(0, 0, 900), up: new StubVec3(0, 1, 0), fov: 40, aspect: 1 };
    const orthoCam = { position: new StubVec3(0, 0, 900), up: new StubVec3(1, 0, 0), top: 300, right: 300, zoom: 5 };
    const controls = { target: new StubVec3(0, 0, 0) };
    let projMode: 'persp' | 'ortho' = 'ortho';
    let curSpecies = 'nH';
    let lastCmap: string | null = 'tng_dusk';
    const subL0 = new Uint8Array(8 * 8 * 8).fill(11);
    const subL1 = new Uint8Array(8 * 8 * 8).fill(22);
    const subTL0 = new Uint8Array(8 * 8 * 8).fill(33);
    const TEX = new Map<string, { sub: Uint8Array; n: number }>([
      ['gas|nH|L0', { sub: subL0, n: 16 }],
      ['gas|nH|L1', { sub: subL1, n: 16 }],
      ['gas|T|L0', { sub: subTL0, n: 16 }],
    ]);
    const manifest = {
      levels: {
        L0: { n: 16, half_kpc: 400, r_mask_kpc: null as number | null },
        L1: { n: 16, half_kpc: 100, r_mask_kpc: null as number | null },
      },
    };
    const RM = {
      material: { fragmentShader: '' },
      lutTex: { image: { data: new Uint8Array(1024) }, needsUpdate: false },
    };
    const tfMap: Record<string, { lo: number; hi: number; opacity: number; cmap: string }> = {
      nH: { lo: -5, hi: -1, opacity: 0.6, cmap: 'tng_dusk' },
      T: { lo: 4, hi: 7, opacity: 0.5, cmap: 'plasma' },
    };
    const parity = attachRenderStudioParity({
      T: { Vector3: StubVec3, Vector2: class { set() {} } },
      RM,
      U: null,
      accRT: null,
      accType: 0,
      blitScene: null,
      blitCam: null,
      blitMat: null,
      renderer: null,
      canvas: null,
      el: null,
      layer: {},
      STAR_DEFAULT: { mu0: 21.5 },
      CMAPS,
      lut,
      getLastCmap: () => lastCmap,
      setLastCmap: (v: string | null) => {
        lastCmap = v;
      },
      setTransfer: (patch: Record<string, unknown>) => {
        Object.assign(tfMap[curSpecies], patch);
      },
      baseSetStars: () => {},
      setGuides: () => {},
      setLines: () => {},
      setProjectionMode: () => {},
      setFov: () => {},
      setOrbit: () => {},
      getFullOrbit: () => false,
      getOrbitDeg: () => 0,
      setOrbitDeg: () => {},
      getMode: () => 'volume',
      getSpecies: () => curSpecies,
      render: () => {},
    });

    const methods = createViewerParityMethods({
      RM,
      U: null,
      // Intentionally pass boot-time perspCam by value alongside getCamera() to verify getCamera() is used in ortho mode
      camera: perspCam,
      getCamera: () => (projMode === 'ortho' ? orthoCam : perspCam),
      controls,
      perspCam,
      orthoCam,
      TEX,
      keyOf: (kind: string, k: string, L: string) => `${kind}|${k}|${L}`,
      half: (L: string) => (L === 'L1' ? 100 : 400),
      mask0: () => (manifest.levels.L0.r_mask_kpc === null ? 1e9 : manifest.levels.L0.r_mask_kpc),
      half2: (d: Uint8Array) => d,
      toDisk: (v: StubVec3) => v.toArray(),
      lab: (k: string) => k,
      fld: () => ({ vmin: -7, vmax: 1, units: 'cm^-3' }),
      isVel: () => false,
      fieldTf: (k: string) => tfMap[k],
      VOL: { k: 1.6, gain: 1.8 },
      lut,
      getManifest: () => manifest,
      getSpecies: () => curSpecies,
      getMode: () => 'volume',
      getProjMode: () => projMode,
      getCurFov: () => 40,
      hVis: () => (projMode === 'ortho' ? orthoCam.top / orthoCam.zoom : perspCam.position.distanceTo(controls.target) * Math.tan(20 * Math.PI / 180)),
      getLastCmap: () => lastCmap,
      setLastCmap: (v: string | null) => {
        lastCmap = v;
      },
      getBoxScale: () => 1,
      studioParity: parity,
    });

    // 1. Ortho zoom=5 -> hVis = 300 / 5 = 60 <= 100 -> selects L1 and scales eye distance to 60 / tan(20 deg)
    const orthoCube = methods.getExportCube(16);
    assert.equal(orthoCube.level, 'L1', 'zoomed-in ortho view must select L1 instead of L0');
    const expectedDist = 60 / Math.tan((40 * Math.PI) / 360);
    assert.ok(Math.abs(orthoCube.camera.pos[2] - expectedDist) < 1e-6, 'ortho camera distance must match hVis / tan(fov/2)');
    assert.deepEqual(orthoCube.camera.up, [1, 0, 0], 'must read orthoCam.up via getCamera(), not stale boot perspCam.up');

    // 2. Zoomed-out ortho (L0) with r_mask_kpc: null must export mask: 0 (not 400)
    orthoCam.zoom = 1; // hVis = 300 > 100 -> L0
    const l0NullMaskCube = methods.getExportCube(16);
    assert.equal(l0NullMaskCube.level, 'L0');
    assert.equal(l0NullMaskCube.mask, 0, 'r_mask_kpc: null must export mask = 0');

    // Also verify buildExportCube directly with CGM's mask0 contract for r_mask_kpc: null
    const cgmNullMask = buildExportCube({
      maxN: 16,
      manifest,
      species: 'nH',
      mode: 'volume',
      isVel: () => false,
      fld: () => ({ vmin: -7, vmax: 1, units: 'cm^-3' }),
      TEX,
      keyOf: (kind: string, k: string, L: string) => `${kind}|${k}|${L}`,
      half: (L: string) => (L === 'L1' ? 100 : 400),
      half2: (d: Uint8Array) => d,
      mask0: () => (manifest.levels.L0.r_mask_kpc === null ? 1e9 : 400),
      fieldTf: (k: string) => tfMap[k],
      lab: (k: string) => k,
      VOL: { k: 1.6, gain: 1.8 },
      lut,
      RM,
      lastCmap: 'tng_dusk',
      projMode: 'persp',
      camera: perspCam,
      controls,
      perspCam,
      orthoCam,
      toDisk: (v: StubVec3) => v.toArray(),
      galaxy: { sim: 'TNG50-1', id: 12, z: 0.5 },
    });
    assert.equal(cgmNullMask.mask, 0);

    // 3. Apply custom Studio LUT on nH -> cmap tagged "(custom)" with custom LUT bytes;
    // switching to T must NOT leak nH's custom LUT bytes under T's "plasma" cmap label.
    projMode = 'persp';
    parity.applyRenderStudio({
      volume: { colormap: 'turbo', gamma: 1.7, scaleMode: 'linear', isoEnabled: true, isoThreshold: 0.5 },
    });
    assert.equal(lastCmap, '__studio_custom__');
    const customNhCube = methods.getExportCube(16);
    assert.equal(customNhCube.cmap, 'turbo (custom)');
    assert.deepEqual(customNhCube.lut, RM.lutTex.image.data);

    curSpecies = 'T';
    const switchedTCube = methods.getExportCube(16);
    assert.equal(switchedTCube.cmap, 'plasma');
    assert.deepEqual(switchedTCube.lut, lut('plasma'), 'field switch must not pair stale custom LUT bytes with new cmap');
  });

  it('Viewport3D.requestExportCube cleans up window listener/timer on dispose() and timeout', async () => {
    await withDom(async ({ window, document }) => {
      const vp = new Viewport3D();
      document.body.appendChild(vp.el);
      const iframe = vp.el.querySelector('iframe') as HTMLIFrameElement;
      iframe.setAttribute('src', 'http://localhost:5173/portals/unified3d/index.html');
      const trustedWin = {
        postMessage: () => {},
      } as unknown as typeof window;
      Object.defineProperty(iframe, 'contentWindow', { value: trustedWin, configurable: true });

      const added: unknown[] = [];
      const removed: unknown[] = [];
      const origAdd = window.addEventListener.bind(window) as (type: string, fn: unknown, opts?: unknown) => void;
      const origRemove = window.removeEventListener.bind(window) as (type: string, fn: unknown, opts?: unknown) => void;
      let trackMessages = false;
      (window as unknown as { addEventListener: (type: string, fn: unknown, opts?: unknown) => void }).addEventListener = (
        type: string,
        fn: unknown,
        opts?: unknown,
      ) => {
        if (trackMessages && type === 'message') added.push(fn);
        return origAdd(type, fn, opts);
      };
      (window as unknown as { removeEventListener: (type: string, fn: unknown, opts?: unknown) => void }).removeEventListener = (
        type: string,
        fn: unknown,
        opts?: unknown,
      ) => {
        if (trackMessages && type === 'message') removed.push(fn);
        return origRemove(type, fn, opts);
      };

      // 1. Dispose immediately cancels pending requestExportCube and removes its listener
      trackMessages = true;
      const pending = vp.requestExportCube(5000);
      assert.equal(added.length, 1);
      vp.dispose();
      const resAfterDispose = await pending;
      assert.equal(resAfterDispose, null);
      assert.ok(removed.includes(added[0]), 'dispose() must remove requestExportCube message listener');

      // 2. Timeout also removes listener and resolves null
      trackMessages = false;
      const vp2 = new Viewport3D();
      document.body.appendChild(vp2.el);
      const iframe2 = vp2.el.querySelector('iframe') as HTMLIFrameElement;
      iframe2.setAttribute('src', 'http://localhost:5173/portals/unified3d/index.html');
      Object.defineProperty(iframe2, 'contentWindow', { value: trustedWin, configurable: true });
      trackMessages = true;
      const timedOut = await vp2.requestExportCube(15);
      assert.equal(timedOut, null);
      assert.equal(added.length, 2);
      assert.ok(removed.includes(added[1]), 'timeout must remove requestExportCube message listener');
      vp2.dispose();
    }, { url: 'http://localhost:5173/' });
  });

  it('RenderStudioPanel [data-rs-export-html] exports offline HTML, restores disabled state, and aborts download if disposed mid-flight', async () => {
    await withDom(async ({ window, document }) => {
      const origCreateObjectURL = window.URL.createObjectURL;
      const origRevokeObjectURL = window.URL.revokeObjectURL;
      const origAnchorClick = window.HTMLAnchorElement.prototype.click;
      const origGlobalUrl = globalThis.URL;

      const createdBlobs: Blob[] = [];
      let clickCount = 0;
      (window.URL as unknown as { createObjectURL: (blob: Blob) => string }).createObjectURL = (blob: Blob) => {
        createdBlobs.push(blob);
        return `blob:mock-${createdBlobs.length}`;
      };
      (window.URL as unknown as { revokeObjectURL: (u: string) => void }).revokeObjectURL = () => {};
      window.HTMLAnchorElement.prototype.click = () => {
        clickCount += 1;
      };
      (globalThis as unknown as { URL: unknown }).URL = window.URL;

      try {
        // 1. Successful export flow
        let resolveCube!: (val: Record<string, unknown> | null) => void;
        const host: RenderStudioHost = {
          applyRenderStudio: () => {},
          applyStudioCamera: () => {},
          applyStudioPostFx: () => {},
          applyStudioClip: () => {},
          requestExportCube: () =>
            new Promise((r) => {
              resolveCube = r;
            }),
        };
        const panel = new RenderStudioPanel(host, { storage: null, initialOpen: true });
        panel.setActiveTab('presets');
        document.body.appendChild(panel.el);

        const htmlBtn = panel.el.querySelector('[data-rs-export-section] [data-rs-export-html]') as HTMLButtonElement;
        const status = panel.el.querySelector('[data-rs-export-section] [data-rs-export-status]') as HTMLElement;
        assert.ok(htmlBtn && status);

        htmlBtn.click();
        assert.equal(htmlBtn.disabled, true);
        assert.equal(status.textContent, 'Preparing');

        await new Promise((r) => setTimeout(r, 10));
        assert.equal(typeof resolveCube, 'function');
        resolveCube(rawCube());
        await new Promise((r) => setTimeout(r, 30));

        assert.equal(clickCount, 1);
        assert.equal(createdBlobs.length, 1);
        assert.equal(htmlBtn.disabled, false);
        assert.equal(status.textContent, 'Saved halosight-3d-tng50-1-12-nh.html');
        const exportedText = await createdBlobs[0].text();
        assert.ok(exportedText.includes('<!doctype html>'));
        panel.dispose();

        // 2. Disposed mid-flight: must NOT trigger Blob download or mutate detached status
        let resolveLateCube!: (val: Record<string, unknown> | null) => void;
        const panel2 = new RenderStudioPanel(
          {
            ...host,
            requestExportCube: () =>
              new Promise((r) => {
                resolveLateCube = r;
              }),
          },
          { storage: null, initialOpen: true },
        );
        panel2.setActiveTab('presets');
        document.body.appendChild(panel2.el);
        const htmlBtn2 = panel2.el.querySelector('[data-rs-export-section] [data-rs-export-html]') as HTMLButtonElement;
        const status2 = panel2.el.querySelector('[data-rs-export-section] [data-rs-export-status]') as HTMLElement;

        htmlBtn2.click();
        assert.equal(status2.textContent, 'Preparing');
        await new Promise((r) => setTimeout(r, 10));
        panel2.dispose();
        resolveLateCube(rawCube());
        await new Promise((r) => setTimeout(r, 30));

        assert.equal(clickCount, 1, 'disposed RenderStudioPanel must not trigger Blob download');
        assert.equal(createdBlobs.length, 1);
        assert.equal(status2.textContent, 'Preparing', 'disposed RenderStudioPanel must not mutate detached status');

        // 3. Missing requestExportCube sets status cleanly
        const panel3 = new RenderStudioPanel(
          {
            applyRenderStudio: () => {},
            applyStudioCamera: () => {},
            applyStudioPostFx: () => {},
            applyStudioClip: () => {},
          },
          { storage: null, initialOpen: true },
        );
        panel3.setActiveTab('presets');
        document.body.appendChild(panel3.el);
        const htmlBtn3 = panel3.el.querySelector('[data-rs-export-section] [data-rs-export-html]') as HTMLButtonElement;
        const status3 = panel3.el.querySelector('[data-rs-export-section] [data-rs-export-status]') as HTMLElement;
        htmlBtn3.click();
        assert.equal(status3.textContent, 'Not available in this view');
        panel3.dispose();
      } finally {
        (globalThis as unknown as { URL: unknown }).URL = origGlobalUrl;
        window.URL.createObjectURL = origCreateObjectURL;
        window.URL.revokeObjectURL = origRevokeObjectURL;
        window.HTMLAnchorElement.prototype.click = origAnchorClick;
      }
    }, { url: 'http://localhost:5173/' });
  });
});
