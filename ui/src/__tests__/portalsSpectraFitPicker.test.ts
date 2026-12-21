import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { Window } from 'happy-dom';
// @ts-expect-error -- plain JS shared portal module
import * as fit from '../../../portals/shared/js/fit.js';
// @ts-expect-error -- plain JS shared portal module
import * as picker from '../../../portals/shared/js/picker.js';

const REPO_ROOT = resolve(process.cwd(), '..');

const HI_ATOM = {
  lam0_A: 1215.67,
  f: 0.4164,
  gamma_s: 6.265e8,
  logN_max: 21,
  b_min: 2,
  damped: true,
};

function buildTngsV2Buffer(keys: string[], n = 4): ArrayBuffer {
  const headerLen = 16;
  const entryLen = 40 + 2 * n;
  const buf = new ArrayBuffer(headerLen + keys.length * entryLen);
  const dv = new DataView(buf);
  dv.setUint8(0, 'T'.charCodeAt(0));
  dv.setUint8(1, 'N'.charCodeAt(0));
  dv.setUint8(2, 'G'.charCodeAt(0));
  dv.setUint8(3, 'S'.charCodeAt(0));
  dv.setUint8(4, 2);
  dv.setUint8(5, keys.length);
  dv.setFloat64(8, 0, true);
  let o = headerLen;
  for (const k of keys) {
    for (let i = 0; i < Math.min(8, k.length); i++) dv.setUint8(o + i, k.charCodeAt(i));
    dv.setUint32(o + 8, n, true);
    dv.setFloat64(o + 16, -200, true);
    dv.setFloat64(o + 24, 1, true);
    dv.setFloat64(o + 32, 1215.67, true);
    o += 40;
    for (let i = 0; i < n; i++) {
      dv.setUint16(o + 2 * i, 65535, true);
    }
    o += 2 * n;
  }
  return buf;
}

function makeMockCtx() {
  const calls: { op: string; args: unknown[] }[] = [];
  const rec = (op: string) => (...args: unknown[]) => {
    calls.push({ op, args });
  };
  const ctx = {
    font: '',
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    lineJoin: '',
    globalAlpha: 1,
    textAlign: 'left',
    textBaseline: 'middle',
    setTransform: rec('setTransform'),
    clearRect: rec('clearRect'),
    save: rec('save'),
    restore: rec('restore'),
    beginPath: rec('beginPath'),
    closePath: rec('closePath'),
    rect: rec('rect'),
    clip: rec('clip'),
    fill: rec('fill'),
    stroke: rec('stroke'),
    moveTo: rec('moveTo'),
    lineTo: rec('lineTo'),
    arc: rec('arc'),
    arcTo: rec('arcTo'),
    setLineDash: rec('setLineDash'),
    translate: rec('translate'),
    rotate: rec('rotate'),
    fillText: rec('fillText'),
    measureText: (s: string) => ({ width: String(s ?? '').length * 6.2 }),
  };
  return { ctx, calls };
}

async function loadSharedSpectra() {
  const stateSrc = readFileSync(resolve(REPO_ROOT, 'portals/cgm/js/state.js'), 'utf8');
  const stateUrl = `data:text/javascript;base64,${Buffer.from(stateSrc, 'utf8').toString('base64')}`;
  const spectraSrc = readFileSync(resolve(REPO_ROOT, 'portals/shared/js/spectra.js'), 'utf8').replace(
    './state.js?v=20261124c',
    stateUrl,
  );
  const spectraUrl = `data:text/javascript;base64,${Buffer.from(spectraSrc, 'utf8').toString('base64')}`;
  return (await import(spectraUrl)) as {
    createSpectra: (els: Record<string, unknown> | null, P: Record<string, unknown> | null) => {
      draw: () => void;
      schedule: () => void;
      geometry: () => { W: number; H: number; panels: Array<{ ion: string; ci: number; x: number; y: number; w: number; h: number }> };
      lastMs: number;
      nDraw: number;
      dispose: () => void;
      refreshReadout: () => void;
      panels: () => Array<{ p: unknown; rect: { x: number; y: number; w: number; h: number }; visible: boolean }>;
    };
  };
}

const savedGlobals = new Map<string, PropertyDescriptor | undefined>();
function setGlobal(name: string, value: unknown) {
  if (!savedGlobals.has(name)) savedGlobals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
}
function restoreGlobals() {
  for (const [name, desc] of savedGlobals) {
    if (desc === undefined) delete (globalThis as Record<string, unknown>)[name];
    else Object.defineProperty(globalThis, name, desc);
  }
  savedGlobals.clear();
}

