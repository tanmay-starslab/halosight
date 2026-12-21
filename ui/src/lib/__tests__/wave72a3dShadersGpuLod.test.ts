import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
// @ts-expect-error -- plain JS portal module without type declarations
import { FRAG, FRAG_STORY, makeMaterial } from '../../../../portals/shared/js/raymarch.js';
// @ts-expect-error -- plain JS portal module without type declarations
import { histogram, histogram2D } from '../../../../portals/shared/js/tf.js';

const REPO_ROOT = resolve(process.cwd(), '..');

function readRepoFile(relPath: string): string {
  return readFileSync(resolve(REPO_ROOT, relPath), 'utf8');
}

function loadVolCoreExports(): {
  createVolCore: (opts: Record<string, unknown>) => any;
  SLICES_DEFAULT: number;
} {
  const raw = readRepoFile('portals/shared/js/volcore.js');
  const body =
    raw
      .replace(/^import\s+[^\n]+\n/gm, '')
      .replace(/^export\s+/gm, '') + '\nreturn { createVolCore, SLICES_DEFAULT };';
  const factory = new Function('makeLoader', 'packVelocityOffThread', 'VEL_COMP_KEYS', body);
  return factory(
    () => {
      throw new Error('unexpected default makeLoader');
    },
    async (vx: Uint8Array, vy: Uint8Array, vz: Uint8Array) => {
      const out = new Uint8Array(vx.length * 4);
      for (let i = 0; i < vx.length; i++) {
        out[i * 4] = vx[i];
        out[i * 4 + 1] = vy[i];
        out[i * 4 + 2] = vz[i];
        out[i * 4 + 3] = 255;
      }
      return out;
    },
    ['vx', 'vy', 'vz'],
  );
}
const { createVolCore, SLICES_DEFAULT } = loadVolCoreExports();

function makeStubThree() {
  class Vector2 {
    x: number;
    y: number;
    constructor(x = 0, y = 0) {
      this.x = x;
      this.y = y;
    }
    set(x: number, y: number) {
      this.x = x;
      this.y = y;
      return this;
    }
  }
  class Vector3 {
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
    setComponent(i: number, v: number) {
      if (i === 0) this.x = v;
      else if (i === 1) this.y = v;
      else this.z = v;
    }
  }
  class Box3 {
    min: Vector3;
    max: Vector3;
    constructor(min: Vector3, max: Vector3) {
      this.min = min;
      this.max = max;
    }
  }
  const createdTextures: Array<{ disposed: boolean; userData: Record<string, unknown> }> = [];
  class Data3DTexture {
    image: { data: Uint8Array | null; width: number; height: number; depth: number } | null;
    source = { dataReady: true };
    userData: Record<string, unknown> = {};
    disposed = false;
    format = 0;
    type = 0;
    minFilter = 0;
    magFilter = 0;
    wrapS = 0;
    wrapT = 0;
    wrapR = 0;
    unpackAlignment = 1;
    generateMipmaps = false;
    needsUpdate = false;
    constructor(data: Uint8Array | null, width: number, height: number, depth: number) {
      this.image = { data, width, height, depth };
      createdTextures.push(this);
    }
    dispose() {
      this.disposed = true;
    }
  }
  class DataTexture {
    image: { data: Uint8Array; width: number; height: number };
    minFilter = 0;
    magFilter = 0;
    needsUpdate = false;
    constructor(data: Uint8Array, width: number, height: number) {
      this.image = { data, width, height };
    }
    dispose() {}
  }
  class ShaderMaterial {
    uniforms: Record<string, { value: unknown }>;
    fragmentShader: string;
    constructor(opts: { uniforms: Record<string, { value: unknown }>; fragmentShader: string }) {
      this.uniforms = opts.uniforms;
      this.fragmentShader = opts.fragmentShader;
    }
    dispose() {}
  }
  return {
    T: {
      Vector2,
      Vector3,
      Box3,
      Data3DTexture,
      DataTexture,
      ShaderMaterial,
      RedFormat: 1,
      RGBAFormat: 2,
      UnsignedByteType: 3,
      LinearFilter: 4,
      ClampToEdgeWrapping: 5,
      GLSL3: '300 es',
      BackSide: 1,
      CustomBlending: 1,
      AddEquation: 1,
      SrcAlphaFactor: 1,
      OneMinusSrcAlphaFactor: 1,
      OneFactor: 1,
      ZeroFactor: 0,
    },
    createdTextures,
  };
}

