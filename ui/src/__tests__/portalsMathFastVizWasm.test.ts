import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';

// Offline unit tests using HaloSight's node:test runner (ui/scripts/run-tests.mjs; no vitest in ui/package.json).
// @ts-expect-error -- plain JS portal module without type declarations
import { D2R, R2D, clamp, deadGain, frustum, matrixFromPose, offAxis, oneEuro, orbitMap, poseFromMatrix, stepToward, symmetric, tiltPose, windowMap } from '../../../portals/shared/js/headmath.js';
// @ts-expect-error -- plain JS portal module without type declarations
import { HOLDS, LABELS, arbiter, decideBench, decideQuick, governor, handController, handFeatures, holdGate, labelSmoother, palmRotate, pickJob, pinchGate, pinchZoom, swipeDetector } from '../../../portals/shared/js/handmath.js';

const REPO_ROOT = resolve(process.cwd(), '..');
const FAST_VIZ_URL = pathToFileURL(resolve(REPO_ROOT, 'portals/shared/js/fast_viz_wasm.js')).href;
const REAL_WASM_URL = pathToFileURL(resolve(REPO_ROOT, 'portals/cgm/js/fast_viz.wasm')).href;

type Spectra = {
  usedWasm: boolean;
  logNMap: Record<string, number>;
  lines: Record<string, { flux: Float64Array }>;
  compRows: Record<string, number[][]>;
  aodMap: Record<string, [number | null, number[][]]>;
};

type FastVizModule = {
  WASM_LEVEL_KEYS: readonly string[];
  WASM_LEVEL_HALF_DEFAULT: readonly number[];
  WASM_ION_KEYS: readonly string[];
  WASM_FIELD_KEYS: readonly string[];
  CM_PER_KPC: number;
  DEFAULT_ATOMS: ReadonlyArray<{ key: string; lam0_A: number; f: number; gamma_s: number; mass_amu: number; b_min: number }>;
  getMaxCubeCacheBytes: () => number;
  wasmReady: () => boolean;
  getWasmExports: () => Record<string, unknown> | null;
  initFastVizWasm: (customUrl?: string | null) => Promise<Record<string, unknown> | null>;
  resetWasmCubeCache: () => void;
  stageCubeInWasm: (u8: Uint8Array, opts?: { allowReset?: boolean } | null) => number;
  createStreamingRaySampler: (opts?: Record<string, unknown> | null) => {
    ingestCube: (levelKey: string | number, fieldKey: string | number, u8: Uint8Array, meta?: Record<string, unknown> | null) => void;
    levelNeedsLoading: (levelKey: unknown) => boolean;
    finish: () => {
      samples: Float32Array;
      vlos: Float32Array;
      temp: Float32Array;
      nSteps: number;
      rayLenKpc: number;
      dlKpc: number;
      dlCm: number;
      usedWasm: boolean;
      streamed: boolean;
      ms: number;
    };
  };
  wasm_cast_cube_ray: (...args: unknown[]) => unknown;
  wasm_synthesize_voigt_12ions: (...args: unknown[]) => unknown;
  castRayThroughCubes: (args: Record<string, unknown>) => Promise<Spectra>;
  wasm_decode_lut_volume: (...args: unknown[]) => unknown;
  wasm_pack_velocity: (qx: unknown, qy: unknown, qz: unknown) => Uint8Array;
};

let modSeq = 0;
async function loadFastVizFresh(): Promise<FastVizModule> {
  return (await import(`${FAST_VIZ_URL}?mfw=${++modSeq}`)) as FastVizModule;
}

function makeLm(cx = 0.5, cy = 0.5, size = 0.2, pinchRatio = 0.8) {
  const pts = Array.from({ length: 21 }, () => ({ x: 1 - cx, y: cy, z: 0 }));
  pts[0] = { x: 1 - cx, y: cy + size * 0.5, z: 0 };
  pts[9] = { x: 1 - cx, y: cy - size * 0.5, z: 0 };
  pts[5] = { x: 1 - cx, y: cy, z: 0 };
  pts[13] = { x: 1 - cx, y: cy, z: 0 };
  pts[17] = { x: 1 - cx, y: cy, z: 0 };
  pts[4] = { x: 1 - cx, y: cy, z: 0 };
  pts[8] = { x: 1 - cx + pinchRatio * size, y: cy, z: 0 };
  return pts;
}

function encodeUleb128(n: number): number[] {
  const out: number[] = [];
  let v = n >>> 0;
  do {
    let b = v & 0x7f;
    v >>>= 7;
    if (v !== 0) b |= 0x80;
    out.push(b);
  } while (v !== 0);
  return out;
}

function wasmSection(id: number, body: number[]): number[] {
  return [id, ...encodeUleb128(body.length), ...body];
}

function wasmStr(s: string): number[] {
  const bytes = Array.from(Buffer.from(s, 'utf8'));
  return [...encodeUleb128(bytes.length), ...bytes];
}

/** Minimal valid WASM binary exporting memory (1 page), wasm_alloc() -> allocReturnVal, and wasm_free(). */
function buildStubWasmModule(allocReturnVal: number): Uint8Array {
  // Type section: (i32)->i32 (idx 0), (i32,i32)->() (idx 1)
  const typeSec = wasmSection(1, [
    0x02,
    0x60, 0x01, 0x7f, 0x01, 0x7f, // wasm_alloc(i32) -> i32
    0x60, 0x02, 0x7f, 0x7f, 0x00, // wasm_free(i32, i32) -> ()
  ]);
  // Function section: fn0 uses type 0, fn1 uses type 1
  const funcSec = wasmSection(3, [0x02, 0x00, 0x01]);
  // Memory section: 1 memory, min=1 page (64 KiB)
  const memSec = wasmSection(5, [0x01, 0x00, 0x01]);
  // Export section
  const exportSec = wasmSection(7, [
    0x03,
    ...wasmStr('memory'), 0x02, 0x00,
    ...wasmStr('wasm_alloc'), 0x00, 0x00,
    ...wasmStr('wasm_free'), 0x00, 0x01,
  ]);
  // Signed LEB128 for i32.const
  const sleb = (n: number): number[] => {
    const out: number[] = [];
    let v = n | 0;
    let more = true;
    while (more) {
      let b = v & 0x7f;
      v >>= 7;
      if ((v === 0 && (b & 0x40) === 0) || (v === -1 && (b & 0x40) !== 0)) more = false;
      else b |= 0x80;
      out.push(b);
    }
    return out;
  };
  const fn0 = [0x00, 0x41, ...sleb(allocReturnVal), 0x0b];
  const fn1 = [0x00, 0x0b];
  const codeSec = wasmSection(10, [
    0x02,
    ...encodeUleb128(fn0.length), ...fn0,
    ...encodeUleb128(fn1.length), ...fn1,
  ]);
  return new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00, ...typeSec, ...funcSec, ...memSec, ...exportSec, ...codeSec]);
}