function makeFakeCanvas(width = 640, height = 360) {
  const { ctx, calls } = makeMockCtx();
  const listeners = new Map<string, Set<(ev: unknown) => void>>();
  const el = {
    width,
    height,
    style: { width: '', height: '' },
    getContext: (kind: string) => (kind === '2d' ? ctx : null),
    setPointerCapture: () => {},
    getBoundingClientRect: () => ({ left: 10, top: 20, width, height, right: 10 + width, bottom: 20 + height }),
    addEventListener: (type: string, fn: (ev: unknown) => void) => {
      let s = listeners.get(type);
      if (!s) {
        s = new Set();
        listeners.set(type, s);
      }
      s.add(fn);
    },
    removeEventListener: (type: string, fn: (ev: unknown) => void) => {
      listeners.get(type)?.delete(fn);
    },
    dispatch: (type: string, ev: unknown) => {
      const s = listeners.get(type);
      if (!s) return;
      for (const fn of s) fn(ev);
    },
    listenerCount: (type: string) => listeners.get(type)?.size ?? 0,
  };
  return { el, ctx, calls };
}

function makeFakeBox(width = 720, height = 360, scrollTop = 0) {
  const listeners = new Map<string, Set<(ev: unknown) => void>>();
  const classes = new Set<string>();
  const scrollCalls: unknown[] = [];
  const el = {
    clientWidth: width,
    clientHeight: height,
    scrollTop,
    offsetParent: {},
    getClientRects: () => [{ left: 0, top: 0, width, height }],
    getBoundingClientRect: () => ({ left: 0, top: 0, width, height, right: width, bottom: height }),
    classList: {
      add: (c: string) => classes.add(c),
      remove: (c: string) => classes.delete(c),
      has: (c: string) => classes.has(c),
    },
    matches: (_sel: string) => false,
    scrollTo: (opts: unknown) => {
      scrollCalls.push(opts);
    },
    addEventListener: (type: string, fn: (ev: unknown) => void) => {
      let s = listeners.get(type);
      if (!s) {
        s = new Set();
        listeners.set(type, s);
      }
      s.add(fn);
    },
    removeEventListener: (type: string, fn: (ev: unknown) => void) => {
      listeners.get(type)?.delete(fn);
    },
    dispatch: (type: string, ev: unknown) => {
      const s = listeners.get(type);
      if (!s) return;
      for (const fn of s) fn(ev);
    },
    listenerCount: (type: string) => listeners.get(type)?.size ?? 0,
  };
  return { el, scrollCalls };
}

afterEach(() => {
  restoreGlobals();
});

