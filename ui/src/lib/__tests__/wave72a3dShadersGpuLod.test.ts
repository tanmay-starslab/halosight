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

function loadCreateVolCore(): (opts: Record<string, unknown>) => any {
  const raw = readRepoFile('portals/shared/js/volcore.js');
  const body = raw
    .replace(/^import\s+[^\n]+\n/gm, '')
    .replace(/^export\s+/gm, '') + '\nreturn { createVolCore };';
  const factory = new Function('makeLoader', 'packVelocityOffThread', 'VEL_COMP_KEYS', body);
  const mod = factory(
    () => {
      throw new Error('unexpected default makeLoader');
    },
    async () => new Uint8Array(0),
    ['vx', 'vy', 'vz'],
  );
  return mod.createVolCore;
}
const createVolCore = loadCreateVolCore();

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
