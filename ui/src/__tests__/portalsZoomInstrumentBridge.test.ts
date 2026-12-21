import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';
import { Window } from 'happy-dom';

import {
  GAIN_MIN,
  PAN_FRAC,
  ZOOM_RATIO,
  bricksFromMeta,
  hostedVoxelKpc,
  makeLru,
  nativeCellKpc,
  needsRebuild,
  nextPow2,
  planDetail,
  // @ts-expect-error -- plain JS shared portal module
} from '../../../portals/shared/js/hybrid_zoom.js';
import {
  applyUnified3dEmptyState,
  compositeStageOverlays,
  createStudioHostBridge,
  createTelemetryTracker,
  renderUnified3dEmptyState,
  // @ts-expect-error -- plain JS shared portal module
} from '../../../portals/shared/js/studioHostBridge.js';

const REPO_ROOT = resolve(process.cwd(), '..');
const STATE_JS_PATH = resolve(REPO_ROOT, 'portals/cgm/js/state.js');
const INSTRUMENT_JS_PATH = resolve(REPO_ROOT, 'portals/shared/js/instrument.js');

const LT = String.fromCharCode(60);
const SCRIPT_XSS = `${LT}script${'>'}alert(1)${LT}/script${'>'}`;

let tempDirs: string[] = [];
after(() => {
  for (const dir of tempDirs) {
    rmSync(dir, { recursive: true, force: true });
  }
  tempDirs = [];
});

async function loadSharedInstrumentModule() {
  const src = readFileSync(INSTRUMENT_JS_PATH, 'utf8');
  const stateUrl = pathToFileURL(STATE_JS_PATH).href;
  const rewritten = src.replace(/from\s+["']\.\/state\.js(?:\?[^"']*)?["']/, `from ${JSON.stringify(stateUrl)}`);
  assert.notEqual(rewritten, src, 'expected shared/js/instrument.js to import ./state.js');
  const dir = mkdtempSync(join(tmpdir(), 'cgs-inst-test-'));
  tempDirs.push(dir);
  const file = join(dir, 'instrument.mjs');
  writeFileSync(file, rewritten, 'utf8');
  const mod = (await import(pathToFileURL(file).href)) as {
    createInstrument: (els: unknown, ctx: unknown) => {
      build: () => void;
      sync: () => void;
      syncV: () => void;
      fill: (inp: unknown) => void;
      STOPS: number[];
      destroy: () => void;
    };
  };
  const stateMod = (await import(stateUrl)) as {
    makeRegistry: (cfg: unknown) => {
      IONS: Array<{ key: string; label: string; band: string; order?: number }>;
      ION: Record<string, { key: string; label: string; band: string }>;
      KEYS: string[];
      BANDS: Record<string, { label: string; R: { min: number; max: number; default: number; pair?: [number, number] } }>;
      BAND_KEYS: string[];
      SNR: { min: number; max: number; default: number; pair: [number, number] };
      DEF: {
        ions: string[];
        layout: string;
        R: Record<string, [number, number]>;
        sn: [number, number];
        vhw: number;
      };
    };
  };
  return { createInstrument: mod.createInstrument, makeRegistry: stateMod.makeRegistry };
}