test('tf.js histogram and histogram2D guard zero/negative window and gmax denominators without NaN', () => {
  const n = 4;
  const cube = new Uint8Array(n * n * n).fill(128);
  cube[(1 * n + 1) * n + 1] = 200;

  const hZero = histogram(cube, -4, 1, [0, 0], 32, 1);
  assert.ok(Array.from(hZero.counts as Float64Array).every(Number.isFinite));
  assert.ok(Array.from(hZero.logc as Float64Array).every(Number.isFinite));

  const hInv = histogram(cube, -4, 1, [2, -1], 32, 1);
  assert.ok(Array.from(hInv.counts as Float64Array).every(Number.isFinite));
  assert.ok(Array.from(hInv.logc as Float64Array).every(Number.isFinite));

  const h2dZero = histogram2D(cube, n, -4, 1, [0, 0], 0, 16, 8, 1);
  assert.ok(Array.from(h2dZero.counts as Float64Array).every(Number.isFinite));
  assert.ok(Array.from(h2dZero.logc as Float64Array).every(Number.isFinite));
  assert.ok(Number.isFinite(h2dZero.p99));

  const h2dNeg = histogram2D(cube, n, -4, 1, [1, -1], -0.5, 16, 8, 1);
  assert.ok(Array.from(h2dNeg.counts as Float64Array).every(Number.isFinite));
  assert.ok(Array.from(h2dNeg.logc as Float64Array).every(Number.isFinite));
  assert.ok(Number.isFinite(h2dNeg.p99));
});

test('volcore dispose() and drop() cancel in-flight loads, delete WebGLSync fence, and dispose staging textures', async () => {
  const { T, createdTextures } = makeStubThree();
  let deletedSyncs = 0;
  const fakeSync = { _sync: true };
  const renderer = {
    initTexture() {},
    copyTextureToTexture3D() {},
    getContext() {
      return {
        SYNC_GPU_COMMANDS_COMPLETE: 0x9117,
        TIMEOUT_EXPIRED: 0x911b,
        fenceSync: () => fakeSync,
        clientWaitSync: () => 0x911a,
        deleteSync: (s: unknown) => {
          if (s === fakeSync) deletedSyncs++;
        },
        flush() {},
      };
    },
  };

  let resolveLoad!: (v: { n: number; data: Uint8Array; ms: number; format: string }) => void;
  const loader = {
    load: () =>
      new Promise<{ n: number; data: Uint8Array; ms: number; format: string }>((res) => {
        resolveLoad = res;
      }),
  };

  const core = createVolCore({
    T,
    renderer,
    manifest: { levels: { L0: { n: 4, half_kpc: 400 } }, gas: { fields: { nH: { vmin: -6, vmax: 1 } } } },
    loader,
    slices: 2,
    fence: true,
  });

  // Upload a synthetic cube partially so upFence is created and e.src exists
  const synProm = core.setSynthetic('T', 'L0', new Uint8Array(64).fill(42), { vmin: 3, vmax: 7 });
  const synErr = synProm.catch((e: Error) => e);
  core.pump();
  // Dropping an uploading entry must reject its promise and dispose its staging texture
  core.drop('T', 'L0');
  const droppedErr = await synErr;
  assert.match(String(droppedErr), /dropped/);

  // Request an async cube, then dispose while it is still loading
  const reqProm = core.request('nH', 'L0', 0);
  const reqErr = reqProm.catch((e: Error) => e);
  const texCountBeforeDispose = createdTextures.length;
  core.dispose();
  assert.equal(deletedSyncs, 1, 'dispose() must delete active WebGLSync fence');

  // Resolving loader after dispose must NOT allocate any new GPU texture
  resolveLoad({ n: 4, data: new Uint8Array(64).fill(10), ms: 1, format: 'raw' });
  const cancelledErr = await reqErr;
  assert.match(String(cancelledErr), /cancelled/);
  assert.equal(createdTextures.length, texCountBeforeDispose, 'post-dispose load must not allocate GPU textures');
  assert.ok(createdTextures.every((t) => t.disposed), 'all allocated/staging textures must be disposed');
});