function isIdentity4(m: number[]): boolean {
  const expected = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  return m.length === 16 && m.every((v, i) => v === expected[i]);
}

describe('portals/shared/js/headmath.js hardening', () => {
  it('preserves angle constants and poseFromMatrix/matrixFromPose roundtrip contracts', () => {
    assert.ok(Math.abs(D2R * R2D - 1) < 1e-12);
    const pose = { yaw: 14.25, pitch: -9.5, roll: 4.75, x: 3.1, y: -2.4, z: 62 };
    const m = matrixFromPose(pose, 1.8);
    const back = poseFromMatrix(m);
    assert.ok(back);
    assert.ok(Math.abs(back.yaw - pose.yaw) < 1e-6);
    assert.ok(Math.abs(back.pitch - pose.pitch) < 1e-6);
    assert.ok(Math.abs(back.roll - pose.roll) < 1e-6);
    assert.ok(Math.abs(back.x - pose.x) < 1e-6);
    assert.ok(Math.abs(back.y - pose.y) < 1e-6);
    assert.ok(Math.abs(back.z - pose.z) < 1e-6);
  });

  it('guards poseFromMatrix and matrixFromPose against non-finite, degenerate, and zero-norm inputs', () => {
    assert.equal(poseFromMatrix(null), null);
    assert.equal(poseFromMatrix('1234567890123456'), null);
    assert.equal(poseFromMatrix(Array.from({ length: 15 }, () => 0)), null);
    assert.equal(poseFromMatrix(Array.from({ length: 16 }, () => 0)), null); // zero-norm basis column
    const subnormal = Array.from({ length: 16 }, () => 0);
    subnormal[0] = 1e-15;
    subnormal[5] = 1e-15;
    subnormal[10] = 1e-15;
    subnormal[15] = 1;
    assert.equal(poseFromMatrix(subnormal), null);
    const nanMat = matrixFromPose({}, 1);
    nanMat[12] = Number.NaN;
    assert.equal(poseFromMatrix(nanMat), null);
    const infMat = matrixFromPose({}, 1);
    infMat[8] = Number.POSITIVE_INFINITY;
    assert.equal(poseFromMatrix(infMat), null);
    const ratioOverflow = Array.from({ length: 16 }, () => 0);
    ratioOverflow[0] = 1e-11;
    ratioOverflow[5] = 1;
    ratioOverflow[9] = 1e305;
    ratioOverflow[10] = 1;
    ratioOverflow[15] = 1;
    assert.equal(poseFromMatrix(ratioOverflow), null);

    const defMat = matrixFromPose(null, 0);
    assert.equal(defMat.length, 16);
    assert.ok(defMat.every(Number.isFinite));
    assert.equal(defMat[14], -50);
    const badPoseMat = matrixFromPose({ yaw: Number.NaN, pitch: Number.POSITIVE_INFINITY, roll: Number.NEGATIVE_INFINITY, x: Number.NaN, y: Number.POSITIVE_INFINITY, z: Number.NaN }, Number.NaN);
    assert.ok(badPoseMat.every(Number.isFinite));
    const parsedBad = poseFromMatrix(badPoseMat);
    assert.ok(parsedBad);
    assert.equal(parsedBad.yaw, 0);
    assert.equal(parsedBad.pitch, 0);
    assert.equal(parsedBad.z, 50);
  });

  it('guards oneEuro, deadGain, and clamp against NaN/Inf/inverted bounds/tiny dt', () => {
    const f = oneEuro({ minCutoff: 0, beta: -1, dCutoff: Number.NaN });
    assert.equal(f.filter(Number.NaN, 1), 0);
    assert.equal(f.filter(Number.POSITIVE_INFINITY, 2), 0);
    assert.equal(f.filter(10, Number.NaN), 0);
    assert.equal(f.filter(10, 1), 10);
    assert.equal(f.filter(Number.NaN, 2), 10);
    assert.equal(f.filter(20, 0.5), 10);
    assert.equal(f.filter(1e308, 1 + 1e-15), 10);
    const nxt = f.filter(20, 1.2);
    assert.ok(Number.isFinite(nxt) && nxt > 10 && nxt < 20);
    f.reset();
    assert.equal(f.filter(3, 0.1), 3);

    assert.equal(oneEuro(null).filter(5, 0.1), 5);
    assert.equal(deadGain(Number.NaN, 1, 2), 0);
    assert.equal(deadGain(Number.POSITIVE_INFINITY, 1, 2), 0);
    assert.equal(deadGain(10, Number.NaN, 2), 0);
    assert.equal(deadGain(10, 1, Number.POSITIVE_INFINITY), 0);
    assert.equal(deadGain(1, -5, 2), 2);
    assert.equal(deadGain(1e308, 1, 10), 0);
    assert.ok(Object.is(deadGain(-0, 0, 1), 0));

    assert.equal(clamp(5, 10, 2), 5);
    assert.equal(clamp(Number.NaN, -80, 80), 0);
    assert.equal(clamp(Number.NaN, 0.4, 2.5), 0.4);
    assert.equal(clamp(Number.POSITIVE_INFINITY, -10, 10), 10);
    assert.equal(clamp(Number.NEGATIVE_INFINITY, -10, 10), -10);
    assert.equal(clamp(Number.NaN, Number.NaN, Number.NaN), 0);
  });

  it('guards orbitMap, windowMap, frustum, symmetric, offAxis, stepToward, and tiltPose', () => {
    assert.deepEqual(orbitMap(null, { yaw: 0, pitch: 0, z: 50 }), { yaw: 0, pitch: 0, zoom: 1 });
    assert.deepEqual(orbitMap({ yaw: Number.NaN, pitch: Number.POSITIVE_INFINITY, z: Number.POSITIVE_INFINITY }, { yaw: 0, pitch: 0, z: 50 }, null), { yaw: 0, pitch: 0, zoom: 1 });
    const extremeOrbit = orbitMap({ yaw: 90, pitch: -90, z: 1e20 }, { yaw: 0, pitch: 0, z: 1 }, { zoomGain: 100 });
    assert.equal(extremeOrbit.yaw, 80);
    assert.equal(extremeOrbit.pitch, -80);
    assert.ok(Number.isFinite(extremeOrbit.zoom) && extremeOrbit.zoom <= Math.exp(10) + 1e-6);

    assert.deepEqual(windowMap(null, null), { ex: 0, ey: 0, ez: 1 });
    const winBad = windowMap({ x: 5, y: -5, z: Number.POSITIVE_INFINITY }, { x: 0, y: 0, z: 50 }, { halfCm: 0, sens: 1 });
    assert.ok(Number.isFinite(winBad.ex) && Number.isFinite(winBad.ey) && winBad.ez === 1);

    assert.ok(isIdentity4(frustum(1, 1, -1, 1, 0.1, 10)));
    assert.ok(isIdentity4(frustum(-1, 1, 2, 2, 0.1, 10)));
    assert.ok(isIdentity4(frustum(-1, 1, -1, 1, 5, 5)));
    assert.ok(isIdentity4(frustum(Number.NaN, 1, -1, 1, 0.1, 10)));
    assert.ok(isIdentity4(symmetric(0, 1.5, 0.5, 100)));
    assert.ok(isIdentity4(symmetric(180, 1.5, 0.5, 100)));
    assert.ok(isIdentity4(symmetric(45, -1, 0.5, 100)));
    assert.ok(isIdentity4(symmetric(45, 1.5, 10, 5)));

    const badOff = offAxis({ h: 0, d: 100, aspect: 1.5, near: 0.5, far: 1000 });
    assert.ok(isIdentity4(badOff.m));
    assert.deepEqual(badOff.eye, [0, 0, 0]);
    const nanOff = offAxis(null);
    assert.ok(isIdentity4(nanOff.m));
    assert.deepEqual(nanOff.eye, [0, 0, 0]);

    assert.deepEqual(stepToward({ a: 0 }, null, 0.016), { val: null, moved: false });
    assert.deepEqual(stepToward({ a: 2 }, { a: Number.NaN }, 0.016, { tau: 0, snap: -1 }), { val: { a: 2 }, moved: false });
    const protoPayload = JSON.parse('{"__proto__":{"polluted":1},"a":10}') as Record<string, number>;
    const stepped = stepToward({ a: 0 }, protoPayload, 0.016);
    assert.equal(({} as Record<string, unknown>).polluted, undefined);
    assert.ok(stepped.moved && stepped.val.a > 0 && stepped.val.a < 10);
    const nanDt = stepToward({ a: 0 }, { a: 4, b: Number.NaN }, Number.NaN);
    assert.deepEqual(nanDt, { val: { a: 4, b: 0 }, moved: true });

    const tZero = tiltPose(0, 0, 90, 0);
    assert.ok(Object.is(tZero.pitch, 0) && Object.is(tZero.yaw, 0));
    assert.equal(tZero.z, 40);
    const tBad = tiltPose(Number.NaN, Number.POSITIVE_INFINITY, Number.NaN, -10);
    assert.ok(Number.isFinite(tBad.x) && Number.isFinite(tBad.y) && tBad.z === 40);
  });
});