describe('portals/shared/js/fit.js defensive hardening', () => {
  it('guards faddeeva against non-finite and overflow-magnitude inputs while preserving w(0)', () => {
    const [r0, i0] = fit.faddeeva(0, 0);
    assert.ok(Math.abs(r0 - 1) < 1e-12);
    assert.ok(Math.abs(i0) < 1e-12);

    const [ra, ia] = fit.faddeeva(12, 0.1);
    assert.ok(Number.isFinite(ra) && ra > 0 && Number.isFinite(ia) && ia > 0);

    for (const [x, y] of [
      [Number.NaN, 0],
      [0, Number.NaN],
      [Number.POSITIVE_INFINITY, 0],
      [Number.NEGATIVE_INFINITY, 1],
      [1e200, 0],
      [0, 1e200],
    ]) {
      const [wr, wi] = fit.faddeeva(x, y);
      assert.equal(wr, 0);
      assert.equal(wi, 0);
    }
  });

  it('guards atomCoeffs and tauVoigt against null, negative, zero, empty, and non-finite inputs', () => {
    assert.deepEqual(fit.atomCoeffs(null), { kTau: 0, a0: 0 });
    assert.deepEqual(fit.atomCoeffs({ lam0_A: 0, f: 0.4, gamma_s: 1e8 }), { kTau: 0, a0: 0 });
    assert.deepEqual(fit.atomCoeffs({ lam0_A: -1215.67, f: 0.4, gamma_s: 1e8 }), { kTau: 0, a0: 0 });
    assert.deepEqual(fit.atomCoeffs({ lam0_A: 1215.67, f: -0.4, gamma_s: 1e8 }), { kTau: 0, a0: 0 });
    assert.equal(fit.atomCoeffs({ lam0_A: 1215.67, f: 0.4, gamma_s: -5 }).a0, 0);

    const valid = fit.atomCoeffs(HI_ATOM);
    assert.ok(valid.kTau > 0 && valid.a0 > 0);

    assert.equal(fit.tauVoigt(HI_ATOM, [{ v: 0, logN: 13.5, b: 20 }], null).length, 0);
    assert.equal(fit.tauVoigt(HI_ATOM, [{ v: 0, logN: 13.5, b: 20 }], new Float64Array(0)).length, 0);

    const vGrid = new Float64Array([-30, 0, Number.NaN, 30, Number.POSITIVE_INFINITY]);
    const tau = fit.tauVoigt(
      HI_ATOM,
      [
        null,
        { v: 0, logN: 13.5, b: 0 },
        { v: 0, logN: 13.5, b: -10 },
        { v: Number.NaN, logN: 13.5, b: 20 },
        { v: 0, logN: 400, b: 20 },
        { v: 0, logN: 13.5, b: 20 },
      ],
      vGrid,
    );
    assert.equal(tau.length, vGrid.length);
    assert.ok(tau[1] > tau[0] && tau[1] > tau[3]);
    assert.ok(Math.abs(tau[0] - tau[3]) < 1e-12);
    assert.equal(tau[2], 0);
    assert.equal(tau[4], 0);

    const shortOut = new Float64Array(2);
    fit.tauVoigt(HI_ATOM, [{ v: 0, logN: 13.5, b: 20 }], vGrid, shortOut);
    assert.ok(shortOut[1] > shortOut[0]);
  });

  it('guards lsfKernel, lsfWidth, arange, gauss, rowsToComps, and cacheKey', () => {
    assert.deepEqual(Array.from(fit.lsfKernel(0, 1)), [1]);
    assert.deepEqual(Array.from(fit.lsfKernel(Number.POSITIVE_INFINITY, 1)), [1]);
    assert.deepEqual(Array.from(fit.lsfKernel(15000, 0)), [1]);
    assert.deepEqual(Array.from(fit.lsfKernel(15000, -1)), [1]);
    assert.deepEqual(Array.from(fit.lsfKernel(15000, Number.NaN)), [1]);

    const kNorm = fit.lsfKernel(15000, 1);
    const kSum = kNorm.reduce((a: number, b: number) => a + b, 0);
    assert.ok(Math.abs(kSum - 1) < 1e-12);

    assert.deepEqual(fit.lsfWidth(0, 1), { s: 0, h: 0 });
    assert.deepEqual(fit.lsfWidth(Number.NaN, 1), { s: 0, h: 0 });
    assert.deepEqual(fit.lsfWidth(15000, 0), { s: 0, h: 0 });
    assert.deepEqual(fit.lsfWidth(15000, Number.NaN), { s: 0, h: 0 });
    const w = fit.lsfWidth(15000, 1, Number.POSITIVE_INFINITY);
    assert.ok(Number.isFinite(w.s) && w.s > 0 && w.h >= 1);

    assert.equal(fit.arange(0, 10, 0).length, 0);
    assert.equal(fit.arange(0, 10, -1).length, 0);
    assert.equal(fit.arange(Number.NaN, 10, 1).length, 0);
    assert.equal(fit.arange(10, 0, 1).length, 0);
    assert.equal(fit.arange(0, 3, 1).length, 3);

    const badRngVals = [-1, 0.2, 1, 2, Number.NaN, Number.POSITIVE_INFINITY];
    let idx = 0;
    const badRng = () => badRngVals[idx++ % badRngVals.length];
    for (let i = 0; i < 6; i++) {
      assert.ok(Number.isFinite(fit.gauss(badRng)));
    }

    assert.deepEqual(fit.rowsToComps(null, ['v']), []);
    assert.deepEqual(fit.rowsToComps([[1]], null), []);
    assert.deepEqual(fit.rowsToComps([null, [10, 14]], ['v', 'logN']), [{ v: 10, logN: 14 }]);
    assert.ok(fit.cacheKey(null).startsWith('fit/1|'));
  });

  it('guards degradeV and decodeTNGS against malformed inputs while preserving valid behavior', () => {
    const empty = fit.degradeV(null, 15000, 20, 0, null);
    assert.equal(empty.v.length, 0);
    assert.equal(empty.sigma, 0);

    const badLine = { n: 0, u0: -10, du: 0, flux: new Float64Array(0) };
    assert.equal(fit.degradeV(badLine, 15000, 20, 0).v.length, 0);
    assert.equal(fit.degradeV({ n: 0.5, u0: -10, du: 1, flux: new Float64Array([1]) }, 15000, 20, 0).v.length, 0);

    const line = { n: 201, u0: -100, du: 1, flux: new Float64Array(201).fill(1) };
    line.flux[100] = 0.2;
    const dNoiseless = fit.degradeV(line, 15000, Number.POSITIVE_INFINITY, 0, null);
    assert.equal(dNoiseless.sigma, 0);
    assert.ok(dNoiseless.v.length > 0);
    assert.ok(dNoiseless.flux.every((x: number) => Number.isFinite(x) && x >= 0));

    const dNaN = fit.degradeV(line, 15000, Number.NaN, 0, { pix: -1, vwin: -50, vcenter: Number.NaN });
    assert.equal(dNaN.sigma, 0);
    assert.ok(dNaN.v.length > 0);

    const dShort = fit.degradeV({ n: 200, u0: -10, du: 1, flux: [1, 0.5, 1] }, 0, 0, 0);
    assert.ok(dShort.v.length > 0);
    assert.ok(dShort.flux.every((x: number) => Number.isFinite(x)));

    assert.throws(() => fit.decodeTNGS(null), /not a TNGS sightline binary/i);
    assert.throws(() => fit.decodeTNGS('TNGS'), /not a TNGS sightline binary/i);
    const v2 = buildTngsV2Buffer(['HI', 'OVI']);
    const decodedSet = fit.decodeTNGS(v2, new Set(['HI']));
    assert.deepEqual(Object.keys(decodedSet.lines), ['HI']);
    assert.deepEqual(decodedSet.skipped, ['OVI']);
  });

  it('recovers a synthetic Voigt component and handles malformed fitPanel requests cleanly', () => {
    assert.equal(fit.fitPanel(null).status, 'error');
    assert.equal(fit.fitPanel({ atom: HI_ATOM }).status, 'error');

    const vLine = fit.arange(-200, 201, 1);
    const tau = fit.tauVoigt(HI_ATOM, [{ v: 12, logN: 13.6, b: 18 }], vLine);
    const lineFlux = Float64Array.from(tau as Float64Array, (t: number) => Math.exp(-t));
    const line = { n: vLine.length, u0: -200, du: 1, flux: lineFlux, box: 0 };
    const degraded = fit.degradeV(line, 20000, 40, 0, { seed: 42 });

    const res = fit.fitPanel({
      id: 'syn_01',
      ion: 'HI',
      R: 20000,
      snr: 40,
      seed: 42,
      vSys: 0,
      atom: HI_ATOM,
      line,
      data: { v: degraded.v, flux: degraded.flux, sigma: degraded.sigma },
      regions: [[0, -40, 60]],
      seeds: [[10, 0, 13.5, 0, 20, 0, 0, 0, 0]],
      params: null,
    });
    assert.equal(res.status, 'ok');
    assert.equal(res.comps.length, 1);
    assert.ok(Math.abs(res.comps[0].v - 12) < 5);
    assert.ok(Math.abs(res.comps[0].logN - 13.6) < 0.3);
    assert.equal(res.modelFull.length, degraded.v.length);
    assert.equal(res.profilesFull.length, 1);

    const badSigma = fit.fitPanel({
      id: 'bad_sig',
      ion: 'HI',
      R: 20000,
      snr: 0,
      seed: 0,
      vSys: 0,
      atom: HI_ATOM,
      line,
      data: { v: degraded.v, flux: degraded.flux, sigma: 0 },
      regions: [[0, -40, 60]],
      seeds: [[10, 0, 13.5, 0, 20, 0, 0, 0, 0]],
    });
    assert.equal(badSigma.status, 'error');

    const noSeedsZeroSigma = fit.fitPanel({
      id: 'no_seed',
      ion: 'HI',
      R: 20000,
      snr: 0,
      seed: 0,
      vSys: 0,
      atom: HI_ATOM,
      line,
      data: { v: degraded.v, flux: degraded.flux, sigma: 0 },
      regions: [],
      seeds: [null, [Number.NaN, 0, 13, 0, 10, 0, 0, 0, 0]],
    });
    assert.equal(noSeedsZeroSigma.status, 'no_seeds');

    const shortFlux = fit.fitPanel({
      id: 'short_flux',
      ion: 'HI',
      R: 20000,
      snr: 10,
      seed: 0,
      vSys: 0,
      atom: HI_ATOM,
      line,
      data: { v: new Float64Array(10), flux: new Float64Array(3), sigma: 0.1 },
    });
    assert.equal(shortFlux.status, 'error');

    const badKeys = fit.fitPanel({
      id: 'bad_keys',
      ion: 'HI',
      R: 20000,
      snr: 10,
      seed: 0,
      vSys: 0,
      atom: HI_ATOM,
      line,
      compKeys: ['v', 'logN'],
      data: { v: degraded.v, flux: degraded.flux, sigma: degraded.sigma },
    });
    assert.equal(badKeys.status, 'error');

    // Unsorted / NaN data.v, invalid asymU, and zero-N seed merge (logN = -400)
    const unsortedV = Float64Array.from(degraded.v).reverse();
    const unsortedF = Float64Array.from(degraded.flux).reverse();
    unsortedV[0] = Number.NaN;
    const edgeFit = fit.fitPanel({
      id: 'edge_fit',
      ion: 'HI',
      R: 20000,
      snr: 40,
      seed: 42,
      vSys: 0,
      atom: { ...HI_ATOM, logN_max: 5, b_min: 350 },
      line,
      data: { v: unsortedV, flux: unsortedF, sigma: degraded.sigma },
      regions: [[0, -40, 60], [1, 100, 10], null],
      seeds: [
        [10, 0, -400, 0, 20, 0, 0, 0, 0],
        [11, 0, -400, 0, 20, 0, 0, 0, 0],
      ],
      params: { asymU: Number.NaN },
    });
    assert.equal(edgeFit.status, 'ok');
    assert.ok(edgeFit.modelFull.every((x: number) => Number.isFinite(x)));
  });
});

