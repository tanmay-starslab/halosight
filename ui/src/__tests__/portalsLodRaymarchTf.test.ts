// Offline unit tests for R8 Track 6 hardening of:
//   - portals/shared/js/progressive_lod.js
//   - portals/shared/js/raymarch.js
//   - portals/shared/js/tf.js (and parity with portals/learn/shared/js/tf.js)
// Uses the repository's zero-dependency node:test runner (ui/scripts/run-tests.mjs; no vitest installed).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

// @ts-expect-error -- plain JS shared portal module
import * as lod from '../../../portals/shared/js/progressive_lod.js';
// @ts-expect-error -- plain JS shared portal module
import * as raymarch from '../../../portals/shared/js/raymarch.js';
// @ts-expect-error -- plain JS shared portal module
import * as tf from '../../../portals/shared/js/tf.js';

const REPO_ROOT = (() => {
  let dir = path.dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 8; i++) {
    if (fs.existsSync(path.join(dir, 'portals', 'shared', 'js', 'tf.js'))) return dir;
    dir = path.dirname(dir);
  }
  return path.resolve(process.cwd(), '..');
})();

const tick = () => new Promise<void>((r) => setTimeout(r, 0));

const hostileObj = {
  toString() {
    throw new Error('hostile toString');
  },
  valueOf() {
    throw new Error('hostile valueOf');
  },
};