describe('portals/shared/js/handmath.js hardening', () => {
  it('guards handFeatures against null/short/non-finite/zero-norm landmarks', () => {
    assert.equal(handFeatures(null), null);
    assert.equal(handFeatures([]), null);
    assert.equal(handFeatures(makeLm().slice(0, 10)), null);
    assert.equal(handFeatures(Array.from({ length: 40 }, () => 0)), null);
    const nanLm = makeLm();
    nanLm[9] = { x: Number.NaN, y: 0.5, z: 0 };
    assert.equal(handFeatures(nanLm), null);

    // Zero-norm wrist-to-middle-finger vector stays finite with size floor 1e-6
    const zeroNorm = makeLm(0.4, 0.6, 0, 0);
    zeroNorm[4] = { x: 0.1, y: 0.1, z: 0 };
    zeroNorm[8] = { x: 0.2, y: 0.1, z: 0 };
    const f = handFeatures(zeroNorm);
    assert.ok(f);
    assert.equal(f.size, 1e-6);
    assert.ok(Number.isFinite(f.pinch) && f.pinch > 0);

    const flat = new Float32Array(makeLm(0.25, 0.75, 0.2, 0.3).flatMap((p) => [p.x, p.y, p.z]));
    const ff = handFeatures(flat);
    assert.ok(ff);
    assert.ok(Math.abs(ff.cx - 0.25) < 1e-5);
    assert.ok(Math.abs(ff.pinch - 0.3) < 1e-5);
  });

  it('guards labelSmoother, pinchGate, holdGate, swipeDetector, palmRotate, pinchZoom, arbiter, and pickJob', () => {
    const sm = labelSmoother({ enter: 0, minScore: Number.NaN });
    assert.equal(sm.update('palm', Number.NaN), 'none');
    assert.equal(sm.update(123 as unknown as string, 1), 'none');
    assert.equal(sm.update('palm', 1), 'none');
    assert.equal(sm.update('palm', 1), 'none');
    assert.equal(sm.update('palm', 1), 'palm');

    const pg = pinchGate({ on: 0.4, off: 0.1 }); // inverted off < on repaired
    assert.equal(pg.update(0.3), true);
    assert.equal(pg.update(0.42), true);
    assert.equal(pg.update(Number.NaN), false);
    assert.equal(pg.value, false);

    const hg = holdGate({ holdMs: -1, cooldownMs: Number.NaN });
    assert.equal(hg.update('toString', 1000), null);
    assert.equal(hg.update('constructor', 2000), null);
    assert.equal(hg.update('thumb', Number.NaN), null);
    assert.equal(hg.update('thumb', 5000), null);
    assert.equal(hg.update('thumb', 4000), null); // clock jump backwards resets since
    assert.equal(hg.update('thumb', 4600), 'recentre');

    const sw = swipeDetector({ vMin: 1.2, dxMin: 0.18, windowMs: 300, cooldownMs: 900 });
    // dt === 0 must never trigger a false swipe via division by zero
    assert.equal(sw.update(0.1, 0.5, 100), null);
    assert.equal(sw.update(0.4, 0.5, 100), null);
    assert.equal(sw.update(0.8, 0.5, 100), null);
    assert.equal(sw.update(Number.NaN, 0.5, 150), null);
    // Backward timestamp resets history; valid right swipe still fires
    assert.equal(sw.update(0.2, 0.5, 50), null);
    assert.equal(sw.update(0.35, 0.5, 110), null);
    assert.equal(sw.update(0.5, 0.5, 170), 'right');
    // Flood > 256 samples stays bounded and functional
    sw.reset();
    for (let i = 0; i < 400; i++) sw.update(0.5, 0.5, 2000 + i * 0.5);
    assert.equal(sw.update(0.5, 0.5, 2201), null);

    assert.deepEqual(palmRotate(0.2, 0.1, 0), { yaw: 0, pitch: 0 });
    assert.deepEqual(palmRotate(Number.NaN, 0.1, 0.1), { yaw: 0, pitch: 0 });
    assert.deepEqual(palmRotate(0.1, 0.1, 1e-320), { yaw: 0, pitch: 0 });
    assert.equal(pinchZoom(Number.POSITIVE_INFINITY, 1), 1);
    assert.equal(pinchZoom(1, Number.NaN), 1);
    assert.equal(pinchZoom(0, 1), 1);
    const maxZoom = pinchZoom(1e-100, 1e100, { gain: 100 });
    assert.ok(Number.isFinite(maxZoom) && maxZoom > 0);

    const arb = arbiter(null);
    assert.equal(arb.update(true, Number.NaN), 'head');
    assert.equal(arb.update(true, 1000), 'hand');
    assert.equal(arb.update(false, Number.NaN), 'head');
    assert.equal(arb.update(false, 1500), 'hand');
    assert.equal(arb.update(false, 2500), 'head');

    assert.deepEqual(pickJob(null, 0), { face: true });
    assert.deepEqual(pickJob({ face: true, hands: true }, Number.NaN, { probe: 0 }), { face: true });
    assert.deepEqual(pickJob({ face: true, hands: true }, -3, { probe: 4 }), { face: true });
    assert.deepEqual(pickJob({ face: true, hands: true }, 3, { probe: 4 }), { hands: true });
  });

  it('guards handController, decideQuick, decideBench, and governor', () => {
    assert.equal(LABELS.Open_Palm, 'palm');
    assert.equal(HOLDS.thumb, 'recentre');

    const ctrl = handController(null);
    assert.equal(ctrl.update({ lm: makeLm(), g: 'constructor', score: 1 }, 100).state, 'rotate');
    assert.equal(ctrl.update({ lm: makeLm(), g: 'Open_Palm', score: Number.NaN }, 120).state, 'rotate');
    assert.equal(ctrl.update({ lm: makeLm(), g: 'Open_Palm', score: 1 }, 120).state, 'rotate'); // dt === 0
    assert.equal(ctrl.update({ lm: makeLm(), g: 'Open_Palm', score: 1 }, Number.NaN).state, 'none');
    const badLm = makeLm();
    badLm[0] = { x: Number.POSITIVE_INFINITY, y: 0.5, z: 0 };
    assert.equal(ctrl.update({ lm: badLm, g: 'Open_Palm', score: 1 }, 200).state, 'none');

    assert.deepEqual(decideQuick(null), { camera: 'ok', def: 'camera', hands: false });
    assert.equal(decideQuick({ cores: Number.NaN, touch: true }).def, 'tilt');
    assert.equal(decideQuick({ tier: 'high', cores: 8, mem: 16, movingMs: Number.NaN }).hands, false);
    assert.equal(decideQuick({ hasCam: false }).camera, 'none');

    assert.equal(decideBench(Number.NaN, { touch: true }).plan, 'tilt');
    assert.equal(decideBench(-5, { touch: false, both: true, tier: 'mid' }).fps, 6);
    assert.equal(decideBench(20, null).fps, 24);

    const gov = governor({ warm: 0, touch: true, both: true, tier: 'mid' });
    assert.equal(gov.update(Number.NaN), null);
    assert.equal(gov.update(-1), null);
    for (let i = 0; i < 4; i++) assert.equal(gov.update(130), null);
    const out = gov.update(130);
    assert.equal(out?.tilt, true);
  });
});