function makeStubThree() {
  class Vector3 {
    x: number;
    y: number;
    z: number;
    constructor(x = 0, y = 0, z = 0) {
      this.x = x;
      this.y = y;
      this.z = z;
    }
    clone() {
      return new Vector3(this.x, this.y, this.z);
    }
    set(x: number, y: number, z: number) {
      this.x = x;
      this.y = y;
      this.z = z;
      return this;
    }
    copy(v: Vector3) {
      return this.set(v.x, v.y, v.z);
    }
    add(v: Vector3) {
      this.x += v.x;
      this.y += v.y;
      this.z += v.z;
      return this;
    }
    sub(v: Vector3) {
      this.x -= v.x;
      this.y -= v.y;
      this.z -= v.z;
      return this;
    }
    addScaledVector(v: Vector3, s: number) {
      this.x += v.x * s;
      this.y += v.y * s;
      this.z += v.z * s;
      return this;
    }
    multiplyScalar(s: number) {
      this.x *= s;
      this.y *= s;
      this.z *= s;
      return this;
    }
    lengthSq() {
      return this.x * this.x + this.y * this.y + this.z * this.z;
    }
    length() {
      return Math.sqrt(this.lengthSq());
    }
    distanceTo(v: Vector3) {
      return Math.hypot(this.x - v.x, this.y - v.y, this.z - v.z);
    }
    normalize() {
      const len = this.length();
      return len > 0 ? this.multiplyScalar(1 / len) : this;
    }
    dot(v: Vector3) {
      return this.x * v.x + this.y * v.y + this.z * v.z;
    }
    crossVectors(a: Vector3, b: Vector3) {
      const ax = a.x, ay = a.y, az = a.z;
      const bx = b.x, by = b.y, bz = b.z;
      this.x = ay * bz - az * by;
      this.y = az * bx - ax * bz;
      this.z = ax * by - ay * bx;
      return this;
    }
    applyAxisAngle(axis: Vector3, angle: number) {
      const c = Math.cos(angle);
      const s = Math.sin(angle);
      const kDotV = axis.dot(this);
      const cross = new Vector3().crossVectors(axis, this);
      this.x = this.x * c + cross.x * s + axis.x * kDotV * (1 - c);
      this.y = this.y * c + cross.y * s + axis.y * kDotV * (1 - c);
      this.z = this.z * c + cross.z * s + axis.z * kDotV * (1 - c);
      return this;
    }
  }
  return { Vector3 };
}