describe('portals/shared/js/picker.js defensive hardening', () => {
  it('guards rayPlane, clampRadius, lineMetrics, roundHalfEven, tenths, and validate', () => {
    assert.deepEqual(picker.rayPlane([0, 0, 10], [0, 0, -1], [0, 0, 1], 0), [0, 0, 0]);
    assert.equal(picker.rayPlane(null, [0, 0, -1], [0, 0, 1], 0), null);
    assert.equal(picker.rayPlane([0, 0, 10], [1, 0, 0], [0, 0, 1], 0), null);
    assert.equal(picker.rayPlane([0, 0, 10], [0, 0, 1], [0, 0, 1], 0), null);
    assert.equal(picker.rayPlane([0, 0, 10], [0, 0, -1], [0, 0, 1], Number.NaN), null);
    assert.equal(picker.rayPlane([0, 0, 1e308], [0, 0, -1e-20], [0, 0, 1], 0), null);

    assert.deepEqual(picker.clampRadius(null), [0, 0, 0]);
    assert.deepEqual(picker.clampRadius([10, 0, 0], 0), [0, 0, 0]);
    const clampedHuge = picker.clampRadius([1e308, 1e308, 1e308], 395);
    assert.ok(clampedHuge.every((x: number) => Number.isFinite(x)));
    assert.ok(Math.abs(Math.hypot(clampedHuge[0], clampedHuge[1], clampedHuge[2]) - 395) < 1e-9);

    const zeroLen = picker.lineMetrics([30, 40, 0], [30, 40, 0], [0, 0, 0]);
    assert.equal(zeroLen.length, 0);
    assert.equal(zeroLen.b, 50);
    assert.equal(zeroLen.angle_deg, 0);
    assert.equal(picker.lineMetrics(null, [0, 0, 10]).length, 0);

    assert.equal(picker.roundHalfEven(2.5), 2);
    assert.equal(picker.roundHalfEven(3.5), 4);
    assert.equal(picker.roundHalfEven(Number.NaN), 0);
    assert.equal(picker.roundHalfEven(Number.POSITIVE_INFINITY), 0);
    assert.deepEqual(picker.tenths(null), []);
    assert.deepEqual(picker.canonical(undefined), []);

    const sparse = [0, 0, 50];
    delete (sparse as unknown[])[1];
    assert.equal(picker.validate(sparse, [0, 0, -50]).ok, false);
    const asymHuge = picker.validate([1e308, 0, 0], [100, 0, 0]);
    assert.equal(asymHuge.ok, false);
    assert.equal(asymHuge.metrics, null);
    assert.deepEqual(asymHuge.p0, [Number.POSITIVE_INFINITY, 0, 0]);
    assert.ok(asymHuge.errors.some((e: string) => /Infinity kpc exceeds/.test(e)));
    const asymBorder = picker.validate([2e307, 0, 0], [100, 0, 0]);
    assert.equal(asymBorder.ok, false);
    assert.equal(asymBorder.metrics, null);
    assert.deepEqual(asymBorder.p0, [Number.POSITIVE_INFINITY, 0, 0]);
    assert.ok(asymBorder.errors.some((e: string) => /Infinity kpc exceeds/.test(e)));
    const symHuge = picker.validate([-1e308, 0, 0], [1e308, 0, 0]);
    assert.equal(symHuge.ok, false);
    assert.equal(symHuge.metrics, null);
    assert.ok(symHuge.errors.some((e: string) => /length Infinity kpc/.test(e)));
    assert.equal(picker.validate([0, 0, -50], [0, 0, 50], [0, 0, 1], { rMax: -5, lMin: Number.NaN, lMax: -1 }).ok, true);
  });

  it('handles null root, throwing submitCustom, missing viewer hooks, and idempotent destroy', async () => {
    const noop = picker.attachPicker(null, null, null);
    assert.deepEqual(noop.getEndpoints(), { p0: null, p1: null, id: null });
    assert.equal(await noop.setEndpoints([0, 0, -50], [0, 0, 50]), null);
    noop.enter();
    noop.exit();
    noop.destroy();
    noop.destroy();

    const win = new Window();
    setGlobal('document', win.document);
    setGlobal('addEventListener', win.addEventListener.bind(win));
    setGlobal('removeEventListener', win.removeEventListener.bind(win));
    setGlobal('CustomEvent', win.CustomEvent);

    const root = win.document.createElement('div');
    win.document.body.appendChild(root);

    const card = picker.attachPicker(null, root, {
      config: {},
      getState: () => ({ api: true, job: null, id: 'missing' }),
      entry: () => null,
      submitCustom: async () => {
        throw new Error('network blocked');
      },
    });
    await card.setEndpoints([0, 0, -50], [0, 0, 50]);
    const form = root.querySelector('#pk-form') as unknown as HTMLElement;
    form.dispatchEvent(new win.Event('submit', { cancelable: true }) as unknown as Event);
    await new Promise((r) => setTimeout(r, 15));
    assert.match(root.querySelector('#pk-msg')?.textContent ?? '', /network blocked/);

    (root.querySelector('#pk-use') as unknown as HTMLElement).click();
    assert.match(root.querySelector('#pk-msg')?.textContent ?? '', /Select a sightline first/);

    card.destroy();
    card.destroy();
    assert.equal(root.querySelector('#pk-form'), null);
  });

  it('guards 3D viewer callbacks against degenerate rays, missing controls.target, zero-size canvas, and null events', async () => {
    const win = new Window();
    setGlobal('document', win.document);
    setGlobal('addEventListener', win.addEventListener.bind(win));
    setGlobal('removeEventListener', win.removeEventListener.bind(win));
    setGlobal('CustomEvent', win.CustomEvent);

    class Vec3 {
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
      copy(v: Vec3) {
        return this.set(v.x, v.y, v.z);
      }
      addScaledVector(v: Vec3, s: number) {
        this.x += v.x * s;
        this.y += v.y * s;
        this.z += v.z * s;
        return this;
      }
      normalize() {
        const l = Math.hypot(this.x, this.y, this.z) || 1;
        this.x /= l;
        this.y /= l;
        this.z /= l;
        return this;
      }
      distanceTo(v: Vec3) {
        return Math.hypot(this.x - v.x, this.y - v.y, this.z - v.z);
      }
      toArray() {
        return [this.x, this.y, this.z];
      }
      project() {
        return this;
      }
    }
    class Obj3D {
      position = new Vec3();
      scale = { setScalar() {} };
      quaternion = { setFromUnitVectors() {} };
      geometry = { setFromPoints() { return this; }, dispose() {} };
      material = { dashSize: 1, gapSize: 1, dispose() {} };
      visible = true;
      renderOrder = 0;
      frustumCulled = true;
      onBeforeRender?: (r: unknown, sc: unknown, cam: unknown) => void;
      add() {}
      remove() {}
      updateMatrixWorld() {}
      computeLineDistances() {}
    }
    const added: Obj3D[] = [];
    const elListeners = new Map<string, Set<(ev: unknown) => void>>();
    const viewer = {
      THREE: {
        Group: class extends Obj3D {
          override add(...objs: Obj3D[]) {
            added.push(...objs);
          }
        },
        Mesh: Obj3D,
        Line: Obj3D,
        LineLoop: Obj3D,
        CircleGeometry: class {},
        SphereGeometry: class {},
        ConeGeometry: class {},
        BufferGeometry: class {
          setFromPoints() {
            return this;
          }
        },
        MeshBasicMaterial: class {},
        LineBasicMaterial: class {},
        LineDashedMaterial: class {},
        Vector2: class {
          constructor(public x = 0, public y = 0) {}
        },
        Vector3: Vec3,
        Raycaster: class {
          ray = { origin: new Vec3(0, 0, 100), direction: new Vec3(0, 0, -1) };
          setFromCamera() {}
        },
        DoubleSide: 2,
      },
      scene: { add() {}, remove() {} },
      canvas: {
        clientHeight: 0,
        style: { cursor: '' },
        dataset: {} as Record<string, string>,
        getBoundingClientRect: () => ({ left: 0, top: 0, width: 0, height: 0 }),
        setPointerCapture: () => {},
      },
      camera: {
        fov: 45,
        position: new Vec3(0, 0, 500),
        getWorldDirection: (n: Vec3) => n.set(0, 0, -1),
      },
      controls: { enabled: true, target: null as Vec3 | null },
      el: {
        addEventListener: (t: string, fn: (ev: unknown) => void) => {
          let s = elListeners.get(t);
          if (!s) {
            s = new Set();
            elListeners.set(t, s);
          }
          s.add(fn);
        },
        removeEventListener: (t: string, fn: (ev: unknown) => void) => {
          elListeners.get(t)?.delete(fn);
        },
      },
      hooks: {} as Record<string, unknown>,
      picking: false,
      render() {},
    };

    const root = win.document.createElement('div');
    win.document.body.appendChild(root);
    const card = picker.attachPicker(viewer, root, { config: {}, getState: () => ({ api: false }) });
    await card.setEndpoints([10, 10, 10], [10, 10, 10]); // degenerate zero-length ray
    card.enter();
    for (const obj of added) {
      obj.onBeforeRender?.(null, null, viewer.camera);
    }
    for (const fn of elListeners.get('pointerdown') ?? []) fn(null);
    win.dispatchEvent(new win.Event('pointermove'));
    win.dispatchEvent(new win.Event('pointerup'));
    card.exit();
    card.destroy();
    assert.equal(elListeners.get('pointerdown')?.size ?? 0, 0);
    assert.equal(viewer.hooks.togglePick, undefined);
    assert.equal(viewer.hooks.exitPick, undefined);
  });
});