test('volcore evict() frees pooled VRAM when over budget instead of looping without reducing gpuBytes', async () => {
  const { T } = makeStubThree();
  const renderer = {
    initTexture() {},
    copyTextureToTexture3D() {},
    getContext() {
      return null;
    },
  };
  const core = createVolCore({
    T,
    renderer,
    manifest: { levels: { L0: { n: 4, half_kpc: 400 } }, gas: { fields: {} } },
    loader: { load: async () => ({ n: 4, data: new Uint8Array(64), ms: 0, format: 'raw' }) },
    budgetBytes: 128, // room for at most 2 cubes of 4^3 = 64 bytes
    slices: 4,
  });

  await core.prewarm({ r8: 3, rgba: 0, n: 4 });
  assert.equal(core.gpuBytes(), 192);

  // Upload 3 synthetic cubes (reusing pooled textures); budget is 128 bytes
  core.setSynthetic('a', 'L0', new Uint8Array(64).fill(1));
  core.pump();
  assert.ok(core.gpuBytes() <= 128, `expected gpuBytes <= 128 after first evict, got ${core.gpuBytes()}`);

  core.setSynthetic('b', 'L0', new Uint8Array(64).fill(2));
  core.pump();
  assert.ok(core.gpuBytes() <= 128, `expected gpuBytes <= 128 after second evict, got ${core.gpuBytes()}`);

  core.setSynthetic('c', 'L0', new Uint8Array(64).fill(3));
  core.pump();
  assert.ok(core.gpuBytes() <= 128, `expected gpuBytes <= 128 after third evict, got ${core.gpuBytes()}`);
  core.dispose();
});

test('raymarch.js fixes ortho uBoxHalf, TF exp2/soft-knee overflow, zero-length ray dir, and lightBg compositing', () => {
  const { T } = makeStubThree();
  const mat = makeMaterial(T, { n: 128 });
  assert.equal(mat.uniforms.uBoxHalf.value, 400);

  assert.match(FRAG, /uniform vec3 uHalf; uniform float uBoxHalf, uN;/);
  assert.match(FRAG, /if \(uOrtho != 1 && dlen < 1e-6\) \{ fragColor = vec4\(uBg, uAccW\); return; \}/);
  assert.match(FRAG, /if \(uOrtho == 1\) \{ o = vPos - d \* \(4\.0 \* uBoxHalf\); \}/);
  assert.match(FRAG, /exp2\(clamp\(uGamma \* \(log2\(w\) - LOG2_10 \* uWRef\), -40\.0, 40\.0\)\)/);
  assert.match(FRAG, /vec3 e = min\(C \* uVolGain, vec3\(1e30\)\);/);
  assert.match(FRAG, /bool lightBg = dot\(uBg, vec3\(0\.299, 0\.587, 0\.114\)\) > 0\.5;/);

  assert.match(FRAG_STORY, /if \(dlen < 1e-6\) \{ fragColor = vec4\(0\.0\); return; \}/);
  assert.match(FRAG_STORY, /exp2\(clamp\(uGamma \* \(log2\(w\) - LOG2_10 \* uWRef\), -40\.0, 40\.0\)\)/);
  assert.match(FRAG_STORY, /vec3 e = min\(C \* uVolGain, vec3\(1e30\)\);/);
});

