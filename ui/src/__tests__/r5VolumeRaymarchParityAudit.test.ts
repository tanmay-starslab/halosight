import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { buildOfflineVolumeHtml, parseExportCube } from '../lib/offlineVolumeHtml';

const REPO_ROOT = (() => {
  const fromCwd = path.resolve(process.cwd(), '..');
  if (fs.existsSync(path.join(fromCwd, 'portals', 'shared', 'js', 'raymarch.js'))) return fromCwd;
  let dir = path.dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 8; i++) {
    if (fs.existsSync(path.join(dir, 'portals', 'shared', 'js', 'raymarch.js'))) return dir;
    dir = path.dirname(dir);
  }
  return fromCwd;
})();

function stripGlslComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
}

function normalizeWs(src: string): string {
  return stripGlslComments(src).replace(/\s+/g, ' ').trim();
}

const GLSL_FN_HEADER_RE =
  /^\s*(?:highp|mediump|lowp)?\s*(?:void|bool|int|uint|float|vec[234]|ivec[234]|uvec[234]|bvec[234])\s+([A-Za-z_]\w*)\s*\([^)]*\)\s*\{/gm;

function extractGlslFunction(rawSrc: string, name: string): string {
  const src = stripGlslComments(rawSrc);
  GLSL_FN_HEADER_RE.lastIndex = 0;
  let m: RegExpExecArray | null = null;
  while ((m = GLSL_FN_HEADER_RE.exec(src)) !== null) {
    if (m[1] === name) break;
  }
  assert.ok(m, `GLSL function ${name}() not found`);
  const openIdx = src.indexOf('{', m.index + m[0].length - 1);
  assert.ok(openIdx >= 0, `opening brace missing for ${name}()`);
  let depth = 0;
  for (let i = openIdx; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') {
      depth--;
      if (depth === 0) return normalizeWs(src.slice(m.index, i + 1));
    }
  }
  throw new Error(`closing brace missing for ${name}()`);
}

function findRaymarchFiles(rootDir: string): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    if (!fs.existsSync(dir)) return;
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (ent.name === 'node_modules' || ent.name === '.git') continue;
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(full);
      else if (ent.isFile() && ent.name === 'raymarch.js') out.push(path.relative(REPO_ROOT, full));
    }
  };
  walk(rootDir);
  return out.sort();
}