describe('rays cast through the 3D cubes keep the column density of the cubes', () => {
  type Ray = { samples: Float32Array; vlos: Float32Array; temp: Float32Array; nSteps: number; dlCm: number };
  type Cube = { data: Uint8Array; n: number; half: number; vmin: number; vmax: number };
  const KPC = 3.0856775814913673e21;
  // q = 1 is 10^-30, q = 128 is 10^-15, q = 255 is 1
  const ion = (data: Uint8Array, half: number): Cube => ({ data, n: Math.cbrt(data.length), half, vmin: -30, vmax: 0 });
  const density = (q: number): number => (q === 0 ? 0 : 10 ** (-30 + ((q - 1) * 30) / 254));
  const filled = (n: number, q: number): Uint8Array => new Uint8Array(n ** 3).fill(q);
  const column = (r: Ray, field = 4): number => {
    let sum = 0;
    for (let s = 0; s < r.nSteps; s++) {
      const v = r.samples[s * 18 + field];
      if (Number.isFinite(v)) sum += 10 ** v * r.dlCm;
    }
    return sum;
  };
  const near = (got: number, want: number, rel = 1e-5): void =>
    assert.ok(Math.abs(got - want) <= rel * want, `column ${got.toExponential(5)}, expected ${want.toExponential(5)}`);

  /** Both ways the portals use: cubes streamed one by one, and the whole set at once. */
  async function cast(cubes: Record<string, Record<string, Cube>>, p0d: number[], p1d: number[], nSteps = 512): Promise<Ray[]> {
    const fw = await loadFastVizFresh();
    await fw.initFastVizWasm(REAL_WASM_URL);
    const sampler = fw.createStreamingRaySampler({ p0d, p1d, nSteps });
    for (const L of Object.keys(cubes).reverse()) {
      for (const [f, c] of Object.entries(cubes[L])) sampler.ingestCube(L, f, c.data, c as unknown as Record<string, unknown>);
    }
    return [sampler.finish() as unknown as Ray, fw.wasm_cast_cube_ray({ cubes, p0d, p1d, nSteps }) as Ray];
  }

  it('one very low voxel between high ones takes away only its own share', async () => {
    const q = filled(4, 200);
    q[1 + 4 * (1 + 4 * 1)] = 1; // the second of the four voxels on the ray
    // The ray runs near the corner of its voxels, where eight neighbours would be mixed
    for (const r of await cast({ L0: { MgII: ion(q, 10) } }, [-10, -0.5, -0.5], [10, -0.5, -0.5])) {
      near(column(r), 3 * 5 * KPC * density(200));
    }
  });

  it('a slanted ray through two levels gives the sum over the voxels it crosses', async () => {
    const random = (n: number, seed: number): Uint8Array =>
      Uint8Array.from({ length: n ** 3 }, () => ((seed = (seed * 48271) % 2147483647) % 4 === 0 ? 0 : 1 + (seed % 255)));
    const outer = random(8, 11), inner = random(8, 5);
    const p0 = [-37, -21, 13], p1 = [33, 26, -19];
    const len = Math.hypot(...p1.map((v, k) => v - p0[k]));
    let want = 0;
    const N = 400_000; // brute force: the finest level that holds the point, its nearest voxel
    for (let i = 0; i < N; i++) {
      const p = p0.map((v, k) => v + ((i + 0.5) / N) * (p1[k] - v));
      const big = Math.max(...p.map(Math.abs));
      const [data, h] = big < 10 ? [inner, 10] : [outer, 40];
      const [x, y, z] = p.map((v) => Math.floor(((v + h) / (2 * h)) * 8));
      want += (density(data[x + 8 * (y + 8 * z)]) * len * KPC) / N;
    }
    for (const nSteps of [512, 7]) {
      for (const r of await cast({ L0: { MgII: ion(outer, 40) }, L1: { MgII: ion(inner, 10) } }, p0, p1, nSteps)) {
        assert.equal(r.nSteps, nSteps);
        near(column(r), want, 1e-3);
      }
    }
  });

  it('an empty voxel of the fine level adds nothing, a fine cube that is not there leaves the coarse one', async () => {
    const L0 = { MgII: ion(filled(4, 200), 40) };
    const ends = [[-40, 1, 1], [40, 1, 1]];
    for (const r of await cast({ L0, L1: { MgII: ion(filled(4, 0), 10) } }, ends[0], ends[1])) {
      near(column(r), 60 * KPC * density(200));
    }
    for (const r of await cast({ L0, L1: { HI: ion(filled(4, 100), 10) } }, ends[0], ends[1])) {
      near(column(r), 80 * KPC * density(200));
      near(column(r, 3), 20 * KPC * density(100));
    }
  });

  it('the level border is the face of the fine cube', async () => {
    const cubes = { L0: { MgII: ion(filled(4, 128), 40) }, L1: { MgII: ion(filled(4, 200), 10) } };
    for (const r of await cast(cubes, [-40, 1, 1], [40, 1, 1])) {
      near(column(r), 60 * KPC * density(128) + 20 * KPC * density(200));
    }
    const fw = await loadFastVizFresh();
    const need = (y: number): boolean =>
      fw.createStreamingRaySampler({ p0d: [-400, y, 0], p1d: [400, y, 0] }).levelNeedsLoading('L1');
    assert.deepEqual([need(99), need(101)], [true, false]);
  });

  it('temperature, metallicity and velocity are means over the same pieces, weighted with the gas density', async () => {
    const along = (...q: number[]): Uint8Array => Uint8Array.from({ length: 8 }, (_, i) => q[i % 2]);
    const cube = (data: Uint8Array, vmin: number, vmax: number): Cube => ({ data, n: 2, half: 10, vmin, vmax });
    const L0 = {
      nH: cube(along(255, 128), -3, -1), // 0.1 and 0.01 (q = 128 is the middle of the range)
      T: cube(along(1, 255), 4, 6),
      Z: cube(along(1, 255), -2, 0),
      vx: cube(along(255, 1), -100, 100),
    };
    for (const r of await cast({ L0 }, [-10, 1, 1], [10, 1, 1], 1)) {
      near(r.temp[0], (0.1 * 1e4 + 0.01 * 1e6) / 0.11, 1e-4);
      near(r.vlos[0], (0.1 * 100 - 0.01 * 100) / 0.11, 1e-4);
      near(10 ** r.samples[2], (0.1 * 0.01 + 0.01 * 1) / 0.11, 1e-4);
    }
    // No value at the fine level: the coarse temperature is used
    for (const r of await cast({ L0, L1: { T: { ...L0.T, data: along(0, 0), half: 5 } } }, [-4, 1, 1], [-1, 1, 1], 1)) {
      near(r.temp[0], 1e4, 1e-4);
    }
  });
});