describe('portals/shared/js/spectra.js defensive hardening', () => {
  it('handles null DOM/provider gracefully and disposes idempotently', async () => {
    const { createSpectra } = await loadSharedSpectra();
    const spec = createSpectra(null, null);
    spec.draw();
    spec.schedule();
    assert.equal(spec.nDraw, 0);
    assert.deepEqual(spec.geometry().panels, []);
    assert.deepEqual(spec.panels(), []);
    spec.dispose();
    spec.dispose();
  });

  it('renders defensively across NaN/Inf/empty arrays, overflow axis strip, XSS labels, and removes listeners on dispose', async () => {
    const win = new Window();
    setGlobal('document', win.document);
    setGlobal('getComputedStyle', () => ({ getPropertyValue: () => '' }));
    setGlobal('requestAnimationFrame', (cb: () => void) => {
      cb();
      return 1;
    });
    setGlobal('cancelAnimationFrame', () => {});
    setGlobal('devicePixelRatio', 2);

    const { createSpectra } = await loadSharedSpectra();
    const { el: box, scrollCalls } = makeFakeBox(600, 120, 0);
    const { el: cv, calls } = makeFakeCanvas(600, 120);
    const { el: axisCv } = makeFakeCanvas(600, 18);
    const hitboxes = { innerHTML: '' };
    const axis = { hidden: true, offsetHeight: 48 };
    const moreListeners = new Map<string, Set<() => void>>();
    const more = {
      hidden: true,
      lastChild: { textContent: '' },
      attrs: {} as Record<string, string>,
      setAttribute(k: string, v: string) {
        this.attrs[k] = v;
      },
      addEventListener(type: string, fn: () => void) {
        let s = moreListeners.get(type);
        if (!s) {
          s = new Set();
          moreListeners.set(type, s);
        }
        s.add(fn);
      },
      removeEventListener(type: string, fn: () => void) {
        moreListeners.get(type)?.delete(fn);
      },
      click() {
        const s = moreListeners.get('click');
        if (!s) return;
        for (const fn of s) fn();
      },
    };

    const lt = String.fromCharCode(60);
    const xssIon = `X"${lt}script>alert(1)${lt}/script>`;
    const viewEvents: unknown[] = [];
    const readoutEvents: unknown[] = [];

    const state = {
      ions: ['HI', 'OVI', xssIon],
      layout: '4',
      vc: 0,
      vhw: 200,
      intr: true,
      fit: true,
    };

    const vArr = new Float64Array([-200, -100, Number.NaN, 0, 100, 200]);
    const fluxArr = new Float64Array([1, 0.4, Number.NaN, 0.1, Number.POSITIVE_INFINITY, 1]);
    const modArr = new Float64Array([1, 0.5, 0.2, 0.15, Number.NaN, 1]);
    const frozenFit = Object.freeze({
      model: modArr,
      modelFull: modArr,
      profiles: [modArr],
      profilesFull: [modArr],
      windows: [[-150, 150], null, [Number.NaN, 10]],
      comps: [null, { v: Number.NaN, flag: 0 }, { v: 0, flag: 0, dlogN: 0.1 }],
    });

    const spec = createSpectra(
      { box, cv, hitboxes, axis, axisCv, more },
      {
        S: state,
        reg: {
          ION: {
            HI: { ion: 'H I', label: 'H I 1216' },
            OVI: { ion: 'O VI', label: 'O VI 1032' },
            [xssIon]: { ion: 'BAD', label: `Evil ${lt}script>x${lt}/script> "q"` },
          },
        },
        caseRS: (_ion: string, ci: number) => (ci === 0 ? [15000, 20] : [Number.NaN, Number.NaN]),
        color: () => '#4ea1ff',
        vmax: () => 800,
        missingText: () => 'No sightline',
        data: (ion: string, ci: number) => {
          if (ion === 'OVI' && ci === 0) return { v: new Float64Array(0), flux: new Float64Array(0), model: new Float64Array(0), dvp: 0 };
          if (ion === 'OVI' && ci === 1) return { v: vArr, flux: fluxArr, model: modArr, dvp: -5 };
          if (ion === xssIon) return null;
          return {
            v: vArr,
            flux: fluxArr,
            model: modArr,
            dvp: 100,
            sigma: ci === 0 ? 0.05 : Number.NaN,
            vSys: ci === 0 ? 0 : Number.NaN,
            line: { n: 5, u0: -200, du: ci === 0 ? 100 : 0, flux: new Float64Array([1, 0.3, Number.NaN, 0.5, 1]) },
          };
        },
        fit: () => frozenFit,
        quality: () => null,
        readout: (p: { ion: string }, v: number) => `${p.ion}:${Math.round(v)}`,
        onView: (v: unknown, why: string) => viewEvents.push({ v, why }),
        onReadout: (t: unknown) => readoutEvents.push(t),
      },
    );

    spec.draw();
    assert.equal(spec.nDraw, 1);
    assert.equal(axis.hidden, false, 'overflowing rows should reveal axis strip');
    assert.match(more.lastChild.textContent, /below$/);
    assert.ok(!hitboxes.innerHTML.includes(`${lt}script>`), 'hitboxes must escape angle brackets');
    assert.ok(hitboxes.innerHTML.includes('&lt;script&gt;'));
    assert.ok(
      calls.every((c) => c.args.every((a) => typeof a !== 'number' || Number.isFinite(a))),
      'canvas draw commands must never receive NaN/Infinity coordinates',
    );

    more.click();
    assert.equal(scrollCalls.length, 1);

    // Invalid view state and extreme wheel delta must stay finite
    state.vhw = 0;
    state.vc = Number.NaN;
    spec.draw();
    cv.dispatch('wheel', { ctrlKey: true, deltaY: 1e9, offsetX: 50, offsetY: 50, preventDefault: () => {} });
    cv.dispatch('wheel', { ctrlKey: true, deltaY: Number.NaN, offsetX: 50, offsetY: 50, preventDefault: () => {} });
    assert.ok(viewEvents.length >= 1);
    const lastZoom = viewEvents[viewEvents.length - 1] as { v: { vc: number; vhw: number } };
    assert.ok(Number.isFinite(lastZoom.v.vc) && Number.isFinite(lastZoom.v.vhw));

    // Null events and throwing matches() must not throw
    cv.dispatch('pointerdown', null);
    cv.dispatch('pointermove', { pointerId: 1, offsetX: Number.NaN, offsetY: Number.NaN });
    box.dispatch('keydown', { key: 'ArrowRight', preventDefault: () => {}, stopPropagation: () => {} });
    assert.ok(readoutEvents.length >= 1);
    box.matches = () => {
      throw new Error('unsupported selector');
    };
    box.dispatch('blur', {});

    // Dispose must detach all listeners cleanly
    const countBefore = viewEvents.length;
    spec.dispose();
    assert.equal(box.listenerCount('keydown'), 0);
    assert.equal(box.listenerCount('scroll'), 0);
    assert.equal(cv.listenerCount('wheel'), 0);
    assert.equal(cv.listenerCount('pointerdown'), 0);
    box.dispatch('keydown', { key: 'ArrowLeft', preventDefault: () => {}, stopPropagation: () => {} });
    assert.equal(viewEvents.length, countBefore);
  });
});