function makeStubThree() {
  class Vector2 {
    constructor(public x = 0, public y = 0) {}
    set(x: number, y: number) {
      this.x = x;
      this.y = y;
      return this;
    }
  }
  class Vector3 {
    constructor(public x = 0, public y = 0, public z = 0) {}
    set(x: number, y: number, z: number) {
      this.x = x;
      this.y = y;
      this.z = z;
      return this;
    }
  }
  class Vector4 {
    constructor(public x = 0, public y = 0, public z = 0, public w = 0) {}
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
  class Data3DTexture {
    image: { data: Uint8Array; width: number; height: number; depth: number };
    format = 0;
    needsUpdate = false;
    constructor(data: Uint8Array, width: number, height: number, depth: number) {
      this.image = { data, width, height, depth };
    }
    dispose() {}
  }
  class ShaderMaterial {
    vertexShader: string;
    fragmentShader: string;
    uniforms: Record<string, { value: unknown }>;
    blending: number;
    blendEquation: number;
    blendSrc: number;
    blendDst: number;
    blendSrcAlpha: number;
    blendDstAlpha: number;
    blendAlpha = 1;
    constructor(opts: {
      vertexShader: string;
      fragmentShader: string;
      uniforms: Record<string, { value: unknown }>;
      blending: number;
      blendEquation: number;
      blendSrc: number;
      blendDst: number;
      blendSrcAlpha: number;
      blendDstAlpha: number;
    }) {
      this.vertexShader = opts.vertexShader;
      this.fragmentShader = opts.fragmentShader;
      this.uniforms = opts.uniforms;
      this.blending = opts.blending;
      this.blendEquation = opts.blendEquation;
      this.blendSrc = opts.blendSrc;
      this.blendDst = opts.blendDst;
      this.blendSrcAlpha = opts.blendSrcAlpha;
      this.blendDstAlpha = opts.blendDstAlpha;
    }
    dispose() {}
  }
  return {
    Vector2,
    Vector3,
    Vector4,
    DataTexture,
    Data3DTexture,
    ShaderMaterial,
    RedFormat: 1022,
    RGBAFormat: 1023,
    UnsignedByteType: 1009,
    LinearFilter: 1006,
    GLSL3: '300 es',
    BackSide: 1,
    CustomBlending: 5,
    AddEquation: 100,
    SrcAlphaFactor: 204,
    OneMinusSrcAlphaFactor: 205,
    OneFactor: 201,
    ZeroFactor: 200,
    ConstantAlphaFactor: 32771,
    OneMinusConstantAlphaFactor: 32772,
  };
}

test('R5 raymarch discovery & core GLSL helper parity across portals/shared and portals/learn', async () => {
  const discovered = [
    ...findRaymarchFiles(path.join(REPO_ROOT, 'portals')),
    ...findRaymarchFiles(path.join(REPO_ROOT, 'ui', 'src')),
  ].sort();
  assert.deepEqual(discovered, [
    'portals/learn/shared/js/raymarch.js',
    'portals/shared/js/raymarch.js',
  ]);

  const shared = await import(pathToFileURL(path.join(REPO_ROOT, 'portals/shared/js/raymarch.js')).href);
  const learn = await import(pathToFileURL(path.join(REPO_ROOT, 'portals/learn/shared/js/raymarch.js')).href);

  assert.equal(normalizeWs(learn.VERT), normalizeWs(shared.VERT), 'VERT shader must stay identical');

  const coreHelpers = [
    'dec', 'dec3', 'hl', 'hv', 'linf',
    'exact1', 'exact3', 'fast1', 'fast3',
    'wAt', 'starAt', 'pick', 'lodLevel',
    'gasVal', 'wVal', 'starVal',
    'velRaw', 'velAt', 'velVal', 'velQ',
    'qAt', 'gradAt', 'tfAt', 'shadeTF',
    'slab', 'hash', 'lutc', 'asinhf', 'lupton',
  ];
  for (const fn of coreHelpers) {
    assert.equal(
      extractGlslFunction(learn.FRAG, fn),
      extractGlslFunction(shared.FRAG, fn),
      `GLSL helper ${fn}() drifted between shared and learn raymarch.js`,
    );
  }
  for (const fn of ['focW', 'capF', 'capT']) {
    assert.equal(
      extractGlslFunction(learn.FRAG_STORY, fn),
      extractGlslFunction(shared.FRAG_STORY, fn),
      `STORY helper ${fn}() drifted between shared and learn raymarch.js`,
    );
  }

  // Verify gasAt differs only by learn's intentional uMode == 2 EPS_REF range shift
  assert.equal(
    extractGlslFunction(learn.FRAG, 'gasAt'),
    extractGlslFunction(shared.FRAG, 'gasAt')
      .replace(
        'float h = hl(l);',
        'float h = hl(l); vec2 r = (uMode == 2 && uVq == 0) ? (uGasRange - vec2(EPS_REF)) : uGasRange;',
      )
      .replaceAll('uGasRange)', 'r)'),
  );

  // Jitter formula parity across all 4 variants
  const jitRe = /float jit = fract\(52\.9829189 \* fract\(dot\(gl_FragCoord\.xy \+ 5\.588238 \* float\(uFrame & 63\), vec2\(0\.06711056, 0\.00583715\)\)\)\)/;
  for (const [label, src] of [
    ['shared.FRAG', shared.FRAG],
    ['shared.FRAG_STORY', shared.FRAG_STORY],
    ['learn.FRAG', learn.FRAG],
    ['learn.FRAG_STORY', learn.FRAG_STORY],
  ] as const) {
    assert.match(src, jitRe, `${label}: interleaved-gradient jitter formula mismatch`);
  }
});

test('R5 raymarch shader invariants: zero-direction rays, step clamping, early termination, NaN/Inf/zero-opacity guards, and blend parity', async () => {
  const shared = await import(pathToFileURL(path.join(REPO_ROOT, 'portals/shared/js/raymarch.js')).href);
  const learn = await import(pathToFileURL(path.join(REPO_ROOT, 'portals/learn/shared/js/raymarch.js')).href);

  const variants: Array<[string, string, boolean, boolean]> = [
    ['shared.FRAG', shared.FRAG, false, true],
    ['shared.FRAG_STORY', shared.FRAG_STORY, true, true],
    ['shared.applyEmissionMode(offset)', shared.applyEmissionMode(shared.FRAG, 'offset'), false, true],
    ['shared.applyEmissionMode(shift)', shared.applyEmissionMode(shared.FRAG, 'shift'), false, true],
    ['shared.applyEmissionMode(cloudy)', shared.applyEmissionMode(shared.FRAG, 'cloudy'), false, true],
    ['learn.FRAG', learn.FRAG, false, false],
    ['learn.FRAG_STORY', learn.FRAG_STORY, true, false],
  ];

  for (const [label, src, isStory, isShared] of variants) {
    // Zero-direction / NaN ray guards + sign-preserving component clamp before 1/d
    assert.doesNotMatch(src, /normalize\(vPos - uCamDisk\)/, `${label}: unguarded perspective normalize`);
    assert.doesNotMatch(src, /normalize\(uCamDir\)/, `${label}: unguarded ortho normalize(uCamDir)`);
    assert.match(src, /dlen < 1e-6/, `${label}: missing dlen < 1e-6 guard`);
    assert.match(src, /!\(dlen >= 1e-6\)/, `${label}: missing NaN-safe dlen guard`);
    assert.match(
      src,
      /d = mix\(d, mix\(vec3\(-1e-7\), vec3\(1e-7\), step\(vec3\(0\.0\), d\)\), vec3\(lessThan\(abs\(d\), vec3\(1e-7\)\)\)\);/,
      `${label}: missing sign-preserving zero-component ray guard`,
    );

    // Step size / step count clamping & NaN/Inf safety
    assert.match(src, /if \(!\(tl > 1e-7 \* uHalf\.x\)/, `${label}: missing NaN-safe segment length guard`);
    assert.match(src, /float nSafe = uN >= 1\.0 \? uN : 1\.0, spvSafe = uSpv > 1e-4 \? uSpv : 1e-4;/, `${label}: missing uN/uSpv guards`);
    assert.match(src, /if \(!\(dt > tl \/ 4096\.0\)\) dt = tl \/ 4096\.0;/, `${label}: missing dt lower/NaN clamp`);
    assert.match(src, /int n = clamp\(int\(ceil\(min\(tl \/ dt, 4096\.0\)\)\), 1, 4096\);/, `${label}: missing n [1, 4096] clamp`);
    assert.match(src, /if \(!\(hw > 0\.0\)\) continue;/, `${label}: missing NaN-safe hw > 0 guard`);

    // Smoothstep & mask guards (prevent GLSL ES 3.00 smoothstep(edge0 >= edge1) UB)
    assert.match(src, /float nearF = uNear\.y > uNear\.x \? smoothstep\(uNear\.x, uNear\.y, tk\) : 1\.0;/, `${label}: unguarded uNear smoothstep`);
    assert.doesNotMatch(src, /h \* smoothstep\(uNear\.x, uNear\.y, tk\)/, `${label}: stale unguarded uNear smoothstep`);
    if (!isStory) {
      assert.match(src, /if \(gHave\.x > 0\.0 && uMask0 > 0\.0\)/, `${label}: unguarded uMask0 limb smoothstep`);
    }

    // Zero/negative/NaN opacity & emission clamping
    assert.match(src, /kappa = uVolK \* uOpacity \* uOpacity;/, `${label}: missing canonical kappa formula`);
    assert.match(src, /if \(!\(uVolK > 0\.0 && uOpacity > 0\.0\)\) kappa = 0\.0;/, `${label}: missing NaN/zero/negative kappa guard`);
    assert.match(src, /vec3 e = min\(C \* uVolGain, vec3\(1e30\)\);/, `${label}: missing emissive 1e30 cap`);
    assert.match(src, /e = max\(e, vec3\(0\.0\)\);/, `${label}: missing negative emissive clamp`);

    // Early-ray termination thresholds
    if (isStory) {
      assert.match(src, /if \(k >= n \|\| it >= 4096 \|\| A > 0\.99\) break;/, `${label}: missing story early-ray termination`);
      assert.match(src, /if \(k1 > k0 && m > k0 && m > 0\.0\)/, `${label}: missing uKnee m > 0 guard`);
      assert.match(src, /fragColor = vec4\(min\(e, vec3\(1\.0\)\), clamp\(A, 0\.0, 1\.0\)\);/, `${label}: missing clamped premultiplied alpha`);
    } else {
      assert.match(
        src,
        /if \(k >= n \|\| it >= 4096 \|\| \(uMode == 1 && A > 0\.99 && ls < 0\)\) break;/,
        `${label}: missing volume early-ray termination`,
      );
      assert.match(src, /bool doGas = lg >= 0 && !\(uMode == 1 && A > 0\.99\);/, `${label}: missing segment early termination`);
    }

    // Shared-specific ortho / macrocell / maskT float->int overflow guards
    if (isShared) {
      assert.match(
        src,
        /if \(!\(mk\.y > ta && mk\.x < ta \+ tl\)\) continue;/,
        `${label}: missing NaN-safe maskT interval skip`,
      );
      assert.match(
        src,
        /clamp\(floor\(\(mk\.x - ta\) \/ h - jit\), 0\.0, float\(n\)\)/,
        `${label}: missing maskT k0 float->int clamp`,
      );
      assert.match(
        src,
        /clamp\(ceil\(\(mk\.y - ta\) \/ h - jit\) \+ 1\.0, 0\.0, float\(n\)\)/,
        `${label}: missing maskT n float->int clamp`,
      );
      if (!isStory) {
        assert.match(src, /uOrtho == 1 \? !\(dirLen >= 1e-6\) : !\(dlen >= 1e-6\)/, `${label}: missing ortho zero-dir guard`);
        assert.match(src, /cw = max\(16\.0 \* h \/ max\(uN, 1\.0\), 1e-9\)/, `${label}: missing macroExit cw guard`);
        assert.match(src, /clamp\(floor\(\(te - ta\) \/ h - jit\), 0\.0, float\(n\)\)/, `${label}: missing macroExit k float->int clamp`);
      }
    }

    // Lupton & velQ safety
    assert.match(src, /if \(!\(uStarS0 > 0\.0\)\) return vec3\(0\.0\);/, `${label}: missing uStarS0 > 0 guard`);
    assert.match(src, /abs\(qI\) > 1e-6 \? asinhf\(qI\) \/ qI : 1\.0/, `${label}: missing uStarQ zero guard`);
    assert.match(src, /if \(ax > 1e10\) return/, `${label}: missing asinhf large-x overflow guard`);
    assert.match(src, /return s \* log\(ax \+ sqrt\(ax \* ax \+ 1\.0\)\);/, `${label}: missing asinhf sign-folded float32 cancellation guard`);
    assert.match(src, /1e-6 \* max\(uHalf\.x, 0\.0\)/, `${label}: missing scale-invariant velQ radius guard`);
  }

  // Blend state and constructor guard parity between shared and learn
  const T = makeStubThree();
  for (const badN of [0, -8, Number.NaN, Number.POSITIVE_INFINITY]) {
    const sMat = shared.makeMaterial(T, { n: badN });
    const lMat = learn.makeMaterial(T, { n: badN });
    assert.equal(sMat.uniforms.uN.value, 256);
    assert.equal(lMat.uniforms.uN.value, 256);
    assert.equal(sMat.material.blendSrc, lMat.material.blendSrc);
    assert.equal(sMat.material.blendDst, lMat.material.blendDst);
    assert.equal(sMat.material.blendSrcAlpha, lMat.material.blendSrcAlpha);
    assert.equal(sMat.material.blendDstAlpha, lMat.material.blendDstAlpha);
  }
  const sStory = shared.makeStoryMaterial(T, { n: 128 });
  const lStory = learn.makeStoryMaterial(T, { n: 128 });
  assert.equal(sStory.uniforms.uN.value, 128);
  assert.equal(lStory.uniforms.uN.value, 128);
  assert.equal(sStory.material.blendSrc, T.ConstantAlphaFactor);
  assert.equal(lStory.material.blendSrc, T.ConstantAlphaFactor);
  assert.equal(sStory.material.blendDst, T.OneMinusConstantAlphaFactor);
  assert.equal(lStory.material.blendDst, T.OneMinusConstantAlphaFactor);
  assert.equal(sStory.material.blendSrcAlpha, lStory.material.blendSrcAlpha);
  assert.equal(sStory.material.blendDstAlpha, lStory.material.blendDstAlpha);
});

test('R5 raymarch numerical math verification: step clamp, maskT clamp, jitter bounds, kappa, asinhf/lupton, uKnee, and offline HTML shader', () => {
  const fract = (x: number) => x - Math.floor(x);
  const clamp = (x: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, x));

  // Interleaved-gradient jitter always in [0, 1)
  for (let frame = 0; frame < 64; frame++) {
    for (let px = 0; px < 25; px++) {
      const fx = px * 17.5 + 0.5;
      const fy = px * 31.5 + 0.5;
      const j = fract(52.9829189 * fract((fx + 5.588238 * (frame & 63)) * 0.06711056 + (fy + 5.588238 * (frame & 63)) * 0.00583715));
      assert.ok(Number.isFinite(j) && j >= 0 && j < 1, `jitter out of [0, 1): ${j}`);
    }
  }

  // Step size & count clamping for degenerate and extreme inputs
  const stepParams = (tl: number, dv: number, uN: number, uSpv: number) => {
    const nSafe = uN >= 1 ? uN : 1;
    const spvSafe = uSpv > 1e-4 ? uSpv : 1e-4;
    let dt = (2 * (dv > 1e-9 ? dv : 1e-9)) / nSafe / spvSafe;
    if (!(dt > tl / 4096)) dt = tl / 4096;
    const n = clamp(Math.ceil(Math.min(tl / dt, 4096)), 1, 4096);
    const h = tl / n;
    return { dt, n, h };
  };
  for (const [tl, dv, uN, uSpv] of [
    [800, 400, 256, 1],
    [800, 400, 0, 1],
    [800, 400, -16, Number.NaN],
    [800, 0, 256, 0],
    [800, Number.NaN, 256, -5],
    [800, 1.5, 256, 1e6],
    [1e-6, 400, 256, 1],
  ]) {
    const r = stepParams(tl, dv, uN, uSpv);
    assert.ok(Number.isFinite(r.dt) && r.dt > 0, `invalid dt for (${tl}, ${dv}, ${uN}, ${uSpv})`);
    assert.ok(Number.isInteger(r.n) && r.n >= 1 && r.n <= 4096, `invalid n=${r.n}`);
    assert.ok(Number.isFinite(r.h) && r.h > 0 && Math.abs(r.n * r.h - tl) <= 1e-9 * tl);
  }
  // Normal L0 diagonal stays identical to original un-clamped formula
  const normal = stepParams(Math.sqrt(3) * 800, 400, 256, 1);
  assert.equal(normal.n, Math.ceil((Math.sqrt(3) * 800) / ((2 * 400) / 256)));

  // maskT k0/n clamping with uMask0 = 1e9 (previously overflowed 32-bit GLSL int)
  const ta = 0;
  const tl = 800;
  const n = 256;
  const h = tl / n;
  const jit = 0.5;
  const mkX = -1e9;
  const mkY = 1e9;
  const k0 = Math.max(0, Math.trunc(clamp(Math.floor((mkX - ta) / h - jit), 0, n)));
  const nEnd = Math.min(n, Math.trunc(clamp(Math.ceil((mkY - ta) / h - jit) + 1, 0, n)));
  assert.equal(k0, 0);
  assert.equal(nEnd, n);

  // Zero/negative/NaN opacity & volK never produce NaN or negative kappa
  const safeKappa = (volK: number, opacity: number) => {
    let kappa = volK * opacity * opacity;
    if (!(volK > 0 && opacity > 0)) kappa = 0;
    return kappa;
  };
  assert.equal(safeKappa(1.6, 0), 0);
  assert.equal(safeKappa(Number.POSITIVE_INFINITY, 0), 0);
  assert.equal(safeKappa(-2, 0.5), 0);
  assert.equal(safeKappa(Number.NaN, 0.5), 0);
  assert.equal(safeKappa(1.6, Number.NaN), 0);
  assert.equal(safeKappa(1.6, -0.5), 0);
  assert.equal(safeKappa(1.6, 0.5), 0.4);

  // Overflow- and cancellation-safe asinhf and zero-S0 / zero-Q Lupton
  const asinhf = (x: number) => {
    const ax = Math.fround(Math.abs(x));
    const s = x < 0 ? -1 : 1;
    if (ax > 1e10) return s * (Math.log(ax) + 0.69314718);
    return s * Math.log(ax + Math.sqrt(Math.fround(ax * ax) + 1));
  };
  assert.ok(Number.isFinite(asinhf(1e25)));
  assert.ok(Number.isFinite(asinhf(-1e25)));
  assert.ok(Number.isFinite(asinhf(-1e6)) && Math.abs(asinhf(-1e6) - Math.asinh(-1e6)) < 1e-5);
  assert.ok(Math.abs(asinhf(1e11) - Math.asinh(1e11)) < 1e-6);
  const luptonScale = (uStarS0: number, uStarQ: number, I: number) => {
    if (!(uStarS0 > 0) || !(I > 0)) return 0;
    const qI = uStarQ * I;
    return Math.abs(qI) > 1e-6 ? asinhf(qI) / qI : 1;
  };
  assert.equal(luptonScale(0, 8, 1), 0);
  assert.equal(luptonScale(-1, 8, 1), 0);
  assert.equal(luptonScale(Number.NaN, 8, 1), 0);
  assert.equal(luptonScale(1, 0, 10), 1);
  assert.ok(Number.isFinite(luptonScale(1, 8, 1e25)));

  // Soft-knee guard when uKnee.x < 0 and m == 0
  const applyKnee = (e: [number, number, number], k0: number, k1: number) => {
    const c = e.map((v) => Math.max(v, 0));
    const m = Math.max(...c);
    if (k1 > k0 && m > k0 && m > 0) {
      const s = (k0 + (k1 - k0) * (1 - Math.exp(-(m - k0) / (k1 - k0)))) / m;
      return c.map((v) => v * s);
    }
    return c;
  };
  assert.deepEqual(applyKnee([0, 0, 0], -0.1, 1.0), [0, 0, 0]);
  assert.ok(applyKnee([-1, 0.2, 0.5], 0.6, 1.0).every((v) => Number.isFinite(v) && v >= 0));

  // Offline HTML standalone WebGL2 raymarch shader invariants
  const data = new Uint8Array(8 * 8 * 8);
  const lut = new Uint8Array(256 * 4);
  const parsed = parseExportCube({
    n: 8,
    half: 400,
    level: 'L0',
    data,
    stride: 2,
    mask: 400,
    field: 'nH',
    label: 'nH',
    units: 'cm^-3',
    vmin: -7,
    vmax: 1,
    lo: -5,
    hi: -1,
    opacity: 0.6,
    volK: 1.6,
    volGain: 1.8,
    cmap: 'tng_dusk',
    lut,
    camera: { pos: [0, 0, 900], target: [0, 0, 0], up: [0, 1, 0], fov: 40 },
    galaxy: { sim: 'TNG50-1', id: 12, z: 0 },
  });
  assert.ok(typeof parsed !== 'string');
  const html = buildOfflineVolumeHtml(parsed);
  assert.ok(html.includes('lessThan(abs(rd),vec3(1e-7))'));
  assert.ok(html.includes('if(t>e||al>0.995)break;'));
  assert.ok(html.includes('if(uM>0.0)g=mix(bg,g,1.0-smoothstep(0.75*uM,uM,length(cross(uEye,rd))));'));
});