function withDom<T>(url: string, fn: (win: Window) => T): T {
  const win = new Window({ url });
  const prevWinDesc = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const prevDocDesc = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const prevNavDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'window', { value: win, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'document', { value: win.document, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'navigator', { value: win.navigator, configurable: true, writable: true });
  try {
    return fn(win);
  } finally {
    if (prevWinDesc) Object.defineProperty(globalThis, 'window', prevWinDesc);
    else delete (globalThis as Record<string, unknown>).window;
    if (prevDocDesc) Object.defineProperty(globalThis, 'document', prevDocDesc);
    else delete (globalThis as Record<string, unknown>).document;
    if (prevNavDesc) Object.defineProperty(globalThis, 'navigator', prevNavDesc);
    else delete (globalThis as Record<string, unknown>).navigator;
    void win.close();
  }
}

describe('portals/shared/js/hybrid_zoom.js defensive hardening', () => {
  const LEVELS = [
    { half: 400, n: 256 },
    { half: 100, n: 256 },
    { half: 25, n: 256 },
  ];
  const BRICKS = [
    { min: [90, 88, 70], max: [100, 98, 80], r10: 0.1 },
    { min: [-200, -200, -200], max: [200, 200, 200], r10: 2.5 },
  ];

  it('preserves constants and guards nextPow2 against NaN/Inf/non-positive/overflow', () => {
    assert.equal(PAN_FRAC, 0.3);
    assert.equal(ZOOM_RATIO, 1.8);
    assert.equal(GAIN_MIN, 1.5);
    assert.equal(nextPow2(Number.NaN), 1);
    assert.equal(nextPow2(Number.POSITIVE_INFINITY), 1);
    assert.equal(nextPow2(Number.NEGATIVE_INFINITY), 1);
    assert.equal(nextPow2(-10), 1);
    assert.equal(nextPow2(0), 1);
    assert.equal(nextPow2(1), 1);
    assert.equal(nextPow2(1.01), 2);
    assert.equal(nextPow2(64), 64);
    assert.equal(nextPow2(65), 128);
    assert.equal(nextPow2(1e308), 2 ** 52);
    assert.equal(Number.isFinite(nextPow2(1e308)), true);
  });

  it('guards needsRebuild, nativeCellKpc, and hostedVoxelKpc against malformed inputs', () => {
    assert.equal(needsRebuild(null, { center: [0, 0, 0], half: 10 }), true);
    assert.equal(needsRebuild({ center: [0, 0, Number.NaN], half: 10 }, { center: [0, 0, 0], half: 10 }), true);
    assert.equal(needsRebuild({ center: [0, 0, 0], half: 0 }, { center: [0, 0, 0], half: 10 }), true);
    assert.equal(needsRebuild({ center: [0, 0, 0], half: 10 }, null), false);
    assert.equal(needsRebuild({ center: [0, 0, 0], half: 10 }, { center: [0, 0, 0], half: Number.POSITIVE_INFINITY }), false);
    assert.equal(needsRebuild({ center: [0, 0, 0], half: 10 }, { center: [Number.NaN, 0, 0], half: 10 }), false);
    assert.equal(needsRebuild({ center: [0, 0, 0], half: 10 }, { center: [2.9, 0, 0], half: 10 }), false);
    assert.equal(needsRebuild({ center: [0, 0, 0], half: 10 }, { center: [3.1, 0, 0], half: 10 }), true);

    assert.equal(nativeCellKpc(null, [0, 0, 0], 1), Number.POSITIVE_INFINITY);
    assert.equal(nativeCellKpc(BRICKS, [0, 0], 1), Number.POSITIVE_INFINITY);
    assert.equal(nativeCellKpc(BRICKS, [0, 0, 0], -1), Number.POSITIVE_INFINITY);
    assert.equal(
      nativeCellKpc(
        [
          null,
          { min: [0, 0], max: [1, 1, 1], r10: 0.01 },
          { min: [0, 0, 0], max: [1, 1, Number.NaN], r10: 0.01 },
          { min: [0, 0, 0], max: [1, 1, 1], r10: -0.5 },
          { min: [0, 0, 0], max: [1, 1, 1], r10: '0.01' },
          { min: [0, 0, 0], max: [1, 1, 1], r10: 0.25 },
        ],
        [0.5, 0.5, 0.5],
        0.5,
      ),
      0.25,
    );

    assert.equal(hostedVoxelKpc(null, [0, 0, 0], 1), Number.POSITIVE_INFINITY);
    assert.equal(hostedVoxelKpc(LEVELS, [1e308, 0, 0], 1e308), Number.POSITIVE_INFINITY);
    assert.equal(
      hostedVoxelKpc(
        [
          null,
          { half: 0, n: 128 },
          { half: 400, n: Number.NaN },
          { half: 400, n: 0 },
          { half: 400, n: 256 },
        ],
        [50, 0, 0],
        10,
      ),
      3.125,
    );
  });

  it('guards planDetail, bricksFromMeta, and makeLru against bad bounds and unbounded size', () => {
    assert.equal(planDetail(), null);
    assert.equal(planDetail(null), null);
    assert.equal(planDetail({ target: [95, 93, Number.NaN], hv: 4, pxKpc: 0.01, levels: LEVELS, bricks: BRICKS }), null);
    assert.equal(planDetail({ target: [95, 93, 75], hv: 0, pxKpc: 0.01, levels: LEVELS, bricks: BRICKS }), null);
    assert.equal(planDetail({ target: [95, 93, 75], hv: 4, pxKpc: -1, levels: LEVELS, bricks: BRICKS }), null);
    assert.equal(planDetail({ target: [95, 93, 75], hv: 4, pxKpc: 0.01, nMax: Number.NaN, levels: LEVELS, bricks: BRICKS }), null);
    assert.equal(planDetail({ target: [95, 93, 75], hv: 4, pxKpc: 0.01, nMax: 0, levels: LEVELS, bricks: BRICKS }), null);
    assert.equal(
      planDetail({
        target: [95, 93, 75],
        hv: 4,
        pxKpc: 0.01,
        levels: LEVELS,
        bricks: [{ min: [90, 90, 70], max: [100, 100, 80], r10: 0 }],
      }),
      null,
    );

    const validPlan = planDetail({
      target: [94.8, 93.1, 74.7],
      hv: 4,
      pxKpc: 8 / 800,
      lodC: Number.NaN,
      levels: LEVELS,
      bricks: BRICKS,
    });
    assert.ok(validPlan);
    assert.equal(validPlan.n, 128);
    assert.equal(validPlan.dxHost, 3.125);

    const zeroPlan = planDetail({
      target: [-0.01, 0, 0],
      hv: 4,
      pxKpc: 0,
      lodC: 0,
      levels: [{ half: 400, n: 64 }],
      bricks: [{ min: [-10, -10, -10], max: [10, 10, 10], r10: 0.1 }],
    });
    assert.ok(zeroPlan);
    assert.equal(Object.is(zeroPlan.center[0], 0), true);

    assert.deepEqual(bricksFromMeta(null), []);
    assert.deepEqual(
      bricksFromMeta({
        brick_boxes: [
          'bad',
          [1, 2, 3],
          [0, 1, 2, 3, 4, Number.NaN],
          [0, 1, 2, 3, 4, 5],
          [1, 2, 3, 4, 5, 6],
        ],
        brick_r10_kpc: ['skip', 0.1, 0.2, -1, 0.3],
      }),
      [
        { min: [0, 1, 2], max: [3, 4, 5], r10: Number.POSITIVE_INFINITY },
        { min: [1, 2, 3], max: [4, 5, 6], r10: 0.3 },
      ],
    );

    const zeroLru = makeLru(0);
    zeroLru.set('a', 1);
    assert.equal(zeroLru.size, 0);
    assert.equal(zeroLru.get('a'), undefined);

    const nanLru = makeLru(Number.NaN);
    for (let i = 0; i < 10; i++) nanLru.set(`k${i}`, i);
    assert.equal(nanLru.size, 4);
    assert.equal(nanLru.get('k0'), undefined);
    assert.equal(nanLru.get('k9'), 9);
    nanLru.clear();
    assert.equal(nanLru.size, 0);
  });
});

describe('portals/shared/js/instrument.js XSS, DOM, bounds & cleanup hardening', () => {
  it('renders band labels safely without innerHTML XSS and supports hyphenated band keys & destroy()', async () => {
    const { createInstrument, makeRegistry } = await loadSharedInstrumentModule();
    withDom('http://127.0.0.1:8790/portals/cgm/', (win) => {
      const doc = win.document;
      const rsliders = doc.createElement('div');
      const sn0 = doc.createElement('input');
      sn0.type = 'range';
      const sn1 = doc.createElement('input');
      sn1.type = 'range';
      const snOut0 = doc.createElement('output');
      const snOut1 = doc.createElement('output');
      const sn1wrap = doc.createElement('div');
      const vhw = doc.createElement('input');
      vhw.type = 'range';
      const vhwOut = doc.createElement('output');
      doc.body.append(rsliders, sn0, sn1, snOut0, snOut1, sn1wrap, vhw, vhwOut);

      const xssLabel = `FUV "${SCRIPT_XSS}`;
      const reg = makeRegistry({
        ions: [
          { key: 'HI', label: 'H I', band: 'far-uv', order: 0 },
          { key: 'OVI', label: 'O VI', band: 'euv', order: 1 },
        ],
        bands: {
          'far-uv': { label: xssLabel, R: { min: 1000, max: 100000, default: 20000, pair: [20000, 40000] } },
          euv: { label: 'EUV', R: { min: 500, max: 50000, default: 10000, pair: [10000, 20000] } },
        },
        snr: { min: 2, max: 100, default: 10, pair: [20, 5] },
        defaults: { ions: ['HI', 'OVI'], layout: '2R', sn: [20, 5], vhw: 400 },
      });
      const S = {
        ions: ['HI', 'OVI'],
        layout: '2R',
        R: { 'far-uv': [20000, 40000], euv: [10000, 20000] },
        sn: [20, 5],
        vhw: 400,
      };
      const changes: string[] = [];
      const inst = createInstrument(
        { rsliders, sn: [sn0, sn1], snOut: [snOut0, snOut1], sn1wrap, vhw, vhwOut },
        { S, reg, vmax: () => 1500, onChange: (k: string) => changes.push(k) },
      );

      inst.build();
      assert.equal(rsliders.querySelectorAll('script').length, 0);
      const ems = rsliders.querySelectorAll('em');
      assert.equal(ems[0].textContent, xssLabel);
      assert.equal(sn1wrap.hidden, true);

      const farUv0 = doc.getElementById('R-far-uv-0') as unknown as {
        value: string;
        getAttribute: (name: string) => string | null;
        dispatchEvent: (ev: unknown) => boolean;
      };
      assert.ok(farUv0);
      assert.equal(farUv0.getAttribute('aria-valuetext'), 'R 20,000');
      assert.equal(farUv0.getAttribute('data-band'), 'far-uv');
      assert.equal(farUv0.getAttribute('data-slot'), '0');
      const euvTip = doc.getElementById('R-euv-0')?.getAttribute('data-tip') || '';
      assert.match(euvTip, /observable only redshifted/);

      farUv0.value = '1000';
      farUv0.dispatchEvent(new win.Event('input'));
      assert.equal(S.R['far-uv'][0], 100000);
      assert.equal(changes.at(-1), 'R');

      // Out-of-range S/N and fill values clamp cleanly instead of producing undefined/NaN
      sn0.value = '999999';
      sn0.dispatchEvent(new win.Event('input'));
      assert.equal(S.sn[0], inst.STOPS[inst.STOPS.length - 1]);

      inst.fill({ min: '0', max: '100', value: 'NaN', style: { setProperty: (k: string, v: string) => {
        assert.equal(k, '--pc');
        assert.equal(v, '0%');
      } } });

      // destroy() unbinds all listeners cleanly
      const countBeforeDestroy = changes.length;
      inst.destroy();
      farUv0.dispatchEvent(new win.Event('input'));
      sn0.dispatchEvent(new win.Event('input'));
      vhw.dispatchEvent(new win.Event('input'));
      assert.equal(changes.length, countBeforeDestroy);
    });
  });

  it('guards null els/ctx, invalid vmax, missing output nodes, and prototype keys', async () => {
    const { createInstrument } = await loadSharedInstrumentModule();
    const noopInst = createInstrument(null, null);
    assert.ok(noopInst.STOPS.length > 0);
    assert.doesNotThrow(() => noopInst.build());
    assert.doesNotThrow(() => noopInst.sync());
    assert.doesNotThrow(() => noopInst.syncV());
    assert.doesNotThrow(() => noopInst.destroy());

    withDom('http://127.0.0.1:8790/portals/cgm/', (win) => {
      const doc = win.document;
      const rsliders = doc.createElement('div');
      const vhw = doc.createElement('input');
      vhw.type = 'range';
      const inst = createInstrument(
        { rsliders, sn: [null], snOut: [], vhw, vhwOut: null },
        {
          S: { ions: ['HI'], layout: '1', R: Object.create(null), sn: [Number.NaN], vhw: Number.NaN },
          reg: {
            IONS: [{ key: 'HI', label: 'H I', band: 'uv' }],
            ION: Object.assign(Object.create(null), { HI: { key: 'HI', label: 'H I', band: 'uv' } }),
            BANDS: Object.create(null),
            BAND_KEYS: ['uv', 'constructor', '__proto__', 'toString'],
            SNR: { min: -5, max: Number.NaN },
          },
          vmax: () => Number.NaN,
          onChange: () => {},
        },
      );
      assert.doesNotThrow(() => inst.build());
      assert.doesNotThrow(() => inst.sync());
      assert.doesNotThrow(() => inst.syncV());
      assert.equal(rsliders.querySelectorAll('input').length, 0);
      inst.destroy();
    });
  });
});

describe('portals/shared/js/studioHostBridge.js defensive hardening', () => {
  it('hardens compositeStageOverlays and createTelemetryTracker against null opts and bad numbers', () => {
    const badCanvas = { width: Number.NaN, height: 100 };
    assert.equal(compositeStageOverlays(badCanvas, null), badCanvas);
    const validCanvas = { width: 100, height: 100 };
    assert.equal(compositeStageOverlays(validCanvas, null), validCanvas);

    let t = 100;
    const samples: Array<{ fps: number; renderMs: number }> = [];
    const tracker = createTelemetryTracker({
      emitIntervalMs: false,
      idleGapMs: null,
      windowSize: 999999,
      now: () => t,
      onEmit: (s: { fps: number; renderMs: number }) => samples.push(s),
    });
    assert.equal(tracker.setSubscribed(true), true);
    t = Number.NaN;
    assert.equal(tracker.recordFrame(12), false);
    t = 120;
    tracker.recordFrame('bad' as unknown as number);
    t = 140;
    tracker.recordFrame(10);
    // Clock rollback clears stale samples
    t = 50;
    tracker.recordFrame(8);
    assert.equal(tracker.computeSample().continuous, false);
    assert.equal(tracker.computeSample().renderMs, 8);
  });

  it('validates postMessage event origin/source and message shape in handleStudioMessage', () => {
    withDom('http://127.0.0.1:8790/portals/local3d/', (win) => {
      const parentWin = {};
      Object.defineProperty(win, 'parent', { value: parentWin, configurable: true });
      const calls: string[] = [];
      const bridge = createStudioHostBridge({
        getViewer: () => ({
          setPostFx: () => calls.push('postfx'),
          setClipPlanes: () => calls.push('clip'),
        }),
      });

      assert.equal(bridge.handleStudioMessage(null), false);
      assert.equal(bridge.handleStudioMessage([]), false);
      assert.equal(bridge.handleStudioMessage({ type: 123 }), false);
      assert.equal(bridge.handleStudioMessage({ type: '' }), false);
      assert.equal(bridge.handleStudioMessage({ type: 'cgs:postfx' }, null), false);
      assert.equal(
        bridge.handleStudioMessage({ type: 'cgs:postfx' }, { origin: 'https://evil.example', source: parentWin }),
        false,
      );
      assert.equal(
        bridge.handleStudioMessage({ type: 'cgs:postfx' }, { origin: 'http://127.0.0.1:8790', source: {} }),
        false,
      );
      assert.equal(
        bridge.handleStudioMessage({ type: 'cgs:postfx' }, { origin: 'http://127.0.0.1:8790', source: parentWin }),
        true,
      );
      assert.equal(
        bridge.handleStudioMessage({ type: 'cgs:clip' }, { origin: 'tauri://localhost', source: parentWin }),
        true,
      );
      assert.deepEqual(calls, ['postfx', 'clip']);
      bridge.disposeHandsFree();
    });

    withDom('https://halosight.example/portals/local3d/', (win) => {
      const parentWin = {};
      Object.defineProperty(win, 'parent', { value: parentWin, configurable: true });
      const bridge = createStudioHostBridge({
        getViewer: () => ({ setPostFx: () => {} }),
      });
      // Non-loopback host must reject tauri://localhost
      assert.equal(
        bridge.handleStudioMessage({ type: 'cgs:postfx' }, { origin: 'tauri://localhost', source: parentWin }),
        false,
      );
      bridge.disposeHandsFree();
    });

    const throwingOriginBridge = createStudioHostBridge({
      getViewer: () => ({ setPostFx: () => {} }),
      isAllowedOrigin: () => {
        throw new Error('boom');
      },
    });
    assert.equal(throwingOriginBridge.handleStudioMessage({ type: 'cgs:postfx' }, { origin: 'x' }), false);
  });

  it('clamps bounds, rejects NaN/Inf/coerced inputs, prevents prototype pollution, and sanitizes outputs', async () => {
    const T = makeStubThree();
    const cam = {
      isOrthographicCamera: false,
      near: 0.5,
      far: 20000,
      zoom: 1,
      top: 200,
      position: new T.Vector3(0, 0, 100),
      up: new T.Vector3(0, 0, 0),
      matrixWorld: { elements: [0, 0, 0, 0, 0, 0, 0] },
      updateProjectionMatrix() {},
      updateMatrixWorld() {},
      lookAt() {},
    };
    const ctrl = { target: new T.Vector3(0, 0, 0), minDistance: 0.5, maxDistance: 5000, update() {} };
    const calls: Array<[string, ...unknown[]]> = [];
    const sent: Array<Record<string, unknown>> = [];

    const bridge = createStudioHostBridge({
      getViewer: () => ({
        THREE: T,
        camera: cam,
        controls: ctrl,
        canvas: { width: 128, height: 128, toDataURL: () => 'data:image/png;base64,AA==' },
        renderer: {
          getContext: () => ({
            RENDERER: 1,
            getExtension: () => ({ UNMASKED_RENDERER_WEBGL: 2 }),
            getParameter: () => `Mock\x00GPU\n${'X'.repeat(400)}`,
          }),
        },
        setDepthBounds: (s: number, e: number) => calls.push(['depth', s, e]),
        setFov: (f: number) => calls.push(['fov', f]),
        setSpecies: async (sp: string) => {
          calls.push(['species', sp]);
          throw new Error('offline reject');
        },
        setStars: (p: unknown) => calls.push(['stars', p]),
        setAdaptiveQuality: (d: unknown) => calls.push(['aq', d]),
        getCameraPose: () => ({}),
        render() {},
      }),
      getStageEl: () => ({ clientWidth: 64, clientHeight: 64 }),
      postToParent: (p: Record<string, unknown>) => sent.push(p),
      beforeCapture: () => 'javascript:alert(1)',
    });

    // Camera step rejects non-finite/invalid numbers
    assert.equal(bridge.handleStudioMessage({ type: 'cgs:camera-step', kind: 'orbit', dAzimuthDeg: Number.POSITIVE_INFINITY }), false);
    assert.equal(bridge.handleStudioMessage({ type: 'cgs:camera-step', kind: 'pan', dx: Number.NaN, dy: 0 }), false);
    assert.equal(bridge.handleStudioMessage({ type: 'cgs:camera-step', kind: 'zoom', factor: true }), false);
    assert.equal(bridge.handleStudioMessage({ type: 'cgs:camera-step', kind: 'zoom', factor: 0 }), false);
    assert.equal(bridge.handleStudioMessage({ type: 'cgs:camera-step', kind: 'zoom', factor: 2 }), true);
    assert.equal(Number.isFinite(cam.position.z), true);

    // Camera preset rejects non-string
    assert.equal(bridge.handleStudioMessage({ type: 'cgs:camera-preset', preset: 42 }), true);
    assert.equal(bridge.handleStudioMessage({ type: 'cgs:camera-preset', preset: 'iso' }), true);
    assert.equal(Number.isFinite(cam.position.x) && Number.isFinite(cam.up.y), true);

    // Depth bounds ignore null/empty/false shadowing and clamp+order to [0, 1]
    assert.equal(
      bridge.handleStudioMessage({ type: 'cgs:set-depth-bounds', startFrac: null, endFrac: '', near: 1.5, far: -0.2 }),
      true,
    );
    assert.deepEqual(calls.find((c) => c[0] === 'depth'), ['depth', 0, 1]);

    // FOV ignores null/""/false/Symbol
    const sym = Symbol('bad');
    bridge.handleStudioMessage({ type: 'cgs:set-fov', fov: null });
    bridge.handleStudioMessage({ type: 'cgs:set-fov', fov: '   ' });
    bridge.handleStudioMessage({ type: 'cgs:set-fov', fov: false });
    bridge.handleStudioMessage({ type: 'cgs:set-fov', fov: sym });
    bridge.handleStudioMessage({ type: 'cgs:set-fov', fov: 55 });
    assert.deepEqual(calls.filter((c) => c[0] === 'fov'), [['fov', 55]]);

    // Species rejects control chars & oversized strings; async rejection is swallowed
    bridge.handleStudioMessage({ type: 'cgs:set-species', species: 'HI\x00evil' });
    bridge.handleStudioMessage({ type: 'cgs:set-species', species: 'A'.repeat(200) });
    bridge.handleStudioMessage({ type: 'cgs:set-species', species: 'OVI' });
    assert.deepEqual(calls.filter((c) => c[0] === 'species'), [['species', 'OVI']]);

    // Telemetry strips control chars & caps length
    bridge.setTelemetrySubscribed(true);
    const telem = sent.find((m) => m.type === 'cgs:telemetry');
    assert.ok(telem);
    const rendererStr = String(telem.renderer);
    assert.equal(rendererStr.includes('\x00') || rendererStr.includes('\n'), false);
    assert.equal(rendererStr.length <= 256, true);

    // Prototype pollution blocked in cgs-handsfree-config
    const cfgPayload = JSON.parse('{"__proto__":{"polluted":true},"constructor":{"bad":1},"sensitivity":1.5}');
    bridge.handleStudioMessage({ type: 'cgs-handsfree-config', config: cfgPayload });
    assert.equal(({} as Record<string, unknown>).polluted, undefined);

    // capture-frame rejects javascript: override from beforeCapture
    bridge.capture3dFrameToParent('cap-1');
    await new Promise((r) => setTimeout(r, 15));
    const capMsg = sent.find((m) => m.type === 'cgs:capture-frame-result');
    assert.equal(capMsg?.dataUrl, 'data:image/png;base64,AA==');

    // renderMovieFrameToParent guards null, booleans, non-object pose, and cancellation
    await bridge.renderMovieFrameToParent(null);
    assert.match(String(sent.at(-1)?.error), /Invalid movie frame request/);

    let cancelled = false;
    const asyncCanvas = {
      width: 64,
      height: 64,
      toBlob(cb: (b: Blob) => void) {
        cb(new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' }));
      },
    };
    const movieSent: Array<Record<string, unknown>> = [];
    const movieBridge = createStudioHostBridge({
      getViewer: () => ({
        renderMovieFrame: async () => {
          cancelled = true;
          return { canvas: asyncCanvas, dropped: [] };
        },
      }),
      isCancelled: () => cancelled,
      postToParent: (p: Record<string, unknown>) => movieSent.push(p),
    });
    await movieBridge.renderMovieFrameToParent({ requestId: 'm1', width: true, height: 64 });
    assert.match(String(movieSent[0]?.error), /within 3840x2160/);
    await movieBridge.renderMovieFrameToParent({ requestId: 'm2', width: 64, height: 64, pose: 'bad' });
    assert.match(String(movieSent[1]?.error), /Invalid camera pose/);
    await movieBridge.renderMovieFrameToParent({ requestId: 'm3', width: 64, height: 64, pose: {} });
    assert.equal(asyncCanvas.width, 0);
    assert.equal(asyncCanvas.height, 0);
    assert.equal(movieSent.length, 2);
  });

  it('guards DOM sinks, dataset adaptiveTier, exportPrefix, and hands-free listener cleanup', () => {
    withDom('http://127.0.0.1:8790/portals/unified3d/', (win) => {
      const doc = win.document;
      const root = doc.createElement('div');
      doc.body.appendChild(root);

      renderUnified3dEmptyState(root, 'no-data', SCRIPT_XSS, SCRIPT_XSS);
      assert.equal(root.querySelectorAll('script').length, 0);
      assert.equal(root.querySelector('h2')?.textContent, SCRIPT_XSS);
      assert.equal(root.querySelector('p')?.textContent, SCRIPT_XSS);

      assert.equal(applyUnified3dEmptyState(null, null), true);

      let clickedDownload = '';
      const origCreate = doc.createElement.bind(doc);
      doc.createElement = ((tag: string) => {
        const el = origCreate(tag);
        if (tag === 'a') {
          el.click = () => {
            clickedDownload = (el as unknown as { download: string }).download;
          };
        }
        return el;
      }) as typeof doc.createElement;

      const sent: Array<Record<string, unknown>> = [];
      const bridge = createStudioHostBridge({
        getViewer: () => ({
          canvas: { width: 64, height: 64, toDataURL: () => 'data:image/png;base64,AA==' },
        }),
        exportPrefix: `../../${SCRIPT_XSS}`,
        postToParent: (p: Record<string, unknown>) => sent.push(p),
      });

      bridge.handleStudioMessage({
        type: 'cgs:set-adaptive-quality',
        deviceTier: SCRIPT_XSS,
        targetFps: true,
        backend: 'webgl2',
      });
      assert.equal(doc.documentElement.dataset.adaptiveTier, undefined);
      assert.equal(doc.documentElement.dataset.adaptiveTargetFps, undefined);
      assert.equal(doc.documentElement.dataset.adaptiveBackend, 'webgl2');

      bridge.handleStudioMessage({ type: 'cgs-export-png' });
      assert.equal(clickedDownload.includes('/') || clickedDownload.includes(LT), false);
      assert.match(clickedDownload, /\.png$/);

      // Hands-free listener fires before disposeHandsFree and stops after disposeHandsFree
      doc.dispatchEvent(new win.CustomEvent('cgs:headctl-state', { detail: { active: true, sensitivity: null } }));
      assert.equal(sent.length, 1);
      assert.equal(sent[0].sensitivity, undefined);

      // Flushing pendingHandsFreeConfig while window is undefined must not throw ReferenceError
      bridge.handleStudioMessage({ type: 'cgs-handsfree-config', config: { sensitivity: 2 } });
      const savedWinDesc = Object.getOwnPropertyDescriptor(globalThis, 'window');
      delete (globalThis as Record<string, unknown>).window;
      try {
        assert.doesNotThrow(() => {
          doc.dispatchEvent(new win.CustomEvent('cgs:headctl-state', { detail: { active: true, sensitivity: 2 } }));
        });
      } finally {
        if (savedWinDesc) Object.defineProperty(globalThis, 'window', savedWinDesc);
      }
      assert.equal(sent.length, 2);
      assert.equal(sent[1].sensitivity, 2);

      bridge.disposeHandsFree();
      doc.dispatchEvent(new win.CustomEvent('cgs:headctl-state', { detail: { active: false } }));
      assert.equal(sent.length, 2);
    });
  });
});