test('viewer3d.js hardens clip planes, gradAt scale, star/dust shaders, LOD hysteresis, disposal, and resize/DPR', () => {
  const src = readRepoFile('portals/cgm/js/viewer3d.js');
  // Clip planes and ortho box half + L1 gradient scale
  assert.match(src, /cA = \(uClipMin \* uBoxHalf - o\) \* cInv, cB = \(uClipMax \* uBoxHalf - o\) \* cInv;/);
  assert.match(src, /U\.uBoxHalf\.value = half\("L0"\); U\.uL1Half\.value = half\("L1"\);/);
  assert.match(src, /s \*= uL1Half \/ hl\(l\);/);
  assert.doesNotMatch(src, /s \*= 100\.0 \/ hl\(l\);/);

  // Star/dust fixes: uGasIsNH, safe length(p), smooth ms blend, starDustVal fade-in, post-floor crisp/bloom, lightBg
  assert.match(src, /float gv = lg >= 0 && uGasIsNH == 1 \? gasVal\(p, lg\) : \(lw >= 0 \? wVal\(p, lw\) : 0\.0\);/);
  assert.match(src, /float pl = length\(p\);/);
  assert.match(src, /float cosTh = dot\(pl > 1e-5 \? p \/ pl : vec3\(0\.0, 0\.0, 1\.0\), d\);/);
  // Atlas semantics restored (stardust audit 2): keep >= 88.5% of the finer level through the LOD band (starDustVal still fades in)
  assert.match(src, /sv = mix\(starVal\(p, cs\), sv, mix\(0\.885, 1\.0, ms\)\)/);
  assert.match(src, /float starDustVal\(vec3 p, int l\)/);
  assert.match(src, /vec3 g = lightBg \? mix\(uBg, gas, gm \* \(starOn \? uGasW : 1\.0\) \* \(1\.0 - occ\)\) \* \(starOn \? dustT : 1\.0\)/);

  // LOD hysteresis & non-recursive bindAll from draw
  assert.match(src, /const th1 = \(curWinIdx >= 1 \? 0\.96 : 0\.84\) \* half\("L2"\);/);
  assert.match(src, /const th2 = \(curWinIdx >= 2 \? 0\.96 : 0\.84\) \* half\("L3"\);/);
  assert.match(src, /function bindAll\(wInstant = false, skipRender = false\)/);
  assert.match(src, /calcWinIdx\(\) !== curWinIdx\) bindAll\(false, true\);/);

  // Disposal guards & cleanup + moveRT (incl. VRAM budget) + hidden resize guard + calibrate bufPx sig
  assert.match(src, /if \(rqId\) cancelAnimationFrame\(rqId\); rqId = 0; rq = false; clearTimeout\(endT\); endT = 0; clearTimeout\(calResizeT\); calResizeT = 0;/);
  assert.match(src, /disposeObj\(accRT\); disposeObj\(moveRT\);/);
  assert.match(src, /moveRT\.width \* moveRT\.height/);
  assert.match(src, /function setPR\(pr\) \{ if \(disposed \|\| stage\.clientWidth < 2 \|\| stage\.clientHeight < 2\) return;/);
  assert.match(src, /function resize\(\) \{ if \(disposed \|\| stage\.clientWidth < 2 \|\| stage\.clientHeight < 2\) return;/);
  assert.match(src, /calResizeT = setTimeout\(calibrate, 250\);/);
  assert.match(src, /\|px\$\{Math\.round\(bufPx \/ 2e5\)\}/);
});

test('unified3d/index.html hardens Doppler ribbon clipping, ortho/HiDPI overlays, DPR watcher, auto-orbit WebGPU, and SVO fetch abort', () => {
  const src = readRepoFile('portals/unified3d/index.html');
  // Pairwise clipped Doppler ribbon
  assert.match(src, /attribute vec3 other; attribute float side; attribute vec3 aColor; attribute vec3 aOtherColor;/);
  assert.match(src, /if \(a\.w <= 1e-3 && b\.w <= 1e-3\)/);
  assert.match(src, /rg\.setAttribute\("other", new T\.BufferAttribute\(rOther, 3\)\);/);

  // Orthographic + HiDPI overlay shaders
  assert.match(src, /vViewDir = projectionMatrix\[3\]\[3\] > 0\.5 \? vec3\(0\.0, 0\.0, 1\.0\) : \(mvLen > 1e-5 \? -mv\.xyz \/ mvLen : vec3\(0\.0, 0\.0, 1\.0\)\);/);
  assert.match(src, /float sizePx = projectionMatrix\[3\]\[3\] > 0\.5 \? uSize : uSize \* \(280\.0 \/ max\(40\.0, -mv\.z\)\);/);
  assert.match(src, /gl_PointSize = clamp\(sizePx, 4\.0 \* uPr, 22\.0 \* uPr\);/);
  assert.match(src, /mat\.uniforms\.uPr\.value = prNow;/);

  // DPR watcher, auto-orbit WebGPU render hook, SVO AbortController
  assert.match(src, /function watchUnifiedDpr\(\)/);
  assert.match(src, /unifiedDprMq\?\.removeEventListener\("change", handleUnifiedDprChange\)/);
  assert.match(src, /v\.hooks\.onDraw = \(renderMs\) => \{\s*recordTelemetryFrame\(renderMs\);\s*scheduleWebGpuRenderHook\?\.\(\);\s*scheduleView3dRules\(\);\s*\};/);
  assert.match(src, /svoBricksAbort\?\.abort\(\);/);
  assert.match(src, /signal: abortCtrl\.signal,/);
});

const unusedVolLoader = {
  load: async () => {
    throw new Error('unused loader');
  },
};

function makeVolStubRenderer() {
  return {
    initTexture() {},
    copyTextureToTexture3D() {},
    getContext() {
      return null;
    },
  };
}

test('volcore setSynthetic rejects empty, truncated, non-cubic, oversized, non-Uint8Array buffers and invalid keys', async () => {
  const { T, createdTextures } = makeStubThree();
  const core = createVolCore({
    T,
    renderer: makeVolStubRenderer(),
    manifest: { levels: { L0: { n: 4, half_kpc: 400 } }, gas: { fields: {} } },
    loader: unusedVolLoader,
  });

  await assert.rejects(() => core.setSynthetic('nH', 'L0', new Uint8Array(0)), /empty/i);
  await assert.rejects(() => core.setSynthetic('nH', 'L0', new Uint8Array(63)), /not a cube/i);
  await assert.rejects(() => core.setSynthetic('nH', 'L0', new Uint8Array(24)), /not a cube/i);
  await assert.rejects(() => core.setSynthetic('nH', 'L0', new Uint8Array(65)), /not a cube/i);
  await assert.rejects(() => core.setSynthetic('nH', 'L0', null), /Uint8Array/i);
  await assert.rejects(() => core.setSynthetic('nH', 'L0', new Float32Array(64)), /Uint8Array/i);
  await assert.rejects(() => core.setSynthetic('', 'L0', new Uint8Array(64)), /non-empty strings/i);
  await assert.rejects(() => core.setSynthetic('nH', '', new Uint8Array(64)), /non-empty strings/i);

  assert.equal(createdTextures.length, 0, 'invalid synthetic inputs must not allocate textures');
  assert.equal(core.gpuBytes(), 0);
  core.dispose();
});

test('volcore setSynthetic rejects after dispose and cleans up previous entry when replaced', async () => {
  const { T, createdTextures } = makeStubThree();
  const core = createVolCore({
    T,
    renderer: makeVolStubRenderer(),
    manifest: { levels: { L0: { n: 2, half_kpc: 400 } }, gas: { fields: {} } },
    loader: unusedVolLoader,
    slices: 1,
  });

  const first = core.setSynthetic('nH', 'L0', new Uint8Array(8).fill(1), { vmin: -4, vmax: 0 });
  const firstErr = first.catch((e: Error) => e);
  const second = core.setSynthetic('nH', 'L0', new Uint8Array(8).fill(2), { vmin: -3, vmax: 1 });
  assert.match(String(await firstErr), /dropped/);
  core.pump();
  core.pump();
  const entry = await second;
  assert.equal(entry.state, 'ready');
  assert.equal(core.field('nH').vmin, -3);
  assert.equal(core.field('nH').vmax, 1);

  const beforeDispose = createdTextures.length;
  core.dispose();
  await assert.rejects(
    () => core.setSynthetic('T', 'L0', new Uint8Array(8).fill(5)),
    /disposed/i,
  );
  assert.equal(createdTextures.length, beforeDispose, 'post-dispose setSynthetic must not allocate textures');
});

test('volcore request rejects invalid dimensions, truncated/mismatched buffers, empty loader results, and handles sync onQueued', async () => {
  const { T, createdTextures } = makeStubThree();
  const responses: Record<string, () => Promise<unknown>> = {
    empty: async () => null,
    badN: async () => ({ n: 0, data: new Uint8Array(0), ms: 1, format: 'raw' }),
    floatN: async () => ({ n: 2.5, data: new Uint8Array(16), ms: 1, format: 'raw' }),
    trunc: async () => ({ n: 4, data: new Uint8Array(63), ms: 1, format: 'raw' }),
    nonU8: async () => ({ n: 2, data: new Float32Array(8), ms: 1, format: 'raw' }),
    vx: async () => ({ n: 2, data: new Uint8Array(8).fill(128), ms: 1, format: 'raw' }),
    vy: async () => ({ n: 3, data: new Uint8Array(27).fill(128), ms: 1, format: 'raw' }),
    vz: async () => ({ n: 2, data: new Uint8Array(8).fill(128), ms: 1, format: 'raw' }),
  };
  const core = createVolCore({
    T,
    renderer: makeVolStubRenderer(),
    manifest: { levels: { L0: { n: 2, half_kpc: 400 } }, gas: { fields: {} } },
    loader: {
      load: (_kind: string, key: string) => responses[key](),
    },
  });

  await assert.rejects(() => core.request('', 'L0'), /non-empty strings/i);
  await assert.rejects(() => core.request('nH', null), /non-empty strings/i);
  await assert.rejects(() => core.request('empty', 'L0'), /empty loader result/i);
  await assert.rejects(() => core.request('badN', 'L0'), /invalid.*dimension/i);
  await assert.rejects(() => core.request('floatN', 'L0'), /invalid.*dimension/i);
  await assert.rejects(() => core.request('trunc', 'L0'), /buffer length 63 !== expected 64/i);
  await assert.rejects(() => core.request('nonU8', 'L0'), /Uint8Array/i);
  await assert.rejects(() => core.request('vel', 'L0'), /dimension mismatch/i);

  for (const k of ['empty', 'badN', 'floatN', 'trunc', 'nonU8', 'vel']) {
    assert.equal(core.state(k, 'L0'), 'failed');
  }
  assert.equal(createdTextures.length, 0, 'rejected loads must never allocate GPU textures');
  core.dispose();

  let syncCore: any;
  syncCore = createVolCore({
    T,
    renderer: makeVolStubRenderer(),
    manifest: { levels: { L0: { n: 2, half_kpc: 400 } }, gas: { fields: { nH: { vmin: -6, vmax: 1 } } } },
    loader: {
      load: async () => ({ n: 2, data: new Uint8Array(8).fill(77), ms: 1, format: 'raw' }),
    },
    slices: 4,
    onQueued: () => {
      syncCore.pump();
    },
  });
  const entry = await syncCore.request('nH', 'L0', 0);
  assert.equal(entry.state, 'ready');
  assert.equal(syncCore.has('nH', 'L0'), true);
  syncCore.dispose();
});

test('volcore sanitizes NaN, Infinity, inverted, and vmin===vmax ranges while preserving valid field metadata', async () => {
  const { T } = makeStubThree();
  const validMeta = { vmin: -6, vmax: 1, label: 'Hydrogen' };
  const core = createVolCore({
    T,
    renderer: makeVolStubRenderer(),
    manifest: {
      levels: {
        L0: { n: Number.NaN, half_kpc: -50 },
        L1: { n: 2, half_kpc: Number.POSITIVE_INFINITY },
        L2: { n: 0, half_kpc: 0 },
      },
      gas: {
        vectors: { v: { V: -250 } },
        fields: {
          nH: validMeta,
          equal: { vmin: 5, vmax: 5 },
          zero: { vmin: 0, vmax: 0 },
          maxVal: { vmin: Number.MAX_VALUE, vmax: Number.MAX_VALUE },
          inverted: { vmin: 7, vmax: 3 },
          nanBoth: { vmin: Number.NaN, vmax: Number.NaN },
          infHi: { vmin: -2, vmax: Number.POSITIVE_INFINITY },
          infLo: { vmin: Number.NEGATIVE_INFINITY, vmax: 4 },
        },
      },
    },
    loader: unusedVolLoader,
  });

  assert.equal(core.field('nH'), validMeta);
  for (const key of ['equal', 'zero', 'maxVal', 'inverted', 'nanBoth', 'infHi', 'infLo']) {
    const f = core.field(key);
    assert.ok(Number.isFinite(f.vmin), `${key}.vmin must be finite`);
    assert.ok(Number.isFinite(f.vmax), `${key}.vmax must be finite`);
    assert.ok(f.vmax > f.vmin, `${key}.vmax (${f.vmax}) must exceed vmin (${f.vmin})`);
  }
  assert.equal(core.field('inverted').vmin, 3);
  assert.equal(core.field('inverted').vmax, 7);
  assert.deepEqual(core.field('nanBoth'), { vmin: 0, vmax: 1 });
  assert.deepEqual(core.field('infHi'), { vmin: -2, vmax: -1 });
  assert.deepEqual(core.field('infLo'), { vmin: 3, vmax: 4 });
  assert.deepEqual(core.field('vel'), { vmin: -600, vmax: 600 });
  assert.equal(core.levelHalf('L0'), 400);
  assert.equal(core.levelHalf('L1'), 100);
  assert.equal(core.levelHalf('L2'), 25);

  const l2Prom = core.setSynthetic('l2only', 'L2', new Uint8Array(8).fill(9), {
    vmin: Number.NaN,
    vmax: Number.NaN,
  });
  core.pump();
  await l2Prom;
  assert.deepEqual(core.field('l2only'), { vmin: 0, vmax: 1 });

  const U = {
    uGas0: { value: null },
    uGas1: { value: null },
    uGas2: { value: null },
    uGasHave: { value: new T.Vector3() },
    uVel0: { value: null },
    uVel1: { value: null },
    uVel2: { value: null },
    uVelHave: { value: new T.Vector3() },
    uW0: { value: null },
    uW1: { value: null },
    uW2: { value: null },
    uWHave: { value: new T.Vector3() },
    uGasRange: { value: new T.Vector2() },
    uWRange: { value: new T.Vector2() },
    uVelV: { value: 0 },
    uN: { value: 0 },
  };
  core.bind(U, { color: 'equal', weight: 'inverted', vel: false, empty1: {}, empty4: {} });
  assert.ok(Number.isFinite(U.uGasRange.value.x) && U.uGasRange.value.y > U.uGasRange.value.x);
  assert.equal(U.uWRange.value.x, 3);
  assert.equal(U.uWRange.value.y, 7);
  assert.equal(U.uN.value, 256);

  core.bind(U, { color: null, weight: null, vel: true, empty1: {}, empty4: {} });
  assert.equal(U.uVelV.value, 600);
  core.dispose();
});

test('volcore sanitizes slices/budgetMs/budgetBytes options, prewarm args, and raw WebGL slice uploads', async () => {
  const { T } = makeStubThree();
  const uploaded: Array<{ z0: number; depth: number; bytes: number; first: number }> = [];
  const gl = {
    TEXTURE_3D: 0x806f,
    UNPACK_ALIGNMENT: 0x0cf5,
    RGBA: 0x1908,
    RED: 0x1903,
    UNSIGNED_BYTE: 0x1401,
    pixelStorei() {},
    texSubImage3D(
      _target: number,
      _level: number,
      _x: number,
      _y: number,
      z0: number,
      _w: number,
      _h: number,
      depth: number,
      _fmt: number,
      _type: number,
      data: Uint8Array,
    ) {
      uploaded.push({ z0, depth, bytes: data.length, first: data[0] });
    },
  };
  const texMap = new WeakMap<object, { __webglTexture: object }>();
  const renderer = {
    initTexture(tex: object) {
      texMap.set(tex, { __webglTexture: {} });
    },
    properties: {
      get(tex: object) {
        return texMap.get(tex) ?? {};
      },
    },
    state: {
      bindTexture() {},
      unbindTexture() {},
    },
    copyTextureToTexture3D() {
      throw new Error('should use raw texSubImage3D path');
    },
    getContext() {
      return gl;
    },
  };

  const core = createVolCore({
    T,
    renderer,
    manifest: { levels: { L0: { n: 2, half_kpc: 400 } }, gas: { fields: {} } },
    loader: unusedVolLoader,
    slices: 0,
    budgetMs: Number.NaN,
    budgetBytes: Number.NaN,
  });
  assert.ok(SLICES_DEFAULT >= 1);

  await assert.rejects(() => core.prewarm({ r8: 1, n: 0 }), /invalid prewarm dimension/i);
  await assert.rejects(() => core.prewarm({ r8: 1, n: -2 }), /invalid prewarm dimension/i);
  await core.prewarm({ r8: -3, rgba: Number.NaN, n: 2 });
  assert.equal(core.gpuBytes(), 0);

  const backing = new Uint8Array(20).fill(0);
  const view = backing.subarray(5, 13);
  view.fill(42);
  const p1 = core.setSynthetic('sub', 'L0', view);
  const res1 = core.pump();
  assert.equal(res1.uploadedSlices, 2);
  assert.equal(uploaded.length, 1);
  assert.equal(uploaded[0].bytes, 8);
  assert.equal(uploaded[0].first, 42);
  await p1;
  assert.equal(core.has('sub', 'L0'), true, 'NaN budgetBytes must not evict valid cube');

  const badProm = core.setSynthetic('bad', 'L0', new Uint8Array(8).fill(1));
  const badErr = badProm.catch((e: Error) => e);
  const goodProm = core.setSynthetic('good', 'L0', new Uint8Array(8).fill(99));
  core.entries.get('bad|L0').src.image.data = new Uint8Array(3);
  core.pump();
  assert.match(String(await badErr), /truncated slice buffer/i);
  assert.equal(core.state('bad', 'L0'), 'failed');
  assert.equal(core.stats.uploadErrors, 1);
  assert.equal((await goodProm).state, 'ready');
  assert.equal(core.has('good', 'L0'), true);
  assert.ok(Number.isFinite(core.gpuBytes()));

  core.pool.r8.push({ userData: { n: Number.NaN }, dispose() {} });
  core.entries.get('good|L0').bytes = Number.NaN;
  assert.ok(Number.isFinite(core.gpuBytes()));
  core.dispose();

  // Invalid pool texture dimensions count as 0 bytes in both gpuBytes() and evict()
  let invalidDisposed = 0;
  let validDisposed = 0;
  const evictCore = createVolCore({
    T,
    renderer: makeVolStubRenderer(),
    manifest: { levels: { L0: { n: 2, half_kpc: 400 } }, gas: { fields: {} } },
    loader: unusedVolLoader,
    budgetBytes: 8,
    slices: 2,
  });
  const fitProm = evictCore.setSynthetic('fit', 'L0', new Uint8Array(8).fill(7));
  // Push pooled textures after setSynthetic() so allocate() does not consume the valid n=2 slot before evict()
  evictCore.pool.r8.push({ userData: { pool: 'r8', n: 2 }, dispose() { validDisposed++; } });
  evictCore.pool.r8.push({ userData: { pool: 'r8', n: -1 }, dispose() { invalidDisposed++; } });
  evictCore.pump();
  await fitProm;
  assert.equal(invalidDisposed, 1, 'invalid pooled texture should be popped/disposed');
  assert.equal(validDisposed, 1, 'valid pooled texture must also be evicted without under-counting total');
  assert.ok(evictCore.gpuBytes() <= 8, `expected gpuBytes <= 8, got ${evictCore.gpuBytes()}`);
  evictCore.dispose();
});