describe('spectra of rays cast through the 3D cubes', () => {
  /** One step per cell [log N, velocity, T], with the compiled module loaded as in the pages. */
  async function spectra(ion: string, cells: number[][]): Promise<Spectra> {
    const fw = await loadFastVizFresh();
    assert.ok(await fw.initFastVizWasm(REAL_WASM_URL));
    const samples = new Float32Array(18 * cells.length).fill(Number.NaN);
    cells.forEach(([logN], s) => { samples[s * 18 + fw.WASM_FIELD_KEYS.indexOf(ion)] = logN - 21; });
    return fw.wasm_synthesize_voigt_12ions({
      samples, vlos: cells.map((c) => c[1]), temp: cells.map((c) => c[2]), dlCm: 1e21, regKeys: [ion],
    }) as Spectra;
  }
  // Expected values: direct sum of tau = k N H(a, x) / b with the Faddeeva function of scipy 1.14, 0.05 km/s sampling
  const check = (r: Spectra, ion: string, want: Record<number, number>, width: number): void => {
    const flux = r.lines[ion].flux;
    for (const [v, f] of Object.entries(want)) {
      assert.ok(Math.abs(flux[1500 + Number(v)] - f) < 2e-4, `${ion} at ${v} km/s: ${flux[1500 + Number(v)]}, expected ${f}`);
    }
    const got = flux.reduce((sum, f) => sum + 1 - f, 0);
    assert.ok(Math.abs(got / width - 1) < 2e-3, `${ion} equivalent width ${got} km/s, expected ${width}`);
  };

  it('hot and cold gas at one velocity keep their own widths', async () => {
    check(await spectra('CIII', [[16, 0, 1e4], [14.5, 0, 3e6]]), 'CIII', { 25: 0.00532, 40: 0.02358, 60: 0.09816, 100: 0.59896, 500: 0.99965 }, 189.579);
  });

  it('a strong narrow line has the right damping wings', async () => {
    check(await spectra('MgII', [[17, 0, 1e4]]), 'MgII', { 25: 0.00198, 30: 0.30713, 40: 0.56509, 100: 0.91773, 1000: 0.99915 }, 108.174);
  });

  it('a faint ion spread over many steps keeps its line', async () => {
    const cells = Array.from({ length: 101 }, (_, i) => [7.9, 10 * i - 500, 1e4]);
    const width = (await spectra('MgII', cells)).lines.MgII.flux.reduce((sum, f) => sum + 1 - f, 0);
    assert.ok(Math.abs(width / 0.0366467 - 1) < 2e-3, `equivalent width ${width} km/s`); // same reference as check()
  });

  it('a component keeps its width and column when many faint steps make it up', async () => {
    const r = await spectra('HI', [[11, 0, 1e8], [11, 400, 1e8]]);
    assert.deepEqual(r.compRows.HI.map((c) => [c[0], c[2], c[4]]), [[200, 11.3, 1284.4]]);
  });

  it('a line of very hot gas is as wide as its temperature says', async () => {
    const r = await spectra('HI', [[14.5, 0, 1e8]]);
    check(r, 'HI', { 0: 0.82977, 100: 0.8307, 500: 0.85183, 1000: 0.90322 }, 356.823);
    assert.ok(Math.abs(r.compRows.HI[0][4] - 1284.4) < 0.5, `b = ${r.compRows.HI[0][4]}`);
  });

  it('log N is the sum over the steps, also for a faint ion', async () => {
    assert.equal((await spectra('OVII', [[10.3, 0, 1e6], [10.3, 40, 1e6]])).logNMap.OVII, 10.6);
    assert.equal((await spectra('OVI', [[-9, 0, 1e6]])).logNMap.OVI, 0); // the pages show < 10
    assert.equal((await spectra('MgII', [[12.07, 0, 1e4], [12.07, 90, 1e4], [12.07, 300, 1e4]])).logNMap.MgII, 12.55);
  });

  it('gas faster than the velocity range counts in log N and draws no line at the edge', async () => {
    const r = await spectra('MgII', [[14, 2000, 1e4]]);
    assert.equal(r.logNMap.MgII, 14);
    assert.ok(r.lines.MgII.flux.every((f) => f > 0.999));
    assert.deepEqual([r.compRows.MgII, r.aodMap.MgII], [[], [null, []]]);
  });

  it('a ray reads a fine cube that it crosses away from its closest point to the centre', async () => {
    const fw = await loadFastVizFresh();
    const levels = { L0: { n: 2, half_kpc: 40 }, L1: { n: 2, half_kpc: 10 }, L2: { n: 2, half_kpc: 2 } };
    const field = { vmin: -30, vmax: 0, cubes: { L0: {}, L1: {}, L2: {} } };
    const manifest = { levels, gas: { fields: { nH: field, MgII: field } } };
    const q: Record<string, number> = { L0: 100, L1: 150, L2: 200 };
    const loaded: string[] = [];
    const progress: number[] = [];
    const loader = {
      load: async (_group: string, field: string, L: string) => {
        loaded.push(`${field}.${L}`);
        return { n: 2, data: new Uint8Array(8).fill(q[L]) };
      },
    };
    // Through the corner of the L1 box: closest point (8, 8, 1), 11.4 kpc from the centre, more than the half width of 10
    const r = await fw.castRayThroughCubes({
      manifest, loader, p0d: [28, -12, 1], p1d: [-12, 28, 1], regKeys: ['MgII'], onProgress: (f: number) => progress.push(f),
    });
    assert.deepEqual(loaded, ['nH.L1', 'MgII.L1', 'nH.L0', 'MgII.L0']);
    assert.deepEqual(progress, [0.25, 0.5, 0.75, 1]);
    const n = (L: string): number => 10 ** (-30 + ((q[L] - 1) * 30) / 254);
    const column = Math.SQRT2 * 3.0856775814913673e21 * (4 * n('L1') + 36 * n('L0'));
    assert.equal(r.logNMap.MgII, Math.round(Math.log10(column) * 100) / 100);
  });

  it('the four pages cast rays only through the shared function', () => {
    for (const p of ['cgm', 'icm', 'igm', 'ism']) {
      const src = readFileSync(resolve(REPO_ROOT, `portals/${p}/js/app.js`), 'utf8');
      const cast = src.slice(src.indexOf('async function castCubeRay'), src.indexOf('async function submitJob'));
      assert.match(cast, /await FW\.castRayThroughCubes\(/, p);
      assert.match(cast, /if \(!FW\?\.castRayThroughCubes\) throw new Error\(/, p);
      assert.doesNotMatch(cast, /manifest\.levels|loader\.load|10 \*\*/, `${p} has its own level rule or sampler`);
    }
  });
});

describe('portals/shared/js/fast_viz_wasm.js hardening & WASM fallback/parity', () => {
  it('runs pure-JS fallback cleanly when WASM is absent and guards raw pointers/exports', async () => {
    const fw = await loadFastVizFresh();
    assert.equal(fw.WASM_LEVEL_KEYS.length, 5);
    assert.equal(fw.WASM_ION_KEYS.length, 12);
    assert.equal(fw.WASM_FIELD_KEYS.length, 18);
    assert.equal(fw.DEFAULT_ATOMS.length, 12);
    assert.equal(fw.wasmReady(), false);
    assert.equal(fw.getWasmExports(), null);

    // Raw pointer invocations must return 0 safely instead of throwing when WASM is absent
    assert.equal(fw.wasm_decode_lut_volume(123), 0);
    assert.equal(fw.stageCubeInWasm(new Uint8Array(8), null), 0);
    assert.equal(fw.stageCubeInWasm(new Uint8Array(0)), 0);
    fw.resetWasmCubeCache();

    // getMaxCubeCacheBytes survives throwing matchMedia
    const origMM = globalThis.matchMedia;
    try {
      globalThis.matchMedia = (() => { throw new Error('boom'); }) as typeof globalThis.matchMedia;
      assert.ok(fw.getMaxCubeCacheBytes() >= 32 * 1024 * 1024);
    } finally {
      globalThis.matchMedia = origMM;
    }
  });

  it('rejects empty-export WASM, recovers on subsequent valid load, and handles OOM/out-of-bounds alloc stubs', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cgs-wasm-test-'));
    try {
      const emptyPath = join(dir, 'empty.wasm');
      writeFileSync(emptyPath, new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]));
      const oomPath = join(dir, 'oom.wasm');
      writeFileSync(oomPath, buildStubWasmModule(0));
      const oobPath = join(dir, 'oob.wasm');
      writeFileSync(oobPath, buildStubWasmModule(99_999_999));

      // Empty exports rejected cleanly and do not poison later initFastVizWasm calls
      const fwEmpty = await loadFastVizFresh();
      assert.equal(await fwEmpty.initFastVizWasm(pathToFileURL(emptyPath).href), null);
      assert.equal(fwEmpty.wasmReady(), false);
      assert.equal(await fwEmpty.initFastVizWasm(pathToFileURL(join(dir, 'missing.wasm')).href), null);
      assert.ok(await fwEmpty.initFastVizWasm(REAL_WASM_URL));
      assert.equal(fwEmpty.wasmReady(), true);

      // OOM (wasm_alloc -> 0) and OOB (wasm_alloc -> 99_999_999) fall back to pure JS without crashing
      for (const p of [oomPath, oobPath]) {
        const fw = await loadFastVizFresh();
        assert.ok(await fw.initFastVizWasm(pathToFileURL(p).href));
        assert.equal(fw.stageCubeInWasm(new Uint8Array(16)), 0);
        assert.equal(fw.wasm_decode_lut_volume(64), 0); // missing export
        const q = new Uint8Array([0, 1, 128, 255]);
        const dec = fw.wasm_decode_lut_volume(q, -5, 5, { mode: 0 }) as Float32Array;
        assert.ok(dec instanceof Float32Array && Number.isNaN(dec[0]) && Math.abs(dec[1] + 5) < 1e-5);
        const packed = fw.wasm_pack_velocity(new Uint8Array([0, 100]), new Uint8Array([100, 120]), new Uint8Array([100, 140]));
        assert.deepEqual(Array.from(packed), [128, 128, 128, 0, 100, 120, 140, 255]);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('hardens createStreamingRaySampler, wasm_cast_cube_ray, wasm_synthesize_voigt_12ions, wasm_decode_lut_volume, and wasm_pack_velocity', async () => {
    const fw = await loadFastVizFresh();

    // Streaming ray sampler bounds, invalid keys, truncated cube guard, and overflow guard
    const sampler = fw.createStreamingRaySampler({
      p0d: [Number.NaN, 0, -200],
      p1d: [0, 0, 200],
      nSteps: 100000, // clamped to 65535
    });
    assert.equal(sampler.levelNeedsLoading(null), false);
    assert.equal(sampler.levelNeedsLoading('L0'), true);
    assert.equal(sampler.levelNeedsLoading('L9'), false);
    // Truncated cube (length 10 < 4^3 = 64) must not poison samples with NaN
    sampler.ingestCube('L0', 'nH', new Uint8Array(10).fill(200), { n: 4, half: 400, vmin: -6, vmax: 2 });
    const small = fw.createStreamingRaySampler({ p0d: [0, 0, -50], p1d: [0, 0, 50], nSteps: 8 });
    small.ingestCube('L0', 'T', new Uint8Array(8).fill(255), { n: 2, half: 400, vmin: 500, vmax: 600 }); // 10^600 overflows -> 2e4 fallback
    small.ingestCube('L0', 'vx', new Uint8Array(8).fill(255), { n: 2, half: 400, vmin: -2000, vmax: 2000 });
    small.ingestCube('L0', 'vz', new Uint8Array(8).fill(255), { n: 2, half: 400, vmin: -2000, vmax: 2000 });
    small.ingestCube('L0', 'HI', new Uint8Array(8).fill(128), { n: 2, half: 400, vmin: -1e308, vmax: 1e308 });
    const fin = small.finish();
    assert.equal(fin.nSteps, 8);
    assert.ok(fin.temp.every((t) => Number.isFinite(t) && t === 2e4));
    assert.ok(fin.vlos.every((v) => v === 2000));
    assert.equal(sampler.finish().nSteps, 65535);

    // wasm_cast_cube_ray null/non-object handling
    const castNull = fw.wasm_cast_cube_ray(null) as { nSteps: number; usedWasm: boolean; samples: Float32Array };
    assert.equal(castNull.nSteps, 512);
    assert.equal(castNull.usedWasm, false);
    assert.equal(castNull.samples.length, 512 * 18);

    // wasm_cast_cube_ray fallback infers cube dimension via cbrt when explicit n is omitted (bare Uint8Array or { data })
    const castBare = fw.wasm_cast_cube_ray({
      cubes: { L0: { nH: new Uint8Array(8).fill(128) } },
      nSteps: 4,
    }) as { usedWasm: boolean; samples: Float32Array };
    assert.equal(castBare.usedWasm, false);
    for (let s = 0; s < 4; s++) {
      assert.equal(castBare.samples[s * 18], 0);
    }

    const castObjNoN = fw.wasm_cast_cube_ray({
      cubes: { L0: { nH: { data: new Uint8Array(8).fill(128) } } },
      nSteps: 4,
    }) as { usedWasm: boolean; samples: Float32Array };
    assert.equal(castObjNoN.usedWasm, false);
    for (let s = 0; s < 4; s++) {
      assert.equal(castObjNoN.samples[s * 18], 0);
    }

    // createStreamingRaySampler treats n: 0 as unknown sentinel (infers cbrt) while rejecting invalid negative n
    const zeroNSampler = fw.createStreamingRaySampler({ p0d: [0, 0, -50], p1d: [0, 0, 50], nSteps: 4 });
    zeroNSampler.ingestCube('L0', 'nH', new Uint8Array(8).fill(128), { n: 0, vmin: -10, vmax: 10 });
    zeroNSampler.ingestCube('L0', 'Z', new Uint8Array(8).fill(128), { n: -1, vmin: -10, vmax: 10 });
    const zeroNFin = zeroNSampler.finish();
    for (let s = 0; s < 4; s++) {
      assert.equal(zeroNFin.samples[s * 18], 0);
      assert.ok(Number.isNaN(zeroNFin.samples[s * 18 + 2]));
    }

    // wasm_synthesize_voigt_12ions missing buffers & truncated/plain arrays & invalid atomic overrides
    const emptyVoigt = fw.wasm_synthesize_voigt_12ions(null) as { lines: Record<string, unknown>; usedWasm: boolean };
    assert.deepEqual(emptyVoigt.lines, {});
    assert.equal(emptyVoigt.usedWasm, false);

    const sArr = Array.from({ length: 18 * 4 }, () => Number.NaN);
    sArr[3] = -5.0; // HI step 0
    sArr[18 + 3] = -4.5; // HI step 1
    const vRes = fw.wasm_synthesize_voigt_12ions({
      samples: sArr,
      vlos: [0, Number.NaN, 10, 20],
      temp: [1e4, -5, 1e4, Number.NaN],
      nSteps: 512, // clamped down to 4
      dlCm: -1, // defaults to CM_PER_KPC
      du: 0, // defaults to 1
      nGrid: 65,
      u0: -100,
      regKeys: ['HI', 'CIV'],
      wantTau: true,
      ions: { HI: { lam0_A: -1, f: Number.NaN, gamma_s: -1, mass_amu: 0, b_min: 0 } },
    }) as {
      lines: Record<string, { flux: Float64Array | Float32Array }>;
      tauByIon: Record<string, Float32Array>;
      logNMap: Record<string, number>;
    };
    assert.deepEqual(Object.keys(vRes.lines), ['HI', 'CIV']);
    assert.ok(vRes.lines.HI.flux.every((v) => Number.isFinite(v) && v >= 0 && v <= 1));
    assert.ok(vRes.tauByIon.HI.every((v) => Number.isFinite(v) && v >= 0));
    assert.ok(Number.isFinite(vRes.logNMap.HI) && vRes.logNMap.HI > 10);

    // wasm_decode_lut_volume contracts & unaligned LUT view & missing/short LUT fallback
    assert.throws(() => fw.wasm_decode_lut_volume([1, 2, 3]), /expected Uint8Array/);
    assert.equal((fw.wasm_decode_lut_volume(new Uint8Array(0), 0, 1, { mode: 2 }) as Uint8Array).length, 0);
    assert.equal((fw.wasm_decode_lut_volume(new Uint8Array(0), 0, 1, null) as Float32Array).length, 0);
    const backing = new Uint8Array(1025);
    for (let i = 0; i < 256; i++) {
      backing[1 + i * 4] = i;
      backing[1 + i * 4 + 1] = 255 - i;
      backing[1 + i * 4 + 2] = 10;
      backing[1 + i * 4 + 3] = 255;
    }
    const unalignedLut = backing.subarray(1, 1025);
    assert.equal(unalignedLut.byteOffset % 4, 1);
    const rgba = fw.wasm_decode_lut_volume(new Uint8Array([0, 10, 255]), 0, 1, { mode: 2, lutRgba: unalignedLut }) as Uint8Array;
    assert.deepEqual(Array.from(rgba), [0, 255, 10, 255, 10, 245, 10, 255, 255, 0, 10, 255]);
    // Short/missing LUT falls back deterministically to Float32Array mode 0
    const shortLutOut = fw.wasm_decode_lut_volume(new Uint8Array([0, 1, 255]), -2, 2, { mode: 2, lutRgba: new Uint8Array(16) });
    assert.ok(shortLutOut instanceof Float32Array);
    assert.ok(Number.isNaN(shortLutOut[0]) && Math.abs(shortLutOut[1] + 2) < 1e-5 && Math.abs(shortLutOut[2] - 2) < 1e-5);
    // Overflowing log10 mode returns 0 instead of Infinity
    const logOut = fw.wasm_decode_lut_volume(new Uint8Array([0, 255]), 500, 600, { mode: 1 }) as Float32Array;
    assert.deepEqual(Array.from(logOut), [0, 0]);

    // wasm_pack_velocity errors & sentinel
    assert.throws(() => fw.wasm_pack_velocity(null, [], []), /expected component cubes/);
    assert.throws(() => fw.wasm_pack_velocity(new Uint8Array(2), new Uint8Array(3), new Uint8Array(2)), /differ in size/);
    assert.equal(fw.wasm_pack_velocity(new Uint8Array(0), new Uint8Array(0), new Uint8Array(0)).length, 0);
  });

  it('matches pure-JS fallback when real portals/cgm/js/fast_viz.wasm is loaded', async () => {
    const fwJs = await loadFastVizFresh();
    const fwWasm = await loadFastVizFresh();
    assert.ok(await fwWasm.initFastVizWasm(REAL_WASM_URL));
    assert.equal(fwWasm.wasmReady(), true);

    // 1. Velocity packing parity
    const qx = new Uint8Array(80).fill(128);
    const qy = new Uint8Array(80).fill(140);
    const qz = new Uint8Array(80).fill(110);
    qx[3] = 0;
    assert.deepEqual(fwWasm.wasm_pack_velocity(qx, qy, qz), fwJs.wasm_pack_velocity(qx, qy, qz));

    // 2. LUT decoding parity (mode 0, mode 1, mode 2 + missing LUT fallback -> Float32Array)
    const q = new Uint8Array([0, 1, 64, 128, 255]);
    const jsM0 = fwJs.wasm_decode_lut_volume(q, -4, 4, { mode: 0 }) as Float32Array;
    const wmM0 = fwWasm.wasm_decode_lut_volume(q, -4, 4, { mode: 0 }) as Float32Array;
    assert.ok(Number.isNaN(jsM0[0]) && Number.isNaN(wmM0[0]));
    for (let i = 1; i < q.length; i++) assert.ok(Math.abs(jsM0[i] - wmM0[i]) < 1e-5);

    const jsM1 = fwJs.wasm_decode_lut_volume(q, -3, 1, { mode: 1 }) as Float32Array;
    const wmM1 = fwWasm.wasm_decode_lut_volume(q, -3, 1, { mode: 1 }) as Float32Array;
    for (let i = 0; i < q.length; i++) assert.ok(Math.abs(jsM1[i] - wmM1[i]) < 1e-4);

    const lut = new Uint8Array(1024);
    for (let i = 0; i < 256; i++) {
      lut[i * 4] = i;
      lut[i * 4 + 1] = 255 - i;
      lut[i * 4 + 2] = (i * 3) & 255;
      lut[i * 4 + 3] = 255;
    }
    assert.deepEqual(
      fwWasm.wasm_decode_lut_volume(q, 0, 1, { mode: 2, lutRgba: lut }),
      fwJs.wasm_decode_lut_volume(q, 0, 1, { mode: 2, lutRgba: lut }),
    );
    const wmMissingLut = fwWasm.wasm_decode_lut_volume(q, -1, 1, { mode: 2, lutRgba: null });
    assert.ok(wmMissingLut instanceof Float32Array && wmMissingLut.length === q.length);

    // 3. Ray cast (single uniform cube): always the JS sampler
    const cubes = {
      L0: {
        nH: { data: new Uint8Array(8).fill(128), n: 2, half: 200, vmin: -6, vmax: 2 },
        T: { data: new Uint8Array(8).fill(128), n: 2, half: 200, vmin: 3, vmax: 7 },
        HI: { data: new Uint8Array(8).fill(150), n: 2, half: 200, vmin: -10, vmax: 0 },
      },
    };
    const rayArgs = { cubes, p0d: [0, 0, -100], p1d: [0, 0, 100], nSteps: 16 };
    const rJs = fwJs.wasm_cast_cube_ray(rayArgs) as { usedWasm: boolean; samples: Float32Array; temp: Float32Array };
    const rWm = fwWasm.wasm_cast_cube_ray(rayArgs) as { usedWasm: boolean; samples: Float32Array; temp: Float32Array };
    assert.equal(rJs.usedWasm, false);
    assert.equal(rWm.usedWasm, false);
    assert.deepEqual(rWm.samples, rJs.samples);
    assert.deepEqual(rWm.temp, rJs.temp);

    fwWasm.resetWasmCubeCache();
  });

  it('returns null cleanly without loadPromise TDZ or stale cache when WebAssembly or fetch is unavailable', async () => {
    const origWasm = globalThis.WebAssembly;
    const origFetch = globalThis.fetch;
    const realWasmBytes = new Uint8Array(readFileSync(resolve(REPO_ROOT, 'portals/cgm/js/fast_viz.wasm')));
    const remoteUrl = 'https://example.invalid/fast_viz.wasm';

    // 1. WebAssembly unavailable -> resolves to null (no TDZ ReferenceError) and recovers once restored
    const fwNoWasm = await loadFastVizFresh();
    try {
      (globalThis as unknown as { WebAssembly: unknown }).WebAssembly = undefined;
      assert.equal(await fwNoWasm.initFastVizWasm(REAL_WASM_URL), null);
      assert.equal(fwNoWasm.wasmReady(), false);
    } finally {
      globalThis.WebAssembly = origWasm;
    }
    assert.ok(await fwNoWasm.initFastVizWasm(REAL_WASM_URL));
    assert.equal(fwNoWasm.wasmReady(), true);

    // 2. fetch unavailable with https URL -> resolves to null (no TDZ ReferenceError) and retries once fetch returns
    const fwNoFetch = await loadFastVizFresh();
    try {
      (globalThis as unknown as { fetch: unknown }).fetch = undefined;
      assert.equal(await fwNoFetch.initFastVizWasm(remoteUrl), null);
      assert.equal(fwNoFetch.wasmReady(), false);

      let fetchCalls = 0;
      (globalThis as unknown as { fetch: unknown }).fetch = async () => {
        fetchCalls += 1;
        return new Response(realWasmBytes, {
          status: 200,
          headers: { 'content-type': 'application/wasm' },
        });
      };
      assert.ok(await fwNoFetch.initFastVizWasm(remoteUrl));
      assert.equal(fetchCalls, 1);
      assert.equal(fwNoFetch.wasmReady(), true);
    } finally {
      globalThis.fetch = origFetch;
      globalThis.WebAssembly = origWasm;
    }
  });
});