function makeStubThree(withDispose = true) {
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
  }
  class Data3DTexture {
    image: { data: Uint8Array; width: number; height: number; depth: number };
    format = 0;
    needsUpdate = false;
    constructor(data: Uint8Array, width: number, height: number, depth: number) {
      this.image = { data, width, height, depth };
    }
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
  }
  if (withDispose) {
    (ShaderMaterial.prototype as { dispose?: () => void }).dispose = () => {};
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

describe('portals/shared/js/progressive_lod.js hardening', () => {
  test('generateInstantHaloPrior guards symbols, hostile objects, and non-function performance.now', () => {
    const origPerf = globalThis.performance;
    try {
      Object.defineProperty(globalThis, 'performance', {
        configurable: true,
        value: { now: 'not-a-function' },
      });
      const sym = Symbol('hostile');
      const a = lod.generateInstantHaloPrior({
        n: hostileObj,
        field: sym,
        scale: hostileObj,
        datasetId: sym,
        includeStars: false,
      });
      assert.equal(a.stage, lod.LOD_STAGE_INSTANT_PRIOR);
      assert.equal(a.n, 32);
      assert.equal(a.field, 'nH');
      assert.equal(a.scale, 'CGM');
      assert.equal(a.gas.length, 32 ** 3);
      assert.equal(a.stars, null);
      assert.ok(Number.isFinite(a.generatedMs) && a.generatedMs >= 0);

      const b = lod.generateInstantHaloPrior({ n: 16, field: 'OVI', scale: 'ICM', datasetId: 'halo-7' });
      const c = lod.generateInstantHaloPrior({ n: 16, field: 'OVI', scale: 'ICM', datasetId: 'halo-7' });
      assert.deepEqual(b.gas, c.gas);
      assert.deepEqual(b.stars, c.stars);
      assert.equal(b.stars.length, 16 ** 3 * 4);
    } finally {
      Object.defineProperty(globalThis, 'performance', { configurable: true, value: origPerf });
    }
  });

  test('formatLodStatusDescriptor and lodProgressState survive symbols, hostile values, and extreme inputs', () => {
    const sym = Symbol('lvl');
    const scriptSample = `${String.fromCharCode(60)}script${String.fromCharCode(62)}x`;
    const desc = lod.formatLodStatusDescriptor(lod.LOD_STAGE_PREVIEW_64, {
      level: hostileObj,
      resolution: sym,
      fieldLabel: sym,
      progress: hostileObj,
      pending: [sym, hostileObj, ' L1 ', 'L1', scriptSample],
    });
    assert.equal(desc.level, '');
    assert.equal(desc.resolution, 0);
    assert.equal(desc.progress, 0.25);
    assert.equal(desc.detail, `loading L1, ${scriptSample}`);

    const st = lod.lodProgressState(
      [
        { level: sym, n: sym, real: true, failed: false, own: true },
        { level: hostileObj, n: hostileObj, real: false, failed: true, own: false },
        { level: 'L2', n: 64, real: true, failed: false, own: true },
      ],
      sym,
    );
    assert.equal(st.stage, lod.LOD_STAGE_PARTIAL);
    assert.deepEqual(st.opts, { level: 'L2', resolution: 64, failed: [] });
    assert.equal(lod.lodProgressState([], Number.NaN), null);
    assert.equal(lod.lodProgressState(null, 0.5), null);
  });

  test('createLodQueue guards missing/non-function callbacks, invalid keys, and clamps extreme timer delays', async () => {
    const empty = lod.createLodQueue(null);
    assert.deepEqual(empty.plan, []);
    assert.equal(empty.active, 0);
    empty.setPlan(['a', 'b'], ['a']);
    empty.pump();
    await assert.rejects(empty.wait(''), (e: { cancelled?: boolean }) => e.cancelled === true);
    await assert.rejects(empty.wait('   '), (e: { cancelled?: boolean }) => e.cancelled === true);
    await assert.rejects(empty.wait(null), (e: { cancelled?: boolean }) => e.cancelled === true);

    const delays: number[] = [];
    const calls: string[] = [];
    const q = lod.createLodQueue({
      par: hostileObj,
      retryDelayMs: Number.MAX_VALUE,
      cooldownMs: Number.POSITIVE_INFINITY,
      isReady: () => false,
      isPending: () => false,
      fetch: (key: string) => {
        calls.push(key);
        return Promise.reject(new Error('boom'));
      },
      setTimer: (_fn: () => void, ms: number) => {
        delays.push(ms);
        return delays.length;
      },
      clearTimer: () => {
        throw new Error('clearTimer failed');
      },
    });
    q.setPlan(['x', 'x', '  ', 'y'], ['missing']);
    assert.deepEqual(q.plan, ['x', 'y']);
    assert.deepEqual(calls, ['x']);
    await tick();
    assert.deepEqual(calls, ['x', 'y']);
    assert.deepEqual(delays, [2147483647, 2147483647], 'retry delays clamped to max 32-bit timer int');
    assert.throws(() => q.setPlan([]), /clearTimer failed/);
    assert.doesNotThrow(() => q.setPlan([]), 'timers set cleared in finally even when clearTimer throws');
    assert.deepEqual(q.plan, []);
  });

  test('createLodQueue isolates throwing observer callbacks, re-entrant setPlan, and stop-time waiter cancellation', async () => {
    const calls: string[] = [];
    let stopped = false;
    let reentered = false;
    let resolvePending!: () => void;
    const inflight = new Set<string>();
    const q = lod.createLodQueue({
      par: 2,
      retryDelayMs: 10,
      isReady: () => false,
      isPending: (k: string) => inflight.has(k),
      isStopped: () => stopped,
      fetch: (k: string) => {
        calls.push(k);
        if (k === 'reenter' && !reentered) {
          reentered = true;
          q.setPlan(['fresh'], ['fresh']);
          return Promise.resolve();
        }
        if (k === 'fail-cb') return Promise.reject(new Error('net'));
        if (k === 'hang') {
          inflight.add(k);
          return new Promise<void>((res) => {
            resolvePending = res;
          });
        }
        return Promise.resolve();
      },
      onLoaded: (k: string) => {
        if (k === 'fresh') throw new Error('onLoaded boom');
      },
      onFailed: () => {
        throw new Error('onFailed boom');
      },
      onSettled: () => {
        throw new Error('onSettled boom');
      },
      setTimer: () => 1,
    });

    q.setPlan(['reenter', 'stale'], []);
    for (let i = 0; i < 6; i++) await tick();
    assert.ok(!calls.includes('stale'), 're-entrant setPlan must stop pumping stale plan keys');
    assert.equal(calls.includes('fresh'), true);
    assert.equal(q.active, 0);

    // Waiter settles with onLoaded error instead of hanging or causing unhandled rejection
    q.setPlan(['fresh'], ['fresh']);
    const wFail = q.wait('fresh');
    await assert.rejects(wFail, /onLoaded boom/);
    for (let i = 0; i < 6; i++) await tick();
    assert.equal(q.active, 0);

    // Throwing onFailed preserves original fetch error for waiters
    q.setPlan(['fail-cb'], ['fail-cb']);
    const wNet = q.wait('fail-cb');
    await assert.rejects(wNet, /net/);
    assert.equal(q.active, 0);

    // Stopping cancels already-queued waiters on pump()
    q.setPlan(['hang'], ['hang']);
    const wHang = q.wait('hang');
    stopped = true;
    q.pump();
    await assert.rejects(wHang, (e: { cancelled?: boolean }) => e.cancelled === true);
    inflight.delete('hang');
    resolvePending();
    await tick();
    assert.equal(q.active, 0);
  });
});

describe('portals/shared/js/raymarch.js hardening', () => {
  test('macroMax validates B, dims, null/truncated buffers, and clamps non-byte values', () => {
    for (const badB of [0, -8, -2147483648, 3, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 0x80000000]) {
      assert.throws(() => raymarch.macroMax(new Uint8Array(8), 2, 1, badB), /power of two/);
    }
    for (const badN of [0, -4, 0.5, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, true]) {
      assert.equal(raymarch.macroMax(new Uint8Array(64), badN, 1, 8).length, 0);
    }

    // Null / undefined buffer returns conservative 255s
    const unknown = raymarch.macroMax(null, 16, 1, 8);
    assert.equal(unknown.length, 8);
    assert.ok(unknown.every((v: number) => v === 255));

    // Truncated gas & star buffers mark missing cells conservatively as 255
    const shortGas = raymarch.macroMax(new Uint8Array(10), 16, 1, 8);
    assert.ok(shortGas.every((v: number) => v === 255));
    const shortStar = raymarch.macroMax(new Uint8Array(12), 16, 4, 8);
    assert.ok(shortStar.every((v: number) => v === 255));

    // Plain/float array with negative and >255 clamps cleanly, and isolated NaN / Inf / fractional values map conservatively
    const clampedNegOver = new Float32Array(8 * 8 * 8);
    clampedNegOver[1] = -25;
    clampedNegOver[2] = 400;
    assert.deepEqual(Array.from(raymarch.macroMax(clampedNegOver, 8, 1, 8)), [255]);

    const nanGas = new Float32Array(8 * 8 * 8);
    nanGas[0] = Number.NaN;
    assert.deepEqual(Array.from(raymarch.macroMax(nanGas, 8, 1, 8)), [255]);

    const infGas = new Float32Array(8 * 8 * 8);
    infGas[0] = Number.POSITIVE_INFINITY;
    assert.deepEqual(Array.from(raymarch.macroMax(infGas, 8, 1, 8)), [255]);

    const fracGas = new Float32Array(8 * 8 * 8);
    fracGas[0] = 0.5;
    assert.deepEqual(Array.from(raymarch.macroMax(fracGas, 8, 1, 8)), [1]);

    assert.throws(() => raymarch.macroMax(new Uint8Array(8), 1e10, 1, 8), RangeError);

    // Star sentinel alpha=255 with RGB=0 stays empty; NaN in RGB or alpha maps conservatively to 255
    const stars = new Uint8Array(8 * 8 * 8 * 4);
    for (let i = 0; i < stars.length; i += 4) stars[i + 3] = 255;
    assert.deepEqual(Array.from(raymarch.macroMax(stars, 8, 4, 8)), [0]);

    const nanStarRgb = new Float32Array(8 * 8 * 8 * 4);
    for (let i = 0; i < nanStarRgb.length; i += 4) nanStarRgb[i + 3] = 255;
    nanStarRgb[0] = Number.NaN;
    assert.deepEqual(Array.from(raymarch.macroMax(nanStarRgb, 8, 4, 8)), [255]);

    const nanStarAlpha = new Float32Array(8 * 8 * 8 * 4);
    for (let i = 0; i < nanStarAlpha.length; i += 4) nanStarAlpha[i + 3] = 255;
    nanStarAlpha[3] = Number.NaN;
    assert.deepEqual(Array.from(raymarch.macroMax(nanStarAlpha, 8, 4, 8)), [255]);

    stars[3] = 100; // real dust
    assert.deepEqual(Array.from(raymarch.macroMax(stars, 8, 4, 8)), [255]);
  });

  test('packMacro guards invalid M, null/short arrays, and non-finite entries conservatively', () => {
    for (const badM of [0, -2, 0.5, Number.NaN, Number.POSITIVE_INFINITY, false]) {
      assert.equal(raymarch.packMacro([], [], badM).length, 0);
    }
    assert.throws(() => raymarch.packMacro([], [], 10000), RangeError);

    const packed = raymarch.packMacro(
      [new Uint8Array([10, 20]), [Number.NaN, 300], null],
      null,
      2,
    );
    assert.equal(packed.length, 2 * 3 * 8);
    // Slot 0: gas=[10, 20, 255...], stars=255
    assert.equal(packed[0], 10);
    assert.equal(packed[1], 255);
    assert.equal(packed[2], 20);
    assert.equal(packed[4], 255);
    // Slot 1: gas=[NaN->255, 300->255, 255...]
    assert.equal(packed[2 * 8], 255);
    assert.equal(packed[2 * 8 + 2], 255);
    // Slot 2: gas=null->255
    assert.equal(packed[2 * 16], 255);
  });

  test('lodWindow clamps out-of-range and non-finite indices and preserves column/volume mappings', () => {
    assert.deepEqual(raymarch.lodWindow(0, false), ['L0', 'L1', 'L2']);
    assert.deepEqual(raymarch.lodWindow(1, false), ['L1', 'L2', 'L3']);
    assert.deepEqual(raymarch.lodWindow(2, false), ['L2', 'L3', 'L4']);
    assert.deepEqual(raymarch.lodWindow(1, true, 'S'), ['S0', 'S2', 'S3']);
    assert.deepEqual(raymarch.lodWindow(2, true, 'S'), ['S0', 'S3', 'S4']);
    for (const low of [-5, Number.NaN, Number.NEGATIVE_INFINITY, Number.POSITIVE_INFINITY, true]) {
      assert.deepEqual(raymarch.lodWindow(low, false), ['L0', 'L1', 'L2']);
    }
    for (const high of [3, 99]) {
      assert.deepEqual(raymarch.lodWindow(high, false), ['L2', 'L3', 'L4']);
      assert.deepEqual(raymarch.lodWindow(high, true, 'S'), ['S0', 'S3', 'S4']);
    }
    assert.deepEqual(raymarch.lodWindow(1.9, false, null), ['L1', 'L2', 'L3']);
  });

  test('strictPatch, applyEmissionMode, makeMaterial, and makeStoryMaterial handle edge inputs', () => {
    assert.throws(() => raymarch.strictPatch(null), TypeError);
    assert.throws(() => raymarch.strictPatch('abc').replace('', 'x'), /patch target missing/);
    assert.throws(() => raymarch.strictPatch('abc').replace('zzz', 'x'), /patch target missing/);
    assert.equal(raymarch.strictPatch('hello world').replace('world', 'cgm').src, 'hello cgm');

    for (const style of ['offset', 'shift', 'cloudy'] as const) {
      const patched = raymarch.applyEmissionMode(raymarch.FRAG, style);
      assert.ok(patched.includes('emisMode'), `expected emisMode for ${style}`);
    }

    // NaN-safe box and depth-bounds guards in FRAG and FRAG_STORY
    assert.ok(raymarch.FRAG.includes('if (!(uHalf.x > 0.0) || !(t1 > t0))'));
    assert.ok(raymarch.FRAG.includes('if (!(t1 > t0 + 1e-6 * uHalf.x))'));
    assert.ok(raymarch.FRAG_STORY.includes('if (!(uHalf.x > 0.0) || !(t1 > t0)) return;'));

    assert.throws(() => raymarch.makeMaterial(null), TypeError);
    const T = makeStubThree(false);
    const mat = raymarch.makeMaterial(T, null);
    assert.equal(mat.uniforms.uN.value, 256);
    const matBool = raymarch.makeMaterial(T, { n: true });
    assert.equal(matBool.uniforms.uN.value, 256);
    const matValid = raymarch.makeMaterial(T, { n: 128 });
    assert.equal(matValid.uniforms.uN.value, 128);
    // Stub ShaderMaterial has no dispose()
    const story = raymarch.makeStoryMaterial(T, null);
    assert.equal(story.uniforms.uN.value, 256);
    assert.equal(story.material.blendAlpha, 1);
  });
});

describe('portals/shared/js/tf.js hardening and parity', () => {
  test('shared tf.js and learn tf.js stay byte-for-byte identical', async () => {
    const sharedSrc = fs.readFileSync(path.join(REPO_ROOT, 'portals/shared/js/tf.js'), 'utf8');
    const learnSrc = fs.readFileSync(path.join(REPO_ROOT, 'portals/learn/shared/js/tf.js'), 'utf8');
    assert.equal(learnSrc, sharedSrc);
    const learn = await import(pathToFileURL(path.join(REPO_ROOT, 'portals/learn/shared/js/tf.js')).href);
    assert.equal(learn.fmtW(Number.NaN), tf.fmtW(Number.NaN));
  });

  test('fmtW, evalTF, buildTF, and preset handle huge finite ranges, hostile inputs, and deterministic clamping', () => {
    assert.equal(tf.fmtW(0.05), '0.050');
    assert.equal(tf.fmtW(0.25), '0.25');
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, null, '', true, Symbol('w')]) {
      assert.equal(tf.fmtW(bad), '0.010');
    }

    // Huge finite window [-1e308, 1e308] avoids Infinity/Infinity NaN and collapsed Gaussians
    const hugeState = {
      twoD: false,
      win: [-1e308, 1e308],
      ramp: { lo: -1e308, hi: 1e308, a: 1 },
      bands: [],
    };
    const atLo = tf.evalTF(hugeState, -1e308);
    const atMid = tf.evalTF(hugeState, 0);
    const atHi = tf.evalTF(hugeState, 1e308);
    assert.equal(atLo[3], 0);
    assert.ok(Math.abs(atMid[3] - 0.25) < 1e-6, `expected mid ramp alpha 0.25, got ${atMid[3]}`);
    assert.equal(atHi[3], 1);

    const hugeBand = {
      twoD: false,
      win: [-1e308, 1e308],
      ramp: null,
      bands: [{ c: 0, w: 1e306, a: 1, rgb: [200, 100, 50] }],
    };
    assert.equal(tf.evalTF(hugeBand, 0)[3], 1);
    assert.ok(tf.evalTF(hugeBand, 1e308)[3] < 0.01, 'huge-window Gaussian must decay instead of collapsing to 1');

    // Non-object ramp / bands entries / hostile v / Symbol or hostile fields never throw
    const sym = Symbol('tf');
    assert.deepEqual(tf.evalTF({ ramp: true, bands: [123, null] }, 0), [0, 0, 0, 0]);
    assert.deepEqual(tf.evalTF(hugeState, sym), [0, 0, 0, 0]);
    assert.deepEqual(tf.evalTF(hugeState, true), [0, 0, 0, 0]);
    assert.deepEqual(tf.evalTF(hugeState, ''), [0, 0, 0, 0]);
    assert.doesNotThrow(() =>
      tf.evalTF(
        {
          twoD: true,
          win: [0, 1],
          ramp: { lo: 0, hi: 1, a: sym, g: [hostileObj, 1] },
          bands: [{ c: 0.5, w: hostileObj, a: sym, rgb: [sym, hostileObj, 255], g: [0, 1] }],
        },
        0.5,
        hostileObj,
      ),
    );
    assert.equal(tf.wPos(sym), Math.log10(tf.W_MIN));
    assert.equal(tf.wPos(hostileObj), Math.log10(tf.W_MIN));
    assert.equal(tf.posW(sym), tf.W_MIN);
    assert.equal(tf.posW(hostileObj), tf.W_MIN);
    assert.equal(tf.gradMask({ g: [sym, hostileObj] }, sym), 1);
    assert.ok(Number.isFinite(tf.gradMask({ g: [0.2, 0.8] }, sym)));

    // iso preset on huge finite range stays finite
    const hugeIso = tf.preset('iso', { vmin: -1e308, vmax: 1e308, volWin: [-1e308, 1e308] });
    for (const b of hugeIso.bands) {
      assert.ok(Number.isFinite(b.c) && Number.isFinite(b.w) && b.w > 0);
    }

    // buildTF is deterministic and keeps all RGBA bytes within [0, 255]
    const thor = tf.preset('thor', { vmin: 3.9, vmax: 6.3 });
    const a = tf.buildTF(thor);
    const b = tf.buildTF(thor);
    assert.deepEqual(a, b);
    assert.equal(a.length, tf.TF_W * tf.TF_H * 4);
    assert.equal(tf.buildTF('not-an-object').every((v: number) => v === 0), true);
  });

  test('encodeTF, decodeTF, and sanitizeTF prevent invalid tokens and boolean/empty coercion', () => {
    const ctx = { vmin: -6, vmax: 0, volWin: [-4, -1] };
    // Bogus preset name that matches ramp must NOT emit "Pbogus"
    const bogusPreset = { ...tf.preset('ramp', ctx), preset: 'bogus' };
    const encBogus = tf.encodeTF(bogusPreset, ctx);
    assert.notEqual(encBogus, 'Pbogus');
    assert.ok(tf.decodeTF(encBogus, ctx));

    // Malformed state fields never emit undecodable NaN/invalid tokens
    const messy = {
      ramp: { lo: -4, hi: -1, a: 2.5, g: [Number.NaN, 1] },
      bands: [
        'bad',
        { c: Number.NaN, w: 0.1, a: 0.5 },
        { c: -2, w: 0.2, a: -0.5, rgb: [300, -10, Number.NaN], g: [0.1] },
      ],
      twoD: true,
      shade: 9,
      emis: 'bad-id!',
      gamma: Number.NaN,
      win: [-2, -2],
      gmax: -1,
      field: '123bad',
    };
    const enc = tf.encodeTF(messy);
    assert.doesNotMatch(enc, /NaN|Infinity|bad-id|123bad/i);
    assert.ok(tf.decodeTF(enc, ctx));

    // Invalid / non-finite rgb channels fall back to 'm' instead of synthesizing 0080ff / 0000ff
    const encBadRgb = tf.encodeTF({
      bands: [
        { c: -2, w: 0.2, a: 0.5, rgb: [Number.NaN, 128, 255] },
        { c: -1, w: 0.2, a: 0.5, rgb: ['', null, 255] },
        { c: -0.5, w: 0.2, a: 0.5, rgb: [Symbol('r'), 128, 255] },
      ],
      ramp: { lo: -4, hi: -1, a: Symbol('a') },
    });
    assert.equal(encBadRgb, 'R-4_-1_0~B-2_0.2_0.5_m~B-1_0.2_0.5_m~B-0.5_0.2_0.5_m');
    assert.doesNotThrow(() =>
      tf.encodeTF({
        bands: [{ c: -2, w: hostileObj, a: hostileObj, rgb: [hostileObj, 0, 0] }],
      }),
    );

    // decodeTF with string ctx.vmin/vmax both sets default win and clamps win/ramp consistently
    const decStrCtx = tf.decodeTF('R-10_5_0.8~W-9_3', { vmin: '-6', vmax: '0' });
    assert.deepEqual(decStrCtx.win, [-6, 0]);
    assert.equal(decStrCtx.ramp.lo, -6);
    assert.equal(decStrCtx.ramp.hi, 0);

    // decodeTF with invalid ctx leaves win null instead of [undefined, undefined]
    const decNoCtx = tf.decodeTF('B-2_0.1_0.5_ff0000', {});
    assert.equal(decNoCtx.win, null);
    const decInvCtx = tf.decodeTF('B-2_0.1_0.5_ff0000', { vmin: 6, vmax: 2 });
    assert.equal(decInvCtx.win, null);

    // sanitizeTF rejects boolean/empty/Symbol numeric coercions and non-object states
    const clean = tf.sanitizeTF(
      {
        win: [true, false],
        ramp: { lo: '', hi: null, a: true, g: [true, false] },
        bands: [{ c: true, w: '', a: false, rgb: [true, 128, 255], g: ['', 0.8] }],
        shade: true,
        gamma: false,
        gmax: true,
      },
      ctx,
    );
    assert.deepEqual(clean.win, [-6, 0]);
    assert.equal(clean.ramp.lo, -6);
    assert.equal(clean.ramp.hi, 0);
    assert.equal(clean.ramp.a, 1);
    assert.equal(clean.ramp.g, undefined);
    assert.equal(clean.bands[0].c, -3);
    assert.equal(clean.bands[0].w, 0.1);
    assert.equal(clean.bands[0].a, 0.8);
    assert.equal(clean.bands[0].rgb, null);
    assert.equal(clean.bands[0].g, undefined);
    assert.equal(clean.shade, 0);
    assert.equal(clean.gamma, 1);
    assert.equal(clean.gmax, tf.GMAX_DEFAULT);
    assert.deepEqual(tf.sanitizeTF(null, ctx).bands, []);
  });

  test('histogram, gradAt, histogram2D, tfUniforms, and defaultWRef handle degenerate inputs cleanly', () => {
    // Huge bin requests are capped instead of OOMing
    const hCap = tf.histogram(new Uint8Array([10, 20]), -4, 0, [-4, 0], 1e9, 1);
    assert.equal(hCap.counts.length, 65536);

    // Null/short/non-finite win and out-of-range cube values
    const plainCube = [-5, 0, 100, 255, 256, Number.NaN];
    assert.ok(tf.histogram(plainCube, -4, 0, null, 8, 1).counts.every((v: number) => v === 0));
    const hPlain = tf.histogram(plainCube, -4, 0, [-4, 0], 8, 1);
    assert.equal(hPlain.counts.reduce((a: number, b: number) => a + b, 0), 2);

    // gradAt rejects non-integer n/coords and short cubes
    const cube4 = new Uint8Array(64).fill(100);
    assert.equal(tf.gradAt(cube4, 4, -4, 0, 1.5, 1, 1), -1);
    assert.equal(tf.gradAt(cube4, 4, -4, 0, Number.NaN, 1, 1), -1);
    assert.equal(tf.gradAt(cube4, 4.5, -4, 0, 1, 1, 1), -1);
    assert.equal(tf.gradAt(cube4, 2, -4, 0, 1, 1, 1), -1);
    assert.equal(tf.gradAt(new Uint8Array(10), 4, -4, 0, 1, 1, 1), -1);

    // histogram2D returns p99 === 0 when no valid interior gradients exist (ng === 0)
    const empty2d = tf.histogram2D(new Uint8Array(64), 4, -4, 0, [-4, 0], 0.5, 16, 8, 1);
    assert.equal(empty2d.p99, 0);
    const short2d = tf.histogram2D(new Uint8Array(10), 4, -4, 0, null, 0.5, 1e9, 1e9, 1);
    assert.equal(short2d.vbins, 2048);
    assert.equal(short2d.gbins, 2048);
    assert.equal(short2d.p99, 0);

    // Huge-range histogram & histogram2D avoid (q - 1) * s overflow for q = 230..255 on [-1e308, 1e308]
    const hugeHist = tf.histogram(new Uint8Array([230, 240, 255]), -1e308, 1e308, [-1e308, 1e308], 16, 1);
    assert.equal(hugeHist.counts.reduce((a: number, b: number) => a + b, 0), 3);
    const huge2d = tf.histogram2D(new Uint8Array(27).fill(255), 3, -1e308, 1e308, [-1e308, 1e308], 0.5, 16, 8, 1);
    assert.equal(huge2d.counts.reduce((a: number, b: number) => a + b, 0), 1);

    // tfUniforms & defaultWRef
    const u = tf.tfUniforms({ win: [2, -2], emis: 'nH', gamma: -3 }, { wRef: Number.NaN });
    assert.deepEqual(u.uTFWin, [-2, 2]);
    assert.equal(u.uGamma, 0);
    assert.equal(u.uWRef, 0);
    assert.deepEqual(tf.tfUniforms(null, null).uTFWin, [0, 1]);
    assert.equal(tf.defaultWRef({ vol_window: [Number.NaN, 0] }), 0);
    assert.equal(tf.defaultWRef({ vol_window: [-4.4, 0.4] }), -4.4 + 0.1 * (0.4 - -4.4));
    const hugeWRef = tf.defaultWRef({ vol_window: [-1e308, 1e308] });
    assert.ok(Number.isFinite(hugeWRef) && Math.abs(hugeWRef - -8e307) < 1e295);
  });
});
